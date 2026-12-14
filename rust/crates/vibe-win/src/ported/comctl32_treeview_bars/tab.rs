#![forbid(unsafe_code)]

//! 1:1 port of NT 5.1 `SysTabControl32` (`comctl32.dll`: `tab.h`, `tab.c`).

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;

use super::{
    ComctlDrawCall, Point, Rect, VisualStyleEra, G_CX_EDGE, G_CY_EDGE, VK_DOWN, VK_END, VK_HOME,
    VK_LEFT, VK_RIGHT, VK_TAB, VK_UP,
};

pub const WC_TABCONTROL: &str = "SysTabControl32";

// TabControl styles (commctrl.h)
pub const TCS_BOTTOM: u32 = 0x0002;
pub const TCS_MULTISELECT: u32 = 0x0004;
pub const TCS_FLATBUTTONS: u32 = 0x0008;
pub const TCS_FORCEICONLEFT: u32 = 0x0010;
pub const TCS_FORCELABELLEFT: u32 = 0x0020;
pub const TCS_HOTTRACK: u32 = 0x0040;
pub const TCS_VERTICAL: u32 = 0x0080;
pub const TCS_BUTTONS: u32 = 0x0100;
pub const TCS_MULTILINE: u32 = 0x0200;
pub const TCS_FIXEDWIDTH: u32 = 0x0400;
pub const TCS_RAGGEDRIGHT: u32 = 0x0800;
pub const TCS_SCROLLOPPOSITE: u32 = 0x0001;

// TabControl messages (commctrl.h)
pub const TCM_FIRST: u32 = 0x1300;
pub const TCM_GETITEMCOUNT: u32 = TCM_FIRST + 4;
pub const TCM_GETITEM: u32 = TCM_FIRST + 60;
pub const TCM_SETITEM: u32 = TCM_FIRST + 61;
pub const TCM_INSERTITEM: u32 = TCM_FIRST + 62;
pub const TCM_DELETEITEM: u32 = TCM_FIRST + 8;
pub const TCM_DELETEALLITEMS: u32 = TCM_FIRST + 9;
pub const TCM_GETITEMRECT: u32 = TCM_FIRST + 10;
pub const TCM_GETCURSEL: u32 = TCM_FIRST + 11;
pub const TCM_SETCURSEL: u32 = TCM_FIRST + 12;
pub const TCM_HITTEST: u32 = TCM_FIRST + 13;
pub const TCM_ADJUSTRECT: u32 = TCM_FIRST + 40;
pub const TCM_GETROWCOUNT: u32 = TCM_FIRST + 44;

// TCITEM mask flags
pub const TCIF_TEXT: u32 = 0x0001;
pub const TCIF_IMAGE: u32 = 0x0002;
pub const TCIF_RTLREADING: u32 = 0x0004;
pub const TCIF_PARAM: u32 = 0x0008;
pub const TCIF_STATE: u32 = 0x0010;

// TCITEM state flags
pub const TCIS_BUTTONPRESSED: u32 = 0x0001;
pub const TCIS_HIGHLIGHTED: u32 = 0x0002;

// TCM_HITTEST flags
pub const TCHT_NOWHERE: u32 = 0x0001;
pub const TCHT_ONITEMICON: u32 = 0x0002;
pub const TCHT_ONITEMLABEL: u32 = 0x0004;
pub const TCHT_ONITEM: u32 = TCHT_ONITEMICON | TCHT_ONITEMLABEL;

// UxTheme Tab parts/states
pub const TABP_TABITEM: i32 = 1;
pub const TABP_TABITEMLEFTEDGE: i32 = 2;
pub const TABP_TABITEMRIGHTEDGE: i32 = 3;
pub const TABP_PANE: i32 = 9;
pub const TIS_NORMAL: i32 = 1;
pub const TIS_HOT: i32 = 2;
pub const TIS_SELECTED: i32 = 3;

const AVG_CHAR_WIDTH: i32 = 7;

/// Win32 `TCITEM` structure.
// PORT-REF: comctl32.dll:tab.h:TC_ITEM
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcItem {
    pub mask: u32,
    pub dw_state: u32,
    pub dw_state_mask: u32,
    pub text: String,
    pub i_image: i32,
    pub l_param: isize,
}

impl Default for TcItem {
    fn default() -> Self {
        Self {
            mask: 0,
            dw_state: 0,
            dw_state_mask: 0,
            text: String::new(),
            i_image: -1,
            l_param: 0,
        }
    }
}

impl TcItem {
    pub fn with_text(text: impl Into<String>) -> Self {
        Self {
            mask: TCIF_TEXT,
            text: text.into(),
            i_image: -1,
            ..Self::default()
        }
    }
}

/// Win32 `TCHITTESTINFO` structure.
// PORT-REF: comctl32.dll:tab.c:Tab_OnHitTest
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TcHitTestInfo {
    pub pt: Point,
    pub flags: u32,
}

/// Internal tab item corresponding 1:1 to `TABITEM` in `tab.h`.
// PORT-REF: comctl32.dll:tab.h:TABITEM
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabItem {
    pub rc: Rect,
    pub i_image: i32,
    pub x_label: i32,
    pub y_label: i32,
    pub cx_label: i32,
    pub x_image: i32,
    pub y_image: i32,
    pub i_row: i32,
    pub text: String,
    pub dw_state: u32,
    pub l_param: isize,
}

/// 1:1 port of `TC` (`SysTabControl32`) from NT 5.1 `comctl32.dll`.
// PORT-REF: comctl32.dll:tab.h:TC
#[derive(Debug, Clone)]
pub struct SysTabControl32 {
    pub style: u32,
    pub era: VisualStyleEra,
    pub items: Vec<TabItem>,
    pub i_sel: i32,
    pub i_new_sel: i32,
    pub i_hot: i32,
    pub cx_item: i32,
    pub cx_min_tab: i32,
    pub cy_tabs: i32,
    pub cx_tabs: i32,
    pub cx_pad: i32,
    pub cy_pad: i32,
    pub i_last_row: i32,
    pub i_last_top_row: i32,
    pub has_image_list: bool,
    pub cx_image: i32,
    pub cy_image: i32,
    pub tm_height: i32,
    pub rc_client: Rect,
}

impl SysTabControl32 {
    /// Creates a new `SysTabControl32` with NT 5.1 default padding and tab metrics.
    // PORT-REF: comctl32.dll:tab.c:Tab_OnCreate
    pub fn new(style: u32, width: i32, height: i32, era: VisualStyleEra) -> Self {
        Self {
            style,
            era,
            items: Vec::new(),
            i_sel: -1,
            i_new_sel: -1,
            i_hot: -1,
            cx_item: 0,
            cx_min_tab: 32,
            cy_tabs: 22,
            cx_tabs: width,
            cx_pad: G_CX_EDGE * 3,
            cy_pad: (G_CY_EDGE * 3) / 2,
            i_last_row: 0,
            i_last_top_row: 0,
            has_image_list: false,
            cx_image: 16,
            cy_image: 16,
            tm_height: 14,
            rc_client: Rect::new(0, 0, width, height),
        }
    }

    pub fn set_image_list(&mut self, cx_image: i32, cy_image: i32) {
        self.has_image_list = cx_image > 0 && cy_image > 0;
        self.cx_image = cx_image;
        self.cy_image = cy_image;
        self.tab_calc_paint_metrics();
    }

    fn has_item_image(&self, item: &TabItem) -> bool {
        self.has_image_list && item.i_image != -1
    }

    /// Inserts a new tab at `i_item` (`TCM_INSERTITEM` / `Tab_OnInsertItem`).
    // PORT-REF: comctl32.dll:tab.c:Tab_OnInsertItem
    pub fn tab_on_insert_item(&mut self, i_item: i32, ptci: &TcItem) -> i32 {
        let index = if i_item < 0 {
            0
        } else {
            (i_item as usize).min(self.items.len())
        };

        let text = if (ptci.mask & TCIF_TEXT) != 0 {
            ptci.text.clone()
        } else {
            String::new()
        };
        let i_image = if (ptci.mask & TCIF_IMAGE) != 0 {
            ptci.i_image
        } else {
            -1
        };
        let l_param = if (ptci.mask & TCIF_PARAM) != 0 {
            ptci.l_param
        } else {
            0
        };
        let dw_state = if (ptci.mask & TCIF_STATE) != 0 {
            ptci.dw_state & ptci.dw_state_mask
        } else {
            0
        };

        self.items.insert(
            index,
            TabItem {
                rc: Rect::default(),
                i_image,
                x_label: 0,
                y_label: 0,
                cx_label: 0,
                x_image: 0,
                y_image: 0,
                i_row: 0,
                text,
                dw_state,
                l_param,
            },
        );

        if self.i_sel < 0 {
            self.i_sel = 0;
        } else if (index as i32) <= self.i_sel {
            self.i_sel += 1;
        }

        self.tab_calc_paint_metrics();
        index as i32
    }

    /// Returns the currently selected tab index (`TCM_GETCURSEL`).
    // PORT-REF: comctl32.dll:tab.c:Tab_WndProc
    pub const fn get_cur_sel(&self) -> i32 {
        self.i_sel
    }

    /// Changes the selected tab index and returns the previous selection (`TCM_SETCURSEL` / `ChangeSel`).
    // PORT-REF: comctl32.dll:tab.c:ChangeSel
    pub fn change_sel(&mut self, i_new_sel: i32) -> i32 {
        let count = self.items.len() as i32;
        if i_new_sel < -1 || i_new_sel >= count {
            return -1;
        }
        let i_old_sel = self.i_sel;
        if i_new_sel == i_old_sel {
            return i_old_sel;
        }
        self.i_sel = i_new_sel;
        self.tab_calc_paint_metrics();
        i_old_sel
    }

    /// Computes tab strip geometry, item rectangles, and row layout (`Tab_CalcPaintMetrics`).
    // PORT-REF: comctl32.dll:tab.c:Tab_CalcPaintMetrics
    pub fn tab_calc_paint_metrics(&mut self) {
        let count = self.items.len();
        if count == 0 {
            self.i_last_row = 0;
            self.i_last_top_row = 0;
            return;
        }

        let icon_h = if self.has_image_list { self.cy_image } else { 0 };
        self.cy_tabs = self.tm_height.max(icon_h) + self.cy_pad * 2 + G_CY_EDGE;

        let multi_line = (self.style & TCS_MULTILINE) != 0;
        let fixed_width = (self.style & TCS_FIXEDWIDTH) != 0;
        let max_x = self.rc_client.width().max(64);

        let mut x = G_CX_EDGE;
        let mut y = G_CY_EDGE;
        let mut row = 0;

        for idx in 0..count {
            let has_img = self.has_item_image(&self.items[idx]);
            let label_w = (self.items[idx].text.chars().count() as i32) * AVG_CHAR_WIDTH;
            let content_w = if has_img {
                self.cx_image + 4 + label_w
            } else {
                label_w
            };
            let tab_w = if fixed_width && self.cx_item > 0 {
                self.cx_item
            } else {
                (content_w + self.cx_pad * 2).max(self.cx_min_tab)
            };

            if multi_line && x > G_CX_EDGE && x + tab_w > max_x - G_CX_EDGE {
                x = G_CX_EDGE;
                y += self.cy_tabs;
                row += 1;
            }

            let rc = Rect::new(x, y, x + tab_w, y + self.cy_tabs);
            let x_image = self.cx_pad;
            let x_label = if has_img {
                self.cx_pad + self.cx_image + 4
            } else {
                (tab_w - label_w) / 2
            };
            let y_image = (self.cy_tabs - self.cy_image) / 2;
            let y_label = (self.cy_tabs - self.tm_height) / 2;

            let item = &mut self.items[idx];
            item.rc = rc;
            item.i_row = row;
            item.x_image = x_image;
            item.y_image = y_image;
            item.x_label = x_label;
            item.y_label = y_label;
            item.cx_label = label_w;

            x += tab_w;
        }

        self.i_last_row = row;
        self.i_last_top_row = row;
    }

    /// Converts between window rectangle and display area rectangle (`TCM_ADJUSTRECT` / `Tab_OnAdjustRect`).
    // PORT-REF: comctl32.dll:tab.c:Tab_OnAdjustRect
    pub fn tab_on_adjust_rect(&mut self, f_grow: bool, prc: &mut Rect) {
        self.tab_calc_paint_metrics();

        let idy = if (self.style & TCS_BUTTONS) != 0 {
            self.items.last().map(|it| it.rc.bottom).unwrap_or(0)
        } else {
            self.cy_tabs * (self.i_last_row + 1)
        };

        if f_grow {
            prc.top -= idy;
            prc.inflate(G_CX_EDGE * 2, G_CY_EDGE * 2);
        } else {
            prc.top += idy;
            prc.inflate(-(G_CX_EDGE * 2), -(G_CY_EDGE * 2));
        }

        if (self.style & TCS_SCROLLOPPOSITE) != 0 {
            let mut opp_dy = self.cy_tabs * (self.i_last_row - self.i_last_top_row);
            if !f_grow {
                opp_dy = -opp_dy;
            }
            prc.offset(0, opp_dy);
        }
    }

    /// Hit-tests `(x, y)` against tab items (`TCM_HITTEST` / `Tab_OnHitTest`).
    // PORT-REF: comctl32.dll:tab.c:Tab_OnHitTest
    pub fn tab_on_hit_test(&self, info: &mut TcHitTestInfo) -> i32 {
        let pt = info.pt;
        for (i, item) in self.items.iter().enumerate() {
            if item.rc.contains(pt) {
                let rel_x = pt.x - item.rc.left;
                info.flags = TCHT_ONITEM;
                if rel_x > item.x_label && rel_x < item.x_label + item.cx_label {
                    info.flags = TCHT_ONITEMLABEL;
                } else if self.has_item_image(item)
                    && rel_x > item.x_image
                    && rel_x < item.x_image + self.cx_image
                {
                    info.flags = TCHT_ONITEMICON;
                }
                return i as i32;
            }
        }
        info.flags = TCHT_NOWHERE;
        -1
    }

    /// Handles keyboard navigation (`Left`, `Right`, `Home`, `End`, and `Ctrl+Tab` / `Ctrl+Shift+Tab`).
    // PORT-REF: comctl32.dll:tab.c:Tab_OnKeyDown
    pub fn tab_on_key_down(&mut self, mut vk: u32, ctrl_down: bool, shift_down: bool) -> bool {
        let count = self.items.len() as i32;
        if count == 0 {
            return false;
        }

        if vk == VK_TAB && ctrl_down {
            let cur = if self.i_sel < 0 { 0 } else { self.i_sel };
            let next = if shift_down {
                (cur - 1).rem_euclid(count)
            } else {
                (cur + 1).rem_euclid(count)
            };
            self.change_sel(next);
            return true;
        }

        if (self.style & TCS_VERTICAL) != 0 {
            vk = match vk {
                VK_LEFT => VK_DOWN,
                VK_RIGHT => VK_UP,
                VK_DOWN => VK_RIGHT,
                VK_UP => VK_LEFT,
                other => other,
            };
        }

        let mut i_start = self.i_sel;
        match vk {
            VK_LEFT => {
                i_start -= 1;
            }
            VK_RIGHT => {
                i_start += 1;
            }
            VK_HOME => {
                i_start = 0;
            }
            VK_END => {
                i_start = count - 1;
            }
            _ => return false,
        }

        if i_start >= 0 && i_start < count {
            self.change_sel(i_start);
        }
        true
    }

    /// Emits draw calls for the tab strip and pane (`Tab_Paint`).
    // PORT-REF: comctl32.dll:tab.c:Tab_Paint
    pub fn tab_paint(&mut self, calls: &mut Vec<ComctlDrawCall>) {
        self.tab_calc_paint_metrics();

        let mut pane_rc = self.rc_client;
        pane_rc.top += self.cy_tabs * (self.i_last_row + 1);
        if self.era.is_themed() {
            calls.push(ComctlDrawCall::DrawThemeBackground {
                class: "Tab",
                part_id: TABP_PANE,
                state_id: 1,
                rc: pane_rc,
            });
        } else {
            calls.push(ComctlDrawCall::DrawEdge {
                rc: pane_rc,
                edge: 0x0005, // EDGE_RAISED
                flags: 0x000F, // BF_RECT
            });
        }

        let count = self.items.len();
        for (idx, item) in self.items.iter().enumerate() {
            let selected = idx as i32 == self.i_sel;
            let hot = idx as i32 == self.i_hot;
            let mut rc = item.rc;
            if selected {
                rc.top -= G_CY_EDGE;
                rc.left -= G_CX_EDGE;
                rc.right += G_CX_EDGE;
            }

            if self.era.is_themed() {
                let part_id = if idx == 0 {
                    TABP_TABITEMLEFTEDGE
                } else if idx + 1 == count {
                    TABP_TABITEMRIGHTEDGE
                } else {
                    TABP_TABITEM
                };
                let state_id = if selected {
                    TIS_SELECTED
                } else if hot {
                    TIS_HOT
                } else {
                    TIS_NORMAL
                };
                calls.push(ComctlDrawCall::DrawThemeBackground {
                    class: "Tab",
                    part_id,
                    state_id,
                    rc,
                });
            } else {
                calls.push(ComctlDrawCall::FillRect {
                    rc,
                    color: 0x00C0_C0C0,
                });
                calls.push(ComctlDrawCall::DrawEdge {
                    rc,
                    edge: 0x0005,
                    flags: 0x0007, // BF_LEFT | BF_TOP | BF_RIGHT
                });
            }

            if self.has_item_image(item) {
                calls.push(ComctlDrawCall::DrawIcon {
                    rc: Rect::new(
                        item.rc.left + item.x_image,
                        item.rc.top + item.y_image,
                        item.rc.left + item.x_image + self.cx_image,
                        item.rc.top + item.y_image + self.cy_image,
                    ),
                    image_index: item.i_image,
                    disabled: false,
                });
            }

            calls.push(ComctlDrawCall::DrawText {
                rc: Rect::new(
                    item.rc.left + item.x_label,
                    item.rc.top + item.y_label,
                    item.rc.left + item.x_label + item.cx_label,
                    item.rc.bottom,
                ),
                text: item.text.clone(),
                color: 0x0000_0000,
                bold: false,
                flags: 0,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_select_adjustrect_hittest_and_keyboard() {
        let mut tc = SysTabControl32::new(0, 320, 200, VisualStyleEra::LunaXp);
        assert_eq!(tc.tab_on_insert_item(0, &TcItem::with_text("General")), 0);
        assert_eq!(tc.tab_on_insert_item(1, &TcItem::with_text("Security")), 1);
        assert_eq!(tc.tab_on_insert_item(2, &TcItem::with_text("Details")), 2);

        assert_eq!(tc.get_cur_sel(), 0);
        assert_eq!(tc.change_sel(1), 0);
        assert_eq!(tc.get_cur_sel(), 1);

        // TCM_ADJUSTRECT shrink and grow roundtrip
        let orig = Rect::new(0, 0, 320, 200);
        let mut display = orig;
        tc.tab_on_adjust_rect(false, &mut display);
        assert!(display.top > orig.top);
        assert_eq!(display.left, orig.left + G_CX_EDGE * 2);
        assert_eq!(display.right, orig.right - G_CX_EDGE * 2);

        let mut grown = display;
        tc.tab_on_adjust_rect(true, &mut grown);
        assert_eq!(grown, orig);

        // TCM_HITTEST on second tab label
        let tab1_rc = tc.items[1].rc;
        let mut hti = TcHitTestInfo {
            pt: Point::new(tab1_rc.left + tc.items[1].x_label + 2, tab1_rc.top + 8),
            flags: 0,
        };
        assert_eq!(tc.tab_on_hit_test(&mut hti), 1);
        assert_eq!(hti.flags, TCHT_ONITEMLABEL);

        // Keyboard Left/Right and Ctrl+Tab wrap-around
        tc.tab_on_key_down(VK_RIGHT, false, false);
        assert_eq!(tc.get_cur_sel(), 2);
        tc.tab_on_key_down(VK_TAB, true, false); // wraps 2 -> 0
        assert_eq!(tc.get_cur_sel(), 0);
        tc.tab_on_key_down(VK_TAB, true, true); // Shift+Ctrl+Tab wraps 0 -> 2
        assert_eq!(tc.get_cur_sel(), 2);
        tc.tab_on_key_down(VK_LEFT, false, false);
        assert_eq!(tc.get_cur_sel(), 1);
    }
}
