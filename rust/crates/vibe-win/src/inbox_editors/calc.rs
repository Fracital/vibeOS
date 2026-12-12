//! Zero-dependency Rust implementation of Windows `calc.exe`
//! (Standard, Scientific, and Programmer modes).

use std::fmt;

/// Active calculator mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcMode {
    Standard,
    Scientific,
    Programmer,
}

/// Angle unit for Scientific trigonometric functions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AngleUnit {
    Degrees,
    Radians,
    Gradians,
}

/// Radix for Programmer mode display and input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NumBase {
    Hex,
    Dec,
    Oct,
    Bin,
}

impl NumBase {
    pub fn radix(self) -> u32 {
        match self {
            Self::Hex => 16,
            Self::Dec => 10,
            Self::Oct => 8,
            Self::Bin => 2,
        }
    }
}

/// Bit width for Programmer mode masking and two's-complement sign extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordWidth {
    Qword,
    Dword,
    Word,
    Byte,
}

impl WordWidth {
    pub fn bits(self) -> u32 {
        match self {
            Self::Qword => 64,
            Self::Dword => 32,
            Self::Word => 16,
            Self::Byte => 8,
        }
    }

    pub fn mask(self) -> u64 {
        match self {
            Self::Qword => u64::MAX,
            Self::Dword => 0xFFFF_FFFF,
            Self::Word => 0xFFFF,
            Self::Byte => 0xFF,
        }
    }

    pub fn sign_extend(self, value: u64) -> i64 {
        let masked = value & self.mask();
        match self {
            Self::Qword => masked as i64,
            Self::Dword => (masked as u32) as i32 as i64,
            Self::Word => (masked as u16) as i16 as i64,
            Self::Byte => (masked as u8) as i8 as i64,
        }
    }

    pub fn truncate(self, value: u64) -> u64 {
        value & self.mask()
    }
}

/// Binary operators across Standard, Scientific, and Programmer modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Pow,
    BitAnd,
    BitOr,
    BitXor,
    Lsh,
    Rsh,
}

impl BinaryOp {
    fn precedence(self) -> u8 {
        match self {
            Self::BitOr => 1,
            Self::BitXor => 2,
            Self::BitAnd => 3,
            Self::Lsh | Self::Rsh => 4,
            Self::Add | Self::Sub => 5,
            Self::Mul | Self::Div | Self::Mod => 6,
            Self::Pow => 7,
        }
    }
}

/// Unary operations across Standard, Scientific, and Programmer modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnaryOp {
    Reciprocal,
    Sqrt,
    Square,
    Negate,
    Sin,
    Cos,
    Tan,
    Ln,
    Log10,
    Exp,
    TenPow,
    Factorial,
    BitNot,
}

/// Calculator error conditions matching Windows `calc.exe` messages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcError {
    DivideByZero,
    InvalidInput,
    Overflow,
}

impl fmt::Display for CalcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DivideByZero => write!(f, "Cannot divide by zero"),
            Self::InvalidInput => write!(f, "Invalid input"),
            Self::Overflow => write!(f, "Overflow"),
        }
    }
}

#[derive(Debug, Clone)]
struct EvalFrame {
    /// Stack of `(lhs_value, pending_op)` for precedence evaluation.
    ops: Vec<(f64, BinaryOp)>,
    int_ops: Vec<(u64, BinaryOp)>,
}

impl EvalFrame {
    fn new() -> Self {
        Self {
            ops: Vec::new(),
            int_ops: Vec::new(),
        }
    }
}

/// Core state machine for Windows `calc.exe`.
#[derive(Debug, Clone)]
pub struct CalcEngine {
    mode: CalcMode,
    angle_unit: AngleUnit,
    base: NumBase,
    width: WordWidth,

    /// Current floating-point value (Standard / Scientific).
    current: f64,
    /// Current unsigned masked integer value (Programmer).
    current_int: u64,

    /// Text buffer while the user is actively typing digits.
    entry_buffer: String,
    entering: bool,
    /// True right after a binary operator is pressed, before typing the next operand.
    awaiting_operand: bool,

    /// Evaluation frames: index 0 is top-level, each `(` pushes a new frame.
    frames: Vec<EvalFrame>,

    /// Last `(operator, rhs)` for Windows Calculator repeated `=` behavior.
    repeat_op: Option<(BinaryOp, f64)>,
    repeat_int_op: Option<(BinaryOp, u64)>,

    /// Memory register (`MC`, `MR`, `MS`, `M+`, `M-`).
    memory: f64,
    memory_int: u64,
    has_memory: bool,

    error: Option<CalcError>,
}

impl Default for CalcEngine {
    fn default() -> Self {
        Self::new(CalcMode::Standard)
    }
}

impl CalcEngine {
    pub fn new(mode: CalcMode) -> Self {
        Self {
            mode,
            angle_unit: AngleUnit::Degrees,
            base: NumBase::Dec,
            width: WordWidth::Qword,
            current: 0.0,
            current_int: 0,
            entry_buffer: String::from("0"),
            entering: false,
            awaiting_operand: false,
            frames: vec![EvalFrame::new()],
            repeat_op: None,
            repeat_int_op: None,
            memory: 0.0,
            memory_int: 0,
            has_memory: false,
            error: None,
        }
    }

    pub fn mode(&self) -> CalcMode {
        self.mode
    }

    /// Switch calculator mode (resets active calculation like Windows `calc.exe`,
    /// preserving memory).
    pub fn set_mode(&mut self, mode: CalcMode) {
        if self.mode == mode {
            return;
        }
        self.mode = mode;
        self.clear_all();
    }

    pub fn angle_unit(&self) -> AngleUnit {
        self.angle_unit
    }

    pub fn set_angle_unit(&mut self, unit: AngleUnit) {
        self.angle_unit = unit;
    }

    pub fn base(&self) -> NumBase {
        self.base
    }

    /// Change Programmer radix without losing the current integer value.
    pub fn set_base(&mut self, base: NumBase) {
        self.base = base;
        if self.mode == CalcMode::Programmer {
            self.entering = false;
            self.entry_buffer = self.format_programmer(self.current_int);
        }
    }

    pub fn width(&self) -> WordWidth {
        self.width
    }

    /// Change Programmer word width, masking the current integer value.
    pub fn set_width(&mut self, width: WordWidth) {
        self.width = width;
        if self.mode == CalcMode::Programmer {
            self.current_int = width.truncate(self.current_int);
            self.entering = false;
            self.entry_buffer = self.format_programmer(self.current_int);
        }
    }

    pub fn error(&self) -> Option<CalcError> {
        self.error
    }

    pub fn value(&self) -> f64 {
        if self.mode == CalcMode::Programmer {
            self.width.sign_extend(self.current_int) as f64
        } else {
            self.current
        }
    }

    pub fn int_value(&self) -> u64 {
        self.width.truncate(self.current_int)
    }

    pub fn signed_int_value(&self) -> i64 {
        self.width.sign_extend(self.current_int)
    }

    pub fn has_memory(&self) -> bool {
        self.has_memory
    }

    pub fn memory_value(&self) -> f64 {
        if self.mode == CalcMode::Programmer {
            self.width.sign_extend(self.memory_int) as f64
        } else {
            self.memory
        }
    }

    pub fn paren_depth(&self) -> usize {
        self.frames.len().saturating_sub(1)
    }

    /// Current display string matching Windows Calculator formatting.
    pub fn display(&self) -> String {
        if let Some(err) = self.error {
            return err.to_string();
        }
        if self.mode == CalcMode::Programmer {
            return self.format_programmer(self.current_int);
        }
        if self.entering {
            return self.entry_buffer.clone();
        }
        format_float(self.current)
    }

    /// Input a digit character (`'0'..='9'`, `'A'..='F'`, `'a'..='f'`).
    pub fn input_digit(&mut self, ch: char) {
        if self.error.is_some() {
            self.clear_all();
        }
        if self.mode == CalcMode::Programmer {
            let Some(digit) = ch.to_digit(self.base.radix()) else {
                return;
            };
            let radix = self.base.radix() as u64;
            let next_val = if !self.entering || self.awaiting_operand {
                digit as u64
            } else {
                match self
                    .current_int
                    .checked_mul(radix)
                    .and_then(|v| v.checked_add(digit as u64))
                {
                    Some(v) if v <= self.width.mask() => v,
                    _ => return,
                }
            };
            self.current_int = self.width.truncate(next_val);
            self.entering = true;
            self.awaiting_operand = false;
            self.entry_buffer = self.format_programmer(self.current_int);
            return;
        }

        if !ch.is_ascii_digit() {
            return;
        }
        if !self.entering || self.awaiting_operand {
            self.entry_buffer.clear();
            self.entry_buffer.push(ch);
            self.entering = true;
            self.awaiting_operand = false;
        } else if self.entry_buffer == "0" {
            self.entry_buffer.clear();
            self.entry_buffer.push(ch);
        } else if self.entry_buffer == "-0" {
            self.entry_buffer.clear();
            self.entry_buffer.push('-');
            self.entry_buffer.push(ch);
        } else {
            self.entry_buffer.push(ch);
        }
        if let Ok(v) = self.entry_buffer.parse::<f64>() {
            self.current = v;
        }
    }

    /// Input decimal point `.` (ignored in Programmer mode or if already present).
    pub fn input_decimal(&mut self) {
        if self.mode == CalcMode::Programmer {
            return;
        }
        if self.error.is_some() {
            self.clear_all();
        }
        if !self.entering || self.awaiting_operand {
            self.entry_buffer = String::from("0.");
            self.current = 0.0;
            self.entering = true;
            self.awaiting_operand = false;
        } else if !self.entry_buffer.contains('.') {
            self.entry_buffer.push('.');
        }
    }

    /// Input a multi-character number convenience helper (e.g. `"123.45"` or `"FF"`).
    pub fn input_number(&mut self, s: &str) {
        let mut neg = false;
        for (idx, ch) in s.chars().enumerate() {
            if idx == 0 && ch == '-' {
                neg = true;
            } else if ch == '.' {
                self.input_decimal();
            } else {
                self.input_digit(ch);
            }
        }
        if neg {
            self.apply_unary(UnaryOp::Negate);
        }
    }

    /// Backspace key: deletes last typed digit while entering.
    pub fn backspace(&mut self) {
        if self.error.is_some() || !self.entering || self.awaiting_operand {
            return;
        }
        if self.mode == CalcMode::Programmer {
            let radix = self.base.radix() as u64;
            self.current_int /= radix;
            self.entry_buffer = self.format_programmer(self.current_int);
            return;
        }
        self.entry_buffer.pop();
        if self.entry_buffer.is_empty() || self.entry_buffer == "-" {
            self.entry_buffer = String::from("0");
            self.current = 0.0;
        } else if let Ok(v) = self.entry_buffer.parse::<f64>() {
            self.current = v;
        }
    }

    /// `CE`: Clear Entry (preserves pending operator and accumulator).
    pub fn clear_entry(&mut self) {
        if self.error.is_some() {
            self.clear_all();
            return;
        }
        self.current = 0.0;
        self.current_int = 0;
        self.entry_buffer = String::from("0");
        self.entering = false;
    }

    /// `C`: Clear All (preserves memory register).
    pub fn clear_all(&mut self) {
        self.current = 0.0;
        self.current_int = 0;
        self.entry_buffer = String::from("0");
        self.entering = false;
        self.awaiting_operand = false;
        self.frames.clear();
        self.frames.push(EvalFrame::new());
        self.repeat_op = None;
        self.repeat_int_op = None;
        self.error = None;
    }

    /// Insert mathematical constant `pi` (Scientific mode).
    pub fn input_pi(&mut self) {
        if self.mode == CalcMode::Programmer {
            return;
        }
        if self.error.is_some() {
            self.clear_all();
        }
        self.current = std::f64::consts::PI;
        self.entering = false;
        self.awaiting_operand = false;
    }

    /// Insert Euler's constant `e` (Scientific mode).
    pub fn input_e(&mut self) {
        if self.mode == CalcMode::Programmer {
            return;
        }
        if self.error.is_some() {
            self.clear_all();
        }
        self.current = std::f64::consts::E;
        self.entering = false;
        self.awaiting_operand = false;
    }

    /// Open parenthesis `(` (Scientific and Programmer modes).
    pub fn open_paren(&mut self) {
        if self.mode == CalcMode::Standard {
            return;
        }
        if self.error.is_some() {
            self.clear_all();
        }
        self.frames.push(EvalFrame::new());
        self.current = 0.0;
        self.current_int = 0;
        self.entry_buffer = String::from("0");
        self.entering = false;
        self.awaiting_operand = true;
    }

    /// Close parenthesis `)` (evaluates the innermost parenthesized group).
    pub fn close_paren(&mut self) {
        if self.mode == CalcMode::Standard || self.frames.len() <= 1 {
            return;
        }
        if self.error.is_some() {
            return;
        }
        if self.mode == CalcMode::Programmer {
            let mut val = self.current_int;
            if let Some(frame) = self.frames.pop() {
                for (lhs, op) in frame.int_ops.into_iter().rev() {
                    match self.eval_int_binary(lhs, op, val) {
                        Ok(res) => val = res,
                        Err(err) => {
                            self.error = Some(err);
                            return;
                        }
                    }
                }
            }
            self.current_int = self.width.truncate(val);
            self.entering = false;
            self.awaiting_operand = false;
            return;
        }

        let mut val = self.current;
        if let Some(frame) = self.frames.pop() {
            for (lhs, op) in frame.ops.into_iter().rev() {
                match eval_float_binary(lhs, op, val) {
                    Ok(res) => val = res,
                    Err(err) => {
                        self.error = Some(err);
                        return;
                    }
                }
            }
        }
        self.current = val;
        self.entering = false;
        self.awaiting_operand = false;
    }

    /// Press a binary operator button (`+`, `-`, `*`, `/`, `^`, `AND`, etc.).
    pub fn press_operator(&mut self, op: BinaryOp) {
        if self.error.is_some() {
            return;
        }
        if self.mode == CalcMode::Programmer {
            self.press_operator_programmer(op);
            return;
        }

        let frame = self.frames.last_mut().expect("at least one eval frame");
        if self.awaiting_operand && !frame.ops.is_empty() {
            // Replacing the pending operator before typing the next operand.
            if let Some(last) = frame.ops.last_mut() {
                last.1 = op;
            }
            return;
        }

        let mut val = self.current;
        let use_precedence = self.mode == CalcMode::Scientific;
        while let Some(&(lhs, prev_op)) = frame.ops.last() {
            let should_reduce = if use_precedence {
                prev_op.precedence() >= op.precedence()
            } else {
                true
            };
            if !should_reduce {
                break;
            }
            frame.ops.pop();
            match eval_float_binary(lhs, prev_op, val) {
                Ok(res) => val = res,
                Err(err) => {
                    self.error = Some(err);
                    return;
                }
            }
        }

        self.current = val;
        frame.ops.push((val, op));
        self.entering = false;
        self.awaiting_operand = true;
        self.repeat_op = None;
    }

    fn press_operator_programmer(&mut self, op: BinaryOp) {
        let width = self.width;
        let frame = self.frames.last_mut().expect("at least one eval frame");
        if self.awaiting_operand && !frame.int_ops.is_empty() {
            if let Some(last) = frame.int_ops.last_mut() {
                last.1 = op;
            }
            return;
        }

        let mut val = width.truncate(self.current_int);
        while let Some(&(lhs, prev_op)) = frame.int_ops.last() {
            if prev_op.precedence() < op.precedence() {
                break;
            }
            frame.int_ops.pop();
            match eval_int_binary(width, lhs, prev_op, val) {
                Ok(res) => val = res,
                Err(err) => {
                    self.error = Some(err);
                    return;
                }
            }
        }

        self.current_int = width.truncate(val);
        frame.int_ops.push((self.current_int, op));
        self.entering = false;
        self.awaiting_operand = true;
        self.repeat_int_op = None;
    }

    /// Press `=` (evaluates pending operations and enables repeated `=`).
    pub fn press_equals(&mut self) {
        if self.error.is_some() {
            return;
        }
        if self.mode == CalcMode::Programmer {
            self.press_equals_programmer();
            return;
        }

        // Collapse all open parentheses down to frame 0.
        while self.frames.len() > 1 {
            self.close_paren();
            if self.error.is_some() {
                return;
            }
        }

        let frame = self.frames.last_mut().expect("root frame");
        if frame.ops.is_empty() {
            if let Some((op, rhs)) = self.repeat_op {
                match eval_float_binary(self.current, op, rhs) {
                    Ok(res) => self.current = res,
                    Err(err) => {
                        self.error = Some(err);
                        return;
                    }
                }
            }
            self.entering = false;
            self.awaiting_operand = false;
            return;
        }

        let mut val = self.current;
        // Record the innermost `(op, rhs)` for repeated `=`.
        if let Some(&(_, last_op)) = frame.ops.last() {
            self.repeat_op = Some((last_op, val));
        }

        while let Some((lhs, op)) = frame.ops.pop() {
            match eval_float_binary(lhs, op, val) {
                Ok(res) => val = res,
                Err(err) => {
                    self.error = Some(err);
                    return;
                }
            }
        }

        self.current = val;
        self.entering = false;
        self.awaiting_operand = false;
    }

    fn press_equals_programmer(&mut self) {
        while self.frames.len() > 1 {
            self.close_paren();
            if self.error.is_some() {
                return;
            }
        }

        let frame = self.frames.last_mut().expect("root frame");
        if frame.int_ops.is_empty() {
            if let Some((op, rhs)) = self.repeat_int_op {
                match self.eval_int_binary(self.current_int, op, rhs) {
                    Ok(res) => self.current_int = self.width.truncate(res),
                    Err(err) => {
                        self.error = Some(err);
                        return;
                    }
                }
            }
            self.entering = false;
            self.awaiting_operand = false;
            return;
        }

        let mut val = self.width.truncate(self.current_int);
        if let Some(&(_, last_op)) = frame.int_ops.last() {
            self.repeat_int_op = Some((last_op, val));
        }

        let ops: Vec<(u64, BinaryOp)> = frame.int_ops.drain(..).collect();
        for (lhs, op) in ops.into_iter().rev() {
            match self.eval_int_binary(lhs, op, val) {
                Ok(res) => val = res,
                Err(err) => {
                    self.error = Some(err);
                    return;
                }
            }
        }

        self.current_int = self.width.truncate(val);
        self.entering = false;
        self.awaiting_operand = false;
    }

    /// Press `%` (Windows Calculator exact percentage semantics).
    pub fn press_percent(&mut self) {
        if self.error.is_some() || self.mode == CalcMode::Programmer {
            return;
        }
        let pending = self.frames.last().and_then(|f| f.ops.last().copied());
        match pending {
            Some((lhs, BinaryOp::Add | BinaryOp::Sub)) => {
                self.current = lhs * (self.current / 100.0);
            }
            Some((_, BinaryOp::Mul | BinaryOp::Div)) => {
                self.current /= 100.0;
            }
            _ => {
                self.current = 0.0;
            }
        }
        self.entering = false;
        self.awaiting_operand = false;
    }

    /// Apply a unary operator (`1/x`, `sqrt`, `x^2`, `+/-`, `sin`, `ln`, `n!`, `NOT`, ...).
    pub fn apply_unary(&mut self, op: UnaryOp) {
        if self.error.is_some() {
            return;
        }
        if self.mode == CalcMode::Programmer {
            match op {
                UnaryOp::Negate => {
                    let neg = self.width.sign_extend(self.current_int).wrapping_neg() as u64;
                    self.current_int = self.width.truncate(neg);
                }
                UnaryOp::BitNot => {
                    self.current_int = self.width.truncate(!self.current_int);
                }
                _ => return,
            }
            self.entering = false;
            self.awaiting_operand = false;
            self.entry_buffer = self.format_programmer(self.current_int);
            return;
        }

        if op == UnaryOp::Negate && self.entering && !self.awaiting_operand {
            if self.entry_buffer.starts_with('-') {
                self.entry_buffer.remove(0);
            } else if self.entry_buffer != "0" {
                self.entry_buffer.insert(0, '-');
            }
            self.current = -self.current;
            if self.current == 0.0 {
                self.current = 0.0;
            }
            return;
        }

        let res = match op {
            UnaryOp::Negate => Ok(if self.current == 0.0 { 0.0 } else { -self.current }),
            UnaryOp::Reciprocal => {
                if self.current == 0.0 {
                    Err(CalcError::DivideByZero)
                } else {
                    Ok(1.0 / self.current)
                }
            }
            UnaryOp::Sqrt => {
                if self.current < 0.0 {
                    Err(CalcError::InvalidInput)
                } else {
                    Ok(self.current.sqrt())
                }
            }
            UnaryOp::Square => check_finite(self.current * self.current),
            UnaryOp::Sin => Ok(trig_sin(self.current, self.angle_unit)),
            UnaryOp::Cos => Ok(trig_cos(self.current, self.angle_unit)),
            UnaryOp::Tan => trig_tan(self.current, self.angle_unit),
            UnaryOp::Ln => {
                if self.current <= 0.0 {
                    Err(CalcError::InvalidInput)
                } else {
                    Ok(self.current.ln())
                }
            }
            UnaryOp::Log10 => {
                if self.current <= 0.0 {
                    Err(CalcError::InvalidInput)
                } else {
                    Ok(self.current.log10())
                }
            }
            UnaryOp::Exp => check_finite(self.current.exp()),
            UnaryOp::TenPow => check_finite(10.0_f64.powf(self.current)),
            UnaryOp::Factorial => eval_factorial(self.current),
            UnaryOp::BitNot => Ok(self.current),
        };

        match res {
            Ok(v) => {
                self.current = if v == 0.0 { 0.0 } else { v };
                self.entering = false;
                self.awaiting_operand = false;
            }
            Err(err) => {
                self.error = Some(err);
            }
        }
    }

    // ---- Memory operations (MC / MR / MS / M+ / M-) ----

    pub fn memory_clear(&mut self) {
        self.memory = 0.0;
        self.memory_int = 0;
        self.has_memory = false;
    }

    pub fn memory_recall(&mut self) {
        if self.error.is_some() {
            self.clear_all();
        }
        if self.mode == CalcMode::Programmer {
            self.current_int = self.width.truncate(self.memory_int);
            self.entry_buffer = self.format_programmer(self.current_int);
        } else {
            self.current = self.memory;
        }
        self.entering = false;
        self.awaiting_operand = false;
    }

    pub fn memory_store(&mut self) {
        if self.error.is_some() {
            return;
        }
        if self.mode == CalcMode::Programmer {
            self.memory_int = self.width.truncate(self.current_int);
            self.memory = self.width.sign_extend(self.memory_int) as f64;
        } else {
            self.memory = self.current;
            self.memory_int = self.width.truncate(self.current as i64 as u64);
        }
        self.has_memory = true;
        self.entering = false;
    }

    pub fn memory_add(&mut self) {
        if self.error.is_some() {
            return;
        }
        if self.mode == CalcMode::Programmer {
            self.memory_int = self
                .width
                .truncate(self.memory_int.wrapping_add(self.current_int));
            self.memory = self.width.sign_extend(self.memory_int) as f64;
        } else {
            self.memory += self.current;
        }
        self.has_memory = true;
        self.entering = false;
    }

    pub fn memory_sub(&mut self) {
        if self.error.is_some() {
            return;
        }
        if self.mode == CalcMode::Programmer {
            self.memory_int = self
                .width
                .truncate(self.memory_int.wrapping_sub(self.current_int));
            self.memory = self.width.sign_extend(self.memory_int) as f64;
        } else {
            self.memory -= self.current;
        }
        self.has_memory = true;
        self.entering = false;
    }

    fn format_programmer(&self, val: u64) -> String {
        let masked = self.width.truncate(val);
        match self.base {
            NumBase::Hex => format!("{:X}", masked),
            NumBase::Dec => format!("{}", self.width.sign_extend(masked)),
            NumBase::Oct => format!("{:o}", masked),
            NumBase::Bin => format!("{:b}", masked),
        }
    }

    fn eval_int_binary(&self, lhs: u64, op: BinaryOp, rhs: u64) -> Result<u64, CalcError> {
        eval_int_binary(self.width, lhs, op, rhs)
    }
}

fn eval_int_binary(width: WordWidth, lhs: u64, op: BinaryOp, rhs: u64) -> Result<u64, CalcError> {
    let a = width.truncate(lhs);
    let b = width.truncate(rhs);
    let res = match op {
        BinaryOp::Add => a.wrapping_add(b),
        BinaryOp::Sub => a.wrapping_sub(b),
        BinaryOp::Mul => a.wrapping_mul(b),
        BinaryOp::Div => {
            let sb = width.sign_extend(b);
            if sb == 0 {
                return Err(CalcError::DivideByZero);
            }
            let sa = width.sign_extend(a);
            sa.wrapping_div(sb) as u64
        }
        BinaryOp::Mod => {
            let sb = width.sign_extend(b);
            if sb == 0 {
                return Err(CalcError::DivideByZero);
            }
            let sa = width.sign_extend(a);
            sa.wrapping_rem(sb) as u64
        }
        BinaryOp::BitAnd => a & b,
        BinaryOp::BitOr => a | b,
        BinaryOp::BitXor => a ^ b,
        BinaryOp::Lsh => {
            let shift = b as u32;
            if shift >= width.bits() {
                0
            } else {
                a.wrapping_shl(shift)
            }
        }
        BinaryOp::Rsh => {
            let shift = b as u32;
            let sa = width.sign_extend(a);
            if shift >= width.bits() {
                if sa < 0 { width.mask() } else { 0 }
            } else {
                (sa >> shift) as u64
            }
        }
        BinaryOp::Pow => {
            let exp = b.min(u32::MAX as u64) as u32;
            a.wrapping_pow(exp)
        }
    };
    Ok(width.truncate(res))
}

fn check_finite(v: f64) -> Result<f64, CalcError> {
    if v.is_nan() {
        Err(CalcError::InvalidInput)
    } else if v.is_infinite() {
        Err(CalcError::Overflow)
    } else {
        Ok(if v == 0.0 { 0.0 } else { v })
    }
}

fn eval_float_binary(lhs: f64, op: BinaryOp, rhs: f64) -> Result<f64, CalcError> {
    match op {
        BinaryOp::Add => check_finite(lhs + rhs),
        BinaryOp::Sub => check_finite(lhs - rhs),
        BinaryOp::Mul => check_finite(lhs * rhs),
        BinaryOp::Div => {
            if rhs == 0.0 {
                Err(CalcError::DivideByZero)
            } else {
                check_finite(lhs / rhs)
            }
        }
        BinaryOp::Mod => {
            if rhs == 0.0 {
                Err(CalcError::DivideByZero)
            } else {
                check_finite(lhs % rhs)
            }
        }
        BinaryOp::Pow => check_finite(lhs.powf(rhs)),
        BinaryOp::BitAnd | BinaryOp::BitOr | BinaryOp::BitXor | BinaryOp::Lsh | BinaryOp::Rsh => {
            Ok(rhs)
        }
    }
}

fn to_radians(angle: f64, unit: AngleUnit) -> f64 {
    match unit {
        AngleUnit::Degrees => angle * (std::f64::consts::PI / 180.0),
        AngleUnit::Radians => angle,
        AngleUnit::Gradians => angle * (std::f64::consts::PI / 200.0),
    }
}

fn clamp_trig_zero(v: f64) -> f64 {
    if v.abs() < 1e-15 { 0.0 } else { v }
}

fn trig_sin(angle: f64, unit: AngleUnit) -> f64 {
    clamp_trig_zero(to_radians(angle, unit).sin())
}

fn trig_cos(angle: f64, unit: AngleUnit) -> f64 {
    clamp_trig_zero(to_radians(angle, unit).cos())
}

fn trig_tan(angle: f64, unit: AngleUnit) -> Result<f64, CalcError> {
    match unit {
        AngleUnit::Degrees => {
            let rem = angle.rem_euclid(180.0);
            if (rem - 90.0).abs() < 1e-12 {
                return Err(CalcError::InvalidInput);
            }
        }
        AngleUnit::Gradians => {
            let rem = angle.rem_euclid(200.0);
            if (rem - 100.0).abs() < 1e-12 {
                return Err(CalcError::InvalidInput);
            }
        }
        AngleUnit::Radians => {}
    }
    let val = to_radians(angle, unit).tan();
    if !val.is_finite() {
        Err(CalcError::InvalidInput)
    } else {
        Ok(clamp_trig_zero(val))
    }
}

fn eval_factorial(x: f64) -> Result<f64, CalcError> {
    if !x.is_finite() || x < 0.0 || x.fract() != 0.0 {
        return Err(CalcError::InvalidInput);
    }
    if x > 170.0 {
        return Err(CalcError::Overflow);
    }
    let n = x as u64;
    let mut acc = 1.0_f64;
    for k in 2..=n {
        acc *= k as f64;
    }
    check_finite(acc)
}

fn format_float(v: f64) -> String {
    if v == 0.0 {
        return String::from("0");
    }
    if v.fract() == 0.0 && v.abs() < 1e15 {
        return format!("{}", v as i64);
    }
    format!("{}", v)
}
