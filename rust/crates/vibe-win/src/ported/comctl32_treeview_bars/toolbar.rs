#![forbid(unsafe_code)]

//! 1:1 port of NT 5.1 `ToolbarWindow32` (`comctl32.dll`: `toolbar.h`, `toolbar.cpp`).

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;

use super::{ComctlDrawCall, Point, Rect, VisualStyleEra, WM_USER};

pub const WC_TOOLBAR: &str = "ToolbarWindow32";

// Toolbar button states (commctrl.h)
pub const TBSTATE_CHECKED: u8 = 0x01;
pub const TBSTATE_PRESSED: u8 = 0x02;
pub const TBSTATE_ENABLED: u8 = 0x04;
pub const TBSTATE_HIDDEN: u8 = 0x08;
pub const TBSTATE_INDETERMINATE: u8 = 0x10;
pub const TBSTATE_WRAP: u8 = 0x20;
pub const TBSTATE_ELLIPSES: u8 = 0x40;
pub const TBSTATE_MARKED: u8 = 0x80;

// Toolbar button styles (commctrl.h)
pub const BTNS_BUTTON: u8 = 0x00;
pub const BTNS_SEP: u8 = 0x01;
pub const BTNS_CHECK: u8 = 0x02;
pub const BTNS_GROUP: u8 = 0x04;
pub const BTNS_CHECKGROUP: u8 = BTNS_GROUP | BTNS_CHECK;
pub const BTNS_DROPDOWN: u8 = 0x08;
pub const BTNS_AUTOSIZE: u8 = 0x10;
pub const BTNS_NOPREFIX: u8 = 0x20;
pub const BTNS_SHOWTEXT: u8 = 0x40;
pub const BTNS_WHOLEDROPDOWN: u8 = 0x80;

// Toolbar window styles (commctrl.h)
pub const TBSTYLE_TOOLTIPS: u32 = 0x0100;
pub const TBSTYLE_WRAPABLE: u32 = 0x0200;
pub const TBSTYLE_FLAT: u32 = 0x0800;
pub const TBSTYLE_LIST: u32 = 0x1000;
pub const TBSTYLE_EX_DRAWDDARROWS: u32 = 0x0000_0001;
pub const TBSTYLE_EX_MIXEDBUTTONS: u32 = 0x0000_0008;

// Toolbar messages (commctrl.h)
pub const TB_ENABLEBUTTON: u32 = WM_USER + 1;
pub const TB_CHECKBUTTON: u32 = WM_USER + 2;
pub const TB_PRESSBUTTON: u32 = WM_USER + 3;
pub const TB_HIDEBUTTON: u32 = WM_USER + 4;
pub const TB_INDETERMINATE: u32 = WM_USER + 5;
pub const TB_MARKBUTTON: u32 = WM_USER + 6;
pub const TB_ISBUTTONENABLED: u32 = WM_USER + 9;
pub const TB_ISBUTTONCHECKED: u32 = WM_USER + 10;
pub const TB_ISBUTTONPRESSED: u32 = WM_USER + 11;
pub const TB_ISBUTTONHIDDEN: u32 = WM_USER + 12;
pub const TB_ADDBUTTONS: u32 = WM_USER + 20;
pub const TB_INSERTBUTTON: u32 = WM_USER + 21;
pub const TB_DELETEBUTTON: u32 = WM_USER + 22;
pub const TB_GETBUTTON: u32 = WM_USER + 23;
pub const TB_BUTTONCOUNT: u32 = WM_USER + 24;
pub const TB_COMMANDTOINDEX: u32 = WM_USER + 25;
pub const TB_GETITEMRECT: u32 = WM_USER + 29;
pub const TB_SETBUTTONSIZE: u32 = WM_USER + 31;
pub const TB_SETBITMAPSIZE: u32 = WM_USER + 32;
pub const TB_HITTEST: u32 = WM_USER + 69;

// UxTheme Toolbar parts/states
pub const TP_BUTTON: i32 = 1;
pub const TP_DROPDOWNBUTTON: i32 = 2;
pub const TP_SPLITBUTTON: i32 = 3;
pub const TP_SPLITBUTTONDROPDOWN: i32 = 4;
pub const TP_SEPARATOR: i32 = 5;
pub const TS_NORMAL: i32 = 1;
pub const TS_HOT: i32 = 2;
pub const TS_PRESSED: i32 = 3;
pub const TS_DISABLED: i32 = 4;
pub const TS_CHECKED: i32 = 5;
pub const TS_HOTCHECKED: i32 = 6;

// Default NT 5.1 toolbar metrics from toolbar.cpp
pub const DEFAULT_DX_BITMAP: i32 = 16;
pub const DEFAULT_DY_BITMAP: i32 = 15;
pub const DEFAULT_CX_PAD: i32 = 7;
pub const DEFAULT_CY_PAD: i32 = 6;
pub const G_DX_BUTTON_SEP: i32 = 8;
pub const DEFAULT_DX_DD_ARROW: i32 = 13;
const AVG_CHAR_WIDTH: i32 = 7;

/// Win32 `TBBUTTON` structure.
// PORT-REF: comctl32.dll:toolbar.h:TBBUTTON
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TbButton {
    pub i_bitmap: i32,
    pub id_command: i32,
    pub fs_state: u8,
    pub fs_style: u8,
    pub dw_data: usize,
    pub i_string: isize,
    pub text: Option<String>,
}

impl TbButton {
    pub fn button(i_bitmap: i32, id_command: i32, text: Option<&str>) -> Self {
        Self {
            i_bitmap,
            id_command,
            fs_state: TBSTATE_ENABLED,
            fs_style: BTNS_BUTTON | if text.is_some() { BTNS_SHOWTEXT } else { 0 },
            dw_data: 0,
            i_string: -1,
            text: text.map(String::from),
        }
    }

    pub fn separator(width: i32) -> Self {
        Self {
            i_bitmap: width,
            id_command: 0,
            fs_state: TBSTATE_ENABLED,
            fs_style: BTNS_SEP,
            dw_data: 0,
            i_string: -1,
            text: None,
        }
    }
}

/// Internal button record corresponding 1:1 to `TBBUTTONDATA` in `toolbar.h`.
// PORT-REF: comctl32.dll:toolbar.h:_TBBUTTONDATA
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TbButtonData {
    pub i_bitmap: i32,
    pub id_command: i32,
    pub fs_state: u8,
    pub fs_style: u8,
    pub cx: u16,
    pub dw_data: usize,
    pub i_string: isize,
    pub text: Option<String>,
    pub pt: Point,
}

/// 1:1 port of `TBSTATE` (`ToolbarWindow32`) from NT 5.1 `comctl32.dll`.
// PORT-REF: comctl32.dll:toolbar.h:TBSTATE
#[derive(Debug, Clone)]
pub struct ToolbarWindow32 {
    pub style: u32,
    pub dw_style_ex: u32,
    pub era: VisualStyleEra,
    pub buttons: Vec<TbButtonData>,
    pub strings: Vec<String>,

    pub i_dx_bitmap: i32,
    pub i_dy_bitmap: i32,
    pub i_but_width: i32,
    pub i_but_height: i32,
    pub cx_pad: i32,
    pub cy_pad: i32,
    pub i_list_gap: i32,
    pub dx_dd_arrow_char: i32,
    pub x_first_button: i32,
    pub i_y_pos: i32,
    pub n_text_rows: i32,
    pub dy_icon_font: i32,

    pub i_hot: i32,
    pub i_pressed_dd: i32,
    pub f_item_rects_valid: bool,
    pub rc: Rect,
}

impl ToolbarWindow32 {
    /// Creates a new `ToolbarWindow32` with default NT 5.1 bitmap and button metrics.
    // PORT-REF: comctl32.dll:toolbar.cpp:ToolbarWndProc
    pub fn new(style: u32, dw_style_ex: u32, width: i32, height: i32, era: VisualStyleEra) -> Self {
        Self {
            style,
            dw_style_ex,
            era,
            buttons: Vec::new(),
            strings: Vec::new(),
            i_dx_bitmap: DEFAULT_DX_BITMAP,
            i_dy_bitmap: DEFAULT_DY_BITMAP,
            i_but_width: DEFAULT_DX_BITMAP + DEFAULT_CX_PAD,
            i_but_height: DEFAULT_DY_BITMAP + DEFAULT_CY_PAD,
            cx_pad: DEFAULT_CX_PAD,
            cy_pad: DEFAULT_CY_PAD,
            i_list_gap: 4,
            dx_dd_arrow_char: DEFAULT_DX_DD_ARROW,
            x_first_button: 0,
            i_y_pos: 2,
            n_text_rows: 1,
            dy_icon_font: 14,
            i_hot: -1,
            i_pressed_dd: -1,
            f_item_rects_valid: false,
            rc: Rect::new(0, 0, width, height),
        }
    }

    /// Finds the button array index matching `id_command` (`PositionFromID`).
    // PORT-REF: comctl32.dll:toolbar.cpp:PositionFromID
    pub fn position_from_id(&self, id_command: i32) -> i32 {
        for (idx, btn) in self.buttons.iter().enumerate() {
            if btn.id_command == id_command {
                return idx as i32;
            }
        }
        -1
    }

    /// Appends buttons to the end of the toolbar (`TB_ADDBUTTONS`).
    // PORT-REF: comctl32.dll:toolbar.cpp:TBInsertButtons
    pub fn tb_add_buttons(&mut self, buttons: &[TbButton]) -> bool {
        self.tb_insert_buttons(self.buttons.len(), buttons)
    }

    /// Inserts buttons at `u_where` (`TB_INSERTBUTTON` / `TBInsertButtons`).
    // PORT-REF: comctl32.dll:toolbar.cpp:TBInsertButtons
    pub fn tb_insert_buttons(&mut self, u_where: usize, buttons: &[TbButton]) -> bool {
        let insert_at = u_where.min(self.buttons.len());
        let mut new_items = Vec::with_capacity(buttons.len());
        for b in buttons {
            let mut data = TbButtonData {
                i_bitmap: b.i_bitmap,
                id_command: b.id_command,
                fs_state: b.fs_state,
                fs_style: b.fs_style,
                cx: 0,
                dw_data: b.dw_data,
                i_string: b.i_string,
                text: b.text.clone(),
                pt: Point::default(),
            };
            if (data.fs_style & BTNS_SEP) != 0 && data.i_bitmap <= 0 {
                data.i_bitmap = G_DX_BUTTON_SEP;
            }
            new_items.push(data);
        }

        for (offset, item) in new_items.into_iter().enumerate() {
            self.buttons.insert(insert_at + offset, item);
        }

        self.f_item_rects_valid = false;
        self.tb_recalc()
    }

    /// Ensures only one button in a `BTNS_GROUP` run is checked (`MakeGroupConsistant`).
    // PORT-REF: comctl32.dll:toolbar.cpp:MakeGroupConsistant
    fn make_group_consistent(&mut self, id_command: i32) {
        let pos = self.position_from_id(id_command);
        if pos < 0 {
            return;
        }
        let pos = pos as usize;
        if (self.buttons[pos].fs_state & TBSTATE_CHECKED) == 0 {
            return;
        }

        // Walk backward to start of group
        let mut first = pos;
        while first > 0 {
            let prev = &self.buttons[first - 1];
            if (prev.fs_style & BTNS_GROUP) == 0 || (prev.fs_style & BTNS_SEP) != 0 {
                break;
            }
            first -= 1;
        }

        // Walk forward through group and uncheck siblings
        let mut idx = first;
        while idx < self.buttons.len() {
            let style = self.buttons[idx].fs_style;
            if (style & BTNS_GROUP) == 0 || (style & BTNS_SEP) != 0 {
                break;
            }
            if idx != pos {
                self.buttons[idx].fs_state &= !TBSTATE_CHECKED;
            }
            idx += 1;
        }
    }

    /// Enables or disables a button by command ID (`TB_ENABLEBUTTON`).
    // PORT-REF: comctl32.dll:toolbar.cpp:ToolbarWndProc
    pub fn tb_enable_button(&mut self, id_command: i32, enable: bool) -> bool {
        self.set_button_state_bit(id_command, TBSTATE_ENABLED, enable, false)
    }

    /// Checks or unchecks a button by command ID (`TB_CHECKBUTTON`).
    // PORT-REF: comctl32.dll:toolbar.cpp:ToolbarWndProc
    pub fn tb_check_button(&mut self, id_command: i32, check: bool) -> bool {
        self.set_button_state_bit(id_command, TBSTATE_CHECKED, check, true)
    }

    /// Presses or releases a button by command ID (`TB_PRESSBUTTON`).
    // PORT-REF: comctl32.dll:toolbar.cpp:ToolbarWndProc
    pub fn tb_press_button(&mut self, id_command: i32, press: bool) -> bool {
        self.set_button_state_bit(id_command, TBSTATE_PRESSED, press, false)
    }

    /// Hides or shows a button by command ID (`TB_HIDEBUTTON`).
    // PORT-REF: comctl32.dll:toolbar.cpp:ToolbarWndProc
    pub fn tb_hide_button(&mut self, id_command: i32, hide: bool) -> bool {
        let ok = self.set_button_state_bit(id_command, TBSTATE_HIDDEN, hide, false);
        if ok {
            self.f_item_rects_valid = false;
            self.tb_recalc();
        }
        ok
    }

    fn set_button_state_bit(
        &mut self,
        id_command: i32,
        mask: u8,
        on: bool,
        enforce_group: bool,
    ) -> bool {
        let pos = self.position_from_id(id_command);
        if pos < 0 {
            return false;
        }
        let btn = &mut self.buttons[pos as usize];
        let old = btn.fs_state;
        if on {
            btn.fs_state |= mask;
        } else {
            btn.fs_state &= !mask;
        }
        if old != btn.fs_state && enforce_group && (btn.fs_style & BTNS_GROUP) != 0 {
            self.make_group_consistent(id_command);
        }
        true
    }

    fn button_shows_text(&self, btn: &TbButtonData) -> bool {
        if btn.text.is_none() || self.n_text_rows == 0 {
            return false;
        }
        if (self.dw_style_ex & TBSTYLE_EX_MIXEDBUTTONS) != 0 {
            (btn.fs_style & BTNS_SHOWTEXT) != 0
        } else {
            (btn.fs_style & BTNS_SHOWTEXT) != 0 || (self.style & TBSTYLE_LIST) == 0
        }
    }

    fn button_has_dropdown(&self, btn: &TbButtonData) -> bool {
        ((btn.fs_style & BTNS_DROPDOWN) != 0 && (self.dw_style_ex & TBSTYLE_EX_DRAWDDARROWS) != 0)
            || (btn.fs_style & BTNS_WHOLEDROPDOWN) != 0
    }

    /// Recomputes button widths, heights, and positions (`TBRecalc`).
    // PORT-REF: comctl32.dll:toolbar.cpp:TBRecalc
    pub fn tb_recalc(&mut self) -> bool {
        let list_mode = (self.style & TBSTYLE_LIST) != 0;
        let mut max_w = self.i_dx_bitmap + self.cx_pad;
        let mut has_any_text = false;

        for idx in 0..self.buttons.len() {
            if (self.buttons[idx].fs_state & TBSTATE_HIDDEN) != 0 {
                continue;
            }
            if (self.buttons[idx].fs_style & BTNS_SEP) != 0 {
                let w = if self.buttons[idx].i_bitmap > 0 {
                    self.buttons[idx].i_bitmap
                } else {
                    G_DX_BUTTON_SEP
                };
                self.buttons[idx].cx = w as u16;
                continue;
            }

            let show_text = self.button_shows_text(&self.buttons[idx]);
            let text_w = if show_text {
                has_any_text = true;
                let len = self.buttons[idx]
                    .text
                    .as_deref()
                    .map(|s| s.chars().count() as i32)
                    .unwrap_or(0);
                len * AVG_CHAR_WIDTH + 4
            } else {
                0
            };

            let mut w = if list_mode {
                self.i_dx_bitmap
                    + self.cx_pad
                    + if show_text {
                        self.i_list_gap + text_w
                    } else {
                        0
                    }
            } else {
                self.i_dx_bitmap.max(text_w) + self.cx_pad
            };

            if self.button_has_dropdown(&self.buttons[idx]) {
                w += self.dx_dd_arrow_char;
            }

            self.buttons[idx].cx = w as u16;
            if w > max_w {
                max_w = w;
            }
        }

        self.i_but_width = max_w;
        self.i_but_height = if list_mode || !has_any_text {
            self.i_dy_bitmap.max(self.dy_icon_font) + self.cy_pad
        } else {
            self.i_dy_bitmap + self.dy_icon_font + self.cy_pad + 2
        };

        // Lay out button positions left-to-right, wrapping on TBSTATE_WRAP
        let mut x = self.x_first_button;
        let mut y = self.i_y_pos;
        for btn in &mut self.buttons {
            if (btn.fs_state & TBSTATE_HIDDEN) != 0 {
                continue;
            }
            btn.pt = Point::new(x, y);
            let w = if (btn.fs_style & (BTNS_SEP | BTNS_AUTOSIZE | BTNS_SHOWTEXT)) != 0
                || btn.cx > 0
            {
                i32::from(btn.cx)
            } else {
                self.i_but_width
            };
            x += w;
            if (btn.fs_state & TBSTATE_WRAP) != 0 {
                x = self.x_first_button;
                y += self.i_but_height;
            }
        }

        self.f_item_rects_valid = true;
        true
    }

    /// Returns the bounding rectangle of button `u_button` (`TB_GetItemRect`).
    // PORT-REF: comctl32.dll:toolbar.cpp:TB_GetItemRect
    pub fn tb_get_item_rect(&self, u_button: usize) -> Option<Rect> {
        let btn = self.buttons.get(u_button)?;
        if (btn.fs_state & TBSTATE_HIDDEN) != 0 {
            return None;
        }
        let w = if btn.cx > 0 {
            i32::from(btn.cx)
        } else {
            self.i_but_width
        };
        Some(Rect::new(
            btn.pt.x,
            btn.pt.y,
            btn.pt.x + w,
            btn.pt.y + self.i_but_height,
        ))
    }

    /// Hit-tests `(x_pos, y_pos)` against toolbar buttons (`TB_HITTEST` / `TBHitTest`).
    ///
    /// Returns a non-negative button index on a button hit, or a negative value on a
    /// separator (`-i - 1`) or empty background.
    // PORT-REF: comctl32.dll:toolbar.cpp:TBHitTest
    pub fn tb_hit_test(&self, x_pos: i32, y_pos: i32) -> i32 {
        if self.buttons.is_empty() {
            return -1;
        }
        let mut prev = 0i32;
        let mut last = 0i32;
        let mut last_bottom = 0i32;

        for i in 0..self.buttons.len() {
            if let Some(rc) = self.tb_get_item_rect(i) {
                last_bottom = rc.bottom;
                if y_pos >= rc.top && y_pos < rc.bottom {
                    if x_pos >= rc.left && x_pos < rc.right {
                        if (self.buttons[i].fs_style & BTNS_SEP) != 0 {
                            return -(i as i32) - 1;
                        }
                        return i as i32;
                    } else {
                        prev = (i as i32) + 1;
                    }
                } else {
                    last = i as i32;
                }
            }
        }

        if prev != 0 {
            -1 - prev
        } else if y_pos > last_bottom {
            -(self.buttons.len() as i32) - 1
        } else {
            -1 - last
        }
    }

    /// Emits draw calls for the toolbar and all visible buttons (`DrawButton`).
    // PORT-REF: comctl32.dll:toolbar.cpp:DrawButton
    pub fn paint(&self, calls: &mut Vec<ComctlDrawCall>) {
        calls.push(ComctlDrawCall::FillRect {
            rc: self.rc,
            color: if self.era.is_themed() {
                0x00F0_F0F0
            } else {
                0x00C0_C0C0
            },
        });

        for i in 0..self.buttons.len() {
            let Some(rc) = self.tb_get_item_rect(i) else {
                continue;
            };
            let btn = &self.buttons[i];

            if (btn.fs_style & BTNS_SEP) != 0 {
                if self.era.is_themed() {
                    calls.push(ComctlDrawCall::DrawThemeBackground {
                        class: "Toolbar",
                        part_id: TP_SEPARATOR,
                        state_id: TS_NORMAL,
                        rc,
                    });
                } else {
                    let mid = rc.left + rc.width() / 2;
                    calls.push(ComctlDrawCall::DrawEdge {
                        rc: Rect::new(mid - 1, rc.top + 2, mid + 1, rc.bottom - 2),
                        edge: 0x0006, // EDGE_ETCHED
                        flags: 0x0001, // BF_LEFT
                    });
                }
                continue;
            }

            let enabled = (btn.fs_state & TBSTATE_ENABLED) != 0;
            let checked = (btn.fs_state & TBSTATE_CHECKED) != 0;
            let pressed = (btn.fs_state & TBSTATE_PRESSED) != 0 || self.i_pressed_dd == i as i32;
            let hot = self.i_hot == i as i32;
            let has_dd = self.button_has_dropdown(btn);

            let state_id = if !enabled {
                TS_DISABLED
            } else if pressed {
                TS_PRESSED
            } else if checked && hot {
                TS_HOTCHECKED
            } else if checked {
                TS_CHECKED
            } else if hot {
                TS_HOT
            } else {
                TS_NORMAL
            };

            if self.era.is_themed() {
                let part = if has_dd {
                    if (btn.fs_style & BTNS_WHOLEDROPDOWN) != 0 {
                        TP_DROPDOWNBUTTON
                    } else {
                        TP_SPLITBUTTON
                    }
                } else {
                    TP_BUTTON
                };
                calls.push(ComctlDrawCall::DrawThemeBackground {
                    class: "Toolbar",
                    part_id: part,
                    state_id,
                    rc,
                });
            } else if pressed || checked || hot || (self.style & TBSTYLE_FLAT) == 0 {
                let edge = if pressed || checked { 0x000A } else { 0x0005 };
                calls.push(ComctlDrawCall::DrawEdge {
                    rc,
                    edge,
                    flags: 0x000F, // BF_RECT
                });
            }

            let press_off = if pressed || checked { 1 } else { 0 };
            let icon_rc = Rect::new(
                rc.left + (self.cx_pad / 2) + press_off,
                rc.top + (self.cy_pad / 2) + press_off,
                rc.left + (self.cx_pad / 2) + self.i_dx_bitmap + press_off,
                rc.top + (self.cy_pad / 2) + self.i_dy_bitmap + press_off,
            );
            calls.push(ComctlDrawCall::DrawIcon {
                rc: icon_rc,
                image_index: btn.i_bitmap,
                disabled: !enabled,
            });

            if self.button_shows_text(btn) {
                if let Some(ref text) = btn.text {
                    let list_mode = (self.style & TBSTYLE_LIST) != 0;
                    let text_rc = if list_mode {
                        Rect::new(
                            icon_rc.right + self.i_list_gap,
                            rc.top + press_off,
                            rc.right - if has_dd { self.dx_dd_arrow_char } else { 2 },
                            rc.bottom,
                        )
                    } else {
                        Rect::new(
                            rc.left + 2 + press_off,
                            icon_rc.bottom + 1,
                            rc.right - if has_dd { self.dx_dd_arrow_char } else { 2 },
                            rc.bottom,
                        )
                    };
                    calls.push(ComctlDrawCall::DrawText {
                        rc: text_rc,
                        text: text.clone(),
                        color: if enabled { 0x0000_0000 } else { 0x0080_8080 },
                        bold: false,
                        flags: 0,
                    });
                }
            }

            if has_dd {
                let dd_rc = Rect::new(rc.right - self.dx_dd_arrow_char, rc.top, rc.right, rc.bottom);
                if self.era.is_themed() && (btn.fs_style & BTNS_WHOLEDROPDOWN) == 0 {
                    calls.push(ComctlDrawCall::DrawThemeBackground {
                        class: "Toolbar",
                        part_id: TP_SPLITBUTTONDROPDOWN,
                        state_id,
                        rc: dd_rc,
                    });
                }
                calls.push(ComctlDrawCall::DrawDropDownArrow {
                    rc: dd_rc,
                    disabled: !enabled,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_enable_check_hittest_and_paint_buttons() {
        let mut tb = ToolbarWindow32::new(
            TBSTYLE_FLAT | TBSTYLE_LIST,
            TBSTYLE_EX_DRAWDDARROWS,
            400,
            28,
            VisualStyleEra::LunaXp,
        );

        let btns = [
            TbButton {
                i_bitmap: 0,
                id_command: 101,
                fs_state: TBSTATE_ENABLED,
                fs_style: BTNS_BUTTON | BTNS_DROPDOWN | BTNS_SHOWTEXT,
                dw_data: 0,
                i_string: 0,
                text: Some(String::from("Back")),
            },
            TbButton::separator(8),
            TbButton {
                i_bitmap: 1,
                id_command: 102,
                fs_state: TBSTATE_ENABLED,
                fs_style: BTNS_CHECKGROUP,
                dw_data: 0,
                i_string: -1,
                text: None,
            },
            TbButton {
                i_bitmap: 2,
                id_command: 103,
                fs_state: TBSTATE_ENABLED,
                fs_style: BTNS_CHECKGROUP,
                dw_data: 0,
                i_string: -1,
                text: None,
            },
        ];

        assert!(tb.tb_add_buttons(&btns));
        assert_eq!(tb.buttons.len(), 4);

        // Enable/disable and group-check exclusivity
        assert!(tb.tb_enable_button(101, false));
        assert_eq!(tb.buttons[0].fs_state & TBSTATE_ENABLED, 0);
        assert!(tb.tb_enable_button(101, true));
        assert_ne!(tb.buttons[0].fs_state & TBSTATE_ENABLED, 0);

        assert!(tb.tb_check_button(102, true));
        assert_ne!(tb.buttons[2].fs_state & TBSTATE_CHECKED, 0);
        assert!(tb.tb_check_button(103, true));
        assert_eq!(tb.buttons[2].fs_state & TBSTATE_CHECKED, 0);
        assert_ne!(tb.buttons[3].fs_state & TBSTATE_CHECKED, 0);

        // Hit testing: button 0 >= 0, separator 1 returns -2, button 2 returns 2
        let rc0 = tb.tb_get_item_rect(0).unwrap();
        let rc1 = tb.tb_get_item_rect(1).unwrap();
        let rc2 = tb.tb_get_item_rect(2).unwrap();
        assert_eq!(tb.tb_hit_test(rc0.left + 4, rc0.top + 4), 0);
        assert_eq!(tb.tb_hit_test(rc1.left + 2, rc1.top + 4), -2);
        assert_eq!(tb.tb_hit_test(rc2.left + 4, rc2.top + 4), 2);

        // Draw calls include dropdown arrow and label
        let mut calls = Vec::new();
        tb.paint(&mut calls);
        assert!(calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::DrawDropDownArrow { .. })));
        assert!(calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::DrawText { text, .. } if text == "Back")));
    }
}
