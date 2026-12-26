//! Standalone zero-import WASM crate bundling MS-DOS 3.30 & 6.00 interactive apps
//! and extra drivers:
//! - `edit_qbasic`: `EDIT.COM` / `QBASIC` line buffer & BASIC tokenizer
//! - `dosshell`: `DOSSHELL` directory entry sorter & `DOSSHELL.INI` parser
//! - `defrag`: `DEFRAG` FAT12/FAT16 cluster map analyzer & compaction planner
//! - `scandisk`: `SCANDISK` / `CHKDSK` FAT chain integrity checker
//! - `ansi`: `ANSI.SYS` VT/ANSI escape sequence parser & 80x25 screen buffer
//! - `mscdex`: `MSCDEX` ISO 9660 CD-ROM driver core & `INT 2Fh` multiplex

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod ansi;
pub mod defrag;
pub mod dosshell;
pub mod edit_qbasic;
pub mod mscdex;
pub mod scandisk;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const DOS_UTILS_VERSION: u32 = 1;

const IN_CAP: usize = 16384;
const OUT_CAP: usize = 16384;
const AUX_CAP: usize = 1024;

static mut IN_BUF: [u8; IN_CAP] = [0; IN_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut AUX_BUF: [u8; AUX_CAP] = [0; AUX_CAP];

static mut EDIT_BUF: edit_qbasic::EditBuffer = edit_qbasic::EditBuffer::new();
static mut ANSI_STATE: ansi::AnsiState = ansi::AnsiState::new();
static mut LAST_DEFRAG: defrag::DefragStats = defrag::DefragStats::empty();
static mut LAST_SCAN: scandisk::ScanResult = scandisk::ScanResult::empty();
static mut SCAN_SEEN: [u8; scandisk::MAX_TRACKED_CLUSTERS] = [0; scandisk::MAX_TRACKED_CLUSTERS];
static mut LAST_PVD: mscdex::IsoPvd = mscdex::IsoPvd::empty();

#[unsafe(no_mangle)]
pub extern "C" fn dos_utils_version() -> u32 {
    DOS_UTILS_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn dos_utils_in_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IN_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn dos_utils_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn dos_utils_aux_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(AUX_BUF) as *mut u8
}

// --- EDIT.COM / QBASIC ---

#[unsafe(no_mangle)]
pub extern "C" fn edit_reset() {
    unsafe { (*core::ptr::addr_of_mut!(EDIT_BUF)).reset() };
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_load_text(in_len: u32) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let src = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        (*core::ptr::addr_of_mut!(EDIT_BUF)).load_text(src) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_insert_char(ch: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(EDIT_BUF)).insert_char((ch & 0xff) as u8) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_backspace() -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(EDIT_BUF)).backspace() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_delete_line() -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(EDIT_BUF)).delete_line() as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_move_cursor(d_line: i32, d_col: i32) {
    unsafe { (*core::ptr::addr_of_mut!(EDIT_BUF)).move_cursor(d_line, d_col) };
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_num_lines() -> u32 {
    unsafe { (*core::ptr::addr_of!(EDIT_BUF)).num_lines as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_cur_line() -> u32 {
    unsafe { (*core::ptr::addr_of!(EDIT_BUF)).cur_line as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_cur_col() -> u32 {
    unsafe { (*core::ptr::addr_of!(EDIT_BUF)).cur_col as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn edit_export_text() -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        (*core::ptr::addr_of!(EDIT_BUF)).export_text(out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn qbasic_tokenize_line(in_len: u32) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let src = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        edit_qbasic::qbasic_tokenize_line(src, out) as u32
    }
}

// --- DOSSHELL ---

#[unsafe(no_mangle)]
pub extern "C" fn dosshell_sort_entries(
    in_len: u32,
    sort_key: u32,
    descending: u32,
    dirs_first: u32,
) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let entries = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        dosshell::dosshell_sort_entries(
            entries,
            (sort_key & 0xff) as u8,
            descending != 0,
            dirs_first != 0,
            out,
        ) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dosshell_ini_get(ini_len: u32, sec_len: u32, key_len: u32) -> i32 {
    let n = (ini_len as usize).min(IN_CAP);
    let sl = (sec_len as usize).min(AUX_CAP);
    let kl = (key_len as usize).min(AUX_CAP.saturating_sub(sl));
    unsafe {
        let ini = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let aux = &*core::ptr::addr_of!(AUX_BUF);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        dosshell::dosshell_ini_get(ini, &aux[..sl], &aux[sl..sl + kl], out)
    }
}

// --- DEFRAG ---

#[unsafe(no_mangle)]
pub extern "C" fn defrag_analyze(fat_len: u32, num_clusters: u32, is_fat16: u32) -> u32 {
    let n = (fat_len as usize).min(IN_CAP);
    unsafe {
        let fat = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let stats = defrag::defrag_analyze(fat, num_clusters, is_fat16 != 0, out);
        let bp = stats.frag_basis_points;
        *core::ptr::addr_of_mut!(LAST_DEFRAG) = stats;
        bp
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn defrag_free_clusters() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_DEFRAG)).free_clusters }
}

#[unsafe(no_mangle)]
pub extern "C" fn defrag_used_clusters() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_DEFRAG)).used_clusters }
}

#[unsafe(no_mangle)]
pub extern "C" fn defrag_bad_clusters() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_DEFRAG)).bad_clusters }
}

#[unsafe(no_mangle)]
pub extern "C" fn defrag_fragmented_links() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_DEFRAG)).fragmented_links }
}

#[unsafe(no_mangle)]
pub extern "C" fn defrag_plan_compact(fat_len: u32, num_clusters: u32, is_fat16: u32) -> u32 {
    let n = (fat_len as usize).min(IN_CAP);
    unsafe {
        let fat = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        defrag::defrag_plan_compact(fat, num_clusters, is_fat16 != 0, out) as u32
    }
}

// --- SCANDISK ---

#[unsafe(no_mangle)]
pub extern "C" fn scandisk_check_fat(
    fat_len: u32,
    num_clusters: u32,
    is_fat16: u32,
    heads_len: u32,
) -> u32 {
    let n = (fat_len as usize).min(IN_CAP);
    let hn = (heads_len as usize).min(AUX_CAP);
    unsafe {
        let fat = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let heads = &(&*core::ptr::addr_of!(AUX_BUF))[..hn];
        let seen = &mut *core::ptr::addr_of_mut!(SCAN_SEEN);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let res = scandisk::scandisk_check_fat(fat, num_clusters, is_fat16 != 0, heads, seen, out);
        let lost = res.lost_chains;
        *core::ptr::addr_of_mut!(LAST_SCAN) = res;
        lost
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn scandisk_cross_linked() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_SCAN)).cross_linked }
}

#[unsafe(no_mangle)]
pub extern "C" fn scandisk_cycles() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_SCAN)).cycles }
}

#[unsafe(no_mangle)]
pub extern "C" fn scandisk_bad_links() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_SCAN)).bad_links }
}

#[unsafe(no_mangle)]
pub extern "C" fn scandisk_orphan_clusters() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_SCAN)).orphan_clusters }
}

// --- ANSI.SYS ---

#[unsafe(no_mangle)]
pub extern "C" fn ansi_reset() {
    unsafe { (*core::ptr::addr_of_mut!(ANSI_STATE)).reset() };
}

#[unsafe(no_mangle)]
pub extern "C" fn ansi_feed(in_len: u32) {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let data = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        (*core::ptr::addr_of_mut!(ANSI_STATE)).feed(data);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ansi_cursor_row() -> u32 {
    unsafe { (*core::ptr::addr_of!(ANSI_STATE)).row as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ansi_cursor_col() -> u32 {
    unsafe { (*core::ptr::addr_of!(ANSI_STATE)).col as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ansi_attr() -> u32 {
    unsafe { (*core::ptr::addr_of!(ANSI_STATE)).attr as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ansi_cell(row: u32, col: u32) -> u32 {
    if row as usize >= ansi::ANSI_ROWS || col as usize >= ansi::ANSI_COLS {
        return 0;
    }
    unsafe {
        (*core::ptr::addr_of!(ANSI_STATE)).cells[row as usize * ansi::ANSI_COLS + col as usize]
            as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ansi_dsr_requests() -> u32 {
    unsafe { (*core::ptr::addr_of!(ANSI_STATE)).dsr_requests }
}

#[unsafe(no_mangle)]
pub extern "C" fn ansi_format_cpr() -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        (*core::ptr::addr_of!(ANSI_STATE)).format_cpr(out) as u32
    }
}

// --- MSCDEX ISO9660 ---

#[unsafe(no_mangle)]
pub extern "C" fn mscdex_parse_pvd(in_len: u32) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let sector = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let pvd = &mut *core::ptr::addr_of_mut!(LAST_PVD);
        let ok = mscdex::mscdex_parse_pvd(sector, pvd);
        if ok {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let mut i = 0usize;
            while i < 32 {
                out[i] = pvd.volume_id[i];
                i += 1;
            }
        }
        ok as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mscdex_pvd_root_lba() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_PVD)).root_extent_lba }
}

#[unsafe(no_mangle)]
pub extern "C" fn mscdex_pvd_root_len() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_PVD)).root_data_len }
}

#[unsafe(no_mangle)]
pub extern "C" fn mscdex_pvd_volume_space() -> u32 {
    unsafe { (*core::ptr::addr_of!(LAST_PVD)).volume_space_size }
}

#[unsafe(no_mangle)]
pub extern "C" fn mscdex_list_dir(in_len: u32) -> u32 {
    let n = (in_len as usize).min(IN_CAP);
    unsafe {
        let sector = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        mscdex::mscdex_list_dir(sector, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mscdex_int2f(ax: u32, cx: u32, drive_count: u32, first_drive: u32) -> u32 {
    mscdex::mscdex_int2f(ax as u16, cx as u16, drive_count as u16, first_drive as u16)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_and_qbasic_roundtrip() {
        let mut ed = edit_qbasic::EditBuffer::new();
        assert_eq!(ed.load_text(b"PRINT \"HI\"\r\nEND"), 2);
        ed.move_cursor(1, 3);
        assert!(ed.insert_char(b'!'));
        let mut out = [0u8; 64];
        let n = ed.export_text(&mut out);
        assert_eq!(&out[..n], b"PRINT \"HI\"\nEND!");
        assert!(ed.backspace());
        let n2 = ed.export_text(&mut out);
        assert_eq!(&out[..n2], b"PRINT \"HI\"\nEND");

        let mut toks = [0u8; 64];
        let tc = edit_qbasic::qbasic_tokenize_line(b"FOR I = 1 TO 10 ' loop", &mut toks);
        assert_eq!(tc, 7);
        assert_eq!(toks[0], edit_qbasic::TOK_KEYWORD); // FOR
        assert_eq!(toks[4], edit_qbasic::TOK_IDENT); // I
        assert_eq!(toks[8], edit_qbasic::TOK_OPERATOR); // =
        assert_eq!(toks[12], edit_qbasic::TOK_NUMBER); // 1
    }

    #[test]
    fn dosshell_sort_and_ini() {
        let mut entries = [0u8; 32 * 3];
        // Entry 0: ZEBRA.TXT file
        entries[0..11].copy_from_slice(b"ZEBRA   TXT");
        entries[28..32].copy_from_slice(&100u32.to_le_bytes());
        // Entry 1: ALPHA.BAS file
        entries[32..43].copy_from_slice(b"ALPHA   BAS");
        entries[32 + 28..32 + 32].copy_from_slice(&500u32.to_le_bytes());
        // Entry 2: TOOLS subdir
        entries[64..75].copy_from_slice(b"TOOLS      ");
        entries[64 + 11] = dosshell::ATTR_SUBDIR;

        let mut out = [0u8; 16];
        let n = dosshell::dosshell_sort_entries(&entries, dosshell::SORT_NAME, false, true, &mut out);
        assert_eq!(n, 3);
        let i0 = u16::from_le_bytes([out[0], out[1]]);
        let i1 = u16::from_le_bytes([out[2], out[3]]);
        let i2 = u16::from_le_bytes([out[4], out[5]]);
        assert_eq!((i0, i1, i2), (2, 1, 0));

        let ini = b"[shell]\r\nvideo = ega\r\ncolors = ocean\r\n";
        let mut val = [0u8; 32];
        let vn = dosshell::dosshell_ini_get(ini, b"SHELL", b"colors", &mut val);
        assert_eq!(vn, 5);
        assert_eq!(&val[..5], b"ocean");
    }

    #[test]
    fn defrag_and_scandisk_fat16() {
        let mut fat = [0u8; 20]; // 10 entries: 0..9
        let set = |f: &mut [u8], c: usize, v: u16| {
            let b = v.to_le_bytes();
            f[c * 2] = b[0];
            f[c * 2 + 1] = b[1];
        };
        set(&mut fat, 0, 0xfff8);
        set(&mut fat, 1, 0xffff);
        set(&mut fat, 2, 5); // fragmented link: 2 -> 5
        set(&mut fat, 3, 0); // free
        set(&mut fat, 4, 0xfff7); // bad
        set(&mut fat, 5, 0xffff); // eof
        set(&mut fat, 6, 7); // orphan chain 6 -> 7 -> EOF
        set(&mut fat, 7, 0xffff);

        let mut map = [0u8; 16];
        let stats = defrag::defrag_analyze(&fat, 6, true, &mut map);
        assert_eq!(stats.free_clusters, 1);
        assert_eq!(stats.bad_clusters, 1);
        assert_eq!(stats.fragmented_links, 1);
        assert_eq!(map[0], defrag::CLUSTER_USED_FRAG);
        assert_eq!(map[1], defrag::CLUSTER_FREE);
        assert_eq!(map[2], defrag::CLUSTER_BAD);
        assert_eq!(map[3], defrag::CLUSTER_EOF);

        let mut moves = [0u8; 16];
        let mc = defrag::defrag_plan_compact(&fat, 6, true, &mut moves);
        assert!(mc >= 1);

        let heads = 2u16.to_le_bytes();
        let mut seen = [0u8; scandisk::MAX_TRACKED_CLUSTERS];
        let mut orphans = [0u8; 16];
        let scan = scandisk::scandisk_check_fat(&fat, 6, true, &heads, &mut seen, &mut orphans);
        assert_eq!(scan.lost_chains, 1);
        assert_eq!(scan.orphan_clusters, 2);
        assert_eq!(scan.bad_clusters, 1);
        assert_eq!(u16::from_le_bytes([orphans[0], orphans[1]]), 6);
    }

    #[test]
    fn ansi_escape_and_c02_clamp() {
        let mut st = ansi::AnsiState::new();
        st.feed(b"\x1b[2J\x1b[25;3H\x1b[5B\x1b[1;31mX");
        assert_eq!(st.row, 24);
        assert_eq!(st.col, 3);
        let cell = st.cells[24 * ansi::ANSI_COLS + 2];
        assert_eq!(cell & 0xff, b'X' as u16);
        assert_eq!((cell >> 8) as u8, 0x0c); // bright red
        let mut cpr = [0u8; 16];
        let n = st.format_cpr(&mut cpr);
        assert_eq!(&cpr[..n], b"\x1b[25;4R");
    }

    #[test]
    fn mscdex_pvd_and_dir() {
        let mut pvd = [0u8; 2048];
        pvd[0] = 1;
        pvd[1..6].copy_from_slice(b"CD001");
        pvd[6] = 1;
        pvd[40..47].copy_from_slice(b"VIBE_CD");
        pvd[80..84].copy_from_slice(&1234u32.to_le_bytes());
        pvd[128..130].copy_from_slice(&2048u16.to_le_bytes());
        pvd[156 + 2..156 + 6].copy_from_slice(&18u32.to_le_bytes());
        pvd[156 + 10..156 + 14].copy_from_slice(&2048u32.to_le_bytes());

        let mut parsed = mscdex::IsoPvd::empty();
        assert!(mscdex::mscdex_parse_pvd(&pvd, &mut parsed));
        assert_eq!(parsed.volume_space_size, 1234);
        assert_eq!(parsed.root_extent_lba, 18);
        assert_eq!(mscdex::mscdex_int2f(0x1500, 0, 1, 3), (3 << 16) | 1);
        assert_eq!(mscdex::mscdex_int2f(0x150B, 3, 1, 3), mscdex::MSCDEX_DRIVE_CHECK_SIG);
        assert_eq!(mscdex::mscdex_int2f(0x150C, 0, 1, 3), mscdex::MSCDEX_VERSION_BCD);

        let mut dir = [0u8; 2048];
        let name = b"README.TXT;1";
        dir[0] = (33 + name.len()) as u8;
        dir[2..6].copy_from_slice(&25u32.to_le_bytes());
        dir[10..14].copy_from_slice(&4096u32.to_le_bytes());
        dir[32] = name.len() as u8;
        dir[33..33 + name.len()].copy_from_slice(name);
        let mut out = [0u8; 128];
        assert_eq!(mscdex::mscdex_list_dir(&dir, &mut out), 1);
        assert_eq!(u32::from_le_bytes([out[0], out[1], out[2], out[3]]), 25);
        assert_eq!(u32::from_le_bytes([out[4], out[5], out[6], out[7]]), 4096);
        assert_eq!(&out[10..10 + name.len()], name);
    }
}
