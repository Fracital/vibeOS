//! Reassembled Windows Calculator (`calc.exe`) for Windows 2000/XP and Windows 7.
//!
//! - `win2k_xp`: Reassembled directly from `/tmp/recomp-pe/win2k-calc_winxp/calc.exe`
//!   (all 4 `RT_DIALOG` templates, all 4 `RT_MENU` trees, all 85 `RT_STRING` entries,
//!   and the full `RT_ACCELERATOR` table).
//! - `win7`: Reassembled from `/tmp/recomp-pe/win7-calc_win7/calc.exe` with authentic
//!   Windows 7 Standard, Scientific, Programmer, and Statistics modes, history/expression
//!   display, and verified PE dialog/menu/control IDs.

#![forbid(unsafe_code)]

pub mod win2k_xp;
pub mod win7;

pub use win2k_xp::Win2kXpCalcRecomp;
pub use win7::{Win7CalcMode, Win7CalcRecomp};

/// Windows 2000/XP Calculator view mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CalcMode {
    Standard,
    Scientific,
}

/// Numeric radix for Scientific (Win2k/XP) and Programmer (Win7) modes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Radix {
    Hex = 16,
    Dec = 10,
    Oct = 8,
    Bin = 2,
}

impl Radix {
    pub const fn base(self) -> u32 {
        self as u32
    }
}

/// Trigonometric angle unit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AngleMode {
    Degrees,
    Radians,
    Grads,
}

/// Integer word width for non-decimal radices and Programmer mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordWidth {
    Qword,
    Dword,
    Word,
    Byte,
}

impl WordWidth {
    pub const fn mask(self) -> u64 {
        match self {
            Self::Qword => u64::MAX,
            Self::Dword => 0xFFFF_FFFF,
            Self::Word => 0xFFFF,
            Self::Byte => 0xFF,
        }
    }

    pub const fn sign_bit(self) -> u64 {
        match self {
            Self::Qword => 1u64 << 63,
            Self::Dword => 1u64 << 31,
            Self::Word => 1u64 << 15,
            Self::Byte => 1u64 << 7,
        }
    }
}

/// Binary arithmetic and bitwise operations supported by `CalcEngine`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Pow,
    And,
    Or,
    Xor,
    Lsh,
    Rsh,
}

impl BinaryOp {
    pub const fn symbol(self) -> &'static str {
        match self {
            Self::Add => "+",
            Self::Sub => "-",
            Self::Mul => "*",
            Self::Div => "/",
            Self::Mod => "Mod",
            Self::Pow => "^",
            Self::And => "And",
            Self::Or => "Or",
            Self::Xor => "Xor",
            Self::Lsh => "Lsh",
            Self::Rsh => "Rsh",
        }
    }
}

/// Shared Windows Calculator arithmetic and state engine (`ProcessCommands`).
#[derive(Clone, Debug)]
pub struct CalcEngine {
    pub display: String,
    pub accumulator: f64,
    pub pending_op: Option<BinaryOp>,
    pub last_op: Option<BinaryOp>,
    pub last_operand: Option<f64>,
    pub entering_number: bool,
    pub error: Option<&'static str>,
    pub memory: f64,
    pub has_memory: bool,
    pub inv: bool,
    pub hyp: bool,
    pub sci_notation: bool,
    pub radix: Radix,
    pub angle_mode: AngleMode,
    pub word_width: WordWidth,
    pub digit_grouping: bool,
    pub paren_stack: Vec<(f64, Option<BinaryOp>)>,
    pub stats_data: Vec<f64>,
    pub history_expr: String,
    pub history_tape: Vec<String>,
}

impl Default for CalcEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl CalcEngine {
    pub fn new() -> Self {
        Self {
            display: "0".to_string(),
            accumulator: 0.0,
            pending_op: None,
            last_op: None,
            last_operand: None,
            entering_number: false,
            error: None,
            memory: 0.0,
            has_memory: false,
            inv: false,
            hyp: false,
            sci_notation: false,
            radix: Radix::Dec,
            angle_mode: AngleMode::Degrees,
            word_width: WordWidth::Qword,
            digit_grouping: false,
            paren_stack: Vec::new(),
            stats_data: Vec::new(),
            history_expr: String::new(),
            history_tape: Vec::new(),
        }
    }

    /// Returns the formatted display string shown in the Calculator display control.
    pub fn display_text(&self) -> String {
        if let Some(err) = self.error {
            return err.to_string();
        }
        if self.digit_grouping && self.radix == Radix::Dec && !self.display.contains('e') && !self.display.contains('E') {
            return group_decimal_digits(&self.display);
        }
        self.display.clone()
    }

    /// Parses the current display text as an `f64` in the active radix.
    pub fn current_value(&self) -> f64 {
        if self.error.is_some() {
            return 0.0;
        }
        match self.radix {
            Radix::Dec => self.display.parse::<f64>().unwrap_or(0.0),
            Radix::Hex | Radix::Oct | Radix::Bin => {
                let cleaned = self.display.trim();
                let raw = u64::from_str_radix(cleaned, self.radix.base()).unwrap_or(0);
                let masked = raw & self.word_width.mask();
                masked as i64 as f64
            }
        }
    }

    /// Sets the display from a numeric value, formatting according to radix and word width.
    pub fn set_value(&mut self, value: f64) {
        if !value.is_finite() {
            self.error = Some("Result of function is undefined.");
            self.display = "0".to_string();
            self.entering_number = false;
            return;
        }
        self.error = None;
        self.display = format_calc_value(value, self.radix, self.word_width, self.sci_notation);
    }

    pub fn input_digit(&mut self, digit: u8) {
        if self.error.is_some() {
            self.clear_all();
        }
        if (digit as u32) >= self.radix.base() {
            return;
        }
        let ch = match digit {
            0..=9 => (b'0' + digit) as char,
            10..=15 => (b'A' + (digit - 10)) as char,
            _ => return,
        };
        if !self.entering_number {
            self.display.clear();
            self.display.push(ch);
            self.entering_number = true;
        } else if self.display == "0" {
            if digit != 0 {
                self.display.clear();
                self.display.push(ch);
            }
        } else if self.display.len() < 32 {
            self.display.push(ch);
        }
    }

    pub fn input_decimal(&mut self) {
        if self.radix != Radix::Dec {
            return;
        }
        if self.error.is_some() {
            self.clear_all();
        }
        if !self.entering_number {
            self.display = "0.".to_string();
            self.entering_number = true;
        } else if !self.display.contains('.') {
            self.display.push('.');
        }
    }

    pub fn backspace(&mut self) {
        if self.error.is_some() || !self.entering_number {
            return;
        }
        self.display.pop();
        if self.display.is_empty() || self.display == "-" {
            self.display = "0".to_string();
            self.entering_number = false;
        }
    }

    pub fn clear_entry(&mut self) {
        self.error = None;
        self.display = "0".to_string();
        self.entering_number = false;
    }

    pub fn clear_all(&mut self) {
        self.display = "0".to_string();
        self.accumulator = 0.0;
        self.pending_op = None;
        self.last_op = None;
        self.last_operand = None;
        self.entering_number = false;
        self.error = None;
        self.inv = false;
        self.hyp = false;
        self.paren_stack.clear();
        self.history_expr.clear();
    }

    pub fn negate(&mut self) {
        if self.error.is_some() {
            return;
        }
        let v = self.current_value();
        if v == 0.0 {
            return;
        }
        self.set_value(-v);
    }

    pub fn set_binary_op(&mut self, op: BinaryOp) {
        if self.error.is_some() {
            return;
        }
        let eff_op = if op == BinaryOp::Lsh && self.inv {
            self.inv = false;
            BinaryOp::Rsh
        } else {
            op
        };
        let cur = self.current_value();
        if self.entering_number {
            if let Some(prev) = self.pending_op {
                match self.apply_binary(self.accumulator, prev, cur) {
                    Ok(res) => {
                        self.accumulator = res;
                        self.set_value(res);
                    }
                    Err(msg) => {
                        self.error = Some(msg);
                        self.pending_op = None;
                        self.entering_number = false;
                        return;
                    }
                }
            } else {
                self.accumulator = cur;
            }
            self.history_expr.push_str(&format!(
                "{} {} ",
                format_calc_value(cur, self.radix, self.word_width, false),
                eff_op.symbol()
            ));
        } else if self.pending_op.is_none() {
            self.accumulator = cur;
            self.history_expr = format!(
                "{} {} ",
                format_calc_value(cur, self.radix, self.word_width, false),
                eff_op.symbol()
            );
        } else {
            // Replace the pending operator symbol at the end of history_expr.
            let acc_str = format_calc_value(self.accumulator, self.radix, self.word_width, false);
            self.history_expr = format!("{} {} ", acc_str, eff_op.symbol());
        }
        self.pending_op = Some(eff_op);
        self.entering_number = false;
    }

    pub fn equals(&mut self) {
        if self.error.is_some() {
            return;
        }
        if let Some(op) = self.pending_op.take() {
            let rhs = self.current_value();
            let rhs_str = format_calc_value(rhs, self.radix, self.word_width, false);
            match self.apply_binary(self.accumulator, op, rhs) {
                Ok(res) => {
                    let res_str = format_calc_value(res, self.radix, self.word_width, self.sci_notation);
                    let expr = if self.history_expr.is_empty() {
                        format!(
                            "{} {} {} = {}",
                            format_calc_value(self.accumulator, self.radix, self.word_width, false),
                            op.symbol(),
                            rhs_str,
                            res_str
                        )
                    } else {
                        format!("{}{} = {}", self.history_expr, rhs_str, res_str)
                    };
                    self.history_tape.push(expr);
                    self.history_expr.clear();
                    self.accumulator = res;
                    self.last_op = Some(op);
                    self.last_operand = Some(rhs);
                    self.set_value(res);
                }
                Err(msg) => {
                    self.error = Some(msg);
                    self.history_expr.clear();
                }
            }
            self.entering_number = false;
        } else if let (Some(op), Some(rhs)) = (self.last_op, self.last_operand) {
            let lhs = self.current_value();
            match self.apply_binary(lhs, op, rhs) {
                Ok(res) => {
                    self.accumulator = res;
                    self.set_value(res);
                }
                Err(msg) => {
                    self.error = Some(msg);
                }
            }
            self.entering_number = false;
        }
    }

    pub fn open_paren(&mut self) {
        if self.error.is_some() || self.paren_stack.len() >= 25 {
            return;
        }
        self.paren_stack.push((self.accumulator, self.pending_op));
        self.accumulator = 0.0;
        self.pending_op = None;
        self.entering_number = false;
        self.history_expr.push('(');
    }

    pub fn close_paren(&mut self) {
        if self.error.is_some() {
            return;
        }
        let Some((saved_acc, saved_op)) = self.paren_stack.pop() else {
            return;
        };
        let mut inner = self.current_value();
        if let Some(op) = self.pending_op.take() {
            match self.apply_binary(self.accumulator, op, inner) {
                Ok(res) => inner = res,
                Err(msg) => {
                    self.error = Some(msg);
                    return;
                }
            }
        }
        self.accumulator = saved_acc;
        self.pending_op = saved_op;
        self.set_value(inner);
        self.entering_number = true;
        self.history_expr.push(')');
    }

    pub fn memory_clear(&mut self) {
        self.memory = 0.0;
        self.has_memory = false;
    }

    pub fn memory_recall(&mut self) {
        if self.error.is_some() {
            self.error = None;
        }
        self.set_value(self.memory);
        self.entering_number = false;
    }

    pub fn memory_store(&mut self) {
        if self.error.is_some() {
            return;
        }
        self.memory = self.current_value();
        self.has_memory = self.memory != 0.0;
        self.entering_number = false;
    }

    pub fn memory_add(&mut self) {
        if self.error.is_some() {
            return;
        }
        self.memory += self.current_value();
        self.has_memory = self.memory != 0.0;
        self.entering_number = false;
    }

    pub fn memory_sub(&mut self) {
        if self.error.is_some() {
            return;
        }
        self.memory -= self.current_value();
        self.has_memory = self.memory != 0.0;
        self.entering_number = false;
    }

    pub fn sqrt(&mut self) {
        let v = self.current_value();
        if v < 0.0 {
            self.error = Some("Invalid input for function.");
            return;
        }
        self.set_value(v.sqrt());
        self.entering_number = false;
    }

    pub fn reciprocal(&mut self) {
        let v = self.current_value();
        if v == 0.0 {
            self.error = Some("Cannot divide by zero.");
            return;
        }
        self.set_value(1.0 / v);
        self.entering_number = false;
    }

    pub fn percent(&mut self) {
        let v = self.current_value();
        let res = if self.pending_op.is_some() {
            self.accumulator * (v / 100.0)
        } else {
            0.0
        };
        self.set_value(res);
        self.entering_number = true;
    }

    pub fn square(&mut self) {
        let v = self.current_value();
        let res = if self.inv {
            self.inv = false;
            if v < 0.0 {
                self.error = Some("Invalid input for function.");
                return;
            }
            v.sqrt()
        } else {
            v * v
        };
        self.set_value(res);
        self.entering_number = false;
    }

    pub fn cube(&mut self) {
        let v = self.current_value();
        let res = if self.inv {
            self.inv = false;
            v.cbrt()
        } else {
            v * v * v
        };
        self.set_value(res);
        self.entering_number = false;
    }

    pub fn factorial(&mut self) {
        let v = self.current_value();
        if v < 0.0 || v.fract() != 0.0 || v > 170.0 {
            self.error = Some("Invalid input for function.");
            return;
        }
        let n = v as u64;
        let mut acc = 1.0f64;
        for i in 2..=n {
            acc *= i as f64;
        }
        self.set_value(acc);
        self.entering_number = false;
    }

    pub fn ln(&mut self) {
        let v = self.current_value();
        let res = if self.inv {
            self.inv = false;
            v.exp()
        } else {
            if v <= 0.0 {
                self.error = Some("Invalid input for function.");
                return;
            }
            v.ln()
        };
        self.set_value(res);
        self.entering_number = false;
    }

    pub fn log10(&mut self) {
        let v = self.current_value();
        let res = if self.inv {
            self.inv = false;
            10.0f64.powf(v)
        } else {
            if v <= 0.0 {
                self.error = Some("Invalid input for function.");
                return;
            }
            v.log10()
        };
        self.set_value(res);
        self.entering_number = false;
    }

    fn snap_trig_zero(v: f64) -> f64 {
        if v.abs() < 1e-14 { 0.0 } else { v }
    }

    pub fn trig_sin(&mut self) {
        let v = self.current_value();
        let inv = self.inv;
        let hyp = self.hyp;
        self.inv = false;
        self.hyp = false;
        let res = match (inv, hyp) {
            (false, false) => Self::snap_trig_zero(self.to_radians(v).sin()),
            (true, false) => {
                if !(-1.0..=1.0).contains(&v) {
                    self.error = Some("Invalid input for function.");
                    return;
                }
                self.from_radians(v.asin())
            }
            (false, true) => v.sinh(),
            (true, true) => v.asinh(),
        };
        self.set_value(res);
        self.entering_number = false;
    }

    pub fn trig_cos(&mut self) {
        let v = self.current_value();
        let inv = self.inv;
        let hyp = self.hyp;
        self.inv = false;
        self.hyp = false;
        let res = match (inv, hyp) {
            (false, false) => Self::snap_trig_zero(self.to_radians(v).cos()),
            (true, false) => {
                if !(-1.0..=1.0).contains(&v) {
                    self.error = Some("Invalid input for function.");
                    return;
                }
                self.from_radians(v.acos())
            }
            (false, true) => v.cosh(),
            (true, true) => {
                if v < 1.0 {
                    self.error = Some("Invalid input for function.");
                    return;
                }
                v.acosh()
            }
        };
        self.set_value(res);
        self.entering_number = false;
    }

    pub fn trig_tan(&mut self) {
        let v = self.current_value();
        let inv = self.inv;
        let hyp = self.hyp;
        self.inv = false;
        self.hyp = false;
        let res = match (inv, hyp) {
            (false, false) => {
                let rad = self.to_radians(v);
                if rad.cos().abs() < 1e-15 {
                    self.error = Some("Invalid input for function.");
                    return;
                }
                Self::snap_trig_zero(rad.tan())
            }
            (true, false) => self.from_radians(v.atan()),
            (false, true) => v.tanh(),
            (true, true) => {
                if v <= -1.0 || v >= 1.0 {
                    self.error = Some("Invalid input for function.");
                    return;
                }
                v.atanh()
            }
        };
        self.set_value(res);
        self.entering_number = false;
    }

    pub fn pi(&mut self) {
        let val = if self.inv {
            self.inv = false;
            std::f64::consts::TAU
        } else {
            std::f64::consts::PI
        };
        self.set_value(val);
        self.entering_number = false;
    }

    pub fn int_part(&mut self) {
        let v = self.current_value();
        let res = if self.inv {
            self.inv = false;
            v.fract()
        } else {
            v.trunc()
        };
        self.set_value(res);
        self.entering_number = false;
    }

    pub fn bitwise_not(&mut self) {
        let v = self.current_value() as i64 as u64;
        let res = (!v) & self.word_width.mask();
        self.set_value(res as i64 as f64);
        self.entering_number = false;
    }

    pub fn set_radix(&mut self, radix: Radix) {
        let cur = self.current_value();
        self.radix = radix;
        self.set_value(cur);
        self.entering_number = false;
    }

    pub fn set_word_width(&mut self, width: WordWidth) {
        let cur = self.current_value();
        self.word_width = width;
        if self.radix != Radix::Dec {
            self.set_value(cur);
        }
    }

    pub fn stats_add(&mut self) {
        self.stats_data.push(self.current_value());
        self.entering_number = false;
    }

    pub fn stats_average(&mut self) {
        if self.stats_data.is_empty() {
            self.error = Some("Invalid input for function.");
            return;
        }
        let inv = self.inv;
        self.inv = false;
        let sum: f64 = if inv {
            self.stats_data.iter().map(|v| v * v).sum()
        } else {
            self.stats_data.iter().sum()
        };
        self.set_value(sum / self.stats_data.len() as f64);
        self.entering_number = false;
    }

    pub fn stats_sum(&mut self) {
        let inv = self.inv;
        self.inv = false;
        let sum: f64 = if inv {
            self.stats_data.iter().map(|v| v * v).sum()
        } else {
            self.stats_data.iter().sum()
        };
        self.set_value(sum);
        self.entering_number = false;
    }

    pub fn stats_stddev(&mut self) {
        let n = self.stats_data.len();
        if n == 0 {
            self.error = Some("Invalid input for function.");
            return;
        }
        let inv = self.inv;
        self.inv = false;
        let denom = if inv { n } else { n.saturating_sub(1) };
        if denom == 0 {
            self.set_value(0.0);
            return;
        }
        let mean: f64 = self.stats_data.iter().sum::<f64>() / (n as f64);
        let var: f64 = self
            .stats_data
            .iter()
            .map(|v| {
                let d = v - mean;
                d * d
            })
            .sum::<f64>()
            / (denom as f64);
        self.set_value(var.sqrt());
        self.entering_number = false;
    }

    fn to_radians(&self, v: f64) -> f64 {
        match self.angle_mode {
            AngleMode::Degrees => v.to_radians(),
            AngleMode::Radians => v,
            AngleMode::Grads => v * std::f64::consts::PI / 200.0,
        }
    }

    fn from_radians(&self, r: f64) -> f64 {
        match self.angle_mode {
            AngleMode::Degrees => r.to_degrees(),
            AngleMode::Radians => r,
            AngleMode::Grads => r * 200.0 / std::f64::consts::PI,
        }
    }

    fn apply_binary(&self, lhs: f64, op: BinaryOp, rhs: f64) -> Result<f64, &'static str> {
        let res = match op {
            BinaryOp::Add => lhs + rhs,
            BinaryOp::Sub => lhs - rhs,
            BinaryOp::Mul => lhs * rhs,
            BinaryOp::Div => {
                if rhs == 0.0 {
                    return Err("Cannot divide by zero.");
                }
                lhs / rhs
            }
            BinaryOp::Mod => {
                if rhs == 0.0 {
                    return Err("Cannot divide by zero.");
                }
                lhs % rhs
            }
            BinaryOp::Pow => lhs.powf(rhs),
            BinaryOp::And => {
                let a = (lhs as i64 as u64) & self.word_width.mask();
                let b = (rhs as i64 as u64) & self.word_width.mask();
                ((a & b) & self.word_width.mask()) as i64 as f64
            }
            BinaryOp::Or => {
                let a = (lhs as i64 as u64) & self.word_width.mask();
                let b = (rhs as i64 as u64) & self.word_width.mask();
                ((a | b) & self.word_width.mask()) as i64 as f64
            }
            BinaryOp::Xor => {
                let a = (lhs as i64 as u64) & self.word_width.mask();
                let b = (rhs as i64 as u64) & self.word_width.mask();
                ((a ^ b) & self.word_width.mask()) as i64 as f64
            }
            BinaryOp::Lsh => {
                let a = (lhs as i64 as u64) & self.word_width.mask();
                let shift = (rhs as u32).min(63);
                ((a.wrapping_shl(shift)) & self.word_width.mask()) as i64 as f64
            }
            BinaryOp::Rsh => {
                let a = (lhs as i64 as u64) & self.word_width.mask();
                let shift = (rhs as u32).min(63);
                ((a.wrapping_shr(shift)) & self.word_width.mask()) as i64 as f64
            }
        };
        if !res.is_finite() {
            return Err("Result of function is undefined.");
        }
        Ok(res)
    }
}

fn format_calc_value(value: f64, radix: Radix, width: WordWidth, sci: bool) -> String {
    match radix {
        Radix::Dec => {
            if value == 0.0 {
                return "0".to_string();
            }
            if sci {
                return format!("{:.6e}", value);
            }
            if value.fract() == 0.0 && value.abs() < 1e15 {
                return format!("{}", value as i64);
            }
            let s = format!("{:.12}", value);
            let trimmed = s.trim_end_matches('0').trim_end_matches('.');
            if trimmed == "-0" {
                "0".to_string()
            } else {
                trimmed.to_string()
            }
        }
        Radix::Hex => format!("{:X}", (value as i64 as u64) & width.mask()),
        Radix::Oct => format!("{:o}", (value as i64 as u64) & width.mask()),
        Radix::Bin => format!("{:b}", (value as i64 as u64) & width.mask()),
    }
}

fn group_decimal_digits(s: &str) -> String {
    let (neg, rest) = if let Some(stripped) = s.strip_prefix('-') {
        (true, stripped)
    } else {
        (false, s)
    };
    let (int_part, frac_part) = match rest.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (rest, None),
    };
    let mut grouped = String::with_capacity(s.len() + int_part.len() / 3);
    if neg {
        grouped.push('-');
    }
    let len = int_part.len();
    for (idx, ch) in int_part.chars().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    if let Some(frac) = frac_part {
        grouped.push('.');
        grouped.push_str(frac);
    }
    grouped
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recomp::{DialogBaseUnits, PxRect};

    #[test]
    fn win2k_xp_exact_pe_counts_and_hwnd_order() {
        assert_eq!(win2k_xp::ALL_DIALOGS.len(), 4);
        assert_eq!(win2k_xp::DIALOG_101_SCIENTIFIC.controls.len(), 78);
        assert_eq!(win2k_xp::DIALOG_102_STANDARD.controls.len(), 30);
        assert_eq!(win2k_xp::DIALOG_103_STATISTICS.controls.len(), 7);
        assert_eq!(win2k_xp::DIALOG_104_LONG_OP.controls.len(), 5);
        assert_eq!(win2k_xp::ALL_MENUS.len(), 4);
        assert_eq!(win2k_xp::STRINGS.len(), 85);
        assert!(!win2k_xp::ACCELERATORS_105.is_empty());

        let calc = Win2kXpCalcRecomp::new(0x1000);
        assert_eq!(calc.tree.dialog_res_id, 102);
        assert_eq!(calc.tree.root_hwnd, 0x1000);
        assert_eq!(calc.tree.children.len(), 30);
        // Verify exact DLGTEMPLATE HWND allocation order and MapDialogRect conversion.
        for (i, child) in calc.tree.children.iter().enumerate() {
            assert_eq!(child.hwnd, 0x1000 + 1 + i as u32);
            let spec_ctrl = &win2k_xp::DIALOG_102_STANDARD.controls[i];
            assert_eq!(child.control_id, spec_ctrl.id);
            let expected_rect = DialogBaseUnits::MS_SHELL_DLG_8.map_rect(
                spec_ctrl.x,
                spec_ctrl.y,
                spec_ctrl.cx,
                spec_ctrl.cy,
            );
            assert_eq!(child.rect, expected_rect);
        }
        // Check display EDIT (control 0, ID 403): DLU (5, 1, 159, 14) with MS Shell Dlg 8pt (6, 13).
        assert_eq!(calc.tree.children[0].control_id, 403);
        assert_eq!(calc.tree.children[0].class_name, "EDIT");
        assert_eq!(
            calc.tree.children[0].rect,
            PxRect {
                x: 8,  // MulDiv(5, 6, 4) = 8
                y: 2,  // MulDiv(1, 13, 8) = 2
                w: 239, // MulDiv(159, 6, 4) = 239
                h: 23, // MulDiv(14, 13, 8) = 23
            }
        );
    }

    #[test]
    fn win2k_xp_arithmetic_memory_editing_and_mode_switch() {
        let mut calc = Win2kXpCalcRecomp::new(0x2000);
        assert_eq!(calc.display_text(), "0");

        // 7 * 6 = 42
        calc.wm_command(win2k_xp::IDC_7);
        calc.wm_command(win2k_xp::IDC_MUL);
        calc.wm_command(win2k_xp::IDC_6);
        calc.wm_command(win2k_xp::IDC_EQU);
        assert_eq!(calc.display_text(), "42");
        assert_eq!(calc.tree.get_dlg_item_text(win2k_xp::IDC_DISPLAY), Some("42"));

        // Memory: MS -> C -> MR -> M+ -> MR -> MC
        calc.wm_command(win2k_xp::IDC_MS);
        assert_eq!(calc.tree.get_dlg_item_text(win2k_xp::IDC_MEM_IND), Some("M"));
        calc.wm_command(win2k_xp::IDC_CLEAR);
        assert_eq!(calc.display_text(), "0");
        calc.wm_command(win2k_xp::IDC_MR);
        assert_eq!(calc.display_text(), "42");
        calc.wm_command(win2k_xp::IDC_MPLUS);
        calc.wm_command(win2k_xp::IDC_CLEAR);
        calc.wm_command(win2k_xp::IDC_MR);
        assert_eq!(calc.display_text(), "84");
        calc.wm_command(win2k_xp::IDC_MC);
        assert_eq!(calc.tree.get_dlg_item_text(win2k_xp::IDC_MEM_IND), Some(""));

        // Backspace, CE, C
        calc.wm_command(win2k_xp::IDC_1);
        calc.wm_command(win2k_xp::IDC_2);
        calc.wm_command(win2k_xp::IDC_3);
        assert_eq!(calc.display_text(), "123");
        calc.wm_command(win2k_xp::IDC_BACKSPACE);
        assert_eq!(calc.display_text(), "12");
        calc.wm_command(win2k_xp::IDC_CE);
        assert_eq!(calc.display_text(), "0");

        // Switch to Scientific mode (dialog 101, 78 controls)
        calc.wm_command(win2k_xp::IDM_SCIENTIFIC);
        assert_eq!(calc.mode, CalcMode::Scientific);
        assert_eq!(calc.tree.dialog_res_id, 101);
        assert_eq!(calc.tree.children.len(), 78);
        assert_eq!(calc.tree.children[0].control_id, 403);

        // Render check
        let (w, h, rgba) = calc.render_rgba32();
        assert!(w > 0 && h > 0);
        assert_eq!(rgba.len(), (w * h * 4) as usize);
    }

    #[test]
    fn win7_modes_history_and_arithmetic() {
        let mut calc = Win7CalcRecomp::new(0x3000);
        assert_eq!(calc.mode, Win7CalcMode::Standard);
        assert_eq!(calc.tree.dialog_res_id, win7::IDD_STANDARD);
        assert_eq!(calc.tree.children[0].control_id, win7::IDC_EXPR_DISPLAY);
        assert_eq!(calc.tree.children[1].control_id, win7::IDC_RESULT_DISPLAY);

        // 7 * 6 = 42 with expression history tape
        calc.wm_command(win7::IDC_7);
        calc.wm_command(win7::IDC_MUL);
        assert_eq!(
            calc.tree.get_dlg_item_text(win7::IDC_EXPR_DISPLAY),
            Some("7 * ")
        );
        calc.wm_command(win7::IDC_6);
        calc.wm_command(win7::IDC_EQU);
        assert_eq!(calc.display_text(), "42");
        assert_eq!(calc.engine.history_tape.last().map(String::as_str), Some("7 * 6 = 42"));

        // Memory including Win7 M-
        calc.wm_command(win7::IDC_MS);
        calc.wm_command(win7::IDC_1);
        calc.wm_command(win7::IDC_0);
        calc.wm_command(win7::IDC_MMINUS);
        calc.wm_command(win7::IDC_MR);
        assert_eq!(calc.display_text(), "32");
        calc.wm_command(win7::IDC_MC);

        // Switch across all 4 Win7 modes: Scientific, Programmer, Statistics, Standard
        calc.wm_command(win7::IDM_VIEW_SCIENTIFIC);
        assert_eq!(calc.mode, Win7CalcMode::Scientific);
        assert_eq!(calc.tree.dialog_res_id, win7::IDD_SCIENTIFIC);

        calc.wm_command(win7::IDM_VIEW_PROGRAMMER);
        assert_eq!(calc.mode, Win7CalcMode::Programmer);
        assert_eq!(calc.tree.dialog_res_id, win7::IDD_PROGRAMMER);
        calc.wm_command(win7::IDC_RADIX_HEX);
        assert_eq!(calc.engine.radix, Radix::Hex);
        assert_eq!(calc.display_text(), "20"); // 32 in hex = 20

        calc.wm_command(win7::IDM_VIEW_STATISTICS);
        assert_eq!(calc.mode, Win7CalcMode::Statistics);
        assert_eq!(calc.tree.dialog_res_id, win7::IDD_STATISTICS);

        calc.wm_command(win7::IDM_VIEW_STANDARD);
        assert_eq!(calc.mode, Win7CalcMode::Standard);
        assert_eq!(calc.tree.dialog_res_id, win7::IDD_STANDARD);

        let (w, h, rgba) = calc.render_rgba32();
        assert!(w > 0 && h > 0);
        assert_eq!(rgba.len(), (w * h * 4) as usize);
    }

    #[test]
    fn win2k_xp_button_centering_and_trig_precision_parity() {
        fn mock_measure(text: &str, style: crate::ported::text_render::TextStyle) -> i32 {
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
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
        }

        // Verify every push button label in Win2K/XP Standard and Scientific modes is centered
        // both without and with a host TrueType renderer.
        for use_host in [false, true] {
            let _guard = if use_host {
                Some(crate::ported::text_render::install_host_text_renderer(
                    mock_draw,
                    mock_measure,
                ))
            } else {
                None
            };
            for mode in [CalcMode::Standard, CalcMode::Scientific] {
                let calc = Win2kXpCalcRecomp::with_mode(0x7000, mode);
                let mut checked = 0usize;
                for c in &calc.tree.children {
                    if !c.visible || c.class_name != "BUTTON" {
                        continue;
                    }
                    let bs_type = c.style & 0x0000_000F;
                    if bs_type == 0x03 || bs_type == 0x04 || bs_type == 0x07 || bs_type == 0x09 {
                        continue;
                    }
                    let placement = calc
                        .button_label_placement(c.control_id)
                        .expect("push button must have centered placement");
                    assert!(
                        placement.horizontal_center_error_px() <= 1,
                        "win2k {:?} host={} button {} ('{}') horiz err {}",
                        mode,
                        use_host,
                        c.control_id,
                        c.text,
                        placement.horizontal_center_error_px()
                    );
                    assert!(
                        placement.vertical_center_error_px() <= 1,
                        "win2k {:?} host={} button {} ('{}') vert err {}",
                        mode,
                        use_host,
                        c.control_id,
                        c.text,
                        placement.vertical_center_error_px()
                    );
                    checked += 1;
                }
                assert!(checked >= 25);
                let (w, h, rgba) = calc.render_rgba32();
                assert_eq!(rgba.len(), (w * h * 4) as usize);
            }
        }

        // Verify exact trig zero snapping and tan(90 deg) domain error in shared CalcEngine.
        let mut eng = CalcEngine::new();
        eng.angle_mode = AngleMode::Degrees;
        eng.set_value(90.0);
        eng.trig_cos();
        assert_eq!(eng.display_text(), "0");
        eng.set_value(180.0);
        eng.trig_sin();
        assert_eq!(eng.display_text(), "0");
        eng.set_value(90.0);
        eng.trig_tan();
        assert!(eng.error.is_some());
        eng.clear_all();
        eng.input_digit(0);
        eng.input_decimal();
        eng.input_digit(1);
        eng.set_binary_op(BinaryOp::Add);
        eng.input_digit(0);
        eng.input_decimal();
        eng.input_digit(2);
        eng.equals();
        assert_eq!(eng.display_text(), "0.3");
    }
}
