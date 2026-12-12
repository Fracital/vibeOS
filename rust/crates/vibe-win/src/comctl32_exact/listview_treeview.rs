//! Exact Win32 `comctl32.dll` v5.82 & v6.0 SysHeader32, SysListView32,
//! SysTreeView32, SysTabControl32, tooltips_class32, InitCommonControlsEx,
//! and TaskDialogIndirect.
//!
//! Zero external dependencies; pure safe Rust (`#![forbid(unsafe_code)]`).

use std::cmp::Ordering;
use std::collections::BTreeMap;

use super::imagelist_toolbar::{Point, Rect, Size, WM_USER};

// ============================================================================
// SysHeader32 (HDM_* in commctrl.h)
// ============================================================================

pub const HDM_FIRST: u32 = 0x1200;
pub const HDM_GETITEMCOUNT: u32 = HDM_FIRST;
pub const HDM_DELETEITEM: u32 = HDM_FIRST + 2;
pub const HDM_LAYOUT: u32 = HDM_FIRST + 5;
pub const HDM_HITTEST: u32 = HDM_FIRST + 6;
pub const HDM_GETITEMRECT: u32 = HDM_FIRST + 7;
pub const HDM_INSERTITEMW: u32 = HDM_FIRST + 10;
pub const HDM_GETITEMW: u32 = HDM_FIRST + 11;
pub const HDM_SETITEMW: u32 = HDM_FIRST + 12;

pub const HDI_WIDTH: u32 = 0x0001;
pub const HDI_TEXT: u32 = 0x0002;
pub const HDI_FORMAT: u32 = 0x0004;
pub const HDI_LPARAM: u32 = 0x0008;
pub const HDI_IMAGE: u32 = 0x0020;
pub const HDI_ORDER: u32 = 0x0080;

pub const HDF_LEFT: u32 = 0x0000;
pub const HDF_RIGHT: u32 = 0x0001;
pub const HDF_CENTER: u32 = 0x0002;
pub const HDF_SORTDOWN: u32 = 0x0200;
pub const HDF_SORTUP: u32 = 0x0400;
pub const HDF_STRING: u32 = 0x4000;

pub const HHT_NOWHERE: u32 = 0x0001;
pub const HHT_ONHEADER: u32 = 0x0002;
pub const HHT_ONDIVIDER: u32 = 0x0004;
pub const HHT_ONDIVOPEN: u32 = 0x0008;

/// Win32 `HDITEMW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderItem {
    pub mask: u32,
    pub cxy: i32,
    pub text: String,
    pub fmt: u32,
    pub lparam: usize,
    pub image: i32,
    pub order: i32,
}

impl HeaderItem {
    pub fn new(text: impl Into<String>, width: i32) -> Self {
        Self {
            mask: HDI_TEXT | HDI_WIDTH | HDI_FORMAT,
            cxy: width.max(0),
            text: text.into(),
            fmt: HDF_LEFT | HDF_STRING,
            lparam: 0,
            image: -1,
            order: 0,
        }
    }
}

/// Win32 `HDHITTESTINFO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeaderHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub item: i32,
}

/// Exact `SysHeader32` column header control.
#[derive(Debug, Clone)]
pub struct SysHeader32 {
    pub height: i32,
    items: Vec<HeaderItem>,
}

impl SysHeader32 {
    pub fn new(height: i32) -> Self {
        Self {
            height: height.max(16),
            items: Vec::new(),
        }
    }

    /// `HDM_INSERTITEMW`.
    pub fn insert_item(&mut self, index: usize, mut item: HeaderItem) -> usize {
        let pos = index.min(self.items.len());
        item.order = pos as i32;
        self.items.insert(pos, item);
        pos
    }

    /// `HDM_GETITEMW`.
    pub fn get_item(&self, index: usize) -> Option<&HeaderItem> {
        self.items.get(index)
    }

    /// `HDM_SETITEMW`.
    pub fn set_item(&mut self, index: usize, item: &HeaderItem) -> bool {
        let Some(dst) = self.items.get_mut(index) else {
            return false;
        };
        if (item.mask & HDI_WIDTH) != 0 {
            dst.cxy = item.cxy.max(0);
        }
        if (item.mask & HDI_TEXT) != 0 {
            dst.text = item.text.clone();
        }
        if (item.mask & HDI_FORMAT) != 0 {
            dst.fmt = item.fmt;
        }
        if (item.mask & HDI_LPARAM) != 0 {
            dst.lparam = item.lparam;
        }
        if (item.mask & HDI_IMAGE) != 0 {
            dst.image = item.image;
        }
        if (item.mask & HDI_ORDER) != 0 {
            dst.order = item.order;
        }
        true
    }

    /// `HDM_DELETEITEM`.
    pub fn delete_item(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        true
    }

    /// `HDM_GETITEMCOUNT`.
    pub fn get_item_count(&self) -> usize {
        self.items.len()
    }

    /// Total width across all header columns.
    pub fn total_width(&self) -> i32 {
        self.items.iter().map(|i| i.cxy).sum()
    }

    /// `HDM_GETITEMRECT`.
    pub fn get_item_rect(&self, index: usize) -> Option<Rect> {
        if index >= self.items.len() {
            return None;
        }
        let mut x = 0;
        for (i, item) in self.items.iter().enumerate() {
            if i == index {
                return Some(Rect::from_xywh(x, 0, item.cxy, self.height));
            }
            x += item.cxy;
        }
        None
    }

    /// `HDM_HITTEST`.
    pub fn hit_test(&self, pt: Point) -> HeaderHitTestInfo {
        if pt.y < 0 || pt.y >= self.height || pt.x < 0 {
            return HeaderHitTestInfo {
                pt,
                flags: HHT_NOWHERE,
                item: -1,
            };
        }
        let mut x = 0;
        for (i, item) in self.items.iter().enumerate() {
            let right = x + item.cxy;
            if (pt.x - right).abs() <= 3 {
                let flags = if item.cxy == 0 {
                    HHT_ONDIVOPEN
                } else {
                    HHT_ONDIVIDER
                };
                return HeaderHitTestInfo {
                    pt,
                    flags,
                    item: i as i32,
                };
            }
            if pt.x >= x && pt.x < right {
                return HeaderHitTestInfo {
                    pt,
                    flags: HHT_ONHEADER,
                    item: i as i32,
                };
            }
            x = right;
        }
        HeaderHitTestInfo {
            pt,
            flags: HHT_NOWHERE,
            item: -1,
        }
    }
}

// ============================================================================
// SysListView32 (LVM_* in commctrl.h)
// ============================================================================

pub const LVM_FIRST: u32 = 0x1000;
pub const LVM_GETITEMCOUNT: u32 = LVM_FIRST + 4;
pub const LVM_DELETEITEM: u32 = LVM_FIRST + 8;
pub const LVM_DELETEALLITEMS: u32 = LVM_FIRST + 9;
pub const LVM_HITTEST: u32 = LVM_FIRST + 18;
pub const LVM_ENSUREVISIBLE: u32 = LVM_FIRST + 19;
pub const LVM_DELETECOLUMN: u32 = LVM_FIRST + 28;
pub const LVM_GETHEADER: u32 = LVM_FIRST + 31;
pub const LVM_GETTOPINDEX: u32 = LVM_FIRST + 39;
pub const LVM_GETCOUNTPERPAGE: u32 = LVM_FIRST + 40;
pub const LVM_SETITEMSTATE: u32 = LVM_FIRST + 43;
pub const LVM_GETITEMSTATE: u32 = LVM_FIRST + 44;
pub const LVM_SETITEMCOUNT: u32 = LVM_FIRST + 47;
pub const LVM_SORTITEMS: u32 = LVM_FIRST + 48;
pub const LVM_GETITEMW: u32 = LVM_FIRST + 75;
pub const LVM_SETITEMW: u32 = LVM_FIRST + 76;
pub const LVM_INSERTITEMW: u32 = LVM_FIRST + 77;
pub const LVM_GETCOLUMNW: u32 = LVM_FIRST + 95;
pub const LVM_SETCOLUMNW: u32 = LVM_FIRST + 96;
pub const LVM_INSERTCOLUMNW: u32 = LVM_FIRST + 97;
pub const LVM_SETVIEW: u32 = LVM_FIRST + 142;
pub const LVM_GETVIEW: u32 = LVM_FIRST + 143;

pub const LV_VIEW_ICON: u32 = 0x0000;
pub const LV_VIEW_DETAILS: u32 = 0x0001;
pub const LV_VIEW_SMALLICON: u32 = 0x0002;
pub const LV_VIEW_LIST: u32 = 0x0003;
pub const LV_VIEW_TILE: u32 = 0x0004;

pub const LVS_ICON: u32 = 0x0000;
pub const LVS_REPORT: u32 = 0x0001;
pub const LVS_SMALLICON: u32 = 0x0002;
pub const LVS_LIST: u32 = 0x0003;
pub const LVS_TYPEMASK: u32 = 0x0003;
pub const LVS_SINGLESEL: u32 = 0x0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0008;
pub const LVS_OWNERDATA: u32 = 0x1000;
pub const LVS_NOCOLUMNHEADER: u32 = 0x4000;

pub const LVIS_FOCUSED: u32 = 0x0001;
pub const LVIS_SELECTED: u32 = 0x0002;
pub const LVIS_CUT: u32 = 0x0004;
pub const LVIS_DROPHILITED: u32 = 0x0008;
pub const LVIS_STATEIMAGEMASK: u32 = 0xF000;

pub const LVIF_TEXT: u32 = 0x0001;
pub const LVIF_IMAGE: u32 = 0x0002;
pub const LVIF_PARAM: u32 = 0x0004;
pub const LVIF_STATE: u32 = 0x0008;

pub const LVCF_FMT: u32 = 0x0001;
pub const LVCF_WIDTH: u32 = 0x0002;
pub const LVCF_TEXT: u32 = 0x0004;
pub const LVCF_SUBITEM: u32 = 0x0008;

pub const LVHT_NOWHERE: u32 = 0x0001;
pub const LVHT_ONITEMICON: u32 = 0x0002;
pub const LVHT_ONITEMLABEL: u32 = 0x0004;
pub const LVHT_ONITEMSTATEICON: u32 = 0x0008;
pub const LVHT_ONITEM: u32 = LVHT_ONITEMICON | LVHT_ONITEMLABEL | LVHT_ONITEMSTATEICON;
pub const LVHT_BELOW: u32 = 0x0010;
pub const LVHT_TORIGHT: u32 = 0x0020;
pub const LVHT_TOLEFT: u32 = 0x0040;

/// Win32 `LVCOLUMNW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LvColumn {
    pub mask: u32,
    pub fmt: u32,
    pub cx: i32,
    pub text: String,
    pub sub_item: i32,
}

impl LvColumn {
    pub fn new(text: impl Into<String>, width: i32, sub_item: i32) -> Self {
        Self {
            mask: LVCF_TEXT | LVCF_WIDTH | LVCF_FMT | LVCF_SUBITEM,
            fmt: HDF_LEFT,
            cx: width.max(0),
            text: text.into(),
            sub_item,
        }
    }
}

/// Win32 `LVITEMW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LvItem {
    pub mask: u32,
    pub item: usize,
    pub sub_item: usize,
    pub state: u32,
    pub state_mask: u32,
    pub text: String,
    pub image: i32,
    pub lparam: isize,
}

impl LvItem {
    pub fn new(item: usize, text: impl Into<String>) -> Self {
        Self {
            mask: LVIF_TEXT,
            item,
            sub_item: 0,
            state: 0,
            state_mask: 0,
            text: text.into(),
            image: -1,
            lparam: 0,
        }
    }
}

/// Win32 `LVHITTESTINFO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LvHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub item: i32,
    pub sub_item: i32,
}

#[derive(Debug, Clone)]
struct StoredLvRow {
    sub_items: Vec<String>,
    image: i32,
    lparam: isize,
    state: u32,
}

/// Exact `SysListView32` supporting both standard item storage and O(1) virtual
/// `LVS_OWNERDATA` mode for 100k+ items, with O(1) arithmetic hit-testing in
/// Report, Icon, SmallIcon, List, and Tile views.
#[derive(Debug, Clone)]
pub struct SysListView32 {
    pub style: u32,
    pub client_size: Size,
    pub header: SysHeader32,
    view: u32,
    row_height: i32,
    icon_cell: Size,
    small_icon_cell: Size,
    list_col_width: i32,
    tile_cell: Size,
    scroll_x: i32,
    scroll_y: i32,
    items: Vec<StoredLvRow>,
    virtual_count: usize,
    virtual_states: BTreeMap<usize, u32>,
    virtual_all_selected: bool,
    focused_index: Option<usize>,
}

impl SysListView32 {
    pub fn new(style: u32, client_width: i32, client_height: i32) -> Self {
        let view = match style & LVS_TYPEMASK {
            LVS_REPORT => LV_VIEW_DETAILS,
            LVS_SMALLICON => LV_VIEW_SMALLICON,
            LVS_LIST => LV_VIEW_LIST,
            _ => LV_VIEW_ICON,
        };
        Self {
            style,
            client_size: Size::new(client_width.max(1), client_height.max(1)),
            header: SysHeader32::new(22),
            view,
            row_height: 20,
            icon_cell: Size::new(75, 75),
            small_icon_cell: Size::new(120, 20),
            list_col_width: 150,
            tile_cell: Size::new(220, 48),
            scroll_x: 0,
            scroll_y: 0,
            items: Vec::new(),
            virtual_count: 0,
            virtual_states: BTreeMap::new(),
            virtual_all_selected: false,
            focused_index: None,
        }
    }

    pub const fn is_owner_data(&self) -> bool {
        (self.style & LVS_OWNERDATA) != 0
    }

    pub const fn row_height(&self) -> i32 {
        self.row_height
    }

    pub fn set_row_height(&mut self, height: i32) {
        self.row_height = height.max(12);
    }

    pub fn set_scroll(&mut self, scroll_x: i32, scroll_y: i32) {
        self.scroll_x = scroll_x.max(0);
        self.scroll_y = scroll_y.max(0);
    }

    pub const fn scroll_pos(&self) -> (i32, i32) {
        (self.scroll_x, self.scroll_y)
    }

    /// `LVM_SETVIEW`.
    pub fn set_view(&mut self, view: u32) -> bool {
        if view > LV_VIEW_TILE {
            return false;
        }
        self.view = view;
        self.scroll_x = 0;
        self.scroll_y = 0;
        true
    }

    /// `LVM_GETVIEW`.
    pub const fn get_view(&self) -> u32 {
        self.view
    }

    /// `LVM_GETITEMCOUNT`.
    pub fn get_item_count(&self) -> usize {
        if self.is_owner_data() {
            self.virtual_count
        } else {
            self.items.len()
        }
    }

    /// `LVM_SETITEMCOUNT`.
    ///
    /// In `LVS_OWNERDATA` mode this is strictly O(1) and allocates zero per-item storage,
    /// supporting 100k+ virtual rows cleanly.
    pub fn set_item_count(&mut self, count: usize) -> bool {
        if self.is_owner_data() {
            self.virtual_count = count;
            if count == 0 {
                self.virtual_states.clear();
                self.virtual_all_selected = false;
                self.focused_index = None;
            } else {
                // Prune any sparse state entries beyond the new count.
                let _ = self.virtual_states.split_off(&count);
                if self.focused_index.is_some_and(|f| f >= count) {
                    self.focused_index = None;
                }
            }
            true
        } else {
            self.items.reserve(count.saturating_sub(self.items.len()));
            true
        }
    }

    /// `LVM_INSERTCOLUMNW`. Synchronizes the embedded `SysHeader32`.
    pub fn insert_column(&mut self, col_index: usize, col: LvColumn) -> usize {
        let mut hitem = HeaderItem::new(col.text, col.cx);
        hitem.fmt = col.fmt | HDF_STRING;
        hitem.lparam = col.sub_item.max(0) as usize;
        self.header.insert_item(col_index, hitem)
    }

    /// `LVM_GETCOLUMNW`.
    pub fn get_column(&self, col_index: usize) -> Option<LvColumn> {
        let h = self.header.get_item(col_index)?;
        Some(LvColumn {
            mask: LVCF_FMT | LVCF_WIDTH | LVCF_TEXT | LVCF_SUBITEM,
            fmt: h.fmt & !HDF_STRING,
            cx: h.cxy,
            text: h.text.clone(),
            sub_item: h.lparam as i32,
        })
    }

    /// `LVM_INSERTITEMW`. Not permitted in `LVS_OWNERDATA` mode (returns `None`).
    pub fn insert_item(&mut self, item: LvItem) -> Option<usize> {
        if self.is_owner_data() {
            return None;
        }
        let pos = item.item.min(self.items.len());
        let row = StoredLvRow {
            sub_items: vec![item.text],
            image: item.image,
            lparam: item.lparam,
            state: item.state & item.state_mask,
        };
        self.items.insert(pos, row);
        if let Some(f) = self.focused_index {
            if pos <= f {
                self.focused_index = Some(f + 1);
            }
        }
        Some(pos)
    }

    /// `LVM_SETITEMW`. Updates main item or sub-item text, image, lparam, and state.
    pub fn set_item(&mut self, item: &LvItem) -> bool {
        if self.is_owner_data() {
            if (item.mask & LVIF_STATE) != 0 {
                return self.set_item_state(item.item as isize, item.state, item.state_mask);
            }
            return false;
        }
        let Some(row) = self.items.get_mut(item.item) else {
            return false;
        };
        if (item.mask & LVIF_TEXT) != 0 {
            if item.sub_item >= row.sub_items.len() {
                row.sub_items.resize(item.sub_item + 1, String::new());
            }
            row.sub_items[item.sub_item] = item.text.clone();
        }
        if item.sub_item == 0 {
            if (item.mask & LVIF_IMAGE) != 0 {
                row.image = item.image;
            }
            if (item.mask & LVIF_PARAM) != 0 {
                row.lparam = item.lparam;
            }
            if (item.mask & LVIF_STATE) != 0 {
                let idx = item.item as isize;
                self.set_item_state(idx, item.state, item.state_mask);
            }
        }
        true
    }

    /// Read text for `(item, sub_item)` in standard (non-virtual) mode.
    pub fn get_item_text(&self, item: usize, sub_item: usize) -> Option<&str> {
        self.items
            .get(item)
            .and_then(|r| r.sub_items.get(sub_item))
            .map(String::as_str)
    }

    /// Read `lparam` for `item` in standard (non-virtual) mode.
    pub fn get_item_lparam(&self, item: usize) -> Option<isize> {
        self.items.get(item).map(|r| r.lparam)
    }

    /// `LVM_DELETEITEM`.
    pub fn delete_item(&mut self, index: usize) -> bool {
        if self.is_owner_data() || index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        self.focused_index = match self.focused_index {
            Some(f) if f == index => None,
            Some(f) if f > index => Some(f - 1),
            other => other,
        };
        true
    }

    /// `LVM_DELETEALLITEMS`.
    pub fn delete_all_items(&mut self) -> bool {
        self.items.clear();
        self.virtual_count = 0;
        self.virtual_states.clear();
        self.virtual_all_selected = false;
        self.focused_index = None;
        self.scroll_x = 0;
        self.scroll_y = 0;
        true
    }

    /// `LVM_GETITEMSTATE`.
    pub fn get_item_state(&self, index: usize, mask: u32) -> u32 {
        if self.is_owner_data() {
            if index >= self.virtual_count {
                return 0;
            }
            let mut st = self.virtual_states.get(&index).copied().unwrap_or(0);
            if self.virtual_all_selected {
                st |= LVIS_SELECTED;
            }
            if self.focused_index == Some(index) {
                st |= LVIS_FOCUSED;
            }
            st & mask
        } else {
            self.items.get(index).map_or(0, |r| r.state & mask)
        }
    }

    /// `LVM_SETITEMSTATE`. Pass `index = -1` to apply to all items.
    pub fn set_item_state(&mut self, index: isize, state: u32, mask: u32) -> bool {
        let single_sel = (self.style & LVS_SINGLESEL) != 0;
        if self.is_owner_data() {
            if index < 0 {
                if (mask & LVIS_SELECTED) != 0 {
                    let select = (state & LVIS_SELECTED) != 0;
                    if !select {
                        self.virtual_all_selected = false;
                        for v in self.virtual_states.values_mut() {
                            *v &= !LVIS_SELECTED;
                        }
                        self.virtual_states.retain(|_, v| *v != 0);
                    } else if !single_sel {
                        self.virtual_all_selected = true;
                    }
                }
                if (mask & LVIS_FOCUSED) != 0 && (state & LVIS_FOCUSED) == 0 {
                    self.focused_index = None;
                }
                return true;
            }
            let idx = index as usize;
            if idx >= self.virtual_count {
                return false;
            }
            if single_sel && (mask & LVIS_SELECTED) != 0 && (state & LVIS_SELECTED) != 0 {
                self.virtual_all_selected = false;
                for v in self.virtual_states.values_mut() {
                    *v &= !LVIS_SELECTED;
                }
                self.virtual_states.retain(|_, v| *v != 0);
            }
            if (mask & LVIS_FOCUSED) != 0 {
                if (state & LVIS_FOCUSED) != 0 {
                    self.focused_index = Some(idx);
                } else if self.focused_index == Some(idx) {
                    self.focused_index = None;
                }
            }
            let non_focus_mask = mask & !LVIS_FOCUSED;
            if non_focus_mask != 0 {
                let mut cur = self.virtual_states.get(&idx).copied().unwrap_or(0);
                if self.virtual_all_selected {
                    cur |= LVIS_SELECTED;
                }
                let next = (cur & !non_focus_mask) | (state & non_focus_mask);
                if next == 0 {
                    self.virtual_states.remove(&idx);
                } else {
                    self.virtual_states.insert(idx, next);
                }
            }
            return true;
        }

        if index < 0 {
            for row in &mut self.items {
                row.state = (row.state & !mask) | (state & mask);
            }
            if (mask & LVIS_FOCUSED) != 0 && (state & LVIS_FOCUSED) == 0 {
                self.focused_index = None;
            }
            return true;
        }
        let idx = index as usize;
        if idx >= self.items.len() {
            return false;
        }
        if single_sel && (mask & LVIS_SELECTED) != 0 && (state & LVIS_SELECTED) != 0 {
            for row in &mut self.items {
                row.state &= !LVIS_SELECTED;
            }
        }
        if (mask & LVIS_FOCUSED) != 0 {
            if let Some(prev) = self.focused_index {
                if let Some(r) = self.items.get_mut(prev) {
                    r.state &= !LVIS_FOCUSED;
                }
            }
            self.focused_index = if (state & LVIS_FOCUSED) != 0 {
                Some(idx)
            } else {
                None
            };
        }
        let row = &mut self.items[idx];
        row.state = (row.state & !mask) | (state & mask);
        true
    }

    fn effective_header_height(&self) -> i32 {
        if self.view == LV_VIEW_DETAILS && (self.style & LVS_NOCOLUMNHEADER) == 0 {
            self.header.height
        } else {
            0
        }
    }

    /// `LVM_GETCOUNTPERPAGE`.
    pub fn get_count_per_page(&self) -> usize {
        match self.view {
            LV_VIEW_DETAILS => {
                let avail = (self.client_size.cy - self.effective_header_height()).max(0);
                (avail / self.row_height).max(1) as usize
            }
            LV_VIEW_LIST => {
                let rows = (self.client_size.cy / self.row_height).max(1);
                let cols = (self.client_size.cx / self.list_col_width).max(1);
                (rows * cols) as usize
            }
            LV_VIEW_ICON => {
                let cols = (self.client_size.cx / self.icon_cell.cx).max(1);
                let rows = (self.client_size.cy / self.icon_cell.cy).max(1);
                (rows * cols) as usize
            }
            LV_VIEW_SMALLICON => {
                let cols = (self.client_size.cx / self.small_icon_cell.cx).max(1);
                let rows = (self.client_size.cy / self.small_icon_cell.cy).max(1);
                (rows * cols) as usize
            }
            LV_VIEW_TILE => {
                let cols = (self.client_size.cx / self.tile_cell.cx).max(1);
                let rows = (self.client_size.cy / self.tile_cell.cy).max(1);
                (rows * cols) as usize
            }
            _ => 1,
        }
    }

    /// `LVM_GETTOPINDEX`.
    pub fn get_top_index(&self) -> usize {
        let count = self.get_item_count();
        if count == 0 {
            return 0;
        }
        let raw = match self.view {
            LV_VIEW_DETAILS => (self.scroll_y / self.row_height).max(0) as usize,
            LV_VIEW_LIST => {
                let rows_per_col = (self.client_size.cy / self.row_height).max(1) as usize;
                let first_col = (self.scroll_x / self.list_col_width).max(0) as usize;
                first_col * rows_per_col
            }
            LV_VIEW_ICON => {
                let cols = (self.client_size.cx / self.icon_cell.cx).max(1) as usize;
                let first_row = (self.scroll_y / self.icon_cell.cy).max(0) as usize;
                first_row * cols
            }
            LV_VIEW_SMALLICON => {
                let cols = (self.client_size.cx / self.small_icon_cell.cx).max(1) as usize;
                let first_row = (self.scroll_y / self.small_icon_cell.cy).max(0) as usize;
                first_row * cols
            }
            LV_VIEW_TILE => {
                let cols = (self.client_size.cx / self.tile_cell.cx).max(1) as usize;
                let first_row = (self.scroll_y / self.tile_cell.cy).max(0) as usize;
                first_row * cols
            }
            _ => 0,
        };
        raw.min(count - 1)
    }

    /// `LVM_ENSUREVISIBLE`. Adjusts scroll offsets so `index` is inside the viewport.
    pub fn ensure_visible(&mut self, index: usize, partial_ok: bool) -> bool {
        let count = self.get_item_count();
        if index >= count {
            return false;
        }
        match self.view {
            LV_VIEW_DETAILS => {
                let body_h = (self.client_size.cy - self.effective_header_height()).max(1);
                let item_top = (index as i32).saturating_mul(self.row_height);
                let item_bottom = item_top.saturating_add(self.row_height);
                if partial_ok {
                    if item_bottom <= self.scroll_y {
                        self.scroll_y = item_top;
                    } else if item_top >= self.scroll_y + body_h {
                        self.scroll_y = (item_bottom - body_h).max(0);
                    }
                } else if item_top < self.scroll_y {
                    self.scroll_y = item_top;
                } else if item_bottom > self.scroll_y + body_h {
                    self.scroll_y = (item_bottom - body_h).max(0);
                }
            }
            LV_VIEW_LIST => {
                let rows_per_col = (self.client_size.cy / self.row_height).max(1) as usize;
                let col = (index / rows_per_col) as i32;
                let item_left = col.saturating_mul(self.list_col_width);
                let item_right = item_left.saturating_add(self.list_col_width);
                if item_left < self.scroll_x {
                    self.scroll_x = item_left;
                } else if item_right > self.scroll_x + self.client_size.cx {
                    self.scroll_x = (item_right - self.client_size.cx).max(0);
                }
            }
            LV_VIEW_ICON | LV_VIEW_SMALLICON | LV_VIEW_TILE => {
                let cell = match self.view {
                    LV_VIEW_ICON => self.icon_cell,
                    LV_VIEW_SMALLICON => self.small_icon_cell,
                    _ => self.tile_cell,
                };
                let cols = (self.client_size.cx / cell.cx).max(1) as usize;
                let row = (index / cols) as i32;
                let item_top = row.saturating_mul(cell.cy);
                let item_bottom = item_top.saturating_add(cell.cy);
                if item_top < self.scroll_y {
                    self.scroll_y = item_top;
                } else if item_bottom > self.scroll_y + self.client_size.cy {
                    self.scroll_y = (item_bottom - self.client_size.cy).max(0);
                }
            }
            _ => {}
        }
        true
    }

    /// `LVM_HITTEST` using O(1) pure arithmetic in all 5 views (Report, Icon, SmallIcon,
    /// List, Tile), scaling cleanly to 100k+ virtual `LVS_OWNERDATA` rows.
    pub fn hit_test(&self, pt: Point) -> LvHitTestInfo {
        let count = self.get_item_count();
        if count == 0 {
            return LvHitTestInfo {
                pt,
                flags: LVHT_NOWHERE,
                item: -1,
                sub_item: -1,
            };
        }
        if pt.x < 0 {
            return LvHitTestInfo {
                pt,
                flags: LVHT_TOLEFT,
                item: -1,
                sub_item: -1,
            };
        }
        if pt.x >= self.client_size.cx {
            return LvHitTestInfo {
                pt,
                flags: LVHT_TORIGHT,
                item: -1,
                sub_item: -1,
            };
        }
        if pt.y >= self.client_size.cy {
            return LvHitTestInfo {
                pt,
                flags: LVHT_BELOW,
                item: -1,
                sub_item: -1,
            };
        }

        match self.view {
            LV_VIEW_DETAILS => {
                let header_h = self.effective_header_height();
                if pt.y < header_h {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let content_y = (pt.y - header_h) + self.scroll_y;
                if content_y < 0 {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let row = (content_y / self.row_height) as usize;
                if row >= count {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let content_x = pt.x + self.scroll_x;
                let sub_item = self.column_at_x(content_x);
                let flags = if sub_item == 0 && content_x < 20 {
                    LVHT_ONITEMICON
                } else {
                    LVHT_ONITEMLABEL
                };
                LvHitTestInfo {
                    pt,
                    flags,
                    item: row as i32,
                    sub_item,
                }
            }
            LV_VIEW_LIST => {
                if pt.y < 0 {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let rows_per_col = (self.client_size.cy / self.row_height).max(1) as usize;
                let col = ((pt.x + self.scroll_x) / self.list_col_width) as usize;
                let row = (pt.y / self.row_height) as usize;
                if row >= rows_per_col {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let idx = col.saturating_mul(rows_per_col).saturating_add(row);
                if idx >= count {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let local_x = (pt.x + self.scroll_x) % self.list_col_width;
                let flags = if local_x < 18 {
                    LVHT_ONITEMICON
                } else {
                    LVHT_ONITEMLABEL
                };
                LvHitTestInfo {
                    pt,
                    flags,
                    item: idx as i32,
                    sub_item: 0,
                }
            }
            LV_VIEW_ICON | LV_VIEW_SMALLICON | LV_VIEW_TILE => {
                if pt.y < 0 {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let cell = match self.view {
                    LV_VIEW_ICON => self.icon_cell,
                    LV_VIEW_SMALLICON => self.small_icon_cell,
                    _ => self.tile_cell,
                };
                let cols = (self.client_size.cx / cell.cx).max(1) as usize;
                let col = ((pt.x + self.scroll_x) / cell.cx) as usize;
                if col >= cols {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let row = ((pt.y + self.scroll_y) / cell.cy) as usize;
                let idx = row.saturating_mul(cols).saturating_add(col);
                if idx >= count {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_NOWHERE,
                        item: -1,
                        sub_item: -1,
                    };
                }
                let local_x = (pt.x + self.scroll_x) % cell.cx;
                let local_y = (pt.y + self.scroll_y) % cell.cy;
                let flags = match self.view {
                    LV_VIEW_ICON => {
                        if local_y < 40 {
                            LVHT_ONITEMICON
                        } else {
                            LVHT_ONITEMLABEL
                        }
                    }
                    LV_VIEW_SMALLICON => {
                        if local_x < 18 {
                            LVHT_ONITEMICON
                        } else {
                            LVHT_ONITEMLABEL
                        }
                    }
                    _ => {
                        if local_x < 40 {
                            LVHT_ONITEMICON
                        } else {
                            LVHT_ONITEMLABEL
                        }
                    }
                };
                LvHitTestInfo {
                    pt,
                    flags,
                    item: idx as i32,
                    sub_item: 0,
                }
            }
            _ => LvHitTestInfo {
                pt,
                flags: LVHT_NOWHERE,
                item: -1,
                sub_item: -1,
            },
        }
    }

    fn column_at_x(&self, x: i32) -> i32 {
        let col_count = self.header.get_item_count();
        if col_count == 0 {
            return 0;
        }
        let mut cursor = 0;
        for i in 0..col_count {
            let w = self.header.get_item(i).map_or(0, |h| h.cxy);
            if x >= cursor && x < cursor + w {
                return i as i32;
            }
            cursor += w;
        }
        (col_count - 1) as i32
    }

    /// `LVM_SORTITEMS`. Sorts standard items using `cmp(lparam_a, lparam_b)` and
    /// preserves the focused item's new index.
    pub fn sort_items<F>(&mut self, mut cmp: F) -> bool
    where
        F: FnMut(isize, isize) -> Ordering,
    {
        if self.is_owner_data() {
            return false;
        }
        self.items.sort_by(|a, b| cmp(a.lparam, b.lparam));
        self.focused_index = self
            .items
            .iter()
            .position(|r| (r.state & LVIS_FOCUSED) != 0);
        true
    }
}

// ============================================================================
// SysTreeView32 (TVM_* in commctrl.h)
// ============================================================================

pub const TV_FIRST: u32 = 0x1100;
pub const TVM_DELETEITEM: u32 = TV_FIRST + 1;
pub const TVM_EXPAND: u32 = TV_FIRST + 2;
pub const TVM_GETITEMRECT: u32 = TV_FIRST + 4;
pub const TVM_GETCOUNT: u32 = TV_FIRST + 5;
pub const TVM_GETNEXTITEM: u32 = TV_FIRST + 10;
pub const TVM_SELECTITEM: u32 = TV_FIRST + 11;
pub const TVM_HITTEST: u32 = TV_FIRST + 17;
pub const TVM_ENSUREVISIBLE: u32 = TV_FIRST + 20;
pub const TVM_INSERTITEMW: u32 = TV_FIRST + 50;
pub const TVM_GETITEMW: u32 = TV_FIRST + 62;
pub const TVM_SETITEMW: u32 = TV_FIRST + 63;

pub type HTreeItem = u32;

pub const TVI_ROOT: HTreeItem = 0xFFFF_0000;
pub const TVI_FIRST: HTreeItem = 0xFFFF_0001;
pub const TVI_LAST: HTreeItem = 0xFFFF_0002;
pub const TVI_SORT: HTreeItem = 0xFFFF_0003;

pub const TVE_COLLAPSE: u32 = 0x0001;
pub const TVE_EXPAND: u32 = 0x0002;
pub const TVE_TOGGLE: u32 = 0x0003;
pub const TVE_COLLAPSERESET: u32 = 0x8000;

pub const TVGN_ROOT: u32 = 0x0000;
pub const TVGN_NEXT: u32 = 0x0001;
pub const TVGN_PREVIOUS: u32 = 0x0002;
pub const TVGN_PARENT: u32 = 0x0003;
pub const TVGN_CHILD: u32 = 0x0004;
pub const TVGN_FIRSTVISIBLE: u32 = 0x0005;
pub const TVGN_NEXTVISIBLE: u32 = 0x0006;
pub const TVGN_PREVIOUSVISIBLE: u32 = 0x0007;
pub const TVGN_DROPHILITE: u32 = 0x0008;
pub const TVGN_CARET: u32 = 0x0009;

pub const TVIS_SELECTED: u32 = 0x0002;
pub const TVIS_EXPANDED: u32 = 0x0020;
pub const TVIS_EXPANDEDONCE: u32 = 0x0040;

pub const TVHT_NOWHERE: u32 = 0x0001;
pub const TVHT_ONITEMICON: u32 = 0x0002;
pub const TVHT_ONITEMLABEL: u32 = 0x0004;
pub const TVHT_ONITEMINDENT: u32 = 0x0008;
pub const TVHT_ONITEMBUTTON: u32 = 0x0010;
pub const TVHT_ONITEMRIGHT: u32 = 0x0020;
pub const TVHT_ABOVE: u32 = 0x0100;
pub const TVHT_BELOW: u32 = 0x0200;

/// Win32 `TVINSERTSTRUCTW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TvInsertStruct {
    pub parent: HTreeItem,
    pub insert_after: HTreeItem,
    pub text: String,
    pub image: i32,
    pub selected_image: i32,
    pub lparam: isize,
}

impl TvInsertStruct {
    pub fn new(parent: HTreeItem, insert_after: HTreeItem, text: impl Into<String>) -> Self {
        Self {
            parent,
            insert_after,
            text: text.into(),
            image: -1,
            selected_image: -1,
            lparam: 0,
        }
    }
}

/// Win32 `TVHITTESTINFO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TvHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub item: Option<HTreeItem>,
}

/// Stored node in [`SysTreeView32`].
#[derive(Debug, Clone)]
pub struct TreeNode {
    pub handle: HTreeItem,
    pub parent: Option<HTreeItem>,
    pub children: Vec<HTreeItem>,
    pub text: String,
    pub image: i32,
    pub selected_image: i32,
    pub state: u32,
    pub lparam: isize,
}

/// Exact `SysTreeView32` hierarchical control.
#[derive(Debug, Clone)]
pub struct SysTreeView32 {
    pub client_size: Size,
    pub item_height: i32,
    pub indent: i32,
    next_handle: HTreeItem,
    roots: Vec<HTreeItem>,
    nodes: BTreeMap<HTreeItem, TreeNode>,
    caret: Option<HTreeItem>,
    drop_hilite: Option<HTreeItem>,
    first_visible_row: usize,
}

impl SysTreeView32 {
    pub fn new(client_width: i32, client_height: i32) -> Self {
        Self {
            client_size: Size::new(client_width.max(1), client_height.max(1)),
            item_height: 18,
            indent: 19,
            next_handle: 1,
            roots: Vec::new(),
            nodes: BTreeMap::new(),
            caret: None,
            drop_hilite: None,
            first_visible_row: 0,
        }
    }

    pub fn get_node(&self, item: HTreeItem) -> Option<&TreeNode> {
        self.nodes.get(&item)
    }

    /// `TVM_GETCOUNT`.
    pub fn get_count(&self) -> usize {
        self.nodes.len()
    }

    /// `TVM_INSERTITEMW`. Supports `TVI_ROOT`, `TVI_FIRST`, `TVI_LAST`, `TVI_SORT`,
    /// or insertion directly after a specific sibling handle.
    pub fn insert_item(&mut self, ins: TvInsertStruct) -> Option<HTreeItem> {
        let parent_opt = if ins.parent == 0 || ins.parent == TVI_ROOT {
            None
        } else {
            if !self.nodes.contains_key(&ins.parent) {
                return None;
            }
            Some(ins.parent)
        };

        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        let text_lower = ins.text.to_ascii_lowercase();

        let node = TreeNode {
            handle,
            parent: parent_opt,
            children: Vec::new(),
            text: ins.text,
            image: ins.image,
            selected_image: ins.selected_image,
            state: 0,
            lparam: ins.lparam,
        };
        self.nodes.insert(handle, node);

        let siblings: Vec<HTreeItem> = match parent_opt {
            None => self.roots.clone(),
            Some(p) => self.nodes[&p].children.clone(),
        };

        let insert_pos = match ins.insert_after {
            TVI_FIRST => 0,
            TVI_LAST => siblings.len(),
            TVI_SORT => siblings
                .iter()
                .position(|&sib| {
                    self.nodes
                        .get(&sib)
                        .is_some_and(|n| n.text.to_ascii_lowercase() > text_lower)
                })
                .unwrap_or(siblings.len()),
            other => siblings
                .iter()
                .position(|&sib| sib == other)
                .map_or(siblings.len(), |idx| idx + 1),
        };

        match parent_opt {
            None => self.roots.insert(insert_pos, handle),
            Some(p) => {
                if let Some(pnode) = self.nodes.get_mut(&p) {
                    pnode.children.insert(insert_pos, handle);
                }
            }
        }
        Some(handle)
    }

    /// `TVM_DELETEITEM`. Pass `TVI_ROOT` to delete all items.
    pub fn delete_item(&mut self, item: HTreeItem) -> bool {
        if item == TVI_ROOT || item == 0 {
            self.roots.clear();
            self.nodes.clear();
            self.caret = None;
            self.drop_hilite = None;
            self.first_visible_row = 0;
            return true;
        }
        let Some(parent_opt) = self.nodes.get(&item).map(|n| n.parent) else {
            return false;
        };
        match parent_opt {
            None => self.roots.retain(|&h| h != item),
            Some(p) => {
                if let Some(pnode) = self.nodes.get_mut(&p) {
                    pnode.children.retain(|&h| h != item);
                }
            }
        }
        self.remove_subtree(item);
        true
    }

    fn remove_subtree(&mut self, item: HTreeItem) {
        let mut stack = vec![item];
        while let Some(cur) = stack.pop() {
            if self.caret == Some(cur) {
                self.caret = None;
            }
            if self.drop_hilite == Some(cur) {
                self.drop_hilite = None;
            }
            if let Some(node) = self.nodes.remove(&cur) {
                stack.extend(node.children);
            }
        }
    }

    /// `TVM_EXPAND`. Supports `TVE_EXPAND`, `TVE_COLLAPSE`, `TVE_TOGGLE`, and `TVE_COLLAPSERESET`.
    pub fn expand(&mut self, item: HTreeItem, action: u32) -> bool {
        let Some(node) = self.nodes.get(&item) else {
            return false;
        };
        let is_expanded = (node.state & TVIS_EXPANDED) != 0;
        let mode = action & 0x0003;
        let reset = (action & TVE_COLLAPSERESET) != 0;

        let target_expand = match mode {
            TVE_EXPAND => true,
            TVE_COLLAPSE => false,
            TVE_TOGGLE => !is_expanded,
            _ => return false,
        };

        if target_expand {
            if let Some(n) = self.nodes.get_mut(&item) {
                if n.children.is_empty() {
                    return false;
                }
                n.state |= TVIS_EXPANDED | TVIS_EXPANDEDONCE;
            }
            true
        } else {
            let children_to_reset = if let Some(n) = self.nodes.get_mut(&item) {
                n.state &= !TVIS_EXPANDED;
                if reset {
                    n.state &= !TVIS_EXPANDEDONCE;
                    std::mem::take(&mut n.children)
                } else {
                    Vec::new()
                }
            } else {
                Vec::new()
            };
            for ch in children_to_reset {
                self.remove_subtree(ch);
            }
            true
        }
    }

    /// `TVM_SELECTITEM`. Supports `TVGN_CARET`, `TVGN_FIRSTVISIBLE`, and `TVGN_DROPHILITE`.
    pub fn select_item(&mut self, flag: u32, item: Option<HTreeItem>) -> bool {
        if let Some(h) = item {
            if !self.nodes.contains_key(&h) {
                return false;
            }
        }
        match flag {
            TVGN_CARET => {
                if let Some(prev) = self.caret {
                    if let Some(n) = self.nodes.get_mut(&prev) {
                        n.state &= !TVIS_SELECTED;
                    }
                }
                self.caret = item;
                if let Some(h) = item {
                    if let Some(n) = self.nodes.get_mut(&h) {
                        n.state |= TVIS_SELECTED;
                    }
                    self.ensure_visible(h);
                }
                true
            }
            TVGN_DROPHILITE => {
                self.drop_hilite = item;
                true
            }
            TVGN_FIRSTVISIBLE => {
                if let Some(h) = item {
                    let vis = self.visible_rows();
                    if let Some(pos) = vis.iter().position(|&(handle, _)| handle == h) {
                        self.first_visible_row = pos;
                        return true;
                    }
                }
                false
            }
            _ => false,
        }
    }

    /// `TVM_GETNEXTITEM`.
    pub fn get_next_item(&self, flag: u32, item: Option<HTreeItem>) -> Option<HTreeItem> {
        match flag {
            TVGN_ROOT => self.roots.first().copied(),
            TVGN_CARET => self.caret,
            TVGN_DROPHILITE => self.drop_hilite,
            TVGN_FIRSTVISIBLE => self
                .visible_rows()
                .get(self.first_visible_row)
                .map(|&(h, _)| h),
            TVGN_CHILD => {
                let h = item?;
                self.nodes.get(&h)?.children.first().copied()
            }
            TVGN_PARENT => {
                let h = item?;
                self.nodes.get(&h)?.parent
            }
            TVGN_NEXT => {
                let h = item?;
                let siblings = self.siblings_of(h)?;
                let pos = siblings.iter().position(|&s| s == h)?;
                siblings.get(pos + 1).copied()
            }
            TVGN_PREVIOUS => {
                let h = item?;
                let siblings = self.siblings_of(h)?;
                let pos = siblings.iter().position(|&s| s == h)?;
                if pos > 0 {
                    Some(siblings[pos - 1])
                } else {
                    None
                }
            }
            TVGN_NEXTVISIBLE => {
                let h = item?;
                let vis = self.visible_rows();
                let pos = vis.iter().position(|&(vh, _)| vh == h)?;
                vis.get(pos + 1).map(|&(vh, _)| vh)
            }
            TVGN_PREVIOUSVISIBLE => {
                let h = item?;
                let vis = self.visible_rows();
                let pos = vis.iter().position(|&(vh, _)| vh == h)?;
                if pos > 0 {
                    Some(vis[pos - 1].0)
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    fn siblings_of(&self, item: HTreeItem) -> Option<&[HTreeItem]> {
        let node = self.nodes.get(&item)?;
        match node.parent {
            None => Some(&self.roots),
            Some(p) => self.nodes.get(&p).map(|pn| pn.children.as_slice()),
        }
    }

    fn visible_rows(&self) -> Vec<(HTreeItem, usize)> {
        let mut out = Vec::new();
        for &r in &self.roots {
            self.collect_visible(r, 0, &mut out);
        }
        out
    }

    fn collect_visible(&self, handle: HTreeItem, depth: usize, out: &mut Vec<(HTreeItem, usize)>) {
        let Some(node) = self.nodes.get(&handle) else {
            return;
        };
        out.push((handle, depth));
        if (node.state & TVIS_EXPANDED) != 0 {
            for &ch in &node.children {
                self.collect_visible(ch, depth + 1, out);
            }
        }
    }

    /// `TVM_ENSUREVISIBLE`. Expands every ancestor and scrolls `item` into view.
    pub fn ensure_visible(&mut self, item: HTreeItem) -> bool {
        if !self.nodes.contains_key(&item) {
            return false;
        }
        let mut ancestors = Vec::new();
        let mut cur = self.nodes.get(&item).and_then(|n| n.parent);
        while let Some(p) = cur {
            ancestors.push(p);
            cur = self.nodes.get(&p).and_then(|n| n.parent);
        }
        for anc in ancestors.into_iter().rev() {
            if let Some(n) = self.nodes.get_mut(&anc) {
                n.state |= TVIS_EXPANDED | TVIS_EXPANDEDONCE;
            }
        }
        let vis = self.visible_rows();
        if let Some(row) = vis.iter().position(|&(h, _)| h == item) {
            let per_page = (self.client_size.cy / self.item_height).max(1) as usize;
            if row < self.first_visible_row {
                self.first_visible_row = row;
            } else if row >= self.first_visible_row + per_page {
                self.first_visible_row = row + 1 - per_page;
            }
        }
        true
    }

    /// `TVM_HITTEST`.
    pub fn hit_test(&self, pt: Point) -> TvHitTestInfo {
        if pt.y < 0 {
            return TvHitTestInfo {
                pt,
                flags: TVHT_ABOVE,
                item: None,
            };
        }
        if pt.y >= self.client_size.cy {
            return TvHitTestInfo {
                pt,
                flags: TVHT_BELOW,
                item: None,
            };
        }
        let vis = self.visible_rows();
        let row_offset = (pt.y / self.item_height) as usize;
        let row_idx = self.first_visible_row + row_offset;
        let Some(&(handle, depth)) = vis.get(row_idx) else {
            return TvHitTestInfo {
                pt,
                flags: TVHT_NOWHERE,
                item: None,
            };
        };
        let node = &self.nodes[&handle];
        let indent_x = (depth as i32) * self.indent;
        let button_right = indent_x + self.indent;
        let icon_right = button_right + 18;
        let label_w = (node.text.chars().count() as i32) * 7 + 8;
        let label_right = icon_right + label_w;

        let flags = if pt.x < indent_x {
            TVHT_ONITEMINDENT
        } else if pt.x < button_right {
            if !node.children.is_empty() {
                TVHT_ONITEMBUTTON
            } else {
                TVHT_ONITEMINDENT
            }
        } else if pt.x < icon_right {
            TVHT_ONITEMICON
        } else if pt.x < label_right {
            TVHT_ONITEMLABEL
        } else {
            TVHT_ONITEMRIGHT
        };

        TvHitTestInfo {
            pt,
            flags,
            item: Some(handle),
        }
    }
}

// ============================================================================
// SysTabControl32 (TCM_* in commctrl.h)
// ============================================================================

pub const TCM_FIRST: u32 = 0x1300;
pub const TCM_GETITEMCOUNT: u32 = TCM_FIRST + 4;
pub const TCM_DELETEITEM: u32 = TCM_FIRST + 8;
pub const TCM_DELETEALLITEMS: u32 = TCM_FIRST + 9;
pub const TCM_GETITEMRECT: u32 = TCM_FIRST + 10;
pub const TCM_GETCURSEL: u32 = TCM_FIRST + 11;
pub const TCM_SETCURSEL: u32 = TCM_FIRST + 12;
pub const TCM_HITTEST: u32 = TCM_FIRST + 13;
pub const TCM_ADJUSTRECT: u32 = TCM_FIRST + 40;
pub const TCM_GETITEMW: u32 = TCM_FIRST + 60;
pub const TCM_SETITEMW: u32 = TCM_FIRST + 61;
pub const TCM_INSERTITEMW: u32 = TCM_FIRST + 62;

pub const TCHT_NOWHERE: u32 = 0x0001;
pub const TCHT_ONITEMICON: u32 = 0x0002;
pub const TCHT_ONITEMLABEL: u32 = 0x0004;
pub const TCHT_ONITEM: u32 = TCHT_ONITEMICON | TCHT_ONITEMLABEL;

/// Win32 `TCITEMW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcItem {
    pub text: String,
    pub image: i32,
    pub lparam: isize,
}

impl TcItem {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            image: -1,
            lparam: 0,
        }
    }
}

/// Win32 `TCHITTESTINFO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TcHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub item: i32,
}

/// Exact `SysTabControl32` control.
#[derive(Debug, Clone)]
pub struct SysTabControl32 {
    pub bounds: Rect,
    tab_height: i32,
    items: Vec<TcItem>,
    item_rects: Vec<Rect>,
    cur_sel: i32,
}

impl SysTabControl32 {
    pub fn new(width: i32, height: i32) -> Self {
        Self {
            bounds: Rect::from_xywh(0, 0, width.max(1), height.max(24)),
            tab_height: 24,
            items: Vec::new(),
            item_rects: Vec::new(),
            cur_sel: -1,
        }
    }

    /// `TCM_INSERTITEMW`.
    pub fn insert_item(&mut self, index: usize, item: TcItem) -> usize {
        let pos = index.min(self.items.len());
        self.items.insert(pos, item);
        if self.cur_sel < 0 {
            self.cur_sel = 0;
        } else if (pos as i32) <= self.cur_sel {
            self.cur_sel += 1;
        }
        self.recompute_layout();
        pos
    }

    /// `TCM_DELETEITEM`.
    pub fn delete_item(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        if self.items.is_empty() {
            self.cur_sel = -1;
        } else if self.cur_sel >= self.items.len() as i32 {
            self.cur_sel = (self.items.len() - 1) as i32;
        }
        self.recompute_layout();
        true
    }

    /// `TCM_GETITEMCOUNT`.
    pub fn get_item_count(&self) -> usize {
        self.items.len()
    }

    /// `TCM_GETCURSEL`.
    pub const fn get_cur_sel(&self) -> i32 {
        self.cur_sel
    }

    /// `TCM_SETCURSEL`. Returns previous selected tab index (or `-1`).
    pub fn set_cur_sel(&mut self, index: i32) -> i32 {
        if index < 0 || (index as usize) >= self.items.len() {
            return -1;
        }
        let prev = self.cur_sel;
        self.cur_sel = index;
        prev
    }

    /// `TCM_GETITEMRECT`.
    pub fn get_item_rect(&self, index: usize) -> Option<Rect> {
        self.item_rects.get(index).copied()
    }

    /// `TCM_HITTEST`.
    pub fn hit_test(&self, pt: Point) -> TcHitTestInfo {
        for (i, (item, rect)) in self.items.iter().zip(self.item_rects.iter()).enumerate() {
            if rect.contains_point(pt) {
                let flags = if item.image >= 0 && pt.x < rect.left + 20 {
                    TCHT_ONITEMICON
                } else {
                    TCHT_ONITEMLABEL
                };
                return TcHitTestInfo {
                    pt,
                    flags,
                    item: i as i32,
                };
            }
        }
        TcHitTestInfo {
            pt,
            flags: TCHT_NOWHERE,
            item: -1,
        }
    }

    /// `TCM_ADJUSTRECT`.
    ///
    /// When `larger == false`, converts a window rectangle into the inner display area.
    /// When `larger == true`, converts a display area into the required window rectangle.
    pub fn adjust_rect(&self, larger: bool, rect: Rect) -> Rect {
        let strip_h = self.tab_height + 2;
        let inset = 4;
        if larger {
            Rect::new(
                rect.left - inset,
                rect.top - strip_h,
                rect.right + inset,
                rect.bottom + inset,
            )
        } else {
            Rect::new(
                rect.left + inset,
                rect.top + strip_h,
                rect.right - inset,
                rect.bottom - inset,
            )
        }
    }

    fn recompute_layout(&mut self) {
        self.item_rects.clear();
        let mut x = 2;
        for item in &self.items {
            let icon_w = if item.image >= 0 { 18 } else { 0 };
            let text_w = (item.text.chars().count() as i32) * 7 + 16;
            let w = (icon_w + text_w).max(40);
            self.item_rects
                .push(Rect::from_xywh(x, 2, w, self.tab_height));
            x += w;
        }
    }
}

// ============================================================================
// tooltips_class32 (TTM_* in commctrl.h)
// ============================================================================

pub const TTM_ACTIVATE: u32 = WM_USER + 1;
pub const TTM_SETDELAYTIME: u32 = WM_USER + 3;
pub const TTM_TRACKACTIVATE: u32 = WM_USER + 17;
pub const TTM_TRACKPOSITION: u32 = WM_USER + 18;
pub const TTM_ADDTOOLW: u32 = WM_USER + 50;
pub const TTM_DELTOOLW: u32 = WM_USER + 51;
pub const TTM_UPDATETIPTEXTW: u32 = WM_USER + 57;

pub const TTF_IDISHWND: u32 = 0x0001;
pub const TTF_CENTERTIP: u32 = 0x0002;
pub const TTF_SUBCLASS: u32 = 0x0010;
pub const TTF_TRACK: u32 = 0x0020;
pub const TTF_ABSOLUTE: u32 = 0x0080;

/// Win32 `TTTOOLINFOW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolInfo {
    pub flags: u32,
    pub hwnd: u32,
    pub id: usize,
    pub rect: Rect,
    pub text: String,
}

/// Exact `tooltips_class32` control.
#[derive(Debug, Clone)]
pub struct ToolTip32 {
    active: bool,
    tracking_active: bool,
    tracking_tool: Option<(u32, usize)>,
    track_pos: Point,
    tools: Vec<ToolInfo>,
}

impl Default for ToolTip32 {
    fn default() -> Self {
        Self::new()
    }
}

impl ToolTip32 {
    pub fn new() -> Self {
        Self {
            active: true,
            tracking_active: false,
            tracking_tool: None,
            track_pos: Point::default(),
            tools: Vec::new(),
        }
    }

    /// `TTM_ADDTOOLW`.
    pub fn add_tool(&mut self, info: ToolInfo) -> bool {
        if self
            .tools
            .iter()
            .any(|t| t.hwnd == info.hwnd && t.id == info.id)
        {
            return false;
        }
        self.tools.push(info);
        true
    }

    /// `TTM_UPDATETIPTEXTW`.
    pub fn update_tip_text(&mut self, hwnd: u32, id: usize, text: impl Into<String>) -> bool {
        let Some(tool) = self.tools.iter_mut().find(|t| t.hwnd == hwnd && t.id == id) else {
            return false;
        };
        tool.text = text.into();
        true
    }

    /// `TTM_ACTIVATE`.
    pub fn activate(&mut self, enable: bool) {
        self.active = enable;
        if !enable {
            self.tracking_active = false;
        }
    }

    pub const fn is_active(&self) -> bool {
        self.active
    }

    /// `TTM_TRACKACTIVATE`.
    pub fn track_activate(&mut self, activate: bool, hwnd: u32, id: usize) -> bool {
        if activate {
            if !self.tools.iter().any(|t| t.hwnd == hwnd && t.id == id) {
                return false;
            }
            self.tracking_active = true;
            self.tracking_tool = Some((hwnd, id));
        } else {
            self.tracking_active = false;
            self.tracking_tool = None;
        }
        true
    }

    /// `TTM_TRACKPOSITION`.
    pub fn track_position(&mut self, x: i32, y: i32) {
        self.track_pos = Point::new(x, y);
    }

    pub const fn is_tracking(&self) -> bool {
        self.tracking_active
    }

    pub const fn track_pos(&self) -> Point {
        self.track_pos
    }

    /// Resolve the active tooltip text at `(hwnd, pt)`.
    pub fn tip_at(&self, hwnd: u32, pt: Point) -> Option<&str> {
        if !self.active {
            return None;
        }
        if self.tracking_active {
            if let Some((th, tid)) = self.tracking_tool {
                return self
                    .tools
                    .iter()
                    .find(|t| t.hwnd == th && t.id == tid)
                    .map(|t| t.text.as_str());
            }
        }
        self.tools
            .iter()
            .find(|t| t.hwnd == hwnd && t.rect.contains_point(pt))
            .map(|t| t.text.as_str())
    }
}

// ============================================================================
// InitCommonControlsEx (commctrl.h)
// ============================================================================

pub const ICC_LISTVIEW_CLASSES: u32 = 0x0000_0001;
pub const ICC_TREEVIEW_CLASSES: u32 = 0x0000_0002;
pub const ICC_BAR_CLASSES: u32 = 0x0000_0004;
pub const ICC_TAB_CLASSES: u32 = 0x0000_0008;
pub const ICC_UPDOWN_CLASS: u32 = 0x0000_0010;
pub const ICC_PROGRESS_CLASS: u32 = 0x0000_0020;
pub const ICC_HOTKEY_CLASS: u32 = 0x0000_0040;
pub const ICC_ANIMATE_CLASS: u32 = 0x0000_0080;
pub const ICC_WIN95_CLASSES: u32 = 0x0000_00FF;
pub const ICC_DATE_CLASSES: u32 = 0x0000_0100;
pub const ICC_USEREX_CLASSES: u32 = 0x0000_0200;
pub const ICC_COOL_CLASSES: u32 = 0x0000_0400;
pub const ICC_INTERNET_CLASSES: u32 = 0x0000_0800;
pub const ICC_PAGESCROLLER_CLASS: u32 = 0x0000_1000;
pub const ICC_NATIVEFNTCTL_CLASS: u32 = 0x0000_2000;
pub const ICC_STANDARD_CLASSES: u32 = 0x0000_4000;
pub const ICC_LINK_CLASS: u32 = 0x0000_8000;

/// Win32 `INITCOMMONCONTROLSEX`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InitCommonControlsEx {
    pub icc_flags: u32,
}

/// Register the common control window classes indicated by `config.icc_flags`.
/// Returns the Win32 class names registered for the requested bitmask.
pub fn init_common_controls_ex(config: InitCommonControlsEx) -> Vec<&'static str> {
    let f = config.icc_flags;
    let mut classes = Vec::new();
    if (f & ICC_LISTVIEW_CLASSES) != 0 {
        classes.push("SysListView32");
        classes.push("SysHeader32");
    }
    if (f & ICC_TREEVIEW_CLASSES) != 0 {
        classes.push("SysTreeView32");
        classes.push("tooltips_class32");
    }
    if (f & ICC_BAR_CLASSES) != 0 {
        classes.push("ToolbarWindow32");
        classes.push("msctls_statusbar32");
        classes.push("msctls_trackbar32");
        if !classes.contains(&"tooltips_class32") {
            classes.push("tooltips_class32");
        }
    }
    if (f & ICC_TAB_CLASSES) != 0 {
        classes.push("SysTabControl32");
        if !classes.contains(&"tooltips_class32") {
            classes.push("tooltips_class32");
        }
    }
    if (f & ICC_UPDOWN_CLASS) != 0 {
        classes.push("msctls_updown32");
    }
    if (f & ICC_PROGRESS_CLASS) != 0 {
        classes.push("msctls_progress32");
    }
    if (f & ICC_HOTKEY_CLASS) != 0 {
        classes.push("msctls_hotkey32");
    }
    if (f & ICC_ANIMATE_CLASS) != 0 {
        classes.push("SysAnimate32");
    }
    if (f & ICC_DATE_CLASSES) != 0 {
        classes.push("SysDateTimePick32");
        classes.push("SysMonthCal32");
    }
    if (f & ICC_USEREX_CLASSES) != 0 {
        classes.push("ComboBoxEx32");
    }
    if (f & ICC_COOL_CLASSES) != 0 {
        classes.push("ReBarWindow32");
    }
    if (f & ICC_INTERNET_CLASSES) != 0 {
        classes.push("SysIPAddress32");
    }
    if (f & ICC_PAGESCROLLER_CLASS) != 0 {
        classes.push("SysPager");
    }
    if (f & ICC_NATIVEFNTCTL_CLASS) != 0 {
        classes.push("NativeFontCtl");
    }
    if (f & ICC_LINK_CLASS) != 0 {
        classes.push("SysLink");
    }
    classes
}

// ============================================================================
// TaskDialogIndirect (comctl32 v6.0 in commctrl.h)
// ============================================================================

pub const TDCBF_OK_BUTTON: u32 = 0x0001;
pub const TDCBF_YES_BUTTON: u32 = 0x0002;
pub const TDCBF_NO_BUTTON: u32 = 0x0004;
pub const TDCBF_CANCEL_BUTTON: u32 = 0x0008;
pub const TDCBF_RETRY_BUTTON: u32 = 0x0010;
pub const TDCBF_CLOSE_BUTTON: u32 = 0x0020;

pub const IDOK: i32 = 1;
pub const IDCANCEL: i32 = 2;
pub const IDRETRY: i32 = 4;
pub const IDYES: i32 = 6;
pub const IDNO: i32 = 7;
pub const IDCLOSE: i32 = 8;

pub const TDF_ENABLE_HYPERLINKS: u32 = 0x0001;
pub const TDF_ALLOW_DIALOG_CANCELLATION: u32 = 0x0008;
pub const TDF_USE_COMMAND_LINKS: u32 = 0x0010;
pub const TDF_EXPAND_FOOTER_AREA: u32 = 0x0040;
pub const TDF_EXPANDED_BY_DEFAULT: u32 = 0x0080;
pub const TDF_VERIFICATION_FLAG_CHECKED: u32 = 0x0100;
pub const TDF_SHOW_PROGRESS_BAR: u32 = 0x0200;
pub const TDF_SHOW_MARQUEE_PROGRESS_BAR: u32 = 0x0400;

pub const TDN_CREATED: u32 = 0;
pub const TDN_NAVIGATED: u32 = 1;
pub const TDN_BUTTON_CLICKED: u32 = 2;
pub const TDN_HYPERLINK_CLICKED: u32 = 3;
pub const TDN_TIMER: u32 = 4;
pub const TDN_DESTROYED: u32 = 5;
pub const TDN_RADIO_BUTTON_CLICKED: u32 = 6;
pub const TDN_DIALOG_CONSTRUCTED: u32 = 7;
pub const TDN_VERIFICATION_CLICKED: u32 = 8;
pub const TDN_HELP: u32 = 9;
pub const TDN_EXPANDO_BUTTON_CLICKED: u32 = 10;

/// Win32 `TASKDIALOG_BUTTON`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskDialogButton {
    pub id: i32,
    pub text: String,
}

/// Win32 `TASKDIALOGCONFIG`.
#[derive(Debug, Clone, Default)]
pub struct TaskDialogConfig {
    pub flags: u32,
    pub common_buttons: u32,
    pub window_title: String,
    pub main_instruction: String,
    pub content: String,
    pub buttons: Vec<TaskDialogButton>,
    pub default_button: i32,
    pub radio_buttons: Vec<TaskDialogButton>,
    pub default_radio_button: i32,
    pub verification_text: Option<String>,
    pub expanded_information: Option<String>,
    pub footer: Option<String>,
}

/// Interactive event sent into [`task_dialog_indirect`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskDialogEvent {
    ClickButton(i32),
    SelectRadio(i32),
    SetVerification(bool),
    ToggleExpanded(bool),
}

/// Output of `TaskDialogIndirect`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskDialogResult {
    pub button_id: i32,
    pub radio_button_id: i32,
    pub verification_checked: bool,
    pub expanded: bool,
}

impl TaskDialogConfig {
    /// Resolve the effective default button ID using Win32 precedence:
    /// explicit `default_button`, else first custom button, else first common button, else `IDOK`.
    pub fn resolved_default_button(&self) -> i32 {
        if self.default_button != 0 {
            return self.default_button;
        }
        if let Some(btn) = self.buttons.first() {
            return btn.id;
        }
        let common_order = [
            (TDCBF_OK_BUTTON, IDOK),
            (TDCBF_YES_BUTTON, IDYES),
            (TDCBF_NO_BUTTON, IDNO),
            (TDCBF_RETRY_BUTTON, IDRETRY),
            (TDCBF_CANCEL_BUTTON, IDCANCEL),
            (TDCBF_CLOSE_BUTTON, IDCLOSE),
        ];
        for (flag, id) in common_order {
            if (self.common_buttons & flag) != 0 {
                return id;
            }
        }
        IDOK
    }

    pub fn resolved_default_radio(&self) -> i32 {
        if self.default_radio_button != 0 {
            return self.default_radio_button;
        }
        self.radio_buttons.first().map_or(0, |r| r.id)
    }
}

/// `TaskDialogIndirect(pTaskConfig, pnButton, pnRadioButton, pfVerificationFlagChecked)`.
///
/// Runs the exact Win32 notification lifecycle:
/// `TDN_DIALOG_CONSTRUCTED` -> `TDN_CREATED` -> scripted `events` -> `TDN_DESTROYED`.
/// Returning `false` (`S_FALSE`) from the callback on `TDN_BUTTON_CLICKED` prevents the
/// dialog from closing, matching Win32 `PFTASKDIALOGCALLBACK`.
pub fn task_dialog_indirect<F>(
    config: &TaskDialogConfig,
    events: &[TaskDialogEvent],
    mut callback: F,
) -> TaskDialogResult
where
    F: FnMut(u32, usize) -> bool,
{
    let mut selected_button = config.resolved_default_button();
    let mut selected_radio = config.resolved_default_radio();
    let mut verification_checked = (config.flags & TDF_VERIFICATION_FLAG_CHECKED) != 0;
    let mut expanded = (config.flags & TDF_EXPANDED_BY_DEFAULT) != 0;

    let _ = callback(TDN_DIALOG_CONSTRUCTED, 0);
    let _ = callback(TDN_CREATED, 0);

    let mut closed = false;
    for ev in events {
        match *ev {
            TaskDialogEvent::SelectRadio(id) => {
                selected_radio = id;
                let _ = callback(TDN_RADIO_BUTTON_CLICKED, id as usize);
            }
            TaskDialogEvent::SetVerification(checked) => {
                verification_checked = checked;
                let _ = callback(TDN_VERIFICATION_CLICKED, usize::from(checked));
            }
            TaskDialogEvent::ToggleExpanded(exp) => {
                expanded = exp;
                let _ = callback(TDN_EXPANDO_BUTTON_CLICKED, usize::from(exp));
            }
            TaskDialogEvent::ClickButton(id) => {
                selected_button = id;
                // Returning true (S_OK) closes the dialog; false (S_FALSE) vetoes close.
                if callback(TDN_BUTTON_CLICKED, id as usize) {
                    closed = true;
                    break;
                }
            }
        }
    }

    if !closed {
        let _ = callback(TDN_BUTTON_CLICKED, selected_button as usize);
    }
    let _ = callback(TDN_DESTROYED, 0);

    TaskDialogResult {
        button_id: selected_button,
        radio_button_id: selected_radio,
        verification_checked,
        expanded,
    }
}
