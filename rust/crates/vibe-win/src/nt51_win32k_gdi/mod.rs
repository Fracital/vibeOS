#![forbid(unsafe_code)]

//! Wave 214: Independent 1:1 Rust NT 5.1 Win32k GDI and User core.
//!
//! Built `#![no_std]`-compatible (`core` + `alloc` only, zero `std::` imports)
//! and `#![forbid(unsafe_code)]`.
//!
//! Submodules:
//! - [`rgnobj`]: Scanline-span `RgnObj` region engine (`NULLREGION`, `SIMPLEREGION`,
//!   `COMPLEXREGION`), `combine_rgn` (`RGN_AND`, `RGN_OR`, `RGN_XOR`, `RGN_DIFF`,
//!   `RGN_COPY`), `pt_in_region`, `rect_in_region`, `offset_rgn`, and `get_rgn_box`.
//! - [`rop3_blt`]: Full 256-entry ROP3 boolean evaluator (`eval_rop3`), region-clipped
//!   `bit_blt`, `bit_blt_self`, `pat_blt`, `stretch_blt`, and Porter-Duff `alpha_blend`
//!   (`AC_SRC_OVER` + `SourceConstantAlpha` + `AC_SRC_ALPHA`).
//! - [`winmgr`]: Window manager (`create_window_ex`, `destroy_window`, `set_window_pos`
//!   with Z-order bands), parent/child visible clipping regions (`calc_vis_rgn`),
//!   `invalidate_rect` / `validate_rect` / `begin_paint` / `end_paint`, message queue
//!   priority (`QS_SENDMESSAGE` -> `QS_POSTMESSAGE` -> `QS_PAINT` -> `QS_TIMER`), and
//!   `set_focus` / `set_active_window` / `set_capture`.

extern crate alloc;

pub mod rgnobj;
pub mod rop3_blt;
pub mod winmgr;

pub use rgnobj::{
    COMPLEXREGION, CombineMode, ERROR, MAX_REGION_COORD, MIN_REGION_COORD, NULLREGION, PointL,
    REGION_POINT_INSIDE, REGION_POINT_OUTSIDE, REGION_RECT_INTERSECT, REGION_RECT_OUTSIDE,
    RGN_AND, RGN_COPY, RGN_DIFF, RGN_OR, RGN_XOR, RectL, RegionError, RgnComplexity, RgnObj,
    SIMPLEREGION, Scan, Span,
};
pub use rop3_blt::{
    AC_SRC_ALPHA, AC_SRC_OVER, BLACKNESS, BlendFunction, Brush, DSTINVERT, MERGECOPY, MERGEPAINT,
    NOTSRCCOPY, NOTSRCERASE, PATCOPY, PATINVERT, PATPAINT, ROP3_BLACKNESS, ROP3_DSTINVERT,
    ROP3_MERGECOPY, ROP3_MERGEPAINT, ROP3_NOTSRCCOPY, ROP3_NOTSRCERASE, ROP3_PATCOPY,
    ROP3_PATINVERT, ROP3_PATPAINT, ROP3_SRCAND, ROP3_SRCCOPY, ROP3_SRCERASE, ROP3_SRCINVERT,
    ROP3_SRCPAINT, ROP3_WHITENESS, SRCAND, SRCCOPY, SRCERASE, SRCINVERT, SRCPAINT, Surface,
    WHITENESS, alpha_blend, alpha_blend_pixel, bit_blt, bit_blt_self, eval_rop3, pat_blt,
    rop3_code_to_index, rop3_needs_dst, rop3_needs_pat, rop3_needs_src, stretch_blt,
};
pub use winmgr::{
    CreateWindowParams, HWND_DESKTOP, Hwnd, HwndInsertAfter, Msg, PM_NOREMOVE, PM_REMOVE,
    PaintStruct, QS_ALLINPUT, QS_KEY, QS_MOUSEBUTTON, QS_MOUSEMOVE, QS_PAINT, QS_POSTMESSAGE,
    QS_SENDMESSAGE, QS_TIMER, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOREDRAW,
    SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, TimerEntry, WA_ACTIVE, WA_INACTIVE, WM_ACTIVATE,
    WM_CAPTURECHANGED, WM_CLOSE, WM_CREATE, WM_DESTROY, WM_ERASEBKGND, WM_KILLFOCUS, WM_MOVE,
    WM_NCPAINT, WM_NULL, WM_PAINT, WM_QUIT, WM_SETFOCUS, WM_SHOWWINDOW, WM_SIZE, WM_TIMER,
    WM_USER, WM_WINDOWPOSCHANGED, WS_BORDER, WS_CAPTION, WS_CHILD, WS_CLIPCHILDREN,
    WS_CLIPSIBLINGS, WS_DISABLED, WS_EX_TOPMOST, WS_OVERLAPPED, WS_POPUP, WS_VISIBLE,
    WindowManager, WindowRecord, WinMgrError,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn end_to_end_window_visrgn_clips_rop3_blt() {
        let mut wm = WindowManager::new(16, 16);
        let back = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "Back", WS_VISIBLE, 0, 0, 12, 12,
            ))
            .unwrap();
        let front = wm
            .create_window_ex(CreateWindowParams::new(
                "App", "Front", WS_VISIBLE, 4, 4, 8, 8,
            ))
            .unwrap();

        let mut fb = Surface::filled(16, 16, 0xFF00_0000);

        // Draw front window in blue.
        let vis_front = wm.calc_vis_rgn(front, true);
        assert!(pat_blt(
            &mut fb,
            RectL::new(4, 4, 12, 12),
            &Brush::Solid(0xFF00_00FF),
            ROP3_PATCOPY,
            Some(&vis_front),
        ));

        // Draw back window in red clipped by its CalcVisRgn (must not overwrite front!).
        let vis_back = wm.calc_vis_rgn(back, true);
        assert!(pat_blt(
            &mut fb,
            RectL::new(0, 0, 12, 12),
            &Brush::Solid(0xFFFF_0000),
            ROP3_PATCOPY,
            Some(&vis_back),
        ));

        // Exposed back pixel is red; occluded front pixel stays blue; desktop stays black.
        assert_eq!(fb.get_pixel(1, 1), Some(0xFFFF_0000));
        assert_eq!(fb.get_pixel(6, 6), Some(0xFF00_00FF));
        assert_eq!(fb.get_pixel(14, 14), Some(0xFF00_0000));
    }
}
