//! NT 5.1 `comctl32` ListView (`listview.c`) and TreeView (`treeview.c`) controls.
//!
//! Independent 1:1 Rust state-machine, layout, hit-test, and visual geometry
//! implementation compatible with `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

use super::{Point, Rect};

// ============================================================================
// ListView constants (commctrl.h / listview.h)
// ============================================================================

pub const LVM_FIRST: u32 = 0x1000;
pub const LVM_GETITEMCOUNT: u32 = LVM_FIRST + 4;
pub const LVM_GETITEMA: u32 = LVM_FIRST + 5;
pub const LVM_SETITEMA: u32 = LVM_FIRST + 6;
pub const LVM_INSERTITEMA: u32 = LVM_FIRST + 7;
pub const LVM_DELETEITEM: u32 = LVM_FIRST + 8;
pub const LVM_DELETEALLITEMS: u32 = LVM_FIRST + 9;
pub const LVM_GETNEXTITEM: u32 = LVM_FIRST + 12;
pub const LVM_GETITEMRECT: u32 = LVM_FIRST + 14;
pub const LVM_SETITEMPOSITION: u32 = LVM_FIRST + 15;
pub const LVM_GETITEMPOSITION: u32 = LVM_FIRST + 16;
pub const LVM_HITTEST: u32 = LVM_FIRST + 18;
pub const LVM_INSERTCOLUMNA: u32 = LVM_FIRST + 27;
pub const LVM_DELETECOLUMN: u32 = LVM_FIRST + 28;
pub const LVM_GETCOLUMNWIDTH: u32 = LVM_FIRST + 29;
pub const LVM_SETCOLUMNWIDTH: u32 = LVM_FIRST + 30;
pub const LVM_SORTITEMS: u32 = LVM_FIRST + 48;
pub const LVM_GETITEMW: u32 = LVM_FIRST + 75;
pub const LVM_SETITEMW: u32 = LVM_FIRST + 76;
pub const LVM_INSERTITEMW: u32 = LVM_FIRST + 77;
pub const LVM_SORTITEMSEX: u32 = LVM_FIRST + 81;
pub const LVM_INSERTCOLUMNW: u32 = LVM_FIRST + 97;

pub const LVM_GETITEM: u32 = LVM_GETITEMW;
pub const LVM_SETITEM: u32 = LVM_SETITEMW;
pub const LVM_INSERTITEM: u32 = LVM_INSERTITEMW;
pub const LVM_INSERTCOLUMN: u32 = LVM_INSERTCOLUMNW;

pub const LVS_ICON: u32 = 0x0000;
pub const LVS_REPORT: u32 = 0x0001;
pub const LVS_SMALLICON: u32 = 0x0002;
pub const LVS_LIST: u32 = 0x0003;
pub const LVS_TYPEMASK: u32 = 0x0003;
pub const LVS_SINGLESEL: u32 = 0x0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0008;
pub const LVS_SORTASCENDING: u32 = 0x0010;
pub const LVS_SORTDESCENDING: u32 = 0x0020;
pub const LVS_AUTOARRANGE: u32 = 0x0100;
pub const LVS_EDITLABELS: u32 = 0x0200;
pub const LVS_OWNERDATA: u32 = 0x1000;
pub const LVS_NOCOLUMNHEADER: u32 = 0x4000;
pub const LVS_NOSORTHEADER: u32 = 0x8000;

pub const LVIF_TEXT: u32 = 0x0001;
pub const LVIF_IMAGE: u32 = 0x0002;
pub const LVIF_PARAM: u32 = 0x0004;
pub const LVIF_STATE: u32 = 0x0008;
pub const LVIF_INDENT: u32 = 0x0010;

pub const LVIS_FOCUSED: u32 = 0x0001;
pub const LVIS_SELECTED: u32 = 0x0002;
pub const LVIS_CUT: u32 = 0x0004;
pub const LVIS_DROPHILITED: u32 = 0x0008;
pub const LVIS_STATEIMAGEMASK: u32 = 0xF000;

pub const LVCF_FMT: u32 = 0x0001;
pub const LVCF_WIDTH: u32 = 0x0002;
pub const LVCF_TEXT: u32 = 0x0004;
pub const LVCF_SUBITEM: u32 = 0x0008;
pub const LVCF_IMAGE: u32 = 0x0010;
pub const LVCF_ORDER: u32 = 0x0020;

pub const LVCFMT_LEFT: u32 = 0x0000;
pub const LVCFMT_RIGHT: u32 = 0x0001;
pub const LVCFMT_CENTER: u32 = 0x0002;
pub const LVCFMT_JUSTIFYMASK: u32 = 0x0003;

pub const LVSCW_AUTOSIZE: i32 = -1;
pub const LVSCW_AUTOSIZE_USEHEADER: i32 = -2;

pub const LVHT_NOWHERE: u32 = 0x0001;
pub const LVHT_ONITEMICON: u32 = 0x0002;
pub const LVHT_ONITEMLABEL: u32 = 0x0004;
pub const LVHT_ONITEMSTATEICON: u32 = 0x0008;
pub const LVHT_ONITEM: u32 = LVHT_ONITEMICON | LVHT_ONITEMLABEL | LVHT_ONITEMSTATEICON;
pub const LVHT_ABOVE: u32 = 0x0008;
pub const LVHT_BELOW: u32 = 0x0010;
pub const LVHT_TORIGHT: u32 = 0x0020;
pub const LVHT_TOLEFT: u32 = 0x0040;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListViewMode {
    Icon,
    Report,
    SmallIcon,
    List,
}

impl ListViewMode {
    pub fn from_style(style: u32) -> Self {
        match style & LVS_TYPEMASK {
            LVS_REPORT => Self::Report,
            LVS_SMALLICON => Self::SmallIcon,
            LVS_LIST => Self::List,
            _ => Self::Icon,
        }
    }

    pub fn to_style_bits(self) -> u32 {
        match self {
            Self::Icon => LVS_ICON,
            Self::Report => LVS_REPORT,
            Self::SmallIcon => LVS_SMALLICON,
            Self::List => LVS_LIST,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LvColumn {
    pub fmt: u32,
    pub width: i32,
    pub text: String,
    pub sub_item: usize,
    pub image: i32,
    pub order: usize,
}

impl LvColumn {
    pub fn new(text: impl Into<String>, width: i32) -> Self {
        Self {
            fmt: LVCFMT_LEFT,
            width: width.max(0),
            text: text.into(),
            sub_item: 0,
            image: -1,
            order: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LvItem {
    pub text: String,
    pub sub_items: Vec<String>,
    pub image: i32,
    pub state: u32,
    pub lparam: isize,
    pub indent: i32,
    pub position: Point,
}

impl LvItem {
    pub fn new(text: impl Into<String>, lparam: isize) -> Self {
        Self {
            text: text.into(),
            sub_items: Vec::new(),
            image: -1,
            state: 0,
            lparam,
            indent: 0,
            position: Point::new(0, 0),
        }
    }

    pub fn text_for_sub_item(&self, sub_item: usize) -> &str {
        if sub_item == 0 {
            &self.text
        } else {
            self.sub_items
                .get(sub_item - 1)
                .map(|s| s.as_str())
                .unwrap_or("")
        }
    }

    pub fn set_text_for_sub_item(&mut self, sub_item: usize, text: impl Into<String>) {
        if sub_item == 0 {
            self.text = text.into();
        } else {
            let idx = sub_item - 1;
            if self.sub_items.len() <= idx {
                self.sub_items.resize(idx + 1, String::new());
            }
            self.sub_items[idx] = text.into();
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LvHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub item: Option<usize>,
    pub sub_item: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LvItemLayout {
    pub bounds: Rect,
    pub icon_rect: Rect,
    pub label_rect: Rect,
}

/// NT 5.1 ListView control (`SysListView32`).
#[derive(Debug, Clone)]
pub struct ListViewControl {
    pub style: u32,
    pub viewport: Rect,
    pub header_height: i32,
    pub row_height: i32,
    pub icon_cell_width: i32,
    pub icon_cell_height: i32,
    pub small_icon_cell_width: i32,
    pub small_icon_cell_height: i32,
    pub list_column_width: i32,
    pub scroll_x: i32,
    pub scroll_y: i32,
    columns: Vec<LvColumn>,
    items: Vec<LvItem>,
    focus_index: Option<usize>,
    anchor_index: Option<usize>,
    checkboxes: bool,
}

impl ListViewControl {
    pub fn new(style: u32, viewport: Rect) -> Self {
        Self {
            style,
            viewport,
            header_height: 20,
            row_height: 18,
            icon_cell_width: 75,
            icon_cell_height: 75,
            small_icon_cell_width: 140,
            small_icon_cell_height: 20,
            list_column_width: 150,
            scroll_x: 0,
            scroll_y: 0,
            columns: Vec::new(),
            items: Vec::new(),
            focus_index: None,
            anchor_index: None,
            checkboxes: false,
        }
    }

    pub fn view_mode(&self) -> ListViewMode {
        ListViewMode::from_style(self.style)
    }

    pub fn set_view_mode(&mut self, mode: ListViewMode) {
        self.style = (self.style & !LVS_TYPEMASK) | mode.to_style_bits();
        self.recompute_icon_positions();
    }

    pub fn set_checkboxes(&mut self, enabled: bool) {
        self.checkboxes = enabled;
    }

    pub fn has_checkboxes(&self) -> bool {
        self.checkboxes
    }

    pub fn item_count(&self) -> usize {
        self.items.len()
    }

    pub fn column_count(&self) -> usize {
        self.columns.len()
    }

    pub fn columns(&self) -> &[LvColumn] {
        &self.columns
    }

    pub fn items(&self) -> &[LvItem] {
        &self.items
    }

    /// `LVM_INSERTCOLUMN`
    pub fn insert_column(&mut self, index: usize, mut col: LvColumn) -> usize {
        let idx = index.min(self.columns.len());
        col.sub_item = idx;
        col.order = idx;
        self.columns.insert(idx, col);
        for (i, c) in self.columns.iter_mut().enumerate() {
            c.sub_item = i;
            c.order = i;
        }
        idx
    }

    /// `LVM_DELETECOLUMN`
    pub fn delete_column(&mut self, index: usize) -> bool {
        if index >= self.columns.len() {
            return false;
        }
        self.columns.remove(index);
        for (i, c) in self.columns.iter_mut().enumerate() {
            c.sub_item = i;
            c.order = i;
        }
        true
    }

    /// `LVM_SETCOLUMNWIDTH` with support for `LVSCW_AUTOSIZE` and `LVSCW_AUTOSIZE_USEHEADER`.
    pub fn set_column_width(&mut self, index: usize, width: i32) -> bool {
        if index >= self.columns.len() {
            return false;
        }
        let resolved = match width {
            LVSCW_AUTOSIZE => self.measure_column_content_width(index, false),
            LVSCW_AUTOSIZE_USEHEADER => self.measure_column_content_width(index, true),
            w => w.max(0),
        };
        self.columns[index].width = resolved;
        true
    }

    /// Resizes a column interactively (clamped to a minimum width of 12 px unless 0 is requested).
    pub fn resize_column(&mut self, index: usize, new_width: i32) -> bool {
        if index >= self.columns.len() {
            return false;
        }
        self.columns[index].width = new_width.max(12);
        true
    }

    pub fn get_column_width(&self, index: usize) -> Option<i32> {
        self.columns.get(index).map(|c| c.width)
    }

    fn measure_column_content_width(&self, col_index: usize, include_header: bool) -> i32 {
        let mut max_chars = 0usize;
        if include_header {
            if let Some(col) = self.columns.get(col_index) {
                max_chars = col.text.len();
            }
        }
        for item in &self.items {
            max_chars = max_chars.max(item.text_for_sub_item(col_index).len());
        }
        let padding = if col_index == 0 { 28 } else { 14 };
        (max_chars as i32) * 7 + padding
    }

    /// `LVM_INSERTITEM`
    pub fn insert_item(&mut self, index: usize, item: LvItem) -> usize {
        let insert_idx = if (self.style & LVS_SORTASCENDING) != 0 {
            self.items
                .iter()
                .position(|existing| existing.text > item.text)
                .unwrap_or(self.items.len())
        } else if (self.style & LVS_SORTDESCENDING) != 0 {
            self.items
                .iter()
                .position(|existing| existing.text < item.text)
                .unwrap_or(self.items.len())
        } else {
            index.min(self.items.len())
        };

        self.items.insert(insert_idx, item);
        if let Some(f) = self.focus_index {
            if insert_idx <= f {
                self.focus_index = Some(f + 1);
            }
        }
        if let Some(a) = self.anchor_index {
            if insert_idx <= a {
                self.anchor_index = Some(a + 1);
            }
        }
        self.recompute_icon_positions();
        insert_idx
    }

    /// `LVM_GETITEM`
    pub fn get_item(&self, index: usize) -> Option<&LvItem> {
        self.items.get(index)
    }

    /// `LVM_SETITEM`
    pub fn set_item(&mut self, index: usize, item: LvItem) -> bool {
        if let Some(slot) = self.items.get_mut(index) {
            *slot = item;
            true
        } else {
            false
        }
    }

    pub fn set_sub_item_text(
        &mut self,
        index: usize,
        sub_item: usize,
        text: impl Into<String>,
    ) -> bool {
        if let Some(item) = self.items.get_mut(index) {
            item.set_text_for_sub_item(sub_item, text);
            true
        } else {
            false
        }
    }

    pub fn get_item_text(&self, index: usize, sub_item: usize) -> Option<&str> {
        self.items.get(index).map(|i| i.text_for_sub_item(sub_item))
    }

    /// `LVM_DELETEITEM`
    pub fn delete_item(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        self.focus_index = self.focus_index.and_then(|f| {
            if f == index {
                None
            } else if f > index {
                Some(f - 1)
            } else {
                Some(f)
            }
        });
        self.anchor_index = self.anchor_index.and_then(|a| {
            if a == index {
                None
            } else if a > index {
                Some(a - 1)
            } else {
                Some(a)
            }
        });
        self.recompute_icon_positions();
        true
    }

    /// `LVM_DELETEALLITEMS`
    pub fn delete_all_items(&mut self) {
        self.items.clear();
        self.focus_index = None;
        self.anchor_index = None;
    }

    /// `LVM_SORTITEMS`: compares item `lparam` values via `compare(lparam1, lparam2, sort_lparam)`.
    pub fn sort_items<F>(&mut self, sort_lparam: isize, mut compare: F) -> bool
    where
        F: FnMut(isize, isize, isize) -> Ordering,
    {
        if (self.style & LVS_OWNERDATA) != 0 {
            return false;
        }
        self.items
            .sort_by(|a, b| compare(a.lparam, b.lparam, sort_lparam));
        self.sync_focus_from_state();
        self.recompute_icon_positions();
        true
    }

    /// `LVM_SORTITEMSEX`: compares item indices via `compare(idx1, idx2, sort_lparam)`.
    pub fn sort_items_ex<F>(&mut self, sort_lparam: isize, mut compare: F) -> bool
    where
        F: FnMut(usize, usize, isize) -> Ordering,
    {
        if (self.style & LVS_OWNERDATA) != 0 {
            return false;
        }
        let mut order: Vec<usize> = (0..self.items.len()).collect();
        order.sort_by(|&a, &b| compare(a, b, sort_lparam));
        let mut sorted = Vec::with_capacity(self.items.len());
        let old = core::mem::take(&mut self.items);
        let mut slots: Vec<Option<LvItem>> = old.into_iter().map(Some).collect();
        for idx in order {
            if let Some(item) = slots[idx].take() {
                sorted.push(item);
            }
        }
        self.items = sorted;
        self.sync_focus_from_state();
        self.recompute_icon_positions();
        true
    }

    fn sync_focus_from_state(&mut self) {
        self.focus_index = self
            .items
            .iter()
            .position(|it| (it.state & LVIS_FOCUSED) != 0);
    }

    pub fn set_item_state(&mut self, index: usize, state: u32, mask: u32) -> bool {
        if index >= self.items.len() {
            return false;
        }
        let single_sel = (self.style & LVS_SINGLESEL) != 0;
        if single_sel && (mask & LVIS_SELECTED) != 0 && (state & LVIS_SELECTED) != 0 {
            for (i, item) in self.items.iter_mut().enumerate() {
                if i != index {
                    item.state &= !LVIS_SELECTED;
                }
            }
        }
        if (mask & LVIS_FOCUSED) != 0 && (state & LVIS_FOCUSED) != 0 {
            for (i, item) in self.items.iter_mut().enumerate() {
                if i != index {
                    item.state &= !LVIS_FOCUSED;
                }
            }
            self.focus_index = Some(index);
        }
        let item = &mut self.items[index];
        item.state = (item.state & !mask) | (state & mask);
        true
    }

    pub fn get_item_state(&self, index: usize, mask: u32) -> u32 {
        self.items
            .get(index)
            .map(|i| i.state & mask)
            .unwrap_or(0)
    }

    /// Handles mouse click selection semantics (single-select, Ctrl toggle, Shift range).
    pub fn click_item(&mut self, index: usize, ctrl: bool, shift: bool) -> bool {
        if index >= self.items.len() {
            return false;
        }
        let single_sel = (self.style & LVS_SINGLESEL) != 0;
        if single_sel || (!ctrl && !shift) {
            for item in &mut self.items {
                item.state &= !(LVIS_SELECTED | LVIS_FOCUSED);
            }
            self.items[index].state |= LVIS_SELECTED | LVIS_FOCUSED;
            self.focus_index = Some(index);
            self.anchor_index = Some(index);
        } else if shift {
            let anchor = self.anchor_index.unwrap_or(index);
            let lo = anchor.min(index);
            let hi = anchor.max(index);
            for (i, item) in self.items.iter_mut().enumerate() {
                if !ctrl {
                    item.state &= !LVIS_SELECTED;
                }
                item.state &= !LVIS_FOCUSED;
                if i >= lo && i <= hi {
                    item.state |= LVIS_SELECTED;
                }
            }
            self.items[index].state |= LVIS_FOCUSED;
            self.focus_index = Some(index);
        } else if ctrl {
            for item in &mut self.items {
                item.state &= !LVIS_FOCUSED;
            }
            let item = &mut self.items[index];
            item.state ^= LVIS_SELECTED;
            item.state |= LVIS_FOCUSED;
            self.focus_index = Some(index);
            self.anchor_index = Some(index);
        }
        true
    }

    pub fn selected_indices(&self) -> Vec<usize> {
        self.items
            .iter()
            .enumerate()
            .filter_map(|(i, it)| {
                if (it.state & LVIS_SELECTED) != 0 {
                    Some(i)
                } else {
                    None
                }
            })
            .collect()
    }

    pub fn focus_index(&self) -> Option<usize> {
        self.focus_index
    }

    fn report_header_offset(&self) -> i32 {
        if self.view_mode() == ListViewMode::Report && (self.style & LVS_NOCOLUMNHEADER) == 0 {
            self.header_height
        } else {
            0
        }
    }

    fn recompute_icon_positions(&mut self) {
        let view_w = self.viewport.width().max(1);
        let view_h = self.viewport.height().max(1);
        match self.view_mode() {
            ListViewMode::Icon => {
                let cols = (view_w / self.icon_cell_width.max(1)).max(1) as usize;
                for (i, item) in self.items.iter_mut().enumerate() {
                    let col = (i % cols) as i32;
                    let row = (i / cols) as i32;
                    item.position = Point::new(
                        col * self.icon_cell_width,
                        row * self.icon_cell_height,
                    );
                }
            }
            ListViewMode::SmallIcon => {
                let cols = (view_w / self.small_icon_cell_width.max(1)).max(1) as usize;
                for (i, item) in self.items.iter_mut().enumerate() {
                    let col = (i % cols) as i32;
                    let row = (i / cols) as i32;
                    item.position = Point::new(
                        col * self.small_icon_cell_width,
                        row * self.small_icon_cell_height,
                    );
                }
            }
            ListViewMode::List => {
                let rows = (view_h / self.row_height.max(1)).max(1) as usize;
                for (i, item) in self.items.iter_mut().enumerate() {
                    let col = (i / rows) as i32;
                    let row = (i % rows) as i32;
                    item.position = Point::new(col * self.list_column_width, row * self.row_height);
                }
            }
            ListViewMode::Report => {
                let hdr = self.report_header_offset();
                for (i, item) in self.items.iter_mut().enumerate() {
                    item.position = Point::new(0, hdr + (i as i32) * self.row_height);
                }
            }
        }
    }

    /// Computes item bounds, icon rect, and label rect in client coordinates (`LVM_GETITEMRECT`).
    pub fn get_item_layout(&self, index: usize) -> Option<LvItemLayout> {
        let item = self.items.get(index)?;
        let ox = self.viewport.left - self.scroll_x;
        let oy = self.viewport.top - self.scroll_y;
        match self.view_mode() {
            ListViewMode::Icon => {
                let x = ox + item.position.x;
                let y = oy + item.position.y;
                let bounds = Rect::new(x, y, x + self.icon_cell_width, y + self.icon_cell_height);
                let icon_x = x + (self.icon_cell_width - 32) / 2;
                let icon_rect = Rect::new(icon_x, y + 4, icon_x + 32, y + 36);
                let label_rect = Rect::new(x + 4, y + 40, x + self.icon_cell_width - 4, y + self.icon_cell_height - 4);
                Some(LvItemLayout {
                    bounds,
                    icon_rect,
                    label_rect,
                })
            }
            ListViewMode::SmallIcon => {
                let x = ox + item.position.x;
                let y = oy + item.position.y;
                let bounds = Rect::new(
                    x,
                    y,
                    x + self.small_icon_cell_width,
                    y + self.small_icon_cell_height,
                );
                let icon_rect = Rect::new(x + 2, y + 2, x + 18, y + 18);
                let label_rect = Rect::new(x + 20, y + 1, x + self.small_icon_cell_width - 2, y + self.small_icon_cell_height - 1);
                Some(LvItemLayout {
                    bounds,
                    icon_rect,
                    label_rect,
                })
            }
            ListViewMode::List => {
                let x = ox + item.position.x;
                let y = oy + item.position.y;
                let bounds = Rect::new(x, y, x + self.list_column_width, y + self.row_height);
                let icon_rect = Rect::new(x + 2, y + 1, x + 18, y + 17);
                let label_rect = Rect::new(x + 20, y, x + self.list_column_width - 2, y + self.row_height);
                Some(LvItemLayout {
                    bounds,
                    icon_rect,
                    label_rect,
                })
            }
            ListViewMode::Report => {
                let total_w: i32 = if self.columns.is_empty() {
                    self.viewport.width()
                } else {
                    self.columns.iter().map(|c| c.width).sum()
                };
                let first_col_w = self.columns.first().map(|c| c.width).unwrap_or(total_w);
                let x = ox;
                let y = oy + self.report_header_offset() + (index as i32) * self.row_height;
                let bounds = Rect::new(x, y, x + total_w, y + self.row_height);
                let check_offset = if self.checkboxes { 16 } else { 0 };
                let icon_rect = Rect::new(
                    x + check_offset + 2,
                    y + 1,
                    x + check_offset + 18,
                    y + 17,
                );
                let label_rect = Rect::new(
                    x + check_offset + 20,
                    y,
                    (x + first_col_w).max(x + check_offset + 20),
                    y + self.row_height,
                );
                Some(LvItemLayout {
                    bounds,
                    icon_rect,
                    label_rect,
                })
            }
        }
    }

    /// `LVM_HITTEST`
    pub fn hit_test(&self, pt: Point) -> LvHitTestInfo {
        let mut out_flags = 0u32;
        if pt.x < self.viewport.left {
            out_flags |= LVHT_TOLEFT;
        } else if pt.x >= self.viewport.right {
            out_flags |= LVHT_TORIGHT;
        }
        if pt.y < self.viewport.top {
            out_flags |= LVHT_ABOVE;
        } else if pt.y >= self.viewport.bottom {
            out_flags |= LVHT_BELOW;
        }
        if out_flags != 0 {
            return LvHitTestInfo {
                pt,
                flags: out_flags,
                item: None,
                sub_item: None,
            };
        }

        for idx in 0..self.items.len() {
            if let Some(layout) = self.get_item_layout(idx) {
                if !layout.bounds.contains_point(pt) {
                    continue;
                }
                if self.checkboxes && self.view_mode() == ListViewMode::Report {
                    let cb_rect = Rect::new(
                        layout.bounds.left,
                        layout.bounds.top + 1,
                        layout.bounds.left + 16,
                        layout.bounds.bottom - 1,
                    );
                    if cb_rect.contains_point(pt) {
                        return LvHitTestInfo {
                            pt,
                            flags: LVHT_ONITEMSTATEICON,
                            item: Some(idx),
                            sub_item: Some(0),
                        };
                    }
                }
                if layout.icon_rect.contains_point(pt) {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_ONITEMICON,
                        item: Some(idx),
                        sub_item: Some(0),
                    };
                }
                if layout.label_rect.contains_point(pt) {
                    return LvHitTestInfo {
                        pt,
                        flags: LVHT_ONITEMLABEL,
                        item: Some(idx),
                        sub_item: Some(0),
                    };
                }
                if self.view_mode() == ListViewMode::Report && !self.columns.is_empty() {
                    let mut col_x = layout.bounds.left;
                    for (sub_idx, col) in self.columns.iter().enumerate() {
                        let next_x = col_x + col.width;
                        if pt.x >= col_x && pt.x < next_x {
                            return LvHitTestInfo {
                                pt,
                                flags: LVHT_ONITEMLABEL,
                                item: Some(idx),
                                sub_item: Some(sub_idx),
                            };
                        }
                        col_x = next_x;
                    }
                }
            }
        }

        LvHitTestInfo {
            pt,
            flags: LVHT_NOWHERE,
            item: None,
            sub_item: None,
        }
    }
}

// ============================================================================
// TreeView constants (commctrl.h / treeview.h)
// ============================================================================

pub const TV_FIRST: u32 = 0x1100;
pub const TVM_INSERTITEMA: u32 = TV_FIRST + 0;
pub const TVM_DELETEITEM: u32 = TV_FIRST + 1;
pub const TVM_EXPAND: u32 = TV_FIRST + 2;
pub const TVM_GETITEMRECT: u32 = TV_FIRST + 4;
pub const TVM_GETCOUNT: u32 = TV_FIRST + 5;
pub const TVM_GETINDENT: u32 = TV_FIRST + 6;
pub const TVM_SETINDENT: u32 = TV_FIRST + 7;
pub const TVM_GETNEXTITEM: u32 = TV_FIRST + 10;
pub const TVM_SELECTITEM: u32 = TV_FIRST + 11;
pub const TVM_GETITEMA: u32 = TV_FIRST + 12;
pub const TVM_SETITEMA: u32 = TV_FIRST + 13;
pub const TVM_HITTEST: u32 = TV_FIRST + 17;
pub const TVM_INSERTITEMW: u32 = TV_FIRST + 50;
pub const TVM_GETITEMW: u32 = TV_FIRST + 62;
pub const TVM_SETITEMW: u32 = TV_FIRST + 63;

pub const TVM_INSERTITEM: u32 = TVM_INSERTITEMW;
pub const TVM_GETITEM: u32 = TVM_GETITEMW;
pub const TVM_SETITEM: u32 = TVM_SETITEMW;

pub const TVS_HASBUTTONS: u32 = 0x0001;
pub const TVS_HASLINES: u32 = 0x0002;
pub const TVS_LINESATROOT: u32 = 0x0004;
pub const TVS_EDITLABELS: u32 = 0x0008;
pub const TVS_SHOWSELALWAYS: u32 = 0x0020;
pub const TVS_CHECKBOXES: u32 = 0x0100;
pub const TVS_TRACKSELECT: u32 = 0x0200;
pub const TVS_SINGLEEXPAND: u32 = 0x0400;
pub const TVS_FULLROWSELECT: u32 = 0x1000;

pub const TVIF_TEXT: u32 = 0x0001;
pub const TVIF_IMAGE: u32 = 0x0002;
pub const TVIF_PARAM: u32 = 0x0004;
pub const TVIF_STATE: u32 = 0x0008;
pub const TVIF_HANDLE: u32 = 0x0010;
pub const TVIF_SELECTEDIMAGE: u32 = 0x0020;
pub const TVIF_CHILDREN: u32 = 0x0040;

pub const TVIS_SELECTED: u32 = 0x0002;
pub const TVIS_CUT: u32 = 0x0004;
pub const TVIS_DROPHILITED: u32 = 0x0008;
pub const TVIS_BOLD: u32 = 0x0010;
pub const TVIS_EXPANDED: u32 = 0x0020;
pub const TVIS_EXPANDEDONCE: u32 = 0x0040;
pub const TVIS_EXPANDPARTIAL: u32 = 0x0080;

pub const TVE_COLLAPSE: u32 = 0x0001;
pub const TVE_EXPAND: u32 = 0x0002;
pub const TVE_TOGGLE: u32 = 0x0003;
pub const TVE_ACTIONMASK: u32 = 0x0003;
pub const TVE_EXPANDPARTIAL: u32 = 0x4000;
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
pub const TVGN_LASTVISIBLE: u32 = 0x000A;

pub const TVHT_NOWHERE: u32 = 0x0001;
pub const TVHT_ONITEMICON: u32 = 0x0002;
pub const TVHT_ONITEMLABEL: u32 = 0x0004;
pub const TVHT_ONITEMINDENT: u32 = 0x0008;
pub const TVHT_ONITEMBUTTON: u32 = 0x0010;
pub const TVHT_ONITEMRIGHT: u32 = 0x0020;
pub const TVHT_ONITEMSTATEICON: u32 = 0x0040;
pub const TVHT_ONITEM: u32 = TVHT_ONITEMICON | TVHT_ONITEMLABEL | TVHT_ONITEMSTATEICON;
pub const TVHT_ABOVE: u32 = 0x0100;
pub const TVHT_BELOW: u32 = 0x0200;
pub const TVHT_TORIGHT: u32 = 0x0400;
pub const TVHT_TOLEFT: u32 = 0x0800;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct HtreeItem(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TvInsertAfter {
    First,
    Last,
    Sort,
    After(HtreeItem),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TvItem {
    pub handle: HtreeItem,
    pub parent: Option<HtreeItem>,
    pub children: Vec<HtreeItem>,
    pub text: String,
    pub image: i32,
    pub selected_image: i32,
    pub state: u32,
    pub lparam: isize,
}

impl TvItem {
    pub fn is_expanded(&self) -> bool {
        (self.state & TVIS_EXPANDED) != 0
    }

    pub fn is_selected(&self) -> bool {
        (self.state & TVIS_SELECTED) != 0
    }

    pub fn has_children(&self) -> bool {
        !self.children.is_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TvHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub item: Option<HtreeItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeLineSegment {
    pub x1: i32,
    pub y1: i32,
    pub x2: i32,
    pub y2: i32,
    pub dotted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeGlyph {
    pub rect: Rect,
    /// `true` draws `-` (expanded), `false` draws `+` (collapsed).
    pub expanded: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeRowVisual {
    pub handle: HtreeItem,
    pub depth: usize,
    pub row_index: usize,
    pub row_rect: Rect,
    pub button_glyph: Option<TreeGlyph>,
    pub state_icon_rect: Option<Rect>,
    pub icon_rect: Rect,
    pub label_rect: Rect,
    pub dotted_lines: Vec<TreeLineSegment>,
}

/// NT 5.1 TreeView control (`SysTreeView32`).
#[derive(Debug, Clone)]
pub struct TreeViewControl {
    pub style: u32,
    pub viewport: Rect,
    pub item_height: i32,
    pub indent: i32,
    pub icon_width: i32,
    pub scroll_x: i32,
    pub first_visible_row: usize,
    next_handle: u32,
    roots: Vec<HtreeItem>,
    nodes: Vec<TvItem>,
    selected: Option<HtreeItem>,
    drop_hilite: Option<HtreeItem>,
}

impl TreeViewControl {
    pub fn new(style: u32, viewport: Rect) -> Self {
        Self {
            style,
            viewport,
            item_height: 18,
            indent: 19,
            icon_width: 16,
            scroll_x: 0,
            first_visible_row: 0,
            next_handle: 1,
            roots: Vec::new(),
            nodes: Vec::new(),
            selected: None,
            drop_hilite: None,
        }
    }

    pub fn count(&self) -> usize {
        self.nodes.len()
    }

    pub fn selected_item(&self) -> Option<HtreeItem> {
        self.selected
    }

    pub fn get_item(&self, handle: HtreeItem) -> Option<&TvItem> {
        self.nodes.iter().find(|n| n.handle == handle)
    }

    fn get_item_mut(&mut self, handle: HtreeItem) -> Option<&mut TvItem> {
        self.nodes.iter_mut().find(|n| n.handle == handle)
    }

    /// `TVM_INSERTITEM`
    pub fn insert_item(
        &mut self,
        parent: Option<HtreeItem>,
        insert_after: TvInsertAfter,
        text: impl Into<String>,
        lparam: isize,
    ) -> Option<HtreeItem> {
        if let Some(p) = parent {
            self.get_item(p)?;
        }
        let handle = HtreeItem(self.next_handle);
        self.next_handle += 1;
        let text_str = text.into();

        let siblings_snapshot: Vec<HtreeItem> = match parent {
            None => self.roots.clone(),
            Some(p) => self.get_item(p)?.children.clone(),
        };

        let insert_pos = match insert_after {
            TvInsertAfter::First => 0,
            TvInsertAfter::Last => siblings_snapshot.len(),
            TvInsertAfter::Sort => siblings_snapshot
                .iter()
                .position(|&h| {
                    self.get_item(h)
                        .map(|n| n.text.as_str() > text_str.as_str())
                        .unwrap_or(false)
                })
                .unwrap_or(siblings_snapshot.len()),
            TvInsertAfter::After(after_h) => siblings_snapshot
                .iter()
                .position(|&h| h == after_h)
                .map(|p| p + 1)
                .unwrap_or(siblings_snapshot.len()),
        };

        self.nodes.push(TvItem {
            handle,
            parent,
            children: Vec::new(),
            text: text_str,
            image: 0,
            selected_image: 0,
            state: 0,
            lparam,
        });

        match parent {
            None => self.roots.insert(insert_pos, handle),
            Some(p) => {
                if let Some(parent_node) = self.get_item_mut(p) {
                    parent_node.children.insert(insert_pos, handle);
                }
            }
        }
        Some(handle)
    }

    /// `TVM_DELETEITEM` (recursively deletes the item and its descendants).
    pub fn delete_item(&mut self, handle: HtreeItem) -> bool {
        let Some(node) = self.get_item(handle).cloned() else {
            return false;
        };
        let mut to_remove = Vec::new();
        let mut stack = vec![handle];
        while let Some(cur) = stack.pop() {
            to_remove.push(cur);
            if let Some(n) = self.get_item(cur) {
                for &child in &n.children {
                    stack.push(child);
                }
            }
        }
        match node.parent {
            None => self.roots.retain(|&h| h != handle),
            Some(p) => {
                if let Some(parent_node) = self.get_item_mut(p) {
                    parent_node.children.retain(|&h| h != handle);
                }
            }
        }
        self.nodes.retain(|n| !to_remove.contains(&n.handle));
        if let Some(sel) = self.selected {
            if to_remove.contains(&sel) {
                self.selected = node.parent;
                if let Some(new_sel) = self.selected {
                    if let Some(n) = self.get_item_mut(new_sel) {
                        n.state |= TVIS_SELECTED;
                    }
                }
            }
        }
        if let Some(dh) = self.drop_hilite {
            if to_remove.contains(&dh) {
                self.drop_hilite = None;
            }
        }
        true
    }

    /// `TVM_EXPAND` (`TVE_EXPAND`, `TVE_COLLAPSE`, `TVE_TOGGLE`, `TVE_EXPANDPARTIAL`, `TVE_COLLAPSERESET`).
    pub fn expand(&mut self, handle: HtreeItem, action: u32) -> bool {
        let Some(node) = self.get_item(handle).cloned() else {
            return false;
        };
        let raw_action = action & TVE_ACTIONMASK;
        if raw_action == 0 || node.children.is_empty() {
            return false;
        }
        let resolved = if raw_action == TVE_TOGGLE {
            if node.is_expanded() {
                TVE_COLLAPSE
            } else {
                TVE_EXPAND
            }
        } else {
            raw_action
        };

        if resolved == TVE_EXPAND {
            if let Some(n) = self.get_item_mut(handle) {
                n.state |= TVIS_EXPANDED | TVIS_EXPANDEDONCE;
                if (action & TVE_EXPANDPARTIAL) != 0 {
                    n.state |= TVIS_EXPANDPARTIAL;
                } else {
                    n.state &= !TVIS_EXPANDPARTIAL;
                }
            }
            true
        } else if resolved == TVE_COLLAPSE {
            if let Some(n) = self.get_item_mut(handle) {
                n.state &= !(TVIS_EXPANDED | TVIS_EXPANDPARTIAL);
            }
            if (action & TVE_COLLAPSERESET) != 0 {
                let children = node.children;
                for child in children {
                    self.delete_item(child);
                }
                if let Some(n) = self.get_item_mut(handle) {
                    n.state &= !TVIS_EXPANDEDONCE;
                }
            }
            true
        } else {
            false
        }
    }

    /// `TVM_SELECTITEM` (`TVGN_CARET`, `TVGN_DROPHILITE`, `TVGN_FIRSTVISIBLE`).
    pub fn select_item(&mut self, flag: u32, handle: Option<HtreeItem>) -> bool {
        if let Some(h) = handle {
            if self.get_item(h).is_none() {
                return false;
            }
        }
        match flag {
            TVGN_CARET => {
                if let Some(old) = self.selected {
                    if let Some(n) = self.get_item_mut(old) {
                        n.state &= !TVIS_SELECTED;
                    }
                }
                self.selected = handle;
                if let Some(h) = handle {
                    // Expand all ancestors so the selected item becomes visible (NT 5.1 behavior).
                    let mut ancestors = Vec::new();
                    let mut cur = self.get_item(h).and_then(|n| n.parent);
                    while let Some(p) = cur {
                        ancestors.push(p);
                        cur = self.get_item(p).and_then(|n| n.parent);
                    }
                    for anc in ancestors.into_iter().rev() {
                        if let Some(a) = self.get_item_mut(anc) {
                            a.state |= TVIS_EXPANDED | TVIS_EXPANDEDONCE;
                        }
                    }
                    if let Some(n) = self.get_item_mut(h) {
                        n.state |= TVIS_SELECTED;
                    }
                }
                true
            }
            TVGN_DROPHILITE => {
                if let Some(old) = self.drop_hilite {
                    if let Some(n) = self.get_item_mut(old) {
                        n.state &= !TVIS_DROPHILITED;
                    }
                }
                self.drop_hilite = handle;
                if let Some(h) = handle {
                    if let Some(n) = self.get_item_mut(h) {
                        n.state |= TVIS_DROPHILITED;
                    }
                }
                true
            }
            TVGN_FIRSTVISIBLE => {
                if let Some(h) = handle {
                    let rows = self.visible_handles();
                    if let Some(pos) = rows.iter().position(|&r| r == h) {
                        self.first_visible_row = pos;
                        return true;
                    }
                }
                false
            }
            _ => false,
        }
    }

    pub fn visible_handles(&self) -> Vec<HtreeItem> {
        let mut out = Vec::new();
        for &root in &self.roots {
            self.collect_visible(root, &mut out);
        }
        out
    }

    fn collect_visible(&self, handle: HtreeItem, out: &mut Vec<HtreeItem>) {
        out.push(handle);
        if let Some(node) = self.get_item(handle) {
            if node.is_expanded() {
                for &child in &node.children {
                    self.collect_visible(child, out);
                }
            }
        }
    }

    /// Computes visual layout, `+/-` expand/collapse glyphs, and dotted connecting lines
    /// for all visible rows matching NT 5.1 `TV_DrawItem` (`treeview.c`).
    pub fn compute_visuals(&self) -> Vec<TreeRowVisual> {
        let mut rows = Vec::new();
        let mut ancestor_has_next = Vec::new();
        let root_count = self.roots.len();
        for (idx, &root) in self.roots.iter().enumerate() {
            let is_last = idx + 1 == root_count;
            self.build_visual_rows(root, 0, is_last, &mut ancestor_has_next, &mut rows);
        }
        rows
    }

    fn build_visual_rows(
        &self,
        handle: HtreeItem,
        depth: usize,
        is_last_sibling: bool,
        ancestor_has_next: &mut Vec<bool>,
        rows: &mut Vec<TreeRowVisual>,
    ) {
        let Some(node) = self.get_item(handle) else {
            return;
        };
        let row_index = rows.len();
        let visual_row = row_index as i32 - self.first_visible_row as i32;
        let y = self.viewport.top + visual_row * self.item_height;
        let row_rect = Rect::new(
            self.viewport.left,
            y,
            self.viewport.right,
            y + self.item_height,
        );

        let lines_at_root = (self.style & TVS_LINESATROOT) != 0;
        let has_lines = (self.style & TVS_HASLINES) != 0;
        let has_buttons = (self.style & TVS_HASBUTTONS) != 0;
        let has_checkboxes = (self.style & TVS_CHECKBOXES) != 0;

        let indent_levels = depth + if lines_at_root { 1 } else { 0 };
        let base_x = self.viewport.left - self.scroll_x + (indent_levels as i32) * self.indent;
        let mid_y = y + self.item_height / 2;

        // Dotted connecting lines for ancestors and current item connector.
        let mut dotted_lines = Vec::new();
        if has_lines {
            // Vertical continuation lines for ancestors that still have following siblings.
            for (anc_depth, &has_more) in ancestor_has_next.iter().enumerate() {
                if has_more {
                    let level_col = anc_depth + if lines_at_root { 1 } else { 0 };
                    if level_col > 0 {
                        let lx = self.viewport.left - self.scroll_x
                            + (level_col as i32 - 1) * self.indent
                            + self.indent / 2;
                        dotted_lines.push(TreeLineSegment {
                            x1: lx,
                            y1: y,
                            x2: lx,
                            y2: y + self.item_height,
                            dotted: true,
                        });
                    }
                }
            }
            // Connector for this node (when depth > 0 or TVS_LINESATROOT is set).
            if indent_levels > 0 {
                let lx = base_x - self.indent + self.indent / 2;
                let top_y = if depth == 0 && row_index == 0 { mid_y } else { y };
                let bot_y = if is_last_sibling {
                    mid_y
                } else {
                    y + self.item_height
                };
                if bot_y > top_y {
                    dotted_lines.push(TreeLineSegment {
                        x1: lx,
                        y1: top_y,
                        x2: lx,
                        y2: bot_y,
                        dotted: true,
                    });
                }
                dotted_lines.push(TreeLineSegment {
                    x1: lx,
                    y1: mid_y,
                    x2: base_x,
                    y2: mid_y,
                    dotted: true,
                });
            }
        }

        // 9x9 `+/-` expand/collapse button centered on the vertical line.
        let button_glyph = if has_buttons && node.has_children() && indent_levels > 0 {
            let cx = base_x - self.indent + self.indent / 2;
            Some(TreeGlyph {
                rect: Rect::new(cx - 4, mid_y - 4, cx + 5, mid_y + 5),
                expanded: node.is_expanded(),
            })
        } else {
            None
        };

        let mut cursor_x = base_x;
        let state_icon_rect = if has_checkboxes {
            let r = Rect::new(cursor_x + 1, y + 2, cursor_x + 15, y + 16);
            cursor_x += 16;
            Some(r)
        } else {
            None
        };

        let icon_rect = Rect::new(
            cursor_x + 1,
            y + 1,
            cursor_x + 1 + self.icon_width,
            y + 1 + (self.item_height - 2).min(16),
        );
        cursor_x += self.icon_width + 3;

        let label_w = ((node.text.len() as i32) * 7 + 6).max(20);
        let label_rect = Rect::new(cursor_x, y, cursor_x + label_w, y + self.item_height);

        rows.push(TreeRowVisual {
            handle,
            depth,
            row_index,
            row_rect,
            button_glyph,
            state_icon_rect,
            icon_rect,
            label_rect,
            dotted_lines,
        });

        if node.is_expanded() {
            ancestor_has_next.push(!is_last_sibling);
            let child_count = node.children.len();
            for (i, &child) in node.children.iter().enumerate() {
                self.build_visual_rows(
                    child,
                    depth + 1,
                    i + 1 == child_count,
                    ancestor_has_next,
                    rows,
                );
            }
            ancestor_has_next.pop();
        }
    }

    /// `TVM_HITTEST` matching NT 5.1 `TV_CheckHit` (`treeview.c`).
    pub fn hit_test(&self, pt: Point) -> TvHitTestInfo {
        let mut out_flags = 0u32;
        if pt.x < self.viewport.left {
            out_flags |= TVHT_TOLEFT;
        } else if pt.x >= self.viewport.right {
            out_flags |= TVHT_TORIGHT;
        }
        if pt.y < self.viewport.top {
            out_flags |= TVHT_ABOVE;
        } else if pt.y >= self.viewport.bottom {
            out_flags |= TVHT_BELOW;
        }
        if out_flags != 0 {
            return TvHitTestInfo {
                pt,
                flags: out_flags,
                item: None,
            };
        }

        let visuals = self.compute_visuals();
        for row in visuals {
            if !row.row_rect.contains_point(pt) {
                continue;
            }
            if let Some(glyph) = row.button_glyph {
                if glyph.rect.contains_point(pt) {
                    return TvHitTestInfo {
                        pt,
                        flags: TVHT_ONITEMBUTTON,
                        item: Some(row.handle),
                    };
                }
            }
            if let Some(state_rc) = row.state_icon_rect {
                if state_rc.contains_point(pt) {
                    return TvHitTestInfo {
                        pt,
                        flags: TVHT_ONITEMSTATEICON,
                        item: Some(row.handle),
                    };
                }
            }
            if row.icon_rect.contains_point(pt) {
                return TvHitTestInfo {
                    pt,
                    flags: TVHT_ONITEMICON,
                    item: Some(row.handle),
                };
            }
            if row.label_rect.contains_point(pt) {
                return TvHitTestInfo {
                    pt,
                    flags: TVHT_ONITEMLABEL,
                    item: Some(row.handle),
                };
            }
            let content_left = row
                .state_icon_rect
                .map(|r| r.left)
                .unwrap_or(row.icon_rect.left);
            if pt.x < content_left {
                return TvHitTestInfo {
                    pt,
                    flags: TVHT_ONITEMINDENT,
                    item: Some(row.handle),
                };
            }
            return TvHitTestInfo {
                pt,
                flags: TVHT_ONITEMRIGHT,
                item: Some(row.handle),
            };
        }

        TvHitTestInfo {
            pt,
            flags: TVHT_NOWHERE,
            item: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listview_report_columns_sorting_multiselect_and_hittest() {
        let mut lv = ListViewControl::new(LVS_REPORT, Rect::new(0, 0, 400, 200));
        lv.insert_column(0, LvColumn::new("Name", 120));
        lv.insert_column(1, LvColumn::new("Size", 80));
        assert_eq!(lv.column_count(), 2);

        let i0 = lv.insert_item(0, LvItem::new("zebra.txt", 30));
        lv.set_sub_item_text(i0, 1, "30 KB");
        let i1 = lv.insert_item(1, LvItem::new("alpha.txt", 10));
        lv.set_sub_item_text(i1, 1, "10 KB");
        let i2 = lv.insert_item(2, LvItem::new("middle.txt", 20));
        lv.set_sub_item_text(i2, 1, "20 KB");

        // Sort by lparam ascending (LVM_SORTITEMS)
        assert!(lv.sort_items(0, |a, b, _| a.cmp(&b)));
        assert_eq!(lv.get_item_text(0, 0), Some("alpha.txt"));
        assert_eq!(lv.get_item_text(1, 0), Some("middle.txt"));
        assert_eq!(lv.get_item_text(2, 0), Some("zebra.txt"));

        // Column resize and autosize
        assert!(lv.resize_column(0, 160));
        assert_eq!(lv.get_column_width(0), Some(160));
        assert!(lv.set_column_width(1, LVSCW_AUTOSIZE_USEHEADER));
        assert!(lv.get_column_width(1).unwrap() > 20);

        // Multi-select: click 0, Shift+click 2 -> selects 0, 1, 2; Ctrl+click 1 -> deselects 1
        lv.click_item(0, false, false);
        lv.click_item(2, false, true);
        assert_eq!(lv.selected_indices(), vec![0, 1, 2]);
        lv.click_item(1, true, false);
        assert_eq!(lv.selected_indices(), vec![0, 2]);

        // Hit-test row 0 icon, label, and sub-item 1
        let layout0 = lv.get_item_layout(0).unwrap();
        let hit_icon = lv.hit_test(Point::new(layout0.icon_rect.left + 2, layout0.icon_rect.top + 2));
        assert_eq!(hit_icon.flags, LVHT_ONITEMICON);
        assert_eq!(hit_icon.item, Some(0));

        let hit_label = lv.hit_test(Point::new(layout0.label_rect.left + 4, layout0.label_rect.top + 4));
        assert_eq!(hit_label.flags, LVHT_ONITEMLABEL);
        assert_eq!(hit_label.item, Some(0));
        assert_eq!(hit_label.sub_item, Some(0));

        let hit_sub1 = lv.hit_test(Point::new(170, layout0.bounds.top + 4));
        assert_eq!(hit_sub1.flags, LVHT_ONITEMLABEL);
        assert_eq!(hit_sub1.item, Some(0));
        assert_eq!(hit_sub1.sub_item, Some(1));

        // Out of bounds hit-test
        assert_eq!(lv.hit_test(Point::new(-5, 10)).flags, LVHT_TOLEFT);
        assert_eq!(lv.hit_test(Point::new(10, 190)).flags, LVHT_NOWHERE);
    }

    #[test]
    fn listview_all_four_view_modes() {
        let mut lv = ListViewControl::new(LVS_ICON, Rect::new(0, 0, 200, 100));
        lv.insert_item(0, LvItem::new("One", 1));
        lv.insert_item(1, LvItem::new("Two", 2));
        lv.insert_item(2, LvItem::new("Three", 3));

        assert_eq!(lv.view_mode(), ListViewMode::Icon);
        let l0 = lv.get_item_layout(0).unwrap();
        let l2 = lv.get_item_layout(2).unwrap();
        assert!(l2.bounds.top > l0.bounds.top); // wrapped to row 2 (2 cols fit in 200px)

        lv.set_view_mode(ListViewMode::SmallIcon);
        assert_eq!(lv.view_mode(), ListViewMode::SmallIcon);
        assert_eq!(lv.get_item_layout(0).unwrap().bounds.height(), 20);

        lv.set_view_mode(ListViewMode::List);
        assert_eq!(lv.view_mode(), ListViewMode::List);
        let list_l0 = lv.get_item_layout(0).unwrap();
        let list_l1 = lv.get_item_layout(1).unwrap();
        assert_eq!(list_l0.bounds.left, list_l1.bounds.left);
        assert_eq!(list_l1.bounds.top, list_l0.bounds.bottom);
    }

    #[test]
    fn treeview_insert_expand_select_lines_glyphs_and_hittest() {
        let mut tv = TreeViewControl::new(
            TVS_HASBUTTONS | TVS_HASLINES | TVS_LINESATROOT,
            Rect::new(0, 0, 240, 200),
        );
        let root = tv.insert_item(None, TvInsertAfter::Last, "Desktop", 1).unwrap();
        let docs = tv.insert_item(Some(root), TvInsertAfter::Last, "My Documents", 2).unwrap();
        let comp = tv.insert_item(Some(root), TvInsertAfter::Last, "My Computer", 3).unwrap();
        let c_drive = tv.insert_item(Some(comp), TvInsertAfter::Last, "Local Disk (C:)", 4).unwrap();

        // Initially collapsed: only root is visible with a `+` glyph.
        let vis0 = tv.compute_visuals();
        assert_eq!(vis0.len(), 1);
        assert_eq!(vis0[0].handle, root);
        assert_eq!(vis0[0].button_glyph.unwrap().expanded, false);
        assert!(!vis0[0].dotted_lines.is_empty());

        // Hit-test the `+` button on root
        let btn_rc = vis0[0].button_glyph.unwrap().rect;
        let hit_btn = tv.hit_test(Point::new(btn_rc.left + 4, btn_rc.top + 4));
        assert_eq!(hit_btn.flags, TVHT_ONITEMBUTTON);
        assert_eq!(hit_btn.item, Some(root));

        // Expand root via TVE_TOGGLE
        assert!(tv.expand(root, TVE_TOGGLE));
        assert_eq!(tv.visible_handles(), vec![root, docs, comp]);

        // Selecting a deeply nested node auto-expands its parent (`comp`)
        assert!(tv.select_item(TVGN_CARET, Some(c_drive)));
        assert_eq!(tv.selected_item(), Some(c_drive));
        assert_eq!(tv.visible_handles(), vec![root, docs, comp, c_drive]);

        let vis_expanded = tv.compute_visuals();
        assert_eq!(vis_expanded[0].button_glyph.unwrap().expanded, true);
        assert_eq!(vis_expanded[2].button_glyph.unwrap().expanded, true);
        assert!(vis_expanded[3].button_glyph.is_none()); // leaf has no +/- glyph
        assert!(!vis_expanded[3].dotted_lines.is_empty());

        // Hit-test label of c_drive
        let lbl = vis_expanded[3].label_rect;
        let hit_lbl = tv.hit_test(Point::new(lbl.left + 5, lbl.top + 5));
        assert_eq!(hit_lbl.flags, TVHT_ONITEMLABEL);
        assert_eq!(hit_lbl.item, Some(c_drive));

        // Collapse with TVE_COLLAPSERESET clears children of `comp`
        assert!(tv.expand(comp, TVE_COLLAPSE | TVE_COLLAPSERESET));
        assert!(tv.get_item(c_drive).is_none());
        assert_eq!(tv.selected_item(), Some(comp));
    }
}
