//! `comctl32.dll` Common Controls and Property Sheets.
//!
//! Implements `ListView`, `TreeView`, `TabControl`, `Toolbar`, `StatusBar`,
//! `ProgressBar`, `TrackBar`, `ImageList`, and `PropertySheet` (tabbed and wizard)
//! with Win32 message dispatch constants (`LVM_*`, `TVM_*`, `TCM_*`, `TB_*`,
//! `SB_*`, `PBM_*`, `TBM_*`, `PSM_*`, `PSN_*`).

use std::collections::{BTreeMap, BTreeSet};

use super::{ColorRef, ControlRect, HImageList, HPropSheetPage, HTreeItem, Hwnd};

// -----------------------------------------------------------------------------
// Win32 Common Control message & flag constants
// -----------------------------------------------------------------------------

// ListView (LVM_*)
pub const LVM_GETIMAGELIST: u32 = 0x1002;
pub const LVM_SETIMAGELIST: u32 = 0x1003;
pub const LVM_GETITEMCOUNT: u32 = 0x1004;
pub const LVM_GETITEMA: u32 = 0x1005;
pub const LVM_SETITEMA: u32 = 0x1006;
pub const LVM_INSERTITEMA: u32 = 0x1007;
pub const LVM_DELETEITEM: u32 = 0x1008;
pub const LVM_DELETEALLITEMS: u32 = 0x1009;
pub const LVM_GETNEXTITEM: u32 = 0x100C;
pub const LVM_INSERTCOLUMNA: u32 = 0x101B;
pub const LVM_DELETECOLUMN: u32 = 0x101C;
pub const LVM_GETCOLUMNWIDTH: u32 = 0x101D;
pub const LVM_SETCOLUMNWIDTH: u32 = 0x101E;
pub const LVM_SETITEMSTATE: u32 = 0x102B;
pub const LVM_GETITEMSTATE: u32 = 0x102C;
pub const LVM_GETITEMTEXTA: u32 = 0x102D;
pub const LVM_SETITEMTEXTA: u32 = 0x102E;
pub const LVM_SETITEMCOUNT: u32 = 0x102F;
pub const LVM_GETSELECTEDCOUNT: u32 = 0x1032;
pub const LVM_GETITEMW: u32 = 0x104B;
pub const LVM_SETITEMW: u32 = 0x104C;
pub const LVM_INSERTITEMW: u32 = 0x104D;
pub const LVM_INSERTCOLUMNW: u32 = 0x1061;
pub const LVM_GETITEMTEXTW: u32 = 0x1073;
pub const LVM_SETITEMTEXTW: u32 = 0x1074;
pub const LVM_SETVIEW: u32 = 0x108E;
pub const LVM_GETVIEW: u32 = 0x108F;

pub const LVIS_FOCUSED: u32 = 0x0001;
pub const LVIS_SELECTED: u32 = 0x0002;
pub const LVIS_CUT: u32 = 0x0004;
pub const LVIS_DROPHILITED: u32 = 0x0008;

pub const LVNI_ALL: u32 = 0x0000;
pub const LVNI_FOCUSED: u32 = 0x0001;
pub const LVNI_SELECTED: u32 = 0x0002;

pub const LVSIL_NORMAL: u32 = 0;
pub const LVSIL_SMALL: u32 = 1;
pub const LVSIL_STATE: u32 = 2;

pub const LV_VIEW_ICON: u32 = 0;
pub const LV_VIEW_DETAILS: u32 = 1;
pub const LV_VIEW_SMALLICON: u32 = 2;
pub const LV_VIEW_LIST: u32 = 3;
pub const LV_VIEW_TILE: u32 = 4;

// TreeView (TVM_*)
pub const TVM_INSERTITEMA: u32 = 0x1100;
pub const TVM_DELETEITEM: u32 = 0x1101;
pub const TVM_EXPAND: u32 = 0x1102;
pub const TVM_GETCOUNT: u32 = 0x1105;
pub const TVM_GETNEXTITEM: u32 = 0x110A;
pub const TVM_SELECTITEM: u32 = 0x110B;
pub const TVM_GETITEMA: u32 = 0x110C;
pub const TVM_SETITEMA: u32 = 0x110D;
pub const TVM_INSERTITEMW: u32 = 0x1132;
pub const TVM_GETITEMW: u32 = 0x113E;
pub const TVM_SETITEMW: u32 = 0x113F;

pub const TVI_ROOT: HTreeItem = 0xFFFF_0000;
pub const TVI_FIRST: HTreeItem = 0xFFFF_0001;
pub const TVI_LAST: HTreeItem = 0xFFFF_0002;
pub const TVI_SORT: HTreeItem = 0xFFFF_0003;

pub const TVE_COLLAPSE: u32 = 0x0001;
pub const TVE_EXPAND: u32 = 0x0002;
pub const TVE_TOGGLE: u32 = 0x0003;

pub const TVGN_ROOT: u32 = 0x0000;
pub const TVGN_NEXT: u32 = 0x0001;
pub const TVGN_PREVIOUS: u32 = 0x0002;
pub const TVGN_PARENT: u32 = 0x0003;
pub const TVGN_CHILD: u32 = 0x0004;
pub const TVGN_CARET: u32 = 0x0009;

pub const TVIS_SELECTED: u32 = 0x0002;
pub const TVIS_EXPANDED: u32 = 0x0020;

// TabControl (TCM_*)
pub const TCM_GETITEMCOUNT: u32 = 0x1304;
pub const TCM_GETITEMA: u32 = 0x1305;
pub const TCM_SETITEMA: u32 = 0x1306;
pub const TCM_INSERTITEMA: u32 = 0x1307;
pub const TCM_DELETEITEM: u32 = 0x1308;
pub const TCM_DELETEALLITEMS: u32 = 0x1309;
pub const TCM_GETITEMRECT: u32 = 0x130A;
pub const TCM_GETCURSEL: u32 = 0x130B;
pub const TCM_SETCURSEL: u32 = 0x130C;
pub const TCM_ADJUSTRECT: u32 = 0x1328;
pub const TCM_GETROWCOUNT: u32 = 0x132C;
pub const TCM_GETCURFOCUS: u32 = 0x132F;
pub const TCM_SETCURFOCUS: u32 = 0x1330;
pub const TCM_GETITEMW: u32 = 0x133C;
pub const TCM_SETITEMW: u32 = 0x133D;
pub const TCM_INSERTITEMW: u32 = 0x133E;

// Toolbar (TB_*)
pub const TB_ENABLEBUTTON: u32 = 0x0401;
pub const TB_CHECKBUTTON: u32 = 0x0402;
pub const TB_PRESSBUTTON: u32 = 0x0403;
pub const TB_HIDEBUTTON: u32 = 0x0404;
pub const TB_ISBUTTONENABLED: u32 = 0x0409;
pub const TB_ISBUTTONCHECKED: u32 = 0x040A;
pub const TB_ISBUTTONPRESSED: u32 = 0x040B;
pub const TB_ISBUTTONHIDDEN: u32 = 0x040C;
pub const TB_SETSTATE: u32 = 0x0411;
pub const TB_GETSTATE: u32 = 0x0412;
pub const TB_ADDBUTTONSA: u32 = 0x0414;
pub const TB_INSERTBUTTONA: u32 = 0x0415;
pub const TB_DELETEBUTTON: u32 = 0x0416;
pub const TB_GETBUTTON: u32 = 0x0417;
pub const TB_BUTTONCOUNT: u32 = 0x0418;
pub const TB_COMMANDTOINDEX: u32 = 0x0419;
pub const TB_GETITEMRECT: u32 = 0x041D;
pub const TB_SETBUTTONSIZE: u32 = 0x041F;
pub const TB_SETBITMAPSIZE: u32 = 0x0420;
pub const TB_INSERTBUTTONW: u32 = 0x0443;
pub const TB_ADDBUTTONSW: u32 = 0x0444;

pub const TBSTATE_CHECKED: u8 = 0x01;
pub const TBSTATE_PRESSED: u8 = 0x02;
pub const TBSTATE_ENABLED: u8 = 0x04;
pub const TBSTATE_HIDDEN: u8 = 0x08;
pub const TBSTATE_INDETERMINATE: u8 = 0x10;

pub const TBSTYLE_BUTTON: u8 = 0x00;
pub const TBSTYLE_SEP: u8 = 0x01;
pub const TBSTYLE_CHECK: u8 = 0x02;
pub const TBSTYLE_GROUP: u8 = 0x04;

// StatusBar (SB_*)
pub const SB_SETTEXTA: u32 = 0x0401;
pub const SB_GETTEXTA: u32 = 0x0402;
pub const SB_GETTEXTLENGTHA: u32 = 0x0403;
pub const SB_SETPARTS: u32 = 0x0404;
pub const SB_GETPARTS: u32 = 0x0406;
pub const SB_SIMPLE: u32 = 0x0409;
pub const SB_GETRECT: u32 = 0x040A;
pub const SB_SETTEXTW: u32 = 0x040B;
pub const SB_GETTEXTLENGTHW: u32 = 0x040C;
pub const SB_GETTEXTW: u32 = 0x040D;
pub const SB_SIMPLEID: u32 = 255;

// ProgressBar (PBM_*)
pub const PBM_SETRANGE: u32 = 0x0401;
pub const PBM_SETPOS: u32 = 0x0402;
pub const PBM_DELTAPOS: u32 = 0x0403;
pub const PBM_SETSTEP: u32 = 0x0404;
pub const PBM_STEPIT: u32 = 0x0405;
pub const PBM_SETRANGE32: u32 = 0x0406;
pub const PBM_GETRANGE: u32 = 0x0407;
pub const PBM_GETPOS: u32 = 0x0408;
pub const PBM_SETBARCOLOR: u32 = 0x0409;
pub const PBM_SETMARQUEE: u32 = 0x040A;
pub const PBM_GETSTEP: u32 = 0x040D;

// TrackBar (TBM_*)
pub const TBM_GETPOS: u32 = 0x0400;
pub const TBM_GETRANGEMIN: u32 = 0x0401;
pub const TBM_GETRANGEMAX: u32 = 0x0402;
pub const TBM_SETPOS: u32 = 0x0405;
pub const TBM_SETRANGE: u32 = 0x0406;
pub const TBM_SETRANGEMIN: u32 = 0x0407;
pub const TBM_SETRANGEMAX: u32 = 0x0408;
pub const TBM_SETSEL: u32 = 0x040A;
pub const TBM_GETSELSTART: u32 = 0x0411;
pub const TBM_GETSELEND: u32 = 0x0412;
pub const TBM_SETTICFREQ: u32 = 0x0414;
pub const TBM_SETPAGESIZE: u32 = 0x0415;
pub const TBM_GETPAGESIZE: u32 = 0x0416;
pub const TBM_SETLINESIZE: u32 = 0x0417;
pub const TBM_GETLINESIZE: u32 = 0x0418;

// PropertySheet flags, messages, and notifications
pub const PSH_PROPTITLE: u32 = 0x0000_0001;
pub const PSH_PROPSHEETPAGE: u32 = 0x0000_0008;
pub const PSH_WIZARDHASFINISH: u32 = 0x0000_0010;
pub const PSH_WIZARD: u32 = 0x0000_0020;
pub const PSH_NOAPPLYNOW: u32 = 0x0000_0080;
pub const PSH_HASHELP: u32 = 0x0000_0200;
pub const PSH_MODELESS: u32 = 0x0000_0400;
pub const PSH_WIZARD97_IE4: u32 = 0x0000_2000;
pub const PSH_AEROWIZARD: u32 = 0x0000_4000;
pub const PSH_WIZARD97: u32 = 0x0100_0000;

pub const PSP_DLGINDIRECT: u32 = 0x0001;
pub const PSP_USETITLE: u32 = 0x0008;
pub const PSP_USECALLBACK: u32 = 0x0080;

pub const PSWIZB_BACK: u32 = 0x0001;
pub const PSWIZB_NEXT: u32 = 0x0002;
pub const PSWIZB_FINISH: u32 = 0x0004;
pub const PSWIZB_DISABLEDFINISH: u32 = 0x0008;

pub const PSN_SETACTIVE: i32 = -200;
pub const PSN_KILLACTIVE: i32 = -201;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const PSN_HELP: i32 = -205;
pub const PSN_WIZBACK: i32 = -206;
pub const PSN_WIZNEXT: i32 = -207;
pub const PSN_WIZFINISH: i32 = -208;
pub const PSN_QUERYCANCEL: i32 = -209;

pub const PSM_SETCURSEL: u32 = 0x0465;
pub const PSM_REMOVEPAGE: u32 = 0x0466;
pub const PSM_ADDPAGE: u32 = 0x0467;
pub const PSM_CHANGED: u32 = 0x0468;
pub const PSM_RESTARTWINDOWS: u32 = 0x0469;
pub const PSM_REBOOTSYSTEM: u32 = 0x046A;
pub const PSM_CANCELTOCLOSE: u32 = 0x046B;
pub const PSM_UNCHANGED: u32 = 0x046D;
pub const PSM_APPLY: u32 = 0x046E;
pub const PSM_SETWIZBUTTONS: u32 = 0x0470;
pub const PSM_SETCURSELID: u32 = 0x0472;
pub const PSM_INSERTPAGE: u32 = 0x0477;

// -----------------------------------------------------------------------------
// ListView (`SysListView32`)
// -----------------------------------------------------------------------------

/// Display mode for a `ListView` control.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListViewMode {
    Icon,
    Report,
    SmallIcon,
    List,
    Tile,
}

impl ListViewMode {
    pub fn from_lv_view(view: u32) -> Option<Self> {
        match view {
            LV_VIEW_ICON => Some(Self::Icon),
            LV_VIEW_DETAILS => Some(Self::Report),
            LV_VIEW_SMALLICON => Some(Self::SmallIcon),
            LV_VIEW_LIST => Some(Self::List),
            LV_VIEW_TILE => Some(Self::Tile),
            _ => None,
        }
    }

    pub const fn to_lv_view(self) -> u32 {
        match self {
            Self::Icon => LV_VIEW_ICON,
            Self::Report => LV_VIEW_DETAILS,
            Self::SmallIcon => LV_VIEW_SMALLICON,
            Self::List => LV_VIEW_LIST,
            Self::Tile => LV_VIEW_TILE,
        }
    }
}

/// Column header definition for report-mode `ListView`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListViewColumn {
    pub text: String,
    pub width: i32,
    pub format: u32,
    pub subitem_index: usize,
}

impl ListViewColumn {
    pub fn new(text: impl Into<String>, width: i32) -> Self {
        Self {
            text: text.into(),
            width,
            format: 0,
            subitem_index: 0,
        }
    }
}

/// Single row item in a `ListView`, holding subitem texts and selection/focus flags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListViewItem {
    pub text: String,
    pub subitems: Vec<String>,
    pub image_index: i32,
    pub state: u32,
    pub lparam: isize,
}

impl ListViewItem {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            subitems: Vec::new(),
            image_index: -1,
            state: 0,
            lparam: 0,
        }
    }

    pub fn is_selected(&self) -> bool {
        (self.state & LVIS_SELECTED) != 0
    }

    pub fn is_focused(&self) -> bool {
        (self.state & LVIS_FOCUSED) != 0
    }
}

/// `SysListView32` common control state.
#[derive(Debug, Clone)]
pub struct ListView {
    pub view: ListViewMode,
    pub columns: Vec<ListViewColumn>,
    pub items: Vec<ListViewItem>,
    pub image_list_normal: HImageList,
    pub image_list_small: HImageList,
    pub image_list_state: HImageList,
    pub extended_style: u32,
}

impl Default for ListView {
    fn default() -> Self {
        Self {
            view: ListViewMode::Report,
            columns: Vec::new(),
            items: Vec::new(),
            image_list_normal: 0,
            image_list_small: 0,
            image_list_state: 0,
            extended_style: 0,
        }
    }
}

impl ListView {
    pub fn new(view: ListViewMode) -> Self {
        Self {
            view,
            ..Self::default()
        }
    }

    pub fn insert_column(&mut self, index: usize, mut column: ListViewColumn) -> usize {
        let pos = index.min(self.columns.len());
        column.subitem_index = pos;
        self.columns.insert(pos, column);
        pos
    }

    pub fn delete_column(&mut self, index: usize) -> bool {
        if index >= self.columns.len() {
            return false;
        }
        self.columns.remove(index);
        true
    }

    pub fn get_column_width(&self, index: usize) -> i32 {
        self.columns.get(index).map_or(0, |c| c.width)
    }

    pub fn set_column_width(&mut self, index: usize, width: i32) -> bool {
        if let Some(col) = self.columns.get_mut(index) {
            col.width = width;
            true
        } else {
            false
        }
    }

    pub fn insert_item(&mut self, index: usize, item: ListViewItem) -> usize {
        let pos = index.min(self.items.len());
        self.items.insert(pos, item);
        pos
    }

    pub fn delete_item(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        true
    }

    pub fn delete_all_items(&mut self) {
        self.items.clear();
    }

    pub fn item_count(&self) -> usize {
        self.items.len()
    }

    pub fn set_item_text(&mut self, index: usize, subitem: usize, text: impl Into<String>) -> bool {
        let Some(item) = self.items.get_mut(index) else {
            return false;
        };
        let text = text.into();
        if subitem == 0 {
            item.text = text;
        } else {
            let slot = subitem - 1;
            if item.subitems.len() <= slot {
                item.subitems.resize(slot + 1, String::new());
            }
            item.subitems[slot] = text;
        }
        true
    }

    pub fn get_item_text(&self, index: usize, subitem: usize) -> Option<&str> {
        let item = self.items.get(index)?;
        if subitem == 0 {
            Some(item.text.as_str())
        } else {
            item.subitems.get(subitem - 1).map(|s| s.as_str())
        }
    }

    /// Sets state bits masked by `state_mask`. When `index < 0`, applies to all items
    /// (matching Win32 `LVM_SETITEMSTATE` with `wParam == -1`).
    pub fn set_item_state(&mut self, index: isize, state: u32, state_mask: u32) -> bool {
        if index < 0 {
            for item in &mut self.items {
                item.state = (item.state & !state_mask) | (state & state_mask);
            }
            return true;
        }
        let Some(item) = self.items.get_mut(index as usize) else {
            return false;
        };
        item.state = (item.state & !state_mask) | (state & state_mask);
        true
    }

    pub fn get_item_state(&self, index: usize, state_mask: u32) -> u32 {
        self.items
            .get(index)
            .map_or(0, |item| item.state & state_mask)
    }

    pub fn selected_count(&self) -> usize {
        self.items.iter().filter(|i| i.is_selected()).count()
    }

    pub fn selected_indices(&self) -> Vec<usize> {
        self.items
            .iter()
            .enumerate()
            .filter_map(|(idx, item)| item.is_selected().then_some(idx))
            .collect()
    }

    /// Searches forward after `start` (`-1` starts at index `0`) for an item matching `flags`.
    pub fn get_next_item(&self, start: isize, flags: u32) -> isize {
        let first = if start < 0 { 0 } else { (start + 1) as usize };
        for (idx, item) in self.items.iter().enumerate().skip(first) {
            let need_selected = (flags & LVNI_SELECTED) != 0;
            let need_focused = (flags & LVNI_FOCUSED) != 0;
            if (!need_selected || item.is_selected()) && (!need_focused || item.is_focused()) {
                return idx as isize;
            }
        }
        -1
    }

    pub fn set_image_list(&mut self, which: u32, handle: HImageList) -> HImageList {
        let slot = match which {
            LVSIL_NORMAL => &mut self.image_list_normal,
            LVSIL_SMALL => &mut self.image_list_small,
            LVSIL_STATE => &mut self.image_list_state,
            _ => return 0,
        };
        let prev = *slot;
        *slot = handle;
        prev
    }

    pub fn get_image_list(&self, which: u32) -> HImageList {
        match which {
            LVSIL_NORMAL => self.image_list_normal,
            LVSIL_SMALL => self.image_list_small,
            LVSIL_STATE => self.image_list_state,
            _ => 0,
        }
    }

    /// Handles scalar `LVM_*` messages that do not require pointer dereferencing.
    pub fn send_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            LVM_GETITEMCOUNT => self.items.len() as isize,
            LVM_DELETEITEM => isize::from(self.delete_item(wparam)),
            LVM_DELETEALLITEMS => {
                self.delete_all_items();
                1
            }
            LVM_DELETECOLUMN => isize::from(self.delete_column(wparam)),
            LVM_GETCOLUMNWIDTH => self.get_column_width(wparam) as isize,
            LVM_SETCOLUMNWIDTH => isize::from(self.set_column_width(wparam, lparam as i32)),
            LVM_GETNEXTITEM => self.get_next_item(wparam as isize, lparam as u32),
            LVM_GETITEMSTATE => self.get_item_state(wparam, lparam as u32) as isize,
            LVM_GETSELECTEDCOUNT => self.selected_count() as isize,
            LVM_SETITEMCOUNT => {
                self.items.reserve(wparam);
                1
            }
            LVM_SETVIEW => {
                if let Some(mode) = ListViewMode::from_lv_view(wparam as u32) {
                    self.view = mode;
                    1
                } else {
                    -1
                }
            }
            LVM_GETVIEW => self.view.to_lv_view() as isize,
            LVM_SETIMAGELIST => self.set_image_list(wparam as u32, lparam as HImageList) as isize,
            LVM_GETIMAGELIST => self.get_image_list(wparam as u32) as isize,
            _ => 0,
        }
    }
}

// -----------------------------------------------------------------------------
// TreeView (`SysTreeView32`)
// -----------------------------------------------------------------------------

/// Insertion position among a parent's children.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TreeInsertPosition {
    First,
    Last,
    Sort,
    After(HTreeItem),
}

impl TreeInsertPosition {
    pub fn from_handle(handle: HTreeItem) -> Self {
        match handle {
            TVI_FIRST => Self::First,
            TVI_LAST | 0 => Self::Last,
            TVI_SORT => Self::Sort,
            other => Self::After(other),
        }
    }
}

/// Single node inside a `TreeView`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeViewNode {
    pub handle: HTreeItem,
    pub parent: HTreeItem,
    pub text: String,
    pub image_index: i32,
    pub selected_image_index: i32,
    pub state: u32,
    pub lparam: isize,
    pub children: Vec<HTreeItem>,
}

impl TreeViewNode {
    pub fn is_expanded(&self) -> bool {
        (self.state & TVIS_EXPANDED) != 0
    }

    pub fn is_selected(&self) -> bool {
        (self.state & TVIS_SELECTED) != 0
    }
}

/// `SysTreeView32` hierarchical tree control.
#[derive(Debug, Clone)]
pub struct TreeView {
    next_handle: HTreeItem,
    roots: Vec<HTreeItem>,
    nodes: BTreeMap<HTreeItem, TreeViewNode>,
    selected: HTreeItem,
}

impl Default for TreeView {
    fn default() -> Self {
        Self {
            next_handle: 1,
            roots: Vec::new(),
            nodes: BTreeMap::new(),
            selected: 0,
        }
    }
}

impl TreeView {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert_item(
        &mut self,
        parent: HTreeItem,
        insert_after: TreeInsertPosition,
        text: impl Into<String>,
        lparam: isize,
    ) -> HTreeItem {
        let actual_parent = if parent == TVI_ROOT || parent == 0 || !self.nodes.contains_key(&parent)
        {
            0
        } else {
            parent
        };
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        let text = text.into();

        let node = TreeViewNode {
            handle,
            parent: actual_parent,
            text: text.clone(),
            image_index: 0,
            selected_image_index: 0,
            state: 0,
            lparam,
            children: Vec::new(),
        };
        self.nodes.insert(handle, node);

        // Compute insertion index before taking a mutable borrow of the sibling list.
        let siblings_snapshot: Vec<HTreeItem> = if actual_parent == 0 {
            self.roots.clone()
        } else {
            self.nodes[&actual_parent].children.clone()
        };
        let insert_idx = match insert_after {
            TreeInsertPosition::First => 0,
            TreeInsertPosition::Last => siblings_snapshot.len(),
            TreeInsertPosition::Sort => {
                let lower = text.to_ascii_lowercase();
                siblings_snapshot
                    .iter()
                    .position(|h| {
                        self.nodes
                            .get(h)
                            .is_some_and(|n| n.text.to_ascii_lowercase() > lower)
                    })
                    .unwrap_or(siblings_snapshot.len())
            }
            TreeInsertPosition::After(target) => siblings_snapshot
                .iter()
                .position(|&h| h == target)
                .map_or(siblings_snapshot.len(), |i| i + 1),
        };

        if actual_parent == 0 {
            self.roots.insert(insert_idx, handle);
        } else if let Some(parent_node) = self.nodes.get_mut(&actual_parent) {
            parent_node.children.insert(insert_idx, handle);
        }

        handle
    }

    pub fn get_item(&self, handle: HTreeItem) -> Option<&TreeViewNode> {
        self.nodes.get(&handle)
    }

    pub fn get_item_mut(&mut self, handle: HTreeItem) -> Option<&mut TreeViewNode> {
        self.nodes.get_mut(&handle)
    }

    pub fn set_item_text(&mut self, handle: HTreeItem, text: impl Into<String>) -> bool {
        if let Some(node) = self.nodes.get_mut(&handle) {
            node.text = text.into();
            true
        } else {
            false
        }
    }

    pub fn delete_item(&mut self, handle: HTreeItem) -> bool {
        if handle == TVI_ROOT || handle == 0 {
            self.roots.clear();
            self.nodes.clear();
            self.selected = 0;
            return true;
        }
        let Some(parent) = self.nodes.get(&handle).map(|n| n.parent) else {
            return false;
        };
        if parent == 0 {
            self.roots.retain(|&h| h != handle);
        } else if let Some(p) = self.nodes.get_mut(&parent) {
            p.children.retain(|&h| h != handle);
        }

        // Recursively collect and delete the entire subtree.
        let mut stack = vec![handle];
        while let Some(cur) = stack.pop() {
            if self.selected == cur {
                self.selected = 0;
            }
            if let Some(node) = self.nodes.remove(&cur) {
                stack.extend(node.children);
            }
        }
        true
    }

    pub fn expand(&mut self, handle: HTreeItem, action: u32) -> bool {
        let Some(node) = self.nodes.get_mut(&handle) else {
            return false;
        };
        match action & 0x000F {
            TVE_EXPAND => node.state |= TVIS_EXPANDED,
            TVE_COLLAPSE => node.state &= !TVIS_EXPANDED,
            TVE_TOGGLE => node.state ^= TVIS_EXPANDED,
            _ => return false,
        }
        true
    }

    pub fn select_item(&mut self, handle: HTreeItem) -> bool {
        if self.selected != 0
            && let Some(prev) = self.nodes.get_mut(&self.selected)
        {
            prev.state &= !TVIS_SELECTED;
        }
        if handle == 0 {
            self.selected = 0;
            return true;
        }
        let Some(node) = self.nodes.get_mut(&handle) else {
            self.selected = 0;
            return false;
        };
        node.state |= TVIS_SELECTED;
        self.selected = handle;
        true
    }

    pub fn selected(&self) -> HTreeItem {
        self.selected
    }

    pub fn count(&self) -> usize {
        self.nodes.len()
    }

    pub fn get_next_item(&self, flag: u32, handle: HTreeItem) -> HTreeItem {
        match flag {
            TVGN_ROOT => self.roots.first().copied().unwrap_or(0),
            TVGN_CARET => self.selected,
            TVGN_PARENT => self.nodes.get(&handle).map_or(0, |n| n.parent),
            TVGN_CHILD => self
                .nodes
                .get(&handle)
                .and_then(|n| n.children.first().copied())
                .unwrap_or(0),
            TVGN_NEXT => {
                let Some(node) = self.nodes.get(&handle) else {
                    return 0;
                };
                let siblings = if node.parent == 0 {
                    &self.roots
                } else {
                    match self.nodes.get(&node.parent) {
                        Some(p) => &p.children,
                        None => return 0,
                    }
                };
                siblings
                    .iter()
                    .position(|&h| h == handle)
                    .and_then(|i| siblings.get(i + 1).copied())
                    .unwrap_or(0)
            }
            TVGN_PREVIOUS => {
                let Some(node) = self.nodes.get(&handle) else {
                    return 0;
                };
                let siblings = if node.parent == 0 {
                    &self.roots
                } else {
                    match self.nodes.get(&node.parent) {
                        Some(p) => &p.children,
                        None => return 0,
                    }
                };
                siblings
                    .iter()
                    .position(|&h| h == handle)
                    .and_then(|i| i.checked_sub(1).and_then(|p| siblings.get(p).copied()))
                    .unwrap_or(0)
            }
            _ => 0,
        }
    }

    /// Returns visible nodes in pre-order traversal along with their nesting depth.
    pub fn visible_nodes(&self) -> Vec<(HTreeItem, usize)> {
        fn walk(
            tree: &TreeView,
            handles: &[HTreeItem],
            depth: usize,
            out: &mut Vec<(HTreeItem, usize)>,
        ) {
            for &h in handles {
                out.push((h, depth));
                if let Some(node) = tree.nodes.get(&h)
                    && node.is_expanded()
                {
                    walk(tree, &node.children, depth + 1, out);
                }
            }
        }
        let mut out = Vec::new();
        walk(self, &self.roots, 0, &mut out);
        out
    }

    pub fn send_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            TVM_DELETEITEM => isize::from(self.delete_item(lparam as HTreeItem)),
            TVM_EXPAND => isize::from(self.expand(lparam as HTreeItem, wparam as u32)),
            TVM_GETCOUNT => self.count() as isize,
            TVM_GETNEXTITEM => self.get_next_item(wparam as u32, lparam as HTreeItem) as isize,
            TVM_SELECTITEM => isize::from(self.select_item(lparam as HTreeItem)),
            _ => 0,
        }
    }
}

// -----------------------------------------------------------------------------
// TabControl (`SysTabControl32`)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabItem {
    pub text: String,
    pub image_index: i32,
    pub lparam: isize,
}

impl TabItem {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            image_index: -1,
            lparam: 0,
        }
    }
}

/// `SysTabControl32` tab strip control.
#[derive(Debug, Clone)]
pub struct TabControl {
    pub items: Vec<TabItem>,
    pub cur_sel: isize,
    pub cur_focus: isize,
    pub tab_height: i32,
}

impl Default for TabControl {
    fn default() -> Self {
        Self {
            items: Vec::new(),
            cur_sel: -1,
            cur_focus: -1,
            tab_height: 22,
        }
    }
}

impl TabControl {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert_item(&mut self, index: usize, item: TabItem) -> usize {
        let pos = index.min(self.items.len());
        self.items.insert(pos, item);
        if self.cur_sel < 0 {
            self.cur_sel = 0;
            self.cur_focus = 0;
        } else if (pos as isize) <= self.cur_sel {
            self.cur_sel += 1;
            self.cur_focus = self.cur_sel;
        }
        pos
    }

    pub fn set_item(&mut self, index: usize, item: TabItem) -> bool {
        if let Some(slot) = self.items.get_mut(index) {
            *slot = item;
            true
        } else {
            false
        }
    }

    pub fn delete_item(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        if self.items.is_empty() {
            self.cur_sel = -1;
            self.cur_focus = -1;
        } else if (index as isize) <= self.cur_sel {
            self.cur_sel = (self.cur_sel - 1).max(0);
            self.cur_focus = self.cur_sel;
        }
        true
    }

    pub fn delete_all_items(&mut self) {
        self.items.clear();
        self.cur_sel = -1;
        self.cur_focus = -1;
    }

    pub fn set_cur_sel(&mut self, index: isize) -> isize {
        let prev = self.cur_sel;
        if index >= 0 && (index as usize) < self.items.len() {
            self.cur_sel = index;
            self.cur_focus = index;
        } else if index == -1 {
            self.cur_sel = -1;
        }
        prev
    }

    pub fn get_item_rect(&self, index: usize) -> Option<ControlRect> {
        if index >= self.items.len() {
            return None;
        }
        let mut x = 2;
        for (i, item) in self.items.iter().enumerate() {
            let w = ((item.text.len() as i32) * 7 + 16).max(48);
            if i == index {
                return Some(ControlRect::new(x, 2, x + w, 2 + self.tab_height));
            }
            x += w;
        }
        None
    }

    /// Implements `TCM_ADJUSTRECT`: converts between window rect and display area rect.
    pub fn adjust_rect(&self, to_window: bool, rect: ControlRect) -> ControlRect {
        let header = self.tab_height + 4;
        if to_window {
            ControlRect::new(
                rect.left - 4,
                rect.top - header,
                rect.right + 4,
                rect.bottom + 4,
            )
        } else {
            ControlRect::new(
                rect.left + 4,
                rect.top + header,
                rect.right - 4,
                rect.bottom - 4,
            )
        }
    }

    pub fn send_message(&mut self, msg: u32, wparam: usize, _lparam: isize) -> isize {
        match msg {
            TCM_GETITEMCOUNT => self.items.len() as isize,
            TCM_DELETEITEM => isize::from(self.delete_item(wparam)),
            TCM_DELETEALLITEMS => {
                self.delete_all_items();
                1
            }
            TCM_GETCURSEL => self.cur_sel,
            TCM_SETCURSEL => self.set_cur_sel(wparam as isize),
            TCM_GETCURFOCUS => self.cur_focus,
            TCM_SETCURFOCUS => {
                if wparam < self.items.len() {
                    self.cur_focus = wparam as isize;
                }
                0
            }
            TCM_GETROWCOUNT => {
                if self.items.is_empty() {
                    0
                } else {
                    1
                }
            }
            _ => 0,
        }
    }
}

// -----------------------------------------------------------------------------
// Toolbar (`ToolbarWindow32`)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolbarButton {
    pub bitmap_index: i32,
    pub command_id: i32,
    pub state: u8,
    pub style: u8,
    pub text: String,
    pub data: usize,
}

impl ToolbarButton {
    pub fn new(command_id: i32, bitmap_index: i32, text: impl Into<String>) -> Self {
        Self {
            bitmap_index,
            command_id,
            state: TBSTATE_ENABLED,
            style: TBSTYLE_BUTTON,
            text: text.into(),
            data: 0,
        }
    }

    pub fn separator() -> Self {
        Self {
            bitmap_index: 8,
            command_id: 0,
            state: 0,
            style: TBSTYLE_SEP,
            text: String::new(),
            data: 0,
        }
    }
}

/// `ToolbarWindow32` common control.
#[derive(Debug, Clone)]
pub struct Toolbar {
    pub buttons: Vec<ToolbarButton>,
    pub button_width: i32,
    pub button_height: i32,
    pub bitmap_width: i32,
    pub bitmap_height: i32,
}

impl Default for Toolbar {
    fn default() -> Self {
        Self {
            buttons: Vec::new(),
            button_width: 24,
            button_height: 22,
            bitmap_width: 16,
            bitmap_height: 15,
        }
    }
}

impl Toolbar {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_buttons(&mut self, buttons: impl IntoIterator<Item = ToolbarButton>) {
        self.buttons.extend(buttons);
    }

    pub fn insert_button(&mut self, index: usize, button: ToolbarButton) -> bool {
        let pos = index.min(self.buttons.len());
        self.buttons.insert(pos, button);
        true
    }

    pub fn delete_button(&mut self, index: usize) -> bool {
        if index >= self.buttons.len() {
            return false;
        }
        self.buttons.remove(index);
        true
    }

    pub fn command_to_index(&self, command_id: i32) -> isize {
        self.buttons
            .iter()
            .position(|b| b.command_id == command_id)
            .map_or(-1, |i| i as isize)
    }

    fn set_flag(&mut self, command_id: i32, flag: u8, enable: bool) -> bool {
        let Some(btn) = self.buttons.iter_mut().find(|b| b.command_id == command_id) else {
            return false;
        };
        if enable {
            btn.state |= flag;
        } else {
            btn.state &= !flag;
        }
        true
    }

    fn has_flag(&self, command_id: i32, flag: u8) -> bool {
        self.buttons
            .iter()
            .find(|b| b.command_id == command_id)
            .is_some_and(|b| (b.state & flag) != 0)
    }

    pub fn get_item_rect(&self, index: usize) -> Option<ControlRect> {
        if index >= self.buttons.len() {
            return None;
        }
        let mut x = 0;
        for (i, btn) in self.buttons.iter().enumerate() {
            if (btn.state & TBSTATE_HIDDEN) != 0 {
                if i == index {
                    return Some(ControlRect::new(x, 0, x, self.button_height));
                }
                continue;
            }
            let w = if (btn.style & TBSTYLE_SEP) != 0 {
                btn.bitmap_index.max(6)
            } else {
                self.button_width
            };
            if i == index {
                return Some(ControlRect::new(x, 0, x + w, self.button_height));
            }
            x += w;
        }
        None
    }

    pub fn send_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        let cmd = wparam as i32;
        let low = (lparam & 0xFFFF) as u16;
        let high = ((lparam >> 16) & 0xFFFF) as u16;
        match msg {
            TB_ENABLEBUTTON => isize::from(self.set_flag(cmd, TBSTATE_ENABLED, low != 0)),
            TB_CHECKBUTTON => isize::from(self.set_flag(cmd, TBSTATE_CHECKED, low != 0)),
            TB_PRESSBUTTON => isize::from(self.set_flag(cmd, TBSTATE_PRESSED, low != 0)),
            TB_HIDEBUTTON => isize::from(self.set_flag(cmd, TBSTATE_HIDDEN, low != 0)),
            TB_ISBUTTONENABLED => isize::from(self.has_flag(cmd, TBSTATE_ENABLED)),
            TB_ISBUTTONCHECKED => isize::from(self.has_flag(cmd, TBSTATE_CHECKED)),
            TB_ISBUTTONPRESSED => isize::from(self.has_flag(cmd, TBSTATE_PRESSED)),
            TB_ISBUTTONHIDDEN => isize::from(self.has_flag(cmd, TBSTATE_HIDDEN)),
            TB_SETSTATE => {
                if let Some(btn) = self.buttons.iter_mut().find(|b| b.command_id == cmd) {
                    btn.state = low as u8;
                    1
                } else {
                    0
                }
            }
            TB_GETSTATE => self
                .buttons
                .iter()
                .find(|b| b.command_id == cmd)
                .map_or(-1, |b| b.state as isize),
            TB_DELETEBUTTON => isize::from(self.delete_button(wparam)),
            TB_BUTTONCOUNT => self.buttons.len() as isize,
            TB_COMMANDTOINDEX => self.command_to_index(cmd),
            TB_SETBUTTONSIZE => {
                self.button_width = low as i32;
                self.button_height = high as i32;
                1
            }
            TB_SETBITMAPSIZE => {
                self.bitmap_width = low as i32;
                self.bitmap_height = high as i32;
                1
            }
            _ => 0,
        }
    }
}

// -----------------------------------------------------------------------------
// StatusBar (`msctls_statusbar32`)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusBarPart {
    pub right_edge: i32,
    pub text: String,
    pub style: u32,
}

/// `msctls_statusbar32` status bar control.
#[derive(Debug, Clone)]
pub struct StatusBar {
    pub parts: Vec<StatusBarPart>,
    pub simple_mode: bool,
    pub simple_text: String,
    pub height: i32,
    pub total_width: i32,
}

impl Default for StatusBar {
    fn default() -> Self {
        Self {
            parts: vec![StatusBarPart {
                right_edge: -1,
                text: String::new(),
                style: 0,
            }],
            simple_mode: false,
            simple_text: String::new(),
            height: 22,
            total_width: 640,
        }
    }
}

impl StatusBar {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_parts(&mut self, right_edges: &[i32]) -> bool {
        if right_edges.is_empty() || right_edges.len() > 256 {
            return false;
        }
        let mut next = Vec::with_capacity(right_edges.len());
        for (i, &edge) in right_edges.iter().enumerate() {
            let prev_text = self
                .parts
                .get(i)
                .map(|p| p.text.clone())
                .unwrap_or_default();
            let prev_style = self.parts.get(i).map_or(0, |p| p.style);
            next.push(StatusBarPart {
                right_edge: edge,
                text: prev_text,
                style: prev_style,
            });
        }
        self.parts = next;
        true
    }

    pub fn get_parts(&self) -> Vec<i32> {
        self.parts.iter().map(|p| p.right_edge).collect()
    }

    pub fn set_text(&mut self, part_and_style: u32, text: impl Into<String>) -> bool {
        let part = part_and_style & 0xFF;
        let style = part_and_style & !0xFF;
        if part == SB_SIMPLEID {
            self.simple_text = text.into();
            return true;
        }
        let Some(slot) = self.parts.get_mut(part as usize) else {
            return false;
        };
        slot.text = text.into();
        slot.style = style;
        true
    }

    pub fn get_text(&self, part: u32) -> Option<&str> {
        if part == SB_SIMPLEID || self.simple_mode {
            return Some(self.simple_text.as_str());
        }
        self.parts.get(part as usize).map(|p| p.text.as_str())
    }

    pub fn get_rect(&self, part: usize) -> Option<ControlRect> {
        let slot = self.parts.get(part)?;
        let left = if part == 0 {
            0
        } else {
            self.parts[part - 1].right_edge.max(0)
        };
        let right = if slot.right_edge < 0 {
            self.total_width
        } else {
            slot.right_edge
        };
        Some(ControlRect::new(left, 0, right, self.height))
    }

    pub fn send_message(&mut self, msg: u32, wparam: usize, _lparam: isize) -> isize {
        match msg {
            SB_GETPARTS => self.parts.len() as isize,
            SB_SIMPLE => {
                self.simple_mode = wparam != 0;
                1
            }
            SB_GETTEXTLENGTHA | SB_GETTEXTLENGTHW => self
                .get_text((wparam & 0xFF) as u32)
                .map_or(0, |t| t.len() as isize),
            _ => 0,
        }
    }
}

// -----------------------------------------------------------------------------
// ProgressBar (`msctls_progress32`)
// -----------------------------------------------------------------------------

/// `msctls_progress32` progress bar control.
#[derive(Debug, Clone)]
pub struct ProgressBar {
    pub min: i32,
    pub max: i32,
    pub pos: i32,
    pub step: i32,
    pub marquee: bool,
    pub marquee_interval_ms: u32,
    pub bar_color: Option<ColorRef>,
}

impl Default for ProgressBar {
    fn default() -> Self {
        Self {
            min: 0,
            max: 100,
            pos: 0,
            step: 10,
            marquee: false,
            marquee_interval_ms: 30,
            bar_color: None,
        }
    }
}

impl ProgressBar {
    pub fn new(min: i32, max: i32) -> Self {
        Self {
            min,
            max: max.max(min),
            pos: min,
            ..Self::default()
        }
    }

    pub fn set_range(&mut self, min: i32, max: i32) -> (i32, i32) {
        let prev = (self.min, self.max);
        self.min = min;
        self.max = max.max(min);
        self.pos = self.pos.clamp(self.min, self.max);
        prev
    }

    pub fn set_pos(&mut self, pos: i32) -> i32 {
        let prev = self.pos;
        self.pos = pos.clamp(self.min, self.max);
        prev
    }

    pub fn delta_pos(&mut self, delta: i32) -> i32 {
        let prev = self.pos;
        self.pos = self.pos.saturating_add(delta).clamp(self.min, self.max);
        prev
    }

    pub fn set_step(&mut self, step: i32) -> i32 {
        let prev = self.step;
        self.step = step;
        prev
    }

    /// Advances by `step`, wrapping around to `min` when exceeding `max` (Win32 `PBM_STEPIT`).
    pub fn step_it(&mut self) -> i32 {
        let prev = self.pos;
        let span = (self.max as i64) - (self.min as i64);
        if span <= 0 {
            self.pos = self.min;
            return prev;
        }
        let next = (self.pos as i64) + (self.step as i64);
        if next > self.max as i64 {
            let wrapped = self.min as i64 + ((next - self.min as i64) % (span + 1));
            self.pos = wrapped as i32;
        } else if next < self.min as i64 {
            self.pos = self.min;
        } else {
            self.pos = next as i32;
        }
        prev
    }

    pub fn send_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            PBM_SETRANGE => {
                let min = (lparam & 0xFFFF) as u16 as i32;
                let max = ((lparam >> 16) & 0xFFFF) as u16 as i32;
                let (old_min, old_max) = self.set_range(min, max);
                (((old_max & 0xFFFF) << 16) | (old_min & 0xFFFF)) as isize
            }
            PBM_SETRANGE32 => {
                let (old_min, old_max) = self.set_range(wparam as i32, lparam as i32);
                (((old_max & 0xFFFF) << 16) | (old_min & 0xFFFF)) as isize
            }
            PBM_SETPOS => self.set_pos(wparam as i32) as isize,
            PBM_DELTAPOS => self.delta_pos(wparam as i32) as isize,
            PBM_SETSTEP => self.set_step(wparam as i32) as isize,
            PBM_STEPIT => self.step_it() as isize,
            PBM_GETPOS => self.pos as isize,
            PBM_GETRANGE => {
                if wparam != 0 {
                    self.min as isize
                } else {
                    self.max as isize
                }
            }
            PBM_GETSTEP => self.step as isize,
            PBM_SETBARCOLOR => {
                let prev = self.bar_color.unwrap_or(0xFF00_0000);
                self.bar_color = Some(lparam as ColorRef);
                prev as isize
            }
            PBM_SETMARQUEE => {
                self.marquee = wparam != 0;
                if lparam > 0 {
                    self.marquee_interval_ms = lparam as u32;
                }
                1
            }
            _ => 0,
        }
    }
}

// -----------------------------------------------------------------------------
// TrackBar (`msctls_trackbar32`)
// -----------------------------------------------------------------------------

/// `msctls_trackbar32` slider control.
#[derive(Debug, Clone)]
pub struct TrackBar {
    pub min: i32,
    pub max: i32,
    pub pos: i32,
    pub line_size: i32,
    pub page_size: i32,
    pub tic_freq: i32,
    pub sel_start: i32,
    pub sel_end: i32,
}

impl Default for TrackBar {
    fn default() -> Self {
        Self {
            min: 0,
            max: 100,
            pos: 0,
            line_size: 1,
            page_size: 10,
            tic_freq: 1,
            sel_start: 0,
            sel_end: 0,
        }
    }
}

impl TrackBar {
    pub fn new(min: i32, max: i32) -> Self {
        Self {
            min,
            max: max.max(min),
            pos: min,
            ..Self::default()
        }
    }

    pub fn set_range(&mut self, min: i32, max: i32) {
        self.min = min;
        self.max = max.max(min);
        self.pos = self.pos.clamp(self.min, self.max);
    }

    pub fn set_pos(&mut self, pos: i32) {
        self.pos = pos.clamp(self.min, self.max);
    }

    pub fn send_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            TBM_GETPOS => self.pos as isize,
            TBM_GETRANGEMIN => self.min as isize,
            TBM_GETRANGEMAX => self.max as isize,
            TBM_SETPOS => {
                self.set_pos(lparam as i32);
                0
            }
            TBM_SETRANGE => {
                let min = (lparam & 0xFFFF) as i16 as i32;
                let max = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.set_range(min, max);
                0
            }
            TBM_SETRANGEMIN => {
                self.min = lparam as i32;
                if self.max < self.min {
                    self.max = self.min;
                }
                self.pos = self.pos.clamp(self.min, self.max);
                0
            }
            TBM_SETRANGEMAX => {
                self.max = lparam as i32;
                if self.min > self.max {
                    self.min = self.max;
                }
                self.pos = self.pos.clamp(self.min, self.max);
                0
            }
            TBM_SETSEL => {
                self.sel_start = ((lparam & 0xFFFF) as i16 as i32).clamp(self.min, self.max);
                self.sel_end = (((lparam >> 16) & 0xFFFF) as i16 as i32).clamp(self.min, self.max);
                0
            }
            TBM_GETSELSTART => self.sel_start as isize,
            TBM_GETSELEND => self.sel_end as isize,
            TBM_SETTICFREQ => {
                self.tic_freq = (wparam as i32).max(1);
                0
            }
            TBM_SETPAGESIZE => {
                let prev = self.page_size;
                self.page_size = lparam as i32;
                prev as isize
            }
            TBM_GETPAGESIZE => self.page_size as isize,
            TBM_SETLINESIZE => {
                let prev = self.line_size;
                self.line_size = lparam as i32;
                prev as isize
            }
            TBM_GETLINESIZE => self.line_size as isize,
            _ => 0,
        }
    }
}

// -----------------------------------------------------------------------------
// ImageList (`ImageList_Create` / `Add` / `GetImageCount`)
// -----------------------------------------------------------------------------

/// Single icon/bitmap frame stored inside an `ImageList`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageEntry {
    pub rgba: Vec<u8>,
    pub mask: Vec<u8>,
}

/// Win32 `HIMAGELIST` image strip container.
#[derive(Debug, Clone)]
pub struct ImageList {
    pub cx: i32,
    pub cy: i32,
    pub flags: u32,
    pub grow: usize,
    pub bk_color: ColorRef,
    images: Vec<ImageEntry>,
}

impl ImageList {
    pub fn create(cx: i32, cy: i32, flags: u32, initial: usize, grow: usize) -> Option<Self> {
        if cx <= 0 || cy <= 0 {
            return None;
        }
        Some(Self {
            cx,
            cy,
            flags,
            grow: grow.max(1),
            bk_color: 0xFFFF_FFFF, // CLR_NONE
            images: Vec::with_capacity(initial),
        })
    }

    pub fn add(&mut self, rgba: Vec<u8>, mask: Vec<u8>) -> i32 {
        let idx = self.images.len() as i32;
        self.images.push(ImageEntry { rgba, mask });
        idx
    }

    pub fn replace(&mut self, index: usize, rgba: Vec<u8>, mask: Vec<u8>) -> bool {
        let Some(slot) = self.images.get_mut(index) else {
            return false;
        };
        *slot = ImageEntry { rgba, mask };
        true
    }

    pub fn remove(&mut self, index: i32) -> bool {
        if index < 0 {
            self.images.clear();
            return true;
        }
        let idx = index as usize;
        if idx >= self.images.len() {
            return false;
        }
        self.images.remove(idx);
        true
    }

    pub fn get_count(&self) -> usize {
        self.images.len()
    }

    pub fn get_image(&self, index: usize) -> Option<&ImageEntry> {
        self.images.get(index)
    }

    pub fn get_icon_size(&self) -> (i32, i32) {
        (self.cx, self.cy)
    }
}

/// Handle table for `ImageList_Create` / `ImageList_Destroy` / `ImageList_Add` / `ImageList_GetImageCount`.
#[derive(Debug, Clone)]
pub struct ImageListManager {
    next_handle: HImageList,
    lists: BTreeMap<HImageList, ImageList>,
}

impl Default for ImageListManager {
    fn default() -> Self {
        Self {
            next_handle: 0x0010_0001,
            lists: BTreeMap::new(),
        }
    }
}

impl ImageListManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create(&mut self, cx: i32, cy: i32, flags: u32, initial: usize, grow: usize) -> HImageList {
        let Some(list) = ImageList::create(cx, cy, flags, initial, grow) else {
            return 0;
        };
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.lists.insert(handle, list);
        handle
    }

    pub fn destroy(&mut self, handle: HImageList) -> bool {
        self.lists.remove(&handle).is_some()
    }

    pub fn add(&mut self, handle: HImageList, rgba: Vec<u8>, mask: Vec<u8>) -> i32 {
        self.lists
            .get_mut(&handle)
            .map_or(-1, |list| list.add(rgba, mask))
    }

    pub fn get_count(&self, handle: HImageList) -> usize {
        self.lists.get(&handle).map_or(0, ImageList::get_count)
    }

    pub fn get(&self, handle: HImageList) -> Option<&ImageList> {
        self.lists.get(&handle)
    }

    pub fn get_mut(&mut self, handle: HImageList) -> Option<&mut ImageList> {
        self.lists.get_mut(&handle)
    }
}

// -----------------------------------------------------------------------------
// PropertySheet (`PROPSHEETHEADER` / `PROPSHEETPAGE` state machine)
// -----------------------------------------------------------------------------

/// Rust representation of Win32 `PROPSHEETPAGE`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PropSheetPage {
    pub handle: HPropSheetPage,
    pub flags: u32,
    pub resource_id: u32,
    pub title: String,
    pub lparam: isize,
}

impl PropSheetPage {
    pub fn new(handle: HPropSheetPage, resource_id: u32, title: impl Into<String>) -> Self {
        Self {
            handle,
            flags: PSP_USETITLE,
            resource_id,
            title: title.into(),
            lparam: 0,
        }
    }
}

/// Rust representation of Win32 `PROPSHEETHEADER`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PropSheetHeader {
    pub flags: u32,
    pub hwnd_parent: Hwnd,
    pub caption: String,
    pub start_page: usize,
    pub pages: Vec<PropSheetPage>,
}

impl PropSheetHeader {
    pub fn new(caption: impl Into<String>, pages: Vec<PropSheetPage>) -> Self {
        Self {
            flags: 0,
            hwnd_parent: 0,
            caption: caption.into(),
            start_page: 0,
            pages,
        }
    }

    pub fn is_wizard(&self) -> bool {
        (self.flags & (PSH_WIZARD | PSH_WIZARD97 | PSH_WIZARD97_IE4 | PSH_AEROWIZARD)) != 0
    }
}

/// Runtime state for a single page inside a `PropertySheet`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PropSheetPageState {
    pub page: PropSheetPage,
    pub initialized: bool,
    pub visible: bool,
}

/// Frame buttons controlled by a `PropertySheet`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropSheetButton {
    Ok,
    Cancel,
    Apply,
    Help,
    Back,
    Next,
    Finish,
}

/// Action returned by a page handler for a `PSN_*` notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropSheetAction {
    /// `0`: accept the transition / apply / cancel.
    Allow,
    /// `-1` or non-zero: veto the transition / apply / cancel.
    Veto,
    /// Positive dialog resource ID: redirect activation to the matching page.
    JumpToResource(u32),
}

/// Recorded notification sent to a page during state machine transitions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PropSheetEvent {
    pub page_index: usize,
    pub page_handle: HPropSheetPage,
    pub code: i32,
    pub lparam: isize,
}

/// Final result of a closed `PropertySheet`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropSheetResult {
    /// Cancel (`0`).
    Cancelled,
    /// OK or Finish (`1`).
    Ok,
    /// OK/Finish with `PSM_RESTARTWINDOWS` (`2`).
    RestartWindows,
    /// OK/Finish with `PSM_REBOOTSYSTEM` (`3`).
    RebootSystem,
}

impl PropSheetResult {
    pub const fn to_win32_code(self) -> isize {
        match self {
            Self::Cancelled => 0,
            Self::Ok => 1,
            Self::RestartWindows => 2,
            Self::RebootSystem => 3,
        }
    }
}

/// `comctl32` PropertySheet state machine supporting tabbed sheets and wizards.
#[derive(Debug, Clone)]
pub struct PropertySheet {
    pub flags: u32,
    pub caption: String,
    pub wizard: bool,
    pub pages: Vec<PropSheetPageState>,
    pub current_page: Option<usize>,
    pub dirty_pages: BTreeSet<HPropSheetPage>,
    pub apply_enabled: bool,
    pub ok_enabled: bool,
    pub cancel_label: String,
    pub back_enabled: bool,
    pub next_enabled: bool,
    pub next_visible: bool,
    pub finish_enabled: bool,
    pub finish_visible: bool,
    pub restart_level: u8,
    pub result: Option<PropSheetResult>,
    pub events: Vec<PropSheetEvent>,
}

impl PropertySheet {
    /// Creates a property sheet and activates its starting page.
    pub fn create(header: PropSheetHeader) -> Option<Self> {
        if header.pages.is_empty() {
            return None;
        }
        let wizard = header.is_wizard();
        let start = header.start_page.min(header.pages.len() - 1);
        let mut caption = header.caption;
        if wizard && caption.is_empty() {
            caption = header.pages[start].title.clone();
        } else if !wizard && (header.flags & PSH_PROPTITLE) != 0 {
            caption = format!("{caption} Properties");
        }
        let has_always_finish = (header.flags & PSH_WIZARDHASFINISH) != 0;
        let pages = header
            .pages
            .into_iter()
            .map(|page| PropSheetPageState {
                page,
                initialized: false,
                visible: false,
            })
            .collect();

        let mut sheet = Self {
            flags: header.flags,
            caption,
            wizard,
            pages,
            current_page: None,
            dirty_pages: BTreeSet::new(),
            apply_enabled: false,
            ok_enabled: true,
            cancel_label: "Cancel".to_string(),
            back_enabled: false,
            next_enabled: true,
            next_visible: true,
            finish_enabled: has_always_finish,
            finish_visible: has_always_finish,
            restart_level: 0,
            result: None,
            events: Vec::new(),
        };
        sheet.activate_with(start, 1, |_, _| PropSheetAction::Allow);
        Some(sheet)
    }

    pub fn is_closed(&self) -> bool {
        self.result.is_some()
    }

    fn emit_notify<F>(&mut self, page_index: usize, code: i32, lparam: isize, handler: &mut F) -> PropSheetAction
    where
        F: FnMut(&PropSheetPage, i32) -> PropSheetAction,
    {
        let page = self.pages[page_index].page.clone();
        self.events.push(PropSheetEvent {
            page_index,
            page_handle: page.handle,
            code,
            lparam,
        });
        handler(&page, code)
    }

    /// Activates `target_index`, walking in `dir` (`1` or `-1`) if `PSN_SETACTIVE` skips a page.
    pub fn activate_with<F>(&mut self, target_index: usize, dir: isize, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetPage, i32) -> PropSheetAction,
    {
        if self.is_closed() || self.pages.is_empty() {
            return false;
        }
        let mut idx = target_index as isize;
        let max_steps = self.pages.len() * 2;
        for _ in 0..max_steps {
            if idx < 0 || (idx as usize) >= self.pages.len() {
                return false;
            }
            let u = idx as usize;
            self.pages[u].initialized = true;
            match self.emit_notify(u, PSN_SETACTIVE, 0, &mut handler) {
                PropSheetAction::Allow => {
                    if let Some(old) = self.current_page
                        && let Some(prev) = self.pages.get_mut(old)
                    {
                        prev.visible = false;
                    }
                    self.pages[u].visible = true;
                    self.current_page = Some(u);
                    return true;
                }
                PropSheetAction::Veto => {
                    idx += dir;
                }
                PropSheetAction::JumpToResource(res_id) => {
                    if let Some(found) = self.pages.iter().position(|p| p.page.resource_id == res_id)
                        && found != u
                    {
                        idx = found as isize;
                    } else {
                        idx += dir;
                    }
                }
            }
        }
        false
    }

    /// Switches tabs (sends `PSN_KILLACTIVE` to current page, then `PSN_SETACTIVE` to target).
    pub fn select_tab<F>(&mut self, target_index: usize, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetPage, i32) -> PropSheetAction,
    {
        if self.is_closed() || target_index >= self.pages.len() {
            return false;
        }
        if self.current_page == Some(target_index) {
            return true;
        }
        if let Some(cur) = self.current_page
            && self.emit_notify(cur, PSN_KILLACTIVE, 0, &mut handler) != PropSheetAction::Allow
        {
            return false;
        }
        self.activate_with(target_index, 1, handler)
    }

    /// Marks a page as changed (`PSM_CHANGED`), enabling the Apply button.
    pub fn mark_changed(&mut self, page_handle: HPropSheetPage) {
        self.dirty_pages.insert(page_handle);
        if (self.flags & PSH_NOAPPLYNOW) == 0 {
            self.apply_enabled = true;
        }
    }

    /// Clears a page's dirty state (`PSM_UNCHANGED`), disabling Apply if no pages remain dirty.
    pub fn mark_unchanged(&mut self, page_handle: HPropSheetPage) {
        self.dirty_pages.remove(&page_handle);
        if self.dirty_pages.is_empty() {
            self.apply_enabled = false;
        }
    }

    /// Runs `PSN_KILLACTIVE` on the active page and `PSN_APPLY` on every initialized page.
    pub fn apply<F>(&mut self, closing: bool, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetPage, i32) -> PropSheetAction,
    {
        if self.is_closed() {
            return false;
        }
        if let Some(cur) = self.current_page
            && self.emit_notify(cur, PSN_KILLACTIVE, 0, &mut handler) != PropSheetAction::Allow
        {
            return false;
        }
        let lparam = isize::from(closing);
        for idx in 0..self.pages.len() {
            if !self.pages[idx].initialized {
                continue;
            }
            if self.emit_notify(idx, PSN_APPLY, lparam, &mut handler) != PropSheetAction::Allow {
                return false;
            }
        }
        self.dirty_pages.clear();
        self.apply_enabled = false;
        true
    }

    fn finish_with(&mut self, ok: bool) {
        self.result = Some(if !ok {
            PropSheetResult::Cancelled
        } else {
            match self.restart_level {
                3 => PropSheetResult::RebootSystem,
                2 => PropSheetResult::RestartWindows,
                _ => PropSheetResult::Ok,
            }
        });
    }

    /// Handles a click on OK, Apply, Cancel, Help, Back, Next, or Finish.
    pub fn press_button<F>(&mut self, button: PropSheetButton, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetPage, i32) -> PropSheetAction,
    {
        if self.is_closed() {
            return false;
        }
        match button {
            PropSheetButton::Ok => {
                if self.apply(true, handler) {
                    self.finish_with(true);
                    true
                } else {
                    false
                }
            }
            PropSheetButton::Apply => self.apply(false, handler),
            PropSheetButton::Cancel => {
                if let Some(cur) = self.current_page
                    && self.emit_notify(cur, PSN_QUERYCANCEL, 0, &mut handler)
                        != PropSheetAction::Allow
                {
                    return false;
                }
                for idx in 0..self.pages.len() {
                    if self.pages[idx].initialized {
                        self.emit_notify(idx, PSN_RESET, 0, &mut handler);
                    }
                }
                self.finish_with(false);
                true
            }
            PropSheetButton::Help => {
                if let Some(cur) = self.current_page {
                    self.emit_notify(cur, PSN_HELP, 0, &mut handler);
                    true
                } else {
                    false
                }
            }
            PropSheetButton::Back => self.wizard_step(PSN_WIZBACK, -1, handler),
            PropSheetButton::Next => self.wizard_step(PSN_WIZNEXT, 1, handler),
            PropSheetButton::Finish => {
                if let Some(cur) = self.current_page
                    && self.emit_notify(cur, PSN_WIZFINISH, 0, &mut handler)
                        != PropSheetAction::Allow
                {
                    return false;
                }
                self.finish_with(true);
                true
            }
        }
    }

    fn wizard_step<F>(&mut self, code: i32, dir: isize, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetPage, i32) -> PropSheetAction,
    {
        let Some(cur) = self.current_page else {
            return false;
        };
        let target = match self.emit_notify(cur, code, 0, &mut handler) {
            PropSheetAction::Veto => return false,
            PropSheetAction::JumpToResource(res_id) => self
                .pages
                .iter()
                .position(|p| p.page.resource_id == res_id)
                .map(|i| i as isize)
                .unwrap_or(cur as isize + dir),
            PropSheetAction::Allow => cur as isize + dir,
        };
        if target < 0 || (target as usize) >= self.pages.len() {
            return false;
        }
        self.activate_with(target as usize, dir, handler)
    }

    /// Updates Back / Next / Finish visibility and enabled state (`PSM_SETWIZBUTTONS`).
    pub fn set_wiz_buttons(&mut self, flags: u32) {
        self.back_enabled = (flags & PSWIZB_BACK) != 0;
        let wants_finish = (flags & (PSWIZB_FINISH | PSWIZB_DISABLEDFINISH)) != 0;
        let always = (self.flags & PSH_WIZARDHASFINISH) != 0;
        self.next_visible = always || !wants_finish;
        self.next_enabled = (flags & PSWIZB_NEXT) != 0;
        self.finish_visible = always || wants_finish;
        self.finish_enabled = if always {
            (flags & PSWIZB_DISABLEDFINISH) == 0
        } else {
            (flags & PSWIZB_FINISH) != 0
        };
    }

    /// `PSM_CANCELTOCLOSE`: changes Cancel to Close and disables OK.
    pub fn cancel_to_close(&mut self) {
        self.cancel_label = "Close".to_string();
        self.ok_enabled = false;
    }

    pub fn restart_windows(&mut self) {
        self.restart_level = self.restart_level.max(2);
    }

    pub fn reboot_system(&mut self) {
        self.restart_level = 3;
    }

    pub fn add_page(&mut self, page: PropSheetPage) {
        self.pages.push(PropSheetPageState {
            page,
            initialized: false,
            visible: false,
        });
    }

    pub fn remove_page(&mut self, index: usize) -> bool {
        if index >= self.pages.len() {
            return false;
        }
        let removed = self.pages.remove(index);
        self.dirty_pages.remove(&removed.page.handle);
        if self.dirty_pages.is_empty() {
            self.apply_enabled = false;
        }
        if let Some(cur) = self.current_page {
            if index == cur {
                self.current_page = None;
                if !self.pages.is_empty() {
                    let next = index.min(self.pages.len() - 1);
                    self.activate_with(next, 1, |_, _| PropSheetAction::Allow);
                }
            } else if index < cur {
                self.current_page = Some(cur - 1);
            }
        }
        true
    }
}

// -----------------------------------------------------------------------------
// CommonControls Registry
// -----------------------------------------------------------------------------

/// Top-level `comctl32.dll` registry owning controls, image lists, and property sheets.
#[derive(Debug, Default)]
pub struct CommonControls {
    pub initialized_classes: u32,
    pub list_views: BTreeMap<Hwnd, ListView>,
    pub tree_views: BTreeMap<Hwnd, TreeView>,
    pub tab_controls: BTreeMap<Hwnd, TabControl>,
    pub toolbars: BTreeMap<Hwnd, Toolbar>,
    pub status_bars: BTreeMap<Hwnd, StatusBar>,
    pub progress_bars: BTreeMap<Hwnd, ProgressBar>,
    pub track_bars: BTreeMap<Hwnd, TrackBar>,
    pub image_lists: ImageListManager,
    pub property_sheets: BTreeMap<Hwnd, PropertySheet>,
}

impl CommonControls {
    pub fn new() -> Self {
        Self::default()
    }

    /// Implements `InitCommonControlsEx`.
    pub fn init_common_controls_ex(&mut self, icc_flags: u32) -> bool {
        self.initialized_classes |= icc_flags;
        true
    }

    pub fn destroy_control(&mut self, hwnd: Hwnd) {
        self.list_views.remove(&hwnd);
        self.tree_views.remove(&hwnd);
        self.tab_controls.remove(&hwnd);
        self.toolbars.remove(&hwnd);
        self.status_bars.remove(&hwnd);
        self.progress_bars.remove(&hwnd);
        self.track_bars.remove(&hwnd);
        self.property_sheets.remove(&hwnd);
    }
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_view_columns_items_subitems_selection_and_views() {
        let mut lv = ListView::new(ListViewMode::Report);
        assert_eq!(lv.insert_column(0, ListViewColumn::new("Name", 150)), 0);
        assert_eq!(lv.insert_column(1, ListViewColumn::new("Size", 80)), 1);
        assert_eq!(lv.send_message(LVM_GETCOLUMNWIDTH, 0, 0), 150);
        assert_eq!(lv.send_message(LVM_SETCOLUMNWIDTH, 1, 95), 1);
        assert_eq!(lv.get_column_width(1), 95);

        let r0 = lv.insert_item(0, ListViewItem::new("readme.txt"));
        let r1 = lv.insert_item(1, ListViewItem::new("kernel32.dll"));
        assert!(lv.set_item_text(r0, 1, "4 KB"));
        assert!(lv.set_item_text(r1, 1, "980 KB"));
        assert_eq!(lv.get_item_text(r0, 0), Some("readme.txt"));
        assert_eq!(lv.get_item_text(r0, 1), Some("4 KB"));
        assert_eq!(lv.send_message(LVM_GETITEMCOUNT, 0, 0), 2);

        lv.set_item_state(r1 as isize, LVIS_SELECTED | LVIS_FOCUSED, LVIS_SELECTED | LVIS_FOCUSED);
        assert_eq!(lv.send_message(LVM_GETSELECTEDCOUNT, 0, 0), 1);
        assert_eq!(lv.send_message(LVM_GETNEXTITEM, usize::MAX, LVNI_SELECTED as isize), 1);
        assert_eq!(lv.selected_indices(), vec![1]);

        assert_eq!(lv.send_message(LVM_SETVIEW, LV_VIEW_ICON as usize, 0), 1);
        assert_eq!(lv.send_message(LVM_GETVIEW, 0, 0), LV_VIEW_ICON as isize);
        assert_eq!(lv.send_message(LVM_DELETEALLITEMS, 0, 0), 1);
        assert_eq!(lv.item_count(), 0);
    }

    #[test]
    fn tree_view_hierarchy_expand_collapse_and_delete() {
        let mut tv = TreeView::new();
        let root = tv.insert_item(TVI_ROOT, TreeInsertPosition::Last, "Desktop", 1);
        let c_b = tv.insert_item(root, TreeInsertPosition::Sort, "Documents", 2);
        let c_a = tv.insert_item(root, TreeInsertPosition::Sort, "Computer", 3);
        let leaf = tv.insert_item(c_a, TreeInsertPosition::Last, "Local Disk (C:)", 4);

        assert_eq!(tv.send_message(TVM_GETCOUNT, 0, 0), 4);
        assert_eq!(tv.send_message(TVM_GETNEXTITEM, TVGN_ROOT as usize, 0), root as isize);
        assert_eq!(
            tv.send_message(TVM_GETNEXTITEM, TVGN_CHILD as usize, root as isize),
            c_a as isize
        );
        assert_eq!(
            tv.send_message(TVM_GETNEXTITEM, TVGN_NEXT as usize, c_a as isize),
            c_b as isize
        );
        assert_eq!(
            tv.send_message(TVM_GETNEXTITEM, TVGN_PARENT as usize, leaf as isize),
            c_a as isize
        );

        // Collapsed by default: only root is visible.
        assert_eq!(tv.visible_nodes(), vec![(root, 0)]);
        assert_eq!(tv.send_message(TVM_EXPAND, TVE_EXPAND as usize, root as isize), 1);
        assert_eq!(tv.visible_nodes(), vec![(root, 0), (c_a, 1), (c_b, 1)]);
        assert_eq!(tv.send_message(TVM_EXPAND, TVE_TOGGLE as usize, c_a as isize), 1);
        assert_eq!(
            tv.visible_nodes(),
            vec![(root, 0), (c_a, 1), (leaf, 2), (c_b, 1)]
        );

        assert_eq!(tv.send_message(TVM_SELECTITEM, 0, leaf as isize), 1);
        assert_eq!(tv.send_message(TVM_GETNEXTITEM, TVGN_CARET as usize, 0), leaf as isize);

        // Deleting c_a removes both c_a and leaf, clearing selection.
        assert_eq!(tv.send_message(TVM_DELETEITEM, 0, c_a as isize), 1);
        assert_eq!(tv.count(), 2);
        assert_eq!(tv.selected(), 0);
    }

    #[test]
    fn tab_control_operations_and_rect_adjustment() {
        let mut tc = TabControl::new();
        tc.insert_item(0, TabItem::new("General"));
        tc.insert_item(1, TabItem::new("Details"));
        tc.insert_item(2, TabItem::new("Security"));
        assert_eq!(tc.send_message(TCM_GETITEMCOUNT, 0, 0), 3);
        assert_eq!(tc.send_message(TCM_GETCURSEL, 0, 0), 0);
        assert_eq!(tc.send_message(TCM_SETCURSEL, 2, 0), 0);
        assert_eq!(tc.send_message(TCM_GETCURSEL, 0, 0), 2);
        assert!(tc.get_item_rect(1).is_some());

        let win_rect = ControlRect::new(0, 0, 300, 200);
        let client = tc.adjust_rect(false, win_rect);
        assert_eq!(tc.adjust_rect(true, client), win_rect);

        assert_eq!(tc.send_message(TCM_DELETEITEM, 2, 0), 1);
        assert_eq!(tc.cur_sel, 1);
    }

    #[test]
    fn toolbar_buttons_state_and_layout() {
        let mut tb = Toolbar::new();
        tb.add_buttons([
            ToolbarButton::new(100, 0, "New"),
            ToolbarButton::separator(),
            ToolbarButton::new(101, 1, "Save"),
        ]);
        assert_eq!(tb.send_message(TB_BUTTONCOUNT, 0, 0), 3);
        assert_eq!(tb.send_message(TB_COMMANDTOINDEX, 101, 0), 2);
        assert_eq!(tb.send_message(TB_ISBUTTONENABLED, 101, 0), 1);
        assert_eq!(tb.send_message(TB_ENABLEBUTTON, 101, 0), 1);
        assert_eq!(tb.send_message(TB_ISBUTTONENABLED, 101, 0), 0);
        assert_eq!(tb.send_message(TB_CHECKBUTTON, 100, 1), 1);
        assert_eq!(tb.send_message(TB_ISBUTTONCHECKED, 100, 0), 1);

        let r0 = tb.get_item_rect(0).unwrap();
        let r2 = tb.get_item_rect(2).unwrap();
        assert_eq!(r0.width(), 24);
        assert!(r2.left > r0.right);
    }

    #[test]
    fn status_bar_parts_and_simple_mode() {
        let mut sb = StatusBar::new();
        assert!(sb.set_parts(&[120, 260, -1]));
        assert_eq!(sb.send_message(SB_GETPARTS, 0, 0), 3);
        assert!(sb.set_text(0, "Ready"));
        assert!(sb.set_text(1, "Ln 12, Col 4"));
        assert!(sb.set_text(SB_SIMPLEID, "Menu help"));
        assert_eq!(sb.get_text(0), Some("Ready"));
        assert_eq!(sb.send_message(SB_SIMPLE, 1, 0), 1);
        assert_eq!(sb.get_text(0), Some("Menu help"));
        assert_eq!(sb.get_rect(2), Some(ControlRect::new(260, 0, 640, 22)));
    }

    #[test]
    fn progress_bar_and_track_bar_messages() {
        let mut pb = ProgressBar::default();
        pb.send_message(PBM_SETRANGE32, 0, 50);
        pb.send_message(PBM_SETSTEP, 20, 0);
        assert_eq!(pb.send_message(PBM_STEPIT, 0, 0), 0);
        assert_eq!(pb.send_message(PBM_GETPOS, 0, 0), 20);
        pb.send_message(PBM_STEPIT, 0, 0);
        assert_eq!(pb.pos, 40);
        pb.send_message(PBM_STEPIT, 0, 0);
        assert_eq!(pb.pos, 9); // wrapped past 50

        let mut tb = TrackBar::new(-10, 10);
        tb.send_message(TBM_SETPOS, 1, 25);
        assert_eq!(tb.send_message(TBM_GETPOS, 0, 0), 10);
        tb.send_message(TBM_SETPAGESIZE, 0, 5);
        assert_eq!(tb.send_message(TBM_GETPAGESIZE, 0, 0), 5);
        tb.send_message(TBM_SETSEL, 1, ((-5i16 as u16) as isize) | (((5i16 as u16) as isize) << 16));
        assert_eq!(tb.send_message(TBM_GETSELSTART, 0, 0), -5);
        assert_eq!(tb.send_message(TBM_GETSELEND, 0, 0), 5);
    }

    #[test]
    fn image_list_lifecycle() {
        let mut mgr = ImageListManager::new();
        let h = mgr.create(16, 16, 0, 4, 4);
        assert_ne!(h, 0);
        let idx0 = mgr.add(h, vec![255; 16 * 16 * 4], vec![0; 32]);
        let idx1 = mgr.add(h, vec![128; 16 * 16 * 4], vec![0; 32]);
        assert_eq!((idx0, idx1), (0, 1));
        assert_eq!(mgr.get_count(h), 2);
        assert!(mgr.destroy(h));
        assert_eq!(mgr.get_count(h), 0);
    }

    #[test]
    fn property_sheet_tabbed_apply_ok_and_cancel() {
        let mut header = PropSheetHeader::new(
            "Display",
            vec![
                PropSheetPage::new(100, 1, "Themes"),
                PropSheetPage::new(200, 2, "Desktop"),
            ],
        );
        header.flags = PSH_PROPTITLE;
        let mut sheet = PropertySheet::create(header).unwrap();
        assert_eq!(sheet.caption, "Display Properties");
        assert_eq!(sheet.current_page, Some(0));
        assert!(!sheet.apply_enabled);

        sheet.mark_changed(100);
        assert!(sheet.apply_enabled);

        // Veto tab switch from page 0.
        assert!(!sheet.select_tab(1, |_, code| {
            if code == PSN_KILLACTIVE {
                PropSheetAction::Veto
            } else {
                PropSheetAction::Allow
            }
        }));
        assert_eq!(sheet.current_page, Some(0));

        // Allow tab switch, then Apply, then OK with restart.
        assert!(sheet.select_tab(1, |_, _| PropSheetAction::Allow));
        assert_eq!(sheet.current_page, Some(1));
        assert!(sheet.press_button(PropSheetButton::Apply, |_, _| PropSheetAction::Allow));
        assert!(!sheet.apply_enabled);

        sheet.restart_windows();
        assert!(sheet.press_button(PropSheetButton::Ok, |_, _| PropSheetAction::Allow));
        assert_eq!(sheet.result, Some(PropSheetResult::RestartWindows));
        assert_eq!(sheet.result.unwrap().to_win32_code(), 2);
    }

    #[test]
    fn property_sheet_wizard_flow() {
        let mut header = PropSheetHeader::new(
            "",
            vec![
                PropSheetPage::new(1, 10, "Welcome"),
                PropSheetPage::new(2, 20, "Options"),
                PropSheetPage::new(3, 30, "Complete"),
            ],
        );
        header.flags = PSH_WIZARD;
        let mut wiz = PropertySheet::create(header).unwrap();
        assert!(wiz.wizard);
        assert_eq!(wiz.caption, "Welcome");

        // Jump directly from page 10 to page 30 on Next.
        assert!(wiz.press_button(PropSheetButton::Next, |_, code| {
            if code == PSN_WIZNEXT {
                PropSheetAction::JumpToResource(30)
            } else {
                PropSheetAction::Allow
            }
        }));
        assert_eq!(wiz.current_page, Some(2));

        wiz.set_wiz_buttons(PSWIZB_BACK | PSWIZB_FINISH);
        assert!(wiz.back_enabled);
        assert!(!wiz.next_visible);
        assert!(wiz.finish_visible && wiz.finish_enabled);

        assert!(wiz.press_button(PropSheetButton::Finish, |_, _| PropSheetAction::Allow));
        assert_eq!(wiz.result, Some(PropSheetResult::Ok));
    }
}
