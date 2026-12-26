//! Standalone zero-import `no_std` Rust/WASM core for MS-DOS 3.30
//! (`public/vibedos-wasm/vibe-dos330.wasm`).
//!
//! Grounded directly in `/home/dev/src/dos-3.30/SOURCE/SRC/`:
//! - `bpb`: `DOS/BPB.INC`, `DOS/DPB.INC`, `BOOT/MSBOOT.ASM`
//! - `fat`: `DOS/DIRENT.INC`, FAT12/FAT16 table & chain walker
//! - `kernel`: `INC/VERSIONA.INC`, `DOS/ERROR.INC`, `DOS/ARENA.INC`, `DOS/PDB.INC`, INT 21h
//! - `cmd`: `CMD/FORMAT/`, `CMD/SYS/`, `CMD/SORT/`, COMMAND.COM parser, FDISK MBR, CHKDSK
//! - `mouse`: INT 33h mouse driver state machine

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]
#![allow(static_mut_refs)]

pub mod bpb;
pub mod cmd;
pub mod fat;
pub mod kernel;
pub mod mouse;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const DOS330_WASM_VERSION: u32 = 1;

const IN_CAP: usize = 8192;
const OUT_CAP: usize = 8192;
const DISK_CAP: usize = 32768;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut DISK_BUF: [u8; DISK_CAP] = [0; DISK_CAP];
static mut DOS_STATE: kernel::Dos330State = kernel::Dos330State::new();
static mut MOUSE_STATE: mouse::MouseState = mouse::MouseState::new();
static mut LAST_BPB: bpb::Bpb = bpb::Bpb::empty();
static mut LAST_DPB: bpb::Dpb = bpb::Dpb {
    drive: 0,
    unit: 0,
    sector_size: 512,
    cluster_mask: 0,
    cluster_shift: 0,
    first_fat: 1,
    fat_count: 2,
    root_entries: 112,
    first_sector: 12,
    max_cluster: 355,
    fat_size: 2,
    dir_sector: 5,
    media: 0xFD,
    first_access: 0xFF,
    next_free: 2,
    free_cnt: 0xFFFF,
};
static mut LAST_CMD: cmd::ParsedCommand = cmd::ParsedCommand {
    cmd_start: 0,
    cmd_len: 0,
    arg_count: 0,
    switch_count: 0,
    has_pipe: 0,
    redir_kind: 0,
    no_echo: 0,
};
static mut LAST_CHKDSK: cmd::ChkdskReport = cmd::ChkdskReport {
    total_clusters: 0,
    free_clusters: 0,
    bad_clusters: 0,
    file_count: 0,
    dir_count: 0,
    lost_clusters: 0,
    cross_linked: 0,
};
static mut LAST_REGS: [u16; 5] = [0; 5]; // ax, bx, cx, dx, cf

#[unsafe(no_mangle)]
pub extern "C" fn dos330_version() -> u32 {
    DOS330_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_expected_version() -> u32 {
    kernel::DOS_EXPECTED_VERSION as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_in_ptr() -> *mut u8 {
    unsafe { IN_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_in_cap() -> u32 {
    IN_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_out_ptr() -> *mut u8 {
    unsafe { OUT_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_out_cap() -> u32 {
    OUT_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_disk_ptr() -> *mut u8 {
    unsafe { DISK_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_disk_cap() -> u32 {
    DISK_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_init() {
    unsafe {
        DOS_STATE.init();
        MOUSE_STATE.reset();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_int21(ax: u32, bx: u32, cx: u32, dx: u32) -> u32 {
    unsafe {
        let (rax, rbx, rcx, rdx, cf) =
            DOS_STATE.int21(ax as u16, bx as u16, cx as u16, dx as u16);
        LAST_REGS = [rax, rbx, rcx, rdx, if cf { 1 } else { 0 }];
        rax as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_reg(idx: u32) -> u32 {
    unsafe { LAST_REGS.get(idx as usize).copied().unwrap_or(0) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_build_psp(top_seg: u32, parent_pid: u32, env_seg: u32) -> u32 {
    unsafe {
        if kernel::build_psp(&mut OUT_BUF, top_seg as u16, parent_pid as u16, env_seg as u16) {
            256
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_largest_free_para() -> u32 {
    unsafe { DOS_STATE.arena.largest_free() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_validate_boot_sector(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { if bpb::validate_boot_sector(&IN_BUF[..n]) { 1 } else { 0 } }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_parse_bpb(len: u32, drive: u32, unit: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        match bpb::parse_bpb_from_boot(&IN_BUF[..n]) {
            Some(parsed) => {
                LAST_BPB = parsed;
                LAST_DPB = bpb::bpb_to_dpb(&parsed, drive as u8, unit as u8);
                1
            }
            None => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_bpb_total_sectors() -> u32 {
    unsafe { LAST_BPB.total_sectors() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_bpb_first_data_sector() -> u32 {
    unsafe { LAST_BPB.first_data_sector() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_bpb_is_fat12() -> u32 {
    unsafe { if LAST_BPB.is_fat12() { 1 } else { 0 } }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_dpb_max_cluster() -> u32 {
    unsafe { LAST_DPB.max_cluster as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_format_floppy(kb: u32, phydrv: u32) -> u32 {
    let b = match bpb::Bpb::for_floppy_kb(kb) {
        Some(v) => v,
        None => return 0,
    };
    unsafe {
        LAST_BPB = b;
        LAST_DPB = bpb::bpb_to_dpb(&b, phydrv as u8, 0);
        cmd::format_volume(&mut DISK_BUF, &b, phydrv as u8) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_sys_transfer(phydrv: u32) -> u32 {
    unsafe { if cmd::sys_transfer_boot(&mut DISK_BUF, phydrv as u8) { 1 } else { 0 } }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_fat_get(fat_len: u32, cluster: u32, is_fat12: u32) -> u32 {
    let n = (fat_len as usize).min(DISK_CAP);
    unsafe {
        fat::fat_get(&DISK_BUF[..n], cluster as u16, is_fat12 != 0)
            .map(|v| v as u32)
            .unwrap_or(0xFFFF_FFFF)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_fat_set(fat_len: u32, cluster: u32, value: u32, is_fat12: u32) -> u32 {
    let n = (fat_len as usize).min(DISK_CAP);
    unsafe {
        if fat::fat_set(&mut DISK_BUF[..n], cluster as u16, value as u16, is_fat12 != 0) {
            1
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_to_83(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        let name = fat::to_dos_83(&IN_BUF[..n]);
        OUT_BUF[..11].copy_from_slice(&name);
    }
    11
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_parse_command(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe {
        LAST_CMD = cmd::parse_command_line(&IN_BUF[..n]);
        LAST_CMD.cmd_len as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_cmd_field(idx: u32) -> u32 {
    unsafe {
        match idx {
            0 => LAST_CMD.cmd_start as u32,
            1 => LAST_CMD.cmd_len as u32,
            2 => LAST_CMD.arg_count as u32,
            3 => LAST_CMD.switch_count as u32,
            4 => LAST_CMD.has_pipe as u32,
            5 => LAST_CMD.redir_kind as u32,
            6 => LAST_CMD.no_echo as u32,
            _ => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_chkdsk(fat_len: u32, dir_off: u32, dir_len: u32, max_cluster: u32, is_fat12: u32) -> u32 {
    let fl = (fat_len as usize).min(DISK_CAP);
    let ds = (dir_off as usize).min(DISK_CAP);
    let de = ds.saturating_add(dir_len as usize).min(DISK_CAP);
    unsafe {
        LAST_CHKDSK = cmd::chkdsk_analyze(
            &DISK_BUF[..fl],
            &DISK_BUF[ds..de],
            max_cluster as u16,
            is_fat12 != 0,
        );
        LAST_CHKDSK.file_count
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_chkdsk_field(idx: u32) -> u32 {
    unsafe {
        match idx {
            0 => LAST_CHKDSK.total_clusters,
            1 => LAST_CHKDSK.free_clusters,
            2 => LAST_CHKDSK.bad_clusters,
            3 => LAST_CHKDSK.file_count,
            4 => LAST_CHKDSK.dir_count,
            5 => LAST_CHKDSK.lost_clusters,
            6 => LAST_CHKDSK.cross_linked,
            _ => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_sort_lines(len: u32, reverse: u32, col_offset: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { cmd::sort_lines(&IN_BUF[..n], &mut OUT_BUF, reverse != 0, col_offset as usize) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_mouse_inject(x: i32, y: i32, buttons: u32) {
    unsafe { MOUSE_STATE.inject_event(x, y, buttons as u16) }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos330_int33(ax: u32, bx: u32, cx: u32, dx: u32) -> u32 {
    unsafe {
        let (rax, rbx, rcx, rdx) =
            MOUSE_STATE.int33(ax as u16, bx as u16, cx as u16, dx as u16);
        LAST_REGS = [rax, rbx, rcx, rdx, 0];
        rax as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bpb_and_format_1440k() {
        let mut disk = vec![0u8; 32768];
        let b = bpb::Bpb::for_floppy_kb(1440).unwrap();
        let meta = cmd::format_volume(&mut disk, &b, 0x00);
        assert_eq!(meta, (1 + 2 * 9 + 14) * 512);
        assert!(bpb::validate_boot_sector(&disk));
        let parsed = bpb::parse_bpb_from_boot(&disk).unwrap();
        assert_eq!(parsed, b);
        assert!(parsed.is_fat12());
        let dpb = bpb::bpb_to_dpb(&parsed, 0, 0);
        assert_eq!(dpb.max_cluster, 2848);
        assert_eq!(dpb.dir_sector, 19);
        assert_eq!(dpb.first_sector, 33);
        assert_eq!(&disk[3..11], b"MSDOS3.3");
        assert_eq!(disk[509], 0x00);
        // SYS preserves BPB and updates PHYDRV
        assert!(cmd::sys_transfer_boot(&mut disk, 0x80));
        assert_eq!(disk[509], 0x80);
        assert_eq!(bpb::parse_bpb_from_boot(&disk).unwrap(), b);
    }

    #[test]
    fn fat12_and_fat16_roundtrip() {
        let mut fat12 = [0u8; 64];
        assert!(fat::fat12_set(&mut fat12, 2, 0x003));
        assert!(fat::fat12_set(&mut fat12, 3, 0xABC));
        assert!(fat::fat12_set(&mut fat12, 4, fat::FAT12_EOC));
        assert_eq!(fat::fat12_get(&fat12, 2), Some(0x003));
        assert_eq!(fat::fat12_get(&fat12, 3), Some(0xABC));
        assert_eq!(fat::fat12_get(&fat12, 4), Some(fat::FAT12_EOC));
        let mut chain = [0u16; 8];
        let n = fat::fat_walk_chain(&fat12, 2, true, &mut chain);
        assert_eq!(&chain[..n], &[2, 3, 0xABC]);

        let mut fat16 = [0u8; 64];
        assert!(fat::fat16_set(&mut fat16, 2, 0x1234));
        assert!(fat::fat16_set(&mut fat16, 3, fat::FAT16_BAD));
        assert_eq!(fat::fat16_get(&fat16, 2), Some(0x1234));
        assert_eq!(fat::fat16_get(&fat16, 3), Some(fat::FAT16_BAD));
    }

    #[test]
    fn int21_version_and_arena() {
        let mut dos = kernel::Dos330State::new();
        dos.init();
        let (ax, _, _, _, cf) = dos.int21(0x3000, 0, 0, 0);
        assert!(!cf);
        assert_eq!(ax, 0x1E03);
        let (seg1, _, _, _, cf) = dos.int21(0x4800, 0x100, 0, 0);
        assert!(!cf);
        assert_eq!(seg1, 0x0801);
        let (seg2, _, _, _, cf) = dos.int21(0x4800, 0x200, 0, 0);
        assert!(!cf);
        assert!(seg2 > seg1);
        let (_, _, _, _, cf) = dos.int21(0x4900, seg1, 0, 0);
        assert!(!cf);
        let (_, _, _, _, cf) = dos.int21(0x4900, seg2, 0, 0);
        assert!(!cf);
        assert_eq!(dos.arena.count, 1);
    }

    #[test]
    fn cmd_parse_fdisk_chkdsk_sort_mouse() {
        let p = cmd::parse_command_line(b"@DIR C:\\ /W /P > out.txt");
        assert_eq!(p.no_echo, 1);
        assert_eq!(p.cmd_len, 3);
        assert_eq!(p.arg_count, 2);
        assert_eq!(p.switch_count, 2);
        assert_eq!(p.redir_kind, cmd::REDIR_OUT);

        let mut mbr = [0u8; 512];
        let part = cmd::MbrPartition {
            bootable: 0x80,
            part_type: cmd::PART_TYPE_FAT16_SMALL,
            lba_start: 63,
            lba_count: 65536,
        };
        assert!(cmd::fdisk_write_entry(&mut mbr, 0, &part));
        assert_eq!(cmd::fdisk_read_entry(&mbr, 0), Some(part));

        let mut out = [0u8; 128];
        let n = cmd::sort_lines(b"charlie\nAlpha\nbravo", &mut out, false, 0);
        assert_eq!(&out[..n], b"Alpha\nbravo\ncharlie");

        let mut fat_buf = [0u8; 64];
        fat::fat12_set(&mut fat_buf, 2, fat::FAT12_EOC);
        fat::fat12_set(&mut fat_buf, 3, fat::FAT12_EOC); // lost cluster
        fat::fat12_set(&mut fat_buf, 4, fat::FAT12_BAD);
        let mut dir_buf = [0u8; 64];
        let e = fat::DirEntry {
            name: fat::to_dos_83(b"AUTOEXEC.BAT"),
            attr: fat::ATTR_ARCHIVE,
            time: fat::pack_dos_time(12, 0, 0),
            date: fat::pack_dos_date(1987, 7, 24),
            first_cluster: 2,
            file_size: 42,
        };
        e.encode(&mut dir_buf[..32]);
        let rep = cmd::chkdsk_analyze(&fat_buf, &dir_buf, 5, true);
        assert_eq!(rep.file_count, 1);
        assert_eq!(rep.free_clusters, 1);
        assert_eq!(rep.bad_clusters, 1);
        assert_eq!(rep.lost_clusters, 1);
        assert_eq!(rep.cross_linked, 0);

        let mut mouse = mouse::MouseState::new();
        let (ax, bx, _, _) = mouse.int33(0, 0, 0, 0);
        assert_eq!(ax, 0xFFFF);
        assert_eq!(bx, 3);
        mouse.int33(0x0007, 0, 0, 639);
        mouse.int33(0x0008, 0, 0, 199);
        mouse.inject_event(100, 50, mouse::MOUSE_BUTTON_LEFT);
        let (_, btns, mx, my) = mouse.int33(0x0003, 0, 0, 0);
        assert_eq!((btns, mx, my), (1, 100, 50));
        let (_, cnt, px, py) = mouse.int33(0x0005, 0, 0, 0);
        assert_eq!((cnt, px, py), (1, 100, 50));
    }
}
