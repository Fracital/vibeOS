//! 1:1 port of Microsoft NT 5.1 `SysHeader32` (`shell/comctl32/v6/header.c`).

use alloc::string::String;
use alloc::vec::Vec;

// PORT-REF: comctl32.dll:commctrl.h:HDM_FIRST
pub const HDM_FIRST: u32 = 0x1200;
pub const HDM_GETITEMCOUNT: u32 = HDM_FIRST;
pub const HDM_INSERTITEMA: u32 = HDM_FIRST + 1;
pub const HDM_DELETEITEM: u32 = HDM_FIRST + 2;
pub const HDM_GETITEMA: u32 = HDM_FIRST + 3;
pub const HDM_SETITEMA: u32 = HDM_FIRST + 4;
pub const HDM_LAYOUT: u32 = HDM_FIRST + 5;
pub const HDM_HITTEST: u32 = HDM_FIRST + 6;
pub const HDM_GETITEMRECT: u32 = HDM_FIRST + 7;
pub const HDM_INSERTITEMW: u32 = HDM_FIRST + 10;
pub const HDM_GETITEMW: u32 = HDM_FIRST + 11;
pub const HDM_SETITEMW: u32 = HDM_FIRST + 12;
pub const HDM_ORDERTOINDEX: u32 = HDM_FIRST + 15;
pub const HDM_INSERTITEM: u32 = HDM_INSERTITEMW;
pub const HDM_GETITEM: u32 = HDM_GETITEMW;
pub const HDM_SETITEM: u32 = HDM_SETITEMW;

// Header control styles (HDS_*)
pub const HDS_HORZ: u32 = 0x0000;
pub const HDS_BUTTONS: u32 = 0x0002;
pub const HDS_HOTTRACK: u32 = 0x0004;
pub const HDS_HIDDEN: u32 = 0x0008;
pub const HDS_DRAGDROP: u32 = 0x0040;
pub const HDS_FULLDRAG: u32 = 0x0080;
pub const HDS_FILTERBAR: u32 = 0x0100;
pub const HDS_FLAT: u32 = 0x0200;

// Header item mask flags (HDI_*)
pub const HDI_WIDTH: u32 = 0x0001;
pub const HDI_HEIGHT: u32 = HDI_WIDTH;
pub const HDI_TEXT: u32 = 0x0002;
pub const HDI_FORMAT: u32 = 0x0004;
pub const HDI_LPARAM: u32 = 0x0008;
pub const HDI_BITMAP: u32 = 0x0010;
pub const HDI_IMAGE: u32 = 0x0020;
pub const HDI_DI_SETITEM: u32 = 0x0040;
pub const HDI_ORDER: u32 = 0x0080;
pub const HDI_FILTER: u32 = 0x0100;
pub const HDI_ALL95: u32 = 0x001f;
pub const HDI_ALL: u32 = 0x01ff;

// Header item format flags (HDF_*)
pub const HDF_LEFT: u32 = 0x0000;
pub const HDF_RIGHT: u32 = 0x0001;
pub const HDF_CENTER: u32 = 0x0002;
pub const HDF_JUSTIFYMASK: u32 = 0x0003;
pub const HDF_RTLREADING: u32 = 0x0004;
pub const HDF_SORTDOWN: u32 = 0x0200;
pub const HDF_SORTUP: u32 = 0x0400;
pub const HDF_IMAGE: u32 = 0x0800;
pub const HDF_BITMAP_ON_RIGHT: u32 = 0x1000;
pub const HDF_BITMAP: u32 = 0x2000;
pub const HDF_STRING: u32 = 0x4000;
pub const HDF_OWNERDRAW: u32 = 0x8000;

// Header hit-test flags (HHT_*)
pub const HHT_NOWHERE: u32 = 0x0001;
pub const HHT_ONHEADER: u32 = 0x0002;
pub const HHT_ONDIVIDER: u32 = 0x0004;
pub const HHT_ONDIVOPEN: u32 = 0x0008;
pub const HHT_ONFILTER: u32 = 0x0010;
pub const HHT_ONFILTERBUTTON: u32 = 0x0020;
pub const HHT_ABOVE: u32 = 0x0100;
pub const HHT_BELOW: u32 = 0x0200;
pub const HHT_TORIGHT: u32 = 0x0400;
pub const HHT_TOLEFT: u32 = 0x0800;

// Header notification codes (HDN_*)
pub const HDN_FIRST: u32 = 0u32.wrapping_sub(300);
pub const HDN_ITEMCHANGINGA: u32 = HDN_FIRST;
pub const HDN_ITEMCHANGEDA: u32 = HDN_FIRST.wrapping_sub(1);
pub const HDN_ITEMCLICKA: u32 = HDN_FIRST.wrapping_sub(2);
pub const HDN_ITEMDBLCLICKA: u32 = HDN_FIRST.wrapping_sub(3);
pub const HDN_DIVIDERDBLCLICKA: u32 = HDN_FIRST.wrapping_sub(5);
pub const HDN_BEGINTRACKA: u32 = HDN_FIRST.wrapping_sub(6);
pub const HDN_ENDTRACKA: u32 = HDN_FIRST.wrapping_sub(7);
pub const HDN_TRACKA: u32 = HDN_FIRST.wrapping_sub(8);
pub const HDN_ITEMCHANGINGW: u32 = HDN_FIRST.wrapping_sub(20);
pub const HDN_ITEMCHANGEDW: u32 = HDN_FIRST.wrapping_sub(21);
pub const HDN_ITEMCLICKW: u32 = HDN_FIRST.wrapping_sub(22);
pub const HDN_ITEMDBLCLICKW: u32 = HDN_FIRST.wrapping_sub(23);
pub const HDN_DIVIDERDBLCLICKW: u32 = HDN_FIRST.wrapping_sub(25);
pub const HDN_BEGINTRACKW: u32 = HDN_FIRST.wrapping_sub(26);
pub const HDN_ENDTRACKW: u32 = HDN_FIRST.wrapping_sub(27);
pub const HDN_TRACKW: u32 = HDN_FIRST.wrapping_sub(28);
pub const HDN_ITEMCHANGING: u32 = HDN_ITEMCHANGINGW;
pub const HDN_ITEMCHANGED: u32 = HDN_ITEMCHANGEDW;
pub const HDN_ITEMCLICK: u32 = HDN_ITEMCLICKW;
pub const HDN_ITEMDBLCLICK: u32 = HDN_ITEMDBLCLICKW;
pub const HDN_DIVIDERDBLCLICK: u32 = HDN_DIVIDERDBLCLICKW;
pub const HDN_BEGINTRACK: u32 = HDN_BEGINTRACKW;
pub const HDN_ENDTRACK: u32 = HDN_ENDTRACKW;
pub const HDN_TRACK: u32 = HDN_TRACKW;

pub const SWP_NOZORDER: u32 = 0x0004;
pub const SWP_NOACTIVATE: u32 = 0x0010;

pub const DEFAULT_CY_CHAR: i32 = 14;
pub const DEFAULT_CX_CHAR: i32 = 7;
pub const DEFAULT_CY_EDGE: i32 = 2;
pub const DEFAULT_CX_EDGE: i32 = 2;
pub const DEFAULT_CX_BORDER: i32 = 1;
pub const DEFAULT_CX_LABEL_MARGIN: i32 = 2;
pub const DEFAULT_CX_DIVIDER_SLOP: i32 = 8;

/// Win32 `POINT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

/// Win32 `RECT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub fn offset(&mut self, dx: i32, dy: i32) {
        self.left += dx;
        self.right += dx;
        self.top += dy;
        self.bottom += dy;
    }

    pub fn intersect(&self, other: &Rect) -> Option<Rect> {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right);
        let bottom = self.bottom.min(other.bottom);
        if right > left && bottom > top {
            Some(Rect::new(left, top, right, bottom))
        } else {
            None
        }
    }

    pub fn union(&self, other: &Rect) -> Rect {
        if self.is_empty() {
            return *other;
        }
        if other.is_empty() {
            return *self;
        }
        Rect::new(
            self.left.min(other.left),
            self.top.min(other.top),
            self.right.max(other.right),
            self.bottom.max(other.bottom),
        )
    }
}

/// Win32 `WINDOWPOS` subset returned by `HDM_LAYOUT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowPos {
    pub x: i32,
    pub y: i32,
    pub cx: i32,
    pub cy: i32,
    pub flags: u32,
}

/// Horizontal text alignment decoded from `HDF_JUSTIFYMASK` / `LVCFMT_JUSTIFYMASK`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TextAlign {
    #[default]
    Left,
    Right,
    Center,
}

impl TextAlign {
    pub fn from_fmt(fmt: u32) -> Self {
        match fmt & HDF_JUSTIFYMASK {
            HDF_RIGHT => Self::Right,
            HDF_CENTER => Self::Center,
            _ => Self::Left,
        }
    }
}

/// Win32 `HDITEM` (`commctrl.h`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HdItem {
    pub mask: u32,
    pub width: i32,
    pub text: String,
    pub fmt: u32,
    pub i_image: i32,
    pub i_order: i32,
    pub l_param: isize,
}

impl HdItem {
    pub fn new_text(text: impl Into<String>, width: i32, fmt: u32) -> Self {
        Self {
            mask: HDI_TEXT | HDI_WIDTH | HDI_FORMAT,
            width,
            text: text.into(),
            fmt: fmt | HDF_STRING,
            i_image: -1,
            i_order: 0,
            l_param: 0,
        }
    }
}

/// Win32 `HDHITTESTINFO` (`commctrl.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HdHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub i_item: i32,
}

/// Win32 `HDLAYOUT` (`commctrl.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HdLayout {
    pub rect: Rect,
    pub window_pos: WindowPos,
}

/// Notification record corresponding to `NMHEADER` (`HD_NOTIFY`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HdNotify {
    pub code: u32,
    pub i_item: i32,
    pub i_button: i32,
    pub item: Option<HdItem>,
}

/// Internal header item (`HDI` in `header.c:20-39`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hdi {
    /// Right edge (divider x position) in header client coordinates.
    pub x: i32,
    pub cxy: i32,
    pub fmt: u32,
    pub text: String,
    pub i_image: i32,
    pub l_param: isize,
}

/// Ported `SysHeader32` control (`HD` in `header.c:41-90`).
#[derive(Debug, Clone)]
pub struct SysHeader32 {
    pub style: u32,
    pub client_rect: Rect,
    pub cy_char: i32,
    pub cx_char: i32,
    pub cy_edge: i32,
    pub cx_divider_slop: i32,
    pub i_text_margin: i32,
    pub i_bm_margin: i32,
    pub items: Vec<Hdi>,
    pub order: Option<Vec<usize>>,
    // Tracking state from header.c:56-66
    pub i_track: i32,
    pub b_track_press: bool,
    pub flags_track: u32,
    pub dx_track: i32,
    pub x_track: i32,
    pub x_min_track: i32,
    pub x_track_old_width: i32,
    pub i_hot: i32,
    pub notifications: Vec<HdNotify>,
}

impl Default for SysHeader32 {
    fn default() -> Self {
        Self::new(HDS_HORZ | HDS_BUTTONS | HDS_FULLDRAG)
    }
}

impl SysHeader32 {
    // PORT-REF: comctl32.dll:header.c:Header_OnCreate
    pub fn new(style: u32) -> Self {
        Self {
            style,
            client_rect: Rect::new(0, 0, 640, DEFAULT_CY_CHAR + 2 * DEFAULT_CY_EDGE),
            cy_char: DEFAULT_CY_CHAR,
            cx_char: DEFAULT_CX_CHAR,
            cy_edge: DEFAULT_CY_EDGE,
            cx_divider_slop: DEFAULT_CX_DIVIDER_SLOP,
            i_text_margin: 3 * DEFAULT_CX_LABEL_MARGIN,
            i_bm_margin: 3 * DEFAULT_CX_LABEL_MARGIN,
            items: Vec::new(),
            order: None,
            i_track: -1,
            b_track_press: false,
            flags_track: 0,
            dx_track: 0,
            x_track: 0,
            x_min_track: 0,
            x_track_old_width: 0,
            i_hot: -1,
            notifications: Vec::new(),
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_GetCount
    pub fn item_count(&self) -> usize {
        self.items.len()
    }

    pub fn take_notifications(&mut self) -> Vec<HdNotify> {
        core::mem::take(&mut self.notifications)
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnGetItemOrder
    pub fn get_item_order(&self, index: usize) -> Option<usize> {
        if index >= self.items.len() {
            return None;
        }
        if let Some(ref order) = self.order {
            order.iter().position(|&v| v == index)
        } else {
            Some(index)
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_ItemOrderToIndex
    pub fn order_to_index(&self, i_order: usize) -> Option<usize> {
        if i_order >= self.items.len() {
            return None;
        }
        if let Some(ref order) = self.order {
            order.get(i_order).copied()
        } else {
            Some(i_order)
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_InitOrderArray
    fn init_order_array(&mut self) {
        if self.order.is_none() {
            self.order = Some((0..self.items.len()).collect());
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_ShiftItems
    fn shift_items(&mut self, start_order: usize, dx: i32) {
        if dx == 0 {
            return;
        }
        let count = self.items.len();
        for ord in start_order..count {
            if let Some(idx) = self.order_to_index(ord) {
                self.items[idx].x += dx;
            }
        }
    }

    // PORT-REF: comctl32.dll:header.c:HDDragFullWindows
    fn drag_full_windows(&self) -> bool {
        (self.style & HDS_FULLDRAG) != 0
    }

    // PORT-REF: comctl32.dll:header.c:Header_IsTracking
    pub fn is_tracking(&self) -> bool {
        self.flags_track != 0
    }

    // PORT-REF: comctl32.dll:header.c:Header_SendChange
    fn send_change(&mut self, i: i32, code: u32, item: Option<HdItem>) -> bool {
        self.notifications.push(HdNotify {
            code,
            i_item: i,
            i_button: 0,
            item,
        });
        true
    }

    // PORT-REF: comctl32.dll:header.c:Header_Notify
    fn notify(&mut self, i: i32, i_button: i32, code: u32) -> bool {
        self.notifications.push(HdNotify {
            code,
            i_item: i,
            i_button,
            item: None,
        });
        true
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnInsertItem
    pub fn insert_item(&mut self, i: i32, pitem: &HdItem) -> i32 {
        if i < 0 || pitem.mask == 0 {
            return -1;
        }

        let cxy = pitem.width.max(0);
        let mut x = cxy;
        let idx = (i as usize).min(self.items.len());

        let mut i_order = idx;
        if (pitem.mask & HDI_ORDER) != 0 {
            let req = pitem.i_order;
            if req >= 0 && (req as usize) != idx && (req as usize) <= self.items.len() {
                self.init_order_array();
                i_order = req as usize;
            }
        }

        if i_order > 0 {
            if let Some(prev_idx) = self.order_to_index(i_order - 1) {
                x += self.items[prev_idx].x;
            }
        }

        self.shift_items(i_order, cxy);

        if let Some(ref mut order) = self.order {
            for slot in order.iter_mut() {
                if *slot >= idx {
                    *slot += 1;
                }
            }
            order.insert(i_order, idx);
        }

        let mut fmt = pitem.fmt;
        let text = if (pitem.mask & HDI_TEXT) != 0 {
            if (fmt & HDF_OWNERDRAW) == 0 {
                fmt |= HDF_STRING;
            }
            pitem.text.clone()
        } else {
            fmt &= !HDF_STRING;
            String::new()
        };

        let i_image = if (pitem.mask & HDI_IMAGE) != 0 {
            if (fmt & HDF_OWNERDRAW) == 0 {
                fmt |= HDF_IMAGE;
            }
            pitem.i_image
        } else {
            -1
        };

        let hdi = Hdi {
            x,
            cxy,
            fmt,
            text,
            i_image,
            l_param: if (pitem.mask & HDI_LPARAM) != 0 {
                pitem.l_param
            } else {
                0
            },
        };

        self.items.insert(idx, hdi);
        idx as i32
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnDeleteItem
    pub fn delete_item(&mut self, i: i32) -> bool {
        if i < 0 || (i as usize) >= self.items.len() {
            return false;
        }
        let idx = i as usize;
        let cxy = self.items[idx].cxy;
        let Some(i_order) = self.get_item_order(idx) else {
            return false;
        };

        self.shift_items(i_order, -cxy);
        self.items.remove(idx);

        if let Some(ref mut order) = self.order {
            order.remove(i_order);
            for slot in order.iter_mut() {
                if *slot > idx {
                    *slot -= 1;
                }
            }
        }
        true
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnGetItem
    pub fn get_item(&self, i: i32, mask_in: u32) -> Option<HdItem> {
        if i < 0 || (i as usize) >= self.items.len() {
            return None;
        }
        let idx = i as usize;
        let mut mask = mask_in;
        if (mask & !HDI_ALL) != 0 {
            mask &= HDI_ALL95;
        }

        let hdi = &self.items[idx];
        let mut out = HdItem {
            mask,
            ..HdItem::default()
        };
        if (mask & HDI_WIDTH) != 0 {
            out.width = hdi.cxy;
        }
        if (mask & HDI_FORMAT) != 0 {
            out.fmt = hdi.fmt;
        }
        if (mask & HDI_ORDER) != 0 {
            out.i_order = self.get_item_order(idx).unwrap_or(idx) as i32;
        }
        if (mask & HDI_LPARAM) != 0 {
            out.l_param = hdi.l_param;
        }
        if (mask & HDI_TEXT) != 0 {
            out.text = hdi.text.clone();
        }
        if (mask & HDI_IMAGE) != 0 {
            out.i_image = hdi.i_image;
        }
        Some(out)
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnSetItemOrder
    pub fn set_item_order(&mut self, index: usize, new_order: usize) {
        if index >= self.items.len() || new_order >= self.items.len() {
            return;
        }
        self.init_order_array();
        let Some(cur_order) = self.get_item_order(index) else {
            return;
        };
        if cur_order == new_order {
            return;
        }

        let cxy = self.items[index].cxy;
        self.shift_items(cur_order + 1, -cxy);
        if let Some(ref mut order) = self.order {
            order.remove(cur_order);
            order.insert(new_order, index);
        }
        self.shift_items(new_order + 1, cxy);

        let new_x = if new_order == 0 {
            cxy
        } else {
            let prev_idx = self.order_to_index(new_order - 1).unwrap_or(0);
            self.items[prev_idx].x + cxy
        };
        self.items[index].x = new_x;
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnSetItem
    pub fn set_item(&mut self, i: i32, pitem: &HdItem) -> bool {
        if i < 0 || (i as usize) >= self.items.len() {
            return false;
        }
        let idx = i as usize;
        let mask = pitem.mask;
        if mask == 0 {
            return true;
        }

        if !self.send_change(i, HDN_ITEMCHANGING, Some(pitem.clone())) {
            return false;
        }

        if (mask & HDI_WIDTH) != 0 {
            let cxy = pitem.width.max(0);
            let dx = cxy - self.items[idx].cxy;
            self.items[idx].cxy = cxy;
            if let Some(i_order) = self.get_item_order(idx) {
                self.shift_items(i_order, dx);
            }
        }
        if (mask & HDI_FORMAT) != 0 {
            self.items[idx].fmt = pitem.fmt;
        }
        if (mask & HDI_LPARAM) != 0 {
            self.items[idx].l_param = pitem.l_param;
        }
        if (mask & HDI_TEXT) != 0 {
            self.items[idx].text = pitem.text.clone();
            if (self.items[idx].fmt & HDF_OWNERDRAW) == 0 {
                self.items[idx].fmt |= HDF_STRING;
            }
        }
        if (mask & HDI_IMAGE) != 0 {
            self.items[idx].i_image = pitem.i_image;
        }
        if (mask & HDI_ORDER) != 0 && pitem.i_order >= 0 && (pitem.i_order as usize) < self.items.len() {
            self.set_item_order(idx, pitem.i_order as usize);
        }

        self.send_change(i, HDN_ITEMCHANGED, Some(pitem.clone()));
        true
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnLayout
    pub fn layout(&mut self, prc: Rect) -> HdLayout {
        let mut cy_header = self.cy_char + 2 * self.cy_edge;
        if (self.style & HDS_HIDDEN) != 0 {
            cy_header = 0;
        }

        let wpos = WindowPos {
            x: prc.left,
            y: prc.top,
            cx: prc.width(),
            cy: cy_header,
            flags: SWP_NOZORDER | SWP_NOACTIVATE,
        };
        let remaining = Rect::new(prc.left, prc.top + cy_header, prc.right, prc.bottom);
        self.client_rect = Rect::new(0, 0, wpos.cx, wpos.cy);

        HdLayout {
            rect: remaining,
            window_pos: wpos,
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnGetItemRect
    pub fn get_item_rect(&self, i: i32) -> Option<Rect> {
        if i < 0 || (i as usize) >= self.items.len() {
            return None;
        }
        let hdi = &self.items[i as usize];
        Some(Rect::new(
            hdi.x - hdi.cxy,
            self.client_rect.top,
            hdi.x,
            self.client_rect.bottom,
        ))
    }

    // PORT-REF: comctl32.dll:header.c:Header_HitTest
    pub fn hit_test_xy(&self, x: i32, y: i32) -> (i32, u32) {
        let rc = self.client_rect;
        let mut flags = 0u32;
        let mut i_out = -1i32;

        if x < rc.left {
            flags |= HHT_TOLEFT;
        } else if x >= rc.right {
            flags |= HHT_TORIGHT;
        }
        if y < rc.top {
            flags |= HHT_ABOVE;
        } else if y >= rc.bottom {
            flags |= HHT_BELOW;
        }

        if flags == 0 {
            let c_items = self.items.len();
            let mut x_prev = 0i32;
            let mut prev_zero = false;
            let mut found_order = c_items;

            for ord in 0..=c_items {
                let x_item = if ord == c_items {
                    rc.right
                } else {
                    let idx = self.order_to_index(ord).unwrap_or(ord);
                    self.items[idx].x
                };

                if x_item == x_prev {
                    prev_zero = true;
                    continue;
                }

                let cx_slop = ((x_item - x_prev) / 4).min(self.cx_divider_slop);

                if x >= x_prev && x < x_item {
                    flags = HHT_ONHEADER;
                    found_order = ord;

                    if ord > 0 && x < x_prev + cx_slop {
                        found_order = ord - 1;
                        flags = HHT_ONDIVIDER;
                        if prev_zero && x > x_prev {
                            flags = HHT_ONDIVOPEN;
                        }
                    } else if ord < c_items && x >= x_item - cx_slop {
                        flags = HHT_ONDIVIDER;
                    }
                    break;
                }

                prev_zero = false;
                x_prev = x_item;
            }

            if found_order == c_items {
                i_out = -1;
                flags = HHT_NOWHERE;
            } else {
                i_out = self.order_to_index(found_order).unwrap_or(found_order) as i32;
            }
        }

        (i_out, flags)
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnHitTest
    pub fn hit_test(&self, info: &mut HdHitTestInfo) -> i32 {
        let (i_item, flags) = self.hit_test_xy(info.pt.x, info.pt.y);
        info.i_item = i_item;
        info.flags = flags;
        i_item
    }

    // PORT-REF: comctl32.dll:header.c:Header_PinDividerPos
    pub fn pin_divider_pos(&self, x: i32) -> i32 {
        let pinned = x + self.dx_track;
        if pinned < self.x_min_track {
            self.x_min_track
        } else {
            pinned
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnLButtonDown
    pub fn on_lbutton_down(&mut self, double_click: bool, x: i32, y: i32) {
        let (i, flags) = self.hit_test_xy(x, y);

        if (flags & HHT_ONDIVIDER) != 0 && double_click {
            self.send_change(i, HDN_DIVIDERDBLCLICK, None);
        }

        if (flags & (HHT_ONDIVIDER | HHT_ONHEADER | HHT_ONDIVOPEN)) != 0 && !double_click {
            self.i_track = i;
            self.flags_track = flags;
            self.x_track = x;
        }

        if (flags & (HHT_ONDIVIDER | HHT_ONDIVOPEN)) != 0 && !double_click {
            if i >= 0 && (i as usize) < self.items.len() {
                let hdi = &self.items[i as usize];
                self.x_min_track = hdi.x - hdi.cxy;
                self.x_track = hdi.x;
                self.dx_track = self.x_track - x;
                self.x_track_old_width = hdi.cxy;

                let hd = HdItem {
                    mask: HDI_WIDTH,
                    width: self.x_track_old_width,
                    ..HdItem::default()
                };
                if !self.send_change(i, HDN_BEGINTRACK, Some(hd)) {
                    self.flags_track = 0;
                    return;
                }
            }
        } else if (flags & HHT_ONHEADER) != 0 && (self.style & HDS_BUTTONS) != 0 {
            if double_click {
                self.send_change(i, HDN_ITEMDBLCLICK, None);
            } else {
                self.b_track_press = true;
            }
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnMouseMove
    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        if (self.style & HDS_HOTTRACK) != 0 && (self.style & HDS_BUTTONS) != 0 {
            let (i, _) = self.hit_test_xy(x, y);
            self.i_hot = i;
        }

        if !self.is_tracking() {
            return;
        }

        if (self.flags_track & (HHT_ONDIVIDER | HHT_ONDIVOPEN)) != 0 {
            let pinned_x = self.pin_divider_pos(x);
            let width = pinned_x - self.x_min_track;
            let hd = HdItem {
                mask: HDI_WIDTH,
                width,
                ..HdItem::default()
            };

            if !self.send_change(self.i_track, HDN_TRACK, Some(hd.clone())) {
                self.flags_track = 0;
                return;
            }

            if self.drag_full_windows() {
                self.set_item(self.i_track, &hd);
            }

            self.x_track = width + self.x_min_track;
        } else if (self.flags_track & HHT_ONHEADER) != 0 {
            let (i, flags) = self.hit_test_xy(x, y);
            if (flags & HHT_ONHEADER) != 0 && i == self.i_track {
                if (self.style & HDS_BUTTONS) != 0 {
                    self.b_track_press = true;
                }
            } else if self.b_track_press && (self.style & HDS_BUTTONS) != 0 {
                self.b_track_press = false;
            }
        }
    }

    // PORT-REF: comctl32.dll:header.c:Header_OnLButtonUp
    pub fn on_lbutton_up(&mut self, _x: i32, _y: i32) {
        if !self.is_tracking() {
            return;
        }

        if (self.flags_track & (HHT_ONDIVIDER | HHT_ONDIVOPEN)) != 0 {
            let item = HdItem {
                mask: HDI_WIDTH,
                width: self.x_track - self.x_min_track,
                ..HdItem::default()
            };

            if self.send_change(self.i_track, HDN_ENDTRACK, Some(item.clone())) {
                self.set_item(self.i_track, &item);
            }
        } else if (self.flags_track & HHT_ONHEADER) != 0 && self.b_track_press {
            self.notify(self.i_track, 0, HDN_ITEMCLICK);
            self.b_track_press = false;
        }

        self.flags_track = 0;
    }

    /// Toggles `HDF_SORTUP` / `HDF_SORTDOWN` on `col_idx` and clears sort flags on other columns.
    /// Returns `true` for ascending (`HDF_SORTUP`) and `false` for descending (`HDF_SORTDOWN`).
    // PORT-REF: comctl32.dll:header.c:Header_DrawItem
    pub fn toggle_sort_column(&mut self, col_idx: usize) -> Option<bool> {
        if col_idx >= self.items.len() {
            return None;
        }
        let was_up = (self.items[col_idx].fmt & HDF_SORTUP) != 0;
        let ascending = !was_up;

        for (idx, hdi) in self.items.iter_mut().enumerate() {
            hdi.fmt &= !(HDF_SORTUP | HDF_SORTDOWN);
            if idx == col_idx {
                hdi.fmt |= if ascending { HDF_SORTUP } else { HDF_SORTDOWN };
            }
        }
        Some(ascending)
    }

    /// Returns the right edge of the last ordered column, or 0 if empty.
    pub fn total_width(&self) -> i32 {
        if self.items.is_empty() {
            return 0;
        }
        let last_idx = self
            .order_to_index(self.items.len() - 1)
            .unwrap_or(self.items.len() - 1);
        self.items[last_idx].x
    }
}
