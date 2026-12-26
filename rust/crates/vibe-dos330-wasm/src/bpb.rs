//! MS-DOS 3.30 BIOS Parameter Block (BPB), Drive Parameter Block (DPB),
//! and boot sector validation.
//! Grounded in `/home/dev/src/dos-3.30/SOURCE/SRC/DOS/BPB.INC`,
//! `DOS/DPB.INC`, and `BOOT/MSBOOT.ASM`.

pub const SECTOR_SIZE: usize = 512;
pub const BPB_OFFSET: usize = 11;
pub const BOOT_SIG_OFFSET: usize = 510;
pub const BOOT_SIG_0: u8 = 0x55;
pub const BOOT_SIG_1: u8 = 0xAA;
/// MSBOOT.ASM Rev 3.2/3.3: PHYDRV is stored 3 bytes from end of boot sector.
pub const BOOT_PHYDRV_OFFSET: usize = 509;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bpb {
    pub bytes_per_sector: u16,
    pub sectors_per_cluster: u8,
    pub reserved_sectors: u16,
    pub num_fats: u8,
    pub root_entries: u16,
    pub total_sectors_16: u16,
    pub media_descriptor: u8,
    pub sectors_per_fat: u16,
    pub sectors_per_track: u16,
    pub heads: u16,
    pub hidden_sectors: u32,
    pub total_sectors_32: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Dpb {
    pub drive: u8,
    pub unit: u8,
    pub sector_size: u16,
    pub cluster_mask: u8,
    pub cluster_shift: u8,
    pub first_fat: u16,
    pub fat_count: u8,
    pub root_entries: u16,
    pub first_sector: u16,
    pub max_cluster: u16,
    pub fat_size: u8,
    pub dir_sector: u16,
    pub media: u8,
    pub first_access: u8,
    pub next_free: u16,
    pub free_cnt: u16,
}

impl Bpb {
    pub const fn empty() -> Self {
        Self {
            bytes_per_sector: 512,
            sectors_per_cluster: 1,
            reserved_sectors: 1,
            num_fats: 2,
            root_entries: 112,
            total_sectors_16: 720,
            media_descriptor: 0xFD,
            sectors_per_fat: 2,
            sectors_per_track: 9,
            heads: 2,
            hidden_sectors: 0,
            total_sectors_32: 0,
        }
    }

    pub const fn total_sectors(&self) -> u32 {
        if self.total_sectors_16 != 0 {
            self.total_sectors_16 as u32
        } else {
            self.total_sectors_32
        }
    }

    pub const fn root_dir_sectors(&self) -> u32 {
        let bps = if self.bytes_per_sector == 0 {
            512
        } else {
            self.bytes_per_sector as u32
        };
        ((self.root_entries as u32) * 32 + (bps - 1)) / bps
    }

    pub const fn first_data_sector(&self) -> u32 {
        (self.reserved_sectors as u32)
            + (self.num_fats as u32) * (self.sectors_per_fat as u32)
            + self.root_dir_sectors()
    }

    pub const fn data_cluster_count(&self) -> u32 {
        let spc = if self.sectors_per_cluster == 0 {
            1
        } else {
            self.sectors_per_cluster as u32
        };
        let total = self.total_sectors();
        let first = self.first_data_sector();
        if total <= first {
            0
        } else {
            (total - first) / spc
        }
    }

    pub const fn is_fat12(&self) -> bool {
        self.data_cluster_count() < 4085
    }

    /// Standard DOS 3.30 floppy geometries keyed by media capacity in KiB.
    pub const fn for_floppy_kb(kb: u32) -> Option<Self> {
        match kb {
            160 => Some(Self {
                bytes_per_sector: 512,
                sectors_per_cluster: 1,
                reserved_sectors: 1,
                num_fats: 2,
                root_entries: 64,
                total_sectors_16: 320,
                media_descriptor: 0xFE,
                sectors_per_fat: 1,
                sectors_per_track: 8,
                heads: 1,
                hidden_sectors: 0,
                total_sectors_32: 0,
            }),
            180 => Some(Self {
                bytes_per_sector: 512,
                sectors_per_cluster: 1,
                reserved_sectors: 1,
                num_fats: 2,
                root_entries: 64,
                total_sectors_16: 360,
                media_descriptor: 0xFC,
                sectors_per_fat: 2,
                sectors_per_track: 9,
                heads: 1,
                hidden_sectors: 0,
                total_sectors_32: 0,
            }),
            320 => Some(Self {
                bytes_per_sector: 512,
                sectors_per_cluster: 2,
                reserved_sectors: 1,
                num_fats: 2,
                root_entries: 112,
                total_sectors_16: 640,
                media_descriptor: 0xFF,
                sectors_per_fat: 1,
                sectors_per_track: 8,
                heads: 2,
                hidden_sectors: 0,
                total_sectors_32: 0,
            }),
            360 => Some(Self {
                bytes_per_sector: 512,
                sectors_per_cluster: 2,
                reserved_sectors: 1,
                num_fats: 2,
                root_entries: 112,
                total_sectors_16: 720,
                media_descriptor: 0xFD,
                sectors_per_fat: 2,
                sectors_per_track: 9,
                heads: 2,
                hidden_sectors: 0,
                total_sectors_32: 0,
            }),
            720 => Some(Self {
                bytes_per_sector: 512,
                sectors_per_cluster: 2,
                reserved_sectors: 1,
                num_fats: 2,
                root_entries: 112,
                total_sectors_16: 1440,
                media_descriptor: 0xF9,
                sectors_per_fat: 3,
                sectors_per_track: 9,
                heads: 2,
                hidden_sectors: 0,
                total_sectors_32: 0,
            }),
            1200 => Some(Self {
                bytes_per_sector: 512,
                sectors_per_cluster: 1,
                reserved_sectors: 1,
                num_fats: 2,
                root_entries: 224,
                total_sectors_16: 2400,
                media_descriptor: 0xF9,
                sectors_per_fat: 7,
                sectors_per_track: 15,
                heads: 2,
                hidden_sectors: 0,
                total_sectors_32: 0,
            }),
            1440 => Some(Self {
                bytes_per_sector: 512,
                sectors_per_cluster: 1,
                reserved_sectors: 1,
                num_fats: 2,
                root_entries: 224,
                total_sectors_16: 2880,
                media_descriptor: 0xF0,
                sectors_per_fat: 9,
                sectors_per_track: 18,
                heads: 2,
                hidden_sectors: 0,
                total_sectors_32: 0,
            }),
            _ => None,
        }
    }
}

#[inline]
fn read_u16_le(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

#[inline]
fn read_u32_le(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

#[inline]
fn write_u16_le(buf: &mut [u8], off: usize, v: u16) {
    let b = v.to_le_bytes();
    buf[off] = b[0];
    buf[off + 1] = b[1];
}

#[inline]
fn write_u32_le(buf: &mut [u8], off: usize, v: u32) {
    let b = v.to_le_bytes();
    buf[off..off + 4].copy_from_slice(&b);
}

/// Validates a 512-byte MS-DOS boot sector (jump opcode + 0x55AA signature).
pub fn validate_boot_sector(sector: &[u8]) -> bool {
    if sector.len() < SECTOR_SIZE {
        return false;
    }
    let jmp = sector[0];
    let jmp_ok = jmp == 0xEB || jmp == 0xE9;
    jmp_ok && sector[BOOT_SIG_OFFSET] == BOOT_SIG_0 && sector[BOOT_SIG_OFFSET + 1] == BOOT_SIG_1
}

/// Parses an `A_BPB` structure from offset 11 of a boot sector (or raw BPB buffer).
pub fn parse_bpb_from_boot(sector: &[u8]) -> Option<Bpb> {
    if sector.len() < BPB_OFFSET + 25 {
        return None;
    }
    let b = &sector[BPB_OFFSET..];
    let bps = read_u16_le(b, 0);
    let spc = b[2];
    if bps == 0 || !bps.is_power_of_two() || spc == 0 || !spc.is_power_of_two() {
        return None;
    }
    let hidden = read_u32_le(b, 17);
    let total32 = if b.len() >= 25 { read_u32_le(b, 21) } else { 0 };
    Some(Bpb {
        bytes_per_sector: bps,
        sectors_per_cluster: spc,
        reserved_sectors: read_u16_le(b, 3),
        num_fats: b[5],
        root_entries: read_u16_le(b, 6),
        total_sectors_16: read_u16_le(b, 8),
        media_descriptor: b[10],
        sectors_per_fat: read_u16_le(b, 11),
        sectors_per_track: read_u16_le(b, 13),
        heads: read_u16_le(b, 15),
        hidden_sectors: hidden,
        total_sectors_32: total32,
    })
}

/// Writes an `A_BPB` structure into offset 11 of a boot sector buffer.
pub fn write_bpb_to_boot(sector: &mut [u8], bpb: &Bpb) -> bool {
    if sector.len() < BPB_OFFSET + 25 {
        return false;
    }
    let b = &mut sector[BPB_OFFSET..];
    write_u16_le(b, 0, bpb.bytes_per_sector);
    b[2] = bpb.sectors_per_cluster;
    write_u16_le(b, 3, bpb.reserved_sectors);
    b[5] = bpb.num_fats;
    write_u16_le(b, 6, bpb.root_entries);
    write_u16_le(b, 8, bpb.total_sectors_16);
    b[10] = bpb.media_descriptor;
    write_u16_le(b, 11, bpb.sectors_per_fat);
    write_u16_le(b, 13, bpb.sectors_per_track);
    write_u16_le(b, 15, bpb.heads);
    write_u32_le(b, 17, bpb.hidden_sectors);
    write_u32_le(b, 21, bpb.total_sectors_32);
    true
}

/// Builds a DOS 3.30 `DPB` from a `BPB` (matches `DOS/DPB.INC`).
pub fn bpb_to_dpb(bpb: &Bpb, drive: u8, unit: u8) -> Dpb {
    let spc = if bpb.sectors_per_cluster == 0 {
        1
    } else {
        bpb.sectors_per_cluster
    };
    let cluster_mask = spc.wrapping_sub(1);
    let cluster_shift = spc.trailing_zeros() as u8;
    let first_fat = bpb.reserved_sectors;
    let dir_sector = first_fat.wrapping_add((bpb.num_fats as u16).wrapping_mul(bpb.sectors_per_fat));
    let first_sector = dir_sector.wrapping_add(bpb.root_dir_sectors() as u16);
    let clusters = bpb.data_cluster_count();
    let max_cluster = (clusters.saturating_add(1)).min(u16::MAX as u32) as u16;
    Dpb {
        drive,
        unit,
        sector_size: bpb.bytes_per_sector,
        cluster_mask,
        cluster_shift,
        first_fat,
        fat_count: bpb.num_fats,
        root_entries: bpb.root_entries,
        first_sector,
        max_cluster,
        fat_size: bpb.sectors_per_fat.min(255) as u8,
        dir_sector,
        media: bpb.media_descriptor,
        first_access: 0xFF,
        next_free: 2,
        free_cnt: 0xFFFF,
    }
}
