//! Reassembled Windows 7 Calculator (`win7-calc_win7/calc.exe`).
//!
//! Dialog resource IDs (`0x2c7`, `0x2c8`, `0x2d0`, `0x2d5`, `0x2da`, `0x2df`, `0x2e4`),
//! display control IDs (`0x96` = 150 result, `0x191` = 401 expression/history),
//! view menu radio IDs (`0x130..0x133` = 304..307, `0x12f` = 303, `0x3cd..0x3d3`),
//! and mode radio button IDs (`0x139..0x143` = 313..323) are extracted directly from
//! `/tmp/recomp-pe/win7-calc_win7/calc.exe` (which uses MUI-split localized templates).

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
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
    pub tree: RecompDialogTree,
    pub history_tree: Option<RecompDialogTree>,
    pub show_history: bool,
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
            tree,
            history_tree: None,
            show_history: false,
            engine: CalcEngine::new(),
            base_hwnd,
            base_units,
            clipboard: String::new(),
            about_requested: false,
            help_requested: false,
        };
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
        self.mode = mode;
        if mode != Win7CalcMode::Programmer {
            self.engine.set_radix(Radix::Dec);
        }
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
        }
        self.sync_controls();
    }

    pub fn display_text(&self) -> String {
        self.engine.display_text()
    }

    pub fn expression_text(&self) -> &str {
        &self.engine.history_expr
    }

    pub fn handle_click(&mut self, x: i32, y: i32) -> Option<u32> {
        let id = self.tree.hit_test_control(x, y)?;
        if id != u32::MAX && self.wm_command(id) {
            Some(id)
        } else {
            None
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
                self.engine.equals();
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
                self.engine.stats_add();
                true
            }
            IDC_STAT_AVE => {
                self.engine.stats_average();
                true
            }
            IDC_STAT_SUM => {
                self.engine.stats_sum();
                true
            }
            IDC_STAT_STDDEV => {
                self.engine.stats_stddev();
                true
            }
            IDC_STAT_CAD => {
                self.engine.stats_data.clear();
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
            IDC_WIDTH_QWORD => {
                self.engine.set_word_width(WordWidth::Qword);
                true
            }
            IDC_WIDTH_DWORD => {
                self.engine.set_word_width(WordWidth::Dword);
                true
            }
            IDC_WIDTH_WORD => {
                self.engine.set_word_width(WordWidth::Word);
                true
            }
            IDC_WIDTH_BYTE => {
                self.engine.set_word_width(WordWidth::Byte);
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
            IDM_EDIT_COPY => {
                self.clipboard = self.engine.display_text();
                true
            }
            IDM_EDIT_PASTE => {
                if let Ok(val) = self.clipboard.replace(',', "").trim().parse::<f64>() {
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

    /// Synchronizes Win7 display, history strip, memory indicator, and radio states.
    pub fn sync_controls(&mut self) {
        self.tree
            .set_dlg_item_text(IDC_EXPR_DISPLAY, self.engine.history_expr.clone());
        self.tree
            .set_dlg_item_text(IDC_RESULT_DISPLAY, self.engine.display_text());
        self.tree.set_dlg_item_text(
            IDC_MEM_INDICATOR,
            if self.engine.has_memory { "M" } else { "" },
        );
        for c in &mut self.tree.children {
            match c.control_id {
                IDC_INV => c.checked = self.engine.inv,
                IDC_HYP => c.checked = self.engine.hyp,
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
                IDC_A..=IDC_F => c.enabled = self.engine.radix == Radix::Hex,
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
        let h = self.tree.client_size.h.max(1) as u32;
        let buf = self.tree.render_rgba32(w, h, [0xD9, 0xE4, 0xF1, 0xFF]);
        (w, h, buf)
    }

    /// Renders the active Windows 7 Calculator dialog into an explicit `(width, height)` buffer.
    pub fn render_rgba32_sized(&self, width: u32, height: u32) -> Vec<u8> {
        self.tree.render_rgba32(width, height, [0xD9, 0xE4, 0xF1, 0xFF])
    }
}
