//! Reassembled Windows `comdlg32.dll` `GetOpenFileNameW` and `GetSaveFileNameW`
//! Explorer File Open / Save dialogs (`NEWFILEOPENORD` ID 1547, `NEWFILEOPENV2ORD`
//! ID 1548, and classic `FILEOPENORD` ID 1536).
//!
//! Embeds authentic Windows 2000/XP `RT_DIALOG` templates (`RecompDialogSpec` and
//! `RecompControlSpec` arrays) matching `comdlg32.dll` resources (`dlgs.h`,
//! `fileopen.dlg`), full `OPENFILENAMEW` semantics (double-NUL filter parsing,
//! DOS/Win32 wildcard matching, `OFN_ALLOWMULTISELECT`, `OFN_EXPLORER`,
//! `OFN_FILEMUSTEXIST`, `OFN_OVERWRITEPROMPT`, `OFN_PATHMUSTEXIST`,
//! `OFN_CREATEPROMPT`, `OFN_HIDEREADONLY`, `OFN_READONLY`, `OFN_NOREADONLYRETURN`,
//! `OFN_EXTENSIONDIFFERENT`, `lpstrDefExt`, `nFileOffset`, `nFileExtension`,
//! `CommDlgExtendedError` codes `FNERR_BUFFERTOOSMALL` and `FNERR_INVALIDFILENAME`),
//! interactive `DlgProc` dispatch, `CDM_*`/`CDN_*` Explorer hook messages,
//! `RecompDialogTree` layout via `DialogBaseUnits`, and `render_rgba32` rendering
//! for `notepad`, `mspaint`, `wordpad`, and `clipbrd`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{TextStyle, draw_text_rgba32};
use crate::recomp::uxtheme::{self, ControlState, ThemeEra, ThemePart, ThemeRect};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    dialog_bg_for_era,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (comdlg32.dll / dlgs.h / fileopen.dlg)
// ============================================================================

pub const PE_FILE_NAME: &str = "comdlg32.dll";
pub const EXPORT_GET_OPEN_FILE_NAME_W: &str = "GetOpenFileNameW";
pub const EXPORT_GET_SAVE_FILE_NAME_W: &str = "GetSaveFileNameW";
pub const EXPORT_COMM_DLG_EXTENDED_ERROR: &str = "CommDlgExtendedError";

// Dialog template ordinals (dlgs.h)
pub const FILEOPENORD: u32 = 1536;
pub const MULTIFILEOPENORD: u32 = 1537;
pub const NEWFILEOPENORD: u32 = 1547;
pub const NEWFILEOPENV2ORD: u32 = 1548;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;

// Control IDs from Win32 dlgs.h (exact hex values)
pub const PSH_HELP: u32 = 0x040E; // pshHelp (1038)
pub const CHX1: u32 = 0x0410; // chx1 (1040): Open as read-only
pub const STC1: u32 = 0x0440; // stc1 (1088): Legacy File name label
pub const STC2: u32 = 0x0441; // stc2 (1089): Files of type / Save as type
pub const STC3: u32 = 0x0442; // stc3 (1090): File name
pub const STC4: u32 = 0x0443; // stc4 (1091): Look in / Save in
pub const LST1: u32 = 0x0460; // lst1 (1120): File list SysListView32
pub const LST2: u32 = 0x0461; // lst2 (1121): Folder list / SHELLDLL_DefView host
pub const CMB1: u32 = 0x0470; // cmb1 (1136): Files of type combobox
pub const CMB2: u32 = 0x0471; // cmb2 (1137): Look in / Save in ComboBoxEx32
pub const CMB13: u32 = 0x047C; // cmb13 (1148): File name ComboBoxEx32 (Win2K/XP)
pub const EDT1: u32 = 0x0480; // edt1 (1152): File name EDIT (legacy/compatible)
pub const CTL1: u32 = 0x04A0; // ctl1 (1184): 5-item XP Places Bar (ToolbarWindow32)

// Navigation toolbar and button IDs (comdlg32 fileopen.c)
pub const IDC_NAV_TOOLBAR: u32 = 0x04A1; // 1185: top navigation ToolbarWindow32
pub const IDTB_BACK: u32 = 40971; // Last Folder Visited
pub const IDTB_UP: u32 = 40961; // Up One Level
pub const IDTB_NEWFOLDER: u32 = 40962; // Create New Folder
pub const IDTB_VIEWMENU: u32 = 40970; // View Menu

// Places Bar synthetic command IDs (ctl1 items 0..=4)
pub const ID_PLACE_RECENT: u32 = 41000;
pub const ID_PLACE_DESKTOP: u32 = 41001;
pub const ID_PLACE_MYDOCS: u32 = 41002;
pub const ID_PLACE_MYCOMPUTER: u32 = 41003;
pub const ID_PLACE_NETWORK: u32 = 41004;

// CSIDL values for the 5-item Windows XP Places Bar
pub const CSIDL_DESKTOP: u16 = 0x0000;
pub const CSIDL_PERSONAL: u16 = 0x0005;
pub const CSIDL_RECENT: u16 = 0x0008;
pub const CSIDL_DRIVES: u16 = 0x0011;
pub const CSIDL_NETWORK: u16 = 0x0012;

// String table IDs (comdlg32.dll RT_STRING)
pub const IDS_OPEN_CAPTION: u32 = 1;
pub const IDS_SAVE_CAPTION: u32 = 2;
pub const IDS_LOOK_IN: u32 = 3;
pub const IDS_SAVE_IN: u32 = 4;
pub const IDS_OPEN_BUTTON: u32 = 5;
pub const IDS_SAVE_BUTTON: u32 = 6;
pub const IDS_FILES_OF_TYPE: u32 = 7;
pub const IDS_SAVE_AS_TYPE: u32 = 8;
pub const IDS_FILE_NOT_FOUND: u32 = 9;
pub const IDS_PATH_NOT_FOUND: u32 = 10;
pub const IDS_OVERWRITE_PROMPT: u32 = 11;
pub const IDS_CREATE_PROMPT: u32 = 12;
pub const IDS_INVALID_FILENAME: u32 = 13;
pub const IDS_READONLY_WARNING: u32 = 14;

// Win32 Window & Control Styles
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_THICKFRAME: u32 = 0x0004_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_BORDER: u32 = 0x0080_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_3DLOOK: u32 = 0x0000_0004;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_CONTEXTHELP: u32 = 0x0000_2000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
const WS_EX_NOPARENTNOTIFY: u32 = 0x0000_0004;

const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_PUSHBUTTON: u32 = 0x0000;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const CBS_DROPDOWN: u32 = 0x0002;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const CBS_AUTOHSCROLL: u32 = 0x0040;
const ES_AUTOHSCROLL: u32 = 0x0080;
const LVS_REPORT: u32 = 0x0001;
const LVS_SHOWSELALWAYS: u32 = 0x0008;
const SS_LEFT: u32 = 0x0000;
const TBSTYLE_FLAT: u32 = 0x0800;
const CCS_NODIVIDER: u32 = 0x0040;
const CCS_NORESIZE: u32 = 0x0004;

// Win32 Messages & Notifications
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;

// Notification codes packed into HIWORD(wParam) of WM_COMMAND
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;
pub const CBN_EDITCHANGE: u16 = 5;

// WM_NOTIFY codes
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD; // (0u32).wrapping_sub(3)
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // (0u32).wrapping_sub(101)

// Virtual key codes
pub const VK_BACK: u32 = 0x08;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_UP: u32 = 0x26;
pub const VK_DOWN: u32 = 0x28;
pub const VK_F5: u32 = 0x74;

// Common Dialog Explorer Messages (CDM_FIRST = WM_USER + 100 = 0x0464)
pub const CDM_FIRST: u32 = 0x0464;
pub const CDM_GETSPEC: u32 = CDM_FIRST;
pub const CDM_GETFILEPATH: u32 = CDM_FIRST + 1;
pub const CDM_GETFOLDERPATH: u32 = CDM_FIRST + 2;
pub const CDM_SETCONTROLTEXT: u32 = CDM_FIRST + 4;
pub const CDM_HIDECONTROL: u32 = CDM_FIRST + 5;
pub const CDM_SETDEFEXT: u32 = CDM_FIRST + 6;

// Common Dialog Explorer Notifications (CDN_FIRST = 0u32.wrapping_sub(601))
pub const CDN_FIRST: u32 = 0xFFFF_FDA7;
pub const CDN_INITDONE: u32 = CDN_FIRST;
pub const CDN_SELCHANGE: u32 = CDN_FIRST.wrapping_sub(1);
pub const CDN_FOLDERCHANGE: u32 = CDN_FIRST.wrapping_sub(2);
pub const CDN_SHAREVIOLATION: u32 = CDN_FIRST.wrapping_sub(3);
pub const CDN_HELP: u32 = CDN_FIRST.wrapping_sub(4);
pub const CDN_FILEOK: u32 = CDN_FIRST.wrapping_sub(5);
pub const CDN_TYPECHANGE: u32 = CDN_FIRST.wrapping_sub(6);

// ============================================================================
// OPENFILENAMEW Flags & CommDlgExtendedError Codes (commdlg.h / cderr.h)
// ============================================================================

pub const OFN_READONLY: u32 = 0x0000_0001;
pub const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
pub const OFN_HIDEREADONLY: u32 = 0x0000_0004;
pub const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
pub const OFN_SHOWHELP: u32 = 0x0000_0010;
pub const OFN_ENABLEHOOK: u32 = 0x0000_0020;
pub const OFN_ENABLETEMPLATE: u32 = 0x0000_0040;
pub const OFN_NOVALIDATE: u32 = 0x0000_0100;
pub const OFN_ALLOWMULTISELECT: u32 = 0x0000_0200;
pub const OFN_EXTENSIONDIFFERENT: u32 = 0x0000_0400;
pub const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
pub const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
pub const OFN_CREATEPROMPT: u32 = 0x0000_2000;
pub const OFN_SHAREAWARE: u32 = 0x0000_4000;
pub const OFN_NOREADONLYRETURN: u32 = 0x0000_8000;
pub const OFN_NOTESTFILECREATE: u32 = 0x0001_0000;
pub const OFN_NONETWORKBUTTON: u32 = 0x0002_0000;
pub const OFN_NOLONGNAMES: u32 = 0x0004_0000;
pub const OFN_EXPLORER: u32 = 0x0008_0000;
pub const OFN_NODEREFERENCELINKS: u32 = 0x0010_0000;
pub const OFN_LONGNAMES: u32 = 0x0020_0000;
pub const OFN_ENABLEINCLUDENOTIFY: u32 = 0x0040_0000;
pub const OFN_ENABLESIZING: u32 = 0x0080_0000;
pub const OFN_DONTADDTORECENT: u32 = 0x0200_0000;
pub const OFN_FORCESHOWHIDDEN: u32 = 0x1000_0000;

pub const OFN_EX_NOPLACESBAR: u32 = 0x0000_0001;

// OPENFILENAMEW struct sizes (32-bit NT4/95 = 76 bytes, Win2K/XP = 88 bytes)
pub const OPENFILENAME_SIZE_VERSION_400W: u32 = 76;
pub const OPENFILENAME_SIZE_WIN2K_W: u32 = 88;

// CommDlgExtendedError codes (cderr.h)
pub const CDERR_OK: u32 = 0x0000;
pub const CDERR_STRUCTSIZE: u32 = 0x0001;
pub const CDERR_INITIALIZATION: u32 = 0x0002;
pub const CDERR_NOTEMPLATE: u32 = 0x0003;
pub const CDERR_NOHINSTANCE: u32 = 0x0004;
pub const CDERR_LOADSTRFAILURE: u32 = 0x0005;
pub const CDERR_FINDRESFAILURE: u32 = 0x0006;
pub const CDERR_LOADRESFAILURE: u32 = 0x0007;
pub const CDERR_LOCKRESFAILURE: u32 = 0x0008;
pub const CDERR_MEMALLOCFAILURE: u32 = 0x0009;
pub const CDERR_MEMLOCKFAILURE: u32 = 0x000A;
pub const CDERR_NOHOOK: u32 = 0x000B;
pub const CDERR_REGISTERMSGFAIL: u32 = 0x000C;
pub const CDERR_DIALOGFAILURE: u32 = 0xFFFF;
pub const FNERR_SUBCLASSFAILURE: u32 = 0x3001;
pub const FNERR_INVALIDFILENAME: u32 = 0x3002;
pub const FNERR_BUFFERTOOSMALL: u32 = 0x3003;

// App command IDs for notepad, mspaint, wordpad, clipbrd integration
pub const NOTEPAD_IDM_OPEN: u32 = 2;
pub const NOTEPAD_IDM_SAVE: u32 = 3;
pub const NOTEPAD_IDM_SAVEAS: u32 = 4;
pub const MSPAINT_ID_FILE_OPEN: u32 = 57601;
pub const MSPAINT_ID_FILE_SAVE: u32 = 57603;
pub const MSPAINT_ID_FILE_SAVE_AS: u32 = 57604;
pub const WORDPAD_ID_FILE_OPEN: u32 = 57601;
pub const WORDPAD_ID_FILE_SAVE: u32 = 57603;
pub const WORDPAD_ID_FILE_SAVE_AS: u32 = 57604;
pub const CLIPBRD_IDM_OPEN: u32 = 101;
pub const CLIPBRD_IDM_SAVEAS: u32 = 102;

// ============================================================================
// Authentic PE RT_DIALOG Templates (NEWFILEOPENORD 1547, FILEOPENORD 1536)
// ============================================================================

/// Windows XP/2000 `NEWFILEOPENORD` (ID 1547) control array with XP Places Bar (`ctl1`),
/// Look in `ComboBoxEx32` (`cmb2`), navigation toolbar buttons (`IDTB_BACK`, `IDTB_UP`,
/// `IDTB_NEWFOLDER`, `IDTB_VIEWMENU`), `SysListView32` (`lst1`), File name `ComboBoxEx32`
/// (`cmb13`) + compatible `EDIT` (`edt1`), Files of type (`cmb1`), Open as read-only
/// (`chx1`), `IDOK`, `IDCANCEL`, and `pshHelp`.
pub const NEWFILEOPENORD_CONTROLS: &[RecompControlSpec] = &[
    // Top row: Look in / Save in label + ComboBoxEx32 + 4 navigation toolbar buttons
    RecompControlSpec {
        id: STC4,
        class_name: "STATIC",
        text: "Look &in:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 8,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: CMB2,
        class_name: "ComboBoxEx32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 61,
        y: 6,
        cx: 162,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_NAV_TOOLBAR,
        class_name: "ToolbarWindow32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | TBSTYLE_FLAT | CCS_NODIVIDER | CCS_NORESIZE,
        ex_style: 0,
        x: 229,
        y: 5,
        cx: 120,
        cy: 16,
    },
    RecompControlSpec {
        id: IDTB_BACK,
        class_name: "BUTTON",
        text: "<",
        style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
        ex_style: 0,
        x: 230,
        y: 6,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDTB_UP,
        class_name: "BUTTON",
        text: "^",
        style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
        ex_style: 0,
        x: 249,
        y: 6,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDTB_NEWFOLDER,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
        ex_style: 0,
        x: 268,
        y: 6,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDTB_VIEWMENU,
        class_name: "BUTTON",
        text: "V",
        style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
        ex_style: 0,
        x: 287,
        y: 6,
        cx: 18,
        cy: 14,
    },
    // Left XP Places Bar (ctl1: 5-item ToolbarWindow32)
    RecompControlSpec {
        id: CTL1,
        class_name: "ToolbarWindow32",
        text: "Places Bar",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | TBSTYLE_FLAT | CCS_NODIVIDER | CCS_NORESIZE,
        ex_style: WS_EX_CLIENTEDGE,
        x: 4,
        y: 24,
        cx: 53,
        cy: 196,
    },
    // Main Explorer shell file list (SysListView32 lst1)
    RecompControlSpec {
        id: LST1,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 61,
        y: 24,
        cx: 288,
        cy: 148,
    },
    // Bottom section: File name label + ComboBoxEx32 (cmb13) + compatible EDIT (edt1)
    RecompControlSpec {
        id: STC3,
        class_name: "STATIC",
        text: "File &name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 61,
        y: 179,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: CMB13,
        class_name: "ComboBoxEx32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN | CBS_AUTOHSCROLL,
        ex_style: 0,
        x: 112,
        y: 177,
        cx: 175,
        cy: 68,
    },
    RecompControlSpec {
        id: EDT1,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_TABSTOP | ES_AUTOHSCROLL, // Hidden in Explorer mode, synced with cmb13
        ex_style: WS_EX_CLIENTEDGE,
        x: 112,
        y: 177,
        cx: 175,
        cy: 12,
    },
    // Files of type / Save as type label + ComboBox (cmb1)
    RecompControlSpec {
        id: STC2,
        class_name: "STATIC",
        text: "Files of &type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 61,
        y: 196,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: CMB1,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 112,
        y: 194,
        cx: 175,
        cy: 68,
    },
    // Open as read-only checkbox (chx1)
    RecompControlSpec {
        id: CHX1,
        class_name: "BUTTON",
        text: "Open as &read-only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 112,
        y: 211,
        cx: 96,
        cy: 10,
    },
    // Action buttons: Open/Save (IDOK), Cancel (IDCANCEL), Help (pshHelp)
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Open",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_GROUP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 294,
        y: 176,
        cx: 55,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 294,
        y: 194,
        cx: 55,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_TABSTOP | BS_PUSHBUTTON, // Shown only when OFN_SHOWHELP is set
        ex_style: 0,
        x: 294,
        y: 211,
        cx: 55,
        cy: 14,
    },
];

/// Authentic Windows XP/2000 `NEWFILEOPENORD` (ID 1547) `RecompDialogSpec`.
pub const NEWFILEOPENORD_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: NEWFILEOPENORD,
    title: "Open",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CAPTION
        | WS_SYSMENU
        | WS_THICKFRAME
        | WS_CLIPSIBLINGS
        | WS_CLIPCHILDREN
        | DS_MODALFRAME
        | DS_3DLOOK
        | DS_SETFONT
        | DS_CONTEXTHELP,
    ex_style: WS_EX_NOPARENTNOTIFY,
    x: 0,
    y: 0,
    cx: 356,
    cy: 228,
    controls: NEWFILEOPENORD_CONTROLS,
};

/// Authentic Windows XP `NEWFILEOPENV2ORD` (ID 1548) alias spec.
pub const NEWFILEOPENV2ORD_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: NEWFILEOPENV2ORD,
    ..NEWFILEOPENORD_SPEC
};

/// Classic NT4 / Win95 `FILEOPENORD` (ID 1536) controls for non-`OFN_EXPLORER` callers.
pub const FILEOPENORD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: STC3,
        class_name: "STATIC",
        text: "File &Name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 76,
        cy: 9,
    },
    RecompControlSpec {
        id: EDT1,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 6,
        y: 16,
        cx: 90,
        cy: 12,
    },
    RecompControlSpec {
        id: LST1,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 6,
        y: 32,
        cx: 90,
        cy: 68,
    },
    RecompControlSpec {
        id: STC4,
        class_name: "STATIC",
        text: "&Folders:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 110,
        y: 6,
        cx: 96,
        cy: 9,
    },
    RecompControlSpec {
        id: LST2,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 110,
        y: 32,
        cx: 92,
        cy: 68,
    },
    RecompControlSpec {
        id: STC2,
        class_name: "STATIC",
        text: "List Files of &Type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 104,
        cx: 90,
        cy: 9,
    },
    RecompControlSpec {
        id: CMB1,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 6,
        y: 114,
        cx: 90,
        cy: 36,
    },
    RecompControlSpec {
        id: CMB2,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 110,
        y: 114,
        cx: 92,
        cy: 68,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_GROUP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 24,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 46,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: CHX1,
        class_name: "BUTTON",
        text: "&Read Only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 208,
        y: 68,
        cx: 50,
        cy: 12,
    },
];

pub const FILEOPENORD_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: FILEOPENORD,
    title: "Open",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_3DLOOK | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 264,
    cy: 134,
    controls: FILEOPENORD_CONTROLS,
};

/// `comdlg32.dll` `RT_STRING` table lookup.
pub fn load_string_w(id: u32) -> Option<&'static str> {
    match id {
        IDS_OPEN_CAPTION => Some("Open"),
        IDS_SAVE_CAPTION => Some("Save As"),
        IDS_LOOK_IN => Some("Look &in:"),
        IDS_SAVE_IN => Some("Save &in:"),
        IDS_OPEN_BUTTON => Some("&Open"),
        IDS_SAVE_BUTTON => Some("&Save"),
        IDS_FILES_OF_TYPE => Some("Files of &type:"),
        IDS_SAVE_AS_TYPE => Some("Save as &type:"),
        IDS_FILE_NOT_FOUND => Some("File not found.\nPlease verify the correct file name was given."),
        IDS_PATH_NOT_FOUND => Some("Path does not exist.\nPlease verify the correct path was given."),
        IDS_OVERWRITE_PROMPT => Some("This file already exists.\nDo you want to replace it?"),
        IDS_CREATE_PROMPT => Some("This file does not exist.\nDo you want to create it?"),
        IDS_INVALID_FILENAME => Some("The file name is not valid."),
        IDS_READONLY_WARNING => Some("This file is read-only.\nPlease try again with a different file name."),
        _ => None,
    }
}

// ============================================================================
// OPENFILENAMEW Data Structure & Filter Parsing
// ============================================================================

/// Win32 `OPENFILENAMEW` structure for `GetOpenFileNameW` and `GetSaveFileNameW`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenFileNameW {
    pub l_struct_size: u32,
    pub hwnd_owner: u32,
    pub h_instance: u32,
    /// Double-NUL-terminated filter string: `"Text Files (*.txt)\0*.txt\0All Files (*.*)\0*.*\0\0"`.
    pub lpstr_filter: Option<String>,
    pub lpstr_custom_filter: Option<String>,
    pub n_max_cust_filter: u32,
    /// 1-based index into `lpstr_filter` pairs.
    pub n_filter_index: u32,
    /// Input/output file path buffer. For `OFN_ALLOWMULTISELECT | OFN_EXPLORER`,
    /// holds `"dir\0file1\0file2\0\0"` when multiple files are selected.
    pub lpstr_file: String,
    /// Maximum UTF-16 code units (including terminating NULs) that `lpstr_file` can hold.
    pub n_max_file: u32,
    /// Optional output buffer receiving file name + extension without directory path.
    pub lpstr_file_title: String,
    pub n_max_file_title: u32,
    pub lpstr_initial_dir: Option<String>,
    pub lpstr_title: Option<String>,
    pub flags: u32,
    /// 0-based UTF-16 offset from start of `lpstr_file` to the file name.
    pub n_file_offset: u16,
    /// 0-based UTF-16 offset from start of `lpstr_file` to the file extension (0 if none).
    pub n_file_extension: u16,
    /// Default extension appended when the user omits one (without leading dot).
    pub lpstr_def_ext: Option<String>,
    pub l_cust_data: usize,
    pub has_hook: bool,
    pub template_id: Option<u32>,
    pub flags_ex: u32,
}

impl Default for OpenFileNameW {
    fn default() -> Self {
        Self {
            l_struct_size: OPENFILENAME_SIZE_WIN2K_W,
            hwnd_owner: 0,
            h_instance: 0,
            lpstr_filter: Some("All Files (*.*)\0*.*\0\0".to_string()),
            lpstr_custom_filter: None,
            n_max_cust_filter: 0,
            n_filter_index: 1,
            lpstr_file: String::new(),
            n_max_file: 260,
            lpstr_file_title: String::new(),
            n_max_file_title: 260,
            lpstr_initial_dir: None,
            lpstr_title: None,
            flags: OFN_EXPLORER,
            n_file_offset: 0,
            n_file_extension: 0,
            lpstr_def_ext: None,
            l_cust_data: 0,
            has_hook: false,
            template_id: None,
            flags_ex: 0,
        }
    }
}

/// Parsed single entry from an `OPENFILENAMEW.lpstrFilter` double-NUL string.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfnFilterEntry {
    pub description: String,
    pub raw_pattern: String,
    pub patterns: Vec<String>,
}

/// Parses a Win32 double-NUL-terminated `lpstrFilter` string into `(description, patterns)` pairs.
/// Stops at the first empty description (double-NUL terminator) and ignores dangling odd segments.
pub fn parse_ofn_filter(raw: &str) -> Vec<OfnFilterEntry> {
    let mut segments = Vec::new();
    for part in raw.split('\0') {
        if part.is_empty() {
            break;
        }
        segments.push(part);
    }
    let mut out = Vec::with_capacity(segments.len() / 2);
    let mut i = 0;
    while i + 1 < segments.len() {
        let description = segments[i].to_string();
        let raw_pattern = segments[i + 1].to_string();
        let patterns: Vec<String> = raw_pattern
            .split(';')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        out.push(OfnFilterEntry {
            description,
            raw_pattern,
            patterns,
        });
        i += 2;
    }
    out
}

/// Parses a UTF-16 `lpstrFilter` slice terminated by double NUL (`0, 0`).
pub fn parse_ofn_filter_u16(raw: &[u16]) -> Vec<OfnFilterEntry> {
    let mut strings = Vec::new();
    let mut start = 0usize;
    while start < raw.len() {
        if raw[start] == 0 {
            break;
        }
        let mut end = start;
        while end < raw.len() && raw[end] != 0 {
            end += 1;
        }
        strings.push(String::from_utf16_lossy(&raw[start..end]));
        if end >= raw.len() {
            break;
        }
        start = end + 1;
    }
    let mut out = Vec::with_capacity(strings.len() / 2);
    let mut i = 0;
    while i + 1 < strings.len() {
        let description = strings[i].clone();
        let raw_pattern = strings[i + 1].clone();
        let patterns = raw_pattern
            .split(';')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        out.push(OfnFilterEntry {
            description,
            raw_pattern,
            patterns,
        });
        i += 2;
    }
    out
}

/// Win32 case-insensitive wildcard matching (`PathMatchSpecW` semantics for `*` and `?`).
/// Note: `*.*` matches all filenames, including files without a dot, matching Win32 Explorer.
pub fn wildcard_match_single(pattern: &str, name: &str) -> bool {
    let pat_trim = pattern.trim();
    if pat_trim == "*" || pat_trim == "*.*" {
        return true;
    }
    let p: Vec<char> = pat_trim.to_ascii_lowercase().chars().collect();
    let s: Vec<char> = name.to_ascii_lowercase().chars().collect();
    let (mut pi, mut si) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_si: usize = 0;

    while si < s.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            pi += 1;
            star_si = si;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_si += 1;
            si = star_si;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Matches a filename against a list of wildcard patterns (e.g., `["*.bmp", "*.dib", "*.rle"]`).
pub fn wildcard_matches_any(patterns: &[String], name: &str) -> bool {
    if patterns.is_empty() {
        return true;
    }
    patterns.iter().any(|p| wildcard_match_single(p, name))
}

/// Decodes a multi-select `lpstr_file` buffer returned by `GetOpenFileNameW` into full paths.
/// Supports both Explorer double-NUL format (`dir\0f1\0f2\0\0`) and legacy space-separated format.
pub fn decode_multiselect_paths(lpstr_file: &str, explorer_mode: bool) -> Vec<String> {
    if lpstr_file.is_empty() {
        return Vec::new();
    }
    if explorer_mode {
        if lpstr_file.contains('\0') {
            let parts: Vec<&str> = lpstr_file
                .split('\0')
                .take_while(|s| !s.is_empty())
                .collect();
            if parts.len() <= 1 {
                return parts.into_iter().map(str::to_string).collect();
            }
            let dir = parts[0];
            return parts[1..]
                .iter()
                .map(|file| join_win_path(dir, file))
                .collect();
        }
        return vec![lpstr_file.to_string()];
    }

    // Legacy non-Explorer multi-select: space-separated `dir file1 file2`
    let parts: Vec<&str> = lpstr_file.split_whitespace().collect();
    if parts.len() <= 1 {
        return parts.into_iter().map(str::to_string).collect();
    }
    let dir = parts[0];
    parts[1..]
        .iter()
        .map(|file| join_win_path(dir, file))
        .collect()
}

// ============================================================================
// Path Utilities & Filename Validation
// ============================================================================

/// Normalizes slashes to Windows backslashes and collapses redundant separators (preserving UNC `\\`).
pub fn normalize_win_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let is_unc = trimmed.starts_with("\\\\") || trimmed.starts_with("//");
    let replaced = trimmed.replace('/', "\\");
    let mut parts: Vec<&str> = Vec::new();
    let body = if is_unc {
        replaced.trim_start_matches('\\')
    } else {
        replaced.as_str()
    };

    for seg in body.split('\\') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if parts.len() > 1 || (parts.len() == 1 && !parts[0].ends_with(':')) {
                parts.pop();
            }
        } else {
            parts.push(seg);
        }
    }

    if is_unc {
        if parts.is_empty() {
            "\\\\".to_string()
        } else {
            format!("\\\\{}", parts.join("\\"))
        }
    } else if parts.len() == 1 && parts[0].ends_with(':') {
        format!("{}\\", parts[0])
    } else {
        parts.join("\\")
    }
}

/// Joins a Windows directory and child name cleanly without double backslashes.
pub fn join_win_path(dir: &str, child: &str) -> String {
    if dir.is_empty() {
        return normalize_win_path(child);
    }
    if dir.ends_with('\\') {
        normalize_win_path(&format!("{}{}", dir, child))
    } else {
        normalize_win_path(&format!("{}\\{}", dir, child))
    }
}

/// Returns the parent directory of a normalized Windows path, or `None` at a root (`C:\`, `\\Network`).
pub fn parent_win_path(path: &str) -> Option<String> {
    let norm = normalize_win_path(path);
    if norm.len() == 3 && norm.as_bytes()[1] == b':' && norm.as_bytes()[2] == b'\\' {
        return None;
    }
    if norm == "\\\\Network" || norm == "\\\\" {
        return None;
    }
    let idx = norm.rfind('\\')?;
    if idx == 0 {
        return None;
    }
    if idx == 2 && norm.as_bytes()[1] == b':' {
        Some(norm[..=2].to_string())
    } else if norm.starts_with("\\\\") && idx == 1 {
        None
    } else {
        Some(norm[..idx].to_string())
    }
}

/// Splits a path into `(directory, file_name)`.
pub fn split_win_path(path: &str) -> (String, String) {
    let norm = normalize_win_path(path);
    if let Some(idx) = norm.rfind('\\') {
        let dir = if idx == 2 && norm.as_bytes()[1] == b':' {
            norm[..=2].to_string()
        } else {
            norm[..idx].to_string()
        };
        let file = norm[idx + 1..].to_string();
        (dir, file)
    } else {
        (String::new(), norm)
    }
}

/// Returns true if `path` is an absolute Windows path (drive-letter or UNC).
pub fn is_absolute_win_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
        || path.starts_with("\\\\")
        || path.starts_with("//")
}

/// Checks whether a filename component contains forbidden Win32 characters (`< > : " / \ | ? *` or control chars).
pub fn is_valid_win32_filename(name: &str) -> bool {
    if name.is_empty() || name == "." || name == ".." {
        return false;
    }
    if name.ends_with(' ') || name.ends_with('.') {
        return false;
    }
    for ch in name.chars() {
        if (ch as u32) < 0x20 {
            return false;
        }
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            return false;
        }
    }
    true
}

/// Computes Win32 `nFileOffset` and `nFileExtension` (in UTF-16 code units) for a single full path.
pub fn compute_file_offsets(full_path: &str) -> (u16, u16) {
    let file_offset_bytes = match full_path.rfind('\\') {
        Some(idx) => idx + 1,
        None => 0,
    };
    let n_file_offset = full_path[..file_offset_bytes].encode_utf16().count() as u16;
    let file_part = &full_path[file_offset_bytes..];
    let n_file_extension = match file_part.rfind('.') {
        Some(dot) if dot + 1 < file_part.len() => {
            let ext_byte_pos = file_offset_bytes + dot + 1;
            full_path[..ext_byte_pos].encode_utf16().count() as u16
        }
        _ => 0,
    };
    (n_file_offset, n_file_extension)
}

/// Extracts the file extension (without leading dot) if present.
pub fn file_extension(path: &str) -> Option<&str> {
    let name = match path.rfind('\\') {
        Some(i) => &path[i + 1..],
        None => path,
    };
    let dot = name.rfind('.')?;
    if dot + 1 < name.len() {
        Some(&name[dot + 1..])
    } else {
        None
    }
}

// ============================================================================
// XP Places Bar & View Mode Definitions
// ============================================================================

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlacesBarItem {
    pub command_id: u32,
    pub csidl: u16,
    pub label: &'static str,
    pub path: &'static str,
}

/// Authentic 5-item Windows XP Places Bar (`ctl1`).
pub const XP_PLACES_BAR: [PlacesBarItem; 5] = [
    PlacesBarItem {
        command_id: ID_PLACE_RECENT,
        csidl: CSIDL_RECENT,
        label: "My Recent Documents",
        path: "C:\\Documents and Settings\\User\\Recent",
    },
    PlacesBarItem {
        command_id: ID_PLACE_DESKTOP,
        csidl: CSIDL_DESKTOP,
        label: "Desktop",
        path: "C:\\Documents and Settings\\User\\Desktop",
    },
    PlacesBarItem {
        command_id: ID_PLACE_MYDOCS,
        csidl: CSIDL_PERSONAL,
        label: "My Documents",
        path: "C:\\Documents and Settings\\User\\My Documents",
    },
    PlacesBarItem {
        command_id: ID_PLACE_MYCOMPUTER,
        csidl: CSIDL_DRIVES,
        label: "My Computer",
        path: "C:\\",
    },
    PlacesBarItem {
        command_id: ID_PLACE_NETWORK,
        csidl: CSIDL_NETWORK,
        label: "My Network Places",
        path: "\\\\Network",
    },
];

/// Explorer file list (`lst1`) view mode controlled by `IDTB_VIEWMENU`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileListViewMode {
    Thumbnails,
    Tiles,
    Icons,
    List,
    Details,
}

impl FileListViewMode {
    pub fn next(self) -> Self {
        match self {
            Self::Thumbnails => Self::Tiles,
            Self::Tiles => Self::Icons,
            Self::Icons => Self::List,
            Self::List => Self::Details,
            Self::Details => Self::Thumbnails,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Thumbnails => "Thumbnails",
            Self::Tiles => "Tiles",
            Self::Icons => "Icons",
            Self::List => "List",
            Self::Details => "Details",
        }
    }
}

// ============================================================================
// Virtual File System Backend for Dialog Navigation & Validation
// ============================================================================

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VfsEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub read_only: bool,
    pub hidden: bool,
    pub size_bytes: u64,
    pub modified: String,
    pub type_desc: String,
}

/// Case-insensitive Windows virtual file system powering `GetOpenFileNameW` / `GetSaveFileNameW`.
#[derive(Clone, Debug)]
pub struct FileDialogVfs {
    entries: Vec<VfsEntry>,
    current_working_dir: String,
}

impl Default for FileDialogVfs {
    fn default() -> Self {
        Self::with_default_xp_layout()
    }
}

impl FileDialogVfs {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
            current_working_dir: "C:\\Documents and Settings\\User\\My Documents".to_string(),
        }
    }

    /// Populates an authentic Windows XP filesystem tree for Explorer file dialogs.
    pub fn with_default_xp_layout() -> Self {
        let mut vfs = Self::new();
        let dirs = [
            "C:\\",
            "C:\\Documents and Settings",
            "C:\\Documents and Settings\\User",
            "C:\\Documents and Settings\\User\\Desktop",
            "C:\\Documents and Settings\\User\\My Documents",
            "C:\\Documents and Settings\\User\\My Documents\\My Pictures",
            "C:\\Documents and Settings\\User\\Recent",
            "C:\\Program Files",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "\\\\Network",
            "\\\\Network\\Workgroup",
        ];
        for d in dirs {
            vfs.add_dir(d);
        }

        vfs.add_file(
            "C:\\Documents and Settings\\User\\My Documents\\readme.txt",
            1420,
            false,
            false,
            "12/14/2026 09:00 AM",
        );
        vfs.add_file(
            "C:\\Documents and Settings\\User\\My Documents\\notes.txt",
            512,
            false,
            false,
            "12/14/2026 09:15 AM",
        );
        vfs.add_file(
            "C:\\Documents and Settings\\User\\My Documents\\letter.rtf",
            4096,
            false,
            false,
            "12/14/2026 09:30 AM",
        );
        vfs.add_file(
            "C:\\Documents and Settings\\User\\My Documents\\readonly.txt",
            256,
            true,
            false,
            "12/14/2026 09:45 AM",
        );
        vfs.add_file(
            "C:\\Documents and Settings\\User\\My Documents\\desktop.ini",
            128,
            false,
            true,
            "12/14/2026 08:00 AM",
        );
        vfs.add_file(
            "C:\\Documents and Settings\\User\\My Documents\\My Pictures\\bliss.bmp",
            262144,
            false,
            false,
            "12/14/2026 10:00 AM",
        );
        vfs.add_file(
            "C:\\Documents and Settings\\User\\Desktop\\clip.clp",
            2048,
            false,
            false,
            "12/14/2026 10:15 AM",
        );
        vfs.add_file(
            "C:\\Windows\\win.ini",
            320,
            false,
            false,
            "12/14/2026 08:00 AM",
        );
        vfs
    }

    pub fn current_working_dir(&self) -> &str {
        &self.current_working_dir
    }

    pub fn set_current_working_dir(&mut self, dir: &str) {
        let norm = normalize_win_path(dir);
        if self.dir_exists(&norm) {
            self.current_working_dir = norm;
        }
    }

    pub fn add_dir(&mut self, path: &str) {
        let norm = normalize_win_path(path);
        if self.find_entry(&norm).is_some() {
            return;
        }
        let (_, name) = split_win_path(&norm);
        let display_name = if name.is_empty() { norm.clone() } else { name };
        self.entries.push(VfsEntry {
            path: norm,
            name: display_name,
            is_dir: true,
            read_only: false,
            hidden: false,
            size_bytes: 0,
            modified: "12/14/2026 08:00 AM".to_string(),
            type_desc: "File Folder".to_string(),
        });
    }

    pub fn add_file(
        &mut self,
        path: &str,
        size_bytes: u64,
        read_only: bool,
        hidden: bool,
        modified: &str,
    ) {
        let norm = normalize_win_path(path);
        let (dir, name) = split_win_path(&norm);
        if !dir.is_empty() && !self.dir_exists(&dir) {
            self.add_dir(&dir);
        }
        let type_desc = describe_file_type(&name);
        if let Some(existing) = self
            .entries
            .iter_mut()
            .find(|e| e.path.eq_ignore_ascii_case(&norm))
        {
            existing.size_bytes = size_bytes;
            existing.read_only = read_only;
            existing.hidden = hidden;
            existing.modified = modified.to_string();
            existing.type_desc = type_desc;
            return;
        }
        self.entries.push(VfsEntry {
            path: norm,
            name,
            is_dir: false,
            read_only,
            hidden,
            size_bytes,
            modified: modified.to_string(),
            type_desc,
        });
    }

    pub fn find_entry(&self, path: &str) -> Option<&VfsEntry> {
        let norm = normalize_win_path(path);
        self.entries
            .iter()
            .find(|e| e.path.eq_ignore_ascii_case(&norm))
    }

    pub fn dir_exists(&self, path: &str) -> bool {
        self.find_entry(path).is_some_and(|e| e.is_dir)
    }

    pub fn file_exists(&self, path: &str) -> bool {
        self.find_entry(path).is_some_and(|e| !e.is_dir)
    }

    pub fn is_read_only(&self, path: &str) -> bool {
        self.find_entry(path).is_some_and(|e| e.read_only)
    }

    /// Creates `"New Folder"`, `"New Folder (2)"`, etc. inside `parent_dir` and returns its path.
    pub fn create_new_folder(&mut self, parent_dir: &str) -> Option<String> {
        let norm_parent = normalize_win_path(parent_dir);
        if !self.dir_exists(&norm_parent) {
            return None;
        }
        let mut idx = 1u32;
        loop {
            let candidate_name = if idx == 1 {
                "New Folder".to_string()
            } else {
                format!("New Folder ({})", idx)
            };
            let candidate_path = join_win_path(&norm_parent, &candidate_name);
            if self.find_entry(&candidate_path).is_none() {
                self.add_dir(&candidate_path);
                return Some(candidate_path);
            }
            idx += 1;
        }
    }

    /// Lists direct children of `dir`: directories first (always shown unless hidden),
    /// then files matching `patterns`, sorted case-insensitively by name.
    pub fn list_dir(&self, dir: &str, patterns: &[String], show_hidden: bool) -> Vec<VfsEntry> {
        let norm_dir = normalize_win_path(dir);
        let mut dirs = Vec::new();
        let mut files = Vec::new();
        for entry in &self.entries {
            if entry.path.eq_ignore_ascii_case(&norm_dir) {
                continue;
            }
            if entry.hidden && !show_hidden {
                continue;
            }
            let Some(parent) = parent_win_path(&entry.path) else {
                continue;
            };
            if !parent.eq_ignore_ascii_case(&norm_dir) {
                continue;
            }
            if entry.is_dir {
                dirs.push(entry.clone());
            } else if wildcard_matches_any(patterns, &entry.name) {
                files.push(entry.clone());
            }
        }
        dirs.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
        files.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
        dirs.extend(files);
        dirs
    }
}

fn describe_file_type(name: &str) -> String {
    match file_extension(name).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("txt") => "Text Document".to_string(),
        Some("rtf") => "Rich Text Format".to_string(),
        Some("doc") => "Microsoft Word Document".to_string(),
        Some("bmp") | Some("dib") => "Bitmap Image".to_string(),
        Some("png") => "PNG Image".to_string(),
        Some("jpg") | Some("jpeg") => "JPEG Image".to_string(),
        Some("gif") => "GIF Image".to_string(),
        Some("clp") => "Clipboard File".to_string(),
        Some("ini") => "Configuration Settings".to_string(),
        Some("exe") => "Application".to_string(),
        Some(ext) => format!("{} File", ext.to_ascii_uppercase()),
        None => "File".to_string(),
    }
}

// ============================================================================
// Dialog Mode, Prompt State, Hook Notifications & State Machine
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileDialogKind {
    Open,
    Save,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DialogOutcome {
    Running,
    Accepted,
    Cancelled,
    Error(u32),
}

/// Pending modal confirmation or error message box spawned by `comdlg32`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileDialogPrompt {
    OverwriteConfirm { path: String, message: String },
    CreateConfirm { path: String, message: String },
    ErrorBox { code: u32, message: String },
}

/// Recorded `CDN_*` Explorer hook notification dispatched to `lpfnHook`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerNotification {
    pub code: u32,
    pub current_dir: String,
    pub selected_spec: String,
    pub filter_index: u32,
}

/// Live reassembled `comdlg32.dll` Explorer File Open/Save dialog instance.
#[derive(Clone, Debug)]
pub struct ExplorerFileDialog {
    pub kind: FileDialogKind,
    pub ofn: OpenFileNameW,
    pub tree: RecompDialogTree,
    pub filters: Vec<OfnFilterEntry>,
    pub active_filter_index: usize,
    pub custom_wildcard: Option<String>,
    pub current_dir: String,
    pub history_back: Vec<String>,
    pub look_in_entries: Vec<String>,
    pub visible_items: Vec<VfsEntry>,
    pub selected_indices: Vec<usize>,
    pub file_name_text: String,
    pub read_only_checked: bool,
    pub view_mode: FileListViewMode,
    pub places_bar_visible: bool,
    pub active_place_index: Option<usize>,
    pub outcome: DialogOutcome,
    pub extended_error: u32,
    pub required_buffer_chars: u32,
    pub pending_prompt: Option<FileDialogPrompt>,
    pub notifications: Vec<ExplorerNotification>,
    pub last_message: u32,
    pub def_ext_override: Option<String>,
    pub hook_reject_file_ok: bool,
    pub help_requested: bool,
    pub filter_dropdown_open: bool,
    pub look_in_dropdown_open: bool,
}

const COMBO_CLOSED_H: i32 = 20;
const DROPDOWN_ITEM_H: i32 = 18;
const FILE_LIST_HEADER_H: i32 = 18;
const FILE_LIST_ROW_H: i32 = 18;

impl ExplorerFileDialog {
    /// Instantiates a new `GetOpenFileNameW` or `GetSaveFileNameW` dialog from `OpenFileNameW`,
    /// validates `lStructSize`, builds the authentic `RecompDialogTree` via `DialogBaseUnits`,
    /// and dispatches `WM_INITDIALOG`.
    pub fn new(
        kind: FileDialogKind,
        ofn: OpenFileNameW,
        vfs: &FileDialogVfs,
        base_hwnd: u32,
        base_units: DialogBaseUnits,
    ) -> Result<Self, u32> {
        // Validate lStructSize as real comdlg32.dll does
        if ofn.l_struct_size < OPENFILENAME_SIZE_VERSION_400W {
            return Err(CDERR_STRUCTSIZE);
        }
        if ofn.n_max_file == 0 {
            return Err(CDERR_INITIALIZATION);
        }

        let is_explorer = (ofn.flags & OFN_EXPLORER) != 0;
        let spec = if is_explorer {
            if ofn.template_id == Some(NEWFILEOPENV2ORD) {
                &NEWFILEOPENV2ORD_SPEC
            } else {
                &NEWFILEOPENORD_SPEC
            }
        } else {
            &FILEOPENORD_SPEC
        };
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, base_units);

        // Configure title and mode-specific labels
        let default_title = match kind {
            FileDialogKind::Open => load_string_w(IDS_OPEN_CAPTION).unwrap_or("Open"),
            FileDialogKind::Save => load_string_w(IDS_SAVE_CAPTION).unwrap_or("Save As"),
        };
        tree.title = ofn
            .lpstr_title
            .clone()
            .unwrap_or_else(|| default_title.to_string());

        if kind == FileDialogKind::Save {
            tree.set_dlg_item_text(STC4, load_string_w(IDS_SAVE_IN).unwrap_or("Save &in:"));
            tree.set_dlg_item_text(STC2, load_string_w(IDS_SAVE_AS_TYPE).unwrap_or("Save as &type:"));
            tree.set_dlg_item_text(IDOK, load_string_w(IDS_SAVE_BUTTON).unwrap_or("&Save"));
        } else {
            tree.set_dlg_item_text(STC4, load_string_w(IDS_LOOK_IN).unwrap_or("Look &in:"));
            tree.set_dlg_item_text(STC2, load_string_w(IDS_FILES_OF_TYPE).unwrap_or("Files of &type:"));
            tree.set_dlg_item_text(IDOK, load_string_w(IDS_OPEN_BUTTON).unwrap_or("&Open"));
        }

        // Parse filter table
        let mut filters = ofn
            .lpstr_filter
            .as_deref()
            .map(parse_ofn_filter)
            .unwrap_or_default();
        if filters.is_empty() {
            filters.push(OfnFilterEntry {
                description: "All Files (*.*)".to_string(),
                raw_pattern: "*.*".to_string(),
                patterns: vec!["*.*".to_string()],
            });
        }
        let active_filter_index = if ofn.n_filter_index >= 1
            && (ofn.n_filter_index as usize) <= filters.len()
        {
            (ofn.n_filter_index - 1) as usize
        } else {
            0
        };

        // Determine initial directory and initial file name text
        let (initial_dir, initial_file_name) = resolve_initial_location(&ofn, vfs);
        let places_bar_visible = is_explorer && (ofn.flags_ex & OFN_EX_NOPLACESBAR) == 0;
        let read_only_checked = (ofn.flags & OFN_READONLY) != 0;

        let mut dlg = Self {
            kind,
            ofn,
            tree,
            filters,
            active_filter_index,
            custom_wildcard: None,
            current_dir: initial_dir,
            history_back: Vec::new(),
            look_in_entries: Vec::new(),
            visible_items: Vec::new(),
            selected_indices: Vec::new(),
            file_name_text: initial_file_name,
            read_only_checked,
            view_mode: FileListViewMode::List,
            places_bar_visible,
            active_place_index: None,
            outcome: DialogOutcome::Running,
            extended_error: CDERR_OK,
            required_buffer_chars: 0,
            pending_prompt: None,
            notifications: Vec::new(),
            last_message: 0,
            def_ext_override: None,
            hook_reject_file_ok: false,
            help_requested: false,
            filter_dropdown_open: false,
            look_in_dropdown_open: false,
        };

        dlg.dlg_proc(WM_INITDIALOG, 0, 0, &mut vfs.clone());
        dlg.refresh_directory(vfs);
        Ok(dlg)
    }

    /// Active wildcard patterns for filtering `lst1`.
    pub fn active_patterns(&self) -> Vec<String> {
        if let Some(ref custom) = self.custom_wildcard {
            return custom
                .split(';')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
        self.filters
            .get(self.active_filter_index)
            .map(|f| f.patterns.clone())
            .unwrap_or_else(|| vec!["*.*".to_string()])
    }

    /// Rebuilds `look_in_entries`, `visible_items`, `active_place_index`, and syncs all child HWNDs.
    pub fn refresh_directory(&mut self, vfs: &FileDialogVfs) {
        let patterns = self.active_patterns();
        let show_hidden = (self.ofn.flags & OFN_FORCESHOWHIDDEN) != 0;
        self.visible_items = vfs.list_dir(&self.current_dir, &patterns, show_hidden);
        self.selected_indices.clear();

        // Build Look in / Save in hierarchy chain
        let mut chain = Vec::new();
        let mut cur = Some(self.current_dir.clone());
        while let Some(p) = cur {
            chain.push(p.clone());
            cur = parent_win_path(&p);
        }
        chain.reverse();
        self.look_in_entries = chain;

        self.active_place_index = XP_PLACES_BAR
            .iter()
            .position(|p| p.path.eq_ignore_ascii_case(&self.current_dir));

        self.sync_tree_controls();
    }

    /// Synchronizes live `RecompDialogTree` child controls (visibility, enabled state, texts).
    pub fn sync_tree_controls(&mut self) {
        let hide_readonly = (self.ofn.flags & OFN_HIDEREADONLY) != 0;
        let show_help = (self.ofn.flags & OFN_SHOWHELP) != 0;
        let can_go_back = !self.history_back.is_empty();
        let can_go_up = parent_win_path(&self.current_dir).is_some();

        let look_in_display = folder_display_name(&self.current_dir);
        let filter_display = self
            .filters
            .get(self.active_filter_index)
            .map(|f| f.description.clone())
            .unwrap_or_default();

        for child in &mut self.tree.children {
            match child.control_id {
                CMB2 => child.text = look_in_display.clone(),
                CMB13 | EDT1 => child.text = self.file_name_text.clone(),
                CMB1 => child.text = filter_display.clone(),
                CHX1 => {
                    child.visible = !hide_readonly;
                    child.checked = self.read_only_checked;
                }
                PSH_HELP => {
                    child.visible = show_help;
                }
                CTL1 => {
                    child.visible = self.places_bar_visible;
                }
                IDTB_BACK => {
                    child.enabled = can_go_back;
                }
                IDTB_UP => {
                    child.enabled = can_go_up;
                }
                _ => {}
            }
        }
    }

    /// Navigates to `target_dir`, pushing the previous directory to the Back stack.
    pub fn navigate_to(&mut self, target_dir: &str, vfs: &FileDialogVfs) -> bool {
        let norm = normalize_win_path(target_dir);
        if !vfs.dir_exists(&norm) {
            return false;
        }
        if !norm.eq_ignore_ascii_case(&self.current_dir) {
            self.history_back.push(self.current_dir.clone());
            self.current_dir = norm;
            self.refresh_directory(vfs);
            self.push_notification(CDN_FOLDERCHANGE);
        }
        true
    }

    /// Selects a single listview item index (updates `file_name_text` if it is a file).
    pub fn select_item(&mut self, index: usize, extend_multiselect: bool) {
        if index >= self.visible_items.len() {
            return;
        }
        let allow_multi = (self.ofn.flags & OFN_ALLOWMULTISELECT) != 0;
        if extend_multiselect && allow_multi {
            if !self.selected_indices.contains(&index) {
                self.selected_indices.push(index);
            }
        } else {
            self.selected_indices.clear();
            self.selected_indices.push(index);
        }
        self.update_file_name_from_selection();
        self.sync_tree_controls();
        self.push_notification(CDN_SELCHANGE);
    }

    fn update_file_name_from_selection(&mut self) {
        let file_names: Vec<&str> = self
            .selected_indices
            .iter()
            .filter_map(|&idx| self.visible_items.get(idx))
            .filter(|e| !e.is_dir)
            .map(|e| e.name.as_str())
            .collect();

        if file_names.len() == 1 {
            self.file_name_text = file_names[0].to_string();
        } else if file_names.len() > 1 {
            let quoted: Vec<String> = file_names.iter().map(|n| format!("\"{}\"", n)).collect();
            self.file_name_text = quoted.join(" ");
        }
    }

    /// Sets the File Name edit/combo text (`cmb13` / `edt1`) directly.
    pub fn set_file_name_text(&mut self, text: impl Into<String>) {
        self.file_name_text = text.into();
        self.sync_tree_controls();
    }

    /// Selects a filter by 0-based index (`cmb1`) and refreshes the file list.
    pub fn set_filter_index(&mut self, index: usize, vfs: &FileDialogVfs) -> bool {
        if index >= self.filters.len() {
            return false;
        }
        self.active_filter_index = index;
        self.ofn.n_filter_index = (index + 1) as u32;
        self.custom_wildcard = None;
        self.refresh_directory(vfs);
        self.push_notification(CDN_TYPECHANGE);
        true
    }

    /// Answers a pending `OverwriteConfirm`, `CreateConfirm`, or `ErrorBox` modal prompt.
    pub fn answer_prompt(&mut self, button_id: u32, vfs: &mut FileDialogVfs) -> bool {
        let Some(prompt) = self.pending_prompt.take() else {
            return false;
        };
        match prompt {
            FileDialogPrompt::OverwriteConfirm { path, .. }
            | FileDialogPrompt::CreateConfirm { path, .. } => {
                if button_id == IDYES {
                    self.finalize_single_path(&path, vfs);
                }
                true
            }
            FileDialogPrompt::ErrorBox { .. } => true,
        }
    }

    /// Authentic Win32 `DlgProc(hDlg, uMsg, wParam, lParam)` dispatcher.
    /// Returns `true` if the message was handled.
    pub fn dlg_proc(
        &mut self,
        msg: u32,
        w_param: usize,
        l_param: isize,
        vfs: &mut FileDialogVfs,
    ) -> bool {
        self.last_message = msg;
        match msg {
            WM_INITDIALOG => {
                self.sync_tree_controls();
                self.push_notification(CDN_INITDONE);
                true
            }
            WM_COMMAND => {
                let control_id = (w_param & 0xFFFF) as u32;
                let notify_code = ((w_param >> 16) & 0xFFFF) as u16;
                self.handle_wm_command(control_id, notify_code, l_param, vfs)
            }
            WM_NOTIFY => {
                let control_id = w_param as u32;
                let code = l_param as u32;
                self.handle_wm_notify(control_id, code, vfs)
            }
            WM_KEYDOWN => self.handle_wm_keydown(w_param as u32, vfs),
            WM_LBUTTONDOWN => {
                let x = (l_param & 0xFFFF) as i16 as i32;
                let y = ((l_param >> 16) & 0xFFFF) as i16 as i32;
                self.handle_click(x, y, false, vfs)
            }
            WM_LBUTTONDBLCLK => {
                let x = (l_param & 0xFFFF) as i16 as i32;
                let y = ((l_param >> 16) & 0xFFFF) as i16 as i32;
                self.handle_click(x, y, true, vfs)
            }
            WM_DESTROY => {
                if self.outcome == DialogOutcome::Running {
                    self.outcome = DialogOutcome::Cancelled;
                }
                true
            }
            CDM_HIDECONTROL => {
                let cid = w_param as u32;
                if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == cid) {
                    c.visible = false;
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    /// Handles `CDM_*` string-bearing messages (`CDM_GETSPEC`, `CDM_GETFILEPATH`,
    /// `CDM_GETFOLDERPATH`, `CDM_SETCONTROLTEXT`, `CDM_SETDEFEXT`).
    pub fn send_cdm_string(&mut self, msg: u32, control_id: u32, text: Option<&str>) -> Option<String> {
        match msg {
            CDM_GETSPEC => Some(self.file_name_text.clone()),
            CDM_GETFOLDERPATH => Some(self.current_dir.clone()),
            CDM_GETFILEPATH => {
                if self.file_name_text.is_empty() {
                    Some(self.current_dir.clone())
                } else if is_absolute_win_path(&self.file_name_text) {
                    Some(normalize_win_path(&self.file_name_text))
                } else {
                    Some(join_win_path(&self.current_dir, &self.file_name_text))
                }
            }
            CDM_SETCONTROLTEXT => {
                let val = text.unwrap_or("");
                self.tree.set_dlg_item_text(control_id, val);
                if control_id == CMB13 || control_id == EDT1 {
                    self.file_name_text = val.to_string();
                }
                Some(val.to_string())
            }
            CDM_SETDEFEXT => {
                self.def_ext_override = text.map(|s| s.trim_start_matches('.').to_string());
                self.def_ext_override.clone()
            }
            _ => None,
        }
    }

    fn handle_wm_command(
        &mut self,
        control_id: u32,
        notify_code: u16,
        l_param: isize,
        vfs: &mut FileDialogVfs,
    ) -> bool {
        match control_id {
            IDOK => {
                self.handle_ok(vfs);
                true
            }
            IDCANCEL => {
                self.outcome = DialogOutcome::Cancelled;
                self.extended_error = CDERR_OK;
                true
            }
            PSH_HELP => {
                self.help_requested = true;
                self.push_notification(CDN_HELP);
                true
            }
            CHX1 if notify_code == BN_CLICKED => {
                self.read_only_checked = !self.read_only_checked;
                if self.read_only_checked {
                    self.ofn.flags |= OFN_READONLY;
                } else {
                    self.ofn.flags &= !OFN_READONLY;
                }
                self.sync_tree_controls();
                true
            }
            CMB1 if notify_code == CBN_SELCHANGE => {
                let idx = l_param.max(0) as usize;
                self.set_filter_index(idx, vfs)
            }
            CMB2 if notify_code == CBN_SELCHANGE => {
                let idx = l_param.max(0) as usize;
                if let Some(target) = self.look_in_entries.get(idx).cloned() {
                    return self.navigate_to(&target, vfs);
                }
                false
            }
            CMB13 | EDT1 if notify_code == EN_CHANGE || notify_code == CBN_EDITCHANGE => {
                self.sync_tree_controls();
                true
            }
            IDTB_BACK => {
                if let Some(prev) = self.history_back.pop() {
                    if vfs.dir_exists(&prev) {
                        self.current_dir = prev;
                        self.refresh_directory(vfs);
                        self.push_notification(CDN_FOLDERCHANGE);
                        return true;
                    }
                }
                false
            }
            IDTB_UP => {
                if let Some(parent) = parent_win_path(&self.current_dir) {
                    return self.navigate_to(&parent, vfs);
                }
                false
            }
            IDTB_NEWFOLDER => {
                if let Some(new_path) = vfs.create_new_folder(&self.current_dir) {
                    self.refresh_directory(vfs);
                    if let Some(pos) = self
                        .visible_items
                        .iter()
                        .position(|e| e.path.eq_ignore_ascii_case(&new_path))
                    {
                        self.selected_indices = vec![pos];
                    }
                    return true;
                }
                false
            }
            IDTB_VIEWMENU => {
                self.view_mode = self.view_mode.next();
                true
            }
            ID_PLACE_RECENT..=ID_PLACE_NETWORK => {
                let idx = (control_id - ID_PLACE_RECENT) as usize;
                if let Some(place) = XP_PLACES_BAR.get(idx) {
                    return self.navigate_to(place.path, vfs);
                }
                false
            }
            _ => false,
        }
    }

    fn handle_wm_notify(&mut self, control_id: u32, code: u32, vfs: &mut FileDialogVfs) -> bool {
        if control_id != LST1 {
            return false;
        }
        match code {
            LVN_ITEMCHANGED => {
                self.update_file_name_from_selection();
                self.sync_tree_controls();
                self.push_notification(CDN_SELCHANGE);
                true
            }
            NM_DBLCLK => {
                if let Some(&idx) = self.selected_indices.first() {
                    if let Some(entry) = self.visible_items.get(idx).cloned() {
                        if entry.is_dir {
                            return self.navigate_to(&entry.path, vfs);
                        }
                        self.file_name_text = entry.name;
                        self.sync_tree_controls();
                        self.handle_ok(vfs);
                        return true;
                    }
                }
                false
            }
            _ => false,
        }
    }

    fn handle_wm_keydown(&mut self, vk: u32, vfs: &mut FileDialogVfs) -> bool {
        match vk {
            VK_RETURN => {
                self.handle_ok(vfs);
                true
            }
            VK_ESCAPE => {
                if self.filter_dropdown_open || self.look_in_dropdown_open {
                    self.filter_dropdown_open = false;
                    self.look_in_dropdown_open = false;
                } else if self.pending_prompt.is_some() {
                    self.pending_prompt = None;
                } else {
                    self.outcome = DialogOutcome::Cancelled;
                    self.extended_error = CDERR_OK;
                }
                true
            }
            VK_BACK => {
                if let Some(parent) = parent_win_path(&self.current_dir) {
                    return self.navigate_to(&parent, vfs);
                }
                false
            }
            VK_F5 => {
                self.refresh_directory(vfs);
                true
            }
            VK_DOWN => {
                if !self.visible_items.is_empty() {
                    let next = self
                        .selected_indices
                        .last()
                        .map(|&i| (i + 1).min(self.visible_items.len() - 1))
                        .unwrap_or(0);
                    self.select_item(next, false);
                }
                true
            }
            VK_UP => {
                if !self.visible_items.is_empty() {
                    let prev = self
                        .selected_indices
                        .last()
                        .map(|&i| i.saturating_sub(1))
                        .unwrap_or(0);
                    self.select_item(prev, false);
                }
                true
            }
            _ => false,
        }
    }

    /// Bounding rectangle of the open `cmb1` ("Files of type:") dropdown popup, if open.
    pub fn filter_dropdown_rect(&self) -> Option<PxRect> {
        if !self.filter_dropdown_open || self.filters.is_empty() {
            return None;
        }
        let r = self.control_rect(CMB1)?;
        let list_h = (self.filters.len() as i32 * DROPDOWN_ITEM_H + 2).max(DROPDOWN_ITEM_H + 2);
        let max_y = self.tree.client_size.h.max(r.y + COMBO_CLOSED_H + list_h);
        let y = if r.y + COMBO_CLOSED_H + list_h <= max_y {
            r.y + COMBO_CLOSED_H
        } else {
            (r.y - list_h).max(2)
        };
        Some(PxRect {
            x: r.x,
            y,
            w: r.w,
            h: list_h,
        })
    }

    /// Bounding rectangle of the open `cmb2` ("Look in:") dropdown popup, if open.
    pub fn look_in_dropdown_rect(&self) -> Option<PxRect> {
        if !self.look_in_dropdown_open || self.look_in_entries.is_empty() {
            return None;
        }
        let r = self.control_rect(CMB2)?;
        let list_h =
            (self.look_in_entries.len() as i32 * DROPDOWN_ITEM_H + 2).max(DROPDOWN_ITEM_H + 2);
        Some(PxRect {
            x: r.x,
            y: r.y + COMBO_CLOSED_H,
            w: r.w,
            h: list_h,
        })
    }

    fn hit_test_interactive_control(&self, x: i32, y: i32) -> Option<u32> {
        self.tree
            .children
            .iter()
            .rev()
            .find(|c| {
                if !c.visible || !c.enabled || c.control_id == IDC_NAV_TOOLBAR {
                    return false;
                }
                let hit_rect = match c.control_id {
                    CMB1 | CMB2 | CMB13 => PxRect {
                        x: c.rect.x,
                        y: c.rect.y,
                        w: c.rect.w,
                        h: COMBO_CLOSED_H.min(c.rect.h.max(18)),
                    },
                    _ => c.rect,
                };
                hit_rect.contains(x, y)
            })
            .map(|c| c.control_id)
    }

    fn handle_click(&mut self, x: i32, y: i32, double_click: bool, vfs: &mut FileDialogVfs) -> bool {
        // 1. If the "Files of type:" dropdown popup is open, intercept clicks on it first.
        if self.filter_dropdown_open {
            if let Some(popup) = self.filter_dropdown_rect() {
                if popup.contains(x, y) {
                    let idx = ((y - popup.y - 1).max(0) / DROPDOWN_ITEM_H) as usize;
                    self.filter_dropdown_open = false;
                    if idx < self.filters.len() {
                        return self.set_filter_index(idx, vfs);
                    }
                    return true;
                }
            }
            if let Some(r) = self.control_rect(CMB1) {
                let header = PxRect {
                    x: r.x,
                    y: r.y,
                    w: r.w,
                    h: COMBO_CLOSED_H.min(r.h.max(18)),
                };
                if header.contains(x, y) {
                    self.filter_dropdown_open = false;
                    return true;
                }
            }
            self.filter_dropdown_open = false;
        }

        // 2. If the "Look in:" dropdown popup is open, intercept clicks on it first.
        if self.look_in_dropdown_open {
            if let Some(popup) = self.look_in_dropdown_rect() {
                if popup.contains(x, y) {
                    let idx = ((y - popup.y - 1).max(0) / DROPDOWN_ITEM_H) as usize;
                    self.look_in_dropdown_open = false;
                    if let Some(target) = self.look_in_entries.get(idx).cloned() {
                        return self.navigate_to(&target, vfs);
                    }
                    return true;
                }
            }
            if let Some(r) = self.control_rect(CMB2) {
                let header = PxRect {
                    x: r.x,
                    y: r.y,
                    w: r.w,
                    h: COMBO_CLOSED_H.min(r.h.max(18)),
                };
                if header.contains(x, y) {
                    self.look_in_dropdown_open = false;
                    return true;
                }
            }
            self.look_in_dropdown_open = false;
        }

        let Some(cid) = self.hit_test_interactive_control(x, y) else {
            return false;
        };
        match cid {
            CMB1 => {
                self.filter_dropdown_open = !self.filters.is_empty();
                self.look_in_dropdown_open = false;
                true
            }
            CMB2 => {
                self.look_in_dropdown_open = !self.look_in_entries.is_empty();
                self.filter_dropdown_open = false;
                true
            }
            IDOK | IDCANCEL | PSH_HELP | CHX1 | IDTB_BACK | IDTB_UP | IDTB_NEWFOLDER
            | IDTB_VIEWMENU => {
                self.handle_wm_command(cid, BN_CLICKED, 0, vfs)
            }
            CTL1 => {
                if let Some(rect) = self.control_rect(CTL1) {
                    let slot_h = (rect.h / 5).max(1);
                    let idx = ((y - rect.y) / slot_h).clamp(0, 4) as usize;
                    let cmd = ID_PLACE_RECENT + idx as u32;
                    return self.handle_wm_command(cmd, BN_CLICKED, 0, vfs);
                }
                false
            }
            LST1 => {
                if let Some(rect) = self.control_rect(LST1) {
                    let top_offset = if self.view_mode == FileListViewMode::Details {
                        1 + FILE_LIST_HEADER_H
                    } else {
                        1
                    };
                    if y >= rect.y + top_offset {
                        let idx = ((y - rect.y - top_offset) / FILE_LIST_ROW_H) as usize;
                        if idx < self.visible_items.len() {
                            self.select_item(idx, false);
                            if double_click {
                                return self.handle_wm_notify(LST1, NM_DBLCLK, vfs);
                            }
                            return true;
                        }
                    }
                }
                false
            }
            _ => false,
        }
    }

    fn control_rect(&self, control_id: u32) -> Option<PxRect> {
        self.tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.rect)
    }

    /// Core `IDOK` validation and completion logic matching `comdlg32!OnFileNameOK`.
    fn handle_ok(&mut self, vfs: &mut FileDialogVfs) {
        let raw_input = self.file_name_text.trim().to_string();

        // If input is empty and a single directory is selected in lst1, open that directory.
        if raw_input.is_empty() {
            if self.selected_indices.len() == 1 {
                if let Some(entry) = self.visible_items.get(self.selected_indices[0]).cloned() {
                    if entry.is_dir {
                        self.navigate_to(&entry.path, vfs);
                    }
                }
            }
            return;
        }

        // Check for multi-file quoted input (e.g. `"readme.txt" "notes.txt"`)
        if (self.ofn.flags & OFN_ALLOWMULTISELECT) != 0 && raw_input.contains('"') {
            let names = parse_quoted_file_list(&raw_input);
            if names.len() > 1 {
                self.handle_multiselect_ok(&names, vfs);
                return;
            }
        }

        // If user typed a wildcard filter (e.g., `*.txt` or `foo*.bmp`), apply as custom filter.
        if (raw_input.contains('*') || raw_input.contains('?'))
            && !raw_input.contains('<')
            && !raw_input.contains('>')
            && !raw_input.contains('|')
        {
            self.custom_wildcard = Some(raw_input);
            self.refresh_directory(vfs);
            return;
        }

        // Resolve relative or absolute path
        let resolved = if raw_input == ".." {
            parent_win_path(&self.current_dir).unwrap_or_else(|| self.current_dir.clone())
        } else if is_absolute_win_path(&raw_input) {
            normalize_win_path(&raw_input)
        } else {
            join_win_path(&self.current_dir, &raw_input)
        };

        // If the resolved path is an existing directory, navigate into it instead of closing.
        if vfs.dir_exists(&resolved) {
            self.file_name_text.clear();
            self.navigate_to(&resolved, vfs);
            return;
        }

        // Validate filename component unless OFN_NOVALIDATE is set
        let (dir_part, file_part) = split_win_path(&resolved);
        if (self.ofn.flags & OFN_NOVALIDATE) == 0 && !is_valid_win32_filename(&file_part) {
            self.extended_error = FNERR_INVALIDFILENAME;
            self.outcome = DialogOutcome::Error(FNERR_INVALIDFILENAME);
            self.pending_prompt = Some(FileDialogPrompt::ErrorBox {
                code: FNERR_INVALIDFILENAME,
                message: load_string_w(IDS_INVALID_FILENAME)
                    .unwrap_or("The file name is not valid.")
                    .to_string(),
            });
            return;
        }

        // Apply default extension if filename has no extension and lpstrDefExt is set
        let candidate_path = self.apply_default_extension(&dir_part, &file_part);

        // Path existence validation (OFN_PATHMUSTEXIST or OFN_FILEMUSTEXIST)
        let require_path = (self.ofn.flags & (OFN_PATHMUSTEXIST | OFN_FILEMUSTEXIST)) != 0;
        if require_path && !vfs.dir_exists(&dir_part) {
            self.pending_prompt = Some(FileDialogPrompt::ErrorBox {
                code: CDERR_OK,
                message: load_string_w(IDS_PATH_NOT_FOUND)
                    .unwrap_or("Path does not exist.")
                    .to_string(),
            });
            return;
        }

        let exists = vfs.file_exists(&candidate_path);

        // OFN_FILEMUSTEXIST validation
        if (self.ofn.flags & OFN_FILEMUSTEXIST) != 0 && !exists {
            self.pending_prompt = Some(FileDialogPrompt::ErrorBox {
                code: CDERR_OK,
                message: load_string_w(IDS_FILE_NOT_FOUND)
                    .unwrap_or("File not found.")
                    .to_string(),
            });
            return;
        }

        // OFN_NOREADONLYRETURN validation
        if (self.ofn.flags & OFN_NOREADONLYRETURN) != 0 && exists && vfs.is_read_only(&candidate_path)
        {
            self.pending_prompt = Some(FileDialogPrompt::ErrorBox {
                code: CDERR_OK,
                message: load_string_w(IDS_READONLY_WARNING)
                    .unwrap_or("This file is read-only.")
                    .to_string(),
            });
            return;
        }

        // OFN_OVERWRITEPROMPT on Save when file exists
        if self.kind == FileDialogKind::Save
            && (self.ofn.flags & OFN_OVERWRITEPROMPT) != 0
            && exists
        {
            self.pending_prompt = Some(FileDialogPrompt::OverwriteConfirm {
                path: candidate_path,
                message: load_string_w(IDS_OVERWRITE_PROMPT)
                    .unwrap_or("This file already exists.\nDo you want to replace it?")
                    .to_string(),
            });
            return;
        }

        // OFN_CREATEPROMPT on Open when file does not exist
        if self.kind == FileDialogKind::Open
            && (self.ofn.flags & OFN_CREATEPROMPT) != 0
            && !exists
        {
            self.pending_prompt = Some(FileDialogPrompt::CreateConfirm {
                path: candidate_path,
                message: load_string_w(IDS_CREATE_PROMPT)
                    .unwrap_or("This file does not exist.\nDo you want to create it?")
                    .to_string(),
            });
            return;
        }

        self.finalize_single_path(&candidate_path, vfs);
    }

    fn apply_default_extension(&self, dir_part: &str, file_part: &str) -> String {
        let def_ext = self
            .def_ext_override
            .as_deref()
            .or(self.ofn.lpstr_def_ext.as_deref())
            .map(|e| e.trim_start_matches('.'))
            .filter(|e| !e.is_empty());

        if !file_part.contains('.') {
            if let Some(ext) = def_ext {
                return join_win_path(dir_part, &format!("{}.{}", file_part, ext));
            }
        }
        join_win_path(dir_part, file_part)
    }

    fn finalize_single_path(&mut self, full_path: &str, vfs: &mut FileDialogVfs) {
        // UTF-16 length + 1 terminating NUL must fit in nMaxFile
        let needed_u16 = full_path.encode_utf16().count() as u32 + 1;
        if needed_u16 > self.ofn.n_max_file {
            self.extended_error = FNERR_BUFFERTOOSMALL;
            self.required_buffer_chars = needed_u16;
            self.outcome = DialogOutcome::Error(FNERR_BUFFERTOOSMALL);
            return;
        }

        // Dispatch CDN_FILEOK hook notification
        self.push_notification(CDN_FILEOK);
        if self.hook_reject_file_ok {
            return;
        }

        // Compute nFileOffset, nFileExtension, OFN_EXTENSIONDIFFERENT, OFN_READONLY
        let (file_offset, file_ext_offset) = compute_file_offsets(full_path);
        self.ofn.lpstr_file = full_path.to_string();
        self.ofn.n_file_offset = file_offset;
        self.ofn.n_file_extension = file_ext_offset;

        // Populate lpstrFileTitle if caller provided capacity
        let (_, file_title) = split_win_path(full_path);
        if self.ofn.n_max_file_title > 0
            && (file_title.encode_utf16().count() as u32 + 1) <= self.ofn.n_max_file_title
        {
            self.ofn.lpstr_file_title = file_title;
        }

        // Update OFN_EXTENSIONDIFFERENT flag
        let def_ext = self
            .def_ext_override
            .as_deref()
            .or(self.ofn.lpstr_def_ext.as_deref())
            .map(|e| e.trim_start_matches('.'))
            .filter(|e| !e.is_empty());
        if let Some(expected) = def_ext {
            let actual = file_extension(full_path).unwrap_or("");
            if !actual.eq_ignore_ascii_case(expected) {
                self.ofn.flags |= OFN_EXTENSIONDIFFERENT;
            } else {
                self.ofn.flags &= !OFN_EXTENSIONDIFFERENT;
            }
        }

        if self.read_only_checked {
            self.ofn.flags |= OFN_READONLY;
        } else {
            self.ofn.flags &= !OFN_READONLY;
        }

        // Update process CWD unless OFN_NOCHANGEDIR is set
        if (self.ofn.flags & OFN_NOCHANGEDIR) == 0 {
            vfs.set_current_working_dir(&self.current_dir);
        }

        self.extended_error = CDERR_OK;
        self.outcome = DialogOutcome::Accepted;
    }

    fn handle_multiselect_ok(&mut self, file_names: &[String], vfs: &mut FileDialogVfs) {
        let mut validated = Vec::with_capacity(file_names.len());
        for name in file_names {
            if (self.ofn.flags & OFN_NOVALIDATE) == 0 && !is_valid_win32_filename(name) {
                self.extended_error = FNERR_INVALIDFILENAME;
                self.outcome = DialogOutcome::Error(FNERR_INVALIDFILENAME);
                return;
            }
            let full = join_win_path(&self.current_dir, name);
            if (self.ofn.flags & OFN_FILEMUSTEXIST) != 0 && !vfs.file_exists(&full) {
                self.pending_prompt = Some(FileDialogPrompt::ErrorBox {
                    code: CDERR_OK,
                    message: load_string_w(IDS_FILE_NOT_FOUND)
                        .unwrap_or("File not found.")
                        .to_string(),
                });
                return;
            }
            validated.push(name.clone());
        }

        let explorer_mode = (self.ofn.flags & OFN_EXPLORER) != 0;
        let encoded = if explorer_mode {
            let mut s = String::new();
            s.push_str(&self.current_dir);
            s.push('\0');
            for name in &validated {
                s.push_str(name);
                s.push('\0');
            }
            s.push('\0');
            s
        } else {
            let mut parts = Vec::with_capacity(validated.len() + 1);
            parts.push(self.current_dir.clone());
            parts.extend(validated.iter().cloned());
            parts.join(" ")
        };

        let needed_u16 = if explorer_mode {
            encoded.encode_utf16().count() as u32
        } else {
            encoded.encode_utf16().count() as u32 + 1
        };
        if needed_u16 > self.ofn.n_max_file {
            self.extended_error = FNERR_BUFFERTOOSMALL;
            self.required_buffer_chars = needed_u16;
            self.outcome = DialogOutcome::Error(FNERR_BUFFERTOOSMALL);
            return;
        }

        self.push_notification(CDN_FILEOK);
        if self.hook_reject_file_ok {
            return;
        }

        let dir_u16 = self.current_dir.encode_utf16().count() as u16;
        self.ofn.lpstr_file = encoded;
        self.ofn.n_file_offset = dir_u16 + 1;
        self.ofn.n_file_extension = 0;
        self.ofn.lpstr_file_title.clear();

        if (self.ofn.flags & OFN_NOCHANGEDIR) == 0 {
            vfs.set_current_working_dir(&self.current_dir);
        }

        self.extended_error = CDERR_OK;
        self.outcome = DialogOutcome::Accepted;
    }

    fn push_notification(&mut self, code: u32) {
        self.notifications.push(ExplorerNotification {
            code,
            current_dir: self.current_dir.clone(),
            selected_spec: self.file_name_text.clone(),
            filter_index: (self.active_filter_index + 1) as u32,
        });
    }

    /// Renders the Explorer Open/Save dialog to an RGBA32 framebuffer (`width * height * 4` bytes)
    /// using the default Windows XP Luna theme era.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = vec![0u8; (width as usize).saturating_mul(height as usize).saturating_mul(4)];
        self.render_rgba32_themed(&mut buf, width, height, ThemeEra::WinXpLuna);
        buf
    }

    /// Renders the Explorer Open/Save dialog into `buf` (`w * h * 4` RGBA32 bytes) using
    /// `RecompDialogTree::render_rgba32_themed_into` for authentic per-era controls, plus
    /// razor-crisp Places Bar with 16x16 icons, Look in / Save in toolbar with 1px vector icons,
    /// white File List with 16x16 folder/file icons and per-era selection highlights, and modal
    /// confirmation overlays.
    pub fn render_rgba32_themed(&self, buf: &mut [u8], width: u32, height: u32, era: ThemeEra) {
        let w = width as usize;
        let h = height as usize;
        let needed = w.saturating_mul(h).saturating_mul(4);
        if needed == 0 || buf.len() < needed {
            return;
        }

        // 1. Base dialog face + all standard controls via themed RecompDialogTree.
        self.tree.render_rgba32_themed_into(buf, width, height, era);
        let bg = dialog_bg_for_era(era);
        let pal = era.palette();
        let text_style = era.default_text_style();
        let inset = if era == ThemeEra::Classic9x2k { 2 } else { 1 };

        // 2. Crisp Look in / Save in ComboBoxEx32 (cmb2) with 16x16 folder icon.
        if let Some(child) = self
            .tree
            .children
            .iter()
            .find(|c| c.control_id == CMB2 && c.visible)
        {
            let combo_h = 20.min(child.rect.h.max(18));
            let tr = ThemeRect::new(child.rect.x, child.rect.y, child.rect.w, combo_h);
            let st = if child.enabled {
                ControlState::Normal
            } else {
                ControlState::Disabled
            };
            uxtheme::draw_theme_background_rgba32(
                buf,
                w,
                h,
                era,
                ThemePart::ComboBox,
                st,
                tr,
                None,
                0,
            );
            draw_icon_folder_16(buf, w, h, tr.x + 3, tr.y + ((tr.h - 16) / 2).max(1));
            let drop_w = (tr.h - 2).clamp(14, 20).min(tr.w / 2);
            let th = (text_style.size_px.round() as i32).max(9);
            let ty = tr.y + ((tr.h - th) / 2).max(1);
            uxtheme::draw_theme_text_rgba32(
                buf,
                w,
                era,
                st,
                tr.x + 22,
                ty,
                &child.text,
                None,
                tr.right() - drop_w - 3,
            );
        }

        // 3. Crisp top navigation toolbar buttons (Back, Up One Level, New Folder, View Menu)
        // with pixel-aligned 1px vector icons instead of ASCII placeholders.
        for &tb_id in &[IDTB_BACK, IDTB_UP, IDTB_NEWFOLDER, IDTB_VIEWMENU] {
            if let Some(child) = self
                .tree
                .children
                .iter()
                .find(|c| c.control_id == tb_id && c.visible)
            {
                let tr = ThemeRect::new(child.rect.x, child.rect.y, child.rect.w, child.rect.h);
                let enabled = match tb_id {
                    IDTB_BACK => !self.history_back.is_empty(),
                    _ => child.enabled,
                };
                let st = if enabled {
                    ControlState::Normal
                } else {
                    ControlState::Disabled
                };
                uxtheme::draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    st,
                    tr,
                    None,
                    0,
                );
                let fg = if enabled {
                    pal.control_text
                } else {
                    pal.disabled_text
                };
                let cx = tr.x + tr.w / 2;
                let cy = tr.y + tr.h / 2;
                match tb_id {
                    IDTB_BACK => draw_vec_arrow_left(buf, w, h, cx, cy, fg),
                    IDTB_UP => draw_vec_up_folder(buf, w, h, cx, cy, enabled),
                    IDTB_NEWFOLDER => draw_vec_new_folder(buf, w, h, cx, cy, enabled),
                    IDTB_VIEWMENU => draw_vec_view_menu(buf, w, h, cx, cy, fg),
                    _ => {}
                }
            }
        }

        // 4. Crisp 5-item left Places Bar (ctl1) with 16x16 icons and active highlight.
        if self.places_bar_visible {
            if let Some(rect) = self.control_rect(CTL1) {
                let (bar_bg, item_fg, sel_bg, sel_border, sel_fg) = match era {
                    ThemeEra::Win31 | ThemeEra::Classic9x2k => (
                        [0x80, 0x80, 0x80, 0xFF],
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        [0xA4, 0xA4, 0xA4, 0xFF],
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        [0xFF, 0xFF, 0xFF, 0xFF],
                    ),
                    ThemeEra::WinXpLuna => (
                        [0xE6, 0xE2, 0xD3, 0xFF],
                        [0x1A, 0x1A, 0x1A, 0xFF],
                        [0xC1, 0xD2, 0xEE, 0xFF],
                        [0x31, 0x6A, 0xC5, 0xFF],
                        [0x00, 0x00, 0x00, 0xFF],
                    ),
                    ThemeEra::Win7Aero => (
                        [0xF5, 0xF7, 0xFA, 0xFF],
                        [0x1A, 0x1A, 0x1A, 0xFF],
                        [0xCB, 0xE8, 0xF6, 0xFF],
                        [0x26, 0xA0, 0xDA, 0xFF],
                        [0x00, 0x00, 0x00, 0xFF],
                    ),
                    _ => (
                        [0xF8, 0xF8, 0xF8, 0xFF],
                        [0x1B, 0x1B, 0x1B, 0xFF],
                        [0xCC, 0xE8, 0xFF, 0xFF],
                        [0x99, 0xD1, 0xFF, 0xFF],
                        [0x00, 0x00, 0x00, 0xFF],
                    ),
                };
                fill_rect(buf, w, h, rect, bar_bg);
                if matches!(era, ThemeEra::Classic9x2k) {
                    draw_bevel(buf, w, h, rect, false);
                } else {
                    draw_outline_1px(buf, w, h, rect, pal.border);
                }
                let inner_h = (rect.h - inset * 2).max(5);
                let slot_h = (inner_h / 5).max(1);
                for (i, place) in XP_PLACES_BAR.iter().enumerate() {
                    let slot = PxRect {
                        x: rect.x + inset + 2,
                        y: rect.y + inset + 1 + (i as i32) * slot_h,
                        w: (rect.w - inset * 2 - 4).max(1),
                        h: (slot_h - 2).max(1),
                    };
                    let is_active = self.active_place_index == Some(i);
                    if is_active {
                        fill_rect(buf, w, h, slot, sel_bg);
                        draw_outline_1px(buf, w, h, slot, sel_border);
                    }
                    let icon_x = slot.x + ((slot.w - 16) / 2).max(0);
                    let icon_y = slot.y + 4;
                    draw_place_icon_16(buf, w, h, i, icon_x, icon_y);
                    let label_fg = if is_active { sel_fg } else { item_fg };
                    draw_text_rgba32(
                        buf,
                        w,
                        slot.x + 2,
                        icon_y + 18,
                        place.label,
                        label_fg,
                        TextStyle::regular(9.0),
                        slot.x + slot.w - 2,
                    );
                }
            }
        }

        // 5. Crisp white File List (SysListView32 lst1) with 16x16 icons and era selection.
        if let Some(rect) = self.control_rect(LST1) {
            let tr = ThemeRect::new(rect.x, rect.y, rect.w, rect.h);
            uxtheme::draw_theme_background_rgba32(
                buf,
                w,
                h,
                era,
                ThemePart::Edit,
                ControlState::Normal,
                tr,
                None,
                0,
            );

            let inner_x = rect.x + inset;
            let inner_w = (rect.w - inset * 2).max(1);
            let mut cur_y = rect.y + inset;

            if self.view_mode == FileListViewMode::Details && rect.h > 22 {
                let hdr_h = FILE_LIST_HEADER_H;
                let hdr_tr = ThemeRect::new(inner_x, cur_y, inner_w, hdr_h);
                uxtheme::draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    era,
                    ThemePart::ListViewHeader,
                    ControlState::Normal,
                    hdr_tr,
                    None,
                    0,
                );
                let col_size_x = inner_x + (inner_w * 56) / 100;
                let col_type_x = inner_x + (inner_w * 76) / 100;
                let div_col = match era {
                    ThemeEra::Win31 => [0x00, 0x00, 0x00, 0xFF],
                    ThemeEra::Classic9x2k => [0x80, 0x80, 0x80, 0xFF],
                    ThemeEra::WinXpLuna => [0xC7, 0xC5, 0xB2, 0xFF],
                    _ => [0xD5, 0xD5, 0xD5, 0xFF],
                };
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: col_size_x, y: cur_y + 2, w: 1, h: hdr_h - 4 },
                    div_col,
                );
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: col_type_x, y: cur_y + 2, w: 1, h: hdr_h - 4 },
                    div_col,
                );
                let hdr_ty = cur_y + 3;
                draw_text_rgba32(
                    buf,
                    w,
                    inner_x + 5,
                    hdr_ty,
                    "Name",
                    pal.control_text,
                    TextStyle::regular(10.0),
                    col_size_x - 3,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    col_size_x + 5,
                    hdr_ty,
                    "Size",
                    pal.control_text,
                    TextStyle::regular(10.0),
                    col_type_x - 3,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    col_type_x + 5,
                    hdr_ty,
                    "Type",
                    pal.control_text,
                    TextStyle::regular(10.0),
                    inner_x + inner_w - 4,
                );
                cur_y += hdr_h;
            }

            let (sel_bg, sel_border, sel_fg) = match era {
                ThemeEra::Win31 => ([0x00, 0x00, 0x80, 0xFF], None, [0xFF, 0xFF, 0xFF, 0xFF]),
                ThemeEra::Classic9x2k => ([0x0A, 0x24, 0x6A, 0xFF], None, [0xFF, 0xFF, 0xFF, 0xFF]),
                ThemeEra::WinXpLuna => ([0x31, 0x6A, 0xC5, 0xFF], None, [0xFF, 0xFF, 0xFF, 0xFF]),
                ThemeEra::Win7Aero => (
                    [0xCB, 0xE8, 0xF6, 0xFF],
                    Some([0x26, 0xA0, 0xDA, 0xFF]),
                    [0x00, 0x00, 0x00, 0xFF],
                ),
                ThemeEra::Win81Metro | ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => (
                    [0xCC, 0xE8, 0xFF, 0xFF],
                    Some([0x99, 0xD1, 0xFF, 0xFF]),
                    [0x00, 0x00, 0x00, 0xFF],
                ),
            };

            let row_h = FILE_LIST_ROW_H;
            let col_size_x = inner_x + (inner_w * 56) / 100;
            let col_type_x = inner_x + (inner_w * 76) / 100;
            for (idx, item) in self.visible_items.iter().enumerate() {
                if cur_y + row_h > rect.y + rect.h - inset {
                    break;
                }
                let selected = self.selected_indices.contains(&idx);
                let row_rect = PxRect {
                    x: inner_x + 1,
                    y: cur_y,
                    w: (inner_w - 2).max(1),
                    h: row_h,
                };
                if selected {
                    fill_rect(buf, w, h, row_rect, sel_bg);
                    if let Some(sb) = sel_border {
                        draw_outline_1px(buf, w, h, row_rect, sb);
                    }
                }
                if item.is_dir {
                    draw_icon_folder_16(buf, w, h, row_rect.x + 2, cur_y + 1);
                } else {
                    draw_icon_file_16(buf, w, h, row_rect.x + 2, cur_y + 1);
                }
                let text_col = if selected { sel_fg } else { pal.control_text };
                let max_name_x = if self.view_mode == FileListViewMode::Details {
                    col_size_x - 4
                } else {
                    row_rect.x + row_rect.w - 4
                };
                draw_text_rgba32(
                    buf,
                    w,
                    row_rect.x + 21,
                    cur_y + 3,
                    &item.name,
                    text_col,
                    TextStyle::regular(11.0),
                    max_name_x,
                );
                if self.view_mode == FileListViewMode::Details {
                    if !item.is_dir {
                        let kb = ((item.size_bytes + 1023) / 1024).max(1);
                        let sz = format!("{kb} KB");
                        draw_text_rgba32(
                            buf,
                            w,
                            col_size_x + 5,
                            cur_y + 3,
                            &sz,
                            text_col,
                            TextStyle::regular(10.0),
                            col_type_x - 4,
                        );
                    }
                    let kind_label = if item.type_desc.is_empty() {
                        if item.is_dir { "File Folder" } else { "File" }
                    } else {
                        item.type_desc.as_str()
                    };
                    draw_text_rgba32(
                        buf,
                        w,
                        col_type_x + 5,
                        cur_y + 3,
                        kind_label,
                        text_col,
                        TextStyle::regular(10.0),
                        row_rect.x + row_rect.w - 4,
                    );
                }
                cur_y += row_h;
            }
        }

        // 5b. Open "Files of type:" (cmb1) or "Look in:" (cmb2) dropdown popup overlay.
        let (dd_sel_bg, dd_sel_fg) = match era {
            ThemeEra::Win31 => ([0x00, 0x00, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]),
            ThemeEra::Classic9x2k => ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]),
            ThemeEra::WinXpLuna => ([0x31, 0x6A, 0xC5, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]),
            ThemeEra::Win7Aero => ([0xCB, 0xE8, 0xF6, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
            ThemeEra::Win81Metro | ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
                ([0xCC, 0xE8, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
            }
        };
        if let Some(popup) = self.filter_dropdown_rect() {
            fill_rect(buf, w, h, popup, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_outline_1px(buf, w, h, popup, pal.border);
            for (idx, filt) in self.filters.iter().enumerate() {
                let item_r = PxRect {
                    x: popup.x + 1,
                    y: popup.y + 1 + (idx as i32) * DROPDOWN_ITEM_H,
                    w: (popup.w - 2).max(1),
                    h: DROPDOWN_ITEM_H,
                };
                let selected = idx == self.active_filter_index;
                if selected {
                    fill_rect(buf, w, h, item_r, dd_sel_bg);
                }
                let fg = if selected { dd_sel_fg } else { pal.control_text };
                draw_text_rgba32(
                    buf,
                    w,
                    item_r.x + 4,
                    item_r.y + 3,
                    &filt.description,
                    fg,
                    TextStyle::regular(11.0),
                    item_r.x + item_r.w - 4,
                );
            }
        }
        if let Some(popup) = self.look_in_dropdown_rect() {
            fill_rect(buf, w, h, popup, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_outline_1px(buf, w, h, popup, pal.border);
            for (idx, path) in self.look_in_entries.iter().enumerate() {
                let item_r = PxRect {
                    x: popup.x + 1,
                    y: popup.y + 1 + (idx as i32) * DROPDOWN_ITEM_H,
                    w: (popup.w - 2).max(1),
                    h: DROPDOWN_ITEM_H,
                };
                let selected = path.eq_ignore_ascii_case(&self.current_dir);
                if selected {
                    fill_rect(buf, w, h, item_r, dd_sel_bg);
                }
                let indent = (idx as i32 * 8).min(48);
                draw_icon_folder_16(buf, w, h, item_r.x + 3 + indent, item_r.y + 1);
                let fg = if selected { dd_sel_fg } else { pal.control_text };
                let label = folder_display_name(path);
                draw_text_rgba32(
                    buf,
                    w,
                    item_r.x + 22 + indent,
                    item_r.y + 3,
                    &label,
                    fg,
                    TextStyle::regular(11.0),
                    item_r.x + item_r.w - 4,
                );
            }
        }

        // 6. Modal confirmation / error prompt overlay if active.
        if let Some(ref prompt) = self.pending_prompt {
            let msg = match prompt {
                FileDialogPrompt::OverwriteConfirm { message, .. }
                | FileDialogPrompt::CreateConfirm { message, .. }
                | FileDialogPrompt::ErrorBox { message, .. } => message.as_str(),
            };
            let modal = PxRect {
                x: (width as i32 / 2 - 140).max(8),
                y: (height as i32 / 2 - 48).max(8),
                w: 280.min(width as i32 - 16),
                h: 96,
            };
            fill_rect(buf, w, h, modal, bg);
            if matches!(era, ThemeEra::Classic9x2k) {
                draw_bevel(buf, w, h, modal, true);
            } else {
                draw_outline_1px(buf, w, h, modal, pal.border);
            }
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: modal.x + 2,
                    y: modal.y + 2,
                    w: modal.w - 4,
                    h: 18,
                },
                pal.accent,
            );
            draw_text_rgba32(
                buf,
                w,
                modal.x + 6,
                modal.y + 5,
                &self.tree.title,
                pal.accent_text,
                TextStyle::regular(11.0),
                modal.x + modal.w - 6,
            );
            let first_line = msg.lines().next().unwrap_or(msg);
            draw_text_rgba32(
                buf,
                w,
                modal.x + 12,
                modal.y + 30,
                first_line,
                pal.control_text,
                TextStyle::regular(11.0),
                modal.x + modal.w - 12,
            );
        }
    }
}

// ============================================================================
// Top-Level Win32 API Session: GetOpenFileNameW / GetSaveFileNameW / CommDlgExtendedError
// ============================================================================

/// Stateful `comdlg32.dll` session providing `GetOpenFileNameW`, `GetSaveFileNameW`,
/// and `CommDlgExtendedError`, plus built-in presets for `notepad`, `mspaint`, `wordpad`,
/// and `clipbrd`.
#[derive(Clone, Debug)]
pub struct Comdlg32Session {
    pub vfs: FileDialogVfs,
    last_extended_error: u32,
    next_hwnd: u32,
    base_units: DialogBaseUnits,
}

impl Default for Comdlg32Session {
    fn default() -> Self {
        Self {
            vfs: FileDialogVfs::with_default_xp_layout(),
            last_extended_error: CDERR_OK,
            next_hwnd: 0x0002_0000,
            base_units: DialogBaseUnits::TAHOMA_8,
        }
    }
}

impl Comdlg32Session {
    pub fn new(vfs: FileDialogVfs) -> Self {
        Self {
            vfs,
            ..Self::default()
        }
    }

    /// Win32 `CommDlgExtendedError()` returning the last common dialog error code.
    pub fn comm_dlg_extended_error(&self) -> u32 {
        self.last_extended_error
    }

    /// Creates a live interactive `GetOpenFileNameW` dialog instance.
    pub fn begin_open_file_name_w(
        &mut self,
        ofn: OpenFileNameW,
    ) -> Result<ExplorerFileDialog, u32> {
        self.last_extended_error = CDERR_OK;
        let hwnd = self.alloc_hwnd();
        match ExplorerFileDialog::new(FileDialogKind::Open, ofn, &self.vfs, hwnd, self.base_units) {
            Ok(dlg) => Ok(dlg),
            Err(err) => {
                self.last_extended_error = err;
                Err(err)
            }
        }
    }

    /// Creates a live interactive `GetSaveFileNameW` dialog instance.
    pub fn begin_save_file_name_w(
        &mut self,
        ofn: OpenFileNameW,
    ) -> Result<ExplorerFileDialog, u32> {
        self.last_extended_error = CDERR_OK;
        let hwnd = self.alloc_hwnd();
        match ExplorerFileDialog::new(FileDialogKind::Save, ofn, &self.vfs, hwnd, self.base_units) {
            Ok(dlg) => Ok(dlg),
            Err(err) => {
                self.last_extended_error = err;
                Err(err)
            }
        }
    }

    /// Executes `GetOpenFileNameW` synchronously using a caller-supplied driver closure that
    /// interacts with the live `ExplorerFileDialog` (clicks, `dlg_proc`, selection, `IDOK`).
    pub fn get_open_file_name_w<F>(&mut self, ofn: &mut OpenFileNameW, driver: F) -> bool
    where
        F: FnOnce(&mut ExplorerFileDialog, &mut FileDialogVfs),
    {
        self.run_modal(FileDialogKind::Open, ofn, driver)
    }

    /// Executes `GetSaveFileNameW` synchronously using a caller-supplied driver closure.
    pub fn get_save_file_name_w<F>(&mut self, ofn: &mut OpenFileNameW, driver: F) -> bool
    where
        F: FnOnce(&mut ExplorerFileDialog, &mut FileDialogVfs),
    {
        self.run_modal(FileDialogKind::Save, ofn, driver)
    }

    fn run_modal<F>(&mut self, kind: FileDialogKind, ofn: &mut OpenFileNameW, driver: F) -> bool
    where
        F: FnOnce(&mut ExplorerFileDialog, &mut FileDialogVfs),
    {
        self.last_extended_error = CDERR_OK;
        let hwnd = self.alloc_hwnd();
        let mut dlg = match ExplorerFileDialog::new(
            kind,
            ofn.clone(),
            &self.vfs,
            hwnd,
            self.base_units,
        ) {
            Ok(d) => d,
            Err(err) => {
                self.last_extended_error = err;
                return false;
            }
        };

        driver(&mut dlg, &mut self.vfs);

        match dlg.outcome {
            DialogOutcome::Accepted => {
                *ofn = dlg.ofn;
                self.last_extended_error = CDERR_OK;
                true
            }
            DialogOutcome::Cancelled | DialogOutcome::Running => {
                self.last_extended_error = CDERR_OK;
                false
            }
            DialogOutcome::Error(code) => {
                self.last_extended_error = code;
                false
            }
        }
    }

    fn alloc_hwnd(&mut self) -> u32 {
        let h = self.next_hwnd;
        self.next_hwnd += 0x100;
        h
    }
}

// ============================================================================
// Recomp App Dialog Builders (notepad, mspaint, wordpad, clipbrd)
// ============================================================================

/// Builds an authentic `OPENFILENAMEW` for `notepad.exe` (`IDM_OPEN`, `IDM_SAVE`, `IDM_SAVEAS`).
pub fn ofn_for_notepad(command_id: u32, hwnd_owner: u32, current_file: Option<&str>) -> OpenFileNameW {
    let is_save = matches!(command_id, NOTEPAD_IDM_SAVE | NOTEPAD_IDM_SAVEAS);
    OpenFileNameW {
        hwnd_owner,
        lpstr_filter: Some("Text Documents (*.txt)\0*.txt\0All Files\0*.*\0\0".to_string()),
        n_filter_index: 1,
        lpstr_file: current_file.unwrap_or("").to_string(),
        lpstr_title: Some(if is_save { "Save As" } else { "Open" }.to_string()),
        flags: OFN_EXPLORER
            | OFN_HIDEREADONLY
            | if is_save {
                OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST
            } else {
                OFN_FILEMUSTEXIST
            },
        lpstr_def_ext: Some("txt".to_string()),
        ..OpenFileNameW::default()
    }
}

/// Builds an authentic `OPENFILENAMEW` for `mspaint.exe` (`ID_FILE_OPEN`, `ID_FILE_SAVE`, `ID_FILE_SAVE_AS`).
pub fn ofn_for_mspaint(command_id: u32, hwnd_owner: u32, current_file: Option<&str>) -> OpenFileNameW {
    let is_save = matches!(command_id, MSPAINT_ID_FILE_SAVE | MSPAINT_ID_FILE_SAVE_AS);
    let filter = if is_save {
        "24-bit Bitmap (*.bmp;*.dib)\0*.bmp;*.dib\0PNG (*.png)\0*.png\0JPEG (*.jpg;*.jpeg)\0*.jpg;*.jpeg\0GIF (*.gif)\0*.gif\0\0"
    } else {
        "All Picture Files\0*.bmp;*.dib;*.jpg;*.jpeg;*.gif;*.png\0Bitmap Files (*.bmp;*.dib)\0*.bmp;*.dib\0All Files (*.*)\0*.*\0\0"
    };
    OpenFileNameW {
        hwnd_owner,
        lpstr_filter: Some(filter.to_string()),
        n_filter_index: 1,
        lpstr_file: current_file.unwrap_or("").to_string(),
        lpstr_title: Some(if is_save { "Save As" } else { "Open" }.to_string()),
        flags: OFN_EXPLORER
            | OFN_HIDEREADONLY
            | if is_save {
                OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST
            } else {
                OFN_FILEMUSTEXIST
            },
        lpstr_def_ext: Some("bmp".to_string()),
        ..OpenFileNameW::default()
    }
}

/// Builds an authentic `OPENFILENAMEW` for `wordpad.exe`.
pub fn ofn_for_wordpad(command_id: u32, hwnd_owner: u32, current_file: Option<&str>) -> OpenFileNameW {
    let is_save = matches!(command_id, WORDPAD_ID_FILE_SAVE | WORDPAD_ID_FILE_SAVE_AS);
    OpenFileNameW {
        hwnd_owner,
        lpstr_filter: Some(
            "Rich Text Format (*.rtf)\0*.rtf\0Text Document (*.txt)\0*.txt\0All Documents (*.*)\0*.*\0\0"
                .to_string(),
        ),
        n_filter_index: 1,
        lpstr_file: current_file.unwrap_or("").to_string(),
        lpstr_title: Some(if is_save { "Save As" } else { "Open" }.to_string()),
        flags: OFN_EXPLORER
            | OFN_HIDEREADONLY
            | if is_save {
                OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST
            } else {
                OFN_FILEMUSTEXIST
            },
        lpstr_def_ext: Some("rtf".to_string()),
        ..OpenFileNameW::default()
    }
}

/// Builds an authentic `OPENFILENAMEW` for `clipbrd.exe` (`IDM_OPEN`, `IDM_SAVEAS`).
pub fn ofn_for_clipbrd(command_id: u32, hwnd_owner: u32, current_file: Option<&str>) -> OpenFileNameW {
    let is_save = command_id == CLIPBRD_IDM_SAVEAS;
    OpenFileNameW {
        hwnd_owner,
        lpstr_filter: Some("Clipboard Files (*.clp)\0*.clp\0All Files (*.*)\0*.*\0\0".to_string()),
        n_filter_index: 1,
        lpstr_file: current_file.unwrap_or("").to_string(),
        lpstr_title: Some(if is_save { "Save As" } else { "Open" }.to_string()),
        flags: OFN_EXPLORER
            | OFN_HIDEREADONLY
            | if is_save {
                OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST
            } else {
                OFN_FILEMUSTEXIST
            },
        lpstr_def_ext: Some("clp".to_string()),
        ..OpenFileNameW::default()
    }
}

// ============================================================================
// Internal Helpers
// ============================================================================

fn resolve_initial_location(ofn: &OpenFileNameW, vfs: &FileDialogVfs) -> (String, String) {
    // 1. If lpstr_file contains a directory path, split it first.
    if !ofn.lpstr_file.trim().is_empty() {
        let norm = normalize_win_path(&ofn.lpstr_file);
        if vfs.dir_exists(&norm) {
            return (norm, String::new());
        }
        let (dir, file) = split_win_path(&norm);
        if !dir.is_empty() && vfs.dir_exists(&dir) {
            return (dir, file);
        }
        if let Some(ref init_dir) = ofn.lpstr_initial_dir {
            let norm_init = normalize_win_path(init_dir);
            if vfs.dir_exists(&norm_init) {
                return (norm_init, file);
            }
        }
        return (vfs.current_working_dir().to_string(), file);
    }

    // 2. Otherwise honor lpstrInitialDir if it exists.
    if let Some(ref init_dir) = ofn.lpstr_initial_dir {
        let norm_init = normalize_win_path(init_dir);
        if vfs.dir_exists(&norm_init) {
            return (norm_init, String::new());
        }
    }

    // 3. Fallback to process current working directory.
    (vfs.current_working_dir().to_string(), String::new())
}

fn folder_display_name(path: &str) -> String {
    if path.eq_ignore_ascii_case("C:\\") {
        return "Local Disk (C:)".to_string();
    }
    if path.eq_ignore_ascii_case("\\\\Network") {
        return "My Network Places".to_string();
    }
    let (_, name) = split_win_path(path);
    if name.is_empty() {
        path.to_string()
    } else {
        name
    }
}

fn parse_quoted_file_list(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_quotes = false;
    let mut cur = String::new();
    for ch in input.chars() {
        if ch == '"' {
            if in_quotes {
                if !cur.trim().is_empty() {
                    out.push(cur.trim().to_string());
                }
                cur.clear();
                in_quotes = false;
            } else {
                in_quotes = true;
            }
        } else if in_quotes {
            cur.push(ch);
        }
    }
    out
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn draw_bevel(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    let (tl, br) = if raised {
        ([0xFF, 0xFF, 0xFF, 0xFF], [0x40, 0x40, 0x40, 0xFF])
    } else {
        ([0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
    };
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, tl);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, tl);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, br);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, br);
}

fn draw_outline_1px(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

fn put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4]) {
    if x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h {
        let i = (y as usize * w + x as usize) * 4;
        buf[i..i + 4].copy_from_slice(&col);
    }
}

/// Crisp 16x16 classic/XP manila folder icon with tab, highlight, and 1px outline.
fn draw_icon_folder_16(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let border = [0x9C, 0x7A, 0x1A, 0xFF];
    let tab = [0xF6, 0xD5, 0x6A, 0xFF];
    let body = [0xF2, 0xC9, 0x4C, 0xFF];
    let hi = [0xFF, 0xEC, 0xA2, 0xFF];
    // Tab
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 6, h: 3 }, tab);
    draw_outline_1px(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 6, h: 3 }, border);
    // Main folder body
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 14, h: 10 }, body);
    draw_outline_1px(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 14, h: 10 }, border);
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 5, w: 12, h: 1 }, hi);
}

/// Crisp 16x16 white document icon with dog-ear corner and text lines.
fn draw_icon_file_16(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let border = [0x6E, 0x7A, 0x8A, 0xFF];
    let paper = [0xFF, 0xFF, 0xFF, 0xFF];
    let fold = [0xD6, 0xDF, 0xEA, 0xFF];
    let line = [0x90, 0xA0, 0xB4, 0xFF];
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 11, h: 14 }, paper);
    draw_outline_1px(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 11, h: 14 }, border);
    fill_rect(buf, w, h, PxRect { x: x + 9, y: y + 1, w: 4, h: 4 }, fold);
    draw_outline_1px(buf, w, h, PxRect { x: x + 9, y: y + 1, w: 4, h: 4 }, border);
    fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 6, w: 7, h: 1 }, line);
    fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 9, w: 7, h: 1 }, line);
    fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 12, w: 5, h: 1 }, line);
}

/// Crisp 16x16 pixel-aligned icon for each of the 5 XP Places Bar shortcuts.
fn draw_place_icon_16(buf: &mut [u8], w: usize, h: usize, index: usize, x: i32, y: i32) {
    match index {
        0 => {
            // My Recent Documents: file + mini clock badge
            draw_icon_file_16(buf, w, h, x, y);
            fill_rect(buf, w, h, PxRect { x: x + 8, y: y + 8, w: 7, h: 7 }, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_outline_1px(buf, w, h, PxRect { x: x + 8, y: y + 8, w: 7, h: 7 }, [0x2A, 0x5C, 0xA8, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 11, y: y + 9, w: 1, h: 3 }, [0x2A, 0x5C, 0xA8, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 11, y: y + 11, w: 3, h: 1 }, [0x2A, 0x5C, 0xA8, 0xFF]);
        }
        1 => {
            // Desktop: blue screen + taskbar + blotter
            fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 14, h: 11 }, [0x3A, 0x7E, 0xC6, 0xFF]);
            draw_outline_1px(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 14, h: 11 }, [0x1B, 0x45, 0x78, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 10, w: 12, h: 2 }, [0xD4, 0xD0, 0xC8, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 3, y: y + 4, w: 3, h: 3 }, [0xF6, 0xD5, 0x6A, 0xFF]);
        }
        2 => {
            // My Documents: manila folder with blue doc tab
            draw_icon_folder_16(buf, w, h, x, y);
            fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 7, w: 6, h: 5 }, [0xFF, 0xFF, 0xFF, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 6, y: y + 9, w: 4, h: 1 }, [0x31, 0x6A, 0xC5, 0xFF]);
        }
        3 => {
            // My Computer: CRT monitor + base stand
            fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 12, h: 9 }, [0xD8, 0xDC, 0xE4, 0xFF]);
            draw_outline_1px(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 12, h: 9 }, [0x4A, 0x56, 0x68, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 3, w: 8, h: 5 }, [0x2F, 0x7A, 0xC4, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 6, y: y + 10, w: 4, h: 2 }, [0x88, 0x92, 0xA0, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 12, w: 8, h: 2 }, [0xB0, 0xB8, 0xC4, 0xFF]);
        }
        _ => {
            // My Network Places: cyan globe + network cable bar
            fill_rect(buf, w, h, PxRect { x: x + 3, y: y + 1, w: 10, h: 10 }, [0x4B, 0xA3, 0xE3, 0xFF]);
            draw_outline_1px(buf, w, h, PxRect { x: x + 3, y: y + 1, w: 10, h: 10 }, [0x1C, 0x5B, 0x8F, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 3, w: 3, h: 4 }, [0x6C, 0xBD, 0x67, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 9, y: y + 5, w: 3, h: 3 }, [0x6C, 0xBD, 0x67, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 7, y: y + 11, w: 2, h: 2 }, [0x4A, 0x56, 0x68, 0xFF]);
            fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 13, w: 12, h: 1 }, [0x4A, 0x56, 0x68, 0xFF]);
        }
    }
}

/// Crisp 1px left-pointing navigation arrow for `IDTB_BACK`.
fn draw_vec_arrow_left(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, col: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x: cx - 3, y: cy, w: 7, h: 1 }, col);
    put_px(buf, w, h, cx - 2, cy - 1, col);
    put_px(buf, w, h, cx - 1, cy - 2, col);
    put_px(buf, w, h, cx - 2, cy + 1, col);
    put_px(buf, w, h, cx - 1, cy + 2, col);
}

/// Crisp 1px folder with upward bent arrow for `IDTB_UP`.
fn draw_vec_up_folder(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, enabled: bool) {
    let fcol = if enabled { [0xE6, 0xBA, 0x3C, 0xFF] } else { [0xB0, 0xB0, 0xB0, 0xFF] };
    let border = if enabled { [0x88, 0x68, 0x18, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] };
    let arrow = if enabled { [0x1D, 0x7A, 0x2A, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] };
    fill_rect(buf, w, h, PxRect { x: cx - 5, y: cy - 2, w: 10, h: 7 }, fcol);
    draw_outline_1px(buf, w, h, PxRect { x: cx - 5, y: cy - 2, w: 10, h: 7 }, border);
    // Up arrow inside/above
    fill_rect(buf, w, h, PxRect { x: cx, y: cy - 4, w: 1, h: 6 }, arrow);
    put_px(buf, w, h, cx - 1, cy - 3, arrow);
    put_px(buf, w, h, cx + 1, cy - 3, arrow);
    fill_rect(buf, w, h, PxRect { x: cx, y: cy + 1, w: 3, h: 1 }, arrow);
}

/// Crisp 1px folder with green plus badge for `IDTB_NEWFOLDER`.
fn draw_vec_new_folder(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, enabled: bool) {
    let fcol = if enabled { [0xE6, 0xBA, 0x3C, 0xFF] } else { [0xB0, 0xB0, 0xB0, 0xFF] };
    let border = if enabled { [0x88, 0x68, 0x18, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] };
    let plus = if enabled { [0x1D, 0x7A, 0x2A, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] };
    fill_rect(buf, w, h, PxRect { x: cx - 5, y: cy - 2, w: 9, h: 7 }, fcol);
    draw_outline_1px(buf, w, h, PxRect { x: cx - 5, y: cy - 2, w: 9, h: 7 }, border);
    fill_rect(buf, w, h, PxRect { x: cx + 1, y: cy - 4, w: 5, h: 1 }, plus);
    fill_rect(buf, w, h, PxRect { x: cx + 3, y: cy - 6, w: 1, h: 5 }, plus);
}

/// Crisp 1px list-lines + dropdown chevron icon for `IDTB_VIEWMENU`.
fn draw_vec_view_menu(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, col: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x: cx - 5, y: cy - 3, w: 6, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: cx - 5, y: cy, w: 6, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: cx - 5, y: cy + 3, w: 6, h: 1 }, col);
    // Tiny dropdown triangle on right
    fill_rect(buf, w, h, PxRect { x: cx + 3, y: cy - 1, w: 3, h: 1 }, col);
    put_px(buf, w, h, cx + 4, cy, col);
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newfileopenord_dialog_spec_and_tree_layout() {
        assert_eq!(NEWFILEOPENORD_SPEC.res_id, 1547);
        assert_eq!(NEWFILEOPENV2ORD_SPEC.res_id, 1548);
        assert_eq!(FILEOPENORD_SPEC.res_id, 1536);

        let tree = RecompDialogTree::from_spec(
            &NEWFILEOPENORD_SPEC,
            0x0010_0000,
            DialogBaseUnits::TAHOMA_8,
        );
        assert_eq!(tree.dialog_res_id, NEWFILEOPENORD);
        assert!(tree.client_size.w > 400 && tree.client_size.h > 300);

        for required_id in [
            STC4,
            CMB2,
            IDTB_BACK,
            IDTB_UP,
            IDTB_NEWFOLDER,
            IDTB_VIEWMENU,
            CTL1,
            LST1,
            STC3,
            CMB13,
            EDT1,
            STC2,
            CMB1,
            CHX1,
            IDOK,
            IDCANCEL,
            PSH_HELP,
        ] {
            assert!(
                tree.children.iter().any(|c| c.control_id == required_id),
                "missing control id {}",
                required_id
            );
        }
    }

    #[test]
    fn parse_double_nul_filter_strings_and_u16() {
        let raw = "Text Files (*.txt)\0*.txt\0Images\0*.bmp;*.dib;*.png\0All Files (*.*)\0*.*\0\0";
        let entries = parse_ofn_filter(raw);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].description, "Text Files (*.txt)");
        assert_eq!(entries[0].patterns, vec!["*.txt"]);
        assert_eq!(entries[1].patterns, vec!["*.bmp", "*.dib", "*.png"]);
        assert_eq!(entries[2].patterns, vec!["*.*"]);

        let raw_u16: Vec<u16> = raw.encode_utf16().collect();
        assert_eq!(parse_ofn_filter_u16(&raw_u16), entries);
    }

    #[test]
    fn wildcard_matching_dos_semantics() {
        assert!(wildcard_match_single("*.*", "README"));
        assert!(wildcard_match_single("*.*", "notes.txt"));
        assert!(wildcard_match_single("*.TXT", "readme.txt"));
        assert!(wildcard_match_single("note?.txt", "notes.txt"));
        assert!(!wildcard_match_single("note?.txt", "note12.txt"));
        assert!(wildcard_matches_any(
            &["*.bmp".to_string(), "*.png".to_string()],
            "BLISS.BMP"
        ));
        assert!(!wildcard_matches_any(
            &["*.bmp".to_string(), "*.png".to_string()],
            "readme.txt"
        ));
    }

    #[test]
    fn open_file_name_w_basic_selection_and_offsets() {
        let mut session = Comdlg32Session::default();
        let mut ofn = ofn_for_notepad(NOTEPAD_IDM_OPEN, 0x100, None);
        let ok = session.get_open_file_name_w(&mut ofn, |dlg, vfs| {
            // Only .txt files and subdirectories should appear under filter index 1 (*.txt)
            assert!(dlg.visible_items.iter().any(|e| e.name == "readme.txt"));
            assert!(!dlg.visible_items.iter().any(|e| e.name == "letter.rtf"));
            assert!(!dlg.visible_items.iter().any(|e| e.name == "desktop.ini"));

            let idx = dlg
                .visible_items
                .iter()
                .position(|e| e.name == "readme.txt")
                .unwrap();
            dlg.select_item(idx, false);
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
        });

        assert!(ok);
        assert_eq!(session.comm_dlg_extended_error(), CDERR_OK);
        assert_eq!(
            ofn.lpstr_file,
            "C:\\Documents and Settings\\User\\My Documents\\readme.txt"
        );
        assert_eq!(ofn.lpstr_file_title, "readme.txt");
        assert_eq!(
            &ofn.lpstr_file[ofn.n_file_offset as usize..],
            "readme.txt"
        );
        assert_eq!(&ofn.lpstr_file[ofn.n_file_extension as usize..], "txt");
        assert_eq!(ofn.flags & OFN_EXTENSIONDIFFERENT, 0);
    }

    #[test]
    fn save_file_name_w_def_ext_and_extension_different() {
        let mut session = Comdlg32Session::default();
        let mut ofn = ofn_for_notepad(NOTEPAD_IDM_SAVEAS, 0x100, None);
        let ok = session.get_save_file_name_w(&mut ofn, |dlg, vfs| {
            dlg.set_file_name_text("draft");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
        });
        assert!(ok);
        assert!(ofn.lpstr_file.ends_with("\\draft.txt"));
        assert_eq!(ofn.flags & OFN_EXTENSIONDIFFERENT, 0);

        // Save with a different extension sets OFN_EXTENSIONDIFFERENT
        let mut ofn2 = ofn_for_notepad(NOTEPAD_IDM_SAVEAS, 0x100, None);
        let ok2 = session.get_save_file_name_w(&mut ofn2, |dlg, vfs| {
            dlg.set_file_name_text("draft.log");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
        });
        assert!(ok2);
        assert!(ofn2.lpstr_file.ends_with("\\draft.log"));
        assert_ne!(ofn2.flags & OFN_EXTENSIONDIFFERENT, 0);
    }

    #[test]
    fn save_overwrite_prompt_yes_and_no() {
        let mut session = Comdlg32Session::default();
        let mut ofn = ofn_for_notepad(NOTEPAD_IDM_SAVEAS, 0x100, None);
        let ok = session.get_save_file_name_w(&mut ofn, |dlg, vfs| {
            dlg.set_file_name_text("readme.txt");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
            assert!(matches!(
                dlg.pending_prompt,
                Some(FileDialogPrompt::OverwriteConfirm { .. })
            ));
            assert_eq!(dlg.outcome, DialogOutcome::Running);

            // Decline first
            assert!(dlg.answer_prompt(IDNO, vfs));
            assert_eq!(dlg.outcome, DialogOutcome::Running);

            // Try again and confirm Yes
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
            assert!(dlg.answer_prompt(IDYES, vfs));
        });
        assert!(ok);
        assert!(ofn.lpstr_file.ends_with("\\readme.txt"));
    }

    #[test]
    fn ofn_filemustexist_and_pathmustexist_validation() {
        let mut session = Comdlg32Session::default();
        let mut ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST,
            ..OpenFileNameW::default()
        };
        let ok = session.get_open_file_name_w(&mut ofn, |dlg, vfs| {
            dlg.set_file_name_text("does_not_exist.txt");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
            assert!(matches!(
                dlg.pending_prompt,
                Some(FileDialogPrompt::ErrorBox { .. })
            ));
            assert_eq!(dlg.outcome, DialogOutcome::Running);
            dlg.answer_prompt(IDOK, vfs);

            // Non-existent directory
            dlg.set_file_name_text("Z:\\NoSuchFolder\\file.txt");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
            assert!(matches!(
                dlg.pending_prompt,
                Some(FileDialogPrompt::ErrorBox { .. })
            ));
            dlg.dlg_proc(WM_COMMAND, IDCANCEL as usize, 0, vfs);
        });
        assert!(!ok);
        assert_eq!(session.comm_dlg_extended_error(), CDERR_OK);
    }

    #[test]
    fn multiselect_explorer_double_nul_and_buffer_too_small() {
        let mut session = Comdlg32Session::default();
        let mut ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_ALLOWMULTISELECT | OFN_FILEMUSTEXIST,
            n_max_file: 512,
            ..OpenFileNameW::default()
        };
        let ok = session.get_open_file_name_w(&mut ofn, |dlg, vfs| {
            let i1 = dlg
                .visible_items
                .iter()
                .position(|e| e.name == "readme.txt")
                .unwrap();
            let i2 = dlg
                .visible_items
                .iter()
                .position(|e| e.name == "notes.txt")
                .unwrap();
            dlg.select_item(i1, false);
            dlg.select_item(i2, true);
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
        });
        assert!(ok);
        let decoded = decode_multiselect_paths(&ofn.lpstr_file, true);
        assert_eq!(decoded.len(), 2);
        assert!(decoded[0].ends_with("\\readme.txt"));
        assert!(decoded[1].ends_with("\\notes.txt"));
        assert_eq!(ofn.n_file_extension, 0);

        // Buffer too small triggers FNERR_BUFFERTOOSMALL
        let mut small_ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_ALLOWMULTISELECT,
            n_max_file: 20,
            ..OpenFileNameW::default()
        };
        let ok_small = session.get_open_file_name_w(&mut small_ofn, |dlg, vfs| {
            dlg.set_file_name_text("\"readme.txt\" \"notes.txt\"");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
            assert!(dlg.required_buffer_chars > 20);
        });
        assert!(!ok_small);
        assert_eq!(session.comm_dlg_extended_error(), FNERR_BUFFERTOOSMALL);
    }

    #[test]
    fn invalid_filename_and_struct_size_extended_errors() {
        let mut session = Comdlg32Session::default();
        let mut bad_size = OpenFileNameW {
            l_struct_size: 16,
            ..OpenFileNameW::default()
        };
        assert!(!session.get_open_file_name_w(&mut bad_size, |_, _| {}));
        assert_eq!(session.comm_dlg_extended_error(), CDERR_STRUCTSIZE);

        let mut invalid = OpenFileNameW::default();
        let ok = session.get_save_file_name_w(&mut invalid, |dlg, vfs| {
            dlg.set_file_name_text("bad<name>.txt");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
        });
        assert!(!ok);
        assert_eq!(session.comm_dlg_extended_error(), FNERR_INVALIDFILENAME);
    }

    #[test]
    fn places_bar_toolbar_navigation_and_new_folder() {
        let mut session = Comdlg32Session::default();
        let ofn = OpenFileNameW {
            flags: OFN_EXPLORER,
            ..OpenFileNameW::default()
        };
        let mut dlg = session.begin_open_file_name_w(ofn).unwrap();
        let mut vfs = session.vfs.clone();

        // Click Desktop in XP Places Bar
        assert!(dlg.dlg_proc(WM_COMMAND, ID_PLACE_DESKTOP as usize, 0, &mut vfs));
        assert_eq!(dlg.current_dir, "C:\\Documents and Settings\\User\\Desktop");
        assert!(dlg.visible_items.iter().any(|e| e.name == "clip.clp"));

        // Click Back toolbar button
        assert!(dlg.dlg_proc(WM_COMMAND, IDTB_BACK as usize, 0, &mut vfs));
        assert_eq!(
            dlg.current_dir,
            "C:\\Documents and Settings\\User\\My Documents"
        );

        // Click Up One Level toolbar button
        assert!(dlg.dlg_proc(WM_COMMAND, IDTB_UP as usize, 0, &mut vfs));
        assert_eq!(dlg.current_dir, "C:\\Documents and Settings\\User");

        // Click Create New Folder twice -> "New Folder" and "New Folder (2)"
        assert!(dlg.dlg_proc(WM_COMMAND, IDTB_NEWFOLDER as usize, 0, &mut vfs));
        assert!(dlg.visible_items.iter().any(|e| e.name == "New Folder"));
        assert!(dlg.dlg_proc(WM_COMMAND, IDTB_NEWFOLDER as usize, 0, &mut vfs));
        assert!(dlg.visible_items.iter().any(|e| e.name == "New Folder (2)"));

        // Cycle View Menu
        let initial_view = dlg.view_mode;
        assert!(dlg.dlg_proc(WM_COMMAND, IDTB_VIEWMENU as usize, 0, &mut vfs));
        assert_ne!(dlg.view_mode, initial_view);
    }

    #[test]
    fn read_only_checkbox_hide_and_cdm_messages() {
        let mut session = Comdlg32Session::default();
        let ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_SHOWHELP,
            ..OpenFileNameW::default()
        };
        let mut dlg = session.begin_open_file_name_w(ofn).unwrap();
        let mut vfs = session.vfs.clone();

        // chx1 visible and toggles OFN_READONLY
        assert!(dlg.tree.children.iter().find(|c| c.control_id == CHX1).unwrap().visible);
        assert!(dlg.dlg_proc(WM_COMMAND, CHX1 as usize, 0, &mut vfs));
        assert!(dlg.read_only_checked);
        assert_ne!(dlg.ofn.flags & OFN_READONLY, 0);

        // CDM_* messages work
        dlg.send_cdm_string(CDM_SETCONTROLTEXT, IDOK, Some("&Import"));
        assert_eq!(dlg.tree.get_dlg_item_text(IDOK), Some("&Import"));
        dlg.send_cdm_string(CDM_SETDEFEXT, 0, Some(".ini"));
        assert_eq!(
            dlg.send_cdm_string(CDM_GETFOLDERPATH, 0, None).as_deref(),
            Some("C:\\Documents and Settings\\User\\My Documents")
        );

        // OFN_HIDEREADONLY hides chx1
        let hidden_ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_HIDEREADONLY,
            ..OpenFileNameW::default()
        };
        let dlg2 = session.begin_open_file_name_w(hidden_ofn).unwrap();
        assert!(!dlg2.tree.children.iter().find(|c| c.control_id == CHX1).unwrap().visible);
    }

    #[test]
    fn app_presets_mspaint_wordpad_clipbrd_and_render_rgba32() {
        let mut session = Comdlg32Session::default();

        // mspaint opens bliss.bmp from My Pictures
        let mut paint_ofn = ofn_for_mspaint(MSPAINT_ID_FILE_OPEN, 0x200, None);
        let ok = session.get_open_file_name_w(&mut paint_ofn, |dlg, vfs| {
            let pic_idx = dlg
                .visible_items
                .iter()
                .position(|e| e.name == "My Pictures")
                .unwrap();
            dlg.select_item(pic_idx, false);
            dlg.dlg_proc(WM_NOTIFY, LST1 as usize, NM_DBLCLK as isize, vfs);
            assert!(dlg.visible_items.iter().any(|e| e.name == "bliss.bmp"));

            let bmp_idx = dlg
                .visible_items
                .iter()
                .position(|e| e.name == "bliss.bmp")
                .unwrap();
            dlg.select_item(bmp_idx, false);

            // Render dialog frame and verify non-uniform RGBA32 pixels
            let frame = dlg.render_rgba32(560, 400);
            assert_eq!(frame.len(), 560 * 400 * 4);
            let first = &frame[0..4];
            assert!(frame.chunks_exact(4).any(|px| px != first));

            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
        });
        assert!(ok);
        assert!(paint_ofn.lpstr_file.ends_with("\\My Pictures\\bliss.bmp"));

        // wordpad and clipbrd presets have expected default extensions
        let wp = ofn_for_wordpad(WORDPAD_ID_FILE_SAVE_AS, 0x300, None);
        assert_eq!(wp.lpstr_def_ext.as_deref(), Some("rtf"));
        let cb = ofn_for_clipbrd(CLIPBRD_IDM_OPEN, 0x400, None);
        assert_eq!(cb.lpstr_def_ext.as_deref(), Some("clp"));
    }

    #[test]
    fn create_prompt_noreadonlyreturn_and_nochangedir() {
        let mut session = Comdlg32Session::default();
        let initial_cwd = session.vfs.current_working_dir().to_string();

        // OFN_CREATEPROMPT prompts when opening a non-existent file
        let mut ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_CREATEPROMPT | OFN_NOCHANGEDIR,
            ..OpenFileNameW::default()
        };
        let ok = session.get_open_file_name_w(&mut ofn, |dlg, vfs| {
            dlg.navigate_to("C:\\Windows", vfs);
            dlg.set_file_name_text("brandnew.txt");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
            assert!(matches!(
                dlg.pending_prompt,
                Some(FileDialogPrompt::CreateConfirm { .. })
            ));
            assert!(dlg.answer_prompt(IDYES, vfs));
        });
        assert!(ok);
        assert_eq!(ofn.lpstr_file, "C:\\Windows\\brandnew.txt");
        // OFN_NOCHANGEDIR preserved process CWD
        assert_eq!(session.vfs.current_working_dir(), initial_cwd);

        // OFN_NOREADONLYRETURN blocks selecting readonly.txt
        let mut ro_ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_NOREADONLYRETURN,
            ..OpenFileNameW::default()
        };
        let ok_ro = session.get_open_file_name_w(&mut ro_ofn, |dlg, vfs| {
            dlg.set_file_name_text("readonly.txt");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
            assert!(matches!(
                dlg.pending_prompt,
                Some(FileDialogPrompt::ErrorBox { .. })
            ));
            assert_eq!(dlg.outcome, DialogOutcome::Running);
            dlg.dlg_proc(WM_COMMAND, IDCANCEL as usize, 0, vfs);
        });
        assert!(!ok_ro);
    }

    #[test]
    fn wildcard_in_filename_box_and_directory_navigation_via_edit() {
        let mut session = Comdlg32Session::default();
        let ofn = OpenFileNameW {
            flags: OFN_EXPLORER | OFN_FORCESHOWHIDDEN,
            ..OpenFileNameW::default()
        };
        let mut dlg = session.begin_open_file_name_w(ofn).unwrap();
        let mut vfs = session.vfs.clone();

        // Hidden file desktop.ini is visible when OFN_FORCESHOWHIDDEN is set
        assert!(dlg.visible_items.iter().any(|e| e.name == "desktop.ini"));

        // Typing "*.rtf" in File name box filters lst1 dynamically without closing
        dlg.set_file_name_text("*.rtf");
        dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, &mut vfs);
        assert_eq!(dlg.outcome, DialogOutcome::Running);
        assert!(dlg.visible_items.iter().any(|e| e.name == "letter.rtf"));
        assert!(!dlg.visible_items.iter().any(|e| e.name == "readme.txt"));

        // Typing ".." navigates up one level
        dlg.set_file_name_text("..");
        dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, &mut vfs);
        assert_eq!(dlg.current_dir, "C:\\Documents and Settings\\User");

        // Typing an absolute folder path navigates directly into it
        dlg.set_file_name_text("C:\\Windows\\System32");
        dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, &mut vfs);
        assert_eq!(dlg.current_dir, "C:\\Windows\\System32");
    }

    #[test]
    fn classic_fileopenord_multiselect_and_noplacesbar() {
        let mut session = Comdlg32Session::default();

        // Non-OFN_EXPLORER uses classic FILEOPENORD (1536) and space-separated multiselect
        session.vfs.add_file("C:\\Windows\\system.ini", 256, false, false, "12/14/2026 08:00 AM");
        let mut classic = OpenFileNameW {
            lpstr_initial_dir: Some("C:\\Windows".to_string()),
            flags: OFN_ALLOWMULTISELECT | OFN_FILEMUSTEXIST,
            ..OpenFileNameW::default()
        };
        let ok = session.get_open_file_name_w(&mut classic, |dlg, vfs| {
            assert_eq!(dlg.tree.dialog_res_id, FILEOPENORD);
            assert!(!dlg.places_bar_visible);
            dlg.set_file_name_text("\"win.ini\" \"system.ini\"");
            dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, vfs);
        });
        assert!(ok);
        assert!(!classic.lpstr_file.contains('\0'));
        let decoded = decode_multiselect_paths(&classic.lpstr_file, false);
        assert_eq!(decoded, vec!["C:\\Windows\\win.ini", "C:\\Windows\\system.ini"]);

        // OFN_EX_NOPLACESBAR hides ctl1 in Explorer mode
        let no_places = OpenFileNameW {
            flags: OFN_EXPLORER,
            flags_ex: OFN_EX_NOPLACESBAR,
            ..OpenFileNameW::default()
        };
        let dlg = session.begin_open_file_name_w(no_places).unwrap();
        assert!(!dlg.places_bar_visible);
        assert!(!dlg.tree.children.iter().find(|c| c.control_id == CTL1).unwrap().visible);
    }

    #[test]
    fn mouse_hit_test_keyboard_nav_hook_notifications_and_details_render() {
        let mut session = Comdlg32Session::default();
        let ofn = OpenFileNameW {
            flags: OFN_EXPLORER,
            ..OpenFileNameW::default()
        };
        let mut dlg = session.begin_open_file_name_w(ofn).unwrap();
        let mut vfs = session.vfs.clone();

        // CDN_INITDONE was emitted on init
        assert!(dlg.notifications.iter().any(|n| n.code == CDN_INITDONE));

        // Keyboard Down selects first item, Backspace navigates up
        assert!(dlg.dlg_proc(WM_KEYDOWN, VK_DOWN as usize, 0, &mut vfs));
        assert_eq!(dlg.selected_indices, vec![0]);
        assert!(dlg.dlg_proc(WM_KEYDOWN, VK_BACK as usize, 0, &mut vfs));
        assert_eq!(dlg.current_dir, "C:\\Documents and Settings\\User");
        assert!(dlg.notifications.iter().any(|n| n.code == CDN_FOLDERCHANGE));

        // Click Places Bar slot 2 (My Documents) via WM_LBUTTONDOWN
        let ctl_rect = dlg.tree.children.iter().find(|c| c.control_id == CTL1).unwrap().rect;
        let click_x = ctl_rect.x + ctl_rect.w / 2;
        let click_y = ctl_rect.y + (ctl_rect.h / 5) * 2 + 4;
        let lp = ((click_y as u32) << 16) | (click_x as u32 & 0xFFFF);
        assert!(dlg.dlg_proc(WM_LBUTTONDOWN, 0, lp as isize, &mut vfs));
        assert_eq!(
            dlg.current_dir,
            "C:\\Documents and Settings\\User\\My Documents"
        );

        // Hook rejecting CDN_FILEOK prevents dialog close
        dlg.hook_reject_file_ok = true;
        dlg.set_file_name_text("readme.txt");
        dlg.dlg_proc(WM_COMMAND, IDOK as usize, 0, &mut vfs);
        assert_eq!(dlg.outcome, DialogOutcome::Running);
        assert!(dlg.notifications.iter().any(|n| n.code == CDN_FILEOK));

        // Switch to Details view and render with modal prompt active
        dlg.view_mode = FileListViewMode::Details;
        dlg.pending_prompt = Some(FileDialogPrompt::OverwriteConfirm {
            path: "C:\\test.txt".to_string(),
            message: "This file already exists.\nDo you want to replace it?".to_string(),
        });
        let frame = dlg.render_rgba32(560, 400);
        assert_eq!(frame.len(), 560 * 400 * 4);
    }

    #[test]
    fn render_rgba32_themed_produces_distinct_frames_across_all_eras() {
        let vfs = FileDialogVfs::with_default_xp_layout();
        let ofn = OpenFileNameW::default();
        let mut dlg = ExplorerFileDialog::new(
            FileDialogKind::Open,
            ofn,
            &vfs,
            0x7100,
            DialogBaseUnits::TAHOMA_8,
        )
        .unwrap();
        dlg.view_mode = FileListViewMode::Details;
        if !dlg.visible_items.is_empty() {
            dlg.selected_indices = vec![0];
        }
        let w = 560u32;
        let h = 400u32;
        let mut frames = Vec::new();
        for era in ThemeEra::ALL {
            let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
            dlg.render_rgba32_themed(&mut buf, w, h, era);
            let bg = dialog_bg_for_era(era);
            let non_bg = buf.chunks_exact(4).filter(|px| *px != bg).count();
            assert!(non_bg > 5000, "era {:?} should render rich controls", era);
            frames.push((era, buf));
        }
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(
                    frames[i].1, frames[j].1,
                    "eras {:?} and {:?} should render distinct file dialogs",
                    frames[i].0, frames[j].0
                );
            }
        }
    }

    #[test]
    fn interactive_mouse_navigation_filter_dropdown_ok_cancel_and_rgba32_diffs() {
        let mut session = Comdlg32Session::default();
        let ofn = OpenFileNameW {
            lpstr_filter: Some(
                "All Files (*.*)\0*.*\0Text Documents (*.txt)\0*.txt\0Rich Text (*.rtf)\0*.rtf\0\0"
                    .to_string(),
            ),
            n_filter_index: 1,
            flags: OFN_EXPLORER | OFN_FILEMUSTEXIST,
            ..OpenFileNameW::default()
        };
        let mut dlg = session.begin_open_file_name_w(ofn).unwrap();
        let mut vfs = session.vfs.clone();
        let w = 560u32;
        let h = 400u32;

        let click_lparam = |x: i32, y: i32| -> isize {
            (((y as u32) << 16) | (x as u32 & 0xFFFF)) as isize
        };
        let diff_px = |a: &[u8], b: &[u8]| -> usize {
            a.chunks_exact(4)
                .zip(b.chunks_exact(4))
                .filter(|(p, q)| p != q)
                .count()
        };

        let frame_initial = dlg.render_rgba32(w, h);
        assert_eq!(
            dlg.current_dir,
            "C:\\Documents and Settings\\User\\My Documents"
        );
        assert!(dlg.visible_items.iter().any(|e| e.name == "My Pictures" && e.is_dir));
        assert!(dlg.visible_items.iter().any(|e| e.name == "letter.rtf"));

        // 1. Double-click "My Pictures" folder row in LST1 -> navigates into subfolder.
        let lst_rect = dlg.control_rect(LST1).unwrap();
        let dir_idx = dlg
            .visible_items
            .iter()
            .position(|e| e.name == "My Pictures" && e.is_dir)
            .unwrap();
        let dir_y = lst_rect.y + 1 + (dir_idx as i32) * FILE_LIST_ROW_H + FILE_LIST_ROW_H / 2;
        assert!(dlg.dlg_proc(
            WM_LBUTTONDBLCLK,
            0,
            click_lparam(lst_rect.x + 30, dir_y),
            &mut vfs
        ));
        assert_eq!(
            dlg.current_dir,
            "C:\\Documents and Settings\\User\\My Documents\\My Pictures"
        );
        let frame_in_subfolder = dlg.render_rgba32(w, h);
        assert!(
            diff_px(&frame_initial, &frame_in_subfolder) > 200,
            "navigating into subfolder should visibly update RGBA32 frame"
        );

        // 2. Click Up-one-level toolbar button (IDTB_UP) -> returns to My Documents.
        let up_rect = dlg.control_rect(IDTB_UP).unwrap();
        assert!(dlg.dlg_proc(
            WM_LBUTTONDOWN,
            0,
            click_lparam(up_rect.x + up_rect.w / 2, up_rect.y + up_rect.h / 2),
            &mut vfs
        ));
        assert_eq!(
            dlg.current_dir,
            "C:\\Documents and Settings\\User\\My Documents"
        );
        let frame_back_up = dlg.render_rgba32(w, h);
        assert!(
            diff_px(&frame_in_subfolder, &frame_back_up) > 200,
            "clicking Up-one-level button should visibly update RGBA32 frame"
        );

        // 3. Click "Files of type:" (CMB1) -> opens filter dropdown popup.
        let cmb1_rect = dlg.control_rect(CMB1).unwrap();
        assert!(dlg.dlg_proc(
            WM_LBUTTONDOWN,
            0,
            click_lparam(cmb1_rect.x + 20, cmb1_rect.y + COMBO_CLOSED_H / 2),
            &mut vfs
        ));
        assert!(dlg.filter_dropdown_open);
        let popup_rect = dlg.filter_dropdown_rect().expect("filter popup should be open");
        let frame_dropdown_open = dlg.render_rgba32(w, h);
        assert!(
            diff_px(&frame_back_up, &frame_dropdown_open) > 200,
            "opening Files of type dropdown should visibly update RGBA32 frame"
        );

        // 4. Click filter index 1 ("Text Documents (*.txt)") in open dropdown.
        let filt_y = popup_rect.y + 1 + DROPDOWN_ITEM_H + DROPDOWN_ITEM_H / 2;
        assert!(dlg.dlg_proc(
            WM_LBUTTONDOWN,
            0,
            click_lparam(popup_rect.x + 20, filt_y),
            &mut vfs
        ));
        assert!(!dlg.filter_dropdown_open);
        assert_eq!(dlg.active_filter_index, 1);
        assert!(!dlg.visible_items.iter().any(|e| e.name == "letter.rtf"));
        assert!(dlg.visible_items.iter().any(|e| e.name == "readme.txt"));
        let frame_filtered = dlg.render_rgba32(w, h);
        assert!(
            diff_px(&frame_back_up, &frame_filtered) > 100,
            "applying Files of type filter should visibly update RGBA32 frame"
        );

        // 5. Single-click "readme.txt" row in LST1 -> populates "File name:" edit box.
        let file_idx = dlg
            .visible_items
            .iter()
            .position(|e| e.name == "readme.txt")
            .unwrap();
        let file_y = lst_rect.y + 1 + (file_idx as i32) * FILE_LIST_ROW_H + FILE_LIST_ROW_H / 2;
        assert!(dlg.dlg_proc(
            WM_LBUTTONDOWN,
            0,
            click_lparam(lst_rect.x + 30, file_y),
            &mut vfs
        ));
        assert_eq!(dlg.file_name_text, "readme.txt");
        assert_eq!(
            dlg.tree
                .children
                .iter()
                .find(|c| c.control_id == CMB13)
                .unwrap()
                .text,
            "readme.txt"
        );
        let frame_selected = dlg.render_rgba32(w, h);
        assert!(
            diff_px(&frame_filtered, &frame_selected) > 100,
            "selecting file in list should highlight row and populate File name box"
        );

        // 6. Click Open (IDOK) -> returns full resolved path.
        let ok_rect = dlg.control_rect(IDOK).unwrap();
        assert!(dlg.dlg_proc(
            WM_LBUTTONDOWN,
            0,
            click_lparam(ok_rect.x + ok_rect.w / 2, ok_rect.y + ok_rect.h / 2),
            &mut vfs
        ));
        assert_eq!(dlg.outcome, DialogOutcome::Accepted);
        assert_eq!(
            dlg.ofn.lpstr_file,
            "C:\\Documents and Settings\\User\\My Documents\\readme.txt"
        );

        // 7. Save As Cancel button click closes cleanly without mutating caller path.
        let save_ofn = OpenFileNameW {
            lpstr_file: "initial.txt".to_string(),
            flags: OFN_EXPLORER,
            ..OpenFileNameW::default()
        };
        let mut save_dlg = session.begin_save_file_name_w(save_ofn).unwrap();
        let cancel_rect = save_dlg.control_rect(IDCANCEL).unwrap();
        assert!(save_dlg.dlg_proc(
            WM_LBUTTONDOWN,
            0,
            click_lparam(cancel_rect.x + cancel_rect.w / 2, cancel_rect.y + cancel_rect.h / 2),
            &mut vfs
        ));
        assert_eq!(save_dlg.outcome, DialogOutcome::Cancelled);
        assert_eq!(save_dlg.ofn.lpstr_file, "initial.txt");
    }
}
