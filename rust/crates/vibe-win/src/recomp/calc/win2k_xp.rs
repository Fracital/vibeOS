//! Reassembled Windows 2000/XP Calculator (`win2k-calc_winxp/calc.exe`).
//!
//! All 4 `RT_DIALOG` templates (120 total `DLGITEMTEMPLATE` controls), all 4 `RT_MENU`
//! trees, all 85 `RT_STRING` entries, and the `RT_ACCELERATOR` table are extracted
//! verbatim from `/tmp/recomp-pe/win2k-calc_winxp.rsrc.json`.

#![forbid(unsafe_code)]

use crate::ported::calc::ui::{fit_button_style, text_height_px};
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};
use super::{AngleMode, BinaryOp, CalcEngine, CalcMode, Radix, WordWidth};

// Authentic Win2k/XP calc.exe control and menu command IDs.
pub const IDC_SIGN: u32 = 80;
pub const IDC_CLEAR: u32 = 81;
pub const IDC_CE: u32 = 82;
pub const IDC_BACKSPACE: u32 = 83;
pub const IDC_STA: u32 = 84;
pub const IDC_PNT: u32 = 85;
pub const IDC_AND: u32 = 86;
pub const IDC_OR: u32 = 87;
pub const IDC_XOR: u32 = 88;
pub const IDC_LSH: u32 = 89;
pub const IDC_DIV: u32 = 90;
pub const IDC_MUL: u32 = 91;
pub const IDC_ADD: u32 = 92;
pub const IDC_SUB: u32 = 93;
pub const IDC_MOD: u32 = 94;
pub const IDC_PWR: u32 = 95;
pub const IDC_CHOP: u32 = 96;
pub const IDC_COM: u32 = 97;
pub const IDC_SIN: u32 = 98;
pub const IDC_COS: u32 = 99;
pub const IDC_TAN: u32 = 100;
pub const IDC_LN: u32 = 101;
pub const IDC_LOG: u32 = 102;
pub const IDC_SQRT: u32 = 103;
pub const IDC_SQR: u32 = 104;
pub const IDC_CUB: u32 = 105;
pub const IDC_FAC: u32 = 106;
pub const IDC_REC: u32 = 107;
pub const IDC_DMS: u32 = 108;
pub const IDC_PERCENT: u32 = 109;
pub const IDC_FE: u32 = 110;
pub const IDC_PI: u32 = 111;
pub const IDC_EQU: u32 = 112;
pub const IDC_MC: u32 = 113;
pub const IDC_MR: u32 = 114;
pub const IDC_MS: u32 = 115;
pub const IDC_MPLUS: u32 = 116;
pub const IDC_EXP: u32 = 117;
pub const IDC_AVE: u32 = 118;
pub const IDC_SUM: u32 = 119;
pub const IDC_DEV: u32 = 120;
pub const IDC_DATA: u32 = 121;
pub const IDC_OPENP: u32 = 122;
pub const IDC_CLOSEP: u32 = 123;
pub const IDC_0: u32 = 124;
pub const IDC_1: u32 = 125;
pub const IDC_2: u32 = 126;
pub const IDC_3: u32 = 127;
pub const IDC_4: u32 = 128;
pub const IDC_5: u32 = 129;
pub const IDC_6: u32 = 130;
pub const IDC_7: u32 = 131;
pub const IDC_8: u32 = 132;
pub const IDC_9: u32 = 133;
pub const IDC_A: u32 = 134;
pub const IDC_B: u32 = 135;
pub const IDC_C: u32 = 136;
pub const IDC_D: u32 = 137;
pub const IDC_E: u32 = 138;
pub const IDC_F: u32 = 139;
pub const IDC_INV: u32 = 140;
pub const IDC_HYP: u32 = 141;

pub const IDM_COPY: u32 = 300;
pub const IDM_PASTE: u32 = 301;
pub const IDM_ABOUT: u32 = 302;
pub const IDM_DIGIT_GROUPING: u32 = 303;
pub const IDM_SCIENTIFIC: u32 = 304;
pub const IDM_STANDARD: u32 = 305;
pub const IDC_HEX: u32 = 306;
pub const IDC_DEC: u32 = 307;
pub const IDC_OCT: u32 = 308;
pub const IDC_BIN: u32 = 309;
pub const IDC_QWORD: u32 = 310;
pub const IDC_DWORD: u32 = 311;
pub const IDC_WORD: u32 = 312;
pub const IDC_BYTE: u32 = 313;
pub const IDC_DEG: u32 = 314;
pub const IDC_RAD: u32 = 315;
pub const IDC_GRAD: u32 = 316;
pub const IDM_HELP_TOPICS: u32 = 317;

pub const IDC_MEM_IND: u32 = 401;
pub const IDC_PAREN_IND: u32 = 402;
pub const IDC_DISPLAY: u32 = 403;
pub const IDC_STAT_CD: u32 = 404;
pub const IDC_STAT_CAD: u32 = 405;
pub const IDC_STAT_LIST: u32 = 407;
pub const IDC_STAT_COUNT: u32 = 408;
pub const IDC_STAT_LOAD: u32 = 410;
pub const IDC_STAT_RET: u32 = 411;

const DIALOG_101_SCIENTIFIC_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 403, class_name: "EDIT", text: "", style: 0x50810802, ex_style: 0x00000000, x: 5, y: 1, cx: 305, cy: 14 },
    RecompControlSpec { id: 141, class_name: "BUTTON", text: "Hyp", style: 0x50010003, ex_style: 0x00000000, x: 49, y: 41, cx: 34, cy: 10 },
    RecompControlSpec { id: 140, class_name: "BUTTON", text: "Inv", style: 0x50010003, ex_style: 0x00000000, x: 8, y: 41, cx: 34, cy: 10 },
    RecompControlSpec { id: 4294967295, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000004, x: 5, y: 34, cx: 84, cy: 20 },
    RecompControlSpec { id: 84, class_name: "BUTTON", text: "Sta", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 306, class_name: "BUTTON", text: "Hex", style: 0x50010004, ex_style: 0x00000000, x: 8, y: 21, cx: 30, cy: 10 },
    RecompControlSpec { id: 307, class_name: "BUTTON", text: "Dec", style: 0x50010004, ex_style: 0x00000000, x: 41, y: 21, cx: 30, cy: 10 },
    RecompControlSpec { id: 308, class_name: "BUTTON", text: "Oct", style: 0x50010004, ex_style: 0x00000000, x: 74, y: 21, cx: 30, cy: 10 },
    RecompControlSpec { id: 309, class_name: "BUTTON", text: "Bin", style: 0x50010004, ex_style: 0x00000000, x: 107, y: 21, cx: 30, cy: 10 },
    RecompControlSpec { id: 4294967295, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000004, x: 5, y: 14, cx: 141, cy: 20 },
    RecompControlSpec { id: 4294967295, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000004, x: 147, y: 14, cx: 163, cy: 20 },
    RecompControlSpec { id: 314, class_name: "BUTTON", text: "Degrees", style: 0x50010004, ex_style: 0x00000000, x: 150, y: 21, cx: 41, cy: 10 },
    RecompControlSpec { id: 315, class_name: "BUTTON", text: "Radians", style: 0x50010004, ex_style: 0x00000000, x: 204, y: 21, cx: 41, cy: 10 },
    RecompControlSpec { id: 316, class_name: "BUTTON", text: "Grads", style: 0x50010004, ex_style: 0x00000000, x: 258, y: 21, cx: 41, cy: 10 },
    RecompControlSpec { id: 310, class_name: "BUTTON", text: "Qword", style: 0x50010004, ex_style: 0x00000000, x: 150, y: 21, cx: 38, cy: 10 },
    RecompControlSpec { id: 311, class_name: "BUTTON", text: "Dword", style: 0x50010004, ex_style: 0x00000000, x: 190, y: 21, cx: 38, cy: 10 },
    RecompControlSpec { id: 312, class_name: "BUTTON", text: "Word", style: 0x50010004, ex_style: 0x00000000, x: 230, y: 21, cx: 38, cy: 10 },
    RecompControlSpec { id: 313, class_name: "BUTTON", text: "Byte", style: 0x50010004, ex_style: 0x00000000, x: 270, y: 21, cx: 38, cy: 10 },
    RecompControlSpec { id: 118, class_name: "BUTTON", text: "Ave", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 119, class_name: "BUTTON", text: "Sum", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 120, class_name: "BUTTON", text: "s", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 121, class_name: "BUTTON", text: "Dat", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "F-E", style: 0x50000000, ex_style: 0x00000000, x: 38, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "dms", style: 0x50000000, ex_style: 0x00000000, x: 38, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 98, class_name: "BUTTON", text: "sin", style: 0x50000000, ex_style: 0x00000000, x: 38, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 99, class_name: "BUTTON", text: "cos", style: 0x50000000, ex_style: 0x00000000, x: 38, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 100, class_name: "BUTTON", text: "tan", style: 0x50000000, ex_style: 0x00000000, x: 38, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 122, class_name: "BUTTON", text: "(", style: 0x50000000, ex_style: 0x00000000, x: 64, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 117, class_name: "BUTTON", text: "Exp", style: 0x50000000, ex_style: 0x00000000, x: 64, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 95, class_name: "BUTTON", text: "x^y", style: 0x50000000, ex_style: 0x00000000, x: 64, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "x^3", style: 0x50000000, ex_style: 0x00000000, x: 64, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "x^2", style: 0x50000000, ex_style: 0x00000000, x: 64, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 123, class_name: "BUTTON", text: ")", style: 0x50000000, ex_style: 0x00000000, x: 90, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "ln", style: 0x50000000, ex_style: 0x00000000, x: 90, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "log", style: 0x50000000, ex_style: 0x00000000, x: 90, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "n!", style: 0x50000000, ex_style: 0x00000000, x: 90, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "1/x", style: 0x50000000, ex_style: 0x00000000, x: 90, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "MC", style: 0x50000000, ex_style: 0x00000000, x: 123, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "MR", style: 0x50000000, ex_style: 0x00000000, x: 123, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "MS", style: 0x50000000, ex_style: 0x00000000, x: 123, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "M+", style: 0x50000000, ex_style: 0x00000000, x: 123, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "pi", style: 0x50000000, ex_style: 0x00000000, x: 123, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 131, class_name: "BUTTON", text: "7", style: 0x50000000, ex_style: 0x00000000, x: 156, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 128, class_name: "BUTTON", text: "4", style: 0x50000000, ex_style: 0x00000000, x: 156, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 125, class_name: "BUTTON", text: "1", style: 0x50000000, ex_style: 0x00000000, x: 156, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 124, class_name: "BUTTON", text: "0", style: 0x50000000, ex_style: 0x00000000, x: 156, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 134, class_name: "BUTTON", text: "A", style: 0x50000000, ex_style: 0x00000000, x: 156, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 132, class_name: "BUTTON", text: "8", style: 0x50000000, ex_style: 0x00000000, x: 182, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 129, class_name: "BUTTON", text: "5", style: 0x50000000, ex_style: 0x00000000, x: 182, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 126, class_name: "BUTTON", text: "2", style: 0x50000000, ex_style: 0x00000000, x: 182, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 80, class_name: "BUTTON", text: "+/-", style: 0x50000000, ex_style: 0x00000000, x: 182, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 135, class_name: "BUTTON", text: "B", style: 0x50000000, ex_style: 0x00000000, x: 182, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 133, class_name: "BUTTON", text: "9", style: 0x50000000, ex_style: 0x00000000, x: 208, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 130, class_name: "BUTTON", text: "6", style: 0x50000000, ex_style: 0x00000000, x: 208, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 127, class_name: "BUTTON", text: "3", style: 0x50000000, ex_style: 0x00000000, x: 208, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 85, class_name: "BUTTON", text: ".", style: 0x50000000, ex_style: 0x00000000, x: 208, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 136, class_name: "BUTTON", text: "C", style: 0x50000000, ex_style: 0x00000000, x: 208, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 90, class_name: "BUTTON", text: "/", style: 0x50000000, ex_style: 0x00000000, x: 234, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 91, class_name: "BUTTON", text: "*", style: 0x50000000, ex_style: 0x00000000, x: 234, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 93, class_name: "BUTTON", text: "-", style: 0x50000000, ex_style: 0x00000000, x: 234, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 92, class_name: "BUTTON", text: "+", style: 0x50000000, ex_style: 0x00000000, x: 234, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 137, class_name: "BUTTON", text: "D", style: 0x50000000, ex_style: 0x00000000, x: 234, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 94, class_name: "BUTTON", text: "Mod", style: 0x50000000, ex_style: 0x00000000, x: 260, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 87, class_name: "BUTTON", text: "OR", style: 0x50000000, ex_style: 0x00000000, x: 260, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 89, class_name: "BUTTON", text: "Lsh", style: 0x50000000, ex_style: 0x00000000, x: 260, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "=", style: 0x50000000, ex_style: 0x00000000, x: 260, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 138, class_name: "BUTTON", text: "E", style: 0x50000000, ex_style: 0x00000000, x: 260, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 86, class_name: "BUTTON", text: "And", style: 0x50000000, ex_style: 0x00000000, x: 286, y: 60, cx: 24, cy: 18 },
    RecompControlSpec { id: 88, class_name: "BUTTON", text: "Xor", style: 0x50000000, ex_style: 0x00000000, x: 286, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: 97, class_name: "BUTTON", text: "Not", style: 0x50000000, ex_style: 0x00000000, x: 286, y: 100, cx: 24, cy: 18 },
    RecompControlSpec { id: 96, class_name: "BUTTON", text: "Int", style: 0x50000000, ex_style: 0x00000000, x: 286, y: 120, cx: 24, cy: 18 },
    RecompControlSpec { id: 139, class_name: "BUTTON", text: "F", style: 0x50000000, ex_style: 0x00000000, x: 286, y: 140, cx: 24, cy: 18 },
    RecompControlSpec { id: 83, class_name: "BUTTON", text: "Backspace", style: 0x50000000, ex_style: 0x00000000, x: 177, y: 38, cx: 43, cy: 18 },
    RecompControlSpec { id: 82, class_name: "BUTTON", text: "CE", style: 0x50000000, ex_style: 0x00000000, x: 222, y: 38, cx: 43, cy: 18 },
    RecompControlSpec { id: 81, class_name: "BUTTON", text: "C", style: 0x50000000, ex_style: 0x00000000, x: 267, y: 38, cx: 43, cy: 18 },
    RecompControlSpec { id: 401, class_name: "STATIC", text: "", style: 0x50020301, ex_style: 0x00000200, x: 126, y: 38, cx: 18, cy: 16 },
    RecompControlSpec { id: 402, class_name: "STATIC", text: "", style: 0x50020301, ex_style: 0x00000200, x: 93, y: 38, cx: 18, cy: 16 },
    RecompControlSpec { id: 1000, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 0, y: 162, cx: 1, cy: 1 },
];

pub const DIALOG_101_SCIENTIFIC: RecompDialogSpec = RecompDialogSpec {
    res_id: 101,
    title: "Calculator",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x00CA0040,
    ex_style: 0x00040000,
    x: -32768,
    y: 0,
    cx: 316,
    cy: 164,
    controls: DIALOG_101_SCIENTIFIC_CONTROLS,
};

const DIALOG_102_STANDARD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 403, class_name: "EDIT", text: "", style: 0x50810802, ex_style: 0x00000000, x: 5, y: 1, cx: 159, cy: 14 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "MC", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 45, cx: 24, cy: 18 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "MR", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 65, cx: 24, cy: 18 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "MS", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 85, cx: 24, cy: 18 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "M+", style: 0x50000000, ex_style: 0x00000000, x: 5, y: 105, cx: 24, cy: 18 },
    RecompControlSpec { id: 131, class_name: "BUTTON", text: "7", style: 0x50000000, ex_style: 0x00000000, x: 36, y: 45, cx: 24, cy: 18 },
    RecompControlSpec { id: 128, class_name: "BUTTON", text: "4", style: 0x50000000, ex_style: 0x00000000, x: 36, y: 65, cx: 24, cy: 18 },
    RecompControlSpec { id: 125, class_name: "BUTTON", text: "1", style: 0x50000000, ex_style: 0x00000000, x: 36, y: 85, cx: 24, cy: 18 },
    RecompControlSpec { id: 124, class_name: "BUTTON", text: "0", style: 0x50000000, ex_style: 0x00000000, x: 36, y: 105, cx: 24, cy: 18 },
    RecompControlSpec { id: 132, class_name: "BUTTON", text: "8", style: 0x50000000, ex_style: 0x00000000, x: 62, y: 45, cx: 24, cy: 18 },
    RecompControlSpec { id: 129, class_name: "BUTTON", text: "5", style: 0x50000000, ex_style: 0x00000000, x: 62, y: 65, cx: 24, cy: 18 },
    RecompControlSpec { id: 126, class_name: "BUTTON", text: "2", style: 0x50000000, ex_style: 0x00000000, x: 62, y: 85, cx: 24, cy: 18 },
    RecompControlSpec { id: 80, class_name: "BUTTON", text: "+/-", style: 0x50000000, ex_style: 0x00000000, x: 62, y: 105, cx: 24, cy: 18 },
    RecompControlSpec { id: 133, class_name: "BUTTON", text: "9", style: 0x50000000, ex_style: 0x00000000, x: 88, y: 45, cx: 24, cy: 18 },
    RecompControlSpec { id: 130, class_name: "BUTTON", text: "6", style: 0x50000000, ex_style: 0x00000000, x: 88, y: 65, cx: 24, cy: 18 },
    RecompControlSpec { id: 127, class_name: "BUTTON", text: "3", style: 0x50000000, ex_style: 0x00000000, x: 88, y: 85, cx: 24, cy: 18 },
    RecompControlSpec { id: 85, class_name: "BUTTON", text: ".", style: 0x50000000, ex_style: 0x00000000, x: 88, y: 105, cx: 24, cy: 18 },
    RecompControlSpec { id: 90, class_name: "BUTTON", text: "/", style: 0x50000000, ex_style: 0x00000000, x: 114, y: 45, cx: 24, cy: 18 },
    RecompControlSpec { id: 91, class_name: "BUTTON", text: "*", style: 0x50000000, ex_style: 0x00000000, x: 114, y: 65, cx: 24, cy: 18 },
    RecompControlSpec { id: 93, class_name: "BUTTON", text: "-", style: 0x50000000, ex_style: 0x00000000, x: 114, y: 85, cx: 24, cy: 18 },
    RecompControlSpec { id: 92, class_name: "BUTTON", text: "+", style: 0x50000000, ex_style: 0x00000000, x: 114, y: 105, cx: 24, cy: 18 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "=", style: 0x50000000, ex_style: 0x00000000, x: 140, y: 105, cx: 24, cy: 18 },
    RecompControlSpec { id: 83, class_name: "BUTTON", text: "Backspace", style: 0x50000000, ex_style: 0x00000000, x: 36, y: 23, cx: 42, cy: 18 },
    RecompControlSpec { id: 82, class_name: "BUTTON", text: "CE", style: 0x50000000, ex_style: 0x00000000, x: 80, y: 23, cx: 41, cy: 18 },
    RecompControlSpec { id: 81, class_name: "BUTTON", text: "C", style: 0x50000000, ex_style: 0x00000000, x: 123, y: 23, cx: 41, cy: 18 },
    RecompControlSpec { id: 401, class_name: "STATIC", text: "", style: 0x50020301, ex_style: 0x00000200, x: 8, y: 24, cx: 18, cy: 16 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "1/x", style: 0x50000000, ex_style: 0x00000000, x: 140, y: 85, cx: 24, cy: 18 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "sqt", style: 0x50000000, ex_style: 0x00000000, x: 140, y: 45, cx: 24, cy: 18 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "%", style: 0x50000000, ex_style: 0x00000000, x: 140, y: 65, cx: 24, cy: 18 },
    RecompControlSpec { id: 1000, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 0, y: 127, cx: 1, cy: 1 },
];

pub const DIALOG_102_STANDARD: RecompDialogSpec = RecompDialogSpec {
    res_id: 102,
    title: "Calculator",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x00CA0040,
    ex_style: 0x00040000,
    x: -32768,
    y: 0,
    cx: 169,
    cy: 129,
    controls: DIALOG_102_STANDARD_CONTROLS,
};

const DIALOG_103_STATISTICS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 407, class_name: "LISTBOX", text: "", style: 0x50A00001, ex_style: 0x00000000, x: 3, y: 3, cx: 140, cy: 50 },
    RecompControlSpec { id: 411, class_name: "BUTTON", text: "&RET", style: 0x50010001, ex_style: 0x00000000, x: 4, y: 58, cx: 28, cy: 14 },
    RecompControlSpec { id: 410, class_name: "BUTTON", text: "&LOAD", style: 0x50010000, ex_style: 0x00000000, x: 40, y: 58, cx: 28, cy: 14 },
    RecompControlSpec { id: 404, class_name: "BUTTON", text: "&CD", style: 0x50010000, ex_style: 0x00000000, x: 76, y: 58, cx: 28, cy: 14 },
    RecompControlSpec { id: 405, class_name: "BUTTON", text: "C&AD", style: 0x50010000, ex_style: 0x00000000, x: 112, y: 58, cx: 28, cy: 14 },
    RecompControlSpec { id: 409, class_name: "STATIC", text: "n=", style: 0x50020002, ex_style: 0x00000000, x: 0, y: 76, cx: 74, cy: 8 },
    RecompControlSpec { id: 408, class_name: "STATIC", text: "0", style: 0x50020000, ex_style: 0x00000000, x: 74, y: 76, cx: 32, cy: 8 },
];

pub const DIALOG_103_STATISTICS: RecompDialogSpec = RecompDialogSpec {
    res_id: 103,
    title: "Statistics Box",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C80040,
    ex_style: 0x00000400,
    x: 80,
    y: 80,
    cx: 146,
    cy: 86,
    controls: DIALOG_103_STATISTICS_CONTROLS,
};

const DIALOG_104_LONG_OP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "#32515", style: 0x50000003, ex_style: 0x00000000, x: 6, y: 6, cx: 20, cy: 20 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "The requested operation may take a very long time to complete.", style: 0x50020000, ex_style: 0x00000000, x: 34, y: 4, cx: 198, cy: 20 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Do you want to let the calculation continue, or stop the operation now?", style: 0x50020000, ex_style: 0x00000000, x: 34, y: 31, cx: 198, cy: 20 },
    RecompControlSpec { id: 4, class_name: "BUTTON", text: "&Continue", style: 0x50010001, ex_style: 0x00000000, x: 73, y: 52, cx: 40, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "&Stop", style: 0x50010000, ex_style: 0x00000000, x: 119, y: 52, cx: 40, cy: 14 },
];

pub const DIALOG_104_LONG_OP: RecompDialogSpec = RecompDialogSpec {
    res_id: 104,
    title: "Calculator",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 8,
    y: 18,
    cx: 240,
    cy: 70,
    controls: DIALOG_104_LONG_OP_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DIALOG_101_SCIENTIFIC,
    &DIALOG_102_STANDARD,
    &DIALOG_103_STATISTICS,
    &DIALOG_104_LONG_OP,
];

pub const MENU_106_STANDARD: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 300, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 301, flags: 0x0080, text: "&Paste\tCtrl+V", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 305, flags: 0x0000, text: "S&tandard", children: &[] },
            RecompMenuItem { id: 304, flags: 0x0000, text: "&Scientific", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 303, flags: 0x0080, text: "D&igit grouping", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 317, flags: 0x0000, text: "&Help Topics ", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 302, flags: 0x0080, text: "&About Calculator", children: &[] },
        ],
    },
];

pub const MENU_107_SCIENTIFIC_DEC: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 300, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 301, flags: 0x0080, text: "&Paste\tCtrl+V", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 305, flags: 0x0000, text: "S&tandard", children: &[] },
            RecompMenuItem { id: 304, flags: 0x0000, text: "&Scientific", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 306, flags: 0x0000, text: "&Hex\tF5", children: &[] },
            RecompMenuItem { id: 307, flags: 0x0000, text: "&Decimal\tF6", children: &[] },
            RecompMenuItem { id: 308, flags: 0x0000, text: "&Octal\tF7", children: &[] },
            RecompMenuItem { id: 309, flags: 0x0000, text: "&Binary\tF8", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 314, flags: 0x0000, text: "D&egrees\tF2", children: &[] },
            RecompMenuItem { id: 315, flags: 0x0000, text: "&Radians\tF3", children: &[] },
            RecompMenuItem { id: 316, flags: 0x0000, text: "&Grads\tF4", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 303, flags: 0x0080, text: "D&igit grouping", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 317, flags: 0x0000, text: "&Help Topics ", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 302, flags: 0x0080, text: "&About Calculator", children: &[] },
        ],
    },
];

pub const MENU_108_SCIENTIFIC_NONDEC: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 300, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 301, flags: 0x0080, text: "&Paste\tCtrl+V", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 305, flags: 0x0000, text: "S&tandard", children: &[] },
            RecompMenuItem { id: 304, flags: 0x0000, text: "&Scientific", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 306, flags: 0x0000, text: "&Hex\tF5", children: &[] },
            RecompMenuItem { id: 307, flags: 0x0000, text: "&Decimal\tF6", children: &[] },
            RecompMenuItem { id: 308, flags: 0x0000, text: "&Octal\tF7", children: &[] },
            RecompMenuItem { id: 309, flags: 0x0000, text: "&Binary\tF8", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 310, flags: 0x0000, text: "&Qword\tF12", children: &[] },
            RecompMenuItem { id: 311, flags: 0x0000, text: "Dwo&rd\tF2", children: &[] },
            RecompMenuItem { id: 312, flags: 0x0000, text: "&Word\tF3", children: &[] },
            RecompMenuItem { id: 313, flags: 0x0000, text: "B&yte\tF4", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 303, flags: 0x0080, text: "D&igit grouping", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 317, flags: 0x0000, text: "&Help Topics ", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 302, flags: 0x0080, text: "&About Calculator", children: &[] },
        ],
    },
];

pub const MENU_109_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem { id: 8, flags: 0x0080, text: "&What's This?", children: &[] },
        ],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (106, MENU_106_STANDARD),
    (107, MENU_107_SCIENTIFIC_DEC),
    (108, MENU_108_SCIENTIFIC_NONDEC),
    (109, MENU_109_CONTEXT),
];

pub const ACCELERATORS_105: &[RecompAccel] = &[
    RecompAccel { virt: 0, key: 48, cmd: 124 },
    RecompAccel { virt: 0, key: 49, cmd: 125 },
    RecompAccel { virt: 0, key: 50, cmd: 126 },
    RecompAccel { virt: 0, key: 51, cmd: 127 },
    RecompAccel { virt: 0, key: 52, cmd: 128 },
    RecompAccel { virt: 0, key: 53, cmd: 129 },
    RecompAccel { virt: 0, key: 54, cmd: 130 },
    RecompAccel { virt: 0, key: 55, cmd: 131 },
    RecompAccel { virt: 0, key: 56, cmd: 132 },
    RecompAccel { virt: 0, key: 57, cmd: 133 },
    RecompAccel { virt: 1, key: 65, cmd: 134 },
    RecompAccel { virt: 1, key: 66, cmd: 135 },
    RecompAccel { virt: 1, key: 67, cmd: 136 },
    RecompAccel { virt: 1, key: 68, cmd: 137 },
    RecompAccel { virt: 1, key: 69, cmd: 138 },
    RecompAccel { virt: 1, key: 70, cmd: 139 },
    RecompAccel { virt: 0, key: 33, cmd: 106 },
    RecompAccel { virt: 1, key: 83, cmd: 98 },
    RecompAccel { virt: 1, key: 79, cmd: 99 },
    RecompAccel { virt: 1, key: 84, cmd: 100 },
    RecompAccel { virt: 1, key: 82, cmd: 107 },
    RecompAccel { virt: 1, key: 89, cmd: 95 },
    RecompAccel { virt: 0, key: 35, cmd: 105 },
    RecompAccel { virt: 0, key: 64, cmd: 104 },
    RecompAccel { virt: 1, key: 77, cmd: 108 },
    RecompAccel { virt: 1, key: 78, cmd: 101 },
    RecompAccel { virt: 1, key: 76, cmd: 102 },
    RecompAccel { virt: 1, key: 86, cmd: 110 },
    RecompAccel { virt: 1, key: 88, cmd: 117 },
    RecompAccel { virt: 1, key: 73, cmd: 140 },
    RecompAccel { virt: 1, key: 72, cmd: 141 },
    RecompAccel { virt: 1, key: 80, cmd: 111 },
    RecompAccel { virt: 13, key: 75, cmd: 302 },
    RecompAccel { virt: 1, key: 8, cmd: 83 },
    RecompAccel { virt: 1, key: 46, cmd: 82 },
    RecompAccel { virt: 1, key: 27, cmd: 81 },
    RecompAccel { virt: 1, key: 113, cmd: 314 },
    RecompAccel { virt: 1, key: 114, cmd: 315 },
    RecompAccel { virt: 1, key: 115, cmd: 316 },
    RecompAccel { virt: 1, key: 116, cmd: 306 },
    RecompAccel { virt: 1, key: 117, cmd: 307 },
    RecompAccel { virt: 1, key: 118, cmd: 308 },
    RecompAccel { virt: 1, key: 119, cmd: 309 },
    RecompAccel { virt: 1, key: 120, cmd: 80 },
    RecompAccel { virt: 1, key: 123, cmd: 310 },
    RecompAccel { virt: 0, key: 19, cmd: 84 },
    RecompAccel { virt: 0, key: 13, cmd: 115 },
    RecompAccel { virt: 0, key: 16, cmd: 116 },
    RecompAccel { virt: 0, key: 12, cmd: 113 },
    RecompAccel { virt: 0, key: 18, cmd: 114 },
    RecompAccel { virt: 0, key: 1, cmd: 118 },
    RecompAccel { virt: 0, key: 20, cmd: 119 },
    RecompAccel { virt: 0, key: 4, cmd: 120 },
    RecompAccel { virt: 0, key: 47, cmd: 90 },
    RecompAccel { virt: 0, key: 42, cmd: 91 },
    RecompAccel { virt: 0, key: 37, cmd: 94 },
    RecompAccel { virt: 0, key: 45, cmd: 93 },
    RecompAccel { virt: 0, key: 61, cmd: 112 },
    RecompAccel { virt: 0, key: 43, cmd: 92 },
    RecompAccel { virt: 1, key: 107, cmd: 92 },
    RecompAccel { virt: 0, key: 38, cmd: 86 },
    RecompAccel { virt: 0, key: 124, cmd: 87 },
    RecompAccel { virt: 0, key: 126, cmd: 97 },
    RecompAccel { virt: 0, key: 94, cmd: 88 },
    RecompAccel { virt: 0, key: 40, cmd: 122 },
    RecompAccel { virt: 0, key: 41, cmd: 123 },
    RecompAccel { virt: 0, key: 59, cmd: 96 },
    RecompAccel { virt: 0, key: 60, cmd: 89 },
    RecompAccel { virt: 0, key: 46, cmd: 85 },
    RecompAccel { virt: 0, key: 44, cmd: 85 },
    RecompAccel { virt: 1, key: 13, cmd: 112 },
    RecompAccel { virt: 1, key: 45, cmd: 121 },
    RecompAccel { virt: 0, key: 3, cmd: 300 },
    RecompAccel { virt: 0, key: 22, cmd: 301 },
    RecompAccel { virt: 9, key: 45, cmd: 300 },
    RecompAccel { virt: 5, key: 45, cmd: 301 },
    RecompAccel { virt: 5, key: 65, cmd: 134 },
    RecompAccel { virt: 5, key: 66, cmd: 135 },
    RecompAccel { virt: 5, key: 67, cmd: 136 },
    RecompAccel { virt: 5, key: 68, cmd: 137 },
    RecompAccel { virt: 5, key: 69, cmd: 138 },
    RecompAccel { virt: 5, key: 70, cmd: 139 },
    RecompAccel { virt: 5, key: 83, cmd: 98 },
    RecompAccel { virt: 5, key: 79, cmd: 99 },
    RecompAccel { virt: 5, key: 84, cmd: 100 },
    RecompAccel { virt: 5, key: 82, cmd: 107 },
    RecompAccel { virt: 5, key: 89, cmd: 95 },
    RecompAccel { virt: 5, key: 77, cmd: 108 },
    RecompAccel { virt: 5, key: 78, cmd: 101 },
    RecompAccel { virt: 5, key: 76, cmd: 102 },
    RecompAccel { virt: 5, key: 86, cmd: 110 },
    RecompAccel { virt: 5, key: 88, cmd: 117 },
    RecompAccel { virt: 5, key: 73, cmd: 140 },
    RecompAccel { virt: 5, key: 72, cmd: 141 },
    RecompAccel { virt: 133, key: 80, cmd: 111 },
];

pub const STRINGS: &[(u32, &str)] = &[
    (0, "+/-"),
    (1, "C"),
    (2, "CE"),
    (3, "Backspace"),
    (4, "Sta"),
    (5, "."),
    (6, "And"),
    (7, "Or"),
    (8, "Xor"),
    (9, "Lsh"),
    (10, "/"),
    (11, "*"),
    (12, "+"),
    (13, "-"),
    (14, "Mod"),
    (15, "x^y"),
    (16, "Int"),
    (17, "Not"),
    (18, "sin"),
    (19, "cos"),
    (20, "tan"),
    (21, "ln"),
    (22, "log"),
    (23, "sqrt"),
    (24, "x^2"),
    (25, "x^3"),
    (26, "n!"),
    (27, "1/x"),
    (28, "dms"),
    (29, "%"),
    (30, "F-E"),
    (31, "pi"),
    (32, "="),
    (33, "MC"),
    (34, "MR"),
    (35, "MS"),
    (36, "M+"),
    (37, "Exp"),
    (38, "Ave"),
    (39, "Sum"),
    (40, "s"),
    (41, "Dat"),
    (42, "("),
    (43, ")"),
    (44, "0"),
    (45, "1"),
    (46, "2"),
    (47, "3"),
    (48, "4"),
    (49, "5"),
    (50, "6"),
    (51, "7"),
    (52, "8"),
    (53, "9"),
    (54, "A"),
    (55, "B"),
    (56, "C"),
    (57, "D"),
    (58, "E"),
    (59, "F"),
    (60, "Hex"),
    (61, "Dec"),
    (62, "Oct"),
    (63, "Bin"),
    (64, "Qword"),
    (65, "Dword"),
    (66, "Word"),
    (67, "Byte"),
    (68, "Degrees"),
    (69, "Radians"),
    (70, "Grads"),
    (71, "Cannot divide by zero."),
    (72, "Invalid input for function."),
    (73, "Result of function is undefined."),
    (74, "Error: Positive Infinity."),
    (75, "Error: Negative Infinity."),
    (76, "Operation was canceled."),
    (77, "Calc does not have enough memory to continue."),
    (78, "The requested function may take a very long time to complete.\rDo you want to abort the operation now?"),
    (79, "calc.hlp"),
    (80, "Cannot open Clipboard."),
    (81, "There is not enough memory for data.\rClose one or more programs, and then try again."),
    (82, "calc.chm"),
    (83, "Calculator"),
    (84, "Not Enough Memory"),
];

/// Live reassembled Windows 2000/XP Calculator (`calc.exe`) instance.
#[derive(Clone, Debug)]
pub struct Win2kXpCalcRecomp {
    pub mode: CalcMode,
    pub tree: RecompDialogTree,
    pub stats_dialog: Option<RecompDialogTree>,
    pub engine: CalcEngine,
    pub base_hwnd: u32,
    pub base_units: DialogBaseUnits,
    pub clipboard: String,
    pub about_requested: bool,
    pub help_requested: bool,
}

impl Win2kXpCalcRecomp {
    /// Creates a new Windows 2000/XP Calculator in Standard mode (dialog 102).
    pub fn new(base_hwnd: u32) -> Self {
        Self::with_mode(base_hwnd, CalcMode::Standard)
    }

    /// Creates a new Windows 2000/XP Calculator in the requested mode.
    pub fn with_mode(base_hwnd: u32, mode: CalcMode) -> Self {
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let spec = match mode {
            CalcMode::Standard => &DIALOG_102_STANDARD,
            CalcMode::Scientific => &DIALOG_101_SCIENTIFIC,
        };
        let tree = RecompDialogTree::from_spec(spec, base_hwnd, base_units);
        let mut calc = Self {
            mode,
            tree,
            stats_dialog: None,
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

    /// Switches between Standard (dialog 102) and Scientific (dialog 101), preserving state.
    pub fn set_mode(&mut self, mode: CalcMode) {
        if self.mode == mode {
            return;
        }
        self.mode = mode;
        if mode == CalcMode::Standard {
            self.engine.set_radix(Radix::Dec);
            self.stats_dialog = None;
        }
        let spec = match mode {
            CalcMode::Standard => &DIALOG_102_STANDARD,
            CalcMode::Scientific => &DIALOG_101_SCIENTIFIC,
        };
        self.tree = RecompDialogTree::from_spec(spec, self.base_hwnd, self.base_units);
        self.sync_controls();
    }

    /// Returns the active `RT_MENU` tree for the current mode and radix.
    pub fn active_menu(&self) -> &'static [RecompMenuItem] {
        match (self.mode, self.engine.radix) {
            (CalcMode::Standard, _) => MENU_106_STANDARD,
            (CalcMode::Scientific, Radix::Dec) => MENU_107_SCIENTIFIC_DEC,
            (CalcMode::Scientific, _) => MENU_108_SCIENTIFIC_NONDEC,
        }
    }

    /// Returns the current formatted text displayed in `IDC_DISPLAY` (403).
    pub fn display_text(&self) -> String {
        self.engine.display_text()
    }

    /// Translates a key event using `ACCELERATORS_105` and dispatches `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u32> {
        let masked_virt = virt & 0x7F;
        for accel in ACCELERATORS_105 {
            if (accel.virt & 0x7F) == masked_virt && accel.key == key {
                let cmd = accel.cmd as u32;
                self.wm_command(cmd);
                return Some(cmd);
            }
        }
        None
    }

    /// Hit-tests a client pixel coordinate against the dialog's child `HWND`s and dispatches.
    pub fn handle_click(&mut self, x: i32, y: i32) -> Option<u32> {
        let id = self.tree.hit_test_control(x, y)?;
        if id != u32::MAX && self.wm_command(id) {
            Some(id)
        } else {
            None
        }
    }

    /// Routes `WM_COMMAND(control_id)` through `CalcEngine` (`ProcessCommands`) and updates controls.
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
            IDC_PNT => {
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
            IDC_CHOP => {
                self.engine.int_part();
                true
            }
            IDC_COM => {
                self.engine.bitwise_not();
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
            IDC_STA => {
                if self.stats_dialog.is_none() {
                    self.stats_dialog = Some(RecompDialogTree::from_spec(
                        &DIALOG_103_STATISTICS,
                        self.base_hwnd + 0x200,
                        self.base_units,
                    ));
                }
                true
            }
            IDC_DATA => {
                self.engine.stats_add();
                true
            }
            IDC_AVE => {
                self.engine.stats_average();
                true
            }
            IDC_SUM => {
                self.engine.stats_sum();
                true
            }
            IDC_DEV => {
                self.engine.stats_stddev();
                true
            }
            IDC_STAT_CAD => {
                self.engine.stats_data.clear();
                true
            }
            IDC_STAT_CD => {
                self.engine.stats_data.pop();
                true
            }
            IDC_STAT_LOAD => {
                if let Some(&last) = self.engine.stats_data.last() {
                    self.engine.set_value(last);
                }
                true
            }
            IDC_STAT_RET => {
                self.stats_dialog = None;
                true
            }
            IDC_HEX => {
                self.engine.set_radix(Radix::Hex);
                true
            }
            IDC_DEC => {
                self.engine.set_radix(Radix::Dec);
                true
            }
            IDC_OCT => {
                self.engine.set_radix(Radix::Oct);
                true
            }
            IDC_BIN => {
                self.engine.set_radix(Radix::Bin);
                true
            }
            IDC_QWORD => {
                self.engine.set_word_width(WordWidth::Qword);
                true
            }
            IDC_DWORD => {
                self.engine.set_word_width(WordWidth::Dword);
                true
            }
            IDC_WORD => {
                self.engine.set_word_width(WordWidth::Word);
                true
            }
            IDC_BYTE => {
                self.engine.set_word_width(WordWidth::Byte);
                true
            }
            IDC_DEG => {
                self.engine.angle_mode = AngleMode::Degrees;
                true
            }
            IDC_RAD => {
                self.engine.angle_mode = AngleMode::Radians;
                true
            }
            IDC_GRAD => {
                self.engine.angle_mode = AngleMode::Grads;
                true
            }
            IDM_STANDARD => {
                self.set_mode(CalcMode::Standard);
                return true;
            }
            IDM_SCIENTIFIC => {
                self.set_mode(CalcMode::Scientific);
                return true;
            }
            IDM_DIGIT_GROUPING => {
                self.engine.digit_grouping = !self.engine.digit_grouping;
                true
            }
            IDM_COPY => {
                self.clipboard = self.engine.display_text();
                true
            }
            IDM_PASTE => {
                if let Ok(val) = self.clipboard.replace(',', "").trim().parse::<f64>() {
                    self.engine.set_value(val);
                    self.engine.entering_number = true;
                }
                true
            }
            IDM_ABOUT => {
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

    /// Synchronizes Win32 dialog control text, visibility, and check states with `CalcEngine`.
    pub fn sync_controls(&mut self) {
        let disp = self.engine.display_text();
        self.tree.set_dlg_item_text(IDC_DISPLAY, disp);
        self.tree.set_dlg_item_text(
            IDC_MEM_IND,
            if self.engine.has_memory { "M" } else { "" },
        );
        if self.mode == CalcMode::Scientific {
            let paren_text = if self.engine.paren_stack.is_empty() {
                String::new()
            } else {
                format!("(={}", self.engine.paren_stack.len())
            };
            self.tree.set_dlg_item_text(IDC_PAREN_IND, paren_text);

            let is_dec = self.engine.radix == Radix::Dec;
            for c in &mut self.tree.children {
                match c.control_id {
                    IDC_INV => c.checked = self.engine.inv,
                    IDC_HYP => c.checked = self.engine.hyp,
                    IDC_HEX => c.checked = self.engine.radix == Radix::Hex,
                    IDC_DEC => c.checked = self.engine.radix == Radix::Dec,
                    IDC_OCT => c.checked = self.engine.radix == Radix::Oct,
                    IDC_BIN => c.checked = self.engine.radix == Radix::Bin,
                    IDC_DEG => {
                        c.visible = is_dec;
                        c.checked = self.engine.angle_mode == AngleMode::Degrees;
                    }
                    IDC_RAD => {
                        c.visible = is_dec;
                        c.checked = self.engine.angle_mode == AngleMode::Radians;
                    }
                    IDC_GRAD => {
                        c.visible = is_dec;
                        c.checked = self.engine.angle_mode == AngleMode::Grads;
                    }
                    IDC_QWORD => {
                        c.visible = !is_dec;
                        c.checked = self.engine.word_width == WordWidth::Qword;
                    }
                    IDC_DWORD => {
                        c.visible = !is_dec;
                        c.checked = self.engine.word_width == WordWidth::Dword;
                    }
                    IDC_WORD => {
                        c.visible = !is_dec;
                        c.checked = self.engine.word_width == WordWidth::Word;
                    }
                    IDC_BYTE => {
                        c.visible = !is_dec;
                        c.checked = self.engine.word_width == WordWidth::Byte;
                    }
                    IDC_A..=IDC_F => {
                        c.enabled = self.engine.radix == Radix::Hex;
                    }
                    _ => {}
                }
            }
        }
        if let Some(stats) = &mut self.stats_dialog {
            stats.set_dlg_item_text(IDC_STAT_COUNT, self.engine.stats_data.len().to_string());
        }
    }

    /// Computes exact centered label placement for a visible push button in the
    /// active Win2K/XP Calculator dialog using `measure_text_px` and `text_height_px`.
    pub fn button_label_placement(&self, control_id: u32) -> Option<Win2kButtonLabelPlacement> {
        let ctrl = self
            .tree
            .children
            .iter()
            .find(|c| c.visible && c.control_id == control_id && c.class_name == "BUTTON")?;
        let bs_type = ctrl.style & 0x0000_000F;
        if bs_type == 0x03 || bs_type == 0x04 || bs_type == 0x07 || bs_type == 0x09 {
            return None;
        }
        let clean = ctrl.text.replace('&', "");
        let base_style = TextStyle::regular(11.0);
        let inner_w = (ctrl.rect.w - 4).max(1);
        let style = fit_button_style(&clean, base_style, inner_w);
        let tw = measure_text_px(&clean, style);
        let th = text_height_px(style);
        let tx = ctrl.rect.x + ((ctrl.rect.w - tw) / 2).max(2);
        let ty = ctrl.rect.y + ((ctrl.rect.h - th) / 2).max(1);
        Some(Win2kButtonLabelPlacement {
            rect: ctrl.rect,
            tx,
            ty,
            tw,
            th,
            style,
        })
    }

    /// Renders the active Calculator dialog at its exact `MapDialogRect` client dimensions.
    pub fn render_rgba32(&self) -> (u32, u32, Vec<u8>) {
        let w = self.tree.client_size.w.max(1) as u32;
        let h = self.tree.client_size.h.max(1) as u32;
        let buf = self.render_rgba32_sized(w, h);
        (w, h, buf)
    }

    /// Renders the active Calculator dialog into an explicit `(width, height)` RGBA32 buffer
    /// with `measure_text_px`-centered button labels and authentic NT 5.1 key colors.
    pub fn render_rgba32_sized(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        let fill_rect = |buf: &mut [u8], r: PxRect, rgba: [u8; 4]| {
            let x0 = r.x.max(0) as usize;
            let y0 = r.y.max(0) as usize;
            let x1 = (r.x + r.w).clamp(0, w as i32) as usize;
            let y1 = (r.y + r.h).clamp(0, h as i32) as usize;
            for py in y0..y1 {
                for px in x0..x1 {
                    let idx = (py * w + px) * 4;
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        };

        let draw_bevel = |buf: &mut [u8], r: PxRect, raised: bool| {
            let tl = if raised {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x80, 0x80, 0x80, 0xFF]
            };
            let br = if raised {
                [0x40, 0x40, 0x40, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            fill_rect(buf, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, tl);
            fill_rect(buf, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, tl);
            fill_rect(buf, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, br);
            fill_rect(buf, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, br);
        };

        for c in &self.tree.children {
            if !c.visible {
                continue;
            }
            let r = c.rect;
            match c.class_name {
                "BUTTON" => {
                    let bs_type = c.style & 0x0000_000F;
                    if bs_type == 0x07 {
                        // GroupBox
                        draw_bevel(&mut buf, r, false);
                    } else if bs_type == 0x03 || bs_type == 0x04 || bs_type == 0x09 {
                        // Checkbox or RadioButton
                        let box_sz = 10.min(r.h.max(6));
                        let box_y = r.y + ((r.h - box_sz) / 2).max(0);
                        let box_r = PxRect { x: r.x + 1, y: box_y, w: box_sz, h: box_sz };
                        fill_rect(&mut buf, box_r, [0xFF, 0xFF, 0xFF, 0xFF]);
                        draw_bevel(&mut buf, box_r, false);
                        if c.checked {
                            fill_rect(
                                &mut buf,
                                PxRect {
                                    x: box_r.x + 3,
                                    y: box_r.y + 3,
                                    w: (box_r.w - 6).max(2),
                                    h: (box_r.h - 6).max(2),
                                },
                                [0x00, 0x00, 0x00, 0xFF],
                            );
                        }
                        let clean = c.text.replace('&', "");
                        let style = TextStyle::regular(10.5);
                        let th = text_height_px(style);
                        let ty = r.y + ((r.h - th) / 2).max(0);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + box_sz + 4,
                            ty,
                            &clean,
                            if c.enabled { [0x00, 0x00, 0x00, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] },
                            style,
                            r.x + r.w - 1,
                        );
                    } else {
                        fill_rect(&mut buf, r, [0xD4, 0xD0, 0xC8, 0xFF]);
                        draw_bevel(&mut buf, r, true);
                        let clean = c.text.replace('&', "");
                        let base_style = TextStyle::regular(11.0);
                        let inner_w = (r.w - 4).max(1);
                        let style = fit_button_style(&clean, base_style, inner_w);
                        let tw = measure_text_px(&clean, style);
                        let th = text_height_px(style);
                        let tx = r.x + ((r.w - tw) / 2).max(2);
                        let ty = r.y + ((r.h - th) / 2).max(1);
                        let text_col = if !c.enabled {
                            [0x80, 0x80, 0x80, 0xFF]
                        } else if matches!(c.control_id, IDC_0..=IDC_9 | IDC_A..=IDC_F | IDC_SIGN | IDC_PNT) {
                            [0x00, 0x00, 0xFF, 0xFF]
                        } else if matches!(
                            c.control_id,
                            IDC_DIV | IDC_MUL | IDC_ADD | IDC_SUB | IDC_EQU | IDC_MC | IDC_MR | IDC_MS | IDC_MPLUS | IDC_CLEAR | IDC_CE | IDC_BACKSPACE
                        ) {
                            [0xFF, 0x00, 0x00, 0xFF]
                        } else {
                            [0x80, 0x00, 0x80, 0xFF]
                        };
                        draw_text_rgba32(&mut buf, w, tx, ty, &clean, text_col, style, r.x + r.w - 2);
                    }
                }
                "EDIT" => {
                    fill_rect(&mut buf, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_bevel(&mut buf, r, false);
                    if !c.text.is_empty() {
                        let style = TextStyle::regular(11.0);
                        let tw = measure_text_px(&c.text, style);
                        let th = text_height_px(style);
                        let tx = (r.x + r.w - tw - 4).max(r.x + 3);
                        let ty = r.y + ((r.h - th) / 2).max(1);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            tx,
                            ty,
                            &c.text,
                            [0x00, 0x00, 0x00, 0xFF],
                            style,
                            r.x + r.w - 3,
                        );
                    }
                }
                "STATIC" => {
                    if !c.text.is_empty() {
                        let style = TextStyle::regular(10.5);
                        let tw = measure_text_px(&c.text, style);
                        let th = text_height_px(style);
                        let tx = r.x + ((r.w - tw) / 2).max(1);
                        let ty = r.y + ((r.h - th) / 2).max(0);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            tx,
                            ty,
                            &c.text,
                            [0x00, 0x00, 0x00, 0xFF],
                            style,
                            r.x + r.w - 1,
                        );
                    }
                }
                _ => {}
            }
        }
        buf
    }
}

/// Exact centered text placement metrics for a Win2K/XP Calculator push button.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Win2kButtonLabelPlacement {
    pub rect: PxRect,
    pub tx: i32,
    pub ty: i32,
    pub tw: i32,
    pub th: i32,
    pub style: TextStyle,
}

impl Win2kButtonLabelPlacement {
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

