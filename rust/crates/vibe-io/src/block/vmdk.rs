//! VMware sparse VMDK (`KDMV`) parser and [`BlockDevice`] implementation.
//!
//! Supports monolithicSparse and streamOptimized sparse VMDK headers, embedded
//! descriptor parsing, L1 grain directory and L2 grain table lookups, zero-grain
//! fast paths, and copy-on-write grain allocation on writes.

use std::collections::BTreeMap;

use super::{BlockDevice, DEFAULT_SECTOR_SIZE, IoError, IoResult, check_bounds};

/// Little-endian magic number for sparse VMDK headers (`"KDMV"`).
pub const VMDK_MAGIC: u32 = 0x564D_444B;

/// Header flag: valid newline detection test.
pub const VMDK_FLAG_VALID_NEWLINE: u32 = 0x0000_0001;
/// Header flag: redundant grain table is present.
pub const VMDK_FLAG_REDUNDANT_GT: u32 = 0x0000_0002;
/// Header flag: GTE value 1 represents an explicit zero grain.
pub const VMDK_FLAG_ZEROED_GTE: u32 = 0x0000_0004;
/// Header flag: grains are compressed (streamOptimized).
pub const VMDK_FLAG_COMPRESSED: u32 = 0x0001_0000;
/// Header flag: metadata markers are present in the stream.
pub const VMDK_FLAG_MARKERS: u32 = 0x0002_0000;

const VMDK_SECTOR_SIZE: u64 = DEFAULT_SECTOR_SIZE as u64;
const VMDK_GTE_ZERO: u32 = 1;

fn read_u16_le(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

fn read_u32_le(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

fn read_u64_le(buf: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        buf[off],
        buf[off + 1],
        buf[off + 2],
        buf[off + 3],
        buf[off + 4],
        buf[off + 5],
        buf[off + 6],
        buf[off + 7],
    ])
}

/// Parsed 512-byte sparse VMDK extent header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VmdkHeader {
    pub version: u32,
    pub flags: u32,
    pub capacity_sectors: u64,
    pub grain_size_sectors: u64,
    pub descriptor_offset_sectors: u64,
    pub descriptor_size_sectors: u64,
    pub num_gtes_per_gt: u32,
    pub rgd_offset_sectors: Option<u64>,
    pub gd_offset_sectors: Option<u64>,
    pub overhead_sectors: u64,
    pub unclean_shutdown: bool,
    pub compress_algorithm: u16,
}

impl VmdkHeader {
    /// Returns `true` if the VMDK stores compressed grains.
    pub fn compressed_grains(&self) -> bool {
        (self.flags & VMDK_FLAG_COMPRESSED) != 0
    }

    /// Returns `true` if the VMDK uses stream markers.
    pub fn has_markers(&self) -> bool {
        (self.flags & VMDK_FLAG_MARKERS) != 0
    }

    /// Returns `true` if GTE value 1 denotes an explicit zero grain.
    pub fn uses_zeroed_gte(&self) -> bool {
        (self.flags & VMDK_FLAG_ZEROED_GTE) != 0
    }

    /// Grain size in bytes (`grain_size_sectors * 512`).
    pub fn grain_bytes(&self) -> Option<u64> {
        self.grain_size_sectors.checked_mul(VMDK_SECTOR_SIZE)
    }

    /// Virtual disk capacity in bytes (`capacity_sectors * 512`).
    pub fn capacity_bytes(&self) -> Option<u64> {
        self.capacity_sectors.checked_mul(VMDK_SECTOR_SIZE)
    }
}

/// Parses a 512-byte VMDK sparse extent header (`KDMV`).
pub fn parse_vmdk_header(hdr: &[u8]) -> IoResult<VmdkHeader> {
    if hdr.len() < 512 {
        return Err(IoError::InvalidFormat(format!(
            "VMDK header too short: {} bytes (expected 512)",
            hdr.len()
        )));
    }
    let magic = read_u32_le(hdr, 0);
    if magic != VMDK_MAGIC {
        return Err(IoError::InvalidFormat(format!(
            "invalid VMDK magic 0x{magic:08x} (expected 0x{VMDK_MAGIC:08x})"
        )));
    }
    let version = read_u32_le(hdr, 4);
    let flags = read_u32_le(hdr, 8);
    let capacity_sectors = read_u64_le(hdr, 12);
    let grain_size_sectors = read_u64_le(hdr, 20);
    let descriptor_offset_sectors = read_u64_le(hdr, 28);
    let descriptor_size_sectors = read_u64_le(hdr, 36);
    let num_gtes_per_gt = read_u32_le(hdr, 44);
    let rgd_raw = read_u64_le(hdr, 48);
    let gd_raw = read_u64_le(hdr, 56);
    let overhead_sectors = read_u64_le(hdr, 64);
    let unclean_shutdown = hdr[72] != 0;
    let compress_algorithm = read_u16_le(hdr, 77);

    Ok(VmdkHeader {
        version,
        flags,
        capacity_sectors,
        grain_size_sectors,
        descriptor_offset_sectors,
        descriptor_size_sectors,
        num_gtes_per_gt,
        rgd_offset_sectors: if rgd_raw == u64::MAX {
            None
        } else {
            Some(rgd_raw)
        },
        gd_offset_sectors: if gd_raw == u64::MAX {
            None
        } else {
            Some(gd_raw)
        },
        overhead_sectors,
        unclean_shutdown,
        compress_algorithm,
    })
}

/// Extent line parsed from a VMDK text descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VmdkExtentDesc {
    /// Access mode (e.g. `"RW"`, `"RDONLY"`, `"NOACCESS"`).
    pub access: String,
    /// Size of this extent in 512-byte sectors.
    pub size_sectors: u64,
    /// Extent type (e.g. `"SPARSE"`, `"FLAT"`, `"ZERO"`, `"VMFS"`).
    pub extent_type: String,
    /// Quoted filename referenced by the extent.
    pub filename: String,
    /// Optional starting offset in sectors.
    pub offset_sectors: Option<u64>,
}

/// Parsed embedded VMDK text descriptor.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VmdkDescriptor {
    pub version: Option<u32>,
    pub cid: Option<String>,
    pub parent_cid: Option<String>,
    pub create_type: Option<String>,
    pub extents: Vec<VmdkExtentDesc>,
    pub ddb: BTreeMap<String, String>,
    pub raw_text: String,
}

fn unquote(s: &str) -> String {
    let trimmed = s.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

/// Parses a VMDK descriptor text block into structured metadata.
pub fn parse_vmdk_descriptor(text: &str) -> VmdkDescriptor {
    let trimmed_nul = text.split('\0').next().unwrap_or("");
    let mut desc = VmdkDescriptor {
        raw_text: trimmed_nul.to_string(),
        ..Default::default()
    };

    for raw_line in trimmed_nul.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((key_raw, val_raw)) = line.split_once('=') {
            let key = key_raw.trim();
            let val = unquote(val_raw);
            match key {
                "version" => desc.version = val.parse::<u32>().ok(),
                "CID" => desc.cid = Some(val),
                "parentCID" => desc.parent_cid = Some(val),
                "createType" => desc.create_type = Some(val),
                _ if key.starts_with("ddb.") => {
                    desc.ddb.insert(key.to_string(), val);
                }
                _ => {}
            }
            continue;
        }

        // Extent description format: <ACCESS> <SECTORS> <TYPE> "<FILENAME>" [OFFSET]
        if let Some(ext) = parse_extent_line(line) {
            desc.extents.push(ext);
        }
    }

    desc
}

fn parse_extent_line(line: &str) -> Option<VmdkExtentDesc> {
    let mut parts = line.splitn(4, char::is_whitespace);
    let access = parts.next()?.trim();
    if !matches!(access, "RW" | "RDONLY" | "NOACCESS") {
        return None;
    }
    let rest_after_access = line[access.len()..].trim_start();
    let (sectors_str, rest) = split_ws_token(rest_after_access)?;
    let size_sectors = sectors_str.parse::<u64>().ok()?;
    let (extent_type, rest) = split_ws_token(rest.trim_start())?;
    let rest = rest.trim_start();

    let (filename, trailing) = if let Some(after_open) = rest.strip_prefix('"') {
        let end_quote = after_open.find('"')?;
        let fname = &after_open[..end_quote];
        let after_close = after_open[end_quote + 1..].trim();
        (fname.to_string(), after_close)
    } else if let Some((tok, after)) = split_ws_token(rest) {
        (tok.to_string(), after.trim())
    } else {
        (rest.to_string(), "")
    };

    let offset_sectors = if trailing.is_empty() {
        None
    } else {
        trailing
            .split_whitespace()
            .next()
            .and_then(|s| s.parse::<u64>().ok())
    };

    Some(VmdkExtentDesc {
        access: access.to_string(),
        size_sectors,
        extent_type: extent_type.to_string(),
        filename,
        offset_sectors,
    })
}

fn split_ws_token(s: &str) -> Option<(&str, &str)> {
    let trimmed = s.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.find(char::is_whitespace) {
        Some(idx) => Some((&trimmed[..idx], &trimmed[idx..])),
        None => Some((trimmed, "")),
    }
}

/// Sparse VMDK (`KDMV`) block device backed by another [`BlockDevice`].
///
/// Performs L1 grain directory and L2 grain table translation, fast-paths
/// unallocated and explicit-zero grains without touching the backing store,
/// and allocates whole grains in an in-memory COW map on writes.
#[derive(Debug)]
pub struct VmdkSparseDevice<B: BlockDevice> {
    backing: B,
    header: VmdkHeader,
    descriptor: Option<VmdkDescriptor>,
    grain_bytes: usize,
    capacity_bytes: u64,
    grain_directory: Vec<u32>,
    grain_tables: BTreeMap<usize, Vec<u32>>,
    cow_grains: BTreeMap<u64, Vec<u8>>,
    read_only: bool,
}

impl<B: BlockDevice> VmdkSparseDevice<B> {
    /// Opens a sparse VMDK image from `backing`.
    pub fn open(mut backing: B) -> IoResult<Self> {
        let mut hdr_buf = [0u8; 512];
        backing.read_at(0, &mut hdr_buf)?;
        let mut header = parse_vmdk_header(&hdr_buf)?;

        // streamOptimized VMDKs set gd_offset_sectors to u64::MAX in the header
        // and store the real header at file_size - 1024 (before the 512-byte EOS marker).
        if header.gd_offset_sectors.is_none() {
            let backing_len = backing.byte_len();
            if backing_len < 1024 {
                return Err(IoError::InvalidFormat(
                    "streamOptimized VMDK is smaller than 1024 bytes".to_string(),
                ));
            }
            backing.read_at(backing_len - 1024, &mut hdr_buf)?;
            header = parse_vmdk_header(&hdr_buf)?;
        }

        let gd_offset_sectors = match header.gd_offset_sectors {
            Some(off) if off > 0 => off,
            _ => {
                return Err(IoError::InvalidFormat(
                    "VMDK grain directory offset is missing".to_string(),
                ));
            }
        };

        if header.grain_size_sectors == 0 {
            return Err(IoError::InvalidFormat(
                "VMDK grain_size_sectors must be non-zero".to_string(),
            ));
        }
        if header.num_gtes_per_gt == 0 {
            return Err(IoError::InvalidFormat(
                "VMDK num_gtes_per_gt must be non-zero".to_string(),
            ));
        }

        let grain_bytes_u64 = header.grain_bytes().ok_or_else(|| {
            IoError::InvalidFormat("VMDK grain size overflows u64".to_string())
        })?;
        let grain_bytes = usize::try_from(grain_bytes_u64).map_err(|_| {
            IoError::InvalidFormat("VMDK grain size exceeds addressable memory".to_string())
        })?;
        let capacity_bytes = header.capacity_bytes().ok_or_else(|| {
            IoError::InvalidFormat("VMDK capacity overflows u64".to_string())
        })?;

        // Read embedded descriptor if present.
        let descriptor =
            if header.descriptor_offset_sectors > 0 && header.descriptor_size_sectors > 0 {
                let desc_off = header
                    .descriptor_offset_sectors
                    .checked_mul(VMDK_SECTOR_SIZE)
                    .ok_or_else(|| {
                        IoError::InvalidFormat("VMDK descriptor offset overflow".to_string())
                    })?;
                let desc_len_u64 = header
                    .descriptor_size_sectors
                    .checked_mul(VMDK_SECTOR_SIZE)
                    .ok_or_else(|| {
                        IoError::InvalidFormat("VMDK descriptor size overflow".to_string())
                    })?;
                // Cap descriptor read at 1 MiB to avoid hostile headers exhausting RAM.
                if desc_len_u64 > 1024 * 1024 {
                    return Err(IoError::InvalidFormat(format!(
                        "VMDK descriptor too large: {desc_len_u64} bytes"
                    )));
                }
                let mut desc_bytes = vec![0u8; desc_len_u64 as usize];
                backing.read_at(desc_off, &mut desc_bytes)?;
                let text = String::from_utf8_lossy(&desc_bytes);
                Some(parse_vmdk_descriptor(&text))
            } else {
                None
            };

        // Load L1 grain directory.
        let sectors_per_gt = header
            .grain_size_sectors
            .checked_mul(header.num_gtes_per_gt as u64)
            .ok_or_else(|| {
                IoError::InvalidFormat("VMDK sectors_per_gt overflow".to_string())
            })?;
        let num_gdes_u64 = header.capacity_sectors.div_ceil(sectors_per_gt);
        let num_gdes = usize::try_from(num_gdes_u64).map_err(|_| {
            IoError::InvalidFormat("VMDK grain directory entry count overflow".to_string())
        })?;
        let gd_byte_len = num_gdes.checked_mul(4).ok_or_else(|| {
            IoError::InvalidFormat("VMDK grain directory byte size overflow".to_string())
        })?;
        let gd_byte_off = gd_offset_sectors
            .checked_mul(VMDK_SECTOR_SIZE)
            .ok_or_else(|| {
                IoError::InvalidFormat("VMDK grain directory offset overflow".to_string())
            })?;
        let mut gd_raw = vec![0u8; gd_byte_len];
        backing.read_at(gd_byte_off, &mut gd_raw)?;

        let mut grain_directory = Vec::with_capacity(num_gdes);
        for chunk in gd_raw.chunks_exact(4) {
            grain_directory.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }

        Ok(Self {
            backing,
            header,
            descriptor,
            grain_bytes,
            capacity_bytes,
            grain_directory,
            grain_tables: BTreeMap::new(),
            cow_grains: BTreeMap::new(),
            read_only: false,
        })
    }

    /// Configures read-only mode on the VMDK device.
    pub fn with_read_only(mut self, read_only: bool) -> Self {
        self.read_only = read_only;
        self
    }

    /// Returns the parsed VMDK sparse header.
    pub fn header(&self) -> &VmdkHeader {
        &self.header
    }

    /// Returns the parsed embedded descriptor, if present.
    pub fn descriptor(&self) -> Option<&VmdkDescriptor> {
        self.descriptor.as_ref()
    }

    /// Returns the grain size in bytes.
    pub fn grain_bytes(&self) -> usize {
        self.grain_bytes
    }

    /// Returns the number of grains allocated in the in-memory COW layer.
    pub fn dirty_grain_count(&self) -> usize {
        self.cow_grains.len()
    }

    /// Clears all COW-allocated grains, reverting writes back to the base VMDK.
    pub fn clear_cow_grains(&mut self) {
        self.cow_grains.clear();
    }

    /// Returns a reference to the backing device.
    pub fn backing(&self) -> &B {
        &self.backing
    }

    /// Returns a mutable reference to the backing device.
    pub fn backing_mut(&mut self) -> &mut B {
        &mut self.backing
    }

    /// Looks up the L2 grain table entry (backing sector offset) for `grain_index`.
    /// Returns `Ok(None)` for unallocated or explicit-zero grains.
    pub fn lookup_grain_sector(&mut self, grain_index: u64) -> IoResult<Option<u64>> {
        let gtes_per_gt = self.header.num_gtes_per_gt as u64;
        let gd_idx = (grain_index / gtes_per_gt) as usize;
        let gte_idx = (grain_index % gtes_per_gt) as usize;

        let Some(&gt_sector) = self.grain_directory.get(gd_idx) else {
            return Ok(None);
        };
        if gt_sector == 0 || (self.header.uses_zeroed_gte() && gt_sector == VMDK_GTE_ZERO) {
            return Ok(None);
        }

        if !self.grain_tables.contains_key(&gd_idx) {
            let count = self.header.num_gtes_per_gt as usize;
            let gt_byte_off = (gt_sector as u64)
                .checked_mul(VMDK_SECTOR_SIZE)
                .ok_or_else(|| {
                    IoError::InvalidFormat("VMDK grain table offset overflow".to_string())
                })?;
            let mut raw = vec![0u8; count * 4];
            self.backing.read_at(gt_byte_off, &mut raw)?;
            let mut gt = Vec::with_capacity(count);
            for chunk in raw.chunks_exact(4) {
                gt.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            }
            self.grain_tables.insert(gd_idx, gt);
        }

        let gt = self
            .grain_tables
            .get(&gd_idx)
            .expect("grain table just inserted");
        let grain_sector = gt[gte_idx];
        if grain_sector == 0 || (self.header.uses_zeroed_gte() && grain_sector == VMDK_GTE_ZERO) {
            return Ok(None);
        }

        Ok(Some(grain_sector as u64))
    }

    /// Returns `true` if `grain_index` has either a COW grain or a non-zero backing grain.
    pub fn is_grain_allocated(&mut self, grain_index: u64) -> IoResult<bool> {
        if self.cow_grains.contains_key(&grain_index) {
            return Ok(true);
        }
        Ok(self.lookup_grain_sector(grain_index)?.is_some())
    }

    fn read_backing_grain_slice(
        &mut self,
        grain_sector: u64,
        offset_in_grain: usize,
        dst: &mut [u8],
    ) -> IoResult<()> {
        if self.header.compressed_grains() {
            return Err(IoError::Unsupported(
                "compressed VMDK grains are not supported without a decompressor".to_string(),
            ));
        }
        let file_off = grain_sector
            .checked_mul(VMDK_SECTOR_SIZE)
            .and_then(|base| base.checked_add(offset_in_grain as u64))
            .ok_or_else(|| IoError::InvalidFormat("VMDK grain byte offset overflow".to_string()))?;
        self.backing.read_at(file_off, dst)
    }
}

impl<B: BlockDevice> BlockDevice for VmdkSparseDevice<B> {
    fn sector_size(&self) -> usize {
        DEFAULT_SECTOR_SIZE
    }

    fn byte_len(&self) -> u64 {
        self.capacity_bytes
    }

    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> IoResult<()> {
        check_bounds(offset, buf.len(), self.capacity_bytes)?;
        if buf.is_empty() {
            return Ok(());
        }

        let grain_bytes_u64 = self.grain_bytes as u64;
        let mut cur_offset = offset;
        let mut buf_pos = 0usize;

        while buf_pos < buf.len() {
            let grain_idx = cur_offset / grain_bytes_u64;
            let grain_off = (cur_offset % grain_bytes_u64) as usize;
            let take = (buf.len() - buf_pos).min(self.grain_bytes - grain_off);
            let dst = &mut buf[buf_pos..buf_pos + take];

            if let Some(cow) = self.cow_grains.get(&grain_idx) {
                dst.copy_from_slice(&cow[grain_off..grain_off + take]);
            } else if let Some(grain_sector) = self.lookup_grain_sector(grain_idx)? {
                self.read_backing_grain_slice(grain_sector, grain_off, dst)?;
            } else {
                // Zero-grain fast path: unallocated or explicit-zero grain.
                dst.fill(0);
            }

            cur_offset += take as u64;
            buf_pos += take;
        }

        Ok(())
    }

    fn write_at(&mut self, offset: u64, buf: &[u8]) -> IoResult<()> {
        if self.read_only {
            return Err(IoError::ReadOnly);
        }
        check_bounds(offset, buf.len(), self.capacity_bytes)?;
        if buf.is_empty() {
            return Ok(());
        }

        let grain_bytes_u64 = self.grain_bytes as u64;
        let mut cur_offset = offset;
        let mut buf_pos = 0usize;

        while buf_pos < buf.len() {
            let grain_idx = cur_offset / grain_bytes_u64;
            let grain_off = (cur_offset % grain_bytes_u64) as usize;
            let take = (buf.len() - buf_pos).min(self.grain_bytes - grain_off);

            if !self.cow_grains.contains_key(&grain_idx) {
                let mut grain = vec![0u8; self.grain_bytes];
                // Only populate from backing when this write does not overwrite the entire grain.
                if grain_off > 0 || take < self.grain_bytes {
                    if let Some(grain_sector) = self.lookup_grain_sector(grain_idx)? {
                        self.read_backing_grain_slice(grain_sector, 0, &mut grain)?;
                    }
                }
                self.cow_grains.insert(grain_idx, grain);
            }

            let grain = self
                .cow_grains
                .get_mut(&grain_idx)
                .expect("COW grain just inserted");
            grain[grain_off..grain_off + take].copy_from_slice(&buf[buf_pos..buf_pos + take]);

            cur_offset += take as u64;
            buf_pos += take;
        }

        Ok(())
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::MemoryBlockDevice;

    fn write_u32_le(buf: &mut [u8], off: usize, v: u32) {
        buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
    }

    fn write_u64_le(buf: &mut [u8], off: usize, v: u64) {
        buf[off..off + 8].copy_from_slice(&v.to_le_bytes());
    }

    /// Builds a valid uncompressed sparse VMDK in memory.
    /// Layout:
    /// - Sector 0: sparse header
    /// - Sector 1: embedded descriptor (1 sector)
    /// - Sector 2: L1 grain directory (1 sector)
    /// - Sector 3: L2 grain table 0 (1 sector, 4 GTEs per GT)
    /// - Sector 4..: allocated grains (each `grain_size_sectors` sectors)
    fn build_test_vmdk(
        capacity_sectors: u64,
        grain_size_sectors: u64,
        flags: u32,
        populated_grains: &[(usize, Vec<u8>)],
        explicit_zero_grains: &[usize],
        use_footer: bool,
    ) -> MemoryBlockDevice {
        let num_gtes_per_gt: u32 = 4;
        let desc_sector: u64 = 1;
        let gd_sector: u64 = 2;
        let gt0_sector: u64 = 3;
        let first_grain_sector: u64 = 4;

        let total_data_sectors =
            first_grain_sector + (populated_grains.len() as u64) * grain_size_sectors;
        let total_sectors = if use_footer {
            total_data_sectors + 2 // footer header + EOS marker
        } else {
            total_data_sectors
        };
        let mut img = vec![0u8; (total_sectors * 512) as usize];

        let mut hdr = [0u8; 512];
        write_u32_le(&mut hdr, 0, VMDK_MAGIC);
        write_u32_le(&mut hdr, 4, 1); // version
        write_u32_le(&mut hdr, 8, flags);
        write_u64_le(&mut hdr, 12, capacity_sectors);
        write_u64_le(&mut hdr, 20, grain_size_sectors);
        write_u64_le(&mut hdr, 28, desc_sector);
        write_u64_le(&mut hdr, 36, 1); // descriptor size = 1 sector
        write_u32_le(&mut hdr, 44, num_gtes_per_gt);
        write_u64_le(&mut hdr, 48, 0); // rgd_offset
        write_u64_le(&mut hdr, 56, gd_sector);
        write_u64_le(&mut hdr, 64, first_grain_sector); // overhead

        if use_footer {
            let mut top_hdr = hdr;
            write_u64_le(&mut top_hdr, 56, u64::MAX);
            img[0..512].copy_from_slice(&top_hdr);
            let footer_off = img.len() - 1024;
            img[footer_off..footer_off + 512].copy_from_slice(&hdr);
        } else {
            img[0..512].copy_from_slice(&hdr);
        }

        // Embedded descriptor at sector 1.
        let desc = format!(
            "# Disk DescriptorFile\nversion=1\nCID=12345678\nparentCID=ffffffff\ncreateType=\"monolithicSparse\"\n\n# Extent description\nRW {capacity_sectors} SPARSE \"test-disk.vmdk\"\n\n# The Disk Data Base\nddb.adapterType = \"ide\"\nddb.virtualHWVersion = \"4\"\n"
        );
        img[512..512 + desc.len()].copy_from_slice(desc.as_bytes());

        // L1 GD at sector 2: entry 0 -> gt0_sector.
        let gd_off = (gd_sector * 512) as usize;
        write_u32_le(&mut img, gd_off, gt0_sector as u32);

        // L2 GT0 at sector 3.
        let gt_off = (gt0_sector * 512) as usize;
        for &z_idx in explicit_zero_grains {
            write_u32_le(&mut img, gt_off + z_idx * 4, VMDK_GTE_ZERO);
        }
        let mut next_sector = first_grain_sector;
        for (grain_idx, data) in populated_grains {
            write_u32_le(&mut img, gt_off + grain_idx * 4, next_sector as u32);
            let byte_off = (next_sector * 512) as usize;
            img[byte_off..byte_off + data.len()].copy_from_slice(data);
            next_sector += grain_size_sectors;
        }

        MemoryBlockDevice::new(img, 512)
    }

    #[test]
    fn vmdk_parses_header_and_descriptor() {
        let backing = build_test_vmdk(32, 4, VMDK_FLAG_VALID_NEWLINE, &[], &[], false);
        let dev = VmdkSparseDevice::open(backing).unwrap();

        assert_eq!(dev.header().version, 1);
        assert_eq!(dev.header().capacity_sectors, 32);
        assert_eq!(dev.header().grain_size_sectors, 4);
        assert_eq!(dev.grain_bytes(), 2048);
        assert_eq!(dev.byte_len(), 32 * 512);

        let desc = dev.descriptor().expect("embedded descriptor");
        assert_eq!(desc.version, Some(1));
        assert_eq!(desc.cid.as_deref(), Some("12345678"));
        assert_eq!(desc.parent_cid.as_deref(), Some("ffffffff"));
        assert_eq!(desc.create_type.as_deref(), Some("monolithicSparse"));
        assert_eq!(desc.extents.len(), 1);
        assert_eq!(desc.extents[0].access, "RW");
        assert_eq!(desc.extents[0].size_sectors, 32);
        assert_eq!(desc.extents[0].extent_type, "SPARSE");
        assert_eq!(desc.extents[0].filename, "test-disk.vmdk");
        assert_eq!(desc.ddb.get("ddb.adapterType").map(String::as_str), Some("ide"));
    }

    #[test]
    fn vmdk_l1_l2_lookup_zero_grain_fast_path_and_cow_writes() {
        // 32 sectors = 16384 bytes; grain_size = 4 sectors (2048 bytes), 8 grains total.
        // GT0 covers grains 0..4; GT1 (grains 4..8) has GDE == 0 (unallocated).
        // Grain 0: allocated with 0xAA.
        // Grain 1: explicit zero grain (GTE == 1 with ZEROED_GTE flag).
        // Grain 2: unallocated (GTE == 0).
        // Grain 3: allocated with 0xCC.
        let g0 = vec![0xAAu8; 2048];
        let g3 = vec![0xCCu8; 2048];
        let backing = build_test_vmdk(
            32,
            4,
            VMDK_FLAG_VALID_NEWLINE | VMDK_FLAG_ZEROED_GTE,
            &[(0, g0.clone()), (3, g3.clone())],
            &[1],
            false,
        );
        let original_backing = backing.as_slice().to_vec();
        let mut dev = VmdkSparseDevice::open(backing).unwrap();

        assert!(dev.is_grain_allocated(0).unwrap());
        assert!(!dev.is_grain_allocated(1).unwrap());
        assert!(!dev.is_grain_allocated(2).unwrap());
        assert!(dev.is_grain_allocated(3).unwrap());
        assert!(!dev.is_grain_allocated(5).unwrap());

        // Read across grains 0, 1, 2, 3, and 4 (unallocated GT1).
        let mut buf = vec![0xFFu8; 5 * 2048];
        dev.read_at(0, &mut buf).unwrap();
        assert_eq!(&buf[0..2048], &g0[..]);
        assert!(buf[2048..4096].iter().all(|&b| b == 0));
        assert!(buf[4096..6144].iter().all(|&b| b == 0));
        assert_eq!(&buf[6144..8192], &g3[..]);
        assert!(buf[8192..10240].iter().all(|&b| b == 0));

        // COW write spanning end of grain 0 and start of zero grain 1.
        let patch = vec![0x55u8; 512];
        dev.write_at(1792, &patch).unwrap();
        assert_eq!(dev.dirty_grain_count(), 2);
        assert!(dev.is_grain_allocated(1).unwrap());

        // Backing image was not mutated.
        assert_eq!(dev.backing().as_slice(), original_backing.as_slice());

        // Verify merged read.
        let mut verify = vec![0u8; 4096];
        dev.read_at(0, &mut verify).unwrap();
        assert!(verify[..1792].iter().all(|&b| b == 0xAA));
        assert!(verify[1792..2304].iter().all(|&b| b == 0x55));
        assert!(verify[2304..4096].iter().all(|&b| b == 0x00));

        // Clear COW reverts to base.
        dev.clear_cow_grains();
        assert_eq!(dev.dirty_grain_count(), 0);
        dev.read_at(0, &mut verify).unwrap();
        assert_eq!(&verify[0..2048], &g0[..]);
        assert!(verify[2048..4096].iter().all(|&b| b == 0));
    }

    #[test]
    fn vmdk_stream_optimized_footer_header() {
        let g0 = vec![0x42u8; 2048];
        let backing = build_test_vmdk(16, 4, VMDK_FLAG_VALID_NEWLINE, &[(0, g0.clone())], &[], true);
        let mut dev = VmdkSparseDevice::open(backing).unwrap();

        let mut out = vec![0u8; 2048];
        dev.read_at(0, &mut out).unwrap();
        assert_eq!(out, g0);
    }

    #[test]
    fn vmdk_rejects_bad_magic() {
        let backing = MemoryBlockDevice::zeroed(1024, 512);
        assert!(matches!(
            VmdkSparseDevice::open(backing),
            Err(IoError::InvalidFormat(_))
        ));
    }
}
