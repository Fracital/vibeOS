//! Disk Administrator (`windisk` / `diskmgmt`) MBR & partition geometry helpers.
//! Grounded in `/home/dev/src/NT-782/PRIVATE/UTILS/FDISK/FDCONST.H` and `FDTYPES.H`.

pub const MBOOT_CODE_SIZE: usize = 0x1b8;
pub const MBOOT_SIG_OFFSET: usize = 0x1fe;
pub const MBOOT_SIG1: u8 = 0x55;
pub const MBOOT_SIG2: u8 = 0xaa;
pub const MBR_PARTITION_TABLE_OFFSET: usize = 0x1be;
pub const MBR_PARTITION_COUNT: usize = 4;
pub const MBR_ENTRY_SIZE: usize = 16;

pub const SYSID_UNUSED: u8 = 0x00;
pub const SYSID_FAT12: u8 = 0x01;
pub const SYSID_FAT16_SMALL: u8 = 0x04;
pub const SYSID_EXTENDED: u8 = 0x05;
pub const SYSID_BIGFAT: u8 = 0x06;
pub const SYSID_IFS: u8 = 0x07;
pub const SYSID_FAT32: u8 = 0x0b;
pub const SYSID_FAT32_LBA: u8 = 0x0c;
pub const SYSID_FAT16_LBA: u8 = 0x0e;
pub const SYSID_EXTENDED_LBA: u8 = 0x0f;
pub const SYSID_FT: u8 = 0x80;

pub const REGION_PRIMARY: u8 = 0;
pub const REGION_EXTENDED: u8 = 1;
pub const REGION_LOGICAL: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartitionEntry {
    pub active: bool,
    pub sys_id: u8,
    pub start_head: u8,
    pub start_sector: u8,
    pub start_cyl: u16,
    pub end_head: u8,
    pub end_sector: u8,
    pub end_cyl: u16,
    pub lba_start: u32,
    pub sector_count: u32,
}

impl PartitionEntry {
    pub fn size_mb(&self) -> u32 {
        // 512 bytes per sector => 2048 sectors per MiB
        (self.sector_count / 2048) as u32
    }

    pub fn is_extended(&self) -> bool {
        let base = self.sys_id & !SYSID_FT;
        base == SYSID_EXTENDED || base == SYSID_EXTENDED_LBA
    }

    pub fn is_ft(&self) -> bool {
        self.sys_id != SYSID_UNUSED && (self.sys_id & SYSID_FT) != 0
    }

    pub fn region_type(&self) -> u8 {
        if self.is_extended() {
            REGION_EXTENDED
        } else {
            REGION_PRIMARY
        }
    }
}

pub fn validate_mbr_signature(mbr: &[u8]) -> bool {
    mbr.len() >= 512 && mbr[MBOOT_SIG_OFFSET] == MBOOT_SIG1 && mbr[MBOOT_SIG_OFFSET + 1] == MBOOT_SIG2
}

pub fn parse_partition_entry(mbr: &[u8], index: usize) -> Option<PartitionEntry> {
    if !validate_mbr_signature(mbr) || index >= MBR_PARTITION_COUNT {
        return None;
    }
    let off = MBR_PARTITION_TABLE_OFFSET + index * MBR_ENTRY_SIZE;
    let status = mbr[off];
    let start_head = mbr[off + 1];
    let start_s = mbr[off + 2];
    let start_c = mbr[off + 3];
    let sys_id = mbr[off + 4];
    let end_head = mbr[off + 5];
    let end_s = mbr[off + 6];
    let end_c = mbr[off + 7];
    let lba_start = u32::from_le_bytes([mbr[off + 8], mbr[off + 9], mbr[off + 10], mbr[off + 11]]);
    let sector_count = u32::from_le_bytes([mbr[off + 12], mbr[off + 13], mbr[off + 14], mbr[off + 15]]);

    Some(PartitionEntry {
        active: status == 0x80,
        sys_id,
        start_head,
        start_sector: start_s & 0x3f,
        start_cyl: (((start_s as u16) & 0xc0) << 2) | (start_c as u16),
        end_head,
        end_sector: end_s & 0x3f,
        end_cyl: (((end_s as u16) & 0xc0) << 2) | (end_c as u16),
        lba_start,
        sector_count,
    })
}

/// Returns packed summary: `(used_count) | (active_count << 8) | (ext_count << 16) | (ft_count << 24)`.
pub fn summarize_mbr(mbr: &[u8]) -> u32 {
    if !validate_mbr_signature(mbr) {
        return 0xffff_ffff;
    }
    let mut used = 0u32;
    let mut active = 0u32;
    let mut ext = 0u32;
    let mut ft = 0u32;
    for i in 0..MBR_PARTITION_COUNT {
        if let Some(p) = parse_partition_entry(mbr, i) {
            if p.sys_id != SYSID_UNUSED && p.sector_count > 0 {
                used += 1;
                if p.active {
                    active += 1;
                }
                if p.is_extended() {
                    ext += 1;
                }
                if p.is_ft() {
                    ft += 1;
                }
            }
        }
    }
    used | (active << 8) | (ext << 16) | (ft << 24)
}

pub fn chs_to_lba(cyl: u32, head: u32, sector: u32, heads_per_cyl: u32, sectors_per_track: u32) -> u32 {
    if sector == 0 || heads_per_cyl == 0 || sectors_per_track == 0 {
        return 0;
    }
    (cyl * heads_per_cyl + head) * sectors_per_track + (sector - 1)
}

pub fn sysid_name(sys_id: u8) -> &'static [u8] {
    let base = sys_id & !SYSID_FT;
    match base {
        SYSID_UNUSED => b"Free",
        SYSID_FAT12 => b"FAT12",
        SYSID_FAT16_SMALL => b"FAT16 <32MB",
        SYSID_EXTENDED => b"Extended",
        SYSID_BIGFAT => b"FAT16",
        SYSID_IFS => b"NTFS/HPFS",
        SYSID_FAT32 => b"FAT32",
        SYSID_FAT32_LBA => b"FAT32 LBA",
        SYSID_FAT16_LBA => b"FAT16 LBA",
        SYSID_EXTENDED_LBA => b"Extended LBA",
        _ => b"Unknown",
    }
}
