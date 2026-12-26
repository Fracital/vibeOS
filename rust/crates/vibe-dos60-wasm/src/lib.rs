//! Standalone zero-import `no_std` Rust/WASM core for MS-DOS 6.00
//! (`public/vibedos-wasm/vibe-dos60.wasm`).
//!
//! Grounded directly in `/home/dev/src/dos-6.0/`:
//! - `kernel`: `h/{versionc.h,dpb.h,cds.h}`, `inc/{dpb.inc,arena.inc}`, INT 21h + UMB link
//! - `himem`: `dev/himem/himem.asm`, `dev/emm386/xmm.inc` (XMS 3.00)
//! - `emm386`: `dev/emm386/emmfunct.inc` (LIM EMS 4.0 INT 67h)
//! - `dblspace`: `inc/{magicdrv.inc,ds_vers.h,ds_vers.inc}` (CVF `MD_BPB`, MDFAT, BitFAT, MRCF)
//! - `smartdrv`: `dev/smartdrv/bambiapi.txt` (Bambi 4.01 cache API)
//! - `memmaker`: UMB descending best-fit bin-packing optimizer
//! - `dosshell`: `dosshell/inc/{tasklist.h,filemgr.h,cddefcol.h}`
//! - `mouse`: INT 33h Microsoft Mouse 8.20 state machine

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]
#![allow(static_mut_refs)]

pub mod dblspace;
pub mod dosshell;
pub mod emm386;
pub mod himem;
pub mod kernel;
pub mod memmaker;
pub mod mouse;
pub mod smartdrv;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const DOS60_WASM_VERSION: u32 = 1;

const IN_CAP: usize = 8192;
const OUT_CAP: usize = 16384;
const AUX_CAP: usize = 1024;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut AUX_BUF: [u8; AUX_CAP] = [0; AUX_CAP];
static mut DOS_STATE: kernel::Dos60State = kernel::Dos60State::new();
static mut HIMEM_STATE: himem::HimemState = himem::HimemState::new();
static mut EMM_STATE: emm386::Emm386State = emm386::Emm386State::new();
static mut SMARTDRV_STATE: smartdrv::SmartDrvState = smartdrv::SmartDrvState::new();
static mut SHELL_STATE: dosshell::DosShellState = dosshell::DosShellState::new();
static mut MOUSE_STATE: mouse::MouseState = mouse::MouseState::new();
static mut LAST_REGS: [u16; 5] = [0; 5];

#[unsafe(no_mangle)]
pub extern "C" fn dos60_version() -> u32 {
    DOS60_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_expected_version() -> u32 {
    kernel::DOS_EXPECTED_VERSION as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_in_ptr() -> *mut u8 {
    unsafe { IN_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_in_cap() -> u32 {
    IN_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_out_ptr() -> *mut u8 {
    unsafe { OUT_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_out_cap() -> u32 {
    OUT_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_aux_ptr() -> *mut u8 {
    unsafe { AUX_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_init() {
    unsafe {
        DOS_STATE.init();
        HIMEM_STATE.init(15360);
        EMM_STATE.init(256);
        SMARTDRV_STATE.init(64, 8192);
        SHELL_STATE = dosshell::DosShellState::new();
        MOUSE_STATE.reset();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_reg(idx: u32) -> u32 {
    unsafe { LAST_REGS.get(idx as usize).copied().unwrap_or(0) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_int21(ax: u32, bx: u32, cx: u32, dx: u32) -> u32 {
    unsafe {
        let (rax, rbx, rcx, rdx, cf) =
            DOS_STATE.int21(ax as u16, bx as u16, cx as u16, dx as u16);
        LAST_REGS = [rax, rbx, rcx, rdx, if cf { 1 } else { 0 }];
        rax as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_xms_call(func: u32, dx: u32) -> u32 {
    unsafe {
        let (rax, rbx, rdx) = HIMEM_STATE.call(func as u8, dx as u16);
        LAST_REGS = [rax, rbx, 0, rdx, 0];
        rax as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_int67(ax: u32, bx: u32, dx: u32) -> u32 {
    unsafe {
        let (rax, rbx, rdx) = EMM_STATE.int67(ax as u16, bx as u16, dx as u16);
        LAST_REGS = [rax, rbx, 0, rdx, 0];
        rax as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_mrcf_compress(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { dblspace::mrcf_compress(&IN_BUF[..n], &mut OUT_BUF).unwrap_or(0) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_mrcf_decompress(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { dblspace::mrcf_decompress(&IN_BUF[..n], &mut OUT_BUF).unwrap_or(0) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_mdfat_decode(raw: u32) -> u32 {
    let e = dblspace::MdfatEntry::decode(raw);
    unsafe {
        LAST_REGS = [
            (e.sector_start & 0xFFFF) as u16,
            ((e.sector_start >> 16) & 0x1F) as u16,
            e.compressed_sectors as u16,
            e.uncompressed_sectors as u16,
            ((e.is_compressed as u16) << 1) | (e.is_used as u16),
        ];
    }
    e.sector_start
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_dblspace_revision() -> u32 {
    dblspace::DS_INTERNAL_REVISION as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_smartdrv_access(drive: u32, sector: u32, is_write: u32) -> u32 {
    unsafe { if SMARTDRV_STATE.access(drive as u8, sector, is_write != 0) { 1 } else { 0 } }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_smartdrv_stats(idx: u32) -> u32 {
    unsafe {
        match idx {
            0 => smartdrv::BAMBI_SIGNATURE as u32,
            1 => smartdrv::BAMBI_VERSION_DOS6 as u32,
            2 => SMARTDRV_STATE.hits,
            3 => SMARTDRV_STATE.misses,
            4 => SMARTDRV_STATE.dirty_count() as u32,
            _ => 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_smartdrv_commit_all() -> u32 {
    unsafe { SMARTDRV_STATE.commit_all() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_smartdrv_cache_drive(drive: u32, action: u32) -> u32 {
    unsafe { SMARTDRV_STATE.cache_drive(drive as u8, action as u8) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_memmaker_optimize(
    conv_total_paras: u32,
    reg_cnt: u32,
    mod_cnt: u32,
) -> u32 {
    let rc = (reg_cnt as usize).min(memmaker::MAX_REGIONS);
    let mc = (mod_cnt as usize).min(memmaker::MAX_MODULES);
    let mut regions = [0u16; memmaker::MAX_REGIONS];
    let mut mods = [0u16; memmaker::MAX_MODULES];
    let mut assigns = [-1i8; memmaker::MAX_MODULES];
    unsafe {
        for i in 0..rc {
            let off = i * 2;
            regions[i] = u16::from_le_bytes([IN_BUF[off], IN_BUF[off + 1]]);
        }
        let mbase = rc * 2;
        for i in 0..mc {
            let off = mbase + i * 2;
            mods[i] = u16::from_le_bytes([IN_BUF[off], IN_BUF[off + 1]]);
        }
        let res = memmaker::optimize_umb_layout(conv_total_paras, &regions[..rc], &mods[..mc], &mut assigns[..mc]);
        for i in 0..mc {
            OUT_BUF[i] = assigns[i] as u8;
        }
        LAST_REGS = [
            res.loaded_high_count,
            res.loaded_high_paras.min(0xFFFF) as u16,
            res.conv_used_paras.min(0xFFFF) as u16,
            res.conv_free_paras.min(0xFFFF) as u16,
            0,
        ];
        res.conv_free_paras
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_dosshell_add_task(len: u32) -> u32 {
    let n = (len as usize).min(IN_CAP);
    unsafe { SHELL_STATE.add_task(&IN_BUF[..n]).unwrap_or(0) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_dosshell_switch_next() -> u32 {
    unsafe { SHELL_STATE.switch_next().unwrap_or(0) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_dosshell_task_count() -> u32 {
    unsafe { SHELL_STATE.count() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_wildcard_match(pat_len: u32, text_len: u32) -> u32 {
    let pl = (pat_len as usize).min(IN_CAP);
    let tl = (text_len as usize).min(AUX_CAP);
    unsafe {
        if dosshell::wildcard_match(&IN_BUF[..pl], &AUX_BUF[..tl]) {
            1
        } else {
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_mouse_inject(x: i32, y: i32, buttons: u32) {
    unsafe { MOUSE_STATE.inject_event(x, y, buttons as u16) }
}

#[unsafe(no_mangle)]
pub extern "C" fn dos60_int33(ax: u32, bx: u32, cx: u32, dx: u32) -> u32 {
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
    fn kernel_true_version_and_umb_link() {
        let mut dos = kernel::Dos60State::new();
        dos.init();
        let (ax, _, _, _, cf) = dos.int21(0x3000, 0, 0, 0);
        assert!(!cf);
        assert_eq!(ax, 0x0006);
        let (_, bx, _, dx, cf) = dos.int21(0x3306, 0, 0, 0);
        assert!(!cf);
        assert_eq!(bx, 0x0006);
        assert_eq!((dx >> 8) as u8, kernel::DOS_LOC_HMA);
        // Enable UMB link + high-then-low strategy
        dos.int21(0x5803, 1, 0, 0);
        dos.int21(0x5801, kernel::STRAT_HIGH_THEN_LOW as u16, 0, 0);
        let (seg, _, _, _, cf) = dos.int21(0x4800, 0x0200, 0, 0);
        assert!(!cf);
        assert!(seg >= 0xC800);
    }

    #[test]
    fn himem_xms_and_emm386_ems() {
        let mut himem = himem::HimemState::new();
        himem.init(4096);
        let (ver, rev, hma) = himem.call(himem::XMM_GET_VERSION, 0);
        assert_eq!((ver, rev, hma), (0x0300, himem::HIMEM_INTERNAL_REV, 1));
        assert_eq!(himem.call(himem::XMM_REQUEST_HMA, 1024).0, 1);
        assert_eq!(himem.call(himem::XMM_REQUEST_HMA, 1024).1, himem::XMM_ERR_HMA_IN_USE as u16);
        assert_eq!(himem.call(himem::XMM_GLOBAL_ENABLE_A20, 0).0, 1);
        assert_eq!(himem.call(himem::XMM_QUERY_A20, 0).0, 1);
        let (ok, _, handle) = himem.call(himem::XMM_ALLOC_EMB, 512);
        assert_eq!(ok, 1);
        assert_eq!(himem.call(himem::XMM_QUERY_FREE_EXTMEM, 0).0, 3584);
        assert_eq!(himem.call(himem::XMM_LOCK_EMB, handle).0, 1);
        assert_eq!(himem.call(himem::XMM_FREE_EMB, handle).1, himem::XMM_ERR_HANDLE_LOCKED as u16);
        assert_eq!(himem.call(himem::XMM_UNLOCK_EMB, handle).0, 1);
        assert_eq!(himem.call(himem::XMM_FREE_EMB, handle).0, 1);

        let mut emm = emm386::Emm386State::new();
        emm.init(128);
        assert_eq!(emm.int67(0x4100, 0, 0).1, emm386::PAGE_FRAME_SEG);
        let (st, _, h) = emm.int67(0x4300, 16, 0);
        assert_eq!(st >> 8, 0);
        assert_eq!(emm.int67(0x4400, 0, h).0 >> 8, 0);
        assert_eq!(emm.int67(0x4600, 0, 0).0 & 0xFF, 0x40);
        assert_eq!(emm.int67(0x4500, 0, h).0 >> 8, 0);
    }

    #[test]
    fn dblspace_mrcf_and_mdfat_roundtrip() {
        let e = dblspace::MdfatEntry {
            sector_start: 12345,
            compressed_sectors: 5,
            uncompressed_sectors: 16,
            is_compressed: true,
            is_used: true,
        };
        assert_eq!(dblspace::MdfatEntry::decode(e.encode()), e);

        let sample = b"MS-DOS 6.00 DoubleSpace MRCF compression test! MS-DOS 6.00 DoubleSpace MRCF compression test! AAAAAAAAABBBBBBBBBCCCCCCCCC";
        let mut comp = [0u8; 512];
        let c_len = dblspace::mrcf_compress(sample, &mut comp).unwrap();
        assert!(c_len < sample.len(), "expected compression: {c_len} >= {}", sample.len());
        let mut decomp = [0u8; 512];
        let d_len = dblspace::mrcf_decompress(&comp[..c_len], &mut decomp).unwrap();
        assert_eq!(&decomp[..d_len], &sample[..]);
    }

    #[test]
    fn smartdrv_memmaker_dosshell_mouse() {
        let mut sd = smartdrv::SmartDrvState::new();
        sd.init(8, 8192);
        assert!(!sd.access(2, 10, false));
        assert!(sd.access(2, 10, false));
        assert!(sd.access(2, 10, true));
        assert_eq!(sd.dirty_count(), 1);
        assert_eq!(sd.commit_all(), 1);
        assert_eq!(sd.hits, 2);
        assert_eq!(sd.misses, 1);

        let mut assigns = [-1i8; 4];
        let res = memmaker::optimize_umb_layout(40000, &[1000, 2500], &[800, 1200, 900, 2000], &mut assigns);
        assert_eq!(res.loaded_high_count, 2);
        assert_eq!(res.loaded_high_paras, 2900);
        assert_eq!(res.conv_used_paras, 2000);

        let mut sh = dosshell::DosShellState::new();
        let t1 = sh.add_task(b"MS-DOS Editor").unwrap();
        let t2 = sh.add_task(b"QBasic").unwrap();
        assert_eq!(sh.count(), 2);
        assert_eq!(sh.switch_next(), Some(t1));
        assert!(sh.remove_task(t2));
        assert!(dosshell::wildcard_match(b"*.COM", b"command.com"));
        assert!(!dosshell::wildcard_match(b"*.EXE", b"command.com"));

        let mut m = mouse::MouseState::new();
        assert_eq!(m.int33(0x0024, 0, 0, 0).1, 0x0820);
        m.inject_event(250, 120, mouse::MOUSE_BUTTON_LEFT);
        assert_eq!(m.int33(0x0003, 0, 0, 0), (3, 1, 250, 120));
    }
}
