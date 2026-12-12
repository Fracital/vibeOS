//! Zero-dependency 1:1 Rust rewrite of Win32 `comctl32.dll` v5.82 & v6.0
//! common controls used by `explorer.exe`, Task Manager, Regedit, Control Panel,
//! and Win32 desktop applications.
//!
//! Submodules:
//! - [`imagelist_toolbar`]: `ImageList` (RGBA32 alpha/blend/mask/overlay blitting),
//!   `ToolbarWindow32`, `ReBarWindow32`, `msctls_statusbar32`, `msctls_progress32`.
//! - [`listview_treeview`]: `SysHeader32`, `SysListView32` (with O(1) virtual
//!   `LVS_OWNERDATA` 100k+ row support and O(1) arithmetic hit-testing in all 5 views),
//!   `SysTreeView32`, `SysTabControl32`, `tooltips_class32`, `InitCommonControlsEx`,
//!   and `TaskDialogIndirect`.

#![forbid(unsafe_code)]

pub mod imagelist_toolbar;
pub mod listview_treeview;

use std::collections::{BTreeMap, BTreeSet};

pub use imagelist_toolbar::{
    BTNS_SHOWTEXT, BTNS_WHOLEDROPDOWN, CLR_DEFAULT, CLR_NONE, HImageList, ILC_COLOR, ILC_COLOR4,
    ILC_COLOR8, ILC_COLOR16, ILC_COLOR24, ILC_COLOR32, ILC_COLORDDB, ILC_MASK, ILC_MIRROR,
    ILC_PERITEMMIRROR, ILD_ASYNC, ILD_BLEND, ILD_BLEND25, ILD_BLEND50, ILD_DPISCALE, ILD_FOCUS,
    ILD_IMAGE, ILD_MASK, ILD_NORMAL, ILD_OVERLAYMASK, ILD_PRESERVEALPHA, ILD_ROP, ILD_SCALE,
    ILD_SELECTED, ILD_TRANSPARENT, ImageEntry, ImageList, ImageListTable, PBM_DELTAPOS, PBM_GETPOS,
    PBM_GETRANGE, PBM_GETSTATE, PBM_GETSTEP, PBM_SETBARCOLOR, PBM_SETMARQUEE, PBM_SETPOS,
    PBM_SETRANGE, PBM_SETRANGE32, PBM_SETSTATE, PBM_SETSTEP, PBM_STEPIT, PBS_MARQUEE, PBS_SMOOTH,
    PBS_SMOOTHREVERSE, PBS_VERTICAL, PBST_ERROR, PBST_NORMAL, PBST_PAUSED, Point, ProgressBar32,
    RB_DELETEBAND, RB_GETBANDCOUNT, RB_GETBARHEIGHT, RB_GETRECT, RB_GETROWCOUNT, RB_GETROWHEIGHT,
    RB_HITTEST, RB_IDTOINDEX, RB_INSERTBANDW, RB_SETBANDINFOW, RB_SHOWBAND, RBBS_BREAK,
    RBBS_CHILDEDGE, RBBS_FIXEDBMP, RBBS_FIXEDSIZE, RBBS_GRIPPERALWAYS, RBBS_HIDDEN, RBBS_HIDETITLE,
    RBBS_NOGRIPPER, RBBS_NOVERT, RBBS_USECHEVRON, RBBS_VARIABLEHEIGHT, RBBIM_BACKGROUND,
    RBBIM_CHILD, RBBIM_CHILDSIZE, RBBIM_COLORS, RBBIM_HEADERSIZE, RBBIM_ID, RBBIM_IDEALSIZE,
    RBBIM_IMAGE, RBBIM_LPARAM, RBBIM_SIZE, RBBIM_STYLE, RBBIM_TEXT, RBHT_CAPTION, RBHT_CHEVRON,
    RBHT_CLIENT, RBHT_GRABBER, RBHT_NOWHERE, RBS_AUTOSIZE, RBS_BANDBORDERS, RBS_DBLCLKTOGGLE,
    RBS_FIXEDORDER, RBS_TOOLTIPS, RBS_VARHEIGHT, RBS_VERTICALGRIPPER, ReBarBandInfo,
    ReBarHitTestInfo, ReBarWindow32, Rect, Rgba32, RgbaSurface, SB_GETBORDERS, SB_GETPARTS,
    SB_GETRECT, SB_GETTEXTW, SB_ISSIMPLE, SB_SETMINHEIGHT, SB_SETPARTS, SB_SETTEXTW, SB_SIMPLE,
    SB_SIMPLEID, SBT_NOBORDERS, SBT_NOTABPARSING, SBT_OWNERDRAW, SBT_POPOUT, SBT_RTLREADING, Size,
    StatusBar32, TB_ADDBUTTONSW, TB_AUTOSIZE, TB_BUTTONCOUNT, TB_BUTTONSTRUCTSIZE, TB_CHECKBUTTON,
    TB_COMMANDTOINDEX, TB_DELETEBUTTON, TB_ENABLEBUTTON, TB_GETIMAGELIST, TB_GETITEMRECT,
    TB_GETSTATE, TB_HIDEBUTTON, TB_HITTEST, TB_INDETERMINATE, TB_ISBUTTONCHECKED,
    TB_ISBUTTONENABLED, TB_PRESSBUTTON, TB_SETBITMAPSIZE, TB_SETBUTTONSIZE,
    TB_SETDISABLEDIMAGELIST, TB_SETHOTIMAGELIST, TB_SETIMAGELIST, TB_SETSTATE, TBSTATE_CHECKED,
    TBSTATE_ELLIPSES, TBSTATE_ENABLED, TBSTATE_HIDDEN, TBSTATE_INDETERMINATE, TBSTATE_MARKED,
    TBSTATE_PRESSED, TBSTATE_WRAP, TBSTYLE_AUTOSIZE, TBSTYLE_BUTTON, TBSTYLE_CHECK,
    TBSTYLE_CHECKGROUP, TBSTYLE_DROPDOWN, TBSTYLE_FLAT, TBSTYLE_GROUP, TBSTYLE_LIST, TBSTYLE_SEP,
    TBSTYLE_TOOLTIPS, TBSTYLE_TRANSPARENT, TBSTYLE_WRAPABLE, TbButton, ToolbarWindow32, WM_USER,
    index_to_overlay_mask,
};

pub use listview_treeview::{
    HDF_CENTER, HDF_LEFT, HDF_RIGHT, HDF_SORTDOWN, HDF_SORTUP, HDF_STRING, HDI_FORMAT, HDI_IMAGE,
    HDI_LPARAM, HDI_ORDER, HDI_TEXT, HDI_WIDTH, HDM_DELETEITEM, HDM_FIRST, HDM_GETITEMCOUNT,
    HDM_GETITEMRECT, HDM_GETITEMW, HDM_HITTEST, HDM_INSERTITEMW, HDM_LAYOUT, HDM_SETITEMW,
    HHT_NOWHERE, HHT_ONDIVIDER, HHT_ONDIVOPEN, HHT_ONHEADER, HTreeItem, HeaderHitTestInfo,
    HeaderItem, ICC_ANIMATE_CLASS, ICC_BAR_CLASSES, ICC_COOL_CLASSES, ICC_DATE_CLASSES,
    ICC_HOTKEY_CLASS, ICC_INTERNET_CLASSES, ICC_LINK_CLASS, ICC_LISTVIEW_CLASSES,
    ICC_NATIVEFNTCTL_CLASS, ICC_PAGESCROLLER_CLASS, ICC_PROGRESS_CLASS, ICC_STANDARD_CLASSES,
    ICC_TAB_CLASSES, ICC_TREEVIEW_CLASSES, ICC_UPDOWN_CLASS, ICC_USEREX_CLASSES, ICC_WIN95_CLASSES,
    IDCANCEL, IDCLOSE, IDNO, IDOK, IDRETRY, IDYES, InitCommonControlsEx, LV_VIEW_DETAILS,
    LV_VIEW_ICON, LV_VIEW_LIST, LV_VIEW_SMALLICON, LV_VIEW_TILE, LVCF_FMT, LVCF_SUBITEM, LVCF_TEXT,
    LVCF_WIDTH, LVHT_BELOW, LVHT_NOWHERE, LVHT_ONITEM, LVHT_ONITEMICON, LVHT_ONITEMLABEL,
    LVHT_ONITEMSTATEICON, LVHT_TOLEFT, LVHT_TORIGHT, LVIF_IMAGE, LVIF_PARAM, LVIF_STATE, LVIF_TEXT,
    LVIS_CUT, LVIS_DROPHILITED, LVIS_FOCUSED, LVIS_SELECTED, LVIS_STATEIMAGEMASK,
    LVM_DELETEALLITEMS, LVM_DELETECOLUMN, LVM_DELETEITEM, LVM_ENSUREVISIBLE, LVM_FIRST,
    LVM_GETCOLUMNW, LVM_GETCOUNTPERPAGE, LVM_GETHEADER, LVM_GETITEMCOUNT, LVM_GETITEMSTATE,
    LVM_GETITEMW, LVM_GETTOPINDEX, LVM_GETVIEW, LVM_HITTEST, LVM_INSERTCOLUMNW, LVM_INSERTITEMW,
    LVM_SETCOLUMNW, LVM_SETITEMCOUNT, LVM_SETITEMSTATE, LVM_SETITEMW, LVM_SETVIEW, LVM_SORTITEMS,
    LVS_ICON, LVS_LIST, LVS_NOCOLUMNHEADER, LVS_OWNERDATA, LVS_REPORT, LVS_SHOWSELALWAYS,
    LVS_SINGLESEL, LVS_SMALLICON, LVS_TYPEMASK, LvColumn, LvHitTestInfo, LvItem, SysHeader32,
    SysListView32, SysTabControl32, SysTreeView32, TCHT_NOWHERE, TCHT_ONITEM, TCHT_ONITEMICON,
    TCHT_ONITEMLABEL, TCM_ADJUSTRECT, TCM_DELETEALLITEMS, TCM_DELETEITEM, TCM_FIRST,
    TCM_GETCURSEL, TCM_GETITEMCOUNT, TCM_GETITEMRECT, TCM_GETITEMW, TCM_HITTEST, TCM_INSERTITEMW,
    TCM_SETCURSEL, TCM_SETITEMW, TDCBF_CANCEL_BUTTON, TDCBF_CLOSE_BUTTON, TDCBF_NO_BUTTON,
    TDCBF_OK_BUTTON, TDCBF_RETRY_BUTTON, TDCBF_YES_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION,
    TDF_ENABLE_HYPERLINKS, TDF_EXPAND_FOOTER_AREA, TDF_EXPANDED_BY_DEFAULT,
    TDF_SHOW_MARQUEE_PROGRESS_BAR, TDF_SHOW_PROGRESS_BAR, TDF_USE_COMMAND_LINKS,
    TDF_VERIFICATION_FLAG_CHECKED, TDN_BUTTON_CLICKED, TDN_CREATED, TDN_DESTROYED,
    TDN_DIALOG_CONSTRUCTED, TDN_EXPANDO_BUTTON_CLICKED, TDN_HELP, TDN_HYPERLINK_CLICKED,
    TDN_NAVIGATED, TDN_RADIO_BUTTON_CLICKED, TDN_TIMER, TDN_VERIFICATION_CLICKED, TTF_ABSOLUTE,
    TTF_CENTERTIP, TTF_IDISHWND, TTF_SUBCLASS, TTF_TRACK, TTM_ACTIVATE, TTM_ADDTOOLW, TTM_DELTOOLW,
    TTM_SETDELAYTIME, TTM_TRACKACTIVATE, TTM_TRACKPOSITION, TTM_UPDATETIPTEXTW, TV_FIRST,
    TVE_COLLAPSE, TVE_COLLAPSERESET, TVE_EXPAND, TVE_TOGGLE, TVGN_CARET, TVGN_CHILD,
    TVGN_DROPHILITE, TVGN_FIRSTVISIBLE, TVGN_NEXT, TVGN_NEXTVISIBLE, TVGN_PARENT, TVGN_PREVIOUS,
    TVGN_PREVIOUSVISIBLE, TVGN_ROOT, TVHT_ABOVE, TVHT_BELOW, TVHT_NOWHERE, TVHT_ONITEMBUTTON,
    TVHT_ONITEMICON, TVHT_ONITEMINDENT, TVHT_ONITEMLABEL, TVHT_ONITEMRIGHT, TVI_FIRST, TVI_LAST,
    TVI_ROOT, TVI_SORT, TVIS_EXPANDED, TVIS_EXPANDEDONCE, TVIS_SELECTED, TVM_DELETEITEM,
    TVM_ENSUREVISIBLE, TVM_EXPAND, TVM_GETCOUNT, TVM_GETITEMRECT, TVM_GETITEMW, TVM_GETNEXTITEM,
    TVM_HITTEST, TVM_INSERTITEMW, TVM_SELECTITEM, TVM_SETITEMW, TaskDialogButton, TaskDialogConfig,
    TaskDialogEvent, TaskDialogResult, TcHitTestInfo, TcItem, ToolInfo, ToolTip32, TreeNode,
    TvHitTestInfo, TvInsertStruct, init_common_controls_ex, task_dialog_indirect,
};

/// Unified `comctl32.dll` host managing registered common control classes,
/// `HIMAGELIST` tables, and live control instances by `HWND`.
#[derive(Debug, Default)]
pub struct ComCtlHost {
    next_hwnd: u32,
    registered_flags: u32,
    registered_classes: BTreeSet<&'static str>,
    pub image_lists: ImageListTable,
    pub toolbars: BTreeMap<u32, ToolbarWindow32>,
    pub rebars: BTreeMap<u32, ReBarWindow32>,
    pub status_bars: BTreeMap<u32, StatusBar32>,
    pub progress_bars: BTreeMap<u32, ProgressBar32>,
    pub list_views: BTreeMap<u32, SysListView32>,
    pub tree_views: BTreeMap<u32, SysTreeView32>,
    pub tab_controls: BTreeMap<u32, SysTabControl32>,
    pub tooltips: BTreeMap<u32, ToolTip32>,
}

impl ComCtlHost {
    pub fn new() -> Self {
        Self {
            next_hwnd: 0x0001_0000,
            registered_flags: 0,
            registered_classes: BTreeSet::new(),
            image_lists: ImageListTable::new(),
            toolbars: BTreeMap::new(),
            rebars: BTreeMap::new(),
            status_bars: BTreeMap::new(),
            progress_bars: BTreeMap::new(),
            list_views: BTreeMap::new(),
            tree_views: BTreeMap::new(),
            tab_controls: BTreeMap::new(),
            tooltips: BTreeMap::new(),
        }
    }

    fn alloc_hwnd(&mut self) -> u32 {
        let hwnd = self.next_hwnd;
        self.next_hwnd = self.next_hwnd.wrapping_add(0x10).max(0x0001_0000);
        hwnd
    }

    /// `InitCommonControlsEx`.
    pub fn init_common_controls_ex(&mut self, icc_flags: u32) -> usize {
        self.registered_flags |= icc_flags;
        let classes = init_common_controls_ex(InitCommonControlsEx { icc_flags });
        for cls in classes {
            self.registered_classes.insert(cls);
        }
        self.registered_classes.len()
    }

    pub fn is_class_registered(&self, class_name: &str) -> bool {
        self.registered_classes.contains(class_name)
    }

    pub const fn registered_flags(&self) -> u32 {
        self.registered_flags
    }

    pub fn create_toolbar(&mut self, style: u32, width: i32) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.toolbars.insert(hwnd, ToolbarWindow32::new(style, width));
        hwnd
    }

    pub fn create_rebar(&mut self, style: u32, width: i32) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.rebars.insert(hwnd, ReBarWindow32::new(style, width));
        hwnd
    }

    pub fn create_status_bar(&mut self, width: i32, height: i32) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.status_bars
            .insert(hwnd, StatusBar32::new(width, height));
        hwnd
    }

    pub fn create_progress_bar(&mut self, style: u32) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.progress_bars.insert(hwnd, ProgressBar32::new(style));
        hwnd
    }

    pub fn create_list_view(&mut self, style: u32, width: i32, height: i32) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.list_views
            .insert(hwnd, SysListView32::new(style, width, height));
        hwnd
    }

    pub fn create_tree_view(&mut self, width: i32, height: i32) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.tree_views
            .insert(hwnd, SysTreeView32::new(width, height));
        hwnd
    }

    pub fn create_tab_control(&mut self, width: i32, height: i32) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.tab_controls
            .insert(hwnd, SysTabControl32::new(width, height));
        hwnd
    }

    pub fn create_tooltip(&mut self) -> u32 {
        let hwnd = self.alloc_hwnd();
        self.tooltips.insert(hwnd, ToolTip32::new());
        hwnd
    }

    /// Destroy any control registered under `hwnd`.
    pub fn destroy_control(&mut self, hwnd: u32) -> bool {
        self.toolbars.remove(&hwnd).is_some()
            || self.rebars.remove(&hwnd).is_some()
            || self.status_bars.remove(&hwnd).is_some()
            || self.progress_bars.remove(&hwnd).is_some()
            || self.list_views.remove(&hwnd).is_some()
            || self.tree_views.remove(&hwnd).is_some()
            || self.tab_controls.remove(&hwnd).is_some()
            || self.tooltips.remove(&hwnd).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn virtual_listview_50k_rows_o1_hittest_and_views() {
        let mut lv = SysListView32::new(LVS_REPORT | LVS_OWNERDATA, 600, 422);
        lv.insert_column(0, LvColumn::new("Name", 240, 0));
        lv.insert_column(1, LvColumn::new("Size", 100, 1));
        lv.insert_column(2, LvColumn::new("Type", 160, 2));

        assert_eq!(lv.header.get_item_count(), 3);
        assert_eq!(lv.get_column(1).unwrap().text, "Size");
        assert_eq!(lv.get_count_per_page(), 20); // (422 - 22) / 20 = 20

        // O(1) virtual count for 50,000 rows without per-item allocation.
        assert!(lv.set_item_count(50_000));
        assert_eq!(lv.get_item_count(), 50_000);

        // Ensure row 42,123 is visible, then hit-test directly on it.
        assert!(lv.ensure_visible(42_123, false));
        let top = lv.get_top_index();
        assert!(top <= 42_123 && 42_123 < top + lv.get_count_per_page());

        let row_offset = (42_123 - top) as i32;
        let y = lv.header.height + row_offset * lv.row_height() + 5;
        let hit_icon = lv.hit_test(Point::new(8, y));
        assert_eq!(hit_icon.item, 42_123);
        assert_eq!(hit_icon.sub_item, 0);
        assert_eq!(hit_icon.flags, LVHT_ONITEMICON);

        let hit_col2 = lv.hit_test(Point::new(260, y));
        assert_eq!(hit_col2.item, 42_123);
        assert_eq!(hit_col2.sub_item, 1);
        assert_eq!(hit_col2.flags, LVHT_ONITEMLABEL);

        // Sparse selection and focus on virtual rows.
        assert!(lv.set_item_state(42_123, LVIS_SELECTED | LVIS_FOCUSED, LVIS_SELECTED | LVIS_FOCUSED));
        assert_eq!(
            lv.get_item_state(42_123, LVIS_SELECTED | LVIS_FOCUSED),
            LVIS_SELECTED | LVIS_FOCUSED
        );
        assert_eq!(lv.get_item_state(100, LVIS_SELECTED), 0);

        // O(1) arithmetic hit-test in Icon, SmallIcon, List, and Tile views.
        assert!(lv.set_view(LV_VIEW_ICON)); // 600 / 75 = 8 cols
        let icon_hit = lv.hit_test(Point::new(75 * 3 + 10, 75 * 2 + 10));
        assert_eq!(icon_hit.item, 2 * 8 + 3);
        assert_eq!(icon_hit.flags, LVHT_ONITEMICON);

        assert!(lv.set_view(LV_VIEW_SMALLICON)); // 600 / 120 = 5 cols
        let small_hit = lv.hit_test(Point::new(120 * 4 + 30, 20 * 5 + 4));
        assert_eq!(small_hit.item, 5 * 5 + 4);
        assert_eq!(small_hit.flags, LVHT_ONITEMLABEL);

        assert!(lv.set_view(LV_VIEW_LIST)); // 422 / 20 = 21 rows per col
        let list_hit = lv.hit_test(Point::new(150 * 2 + 25, 20 * 7 + 3));
        assert_eq!(list_hit.item, 2 * 21 + 7);
        assert_eq!(list_hit.flags, LVHT_ONITEMLABEL);

        assert!(lv.set_view(LV_VIEW_TILE)); // 600 / 220 = 2 cols
        let tile_hit = lv.hit_test(Point::new(220 + 50, 48 * 3 + 12));
        assert_eq!(tile_hit.item, 3 * 2 + 1);
        assert_eq!(tile_hit.flags, LVHT_ONITEMLABEL);

        // Standard (non-virtual) insert, set subitem, and LVM_SORTITEMS.
        let mut std_lv = SysListView32::new(LVS_REPORT, 400, 200);
        let mut a = LvItem::new(0, "zebra.exe");
        a.lparam = 30;
        let mut b = LvItem::new(1, "alpha.dll");
        b.lparam = 10;
        let mut c = LvItem::new(2, "mid.sys");
        c.lparam = 20;
        std_lv.insert_item(a).unwrap();
        std_lv.insert_item(b).unwrap();
        std_lv.insert_item(c).unwrap();

        let mut sub = LvItem::new(1, "128 KB");
        sub.sub_item = 1;
        assert!(std_lv.set_item(&sub));
        assert_eq!(std_lv.get_item_text(1, 1), Some("128 KB"));

        assert!(std_lv.sort_items(|x, y| x.cmp(&y)));
        assert_eq!(std_lv.get_item_text(0, 0), Some("alpha.dll"));
        assert_eq!(std_lv.get_item_text(1, 0), Some("mid.sys"));
        assert_eq!(std_lv.get_item_text(2, 0), Some("zebra.exe"));
    }

    #[test]
    fn treeview_navigation_expand_hittest_and_subtree_delete() {
        let mut tv = SysTreeView32::new(260, 200);
        let root = tv
            .insert_item(TvInsertStruct::new(TVI_ROOT, TVI_LAST, "Computer"))
            .unwrap();
        let hklm = tv
            .insert_item(TvInsertStruct::new(root, TVI_SORT, "HKEY_LOCAL_MACHINE"))
            .unwrap();
        let hkcu = tv
            .insert_item(TvInsertStruct::new(root, TVI_SORT, "HKEY_CURRENT_USER"))
            .unwrap();
        let sw = tv
            .insert_item(TvInsertStruct::new(hklm, TVI_LAST, "SOFTWARE"))
            .unwrap();
        let ms = tv
            .insert_item(TvInsertStruct::new(sw, TVI_LAST, "Microsoft"))
            .unwrap();

        assert_eq!(tv.get_count(), 5);
        assert_eq!(tv.get_next_item(TVGN_ROOT, None), Some(root));
        // TVI_SORT placed HKEY_CURRENT_USER before HKEY_LOCAL_MACHINE.
        assert_eq!(tv.get_next_item(TVGN_CHILD, Some(root)), Some(hkcu));
        assert_eq!(tv.get_next_item(TVGN_NEXT, Some(hkcu)), Some(hklm));
        assert_eq!(tv.get_next_item(TVGN_PARENT, Some(sw)), Some(hklm));

        // EnsureVisible on deep leaf expands all ancestors.
        assert!(tv.ensure_visible(ms));
        assert_eq!(tv.get_next_item(TVGN_NEXTVISIBLE, Some(root)), Some(hkcu));
        assert_eq!(tv.get_next_item(TVGN_NEXTVISIBLE, Some(hkcu)), Some(hklm));
        assert_eq!(tv.get_next_item(TVGN_NEXTVISIBLE, Some(hklm)), Some(sw));
        assert_eq!(tv.get_next_item(TVGN_NEXTVISIBLE, Some(sw)), Some(ms));

        assert!(tv.select_item(TVGN_CARET, Some(sw)));
        assert_eq!(tv.get_next_item(TVGN_CARET, None), Some(sw));

        // Hit-test button on root (row 0) and label on SOFTWARE (row 3, depth 2).
        let hit_btn = tv.hit_test(Point::new(8, 6));
        assert_eq!(hit_btn.item, Some(root));
        assert_eq!(hit_btn.flags, TVHT_ONITEMBUTTON);

        let hit_lbl = tv.hit_test(Point::new(2 * tv.indent + tv.indent + 24, 3 * tv.item_height + 4));
        assert_eq!(hit_lbl.item, Some(sw));
        assert_eq!(hit_lbl.flags, TVHT_ONITEMLABEL);

        // Toggle collapse hides children from visible traversal.
        assert!(tv.expand(hklm, TVE_TOGGLE));
        assert_eq!(tv.get_next_item(TVGN_NEXTVISIBLE, Some(hklm)), None);

        // Deleting HKEY_LOCAL_MACHINE removes SOFTWARE and Microsoft too.
        assert!(tv.delete_item(hklm));
        assert_eq!(tv.get_count(), 2);
        assert_eq!(tv.get_next_item(TVGN_CARET, None), None);
    }

    #[test]
    fn toolbar_and_rebar_explorer_bands() {
        let mut tb = ToolbarWindow32::new(TBSTYLE_FLAT | TBSTYLE_LIST, 400);
        assert_eq!(tb.set_image_list(Some(1)), None);
        assert_eq!(tb.get_image_list(), Some(1));

        let mut b_back = TbButton::button(0, 100, "Back");
        b_back.style = TBSTYLE_BUTTON | TBSTYLE_AUTOSIZE | BTNS_SHOWTEXT;
        let sep = TbButton::separator(10);
        let mut b_icons = TbButton::button(1, 200, "Icons");
        b_icons.style = TBSTYLE_CHECKGROUP;
        let mut b_details = TbButton::button(2, 201, "Details");
        b_details.style = TBSTYLE_CHECKGROUP;

        assert!(tb.add_buttons(&[b_back, sep, b_icons, b_details]));
        assert_eq!(tb.button_count(), 4);
        let bounds = tb.autosize();
        assert!(bounds.height() >= 26);

        // Check radio-group exclusivity and enable/disable.
        assert!(tb.check_button(200, true));
        assert_ne!(tb.get_state(200) as u8 & TBSTATE_CHECKED, 0);
        assert!(tb.check_button(201, true));
        assert_eq!(tb.get_state(200) as u8 & TBSTATE_CHECKED, 0);
        assert_ne!(tb.get_state(201) as u8 & TBSTATE_CHECKED, 0);

        assert!(tb.enable_button(100, false));
        assert_eq!(tb.get_state(100) as u8 & TBSTATE_ENABLED, 0);

        // Hit-test button 0 and separator at index 1.
        let r0 = tb.get_item_rect(0).unwrap();
        let r1 = tb.get_item_rect(1).unwrap();
        assert_eq!(tb.hit_test(Point::new(r0.left + 4, r0.top + 4)), 0);
        assert_eq!(tb.hit_test(Point::new(r1.left + 2, r1.top + 4)), -2);

        // ReBar with Explorer Menu, Quick Launch, and Address bands.
        let mut rb = ReBarWindow32::new(RBS_VARHEIGHT | RBS_BANDBORDERS, 800);
        let menu_band = ReBarBandInfo {
            style: RBBS_GRIPPERALWAYS | RBBS_HIDETITLE,
            cy_min_child: 22,
            cx: 260,
            id: 1,
            ..Default::default()
        };
        let quick_launch = ReBarBandInfo {
            style: RBBS_GRIPPERALWAYS | RBBS_USECHEVRON,
            text: "Quick Launch".to_string(),
            cy_min_child: 24,
            cx: 180,
            cx_ideal: 300,
            id: 2,
            ..Default::default()
        };
        let address_band = ReBarBandInfo {
            style: RBBS_BREAK | RBBS_GRIPPERALWAYS,
            text: "Address".to_string(),
            cy_min_child: 26,
            cx: 800,
            id: 3,
            ..Default::default()
        };
        assert!(rb.insert_band(-1, menu_band));
        assert!(rb.insert_band(-1, quick_launch));
        assert!(rb.insert_band(-1, address_band));

        assert_eq!(rb.get_band_count(), 3);
        assert_eq!(rb.get_row_count(), 2);
        // Row 0 height 24 + border 2 + Row 1 height 26 = 52.
        assert_eq!(rb.get_bar_height(), 52);

        // Hit-test gripper on band 0 and caption on Address band (band 2).
        let ht_grip = rb.hit_test(Point::new(3, 10));
        assert_eq!(ht_grip.band, 0);
        assert_eq!(ht_grip.flags, RBHT_GRABBER);

        let addr_rect = rb.get_band_rect(2).unwrap();
        let ht_addr_cap = rb.hit_test(Point::new(addr_rect.left + 15, addr_rect.top + 8));
        assert_eq!(ht_addr_cap.band, 2);
        assert_eq!(ht_addr_cap.flags, RBHT_CAPTION);

        // Hide Address band and verify row count collapses to 1.
        assert!(rb.show_band(2, false));
        assert_eq!(rb.get_row_count(), 1);
        assert_eq!(rb.get_bar_height(), 24);
    }

    #[test]
    fn imagelist_draw_ex_rgba32_alpha_blend_mask_and_overlay() {
        let mut table = ImageListTable::new();
        let himl = table
            .image_list_create(4, 4, ILC_COLOR32 | ILC_MASK, 2, 2)
            .unwrap();
        assert_eq!(table.image_list_get_icon_size(himl), Some((4, 4)));

        // Image 0: 4x4 semi-transparent red (alpha=128) with pixel (0,0) masked out.
        let img0 = vec![Rgba32::new(200, 0, 0, 128); 16];
        let mut mask0 = vec![0u8; 16];
        mask0[0] = 1; // transparent via AND mask
        assert_eq!(table.image_list_add(himl, &img0, Some(&mask0)), Some(0));

        // Image 1 (overlay): solid green pixel at (3,3), transparent elsewhere.
        let mut img1 = vec![Rgba32::TRANSPARENT; 16];
        img1[15] = Rgba32::new(0, 255, 0, 255);
        assert_eq!(
            table.image_list_replace_icon(himl, -1, &img1, None),
            Some(1)
        );
        assert_eq!(table.image_list_get_image_count(himl), 2);
        assert!(table.get_mut(himl).unwrap().set_overlay_image(1, 1));

        let bg = Rgba32::new(0, 0, 100, 255);
        let mut surf = RgbaSurface::new(8, 8, bg);

        // Draw at (2, 2) with ILD_TRANSPARENT + overlay 1.
        assert!(table.image_list_draw_ex(
            himl,
            0,
            &mut surf,
            2,
            2,
            0,
            0,
            CLR_NONE,
            CLR_DEFAULT,
            ILD_TRANSPARENT | index_to_overlay_mask(1),
        ));

        // Masked pixel (2,2) stays background.
        assert_eq!(surf.get_pixel(2, 2), Some(bg));
        // Alpha-blended pixel (3,2): ~50% red over blue.
        let blended = surf.get_pixel(3, 2).unwrap();
        assert!((98..=102).contains(&blended.r));
        assert!((48..=52).contains(&blended.b));
        // Overlay pixel at (5,5) is solid green.
        assert_eq!(surf.get_pixel(5, 5), Some(Rgba32::new(0, 255, 0, 255)));

        // ILD_BLEND50 tints toward rgb_fg (pure white 0x00FFFFFF).
        let mut surf2 = RgbaSurface::new(4, 4, Rgba32::new(0, 0, 0, 255));
        let solid_blue = vec![Rgba32::new(0, 0, 200, 255); 16];
        assert_eq!(
            table.image_list_replace_icon(himl, 0, &solid_blue, None),
            Some(0)
        );
        assert!(table.image_list_draw_ex(
            himl,
            0,
            &mut surf2,
            0,
            0,
            0,
            0,
            CLR_NONE,
            0x00FF_FFFF,
            ILD_BLEND50,
        ));
        let tinted = surf2.get_pixel(1, 1).unwrap();
        assert!((126..=129).contains(&tinted.r));
        assert!((126..=129).contains(&tinted.g));
        assert!((226..=229).contains(&tinted.b));

        assert!(table.image_list_remove(himl, -1));
        assert_eq!(table.image_list_get_image_count(himl), 0);
        assert!(table.image_list_destroy(himl));
    }

    #[test]
    fn tab_control_and_tooltip_operations() {
        let mut tabs = SysTabControl32::new(400, 300);
        assert_eq!(tabs.insert_item(0, TcItem::new("Processes")), 0);
        assert_eq!(tabs.insert_item(1, TcItem::new("Performance")), 1);
        assert_eq!(tabs.insert_item(2, TcItem::new("Networking")), 2);
        assert_eq!(tabs.get_cur_sel(), 0);
        assert_eq!(tabs.set_cur_sel(1), 0);
        assert_eq!(tabs.get_cur_sel(), 1);

        let r1 = tabs.get_item_rect(1).unwrap();
        let hit = tabs.hit_test(Point::new(r1.left + 6, r1.top + 6));
        assert_eq!(hit.item, 1);
        assert_eq!(hit.flags, TCHT_ONITEMLABEL);

        let win_rect = Rect::new(0, 0, 400, 300);
        let disp = tabs.adjust_rect(false, win_rect);
        assert_eq!(tabs.adjust_rect(true, disp), win_rect);

        assert!(tabs.delete_item(2));
        assert_eq!(tabs.get_item_count(), 2);

        // tooltips_class32
        let mut tt = ToolTip32::new();
        assert!(tt.add_tool(ToolInfo {
            flags: TTF_SUBCLASS | TTF_TRACK,
            hwnd: 42,
            id: 1,
            rect: Rect::from_xywh(10, 10, 80, 24),
            text: "CPU Usage".to_string(),
        }));
        assert_eq!(tt.tip_at(42, Point::new(20, 15)), Some("CPU Usage"));
        assert!(tt.update_tip_text(42, 1, "CPU Usage: 12%"));
        assert_eq!(tt.tip_at(42, Point::new(20, 15)), Some("CPU Usage: 12%"));

        assert!(tt.track_activate(true, 42, 1));
        tt.track_position(120, 64);
        assert!(tt.is_tracking());
        assert_eq!(tt.track_pos(), Point::new(120, 64));
        tt.activate(false);
        assert!(!tt.is_active());
        assert_eq!(tt.tip_at(42, Point::new(20, 15)), None);
    }

    #[test]
    fn task_dialog_indirect_veto_and_init_common_controls() {
        let classes = init_common_controls_ex(InitCommonControlsEx {
            icc_flags: ICC_WIN95_CLASSES | ICC_COOL_CLASSES | ICC_LINK_CLASS,
        });
        assert!(classes.contains(&"SysListView32"));
        assert!(classes.contains(&"SysTreeView32"));
        assert!(classes.contains(&"ToolbarWindow32"));
        assert!(classes.contains(&"ReBarWindow32"));
        assert!(classes.contains(&"SysLink"));

        let cfg = TaskDialogConfig {
            flags: TDF_USE_COMMAND_LINKS | TDF_ALLOW_DIALOG_CANCELLATION,
            common_buttons: TDCBF_CANCEL_BUTTON,
            window_title: "Windows Explorer".to_string(),
            main_instruction: "Replace or Skip Files".to_string(),
            content: "The destination already has a file named notes.txt.".to_string(),
            buttons: vec![
                TaskDialogButton {
                    id: 1001,
                    text: "Replace the file in the destination".to_string(),
                },
                TaskDialogButton {
                    id: 1002,
                    text: "Skip this file".to_string(),
                },
            ],
            default_button: 1001,
            radio_buttons: vec![
                TaskDialogButton {
                    id: 201,
                    text: "Keep newer".to_string(),
                },
                TaskDialogButton {
                    id: 202,
                    text: "Keep both".to_string(),
                },
            ],
            default_radio_button: 201,
            verification_text: Some("Do this for all conflicts".to_string()),
            expanded_information: Some("Path: C:\\Users\\vida\\notes.txt".to_string()),
            footer: None,
        };

        let events = [
            TaskDialogEvent::SelectRadio(202),
            TaskDialogEvent::SetVerification(true),
            TaskDialogEvent::ToggleExpanded(true),
            TaskDialogEvent::ClickButton(1002), // vetoed by callback once
            TaskDialogEvent::ClickButton(1001), // accepted
        ];

        let mut seen = Vec::new();
        let result = task_dialog_indirect(&cfg, &events, |msg, wparam| {
            seen.push((msg, wparam));
            // Veto button 1002 to test S_FALSE keeping dialog open.
            !(msg == TDN_BUTTON_CLICKED && wparam == 1002)
        });

        assert_eq!(result.button_id, 1001);
        assert_eq!(result.radio_button_id, 202);
        assert!(result.verification_checked);
        assert!(result.expanded);
        assert_eq!(seen.first().copied(), Some((TDN_DIALOG_CONSTRUCTED, 0)));
        assert_eq!(seen.last().copied(), Some((TDN_DESTROYED, 0)));
    }

    #[test]
    fn status_bar_and_progress_bar_behavior() {
        let mut sb = StatusBar32::new(640, 22);
        assert!(sb.set_parts(&[200, 420, -1]));
        assert!(sb.set_text(0, "42 objects"));
        assert!(sb.set_text(1 | SBT_POPOUT, "14.2 MB"));
        assert!(sb.set_text(2, "My Computer"));

        assert_eq!(sb.get_text(0), Some(("42 objects", 0)));
        assert_eq!(sb.get_text(1), Some(("14.2 MB", SBT_POPOUT)));
        assert_eq!(sb.get_rect(0), Some(Rect::new(0, 2, 200, 20)));
        assert_eq!(sb.get_rect(2), Some(Rect::new(422, 2, 640, 20)));

        sb.set_simple(true);
        assert!(sb.is_simple());
        assert!(sb.set_text(SB_SIMPLEID, "Copying files..."));
        assert_eq!(sb.get_text(0), Some(("Copying files...", 0)));

        let mut pb = ProgressBar32::new(PBS_SMOOTH | PBS_MARQUEE);
        assert_eq!(pb.set_range32(0, 1000), (0, 100));
        assert_eq!(pb.set_pos(250), 0);
        assert_eq!(pb.delta_pos(500), 250);
        assert_eq!(pb.get_pos(), 750);
        assert_eq!(pb.set_step(300), 10);
        // 750 + 300 = 1050 wraps past 1000 to 49 (1050 % 1001).
        assert_eq!(pb.step_it(), 750);
        assert_eq!(pb.get_pos(), 49);

        assert!(pb.set_marquee(true, 50));
        assert_eq!(pb.tick_marquee(250), 5);
        assert_eq!(pb.set_state(PBST_PAUSED), PBST_NORMAL);
        assert_eq!(pb.get_state(), PBST_PAUSED);
        // Marquee pauses while PBST_PAUSED.
        assert_eq!(pb.tick_marquee(250), 5);
    }

    #[test]
    fn comctl_host_explorer_integration() {
        let mut host = ComCtlHost::new();
        let count = host.init_common_controls_ex(ICC_WIN95_CLASSES | ICC_COOL_CLASSES);
        assert!(count >= 10);
        assert!(host.is_class_registered("SysListView32"));
        assert!(host.is_class_registered("ReBarWindow32"));

        let h_rebar = host.create_rebar(RBS_VARHEIGHT, 1024);
        let h_tb = host.create_toolbar(TBSTYLE_FLAT, 400);
        let h_lv = host.create_list_view(LVS_REPORT | LVS_OWNERDATA, 800, 600);
        let h_sb = host.create_status_bar(1024, 22);

        host.rebars.get_mut(&h_rebar).unwrap().insert_band(
            -1,
            ReBarBandInfo {
                hwnd_child: h_tb,
                cy_min_child: 26,
                cx: 400,
                ..Default::default()
            },
        );
        host.list_views.get_mut(&h_lv).unwrap().set_item_count(120_000);
        host.status_bars
            .get_mut(&h_sb)
            .unwrap()
            .set_text(0, "120,000 items");

        assert_eq!(host.list_views[&h_lv].get_item_count(), 120_000);
        assert_eq!(
            host.status_bars[&h_sb].get_text(0),
            Some(("120,000 items", 0))
        );
        assert!(host.destroy_control(h_tb));
        assert!(!host.destroy_control(h_tb));
    }
}
