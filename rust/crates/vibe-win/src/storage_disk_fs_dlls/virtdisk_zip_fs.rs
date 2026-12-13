//! Zero-dependency safe Rust implementations of:
//! - `virtdisk.dll` (`VirtDiskHost`: VHD `conectix` footer + one's-complement checksum, VHDX `vhdxfile` + `head` CRC-32C)
//! - `zipfldr.dll` and `cabview.dll` (`ZipFldrEngine`: PKZIP Store writer/reader with IEEE CRC-32 and MSCF CAB writer/reader)
//! - `fmifs.dll`, `ifsutil.dll`, `untfs.dll`, `ufat.dll`, `vdsutil.dll` (`FsFormatCheckDlls`: NTFS VBR/MFT and FAT32 BPB format/check)

use std::collections::BTreeMap;

/// Error type for virtual disk, archive, and filesystem utility DLL operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StorageError {
    NotFound(String),
    AlreadyExists(String),
    InvalidFormat(String),
    ChecksumMismatch { expected: u32, actual: u32 },
    InvalidParameter(String),
    InvalidState(String),
    Unsupported(String),
}

// ============================================================================
// CRC-32 (IEEE 802.3) and CRC-32C (Castagnoli, used by VHDX)
// ============================================================================

/// Computes standard IEEE 802.3 CRC-32 (reflected polynomial 0xEDB88320).
pub fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

/// Computes Castagnoli CRC-32C (reflected polynomial 0x82F63B78), used by Microsoft VHDX headers.
pub fn crc32c(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0x82F6_3B78;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

// ============================================================================
// virtdisk.dll: VHD (.vhd) and VHDX (.vhdx) Virtual Disk Host
// ============================================================================

pub const VHD_COOKIE: &[u8; 8] = b"conectix";
pub const VHD_FOOTER_SIZE: usize = 512;
pub const VHD_FORMAT_VERSION: u32 = 0x0001_0000;
pub const VHD_CREATOR_HOST_WIN: u32 = 0x5769_326B; // "Wi2k"
pub const VHD_FIXED_DATA_OFFSET: u64 = 0xFFFF_FFFF_FFFF_FFFF;

pub const VHDX_FILE_SIGNATURE: &[u8; 8] = b"vhdxfile";
pub const VHDX_HEADER_SIGNATURE: &[u8; 4] = b"head";
pub const VHDX_REGION_SIGNATURE: &[u8; 4] = b"regi";
pub const VHDX_HEADER1_OFFSET: usize = 0x10000;
pub const VHDX_HEADER2_OFFSET: usize = 0x20000;
pub const VHDX_REGION1_OFFSET: usize = 0x30000;
pub const VHDX_HEADER_BLOCK_SIZE: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualDiskFormat {
    Vhd,
    Vhdx,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VhdDiskType {
    Fixed = 2,
    Dynamic = 3,
    Differencing = 4,
}

impl VhdDiskType {
    pub fn from_u32(v: u32) -> Result<Self, StorageError> {
        match v {
            2 => Ok(Self::Fixed),
            3 => Ok(Self::Dynamic),
            4 => Ok(Self::Differencing),
            other => Err(StorageError::InvalidFormat(format!(
                "unsupported VHD disk type: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VhdGeometry {
    pub cylinders: u16,
    pub heads: u8,
    pub sectors_per_track: u8,
}

impl VhdGeometry {
    /// Computes CHS geometry using the exact formula from the Microsoft VHD 1.0 specification.
    pub fn from_total_sectors(total_sectors: u64) -> Self {
        let clamped = total_sectors.min(65535 * 16 * 255);
        let (sectors_per_track, heads, cylinder_times_heads) = if clamped >= 65535 * 16 * 63 {
            let spt = 255u64;
            let h = 16u64;
            let cth = clamped / spt;
            (spt, h, cth)
        } else {
            let spt = 17u64;
            let cth = clamped / spt;
            let mut h = (cth + 1023) / 1024;
            if h < 4 {
                h = 4;
            }
            if cth >= h * 1024 || h > 16 {
                let spt2 = 31u64;
                let h2 = 16u64;
                let cth2 = clamped / spt2;
                if cth2 >= h2 * 1024 {
                    let spt3 = 63u64;
                    let h3 = 16u64;
                    let cth3 = clamped / spt3;
                    (spt3, h3, cth3)
                } else {
                    (spt2, h2, cth2)
                }
            } else {
                (spt, h, cth)
            }
        };
        let cylinders = (cylinder_times_heads / heads).min(u64::from(u16::MAX)) as u16;
        Self {
            cylinders: cylinders.max(1),
            heads: heads as u8,
            sectors_per_track: sectors_per_track as u8,
        }
    }
}

/// 512-byte Microsoft VHD (`conectix`) footer structure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VhdFooter {
    pub features: u32,
    pub format_version: u32,
    pub data_offset: u64,
    pub timestamp: u32,
    pub creator_app: [u8; 4],
    pub creator_version: u32,
    pub creator_host_os: u32,
    pub original_size: u64,
    pub current_size: u64,
    pub geometry: VhdGeometry,
    pub disk_type: VhdDiskType,
    pub checksum: u32,
    pub unique_id: [u8; 16],
    pub saved_state: u8,
}

impl VhdFooter {
    pub fn new(size_bytes: u64, disk_type: VhdDiskType, unique_id: [u8; 16]) -> Self {
        let total_sectors = (size_bytes / 512).max(1);
        let data_offset = match disk_type {
            VhdDiskType::Fixed => VHD_FIXED_DATA_OFFSET,
            VhdDiskType::Dynamic | VhdDiskType::Differencing => 512,
        };
        let mut footer = Self {
            features: 0x0000_0002,
            format_version: VHD_FORMAT_VERSION,
            data_offset,
            timestamp: 0x31E2_8C00, // deterministic VHD epoch timestamp
            creator_app: *b"win ",
            creator_version: 0x0006_0001,
            creator_host_os: VHD_CREATOR_HOST_WIN,
            original_size: size_bytes,
            current_size: size_bytes,
            geometry: VhdGeometry::from_total_sectors(total_sectors),
            disk_type,
            checksum: 0,
            unique_id,
            saved_state: 0,
        };
        let raw = footer.to_bytes_with_checksum(0);
        footer.checksum = Self::compute_checksum(&raw);
        footer
    }

    /// Computes the VHD spec one's-complement checksum over a 512-byte footer (bytes 64..68 zeroed).
    pub fn compute_checksum(raw: &[u8; VHD_FOOTER_SIZE]) -> u32 {
        let mut sum: u32 = 0;
        for (i, &b) in raw.iter().enumerate() {
            if (64..68).contains(&i) {
                continue;
            }
            sum = sum.wrapping_add(u32::from(b));
        }
        !sum
    }

    fn to_bytes_with_checksum(&self, checksum: u32) -> [u8; VHD_FOOTER_SIZE] {
        let mut buf = [0u8; VHD_FOOTER_SIZE];
        buf[0..8].copy_from_slice(VHD_COOKIE);
        buf[8..12].copy_from_slice(&self.features.to_be_bytes());
        buf[12..16].copy_from_slice(&self.format_version.to_be_bytes());
        buf[16..24].copy_from_slice(&self.data_offset.to_be_bytes());
        buf[24..28].copy_from_slice(&self.timestamp.to_be_bytes());
        buf[28..32].copy_from_slice(&self.creator_app);
        buf[32..36].copy_from_slice(&self.creator_version.to_be_bytes());
        buf[36..40].copy_from_slice(&self.creator_host_os.to_be_bytes());
        buf[40..48].copy_from_slice(&self.original_size.to_be_bytes());
        buf[48..56].copy_from_slice(&self.current_size.to_be_bytes());
        buf[56..58].copy_from_slice(&self.geometry.cylinders.to_be_bytes());
        buf[58] = self.geometry.heads;
        buf[59] = self.geometry.sectors_per_track;
        buf[60..64].copy_from_slice(&(self.disk_type as u32).to_be_bytes());
        buf[64..68].copy_from_slice(&checksum.to_be_bytes());
        buf[68..84].copy_from_slice(&self.unique_id);
        buf[84] = self.saved_state;
        buf
    }

    pub fn to_bytes(&self) -> [u8; VHD_FOOTER_SIZE] {
        let mut raw = self.to_bytes_with_checksum(0);
        let csum = Self::compute_checksum(&raw);
        raw[64..68].copy_from_slice(&csum.to_be_bytes());
        raw
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, StorageError> {
        if bytes.len() < VHD_FOOTER_SIZE {
            return Err(StorageError::InvalidFormat(
                "VHD footer must be at least 512 bytes".to_string(),
            ));
        }
        let footer_slice = &bytes[bytes.len() - VHD_FOOTER_SIZE..];
        let mut raw = [0u8; VHD_FOOTER_SIZE];
        raw.copy_from_slice(footer_slice);

        if &raw[0..8] != VHD_COOKIE {
            return Err(StorageError::InvalidFormat(
                "missing VHD conectix cookie".to_string(),
            ));
        }
        let stored_checksum = u32::from_be_bytes([raw[64], raw[65], raw[66], raw[67]]);
        let computed = Self::compute_checksum(&raw);
        if stored_checksum != computed {
            return Err(StorageError::ChecksumMismatch {
                expected: computed,
                actual: stored_checksum,
            });
        }

        let features = u32::from_be_bytes([raw[8], raw[9], raw[10], raw[11]]);
        let format_version = u32::from_be_bytes([raw[12], raw[13], raw[14], raw[15]]);
        let data_offset = u64::from_be_bytes([
            raw[16], raw[17], raw[18], raw[19], raw[20], raw[21], raw[22], raw[23],
        ]);
        let timestamp = u32::from_be_bytes([raw[24], raw[25], raw[26], raw[27]]);
        let mut creator_app = [0u8; 4];
        creator_app.copy_from_slice(&raw[28..32]);
        let creator_version = u32::from_be_bytes([raw[32], raw[33], raw[34], raw[35]]);
        let creator_host_os = u32::from_be_bytes([raw[36], raw[37], raw[38], raw[39]]);
        let original_size = u64::from_be_bytes([
            raw[40], raw[41], raw[42], raw[43], raw[44], raw[45], raw[46], raw[47],
        ]);
        let current_size = u64::from_be_bytes([
            raw[48], raw[49], raw[50], raw[51], raw[52], raw[53], raw[54], raw[55],
        ]);
        let cylinders = u16::from_be_bytes([raw[56], raw[57]]);
        let heads = raw[58];
        let sectors_per_track = raw[59];
        let disk_type =
            VhdDiskType::from_u32(u32::from_be_bytes([raw[60], raw[61], raw[62], raw[63]]))?;
        let mut unique_id = [0u8; 16];
        unique_id.copy_from_slice(&raw[68..84]);
        let saved_state = raw[84];

        Ok(Self {
            features,
            format_version,
            data_offset,
            timestamp,
            creator_app,
            creator_version,
            creator_host_os,
            original_size,
            current_size,
            geometry: VhdGeometry {
                cylinders,
                heads,
                sectors_per_track,
            },
            disk_type,
            checksum: stored_checksum,
            unique_id,
            saved_state,
        })
    }
}

/// Parsed Microsoft VHDX (`vhdxfile` + `head`) header metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VhdxHeaderInfo {
    pub creator: String,
    pub sequence_number: u64,
    pub file_write_guid: [u8; 16],
    pub data_write_guid: [u8; 16],
    pub log_guid: [u8; 16],
    pub log_version: u16,
    pub version: u16,
    pub log_length: u32,
    pub log_offset: u64,
    pub checksum: u32,
}

impl VhdxHeaderInfo {
    /// Builds a spec-compliant VHDX header section (256 KiB: File Type Identifier + Header 1 + Header 2 + Region Table 1).
    pub fn build_vhdx_header_image(
        creator: &str,
        file_write_guid: [u8; 16],
        data_write_guid: [u8; 16],
    ) -> Vec<u8> {
        let total_len = VHDX_REGION1_OFFSET + VHDX_HEADER_BLOCK_SIZE;
        let mut img = vec![0u8; total_len];

        // 0x00000: File Type Identifier ("vhdxfile" + UTF-16LE creator up to 256 u16 units)
        img[0..8].copy_from_slice(VHDX_FILE_SIGNATURE);
        let mut offset = 8;
        for unit in creator.encode_utf16().take(256) {
            img[offset..offset + 2].copy_from_slice(&unit.to_le_bytes());
            offset += 2;
        }

        // Write Header 1 (seq 1) at 0x10000 and Header 2 (seq 2) at 0x20000
        Self::write_header_block(
            &mut img[VHDX_HEADER1_OFFSET..VHDX_HEADER1_OFFSET + VHDX_HEADER_BLOCK_SIZE],
            1,
            file_write_guid,
            data_write_guid,
        );
        Self::write_header_block(
            &mut img[VHDX_HEADER2_OFFSET..VHDX_HEADER2_OFFSET + VHDX_HEADER_BLOCK_SIZE],
            2,
            file_write_guid,
            data_write_guid,
        );

        // 0x30000: Region Table 1 ("regi" + CRC-32C + entry count 0)
        let reg = &mut img[VHDX_REGION1_OFFSET..VHDX_REGION1_OFFSET + VHDX_HEADER_BLOCK_SIZE];
        reg[0..4].copy_from_slice(VHDX_REGION_SIGNATURE);
        reg[8..12].copy_from_slice(&0u32.to_le_bytes());
        let reg_crc = crc32c(reg);
        reg[4..8].copy_from_slice(&reg_crc.to_le_bytes());

        img
    }

    fn write_header_block(
        block: &mut [u8],
        seq: u64,
        file_write_guid: [u8; 16],
        data_write_guid: [u8; 16],
    ) {
        block[0..4].copy_from_slice(VHDX_HEADER_SIGNATURE);
        // bytes 4..8 are CRC-32C, zeroed during calculation
        block[8..16].copy_from_slice(&seq.to_le_bytes());
        block[16..32].copy_from_slice(&file_write_guid);
        block[32..48].copy_from_slice(&data_write_guid);
        // log_guid 48..64 stays zero
        block[64..66].copy_from_slice(&0u16.to_le_bytes()); // log_version = 0
        block[66..68].copy_from_slice(&1u16.to_le_bytes()); // version = 1
        block[68..72].copy_from_slice(&(1024u32 * 1024).to_le_bytes()); // log_length = 1 MiB
        block[72..80].copy_from_slice(&(1024u64 * 1024).to_le_bytes()); // log_offset = 1 MiB
        let csum = crc32c(block);
        block[4..8].copy_from_slice(&csum.to_le_bytes());
    }

    fn parse_header_block(block: &[u8]) -> Result<Self, StorageError> {
        if block.len() < VHDX_HEADER_BLOCK_SIZE {
            return Err(StorageError::InvalidFormat(
                "VHDX header block too short".to_string(),
            ));
        }
        let slice = &block[..VHDX_HEADER_BLOCK_SIZE];
        if &slice[0..4] != VHDX_HEADER_SIGNATURE {
            return Err(StorageError::InvalidFormat(
                "missing VHDX head signature".to_string(),
            ));
        }
        let stored_crc = u32::from_le_bytes([slice[4], slice[5], slice[6], slice[7]]);
        let mut copy = slice.to_vec();
        copy[4..8].fill(0);
        let computed = crc32c(&copy);
        if stored_crc != computed {
            return Err(StorageError::ChecksumMismatch {
                expected: computed,
                actual: stored_crc,
            });
        }
        let sequence_number = u64::from_le_bytes([
            slice[8], slice[9], slice[10], slice[11], slice[12], slice[13], slice[14], slice[15],
        ]);
        let mut file_write_guid = [0u8; 16];
        file_write_guid.copy_from_slice(&slice[16..32]);
        let mut data_write_guid = [0u8; 16];
        data_write_guid.copy_from_slice(&slice[32..48]);
        let mut log_guid = [0u8; 16];
        log_guid.copy_from_slice(&slice[48..64]);
        let log_version = u16::from_le_bytes([slice[64], slice[65]]);
        let version = u16::from_le_bytes([slice[66], slice[67]]);
        if version != 1 {
            return Err(StorageError::InvalidFormat(format!(
                "unsupported VHDX version: {version}"
            )));
        }
        let log_length = u32::from_le_bytes([slice[68], slice[69], slice[70], slice[71]]);
        let log_offset = u64::from_le_bytes([
            slice[72], slice[73], slice[74], slice[75], slice[76], slice[77], slice[78], slice[79],
        ]);

        Ok(Self {
            creator: String::new(),
            sequence_number,
            file_write_guid,
            data_write_guid,
            log_guid,
            log_version,
            version,
            log_length,
            log_offset,
            checksum: stored_crc,
        })
    }

    /// Parses the VHDX File Type Identifier and selects the valid header with highest sequence number.
    pub fn parse(image: &[u8]) -> Result<Self, StorageError> {
        if image.len() < VHDX_HEADER1_OFFSET + VHDX_HEADER_BLOCK_SIZE {
            return Err(StorageError::InvalidFormat(
                "VHDX image too small for header section".to_string(),
            ));
        }
        if &image[0..8] != VHDX_FILE_SIGNATURE {
            return Err(StorageError::InvalidFormat(
                "missing VHDX vhdxfile signature".to_string(),
            ));
        }
        let mut utf16 = Vec::new();
        for chunk in image[8..520].chunks_exact(2) {
            let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
            if unit == 0 {
                break;
            }
            utf16.push(unit);
        }
        let creator = String::from_utf16_lossy(&utf16);

        let h1 = Self::parse_header_block(
            &image[VHDX_HEADER1_OFFSET..VHDX_HEADER1_OFFSET + VHDX_HEADER_BLOCK_SIZE],
        );
        let h2 = if image.len() >= VHDX_HEADER2_OFFSET + VHDX_HEADER_BLOCK_SIZE {
            Self::parse_header_block(
                &image[VHDX_HEADER2_OFFSET..VHDX_HEADER2_OFFSET + VHDX_HEADER_BLOCK_SIZE],
            )
            .ok()
        } else {
            None
        };

        let mut chosen = match (h1, h2) {
            (Ok(a), Some(b)) => {
                if b.sequence_number >= a.sequence_number {
                    b
                } else {
                    a
                }
            }
            (Ok(a), None) => a,
            (Err(_), Some(b)) => b,
            (Err(e), None) => return Err(e),
        };
        chosen.creator = creator;
        Ok(chosen)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualDiskInfo {
    pub path: String,
    pub format: VirtualDiskFormat,
    pub virtual_size: u64,
    pub physical_size: u64,
    pub block_size: u32,
    pub sector_size: u32,
    pub identifier: [u8; 16],
    pub attached: bool,
    pub physical_path: Option<String>,
    pub geometry: Option<VhdGeometry>,
}

#[derive(Debug, Clone)]
struct StoredVirtualDisk {
    path: String,
    format: VirtualDiskFormat,
    virtual_size: u64,
    block_size: u32,
    sector_size: u32,
    identifier: [u8; 16],
    geometry: Option<VhdGeometry>,
    raw_bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
struct OpenDiskHandle {
    disk_path: String,
    access_mask: u32,
    attached: bool,
    attach_flags: u32,
    physical_path: Option<String>,
}

/// `virtdisk.dll` host implementing Open/Attach/Detach/GetVirtualDiskInformation for VHD and VHDX.
#[derive(Debug, Default)]
pub struct VirtDiskHost {
    disks: BTreeMap<String, StoredVirtualDisk>,
    handles: BTreeMap<u32, OpenDiskHandle>,
    next_handle: u32,
    next_drive_index: u32,
}

impl VirtDiskHost {
    pub fn new() -> Self {
        Self {
            disks: BTreeMap::new(),
            handles: BTreeMap::new(),
            next_handle: 0x100,
            next_drive_index: 1,
        }
    }

    fn normalize_path(path: &str) -> String {
        path.to_ascii_lowercase()
    }

    fn synthesize_guid(seed: u64) -> [u8; 16] {
        let mut guid = [0u8; 16];
        let a = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15).to_le_bytes();
        let b = seed
            .wrapping_add(1)
            .wrapping_mul(0xBF58_476D_1CE4_E5B9)
            .to_le_bytes();
        guid[0..8].copy_from_slice(&a);
        guid[8..16].copy_from_slice(&b);
        guid[6] = (guid[6] & 0x0F) | 0x40; // UUID v4
        guid[8] = (guid[8] & 0x3F) | 0x80; // RFC 4122 variant
        guid
    }

    /// Creates a new VHD or VHDX image in the virtual disk store and returns an open handle.
    pub fn create_virtual_disk(
        &mut self,
        path: &str,
        format: VirtualDiskFormat,
        size_bytes: u64,
        disk_type: VhdDiskType,
    ) -> Result<u32, StorageError> {
        if size_bytes < 512 || !size_bytes.is_multiple_of(512) {
            return Err(StorageError::InvalidParameter(
                "virtual disk size must be a non-zero multiple of 512 bytes".to_string(),
            ));
        }
        let key = Self::normalize_path(path);
        if self.disks.contains_key(&key) {
            return Err(StorageError::AlreadyExists(path.to_string()));
        }

        let guid = Self::synthesize_guid((self.disks.len() as u64) + 1);
        let (raw_bytes, geometry, block_size) = match format {
            VirtualDiskFormat::Vhd => {
                let footer = VhdFooter::new(size_bytes, disk_type, guid);
                let footer_bytes = footer.to_bytes();
                (footer_bytes.to_vec(), Some(footer.geometry), 2 * 1024 * 1024)
            }
            VirtualDiskFormat::Vhdx => {
                let data_guid = Self::synthesize_guid((self.disks.len() as u64) + 101);
                let raw = VhdxHeaderInfo::build_vhdx_header_image("vibeOS virtdisk.dll", guid, data_guid);
                (raw, None, 32 * 1024 * 1024)
            }
        };

        self.disks.insert(
            key,
            StoredVirtualDisk {
                path: path.to_string(),
                format,
                virtual_size: size_bytes,
                block_size,
                sector_size: 512,
                identifier: guid,
                geometry,
                raw_bytes,
            },
        );

        self.open_virtual_disk(path, 0x000F_0000)
    }

    /// Registers an externally supplied VHD or VHDX byte buffer after parsing and validating its headers.
    pub fn register_virtual_disk_bytes(
        &mut self,
        path: &str,
        raw_bytes: Vec<u8>,
    ) -> Result<VirtualDiskFormat, StorageError> {
        let key = Self::normalize_path(path);
        if raw_bytes.len() >= 8 && &raw_bytes[0..8] == VHDX_FILE_SIGNATURE {
            let hdr = VhdxHeaderInfo::parse(&raw_bytes)?;
            self.disks.insert(
                key,
                StoredVirtualDisk {
                    path: path.to_string(),
                    format: VirtualDiskFormat::Vhdx,
                    virtual_size: raw_bytes.len() as u64,
                    block_size: 32 * 1024 * 1024,
                    sector_size: 512,
                    identifier: hdr.file_write_guid,
                    geometry: None,
                    raw_bytes,
                },
            );
            Ok(VirtualDiskFormat::Vhdx)
        } else {
            let footer = VhdFooter::parse(&raw_bytes)?;
            self.disks.insert(
                key,
                StoredVirtualDisk {
                    path: path.to_string(),
                    format: VirtualDiskFormat::Vhd,
                    virtual_size: footer.current_size,
                    block_size: 2 * 1024 * 1024,
                    sector_size: 512,
                    identifier: footer.unique_id,
                    geometry: Some(footer.geometry),
                    raw_bytes,
                },
            );
            Ok(VirtualDiskFormat::Vhd)
        }
    }

    /// `OpenVirtualDisk`: opens a handle to a registered VHD or VHDX image.
    pub fn open_virtual_disk(&mut self, path: &str, access_mask: u32) -> Result<u32, StorageError> {
        let key = Self::normalize_path(path);
        if !self.disks.contains_key(&key) {
            return Err(StorageError::NotFound(path.to_string()));
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.handles.insert(
            handle,
            OpenDiskHandle {
                disk_path: key,
                access_mask,
                attached: false,
                attach_flags: 0,
                physical_path: None,
            },
        );
        Ok(handle)
    }

    /// `AttachVirtualDisk`: surfaces the virtual disk as a physical drive path.
    pub fn attach_virtual_disk(&mut self, handle: u32, flags: u32) -> Result<String, StorageError> {
        let entry = self
            .handles
            .get_mut(&handle)
            .ok_or_else(|| StorageError::NotFound(format!("handle {handle}")))?;
        if entry.attached {
            return Err(StorageError::InvalidState(
                "virtual disk is already attached".to_string(),
            ));
        }
        let drive_path = format!(r"\\.\PhysicalDrive{}", self.next_drive_index);
        self.next_drive_index += 1;
        entry.attached = true;
        entry.attach_flags = flags;
        entry.physical_path = Some(drive_path.clone());
        Ok(drive_path)
    }

    /// `DetachVirtualDisk`: detaches a currently attached virtual disk.
    pub fn detach_virtual_disk(&mut self, handle: u32) -> Result<(), StorageError> {
        let entry = self
            .handles
            .get_mut(&handle)
            .ok_or_else(|| StorageError::NotFound(format!("handle {handle}")))?;
        if !entry.attached {
            return Err(StorageError::InvalidState(
                "virtual disk is not attached".to_string(),
            ));
        }
        entry.attached = false;
        entry.physical_path = None;
        Ok(())
    }

    /// `GetVirtualDiskInformation`: returns size, geometry, GUID, and attachment state.
    pub fn get_virtual_disk_information(&self, handle: u32) -> Result<VirtualDiskInfo, StorageError> {
        let open = self
            .handles
            .get(&handle)
            .ok_or_else(|| StorageError::NotFound(format!("handle {handle}")))?;
        let disk = self
            .disks
            .get(&open.disk_path)
            .ok_or_else(|| StorageError::NotFound(open.disk_path.clone()))?;
        let _ = (open.access_mask, open.attach_flags);
        Ok(VirtualDiskInfo {
            path: disk.path.clone(),
            format: disk.format,
            virtual_size: disk.virtual_size,
            physical_size: disk.raw_bytes.len() as u64,
            block_size: disk.block_size,
            sector_size: disk.sector_size,
            identifier: disk.identifier,
            attached: open.attached,
            physical_path: open.physical_path.clone(),
            geometry: disk.geometry,
        })
    }

    /// `GetVirtualDiskPhysicalPath`: returns `\\.\PhysicalDriveN` for an attached disk.
    pub fn get_virtual_disk_physical_path(&self, handle: u32) -> Result<String, StorageError> {
        let open = self
            .handles
            .get(&handle)
            .ok_or_else(|| StorageError::NotFound(format!("handle {handle}")))?;
        open.physical_path
            .clone()
            .ok_or_else(|| StorageError::InvalidState("virtual disk is not attached".to_string()))
    }

    pub fn close_virtual_disk(&mut self, handle: u32) -> Result<(), StorageError> {
        self.handles
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| StorageError::NotFound(format!("handle {handle}")))
    }

    pub fn disk_raw_bytes(&self, handle: u32) -> Result<&[u8], StorageError> {
        let open = self
            .handles
            .get(&handle)
            .ok_or_else(|| StorageError::NotFound(format!("handle {handle}")))?;
        let disk = self
            .disks
            .get(&open.disk_path)
            .ok_or_else(|| StorageError::NotFound(open.disk_path.clone()))?;
        Ok(&disk.raw_bytes)
    }
}

// ============================================================================
// zipfldr.dll + cabview.dll: PKZIP Store + MSCF CAB Engine
// ============================================================================

pub const PKZIP_LOCAL_SIG: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];
pub const PKZIP_CENTRAL_SIG: [u8; 4] = [0x50, 0x4B, 0x01, 0x02];
pub const PKZIP_EOCD_SIG: [u8; 4] = [0x50, 0x4B, 0x05, 0x06];
pub const CAB_MSCF_SIG: [u8; 4] = *b"MSCF";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZipEntry {
    pub name: String,
    pub data: Vec<u8>,
    pub crc32: u32,
    pub compression_method: u16,
    pub local_header_offset: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZipArchive {
    pub entries: Vec<ZipEntry>,
    pub comment: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CabFileEntry {
    pub name: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CabArchive {
    pub set_id: u16,
    pub cabinet_index: u16,
    pub files: Vec<CabFileEntry>,
}

/// `zipfldr.dll` and `cabview.dll` archive engine.
#[derive(Debug, Default)]
pub struct ZipFldrEngine {
    archives_created: u64,
    archives_read: u64,
}

impl ZipFldrEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stats(&self) -> (u64, u64) {
        (self.archives_created, self.archives_read)
    }

    /// Creates a standard PKZIP Store (method 0) archive with Local File Headers,
    /// Central Directory Headers, EOCD record, and IEEE CRC-32 checksums.
    pub fn create_zip_store(&mut self, files: &[(&str, &[u8])], comment: &str) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central_dir = Vec::new();

        for &(name, data) in files {
            let name_bytes = name.as_bytes();
            let checksum = crc32(data);
            let local_offset = out.len() as u32;
            let size = data.len() as u32;
            let name_len = name_bytes.len() as u16;

            // Local File Header (30 bytes + name + data)
            out.extend_from_slice(&PKZIP_LOCAL_SIG);
            out.extend_from_slice(&20u16.to_le_bytes()); // version needed: 2.0
            out.extend_from_slice(&0u16.to_le_bytes()); // flags
            out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = Store
            out.extend_from_slice(&0u16.to_le_bytes()); // mod time
            out.extend_from_slice(&0x5421u16.to_le_bytes()); // mod date
            out.extend_from_slice(&checksum.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes()); // compressed size
            out.extend_from_slice(&size.to_le_bytes()); // uncompressed size
            out.extend_from_slice(&name_len.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra field len
            out.extend_from_slice(name_bytes);
            out.extend_from_slice(data);

            // Central Directory File Header (46 bytes + name)
            central_dir.extend_from_slice(&PKZIP_CENTRAL_SIG);
            central_dir.extend_from_slice(&20u16.to_le_bytes()); // version made by
            central_dir.extend_from_slice(&20u16.to_le_bytes()); // version needed
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // flags
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // method 0 = Store
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // mod time
            central_dir.extend_from_slice(&0x5421u16.to_le_bytes()); // mod date
            central_dir.extend_from_slice(&checksum.to_le_bytes());
            central_dir.extend_from_slice(&size.to_le_bytes());
            central_dir.extend_from_slice(&size.to_le_bytes());
            central_dir.extend_from_slice(&name_len.to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // extra len
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // comment len
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // disk number start
            central_dir.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
            central_dir.extend_from_slice(&0u32.to_le_bytes()); // external attrs
            central_dir.extend_from_slice(&local_offset.to_le_bytes());
            central_dir.extend_from_slice(name_bytes);
        }

        let cd_offset = out.len() as u32;
        let cd_size = central_dir.len() as u32;
        let entry_count = files.len() as u16;
        let comment_bytes = comment.as_bytes();
        let comment_len = comment_bytes.len() as u16;

        out.extend_from_slice(&central_dir);

        // End of Central Directory Record (22 bytes + comment)
        out.extend_from_slice(&PKZIP_EOCD_SIG);
        out.extend_from_slice(&0u16.to_le_bytes()); // disk number
        out.extend_from_slice(&0u16.to_le_bytes()); // disk with central dir
        out.extend_from_slice(&entry_count.to_le_bytes());
        out.extend_from_slice(&entry_count.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&comment_len.to_le_bytes());
        out.extend_from_slice(comment_bytes);

        self.archives_created += 1;
        out
    }

    /// Parses a PKZIP Store archive, validates Central Directory and Local Headers, and verifies CRC-32.
    pub fn read_zip(&mut self, archive: &[u8]) -> Result<ZipArchive, StorageError> {
        if archive.len() < 22 {
            return Err(StorageError::InvalidFormat(
                "ZIP buffer shorter than EOCD record".to_string(),
            ));
        }

        // Scan backwards for EOCD signature (max comment 65535 bytes)
        let search_start = archive.len().saturating_sub(22 + 65535);
        let mut eocd_pos = None;
        for pos in (search_start..=archive.len() - 22).rev() {
            if archive[pos..pos + 4] == PKZIP_EOCD_SIG {
                let c_len = u16::from_le_bytes([archive[pos + 20], archive[pos + 21]]) as usize;
                if pos + 22 + c_len == archive.len() {
                    eocd_pos = Some(pos);
                    break;
                }
            }
        }
        let eocd = eocd_pos.ok_or_else(|| {
            StorageError::InvalidFormat("missing PKZIP EOCD signature".to_string())
        })?;

        let total_entries = u16::from_le_bytes([archive[eocd + 10], archive[eocd + 11]]) as usize;
        let cd_size = u32::from_le_bytes([
            archive[eocd + 12],
            archive[eocd + 13],
            archive[eocd + 14],
            archive[eocd + 15],
        ]) as usize;
        let cd_offset = u32::from_le_bytes([
            archive[eocd + 16],
            archive[eocd + 17],
            archive[eocd + 18],
            archive[eocd + 19],
        ]) as usize;
        let comment_len = u16::from_le_bytes([archive[eocd + 20], archive[eocd + 21]]) as usize;
        let comment = String::from_utf8_lossy(&archive[eocd + 22..eocd + 22 + comment_len])
            .into_owned();

        if cd_offset + cd_size > eocd {
            return Err(StorageError::InvalidFormat(
                "central directory bounds exceed EOCD offset".to_string(),
            ));
        }

        let mut entries = Vec::with_capacity(total_entries);
        let mut pos = cd_offset;
        for _ in 0..total_entries {
            if pos + 46 > cd_offset + cd_size {
                return Err(StorageError::InvalidFormat(
                    "truncated central directory header".to_string(),
                ));
            }
            if archive[pos..pos + 4] != PKZIP_CENTRAL_SIG {
                return Err(StorageError::InvalidFormat(
                    "invalid central directory signature".to_string(),
                ));
            }
            let method = u16::from_le_bytes([archive[pos + 10], archive[pos + 11]]);
            if method != 0 {
                return Err(StorageError::Unsupported(format!(
                    "only PKZIP Store (method 0) is supported, got {method}"
                )));
            }
            let expected_crc = u32::from_le_bytes([
                archive[pos + 16],
                archive[pos + 17],
                archive[pos + 18],
                archive[pos + 19],
            ]);
            let comp_size = u32::from_le_bytes([
                archive[pos + 20],
                archive[pos + 21],
                archive[pos + 22],
                archive[pos + 23],
            ]) as usize;
            let uncomp_size = u32::from_le_bytes([
                archive[pos + 24],
                archive[pos + 25],
                archive[pos + 26],
                archive[pos + 27],
            ]) as usize;
            if comp_size != uncomp_size {
                return Err(StorageError::InvalidFormat(
                    "Store entry has mismatched compressed and uncompressed sizes".to_string(),
                ));
            }
            let name_len = u16::from_le_bytes([archive[pos + 28], archive[pos + 29]]) as usize;
            let extra_len = u16::from_le_bytes([archive[pos + 30], archive[pos + 31]]) as usize;
            let file_comment_len =
                u16::from_le_bytes([archive[pos + 32], archive[pos + 33]]) as usize;
            let local_offset = u32::from_le_bytes([
                archive[pos + 42],
                archive[pos + 43],
                archive[pos + 44],
                archive[pos + 45],
            ]);

            let name_start = pos + 46;
            let name_end = name_start + name_len;
            if name_end + extra_len + file_comment_len > cd_offset + cd_size {
                return Err(StorageError::InvalidFormat(
                    "central directory filename out of bounds".to_string(),
                ));
            }
            let name = String::from_utf8_lossy(&archive[name_start..name_end]).into_owned();
            pos = name_end + extra_len + file_comment_len;

            // Validate Local File Header and extract payload
            let lo = local_offset as usize;
            if lo + 30 > cd_offset {
                return Err(StorageError::InvalidFormat(
                    "local file header out of bounds".to_string(),
                ));
            }
            if archive[lo..lo + 4] != PKZIP_LOCAL_SIG {
                return Err(StorageError::InvalidFormat(
                    "invalid local file header signature".to_string(),
                ));
            }
            let l_name_len = u16::from_le_bytes([archive[lo + 26], archive[lo + 27]]) as usize;
            let l_extra_len = u16::from_le_bytes([archive[lo + 28], archive[lo + 29]]) as usize;
            let data_start = lo + 30 + l_name_len + l_extra_len;
            let data_end = data_start + comp_size;
            if data_end > cd_offset {
                return Err(StorageError::InvalidFormat(
                    "local file payload out of bounds".to_string(),
                ));
            }
            let payload = archive[data_start..data_end].to_vec();
            let actual_crc = crc32(&payload);
            if actual_crc != expected_crc {
                return Err(StorageError::ChecksumMismatch {
                    expected: expected_crc,
                    actual: actual_crc,
                });
            }

            entries.push(ZipEntry {
                name,
                data: payload,
                crc32: actual_crc,
                compression_method: method,
                local_header_offset: local_offset,
            });
        }

        self.archives_read += 1;
        Ok(ZipArchive { entries, comment })
    }

    /// Computes Microsoft CAB `CFDATA` checksum (32-bit XOR folding per MS-CAB spec).
    pub fn cab_checksum(data: &[u8], seed: u32) -> u32 {
        let mut csum = seed;
        let mut chunks = data.chunks_exact(4);
        for chunk in &mut chunks {
            let word = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            csum ^= word;
        }
        let rem = chunks.remainder();
        let mut tail = 0u32;
        for &b in rem {
            tail = (tail << 8) | u32::from(b);
        }
        csum ^ tail
    }

    /// Creates an uncompressed Microsoft Cabinet (`.cab`, `MSCF`) archive (`cabview.dll`).
    pub fn create_cab_store(&mut self, files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut payload = Vec::new();
        let mut cffiles = Vec::new();
        for &(name, data) in files {
            let uoff = payload.len() as u32;
            let cb_file = data.len() as u32;
            payload.extend_from_slice(data);

            // CFFILE: 16 bytes + NUL-terminated ASCII name
            cffiles.extend_from_slice(&cb_file.to_le_bytes());
            cffiles.extend_from_slice(&uoff.to_le_bytes());
            cffiles.extend_from_slice(&0u16.to_le_bytes()); // iFolder = 0
            cffiles.extend_from_slice(&0x5421u16.to_le_bytes()); // date
            cffiles.extend_from_slice(&0u16.to_le_bytes()); // time
            cffiles.extend_from_slice(&0x20u16.to_le_bytes()); // attribs (archive)
            cffiles.extend_from_slice(name.as_bytes());
            cffiles.push(0);
        }

        // CFHEADER (36) + CFFOLDER (8) + CFFILEs + CFDATA blocks (max 32768 bytes each)
        let coff_files: u32 = 36 + 8;
        let coff_cab_start: u32 = coff_files + cffiles.len() as u32;

        let mut cfdata_blocks = Vec::new();
        let mut block_count: u16 = 0;
        let chunks: Vec<&[u8]> = if payload.is_empty() {
            vec![&[]]
        } else {
            payload.chunks(32768).collect()
        };
        for chunk in chunks {
            let cb = chunk.len() as u16;
            let mut hdr_tail = [0u8; 4];
            hdr_tail[0..2].copy_from_slice(&cb.to_le_bytes());
            hdr_tail[2..4].copy_from_slice(&cb.to_le_bytes());
            let csum = Self::cab_checksum(&hdr_tail, Self::cab_checksum(chunk, 0));
            cfdata_blocks.extend_from_slice(&csum.to_le_bytes());
            cfdata_blocks.extend_from_slice(&cb.to_le_bytes()); // cbData
            cfdata_blocks.extend_from_slice(&cb.to_le_bytes()); // cbUncomp
            cfdata_blocks.extend_from_slice(chunk);
            block_count += 1;
        }

        let cb_cabinet: u32 = coff_cab_start + cfdata_blocks.len() as u32;
        let mut out = Vec::with_capacity(cb_cabinet as usize);

        // CFHEADER (36 bytes)
        out.extend_from_slice(&CAB_MSCF_SIG);
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved1
        out.extend_from_slice(&cb_cabinet.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved2
        out.extend_from_slice(&coff_files.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved3
        out.push(3); // versionMinor = 3
        out.push(1); // versionMajor = 1
        out.extend_from_slice(&1u16.to_le_bytes()); // cFolders = 1
        out.extend_from_slice(&(files.len() as u16).to_le_bytes()); // cFiles
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&1u16.to_le_bytes()); // setID
        out.extend_from_slice(&0u16.to_le_bytes()); // iCabinet

        // CFFOLDER (8 bytes)
        out.extend_from_slice(&coff_cab_start.to_le_bytes());
        out.extend_from_slice(&block_count.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // typeCompress = 0 (NONE)

        out.extend_from_slice(&cffiles);
        out.extend_from_slice(&cfdata_blocks);

        self.archives_created += 1;
        out
    }

    /// Parses an uncompressed Microsoft Cabinet (`.cab`, `MSCF`) archive (`cabview.dll`).
    pub fn read_cab(&mut self, data: &[u8]) -> Result<CabArchive, StorageError> {
        if data.len() < 44 || data[0..4] != CAB_MSCF_SIG {
            return Err(StorageError::InvalidFormat(
                "invalid MSCF cabinet header".to_string(),
            ));
        }
        let coff_files = u32::from_le_bytes([data[16], data[17], data[18], data[19]]) as usize;
        let c_folders = u16::from_le_bytes([data[26], data[27]]);
        let c_files = u16::from_le_bytes([data[28], data[29]]) as usize;
        let set_id = u16::from_le_bytes([data[32], data[33]]);
        let cabinet_index = u16::from_le_bytes([data[34], data[35]]);
        if c_folders < 1 {
            return Err(StorageError::InvalidFormat(
                "cabinet has zero folders".to_string(),
            ));
        }

        let coff_cab_start =
            u32::from_le_bytes([data[36], data[37], data[38], data[39]]) as usize;
        let c_cfdata = u16::from_le_bytes([data[40], data[41]]) as usize;
        let comp_type = u16::from_le_bytes([data[42], data[43]]);
        if comp_type != 0 {
            return Err(StorageError::Unsupported(format!(
                "only uncompressed CAB folders are supported, got {comp_type}"
            )));
        }

        // Reassemble folder data stream from CFDATA blocks
        let mut stream = Vec::new();
        let mut dpos = coff_cab_start;
        for _ in 0..c_cfdata {
            if dpos + 8 > data.len() {
                return Err(StorageError::InvalidFormat(
                    "truncated CFDATA header".to_string(),
                ));
            }
            let stored_csum =
                u32::from_le_bytes([data[dpos], data[dpos + 1], data[dpos + 2], data[dpos + 3]]);
            let cb_data = u16::from_le_bytes([data[dpos + 4], data[dpos + 5]]) as usize;
            let cb_uncomp = u16::from_le_bytes([data[dpos + 6], data[dpos + 7]]) as usize;
            if cb_data != cb_uncomp || dpos + 8 + cb_data > data.len() {
                return Err(StorageError::InvalidFormat(
                    "invalid CFDATA block bounds".to_string(),
                ));
            }
            let block = &data[dpos + 8..dpos + 8 + cb_data];
            if stored_csum != 0 {
                let calc =
                    Self::cab_checksum(&data[dpos + 4..dpos + 8], Self::cab_checksum(block, 0));
                if calc != stored_csum {
                    return Err(StorageError::ChecksumMismatch {
                        expected: calc,
                        actual: stored_csum,
                    });
                }
            }
            stream.extend_from_slice(block);
            dpos += 8 + cb_data;
        }

        // Parse CFFILE entries
        let mut files = Vec::with_capacity(c_files);
        let mut fpos = coff_files;
        for _ in 0..c_files {
            if fpos + 16 >= data.len() {
                return Err(StorageError::InvalidFormat(
                    "truncated CFFILE entry".to_string(),
                ));
            }
            let cb_file = u32::from_le_bytes([
                data[fpos],
                data[fpos + 1],
                data[fpos + 2],
                data[fpos + 3],
            ]) as usize;
            let uoff = u32::from_le_bytes([
                data[fpos + 4],
                data[fpos + 5],
                data[fpos + 6],
                data[fpos + 7],
            ]) as usize;
            let name_start = fpos + 16;
            let nul = data[name_start..]
                .iter()
                .position(|&b| b == 0)
                .ok_or_else(|| StorageError::InvalidFormat("unterminated CFFILE name".to_string()))?;
            let name = String::from_utf8_lossy(&data[name_start..name_start + nul]).into_owned();
            fpos = name_start + nul + 1;

            if uoff + cb_file > stream.len() {
                return Err(StorageError::InvalidFormat(
                    "CFFILE slice out of folder stream bounds".to_string(),
                ));
            }
            files.push(CabFileEntry {
                name,
                data: stream[uoff..uoff + cb_file].to_vec(),
            });
        }

        self.archives_read += 1;
        Ok(CabArchive {
            set_id,
            cabinet_index,
            files,
        })
    }
}

// ============================================================================
// fmifs.dll, ifsutil.dll, untfs.dll, ufat.dll, vdsutil.dll
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileSystemKind {
    Ntfs,
    Fat32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtfsBootSectorInfo {
    pub bytes_per_sector: u16,
    pub sectors_per_cluster: u8,
    pub total_sectors: u64,
    pub mft_lcn: u64,
    pub mft_mirror_lcn: u64,
    pub mft_record_size: u32,
    pub serial_number: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtfsFormatResult {
    pub volume: String,
    pub label: String,
    pub boot_sector: [u8; 512],
    pub mft_record0: [u8; 1024],
    pub info: NtfsBootSectorInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fat32BpbInfo {
    pub oem_name: String,
    pub bytes_per_sector: u16,
    pub sectors_per_cluster: u8,
    pub reserved_sectors: u16,
    pub num_fats: u8,
    pub total_sectors: u32,
    pub fat_size_sectors: u32,
    pub root_cluster: u32,
    pub volume_serial: u32,
    pub volume_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fat32FormatResult {
    pub volume: String,
    pub boot_sector: [u8; 512],
    pub info: Fat32BpbInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChkdskReport {
    pub fs_kind: FileSystemKind,
    pub clean: bool,
    pub errors_found: u32,
    pub messages: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VdsPartitionInfo {
    pub disk_index: u32,
    pub partition_number: u32,
    pub offset_bytes: u64,
    pub length_bytes: u64,
    pub fs_kind: Option<FileSystemKind>,
    pub label: String,
    pub compression_enabled: bool,
}

/// Unified host for `fmifs.dll`, `ifsutil.dll`, `untfs.dll`, `ufat.dll`, and `vdsutil.dll`.
#[derive(Debug, Default)]
pub struct FsFormatCheckDlls {
    ntfs_volumes: BTreeMap<String, NtfsFormatResult>,
    fat32_volumes: BTreeMap<String, Fat32FormatResult>,
    compression_enabled: BTreeMap<String, bool>,
    vds_partitions: Vec<VdsPartitionInfo>,
}

impl FsFormatCheckDlls {
    pub fn new() -> Self {
        Self::default()
    }

    // --- ifsutil.dll helpers ---

    /// Validates a DOS drive root string such as `C:` or `D:\`.
    pub fn is_valid_dos_volume_name(volume: &str) -> bool {
        let bytes = volume.as_bytes();
        if bytes.len() < 2 || bytes.len() > 3 {
            return false;
        }
        bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes.len() == 2 || bytes[2] == b'\\')
    }

    /// Computes default cluster size (in bytes) for NTFS or FAT32 (`ifsutil.dll`).
    pub fn default_cluster_size(fs: FileSystemKind, total_bytes: u64) -> u32 {
        match fs {
            FileSystemKind::Ntfs => {
                if total_bytes <= 16 * 1024 * 1024 * 1024 * 1024 {
                    4096
                } else {
                    8192
                }
            }
            FileSystemKind::Fat32 => {
                if total_bytes <= 8 * 1024 * 1024 * 1024 {
                    4096
                } else if total_bytes <= 16 * 1024 * 1024 * 1024 {
                    8192
                } else {
                    16384
                }
            }
        }
    }

    // --- untfs.dll ---

    /// Formats a volume with an NTFS Volume Boot Record and initial `$MFT` record 0 (`untfs.dll`).
    pub fn format_ntfs(
        &mut self,
        volume: &str,
        label: &str,
        total_bytes: u64,
        cluster_size: u32,
        serial: u64,
    ) -> Result<NtfsFormatResult, StorageError> {
        if total_bytes < 1024 * 1024 {
            return Err(StorageError::InvalidParameter(
                "NTFS volume must be at least 1 MiB".to_string(),
            ));
        }
        if cluster_size < 512 || !cluster_size.is_power_of_two() || cluster_size > 65536 {
            return Err(StorageError::InvalidParameter(
                "invalid NTFS cluster size".to_string(),
            ));
        }

        let bytes_per_sector: u16 = 512;
        let sectors_per_cluster = (cluster_size / 512) as u8;
        let total_sectors = total_bytes / 512;
        let total_clusters = total_sectors / u64::from(sectors_per_cluster);
        let mft_lcn = 4u64.min(total_clusters.saturating_sub(1));
        let mft_mirror_lcn = (total_clusters / 2).max(mft_lcn + 1);

        let mut boot = [0u8; 512];
        boot[0..3].copy_from_slice(&[0xEB, 0x52, 0x90]);
        boot[3..11].copy_from_slice(b"NTFS    ");
        boot[11..13].copy_from_slice(&bytes_per_sector.to_le_bytes());
        boot[13] = sectors_per_cluster;
        boot[21] = 0xF8; // fixed disk media descriptor
        boot[24..26].copy_from_slice(&63u16.to_le_bytes());
        boot[26..28].copy_from_slice(&255u16.to_le_bytes());
        boot[40..48].copy_from_slice(&total_sectors.to_le_bytes());
        boot[48..56].copy_from_slice(&mft_lcn.to_le_bytes());
        boot[56..64].copy_from_slice(&mft_mirror_lcn.to_le_bytes());
        boot[64] = 0xF6; // -10 => 2^10 = 1024 bytes per MFT record
        boot[68] = 1; // 1 cluster per index buffer
        boot[72..80].copy_from_slice(&serial.to_le_bytes());
        boot[510] = 0x55;
        boot[511] = 0xAA;

        // Build MFT Record 0 ($MFT) with "FILE" signature, USA fixup, and end-of-attributes marker
        let mut mft = [0u8; 1024];
        mft[0..4].copy_from_slice(b"FILE");
        mft[4..6].copy_from_slice(&48u16.to_le_bytes()); // USA offset
        mft[6..8].copy_from_slice(&3u16.to_le_bytes()); // USA count (1 seq + 2 sectors)
        mft[16..18].copy_from_slice(&1u16.to_le_bytes()); // sequence number
        mft[18..20].copy_from_slice(&1u16.to_le_bytes()); // hard link count
        mft[20..22].copy_from_slice(&56u16.to_le_bytes()); // first attribute offset
        mft[22..24].copy_from_slice(&1u16.to_le_bytes()); // flags: IN_USE
        mft[24..28].copy_from_slice(&64u32.to_le_bytes()); // bytes used
        mft[28..32].copy_from_slice(&1024u32.to_le_bytes()); // bytes allocated
        mft[48..50].copy_from_slice(&1u16.to_le_bytes()); // update sequence number = 1
        mft[56..60].copy_from_slice(&0xFFFF_FFFFu32.to_le_bytes()); // end-of-attributes marker
        mft[510..512].copy_from_slice(&1u16.to_le_bytes()); // sector 0 fixup
        mft[1022..1024].copy_from_slice(&1u16.to_le_bytes()); // sector 1 fixup

        let info = Self::parse_ntfs_boot_sector(&boot)?;
        let result = NtfsFormatResult {
            volume: volume.to_string(),
            label: label.to_string(),
            boot_sector: boot,
            mft_record0: mft,
            info,
        };
        self.ntfs_volumes
            .insert(volume.to_ascii_uppercase(), result.clone());
        Ok(result)
    }

    pub fn parse_ntfs_boot_sector(sector: &[u8]) -> Result<NtfsBootSectorInfo, StorageError> {
        if sector.len() < 512 {
            return Err(StorageError::InvalidFormat(
                "NTFS boot sector must be 512 bytes".to_string(),
            ));
        }
        if &sector[3..11] != b"NTFS    " {
            return Err(StorageError::InvalidFormat(
                "missing NTFS OEM identifier".to_string(),
            ));
        }
        if sector[510] != 0x55 || sector[511] != 0xAA {
            return Err(StorageError::InvalidFormat(
                "missing 0x55AA boot signature".to_string(),
            ));
        }
        let bytes_per_sector = u16::from_le_bytes([sector[11], sector[12]]);
        let sectors_per_cluster = sector[13];
        let total_sectors = u64::from_le_bytes([
            sector[40], sector[41], sector[42], sector[43], sector[44], sector[45], sector[46],
            sector[47],
        ]);
        let mft_lcn = u64::from_le_bytes([
            sector[48], sector[49], sector[50], sector[51], sector[52], sector[53], sector[54],
            sector[55],
        ]);
        let mft_mirror_lcn = u64::from_le_bytes([
            sector[56], sector[57], sector[58], sector[59], sector[60], sector[61], sector[62],
            sector[63],
        ]);
        let raw_mft_rec = sector[64] as i8;
        let mft_record_size = if raw_mft_rec < 0 {
            1u32 << (raw_mft_rec.unsigned_abs() as u32)
        } else {
            u32::from(raw_mft_rec as u8) * u32::from(sectors_per_cluster) * u32::from(bytes_per_sector)
        };
        let serial_number = u64::from_le_bytes([
            sector[72], sector[73], sector[74], sector[75], sector[76], sector[77], sector[78],
            sector[79],
        ]);
        Ok(NtfsBootSectorInfo {
            bytes_per_sector,
            sectors_per_cluster,
            total_sectors,
            mft_lcn,
            mft_mirror_lcn,
            mft_record_size,
            serial_number,
        })
    }

    pub fn chkdsk_ntfs(&self, boot_sector: &[u8], mft_record0: &[u8]) -> ChkdskReport {
        let mut errors = 0u32;
        let mut messages = Vec::new();
        if let Err(e) = Self::parse_ntfs_boot_sector(boot_sector) {
            errors += 1;
            messages.push(format!("boot sector error: {e:?}"));
        }
        if mft_record0.len() < 1024 || &mft_record0[0..4] != b"FILE" {
            errors += 1;
            messages.push("MFT record 0 missing FILE signature".to_string());
        } else {
            let usn = u16::from_le_bytes([mft_record0[48], mft_record0[49]]);
            let s0 = u16::from_le_bytes([mft_record0[510], mft_record0[511]]);
            let s1 = u16::from_le_bytes([mft_record0[1022], mft_record0[1023]]);
            if usn != s0 || usn != s1 {
                errors += 1;
                messages.push("MFT record 0 USA fixup mismatch".to_string());
            }
        }
        if errors == 0 {
            messages.push("NTFS volume verified clean".to_string());
        }
        ChkdskReport {
            fs_kind: FileSystemKind::Ntfs,
            clean: errors == 0,
            errors_found: errors,
            messages,
        }
    }

    // --- ufat.dll ---

    /// Formats a volume with a FAT32 BIOS Parameter Block (BPB) boot sector (`ufat.dll`).
    pub fn format_fat32(
        &mut self,
        volume: &str,
        label: &str,
        total_bytes: u64,
        cluster_size: u32,
        serial: u32,
    ) -> Result<Fat32FormatResult, StorageError> {
        if total_bytes < 33 * 1024 * 1024 {
            return Err(StorageError::InvalidParameter(
                "FAT32 volume must be at least 33 MiB".to_string(),
            ));
        }
        if cluster_size < 512 || !cluster_size.is_power_of_two() || cluster_size > 32768 {
            return Err(StorageError::InvalidParameter(
                "invalid FAT32 cluster size".to_string(),
            ));
        }
        let total_sectors: u32 = (total_bytes / 512)
            .try_into()
            .map_err(|_| StorageError::InvalidParameter("volume exceeds FAT32 sector limit".to_string()))?;
        let sectors_per_cluster = (cluster_size / 512) as u8;
        let reserved_sectors: u16 = 32;
        let num_fats: u8 = 2;
        let approx_clusters =
            (total_sectors.saturating_sub(u32::from(reserved_sectors))) / u32::from(sectors_per_cluster);
        let fat_size_sectors = ((approx_clusters as u64 * 4).div_ceil(512)) as u32;

        let mut boot = [0u8; 512];
        boot[0..3].copy_from_slice(&[0xEB, 0x58, 0x90]);
        boot[3..11].copy_from_slice(b"MSDOS5.0");
        boot[11..13].copy_from_slice(&512u16.to_le_bytes());
        boot[13] = sectors_per_cluster;
        boot[14..16].copy_from_slice(&reserved_sectors.to_le_bytes());
        boot[16] = num_fats;
        boot[21] = 0xF8;
        boot[24..26].copy_from_slice(&63u16.to_le_bytes());
        boot[26..28].copy_from_slice(&255u16.to_le_bytes());
        boot[32..36].copy_from_slice(&total_sectors.to_le_bytes());
        boot[36..40].copy_from_slice(&fat_size_sectors.to_le_bytes());
        boot[44..48].copy_from_slice(&2u32.to_le_bytes()); // root cluster = 2
        boot[48..50].copy_from_slice(&1u16.to_le_bytes()); // FSInfo sector = 1
        boot[50..52].copy_from_slice(&6u16.to_le_bytes()); // backup boot sector = 6
        boot[64] = 0x80; // drive number
        boot[66] = 0x29; // extended boot signature
        boot[67..71].copy_from_slice(&serial.to_le_bytes());

        let mut padded_label = [b' '; 11];
        for (dst, ch) in padded_label
            .iter_mut()
            .zip(label.to_ascii_uppercase().bytes())
        {
            *dst = ch;
        }
        boot[71..82].copy_from_slice(&padded_label);
        boot[82..90].copy_from_slice(b"FAT32   ");
        boot[510] = 0x55;
        boot[511] = 0xAA;

        let info = Self::parse_fat32_bpb(&boot)?;
        let result = Fat32FormatResult {
            volume: volume.to_string(),
            boot_sector: boot,
            info,
        };
        self.fat32_volumes
            .insert(volume.to_ascii_uppercase(), result.clone());
        Ok(result)
    }

    pub fn parse_fat32_bpb(sector: &[u8]) -> Result<Fat32BpbInfo, StorageError> {
        if sector.len() < 512 {
            return Err(StorageError::InvalidFormat(
                "FAT32 boot sector must be 512 bytes".to_string(),
            ));
        }
        if &sector[82..90] != b"FAT32   " {
            return Err(StorageError::InvalidFormat(
                "missing FAT32 filesystem type tag".to_string(),
            ));
        }
        if sector[510] != 0x55 || sector[511] != 0xAA {
            return Err(StorageError::InvalidFormat(
                "missing 0x55AA boot signature".to_string(),
            ));
        }
        Ok(Fat32BpbInfo {
            oem_name: String::from_utf8_lossy(&sector[3..11]).trim().to_string(),
            bytes_per_sector: u16::from_le_bytes([sector[11], sector[12]]),
            sectors_per_cluster: sector[13],
            reserved_sectors: u16::from_le_bytes([sector[14], sector[15]]),
            num_fats: sector[16],
            total_sectors: u32::from_le_bytes([sector[32], sector[33], sector[34], sector[35]]),
            fat_size_sectors: u32::from_le_bytes([sector[36], sector[37], sector[38], sector[39]]),
            root_cluster: u32::from_le_bytes([sector[44], sector[45], sector[46], sector[47]]),
            volume_serial: u32::from_le_bytes([sector[67], sector[68], sector[69], sector[70]]),
            volume_label: String::from_utf8_lossy(&sector[71..82]).trim().to_string(),
        })
    }

    pub fn chkdsk_fat32(&self, boot_sector: &[u8]) -> ChkdskReport {
        match Self::parse_fat32_bpb(boot_sector) {
            Ok(info) if info.num_fats >= 1 && info.root_cluster >= 2 && info.fat_size_sectors > 0 => {
                ChkdskReport {
                    fs_kind: FileSystemKind::Fat32,
                    clean: true,
                    errors_found: 0,
                    messages: vec!["FAT32 BPB verified clean".to_string()],
                }
            }
            Ok(_) => ChkdskReport {
                fs_kind: FileSystemKind::Fat32,
                clean: false,
                errors_found: 1,
                messages: vec!["FAT32 BPB geometry fields invalid".to_string()],
            },
            Err(e) => ChkdskReport {
                fs_kind: FileSystemKind::Fat32,
                clean: false,
                errors_found: 1,
                messages: vec![format!("FAT32 BPB parse error: {e:?}")],
            },
        }
    }

    // --- fmifs.dll ---

    /// `FormatEx`: dispatches volume formatting to `untfs.dll` or `ufat.dll`.
    pub fn format_ex(
        &mut self,
        volume: &str,
        fs_name: &str,
        label: &str,
        total_bytes: u64,
        cluster_size: Option<u32>,
    ) -> Result<FileSystemKind, StorageError> {
        if !Self::is_valid_dos_volume_name(volume) {
            return Err(StorageError::InvalidParameter(format!(
                "invalid volume name: {volume}"
            )));
        }
        if fs_name.eq_ignore_ascii_case("NTFS") {
            let cs = cluster_size.unwrap_or_else(|| Self::default_cluster_size(FileSystemKind::Ntfs, total_bytes));
            self.format_ntfs(volume, label, total_bytes, cs, 0xA1B2_C3D4_E5F6_0718)?;
            Ok(FileSystemKind::Ntfs)
        } else if fs_name.eq_ignore_ascii_case("FAT32") {
            let cs = cluster_size.unwrap_or_else(|| Self::default_cluster_size(FileSystemKind::Fat32, total_bytes));
            self.format_fat32(volume, label, total_bytes, cs, 0x1234_5678)?;
            Ok(FileSystemKind::Fat32)
        } else {
            Err(StorageError::Unsupported(format!(
                "unsupported filesystem: {fs_name}"
            )))
        }
    }

    /// `EnableVolumeCompression` (`fmifs.dll`).
    pub fn enable_volume_compression(&mut self, volume: &str, enable: bool) -> Result<(), StorageError> {
        let key = volume.to_ascii_uppercase();
        if !self.ntfs_volumes.contains_key(&key) {
            return Err(StorageError::Unsupported(
                "volume compression requires an NTFS volume".to_string(),
            ));
        }
        self.compression_enabled.insert(key, enable);
        Ok(())
    }

    pub fn is_volume_compressed(&self, volume: &str) -> bool {
        self.compression_enabled
            .get(&volume.to_ascii_uppercase())
            .copied()
            .unwrap_or(false)
    }

    pub fn get_ntfs_volume(&self, volume: &str) -> Option<&NtfsFormatResult> {
        self.ntfs_volumes.get(&volume.to_ascii_uppercase())
    }

    pub fn get_fat32_volume(&self, volume: &str) -> Option<&Fat32FormatResult> {
        self.fat32_volumes.get(&volume.to_ascii_uppercase())
    }

    // --- vdsutil.dll ---

    pub fn vds_register_partition(
        &mut self,
        disk_index: u32,
        offset_bytes: u64,
        length_bytes: u64,
        fs_kind: Option<FileSystemKind>,
        label: &str,
    ) -> VdsPartitionInfo {
        let partition_number = self
            .vds_partitions
            .iter()
            .filter(|p| p.disk_index == disk_index)
            .count() as u32
            + 1;
        let info = VdsPartitionInfo {
            disk_index,
            partition_number,
            offset_bytes,
            length_bytes,
            fs_kind,
            label: label.to_string(),
            compression_enabled: false,
        };
        self.vds_partitions.push(info.clone());
        info
    }

    pub fn vds_list_partitions(&self, disk_index: u32) -> Vec<&VdsPartitionInfo> {
        self.vds_partitions
            .iter()
            .filter(|p| p.disk_index == disk_index)
            .collect()
    }
}
