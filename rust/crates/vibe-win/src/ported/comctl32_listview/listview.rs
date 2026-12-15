//! 1:1 port of Microsoft NT 5.1 `SysListView32` (`shell/comctl32/v6/listview.c`, `lvicon.c`,
//! `lvlist.c`, `lvsmall.c`, `lvtile.c`).

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

use super::header::{
    HdNotify, Point, Rect, SysHeader32, TextAlign, DEFAULT_CX_CHAR, DEFAULT_CX_EDGE,
    DEFAULT_CX_LABEL_MARGIN, DEFAULT_CY_CHAR, HDF_CENTER, HDF_LEFT, HDF_RIGHT, HDS_BUTTONS,
    HDS_FULLDRAG, HDS_HIDDEN, HDS_HORZ,
};

// PORT-REF: comctl32.dll:commctrl.h:LVM_FIRST
pub const LVM_FIRST: u32 = 0x1000;
pub const LVM_GETITEMCOUNT: u32 = LVM_FIRST + 4;
pub const LVM_INSERTITEMA: u32 = LVM_FIRST + 7;
pub const LVM_DELETEITEM: u32 = LVM_FIRST + 8;
pub const LVM_DELETEALLITEMS: u32 = LVM_FIRST + 9;
pub const LVM_HITTEST: u32 = LVM_FIRST + 18;
pub const LVM_ENSUREVISIBLE: u32 = LVM_FIRST + 19;
pub const LVM_INSERTCOLUMNA: u32 = LVM_FIRST + 27;
pub const LVM_DELETECOLUMN: u32 = LVM_FIRST + 28;
pub const LVM_GETCOLUMNWIDTH: u32 = LVM_FIRST + 29;
pub const LVM_SETCOLUMNWIDTH: u32 = LVM_FIRST + 30;
pub const LVM_SETITEMSTATE: u32 = LVM_FIRST + 43;
pub const LVM_GETITEMSTATE: u32 = LVM_FIRST + 44;
pub const LVM_GETITEMTEXTA: u32 = LVM_FIRST + 45;
pub const LVM_SETITEMTEXTA: u32 = LVM_FIRST + 46;
pub const LVM_SORTITEMS: u32 = LVM_FIRST + 48;
pub const LVM_INSERTITEMW: u32 = LVM_FIRST + 77;
pub const LVM_INSERTCOLUMNW: u32 = LVM_FIRST + 97;
pub const LVM_GETITEMTEXTW: u32 = LVM_FIRST + 115;
pub const LVM_SETITEMTEXTW: u32 = LVM_FIRST + 116;
pub const LVM_SETVIEW: u32 = LVM_FIRST + 142;
pub const LVM_GETVIEW: u32 = LVM_FIRST + 143;
pub const LVM_INSERTITEM: u32 = LVM_INSERTITEMW;
pub const LVM_INSERTCOLUMN: u32 = LVM_INSERTCOLUMNW;
pub const LVM_GETITEMTEXT: u32 = LVM_GETITEMTEXTW;
pub const LVM_SETITEMTEXT: u32 = LVM_SETITEMTEXTW;

// ListView window styles (LVS_*)
pub const LVS_ICON: u32 = 0x0000;
pub const LVS_REPORT: u32 = 0x0001;
pub const LVS_SMALLICON: u32 = 0x0002;
pub const LVS_LIST: u32 = 0x0003;
pub const LVS_TYPEMASK: u32 = 0x0003;
pub const LVS_SINGLESEL: u32 = 0x0004;
pub const LVS_NOCOLUMNHEADER: u32 = 0x4000;

// ListView extended styles (LVS_EX_*)
pub const LVS_EX_FULLROWSELECT: u32 = 0x0000_0020;

// WinXP+ / Win7-11 view identifiers (LV_VIEW_*)
pub const LV_VIEW_ICON: u32 = 0x0000;
pub const LV_VIEW_DETAILS: u32 = 0x0001;
pub const LV_VIEW_SMALLICON: u32 = 0x0002;
pub const LV_VIEW_LIST: u32 = 0x0003;
pub const LV_VIEW_TILE: u32 = 0x0004;

// ListView item mask flags (LVIF_*)
pub const LVIF_TEXT: u32 = 0x0001;
pub const LVIF_IMAGE: u32 = 0x0002;
pub const LVIF_PARAM: u32 = 0x0004;
pub const LVIF_STATE: u32 = 0x0008;
pub const LVIF_INDENT: u32 = 0x0010;
pub const LVIF_COLUMNS: u32 = 0x0200;

// ListView item state flags (LVIS_*)
pub const LVIS_FOCUSED: u32 = 0x0001;
pub const LVIS_SELECTED: u32 = 0x0002;
pub const LVIS_CUT: u32 = 0x0004;
pub const LVIS_DROPHILITED: u32 = 0x0008;
pub const LVIS_ALL: u32 = 0xffff;

// ListView column mask and format flags (LVCF_*, LVCFMT_*)
pub const LVCF_FMT: u32 = 0x0001;
pub const LVCF_WIDTH: u32 = 0x0002;
pub const LVCF_TEXT: u32 = 0x0004;
pub const LVCF_SUBITEM: u32 = 0x0008;
pub const LVCF_IMAGE: u32 = 0x0010;
pub const LVCF_ORDER: u32 = 0x0020;

pub const LVCFMT_LEFT: u32 = HDF_LEFT;
pub const LVCFMT_RIGHT: u32 = HDF_RIGHT;
pub const LVCFMT_CENTER: u32 = HDF_CENTER;
pub const LVCFMT_JUSTIFYMASK: u32 = 0x0003;

// Auto-size column width sentinels (LVSCW_*)
pub const LVSCW_AUTOSIZE: i32 = -1;
pub const LVSCW_AUTOSIZE_USEHEADER: i32 = -2;

// ListView hit-test flags (LVHT_*)
pub const LVHT_NOWHERE: u32 = 0x0001;
pub const LVHT_ONITEMICON: u32 = 0x0002;
pub const LVHT_ONITEMLABEL: u32 = 0x0004;
pub const LVHT_ONITEMSTATEICON: u32 = 0x0008;
pub const LVHT_ONITEM: u32 = LVHT_ONITEMICON | LVHT_ONITEMLABEL | LVHT_ONITEMSTATEICON;
pub const LVHT_ABOVE: u32 = 0x0008;
pub const LVHT_BELOW: u32 = 0x0010;
pub const LVHT_TORIGHT: u32 = 0x0020;
pub const LVHT_TOLEFT: u32 = 0x0040;

pub const LV_ICONINDENT: i32 = 2;

/// ListView view mode covering NT 5.1 `LVS_*` and Win7/10/11 `LV_VIEW_*`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ListViewMode {
    /// `LVS_ICON` / `LV_VIEW_ICON`
    #[default]
    Icon,
    /// `LVS_SMALLICON` / `LV_VIEW_SMALLICON`
    SmallIcon,
    /// `LVS_LIST` / `LV_VIEW_LIST`
    List,
    /// `LVS_REPORT` / `LV_VIEW_DETAILS`
    Report,
    /// `LV_VIEW_TILE`
    Tile,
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

    pub fn from_view_id(view: u32) -> Option<Self> {
        match view {
            LV_VIEW_ICON => Some(Self::Icon),
            LV_VIEW_DETAILS => Some(Self::Report),
            LV_VIEW_SMALLICON => Some(Self::SmallIcon),
            LV_VIEW_LIST => Some(Self::List),
            LV_VIEW_TILE => Some(Self::Tile),
            _ => None,
        }
    }

    pub fn to_view_id(self) -> u32 {
        match self {
            Self::Icon => LV_VIEW_ICON,
            Self::Report => LV_VIEW_DETAILS,
            Self::SmallIcon => LV_VIEW_SMALLICON,
            Self::List => LV_VIEW_LIST,
            Self::Tile => LV_VIEW_TILE,
        }
    }
}

/// Win32 `LVCOLUMN` (`commctrl.h`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LvColumn {
    pub mask: u32,
    pub fmt: u32,
    pub cx: i32,
    pub text: String,
    pub i_sub_item: i32,
    pub i_image: i32,
    pub i_order: i32,
}

impl LvColumn {
    pub fn new(text: impl Into<String>, width: i32, fmt: u32) -> Self {
        Self {
            mask: LVCF_TEXT | LVCF_WIDTH | LVCF_FMT,
            fmt,
            cx: width,
            text: text.into(),
            i_sub_item: 0,
            i_image: -1,
            i_order: 0,
        }
    }
}

/// Win32 `LVITEM` (`commctrl.h`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LvItem {
    pub mask: u32,
    pub i_item: i32,
    pub i_sub_item: i32,
    pub state: u32,
    pub state_mask: u32,
    pub text: String,
    pub i_image: i32,
    pub l_param: isize,
    pub i_indent: i32,
    pub tile_columns: Vec<usize>,
}

impl LvItem {
    pub fn new(i_item: i32, text: impl Into<String>, i_image: i32, l_param: isize) -> Self {
        Self {
            mask: LVIF_TEXT | LVIF_IMAGE | LVIF_PARAM,
            i_item,
            i_sub_item: 0,
            state: 0,
            state_mask: 0,
            text: text.into(),
            i_image,
            l_param,
            i_indent: 0,
            tile_columns: Vec::new(),
        }
    }
}

/// Win32 `LVHITTESTINFO` (`commctrl.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LvHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub i_item: i32,
    pub i_sub_item: i32,
}

/// Internal item record (`LISTITEM` + `LISTSUBITEM`s in `listview.h:106-144`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListItem {
    /// `subitems[0]` is always the primary item label (`pszText` = Name).
    pub subitems: Vec<String>,
    pub i_image: i32,
    pub state: u32,
    pub l_param: isize,
    pub i_indent: i32,
    pub pt: Point,
    pub tile_columns: Vec<usize>,
}

impl ListItem {
    pub fn name(&self) -> &str {
        self.subitems.first().map(String::as_str).unwrap_or("")
    }

    pub fn subitem_text(&self, sub: usize) -> &str {
        self.subitems.get(sub).map(String::as_str).unwrap_or("")
    }

    pub fn set_subitem_text(&mut self, sub: usize, text: String) {
        if self.subitems.len() <= sub {
            self.subitems.resize(sub + 1, String::new());
        }
        self.subitems[sub] = text;
    }
}

/// Structured rendering primitive emitted by `SysListView32` and `SysHeader32`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ListViewDrawCall {
    Background {
        rect: Rect,
        color: u32,
    },
    HeaderCell {
        column: usize,
        rect: Rect,
        text: String,
        align: TextAlign,
        pressed: bool,
        hot: bool,
    },
    HeaderDivider {
        x: i32,
        top: i32,
        bottom: i32,
        tracking: bool,
    },
    SortArrow {
        column: usize,
        rect: Rect,
        ascending: bool,
    },
    RowSelection {
        item: usize,
        rect: Rect,
        focused: bool,
        active_focus: bool,
    },
    IconRect {
        item: usize,
        subitem: usize,
        image_index: i32,
        rect: Rect,
        clip_rect: Rect,
    },
    ClippedText {
        item: Option<usize>,
        subitem: usize,
        text: String,
        rect: Rect,
        clip_rect: Rect,
        align: TextAlign,
        selected: bool,
    },
    FocusRect {
        item: usize,
        rect: Rect,
    },
}

/// Ported `SysListView32` control (`LV` in `listview.h:151-350`).
#[derive(Debug, Clone)]
pub struct SysListView32 {
    pub style: u32,
    pub ex_style: u32,
    pub mode: ListViewMode,
    pub focused: bool,
    pub client_width: i32,
    pub client_height: i32,
    pub header: SysHeader32,
    pub items: Vec<ListItem>,
    pub i_focus: i32,
    pub i_last_col_sort: i32,
    // Metrics (listview.h:185-227)
    pub cx_label_char: i32,
    pub cy_label_char: i32,
    pub cx_ellipses: i32,
    pub cx_icon: i32,
    pub cy_icon: i32,
    pub cx_sm_icon: i32,
    pub cy_sm_icon: i32,
    pub cx_icon_spacing: i32,
    pub cy_icon_spacing: i32,
    pub cx_item: i32,
    pub cy_item: i32,
    pub c_item_col: i32,
    // Scroll / origin state
    pub y_top: i32,
    pub pt_origin: Point,
    pub x_origin: i32,
    pub ptl_rpt_origin: Point,
    pub x_total_column_width: i32,
    // Tile view fields (listview.h:285-288)
    pub tile_width: i32,
    pub tile_height: i32,
    pub tile_subitem_lines: usize,
    // Colors (ARGB 0xAARRGGBB)
    pub clr_bk: u32,
    pub clr_text: u32,
}

impl Default for SysListView32 {
    fn default() -> Self {
        Self::new(LVS_REPORT, LVS_EX_FULLROWSELECT, 640, 400)
    }
}

impl SysListView32 {
    // PORT-REF: comctl32.dll:listview.c:ListView_OnCreate
    pub fn new(style: u32, ex_style: u32, client_width: i32, client_height: i32) -> Self {
        let mut hdr_style = HDS_HORZ | HDS_BUTTONS | HDS_FULLDRAG;
        if (style & LVS_NOCOLUMNHEADER) != 0 {
            hdr_style |= HDS_HIDDEN;
        }
        let mut header = SysHeader32::new(hdr_style);
        let layout = header.layout(Rect::new(0, 0, client_width, client_height));
        let y_top = layout.window_pos.cy;
        let cy_item = (DEFAULT_CY_CHAR + 4).max(18);
        let c_item_col = (client_height / cy_item).max(1);

        Self {
            style,
            ex_style,
            mode: ListViewMode::from_style(style),
            focused: true,
            client_width,
            client_height,
            header,
            items: Vec::new(),
            i_focus: -1,
            i_last_col_sort: -1,
            cx_label_char: DEFAULT_CX_CHAR,
            cy_label_char: DEFAULT_CY_CHAR,
            cx_ellipses: DEFAULT_CX_CHAR * 3,
            cx_icon: 32,
            cy_icon: 32,
            cx_sm_icon: 16,
            cy_sm_icon: 16,
            cx_icon_spacing: 75,
            cy_icon_spacing: 75,
            cx_item: 160,
            cy_item,
            c_item_col,
            y_top,
            pt_origin: Point::default(),
            x_origin: 0,
            ptl_rpt_origin: Point::default(),
            x_total_column_width: 0,
            tile_width: 220,
            tile_height: 48,
            tile_subitem_lines: 2,
            clr_bk: 0xFFFF_FFFF,
            clr_text: 0xFF00_0000,
        }
    }

    pub fn set_client_size(&mut self, width: i32, height: i32) {
        self.client_width = width.max(0);
        self.client_height = height.max(0);
        let layout = self
            .header
            .layout(Rect::new(0, 0, self.client_width, self.client_height));
        self.y_top = if self.mode == ListViewMode::Report && (self.style & LVS_NOCOLUMNHEADER) == 0
        {
            layout.window_pos.cy
        } else {
            0
        };
        self.c_item_col = (self.client_height / self.cy_item.max(1)).max(1);
        self.recompute_icon_positions();
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnSetView
    pub fn set_view(&mut self, mode: ListViewMode) {
        self.mode = mode;
        let layout = self
            .header
            .layout(Rect::new(0, 0, self.client_width, self.client_height));
        self.y_top = if self.mode == ListViewMode::Report && (self.style & LVS_NOCOLUMNHEADER) == 0
        {
            layout.window_pos.cy
        } else {
            0
        };
        self.c_item_col = (self.client_height / self.cy_item.max(1)).max(1);
        self.recompute_icon_positions();
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnGetView
    pub fn get_view(&self) -> ListViewMode {
        self.mode
    }

    pub fn item_count(&self) -> usize {
        self.items.len()
    }

    pub fn column_count(&self) -> usize {
        self.header.item_count()
    }

    pub fn full_row_select(&self) -> bool {
        (self.ex_style & LVS_EX_FULLROWSELECT) != 0
    }

    pub(crate) fn measure_text_width(&self, text: &str) -> i32 {
        (text.chars().count() as i32) * self.cx_label_char
    }

    /// Clips `text` with `"..."` when it exceeds `avail_px`, matching `SHDrawText` / `ListView_NeedsEllipses`.
    // PORT-REF: comctl32.dll:lvrept.c:ListView_NeedsEllipses
    pub(crate) fn fit_text_with_ellipsis(&self, text: &str, avail_px: i32) -> String {
        if avail_px <= 0 {
            return String::new();
        }
        let char_w = self.cx_label_char.max(1);
        let max_chars = (avail_px / char_w) as usize;
        let char_count = text.chars().count();
        if char_count <= max_chars {
            return String::from(text);
        }
        if max_chars <= 3 {
            return ".".repeat(max_chars);
        }
        let mut out: String = text.chars().take(max_chars - 3).collect();
        out.push_str("...");
        out
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnInsertItem
    pub fn insert_item(&mut self, pitem: &LvItem) -> i32 {
        if pitem.i_item < 0 {
            return -1;
        }
        let idx = (pitem.i_item as usize).min(self.items.len());
        let name = if (pitem.mask & LVIF_TEXT) != 0 {
            pitem.text.clone()
        } else {
            String::new()
        };
        let state = if (pitem.mask & LVIF_STATE) != 0 {
            pitem.state & pitem.state_mask
        } else {
            0
        };
        let i_image = if (pitem.mask & LVIF_IMAGE) != 0 {
            pitem.i_image
        } else {
            -1
        };
        let l_param = if (pitem.mask & LVIF_PARAM) != 0 {
            pitem.l_param
        } else {
            0
        };
        let i_indent = if (pitem.mask & LVIF_INDENT) != 0 {
            pitem.i_indent.max(0)
        } else {
            0
        };
        let tile_columns = if (pitem.mask & LVIF_COLUMNS) != 0 {
            pitem.tile_columns.clone()
        } else {
            Vec::new()
        };

        let col_slots = self.header.item_count().max(1);
        let mut subitems = vec![String::new(); col_slots];
        subitems[0] = name;

        let item = ListItem {
            subitems,
            i_image,
            state,
            l_param,
            i_indent,
            pt: Point::default(),
            tile_columns,
        };
        self.items.insert(idx, item);

        if (state & LVIS_FOCUSED) != 0 {
            self.i_focus = idx as i32;
        } else if self.i_focus >= idx as i32 {
            self.i_focus += 1;
        }

        self.recompute_icon_positions();
        idx as i32
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnSetItemText
    pub fn set_item_text(&mut self, i_item: i32, i_sub_item: i32, text: impl Into<String>) -> bool {
        if i_item < 0 || i_sub_item < 0 {
            return false;
        }
        let Some(item) = self.items.get_mut(i_item as usize) else {
            return false;
        };
        item.set_subitem_text(i_sub_item as usize, text.into());
        true
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnGetItemText
    pub fn get_item_text(&self, i_item: i32, i_sub_item: i32) -> Option<&str> {
        if i_item < 0 || i_sub_item < 0 {
            return None;
        }
        let item = self.items.get(i_item as usize)?;
        Some(item.subitem_text(i_sub_item as usize))
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnDeleteItem
    pub fn delete_item(&mut self, i_item: i32) -> bool {
        if i_item < 0 || (i_item as usize) >= self.items.len() {
            return false;
        }
        self.items.remove(i_item as usize);
        if self.i_focus == i_item {
            self.i_focus = -1;
        } else if self.i_focus > i_item {
            self.i_focus -= 1;
        }
        self.recompute_icon_positions();
        true
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnDeleteAllItems
    pub fn delete_all_items(&mut self) -> bool {
        self.items.clear();
        self.i_focus = -1;
        self.pt_origin = Point::default();
        self.x_origin = 0;
        self.ptl_rpt_origin = Point::default();
        true
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnSetItemState
    pub fn set_item_state(&mut self, i_item: i32, data: u32, mask: u32) -> bool {
        if i_item == -1 {
            for (idx, item) in self.items.iter_mut().enumerate() {
                let next = (item.state & !mask) | (data & mask);
                item.state = next;
                if (mask & LVIS_FOCUSED) != 0 && (data & LVIS_FOCUSED) != 0 {
                    self.i_focus = idx as i32;
                }
            }
            if (mask & LVIS_FOCUSED) != 0 && (data & LVIS_FOCUSED) == 0 {
                self.i_focus = -1;
            }
            return true;
        }

        if i_item < 0 || (i_item as usize) >= self.items.len() {
            return false;
        }
        let target = i_item as usize;

        // LVS_SINGLESEL clears selection from every other item before selecting target.
        if (self.style & LVS_SINGLESEL) != 0
            && (mask & LVIS_SELECTED) != 0
            && (data & LVIS_SELECTED) != 0
        {
            for (idx, item) in self.items.iter_mut().enumerate() {
                if idx != target {
                    item.state &= !LVIS_SELECTED;
                }
            }
        }

        if (mask & LVIS_FOCUSED) != 0 && (data & LVIS_FOCUSED) != 0 {
            for (idx, item) in self.items.iter_mut().enumerate() {
                if idx != target {
                    item.state &= !LVIS_FOCUSED;
                }
            }
            self.i_focus = i_item;
        } else if (mask & LVIS_FOCUSED) != 0 && self.i_focus == i_item {
            self.i_focus = -1;
        }

        let item = &mut self.items[target];
        item.state = (item.state & !mask) | (data & mask);
        true
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnGetItemState
    pub fn get_item_state(&self, i_item: i32, mask: u32) -> u32 {
        if i_item < 0 || (i_item as usize) >= self.items.len() {
            return 0;
        }
        self.items[i_item as usize].state & mask
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnSortItems
    pub fn sort_items<F>(&mut self, mut compare: F) -> bool
    where
        F: FnMut(isize, isize) -> Ordering,
    {
        self.items.sort_by(|a, b| compare(a.l_param, b.l_param));
        self.i_focus = self
            .items
            .iter()
            .position(|it| (it.state & LVIS_FOCUSED) != 0)
            .map(|i| i as i32)
            .unwrap_or(-1);
        self.recompute_icon_positions();
        true
    }

    /// Sorts items by column `col_idx`, toggling `HDF_SORTUP` / `HDF_SORTDOWN` on `SysHeader32`.
    pub fn sort_by_column(&mut self, col_idx: usize) -> Option<bool> {
        let ascending = self.header.toggle_sort_column(col_idx)?;
        self.i_last_col_sort = col_idx as i32;
        self.items.sort_by(|a, b| {
            let ta = a.subitem_text(col_idx);
            let tb = b.subitem_text(col_idx);
            let ord = ta.to_ascii_lowercase().cmp(&tb.to_ascii_lowercase());
            if ascending {
                ord
            } else {
                ord.reverse()
            }
        });
        self.i_focus = self
            .items
            .iter()
            .position(|it| (it.state & LVIS_FOCUSED) != 0)
            .map(|i| i as i32)
            .unwrap_or(-1);
        self.recompute_icon_positions();
        Some(ascending)
    }

    /// Forwards header mouse press and returns any generated notifications.
    pub fn handle_header_lbutton_down(&mut self, double_click: bool, x: i32, y: i32) -> Vec<HdNotify> {
        self.header.on_lbutton_down(double_click, x + self.ptl_rpt_origin.x, y);
        self.header.take_notifications()
    }

    /// Forwards header mouse move (divider drag-resize) and syncs total column width.
    pub fn handle_header_mouse_move(&mut self, x: i32, y: i32) -> Vec<HdNotify> {
        self.header.on_mouse_move(x + self.ptl_rpt_origin.x, y);
        self.x_total_column_width = self.header.total_width();
        self.header.take_notifications()
    }

    /// Forwards header mouse release; updates column width or toggles sort on `HDN_ITEMCLICK`.
    pub fn handle_header_lbutton_up(&mut self, x: i32, y: i32) -> Vec<HdNotify> {
        self.header.on_lbutton_up(x + self.ptl_rpt_origin.x, y);
        self.x_total_column_width = self.header.total_width();
        let notes = self.header.take_notifications();
        for note in &notes {
            if note.code == super::header::HDN_ITEMCLICK && note.i_item >= 0 {
                self.sort_by_column(note.i_item as usize);
            }
        }
        notes
    }

    // PORT-REF: comctl32.dll:lvicon.c:ListView_IRecomputeEx
    pub(crate) fn recompute_icon_positions(&mut self) {
        let (slot_w, slot_h) = match self.mode {
            ListViewMode::SmallIcon => (self.cx_item.max(1), self.cy_item.max(1)),
            ListViewMode::Tile => (self.tile_width.max(1), self.tile_height.max(1)),
            _ => (self.cx_icon_spacing.max(1), self.cy_icon_spacing.max(1)),
        };
        let cols = (self.client_width / slot_w).max(1);
        for (idx, item) in self.items.iter_mut().enumerate() {
            let col = (idx as i32) % cols;
            let row = (idx as i32) / cols;
            item.pt = Point {
                x: col * slot_w,
                y: row * slot_h,
            };
        }
    }

    // PORT-REF: comctl32.dll:lvicon.c:ListView_IGetRects
    pub fn icon_get_rects(&self, i_item: usize) -> Option<(Rect, Rect, Rect)> {
        let item = self.items.get(i_item)?;
        let x = item.pt.x - self.pt_origin.x;
        let y = item.pt.y - self.pt_origin.y;
        let icon_x = x + (self.cx_icon_spacing - self.cx_icon) / 2;
        let icon_y = y + 2;
        let rc_icon = Rect::new(icon_x, icon_y, icon_x + self.cx_icon, icon_y + self.cy_icon);
        let rc_label = Rect::new(
            x + DEFAULT_CX_LABEL_MARGIN,
            rc_icon.bottom + 2,
            x + self.cx_icon_spacing - DEFAULT_CX_LABEL_MARGIN,
            y + self.cy_icon_spacing - 2,
        );
        let rc_bounds = rc_icon.union(&rc_label);
        Some((rc_icon, rc_label, rc_bounds))
    }

    // PORT-REF: comctl32.dll:lvsmall.c:ListView_SGetRects
    pub fn small_icon_get_rects(&self, i_item: usize) -> Option<(Rect, Rect, Rect)> {
        let item = self.items.get(i_item)?;
        let x = item.pt.x - self.pt_origin.x;
        let y = item.pt.y - self.pt_origin.y;
        let rc_icon = Rect::new(x, y, x + self.cx_sm_icon, y + self.cy_item);
        let label_w = self
            .measure_text_width(item.name())
            .min(self.cx_item - self.cx_sm_icon)
            .max(0);
        let rc_label = Rect::new(
            rc_icon.right + LV_ICONINDENT,
            rc_icon.top,
            (rc_icon.right + LV_ICONINDENT + label_w).min(x + self.cx_item),
            rc_icon.bottom,
        );
        let rc_bounds = Rect::new(x, y, x + self.cx_item, y + self.cy_item);
        Some((rc_icon, rc_label, rc_bounds))
    }

    // PORT-REF: comctl32.dll:lvlist.c:ListView_LGetRects
    pub fn list_get_rects(&self, i_item: usize) -> Option<(Rect, Rect, Rect)> {
        if i_item >= self.items.len() {
            return None;
        }
        let c_item_col = self.c_item_col.max(1);
        let col = (i_item as i32) / c_item_col;
        let row = (i_item as i32) % c_item_col;
        let x = col * self.cx_item - self.x_origin;
        let y = row * self.cy_item;

        let rc_icon = Rect::new(x, y, x + self.cx_sm_icon, y + self.cy_item);
        let rc_label = Rect::new(rc_icon.right + LV_ICONINDENT, y, x + self.cx_item, y + self.cy_item);
        let rc_bounds = Rect::new(x, y, x + self.cx_item, y + self.cy_item);
        Some((rc_icon, rc_label, rc_bounds))
    }

    // PORT-REF: comctl32.dll:lvtile.c:ListView_TGetRectsInternal
    pub fn tile_get_rects(&self, i_item: usize) -> Option<(Rect, Rect, Rect)> {
        let item = self.items.get(i_item)?;
        let x = item.pt.x - self.pt_origin.x;
        let y = item.pt.y - self.pt_origin.y;
        let rc_bounds = Rect::new(x, y, x + self.tile_width, y + self.tile_height);
        let icon_top = y + (self.tile_height - self.cy_icon) / 2;
        let rc_icon = Rect::new(
            x + DEFAULT_CX_EDGE,
            icon_top,
            x + DEFAULT_CX_EDGE + self.cx_icon,
            icon_top + self.cy_icon,
        );
        let rc_label = Rect::new(
            rc_icon.right + DEFAULT_CX_LABEL_MARGIN * 2,
            y + DEFAULT_CX_EDGE,
            rc_bounds.right - DEFAULT_CX_EDGE,
            rc_bounds.bottom - DEFAULT_CX_EDGE,
        );
        Some((rc_icon, rc_label, rc_bounds))
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnHitTest
    pub fn hit_test(&self, info: &mut LvHitTestInfo) -> i32 {
        info.i_sub_item = 0;
        info.flags = LVHT_NOWHERE;
        info.i_item = -1;

        match self.mode {
            ListViewMode::Report => self.hit_test_report(info),
            ListViewMode::Icon => self.hit_test_icon(info),
            ListViewMode::SmallIcon => self.hit_test_small_icon(info),
            ListViewMode::List => self.hit_test_list(info),
            ListViewMode::Tile => self.hit_test_tile(info),
        }
    }

    // PORT-REF: comctl32.dll:lvicon.c:ListView_IItemHitTest
    fn hit_test_icon(&self, info: &mut LvHitTestInfo) -> i32 {
        for i in 0..self.items.len() {
            if let Some((rc_icon, rc_label, _)) = self.icon_get_rects(i) {
                if rc_icon.contains(info.pt.x, info.pt.y) {
                    info.flags = LVHT_ONITEMICON;
                    info.i_item = i as i32;
                    return i as i32;
                }
                if rc_label.contains(info.pt.x, info.pt.y) {
                    info.flags = LVHT_ONITEMLABEL;
                    info.i_item = i as i32;
                    return i as i32;
                }
            }
        }
        -1
    }

    // PORT-REF: comctl32.dll:lvsmall.c:ListView_SItemHitTest
    fn hit_test_small_icon(&self, info: &mut LvHitTestInfo) -> i32 {
        for i in 0..self.items.len() {
            if let Some((rc_icon, rc_label, _)) = self.small_icon_get_rects(i) {
                if rc_icon.contains(info.pt.x, info.pt.y) {
                    info.flags = LVHT_ONITEMICON;
                    info.i_item = i as i32;
                    return i as i32;
                }
                if rc_label.contains(info.pt.x, info.pt.y) {
                    info.flags = LVHT_ONITEMLABEL;
                    info.i_item = i as i32;
                    return i as i32;
                }
            }
        }
        -1
    }

    // PORT-REF: comctl32.dll:lvlist.c:ListView_LItemHitTest
    fn hit_test_list(&self, info: &mut LvHitTestInfo) -> i32 {
        let row = info.pt.y / self.cy_item.max(1);
        if row >= 0 && row < self.c_item_col {
            let col = (info.pt.x + self.x_origin) / self.cx_item.max(1);
            let idx = row + col * self.c_item_col;
            if idx >= 0 && (idx as usize) < self.items.len() {
                let x_item = info.pt.x + self.x_origin - col * self.cx_item;
                info.i_item = idx;
                if x_item < self.cx_sm_icon {
                    info.flags = LVHT_ONITEMICON;
                } else {
                    let label_w = self.measure_text_width(self.items[idx as usize].name());
                    if x_item < self.cx_sm_icon + LV_ICONINDENT + label_w {
                        info.flags = LVHT_ONITEMLABEL;
                    }
                }
                return idx;
            }
        }
        -1
    }

    // PORT-REF: comctl32.dll:lvtile.c:ListView_TItemHitTest
    fn hit_test_tile(&self, info: &mut LvHitTestInfo) -> i32 {
        for i in 0..self.items.len() {
            if let Some((rc_icon, rc_label, _)) = self.tile_get_rects(i) {
                if rc_icon.contains(info.pt.x, info.pt.y) {
                    info.flags = LVHT_ONITEMICON;
                    info.i_item = i as i32;
                    return i as i32;
                }
                if rc_label.contains(info.pt.x, info.pt.y) {
                    info.flags = LVHT_ONITEMLABEL;
                    info.i_item = i as i32;
                    return i as i32;
                }
            }
        }
        -1
    }

    // PORT-REF: comctl32.dll:listview.c:ListView_OnEnsureVisible
    pub fn ensure_visible(&mut self, i_item: i32, partial_ok: bool) -> bool {
        if i_item < 0 || (i_item as usize) >= self.items.len() {
            return false;
        }
        match self.mode {
            ListViewMode::Report => self.ensure_visible_report(i_item as usize, partial_ok),
            ListViewMode::List => {
                let c_item_col = self.c_item_col.max(1);
                let col = i_item / c_item_col;
                let left = col * self.cx_item;
                let right = left + self.cx_item;
                if left < self.x_origin {
                    self.x_origin = left;
                } else if right > self.x_origin + self.client_width {
                    self.x_origin = (right - self.client_width).max(0);
                }
                true
            }
            ListViewMode::Icon | ListViewMode::SmallIcon | ListViewMode::Tile => {
                let pt = self.items[i_item as usize].pt;
                let (w, h) = match self.mode {
                    ListViewMode::SmallIcon => (self.cx_item, self.cy_item),
                    ListViewMode::Tile => (self.tile_width, self.tile_height),
                    _ => (self.cx_icon_spacing, self.cy_icon_spacing),
                };
                if pt.y < self.pt_origin.y {
                    self.pt_origin.y = pt.y;
                } else if pt.y + h > self.pt_origin.y + self.client_height {
                    self.pt_origin.y = (pt.y + h - self.client_height).max(0);
                }
                if pt.x < self.pt_origin.x {
                    self.pt_origin.x = pt.x;
                } else if pt.x + w > self.pt_origin.x + self.client_width {
                    self.pt_origin.x = (pt.x + w - self.client_width).max(0);
                }
                true
            }
        }
    }

    /// Emits structured draw calls for the active `ListViewMode`.
    ///
    /// In `Icon`, `SmallIcon`, and `List` views, only `subitems[0]` (Name) is emitted.
    /// In `Report` view, `SysHeader32` and all columns are emitted strictly clipped to column rects.
    // PORT-REF: comctl32.dll:listview.c:ListView_Redraw
    pub fn emit_draw_calls(&self) -> Vec<ListViewDrawCall> {
        let mut calls = Vec::new();
        let viewport = Rect::new(0, 0, self.client_width, self.client_height);
        calls.push(ListViewDrawCall::Background {
            rect: viewport,
            color: self.clr_bk,
        });

        match self.mode {
            ListViewMode::Report => self.emit_report_draw_calls(&mut calls),
            ListViewMode::Icon => self.emit_icon_draw_calls(&mut calls, viewport),
            ListViewMode::SmallIcon => self.emit_small_icon_draw_calls(&mut calls, viewport),
            ListViewMode::List => self.emit_list_draw_calls(&mut calls, viewport),
            ListViewMode::Tile => self.emit_tile_draw_calls(&mut calls, viewport),
        }

        calls
    }

    // PORT-REF: comctl32.dll:lvicon.c:ListView_IDrawItem
    fn emit_icon_draw_calls(&self, calls: &mut Vec<ListViewDrawCall>, viewport: Rect) {
        for (i, item) in self.items.iter().enumerate() {
            let Some((rc_icon, rc_label, rc_bounds)) = self.icon_get_rects(i) else {
                continue;
            };
            if rc_bounds.intersect(&viewport).is_none() {
                continue;
            }
            let selected = (item.state & LVIS_SELECTED) != 0;
            let focused = (item.state & LVIS_FOCUSED) != 0;
            if selected {
                calls.push(ListViewDrawCall::RowSelection {
                    item: i,
                    rect: rc_label,
                    focused,
                    active_focus: self.focused,
                });
            }
            calls.push(ListViewDrawCall::IconRect {
                item: i,
                subitem: 0,
                image_index: item.i_image,
                rect: rc_icon,
                clip_rect: rc_bounds,
            });
            // In LVS_ICON view, only subitems[0] (Name) is ever rendered.
            let label = self.fit_text_with_ellipsis(item.name(), rc_label.width());
            calls.push(ListViewDrawCall::ClippedText {
                item: Some(i),
                subitem: 0,
                text: label,
                rect: rc_label,
                clip_rect: rc_label,
                align: TextAlign::Center,
                selected,
            });
            if focused && self.focused {
                calls.push(ListViewDrawCall::FocusRect {
                    item: i,
                    rect: rc_label,
                });
            }
        }
    }

    // PORT-REF: comctl32.dll:lvsmall.c:ListView_SGetRects
    fn emit_small_icon_draw_calls(&self, calls: &mut Vec<ListViewDrawCall>, viewport: Rect) {
        for (i, item) in self.items.iter().enumerate() {
            let Some((rc_icon, rc_label, rc_bounds)) = self.small_icon_get_rects(i) else {
                continue;
            };
            if rc_bounds.intersect(&viewport).is_none() {
                continue;
            }
            let selected = (item.state & LVIS_SELECTED) != 0;
            let focused = (item.state & LVIS_FOCUSED) != 0;
            if selected {
                calls.push(ListViewDrawCall::RowSelection {
                    item: i,
                    rect: rc_label,
                    focused,
                    active_focus: self.focused,
                });
            }
            calls.push(ListViewDrawCall::IconRect {
                item: i,
                subitem: 0,
                image_index: item.i_image,
                rect: rc_icon,
                clip_rect: rc_bounds,
            });
            // In LVS_SMALLICON view, only subitems[0] (Name) is ever rendered.
            let label = self.fit_text_with_ellipsis(item.name(), rc_label.width());
            calls.push(ListViewDrawCall::ClippedText {
                item: Some(i),
                subitem: 0,
                text: label,
                rect: rc_label,
                clip_rect: rc_label,
                align: TextAlign::Left,
                selected,
            });
            if focused && self.focused {
                calls.push(ListViewDrawCall::FocusRect {
                    item: i,
                    rect: rc_label,
                });
            }
        }
    }

    // PORT-REF: comctl32.dll:lvlist.c:ListView_LDrawItem
    fn emit_list_draw_calls(&self, calls: &mut Vec<ListViewDrawCall>, viewport: Rect) {
        for (i, item) in self.items.iter().enumerate() {
            let Some((rc_icon, rc_label, rc_bounds)) = self.list_get_rects(i) else {
                continue;
            };
            if rc_bounds.intersect(&viewport).is_none() {
                continue;
            }
            let selected = (item.state & LVIS_SELECTED) != 0;
            let focused = (item.state & LVIS_FOCUSED) != 0;
            let text_w = self.measure_text_width(item.name());
            let mut rc_text = rc_label;
            if text_w < rc_text.width() {
                rc_text.right = rc_text.left + text_w;
            }
            if selected {
                calls.push(ListViewDrawCall::RowSelection {
                    item: i,
                    rect: rc_text,
                    focused,
                    active_focus: self.focused,
                });
            }
            calls.push(ListViewDrawCall::IconRect {
                item: i,
                subitem: 0,
                image_index: item.i_image,
                rect: rc_icon,
                clip_rect: rc_bounds,
            });
            // In LVS_LIST view, only subitems[0] (Name) is ever rendered.
            let label = self.fit_text_with_ellipsis(item.name(), rc_text.width());
            calls.push(ListViewDrawCall::ClippedText {
                item: Some(i),
                subitem: 0,
                text: label,
                rect: rc_text,
                clip_rect: rc_label,
                align: TextAlign::Left,
                selected,
            });
            if focused && self.focused {
                calls.push(ListViewDrawCall::FocusRect {
                    item: i,
                    rect: rc_text,
                });
            }
        }
    }

    // PORT-REF: comctl32.dll:lvtile.c:ListView_TDrawItem
    fn emit_tile_draw_calls(&self, calls: &mut Vec<ListViewDrawCall>, viewport: Rect) {
        for (i, item) in self.items.iter().enumerate() {
            let Some((rc_icon, rc_label, rc_bounds)) = self.tile_get_rects(i) else {
                continue;
            };
            if rc_bounds.intersect(&viewport).is_none() {
                continue;
            }
            let selected = (item.state & LVIS_SELECTED) != 0;
            let focused = (item.state & LVIS_FOCUSED) != 0;
            if selected {
                calls.push(ListViewDrawCall::RowSelection {
                    item: i,
                    rect: rc_bounds,
                    focused,
                    active_focus: self.focused,
                });
            }
            calls.push(ListViewDrawCall::IconRect {
                item: i,
                subitem: 0,
                image_index: item.i_image,
                rect: rc_icon,
                clip_rect: rc_bounds,
            });

            let line_h = self.cy_label_char.max(12);
            let primary_rc = Rect::new(
                rc_label.left,
                rc_label.top,
                rc_label.right,
                (rc_label.top + line_h).min(rc_label.bottom),
            );
            let title = self.fit_text_with_ellipsis(item.name(), primary_rc.width());
            calls.push(ListViewDrawCall::ClippedText {
                item: Some(i),
                subitem: 0,
                text: title,
                rect: primary_rc,
                clip_rect: rc_label,
                align: TextAlign::Left,
                selected,
            });

            let extra_cols: Vec<usize> = if !item.tile_columns.is_empty() {
                item.tile_columns
                    .iter()
                    .copied()
                    .take(self.tile_subitem_lines)
                    .collect()
            } else {
                (1..=self.tile_subitem_lines)
                    .filter(|&c| c < item.subitems.len())
                    .collect()
            };

            for (line_idx, sub_col) in extra_cols.into_iter().enumerate() {
                let top = primary_rc.bottom + (line_idx as i32) * line_h;
                if top >= rc_label.bottom {
                    break;
                }
                let sub_rc = Rect::new(
                    rc_label.left,
                    top,
                    rc_label.right,
                    (top + line_h).min(rc_label.bottom),
                );
                let sub_text =
                    self.fit_text_with_ellipsis(item.subitem_text(sub_col), sub_rc.width());
                if !sub_text.is_empty() {
                    calls.push(ListViewDrawCall::ClippedText {
                        item: Some(i),
                        subitem: sub_col,
                        text: sub_text,
                        rect: sub_rc,
                        clip_rect: rc_label,
                        align: TextAlign::Left,
                        selected,
                    });
                }
            }

            if focused && self.focused {
                calls.push(ListViewDrawCall::FocusRect {
                    item: i,
                    rect: rc_bounds,
                });
            }
        }
    }
}

/// Software RGBA32 framebuffer for deterministic layout and column-clip verification.
#[derive(Debug, Clone)]
pub struct RgbaSurface {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u32>,
}

impl RgbaSurface {
    pub fn new(width: usize, height: usize, clear: u32) -> Self {
        Self {
            width,
            height,
            pixels: vec![clear; width.saturating_mul(height)],
        }
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: u32) {
        if x < 0 || y < 0 {
            return;
        }
        let (ux, uy) = (x as usize, y as usize);
        if ux < self.width && uy < self.height {
            self.pixels[uy * self.width + ux] = color;
        }
    }

    pub fn get_pixel(&self, x: i32, y: i32) -> u32 {
        if x < 0 || y < 0 {
            return 0;
        }
        let (ux, uy) = (x as usize, y as usize);
        if ux < self.width && uy < self.height {
            self.pixels[uy * self.width + ux]
        } else {
            0
        }
    }

    fn fill_rect(&mut self, rect: Rect, color: u32) {
        let x0 = rect.left.max(0);
        let y0 = rect.top.max(0);
        let x1 = rect.right.min(self.width as i32);
        let y1 = rect.bottom.min(self.height as i32);
        for y in y0..y1 {
            for x in x0..x1 {
                self.set_pixel(x, y, color);
            }
        }
    }

    fn draw_clipped_glyph_run(
        &mut self,
        text: &str,
        rect: Rect,
        clip: Rect,
        align: TextAlign,
        char_w: i32,
        color: u32,
    ) {
        if text.is_empty() {
            return;
        }
        let Some(effective) = rect.intersect(&clip) else {
            return;
        };
        let x0 = effective.left.max(0).min(self.width as i32);
        let y0 = effective.top.max(0).min(self.height as i32);
        let x1 = effective.right.max(0).min(self.width as i32);
        let y1 = effective.bottom.max(0).min(self.height as i32);
        if x0 >= x1 || y0 >= y1 {
            return;
        }

        let size_px = (char_w.max(6) as f32 * 1.5).clamp(11.0, 14.0);
        let style = crate::ported::text_render::TextStyle::regular(size_px);
        let run_w = crate::ported::text_render::measure_text_px(text, style);
        let text_h = if crate::ported::text_render::has_host_text_renderer() {
            size_px.round() as i32
        } else {
            7
        };
        let start_x = match align {
            TextAlign::Left => rect.left,
            TextAlign::Right => rect.right - run_w,
            TextAlign::Center => rect.left + (rect.width() - run_w) / 2,
        };
        let glyph_top = rect.top + ((rect.height() - text_h).max(0) / 2);

        let cw = (x1 - x0) as usize;
        let ch = (y1 - y0) as usize;
        let mut scratch = vec![0u8; cw * ch * 4];
        for row in 0..ch {
            let sy = (y0 as usize) + row;
            for col in 0..cw {
                let sx = (x0 as usize) + col;
                let px = self.pixels[sy * self.width + sx];
                let idx = (row * cw + col) * 4;
                scratch[idx] = ((px >> 16) & 0xFF) as u8;
                scratch[idx + 1] = ((px >> 8) & 0xFF) as u8;
                scratch[idx + 2] = (px & 0xFF) as u8;
                scratch[idx + 3] = ((px >> 24) & 0xFF) as u8;
            }
        }

        let rgba = [
            ((color >> 16) & 0xFF) as u8,
            ((color >> 8) & 0xFF) as u8,
            (color & 0xFF) as u8,
            ((color >> 24) & 0xFF) as u8,
        ];
        crate::ported::text_render::draw_text_rgba32(
            &mut scratch,
            cw,
            start_x - x0,
            glyph_top - y0,
            text,
            rgba,
            style,
            cw as i32,
        );

        for row in 0..ch {
            let sy = (y0 as usize) + row;
            for col in 0..cw {
                let sx = (x0 as usize) + col;
                let idx = (row * cw + col) * 4;
                self.pixels[sy * self.width + sx] = ((scratch[idx + 3] as u32) << 24)
                    | ((scratch[idx] as u32) << 16)
                    | ((scratch[idx + 1] as u32) << 8)
                    | (scratch[idx + 2] as u32);
            }
        }
    }
}

/// Rasterizes `ListViewDrawCall` primitives into an `RgbaSurface` with strict `clip_rect` enforcement.
pub fn render_draw_calls_rgba32(
    width: usize,
    height: usize,
    calls: &[ListViewDrawCall],
    char_w: i32,
) -> RgbaSurface {
    let mut surf = RgbaSurface::new(width, height, 0xFFFF_FFFF);
    for call in calls {
        match call {
            ListViewDrawCall::Background { rect, color } => surf.fill_rect(*rect, *color),
            ListViewDrawCall::HeaderCell {
                rect,
                pressed,
                hot,
                ..
            } => {
                let bg = if *pressed {
                    0xFFD0_D0C8
                } else if *hot {
                    0xFFF4_F4EC
                } else {
                    0xFFEC_E9D8
                };
                surf.fill_rect(*rect, bg);
            }
            ListViewDrawCall::HeaderDivider {
                x,
                top,
                bottom,
                tracking,
            } => {
                let color = if *tracking { 0xFF00_0000 } else { 0xFFAC_A899 };
                surf.fill_rect(Rect::new(*x, *top, *x + 1, *bottom), color);
            }
            ListViewDrawCall::SortArrow {
                rect, ascending, ..
            } => {
                let cx = rect.left + rect.width() / 2;
                let cy = rect.top + rect.height() / 2;
                for row in 0..4 {
                    let half = if *ascending { row } else { 3 - row };
                    let y = cy - 2 + row;
                    for dx in -half..=half {
                        if rect.contains(cx + dx, y) {
                            surf.set_pixel(cx + dx, y, 0xFF55_5555);
                        }
                    }
                }
            }
            ListViewDrawCall::RowSelection {
                rect, active_focus, ..
            } => {
                let color = if *active_focus {
                    0xFF31_6AC5
                } else {
                    0xFFEC_E9D8
                };
                surf.fill_rect(*rect, color);
            }
            ListViewDrawCall::IconRect {
                rect, clip_rect, ..
            } => {
                if let Some(clipped) = rect.intersect(clip_rect) {
                    surf.fill_rect(clipped, 0xFFE8_C040);
                }
            }
            ListViewDrawCall::ClippedText {
                text,
                rect,
                clip_rect,
                align,
                selected,
                ..
            } => {
                let color = if *selected { 0xFFFF_FFFF } else { 0xFF11_1111 };
                surf.draw_clipped_glyph_run(text, *rect, *clip_rect, *align, char_w, color);
            }
            ListViewDrawCall::FocusRect { rect, .. } => {
                let color = 0xFF80_8080;
                for x in (rect.left..rect.right).step_by(2) {
                    surf.set_pixel(x, rect.top, color);
                    surf.set_pixel(x, rect.bottom - 1, color);
                }
            }
        }
    }
    surf
}
