//! Clean, independent 1:1 Rust implementation of NT 5.1 `shell32` BitBucket /
//! Recycle Bin (`bitbuck.h`, `bitbuck.c`), including exact `INFO2` binary
//! serialization/parsing (`BBDATAHEADER` + `BBDATAENTRYW`) and modern `$I`/`$R`
//! Recycle Bin metadata records.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ---------------------------------------------------------------------------
// NT 5.1 BitBucket constants (shell/shell32/bitbuck.h, public/sdk/inc/shellapi.h)
// ---------------------------------------------------------------------------

pub const MAX_PATH: usize = 260;
pub const MAX_DRIVES: usize = 26;
pub const MAX_BITBUCKETS: usize = 27;
pub const SERVER_DRIVE: i32 = 26;

pub const BITBUCKET_WIN95_VERSION: i32 = 0;
pub const BITBUCKET_NT4_VERSION: i32 = 2;
pub const BITBUCKET_WIN98IE4INT_VERSION: i32 = 4;
pub const BITBUCKET_FINAL_VERSION: i32 = 5;

/// Exact byte size of `BBDATAHEADER` (5 x 4-byte fields).
pub const BBDATAHEADER_SIZE: usize = 20;
/// Exact byte size of ANSI `BBDATAENTRYA` (260 + 4 + 4 + 8 + 4).
pub const BBDATAENTRYA_SIZE: usize = 280;
/// Exact byte size of Unicode `BBDATAENTRYW` (260 + 4 + 4 + 8 + 4 + 520).
pub const BBDATAENTRYW_SIZE: usize = 800;

/// Flags for `SHEmptyRecycleBin` (`shellapi.h`).
pub const SHERB_NOCONFIRMATION: u32 = 0x0000_0001;
pub const SHERB_NOPROGRESSUI: u32 = 0x0000_0002;
pub const SHERB_NOSOUND: u32 = 0x0000_0004;

/// `BBDeleteFile` status codes (`copy.h`).
pub const BBDELETE_SUCCESS: u32 = 0x0000_0000;
pub const BBDELETE_UNKNOWN_ERROR: u32 = 0x0000_0001;
pub const BBDELETE_FORCE_NUKE: u32 = 0x0000_0002;
pub const BBDELETE_CANNOT_DELETE: u32 = 0x0000_0004;
pub const BBDELETE_SIZE_TOO_BIG: u32 = 0x0000_0008;
pub const BBDELETE_PATH_TOO_LONG: u32 = 0x0000_0010;
pub const BBDELETE_NUKE_OFFLINE: u32 = 0x0000_0020;
pub const BBDELETE_CANCELLED: u32 = 0x0000_0040;

/// Modern `$I` metadata format versions.
pub const DOLLAR_I_VERSION_1: u64 = 1;
pub const DOLLAR_I_VERSION_2: u64 = 2;
pub const DOLLAR_I_V1_SIZE: usize = 544;

// ---------------------------------------------------------------------------
// INFO2 binary structures (BBDATAHEADER + BBDATAENTRYW)
// ---------------------------------------------------------------------------

/// Errors returned while parsing `INFO2` or `$I` binary records.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BitBucketError {
    Truncated,
    UnsupportedVersion(u64),
    InvalidEntrySize(u32),
    InvalidDrive(String),
    NotFound(String),
    ForceNuke,
    SizeTooBig,
    PathTooLong,
}

/// Exact NT 5.1 `BBDATAHEADER` (20 bytes, little-endian).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BbDataHeader {
    pub id_version: i32,
    pub c_files: i32,
    pub c_current: i32,
    pub cb_data_entry_size: u32,
    pub dw_size: u32,
}

impl BbDataHeader {
    pub fn to_bytes(&self) -> [u8; BBDATAHEADER_SIZE] {
        let mut out = [0u8; BBDATAHEADER_SIZE];
        out[0..4].copy_from_slice(&self.id_version.to_le_bytes());
        out[4..8].copy_from_slice(&self.c_files.to_le_bytes());
        out[8..12].copy_from_slice(&self.c_current.to_le_bytes());
        out[12..16].copy_from_slice(&self.cb_data_entry_size.to_le_bytes());
        out[16..20].copy_from_slice(&self.dw_size.to_le_bytes());
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, BitBucketError> {
        if bytes.len() < BBDATAHEADER_SIZE {
            return Err(BitBucketError::Truncated);
        }
        Ok(Self {
            id_version: i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
            c_files: i32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]),
            c_current: i32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]),
            cb_data_entry_size: u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]),
            dw_size: u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]),
        })
    }
}

/// Exact NT 5.1 Unicode `BBDATAENTRYW` record (800 bytes, little-endian).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BbDataEntryW {
    /// Short / ANSI path; leading `0x00` marks a deleted (tombstoned) record.
    pub sz_short_name: String,
    /// Monotonic index (`iIndex`) used to form `D<drive><index><ext>`.
    pub i_index: i32,
    /// Drive index (`0 = A:`, `2 = C:`, ..., `26 = SERVER_DRIVE`).
    pub id_drive: i32,
    /// Deletion timestamp as Windows 64-bit `FILETIME` (100ns ticks since 1601).
    pub deletion_filetime: u64,
    /// Original file size (or cluster-rounded size in bytes).
    pub dw_size: u32,
    /// Full Unicode original path (`WCHAR szOriginal[260]`).
    pub sz_original: String,
    /// Tombstone flag (`IsDeletedEntry(pbbde)` in `bitbuck.h`).
    pub is_deleted: bool,
}

impl BbDataEntryW {
    /// Serializes this entry into the exact 800-byte NT 5.1 `BBDATAENTRYW` layout.
    pub fn to_bytes(&self) -> [u8; BBDATAENTRYW_SIZE] {
        let mut out = [0u8; BBDATAENTRYW_SIZE];

        // Offset 0..260: CHAR szShortName[MAX_PATH]
        if !self.is_deleted {
            let short_bytes = self.sz_short_name.as_bytes();
            let n = short_bytes.len().min(MAX_PATH - 1);
            out[..n].copy_from_slice(&short_bytes[..n]);
        }
        // Offset 260..264: int iIndex
        out[260..264].copy_from_slice(&self.i_index.to_le_bytes());
        // Offset 264..268: int idDrive
        out[264..268].copy_from_slice(&self.id_drive.to_le_bytes());
        // Offset 268..276: FILETIME (dwLowDateTime, dwHighDateTime)
        let ft_low = (self.deletion_filetime & 0xFFFF_FFFF) as u32;
        let ft_high = (self.deletion_filetime >> 32) as u32;
        out[268..272].copy_from_slice(&ft_low.to_le_bytes());
        out[272..276].copy_from_slice(&ft_high.to_le_bytes());
        // Offset 276..280: DWORD dwSize
        out[276..280].copy_from_slice(&self.dw_size.to_le_bytes());
        // Offset 280..800: WCHAR szOriginal[MAX_PATH]
        let mut w_idx = 0usize;
        for cu in self.sz_original.encode_utf16() {
            if w_idx >= MAX_PATH - 1 {
                break;
            }
            let pos = 280 + w_idx * 2;
            out[pos..pos + 2].copy_from_slice(&cu.to_le_bytes());
            w_idx += 1;
        }
        out
    }

    /// Parses an 800-byte `BBDATAENTRYW` (or 280-byte `BBDATAENTRYA`) record.
    pub fn from_bytes(bytes: &[u8], entry_size: usize) -> Result<Self, BitBucketError> {
        if entry_size != BBDATAENTRYW_SIZE && entry_size != BBDATAENTRYA_SIZE {
            return Err(BitBucketError::InvalidEntrySize(entry_size as u32));
        }
        if bytes.len() < entry_size {
            return Err(BitBucketError::Truncated);
        }

        let is_deleted = bytes[0] == 0;
        let sz_short_name = read_c_string_ascii(&bytes[0..MAX_PATH]);
        let i_index = i32::from_le_bytes([bytes[260], bytes[261], bytes[262], bytes[263]]);
        let id_drive = i32::from_le_bytes([bytes[264], bytes[265], bytes[266], bytes[267]]);
        let ft_low = u32::from_le_bytes([bytes[268], bytes[269], bytes[270], bytes[271]]) as u64;
        let ft_high = u32::from_le_bytes([bytes[272], bytes[273], bytes[274], bytes[275]]) as u64;
        let deletion_filetime = (ft_high << 32) | ft_low;
        let dw_size = u32::from_le_bytes([bytes[276], bytes[277], bytes[278], bytes[279]]);

        let sz_original = if entry_size == BBDATAENTRYW_SIZE {
            read_utf16le_z(&bytes[280..800])
        } else {
            sz_short_name.clone()
        };

        Ok(Self {
            sz_short_name,
            i_index,
            id_drive,
            deletion_filetime,
            dw_size,
            sz_original,
            is_deleted,
        })
    }

    /// Computes the NT 5.1 recycled filename `D<drive><index><ext>`
    /// (`GetDeletedFileNameFromParts` in `bitbuck.c`).
    pub fn deleted_file_name(&self) -> String {
        deleted_file_name_from_parts(self.id_drive, self.i_index, &self.sz_original)
    }
}

/// Complete binary `INFO2` file image (header + entries).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Info2Database {
    pub header: BbDataHeader,
    pub entries: Vec<BbDataEntryW>,
}

impl Info2Database {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(BBDATAHEADER_SIZE + self.entries.len() * BBDATAENTRYW_SIZE);
        out.extend_from_slice(&self.header.to_bytes());
        for e in &self.entries {
            out.extend_from_slice(&e.to_bytes());
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, BitBucketError> {
        let header = BbDataHeader::from_bytes(bytes)?;
        let entry_size = header.cb_data_entry_size as usize;
        if entry_size != BBDATAENTRYW_SIZE && entry_size != BBDATAENTRYA_SIZE {
            return Err(BitBucketError::InvalidEntrySize(header.cb_data_entry_size));
        }
        let body = &bytes[BBDATAHEADER_SIZE..];
        let count = body.len() / entry_size;
        let mut entries = Vec::with_capacity(count);
        for i in 0..count {
            let start = i * entry_size;
            let entry = BbDataEntryW::from_bytes(&body[start..start + entry_size], entry_size)?;
            entries.push(entry);
        }
        Ok(Self { header, entries })
    }
}

// ---------------------------------------------------------------------------
// Modern $I / $R Recycle Bin metadata (Vista+ / Win10+ format)
// ---------------------------------------------------------------------------

/// Modern `$Recycle.Bin` `$I` metadata record (supports Version 1 and Version 2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DollarIMetadata {
    pub version: u64,
    pub original_size: u64,
    pub deletion_filetime: u64,
    pub original_path: String,
}

impl DollarIMetadata {
    /// Serializes `$I` metadata in either Version 1 (544-byte fixed) or Version 2
    /// (28-byte header + length-prefixed UTF-16LE path).
    pub fn to_bytes(&self) -> Result<Vec<u8>, BitBucketError> {
        match self.version {
            DOLLAR_I_VERSION_1 => {
                let mut out = vec![0u8; DOLLAR_I_V1_SIZE];
                out[0..8].copy_from_slice(&DOLLAR_I_VERSION_1.to_le_bytes());
                out[8..16].copy_from_slice(&self.original_size.to_le_bytes());
                out[16..24].copy_from_slice(&self.deletion_filetime.to_le_bytes());
                let mut idx = 0usize;
                for cu in self.original_path.encode_utf16() {
                    if idx >= MAX_PATH - 1 {
                        break;
                    }
                    let pos = 24 + idx * 2;
                    out[pos..pos + 2].copy_from_slice(&cu.to_le_bytes());
                    idx += 1;
                }
                Ok(out)
            }
            DOLLAR_I_VERSION_2 => {
                let mut utf16: Vec<u16> = self.original_path.encode_utf16().collect();
                utf16.push(0); // NUL terminator included in character count
                let char_count = utf16.len() as u32;
                let mut out = Vec::with_capacity(28 + utf16.len() * 2);
                out.extend_from_slice(&DOLLAR_I_VERSION_2.to_le_bytes());
                out.extend_from_slice(&self.original_size.to_le_bytes());
                out.extend_from_slice(&self.deletion_filetime.to_le_bytes());
                out.extend_from_slice(&char_count.to_le_bytes());
                for cu in utf16 {
                    out.extend_from_slice(&cu.to_le_bytes());
                }
                Ok(out)
            }
            other => Err(BitBucketError::UnsupportedVersion(other)),
        }
    }

    /// Parses a Version 1 or Version 2 `$I` metadata buffer.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, BitBucketError> {
        if bytes.len() < 24 {
            return Err(BitBucketError::Truncated);
        }
        let version = u64::from_le_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]);
        let original_size = u64::from_le_bytes([
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
        ]);
        let deletion_filetime = u64::from_le_bytes([
            bytes[16], bytes[17], bytes[18], bytes[19], bytes[20], bytes[21], bytes[22], bytes[23],
        ]);

        match version {
            DOLLAR_I_VERSION_1 => {
                if bytes.len() < DOLLAR_I_V1_SIZE {
                    return Err(BitBucketError::Truncated);
                }
                let original_path = read_utf16le_z(&bytes[24..DOLLAR_I_V1_SIZE]);
                Ok(Self {
                    version,
                    original_size,
                    deletion_filetime,
                    original_path,
                })
            }
            DOLLAR_I_VERSION_2 => {
                if bytes.len() < 28 {
                    return Err(BitBucketError::Truncated);
                }
                let char_count =
                    u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]) as usize;
                let byte_len = char_count.saturating_mul(2);
                if bytes.len() < 28 + byte_len {
                    return Err(BitBucketError::Truncated);
                }
                let original_path = read_utf16le_z(&bytes[28..28 + byte_len]);
                Ok(Self {
                    version,
                    original_size,
                    deletion_filetime,
                    original_path,
                })
            }
            other => Err(BitBucketError::UnsupportedVersion(other)),
        }
    }
}

/// Exact `SHQUERYRBINFO` returned by `SHQueryRecycleBin` (`shellapi.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShQueryRbInfo {
    pub cb_size: u32,
    pub i64_size: u64,
    pub i64_num_items: u64,
}

impl Default for ShQueryRbInfo {
    fn default() -> Self {
        Self {
            cb_size: 20,
            i64_size: 0,
            i64_num_items: 0,
        }
    }
}

/// Per-drive BitBucket policy (`BBSYNCOBJECT` subset in `bitbuck.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DriveBucketConfig {
    pub max_size_bytes: u64,
    pub nuke_on_delete: bool,
}

impl Default for DriveBucketConfig {
    fn default() -> Self {
        Self {
            max_size_bytes: 1024 * 1024 * 1024, // 1 GiB default cap
            nuke_on_delete: false,
        }
    }
}

/// A recycled item held in `BitBucket` with both NT 5.1 `INFO2` and modern
/// `$I`/`$R` metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecycledItem {
    pub info2_entry: BbDataEntryW,
    pub dollar_i_name: String,
    pub dollar_r_name: String,
    pub dollar_i_meta: DollarIMetadata,
    pub is_dir: bool,
    pub data: Vec<u8>,
}

/// Restored payload returned by `BitBucket::restore_file`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestoredItem {
    pub original_path: String,
    pub is_dir: bool,
    pub data: Vec<u8>,
    pub index: i32,
}

/// NT 5.1 BitBucket (Recycle Bin) engine supporting both `INFO2` and `$I`/`$R`.
#[derive(Debug, Clone)]
pub struct BitBucket {
    next_index: i32,
    drive_configs: BTreeMap<i32, DriveBucketConfig>,
    items: BTreeMap<i32, RecycledItem>,
    /// Historical tombstones kept so `INFO2` serialization preserves deleted slots
    /// until compacted or emptied.
    tombstones: Vec<BbDataEntryW>,
}

impl Default for BitBucket {
    fn default() -> Self {
        Self::new()
    }
}

impl BitBucket {
    pub fn new() -> Self {
        Self {
            next_index: 1,
            drive_configs: BTreeMap::new(),
            items: BTreeMap::new(),
            tombstones: Vec::new(),
        }
    }

    /// Configures per-drive Recycle Bin limits (`iPercent` / `fNukeOnDelete`).
    pub fn set_drive_config(&mut self, drive_id: i32, config: DriveBucketConfig) {
        self.drive_configs.insert(drive_id, config);
    }

    /// Moves a file or directory payload into the Recycle Bin, creating both
    /// an NT 5.1 `INFO2` `BBDATAENTRYW` record and modern `$I`/`$R` metadata.
    pub fn recycle_file(
        &mut self,
        original_path: &str,
        data: Vec<u8>,
        is_dir: bool,
        deletion_filetime: u64,
    ) -> Result<RecycledItem, BitBucketError> {
        if original_path.len() >= MAX_PATH {
            return Err(BitBucketError::PathTooLong);
        }
        let drive_id = drive_id_from_path(original_path)
            .ok_or_else(|| BitBucketError::InvalidDrive(original_path.to_string()))?;

        let cfg = self
            .drive_configs
            .get(&drive_id)
            .copied()
            .unwrap_or_default();
        if cfg.nuke_on_delete {
            return Err(BitBucketError::ForceNuke);
        }
        let item_size = data.len() as u64;
        if item_size > cfg.max_size_bytes {
            return Err(BitBucketError::SizeTooBig);
        }

        let idx = self.next_index;
        self.next_index += 1;

        let info2_entry = BbDataEntryW {
            sz_short_name: original_path.to_string(),
            i_index: idx,
            id_drive: drive_id,
            deletion_filetime,
            dw_size: item_size.min(u32::MAX as u64) as u32,
            sz_original: original_path.to_string(),
            is_deleted: false,
        };

        let ext = path_extension(original_path);
        let id_tag = format!("{:06X}", idx as u32);
        let dollar_i_name = format!("$I{}{}", id_tag, ext);
        let dollar_r_name = format!("$R{}{}", id_tag, ext);
        let dollar_i_meta = DollarIMetadata {
            version: DOLLAR_I_VERSION_2,
            original_size: item_size,
            deletion_filetime,
            original_path: original_path.to_string(),
        };

        let item = RecycledItem {
            info2_entry,
            dollar_i_name,
            dollar_r_name,
            dollar_i_meta,
            is_dir,
            data,
        };
        self.items.insert(idx, item.clone());
        Ok(item)
    }

    /// Restores a recycled item by its monotonic `iIndex`.
    ///
    /// Marks its `INFO2` record deleted (tombstoned) and returns the original
    /// path and data payload.
    pub fn restore_file(&mut self, index: i32) -> Result<RestoredItem, BitBucketError> {
        let mut item = self
            .items
            .remove(&index)
            .ok_or_else(|| BitBucketError::NotFound(format!("index {}", index)))?;
        item.info2_entry.is_deleted = true;
        self.tombstones.push(item.info2_entry);
        Ok(RestoredItem {
            original_path: item.dollar_i_meta.original_path,
            is_dir: item.is_dir,
            data: item.data,
            index,
        })
    }

    /// Restores the most recently recycled item matching `original_path`
    /// (case-insensitive).
    pub fn restore_by_original_path(
        &mut self,
        original_path: &str,
    ) -> Result<RestoredItem, BitBucketError> {
        let found_idx = self
            .items
            .iter()
            .rev()
            .find(|(_, item)| {
                item.info2_entry
                    .sz_original
                    .eq_ignore_ascii_case(original_path)
            })
            .map(|(k, _)| *k)
            .ok_or_else(|| BitBucketError::NotFound(original_path.to_string()))?;
        self.restore_file(found_idx)
    }

    /// Returns all currently active (non-restored) recycled items.
    pub fn active_items(&self) -> Vec<&RecycledItem> {
        self.items.values().collect()
    }

    /// `SHQueryRecycleBin`: returns total item count and byte size for all
    /// drives (`root_path == None`) or a specific drive root (e.g. `Some("C:\\")`).
    pub fn sh_query_recycle_bin(&self, root_path: Option<&str>) -> ShQueryRbInfo {
        let filter_drive = root_path.and_then(drive_id_from_path);
        let mut count = 0u64;
        let mut total_bytes = 0u64;
        for item in self.items.values() {
            if let Some(d) = filter_drive {
                if item.info2_entry.id_drive != d {
                    continue;
                }
            }
            count += 1;
            total_bytes += item.dollar_i_meta.original_size;
        }
        ShQueryRbInfo {
            cb_size: 20,
            i64_size: total_bytes,
            i64_num_items: count,
        }
    }

    /// `SHEmptyRecycleBin`: permanently purges all items (or only items on
    /// `root_path`'s drive). Returns the number of items purged.
    pub fn empty_recycle_bin(&mut self, root_path: Option<&str>, _flags: u32) -> usize {
        let filter_drive = root_path.and_then(drive_id_from_path);
        match filter_drive {
            None => {
                let n = self.items.len();
                self.items.clear();
                self.tombstones.clear();
                n
            }
            Some(drive_id) => {
                let keys: Vec<i32> = self
                    .items
                    .iter()
                    .filter(|(_, v)| v.info2_entry.id_drive == drive_id)
                    .map(|(k, _)| *k)
                    .collect();
                let n = keys.len();
                for k in keys {
                    self.items.remove(&k);
                }
                self.tombstones.retain(|t| t.id_drive != drive_id);
                n
            }
        }
    }

    /// Exports an exact NT 5.1 binary `INFO2` file for `drive_id` (or all drives
    /// if `None`), including both active records and deleted tombstones.
    pub fn export_info2(&self, drive_id: Option<i32>) -> Info2Database {
        let mut entries = Vec::new();
        let mut active_count = 0i32;
        let mut total_size = 0u32;

        for t in &self.tombstones {
            if drive_id.is_none() || drive_id == Some(t.id_drive) {
                entries.push(t.clone());
            }
        }
        for item in self.items.values() {
            if drive_id.is_none() || drive_id == Some(item.info2_entry.id_drive) {
                active_count += 1;
                total_size = total_size.saturating_add(item.info2_entry.dw_size);
                entries.push(item.info2_entry.clone());
            }
        }

        let header = BbDataHeader {
            id_version: BITBUCKET_FINAL_VERSION,
            c_files: active_count,
            c_current: self.next_index,
            cb_data_entry_size: BBDATAENTRYW_SIZE as u32,
            dw_size: total_size,
        };

        Info2Database { header, entries }
    }
}

// ---------------------------------------------------------------------------
// Helper functions matching bitbuck.c
// ---------------------------------------------------------------------------

/// Converts a drive path (`"C:\\..."`) to its NT 5.1 drive index (`0` = A, `2` = C).
pub fn drive_id_from_path(path: &str) -> Option<i32> {
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let upper = bytes[0].to_ascii_uppercase();
        Some((upper - b'A') as i32)
    } else {
        None
    }
}

/// Converts a drive index (`0..=25`) to its lowercase drive letter (`'a'..='z'`).
pub fn drive_char(id_drive: i32) -> char {
    if (0..26).contains(&id_drive) {
        (b'a' + id_drive as u8) as char
    } else {
        '@'
    }
}

/// Exact `GetDeletedFileNameFromParts` from NT 5.1 `bitbuck.c`:
/// formats `"D<drive><index><ext>"` (for example `"Dc1.txt"`).
pub fn deleted_file_name_from_parts(id_drive: i32, i_index: i32, original_path: &str) -> String {
    let ext = path_extension(original_path);
    format!("D{}{}{}", drive_char(id_drive), i_index, ext)
}

fn path_extension(path: &str) -> &str {
    let leaf = match path.rfind(|c| c == '\\' || c == '/') {
        Some(idx) => &path[idx + 1..],
        None => path,
    };
    match leaf.rfind('.') {
        Some(idx) if idx > 0 => &leaf[idx..],
        _ => "",
    }
}

fn read_c_string_ascii(buf: &[u8]) -> String {
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).into_owned()
}

fn read_utf16le_z(buf: &[u8]) -> String {
    let mut units = Vec::with_capacity(buf.len() / 2);
    let mut i = 0usize;
    while i + 1 < buf.len() {
        let cu = u16::from_le_bytes([buf[i], buf[i + 1]]);
        if cu == 0 {
            break;
        }
        units.push(cu);
        i += 2;
    }
    String::from_utf16_lossy(&units)
}
