//! Reassembled Windows 10/11 UWP Calculator (`Calculator.exe` / `Microsoft.WindowsCalculator`).
//!
//! Covers the modern UWP/WinUI Calculator shell and calculation engines:
//! - Hamburger `NavigationView` drawer with Calculator and Converter categories
//! - Standard, Scientific, Programmer, and Date Calculation modes
//! - Currency, Length, and Temperature unit converters
//! - History tape and multi-slot Memory flyout panel, Keep on Top compact toggle, and About dialog
//! - `RecompDialogSpec` / `RecompControlSpec` / `RecompMenuItem` / `RecompAccel` resource tables
//! - Fluent (Windows 10) and WinUI 3 (Windows 11) RGBA32 software rendering via `uxtheme`

#![forbid(unsafe_code)]

use crate::ported::edition_app_variants::{
    calc_variants::{draw_hamburger_icon_aa, draw_history_icon_aa},
    Rect as VariantRect,
};
use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, measure_text_px, TextStyle,
};
use crate::recomp::calc::{AngleMode, BinaryOp, CalcEngine, Radix, WordWidth};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Dialog resource IDs (UWP XAML view templates mapped to Win32 dialog specs)
// ---------------------------------------------------------------------------

pub const IDD_UWP_STANDARD: u32 = 0x1001;
pub const IDD_UWP_SCIENTIFIC: u32 = 0x1002;
pub const IDD_UWP_PROGRAMMER: u32 = 0x1003;
pub const IDD_UWP_DATE_CALC: u32 = 0x1004;
pub const IDD_UWP_CURRENCY: u32 = 0x1005;
pub const IDD_UWP_LENGTH: u32 = 0x1006;
pub const IDD_UWP_TEMPERATURE: u32 = 0x1007;
pub const IDD_UWP_NAV_PANE: u32 = 0x1010;
pub const IDD_UWP_HISTORY_MEMORY: u32 = 0x1011;
pub const IDD_UWP_ABOUT: u32 = 0x1012;

// ---------------------------------------------------------------------------
// Top chrome, display, navigation, and side-panel control IDs
// ---------------------------------------------------------------------------

pub const IDC_NAV_TOGGLE: u32 = 1001;
pub const IDC_MODE_TITLE: u32 = 1002;
pub const IDC_KEEP_ON_TOP: u32 = 1003;
pub const IDC_HISTORY_TOGGLE: u32 = 1004;
pub const IDC_EXPR_DISPLAY: u32 = 1010;
pub const IDC_RESULT_DISPLAY: u32 = 1011;

// Hamburger navigation drawer items.
pub const IDC_NAV_CLOSE: u32 = 1100;
pub const IDC_NAV_HDR_CALC: u32 = 1101;
pub const IDC_NAV_STANDARD: u32 = 1102;
pub const IDC_NAV_SCIENTIFIC: u32 = 1103;
pub const IDC_NAV_PROGRAMMER: u32 = 1104;
pub const IDC_NAV_DATE_CALC: u32 = 1105;
pub const IDC_NAV_HDR_CONV: u32 = 1106;
pub const IDC_NAV_CURRENCY: u32 = 1107;
pub const IDC_NAV_LENGTH: u32 = 1108;
pub const IDC_NAV_TEMPERATURE: u32 = 1109;
pub const IDC_NAV_ABOUT: u32 = 1110;

// History / Memory flyout controls.
pub const IDC_SIDE_TAB_HISTORY: u32 = 1120;
pub const IDC_SIDE_TAB_MEMORY: u32 = 1121;
pub const IDC_SIDE_LIST: u32 = 1122;
pub const IDC_SIDE_CLEAR: u32 = 1123;
pub const IDC_SIDE_CLOSE: u32 = 1124;

// About / Settings dialog controls.
pub const IDC_ABOUT_TITLE: u32 = 1130;
pub const IDC_ABOUT_VERSION: u32 = 1131;
pub const IDC_ABOUT_THEME_WIN10: u32 = 1132;
pub const IDC_ABOUT_THEME_WIN11: u32 = 1133;
pub const IDC_ABOUT_DIGIT_GROUP: u32 = 1134;
pub const IDC_ABOUT_CLOSE: u32 = 1135;

// ---------------------------------------------------------------------------
// Core calculator keypad command IDs (aligned with Windows calc conventions)
// ---------------------------------------------------------------------------

pub const IDC_SIGN: u32 = 80;
pub const IDC_CLEAR: u32 = 81;
pub const IDC_CE: u32 = 82;
pub const IDC_BACKSPACE: u32 = 83;
pub const IDC_DECIMAL: u32 = 84;
pub const IDC_AND: u32 = 86;
pub const IDC_OR: u32 = 87;
pub const IDC_XOR: u32 = 88;
pub const IDC_LSH: u32 = 89;
pub const IDC_RSH: u32 = 90;
pub const IDC_DIV: u32 = 91;
pub const IDC_MUL: u32 = 92;
pub const IDC_ADD: u32 = 93;
pub const IDC_SUB: u32 = 94;
pub const IDC_MOD: u32 = 95;
pub const IDC_PWR: u32 = 97;
pub const IDC_NOT: u32 = 101;
pub const IDC_SIN: u32 = 102;
pub const IDC_COS: u32 = 103;
pub const IDC_TAN: u32 = 104;
pub const IDC_LN: u32 = 105;
pub const IDC_LOG: u32 = 106;
pub const IDC_SQRT: u32 = 110;
pub const IDC_SQR: u32 = 111;
pub const IDC_FAC: u32 = 113;
pub const IDC_REC: u32 = 114;
pub const IDC_PERCENT: u32 = 118;
pub const IDC_FE: u32 = 119;
pub const IDC_PI: u32 = 120;
pub const IDC_EQU: u32 = 121;
pub const IDC_MC: u32 = 122;
pub const IDC_MR: u32 = 123;
pub const IDC_MS: u32 = 124;
pub const IDC_MPLUS: u32 = 125;
pub const IDC_MMINUS: u32 = 126;
pub const IDC_MEM_FLYOUT: u32 = 127;
pub const IDC_OPENP: u32 = 128;
pub const IDC_CLOSEP: u32 = 129;
pub const IDC_0: u32 = 130;
pub const IDC_1: u32 = 131;
pub const IDC_2: u32 = 132;
pub const IDC_3: u32 = 133;
pub const IDC_4: u32 = 134;
pub const IDC_5: u32 = 135;
pub const IDC_6: u32 = 136;
pub const IDC_7: u32 = 137;
pub const IDC_8: u32 = 138;
pub const IDC_9: u32 = 139;
pub const IDC_A: u32 = 140;
pub const IDC_B: u32 = 141;
pub const IDC_C: u32 = 142;
pub const IDC_D: u32 = 143;
pub const IDC_E: u32 = 144;
pub const IDC_F: u32 = 145;

// Scientific UWP extras.
pub const IDC_SECOND_FN: u32 = 146;
pub const IDC_HYP: u32 = 147;
pub const IDC_ANGLE_CYCLE: u32 = 148;
pub const IDC_EULER: u32 = 149;
pub const IDC_ABS: u32 = 152;
pub const IDC_TEN_POW: u32 = 153;

// Programmer UWP live radix rows, bit-toggling keypad toggle, and word-width toggle.
pub const IDC_PROG_HEX_ROW: u32 = 1200;
pub const IDC_PROG_DEC_ROW: u32 = 1201;
pub const IDC_PROG_OCT_ROW: u32 = 1202;
pub const IDC_PROG_BIN_ROW: u32 = 1203;
pub const IDC_WORD_WIDTH_CYCLE: u32 = 1204;
pub const IDC_PROG_BIT_KEYPAD: u32 = 1205;
/// Base virtual control ID for interactive 64-bit Programmer bit-toggling cells (`bit 0..=63`).
pub const IDC_PROG_BIT_BASE: u32 = 1220;

// Date Calculation mode controls.
pub const IDC_DATE_SUBMODE: u32 = 1300;
pub const IDC_DATE_FROM_LABEL: u32 = 1301;
pub const IDC_DATE_FROM: u32 = 1302;
pub const IDC_DATE_FROM_PREV: u32 = 1303;
pub const IDC_DATE_FROM_NEXT: u32 = 1304;
pub const IDC_DATE_TO_LABEL: u32 = 1305;
pub const IDC_DATE_TO: u32 = 1306;
pub const IDC_DATE_TO_PREV: u32 = 1307;
pub const IDC_DATE_TO_NEXT: u32 = 1308;
pub const IDC_DATE_OP_ADD: u32 = 1309;
pub const IDC_DATE_OP_SUB: u32 = 1310;
pub const IDC_DATE_OFFSET_LABEL: u32 = 1311;
pub const IDC_DATE_DAYS_MINUS: u32 = 1312;
pub const IDC_DATE_DAYS_PLUS: u32 = 1313;
pub const IDC_DATE_MONTHS_PLUS: u32 = 1314;
pub const IDC_DATE_YEARS_PLUS: u32 = 1315;
pub const IDC_DATE_RESULT_LABEL: u32 = 1316;
pub const IDC_DATE_RESULT: u32 = 1317;
pub const IDC_DATE_TOTAL_DAYS: u32 = 1318;

// Converter mode controls (shared across Currency, Length, Temperature).
pub const IDC_CONV_INPUT: u32 = 1400;
pub const IDC_CONV_FROM_UNIT: u32 = 1401;
pub const IDC_CONV_OUTPUT: u32 = 1402;
pub const IDC_CONV_TO_UNIT: u32 = 1403;
pub const IDC_CONV_SWAP: u32 = 1404;
pub const IDC_CONV_INFO: u32 = 1405;

// Context menu and command IDs.
pub const IDM_EDIT_COPY: u32 = 2001;
pub const IDM_EDIT_PASTE: u32 = 2002;
pub const IDM_CLEAR_HISTORY: u32 = 2003;
pub const IDM_CLEAR_ALL_MEMORY: u32 = 2004;
pub const IDM_TOGGLE_KEEP_ON_TOP: u32 = 2005;
pub const IDM_VIEW_THEME_WIN10: u32 = 2006;
pub const IDM_VIEW_THEME_WIN11: u32 = 2007;
pub const IDM_HELP_ABOUT: u32 = 2008;

// Standard Win32 style constants for dialog item specs.
const WS_VISIBLE_BTN: u32 = 0x5000_0000;
const WS_VISIBLE_RADIO: u32 = 0x5001_0004;
const WS_VISIBLE_CHECK: u32 = 0x5001_0003;
const WS_VISIBLE_EDIT: u32 = 0x5081_0802;
const WS_VISIBLE_STATIC: u32 = 0x5002_0002;
const WS_VISIBLE_LISTBOX: u32 = 0x50A0_0001;
const WS_VISIBLE_COMBO: u32 = 0x5021_0003;
const WS_DIALOG_STYLE: u32 = 0x90CA_00C0;
const WS_POPUP_OVERLAY: u32 = 0x8080_0040;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

// ---------------------------------------------------------------------------
// Dialog control layouts (DLU coordinates mapped with SEGOE_UI_9 = (7, 15))
// ---------------------------------------------------------------------------

const DIALOG_STANDARD_CONTROLS: &[RecompControlSpec] = &[
    // Top bar.
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 4, cx: 18, cy: 14 },
    RecompControlSpec { id: IDC_MODE_TITLE, class_name: "STATIC", text: "Standard", style: WS_VISIBLE_STATIC, ex_style: 0, x: 26, y: 6, cx: 88, cy: 12 },
    RecompControlSpec { id: IDC_KEEP_ON_TOP, class_name: "BUTTON", text: "Pin", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 4, cx: 20, cy: 14 },
    RecompControlSpec { id: IDC_HISTORY_TOGGLE, class_name: "BUTTON", text: "Hist", style: WS_VISIBLE_BTN, ex_style: 0, x: 142, y: 4, cx: 22, cy: 14 },
    // Display area.
    RecompControlSpec { id: IDC_EXPR_DISPLAY, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 22, cx: 158, cy: 10 },
    RecompControlSpec { id: IDC_RESULT_DISPLAY, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 34, cx: 158, cy: 22 },
    // Memory bar (MC MR M+ M- MS M^).
    RecompControlSpec { id: IDC_MC, class_name: "BUTTON", text: "MC", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 60, cx: 25, cy: 13 },
    RecompControlSpec { id: IDC_MR, class_name: "BUTTON", text: "MR", style: WS_VISIBLE_BTN, ex_style: 0, x: 31, y: 60, cx: 25, cy: 13 },
    RecompControlSpec { id: IDC_MPLUS, class_name: "BUTTON", text: "M+", style: WS_VISIBLE_BTN, ex_style: 0, x: 58, y: 60, cx: 25, cy: 13 },
    RecompControlSpec { id: IDC_MMINUS, class_name: "BUTTON", text: "M-", style: WS_VISIBLE_BTN, ex_style: 0, x: 85, y: 60, cx: 25, cy: 13 },
    RecompControlSpec { id: IDC_MS, class_name: "BUTTON", text: "MS", style: WS_VISIBLE_BTN, ex_style: 0, x: 112, y: 60, cx: 25, cy: 13 },
    RecompControlSpec { id: IDC_MEM_FLYOUT, class_name: "BUTTON", text: "M^", style: WS_VISIBLE_BTN, ex_style: 0, x: 139, y: 60, cx: 25, cy: 13 },
    // Row 0: % CE C <-
    RecompControlSpec { id: IDC_PERCENT, class_name: "BUTTON", text: "%", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 76, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 44, y: 76, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_CLEAR, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 84, y: 76, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 124, y: 76, cx: 40, cy: 20 },
    // Row 1: 1/x x^2 sqrt /
    RecompControlSpec { id: IDC_REC, class_name: "BUTTON", text: "1/x", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 98, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_SQR, class_name: "BUTTON", text: "x^2", style: WS_VISIBLE_BTN, ex_style: 0, x: 44, y: 98, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_SQRT, class_name: "BUTTON", text: "sqrt", style: WS_VISIBLE_BTN, ex_style: 0, x: 84, y: 98, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_DIV, class_name: "BUTTON", text: "/", style: WS_VISIBLE_BTN, ex_style: 0, x: 124, y: 98, cx: 40, cy: 20 },
    // Row 2: 7 8 9 *
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 120, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 44, y: 120, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 84, y: 120, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_MUL, class_name: "BUTTON", text: "*", style: WS_VISIBLE_BTN, ex_style: 0, x: 124, y: 120, cx: 40, cy: 20 },
    // Row 3: 4 5 6 -
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 142, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 44, y: 142, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 84, y: 142, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_SUB, class_name: "BUTTON", text: "-", style: WS_VISIBLE_BTN, ex_style: 0, x: 124, y: 142, cx: 40, cy: 20 },
    // Row 4: 1 2 3 +
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 164, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 44, y: 164, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 84, y: 164, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_ADD, class_name: "BUTTON", text: "+", style: WS_VISIBLE_BTN, ex_style: 0, x: 124, y: 164, cx: 40, cy: 20 },
    // Row 5: +/- 0 . =
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 186, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 44, y: 186, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_DECIMAL, class_name: "BUTTON", text: ".", style: WS_VISIBLE_BTN, ex_style: 0, x: 84, y: 186, cx: 38, cy: 20 },
    RecompControlSpec { id: IDC_EQU, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 124, y: 186, cx: 40, cy: 20 },
];

const DIALOG_SCIENTIFIC_CONTROLS: &[RecompControlSpec] = &[
    // Top bar.
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 4, cx: 18, cy: 14 },
    RecompControlSpec { id: IDC_MODE_TITLE, class_name: "STATIC", text: "Scientific", style: WS_VISIBLE_STATIC, ex_style: 0, x: 26, y: 6, cx: 120, cy: 12 },
    RecompControlSpec { id: IDC_HISTORY_TOGGLE, class_name: "BUTTON", text: "Hist", style: WS_VISIBLE_BTN, ex_style: 0, x: 170, y: 4, cx: 24, cy: 14 },
    // Display area.
    RecompControlSpec { id: IDC_EXPR_DISPLAY, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 20, cx: 188, cy: 10 },
    RecompControlSpec { id: IDC_RESULT_DISPLAY, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 32, cx: 188, cy: 20 },
    // Mode strip: DEG F-E HYP | MC MR M+ M- MS
    RecompControlSpec { id: IDC_ANGLE_CYCLE, class_name: "BUTTON", text: "DEG", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 55, cx: 24, cy: 13 },
    RecompControlSpec { id: IDC_FE, class_name: "BUTTON", text: "F-E", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 55, cx: 22, cy: 13 },
    RecompControlSpec { id: IDC_HYP, class_name: "BUTTON", text: "HYP", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 55, cx: 24, cy: 13 },
    RecompControlSpec { id: IDC_MC, class_name: "BUTTON", text: "MC", style: WS_VISIBLE_BTN, ex_style: 0, x: 82, y: 55, cx: 21, cy: 13 },
    RecompControlSpec { id: IDC_MR, class_name: "BUTTON", text: "MR", style: WS_VISIBLE_BTN, ex_style: 0, x: 105, y: 55, cx: 21, cy: 13 },
    RecompControlSpec { id: IDC_MPLUS, class_name: "BUTTON", text: "M+", style: WS_VISIBLE_BTN, ex_style: 0, x: 128, y: 55, cx: 21, cy: 13 },
    RecompControlSpec { id: IDC_MMINUS, class_name: "BUTTON", text: "M-", style: WS_VISIBLE_BTN, ex_style: 0, x: 151, y: 55, cx: 21, cy: 13 },
    RecompControlSpec { id: IDC_MS, class_name: "BUTTON", text: "MS", style: WS_VISIBLE_BTN, ex_style: 0, x: 174, y: 55, cx: 20, cy: 13 },
    // Row 0: 2nd pi e C <-
    RecompControlSpec { id: IDC_SECOND_FN, class_name: "BUTTON", text: "2nd", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 71, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_PI, class_name: "BUTTON", text: "pi", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 71, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_EULER, class_name: "BUTTON", text: "e", style: WS_VISIBLE_BTN, ex_style: 0, x: 80, y: 71, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_CLEAR, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 71, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 71, cx: 38, cy: 16 },
    // Row 1: x^2 1/x |x| sin cos
    RecompControlSpec { id: IDC_SQR, class_name: "BUTTON", text: "x^2", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 89, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_REC, class_name: "BUTTON", text: "1/x", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 89, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_ABS, class_name: "BUTTON", text: "|x|", style: WS_VISIBLE_BTN, ex_style: 0, x: 80, y: 89, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_SIN, class_name: "BUTTON", text: "sin", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 89, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_COS, class_name: "BUTTON", text: "cos", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 89, cx: 38, cy: 16 },
    // Row 2: sqrt ( ) n! tan
    RecompControlSpec { id: IDC_SQRT, class_name: "BUTTON", text: "sqrt", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 107, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_OPENP, class_name: "BUTTON", text: "(", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 107, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_CLOSEP, class_name: "BUTTON", text: ")", style: WS_VISIBLE_BTN, ex_style: 0, x: 80, y: 107, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_FAC, class_name: "BUTTON", text: "n!", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 107, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_TAN, class_name: "BUTTON", text: "tan", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 107, cx: 38, cy: 16 },
    // Row 3: x^y 7 8 9 /
    RecompControlSpec { id: IDC_PWR, class_name: "BUTTON", text: "x^y", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 125, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 125, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 80, y: 125, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 125, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_DIV, class_name: "BUTTON", text: "/", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 125, cx: 38, cy: 16 },
    // Row 4: 10^x 4 5 6 *
    RecompControlSpec { id: IDC_TEN_POW, class_name: "BUTTON", text: "10^x", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 143, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 143, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 80, y: 143, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 143, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_MUL, class_name: "BUTTON", text: "*", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 143, cx: 38, cy: 16 },
    // Row 5: log 1 2 3 -
    RecompControlSpec { id: IDC_LOG, class_name: "BUTTON", text: "log", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 161, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 161, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 80, y: 161, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 161, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_SUB, class_name: "BUTTON", text: "-", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 161, cx: 38, cy: 16 },
    // Row 6: ln +/- 0 . +
    RecompControlSpec { id: IDC_LN, class_name: "BUTTON", text: "ln", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 179, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 179, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 80, y: 179, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_DECIMAL, class_name: "BUTTON", text: ".", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 179, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_ADD, class_name: "BUTTON", text: "+", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 179, cx: 38, cy: 16 },
    // Row 7: mod CE =
    RecompControlSpec { id: IDC_MOD, class_name: "BUTTON", text: "mod", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 197, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 197, cx: 74, cy: 16 },
    RecompControlSpec { id: IDC_EQU, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 197, cx: 76, cy: 16 },
];

const DIALOG_PROGRAMMER_CONTROLS: &[RecompControlSpec] = &[
    // Top bar.
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 4, cx: 18, cy: 14 },
    RecompControlSpec { id: IDC_MODE_TITLE, class_name: "STATIC", text: "Programmer", style: WS_VISIBLE_STATIC, ex_style: 0, x: 26, y: 6, cx: 90, cy: 12 },
    RecompControlSpec { id: IDC_PROG_BIT_KEYPAD, class_name: "BUTTON", text: "Bits", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 4, cx: 32, cy: 14 },
    RecompControlSpec { id: IDC_WORD_WIDTH_CYCLE, class_name: "BUTTON", text: "QWORD", style: WS_VISIBLE_BTN, ex_style: 0, x: 152, y: 4, cx: 42, cy: 14 },
    // Main display + live multi-radix readout rows (click any row to switch active radix).
    RecompControlSpec { id: IDC_RESULT_DISPLAY, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 20, cx: 188, cy: 18 },
    RecompControlSpec { id: IDC_PROG_HEX_ROW, class_name: "BUTTON", text: "HEX  0", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 40, cx: 188, cy: 12 },
    RecompControlSpec { id: IDC_PROG_DEC_ROW, class_name: "BUTTON", text: "DEC  0", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 53, cx: 188, cy: 12 },
    RecompControlSpec { id: IDC_PROG_OCT_ROW, class_name: "BUTTON", text: "OCT  0", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 66, cx: 188, cy: 12 },
    RecompControlSpec { id: IDC_PROG_BIN_ROW, class_name: "BUTTON", text: "BIN  0", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 79, cx: 188, cy: 12 },
    // Row 0: AND OR XOR NOT LSH RSH
    RecompControlSpec { id: IDC_AND, class_name: "BUTTON", text: "AND", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 94, cx: 30, cy: 15 },
    RecompControlSpec { id: IDC_OR, class_name: "BUTTON", text: "OR", style: WS_VISIBLE_BTN, ex_style: 0, x: 36, y: 94, cx: 30, cy: 15 },
    RecompControlSpec { id: IDC_XOR, class_name: "BUTTON", text: "XOR", style: WS_VISIBLE_BTN, ex_style: 0, x: 68, y: 94, cx: 30, cy: 15 },
    RecompControlSpec { id: IDC_NOT, class_name: "BUTTON", text: "NOT", style: WS_VISIBLE_BTN, ex_style: 0, x: 100, y: 94, cx: 30, cy: 15 },
    RecompControlSpec { id: IDC_LSH, class_name: "BUTTON", text: "<<", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 94, cx: 30, cy: 15 },
    RecompControlSpec { id: IDC_RSH, class_name: "BUTTON", text: ">>", style: WS_VISIBLE_BTN, ex_style: 0, x: 164, y: 94, cx: 30, cy: 15 },
    // Row 1: A ( ) % CE C <-
    RecompControlSpec { id: IDC_A, class_name: "BUTTON", text: "A", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 111, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_OPENP, class_name: "BUTTON", text: "(", style: WS_VISIBLE_BTN, ex_style: 0, x: 36, y: 111, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_CLOSEP, class_name: "BUTTON", text: ")", style: WS_VISIBLE_BTN, ex_style: 0, x: 68, y: 111, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_MOD, class_name: "BUTTON", text: "Mod", style: WS_VISIBLE_BTN, ex_style: 0, x: 100, y: 111, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_CLEAR, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 111, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 164, y: 111, cx: 30, cy: 16 },
    // Row 2: B 7 8 9 / CE
    RecompControlSpec { id: IDC_B, class_name: "BUTTON", text: "B", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 129, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 36, y: 129, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 68, y: 129, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 100, y: 129, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_DIV, class_name: "BUTTON", text: "/", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 129, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 164, y: 129, cx: 30, cy: 16 },
    // Row 3: C 4 5 6 * MS
    RecompControlSpec { id: IDC_C, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 147, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 36, y: 147, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 68, y: 147, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 100, y: 147, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_MUL, class_name: "BUTTON", text: "*", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 147, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_MS, class_name: "BUTTON", text: "MS", style: WS_VISIBLE_BTN, ex_style: 0, x: 164, y: 147, cx: 30, cy: 16 },
    // Row 4: D 1 2 3 - MR
    RecompControlSpec { id: IDC_D, class_name: "BUTTON", text: "D", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 165, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 36, y: 165, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 68, y: 165, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 100, y: 165, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_SUB, class_name: "BUTTON", text: "-", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 165, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_MR, class_name: "BUTTON", text: "MR", style: WS_VISIBLE_BTN, ex_style: 0, x: 164, y: 165, cx: 30, cy: 16 },
    // Row 5: E F +/- 0 + =
    RecompControlSpec { id: IDC_E, class_name: "BUTTON", text: "E", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 183, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_F, class_name: "BUTTON", text: "F", style: WS_VISIBLE_BTN, ex_style: 0, x: 36, y: 183, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 68, y: 183, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 100, y: 183, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_ADD, class_name: "BUTTON", text: "+", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 183, cx: 30, cy: 16 },
    RecompControlSpec { id: IDC_EQU, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 164, y: 183, cx: 30, cy: 16 },
];

const DIALOG_DATE_CALC_CONTROLS: &[RecompControlSpec] = &[
    // Top bar.
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 4, cx: 18, cy: 14 },
    RecompControlSpec { id: IDC_MODE_TITLE, class_name: "STATIC", text: "Date Calculation", style: WS_VISIBLE_STATIC, ex_style: 0, x: 26, y: 6, cx: 136, cy: 12 },
    // Submode combo button: Difference between dates / Add or subtract days.
    RecompControlSpec { id: IDC_DATE_SUBMODE, class_name: "COMBOBOX", text: "Difference between dates", style: WS_VISIBLE_COMBO, ex_style: 0, x: 6, y: 24, cx: 156, cy: 15 },
    // From date row.
    RecompControlSpec { id: IDC_DATE_FROM_LABEL, class_name: "STATIC", text: "From", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 44, cx: 40, cy: 10 },
    RecompControlSpec { id: IDC_DATE_FROM, class_name: "EDIT", text: "2026-12-14", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 55, cx: 108, cy: 15 },
    RecompControlSpec { id: IDC_DATE_FROM_PREV, class_name: "BUTTON", text: "-1d", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 55, cx: 21, cy: 15 },
    RecompControlSpec { id: IDC_DATE_FROM_NEXT, class_name: "BUTTON", text: "+1d", style: WS_VISIBLE_BTN, ex_style: 0, x: 141, y: 55, cx: 21, cy: 15 },
    // To date row.
    RecompControlSpec { id: IDC_DATE_TO_LABEL, class_name: "STATIC", text: "To", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 76, cx: 40, cy: 10 },
    RecompControlSpec { id: IDC_DATE_TO, class_name: "EDIT", text: "2026-12-25", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 87, cx: 108, cy: 15 },
    RecompControlSpec { id: IDC_DATE_TO_PREV, class_name: "BUTTON", text: "-1d", style: WS_VISIBLE_BTN, ex_style: 0, x: 118, y: 87, cx: 21, cy: 15 },
    RecompControlSpec { id: IDC_DATE_TO_NEXT, class_name: "BUTTON", text: "+1d", style: WS_VISIBLE_BTN, ex_style: 0, x: 141, y: 87, cx: 21, cy: 15 },
    // Add/Subtract radio & offset steppers.
    RecompControlSpec { id: IDC_DATE_OP_ADD, class_name: "BUTTON", text: "Add", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 108, cx: 52, cy: 13 },
    RecompControlSpec { id: IDC_DATE_OP_SUB, class_name: "BUTTON", text: "Subtract", style: WS_VISIBLE_RADIO, ex_style: 0, x: 64, y: 108, cx: 64, cy: 13 },
    RecompControlSpec { id: IDC_DATE_OFFSET_LABEL, class_name: "STATIC", text: "Offset: 0y 0m 0d", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 124, cx: 156, cy: 10 },
    RecompControlSpec { id: IDC_DATE_DAYS_MINUS, class_name: "BUTTON", text: "-1d", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 136, cx: 36, cy: 15 },
    RecompControlSpec { id: IDC_DATE_DAYS_PLUS, class_name: "BUTTON", text: "+1d", style: WS_VISIBLE_BTN, ex_style: 0, x: 46, y: 136, cx: 36, cy: 15 },
    RecompControlSpec { id: IDC_DATE_MONTHS_PLUS, class_name: "BUTTON", text: "+1m", style: WS_VISIBLE_BTN, ex_style: 0, x: 86, y: 136, cx: 36, cy: 15 },
    RecompControlSpec { id: IDC_DATE_YEARS_PLUS, class_name: "BUTTON", text: "+1y", style: WS_VISIBLE_BTN, ex_style: 0, x: 126, y: 136, cx: 36, cy: 15 },
    // Result readout.
    RecompControlSpec { id: IDC_DATE_RESULT_LABEL, class_name: "STATIC", text: "Difference", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 158, cx: 80, cy: 10 },
    RecompControlSpec { id: IDC_DATE_RESULT, class_name: "EDIT", text: "1 week, 4 days", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 170, cx: 156, cy: 16 },
    RecompControlSpec { id: IDC_DATE_TOTAL_DAYS, class_name: "STATIC", text: "11 days", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 190, cx: 156, cy: 12 },
];

const DIALOG_CONVERTER_CONTROLS: &[RecompControlSpec] = &[
    // Top bar.
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 4, cx: 18, cy: 14 },
    RecompControlSpec { id: IDC_MODE_TITLE, class_name: "STATIC", text: "Converter", style: WS_VISIBLE_STATIC, ex_style: 0, x: 26, y: 6, cx: 108, cy: 12 },
    RecompControlSpec { id: IDC_CONV_SWAP, class_name: "BUTTON", text: "Swap", style: WS_VISIBLE_BTN, ex_style: 0, x: 138, y: 4, cx: 26, cy: 14 },
    // Input value + From unit combo.
    RecompControlSpec { id: IDC_CONV_INPUT, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 22, cx: 158, cy: 18 },
    RecompControlSpec { id: IDC_CONV_FROM_UNIT, class_name: "COMBOBOX", text: "Unit A", style: WS_VISIBLE_COMBO, ex_style: 0, x: 6, y: 42, cx: 158, cy: 14 },
    // Output value + To unit combo.
    RecompControlSpec { id: IDC_CONV_OUTPUT, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 60, cx: 158, cy: 18 },
    RecompControlSpec { id: IDC_CONV_TO_UNIT, class_name: "COMBOBOX", text: "Unit B", style: WS_VISIBLE_COMBO, ex_style: 0, x: 6, y: 80, cx: 158, cy: 14 },
    // Supplementary rate / equivalence readout.
    RecompControlSpec { id: IDC_CONV_INFO, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 97, cx: 158, cy: 10 },
    // Keypad row 0: CE <-
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 58, y: 110, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 112, y: 110, cx: 52, cy: 18 },
    // Row 1: 7 8 9
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 130, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 58, y: 130, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 112, y: 130, cx: 52, cy: 18 },
    // Row 2: 4 5 6
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 150, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 58, y: 150, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 112, y: 150, cx: 52, cy: 18 },
    // Row 3: 1 2 3
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 170, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 58, y: 170, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 112, y: 170, cx: 52, cy: 18 },
    // Row 4: +/- 0 .
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 190, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 58, y: 190, cx: 51, cy: 18 },
    RecompControlSpec { id: IDC_DECIMAL, class_name: "BUTTON", text: ".", style: WS_VISIBLE_BTN, ex_style: 0, x: 112, y: 190, cx: 52, cy: 18 },
];

const DIALOG_NAV_PANE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NAV_CLOSE, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 4, cx: 18, cy: 14 },
    RecompControlSpec { id: IDC_NAV_HDR_CALC, class_name: "STATIC", text: "Calculator", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 22, cx: 108, cy: 10 },
    RecompControlSpec { id: IDC_NAV_STANDARD, class_name: "BUTTON", text: "Standard", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 34, cx: 112, cy: 15 },
    RecompControlSpec { id: IDC_NAV_SCIENTIFIC, class_name: "BUTTON", text: "Scientific", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 51, cx: 112, cy: 15 },
    RecompControlSpec { id: IDC_NAV_PROGRAMMER, class_name: "BUTTON", text: "Programmer", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 68, cx: 112, cy: 15 },
    RecompControlSpec { id: IDC_NAV_DATE_CALC, class_name: "BUTTON", text: "Date Calculation", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 85, cx: 112, cy: 15 },
    RecompControlSpec { id: IDC_NAV_HDR_CONV, class_name: "STATIC", text: "Converter", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 104, cx: 108, cy: 10 },
    RecompControlSpec { id: IDC_NAV_CURRENCY, class_name: "BUTTON", text: "Currency", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 116, cx: 112, cy: 15 },
    RecompControlSpec { id: IDC_NAV_LENGTH, class_name: "BUTTON", text: "Length", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 133, cx: 112, cy: 15 },
    RecompControlSpec { id: IDC_NAV_TEMPERATURE, class_name: "BUTTON", text: "Temperature", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 150, cx: 112, cy: 15 },
    RecompControlSpec { id: IDC_NAV_ABOUT, class_name: "BUTTON", text: "Settings / About", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 186, cx: 112, cy: 16 },
];

const DIALOG_HISTORY_MEMORY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_SIDE_TAB_HISTORY, class_name: "BUTTON", text: "History", style: WS_VISIBLE_BTN, ex_style: 0, x: 4, y: 4, cx: 48, cy: 15 },
    RecompControlSpec { id: IDC_SIDE_TAB_MEMORY, class_name: "BUTTON", text: "Memory", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 4, cx: 48, cy: 15 },
    RecompControlSpec { id: IDC_SIDE_CLOSE, class_name: "BUTTON", text: "X", style: WS_VISIBLE_BTN, ex_style: 0, x: 104, y: 4, cx: 16, cy: 15 },
    RecompControlSpec { id: IDC_SIDE_LIST, class_name: "LISTBOX", text: "There's no history yet", style: WS_VISIBLE_LISTBOX, ex_style: 0, x: 4, y: 23, cx: 116, cy: 158 },
    RecompControlSpec { id: IDC_SIDE_CLEAR, class_name: "BUTTON", text: "Clear", style: WS_VISIBLE_BTN, ex_style: 0, x: 76, y: 185, cx: 44, cy: 16 },
];

const DIALOG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_ABOUT_TITLE, class_name: "STATIC", text: "Windows Calculator (UWP)", style: WS_VISIBLE_STATIC, ex_style: 0, x: 8, y: 8, cx: 132, cy: 12 },
    RecompControlSpec { id: IDC_ABOUT_VERSION, class_name: "STATIC", text: "Version 11.2405.2.0", style: WS_VISIBLE_STATIC, ex_style: 0, x: 8, y: 22, cx: 132, cy: 10 },
    RecompControlSpec { id: IDC_ABOUT_THEME_WIN10, class_name: "BUTTON", text: "Windows 10 Fluent", style: WS_VISIBLE_RADIO, ex_style: 0, x: 8, y: 38, cx: 132, cy: 14 },
    RecompControlSpec { id: IDC_ABOUT_THEME_WIN11, class_name: "BUTTON", text: "Windows 11 WinUI 3", style: WS_VISIBLE_RADIO, ex_style: 0, x: 8, y: 54, cx: 132, cy: 14 },
    RecompControlSpec { id: IDC_ABOUT_DIGIT_GROUP, class_name: "BUTTON", text: "Digit grouping", style: WS_VISIBLE_CHECK, ex_style: 0, x: 8, y: 72, cx: 132, cy: 14 },
    RecompControlSpec { id: IDC_ABOUT_CLOSE, class_name: "BUTTON", text: "Close", style: WS_VISIBLE_BTN, ex_style: 0, x: 96, y: 92, cx: 44, cy: 16 },
];

// ---------------------------------------------------------------------------
// Dialog template specifications
// ---------------------------------------------------------------------------

pub const DIALOG_STANDARD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_STANDARD,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 168,
    cy: 210,
    controls: DIALOG_STANDARD_CONTROLS,
};

pub const DIALOG_SCIENTIFIC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_SCIENTIFIC,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 198,
    cy: 217,
    controls: DIALOG_SCIENTIFIC_CONTROLS,
};

pub const DIALOG_PROGRAMMER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_PROGRAMMER,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 198,
    cy: 204,
    controls: DIALOG_PROGRAMMER_CONTROLS,
};

pub const DIALOG_DATE_CALC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_DATE_CALC,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 168,
    cy: 210,
    controls: DIALOG_DATE_CALC_CONTROLS,
};

pub const DIALOG_CURRENCY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_CURRENCY,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 168,
    cy: 212,
    controls: DIALOG_CONVERTER_CONTROLS,
};

pub const DIALOG_LENGTH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_LENGTH,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 168,
    cy: 212,
    controls: DIALOG_CONVERTER_CONTROLS,
};

pub const DIALOG_TEMPERATURE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_TEMPERATURE,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 168,
    cy: 212,
    controls: DIALOG_CONVERTER_CONTROLS,
};

pub const DIALOG_NAV_PANE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_NAV_PANE,
    title: "Navigation",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP_OVERLAY,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 120,
    cy: 206,
    controls: DIALOG_NAV_PANE_CONTROLS,
};

pub const DIALOG_HISTORY_MEMORY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_HISTORY_MEMORY,
    title: "History & Memory",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP_OVERLAY,
    ex_style: 0,
    x: 44,
    y: 0,
    cx: 124,
    cy: 206,
    controls: DIALOG_HISTORY_MEMORY_CONTROLS,
};

pub const DIALOG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UWP_ABOUT,
    title: "About Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP_OVERLAY,
    ex_style: 0,
    x: 10,
    y: 44,
    cx: 148,
    cy: 114,
    controls: DIALOG_ABOUT_CONTROLS,
};

pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DIALOG_STANDARD,
    &DIALOG_SCIENTIFIC,
    &DIALOG_PROGRAMMER,
    &DIALOG_DATE_CALC,
    &DIALOG_CURRENCY,
    &DIALOG_LENGTH,
    &DIALOG_TEMPERATURE,
    &DIALOG_NAV_PANE,
    &DIALOG_HISTORY_MEMORY,
    &DIALOG_ABOUT,
];

// ---------------------------------------------------------------------------
// Menu trees (Hamburger Navigation + Display Context Menu)
// ---------------------------------------------------------------------------

const MENU_NAV_CALCULATOR_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDC_NAV_STANDARD, flags: MF_STRING, text: "Standard\tAlt+1", children: &[] },
    RecompMenuItem { id: IDC_NAV_SCIENTIFIC, flags: MF_STRING, text: "Scientific\tAlt+2", children: &[] },
    RecompMenuItem { id: IDC_NAV_PROGRAMMER, flags: MF_STRING, text: "Programmer\tAlt+3", children: &[] },
    RecompMenuItem { id: IDC_NAV_DATE_CALC, flags: MF_STRING, text: "Date Calculation\tAlt+4", children: &[] },
];

const MENU_NAV_CONVERTER_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDC_NAV_CURRENCY, flags: MF_STRING, text: "Currency", children: &[] },
    RecompMenuItem { id: IDC_NAV_LENGTH, flags: MF_STRING, text: "Length", children: &[] },
    RecompMenuItem { id: IDC_NAV_TEMPERATURE, flags: MF_STRING, text: "Temperature", children: &[] },
];

const MENU_NAV_SETTINGS_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TOGGLE_KEEP_ON_TOP, flags: MF_STRING, text: "Keep on top\tAlt+Up", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_THEME_WIN10, flags: MF_STRING, text: "Windows 10 Fluent", children: &[] },
    RecompMenuItem { id: IDM_VIEW_THEME_WIN11, flags: MF_STRING, text: "Windows 11 WinUI 3", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_HELP_ABOUT, flags: MF_STRING, text: "About Calculator", children: &[] },
];

pub const MENU_HAMBURGER_NAV: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Calculator", children: MENU_NAV_CALCULATOR_CHILDREN },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Converter", children: MENU_NAV_CONVERTER_CHILDREN },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Settings", children: MENU_NAV_SETTINGS_CHILDREN },
];

pub const MENU_CONTEXT_DISPLAY: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDIT_COPY, flags: MF_STRING, text: "&Copy\tCtrl+C", children: &[] },
    RecompMenuItem { id: IDM_EDIT_PASTE, flags: MF_STRING, text: "&Paste\tCtrl+V", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_CLEAR_HISTORY, flags: MF_STRING, text: "Clear &History", children: &[] },
    RecompMenuItem { id: IDM_CLEAR_ALL_MEMORY, flags: MF_STRING, text: "Clear All &Memory", children: &[] },
];

pub const ALL_MENU_TREES: &[&[RecompMenuItem]] = &[MENU_HAMBURGER_NAV, MENU_CONTEXT_DISPLAY];

// ---------------------------------------------------------------------------
// Keyboard accelerator table (FVIRTKEY = 0x01, FCONTROL = 0x08, FALT = 0x10)
// ---------------------------------------------------------------------------

pub const FVIRTKEY: u16 = 0x01;
pub const FCONTROL: u16 = 0x08;
pub const FALT: u16 = 0x10;

pub const UWP_CALC_ACCELERATORS: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FALT, key: b'1' as u16, cmd: IDC_NAV_STANDARD as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'2' as u16, cmd: IDC_NAV_SCIENTIFIC as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'3' as u16, cmd: IDC_NAV_PROGRAMMER as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'4' as u16, cmd: IDC_NAV_DATE_CALC as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'C' as u16, cmd: IDM_EDIT_COPY as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'V' as u16, cmd: IDM_EDIT_PASTE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'H' as u16, cmd: IDC_HISTORY_TOGGLE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'M' as u16, cmd: IDC_MS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDC_MPLUS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Q' as u16, cmd: IDC_MMINUS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'R' as u16, cmd: IDC_MR as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'L' as u16, cmd: IDC_MC as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x26, cmd: IDM_TOGGLE_KEEP_ON_TOP as u16 }, // Alt+Up
    RecompAccel { virt: FVIRTKEY, key: 0x1B, cmd: IDC_CLEAR as u16 }, // VK_ESCAPE
    RecompAccel { virt: FVIRTKEY, key: 0x2E, cmd: IDC_CE as u16 }, // VK_DELETE
    RecompAccel { virt: FVIRTKEY, key: 0x08, cmd: IDC_BACKSPACE as u16 }, // VK_BACK
    RecompAccel { virt: FVIRTKEY, key: 0x78, cmd: IDC_SIGN as u16 }, // VK_F9
];

// ---------------------------------------------------------------------------
// Mode, History, Memory, Date, and Converter domain models
// ---------------------------------------------------------------------------

/// Active view mode in Windows 10/11 UWP Calculator.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum UwpCalcMode {
    Standard,
    Scientific,
    Programmer,
    DateCalculation,
    Currency,
    Length,
    Temperature,
}

impl UwpCalcMode {
    pub const ALL: [UwpCalcMode; 7] = [
        Self::Standard,
        Self::Scientific,
        Self::Programmer,
        Self::DateCalculation,
        Self::Currency,
        Self::Length,
        Self::Temperature,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            Self::Standard => "Standard",
            Self::Scientific => "Scientific",
            Self::Programmer => "Programmer",
            Self::DateCalculation => "Date Calculation",
            Self::Currency => "Currency",
            Self::Length => "Length",
            Self::Temperature => "Temperature",
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Standard => &DIALOG_STANDARD,
            Self::Scientific => &DIALOG_SCIENTIFIC,
            Self::Programmer => &DIALOG_PROGRAMMER,
            Self::DateCalculation => &DIALOG_DATE_CALC,
            Self::Currency => &DIALOG_CURRENCY,
            Self::Length => &DIALOG_LENGTH,
            Self::Temperature => &DIALOG_TEMPERATURE,
        }
    }

    pub const fn is_converter(self) -> bool {
        matches!(self, Self::Currency | Self::Length | Self::Temperature)
    }

    pub const fn nav_control_id(self) -> u32 {
        match self {
            Self::Standard => IDC_NAV_STANDARD,
            Self::Scientific => IDC_NAV_SCIENTIFIC,
            Self::Programmer => IDC_NAV_PROGRAMMER,
            Self::DateCalculation => IDC_NAV_DATE_CALC,
            Self::Currency => IDC_NAV_CURRENCY,
            Self::Length => IDC_NAV_LENGTH,
            Self::Temperature => IDC_NAV_TEMPERATURE,
        }
    }
}

/// Active tab in the History / Memory side flyout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SidePanelTab {
    History,
    Memory,
}

/// One recorded calculation entry in UWP Calculator's History tape.
#[derive(Clone, Debug, PartialEq)]
pub struct HistoryEntry {
    pub expression: String,
    pub result_text: String,
    pub value: f64,
}

/// Date Calculation submode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DateCalcSubmode {
    DifferenceBetweenDates,
    AddOrSubtractDays,
}

/// Calendar date (proleptic Gregorian) for Date Calculation mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct SimpleDate {
    pub year: i32,
    pub month: u8,
    pub day: u8,
}

/// Calendar difference breakdown between two dates.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DateDiff {
    pub years: u32,
    pub months: u32,
    pub weeks: u32,
    pub days: u32,
    pub total_days: u64,
}

impl SimpleDate {
    pub const fn new(year: i32, month: u8, day: u8) -> Self {
        let m = if month < 1 {
            1
        } else if month > 12 {
            12
        } else {
            month
        };
        let max_d = days_in_month(year, m);
        let d = if day < 1 {
            1
        } else if day > max_d {
            max_d
        } else {
            day
        };
        Self { year, month: m, day: d }
    }

    /// Converts a Gregorian date to days since 1970-01-01 (Howard Hinnant's civil algorithm).
    pub const fn to_days_since_epoch(self) -> i64 {
        let y = self.year as i64 - if self.month <= 2 { 1 } else { 0 };
        let era = if y >= 0 { y } else { y - 399 } / 400;
        let yoe = (y - era * 400) as u64;
        let m = self.month as u64;
        let d = self.day as u64;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146097 + (doe as i64) - 719468
    }

    /// Converts days since 1970-01-01 back to a Gregorian date.
    pub const fn from_days_since_epoch(z: i64) -> Self {
        let z = z + 719468;
        let era = if z >= 0 { z } else { z - 146096 } / 146097;
        let doe = (z - era * 146097) as u64;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let y = (yoe as i64) + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
        Self {
            year,
            month: m as u8,
            day: d as u8,
        }
    }

    pub const fn add_days(self, delta: i64) -> Self {
        Self::from_days_since_epoch(self.to_days_since_epoch() + delta)
    }

    pub fn add_ymd(self, years: i32, months: i32, days: i32) -> Self {
        let total_months = self.year * 12 + (self.month as i32 - 1) + years * 12 + months;
        let new_year = total_months.div_euclid(12);
        let new_month = (total_months.rem_euclid(12) + 1) as u8;
        let clamped_day = self.day.min(days_in_month(new_year, new_month));
        Self::new(new_year, new_month, clamped_day).add_days(days as i64)
    }

    pub fn difference(a: Self, b: Self) -> DateDiff {
        let (start, end) = if a <= b { (a, b) } else { (b, a) };
        let total_days = (end.to_days_since_epoch() - start.to_days_since_epoch()) as u64;
        if total_days == 0 {
            return DateDiff { years: 0, months: 0, weeks: 0, days: 0, total_days: 0 };
        }
        let mut years = (end.year - start.year).max(0) as u32;
        let mut cursor = start.add_ymd(years as i32, 0, 0);
        if cursor > end {
            years = years.saturating_sub(1);
            cursor = start.add_ymd(years as i32, 0, 0);
        }
        let mut months = 0u32;
        while months < 12 {
            let next = start.add_ymd(years as i32, (months + 1) as i32, 0);
            if next <= end {
                months += 1;
                cursor = next;
            } else {
                break;
            }
        }
        let rem_days = (end.to_days_since_epoch() - cursor.to_days_since_epoch()).max(0) as u32;
        DateDiff {
            years,
            months,
            weeks: rem_days / 7,
            days: rem_days % 7,
            total_days,
        }
    }

    pub fn format_iso(self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    /// Parses a strict `YYYY-MM-DD` calendar date string.
    pub fn parse_iso(s: &str) -> Option<Self> {
        let mut parts = s.trim().split('-');
        let year: i32 = parts.next()?.parse().ok()?;
        let month: u8 = parts.next()?.parse().ok()?;
        let day: u8 = parts.next()?.parse().ok()?;
        if parts.next().is_some() || !(1..=12).contains(&month) {
            return None;
        }
        let max_d = days_in_month(year, month);
        if day < 1 || day > max_d {
            return None;
        }
        Some(Self { year, month, day })
    }

    /// Returns day of week index (`0 = Sunday`, `1 = Monday`, ..., `6 = Saturday`).
    pub const fn weekday_index(self) -> u8 {
        // 1970-01-01 was a Thursday (4).
        let z = self.to_days_since_epoch();
        let rem = (z + 4).rem_euclid(7);
        rem as u8
    }

    pub const fn weekday_name(self) -> &'static str {
        match self.weekday_index() {
            0 => "Sunday",
            1 => "Monday",
            2 => "Tuesday",
            3 => "Wednesday",
            4 => "Thursday",
            5 => "Friday",
            _ => "Saturday",
        }
    }

    pub const fn month_name(self) -> &'static str {
        match self.month {
            1 => "January",
            2 => "February",
            3 => "March",
            4 => "April",
            5 => "May",
            6 => "June",
            7 => "July",
            8 => "August",
            9 => "September",
            10 => "October",
            11 => "November",
            _ => "December",
        }
    }

    pub fn format_long(self) -> String {
        format!(
            "{}, {} {}, {}",
            self.weekday_name(),
            self.month_name(),
            self.day,
            self.year
        )
    }
}

pub const fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

pub const fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Interactive state for Date Calculation mode.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DateCalcState {
    pub submode: DateCalcSubmode,
    pub from_date: SimpleDate,
    pub to_date: SimpleDate,
    pub add_mode: bool,
    pub offset_years: i32,
    pub offset_months: i32,
    pub offset_days: i32,
}

impl Default for DateCalcState {
    fn default() -> Self {
        Self {
            submode: DateCalcSubmode::DifferenceBetweenDates,
            from_date: SimpleDate::new(2026, 12, 14),
            to_date: SimpleDate::new(2026, 12, 25),
            add_mode: true,
            offset_years: 0,
            offset_months: 0,
            offset_days: 0,
        }
    }
}

impl DateCalcState {
    pub fn difference(&self) -> DateDiff {
        SimpleDate::difference(self.from_date, self.to_date)
    }

    pub fn add_or_sub_result(&self) -> SimpleDate {
        let sign = if self.add_mode { 1 } else { -1 };
        self.from_date.add_ymd(
            sign * self.offset_years,
            sign * self.offset_months,
            sign * self.offset_days,
        )
    }

    pub fn format_difference(&self) -> (String, String) {
        let diff = self.difference();
        if diff.total_days == 0 {
            return ("Same dates".to_string(), "0 days".to_string());
        }
        let mut parts = Vec::new();
        if diff.years > 0 {
            parts.push(pluralize(diff.years, "year", "years"));
        }
        if diff.months > 0 {
            parts.push(pluralize(diff.months, "month", "months"));
        }
        if diff.weeks > 0 {
            parts.push(pluralize(diff.weeks, "week", "weeks"));
        }
        if diff.days > 0 {
            parts.push(pluralize(diff.days, "day", "days"));
        }
        let summary = parts.join(", ");
        let total = if diff.total_days == 1 {
            "1 day".to_string()
        } else {
            format!("{} days", diff.total_days)
        };
        (summary, total)
    }
}

fn pluralize(n: u32, singular: &str, plural: &str) -> String {
    if n == 1 {
        format!("1 {singular}")
    } else {
        format!("{n} {plural}")
    }
}

/// Currency units supported by the Currency converter.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CurrencyUnit {
    Usd = 0,
    Eur = 1,
    Gbp = 2,
    Jpy = 3,
    Cad = 4,
    Aud = 5,
    Chf = 6,
    Cny = 7,
}

impl CurrencyUnit {
    pub const ALL: [CurrencyUnit; 8] = [
        Self::Usd,
        Self::Eur,
        Self::Gbp,
        Self::Jpy,
        Self::Cad,
        Self::Aud,
        Self::Chf,
        Self::Cny,
    ];

    pub const fn code(self) -> &'static str {
        match self {
            Self::Usd => "USD",
            Self::Eur => "EUR",
            Self::Gbp => "GBP",
            Self::Jpy => "JPY",
            Self::Cad => "CAD",
            Self::Aud => "AUD",
            Self::Chf => "CHF",
            Self::Cny => "CNY",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Usd => "United States - Dollar (USD)",
            Self::Eur => "Europe - Euro (EUR)",
            Self::Gbp => "United Kingdom - Pound (GBP)",
            Self::Jpy => "Japan - Yen (JPY)",
            Self::Cad => "Canada - Dollar (CAD)",
            Self::Aud => "Australia - Dollar (AUD)",
            Self::Chf => "Switzerland - Franc (CHF)",
            Self::Cny => "China - Yuan (CNY)",
        }
    }

    pub const fn next(self) -> Self {
        Self::ALL[(self as usize + 1) % Self::ALL.len()]
    }

    pub const fn prev(self) -> Self {
        Self::ALL[(self as usize + Self::ALL.len() - 1) % Self::ALL.len()]
    }
}

/// Length units supported by the Length converter.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LengthUnit {
    Nanometers = 0,
    Microns = 1,
    Millimeters = 2,
    Centimeters = 3,
    Meters = 4,
    Kilometers = 5,
    Inches = 6,
    Feet = 7,
    Yards = 8,
    Miles = 9,
    NauticalMiles = 10,
}

impl LengthUnit {
    pub const ALL: [LengthUnit; 11] = [
        Self::Nanometers,
        Self::Microns,
        Self::Millimeters,
        Self::Centimeters,
        Self::Meters,
        Self::Kilometers,
        Self::Inches,
        Self::Feet,
        Self::Yards,
        Self::Miles,
        Self::NauticalMiles,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Nanometers => "Nanometers",
            Self::Microns => "Microns",
            Self::Millimeters => "Millimeters",
            Self::Centimeters => "Centimeters",
            Self::Meters => "Meters",
            Self::Kilometers => "Kilometers",
            Self::Inches => "Inches",
            Self::Feet => "Feet",
            Self::Yards => "Yards",
            Self::Miles => "Miles",
            Self::NauticalMiles => "Nautical miles",
        }
    }

    pub const fn meters_per_unit(self) -> f64 {
        match self {
            Self::Nanometers => 1e-9,
            Self::Microns => 1e-6,
            Self::Millimeters => 1e-3,
            Self::Centimeters => 1e-2,
            Self::Meters => 1.0,
            Self::Kilometers => 1_000.0,
            Self::Inches => 0.0254,
            Self::Feet => 0.3048,
            Self::Yards => 0.9144,
            Self::Miles => 1_609.344,
            Self::NauticalMiles => 1_852.0,
        }
    }

    pub const fn next(self) -> Self {
        Self::ALL[(self as usize + 1) % Self::ALL.len()]
    }

    pub const fn prev(self) -> Self {
        Self::ALL[(self as usize + Self::ALL.len() - 1) % Self::ALL.len()]
    }
}

/// Temperature units supported by the Temperature converter.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TemperatureUnit {
    Celsius = 0,
    Fahrenheit = 1,
    Kelvin = 2,
}

impl TemperatureUnit {
    pub const ALL: [TemperatureUnit; 3] = [Self::Celsius, Self::Fahrenheit, Self::Kelvin];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Celsius => "Celsius",
            Self::Fahrenheit => "Fahrenheit",
            Self::Kelvin => "Kelvin",
        }
    }

    pub const fn next(self) -> Self {
        Self::ALL[(self as usize + 1) % Self::ALL.len()]
    }

    pub const fn prev(self) -> Self {
        Self::ALL[(self as usize + Self::ALL.len() - 1) % Self::ALL.len()]
    }
}

/// Unit converter keypad and unit-selection state.
#[derive(Clone, Debug)]
pub struct ConverterState {
    pub input_text: String,
    pub currency_from: CurrencyUnit,
    pub currency_to: CurrencyUnit,
    /// Units of currency per 1 USD, indexed by `CurrencyUnit as usize`.
    pub rates_per_usd: [f64; 8],
    pub length_from: LengthUnit,
    pub length_to: LengthUnit,
    pub temp_from: TemperatureUnit,
    pub temp_to: TemperatureUnit,
}

impl Default for ConverterState {
    fn default() -> Self {
        Self {
            input_text: "0".to_string(),
            currency_from: CurrencyUnit::Usd,
            currency_to: CurrencyUnit::Eur,
            rates_per_usd: [1.0, 0.92, 0.79, 152.0, 1.36, 1.53, 0.88, 7.24],
            length_from: LengthUnit::Meters,
            length_to: LengthUnit::Feet,
            temp_from: TemperatureUnit::Celsius,
            temp_to: TemperatureUnit::Fahrenheit,
        }
    }
}

impl ConverterState {
    pub fn input_value(&self) -> f64 {
        self.input_text.parse::<f64>().unwrap_or(0.0)
    }

    pub fn push_digit(&mut self, digit: u8) {
        if digit > 9 {
            return;
        }
        let ch = (b'0' + digit) as char;
        if self.input_text == "0" {
            self.input_text.clear();
            self.input_text.push(ch);
        } else if self.input_text == "-0" {
            self.input_text.pop();
            self.input_text.push(ch);
        } else if self.input_text.len() < 16 {
            self.input_text.push(ch);
        }
    }

    pub fn push_decimal(&mut self) {
        if !self.input_text.contains('.') {
            self.input_text.push('.');
        }
    }

    pub fn backspace(&mut self) {
        self.input_text.pop();
        if self.input_text.is_empty() || self.input_text == "-" {
            self.input_text = "0".to_string();
        }
    }

    pub fn clear(&mut self) {
        self.input_text = "0".to_string();
    }

    pub fn toggle_sign(&mut self) {
        if self.input_text == "0" {
            return;
        }
        if let Some(stripped) = self.input_text.strip_prefix('-') {
            self.input_text = stripped.to_string();
        } else {
            self.input_text.insert(0, '-');
        }
    }

    pub fn convert(&self, mode: UwpCalcMode) -> f64 {
        let v = self.input_value();
        match mode {
            UwpCalcMode::Currency => {
                let from_rate = self.rates_per_usd[self.currency_from as usize].max(1e-12);
                let to_rate = self.rates_per_usd[self.currency_to as usize];
                (v / from_rate) * to_rate
            }
            UwpCalcMode::Length => {
                let meters = v * self.length_from.meters_per_unit();
                meters / self.length_to.meters_per_unit()
            }
            UwpCalcMode::Temperature => {
                let celsius = match self.temp_from {
                    TemperatureUnit::Celsius => v,
                    TemperatureUnit::Fahrenheit => (v - 32.0) * 5.0 / 9.0,
                    TemperatureUnit::Kelvin => v - 273.15,
                };
                match self.temp_to {
                    TemperatureUnit::Celsius => celsius,
                    TemperatureUnit::Fahrenheit => celsius * 9.0 / 5.0 + 32.0,
                    TemperatureUnit::Kelvin => celsius + 273.15,
                }
            }
            _ => v,
        }
    }

    /// Converts `input_value()` from `to` unit back to `from` unit (used when the bottom field is active).
    pub fn convert_reverse(&self, mode: UwpCalcMode) -> f64 {
        let v = self.input_value();
        match mode {
            UwpCalcMode::Currency => {
                let from_rate = self.rates_per_usd[self.currency_from as usize];
                let to_rate = self.rates_per_usd[self.currency_to as usize].max(1e-12);
                (v / to_rate) * from_rate
            }
            UwpCalcMode::Length => {
                let meters = v * self.length_to.meters_per_unit();
                meters / self.length_from.meters_per_unit()
            }
            UwpCalcMode::Temperature => {
                let celsius = match self.temp_to {
                    TemperatureUnit::Celsius => v,
                    TemperatureUnit::Fahrenheit => (v - 32.0) * 5.0 / 9.0,
                    TemperatureUnit::Kelvin => v - 273.15,
                };
                match self.temp_from {
                    TemperatureUnit::Celsius => celsius,
                    TemperatureUnit::Fahrenheit => celsius * 9.0 / 5.0 + 32.0,
                    TemperatureUnit::Kelvin => celsius + 273.15,
                }
            }
            _ => v,
        }
    }

    pub fn info_text(&self, mode: UwpCalcMode) -> String {
        match mode {
            UwpCalcMode::Currency => {
                let from_rate = self.rates_per_usd[self.currency_from as usize].max(1e-12);
                let to_rate = self.rates_per_usd[self.currency_to as usize];
                let cross = to_rate / from_rate;
                format!(
                    "1 {} = {:.4} {}",
                    self.currency_from.code(),
                    cross,
                    self.currency_to.code()
                )
            }
            UwpCalcMode::Length => {
                let factor = self.length_from.meters_per_unit() / self.length_to.meters_per_unit();
                format!(
                    "1 {} = {} {}",
                    self.length_from.label(),
                    format_converter_number(factor),
                    self.length_to.label()
                )
            }
            UwpCalcMode::Temperature => {
                // Show the supplementary third temperature scale like real Windows UWP Calculator.
                let v = self.input_value();
                let celsius = match self.temp_from {
                    TemperatureUnit::Celsius => v,
                    TemperatureUnit::Fahrenheit => (v - 32.0) * 5.0 / 9.0,
                    TemperatureUnit::Kelvin => v - 273.15,
                };
                let third = TemperatureUnit::ALL
                    .iter()
                    .copied()
                    .find(|&u| u != self.temp_from && u != self.temp_to);
                if let Some(u) = third {
                    let val = match u {
                        TemperatureUnit::Celsius => celsius,
                        TemperatureUnit::Fahrenheit => celsius * 9.0 / 5.0 + 32.0,
                        TemperatureUnit::Kelvin => celsius + 273.15,
                    };
                    format!("About {} {}", format_converter_number(val), u.label())
                } else {
                    format!("{} -> {}", self.temp_from.label(), self.temp_to.label())
                }
            }
            _ => String::new(),
        }
    }
}

fn format_converter_number(v: f64) -> String {
    if !v.is_finite() {
        return "0".to_string();
    }
    let clean = if v.abs() < 1e-12 { 0.0 } else { v };
    if clean.fract().abs() < 1e-9 && clean.abs() < 1e15 {
        format!("{}", clean.round() as i64)
    } else {
        let s = format!("{clean:.6}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

// ---------------------------------------------------------------------------
// Main interactive Windows 10/11 UWP Calculator state machine
// ---------------------------------------------------------------------------

/// Reassembled interactive Windows 10/11 UWP `Calculator.exe` runtime.
#[derive(Clone, Debug)]
pub struct Win10UwpCalcRecomp {
    pub mode: UwpCalcMode,
    pub theme_era: ThemeEra,
    pub tree: RecompDialogTree,
    pub nav_tree: RecompDialogTree,
    pub side_tree: RecompDialogTree,
    pub about_tree: RecompDialogTree,
    pub nav_pane_open: bool,
    pub side_panel_open: bool,
    pub side_panel_tab: SidePanelTab,
    pub about_open: bool,
    pub keep_on_top: bool,
    pub engine: CalcEngine,
    pub history_entries: Vec<HistoryEntry>,
    pub memory_slots: Vec<f64>,
    pub date_state: DateCalcState,
    pub converter: ConverterState,
    pub clipboard: String,
    pub second_fn: bool,
    pub focused_control: Option<u32>,
    pub hovered_control: Option<u32>,
    pub pressed_control: Option<u32>,
    pub hovered_side_row: Option<usize>,
    pub prog_bit_keypad: bool,
    pub nav_selected_index: usize,
    pub conv_edit_bottom: bool,
    pub pending_yroot: bool,
}

impl Default for Win10UwpCalcRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win10UwpCalcRecomp {
    /// Creates a Windows 10/11 UWP Calculator in Standard mode with Windows 10 Fluent chrome.
    pub fn new() -> Self {
        Self::with_mode_and_theme(UwpCalcMode::Standard, ThemeEra::Win10Fluent)
    }

    /// Creates a UWP Calculator initialized to a specific mode.
    pub fn with_mode(mode: UwpCalcMode) -> Self {
        Self::with_mode_and_theme(mode, ThemeEra::Win10Fluent)
    }

    /// Creates a UWP Calculator initialized to a specific mode and visual theme era.
    pub fn with_mode_and_theme(mode: UwpCalcMode, theme_era: ThemeEra) -> Self {
        let units = DialogBaseUnits::SEGOE_UI_9;
        let tree = RecompDialogTree::from_spec(mode.dialog_spec(), 0x1000, units);
        let nav_tree = RecompDialogTree::from_spec(&DIALOG_NAV_PANE, 0x2000, units);
        let side_tree = RecompDialogTree::from_spec(&DIALOG_HISTORY_MEMORY, 0x3000, units);
        let about_tree = RecompDialogTree::from_spec(&DIALOG_ABOUT, 0x4000, units);

        let mut app = Self {
            mode,
            theme_era,
            tree,
            nav_tree,
            side_tree,
            about_tree,
            nav_pane_open: false,
            side_panel_open: false,
            side_panel_tab: SidePanelTab::History,
            about_open: false,
            keep_on_top: false,
            engine: CalcEngine::new(),
            history_entries: Vec::new(),
            memory_slots: Vec::new(),
            date_state: DateCalcState::default(),
            converter: ConverterState::default(),
            clipboard: String::new(),
            second_fn: false,
            focused_control: None,
            hovered_control: None,
            pressed_control: None,
            hovered_side_row: None,
            prog_bit_keypad: false,
            nav_selected_index: UwpCalcMode::ALL
                .iter()
                .position(|&m| m == mode)
                .unwrap_or(0),
            conv_edit_bottom: false,
            pending_yroot: false,
        };
        app.sync_controls();
        app
    }

    /// Switches the active UWP mode and rebuilds the primary dialog tree.
    pub fn set_mode(&mut self, mode: UwpCalcMode) {
        self.mode = mode;
        self.nav_pane_open = false;
        self.nav_selected_index = UwpCalcMode::ALL
            .iter()
            .position(|&m| m == mode)
            .unwrap_or(0);
        if mode != UwpCalcMode::Programmer {
            self.engine.set_radix(Radix::Dec);
            self.prog_bit_keypad = false;
        }
        self.conv_edit_bottom = false;
        self.pending_yroot = false;
        self.tree = RecompDialogTree::from_spec(
            mode.dialog_spec(),
            0x1000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.sync_controls();
    }

    pub fn mode(&self) -> UwpCalcMode {
        self.mode
    }

    pub fn set_theme_era(&mut self, era: ThemeEra) {
        self.theme_era = era;
        self.sync_controls();
    }

    pub fn theme_era(&self) -> ThemeEra {
        self.theme_era
    }

    pub fn toggle_nav_pane(&mut self) {
        self.nav_pane_open = !self.nav_pane_open;
        if self.nav_pane_open {
            self.side_panel_open = false;
            self.nav_selected_index = UwpCalcMode::ALL
                .iter()
                .position(|&m| m == self.mode)
                .unwrap_or(0);
        }
        self.sync_controls();
    }

    pub fn toggle_side_panel(&mut self) {
        self.side_panel_open = !self.side_panel_open;
        if self.side_panel_open {
            self.nav_pane_open = false;
        }
        self.sync_controls();
    }

    pub fn open_history(&mut self) {
        self.side_panel_tab = SidePanelTab::History;
        self.side_panel_open = true;
        self.nav_pane_open = false;
        self.sync_controls();
    }

    pub fn open_memory(&mut self) {
        self.side_panel_tab = SidePanelTab::Memory;
        self.side_panel_open = true;
        self.nav_pane_open = false;
        self.sync_controls();
    }

    pub fn toggle_keep_on_top(&mut self) {
        self.keep_on_top = !self.keep_on_top;
        self.sync_controls();
    }

    pub fn display_text(&self) -> String {
        match self.mode {
            UwpCalcMode::DateCalculation => match self.date_state.submode {
                DateCalcSubmode::DifferenceBetweenDates => self.date_state.format_difference().0,
                DateCalcSubmode::AddOrSubtractDays => {
                    self.date_state.add_or_sub_result().format_iso()
                }
            },
            m if m.is_converter() => {
                let val = if self.conv_edit_bottom {
                    self.converter.convert_reverse(m)
                } else {
                    self.converter.convert(m)
                };
                format_converter_number(val)
            }
            _ => self.engine.display_text(),
        }
    }

    pub fn history(&self) -> &[HistoryEntry] {
        &self.history_entries
    }

    pub fn memory_slots(&self) -> &[f64] {
        &self.memory_slots
    }

    /// Recalls a recorded history item by index (0 = most recent).
    pub fn recall_history(&mut self, index: usize) -> bool {
        if let Some(entry) = self.history_entries.get(index).cloned() {
            self.engine.set_value(entry.value);
            self.engine.history_expr = entry.expression;
            self.engine.entering_number = false;
            self.side_panel_open = false;
            self.sync_controls();
            return true;
        }
        false
    }

    /// Recalls a specific memory slot by index (0 = most recent `MS` entry).
    pub fn recall_memory(&mut self, index: usize) -> bool {
        if let Some(&val) = self.memory_slots.get(index) {
            self.engine.set_value(val);
            self.engine.entering_number = false;
            self.sync_controls();
            return true;
        }
        false
    }

    /// Removes a specific memory slot by index.
    pub fn clear_memory_slot(&mut self, index: usize) -> bool {
        if index < self.memory_slots.len() {
            self.memory_slots.remove(index);
            self.engine.has_memory = !self.memory_slots.is_empty();
            self.engine.memory = self.memory_slots.first().copied().unwrap_or(0.0);
            self.sync_controls();
            return true;
        }
        false
    }

    /// Returns `(HEX, DEC, OCT, BIN)` strings for the current Programmer value masked to `word_width`.
    pub fn programmer_radix_strings(&self) -> (String, String, String, String) {
        let raw = (self.engine.current_value().trunc() as i64 as u64) & self.engine.word_width.mask();
        let signed = sign_extend_word(raw, self.engine.word_width);
        let hex = format!("{raw:X}");
        let dec = format!("{signed}");
        let oct = format!("{raw:o}");
        let bin = format!("{raw:b}");
        (hex, dec, oct, bin)
    }

    /// Returns grouped `(HEX, DEC, OCT, BIN)` strings for display in Programmer mode radix rows.
    pub fn programmer_radix_strings_grouped(&self) -> (String, String, String, String) {
        let (hex, dec, oct, bin) = self.programmer_radix_strings();
        (
            group_radix_digits(&hex, 4, ' '),
            if self.engine.digit_grouping {
                group_decimal_str(&dec)
            } else {
                dec
            },
            group_radix_digits(&oct, 3, ' '),
            group_radix_digits(&bin, 4, ' '),
        )
    }

    /// Toggles between the standard Programmer keypad and the 64-bit interactive Bit-Toggling Keypad.
    pub fn toggle_programmer_bit_keypad(&mut self) {
        if self.mode == UwpCalcMode::Programmer {
            self.prog_bit_keypad = !self.prog_bit_keypad;
            self.sync_controls();
        }
    }

    /// Returns the bit width (64, 32, 16, or 8) for the active Programmer `WordWidth`.
    pub const fn programmer_bit_width(&self) -> u32 {
        match self.engine.word_width {
            WordWidth::Qword => 64,
            WordWidth::Dword => 32,
            WordWidth::Word => 16,
            WordWidth::Byte => 8,
        }
    }

    /// Returns whether bit `bit_index` (`0..64`) is currently set in the Programmer value.
    pub fn programmer_bit_value(&self, bit_index: u32) -> bool {
        if bit_index >= self.programmer_bit_width() {
            return false;
        }
        let cur = (self.engine.current_value().trunc() as i64 as u64) & self.engine.word_width.mask();
        ((cur >> bit_index) & 1) != 0
    }

    /// Returns the client pixel rectangle for a bit cell (`0..64`) in the Programmer Bit-Toggling Keypad.
    pub fn programmer_bit_rect(&self, bit_index: u32) -> Option<PxRect> {
        if self.mode != UwpCalcMode::Programmer || bit_index >= 64 {
            return None;
        }
        let area = self.programmer_bit_grid_rect();
        if area.w <= 0 || area.h <= 0 {
            return None;
        }
        // 4 rows x 4 nibbles = 16 nibbles (64 bits), MSB (63) at top-left, LSB (0) at bottom-right.
        let nibble_from_lsb = bit_index / 4; // 0..15
        let nibble_from_msb = 15 - nibble_from_lsb; // 0..15
        let row = (nibble_from_msb / 4) as i32; // 0..3
        let nibble_col = (nibble_from_msb % 4) as i32; // 0..3
        let bit_in_nibble = (3 - (bit_index % 4)) as i32; // 0 (MSB of nibble) .. 3 (LSB)

        let row_h = (area.h / 4).max(24);
        let nibble_gap = 6;
        let nibble_w = ((area.w - nibble_gap * 3) / 4).max(16);
        let bit_w = (nibble_w / 4).max(4);
        let bit_h = (row_h - 14).max(12);

        let nx = area.x + nibble_col * (nibble_w + nibble_gap);
        let ny = area.y + row * row_h;
        Some(PxRect {
            x: nx + bit_in_nibble * bit_w,
            y: ny,
            w: (bit_w - 1).max(3),
            h: bit_h,
        })
    }

    fn programmer_bit_grid_rect(&self) -> PxRect {
        let top = self
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_AND)
            .map(|c| c.rect.y)
            .unwrap_or(176);
        let left = 6;
        let w = (self.tree.client_size.w - 12).max(120);
        let h = (self.tree.client_size.h - top - 8).max(96);
        PxRect { x: left, y: top, w, h }
    }

    /// Circularly rotates the Programmer value left by 1 bit within the active `WordWidth`.
    pub fn programmer_rotate_left(&mut self) {
        let bits = self.programmer_bit_width();
        let mask = self.engine.word_width.mask();
        let cur = (self.engine.current_value().trunc() as i64 as u64) & mask;
        let rotated = ((cur << 1) | (cur >> (bits - 1))) & mask;
        let signed = sign_extend_word(rotated, self.engine.word_width);
        self.engine.set_value(signed as f64);
        self.engine.entering_number = false;
        self.sync_controls();
    }

    /// Circularly rotates the Programmer value right by 1 bit within the active `WordWidth`.
    pub fn programmer_rotate_right(&mut self) {
        let bits = self.programmer_bit_width();
        let mask = self.engine.word_width.mask();
        let cur = (self.engine.current_value().trunc() as i64 as u64) & mask;
        let rotated = ((cur >> 1) | (cur << (bits - 1))) & mask;
        let signed = sign_extend_word(rotated, self.engine.word_width);
        self.engine.set_value(signed as f64);
        self.engine.entering_number = false;
        self.sync_controls();
    }

    /// Toggles a single bit (0..63, masked by active `WordWidth`) in Programmer mode.
    pub fn toggle_bit(&mut self, bit_index: u32) -> bool {
        let max_bits = self.programmer_bit_width();
        if bit_index >= max_bits {
            return false;
        }
        let cur = (self.engine.current_value().trunc() as i64 as u64) & self.engine.word_width.mask();
        let next = (cur ^ (1u64 << bit_index)) & self.engine.word_width.mask();
        let signed = sign_extend_word(next, self.engine.word_width);
        self.engine.set_value(signed as f64);
        self.sync_controls();
        true
    }

    /// Sets a custom currency exchange rate (units per 1 USD).
    pub fn set_currency_rate(&mut self, unit: CurrencyUnit, rate_per_usd: f64) -> bool {
        if !rate_per_usd.is_finite() || rate_per_usd <= 0.0 {
            return false;
        }
        self.converter.rates_per_usd[unit as usize] = rate_per_usd;
        self.sync_controls();
        true
    }

    pub fn set_currency_units(&mut self, from: CurrencyUnit, to: CurrencyUnit) {
        self.converter.currency_from = from;
        self.converter.currency_to = to;
        self.sync_controls();
    }

    pub fn set_length_units(&mut self, from: LengthUnit, to: LengthUnit) {
        self.converter.length_from = from;
        self.converter.length_to = to;
        self.sync_controls();
    }

    pub fn set_temperature_units(&mut self, from: TemperatureUnit, to: TemperatureUnit) {
        self.converter.temp_from = from;
        self.converter.temp_to = to;
        self.sync_controls();
    }

    pub fn converter_output_value(&self) -> f64 {
        if self.conv_edit_bottom {
            self.converter.convert_reverse(self.mode)
        } else {
            self.converter.convert(self.mode)
        }
    }

    pub fn set_date_from(&mut self, date: SimpleDate) {
        self.date_state.from_date = date;
        self.sync_controls();
    }

    pub fn set_date_to(&mut self, date: SimpleDate) {
        self.date_state.to_date = date;
        self.sync_controls();
    }

    /// Parses and applies an ISO `YYYY-MM-DD` date string to the `From` date.
    pub fn set_date_from_str(&mut self, iso: &str) -> bool {
        let Some(d) = SimpleDate::parse_iso(iso) else {
            return false;
        };
        self.set_date_from(d);
        true
    }

    /// Parses and applies an ISO `YYYY-MM-DD` date string to the `To` date.
    pub fn set_date_to_str(&mut self, iso: &str) -> bool {
        let Some(d) = SimpleDate::parse_iso(iso) else {
            return false;
        };
        self.set_date_to(d);
        true
    }

    /// Sets Date Calculation add/subtract offsets directly (clamped to non-negative).
    pub fn set_date_offsets(&mut self, years: i32, months: i32, days: i32) {
        self.date_state.offset_years = years.max(0);
        self.date_state.offset_months = months.max(0);
        self.date_state.offset_days = days.max(0);
        self.sync_controls();
    }

    /// Resets Date Calculation add/subtract offsets to `0y 0m 0d`.
    pub fn reset_date_offsets(&mut self) {
        self.set_date_offsets(0, 0, 0);
    }

    /// Dispatches a keyboard accelerator from `UWP_CALC_ACCELERATORS`.
    pub fn accelerator(&mut self, virt: u16, key: u16) -> bool {
        if let Some(accel) = UWP_CALC_ACCELERATORS
            .iter()
            .find(|a| a.virt == virt && a.key == key)
        {
            return self.command(accel.cmd as u32);
        }
        false
    }

    /// Handles a virtual key-down event (`VK_*` code + modifiers), including overlay dismissal,
    /// Hamburger drawer keyboard navigation, and standard Windows Calculator shortcuts.
    pub fn handle_key_down(&mut self, vk: u16, ctrl: bool, alt: bool) -> bool {
        // Escape dismisses open overlays first, then clears the calculator.
        if vk == 0x1B && !ctrl && !alt {
            if self.about_open {
                self.about_open = false;
                self.sync_controls();
                return true;
            }
            if self.nav_pane_open {
                self.nav_pane_open = false;
                self.sync_controls();
                return true;
            }
            if self.side_panel_open {
                self.side_panel_open = false;
                self.sync_controls();
                return true;
            }
            return self.command(IDC_CLEAR);
        }

        // Keyboard navigation inside the open Hamburger NavigationView drawer.
        if self.nav_pane_open && !ctrl && !alt {
            match vk {
                0x26 => {
                    // VK_UP
                    let n = UwpCalcMode::ALL.len();
                    self.nav_selected_index = (self.nav_selected_index + n - 1) % n;
                    self.focused_control = Some(UwpCalcMode::ALL[self.nav_selected_index].nav_control_id());
                    self.sync_controls();
                    return true;
                }
                0x28 => {
                    // VK_DOWN
                    let n = UwpCalcMode::ALL.len();
                    self.nav_selected_index = (self.nav_selected_index + 1) % n;
                    self.focused_control = Some(UwpCalcMode::ALL[self.nav_selected_index].nav_control_id());
                    self.sync_controls();
                    return true;
                }
                0x0D => {
                    // VK_RETURN
                    let mode = UwpCalcMode::ALL[self.nav_selected_index % UwpCalcMode::ALL.len()];
                    self.set_mode(mode);
                    return true;
                }
                _ => {}
            }
        }

        let mut virt = FVIRTKEY;
        if ctrl {
            virt |= FCONTROL;
        }
        if alt {
            virt |= FALT;
        }
        if self.accelerator(virt, vk) {
            return true;
        }
        if !ctrl && !alt && vk == 0x0D {
            return self.command(IDC_EQU);
        }
        // Numpad digits and standard operator keys when no modal overlay is open.
        if !ctrl && !alt && !self.about_open && !self.nav_pane_open {
            let cmd = match vk {
                0x60..=0x69 => Some(IDC_0 + (vk - 0x60) as u32), // VK_NUMPAD0..=VK_NUMPAD9
                0x6A => Some(IDC_MUL),                            // VK_MULTIPLY
                0x6B => Some(IDC_ADD),                            // VK_ADD
                0x6D | 0xBD => Some(IDC_SUB),                     // VK_SUBTRACT / VK_OEM_MINUS
                0x6E | 0xBE => Some(IDC_DECIMAL),                 // VK_DECIMAL / VK_OEM_PERIOD
                0x6F | 0xBF => Some(IDC_DIV),                     // VK_DIVIDE / VK_OEM_2
                0xBB => Some(IDC_EQU),                            // VK_OEM_PLUS
                _ => None,
            };
            if let Some(id) = cmd {
                return self.command(id);
            }
        }
        false
    }

    /// Handles a printable character input (`'0'..='9'`, `'a'..='f'`, operators, Enter, Backspace).
    pub fn handle_char(&mut self, ch: char) -> bool {
        if self.about_open || self.nav_pane_open {
            return false;
        }
        let id = match ch {
            '0'..='9' => IDC_0 + (ch as u32 - '0' as u32),
            'a'..='f' => IDC_A + (ch as u32 - 'a' as u32),
            'A'..='F' => IDC_A + (ch as u32 - 'A' as u32),
            '.' => IDC_DECIMAL,
            '+' => IDC_ADD,
            '-' => IDC_SUB,
            '*' => IDC_MUL,
            '/' => IDC_DIV,
            '%' => IDC_PERCENT,
            '=' | '\r' | '\n' => IDC_EQU,
            '(' => IDC_OPENP,
            ')' => IDC_CLOSEP,
            '^' => IDC_PWR,
            '&' => IDC_AND,
            '|' => IDC_OR,
            '~' => IDC_NOT,
            '\x08' => IDC_BACKSPACE,
            _ => return false,
        };
        self.command(id)
    }

    /// Hit-tests `(x, y)` in client pixel coordinates, respecting overlay Z-order and
    /// Programmer Bit-Toggling Keypad geometry.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<u32> {
        if self.about_open {
            let (ox, oy) = self.about_origin_px();
            return self.about_tree.hit_test_control(x - ox, y - oy);
        }
        if self.nav_pane_open {
            if x >= 0 && x < self.nav_tree.client_size.w && y >= 0 && y < self.nav_tree.client_size.h {
                return self.nav_tree.hit_test_control(x, y);
            }
            return None;
        }
        if self.side_panel_open {
            let (ox, oy) = self.side_origin_px();
            if x >= ox
                && x < ox + self.side_tree.client_size.w
                && y >= oy
                && y < oy + self.side_tree.client_size.h
            {
                return self.side_tree.hit_test_control(x - ox, y - oy);
            }
            return None;
        }
        if self.mode == UwpCalcMode::Programmer && self.prog_bit_keypad {
            let area = self.programmer_bit_grid_rect();
            if y >= area.y {
                let max_bits = self.programmer_bit_width();
                for bit in 0..max_bits {
                    if let Some(r) = self.programmer_bit_rect(bit) {
                        if x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h {
                            return Some(IDC_PROG_BIT_BASE + bit);
                        }
                    }
                }
                return None;
            }
        }
        self.tree.hit_test_control(x, y)
    }

    /// Updates hovered control and side-panel row state on pointer motion.
    pub fn mouse_move(&mut self, x: i32, y: i32) -> Option<u32> {
        let hit = self.hit_test(x, y);
        self.hovered_control = hit;
        self.hovered_side_row = None;
        if self.side_panel_open && hit == Some(IDC_SIDE_LIST) {
            let (_ox, oy) = self.side_origin_px();
            if let Some(list_rect) = self
                .side_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_SIDE_LIST)
                .map(|c| c.rect)
            {
                let rel_y = y - oy - list_rect.y - 4;
                if rel_y >= 0 {
                    let row = (rel_y / 16) as usize;
                    let count = match self.side_panel_tab {
                        SidePanelTab::History => self.history_entries.len(),
                        SidePanelTab::Memory => self.memory_slots.len(),
                    };
                    if row < count {
                        self.hovered_side_row = Some(row);
                    }
                }
            }
        }
        hit
    }

    /// Handles left mouse button press at client pixel `(x, y)` for pressed visual feedback.
    pub fn mouse_down(&mut self, x: i32, y: i32) -> Option<u32> {
        let hit = self.mouse_move(x, y);
        self.pressed_control = hit;
        hit
    }

    /// Handles left mouse button release at client pixel `(x, y)`.
    /// Fires the control command only when released over the pressed control,
    /// or light-dismisses an open overlay when clicking outside it.
    pub fn mouse_up(&mut self, x: i32, y: i32) -> Option<u32> {
        let prev = self.pressed_control.take();
        let hit = self.mouse_move(x, y);
        if prev.is_none() && hit.is_none() {
            return self.click_at(x, y);
        }
        if prev == hit && hit.is_some() {
            return self.click_at(x, y);
        }
        None
    }

    /// Clicks at client pixel `(x, y)` and dispatches the hit control command.
    pub fn click_at(&mut self, x: i32, y: i32) -> Option<u32> {
        // Light-dismiss open Nav drawer or History/Memory flyout when clicking outside.
        if !self.about_open {
            if self.nav_pane_open && x >= self.nav_tree.client_size.w {
                self.nav_pane_open = false;
                self.sync_controls();
                return None;
            }
            if self.side_panel_open {
                let (ox, _oy) = self.side_origin_px();
                if x < ox {
                    self.side_panel_open = false;
                    self.sync_controls();
                    return None;
                }
            }
        }

        let hit = self.hit_test(x, y)?;
        self.focused_control = Some(hit);

        // Clicking an item row inside History / Memory list box recalls that entry directly.
        if self.side_panel_open && hit == IDC_SIDE_LIST {
            let (_ox, oy) = self.side_origin_px();
            if let Some(list_rect) = self
                .side_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_SIDE_LIST)
                .map(|c| c.rect)
            {
                let rel_y = y - oy - list_rect.y - 4;
                if rel_y >= 0 {
                    let row = (rel_y / 16) as usize;
                    match self.side_panel_tab {
                        SidePanelTab::History => {
                            let _ = self.recall_history(row);
                        }
                        SidePanelTab::Memory => {
                            if self.recall_memory(row) {
                                self.side_panel_open = false;
                                self.sync_controls();
                            }
                        }
                    }
                }
            }
            return Some(hit);
        }

        self.command(hit);
        Some(hit)
    }

    /// Handles a Win32 control / menu command ID.
    pub fn command(&mut self, id: u32) -> bool {
        // Navigation, overlays, theme, and clipboard commands work in every mode.
        match id {
            IDC_NAV_TOGGLE | IDC_NAV_CLOSE => {
                self.toggle_nav_pane();
                return true;
            }
            IDC_NAV_STANDARD => {
                self.set_mode(UwpCalcMode::Standard);
                return true;
            }
            IDC_NAV_SCIENTIFIC => {
                self.set_mode(UwpCalcMode::Scientific);
                return true;
            }
            IDC_NAV_PROGRAMMER => {
                self.set_mode(UwpCalcMode::Programmer);
                return true;
            }
            IDC_NAV_DATE_CALC => {
                self.set_mode(UwpCalcMode::DateCalculation);
                return true;
            }
            IDC_NAV_CURRENCY => {
                self.set_mode(UwpCalcMode::Currency);
                return true;
            }
            IDC_NAV_LENGTH => {
                self.set_mode(UwpCalcMode::Length);
                return true;
            }
            IDC_NAV_TEMPERATURE => {
                self.set_mode(UwpCalcMode::Temperature);
                return true;
            }
            IDC_NAV_ABOUT | IDM_HELP_ABOUT => {
                self.nav_pane_open = false;
                self.about_open = true;
                self.sync_controls();
                return true;
            }
            IDC_ABOUT_CLOSE => {
                self.about_open = false;
                self.sync_controls();
                return true;
            }
            IDC_ABOUT_THEME_WIN10 | IDM_VIEW_THEME_WIN10 => {
                self.set_theme_era(ThemeEra::Win10Fluent);
                return true;
            }
            IDC_ABOUT_THEME_WIN11 | IDM_VIEW_THEME_WIN11 => {
                self.set_theme_era(ThemeEra::Win11WinUi3);
                return true;
            }
            IDC_ABOUT_DIGIT_GROUP => {
                self.engine.digit_grouping = !self.engine.digit_grouping;
                self.sync_controls();
                return true;
            }
            IDC_KEEP_ON_TOP | IDM_TOGGLE_KEEP_ON_TOP => {
                self.toggle_keep_on_top();
                return true;
            }
            IDC_HISTORY_TOGGLE => {
                if self.side_panel_open && self.side_panel_tab == SidePanelTab::History {
                    self.side_panel_open = false;
                } else {
                    self.side_panel_tab = SidePanelTab::History;
                    self.side_panel_open = true;
                    self.nav_pane_open = false;
                }
                self.sync_controls();
                return true;
            }
            IDC_MEM_FLYOUT => {
                if self.side_panel_open && self.side_panel_tab == SidePanelTab::Memory {
                    self.side_panel_open = false;
                } else {
                    self.side_panel_tab = SidePanelTab::Memory;
                    self.side_panel_open = true;
                    self.nav_pane_open = false;
                }
                self.sync_controls();
                return true;
            }
            IDC_SIDE_TAB_HISTORY => {
                self.side_panel_tab = SidePanelTab::History;
                self.sync_controls();
                return true;
            }
            IDC_SIDE_TAB_MEMORY => {
                self.side_panel_tab = SidePanelTab::Memory;
                self.sync_controls();
                return true;
            }
            IDC_SIDE_CLOSE => {
                self.side_panel_open = false;
                self.sync_controls();
                return true;
            }
            IDC_SIDE_CLEAR => {
                match self.side_panel_tab {
                    SidePanelTab::History => {
                        self.history_entries.clear();
                        self.engine.history_tape.clear();
                    }
                    SidePanelTab::Memory => {
                        self.memory_slots.clear();
                        self.engine.memory_clear();
                    }
                }
                self.sync_controls();
                return true;
            }
            IDM_CLEAR_HISTORY => {
                self.history_entries.clear();
                self.engine.history_tape.clear();
                self.sync_controls();
                return true;
            }
            IDM_CLEAR_ALL_MEMORY => {
                self.memory_slots.clear();
                self.engine.memory_clear();
                self.sync_controls();
                return true;
            }
            IDM_EDIT_COPY => {
                self.clipboard = self.display_text();
                return true;
            }
            IDM_EDIT_PASTE => {
                let cleaned = self.clipboard.replace(',', "").trim().to_string();
                if let Ok(val) = cleaned.parse::<f64>() {
                    if self.mode.is_converter() {
                        self.converter.input_text = format_converter_number(val);
                    } else {
                        self.engine.set_value(val);
                        self.engine.entering_number = true;
                    }
                    self.sync_controls();
                }
                return true;
            }
            _ => {}
        }

        // Mode-specific routing.
        if self.mode == UwpCalcMode::DateCalculation {
            return self.handle_date_command(id);
        }
        if self.mode.is_converter() {
            return self.handle_converter_command(id);
        }

        let handled = self.handle_calc_command(id);
        if handled {
            self.sync_controls();
        }
        handled
    }

    fn handle_date_command(&mut self, id: u32) -> bool {
        let handled = match id {
            IDC_DATE_SUBMODE => {
                self.date_state.submode = match self.date_state.submode {
                    DateCalcSubmode::DifferenceBetweenDates => DateCalcSubmode::AddOrSubtractDays,
                    DateCalcSubmode::AddOrSubtractDays => DateCalcSubmode::DifferenceBetweenDates,
                };
                true
            }
            IDC_DATE_FROM_PREV => {
                self.date_state.from_date = self.date_state.from_date.add_days(-1);
                true
            }
            IDC_DATE_FROM_NEXT => {
                self.date_state.from_date = self.date_state.from_date.add_days(1);
                true
            }
            IDC_DATE_TO_PREV => {
                self.date_state.to_date = self.date_state.to_date.add_days(-1);
                true
            }
            IDC_DATE_TO_NEXT => {
                self.date_state.to_date = self.date_state.to_date.add_days(1);
                true
            }
            IDC_DATE_OP_ADD => {
                self.date_state.add_mode = true;
                true
            }
            IDC_DATE_OP_SUB => {
                self.date_state.add_mode = false;
                true
            }
            IDC_DATE_DAYS_MINUS => {
                self.date_state.offset_days = (self.date_state.offset_days - 1).max(0);
                true
            }
            IDC_DATE_DAYS_PLUS => {
                self.date_state.offset_days += 1;
                true
            }
            IDC_DATE_MONTHS_PLUS => {
                self.date_state.offset_months += 1;
                true
            }
            IDC_DATE_YEARS_PLUS => {
                self.date_state.offset_years += 1;
                true
            }
            IDC_DATE_OFFSET_LABEL => {
                self.date_state.offset_years = 0;
                self.date_state.offset_months = 0;
                self.date_state.offset_days = 0;
                true
            }
            _ => false,
        };
        if handled {
            self.sync_controls();
        }
        handled
    }

    fn handle_converter_command(&mut self, id: u32) -> bool {
        let handled = match id {
            IDC_0..=IDC_9 => {
                self.converter.push_digit((id - IDC_0) as u8);
                true
            }
            IDC_DECIMAL => {
                self.converter.push_decimal();
                true
            }
            IDC_BACKSPACE => {
                self.converter.backspace();
                true
            }
            IDC_CE | IDC_CLEAR => {
                self.converter.clear();
                true
            }
            IDC_SIGN => {
                if self.mode == UwpCalcMode::Temperature {
                    self.converter.toggle_sign();
                }
                true
            }
            IDC_CONV_INPUT => {
                if self.conv_edit_bottom {
                    let top_val = self.converter.convert_reverse(self.mode);
                    self.converter.input_text = format_converter_number(top_val);
                    self.conv_edit_bottom = false;
                }
                true
            }
            IDC_CONV_OUTPUT => {
                if !self.conv_edit_bottom {
                    let bot_val = self.converter.convert(self.mode);
                    self.converter.input_text = format_converter_number(bot_val);
                    self.conv_edit_bottom = true;
                }
                true
            }
            IDC_CONV_FROM_UNIT => {
                match self.mode {
                    UwpCalcMode::Currency => {
                        self.converter.currency_from = self.converter.currency_from.next();
                    }
                    UwpCalcMode::Length => {
                        self.converter.length_from = self.converter.length_from.next();
                    }
                    UwpCalcMode::Temperature => {
                        self.converter.temp_from = self.converter.temp_from.next();
                    }
                    _ => {}
                }
                true
            }
            IDC_CONV_TO_UNIT => {
                match self.mode {
                    UwpCalcMode::Currency => {
                        self.converter.currency_to = self.converter.currency_to.next();
                    }
                    UwpCalcMode::Length => {
                        self.converter.length_to = self.converter.length_to.next();
                    }
                    UwpCalcMode::Temperature => {
                        self.converter.temp_to = self.converter.temp_to.next();
                    }
                    _ => {}
                }
                true
            }
            IDC_CONV_SWAP => {
                match self.mode {
                    UwpCalcMode::Currency => {
                        std::mem::swap(
                            &mut self.converter.currency_from,
                            &mut self.converter.currency_to,
                        );
                    }
                    UwpCalcMode::Length => {
                        std::mem::swap(
                            &mut self.converter.length_from,
                            &mut self.converter.length_to,
                        );
                    }
                    UwpCalcMode::Temperature => {
                        std::mem::swap(&mut self.converter.temp_from, &mut self.converter.temp_to);
                    }
                    _ => {}
                }
                true
            }
            _ => false,
        };
        if handled {
            self.sync_controls();
        }
        handled
    }

    fn handle_calc_command(&mut self, id: u32) -> bool {
        if self.engine.error.is_some() {
            match id {
                IDC_0..=IDC_9 | IDC_A..=IDC_F | IDC_DECIMAL => {
                    self.engine.clear_all();
                    self.second_fn = false;
                    self.pending_yroot = false;
                }
                IDC_BACKSPACE | IDC_CE | IDC_CLEAR => {
                    self.engine.clear_all();
                    self.second_fn = false;
                    self.pending_yroot = false;
                    return true;
                }
                IDC_MS | IDC_MPLUS | IDC_MMINUS => {
                    return true;
                }
                _ => {}
            }
        }
        match id {
            IDC_0..=IDC_9 => {
                let d = (id - IDC_0) as u8;
                if (d as u32) < self.engine.radix.base() {
                    self.engine.input_digit(d);
                }
                true
            }
            IDC_A..=IDC_F => {
                if self.engine.radix == Radix::Hex {
                    self.engine.input_digit((10 + (id - IDC_A)) as u8);
                }
                true
            }
            IDC_DECIMAL => {
                if self.engine.radix == Radix::Dec {
                    self.engine.input_decimal();
                }
                true
            }
            IDC_BACKSPACE => {
                self.engine.backspace();
                true
            }
            IDC_CE => {
                self.engine.clear_entry();
                true
            }
            IDC_CLEAR => {
                self.engine.clear_all();
                self.second_fn = false;
                self.pending_yroot = false;
                true
            }
            IDC_SIGN => {
                if self.mode == UwpCalcMode::Programmer {
                    let mask = self.engine.word_width.mask();
                    let cur = (self.engine.current_value().trunc() as i64 as u64) & mask;
                    let neg = (0u64.wrapping_sub(cur)) & mask;
                    let signed = sign_extend_word(neg, self.engine.word_width);
                    self.engine.set_value(signed as f64);
                } else {
                    self.engine.negate();
                }
                true
            }
            IDC_ADD => {
                self.pending_yroot = false;
                self.engine.set_binary_op(BinaryOp::Add);
                true
            }
            IDC_SUB => {
                self.pending_yroot = false;
                self.engine.set_binary_op(BinaryOp::Sub);
                true
            }
            IDC_MUL => {
                self.pending_yroot = false;
                self.engine.set_binary_op(BinaryOp::Mul);
                true
            }
            IDC_DIV => {
                self.pending_yroot = false;
                self.engine.set_binary_op(BinaryOp::Div);
                true
            }
            IDC_MOD => {
                self.pending_yroot = false;
                self.engine.set_binary_op(BinaryOp::Mod);
                true
            }
            IDC_PWR => {
                if self.second_fn && self.mode == UwpCalcMode::Scientific {
                    let cur = self.engine.current_value();
                    self.engine.accumulator = cur;
                    self.engine.pending_op = Some(BinaryOp::Pow);
                    self.engine.entering_number = false;
                    self.engine.history_expr = format!("{} yroot ", self.engine.display_text());
                    self.pending_yroot = true;
                } else {
                    self.pending_yroot = false;
                    self.engine.set_binary_op(BinaryOp::Pow);
                }
                true
            }
            IDC_AND => {
                self.engine.set_binary_op(BinaryOp::And);
                true
            }
            IDC_OR => {
                self.engine.set_binary_op(BinaryOp::Or);
                true
            }
            IDC_XOR => {
                self.engine.set_binary_op(BinaryOp::Xor);
                true
            }
            IDC_LSH => {
                self.engine.set_binary_op(BinaryOp::Lsh);
                true
            }
            IDC_RSH => {
                self.engine.set_binary_op(BinaryOp::Rsh);
                true
            }
            IDC_NOT => {
                self.engine.bitwise_not();
                true
            }
            IDC_OPENP => {
                self.engine.open_paren();
                true
            }
            IDC_CLOSEP => {
                self.engine.close_paren();
                true
            }
            IDC_EQU => {
                if self.pending_yroot {
                    self.pending_yroot = false;
                    let base = self.engine.accumulator;
                    let root = self.engine.current_value();
                    self.engine.pending_op = None;
                    if root == 0.0 || (base < 0.0 && root.fract() != 0.0) {
                        self.engine.error = Some("Invalid input for function.");
                    } else {
                        let res = if base < 0.0 {
                            -((-base).powf(1.0 / root))
                        } else {
                            base.powf(1.0 / root)
                        };
                        let expr = format!("{base} yroot {root} =");
                        self.engine.set_value(res);
                        self.engine.history_expr.clear();
                        self.engine.entering_number = false;
                        let result_text = self.engine.display_text();
                        let value = self.engine.current_value();
                        self.history_entries.insert(
                            0,
                            HistoryEntry {
                                expression: expr,
                                result_text,
                                value,
                            },
                        );
                    }
                    return true;
                }
                let prev_tape_len = self.engine.history_tape.len();
                let repeat_info = if self.engine.pending_op.is_none() {
                    self.engine.last_op.zip(self.engine.last_operand).map(|(op, rhs)| {
                        (self.engine.display_text(), op.symbol(), rhs)
                    })
                } else {
                    None
                };
                self.engine.equals();
                if self.engine.error.is_none() {
                    let result_text = self.engine.display_text();
                    let value = self.engine.current_value();
                    let expr = if self.engine.history_tape.len() > prev_tape_len {
                        let raw = self
                            .engine
                            .history_tape
                            .last()
                            .cloned()
                            .unwrap_or_else(|| format!("{result_text} ="));
                        let suffix = format!(" = {result_text}");
                        if let Some(prefix) = raw.strip_suffix(&suffix) {
                            format!("{prefix} =")
                        } else if let Some((lhs, _)) = raw.rsplit_once(" = ") {
                            format!("{lhs} =")
                        } else {
                            raw
                        }
                    } else if let Some((lhs_str, op_sym, rhs_val)) = repeat_info {
                        let rhs_str = format_converter_number(rhs_val);
                        let rep_expr = format!("{lhs_str} {op_sym} {rhs_str} =");
                        self.engine.history_expr = rep_expr.clone();
                        rep_expr
                    } else {
                        format!("{result_text} =")
                    };
                    self.history_entries.insert(
                        0,
                        HistoryEntry {
                            expression: expr,
                            result_text,
                            value,
                        },
                    );
                }
                true
            }
            IDC_SQRT => {
                let raw_text = self.engine.display_text();
                if self.second_fn {
                    let v = self.engine.current_value();
                    self.engine.history_expr = format!("cuberoot({raw_text})");
                    self.engine.set_value(v.cbrt());
                    self.engine.entering_number = false;
                } else {
                    self.engine.history_expr = format!("sqrt({raw_text})");
                    self.engine.sqrt();
                }
                true
            }
            IDC_SQR => {
                let raw_text = self.engine.display_text();
                if self.second_fn {
                    let v = self.engine.current_value();
                    self.engine.history_expr = format!("cube({raw_text})");
                    self.engine.set_value(v * v * v);
                    self.engine.entering_number = false;
                } else {
                    self.engine.inv = false;
                    self.engine.history_expr = format!("sqr({raw_text})");
                    self.engine.square();
                }
                true
            }
            IDC_REC => {
                let raw_text = self.engine.display_text();
                self.engine.history_expr = format!("1/({raw_text})");
                self.engine.reciprocal();
                true
            }
            IDC_PERCENT => {
                self.engine.percent();
                true
            }
            IDC_FAC => {
                let raw_text = self.engine.display_text();
                self.engine.history_expr = format!("fact({raw_text})");
                self.engine.factorial();
                true
            }
            IDC_PI => {
                self.engine.inv = self.second_fn;
                self.engine.pi();
                true
            }
            IDC_EULER => {
                self.engine.set_value(std::f64::consts::E);
                self.engine.entering_number = false;
                true
            }
            IDC_ABS => {
                let raw_text = self.engine.display_text();
                let v = self.engine.current_value().abs();
                self.engine.history_expr = format!("abs({raw_text})");
                self.engine.set_value(v);
                self.engine.entering_number = false;
                true
            }
            IDC_TEN_POW => {
                let raw_text = self.engine.display_text();
                let v = self.engine.current_value();
                let res = if self.second_fn {
                    self.engine.history_expr = format!("2^({raw_text})");
                    2.0_f64.powf(v)
                } else {
                    self.engine.history_expr = format!("10^({raw_text})");
                    10.0_f64.powf(v)
                };
                self.engine.set_value(res);
                self.engine.entering_number = false;
                true
            }
            IDC_LOG => {
                let raw_text = self.engine.display_text();
                self.engine.inv = self.second_fn;
                self.engine.history_expr = if self.second_fn {
                    format!("10^({raw_text})")
                } else {
                    format!("log({raw_text})")
                };
                self.engine.log10();
                true
            }
            IDC_LN => {
                let raw_text = self.engine.display_text();
                self.engine.inv = self.second_fn;
                self.engine.history_expr = if self.second_fn {
                    format!("e^({raw_text})")
                } else {
                    format!("ln({raw_text})")
                };
                self.engine.ln();
                true
            }
            IDC_SIN => {
                let raw_text = self.engine.display_text();
                let fn_name = trig_label("sin", self.second_fn, self.engine.hyp);
                self.engine.history_expr = format!("{fn_name}({raw_text})");
                self.engine.inv = self.second_fn;
                self.engine.trig_sin();
                true
            }
            IDC_COS => {
                let raw_text = self.engine.display_text();
                let fn_name = trig_label("cos", self.second_fn, self.engine.hyp);
                self.engine.history_expr = format!("{fn_name}({raw_text})");
                self.engine.inv = self.second_fn;
                self.engine.trig_cos();
                true
            }
            IDC_TAN => {
                let raw_text = self.engine.display_text();
                let fn_name = trig_label("tan", self.second_fn, self.engine.hyp);
                self.engine.history_expr = format!("{fn_name}({raw_text})");
                self.engine.inv = self.second_fn;
                self.engine.trig_tan();
                true
            }
            IDC_SECOND_FN => {
                self.second_fn = !self.second_fn;
                self.engine.inv = self.second_fn;
                true
            }
            IDC_HYP => {
                self.engine.hyp = !self.engine.hyp;
                true
            }
            IDC_FE => {
                self.engine.sci_notation = !self.engine.sci_notation;
                let v = self.engine.current_value();
                self.engine.set_value(v);
                true
            }
            IDC_ANGLE_CYCLE => {
                self.engine.angle_mode = match self.engine.angle_mode {
                    AngleMode::Degrees => AngleMode::Radians,
                    AngleMode::Radians => AngleMode::Grads,
                    AngleMode::Grads => AngleMode::Degrees,
                };
                true
            }
            // UWP multi-slot memory stack.
            IDC_MS => {
                let v = self.engine.current_value();
                self.memory_slots.insert(0, v);
                self.engine.memory_store();
                true
            }
            IDC_MR => {
                if let Some(&top) = self.memory_slots.first() {
                    self.engine.set_value(top);
                    self.engine.entering_number = false;
                }
                true
            }
            IDC_MC => {
                self.memory_slots.clear();
                self.engine.memory_clear();
                true
            }
            IDC_MPLUS => {
                let v = self.engine.current_value();
                if let Some(top) = self.memory_slots.first_mut() {
                    *top += v;
                } else {
                    self.memory_slots.push(v);
                }
                self.engine.memory_add();
                true
            }
            IDC_MMINUS => {
                let v = self.engine.current_value();
                if let Some(top) = self.memory_slots.first_mut() {
                    *top -= v;
                } else {
                    self.memory_slots.push(-v);
                }
                self.engine.memory_sub();
                true
            }
            // Programmer mode radix rows & word width cycle.
            IDC_PROG_HEX_ROW => {
                self.engine.set_radix(Radix::Hex);
                true
            }
            IDC_PROG_DEC_ROW => {
                self.engine.set_radix(Radix::Dec);
                true
            }
            IDC_PROG_OCT_ROW => {
                self.engine.set_radix(Radix::Oct);
                true
            }
            IDC_PROG_BIN_ROW => {
                self.engine.set_radix(Radix::Bin);
                true
            }
            IDC_WORD_WIDTH_CYCLE => {
                let next = match self.engine.word_width {
                    WordWidth::Qword => WordWidth::Dword,
                    WordWidth::Dword => WordWidth::Word,
                    WordWidth::Word => WordWidth::Byte,
                    WordWidth::Byte => WordWidth::Qword,
                };
                self.engine.set_word_width(next);
                true
            }
            IDC_PROG_BIT_KEYPAD => {
                self.prog_bit_keypad = !self.prog_bit_keypad;
                true
            }
            IDC_PROG_BIT_BASE..=1283 => {
                let bit = id - IDC_PROG_BIT_BASE;
                self.toggle_bit(bit)
            }
            _ => false,
        }
    }

    /// Synchronizes all dialog tree labels, checked flags, and enabled states.
    pub fn sync_controls(&mut self) {
        self.tree.set_dlg_item_text(IDC_MODE_TITLE, self.mode.title());

        // Main mode-specific control updates.
        match self.mode {
            UwpCalcMode::Standard | UwpCalcMode::Scientific => {
                self.tree
                    .set_dlg_item_text(IDC_EXPR_DISPLAY, self.engine.history_expr.clone());
                self.tree
                    .set_dlg_item_text(IDC_RESULT_DISPLAY, self.engine.display_text());
                let angle_label = match self.engine.angle_mode {
                    AngleMode::Degrees => "DEG",
                    AngleMode::Radians => "RAD",
                    AngleMode::Grads => "GRAD",
                };
                self.tree.set_dlg_item_text(IDC_ANGLE_CYCLE, angle_label);
                if self.mode == UwpCalcMode::Scientific {
                    self.tree
                        .set_dlg_item_text(IDC_SQR, if self.second_fn { "x^3" } else { "x^2" });
                    self.tree
                        .set_dlg_item_text(IDC_SQRT, if self.second_fn { "cbrt" } else { "sqrt" });
                    self.tree
                        .set_dlg_item_text(IDC_TEN_POW, if self.second_fn { "2^x" } else { "10^x" });
                    self.tree
                        .set_dlg_item_text(IDC_LOG, if self.second_fn { "10^x" } else { "log" });
                    self.tree
                        .set_dlg_item_text(IDC_LN, if self.second_fn { "e^x" } else { "ln" });
                    self.tree
                        .set_dlg_item_text(IDC_PI, if self.second_fn { "2pi" } else { "pi" });
                    self.tree
                        .set_dlg_item_text(IDC_PWR, if self.second_fn { "yroot" } else { "x^y" });
                    self.tree.set_dlg_item_text(
                        IDC_SIN,
                        trig_label("sin", self.second_fn, self.engine.hyp),
                    );
                    self.tree.set_dlg_item_text(
                        IDC_COS,
                        trig_label("cos", self.second_fn, self.engine.hyp),
                    );
                    self.tree.set_dlg_item_text(
                        IDC_TAN,
                        trig_label("tan", self.second_fn, self.engine.hyp),
                    );
                    let open_p = if self.engine.paren_stack.is_empty() {
                        "(".to_string()
                    } else {
                        format!("( {}", self.engine.paren_stack.len())
                    };
                    self.tree.set_dlg_item_text(IDC_OPENP, open_p);
                }
                let has_mem = !self.memory_slots.is_empty();
                let in_error = self.engine.error.is_some();
                for c in &mut self.tree.children {
                    match c.control_id {
                        IDC_MC | IDC_MR | IDC_MEM_FLYOUT => c.enabled = has_mem,
                        IDC_MS | IDC_MPLUS | IDC_MMINUS => c.enabled = !in_error,
                        IDC_HISTORY_TOGGLE => {
                            c.checked =
                                self.side_panel_open && self.side_panel_tab == SidePanelTab::History
                        }
                        IDC_KEEP_ON_TOP => c.checked = self.keep_on_top,
                        IDC_SECOND_FN => c.checked = self.second_fn,
                        IDC_HYP => c.checked = self.engine.hyp,
                        IDC_FE => c.checked = self.engine.sci_notation,
                        _ => {}
                    }
                }
            }
            UwpCalcMode::Programmer => {
                let (hex, dec, oct, bin) = self.programmer_radix_strings_grouped();
                self.tree
                    .set_dlg_item_text(IDC_RESULT_DISPLAY, self.engine.display_text());
                self.tree
                    .set_dlg_item_text(IDC_PROG_HEX_ROW, format!("HEX  {hex}"));
                self.tree
                    .set_dlg_item_text(IDC_PROG_DEC_ROW, format!("DEC  {dec}"));
                self.tree
                    .set_dlg_item_text(IDC_PROG_OCT_ROW, format!("OCT  {oct}"));
                self.tree
                    .set_dlg_item_text(IDC_PROG_BIN_ROW, format!("BIN  {bin}"));
                self.tree.set_dlg_item_text(
                    IDC_PROG_BIT_KEYPAD,
                    if self.prog_bit_keypad { "Keys" } else { "Bits" },
                );
                let width_label = match self.engine.word_width {
                    WordWidth::Qword => "QWORD",
                    WordWidth::Dword => "DWORD",
                    WordWidth::Word => "WORD",
                    WordWidth::Byte => "BYTE",
                };
                self.tree.set_dlg_item_text(IDC_WORD_WIDTH_CYCLE, width_label);
                let base = self.engine.radix.base();
                let has_mem = !self.memory_slots.is_empty();
                for c in &mut self.tree.children {
                    match c.control_id {
                        IDC_0..=IDC_9 => {
                            let d = c.control_id - IDC_0;
                            c.enabled = d < base;
                        }
                        IDC_A..=IDC_F => c.enabled = self.engine.radix == Radix::Hex,
                        IDC_MR => c.enabled = has_mem,
                        IDC_PROG_BIT_KEYPAD => c.checked = self.prog_bit_keypad,
                        IDC_PROG_HEX_ROW => c.checked = self.engine.radix == Radix::Hex,
                        IDC_PROG_DEC_ROW => c.checked = self.engine.radix == Radix::Dec,
                        IDC_PROG_OCT_ROW => c.checked = self.engine.radix == Radix::Oct,
                        IDC_PROG_BIN_ROW => c.checked = self.engine.radix == Radix::Bin,
                        _ => {}
                    }
                }
            }
            UwpCalcMode::DateCalculation => {
                let submode_text = match self.date_state.submode {
                    DateCalcSubmode::DifferenceBetweenDates => "Difference between dates",
                    DateCalcSubmode::AddOrSubtractDays => "Add or subtract days",
                };
                self.tree.set_dlg_item_text(IDC_DATE_SUBMODE, submode_text);
                self.tree
                    .set_dlg_item_text(IDC_DATE_FROM, self.date_state.from_date.format_iso());
                self.tree
                    .set_dlg_item_text(IDC_DATE_TO, self.date_state.to_date.format_iso());
                self.tree.set_dlg_item_text(
                    IDC_DATE_OFFSET_LABEL,
                    format!(
                        "Offset: {}y {}m {}d",
                        self.date_state.offset_years,
                        self.date_state.offset_months,
                        self.date_state.offset_days
                    ),
                );
                match self.date_state.submode {
                    DateCalcSubmode::DifferenceBetweenDates => {
                        let (summary, total) = self.date_state.format_difference();
                        self.tree.set_dlg_item_text(IDC_DATE_RESULT_LABEL, "Difference");
                        self.tree.set_dlg_item_text(IDC_DATE_RESULT, summary);
                        self.tree.set_dlg_item_text(IDC_DATE_TOTAL_DAYS, total);
                    }
                    DateCalcSubmode::AddOrSubtractDays => {
                        let res = self.date_state.add_or_sub_result();
                        self.tree.set_dlg_item_text(IDC_DATE_RESULT_LABEL, "Date");
                        self.tree.set_dlg_item_text(IDC_DATE_RESULT, res.format_iso());
                        let mode_prefix = if self.date_state.add_mode {
                            "Add"
                        } else {
                            "Subtract"
                        };
                        self.tree.set_dlg_item_text(
                            IDC_DATE_TOTAL_DAYS,
                            format!("{mode_prefix}: {}", res.format_long()),
                        );
                    }
                }
                let is_diff = self.date_state.submode == DateCalcSubmode::DifferenceBetweenDates;
                for c in &mut self.tree.children {
                    match c.control_id {
                        IDC_DATE_TO | IDC_DATE_TO_PREV | IDC_DATE_TO_NEXT => c.enabled = is_diff,
                        IDC_DATE_OP_ADD => {
                            c.enabled = !is_diff;
                            c.checked = self.date_state.add_mode;
                        }
                        IDC_DATE_OP_SUB => {
                            c.enabled = !is_diff;
                            c.checked = !self.date_state.add_mode;
                        }
                        IDC_DATE_DAYS_MINUS
                        | IDC_DATE_DAYS_PLUS
                        | IDC_DATE_MONTHS_PLUS
                        | IDC_DATE_YEARS_PLUS => c.enabled = !is_diff,
                        _ => {}
                    }
                }
            }
            UwpCalcMode::Currency | UwpCalcMode::Length | UwpCalcMode::Temperature => {
                let (from_label, to_label) = match self.mode {
                    UwpCalcMode::Currency => (
                        self.converter.currency_from.label(),
                        self.converter.currency_to.label(),
                    ),
                    UwpCalcMode::Length => (
                        self.converter.length_from.label(),
                        self.converter.length_to.label(),
                    ),
                    UwpCalcMode::Temperature => (
                        self.converter.temp_from.label(),
                        self.converter.temp_to.label(),
                    ),
                    _ => ("", ""),
                };
                let (top_text, bot_text) = if self.conv_edit_bottom {
                    (
                        format_converter_number(self.converter.convert_reverse(self.mode)),
                        self.converter.input_text.clone(),
                    )
                } else {
                    (
                        self.converter.input_text.clone(),
                        format_converter_number(self.converter.convert(self.mode)),
                    )
                };
                self.tree.set_dlg_item_text(IDC_CONV_INPUT, top_text);
                self.tree.set_dlg_item_text(IDC_CONV_FROM_UNIT, from_label);
                self.tree.set_dlg_item_text(IDC_CONV_OUTPUT, bot_text);
                self.tree.set_dlg_item_text(IDC_CONV_TO_UNIT, to_label);
                self.tree
                    .set_dlg_item_text(IDC_CONV_INFO, self.converter.info_text(self.mode));
                for c in &mut self.tree.children {
                    match c.control_id {
                        IDC_SIGN => c.enabled = self.mode == UwpCalcMode::Temperature,
                        IDC_CONV_INPUT => c.checked = !self.conv_edit_bottom,
                        IDC_CONV_OUTPUT => c.checked = self.conv_edit_bottom,
                        _ => {}
                    }
                }
            }
        }

        // Sync Navigation drawer active check.
        let active_nav = self.mode.nav_control_id();
        for c in &mut self.nav_tree.children {
            c.checked = c.control_id == active_nav;
        }

        // Sync History / Memory side flyout.
        for c in &mut self.side_tree.children {
            match c.control_id {
                IDC_SIDE_TAB_HISTORY => c.checked = self.side_panel_tab == SidePanelTab::History,
                IDC_SIDE_TAB_MEMORY => c.checked = self.side_panel_tab == SidePanelTab::Memory,
                _ => {}
            }
        }
        let side_body = match self.side_panel_tab {
            SidePanelTab::History => {
                if self.history_entries.is_empty() {
                    "There's no history yet".to_string()
                } else {
                    self.history_entries
                        .iter()
                        .map(|e| format!("{} {}", e.expression, e.result_text))
                        .collect::<Vec<_>>()
                        .join("\n")
                }
            }
            SidePanelTab::Memory => {
                if self.memory_slots.is_empty() {
                    "There's nothing saved in memory".to_string()
                } else {
                    self.memory_slots
                        .iter()
                        .map(|&v| format_converter_number(v))
                        .collect::<Vec<_>>()
                        .join("\n")
                }
            }
        };
        self.side_tree.set_dlg_item_text(IDC_SIDE_LIST, side_body);

        // Sync About / Settings dialog.
        for c in &mut self.about_tree.children {
            match c.control_id {
                IDC_ABOUT_THEME_WIN10 => c.checked = self.theme_era == ThemeEra::Win10Fluent,
                IDC_ABOUT_THEME_WIN11 => c.checked = self.theme_era == ThemeEra::Win11WinUi3,
                IDC_ABOUT_DIGIT_GROUP => c.checked = self.engine.digit_grouping,
                _ => {}
            }
        }
    }

    fn side_origin_px(&self) -> (i32, i32) {
        let x = (self.tree.client_size.w - self.side_tree.client_size.w).max(0);
        (x, 0)
    }

    fn about_origin_px(&self) -> (i32, i32) {
        let x = ((self.tree.client_size.w - self.about_tree.client_size.w) / 2).max(0);
        let y = ((self.tree.client_size.h - self.about_tree.client_size.h) / 2).max(0);
        (x, y)
    }

    /// Renders the active UWP Calculator window at its `MapDialogRect` client pixel size.
    pub fn render_rgba32(&self) -> (u32, u32, Vec<u8>) {
        let w = self.tree.client_size.w.max(1) as u32;
        let h = self.tree.client_size.h.max(1) as u32;
        let buf = self.render_rgba32_sized(w, h);
        (w, h, buf)
    }

    /// Renders the active UWP Calculator window into an explicit `(width, height)` RGBA32 buffer
    /// using `uxtheme` Fluent / WinUI 3 surfaces and anti-aliased Segoe UI typography.
    pub fn render_rgba32_sized(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let pal = self.theme_era.palette();
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&pal.window_bg);
        }

        // Render primary dialog tree with uxtheme Fluent / WinUI 3 styling.
        self.render_tree_themed(&mut buf, w, h, &self.tree, 0, 0, false);

        // Render 64-bit Programmer Bit-Toggling Keypad over the keypad area when active.
        if self.mode == UwpCalcMode::Programmer && self.prog_bit_keypad {
            self.render_programmer_bit_keypad(&mut buf, w, h);
        }

        // Render Hamburger Navigation overlay pane when open.
        if self.nav_pane_open {
            blend_scrim(&mut buf, w, h, 0x38);
            let nav_rect = PxRect {
                x: 0,
                y: 0,
                w: self.nav_tree.client_size.w,
                h: self.nav_tree.client_size.h.min(height as i32),
            };
            let surface = if self.theme_era == ThemeEra::Win11WinUi3 {
                [0xEC, 0xEC, 0xEC, 0xFF]
            } else {
                [0xE6, 0xE6, 0xE6, 0xFF]
            };
            fill_rect(&mut buf, w, h, nav_rect, surface);
            draw_border(&mut buf, w, h, nav_rect, pal.border);
            self.render_tree_themed(&mut buf, w, h, &self.nav_tree, 0, 0, true);
        }

        // Render History / Memory side flyout when open.
        if self.side_panel_open {
            blend_scrim(&mut buf, w, h, 0x28);
            let (ox, oy) = self.side_origin_px();
            let side_rect = PxRect {
                x: ox,
                y: oy,
                w: self.side_tree.client_size.w,
                h: self.side_tree.client_size.h.min(height as i32),
            };
            let surface = [0xF7, 0xF7, 0xF7, 0xFF];
            fill_rect(&mut buf, w, h, side_rect, surface);
            draw_border(&mut buf, w, h, side_rect, pal.border);
            self.render_tree_themed(&mut buf, w, h, &self.side_tree, ox, oy, true);
        }

        // Render About / Settings modal overlay when open.
        if self.about_open {
            blend_scrim(&mut buf, w, h, 0x48);
            let (ox, oy) = self.about_origin_px();
            let about_rect = PxRect {
                x: ox,
                y: oy,
                w: self.about_tree.client_size.w,
                h: self.about_tree.client_size.h,
            };
            fill_rect(&mut buf, w, h, about_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_border(&mut buf, w, h, about_rect, pal.accent);
            self.render_tree_themed(&mut buf, w, h, &self.about_tree, ox, oy, true);
        }

        buf
    }

    fn render_programmer_bit_keypad(&self, buf: &mut [u8], w: usize, h: usize) {
        let pal = self.theme_era.palette();
        let area = self.programmer_bit_grid_rect();
        fill_rect(buf, w, h, area, pal.window_bg);

        let max_bits = self.programmer_bit_width();
        let raw = (self.engine.current_value().trunc() as i64 as u64) & self.engine.word_width.mask();

        for bit in 0..64u32 {
            let Some(r) = self.programmer_bit_rect(bit) else {
                continue;
            };
            let active = bit < max_bits;
            let is_set = active && (((raw >> bit) & 1) != 0);
            let cell_bg = if !active {
                [0xEC, 0xEC, 0xEC, 0xFF]
            } else if is_set {
                pal.accent
            } else {
                [0xFB, 0xFB, 0xFB, 0xFF]
            };
            fill_rect(buf, w, h, r, cell_bg);
            draw_border(
                buf,
                w,
                h,
                r,
                if !active {
                    [0xDC, 0xDC, 0xDC, 0xFF]
                } else if is_set {
                    pal.accent
                } else {
                    pal.border
                },
            );
            let fg = if !active {
                [0xA0, 0xA0, 0xA0, 0xFF]
            } else if is_set {
                pal.accent_text
            } else {
                pal.control_text
            };
            let glyph = if is_set { "1" } else { "0" };
            let bit_style = if is_set {
                TextStyle::bold(10.0)
            } else {
                TextStyle::regular(10.0)
            };
            let gw = measure_text_px(glyph, bit_style);
            let gh = text_line_h(bit_style);
            let tx = r.x + ((r.w - gw) / 2).max(1);
            let ty = r.y + ((r.h - gh) / 2).max(0);
            draw_text_rgba32(
                buf,
                w,
                tx,
                ty,
                glyph,
                fg,
                bit_style,
                r.x + r.w - 1,
            );

            // Draw nibble bit-index caption (60, 56, ..., 4, 0) underneath LSB of each nibble.
            if bit % 4 == 0 {
                let label = format!("{bit}");
                draw_text_rgba32(
                    buf,
                    w,
                    r.x,
                    r.y + r.h + 1,
                    &label,
                    [0x70, 0x70, 0x70, 0xFF],
                    TextStyle::regular(8.5),
                    r.x + 24,
                );
            }
        }
    }

    fn render_tree_themed(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        tree: &RecompDialogTree,
        ox: i32,
        oy: i32,
        is_overlay: bool,
    ) {
        let pal = self.theme_era.palette();
        let bit_grid_top = if !is_overlay && self.mode == UwpCalcMode::Programmer && self.prog_bit_keypad {
            Some(self.programmer_bit_grid_rect().y)
        } else {
            None
        };
        for c in &tree.children {
            if !c.visible {
                continue;
            }
            if let Some(top_y) = bit_grid_top {
                if c.rect.y >= top_y {
                    continue;
                }
            }
            let r = PxRect {
                x: c.rect.x + ox,
                y: c.rect.y + oy,
                w: c.rect.w,
                h: c.rect.h,
            };
            let tr = ThemeRect::new(r.x, r.y, r.w, r.h);
            let state = control_state_for(
                c,
                self.hovered_control,
                self.pressed_control,
                self.focused_control,
            );
            let press_shift = if state == ControlState::Pressed { 1 } else { 0 };

            match c.class_name {
                "BUTTON" => {
                    let is_radio = (c.style & 0x0000_000F) == 0x0004;
                    let is_check = (c.style & 0x0000_000F) == 0x0003;
                    if is_radio {
                        draw_theme_background_rgba32(
                            buf,
                            w,
                            h,
                            self.theme_era,
                            ThemePart::RadioButton,
                            state,
                            tr,
                            Some(&c.text),
                            0,
                        );
                    } else if is_check {
                        draw_theme_background_rgba32(
                            buf,
                            w,
                            h,
                            self.theme_era,
                            ThemePart::CheckBox,
                            state,
                            tr,
                            Some(&c.text),
                            0,
                        );
                    } else if matches!(c.control_id, IDC_NAV_TOGGLE | IDC_NAV_CLOSE) {
                        // Crisp antialiased 3-bar UWP Hamburger navigation icon.
                        let pill_bg = match state {
                            ControlState::Pressed => Some([0xDA, 0xDA, 0xDA, 0xFF]),
                            ControlState::Hot => Some([0xE6, 0xE6, 0xE6, 0xFF]),
                            _ => None,
                        };
                        if let Some(bg) = pill_bg {
                            fill_rect(buf, w, h, r, bg);
                            draw_border(buf, w, h, r, pal.border);
                        }
                        draw_hamburger_icon_aa(
                            buf,
                            w as i32,
                            h as i32,
                            VariantRect::new(r.x + press_shift, r.y + press_shift, r.w, r.h),
                            pal.control_text,
                        );
                    } else if c.control_id == IDC_HISTORY_TOGGLE {
                        // Crisp antialiased History clock icon with active/hover/pressed feedback.
                        let pill_bg = match state {
                            ControlState::Pressed => Some([0xD4, 0xE0, 0xF0, 0xFF]),
                            ControlState::Checked => Some([0xDE, 0xE8, 0xF5, 0xFF]),
                            ControlState::Hot => Some([0xE6, 0xE6, 0xE6, 0xFF]),
                            _ => None,
                        };
                        if let Some(bg) = pill_bg {
                            fill_rect(buf, w, h, r, bg);
                            draw_border(buf, w, h, r, pal.border);
                        }
                        draw_history_icon_aa(
                            buf,
                            w as i32,
                            h as i32,
                            VariantRect::new(r.x + press_shift, r.y + press_shift, r.w, r.h),
                            pal.control_text,
                        );
                    } else if c.control_id == IDC_EQU {
                        // Authentic Fluent / WinUI 3 #0067C0 accent '=' button.
                        let (fill, border) = match state {
                            ControlState::Hot => ([0x19, 0x75, 0xC5, 0xFF], [0x00, 0x5A, 0x9E, 0xFF]),
                            ControlState::Pressed => ([0x00, 0x5A, 0x9E, 0xFF], [0x00, 0x4B, 0x87, 0xFF]),
                            _ => ([0x00, 0x67, 0xC0, 0xFF], [0x00, 0x5A, 0x9E, 0xFF]),
                        };
                        fill_rect(buf, w, h, r, fill);
                        draw_border(buf, w, h, r, border);
                        let eq_sz = if r.h >= 28 { 15.0 } else { 13.0 };
                        let shifted = PxRect { x: r.x + press_shift, y: r.y + press_shift, w: r.w, h: r.h };
                        draw_centered_button_text(
                            buf,
                            w,
                            shifted,
                            &c.text,
                            [0xFF, 0xFF, 0xFF, 0xFF],
                            TextStyle::bold(eq_sz),
                        );
                    } else if !is_overlay
                        && matches!(
                            c.control_id,
                            IDC_MC | IDC_MR | IDC_MPLUS | IDC_MMINUS | IDC_MS | IDC_MEM_FLYOUT
                        )
                    {
                        // Fluent memory bar strip (MC, MR, M+, M-, MS, M^).
                        let (fill, border) = match state {
                            ControlState::Hot => ([0xE8, 0xE8, 0xE8, 0xFF], Some(pal.border)),
                            ControlState::Pressed => ([0xDA, 0xDA, 0xDA, 0xFF], Some(pal.border)),
                            _ => (pal.window_bg, None),
                        };
                        fill_rect(buf, w, h, r, fill);
                        if let Some(bc) = border {
                            draw_border(buf, w, h, r, bc);
                        }
                        let fg = if c.enabled {
                            pal.control_text
                        } else {
                            pal.disabled_text
                        };
                        let shifted = PxRect { x: r.x + press_shift, y: r.y + press_shift, w: r.w, h: r.h };
                        draw_centered_button_text(buf, w, shifted, &c.text, fg, TextStyle::regular(11.0));
                        // Active memory indicator bar under M^ when memory has stored slots.
                        if c.control_id == IDC_MEM_FLYOUT && !self.memory_slots.is_empty() {
                            let ind = PxRect {
                                x: r.x + (r.w / 4).max(2),
                                y: r.y + r.h - 2,
                                w: (r.w / 2).max(4),
                                h: 2,
                            };
                            fill_rect(buf, w, h, ind, pal.accent);
                        }
                    } else if is_overlay
                        && matches!(c.control_id, IDC_SIDE_TAB_HISTORY | IDC_SIDE_TAB_MEMORY)
                    {
                        draw_theme_background_rgba32(
                            buf,
                            w,
                            h,
                            self.theme_era,
                            ThemePart::TabItem,
                            state,
                            tr,
                            None,
                            0,
                        );
                        let tab_style = if c.checked {
                            TextStyle::bold(11.5)
                        } else {
                            TextStyle::regular(11.5)
                        };
                        draw_centered_button_text(buf, w, r, &c.text, pal.control_text, tab_style);
                        if c.checked {
                            let bar = PxRect { x: r.x + 4, y: r.y + r.h - 3, w: (r.w - 8).max(1), h: 2 };
                            fill_rect(buf, w, h, bar, pal.accent);
                        }
                    } else {
                        let is_digit_key = matches!(
                            c.control_id,
                            IDC_0..=IDC_9 | IDC_DECIMAL | IDC_SIGN
                        );
                        if self.theme_era == ThemeEra::Win10Fluent
                            && !is_overlay
                            && state == ControlState::Normal
                        {
                            let fill = if is_digit_key {
                                [0xFF, 0xFF, 0xFF, 0xFF]
                            } else {
                                [0xF6, 0xF6, 0xF6, 0xFF]
                            };
                            fill_rect(buf, w, h, r, fill);
                            draw_border(buf, w, h, r, [0xD8, 0xD8, 0xD8, 0xFF]);
                        } else {
                            draw_theme_background_rgba32(
                                buf,
                                w,
                                h,
                                self.theme_era,
                                ThemePart::Button,
                                state,
                                tr,
                                None,
                                0,
                            );
                        }
                        let fg = if !c.enabled {
                            pal.disabled_text
                        } else if state == ControlState::Checked {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            pal.control_text
                        };
                        let btn_style = if is_digit_key {
                            TextStyle::bold(if r.h >= 30 { 14.0 } else { 12.0 })
                        } else {
                            TextStyle::regular(if r.h >= 30 { 12.5 } else { 11.0 })
                        };
                        let shifted = PxRect { x: r.x + press_shift, y: r.y + press_shift, w: r.w, h: r.h };
                        draw_centered_button_text(buf, w, shifted, &c.text, fg, btn_style);
                        if c.checked {
                            let pill = PxRect { x: r.x + 2, y: r.y + 4, w: 3, h: (r.h - 8).max(2) };
                            fill_rect(buf, w, h, pill, pal.accent);
                        }
                    }
                }
                "COMBOBOX" => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        self.theme_era,
                        ThemePart::ComboBox,
                        state,
                        tr,
                        Some(&c.text),
                        0,
                    );
                }
                "EDIT" => {
                    if c.control_id == IDC_RESULT_DISPLAY {
                        // Authentic flat Fluent / WinUI 3 main readout with crisp right-aligned bold TrueType numerals.
                        let surface = if self.theme_era == ThemeEra::Win11WinUi3 {
                            [0xF3, 0xF3, 0xF3, 0xFF]
                        } else {
                            pal.window_bg
                        };
                        fill_rect(buf, w, h, r, surface);
                        let style = fit_readout_style(&c.text, r);
                        let tw = measure_text_px(&c.text, style);
                        let th = text_line_h(style);
                        let tx = (r.x + r.w - tw - 6).max(r.x + 4);
                        let ty = r.y + ((r.h - th) / 2).max(0);
                        draw_text_rgba32(
                            buf,
                            w,
                            tx,
                            ty,
                            &c.text,
                            pal.control_text,
                            style,
                            r.x + r.w - 2,
                        );
                    } else if matches!(c.control_id, IDC_CONV_INPUT | IDC_CONV_OUTPUT) {
                        fill_rect(buf, w, h, r, [0xFA, 0xFA, 0xFA, 0xFF]);
                        draw_border(
                            buf,
                            w,
                            h,
                            r,
                            if c.checked { pal.accent } else { pal.border },
                        );
                        let style = if c.checked {
                            TextStyle::bold(15.0)
                        } else {
                            TextStyle::regular(14.0)
                        };
                        draw_text_rgba32(
                            buf,
                            w,
                            r.x + 6,
                            r.y + ((r.h - 15) / 2).max(1),
                            &c.text,
                            pal.control_text,
                            style,
                            r.x + r.w - 6,
                        );
                    } else {
                        draw_theme_background_rgba32(
                            buf,
                            w,
                            h,
                            self.theme_era,
                            ThemePart::Edit,
                            state,
                            tr,
                            Some(&c.text),
                            0,
                        );
                    }
                }
                "LISTBOX" => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        self.theme_era,
                        ThemePart::Edit,
                        ControlState::Normal,
                        tr,
                        None,
                        0,
                    );
                    let mut line_y = r.y + 4;
                    for (row_idx, line) in c.text.lines().enumerate() {
                        if line_y + 14 > r.y + r.h {
                            break;
                        }
                        if c.control_id == IDC_SIDE_LIST && self.hovered_side_row == Some(row_idx) {
                            fill_rect(
                                buf,
                                w,
                                h,
                                PxRect { x: r.x + 2, y: line_y - 1, w: (r.w - 4).max(1), h: 16 },
                                [0xE4, 0xEC, 0xF7, 0xFF],
                            );
                        }
                        draw_theme_text_rgba32(
                            buf,
                            w,
                            self.theme_era,
                            ControlState::Normal,
                            r.x + 5,
                            line_y,
                            line,
                            None,
                            r.x + r.w - 4,
                        );
                        line_y += 16;
                    }
                }
                "STATIC" => {
                    if !c.text.is_empty() {
                        let (style, fg, tx, ty) = if c.control_id == IDC_MODE_TITLE {
                            let s = TextStyle::bold(14.0);
                            let lh = text_line_h(s);
                            (s, pal.control_text, r.x + 2, r.y + ((r.h - lh) / 2).max(0))
                        } else if c.control_id == IDC_EXPR_DISPLAY {
                            let s = TextStyle::regular(11.0);
                            let tw = measure_text_px(&c.text, s);
                            let lh = text_line_h(s);
                            let rx = (r.x + r.w - tw - 6).max(r.x + 4);
                            let ry = r.y + ((r.h - lh) / 2).max(0);
                            (s, [0x60, 0x60, 0x60, 0xFF], rx, ry)
                        } else {
                            let s = self.theme_era.default_text_style();
                            let lh = text_line_h(s);
                            (s, pal.control_text, r.x, r.y + ((r.h - lh) / 2).max(0))
                        };
                        draw_text_rgba32(
                            buf,
                            w,
                            tx,
                            ty,
                            &c.text,
                            fg,
                            style,
                            r.x + r.w - 2,
                        );
                    }
                }
                _ => {
                    draw_border(buf, w, h, r, pal.border);
                }
            }
        }
    }
}

fn control_state_for(
    c: &RecompHwnd,
    hovered: Option<u32>,
    pressed: Option<u32>,
    focused: Option<u32>,
) -> ControlState {
    if !c.enabled {
        ControlState::Disabled
    } else if pressed == Some(c.control_id) {
        ControlState::Pressed
    } else if c.checked {
        ControlState::Checked
    } else if hovered == Some(c.control_id) || focused == Some(c.control_id) {
        ControlState::Hot
    } else {
        ControlState::Normal
    }
}

fn sign_extend_word(raw: u64, width: WordWidth) -> i64 {
    let masked = raw & width.mask();
    match width {
        WordWidth::Qword => masked as i64,
        WordWidth::Dword => (masked as u32) as i32 as i64,
        WordWidth::Word => (masked as u16) as i16 as i64,
        WordWidth::Byte => (masked as u8) as i8 as i64,
    }
}

fn trig_label(base: &str, inv: bool, hyp: bool) -> &'static str {
    match (base, inv, hyp) {
        ("sin", false, false) => "sin",
        ("sin", true, false) => "asin",
        ("sin", false, true) => "sinh",
        ("sin", true, true) => "asinh",
        ("cos", false, false) => "cos",
        ("cos", true, false) => "acos",
        ("cos", false, true) => "cosh",
        ("cos", true, true) => "acosh",
        ("tan", false, false) => "tan",
        ("tan", true, false) => "atan",
        ("tan", false, true) => "tanh",
        ("tan", true, true) => "atanh",
        _ => "sin",
    }
}

fn group_radix_digits(s: &str, group_size: usize, sep: char) -> String {
    if s.len() <= group_size || group_size == 0 {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len() + s.len() / group_size);
    let rem = s.len() % group_size;
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (i >= rem && (i - rem) % group_size == 0) {
            out.push(sep);
        }
        out.push(ch);
    }
    out
}

fn group_decimal_str(s: &str) -> String {
    let (neg, digits) = if let Some(rest) = s.strip_prefix('-') {
        (true, rest)
    } else {
        (false, s)
    };
    let grouped = group_radix_digits(digits, 3, ',');
    if neg {
        format!("-{grouped}")
    } else {
        grouped
    }
}

fn blend_scrim(buf: &mut [u8], w: usize, h: usize, alpha: u8) {
    let inv = 255u32.saturating_sub(alpha as u32);
    for px in buf.chunks_exact_mut(4).take(w * h) {
        px[0] = ((px[0] as u32 * inv) / 255) as u8;
        px[1] = ((px[1] as u32 * inv) / 255) as u8;
        px[2] = ((px[2] as u32 * inv) / 255) as u8;
    }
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

#[inline]
fn text_line_h(style: TextStyle) -> i32 {
    if has_host_text_renderer() {
        (style.size_px.round() as i32).max(9)
    } else {
        let s = if style.size_px <= 14.0 {
            1
        } else if style.size_px <= 22.0 {
            2
        } else {
            ((style.size_px / 9.0).round() as i32).max(1)
        };
        7 * s
    }
}

fn fit_readout_style(text: &str, rect: PxRect) -> TextStyle {
    let max_w = (rect.w - 12).max(16);
    let max_sz = if rect.h >= 36 {
        42.0
    } else if rect.h >= 30 {
        36.0
    } else {
        28.0
    };
    const SIZES: [f32; 8] = [42.0, 36.0, 32.0, 28.0, 24.0, 20.0, 16.0, 14.0];
    for &sz in &SIZES {
        if sz > max_sz {
            continue;
        }
        let style = TextStyle::bold(sz);
        if measure_text_px(text, style) <= max_w {
            return style;
        }
    }
    TextStyle::bold(14.0)
}

fn fit_button_style(text: &str, base: TextStyle, max_w: i32) -> TextStyle {
    if max_w <= 0 || text.is_empty() {
        return base;
    }
    let mut style = base;
    while style.size_px > 9.0 && measure_text_px(text, style) > max_w {
        style.size_px = (style.size_px - 0.5).max(9.0);
    }
    style
}

fn draw_centered_button_text(
    buf: &mut [u8],
    stride_px: usize,
    r: PxRect,
    text: &str,
    fg: [u8; 4],
    base_style: TextStyle,
) {
    if text.is_empty() {
        return;
    }
    let style = fit_button_style(text, base_style, (r.w - 6).max(8));
    let tw = measure_text_px(text, style);
    let th = text_line_h(style);
    let tx = r.x + ((r.w - tw) / 2).max(2);
    let ty = r.y + ((r.h - th) / 2).max(0);
    draw_text_rgba32(buf, stride_px, tx, ty, text, fg, style, r.x + r.w - 2);
}

fn draw_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn rects_overlap(a: &RecompControlSpec, b: &RecompControlSpec) -> bool {
        a.x < b.x + b.cx && a.x + a.cx > b.x && a.y < b.y + b.cy && a.y + a.cy > b.y
    }

    #[test]
    fn all_dialog_specs_have_valid_non_overlapping_geometry() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 10);
        for spec in ALL_DIALOG_SPECS {
            assert!(!spec.controls.is_empty(), "dialog {} has no controls", spec.res_id);
            assert!(spec.cx > 0 && spec.cy > 0);
            assert_eq!(spec.font_name, "Segoe UI");
            assert_eq!(spec.font_size, 9);
            for (i, ctrl) in spec.controls.iter().enumerate() {
                assert!(ctrl.cx > 0 && ctrl.cy > 0, "control {} zero-sized", ctrl.id);
                assert!(
                    ctrl.x >= 0 && ctrl.y >= 0 && ctrl.x + ctrl.cx <= spec.cx && ctrl.y + ctrl.cy <= spec.cy,
                    "control {} in dialog {:#x} exceeds dialog bounds ({}x{})",
                    ctrl.id,
                    spec.res_id,
                    spec.cx,
                    spec.cy
                );
                for other in &spec.controls[i + 1..] {
                    assert!(
                        !rects_overlap(ctrl, other),
                        "controls {} and {} overlap in dialog {:#x}",
                        ctrl.id,
                        other.id,
                        spec.res_id
                    );
                }
            }
        }
    }

    #[test]
    fn menu_trees_and_accelerators_are_complete() {
        assert_eq!(ALL_MENU_TREES.len(), 2);
        assert_eq!(MENU_HAMBURGER_NAV.len(), 3);
        assert_eq!(MENU_HAMBURGER_NAV[0].children.len(), 4);
        assert_eq!(MENU_HAMBURGER_NAV[1].children.len(), 3);
        assert_eq!(MENU_CONTEXT_DISPLAY.len(), 5);

        let mut calc = Win10UwpCalcRecomp::new();
        assert!(calc.accelerator(FVIRTKEY | FALT, b'2' as u16));
        assert_eq!(calc.mode(), UwpCalcMode::Scientific);
        assert!(calc.accelerator(FVIRTKEY | FALT, b'3' as u16));
        assert_eq!(calc.mode(), UwpCalcMode::Programmer);
        assert!(calc.accelerator(FVIRTKEY | FALT, b'4' as u16));
        assert_eq!(calc.mode(), UwpCalcMode::DateCalculation);
        assert!(calc.accelerator(FVIRTKEY | FALT, b'1' as u16));
        assert_eq!(calc.mode(), UwpCalcMode::Standard);
    }

    #[test]
    fn standard_mode_arithmetic_and_unary_ops() {
        let mut calc = Win10UwpCalcRecomp::new();
        calc.command(IDC_7);
        calc.command(IDC_ADD);
        calc.command(IDC_5);
        calc.command(IDC_EQU);
        assert_eq!(calc.display_text(), "12");
        assert_eq!(calc.history().len(), 1);

        calc.command(IDC_SQR);
        assert_eq!(calc.display_text(), "144");
        calc.command(IDC_SQRT);
        assert_eq!(calc.display_text(), "12");
        calc.command(IDC_SIGN);
        assert_eq!(calc.display_text(), "-12");
        calc.command(IDC_CLEAR);
        assert_eq!(calc.display_text(), "0");
    }

    #[test]
    fn standard_mode_clipboard_and_keep_on_top() {
        let mut calc = Win10UwpCalcRecomp::new();
        calc.command(IDC_4);
        calc.command(IDC_2);
        calc.command(IDM_EDIT_COPY);
        assert_eq!(calc.clipboard, "42");
        calc.command(IDC_CLEAR);
        assert_eq!(calc.display_text(), "0");
        calc.command(IDM_EDIT_PASTE);
        assert_eq!(calc.display_text(), "42");

        assert!(!calc.keep_on_top);
        calc.command(IDC_KEEP_ON_TOP);
        assert!(calc.keep_on_top);
    }

    #[test]
    fn scientific_mode_trig_second_fn_and_constants() {
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::Scientific);
        assert_eq!(calc.engine.angle_mode, AngleMode::Degrees);

        // sin(30 deg) = 0.5
        calc.command(IDC_3);
        calc.command(IDC_0);
        calc.command(IDC_SIN);
        assert!((calc.engine.current_value() - 0.5).abs() < 1e-9);

        // 2nd + sin -> asin(0.5) = 30 deg
        calc.command(IDC_SECOND_FN);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SIN), Some("asin"));
        calc.command(IDC_SIN);
        assert!((calc.engine.current_value() - 30.0).abs() < 1e-6);

        // 2nd + x^2 -> x^3, 2nd + 10^x -> 2^x
        calc.command(IDC_CLEAR);
        calc.command(IDC_3);
        calc.command(IDC_SECOND_FN);
        calc.command(IDC_SQR);
        assert_eq!(calc.display_text(), "27");

        // Angle cycling DEG -> RAD -> GRAD -> DEG
        calc.command(IDC_ANGLE_CYCLE);
        assert_eq!(calc.engine.angle_mode, AngleMode::Radians);
        calc.command(IDC_ANGLE_CYCLE);
        assert_eq!(calc.engine.angle_mode, AngleMode::Grads);
        calc.command(IDC_ANGLE_CYCLE);
        assert_eq!(calc.engine.angle_mode, AngleMode::Degrees);

        // Euler's constant & |x|
        calc.command(IDC_EULER);
        assert!((calc.engine.current_value() - std::f64::consts::E).abs() < 1e-12);
        calc.command(IDC_SIGN);
        calc.command(IDC_ABS);
        assert!(calc.engine.current_value() > 2.71);
    }

    #[test]
    fn programmer_mode_radix_rows_word_width_and_bit_toggle() {
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::Programmer);
        calc.command(IDC_PROG_HEX_ROW);
        assert_eq!(calc.engine.radix, Radix::Hex);
        // Hex digits enabled in HEX mode.
        assert!(calc.tree.children.iter().find(|c| c.control_id == IDC_F).unwrap().enabled);

        // Enter 0xFF (255).
        calc.command(IDC_F);
        calc.command(IDC_F);
        let (hex, dec, oct, bin) = calc.programmer_radix_strings();
        assert_eq!(hex, "FF");
        assert_eq!(dec, "255");
        assert_eq!(oct, "377");
        assert_eq!(bin, "11111111");

        // Switch to BIN: digits 2..9 and A..F are disabled.
        calc.command(IDC_PROG_BIN_ROW);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_2).unwrap().enabled);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_A).unwrap().enabled);

        // Cycle word width QWORD -> DWORD -> WORD -> BYTE (0xFF as signed i8 = -1).
        calc.command(IDC_WORD_WIDTH_CYCLE);
        assert_eq!(calc.engine.word_width, WordWidth::Dword);
        calc.command(IDC_WORD_WIDTH_CYCLE);
        assert_eq!(calc.engine.word_width, WordWidth::Word);
        calc.command(IDC_WORD_WIDTH_CYCLE);
        assert_eq!(calc.engine.word_width, WordWidth::Byte);
        let (_, dec_byte, _, _) = calc.programmer_radix_strings();
        assert_eq!(dec_byte, "-1");

        // Bit 8 out of range for BYTE, bit 0 valid.
        assert!(!calc.toggle_bit(8));
        assert!(calc.toggle_bit(0));
        let (hex_after, _, _, _) = calc.programmer_radix_strings();
        assert_eq!(hex_after, "FE");
    }

    #[test]
    fn date_calculation_difference_and_add_subtract() {
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::DateCalculation);
        calc.set_date_from(SimpleDate::new(2024, 2, 28));
        calc.set_date_to(SimpleDate::new(2024, 3, 1));
        // 2024 is a leap year: Feb 28 -> Feb 29 -> Mar 1 = 2 days.
        let diff = calc.date_state.difference();
        assert_eq!(diff.total_days, 2);
        assert_eq!(calc.display_text(), "2 days");

        // Switch to Add or subtract days submode.
        calc.command(IDC_DATE_SUBMODE);
        assert_eq!(calc.date_state.submode, DateCalcSubmode::AddOrSubtractDays);
        calc.command(IDC_DATE_DAYS_PLUS);
        calc.command(IDC_DATE_DAYS_PLUS);
        assert_eq!(calc.display_text(), "2024-03-01");

        // Switch to Subtract and step back 1 year.
        calc.command(IDC_DATE_OP_SUB);
        calc.command(IDC_DATE_YEARS_PLUS);
        assert_eq!(calc.display_text(), "2023-02-26");
    }

    #[test]
    fn converters_currency_length_and_temperature() {
        // Currency converter.
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::Currency);
        calc.set_currency_units(CurrencyUnit::Usd, CurrencyUnit::Eur);
        assert!(calc.set_currency_rate(CurrencyUnit::Eur, 0.90));
        calc.command(IDC_1);
        calc.command(IDC_0);
        calc.command(IDC_0);
        assert!((calc.converter_output_value() - 90.0).abs() < 1e-9);
        assert_eq!(calc.display_text(), "90");
        calc.command(IDC_CONV_SWAP);
        assert_eq!(calc.converter.currency_from, CurrencyUnit::Eur);
        assert_eq!(calc.converter.currency_to, CurrencyUnit::Usd);

        // Length converter: 1000 meters = 1 kilometer.
        calc.set_mode(UwpCalcMode::Length);
        calc.set_length_units(LengthUnit::Meters, LengthUnit::Kilometers);
        calc.command(IDC_CE);
        calc.command(IDC_1);
        calc.command(IDC_0);
        calc.command(IDC_0);
        calc.command(IDC_0);
        assert!((calc.converter_output_value() - 1.0).abs() < 1e-9);

        // Temperature converter: -40 C == -40 F, 100 C == 373.15 K.
        calc.set_mode(UwpCalcMode::Temperature);
        calc.set_temperature_units(TemperatureUnit::Celsius, TemperatureUnit::Fahrenheit);
        calc.command(IDC_CE);
        calc.command(IDC_4);
        calc.command(IDC_0);
        calc.command(IDC_SIGN);
        assert!((calc.converter_output_value() - (-40.0)).abs() < 1e-9);
        calc.set_temperature_units(TemperatureUnit::Celsius, TemperatureUnit::Kelvin);
        calc.command(IDC_CE);
        calc.command(IDC_1);
        calc.command(IDC_0);
        calc.command(IDC_0);
        assert!((calc.converter_output_value() - 373.15).abs() < 1e-9);
    }

    #[test]
    fn hamburger_nav_history_and_memory_stack_transitions() {
        let mut calc = Win10UwpCalcRecomp::new();
        calc.command(IDC_NAV_TOGGLE);
        assert!(calc.nav_pane_open);
        calc.command(IDC_NAV_SCIENTIFIC);
        assert!(!calc.nav_pane_open);
        assert_eq!(calc.mode(), UwpCalcMode::Scientific);

        // Multi-slot memory stack.
        calc.command(IDC_1);
        calc.command(IDC_0);
        calc.command(IDC_MS);
        calc.command(IDC_CLEAR);
        calc.command(IDC_2);
        calc.command(IDC_5);
        calc.command(IDC_MS);
        assert_eq!(calc.memory_slots(), &[25.0, 10.0]);
        calc.command(IDC_5);
        calc.command(IDC_MPLUS);
        assert_eq!(calc.memory_slots(), &[30.0, 10.0]);
        assert!(calc.recall_memory(1));
        assert_eq!(calc.display_text(), "10");
        assert!(calc.clear_memory_slot(0));
        assert_eq!(calc.memory_slots(), &[10.0]);

        // History flyout + recall + clear.
        calc.command(IDC_ADD);
        calc.command(IDC_5);
        calc.command(IDC_EQU);
        assert_eq!(calc.display_text(), "15");
        calc.open_history();
        assert!(calc.side_panel_open);
        assert_eq!(calc.side_panel_tab, SidePanelTab::History);
        calc.command(IDC_CLEAR);
        assert!(calc.recall_history(0));
        assert_eq!(calc.display_text(), "15");
        assert!(!calc.side_panel_open);

        calc.open_history();
        calc.command(IDC_SIDE_CLEAR);
        assert!(calc.history().is_empty());
    }

    #[test]
    fn hit_testing_and_overlay_z_order() {
        let mut calc = Win10UwpCalcRecomp::new();
        let btn7 = calc
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_7)
            .unwrap()
            .rect;
        let cx = btn7.x + btn7.w / 2;
        let cy = btn7.y + btn7.h / 2;
        assert_eq!(calc.hit_test(cx, cy), Some(IDC_7));
        assert_eq!(calc.click_at(cx, cy), Some(IDC_7));
        assert_eq!(calc.display_text(), "7");

        // Opening Nav pane intercepts clicks inside the drawer over underlying keypad buttons.
        calc.toggle_nav_pane();
        let nav_sci = calc
            .nav_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_NAV_SCIENTIFIC)
            .unwrap()
            .rect;
        let hit = calc.click_at(nav_sci.x + 10, nav_sci.y + 4);
        assert_eq!(hit, Some(IDC_NAV_SCIENTIFIC));
        assert_eq!(calc.mode(), UwpCalcMode::Scientific);
        assert!(!calc.nav_pane_open);

        // Opening About modal blocks clicks outside the modal.
        calc.command(IDC_NAV_ABOUT);
        assert!(calc.about_open);
        assert_eq!(calc.hit_test(2, 2), None);
        let (ox, oy) = calc.about_origin_px();
        let close_btn = calc
            .about_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_ABOUT_CLOSE)
            .unwrap()
            .rect;
        assert_eq!(
            calc.click_at(ox + close_btn.x + 4, oy + close_btn.y + 4),
            Some(IDC_ABOUT_CLOSE)
        );
        assert!(!calc.about_open);
    }

    #[test]
    fn rgba32_rendering_all_modes_overlays_and_themes() {
        let mut calc = Win10UwpCalcRecomp::new();
        let (w10, h10, buf_win10) = calc.render_rgba32();
        assert!(w10 > 200 && h10 > 300);
        assert_eq!(buf_win10.len(), (w10 * h10 * 4) as usize);

        // Verify non-uniform rendered pixels (buttons, accent '=', and text).
        let bg = ThemeEra::Win10Fluent.palette().window_bg;
        let non_bg_count = buf_win10.chunks_exact(4).filter(|px| *px != bg).count();
        assert!(non_bg_count > 1000);

        // Switching to Windows 11 WinUI 3 changes rendered chrome.
        calc.set_theme_era(ThemeEra::Win11WinUi3);
        let (_, _, buf_win11) = calc.render_rgba32();
        assert_ne!(buf_win10, buf_win11);

        // Opening Nav pane changes rendered frame.
        calc.toggle_nav_pane();
        let (_, _, buf_nav) = calc.render_rgba32();
        assert_ne!(buf_win11, buf_nav);
        calc.toggle_nav_pane();

        // Opening History/Memory flyout changes rendered frame.
        calc.open_history();
        let (_, _, buf_side) = calc.render_rgba32();
        assert_ne!(buf_win11, buf_side);
        calc.command(IDC_SIDE_CLOSE);

        // Every mode renders cleanly without panicking.
        for mode in UwpCalcMode::ALL {
            calc.set_mode(mode);
            let (mw, mh, mbuf) = calc.render_rgba32();
            assert!(mw > 200 && mh > 300);
            assert_eq!(mbuf.len(), (mw * mh * 4) as usize);
        }
    }

    #[test]
    fn hamburger_nav_keyboard_navigation_and_light_dismiss() {
        let mut calc = Win10UwpCalcRecomp::new();
        calc.toggle_nav_pane();
        assert!(calc.nav_pane_open);
        assert_eq!(calc.nav_selected_index, 0);

        // Down twice: Standard (0) -> Scientific (1) -> Programmer (2), then Enter activates it.
        assert!(calc.handle_key_down(0x28, false, false));
        assert!(calc.handle_key_down(0x28, false, false));
        assert_eq!(calc.nav_selected_index, 2);
        assert!(calc.handle_key_down(0x0D, false, false));
        assert_eq!(calc.mode(), UwpCalcMode::Programmer);
        assert!(!calc.nav_pane_open);

        // Light-dismiss when clicking outside the open Nav drawer (no click-through).
        calc.toggle_nav_pane();
        let outside_x = calc.nav_tree.client_size.w + 20;
        assert_eq!(calc.hit_test(outside_x, 120), None);
        assert_eq!(calc.click_at(outside_x, 120), None);
        assert!(!calc.nav_pane_open);

        // Escape dismisses About modal, then Nav pane, then Side panel before clearing.
        calc.set_mode(UwpCalcMode::Standard);
        calc.command(IDC_9);
        calc.command(IDC_NAV_ABOUT);
        assert!(calc.about_open);
        assert!(calc.handle_key_down(0x1B, false, false));
        assert!(!calc.about_open);
        assert_eq!(calc.display_text(), "9");

        // History list click-to-recall via click_at on IDC_SIDE_LIST.
        calc.command(IDC_ADD);
        calc.command(IDC_6);
        calc.command(IDC_EQU);
        assert_eq!(calc.display_text(), "15");
        calc.command(IDC_CLEAR);
        assert_eq!(calc.display_text(), "0");

        calc.open_history();
        let (ox, oy) = calc.side_origin_px();
        let list_rect = calc
            .side_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SIDE_LIST)
            .unwrap()
            .rect;
        let hit = calc.click_at(ox + list_rect.x + 12, oy + list_rect.y + 8);
        assert_eq!(hit, Some(IDC_SIDE_LIST));
        assert_eq!(calc.display_text(), "15");
        assert!(!calc.side_panel_open);
    }

    #[test]
    fn programmer_bit_toggling_keypad_clicks_and_rotations() {
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::Programmer);
        let (_, _, buf_keys) = calc.render_rgba32();

        // Toggle Bit-Toggling Keypad on via IDC_PROG_BIT_KEYPAD.
        assert!(calc.command(IDC_PROG_BIT_KEYPAD));
        assert!(calc.prog_bit_keypad);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_PROG_BIT_KEYPAD), Some("Keys"));

        // Click bit 0 and bit 7 directly via client pixel coordinates.
        let r0 = calc.programmer_bit_rect(0).unwrap();
        let r7 = calc.programmer_bit_rect(7).unwrap();
        assert_eq!(
            calc.click_at(r0.x + r0.w / 2, r0.y + r0.h / 2),
            Some(IDC_PROG_BIT_BASE)
        );
        assert_eq!(
            calc.click_at(r7.x + r7.w / 2, r7.y + r7.h / 2),
            Some(IDC_PROG_BIT_BASE + 7)
        );
        assert!(calc.programmer_bit_value(0));
        assert!(calc.programmer_bit_value(7));
        let (hex, dec, oct, bin) = calc.programmer_radix_strings();
        assert_eq!(hex, "81");
        assert_eq!(dec, "129");
        assert_eq!(oct, "201");
        assert_eq!(bin, "10000001");
        let (_, _, _, bin_grouped) = calc.programmer_radix_strings_grouped();
        assert_eq!(bin_grouped, "1000 0001");

        // Bit-toggling keypad renders a distinct RGBA32 frame.
        let (_, _, buf_bits) = calc.render_rgba32();
        assert_ne!(buf_keys, buf_bits);

        // Switch to BYTE width: bit 8 is outside active width and rejected by hit_test.
        calc.engine.set_word_width(WordWidth::Byte);
        calc.sync_controls();
        let r8 = calc.programmer_bit_rect(8).unwrap();
        assert_eq!(calc.hit_test(r8.x + r8.w / 2, r8.y + r8.h / 2), None);

        // Rotate left in BYTE width: 0x81 (1000_0001) -> 0x03 (0000_0011).
        calc.programmer_rotate_left();
        let (hex_rol, _, _, _) = calc.programmer_radix_strings();
        assert_eq!(hex_rol, "3");

        // Rotate right back to 0x81.
        calc.programmer_rotate_right();
        let (hex_ror, _, _, _) = calc.programmer_radix_strings();
        assert_eq!(hex_ror, "81");

        // Two's complement negation in BYTE width: -0x01 == 0xFF (-1).
        calc.engine.set_value(1.0);
        calc.command(IDC_SIGN);
        let (hex_neg, dec_neg, _, _) = calc.programmer_radix_strings();
        assert_eq!(hex_neg, "FF");
        assert_eq!(dec_neg, "-1");
    }

    #[test]
    fn scientific_hyp_second_fn_yroot_parens_and_expr_display() {
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::Scientific);

        // HYP + 2nd dynamic button labels.
        calc.command(IDC_HYP);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SIN), Some("sinh"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_COS), Some("cosh"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_TAN), Some("tanh"));
        calc.command(IDC_SECOND_FN);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SIN), Some("asinh"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_COS), Some("acosh"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_TAN), Some("atanh"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_LOG), Some("10^x"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_LN), Some("e^x"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_PI), Some("2pi"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_PWR), Some("yroot"));

        // 27 yroot 3 = 3.
        calc.command(IDC_HYP); // turn off hyp
        calc.command(IDC_2);
        calc.command(IDC_7);
        calc.command(IDC_PWR);
        calc.command(IDC_3);
        calc.command(IDC_EQU);
        assert!((calc.engine.current_value() - 3.0).abs() < 1e-9);
        assert_eq!(calc.display_text(), "3");

        // Parentheses depth label on '('.
        calc.command(IDC_CLEAR);
        calc.command(IDC_OPENP);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_OPENP), Some("( 1"));
        calc.command(IDC_OPENP);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_OPENP), Some("( 2"));
        calc.command(IDC_5);
        calc.command(IDC_CLOSEP);
        calc.command(IDC_CLOSEP);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_OPENP), Some("("));

        // Expression display updated by unary scientific ops.
        calc.command(IDC_CLEAR);
        calc.command(IDC_5);
        calc.command(IDC_FAC);
        assert_eq!(calc.display_text(), "120");
        assert_eq!(calc.tree.get_dlg_item_text(IDC_EXPR_DISPLAY), Some("fact(5)"));
    }

    #[test]
    fn date_calc_iso_parsing_weekday_submode_enabling_and_reset() {
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::DateCalculation);
        assert_eq!(SimpleDate::parse_iso("2024-02-29"), Some(SimpleDate::new(2024, 2, 29)));
        assert_eq!(SimpleDate::parse_iso("2023-02-29"), None);
        assert_eq!(SimpleDate::parse_iso("bad-date"), None);

        let d = SimpleDate::new(2026, 12, 14);
        assert_eq!(d.weekday_name(), "Monday");
        assert_eq!(d.format_long(), "Monday, December 14, 2026");

        // Difference submode enables To date controls and disables Add/Subtract controls.
        assert!(calc.tree.children.iter().find(|c| c.control_id == IDC_DATE_TO).unwrap().enabled);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_DATE_OP_ADD).unwrap().enabled);

        assert!(calc.set_date_from_str("2026-01-01"));
        assert!(calc.set_date_to_str("2026-01-15"));
        assert_eq!(calc.display_text(), "2 weeks");

        // Switch to Add/Subtract submode: To controls disabled, Add/Subtract enabled.
        calc.command(IDC_DATE_SUBMODE);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_DATE_TO).unwrap().enabled);
        assert!(calc.tree.children.iter().find(|c| c.control_id == IDC_DATE_OP_ADD).unwrap().enabled);

        calc.set_date_offsets(0, 1, 5);
        assert_eq!(calc.display_text(), "2026-02-06");
        let long_info = calc.tree.get_dlg_item_text(IDC_DATE_TOTAL_DAYS).unwrap();
        assert!(long_info.contains("Friday, February 6, 2026"));

        // Clicking offset label resets offsets to 0.
        calc.command(IDC_DATE_OFFSET_LABEL);
        assert_eq!(calc.display_text(), "2026-01-01");
    }

    #[test]
    fn converter_bidirectional_editing_prev_units_and_temp_third_scale() {
        // Unit prev() wraps around cleanly.
        assert_eq!(CurrencyUnit::Usd.prev(), CurrencyUnit::Cny);
        assert_eq!(LengthUnit::Nanometers.prev(), LengthUnit::NauticalMiles);
        assert_eq!(TemperatureUnit::Celsius.prev(), TemperatureUnit::Kelvin);

        // Temperature converter shows third scale equivalent and supports bottom-field editing.
        let mut calc = Win10UwpCalcRecomp::with_mode(UwpCalcMode::Temperature);
        calc.set_temperature_units(TemperatureUnit::Celsius, TemperatureUnit::Fahrenheit);
        calc.command(IDC_1);
        calc.command(IDC_0);
        calc.command(IDC_0);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_CONV_OUTPUT), Some("212"));
        assert_eq!(
            calc.tree.get_dlg_item_text(IDC_CONV_INFO),
            Some("About 373.15 Kelvin")
        );

        // Click bottom output field (Fahrenheit) and enter 32 F -> 0 C on top!
        calc.command(IDC_CONV_OUTPUT);
        assert!(calc.conv_edit_bottom);
        calc.command(IDC_CE);
        calc.command(IDC_3);
        calc.command(IDC_2);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_CONV_OUTPUT), Some("32"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_CONV_INPUT), Some("0"));
        assert!((calc.converter_output_value() - 0.0).abs() < 1e-9);

        // Click top input field back to resume top-down editing.
        calc.command(IDC_CONV_INPUT);
        assert!(!calc.conv_edit_bottom);
    }

    #[test]
    fn keyboard_char_typing_across_modes() {
        let mut calc = Win10UwpCalcRecomp::new();
        for ch in "12+34=".chars() {
            assert!(calc.handle_char(ch));
        }
        assert_eq!(calc.display_text(), "46");

        // Programmer HEX typing via keyboard.
        calc.set_mode(UwpCalcMode::Programmer);
        calc.command(IDC_PROG_HEX_ROW);
        for ch in "ff".chars() {
            assert!(calc.handle_char(ch));
        }
        let (hex, dec, _, _) = calc.programmer_radix_strings();
        assert_eq!(hex, "FF");
        assert_eq!(dec, "255");

        // Converter typing via keyboard.
        calc.set_mode(UwpCalcMode::Length);
        calc.set_length_units(LengthUnit::Kilometers, LengthUnit::Meters);
        for ch in "2.5".chars() {
            assert!(calc.handle_char(ch));
        }
        assert_eq!(calc.display_text(), "2500");
    }

    #[test]
    fn uwp_calc_host_truetype_readout_and_fluent_chrome() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::RefCell;

        #[derive(Clone)]
        struct DrawCall {
            x: i32,
            y: i32,
            text: String,
            style: TextStyle,
            max_x: i32,
        }

        thread_local! {
            static CALLS: RefCell<Vec<DrawCall>> = const { RefCell::new(Vec::new()) };
        }

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            style: TextStyle,
            max_x: i32,
        ) {
            CALLS.with(|c| {
                c.borrow_mut().push(DrawCall {
                    x,
                    y,
                    text: text.to_string(),
                    style,
                    max_x,
                });
            });
            // Paint a small smooth marker inside the glyph box so RGBA32 pixels reflect host draws.
            let h = (buf.len() / (stride_px.max(1) * 4)) as i32;
            let glyph_h = (style.size_px.round() as i32).clamp(6, 48);
            let glyph_w = ((text.chars().count() as f32) * style.size_px * 0.55).round() as i32;
            let x0 = x.max(0);
            let x1 = (x + glyph_w.max(2)).min(max_x).min(stride_px as i32);
            let y0 = y.max(0);
            let y1 = (y + glyph_h).min(h);
            for py in y0..y1 {
                let row = (py as usize) * stride_px * 4;
                for px in x0..x1 {
                    let idx = row + (px as usize) * 4;
                    if idx + 3 < buf.len() {
                        buf[idx..idx + 4].copy_from_slice(&rgba);
                    }
                }
            }
        }

        fn mock_measure(text: &str, style: TextStyle) -> i32 {
            ((text.chars().count() as f32) * style.size_px * 0.55).round() as i32
        }

        for era in [ThemeEra::Win10Fluent, ThemeEra::Win11WinUi3] {
            let mut calc = Win10UwpCalcRecomp::with_mode_and_theme(UwpCalcMode::Standard, era);
            for ch in "12+34".chars() {
                assert!(calc.handle_char(ch));
            }
            let disp_rect = calc
                .tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_RESULT_DISPLAY)
                .unwrap()
                .rect;
            let eq_rect = calc
                .tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_EQU)
                .unwrap()
                .rect;

            CALLS.with(|c| c.borrow_mut().clear());
            let (w, _h, buf) = {
                let _guard = install_host_text_renderer(mock_draw, mock_measure);
                calc.render_rgba32()
            };

            let recorded = CALLS.with(|c| c.borrow().clone());
            assert!(!recorded.is_empty(), "host TrueType renderer must be invoked");

            // Main readout "34" must be drawn with tall (>= 28px) bold TrueType glyphs,
            // right-aligned cleanly inside IDC_RESULT_DISPLAY without clipping.
            let readout = recorded
                .iter()
                .find(|c| c.text == "34" && c.y >= disp_rect.y && c.y < disp_rect.y + disp_rect.h)
                .expect("main readout digits must be rendered via host draw_text_rgba32");
            assert!(
                readout.style.bold && readout.style.size_px >= 28.0,
                "main readout must use tall bold TrueType (>= 28px), got {:?}",
                readout.style
            );
            let readout_w = mock_measure(&readout.text, readout.style);
            assert!(
                readout.x >= disp_rect.x && readout.x + readout_w <= readout.max_x,
                "main readout must stay inside display bounds with zero clipping"
            );

            let expr_text = calc
                .tree
                .get_dlg_item_text(IDC_EXPR_DISPLAY)
                .unwrap_or("")
                .to_string();
            assert!(
                expr_text.contains("12") && expr_text.contains('+'),
                "expression history line should show pending expression, got {:?}",
                expr_text
            );
            assert!(
                recorded.iter().any(|c| c.text == expr_text),
                "missing host TrueType draw_text_rgba32 call for expression history {:?} in {:?}",
                expr_text,
                era
            );

            // Header, memory bar, and all standard keypad labels must flow through draw_text_rgba32.
            let expected_labels = [
                "Standard",
                "MC",
                "MR",
                "M+",
                "M-",
                "MS",
                "M^",
                "%",
                "CE",
                "C",
                "<-",
                "1/x",
                "x^2",
                "sqrt",
                "/",
                "*",
                "-",
                "+",
                "=",
                "+/-",
                ".",
                "0",
                "1",
                "2",
                "3",
                "4",
                "5",
                "6",
                "7",
                "8",
                "9",
            ];
            for lbl in expected_labels {
                assert!(
                    recorded.iter().any(|c| c.text == lbl),
                    "missing host TrueType draw_text_rgba32 call for label {:?} in {:?}",
                    lbl,
                    era
                );
            }

            // '=' button must have the #0067C0 Fluent accent background.
            let sample_x = (eq_rect.x + 2) as usize;
            let sample_y = (eq_rect.y + 2) as usize;
            let idx = (sample_y * (w as usize) + sample_x) * 4;
            assert_eq!(
                &buf[idx..idx + 4],
                &[0x00, 0x67, 0xC0, 0xFF],
                "'=' button must use #0067C0 Fluent accent fill in {:?}",
                era
            );

            // Long digit sequence must step down dynamically from 42px so it never clips.
            calc.command(IDC_CLEAR);
            for ch in "123456789012345".chars() {
                assert!(calc.handle_char(ch));
            }
            CALLS.with(|c| c.borrow_mut().clear());
            {
                let _guard = install_host_text_renderer(mock_draw, mock_measure);
                let _ = calc.render_rgba32();
            }
            let long_calls = CALLS.with(|c| c.borrow().clone());
            let long_readout = long_calls
                .iter()
                .find(|c| {
                    c.text == "123456789012345"
                        && c.y >= disp_rect.y
                        && c.y < disp_rect.y + disp_rect.h
                })
                .expect("long readout must be rendered via host draw_text_rgba32");
            assert!(
                long_readout.style.size_px < 42.0,
                "long readout should dynamically shrink below 42px, got {}",
                long_readout.style.size_px
            );
            let long_w = mock_measure(&long_readout.text, long_readout.style);
            assert!(
                long_readout.x >= disp_rect.x && long_readout.x + long_w <= long_readout.max_x,
                "long readout must not clip horizontally"
            );
        }
    }

    #[test]
    fn uwp_calc_typing_12_plus_34_updates_readout_and_rgba32_pixels() {
        let mut calc = Win10UwpCalcRecomp::with_mode_and_theme(
            UwpCalcMode::Standard,
            ThemeEra::Win11WinUi3,
        );
        let disp_rect = calc
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_RESULT_DISPLAY)
            .unwrap()
            .rect;

        let (w, _h, before) = calc.render_rgba32();
        for ch in "12+34=".chars() {
            assert!(calc.handle_char(ch));
        }
        assert_eq!(calc.display_text(), "46");
        let (w2, _h2, after) = calc.render_rgba32();
        assert_eq!(w, w2);
        assert_eq!(before.len(), after.len());

        // Count changed pixels inside IDC_RESULT_DISPLAY.
        let mut changed_in_display = 0usize;
        for y in disp_rect.y..(disp_rect.y + disp_rect.h) {
            for x in disp_rect.x..(disp_rect.x + disp_rect.w) {
                let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                if before[idx..idx + 4] != after[idx..idx + 4] {
                    changed_in_display += 1;
                }
            }
        }
        assert!(
            changed_in_display > 40,
            "typing 12+34= must produce measurable RGBA32 pixel diffs in readout, got {changed_in_display}"
        );
    }

    #[test]
    fn uwp_calc_history_toggle_repeated_equals_memory_numpad_divzero_and_hover_press() {
        let mut calc = Win10UwpCalcRecomp::with_mode_and_theme(
            UwpCalcMode::Standard,
            ThemeEra::Win11WinUi3,
        );

        // 1. Numpad + operator input and repeated '=' evaluation with clean deduplicated history.
        assert!(calc.handle_key_down(0x65, false, false)); // VK_NUMPAD5
        assert!(calc.handle_key_down(0x6B, false, false)); // VK_ADD
        assert!(calc.handle_key_down(0x63, false, false)); // VK_NUMPAD3
        assert!(calc.handle_key_down(0x0D, false, false)); // VK_RETURN -> 8
        assert_eq!(calc.display_text(), "8");
        assert_eq!(calc.history().len(), 1);
        assert_eq!(calc.history()[0].expression, "5 + 3 =");
        assert_eq!(calc.history()[0].result_text, "8");

        // Repeated '=' -> 11, then 14, with accurate repeat expression.
        assert!(calc.handle_key_down(0x0D, false, false));
        assert_eq!(calc.display_text(), "11");
        assert_eq!(calc.history()[0].expression, "8 + 3 =");
        assert_eq!(calc.history()[0].result_text, "11");

        assert!(calc.handle_key_down(0x0D, false, false));
        assert_eq!(calc.display_text(), "14");
        assert_eq!(calc.history()[0].expression, "11 + 3 =");
        assert_eq!(calc.history()[0].result_text, "14");

        // History toggle button opens/closes flyout and clicking entry recalls value.
        assert!(!calc.side_panel_open);
        assert!(calc.command(IDC_HISTORY_TOGGLE));
        assert!(calc.side_panel_open);
        assert_eq!(calc.side_panel_tab, SidePanelTab::History);
        let side_list = calc
            .side_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SIDE_LIST)
            .unwrap();
        assert!(side_list.text.contains("11 + 3 = 14"));
        assert!(!side_list.text.contains("14 14"));

        // Click row 2 ("5 + 3 = 8") to recall 8 and close flyout.
        let (ox, oy) = calc.side_origin_px();
        let row2_x = ox + side_list.rect.x + 12;
        let row2_y = oy + side_list.rect.y + 4 + 2 * 16 + 4;
        assert_eq!(calc.mouse_move(row2_x, row2_y), Some(IDC_SIDE_LIST));
        assert_eq!(calc.hovered_side_row, Some(2));
        assert_eq!(calc.click_at(row2_x, row2_y), Some(IDC_SIDE_LIST));
        assert!(!calc.side_panel_open);
        assert_eq!(calc.display_text(), "8");

        // Toggle open then toggle closed via IDC_HISTORY_TOGGLE.
        assert!(calc.command(IDC_HISTORY_TOGGLE));
        assert!(calc.side_panel_open);
        assert!(calc.command(IDC_HISTORY_TOGGLE));
        assert!(!calc.side_panel_open);

        // 2. Memory ops (MS, M+, M-, MR, MC) + Memory flyout + enabled state.
        let mc_enabled = |c: &Win10UwpCalcRecomp| {
            c.tree.children.iter().find(|h| h.control_id == IDC_MC).unwrap().enabled
        };
        assert!(!mc_enabled(&calc));
        assert!(calc.command(IDC_MS)); // [8]
        assert!(mc_enabled(&calc));
        assert!(calc.command(IDC_CLEAR));
        assert!(calc.handle_key_down(0x62, false, false)); // 2
        assert!(calc.command(IDC_MPLUS)); // [10]
        assert!(calc.command(IDC_CLEAR));
        assert!(calc.handle_key_down(0x64, false, false)); // 4
        assert!(calc.command(IDC_MMINUS)); // [6]
        assert!(calc.command(IDC_MEM_FLYOUT));
        assert!(calc.side_panel_open);
        assert_eq!(calc.side_panel_tab, SidePanelTab::Memory);
        assert!(calc.command(IDC_MEM_FLYOUT));
        assert!(!calc.side_panel_open);
        assert!(calc.command(IDC_CLEAR));
        assert!(calc.command(IDC_MR));
        assert_eq!(calc.display_text(), "6");
        assert!(calc.command(IDC_MC));
        assert!(!mc_enabled(&calc));

        // 3. Divide by zero error handling and recovery, plus memory guard during error.
        assert!(calc.command(IDC_CLEAR));
        assert!(calc.handle_key_down(0x69, false, false)); // 9
        assert!(calc.handle_key_down(0x6F, false, false)); // VK_DIVIDE
        assert!(calc.handle_key_down(0x60, false, false)); // 0
        assert!(calc.handle_key_down(0x0D, false, false)); // =
        assert_eq!(calc.display_text(), "Cannot divide by zero.");
        assert!(calc.command(IDC_MS)); // ignored in error state
        assert!(calc.memory_slots().is_empty());
        // Typing a digit clears error cleanly and starts a fresh number.
        assert!(calc.handle_key_down(0x67, false, false)); // 7
        assert_eq!(calc.display_text(), "7");

        // 4. Button hover and pressed visual feedback produce distinct RGBA32 pixels.
        let eq_rect = calc
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_EQU)
            .unwrap()
            .rect;
        let eq_cx = eq_rect.x + eq_rect.w / 2;
        let eq_cy = eq_rect.y + eq_rect.h / 2;
        let (_, _, normal_px) = calc.render_rgba32();
        assert_eq!(calc.mouse_move(eq_cx, eq_cy), Some(IDC_EQU));
        let (_, _, hover_px) = calc.render_rgba32();
        assert_eq!(calc.mouse_down(eq_cx, eq_cy), Some(IDC_EQU));
        let (_, _, press_px) = calc.render_rgba32();
        assert_ne!(normal_px, hover_px, "hover must change button pixels");
        assert_ne!(hover_px, press_px, "pressed must change button pixels");
        assert_eq!(calc.mouse_up(eq_cx, eq_cy), Some(IDC_EQU));

        // 5. Hamburger navigation switches to Scientific and Programmer cleanly.
        assert!(calc.command(IDC_NAV_TOGGLE));
        assert!(calc.nav_pane_open);
        assert!(calc.command(IDC_NAV_SCIENTIFIC));
        assert_eq!(calc.mode(), UwpCalcMode::Scientific);
        assert!(!calc.nav_pane_open);
        assert!(calc.command(IDC_NAV_TOGGLE));
        assert!(calc.command(IDC_NAV_PROGRAMMER));
        assert_eq!(calc.mode(), UwpCalcMode::Programmer);
        assert!(!calc.nav_pane_open);
    }
}
