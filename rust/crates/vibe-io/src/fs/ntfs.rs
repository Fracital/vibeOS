//! NTFS read-only boot and extent filesystem with LZNT1 decompression.
//!
//! Provides parity with `src/dos/ntfsBootReader.ts` and `src/dos/ntfsExtentMap.ts`:
//! - `$Boot` BPB parsing and MBR/GPT NTFS partition discovery.
//! - MFT record reading with Update Sequence Array (USA) fixup validation.
//! - Attribute iteration (`$STANDARD_INFORMATION`, `$ATTRIBUTE_LIST`, `$FILE_NAME`,
//!   `$DATA`, `$INDEX_ROOT`, `$INDEX_ALLOCATION`).
//! - Resident, non-resident, sparse, and LZNT1-compressed stream decoding.
//! - Full MFT extent map extraction ([`NtfsVolume`], [`NtfsExtentIndex`]).
//! - Directory listing and case-insensitive path resolution via [`Filesystem`].

use std::collections::{BTreeMap, BTreeSet};

use crate::fs::{DirEntry, FileKind, Filesystem, FsError, FsResult, Metadata, S_IFDIR, S_IFREG};

const SECTOR_SIZE: usize = 512;

pub const ATTR_STANDARD_INFORMATION: u32 = 0x10;
pub const ATTR_ATTRIBUTE_LIST: u32 = 0x20;
pub const ATTR_FILE_NAME: u32 = 0x30;
pub const ATTR_DATA: u32 = 0x80;
pub const ATTR_INDEX_ROOT: u32 = 0x90;
pub const ATTR_INDEX_ALLOCATION: u32 = 0xA0;

const ATTR_FLAG_COMPRESSED: u16 = 0x0001;
const ATTR_FLAG_SPARSE: u16 = 0x8000;

/// Sector-oriented read-only block reader for NTFS volumes (512-byte sectors).
pub trait NtfsSectorReader {
    fn read_sectors(&self, lba: u64, count: u32) -> FsResult<Vec<u8>>;
}

impl NtfsSectorReader for Vec<u8> {
    fn read_sectors(&self, lba: u64, count: u32) -> FsResult<Vec<u8>> {
        self.as_slice().read_sectors(lba, count)
    }
}

impl NtfsSectorReader for &[u8] {
    fn read_sectors(&self, lba: u64, count: u32) -> FsResult<Vec<u8>> {
        let start = (lba as usize)
            .checked_mul(SECTOR_SIZE)
            .ok_or_else(|| FsError::Io("NTFS sector offset overflow".into()))?;
        let len = (count as usize)
            .checked_mul(SECTOR_SIZE)
            .ok_or_else(|| FsError::Io("NTFS sector length overflow".into()))?;
        let mut out = vec![0u8; len];
        if start < self.len() {
            let avail = (self.len() - start).min(len);
            out[..avail].copy_from_slice(&self[start..start + avail]);
        }
        Ok(out)
    }
}

/// Closure-backed [`NtfsSectorReader`].
pub struct ClosureSectorReader<F>(pub F);

impl<F: Fn(u64, u32) -> FsResult<Vec<u8>>> NtfsSectorReader for ClosureSectorReader<F> {
    fn read_sectors(&self, lba: u64, count: u32) -> FsResult<Vec<u8>> {
        (self.0)(lba, count)
    }
}

/// A single decoded NTFS non-resident data run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DataRun {
    /// Starting Virtual Cluster Number within the attribute stream.
    pub vcn: u64,
    /// Starting Logical Cluster Number on the volume, or `None` for a sparse run.
    pub lcn: Option<u64>,
    /// Number of clusters in this run.
    pub length: u64,
}

/// Parsed NTFS `$Boot` BIOS Parameter Block.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtfsBootSector {
    pub bytes_per_sector: u32,
    pub sectors_per_cluster: u32,
    pub cluster_bytes: usize,
    pub total_sectors: u64,
    pub mft_lcn: u64,
    pub mft_mirr_lcn: u64,
    pub record_bytes: usize,
    pub index_bytes: usize,
    pub volume_serial: u64,
}

impl NtfsBootSector {
    pub fn parse(boot: &[u8]) -> FsResult<Self> {
        if boot.len() < 512 {
            return Err(FsError::InvalidFormat("NTFS boot sector shorter than 512 bytes".into()));
        }
        if &boot[3..7] != b"NTFS" {
            return Err(FsError::InvalidFormat("missing NTFS OEM signature".into()));
        }
        let bytes_per_sector = read_u16(boot, 0x0B) as u32;
        let sectors_per_cluster = boot[0x0D] as u32;
        if bytes_per_sector == 0 || !bytes_per_sector.is_power_of_two() || sectors_per_cluster == 0 {
            return Err(FsError::InvalidFormat("invalid NTFS geometry in $Boot".into()));
        }
        let cluster_bytes = (bytes_per_sector * sectors_per_cluster) as usize;
        let total_sectors = read_u64(boot, 0x28);
        let mft_lcn = read_u64(boot, 0x30);
        let mft_mirr_lcn = read_u64(boot, 0x38);
        let rec_raw = boot[0x40] as i8;
        let record_bytes = if rec_raw > 0 {
            (rec_raw as usize) * cluster_bytes
        } else {
            1usize << ((-rec_raw) as u32)
        };
        let idx_raw = boot[0x44] as i8;
        let index_bytes = if idx_raw > 0 {
            (idx_raw as usize) * cluster_bytes
        } else {
            1usize << ((-idx_raw) as u32)
        };
        let volume_serial = read_u64(boot, 0x48);

        Ok(Self {
            bytes_per_sector,
            sectors_per_cluster,
            cluster_bytes,
            total_sectors,
            mft_lcn,
            mft_mirr_lcn,
            record_bytes,
            index_bytes,
            volume_serial,
        })
    }
}

/// Checks whether a 512-byte sector is an NTFS boot sector.
pub fn is_ntfs_boot_sector(b: &[u8]) -> bool {
    b.len() >= 512 && &b[3..7] == b"NTFS" && b[510] == 0x55 && b[511] == 0xAA
}

/// Discovers start LBAs of NTFS partitions (bare volume, MBR primary partitions, or GPT entries).
pub fn find_ntfs_partitions<R: NtfsSectorReader>(reader: &R) -> FsResult<Vec<u64>> {
    let mbr = reader.read_sectors(0, 1)?;
    if is_ntfs_boot_sector(&mbr) {
        return Ok(vec![0]);
    }
    if mbr.len() < 512 || mbr[510] != 0x55 || mbr[511] != 0xAA {
        return Ok(Vec::new());
    }
    let mut candidates = Vec::new();
    let mut is_gpt = false;
    for i in 0..4 {
        let e = 0x1BE + i * 16;
        let ptype = mbr[e + 4];
        let start = read_u32(&mbr, e + 8) as u64;
        if ptype == 0xEE {
            is_gpt = true;
        } else if ptype != 0 && start > 0 {
            candidates.push(start);
        }
    }
    if is_gpt {
        let hdr = reader.read_sectors(1, 1)?;
        if hdr.len() >= 92 && read_u32(&hdr, 0) == 0x2049_4645 {
            let entry_lba = read_u64(&hdr, 0x48);
            let count = read_u32(&hdr, 0x50).min(256) as usize;
            let entry_size = read_u32(&hdr, 0x54) as usize;
            if entry_size >= 56 && count > 0 {
                let sectors = ((count * entry_size) + SECTOR_SIZE - 1) / SECTOR_SIZE;
                let entries = reader.read_sectors(entry_lba, sectors as u32)?;
                for i in 0..count {
                    let off = i * entry_size;
                    if off + 40 > entries.len() {
                        break;
                    }
                    let type_guid_nonzero = entries[off..off + 16].iter().any(|&x| x != 0);
                    let first_lba = read_u64(&entries, off + 0x20);
                    if type_guid_nonzero && first_lba > 0 {
                        candidates.push(first_lba);
                    }
                }
            }
        }
    }
    let mut result = Vec::new();
    for lba in candidates {
        if let Ok(sec) = reader.read_sectors(lba, 1) {
            if is_ntfs_boot_sector(&sec) {
                result.push(lba);
            }
        }
    }
    Ok(result)
}

/// Validates and applies the NTFS Update Sequence Array (USA) fixups to a `FILE` or `INDX` block.
pub fn apply_fixups(buf: &mut [u8], bytes_per_sector: usize) -> bool {
    if buf.len() < 8 || bytes_per_sector < 2 {
        return false;
    }
    let usa_off = read_u16(buf, 4) as usize;
    let usa_count = read_u16(buf, 6) as usize;
    if usa_count < 1 || usa_off + usa_count * 2 > buf.len() {
        return false;
    }
    let check0 = buf[usa_off];
    let check1 = buf[usa_off + 1];
    for i in 1..usa_count {
        let at = i * bytes_per_sector - 2;
        if at + 2 > buf.len() {
            break;
        }
        if buf[at] != check0 || buf[at + 1] != check1 {
            return false;
        }
        buf[at] = buf[usa_off + i * 2];
        buf[at + 1] = buf[usa_off + i * 2 + 1];
    }
    true
}

/// Decodes NTFS non-resident data runs starting at `start_vcn`.
pub fn decode_runs(bytes: &[u8], start_vcn: u64) -> Vec<DataRun> {
    let mut runs = Vec::new();
    let mut o = 0usize;
    let mut vcn = start_vcn;
    let mut lcn: i64 = 0;

    while o < bytes.len() {
        let header = bytes[o];
        if header == 0 {
            break;
        }
        let len_bytes = (header & 0x0F) as usize;
        let off_bytes = (header >> 4) as usize;
        if len_bytes == 0 || len_bytes > 8 || off_bytes > 8 || o + 1 + len_bytes + off_bytes > bytes.len() {
            break;
        }
        let mut len: u64 = 0;
        for i in (0..len_bytes).rev() {
            len = (len << 8) | (bytes[o + 1 + i] as u64);
        }
        if off_bytes == 0 {
            runs.push(DataRun {
                vcn,
                lcn: None,
                length: len,
            });
        } else {
            let mut delta: i64 = 0;
            for i in (0..off_bytes).rev() {
                delta = (delta << 8) | (bytes[o + 1 + len_bytes + i] as i64);
            }
            if off_bytes < 8 && (bytes[o + len_bytes + off_bytes] & 0x80) != 0 {
                delta -= 1i64 << (8 * off_bytes);
            }
            lcn = lcn.wrapping_add(delta);
            if lcn < 0 {
                runs.push(DataRun {
                    vcn,
                    lcn: None,
                    length: len,
                });
            } else {
                runs.push(DataRun {
                    vcn,
                    lcn: Some(lcn as u64),
                    length: len,
                });
            }
        }
        vcn = vcn.saturating_add(len);
        o += 1 + len_bytes + off_bytes;
    }
    runs
}

/// Parsed NTFS attribute header and payload/runs.
#[derive(Debug, Clone)]
pub struct NtfsAttribute {
    pub attr_type: u32,
    pub name: String,
    pub resident: bool,
    pub flags: u16,
    pub compression_unit: u16,
    pub size: u64,
    pub data: Vec<u8>,
    pub runs: Vec<DataRun>,
}

/// Parsed `$STANDARD_INFORMATION` attribute.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StandardInfo {
    pub created_filetime: u64,
    pub modified_filetime: u64,
    pub mft_modified_filetime: u64,
    pub accessed_filetime: u64,
    pub file_attributes: u32,
}

impl StandardInfo {
    pub fn parse(data: &[u8]) -> Option<Self> {
        if data.len() < 36 {
            return None;
        }
        Some(Self {
            created_filetime: read_u64(data, 0),
            modified_filetime: read_u64(data, 8),
            mft_modified_filetime: read_u64(data, 16),
            accessed_filetime: read_u64(data, 24),
            file_attributes: read_u32(data, 32),
        })
    }
}

/// Parsed `$FILE_NAME` attribute.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileNameAttr {
    pub parent_ref: u64,
    pub namespace: u8,
    pub name: String,
    pub data_size: u64,
    pub flags: u32,
}

impl FileNameAttr {
    pub fn parse(data: &[u8]) -> Option<Self> {
        if data.len() < 0x42 {
            return None;
        }
        let parent_ref = read_u48(data, 0);
        let data_size = read_u64(data, 0x30);
        let flags = read_u32(data, 0x38);
        let name_len = data[0x40] as usize;
        let namespace = data[0x41];
        if 0x42 + name_len * 2 > data.len() {
            return None;
        }
        let name = read_utf16le(data, 0x42, name_len);
        Some(Self {
            parent_ref,
            namespace,
            name,
            data_size,
            flags,
        })
    }
}

/// Parses all attributes in a fixup-applied MFT record.
pub fn parse_record_attributes(rec: &[u8]) -> Vec<NtfsAttribute> {
    let mut out = Vec::new();
    if rec.len() < 0x18 {
        return out;
    }
    let mut o = read_u16(rec, 0x14) as usize;
    while o + 16 <= rec.len() {
        let attr_type = read_u32(rec, o);
        if attr_type == 0xFFFF_FFFF {
            break;
        }
        let len = read_u32(rec, o + 4) as usize;
        if len < 16 || o + len > rec.len() {
            break;
        }
        let non_res = rec[o + 8];
        let name_len = rec[o + 9] as usize;
        let name_off = read_u16(rec, o + 10) as usize;
        let name = if name_len > 0 && o + name_off + name_len * 2 <= o + len {
            read_utf16le(rec, o + name_off, name_len)
        } else {
            String::new()
        };
        let flags = read_u16(rec, o + 12);

        if non_res == 0 {
            if o + 0x18 > o + len {
                break;
            }
            let clen = read_u32(rec, o + 0x10) as usize;
            let coff = read_u16(rec, o + 0x14) as usize;
            let data = if o + coff + clen <= o + len {
                rec[o + coff..o + coff + clen].to_vec()
            } else {
                Vec::new()
            };
            out.push(NtfsAttribute {
                attr_type,
                name,
                resident: true,
                flags,
                compression_unit: 0,
                size: clen as u64,
                data,
                runs: Vec::new(),
            });
        } else {
            if o + 0x40 > o + len {
                break;
            }
            let start_vcn = read_u64(rec, o + 0x10);
            let run_off = read_u16(rec, o + 0x20) as usize;
            let compression_unit = read_u16(rec, o + 0x22);
            let size = read_u64(rec, o + 0x30);
            let runs = if o + run_off <= o + len {
                decode_runs(&rec[o + run_off..o + len], start_vcn)
            } else {
                Vec::new()
            };
            out.push(NtfsAttribute {
                attr_type,
                name,
                resident: false,
                flags,
                compression_unit,
                size,
                data: Vec::new(),
                runs,
            });
        }
        o += len;
    }
    out
}

/// Decompresses an LZNT1-compressed buffer (MS-XCA / NTFS compressed stream format).
///
/// Each chunk begins with a 16-bit little-endian header:
/// - `0x0000` terminates the compressed stream.
/// - Bits `0..12`: chunk payload length minus 1 (`(hdr & 0x0FFF) + 1`).
/// - Bit `15`: `1` if the chunk is LZNT1-compressed, `0` if stored uncompressed.
pub fn lznt1_decompress(input: &[u8]) -> FsResult<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0usize;

    while pos + 2 <= input.len() {
        let hdr = read_u16(input, pos);
        pos += 2;
        if hdr == 0 {
            break;
        }
        let chunk_size = ((hdr & 0x0FFF) as usize) + 1;
        let is_compressed = (hdr & 0x8000) != 0;
        let chunk_end = pos + chunk_size;
        if chunk_end > input.len() {
            return Err(FsError::InvalidFormat("LZNT1 chunk truncated".into()));
        }

        if !is_compressed {
            out.extend_from_slice(&input[pos..chunk_end]);
            pos = chunk_end;
            continue;
        }

        let chunk_start_out = out.len();
        while pos < chunk_end {
            let flags = input[pos];
            pos += 1;
            for bit in 0..8 {
                if pos >= chunk_end {
                    break;
                }
                if (flags & (1 << bit)) == 0 {
                    out.push(input[pos]);
                    pos += 1;
                } else {
                    if pos + 2 > chunk_end {
                        return Err(FsError::InvalidFormat("LZNT1 back-reference truncated".into()));
                    }
                    let token = read_u16(input, pos) as usize;
                    pos += 2;

                    let chunk_pos = out.len() - chunk_start_out;
                    if chunk_pos == 0 {
                        return Err(FsError::InvalidFormat(
                            "LZNT1 back-reference at start of chunk".into(),
                        ));
                    }
                    // Dynamic split of 16-bit token between displacement and length.
                    let mut l_mask: usize = 0x0FFF;
                    let mut o_shift: usize = 12;
                    let mut threshold: usize = 0x10;
                    let tmp = chunk_pos - 1;
                    while tmp >= threshold {
                        l_mask >>= 1;
                        o_shift -= 1;
                        threshold <<= 1;
                    }
                    let length = (token & l_mask) + 3;
                    let offset = (token >> o_shift) + 1;
                    if offset > chunk_pos {
                        return Err(FsError::InvalidFormat(
                            "LZNT1 back-reference offset exceeds chunk output".into(),
                        ));
                    }
                    for _ in 0..length {
                        let byte = out[out.len() - offset];
                        out.push(byte);
                    }
                }
            }
        }
    }

    Ok(out)
}

/// Read-only NTFS boot reader implementing [`Filesystem`].
pub struct NtfsReader<R: NtfsSectorReader> {
    reader: R,
    partition_lba: u64,
    boot: NtfsBootSector,
    mft_runs: Vec<DataRun>,
}

#[derive(Debug, Clone)]
struct IndexEntry {
    file_ref: u64,
    name: Option<String>,
    namespace: u8,
    subnode_vcn: Option<u64>,
    file_size: u64,
    file_flags: u32,
}

impl<R: NtfsSectorReader> NtfsReader<R> {
    /// Opens an NTFS volume at `partition_lba` using `reader`.
    pub fn open(reader: R, partition_lba: u64) -> FsResult<Self> {
        let boot_sec = reader.read_sectors(partition_lba, 1)?;
        let boot = NtfsBootSector::parse(&boot_sec)?;
        let initial_clusters =
            ((boot.record_bytes + boot.cluster_bytes - 1) / boot.cluster_bytes).max(1) as u64;
        let init_runs = vec![DataRun {
            vcn: 0,
            lcn: Some(boot.mft_lcn),
            length: initial_clusters,
        }];
        let mut raw = read_clusters_raw(
            &reader,
            partition_lba,
            boot.cluster_bytes,
            &init_runs,
            0,
            boot.record_bytes,
        )?;
        if &raw[0..4] != b"FILE" || !apply_fixups(&mut raw, boot.bytes_per_sector as usize) {
            return Err(FsError::InvalidFormat("$MFT record 0 failed validation/fixup".into()));
        }
        let attrs = parse_record_attributes(&raw);
        let data = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_DATA && a.name.is_empty() && !a.resident)
            .ok_or_else(|| FsError::InvalidFormat("$MFT has no non-resident $DATA".into()))?;

        let mut instance = Self {
            reader,
            partition_lba,
            boot,
            mft_runs: data.runs.clone(),
        };
        // If $MFT itself has an $ATTRIBUTE_LIST, merge its extension $DATA runs.
        if let Some(merged) = instance.file_attributes(0)? {
            if let Some(mft_data) = merged
                .into_iter()
                .find(|a| a.attr_type == ATTR_DATA && a.name.is_empty() && !a.resident)
            {
                instance.mft_runs = mft_data.runs;
            }
        }
        Ok(instance)
    }

    pub fn boot(&self) -> &NtfsBootSector {
        &self.boot
    }

    pub fn partition_lba(&self) -> u64 {
        self.partition_lba
    }

    pub fn read_record(&self, index: u64) -> FsResult<Option<Vec<u8>>> {
        let mut raw = read_clusters_raw(
            &self.reader,
            self.partition_lba,
            self.boot.cluster_bytes,
            &self.mft_runs,
            index * (self.boot.record_bytes as u64),
            self.boot.record_bytes,
        )?;
        if raw.len() < 4 || &raw[0..4] != b"FILE" {
            return Ok(None);
        }
        if !apply_fixups(&mut raw, self.boot.bytes_per_sector as usize) {
            return Ok(None);
        }
        Ok(Some(raw))
    }

    pub fn file_attributes(&self, index: u64) -> FsResult<Option<Vec<NtfsAttribute>>> {
        let Some(rec) = self.read_record(index)? else {
            return Ok(None);
        };
        let mut attrs = parse_record_attributes(&rec);
        let attr_list = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_ATTRIBUTE_LIST)
            .cloned();
        let Some(list) = attr_list else {
            return Ok(Some(attrs));
        };
        let bytes = if list.resident {
            list.data
        } else {
            read_clusters_raw(
                &self.reader,
                self.partition_lba,
                self.boot.cluster_bytes,
                &list.runs,
                0,
                list.size as usize,
            )?
        };
        let mut extra_refs = BTreeSet::new();
        let mut o = 0usize;
        while o + 0x1A <= bytes.len() {
            let entry_len = read_u16(&bytes, o + 4) as usize;
            if entry_len == 0 || o + entry_len > bytes.len() {
                break;
            }
            let file_ref = read_u48(&bytes, o + 0x10);
            if file_ref != index {
                extra_refs.insert(file_ref);
            }
            o += entry_len;
        }
        for ext_ref in extra_refs {
            if let Some(ext_rec) = self.read_record(ext_ref)? {
                attrs.extend(parse_record_attributes(&ext_rec));
            }
        }
        // Merge non-resident attributes with identical type and name
        let mut merged: Vec<NtfsAttribute> = Vec::new();
        for a in attrs {
            if !a.resident {
                if let Some(existing) = merged
                    .iter_mut()
                    .find(|m| !m.resident && m.attr_type == a.attr_type && m.name == a.name)
                {
                    existing.runs.extend_from_slice(&a.runs);
                    existing.size = existing.size.max(a.size);
                    continue;
                }
            }
            merged.push(a);
        }
        Ok(Some(merged))
    }

    fn parse_index_entries(buf: &[u8], start: usize) -> Vec<IndexEntry> {
        let mut out = Vec::new();
        let mut o = start;
        while o + 16 <= buf.len() {
            let len = read_u16(buf, o + 8) as usize;
            let flags = read_u16(buf, o + 12);
            if len < 16 || o + len > buf.len() {
                break;
            }
            let subnode_vcn = if (flags & 1) != 0 && len >= 24 {
                Some(read_u64(buf, o + len - 8))
            } else {
                None
            };
            if (flags & 2) != 0 {
                out.push(IndexEntry {
                    file_ref: 0,
                    name: None,
                    namespace: 0,
                    subnode_vcn,
                    file_size: 0,
                    file_flags: 0,
                });
                break;
            }
            let file_ref = read_u48(buf, o);
            if o + 16 + 0x42 <= o + len {
                let fn_slice = &buf[o + 16..o + len];
                if let Some(fna) = FileNameAttr::parse(fn_slice) {
                    out.push(IndexEntry {
                        file_ref,
                        name: Some(fna.name),
                        namespace: fna.namespace,
                        subnode_vcn,
                        file_size: fna.data_size,
                        file_flags: fna.flags,
                    });
                }
            }
            o += len;
        }
        out
    }

    fn read_index_block(&self, alloc: &NtfsAttribute, vcn: u64) -> FsResult<Option<Vec<IndexEntry>>> {
        let vcn_unit = if self.boot.index_bytes >= self.boot.cluster_bytes {
            self.boot.cluster_bytes as u64
        } else {
            512
        };
        let mut block = read_clusters_raw(
            &self.reader,
            self.partition_lba,
            self.boot.cluster_bytes,
            &alloc.runs,
            vcn * vcn_unit,
            self.boot.index_bytes,
        )?;
        if block.len() < 0x20
            || &block[0..4] != b"INDX"
            || !apply_fixups(&mut block, self.boot.bytes_per_sector as usize)
        {
            return Ok(None);
        }
        let entries_off = 0x18 + read_u32(&block, 0x18) as usize;
        Ok(Some(Self::parse_index_entries(&block, entries_off)))
    }

    fn lookup_in_dir(&self, dir_ref: u64, target_name: &str) -> FsResult<Option<u64>> {
        let Some(attrs) = self.file_attributes(dir_ref)? else {
            return Ok(None);
        };
        let Some(root) = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_INDEX_ROOT && a.name == "$I30")
        else {
            return Ok(None);
        };
        let alloc = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_INDEX_ALLOCATION && a.name == "$I30");
        if root.data.len() < 0x18 {
            return Ok(None);
        }
        let mut entries =
            Self::parse_index_entries(&root.data, 0x10 + read_u32(&root.data, 0x10) as usize);
        let want_upper = target_name.to_uppercase();

        for _depth in 0..16 {
            let mut next_vcn = None;
            for e in &entries {
                match &e.name {
                    None => {
                        next_vcn = e.subnode_vcn;
                        break;
                    }
                    Some(ename) => {
                        let cmp = want_upper.cmp(&ename.to_uppercase());
                        if cmp == std::cmp::Ordering::Equal {
                            return Ok(Some(e.file_ref));
                        }
                        if cmp == std::cmp::Ordering::Less {
                            next_vcn = e.subnode_vcn;
                            break;
                        }
                    }
                }
            }
            let (Some(vcn), Some(alloc_attr)) = (next_vcn, alloc) else {
                return Ok(None);
            };
            match self.read_index_block(alloc_attr, vcn)? {
                Some(sub_entries) => entries = sub_entries,
                None => return Ok(None),
            }
        }
        Ok(None)
    }

    fn collect_dir_entries(
        &self,
        entries: &[IndexEntry],
        alloc: Option<&NtfsAttribute>,
        by_ref: &mut BTreeMap<u64, (u8, DirEntry)>,
        depth: usize,
    ) -> FsResult<()> {
        if depth > 16 {
            return Ok(());
        }
        for e in entries {
            if let Some(sub_vcn) = e.subnode_vcn {
                if let Some(alloc_attr) = alloc {
                    if let Some(sub_entries) = self.read_index_block(alloc_attr, sub_vcn)? {
                        self.collect_dir_entries(&sub_entries, alloc, by_ref, depth + 1)?;
                    }
                }
            }
            if let Some(ref name) = e.name {
                if name == "." {
                    continue;
                }
                let rank = match e.namespace {
                    1 | 3 => 1,
                    0 => 2,
                    _ => 3,
                };
                let is_dir = (e.file_flags & 0x1000_0000) != 0;
                let entry = DirEntry {
                    name: name.clone(),
                    kind: if is_dir {
                        FileKind::Directory
                    } else {
                        FileKind::File
                    },
                    size: if is_dir { 0 } else { e.file_size },
                    ino: e.file_ref,
                };
                match by_ref.get(&e.file_ref) {
                    Some((prev_rank, _)) if *prev_rank <= rank => {}
                    _ => {
                        by_ref.insert(e.file_ref, (rank, entry));
                    }
                }
            }
        }
        Ok(())
    }

    /// Resolves a path (POSIX `/` or Windows `\`) case-insensitively to an MFT record index.
    pub fn resolve_path(&self, path: &str) -> FsResult<u64> {
        let mut cur: u64 = 5; // NTFS root directory is always MFT record 5
        for part in path
            .split(|c| c == '/' || c == '\\')
            .filter(|s| !s.is_empty() && *s != ".")
        {
            match self.lookup_in_dir(cur, part)? {
                Some(next) => cur = next,
                None => return Err(FsError::NotFound(path.to_string())),
            }
        }
        Ok(cur)
    }

    fn read_compressed_data(&self, attr: &NtfsAttribute) -> FsResult<Vec<u8>> {
        let cu_clusters = if attr.compression_unit > 0 {
            1u64 << (attr.compression_unit as u32)
        } else {
            16u64
        };
        let cu_bytes = (cu_clusters as usize) * self.boot.cluster_bytes;
        let total_size = attr.size as usize;
        let mut out = Vec::with_capacity(total_size);

        // Group runs into compression units of `cu_clusters` VCNs.
        let mut vcn: u64 = 0;
        let total_vcns = ((attr.size + self.boot.cluster_bytes as u64 - 1)
            / self.boot.cluster_bytes as u64)
            .max(1);
        while vcn < total_vcns && out.len() < total_size {
            let cu_end = vcn + cu_clusters;
            let mut allocated_in_unit = 0u64;
            let mut unit_raw = Vec::new();
            let mut has_data = false;

            let mut cur = vcn;
            while cur < cu_end {
                if let Some(run) = attr
                    .runs
                    .iter()
                    .find(|r| cur >= r.vcn && cur < r.vcn + r.length)
                {
                    let take = (run.vcn + run.length - cur).min(cu_end - cur);
                    if run.lcn.is_some() {
                        let bytes = read_clusters_raw(
                            &self.reader,
                            self.partition_lba,
                            self.boot.cluster_bytes,
                            &attr.runs,
                            cur * (self.boot.cluster_bytes as u64),
                            (take as usize) * self.boot.cluster_bytes,
                        )?;
                        unit_raw.extend_from_slice(&bytes);
                        allocated_in_unit += take;
                        has_data = true;
                    }
                    cur += take;
                } else {
                    break;
                }
            }

            let need = (total_size - out.len()).min(cu_bytes);
            if !has_data {
                // Entire compression unit is sparse (all zeros)
                out.resize(out.len() + need, 0);
            } else if allocated_in_unit == cu_clusters {
                // Stored uncompressed
                out.extend_from_slice(&unit_raw[..need.min(unit_raw.len())]);
            } else {
                // LZNT1 compressed
                let decompressed = lznt1_decompress(&unit_raw)?;
                let take = need.min(decompressed.len());
                out.extend_from_slice(&decompressed[..take]);
                if take < need {
                    out.resize(out.len() + (need - take), 0);
                }
            }
            vcn = cu_end;
        }

        out.truncate(total_size);
        Ok(out)
    }

    /// Reads the unnamed `$DATA` stream of MFT record `record_ref`.
    pub fn read_record_data(&self, record_ref: u64) -> FsResult<Vec<u8>> {
        let attrs = self
            .file_attributes(record_ref)?
            .ok_or_else(|| FsError::NotFound(format!("MFT record {}", record_ref)))?;
        let data = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_DATA && a.name.is_empty())
            .ok_or_else(|| FsError::NotFound(format!("MFT record {} has no $DATA", record_ref)))?;
        if data.resident {
            return Ok(data.data.clone());
        }
        if (data.flags & ATTR_FLAG_COMPRESSED) != 0 {
            return self.read_compressed_data(data);
        }
        let _is_sparse = (data.flags & ATTR_FLAG_SPARSE) != 0;
        read_clusters_raw(
            &self.reader,
            self.partition_lba,
            self.boot.cluster_bytes,
            &data.runs,
            0,
            data.size as usize,
        )
    }
}

impl<R: NtfsSectorReader> Filesystem for NtfsReader<R> {
    fn stat(&self, path: &str) -> FsResult<Metadata> {
        let rec_ref = self.resolve_path(path)?;
        let rec = self
            .read_record(rec_ref)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;
        let mft_flags = read_u16(&rec, 0x16);
        let is_dir = (mft_flags & 2) != 0;
        let attrs = self
            .file_attributes(rec_ref)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;

        let si = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_STANDARD_INFORMATION && a.resident)
            .and_then(|a| StandardInfo::parse(&a.data));
        let size = if is_dir {
            0
        } else {
            attrs
                .iter()
                .find(|a| a.attr_type == ATTR_DATA && a.name.is_empty())
                .map(|a| a.size)
                .unwrap_or(0)
        };

        let (atime_ms, mtime_ms, ctime_ms, file_attrs) = match si {
            Some(s) => (
                filetime_to_unix_ms(s.accessed_filetime),
                filetime_to_unix_ms(s.modified_filetime),
                filetime_to_unix_ms(s.created_filetime),
                s.file_attributes,
            ),
            None => (0, 0, 0, 0),
        };

        Ok(Metadata {
            kind: if is_dir {
                FileKind::Directory
            } else {
                FileKind::File
            },
            size,
            mode: if is_dir { S_IFDIR | 0o555 } else { S_IFREG | 0o444 },
            uid: 0,
            gid: 0,
            nlink: if is_dir { 2 } else { 1 },
            ino: rec_ref,
            atime_ms,
            mtime_ms,
            ctime_ms,
            readonly: (file_attrs & 0x01) != 0,
            hidden: (file_attrs & 0x02) != 0,
            system: (file_attrs & 0x04) != 0,
            archive: (file_attrs & 0x20) != 0,
        })
    }

    fn readdir(&self, path: &str) -> FsResult<Vec<DirEntry>> {
        let dir_ref = self.resolve_path(path)?;
        let attrs = self
            .file_attributes(dir_ref)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;
        let root = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_INDEX_ROOT && a.name == "$I30")
            .ok_or_else(|| FsError::NotDirectory(path.to_string()))?;
        let alloc = attrs
            .iter()
            .find(|a| a.attr_type == ATTR_INDEX_ALLOCATION && a.name == "$I30");
        if root.data.len() < 0x18 {
            return Ok(Vec::new());
        }
        let entries =
            Self::parse_index_entries(&root.data, 0x10 + read_u32(&root.data, 0x10) as usize);
        let mut by_ref = BTreeMap::new();
        self.collect_dir_entries(&entries, alloc, &mut by_ref, 0)?;
        let mut list: Vec<DirEntry> = by_ref.into_values().map(|(_, e)| e).collect();
        list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(list)
    }

    fn read_file(&self, path: &str) -> FsResult<Vec<u8>> {
        let rec_ref = self.resolve_path(path)?;
        let rec = self
            .read_record(rec_ref)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;
        if (read_u16(&rec, 0x16) & 2) != 0 {
            return Err(FsError::IsDirectory(path.to_string()));
        }
        self.read_record_data(rec_ref)
    }
}

// ---------------------------------------------------------------------------
// Full MFT extent map extraction (parity with src/dos/ntfsExtentMap.ts)
// ---------------------------------------------------------------------------

/// File entry extracted during a full MFT scan.
#[derive(Debug, Clone)]
pub struct NtfsFileEntry {
    pub record: u64,
    pub parent: u64,
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub resident: bool,
    pub compressed: bool,
    pub runs: Vec<DataRun>,
}

/// Complete scanned NTFS volume extent table.
#[derive(Debug, Clone)]
pub struct NtfsVolume {
    pub partition_lba: u64,
    pub boot: NtfsBootSector,
    pub files: BTreeMap<u64, NtfsFileEntry>,
}

/// Scans the entire MFT of an NTFS partition to extract every file and its cluster runs.
pub fn read_ntfs_volume<R: NtfsSectorReader>(
    reader: &R,
    partition_lba: u64,
) -> FsResult<NtfsVolume> {
    let boot_sec = reader.read_sectors(partition_lba, 1)?;
    let boot = NtfsBootSector::parse(&boot_sec)?;
    let sectors_per_record = (boot.record_bytes / SECTOR_SIZE) as u64;
    let spc = (boot.cluster_bytes / SECTOR_SIZE) as u64;
    let lba_of_lcn = |lcn: u64| partition_lba + lcn * spc;

    let mut rec0_bytes = reader.read_sectors(lba_of_lcn(boot.mft_lcn), sectors_per_record as u32)?;
    let rec0 = parse_mft_scan_record(&mut rec0_bytes, 0, boot.bytes_per_sector as usize)
        .ok_or_else(|| FsError::InvalidFormat("unreadable $MFT record 0".into()))?;

    let mut parsed: Vec<ScannedRecord> = Vec::new();
    let batch_records: u64 = 256;

    let scan_runs = |runs: &[DataRun], out: &mut Vec<ScannedRecord>| -> FsResult<()> {
        for run in runs {
            let Some(lcn) = run.lcn else { continue };
            let start_idx = (run.vcn * boot.cluster_bytes as u64) / boot.record_bytes as u64;
            let run_records = (run.length * boot.cluster_bytes as u64) / boot.record_bytes as u64;
            let mut r = 0u64;
            while r < run_records {
                let n = batch_records.min(run_records - r);
                let bytes = reader.read_sectors(
                    lba_of_lcn(lcn) + r * sectors_per_record,
                    (n * sectors_per_record) as u32,
                )?;
                for i in 0..(n as usize) {
                    let off = i * boot.record_bytes;
                    let mut slice = bytes[off..off + boot.record_bytes].to_vec();
                    if let Some(p) =
                        parse_mft_scan_record(&mut slice, start_idx + r + i as u64, boot.bytes_per_sector as usize)
                    {
                        if p.in_use {
                            out.push(p);
                        }
                    }
                }
                r += n;
            }
        }
        Ok(())
    };

    scan_runs(&rec0.runs, &mut parsed)?;

    // Follow fragmented $MFT extension records (base == 0, no $FILE_NAME, VCN > 0)
    let is_mft_ext = |p: &ScannedRecord| {
        p.record != 0
            && p.base == 0
            && p.name.is_none()
            && !p.runs.is_empty()
            && p.runs[0].vcn > 0
    };
    let mut known_vcns: BTreeSet<u64> = rec0.runs.iter().map(|r| r.vcn).collect();
    for _pass in 0..8 {
        let mut extra = Vec::new();
        for p in &parsed {
            if !is_mft_ext(p) {
                continue;
            }
            for &run in &p.runs {
                if known_vcns.insert(run.vcn) {
                    extra.push(run);
                }
            }
        }
        if extra.is_empty() {
            break;
        }
        scan_runs(&extra, &mut parsed)?;
    }

    let mut files = BTreeMap::new();
    for p in &parsed {
        if p.base != 0 || is_mft_ext(p) {
            continue;
        }
        files.insert(
            p.record,
            NtfsFileEntry {
                record: p.record,
                parent: p.parent,
                name: p.name.clone().unwrap_or_else(|| format!("#{}", p.record)),
                size: p.size,
                is_dir: p.is_dir,
                resident: p.resident,
                compressed: p.compressed,
                runs: p.runs.clone(),
            },
        );
    }
    for p in &parsed {
        if p.base == 0 {
            continue;
        }
        if let Some(f) = files.get_mut(&p.base) {
            f.runs.extend_from_slice(&p.runs);
            if p.size > 0 && f.size == 0 {
                f.size = p.size;
            }
        }
    }

    Ok(NtfsVolume {
        partition_lba,
        boot,
        files,
    })
}

impl NtfsVolume {
    /// Reconstructs the backslash-separated path of `record` from the root (record 5).
    pub fn path_of(&self, record: u64) -> String {
        let mut parts = Vec::new();
        let mut cur = record;
        for _ in 0..64 {
            if cur == 5 {
                break;
            }
            let Some(f) = self.files.get(&cur) else {
                break;
            };
            parts.push(f.name.as_str());
            if f.parent == cur {
                break;
            }
            cur = f.parent;
        }
        parts.reverse();
        format!("\\{}", parts.join("\\"))
    }

    /// Case-insensitive path lookup across the scanned MFT.
    pub fn lookup(&self, path: &str) -> Option<&NtfsFileEntry> {
        let want = path.replace('/', "\\").to_lowercase();
        let leaf = want.rsplit('\\').next().unwrap_or("");
        for f in self.files.values() {
            if f.name.to_lowercase() != leaf {
                continue;
            }
            if self.path_of(f.record).to_lowercase() == want {
                return Some(f);
            }
        }
        None
    }

    /// Maps a byte offset inside a non-resident file to its disk LBA, or `None` if sparse/resident/EOF.
    pub fn file_offset_to_lba(&self, file: &NtfsFileEntry, offset: u64) -> Option<u64> {
        let cb = self.boot.cluster_bytes as u64;
        let vcn = offset / cb;
        for run in &file.runs {
            if vcn >= run.vcn && vcn < run.vcn + run.length {
                let lcn = run.lcn?;
                let disk_byte = (lcn + (vcn - run.vcn)) * cb + (offset % cb);
                return Some(self.partition_lba + disk_byte / (SECTOR_SIZE as u64));
            }
        }
        None
    }
}

/// A single sorted LBA extent belonging to an MFT record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NtfsExtent {
    pub start_lba: u64,
    pub end_lba: u64,
    pub record: u64,
}

/// Read attribution bucket for [`NtfsExtentIndex::charge`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ExtentCharge {
    pub bytes: u64,
    pub reads: u64,
}

/// Sorted LBA-to-MFT-record extent index (parity with `NtfsExtentIndex` in `ntfsExtentMap.ts`).
pub struct NtfsExtentIndex {
    extents: Vec<NtfsExtent>,
}

impl NtfsExtentIndex {
    pub fn build(vol: &NtfsVolume) -> Self {
        let spc = (vol.boot.cluster_bytes / SECTOR_SIZE) as u64;
        let mut extents = Vec::new();
        for f in vol.files.values() {
            for run in &f.runs {
                if let Some(lcn) = run.lcn {
                    let start_lba = vol.partition_lba + lcn * spc;
                    extents.push(NtfsExtent {
                        start_lba,
                        end_lba: start_lba + run.length * spc,
                        record: f.record,
                    });
                }
            }
        }
        extents.sort_by_key(|e| e.start_lba);
        Self { extents }
    }

    pub fn len(&self) -> usize {
        self.extents.len()
    }

    pub fn is_empty(&self) -> bool {
        self.extents.is_empty()
    }

    fn search(&self, lba: u64) -> Result<usize, usize> {
        let mut lo = 0usize;
        let mut hi = self.extents.len();
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let e = self.extents[mid];
            if lba < e.start_lba {
                hi = mid;
            } else if lba >= e.end_lba {
                lo = mid + 1;
            } else {
                return Ok(mid);
            }
        }
        Err(lo)
    }

    /// Returns the MFT record owning `lba`, or `None` if unmapped.
    pub fn record_at(&self, lba: u64) -> Option<u64> {
        self.search(lba).ok().map(|i| self.extents[i].record)
    }

    /// Charges a sector read `[lba, lba + count)` to every overlapping file record (`None` = unmapped).
    pub fn charge(&self, lba: u64, count: u64, out: &mut BTreeMap<Option<u64>, ExtentCharge>) {
        let mut cur = lba;
        let end = lba + count;
        while cur < end {
            let (rec, next) = match self.search(cur) {
                Ok(i) => (Some(self.extents[i].record), end.min(self.extents[i].end_lba)),
                Err(ins) => {
                    let next_start = if ins < self.extents.len() {
                        end.min(self.extents[ins].start_lba)
                    } else {
                        end
                    };
                    (None, next_start)
                }
            };
            let sectors = next - cur;
            let slot = out.entry(rec).or_default();
            slot.bytes += sectors * (SECTOR_SIZE as u64);
            slot.reads += 1;
            cur = next;
        }
    }
}

struct ScannedRecord {
    record: u64,
    base: u64,
    in_use: bool,
    is_dir: bool,
    name: Option<String>,
    parent: u64,
    size: u64,
    resident: bool,
    compressed: bool,
    runs: Vec<DataRun>,
}

fn parse_mft_scan_record(
    rec: &mut [u8],
    index: u64,
    bytes_per_sector: usize,
) -> Option<ScannedRecord> {
    if rec.len() < 0x28 || &rec[0..4] != b"FILE" {
        return None;
    }
    if !apply_fixups(rec, bytes_per_sector) {
        return None;
    }
    let flags = read_u16(rec, 0x16);
    let mut out = ScannedRecord {
        record: index,
        base: read_u48(rec, 0x20),
        in_use: (flags & 1) != 0,
        is_dir: (flags & 2) != 0,
        name: None,
        parent: 0,
        size: 0,
        resident: false,
        compressed: false,
        runs: Vec::new(),
    };
    let mut best_rank = 99u8;
    for attr in parse_record_attributes(rec) {
        if attr.attr_type == ATTR_FILE_NAME && attr.resident {
            if let Some(fna) = FileNameAttr::parse(&attr.data) {
                let rank = match fna.namespace {
                    1 | 3 => 1,
                    0 => 2,
                    _ => 3,
                };
                if rank < best_rank {
                    best_rank = rank;
                    out.parent = fna.parent_ref;
                    out.name = Some(fna.name);
                }
            }
        } else if attr.attr_type == ATTR_DATA && attr.name.is_empty() {
            out.compressed = (attr.flags & ATTR_FLAG_COMPRESSED) != 0;
            if attr.resident {
                out.resident = true;
                out.size = attr.size;
            } else {
                if attr.runs.first().map(|r| r.vcn == 0).unwrap_or(true) && attr.size > 0 {
                    out.size = attr.size;
                }
                out.runs.extend(attr.runs);
            }
        }
    }
    Some(out)
}

fn read_clusters_raw<R: NtfsSectorReader>(
    reader: &R,
    partition_lba: u64,
    cluster_bytes: usize,
    runs: &[DataRun],
    offset: u64,
    length: usize,
) -> FsResult<Vec<u8>> {
    let mut out = vec![0u8; length];
    let mut done = 0usize;
    let cb = cluster_bytes as u64;

    while done < length {
        let pos = offset + (done as u64);
        let vcn = pos / cb;
        let in_cluster = (pos % cb) as usize;
        let Some(run) = runs.iter().find(|r| vcn >= r.vcn && vcn < r.vcn + r.length) else {
            break;
        };
        let avail = ((run.vcn + run.length - vcn) as usize) * cluster_bytes - in_cluster;
        let n = avail.min(length - done);
        if let Some(lcn) = run.lcn {
            let disk_byte = (lcn + (vcn - run.vcn)) * cb + (in_cluster as u64);
            let first_sector = disk_byte / (SECTOR_SIZE as u64);
            let skip = (disk_byte % (SECTOR_SIZE as u64)) as usize;
            let sectors = ((skip + n) + SECTOR_SIZE - 1) / SECTOR_SIZE;
            let raw = reader.read_sectors(partition_lba + first_sector, sectors as u32)?;
            out[done..done + n].copy_from_slice(&raw[skip..skip + n]);
        }
        done += n;
    }
    Ok(out)
}

fn filetime_to_unix_ms(ft: u64) -> u64 {
    const EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;
    if ft <= EPOCH_DIFF_100NS {
        0
    } else {
        (ft - EPOCH_DIFF_100NS) / 10_000
    }
}

fn read_u16(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn read_u32(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn read_u48(b: &[u8], o: usize) -> u64 {
    (read_u32(b, o) as u64) | ((read_u16(b, o + 4) as u64) << 32)
}

fn read_u64(b: &[u8], o: usize) -> u64 {
    u64::from_le_bytes([
        b[o],
        b[o + 1],
        b[o + 2],
        b[o + 3],
        b[o + 4],
        b[o + 5],
        b[o + 6],
        b[o + 7],
    ])
}

fn read_utf16le(b: &[u8], o: usize, chars: usize) -> String {
    let mut u16s = Vec::with_capacity(chars);
    for i in 0..chars {
        u16s.push(read_u16(b, o + i * 2));
    }
    String::from_utf16_lossy(&u16s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_u16(b: &mut [u8], o: usize, v: u16) {
        b[o..o + 2].copy_from_slice(&v.to_le_bytes());
    }
    fn write_u32(b: &mut [u8], o: usize, v: u32) {
        b[o..o + 4].copy_from_slice(&v.to_le_bytes());
    }
    fn write_u64(b: &mut [u8], o: usize, v: u64) {
        b[o..o + 8].copy_from_slice(&v.to_le_bytes());
    }

    fn apply_test_usa(buf: &mut [u8], usa_off: usize, sig: u16) {
        let sectors = buf.len() / 512;
        write_u16(buf, 4, usa_off as u16);
        write_u16(buf, 6, (sectors + 1) as u16);
        write_u16(buf, usa_off, sig);
        for i in 1..=sectors {
            let at = i * 512 - 2;
            let orig = read_u16(buf, at);
            write_u16(buf, usa_off + i * 2, orig);
            write_u16(buf, at, sig);
        }
    }

    fn make_resident_attr(attr_type: u32, name: &str, payload: &[u8]) -> Vec<u8> {
        let name_u16: Vec<u16> = name.encode_utf16().collect();
        let name_off = 0x18usize;
        let data_off = ((name_off + name_u16.len() * 2) + 7) & !7;
        let total = ((data_off + payload.len()) + 7) & !7;
        let mut a = vec![0u8; total];
        write_u32(&mut a, 0, attr_type);
        write_u32(&mut a, 4, total as u32);
        a[8] = 0; // resident
        a[9] = name_u16.len() as u8;
        write_u16(&mut a, 10, name_off as u16);
        write_u32(&mut a, 0x10, payload.len() as u32);
        write_u16(&mut a, 0x14, data_off as u16);
        for (i, ch) in name_u16.iter().enumerate() {
            write_u16(&mut a, name_off + i * 2, *ch);
        }
        a[data_off..data_off + payload.len()].copy_from_slice(payload);
        a
    }

    fn make_nonres_attr(
        attr_type: u32,
        name: &str,
        flags: u16,
        comp_unit: u16,
        size: u64,
        runs_encoded: &[u8],
    ) -> Vec<u8> {
        let name_u16: Vec<u16> = name.encode_utf16().collect();
        let name_off = 0x40usize;
        let run_off = ((name_off + name_u16.len() * 2) + 7) & !7;
        let total = ((run_off + runs_encoded.len() + 1) + 7) & !7;
        let mut a = vec![0u8; total];
        write_u32(&mut a, 0, attr_type);
        write_u32(&mut a, 4, total as u32);
        a[8] = 1; // non-resident
        a[9] = name_u16.len() as u8;
        write_u16(&mut a, 10, name_off as u16);
        write_u16(&mut a, 12, flags);
        write_u64(&mut a, 0x10, 0); // start VCN
        write_u16(&mut a, 0x20, run_off as u16);
        write_u16(&mut a, 0x22, comp_unit);
        write_u64(&mut a, 0x30, size);
        for (i, ch) in name_u16.iter().enumerate() {
            write_u16(&mut a, name_off + i * 2, *ch);
        }
        a[run_off..run_off + runs_encoded.len()].copy_from_slice(runs_encoded);
        a
    }

    fn make_file_name_payload(parent_ref: u64, name: &str, size: u64, flags: u32) -> Vec<u8> {
        let u16s: Vec<u16> = name.encode_utf16().collect();
        let mut b = vec![0u8; 0x42 + u16s.len() * 2];
        write_u32(&mut b, 0, parent_ref as u32);
        write_u16(&mut b, 4, (parent_ref >> 32) as u16);
        write_u64(&mut b, 0x30, size);
        write_u32(&mut b, 0x38, flags);
        b[0x40] = u16s.len() as u8;
        b[0x41] = 3; // Win32+DOS
        for (i, ch) in u16s.iter().enumerate() {
            write_u16(&mut b, 0x42 + i * 2, *ch);
        }
        b
    }

    fn make_index_entry(file_ref: u64, parent_ref: u64, name: &str, size: u64, flags: u32) -> Vec<u8> {
        let fn_payload = make_file_name_payload(parent_ref, name, size, flags);
        let total = ((16 + fn_payload.len()) + 7) & !7;
        let mut e = vec![0u8; total];
        write_u32(&mut e, 0, file_ref as u32);
        write_u16(&mut e, 4, (file_ref >> 32) as u16);
        write_u16(&mut e, 8, total as u16);
        write_u16(&mut e, 10, fn_payload.len() as u16);
        write_u16(&mut e, 12, 0);
        e[16..16 + fn_payload.len()].copy_from_slice(&fn_payload);
        e
    }

    fn make_mft_record(flags: u16, attrs: &[Vec<u8>]) -> Vec<u8> {
        let mut rec = vec![0u8; 1024];
        rec[0..4].copy_from_slice(b"FILE");
        write_u16(&mut rec, 0x14, 0x38); // first attr offset
        write_u16(&mut rec, 0x16, flags);
        let mut off = 0x38usize;
        for a in attrs {
            rec[off..off + a.len()].copy_from_slice(a);
            off += a.len();
        }
        write_u32(&mut rec, off, 0xFFFF_FFFF);
        apply_test_usa(&mut rec, 0x28, 0x0001);
        rec
    }

    fn build_synthetic_ntfs() -> Vec<u8> {
        // 64 clusters of 4096 bytes each (256 KiB volume)
        let cluster_bytes = 4096usize;
        let mut img = vec![0u8; 64 * cluster_bytes];

        // $Boot at sector 0
        img[3..7].copy_from_slice(b"NTFS");
        write_u16(&mut img, 0x0B, 512);
        img[0x0D] = 8; // 8 sectors/cluster = 4096 bytes
        write_u64(&mut img, 0x28, 64 * 8);
        write_u64(&mut img, 0x30, 4); // MFT starts at LCN 4
        img[0x40] = (-10i8) as u8; // 2^10 = 1024 byte MFT records
        img[0x44] = 1; // 1 cluster = 4096 byte index blocks
        img[510] = 0x55;
        img[511] = 0xAA;

        // Record 0: $MFT (4 clusters starting at LCN 4 -> 16 MFT records)
        let mft_runs = [0x11u8, 0x04, 0x04, 0x00]; // len=4, lcn=4
        let rec0 = make_mft_record(
            1,
            &[
                make_resident_attr(ATTR_FILE_NAME, "", &make_file_name_payload(5, "$MFT", 16384, 0)),
                make_nonres_attr(ATTR_DATA, "", 0, 0, 16384, &mft_runs),
            ],
        );
        img[4 * cluster_bytes..4 * cluster_bytes + 1024].copy_from_slice(&rec0);

        // Record 5: Root directory with $INDEX_ROOT containing 3 sorted entries:
        // "BIG.BIN" (rec 6), "COMP.TXT" (rec 8), "HELLO.TXT" (rec 7)
        let mut ir = vec![0u8; 0x20];
        write_u32(&mut ir, 0x10, 0x10); // entries start at 0x10 + 0x10 = 0x20
        ir.extend_from_slice(&make_index_entry(6, 5, "BIG.BIN", 6000, 0));
        ir.extend_from_slice(&make_index_entry(8, 5, "COMP.TXT", 32, 0));
        ir.extend_from_slice(&make_index_entry(7, 5, "HELLO.TXT", 12, 0));
        // End-of-node marker entry
        let mut end_e = vec![0u8; 16];
        write_u16(&mut end_e, 8, 16);
        write_u16(&mut end_e, 12, 2); // last entry
        ir.extend_from_slice(&end_e);

        let rec5 = make_mft_record(
            3, // in_use | is_dir
            &[
                make_resident_attr(ATTR_FILE_NAME, "", &make_file_name_payload(5, ".", 0, 0x1000_0000)),
                make_resident_attr(ATTR_INDEX_ROOT, "$I30", &ir),
            ],
        );
        let mft_base = 4 * cluster_bytes;
        img[mft_base + 5 * 1024..mft_base + 6 * 1024].copy_from_slice(&rec5);

        // Record 6: Non-resident multi-run file "BIG.BIN" (6000 bytes: LCN 10 len 1, LCN 12 len 1)
        let big_runs = [0x11, 0x01, 0x0A, 0x11, 0x01, 0x02, 0x00]; // (vcn0, lcn10, 1), (vcn1, lcn12, 1)
        let rec6 = make_mft_record(
            1,
            &[
                make_resident_attr(ATTR_FILE_NAME, "", &make_file_name_payload(5, "BIG.BIN", 6000, 0)),
                make_nonres_attr(ATTR_DATA, "", 0, 0, 6000, &big_runs),
            ],
        );
        img[mft_base + 6 * 1024..mft_base + 7 * 1024].copy_from_slice(&rec6);
        for i in 0..4096 {
            img[10 * cluster_bytes + i] = (i & 0xFF) as u8;
        }
        for i in 0..1904 {
            img[12 * cluster_bytes + i] = ((i + 7) & 0xFF) as u8;
        }

        // Record 7: Resident file "HELLO.TXT"
        let rec7 = make_mft_record(
            1,
            &[
                make_resident_attr(ATTR_FILE_NAME, "", &make_file_name_payload(5, "HELLO.TXT", 12, 0)),
                make_resident_attr(ATTR_DATA, "", b"Hello, NTFS!"),
            ],
        );
        img[mft_base + 7 * 1024..mft_base + 8 * 1024].copy_from_slice(&rec7);

        // Record 8: LZNT1-compressed file "COMP.TXT" ("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" = 32 'A's)
        // Compressed in 1 cluster at LCN 15 + 15 sparse clusters (compression unit = 16)
        let comp_runs = [0x11, 0x01, 0x0F, 0x01, 0x0F, 0x00];
        let rec8 = make_mft_record(
            1,
            &[
                make_resident_attr(ATTR_FILE_NAME, "", &make_file_name_payload(5, "COMP.TXT", 32, 0)),
                make_nonres_attr(ATTR_DATA, "", ATTR_FLAG_COMPRESSED, 4, 32, &comp_runs),
            ],
        );
        img[mft_base + 8 * 1024..mft_base + 9 * 1024].copy_from_slice(&rec8);
        // LZNT1 chunk: 1 literal 'A', then back-ref offset=1, len=31 -> at chunk_pos=1, l_mask=0xFFF, o_shift=12
        // token = ((1 - 1) << 12) | (31 - 3) = 28 = 0x001C
        // flags = 0b0000_0010 (bit 0 literal, bit 1 backref)
        // chunk payload = [0x02, b'A', 0x1C, 0x00] (4 bytes -> hdr = 0xB000 | (4 - 1) = 0xB003)
        let lznt1_stream: [u8; 8] = [0x03, 0xB0, 0x02, b'A', 0x1C, 0x00, 0x00, 0x00];
        img[15 * cluster_bytes..15 * cluster_bytes + lznt1_stream.len()]
            .copy_from_slice(&lznt1_stream);

        img
    }

    #[test]
    fn ntfs_decode_runs_and_negative_delta() {
        // Run 1: len=2, lcn=10; Run 2: sparse len=3; Run 3: len=1, delta=-4 -> lcn=6
        let raw = [0x11, 0x02, 0x0A, 0x01, 0x03, 0x11, 0x01, 0xFC, 0x00];
        let runs = decode_runs(&raw, 0);
        assert_eq!(
            runs,
            vec![
                DataRun { vcn: 0, lcn: Some(10), length: 2 },
                DataRun { vcn: 2, lcn: None, length: 3 },
                DataRun { vcn: 5, lcn: Some(6), length: 1 },
            ]
        );
    }

    #[test]
    fn ntfs_lznt1_decompress_literal_and_backref() {
        // "ABCABCABCABC" (12 bytes): 3 literals 'A','B','C', then backref offset=3, len=9
        // At chunk_pos=3 (< 16), l_mask=0xFFF, o_shift=12.
        // token = ((3 - 1) << 12) | (9 - 3) = 0x2006
        // flags = 0b0000_1000 (bits 0,1,2 literal; bit 3 backref)
        let stream: [u8; 10] = [0x05, 0xB0, 0x08, b'A', b'B', b'C', 0x06, 0x20, 0x00, 0x00];
        let out = lznt1_decompress(&stream).unwrap();
        assert_eq!(out, b"ABCABCABCABC");
    }

    #[test]
    fn ntfs_boot_reader_and_extent_map() {
        let img = build_synthetic_ntfs();
        assert_eq!(find_ntfs_partitions(&img).unwrap(), vec![0]);

        let reader = NtfsReader::open(img.clone(), 0).unwrap();
        assert_eq!(reader.boot().cluster_bytes, 4096);

        // Directory listing
        let entries = reader.readdir("/").unwrap();
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["BIG.BIN", "COMP.TXT", "HELLO.TXT"]);

        // Resident read (case-insensitive)
        assert_eq!(reader.read_file("/hello.txt").unwrap(), b"Hello, NTFS!");

        // Non-resident multi-run read
        let big = reader.read_file("\\big.bin").unwrap();
        assert_eq!(big.len(), 6000);
        assert_eq!(big[0], 0);
        assert_eq!(big[4095], 255);
        assert_eq!(big[4096], 7);

        // LZNT1-compressed stream read
        let comp = reader.read_file("/COMP.TXT").unwrap();
        assert_eq!(comp, vec![b'A'; 32]);

        // Full extent map extraction + NtfsExtentIndex
        let vol = read_ntfs_volume(&img, 0).unwrap();
        let f = vol.lookup("\\big.bin").unwrap();
        assert_eq!(f.record, 6);
        assert_eq!(vol.file_offset_to_lba(f, 0), Some(10 * 8));
        assert_eq!(vol.file_offset_to_lba(f, 4096), Some(12 * 8));

        let idx = NtfsExtentIndex::build(&vol);
        assert_eq!(idx.record_at(10 * 8), Some(6));
        assert_eq!(idx.record_at(12 * 8), Some(6));
        assert_eq!(idx.record_at(11 * 8), None);

        let mut charges = BTreeMap::new();
        idx.charge(10 * 8, 16, &mut charges);
        assert_eq!(charges.get(&Some(6)).unwrap().bytes, 4096);
        assert_eq!(charges.get(&None).unwrap().bytes, 4096);
    }
}
