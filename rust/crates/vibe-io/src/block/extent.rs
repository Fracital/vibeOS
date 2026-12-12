//! Catalog / vpack sparse extent-backed [`BlockDevice`] and VEXT v1 map codec.
//!
//! Maps virtual disk byte ranges onto sparse, sorted, non-overlapping extents
//! backed by an on-demand [`ExtentBacking`], with binary-search lookup and a
//! copy-on-write sector overlay for writes.

use std::collections::{BTreeMap, BTreeSet};

use super::{BlockDevice, DEFAULT_SECTOR_SIZE, IoError, IoResult, check_bounds};

/// Magic bytes for the VEXT binary extent-map format (`"VEXT"`).
pub const VEXT_MAGIC: [u8; 4] = *b"VEXT";

/// Supported VEXT binary format version.
pub const VEXT_VERSION: u16 = 1;

const VEXT_HEADER_BYTES: usize = 28;

/// A contiguous virtual disk range mapped onto an external backing pack.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Extent {
    /// Starting byte offset on the virtual disk.
    pub offset: u64,
    /// Length of the mapped region in bytes.
    pub len: u64,
    /// Identifier of the backing store / vpack holding these bytes.
    pub backing_id: u32,
    /// Starting byte offset within the backing store.
    pub backing_offset: u64,
}

impl Extent {
    /// Exclusive end byte offset on the virtual disk (`offset + len`).
    pub fn end(&self) -> u64 {
        self.offset.saturating_add(self.len)
    }
}

/// On-demand reader for backing packs referenced by an [`ExtentBlockDevice`].
pub trait ExtentBacking {
    /// Reads `buf.len()` bytes from `backing_id` starting at `backing_offset`.
    fn read_backing(
        &mut self,
        backing_id: u32,
        backing_offset: u64,
        buf: &mut [u8],
    ) -> IoResult<()>;

    /// Returns `true` if `backing_id` is currently available without fetching.
    fn is_loaded(&self, _backing_id: u32) -> bool {
        true
    }
}

/// In-memory [`ExtentBacking`] storing loaded pack buffers by `backing_id`.
#[derive(Debug, Clone, Default)]
pub struct MemoryExtentBacking {
    packs: BTreeMap<u32, Vec<u8>>,
}

impl MemoryExtentBacking {
    /// Creates an empty in-memory backing store.
    pub fn new() -> Self {
        Self {
            packs: BTreeMap::new(),
        }
    }

    /// Inserts or replaces the byte buffer for `backing_id`.
    pub fn set_backing(&mut self, backing_id: u32, data: Vec<u8>) {
        self.packs.insert(backing_id, data);
    }

    /// Removes `backing_id` from memory.
    pub fn remove_backing(&mut self, backing_id: u32) -> Option<Vec<u8>> {
        self.packs.remove(&backing_id)
    }

    /// Returns a slice of `backing_id` if loaded.
    pub fn get_backing(&self, backing_id: u32) -> Option<&[u8]> {
        self.packs.get(&backing_id).map(Vec::as_slice)
    }
}

impl ExtentBacking for MemoryExtentBacking {
    fn read_backing(
        &mut self,
        backing_id: u32,
        backing_offset: u64,
        buf: &mut [u8],
    ) -> IoResult<()> {
        let Some(pack) = self.packs.get(&backing_id) else {
            return Err(IoError::BackingUnavailable {
                backing_id,
                offset: backing_offset,
            });
        };
        if buf.is_empty() {
            return Ok(());
        }
        let pack_len = pack.len() as u64;
        if backing_offset >= pack_len {
            buf.fill(0);
            return Ok(());
        }
        let start = backing_offset as usize;
        let avail = (pack.len() - start).min(buf.len());
        buf[..avail].copy_from_slice(&pack[start..start + avail]);
        if avail < buf.len() {
            buf[avail..].fill(0);
        }
        Ok(())
    }

    fn is_loaded(&self, backing_id: u32) -> bool {
        self.packs.contains_key(&backing_id)
    }
}

/// Dirty sector snapshot entry for [`ExtentBlockDevice`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirtySector {
    pub lba: u64,
    pub data: Vec<u8>,
}

/// Sparse extent-backed [`BlockDevice`] with binary-search lookup and a
/// copy-on-write sector overlay for writes.
#[derive(Debug)]
pub struct ExtentBlockDevice<E: ExtentBacking> {
    byte_len: u64,
    sector_size: usize,
    extents: Vec<Extent>,
    backing: E,
    dirty_sectors: BTreeMap<u64, Vec<u8>>,
    read_only: bool,
}

impl<E: ExtentBacking> ExtentBlockDevice<E> {
    /// Creates a new extent-backed device.
    ///
    /// Validates that `sector_size > 0` and that `extents` are sorted by
    /// `offset`, non-empty (`len > 0`), and non-overlapping.
    pub fn new(
        byte_len: u64,
        sector_size: usize,
        extents: Vec<Extent>,
        backing: E,
    ) -> IoResult<Self> {
        if sector_size == 0 {
            return Err(IoError::InvalidFormat(
                "extent block device sector_size must be non-zero".to_string(),
            ));
        }

        let mut prev_end = 0u64;
        for (i, ext) in extents.iter().enumerate() {
            if ext.len == 0 {
                return Err(IoError::InvalidFormat(format!(
                    "extent {i} has zero length"
                )));
            }
            let end = ext.offset.checked_add(ext.len).ok_or_else(|| {
                IoError::InvalidFormat(format!("extent {i} byte range overflows u64"))
            })?;
            if i > 0 && ext.offset < prev_end {
                return Err(IoError::InvalidFormat(format!(
                    "extents must be sorted and non-overlapping: extent {i} starts at {}, previous ended at {prev_end}",
                    ext.offset
                )));
            }
            if end > byte_len {
                return Err(IoError::InvalidFormat(format!(
                    "extent {i} end ({end}) exceeds device byte_len ({byte_len})"
                )));
            }
            prev_end = end;
        }

        Ok(Self {
            byte_len,
            sector_size,
            extents,
            backing,
            dirty_sectors: BTreeMap::new(),
            read_only: false,
        })
    }

    /// Configures read-only mode on this device.
    pub fn with_read_only(mut self, read_only: bool) -> Self {
        self.read_only = read_only;
        self
    }

    /// Returns the sorted slice of extents.
    pub fn extents(&self) -> &[Extent] {
        &self.extents
    }

    /// Returns a reference to the backing store.
    pub fn backing(&self) -> &E {
        &self.backing
    }

    /// Returns a mutable reference to the backing store.
    pub fn backing_mut(&mut self) -> &mut E {
        &mut self.backing
    }

    /// Binary search returning the index of the extent covering `byte_offset`.
    pub fn find_extent_index(&self, byte_offset: u64) -> Option<usize> {
        let mut lo = 0usize;
        let mut hi = self.extents.len();
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let ext = &self.extents[mid];
            if byte_offset < ext.offset {
                hi = mid;
            } else if byte_offset >= ext.end() {
                lo = mid + 1;
            } else {
                return Some(mid);
            }
        }
        None
    }

    /// Returns the extent covering `byte_offset`, or `None` if in a sparse hole.
    pub fn find_extent(&self, byte_offset: u64) -> Option<&Extent> {
        self.find_extent_index(byte_offset)
            .map(|idx| &self.extents[idx])
    }

    /// Lower bound: first extent index whose end (`offset + len`) is strictly greater than `byte_offset`.
    fn find_first_extent_ending_after(&self, byte_offset: u64) -> usize {
        let mut lo = 0usize;
        let mut hi = self.extents.len();
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if self.extents[mid].end() <= byte_offset {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        lo
    }

    /// Returns all unique `backing_id`s overlapping `[byte_offset, byte_offset + len)` in disk order.
    pub fn collect_backing_ids(&self, byte_offset: u64, len: u64) -> Vec<u32> {
        if len == 0 || self.extents.is_empty() {
            return Vec::new();
        }
        let end = byte_offset.saturating_add(len);
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();
        for ext in &self.extents[self.find_first_extent_ending_after(byte_offset)..] {
            if ext.offset >= end {
                break;
            }
            if seen.insert(ext.backing_id) {
                out.push(ext.backing_id);
            }
        }
        out
    }

    /// Returns all unloaded `backing_id`s overlapping `[byte_offset, byte_offset + len)` in disk order.
    pub fn collect_missing_backing_ids(&self, byte_offset: u64, len: u64) -> Vec<u32> {
        self.collect_backing_ids(byte_offset, len)
            .into_iter()
            .filter(|&id| !self.backing.is_loaded(id))
            .collect()
    }

    /// Returns the number of modified sectors in the COW overlay.
    pub fn dirty_sector_count(&self) -> usize {
        self.dirty_sectors.len()
    }

    /// Exports all dirty sectors sorted by LBA.
    pub fn export_dirty_sectors(&self) -> Vec<DirtySector> {
        self.dirty_sectors
            .iter()
            .map(|(&lba, data)| DirtySector {
                lba,
                data: data.clone(),
            })
            .collect()
    }

    /// Replaces the COW dirty-sector overlay with `sectors`.
    pub fn import_dirty_sectors(&mut self, sectors: &[DirtySector]) -> IoResult<()> {
        let total_sectors = self.byte_len.div_ceil(self.sector_size as u64);
        let mut imported = BTreeMap::new();
        for entry in sectors {
            if entry.data.len() != self.sector_size {
                return Err(IoError::InvalidFormat(format!(
                    "dirty sector {} has length {}, expected {}",
                    entry.lba,
                    entry.data.len(),
                    self.sector_size
                )));
            }
            if entry.lba >= total_sectors {
                return Err(IoError::OutOfBounds {
                    offset: entry.lba.saturating_mul(self.sector_size as u64),
                    len: self.sector_size,
                    capacity: self.byte_len,
                });
            }
            imported.insert(entry.lba, entry.data.clone());
        }
        self.dirty_sectors = imported;
        Ok(())
    }

    /// Discards all dirty sectors in the COW overlay.
    pub fn clear_dirty_sectors(&mut self) {
        self.dirty_sectors.clear();
    }

    fn read_from_extents(&mut self, offset: u64, buf: &mut [u8]) -> IoResult<()> {
        let mut cur = offset;
        let mut out_pos = 0usize;
        let mut remaining = buf.len();
        let mut ext_idx = self.find_first_extent_ending_after(cur);

        while remaining > 0 {
            if ext_idx >= self.extents.len() {
                buf[out_pos..out_pos + remaining].fill(0);
                break;
            }
            let ext = self.extents[ext_idx];
            if cur < ext.offset {
                let hole = (remaining as u64).min(ext.offset - cur) as usize;
                buf[out_pos..out_pos + hole].fill(0);
                cur += hole as u64;
                out_pos += hole;
                remaining -= hole;
                continue;
            }

            let take = (remaining as u64).min(ext.end() - cur) as usize;
            let backing_off = ext.backing_offset + (cur - ext.offset);
            self.backing
                .read_backing(ext.backing_id, backing_off, &mut buf[out_pos..out_pos + take])?;
            cur += take as u64;
            out_pos += take;
            remaining -= take;
            if cur >= ext.end() {
                ext_idx += 1;
            }
        }

        Ok(())
    }
}

impl<E: ExtentBacking> BlockDevice for ExtentBlockDevice<E> {
    fn sector_size(&self) -> usize {
        self.sector_size
    }

    fn byte_len(&self) -> u64 {
        self.byte_len
    }

    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> IoResult<()> {
        check_bounds(offset, buf.len(), self.byte_len)?;
        if buf.is_empty() {
            return Ok(());
        }

        // Read base bytes from the extent table first.
        self.read_from_extents(offset, buf)?;

        // Overlay any dirty COW sectors intersecting [offset, offset + buf.len()).
        if !self.dirty_sectors.is_empty() {
            let ss = self.sector_size as u64;
            let first_lba = offset / ss;
            let last_lba = (offset + buf.len() as u64 - 1) / ss;
            let read_end = offset + buf.len() as u64;

            for (&lba, sector_data) in self.dirty_sectors.range(first_lba..=last_lba) {
                let sec_start = lba * ss;
                let sec_end = sec_start + ss;
                let overlap_start = offset.max(sec_start);
                let overlap_end = read_end.min(sec_end);
                if overlap_start < overlap_end {
                    let dst_off = (overlap_start - offset) as usize;
                    let src_off = (overlap_start - sec_start) as usize;
                    let len = (overlap_end - overlap_start) as usize;
                    buf[dst_off..dst_off + len]
                        .copy_from_slice(&sector_data[src_off..src_off + len]);
                }
            }
        }

        Ok(())
    }

    fn write_at(&mut self, offset: u64, buf: &[u8]) -> IoResult<()> {
        if self.read_only {
            return Err(IoError::ReadOnly);
        }
        check_bounds(offset, buf.len(), self.byte_len)?;
        if buf.is_empty() {
            return Ok(());
        }

        let ss = self.sector_size as u64;
        let mut cur = offset;
        let mut src_pos = 0usize;

        while src_pos < buf.len() {
            let lba = cur / ss;
            let sec_start = lba * ss;
            let sec_off = (cur - sec_start) as usize;
            let take = (buf.len() - src_pos).min(self.sector_size - sec_off);

            if !self.dirty_sectors.contains_key(&lba) {
                let mut sector = vec![0u8; self.sector_size];
                let valid_len = ((self.byte_len - sec_start) as usize).min(self.sector_size);
                if sec_off > 0 || take < valid_len {
                    self.read_from_extents(sec_start, &mut sector[..valid_len])?;
                }
                self.dirty_sectors.insert(lba, sector);
            }

            let sector = self
                .dirty_sectors
                .get_mut(&lba)
                .expect("dirty sector just inserted");
            sector[sec_off..sec_off + take].copy_from_slice(&buf[src_pos..src_pos + take]);

            cur += take as u64;
            src_pos += take;
        }

        Ok(())
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }
}

/// Sector-level extent entry as stored in a VEXT v1 catalog map.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VextExtent {
    pub lba_start: u64,
    pub lba_count: u64,
    pub pack_id: u32,
    pub pack_byte_offset: u64,
}

/// Parsed VEXT v1 catalog extent map (wire-compatible with `catalogExtentBlockDevice.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VextMap {
    pub total_sectors: u64,
    pub sector_size: u32,
    pub pack_urls: Vec<String>,
    pub extents: Vec<VextExtent>,
}

impl VextMap {
    /// Total virtual disk capacity in bytes.
    pub fn byte_len(&self) -> Option<u64> {
        self.total_sectors.checked_mul(self.sector_size as u64)
    }

    /// Converts sector-addressed VEXT extents into byte-addressed [`Extent`] records.
    pub fn to_byte_extents(&self) -> IoResult<Vec<Extent>> {
        let ss = self.sector_size as u64;
        let mut out = Vec::with_capacity(self.extents.len());
        for (i, e) in self.extents.iter().enumerate() {
            let offset = e.lba_start.checked_mul(ss).ok_or_else(|| {
                IoError::InvalidFormat(format!("VEXT extent {i} offset overflow"))
            })?;
            let len = e.lba_count.checked_mul(ss).ok_or_else(|| {
                IoError::InvalidFormat(format!("VEXT extent {i} length overflow"))
            })?;
            out.push(Extent {
                offset,
                len,
                backing_id: e.pack_id,
                backing_offset: e.pack_byte_offset,
            });
        }
        Ok(out)
    }
}

/// Returns `true` if `bytes` begins with the 4-byte `"VEXT"` header magic.
pub fn is_vext_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes[0..4] == VEXT_MAGIC
}

fn write_var_u64(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push(((value as u8) & 0x7F) | 0x80);
        value >>= 7;
    }
    out.push((value as u8) & 0x7F);
}

fn write_var_i64(out: &mut Vec<u8>, value: i64) {
    let encoded = ((value << 1) ^ (value >> 63)) as u64;
    write_var_u64(out, encoded);
}

fn read_var_u64(buf: &[u8], pos: &mut usize, label: &str) -> IoResult<u64> {
    let mut val = 0u64;
    let mut shift = 0u32;
    loop {
        if *pos >= buf.len() {
            return Err(IoError::InvalidFormat(format!(
                "truncated VEXT varuint ({label})"
            )));
        }
        let b = buf[*pos];
        *pos += 1;
        if shift >= 64 {
            return Err(IoError::InvalidFormat(format!(
                "VEXT varuint overflow ({label})"
            )));
        }
        val |= ((b & 0x7F) as u64) << shift;
        if (b & 0x80) == 0 {
            return Ok(val);
        }
        shift += 7;
    }
}

fn read_var_i64(buf: &[u8], pos: &mut usize, label: &str) -> IoResult<i64> {
    let zz = read_var_u64(buf, pos, label)?;
    Ok(((zz >> 1) as i64) ^ (-((zz & 1) as i64)))
}

/// Serializes a [`VextMap`] into the uncompressed VEXT v1 binary format.
pub fn serialize_vext(map: &VextMap) -> IoResult<Vec<u8>> {
    let sector_size = if map.sector_size == 0 {
        DEFAULT_SECTOR_SIZE as u32
    } else {
        map.sector_size
    };
    let pack_count = u32::try_from(map.pack_urls.len()).map_err(|_| {
        IoError::InvalidFormat("VEXT pack count exceeds u32::MAX".to_string())
    })?;
    let extent_count = u32::try_from(map.extents.len()).map_err(|_| {
        IoError::InvalidFormat("VEXT extent count exceeds u32::MAX".to_string())
    })?;

    let mut out = Vec::with_capacity(
        VEXT_HEADER_BYTES + map.pack_urls.len() * 48 + map.extents.len() * 6,
    );
    out.extend_from_slice(&VEXT_MAGIC);
    out.extend_from_slice(&VEXT_VERSION.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // flags
    out.extend_from_slice(&map.total_sectors.to_le_bytes());
    out.extend_from_slice(&sector_size.to_le_bytes());
    out.extend_from_slice(&pack_count.to_le_bytes());
    out.extend_from_slice(&extent_count.to_le_bytes());

    for (i, url) in map.pack_urls.iter().enumerate() {
        let bytes = url.as_bytes();
        let url_len = u16::try_from(bytes.len()).map_err(|_| {
            IoError::InvalidFormat(format!("VEXT pack URL at index {i} exceeds 65535 bytes"))
        })?;
        out.extend_from_slice(&url_len.to_le_bytes());
        out.extend_from_slice(bytes);
    }

    let mut prev_lba_end = 0u64;
    let mut prev_pack_id = 0u32;
    let mut prev_pack_end_offset = 0u64;

    for (i, ext) in map.extents.iter().enumerate() {
        if ext.lba_start < prev_lba_end {
            return Err(IoError::InvalidFormat(format!(
                "VEXT extents must be sorted and non-overlapping (extent {i} starts at {}, previous ended at {prev_lba_end})",
                ext.lba_start
            )));
        }
        if ext.pack_id >= pack_count {
            return Err(IoError::InvalidFormat(format!(
                "VEXT extent {i} references pack_id {}, but pack_count is {pack_count}",
                ext.pack_id
            )));
        }

        let lba_gap = ext.lba_start - prev_lba_end;
        let expected_off = if ext.pack_id == prev_pack_id {
            prev_pack_end_offset
        } else {
            0
        };
        let delta_off = (ext.pack_byte_offset as i128) - (expected_off as i128);
        let delta_off_i64 = i64::try_from(delta_off).map_err(|_| {
            IoError::InvalidFormat(format!("VEXT extent {i} pack offset delta overflows i64"))
        })?;

        write_var_u64(&mut out, lba_gap);
        write_var_u64(&mut out, ext.lba_count);
        write_var_u64(&mut out, ext.pack_id as u64);
        write_var_i64(&mut out, delta_off_i64);

        prev_lba_end = ext.lba_start + ext.lba_count;
        prev_pack_id = ext.pack_id;
        prev_pack_end_offset = ext.pack_byte_offset + ext.lba_count * (sector_size as u64);
    }

    Ok(out)
}

/// Parses an uncompressed VEXT v1 binary extent map.
pub fn parse_vext(raw: &[u8]) -> IoResult<VextMap> {
    if raw.len() < VEXT_HEADER_BYTES || !is_vext_bytes(raw) {
        return Err(IoError::InvalidFormat(
            "invalid VEXT map: missing VEXT header".to_string(),
        ));
    }
    let version = u16::from_le_bytes([raw[4], raw[5]]);
    if version != VEXT_VERSION {
        return Err(IoError::Unsupported(format!(
            "unsupported VEXT version {version} (expected {VEXT_VERSION})"
        )));
    }
    let total_sectors = u64::from_le_bytes([
        raw[8], raw[9], raw[10], raw[11], raw[12], raw[13], raw[14], raw[15],
    ]);
    let sector_size = u32::from_le_bytes([raw[16], raw[17], raw[18], raw[19]]);
    let pack_count = u32::from_le_bytes([raw[20], raw[21], raw[22], raw[23]]) as usize;
    let extent_count = u32::from_le_bytes([raw[24], raw[25], raw[26], raw[27]]) as usize;

    let mut pos = VEXT_HEADER_BYTES;
    let mut pack_urls = Vec::with_capacity(pack_count);
    for i in 0..pack_count {
        if pos + 2 > raw.len() {
            return Err(IoError::InvalidFormat(format!(
                "truncated VEXT pack URL length at index {i}"
            )));
        }
        let url_len = u16::from_le_bytes([raw[pos], raw[pos + 1]]) as usize;
        pos += 2;
        if pos + url_len > raw.len() {
            return Err(IoError::InvalidFormat(format!(
                "truncated VEXT pack URL bytes at index {i}"
            )));
        }
        let url = std::str::from_utf8(&raw[pos..pos + url_len])
            .map_err(|e| IoError::InvalidFormat(format!("invalid UTF-8 in VEXT pack URL {i}: {e}")))?
            .to_string();
        pos += url_len;
        pack_urls.push(url);
    }

    let mut extents = Vec::with_capacity(extent_count);
    let mut prev_lba_end = 0u64;
    let mut prev_pack_id = 0u32;
    let mut prev_pack_end_offset = 0u64;

    for i in 0..extent_count {
        let lba_gap = read_var_u64(raw, &mut pos, "lba_gap")?;
        let lba_count = read_var_u64(raw, &mut pos, "lba_count")?;
        let pack_id_u64 = read_var_u64(raw, &mut pos, "pack_id")?;
        let pack_id = u32::try_from(pack_id_u64).map_err(|_| {
            IoError::InvalidFormat(format!("VEXT extent {i} pack_id exceeds u32::MAX"))
        })?;
        let delta_off = read_var_i64(raw, &mut pos, "delta_off")?;

        let lba_start = prev_lba_end.checked_add(lba_gap).ok_or_else(|| {
            IoError::InvalidFormat(format!("VEXT extent {i} lba_start overflow"))
        })?;
        let expected_off = if pack_id == prev_pack_id {
            prev_pack_end_offset
        } else {
            0
        };
        let pack_byte_offset_i128 = (expected_off as i128) + (delta_off as i128);
        if pack_byte_offset_i128 < 0 {
            return Err(IoError::InvalidFormat(format!(
                "VEXT extent {i} computed negative pack_byte_offset"
            )));
        }
        let pack_byte_offset = u64::try_from(pack_byte_offset_i128).map_err(|_| {
            IoError::InvalidFormat(format!("VEXT extent {i} pack_byte_offset overflow"))
        })?;

        extents.push(VextExtent {
            lba_start,
            lba_count,
            pack_id,
            pack_byte_offset,
        });

        prev_lba_end = lba_start.checked_add(lba_count).ok_or_else(|| {
            IoError::InvalidFormat(format!("VEXT extent {i} lba_end overflow"))
        })?;
        prev_pack_id = pack_id;
        prev_pack_end_offset = pack_byte_offset
            .checked_add(lba_count.saturating_mul(sector_size as u64))
            .ok_or_else(|| {
                IoError::InvalidFormat(format!("VEXT extent {i} pack_end_offset overflow"))
            })?;
    }

    Ok(VextMap {
        total_sectors,
        sector_size,
        pack_urls,
        extents,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extent_binary_search_holes_and_cow_writes() {
        let mut backing = MemoryExtentBacking::new();
        backing.set_backing(0, vec![0x11u8; 1024]);
        backing.set_backing(1, vec![0x22u8; 1024]);

        // Disk is 10 sectors (5120 bytes):
        // [0..1024)     -> pack 0 @ 0
        // [1024..2048)  -> sparse hole (zeros)
        // [2048..3072)  -> pack 1 @ 0
        // [3072..5120)  -> sparse hole (zeros)
        let extents = vec![
            Extent {
                offset: 0,
                len: 1024,
                backing_id: 0,
                backing_offset: 0,
            },
            Extent {
                offset: 2048,
                len: 1024,
                backing_id: 1,
                backing_offset: 0,
            },
        ];

        let mut dev = ExtentBlockDevice::new(5120, 512, extents, backing).unwrap();
        assert_eq!(dev.find_extent_index(0), Some(0));
        assert_eq!(dev.find_extent_index(1023), Some(0));
        assert_eq!(dev.find_extent_index(1024), None);
        assert_eq!(dev.find_extent_index(2048), Some(1));
        assert_eq!(dev.find_extent_index(3072), None);

        assert_eq!(dev.collect_backing_ids(0, 5120), vec![0, 1]);
        assert_eq!(dev.collect_missing_backing_ids(0, 5120), Vec::<u32>::new());

        // Read across extent 0, hole, extent 1, and trailing hole.
        let mut full = vec![0xFFu8; 4096];
        dev.read_at(0, &mut full).unwrap();
        assert!(full[0..1024].iter().all(|&b| b == 0x11));
        assert!(full[1024..2048].iter().all(|&b| b == 0x00));
        assert!(full[2048..3072].iter().all(|&b| b == 0x22));
        assert!(full[3072..4096].iter().all(|&b| b == 0x00));

        // Partial unaligned COW write crossing sector 1 (pack 0) into sector 2 (hole).
        dev.write_at(900, &[0x77u8; 300]).unwrap();
        assert_eq!(dev.dirty_sector_count(), 2);

        let mut verify = vec![0u8; 2048];
        dev.read_at(0, &mut verify).unwrap();
        assert!(verify[0..900].iter().all(|&b| b == 0x11));
        assert!(verify[900..1200].iter().all(|&b| b == 0x77));
        assert!(verify[1200..2048].iter().all(|&b| b == 0x00));

        // Snapshot export / import round-trip.
        let dirty = dev.export_dirty_sectors();
        assert_eq!(dirty.len(), 2);
        dev.clear_dirty_sectors();
        assert_eq!(dev.dirty_sector_count(), 0);
        dev.import_dirty_sectors(&dirty).unwrap();

        let mut verify2 = vec![0u8; 2048];
        dev.read_at(0, &mut verify2).unwrap();
        assert_eq!(verify2, verify);
    }

    #[test]
    fn extent_reports_missing_backing_on_demand() {
        let backing = MemoryExtentBacking::new();
        let extents = vec![Extent {
            offset: 512,
            len: 512,
            backing_id: 7,
            backing_offset: 0,
        }];
        let mut dev = ExtentBlockDevice::new(2048, 512, extents, backing).unwrap();
        assert_eq!(dev.collect_missing_backing_ids(0, 2048), vec![7]);

        let mut buf = [0u8; 512];
        assert!(matches!(
            dev.read_sectors(1, &mut buf),
            Err(IoError::BackingUnavailable {
                backing_id: 7,
                offset: 0
            })
        ));

        // Load pack 7 on demand and retry.
        dev.backing_mut().set_backing(7, vec![0x9Au8; 512]);
        assert_eq!(dev.collect_missing_backing_ids(0, 2048), Vec::<u32>::new());
        dev.read_sectors(1, &mut buf).unwrap();
        assert!(buf.iter().all(|&b| b == 0x9A));
    }

    #[test]
    fn extent_rejects_overlapping_or_unsorted_table() {
        let backing = MemoryExtentBacking::new();
        let bad = vec![
            Extent {
                offset: 0,
                len: 1024,
                backing_id: 0,
                backing_offset: 0,
            },
            Extent {
                offset: 512,
                len: 512,
                backing_id: 0,
                backing_offset: 512,
            },
        ];
        assert!(matches!(
            ExtentBlockDevice::new(4096, 512, bad, backing),
            Err(IoError::InvalidFormat(_))
        ));
    }

    #[test]
    fn vext_serialize_and_parse_roundtrip() {
        let map = VextMap {
            total_sectors: 1000,
            sector_size: 512,
            pack_urls: vec!["pack-000.vpack.br".to_string(), "pack-001.vpack.br".to_string()],
            extents: vec![
                VextExtent {
                    lba_start: 0,
                    lba_count: 16,
                    pack_id: 0,
                    pack_byte_offset: 0,
                },
                VextExtent {
                    lba_start: 64,
                    lba_count: 32,
                    pack_id: 1,
                    pack_byte_offset: 4096,
                },
                VextExtent {
                    lba_start: 100,
                    lba_count: 8,
                    pack_id: 1,
                    pack_byte_offset: 1024, // negative delta from expected offset
                },
            ],
        };

        let bytes = serialize_vext(&map).unwrap();
        assert!(is_vext_bytes(&bytes));
        let parsed = parse_vext(&bytes).unwrap();
        assert_eq!(parsed, map);

        let byte_extents = parsed.to_byte_extents().unwrap();
        assert_eq!(byte_extents.len(), 3);
        assert_eq!(byte_extents[1].offset, 64 * 512);
        assert_eq!(byte_extents[1].len, 32 * 512);
        assert_eq!(byte_extents[2].backing_offset, 1024);
    }
}
