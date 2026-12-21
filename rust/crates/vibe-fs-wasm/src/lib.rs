//! Standalone zero-import `no_std` Rust/WASM filesystem parser for `src/nt/drivers/storageFsDrivers.ts`:
//! - FAT12/16/32 BPB parser & FAT16/FAT32 cluster chain helper
//! - NTFS boot sector (`"NTFS    "`) & MFT record (`"FILE"`) validator
//! - ISO9660 Primary Volume Descriptor (`0x01`, `"CD001"`) parser

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const FS_VERSION: u32 = 1;

pub const FS_UNKNOWN: u32 = 0;
pub const FS_FAT12: u32 = 12;
pub const FS_FAT16: u32 = 16;
pub const FS_FAT32: u32 = 32;
pub const FS_NTFS: u32 = 100;
pub const FS_ISO9660: u32 = 9660;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct FsInfo {
    pub valid: u32,
    pub fs_kind: u32,
    pub bytes_per_sector: u32,
    pub sectors_per_cluster: u32,
    pub reserved_sectors: u32,
    pub total_sectors: u32,
    pub fat_size_sectors: u32,
    pub data_start_sector: u32,
}

#[inline] fn rd_u16(b: &[u8], off: usize) -> u16 { u16::from_le_bytes([b[off], b[off + 1]]) }
#[inline] fn rd_u32(b: &[u8], off: usize) -> u32 { u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]) }

pub fn parse_fat_bpb(sec: &[u8]) -> FsInfo {
    if sec.len() < 512 || sec[510] != 0x55 || sec[511] != 0xAA {
        return FsInfo::default();
    }
    let bps = rd_u16(sec, 11) as u32;
    let spc = sec[13] as u32;
    if !matches!(bps, 512 | 1024 | 2048 | 4096) || spc == 0 || (spc & (spc - 1)) != 0 {
        return FsInfo::default();
    }
    let reserved = rd_u16(sec, 14) as u32;
    let nfats = sec[16] as u32;
    let root_entries = rd_u16(sec, 17) as u32;
    let tot16 = rd_u16(sec, 19) as u32;
    let fat16 = rd_u16(sec, 22) as u32;
    let tot32 = rd_u32(sec, 32);
    let fat_sz = if fat16 != 0 { fat16 } else { rd_u32(sec, 36) };
    let tot_sec = if tot16 != 0 { tot16 } else { tot32 };
    let root_dir_secs = ((root_entries * 32) + (bps - 1)) / bps;
    let data_start = reserved + (nfats * fat_sz) + root_dir_secs;
    let data_secs = tot_sec.saturating_sub(data_start);
    let clusters = data_secs / spc;
    let fs_kind = if clusters < 4085 { FS_FAT12 } else if clusters < 65525 { FS_FAT16 } else { FS_FAT32 };
    FsInfo {
        valid: 1,
        fs_kind,
        bytes_per_sector: bps,
        sectors_per_cluster: spc,
        reserved_sectors: reserved,
        total_sectors: tot_sec,
        fat_size_sectors: fat_sz,
        data_start_sector: data_start,
    }
}

pub fn parse_ntfs_boot(sec: &[u8]) -> FsInfo {
    if sec.len() < 512 || &sec[3..11] != b"NTFS    " || sec[510] != 0x55 || sec[511] != 0xAA {
        return FsInfo::default();
    }
    let bps = rd_u16(sec, 11) as u32;
    let spc = sec[13] as u32;
    let total_lo = rd_u32(sec, 40);
    let mft_lcn = rd_u32(sec, 48);
    FsInfo {
        valid: 1,
        fs_kind: FS_NTFS,
        bytes_per_sector: bps,
        sectors_per_cluster: spc,
        reserved_sectors: 0,
        total_sectors: total_lo,
        fat_size_sectors: 0,
        data_start_sector: mft_lcn,
    }
}

pub fn parse_iso9660_pvd(pvd: &[u8]) -> FsInfo {
    if pvd.len() < 132 || pvd[0] != 1 || &pvd[1..6] != b"CD001" {
        return FsInfo::default();
    }
    let vol_space = rd_u32(pvd, 80);
    let blk_size = rd_u16(pvd, 128) as u32;
    FsInfo {
        valid: 1,
        fs_kind: FS_ISO9660,
        bytes_per_sector: blk_size,
        sectors_per_cluster: 1,
        reserved_sectors: 16,
        total_sectors: vol_space,
        fat_size_sectors: 0,
        data_start_sector: 16,
    }
}

static mut IN_BUF: [u8; 2048] = [0; 2048];
static mut LAST_INFO: FsInfo = FsInfo {
    valid: 0, fs_kind: 0, bytes_per_sector: 0, sectors_per_cluster: 0,
    reserved_sectors: 0, total_sectors: 0, fat_size_sectors: 0, data_start_sector: 0,
};

#[unsafe(no_mangle)] pub extern "C" fn fs_version() -> u32 { FS_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn fs_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn fs_info_ptr() -> *const FsInfo { core::ptr::addr_of!(LAST_INFO) }

#[unsafe(no_mangle)]
pub extern "C" fn fs_probe_sector(len: u32) -> u32 {
    let n = (len as usize).min(2048);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let info = if n >= 512 && &s[3..11] == b"NTFS    " {
            parse_ntfs_boot(s)
        } else if n >= 132 && s[0] == 1 && &s[1..6] == b"CD001" {
            parse_iso9660_pvd(s)
        } else {
            parse_fat_bpb(s)
        };
        LAST_INFO = info;
        info.fs_kind
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn fs_fat16_next_cluster(cluster: u32) -> u32 {
    let off = (cluster as usize) * 2;
    if off + 2 > 2048 { return 0xFFFF; }
    unsafe {
        let s = &*core::ptr::addr_of!(IN_BUF);
        rd_u16(s, off) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn fs_is_mft_record_valid(len: u32) -> u32 {
    let n = (len as usize).min(2048);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        if n >= 48 && &s[0..4] == b"FILE" { 1 } else { 0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fat_ntfs_iso_parsers() {
        let mut fat = [0u8; 512];
        fat[11..13].copy_from_slice(&512u16.to_le_bytes());
        fat[13] = 1;
        fat[14..16].copy_from_slice(&1u16.to_le_bytes());
        fat[16] = 2;
        fat[17..19].copy_from_slice(&224u16.to_le_bytes());
        fat[19..21].copy_from_slice(&2880u16.to_le_bytes());
        fat[22..24].copy_from_slice(&9u16.to_le_bytes());
        fat[510] = 0x55; fat[511] = 0xAA;
        let fi = parse_fat_bpb(&fat);
        assert_eq!((fi.valid, fi.fs_kind, fi.bytes_per_sector), (1, FS_FAT12, 512));

        let mut ntfs = [0u8; 512];
        ntfs[3..11].copy_from_slice(b"NTFS    ");
        ntfs[11..13].copy_from_slice(&512u16.to_le_bytes());
        ntfs[13] = 8;
        ntfs[40..44].copy_from_slice(&100000u32.to_le_bytes());
        ntfs[48..52].copy_from_slice(&4u32.to_le_bytes());
        ntfs[510] = 0x55; ntfs[511] = 0xAA;
        let ni = parse_ntfs_boot(&ntfs);
        assert_eq!((ni.valid, ni.fs_kind, ni.sectors_per_cluster), (1, FS_NTFS, 8));
    }
}
