//! Partition table parsers and boot-media probes.
//!
//! Includes:
//! - MBR parser (4 primary partitions plus extended EBR chain)
//! - GPT parser (protective MBR check, header, CRC32 validation, partition entries)
//! - ISO-9660 primary volume descriptor and El Torito boot catalog probe
//! - Bootable OS and filesystem signature detector (`bootDiskProbe.ts` parity)

use std::collections::BTreeSet;

use super::{BlockDevice, DEFAULT_SECTOR_SIZE, IoError, IoResult};

/// Standard ISO-9660 logical sector size (2048 bytes).
pub const ISO9660_SECTOR_SIZE: usize = 2048;

const MBR_SIG_0: u8 = 0x55;
const MBR_SIG_1: u8 = 0xAA;
const GPT_SIGNATURE: [u8; 8] = *b"EFI PART";
const MAX_EBR_CHAIN: usize = 64;
const MAX_ISO_VOLUME_DESCRIPTORS: usize = 32;
const VBR_SCAN_SECTORS: usize = 16;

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

/// Computes standard IEEE 802.3 CRC32 (used by GPT headers and partition arrays).
pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// Formats a 16-byte GPT/EFI mixed-endian GUID into canonical hyphenated uppercase hex.
pub fn format_guid(g: &[u8; 16]) -> String {
    let d1 = u32::from_le_bytes([g[0], g[1], g[2], g[3]]);
    let d2 = u16::from_le_bytes([g[4], g[5]]);
    let d3 = u16::from_le_bytes([g[6], g[7]]);
    format!(
        "{d1:08X}-{d2:04X}-{d3:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
        g[8], g[9], g[10], g[11], g[12], g[13], g[14], g[15]
    )
}

fn has_mbr_signature(sector: &[u8]) -> bool {
    sector.len() >= 512 && sector[510] == MBR_SIG_0 && sector[511] == MBR_SIG_1
}

fn is_extended_partition_type(part_type: u8) -> bool {
    matches!(part_type, 0x05 | 0x0F | 0x85)
}

// ---------------------------------------------------------------------------
// MBR + Extended Boot Record (EBR) chain
// ---------------------------------------------------------------------------

/// A single MBR primary or logical (EBR) partition entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MbrPartitionEntry {
    /// 0..4 for primary partitions, 4+ for logical partitions.
    pub index: usize,
    /// Raw status byte (`0x80` = bootable / active).
    pub status: u8,
    /// `true` when `status == 0x80`.
    pub bootable: bool,
    /// Partition type byte (e.g. `0x07` NTFS, `0x0B`/`0x0C` FAT32, `0x83` Linux, `0xEE` GPT).
    pub partition_type: u8,
    /// Absolute starting LBA on disk (512-byte sectors).
    pub start_lba: u64,
    /// Length of the partition in 512-byte sectors.
    pub sector_count: u64,
    /// `true` if discovered via an extended EBR chain.
    pub is_logical: bool,
}

impl MbrPartitionEntry {
    /// Returns `true` if this slot is unused.
    pub fn is_empty(&self) -> bool {
        self.partition_type == 0 || self.sector_count == 0
    }

    /// Returns `true` if this entry is an extended partition container.
    pub fn is_extended(&self) -> bool {
        is_extended_partition_type(self.partition_type)
    }
}

/// Parsed Master Boot Record and any logical partitions in its EBR chain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MbrTable {
    /// 4-byte disk signature at offset 440.
    pub disk_signature: u32,
    /// All four primary partition slots.
    pub primary: [MbrPartitionEntry; 4],
    /// Logical partitions discovered by walking extended EBR chains.
    pub logical: Vec<MbrPartitionEntry>,
    /// `true` if any primary entry has protective GPT type `0xEE`.
    pub is_protective_gpt: bool,
}

impl MbrTable {
    /// Returns all non-empty primary and logical partitions (excluding empty slots).
    pub fn all_partitions(&self) -> Vec<&MbrPartitionEntry> {
        self.primary
            .iter()
            .filter(|e| !e.is_empty())
            .chain(self.logical.iter())
            .collect()
    }

    /// Returns all non-empty data partitions (excluding extended container entries).
    pub fn data_partitions(&self) -> Vec<&MbrPartitionEntry> {
        self.primary
            .iter()
            .filter(|e| !e.is_empty() && !e.is_extended())
            .chain(self.logical.iter())
            .collect()
    }
}

fn parse_raw_mbr_slot(sector: &[u8], slot: usize) -> MbrPartitionEntry {
    let off = 446 + slot * 16;
    let status = sector[off];
    let partition_type = sector[off + 4];
    let start_lba = read_u32_le(sector, off + 8) as u64;
    let sector_count = read_u32_le(sector, off + 12) as u64;
    MbrPartitionEntry {
        index: slot,
        status,
        bootable: status == 0x80,
        partition_type,
        start_lba,
        sector_count,
        is_logical: false,
    }
}

/// Parses the 4 primary partition entries from a 512-byte MBR sector.
pub fn parse_mbr_sector(sector: &[u8]) -> IoResult<MbrTable> {
    if !has_mbr_signature(sector) {
        return Err(IoError::InvalidFormat(
            "missing MBR 0x55AA boot signature".to_string(),
        ));
    }
    let disk_signature = read_u32_le(sector, 440);
    let primary = [
        parse_raw_mbr_slot(sector, 0),
        parse_raw_mbr_slot(sector, 1),
        parse_raw_mbr_slot(sector, 2),
        parse_raw_mbr_slot(sector, 3),
    ];
    let is_protective_gpt = primary.iter().any(|p| p.partition_type == 0xEE);

    Ok(MbrTable {
        disk_signature,
        primary,
        logical: Vec::new(),
        is_protective_gpt,
    })
}

/// Reads sector 0 as an MBR and walks any extended EBR chains to collect logical partitions.
pub fn read_mbr<B: BlockDevice>(dev: &mut B) -> IoResult<MbrTable> {
    let mut sector0 = [0u8; DEFAULT_SECTOR_SIZE];
    dev.read_at(0, &mut sector0)?;
    let mut table = parse_mbr_sector(&sector0)?;

    let mut next_logical_index = 4usize;
    let mut visited_ebrs = BTreeSet::new();

    for prim in &table.primary {
        if !prim.is_extended() || prim.start_lba == 0 {
            continue;
        }
        let ext_base_lba = prim.start_lba;
        let mut cur_ebr_lba = ext_base_lba;

        for _ in 0..MAX_EBR_CHAIN {
            if !visited_ebrs.insert(cur_ebr_lba) {
                break;
            }
            let ebr_byte_off = match cur_ebr_lba.checked_mul(DEFAULT_SECTOR_SIZE as u64) {
                Some(off) if off + DEFAULT_SECTOR_SIZE as u64 <= dev.byte_len() => off,
                _ => break,
            };
            let mut ebr = [0u8; DEFAULT_SECTOR_SIZE];
            if dev.read_at(ebr_byte_off, &mut ebr).is_err() || !has_mbr_signature(&ebr) {
                break;
            }

            // Entry 0: logical partition relative to this EBR.
            let mut logical_entry = parse_raw_mbr_slot(&ebr, 0);
            if !logical_entry.is_empty() && !logical_entry.is_extended() {
                logical_entry.index = next_logical_index;
                logical_entry.start_lba = cur_ebr_lba.saturating_add(logical_entry.start_lba);
                logical_entry.is_logical = true;
                table.logical.push(logical_entry);
                next_logical_index += 1;
            }

            // Entry 1: link to next EBR, relative to the extended partition base.
            let link = parse_raw_mbr_slot(&ebr, 1);
            if link.partition_type == 0 || link.start_lba == 0 {
                break;
            }
            cur_ebr_lba = ext_base_lba.saturating_add(link.start_lba);
        }
    }

    Ok(table)
}

// ---------------------------------------------------------------------------
// GPT (GUID Partition Table)
// ---------------------------------------------------------------------------

/// Parsed GPT header (typically stored at LBA 1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GptHeader {
    pub revision: u32,
    pub header_size: u32,
    pub header_crc32: u32,
    pub current_lba: u64,
    pub backup_lba: u64,
    pub first_usable_lba: u64,
    pub last_usable_lba: u64,
    pub disk_guid: [u8; 16],
    pub partition_entry_lba: u64,
    pub num_partition_entries: u32,
    pub partition_entry_size: u32,
    pub partition_array_crc32: u32,
}

/// Parsed non-empty GPT partition entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GptPartitionEntry {
    pub index: usize,
    pub type_guid: [u8; 16],
    pub unique_guid: [u8; 16],
    pub first_lba: u64,
    pub last_lba: u64,
    pub attributes: u64,
    pub name: String,
}

impl GptPartitionEntry {
    /// Number of logical sectors covered by this partition (inclusive).
    pub fn sector_count(&self) -> u64 {
        if self.last_lba >= self.first_lba {
            self.last_lba - self.first_lba + 1
        } else {
            0
        }
    }

    /// Returns `true` if `type_guid` is all zeros.
    pub fn is_unused(&self) -> bool {
        self.type_guid == [0u8; 16]
    }
}

/// Parsed GUID Partition Table with CRC validation flags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GptTable {
    /// `true` if LBA 0 contains a protective MBR (`0xEE` entry).
    pub protective_mbr: bool,
    pub header: GptHeader,
    /// Active (non-zero type GUID) partition entries.
    pub entries: Vec<GptPartitionEntry>,
    pub header_crc_valid: bool,
    pub entries_crc_valid: bool,
}

fn decode_utf16le_nul(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        let u = u16::from_le_bytes([chunk[0], chunk[1]]);
        if u == 0 {
            break;
        }
        units.push(u);
    }
    String::from_utf16_lossy(&units)
}

/// Reads and parses a GPT (protective MBR + header at LBA 1 + partition entry array).
pub fn read_gpt<B: BlockDevice>(dev: &mut B) -> IoResult<GptTable> {
    let ss = dev.sector_size().max(DEFAULT_SECTOR_SIZE) as u64;

    let mut mbr_buf = vec![0u8; ss as usize];
    dev.read_at(0, &mut mbr_buf)?;
    let protective_mbr = parse_mbr_sector(&mbr_buf)
        .map(|m| m.is_protective_gpt)
        .unwrap_or(false);

    let mut hdr_buf = vec![0u8; ss as usize];
    dev.read_at(ss, &mut hdr_buf)?;
    if hdr_buf.len() < 92 || hdr_buf[0..8] != GPT_SIGNATURE {
        return Err(IoError::InvalidFormat(
            "missing GPT \"EFI PART\" signature at LBA 1".to_string(),
        ));
    }

    let revision = read_u32_le(&hdr_buf, 8);
    let header_size = read_u32_le(&hdr_buf, 12);
    if header_size < 92 || (header_size as usize) > hdr_buf.len() {
        return Err(IoError::InvalidFormat(format!(
            "invalid GPT header_size {header_size}"
        )));
    }
    let header_crc32 = read_u32_le(&hdr_buf, 16);
    let current_lba = read_u64_le(&hdr_buf, 24);
    let backup_lba = read_u64_le(&hdr_buf, 32);
    let first_usable_lba = read_u64_le(&hdr_buf, 40);
    let last_usable_lba = read_u64_le(&hdr_buf, 48);
    let mut disk_guid = [0u8; 16];
    disk_guid.copy_from_slice(&hdr_buf[56..72]);
    let partition_entry_lba = read_u64_le(&hdr_buf, 72);
    let num_partition_entries = read_u32_le(&hdr_buf, 80);
    let partition_entry_size = read_u32_le(&hdr_buf, 84);
    let partition_array_crc32 = read_u32_le(&hdr_buf, 88);

    // Compute header CRC32 with bytes 16..20 zeroed.
    let mut crc_copy = hdr_buf[..header_size as usize].to_vec();
    crc_copy[16..20].fill(0);
    let header_crc_valid = crc32_ieee(&crc_copy) == header_crc32;

    if partition_entry_size < 128 {
        return Err(IoError::InvalidFormat(format!(
            "invalid GPT partition_entry_size {partition_entry_size}"
        )));
    }
    let array_byte_len = (num_partition_entries as u64)
        .checked_mul(partition_entry_size as u64)
        .ok_or_else(|| IoError::InvalidFormat("GPT partition array size overflow".to_string()))?;
    // Cap array read at 4 MiB to prevent pathological headers from exhausting memory.
    if array_byte_len > 4 * 1024 * 1024 {
        return Err(IoError::InvalidFormat(format!(
            "GPT partition array too large: {array_byte_len} bytes"
        )));
    }
    let array_offset = partition_entry_lba
        .checked_mul(ss)
        .ok_or_else(|| IoError::InvalidFormat("GPT partition array offset overflow".to_string()))?;

    let mut array_buf = vec![0u8; array_byte_len as usize];
    dev.read_at(array_offset, &mut array_buf)?;
    let entries_crc_valid = crc32_ieee(&array_buf) == partition_array_crc32;

    let mut entries = Vec::new();
    let stride = partition_entry_size as usize;
    for i in 0..(num_partition_entries as usize) {
        let base = i * stride;
        let rec = &array_buf[base..base + stride];
        let mut type_guid = [0u8; 16];
        type_guid.copy_from_slice(&rec[0..16]);
        if type_guid == [0u8; 16] {
            continue;
        }
        let mut unique_guid = [0u8; 16];
        unique_guid.copy_from_slice(&rec[16..32]);
        let first_lba = read_u64_le(rec, 32);
        let last_lba = read_u64_le(rec, 40);
        let attributes = read_u64_le(rec, 48);
        let name = decode_utf16le_nul(&rec[56..128]);
        entries.push(GptPartitionEntry {
            index: i,
            type_guid,
            unique_guid,
            first_lba,
            last_lba,
            attributes,
            name,
        });
    }

    Ok(GptTable {
        protective_mbr,
        header: GptHeader {
            revision,
            header_size,
            header_crc32,
            current_lba,
            backup_lba,
            first_usable_lba,
            last_usable_lba,
            disk_guid,
            partition_entry_lba,
            num_partition_entries,
            partition_entry_size,
            partition_array_crc32,
        },
        entries,
        header_crc_valid,
        entries_crc_valid,
    })
}

// ---------------------------------------------------------------------------
// ISO-9660 Primary Volume Descriptor & El Torito Boot Catalog Probe
// ---------------------------------------------------------------------------

/// Parsed ISO-9660 Primary Volume Descriptor (type `0x01`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Iso9660Pvd {
    pub system_id: String,
    pub volume_id: String,
    /// Total volume size in logical blocks.
    pub volume_space_size: u32,
    /// Logical block size in bytes (typically 2048).
    pub logical_block_size: u16,
    /// LBA (in 2048-byte ISO sectors) of the root directory extent.
    pub root_dir_extent_lba: u32,
    /// Byte length of the root directory extent.
    pub root_dir_data_len: u32,
}

/// El Torito boot catalog validation and initial/default entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElToritoBootCatalog {
    /// ISO LBA (2048-byte sectors) where the boot catalog resides.
    pub catalog_lba: u32,
    /// Platform ID (`0x00` = 80x86, `0x01` = PowerPC, `0x02` = Mac, `0xEF` = UEFI).
    pub platform_id: u8,
    /// Manufacturer / developer ID string from the validation entry.
    pub id_string: String,
    /// `true` if the 16-bit checksum of the 32-byte validation entry sums to 0.
    pub validation_checksum_valid: bool,
    /// `true` when the initial entry boot indicator is `0x88`.
    pub bootable: bool,
    /// Emulation media type (`0` = no emulation, `1..=3` = floppy, `4` = hard disk).
    pub media_type: u8,
    /// Real-mode load segment (0 means default `0x07C0`).
    pub load_segment: u16,
    /// Partition system type byte.
    pub system_type: u8,
    /// Number of 512-byte virtual sectors loaded at boot.
    pub sector_count: u16,
    /// Starting 2048-byte ISO sector of the boot image.
    pub load_rba: u32,
}

/// Combined ISO-9660 and El Torito probe result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Iso9660Probe {
    pub pvd: Iso9660Pvd,
    pub el_torito: Option<ElToritoBootCatalog>,
}

fn trim_iso_ascii(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_string()
}

/// Probes an ISO-9660 image for its Primary Volume Descriptor and optional
/// El Torito boot catalog.
///
/// Returns `Ok(None)` if the device is too small or does not carry an ISO-9660
/// `"CD001"` volume descriptor set starting at sector 16 (byte offset 32768).
pub fn probe_iso9660<B: BlockDevice>(dev: &mut B) -> IoResult<Option<Iso9660Probe>> {
    let pvd_start = 16u64 * ISO9660_SECTOR_SIZE as u64;
    if dev.byte_len() < pvd_start + ISO9660_SECTOR_SIZE as u64 {
        return Ok(None);
    }

    let mut pvd: Option<Iso9660Pvd> = None;
    let mut boot_catalog_lba: Option<u32> = None;
    let mut sec = [0u8; ISO9660_SECTOR_SIZE];

    for idx in 0..MAX_ISO_VOLUME_DESCRIPTORS {
        let off = pvd_start + (idx as u64) * ISO9660_SECTOR_SIZE as u64;
        if off + ISO9660_SECTOR_SIZE as u64 > dev.byte_len() {
            break;
        }
        dev.read_at(off, &mut sec)?;
        if &sec[1..6] != b"CD001" || sec[6] != 1 {
            if idx == 0 {
                return Ok(None);
            }
            break;
        }

        let vd_type = sec[0];
        match vd_type {
            0x01 if pvd.is_none() => {
                let system_id = trim_iso_ascii(&sec[8..40]);
                let volume_id = trim_iso_ascii(&sec[40..72]);
                let volume_space_size = read_u32_le(&sec, 80);
                let logical_block_size = read_u16_le(&sec, 128);
                // Root directory record begins at offset 156.
                let root_dir_extent_lba = read_u32_le(&sec, 156 + 2);
                let root_dir_data_len = read_u32_le(&sec, 156 + 10);
                pvd = Some(Iso9660Pvd {
                    system_id,
                    volume_id,
                    volume_space_size,
                    logical_block_size,
                    root_dir_extent_lba,
                    root_dir_data_len,
                });
            }
            0x00 => {
                // Boot Record Volume Descriptor.
                let boot_sys = trim_iso_ascii(&sec[7..39]);
                if boot_sys.starts_with("EL TORITO SPECIFICATION") {
                    boot_catalog_lba = Some(read_u32_le(&sec, 71));
                }
            }
            0xFF => break, // Volume Descriptor Set Terminator
            _ => {}
        }
    }

    let Some(pvd) = pvd else {
        return Ok(None);
    };

    let el_torito = if let Some(catalog_lba) = boot_catalog_lba {
        let cat_off = (catalog_lba as u64) * ISO9660_SECTOR_SIZE as u64;
        if cat_off + ISO9660_SECTOR_SIZE as u64 <= dev.byte_len() {
            let mut cat = [0u8; ISO9660_SECTOR_SIZE];
            dev.read_at(cat_off, &mut cat)?;
            // Validation entry at 0..32: header ID 0x01 and key bytes 0x55, 0xAA at 30..32.
            if cat[0] == 0x01 && cat[30] == 0x55 && cat[31] == 0xAA {
                let mut sum = 0u16;
                for i in (0..32).step_by(2) {
                    sum = sum.wrapping_add(read_u16_le(&cat, i));
                }
                let validation_checksum_valid = sum == 0;
                let platform_id = cat[1];
                let id_string = trim_iso_ascii(&cat[4..28]);

                // Initial/Default Entry at 32..64.
                let bootable = cat[32] == 0x88;
                let media_type = cat[33] & 0x0F;
                let load_segment = read_u16_le(&cat, 34);
                let system_type = cat[36];
                let sector_count = read_u16_le(&cat, 38);
                let load_rba = read_u32_le(&cat, 40);

                Some(ElToritoBootCatalog {
                    catalog_lba,
                    platform_id,
                    id_string,
                    validation_checksum_valid,
                    bootable,
                    media_type,
                    load_segment,
                    system_type,
                    sector_count,
                    load_rba,
                })
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };

    Ok(Some(Iso9660Probe { pvd, el_torito }))
}

// ---------------------------------------------------------------------------
// Bootable OS / Filesystem Signature Detector (bootDiskProbe.ts parity)
// ---------------------------------------------------------------------------

/// Boot loader identified from the volume boot record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootLoaderKind {
    /// Windows Vista and newer (`BOOTMGR`).
    Bootmgr,
    /// Windows NT 3.1 through XP / Server 2003 (`NTLDR`).
    Ntldr,
    /// MS-DOS / PC-DOS / Windows 9x (`IO.SYS`, `WINBOOT.SYS`, `IBMBIO.COM`).
    Dos,
    /// Unrecognized or non-bootable image.
    Unknown,
}

/// Filesystem signature identified from the volume boot record BPB.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootFileSystem {
    Ntfs,
    Fat,
    Other,
}

/// Result of probing a disk for its boot partition, filesystem, and OS loader.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BootDiskProbe {
    pub loader: BootLoaderKind,
    /// LBA of the boot partition's first sector (`0` for an unpartitioned disk / floppy).
    pub partition_lba: u64,
    pub file_system: BootFileSystem,
}

fn looks_like_vbr(sector: &[u8]) -> bool {
    if !has_mbr_signature(sector) {
        return false;
    }
    if sector[0] != 0xEB && sector[0] != 0xE9 {
        return false;
    }
    let bytes_per_sector = read_u16_le(sector, 11);
    matches!(bytes_per_sector, 512 | 1024 | 2048 | 4096)
}

fn find_boot_partition_lba(mbr: &[u8]) -> Option<u64> {
    let mut first_usable: Option<u64> = None;
    for i in 0..4 {
        let e = 446 + i * 16;
        let part_type = mbr[e + 4];
        let lba = read_u32_le(mbr, e + 8) as u64;
        if part_type == 0 || lba == 0 {
            continue;
        }
        if mbr[e] == 0x80 {
            return Some(lba);
        }
        if first_usable.is_none() && part_type != 0x05 && part_type != 0x0F && part_type != 0xEE {
            first_usable = Some(lba);
        }
    }
    first_usable
}

fn contains_loader_name(bytes: &[u8], name: &[u8]) -> bool {
    if name.is_empty() || bytes.len() < name.len() {
        return false;
    }
    // ASCII scan.
    if bytes.windows(name.len()).any(|w| w == name) {
        return true;
    }
    // NTFS boot code also embeds loader names in UTF-16LE.
    let utf16_len = name.len() * 2;
    if bytes.len() < utf16_len {
        return false;
    }
    'outer: for i in 0..=(bytes.len() - utf16_len) {
        for (j, &ch) in name.iter().enumerate() {
            if bytes[i + j * 2] != ch || bytes[i + j * 2 + 1] != 0 {
                continue 'outer;
            }
        }
        return true;
    }
    false
}

/// Probes a [`BlockDevice`] to identify its boot partition, filesystem, and OS loader.
///
/// Mirrors `probeBootDisk` in `src/dos/bootDiskProbe.ts`: reads sector 0 and up to
/// 16 sectors of the active boot partition VBR without walking any filesystem.
pub fn probe_boot_disk<B: BlockDevice>(dev: &mut B) -> BootDiskProbe {
    let unknown = BootDiskProbe {
        loader: BootLoaderKind::Unknown,
        partition_lba: 0,
        file_system: BootFileSystem::Other,
    };

    let mut sector0 = [0u8; DEFAULT_SECTOR_SIZE];
    if dev.read_at(0, &mut sector0).is_err() || !has_mbr_signature(&sector0) {
        return unknown;
    }

    let partition_lba = if looks_like_vbr(&sector0) {
        0
    } else {
        match find_boot_partition_lba(&sector0) {
            Some(lba) if lba > 0 => lba,
            _ => return unknown,
        }
    };

    let part_byte_off = match partition_lba.checked_mul(DEFAULT_SECTOR_SIZE as u64) {
        Some(off) if off < dev.byte_len() => off,
        _ => {
            return BootDiskProbe {
                partition_lba,
                ..unknown
            };
        }
    };
    let avail_sectors = ((dev.byte_len() - part_byte_off) / DEFAULT_SECTOR_SIZE as u64) as usize;
    let scan_sectors = avail_sectors.min(VBR_SCAN_SECTORS);
    if scan_sectors == 0 {
        return BootDiskProbe {
            partition_lba,
            ..unknown
        };
    }

    let mut vbr = vec![0u8; scan_sectors * DEFAULT_SECTOR_SIZE];
    if dev.read_at(part_byte_off, &mut vbr).is_err() || !looks_like_vbr(&vbr) {
        return BootDiskProbe {
            partition_lba,
            ..unknown
        };
    }

    let file_system = if &vbr[3..11] == b"NTFS    " {
        BootFileSystem::Ntfs
    } else if &vbr[54..59] == b"FAT12" || &vbr[54..59] == b"FAT16" || &vbr[82..87] == b"FAT32" {
        BootFileSystem::Fat
    } else {
        BootFileSystem::Other
    };

    let loader = if contains_loader_name(&vbr, b"BOOTMGR") {
        BootLoaderKind::Bootmgr
    } else if contains_loader_name(&vbr, b"NTLDR") {
        BootLoaderKind::Ntldr
    } else if file_system == BootFileSystem::Fat
        && (contains_loader_name(&vbr, b"IO      SYS")
            || contains_loader_name(&vbr, b"WINBOOT SYS")
            || contains_loader_name(&vbr, b"IBMBIO  COM"))
    {
        BootLoaderKind::Dos
    } else {
        BootLoaderKind::Unknown
    };

    BootDiskProbe {
        loader,
        partition_lba,
        file_system,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::MemoryBlockDevice;

    fn write_mbr_entry(
        sector: &mut [u8],
        slot: usize,
        status: u8,
        part_type: u8,
        start_lba: u32,
        sector_count: u32,
    ) {
        let off = 446 + slot * 16;
        sector[off] = status;
        sector[off + 4] = part_type;
        sector[off + 8..off + 12].copy_from_slice(&start_lba.to_le_bytes());
        sector[off + 12..off + 16].copy_from_slice(&sector_count.to_le_bytes());
    }

    #[test]
    fn mbr_primary_and_extended_ebr_chain() {
        let mut dev = MemoryBlockDevice::zeroed(400 * 512, 512);

        // Sector 0: MBR with primary NTFS at LBA 63 and extended container at LBA 200.
        let mut mbr = [0u8; 512];
        mbr[440..444].copy_from_slice(&0xDEADBEEFu32.to_le_bytes());
        write_mbr_entry(&mut mbr, 0, 0x80, 0x07, 63, 100);
        write_mbr_entry(&mut mbr, 1, 0x00, 0x0F, 200, 150);
        mbr[510] = 0x55;
        mbr[511] = 0xAA;
        dev.write_sectors(0, &mbr).unwrap();

        // EBR 1 at LBA 200: logical partition at +1 (abs 201, len 50), next EBR at +60 (abs 260).
        let mut ebr1 = [0u8; 512];
        write_mbr_entry(&mut ebr1, 0, 0x00, 0x0B, 1, 50);
        write_mbr_entry(&mut ebr1, 1, 0x00, 0x05, 60, 60);
        ebr1[510] = 0x55;
        ebr1[511] = 0xAA;
        dev.write_sectors(200, &ebr1).unwrap();

        // EBR 2 at LBA 260: logical partition at +1 (abs 261, len 40), end of chain.
        let mut ebr2 = [0u8; 512];
        write_mbr_entry(&mut ebr2, 0, 0x00, 0x83, 1, 40);
        ebr2[510] = 0x55;
        ebr2[511] = 0xAA;
        dev.write_sectors(260, &ebr2).unwrap();

        let table = read_mbr(&mut dev).unwrap();
        assert_eq!(table.disk_signature, 0xDEADBEEF);
        assert!(!table.is_protective_gpt);
        assert_eq!(table.primary[0].start_lba, 63);
        assert!(table.primary[0].bootable);
        assert_eq!(table.logical.len(), 2);
        assert_eq!(table.logical[0].start_lba, 201);
        assert_eq!(table.logical[0].partition_type, 0x0B);
        assert_eq!(table.logical[1].start_lba, 261);
        assert_eq!(table.logical[1].partition_type, 0x83);
        assert_eq!(table.data_partitions().len(), 3);
    }

    #[test]
    fn gpt_protective_mbr_header_crc_and_entries() {
        let mut dev = MemoryBlockDevice::zeroed(64 * 512, 512);

        // Protective MBR at LBA 0.
        let mut mbr = [0u8; 512];
        write_mbr_entry(&mut mbr, 0, 0x00, 0xEE, 1, 63);
        mbr[510] = 0x55;
        mbr[511] = 0xAA;
        dev.write_sectors(0, &mbr).unwrap();

        // Partition array at LBA 2: 4 entries * 128 bytes = 512 bytes.
        let mut entries_raw = [0u8; 512];
        // Entry 0: EFI System Partition.
        let type_guid: [u8; 16] = [
            0x28, 0x73, 0x2A, 0xC1, 0x1F, 0xF8, 0xD2, 0x11, 0xBA, 0x4B, 0x00, 0xA0, 0xC9, 0x3E,
            0xC9, 0x3B,
        ];
        entries_raw[0..16].copy_from_slice(&type_guid);
        entries_raw[16..32].copy_from_slice(&[0x11; 16]);
        entries_raw[32..40].copy_from_slice(&34u64.to_le_bytes());
        entries_raw[40..48].copy_from_slice(&60u64.to_le_bytes());
        entries_raw[48..56].copy_from_slice(&1u64.to_le_bytes());
        let name_utf16: Vec<u16> = "EFI System".encode_utf16().collect();
        for (i, u) in name_utf16.iter().enumerate() {
            entries_raw[56 + i * 2..56 + i * 2 + 2].copy_from_slice(&u.to_le_bytes());
        }
        dev.write_sectors(2, &entries_raw).unwrap();
        let array_crc = crc32_ieee(&entries_raw);

        // GPT header at LBA 1.
        let mut hdr = [0u8; 512];
        hdr[0..8].copy_from_slice(&GPT_SIGNATURE);
        hdr[8..12].copy_from_slice(&0x0001_0000u32.to_le_bytes());
        hdr[12..16].copy_from_slice(&92u32.to_le_bytes());
        hdr[24..32].copy_from_slice(&1u64.to_le_bytes()); // current_lba
        hdr[32..40].copy_from_slice(&63u64.to_le_bytes()); // backup_lba
        hdr[40..48].copy_from_slice(&34u64.to_le_bytes()); // first_usable
        hdr[48..56].copy_from_slice(&62u64.to_le_bytes()); // last_usable
        hdr[56..72].copy_from_slice(&[0xAA; 16]); // disk_guid
        hdr[72..80].copy_from_slice(&2u64.to_le_bytes()); // partition_entry_lba
        hdr[80..84].copy_from_slice(&4u32.to_le_bytes()); // num_entries
        hdr[84..88].copy_from_slice(&128u32.to_le_bytes()); // entry_size
        hdr[88..92].copy_from_slice(&array_crc.to_le_bytes());
        let hdr_crc = crc32_ieee(&hdr[..92]);
        hdr[16..20].copy_from_slice(&hdr_crc.to_le_bytes());
        dev.write_sectors(1, &hdr).unwrap();

        let gpt = read_gpt(&mut dev).unwrap();
        assert!(gpt.protective_mbr);
        assert!(gpt.header_crc_valid);
        assert!(gpt.entries_crc_valid);
        assert_eq!(gpt.entries.len(), 1);
        assert_eq!(gpt.entries[0].name, "EFI System");
        assert_eq!(gpt.entries[0].first_lba, 34);
        assert_eq!(gpt.entries[0].last_lba, 60);
        assert_eq!(gpt.entries[0].sector_count(), 27);
        assert_eq!(
            format_guid(&gpt.entries[0].type_guid),
            "C12A7328-F81F-11D2-BA4B-00A0C93EC93B"
        );
    }

    #[test]
    fn iso9660_pvd_and_el_torito_boot_catalog() {
        let mut dev = MemoryBlockDevice::zeroed(24 * ISO9660_SECTOR_SIZE, ISO9660_SECTOR_SIZE);

        // Sector 16: Primary Volume Descriptor.
        let mut pvd = [0u8; ISO9660_SECTOR_SIZE];
        pvd[0] = 0x01;
        pvd[1..6].copy_from_slice(b"CD001");
        pvd[6] = 1;
        pvd[8..13].copy_from_slice(b"WIN32");
        pvd[40..49].copy_from_slice(b"VIBEOS_CD");
        pvd[80..84].copy_from_slice(&24u32.to_le_bytes());
        pvd[128..130].copy_from_slice(&2048u16.to_le_bytes());
        pvd[158..162].copy_from_slice(&20u32.to_le_bytes()); // root dir extent LBA
        pvd[166..170].copy_from_slice(&2048u32.to_le_bytes()); // root dir len
        dev.write_sectors(16, &pvd).unwrap();

        // Sector 17: El Torito Boot Record Volume Descriptor pointing to catalog at LBA 19.
        let mut br = [0u8; ISO9660_SECTOR_SIZE];
        br[0] = 0x00;
        br[1..6].copy_from_slice(b"CD001");
        br[6] = 1;
        let spec = b"EL TORITO SPECIFICATION";
        br[7..7 + spec.len()].copy_from_slice(spec);
        br[71..75].copy_from_slice(&19u32.to_le_bytes());
        dev.write_sectors(17, &br).unwrap();

        // Sector 18: Volume Descriptor Set Terminator.
        let mut term = [0u8; ISO9660_SECTOR_SIZE];
        term[0] = 0xFF;
        term[1..6].copy_from_slice(b"CD001");
        term[6] = 1;
        dev.write_sectors(18, &term).unwrap();

        // Sector 19: El Torito Boot Catalog.
        let mut cat = [0u8; ISO9660_SECTOR_SIZE];
        cat[0] = 0x01; // header ID
        cat[1] = 0x00; // 80x86 platform
        cat[4..10].copy_from_slice(b"VIBEOS");
        cat[30] = 0x55;
        cat[31] = 0xAA;
        // Compute checksum word at 28..30 so sum of 16 words wraps to 0.
        let mut sum = 0u16;
        for i in (0..32).step_by(2) {
            if i != 28 {
                sum = sum.wrapping_add(read_u16_le(&cat, i));
            }
        }
        let checksum = 0u16.wrapping_sub(sum);
        cat[28..30].copy_from_slice(&checksum.to_le_bytes());

        // Initial/Default Entry at offset 32.
        cat[32] = 0x88; // bootable
        cat[33] = 0x00; // no emulation
        cat[34..36].copy_from_slice(&0x07C0u16.to_le_bytes());
        cat[38..40].copy_from_slice(&4u16.to_le_bytes()); // 4 virtual sectors
        cat[40..44].copy_from_slice(&21u32.to_le_bytes()); // boot image at ISO LBA 21
        dev.write_sectors(19, &cat).unwrap();

        let probe = probe_iso9660(&mut dev).unwrap().expect("valid ISO-9660");
        assert_eq!(probe.pvd.system_id, "WIN32");
        assert_eq!(probe.pvd.volume_id, "VIBEOS_CD");
        assert_eq!(probe.pvd.volume_space_size, 24);
        assert_eq!(probe.pvd.logical_block_size, 2048);
        assert_eq!(probe.pvd.root_dir_extent_lba, 20);

        let et = probe.el_torito.expect("El Torito catalog");
        assert_eq!(et.catalog_lba, 19);
        assert_eq!(et.platform_id, 0);
        assert_eq!(et.id_string, "VIBEOS");
        assert!(et.validation_checksum_valid);
        assert!(et.bootable);
        assert_eq!(et.media_type, 0);
        assert_eq!(et.load_segment, 0x07C0);
        assert_eq!(et.sector_count, 4);
        assert_eq!(et.load_rba, 21);
    }

    #[test]
    fn probe_boot_disk_detects_bootmgr_ntldr_and_dos() {
        // 1. Partitioned NTFS disk with UTF-16LE BOOTMGR in sector +2 of VBR.
        let mut dev = MemoryBlockDevice::zeroed(100 * 512, 512);
        let mut mbr = [0u8; 512];
        write_mbr_entry(&mut mbr, 0, 0x80, 0x07, 63, 30);
        mbr[510] = 0x55;
        mbr[511] = 0xAA;
        dev.write_sectors(0, &mbr).unwrap();

        let mut vbr = [0u8; 512];
        vbr[0] = 0xEB;
        vbr[3..11].copy_from_slice(b"NTFS    ");
        vbr[11..13].copy_from_slice(&512u16.to_le_bytes());
        vbr[510] = 0x55;
        vbr[511] = 0xAA;
        dev.write_sectors(63, &vbr).unwrap();

        let mut vbr2 = [0u8; 512];
        for (i, &b) in b"BOOTMGR".iter().enumerate() {
            vbr2[100 + i * 2] = b;
            vbr2[100 + i * 2 + 1] = 0;
        }
        dev.write_sectors(65, &vbr2).unwrap();

        let p = probe_boot_disk(&mut dev);
        assert_eq!(p.loader, BootLoaderKind::Bootmgr);
        assert_eq!(p.partition_lba, 63);
        assert_eq!(p.file_system, BootFileSystem::Ntfs);

        // 2. Partitioned NTFS disk with ASCII NTLDR.
        let mut vbr2_nt = [0u8; 512];
        vbr2_nt[50..55].copy_from_slice(b"NTLDR");
        dev.write_sectors(65, &vbr2_nt).unwrap();
        let p_nt = probe_boot_disk(&mut dev);
        assert_eq!(p_nt.loader, BootLoaderKind::Ntldr);
        assert_eq!(p_nt.file_system, BootFileSystem::Ntfs);

        // 3. Unpartitioned FAT12 floppy with IO.SYS.
        let mut floppy = MemoryBlockDevice::zeroed(8 * 512, 512);
        let mut f_vbr = [0u8; 512];
        f_vbr[0] = 0xEB;
        f_vbr[11..13].copy_from_slice(&512u16.to_le_bytes());
        f_vbr[54..59].copy_from_slice(b"FAT12");
        f_vbr[450..461].copy_from_slice(b"IO      SYS");
        f_vbr[510] = 0x55;
        f_vbr[511] = 0xAA;
        floppy.write_sectors(0, &f_vbr).unwrap();

        let p_dos = probe_boot_disk(&mut floppy);
        assert_eq!(p_dos.loader, BootLoaderKind::Dos);
        assert_eq!(p_dos.partition_lba, 0);
        assert_eq!(p_dos.file_system, BootFileSystem::Fat);
    }
}
