//! Windows XP Calculator (`calc.exe`, NT 5.1)
//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/calc_xp_c.c`.
//!
//! Covers:
//! - Exact Win32 `WM_*` messages, `VK_*` virtual keys, and NT 5.1 `calc.exe` `IDC_*` / `IDM_*` IDs
//! - Exact `RT_DIALOG` DLU geometry tables (Dialogs 101 Scientific, 102 Standard,
//!   103 Statistics Box, 104 Long Operation) and Win32 `MapDialogRect` / `MulDiv` math
//! - Control visibility, enabled-state gating, and pixel hit-testing
//! - Standard (immediate execution) and Scientific (operator precedence + 25-level parens)
//! - Hex / Dec / Oct / Bin radices and Qword / Dword / Word / Byte integer masking
//! - Deg / Rad / Grad trig, Inv / Hyp modifiers, dms, ln/exp, log/10^x, x^y, x^2, x^3, n!, 1/x, Int, Not, Lsh
//! - Memory register (`MC`, `MR`, `MS`, `M+`) and Statistics Box (`Sta`, `Dat`, `Ave`, `Sum`, `s`, `CD`, `CAD`, `LOAD`, `RET`)
//! - Display formatting with digit grouping and `WndProc` message dispatch

#![forbid(unsafe_code)]

// ---------------------------------------------------------------------------
// Win32 message and virtual key constants (1:1 with calc_xp_c.c)
// ---------------------------------------------------------------------------

pub const CALC_WM_CREATE: u32 = 0x0001;
pub const CALC_WM_DESTROY: u32 = 0x0002;
pub const CALC_WM_SIZE: u32 = 0x0005;
pub const CALC_WM_CLOSE: u32 = 0x0010;
pub const CALC_WM_KEYDOWN: u32 = 0x0100;
pub const CALC_WM_CHAR: u32 = 0x0102;
pub const CALC_WM_INITDIALOG: u32 = 0x0110;
pub const CALC_WM_COMMAND: u32 = 0x0111;
pub const CALC_WM_LBUTTONDOWN: u32 = 0x0201;
pub const CALC_WM_COPY: u32 = 0x0301;
pub const CALC_WM_PASTE: u32 = 0x0302;

pub const CALC_VK_BACK: u32 = 0x08;
pub const CALC_VK_RETURN: u32 = 0x0D;
pub const CALC_VK_ESCAPE: u32 = 0x1B;
pub const CALC_VK_DELETE: u32 = 0x2E;
pub const CALC_VK_F2: u32 = 0x71;
pub const CALC_VK_F3: u32 = 0x72;
pub const CALC_VK_F4: u32 = 0x73;
pub const CALC_VK_F5: u32 = 0x74;
pub const CALC_VK_F6: u32 = 0x75;
pub const CALC_VK_F7: u32 = 0x76;
pub const CALC_VK_F8: u32 = 0x77;
pub const CALC_VK_F9: u32 = 0x78;
pub const CALC_VK_F12: u32 = 0x7B;

// ---------------------------------------------------------------------------
// NT 5.1 calc.exe dialog, menu, and control resource IDs
// ---------------------------------------------------------------------------

pub const IDD_CALC_SCIENTIFIC: u32 = 101;
pub const IDD_CALC_STANDARD: u32 = 102;
pub const IDD_CALC_STATISTICS: u32 = 103;
pub const IDD_CALC_LONG_OP: u32 = 104;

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
pub const IDC_STAT_NLABEL: u32 = 409;
pub const IDC_STAT_LOAD: u32 = 410;
pub const IDC_STAT_RET: u32 = 411;
pub const IDC_SENTINEL: u32 = 1000;
pub const IDC_STATIC_NONE: u32 = 0xFFFF_FFFF;

// ---------------------------------------------------------------------------
// Engine limits and math constants
// ---------------------------------------------------------------------------

pub const CALC_PI: f64 = 3.141_592_653_589_793_238_46;
pub const CALC_TWO_PI: f64 = 6.283_185_307_179_586_476_92;
pub const CALC_MAX_PARENS: u8 = 25;
pub const CALC_MAX_OPS: usize = 64;
pub const CALC_MAX_STATS: usize = 256;
pub const CALC_MAX_INPUT: usize = 64;
pub const CALC_MAX_DISPLAY: usize = 128;

pub const CALC_DLU_DEFAULT_X: i32 = 6;
pub const CALC_DLU_DEFAULT_Y: i32 = 13;

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CalcMode {
    Standard = 0,
    Scientific = 1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CalcRadix {
    Bin = 2,
    Oct = 8,
    Dec = 10,
    Hex = 16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CalcWordWidth {
    Byte = 8,
    Word = 16,
    Dword = 32,
    Qword = 64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CalcAngleMode {
    Deg = 0,
    Rad = 1,
    Grad = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CalcError {
    None = 0,
    DivZero = 1,
    InvalidInput = 2,
    Overflow = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CalcBinaryOp {
    None = 0,
    Or = 1,
    Xor = 2,
    And = 3,
    Add = 4,
    Sub = 5,
    Mul = 6,
    Div = 7,
    Mod = 8,
    Lsh = 9,
    Rsh = 10,
    Pwr = 11,
    Root = 12,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CalcControlKind {
    Edit = 0,
    Button = 1,
    Checkbox = 2,
    Radio = 3,
    GroupBox = 4,
    Static = 5,
    ListBox = 6,
}

// ---------------------------------------------------------------------------
// DLU layout types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalcDluUnits {
    pub base_x: i32,
    pub base_y: i32,
}

impl Default for CalcDluUnits {
    fn default() -> Self {
        Self {
            base_x: CALC_DLU_DEFAULT_X,
            base_y: CALC_DLU_DEFAULT_Y,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalcDluRect {
    pub x: i32,
    pub y: i32,
    pub cx: i32,
    pub cy: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalcPxRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl CalcPxRect {
    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalcControlSpec {
    pub id: u32,
    pub kind: CalcControlKind,
    pub text: &'static str,
    pub x: i32,
    pub y: i32,
    pub cx: i32,
    pub cy: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalcDialogSpec {
    pub res_id: u32,
    pub title: &'static str,
    pub cx: i32,
    pub cy: i32,
    pub controls: &'static [CalcControlSpec],
}

// ---------------------------------------------------------------------------
// Exact NT 5.1 calc.exe RT_DIALOG control tables
// ---------------------------------------------------------------------------

pub const CALC_DIALOG_101_CONTROLS: &[CalcControlSpec] = &[
    CalcControlSpec { id: IDC_DISPLAY,     kind: CalcControlKind::Edit,     text: "",          x: 5,   y: 1,   cx: 305, cy: 14 },
    CalcControlSpec { id: IDC_HYP,         kind: CalcControlKind::Checkbox, text: "Hyp",       x: 49,  y: 41,  cx: 34,  cy: 10 },
    CalcControlSpec { id: IDC_INV,         kind: CalcControlKind::Checkbox, text: "Inv",       x: 8,   y: 41,  cx: 34,  cy: 10 },
    CalcControlSpec { id: IDC_STATIC_NONE, kind: CalcControlKind::GroupBox, text: "",          x: 5,   y: 34,  cx: 84,  cy: 20 },
    CalcControlSpec { id: IDC_STA,         kind: CalcControlKind::Button,   text: "Sta",       x: 5,   y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_HEX,         kind: CalcControlKind::Radio,    text: "Hex",       x: 8,   y: 21,  cx: 30,  cy: 10 },
    CalcControlSpec { id: IDC_DEC,         kind: CalcControlKind::Radio,    text: "Dec",       x: 41,  y: 21,  cx: 30,  cy: 10 },
    CalcControlSpec { id: IDC_OCT,         kind: CalcControlKind::Radio,    text: "Oct",       x: 74,  y: 21,  cx: 30,  cy: 10 },
    CalcControlSpec { id: IDC_BIN,         kind: CalcControlKind::Radio,    text: "Bin",       x: 107, y: 21,  cx: 30,  cy: 10 },
    CalcControlSpec { id: IDC_STATIC_NONE, kind: CalcControlKind::GroupBox, text: "",          x: 5,   y: 14,  cx: 141, cy: 20 },
    CalcControlSpec { id: IDC_STATIC_NONE, kind: CalcControlKind::GroupBox, text: "",          x: 147, y: 14,  cx: 163, cy: 20 },
    CalcControlSpec { id: IDC_DEG,         kind: CalcControlKind::Radio,    text: "Degrees",   x: 150, y: 21,  cx: 41,  cy: 10 },
    CalcControlSpec { id: IDC_RAD,         kind: CalcControlKind::Radio,    text: "Radians",   x: 204, y: 21,  cx: 41,  cy: 10 },
    CalcControlSpec { id: IDC_GRAD,        kind: CalcControlKind::Radio,    text: "Grads",     x: 258, y: 21,  cx: 41,  cy: 10 },
    CalcControlSpec { id: IDC_QWORD,       kind: CalcControlKind::Radio,    text: "Qword",     x: 150, y: 21,  cx: 38,  cy: 10 },
    CalcControlSpec { id: IDC_DWORD,       kind: CalcControlKind::Radio,    text: "Dword",     x: 190, y: 21,  cx: 38,  cy: 10 },
    CalcControlSpec { id: IDC_WORD,        kind: CalcControlKind::Radio,    text: "Word",      x: 230, y: 21,  cx: 38,  cy: 10 },
    CalcControlSpec { id: IDC_BYTE,        kind: CalcControlKind::Radio,    text: "Byte",      x: 270, y: 21,  cx: 38,  cy: 10 },
    CalcControlSpec { id: IDC_AVE,         kind: CalcControlKind::Button,   text: "Ave",       x: 5,   y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SUM,         kind: CalcControlKind::Button,   text: "Sum",       x: 5,   y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_DEV,         kind: CalcControlKind::Button,   text: "s",         x: 5,   y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_DATA,        kind: CalcControlKind::Button,   text: "Dat",       x: 5,   y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_FE,          kind: CalcControlKind::Button,   text: "F-E",       x: 38,  y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_DMS,         kind: CalcControlKind::Button,   text: "dms",       x: 38,  y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SIN,         kind: CalcControlKind::Button,   text: "sin",       x: 38,  y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_COS,         kind: CalcControlKind::Button,   text: "cos",       x: 38,  y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_TAN,         kind: CalcControlKind::Button,   text: "tan",       x: 38,  y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_OPENP,       kind: CalcControlKind::Button,   text: "(",         x: 64,  y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_EXP,         kind: CalcControlKind::Button,   text: "Exp",       x: 64,  y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_PWR,         kind: CalcControlKind::Button,   text: "x^y",       x: 64,  y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_CUB,         kind: CalcControlKind::Button,   text: "x^3",       x: 64,  y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SQR,         kind: CalcControlKind::Button,   text: "x^2",       x: 64,  y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_CLOSEP,      kind: CalcControlKind::Button,   text: ")",         x: 90,  y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_LN,          kind: CalcControlKind::Button,   text: "ln",        x: 90,  y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_LOG,         kind: CalcControlKind::Button,   text: "log",       x: 90,  y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_FAC,         kind: CalcControlKind::Button,   text: "n!",        x: 90,  y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_REC,         kind: CalcControlKind::Button,   text: "1/x",       x: 90,  y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MC,          kind: CalcControlKind::Button,   text: "MC",        x: 123, y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MR,          kind: CalcControlKind::Button,   text: "MR",        x: 123, y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MS,          kind: CalcControlKind::Button,   text: "MS",        x: 123, y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MPLUS,       kind: CalcControlKind::Button,   text: "M+",        x: 123, y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_PI,          kind: CalcControlKind::Button,   text: "pi",        x: 123, y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_7,           kind: CalcControlKind::Button,   text: "7",         x: 156, y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_4,           kind: CalcControlKind::Button,   text: "4",         x: 156, y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_1,           kind: CalcControlKind::Button,   text: "1",         x: 156, y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_0,           kind: CalcControlKind::Button,   text: "0",         x: 156, y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_A,           kind: CalcControlKind::Button,   text: "A",         x: 156, y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_8,           kind: CalcControlKind::Button,   text: "8",         x: 182, y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_5,           kind: CalcControlKind::Button,   text: "5",         x: 182, y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_2,           kind: CalcControlKind::Button,   text: "2",         x: 182, y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SIGN,        kind: CalcControlKind::Button,   text: "+/-",       x: 182, y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_B,           kind: CalcControlKind::Button,   text: "B",         x: 182, y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_9,           kind: CalcControlKind::Button,   text: "9",         x: 208, y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_6,           kind: CalcControlKind::Button,   text: "6",         x: 208, y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_3,           kind: CalcControlKind::Button,   text: "3",         x: 208, y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_PNT,         kind: CalcControlKind::Button,   text: ".",         x: 208, y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_C,           kind: CalcControlKind::Button,   text: "C",         x: 208, y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_DIV,         kind: CalcControlKind::Button,   text: "/",         x: 234, y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MUL,         kind: CalcControlKind::Button,   text: "*",         x: 234, y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SUB,         kind: CalcControlKind::Button,   text: "-",         x: 234, y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_ADD,         kind: CalcControlKind::Button,   text: "+",         x: 234, y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_D,           kind: CalcControlKind::Button,   text: "D",         x: 234, y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MOD,         kind: CalcControlKind::Button,   text: "Mod",       x: 260, y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_OR,          kind: CalcControlKind::Button,   text: "OR",        x: 260, y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_LSH,         kind: CalcControlKind::Button,   text: "Lsh",       x: 260, y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_EQU,         kind: CalcControlKind::Button,   text: "=",         x: 260, y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_E,           kind: CalcControlKind::Button,   text: "E",         x: 260, y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_AND,         kind: CalcControlKind::Button,   text: "And",       x: 286, y: 60,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_XOR,         kind: CalcControlKind::Button,   text: "Xor",       x: 286, y: 80,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_COM,         kind: CalcControlKind::Button,   text: "Not",       x: 286, y: 100, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_CHOP,        kind: CalcControlKind::Button,   text: "Int",       x: 286, y: 120, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_F,           kind: CalcControlKind::Button,   text: "F",         x: 286, y: 140, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_BACKSPACE,   kind: CalcControlKind::Button,   text: "Backspace", x: 177, y: 38,  cx: 43,  cy: 18 },
    CalcControlSpec { id: IDC_CE,          kind: CalcControlKind::Button,   text: "CE",        x: 222, y: 38,  cx: 43,  cy: 18 },
    CalcControlSpec { id: IDC_CLEAR,       kind: CalcControlKind::Button,   text: "C",         x: 267, y: 38,  cx: 43,  cy: 18 },
    CalcControlSpec { id: IDC_MEM_IND,     kind: CalcControlKind::Static,   text: "",          x: 126, y: 38,  cx: 18,  cy: 16 },
    CalcControlSpec { id: IDC_PAREN_IND,   kind: CalcControlKind::Static,   text: "",          x: 93,  y: 38,  cx: 18,  cy: 16 },
    CalcControlSpec { id: IDC_SENTINEL,    kind: CalcControlKind::Static,   text: "",          x: 0,   y: 162, cx: 1,   cy: 1 },
];

pub const CALC_DIALOG_102_CONTROLS: &[CalcControlSpec] = &[
    CalcControlSpec { id: IDC_DISPLAY,     kind: CalcControlKind::Edit,     text: "",          x: 5,   y: 1,   cx: 159, cy: 14 },
    CalcControlSpec { id: IDC_MC,          kind: CalcControlKind::Button,   text: "MC",        x: 5,   y: 45,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MR,          kind: CalcControlKind::Button,   text: "MR",        x: 5,   y: 65,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MS,          kind: CalcControlKind::Button,   text: "MS",        x: 5,   y: 85,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MPLUS,       kind: CalcControlKind::Button,   text: "M+",        x: 5,   y: 105, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_7,           kind: CalcControlKind::Button,   text: "7",         x: 36,  y: 45,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_4,           kind: CalcControlKind::Button,   text: "4",         x: 36,  y: 65,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_1,           kind: CalcControlKind::Button,   text: "1",         x: 36,  y: 85,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_0,           kind: CalcControlKind::Button,   text: "0",         x: 36,  y: 105, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_8,           kind: CalcControlKind::Button,   text: "8",         x: 62,  y: 45,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_5,           kind: CalcControlKind::Button,   text: "5",         x: 62,  y: 65,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_2,           kind: CalcControlKind::Button,   text: "2",         x: 62,  y: 85,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SIGN,        kind: CalcControlKind::Button,   text: "+/-",       x: 62,  y: 105, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_9,           kind: CalcControlKind::Button,   text: "9",         x: 88,  y: 45,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_6,           kind: CalcControlKind::Button,   text: "6",         x: 88,  y: 65,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_3,           kind: CalcControlKind::Button,   text: "3",         x: 88,  y: 85,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_PNT,         kind: CalcControlKind::Button,   text: ".",         x: 88,  y: 105, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_DIV,         kind: CalcControlKind::Button,   text: "/",         x: 114, y: 45,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_MUL,         kind: CalcControlKind::Button,   text: "*",         x: 114, y: 65,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SUB,         kind: CalcControlKind::Button,   text: "-",         x: 114, y: 85,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_ADD,         kind: CalcControlKind::Button,   text: "+",         x: 114, y: 105, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_EQU,         kind: CalcControlKind::Button,   text: "=",         x: 140, y: 105, cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_BACKSPACE,   kind: CalcControlKind::Button,   text: "Backspace", x: 36,  y: 23,  cx: 42,  cy: 18 },
    CalcControlSpec { id: IDC_CE,          kind: CalcControlKind::Button,   text: "CE",        x: 80,  y: 23,  cx: 41,  cy: 18 },
    CalcControlSpec { id: IDC_CLEAR,       kind: CalcControlKind::Button,   text: "C",         x: 123, y: 23,  cx: 41,  cy: 18 },
    CalcControlSpec { id: IDC_MEM_IND,     kind: CalcControlKind::Static,   text: "",          x: 8,   y: 24,  cx: 18,  cy: 16 },
    CalcControlSpec { id: IDC_REC,         kind: CalcControlKind::Button,   text: "1/x",       x: 140, y: 85,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SQRT,        kind: CalcControlKind::Button,   text: "sqrt",      x: 140, y: 45,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_PERCENT,     kind: CalcControlKind::Button,   text: "%",         x: 140, y: 65,  cx: 24,  cy: 18 },
    CalcControlSpec { id: IDC_SENTINEL,    kind: CalcControlKind::Static,   text: "",          x: 0,   y: 127, cx: 1,   cy: 1 },
];

pub const CALC_DIALOG_103_CONTROLS: &[CalcControlSpec] = &[
    CalcControlSpec { id: IDC_STAT_LIST,   kind: CalcControlKind::ListBox,  text: "",          x: 3,   y: 3,   cx: 140, cy: 50 },
    CalcControlSpec { id: IDC_STAT_RET,    kind: CalcControlKind::Button,   text: "&RET",      x: 4,   y: 58,  cx: 28,  cy: 14 },
    CalcControlSpec { id: IDC_STAT_LOAD,   kind: CalcControlKind::Button,   text: "&LOAD",     x: 40,  y: 58,  cx: 28,  cy: 14 },
    CalcControlSpec { id: IDC_STAT_CD,     kind: CalcControlKind::Button,   text: "&CD",       x: 76,  y: 58,  cx: 28,  cy: 14 },
    CalcControlSpec { id: IDC_STAT_CAD,    kind: CalcControlKind::Button,   text: "C&AD",      x: 112, y: 58,  cx: 28,  cy: 14 },
    CalcControlSpec { id: IDC_STAT_NLABEL, kind: CalcControlKind::Static,   text: "n=",        x: 0,   y: 76,  cx: 74,  cy: 8 },
    CalcControlSpec { id: IDC_STAT_COUNT,  kind: CalcControlKind::Static,   text: "0",         x: 74,  y: 76,  cx: 32,  cy: 8 },
];

pub const CALC_DIALOG_104_CONTROLS: &[CalcControlSpec] = &[
    CalcControlSpec { id: IDC_STATIC_NONE, kind: CalcControlKind::Static,   text: "#32515", x: 6, y: 6, cx: 20, cy: 20 },
    CalcControlSpec { id: IDC_STATIC_NONE, kind: CalcControlKind::Static,   text: "The requested operation may take a very long time to complete.", x: 34, y: 4, cx: 198, cy: 20 },
    CalcControlSpec { id: IDC_STATIC_NONE, kind: CalcControlKind::Static,   text: "Do you want to let the calculation continue, or stop the operation now?", x: 34, y: 31, cx: 198, cy: 20 },
    CalcControlSpec { id: 4,               kind: CalcControlKind::Button,   text: "&Continue", x: 73, y: 52, cx: 40, cy: 14 },
    CalcControlSpec { id: 2,               kind: CalcControlKind::Button,   text: "&Stop",     x: 119, y: 52, cx: 40, cy: 14 },
];

pub const CALC_DIALOG_101_SCIENTIFIC: CalcDialogSpec = CalcDialogSpec {
    res_id: IDD_CALC_SCIENTIFIC,
    title: "Calculator",
    cx: 316,
    cy: 164,
    controls: CALC_DIALOG_101_CONTROLS,
};

pub const CALC_DIALOG_102_STANDARD: CalcDialogSpec = CalcDialogSpec {
    res_id: IDD_CALC_STANDARD,
    title: "Calculator",
    cx: 169,
    cy: 129,
    controls: CALC_DIALOG_102_CONTROLS,
};

pub const CALC_DIALOG_103_STATISTICS: CalcDialogSpec = CalcDialogSpec {
    res_id: IDD_CALC_STATISTICS,
    title: "Statistics Box",
    cx: 146,
    cy: 86,
    controls: CALC_DIALOG_103_CONTROLS,
};

pub const CALC_DIALOG_104_LONG_OP: CalcDialogSpec = CalcDialogSpec {
    res_id: IDD_CALC_LONG_OP,
    title: "Calculator",
    cx: 240,
    cy: 70,
    controls: CALC_DIALOG_104_CONTROLS,
};

// ---------------------------------------------------------------------------
// Calculator state machine structures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CalcOpFrame {
    pub operand: f64,
    pub op: CalcBinaryOp,
    pub paren_depth: u8,
}

impl Default for CalcOpFrame {
    fn default() -> Self {
        Self {
            operand: 0.0,
            op: CalcBinaryOp::None,
            paren_depth: 0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct CalcXpState {
    pub mode: CalcMode,
    pub radix: CalcRadix,
    pub word_width: CalcWordWidth,
    pub angle_mode: CalcAngleMode,
    pub error: CalcError,

    pub inv: bool,
    pub hyp: bool,
    pub sci_notation: bool,
    pub digit_grouping: bool,

    pub current: f64,
    pub int_value: u64,

    pub entering: bool,
    pub has_decimal: bool,
    pub in_exponent: bool,
    pub exp_negative: bool,
    pub exp_value: i32,
    pub exp_digits: u32,
    pub input_buf: String,

    pub op_stack: [CalcOpFrame; CALC_MAX_OPS],
    pub op_depth: usize,
    pub paren_depth: u8,
    pub op_just_pressed: bool,

    pub last_op: CalcBinaryOp,
    pub last_rhs: f64,
    pub has_last_op: bool,

    pub memory: f64,
    pub has_memory: bool,

    pub stat_open: bool,
    pub stat_items: [f64; CALC_MAX_STATS],
    pub stat_count: usize,
    pub stat_selected: i32,

    pub dlu_units: CalcDluUnits,

    pub display_text: String,
    pub clipboard_text: String,
}

impl Default for CalcXpState {
    fn default() -> Self {
        let mut st = Self {
            mode: CalcMode::Standard,
            radix: CalcRadix::Dec,
            word_width: CalcWordWidth::Qword,
            angle_mode: CalcAngleMode::Deg,
            error: CalcError::None,
            inv: false,
            hyp: false,
            sci_notation: false,
            digit_grouping: false,
            current: 0.0,
            int_value: 0,
            entering: false,
            has_decimal: false,
            in_exponent: false,
            exp_negative: false,
            exp_value: 0,
            exp_digits: 0,
            input_buf: String::from("0"),
            op_stack: [CalcOpFrame::default(); CALC_MAX_OPS],
            op_depth: 0,
            paren_depth: 0,
            op_just_pressed: false,
            last_op: CalcBinaryOp::None,
            last_rhs: 0.0,
            has_last_op: false,
            memory: 0.0,
            has_memory: false,
            stat_open: false,
            stat_items: [0.0; CALC_MAX_STATS],
            stat_count: 0,
            stat_selected: -1,
            dlu_units: CalcDluUnits::default(),
            display_text: String::from("0"),
            clipboard_text: String::new(),
        };
        calc_refresh_display(&mut st);
        st
    }
}

// ---------------------------------------------------------------------------
// Exact Win32 MulDiv and MapDialogRect DLU layout math
// ---------------------------------------------------------------------------

pub fn calc_mul_div(number: i32, numerator: i32, denominator: i32) -> i32 {
    if denominator == 0 {
        return -1;
    }
    let prod = i64::from(number) * i64::from(numerator);
    let den = i64::from(denominator);
    let neg = (prod < 0) ^ (den < 0);
    let abs_prod = prod.unsigned_abs();
    let abs_den = den.unsigned_abs();
    let rounded = (abs_prod + (abs_den / 2)) / abs_den;
    if neg {
        if rounded > 2_147_483_648 {
            return i32::MIN;
        }
        if rounded == 2_147_483_648 {
            return i32::MIN;
        }
        -(rounded as i32)
    } else {
        if rounded > 2_147_483_647 {
            return i32::MAX;
        }
        rounded as i32
    }
}

pub fn calc_dlu_rect_to_px(dlu: CalcDluRect, units: CalcDluUnits) -> CalcPxRect {
    CalcPxRect {
        left: calc_mul_div(dlu.x, units.base_x, 4),
        top: calc_mul_div(dlu.y, units.base_y, 8),
        right: calc_mul_div(dlu.x + dlu.cx, units.base_x, 4),
        bottom: calc_mul_div(dlu.y + dlu.cy, units.base_y, 8),
    }
}

pub fn calc_dialog_spec_for_mode(mode: CalcMode) -> &'static CalcDialogSpec {
    match mode {
        CalcMode::Scientific => &CALC_DIALOG_101_SCIENTIFIC,
        CalcMode::Standard => &CALC_DIALOG_102_STANDARD,
    }
}

pub fn calc_dialog_spec_by_id(res_id: u32) -> Option<&'static CalcDialogSpec> {
    match res_id {
        IDD_CALC_SCIENTIFIC => Some(&CALC_DIALOG_101_SCIENTIFIC),
        IDD_CALC_STANDARD => Some(&CALC_DIALOG_102_STANDARD),
        IDD_CALC_STATISTICS => Some(&CALC_DIALOG_103_STATISTICS),
        IDD_CALC_LONG_OP => Some(&CALC_DIALOG_104_LONG_OP),
        _ => None,
    }
}

pub fn calc_dialog_client_px(spec: &CalcDialogSpec, units: CalcDluUnits) -> CalcPxRect {
    calc_dlu_rect_to_px(
        CalcDluRect {
            x: 0,
            y: 0,
            cx: spec.cx,
            cy: spec.cy,
        },
        units,
    )
}

pub fn calc_control_visible(mode: CalcMode, radix: CalcRadix, id: u32) -> bool {
    if mode == CalcMode::Standard {
        return true;
    }
    if id == IDC_DEG || id == IDC_RAD || id == IDC_GRAD {
        return radix == CalcRadix::Dec;
    }
    if id == IDC_QWORD || id == IDC_DWORD || id == IDC_WORD || id == IDC_BYTE {
        return radix != CalcRadix::Dec;
    }
    true
}

pub fn calc_control_enabled(st: &CalcXpState, id: u32) -> bool {
    if id == IDC_AVE || id == IDC_SUM || id == IDC_DEV || id == IDC_DATA {
        return st.stat_open;
    }
    if (IDC_0..=IDC_F).contains(&id) {
        let digit = id - IDC_0;
        return digit < (st.radix as u32);
    }
    if st.radix != CalcRadix::Dec {
        match id {
            IDC_PNT | IDC_FE | IDC_DMS | IDC_SIN | IDC_COS | IDC_TAN | IDC_EXP | IDC_LN
            | IDC_LOG | IDC_PI => return false,
            _ => {}
        }
    }
    true
}

pub fn calc_hit_test_px(st: &CalcXpState, px: i32, py: i32) -> u32 {
    let dlg = calc_dialog_spec_for_mode(st.mode);
    for c in dlg.controls {
        if c.kind == CalcControlKind::GroupBox
            || c.id == IDC_STATIC_NONE
            || c.id == IDC_SENTINEL
        {
            continue;
        }
        if !calc_control_visible(st.mode, st.radix, c.id) {
            continue;
        }
        let r = calc_dlu_rect_to_px(
            CalcDluRect {
                x: c.x,
                y: c.y,
                cx: c.cx,
                cy: c.cy,
            },
            st.dlu_units,
        );
        if px >= r.left && px < r.right && py >= r.top && py < r.bottom {
            return c.id;
        }
    }
    0
}

// ---------------------------------------------------------------------------
// Word-width masking and integer helpers
// ---------------------------------------------------------------------------

pub const fn calc_word_mask(width: CalcWordWidth) -> u64 {
    match width {
        CalcWordWidth::Byte => 0xFF,
        CalcWordWidth::Word => 0xFFFF,
        CalcWordWidth::Dword => 0xFFFF_FFFF,
        CalcWordWidth::Qword => 0xFFFF_FFFF_FFFF_FFFF,
    }
}

pub const fn calc_sign_extend(v: u64, width: CalcWordWidth) -> i64 {
    let masked = v & calc_word_mask(width);
    match width {
        CalcWordWidth::Byte => (masked as u8) as i8 as i64,
        CalcWordWidth::Word => (masked as u16) as i16 as i64,
        CalcWordWidth::Dword => (masked as u32) as i32 as i64,
        CalcWordWidth::Qword => masked as i64,
    }
}

pub fn calc_double_to_masked_u64(val: f64, width: CalcWordWidth) -> u64 {
    let t = val.trunc();
    let raw = if !t.is_finite() {
        0u64
    } else if t < 0.0 {
        (t as i64) as u64
    } else if t >= 18_446_744_073_709_551_616.0 {
        u64::MAX
    } else {
        t as u64
    };
    raw & calc_word_mask(width)
}

const fn calc_op_precedence(op: CalcBinaryOp) -> u8 {
    match op {
        CalcBinaryOp::Or | CalcBinaryOp::Xor => 1,
        CalcBinaryOp::And => 2,
        CalcBinaryOp::Add | CalcBinaryOp::Sub => 3,
        CalcBinaryOp::Mul
        | CalcBinaryOp::Div
        | CalcBinaryOp::Mod
        | CalcBinaryOp::Lsh
        | CalcBinaryOp::Rsh => 4,
        CalcBinaryOp::Pwr | CalcBinaryOp::Root => 5,
        CalcBinaryOp::None => 0,
    }
}

fn calc_angle_to_rad(v: f64, angle: CalcAngleMode) -> f64 {
    match angle {
        CalcAngleMode::Deg => v * (CALC_PI / 180.0),
        CalcAngleMode::Grad => v * (CALC_PI / 200.0),
        CalcAngleMode::Rad => v,
    }
}

fn calc_rad_to_angle(r: f64, angle: CalcAngleMode) -> f64 {
    match angle {
        CalcAngleMode::Deg => r * (180.0 / CALC_PI),
        CalcAngleMode::Grad => r * (200.0 / CALC_PI),
        CalcAngleMode::Rad => r,
    }
}

// ---------------------------------------------------------------------------
// Display formatting
// ---------------------------------------------------------------------------

fn calc_apply_grouping(src: &str, sep: char, group_size: usize) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len() + 16);
    let mut start = 0usize;

    if !bytes.is_empty() && (bytes[0] == b'-' || bytes[0] == b'+') {
        out.push(bytes[0] as char);
        start = 1;
    }

    let mut end = start;
    while end < bytes.len() && bytes[end] != b'.' && bytes[end] != b'e' && bytes[end] != b'E' {
        end += 1;
    }

    let int_digits = end - start;
    for i in 0..int_digits {
        if i > 0 && (int_digits - i).is_multiple_of(group_size) {
            out.push(sep);
        }
        out.push(bytes[start + i] as char);
    }

    out.push_str(&src[end..]);
    out
}

fn calc_format_radix_u64(val: u64, radix: CalcRadix, grouping: bool) -> String {
    const HEX_DIGITS: &[u8; 16] = b"0123456789ABCDEF";
    let base = radix as u64;
    let mut raw = String::new();
    if val == 0 {
        raw.push('0');
    } else {
        let mut digits = [0u8; 64];
        let mut pos = 0usize;
        let mut v = val;
        while v > 0 && pos < digits.len() {
            digits[pos] = HEX_DIGITS[(v % base) as usize];
            pos += 1;
            v /= base;
        }
        while pos > 0 {
            pos -= 1;
            raw.push(digits[pos] as char);
        }
    }

    if grouping {
        let grp = if radix == CalcRadix::Oct { 3 } else { 4 };
        calc_apply_grouping(&raw, ' ', grp)
    } else {
        raw
    }
}

fn calc_format_decimal_15g(val: f64) -> String {
    if val == 0.0 {
        return String::from("0");
    }
    let abs_val = val.abs();
    if !(1e-4..1e15).contains(&abs_val) {
        return calc_format_sci_12e(val);
    }
    let raw = format!("{val:.14}");
    if let Some(dot_idx) = raw.find('.') {
        let int_len = if raw.starts_with('-') {
            dot_idx - 1
        } else {
            dot_idx
        };
        let max_frac = 15usize.saturating_sub(int_len);
        let formatted = format!("{val:.max_frac$}");
        if formatted.contains('.') {
            let trimmed = formatted.trim_end_matches('0').trim_end_matches('.');
            if trimmed == "-0" {
                return String::from("0");
            }
            return trimmed.to_string();
        }
        formatted
    } else {
        raw
    }
}

fn calc_format_sci_12e(val: f64) -> String {
    let raw = format!("{val:.12e}");
    if let Some(e_idx) = raw.find('e') {
        let mant = &raw[..e_idx];
        let exp_str = &raw[e_idx + 1..];
        let exp_val: i32 = exp_str.parse().unwrap_or(0);
        let sign = if exp_val < 0 { '-' } else { '+' };
        format!("{mant}e{sign}{:02}", exp_val.abs())
    } else {
        raw
    }
}

pub fn calc_refresh_display(st: &mut CalcXpState) {
    if st.error != CalcError::None {
        st.display_text = match st.error {
            CalcError::DivZero => String::from("Cannot divide by zero."),
            CalcError::InvalidInput => String::from("Invalid input for function."),
            CalcError::Overflow | CalcError::None => {
                String::from("Result of function is undefined.")
            }
        };
        return;
    }

    if st.radix != CalcRadix::Dec {
        let v = st.int_value & calc_word_mask(st.word_width);
        st.display_text = calc_format_radix_u64(v, st.radix, st.digit_grouping);
        return;
    }

    if st.entering {
        let raw = if st.in_exponent {
            format!(
                "{}e{}{}",
                st.input_buf,
                if st.exp_negative { '-' } else { '+' },
                st.exp_value
            )
        } else {
            st.input_buf.clone()
        };
        st.display_text = if st.digit_grouping {
            calc_apply_grouping(&raw, ',', 3)
        } else {
            raw
        };
        return;
    }

    let val = if st.current == 0.0 { 0.0 } else { st.current };
    let abs_val = val.abs();
    let use_sci = st.sci_notation || (abs_val != 0.0 && !(1e-12..1e15).contains(&abs_val));
    let raw = if use_sci {
        calc_format_sci_12e(val)
    } else {
        calc_format_decimal_15g(val)
    };

    st.display_text = if st.digit_grouping && !use_sci {
        calc_apply_grouping(&raw, ',', 3)
    } else {
        raw
    };
}

// ---------------------------------------------------------------------------
// Input buffer commit and clear helpers
// ---------------------------------------------------------------------------

fn calc_parse_dec_input(st: &CalcXpState) -> f64 {
    let bytes = st.input_buf.as_bytes();
    let mut mant = 0.0f64;
    let mut neg = false;
    let mut i = 0usize;
    if !bytes.is_empty() && bytes[0] == b'-' {
        neg = true;
        i = 1;
    }
    let mut frac_div = 1.0f64;
    let mut after_dot = false;
    while i < bytes.len() {
        let ch = bytes[i];
        if ch == b'.' {
            after_dot = true;
        } else if ch.is_ascii_digit() {
            let d = (ch - b'0') as f64;
            if !after_dot {
                mant = mant * 10.0 + d;
            } else {
                frac_div *= 10.0;
                mant += d / frac_div;
            }
        }
        i += 1;
    }
    if neg {
        mant = -mant;
    }
    if st.in_exponent {
        let e = if st.exp_negative {
            -st.exp_value
        } else {
            st.exp_value
        };
        mant *= 10.0f64.powi(e);
    }
    mant
}

fn calc_commit_input(st: &mut CalcXpState) {
    if !st.entering {
        return;
    }
    if st.radix == CalcRadix::Dec {
        let v = calc_parse_dec_input(st);
        if !v.is_finite() {
            st.error = CalcError::Overflow;
            st.current = 0.0;
            st.int_value = 0;
        } else {
            st.current = v;
            st.int_value = calc_double_to_masked_u64(v, st.word_width);
        }
    } else {
        st.int_value &= calc_word_mask(st.word_width);
        st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
    }
    st.entering = false;
    st.has_decimal = false;
    st.in_exponent = false;
    st.exp_negative = false;
    st.exp_value = 0;
    st.exp_digits = 0;
}

fn calc_set_value(st: &mut CalcXpState, mut val: f64) {
    if !val.is_finite() {
        st.error = CalcError::Overflow;
        st.current = 0.0;
        st.int_value = 0;
        st.entering = false;
        return;
    }
    if val == 0.0 {
        val = 0.0;
    }
    st.entering = false;
    st.has_decimal = false;
    st.in_exponent = false;
    st.exp_negative = false;
    st.exp_value = 0;
    st.exp_digits = 0;
    if st.radix != CalcRadix::Dec {
        st.int_value = calc_double_to_masked_u64(val, st.word_width);
        st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
    } else {
        st.current = val;
        st.int_value = calc_double_to_masked_u64(val, st.word_width);
    }
}

// ---------------------------------------------------------------------------
// Binary and unary arithmetic core
// ---------------------------------------------------------------------------

fn calc_apply_binary(st: &mut CalcXpState, lhs: f64, op: CalcBinaryOp, rhs: f64) -> f64 {
    if st.radix != CalcRadix::Dec {
        let mask = calc_word_mask(st.word_width);
        let a = calc_double_to_masked_u64(lhs, st.word_width);
        let b = calc_double_to_masked_u64(rhs, st.word_width);
        let res = match op {
            CalcBinaryOp::Add => a.wrapping_add(b) & mask,
            CalcBinaryOp::Sub => a.wrapping_sub(b) & mask,
            CalcBinaryOp::Mul => a.wrapping_mul(b) & mask,
            CalcBinaryOp::Div => {
                if b == 0 {
                    st.error = CalcError::DivZero;
                    return 0.0;
                }
                (a / b) & mask
            }
            CalcBinaryOp::Mod => {
                if b == 0 {
                    st.error = CalcError::DivZero;
                    return 0.0;
                }
                (a % b) & mask
            }
            CalcBinaryOp::And => (a & b) & mask,
            CalcBinaryOp::Or => (a | b) & mask,
            CalcBinaryOp::Xor => (a ^ b) & mask,
            CalcBinaryOp::Lsh => {
                if b >= (st.word_width as u64) {
                    0
                } else {
                    (a << b) & mask
                }
            }
            CalcBinaryOp::Rsh => {
                if b >= (st.word_width as u64) {
                    0
                } else {
                    (a >> b) & mask
                }
            }
            CalcBinaryOp::Pwr => {
                let p = (a as f64).powf(b as f64);
                if !p.is_finite() {
                    st.error = CalcError::Overflow;
                    return 0.0;
                }
                calc_double_to_masked_u64(p, st.word_width)
            }
            CalcBinaryOp::Root => {
                if b == 0 {
                    st.error = CalcError::DivZero;
                    return 0.0;
                }
                let p = (a as f64).powf(1.0 / (b as f64));
                if !p.is_finite() {
                    st.error = CalcError::InvalidInput;
                    return 0.0;
                }
                calc_double_to_masked_u64(p, st.word_width)
            }
            CalcBinaryOp::None => b,
        };
        return calc_sign_extend(res, st.word_width) as f64;
    }

    let result = match op {
        CalcBinaryOp::Add => lhs + rhs,
        CalcBinaryOp::Sub => lhs - rhs,
        CalcBinaryOp::Mul => lhs * rhs,
        CalcBinaryOp::Div => {
            if rhs == 0.0 {
                st.error = CalcError::DivZero;
                return 0.0;
            }
            lhs / rhs
        }
        CalcBinaryOp::Mod => {
            if rhs == 0.0 {
                st.error = CalcError::DivZero;
                return 0.0;
            }
            lhs % rhs
        }
        CalcBinaryOp::And => {
            let ia = lhs.trunc() as i64;
            let ib = rhs.trunc() as i64;
            (ia & ib) as f64
        }
        CalcBinaryOp::Or => {
            let ia = lhs.trunc() as i64;
            let ib = rhs.trunc() as i64;
            (ia | ib) as f64
        }
        CalcBinaryOp::Xor => {
            let ia = lhs.trunc() as i64;
            let ib = rhs.trunc() as i64;
            (ia ^ ib) as f64
        }
        CalcBinaryOp::Lsh => {
            let ia = lhs.trunc() as i64;
            let ib = rhs.trunc() as i64;
            if !(0..63).contains(&ib) {
                0.0
            } else {
                ((ia as u64) << (ib as u32)) as f64
            }
        }
        CalcBinaryOp::Rsh => {
            let ia = lhs.trunc() as i64;
            let ib = rhs.trunc() as i64;
            if !(0..63).contains(&ib) {
                0.0
            } else {
                (ia >> (ib as u32)) as f64
            }
        }
        CalcBinaryOp::Pwr => {
            if lhs == 0.0 && rhs < 0.0 {
                st.error = CalcError::DivZero;
                return 0.0;
            }
            let r = lhs.powf(rhs);
            if r.is_nan() {
                st.error = CalcError::InvalidInput;
                return 0.0;
            }
            r
        }
        CalcBinaryOp::Root => {
            if rhs == 0.0 {
                st.error = CalcError::DivZero;
                return 0.0;
            }
            if lhs < 0.0 {
                let ir = rhs.trunc();
                if ir == rhs && ((ir as i64) % 2 != 0) {
                    -(-lhs).powf(1.0 / rhs)
                } else {
                    st.error = CalcError::InvalidInput;
                    return 0.0;
                }
            } else {
                lhs.powf(1.0 / rhs)
            }
        }
        CalcBinaryOp::None => rhs,
    };

    if !result.is_finite() {
        st.error = CalcError::Overflow;
        return 0.0;
    }
    result
}

fn calc_push_binary_op(st: &mut CalcXpState, op: CalcBinaryOp) {
    if st.error != CalcError::None {
        return;
    }
    calc_commit_input(st);
    if st.error != CalcError::None {
        return;
    }

    if st.op_just_pressed
        && st.op_depth > 0
        && st.op_stack[st.op_depth - 1].paren_depth == st.paren_depth
    {
        st.op_stack[st.op_depth - 1].op = op;
        return;
    }

    if st.mode == CalcMode::Standard {
        while st.op_depth > 0 {
            st.op_depth -= 1;
            let top = st.op_stack[st.op_depth];
            let res = calc_apply_binary(st, top.operand, top.op, st.current);
            if st.error != CalcError::None {
                return;
            }
            calc_set_value(st, res);
        }
    } else {
        let prec = calc_op_precedence(op);
        while st.op_depth > 0 {
            let top = st.op_stack[st.op_depth - 1];
            if top.paren_depth != st.paren_depth {
                break;
            }
            if calc_op_precedence(top.op) < prec {
                break;
            }
            st.op_depth -= 1;
            let res = calc_apply_binary(st, top.operand, top.op, st.current);
            if st.error != CalcError::None {
                return;
            }
            calc_set_value(st, res);
        }
    }

    if st.op_depth < CALC_MAX_OPS {
        st.op_stack[st.op_depth] = CalcOpFrame {
            operand: st.current,
            op,
            paren_depth: st.paren_depth,
        };
        st.op_depth += 1;
    }
    st.op_just_pressed = true;
}

fn calc_press_equals(st: &mut CalcXpState) {
    if st.error != CalcError::None {
        return;
    }
    calc_commit_input(st);
    if st.error != CalcError::None {
        return;
    }

    if st.op_depth > 0 {
        let rhs_for_repeat = st.current;
        let op_for_repeat = st.op_stack[st.op_depth - 1].op;
        while st.op_depth > 0 {
            st.op_depth -= 1;
            let top = st.op_stack[st.op_depth];
            let res = calc_apply_binary(st, top.operand, top.op, st.current);
            if st.error != CalcError::None {
                st.paren_depth = 0;
                return;
            }
            calc_set_value(st, res);
        }
        st.paren_depth = 0;
        st.last_op = op_for_repeat;
        st.last_rhs = rhs_for_repeat;
        st.has_last_op = true;
    } else if st.has_last_op {
        let res = calc_apply_binary(st, st.current, st.last_op, st.last_rhs);
        if st.error != CalcError::None {
            return;
        }
        calc_set_value(st, res);
    }
    st.op_just_pressed = false;
}

fn calc_press_digit(st: &mut CalcXpState, digit: u32) {
    if st.error != CalcError::None || digit >= (st.radix as u32) {
        return;
    }
    st.op_just_pressed = false;

    if st.radix != CalcRadix::Dec {
        let mask = calc_word_mask(st.word_width);
        let cur = if st.entering { st.int_value & mask } else { 0 };
        let base = st.radix as u64;
        let max_before = mask / base;
        if cur > max_before {
            return;
        }
        let next = cur * base + u64::from(digit);
        if (next & mask) != next {
            return;
        }
        st.int_value = next & mask;
        st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
        st.entering = true;
        return;
    }

    if st.in_exponent {
        if st.exp_digits < 3 {
            st.exp_value = st.exp_value * 10 + (digit as i32);
            st.exp_digits += 1;
        }
        return;
    }

    if !st.entering {
        st.entering = true;
        st.has_decimal = false;
        st.input_buf.clear();
    }

    let ch = char::from(b'0' + (digit as u8));
    if st.input_buf == "0" && !st.has_decimal {
        st.input_buf.clear();
        st.input_buf.push(ch);
        return;
    }
    if st.input_buf.len() + 1 < CALC_MAX_INPUT - 8 {
        st.input_buf.push(ch);
    }
}

fn calc_press_decimal_point(st: &mut CalcXpState) {
    if st.error != CalcError::None || st.radix != CalcRadix::Dec || st.in_exponent {
        return;
    }
    st.op_just_pressed = false;
    if !st.entering {
        st.entering = true;
        st.has_decimal = true;
        st.input_buf.clear();
        st.input_buf.push_str("0.");
        return;
    }
    if !st.has_decimal && st.input_buf.len() + 1 < CALC_MAX_INPUT - 8 {
        st.has_decimal = true;
        st.input_buf.push('.');
    }
}

fn calc_press_backspace(st: &mut CalcXpState) {
    if st.error != CalcError::None || !st.entering {
        return;
    }
    if st.radix != CalcRadix::Dec {
        st.int_value = (st.int_value & calc_word_mask(st.word_width)) / (st.radix as u64);
        st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
        return;
    }
    if st.in_exponent {
        if st.exp_digits > 0 {
            st.exp_value /= 10;
            st.exp_digits -= 1;
        } else {
            st.in_exponent = false;
            st.exp_negative = false;
        }
        return;
    }
    if let Some(removed) = st.input_buf.pop() {
        if removed == '.' {
            st.has_decimal = false;
        }
        if st.input_buf.is_empty() || st.input_buf == "-" {
            st.input_buf.clear();
            st.input_buf.push('0');
            st.has_decimal = false;
        }
    }
}

fn calc_press_sign(st: &mut CalcXpState) {
    if st.error != CalcError::None {
        return;
    }
    if st.radix != CalcRadix::Dec {
        let mask = calc_word_mask(st.word_width);
        st.int_value = 0u64.wrapping_sub(st.int_value & mask) & mask;
        st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
        return;
    }
    if st.entering && st.in_exponent {
        st.exp_negative = !st.exp_negative;
        return;
    }
    if st.entering {
        if st.input_buf.starts_with('-') {
            st.input_buf.remove(0);
        } else if st.input_buf != "0" && st.input_buf.len() + 1 < CALC_MAX_INPUT {
            st.input_buf.insert(0, '-');
        }
        return;
    }
    calc_set_value(st, -st.current);
}

fn calc_press_percent(st: &mut CalcXpState) {
    if st.error != CalcError::None || st.radix != CalcRadix::Dec {
        return;
    }
    calc_commit_input(st);
    if st.op_depth > 0 {
        let base = st.op_stack[st.op_depth - 1].operand;
        calc_set_value(st, (base * st.current) / 100.0);
    } else {
        calc_set_value(st, 0.0);
    }
    st.op_just_pressed = false;
}

fn calc_apply_trig(st: &mut CalcXpState, id: u32) {
    if st.error != CalcError::None || st.radix != CalcRadix::Dec {
        return;
    }
    calc_commit_input(st);
    let x = st.current;
    let inv = st.inv;
    let hyp = st.hyp;
    st.inv = false;
    st.hyp = false;

    let mut res = if !inv && !hyp {
        let rad = calc_angle_to_rad(x, st.angle_mode);
        if id == IDC_SIN {
            rad.sin()
        } else if id == IDC_COS {
            rad.cos()
        } else {
            let c = rad.cos();
            if c.abs() < 1e-15 {
                st.error = CalcError::InvalidInput;
                return;
            }
            rad.tan()
        }
    } else if inv && !hyp {
        if id == IDC_SIN {
            if !(-1.0..=1.0).contains(&x) {
                st.error = CalcError::InvalidInput;
                return;
            }
            calc_rad_to_angle(x.asin(), st.angle_mode)
        } else if id == IDC_COS {
            if !(-1.0..=1.0).contains(&x) {
                st.error = CalcError::InvalidInput;
                return;
            }
            calc_rad_to_angle(x.acos(), st.angle_mode)
        } else {
            calc_rad_to_angle(x.atan(), st.angle_mode)
        }
    } else if !inv && hyp {
        if id == IDC_SIN {
            x.sinh()
        } else if id == IDC_COS {
            x.cosh()
        } else {
            x.tanh()
        }
    } else if id == IDC_SIN {
        x.asinh()
    } else if id == IDC_COS {
        if x < 1.0 {
            st.error = CalcError::InvalidInput;
            return;
        }
        x.acosh()
    } else {
        if x <= -1.0 || x >= 1.0 {
            st.error = CalcError::InvalidInput;
            return;
        }
        x.atanh()
    };

    if res.abs() < 1e-15 {
        res = 0.0;
    }
    calc_set_value(st, res);
    st.op_just_pressed = false;
}

fn calc_apply_dms(st: &mut CalcXpState) {
    if st.error != CalcError::None || st.radix != CalcRadix::Dec {
        return;
    }
    calc_commit_input(st);
    let x = st.current;
    let inv = st.inv;
    st.inv = false;
    st.hyp = false;

    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    let res = if !inv {
        let mut deg = ax.floor();
        let rem_min = (ax - deg) * 60.0;
        let mut min = rem_min.floor();
        let mut sec = (rem_min - min) * 60.0;
        if sec >= 59.999_999_5 {
            sec = 0.0;
            min += 1.0;
            if min >= 60.0 {
                min = 0.0;
                deg += 1.0;
            }
        }
        sign * (deg + min / 100.0 + sec / 10_000.0)
    } else {
        let deg = ax.floor();
        let frac = (ax - deg) * 100.0;
        let min = (frac + 1e-12).floor();
        let sec = (frac - min) * 100.0;
        sign * (deg + min / 60.0 + sec / 3600.0)
    };
    calc_set_value(st, res);
    st.op_just_pressed = false;
}

fn calc_apply_factorial(st: &mut CalcXpState) {
    if st.error != CalcError::None {
        return;
    }
    calc_commit_input(st);
    let x = st.current;
    st.inv = false;
    st.hyp = false;

    if x < 0.0 || x.floor() != x {
        st.error = CalcError::InvalidInput;
        return;
    }
    if x > 170.0 {
        st.error = CalcError::Overflow;
        return;
    }
    let n = x as u32;
    let mut acc = 1.0f64;
    for i in 2..=n {
        acc *= f64::from(i);
    }
    calc_set_value(st, acc);
    st.op_just_pressed = false;
}

// ---------------------------------------------------------------------------
// Statistics Box operations
// ---------------------------------------------------------------------------

fn calc_stat_compute(st: &mut CalcXpState, id: u32) {
    if st.error != CalcError::None || !st.stat_open {
        return;
    }
    let inv = st.inv;
    st.inv = false;
    st.hyp = false;

    if st.stat_count == 0 {
        if id == IDC_SUM {
            calc_set_value(st, 0.0);
        } else {
            st.error = CalcError::InvalidInput;
        }
        return;
    }

    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    for i in 0..st.stat_count {
        let v = st.stat_items[i];
        sum += v;
        sum_sq += v * v;
    }

    let n = st.stat_count as f64;
    if id == IDC_SUM {
        calc_set_value(st, if inv { sum_sq } else { sum });
    } else if id == IDC_AVE {
        calc_set_value(st, (if inv { sum_sq } else { sum }) / n);
    } else if id == IDC_DEV {
        let mean = sum / n;
        let mut var_num = 0.0f64;
        for i in 0..st.stat_count {
            let d = st.stat_items[i] - mean;
            var_num += d * d;
        }
        if inv {
            calc_set_value(st, (var_num / n).sqrt());
        } else {
            if st.stat_count < 2 {
                st.error = CalcError::InvalidInput;
                return;
            }
            calc_set_value(st, (var_num / (n - 1.0)).sqrt());
        }
    }
    st.op_just_pressed = false;
}

// ---------------------------------------------------------------------------
// Lifecycle and reset
// ---------------------------------------------------------------------------

pub fn calc_xp_clear_all(st: &mut CalcXpState) {
    st.error = CalcError::None;
    st.inv = false;
    st.hyp = false;
    st.current = 0.0;
    st.int_value = 0;
    st.entering = false;
    st.has_decimal = false;
    st.in_exponent = false;
    st.exp_negative = false;
    st.exp_value = 0;
    st.exp_digits = 0;
    st.input_buf.clear();
    st.input_buf.push('0');
    st.op_depth = 0;
    st.paren_depth = 0;
    st.op_just_pressed = false;
    st.last_op = CalcBinaryOp::None;
    st.last_rhs = 0.0;
    st.has_last_op = false;
    calc_refresh_display(st);
}

pub fn calc_xp_clear_entry(st: &mut CalcXpState) {
    st.error = CalcError::None;
    st.current = 0.0;
    st.int_value = 0;
    st.entering = false;
    st.has_decimal = false;
    st.in_exponent = false;
    st.exp_negative = false;
    st.exp_value = 0;
    st.exp_digits = 0;
    st.input_buf.clear();
    st.input_buf.push('0');
    calc_refresh_display(st);
}

pub fn calc_xp_init(st: &mut CalcXpState) {
    *st = CalcXpState::default();
}

// ---------------------------------------------------------------------------
// Command, keyboard, paste, and WndProc dispatch
// ---------------------------------------------------------------------------

pub fn calc_xp_set_radix(st: &mut CalcXpState, new_radix: CalcRadix) {
    if st.error != CalcError::None {
        return;
    }
    calc_commit_input(st);
    if st.radix == CalcRadix::Dec && new_radix != CalcRadix::Dec {
        st.int_value = calc_double_to_masked_u64(st.current, st.word_width);
        st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
    } else if new_radix != CalcRadix::Dec {
        st.int_value &= calc_word_mask(st.word_width);
        st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
    }
    st.radix = new_radix;
    st.inv = false;
    st.hyp = false;
    calc_refresh_display(st);
}

pub fn calc_xp_set_word_width(st: &mut CalcXpState, width: CalcWordWidth) {
    if st.error != CalcError::None {
        return;
    }
    calc_commit_input(st);
    st.word_width = width;
    if st.radix != CalcRadix::Dec {
        st.int_value &= calc_word_mask(width);
        st.current = calc_sign_extend(st.int_value, width) as f64;
    }
    calc_refresh_display(st);
}

pub fn calc_xp_set_mode(st: &mut CalcXpState, new_mode: CalcMode) {
    if st.mode != new_mode {
        st.mode = new_mode;
        if new_mode == CalcMode::Standard {
            st.radix = CalcRadix::Dec;
            st.sci_notation = false;
            st.stat_open = false;
        }
        calc_xp_clear_all(st);
    }
}

pub fn calc_xp_handle_command(st: &mut CalcXpState, cmd_id: u32) -> bool {
    if (IDC_0..=IDC_F).contains(&cmd_id) {
        calc_press_digit(st, cmd_id - IDC_0);
        calc_refresh_display(st);
        return true;
    }

    match cmd_id {
        IDC_CLEAR => {
            calc_xp_clear_all(st);
            return true;
        }
        IDC_CE => {
            calc_xp_clear_entry(st);
            return true;
        }
        IDC_BACKSPACE => {
            calc_press_backspace(st);
            calc_refresh_display(st);
            return true;
        }
        IDC_SIGN => {
            calc_press_sign(st);
            calc_refresh_display(st);
            return true;
        }
        IDC_PNT => {
            calc_press_decimal_point(st);
            calc_refresh_display(st);
            return true;
        }
        IDC_ADD => calc_push_binary_op(st, CalcBinaryOp::Add),
        IDC_SUB => calc_push_binary_op(st, CalcBinaryOp::Sub),
        IDC_MUL => calc_push_binary_op(st, CalcBinaryOp::Mul),
        IDC_DIV => calc_push_binary_op(st, CalcBinaryOp::Div),
        IDC_MOD => calc_push_binary_op(st, CalcBinaryOp::Mod),
        IDC_AND => calc_push_binary_op(st, CalcBinaryOp::And),
        IDC_OR => calc_push_binary_op(st, CalcBinaryOp::Or),
        IDC_XOR => calc_push_binary_op(st, CalcBinaryOp::Xor),
        IDC_LSH => {
            let op = if st.inv {
                CalcBinaryOp::Rsh
            } else {
                CalcBinaryOp::Lsh
            };
            st.inv = false;
            st.hyp = false;
            calc_push_binary_op(st, op);
        }
        IDC_PWR => {
            let op = if st.inv {
                CalcBinaryOp::Root
            } else {
                CalcBinaryOp::Pwr
            };
            st.inv = false;
            st.hyp = false;
            calc_push_binary_op(st, op);
        }
        IDC_EQU => calc_press_equals(st),
        IDC_OPENP => {
            if st.error == CalcError::None
                && st.mode == CalcMode::Scientific
                && st.paren_depth < CALC_MAX_PARENS
            {
                st.paren_depth += 1;
                st.entering = false;
                st.op_just_pressed = false;
            }
        }
        IDC_CLOSEP => {
            if st.error == CalcError::None
                && st.mode == CalcMode::Scientific
                && st.paren_depth > 0
            {
                calc_commit_input(st);
                while st.op_depth > 0
                    && st.op_stack[st.op_depth - 1].paren_depth == st.paren_depth
                {
                    st.op_depth -= 1;
                    let top = st.op_stack[st.op_depth];
                    let res = calc_apply_binary(st, top.operand, top.op, st.current);
                    if st.error != CalcError::None {
                        break;
                    }
                    calc_set_value(st, res);
                }
                st.paren_depth -= 1;
                st.op_just_pressed = false;
            }
        }
        IDC_PERCENT => calc_press_percent(st),
        IDC_SQRT => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                if st.current < 0.0 {
                    st.error = CalcError::InvalidInput;
                } else {
                    calc_set_value(st, st.current.sqrt());
                }
                st.op_just_pressed = false;
            }
        }
        IDC_REC => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                if st.current == 0.0 {
                    st.error = CalcError::DivZero;
                } else {
                    calc_set_value(st, 1.0 / st.current);
                }
                st.inv = false;
                st.hyp = false;
                st.op_just_pressed = false;
            }
        }
        IDC_SQR => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                let inv = st.inv;
                st.inv = false;
                st.hyp = false;
                if inv {
                    if st.current < 0.0 {
                        st.error = CalcError::InvalidInput;
                    } else {
                        calc_set_value(st, st.current.sqrt());
                    }
                } else {
                    calc_set_value(st, st.current * st.current);
                }
                st.op_just_pressed = false;
            }
        }
        IDC_CUB => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                let inv = st.inv;
                st.inv = false;
                st.hyp = false;
                if inv {
                    calc_set_value(st, st.current.cbrt());
                } else {
                    calc_set_value(st, st.current * st.current * st.current);
                }
                st.op_just_pressed = false;
            }
        }
        IDC_LN => {
            if st.error == CalcError::None && st.radix == CalcRadix::Dec {
                calc_commit_input(st);
                let inv = st.inv;
                st.inv = false;
                st.hyp = false;
                if inv {
                    calc_set_value(st, st.current.exp());
                } else if st.current <= 0.0 {
                    st.error = CalcError::InvalidInput;
                } else {
                    calc_set_value(st, st.current.ln());
                }
                st.op_just_pressed = false;
            }
        }
        IDC_LOG => {
            if st.error == CalcError::None && st.radix == CalcRadix::Dec {
                calc_commit_input(st);
                let inv = st.inv;
                st.inv = false;
                st.hyp = false;
                if inv {
                    calc_set_value(st, 10.0f64.powf(st.current));
                } else if st.current <= 0.0 {
                    st.error = CalcError::InvalidInput;
                } else {
                    calc_set_value(st, st.current.log10());
                }
                st.op_just_pressed = false;
            }
        }
        IDC_FAC => calc_apply_factorial(st),
        IDC_SIN | IDC_COS | IDC_TAN => calc_apply_trig(st, cmd_id),
        IDC_DMS => calc_apply_dms(st),
        IDC_CHOP => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                let inv = st.inv;
                st.inv = false;
                st.hyp = false;
                let t = st.current.trunc();
                calc_set_value(st, if inv { st.current - t } else { t });
                st.op_just_pressed = false;
            }
        }
        IDC_COM => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                st.inv = false;
                st.hyp = false;
                if st.radix != CalcRadix::Dec {
                    let mask = calc_word_mask(st.word_width);
                    st.int_value = (!st.int_value) & mask;
                    st.current = calc_sign_extend(st.int_value, st.word_width) as f64;
                } else {
                    let iv = st.current.trunc() as i64;
                    calc_set_value(st, (!iv) as f64);
                }
                st.op_just_pressed = false;
            }
        }
        IDC_PI => {
            if st.error == CalcError::None && st.radix == CalcRadix::Dec {
                let inv = st.inv;
                st.inv = false;
                st.hyp = false;
                calc_set_value(st, if inv { CALC_TWO_PI } else { CALC_PI });
                st.op_just_pressed = false;
            }
        }
        IDC_FE => {
            if st.error == CalcError::None && st.radix == CalcRadix::Dec {
                calc_commit_input(st);
                st.sci_notation = !st.sci_notation;
            }
        }
        IDC_EXP => {
            if st.error == CalcError::None && st.radix == CalcRadix::Dec && !st.in_exponent {
                if !st.entering {
                    st.input_buf = calc_format_decimal_15g(st.current);
                    st.entering = true;
                }
                st.in_exponent = true;
                st.exp_negative = false;
                st.exp_value = 0;
                st.exp_digits = 0;
            }
        }
        IDC_INV => st.inv = !st.inv,
        IDC_HYP => st.hyp = !st.hyp,
        IDC_MC => {
            st.memory = 0.0;
            st.has_memory = false;
        }
        IDC_MR => {
            if st.error == CalcError::None {
                calc_set_value(st, st.memory);
                st.op_just_pressed = false;
            }
        }
        IDC_MS => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                st.memory = st.current;
                st.has_memory = true;
            }
        }
        IDC_MPLUS => {
            if st.error == CalcError::None {
                calc_commit_input(st);
                st.memory += st.current;
                st.has_memory = true;
            }
        }
        IDC_STA => {
            if st.mode == CalcMode::Scientific {
                st.stat_open = true;
            }
        }
        IDC_DATA => {
            if st.error == CalcError::None && st.stat_open && st.stat_count < CALC_MAX_STATS {
                calc_commit_input(st);
                st.stat_items[st.stat_count] = st.current;
                st.stat_count += 1;
                st.stat_selected = (st.stat_count - 1) as i32;
            }
        }
        IDC_AVE | IDC_SUM | IDC_DEV => calc_stat_compute(st, cmd_id),
        IDC_STAT_CD => {
            if st.stat_open
                && st.stat_count > 0
                && st.stat_selected >= 0
                && (st.stat_selected as usize) < st.stat_count
            {
                let idx = st.stat_selected as usize;
                for i in idx..(st.stat_count - 1) {
                    st.stat_items[i] = st.stat_items[i + 1];
                }
                st.stat_count -= 1;
                if st.stat_count == 0 {
                    st.stat_selected = -1;
                } else if (st.stat_selected as usize) >= st.stat_count {
                    st.stat_selected = (st.stat_count - 1) as i32;
                }
            }
        }
        IDC_STAT_CAD => {
            st.stat_count = 0;
            st.stat_selected = -1;
        }
        IDC_STAT_LOAD => {
            if st.stat_open
                && st.stat_selected >= 0
                && (st.stat_selected as usize) < st.stat_count
            {
                let val = st.stat_items[st.stat_selected as usize];
                calc_set_value(st, val);
                st.op_just_pressed = false;
            }
        }
        IDC_STAT_RET => {}
        IDM_STANDARD => {
            calc_xp_set_mode(st, CalcMode::Standard);
            return true;
        }
        IDM_SCIENTIFIC => {
            calc_xp_set_mode(st, CalcMode::Scientific);
            return true;
        }
        IDM_DIGIT_GROUPING => st.digit_grouping = !st.digit_grouping,
        IDC_HEX => {
            calc_xp_set_radix(st, CalcRadix::Hex);
            return true;
        }
        IDC_DEC => {
            calc_xp_set_radix(st, CalcRadix::Dec);
            return true;
        }
        IDC_OCT => {
            calc_xp_set_radix(st, CalcRadix::Oct);
            return true;
        }
        IDC_BIN => {
            calc_xp_set_radix(st, CalcRadix::Bin);
            return true;
        }
        IDC_QWORD => {
            calc_xp_set_word_width(st, CalcWordWidth::Qword);
            return true;
        }
        IDC_DWORD => {
            calc_xp_set_word_width(st, CalcWordWidth::Dword);
            return true;
        }
        IDC_WORD => {
            calc_xp_set_word_width(st, CalcWordWidth::Word);
            return true;
        }
        IDC_BYTE => {
            calc_xp_set_word_width(st, CalcWordWidth::Byte);
            return true;
        }
        IDC_DEG => st.angle_mode = CalcAngleMode::Deg,
        IDC_RAD => st.angle_mode = CalcAngleMode::Rad,
        IDC_GRAD => st.angle_mode = CalcAngleMode::Grad,
        IDM_COPY => {
            calc_refresh_display(st);
            st.clipboard_text = st.display_text.clone();
            return true;
        }
        IDM_PASTE => {
            let clip = st.clipboard_text.clone();
            for ch in clip.chars() {
                if ch.is_ascii_digit() {
                    calc_xp_handle_command(st, IDC_0 + u32::from(ch as u8 - b'0'));
                } else if ('a'..='f').contains(&ch) {
                    calc_xp_handle_command(st, IDC_A + u32::from(ch as u8 - b'a'));
                } else if ('A'..='F').contains(&ch) {
                    calc_xp_handle_command(st, IDC_A + u32::from(ch as u8 - b'A'));
                } else if ch == '.' {
                    calc_xp_handle_command(st, IDC_PNT);
                }
            }
            return true;
        }
        _ => return false,
    }

    calc_refresh_display(st);
    true
}

pub fn calc_xp_handle_key(st: &mut CalcXpState, vk: u32) -> bool {
    match vk {
        CALC_VK_BACK => calc_xp_handle_command(st, IDC_BACKSPACE),
        CALC_VK_RETURN => calc_xp_handle_command(st, IDC_EQU),
        CALC_VK_ESCAPE => calc_xp_handle_command(st, IDC_CLEAR),
        CALC_VK_DELETE => calc_xp_handle_command(st, IDC_CE),
        CALC_VK_F2 => calc_xp_handle_command(st, IDC_DEG),
        CALC_VK_F3 => calc_xp_handle_command(st, IDC_RAD),
        CALC_VK_F4 => calc_xp_handle_command(st, IDC_GRAD),
        CALC_VK_F5 => calc_xp_handle_command(st, IDC_HEX),
        CALC_VK_F6 => calc_xp_handle_command(st, IDC_DEC),
        CALC_VK_F7 => calc_xp_handle_command(st, IDC_OCT),
        CALC_VK_F8 => calc_xp_handle_command(st, IDC_BIN),
        CALC_VK_F9 => calc_xp_handle_command(st, IDC_SIGN),
        CALC_VK_F12 => calc_xp_handle_command(st, IDC_QWORD),
        _ => false,
    }
}

pub fn calc_xp_handle_char(st: &mut CalcXpState, ch: char) -> bool {
    if ch.is_ascii_digit() {
        return calc_xp_handle_command(st, IDC_0 + u32::from(ch as u8 - b'0'));
    }
    if ('A'..='F').contains(&ch) {
        return calc_xp_handle_command(st, IDC_A + u32::from(ch as u8 - b'A'));
    }
    if ('a'..='f').contains(&ch) {
        return calc_xp_handle_command(st, IDC_A + u32::from(ch as u8 - b'a'));
    }
    match ch {
        '.' => calc_xp_handle_command(st, IDC_PNT),
        '+' => calc_xp_handle_command(st, IDC_ADD),
        '-' => calc_xp_handle_command(st, IDC_SUB),
        '*' => calc_xp_handle_command(st, IDC_MUL),
        '/' => calc_xp_handle_command(st, IDC_DIV),
        '%' => calc_xp_handle_command(st, IDC_PERCENT),
        '=' => calc_xp_handle_command(st, IDC_EQU),
        '(' => calc_xp_handle_command(st, IDC_OPENP),
        ')' => calc_xp_handle_command(st, IDC_CLOSEP),
        '&' => calc_xp_handle_command(st, IDC_AND),
        '|' => calc_xp_handle_command(st, IDC_OR),
        '^' => calc_xp_handle_command(st, IDC_XOR),
        '~' => calc_xp_handle_command(st, IDC_COM),
        '!' => calc_xp_handle_command(st, IDC_FAC),
        'r' => calc_xp_handle_command(st, IDC_REC),
        '@' => calc_xp_handle_command(st, IDC_SQR),
        '#' => calc_xp_handle_command(st, IDC_CUB),
        'p' => calc_xp_handle_command(st, IDC_PI),
        'i' => calc_xp_handle_command(st, IDC_INV),
        'h' => calc_xp_handle_command(st, IDC_HYP),
        's' => calc_xp_handle_command(st, IDC_SIN),
        'o' => calc_xp_handle_command(st, IDC_COS),
        't' => calc_xp_handle_command(st, IDC_TAN),
        'n' => calc_xp_handle_command(st, IDC_LN),
        'l' => calc_xp_handle_command(st, IDC_LOG),
        'y' => calc_xp_handle_command(st, IDC_PWR),
        'v' => calc_xp_handle_command(st, IDC_FE),
        'x' => calc_xp_handle_command(st, IDC_EXP),
        'm' => calc_xp_handle_command(st, IDC_DMS),
        _ => false,
    }
}

pub fn calc_xp_wnd_proc(
    st: &mut CalcXpState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        CALC_WM_CREATE | CALC_WM_INITDIALOG => {
            calc_xp_init(st);
            1
        }
        CALC_WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u32;
            isize::from(calc_xp_handle_command(st, cmd_id))
        }
        CALC_WM_KEYDOWN => isize::from(calc_xp_handle_key(st, wparam as u32)),
        CALC_WM_CHAR => {
            let ch = (wparam & 0xFF) as u8 as char;
            isize::from(calc_xp_handle_char(st, ch))
        }
        CALC_WM_LBUTTONDOWN => {
            let px = i32::from((lparam & 0xFFFF) as i16);
            let py = i32::from(((lparam >> 16) & 0xFFFF) as i16);
            let hit = calc_hit_test_px(st, px, py);
            if hit != 0 && calc_control_enabled(st, hit) {
                isize::from(calc_xp_handle_command(st, hit))
            } else {
                0
            }
        }
        CALC_WM_COPY => isize::from(calc_xp_handle_command(st, IDM_COPY)),
        CALC_WM_PASTE => isize::from(calc_xp_handle_command(st, IDM_PASTE)),
        _ => 0,
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn type_chars(st: &mut CalcXpState, s: &str) {
        for ch in s.chars() {
            assert!(
                calc_xp_handle_char(st, ch),
                "unexpected unhandled char: {ch:?}"
            );
        }
    }

    fn approx_eq(a: f64, b: f64, eps: f64) -> bool {
        (a - b).abs() <= eps
    }

    #[test]
    fn test_dlu_mul_div_and_dialog_geometry() {
        assert_eq!(calc_mul_div(10, 6, 4), 15);
        assert_eq!(calc_mul_div(5, 6, 4), 8); // 7.5 rounds to 8
        assert_eq!(calc_mul_div(-5, 6, 4), -8);
        assert_eq!(calc_mul_div(10, 1, 0), -1);

        let units = CalcDluUnits::default(); // 6 x 13 (MS Shell Dlg 8pt)
        let std_px = calc_dialog_client_px(&CALC_DIALOG_102_STANDARD, units);
        assert_eq!(std_px.width(), calc_mul_div(169, 6, 4));
        assert_eq!(std_px.height(), calc_mul_div(129, 13, 8));

        let sci_px = calc_dialog_client_px(&CALC_DIALOG_101_SCIENTIFIC, units);
        assert_eq!(sci_px.width(), calc_mul_div(316, 6, 4));
        assert_eq!(sci_px.height(), calc_mul_div(164, 13, 8));

        assert_eq!(CALC_DIALOG_101_CONTROLS.len(), 78);
        assert_eq!(CALC_DIALOG_102_CONTROLS.len(), 30);
        assert_eq!(CALC_DIALOG_103_CONTROLS.len(), 7);
        assert_eq!(CALC_DIALOG_104_CONTROLS.len(), 5);
        assert_eq!(
            calc_dialog_spec_by_id(IDD_CALC_STATISTICS).unwrap().title,
            "Statistics Box"
        );
        assert!(calc_dialog_spec_by_id(999).is_none());
    }

    #[test]
    fn test_hit_testing_and_visibility_gating() {
        let mut st = CalcXpState::default();
        // Standard mode: hit-test button "7" at DLU (36, 45, 24, 18)
        let btn7 = calc_dlu_rect_to_px(
            CalcDluRect {
                x: 36,
                y: 45,
                cx: 24,
                cy: 18,
            },
            st.dlu_units,
        );
        let cx = (btn7.left + btn7.right) / 2;
        let cy = (btn7.top + btn7.bottom) / 2;
        assert_eq!(calc_hit_test_px(&st, cx, cy), IDC_7);

        // Click via WndProc WM_LBUTTONDOWN
        let lparam = ((cy as isize) << 16) | ((cx as isize) & 0xFFFF);
        assert_eq!(calc_xp_wnd_proc(&mut st, CALC_WM_LBUTTONDOWN, 0, lparam), 1);
        assert_eq!(st.display_text, "7");

        // Scientific mode: Dec shows Degrees at (150, 21), Hex shows Qword at (150, 21)
        calc_xp_set_mode(&mut st, CalcMode::Scientific);
        let radio = calc_dlu_rect_to_px(
            CalcDluRect {
                x: 150,
                y: 21,
                cx: 38,
                cy: 10,
            },
            st.dlu_units,
        );
        let rx = (radio.left + radio.right) / 2;
        let ry = (radio.top + radio.bottom) / 2;
        assert_eq!(calc_hit_test_px(&st, rx, ry), IDC_DEG);
        assert!(!calc_control_enabled(&st, IDC_A));
        assert!(!calc_control_enabled(&st, IDC_AVE));

        calc_xp_set_radix(&mut st, CalcRadix::Hex);
        assert_eq!(calc_hit_test_px(&st, rx, ry), IDC_QWORD);
        assert!(calc_control_enabled(&st, IDC_A));
        assert!(!calc_control_enabled(&st, IDC_SIN));
        assert!(!calc_control_enabled(&st, IDC_PNT));

        calc_xp_set_radix(&mut st, CalcRadix::Bin);
        assert!(calc_control_enabled(&st, IDC_0));
        assert!(calc_control_enabled(&st, IDC_1));
        assert!(!calc_control_enabled(&st, IDC_2));
    }

    #[test]
    fn test_standard_mode_arithmetic_and_percent() {
        let mut st = CalcXpState::default();
        // Immediate execution: 2 + 3 * 4 = 20
        type_chars(&mut st, "2+3*4=");
        assert_eq!(st.current, 20.0);
        assert_eq!(st.display_text, "20");

        // Repeated equals: 5 + 3 = 8, = 11, = 14
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "5+3===");
        assert_eq!(st.current, 14.0);

        // Percentage: 200 + 10 % = 220
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "200+10%=");
        assert_eq!(st.current, 220.0);

        // Backspace, CE, sign, 1/x, sqrt
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "123");
        calc_xp_handle_key(&mut st, CALC_VK_BACK);
        assert_eq!(st.display_text, "12");
        calc_xp_handle_command(&mut st, IDC_SIGN);
        assert_eq!(st.display_text, "-12");
        calc_xp_handle_command(&mut st, IDC_CE);
        assert_eq!(st.display_text, "0");

        type_chars(&mut st, "4");
        calc_xp_handle_command(&mut st, IDC_REC);
        assert_eq!(st.current, 0.25);
        calc_xp_handle_command(&mut st, IDC_SQRT);
        assert_eq!(st.current, 0.5);
    }

    #[test]
    fn test_scientific_precedence_and_parentheses() {
        let mut st = CalcXpState::default();
        calc_xp_set_mode(&mut st, CalcMode::Scientific);

        // Operator precedence: 2 + 3 * 4 = 14
        type_chars(&mut st, "2+3*4=");
        assert_eq!(st.current, 14.0);

        // Parentheses: (2 + 3) * (4 + 5) = 45
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "(2+3)*(4+5)=");
        assert_eq!(st.current, 45.0);
        assert_eq!(st.paren_depth, 0);

        // Nested parens: ((1 + 2) * (3 + 4)) + 5 = 26
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "((1+2)*(3+4))+5=");
        assert_eq!(st.current, 26.0);

        // Power and Inv+Power (nth root): 2^10 = 1024, 27^(1/3) = 3
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "2y10=");
        assert_eq!(st.current, 1024.0);

        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "27iy3=");
        assert!(approx_eq(st.current, 3.0, 1e-12));
    }

    #[test]
    fn test_trig_hyperbolic_logs_dms_factorial_and_pi() {
        let mut st = CalcXpState::default();
        calc_xp_set_mode(&mut st, CalcMode::Scientific);

        // sin(30 deg) = 0.5, asin(0.5) = 30 deg
        type_chars(&mut st, "30s");
        assert!(approx_eq(st.current, 0.5, 1e-12));
        type_chars(&mut st, "is");
        assert!(approx_eq(st.current, 30.0, 1e-12));

        // cos(pi rad) = -1
        calc_xp_clear_all(&mut st);
        calc_xp_handle_command(&mut st, IDC_RAD);
        type_chars(&mut st, "po");
        assert!(approx_eq(st.current, -1.0, 1e-12));

        // tan(50 grad) = 1
        calc_xp_clear_all(&mut st);
        calc_xp_handle_command(&mut st, IDC_GRAD);
        type_chars(&mut st, "50t");
        assert!(approx_eq(st.current, 1.0, 1e-12));

        // Hyperbolic: sinh(0) = 0, cosh(0) = 1, acosh(1) = 0
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "0ho");
        assert!(approx_eq(st.current, 1.0, 1e-12));
        type_chars(&mut st, "iho");
        assert!(approx_eq(st.current, 0.0, 1e-12));

        // ln / exp and log / 10^x
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "1in");
        assert!(approx_eq(st.current, std::f64::consts::E, 1e-12));
        type_chars(&mut st, "n");
        assert!(approx_eq(st.current, 1.0, 1e-12));

        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "3il");
        assert!(approx_eq(st.current, 1000.0, 1e-12));
        type_chars(&mut st, "l");
        assert!(approx_eq(st.current, 3.0, 1e-12));

        // DMS: 12.5 deg -> 12.30 (12 deg 30 min) -> Inv dms -> 12.5
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "12.5m");
        assert!(approx_eq(st.current, 12.3, 1e-9));
        type_chars(&mut st, "im");
        assert!(approx_eq(st.current, 12.5, 1e-9));

        // Factorial: 5! = 120, 0! = 1
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "5!");
        assert_eq!(st.current, 120.0);
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "0!");
        assert_eq!(st.current, 1.0);

        // Inv + pi = 2*pi
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "ip");
        assert!(approx_eq(st.current, CALC_TWO_PI, 1e-12));

        // Int / Inv+Int
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "7.75");
        calc_xp_handle_command(&mut st, IDC_INV);
        calc_xp_handle_command(&mut st, IDC_CHOP);
        assert!(approx_eq(st.current, 0.75, 1e-12));
    }

    #[test]
    fn test_programmer_radices_word_widths_and_bitwise() {
        let mut st = CalcXpState::default();
        calc_xp_set_mode(&mut st, CalcMode::Scientific);
        calc_xp_set_radix(&mut st, CalcRadix::Hex);
        calc_xp_set_word_width(&mut st, CalcWordWidth::Byte);

        // 0x0F AND 0x35 = 0x05
        type_chars(&mut st, "F&35=");
        assert_eq!(st.display_text, "5");

        // NOT 0x05 in Byte = 0xFA
        calc_xp_handle_command(&mut st, IDC_COM);
        assert_eq!(st.display_text, "FA");

        // 1 Lsh 4 = 0x10; Inv Lsh 2 = 0x04
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "1");
        calc_xp_handle_command(&mut st, IDC_LSH);
        type_chars(&mut st, "4=");
        assert_eq!(st.display_text, "10");
        calc_xp_handle_command(&mut st, IDC_INV);
        calc_xp_handle_command(&mut st, IDC_LSH);
        type_chars(&mut st, "2=");
        assert_eq!(st.display_text, "4");

        // -1 in Byte Hex = FF, in Word Hex = FFFF
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "1");
        calc_xp_handle_command(&mut st, IDC_SIGN);
        assert_eq!(st.display_text, "FF");
        calc_xp_set_word_width(&mut st, CalcWordWidth::Word);
        calc_xp_set_radix(&mut st, CalcRadix::Dec);
        assert_eq!(st.display_text, "255");
    }

    #[test]
    fn test_memory_and_statistics_box() {
        let mut st = CalcXpState::default();
        calc_xp_set_mode(&mut st, CalcMode::Scientific);

        // Memory: MS 10, M+ 5, MR -> 15, MC -> has_memory false
        type_chars(&mut st, "10");
        calc_xp_handle_command(&mut st, IDC_MS);
        assert!(st.has_memory);
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "5");
        calc_xp_handle_command(&mut st, IDC_MPLUS);
        calc_xp_clear_all(&mut st);
        calc_xp_handle_command(&mut st, IDC_MR);
        assert_eq!(st.current, 15.0);
        calc_xp_handle_command(&mut st, IDC_MC);
        assert!(!st.has_memory);

        // Statistics Box: items [2, 4, 4, 4, 5, 5, 7, 9] -> mean=5, pop stddev=2
        calc_xp_clear_all(&mut st);
        calc_xp_handle_command(&mut st, IDC_STA);
        assert!(st.stat_open);
        assert!(calc_control_enabled(&st, IDC_AVE));
        for &v in &[2, 4, 4, 4, 5, 5, 7, 9] {
            calc_xp_clear_entry(&mut st);
            type_chars(&mut st, &v.to_string());
            calc_xp_handle_command(&mut st, IDC_DATA);
        }
        assert_eq!(st.stat_count, 8);

        calc_xp_handle_command(&mut st, IDC_SUM);
        assert_eq!(st.current, 40.0);

        calc_xp_handle_command(&mut st, IDC_AVE);
        assert_eq!(st.current, 5.0);

        // Population stddev (Inv + s) = 2.0
        calc_xp_handle_command(&mut st, IDC_INV);
        calc_xp_handle_command(&mut st, IDC_DEV);
        assert!(approx_eq(st.current, 2.0, 1e-12));

        // CD deletes selected item (last = 9), LOAD loads new selected (7), CAD clears all
        calc_xp_handle_command(&mut st, IDC_STAT_CD);
        assert_eq!(st.stat_count, 7);
        calc_xp_handle_command(&mut st, IDC_STAT_LOAD);
        assert_eq!(st.current, 7.0);
        calc_xp_handle_command(&mut st, IDC_STAT_CAD);
        assert_eq!(st.stat_count, 0);
    }

    #[test]
    fn test_digit_grouping_exponent_clipboard_and_errors() {
        let mut st = CalcXpState::default();
        calc_xp_set_mode(&mut st, CalcMode::Scientific);
        calc_xp_handle_command(&mut st, IDM_DIGIT_GROUPING);

        type_chars(&mut st, "1234567");
        assert_eq!(st.display_text, "1,234,567");

        // Copy / Paste via WndProc
        assert_eq!(calc_xp_wnd_proc(&mut st, CALC_WM_COPY, 0, 0), 1);
        assert_eq!(st.clipboard_text, "1,234,567");
        calc_xp_clear_all(&mut st);
        assert_eq!(calc_xp_wnd_proc(&mut st, CALC_WM_PASTE, 0, 0), 1);
        assert_eq!(st.display_text, "1,234,567");

        // Exponent entry: 1.5 Exp +/- 3 = 0.0015
        calc_xp_clear_all(&mut st);
        calc_xp_handle_command(&mut st, IDM_DIGIT_GROUPING); // off
        type_chars(&mut st, "1.5x");
        calc_xp_handle_command(&mut st, IDC_SIGN);
        type_chars(&mut st, "3=");
        assert!(approx_eq(st.current, 0.0015, 1e-12));

        // Error messages
        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "5/0=");
        assert_eq!(st.error, CalcError::DivZero);
        assert_eq!(st.display_text, "Cannot divide by zero.");

        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "2");
        calc_xp_handle_command(&mut st, IDC_SIGN);
        calc_xp_handle_command(&mut st, IDC_SQRT);
        assert_eq!(st.error, CalcError::InvalidInput);
        assert_eq!(st.display_text, "Invalid input for function.");

        calc_xp_clear_all(&mut st);
        type_chars(&mut st, "171!");
        assert_eq!(st.error, CalcError::Overflow);
        assert_eq!(st.display_text, "Result of function is undefined.");
    }
}
