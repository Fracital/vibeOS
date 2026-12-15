//! Reassembled Windows 7 Calculator (`win7-calc_win7/calc.exe`).
//!
//! Dialog resource IDs (`0x2c7`, `0x2c8`, `0x2d0`, `0x2d5`, `0x2da`, `0x2df`, `0x2e4`),
//! display control IDs (`0x96` = 150 result, `0x191` = 401 expression/history),
//! view menu radio IDs (`0x130..0x133` = 304..307, `0x12f` = 303, `0x3cd..0x3d3`),
//! and mode radio button IDs (`0x139..0x143` = 313..323) are extracted directly from
//! `/tmp/recomp-pe/win7-calc_win7/calc.exe` (which uses MUI-split localized templates).

#![forbid(unsafe_code)]

use crate::ported::calc::ui::{fit_button_style, text_height_px};
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};
use super::{AngleMode, BinaryOp, CalcEngine, Radix, WordWidth};

/// Windows 7 Calculator view modes (`View` menu radio group `0x130..0x133`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win7CalcMode {
    Standard,
    Scientific,
    Programmer,
    Statistics,
}

/// Windows 7 Calculator worksheet pane (`View` menu `0x3cd..0x3cf`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win7CalcWorksheet {
    Basic,
    UnitConversion,
    DateCalculation,
}

// Authentic Win7 calc.exe dialog resource IDs (verified from CreateDialogParamW calls).
pub const IDD_DISPLAY: u32 = 711; // 0x2c7
pub const IDD_LAYOUT_METRICS: u32 = 712; // 0x2c8
pub const IDD_HISTORY: u32 = 720; // 0x2d0
pub const IDD_STANDARD: u32 = 725; // 0x2d5
pub const IDD_PROGRAMMER: u32 = 730; // 0x2da
pub const IDD_SCIENTIFIC: u32 = 735; // 0x2df
pub const IDD_STATISTICS: u32 = 740; // 0x2e4
pub const IDD_UNIT_CONVERSION: u32 = 4001; // 0xfa1
pub const IDD_DATE_CALCULATION: u32 = 4002; // 0xfa2

// Authentic Win7 calc.exe display and history control IDs.
pub const IDC_RESULT_DISPLAY: u32 = 150; // 0x96
pub const IDC_MEM_INDICATOR: u32 = 151;
pub const IDC_EXPR_DISPLAY: u32 = 401; // 0x191
pub const IDC_HISTORY_LIST: u32 = 406;

// Authentic Win7 calc.exe keypad command IDs.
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
pub const IDC_CUB: u32 = 112;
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
pub const IDC_INV: u32 = 146;
pub const IDC_HYP: u32 = 147;
pub const IDC_INT: u32 = 148;

// Statistics mode controls.
pub const IDC_STAT_ADD: u32 = 160;
pub const IDC_STAT_AVE: u32 = 161;
pub const IDC_STAT_SUM: u32 = 162;
pub const IDC_STAT_STDDEV: u32 = 163;
pub const IDC_STAT_CAD: u32 = 164;

// Authentic Win7 calc.exe menu command IDs (verified from CheckMenuRadioItem / CheckMenuItem).
pub const IDM_EDIT_COPY: u32 = 300;
pub const IDM_EDIT_PASTE: u32 = 301;
pub const IDM_HELP_ABOUT: u32 = 302;
pub const IDM_VIEW_DIGIT_GROUPING: u32 = 303; // 0x12f
pub const IDM_VIEW_SCIENTIFIC: u32 = 304; // 0x130
pub const IDM_VIEW_STANDARD: u32 = 305; // 0x131
pub const IDM_VIEW_PROGRAMMER: u32 = 306; // 0x132
pub const IDM_VIEW_STATISTICS: u32 = 307; // 0x133
pub const IDM_HELP_TOPICS: u32 = 310;
pub const IDM_VIEW_HISTORY: u32 = 405;
pub const IDM_VIEW_BASIC: u32 = 973; // 0x3cd
pub const IDM_VIEW_UNIT_CONV: u32 = 974; // 0x3ce
pub const IDM_VIEW_DATE_CALC: u32 = 975; // 0x3cf

// Authentic Win7 Programmer/Scientific radio button IDs (verified from CheckRadioButton).
pub const IDC_RADIX_HEX: u32 = 313; // 0x139
pub const IDC_RADIX_DEC: u32 = 314; // 0x13a
pub const IDC_RADIX_OCT: u32 = 315; // 0x13b
pub const IDC_RADIX_BIN: u32 = 316; // 0x13c
pub const IDC_WIDTH_QWORD: u32 = 317; // 0x13d
pub const IDC_WIDTH_DWORD: u32 = 318; // 0x13e
pub const IDC_WIDTH_WORD: u32 = 319; // 0x13f
pub const IDC_WIDTH_BYTE: u32 = 320; // 0x140
pub const IDC_ANGLE_DEG: u32 = 321; // 0x141
pub const IDC_ANGLE_RAD: u32 = 322; // 0x142
pub const IDC_ANGLE_GRAD: u32 = 323; // 0x143

const WS_VISIBLE_BTN: u32 = 0x5000_0000;
const WS_VISIBLE_RADIO: u32 = 0x5001_0004;
const WS_VISIBLE_CHECK: u32 = 0x5001_0003;
const WS_VISIBLE_EDIT: u32 = 0x5081_0802;
const WS_VISIBLE_STATIC: u32 = 0x5002_0002;
const WS_VISIBLE_LISTBOX: u32 = 0x50A0_0001;

const DIALOG_725_STANDARD_CONTROLS: &[RecompControlSpec] = &[
    // Display strip: expression history (401), result (150), memory indicator (151).
    RecompControlSpec { id: IDC_EXPR_DISPLAY, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 4, cx: 118, cy: 10 },
    RecompControlSpec { id: IDC_RESULT_DISPLAY, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 14, cx: 118, cy: 18 },
    RecompControlSpec { id: IDC_MEM_INDICATOR, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 8, y: 18, cx: 10, cy: 10 },
    // Row 0: MC MR MS M+ M-
    RecompControlSpec { id: IDC_MC, class_name: "BUTTON", text: "MC", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MR, class_name: "BUTTON", text: "MR", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MS, class_name: "BUTTON", text: "MS", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MPLUS, class_name: "BUTTON", text: "M+", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MMINUS, class_name: "BUTTON", text: "M-", style: WS_VISIBLE_BTN, ex_style: 0, x: 102, y: 36, cx: 22, cy: 16 },
    // Row 1: <- CE C +/- sqrt
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CLEAR, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SQRT, class_name: "BUTTON", text: "sqrt", style: WS_VISIBLE_BTN, ex_style: 0, x: 102, y: 54, cx: 22, cy: 16 },
    // Row 2: 7 8 9 / %
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_DIV, class_name: "BUTTON", text: "/", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_PERCENT, class_name: "BUTTON", text: "%", style: WS_VISIBLE_BTN, ex_style: 0, x: 102, y: 72, cx: 22, cy: 16 },
    // Row 3: 4 5 6 * 1/x
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MUL, class_name: "BUTTON", text: "*", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_REC, class_name: "BUTTON", text: "1/x", style: WS_VISIBLE_BTN, ex_style: 0, x: 102, y: 90, cx: 22, cy: 16 },
    // Row 4: 1 2 3 - = (tall)
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SUB, class_name: "BUTTON", text: "-", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_EQU, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 102, y: 108, cx: 22, cy: 34 },
    // Row 5: 0 (wide) . +
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 126, cx: 46, cy: 16 },
    RecompControlSpec { id: IDC_DECIMAL, class_name: "BUTTON", text: ".", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 126, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_ADD, class_name: "BUTTON", text: "+", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 126, cx: 22, cy: 16 },
];

pub const DIALOG_725_STANDARD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STANDARD,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x10CA_0040,
    ex_style: 0x0004_0000,
    x: 0,
    y: 0,
    cx: 130,
    cy: 148,
    controls: DIALOG_725_STANDARD_CONTROLS,
};

const DIALOG_735_SCIENTIFIC_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_EXPR_DISPLAY, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 4, cx: 244, cy: 10 },
    RecompControlSpec { id: IDC_RESULT_DISPLAY, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 14, cx: 244, cy: 18 },
    RecompControlSpec { id: IDC_MEM_INDICATOR, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 8, y: 18, cx: 10, cy: 10 },
    // Angle radio group (0x141..0x143)
    RecompControlSpec { id: IDC_ANGLE_DEG, class_name: "BUTTON", text: "Degrees", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 36, cx: 38, cy: 14 },
    RecompControlSpec { id: IDC_ANGLE_RAD, class_name: "BUTTON", text: "Radians", style: WS_VISIBLE_RADIO, ex_style: 0, x: 46, y: 36, cx: 38, cy: 14 },
    RecompControlSpec { id: IDC_ANGLE_GRAD, class_name: "BUTTON", text: "Grads", style: WS_VISIBLE_RADIO, ex_style: 0, x: 86, y: 36, cx: 36, cy: 14 },
    // Scientific keypad left bank
    RecompControlSpec { id: IDC_INV, class_name: "BUTTON", text: "Inv", style: WS_VISIBLE_CHECK, ex_style: 0, x: 6, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_LN, class_name: "BUTTON", text: "ln", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_OPENP, class_name: "BUTTON", text: "(", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CLOSEP, class_name: "BUTTON", text: ")", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_FE, class_name: "BUTTON", text: "F-E", style: WS_VISIBLE_BTN, ex_style: 0, x: 102, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_INT, class_name: "BUTTON", text: "Int", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SIN, class_name: "BUTTON", text: "sin", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SQR, class_name: "BUTTON", text: "x^2", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_FAC, class_name: "BUTTON", text: "n!", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_HYP, class_name: "BUTTON", text: "Hyp", style: WS_VISIBLE_CHECK, ex_style: 0, x: 102, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_COS, class_name: "BUTTON", text: "cos", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_PWR, class_name: "BUTTON", text: "x^y", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_LOG, class_name: "BUTTON", text: "log", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_PI, class_name: "BUTTON", text: "pi", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_TAN, class_name: "BUTTON", text: "tan", style: WS_VISIBLE_BTN, ex_style: 0, x: 30, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CUB, class_name: "BUTTON", text: "x^3", style: WS_VISIBLE_BTN, ex_style: 0, x: 54, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MOD, class_name: "BUTTON", text: "Mod", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 108, cx: 22, cy: 16 },
    // Right bank: standard keypad shifted by +126 DLU
    RecompControlSpec { id: IDC_MC, class_name: "BUTTON", text: "MC", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MR, class_name: "BUTTON", text: "MR", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MS, class_name: "BUTTON", text: "MS", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MPLUS, class_name: "BUTTON", text: "M+", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MMINUS, class_name: "BUTTON", text: "M-", style: WS_VISIBLE_BTN, ex_style: 0, x: 228, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CLEAR, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SQRT, class_name: "BUTTON", text: "sqrt", style: WS_VISIBLE_BTN, ex_style: 0, x: 228, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_DIV, class_name: "BUTTON", text: "/", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_PERCENT, class_name: "BUTTON", text: "%", style: WS_VISIBLE_BTN, ex_style: 0, x: 228, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MUL, class_name: "BUTTON", text: "*", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_REC, class_name: "BUTTON", text: "1/x", style: WS_VISIBLE_BTN, ex_style: 0, x: 228, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SUB, class_name: "BUTTON", text: "-", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_EQU, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 228, y: 108, cx: 22, cy: 34 },
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 126, cx: 46, cy: 16 },
    RecompControlSpec { id: IDC_DECIMAL, class_name: "BUTTON", text: ".", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 126, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_ADD, class_name: "BUTTON", text: "+", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 126, cx: 22, cy: 16 },
];

pub const DIALOG_735_SCIENTIFIC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SCIENTIFIC,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x10CA_0040,
    ex_style: 0x0004_0000,
    x: 0,
    y: 0,
    cx: 256,
    cy: 148,
    controls: DIALOG_735_SCIENTIFIC_CONTROLS,
};

const DIALOG_730_PROGRAMMER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_EXPR_DISPLAY, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 4, cx: 244, cy: 10 },
    RecompControlSpec { id: IDC_RESULT_DISPLAY, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 14, cx: 244, cy: 18 },
    RecompControlSpec { id: IDC_MEM_INDICATOR, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 8, y: 18, cx: 10, cy: 10 },
    // Radix radio group (0x139..0x13c)
    RecompControlSpec { id: IDC_RADIX_HEX, class_name: "BUTTON", text: "Hex", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 36, cx: 34, cy: 12 },
    RecompControlSpec { id: IDC_RADIX_DEC, class_name: "BUTTON", text: "Dec", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 50, cx: 34, cy: 12 },
    RecompControlSpec { id: IDC_RADIX_OCT, class_name: "BUTTON", text: "Oct", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 64, cx: 34, cy: 12 },
    RecompControlSpec { id: IDC_RADIX_BIN, class_name: "BUTTON", text: "Bin", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 78, cx: 34, cy: 12 },
    // Word width radio group (0x13d..0x140)
    RecompControlSpec { id: IDC_WIDTH_QWORD, class_name: "BUTTON", text: "Qword", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 94, cx: 34, cy: 12 },
    RecompControlSpec { id: IDC_WIDTH_DWORD, class_name: "BUTTON", text: "Dword", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 108, cx: 34, cy: 12 },
    RecompControlSpec { id: IDC_WIDTH_WORD, class_name: "BUTTON", text: "Word", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 122, cx: 34, cy: 12 },
    RecompControlSpec { id: IDC_WIDTH_BYTE, class_name: "BUTTON", text: "Byte", style: WS_VISIBLE_RADIO, ex_style: 0, x: 6, y: 136, cx: 34, cy: 12 },
    // Bitwise and Hex buttons
    RecompControlSpec { id: IDC_MOD, class_name: "BUTTON", text: "Mod", style: WS_VISIBLE_BTN, ex_style: 0, x: 46, y: 36, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_OR, class_name: "BUTTON", text: "Or", style: WS_VISIBLE_BTN, ex_style: 0, x: 72, y: 36, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_XOR, class_name: "BUTTON", text: "Xor", style: WS_VISIBLE_BTN, ex_style: 0, x: 98, y: 36, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_LSH, class_name: "BUTTON", text: "Lsh", style: WS_VISIBLE_BTN, ex_style: 0, x: 46, y: 54, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_RSH, class_name: "BUTTON", text: "Rsh", style: WS_VISIBLE_BTN, ex_style: 0, x: 72, y: 54, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_NOT, class_name: "BUTTON", text: "Not", style: WS_VISIBLE_BTN, ex_style: 0, x: 98, y: 54, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_AND, class_name: "BUTTON", text: "And", style: WS_VISIBLE_BTN, ex_style: 0, x: 46, y: 72, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_A, class_name: "BUTTON", text: "A", style: WS_VISIBLE_BTN, ex_style: 0, x: 98, y: 72, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_B, class_name: "BUTTON", text: "B", style: WS_VISIBLE_BTN, ex_style: 0, x: 98, y: 90, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_C, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 98, y: 108, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_D, class_name: "BUTTON", text: "D", style: WS_VISIBLE_BTN, ex_style: 0, x: 98, y: 126, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_E, class_name: "BUTTON", text: "E", style: WS_VISIBLE_BTN, ex_style: 0, x: 72, y: 108, cx: 24, cy: 16 },
    RecompControlSpec { id: IDC_F, class_name: "BUTTON", text: "F", style: WS_VISIBLE_BTN, ex_style: 0, x: 72, y: 126, cx: 24, cy: 16 },
    // Standard right bank
    RecompControlSpec { id: IDC_MC, class_name: "BUTTON", text: "MC", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MR, class_name: "BUTTON", text: "MR", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MS, class_name: "BUTTON", text: "MS", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MPLUS, class_name: "BUTTON", text: "M+", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MMINUS, class_name: "BUTTON", text: "M-", style: WS_VISIBLE_BTN, ex_style: 0, x: 228, y: 36, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_CLEAR, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 54, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_DIV, class_name: "BUTTON", text: "/", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 72, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_MUL, class_name: "BUTTON", text: "*", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 90, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 156, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 180, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_SUB, class_name: "BUTTON", text: "-", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_EQU, class_name: "BUTTON", text: "=", style: WS_VISIBLE_BTN, ex_style: 0, x: 228, y: 108, cx: 22, cy: 34 },
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 132, y: 126, cx: 46, cy: 16 },
    RecompControlSpec { id: IDC_ADD, class_name: "BUTTON", text: "+", style: WS_VISIBLE_BTN, ex_style: 0, x: 204, y: 126, cx: 22, cy: 16 },
];

pub const DIALOG_730_PROGRAMMER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROGRAMMER,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x10CA_0040,
    ex_style: 0x0004_0000,
    x: 0,
    y: 0,
    cx: 256,
    cy: 154,
    controls: DIALOG_730_PROGRAMMER_CONTROLS,
};

const DIALOG_740_STATISTICS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_EXPR_DISPLAY, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 6, y: 4, cx: 148, cy: 10 },
    RecompControlSpec { id: IDC_RESULT_DISPLAY, class_name: "EDIT", text: "0", style: WS_VISIBLE_EDIT, ex_style: 0, x: 6, y: 14, cx: 148, cy: 18 },
    RecompControlSpec { id: IDC_MEM_INDICATOR, class_name: "STATIC", text: "", style: WS_VISIBLE_STATIC, ex_style: 0, x: 8, y: 18, cx: 10, cy: 10 },
    RecompControlSpec { id: IDC_STAT_ADD, class_name: "BUTTON", text: "Add", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 36, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_STAT_AVE, class_name: "BUTTON", text: "x-bar", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 36, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_STAT_SUM, class_name: "BUTTON", text: "Sum", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 36, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_STAT_STDDEV, class_name: "BUTTON", text: "sigma", style: WS_VISIBLE_BTN, ex_style: 0, x: 114, y: 36, cx: 40, cy: 16 },
    RecompControlSpec { id: IDC_STAT_CAD, class_name: "BUTTON", text: "CAD", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 54, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_BACKSPACE, class_name: "BUTTON", text: "<-", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 54, cx: 26, cy: 16 },
    RecompControlSpec { id: IDC_CE, class_name: "BUTTON", text: "CE", style: WS_VISIBLE_BTN, ex_style: 0, x: 70, y: 54, cx: 26, cy: 16 },
    RecompControlSpec { id: IDC_CLEAR, class_name: "BUTTON", text: "C", style: WS_VISIBLE_BTN, ex_style: 0, x: 98, y: 54, cx: 26, cy: 16 },
    RecompControlSpec { id: IDC_SIGN, class_name: "BUTTON", text: "+/-", style: WS_VISIBLE_BTN, ex_style: 0, x: 126, y: 54, cx: 28, cy: 16 },
    RecompControlSpec { id: IDC_7, class_name: "BUTTON", text: "7", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 72, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_8, class_name: "BUTTON", text: "8", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 72, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_9, class_name: "BUTTON", text: "9", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 72, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_4, class_name: "BUTTON", text: "4", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 90, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_5, class_name: "BUTTON", text: "5", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 90, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_6, class_name: "BUTTON", text: "6", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 90, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_1, class_name: "BUTTON", text: "1", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 108, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_2, class_name: "BUTTON", text: "2", style: WS_VISIBLE_BTN, ex_style: 0, x: 42, y: 108, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_3, class_name: "BUTTON", text: "3", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 108, cx: 34, cy: 16 },
    RecompControlSpec { id: IDC_0, class_name: "BUTTON", text: "0", style: WS_VISIBLE_BTN, ex_style: 0, x: 6, y: 126, cx: 70, cy: 16 },
    RecompControlSpec { id: IDC_DECIMAL, class_name: "BUTTON", text: ".", style: WS_VISIBLE_BTN, ex_style: 0, x: 78, y: 126, cx: 34, cy: 16 },
];

pub const DIALOG_740_STATISTICS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STATISTICS,
    title: "Calculator",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x10CA_0040,
    ex_style: 0x0004_0000,
    x: 0,
    y: 0,
    cx: 160,
    cy: 148,
    controls: DIALOG_740_STATISTICS_CONTROLS,
};

const DIALOG_720_HISTORY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_HISTORY_LIST, class_name: "LISTBOX", text: "", style: WS_VISIBLE_LISTBOX, ex_style: 0, x: 4, y: 4, cx: 122, cy: 64 },
];

pub const DIALOG_720_HISTORY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_HISTORY,
    title: "History",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x5000_0040,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 130,
    cy: 72,
    controls: DIALOG_720_HISTORY_CONTROLS,
};

pub const ALL_WIN7_DIALOGS: &[&RecompDialogSpec] = &[
    &DIALOG_725_STANDARD,
    &DIALOG_735_SCIENTIFIC,
    &DIALOG_730_PROGRAMMER,
    &DIALOG_740_STATISTICS,
    &DIALOG_720_HISTORY,
];

/// Authentic Windows 7 Calculator menu bar (`View`, `Edit`, `Help`).
pub const MENU_WIN7: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: IDM_VIEW_STANDARD, flags: 0, text: "&Standard\tAlt+1", children: &[] },
            RecompMenuItem { id: IDM_VIEW_SCIENTIFIC, flags: 0, text: "S&cientific\tAlt+2", children: &[] },
            RecompMenuItem { id: IDM_VIEW_PROGRAMMER, flags: 0, text: "&Programmer\tAlt+3", children: &[] },
            RecompMenuItem { id: IDM_VIEW_STATISTICS, flags: 0, text: "St&atistics\tAlt+4", children: &[] },
            RecompMenuItem { id: 0, flags: 0, text: "", children: &[] },
            RecompMenuItem { id: IDM_VIEW_HISTORY, flags: 0, text: "&History\tCtrl+H", children: &[] },
            RecompMenuItem { id: IDM_VIEW_DIGIT_GROUPING, flags: 0, text: "D&igit grouping", children: &[] },
            RecompMenuItem { id: 0, flags: 0, text: "", children: &[] },
            RecompMenuItem { id: IDM_VIEW_BASIC, flags: 0, text: "&Basic\tCtrl+F4", children: &[] },
            RecompMenuItem { id: IDM_VIEW_UNIT_CONV, flags: 0, text: "&Unit conversion\tCtrl+U", children: &[] },
            RecompMenuItem { id: IDM_VIEW_DATE_CALC, flags: 0x0080, text: "&Date calculation\tCtrl+E", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: IDM_EDIT_COPY, flags: 0, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: IDM_EDIT_PASTE, flags: 0x0080, text: "&Paste\tCtrl+V", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: IDM_HELP_TOPICS, flags: 0, text: "&View Help\tF1", children: &[] },
            RecompMenuItem { id: 0, flags: 0, text: "", children: &[] },
            RecompMenuItem { id: IDM_HELP_ABOUT, flags: 0x0080, text: "&About Calculator", children: &[] },
        ],
    },
];

pub const ACCELERATORS_WIN7: &[RecompAccel] = &[
    RecompAccel { virt: 17, key: b'1' as u16, cmd: IDM_VIEW_STANDARD as u16 }, // Alt+1
    RecompAccel { virt: 17, key: b'2' as u16, cmd: IDM_VIEW_SCIENTIFIC as u16 }, // Alt+2
    RecompAccel { virt: 17, key: b'3' as u16, cmd: IDM_VIEW_PROGRAMMER as u16 }, // Alt+3
    RecompAccel { virt: 17, key: b'4' as u16, cmd: IDM_VIEW_STATISTICS as u16 }, // Alt+4
    RecompAccel { virt: 9, key: b'H' as u16, cmd: IDM_VIEW_HISTORY as u16 }, // Ctrl+H
    RecompAccel { virt: 9, key: b'C' as u16, cmd: IDM_EDIT_COPY as u16 }, // Ctrl+C
    RecompAccel { virt: 9, key: b'V' as u16, cmd: IDM_EDIT_PASTE as u16 }, // Ctrl+V
    RecompAccel { virt: 1, key: 0x0D, cmd: IDC_EQU as u16 }, // Enter
    RecompAccel { virt: 1, key: 0x1B, cmd: IDC_CLEAR as u16 }, // Escape
    RecompAccel { virt: 1, key: 0x08, cmd: IDC_BACKSPACE as u16 }, // Backspace
];

/// Live reassembled Windows 7 Calculator (`calc.exe`) instance.
#[derive(Clone, Debug)]
pub struct Win7CalcRecomp {
    pub mode: Win7CalcMode,
    pub worksheet: Win7CalcWorksheet,
    pub tree: RecompDialogTree,
    pub history_tree: Option<RecompDialogTree>,
    pub show_history: bool,
    pub selected_history_index: Option<usize>,
    pub last_clicked_id: Option<u32>,
    pub engine: CalcEngine,
    pub base_hwnd: u32,
    pub base_units: DialogBaseUnits,
    pub clipboard: String,
    pub about_requested: bool,
    pub help_requested: bool,
}

impl Win7CalcRecomp {
    /// Creates a new Windows 7 Calculator in Standard mode (`IDD_STANDARD` = 725).
    pub fn new(base_hwnd: u32) -> Self {
        Self::with_mode(base_hwnd, Win7CalcMode::Standard)
    }

    /// Creates a new Windows 7 Calculator in the requested mode.
    pub fn with_mode(base_hwnd: u32, mode: Win7CalcMode) -> Self {
        let base_units = DialogBaseUnits::SEGOE_UI_9;
        let tree = RecompDialogTree::from_spec(Self::spec_for_mode(mode), base_hwnd, base_units);
        let mut calc = Self {
            mode,
            worksheet: Win7CalcWorksheet::Basic,
            tree,
            history_tree: None,
            show_history: false,
            selected_history_index: None,
            last_clicked_id: None,
            engine: CalcEngine::new(),
            base_hwnd,
            base_units,
            clipboard: String::new(),
            about_requested: false,
            help_requested: false,
        };
        if mode == Win7CalcMode::Statistics {
            calc.engine.history_expr = "C = 0".to_string();
        }
        calc.sync_controls();
        calc
    }

    pub const fn spec_for_mode(mode: Win7CalcMode) -> &'static RecompDialogSpec {
        match mode {
            Win7CalcMode::Standard => &DIALOG_725_STANDARD,
            Win7CalcMode::Scientific => &DIALOG_735_SCIENTIFIC,
            Win7CalcMode::Programmer => &DIALOG_730_PROGRAMMER,
            Win7CalcMode::Statistics => &DIALOG_740_STATISTICS,
        }
    }

    /// Switches between Standard, Scientific, Programmer, and Statistics modes.
    pub fn set_mode(&mut self, mode: Win7CalcMode) {
        if self.mode == mode {
            return;
        }
        let prev_mode = self.mode;
        self.mode = mode;
        if mode != Win7CalcMode::Programmer {
            self.engine.set_radix(Radix::Dec);
        }
        if prev_mode == Win7CalcMode::Statistics && self.engine.history_expr.starts_with("C = ") {
            self.engine.history_expr.clear();
        }
        if mode == Win7CalcMode::Statistics && self.engine.history_expr.is_empty() {
            self.engine.history_expr = format!("C = {}", self.engine.stats_data.len());
        }
        self.last_clicked_id = None;
        self.tree = RecompDialogTree::from_spec(
            Self::spec_for_mode(mode),
            self.base_hwnd,
            self.base_units,
        );
        self.sync_controls();
    }

    /// Toggles the Windows 7 History pane (`IDD_HISTORY` = 720, Ctrl+H).
    pub fn toggle_history(&mut self) {
        self.show_history = !self.show_history;
        if self.show_history {
            self.history_tree = Some(RecompDialogTree::from_spec(
                &DIALOG_720_HISTORY,
                self.base_hwnd + 0x200,
                self.base_units,
            ));
        } else {
            self.history_tree = None;
            self.selected_history_index = None;
        }
        self.sync_controls();
    }

    /// Returns the pixel height occupied by the expanded History pane, or 0 when hidden.
    pub fn history_pane_height(&self) -> i32 {
        if self.show_history {
            self.history_tree
                .as_ref()
                .map(|t| t.client_size.h)
                .unwrap_or(0)
        } else {
            0
        }
    }

    /// Returns the recorded calculation history tape entries.
    pub fn history_entries(&self) -> &[String] {
        &self.engine.history_tape
    }

    /// Clears the calculation history tape and resets history selection.
    pub fn clear_history(&mut self) {
        self.engine.history_tape.clear();
        self.selected_history_index = None;
        self.sync_controls();
    }

    /// Recalls the result of a history tape entry by index into the active display.
    pub fn recall_history_entry(&mut self, index: usize) -> bool {
        let Some(entry) = self.engine.history_tape.get(index).cloned() else {
            return false;
        };
        let rhs_text = entry
            .rsplit_once(" = ")
            .map(|(_, rhs)| rhs.trim())
            .unwrap_or(entry.trim());
        let Some(val) = self.parse_input_value(rhs_text) else {
            return false;
        };
        self.engine.set_value(val);
        self.engine.entering_number = false;
        self.selected_history_index = Some(index);
        self.sync_controls();
        true
    }

    pub fn display_text(&self) -> String {
        self.engine.display_text()
    }

    pub fn expression_text(&self) -> &str {
        &self.engine.history_expr
    }

    /// Dispatches a keyboard character to the matching Calculator button or operator.
    pub fn handle_char(&mut self, ch: char) -> bool {
        let cmd = match ch {
            '0'..='9' => Some(IDC_0 + (ch as u32 - '0' as u32)),
            'a'..='f' => Some(IDC_A + (ch as u32 - 'a' as u32)),
            'A'..='F' => Some(IDC_A + (ch as u32 - 'A' as u32)),
            '.' => Some(IDC_DECIMAL),
            '+' => Some(IDC_ADD),
            '-' => Some(IDC_SUB),
            '*' => Some(IDC_MUL),
            '/' => Some(IDC_DIV),
            '%' => Some(IDC_PERCENT),
            '=' | '\r' | '\n' => Some(IDC_EQU),
            '\x08' => Some(IDC_BACKSPACE),
            '\x1b' => Some(IDC_CLEAR),
            '(' => Some(IDC_OPENP),
            ')' => Some(IDC_CLOSEP),
            '!' => Some(IDC_FAC),
            '^' => Some(IDC_PWR),
            '&' => Some(IDC_AND),
            '|' => Some(IDC_OR),
            '~' => Some(IDC_NOT),
            _ => None,
        };
        if let Some(id) = cmd {
            self.wm_command(id)
        } else {
            false
        }
    }

    /// Dispatches a Win32 accelerator entry from `ACCELERATORS_WIN7`.
    pub fn handle_accel(&mut self, virt: u16, key: u16) -> bool {
        for accel in ACCELERATORS_WIN7 {
            if accel.virt == virt && accel.key == key {
                return self.wm_command(accel.cmd as u32);
            }
        }
        false
    }

    pub fn handle_click(&mut self, x: i32, y: i32) -> Option<u32> {
        let hist_h = self.history_pane_height();
        if self.show_history && y >= 0 && y < hist_h {
            let w = self.tree.client_size.w.max(1);
            // "Clear" link in top-right of history header.
            if y >= 2 && y <= 20 && x >= w - 48 && x <= w - 4 {
                self.clear_history();
                return Some(IDC_HISTORY_LIST);
            }
            // Clicking a tape row recalls that entry's result.
            let list_top = 22;
            let row_h = 16;
            if y >= list_top && y < hist_h - 4 {
                let max_rows = ((hist_h - 4 - list_top) / row_h).max(1) as usize;
                let total = self.engine.history_tape.len();
                let start = total.saturating_sub(max_rows);
                let row = ((y - list_top) / row_h) as usize;
                let idx = start + row;
                if idx < total && self.recall_history_entry(idx) {
                    return Some(IDC_HISTORY_LIST);
                }
            }
            return None;
        }

        let local_y = y - hist_h;
        let id = self.tree.hit_test_control(x, local_y)?;
        if id != u32::MAX && self.wm_command(id) {
            self.last_clicked_id = Some(id);
            Some(id)
        } else {
            None
        }
    }

    fn parse_input_value(&self, text: &str) -> Option<f64> {
        let cleaned = text.replace(',', "");
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            return None;
        }
        match self.engine.radix {
            Radix::Dec => trimmed.parse::<f64>().ok(),
            Radix::Hex | Radix::Oct | Radix::Bin => {
                let raw = u64::from_str_radix(trimmed, self.engine.radix.base()).ok()?;
                let masked = raw & self.engine.word_width.mask();
                Some(masked as i64 as f64)
            }
        }
    }

    fn truncate_dec_word_width(value: f64, width: WordWidth) -> f64 {
        let v = value.trunc() as i64;
        match width {
            WordWidth::Qword => v as f64,
            WordWidth::Dword => (v as i32) as f64,
            WordWidth::Word => (v as i16) as f64,
            WordWidth::Byte => (v as i8) as f64,
        }
    }

    /// Routes `WM_COMMAND(control_id)` through `CalcEngine` and updates Win7 dialog controls.
    pub fn wm_command(&mut self, control_id: u32) -> bool {
        let handled = match control_id {
            IDC_0..=IDC_9 => {
                self.engine.input_digit((control_id - IDC_0) as u8);
                true
            }
            IDC_A..=IDC_F => {
                self.engine.input_digit((10 + (control_id - IDC_A)) as u8);
                true
            }
            IDC_DECIMAL => {
                self.engine.input_decimal();
                true
            }
            IDC_SIGN => {
                self.engine.negate();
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
                if self.mode == Win7CalcMode::Statistics {
                    self.engine.history_expr = format!("C = {}", self.engine.stats_data.len());
                }
                true
            }
            IDC_ADD => {
                self.engine.set_binary_op(BinaryOp::Add);
                true
            }
            IDC_SUB => {
                self.engine.set_binary_op(BinaryOp::Sub);
                true
            }
            IDC_MUL => {
                self.engine.set_binary_op(BinaryOp::Mul);
                true
            }
            IDC_DIV => {
                self.engine.set_binary_op(BinaryOp::Div);
                true
            }
            IDC_MOD => {
                self.engine.set_binary_op(BinaryOp::Mod);
                true
            }
            IDC_PWR => {
                self.engine.set_binary_op(BinaryOp::Pow);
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
            IDC_EQU => {
                let repeat_info = if self.engine.error.is_none() && self.engine.pending_op.is_none() {
                    if let (Some(op), Some(rhs)) = (self.engine.last_op, self.engine.last_operand) {
                        Some((self.engine.display.clone(), op, rhs))
                    } else {
                        None
                    }
                } else {
                    None
                };
                self.engine.equals();
                if let Some((lhs_str, op, rhs)) = repeat_info {
                    if self.engine.error.is_none() {
                        let rhs_str = format_repeat_operand(rhs, self.engine.radix, self.engine.word_width);
                        let res_str = self.engine.display.clone();
                        self.engine
                            .history_tape
                            .push(format!("{} {} {} = {}", lhs_str, op.symbol(), rhs_str, res_str));
                    }
                }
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
            IDC_MC => {
                self.engine.memory_clear();
                true
            }
            IDC_MR => {
                self.engine.memory_recall();
                true
            }
            IDC_MS => {
                self.engine.memory_store();
                true
            }
            IDC_MPLUS => {
                self.engine.memory_add();
                true
            }
            IDC_MMINUS => {
                self.engine.memory_sub();
                true
            }
            IDC_SQRT => {
                self.engine.sqrt();
                true
            }
            IDC_REC => {
                self.engine.reciprocal();
                true
            }
            IDC_PERCENT => {
                self.engine.percent();
                true
            }
            IDC_SQR => {
                self.engine.square();
                true
            }
            IDC_CUB => {
                self.engine.cube();
                true
            }
            IDC_FAC => {
                self.engine.factorial();
                true
            }
            IDC_LN => {
                self.engine.ln();
                true
            }
            IDC_LOG => {
                self.engine.log10();
                true
            }
            IDC_SIN => {
                self.engine.trig_sin();
                true
            }
            IDC_COS => {
                self.engine.trig_cos();
                true
            }
            IDC_TAN => {
                self.engine.trig_tan();
                true
            }
            IDC_PI => {
                self.engine.pi();
                true
            }
            IDC_INT => {
                self.engine.int_part();
                true
            }
            IDC_FE => {
                self.engine.sci_notation = !self.engine.sci_notation;
                let v = self.engine.current_value();
                self.engine.set_value(v);
                true
            }
            IDC_INV => {
                self.engine.inv = !self.engine.inv;
                true
            }
            IDC_HYP => {
                self.engine.hyp = !self.engine.hyp;
                true
            }
            IDC_STAT_ADD => {
                if self.engine.error.is_none() {
                    self.engine.stats_add();
                    self.engine.history_expr = format!("C = {}", self.engine.stats_data.len());
                }
                true
            }
            IDC_STAT_AVE => {
                let n = self.engine.stats_data.len();
                self.engine.stats_average();
                if self.engine.error.is_none() {
                    let res = self.engine.display_text();
                    self.engine.history_expr = format!("Avg(n={})", n);
                    self.engine.history_tape.push(format!("Avg(n={}) = {}", n, res));
                }
                true
            }
            IDC_STAT_SUM => {
                let n = self.engine.stats_data.len();
                self.engine.stats_sum();
                if self.engine.error.is_none() {
                    let res = self.engine.display_text();
                    self.engine.history_expr = format!("Sum(n={})", n);
                    self.engine.history_tape.push(format!("Sum(n={}) = {}", n, res));
                }
                true
            }
            IDC_STAT_STDDEV => {
                let n = self.engine.stats_data.len();
                self.engine.stats_stddev();
                if self.engine.error.is_none() {
                    let res = self.engine.display_text();
                    self.engine.history_expr = format!("StdDev(n={})", n);
                    self.engine
                        .history_tape
                        .push(format!("StdDev(n={}) = {}", n, res));
                }
                true
            }
            IDC_STAT_CAD => {
                self.engine.stats_data.clear();
                self.engine.history_expr = "C = 0".to_string();
                true
            }
            IDC_RADIX_HEX => {
                self.engine.set_radix(Radix::Hex);
                true
            }
            IDC_RADIX_DEC => {
                self.engine.set_radix(Radix::Dec);
                true
            }
            IDC_RADIX_OCT => {
                self.engine.set_radix(Radix::Oct);
                true
            }
            IDC_RADIX_BIN => {
                self.engine.set_radix(Radix::Bin);
                true
            }
            IDC_WIDTH_QWORD | IDC_WIDTH_DWORD | IDC_WIDTH_WORD | IDC_WIDTH_BYTE => {
                let width = match control_id {
                    IDC_WIDTH_QWORD => WordWidth::Qword,
                    IDC_WIDTH_DWORD => WordWidth::Dword,
                    IDC_WIDTH_WORD => WordWidth::Word,
                    _ => WordWidth::Byte,
                };
                self.engine.set_word_width(width);
                if self.mode == Win7CalcMode::Programmer
                    && self.engine.radix == Radix::Dec
                    && self.engine.error.is_none()
                {
                    let cur = self.engine.current_value();
                    let truncated = Self::truncate_dec_word_width(cur, width);
                    self.engine.set_value(truncated);
                    self.engine.entering_number = false;
                }
                true
            }
            IDC_ANGLE_DEG => {
                self.engine.angle_mode = AngleMode::Degrees;
                true
            }
            IDC_ANGLE_RAD => {
                self.engine.angle_mode = AngleMode::Radians;
                true
            }
            IDC_ANGLE_GRAD => {
                self.engine.angle_mode = AngleMode::Grads;
                true
            }
            IDM_VIEW_STANDARD => {
                self.set_mode(Win7CalcMode::Standard);
                return true;
            }
            IDM_VIEW_SCIENTIFIC => {
                self.set_mode(Win7CalcMode::Scientific);
                return true;
            }
            IDM_VIEW_PROGRAMMER => {
                self.set_mode(Win7CalcMode::Programmer);
                return true;
            }
            IDM_VIEW_STATISTICS => {
                self.set_mode(Win7CalcMode::Statistics);
                return true;
            }
            IDM_VIEW_HISTORY => {
                self.toggle_history();
                return true;
            }
            IDM_VIEW_DIGIT_GROUPING => {
                self.engine.digit_grouping = !self.engine.digit_grouping;
                true
            }
            IDM_VIEW_BASIC => {
                self.worksheet = Win7CalcWorksheet::Basic;
                true
            }
            IDM_VIEW_UNIT_CONV => {
                self.worksheet = Win7CalcWorksheet::UnitConversion;
                true
            }
            IDM_VIEW_DATE_CALC => {
                self.worksheet = Win7CalcWorksheet::DateCalculation;
                true
            }
            IDM_EDIT_COPY => {
                self.clipboard = self.engine.display_text();
                true
            }
            IDM_EDIT_PASTE => {
                if let Some(val) = self.parse_input_value(&self.clipboard) {
                    self.engine.set_value(val);
                    self.engine.entering_number = true;
                }
                true
            }
            IDM_HELP_ABOUT => {
                self.about_requested = true;
                true
            }
            IDM_HELP_TOPICS => {
                self.help_requested = true;
                true
            }
            _ => false,
        };
        if handled {
            self.sync_controls();
        }
        handled
    }

    /// Synchronizes Win7 display, history strip, memory indicator, button labels, and radio states.
    pub fn sync_controls(&mut self) {
        self.tree
            .set_dlg_item_text(IDC_EXPR_DISPLAY, self.engine.history_expr.clone());
        self.tree
            .set_dlg_item_text(IDC_RESULT_DISPLAY, self.engine.display_text());
        self.tree.set_dlg_item_text(
            IDC_MEM_INDICATOR,
            if self.engine.has_memory { "M" } else { "" },
        );
        let radix_base = self.engine.radix.base();
        let inv = self.engine.inv;
        let hyp = self.engine.hyp;
        for c in &mut self.tree.children {
            match c.control_id {
                IDC_INV => c.checked = inv,
                IDC_HYP => c.checked = hyp,
                IDC_FE => c.checked = self.engine.sci_notation,
                IDC_RADIX_HEX => c.checked = self.engine.radix == Radix::Hex,
                IDC_RADIX_DEC => c.checked = self.engine.radix == Radix::Dec,
                IDC_RADIX_OCT => c.checked = self.engine.radix == Radix::Oct,
                IDC_RADIX_BIN => c.checked = self.engine.radix == Radix::Bin,
                IDC_WIDTH_QWORD => c.checked = self.engine.word_width == WordWidth::Qword,
                IDC_WIDTH_DWORD => c.checked = self.engine.word_width == WordWidth::Dword,
                IDC_WIDTH_WORD => c.checked = self.engine.word_width == WordWidth::Word,
                IDC_WIDTH_BYTE => c.checked = self.engine.word_width == WordWidth::Byte,
                IDC_ANGLE_DEG => c.checked = self.engine.angle_mode == AngleMode::Degrees,
                IDC_ANGLE_RAD => c.checked = self.engine.angle_mode == AngleMode::Radians,
                IDC_ANGLE_GRAD => c.checked = self.engine.angle_mode == AngleMode::Grads,
                IDC_2..=IDC_7 => c.enabled = radix_base >= 8,
                IDC_8..=IDC_9 => c.enabled = radix_base >= 10,
                IDC_A..=IDC_F => c.enabled = self.engine.radix == Radix::Hex,
                IDC_SIN => {
                    c.text = match (inv, hyp) {
                        (false, false) => "sin",
                        (true, false) => "sin^-1",
                        (false, true) => "sinh",
                        (true, true) => "sinh^-1",
                    }
                    .to_string();
                }
                IDC_COS => {
                    c.text = match (inv, hyp) {
                        (false, false) => "cos",
                        (true, false) => "cos^-1",
                        (false, true) => "cosh",
                        (true, true) => "cosh^-1",
                    }
                    .to_string();
                }
                IDC_TAN => {
                    c.text = match (inv, hyp) {
                        (false, false) => "tan",
                        (true, false) => "tan^-1",
                        (false, true) => "tanh",
                        (true, true) => "tanh^-1",
                    }
                    .to_string();
                }
                IDC_LN => c.text = if inv { "e^x" } else { "ln" }.to_string(),
                IDC_LOG => c.text = if inv { "10^x" } else { "log" }.to_string(),
                IDC_SQR => c.text = if inv { "sqrt" } else { "x^2" }.to_string(),
                IDC_CUB => c.text = if inv { "cbrt" } else { "x^3" }.to_string(),
                IDC_INT => c.text = if inv { "Frac" } else { "Int" }.to_string(),
                IDC_PI => c.text = if inv { "2*pi" } else { "pi" }.to_string(),
                _ => {}
            }
        }
        if let Some(hist) = &mut self.history_tree {
            let joined = self.engine.history_tape.join("\n");
            hist.set_dlg_item_text(IDC_HISTORY_LIST, joined);
        }
    }

    /// Renders the active Windows 7 Calculator dialog at its exact `MapDialogRect` client size.
    pub fn render_rgba32(&self) -> (u32, u32, Vec<u8>) {
        let w = self.tree.client_size.w.max(1) as u32;
        let h = (self.tree.client_size.h + self.history_pane_height()).max(1) as u32;
        let buf = self.render_rgba32_sized(w, h);
        (w, h, buf)
    }

    /// Renders the active Windows 7 Calculator dialog into an explicit `(width, height)` buffer
    /// with authentic Windows 7 Aero styling, LCD bezel, radio glyphs, and optional History tape.
    pub fn render_rgba32_sized(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        // Windows 7 Aero client background gradient (#EDF3F9 -> #D9E4F1).
        fill_vgrad(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            [0xED, 0xF3, 0xF9, 0xFF],
            [0xD9, 0xE4, 0xF1, 0xFF],
        );

        let y_off = self.history_pane_height();
        if self.show_history && y_off > 0 {
            self.render_history_pane(&mut buf, w, h, width as i32, y_off);
        }

        // Subtle group frames for Programmer radix/width and Scientific angle radio clusters.
        match self.mode {
            Win7CalcMode::Programmer => {
                let r1 = self.base_units.map_rect(4, 34, 38, 58);
                let r2 = self.base_units.map_rect(4, 92, 38, 58);
                for mut grp in [r1, r2] {
                    grp.y += y_off;
                    stroke_rect(&mut buf, w, h, grp, [0xB6, 0xC6, 0xD8, 0xFF]);
                }
            }
            Win7CalcMode::Scientific => {
                let mut grp = self.base_units.map_rect(4, 34, 120, 18);
                grp.y += y_off;
                stroke_rect(&mut buf, w, h, grp, [0xB6, 0xC6, 0xD8, 0xFF]);
            }
            _ => {}
        }

        // Draw unified Windows 7 Aero LCD display bezel covering expression + result + memory.
        self.render_lcd_display(&mut buf, w, h, y_off);

        // Draw all interactive keypad buttons and radio controls.
        for c in &self.tree.children {
            if !c.visible || !c.class_name.eq_ignore_ascii_case("BUTTON") {
                continue;
            }
            let r = PxRect {
                x: c.rect.x,
                y: c.rect.y + y_off,
                w: c.rect.w,
                h: c.rect.h,
            };
            if r.w <= 0 || r.h <= 0 {
                continue;
            }
            let bs_type = c.style & 0x0000_000F;
            if bs_type == 0x04 {
                // Radio button (Degrees/Radians/Grads, Hex/Dec/Oct/Bin, Qword/Dword/Word/Byte).
                let cy = r.y + r.h / 2;
                let cx = r.x + 6;
                draw_radio_glyph(&mut buf, w, h, cx, cy, c.checked, c.enabled);
                let text_col = if c.enabled {
                    [0x1E, 0x39, 0x5B, 0xFF]
                } else {
                    [0x8C, 0x9A, 0xAA, 0xFF]
                };
                let radio_style = TextStyle::regular(10.5);
                let radio_th = text_height_px(radio_style);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    r.x + 14,
                    r.y + ((r.h - radio_th) / 2).max(0),
                    &c.text,
                    text_col,
                    radio_style,
                    r.x + r.w - 1,
                );
            } else {
                let is_digit = matches!(c.control_id, IDC_0..=IDC_9 | IDC_DECIMAL);
                let is_active = self.last_clicked_id == Some(c.control_id);
                let (top_col, bot_col, border_col, text_col) = if !c.enabled {
                    (
                        [0xD9, 0xE4, 0xF1, 0xFF],
                        [0xD9, 0xE4, 0xF1, 0xFF],
                        [0xB4, 0xC2, 0xD1, 0xFF],
                        [0x8C, 0x9A, 0xAA, 0xFF],
                    )
                } else if c.checked {
                    (
                        [0xDF, 0xEE, 0xFC, 0xFF],
                        [0xBD, 0xD9, 0xF7, 0xFF],
                        [0x2E, 0x6D, 0xA4, 0xFF],
                        [0x12, 0x2B, 0x49, 0xFF],
                    )
                } else if is_active {
                    (
                        [0xFF, 0xF4, 0xD6, 0xFF],
                        [0xFF, 0xE1, 0x9B, 0xFF],
                        [0xD9, 0x9E, 0x26, 0xFF],
                        [0x1E, 0x39, 0x5B, 0xFF],
                    )
                } else if is_digit {
                    (
                        [0xF7, 0xFA, 0xFD, 0xFF],
                        [0xE6, 0xEE, 0xF6, 0xFF],
                        [0x87, 0x97, 0xAA, 0xFF],
                        [0x1E, 0x39, 0x5B, 0xFF],
                    )
                } else {
                    (
                        [0xF0, 0xF5, 0xFA, 0xFF],
                        [0xD5, 0xE0, 0xEE, 0xFF],
                        [0x87, 0x97, 0xAA, 0xFF],
                        [0x1E, 0x39, 0x5B, 0xFF],
                    )
                };
                fill_vgrad(&mut buf, w, h, r, top_col, bot_col);
                stroke_rect(&mut buf, w, h, r, border_col);
                // Crisp inner top highlight on enabled buttons.
                if c.enabled && r.w > 2 && r.h > 2 {
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 1,
                            y: r.y + 1,
                            w: r.w - 2,
                            h: 1,
                        },
                        [0xFF, 0xFF, 0xFF, 0xFF],
                    );
                }
                let base_style = if is_digit {
                    TextStyle::bold(11.0)
                } else {
                    TextStyle::regular(10.5)
                };
                let inner_w = (r.w - 4).max(1);
                let style = fit_button_style(&c.text, base_style, inner_w);
                let tw = measure_text_px(&c.text, style);
                let th = text_height_px(style);
                let tx = r.x + ((r.w - tw) / 2).max(2);
                let ty = r.y + ((r.h - th) / 2).max(1);
                draw_text_rgba32(&mut buf, w, tx, ty, &c.text, text_col, style, r.x + r.w - 2);
            }
        }

        buf
    }

    /// Computes exact horizontally and vertically centered label placement for a
    /// visible Win7 Calculator push button using `measure_text_px` and `text_height_px`.
    pub fn button_label_placement(&self, control_id: u32) -> Option<Win7ButtonLabelPlacement> {
        let y_off = self.history_pane_height();
        let c = self
            .tree
            .children
            .iter()
            .find(|c| c.visible && c.control_id == control_id && c.class_name == "BUTTON")?;
        if (c.style & 0x0000_000F) == 0x04 {
            return None;
        }
        let r = PxRect {
            x: c.rect.x,
            y: c.rect.y + y_off,
            w: c.rect.w,
            h: c.rect.h,
        };
        let is_digit = matches!(c.control_id, IDC_0..=IDC_9 | IDC_DECIMAL);
        let base_style = if is_digit {
            TextStyle::bold(11.0)
        } else {
            TextStyle::regular(10.5)
        };
        let inner_w = (r.w - 4).max(1);
        let style = fit_button_style(&c.text, base_style, inner_w);
        let tw = measure_text_px(&c.text, style);
        let th = text_height_px(style);
        let tx = r.x + ((r.w - tw) / 2).max(2);
        let ty = r.y + ((r.h - th) / 2).max(1);
        Some(Win7ButtonLabelPlacement {
            rect: r,
            tx,
            ty,
            tw,
            th,
            style,
        })
    }

    fn render_lcd_display(&self, buf: &mut [u8], w: usize, h: usize, y_off: i32) {
        let expr_ctrl = self
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_EXPR_DISPLAY);
        let res_ctrl = self
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_RESULT_DISPLAY);
        let (Some(expr), Some(res)) = (expr_ctrl, res_ctrl) else {
            return;
        };
        let lcd = PxRect {
            x: expr.rect.x,
            y: expr.rect.y + y_off,
            w: expr.rect.w.max(res.rect.w),
            h: (res.rect.y + res.rect.h) - expr.rect.y,
        };
        fill_vgrad(
            buf,
            w,
            h,
            lcd,
            [0xE5, 0xEE, 0xFB, 0xFF],
            [0xFF, 0xFF, 0xFF, 0xFF],
        );
        stroke_rect(buf, w, h, lcd, [0x8E, 0x9C, 0xAD, 0xFF]);
        if lcd.w > 2 && lcd.h > 2 {
            stroke_rect(
                buf,
                w,
                h,
                PxRect {
                    x: lcd.x + 1,
                    y: lcd.y + 1,
                    w: lcd.w - 2,
                    h: lcd.h - 2,
                },
                [0xFF, 0xFF, 0xFF, 0xFF],
            );
        }

        // Right-aligned expression history strip.
        if !expr.text.is_empty() {
            let style = TextStyle::regular(10.0);
            let tw = measure_text_px(&expr.text, style);
            let tx = (lcd.x + lcd.w - 6 - tw).max(lcd.x + 6);
            draw_text_rgba32(
                buf,
                w,
                tx,
                lcd.y + 4,
                &expr.text,
                [0x4B, 0x59, 0x69, 0xFF],
                style,
                lcd.x + lcd.w - 4,
            );
        }

        // Left-aligned bold "M" memory indicator.
        if self.engine.has_memory {
            draw_text_rgba32(
                buf,
                w,
                lcd.x + 6,
                lcd.y + lcd.h - 18,
                "M",
                [0x1E, 0x39, 0x5B, 0xFF],
                TextStyle::bold(11.0),
                lcd.x + 22,
            );
        }

        // Right-aligned result text, auto-scaling font size for long binary or error strings.
        let disp = &res.text;
        let max_avail = (lcd.w - 26).max(20);
        let style = if measure_text_px(disp, TextStyle::bold(18.0)) <= max_avail {
            TextStyle::bold(18.0)
        } else if measure_text_px(disp, TextStyle::bold(13.0)) <= max_avail {
            TextStyle::bold(13.0)
        } else {
            TextStyle::regular(10.5)
        };
        let tw = measure_text_px(disp, style);
        let tx = (lcd.x + lcd.w - 6 - tw).max(lcd.x + 20);
        let ty = lcd.y + lcd.h - 22;
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            disp,
            [0x00, 0x00, 0x00, 0xFF],
            style,
            lcd.x + lcd.w - 4,
        );
    }

    fn render_history_pane(&self, buf: &mut [u8], w: usize, h: usize, pane_w: i32, pane_h: i32) {
        let outer = PxRect {
            x: 6,
            y: 4,
            w: (pane_w - 12).max(1),
            h: (pane_h - 8).max(1),
        };
        fill_rect(buf, w, h, outer, [0xF7, 0xFA, 0xFE, 0xFF]);
        stroke_rect(buf, w, h, outer, [0x8E, 0x9C, 0xAD, 0xFF]);

        // Header bar with "History" title and "Clear" link.
        let header = PxRect {
            x: outer.x + 1,
            y: outer.y + 1,
            w: (outer.w - 2).max(0),
            h: 16,
        };
        fill_vgrad(
            buf,
            w,
            h,
            header,
            [0xE9, 0xF1, 0xFA, 0xFF],
            [0xD8, 0xE4, 0xF2, 0xFF],
        );
        draw_text_rgba32(
            buf,
            w,
            header.x + 5,
            header.y + 3,
            "History",
            [0x1E, 0x39, 0x5B, 0xFF],
            TextStyle::bold(10.0),
            header.x + header.w - 44,
        );
        draw_text_rgba32(
            buf,
            w,
            (outer.x + outer.w - 38).max(header.x + 4),
            header.y + 3,
            "Clear",
            [0x2E, 0x6D, 0xA4, 0xFF],
            TextStyle::regular(10.0),
            outer.x + outer.w - 4,
        );

        let list_top = outer.y + 18;
        let row_h = 16;
        let max_rows = ((outer.y + outer.h - 2 - list_top) / row_h).max(1) as usize;
        let total = self.engine.history_tape.len();
        if total == 0 {
            draw_text_rgba32(
                buf,
                w,
                outer.x + 6,
                list_top + 4,
                "There's no history yet.",
                [0x6E, 0x7E, 0x91, 0xFF],
                TextStyle::regular(10.0),
                outer.x + outer.w - 6,
            );
            return;
        }
        let start = total.saturating_sub(max_rows);
        for (row, idx) in (start..total).enumerate() {
            let entry = &self.engine.history_tape[idx];
            let ry = list_top + (row as i32) * row_h;
            if self.selected_history_index == Some(idx) {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: outer.x + 2,
                        y: ry,
                        w: (outer.w - 4).max(0),
                        h: row_h,
                    },
                    [0xD1, 0xE5, 0xFA, 0xFF],
                );
            }
            let style = TextStyle::regular(10.0);
            let tw = measure_text_px(entry, style);
            let tx = (outer.x + outer.w - 6 - tw).max(outer.x + 6);
            draw_text_rgba32(
                buf,
                w,
                tx,
                ry + 3,
                entry,
                [0x1E, 0x39, 0x5B, 0xFF],
                style,
                outer.x + outer.w - 4,
            );
        }
    }
}

/// Exact centered text placement metrics for a Win7 Calculator push button.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Win7ButtonLabelPlacement {
    pub rect: PxRect,
    pub tx: i32,
    pub ty: i32,
    pub tw: i32,
    pub th: i32,
    pub style: TextStyle,
}

impl Win7ButtonLabelPlacement {
    pub const fn horizontal_center_error_px(self) -> i32 {
        let text_center_2x = 2 * self.tx + self.tw;
        let box_center_2x = 2 * self.rect.x + self.rect.w;
        (text_center_2x - box_center_2x).abs() / 2
    }

    pub const fn vertical_center_error_px(self) -> i32 {
        let text_center_2x = 2 * self.ty + self.th;
        let box_center_2x = 2 * self.rect.y + self.rect.h;
        (text_center_2x - box_center_2x).abs() / 2
    }
}

fn format_repeat_operand(value: f64, radix: Radix, width: WordWidth) -> String {
    match radix {
        Radix::Dec => {
            if value == 0.0 {
                "0".to_string()
            } else if value.fract() == 0.0 && value.abs() < 1e15 {
                format!("{}", value as i64)
            } else {
                let s = format!("{:.12}", value);
                let trimmed = s.trim_end_matches('0').trim_end_matches('.');
                if trimmed == "-0" {
                    "0".to_string()
                } else {
                    trimmed.to_string()
                }
            }
        }
        Radix::Hex => format!("{:X}", (value as i64 as u64) & width.mask()),
        Radix::Oct => format!("{:o}", (value as i64 as u64) & width.mask()),
        Radix::Bin => format!("{:b}", (value as i64 as u64) & width.mask()),
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row_off = y * w * 4;
        for x in x0..x1 {
            let off = row_off + x * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn fill_vgrad(buf: &mut [u8], w: usize, h: usize, r: PxRect, top: [u8; 4], bot: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    let span = (r.h - 1).max(1) as i32;
    for y in y0..y1 {
        let t = (y as i32 - r.y).clamp(0, span);
        let c = [
            (top[0] as i32 + ((bot[0] as i32 - top[0] as i32) * t) / span) as u8,
            (top[1] as i32 + ((bot[1] as i32 - top[1] as i32) * t) / span) as u8,
            (top[2] as i32 + ((bot[2] as i32 - top[2] as i32) * t) / span) as u8,
            0xFF,
        ];
        let row_off = y * w * 4;
        for x in x0..x1 {
            let off = row_off + x * 4;
            buf[off..off + 4].copy_from_slice(&c);
        }
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, rgba);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        rgba,
    );
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, rgba);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        rgba,
    );
}

fn draw_radio_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    checked: bool,
    enabled: bool,
) {
    let ring = if checked {
        [0x1B, 0x5E, 0x9E, 0xFF]
    } else if enabled {
        [0x8E, 0x9C, 0xAD, 0xFF]
    } else {
        [0xB4, 0xC2, 0xD1, 0xFF]
    };
    let fill = if enabled {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else {
        [0xE8, 0xEE, 0xF5, 0xFF]
    };
    let dot = [0x1B, 0x5E, 0x9E, 0xFF];
    for dy in -5..=5 {
        for dx in -5..=5 {
            let d2 = dx * dx + dy * dy;
            if d2 > 25 {
                continue;
            }
            let px = cx + dx;
            let py = cy + dy;
            if px < 0 || py < 0 || px >= w as i32 || py >= h as i32 {
                continue;
            }
            let col = if d2 >= 16 {
                ring
            } else if checked && d2 <= 5 {
                dot
            } else {
                fill
            };
            let off = (py as usize * w + px as usize) * 4;
            buf[off..off + 4].copy_from_slice(&col);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_arithmetic_percent_unary_repeat_and_grouping() {
        let mut calc = Win7CalcRecomp::new(0x4000);
        assert_eq!(calc.display_text(), "0");

        // 200 + 15% = 230
        calc.handle_char('2');
        calc.handle_char('0');
        calc.handle_char('0');
        calc.wm_command(IDC_ADD);
        calc.handle_char('1');
        calc.handle_char('5');
        calc.wm_command(IDC_PERCENT);
        assert_eq!(calc.display_text(), "30");
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "230");

        // Repeated '=' adds 30 again and appends to history tape.
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "260");
        assert_eq!(calc.history_entries().len(), 2);
        assert_eq!(
            calc.history_entries().last().map(String::as_str),
            Some("230 + 30 = 260")
        );

        // Digit grouping formatting.
        calc.wm_command(IDC_CLEAR);
        for ch in "1234567".chars() {
            calc.handle_char(ch);
        }
        calc.wm_command(IDM_VIEW_DIGIT_GROUPING);
        assert_eq!(calc.display_text(), "1,234,567");

        // Copy and paste with digit grouping enabled.
        calc.wm_command(IDM_EDIT_COPY);
        assert_eq!(calc.clipboard, "1,234,567");
        calc.wm_command(IDC_CLEAR);
        calc.wm_command(IDM_EDIT_PASTE);
        assert_eq!(calc.display_text(), "1,234,567");

        // Divide by zero error and recovery.
        calc.wm_command(IDC_CLEAR);
        calc.wm_command(IDC_9);
        calc.wm_command(IDC_DIV);
        calc.wm_command(IDC_0);
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "Cannot divide by zero.");
        calc.wm_command(IDC_5);
        assert_eq!(calc.display_text(), "5");
    }

    #[test]
    fn memory_mc_mr_ms_mplus_mminus_and_indicator() {
        let mut calc = Win7CalcRecomp::new(0x4100);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_MEM_INDICATOR), Some(""));

        // Store 25, add 15 -> 40, subtract 8 -> 32.
        calc.wm_command(IDC_2);
        calc.wm_command(IDC_5);
        calc.wm_command(IDC_MS);
        assert!(calc.engine.has_memory);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_MEM_INDICATOR), Some("M"));

        calc.wm_command(IDC_1);
        calc.wm_command(IDC_5);
        calc.wm_command(IDC_MPLUS);
        calc.wm_command(IDC_8);
        calc.wm_command(IDC_MMINUS);

        // Recall inside an expression: 10 + MR = 42.
        calc.wm_command(IDC_CLEAR);
        calc.wm_command(IDC_1);
        calc.wm_command(IDC_0);
        calc.wm_command(IDC_ADD);
        calc.wm_command(IDC_MR);
        assert_eq!(calc.display_text(), "32");
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "42");

        // MC clears memory and removes "M" indicator.
        calc.wm_command(IDC_MC);
        assert!(!calc.engine.has_memory);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_MEM_INDICATOR), Some(""));
        calc.wm_command(IDC_MR);
        assert_eq!(calc.display_text(), "0");
    }

    #[test]
    fn scientific_mode_inv_hyp_labels_angles_parens_and_fe() {
        let mut calc = Win7CalcRecomp::with_mode(0x4200, Win7CalcMode::Scientific);
        assert_eq!(calc.tree.dialog_res_id, IDD_SCIENTIFIC);

        // sin(30 deg) = 0.5
        calc.wm_command(IDC_3);
        calc.wm_command(IDC_0);
        calc.wm_command(IDC_SIN);
        let sin30: f64 = calc.display_text().parse().unwrap();
        assert!((sin30 - 0.5).abs() < 1e-9);

        // Toggle Inv -> labels update to inverse functions, then sin^-1(0.5) = 30 deg.
        calc.wm_command(IDC_INV);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SIN), Some("sin^-1"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_LN), Some("e^x"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_LOG), Some("10^x"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SQR), Some("sqrt"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_CUB), Some("cbrt"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_INT), Some("Frac"));
        assert_eq!(calc.tree.get_dlg_item_text(IDC_PI), Some("2*pi"));
        calc.wm_command(IDC_SIN);
        let asin_val: f64 = calc.display_text().parse().unwrap();
        assert!((asin_val - 30.0).abs() < 1e-6);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SIN), Some("sin"));

        // Toggle Hyp + Inv -> sinh^-1 label.
        calc.wm_command(IDC_HYP);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SIN), Some("sinh"));
        calc.wm_command(IDC_INV);
        assert_eq!(calc.tree.get_dlg_item_text(IDC_SIN), Some("sinh^-1"));
        calc.wm_command(IDC_INV);
        calc.wm_command(IDC_HYP);

        // Parentheses: (2 + 3) * 4 = 20
        calc.wm_command(IDC_CLEAR);
        calc.wm_command(IDC_OPENP);
        calc.wm_command(IDC_2);
        calc.wm_command(IDC_ADD);
        calc.wm_command(IDC_3);
        calc.wm_command(IDC_CLOSEP);
        calc.wm_command(IDC_MUL);
        calc.wm_command(IDC_4);
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "20");

        // Factorial: 5! = 120, F-E scientific notation toggle.
        calc.wm_command(IDC_CLEAR);
        calc.wm_command(IDC_5);
        calc.wm_command(IDC_FAC);
        assert_eq!(calc.display_text(), "120");
        calc.wm_command(IDC_FE);
        assert!(calc.display_text().contains('e'));
        calc.wm_command(IDC_FE);
        assert_eq!(calc.display_text(), "120");

        // Angle radio switch to Radians: cos(0) = 1.
        calc.wm_command(IDC_ANGLE_RAD);
        assert_eq!(calc.engine.angle_mode, AngleMode::Radians);
        calc.wm_command(IDC_0);
        calc.wm_command(IDC_COS);
        assert_eq!(calc.display_text(), "1");
    }

    #[test]
    fn programmer_mode_radix_enablement_word_width_and_bitwise() {
        let mut calc = Win7CalcRecomp::with_mode(0x4300, Win7CalcMode::Programmer);
        assert_eq!(calc.tree.dialog_res_id, IDD_PROGRAMMER);

        // In Dec: 0..=9 enabled, A..=F disabled.
        assert!(calc.tree.children.iter().find(|c| c.control_id == IDC_9).unwrap().enabled);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_A).unwrap().enabled);

        // In Bin: 0..=1 enabled, 2..=9 and A..=F disabled.
        calc.wm_command(IDC_RADIX_BIN);
        assert!(calc.tree.children.iter().find(|c| c.control_id == IDC_1).unwrap().enabled);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_2).unwrap().enabled);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_8).unwrap().enabled);

        // In Oct: 7 enabled, 8 disabled.
        calc.wm_command(IDC_RADIX_OCT);
        assert!(calc.tree.children.iter().find(|c| c.control_id == IDC_7).unwrap().enabled);
        assert!(!calc.tree.children.iter().find(|c| c.control_id == IDC_8).unwrap().enabled);

        // In Hex: A..=F enabled; FF And 0F = F, Lsh 4 = F0.
        calc.wm_command(IDC_RADIX_HEX);
        assert!(calc.tree.children.iter().find(|c| c.control_id == IDC_F).unwrap().enabled);
        calc.wm_command(IDC_F);
        calc.wm_command(IDC_F);
        calc.wm_command(IDC_AND);
        calc.wm_command(IDC_F);
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "F");

        calc.wm_command(IDC_LSH);
        calc.wm_command(IDC_4);
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "F0");

        // Hex paste works natively.
        calc.clipboard = "1A".to_string();
        calc.wm_command(IDM_EDIT_PASTE);
        assert_eq!(calc.display_text(), "1A");

        // Dec signed word-width truncation: 300 -> Byte => 44, 255 -> Byte => -1.
        calc.wm_command(IDC_RADIX_DEC);
        calc.wm_command(IDC_CLEAR);
        for ch in "300".chars() {
            calc.handle_char(ch);
        }
        calc.wm_command(IDC_WIDTH_BYTE);
        assert_eq!(calc.display_text(), "44");

        calc.wm_command(IDC_WIDTH_QWORD);
        calc.wm_command(IDC_CLEAR);
        for ch in "255".chars() {
            calc.handle_char(ch);
        }
        calc.wm_command(IDC_WIDTH_BYTE);
        assert_eq!(calc.display_text(), "-1");
    }

    #[test]
    fn statistics_mode_dataset_ave_sum_stddev_and_cad() {
        let mut calc = Win7CalcRecomp::with_mode(0x4400, Win7CalcMode::Statistics);
        assert_eq!(calc.tree.dialog_res_id, IDD_STATISTICS);
        assert_eq!(calc.expression_text(), "C = 0");

        for val in ["10", "20", "30"] {
            for ch in val.chars() {
                calc.handle_char(ch);
            }
            calc.wm_command(IDC_STAT_ADD);
        }
        assert_eq!(calc.engine.stats_data.len(), 3);
        assert_eq!(calc.expression_text(), "C = 3");

        calc.wm_command(IDC_STAT_AVE);
        assert_eq!(calc.display_text(), "20");
        calc.wm_command(IDC_STAT_SUM);
        assert_eq!(calc.display_text(), "60");
        calc.wm_command(IDC_STAT_STDDEV);
        assert_eq!(calc.display_text(), "10");
        assert_eq!(calc.history_entries().len(), 3);

        calc.wm_command(IDC_STAT_CAD);
        assert!(calc.engine.stats_data.is_empty());
        assert_eq!(calc.expression_text(), "C = 0");
    }

    #[test]
    fn history_pane_toggle_recall_clear_and_click_routing() {
        let mut calc = Win7CalcRecomp::new(0x4500);
        let (_, base_h, base_buf) = calc.render_rgba32();

        // Record two calculations.
        calc.wm_command(IDC_8);
        calc.wm_command(IDC_MUL);
        calc.wm_command(IDC_9);
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "72");

        calc.wm_command(IDC_1);
        calc.wm_command(IDC_0);
        calc.wm_command(IDC_ADD);
        calc.wm_command(IDC_5);
        calc.wm_command(IDC_EQU);
        assert_eq!(calc.display_text(), "15");
        assert_eq!(calc.history_entries().len(), 2);

        // Toggle History on via Ctrl+H accelerator.
        assert!(calc.handle_accel(9, b'H' as u16));
        assert!(calc.show_history);
        let (hist_w, hist_h, hist_buf) = calc.render_rgba32();
        assert!(hist_h > base_h);
        assert_eq!(hist_buf.len(), (hist_w * hist_h * 4) as usize);
        assert_ne!(base_buf.len(), hist_buf.len());

        // Click first history row (row 0 at y = 26) to recall "72".
        assert_eq!(calc.handle_click(40, 26), Some(IDC_HISTORY_LIST));
        assert_eq!(calc.display_text(), "72");
        assert_eq!(calc.selected_history_index, Some(0));

        // Click a keypad button while History is open (offset by history_pane_height).
        let btn_c = calc
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_CLEAR)
            .unwrap()
            .rect;
        let click_x = btn_c.x + btn_c.w / 2;
        let click_y = calc.history_pane_height() + btn_c.y + btn_c.h / 2;
        assert_eq!(calc.handle_click(click_x, click_y), Some(IDC_CLEAR));
        assert_eq!(calc.display_text(), "0");

        // Click "Clear" in history pane header.
        let clear_x = calc.tree.client_size.w - 20;
        assert_eq!(calc.handle_click(clear_x, 10), Some(IDC_HISTORY_LIST));
        assert!(calc.history_entries().is_empty());
    }

    #[test]
    fn accelerators_worksheets_and_crisp_aero_rendering() {
        let mut calc = Win7CalcRecomp::new(0x4600);
        assert!(calc.handle_accel(17, b'2' as u16));
        assert_eq!(calc.mode, Win7CalcMode::Scientific);
        assert!(calc.handle_accel(17, b'3' as u16));
        assert_eq!(calc.mode, Win7CalcMode::Programmer);
        assert!(calc.handle_accel(17, b'4' as u16));
        assert_eq!(calc.mode, Win7CalcMode::Statistics);
        assert!(calc.handle_accel(17, b'1' as u16));
        assert_eq!(calc.mode, Win7CalcMode::Standard);

        assert!(calc.wm_command(IDM_VIEW_UNIT_CONV));
        assert_eq!(calc.worksheet, Win7CalcWorksheet::UnitConversion);
        assert!(calc.wm_command(IDM_VIEW_DATE_CALC));
        assert_eq!(calc.worksheet, Win7CalcWorksheet::DateCalculation);
        assert!(calc.wm_command(IDM_VIEW_BASIC));
        assert_eq!(calc.worksheet, Win7CalcWorksheet::Basic);

        // Rendering produces distinct frames when state changes (display + memory indicator).
        let (w1, h1, buf1) = calc.render_rgba32();
        calc.wm_command(IDC_9);
        calc.wm_command(IDC_9);
        calc.wm_command(IDC_MS);
        let (w2, h2, buf2) = calc.render_rgba32();
        assert_eq!((w1, h1), (w2, h2));
        assert_ne!(buf1, buf2);
    }

    #[test]
    fn win7_button_centering_all_modes_host_truetype_and_precision_parity() {
        fn mock_measure(text: &str, style: TextStyle) -> i32 {
            let char_w = (style.size_px * 0.55).round().max(4.0) as i32;
            (text.chars().count() as i32) * char_w
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride_px: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
        }

        // Verify every visible push button in all 4 Win7 Calculator modes is centered
        // horizontally and vertically within 1px both without and with host TrueType.
        for use_host in [false, true] {
            let _guard = if use_host {
                Some(crate::ported::text_render::install_host_text_renderer(
                    mock_draw,
                    mock_measure,
                ))
            } else {
                None
            };
            for mode in [
                Win7CalcMode::Standard,
                Win7CalcMode::Scientific,
                Win7CalcMode::Programmer,
                Win7CalcMode::Statistics,
            ] {
                let calc = Win7CalcRecomp::with_mode(0x4700, mode);
                let mut checked = 0usize;
                for c in &calc.tree.children {
                    if !c.visible || c.class_name != "BUTTON" {
                        continue;
                    }
                    if (c.style & 0x0000_000F) == 0x04 {
                        continue;
                    }
                    let placement = calc
                        .button_label_placement(c.control_id)
                        .expect("win7 push button must have centered placement");
                    assert!(
                        placement.horizontal_center_error_px() <= 1,
                        "win7 {:?} host={} button {} ('{}') horiz err {}",
                        mode,
                        use_host,
                        c.control_id,
                        c.text,
                        placement.horizontal_center_error_px()
                    );
                    assert!(
                        placement.vertical_center_error_px() <= 1,
                        "win7 {:?} host={} button {} ('{}') vert err {}",
                        mode,
                        use_host,
                        c.control_id,
                        c.text,
                        placement.vertical_center_error_px()
                    );
                    checked += 1;
                }
                assert!(checked >= 12);
                let (w, h, buf) = calc.render_rgba32();
                assert_eq!(buf.len(), (w * h * 4) as usize);
            }
        }

        // Verify Scientific precision + live History updates in Win7 Calculator.
        let mut calc = Win7CalcRecomp::with_mode(0x4701, Win7CalcMode::Scientific);
        calc.toggle_history();
        assert!(calc.show_history);
        for ch in "0.1+0.2=".chars() {
            assert!(calc.handle_char(ch));
        }
        assert_eq!(calc.display_text(), "0.3");
        assert_eq!(calc.history_entries().len(), 1);

        calc.wm_command(IDC_CLEAR);
        calc.wm_command(IDC_9);
        calc.wm_command(IDC_0);
        calc.wm_command(IDC_COS);
        assert_eq!(calc.display_text(), "0");

        calc.wm_command(IDC_CLEAR);
        calc.wm_command(IDC_9);
        calc.wm_command(IDC_0);
        calc.wm_command(IDC_TAN);
        assert!(calc.engine.error.is_some());
    }
}
