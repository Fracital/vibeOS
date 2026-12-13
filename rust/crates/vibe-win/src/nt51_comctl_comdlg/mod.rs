#![forbid(unsafe_code)]

//! Wave 223: Clean, independent 1:1 Rust implementation of Windows XP (NT 5.1)
//! `comctl32` common controls and `comdlg32` common dialogs.
//!
//! Built `#![no_std]`-compatible (`core` + `alloc` only, zero `std::` imports)
//! and `#![forbid(unsafe_code)]`.
//!
//! Submodules:
//! - [`listview_treeview`]: `ListViewControl` (`LVS_ICON`/`LVS_SMALLICON`/`LVS_LIST`/`LVS_REPORT`,
//!   `LVM_INSERTITEM`/`LVM_INSERTCOLUMN`/`LVM_GETITEM`/`LVM_SORTITEMS`, column resizing,
//!   multi-select, hit-test) and `TreeViewControl` (`TVM_INSERTITEM`/`TVM_EXPAND`/
//!   `TVM_SELECTITEM`/`TVM_HITTEST`, expand/collapse `+/-` glyphs, dotted connecting lines).
//! - [`bars_controls`]: `ToolBarControl`, `ReBarControl` (grippers and chevrons),
//!   `StatusBarControl`, `ProgressBarControl` (including `PBS_MARQUEE`),
//!   `TrackBarControl`, `HeaderControl` (`HDM_LAYOUT`), and `TabControl`.
//! - [`comdlg`]: `OpenSaveFileDialog` (`GetOpenFileName`/`GetSaveFileName` with XP Places Bar
//!   and double-NUL file filter parser), `ChooseFontDialog`, `ChooseColorDialog` (48 basic +
//!   16 custom colors + NT 5.1 integer HSL/RGB conversion), and `FindReplaceDialog`
//!   (`FindText`/`ReplaceText`).

extern crate alloc;

pub mod bars_controls;
pub mod comdlg;
pub mod listview_treeview;

/// Win32 `COLORREF` (`0x00BBGGRR`).
pub type ColorRef = u32;

pub const fn rgb(r: u8, g: u8, b: u8) -> ColorRef {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

pub const fn get_r_value(color: ColorRef) -> u8 {
    (color & 0xFF) as u8
}

pub const fn get_g_value(color: ColorRef) -> u8 {
    ((color >> 8) & 0xFF) as u8
}

pub const fn get_b_value(color: ColorRef) -> u8 {
    ((color >> 16) & 0xFF) as u8
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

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

    pub const fn contains_point(&self, pt: Point) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }
}

pub use bars_controls::{
    BLOCKS_IN_MARQUEE, BTNS_AUTOSIZE, BTNS_BUTTON, BTNS_CHECK, BTNS_CHECKGROUP, BTNS_DROPDOWN,
    BTNS_GROUP, BTNS_SEP, HDF_CENTER, HDF_LEFT, HDF_RIGHT, HDF_SORTDOWN, HDF_SORTUP, HDF_STRING,
    HDM_DELETEITEM, HDM_FIRST, HDM_GETITEMA, HDM_GETITEMCOUNT, HDM_GETITEMRECT, HDM_GETITEMW,
    HDM_HITTEST, HDM_INSERTITEM, HDM_INSERTITEMA, HDM_INSERTITEMW, HDM_LAYOUT, HDM_SETITEMA,
    HDM_SETITEMW, HDS_BUTTONS, HDS_DRAGDROP, HDS_FULLDRAG, HDS_HIDDEN, HDS_HORZ, HDS_HOTTRACK,
    HHT_NOWHERE, HHT_ONDIVIDER, HHT_ONDIVOPEN, HHT_ONHEADER, HeaderControl, HeaderHitTestInfo,
    HeaderItem, HeaderWindowPos, PBM_DELTAPOS, PBM_GETPOS, PBM_GETRANGE, PBM_SETMARQUEE,
    PBM_SETPOS, PBM_SETRANGE, PBM_SETRANGE32, PBM_SETSTEP, PBM_STEPIT, PBS_MARQUEE, PBS_SMOOTH,
    PBS_VERTICAL, ProgressBarControl, RBBS_BREAK, RBBS_CHILDEDGE, RBBS_FIXEDSIZE,
    RBBS_GRIPPERALWAYS, RBBS_HIDDEN, RBBS_HIDETITLE, RBBS_NOGRIPPER, RBBS_USECHEVRON,
    RBHT_CAPTION, RBHT_CHEVRON, RBHT_CLIENT, RBHT_GRABBER, RBHT_NOWHERE, RBS_AUTOSIZE,
    RBS_BANDBORDERS, RBS_DBLCLKTOGGLE, RBS_FIXEDORDER, RBS_TOOLTIPS, RBS_VARHEIGHT,
    RBS_VERTICALGRIPPER, RB_DELETEBAND, RB_GETBANDCOUNT, RB_GETBARHEIGHT, RB_GETROWCOUNT,
    RB_INSERTBAND, RB_INSERTBANDA, RB_INSERTBANDW, RB_PUSHCHEVRON, REBAR_CHEVRON_WIDTH,
    REBAR_GRIPPER_WIDTH, ReBarBand, ReBarBandLayout, ReBarControl, ReBarHitTestInfo,
    SBARS_SIZEGRIP, SBT_NOBORDERS, SBT_NOTABPARSING, SBT_OWNERDRAW, SBT_POPOUT, SBT_RTLREADING,
    SB_GETPARTS, SB_GETTEXTA, SB_SETPARTS, SB_SETTEXT, SB_SETTEXTA, SB_SETTEXTW, SB_SIMPLE,
    SB_SIMPLEID, StatusBarControl, StatusPart, TBM_CLEARTICS, TBM_GETPOS, TBM_GETRANGEMAX,
    TBM_GETRANGEMIN, TBM_SETPOS, TBM_SETRANGE, TBM_SETRANGEMAX, TBM_SETRANGEMIN, TBM_SETSEL,
    TBM_SETTICFREQ, TBS_AUTOTICKS, TBS_BOTH, TBS_ENABLESELRANGE, TBS_HORZ, TBS_NOTHUMB,
    TBS_NOTICKS, TBS_TOP, TBS_VERT, TBSTATE_CHECKED, TBSTATE_ELLIPSES, TBSTATE_ENABLED,
    TBSTATE_HIDDEN, TBSTATE_INDETERMINATE, TBSTATE_MARKED, TBSTATE_PRESSED, TBSTATE_WRAP,
    TBSTYLE_FLAT, TBSTYLE_LIST, TBSTYLE_TOOLTIPS, TBSTYLE_TRANSPARENT, TBSTYLE_WRAPABLE,
    TB_ADDBUTTONS, TB_ADDBUTTONSA, TB_ADDBUTTONSW, TB_BUTTONCOUNT, TB_CHECKBUTTON,
    TB_DELETEBUTTON, TB_ENABLEBUTTON, TB_GETSTATE, TB_HIDEBUTTON, TB_ISBUTTONCHECKED,
    TB_ISBUTTONENABLED, TB_ISBUTTONHIDDEN, TB_ISBUTTONPRESSED, TB_PRESSBUTTON, TB_SETSTATE,
    TCHT_NOWHERE, TCHT_ONITEM, TCHT_ONITEMICON, TCHT_ONITEMLABEL, TCM_ADJUSTRECT, TCM_DELETEITEM,
    TCM_FIRST, TCM_GETCURSEL, TCM_GETITEMCOUNT, TCM_GETITEMRECT, TCM_HITTEST, TCM_INSERTITEM,
    TCM_INSERTITEMA, TCM_INSERTITEMW, TCM_SETCURSEL, TabControl, TabItem, TbButton, ToolBarControl,
    TrackBarControl, WM_USER,
};
pub use comdlg::{
    BASIC_COLORS_48, CC_ANYCOLOR, CC_FULLOPEN, CC_PREVENTFULLOPEN, CC_RGBINIT, CC_SHOWHELP,
    CC_SOLIDCOLOR, CF_BOTH, CF_EFFECTS, CF_FIXEDPITCHONLY, CF_FORCEFONTEXIST,
    CF_INITTOLOGFONTSTRUCT, CF_LIMITSIZE, CF_PRINTERFONTS, CF_SCREENFONTS, CF_TTONLY,
    CSIDL_DESKTOP, CSIDL_DRIVES, CSIDL_NETWORK, CSIDL_PERSONAL, CSIDL_RECENT, ChooseColorDialog,
    ChooseFontDialog, ChooseFontResult, FR_DIALOGTERM, FR_DOWN, FR_FINDNEXT, FR_MATCHCASE,
    FR_REPLACE, FR_REPLACEALL, FR_SHOWHELP, FR_WHOLEWORD, FW_BOLD, FW_REGULAR, FileDialogEntry,
    FileDialogMode, FileDialogOutcome, FileFilter, FindReplaceDialog, FindReplaceMode,
    FontFamilyInfo, FontStyle, HLSMAX, HLS_UNDEFINED, HlsColor, LogFont, OFN_ALLOWMULTISELECT,
    OFN_CREATEPROMPT, OFN_DONTADDTORECENT, OFN_ENABLESIZING, OFN_EXPLORER, OFN_EXTENSIONDIFFERENT,
    OFN_FILEMUSTEXIST, OFN_FORCESHOWHIDDEN, OFN_HIDEREADONLY, OFN_NOCHANGEDIR,
    OFN_NOREADONLYRETURN, OFN_NOVALIDATE, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OFN_READONLY,
    OFN_SHOWHELP, OpenSaveFileDialog, PlacesBarEntry, RGBMAX, STANDARD_FONT_SIZES, TextMatch,
    default_xp_places_bar, hls_to_rgb, parse_file_filter, rgb_to_hls, wildcard_matches,
};
pub use listview_treeview::{
    HtreeItem, LVCFMT_CENTER, LVCFMT_JUSTIFYMASK, LVCFMT_LEFT, LVCFMT_RIGHT, LVCF_FMT, LVCF_IMAGE,
    LVCF_ORDER, LVCF_SUBITEM, LVCF_TEXT, LVCF_WIDTH, LVHT_ABOVE, LVHT_BELOW, LVHT_NOWHERE,
    LVHT_ONITEM, LVHT_ONITEMICON, LVHT_ONITEMLABEL, LVHT_ONITEMSTATEICON, LVHT_TOLEFT,
    LVHT_TORIGHT, LVIF_IMAGE, LVIF_INDENT, LVIF_PARAM, LVIF_STATE, LVIF_TEXT, LVIS_CUT,
    LVIS_DROPHILITED, LVIS_FOCUSED, LVIS_SELECTED, LVIS_STATEIMAGEMASK, LVM_DELETEALLITEMS,
    LVM_DELETECOLUMN, LVM_DELETEITEM, LVM_FIRST, LVM_GETCOLUMNWIDTH, LVM_GETITEM, LVM_GETITEMA,
    LVM_GETITEMCOUNT, LVM_GETITEMPOSITION, LVM_GETITEMRECT, LVM_GETITEMW, LVM_GETNEXTITEM,
    LVM_HITTEST, LVM_INSERTCOLUMN, LVM_INSERTCOLUMNA, LVM_INSERTCOLUMNW, LVM_INSERTITEM,
    LVM_INSERTITEMA, LVM_INSERTITEMW, LVM_SETCOLUMNWIDTH, LVM_SETITEM, LVM_SETITEMA,
    LVM_SETITEMPOSITION, LVM_SETITEMW, LVM_SORTITEMS, LVM_SORTITEMSEX, LVSCW_AUTOSIZE,
    LVSCW_AUTOSIZE_USEHEADER, LVS_AUTOARRANGE, LVS_EDITLABELS, LVS_ICON, LVS_LIST,
    LVS_NOCOLUMNHEADER, LVS_NOSORTHEADER, LVS_OWNERDATA, LVS_REPORT, LVS_SHOWSELALWAYS,
    LVS_SINGLESEL, LVS_SMALLICON, LVS_SORTASCENDING, LVS_SORTDESCENDING, LVS_TYPEMASK,
    ListViewControl, ListViewMode, LvColumn, LvHitTestInfo, LvItem, LvItemLayout, TVE_ACTIONMASK,
    TVE_COLLAPSE, TVE_COLLAPSERESET, TVE_EXPAND, TVE_EXPANDPARTIAL, TVE_TOGGLE, TVGN_CARET,
    TVGN_CHILD, TVGN_DROPHILITE, TVGN_FIRSTVISIBLE, TVGN_LASTVISIBLE, TVGN_NEXT, TVGN_NEXTVISIBLE,
    TVGN_PARENT, TVGN_PREVIOUS, TVGN_PREVIOUSVISIBLE, TVGN_ROOT, TVHT_ABOVE, TVHT_BELOW,
    TVHT_NOWHERE, TVHT_ONITEM, TVHT_ONITEMBUTTON, TVHT_ONITEMICON, TVHT_ONITEMINDENT,
    TVHT_ONITEMLABEL, TVHT_ONITEMRIGHT, TVHT_ONITEMSTATEICON, TVHT_TOLEFT, TVHT_TORIGHT,
    TVIF_CHILDREN, TVIF_HANDLE, TVIF_IMAGE, TVIF_PARAM, TVIF_SELECTEDIMAGE, TVIF_STATE, TVIF_TEXT,
    TVIS_BOLD, TVIS_CUT, TVIS_DROPHILITED, TVIS_EXPANDED, TVIS_EXPANDEDONCE, TVIS_EXPANDPARTIAL,
    TVIS_SELECTED, TVM_DELETEITEM, TVM_EXPAND, TVM_GETCOUNT, TVM_GETINDENT, TVM_GETITEM,
    TVM_GETITEMA, TVM_GETITEMRECT, TVM_GETITEMW, TVM_GETNEXTITEM, TVM_HITTEST, TVM_INSERTITEM,
    TVM_INSERTITEMA, TVM_INSERTITEMW, TVM_SELECTITEM, TVM_SETINDENT, TVM_SETITEM, TVM_SETITEMA,
    TVM_SETITEMW, TVS_CHECKBOXES, TVS_EDITLABELS, TVS_FULLROWSELECT, TVS_HASBUTTONS, TVS_HASLINES,
    TVS_LINESATROOT, TVS_SHOWSELALWAYS, TVS_SINGLEEXPAND, TVS_TRACKSELECT, TV_FIRST, TreeGlyph,
    TreeLineSegment, TreeRowVisual, TreeViewControl, TvHitTestInfo, TvInsertAfter, TvItem,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::ToString;
    use alloc::vec;

    #[test]
    fn integrated_explorer_style_shell_and_dialogs() {
        // ReBar + ToolBar + Header + ListView + TreeView + StatusBar
        let mut rb = ReBarControl::new(RBS_VARHEIGHT | RBS_BANDBORDERS);
        rb.insert_band(None, ReBarBand::new(1, "Standard", 200, 26));
        rb.insert_band(None, ReBarBand::new(2, "Address", 260, 24));
        assert!(rb.bar_height(640) >= 26);

        let mut hdr = HeaderControl::new(HDS_BUTTONS);
        hdr.insert_item(0, HeaderItem::new("Name", 180));
        hdr.insert_item(1, HeaderItem::new("Date Modified", 140));
        let mut client = Rect::new(0, 0, 640, 400);
        let hpos = hdr.layout(&mut client);
        assert_eq!(hpos.cy, 20);
        assert_eq!(client.top, 20);

        let mut lv = ListViewControl::new(LVS_REPORT, client);
        lv.insert_column(0, LvColumn::new("Name", 180));
        lv.insert_item(0, LvItem::new("boot.ini", 1));
        assert_eq!(lv.item_count(), 1);

        let mut sb = StatusBarControl::new(SBARS_SIZEGRIP);
        sb.set_parts(&[300, -1]);
        sb.set_text(0, "1 object(s)");
        sb.set_text(1, "My Computer");
        assert_eq!(sb.get_text(0), Some("1 object(s)"));

        // Common dialogs
        let mut open_dlg = OpenSaveFileDialog::get_open_file_name(
            "Open File",
            "Text Files (*.txt)\0*.txt\0All Files (*.*)\0*.*\0\0",
            "C:\\",
            OFN_EXPLORER | OFN_ALLOWMULTISELECT,
        );
        open_dlg.set_directory_entries(vec![
            FileDialogEntry {
                name: "a.txt".to_string(),
                is_dir: false,
                is_readonly: false,
                is_hidden: false,
            },
            FileDialogEntry {
                name: "b.txt".to_string(),
                is_dir: false,
                is_readonly: false,
                is_hidden: false,
            },
        ]);
        open_dlg.select_file("a.txt", true);
        open_dlg.select_file("b.txt", true);
        match open_dlg.confirm(false) {
            FileDialogOutcome::Accepted { files, .. } => {
                assert_eq!(files, vec!["C:\\a.txt", "C:\\b.txt"]);
            }
            other => panic!("expected Accepted, got {:?}", other),
        }
    }
}
