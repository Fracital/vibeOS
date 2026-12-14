#![forbid(unsafe_code)]

//! 1:1 port of NT 5.1 `SysTreeView32` (`comctl32.dll`: `treeview.h`, `treeview.c`,
//! `tvmem.c`, `tvpaint.c`).

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;

use super::{
    ComctlDrawCall, Point, Rect, VisualStyleEra, VK_ADD, VK_BACK, VK_DOWN, VK_END, VK_HOME,
    VK_LEFT, VK_NEXT, VK_PRIOR, VK_RIGHT, VK_SUBTRACT, VK_UP,
};

// PORT-REF: comctl32.dll:treeview.h:MAGIC_MININDENT
pub const MAGIC_MININDENT: i32 = 5;
pub const MAGIC_INDENT: i32 = 3;
pub const MAGIC_HORZLINE: i32 = 5;
pub const DEFAULT_CX_INDENT: i32 = 19;
pub const DEFAULT_CY_ITEM: i32 = 18;
pub const TV_SIG: u16 = 0xABCD;

// Window class name
pub const WC_TREEVIEW: &str = "SysTreeView32";

// TreeView styles (commctrl.h)
pub const TVS_HASBUTTONS: u32 = 0x0001;
pub const TVS_HASLINES: u32 = 0x0002;
pub const TVS_LINESATROOT: u32 = 0x0004;
pub const TVS_SHOWSELALWAYS: u32 = 0x0020;
pub const TVS_CHECKBOXES: u32 = 0x0100;
pub const TVS_SINGLEEXPAND: u32 = 0x0400;
pub const TVS_FULLROWSELECT: u32 = 0x1000;

// TreeView messages (commctrl.h)
pub const TV_FIRST: u32 = 0x1100;
pub const TVM_INSERTITEM: u32 = TV_FIRST + 50;
pub const TVM_DELETEITEM: u32 = TV_FIRST + 1;
pub const TVM_EXPAND: u32 = TV_FIRST + 2;
pub const TVM_GETITEMRECT: u32 = TV_FIRST + 4;
pub const TVM_GETCOUNT: u32 = TV_FIRST + 5;
pub const TVM_GETINDENT: u32 = TV_FIRST + 6;
pub const TVM_SETINDENT: u32 = TV_FIRST + 7;
pub const TVM_GETNEXTITEM: u32 = TV_FIRST + 10;
pub const TVM_SELECTITEM: u32 = TV_FIRST + 11;
pub const TVM_GETITEM: u32 = TV_FIRST + 62;
pub const TVM_SETITEM: u32 = TV_FIRST + 63;
pub const TVM_HITTEST: u32 = TV_FIRST + 17;
pub const TVM_ENSUREVISIBLE: u32 = TV_FIRST + 20;

// TVM_EXPAND action codes
pub const TVE_COLLAPSE: u32 = 0x0001;
pub const TVE_EXPAND: u32 = 0x0002;
pub const TVE_TOGGLE: u32 = 0x0003;
pub const TVE_ACTIONMASK: u32 = 0x000F;
pub const TVE_EXPANDPARTIAL: u32 = 0x4000;
pub const TVE_COLLAPSERESET: u32 = 0x8000;

// TVITEM state flags
pub const TVIS_SELECTED: u16 = 0x0002;
pub const TVIS_CUT: u16 = 0x0004;
pub const TVIS_DROPHILITED: u16 = 0x0008;
pub const TVIS_BOLD: u16 = 0x0010;
pub const TVIS_EXPANDED: u16 = 0x0020;
pub const TVIS_EXPANDEDONCE: u16 = 0x0040;
pub const TVIS_EXPANDPARTIAL: u16 = 0x0080;

// TVITEM mask flags
pub const TVIF_TEXT: u32 = 0x0001;
pub const TVIF_IMAGE: u32 = 0x0002;
pub const TVIF_PARAM: u32 = 0x0004;
pub const TVIF_STATE: u32 = 0x0008;
pub const TVIF_HANDLE: u32 = 0x0010;
pub const TVIF_SELECTEDIMAGE: u32 = 0x0020;
pub const TVIF_CHILDREN: u32 = 0x0040;
pub const TVIF_INTEGRAL: u32 = 0x0080;

// TVM_GETNEXTITEM / TVM_SELECTITEM codes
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

// TVM_HITTEST flags
pub const TVHT_NOWHERE: u32 = 0x0001;
pub const TVHT_ONITEMICON: u32 = 0x0002;
pub const TVHT_ONITEMLABEL: u32 = 0x0004;
pub const TVHT_ONITEM: u32 = TVHT_ONITEMICON | TVHT_ONITEMLABEL | TVHT_ONITEMSTATEICON;
pub const TVHT_ONITEMINDENT: u32 = 0x0008;
pub const TVHT_ONITEMBUTTON: u32 = 0x0010;
pub const TVHT_ONITEMRIGHT: u32 = 0x0020;
pub const TVHT_ONITEMSTATEICON: u32 = 0x0040;
pub const TVHT_ABOVE: u32 = 0x0100;
pub const TVHT_BELOW: u32 = 0x0200;
pub const TVHT_TORIGHT: u32 = 0x0400;
pub const TVHT_TOLEFT: u32 = 0x0800;

// Special HTREEITEM insertion sentinels
pub const TVI_ROOT: HTreeItem = HTreeItem(0xFFFF_0000);
pub const TVI_FIRST: HTreeItem = HTreeItem(0xFFFF_0001);
pub const TVI_LAST: HTreeItem = HTreeItem(0xFFFF_0002);
pub const TVI_SORT: HTreeItem = HTreeItem(0xFFFF_0003);

// KIDS_* values from treeview.h
pub const KIDS_COMPUTE: u8 = 0;
pub const KIDS_FORCE_YES: u8 = 1;
pub const KIDS_FORCE_NO: u8 = 2;

// UxTheme TreeView parts/states
pub const TVP_GLYPH: i32 = 2;
pub const GLPS_CLOSED: i32 = 1;
pub const GLPS_OPENED: i32 = 2;

const SHOWN_INDEX_HIDDEN: u16 = u16::MAX;
const AVG_CHAR_WIDTH: i32 = 7;

/// Opaque handle to a tree item (`HTREEITEM`). Index `0` is the hidden root node.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct HTreeItem(pub u32);

impl HTreeItem {
    pub const NULL: Self = Self(0);
}

/// Win32 `TVITEM` / `TVITEMEX` structure.
// PORT-REF: comctl32.dll:treeview.h:TVITEMEX
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TvItem {
    pub mask: u32,
    pub h_item: HTreeItem,
    pub state: u16,
    pub state_mask: u16,
    pub text: String,
    pub image: i32,
    pub selected_image: i32,
    pub c_children: i32,
    pub l_param: isize,
    pub i_integral: u16,
}

impl TvItem {
    pub fn with_text(text: impl Into<String>) -> Self {
        Self {
            mask: TVIF_TEXT,
            text: text.into(),
            i_integral: 1,
            ..Self::default()
        }
    }
}

/// Win32 `TVINSERTSTRUCT` structure.
// PORT-REF: comctl32.dll:tvmem.c:TV_InsertItem
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TvInsertStruct {
    pub h_parent: HTreeItem,
    pub h_insert_after: HTreeItem,
    pub item: TvItem,
}

impl TvInsertStruct {
    pub fn new(h_parent: HTreeItem, h_insert_after: HTreeItem, item: TvItem) -> Self {
        Self {
            h_parent,
            h_insert_after,
            item,
        }
    }
}

/// Win32 `TVHITTESTINFO` structure.
// PORT-REF: comctl32.dll:treeview.c:TV_OnHitTest
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TvHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub h_item: Option<HTreeItem>,
}

/// Internal tree node corresponding 1:1 to `struct _TREEITEM` in `treeview.h`.
// PORT-REF: comctl32.dll:treeview.h:_TREEITEM
#[derive(Debug, Clone)]
pub struct TreeItemNode {
    pub h_parent: Option<HTreeItem>,
    pub h_next: Option<HTreeItem>,
    pub h_kids: Option<HTreeItem>,
    pub text: String,
    pub l_param: isize,
    pub state: u16,
    pub i_image: u16,
    pub i_selected_image: u16,
    pub i_width: u16,
    pub i_shown_index: u16,
    pub i_level: u8,
    pub f_kids: u8,
    pub i_integral: u16,
    pub w_signature: u16,
}

impl TreeItemNode {
    fn hidden_root() -> Self {
        Self {
            h_parent: None,
            h_next: None,
            h_kids: None,
            text: String::new(),
            l_param: 0,
            state: TVIS_EXPANDED,
            i_image: 0,
            i_selected_image: 0,
            i_width: 0,
            i_shown_index: SHOWN_INDEX_HIDDEN,
            i_level: u8::MAX,
            f_kids: KIDS_COMPUTE,
            i_integral: 1,
            w_signature: TV_SIG,
        }
    }

    pub const fn is_visible(&self) -> bool {
        self.i_shown_index != SHOWN_INDEX_HIDDEN
    }

    pub const fn is_expanded(&self) -> bool {
        (self.state & TVIS_EXPANDED) != 0
    }

    pub const fn is_selected(&self) -> bool {
        (self.state & TVIS_SELECTED) != 0
    }

    pub const fn state_image_index(&self) -> u16 {
        (self.state >> 12) & 0xF
    }
}

/// 1:1 port of `struct _TREE` (`SysTreeView32`) from NT 5.1 `comctl32.dll`.
// PORT-REF: comctl32.dll:treeview.h:_TREE
#[derive(Debug, Clone)]
pub struct SysTreeView32 {
    pub style: u32,
    pub era: VisualStyleEra,
    pub f_focus: bool,
    pub f_vert: bool,
    pub f_horz: bool,
    pub has_image_list: bool,
    pub has_state_image_list: bool,

    pub nodes: Vec<TreeItemNode>,
    pub h_root: HTreeItem,
    pub h_caret: Option<HTreeItem>,
    pub h_drop_target: Option<HTreeItem>,
    pub h_hot: Option<HTreeItem>,
    pub h_top: Option<HTreeItem>,

    pub cx_image: i32,
    pub cy_image: i32,
    pub cx_state: i32,
    pub cy_state: i32,
    pub cy_text: i32,
    pub cy_item: i32,
    pub cx_border: i32,
    pub cy_border: i32,
    pub cx_indent: i32,
    pub cx_wnd: i32,
    pub cy_wnd: i32,

    pub x_pos: i32,
    pub c_full_visible: u16,
    pub c_showing: u32,
    pub c_items: u32,

    pub clr_bk: u32,
    pub clr_text: u32,
    pub clr_line: u32,
}

impl SysTreeView32 {
    /// Creates a new `SysTreeView32` control with default NT 5.1 metrics (`cxIndent = 19`).
    // PORT-REF: comctl32.dll:tvmem.c:TV_OnCreate
    pub fn new(style: u32, cx_wnd: i32, cy_wnd: i32, era: VisualStyleEra) -> Self {
        let cy_item = DEFAULT_CY_ITEM;
        let c_full_visible = (cy_wnd / cy_item).max(1) as u16;
        Self {
            style,
            era,
            f_focus: true,
            f_vert: false,
            f_horz: false,
            has_image_list: false,
            has_state_image_list: false,
            nodes: alloc::vec![TreeItemNode::hidden_root()],
            h_root: HTreeItem(0),
            h_caret: None,
            h_drop_target: None,
            h_hot: None,
            h_top: None,
            cx_image: 0,
            cy_image: 0,
            cx_state: 0,
            cy_state: 0,
            cy_text: 14,
            cy_item,
            cx_border: 0,
            cy_border: 0,
            cx_indent: DEFAULT_CX_INDENT,
            cx_wnd,
            cy_wnd,
            x_pos: 0,
            c_full_visible,
            c_showing: 0,
            c_items: 0,
            clr_bk: 0x00FF_FFFF,
            clr_text: 0x0000_0000,
            clr_line: 0x0080_8080,
        }
    }

    pub fn set_image_list(&mut self, cx_image: i32, cy_image: i32) {
        self.has_image_list = cx_image > 0 && cy_image > 0;
        self.cx_image = if self.has_image_list {
            cx_image + MAGIC_INDENT
        } else {
            0
        };
        self.cy_image = cy_image;
        if self.cx_indent < self.cx_image {
            self.cx_indent = self.cx_image;
        }
    }

    fn is_valid_handle(&self, h_item: HTreeItem) -> bool {
        let idx = h_item.0 as usize;
        idx < self.nodes.len() && self.nodes[idx].w_signature == TV_SIG
    }

    pub fn node(&self, h_item: HTreeItem) -> Option<&TreeItemNode> {
        if self.is_valid_handle(h_item) {
            Some(&self.nodes[h_item.0 as usize])
        } else {
            None
        }
    }

    pub fn node_mut(&mut self, h_item: HTreeItem) -> Option<&mut TreeItemNode> {
        if self.is_valid_handle(h_item) {
            Some(&mut self.nodes[h_item.0 as usize])
        } else {
            None
        }
    }

    fn visible_parent(&self, h_item: HTreeItem) -> Option<HTreeItem> {
        let n = self.node(h_item)?;
        if n.i_level == 0 {
            None
        } else {
            n.h_parent
        }
    }

    fn has_children(&self, h_item: HTreeItem) -> bool {
        let Some(n) = self.node(h_item) else {
            return false;
        };
        match n.f_kids {
            KIDS_FORCE_YES => true,
            KIDS_FORCE_NO => false,
            _ => n.h_kids.is_some(),
        }
    }

    /// Recomputes `i_shown_index` and `c_showing` for every node in visible tree order.
    // PORT-REF: comctl32.dll:treeview.c:TV_UpdateShownIndexes
    fn update_shown_indexes(&mut self) {
        for n in &mut self.nodes {
            n.i_shown_index = SHOWN_INDEX_HIDDEN;
        }
        let mut shown: u32 = 0;
        let mut cur = self.nodes[0].h_kids;
        if self.h_top.is_none() {
            self.h_top = cur;
        }
        while let Some(h) = cur {
            let idx = h.0 as usize;
            self.nodes[idx].i_shown_index = shown as u16;
            shown += u32::from(self.nodes[idx].i_integral.max(1));
            cur = self.tv_get_next_vis_item(h);
        }
        self.c_showing = shown;
        if let Some(top) = self.h_top {
            if !self.nodes[top.0 as usize].is_visible() {
                self.h_top = self.nodes[0].h_kids;
            }
        }
    }

    /// Inserts a new item into the tree (`TVM_INSERTITEM`).
    // PORT-REF: comctl32.dll:tvmem.c:TV_InsertItem
    pub fn tv_insert_item(&mut self, lpis: &TvInsertStruct) -> Option<HTreeItem> {
        let parent_handle = if lpis.h_parent == HTreeItem::NULL || lpis.h_parent == TVI_ROOT {
            self.h_root
        } else {
            if !self.is_valid_handle(lpis.h_parent) || self.nodes[0].h_kids.is_none() {
                return None;
            }
            lpis.h_parent
        };

        let mask = lpis.item.mask;
        let text = if (mask & TVIF_TEXT) != 0 {
            lpis.item.text.clone()
        } else {
            String::new()
        };
        let i_width = ((text.chars().count() as i32) * AVG_CHAR_WIDTH + 6).max(8) as u16;
        let i_level = if parent_handle == self.h_root {
            0
        } else {
            self.nodes[parent_handle.0 as usize].i_level.saturating_add(1)
        };
        let i_integral = if (mask & TVIF_INTEGRAL) != 0 && lpis.item.i_integral > 0 {
            lpis.item.i_integral
        } else {
            1
        };
        let state = if (mask & TVIF_STATE) != 0 {
            let sm = if lpis.item.state_mask == 0 {
                lpis.item.state
            } else {
                lpis.item.state_mask
            };
            lpis.item.state & sm
        } else {
            0
        };
        let i_image = if (mask & TVIF_IMAGE) != 0 {
            lpis.item.image.max(0) as u16
        } else {
            0
        };
        let i_selected_image = if (mask & TVIF_SELECTEDIMAGE) != 0 {
            lpis.item.selected_image.max(0) as u16
        } else {
            i_image
        };
        let f_kids = if (mask & TVIF_CHILDREN) != 0 {
            if lpis.item.c_children > 0 {
                KIDS_FORCE_YES
            } else {
                KIDS_FORCE_NO
            }
        } else {
            KIDS_COMPUTE
        };
        let l_param = if (mask & TVIF_PARAM) != 0 {
            lpis.item.l_param
        } else {
            0
        };

        let new_handle = HTreeItem(self.nodes.len() as u32);
        self.nodes.push(TreeItemNode {
            h_parent: Some(parent_handle),
            h_next: None,
            h_kids: None,
            text,
            l_param,
            state,
            i_image,
            i_selected_image,
            i_width,
            i_shown_index: SHOWN_INDEX_HIDDEN,
            i_level,
            f_kids,
            i_integral,
            w_signature: TV_SIG,
        });

        let first_kid = self.nodes[parent_handle.0 as usize].h_kids;
        if lpis.h_insert_after == TVI_FIRST || first_kid.is_none() {
            self.nodes[new_handle.0 as usize].h_next = first_kid;
            self.nodes[parent_handle.0 as usize].h_kids = Some(new_handle);
        } else if lpis.h_insert_after == TVI_SORT {
            let new_text_lower = self.nodes[new_handle.0 as usize].text.to_lowercase();
            let mut prev: Option<HTreeItem> = None;
            let mut walk = first_kid;
            while let Some(w) = walk {
                if self.nodes[w.0 as usize].text.to_lowercase() > new_text_lower {
                    break;
                }
                prev = Some(w);
                walk = self.nodes[w.0 as usize].h_next;
            }
            if let Some(p) = prev {
                self.nodes[new_handle.0 as usize].h_next = self.nodes[p.0 as usize].h_next;
                self.nodes[p.0 as usize].h_next = Some(new_handle);
            } else {
                self.nodes[new_handle.0 as usize].h_next = first_kid;
                self.nodes[parent_handle.0 as usize].h_kids = Some(new_handle);
            }
        } else {
            let mut walk = first_kid.unwrap();
            if lpis.h_insert_after == TVI_LAST {
                while let Some(next) = self.nodes[walk.0 as usize].h_next {
                    walk = next;
                }
            } else {
                while let Some(next) = self.nodes[walk.0 as usize].h_next {
                    if walk == lpis.h_insert_after {
                        break;
                    }
                    walk = next;
                }
            }
            self.nodes[new_handle.0 as usize].h_next = self.nodes[walk.0 as usize].h_next;
            self.nodes[walk.0 as usize].h_next = Some(new_handle);
        }

        if self.h_top.is_none() && parent_handle == self.h_root {
            self.h_top = Some(new_handle);
        }
        if (state & TVIS_SELECTED) != 0 {
            if let Some(old) = self.h_caret {
                self.nodes[old.0 as usize].state &= !TVIS_SELECTED;
            }
            self.h_caret = Some(new_handle);
        }

        self.c_items += 1;
        self.update_shown_indexes();
        Some(new_handle)
    }

    /// Expands, collapses, or toggles an item's children (`TVM_EXPAND`).
    // PORT-REF: comctl32.dll:treeview.c:TV_Expand
    pub fn tv_expand(&mut self, mut w_code: u32, h_item: HTreeItem) -> bool {
        let target = if h_item == HTreeItem::NULL || h_item == TVI_ROOT {
            self.h_root
        } else {
            h_item
        };
        if !self.is_valid_handle(target) {
            return false;
        }
        if (w_code & TVE_ACTIONMASK) == 0 || !self.has_children(target) {
            return false;
        }

        if (w_code & TVE_ACTIONMASK) == TVE_TOGGLE {
            let cur_state = self.nodes[target.0 as usize].state;
            w_code &= !TVE_ACTIONMASK;
            if (cur_state & TVIS_EXPANDED) == 0 || (cur_state & TVIS_EXPANDPARTIAL) != 0 {
                w_code |= TVE_EXPAND;
            } else {
                w_code |= TVE_COLLAPSE;
            }
        }

        if self.nodes[target.0 as usize].h_kids.is_none() {
            return false;
        }

        let old_state = self.nodes[target.0 as usize].state;
        if self.nodes[target.0 as usize].h_parent.is_some() {
            if (w_code & TVE_ACTIONMASK) == TVE_EXPAND {
                self.nodes[target.0 as usize].state |= TVIS_EXPANDED;
            } else {
                self.nodes[target.0 as usize].state &= !(TVIS_EXPANDED | TVIS_EXPANDPARTIAL);
            }

            if (w_code & TVE_EXPANDPARTIAL) != 0 {
                self.nodes[target.0 as usize].state |= TVIS_EXPANDPARTIAL;
            } else {
                self.nodes[target.0 as usize].state &= !TVIS_EXPANDPARTIAL;
            }
        }

        let new_state = self.nodes[target.0 as usize].state;
        if (old_state & TVIS_EXPANDED) == 0 && (new_state & TVIS_EXPANDED) == 0 {
            return false;
        }

        self.nodes[target.0 as usize].state |= TVIS_EXPANDEDONCE;
        self.update_shown_indexes();

        // If collapsing hid the caret, move the caret to the collapsed ancestor.
        if (new_state & TVIS_EXPANDED) == 0 {
            if let Some(caret) = self.h_caret {
                if !self.nodes[caret.0 as usize].is_visible() {
                    self.tv_select_item(TVGN_CARET, Some(target));
                }
            }
        }

        true
    }

    /// Expands all collapsed ancestor nodes of `h_item`.
    // PORT-REF: comctl32.dll:treeview.c:TV_ExpandParents
    fn tv_expand_parents(&mut self, h_item: HTreeItem) {
        let mut ancestors = Vec::new();
        let mut walk = self.visible_parent(h_item);
        while let Some(p) = walk {
            ancestors.push(p);
            walk = self.visible_parent(p);
        }
        for anc in ancestors.into_iter().rev() {
            if !self.nodes[anc.0 as usize].is_expanded() {
                self.tv_expand(TVE_EXPAND, anc);
            }
        }
    }

    /// Selects an item by `TVGN_CARET`, `TVGN_DROPHILITE`, or `TVGN_FIRSTVISIBLE` (`TVM_SELECTITEM`).
    // PORT-REF: comctl32.dll:treeview.c:TV_SelectItem
    pub fn tv_select_item(&mut self, w_type: u32, h_item: Option<HTreeItem>) -> bool {
        if let Some(h) = h_item {
            if h == self.h_root || !self.is_valid_handle(h) {
                return false;
            }
        }

        match w_type {
            TVGN_FIRSTVISIBLE => {
                let Some(h) = h_item else {
                    return false;
                };
                self.tv_expand_parents(h);
                self.h_top = Some(h);
                true
            }
            TVGN_DROPHILITE => {
                if self.h_drop_target != h_item {
                    if let Some(old) = self.h_drop_target {
                        self.nodes[old.0 as usize].state &= !TVIS_DROPHILITED;
                    }
                    if let Some(h) = h_item {
                        self.nodes[h.0 as usize].state |= TVIS_DROPHILITED;
                    }
                    self.h_drop_target = h_item;
                }
                true
            }
            TVGN_CARET => {
                if self.h_caret != h_item {
                    if let Some(old) = self.h_caret {
                        self.nodes[old.0 as usize].state &= !TVIS_SELECTED;
                    }
                    self.h_caret = h_item;
                    if let Some(h) = h_item {
                        self.nodes[h.0 as usize].state |= TVIS_SELECTED;
                        self.tv_expand_parents(h);
                    }
                }
                true
            }
            _ => false,
        }
    }

    /// Returns the previous visible item above `h_item`.
    // PORT-REF: comctl32.dll:treeview.c:TV_GetPrevVisItem
    pub fn tv_get_prev_vis_item(&self, h_item: HTreeItem) -> Option<HTreeItem> {
        let node = self.node(h_item)?;
        let parent = node.h_parent?;
        let first_kid = self.node(parent)?.h_kids?;

        if first_kid == h_item {
            return self.visible_parent(h_item);
        }

        let mut walk = first_kid;
        while let Some(next) = self.nodes[walk.0 as usize].h_next {
            if next == h_item {
                break;
            }
            walk = next;
        }

        loop {
            let n = &self.nodes[walk.0 as usize];
            if let Some(mut child) = n.h_kids {
                if n.is_expanded() {
                    while let Some(next) = self.nodes[child.0 as usize].h_next {
                        child = next;
                    }
                    walk = child;
                    continue;
                }
            }
            break;
        }

        Some(walk)
    }

    /// Returns the next visible item below `h_item`.
    // PORT-REF: comctl32.dll:treeview.c:TV_GetNextVisItem
    pub fn tv_get_next_vis_item(&self, h_item: HTreeItem) -> Option<HTreeItem> {
        let node = self.node(h_item)?;
        if let Some(kids) = node.h_kids {
            if node.is_expanded() {
                return Some(kids);
            }
        }

        let mut cur = h_item;
        loop {
            let n = &self.nodes[cur.0 as usize];
            if let Some(next) = n.h_next {
                return Some(next);
            }
            match n.h_parent {
                Some(p) if p != self.h_root => cur = p,
                _ => return None,
            }
        }
    }

    /// Returns the shown item at visible index `shown_index`.
    // PORT-REF: comctl32.dll:tvscroll.c:TV_GetShownIndexItem
    fn tv_get_shown_index_item(&self, shown_index: u32) -> Option<HTreeItem> {
        let mut walk = self.nodes[0].h_kids;
        let mut last_valid = walk;
        while let Some(h) = walk {
            last_valid = Some(h);
            let n = &self.nodes[h.0 as usize];
            if u32::from(n.i_shown_index) >= shown_index {
                return Some(h);
            }
            walk = self.tv_get_next_vis_item(h);
        }
        last_valid
    }

    /// Queries a relative item handle (`TVM_GETNEXTITEM`).
    // PORT-REF: comctl32.dll:treeview.c:TV_GetNextItem
    pub fn tv_get_next_item(&self, h_item: Option<HTreeItem>, w_get_code: u32) -> Option<HTreeItem> {
        match w_get_code {
            TVGN_ROOT => return self.nodes[0].h_kids,
            TVGN_DROPHILITE => return self.h_drop_target,
            TVGN_CARET => return self.h_caret,
            TVGN_FIRSTVISIBLE => return self.h_top,
            TVGN_LASTVISIBLE => {
                if self.c_showing == 0 {
                    return None;
                }
                return self.tv_get_shown_index_item(self.c_showing - 1);
            }
            TVGN_CHILD => {
                if h_item.is_none() || h_item == Some(HTreeItem::NULL) || h_item == Some(TVI_ROOT) {
                    return self.nodes[0].h_kids;
                }
            }
            _ => {}
        }

        let h = h_item?;
        if h == self.h_root || !self.is_valid_handle(h) {
            return None;
        }

        match w_get_code {
            TVGN_NEXTVISIBLE => self.tv_get_next_vis_item(h),
            TVGN_PREVIOUSVISIBLE => self.tv_get_prev_vis_item(h),
            TVGN_NEXT => self.nodes[h.0 as usize].h_next,
            TVGN_PREVIOUS => {
                let parent = self.nodes[h.0 as usize].h_parent?;
                let first_kid = self.nodes[parent.0 as usize].h_kids?;
                if first_kid == h {
                    None
                } else {
                    let mut walk = first_kid;
                    while let Some(next) = self.nodes[walk.0 as usize].h_next {
                        if next == h {
                            return Some(walk);
                        }
                        walk = next;
                    }
                    None
                }
            }
            TVGN_PARENT => self.visible_parent(h),
            TVGN_CHILD => self.nodes[h.0 as usize].h_kids,
            _ => None,
        }
    }

    /// Sets per-level indentation width (`TVM_SETINDENT`).
    // PORT-REF: comctl32.dll:treeview.c:TV_SetIndent
    pub fn tv_set_indent(&mut self, mut cx_indent: i32) {
        if self.has_image_list && cx_indent < self.cx_image {
            cx_indent = self.cx_image;
        }
        if cx_indent < self.cy_text {
            cx_indent = self.cy_text;
        }
        if cx_indent < MAGIC_MININDENT {
            cx_indent = MAGIC_MININDENT;
        }
        self.cx_indent = cx_indent;
    }

    /// Computes horizontal pixel offset to an item's text label (`ITEM_OFFSET`).
    // PORT-REF: comctl32.dll:treeview.c:ITEM_OFFSET
    pub fn item_offset(&self, h_item: HTreeItem) -> i32 {
        let Some(n) = self.node(h_item) else {
            return 0;
        };
        let mut x = self.cx_border + (i32::from(n.i_level) * self.cx_indent);

        if self.has_state_image_list && n.state_image_index() != 0 {
            x += self.cx_state;
        }
        if self.has_image_list {
            x += self.cx_image;
        }
        if (self.style & TVS_LINESATROOT) != 0
            && (self.style & (TVS_HASLINES | TVS_HASBUTTONS)) != 0
        {
            x += self.cx_indent;
        }
        x
    }

    /// Computes an item's bounding rectangle (`TVM_GETITEMRECT`).
    // PORT-REF: comctl32.dll:treeview.c:TV_GetItemRect
    pub fn tv_get_item_rect(&self, h_item: HTreeItem, item_rect_only: bool) -> Option<Rect> {
        let n = self.node(h_item)?;
        if !n.is_visible() {
            return None;
        }
        let top_idx = self
            .h_top
            .and_then(|t| self.node(t))
            .map(|t| i32::from(t.i_shown_index))
            .unwrap_or(0);
        let offset = i32::from(n.i_shown_index) - top_idx;

        let (left, right) = if item_rect_only {
            let l = -self.x_pos + self.item_offset(h_item);
            (l, l + i32::from(n.i_width))
        } else {
            (0, self.cx_wnd)
        };
        let top = offset * self.cy_item;
        let bottom = top + (self.cy_item * i32::from(n.i_integral));
        Some(Rect::new(left, top, right, bottom))
    }

    /// Determines which item and region lies at `(x, y)` (`TV_CheckHit`).
    // PORT-REF: comctl32.dll:treeview.c:TV_CheckHit
    pub fn tv_check_hit(&self, x_in: i32, y: i32) -> (Option<HTreeItem>, u32) {
        let mut hit_code = 0u32;

        if x_in < 0 {
            hit_code |= TVHT_TOLEFT;
        } else if x_in > self.cx_wnd {
            hit_code |= TVHT_TORIGHT;
        }

        if y < 0 {
            hit_code |= TVHT_ABOVE;
        } else if y > self.cy_wnd {
            hit_code |= TVHT_BELOW;
        }

        if hit_code != 0 {
            return (None, hit_code);
        }

        let mut h_item = self.h_top;
        let mut index = y / self.cy_item.max(1);
        while let Some(h) = h_item {
            let integral = i32::from(self.nodes[h.0 as usize].i_integral.max(1));
            if index < integral {
                break;
            }
            index -= integral;
            h_item = self.tv_get_next_vis_item(h);
        }

        let Some(h) = h_item else {
            return (None, TVHT_NOWHERE);
        };

        let n = &self.nodes[h.0 as usize];
        let mut x = x_in - (self.cx_border + (i32::from(n.i_level) * self.cx_indent));
        x += self.x_pos;

        if (self.style & (TVS_HASLINES | TVS_HASBUTTONS)) != 0
            && (self.style & TVS_LINESATROOT) != 0
        {
            x -= self.cx_indent;
        }

        let cx_state = if self.has_state_image_list && n.state_image_index() != 0 {
            self.cx_state
        } else {
            0
        };

        if x <= i32::from(n.i_width) + self.cx_image + cx_state {
            if x >= 0 {
                if self.has_state_image_list && x < cx_state {
                    hit_code = TVHT_ONITEMSTATEICON;
                } else if self.has_image_list && x < self.cx_image + cx_state {
                    hit_code = TVHT_ONITEMICON;
                } else {
                    hit_code = TVHT_ONITEMLABEL;
                }
            } else if x >= -self.cx_indent
                && self.has_children(h)
                && (self.style & TVS_HASBUTTONS) != 0
            {
                hit_code = TVHT_ONITEMBUTTON;
            } else {
                hit_code = TVHT_ONITEMINDENT;
            }
        } else {
            hit_code = TVHT_ONITEMRIGHT;
        }

        (Some(h), hit_code)
    }

    /// Performs hit-testing into `TvHitTestInfo` (`TVM_HITTEST`).
    // PORT-REF: comctl32.dll:treeview.c:TV_OnHitTest
    pub fn tv_on_hit_test(&self, info: &mut TvHitTestInfo) -> Option<HTreeItem> {
        let (item, flags) = self.tv_check_hit(info.pt.x, info.pt.y);
        info.h_item = item;
        info.flags = flags;
        item
    }

    /// Handles keyboard navigation (`Up`, `Down`, `Left`, `Right`, `Home`, `End`, `Add`, `Subtract`).
    // PORT-REF: comctl32.dll:treeview.c:TV_KeyDown
    pub fn tv_key_down(&mut self, w_key: u32) -> bool {
        let mut target_caret: Option<HTreeItem> = None;

        match w_key {
            VK_PRIOR => {
                let shown = if let Some(caret) = self.h_caret {
                    let idx = u32::from(self.nodes[caret.0 as usize].i_shown_index);
                    let page = u32::from(self.c_full_visible.saturating_sub(1));
                    idx.saturating_sub(page)
                } else {
                    0
                };
                target_caret = self.tv_get_shown_index_item(shown);
            }
            VK_HOME => {
                target_caret = self.tv_get_shown_index_item(0);
            }
            VK_NEXT => {
                if let Some(caret) = self.h_caret {
                    let idx = u32::from(self.nodes[caret.0 as usize].i_shown_index);
                    let page = u32::from(self.c_full_visible.saturating_sub(1));
                    let next_idx = (idx + page).min(self.c_showing.saturating_sub(1));
                    target_caret = self.tv_get_shown_index_item(next_idx);
                } else {
                    target_caret = self.tv_get_shown_index_item(0);
                }
            }
            VK_END => {
                if self.c_showing > 0 {
                    target_caret = self.tv_get_shown_index_item(self.c_showing - 1);
                }
            }
            VK_SUBTRACT => {
                if let Some(caret) = self.h_caret {
                    self.tv_expand(TVE_COLLAPSE, caret);
                }
                return true;
            }
            VK_ADD => {
                if let Some(caret) = self.h_caret {
                    self.tv_expand(TVE_EXPAND, caret);
                }
                return true;
            }
            VK_LEFT => {
                if let Some(caret) = self.h_caret {
                    if self.nodes[caret.0 as usize].is_expanded() && self.has_children(caret) {
                        self.tv_expand(TVE_COLLAPSE, caret);
                        return true;
                    }
                    target_caret = self.visible_parent(caret);
                }
            }
            VK_BACK => {
                if let Some(caret) = self.h_caret {
                    target_caret = self.visible_parent(caret);
                }
            }
            VK_UP => {
                target_caret = if let Some(caret) = self.h_caret {
                    self.tv_get_prev_vis_item(caret)
                } else {
                    self.nodes[0].h_kids
                };
            }
            VK_RIGHT => {
                if let Some(caret) = self.h_caret {
                    if !self.nodes[caret.0 as usize].is_expanded() && self.has_children(caret) {
                        self.tv_expand(TVE_EXPAND, caret);
                        return true;
                    }
                    target_caret = self.tv_get_next_vis_item(caret);
                } else {
                    target_caret = self.nodes[0].h_kids;
                }
            }
            VK_DOWN => {
                target_caret = if let Some(caret) = self.h_caret {
                    self.tv_get_next_vis_item(caret)
                } else {
                    self.nodes[0].h_kids
                };
            }
            _ => return false,
        }

        if let Some(h) = target_caret {
            self.tv_select_item(TVGN_CARET, Some(h));
        }
        true
    }

    /// Paints the visible tree items into `calls`, emitting Classic/XP dotted lines
    /// and `[+]`/`[-]` boxes or Win7-11 Aero/Fluent disclosure chevrons.
    // PORT-REF: comctl32.dll:tvpaint.c:TV_Paint
    pub fn tv_paint(&self, calls: &mut Vec<ComctlDrawCall>) {
        calls.push(ComctlDrawCall::FillRect {
            rc: Rect::new(0, 0, self.cx_wnd, self.cy_wnd),
            color: self.clr_bk,
        });

        let mut walk = self.h_top;
        let mut y = 0;
        while let Some(h) = walk {
            if y >= self.cy_wnd {
                break;
            }
            self.tv_draw_item(h, -self.x_pos, y, calls);
            y += self.cy_item * i32::from(self.nodes[h.0 as usize].i_integral.max(1));
            walk = self.tv_get_next_vis_item(h);
        }
    }

    /// Emits draw calls for a single tree item (`TV_DrawItem`).
    // PORT-REF: comctl32.dll:tvpaint.c:TV_DrawItem
    fn tv_draw_item(&self, h_item: HTreeItem, x_origin: i32, y: i32, calls: &mut Vec<ComctlDrawCall>) {
        let n = &self.nodes[h_item.0 as usize];
        let x_mid = if self.has_image_list {
            (self.cx_image - MAGIC_INDENT) / 2
        } else {
            self.cx_indent / 2
        };
        let y_mid = ((self.cy_item / 2) + 1) & !1;
        let has_lines_at_root = (self.style & TVS_LINESATROOT) != 0
            && (self.style & (TVS_HASLINES | TVS_HASBUTTONS)) != 0;

        let indent_cols = i32::from(n.i_level) + i32::from(has_lines_at_root);
        let draw_lines = (self.style & TVS_HASLINES) != 0 && !self.era.uses_chevrons();

        // Ancestor vertical connector lines (Classic/XP only).
        if draw_lines && indent_cols > 1 {
            let mut ancestor = n.h_parent;
            let mut col = indent_cols - 2;
            while col >= 0 {
                if let Some(anc) = ancestor {
                    if anc != self.h_root && self.nodes[anc.0 as usize].h_next.is_some() {
                        let gx = x_origin + self.cx_border + col * self.cx_indent + x_mid;
                        calls.push(ComctlDrawCall::DottedLine {
                            x: gx,
                            y,
                            length: self.cy_item,
                            vertical: true,
                            color: self.clr_line,
                        });
                    }
                    ancestor = self.nodes[anc.0 as usize].h_parent;
                }
                col -= 1;
            }
        }

        // Own connector column (lines and expand/collapse button or chevron).
        if indent_cols > 0 {
            let col_x = x_origin + self.cx_border + (indent_cols - 1) * self.cx_indent;
            let is_first_root = n.i_level == 0 && self.nodes[0].h_kids == Some(h_item);
            let has_next_sibling = n.h_next.is_some();

            if draw_lines {
                if has_next_sibling {
                    let v_start = if is_first_root { y + y_mid } else { y };
                    let v_len = if is_first_root {
                        self.cy_item - y_mid
                    } else {
                        self.cy_item
                    };
                    calls.push(ComctlDrawCall::DottedLine {
                        x: col_x + x_mid,
                        y: v_start,
                        length: v_len,
                        vertical: true,
                        color: self.clr_line,
                    });
                } else if !is_first_root {
                    calls.push(ComctlDrawCall::DottedLine {
                        x: col_x + x_mid,
                        y,
                        length: y_mid,
                        vertical: true,
                        color: self.clr_line,
                    });
                }
                calls.push(ComctlDrawCall::DottedLine {
                    x: col_x + x_mid,
                    y: y + y_mid,
                    length: self.cx_indent - x_mid,
                    vertical: false,
                    color: self.clr_line,
                });
            }

            if (self.style & TVS_HASBUTTONS) != 0 && self.has_children(h_item) {
                let c = ((self.cy_item / 2) - 2).clamp(3, 5);
                if self.era.uses_chevrons() {
                    let glyph_rc = Rect::new(
                        col_x + x_mid - c,
                        y + y_mid - c,
                        col_x + x_mid + c + 1,
                        y + y_mid + c + 1,
                    );
                    calls.push(ComctlDrawCall::TreeChevron {
                        rc: glyph_rc,
                        expanded: n.is_expanded(),
                        hot: self.h_hot == Some(h_item),
                    });
                } else {
                    if self.era.is_themed() {
                        let glyph_rc = Rect::new(
                            col_x + x_mid - c,
                            y + y_mid - c,
                            col_x + x_mid + c + 1,
                            y + y_mid + c + 1,
                        );
                        calls.push(ComctlDrawCall::DrawThemeBackground {
                            class: "TreeView",
                            part_id: TVP_GLYPH,
                            state_id: if n.is_expanded() {
                                GLPS_OPENED
                            } else {
                                GLPS_CLOSED
                            },
                            rc: glyph_rc,
                        });
                    }
                    calls.push(ComctlDrawCall::TreePlusMinusBox {
                        center_x: col_x + x_mid,
                        center_y: y + y_mid,
                        half_size: c,
                        is_plus: !n.is_expanded(),
                        themed: self.era.is_themed(),
                    });
                }
            }
        }

        // Icon
        let label_x = x_origin + self.item_offset(h_item);
        if self.has_image_list {
            let icon_x = label_x - self.cx_image;
            let img = if n.is_selected() {
                i32::from(n.i_selected_image)
            } else {
                i32::from(n.i_image)
            };
            calls.push(ComctlDrawCall::DrawIcon {
                rc: Rect::new(
                    icon_x,
                    y + (self.cy_item - self.cy_image) / 2,
                    icon_x + self.cx_image - MAGIC_INDENT,
                    y + (self.cy_item + self.cy_image) / 2,
                ),
                image_index: img,
                disabled: false,
            });
        }

        // Selection highlight and text label
        let selected = n.is_selected() && (self.f_focus || (self.style & TVS_SHOWSELALWAYS) != 0);
        let label_rc = Rect::new(label_x, y, label_x + i32::from(n.i_width), y + self.cy_item);
        if selected {
            let fill_rc = if (self.style & TVS_FULLROWSELECT) != 0 || self.era.uses_chevrons() {
                Rect::new(0, y, self.cx_wnd, y + self.cy_item)
            } else {
                label_rc
            };
            calls.push(ComctlDrawCall::FillRect {
                rc: fill_rc,
                color: if self.f_focus {
                    0x00D7_7800
                } else {
                    0x00D8_D8D8
                },
            });
        }
        calls.push(ComctlDrawCall::DrawText {
            rc: label_rc,
            text: n.text.clone(),
            color: if selected && self.f_focus {
                0x00FF_FFFF
            } else {
                self.clr_text
            },
            bold: (n.state & TVIS_BOLD) != 0,
            flags: 0,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_sample_tree(era: VisualStyleEra) -> (SysTreeView32, HTreeItem, HTreeItem, HTreeItem) {
        let mut tv = SysTreeView32::new(
            TVS_HASBUTTONS | TVS_HASLINES | TVS_LINESATROOT,
            260,
            300,
            era,
        );
        tv.set_image_list(16, 16);
        let root = tv
            .tv_insert_item(&TvInsertStruct::new(
                TVI_ROOT,
                TVI_LAST,
                TvItem {
                    mask: TVIF_TEXT | TVIF_IMAGE | TVIF_SELECTEDIMAGE,
                    text: String::from("Desktop"),
                    image: 0,
                    selected_image: 1,
                    ..TvItem::default()
                },
            ))
            .unwrap();
        let c1 = tv
            .tv_insert_item(&TvInsertStruct::new(
                root,
                TVI_LAST,
                TvItem::with_text("Documents"),
            ))
            .unwrap();
        let c2 = tv
            .tv_insert_item(&TvInsertStruct::new(
                root,
                TVI_LAST,
                TvItem::with_text("Pictures"),
            ))
            .unwrap();
        (tv, root, c1, c2)
    }

    #[test]
    fn indent_default_is_19_and_expand_toggle_works() {
        let (mut tv, root, c1, c2) = build_sample_tree(VisualStyleEra::Classic);
        assert_eq!(tv.cx_indent, 19);
        assert_eq!(tv.c_items, 3);
        assert_eq!(tv.c_showing, 1);

        assert!(tv.tv_expand(TVE_EXPAND, root));
        assert!(tv.node(root).unwrap().is_expanded());
        assert_eq!(tv.c_showing, 3);
        assert_eq!(tv.tv_get_next_item(Some(root), TVGN_CHILD), Some(c1));
        assert_eq!(tv.tv_get_next_item(Some(c1), TVGN_NEXT), Some(c2));
        assert_eq!(tv.tv_get_next_item(Some(c2), TVGN_PREVIOUS), Some(c1));
        assert_eq!(tv.tv_get_next_item(Some(c1), TVGN_PARENT), Some(root));

        assert!(tv.tv_expand(TVE_TOGGLE, root));
        assert!(!tv.node(root).unwrap().is_expanded());
        assert_eq!(tv.c_showing, 1);
    }

    #[test]
    fn hit_test_button_icon_label_and_keyboard_navigation() {
        let (mut tv, root, c1, c2) = build_sample_tree(VisualStyleEra::LunaXp);

        // Root is at y=0..18, button at x in [0, 19), icon at [19, 38), label at [38, ...)
        let mut hti = TvHitTestInfo {
            pt: Point::new(8, 9),
            ..TvHitTestInfo::default()
        };
        assert_eq!(tv.tv_on_hit_test(&mut hti), Some(root));
        assert_eq!(hti.flags, TVHT_ONITEMBUTTON);

        hti.pt = Point::new(24, 9);
        assert_eq!(tv.tv_on_hit_test(&mut hti), Some(root));
        assert_eq!(hti.flags, TVHT_ONITEMICON);

        hti.pt = Point::new(45, 9);
        assert_eq!(tv.tv_on_hit_test(&mut hti), Some(root));
        assert_eq!(hti.flags, TVHT_ONITEMLABEL);

        // Select root and navigate via Right -> Down -> Left -> Left
        assert!(tv.tv_select_item(TVGN_CARET, Some(root)));
        assert_eq!(tv.tv_get_next_item(None, TVGN_CARET), Some(root));

        tv.tv_key_down(VK_RIGHT); // expands root
        assert!(tv.node(root).unwrap().is_expanded());
        assert_eq!(tv.h_caret, Some(root));

        tv.tv_key_down(VK_RIGHT); // already expanded -> moves to first child
        assert_eq!(tv.h_caret, Some(c1));

        tv.tv_key_down(VK_DOWN);
        assert_eq!(tv.h_caret, Some(c2));

        tv.tv_key_down(VK_UP);
        assert_eq!(tv.h_caret, Some(c1));

        tv.tv_key_down(VK_LEFT); // child not expanded -> moves to parent
        assert_eq!(tv.h_caret, Some(root));

        tv.tv_key_down(VK_LEFT); // root expanded -> collapses root
        assert!(!tv.node(root).unwrap().is_expanded());
    }

    #[test]
    fn classic_draws_dotted_lines_while_aero_draws_chevrons() {
        let (mut tv_xp, root_xp, _, _) = build_sample_tree(VisualStyleEra::LunaXp);
        tv_xp.tv_expand(TVE_EXPAND, root_xp);
        let mut xp_calls = Vec::new();
        tv_xp.tv_paint(&mut xp_calls);
        assert!(xp_calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::DottedLine { .. })));
        assert!(xp_calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::TreePlusMinusBox { .. })));
        assert!(!xp_calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::TreeChevron { .. })));

        let (mut tv_aero, root_aero, _, _) = build_sample_tree(VisualStyleEra::AeroWin7);
        tv_aero.tv_expand(TVE_EXPAND, root_aero);
        let mut aero_calls = Vec::new();
        tv_aero.tv_paint(&mut aero_calls);
        assert!(!aero_calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::DottedLine { .. })));
        assert!(aero_calls
            .iter()
            .any(|c| matches!(c, ComctlDrawCall::TreeChevron { expanded: true, .. })));
    }
}
