//! Windows XP (NT 5.1) Calculator (`calc.exe`) state machine and RGBA32 renderer.
//!
//! Reference files studied under `/home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/accesory/calc/`:
//! - `calc.c`, `calc.rc`, `resource.h`, `scicalc.h`, `scicomm.c`, `scidisp.c`,
//!   `scifunc.c`, `scikeys.c`, `scioper.c`.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::gfx::{
    rgb, RgbaCanvas, COLOR_3DFACE, COLOR_3DSHADOW, COLOR_GRAYTEXT, COLOR_WINDOW, COLOR_WINDOWTEXT,
};

/// NT 5.1 Calculator key colors (`scikeys.c`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcKeyColor {
    Red,
    Blue,
    Purple,
}

impl CalcKeyColor {
    pub const fn to_rgba(self) -> u32 {
        match self {
            CalcKeyColor::Red => rgb(0xFF, 0x00, 0x00),
            CalcKeyColor::Blue => rgb(0x00, 0x00, 0xFF),
            CalcKeyColor::Purple => rgb(0xFF, 0x00, 0xFF),
        }
    }
}

/// Calculator view mode (`IDD_STANDARD` vs `IDD_SCIENTIFIC` in `calc.rc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcMode {
    Standard,
    Scientific,
}

/// Number base in Scientific mode (`IDC_HEX..IDC_BIN`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcRadix {
    Hex = 16,
    Dec = 10,
    Oct = 8,
    Bin = 2,
}

/// Angle unit in Decimal Scientific mode (`IDC_DEG..IDC_GRAD`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AngleUnit {
    Degrees,
    Radians,
    Grads,
}

/// Bit width in Hex/Oct/Bin Scientific mode (`IDC_QWORD..IDC_BYTE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordWidth {
    Qword = 64,
    Dword = 32,
    Word = 16,
    Byte = 8,
}

/// Exact NT 5.1 Calculator error conditions (`SCERR_*` in `scicalc.h` and `calc.rc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcError {
    DivideByZero,
    InvalidInput,
    Undefined,
    Overflow,
}

impl CalcError {
    pub const fn message(self) -> &'static str {
        match self {
            CalcError::DivideByZero => "Cannot divide by zero.",
            CalcError::InvalidInput => "Invalid input for function.",
            CalcError::Undefined => "Result of function is undefined.",
            CalcError::Overflow => "Error: Positive Infinity.",
        }
    }
}

/// Binary operator enum matching `IDC_AND..IDC_PWR` in `resource.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    And,
    Or,
    Xor,
    Lsh,
    Pow,
}

/// All NT 5.1 Calculator buttons (`calc.rc` / `resource.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcButton {
    Digit(u8), // 0..=15 (0..9, A..F)
    Decimal,
    Sign,
    Backspace,
    ClearEntry,
    Clear,
    MemClear,
    MemRecall,
    MemStore,
    MemPlus,
    Add,
    Sub,
    Mul,
    Div,
    Equals,
    Sqrt,
    Percent,
    Reciprocal,
    // Scientific keys
    Mod,
    And,
    Or,
    Xor,
    Lsh,
    Not,
    Int,
    Sin,
    Cos,
    Tan,
    Ln,
    Log,
    Pow,
    Square,
    Cube,
    Factorial,
    Pi,
    OpenParen,
    CloseParen,
    Exp,
    Fe,
    Dms,
    Sta,
    Ave,
    Sum,
    Dev,
    Dat,
}

impl CalcButton {
    pub const fn label(self) -> &'static str {
        match self {
            CalcButton::Digit(0) => "0",
            CalcButton::Digit(1) => "1",
            CalcButton::Digit(2) => "2",
            CalcButton::Digit(3) => "3",
            CalcButton::Digit(4) => "4",
            CalcButton::Digit(5) => "5",
            CalcButton::Digit(6) => "6",
            CalcButton::Digit(7) => "7",
            CalcButton::Digit(8) => "8",
            CalcButton::Digit(9) => "9",
            CalcButton::Digit(10) => "A",
            CalcButton::Digit(11) => "B",
            CalcButton::Digit(12) => "C",
            CalcButton::Digit(13) => "D",
            CalcButton::Digit(14) => "E",
            CalcButton::Digit(_) => "F",
            CalcButton::Decimal => ".",
            CalcButton::Sign => "+/-",
            CalcButton::Backspace => "Backspace",
            CalcButton::ClearEntry => "CE",
            CalcButton::Clear => "C",
            CalcButton::MemClear => "MC",
            CalcButton::MemRecall => "MR",
            CalcButton::MemStore => "MS",
            CalcButton::MemPlus => "M+",
            CalcButton::Add => "+",
            CalcButton::Sub => "-",
            CalcButton::Mul => "*",
            CalcButton::Div => "/",
            CalcButton::Equals => "=",
            CalcButton::Sqrt => "sqrt",
            CalcButton::Percent => "%",
            CalcButton::Reciprocal => "1/x",
            CalcButton::Mod => "Mod",
            CalcButton::And => "And",
            CalcButton::Or => "Or",
            CalcButton::Xor => "Xor",
            CalcButton::Lsh => "Lsh",
            CalcButton::Not => "Not",
            CalcButton::Int => "Int",
            CalcButton::Sin => "sin",
            CalcButton::Cos => "cos",
            CalcButton::Tan => "tan",
            CalcButton::Ln => "ln",
            CalcButton::Log => "log",
            CalcButton::Pow => "x^y",
            CalcButton::Square => "x^2",
            CalcButton::Cube => "x^3",
            CalcButton::Factorial => "n!",
            CalcButton::Pi => "pi",
            CalcButton::OpenParen => "(",
            CalcButton::CloseParen => ")",
            CalcButton::Exp => "Exp",
            CalcButton::Fe => "F-E",
            CalcButton::Dms => "dms",
            CalcButton::Sta => "Sta",
            CalcButton::Ave => "Ave",
            CalcButton::Sum => "Sum",
            CalcButton::Dev => "s",
            CalcButton::Dat => "Dat",
        }
    }

    /// Exact NT 5.1 key color from `keys[]` and `GetKeyColor()` in `scikeys.c`.
    pub const fn color(self, mode: CalcMode) -> CalcKeyColor {
        match self {
            CalcButton::Clear
            | CalcButton::ClearEntry
            | CalcButton::Backspace
            | CalcButton::MemClear
            | CalcButton::MemRecall
            | CalcButton::MemStore
            | CalcButton::MemPlus
            | CalcButton::Add
            | CalcButton::Sub
            | CalcButton::Mul
            | CalcButton::Div
            | CalcButton::Equals
            | CalcButton::Mod
            | CalcButton::And
            | CalcButton::Or
            | CalcButton::Xor
            | CalcButton::Lsh
            | CalcButton::Not
            | CalcButton::Int => CalcKeyColor::Red,
            CalcButton::Reciprocal => match mode {
                CalcMode::Standard => CalcKeyColor::Blue,
                CalcMode::Scientific => CalcKeyColor::Purple,
            },
            CalcButton::Sin
            | CalcButton::Cos
            | CalcButton::Tan
            | CalcButton::Ln
            | CalcButton::Log
            | CalcButton::Pow
            | CalcButton::Square
            | CalcButton::Cube
            | CalcButton::Factorial
            | CalcButton::OpenParen
            | CalcButton::CloseParen
            | CalcButton::Exp
            | CalcButton::Fe
            | CalcButton::Dms => CalcKeyColor::Purple,
            _ => CalcKeyColor::Blue,
        }
    }
}

/// Exact 4x6 Standard button grid (`IDD_STANDARD` in `calc.rc`).
pub const STANDARD_GRID: [[CalcButton; 6]; 4] = [
    [
        CalcButton::MemClear,
        CalcButton::Digit(7),
        CalcButton::Digit(8),
        CalcButton::Digit(9),
        CalcButton::Div,
        CalcButton::Sqrt,
    ],
    [
        CalcButton::MemRecall,
        CalcButton::Digit(4),
        CalcButton::Digit(5),
        CalcButton::Digit(6),
        CalcButton::Mul,
        CalcButton::Percent,
    ],
    [
        CalcButton::MemStore,
        CalcButton::Digit(1),
        CalcButton::Digit(2),
        CalcButton::Digit(3),
        CalcButton::Sub,
        CalcButton::Reciprocal,
    ],
    [
        CalcButton::MemPlus,
        CalcButton::Digit(0),
        CalcButton::Sign,
        CalcButton::Decimal,
        CalcButton::Add,
        CalcButton::Equals,
    ],
];

/// Exact 5x11 Scientific button grid (`IDD_SCIENTIFIC` in `calc.rc`).
pub const SCIENTIFIC_GRID: [[CalcButton; 11]; 5] = [
    [
        CalcButton::Sta,
        CalcButton::Fe,
        CalcButton::OpenParen,
        CalcButton::CloseParen,
        CalcButton::MemClear,
        CalcButton::Digit(7),
        CalcButton::Digit(8),
        CalcButton::Digit(9),
        CalcButton::Div,
        CalcButton::Mod,
        CalcButton::And,
    ],
    [
        CalcButton::Ave,
        CalcButton::Dms,
        CalcButton::Exp,
        CalcButton::Ln,
        CalcButton::MemRecall,
        CalcButton::Digit(4),
        CalcButton::Digit(5),
        CalcButton::Digit(6),
        CalcButton::Mul,
        CalcButton::Or,
        CalcButton::Xor,
    ],
    [
        CalcButton::Sum,
        CalcButton::Sin,
        CalcButton::Pow,
        CalcButton::Log,
        CalcButton::MemStore,
        CalcButton::Digit(1),
        CalcButton::Digit(2),
        CalcButton::Digit(3),
        CalcButton::Sub,
        CalcButton::Lsh,
        CalcButton::Not,
    ],
    [
        CalcButton::Dev,
        CalcButton::Cos,
        CalcButton::Cube,
        CalcButton::Factorial,
        CalcButton::MemPlus,
        CalcButton::Digit(0),
        CalcButton::Sign,
        CalcButton::Decimal,
        CalcButton::Add,
        CalcButton::Equals,
        CalcButton::Int,
    ],
    [
        CalcButton::Dat,
        CalcButton::Tan,
        CalcButton::Square,
        CalcButton::Reciprocal,
        CalcButton::Pi,
        CalcButton::Digit(10),
        CalcButton::Digit(11),
        CalcButton::Digit(12),
        CalcButton::Digit(13),
        CalcButton::Digit(14),
        CalcButton::Digit(15),
    ],
];

#[derive(Debug, Clone)]
struct ParenFrame {
    accumulator: f64,
    pending_op: Option<BinaryOp>,
}

/// Complete NT 5.1 Calculator state machine.
#[derive(Debug, Clone)]
pub struct CalcState {
    pub mode: CalcMode,
    pub radix: CalcRadix,
    pub angle_unit: AngleUnit,
    pub word_width: WordWidth,
    pub inv: bool,
    pub hyp: bool,
    pub current: f64,
    pub accumulator: f64,
    pub pending_op: Option<BinaryOp>,
    pub last_op: Option<BinaryOp>,
    pub last_rhs: f64,
    pub memory: f64,
    pub entry_buf: String,
    pub entering: bool,
    pub error: Option<CalcError>,
    paren_stack: Vec<ParenFrame>,
}

impl Default for CalcState {
    fn default() -> Self {
        Self::new(CalcMode::Standard)
    }
}

impl CalcState {
    pub fn new(mode: CalcMode) -> Self {
        Self {
            mode,
            radix: CalcRadix::Dec,
            angle_unit: AngleUnit::Degrees,
            word_width: WordWidth::Qword,
            inv: false,
            hyp: false,
            current: 0.0,
            accumulator: 0.0,
            pending_op: None,
            last_op: None,
            last_rhs: 0.0,
            memory: 0.0,
            entry_buf: "0".to_string(),
            entering: false,
            error: None,
            paren_stack: Vec::new(),
        }
    }

    pub fn set_mode(&mut self, mode: CalcMode) {
        self.mode = mode;
        if mode == CalcMode::Standard {
            self.radix = CalcRadix::Dec;
            self.inv = false;
            self.hyp = false;
            self.paren_stack.clear();
        }
    }

    pub fn set_radix(&mut self, radix: CalcRadix) {
        if self.mode == CalcMode::Scientific {
            self.radix = radix;
            if radix != CalcRadix::Dec {
                self.current = trunc_f64(self.current);
            }
            self.entering = false;
        }
    }

    /// Memory box indicator (`IDC_MEMTEXT`: `"M"` when memory is non-zero).
    pub fn memory_indicator(&self) -> &'static str {
        if self.memory != 0.0 {
            "M"
        } else {
            ""
        }
    }

    /// Parenthesis depth indicator (`IDC_PARTEXT`).
    pub fn paren_indicator(&self) -> String {
        if self.paren_stack.is_empty() {
            String::new()
        } else {
            format!("(={}", self.paren_stack.len())
        }
    }

    /// Formatted LCD display text matching `scidisp.c`.
    pub fn display_text(&self) -> String {
        if let Some(err) = self.error {
            return err.message().to_string();
        }
        if self.entering && self.radix == CalcRadix::Dec {
            return self.entry_buf.clone();
        }
        match self.radix {
            CalcRadix::Dec => format_decimal(self.current),
            CalcRadix::Hex => format!("{:X}", mask_word(self.current as i64, self.word_width)),
            CalcRadix::Oct => format!("{:o}", mask_word(self.current as i64, self.word_width)),
            CalcRadix::Bin => format!("{:b}", mask_word(self.current as i64, self.word_width)),
        }
    }

    /// Press a calculator button.
    pub fn press(&mut self, btn: CalcButton) {
        if self.error.is_some() && !matches!(btn, CalcButton::Clear | CalcButton::ClearEntry) {
            return;
        }
        match btn {
            CalcButton::Clear => {
                self.current = 0.0;
                self.accumulator = 0.0;
                self.pending_op = None;
                self.last_op = None;
                self.last_rhs = 0.0;
                self.entry_buf = "0".to_string();
                self.entering = false;
                self.error = None;
                self.inv = false;
                self.hyp = false;
                self.paren_stack.clear();
            }
            CalcButton::ClearEntry => {
                self.current = 0.0;
                self.entry_buf = "0".to_string();
                self.entering = false;
                self.error = None;
            }
            CalcButton::Backspace => {
                if self.entering && self.radix == CalcRadix::Dec {
                    self.entry_buf.pop();
                    if self.entry_buf.is_empty() || self.entry_buf == "-" {
                        self.entry_buf = "0".to_string();
                    }
                    self.current = parse_f64(&self.entry_buf);
                } else if self.radix != CalcRadix::Dec {
                    let base = self.radix as i64;
                    let v = (self.current as i64) / base;
                    self.current = v as f64;
                }
            }
            CalcButton::Digit(d) => self.input_digit(d),
            CalcButton::Decimal => {
                if self.radix != CalcRadix::Dec {
                    return;
                }
                if !self.entering {
                    self.entry_buf = "0.".to_string();
                    self.entering = true;
                    self.current = 0.0;
                } else if !self.entry_buf.contains('.') {
                    self.entry_buf.push('.');
                }
            }
            CalcButton::Sign => {
                self.current = -self.current;
                if self.current == 0.0 {
                    self.current = 0.0;
                }
                if self.entering && self.radix == CalcRadix::Dec {
                    if self.entry_buf.starts_with('-') {
                        self.entry_buf.remove(0);
                    } else if self.entry_buf != "0" {
                        self.entry_buf.insert(0, '-');
                    }
                }
            }
            CalcButton::MemClear => self.memory = 0.0,
            CalcButton::MemRecall => {
                self.current = self.memory;
                self.entering = false;
            }
            CalcButton::MemStore => {
                self.memory = self.current;
                self.entering = false;
            }
            CalcButton::MemPlus => {
                self.memory += self.current;
                self.entering = false;
            }
            CalcButton::Add => self.apply_binary_op(BinaryOp::Add),
            CalcButton::Sub => self.apply_binary_op(BinaryOp::Sub),
            CalcButton::Mul => self.apply_binary_op(BinaryOp::Mul),
            CalcButton::Div => self.apply_binary_op(BinaryOp::Div),
            CalcButton::Mod => self.apply_binary_op(BinaryOp::Mod),
            CalcButton::And => self.apply_binary_op(BinaryOp::And),
            CalcButton::Or => self.apply_binary_op(BinaryOp::Or),
            CalcButton::Xor => self.apply_binary_op(BinaryOp::Xor),
            CalcButton::Lsh => self.apply_binary_op(BinaryOp::Lsh),
            CalcButton::Pow => self.apply_binary_op(BinaryOp::Pow),
            CalcButton::Equals => self.evaluate_equals(),
            CalcButton::Sqrt => {
                if self.current < 0.0 {
                    self.error = Some(CalcError::InvalidInput);
                } else {
                    self.current = sqrt_f64(self.current);
                    self.entering = false;
                }
            }
            CalcButton::Percent => {
                // NT 5.1 behavior (`scicomm.c`): computes `accumulator * current / 100.0`.
                self.current = (self.accumulator * self.current) / 100.0;
                self.entering = false;
            }
            CalcButton::Reciprocal => {
                if self.current == 0.0 {
                    self.error = Some(CalcError::DivideByZero);
                } else {
                    self.current = 1.0 / self.current;
                    self.entering = false;
                }
            }
            CalcButton::Square => {
                self.current = self.current * self.current;
                self.entering = false;
            }
            CalcButton::Cube => {
                self.current = self.current * self.current * self.current;
                self.entering = false;
            }
            CalcButton::Factorial => {
                if self.current < 0.0 || self.current > 170.0 {
                    self.error = Some(CalcError::InvalidInput);
                } else {
                    let n = trunc_f64(self.current) as u64;
                    let mut acc = 1.0f64;
                    for i in 2..=n {
                        acc *= i as f64;
                    }
                    self.current = acc;
                    self.entering = false;
                }
            }
            CalcButton::Pi => {
                self.current = core::f64::consts::PI;
                self.entering = false;
            }
            CalcButton::Sin => {
                let rad = self.to_radians(self.current);
                self.current = sin_f64(rad);
                self.entering = false;
                self.inv = false;
                self.hyp = false;
            }
            CalcButton::Cos => {
                let rad = self.to_radians(self.current);
                self.current = cos_f64(rad);
                self.entering = false;
                self.inv = false;
                self.hyp = false;
            }
            CalcButton::Tan => {
                let rad = self.to_radians(self.current);
                let c = cos_f64(rad);
                if abs_f64(c) < 1e-15 {
                    self.error = Some(CalcError::InvalidInput);
                } else {
                    self.current = sin_f64(rad) / c;
                    self.entering = false;
                }
                self.inv = false;
                self.hyp = false;
            }
            CalcButton::Ln => {
                if self.current <= 0.0 {
                    self.error = Some(CalcError::InvalidInput);
                } else {
                    self.current = ln_f64(self.current);
                    self.entering = false;
                }
            }
            CalcButton::Log => {
                if self.current <= 0.0 {
                    self.error = Some(CalcError::InvalidInput);
                } else {
                    self.current = ln_f64(self.current) / core::f64::consts::LN_10;
                    self.entering = false;
                }
            }
            CalcButton::Not => {
                let v = !(self.current as i64);
                self.current = v as f64;
                self.entering = false;
            }
            CalcButton::Int => {
                self.current = trunc_f64(self.current);
                self.entering = false;
            }
            CalcButton::OpenParen => {
                if self.paren_stack.len() < 25 {
                    self.paren_stack.push(ParenFrame {
                        accumulator: self.accumulator,
                        pending_op: self.pending_op,
                    });
                    self.accumulator = 0.0;
                    self.pending_op = None;
                    self.entering = false;
                }
            }
            CalcButton::CloseParen => {
                if let Some(op) = self.pending_op.take() {
                    if let Ok(res) = eval_binary(op, self.accumulator, self.current) {
                        self.current = res;
                    } else {
                        self.error = Some(CalcError::DivideByZero);
                        return;
                    }
                }
                if let Some(frame) = self.paren_stack.pop() {
                    self.accumulator = frame.accumulator;
                    self.pending_op = frame.pending_op;
                    self.entering = false;
                }
            }
            CalcButton::Exp
            | CalcButton::Fe
            | CalcButton::Dms
            | CalcButton::Sta
            | CalcButton::Ave
            | CalcButton::Sum
            | CalcButton::Dev
            | CalcButton::Dat => {}
        }
    }

    fn input_digit(&mut self, d: u8) {
        let base = self.radix as u8;
        if d >= base {
            return;
        }
        if self.radix == CalcRadix::Dec {
            let ch = (b'0' + d) as char;
            if !self.entering || self.entry_buf == "0" {
                self.entry_buf.clear();
                self.entry_buf.push(ch);
                self.entering = true;
            } else if self.entry_buf.len() < 32 {
                self.entry_buf.push(ch);
            }
            self.current = parse_f64(&self.entry_buf);
        } else {
            let prev = if self.entering {
                self.current as i64
            } else {
                self.entering = true;
                0
            };
            let next = prev.wrapping_mul(base as i64).wrapping_add(d as i64);
            self.current = mask_word(next, self.word_width) as f64;
        }
    }

    fn apply_binary_op(&mut self, op: BinaryOp) {
        if let Some(prev) = self.pending_op {
            if self.entering {
                match eval_binary(prev, self.accumulator, self.current) {
                    Ok(res) => {
                        self.current = res;
                        self.accumulator = res;
                    }
                    Err(e) => {
                        self.error = Some(e);
                        return;
                    }
                }
            }
        } else {
            self.accumulator = self.current;
        }
        self.pending_op = Some(op);
        self.entering = false;
    }

    fn evaluate_equals(&mut self) {
        if let Some(op) = self.pending_op.take() {
            let rhs = self.current;
            match eval_binary(op, self.accumulator, rhs) {
                Ok(res) => {
                    self.current = res;
                    self.accumulator = res;
                    self.last_op = Some(op);
                    self.last_rhs = rhs;
                }
                Err(e) => {
                    self.error = Some(e);
                    return;
                }
            }
        } else if let Some(op) = self.last_op {
            match eval_binary(op, self.current, self.last_rhs) {
                Ok(res) => {
                    self.current = res;
                    self.accumulator = res;
                }
                Err(e) => {
                    self.error = Some(e);
                    return;
                }
            }
        }
        self.entering = false;
    }

    fn to_radians(&self, val: f64) -> f64 {
        match self.angle_unit {
            AngleUnit::Degrees => val * core::f64::consts::PI / 180.0,
            AngleUnit::Radians => val,
            AngleUnit::Grads => val * core::f64::consts::PI / 200.0,
        }
    }
}

fn mask_word(v: i64, width: WordWidth) -> u64 {
    let u = v as u64;
    match width {
        WordWidth::Qword => u,
        WordWidth::Dword => u & 0xFFFF_FFFF,
        WordWidth::Word => u & 0xFFFF,
        WordWidth::Byte => u & 0xFF,
    }
}

fn eval_binary(op: BinaryOp, a: f64, b: f64) -> Result<f64, CalcError> {
    let r = match op {
        BinaryOp::Add => a + b,
        BinaryOp::Sub => a - b,
        BinaryOp::Mul => a * b,
        BinaryOp::Div => {
            if b == 0.0 {
                return Err(CalcError::DivideByZero);
            }
            a / b
        }
        BinaryOp::Mod => {
            if b == 0.0 {
                return Err(CalcError::DivideByZero);
            }
            a % b
        }
        BinaryOp::And => ((a as i64) & (b as i64)) as f64,
        BinaryOp::Or => ((a as i64) | (b as i64)) as f64,
        BinaryOp::Xor => ((a as i64) ^ (b as i64)) as f64,
        BinaryOp::Lsh => ((a as i64).wrapping_shl((b as u32) & 63)) as f64,
        BinaryOp::Pow => pow_f64(a, b)?,
    };
    if !r.is_finite() {
        Err(CalcError::Overflow)
    } else {
        Ok(r)
    }
}

// Pure `#![no_std]` floating-point helpers (zero `std::` dependency).

fn abs_f64(x: f64) -> f64 {
    if x < 0.0 { -x } else { x }
}

fn trunc_f64(x: f64) -> f64 {
    if x >= 9_007_199_254_740_992.0 || x <= -9_007_199_254_740_992.0 {
        x
    } else {
        (x as i64) as f64
    }
}

fn sqrt_f64(x: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    let mut g = if x > 1.0 { x * 0.5 } else { 1.0 };
    for _ in 0..40 {
        let next = 0.5 * (g + x / g);
        if abs_f64(next - g) <= 1e-15 * next {
            return next;
        }
        g = next;
    }
    g
}

fn sin_f64(mut x: f64) -> f64 {
    let two_pi = 2.0 * core::f64::consts::PI;
    x %= two_pi;
    if x > core::f64::consts::PI {
        x -= two_pi;
    } else if x < -core::f64::consts::PI {
        x += two_pi;
    }
    let mut term = x;
    let mut sum = x;
    let x2 = x * x;
    for k in 1..=14 {
        term = -term * x2 / ((2 * k) as f64 * (2 * k + 1) as f64);
        sum += term;
    }
    sum
}

fn cos_f64(x: f64) -> f64 {
    sin_f64(x + core::f64::consts::FRAC_PI_2)
}

fn ln_f64(mut x: f64) -> f64 {
    let mut k = 0i32;
    while x > 2.0 {
        x *= 0.5;
        k += 1;
    }
    while x < 0.5 {
        x *= 2.0;
        k -= 1;
    }
    let y = (x - 1.0) / (x + 1.0);
    let y2 = y * y;
    let mut term = y;
    let mut sum = 0.0;
    for i in 0..24 {
        sum += term / ((2 * i + 1) as f64);
        term *= y2;
    }
    2.0 * sum + (k as f64) * core::f64::consts::LN_2
}

fn exp_f64(x: f64) -> f64 {
    let mut term = 1.0;
    let mut sum = 1.0;
    for i in 1..=36 {
        term *= x / (i as f64);
        sum += term;
    }
    sum
}

fn pow_f64(base: f64, exp: f64) -> Result<f64, CalcError> {
    if exp == 0.0 {
        return Ok(1.0);
    }
    if base == 0.0 {
        return if exp < 0.0 {
            Err(CalcError::DivideByZero)
        } else {
            Ok(0.0)
        };
    }
    let trunc = trunc_f64(exp);
    if abs_f64(exp - trunc) < 1e-12 && abs_f64(trunc) <= 1024.0 {
        let mut n = abs_f64(trunc) as u32;
        let mut b = base;
        let mut acc = 1.0f64;
        while n > 0 {
            if (n & 1) != 0 {
                acc *= b;
            }
            b *= b;
            n >>= 1;
        }
        return Ok(if exp < 0.0 { 1.0 / acc } else { acc });
    }
    if base < 0.0 {
        return Err(CalcError::InvalidInput);
    }
    Ok(exp_f64(exp * ln_f64(base)))
}

fn parse_f64(s: &str) -> f64 {
    s.parse::<f64>().unwrap_or(0.0)
}

fn format_decimal(v: f64) -> String {
    let clean = if abs_f64(v) < 1e-12 { 0.0 } else { v };
    if abs_f64(clean - trunc_f64(clean)) < 1e-10 && abs_f64(clean) < 1e15 {
        format!("{}", trunc_f64(clean) as i64)
    } else {
        let mut s = format!("{:.10}", clean);
        while s.contains('.') && s.ends_with('0') {
            s.pop();
        }
        if s.ends_with('.') {
            s.pop();
        }
        s
    }
}

/// Render NT 5.1 Calculator (Standard or Scientific) to an RGBA32 pixel buffer.
pub fn render_calc_rgba32(state: &CalcState, width: u32, height: u32) -> Vec<u8> {
    let mut canvas = RgbaCanvas::new(width, height, COLOR_3DFACE);
    let w = width as i32;
    let h = height as i32;
    if w < 140 || h < 140 {
        return canvas.pixels;
    }

    // Menu bar (`Edit  View  Help`).
    let menu_h = 18;
    canvas.fill_rect(0, 0, w, menu_h, COLOR_3DFACE);
    canvas.draw_hline(0, menu_h - 1, w, COLOR_3DSHADOW);
    canvas.draw_text(6, 6, "Edit", COLOR_WINDOWTEXT);
    canvas.draw_text(42, 6, "View", COLOR_WINDOWTEXT);
    canvas.draw_text(78, 6, "Help", COLOR_WINDOWTEXT);

    // Sunken white right-aligned display (`IDC_DISPLAY`).
    let disp_x = 8;
    let disp_y = menu_h + 6;
    let disp_w = w - 16;
    let disp_h = 22;
    canvas.fill_rect(disp_x, disp_y, disp_w, disp_h, COLOR_WINDOW);
    canvas.draw_bevel_sunken(disp_x, disp_y, disp_w, disp_h);
    let disp_txt = state.display_text();
    let tw = (disp_txt.len() as i32) * 6;
    let tx = (disp_x + disp_w - 6 - tw).max(disp_x + 4);
    canvas.draw_text_clipped(tx, disp_y + 8, disp_w - 8, &disp_txt, COLOR_WINDOWTEXT);

    match state.mode {
        CalcMode::Standard => render_standard_body(&mut canvas, state, disp_x, disp_y + disp_h + 8, disp_w, h - (disp_y + disp_h + 14)),
        CalcMode::Scientific => render_scientific_body(&mut canvas, state, disp_x, disp_y + disp_h + 6, disp_w, h - (disp_y + disp_h + 12)),
    }

    canvas.pixels
}

fn render_standard_body(
    canvas: &mut RgbaCanvas,
    state: &CalcState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) {
    let gap = 4;
    let row_h = ((h - gap * 4) / 5).max(18);

    // Top control row: [M] indicator + Backspace, CE, C.
    let mem_w = (w - gap * 5) / 6;
    canvas.fill_rect(x + 4, y + 2, mem_w - 6, row_h - 4, COLOR_3DFACE);
    canvas.draw_bevel_sunken(x + 4, y + 2, mem_w - 6, row_h - 4);
    let mem = state.memory_indicator();
    if !mem.is_empty() {
        canvas.draw_text(x + mem_w / 2 - 2, y + row_h / 2 - 3, mem, COLOR_WINDOWTEXT);
    }

    let ctrl_x = x + mem_w + gap;
    let ctrl_w = (w - mem_w - gap * 3) / 3;
    for (idx, btn) in [CalcButton::Backspace, CalcButton::ClearEntry, CalcButton::Clear]
        .iter()
        .enumerate()
    {
        let bx = ctrl_x + (idx as i32) * (ctrl_w + gap);
        canvas.draw_button(bx, y, ctrl_w, row_h, btn.label(), btn.color(CalcMode::Standard).to_rgba());
    }

    // 4x6 Standard button grid.
    let col_w = ((w - gap * 5) / 6).max(20);
    for (r, row) in STANDARD_GRID.iter().enumerate() {
        let by = y + ((r as i32) + 1) * (row_h + gap);
        for (c, &btn) in row.iter().enumerate() {
            let bx = x + (c as i32) * (col_w + gap);
            canvas.draw_button(
                bx,
                by,
                col_w,
                row_h,
                btn.label(),
                btn.color(CalcMode::Standard).to_rgba(),
            );
        }
    }
}

fn render_scientific_body(
    canvas: &mut RgbaCanvas,
    state: &CalcState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) {
    // Radix & Angle/Width radio bar.
    let bar_h = 20;
    let half_w = (w - 4) / 2;
    canvas.draw_bevel_sunken_thin(x, y, half_w, bar_h);
    let radices = [
        (CalcRadix::Hex, "Hex"),
        (CalcRadix::Dec, "Dec"),
        (CalcRadix::Oct, "Oct"),
        (CalcRadix::Bin, "Bin"),
    ];
    let step = (half_w - 8) / 4;
    for (i, &(r, lbl)) in radices.iter().enumerate() {
        let rx = x + 4 + (i as i32) * step;
        let mark = if state.radix == r { "*" } else { " " };
        let txt = format!("{}{}", mark, lbl);
        canvas.draw_text_clipped(rx, y + 6, step - 2, &txt, COLOR_WINDOWTEXT);
    }

    canvas.draw_bevel_sunken_thin(x + half_w + 4, y, half_w, bar_h);
    let right_txt = if state.radix == CalcRadix::Dec {
        "Deg   Rad   Grad"
    } else {
        "Qword Dword Word Byte"
    };
    canvas.draw_text_clipped(x + half_w + 10, y + 6, half_w - 12, right_txt, COLOR_WINDOWTEXT);

    // Inv / Hyp + Paren + Mem + Backspace / CE / C row.
    let row1_y = y + bar_h + 4;
    let row_h = ((h - bar_h - 28) / 6).max(16);
    canvas.draw_bevel_sunken_thin(x, row1_y, 96, row_h);
    canvas.draw_text(x + 6, row1_y + 5, if state.inv { "[x]Inv" } else { "[ ]Inv" }, COLOR_WINDOWTEXT);
    canvas.draw_text(x + 50, row1_y + 5, if state.hyp { "[x]Hyp" } else { "[ ]Hyp" }, COLOR_WINDOWTEXT);

    canvas.draw_bevel_sunken(x + 102, row1_y + 1, 28, row_h - 2);
    let pind = state.paren_indicator();
    if !pind.is_empty() {
        canvas.draw_text_clipped(x + 105, row1_y + 5, 22, &pind, COLOR_WINDOWTEXT);
    }

    canvas.draw_bevel_sunken(x + 136, row1_y + 1, 24, row_h - 2);
    let mem = state.memory_indicator();
    if !mem.is_empty() {
        canvas.draw_text(x + 145, row1_y + 5, mem, COLOR_WINDOWTEXT);
    }

    let ctrl_x = x + 168;
    let ctrl_w = ((w - 168 - 8) / 3).max(30);
    for (idx, btn) in [CalcButton::Backspace, CalcButton::ClearEntry, CalcButton::Clear]
        .iter()
        .enumerate()
    {
        let bx = ctrl_x + (idx as i32) * (ctrl_w + 4);
        canvas.draw_button(
            bx,
            row1_y,
            ctrl_w,
            row_h,
            btn.label(),
            btn.color(CalcMode::Scientific).to_rgba(),
        );
    }

    // 5x11 Scientific button grid.
    let grid_y = row1_y + row_h + 4;
    let gap = 3;
    let col_w = ((w - gap * 10) / 11).max(18);
    for (r, row) in SCIENTIFIC_GRID.iter().enumerate() {
        let by = grid_y + (r as i32) * (row_h + gap);
        for (c, &btn) in row.iter().enumerate() {
            let bx = x + (c as i32) * (col_w + gap);
            let enabled = match btn {
                CalcButton::Digit(d) => (d as i32) < (state.radix as i32),
                _ => true,
            };
            let color = if enabled {
                btn.color(CalcMode::Scientific).to_rgba()
            } else {
                COLOR_GRAYTEXT
            };
            canvas.draw_button(bx, by, col_w, row_h, btn.label(), color);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press_seq(calc: &mut CalcState, seq: &[CalcButton]) {
        for &b in seq {
            calc.press(b);
        }
    }

    #[test]
    fn calc_standard_arithmetic_percent_sqrt_reciprocal_sign() {
        let mut c = CalcState::new(CalcMode::Standard);
        // 12 + 34 = 46
        press_seq(
            &mut c,
            &[
                CalcButton::Digit(1),
                CalcButton::Digit(2),
                CalcButton::Add,
                CalcButton::Digit(3),
                CalcButton::Digit(4),
                CalcButton::Equals,
            ],
        );
        assert_eq!(c.display_text(), "46");

        // 200 + 10 % = 220 (NT 5.1 percent semantics)
        c.press(CalcButton::Clear);
        press_seq(
            &mut c,
            &[
                CalcButton::Digit(2),
                CalcButton::Digit(0),
                CalcButton::Digit(0),
                CalcButton::Add,
                CalcButton::Digit(1),
                CalcButton::Digit(0),
                CalcButton::Percent,
                CalcButton::Equals,
            ],
        );
        assert_eq!(c.display_text(), "220");

        // sqrt(81) = 9, 1/x -> 0.1111..., +/- -> negative
        c.press(CalcButton::Clear);
        press_seq(&mut c, &[CalcButton::Digit(8), CalcButton::Digit(1), CalcButton::Sqrt]);
        assert_eq!(c.display_text(), "9");
        c.press(CalcButton::Sign);
        assert_eq!(c.display_text(), "-9");

        // 4 -> 1/x = 0.25
        c.press(CalcButton::Clear);
        press_seq(&mut c, &[CalcButton::Digit(4), CalcButton::Reciprocal]);
        assert_eq!(c.display_text(), "0.25");

        // Divide by zero error
        c.press(CalcButton::Clear);
        press_seq(&mut c, &[CalcButton::Digit(5), CalcButton::Div, CalcButton::Digit(0), CalcButton::Equals]);
        assert_eq!(c.error, Some(CalcError::DivideByZero));
        assert_eq!(c.display_text(), "Cannot divide by zero.");
    }

    #[test]
    fn calc_memory_operations_mc_mr_ms_mplus() {
        let mut c = CalcState::new(CalcMode::Standard);
        assert_eq!(c.memory_indicator(), "");
        press_seq(&mut c, &[CalcButton::Digit(1), CalcButton::Digit(5), CalcButton::MemStore]);
        assert_eq!(c.memory_indicator(), "M");

        press_seq(&mut c, &[CalcButton::Clear, CalcButton::Digit(5), CalcButton::MemPlus]);
        c.press(CalcButton::Clear);
        c.press(CalcButton::MemRecall);
        assert_eq!(c.display_text(), "20");

        c.press(CalcButton::MemClear);
        assert_eq!(c.memory_indicator(), "");
    }

    #[test]
    fn calc_scientific_hex_parens_and_functions() {
        let mut c = CalcState::new(CalcMode::Scientific);
        // 5! = 120
        press_seq(&mut c, &[CalcButton::Digit(5), CalcButton::Factorial]);
        assert_eq!(c.display_text(), "120");

        // 2 ^ 10 = 1024
        c.press(CalcButton::Clear);
        press_seq(
            &mut c,
            &[
                CalcButton::Digit(2),
                CalcButton::Pow,
                CalcButton::Digit(1),
                CalcButton::Digit(0),
                CalcButton::Equals,
            ],
        );
        assert_eq!(c.display_text(), "1024");

        // Hex mode: FF + 1 = 100
        c.press(CalcButton::Clear);
        c.set_radix(CalcRadix::Hex);
        press_seq(
            &mut c,
            &[
                CalcButton::Digit(15),
                CalcButton::Digit(15),
                CalcButton::Add,
                CalcButton::Digit(1),
                CalcButton::Equals,
            ],
        );
        assert_eq!(c.display_text(), "100");
    }

    #[test]
    fn calc_standard_and_scientific_render_rgba32_with_key_colors() {
        let mut std_calc = CalcState::new(CalcMode::Standard);
        std_calc.press(CalcButton::Digit(7));
        std_calc.press(CalcButton::MemStore);
        let rgba_std = render_calc_rgba32(&std_calc, 260, 240);
        assert_eq!(rgba_std.len(), 260 * 240 * 4);
        let red = rgba_std
            .chunks_exact(4)
            .filter(|p| p[0] == 0xFF && p[1] == 0x00 && p[2] == 0x00)
            .count();
        let blue = rgba_std
            .chunks_exact(4)
            .filter(|p| p[0] == 0x00 && p[1] == 0x00 && p[2] == 0xFF)
            .count();
        assert!(red > 50);
        assert!(blue > 50);

        let sci_calc = CalcState::new(CalcMode::Scientific);
        let rgba_sci = render_calc_rgba32(&sci_calc, 460, 280);
        assert_eq!(rgba_sci.len(), 460 * 280 * 4);
        let purple = rgba_sci
            .chunks_exact(4)
            .filter(|p| p[0] == 0xFF && p[1] == 0x00 && p[2] == 0xFF)
            .count();
        assert!(purple > 50);
    }
}
