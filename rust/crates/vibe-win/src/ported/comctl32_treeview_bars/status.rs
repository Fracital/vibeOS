#![forbid(unsafe_code)]

//! 1:1 port of NT 5.1 `msctls_statusbar32` (`comctl32.dll`: `status.c`).

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;

use super::{
    ComctlDrawCall, Rect, VisualStyleEra, G_CX_BORDER, G_CX_EDGE, G_CX_VSCROLL, G_CY_BORDER,
    G_CY_EDGE, WM_USER,
};

pub const STATUSCLASSNAME: &str = "msctls_statusbar32";

// StatusBar styles (commctrl.h)
pub const SBARS_SIZEGRIP: u32 = 0x0100;
pub const SBARS_TOOLTIPS: u32 = 0x0800;

// StatusBar messages (commctrl.h)
pub const SB_SETTEXTA: u32 = WM_USER + 1;
pub const SB_GETTEXTA: u32 = WM_USER + 2;
pub const SB_SETPARTS: u32 = WM_USER + 4;
pub const SB_GETPARTS: u32 = WM_USER + 6;
pub const SB_GETBORDERS: u32 = WM_USER + 7;
pub const SB_SETMINHEIGHT: u32 = WM_USER + 8;
pub const SB_SIMPLE: u32 = WM_USER + 9;
pub const SB_GETRECT: u32 = WM_USER + 10;
pub const SB_SETTEXT: u32 = WM_USER + 11;
pub const SB_GETTEXT: u32 = WM_USER + 13;
pub const SB_ISSIMPLE: u32 = WM_USER + 14;

// StatusBar text / drawing flags (commctrl.h & status.c)
pub const SBT_OWNERDRAW: u32 = 0x1000;
pub const SBT_NOBORDERS: u32 = 0x0100;
pub const SBT_POPOUT: u32 = 0x0200;
pub const SBT_RTLREADING: u32 = 0x0400;
pub const SBT_NOTABPARSING: u32 = 0x0800;
pub const SBT_NORMAL: u32 = 0xF000;
pub const SBT_NULL: u32 = 0x0000;
pub const SBT_ALLTYPES: u32 = 0xF000;
pub const SBT_NOSIMPLE: u32 = 0x00FF;
pub const SB_SIMPLEID: u32 = 0x00FF;

pub const MAXPARTS: usize = 256;

// UxTheme Status parts
pub const SP_PANE: i32 = 1;
pub const SP_GRIPPERPANE: i32 = 2;
pub const SP_GRIPPER: i32 = 3;

/// Internal status bar part corresponding 1:1 to `STRINGINFO` in `status.c`.
// PORT-REF: comctl32.dll:status.c:STRINGINFO
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusPart {
    pub text: String,
    pub u_type: u32,
    pub right: i32,
    pub has_icon: bool,
    pub icon_index: i32,
}

impl Default for StatusPart {
    fn default() -> Self {
        Self {
            text: String::new(),
            u_type: SBT_NULL,
            right: -1,
            has_icon: false,
            icon_index: -1,
        }
    }
}

/// 1:1 port of `STATUSINFO` (`msctls_statusbar32`) from NT 5.1 `comctl32.dll`.
// PORT-REF: comctl32.dll:status.c:STATUSINFO
#[derive(Debug, Clone)]
pub struct StatusBar32 {
    pub style: u32,
    pub era: VisualStyleEra,
    pub parent_zoomed: bool,
    pub rc_client: Rect,

    pub n_font_height: i32,
    pub n_min_height: i32,
    pub n_border_x: i32,
    pub n_border_y: i32,
    pub n_border_part: i32,
    pub dx_gripper: i32,
    pub dy_gripper: i32,

    pub s_simple: StatusPart,
    pub parts: Vec<StatusPart>,
}

impl StatusBar32 {
    /// Creates a new `msctls_statusbar32` control with NT 5.1 default borders and size grip.
    // PORT-REF: comctl32.dll:status.c:InitStatusWnd
    pub fn new(style: u32, width: i32, height: i32, era: VisualStyleEra) -> Self {
        let grip_size = G_CX_VSCROLL + G_CX_BORDER;
        let has_grip = (style & SBARS_SIZEGRIP) != 0;
        let mut s_simple = StatusPart::default();
        s_simple.u_type = SBT_NOSIMPLE | SBT_NULL;
        s_simple.right = -1;

        Self {
            style,
            era,
            parent_zoomed: false,
            rc_client: Rect::new(0, 0, width, height),
            n_font_height: 14,
            n_min_height: 0,
            n_border_x: 0,
            n_border_y: G_CY_EDGE,
            n_border_part: G_CX_EDGE,
            dx_gripper: if has_grip { grip_size } else { 0 },
            dy_gripper: if has_grip { grip_size } else { 0 },
            s_simple,
            parts: alloc::vec![StatusPart::default()],
        }
    }

    pub const fn is_simple(&self) -> bool {
        (self.s_simple.u_type & SBT_NOSIMPLE) == 0
    }

    /// Toggles simple mode (`SB_SIMPLE`).
    // PORT-REF: comctl32.dll:status.c:StatusWndProc
    pub fn sb_simple(&mut self, simple: bool) {
        if simple {
            self.s_simple.u_type &= !SBT_NOSIMPLE;
        } else {
            self.s_simple.u_type |= SBT_NOSIMPLE;
        }
    }

    /// Sets the number of status bar parts and each part's right edge coordinate (`SB_SETPARTS`).
    // PORT-REF: comctl32.dll:status.c:SetStatusParts
    pub fn set_status_parts(&mut self, right_edges: &[i32]) -> bool {
        let n_parts = right_edges.len();
        if n_parts == 0 || n_parts > MAXPARTS {
            return false;
        }

        if n_parts != self.parts.len() {
            self.parts.resize_with(n_parts, StatusPart::default);
        }

        let mut prev = 0i32;
        for (i, (&raw_right, part)) in right_edges.iter().zip(self.parts.iter_mut()).enumerate() {
            let mut right = raw_right;
            // The last component is allowed to have right == -1 (extends to right edge).
            if !(right == -1 && i == n_parts - 1) && right < prev {
                right = prev;
            }
            part.right = right;
            prev = right;
        }
        true
    }

    /// Sets the text and drawing flags for a part or simple mode (`SB_SETTEXT` / `SBSetText`).
    // PORT-REF: comctl32.dll:status.c:SBSetText
    pub fn sb_set_text(&mut self, w_param: u32, text: impl Into<String>) -> bool {
        let part_idx = (w_param & 0xFF) as usize;
        let flags = w_param & !0xFF;

        if part_idx == SB_SIMPLEID as usize {
            self.s_simple.text = text.into();
            self.s_simple.u_type =
                (self.s_simple.u_type & SBT_NOSIMPLE) | (flags & !SBT_ALLTYPES) | SBT_NORMAL;
            return true;
        }

        if part_idx >= self.parts.len() {
            return false;
        }
        let part = &mut self.parts[part_idx];
        part.text = text.into();
        part.u_type = if (flags & SBT_OWNERDRAW) != 0 {
            flags
        } else {
            (flags & !SBT_ALLTYPES) | SBT_NORMAL
        };
        true
    }

    /// Retrieves the bounding rectangle of part `nth_part` (`SB_GETRECT` / `Status_GetRect`).
    // PORT-REF: comctl32.dll:status.c:Status_GetRect
    pub fn status_get_rect(&self, nth_part: usize) -> Option<Rect> {
        if self.is_simple() {
            return None;
        }

        let mut rc = self.rc_client;
        if self.dx_gripper != 0 && !self.parent_zoomed {
            rc.right = rc.right - self.dx_gripper + self.n_border_x;
        }
        rc.top += self.n_border_y;

        let n_right_margin = rc.right - self.n_border_x;
        rc.right = self.n_border_x - self.n_border_part;

        for (i, part) in self.parts.iter().enumerate() {
            if part.right == 0 {
                continue;
            }
            rc.left = rc.right + self.n_border_part;
            rc.right = part.right;

            if rc.right < 0 || rc.right > n_right_margin {
                rc.right = n_right_margin;
            }
            if (rc.right - rc.left) < self.n_border_part {
                rc.left = rc.right;
            }
            if i == nth_part {
                if nth_part + 1 == self.parts.len() {
                    rc.right -= self.dx_gripper;
                }
                return Some(rc);
            }
        }
        None
    }

    /// Returns the right-edge size grip rectangle when `SBARS_SIZEGRIP` is active and not zoomed.
    // PORT-REF: comctl32.dll:status.c:PaintStatusWnd
    pub fn size_grip_rect(&self) -> Option<Rect> {
        if self.dx_gripper == 0 || self.parent_zoomed {
            return None;
        }
        let mut rc_grip = self.rc_client;
        rc_grip.top += self.n_border_y;
        let dx = self.dx_gripper.min(self.n_font_height.max(self.dx_gripper));
        if self.era.is_themed() {
            rc_grip.left = rc_grip.right - dx;
            rc_grip.top = rc_grip.bottom - self.dy_gripper;
        } else {
            rc_grip.right -= G_CX_BORDER;
            rc_grip.bottom -= G_CY_BORDER;
            rc_grip.left = rc_grip.right - dx;
            rc_grip.top += G_CY_BORDER;
        }
        Some(rc_grip)
    }

    /// Emits draw calls for all parts and the right-edge size grip (`PaintStatusWnd`).
    // PORT-REF: comctl32.dll:status.c:PaintStatusWnd
    pub fn paint_status_wnd(&self, calls: &mut Vec<ComctlDrawCall>) {
        let bg = if self.era.is_themed() {
            0x00F0_F0F0
        } else {
            0x00C0_C0C0
        };
        calls.push(ComctlDrawCall::FillRect {
            rc: self.rc_client,
            color: bg,
        });

        let (parts_slice, n_border_x): (&[StatusPart], i32) = if self.is_simple() {
            (core::slice::from_ref(&self.s_simple), 0)
        } else {
            (&self.parts, self.n_border_x)
        };

        let mut rc = self.rc_client;
        rc.top += self.n_border_y;
        let n_right_margin = rc.right - n_border_x;
        rc.right = n_border_x - self.n_border_part;

        let b_draw_grip = self.dx_gripper != 0 && !self.parent_zoomed;

        for (i, part) in parts_slice.iter().enumerate() {
            if part.right == 0 {
                continue;
            }
            rc.left = rc.right + self.n_border_part;
            rc.right = part.right;
            if rc.right < 0 || rc.right > n_right_margin {
                rc.right = n_right_margin;
            }
            if (rc.right - rc.left) < self.n_border_part {
                continue;
            }

            let no_borders = (part.u_type & SBT_NOBORDERS) != 0;
            let popout = (part.u_type & SBT_POPOUT) != 0;
            if !no_borders {
                if self.era.is_themed() {
                    let is_last = i + 1 == parts_slice.len();
                    calls.push(ComctlDrawCall::DrawThemeBackground {
                        class: "Status",
                        part_id: if is_last && b_draw_grip {
                            SP_GRIPPERPANE
                        } else {
                            SP_PANE
                        },
                        state_id: 1,
                        rc,
                    });
                } else {
                    calls.push(ComctlDrawCall::DrawEdge {
                        rc,
                        edge: if popout { 0x0004 } else { 0x0002 }, // BDR_RAISEDOUTER / BDR_SUNKENOUTER
                        flags: 0x000F,                              // BF_RECT
                    });
                }
            }

            if !part.text.is_empty() {
                let text_rc = Rect::new(
                    rc.left + G_CX_BORDER * 2,
                    rc.top + G_CY_BORDER,
                    rc.right - G_CX_BORDER * 2,
                    rc.bottom - G_CY_BORDER,
                );
                calls.push(ComctlDrawCall::DrawText {
                    rc: text_rc,
                    text: part.text.clone(),
                    color: 0x0000_0000,
                    bold: false,
                    flags: 0,
                });
            }
        }

        if let Some(rc_grip) = self.size_grip_rect() {
            if self.era.is_themed() {
                calls.push(ComctlDrawCall::DrawThemeBackground {
                    class: "Status",
                    part_id: SP_GRIPPER,
                    state_id: 1,
                    rc: rc_grip,
                });
            }
            calls.push(ComctlDrawCall::DrawSizeGrip {
                rc: rc_grip,
                themed: self.era.is_themed(),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn set_parts_set_text_get_rect_and_size_grip() {
        let mut sb = StatusBar32::new(SBARS_SIZEGRIP, 400, 22, VisualStyleEra::Classic);
        assert!(sb.set_status_parts(&[120, 240, -1]));
        assert_eq!(sb.parts.len(), 3);

        assert!(sb.sb_set_text(0, "Ready"));
        assert!(sb.sb_set_text(1, "Ln 1, Col 1"));
        assert!(sb.sb_set_text(2 | SBT_POPOUT, "100%"));
        assert_eq!(sb.parts[0].text, "Ready");
        assert_eq!(sb.parts[1].text, "Ln 1, Col 1");
        assert_eq!(sb.parts[2].text, "100%");

        let r0 = sb.status_get_rect(0).unwrap();
        let r1 = sb.status_get_rect(1).unwrap();
        let r2 = sb.status_get_rect(2).unwrap();
        assert_eq!(r0.left, 0);
        assert_eq!(r0.right, 120);
        assert_eq!(r1.left, 122);
        assert_eq!(r1.right, 240);
        assert!(r2.left > r1.right);
        assert!(r2.right < 400); // inset for size grip

        let grip = sb.size_grip_rect().unwrap();
        assert!(grip.right <= 400);
        assert!(grip.width() > 0);

        let mut calls = Vec::new();
        sb.paint_status_wnd(&mut calls);
        assert!(calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::DrawSizeGrip { themed: false, .. })));
        assert!(calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::DrawText { text, .. } if text == "Ready")));

        // Zoomed parent hides the size grip
        sb.parent_zoomed = true;
        assert!(sb.size_grip_rect().is_none());
    }
}
