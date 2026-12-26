//! Standalone zero-import `no_std` Rust/WASM core for Windows 3.1 shell
//! (`public/vibedos-wasm/vibe-win31.wasm`).
//!
//! Grounded directly in the unpacked Windows 3.1 source tree (`/home/dev/src/NT3.1/WIN31/WIN31`):
//! - `grp`: PROGMAN `.GRP` (`PMCC`) `GROUPDEF` / `ITEMDEF` / `TAG` parser, zero-sum checksum, serializer
//!   (`CORE/SHELL/PROGMAN/PROGMAN.H`, `PMGSEG.C`)
//! - `ini`: `WIN.INI` / `SYSTEM.INI` read, int read, write/delete, and section/key enumeration
//!   (`CORE/KERNEL/UP.C`)
//! - `mdi`: MDI cascade, tile (vertical/horizontal/skip-disabled), arrange icons, focus/close,
//!   exact `FindNCHit` hit-testing, and classic VGA `SM_*` metrics
//!   (`CORE/USER/MDIWIN.C`, `WMNCHIT.C`, `CORE/INC/WINDOWS.H`)
//! - `chrome`: Authentic Windows 3.1 32bpp ABGR window, dialog, caption button, menu bar,
//!   push button, and scrollbar renderer (`#C0C0C0`, `#000080`, `#808080`, `#FFFFFF`, `#000000`)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

pub mod chrome;
pub mod grp;
pub mod ini;
pub mod mdi;

pub use chrome::*;
pub use grp::*;
pub use ini::*;
pub use mdi::*;

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN31_VERSION: u32 = 2;
const BUF_CAP: usize = 8192;
const META_CAP: usize = 512;
const OUT_CAP: usize = 8192;

static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut META_BUF: [u8; META_CAP] = [0; META_CAP];
static mut OUT_BUF: [u8; OUT_CAP] = [0; OUT_CAP];
static mut LAST_GRP: GrpHeader = GrpHeader {
    valid: 0,
    checksum: 0,
    group_len: 0,
    n_cmd_show: 0,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    icon_x: 0,
    icon_y: 0,
    p_name: 0,
    cx_icon: 0,
    cy_icon: 0,
    w_icon_format: 0,
    w_reserved: 0,
    item_count: 0,
    checksum_ok: 0,
};
static mut LAST_ITEM: GrpItemDef = GrpItemDef {
    x: 0,
    y: 0,
    i_icon: 0,
    cb_header: 0,
    cb_and_plane: 0,
    cb_xor_plane: 0,
    p_header: 0,
    p_and_plane: 0,
    p_xor_plane: 0,
    p_name: 0,
    p_command: 0,
    p_icon_path: 0,
};
static mut LAST_TAG: GrpTagRef = GrpTagRef {
    id: 0,
    item: 0,
    data_offset: 0,
    data_len: 0,
};
static mut MDI: MdiManager = MdiManager::new();
static mut CHROME_BUF: [u32; CHROME_MAX_W * CHROME_MAX_H] = [0; CHROME_MAX_W * CHROME_MAX_H];

// ---------------------------------------------------------------------------
// Core pointers & version
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)] pub extern "C" fn win31_version() -> u32 { WIN31_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn win31_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn win31_meta_ptr() -> *mut u8 { core::ptr::addr_of_mut!(META_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn win31_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn win31_grp_ptr() -> *const GrpHeader { core::ptr::addr_of!(LAST_GRP) }
#[unsafe(no_mangle)] pub extern "C" fn win31_item_ptr() -> *const GrpItemDef { core::ptr::addr_of!(LAST_ITEM) }
#[unsafe(no_mangle)] pub extern "C" fn win31_tag_ptr() -> *const GrpTagRef { core::ptr::addr_of!(LAST_TAG) }
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_ptr() -> *const MdiWin { unsafe { core::ptr::addr_of!(MDI.wins) as *const MdiWin } }
#[unsafe(no_mangle)] pub extern "C" fn win31_chrome_ptr() -> *mut u32 { core::ptr::addr_of_mut!(CHROME_BUF) as *mut u32 }

// ---------------------------------------------------------------------------
// PROGMAN .GRP (PMCC) exports
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn win31_parse_grp_header(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let g = parse_grp_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_GRP = g;
        g.valid
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_grp_checksum(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { grp_checksum(&(&*core::ptr::addr_of!(IN_BUF))[..n]) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_parse_grp_item(len: u32, index: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        if let Some(it) = parse_grp_item(&(&*core::ptr::addr_of!(IN_BUF))[..n], index as usize) {
            LAST_ITEM = it;
            1
        } else {
            LAST_ITEM = GrpItemDef::default();
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_find_grp_tag(len: u32, item: u32, id: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        if let Some(t) = find_grp_tag(&(&*core::ptr::addr_of!(IN_BUF))[..n], item as u16, id as u16) {
            LAST_TAG = t;
            1
        } else {
            LAST_TAG = GrpTagRef::default();
            0
        }
    }
}

/// Copies the ASCIIZ string at `offset` in `IN_BUF` to `OUT_BUF`. Returns byte length.
#[unsafe(no_mangle)]
pub extern "C" fn win31_grp_cstr(len: u32, offset: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = grp_cstr(&(&*core::ptr::addr_of!(IN_BUF))[..n], offset as usize);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let cp = s.len().min(out.len());
        out[..cp].copy_from_slice(&s[..cp]);
        cp as u32
    }
}

// ---------------------------------------------------------------------------
// WIN.INI / SYSTEM.INI exports
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn win31_ini_get(ini_len: u32, sec_len: u32, key_len: u32) -> i32 {
    let il = (ini_len as usize).min(BUF_CAP);
    let sl = (sec_len as usize).min(META_CAP);
    let kl = (key_len as usize).min(META_CAP - sl);
    unsafe {
        let ini = &(&*core::ptr::addr_of!(IN_BUF))[..il];
        let meta = &*core::ptr::addr_of!(META_BUF);
        if let Some(val) = ini_get(ini, &meta[..sl], &meta[sl..sl + kl]) {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = val.len().min(out.len());
            out[..n].copy_from_slice(&val[..n]);
            return n as i32;
        }
        -1
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_ini_get_int(ini_len: u32, sec_len: u32, key_len: u32, default: i32) -> i32 {
    let il = (ini_len as usize).min(BUF_CAP);
    let sl = (sec_len as usize).min(META_CAP);
    let kl = (key_len as usize).min(META_CAP - sl);
    unsafe {
        let ini = &(&*core::ptr::addr_of!(IN_BUF))[..il];
        let meta = &*core::ptr::addr_of!(META_BUF);
        ini_get_int(ini, &meta[..sl], &meta[sl..sl + kl], default)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_ini_enum_sections(ini_len: u32) -> u32 {
    let il = (ini_len as usize).min(BUF_CAP);
    unsafe {
        let ini = &(&*core::ptr::addr_of!(IN_BUF))[..il];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        ini_enum_sections(ini, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win31_ini_enum_keys(ini_len: u32, sec_len: u32) -> u32 {
    let il = (ini_len as usize).min(BUF_CAP);
    let sl = (sec_len as usize).min(META_CAP);
    unsafe {
        let ini = &(&*core::ptr::addr_of!(IN_BUF))[..il];
        let meta = &*core::ptr::addr_of!(META_BUF);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        ini_enum_keys(ini, &meta[..sl], out) as u32
    }
}

/// Writes/updates/deletes a key or section.
/// `key_len == -1` deletes the whole section; `val_len == -1` deletes the key.
/// Returns new INI byte length in `OUT_BUF`, or `-1` on failure.
#[unsafe(no_mangle)]
pub extern "C" fn win31_ini_set(ini_len: u32, sec_len: u32, key_len: i32, val_len: i32) -> i32 {
    let il = (ini_len as usize).min(BUF_CAP);
    let sl = (sec_len as usize).min(META_CAP);
    unsafe {
        let ini = &(&*core::ptr::addr_of!(IN_BUF))[..il];
        let meta = &*core::ptr::addr_of!(META_BUF);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let sec = &meta[..sl];
        let key = if key_len < 0 {
            None
        } else {
            let kl = (key_len as usize).min(META_CAP - sl);
            Some(&meta[sl..sl + kl])
        };
        let val = if key.is_none() || val_len < 0 {
            None
        } else {
            let kl = key_len as usize;
            let vl = (val_len as usize).min(META_CAP - sl - kl);
            Some(&meta[sl + kl..sl + kl + vl])
        };
        match ini_set(ini, out, sec, key, val) {
            Some(n) => n as i32,
            None => -1,
        }
    }
}

// ---------------------------------------------------------------------------
// MDI layout, hit-testing, and system metrics exports
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_reset() { unsafe { *core::ptr::addr_of_mut!(MDI) = MdiManager::new(); } }
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_count() -> u32 { unsafe { (*core::ptr::addr_of!(MDI)).count as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_add(id: u32, x: i32, y: i32, w: i32, h: i32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(MDI)).add(id, x, y, w, h) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_set_flags(id: u32, flags: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(MDI)).set_flags(id, flags) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_focus(id: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(MDI)).focus(id) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_close(id: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(MDI)).close(id) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_cascade(sx: i32, sy: i32, step: i32, w: i32, h: i32) {
    unsafe { (*core::ptr::addr_of_mut!(MDI)).cascade(sx, sy, step, w, h); }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_cascade_win31(cw: i32, ch: i32, dy_icons: i32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(MDI)).cascade_win31(cw, ch, dy_icons) }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_tile(cw: i32, ch: i32, flags: u32, dy_icons: i32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(MDI)).tile(cw, ch, flags, dy_icons) }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_mdi_arrange_icons(cw: i32, ch: i32, sx: i32, sy: i32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(MDI)).arrange_icons(cw, ch, sx, sy) }
}
#[unsafe(no_mangle)] pub extern "C" fn win31_find_nc_hit(style: u32, wx: i32, wy: i32, ww: i32, wh: i32, px: i32, py: i32) -> i32 {
    find_nc_hit(style, wx, wy, ww, wh, px, py)
}
#[unsafe(no_mangle)] pub extern "C" fn win31_get_system_metric(index: u32) -> i32 {
    get_system_metric(index)
}

// ---------------------------------------------------------------------------
// Classic Windows 3.1 chrome renderers
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)] pub extern "C" fn win31_render_window(w: u32, h: u32, active: u32) -> u32 {
    unsafe { render_win31_window_rgba(&mut *core::ptr::addr_of_mut!(CHROME_BUF), w as usize, h as usize, active != 0); }
    w.min(CHROME_MAX_W as u32) * h.min(CHROME_MAX_H as u32)
}
#[unsafe(no_mangle)] pub extern "C" fn win31_render_window_ex(w: u32, h: u32, style: u32, active: u32) -> u32 {
    unsafe { render_win31_window_ex_rgba(&mut *core::ptr::addr_of_mut!(CHROME_BUF), w as usize, h as usize, style, active != 0); }
    w.min(CHROME_MAX_W as u32) * h.min(CHROME_MAX_H as u32)
}
#[unsafe(no_mangle)] pub extern "C" fn win31_render_button(w: u32, h: u32, pressed: u32, default_btn: u32) -> u32 {
    unsafe { render_win31_button_rgba(&mut *core::ptr::addr_of_mut!(CHROME_BUF), w as usize, h as usize, pressed != 0, default_btn != 0); }
    w.min(CHROME_MAX_W as u32) * h.min(CHROME_MAX_H as u32)
}
#[unsafe(no_mangle)] pub extern "C" fn win31_render_scrollbar(w: u32, h: u32, vertical: u32, thumb_pos: u32, thumb_size: u32) -> u32 {
    let cw = (w as usize).min(CHROME_MAX_W);
    let ch = (h as usize).min(CHROME_MAX_H);
    unsafe { draw_scrollbar_at(&mut *core::ptr::addr_of_mut!(CHROME_BUF), cw, ch, 0, 0, cw, ch, vertical != 0, thumb_pos as usize, thumb_size as usize); }
    (cw * ch) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grp_roundtrip_items_tags_and_checksum() {
        let mut buf = [0u8; 512];
        let hdr = GrpHeader {
            n_cmd_show: 1,
            left: 10,
            top: 20,
            right: 400,
            bottom: 300,
            icon_x: 0,
            icon_y: 0,
            cx_icon: 32,
            cy_icon: 32,
            w_icon_format: 0x0401,
            ..GrpHeader::default()
        };
        let items = [
            GrpSerializeItem {
                x: 42,
                y: 8,
                i_icon: 0,
                name: b"File Manager",
                command: b"WINFILE.EXE",
                icon_path: b"WINFILE.EXE",
                app_dir: b"C:\\WINDOWS",
                hotkey: 0x0046,
                minimize: false,
            },
            GrpSerializeItem {
                x: 117,
                y: 8,
                i_icon: 1,
                name: b"Notepad",
                command: b"NOTEPAD.EXE",
                icon_path: b"NOTEPAD.EXE",
                app_dir: b"",
                hotkey: 0,
                minimize: true,
            },
        ];
        let n = serialize_grp(&mut buf, b"Main", &hdr, &items);
        assert!(n > 0);
        let data = &buf[..n];
        assert_eq!(grp_checksum(data), 0);

        let parsed = parse_grp_header(data);
        assert_eq!(parsed.valid, 1);
        assert_eq!(parsed.checksum_ok, 1);
        assert_eq!(parsed.item_count, 2);
        assert_eq!(grp_cstr(data, parsed.p_name as usize), b"Main");

        let it0 = parse_grp_item(data, 0).unwrap();
        assert_eq!((it0.x, it0.y), (42, 8));
        assert_eq!(grp_cstr(data, it0.p_name as usize), b"File Manager");
        assert_eq!(grp_cstr(data, it0.p_command as usize), b"WINFILE.EXE");

        let tag_dir = find_grp_tag(data, 0, ID_APPLICATIONDIR).unwrap();
        assert_eq!(
            &data[tag_dir.data_offset as usize..tag_dir.data_offset as usize + tag_dir.data_len as usize - 1],
            b"C:\\WINDOWS"
        );
        let tag_hk = find_grp_tag(data, 0, ID_HOTKEY).unwrap();
        assert_eq!(rd_u16(data, tag_hk.data_offset as usize), 0x0046);
        assert!(find_grp_tag(data, 1, ID_MINIMIZE).is_some());
    }

    #[test]
    fn ini_read_int_enum_and_write() {
        let ini = b"[windows]\r\nshell=progman.exe\r\nDoubleClickSpeed=452\r\nload=\r\n[boot]\r\ndisplay.drv=vga.drv\r\n";
        assert_eq!(ini_get(ini, b"Windows", b"shell"), Some(b"progman.exe".as_slice()));
        assert_eq!(ini_get_int(ini, b"windows", b"doubleclickspeed", 0), 452);

        let mut out = [0u8; 256];
        let sn = ini_enum_sections(ini, &mut out);
        assert_eq!(&out[..sn], b"windows\0boot\0\0");

        let kn = ini_enum_keys(ini, b"WINDOWS", &mut out);
        assert_eq!(&out[..kn], b"shell\0DoubleClickSpeed\0load\0\0");

        // Replace key
        let wl = ini_set(ini, &mut out, b"windows", Some(b"shell"), Some(b"winfile.exe")).unwrap();
        assert_eq!(ini_get(&out[..wl], b"windows", b"shell"), Some(b"winfile.exe".as_slice()));

        // Add new section & key
        let mut out2 = [0u8; 256];
        let wl2 = ini_set(&out[..wl], &mut out2, b"Colors", Some(b"Background"), Some(b"0 128 128")).unwrap();
        assert_eq!(ini_get(&out2[..wl2], b"colors", b"background"), Some(b"0 128 128".as_slice()));

        // Delete key
        let mut out3 = [0u8; 256];
        let wl3 = ini_set(&out2[..wl2], &mut out3, b"windows", Some(b"load"), None).unwrap();
        assert_eq!(ini_get(&out3[..wl3], b"windows", b"load"), None);

        // Delete section
        let mut out4 = [0u8; 256];
        let wl4 = ini_set(&out3[..wl3], &mut out4, b"boot", None, None).unwrap();
        assert_eq!(ini_get(&out4[..wl4], b"boot", b"display.drv"), None);
    }

    #[test]
    fn mdi_layout_hit_test_and_chrome() {
        let mut mdi = MdiManager::new();
        assert!(mdi.add(1, 0, 0, 200, 150));
        assert!(mdi.add(2, 0, 0, 200, 150));
        assert!(mdi.add(3, 0, 0, 200, 150));
        assert!(mdi.add(4, 0, 0, 200, 150));

        // Tile 4 windows on 400x300 -> 2x2 grid of 200x150
        assert_eq!(mdi.tile(400, 300, MDITILE_VERTICAL, 0), 4);
        assert_eq!((mdi.wins[0].x, mdi.wins[0].y, mdi.wins[0].w, mdi.wins[0].h), (0, 0, 200, 150));
        assert_eq!((mdi.wins[3].x, mdi.wins[3].y, mdi.wins[3].w, mdi.wins[3].h), (200, 150, 200, 150));

        // Win3.1 cascade
        assert_eq!(mdi.cascade_win31(400, 300, 0), 4);
        assert_eq!((mdi.wins[1].x, mdi.wins[1].y), (SM_CXFRAME + SM_CXSIZE, SM_CYFRAME + SM_CYSIZE));

        // Arrange minimized icons
        mdi.set_flags(4, WF_DEFAULT_MDI | WF_MINIMIZED);
        assert_eq!(mdi.arrange_icons(400, 300, 75, 75), 1);
        assert_eq!((mdi.wins[3].x, mdi.wins[3].y), (0, 225));

        // Focus & close
        assert!(mdi.focus(1));
        assert_eq!(mdi.wins[0].active, 1);
        assert!(mdi.close(1));
        assert_eq!(mdi.count, 3);

        // Non-client hit-testing
        let style = WF_DEFAULT_MDI | WF_MENU | WF_HSCROLL | WF_VSCROLL;
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 0, 0), HTTOPLEFT);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 150, 10), HTCAPTION);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 10, 10), HTSYSMENU);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 290, 10), HTZOOM);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 270, 10), HTREDUCE);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 100, 28), HTMENU);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 100, 100), HTCLIENT);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 290, 100), HTVSCROLL);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 100, 190), HTHSCROLL);
        assert_eq!(find_nc_hit(style, 0, 0, 300, 200, 290, 190), HTGROWBOX);

        // Chrome rendering
        let mut px = [0u32; 320 * 200];
        render_win31_window_rgba(&mut px, 320, 200, true);
        assert_eq!(px[0], C_BLACK);
        assert_eq!(px[10 * 320 + 20], C_NAVY);

        render_win31_window_ex_rgba(&mut px, 320, 200, style, true);
        assert_eq!(px[0], C_BLACK);
        assert_eq!(px[10 * 320 + 80], C_NAVY);
    }
}
