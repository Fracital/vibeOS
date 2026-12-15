// PORT-REF: calc.exe:scicomm.c:RealProcessCommands
// PORT-REF: calc.exe:scioper.c:DoOperation
// PORT-REF: calc.exe:scifunc.c:SciCalcFunctions
// PORT-REF: calc.exe:scidisp.c:DisplayNum
// PORT-REF: calc.exe:input.c:CIO_bAddDigit
// PORT-REF: calc.exe:sciset.c:SetRadix
// PORT-REF: calc.exe:scimenu.c:MenuFunctions

//! 1:1 port of the NT 5.1 `calc.exe` calculation engine, input buffer,
//! precedence and parentheses stacks, unary/binary math, radix/word-width
//! conversion, digit grouping, and menu command state machine.

use super::rc::*;

/// Maximum digits in a number input buffer (64 bits in binary).
// PORT-REF: calc.exe:input.h:MAX_STRLEN
pub const MAX_STRLEN: usize = 64;
pub const C_NUM_MAX_DIGITS: usize = MAX_STRLEN;
pub const C_EXP_MAX_DIGITS: usize = 4;

/// Maximum nesting depth for parentheses and precedence stacks.
// PORT-REF: calc.exe:calc.c:ghnoParNum
pub const MAX_STACK_DEPTH: usize = 25;

/// Word bit-width masks matching `g_ahnoChopNumbers[4]` in `calc.c`.
// PORT-REF: calc.exe:calc.c:g_ahnoChopNumbers
pub const CHOP_MASKS: [u64; 4] = [
    u64::MAX,           // 0: Qword (64-bit)
    0x0000_0000_FFFF_FFFF, // 1: Dword (32-bit)
    0x0000_0000_0000_FFFF, // 2: Word  (16-bit)
    0x0000_0000_0000_00FF, // 3: Byte  (8-bit)
];

/// Calculator view mode (`nCalc` in `calc.c`: 0 = Scientific, 1 = Standard, 2 = Programmer).
// PORT-REF: calc.exe:calc.c:nCalc
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcView {
    Scientific = 0,
    Standard = 1,
    Programmer = 2,
}

/// Angle unit mode (`ANGLE_TYPE` / `nDecMode` in `calc.c`).
// PORT-REF: calc.exe:calc.c:nDecMode
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AngleMode {
    Degrees = 0,
    Radians = 1,
    Grads = 2,
}

impl AngleMode {
    pub fn from_index(idx: usize) -> Self {
        match idx {
            1 => Self::Radians,
            2 => Self::Grads,
            _ => Self::Degrees,
        }
    }
}

/// Integer word width mode (`nHexMode` in `calc.c`).
// PORT-REF: calc.exe:calc.c:nHexMode
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordWidth {
    Qword = 0,
    Dword = 1,
    Word = 2,
    Byte = 3,
}

impl WordWidth {
    pub fn from_index(idx: usize) -> Self {
        match idx {
            1 => Self::Dword,
            2 => Self::Word,
            3 => Self::Byte,
            _ => Self::Qword,
        }
    }

    pub const fn bits(self) -> i32 {
        match self {
            Self::Qword => 64,
            Self::Dword => 32,
            Self::Word => 16,
            Self::Byte => 8,
        }
    }

    /// Sign-extend a masked unsigned value using this word width.
    pub const fn sign_extend(self, u: u64) -> i64 {
        match self {
            Self::Byte => (u as u8 as i8) as i64,
            Self::Word => (u as u16 as i16) as i64,
            Self::Dword => (u as u32 as i32) as i64,
            Self::Qword => u as i64,
        }
    }

    pub const fn mask(self) -> u64 {
        CHOP_MASKS[self as usize]
    }
}

/// Number display format (`eNUMOBJ_FMT` / `nFE` in `calc.c`).
// PORT-REF: calc.exe:calc.c:nFE
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NumFmt {
    Float = 0,
    Scientific = 1,
}

/// Numeric value stored in calculator registers (`HNUMOBJ` equivalent).
/// Keeps exact 64-bit integers for non-decimal radices and bitwise math,
/// and IEEE-754 `f64` for decimal/scientific operations.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum CalcNum {
    Float(f64),
    Int(u64),
}

impl CalcNum {
    pub const ZERO: Self = Self::Float(0.0);

    pub fn is_zero(self) -> bool {
        match self {
            Self::Float(v) => v == 0.0,
            Self::Int(u) => u == 0,
        }
    }

    pub fn as_f64(self) -> f64 {
        match self {
            Self::Float(v) => v,
            Self::Int(u) => u as f64,
        }
    }

    /// Truncate to integer and apply two's complement + word-width mask,
    /// matching `DisplayNum` in `scidisp.c`.
    // PORT-REF: calc.exe:scidisp.c:DisplayNum
    pub fn to_masked_u64(self, mask: u64) -> u64 {
        match self {
            Self::Int(u) => u & mask,
            Self::Float(v) => {
                if !v.is_finite() {
                    return 0;
                }
                let t = v.trunc();
                if t < 0.0 {
                    // Two's complement: -(abs) == (!((abs) - 1)) in 64-bit.
                    let abs_u = (-t) as u64;
                    abs_u.wrapping_neg() & mask
                } else {
                    (t as u64) & mask
                }
            }
        }
    }

    /// Truncate to signed 64-bit integer for decimal-mode bitwise operations.
    pub fn to_trunc_i64(self) -> i64 {
        match self {
            Self::Int(u) => u as i64,
            Self::Float(v) => v.trunc() as i64,
        }
    }

    pub fn negate(self, int_math: bool, mask: u64) -> Self {
        if int_math {
            let u = self.to_masked_u64(mask);
            Self::Int(u.wrapping_neg() & mask)
        } else {
            let v = self.as_f64();
            if v == 0.0 {
                Self::Float(0.0)
            } else {
                Self::Float(-v)
            }
        }
    }
}

/// One section (mantissa or exponent) of `CALCINPUTOBJ` from `input.h`.
// PORT-REF: calc.exe:input.h:CALCNUMSEC
#[derive(Debug, Clone)]
pub struct CalcNumSec {
    pub f_empty: bool,
    pub f_neg: bool,
    pub val: String,
}

impl CalcNumSec {
    pub fn new() -> Self {
        Self {
            f_empty: true,
            f_neg: false,
            val: String::from("0"),
        }
    }

    // PORT-REF: calc.exe:input.c:CIO_vClearNSec
    pub fn clear(&mut self) {
        self.f_empty = true;
        self.f_neg = false;
        self.val.clear();
        self.val.push('0');
    }
}

impl Default for CalcNumSec {
    fn default() -> Self {
        Self::new()
    }
}

/// Decimal/radix digit recording buffer ported 1:1 from `input.c`.
// PORT-REF: calc.exe:input.h:CALCINPUTOBJ
#[derive(Debug, Clone)]
pub struct CalcInputObj {
    pub f_exp: bool,
    pub i_dec_pt: i32,
    pub cns_num: CalcNumSec,
    pub cns_exp: CalcNumSec,
}

impl CalcInputObj {
    pub fn new() -> Self {
        Self {
            f_exp: false,
            i_dec_pt: -1,
            cns_num: CalcNumSec::new(),
            cns_exp: CalcNumSec::new(),
        }
    }

    // PORT-REF: calc.exe:input.h:CIO_bDecimalPt
    pub fn has_decimal_pt(&self) -> bool {
        self.i_dec_pt != -1
    }

    // PORT-REF: calc.exe:input.c:CIO_vClear
    pub fn clear(&mut self) {
        self.cns_num.clear();
        self.cns_exp.clear();
        self.f_exp = false;
        self.i_dec_pt = -1;
    }

    // PORT-REF: calc.exe:input.c:CIO_bAddDigit
    pub fn add_digit(
        &mut self,
        i_value: i32,
        n_radix: i32,
        gc_int_digits: i32,
        dw_word_bit_width: i32,
    ) -> bool {
        let ch_digit = if i_value < 10 {
            (b'0' + i_value as u8) as char
        } else {
            (b'A' + (i_value - 10) as u8) as char
        };

        let (pcns, max_digits) = if self.f_exp {
            (&mut self.cns_exp, C_EXP_MAX_DIGITS)
        } else {
            (&mut self.cns_num, gc_int_digits.max(1) as usize)
        };

        // Ignore leading zeros.
        if pcns.f_empty && i_value == 0 {
            return true;
        }

        if pcns.val.len() < max_digits {
            if pcns.f_empty {
                pcns.val.clear();
                pcns.f_empty = false;
            }
            pcns.val.push(ch_digit);
            return true;
        }

        // Base 8 special case for partial leading octal digit (input.c:163).
        if n_radix == 8 && pcns.val.len() == max_digits && !self.f_exp {
            let first = pcns.val.as_bytes().first().copied().unwrap_or(b'9');
            let allow_extra = match dw_word_bit_width % 3 {
                1 => first == b'1',
                2 => first <= b'3',
                _ => false,
            };
            if allow_extra {
                pcns.val.push(ch_digit);
                return true;
            }
        }

        false
    }

    // PORT-REF: calc.exe:input.c:CIO_vToggleSign
    pub fn toggle_sign(&mut self) {
        if self.cns_num.f_empty {
            self.cns_num.f_neg = false;
            self.cns_exp.f_neg = false;
        } else if self.f_exp {
            self.cns_exp.f_neg = !self.cns_exp.f_neg;
        } else {
            self.cns_num.f_neg = !self.cns_num.f_neg;
        }
    }

    // PORT-REF: calc.exe:input.c:CIO_bAddDecimalPt
    pub fn add_decimal_pt(&mut self, dec_char: char) -> bool {
        if self.i_dec_pt != -1 || self.f_exp {
            return false;
        }
        self.cns_num.f_empty = false;
        self.i_dec_pt = self.cns_num.val.len() as i32;
        self.cns_num.val.push(dec_char);
        true
    }

    // PORT-REF: calc.exe:input.c:CIO_bExponent
    pub fn exponent(&mut self, dec_char: char) -> bool {
        let _ = self.add_decimal_pt(dec_char);
        if self.f_exp {
            return false;
        }
        self.f_exp = true;
        true
    }

    // PORT-REF: calc.exe:input.c:CIO_bBackspace
    pub fn backspace(&mut self) -> bool {
        if self.f_exp {
            if !self.cns_exp.f_empty {
                self.cns_exp.val.pop();
                if self.cns_exp.val.is_empty() {
                    self.cns_exp.clear();
                }
            } else {
                self.f_exp = false;
            }
        } else {
            if !self.cns_num.f_empty {
                self.cns_num.val.pop();
            }
            if (self.cns_num.val.len() as i32) <= self.i_dec_pt {
                self.i_dec_pt = -1;
            }
            if self.cns_num.val.is_empty() || self.cns_num.val == "0" {
                self.cns_num.clear();
            }
        }
        true
    }

    // PORT-REF: calc.exe:input.c:CIO_vConvertToString
    pub fn convert_to_string(&self, n_radix: i32, dec_char: char) -> String {
        let mut out = String::new();
        if self.cns_num.f_neg {
            out.push('-');
        }
        out.push_str(&self.cns_num.val);
        if self.i_dec_pt == -1 {
            out.push(dec_char);
        }
        if self.f_exp {
            out.push(if n_radix == 10 { 'e' } else { '^' });
            out.push(if self.cns_exp.f_neg { '-' } else { '+' });
            out.push_str(&self.cns_exp.val);
        }
        if n_radix != 10 && out.ends_with(dec_char) {
            out.pop();
        }
        out
    }

    // PORT-REF: calc.exe:input.c:CIO_vConvertToNumObj
    pub fn convert_to_num(&self, n_radix: i32, dec_char: char, mask: u64) -> CalcNum {
        if n_radix != 10 {
            let clean: String = self
                .cns_num
                .val
                .chars()
                .filter(|&c| c != dec_char)
                .collect();
            let parsed = u64::from_str_radix(&clean, n_radix as u32).unwrap_or(0);
            let val = if self.cns_num.f_neg {
                parsed.wrapping_neg()
            } else {
                parsed
            };
            return CalcNum::Int(val & mask);
        }

        let mut s = String::new();
        if self.cns_num.f_neg {
            s.push('-');
        }
        for ch in self.cns_num.val.chars() {
            s.push(if ch == dec_char { '.' } else { ch });
        }
        if self.f_exp {
            s.push('e');
            if self.cns_exp.f_neg {
                s.push('-');
            }
            s.push_str(&self.cns_exp.val);
        }
        let v = s.parse::<f64>().unwrap_or(0.0);
        CalcNum::Float(if v == 0.0 { 0.0 } else { v })
    }
}

impl Default for CalcInputObj {
    fn default() -> Self {
        Self::new()
    }
}

/// Complete NT 5.1 `calc.exe` engine state.
// PORT-REF: calc.exe:calc.c:WinMain
#[derive(Debug, Clone)]
pub struct CalcEngine {
    // View and mode settings
    pub n_calc: CalcView,
    pub gb_use_sep: bool,
    pub n_dec_mode: AngleMode,
    pub gn_dec_grouping: u32,
    pub n_hex_mode: WordWidth,
    pub n_radix: i32,
    pub n_precision: i32,
    pub dw_word_bit_width: i32,
    pub gc_int_digits: i32,
    pub n_fe: NumFmt,

    // Modifier and error flags
    pub b_inv: bool,
    pub b_hyp: bool,
    pub b_error: bool,
    pub gn_pending_error: Option<usize>,

    // Operator, precedence, and parentheses stacks
    pub n_temp_com: u16,
    pub n_last_com: u16,
    pub n_op_code: u16,
    pub n_par_num: usize,
    pub n_op: [u16; MAX_STACK_DEPTH],
    pub n_prec_num: usize,
    pub n_prec_op: [u16; MAX_STACK_DEPTH],
    pub b_no_prev_equ: bool,
    pub b_change_op: bool,

    // Numeric registers
    pub ghno_num: CalcNum,
    pub ghno_last_num: CalcNum,
    pub ghno_mem: CalcNum,
    pub hno_hold: CalcNum,
    pub ghno_par_num: [CalcNum; MAX_STACK_DEPTH],
    pub ghno_prec_num: [CalcNum; MAX_STACK_DEPTH],

    // Input recording state
    pub gcio: CalcInputObj,
    pub gb_record: bool,

    // Formatting locale settings
    pub dec_char: char,
    pub sep_char: char,

    // UI display outputs
    pub gpsz_num: String,
    pub display_text: String,
    pub mem_text: String,
    pub par_text: String,

    // Statistics box values
    pub stat_open: bool,
    pub stat_values: Vec<f64>,

    // Clipboard text for IDM_COPY / IDM_PASTE
    pub clipboard: String,

    // Diagnostic counters for UI feedback
    pub beep_count: u32,
    pub about_requested: bool,
    pub help_requested: bool,
}

impl CalcEngine {
    /// Create a new calculator engine initialized to Standard mode (matching
    /// `GetProfileInt(szAppName, "layout", 1)` in `calc.c`).
    // PORT-REF: calc.exe:calc.c:InitialOneTimeOnlySetup
    pub fn new() -> Self {
        Self::with_view(CalcView::Standard)
    }

    /// Create a new calculator engine in either Standard or Scientific mode.
    // PORT-REF: calc.exe:calc.c:InitSciCalc
    pub fn with_view(view: CalcView) -> Self {
        let mut engine = Self {
            n_calc: view,
            gb_use_sep: false,
            n_dec_mode: AngleMode::Degrees,
            gn_dec_grouping: 0x03,
            n_hex_mode: WordWidth::Qword,
            n_radix: 10,
            n_precision: 32,
            dw_word_bit_width: 64,
            gc_int_digits: 32,
            n_fe: NumFmt::Float,
            b_inv: false,
            b_hyp: false,
            b_error: false,
            gn_pending_error: None,
            n_temp_com: 0,
            n_last_com: 0,
            n_op_code: 0,
            n_par_num: 0,
            n_op: [0; MAX_STACK_DEPTH],
            n_prec_num: 0,
            n_prec_op: [0; MAX_STACK_DEPTH],
            b_no_prev_equ: true,
            b_change_op: false,
            ghno_num: CalcNum::ZERO,
            ghno_last_num: CalcNum::ZERO,
            ghno_mem: CalcNum::ZERO,
            hno_hold: CalcNum::ZERO,
            ghno_par_num: [CalcNum::ZERO; MAX_STACK_DEPTH],
            ghno_prec_num: [CalcNum::ZERO; MAX_STACK_DEPTH],
            gcio: CalcInputObj::new(),
            gb_record: true,
            dec_char: '.',
            sep_char: ',',
            gpsz_num: String::from("0"),
            display_text: String::from("0. "),
            mem_text: String::new(),
            par_text: String::new(),
            stat_open: false,
            stat_values: Vec::new(),
            clipboard: String::new(),
            beep_count: 0,
            about_requested: false,
            help_requested: false,
        };
        engine.update_max_int_digits();
        engine.display_num();
        engine
    }

    /// Returns true when integer math is active (`F_INTMATH()`, or Programmer mode).
    // PORT-REF: calc.exe:scicalc.h:F_INTMATH
    pub fn f_int_math(&self) -> bool {
        self.n_radix != 10 || self.n_calc == CalcView::Programmer
    }

    fn convert_input_to_num(&self) -> CalcNum {
        let mask = self.n_hex_mode.mask();
        if self.n_calc == CalcView::Programmer && self.n_radix == 10 {
            let clean: String = self
                .gcio
                .cns_num
                .val
                .chars()
                .filter(|&c| c != self.dec_char)
                .collect();
            let parsed = clean.parse::<u64>().unwrap_or(0);
            let val = if self.gcio.cns_num.f_neg {
                parsed.wrapping_neg()
            } else {
                parsed
            };
            return CalcNum::Int(val & mask);
        }
        self.gcio.convert_to_num(self.n_radix, self.dec_char, mask)
    }

    /// Returns the trimmed display string (without the trailing space added to
    /// the NT 5.1 edit control).
    pub fn display_trimmed(&self) -> &str {
        self.display_text.trim_end()
    }

    /// Returns the exact NT 5.1 `IDC_DISPLAY` edit control text.
    pub fn display_raw(&self) -> &str {
        &self.display_text
    }

    // PORT-REF: calc.exe:calc.c:EverythingResettingNumberSetup
    pub fn everything_resetting_number_setup(&mut self) {
        self.gcio.clear();
        self.gb_record = true;
        self.ghno_num = CalcNum::ZERO;
        self.ghno_last_num = CalcNum::ZERO;
        self.ghno_par_num = [CalcNum::ZERO; MAX_STACK_DEPTH];
        self.ghno_prec_num = [CalcNum::ZERO; MAX_STACK_DEPTH];
        self.n_op = [0; MAX_STACK_DEPTH];
        self.n_prec_op = [0; MAX_STACK_DEPTH];
        self.n_par_num = 0;
        self.n_prec_num = 0;
        self.n_op_code = 0;
        self.n_temp_com = 0;
        self.n_last_com = 0;
        self.b_change_op = false;
        self.b_no_prev_equ = true;
        self.b_error = false;
        self.gn_pending_error = None;
        self.b_inv = false;
        self.b_hyp = false;
        self.n_fe = NumFmt::Float;
        self.par_text.clear();
        self.gpsz_num = String::from("0");
    }

    // PORT-REF: calc.exe:scimath.c:QuickLog2
    fn quick_log2(mut num: i32) -> i32 {
        let mut res = 0;
        while (num & 1) == 0 && num > 0 {
            res += 1;
            num >>= 1;
        }
        num >>= 1;
        if num != 0 {
            while {
                num >>= 1;
                num != 0
            } {
                res += 1;
            }
            res += 2;
        }
        res
    }

    // PORT-REF: calc.exe:scimath.c:UpdateMaxIntDigits
    pub fn update_max_int_digits(&mut self) {
        if self.n_radix == 10 {
            self.gc_int_digits = if self.n_calc == CalcView::Programmer {
                match self.n_hex_mode {
                    WordWidth::Byte => 3,
                    WordWidth::Word => 5,
                    WordWidth::Dword => 10,
                    WordWidth::Qword => 19,
                }
            } else {
                self.n_precision
            };
        } else {
            let log2 = Self::quick_log2(self.n_radix).max(1);
            self.gc_int_digits = self.dw_word_bit_width / log2;
        }
    }

    /// Process a single calculator button or menu command (`ProcessCommands`).
    // PORT-REF: calc.exe:scicomm.c:ProcessCommands
    pub fn process_command(&mut self, w_param: u16) {
        self.real_process_commands(w_param);
    }

    /// Process a sequence of commands in order.
    pub fn process_commands(&mut self, commands: &[u16]) {
        for &cmd in commands {
            self.process_command(cmd);
        }
    }

    /// Precedence lookup table matching `rgbPrec[24]` in `scicomm.c`.
    // PORT-REF: calc.exe:scicomm.c:RealProcessCommands
    fn operator_precedence(op: u16) -> u8 {
        match op {
            IDC_OR | IDC_XOR => 0,
            IDC_AND => 1,
            IDC_ADD | IDC_SUB => 2,
            RSHF | IDC_LSHF | IDC_MOD | IDC_DIV | IDC_MUL => 3,
            IDC_PWR => 4,
            _ => 0,
        }
    }

    // PORT-REF: calc.exe:scicomm.c:RealProcessCommands
    fn real_process_commands(&mut self, mut w_param: u16) {
        let is_in = |v: u16, lo: u16, hi: u16| v >= lo && v <= hi;

        // Save the last command, excluding GUI mode toggles.
        if !is_in(w_param, IDC_INV, IDC_HYP)
            && !is_in(w_param, IDM_HEX, IDM_BIN)
            && !is_in(w_param, IDM_QWORD, IDM_BYTE)
            && !is_in(w_param, IDM_DEG, IDM_GRAD)
            && w_param != IDC_STAT
            && w_param != IDC_FE
            && w_param != IDC_MCLEAR
            && w_param != IDC_BACK
            && w_param != IDC_EXP
        {
            self.n_last_com = self.n_temp_com;
            self.n_temp_com = w_param;
        }

        // If error and not a clear key or help key, beep and ignore.
        if self.b_error
            && w_param != IDC_CLEAR
            && w_param != IDC_CENTR
            && w_param != IDM_HELPTOPICS
        {
            self.beep_count += 1;
            return;
        }

        // Toggle Record/Display mode if appropriate.
        if self.gb_record {
            if is_in(w_param, IDC_AND, IDC_MPLUS)
                || w_param == IDC_MMINUS
                || is_in(w_param, IDC_AVE, IDC_CLOSEP)
                || is_in(w_param, IDC_INV, IDC_HYP)
                || is_in(w_param, IDM_HEX, IDM_BIN)
                || is_in(w_param, IDM_QWORD, IDM_BYTE)
                || is_in(w_param, IDM_DEG, IDM_GRAD)
                || w_param == IDM_PASTE
            {
                self.gb_record = false;
                self.ghno_num = self.convert_input_to_num();
                self.display_num();
            }
        } else if is_in(w_param, IDC_0, IDC_F) || w_param == IDC_PNT {
            self.gb_record = true;
            self.gcio.clear();
        }

        // Interpret digit keys (IDC_0..=IDC_F).
        if is_in(w_param, IDC_0, IDC_F) {
            let i_value = (w_param - IDC_0) as i32;
            if i_value >= self.n_radix {
                self.beep_count += 1;
                return;
            }
            if !self.gcio.add_digit(
                i_value,
                self.n_radix,
                self.gc_int_digits,
                self.dw_word_bit_width,
            ) {
                self.beep_count += 1;
                return;
            }
            self.display_num();
            return;
        }

        // Statistical functions (IDC_AVE..=IDC_DATA).
        if is_in(w_param, IDC_AVE, IDC_DATA) {
            if self.stat_open {
                self.display_num();
                self.stat_functions(w_param);
                if !self.b_error {
                    self.display_num();
                }
            } else {
                self.beep_count += 1;
            }
            self.b_inv = false;
            return;
        }

        // Binary operators (IDC_AND..=IDC_PWR).
        if is_in(w_param, IDC_AND, IDC_PWR) {
            if self.b_inv && w_param == IDC_LSHF {
                self.b_inv = false;
                w_param = RSHF;
            }

            // Change the operation if last input was a binary operation.
            if is_in(self.n_last_com, IDC_AND, IDC_PWR) {
                self.n_op_code = w_param;
                return;
            }

            if self.b_change_op {
                loop {
                    let prec_new = Self::operator_precedence(w_param);
                    let prec_cur = Self::operator_precedence(self.n_op_code);

                    if prec_new > prec_cur && self.n_calc != CalcView::Standard {
                        if self.n_prec_num < MAX_STACK_DEPTH {
                            self.ghno_prec_num[self.n_prec_num] = self.ghno_last_num;
                            self.n_prec_op[self.n_prec_num] = self.n_op_code;
                            self.n_prec_num += 1;
                        } else {
                            self.beep_count += 1;
                        }
                        break;
                    } else {
                        self.do_operation(self.n_op_code, self.ghno_last_num);
                        if self.b_error {
                            break;
                        }

                        if self.n_prec_num != 0 && self.n_prec_op[self.n_prec_num - 1] != 0 {
                            self.n_prec_num -= 1;
                            self.n_op_code = self.n_prec_op[self.n_prec_num];
                            self.ghno_last_num = self.ghno_prec_num[self.n_prec_num];
                            continue;
                        }

                        if !self.b_error {
                            self.display_num();
                        }
                        break;
                    }
                }
            }

            if self.b_error {
                return;
            }

            self.ghno_last_num = self.ghno_num;
            self.ghno_num = CalcNum::ZERO;
            self.n_op_code = w_param;
            self.b_no_prev_equ = true;
            self.b_change_op = true;
            return;
        }

        // Unary operators (IDC_CHOP..=IDC_PERCENT).
        if is_in(w_param, IDC_CHOP, IDC_PERCENT) {
            if is_in(self.n_last_com, IDC_AND, IDC_PWR) {
                self.ghno_num = self.ghno_last_num;
            }

            self.sci_calc_functions(w_param);
            if self.b_error {
                return;
            }

            self.display_num();

            if self.b_inv
                && matches!(
                    w_param,
                    IDC_CHOP
                        | IDC_SIN
                        | IDC_COS
                        | IDC_TAN
                        | IDC_SQR
                        | IDC_CUB
                        | IDC_LOG
                        | IDC_LN
                        | IDC_DMS
                )
            {
                self.b_inv = false;
            }

            if self.b_hyp && matches!(w_param, IDC_SIN | IDC_COS | IDC_TAN) {
                self.b_hyp = false;
            }

            self.b_no_prev_equ = true;
            return;
        }

        // Base changes (IDM_HEX..=IDM_BIN).
        if is_in(w_param, IDM_HEX, IDM_BIN) {
            if self.n_calc == CalcView::Standard {
                w_param = IDM_DEC;
            }
            self.set_radix(w_param);
            return;
        }

        // Remaining commands and menu actions.
        match w_param {
            IDM_COPY
            | IDM_PASTE
            | IDM_ABOUT
            | IDM_SC
            | IDM_SSC
            | IDM_PROGRAMMER
            | IDM_USE_SEPARATOR
            | IDM_HELPTOPICS => {
                self.menu_functions(w_param);
                if !self.b_error {
                    self.display_num();
                }
            }

            IDC_CLEAR => {
                self.ghno_last_num = CalcNum::ZERO;
                self.n_prec_num = 0;
                self.n_temp_com = 0;
                self.n_last_com = 0;
                self.n_op_code = 0;
                self.n_par_num = 0;
                self.b_change_op = false;
                self.n_fe = NumFmt::Float;
                self.b_no_prev_equ = true;
                self.par_text.clear();

                // Fall through to IDC_CENTR behavior.
                self.clear_entry();
            }

            IDC_CENTR => {
                self.clear_entry();
            }

            IDC_STAT => {
                self.stat_open = true;
            }

            IDC_BACK => {
                if self.gb_record {
                    if !self.gcio.backspace() {
                        self.beep_count += 1;
                    }
                    self.display_num();
                } else {
                    self.beep_count += 1;
                }
            }

            IDC_EQU => {
                // Auto-close any open parentheses before final evaluation.
                while self.n_par_num > 0 && !self.b_error {
                    if is_in(self.n_last_com, IDC_AND, IDC_PWR) {
                        self.ghno_num = self.ghno_last_num;
                    }
                    self.do_operation(self.n_op_code, self.ghno_last_num);
                    while self.n_prec_num > 0 {
                        self.n_prec_num -= 1;
                        let op = self.n_prec_op[self.n_prec_num];
                        if op == 0 {
                            break;
                        }
                        self.n_op_code = op;
                        self.ghno_last_num = self.ghno_prec_num[self.n_prec_num];
                        if !self.b_error {
                            self.do_operation(self.n_op_code, self.ghno_last_num);
                        }
                    }
                    self.n_par_num -= 1;
                    self.ghno_last_num = self.ghno_par_num[self.n_par_num];
                    self.n_op_code = self.n_op[self.n_par_num];
                    self.n_last_com = IDC_CLOSEP;
                }
                self.par_text.clear();

                loop {
                    if is_in(self.n_last_com, IDC_AND, IDC_PWR) {
                        self.ghno_num = self.ghno_last_num;
                    }

                    if self.n_op_code != 0 {
                        if self.b_no_prev_equ {
                            self.hno_hold = self.ghno_num;
                        } else {
                            self.ghno_num = self.hno_hold;
                        }

                        self.do_operation(self.n_op_code, self.ghno_last_num);
                        self.ghno_last_num = self.ghno_num;

                        if !self.b_error {
                            self.display_num();
                        }
                        self.b_no_prev_equ = false;
                    } else if !self.b_error {
                        self.display_num();
                    }

                    if self.n_prec_num == 0
                        || self.n_calc == CalcView::Standard
                        || self.b_error
                    {
                        break;
                    }

                    self.n_prec_num -= 1;
                    self.n_op_code = self.n_prec_op[self.n_prec_num];
                    self.ghno_last_num = self.ghno_prec_num[self.n_prec_num];
                    self.b_no_prev_equ = true;
                }

                self.b_change_op = false;
            }

            IDC_OPENP | IDC_CLOSEP => {
                let is_open = w_param == IDC_OPENP;
                let prec_full = self.n_prec_num >= MAX_STACK_DEPTH
                    && self.n_prec_op[self.n_prec_num - 1] != 0;

                if (self.n_par_num >= MAX_STACK_DEPTH && is_open)
                    || (self.n_par_num == 0 && !is_open)
                    || (is_open && self.n_prec_num >= MAX_STACK_DEPTH)
                    || prec_full
                {
                    self.beep_count += 1;
                    return;
                }

                if is_open {
                    self.ghno_par_num[self.n_par_num] = self.ghno_last_num;
                    self.n_op[self.n_par_num] = self.n_op_code;
                    self.n_par_num += 1;

                    // Marker 0 on precedence stack separates this parenthesized group.
                    self.n_prec_op[self.n_prec_num] = 0;
                    self.ghno_prec_num[self.n_prec_num] = CalcNum::ZERO;
                    self.n_prec_num += 1;

                    self.ghno_last_num = CalcNum::ZERO;
                    self.n_temp_com = 0;
                    self.n_op_code = IDC_ADD;
                } else {
                    self.do_operation(self.n_op_code, self.ghno_last_num);

                    while self.n_prec_num > 0 {
                        self.n_prec_num -= 1;
                        let op = self.n_prec_op[self.n_prec_num];
                        if op == 0 {
                            break;
                        }
                        self.n_op_code = op;
                        self.ghno_last_num = self.ghno_prec_num[self.n_prec_num];
                        if !self.b_error {
                            self.do_operation(self.n_op_code, self.ghno_last_num);
                        }
                    }

                    self.n_par_num -= 1;
                    self.ghno_last_num = self.ghno_par_num[self.n_par_num];
                    self.n_op_code = self.n_op[self.n_par_num];
                    self.b_change_op = self.n_op_code != 0;
                }

                if self.n_par_num > 0 {
                    self.par_text = format!("(={}", self.n_par_num);
                } else {
                    self.par_text.clear();
                }

                if self.b_error {
                    return;
                }

                if is_open {
                    self.display_text = "(".repeat(self.n_par_num);
                    self.b_change_op = false;
                } else {
                    self.display_num();
                }
            }

            IDM_QWORD | IDM_DWORD | IDM_WORD | IDM_BYTE | IDM_DEG | IDM_RAD | IDM_GRAD => {
                if !self.f_int_math() {
                    if is_in(w_param, IDM_DEG, IDM_GRAD) {
                        self.n_dec_mode = AngleMode::from_index((w_param - IDM_DEG) as usize);
                    }
                } else {
                    if is_in(w_param, IDM_DEG, IDM_GRAD) {
                        // F2/F3/F4 accelerators map to Dword/Word/Byte in non-decimal mode.
                        w_param = IDM_DWORD + (w_param - IDM_DEG);
                    }
                    if self.gb_record {
                        self.ghno_num = self.convert_input_to_num();
                        self.gb_record = false;
                    }
                    self.n_hex_mode = WordWidth::from_index((w_param - IDM_QWORD) as usize);
                    self.dw_word_bit_width = self.n_hex_mode.bits();
                    self.update_max_int_digits();
                }
                self.display_num();
            }

            IDC_SIGN => {
                if self.gb_record {
                    self.gcio.toggle_sign();
                } else {
                    self.ghno_num = self
                        .ghno_num
                        .negate(self.f_int_math(), self.n_hex_mode.mask());
                }
                self.display_num();
            }

            IDC_RECALL => {
                self.ghno_num = self.ghno_mem;
                self.display_num();
            }

            IDC_MPLUS => {
                if is_in(self.n_last_com, IDC_AND, IDC_PWR) {
                    self.ghno_num = self.ghno_last_num;
                }
                if self.f_int_math() {
                    let mask = self.n_hex_mode.mask();
                    let a = self.ghno_mem.to_masked_u64(mask);
                    let b = self.ghno_num.to_masked_u64(mask);
                    self.ghno_mem = CalcNum::Int(a.wrapping_add(b) & mask);
                } else {
                    self.ghno_mem = CalcNum::Float(self.ghno_mem.as_f64() + self.ghno_num.as_f64());
                }
                self.update_mem_text();
            }

            IDC_MMINUS => {
                if is_in(self.n_last_com, IDC_AND, IDC_PWR) {
                    self.ghno_num = self.ghno_last_num;
                }
                if self.f_int_math() {
                    let mask = self.n_hex_mode.mask();
                    let a = self.ghno_mem.to_masked_u64(mask);
                    let b = self.ghno_num.to_masked_u64(mask);
                    self.ghno_mem = CalcNum::Int(a.wrapping_sub(b) & mask);
                } else {
                    self.ghno_mem = CalcNum::Float(self.ghno_mem.as_f64() - self.ghno_num.as_f64());
                }
                self.update_mem_text();
            }

            IDC_STORE => {
                if is_in(self.n_last_com, IDC_AND, IDC_PWR) {
                    self.ghno_num = self.ghno_last_num;
                }
                self.ghno_mem = self.ghno_num;
                self.update_mem_text();
            }

            IDC_MCLEAR => {
                self.ghno_mem = CalcNum::ZERO;
                self.update_mem_text();
            }

            IDC_PI => {
                if !self.f_int_math() {
                    self.ghno_num = CalcNum::Float(if self.b_inv {
                        std::f64::consts::TAU
                    } else {
                        std::f64::consts::PI
                    });
                    self.display_num();
                    self.b_inv = false;
                } else {
                    self.beep_count += 1;
                }
            }

            IDC_FE => {
                self.n_fe = match self.n_fe {
                    NumFmt::Float => NumFmt::Scientific,
                    NumFmt::Scientific => NumFmt::Float,
                };
                self.display_num();
            }

            IDC_EXP => {
                if self.gb_record && !self.f_int_math() && self.gcio.exponent(self.dec_char) {
                    self.display_num();
                } else {
                    self.beep_count += 1;
                }
            }

            IDC_PNT => {
                if self.gb_record && !self.f_int_math() && self.gcio.add_decimal_pt(self.dec_char) {
                    self.display_num();
                } else {
                    self.beep_count += 1;
                }
            }

            IDC_INV => {
                self.b_inv = !self.b_inv;
            }

            IDC_HYP => {
                self.b_hyp = !self.b_hyp;
            }

            _ => {}
        }
    }

    fn clear_entry(&mut self) {
        self.ghno_num = CalcNum::ZERO;
        if self.n_calc == CalcView::Scientific {
            self.b_inv = false;
            self.b_hyp = false;
        }
        self.b_error = false;
        self.gn_pending_error = None;
        self.gcio.clear();
        self.gb_record = true;
        self.display_num();
    }

    fn update_mem_text(&mut self) {
        if self.ghno_mem.is_zero() {
            self.mem_text.clear();
        } else {
            self.mem_text = String::from(" M");
        }
    }

    /// Perform binary operation `hno_x <op> ghno_num`, storing the result in `ghno_num`.
    // PORT-REF: calc.exe:scioper.c:DoOperation
    pub fn do_operation(&mut self, n_operation: u16, hno_x: CalcNum) {
        let rhs = self.ghno_num;
        let int_math = self.f_int_math();
        let mask = self.n_hex_mode.mask();

        let res: Result<CalcNum, usize> = match n_operation {
            IDC_AND => {
                if int_math {
                    Ok(CalcNum::Int(
                        (hno_x.to_masked_u64(mask) & rhs.to_masked_u64(mask)) & mask,
                    ))
                } else {
                    Ok(CalcNum::Float((hno_x.to_trunc_i64() & rhs.to_trunc_i64()) as f64))
                }
            }

            IDC_OR => {
                if int_math {
                    Ok(CalcNum::Int(
                        (hno_x.to_masked_u64(mask) | rhs.to_masked_u64(mask)) & mask,
                    ))
                } else {
                    Ok(CalcNum::Float((hno_x.to_trunc_i64() | rhs.to_trunc_i64()) as f64))
                }
            }

            IDC_XOR => {
                if int_math {
                    Ok(CalcNum::Int(
                        (hno_x.to_masked_u64(mask) ^ rhs.to_masked_u64(mask)) & mask,
                    ))
                } else {
                    Ok(CalcNum::Float((hno_x.to_trunc_i64() ^ rhs.to_trunc_i64()) as f64))
                }
            }

            RSHF => {
                if int_math {
                    let lhs_u = hno_x.to_masked_u64(mask);
                    let shift = rhs.to_masked_u64(mask);
                    let shifted = if shift >= 64 { 0 } else { lhs_u >> (shift as u32) };
                    Ok(CalcNum::Int(shifted & mask))
                } else {
                    let shift = rhs.to_trunc_i64();
                    let lhs_i = hno_x.to_trunc_i64();
                    if shift < 0 {
                        Err(SCERR_DOMAIN)
                    } else if shift >= 64 {
                        Ok(CalcNum::Float(0.0))
                    } else {
                        Ok(CalcNum::Float((lhs_i >> (shift as u32)) as f64))
                    }
                }
            }

            IDC_LSHF => {
                if int_math {
                    let lhs_u = hno_x.to_masked_u64(mask);
                    let shift = rhs.to_masked_u64(mask);
                    let shifted = if shift >= 64 { 0 } else { lhs_u << (shift as u32) };
                    Ok(CalcNum::Int(shifted & mask))
                } else {
                    let shift = rhs.to_trunc_i64();
                    let lhs_i = hno_x.to_trunc_i64();
                    if shift < 0 {
                        Err(SCERR_DOMAIN)
                    } else if shift >= 64 {
                        Ok(CalcNum::Float(0.0))
                    } else {
                        Ok(CalcNum::Float((lhs_i.wrapping_shl(shift as u32)) as f64))
                    }
                }
            }

            IDC_ADD => {
                if int_math {
                    let a = hno_x.to_masked_u64(mask);
                    let b = rhs.to_masked_u64(mask);
                    Ok(CalcNum::Int(a.wrapping_add(b) & mask))
                } else {
                    Self::checked_float(hno_x.as_f64() + rhs.as_f64())
                }
            }

            IDC_SUB => {
                if int_math {
                    let a = hno_x.to_masked_u64(mask);
                    let b = rhs.to_masked_u64(mask);
                    Ok(CalcNum::Int(a.wrapping_sub(b) & mask))
                } else {
                    Self::checked_float(hno_x.as_f64() - rhs.as_f64())
                }
            }

            IDC_MUL => {
                if int_math {
                    let a = hno_x.to_masked_u64(mask);
                    let b = rhs.to_masked_u64(mask);
                    Ok(CalcNum::Int(a.wrapping_mul(b) & mask))
                } else {
                    Self::checked_float(hno_x.as_f64() * rhs.as_f64())
                }
            }

            IDC_DIV => {
                if int_math {
                    let a = hno_x.to_masked_u64(mask);
                    let b = rhs.to_masked_u64(mask);
                    if b == 0 {
                        Err(SCERR_DIVIDEZERO)
                    } else if self.n_radix == 10 {
                        let sa = self.n_hex_mode.sign_extend(a);
                        let sb = self.n_hex_mode.sign_extend(b);
                        Ok(CalcNum::Int((sa.wrapping_div(sb) as u64) & mask))
                    } else {
                        Ok(CalcNum::Int((a / b) & mask))
                    }
                } else {
                    let b = rhs.as_f64();
                    if b == 0.0 {
                        Err(SCERR_DIVIDEZERO)
                    } else {
                        Self::checked_float(hno_x.as_f64() / b)
                    }
                }
            }

            IDC_MOD => {
                if int_math {
                    let a = hno_x.to_masked_u64(mask);
                    let b = rhs.to_masked_u64(mask);
                    if b == 0 {
                        Err(SCERR_DIVIDEZERO)
                    } else if self.n_radix == 10 {
                        let sa = self.n_hex_mode.sign_extend(a);
                        let sb = self.n_hex_mode.sign_extend(b);
                        Ok(CalcNum::Int((sa.wrapping_rem(sb) as u64) & mask))
                    } else {
                        Ok(CalcNum::Int((a % b) & mask))
                    }
                } else {
                    let b = rhs.as_f64();
                    if b == 0.0 {
                        Err(SCERR_DIVIDEZERO)
                    } else {
                        Self::checked_float(hno_x.as_f64() % b)
                    }
                }
            }

            IDC_PWR => {
                let x = hno_x.as_f64();
                let y = rhs.as_f64();
                if self.b_inv {
                    self.b_inv = false;
                    // y-th root of x: x^(1/y)
                    if y == 0.0 {
                        Err(SCERR_DOMAIN)
                    } else if x < 0.0 {
                        // Odd integer root of negative number is real.
                        let y_round = y.round();
                        if (y - y_round).abs() < 1e-12 && (y_round as i64).abs() % 2 == 1 {
                            Self::checked_float(-((-x).powf(1.0 / y_round)))
                        } else {
                            Err(SCERR_DOMAIN)
                        }
                    } else if x == 0.0 && y < 0.0 {
                        Err(SCERR_DIVIDEZERO)
                    } else {
                        Self::checked_float(x.powf(1.0 / y))
                    }
                } else if x == 0.0 && y < 0.0 {
                    Err(SCERR_DIVIDEZERO)
                } else if x < 0.0 && (y - y.trunc()).abs() > 1e-12 {
                    Err(SCERR_DOMAIN)
                } else {
                    Self::checked_float(x.powf(y))
                }
            }

            _ => Ok(rhs),
        };

        match res {
            Ok(v) => self.ghno_num = v,
            Err(code) => self.display_error(code),
        }
    }

    /// Perform unary scientific/standard function on `ghno_num`.
    // PORT-REF: calc.exe:scifunc.c:SciCalcFunctions
    pub fn sci_calc_functions(&mut self, w_op: u16) {
        let int_math = self.f_int_math();
        let mask = self.n_hex_mode.mask();

        let res: Result<CalcNum, usize> = match w_op {
            IDC_CHOP => {
                if int_math {
                    if self.b_inv {
                        Ok(CalcNum::Int(0))
                    } else {
                        Ok(CalcNum::Int(self.ghno_num.to_masked_u64(mask)))
                    }
                } else {
                    let v = self.ghno_num.as_f64();
                    if self.b_inv {
                        Ok(CalcNum::Float(v.fract()))
                    } else {
                        Ok(CalcNum::Float(v.trunc()))
                    }
                }
            }

            // PORT-REF: calc.exe:scimath.c:NumObjNot
            IDC_COM => {
                if !int_math {
                    let v = self.ghno_num.as_f64().trunc();
                    Ok(CalcNum::Float(-(v + 1.0)))
                } else {
                    let u = self.ghno_num.to_masked_u64(mask);
                    Ok(CalcNum::Int((u ^ mask) & mask))
                }
            }

            IDC_PERCENT => {
                let pct = self.ghno_num.as_f64() * (self.ghno_last_num.as_f64() / 100.0);
                Self::checked_float(pct)
            }

            IDC_SIN => {
                if int_math {
                    self.beep_count += 1;
                    return;
                }
                let x = self.ghno_num.as_f64();
                if self.b_inv {
                    if self.b_hyp {
                        Self::checked_float(x.asinh())
                    } else if !(-1.0..=1.0).contains(&x) {
                        Err(SCERR_DOMAIN)
                    } else {
                        Self::checked_float(Self::from_radians(x.asin(), self.n_dec_mode))
                    }
                } else if self.b_hyp {
                    Self::checked_float(x.sinh())
                } else {
                    let rad = Self::to_radians(x, self.n_dec_mode);
                    Self::checked_float(Self::snap_trig_zero(rad.sin()))
                }
            }

            IDC_COS => {
                if int_math {
                    self.beep_count += 1;
                    return;
                }
                let x = self.ghno_num.as_f64();
                if self.b_inv {
                    if self.b_hyp {
                        if x < 1.0 {
                            Err(SCERR_DOMAIN)
                        } else {
                            Self::checked_float(x.acosh())
                        }
                    } else if !(-1.0..=1.0).contains(&x) {
                        Err(SCERR_DOMAIN)
                    } else {
                        Self::checked_float(Self::from_radians(x.acos(), self.n_dec_mode))
                    }
                } else if self.b_hyp {
                    Self::checked_float(x.cosh())
                } else {
                    let rad = Self::to_radians(x, self.n_dec_mode);
                    Self::checked_float(Self::snap_trig_zero(rad.cos()))
                }
            }

            IDC_TAN => {
                if int_math {
                    self.beep_count += 1;
                    return;
                }
                let x = self.ghno_num.as_f64();
                if self.b_inv {
                    if self.b_hyp {
                        if x <= -1.0 || x >= 1.0 {
                            Err(SCERR_DOMAIN)
                        } else {
                            Self::checked_float(x.atanh())
                        }
                    } else {
                        Self::checked_float(Self::from_radians(x.atan(), self.n_dec_mode))
                    }
                } else if self.b_hyp {
                    Self::checked_float(x.tanh())
                } else {
                    // Reject odd multiples of 90 deg / 100 grad where cos == 0.
                    let rad = Self::to_radians(x, self.n_dec_mode);
                    let cos_v = rad.cos();
                    if cos_v.abs() < 1e-15 {
                        Err(SCERR_DOMAIN)
                    } else {
                        Self::checked_float(Self::snap_trig_zero(rad.tan()))
                    }
                }
            }

            // PORT-REF: calc.exe:scimath.c:NumObjInvert
            IDC_REC => {
                let x = self.ghno_num.as_f64();
                if x == 0.0 {
                    Err(SCERR_DIVIDEZERO)
                } else {
                    Self::checked_float(1.0 / x)
                }
            }

            IDC_SQR | IDC_SQRT => {
                let x = self.ghno_num.as_f64();
                if self.b_inv || self.n_calc == CalcView::Standard {
                    if x < 0.0 {
                        Err(SCERR_DOMAIN)
                    } else {
                        Self::checked_float(x.sqrt())
                    }
                } else {
                    Self::checked_float(x * x)
                }
            }

            IDC_CUB => {
                let x = self.ghno_num.as_f64();
                if self.b_inv {
                    Self::checked_float(x.cbrt())
                } else {
                    Self::checked_float(x * x * x)
                }
            }

            IDC_LOG | IDC_LN => {
                let x = self.ghno_num.as_f64();
                if self.b_inv {
                    if w_op == IDC_LOG {
                        Self::checked_float(10.0_f64.powf(x))
                    } else {
                        Self::checked_float(x.exp())
                    }
                } else if x <= 0.0 {
                    Err(SCERR_DOMAIN)
                } else if w_op == IDC_LOG {
                    Self::checked_float(x.log10())
                } else {
                    Self::checked_float(x.ln())
                }
            }

            IDC_FAC => {
                let x = self.ghno_num.as_f64();
                Self::factorial(x)
            }

            IDC_DMS => {
                if int_math {
                    self.beep_count += 1;
                    return;
                }
                let shift_in = if self.b_inv { 100.0 } else { 60.0 };
                let shift_out = if self.b_inv { 60.0 } else { 100.0 };
                let orig = self.ghno_num.as_f64();
                let deg = orig.trunc();
                let rem1 = (orig - deg) * shift_in;
                let min = rem1.trunc();
                let sec = (rem1 - min) * shift_in;
                let out = deg + (min + sec / shift_out) / shift_out;
                Self::checked_float(out)
            }

            _ => Ok(self.ghno_num),
        };

        match res {
            Ok(v) => self.ghno_num = v,
            Err(code) => self.display_error(code),
        }
    }

    fn checked_float(v: f64) -> Result<CalcNum, usize> {
        if v.is_nan() {
            Err(SCERR_DOMAIN)
        } else if v.is_infinite() {
            if v.is_sign_positive() {
                Err(SCERR_POS_INFINITY)
            } else {
                Err(SCERR_NEG_INFINITY)
            }
        } else if v == 0.0 {
            Ok(CalcNum::Float(0.0))
        } else {
            Ok(CalcNum::Float(v))
        }
    }

    fn to_radians(angle: f64, mode: AngleMode) -> f64 {
        match mode {
            AngleMode::Degrees => angle * (std::f64::consts::PI / 180.0),
            AngleMode::Radians => angle,
            AngleMode::Grads => angle * (std::f64::consts::PI / 200.0),
        }
    }

    fn from_radians(rad: f64, mode: AngleMode) -> f64 {
        match mode {
            AngleMode::Degrees => rad * (180.0 / std::f64::consts::PI),
            AngleMode::Radians => rad,
            AngleMode::Grads => rad * (200.0 / std::f64::consts::PI),
        }
    }

    fn snap_trig_zero(v: f64) -> f64 {
        if v.abs() < 1e-15 {
            0.0
        } else {
            v
        }
    }

    fn factorial(x: f64) -> Result<CalcNum, usize> {
        if !x.is_finite() || x < 0.0 {
            return Err(SCERR_DOMAIN);
        }
        if (x - x.trunc()).abs() < 1e-12 {
            let n = x.trunc() as u64;
            if n > 170 {
                return Err(SCERR_POS_INFINITY);
            }
            let mut acc = 1.0_f64;
            for i in 2..=n {
                acc *= i as f64;
            }
            return Self::checked_float(acc);
        }
        // Lanczos approximation for Gamma(x + 1) on non-integer positive inputs.
        const G: f64 = 7.0;
        const COEFFS: [f64; 9] = [
            0.99999999999980993,
            676.5203681218851,
            -1259.1392167224028,
            771.32342877765313,
            -176.61502916214059,
            12.507343278686905,
            -0.13857109526572012,
            9.9843695780195716e-6,
            1.5056327351493116e-7,
        ];
        let mut sum = COEFFS[0];
        for (i, &c) in COEFFS.iter().enumerate().skip(1) {
            sum += c / (x + i as f64);
        }
        let t = x + G + 0.5;
        let val = (2.0 * std::f64::consts::PI).sqrt() * t.powf(x + 0.5) * (-t).exp() * sum;
        Self::checked_float(val)
    }

    /// Set error state and display the exact NT 5.1 error string.
    // PORT-REF: calc.exe:scifunc.c:DisplayError
    pub fn display_error(&mut self, n_error: usize) {
        let idx = n_error.min(ERROR_STRINGS.len() - 1);
        self.display_text = String::from(ERROR_STRINGS[idx]);
        self.b_error = true;
        self.gn_pending_error = Some(idx);
    }

    /// Statistics functions (`IDC_AVE`, `IDC_B_SUM`, `IDC_DEV`, `IDC_DATA`).
    // PORT-REF: calc.exe:scistat.c:StatFunctions
    fn stat_functions(&mut self, w_param: u16) {
        match w_param {
            IDC_DATA => {
                self.stat_values.push(self.ghno_num.as_f64());
            }
            IDC_AVE | IDC_B_SUM | IDC_DEV => {
                if self.stat_values.is_empty() {
                    self.ghno_num = CalcNum::ZERO;
                    return;
                }
                let n = self.stat_values.len() as f64;
                let sum: f64 = if self.b_inv {
                    self.stat_values.iter().map(|v| v * v).sum()
                } else {
                    self.stat_values.iter().sum()
                };
                match w_param {
                    IDC_B_SUM => self.ghno_num = CalcNum::Float(sum),
                    IDC_AVE => self.ghno_num = CalcNum::Float(sum / n),
                    IDC_DEV => {
                        let mean = self.stat_values.iter().sum::<f64>() / n;
                        let sq_diff: f64 = self
                            .stat_values
                            .iter()
                            .map(|v| {
                                let d = v - mean;
                                d * d
                            })
                            .sum();
                        let denom = if self.b_inv { n } else { n - 1.0 };
                        if denom <= 0.0 {
                            self.display_error(SCERR_DOMAIN);
                        } else {
                            self.ghno_num = CalcNum::Float((sq_diff / denom).sqrt());
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    /// Change number base (`IDM_HEX`..=`IDM_BIN` or literal 2/8/10/16).
    // PORT-REF: calc.exe:sciset.c:SetRadix
    pub fn set_radix(&mut self, w_radix: u16) {
        let new_radix = match w_radix {
            2 | IDM_BIN => 2,
            8 | IDM_OCT => 8,
            10 | IDM_DEC => 10,
            16 | IDM_HEX => 16,
            _ => 10,
        };
        self.n_radix = new_radix;
        self.update_max_int_digits();
        self.display_num();
    }

    /// Format `ghno_num` (or active input buffer) into `gpsz_num` and `display_text`.
    // PORT-REF: calc.exe:scidisp.c:DisplayNum
    pub fn display_num(&mut self) {
        if self.gb_record {
            let mut s = self.gcio.convert_to_string(self.n_radix, self.dec_char);
            if self.n_calc == CalcView::Programmer && s.ends_with(self.dec_char) {
                s.pop();
            }
            self.gpsz_num = s;
        } else if !self.f_int_math() {
            self.gpsz_num = self.format_decimal(self.ghno_num.as_f64());
        } else {
            let mask = self.n_hex_mode.mask();
            let u = self.ghno_num.to_masked_u64(mask);
            self.ghno_num = CalcNum::Int(u);
            self.gpsz_num = match self.n_radix {
                16 => format!("{:X}", u),
                8 => format!("{:o}", u),
                2 => format!("{:b}", u),
                10 => format!("{}", self.n_hex_mode.sign_extend(u)),
                _ => format!("{}", u),
            };
        }

        if !self.gb_use_sep {
            self.display_text = format!("{} ", self.gpsz_num);
        } else {
            let grouped = match self.n_radix {
                10 => self.group_digits(
                    self.sep_char,
                    self.gn_dec_grouping,
                    self.gpsz_num.starts_with('-'),
                    &self.gpsz_num,
                ),
                8 => self.group_digits(' ', 0x03, false, &self.gpsz_num),
                2 | 16 => self.group_digits(' ', 0x04, false, &self.gpsz_num),
                _ => self.gpsz_num.clone(),
            };
            self.display_text = format!("{} ", grouped);
        }
    }

    fn format_decimal(&self, value: f64) -> String {
        if !value.is_finite() {
            return String::from("0.");
        }
        let v = if value == 0.0 { 0.0 } else { value };
        let abs_v = v.abs();
        let use_sci = self.n_fe == NumFmt::Scientific
            || (abs_v != 0.0 && !(1e-12..1e15).contains(&abs_v));

        if use_sci {
            let raw = format!("{:.14e}", v);
            if let Some((mant, exp_str)) = raw.split_once('e') {
                let trimmed_mant = mant.trim_end_matches('0');
                let mant_with_dec = if trimmed_mant.ends_with('.') {
                    trimmed_mant.to_string()
                } else if trimmed_mant.contains('.') {
                    trimmed_mant.to_string()
                } else {
                    format!("{}.", trimmed_mant)
                };
                let exp_val: i32 = exp_str.parse().unwrap_or(0);
                let sign = if exp_val < 0 { '-' } else { '+' };
                let out = format!("{}e{}{}", mant_with_dec, sign, exp_val.abs());
                if self.dec_char != '.' {
                    return out.replace('.', &self.dec_char.to_string());
                }
                return out;
            }
        }

        // Round to 15 significant digits to eliminate binary floating-point dust.
        let s = if abs_v == 0.0 {
            String::from("0.")
        } else {
            let mag = abs_v.log10().floor() as i32;
            let frac_digits = (14 - mag).clamp(0, 14) as usize;
            let formatted = format!("{:.prec$}", v, prec = frac_digits);
            if formatted.contains('.') {
                let t = formatted.trim_end_matches('0');
                t.to_string()
            } else {
                format!("{}.", formatted)
            }
        };

        if self.dec_char != '.' {
            s.replace('.', &self.dec_char.to_string())
        } else {
            s
        }
    }

    /// Convert a Windows regional grouping string like `"3;0"` or `"3;2;0"`
    /// into the packed 4-bit nibble representation used by `GroupDigits`.
    // PORT-REF: calc.exe:scidisp.c:DigitGroupingStringToGroupingNum
    pub fn digit_grouping_string_to_num(sz_grouping: &str) -> u32 {
        let mut n_grouping = 0u32;
        let mut shift = 0u32;
        for part in sz_grouping.split(';') {
            if let Ok(n) = part.trim().parse::<u32>() {
                if n > 0 && n < 16 && shift < 32 {
                    n_grouping |= n << shift;
                    shift += 4;
                }
            }
        }
        n_grouping
    }

    /// Insert digit grouping separators into the integer portion of `display`.
    // PORT-REF: calc.exe:scidisp.c:GroupDigits
    pub fn group_digits(
        &self,
        sep: char,
        n_grouping: u32,
        is_negative: bool,
        display: &str,
    ) -> String {
        if sep == '\0' || n_grouping == 0 {
            return display.to_string();
        }
        // Do not group scientific notation strings containing 'e'.
        if display.contains('e') || display.contains('E') {
            return display.to_string();
        }

        let dec_pos = display.find(self.dec_char).unwrap_or(display.len());
        let left = &display[..dec_pos];
        let right = &display[dec_pos..];

        let digits: &str = if is_negative && left.starts_with('-') {
            &left[1..]
        } else {
            left
        };

        let mut rev_out = Vec::with_capacity(digits.len() + 8);
        let mut grp = n_grouping;
        let mut curr_grp = (grp % 0x10) as usize;
        if curr_grp == 0 {
            return display.to_string();
        }

        let mut count = 0usize;
        let chars: Vec<char> = digits.chars().collect();
        for (idx, &ch) in chars.iter().rev().enumerate() {
            rev_out.push(ch);
            count += 1;
            let remaining = chars.len() - 1 - idx;
            if remaining > 0 && (count % curr_grp) == 0 {
                rev_out.push(sep);
                count = 0;
                grp >>= 4;
                if grp > 0 {
                    curr_grp = (grp % 0x10) as usize;
                }
            }
        }

        let mut out = String::with_capacity(display.len() + 8);
        if is_negative {
            out.push('-');
        }
        for ch in rev_out.into_iter().rev() {
            out.push(ch);
        }
        out.push_str(right);
        out
    }

    /// Handle menu commands (`IDM_COPY`, `IDM_PASTE`, `IDM_SC`, `IDM_SSC`,
    /// `IDM_USE_SEPARATOR`, `IDM_ABOUT`, `IDM_HELPTOPICS`).
    // PORT-REF: calc.exe:scimenu.c:MenuFunctions
    pub fn menu_functions(&mut self, n_func: u16) {
        match n_func {
            IDM_COPY => {
                if self.gb_record {
                    self.gpsz_num = self.gcio.convert_to_string(self.n_radix, self.dec_char);
                }
                let mut copied = self.gpsz_num.clone();
                if (!self.gb_record || !self.gcio.has_decimal_pt())
                    && copied.ends_with(self.dec_char)
                {
                    copied.pop();
                }
                self.clipboard = copied;
            }

            IDM_PASTE => {
                let text = self.clipboard.clone();
                self.paste_string(&text);
            }

            IDM_ABOUT => {
                self.about_requested = true;
            }

            IDM_SC | IDM_SSC | IDM_PROGRAMMER => {
                let new_view = match n_func {
                    IDM_SC => CalcView::Scientific,
                    IDM_PROGRAMMER => CalcView::Programmer,
                    _ => CalcView::Standard,
                };
                if self.n_calc != new_view {
                    if self.stat_open && self.n_calc == CalcView::Scientific {
                        self.stat_open = false;
                        self.stat_values.clear();
                    }
                    self.n_calc = new_view;
                    self.everything_resetting_number_setup();
                    self.gb_record = false;
                    self.set_radix(10);
                }
            }

            IDM_USE_SEPARATOR => {
                self.gb_use_sep = !self.gb_use_sep;
            }

            IDM_HELPTOPICS => {
                self.help_requested = true;
            }

            _ => {}
        }
    }

    /// Paste a text string into the calculator one character at a time,
    /// matching `IDM_PASTE` and `rgbMap` in `scimenu.c`.
    // PORT-REF: calc.exe:scimenu.c:MenuFunctions
    pub fn paste_string(&mut self, text: &str) {
        let mut b_last: u8 = 0;
        let mut b_need_sign = false;

        for ch in text.chars() {
            if self.b_error {
                break;
            }
            if ch == ' ' || ch == '\n' || ch == '\r' || ch == self.sep_char {
                continue;
            }
            if ch == '\0' {
                break;
            }

            let cmd = if ch == self.dec_char {
                b_last = ch as u8;
                IDC_PNT
            } else if b_last == 0 && ch == '-' {
                b_need_sign = true;
                continue;
            } else if (ch == 'x' || ch == 'e') && self.n_radix == 10 {
                b_last = b'x';
                IDC_EXP
            } else if b_last == b'x' && ch == '+' && self.n_radix == 10 {
                continue;
            } else if b_last == b'x' && ch == '-' && self.n_radix == 10 {
                b_last = b'-';
                IDC_SIGN
            } else {
                let is_ctrl = b_last == b':';
                if !ch.is_ascii() {
                    break;
                }
                let raw = ch as u8;
                b_last = raw;
                if ch == ':' {
                    continue;
                }
                let key = raw.to_ascii_uppercase();
                let mapped = if is_ctrl {
                    match key {
                        b'Q' => Some(IDC_CLEAR),
                        b'S' => Some(IDC_STAT),
                        b'M' => Some(IDC_STORE),
                        b'P' => Some(IDC_MPLUS),
                        b'C' => Some(IDC_MCLEAR),
                        b'R' => Some(IDC_RECALL),
                        b'A' => Some(IDC_AVE),
                        b'T' => Some(IDC_B_SUM),
                        b'D' => Some(IDC_DEV),
                        b'2' => Some(IDC_DWORD),
                        b'3' => Some(IDC_RAD),
                        b'4' => Some(IDC_GRAD),
                        b'5' => Some(IDC_HEX),
                        b'6' => Some(IDC_DEC),
                        b'7' => Some(IDC_OCT),
                        b'8' => Some(IDC_BIN),
                        b'9' => Some(IDC_SIGN),
                        _ => None,
                    }
                } else {
                    match key {
                        b'0' => Some(IDC_0),
                        b'1' => Some(IDC_1),
                        b'2' => Some(IDC_2),
                        b'3' => Some(IDC_3),
                        b'4' => Some(IDC_4),
                        b'5' => Some(IDC_5),
                        b'6' => Some(IDC_6),
                        b'7' => Some(IDC_7),
                        b'8' => Some(IDC_8),
                        b'9' => Some(IDC_9),
                        b'A' => Some(IDC_A),
                        b'B' => Some(IDC_B),
                        b'C' => Some(IDC_C),
                        b'D' => Some(IDC_D),
                        b'E' => Some(IDC_E),
                        b'F' => Some(IDC_F),
                        b'!' => Some(IDC_FAC),
                        b'S' => Some(IDC_SIN),
                        b'O' => Some(IDC_COS),
                        b'T' => Some(IDC_TAN),
                        b'R' => Some(IDC_REC),
                        b'Y' => Some(IDC_PWR),
                        b'#' => Some(IDC_CUB),
                        b'@' => Some(IDC_SQR),
                        b'M' => Some(IDM_DEG),
                        b'N' => Some(IDC_LN),
                        b'L' => Some(IDC_LOG),
                        b'V' => Some(IDC_FE),
                        b'X' => Some(IDC_EXP),
                        b'I' => Some(IDC_INV),
                        b'H' => Some(IDC_HYP),
                        b'P' => Some(IDC_PI),
                        b'/' => Some(IDC_DIV),
                        b'*' => Some(IDC_MUL),
                        b'%' => Some(if self.n_calc == CalcView::Standard {
                            IDC_PERCENT
                        } else {
                            IDC_MOD
                        }),
                        b'-' => Some(IDC_SUB),
                        b'=' => Some(IDC_EQU),
                        b'+' => Some(IDC_ADD),
                        b'&' => Some(IDC_AND),
                        b'|' => Some(IDC_OR),
                        b'^' => Some(IDC_XOR),
                        b'~' => Some(IDC_COM),
                        b';' => Some(IDC_CHOP),
                        b'<' => Some(IDC_LSHF),
                        b'(' => Some(IDC_OPENP),
                        b')' => Some(IDC_CLOSEP),
                        b'\\' => Some(IDC_DATA),
                        b'Q' => Some(IDC_CLEAR),
                        _ => None,
                    }
                };
                let Some(mut id) = mapped else {
                    break;
                };
                if self.n_radix != 10 && matches!(id, IDC_DEG | IDC_RAD | IDC_GRAD) {
                    id = IDC_DWORD + (id - IDC_DEG);
                }
                id
            };

            self.process_command(cmd);
            if b_need_sign && cmd != IDC_0 {
                self.process_command(IDC_SIGN);
                b_need_sign = false;
            }
        }
    }

    /// Returns whether a given button ID is currently enabled in the UI,
    /// matching `ActivateButtons` and `SwitchModes` in `sciset.c`.
    // PORT-REF: calc.exe:sciset.c:ActivateButtons
    pub fn is_button_enabled(&self, id: u16) -> bool {
        if (IDC_0..=IDC_F).contains(&id) {
            return ((id - IDC_0) as i32) < self.n_radix;
        }
        if id == IDC_PNT {
            return !self.f_int_math();
        }
        if matches!(
            id,
            IDC_FE | IDC_DMS | IDC_SIN | IDC_COS | IDC_TAN | IDC_EXP | IDC_PI
        ) {
            return self.n_calc == CalcView::Scientific && self.n_radix == 10;
        }
        if (IDC_QWORD..=IDC_BYTE).contains(&id) {
            return self.n_calc == CalcView::Programmer || self.n_radix != 10;
        }
        if (IDC_DEG..=IDC_GRAD).contains(&id) {
            return self.n_calc == CalcView::Scientific && self.n_radix == 10;
        }
        if (IDC_AVE..=IDC_DATA).contains(&id) {
            return self.n_calc == CalcView::Scientific && self.stat_open;
        }
        true
    }
}

impl Default for CalcEngine {
    fn default() -> Self {
        Self::new()
    }
}
