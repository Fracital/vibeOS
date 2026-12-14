//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/comctl32_c.c`.
//!
//! Faithful port of Windows XP (NT 5.1) `comctl32.dll` core controls:
//! - `SysHeader32`: order array, `HHT_ONDIVIDER` / `HHT_ONDIVOPEN` hit-testing,
//!   and exact divider drag state machine (`HDS_FULLDRAG`, XOR track line,
//!   `HDN_BEGINTRACKA` / `HDN_TRACKA` / `HDN_ENDTRACKA`, Escape cancel rollback)
//! - `SysListView32`: report-mode column layout, order array sync with embedded
//!   `SysHeader32`, `LVSCW_AUTOSIZE` / `LVSCW_AUTOSIZE_USEHEADER`,
//!   `LVM_GETSUBITEMRECT`, and deterministic merge sort (`LVM_SORTITEMS`,
//!   `LVM_SORTITEMSEX`, `LVS_SORTASCENDING` / `LVS_SORTDESCENDING`)
//! - `SysTreeView32`: exact expand/collapse (`TVE_EXPAND`, `TVE_COLLAPSE`,
//!   `TVE_TOGGLE`, `TVE_COLLAPSERESET`), selection fallback on collapse,
//!   indent/button math, and `TVM_HITTEST`
//! - `SysTabControl32`: exact `TCM_ADJUSTRECT` inverse mapping across all 4
//!   orientations, multi-row wrapping, justification, and selected-row rotation
//! - `tooltips_class32`: exact `TTDT_AUTOMATIC` / `TTDT_INITIAL` / `TTDT_RESHOW`
//!   / `TTDT_AUTOPOP` delay math and hover/reshow/autopop/pop state machine

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* Window class names and InitCommonControlsEx flags                         */
/* ------------------------------------------------------------------------- */

pub const WC_HEADERA: &str = "SysHeader32";
pub const WC_LISTVIEWA: &str = "SysListView32";
pub const WC_TREEVIEWA: &str = "SysTreeView32";
pub const WC_TABCONTROLA: &str = "SysTabControl32";
pub const TOOLTIPS_CLASSA: &str = "tooltips_class32";

pub const ICC_LISTVIEW_CLASSES: u32 = 0x0000_0001;
pub const ICC_TREEVIEW_CLASSES: u32 = 0x0000_0002;
pub const ICC_BAR_CLASSES: u32 = 0x0000_0004;
pub const ICC_TAB_CLASSES: u32 = 0x0000_0008;
pub const ICC_UPDOWN_CLASS: u32 = 0x0000_0010;
pub const ICC_PROGRESS_CLASS: u32 = 0x0000_0020;
pub const ICC_HOTKEY_CLASS: u32 = 0x0000_0040;
pub const ICC_ANIMATE_CLASS: u32 = 0x0000_0080;
pub const ICC_WIN95_CLASSES: u32 = 0x0000_00FF;
pub const ICC_STANDARD_CLASSES: u32 = 0x0000_4000;

/* ------------------------------------------------------------------------- */
/* Standard Win32 messages and virtual keys                                  */
/* ------------------------------------------------------------------------- */

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_SETFONT: u32 = 0x0030;
pub const WM_GETFONT: u32 = 0x0031;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_VSCROLL: u32 = 0x0115;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_MBUTTONDOWN: u32 = 0x0207;
pub const WM_CAPTURECHANGED: u32 = 0x0215;
pub const WM_MOUSELEAVE: u32 = 0x02A3;
pub const WM_USER: u32 = 0x0400;

pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_ADD: u32 = 0x6B;
pub const VK_SUBTRACT: u32 = 0x6D;
pub const VK_MULTIPLY: u32 = 0x6A;

/* ------------------------------------------------------------------------- */
/* Internal control and timer IDs                                            */
/* ------------------------------------------------------------------------- */

pub const ID_LV_HEADER_CHILD: u32 = 0;
pub const ID_TT_TIMER_INITIAL: u32 = 1;
pub const ID_TT_TIMER_AUTOPOP: u32 = 2;
pub const ID_TT_TIMER_RESHOW: u32 = 3;
pub const ID_TT_TIMER_CHECK: u32 = 4;

/* ------------------------------------------------------------------------- */
/* Generic notification codes (NM_*)                                         */
/* ------------------------------------------------------------------------- */

pub const NM_FIRST: u32 = 0;
pub const NM_OUTOFMEMORY: u32 = NM_FIRST.wrapping_sub(1);
pub const NM_CLICK: u32 = NM_FIRST.wrapping_sub(2);
pub const NM_DBLCLK: u32 = NM_FIRST.wrapping_sub(3);
pub const NM_RETURN: u32 = NM_FIRST.wrapping_sub(4);
pub const NM_RCLICK: u32 = NM_FIRST.wrapping_sub(5);
pub const NM_RDBLCLK: u32 = NM_FIRST.wrapping_sub(6);
pub const NM_SETFOCUS: u32 = NM_FIRST.wrapping_sub(7);
pub const NM_KILLFOCUS: u32 = NM_FIRST.wrapping_sub(8);

/* ------------------------------------------------------------------------- */
/* Header control constants (SysHeader32)                                    */
/* ------------------------------------------------------------------------- */

pub const HDS_HORZ: u32 = 0x0000;
pub const HDS_BUTTONS: u32 = 0x0002;
pub const HDS_HOTTRACK: u32 = 0x0004;
pub const HDS_HIDDEN: u32 = 0x0008;
pub const HDS_DRAGDROP: u32 = 0x0040;
pub const HDS_FULLDRAG: u32 = 0x0080;
pub const HDS_FILTERBAR: u32 = 0x0100;
pub const HDS_FLAT: u32 = 0x0200;

pub const HDI_WIDTH: u32 = 0x0001;
pub const HDI_HEIGHT: u32 = HDI_WIDTH;
pub const HDI_TEXT: u32 = 0x0002;
pub const HDI_FORMAT: u32 = 0x0004;
pub const HDI_LPARAM: u32 = 0x0008;
pub const HDI_ORDER: u32 = 0x0080;

pub const HDF_LEFT: u32 = 0x0000;
pub const HDF_RIGHT: u32 = 0x0001;
pub const HDF_CENTER: u32 = 0x0002;
pub const HDF_JUSTIFYMASK: u32 = 0x0003;
pub const HDF_SORTDOWN: u32 = 0x0200;
pub const HDF_SORTUP: u32 = 0x0400;
pub const HDF_STRING: u32 = 0x4000;

pub const HHT_NOWHERE: u32 = 0x0001;
pub const HHT_ONHEADER: u32 = 0x0002;
pub const HHT_ONDIVIDER: u32 = 0x0004;
pub const HHT_ONDIVOPEN: u32 = 0x0008;

pub const HDM_FIRST: u32 = 0x1200;
pub const HDM_GETITEMCOUNT: u32 = HDM_FIRST + 0;
pub const HDM_INSERTITEMA: u32 = HDM_FIRST + 1;
pub const HDM_DELETEITEM: u32 = HDM_FIRST + 2;
pub const HDM_GETITEMA: u32 = HDM_FIRST + 3;
pub const HDM_SETITEMA: u32 = HDM_FIRST + 4;
pub const HDM_LAYOUT: u32 = HDM_FIRST + 5;
pub const HDM_HITTEST: u32 = HDM_FIRST + 6;
pub const HDM_GETITEMRECT: u32 = HDM_FIRST + 7;
pub const HDM_ORDERTOINDEX: u32 = HDM_FIRST + 15;
pub const HDM_GETORDERARRAY: u32 = HDM_FIRST + 17;
pub const HDM_SETORDERARRAY: u32 = HDM_FIRST + 18;

pub const HDN_FIRST: u32 = 0u32.wrapping_sub(300);
pub const HDN_ITEMCHANGINGA: u32 = HDN_FIRST.wrapping_sub(0);
pub const HDN_ITEMCHANGEDA: u32 = HDN_FIRST.wrapping_sub(1);
pub const HDN_ITEMCLICKA: u32 = HDN_FIRST.wrapping_sub(2);
pub const HDN_ITEMDBLCLICKA: u32 = HDN_FIRST.wrapping_sub(3);
pub const HDN_DIVIDERDBLCLICKA: u32 = HDN_FIRST.wrapping_sub(5);
pub const HDN_BEGINTRACKA: u32 = HDN_FIRST.wrapping_sub(6);
pub const HDN_ENDTRACKA: u32 = HDN_FIRST.wrapping_sub(7);
pub const HDN_TRACKA: u32 = HDN_FIRST.wrapping_sub(8);
pub const HDN_BEGINDRAG: u32 = HDN_FIRST.wrapping_sub(10);
pub const HDN_ENDDRAG: u32 = HDN_FIRST.wrapping_sub(11);

pub const CC_HD_DIVIDER_SLOP: i32 = 4;
pub const CC_HD_DEFAULT_HEIGHT: i32 = 20;

/* ------------------------------------------------------------------------- */
/* ListView control constants (SysListView32)                                */
/* ------------------------------------------------------------------------- */

pub const LVS_ICON: u32 = 0x0000;
pub const LVS_REPORT: u32 = 0x0001;
pub const LVS_SMALLICON: u32 = 0x0002;
pub const LVS_LIST: u32 = 0x0003;
pub const LVS_TYPEMASK: u32 = 0x0003;
pub const LVS_SINGLESEL: u32 = 0x0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0008;
pub const LVS_SORTASCENDING: u32 = 0x0010;
pub const LVS_SORTDESCENDING: u32 = 0x0020;
pub const LVS_NOCOLUMNHEADER: u32 = 0x4000;
pub const LVS_NOSORTHEADER: u32 = 0x8000;

pub const LVS_EX_GRIDLINES: u32 = 0x0000_0001;
pub const LVS_EX_SUBITEMIMAGES: u32 = 0x0000_0002;
pub const LVS_EX_CHECKBOXES: u32 = 0x0000_0004;
pub const LVS_EX_HEADERDRAGDROP: u32 = 0x0000_0010;
pub const LVS_EX_FULLROWSELECT: u32 = 0x0000_0020;

pub const LVCF_FMT: u32 = 0x0001;
pub const LVCF_WIDTH: u32 = 0x0002;
pub const LVCF_TEXT: u32 = 0x0004;
pub const LVCF_SUBITEM: u32 = 0x0008;
pub const LVCF_ORDER: u32 = 0x0020;

pub const LVCFMT_LEFT: u32 = 0x0000;
pub const LVCFMT_RIGHT: u32 = 0x0001;
pub const LVCFMT_CENTER: u32 = 0x0002;
pub const LVCFMT_JUSTIFYMASK: u32 = 0x0003;

pub const LVIF_TEXT: u32 = 0x0001;
pub const LVIF_IMAGE: u32 = 0x0002;
pub const LVIF_PARAM: u32 = 0x0004;
pub const LVIF_STATE: u32 = 0x0008;

pub const LVIS_FOCUSED: u32 = 0x0001;
pub const LVIS_SELECTED: u32 = 0x0002;

pub const LVIR_BOUNDS: u32 = 0;
pub const LVIR_ICON: u32 = 1;
pub const LVIR_LABEL: u32 = 2;
pub const LVIR_SELECTBOUNDS: u32 = 3;

pub const LVSCW_AUTOSIZE: i32 = -1;
pub const LVSCW_AUTOSIZE_USEHEADER: i32 = -2;

pub const LVM_FIRST: u32 = 0x1000;
pub const LVM_GETITEMCOUNT: u32 = LVM_FIRST + 4;
pub const LVM_GETITEMA: u32 = LVM_FIRST + 5;
pub const LVM_SETITEMA: u32 = LVM_FIRST + 6;
pub const LVM_INSERTITEMA: u32 = LVM_FIRST + 7;
pub const LVM_DELETEITEM: u32 = LVM_FIRST + 8;
pub const LVM_DELETEALLITEMS: u32 = LVM_FIRST + 9;
pub const LVM_GETITEMRECT: u32 = LVM_FIRST + 14;
pub const LVM_HITTEST: u32 = LVM_FIRST + 18;
pub const LVM_GETCOLUMNA: u32 = LVM_FIRST + 25;
pub const LVM_SETCOLUMNA: u32 = LVM_FIRST + 26;
pub const LVM_INSERTCOLUMNA: u32 = LVM_FIRST + 27;
pub const LVM_DELETECOLUMN: u32 = LVM_FIRST + 28;
pub const LVM_GETCOLUMNWIDTH: u32 = LVM_FIRST + 29;
pub const LVM_SETCOLUMNWIDTH: u32 = LVM_FIRST + 30;
pub const LVM_GETHEADER: u32 = LVM_FIRST + 31;
pub const LVM_SORTITEMS: u32 = LVM_FIRST + 48;
pub const LVM_SETEXTENDEDLISTVIEWSTYLE: u32 = LVM_FIRST + 54;
pub const LVM_GETEXTENDEDLISTVIEWSTYLE: u32 = LVM_FIRST + 55;
pub const LVM_GETSUBITEMRECT: u32 = LVM_FIRST + 56;
pub const LVM_SETCOLUMNORDERARRAY: u32 = LVM_FIRST + 58;
pub const LVM_GETCOLUMNORDERARRAY: u32 = LVM_FIRST + 59;
pub const LVM_SORTITEMSEX: u32 = LVM_FIRST + 81;

pub const LVN_FIRST: u32 = 0u32.wrapping_sub(100);
pub const LVN_ITEMCHANGING: u32 = LVN_FIRST.wrapping_sub(0);
pub const LVN_ITEMCHANGED: u32 = LVN_FIRST.wrapping_sub(1);
pub const LVN_INSERTITEM: u32 = LVN_FIRST.wrapping_sub(2);
pub const LVN_DELETEITEM: u32 = LVN_FIRST.wrapping_sub(3);
pub const LVN_DELETEALLITEMS: u32 = LVN_FIRST.wrapping_sub(4);
pub const LVN_COLUMNCLICK: u32 = LVN_FIRST.wrapping_sub(8);

pub const CC_LV_DEFAULT_ROW_HEIGHT: i32 = 17;
pub const CC_LV_DEFAULT_CHAR_WIDTH: i32 = 7;
pub const CC_LV_LABEL_PAD_X: i32 = 12;
pub const CC_LV_SUBITEM_PAD_X: i32 = 6;
pub const CC_LV_HEADER_PAD_X: i32 = 16;
pub const CC_LV_CHECKBOX_WIDTH: i32 = 16;

/* ------------------------------------------------------------------------- */
/* TreeView control constants (SysTreeView32)                                */
/* ------------------------------------------------------------------------- */

pub const TVS_HASBUTTONS: u32 = 0x0001;
pub const TVS_HASLINES: u32 = 0x0002;
pub const TVS_LINESATROOT: u32 = 0x0004;
pub const TVS_EDITLABELS: u32 = 0x0008;
pub const TVS_SHOWSELALWAYS: u32 = 0x0020;
pub const TVS_CHECKBOXES: u32 = 0x0100;
pub const TVS_FULLROWSELECT: u32 = 0x1000;
pub const TVS_NOHSCROLL: u32 = 0x8000;

pub const TVE_COLLAPSE: u32 = 0x0001;
pub const TVE_EXPAND: u32 = 0x0002;
pub const TVE_TOGGLE: u32 = 0x0003;
pub const TVE_EXPANDPARTIAL: u32 = 0x4000;
pub const TVE_COLLAPSERESET: u32 = 0x8000;

pub const TVIS_SELECTED: u32 = 0x0002;
pub const TVIS_EXPANDED: u32 = 0x0020;
pub const TVIS_EXPANDEDONCE: u32 = 0x0040;
pub const TVIS_EXPANDPARTIAL: u32 = 0x0080;

pub const TVI_ROOT: u32 = 0xFFFF_0000;
pub const TVI_FIRST: u32 = 0xFFFF_0001;
pub const TVI_LAST: u32 = 0xFFFF_0002;
pub const TVI_SORT: u32 = 0xFFFF_0003;

pub const TVGN_ROOT: u32 = 0x0000;
pub const TVGN_NEXT: u32 = 0x0001;
pub const TVGN_PREVIOUS: u32 = 0x0002;
pub const TVGN_PARENT: u32 = 0x0003;
pub const TVGN_CHILD: u32 = 0x0004;
pub const TVGN_FIRSTVISIBLE: u32 = 0x0005;
pub const TVGN_NEXTVISIBLE: u32 = 0x0006;
pub const TVGN_PREVIOUSVISIBLE: u32 = 0x0007;
pub const TVGN_CARET: u32 = 0x0009;

pub const TVHT_NOWHERE: u32 = 0x0001;
pub const TVHT_ONITEMICON: u32 = 0x0002;
pub const TVHT_ONITEMLABEL: u32 = 0x0004;
pub const TVHT_ONITEMINDENT: u32 = 0x0008;
pub const TVHT_ONITEMBUTTON: u32 = 0x0010;
pub const TVHT_ONITEMRIGHT: u32 = 0x0020;
pub const TVHT_ONITEMSTATEICON: u32 = 0x0040;
pub const TVHT_ABOVE: u32 = 0x0100;
pub const TVHT_BELOW: u32 = 0x0200;
pub const TVHT_TORIGHT: u32 = 0x0400;
pub const TVHT_TOLEFT: u32 = 0x0800;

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
pub const TVM_GETVISIBLECOUNT: u32 = TV_FIRST + 16;
pub const TVM_HITTEST: u32 = TV_FIRST + 17;
pub const TVM_SETITEMHEIGHT: u32 = TV_FIRST + 27;
pub const TVM_GETITEMHEIGHT: u32 = TV_FIRST + 28;

pub const TVN_FIRST: u32 = 0u32.wrapping_sub(400);
pub const TVN_SELCHANGINGA: u32 = TVN_FIRST.wrapping_sub(1);
pub const TVN_SELCHANGEDA: u32 = TVN_FIRST.wrapping_sub(2);
pub const TVN_ITEMEXPANDINGA: u32 = TVN_FIRST.wrapping_sub(5);
pub const TVN_ITEMEXPANDEDA: u32 = TVN_FIRST.wrapping_sub(6);

pub const CC_TV_MIN_INDENT: i32 = 19;
pub const CC_TV_DEFAULT_ITEM_HEIGHT: i32 = 16;
pub const CC_TV_BUTTON_SIZE: i32 = 9;
pub const CC_TV_DEFAULT_CHAR_WIDTH: i32 = 7;
pub const CC_TV_LABEL_PAD_X: i32 = 4;

/* ------------------------------------------------------------------------- */
/* TabControl constants (SysTabControl32)                                    */
/* ------------------------------------------------------------------------- */

pub const TCS_TABS: u32 = 0x0000;
pub const TCS_BOTTOM: u32 = 0x0002;
pub const TCS_RIGHT: u32 = 0x0002;
pub const TCS_VERTICAL: u32 = 0x0080;
pub const TCS_BUTTONS: u32 = 0x0100;
pub const TCS_SINGLELINE: u32 = 0x0000;
pub const TCS_MULTILINE: u32 = 0x0200;
pub const TCS_RIGHTJUSTIFY: u32 = 0x0000;
pub const TCS_FIXEDWIDTH: u32 = 0x0400;
pub const TCS_RAGGEDRIGHT: u32 = 0x0800;

pub const TCHT_NOWHERE: u32 = 0x0001;
pub const TCHT_ONITEMICON: u32 = 0x0002;
pub const TCHT_ONITEMLABEL: u32 = 0x0004;
pub const TCHT_ONITEM: u32 = TCHT_ONITEMICON | TCHT_ONITEMLABEL;

pub const TCM_FIRST: u32 = 0x1300;
pub const TCM_GETITEMCOUNT: u32 = TCM_FIRST + 4;
pub const TCM_GETITEMA: u32 = TCM_FIRST + 5;
pub const TCM_SETITEMA: u32 = TCM_FIRST + 6;
pub const TCM_INSERTITEMA: u32 = TCM_FIRST + 7;
pub const TCM_DELETEITEM: u32 = TCM_FIRST + 8;
pub const TCM_DELETEALLITEMS: u32 = TCM_FIRST + 9;
pub const TCM_GETITEMRECT: u32 = TCM_FIRST + 10;
pub const TCM_GETCURSEL: u32 = TCM_FIRST + 11;
pub const TCM_SETCURSEL: u32 = TCM_FIRST + 12;
pub const TCM_HITTEST: u32 = TCM_FIRST + 13;
pub const TCM_ADJUSTRECT: u32 = TCM_FIRST + 40;
pub const TCM_SETITEMSIZE: u32 = TCM_FIRST + 41;
pub const TCM_SETPADDING: u32 = TCM_FIRST + 43;
pub const TCM_GETROWCOUNT: u32 = TCM_FIRST + 44;

pub const TCN_FIRST: u32 = 0u32.wrapping_sub(550);
pub const TCN_SELCHANGE: u32 = TCN_FIRST.wrapping_sub(1);
pub const TCN_SELCHANGING: u32 = TCN_FIRST.wrapping_sub(2);

pub const CC_CXEDGE: i32 = 2;
pub const CC_CYEDGE: i32 = 2;
pub const CC_TC_DEFAULT_PAD_X: i32 = 6;
pub const CC_TC_DEFAULT_PAD_Y: i32 = 3;
pub const CC_TC_DEFAULT_TAB_HEIGHT: i32 = 22;
pub const CC_TC_DEFAULT_TAB_WIDTH: i32 = 64;
pub const CC_TC_DEFAULT_CHAR_WIDTH: i32 = 7;

/* ------------------------------------------------------------------------- */
/* Tooltip control constants (tooltips_class32)                              */
/* ------------------------------------------------------------------------- */

pub const TTS_ALWAYSTIP: u32 = 0x0001;
pub const TTS_NOPREFIX: u32 = 0x0002;
pub const TTS_NOANIMATE: u32 = 0x0010;
pub const TTS_NOFADE: u32 = 0x0020;
pub const TTS_BALLOON: u32 = 0x0040;

pub const TTDT_AUTOMATIC: u32 = 0;
pub const TTDT_RESHOW: u32 = 1;
pub const TTDT_AUTOPOP: u32 = 2;
pub const TTDT_INITIAL: u32 = 3;

pub const TTM_ACTIVATE: u32 = WM_USER + 1;
pub const TTM_SETDELAYTIME: u32 = WM_USER + 3;
pub const TTM_ADDTOOLA: u32 = WM_USER + 4;
pub const TTM_DELTOOLA: u32 = WM_USER + 5;
pub const TTM_NEWTOOLRECTA: u32 = WM_USER + 6;
pub const TTM_RELAYEVENT: u32 = WM_USER + 7;
pub const TTM_GETTOOLINFOA: u32 = WM_USER + 8;
pub const TTM_SETTOOLINFOA: u32 = WM_USER + 9;
pub const TTM_HITTESTA: u32 = WM_USER + 10;
pub const TTM_GETTOOLCOUNT: u32 = WM_USER + 13;
pub const TTM_GETDELAYTIME: u32 = WM_USER + 21;
pub const TTM_SETMAXTIPWIDTH: u32 = WM_USER + 24;
pub const TTM_GETMAXTIPWIDTH: u32 = WM_USER + 25;
pub const TTM_POP: u32 = WM_USER + 28;
pub const TTM_UPDATE: u32 = WM_USER + 29;

pub const TTN_FIRST: u32 = 0u32.wrapping_sub(520);
pub const TTN_GETDISPINFOA: u32 = TTN_FIRST.wrapping_sub(0);
pub const TTN_SHOW: u32 = TTN_FIRST.wrapping_sub(1);
pub const TTN_POP: u32 = TTN_FIRST.wrapping_sub(2);

pub const CC_TT_DEFAULT_DBLCLK_MS: u32 = 500;
pub const CC_TT_DEFAULT_LINE_HEIGHT: i32 = 16;
pub const CC_TT_DEFAULT_CHAR_WIDTH: i32 = 7;
pub const CC_TT_MARGIN_X: i32 = 4;
pub const CC_TT_MARGIN_Y: i32 = 2;

/* ------------------------------------------------------------------------- */
/* Fixed capacities matching C11 reference                                   */
/* ------------------------------------------------------------------------- */

pub const CC_TEXT_MAX: usize = 64;
pub const CC_MAX_HEADER_ITEMS: usize = 32;
pub const CC_MAX_LV_COLS: usize = 32;
pub const CC_MAX_LV_ITEMS: usize = 128;
pub const CC_MAX_TV_ITEMS: usize = 128;
pub const CC_MAX_TC_ITEMS: usize = 32;
pub const CC_MAX_TT_TOOLS: usize = 32;
pub const CC_MAX_NOTIFY_LOG: usize = 32;

/* ------------------------------------------------------------------------- */
/* Shared geometry and notification types                                    */
/* ------------------------------------------------------------------------- */

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CcRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CcPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CcNotifyEvent {
    pub code: u32,
    pub item: i32,
    pub subitem: i32,
    pub extra: i32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CcNotifyLog {
    pub events: Vec<CcNotifyEvent>,
}

impl CcNotifyLog {
    pub fn push(&mut self, code: u32, item: i32, subitem: i32, extra: i32) {
        if self.events.len() < CC_MAX_NOTIFY_LOG {
            self.events.push(CcNotifyEvent {
                code,
                item,
                subitem,
                extra,
            });
        }
    }

    pub fn clear(&mut self) {
        self.events.clear();
    }
}

fn cc_truncate(s: &str) -> String {
    let bytes = s.as_bytes();
    let max_len = CC_TEXT_MAX.saturating_sub(1);
    let len = bytes.len().min(max_len);
    String::from_utf8_lossy(&bytes[..len]).into_owned()
}

fn cc_stricmp(a: &str, b: &str) -> i32 {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let n = ab.len().min(bb.len());
    for i in 0..n {
        let ca = ab[i].to_ascii_lowercase();
        let cb = bb[i].to_ascii_lowercase();
        if ca != cb {
            return (ca as i32) - (cb as i32);
        }
    }
    if ab.len() < bb.len() {
        -(bb[n].to_ascii_lowercase() as i32)
    } else if ab.len() > bb.len() {
        ab[n].to_ascii_lowercase() as i32
    } else {
        0
    }
}

fn cc_pt_in_rect(r: &CcRect, x: i32, y: i32) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

/* ========================================================================= */
/* 1. SysHeader32: column header & exact divider drag state machine          */
/* ========================================================================= */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CcHeaderItem {
    pub cxy: i32,
    pub fmt: u32,
    pub lparam: isize,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CcHeaderHitTest {
    pub flags: u32,
    pub item: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CcHeader {
    pub style: u32,
    pub height: i32,
    pub scroll_x: i32,
    pub items: Vec<CcHeaderItem>,
    pub order: Vec<i32>,

    pub tracking: bool,
    pub captured: bool,
    pub veto_begin_track: bool,
    pub veto_item_changing: bool,
    pub veto_end_track: bool,
    pub track_item: i32,
    pub track_start_x: i32,
    pub track_orig_cxy: i32,
    pub track_live_cxy: i32,
    pub track_divider_x: i32,

    pub notify: CcNotifyLog,
}

impl CcHeader {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            height: if (style & HDS_HIDDEN) != 0 {
                0
            } else {
                CC_HD_DEFAULT_HEIGHT
            },
            scroll_x: 0,
            items: Vec::new(),
            order: Vec::new(),
            tracking: false,
            captured: false,
            veto_begin_track: false,
            veto_item_changing: false,
            veto_end_track: false,
            track_item: -1,
            track_start_x: 0,
            track_orig_cxy: 0,
            track_live_cxy: 0,
            track_divider_x: 0,
            notify: CcNotifyLog::default(),
        }
    }

    pub fn count(&self) -> usize {
        self.items.len()
    }

    pub fn insert_item(
        &mut self,
        index: i32,
        cxy: i32,
        fmt: u32,
        text: &str,
        lparam: isize,
    ) -> i32 {
        if self.items.len() >= CC_MAX_HEADER_ITEMS {
            return -1;
        }
        let idx = if index < 0 || (index as usize) > self.items.len() {
            self.items.len()
        } else {
            index as usize
        };
        let clamped_cxy = cxy.max(0);

        for ord in &mut self.order {
            if *ord >= idx as i32 {
                *ord += 1;
            }
        }

        self.items.insert(
            idx,
            CcHeaderItem {
                cxy: clamped_cxy,
                fmt: fmt | HDF_STRING,
                lparam,
                text: cc_truncate(text),
            },
        );
        self.order.push(idx as i32);
        idx as i32
    }

    pub fn delete_item(&mut self, index: i32) -> bool {
        if index < 0 || (index as usize) >= self.items.len() {
            return false;
        }
        let idx = index as usize;
        self.items.remove(idx);

        let mut new_order = Vec::with_capacity(self.order.len().saturating_sub(1));
        for &ord in &self.order {
            if ord == index {
                continue;
            }
            new_order.push(if ord > index { ord - 1 } else { ord });
        }
        self.order = new_order;

        if self.tracking {
            self.tracking = false;
            self.captured = false;
            self.track_item = -1;
        }
        true
    }

    pub fn set_order_array(&mut self, order: &[i32]) -> bool {
        if order.len() != self.items.len() {
            return false;
        }
        let mut seen = [false; CC_MAX_HEADER_ITEMS];
        for &idx in order {
            if idx < 0 || (idx as usize) >= order.len() || seen[idx as usize] {
                return false;
            }
            seen[idx as usize] = true;
        }
        self.order.clear();
        self.order.extend_from_slice(order);
        true
    }

    pub fn order_to_index(&self, order_pos: i32) -> i32 {
        if order_pos < 0 || (order_pos as usize) >= self.order.len() {
            return -1;
        }
        self.order[order_pos as usize]
    }

    pub fn get_item_rect(&self, index: i32) -> Option<CcRect> {
        if index < 0 || (index as usize) >= self.items.len() {
            return None;
        }
        let mut x = -self.scroll_x;
        for &idx in &self.order {
            let w = self.items[idx as usize].cxy;
            if idx == index {
                return Some(CcRect {
                    left: x,
                    top: 0,
                    right: x + w,
                    bottom: self.height,
                });
            }
            x += w;
        }
        None
    }

    pub fn hit_test(&self, x: i32, y: i32) -> CcHeaderHitTest {
        let mut res = CcHeaderHitTest {
            flags: HHT_NOWHERE,
            item: -1,
        };
        if self.height <= 0 || y < 0 || y >= self.height {
            return res;
        }

        let mut cur_x = -self.scroll_x;
        for pos in 0..self.order.len() {
            let idx = self.order[pos];
            let w = self.items[idx as usize].cxy;
            let left = cur_x;
            let right = cur_x + w;

            if x >= right - CC_HD_DIVIDER_SLOP && x <= right + CC_HD_DIVIDER_SLOP {
                if x > right && pos + 1 < self.order.len() {
                    let next_idx = self.order[pos + 1];
                    if self.items[next_idx as usize].cxy == 0 {
                        res.flags = HHT_ONDIVOPEN;
                        res.item = next_idx;
                        return res;
                    }
                }
                if w == 0 {
                    res.flags = HHT_ONDIVOPEN;
                    res.item = idx;
                    return res;
                }
                res.flags = HHT_ONDIVIDER;
                res.item = idx;
                return res;
            }

            if x >= left && x < right {
                res.flags = HHT_ONHEADER;
                res.item = idx;
                return res;
            }

            cur_x = right;
        }
        res
    }

    pub fn on_lbutton_down(&mut self, x: i32, y: i32) -> bool {
        let ht = self.hit_test(x, y);
        if ht.item < 0 {
            return false;
        }

        if ht.flags == HHT_ONDIVIDER || ht.flags == HHT_ONDIVOPEN {
            let rc = self.get_item_rect(ht.item).unwrap_or_default();
            let orig_cxy = self.items[ht.item as usize].cxy;
            self.notify.push(HDN_BEGINTRACKA, ht.item, 0, orig_cxy);
            if self.veto_begin_track {
                return false;
            }
            self.tracking = true;
            self.captured = true;
            self.track_item = ht.item;
            self.track_start_x = x;
            self.track_orig_cxy = orig_cxy;
            self.track_live_cxy = orig_cxy;
            self.track_divider_x = rc.right;
            return true;
        }

        if ht.flags == HHT_ONHEADER && (self.style & HDS_BUTTONS) != 0 {
            self.notify.push(HDN_ITEMCLICKA, ht.item, 0, 0);
            return true;
        }
        false
    }

    pub fn on_mouse_move(&mut self, x: i32) -> bool {
        if !self.tracking || self.track_item < 0 || (self.track_item as usize) >= self.items.len() {
            return false;
        }
        let delta = x - self.track_start_x;
        let new_cxy = (self.track_orig_cxy + delta).max(0);
        let rc = self.get_item_rect(self.track_item).unwrap_or_default();

        if (self.style & HDS_FULLDRAG) != 0 {
            self.notify
                .push(HDN_ITEMCHANGINGA, self.track_item, 0, new_cxy);
            if !self.veto_item_changing {
                self.items[self.track_item as usize].cxy = new_cxy;
                self.track_live_cxy = new_cxy;
                self.track_divider_x = rc.left + new_cxy;
                self.notify
                    .push(HDN_ITEMCHANGEDA, self.track_item, 0, new_cxy);
            }
        } else {
            self.track_live_cxy = new_cxy;
            self.track_divider_x = rc.left + new_cxy;
            self.notify.push(HDN_TRACKA, self.track_item, 0, new_cxy);
        }
        true
    }

    pub fn on_lbutton_up(&mut self, x: i32) -> bool {
        if !self.tracking || self.track_item < 0 || (self.track_item as usize) >= self.items.len() {
            return false;
        }
        let delta = x - self.track_start_x;
        let final_cxy = (self.track_orig_cxy + delta).max(0);
        let item = self.track_item;

        self.tracking = false;
        self.captured = false;
        self.track_item = -1;
        self.track_live_cxy = final_cxy;

        self.notify.push(HDN_ENDTRACKA, item, 0, final_cxy);
        if !self.veto_end_track {
            if self.items[item as usize].cxy != final_cxy {
                self.notify.push(HDN_ITEMCHANGINGA, item, 0, final_cxy);
                if !self.veto_item_changing {
                    self.items[item as usize].cxy = final_cxy;
                    self.notify.push(HDN_ITEMCHANGEDA, item, 0, final_cxy);
                }
            }
        } else if self.items[item as usize].cxy != self.track_orig_cxy {
            self.items[item as usize].cxy = self.track_orig_cxy;
            self.notify
                .push(HDN_ITEMCHANGEDA, item, 0, self.track_orig_cxy);
        }
        true
    }

    pub fn cancel_track(&mut self) -> bool {
        if !self.tracking || self.track_item < 0 || (self.track_item as usize) >= self.items.len() {
            return false;
        }
        let item = self.track_item;
        let orig_cxy = self.track_orig_cxy;

        self.tracking = false;
        self.captured = false;
        self.track_item = -1;
        self.track_live_cxy = orig_cxy;

        if self.items[item as usize].cxy != orig_cxy {
            self.items[item as usize].cxy = orig_cxy;
            self.notify.push(HDN_ITEMCHANGEDA, item, 0, orig_cxy);
        }
        true
    }

    pub fn on_lbutton_dblclk(&mut self, x: i32, y: i32) -> bool {
        let ht = self.hit_test(x, y);
        if ht.item < 0 {
            return false;
        }
        if ht.flags == HHT_ONDIVIDER || ht.flags == HHT_ONDIVOPEN {
            self.notify.push(HDN_DIVIDERDBLCLICKA, ht.item, 0, 0);
            return true;
        }
        if ht.flags == HHT_ONHEADER {
            self.notify.push(HDN_ITEMDBLCLICKA, ht.item, 0, 0);
            return true;
        }
        false
    }
}

/* ========================================================================= */
/* 2. SysListView32: exact report column layout and deterministic sort       */
/* ========================================================================= */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CcLvColumn {
    pub fmt: u32,
    pub cx: i32,
    pub subitem: i32,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CcLvItem {
    pub state: u32,
    pub image: i32,
    pub lparam: isize,
    pub cells: Vec<String>,
}

impl Default for CcLvItem {
    fn default() -> Self {
        Self {
            state: 0,
            image: 0,
            lparam: 0,
            cells: vec![String::new(); CC_MAX_LV_COLS],
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CcListView {
    pub style: u32,
    pub ex_style: u32,
    pub client_width: i32,
    pub client_height: i32,
    pub row_height: i32,
    pub char_width: i32,
    pub icon_width: i32,
    pub scroll_x: i32,
    pub scroll_y: i32,
    pub focused_index: i32,
    pub sort_column: i32,
    pub sort_ascending: bool,

    pub cols: Vec<CcLvColumn>,
    pub items: Vec<CcLvItem>,
    pub header: CcHeader,
    pub notify: CcNotifyLog,
}

impl CcListView {
    pub fn new(style: u32, client_w: i32, client_h: i32) -> Self {
        let mut hd_style = HDS_HORZ | HDS_FULLDRAG;
        if (style & LVS_NOCOLUMNHEADER) != 0 {
            hd_style |= HDS_HIDDEN;
        } else if (style & LVS_NOSORTHEADER) == 0 {
            hd_style |= HDS_BUTTONS;
        }
        Self {
            style,
            ex_style: 0,
            client_width: client_w,
            client_height: client_h,
            row_height: CC_LV_DEFAULT_ROW_HEIGHT,
            char_width: CC_LV_DEFAULT_CHAR_WIDTH,
            icon_width: 0,
            scroll_x: 0,
            scroll_y: 0,
            focused_index: -1,
            sort_column: -1,
            sort_ascending: true,
            cols: Vec::new(),
            items: Vec::new(),
            header: CcHeader::new(hd_style),
            notify: CcNotifyLog::default(),
        }
    }

    pub fn insert_column(&mut self, col_index: i32, cx: i32, fmt: u32, text: &str) -> i32 {
        if self.cols.len() >= CC_MAX_LV_COLS {
            return -1;
        }
        let idx = if col_index < 0 || (col_index as usize) > self.cols.len() {
            self.cols.len()
        } else {
            col_index as usize
        };
        let clamped_cx = cx.max(0);

        let old_cols = self.cols.len();
        for item in &mut self.items {
            for c in (idx + 1..=old_cols).rev() {
                if c < CC_MAX_LV_COLS {
                    item.cells[c] = item.cells[c - 1].clone();
                }
            }
            item.cells[idx].clear();
        }

        self.cols.insert(
            idx,
            CcLvColumn {
                fmt,
                cx: clamped_cx,
                subitem: idx as i32,
                text: cc_truncate(text),
            },
        );
        self.header
            .insert_item(idx as i32, clamped_cx, fmt & HDF_JUSTIFYMASK, text, 0);
        idx as i32
    }

    pub fn delete_column(&mut self, col_index: i32) -> bool {
        if col_index < 0 || (col_index as usize) >= self.cols.len() {
            return false;
        }
        let idx = col_index as usize;
        let old_cols = self.cols.len();
        self.cols.remove(idx);
        for item in &mut self.items {
            for c in idx..old_cols.saturating_sub(1) {
                item.cells[c] = item.cells[c + 1].clone();
            }
            item.cells[old_cols - 1].clear();
        }
        self.header.delete_item(col_index);
        true
    }

    pub fn set_column_order_array(&mut self, order: &[i32]) -> bool {
        if order.len() != self.cols.len() {
            return false;
        }
        self.header.set_order_array(order)
    }

    pub fn total_row_width(&self) -> i32 {
        self.cols.iter().map(|c| c.cx).sum()
    }

    pub fn set_column_width(&mut self, col_index: i32, cx: i32) -> bool {
        if col_index < 0 || (col_index as usize) >= self.cols.len() {
            return false;
        }
        let idx = col_index as usize;
        let mut computed = cx;

        if cx == LVSCW_AUTOSIZE || cx == LVSCW_AUTOSIZE_USEHEADER {
            let mut max_w = 0;
            let mut extra_col0 = 0;
            if idx == 0 {
                extra_col0 += self.icon_width;
                if (self.ex_style & LVS_EX_CHECKBOXES) != 0 {
                    extra_col0 += CC_LV_CHECKBOX_WIDTH;
                }
            }
            for item in &self.items {
                let len = item.cells[idx].len() as i32;
                let w = len * self.char_width + CC_LV_LABEL_PAD_X + extra_col0;
                if w > max_w {
                    max_w = w;
                }
            }
            if cx == LVSCW_AUTOSIZE_USEHEADER {
                let hdr_len = self.cols[idx].text.len() as i32;
                let hdr_w = hdr_len * self.char_width + CC_LV_HEADER_PAD_X;
                if hdr_w > max_w {
                    max_w = hdr_w;
                }
                if self.header.order.last().copied() == Some(col_index) {
                    let other_w: i32 = self
                        .cols
                        .iter()
                        .enumerate()
                        .filter(|&(i, _)| i != idx)
                        .map(|(_, c)| c.cx)
                        .sum();
                    let rem = self.client_width - other_w;
                    if rem > max_w {
                        max_w = rem;
                    }
                }
            }
            computed = max_w;
        }

        computed = computed.max(0);
        self.cols[idx].cx = computed;
        if idx < self.header.items.len() {
            self.header.items[idx].cxy = computed;
        }
        true
    }

    pub fn insert_item(&mut self, index: i32, text: &str, lparam: isize, state: u32) -> i32 {
        if self.items.len() >= CC_MAX_LV_ITEMS {
            return -1;
        }

        let idx = if (self.style & (LVS_SORTASCENDING | LVS_SORTDESCENDING)) != 0 {
            let asc = (self.style & LVS_SORTASCENDING) != 0;
            let mut pos = self.items.len();
            for (i, existing) in self.items.iter().enumerate() {
                let cmp = cc_stricmp(text, &existing.cells[0]);
                if (asc && cmp < 0) || (!asc && cmp > 0) {
                    pos = i;
                    break;
                }
            }
            pos
        } else if index < 0 || (index as usize) > self.items.len() {
            self.items.len()
        } else {
            index as usize
        };

        let mut item = CcLvItem {
            state,
            image: 0,
            lparam,
            cells: vec![String::new(); CC_MAX_LV_COLS],
        };
        item.cells[0] = cc_truncate(text);
        self.items.insert(idx, item);

        if self.focused_index >= idx as i32 {
            self.focused_index += 1;
        }
        if (state & LVIS_FOCUSED) != 0 {
            self.focused_index = idx as i32;
        }
        self.notify.push(LVN_INSERTITEM, idx as i32, 0, 0);
        idx as i32
    }

    pub fn set_subitem_text(&mut self, item: i32, subitem: i32, text: &str) -> bool {
        if item < 0 || (item as usize) >= self.items.len() {
            return false;
        }
        if subitem < 0 || (subitem as usize) >= CC_MAX_LV_COLS {
            return false;
        }
        self.items[item as usize].cells[subitem as usize] = cc_truncate(text);
        true
    }

    pub fn get_subitem_rect(&self, item: i32, subitem: i32, code: u32) -> Option<CcRect> {
        if item < 0 || (item as usize) >= self.items.len() {
            return None;
        }
        if subitem < 0 || (subitem as usize) >= self.cols.len() {
            return None;
        }

        let header_h = if (self.style & LVS_NOCOLUMNHEADER) != 0 {
            0
        } else {
            self.header.height
        };
        let top = header_h + item * self.row_height - self.scroll_y;
        let bottom = top + self.row_height;

        let mut x = -self.scroll_x;
        let mut col_left = x;
        let mut col_right = x;
        let mut found = false;
        for &idx in &self.header.order {
            let w = self.cols[idx as usize].cx;
            if idx == subitem {
                col_left = x;
                col_right = x + w;
                found = true;
                break;
            }
            x += w;
        }
        if !found {
            return None;
        }

        if subitem == 0 {
            let checkbox_w = if (self.ex_style & LVS_EX_CHECKBOXES) != 0 {
                CC_LV_CHECKBOX_WIDTH
            } else {
                0
            };
            if code == LVIR_BOUNDS {
                return Some(CcRect {
                    left: -self.scroll_x,
                    top,
                    right: -self.scroll_x + self.total_row_width(),
                    bottom,
                });
            }
            if code == LVIR_ICON {
                return Some(CcRect {
                    left: col_left + checkbox_w,
                    top,
                    right: col_left + checkbox_w + self.icon_width,
                    bottom,
                });
            }
            return Some(CcRect {
                left: col_left + checkbox_w + self.icon_width,
                top,
                right: col_right,
                bottom,
            });
        }

        if code == LVIR_ICON {
            let w = if (self.ex_style & LVS_EX_SUBITEMIMAGES) != 0 {
                self.icon_width
            } else {
                0
            };
            return Some(CcRect {
                left: col_left,
                top,
                right: col_left + w,
                bottom,
            });
        }

        if code == LVIR_LABEL {
            let l = col_left + CC_LV_SUBITEM_PAD_X;
            let r = (col_right - CC_LV_SUBITEM_PAD_X).max(l);
            return Some(CcRect {
                left: l,
                top,
                right: r,
                bottom,
            });
        }

        Some(CcRect {
            left: col_left,
            top,
            right: col_right,
            bottom,
        })
    }

    fn merge_sort_indices<F>(
        items: &[CcLvItem],
        idx: &mut [usize],
        tmp: &mut [usize],
        left: usize,
        right: usize,
        cmp: &mut F,
        lparam_sort: isize,
        pass_index: bool,
    ) where
        F: FnMut(isize, isize, isize) -> i32,
    {
        if right - left <= 1 {
            return;
        }
        let mid = left + (right - left) / 2;
        Self::merge_sort_indices(items, idx, tmp, left, mid, cmp, lparam_sort, pass_index);
        Self::merge_sort_indices(items, idx, tmp, mid, right, cmp, lparam_sort, pass_index);

        let mut i = left;
        let mut j = mid;
        let mut k = left;
        while i < mid && j < right {
            let a = if pass_index {
                idx[i] as isize
            } else {
                items[idx[i]].lparam
            };
            let b = if pass_index {
                idx[j] as isize
            } else {
                items[idx[j]].lparam
            };
            if cmp(a, b, lparam_sort) <= 0 {
                tmp[k] = idx[i];
                i += 1;
            } else {
                tmp[k] = idx[j];
                j += 1;
            }
            k += 1;
        }
        while i < mid {
            tmp[k] = idx[i];
            i += 1;
            k += 1;
        }
        while j < right {
            tmp[k] = idx[j];
            j += 1;
            k += 1;
        }
        idx[left..right].copy_from_slice(&tmp[left..right]);
    }

    fn sort_internal<F>(&mut self, mut cmp: F, lparam_sort: isize, pass_index: bool) -> bool
    where
        F: FnMut(isize, isize, isize) -> i32,
    {
        let n = self.items.len();
        if n <= 1 {
            return true;
        }
        let mut perm: Vec<usize> = (0..n).collect();
        let mut tmp = vec![0usize; n];
        Self::merge_sort_indices(
            &self.items,
            &mut perm,
            &mut tmp,
            0,
            n,
            &mut cmp,
            lparam_sort,
            pass_index,
        );

        let mut reordered = Vec::with_capacity(n);
        let mut new_focus = -1;
        for (new_pos, &old_pos) in perm.iter().enumerate() {
            reordered.push(self.items[old_pos].clone());
            if old_pos as i32 == self.focused_index {
                new_focus = new_pos as i32;
            }
        }
        self.items = reordered;
        self.focused_index = new_focus;
        true
    }

    pub fn sort_items<F>(&mut self, cmp: F, lparam_sort: isize) -> bool
    where
        F: FnMut(isize, isize, isize) -> i32,
    {
        self.sort_internal(cmp, lparam_sort, false)
    }

    pub fn sort_items_ex<F>(&mut self, cmp: F, lparam_sort: isize) -> bool
    where
        F: FnMut(isize, isize, isize) -> i32,
    {
        self.sort_internal(cmp, lparam_sort, true)
    }

    pub fn on_header_click(&mut self, col_index: i32) {
        if col_index < 0 || (col_index as usize) >= self.cols.len() {
            return;
        }
        if self.sort_column == col_index {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col_index;
            self.sort_ascending = true;
        }
        for item in &mut self.header.items {
            item.fmt &= !(HDF_SORTUP | HDF_SORTDOWN);
        }
        self.header.items[col_index as usize].fmt |= if self.sort_ascending {
            HDF_SORTUP
        } else {
            HDF_SORTDOWN
        };
        self.notify.push(
            LVN_COLUMNCLICK,
            -1,
            col_index,
            if self.sort_ascending { 1 } else { 0 },
        );
    }
}

/* ========================================================================= */
/* 3. SysTreeView32: exact expand/collapse and indent/hit-test math          */
/* ========================================================================= */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CcTvNode {
    pub used: bool,
    pub handle: u32,
    pub parent: u32,
    pub first_child: u32,
    pub next_sibling: u32,
    pub prev_sibling: u32,
    pub state: u32,
    pub lparam: isize,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CcTvHitTest {
    pub flags: u32,
    pub hitem: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CcTreeView {
    pub style: u32,
    pub client_width: i32,
    pub client_height: i32,
    pub indent: i32,
    pub item_height: i32,
    pub icon_width: i32,
    pub state_icon_width: i32,
    pub char_width: i32,
    pub scroll_x: i32,
    pub first_visible_row: i32,

    pub next_handle: u32,
    pub root_head: u32,
    pub selected: u32,
    pub total_count: u32,
    pub veto_expanding: bool,

    pub nodes: Vec<CcTvNode>,
    pub visible_handles: Vec<u32>,
    pub visible_depths: Vec<u32>,
    pub notify: CcNotifyLog,
}

impl CcTreeView {
    pub fn new(style: u32, client_w: i32, client_h: i32) -> Self {
        Self {
            style,
            client_width: client_w,
            client_height: client_h,
            indent: CC_TV_MIN_INDENT,
            item_height: CC_TV_DEFAULT_ITEM_HEIGHT,
            icon_width: 0,
            state_icon_width: if (style & TVS_CHECKBOXES) != 0 { 16 } else { 0 },
            char_width: CC_TV_DEFAULT_CHAR_WIDTH,
            scroll_x: 0,
            first_visible_row: 0,
            next_handle: 1,
            root_head: 0,
            selected: 0,
            total_count: 0,
            veto_expanding: false,
            nodes: vec![CcTvNode::default(); CC_MAX_TV_ITEMS],
            visible_handles: Vec::new(),
            visible_depths: Vec::new(),
            notify: CcNotifyLog::default(),
        }
    }

    fn find_slot(&self, handle: u32) -> Option<usize> {
        if handle == 0 || handle == TVI_ROOT {
            return None;
        }
        self.nodes
            .iter()
            .position(|n| n.used && n.handle == handle)
    }

    fn rebuild_visible_dfs(&mut self, head: u32, depth: u32) {
        let mut cur = head;
        while cur != 0 && self.visible_handles.len() < CC_MAX_TV_ITEMS {
            let Some(slot) = self.find_slot(cur) else {
                break;
            };
            self.visible_handles.push(cur);
            self.visible_depths.push(depth);
            let expanded = (self.nodes[slot].state & TVIS_EXPANDED) != 0;
            let first_child = self.nodes[slot].first_child;
            let next_sib = self.nodes[slot].next_sibling;
            if expanded && first_child != 0 {
                self.rebuild_visible_dfs(first_child, depth + 1);
            }
            cur = next_sib;
        }
    }

    fn rebuild_visible(&mut self) {
        self.visible_handles.clear();
        self.visible_depths.clear();
        let root = self.root_head;
        self.rebuild_visible_dfs(root, 0);
        if self.first_visible_row < 0 {
            self.first_visible_row = 0;
        }
        if !self.visible_handles.is_empty()
            && (self.first_visible_row as usize) >= self.visible_handles.len()
        {
            self.first_visible_row = (self.visible_handles.len() - 1) as i32;
        }
    }

    pub fn set_indent(&mut self, indent: i32) {
        let min_indent = CC_TV_MIN_INDENT.max(self.icon_width);
        self.indent = indent.max(min_indent);
    }

    pub fn get_indent(&self) -> i32 {
        self.indent
    }

    pub fn insert_item(
        &mut self,
        parent: u32,
        insert_after: u32,
        text: &str,
        lparam: isize,
    ) -> u32 {
        let Some(free_slot) = self.nodes.iter().position(|n| !n.used) else {
            return 0;
        };

        let norm_parent = if parent == TVI_ROOT { 0 } else { parent };
        let parent_slot = if norm_parent != 0 {
            match self.find_slot(norm_parent) {
                Some(s) => Some(s),
                None => return 0,
            }
        } else {
            None
        };

        let handle = self.next_handle;
        self.next_handle += 1;
        let trunc_text = cc_truncate(text);

        self.nodes[free_slot] = CcTvNode {
            used: true,
            handle,
            parent: norm_parent,
            first_child: 0,
            next_sibling: 0,
            prev_sibling: 0,
            state: 0,
            lparam,
            text: trunc_text.clone(),
        };

        let head = match parent_slot {
            Some(ps) => self.nodes[ps].first_child,
            None => self.root_head,
        };

        let set_head = |tv: &mut CcTreeView, val: u32| {
            if let Some(ps) = parent_slot {
                tv.nodes[ps].first_child = val;
            } else {
                tv.root_head = val;
            }
        };

        if head == 0 || insert_after == TVI_FIRST {
            self.nodes[free_slot].next_sibling = head;
            if head != 0 {
                if let Some(old_head) = self.find_slot(head) {
                    self.nodes[old_head].prev_sibling = handle;
                }
            }
            set_head(self, handle);
        } else if insert_after == TVI_SORT {
            let mut prev = 0u32;
            let mut cur = head;
            while cur != 0 {
                let Some(cs) = self.find_slot(cur) else {
                    break;
                };
                if cc_stricmp(&trunc_text, &self.nodes[cs].text) < 0 {
                    break;
                }
                prev = cur;
                cur = self.nodes[cs].next_sibling;
            }
            self.nodes[free_slot].prev_sibling = prev;
            self.nodes[free_slot].next_sibling = cur;
            if prev == 0 {
                set_head(self, handle);
            } else if let Some(ps) = self.find_slot(prev) {
                self.nodes[ps].next_sibling = handle;
            }
            if cur != 0 {
                if let Some(cs) = self.find_slot(cur) {
                    self.nodes[cs].prev_sibling = handle;
                }
            }
        } else {
            let mut cur = head;
            let mut target_slot = None;
            while cur != 0 {
                let Some(cs) = self.find_slot(cur) else {
                    break;
                };
                target_slot = Some(cs);
                if insert_after != TVI_LAST && cur == insert_after {
                    break;
                }
                cur = self.nodes[cs].next_sibling;
            }
            if let Some(ts) = target_slot {
                let after = self.nodes[ts].next_sibling;
                let ts_handle = self.nodes[ts].handle;
                self.nodes[free_slot].prev_sibling = ts_handle;
                self.nodes[free_slot].next_sibling = after;
                self.nodes[ts].next_sibling = handle;
                if after != 0 {
                    if let Some(aslot) = self.find_slot(after) {
                        self.nodes[aslot].prev_sibling = handle;
                    }
                }
            }
        }

        self.total_count += 1;
        self.rebuild_visible();
        handle
    }

    fn delete_subtree(&mut self, handle: u32) {
        let Some(slot) = self.find_slot(handle) else {
            return;
        };
        let mut child = self.nodes[slot].first_child;
        while child != 0 {
            let next = self
                .find_slot(child)
                .map(|cs| self.nodes[cs].next_sibling)
                .unwrap_or(0);
            self.delete_subtree(child);
            child = next;
        }
        if self.selected == handle {
            self.selected = 0;
        }
        self.nodes[slot].used = false;
        self.total_count = self.total_count.saturating_sub(1);
    }

    fn is_descendant(&self, ancestor: u32, candidate: u32) -> bool {
        let mut cur = candidate;
        for _ in 0..CC_MAX_TV_ITEMS {
            if cur == 0 {
                return false;
            }
            let Some(slot) = self.find_slot(cur) else {
                return false;
            };
            if self.nodes[slot].parent == ancestor {
                return true;
            }
            cur = self.nodes[slot].parent;
        }
        false
    }

    pub fn select_item(&mut self, handle: u32) -> bool {
        if handle == self.selected {
            return true;
        }
        let old_slot = self.find_slot(self.selected);
        let new_slot = if handle == 0 {
            None
        } else {
            match self.find_slot(handle) {
                Some(s) => Some(s),
                None => return false,
            }
        };

        self.notify
            .push(TVN_SELCHANGINGA, handle as i32, self.selected as i32, 0);
        if let Some(os) = old_slot {
            self.nodes[os].state &= !TVIS_SELECTED;
        }
        self.selected = handle;
        if let Some(ns) = new_slot {
            self.nodes[ns].state |= TVIS_SELECTED;
        }
        self.notify.push(TVN_SELCHANGEDA, handle as i32, 0, 0);
        true
    }

    pub fn expand(&mut self, handle: u32, flags: u32) -> bool {
        let Some(slot) = self.find_slot(handle) else {
            return false;
        };
        if self.nodes[slot].first_child == 0 {
            return false;
        }

        let mut action = flags & 0x0003;
        let is_expanded = (self.nodes[slot].state & TVIS_EXPANDED) != 0;
        if action == TVE_TOGGLE {
            action = if is_expanded {
                TVE_COLLAPSE
            } else {
                TVE_EXPAND
            };
        }
        if action == TVE_EXPAND && is_expanded {
            return false;
        }
        if action == TVE_COLLAPSE && !is_expanded && (flags & TVE_COLLAPSERESET) == 0 {
            return false;
        }

        self.notify
            .push(TVN_ITEMEXPANDINGA, handle as i32, action as i32, 0);
        if self.veto_expanding {
            return false;
        }

        if action == TVE_EXPAND {
            self.nodes[slot].state |= TVIS_EXPANDED | TVIS_EXPANDEDONCE;
            if (flags & TVE_EXPANDPARTIAL) != 0 {
                self.nodes[slot].state |= TVIS_EXPANDPARTIAL;
            } else {
                self.nodes[slot].state &= !TVIS_EXPANDPARTIAL;
            }
        } else if action == TVE_COLLAPSE {
            self.nodes[slot].state &= !(TVIS_EXPANDED | TVIS_EXPANDPARTIAL);
            if (flags & TVE_COLLAPSERESET) != 0 {
                self.nodes[slot].state &= !TVIS_EXPANDEDONCE;
                let mut child = self.nodes[slot].first_child;
                while child != 0 {
                    let next = self
                        .find_slot(child)
                        .map(|cs| self.nodes[cs].next_sibling)
                        .unwrap_or(0);
                    self.delete_subtree(child);
                    child = next;
                }
                self.nodes[slot].first_child = 0;
            }
            if self.selected != 0 && self.is_descendant(handle, self.selected) {
                self.select_item(handle);
            }
        }

        self.rebuild_visible();
        self.notify
            .push(TVN_ITEMEXPANDEDA, handle as i32, action as i32, 0);
        true
    }

    pub fn get_item_rect(&self, handle: u32, item_rect_only: bool) -> Option<CcRect> {
        let vis_row = self.visible_handles.iter().position(|&h| h == handle)?;
        let depth = self.visible_depths[vis_row];
        let slot = self.find_slot(handle)?;

        let top = (vis_row as i32 - self.first_visible_row) * self.item_height;
        let bottom = top + self.item_height;

        if !item_rect_only {
            return Some(CcRect {
                left: 0,
                top,
                right: self.client_width,
                bottom,
            });
        }

        let base_level = if (self.style & TVS_LINESATROOT) != 0 {
            1
        } else {
            0
        };
        let indent_px = (depth as i32 + base_level) * self.indent;
        let label_left = indent_px + self.state_icon_width + self.icon_width - self.scroll_x;
        let label_w = self.nodes[slot].text.len() as i32 * self.char_width + CC_TV_LABEL_PAD_X;

        Some(CcRect {
            left: label_left,
            top,
            right: label_left + label_w,
            bottom,
        })
    }

    pub fn get_button_rect(&self, handle: u32) -> Option<CcRect> {
        if (self.style & TVS_HASBUTTONS) == 0 {
            return None;
        }
        let slot = self.find_slot(handle)?;
        if self.nodes[slot].first_child == 0 {
            return None;
        }
        let vis_row = self.visible_handles.iter().position(|&h| h == handle)?;
        let depth = self.visible_depths[vis_row];
        if depth == 0 && (self.style & TVS_LINESATROOT) == 0 {
            return None;
        }

        let base_level = if (self.style & TVS_LINESATROOT) != 0 {
            1
        } else {
            0
        };
        let indent_px = (depth as i32 + base_level) * self.indent;
        let btn_left =
            indent_px - self.indent + (self.indent - CC_TV_BUTTON_SIZE) / 2 - self.scroll_x;
        let row_top = (vis_row as i32 - self.first_visible_row) * self.item_height;
        let btn_top = row_top + (self.item_height - CC_TV_BUTTON_SIZE) / 2;

        Some(CcRect {
            left: btn_left,
            top: btn_top,
            right: btn_left + CC_TV_BUTTON_SIZE,
            bottom: btn_top + CC_TV_BUTTON_SIZE,
        })
    }

    pub fn hit_test(&self, x: i32, y: i32) -> CcTvHitTest {
        let mut ht = CcTvHitTest { flags: 0, hitem: 0 };
        if y < 0 {
            ht.flags |= TVHT_ABOVE;
        } else if y >= self.client_height {
            ht.flags |= TVHT_BELOW;
        }
        if x < 0 {
            ht.flags |= TVHT_TOLEFT;
        } else if x >= self.client_width {
            ht.flags |= TVHT_TORIGHT;
        }
        if ht.flags != 0 {
            return ht;
        }

        let row = self.first_visible_row + (y / self.item_height);
        if row < 0 || (row as usize) >= self.visible_handles.len() {
            ht.flags = TVHT_NOWHERE;
            return ht;
        }

        let handle = self.visible_handles[row as usize];
        let depth = self.visible_depths[row as usize];
        ht.hitem = handle;

        if let Some(btn_rc) = self.get_button_rect(handle) {
            if cc_pt_in_rect(&btn_rc, x, y) {
                ht.flags = TVHT_ONITEMBUTTON;
                return ht;
            }
        }

        let base_level = if (self.style & TVS_LINESATROOT) != 0 {
            1
        } else {
            0
        };
        let indent_px = (depth as i32 + base_level) * self.indent - self.scroll_x;
        let state_end = indent_px + self.state_icon_width;
        let icon_end = state_end + self.icon_width;
        let label_rc = self.get_item_rect(handle, true).unwrap_or_default();

        if x < indent_px {
            ht.flags = TVHT_ONITEMINDENT;
        } else if x < state_end {
            ht.flags = TVHT_ONITEMSTATEICON;
        } else if x < icon_end {
            ht.flags = TVHT_ONITEMICON;
        } else if x < label_rc.right {
            ht.flags = TVHT_ONITEMLABEL;
        } else {
            ht.flags = TVHT_ONITEMRIGHT;
        }
        ht
    }
}

/* ========================================================================= */
/* 4. SysTabControl32: exact TCM_ADJUSTRECT and multi-row tab layout         */
/* ========================================================================= */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CcTabItem {
    pub text: String,
    pub lparam: isize,
    pub rect: CcRect,
    pub row: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CcTabCtrl {
    pub style: u32,
    pub client_width: i32,
    pub client_height: i32,
    pub pad_x: i32,
    pub pad_y: i32,
    pub tab_height: i32,
    pub fixed_width: i32,
    pub char_width: i32,
    pub cur_sel: i32,
    pub row_count: u32,
    pub items: Vec<CcTabItem>,
    pub notify: CcNotifyLog,
}

impl CcTabCtrl {
    pub fn new(style: u32, client_w: i32, client_h: i32) -> Self {
        Self {
            style,
            client_width: client_w,
            client_height: client_h,
            pad_x: CC_TC_DEFAULT_PAD_X,
            pad_y: CC_TC_DEFAULT_PAD_Y,
            tab_height: CC_TC_DEFAULT_TAB_HEIGHT,
            fixed_width: CC_TC_DEFAULT_TAB_WIDTH,
            char_width: CC_TC_DEFAULT_CHAR_WIDTH,
            cur_sel: -1,
            row_count: 0,
            items: Vec::new(),
            notify: CcNotifyLog::default(),
        }
    }

    pub fn relayout(&mut self) {
        if self.items.is_empty() {
            self.row_count = 0;
            return;
        }

        let vertical = (self.style & TCS_VERTICAL) != 0;
        let bottom_or_right = (self.style & TCS_BOTTOM) != 0;
        let multiline = (self.style & TCS_MULTILINE) != 0;
        let fixed = (self.style & TCS_FIXEDWIDTH) != 0;
        let ragged = (self.style & TCS_RAGGEDRIGHT) != 0;

        let avail_span = if vertical {
            (self.client_height - 2 * CC_CYEDGE).max(1)
        } else {
            (self.client_width - 2 * CC_CXEDGE).max(1)
        };

        let mut cur_pos = 0;
        let mut cur_row = 0;
        let mut tab_span = vec![0i32; self.items.len()];
        let mut tab_row = vec![0i32; self.items.len()];

        for (i, item) in self.items.iter().enumerate() {
            let mut span = if fixed {
                self.fixed_width
            } else {
                item.text.len() as i32 * self.char_width + 2 * self.pad_x + 4
            };
            if span < 16 {
                span = 16;
            }
            if multiline && cur_pos > 0 && cur_pos + span > avail_span {
                cur_row += 1;
                cur_pos = 0;
            }
            tab_span[i] = span;
            tab_row[i] = cur_row;
            cur_pos += span;
        }

        self.row_count = (cur_row + 1) as u32;

        if self.row_count > 1 && !ragged {
            for r in 0..self.row_count {
                let mut row_sum = 0;
                let mut row_items = 0i32;
                for i in 0..self.items.len() {
                    if tab_row[i] as u32 == r {
                        row_sum += tab_span[i];
                        row_items += 1;
                    }
                }
                if row_items > 0 && row_sum < avail_span {
                    let slack = avail_span - row_sum;
                    let per_item = slack / row_items;
                    let mut rem = slack % row_items;
                    for i in 0..self.items.len() {
                        if tab_row[i] as u32 == r {
                            tab_span[i] += per_item + if rem > 0 { 1 } else { 0 };
                            if rem > 0 {
                                rem -= 1;
                            }
                        }
                    }
                }
            }
        }

        let sel_row = if self.cur_sel >= 0 && (self.cur_sel as usize) < self.items.len() {
            tab_row[self.cur_sel as usize]
        } else {
            0
        };
        let target_row = if bottom_or_right {
            0
        } else {
            (self.row_count - 1) as i32
        };

        for (i, item) in self.items.iter_mut().enumerate() {
            let r = tab_row[i];
            let vr = if self.row_count <= 1 {
                0
            } else if r == sel_row {
                target_row
            } else if !bottom_or_right {
                if r > sel_row { r - 1 } else { r }
            } else if r < sel_row {
                r + 1
            } else {
                r
            };
            item.row = vr;
        }

        for vr in 0..self.row_count {
            let mut offset = if vertical { CC_CYEDGE } else { CC_CXEDGE };
            for (i, item) in self.items.iter_mut().enumerate() {
                if item.row as u32 != vr {
                    continue;
                }
                if !vertical {
                    let top = if bottom_or_right {
                        self.client_height
                            - CC_CYEDGE
                            - (self.row_count - vr) as i32 * self.tab_height
                    } else {
                        CC_CYEDGE + vr as i32 * self.tab_height
                    };
                    item.rect = CcRect {
                        left: offset,
                        top,
                        right: offset + tab_span[i],
                        bottom: top + self.tab_height,
                    };
                } else {
                    let left = if bottom_or_right {
                        self.client_width
                            - CC_CXEDGE
                            - (self.row_count - vr) as i32 * self.tab_height
                    } else {
                        CC_CXEDGE + vr as i32 * self.tab_height
                    };
                    item.rect = CcRect {
                        left,
                        top: offset,
                        right: left + self.tab_height,
                        bottom: offset + tab_span[i],
                    };
                }
                offset += tab_span[i];
            }
        }
    }

    pub fn insert_item(&mut self, index: i32, text: &str, lparam: isize) -> i32 {
        if self.items.len() >= CC_MAX_TC_ITEMS {
            return -1;
        }
        let idx = if index < 0 || (index as usize) > self.items.len() {
            self.items.len()
        } else {
            index as usize
        };
        self.items.insert(
            idx,
            CcTabItem {
                text: cc_truncate(text),
                lparam,
                rect: CcRect::default(),
                row: 0,
            },
        );
        if self.cur_sel < 0 {
            self.cur_sel = 0;
        } else if (idx as i32) <= self.cur_sel {
            self.cur_sel += 1;
        }
        self.relayout();
        idx as i32
    }

    pub fn set_cur_sel(&mut self, index: i32) -> i32 {
        if index < 0 || (index as usize) >= self.items.len() {
            return -1;
        }
        let prev = self.cur_sel;
        self.cur_sel = index;
        self.relayout();
        prev
    }

    pub fn adjust_rect(&self, f_larger: bool, rc: &mut CcRect) {
        let vertical = (self.style & TCS_VERTICAL) != 0;
        let bottom_or_right = (self.style & TCS_BOTTOM) != 0;
        let rows = if self.row_count > 0 {
            self.row_count as i32
        } else {
            1
        };
        let strip = rows * self.tab_height;
        let bx = CC_CXEDGE * 2;
        let by = CC_CYEDGE * 2;
        let sign = if f_larger { -1 } else { 1 };

        if !vertical {
            rc.left += sign * bx;
            rc.right -= sign * bx;
            if !bottom_or_right {
                rc.top += sign * (strip + by);
                rc.bottom -= sign * by;
            } else {
                rc.top += sign * by;
                rc.bottom -= sign * (strip + by);
            }
        } else {
            rc.top += sign * by;
            rc.bottom -= sign * by;
            if !bottom_or_right {
                rc.left += sign * (strip + bx);
                rc.right -= sign * bx;
            } else {
                rc.left += sign * bx;
                rc.right -= sign * (strip + bx);
            }
        }
    }

    pub fn hit_test(&self, x: i32, y: i32) -> (i32, u32) {
        for (i, item) in self.items.iter().enumerate() {
            if cc_pt_in_rect(&item.rect, x, y) {
                return (i as i32, TCHT_ONITEMLABEL);
            }
        }
        (-1, TCHT_NOWHERE)
    }
}

/* ========================================================================= */
/* 5. tooltips_class32: TTDT_INITIAL / TTDT_RESHOW / TTDT_AUTOPOP machine    */
/* ========================================================================= */

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CcTooltipState {
    Idle,
    PendingInitial,
    Visible,
    PendingReshow,
    Popped,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CcTooltipTool {
    pub used: bool,
    pub id: u32,
    pub rect: CcRect,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CcTooltip {
    pub style: u32,
    pub active: bool,
    pub dblclk_ms: u32,
    pub delay_initial: u32,
    pub delay_reshow: u32,
    pub delay_autopop: u32,
    pub max_tip_width: i32,

    pub state: CcTooltipState,
    pub current_tool: i32,
    pub active_timer_id: u32,
    pub timer_deadline_ms: u64,
    pub last_hide_ms: u64,
    pub has_last_hide: bool,
    pub last_mouse: CcPoint,
    pub tip_rect: CcRect,

    pub tools: Vec<CcTooltipTool>,
    pub notify: CcNotifyLog,
}

impl CcTooltip {
    pub fn new(style: u32, dblclk_ms: u32) -> Self {
        let mut tt = Self {
            style,
            active: true,
            dblclk_ms: if dblclk_ms == 0 {
                CC_TT_DEFAULT_DBLCLK_MS
            } else {
                dblclk_ms
            },
            delay_initial: 0,
            delay_reshow: 0,
            delay_autopop: 0,
            max_tip_width: -1,
            state: CcTooltipState::Idle,
            current_tool: -1,
            active_timer_id: 0,
            timer_deadline_ms: 0,
            last_hide_ms: 0,
            has_last_hide: false,
            last_mouse: CcPoint::default(),
            tip_rect: CcRect::default(),
            tools: Vec::new(),
            notify: CcNotifyLog::default(),
        };
        tt.set_delay_time(TTDT_AUTOMATIC, -1);
        tt
    }

    pub fn set_delay_time(&mut self, flag: u32, duration_ms: i32) {
        let base = if duration_ms < 0 {
            self.dblclk_ms
        } else {
            duration_ms as u32
        };
        match flag {
            TTDT_AUTOMATIC => {
                self.delay_initial = base;
                self.delay_autopop = base * 10;
                self.delay_reshow = base / 5;
            }
            TTDT_INITIAL => {
                self.delay_initial = if duration_ms < 0 {
                    self.dblclk_ms
                } else {
                    duration_ms as u32
                };
            }
            TTDT_AUTOPOP => {
                self.delay_autopop = if duration_ms < 0 {
                    self.dblclk_ms * 10
                } else {
                    duration_ms as u32
                };
            }
            TTDT_RESHOW => {
                self.delay_reshow = if duration_ms < 0 {
                    self.dblclk_ms / 5
                } else {
                    duration_ms as u32
                };
            }
            _ => {}
        }
    }

    pub fn get_delay_time(&self, flag: u32) -> u32 {
        match flag {
            TTDT_INITIAL => self.delay_initial,
            TTDT_AUTOPOP => self.delay_autopop,
            TTDT_RESHOW => self.delay_reshow,
            _ => self.delay_initial,
        }
    }

    pub fn add_tool(&mut self, id: u32, rect: CcRect, text: &str) -> bool {
        if self.tools.len() >= CC_MAX_TT_TOOLS {
            return false;
        }
        self.tools.push(CcTooltipTool {
            used: true,
            id,
            rect,
            text: cc_truncate(text),
        });
        true
    }

    fn hit_test(&self, x: i32, y: i32) -> i32 {
        for (i, tool) in self.tools.iter().enumerate() {
            if tool.used && cc_pt_in_rect(&tool.rect, x, y) {
                return i as i32;
            }
        }
        -1
    }

    fn compute_tip_rect(&mut self, tool_slot: usize) {
        let len = self.tools[tool_slot].text.len() as i32;
        let mut text_w = len * CC_TT_DEFAULT_CHAR_WIDTH;
        let mut lines = 1;
        if self.max_tip_width > 0 && text_w > self.max_tip_width {
            lines = (text_w + self.max_tip_width - 1) / self.max_tip_width;
            text_w = self.max_tip_width;
        }
        let w = text_w + 2 * CC_TT_MARGIN_X;
        let h = lines * CC_TT_DEFAULT_LINE_HEIGHT + 2 * CC_TT_MARGIN_Y;
        self.tip_rect = CcRect {
            left: self.last_mouse.x,
            top: self.last_mouse.y + 18,
            right: self.last_mouse.x + w,
            bottom: self.last_mouse.y + 18 + h,
        };
    }

    pub fn pop(&mut self, now_ms: u64) {
        if self.state == CcTooltipState::Visible {
            self.notify.push(TTN_POP, self.current_tool, 0, 0);
            self.last_hide_ms = now_ms;
            self.has_last_hide = true;
        }
        self.active_timer_id = 0;
        self.timer_deadline_ms = 0;
        self.state = if self.current_tool >= 0 {
            CcTooltipState::Popped
        } else {
            CcTooltipState::Idle
        };
    }

    pub fn activate(&mut self, activate: bool, now_ms: u64) {
        self.active = activate;
        if !activate {
            self.pop(now_ms);
            self.state = CcTooltipState::Idle;
            self.current_tool = -1;
        }
    }

    pub fn relay_event(&mut self, msg: u32, x: i32, y: i32, now_ms: u64) {
        self.last_mouse = CcPoint { x, y };
        if !self.active {
            return;
        }

        if msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN {
            self.pop(now_ms);
            return;
        }

        if msg == WM_MOUSELEAVE {
            if self.state == CcTooltipState::Visible {
                self.notify.push(TTN_POP, self.current_tool, 0, 0);
                self.last_hide_ms = now_ms;
                self.has_last_hide = true;
            }
            self.state = CcTooltipState::Idle;
            self.current_tool = -1;
            self.active_timer_id = 0;
            self.timer_deadline_ms = 0;
            return;
        }

        if msg != WM_MOUSEMOVE {
            return;
        }

        let hit = self.hit_test(x, y);
        if hit < 0 {
            if self.state == CcTooltipState::Visible {
                self.notify.push(TTN_POP, self.current_tool, 0, 0);
                self.last_hide_ms = now_ms;
                self.has_last_hide = true;
            }
            self.state = CcTooltipState::Idle;
            self.current_tool = -1;
            self.active_timer_id = 0;
            self.timer_deadline_ms = 0;
            return;
        }

        match self.state {
            CcTooltipState::Idle => {
                self.current_tool = hit;
                let within_reshow = self.has_last_hide
                    && now_ms >= self.last_hide_ms
                    && (now_ms - self.last_hide_ms) <= self.delay_reshow as u64;
                if within_reshow {
                    self.state = CcTooltipState::PendingReshow;
                    self.active_timer_id = ID_TT_TIMER_RESHOW;
                    self.timer_deadline_ms = now_ms + self.delay_reshow as u64;
                } else {
                    self.state = CcTooltipState::PendingInitial;
                    self.active_timer_id = ID_TT_TIMER_INITIAL;
                    self.timer_deadline_ms = now_ms + self.delay_initial as u64;
                }
            }
            CcTooltipState::PendingInitial => {
                if hit != self.current_tool {
                    self.current_tool = hit;
                    self.active_timer_id = ID_TT_TIMER_INITIAL;
                    self.timer_deadline_ms = now_ms + self.delay_initial as u64;
                }
            }
            CcTooltipState::Visible => {
                if hit != self.current_tool {
                    self.notify.push(TTN_POP, self.current_tool, 0, 0);
                    self.last_hide_ms = now_ms;
                    self.has_last_hide = true;
                    self.current_tool = hit;
                    self.state = CcTooltipState::PendingReshow;
                    self.active_timer_id = ID_TT_TIMER_RESHOW;
                    self.timer_deadline_ms = now_ms + self.delay_reshow as u64;
                }
            }
            CcTooltipState::PendingReshow => {
                if hit != self.current_tool {
                    self.current_tool = hit;
                    self.active_timer_id = ID_TT_TIMER_RESHOW;
                    self.timer_deadline_ms = now_ms + self.delay_reshow as u64;
                }
            }
            CcTooltipState::Popped => {
                if hit != self.current_tool {
                    self.current_tool = hit;
                    self.state = CcTooltipState::PendingReshow;
                    self.active_timer_id = ID_TT_TIMER_RESHOW;
                    self.timer_deadline_ms = now_ms + self.delay_reshow as u64;
                }
            }
        }
    }

    pub fn tick(&mut self, now_ms: u64) -> bool {
        if !self.active || self.active_timer_id == 0 || now_ms < self.timer_deadline_ms {
            return false;
        }

        if self.state == CcTooltipState::PendingInitial
            || self.state == CcTooltipState::PendingReshow
        {
            let slot = self.current_tool;
            if slot < 0 || (slot as usize) >= self.tools.len() || !self.tools[slot as usize].used {
                self.state = CcTooltipState::Idle;
                self.active_timer_id = 0;
                return false;
            }
            self.compute_tip_rect(slot as usize);
            self.state = CcTooltipState::Visible;
            self.active_timer_id = ID_TT_TIMER_AUTOPOP;
            self.timer_deadline_ms = now_ms + self.delay_autopop as u64;
            self.notify.push(TTN_SHOW, slot, 0, 0);
            return true;
        }

        if self.state == CcTooltipState::Visible {
            self.notify.push(TTN_POP, self.current_tool, 0, 0);
            self.state = CcTooltipState::Popped;
            self.active_timer_id = 0;
            self.timer_deadline_ms = 0;
            self.last_hide_ms = now_ms;
            self.has_last_hide = true;
            return true;
        }

        false
    }
}

/* ========================================================================= */
/* Unit tests                                                                */
/* ========================================================================= */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_divider_hit_test_and_divopen() {
        let mut hd = CcHeader::new(HDS_HORZ | HDS_BUTTONS | HDS_FULLDRAG);
        assert_eq!(hd.insert_item(0, 100, HDF_LEFT, "Name", 0), 0);
        assert_eq!(hd.insert_item(1, 0, HDF_LEFT, "Collapsed", 0), 1);
        assert_eq!(hd.insert_item(2, 80, HDF_RIGHT, "Size", 0), 2);

        let on_hdr = hd.hit_test(50, 10);
        assert_eq!(on_hdr.flags, HHT_ONHEADER);
        assert_eq!(on_hdr.item, 0);

        /* Right edge of col 0 is x=100; x=98 is on divider of col 0 */
        let on_div = hd.hit_test(98, 10);
        assert_eq!(on_div.flags, HHT_ONDIVIDER);
        assert_eq!(on_div.item, 0);

        /* Just to the right of x=100 (x=102) hits zero-width col 1 as HHT_ONDIVOPEN */
        let on_open = hd.hit_test(102, 10);
        assert_eq!(on_open.flags, HHT_ONDIVOPEN);
        assert_eq!(on_open.item, 1);

        /* Outside vertical header height */
        assert_eq!(hd.hit_test(50, 25).flags, HHT_NOWHERE);
    }

    #[test]
    fn header_divider_drag_fulldrag_and_escape_rollback() {
        let mut hd = CcHeader::new(HDS_HORZ | HDS_FULLDRAG);
        hd.insert_item(0, 100, HDF_LEFT, "Name", 0);
        hd.insert_item(1, 60, HDF_RIGHT, "Size", 0);

        assert!(hd.on_lbutton_down(100, 10));
        assert!(hd.tracking);
        assert!(hd.captured);
        assert_eq!(hd.track_item, 0);

        assert!(hd.on_mouse_move(145));
        assert_eq!(hd.items[0].cxy, 145);
        assert_eq!(hd.track_divider_x, 145);

        /* Cancel with Escape rolls back live width to 100 */
        assert!(hd.cancel_track());
        assert!(!hd.tracking);
        assert!(!hd.captured);
        assert_eq!(hd.items[0].cxy, 100);
    }

    #[test]
    fn header_divider_drag_xor_mode_commits_on_mouse_up() {
        let mut hd = CcHeader::new(HDS_HORZ);
        hd.insert_item(0, 100, HDF_LEFT, "Name", 0);
        hd.insert_item(1, 60, HDF_RIGHT, "Size", 0);

        assert!(hd.on_lbutton_down(100, 8));
        assert!(hd.on_mouse_move(130));
        /* Non-HDS_FULLDRAG keeps item.cxy untouched until button up */
        assert_eq!(hd.items[0].cxy, 100);
        assert_eq!(hd.track_live_cxy, 130);
        assert_eq!(hd.track_divider_x, 130);
        assert_eq!(hd.notify.events.last().unwrap().code, HDN_TRACKA);

        assert!(hd.on_lbutton_up(130));
        assert!(!hd.tracking);
        assert_eq!(hd.items[0].cxy, 130);
        assert!(hd.notify.events.iter().any(|e| e.code == HDN_ENDTRACKA));
        assert!(hd.notify.events.iter().any(|e| e.code == HDN_ITEMCHANGEDA));

        /* Clamping to 0 when dragged far left */
        assert!(hd.on_lbutton_down(130, 8));
        assert!(hd.on_lbutton_up(10));
        assert_eq!(hd.items[0].cxy, 10);
        assert!(hd.on_lbutton_down(10, 8));
        assert!(hd.on_lbutton_up(-50));
        assert_eq!(hd.items[0].cxy, 0);
    }

    #[test]
    fn header_order_array_and_veto() {
        let mut hd = CcHeader::new(HDS_HORZ | HDS_DRAGDROP);
        hd.insert_item(0, 50, HDF_LEFT, "A", 0);
        hd.insert_item(1, 80, HDF_LEFT, "B", 0);
        hd.insert_item(2, 40, HDF_LEFT, "C", 0);

        assert!(hd.set_order_array(&[2, 0, 1]));
        assert_eq!(hd.order_to_index(0), 2);
        assert_eq!(hd.get_item_rect(2).unwrap(), CcRect { left: 0, top: 0, right: 40, bottom: 20 });
        assert_eq!(hd.get_item_rect(0).unwrap(), CcRect { left: 40, top: 0, right: 90, bottom: 20 });
        assert_eq!(hd.get_item_rect(1).unwrap(), CcRect { left: 90, top: 0, right: 170, bottom: 20 });

        hd.veto_begin_track = true;
        assert!(!hd.on_lbutton_down(40, 10));
        assert!(!hd.tracking);
    }

    #[test]
    fn listview_column_layout_autosize_and_subitem_rects() {
        let mut lv = CcListView::new(LVS_REPORT, 400, 300);
        lv.ex_style = LVS_EX_CHECKBOXES;
        lv.icon_width = 16;

        lv.insert_column(0, 120, LVCFMT_LEFT, "Name");
        lv.insert_column(1, 80, LVCFMT_RIGHT, "Size");
        lv.insert_column(2, 100, LVCFMT_LEFT, "Type");

        let r0 = lv.insert_item(0, "kernel32.dll", 10, LVIS_FOCUSED);
        lv.set_subitem_text(r0, 1, "989 KB");
        lv.set_subitem_text(r0, 2, "Application Extension");

        /* LVIR_BOUNDS for subitem 0 spans all columns (120 + 80 + 100 = 300) */
        let row_bounds = lv.get_subitem_rect(0, 0, LVIR_BOUNDS).unwrap();
        assert_eq!(row_bounds, CcRect { left: 0, top: 20, right: 300, bottom: 37 });

        /* LVIR_LABEL for subitem 0 starts after checkbox (16) + icon (16) = 32 */
        let col0_label = lv.get_subitem_rect(0, 0, LVIR_LABEL).unwrap();
        assert_eq!(col0_label, CcRect { left: 32, top: 20, right: 120, bottom: 37 });

        /* Subitem 1 label is padded by CC_LV_SUBITEM_PAD_X (6) */
        let col1_label = lv.get_subitem_rect(0, 1, LVIR_LABEL).unwrap();
        assert_eq!(col1_label, CcRect { left: 126, top: 20, right: 194, bottom: 37 });

        /* Reorder columns [0, 2, 1]: col 2 is now at x=120..220, col 1 at x=220..300 */
        assert!(lv.set_column_order_array(&[0, 2, 1]));
        let col1_moved = lv.get_subitem_rect(0, 1, LVIR_BOUNDS).unwrap();
        assert_eq!(col1_moved, CcRect { left: 220, top: 20, right: 300, bottom: 37 });

        /* LVSCW_AUTOSIZE on col 0: 12 chars * 7 + 12 pad + 16 icon + 16 checkbox = 128 */
        assert!(lv.set_column_width(0, LVSCW_AUTOSIZE));
        assert_eq!(lv.cols[0].cx, 128);
        assert_eq!(lv.header.items[0].cxy, 128);

        /* LVSCW_AUTOSIZE_USEHEADER on last visual col (col 1): stretches to fill 400 - (128 + 100) = 172 */
        assert!(lv.set_column_width(1, LVSCW_AUTOSIZE_USEHEADER));
        assert_eq!(lv.cols[1].cx, 172);
    }

    #[test]
    fn listview_sort_items_and_sort_items_ex_and_auto_sort() {
        let mut lv = CcListView::new(LVS_REPORT | LVS_SORTASCENDING, 300, 200);
        lv.insert_column(0, 150, LVCFMT_LEFT, "Name");
        lv.insert_item(0, "zeta", 30, 0);
        lv.insert_item(0, "Alpha", 10, LVIS_FOCUSED);
        lv.insert_item(0, "beta", 20, 0);

        assert_eq!(lv.items[0].cells[0], "Alpha");
        assert_eq!(lv.items[1].cells[0], "beta");
        assert_eq!(lv.items[2].cells[0], "zeta");
        assert_eq!(lv.focused_index, 0);

        /* LVM_SORTITEMS descending by lparam */
        assert!(lv.sort_items(|a, b, _| (b - a) as i32, 0));
        assert_eq!(lv.items[0].lparam, 30);
        assert_eq!(lv.items[1].lparam, 20);
        assert_eq!(lv.items[2].lparam, 10);
        /* Focus follows "Alpha" (lparam 10) to index 2 */
        assert_eq!(lv.focused_index, 2);

        /* LVM_SORTITEMSEX ascending by current index reversed */
        assert!(lv.sort_items_ex(|idx_a, idx_b, _| (idx_b - idx_a) as i32, 0));
        assert_eq!(lv.items[0].lparam, 10);
        assert_eq!(lv.focused_index, 0);

        /* Header click toggles HDF_SORTUP / HDF_SORTDOWN */
        lv.on_header_click(0);
        assert_ne!(lv.header.items[0].fmt & HDF_SORTUP, 0);
        lv.on_header_click(0);
        assert_ne!(lv.header.items[0].fmt & HDF_SORTDOWN, 0);
    }

    #[test]
    fn treeview_expand_collapse_and_indent_math() {
        let mut tv = CcTreeView::new(TVS_HASBUTTONS | TVS_HASLINES | TVS_LINESATROOT, 300, 200);
        tv.set_indent(10);
        assert_eq!(tv.get_indent(), CC_TV_MIN_INDENT);
        tv.set_indent(24);
        assert_eq!(tv.get_indent(), 24);

        let root = tv.insert_item(TVI_ROOT, TVI_LAST, "Desktop", 1);
        let docs = tv.insert_item(root, TVI_LAST, "Documents", 2);
        let note = tv.insert_item(docs, TVI_LAST, "notes.txt", 3);

        assert_eq!(tv.visible_handles, vec![root]);

        /* Expand root -> root and docs visible */
        assert!(tv.expand(root, TVE_EXPAND));
        assert_eq!(tv.visible_handles, vec![root, docs]);
        assert_eq!(tv.visible_depths, vec![0, 1]);

        /* With TVS_LINESATROOT and indent=24:
         * root (depth 0) indent_px = 1 * 24 = 24
         * docs (depth 1) indent_px = 2 * 24 = 48 */
        let root_rc = tv.get_item_rect(root, true).unwrap();
        assert_eq!(root_rc.left, 24);
        let docs_rc = tv.get_item_rect(docs, true).unwrap();
        assert_eq!(docs_rc.left, 48);
        assert_eq!(docs_rc.top, 16);

        /* Button rect for root (depth 0 with TVS_LINESATROOT): left = 24 - 24 + (24-9)/2 = 7 */
        let btn_rc = tv.get_button_rect(root).unwrap();
        assert_eq!(btn_rc, CcRect { left: 7, top: 3, right: 16, bottom: 12 });
        let ht_btn = tv.hit_test(10, 6);
        assert_eq!(ht_btn.flags, TVHT_ONITEMBUTTON);
        assert_eq!(ht_btn.hitem, root);

        /* Expand docs, select deep child, then collapse root -> selection moves up to root */
        assert!(tv.expand(docs, TVE_EXPAND));
        assert_eq!(tv.visible_handles, vec![root, docs, note]);
        assert!(tv.select_item(note));
        assert_eq!(tv.selected, note);

        assert!(tv.expand(root, TVE_COLLAPSE));
        assert_eq!(tv.visible_handles, vec![root]);
        assert_eq!(tv.selected, root);

        /* TVE_COLLAPSERESET deletes children and clears TVIS_EXPANDEDONCE */
        assert!(tv.expand(root, TVE_COLLAPSE | TVE_COLLAPSERESET));
        assert_eq!(tv.total_count, 1);
    }

    #[test]
    fn tabctrl_adjust_rect_exact_inverse_all_orientations() {
        let styles = [
            TCS_TABS,
            TCS_TABS | TCS_BOTTOM,
            TCS_TABS | TCS_VERTICAL,
            TCS_TABS | TCS_VERTICAL | TCS_RIGHT,
        ];

        for style in styles {
            let mut tc = CcTabCtrl::new(style, 400, 300);
            tc.insert_item(0, "General", 0);
            tc.insert_item(1, "Details", 0);

            let orig = CcRect {
                left: 10,
                top: 20,
                right: 410,
                bottom: 320,
            };
            let mut disp = orig;
            tc.adjust_rect(false, &mut disp);
            assert!(disp.left >= orig.left && disp.top >= orig.top);
            assert!(disp.right <= orig.right && disp.bottom <= orig.bottom);

            let mut roundtrip = disp;
            tc.adjust_rect(true, &mut roundtrip);
            assert_eq!(roundtrip, orig);
        }
    }

    #[test]
    fn tabctrl_multiline_justification_and_row_rotation() {
        let mut tc = CcTabCtrl::new(TCS_TABS | TCS_MULTILINE | TCS_FIXEDWIDTH, 204, 200);
        tc.fixed_width = 90;
        /* Available span = 204 - 4 = 200 -> 2 tabs per row (180 px, justified to 100 each) */
        tc.insert_item(0, "One", 0);
        tc.insert_item(1, "Two", 0);
        tc.insert_item(2, "Three", 0);
        tc.insert_item(3, "Four", 0);

        assert_eq!(tc.row_count, 2);
        /* Initially cur_sel = 0 (logical row 0) -> rotated to bottom tab row (visual row 1) */
        assert_eq!(tc.items[0].row, 1);
        assert_eq!(tc.items[2].row, 0);
        assert_eq!(tc.items[0].rect.right - tc.items[0].rect.left, 100);

        /* Selecting tab 2 rotates its row to visual row 1 */
        assert_eq!(tc.set_cur_sel(2), 0);
        assert_eq!(tc.items[2].row, 1);
        assert_eq!(tc.items[0].row, 0);

        let (hit, flags) = tc.hit_test(10, tc.items[2].rect.top + 5);
        assert_eq!(hit, 2);
        assert_eq!(flags, TCHT_ONITEMLABEL);
    }

    #[test]
    fn tooltip_delay_math_and_initial_reshow_autopop_state_machine() {
        let mut tt = CcTooltip::new(TTS_ALWAYSTIP, 500);
        assert_eq!(tt.get_delay_time(TTDT_INITIAL), 500);
        assert_eq!(tt.get_delay_time(TTDT_AUTOPOP), 5000);
        assert_eq!(tt.get_delay_time(TTDT_RESHOW), 100);

        tt.add_tool(
            1,
            CcRect { left: 0, top: 0, right: 50, bottom: 24 },
            "Save",
        );
        tt.add_tool(
            2,
            CcRect { left: 60, top: 0, right: 110, bottom: 24 },
            "Open File",
        );

        /* Hover tool 0 at t=1000 -> PendingInitial deadline 1500 */
        tt.relay_event(WM_MOUSEMOVE, 10, 10, 1000);
        assert_eq!(tt.state, CcTooltipState::PendingInitial);
        assert_eq!(tt.active_timer_id, ID_TT_TIMER_INITIAL);
        assert_eq!(tt.timer_deadline_ms, 1500);

        /* Mouse jiggle inside tool 0 at t=1200 does NOT reset initial deadline */
        tt.relay_event(WM_MOUSEMOVE, 12, 10, 1200);
        assert_eq!(tt.timer_deadline_ms, 1500);

        /* Tick at t=1500 -> Visible, TTN_SHOW, autopop deadline 6500 */
        assert!(tt.tick(1500));
        assert_eq!(tt.state, CcTooltipState::Visible);
        assert_eq!(tt.active_timer_id, ID_TT_TIMER_AUTOPOP);
        assert_eq!(tt.timer_deadline_ms, 6500);
        assert_eq!(tt.notify.events.last().unwrap().code, TTN_SHOW);

        /* Move directly to tool 1 at t=2000 -> TTN_POP then PendingReshow (100 ms -> 2100) */
        tt.relay_event(WM_MOUSEMOVE, 70, 10, 2000);
        assert_eq!(tt.state, CcTooltipState::PendingReshow);
        assert_eq!(tt.active_timer_id, ID_TT_TIMER_RESHOW);
        assert_eq!(tt.timer_deadline_ms, 2100);
        assert_eq!(tt.notify.events.last().unwrap().code, TTN_POP);

        /* Tick at t=2100 -> Visible on tool 1, autopop at 7100 */
        assert!(tt.tick(2100));
        assert_eq!(tt.state, CcTooltipState::Visible);
        assert_eq!(tt.current_tool, 1);

        /* Autopop fires at t=7100 -> Popped; moving inside tool 1 stays Popped */
        assert!(tt.tick(7100));
        assert_eq!(tt.state, CcTooltipState::Popped);
        tt.relay_event(WM_MOUSEMOVE, 75, 10, 7200);
        assert_eq!(tt.state, CcTooltipState::Popped);

        /* Leave all tools -> Idle; re-enter after reshow grace window uses TTDT_INITIAL */
        tt.relay_event(WM_MOUSEMOVE, 200, 200, 7500);
        assert_eq!(tt.state, CcTooltipState::Idle);
        tt.relay_event(WM_MOUSEMOVE, 10, 10, 8000);
        assert_eq!(tt.state, CcTooltipState::PendingInitial);
        assert_eq!(tt.timer_deadline_ms, 8500);
    }
}
