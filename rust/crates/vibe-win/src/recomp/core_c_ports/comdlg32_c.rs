//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/comdlg32_c.c`.
//!
//! Faithful port of Windows XP (NT 5.1) Common Dialog Library (`COMDLG32.DLL`),
//! modeling:
//! - Authentic NT 5.1 Win32 message IDs, control IDs (`dlgs.h`), dialog
//!   template ordinals, extended error codes (`cderr.h`), and dialog flags
//! - `CommDlgExtendedError` state management
//! - `GetOpenFileNameW` / `GetSaveFileNameW`: double-NUL filter list parsing,
//!   semicolon-separated wildcard matching, default extension logic,
//!   `nFileOffset`/`nFileExtension` calculation, Explorer multi-select
//!   encoding, and modal dialog state machine
//! - `ChooseColorW`: authentic 240-scale integer RGB <-> HLS math
//!   (`HLSMAX=240`, `RGBMAX=255`, `UNDEFINED_HUE=160`), 48 basic colors, 16
//!   custom color slots, and modal dialog state machine
//! - `ChooseFontW`: exact Win32 `MulDiv` rounding, point-size to `LOGFONTW`
//!   `lfHeight` conversion, style/weight/charset/limit-size handling, and
//!   modal dialog state machine
//! - `PrintDlgW`: `PRINTDLGW`, `DEVMODEW`, `DEVNAMES`, `PD_RETURNDEFAULT`
//!   fast path, page range and copy/collate validation, and modal dialog state
//!   machine

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* Module metadata constants                                                 */
/* ------------------------------------------------------------------------- */

pub const COMDLG32_PE_FILE_NAME: &str = "COMDLG32.DLL";
pub const COMDLG32_NT_VERSION: u32 = 0x0501;
pub const COMDLG32_MAX_PATH: usize = 260;
pub const COMDLG32_MAX_BUFFER: usize = 4096;
pub const COMDLG32_MAX_FILTERS: usize = 32;
pub const COMDLG32_MAX_FILES: usize = 64;
pub const COMDLG32_MAX_PRINTERS: usize = 16;
pub const COMDLG32_MAX_FONTS: usize = 64;
pub const COMDLG32_LF_FACESIZE: usize = 32;
pub const COMDLG32_CCHDEVICENAME: usize = 32;

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

pub const WM_DESTROY: u32 = 0x0002;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_USER: u32 = 0x0400;

/* Common dialog Explorer file dialog messages (commdlg.h) */
pub const CDM_FIRST: u32 = WM_USER + 100;
pub const CDM_GETSPEC: u32 = CDM_FIRST;
pub const CDM_GETFILEPATH: u32 = CDM_FIRST + 0x0001;
pub const CDM_GETFOLDERPATH: u32 = CDM_FIRST + 0x0002;
pub const CDM_SETCONTROLTEXT: u32 = CDM_FIRST + 0x0004;
pub const CDM_HIDECONTROL: u32 = CDM_FIRST + 0x0005;
pub const CDM_SETDEFEXT: u32 = CDM_FIRST + 0x0006;

/* ChooseFont custom messages (commdlg.h) */
pub const WM_CHOOSEFONT_GETLOGFONT: u32 = WM_USER + 1;
pub const WM_CHOOSEFONT_SETLOGFONT: u32 = WM_USER + 101;
pub const WM_CHOOSEFONT_SETFLAGS: u32 = WM_USER + 102;

/* ------------------------------------------------------------------------- */
/* Standard Win32 dialog button & control IDs (winuser.h / dlgs.h)           */
/* ------------------------------------------------------------------------- */

pub const ID_OK: u32 = 1;
pub const ID_CANCEL: u32 = 2;
pub const ID_ABORT: u32 = 3;
pub const ID_RETRY: u32 = 4;
pub const ID_IGNORE: u32 = 5;
pub const ID_YES: u32 = 6;
pub const ID_NO: u32 = 7;
pub const ID_HELP: u32 = 1038;

/* Standard dialog template ordinals (dlgs.h) */
pub const ID_DLG_COLORDLG: u32 = 10;
pub const ID_DLG_FILEOPENORD: u32 = 1536;
pub const ID_DLG_MULTIFILEOPENORD: u32 = 1537;
pub const ID_DLG_PRINTDLGORD: u32 = 1538;
pub const ID_DLG_PRNSETUPDLGORD: u32 = 1539;
pub const ID_DLG_FINDDLGORD: u32 = 1540;
pub const ID_DLG_REPLACEDLGORD: u32 = 1541;
pub const ID_DLG_FONTDLGORD: u32 = 1543;

/* Control IDs from dlgs.h */
pub const ID_CHX1: u32 = 0x0410;
pub const ID_CHX2: u32 = 0x0411;
pub const ID_RAD1: u32 = 0x0420;
pub const ID_RAD2: u32 = 0x0421;
pub const ID_RAD3: u32 = 0x0422;
pub const ID_GRP1: u32 = 0x0430;
pub const ID_STC1: u32 = 0x0440;
pub const ID_STC2: u32 = 0x0441;
pub const ID_STC3: u32 = 0x0442;
pub const ID_STC4: u32 = 0x0443;
pub const ID_STC5: u32 = 0x0444;
pub const ID_LST1: u32 = 0x0460;
pub const ID_LST2: u32 = 0x0461;
pub const ID_CMB1: u32 = 0x0470;
pub const ID_CMB2: u32 = 0x0471;
pub const ID_CMB3: u32 = 0x0472;
pub const ID_CMB4: u32 = 0x0473;
pub const ID_CMB5: u32 = 0x0474;
pub const ID_EDT1: u32 = 0x0480;
pub const ID_EDT2: u32 = 0x0481;
pub const ID_EDT3: u32 = 0x0482;
pub const ID_PSH1: u32 = 0x0400;
pub const ID_PSH2: u32 = 0x0401;
pub const ID_PSH3: u32 = 0x0402;

/* ChooseColor control IDs (colordlg.h) */
pub const ID_COLOR_HUE: u32 = 703;
pub const ID_COLOR_SAT: u32 = 704;
pub const ID_COLOR_LUM: u32 = 705;
pub const ID_COLOR_RED: u32 = 706;
pub const ID_COLOR_GREEN: u32 = 707;
pub const ID_COLOR_BLUE: u32 = 708;
pub const ID_COLOR_CURRENT: u32 = 709;
pub const ID_COLOR_RAINBOW: u32 = 710;
pub const ID_COLOR_SAVE: u32 = 711;
pub const ID_COLOR_ADD: u32 = 712;
pub const ID_COLOR_SOLID: u32 = 713;
pub const ID_COLOR_MIX: u32 = 719;
pub const ID_COLOR_BOX1: u32 = 720;
pub const ID_COLOR_CUSTOM1: u32 = 721;

/* Notification codes */
pub const BN_CLICKED: u32 = 0;
pub const CBN_SELCHANGE: u32 = 1;
pub const EN_CHANGE: u32 = 0x0300;

/* ------------------------------------------------------------------------- */
/* CommDlgExtendedError constants (cderr.h)                                  */
/* ------------------------------------------------------------------------- */

pub const CDERR_NONE: u32 = 0x0000;
pub const CDERR_DIALOGFAILURE: u32 = 0xFFFF;
pub const CDERR_GENERALCODES: u32 = 0x0000;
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

pub const PDERR_PRINTERCODES: u32 = 0x1000;
pub const PDERR_SETUPFAILURE: u32 = 0x1001;
pub const PDERR_PARSEFAILURE: u32 = 0x1002;
pub const PDERR_RETDEFFAILURE: u32 = 0x1003;
pub const PDERR_LOADDRVFAILURE: u32 = 0x1004;
pub const PDERR_GETDEVMODEFAIL: u32 = 0x1005;
pub const PDERR_INITFAILURE: u32 = 0x1006;
pub const PDERR_NODEVICES: u32 = 0x1007;
pub const PDERR_NODEFAULTPRN: u32 = 0x1008;
pub const PDERR_DNDMMISMATCH: u32 = 0x1009;
pub const PDERR_CREATEICFAILURE: u32 = 0x100A;
pub const PDERR_PRINTERNOTFOUND: u32 = 0x100B;
pub const PDERR_DEFAULTDIFFERENT: u32 = 0x100C;

pub const CFERR_CHOOSEFONTCODES: u32 = 0x2000;
pub const CFERR_NOFONTS: u32 = 0x2001;
pub const CFERR_MAXLESSTHANMIN: u32 = 0x2002;

pub const FNERR_FILENAMECODES: u32 = 0x3000;
pub const FNERR_SUBCLASSFAILURE: u32 = 0x3001;
pub const FNERR_INVALIDFILENAME: u32 = 0x3002;
pub const FNERR_BUFFERTOOSMALL: u32 = 0x3003;

pub const FRERR_FINDREPLACECODES: u32 = 0x4000;
pub const FRERR_BUFFERLENGTHZERO: u32 = 0x4001;

/* ------------------------------------------------------------------------- */
/* Open/Save file dialog flags (OFN_*)                                       */
/* ------------------------------------------------------------------------- */

pub const OFN_READONLY: u32 = 0x0000_0001;
pub const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
pub const OFN_HIDEREADONLY: u32 = 0x0000_0004;
pub const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
pub const OFN_SHOWHELP: u32 = 0x0000_0010;
pub const OFN_NOVALIDATE: u32 = 0x0000_0100;
pub const OFN_ALLOWMULTISELECT: u32 = 0x0000_0200;
pub const OFN_EXTENSIONDIFFERENT: u32 = 0x0000_0400;
pub const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
pub const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
pub const OFN_CREATEPROMPT: u32 = 0x0000_2000;
pub const OFN_NOREADONLYRETURN: u32 = 0x0000_8000;
pub const OFN_EXPLORER: u32 = 0x0008_0000;
pub const OFN_NODEREFERENCELINKS: u32 = 0x0010_0000;
pub const OFN_LONGNAMES: u32 = 0x0020_0000;
pub const OFN_ENABLESIZING: u32 = 0x0080_0000;
pub const OFN_DONTADDTORECENT: u32 = 0x0200_0000;

/* ------------------------------------------------------------------------- */
/* ChooseColor flags (CC_*) and HLS/RGB scale constants                      */
/* ------------------------------------------------------------------------- */

pub const CC_RGBINIT: u32 = 0x0000_0001;
pub const CC_FULLOPEN: u32 = 0x0000_0002;
pub const CC_PREVENTFULLOPEN: u32 = 0x0000_0004;
pub const CC_SHOWHELP: u32 = 0x0000_0008;
pub const CC_ENABLEHOOK: u32 = 0x0000_0010;
pub const CC_ENABLETEMPLATE: u32 = 0x0000_0020;
pub const CC_SOLIDCOLOR: u32 = 0x0000_0080;
pub const CC_ANYCOLOR: u32 = 0x0000_0100;

pub const HLSMAX: i32 = 240;
pub const RGBMAX: i32 = 255;
pub const UNDEFINED_HUE: u16 = 160;
pub const CD_BASIC_COLOR_COUNT: usize = 48;
pub const CD_CUSTOM_COLOR_COUNT: usize = 16;

/* ------------------------------------------------------------------------- */
/* ChooseFont flags (CF_*), weights (FW_*), and font type flags              */
/* ------------------------------------------------------------------------- */

pub const CF_SCREENFONTS: u32 = 0x0000_0001;
pub const CF_PRINTERFONTS: u32 = 0x0000_0002;
pub const CF_BOTH: u32 = CF_SCREENFONTS | CF_PRINTERFONTS;
pub const CF_SHOWHELP: u32 = 0x0000_0004;
pub const CF_INITTOLOGFONTSTRUCT: u32 = 0x0000_0040;
pub const CF_EFFECTS: u32 = 0x0000_0100;
pub const CF_APPLY: u32 = 0x0000_0200;
pub const CF_ANSIONLY: u32 = 0x0000_0400;
pub const CF_NOVECTORFONTS: u32 = 0x0000_0800;
pub const CF_NOSIMULATIONS: u32 = 0x0000_1000;
pub const CF_LIMITSIZE: u32 = 0x0000_2000;
pub const CF_FIXEDPITCHONLY: u32 = 0x0000_4000;
pub const CF_WYSIWYG: u32 = 0x0000_8000;
pub const CF_FORCEFONTEXIST: u32 = 0x0001_0000;
pub const CF_SCALABLEONLY: u32 = 0x0002_0000;
pub const CF_TTONLY: u32 = 0x0004_0000;
pub const CF_NOFACESEL: u32 = 0x0008_0000;
pub const CF_NOSTYLESEL: u32 = 0x0010_0000;
pub const CF_NOSIZESEL: u32 = 0x0020_0000;
pub const CF_SELECTSCRIPT: u32 = 0x0040_0000;
pub const CF_NOSCRIPTSEL: u32 = 0x0080_0000;
pub const CF_NOVERTFONTS: u32 = 0x0100_0000;

pub const SIMULATED_FONTTYPE: u16 = 0x8000;
pub const PRINTER_FONTTYPE: u16 = 0x4000;
pub const SCREEN_FONTTYPE: u16 = 0x2000;
pub const BOLD_FONTTYPE: u16 = 0x0100;
pub const ITALIC_FONTTYPE: u16 = 0x0200;
pub const REGULAR_FONTTYPE: u16 = 0x0400;

pub const FW_DONTCARE: i32 = 0;
pub const FW_THIN: i32 = 100;
pub const FW_EXTRALIGHT: i32 = 200;
pub const FW_LIGHT: i32 = 300;
pub const FW_NORMAL: i32 = 400;
pub const FW_MEDIUM: i32 = 500;
pub const FW_SEMIBOLD: i32 = 600;
pub const FW_BOLD: i32 = 700;
pub const FW_EXTRABOLD: i32 = 800;
pub const FW_HEAVY: i32 = 900;

pub const FIXED_PITCH: u8 = 1;
pub const VARIABLE_PITCH: u8 = 2;
pub const ANSI_CHARSET: u8 = 0;
pub const DEFAULT_CHARSET: u8 = 1;
pub const SYMBOL_CHARSET: u8 = 2;
pub const OEM_CHARSET: u8 = 255;

/* ------------------------------------------------------------------------- */
/* PrintDlg flags (PD_*), DEVMODEW fields (DM_*), and DEVNAMES flags         */
/* ------------------------------------------------------------------------- */

pub const PD_ALLPAGES: u32 = 0x0000_0000;
pub const PD_SELECTION: u32 = 0x0000_0001;
pub const PD_PAGENUMS: u32 = 0x0000_0002;
pub const PD_NOSELECTION: u32 = 0x0000_0004;
pub const PD_NOPAGENUMS: u32 = 0x0000_0008;
pub const PD_COLLATE: u32 = 0x0000_0010;
pub const PD_PRINTTOFILE: u32 = 0x0000_0020;
pub const PD_PRINTSETUP: u32 = 0x0000_0040;
pub const PD_NOWARNING: u32 = 0x0000_0080;
pub const PD_RETURNDC: u32 = 0x0000_0100;
pub const PD_RETURNIC: u32 = 0x0000_0200;
pub const PD_RETURNDEFAULT: u32 = 0x0000_0400;
pub const PD_SHOWHELP: u32 = 0x0000_0800;
pub const PD_USEDEVMODECOPIES: u32 = 0x0004_0000;
pub const PD_USEDEVMODECOPIESANDCOLLATE: u32 = 0x0004_0000;
pub const PD_DISABLEPRINTTOFILE: u32 = 0x0008_0000;
pub const PD_HIDEPRINTTOFILE: u32 = 0x0010_0000;
pub const PD_NONETWORKBUTTON: u32 = 0x0020_0000;
pub const PD_CURRENTPAGE: u32 = 0x0040_0000;
pub const PD_NOCURRENTPAGE: u32 = 0x0080_0000;

pub const DM_SPECVERSION: u16 = 0x0401;
pub const DM_ORIENTATION: u32 = 0x0000_0001;
pub const DM_PAPERSIZE: u32 = 0x0000_0002;
pub const DM_COPIES: u32 = 0x0000_0100;
pub const DM_COLOR: u32 = 0x0000_0800;
pub const DM_DUPLEX: u32 = 0x0000_1000;
pub const DM_COLLATE: u32 = 0x0000_8000;

pub const DMORIENT_PORTRAIT: i16 = 1;
pub const DMORIENT_LANDSCAPE: i16 = 2;
pub const DMPAPER_LETTER: i16 = 1;
pub const DMPAPER_A4: i16 = 9;
pub const DMCOLOR_MONOCHROME: i16 = 1;
pub const DMCOLOR_COLOR: i16 = 2;
pub const DMDUP_SIMPLEX: i16 = 1;
pub const DMDUP_VERTICAL: i16 = 2;
pub const DMDUP_HORIZONTAL: i16 = 3;
pub const DMCOLLATE_FALSE: i16 = 0;
pub const DMCOLLATE_TRUE: i16 = 1;

pub const DN_DEFAULTPRN: u16 = 0x0001;

/* ------------------------------------------------------------------------- */
/* Common dialog outcome and thread-local error context                      */
/* ------------------------------------------------------------------------- */

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CdDialogOutcome {
    Pending = 0,
    Ok = 1,
    Cancel = 2,
    Error = 3,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CdContext {
    pub last_error: u32,
}

pub fn cd_context_init(ctx: &mut CdContext) {
    ctx.last_error = CDERR_NONE;
}

pub fn cd_comm_dlg_extended_error(ctx: &CdContext) -> u32 {
    ctx.last_error
}

pub fn cd_set_extended_error(ctx: &mut CdContext, err: u32) {
    ctx.last_error = err;
}

/* ------------------------------------------------------------------------- */
/* Small UTF-16 helpers                                                      */
/* ------------------------------------------------------------------------- */

fn cd_ascii_lower_u16(ch: u16) -> u16 {
    if ch >= b'A' as u16 && ch <= b'Z' as u16 {
        ch + 32
    } else {
        ch
    }
}

fn cd_u16_copy(dst: &mut [u16], src: &[u16]) -> usize {
    if dst.is_empty() {
        return 0;
    }
    let n = src.len().min(dst.len() - 1);
    dst[..n].copy_from_slice(&src[..n]);
    dst[n] = 0;
    n
}

fn cd_u16_eq_ignore_case(a: &[u16], b: &[u16]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        if cd_ascii_lower_u16(a[i]) != cd_ascii_lower_u16(b[i]) {
            return false;
        }
    }
    true
}

/* ------------------------------------------------------------------------- */
/* Exact Win32 MulDiv (kernel32!MulDiv semantics)                            */
/* ------------------------------------------------------------------------- */

pub fn cd_mul_div(number: i32, numerator: i32, denominator: i32) -> i32 {
    if denominator == 0 {
        return -1;
    }
    let prod = (number as i64) * (numerator as i64);
    let den = denominator as i64;
    let neg = (prod < 0) != (den < 0);
    let abs_prod = prod.unsigned_abs();
    let abs_den = den.unsigned_abs();

    /* Round half away from zero: (abs_prod + abs_den / 2) / abs_den. */
    let half = abs_den / 2;
    let Some(num_rounded) = abs_prod.checked_add(half) else {
        return -1;
    };
    let q = num_rounded / abs_den;

    if neg {
        if q > 0x8000_0000 {
            return -1;
        }
        if q == 0x8000_0000 {
            return i32::MIN;
        }
        -(q as i32)
    } else {
        if q > i32::MAX as u64 {
            return -1;
        }
        q as i32
    }
}

/* ========================================================================= */
/* 1. GetOpenFileNameW / GetSaveFileNameW                                    */
/* ========================================================================= */

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfnFilterEntry {
    pub label: [u16; 128],
    pub label_len: usize,
    pub pattern: [u16; 128],
    pub pattern_len: usize,
}

impl Default for OfnFilterEntry {
    fn default() -> Self {
        Self {
            label: [0; 128],
            label_len: 0,
            pattern: [0; 128],
            pattern_len: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfnFilterList {
    pub entries: Vec<OfnFilterEntry>,
}

impl Default for OfnFilterList {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfnDirEntry {
    pub name: [u16; COMDLG32_MAX_PATH],
    pub name_len: usize,
    pub is_dir: bool,
    pub is_readonly: bool,
}

impl Default for OfnDirEntry {
    fn default() -> Self {
        Self {
            name: [0; COMDLG32_MAX_PATH],
            name_len: 0,
            is_dir: false,
            is_readonly: false,
        }
    }
}

#[derive(Clone, Debug)]
pub struct OpenFileNameW {
    pub l_struct_size: u32,
    pub hwnd_owner: u32,
    pub flags: u32,
    pub n_filter_index: u32, /* 1-based */
    pub n_file_offset: u16,
    pub n_file_extension: u16,
    pub file_buf: Vec<u16>,
    pub file_buf_cap: usize,
    pub file_buf_len: usize,
    pub initial_dir: [u16; COMDLG32_MAX_PATH],
    pub initial_dir_len: usize,
    pub def_ext: [u16; 32],
    pub def_ext_len: usize,
    pub title: [u16; 128],
    pub title_len: usize,
    pub filters: OfnFilterList,
}

impl Default for OpenFileNameW {
    fn default() -> Self {
        Self {
            l_struct_size: 88,
            hwnd_owner: 0,
            flags: 0,
            n_filter_index: 1,
            n_file_offset: 0,
            n_file_extension: 0,
            file_buf: vec![0; COMDLG32_MAX_BUFFER],
            file_buf_cap: COMDLG32_MAX_BUFFER,
            file_buf_len: 0,
            initial_dir: [0; COMDLG32_MAX_PATH],
            initial_dir_len: 0,
            def_ext: [0; 32],
            def_ext_len: 0,
            title: [0; 128],
            title_len: 0,
            filters: OfnFilterList::default(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct OfnDialogState {
    pub is_save: bool,
    pub outcome: CdDialogOutcome,
    pub error_code: u32,
    pub ofn: OpenFileNameW,
    pub current_dir: [u16; COMDLG32_MAX_PATH],
    pub current_dir_len: usize,
    pub edit_text: [u16; COMDLG32_MAX_PATH],
    pub edit_text_len: usize,
    pub readonly_checked: bool,
    pub overwrite_confirmed: bool,
    pub dir_entries: Vec<OfnDirEntry>,
    pub selected_indices: Vec<usize>,
}

/// Parse a Win32 double-NUL-terminated filter string:
/// `"Text Files (*.txt)\0*.txt\0All Files (*.*)\0*.*\0\0"`.
pub fn ofn_parse_filter_string(filter_buf: &[u16], out: &mut OfnFilterList) -> usize {
    out.entries.clear();
    let mut pos = 0;
    let buf_len = filter_buf.len();

    while pos < buf_len && out.entries.len() < COMDLG32_MAX_FILTERS {
        if filter_buf[pos] == 0 {
            break;
        }
        let label_start = pos;
        while pos < buf_len && filter_buf[pos] != 0 {
            pos += 1;
        }
        let label_len = pos - label_start;
        if pos >= buf_len {
            break;
        }
        pos += 1; /* skip NUL after label */

        if pos >= buf_len || filter_buf[pos] == 0 {
            break;
        }
        let pat_start = pos;
        while pos < buf_len && filter_buf[pos] != 0 {
            pos += 1;
        }
        let pat_len = pos - pat_start;
        if pos < buf_len {
            pos += 1; /* skip NUL after pattern */
        }

        let mut e = OfnFilterEntry::default();
        e.label_len = cd_u16_copy(&mut e.label, &filter_buf[label_start..label_start + label_len]);
        e.pattern_len = cd_u16_copy(&mut e.pattern, &filter_buf[pat_start..pat_start + pat_len]);
        out.entries.push(e);
    }

    out.entries.len()
}

/// Match a single Win32 wildcard pattern against a filename (case-insensitive).
pub fn ofn_match_single_pattern(pat_in: &[u16], name: &[u16]) -> bool {
    let mut start = 0;
    let mut end = pat_in.len();
    while start < end && pat_in[start] == b' ' as u16 {
        start += 1;
    }
    while end > start && pat_in[end - 1] == b' ' as u16 {
        end -= 1;
    }
    if start >= end {
        return false;
    }
    let mut pat = &pat_in[start..end];

    /* Win32 rule: "*.*" or "*" matches any non-empty filename. */
    if (pat.len() == 1 && pat[0] == b'*' as u16)
        || (pat.len() == 3 && pat[0] == b'*' as u16 && pat[1] == b'.' as u16 && pat[2] == b'*' as u16)
    {
        return !name.is_empty();
    }

    /* Win32 rule: "foo." matches "foo" with no extension. */
    if pat.len() > 1 && pat[pat.len() - 1] == b'.' as u16 && !name.contains(&(b'.' as u16)) {
        pat = &pat[..pat.len() - 1];
    }

    let mut pi = 0usize;
    let mut ni = 0usize;
    let mut star_pi: Option<usize> = None;
    let mut star_ni = 0usize;

    while ni < name.len() {
        if pi < pat.len() && pat[pi] == b'*' as u16 {
            star_pi = Some(pi);
            star_ni = ni;
            pi += 1;
        } else if pi < pat.len()
            && (pat[pi] == b'?' as u16 || cd_ascii_lower_u16(pat[pi]) == cd_ascii_lower_u16(name[ni]))
        {
            pi += 1;
            ni += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ni += 1;
            ni = star_ni;
        } else {
            return false;
        }
    }

    while pi < pat.len() && pat[pi] == b'*' as u16 {
        pi += 1;
    }
    pi == pat.len()
}

/// Match a filename against a semicolon-separated Win32 filter pattern string
/// such as `"*.c;*.h;*.cpp"`.
pub fn ofn_match_filter_pattern(pattern_list: &[u16], filename: &[u16]) -> bool {
    if pattern_list.is_empty() {
        return true;
    }
    let mut start = 0;
    while start <= pattern_list.len() {
        let mut end = start;
        while end < pattern_list.len() && pattern_list[end] != b';' as u16 {
            end += 1;
        }
        if end > start && ofn_match_single_pattern(&pattern_list[start..end], filename) {
            return true;
        }
        if end >= pattern_list.len() {
            break;
        }
        start = end + 1;
    }
    false
}

/// Compute Win32 `OPENFILENAMEW.nFileOffset` and `nFileExtension` for a path.
pub fn ofn_compute_path_offsets(path: &[u16]) -> (u16, u16) {
    let mut file_off = 0usize;
    for (i, &c) in path.iter().enumerate() {
        if c == b'\\' as u16 || c == b'/' as u16 {
            file_off = i + 1;
        }
    }

    let mut ext_off = 0usize;
    let mut i = path.len();
    while i > file_off {
        if path[i - 1] == b'.' as u16 {
            if i < path.len() {
                ext_off = i;
            }
            break;
        }
        i -= 1;
    }

    (file_off as u16, ext_off as u16)
}

/// Extract the first concrete extension (without dot or wildcards) from a
/// filter pattern such as `"*.txt;*.log"` -> `"txt"`.
pub fn ofn_extract_filter_ext(pattern: &[u16], out_ext: &mut [u16]) -> usize {
    let mut start = 0;
    while start < pattern.len() {
        let mut end = start;
        while end < pattern.len() && pattern[end] != b';' as u16 {
            end += 1;
        }
        let mut dot = end;
        let mut i = end;
        while i > start {
            if pattern[i - 1] == b'.' as u16 {
                dot = i - 1;
                break;
            }
            i -= 1;
        }
        if dot + 1 < end {
            let mut concrete = true;
            for &ch in &pattern[dot + 1..end] {
                if ch == b'*' as u16 || ch == b'?' as u16 || ch == b' ' as u16 {
                    concrete = false;
                    break;
                }
            }
            if concrete {
                return cd_u16_copy(out_ext, &pattern[dot + 1..end]);
            }
        }
        if end >= pattern.len() {
            break;
        }
        start = end + 1;
    }
    if !out_ext.is_empty() {
        out_ext[0] = 0;
    }
    0
}

/// Apply Win32 default extension rules to `path`.
pub fn ofn_apply_default_extension(
    path: &mut [u16],
    mut path_len: usize,
    def_ext_in: &[u16],
    filter_pat: Option<&[u16]>,
    flags: &mut u32,
) -> usize {
    let (file_off, ext_off) = ofn_compute_path_offsets(&path[..path_len]);
    let def_ext = if !def_ext_in.is_empty() && def_ext_in[0] == b'.' as u16 {
        &def_ext_in[1..]
    } else {
        def_ext_in
    };

    if ext_off == 0 {
        if path_len > file_off as usize && path[path_len - 1] == b'.' as u16 {
            path_len -= 1;
            path[path_len] = 0;
        } else {
            let mut chosen_ext = [0u16; 32];
            let chosen_len = if !def_ext.is_empty() {
                cd_u16_copy(&mut chosen_ext, def_ext)
            } else if let Some(fp) = filter_pat {
                ofn_extract_filter_ext(fp, &mut chosen_ext)
            } else {
                0
            };
            if chosen_len > 0 && path_len + 1 + chosen_len < path.len() {
                path[path_len] = b'.' as u16;
                path_len += 1;
                for &ch in &chosen_ext[..chosen_len] {
                    path[path_len] = ch;
                    path_len += 1;
                }
                path[path_len] = 0;
            }
        }
    }

    let (_, final_ext_off) = ofn_compute_path_offsets(&path[..path_len]);
    if !def_ext.is_empty() {
        let same = if final_ext_off > 0 {
            cd_u16_eq_ignore_case(&path[final_ext_off as usize..path_len], def_ext)
        } else {
            false
        };
        if same {
            *flags &= !OFN_EXTENSIONDIFFERENT;
        } else {
            *flags |= OFN_EXTENSIONDIFFERENT;
        }
    }

    path_len
}

pub fn ofn_is_valid_filename(name: &[u16]) -> bool {
    if name.is_empty() {
        return false;
    }
    for &c in name {
        if c < 0x20
            || c == b'<' as u16
            || c == b'>' as u16
            || c == b'"' as u16
            || c == b'|' as u16
            || c == b'?' as u16
            || c == b'*' as u16
        {
            return false;
        }
    }
    true
}

fn ofn_join_path(out_buf: &mut [u16], dir: &[u16], file: &[u16]) -> usize {
    let is_abs = (file.len() >= 2 && file[1] == b':' as u16)
        || (file.len() >= 2 && file[0] == b'\\' as u16 && file[1] == b'\\' as u16)
        || (!file.is_empty() && (file[0] == b'\\' as u16 || file[0] == b'/' as u16));
    if is_abs || dir.is_empty() {
        return cd_u16_copy(out_buf, file);
    }

    let mut pos = cd_u16_copy(out_buf, dir);
    let has_sep = pos > 0 && (out_buf[pos - 1] == b'\\' as u16 || out_buf[pos - 1] == b'/' as u16);
    if !has_sep && pos + 1 < out_buf.len() {
        out_buf[pos] = b'\\' as u16;
        pos += 1;
    }
    for &ch in file {
        if pos + 1 >= out_buf.len() {
            break;
        }
        out_buf[pos] = ch;
        pos += 1;
    }
    if !out_buf.is_empty() {
        out_buf[pos] = 0;
    }
    pos
}

pub fn ofn_state_init(ofn_in: OpenFileNameW, is_save: bool) -> OfnDialogState {
    let mut ofn = ofn_in;
    if ofn.file_buf_cap == 0 || ofn.file_buf_cap > COMDLG32_MAX_BUFFER {
        ofn.file_buf_cap = COMDLG32_MAX_BUFFER;
    }
    if ofn.file_buf.len() < ofn.file_buf_cap {
        ofn.file_buf.resize(ofn.file_buf_cap, 0);
    }
    if !ofn.filters.entries.is_empty()
        && (ofn.n_filter_index == 0 || ofn.n_filter_index as usize > ofn.filters.entries.len())
    {
        ofn.n_filter_index = 1;
    }

    let mut current_dir = [0u16; COMDLG32_MAX_PATH];
    let current_dir_len = if ofn.initial_dir_len > 0 {
        cd_u16_copy(&mut current_dir, &ofn.initial_dir[..ofn.initial_dir_len])
    } else {
        0
    };

    let mut edit_text = [0u16; COMDLG32_MAX_PATH];
    let edit_text_len = if ofn.file_buf_len > 0 {
        cd_u16_copy(&mut edit_text, &ofn.file_buf[..ofn.file_buf_len])
    } else {
        0
    };

    let readonly_checked = (ofn.flags & OFN_READONLY) != 0;

    OfnDialogState {
        is_save,
        outcome: CdDialogOutcome::Pending,
        error_code: CDERR_NONE,
        ofn,
        current_dir,
        current_dir_len,
        edit_text,
        edit_text_len,
        readonly_checked,
        overwrite_confirmed: false,
        dir_entries: Vec::new(),
        selected_indices: Vec::new(),
    }
}

pub fn ofn_entry_matches_active_filter(st: &OfnDialogState, entry: &OfnDirEntry) -> bool {
    if entry.is_dir || st.ofn.filters.entries.is_empty() {
        return true;
    }
    let idx = if st.ofn.n_filter_index > 0
        && (st.ofn.n_filter_index as usize) <= st.ofn.filters.entries.len()
    {
        (st.ofn.n_filter_index - 1) as usize
    } else {
        0
    };
    let f = &st.ofn.filters.entries[idx];
    ofn_match_filter_pattern(&f.pattern[..f.pattern_len], &entry.name[..entry.name_len])
}

fn ofn_find_file_in_dir(st: &OfnDialogState, name: &[u16]) -> Option<bool> {
    for e in &st.dir_entries {
        if !e.is_dir && cd_u16_eq_ignore_case(&e.name[..e.name_len], name) {
            return Some(e.is_readonly);
        }
    }
    None
}

pub fn ofn_commit_ok(st: &mut OfnDialogState, ctx: &mut CdContext) -> bool {
    let active_pat: Option<Vec<u16>> = if !st.ofn.filters.entries.is_empty()
        && st.ofn.n_filter_index >= 1
        && (st.ofn.n_filter_index as usize) <= st.ofn.filters.entries.len()
    {
        let f = &st.ofn.filters.entries[(st.ofn.n_filter_index - 1) as usize];
        Some(f.pattern[..f.pattern_len].to_vec())
    } else {
        None
    };

    let multiselect =
        !st.is_save && (st.ofn.flags & OFN_ALLOWMULTISELECT) != 0 && st.selected_indices.len() > 1;

    if multiselect {
        let mut needed = st.current_dir_len + 1;
        for &idx in &st.selected_indices {
            if let Some(e) = st.dir_entries.get(idx) {
                needed += e.name_len + 1;
            }
        }
        needed += 1;

        if needed > st.ofn.file_buf_cap {
            if !st.ofn.file_buf.is_empty() {
                st.ofn.file_buf[0] = needed.min(u16::MAX as usize) as u16;
            }
            st.outcome = CdDialogOutcome::Error;
            st.error_code = FNERR_BUFFERTOOSMALL;
            cd_set_extended_error(ctx, FNERR_BUFFERTOOSMALL);
            return false;
        }

        let mut pos = 0usize;
        for i in 0..st.current_dir_len {
            st.ofn.file_buf[pos] = st.current_dir[i];
            pos += 1;
        }
        st.ofn.file_buf[pos] = 0;
        pos += 1;
        st.ofn.n_file_offset = pos as u16;
        st.ofn.n_file_extension = 0;

        for &idx in &st.selected_indices {
            if let Some(e) = st.dir_entries.get(idx) {
                for j in 0..e.name_len {
                    st.ofn.file_buf[pos] = e.name[j];
                    pos += 1;
                }
                st.ofn.file_buf[pos] = 0;
                pos += 1;
            }
        }
        st.ofn.file_buf[pos] = 0;
        pos += 1;
        st.ofn.file_buf_len = pos;
        if st.readonly_checked {
            st.ofn.flags |= OFN_READONLY;
        } else {
            st.ofn.flags &= !OFN_READONLY;
        }
        st.outcome = CdDialogOutcome::Ok;
        cd_set_extended_error(ctx, CDERR_NONE);
        return true;
    }

    if !ofn_is_valid_filename(&st.edit_text[..st.edit_text_len]) {
        st.outcome = CdDialogOutcome::Error;
        st.error_code = FNERR_INVALIDFILENAME;
        cd_set_extended_error(ctx, FNERR_INVALIDFILENAME);
        return false;
    }

    let mut full = [0u16; COMDLG32_MAX_PATH];
    let mut full_len = ofn_join_path(
        &mut full,
        &st.current_dir[..st.current_dir_len],
        &st.edit_text[..st.edit_text_len],
    );

    full_len = ofn_apply_default_extension(
        &mut full,
        full_len,
        &st.ofn.def_ext[..st.ofn.def_ext_len],
        active_pat.as_deref(),
        &mut st.ofn.flags,
    );

    let (file_off, ext_off) = ofn_compute_path_offsets(&full[..full_len]);
    let found_ro = ofn_find_file_in_dir(st, &full[file_off as usize..full_len]);
    let exists = found_ro.is_some();
    let is_ro = found_ro.unwrap_or(false);

    if !st.is_save && (st.ofn.flags & OFN_FILEMUSTEXIST) != 0 && !exists {
        return false;
    }
    if st.is_save && (st.ofn.flags & OFN_NOREADONLYRETURN) != 0 && exists && is_ro {
        return false;
    }
    if st.is_save && (st.ofn.flags & OFN_OVERWRITEPROMPT) != 0 && exists && !st.overwrite_confirmed {
        return false;
    }

    if full_len + 1 > st.ofn.file_buf_cap {
        if !st.ofn.file_buf.is_empty() {
            st.ofn.file_buf[0] = (full_len + 1) as u16;
        }
        st.outcome = CdDialogOutcome::Error;
        st.error_code = FNERR_BUFFERTOOSMALL;
        cd_set_extended_error(ctx, FNERR_BUFFERTOOSMALL);
        return false;
    }

    st.ofn.file_buf_len = cd_u16_copy(&mut st.ofn.file_buf[..st.ofn.file_buf_cap], &full[..full_len]);
    st.ofn.n_file_offset = file_off;
    st.ofn.n_file_extension = ext_off;
    if st.readonly_checked {
        st.ofn.flags |= OFN_READONLY;
    } else {
        st.ofn.flags &= !OFN_READONLY;
    }

    st.outcome = CdDialogOutcome::Ok;
    cd_set_extended_error(ctx, CDERR_NONE);
    true
}

pub fn ofn_dlg_proc(
    st: &mut OfnDialogState,
    ctx: &mut CdContext,
    msg: u32,
    wparam: u32,
    lparam: u32,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            st.outcome = CdDialogOutcome::Pending;
            true
        }
        WM_COMMAND => {
            let ctrl_id = wparam & 0xFFFF;
            let notify = (wparam >> 16) & 0xFFFF;
            if ctrl_id == ID_OK {
                return ofn_commit_ok(st, ctx);
            }
            if ctrl_id == ID_CANCEL {
                st.outcome = CdDialogOutcome::Cancel;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if ctrl_id == ID_CMB1 && notify == CBN_SELCHANGE {
                let new_idx = lparam + 1;
                if new_idx >= 1 && (new_idx as usize) <= st.ofn.filters.entries.len() {
                    st.ofn.n_filter_index = new_idx;
                    return true;
                }
            }
            if ctrl_id == ID_CHX1 && notify == BN_CLICKED {
                st.readonly_checked = !st.readonly_checked;
                return true;
            }
            false
        }
        WM_CLOSE => {
            st.outcome = CdDialogOutcome::Cancel;
            cd_set_extended_error(ctx, CDERR_NONE);
            true
        }
        _ => false,
    }
}

/* ========================================================================= */
/* 2. ChooseColorW: Authentic 240-scale HLS <-> RGB math and dialog          */
/* ========================================================================= */

pub const fn cd_make_rgb(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

pub const fn cd_get_r(rgb: u32) -> u8 {
    (rgb & 0xFF) as u8
}

pub const fn cd_get_g(rgb: u32) -> u8 {
    ((rgb >> 8) & 0xFF) as u8
}

pub const fn cd_get_b(rgb: u32) -> u8 {
    ((rgb >> 16) & 0xFF) as u8
}

/// Authentic Windows XP `comdlg32.dll` 48 basic colors (6 rows x 8 columns),
/// stored as Win32 `COLORREF` (`0x00BBGGRR`).
pub const CD_BASIC_COLORS: [u32; CD_BASIC_COLOR_COUNT] = [
    /* Row 0 */
    0x0080_80FF, 0x0080_FFFF, 0x0080_FF80, 0x0080_FF00,
    0x00FF_FF80, 0x00FF_8000, 0x00C0_80FF, 0x00FF_80FF,
    /* Row 1 */
    0x0000_00FF, 0x0000_FFFF, 0x0000_FF80, 0x0040_FF00,
    0x00FF_FF00, 0x00C0_8000, 0x00C0_8080, 0x00FF_00FF,
    /* Row 2 */
    0x0040_4080, 0x0040_80FF, 0x0000_FF00, 0x0080_8000,
    0x0080_4000, 0x00FF_8080, 0x0040_0080, 0x0080_00FF,
    /* Row 3 */
    0x0000_0080, 0x0000_80FF, 0x0000_8000, 0x0040_8000,
    0x00FF_0000, 0x00A0_0000, 0x0080_0080, 0x00FF_0080,
    /* Row 4 */
    0x0000_0040, 0x0000_4080, 0x0000_4000, 0x0040_4000,
    0x0080_0000, 0x0040_0000, 0x0040_0040, 0x0080_0040,
    /* Row 5 */
    0x0000_0000, 0x0000_8080, 0x0040_8080, 0x0080_8080,
    0x0080_8040, 0x00C0_C0C0, 0x0040_0040, 0x00FF_FFFF,
];

/// Authentic Windows `comdlg32.dll` `RGBtoHLS` (KB29240).
/// Returns `(H, L, S)` where `H` is in `0..239` (or `UNDEFINED_HUE = 160` when
/// achromatic), `L` is in `0..=240`, and `S` is in `0..=240`.
pub fn cd_rgb_to_hls(colorref: u32) -> (u16, u16, u16) {
    let r = cd_get_r(colorref) as i32;
    let g = cd_get_g(colorref) as i32;
    let b = cd_get_b(colorref) as i32;

    let c_max = r.max(g).max(b);
    let c_min = r.min(g).min(b);

    let mut lum = (((c_max + c_min) * HLSMAX) + RGBMAX) / (2 * RGBMAX);
    let mut sat;
    let mut hue;

    if c_max == c_min {
        sat = 0;
        hue = UNDEFINED_HUE as i32;
    } else {
        let delta = c_max - c_min;
        let sum = c_max + c_min;

        if lum <= (HLSMAX / 2) {
            sat = ((delta * HLSMAX) + (sum / 2)) / sum;
        } else {
            let denom = 2 * RGBMAX - sum;
            sat = ((delta * HLSMAX) + (denom / 2)) / denom;
        }

        let r_delta = (((c_max - r) * (HLSMAX / 6)) + (delta / 2)) / delta;
        let g_delta = (((c_max - g) * (HLSMAX / 6)) + (delta / 2)) / delta;
        let b_delta = (((c_max - b) * (HLSMAX / 6)) + (delta / 2)) / delta;

        if r == c_max {
            hue = b_delta - g_delta;
        } else if g == c_max {
            hue = (HLSMAX / 3) + r_delta - b_delta;
        } else {
            hue = ((2 * HLSMAX) / 3) + g_delta - r_delta;
        }

        if hue < 0 {
            hue += HLSMAX;
        }
        if hue >= HLSMAX {
            hue -= HLSMAX;
        }
    }

    lum = lum.clamp(0, HLSMAX);
    sat = sat.clamp(0, HLSMAX);

    (hue as u16, lum as u16, sat as u16)
}

fn cd_hue_to_rgb(n1: i32, n2: i32, mut hue: i32) -> i32 {
    if hue < 0 {
        hue += HLSMAX;
    }
    if hue > HLSMAX {
        hue -= HLSMAX;
    }

    if hue < (HLSMAX / 6) {
        return n1 + (((n2 - n1) * hue + (HLSMAX / 12)) / (HLSMAX / 6));
    }
    if hue < (HLSMAX / 2) {
        return n2;
    }
    if hue < ((HLSMAX * 2) / 3) {
        return n1 + (((n2 - n1) * (((HLSMAX * 2) / 3) - hue) + (HLSMAX / 12)) / (HLSMAX / 6));
    }
    n1
}

/// Authentic Windows `comdlg32.dll` `HLStoRGB` (KB29240).
/// Returns Win32 `COLORREF` (`0x00BBGGRR`).
pub fn cd_hls_to_rgb(hue_in: u16, lum_in: u16, sat_in: u16) -> u32 {
    let hue = (hue_in % HLSMAX as u16) as i32;
    let lum = lum_in.min(HLSMAX as u16) as i32;
    let sat = sat_in.min(HLSMAX as u16) as i32;

    let (mut r, mut g, mut b);
    if sat == 0 {
        r = (lum * RGBMAX) / HLSMAX;
        g = r;
        b = r;
    } else {
        let magic2 = if lum <= (HLSMAX / 2) {
            (lum * (HLSMAX + sat) + (HLSMAX / 2)) / HLSMAX
        } else {
            lum + sat - ((lum * sat) + (HLSMAX / 2)) / HLSMAX
        };
        let magic1 = 2 * lum - magic2;

        r = (cd_hue_to_rgb(magic1, magic2, hue + (HLSMAX / 3)) * RGBMAX + (HLSMAX / 2)) / HLSMAX;
        g = (cd_hue_to_rgb(magic1, magic2, hue) * RGBMAX + (HLSMAX / 2)) / HLSMAX;
        b = (cd_hue_to_rgb(magic1, magic2, hue - (HLSMAX / 3)) * RGBMAX + (HLSMAX / 2)) / HLSMAX;
    }

    r = r.clamp(0, RGBMAX);
    g = g.clamp(0, RGBMAX);
    b = b.clamp(0, RGBMAX);

    cd_make_rgb(r as u8, g as u8, b as u8)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChooseColorW {
    pub l_struct_size: u32,
    pub hwnd_owner: u32,
    pub rgb_result: u32,
    pub cust_colors: [u32; CD_CUSTOM_COLOR_COUNT],
    pub flags: u32,
}

impl Default for ChooseColorW {
    fn default() -> Self {
        Self {
            l_struct_size: 36,
            hwnd_owner: 0,
            rgb_result: 0,
            cust_colors: [0x00FF_FFFF; CD_CUSTOM_COLOR_COUNT],
            flags: 0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct ChooseColorState {
    pub outcome: CdDialogOutcome,
    pub error_code: u32,
    pub cc: ChooseColorW,
    pub full_open: bool,
    pub hue: u16,
    pub lum: u16,
    pub sat: u16,
    pub red: u8,
    pub green: u8,
    pub blue: u8,
    pub selected_basic: usize,
    pub selected_custom: usize,
    pub using_custom_slot: bool,
}

fn cc_sync_from_rgb(st: &mut ChooseColorState, rgb: u32) {
    st.cc.rgb_result = rgb & 0x00FF_FFFF;
    st.red = cd_get_r(st.cc.rgb_result);
    st.green = cd_get_g(st.cc.rgb_result);
    st.blue = cd_get_b(st.cc.rgb_result);
    let (h, l, s) = cd_rgb_to_hls(st.cc.rgb_result);
    st.hue = h;
    st.lum = l;
    st.sat = s;
}

fn cc_sync_from_hls(st: &mut ChooseColorState, h: u16, l: u16, s: u16) {
    st.hue = h % HLSMAX as u16;
    st.lum = l.min(HLSMAX as u16);
    st.sat = s.min(HLSMAX as u16);
    st.cc.rgb_result = cd_hls_to_rgb(st.hue, st.lum, st.sat);
    st.red = cd_get_r(st.cc.rgb_result);
    st.green = cd_get_g(st.cc.rgb_result);
    st.blue = cd_get_b(st.cc.rgb_result);
}

pub fn cc_state_init(cc: ChooseColorW, ctx: &mut CdContext) -> Result<ChooseColorState, u32> {
    if cc.l_struct_size == 0 {
        cd_set_extended_error(ctx, CDERR_STRUCTSIZE);
        return Err(CDERR_STRUCTSIZE);
    }
    let prevent_full = (cc.flags & CC_PREVENTFULLOPEN) != 0;
    let full_open = !prevent_full && ((cc.flags & CC_FULLOPEN) != 0);
    let initial_rgb = if (cc.flags & CC_RGBINIT) != 0 {
        cc.rgb_result
    } else {
        0
    };

    let mut st = ChooseColorState {
        outcome: CdDialogOutcome::Pending,
        error_code: CDERR_NONE,
        cc,
        full_open,
        hue: 0,
        lum: 0,
        sat: 0,
        red: 0,
        green: 0,
        blue: 0,
        selected_basic: 0,
        selected_custom: 0,
        using_custom_slot: false,
    };
    cc_sync_from_rgb(&mut st, initial_rgb);
    cd_set_extended_error(ctx, CDERR_NONE);
    Ok(st)
}

pub fn cc_dlg_proc(
    st: &mut ChooseColorState,
    ctx: &mut CdContext,
    msg: u32,
    wparam: u32,
    lparam: u32,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            st.outcome = CdDialogOutcome::Pending;
            true
        }
        WM_COMMAND => {
            let ctrl_id = wparam & 0xFFFF;
            let notify = (wparam >> 16) & 0xFFFF;

            if ctrl_id == ID_OK {
                st.outcome = CdDialogOutcome::Ok;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if ctrl_id == ID_CANCEL {
                st.outcome = CdDialogOutcome::Cancel;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if ctrl_id == ID_COLOR_MIX && notify == BN_CLICKED {
                if (st.cc.flags & CC_PREVENTFULLOPEN) == 0 {
                    st.full_open = true;
                }
                return true;
            }
            if ctrl_id == ID_COLOR_ADD && notify == BN_CLICKED {
                st.cc.cust_colors[st.selected_custom] = st.cc.rgb_result;
                st.selected_custom = (st.selected_custom + 1) % CD_CUSTOM_COLOR_COUNT;
                return true;
            }
            if ctrl_id == ID_COLOR_BOX1 && (lparam as usize) < CD_BASIC_COLOR_COUNT {
                st.selected_basic = lparam as usize;
                st.using_custom_slot = false;
                cc_sync_from_rgb(st, CD_BASIC_COLORS[lparam as usize]);
                return true;
            }
            if ctrl_id == ID_COLOR_CUSTOM1 && (lparam as usize) < CD_CUSTOM_COLOR_COUNT {
                st.selected_custom = lparam as usize;
                st.using_custom_slot = true;
                cc_sync_from_rgb(st, st.cc.cust_colors[lparam as usize]);
                return true;
            }
            if ctrl_id == ID_COLOR_RED && notify == EN_CHANGE {
                let v = lparam.min(255) as u8;
                cc_sync_from_rgb(st, cd_make_rgb(v, st.green, st.blue));
                return true;
            }
            if ctrl_id == ID_COLOR_GREEN && notify == EN_CHANGE {
                let v = lparam.min(255) as u8;
                cc_sync_from_rgb(st, cd_make_rgb(st.red, v, st.blue));
                return true;
            }
            if ctrl_id == ID_COLOR_BLUE && notify == EN_CHANGE {
                let v = lparam.min(255) as u8;
                cc_sync_from_rgb(st, cd_make_rgb(st.red, st.green, v));
                return true;
            }
            if ctrl_id == ID_COLOR_HUE && notify == EN_CHANGE {
                let v = lparam.min((HLSMAX - 1) as u32) as u16;
                cc_sync_from_hls(st, v, st.lum, st.sat);
                return true;
            }
            if ctrl_id == ID_COLOR_SAT && notify == EN_CHANGE {
                let v = lparam.min(HLSMAX as u32) as u16;
                cc_sync_from_hls(st, st.hue, st.lum, v);
                return true;
            }
            if ctrl_id == ID_COLOR_LUM && notify == EN_CHANGE {
                let v = lparam.min(HLSMAX as u32) as u16;
                cc_sync_from_hls(st, st.hue, v, st.sat);
                return true;
            }
            false
        }
        WM_CLOSE => {
            st.outcome = CdDialogOutcome::Cancel;
            cd_set_extended_error(ctx, CDERR_NONE);
            true
        }
        _ => false,
    }
}

/* ========================================================================= */
/* 3. ChooseFontW: Point-to-height MulDiv, LOGFONTW, and dialog state        */
/* ========================================================================= */

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LogFontW {
    pub lf_height: i32,
    pub lf_width: i32,
    pub lf_escapement: i32,
    pub lf_orientation: i32,
    pub lf_weight: i32,
    pub lf_italic: u8,
    pub lf_underline: u8,
    pub lf_strikeout: u8,
    pub lf_charset: u8,
    pub lf_out_precision: u8,
    pub lf_clip_precision: u8,
    pub lf_quality: u8,
    pub lf_pitch_and_family: u8,
    pub lf_face_name: [u16; COMDLG32_LF_FACESIZE],
    pub lf_face_name_len: usize,
}

impl Default for LogFontW {
    fn default() -> Self {
        Self {
            lf_height: 0,
            lf_width: 0,
            lf_escapement: 0,
            lf_orientation: 0,
            lf_weight: FW_NORMAL,
            lf_italic: 0,
            lf_underline: 0,
            lf_strikeout: 0,
            lf_charset: ANSI_CHARSET,
            lf_out_precision: 0,
            lf_clip_precision: 0,
            lf_quality: 0,
            lf_pitch_and_family: VARIABLE_PITCH,
            lf_face_name: [0; COMDLG32_LF_FACESIZE],
            lf_face_name_len: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CfFontCatalogEntry {
    pub face_name: [u16; COMDLG32_LF_FACESIZE],
    pub face_name_len: usize,
    pub is_truetype: bool,
    pub is_fixed_pitch: bool,
    pub is_printer_font: bool,
    pub charset: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChooseFontW {
    pub l_struct_size: u32,
    pub hwnd_owner: u32,
    pub log_font: LogFontW,
    pub i_point_size: i32,
    pub flags: u32,
    pub rgb_colors: u32,
    pub n_font_type: u16,
    pub n_size_min: i32,
    pub n_size_max: i32,
    pub dpi_y: i32,
}

impl Default for ChooseFontW {
    fn default() -> Self {
        Self {
            l_struct_size: 60,
            hwnd_owner: 0,
            log_font: LogFontW::default(),
            i_point_size: 100,
            flags: CF_SCREENFONTS,
            rgb_colors: 0,
            n_font_type: SCREEN_FONTTYPE | REGULAR_FONTTYPE,
            n_size_min: 0,
            n_size_max: 0,
            dpi_y: 96,
        }
    }
}

#[derive(Clone, Debug)]
pub struct ChooseFontState {
    pub outcome: CdDialogOutcome,
    pub error_code: u32,
    pub cf: ChooseFontW,
    pub catalog: Vec<CfFontCatalogEntry>,
    pub selected_font: usize,
    pub selected_style: u32,
    pub point_size_tenths: i32,
}

pub const CF_STANDARD_POINT_SIZES: [i32; 16] = [
    8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72,
];

pub const CF_EFFECT_COLORS: [u32; 16] = [
    0x0000_0000, 0x0000_0080, 0x0000_8000, 0x0000_8080,
    0x0080_0000, 0x0080_0080, 0x0080_8000, 0x0080_8080,
    0x00C0_C0C0, 0x0000_00FF, 0x0000_FF00, 0x0000_FFFF,
    0x00FF_0000, 0x00FF_00FF, 0x00FF_FF00, 0x00FF_FFFF,
];

/// Win32 `ChooseFontW` point size (in tenths of a point) to `LOGFONTW.lfHeight`:
/// `lfHeight = -MulDiv(point_size_tenths, dpi_y, 720)`.
pub fn cf_point_tenths_to_lf_height(point_size_tenths: i32, mut dpi_y: i32) -> i32 {
    if dpi_y <= 0 {
        dpi_y = 96;
    }
    -cd_mul_div(point_size_tenths, dpi_y, 720)
}

/// Win32 `ChooseFontW` whole point size to `LOGFONTW.lfHeight`:
/// `lfHeight = -MulDiv(points, dpi_y, 72)`.
pub fn cf_points_to_lf_height(points: i32, mut dpi_y: i32) -> i32 {
    if dpi_y <= 0 {
        dpi_y = 96;
    }
    -cd_mul_div(points, dpi_y, 72)
}

/// Win32 `LOGFONTW.lfHeight` to `iPointSize` (in tenths of a point):
/// `iPointSize = MulDiv(|lfHeight|, 720, dpi_y)`.
pub fn cf_lf_height_to_point_tenths(lf_height: i32, mut dpi_y: i32) -> i32 {
    if dpi_y <= 0 {
        dpi_y = 96;
    }
    cd_mul_div(lf_height.abs(), 720, dpi_y)
}

fn cf_compute_font_type(lf: &LogFontW, is_printer: bool) -> u16 {
    let mut ft = if is_printer {
        PRINTER_FONTTYPE
    } else {
        SCREEN_FONTTYPE
    };
    let is_bold = lf.lf_weight >= FW_BOLD;
    let is_italic = lf.lf_italic != 0;
    if is_bold {
        ft |= BOLD_FONTTYPE;
    }
    if is_italic {
        ft |= ITALIC_FONTTYPE;
    }
    if !is_bold && !is_italic {
        ft |= REGULAR_FONTTYPE;
    }
    ft
}

fn cf_style_from_logfont(lf: &LogFontW) -> u32 {
    let is_bold = lf.lf_weight >= FW_BOLD;
    let is_italic = lf.lf_italic != 0;
    match (is_bold, is_italic) {
        (true, true) => 3,
        (true, false) => 2,
        (false, true) => 1,
        (false, false) => 0,
    }
}

fn cf_apply_style_to_logfont(lf: &mut LogFontW, style: u32) {
    match style {
        1 => {
            lf.lf_weight = FW_NORMAL;
            lf.lf_italic = 1;
        }
        2 => {
            lf.lf_weight = FW_BOLD;
            lf.lf_italic = 0;
        }
        3 => {
            lf.lf_weight = FW_BOLD;
            lf.lf_italic = 1;
        }
        _ => {
            lf.lf_weight = FW_NORMAL;
            lf.lf_italic = 0;
        }
    }
}

pub fn cf_entry_allowed(cf: &ChooseFontW, entry: &CfFontCatalogEntry) -> bool {
    if (cf.flags & CF_FIXEDPITCHONLY) != 0 && !entry.is_fixed_pitch {
        return false;
    }
    if (cf.flags & CF_TTONLY) != 0 && !entry.is_truetype {
        return false;
    }
    let allow_screen = (cf.flags & CF_SCREENFONTS) != 0;
    let allow_printer = (cf.flags & CF_PRINTERFONTS) != 0;
    if allow_screen || allow_printer {
        if entry.is_printer_font && !allow_printer {
            return false;
        }
        if !entry.is_printer_font && !allow_screen {
            return false;
        }
    }
    true
}

pub fn cf_state_init(
    mut cf: ChooseFontW,
    catalog_in: &[CfFontCatalogEntry],
    ctx: &mut CdContext,
) -> Result<ChooseFontState, u32> {
    if cf.l_struct_size == 0 {
        cd_set_extended_error(ctx, CDERR_STRUCTSIZE);
        return Err(CDERR_STRUCTSIZE);
    }
    if (cf.flags & (CF_SCREENFONTS | CF_PRINTERFONTS)) == 0 {
        cd_set_extended_error(ctx, CFERR_NOFONTS);
        return Err(CFERR_NOFONTS);
    }
    if (cf.flags & CF_LIMITSIZE) != 0 && cf.n_size_max < cf.n_size_min {
        cd_set_extended_error(ctx, CFERR_MAXLESSTHANMIN);
        return Err(CFERR_MAXLESSTHANMIN);
    }
    if cf.dpi_y <= 0 {
        cf.dpi_y = 96;
    }

    let mut catalog = Vec::new();
    for entry in catalog_in.iter().take(COMDLG32_MAX_FONTS) {
        if cf_entry_allowed(&cf, entry) {
            catalog.push(*entry);
        }
    }
    if catalog.is_empty() {
        cd_set_extended_error(ctx, CFERR_NOFONTS);
        return Err(CFERR_NOFONTS);
    }

    let mut selected_font = 0usize;
    let selected_style;
    let mut point_size_tenths;

    if (cf.flags & CF_INITTOLOGFONTSTRUCT) != 0 {
        selected_style = cf_style_from_logfont(&cf.log_font);
        point_size_tenths = if cf.log_font.lf_height != 0 {
            cf_lf_height_to_point_tenths(cf.log_font.lf_height, cf.dpi_y)
        } else {
            100
        };
        for (i, e) in catalog.iter().enumerate() {
            if cd_u16_eq_ignore_case(
                &e.face_name[..e.face_name_len],
                &cf.log_font.lf_face_name[..cf.log_font.lf_face_name_len],
            ) {
                selected_font = i;
                break;
            }
        }
    } else {
        selected_style = 0;
        point_size_tenths = 100;
        cf.log_font.lf_face_name_len = cd_u16_copy(
            &mut cf.log_font.lf_face_name,
            &catalog[0].face_name[..catalog[0].face_name_len],
        );
        cf_apply_style_to_logfont(&mut cf.log_font, 0);
    }

    if (cf.flags & CF_LIMITSIZE) != 0 {
        point_size_tenths = point_size_tenths.clamp(cf.n_size_min * 10, cf.n_size_max * 10);
    }

    cf.i_point_size = point_size_tenths;
    cf.log_font.lf_height = cf_point_tenths_to_lf_height(point_size_tenths, cf.dpi_y);
    cf.n_font_type = cf_compute_font_type(&cf.log_font, catalog[selected_font].is_printer_font);

    cd_set_extended_error(ctx, CDERR_NONE);
    Ok(ChooseFontState {
        outcome: CdDialogOutcome::Pending,
        error_code: CDERR_NONE,
        cf,
        catalog,
        selected_font,
        selected_style,
        point_size_tenths,
    })
}

fn cf_sync_logfont(st: &mut ChooseFontState) {
    let e = st.catalog[st.selected_font];
    st.cf.log_font.lf_face_name_len = cd_u16_copy(
        &mut st.cf.log_font.lf_face_name,
        &e.face_name[..e.face_name_len],
    );
    st.cf.log_font.lf_charset = e.charset;
    st.cf.log_font.lf_pitch_and_family = if e.is_fixed_pitch {
        FIXED_PITCH
    } else {
        VARIABLE_PITCH
    };
    cf_apply_style_to_logfont(&mut st.cf.log_font, st.selected_style);

    if (st.cf.flags & CF_LIMITSIZE) != 0 {
        st.point_size_tenths = st
            .point_size_tenths
            .clamp(st.cf.n_size_min * 10, st.cf.n_size_max * 10);
    }

    st.cf.i_point_size = st.point_size_tenths;
    st.cf.log_font.lf_height = cf_point_tenths_to_lf_height(st.point_size_tenths, st.cf.dpi_y);
    st.cf.n_font_type = cf_compute_font_type(&st.cf.log_font, e.is_printer_font);
}

pub fn cf_dlg_proc(
    st: &mut ChooseFontState,
    ctx: &mut CdContext,
    msg: u32,
    wparam: u32,
    lparam: u32,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            st.outcome = CdDialogOutcome::Pending;
            true
        }
        WM_CHOOSEFONT_SETFLAGS => {
            st.cf.flags = lparam;
            true
        }
        WM_COMMAND => {
            let ctrl_id = wparam & 0xFFFF;
            let notify = (wparam >> 16) & 0xFFFF;

            if ctrl_id == ID_OK {
                cf_sync_logfont(st);
                st.outcome = CdDialogOutcome::Ok;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if ctrl_id == ID_CANCEL {
                st.outcome = CdDialogOutcome::Cancel;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if ctrl_id == ID_CMB1 && notify == CBN_SELCHANGE && (lparam as usize) < st.catalog.len()
            {
                st.selected_font = lparam as usize;
                cf_sync_logfont(st);
                return true;
            }
            if ctrl_id == ID_CMB2 && notify == CBN_SELCHANGE && lparam <= 3 {
                st.selected_style = lparam;
                cf_sync_logfont(st);
                return true;
            }
            if ctrl_id == ID_CMB3 && notify == CBN_SELCHANGE && (lparam as usize) < 16 {
                st.point_size_tenths = CF_STANDARD_POINT_SIZES[lparam as usize] * 10;
                cf_sync_logfont(st);
                return true;
            }
            if ctrl_id == ID_CMB4
                && notify == CBN_SELCHANGE
                && (st.cf.flags & CF_EFFECTS) != 0
                && (lparam as usize) < 16
            {
                st.cf.rgb_colors = CF_EFFECT_COLORS[lparam as usize];
                return true;
            }
            if ctrl_id == ID_CHX1 && notify == BN_CLICKED && (st.cf.flags & CF_EFFECTS) != 0 {
                st.cf.log_font.lf_strikeout = if st.cf.log_font.lf_strikeout != 0 { 0 } else { 1 };
                return true;
            }
            if ctrl_id == ID_CHX2 && notify == BN_CLICKED && (st.cf.flags & CF_EFFECTS) != 0 {
                st.cf.log_font.lf_underline = if st.cf.log_font.lf_underline != 0 { 0 } else { 1 };
                return true;
            }
            false
        }
        WM_CLOSE => {
            st.outcome = CdDialogOutcome::Cancel;
            cd_set_extended_error(ctx, CDERR_NONE);
            true
        }
        _ => false,
    }
}

/* ========================================================================= */
/* 4. PrintDlgW: PRINTDLGW, DEVMODEW, DEVNAMES, and dialog state machine     */
/* ========================================================================= */

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DevModeW {
    pub dm_device_name: [u16; COMDLG32_CCHDEVICENAME],
    pub dm_device_name_len: usize,
    pub dm_spec_version: u16,
    pub dm_driver_version: u16,
    pub dm_size: u16,
    pub dm_fields: u32,
    pub dm_orientation: i16,
    pub dm_paper_size: i16,
    pub dm_copies: i16,
    pub dm_color: i16,
    pub dm_duplex: i16,
    pub dm_collate: i16,
}

impl Default for DevModeW {
    fn default() -> Self {
        Self {
            dm_device_name: [0; COMDLG32_CCHDEVICENAME],
            dm_device_name_len: 0,
            dm_spec_version: DM_SPECVERSION,
            dm_driver_version: 0x0501,
            dm_size: 220,
            dm_fields: 0,
            dm_orientation: DMORIENT_PORTRAIT,
            dm_paper_size: DMPAPER_LETTER,
            dm_copies: 1,
            dm_color: DMCOLOR_MONOCHROME,
            dm_duplex: DMDUP_SIMPLEX,
            dm_collate: DMCOLLATE_FALSE,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DevNamesW {
    pub driver: [u16; 64],
    pub driver_len: usize,
    pub device: [u16; COMDLG32_CCHDEVICENAME],
    pub device_len: usize,
    pub output: [u16; 64],
    pub output_len: usize,
    pub w_default: u16,
}

impl Default for DevNamesW {
    fn default() -> Self {
        Self {
            driver: [0; 64],
            driver_len: 0,
            device: [0; COMDLG32_CCHDEVICENAME],
            device_len: 0,
            output: [0; 64],
            output_len: 0,
            w_default: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PrintDeviceInfo {
    pub name: [u16; COMDLG32_CCHDEVICENAME],
    pub name_len: usize,
    pub driver: [u16; 64],
    pub driver_len: usize,
    pub port: [u16; 64],
    pub port_len: usize,
    pub is_default: bool,
    pub supports_color: bool,
    pub supports_duplex: bool,
    pub max_copies: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PrintDlgW {
    pub l_struct_size: u32,
    pub hwnd_owner: u32,
    pub has_devmode: bool,
    pub devmode: DevModeW,
    pub has_devnames: bool,
    pub devnames: DevNamesW,
    pub flags: u32,
    pub n_from_page: u16,
    pub n_to_page: u16,
    pub n_min_page: u16,
    pub n_max_page: u16,
    pub n_copies: u16,
    pub hdc: u32,
}

impl Default for PrintDlgW {
    fn default() -> Self {
        Self {
            l_struct_size: 66,
            hwnd_owner: 0,
            has_devmode: false,
            devmode: DevModeW::default(),
            has_devnames: false,
            devnames: DevNamesW::default(),
            flags: PD_ALLPAGES,
            n_from_page: 1,
            n_to_page: 1,
            n_min_page: 1,
            n_max_page: 1,
            n_copies: 1,
            hdc: 0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct PrintDlgState {
    pub outcome: CdDialogOutcome,
    pub error_code: u32,
    pub pd: PrintDlgW,
    pub printers: Vec<PrintDeviceInfo>,
    pub selected_printer: usize,
}

fn pd_populate_device(pd: &mut PrintDlgW, dev: &PrintDeviceInfo) {
    let mut dm = DevModeW::default();
    dm.dm_device_name_len = cd_u16_copy(&mut dm.dm_device_name, &dev.name[..dev.name_len]);
    dm.dm_fields = DM_ORIENTATION | DM_PAPERSIZE | DM_COPIES | DM_COLLATE;
    dm.dm_orientation = DMORIENT_PORTRAIT;
    dm.dm_paper_size = DMPAPER_LETTER;
    dm.dm_copies = if pd.n_copies > 0 { pd.n_copies as i16 } else { 1 };
    dm.dm_color = if dev.supports_color {
        DMCOLOR_COLOR
    } else {
        DMCOLOR_MONOCHROME
    };
    dm.dm_duplex = DMDUP_SIMPLEX;
    dm.dm_collate = if (pd.flags & PD_COLLATE) != 0 {
        DMCOLLATE_TRUE
    } else {
        DMCOLLATE_FALSE
    };
    if dev.supports_color {
        dm.dm_fields |= DM_COLOR;
    }
    if dev.supports_duplex {
        dm.dm_fields |= DM_DUPLEX;
    }
    pd.devmode = dm;
    pd.has_devmode = true;

    let mut dn = DevNamesW::default();
    dn.driver_len = cd_u16_copy(&mut dn.driver, &dev.driver[..dev.driver_len]);
    dn.device_len = cd_u16_copy(&mut dn.device, &dev.name[..dev.name_len]);
    dn.output_len = cd_u16_copy(&mut dn.output, &dev.port[..dev.port_len]);
    dn.w_default = if dev.is_default { DN_DEFAULTPRN } else { 0 };
    pd.devnames = dn;
    pd.has_devnames = true;
}

pub fn pd_state_init(
    mut pd: PrintDlgW,
    printers_in: &[PrintDeviceInfo],
    ctx: &mut CdContext,
) -> Result<PrintDlgState, u32> {
    if pd.l_struct_size == 0 {
        cd_set_extended_error(ctx, CDERR_STRUCTSIZE);
        return Err(CDERR_STRUCTSIZE);
    }
    if pd.n_copies == 0 {
        pd.n_copies = 1;
    }

    let printers: Vec<PrintDeviceInfo> = printers_in
        .iter()
        .take(COMDLG32_MAX_PRINTERS)
        .copied()
        .collect();
    if printers.is_empty() {
        cd_set_extended_error(ctx, PDERR_NODEVICES);
        return Err(PDERR_NODEVICES);
    }

    let default_idx = printers.iter().position(|p| p.is_default);

    /* PD_RETURNDEFAULT fast-path: return default printer without showing UI. */
    if (pd.flags & PD_RETURNDEFAULT) != 0 {
        if pd.has_devmode || pd.has_devnames {
            cd_set_extended_error(ctx, PDERR_RETDEFFAILURE);
            return Err(PDERR_RETDEFFAILURE);
        }
        let Some(idx) = default_idx else {
            cd_set_extended_error(ctx, PDERR_NODEFAULTPRN);
            return Err(PDERR_NODEFAULTPRN);
        };
        pd_populate_device(&mut pd, &printers[idx]);
        if (pd.flags & (PD_RETURNDC | PD_RETURNIC)) != 0 {
            pd.hdc = 0x1000 + idx as u32;
        }
        cd_set_extended_error(ctx, CDERR_NONE);
        return Ok(PrintDlgState {
            outcome: CdDialogOutcome::Ok,
            error_code: CDERR_NONE,
            pd,
            printers,
            selected_printer: idx,
        });
    }

    let selected_printer = default_idx.unwrap_or(0);
    if !pd.has_devmode || !pd.has_devnames {
        pd_populate_device(&mut pd, &printers[selected_printer]);
    }
    if (pd.flags & PD_NOSELECTION) != 0 {
        pd.flags &= !PD_SELECTION;
    }
    if (pd.flags & PD_NOPAGENUMS) != 0 {
        pd.flags &= !PD_PAGENUMS;
    }

    cd_set_extended_error(ctx, CDERR_NONE);
    Ok(PrintDlgState {
        outcome: CdDialogOutcome::Pending,
        error_code: CDERR_NONE,
        pd,
        printers,
        selected_printer,
    })
}

pub fn pd_commit_ok(st: &mut PrintDlgState, ctx: &mut CdContext) -> bool {
    let dev = st.printers[st.selected_printer];
    let max_copies = if dev.max_copies > 0 {
        dev.max_copies
    } else {
        9999
    };

    if st.pd.n_copies < 1 || st.pd.n_copies > max_copies {
        return false;
    }

    if (st.pd.flags & PD_PAGENUMS) != 0
        && (st.pd.n_from_page < st.pd.n_min_page
            || st.pd.n_to_page > st.pd.n_max_page
            || st.pd.n_from_page > st.pd.n_to_page)
    {
        return false;
    }

    if (st.pd.flags & PD_USEDEVMODECOPIESANDCOLLATE) != 0 {
        st.pd.devmode.dm_copies = st.pd.n_copies as i16;
        st.pd.devmode.dm_collate = if (st.pd.flags & PD_COLLATE) != 0 {
            DMCOLLATE_TRUE
        } else {
            DMCOLLATE_FALSE
        };
        st.pd.n_copies = 1;
    }

    if (st.pd.flags & (PD_RETURNDC | PD_RETURNIC)) != 0 {
        st.pd.hdc = 0x1000 + st.selected_printer as u32;
    }

    st.outcome = CdDialogOutcome::Ok;
    st.error_code = CDERR_NONE;
    cd_set_extended_error(ctx, CDERR_NONE);
    true
}

pub fn pd_dlg_proc(
    st: &mut PrintDlgState,
    ctx: &mut CdContext,
    msg: u32,
    wparam: u32,
    lparam: u32,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            st.outcome = CdDialogOutcome::Pending;
            true
        }
        WM_COMMAND => {
            let ctrl_id = wparam & 0xFFFF;
            let notify = (wparam >> 16) & 0xFFFF;

            if ctrl_id == ID_OK {
                return pd_commit_ok(st, ctx);
            }
            if ctrl_id == ID_CANCEL {
                st.outcome = CdDialogOutcome::Cancel;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if ctrl_id == ID_CMB4 && notify == CBN_SELCHANGE && (lparam as usize) < st.printers.len()
            {
                st.selected_printer = lparam as usize;
                let dev = st.printers[st.selected_printer];
                pd_populate_device(&mut st.pd, &dev);
                return true;
            }
            if ctrl_id == ID_RAD1 && notify == BN_CLICKED {
                st.pd.flags &= !(PD_SELECTION | PD_PAGENUMS | PD_CURRENTPAGE);
                return true;
            }
            if ctrl_id == ID_RAD2 && notify == BN_CLICKED && (st.pd.flags & PD_NOSELECTION) == 0 {
                st.pd.flags &= !(PD_PAGENUMS | PD_CURRENTPAGE);
                st.pd.flags |= PD_SELECTION;
                return true;
            }
            if ctrl_id == ID_RAD3 && notify == BN_CLICKED && (st.pd.flags & PD_NOPAGENUMS) == 0 {
                st.pd.flags &= !(PD_SELECTION | PD_CURRENTPAGE);
                st.pd.flags |= PD_PAGENUMS;
                return true;
            }
            if ctrl_id == ID_EDT1 && notify == EN_CHANGE {
                st.pd.n_from_page = lparam as u16;
                if (st.pd.flags & PD_NOPAGENUMS) == 0 {
                    st.pd.flags &= !(PD_SELECTION | PD_CURRENTPAGE);
                    st.pd.flags |= PD_PAGENUMS;
                }
                return true;
            }
            if ctrl_id == ID_EDT2 && notify == EN_CHANGE {
                st.pd.n_to_page = lparam as u16;
                if (st.pd.flags & PD_NOPAGENUMS) == 0 {
                    st.pd.flags &= !(PD_SELECTION | PD_CURRENTPAGE);
                    st.pd.flags |= PD_PAGENUMS;
                }
                return true;
            }
            if ctrl_id == ID_EDT3 && notify == EN_CHANGE {
                st.pd.n_copies = lparam as u16;
                return true;
            }
            if ctrl_id == ID_CHX1
                && notify == BN_CLICKED
                && (st.pd.flags & (PD_DISABLEPRINTTOFILE | PD_HIDEPRINTTOFILE)) == 0
            {
                st.pd.flags ^= PD_PRINTTOFILE;
                return true;
            }
            if ctrl_id == ID_CHX2 && notify == BN_CLICKED {
                st.pd.flags ^= PD_COLLATE;
                return true;
            }
            false
        }
        WM_CLOSE => {
            st.outcome = CdDialogOutcome::Cancel;
            cd_set_extended_error(ctx, CDERR_NONE);
            true
        }
        _ => false,
    }
}

/* ========================================================================= */
/* Unit tests                                                                */
/* ========================================================================= */

#[cfg(test)]
mod tests {
    use super::*;

    fn to_u16(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    fn from_u16(buf: &[u16]) -> String {
        String::from_utf16_lossy(buf)
    }

    fn make_dir_entry(name: &str, is_dir: bool, is_readonly: bool) -> OfnDirEntry {
        let mut e = OfnDirEntry::default();
        let u = to_u16(name);
        e.name_len = cd_u16_copy(&mut e.name, &u);
        e.is_dir = is_dir;
        e.is_readonly = is_readonly;
        e
    }

    fn make_font_entry(
        name: &str,
        is_truetype: bool,
        is_fixed_pitch: bool,
        is_printer_font: bool,
    ) -> CfFontCatalogEntry {
        let mut face_name = [0u16; COMDLG32_LF_FACESIZE];
        let u = to_u16(name);
        let face_name_len = cd_u16_copy(&mut face_name, &u);
        CfFontCatalogEntry {
            face_name,
            face_name_len,
            is_truetype,
            is_fixed_pitch,
            is_printer_font,
            charset: ANSI_CHARSET,
        }
    }

    fn make_printer(
        name: &str,
        driver: &str,
        port: &str,
        is_default: bool,
        supports_color: bool,
        max_copies: u16,
    ) -> PrintDeviceInfo {
        let mut p_name = [0u16; COMDLG32_CCHDEVICENAME];
        let mut p_drv = [0u16; 64];
        let mut p_port = [0u16; 64];
        let name_len = cd_u16_copy(&mut p_name, &to_u16(name));
        let driver_len = cd_u16_copy(&mut p_drv, &to_u16(driver));
        let port_len = cd_u16_copy(&mut p_port, &to_u16(port));
        PrintDeviceInfo {
            name: p_name,
            name_len,
            driver: p_drv,
            driver_len,
            port: p_port,
            port_len,
            is_default,
            supports_color,
            supports_duplex: true,
            max_copies,
        }
    }

    /* --- MulDiv & ChooseFontW height math tests --- */

    #[test]
    fn test_mul_div_exact_win32_rounding() {
        assert_eq!(cd_mul_div(10, 96, 72), 13);
        assert_eq!(cd_mul_div(11, 96, 72), 15); /* 14.666 -> 15 */
        assert_eq!(cd_mul_div(12, 96, 72), 16);
        assert_eq!(cd_mul_div(9, 96, 72), 12);
        assert_eq!(cd_mul_div(8, 96, 72), 11); /* 10.666 -> 11 */
        assert_eq!(cd_mul_div(1, 1, 2), 1); /* 0.5 rounds away from zero */
        assert_eq!(cd_mul_div(-1, 1, 2), -1); /* -0.5 rounds away from zero */
        assert_eq!(cd_mul_div(5, 1, 2), 3);
        assert_eq!(cd_mul_div(-5, 1, 2), -3);
        assert_eq!(cd_mul_div(100, 100, 0), -1); /* div by zero */
        assert_eq!(cd_mul_div(i32::MAX, 2, 1), -1); /* overflow */
        assert_eq!(cd_mul_div(i32::MIN, 1, 1), i32::MIN);
    }

    #[test]
    fn test_choose_font_point_to_height_muldiv() {
        assert_eq!(cf_points_to_lf_height(8, 96), -11);
        assert_eq!(cf_points_to_lf_height(9, 96), -12);
        assert_eq!(cf_points_to_lf_height(10, 96), -13);
        assert_eq!(cf_points_to_lf_height(11, 96), -15);
        assert_eq!(cf_points_to_lf_height(12, 96), -16);
        assert_eq!(cf_points_to_lf_height(72, 96), -96);
        assert_eq!(cf_point_tenths_to_lf_height(105, 96), -14); /* 10.5pt @ 96dpi = 14px */
        assert_eq!(cf_points_to_lf_height(12, 120), -20);
        assert_eq!(cf_lf_height_to_point_tenths(-16, 96), 120);
        assert_eq!(cf_lf_height_to_point_tenths(-20, 120), 120);
    }

    /* --- GetOpenFileNameW filter parsing and wildcard tests --- */

    #[test]
    fn test_ofn_parse_filter_string() {
        let raw = to_u16("Text Files (*.txt)\0*.txt;*.log\0C Sources\0*.c;*.h\0All Files (*.*)\0*.*\0\0");
        let mut list = OfnFilterList::default();
        let n = ofn_parse_filter_string(&raw, &mut list);
        assert_eq!(n, 3);
        assert_eq!(from_u16(&list.entries[0].label[..list.entries[0].label_len]), "Text Files (*.txt)");
        assert_eq!(from_u16(&list.entries[0].pattern[..list.entries[0].pattern_len]), "*.txt;*.log");
        assert_eq!(from_u16(&list.entries[1].pattern[..list.entries[1].pattern_len]), "*.c;*.h");
        assert_eq!(from_u16(&list.entries[2].pattern[..list.entries[2].pattern_len]), "*.*");
    }

    #[test]
    fn test_ofn_wildcard_matching() {
        /* *.* matches files with and without dots (Win32 rule) */
        assert!(ofn_match_filter_pattern(&to_u16("*.*"), &to_u16("README")));
        assert!(ofn_match_filter_pattern(&to_u16("*.*"), &to_u16("notes.txt")));
        assert!(!ofn_match_filter_pattern(&to_u16("*.*"), &to_u16("")));

        /* Case-insensitive multi-pattern with spaces around ';' */
        let pat = to_u16("*.c; *.h ; *.CPP");
        assert!(ofn_match_filter_pattern(&pat, &to_u16("main.C")));
        assert!(ofn_match_filter_pattern(&pat, &to_u16("header.h")));
        assert!(ofn_match_filter_pattern(&pat, &to_u16("Engine.cpp")));
        assert!(!ofn_match_filter_pattern(&pat, &to_u16("notes.txt")));

        /* Question mark and trailing-dot no-extension pattern */
        assert!(ofn_match_single_pattern(&to_u16("file?.txt"), &to_u16("file1.TXT")));
        assert!(!ofn_match_single_pattern(&to_u16("file?.txt"), &to_u16("file10.txt")));
        assert!(ofn_match_single_pattern(&to_u16("Makefile."), &to_u16("MAKEFILE")));
        assert!(!ofn_match_single_pattern(&to_u16("Makefile."), &to_u16("Makefile.in")));
    }

    #[test]
    fn test_ofn_path_offsets_and_default_ext() {
        let p = to_u16(r"C:\Users\vida\notes.txt");
        let (off, ext) = ofn_compute_path_offsets(&p);
        assert_eq!(off, 14);
        assert_eq!(ext, 20);
        assert_eq!(from_u16(&p[off as usize..]), "notes.txt");
        assert_eq!(from_u16(&p[ext as usize..]), "txt");

        let p2 = to_u16(r"C:\dir.v1\README");
        let (off2, ext2) = ofn_compute_path_offsets(&p2);
        assert_eq!(off2, 10);
        assert_eq!(ext2, 0);

        /* Default extension appending */
        let mut buf = [0u16; COMDLG32_MAX_PATH];
        let len = cd_u16_copy(&mut buf, &to_u16(r"C:\docs\report"));
        let mut flags = 0u32;
        let new_len = ofn_apply_default_extension(&mut buf, len, &to_u16("txt"), None, &mut flags);
        assert_eq!(from_u16(&buf[..new_len]), r"C:\docs\report.txt");
        assert_eq!(flags & OFN_EXTENSIONDIFFERENT, 0);

        /* Different extension sets OFN_EXTENSIONDIFFERENT */
        let len3 = cd_u16_copy(&mut buf, &to_u16(r"C:\docs\report.md"));
        let new_len3 = ofn_apply_default_extension(&mut buf, len3, &to_u16("txt"), None, &mut flags);
        assert_eq!(from_u16(&buf[..new_len3]), r"C:\docs\report.md");
        assert_ne!(flags & OFN_EXTENSIONDIFFERENT, 0);

        /* Trailing dot suppresses extension appending */
        let len4 = cd_u16_copy(&mut buf, &to_u16(r"C:\docs\README."));
        let new_len4 = ofn_apply_default_extension(&mut buf, len4, &to_u16("txt"), None, &mut flags);
        assert_eq!(from_u16(&buf[..new_len4]), r"C:\docs\README");
    }

    #[test]
    fn test_ofn_dialog_open_save_and_multiselect() {
        let mut ctx = CdContext::default();
        cd_context_init(&mut ctx);

        let mut ofn = OpenFileNameW::default();
        ofn.flags = OFN_EXPLORER | OFN_FILEMUSTEXIST;
        ofn.initial_dir_len = cd_u16_copy(&mut ofn.initial_dir, &to_u16(r"C:\work"));
        ofn.def_ext_len = cd_u16_copy(&mut ofn.def_ext, &to_u16("txt"));
        ofn_parse_filter_string(&to_u16("Text\0*.txt\0All\0*.*\0\0"), &mut ofn.filters);

        let mut st = ofn_state_init(ofn, false);
        st.dir_entries.push(make_dir_entry("hello.txt", false, false));
        st.dir_entries.push(make_dir_entry("world.txt", false, false));
        st.dir_entries.push(make_dir_entry("photo.png", false, false));

        assert!(ofn_entry_matches_active_filter(&st, &st.dir_entries[0]));
        assert!(!ofn_entry_matches_active_filter(&st, &st.dir_entries[2]));

        /* Missing file stays open under OFN_FILEMUSTEXIST */
        st.edit_text_len = cd_u16_copy(&mut st.edit_text, &to_u16("missing"));
        assert!(!ofn_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_OK, 0));
        assert_eq!(st.outcome, CdDialogOutcome::Pending);

        /* Existing file commits with default extension appended */
        st.edit_text_len = cd_u16_copy(&mut st.edit_text, &to_u16("hello"));
        assert!(ofn_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_OK, 0));
        assert_eq!(st.outcome, CdDialogOutcome::Ok);
        assert_eq!(from_u16(&st.ofn.file_buf[..st.ofn.file_buf_len]), r"C:\work\hello.txt");
        assert_eq!(st.ofn.n_file_offset, 8);
        assert_eq!(st.ofn.n_file_extension, 14);

        /* Multi-select Explorer double-NUL encoding */
        let mut ms_ofn = OpenFileNameW::default();
        ms_ofn.flags = OFN_EXPLORER | OFN_ALLOWMULTISELECT;
        ms_ofn.initial_dir_len = cd_u16_copy(&mut ms_ofn.initial_dir, &to_u16(r"C:\work"));
        let mut ms_st = ofn_state_init(ms_ofn, false);
        ms_st.dir_entries.push(make_dir_entry("a.txt", false, false));
        ms_st.dir_entries.push(make_dir_entry("b.txt", false, false));
        ms_st.selected_indices = vec![0, 1];
        assert!(ofn_dlg_proc(&mut ms_st, &mut ctx, WM_COMMAND, ID_OK, 0));
        assert_eq!(ms_st.outcome, CdDialogOutcome::Ok);
        assert_eq!(ms_st.ofn.n_file_offset, 8);
        let expected = to_u16("C:\\work\0a.txt\0b.txt\0\0");
        assert_eq!(&ms_st.ofn.file_buf[..ms_st.ofn.file_buf_len], expected.as_slice());

        /* Buffer too small sets FNERR_BUFFERTOOSMALL */
        let mut small_ofn = OpenFileNameW::default();
        small_ofn.file_buf_cap = 5;
        small_ofn.initial_dir_len = cd_u16_copy(&mut small_ofn.initial_dir, &to_u16(r"C:\work"));
        let mut small_st = ofn_state_init(small_ofn, true);
        small_st.edit_text_len = cd_u16_copy(&mut small_st.edit_text, &to_u16("longname.txt"));
        assert!(!ofn_dlg_proc(&mut small_st, &mut ctx, WM_COMMAND, ID_OK, 0));
        assert_eq!(small_st.outcome, CdDialogOutcome::Error);
        assert_eq!(cd_comm_dlg_extended_error(&ctx), FNERR_BUFFERTOOSMALL);
        assert_eq!(small_st.ofn.file_buf[0], 21);
    }

    /* --- ChooseColorW 240-scale HLS <-> RGB math tests --- */

    #[test]
    fn test_rgb_hls_240_scale_primaries_and_grays() {
        /* Pure Red: RGB(255, 0, 0) -> H=0, L=120, S=240 */
        let red = cd_make_rgb(255, 0, 0);
        assert_eq!(cd_rgb_to_hls(red), (0, 120, 240));
        assert_eq!(cd_hls_to_rgb(0, 120, 240), red);

        /* Pure Green: RGB(0, 255, 0) -> H=80, L=120, S=240 */
        let green = cd_make_rgb(0, 255, 0);
        assert_eq!(cd_rgb_to_hls(green), (80, 120, 240));
        assert_eq!(cd_hls_to_rgb(80, 120, 240), green);

        /* Pure Blue: RGB(0, 0, 255) -> H=160, L=120, S=240 */
        let blue = cd_make_rgb(0, 0, 255);
        assert_eq!(cd_rgb_to_hls(blue), (160, 120, 240));
        assert_eq!(cd_hls_to_rgb(160, 120, 240), blue);

        /* Yellow: RGB(255, 255, 0) -> H=40, L=120, S=240 */
        let yellow = cd_make_rgb(255, 255, 0);
        assert_eq!(cd_rgb_to_hls(yellow), (40, 120, 240));
        assert_eq!(cd_hls_to_rgb(40, 120, 240), yellow);

        /* Cyan: RGB(0, 255, 255) -> H=120, L=120, S=240 */
        let cyan = cd_make_rgb(0, 255, 255);
        assert_eq!(cd_rgb_to_hls(cyan), (120, 120, 240));
        assert_eq!(cd_hls_to_rgb(120, 120, 240), cyan);

        /* Magenta: RGB(255, 0, 255) -> H=200, L=120, S=240 */
        let magenta = cd_make_rgb(255, 0, 255);
        assert_eq!(cd_rgb_to_hls(magenta), (200, 120, 240));
        assert_eq!(cd_hls_to_rgb(200, 120, 240), magenta);

        /* Achromatic colors use UNDEFINED_HUE = 160 and S = 0 */
        assert_eq!(cd_rgb_to_hls(cd_make_rgb(0, 0, 0)), (UNDEFINED_HUE, 0, 0));
        assert_eq!(cd_rgb_to_hls(cd_make_rgb(255, 255, 255)), (UNDEFINED_HUE, 240, 0));
        assert_eq!(cd_rgb_to_hls(cd_make_rgb(128, 128, 128)), (UNDEFINED_HUE, 120, 0));
        assert_eq!(cd_hls_to_rgb(UNDEFINED_HUE, 0, 0), cd_make_rgb(0, 0, 0));
        assert_eq!(cd_hls_to_rgb(UNDEFINED_HUE, 240, 0), cd_make_rgb(255, 255, 255));
    }

    #[test]
    fn test_rgb_hls_roundtrip_all_48_basic_colors() {
        for &c in &CD_BASIC_COLORS {
            let (h, l, s) = cd_rgb_to_hls(c);
            let back = cd_hls_to_rgb(h, l, s);
            let dr = (cd_get_r(c) as i32 - cd_get_r(back) as i32).abs();
            let dg = (cd_get_g(c) as i32 - cd_get_g(back) as i32).abs();
            let db = (cd_get_b(c) as i32 - cd_get_b(back) as i32).abs();
            assert!(
                dr <= 2 && dg <= 2 && db <= 2,
                "color {c:#010x} -> ({h},{l},{s}) -> {back:#010x}"
            );
        }
    }

    #[test]
    fn test_choose_color_dialog_state_machine() {
        let mut ctx = CdContext::default();
        let mut cc = ChooseColorW::default();
        cc.flags = CC_RGBINIT | CC_FULLOPEN;
        cc.rgb_result = cd_make_rgb(0, 128, 255);

        let mut st = cc_state_init(cc, &mut ctx).unwrap();
        assert!(st.full_open);
        assert_eq!(st.red, 0);
        assert_eq!(st.green, 128);
        assert_eq!(st.blue, 255);

        /* Add to custom color slot 0 and advance to slot 1 */
        assert!(cc_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_COLOR_ADD | (BN_CLICKED << 16), 0));
        assert_eq!(st.cc.cust_colors[0], cd_make_rgb(0, 128, 255));
        assert_eq!(st.selected_custom, 1);

        /* Edit Hue to 80 (Green), Lum to 120, Sat to 240 */
        assert!(cc_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_COLOR_HUE | (EN_CHANGE << 16), 80));
        assert!(cc_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_COLOR_LUM | (EN_CHANGE << 16), 120));
        assert!(cc_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_COLOR_SAT | (EN_CHANGE << 16), 240));
        assert_eq!(st.cc.rgb_result, cd_make_rgb(0, 255, 0));

        assert!(cc_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_OK, 0));
        assert_eq!(st.outcome, CdDialogOutcome::Ok);
    }

    /* --- ChooseFontW dialog state machine tests --- */

    #[test]
    fn test_choose_font_dialog_state_machine() {
        let mut ctx = CdContext::default();
        let catalog = [
            make_font_entry("Arial", true, false, false),
            make_font_entry("Courier New", true, true, false),
            make_font_entry("System", false, false, false),
        ];

        /* Error on CF_LIMITSIZE with max < min */
        let mut bad_cf = ChooseFontW::default();
        bad_cf.flags = CF_SCREENFONTS | CF_LIMITSIZE;
        bad_cf.n_size_min = 20;
        bad_cf.n_size_max = 10;
        assert_eq!(cf_state_init(bad_cf, &catalog, &mut ctx).unwrap_err(), CFERR_MAXLESSTHANMIN);
        assert_eq!(cd_comm_dlg_extended_error(&ctx), CFERR_MAXLESSTHANMIN);

        /* Fixed-pitch + effects + limit size */
        let mut cf = ChooseFontW::default();
        cf.flags = CF_SCREENFONTS | CF_FIXEDPITCHONLY | CF_EFFECTS | CF_LIMITSIZE;
        cf.n_size_min = 8;
        cf.n_size_max = 24;
        cf.dpi_y = 96;

        let mut st = cf_state_init(cf, &catalog, &mut ctx).unwrap();
        assert_eq!(st.catalog.len(), 1);
        assert_eq!(
            from_u16(&st.cf.log_font.lf_face_name[..st.cf.log_font.lf_face_name_len]),
            "Courier New"
        );

        /* Select Bold Italic (style 3) and 48 pt (index 14, clamped to 24 pt) */
        assert!(cf_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_CMB2 | (CBN_SELCHANGE << 16), 3));
        assert!(cf_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_CMB3 | (CBN_SELCHANGE << 16), 14));
        assert!(cf_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_CHX1 | (BN_CLICKED << 16), 0));
        assert!(cf_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_OK, 0));

        assert_eq!(st.outcome, CdDialogOutcome::Ok);
        assert_eq!(st.cf.i_point_size, 240);
        assert_eq!(st.cf.log_font.lf_height, -32); /* -MulDiv(24, 96, 72) */
        assert_eq!(st.cf.log_font.lf_weight, FW_BOLD);
        assert_eq!(st.cf.log_font.lf_italic, 1);
        assert_eq!(st.cf.log_font.lf_strikeout, 1);
        assert_eq!(st.cf.n_font_type, SCREEN_FONTTYPE | BOLD_FONTTYPE | ITALIC_FONTTYPE);
    }

    /* --- PrintDlgW dialog state machine tests --- */

    #[test]
    fn test_print_dlg_return_default_and_errors() {
        let mut ctx = CdContext::default();
        let pd_empty = PrintDlgW::default();
        assert_eq!(pd_state_init(pd_empty, &[], &mut ctx).unwrap_err(), PDERR_NODEVICES);

        let printers_no_def = [make_printer("PDF Writer", "winspool", "FILE:", false, true, 99)];
        let mut pd_retdef = PrintDlgW::default();
        pd_retdef.flags = PD_RETURNDEFAULT | PD_RETURNDC;
        assert_eq!(
            pd_state_init(pd_retdef, &printers_no_def, &mut ctx).unwrap_err(),
            PDERR_NODEFAULTPRN
        );

        let printers = [
            make_printer("PDF Writer", "winspool", "FILE:", false, true, 99),
            make_printer("HP LaserJet", "winspool", "LPT1:", true, false, 999),
        ];
        let st = pd_state_init(pd_retdef, &printers, &mut ctx).unwrap();
        assert_eq!(st.outcome, CdDialogOutcome::Ok);
        assert!(st.pd.has_devmode);
        assert!(st.pd.has_devnames);
        assert_eq!(st.pd.devnames.w_default, DN_DEFAULTPRN);
        assert_eq!(
            from_u16(&st.pd.devnames.device[..st.pd.devnames.device_len]),
            "HP LaserJet"
        );
        assert_eq!(st.pd.hdc, 0x1001);
    }

    #[test]
    fn test_print_dlg_interactive_validation_and_copies() {
        let mut ctx = CdContext::default();
        let printers = [
            make_printer("HP LaserJet", "winspool", "LPT1:", true, false, 10),
            make_printer("Color Inkjet", "winspool", "USB001", false, true, 50),
        ];
        let mut pd = PrintDlgW::default();
        pd.flags = PD_USEDEVMODECOPIESANDCOLLATE | PD_RETURNDC;
        pd.n_min_page = 1;
        pd.n_max_page = 20;
        pd.n_from_page = 1;
        pd.n_to_page = 20;
        pd.n_copies = 1;

        let mut st = pd_state_init(pd, &printers, &mut ctx).unwrap();
        assert_eq!(st.outcome, CdDialogOutcome::Pending);

        /* Switch to printer 1 (Color Inkjet) */
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_CMB4 | (CBN_SELCHANGE << 16), 1));
        assert_eq!(st.pd.devmode.dm_color, DMCOLOR_COLOR);

        /* Invalid page range (from > to) blocks ID_OK */
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_EDT1 | (EN_CHANGE << 16), 15));
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_EDT2 | (EN_CHANGE << 16), 5));
        assert!(!pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_OK, 0));
        assert_eq!(st.outcome, CdDialogOutcome::Pending);

        /* Valid page range + 3 collated copies */
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_EDT1 | (EN_CHANGE << 16), 2));
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_EDT2 | (EN_CHANGE << 16), 10));
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_EDT3 | (EN_CHANGE << 16), 3));
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_CHX2 | (BN_CLICKED << 16), 0));
        assert!(pd_dlg_proc(&mut st, &mut ctx, WM_COMMAND, ID_OK, 0));

        assert_eq!(st.outcome, CdDialogOutcome::Ok);
        assert_eq!(st.pd.devmode.dm_copies, 3);
        assert_eq!(st.pd.devmode.dm_collate, DMCOLLATE_TRUE);
        assert_eq!(st.pd.n_copies, 1); /* moved into DEVMODEW */
        assert_eq!(st.pd.hdc, 0x1001);
    }
}
