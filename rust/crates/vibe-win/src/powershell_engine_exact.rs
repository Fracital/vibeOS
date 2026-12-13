#![forbid(unsafe_code)]

//! Wave 277: Full PowerShell 5.1/7 interpreter and object pipeline engine.
//!
//! Implements a structured object model (`PsValue`), lexer, recursive-descent
//! parser, AST evaluator, static .NET expressions, control flow, user-defined
//! functions, in-memory VFS (`C:\`) and Registry (`HKLM:\`, `HKCU:\`) providers,
//! live process/service tables, 50+ cmdlets with standard aliases over a real
//! object pipeline (`|`), colored `Write-Host` output spans, and tab completion.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

// ============================================================================
// Pure-core math, PRNG, Base64, Wildcard & Lightweight Regex helpers
// ============================================================================

fn math_abs(x: f64) -> f64 {
    if x < 0.0 {
        -x
    } else {
        x
    }
}

fn math_floor(x: f64) -> f64 {
    if x.is_nan() || x.is_infinite() {
        return x;
    }
    let i = x as i64;
    let f = i as f64;
    if x < f {
        f - 1.0
    } else {
        f
    }
}

fn math_ceil(x: f64) -> f64 {
    if x.is_nan() || x.is_infinite() {
        return x;
    }
    let i = x as i64;
    let f = i as f64;
    if x > f {
        f + 1.0
    } else {
        f
    }
}

fn math_round(x: f64) -> f64 {
    if x.is_nan() || x.is_infinite() {
        return x;
    }
    if x >= 0.0 {
        math_floor(x + 0.5)
    } else {
        math_ceil(x - 0.5)
    }
}

fn math_sqrt(x: f64) -> f64 {
    if x < 0.0 || x.is_nan() {
        return f64::NAN;
    }
    if x == 0.0 || x.is_infinite() {
        return x;
    }
    let mut g = if x >= 1.0 { x * 0.5 } else { 1.0 };
    for _ in 0..64 {
        let next = 0.5 * (g + x / g);
        if math_abs(next - g) <= 1e-15 * math_abs(next) {
            return next;
        }
        g = next;
    }
    g
}

fn math_exp(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x > 709.0 {
        return f64::INFINITY;
    }
    if x < -709.0 {
        return 0.0;
    }
    let ln2 = core::f64::consts::LN_2;
    let k = math_round(x / ln2) as i32;
    let r = x - (k as f64) * ln2;
    let mut term = 1.0;
    let mut sum = 1.0;
    for i in 1..25 {
        term *= r / (i as f64);
        sum += term;
        if math_abs(term) < 1e-16 {
            break;
        }
    }
    let mut scale = 1.0;
    if k > 0 {
        for _ in 0..k {
            scale *= 2.0;
        }
    } else if k < 0 {
        for _ in 0..(-k) {
            scale *= 0.5;
        }
    }
    sum * scale
}

fn math_ln(x: f64) -> f64 {
    if x <= 0.0 || x.is_nan() {
        return f64::NAN;
    }
    if x.is_infinite() {
        return f64::INFINITY;
    }
    let mut v = x;
    let mut k = 0i32;
    while v > 1.5 {
        v *= 0.5;
        k += 1;
    }
    while v < 0.75 {
        v *= 2.0;
        k -= 1;
    }
    let y = (v - 1.0) / (v + 1.0);
    let y2 = y * y;
    let mut term = y;
    let mut sum = 0.0;
    for i in 0..30 {
        sum += term / ((2 * i + 1) as f64);
        term *= y2;
        if math_abs(term) < 1e-16 {
            break;
        }
    }
    2.0 * sum + (k as f64) * core::f64::consts::LN_2
}

fn math_pow(base: f64, exp: f64) -> f64 {
    if exp == 0.0 {
        return 1.0;
    }
    if base == 0.0 {
        return if exp > 0.0 { 0.0 } else { f64::INFINITY };
    }
    if base == 1.0 {
        return 1.0;
    }
    let exp_i = exp as i64;
    if (exp_i as f64) == exp && exp_i.abs() < 10_000 {
        let mut res = 1.0;
        let mut b = if exp_i < 0 { 1.0 / base } else { base };
        let mut n = exp_i.unsigned_abs();
        while n > 0 {
            if n & 1 == 1 {
                res *= b;
            }
            b *= b;
            n >>= 1;
        }
        return res;
    }
    if base < 0.0 {
        return f64::NAN;
    }
    math_exp(exp * math_ln(base))
}

fn math_sin(x: f64) -> f64 {
    let two_pi = 2.0 * core::f64::consts::PI;
    let mut r = x - math_round(x / two_pi) * two_pi;
    if r > core::f64::consts::PI {
        r -= two_pi;
    } else if r < -core::f64::consts::PI {
        r += two_pi;
    }
    let mut term = r;
    let mut sum = r;
    for i in 1..18 {
        term *= -r * r / (((2 * i) * (2 * i + 1)) as f64);
        sum += term;
        if math_abs(term) < 1e-16 {
            break;
        }
    }
    sum
}

fn math_cos(x: f64) -> f64 {
    math_sin(x + core::f64::consts::FRAC_PI_2)
}

/// Deterministic xorshift64* PRNG for `Get-Random` and `[Guid]::NewGuid()`.
#[derive(Clone, Debug)]
struct PsRng {
    state: u64,
}

impl PsRng {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 {
                0x9E37_79B9_7F4A_7C15
            } else {
                seed
            },
        }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn next_guid(&mut self) -> String {
        let a = self.next_u64();
        let b = self.next_u64();
        let p1 = (a >> 32) as u32;
        let p2 = ((a >> 16) & 0xFFFF) as u16;
        let p3 = (((a & 0x0FFF) as u16) | 0x4000) as u16;
        let p4 = ((((b >> 48) as u16) & 0x3FFF) | 0x8000) as u16;
        let p5 = b & 0x0000_FFFF_FFFF_FFFF;
        format!("{:08x}-{:04x}-{:04x}-{:04x}-{:012x}", p1, p2, p3, p4, p5)
    }
}

const B64_CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i] as u32;
        let b1 = if i + 1 < input.len() {
            input[i + 1] as u32
        } else {
            0
        };
        let b2 = if i + 2 < input.len() {
            input[i + 2] as u32
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_CHARS[((triple >> 18) & 0x3F) as usize] as char);
        out.push(B64_CHARS[((triple >> 12) & 0x3F) as usize] as char);
        if i + 1 < input.len() {
            out.push(B64_CHARS[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(B64_CHARS[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut vals = Vec::new();
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            vals.push(255u8);
        } else if let Some(pos) = B64_CHARS.iter().position(|&c| c == b) {
            vals.push(pos as u8);
        } else {
            return Err(format!("Invalid Base64 character '{}'", b as char));
        }
    }
    if vals.len() % 4 != 0 {
        return Err(String::from("Invalid Base64 length"));
    }
    let mut out = Vec::with_capacity((vals.len() / 4) * 3);
    let mut i = 0;
    while i < vals.len() {
        let a = vals[i];
        let b = vals[i + 1];
        let c = vals[i + 2];
        let d = vals[i + 3];
        if a == 255 || b == 255 {
            return Err(String::from("Invalid Base64 padding"));
        }
        out.push((a << 2) | (b >> 4));
        if c != 255 {
            out.push((b << 4) | (c >> 2));
            if d != 255 {
                out.push((c << 6) | d);
            }
        }
        i += 4;
    }
    Ok(out)
}

/// PowerShell wildcard matching (`*`, `?`, `[a-z]`).
pub fn wildcard_match(text: &str, pattern: &str, case_sensitive: bool) -> bool {
    let t: Vec<char> = if case_sensitive {
        text.chars().collect()
    } else {
        text.to_lowercase().chars().collect()
    };
    let p: Vec<char> = if case_sensitive {
        pattern.chars().collect()
    } else {
        pattern.to_lowercase().chars().collect()
    };
    wildcard_match_slice(&t, &p)
}

fn wildcard_match_slice(t: &[char], p: &[char]) -> bool {
    if p.is_empty() {
        return t.is_empty();
    }
    match p[0] {
        '*' => {
            let mut next_p = 1;
            while next_p < p.len() && p[next_p] == '*' {
                next_p += 1;
            }
            for i in 0..=t.len() {
                if wildcard_match_slice(&t[i..], &p[next_p..]) {
                    return true;
                }
            }
            false
        }
        '?' => !t.is_empty() && wildcard_match_slice(&t[1..], &p[1..]),
        '[' => {
            if t.is_empty() {
                return false;
            }
            if let Some(end) = p[1..].iter().position(|&c| c == ']') {
                let class = &p[1..1 + end];
                let matched = match_char_class(t[0], class);
                matched && wildcard_match_slice(&t[1..], &p[2 + end..])
            } else {
                t[0] == '[' && wildcard_match_slice(&t[1..], &p[1..])
            }
        }
        c => !t.is_empty() && t[0] == c && wildcard_match_slice(&t[1..], &p[1..]),
    }
}

fn match_char_class(ch: char, class: &[char]) -> bool {
    if class.is_empty() {
        return false;
    }
    let (negated, body) = if class[0] == '^' || class[0] == '!' {
        (true, &class[1..])
    } else {
        (false, class)
    };
    let mut found = false;
    let mut i = 0;
    while i < body.len() {
        if i + 2 < body.len() && body[i + 1] == '-' {
            if ch >= body[i] && ch <= body[i + 2] {
                found = true;
                break;
            }
            i += 3;
        } else {
            if ch == body[i] {
                found = true;
                break;
            }
            i += 1;
        }
    }
    if negated {
        !found
    } else {
        found
    }
}

/// Lightweight regex matcher for `-match`, `-cmatch`, and `Select-String`.
/// Supports `.`, `*`, `+`, `?`, `^`, `$`, `[...]`, `\d`, `\w`, `\s`, `\|`, and `|`.
pub fn regex_match(text: &str, pattern: &str, case_sensitive: bool) -> bool {
    let t: Vec<char> = if case_sensitive {
        text.chars().collect()
    } else {
        text.to_lowercase().chars().collect()
    };
    let p_str = if case_sensitive {
        pattern.to_string()
    } else {
        pattern.to_lowercase()
    };
    for alt in split_regex_alts(&p_str) {
        let p: Vec<char> = alt.chars().collect();
        if !p.is_empty() && p[0] == '^' {
            if regex_match_here(&t, &p[1..]) {
                return true;
            }
        } else {
            for start in 0..=t.len() {
                if regex_match_here(&t[start..], &p) {
                    return true;
                }
            }
        }
    }
    false
}

fn split_regex_alts(pattern: &str) -> Vec<String> {
    let mut alts = Vec::new();
    let mut cur = String::new();
    let mut escaped = false;
    let mut in_bracket = false;
    for ch in pattern.chars() {
        if escaped {
            cur.push('\\');
            cur.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '[' {
            in_bracket = true;
            cur.push(ch);
        } else if ch == ']' {
            in_bracket = false;
            cur.push(ch);
        } else if ch == '|' && !in_bracket {
            alts.push(cur);
            cur = String::new();
        } else {
            cur.push(ch);
        }
    }
    if escaped {
        cur.push('\\');
    }
    alts.push(cur);
    alts
}

fn regex_atom_len(p: &[char]) -> usize {
    if p.is_empty() {
        return 0;
    }
    if p[0] == '\\' && p.len() >= 2 {
        return 2;
    }
    if p[0] == '[' {
        if let Some(end) = p[1..].iter().position(|&c| c == ']') {
            return end + 2;
        }
    }
    1
}

fn regex_atom_matches(ch: char, atom: &[char]) -> bool {
    if atom.is_empty() {
        return false;
    }
    if atom[0] == '.' && atom.len() == 1 {
        return ch != '\n';
    }
    if atom[0] == '\\' && atom.len() == 2 {
        return match atom[1] {
            'd' => ch.is_ascii_digit(),
            'D' => !ch.is_ascii_digit(),
            'w' => ch.is_ascii_alphanumeric() || ch == '_',
            'W' => !(ch.is_ascii_alphanumeric() || ch == '_'),
            's' => ch.is_whitespace(),
            'S' => !ch.is_whitespace(),
            other => ch == other,
        };
    }
    if atom[0] == '[' && atom.len() >= 2 && atom[atom.len() - 1] == ']' {
        return match_char_class(ch, &atom[1..atom.len() - 1]);
    }
    ch == atom[0]
}

fn regex_match_here(t: &[char], p: &[char]) -> bool {
    if p.is_empty() {
        return true;
    }
    if p.len() == 1 && p[0] == '$' {
        return t.is_empty();
    }
    let alen = regex_atom_len(p);
    let atom = &p[..alen];
    let rest = &p[alen..];
    if !rest.is_empty() {
        match rest[0] {
            '*' => {
                let mut i = 0;
                loop {
                    if regex_match_here(&t[i..], &rest[1..]) {
                        return true;
                    }
                    if i >= t.len() || !regex_atom_matches(t[i], atom) {
                        return false;
                    }
                    i += 1;
                }
            }
            '+' => {
                if t.is_empty() || !regex_atom_matches(t[0], atom) {
                    return false;
                }
                let mut i = 1;
                loop {
                    if regex_match_here(&t[i..], &rest[1..]) {
                        return true;
                    }
                    if i >= t.len() || !regex_atom_matches(t[i], atom) {
                        return false;
                    }
                    i += 1;
                }
            }
            '?' => {
                if !t.is_empty()
                    && regex_atom_matches(t[0], atom)
                    && regex_match_here(&t[1..], &rest[1..])
                {
                    return true;
                }
                return regex_match_here(t, &rest[1..]);
            }
            _ => {}
        }
    }
    if !t.is_empty() && regex_atom_matches(t[0], atom) {
        return regex_match_here(&t[1..], rest);
    }
    false
}

// ============================================================================
// Output Spans, Colors & Structured PsValue Object Model
// ============================================================================

/// Console colors supported by `Write-Host -ForegroundColor` / `-BackgroundColor`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PsColor {
    Black,
    DarkBlue,
    DarkGreen,
    DarkCyan,
    DarkRed,
    DarkMagenta,
    DarkYellow,
    Gray,
    DarkGray,
    Blue,
    Green,
    Cyan,
    Red,
    Magenta,
    Yellow,
    White,
}

impl PsColor {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.to_ascii_lowercase().as_str() {
            "black" => Some(Self::Black),
            "darkblue" => Some(Self::DarkBlue),
            "darkgreen" => Some(Self::DarkGreen),
            "darkcyan" => Some(Self::DarkCyan),
            "darkred" => Some(Self::DarkRed),
            "darkmagenta" => Some(Self::DarkMagenta),
            "darkyellow" => Some(Self::DarkYellow),
            "gray" | "grey" => Some(Self::Gray),
            "darkgray" | "darkgrey" => Some(Self::DarkGray),
            "blue" => Some(Self::Blue),
            "green" => Some(Self::Green),
            "cyan" => Some(Self::Cyan),
            "red" => Some(Self::Red),
            "magenta" => Some(Self::Magenta),
            "yellow" => Some(Self::Yellow),
            "white" => Some(Self::White),
            _ => None,
        }
    }

    pub fn ansi_fg(self) -> &'static str {
        match self {
            Self::Black => "\x1b[30m",
            Self::DarkBlue => "\x1b[34m",
            Self::DarkGreen => "\x1b[32m",
            Self::DarkCyan => "\x1b[36m",
            Self::DarkRed => "\x1b[31m",
            Self::DarkMagenta => "\x1b[35m",
            Self::DarkYellow => "\x1b[33m",
            Self::Gray => "\x1b[37m",
            Self::DarkGray => "\x1b[90m",
            Self::Blue => "\x1b[94m",
            Self::Green => "\x1b[92m",
            Self::Cyan => "\x1b[96m",
            Self::Red => "\x1b[91m",
            Self::Magenta => "\x1b[95m",
            Self::Yellow => "\x1b[93m",
            Self::White => "\x1b[97m",
        }
    }
}

/// A single styled output span emitted by `Write-Host`, errors, or default formatting.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PsOutputSpan {
    pub text: String,
    pub fg: Option<PsColor>,
    pub bg: Option<PsColor>,
    pub is_error: bool,
    pub newline: bool,
}

/// Result of executing a PowerShell command or script.
#[derive(Clone, Debug)]
pub struct PsExecResult {
    pub values: Vec<PsValue>,
    pub spans: Vec<PsOutputSpan>,
    pub text: String,
    pub exit_code: i32,
    pub clear_screen: bool,
    pub should_exit: bool,
}

/// Core PowerShell value type carried across variables, expressions, and the object pipeline.
#[derive(Clone, Debug, PartialEq)]
pub enum PsValue {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Array(Vec<PsValue>),
    Hashtable(BTreeMap<String, PsValue>),
    Object {
        type_name: String,
        props: Vec<(String, PsValue)>,
    },
}

fn format_float_clean(f: f64) -> String {
    if f.is_nan() {
        return String::from("NaN");
    }
    if f.is_infinite() {
        return if f.is_sign_positive() {
            String::from("Infinity")
        } else {
            String::from("-Infinity")
        };
    }
    let as_i = f as i64;
    if (as_i as f64) == f && math_abs(f) < 1e15 {
        return format!("{}", as_i);
    }
    let s = format!("{:.6}", f);
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    trimmed.to_string()
}

impl PsValue {
    pub fn object(type_name: &str, props: Vec<(&str, PsValue)>) -> Self {
        Self::Object {
            type_name: type_name.to_string(),
            props: props
                .into_iter()
                .map(|(k, v)| (k.to_string(), v))
                .collect(),
        }
    }

    pub fn type_name(&self) -> &str {
        match self {
            Self::Null => "null",
            Self::Bool(_) => "System.Boolean",
            Self::Int(_) => "System.Int64",
            Self::Float(_) => "System.Double",
            Self::Str(_) => "System.String",
            Self::Array(_) => "System.Object[]",
            Self::Hashtable(_) => "System.Collections.Hashtable",
            Self::Object { type_name, .. } => type_name.as_str(),
        }
    }

    pub fn is_truthy(&self) -> bool {
        match self {
            Self::Null => false,
            Self::Bool(b) => *b,
            Self::Int(n) => *n != 0,
            Self::Float(f) => *f != 0.0 && !f.is_nan(),
            Self::Str(s) => !s.is_empty(),
            Self::Array(a) => !a.is_empty(),
            Self::Hashtable(h) => !h.is_empty(),
            Self::Object { .. } => true,
        }
    }

    pub fn is_numeric(&self) -> bool {
        matches!(self, Self::Int(_) | Self::Float(_))
    }

    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Int(n) => Some(*n),
            Self::Float(f) => Some(math_round(*f) as i64),
            Self::Bool(b) => Some(if *b { 1 } else { 0 }),
            Self::Str(s) => {
                let t = s.trim();
                if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                    i64::from_str_radix(hex, 16).ok()
                } else {
                    t.parse::<i64>().ok()
                }
            }
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Int(n) => Some(*n as f64),
            Self::Float(f) => Some(*f),
            Self::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            Self::Str(s) => s.trim().parse::<f64>().ok(),
            _ => None,
        }
    }

    pub fn to_ps_string(&self) -> String {
        match self {
            Self::Null => String::new(),
            Self::Bool(b) => if *b { "True" } else { "False" }.to_string(),
            Self::Int(n) => format!("{}", n),
            Self::Float(f) => format_float_clean(*f),
            Self::Str(s) => s.clone(),
            Self::Array(items) => {
                let parts: Vec<String> = items.iter().map(|v| v.to_ps_string()).collect();
                parts.join(" ")
            }
            Self::Hashtable(map) => {
                let parts: Vec<String> = map
                    .iter()
                    .map(|(k, v)| format!("{}={}", k, v.to_ps_string()))
                    .collect();
                format!("@{{{}}}", parts.join("; "))
            }
            Self::Object { props, type_name } => {
                if type_name == "System.DateTime" {
                    if let Some((_, PsValue::Str(dt))) =
                        props.iter().find(|(k, _)| k.eq_ignore_ascii_case("DateTime"))
                    {
                        return dt.clone();
                    }
                }
                if type_name == "System.Management.Automation.PathInfo" {
                    if let Some((_, PsValue::Str(p))) =
                        props.iter().find(|(k, _)| k.eq_ignore_ascii_case("Path"))
                    {
                        return p.clone();
                    }
                }
                let parts: Vec<String> = props
                    .iter()
                    .map(|(k, v)| format!("{}={}", k, v.to_ps_string()))
                    .collect();
                format!("@{{{}}}", parts.join("; "))
            }
        }
    }

    pub fn get_prop(&self, name: &str) -> Option<PsValue> {
        match self {
            Self::Object { props, .. } => {
                for (k, v) in props {
                    if k.eq_ignore_ascii_case(name) {
                        return Some(v.clone());
                    }
                }
                None
            }
            Self::Hashtable(map) => {
                if name.eq_ignore_ascii_case("Count") {
                    return Some(PsValue::Int(map.len() as i64));
                }
                if name.eq_ignore_ascii_case("Keys") {
                    return Some(PsValue::Array(
                        map.keys().map(|k| PsValue::Str(k.clone())).collect(),
                    ));
                }
                if name.eq_ignore_ascii_case("Values") {
                    return Some(PsValue::Array(map.values().cloned().collect()));
                }
                for (k, v) in map {
                    if k.eq_ignore_ascii_case(name) {
                        return Some(v.clone());
                    }
                }
                None
            }
            Self::Array(arr) => {
                if name.eq_ignore_ascii_case("Count") || name.eq_ignore_ascii_case("Length") {
                    return Some(PsValue::Int(arr.len() as i64));
                }
                // Member enumeration: $arr.Name collects .Name from every element
                let mut collected = Vec::new();
                for item in arr {
                    if let Some(v) = item.get_prop(name) {
                        collected.push(v);
                    }
                }
                if collected.is_empty() {
                    None
                } else {
                    Some(PsValue::Array(collected))
                }
            }
            Self::Str(s) => {
                if name.eq_ignore_ascii_case("Length") {
                    return Some(PsValue::Int(s.chars().count() as i64));
                }
                None
            }
            _ => None,
        }
    }

    pub fn prop_names(&self) -> Vec<String> {
        match self {
            Self::Object { props, .. } => props.iter().map(|(k, _)| k.clone()).collect(),
            Self::Hashtable(map) => map.keys().cloned().collect(),
            _ => Vec::new(),
        }
    }

    pub fn ps_eq(&self, other: &PsValue, case_sensitive: bool) -> bool {
        match (self, other) {
            (Self::Null, Self::Null) => true,
            (Self::Bool(a), Self::Bool(b)) => a == b,
            (Self::Int(a), Self::Int(b)) => a == b,
            (Self::Float(a), Self::Float(b)) => a == b,
            (Self::Int(a), Self::Float(b)) => (*a as f64) == *b,
            (Self::Float(a), Self::Int(b)) => *a == (*b as f64),
            (Self::Str(a), Self::Str(b)) => {
                if case_sensitive {
                    a == b
                } else {
                    a.eq_ignore_ascii_case(b)
                }
            }
            (Self::Str(a), other) => {
                let b = other.to_ps_string();
                if case_sensitive {
                    a == &b
                } else {
                    a.eq_ignore_ascii_case(&b)
                }
            }
            (Self::Int(a), Self::Str(s)) => s
                .trim()
                .parse::<f64>()
                .map(|b| (*a as f64) == b)
                .unwrap_or(false),
            (Self::Float(a), Self::Str(s)) => {
                s.trim().parse::<f64>().map(|b| *a == b).unwrap_or(false)
            }
            (Self::Bool(a), other) => *a == other.is_truthy(),
            _ => self == other,
        }
    }

    pub fn compare_order(&self, other: &PsValue) -> Ordering {
        if let (Some(a), Some(b)) = (self.as_f64(), other.as_f64()) {
            if self.is_numeric() || other.is_numeric() {
                return a.partial_cmp(&b).unwrap_or(Ordering::Equal);
            }
        }
        self.to_ps_string()
            .to_lowercase()
            .cmp(&other.to_ps_string().to_lowercase())
    }
}

// ============================================================================
// Formatters & Serializers (Format-Table, Format-List, JSON, CSV)
// ============================================================================

/// Format a list of `PsValue` items as an auto-column-width PowerShell table.
pub fn format_table(
    items: &[PsValue],
    properties: Option<&[String]>,
    hide_headers: bool,
) -> String {
    if items.is_empty() {
        return String::new();
    }
    let has_structured = items
        .iter()
        .any(|v| matches!(v, PsValue::Object { .. } | PsValue::Hashtable(_)));
    if !has_structured {
        return items
            .iter()
            .map(|v| v.to_ps_string())
            .collect::<Vec<_>>()
            .join("\n");
    }

    let cols: Vec<String> = if let Some(req) = properties {
        req.to_vec()
    } else {
        let mut names = Vec::new();
        for item in items {
            for k in item.prop_names() {
                if !names.iter().any(|e: &String| e.eq_ignore_ascii_case(&k)) {
                    names.push(k);
                }
            }
            if !names.is_empty() {
                break;
            }
        }
        names
    };

    if cols.is_empty() {
        return items
            .iter()
            .map(|v| v.to_ps_string())
            .collect::<Vec<_>>()
            .join("\n");
    }

    let mut rows: Vec<Vec<(String, bool)>> = Vec::with_capacity(items.len());
    let mut widths: Vec<usize> = cols.iter().map(|c| c.chars().count()).collect();
    let mut col_numeric: Vec<bool> = vec![true; cols.len()];

    for item in items {
        let mut row = Vec::with_capacity(cols.len());
        for (idx, col) in cols.iter().enumerate() {
            let val = item.get_prop(col).unwrap_or(PsValue::Null);
            let is_num = val.is_numeric();
            if !is_num && !matches!(val, PsValue::Null) {
                col_numeric[idx] = false;
            }
            let text = val.to_ps_string();
            let len = text.chars().count();
            if len > widths[idx] {
                widths[idx] = len;
            }
            row.push((text, is_num));
        }
        rows.push(row);
    }

    let mut out = String::new();
    if !hide_headers {
        for (idx, col) in cols.iter().enumerate() {
            if idx > 0 {
                out.push(' ');
            }
            let w = widths[idx];
            if col_numeric[idx] {
                out.push_str(&format!("{:>width$}", col, width = w));
            } else if idx + 1 < cols.len() {
                out.push_str(&format!("{:<width$}", col, width = w));
            } else {
                out.push_str(col);
            }
        }
        out.push('\n');
        for (idx, col) in cols.iter().enumerate() {
            if idx > 0 {
                out.push(' ');
            }
            let w = widths[idx];
            let dashes: String = core::iter::repeat('-').take(col.chars().count()).collect();
            if col_numeric[idx] {
                out.push_str(&format!("{:>width$}", dashes, width = w));
            } else if idx + 1 < cols.len() {
                out.push_str(&format!("{:<width$}", dashes, width = w));
            } else {
                out.push_str(&dashes);
            }
        }
        out.push('\n');
    }

    for (r_idx, row) in rows.iter().enumerate() {
        if r_idx > 0 {
            out.push('\n');
        }
        for (idx, (cell, _)) in row.iter().enumerate() {
            if idx > 0 {
                out.push(' ');
            }
            let w = widths[idx];
            if col_numeric[idx] {
                out.push_str(&format!("{:>width$}", cell, width = w));
            } else if idx + 1 < cols.len() {
                out.push_str(&format!("{:<width$}", cell, width = w));
            } else {
                out.push_str(cell);
            }
        }
    }
    out
}

/// Format a list of `PsValue` items as `Name : Value` blocks.
pub fn format_list(items: &[PsValue], properties: Option<&[String]>) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut blocks = Vec::new();
    for item in items {
        let keys: Vec<String> = if let Some(req) = properties {
            req.to_vec()
        } else {
            item.prop_names()
        };
        if keys.is_empty() {
            blocks.push(item.to_ps_string());
            continue;
        }
        let max_w = keys.iter().map(|k| k.chars().count()).max().unwrap_or(0);
        let mut lines = Vec::new();
        for k in &keys {
            let val = item.get_prop(k).unwrap_or(PsValue::Null);
            lines.push(format!("{:<width$} : {}", k, val.to_ps_string(), width = max_w));
        }
        blocks.push(lines.join("\n"));
    }
    blocks.join("\n\n")
}

/// Convert a `PsValue` to JSON text.
pub fn convert_to_json(val: &PsValue, max_depth: usize, compress: bool) -> String {
    let mut out = String::new();
    write_json_value(val, 0, max_depth, compress, &mut out);
    out
}

fn write_json_str(s: &str, out: &mut String) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_json_indent(depth: usize, out: &mut String) {
    for _ in 0..depth {
        out.push_str("  ");
    }
}

fn write_json_value(
    val: &PsValue,
    depth: usize,
    max_depth: usize,
    compress: bool,
    out: &mut String,
) {
    match val {
        PsValue::Null => out.push_str("null"),
        PsValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        PsValue::Int(n) => out.push_str(&format!("{}", n)),
        PsValue::Float(f) => {
            if f.is_nan() || f.is_infinite() {
                out.push_str("null");
            } else {
                out.push_str(&format_float_clean(*f));
            }
        }
        PsValue::Str(s) => write_json_str(s, out),
        PsValue::Array(items) => {
            if depth >= max_depth {
                write_json_str(&val.to_ps_string(), out);
                return;
            }
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if !compress {
                    out.push('\n');
                    write_json_indent(depth + 1, out);
                }
                write_json_value(item, depth + 1, max_depth, compress, out);
            }
            if !compress {
                out.push('\n');
                write_json_indent(depth, out);
            }
            out.push(']');
        }
        PsValue::Hashtable(map) => {
            if depth >= max_depth {
                write_json_str(&val.to_ps_string(), out);
                return;
            }
            if map.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (i, (k, v)) in map.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if !compress {
                    out.push('\n');
                    write_json_indent(depth + 1, out);
                }
                write_json_str(k, out);
                out.push_str(if compress { ":" } else { ": " });
                write_json_value(v, depth + 1, max_depth, compress, out);
            }
            if !compress {
                out.push('\n');
                write_json_indent(depth, out);
            }
            out.push('}');
        }
        PsValue::Object { props, .. } => {
            if depth >= max_depth {
                write_json_str(&val.to_ps_string(), out);
                return;
            }
            if props.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (i, (k, v)) in props.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if !compress {
                    out.push('\n');
                    write_json_indent(depth + 1, out);
                }
                write_json_str(k, out);
                out.push_str(if compress { ":" } else { ": " });
                write_json_value(v, depth + 1, max_depth, compress, out);
            }
            if !compress {
                out.push('\n');
                write_json_indent(depth, out);
            }
            out.push('}');
        }
    }
}

/// Parse JSON text into a `PsValue`.
pub fn convert_from_json(input: &str) -> Result<PsValue, String> {
    let chars: Vec<char> = input.chars().collect();
    let mut pos = 0usize;
    let val = parse_json_value(&chars, &mut pos)?;
    skip_json_ws(&chars, &mut pos);
    if pos != chars.len() {
        return Err(format!("Unexpected trailing JSON token at position {}", pos));
    }
    Ok(val)
}

fn skip_json_ws(chars: &[char], pos: &mut usize) {
    while *pos < chars.len() && chars[*pos].is_whitespace() {
        *pos += 1;
    }
}

fn parse_json_value(chars: &[char], pos: &mut usize) -> Result<PsValue, String> {
    skip_json_ws(chars, pos);
    if *pos >= chars.len() {
        return Err(String::from("Unexpected end of JSON input"));
    }
    match chars[*pos] {
        '{' => parse_json_object(chars, pos),
        '[' => parse_json_array(chars, pos),
        '"' => parse_json_string(chars, pos).map(PsValue::Str),
        't' => {
            if chars[*pos..].starts_with(&['t', 'r', 'u', 'e']) {
                *pos += 4;
                Ok(PsValue::Bool(true))
            } else {
                Err(String::from("Invalid JSON literal"))
            }
        }
        'f' => {
            if chars[*pos..].starts_with(&['f', 'a', 'l', 's', 'e']) {
                *pos += 5;
                Ok(PsValue::Bool(false))
            } else {
                Err(String::from("Invalid JSON literal"))
            }
        }
        'n' => {
            if chars[*pos..].starts_with(&['n', 'u', 'l', 'l']) {
                *pos += 4;
                Ok(PsValue::Null)
            } else {
                Err(String::from("Invalid JSON literal"))
            }
        }
        '-' | '0'..='9' => parse_json_number(chars, pos),
        c => Err(format!("Unexpected JSON character '{}'", c)),
    }
}

fn parse_json_string(chars: &[char], pos: &mut usize) -> Result<String, String> {
    *pos += 1; // skip opening '"'
    let mut out = String::new();
    while *pos < chars.len() {
        let ch = chars[*pos];
        *pos += 1;
        if ch == '"' {
            return Ok(out);
        }
        if ch == '\\' {
            if *pos >= chars.len() {
                return Err(String::from("Unterminated JSON escape"));
            }
            let esc = chars[*pos];
            *pos += 1;
            match esc {
                '"' => out.push('"'),
                '\\' => out.push('\\'),
                '/' => out.push('/'),
                'b' => out.push('\u{0008}'),
                'f' => out.push('\u{000C}'),
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                'u' => {
                    if *pos + 4 > chars.len() {
                        return Err(String::from("Invalid JSON unicode escape"));
                    }
                    let hex: String = chars[*pos..*pos + 4].iter().collect();
                    *pos += 4;
                    let code = u32::from_str_radix(&hex, 16)
                        .map_err(|_| String::from("Invalid JSON unicode hex"))?;
                    if let Some(uc) = char::from_u32(code) {
                        out.push(uc);
                    }
                }
                other => out.push(other),
            }
        } else {
            out.push(ch);
        }
    }
    Err(String::from("Unterminated JSON string"))
}

fn parse_json_number(chars: &[char], pos: &mut usize) -> Result<PsValue, String> {
    let start = *pos;
    if chars[*pos] == '-' {
        *pos += 1;
    }
    let mut is_float = false;
    while *pos < chars.len() {
        let c = chars[*pos];
        if c.is_ascii_digit() {
            *pos += 1;
        } else if c == '.' || c == 'e' || c == 'E' || c == '+' || c == '-' {
            if (c == '+' || c == '-') && *pos == start {
                *pos += 1;
            } else {
                is_float = true;
                *pos += 1;
            }
        } else {
            break;
        }
    }
    let s: String = chars[start..*pos].iter().collect();
    if is_float {
        s.parse::<f64>()
            .map(PsValue::Float)
            .map_err(|_| format!("Invalid JSON float '{}'", s))
    } else {
        s.parse::<i64>()
            .map(PsValue::Int)
            .map_err(|_| format!("Invalid JSON int '{}'", s))
    }
}

fn parse_json_array(chars: &[char], pos: &mut usize) -> Result<PsValue, String> {
    *pos += 1; // skip '['
    let mut items = Vec::new();
    skip_json_ws(chars, pos);
    if *pos < chars.len() && chars[*pos] == ']' {
        *pos += 1;
        return Ok(PsValue::Array(items));
    }
    loop {
        items.push(parse_json_value(chars, pos)?);
        skip_json_ws(chars, pos);
        if *pos >= chars.len() {
            return Err(String::from("Unterminated JSON array"));
        }
        if chars[*pos] == ']' {
            *pos += 1;
            return Ok(PsValue::Array(items));
        }
        if chars[*pos] == ',' {
            *pos += 1;
        } else {
            return Err(format!("Expected ',' or ']' in JSON array, got '{}'", chars[*pos]));
        }
    }
}

fn parse_json_object(chars: &[char], pos: &mut usize) -> Result<PsValue, String> {
    *pos += 1; // skip '{'
    let mut props = Vec::new();
    skip_json_ws(chars, pos);
    if *pos < chars.len() && chars[*pos] == '}' {
        *pos += 1;
        return Ok(PsValue::Object {
            type_name: String::from("System.Management.Automation.PSCustomObject"),
            props,
        });
    }
    loop {
        skip_json_ws(chars, pos);
        if *pos >= chars.len() || chars[*pos] != '"' {
            return Err(String::from("Expected JSON object key string"));
        }
        let key = parse_json_string(chars, pos)?;
        skip_json_ws(chars, pos);
        if *pos >= chars.len() || chars[*pos] != ':' {
            return Err(String::from("Expected ':' after JSON object key"));
        }
        *pos += 1;
        let val = parse_json_value(chars, pos)?;
        props.push((key, val));
        skip_json_ws(chars, pos);
        if *pos >= chars.len() {
            return Err(String::from("Unterminated JSON object"));
        }
        if chars[*pos] == '}' {
            *pos += 1;
            return Ok(PsValue::Object {
                type_name: String::from("System.Management.Automation.PSCustomObject"),
                props,
            });
        }
        if chars[*pos] == ',' {
            *pos += 1;
        } else {
            return Err(format!("Expected ',' or '}}' in JSON object, got '{}'", chars[*pos]));
        }
    }
}

/// Convert a slice of `PsValue` items to CSV text.
pub fn convert_to_csv(items: &[PsValue], delimiter: char, no_type_info: bool) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut cols: Vec<String> = Vec::new();
    for item in items {
        for k in item.prop_names() {
            if !cols.iter().any(|e| e.eq_ignore_ascii_case(&k)) {
                cols.push(k);
            }
        }
    }
    let mut lines = Vec::new();
    if !no_type_info {
        lines.push(format!("#TYPE {}", items[0].type_name()));
    }
    if cols.is_empty() {
        lines.push(String::from("\"Value\""));
        for item in items {
            lines.push(csv_escape(&item.to_ps_string()));
        }
        return lines.join("\n");
    }
    let header: Vec<String> = cols.iter().map(|c| csv_escape(c)).collect();
    let delim_s = delimiter.to_string();
    lines.push(header.join(&delim_s));
    for item in items {
        let cells: Vec<String> = cols
            .iter()
            .map(|c| {
                let v = item.get_prop(c).unwrap_or(PsValue::Null);
                csv_escape(&v.to_ps_string())
            })
            .collect();
        lines.push(cells.join(&delim_s));
    }
    lines.join("\n")
}

fn csv_escape(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

// ============================================================================
// In-Memory VFS (C:\), Registry (HKLM:\, HKCU:\), Process & Service State
// ============================================================================

#[derive(Clone, Debug)]
pub struct PsProcess {
    pub id: u32,
    pub name: String,
    pub handles: u32,
    pub npm_kb: u32,
    pub pm_kb: u32,
    pub ws_mb: f64,
    pub cpu_sec: f64,
    pub session_id: u32,
    pub path: String,
}

impl PsProcess {
    pub fn to_ps_value(&self) -> PsValue {
        PsValue::object(
            "System.Diagnostics.Process",
            vec![
                ("Id", PsValue::Int(self.id as i64)),
                ("ProcessName", PsValue::Str(self.name.clone())),
                ("Handles", PsValue::Int(self.handles as i64)),
                ("NPM", PsValue::Int(self.npm_kb as i64)),
                ("PM", PsValue::Int(self.pm_kb as i64)),
                (
                    "WS",
                    PsValue::Int((self.ws_mb * 1024.0 * 1024.0) as i64),
                ),
                ("WorkingSetMB", PsValue::Float(self.ws_mb)),
                ("CPU", PsValue::Float(self.cpu_sec)),
                ("SI", PsValue::Int(self.session_id as i64)),
                ("Path", PsValue::Str(self.path.clone())),
            ],
        )
    }
}

#[derive(Clone, Debug)]
pub struct PsService {
    pub name: String,
    pub display_name: String,
    pub status: String,
    pub start_type: String,
}

impl PsService {
    pub fn to_ps_value(&self) -> PsValue {
        PsValue::object(
            "System.ServiceProcess.ServiceController",
            vec![
                ("Status", PsValue::Str(self.status.clone())),
                ("Name", PsValue::Str(self.name.clone())),
                ("DisplayName", PsValue::Str(self.display_name.clone())),
                ("StartType", PsValue::Str(self.start_type.clone())),
            ],
        )
    }
}

#[derive(Clone, Debug)]
pub struct VfsEntry {
    pub is_dir: bool,
    pub content: String,
    pub modified: String,
}

#[derive(Clone, Debug)]
pub struct RegKey {
    pub values: BTreeMap<String, PsValue>,
}

/// Normalize a Windows or Registry path against `cwd`.
pub fn normalize_ps_path(raw: &str, cwd: &str, home: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    let expanded = if trimmed == "~" {
        home.to_string()
    } else if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        format!("{}\\{}", home.trim_end_matches('\\'), rest)
    } else {
        trimmed.to_string()
    };
    let unified = expanded.replace('/', "\\");

    let (prefix, rest) = if let Some(r) = strip_prefix_ci(&unified, "HKLM:\\") {
        ("HKLM:\\", r.to_string())
    } else if unified.eq_ignore_ascii_case("HKLM:") {
        ("HKLM:\\", String::new())
    } else if let Some(r) = strip_prefix_ci(&unified, "HKCU:\\") {
        ("HKCU:\\", r.to_string())
    } else if unified.eq_ignore_ascii_case("HKCU:") {
        ("HKCU:\\", String::new())
    } else if unified.len() >= 2 && unified.as_bytes()[1] == b':' {
        let drive = unified.as_bytes()[0].to_ascii_uppercase() as char;
        let after = unified[2..].trim_start_matches('\\');
        return build_normalized(&format!("{}:\\", drive), after);
    } else if unified.starts_with('\\') {
        let (cwd_pref, _) = split_drive_prefix(cwd);
        (cwd_pref, unified.trim_start_matches('\\').to_string())
    } else {
        let (cwd_pref, cwd_rest) = split_drive_prefix(cwd);
        let combined = if cwd_rest.is_empty() {
            unified
        } else {
            format!("{}\\{}", cwd_rest, unified)
        };
        (cwd_pref, combined)
    };

    build_normalized(prefix, &rest)
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

fn split_drive_prefix(path: &str) -> (&'static str, String) {
    if let Some(r) = strip_prefix_ci(path, "HKLM:\\") {
        ("HKLM:\\", r.to_string())
    } else if let Some(r) = strip_prefix_ci(path, "HKCU:\\") {
        ("HKCU:\\", r.to_string())
    } else if let Some(r) = strip_prefix_ci(path, "C:\\") {
        ("C:\\", r.to_string())
    } else {
        ("C:\\", path.trim_start_matches('\\').to_string())
    }
}

fn build_normalized(prefix: &str, rest: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for seg in rest.split('\\') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop();
        } else {
            parts.push(seg);
        }
    }
    if parts.is_empty() {
        prefix.to_string()
    } else {
        format!("{}{}", prefix, parts.join("\\"))
    }
}

fn path_parent(path: &str) -> String {
    let trimmed = path.trim_end_matches('\\');
    if trimmed.eq_ignore_ascii_case("C:")
        || trimmed.eq_ignore_ascii_case("HKLM:")
        || trimmed.eq_ignore_ascii_case("HKCU:")
    {
        return format!("{}\\", trimmed);
    }
    if let Some(idx) = trimmed.rfind('\\') {
        let p = &trimmed[..idx];
        if p.ends_with(':') {
            format!("{}\\", p)
        } else {
            p.to_string()
        }
    } else {
        path.to_string()
    }
}

fn path_leaf(path: &str) -> String {
    let trimmed = path.trim_end_matches('\\');
    if let Some(idx) = trimmed.rfind('\\') {
        trimmed[idx + 1..].to_string()
    } else {
        trimmed.to_string()
    }
}

fn is_registry_path(path: &str) -> bool {
    strip_prefix_ci(path, "HKLM:\\").is_some() || strip_prefix_ci(path, "HKCU:\\").is_some()
}

// ============================================================================
// Lexer
// ============================================================================

#[derive(Clone, Debug, PartialEq)]
enum TokenKind {
    Int(i64),
    Float(f64),
    SingleStr(String),
    DoubleStr(String),
    Var(String),         // e.g. "x", "env:USERNAME", "_"
    Ident(String),       // bare word, cmdlet name, path, operator word
    DashWord(String),    // e.g. "-eq", "-First", "-ForegroundColor"
    TypeLiteral(String), // e.g. "[Math]", "[int]", "[System.Text.Encoding]"
    LParen,
    RParen,
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    AtLParen, // @(
    AtLBrace, // @{
    DollarLParen, // $(
    Pipe,
    Semi,
    Newline,
    Comma,
    Dot,
    DotDot,     // ..
    ColonColon, // ::
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    PlusPlus,
    MinusMinus,
    Bang,
    Eq,
    PlusEq,
    MinusEq,
    StarEq,
    SlashEq,
    PercentEq,
    Gt,     // >
    GtGt,   // >>
    Eof,
}

#[derive(Clone, Debug)]
struct Token {
    kind: TokenKind,
    raw: String,
    space_before: bool,
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = input.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    let mut tokens = Vec::new();

    while i < n {
        let mut space_before = false;
        // Skip horizontal whitespace and line continuations (`\n)
        while i < n {
            if chars[i] == ' ' || chars[i] == '\t' || chars[i] == '\r' {
                space_before = true;
                i += 1;
            } else if chars[i] == '`' && i + 1 < n && (chars[i + 1] == '\n' || chars[i + 1] == '\r')
            {
                space_before = true;
                i += 2;
                if i < n && chars[i] == '\n' {
                    i += 1;
                }
            } else {
                break;
            }
        }
        if i >= n {
            break;
        }

        let ch = chars[i];

        // Comments: # ... or <# ... #>
        if ch == '#' {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '<' && i + 1 < n && chars[i + 1] == '#' {
            i += 2;
            while i + 1 < n && !(chars[i] == '#' && chars[i + 1] == '>') {
                i += 1;
            }
            if i + 1 < n {
                i += 2;
            }
            continue;
        }

        if ch == '\n' {
            tokens.push(Token {
                kind: TokenKind::Newline,
                raw: String::from("\n"),
                space_before,
            });
            i += 1;
            continue;
        }

        // Single-quoted string
        if ch == '\'' {
            let start = i;
            i += 1;
            let mut s = String::new();
            let mut closed = false;
            while i < n {
                if chars[i] == '\'' {
                    if i + 1 < n && chars[i + 1] == '\'' {
                        s.push('\'');
                        i += 2;
                    } else {
                        i += 1;
                        closed = true;
                        break;
                    }
                } else {
                    s.push(chars[i]);
                    i += 1;
                }
            }
            if !closed {
                return Err(String::from("Unterminated single-quoted string"));
            }
            let raw: String = chars[start..i].iter().collect();
            tokens.push(Token {
                kind: TokenKind::SingleStr(s),
                raw,
                space_before,
            });
            continue;
        }

        // Double-quoted string (keep raw inner text for runtime interpolation)
        if ch == '"' {
            let start = i;
            i += 1;
            let mut s = String::new();
            let mut closed = false;
            while i < n {
                if chars[i] == '`' && i + 1 < n {
                    s.push('`');
                    s.push(chars[i + 1]);
                    i += 2;
                } else if chars[i] == '$' && i + 1 < n && chars[i + 1] == '(' {
                    // Balanced $( ... ) inside double-quoted string
                    s.push('$');
                    s.push('(');
                    i += 2;
                    let mut depth = 1usize;
                    let mut in_sq = false;
                    let mut in_dq = false;
                    while i < n && depth > 0 {
                        let c = chars[i];
                        if c == '\'' && !in_dq {
                            in_sq = !in_sq;
                        } else if c == '"' && !in_sq {
                            in_dq = !in_dq;
                        } else if !in_sq && !in_dq {
                            if c == '(' {
                                depth += 1;
                            } else if c == ')' {
                                depth -= 1;
                            }
                        }
                        s.push(c);
                        i += 1;
                    }
                } else if chars[i] == '"' {
                    i += 1;
                    closed = true;
                    break;
                } else {
                    s.push(chars[i]);
                    i += 1;
                }
            }
            if !closed {
                return Err(String::from("Unterminated double-quoted string"));
            }
            let raw: String = chars[start..i].iter().collect();
            tokens.push(Token {
                kind: TokenKind::DoubleStr(s),
                raw,
                space_before,
            });
            continue;
        }

        // $( or $variable
        if ch == '$' {
            if i + 1 < n && chars[i + 1] == '(' {
                tokens.push(Token {
                    kind: TokenKind::DollarLParen,
                    raw: String::from("$("),
                    space_before,
                });
                i += 2;
                continue;
            }
            if i + 1 < n && chars[i + 1] == '{' {
                let start = i;
                i += 2;
                let mut name = String::new();
                while i < n && chars[i] != '}' {
                    name.push(chars[i]);
                    i += 1;
                }
                if i < n && chars[i] == '}' {
                    i += 1;
                }
                let raw: String = chars[start..i].iter().collect();
                tokens.push(Token {
                    kind: TokenKind::Var(name),
                    raw,
                    space_before,
                });
                continue;
            }
            if i + 1 < n && chars[i + 1] == '?' {
                tokens.push(Token {
                    kind: TokenKind::Var(String::from("?")),
                    raw: String::from("$?"),
                    space_before,
                });
                i += 2;
                continue;
            }
            let start = i;
            i += 1;
            let mut name = String::new();
            while i < n && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == ':')
            {
                name.push(chars[i]);
                i += 1;
            }
            if name.is_empty() {
                tokens.push(Token {
                    kind: TokenKind::Ident(String::from("$")),
                    raw: String::from("$"),
                    space_before,
                });
            } else {
                let raw: String = chars[start..i].iter().collect();
                tokens.push(Token {
                    kind: TokenKind::Var(name),
                    raw,
                    space_before,
                });
            }
            continue;
        }

        // @( or @{
        if ch == '@' && i + 1 < n && chars[i + 1] == '(' {
            tokens.push(Token {
                kind: TokenKind::AtLParen,
                raw: String::from("@("),
                space_before,
            });
            i += 2;
            continue;
        }
        if ch == '@' && i + 1 < n && chars[i + 1] == '{' {
            tokens.push(Token {
                kind: TokenKind::AtLBrace,
                raw: String::from("@{"),
                space_before,
            });
            i += 2;
            continue;
        }

        // Type literal [TypeName] when followed by :: or when NOT immediately indexing a value
        if ch == '[' {
            let prev_is_value = tokens.last().map_or(false, |t| {
                !space_before
                    && matches!(
                        t.kind,
                        TokenKind::Var(_)
                            | TokenKind::RParen
                            | TokenKind::RBracket
                            | TokenKind::Ident(_)
                            | TokenKind::SingleStr(_)
                            | TokenKind::DoubleStr(_)
                    )
            });
            if !prev_is_value {
                if let Some((type_name, end_idx)) = try_lex_type_literal(&chars, i) {
                    let raw: String = chars[i..end_idx].iter().collect();
                    tokens.push(Token {
                        kind: TokenKind::TypeLiteral(type_name),
                        raw,
                        space_before,
                    });
                    i = end_idx;
                    continue;
                }
            }
            tokens.push(Token {
                kind: TokenKind::LBracket,
                raw: String::from("["),
                space_before,
            });
            i += 1;
            continue;
        }

        // Two-character operators
        if i + 1 < n {
            let two = (ch, chars[i + 1]);
            let matched = match two {
                ('.', '.') => Some((TokenKind::DotDot, "..")),
                (':', ':') => Some((TokenKind::ColonColon, "::")),
                ('+', '+') => Some((TokenKind::PlusPlus, "++")),
                ('-', '-') => Some((TokenKind::MinusMinus, "--")),
                ('+', '=') => Some((TokenKind::PlusEq, "+=")),
                ('-', '=') => Some((TokenKind::MinusEq, "-=")),
                ('*', '=') => Some((TokenKind::StarEq, "*=")),
                ('/', '=') => Some((TokenKind::SlashEq, "/=")),
                ('%', '=') => Some((TokenKind::PercentEq, "%=")),
                ('>', '>') => Some((TokenKind::GtGt, ">>")),
                _ => None,
            };
            if let Some((kind, raw)) = matched {
                tokens.push(Token {
                    kind,
                    raw: raw.to_string(),
                    space_before,
                });
                i += 2;
                continue;
            }
        }

        // Single-character punctuation
        let single = match ch {
            '(' => Some((TokenKind::LParen, "(")),
            ')' => Some((TokenKind::RParen, ")")),
            '{' => Some((TokenKind::LBrace, "{")),
            '}' => Some((TokenKind::RBrace, "}")),
            ']' => Some((TokenKind::RBracket, "]")),
            '|' => Some((TokenKind::Pipe, "|")),
            ';' => Some((TokenKind::Semi, ";")),
            ',' => Some((TokenKind::Comma, ",")),
            '+' => Some((TokenKind::Plus, "+")),
            '*' => Some((TokenKind::Star, "*")),
            '/' => Some((TokenKind::Slash, "/")),
            '%' => Some((TokenKind::Percent, "%")),
            '!' => Some((TokenKind::Bang, "!")),
            '=' => Some((TokenKind::Eq, "=")),
            '>' => Some((TokenKind::Gt, ">")),
            _ => None,
        };
        if let Some((kind, raw)) = single {
            // Check if '/' or '*' is actually part of a path/wildcard like `*.txt`
            if ch == '*'
                && i + 1 < n
                && !chars[i + 1].is_whitespace()
                && !matches!(chars[i + 1], ')' | '}' | ']' | ';' | '|' | ',')
                && (space_before || tokens.is_empty())
            {
                // fall through to bareword lexer for `*.txt`
            } else {
                tokens.push(Token {
                    kind,
                    raw: raw.to_string(),
                    space_before,
                });
                i += 1;
                continue;
            }
        }

        // Dot: property access if not `./` or `.\` or `..`
        if ch == '.' {
            if i + 1 < n && (chars[i + 1] == '\\' || chars[i + 1] == '/') {
                // Path like .\foo -> bareword
            } else {
                tokens.push(Token {
                    kind: TokenKind::Dot,
                    raw: String::from("."),
                    space_before,
                });
                i += 1;
                continue;
            }
        }

        // Dash word (-eq, -First, -ForegroundColor) vs Minus operator
        if ch == '-' {
            if i + 1 < n && chars[i + 1].is_ascii_alphabetic() {
                let start = i;
                i += 1;
                while i < n && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == '-')
                {
                    i += 1;
                }
                let raw: String = chars[start..i].iter().collect();
                tokens.push(Token {
                    kind: TokenKind::DashWord(raw.clone()),
                    raw,
                    space_before,
                });
                continue;
            }
            tokens.push(Token {
                kind: TokenKind::Minus,
                raw: String::from("-"),
                space_before,
            });
            i += 1;
            continue;
        }

        // Numbers (decimal, hex 0x..., float)
        if ch.is_ascii_digit() {
            let start = i;
            if ch == '0' && i + 1 < n && (chars[i + 1] == 'x' || chars[i + 1] == 'X') {
                i += 2;
                while i < n && chars[i].is_ascii_hexdigit() {
                    i += 1;
                }
                let raw: String = chars[start..i].iter().collect();
                let v = i64::from_str_radix(&raw[2..], 16).unwrap_or(0);
                tokens.push(Token {
                    kind: TokenKind::Int(v),
                    raw,
                    space_before,
                });
                continue;
            }
            while i < n && chars[i].is_ascii_digit() {
                i += 1;
            }
            let mut is_float = false;
            if i + 1 < n && chars[i] == '.' && chars[i + 1].is_ascii_digit() {
                // Only treat as float if NOT `1..10`
                is_float = true;
                i += 1;
                while i < n && chars[i].is_ascii_digit() {
                    i += 1;
                }
            }
            // Check if immediately followed by path/ident chars (e.g. `10.0.2.15` or `1st`)
            if i < n && (chars[i] == '.' && (i + 1 >= n || chars[i + 1] != '.') || chars[i].is_ascii_alphabetic() || chars[i] == '\\' || chars[i] == ':' || chars[i] == '-') {
                while i < n && !is_word_delim(chars[i]) {
                    i += 1;
                }
                let raw: String = chars[start..i].iter().collect();
                tokens.push(Token {
                    kind: TokenKind::Ident(raw.clone()),
                    raw,
                    space_before,
                });
                continue;
            }
            let raw: String = chars[start..i].iter().collect();
            if is_float {
                let f = raw.parse::<f64>().unwrap_or(0.0);
                tokens.push(Token {
                    kind: TokenKind::Float(f),
                    raw,
                    space_before,
                });
            } else {
                let v = raw.parse::<i64>().unwrap_or(0);
                tokens.push(Token {
                    kind: TokenKind::Int(v),
                    raw,
                    space_before,
                });
            }
            continue;
        }

        // Bareword identifier / cmdlet / path / wildcard
        let start = i;
        while i < n && !is_word_delim(chars[i]) {
            // Stop before `..` range operator or `::`
            if chars[i] == '.' && i + 1 < n && chars[i + 1] == '.' {
                break;
            }
            if chars[i] == ':' && i + 1 < n && chars[i + 1] == ':' {
                break;
            }
            // Stop before `.` when followed by an identifier if previous token was `.` (member chain)
            if chars[i] == '.' {
                let prev_is_dot = tokens
                    .last()
                    .map_or(false, |t| matches!(t.kind, TokenKind::Dot));
                if prev_is_dot {
                    break;
                }
                // If word looks like a path or filename (`C:\foo.txt`, `test.txt`, `*.txt`), keep `.`
                // Otherwise keep `.` inside bareword only if NOT followed by `(` (method call)
                let mut look = i + 1;
                while look < n && (chars[look].is_ascii_alphanumeric() || chars[look] == '_') {
                    look += 1;
                }
                if look < n && chars[look] == '(' {
                    break;
                }
            }
            i += 1;
        }
        if i == start {
            // Fallback single character
            let s = ch.to_string();
            tokens.push(Token {
                kind: TokenKind::Ident(s.clone()),
                raw: s,
                space_before,
            });
            i += 1;
        } else {
            let raw: String = chars[start..i].iter().collect();
            tokens.push(Token {
                kind: TokenKind::Ident(raw.clone()),
                raw,
                space_before,
            });
        }
    }

    tokens.push(Token {
        kind: TokenKind::Eof,
        raw: String::new(),
        space_before: false,
    });
    Ok(tokens)
}

fn is_word_delim(c: char) -> bool {
    matches!(
        c,
        ' ' | '\t'
            | '\r'
            | '\n'
            | '('
            | ')'
            | '{'
            | '}'
            | '['
            | ']'
            | '|'
            | ';'
            | ','
            | '='
            | '+'
            | '>'
            | '"'
            | '\''
            | '$'
            | '#'
    )
}

fn try_lex_type_literal(chars: &[char], start: usize) -> Option<(String, usize)> {
    let n = chars.len();
    let mut i = start + 1;
    if i >= n || !chars[i].is_ascii_alphabetic() {
        return None;
    }
    let mut name = String::new();
    while i < n && (chars[i].is_ascii_alphanumeric() || chars[i] == '.' || chars[i] == '_') {
        name.push(chars[i]);
        i += 1;
    }
    // Support array type suffix like [string[]]
    if i + 1 < n && chars[i] == '[' && chars[i + 1] == ']' {
        name.push_str("[]");
        i += 2;
    }
    if i < n && chars[i] == ']' {
        Some((name, i + 1))
    } else {
        None
    }
}

// ============================================================================
// AST & Recursive Descent Parser
// ============================================================================

#[derive(Clone, Debug)]
enum Stmt {
    Pipeline(Pipeline),
    Assign {
        target: AssignTarget,
        op: AssignOp,
        value: Box<Pipeline>,
    },
    If {
        branches: Vec<(Expr, Vec<Stmt>)>,
        else_branch: Option<Vec<Stmt>>,
    },
    For {
        init: Option<Box<Stmt>>,
        cond: Option<Expr>,
        step: Option<Box<Stmt>>,
        body: Vec<Stmt>,
    },
    ForEach {
        var: String,
        iterable: Expr,
        body: Vec<Stmt>,
    },
    While {
        cond: Expr,
        body: Vec<Stmt>,
    },
    DoLoop {
        body: Vec<Stmt>,
        cond: Expr,
        is_until: bool,
    },
    FunctionDef {
        name: String,
        params: Vec<String>,
        body: Vec<Stmt>,
    },
    Return(Option<Box<Pipeline>>),
    Break,
    Continue,
    TryCatch {
        try_body: Vec<Stmt>,
        catch_body: Vec<Stmt>,
        finally_body: Vec<Stmt>,
    },
}

#[derive(Clone, Debug)]
enum AssignTarget {
    Var(String),
    Index(String, Expr),
    Prop(String, String),
}

#[derive(Clone, Copy, Debug)]
enum AssignOp {
    Set,
    Add,
    Sub,
    Mul,
    Div,
    Mod,
}

#[derive(Clone, Debug)]
struct Pipeline {
    stages: Vec<PipelineStage>,
    redirect: Option<(String, bool)>, // (path, append)
}

#[derive(Clone, Debug)]
enum PipelineStage {
    Expr(Expr),
    Command(CommandCall),
}

#[derive(Clone, Debug)]
struct CommandCall {
    name: String,
    args: Vec<CmdArg>,
}

#[derive(Clone, Debug)]
enum CmdArg {
    Named(String, Option<Expr>), // e.g. -First 3 or -Descending
    Positional(Expr),
}

#[derive(Clone, Debug)]
enum Expr {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    DoubleQuoted(String),
    Var(String),
    ArrayLiteral(Vec<Expr>),
    HashtableLiteral(Vec<(String, Expr)>),
    ScriptBlock(Vec<Stmt>),
    SubExpr(Vec<Stmt>),
    Range(Box<Expr>, Box<Expr>),
    Unary(UnaryOp, Box<Expr>),
    Binary(Box<Expr>, BinOp, Box<Expr>),
    MemberAccess(Box<Expr>, String),
    MethodCall(Box<Expr>, String, Vec<Expr>),
    StaticMember(String, String),
    StaticCall(String, String, Vec<Expr>),
    Index(Box<Expr>, Box<Expr>),
    Cast(String, Box<Expr>),
    PostIncDec(String, bool), // (var, is_inc)
    PreIncDec(String, bool),
}

#[derive(Clone, Copy, Debug)]
enum UnaryOp {
    Neg,
    Pos,
    Not,
}

#[derive(Clone, Copy, Debug)]
enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Eq(bool),
    Ne(bool),
    Gt(bool),
    Ge(bool),
    Lt(bool),
    Le(bool),
    Like(bool),
    NotLike(bool),
    Match(bool),
    NotMatch(bool),
    Contains(bool),
    NotContains(bool),
    In(bool),
    NotIn(bool),
    And,
    Or,
    Xor,
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, pos: 0 }
    }

    fn peek(&self) -> &Token {
        self.tokens
            .get(self.pos)
            .unwrap_or_else(|| self.tokens.last().expect("tokens has Eof"))
    }

    fn peek_at(&self, offset: usize) -> &Token {
        self.tokens
            .get(self.pos + offset)
            .unwrap_or_else(|| self.tokens.last().expect("tokens has Eof"))
    }

    fn advance(&mut self) -> Token {
        let tok = self.peek().clone();
        if !matches!(tok.kind, TokenKind::Eof) {
            self.pos += 1;
        }
        tok
    }

    fn skip_seps(&mut self) {
        while matches!(self.peek().kind, TokenKind::Newline | TokenKind::Semi) {
            self.advance();
        }
    }

    fn skip_newlines(&mut self) {
        while matches!(self.peek().kind, TokenKind::Newline) {
            self.advance();
        }
    }

    fn expect(&mut self, expected: &TokenKind) -> Result<(), String> {
        if &self.peek().kind == expected {
            self.advance();
            Ok(())
        } else {
            Err(format!(
                "Expected {:?}, found '{}'",
                expected,
                self.peek().raw
            ))
        }
    }

    fn parse_script(&mut self) -> Result<Vec<Stmt>, String> {
        let mut stmts = Vec::new();
        self.skip_seps();
        while !matches!(self.peek().kind, TokenKind::Eof | TokenKind::RBrace) {
            stmts.push(self.parse_stmt()?);
            self.skip_seps();
        }
        Ok(stmts)
    }

    fn parse_block(&mut self) -> Result<Vec<Stmt>, String> {
        self.skip_newlines();
        self.expect(&TokenKind::LBrace)?;
        let stmts = self.parse_script()?;
        self.expect(&TokenKind::RBrace)?;
        Ok(stmts)
    }

    fn parse_stmt(&mut self) -> Result<Stmt, String> {
        self.skip_newlines();
        if let TokenKind::Ident(word) = &self.peek().kind {
            let lower = word.to_ascii_lowercase();
            match lower.as_str() {
                "if" => return self.parse_if(),
                "for" => return self.parse_for(),
                "foreach" => {
                    // `foreach ($x in $list) { ... }` is a loop; `foreach { ... }` is ForEach-Object alias!
                    if matches!(self.peek_at(1).kind, TokenKind::LParen) {
                        return self.parse_foreach();
                    }
                }
                "while" => return self.parse_while(),
                "do" => return self.parse_do(),
                "function" => return self.parse_function(),
                "return" => {
                    self.advance();
                    if matches!(
                        self.peek().kind,
                        TokenKind::Newline | TokenKind::Semi | TokenKind::RBrace | TokenKind::Eof
                    ) {
                        return Ok(Stmt::Return(None));
                    }
                    let pipe = self.parse_pipeline()?;
                    return Ok(Stmt::Return(Some(Box::new(pipe))));
                }
                "break" => {
                    self.advance();
                    return Ok(Stmt::Break);
                }
                "continue" => {
                    self.advance();
                    return Ok(Stmt::Continue);
                }
                "try" => return self.parse_try_catch(),
                _ => {}
            }
        }

        // Check for assignment: `$var = ...`, `$var += ...`, `$var[idx] = ...`, `$var.Prop = ...`
        if let Some(assign) = self.try_parse_assignment()? {
            return Ok(assign);
        }

        let pipe = self.parse_pipeline()?;
        Ok(Stmt::Pipeline(pipe))
    }

    fn try_parse_assignment(&mut self) -> Result<Option<Stmt>, String> {
        let save = self.pos;
        if let TokenKind::Var(vname) = &self.peek().kind {
            let vname = vname.clone();
            self.advance();
            let target = if matches!(self.peek().kind, TokenKind::LBracket) {
                self.advance();
                let idx_expr = self.parse_expr()?;
                if !matches!(self.peek().kind, TokenKind::RBracket) {
                    self.pos = save;
                    return Ok(None);
                }
                self.advance();
                AssignTarget::Index(vname, idx_expr)
            } else if matches!(self.peek().kind, TokenKind::Dot) {
                self.advance();
                if let TokenKind::Ident(prop) = &self.peek().kind {
                    let prop = prop.clone();
                    self.advance();
                    AssignTarget::Prop(vname, prop)
                } else {
                    self.pos = save;
                    return Ok(None);
                }
            } else {
                AssignTarget::Var(vname)
            };

            let op = match self.peek().kind {
                TokenKind::Eq => Some(AssignOp::Set),
                TokenKind::PlusEq => Some(AssignOp::Add),
                TokenKind::MinusEq => Some(AssignOp::Sub),
                TokenKind::StarEq => Some(AssignOp::Mul),
                TokenKind::SlashEq => Some(AssignOp::Div),
                TokenKind::PercentEq => Some(AssignOp::Mod),
                _ => None,
            };
            if let Some(op) = op {
                self.advance();
                self.skip_newlines();
                let value = self.parse_pipeline()?;
                return Ok(Some(Stmt::Assign {
                    target,
                    op,
                    value: Box::new(value),
                }));
            }
        }
        self.pos = save;
        Ok(None)
    }

    fn parse_if(&mut self) -> Result<Stmt, String> {
        self.advance(); // 'if'
        let mut branches = Vec::new();
        self.expect(&TokenKind::LParen)?;
        let cond = self.parse_expr()?;
        self.expect(&TokenKind::RParen)?;
        let body = self.parse_block()?;
        branches.push((cond, body));

        let mut else_branch = None;
        loop {
            let save = self.pos;
            self.skip_newlines();
            if let TokenKind::Ident(w) = &self.peek().kind {
                if w.eq_ignore_ascii_case("elseif") {
                    self.advance();
                    self.expect(&TokenKind::LParen)?;
                    let c = self.parse_expr()?;
                    self.expect(&TokenKind::RParen)?;
                    let b = self.parse_block()?;
                    branches.push((c, b));
                    continue;
                }
                if w.eq_ignore_ascii_case("else") {
                    self.advance();
                    let b = self.parse_block()?;
                    else_branch = Some(b);
                    break;
                }
            }
            self.pos = save;
            break;
        }
        Ok(Stmt::If {
            branches,
            else_branch,
        })
    }

    fn parse_for(&mut self) -> Result<Stmt, String> {
        self.advance(); // 'for'
        self.expect(&TokenKind::LParen)?;
        let init = if matches!(self.peek().kind, TokenKind::Semi) {
            None
        } else {
            Some(Box::new(self.parse_stmt()?))
        };
        self.expect(&TokenKind::Semi)?;
        let cond = if matches!(self.peek().kind, TokenKind::Semi) {
            None
        } else {
            Some(self.parse_expr()?)
        };
        self.expect(&TokenKind::Semi)?;
        let step = if matches!(self.peek().kind, TokenKind::RParen) {
            None
        } else {
            Some(Box::new(self.parse_stmt()?))
        };
        self.expect(&TokenKind::RParen)?;
        let body = self.parse_block()?;
        Ok(Stmt::For {
            init,
            cond,
            step,
            body,
        })
    }

    fn parse_foreach(&mut self) -> Result<Stmt, String> {
        self.advance(); // 'foreach'
        self.expect(&TokenKind::LParen)?;
        let var = match self.advance().kind {
            TokenKind::Var(v) => v,
            other => return Err(format!("Expected loop variable in foreach, got {:?}", other)),
        };
        match self.advance().kind {
            TokenKind::Ident(w) if w.eq_ignore_ascii_case("in") => {}
            other => return Err(format!("Expected 'in' in foreach, got {:?}", other)),
        }
        let iterable = self.parse_expr()?;
        self.expect(&TokenKind::RParen)?;
        let body = self.parse_block()?;
        Ok(Stmt::ForEach {
            var,
            iterable,
            body,
        })
    }

    fn parse_while(&mut self) -> Result<Stmt, String> {
        self.advance(); // 'while'
        self.expect(&TokenKind::LParen)?;
        let cond = self.parse_expr()?;
        self.expect(&TokenKind::RParen)?;
        let body = self.parse_block()?;
        Ok(Stmt::While { cond, body })
    }

    fn parse_do(&mut self) -> Result<Stmt, String> {
        self.advance(); // 'do'
        let body = self.parse_block()?;
        self.skip_newlines();
        let is_until = match &self.peek().kind {
            TokenKind::Ident(w) if w.eq_ignore_ascii_case("while") => {
                self.advance();
                false
            }
            TokenKind::Ident(w) if w.eq_ignore_ascii_case("until") => {
                self.advance();
                true
            }
            _ => return Err(String::from("Expected 'while' or 'until' after do block")),
        };
        self.expect(&TokenKind::LParen)?;
        let cond = self.parse_expr()?;
        self.expect(&TokenKind::RParen)?;
        Ok(Stmt::DoLoop {
            body,
            cond,
            is_until,
        })
    }

    fn parse_function(&mut self) -> Result<Stmt, String> {
        self.advance(); // 'function'
        let name = match self.advance().kind {
            TokenKind::Ident(n) => n,
            other => return Err(format!("Expected function name, got {:?}", other)),
        };
        let mut params = Vec::new();
        if matches!(self.peek().kind, TokenKind::LParen) {
            self.advance();
            while !matches!(self.peek().kind, TokenKind::RParen | TokenKind::Eof) {
                // Optional type annotation like [int]$x
                if matches!(self.peek().kind, TokenKind::TypeLiteral(_)) {
                    self.advance();
                }
                if let TokenKind::Var(p) = self.advance().kind {
                    params.push(p);
                }
                if matches!(self.peek().kind, TokenKind::Comma) {
                    self.advance();
                }
            }
            self.expect(&TokenKind::RParen)?;
        }
        let mut body = self.parse_block()?;
        // Also support `param($a, $b)` as first statement inside function body
        if params.is_empty() && !body.is_empty() {
            if let Some(extracted) = try_extract_param_block(&body[0]) {
                params = extracted;
                body.remove(0);
            }
        }
        Ok(Stmt::FunctionDef { name, params, body })
    }

    fn parse_try_catch(&mut self) -> Result<Stmt, String> {
        self.advance(); // 'try'
        let try_body = self.parse_block()?;
        let mut catch_body = Vec::new();
        let mut finally_body = Vec::new();
        let save = self.pos;
        self.skip_newlines();
        if let TokenKind::Ident(w) = &self.peek().kind {
            if w.eq_ignore_ascii_case("catch") {
                self.advance();
                while matches!(self.peek().kind, TokenKind::TypeLiteral(_)) {
                    self.advance();
                    if matches!(self.peek().kind, TokenKind::Comma) {
                        self.advance();
                    }
                }
                catch_body = self.parse_block()?;
            } else {
                self.pos = save;
            }
        } else {
            self.pos = save;
        }
        let save2 = self.pos;
        self.skip_newlines();
        if let TokenKind::Ident(w) = &self.peek().kind {
            if w.eq_ignore_ascii_case("finally") {
                self.advance();
                finally_body = self.parse_block()?;
            } else {
                self.pos = save2;
            }
        } else {
            self.pos = save2;
        }
        Ok(Stmt::TryCatch {
            try_body,
            catch_body,
            finally_body,
        })
    }

    fn starts_expression_mode(&self) -> bool {
        match &self.peek().kind {
            TokenKind::Int(_)
            | TokenKind::Float(_)
            | TokenKind::SingleStr(_)
            | TokenKind::DoubleStr(_)
            | TokenKind::Var(_)
            | TokenKind::LParen
            | TokenKind::AtLParen
            | TokenKind::AtLBrace
            | TokenKind::DollarLParen
            | TokenKind::TypeLiteral(_)
            | TokenKind::Bang
            | TokenKind::Plus
            | TokenKind::Minus
            | TokenKind::PlusPlus
            | TokenKind::MinusMinus
            | TokenKind::LBrace => true,
            TokenKind::DashWord(w) if w.eq_ignore_ascii_case("-not") => true,
            _ => false,
        }
    }

    fn parse_pipeline(&mut self) -> Result<Pipeline, String> {
        let mut stages = Vec::new();
        if self.starts_expression_mode() {
            let expr = self.parse_expr()?;
            stages.push(PipelineStage::Expr(expr));
        } else {
            let cmd = self.parse_command()?;
            stages.push(PipelineStage::Command(cmd));
        }

        while matches!(self.peek().kind, TokenKind::Pipe) {
            self.advance();
            self.skip_newlines();
            let cmd = self.parse_command()?;
            stages.push(PipelineStage::Command(cmd));
        }

        // Optional output redirection: `> file` or `>> file`
        let redirect = if matches!(self.peek().kind, TokenKind::Gt | TokenKind::GtGt) {
            let append = matches!(self.advance().kind, TokenKind::GtGt);
            let path_expr = self.parse_cmd_arg_expr()?;
            let path = match path_expr {
                Expr::Str(s) | Expr::DoubleQuoted(s) => s,
                _ => String::new(),
            };
            Some((path, append))
        } else {
            None
        };

        Ok(Pipeline { stages, redirect })
    }

    fn parse_command(&mut self) -> Result<CommandCall, String> {
        let name = match &self.peek().kind {
            TokenKind::Ident(s) => {
                let s = s.clone();
                self.advance();
                s
            }
            TokenKind::Percent => {
                self.advance();
                String::from("%")
            }
            TokenKind::SingleStr(s) | TokenKind::DoubleStr(s) => {
                let s = s.clone();
                self.advance();
                s
            }
            _ => {
                return Err(format!(
                    "Expected command name, found '{}'",
                    self.peek().raw
                ))
            }
        };

        let mut args = Vec::new();
        while !matches!(
            self.peek().kind,
            TokenKind::Pipe
                | TokenKind::Semi
                | TokenKind::Newline
                | TokenKind::RBrace
                | TokenKind::RParen
                | TokenKind::Gt
                | TokenKind::GtGt
                | TokenKind::Eof
        ) {
            if let TokenKind::DashWord(flag) = &self.peek().kind {
                let flag_name = flag[1..].to_string();
                // Check if this is a comparison operator in simplified Where-Object syntax
                // e.g. `Where-Object WorkingSetMB -gt 10`
                let is_where_op = matches!(
                    flag_name.to_ascii_lowercase().as_str(),
                    "eq" | "ne"
                        | "gt"
                        | "ge"
                        | "lt"
                        | "le"
                        | "like"
                        | "notlike"
                        | "match"
                        | "notmatch"
                        | "contains"
                        | "in"
                );
                self.advance();
                if is_where_op && !args.is_empty() {
                    args.push(CmdArg::Named(flag_name, None));
                    continue;
                }
                // Check if followed by a value (not another flag, terminator, or pipe)
                let has_val = !matches!(
                    self.peek().kind,
                    TokenKind::DashWord(_)
                        | TokenKind::Pipe
                        | TokenKind::Semi
                        | TokenKind::Newline
                        | TokenKind::RBrace
                        | TokenKind::RParen
                        | TokenKind::Gt
                        | TokenKind::GtGt
                        | TokenKind::Eof
                );
                // Known switch parameters that do NOT consume a following positional arg
                let is_switch = is_known_switch_param(&name, &flag_name);
                if has_val && !is_switch {
                    let val = self.parse_cmd_arg_expr()?;
                    args.push(CmdArg::Named(flag_name, Some(val)));
                } else {
                    args.push(CmdArg::Named(flag_name, None));
                }
            } else {
                let expr = self.parse_cmd_arg_expr()?;
                // Handle comma-separated list in command argument position (e.g. `Select-Object Name, CPU`)
                if matches!(self.peek().kind, TokenKind::Comma) {
                    let mut items = vec![expr];
                    while matches!(self.peek().kind, TokenKind::Comma) {
                        self.advance();
                        items.push(self.parse_cmd_arg_expr()?);
                    }
                    args.push(CmdArg::Positional(Expr::ArrayLiteral(items)));
                } else {
                    args.push(CmdArg::Positional(expr));
                }
            }
        }

        Ok(CommandCall { name, args })
    }

    fn parse_cmd_arg_expr(&mut self) -> Result<Expr, String> {
        match &self.peek().kind {
            TokenKind::LBrace => {
                let stmts = self.parse_block()?;
                Ok(Expr::ScriptBlock(stmts))
            }
            TokenKind::SingleStr(s) => {
                let s = s.clone();
                self.advance();
                Ok(Expr::Str(s))
            }
            TokenKind::DoubleStr(s) => {
                let s = s.clone();
                self.advance();
                Ok(Expr::DoubleQuoted(s))
            }
            TokenKind::Int(_)
            | TokenKind::Float(_)
            | TokenKind::Var(_)
            | TokenKind::LParen
            | TokenKind::AtLParen
            | TokenKind::AtLBrace
            | TokenKind::DollarLParen
            | TokenKind::TypeLiteral(_) => self.parse_primary_and_postfix(),
            TokenKind::Minus => {
                self.advance();
                let inner = self.parse_primary_and_postfix()?;
                Ok(Expr::Unary(UnaryOp::Neg, Box::new(inner)))
            }
            TokenKind::Ident(s) => {
                let mut text = s.clone();
                self.advance();
                // Rejoin adjacent non-space path/glob fragments like `C:\foo` + `*.txt`
                while !self.peek().space_before {
                    match &self.peek().kind {
                        TokenKind::Ident(r)
                        | TokenKind::DashWord(r)
                        | TokenKind::SingleStr(r)
                        | TokenKind::DoubleStr(r) => {
                            text.push_str(r);
                            self.advance();
                        }
                        TokenKind::Dot => {
                            text.push('.');
                            self.advance();
                        }
                        TokenKind::Star => {
                            text.push('*');
                            self.advance();
                        }
                        TokenKind::Slash => {
                            text.push('/');
                            self.advance();
                        }
                        TokenKind::Int(n) => {
                            text.push_str(&format!("{}", n));
                            self.advance();
                        }
                        _ => break,
                    }
                }
                Ok(Expr::Str(text))
            }
            _ => {
                let tok = self.advance();
                Ok(Expr::Str(tok.raw))
            }
        }
    }

    // ---- Expression precedence climbing ----

    fn parse_expr(&mut self) -> Result<Expr, String> {
        let first = self.parse_logical_or()?;
        if matches!(self.peek().kind, TokenKind::Comma) {
            let mut items = vec![first];
            while matches!(self.peek().kind, TokenKind::Comma) {
                self.advance();
                self.skip_newlines();
                items.push(self.parse_logical_or()?);
            }
            Ok(Expr::ArrayLiteral(items))
        } else {
            Ok(first)
        }
    }

    fn parse_logical_or(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_logical_and()?;
        while let TokenKind::DashWord(w) = &self.peek().kind {
            let op = match w.to_ascii_lowercase().as_str() {
                "-or" => BinOp::Or,
                "-xor" => BinOp::Xor,
                _ => break,
            };
            self.advance();
            let right = self.parse_logical_and()?;
            left = Expr::Binary(Box::new(left), op, Box::new(right));
        }
        Ok(left)
    }

    fn parse_logical_and(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_comparison()?;
        while let TokenKind::DashWord(w) = &self.peek().kind {
            if w.eq_ignore_ascii_case("-and") {
                self.advance();
                let right = self.parse_comparison()?;
                left = Expr::Binary(Box::new(left), BinOp::And, Box::new(right));
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_comparison(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_additive()?;
        while let TokenKind::DashWord(w) = &self.peek().kind {
            let op = match w.to_ascii_lowercase().as_str() {
                "-eq" | "-ieq" => BinOp::Eq(false),
                "-ceq" => BinOp::Eq(true),
                "-ne" | "-ine" => BinOp::Ne(false),
                "-cne" => BinOp::Ne(true),
                "-gt" | "-igt" => BinOp::Gt(false),
                "-cgt" => BinOp::Gt(true),
                "-ge" | "-ige" => BinOp::Ge(false),
                "-cge" => BinOp::Ge(true),
                "-lt" | "-ilt" => BinOp::Lt(false),
                "-clt" => BinOp::Lt(true),
                "-le" | "-ile" => BinOp::Le(false),
                "-cle" => BinOp::Le(true),
                "-like" | "-ilike" => BinOp::Like(false),
                "-clike" => BinOp::Like(true),
                "-notlike" | "-inotlike" => BinOp::NotLike(false),
                "-cnotlike" => BinOp::NotLike(true),
                "-match" | "-imatch" => BinOp::Match(false),
                "-cmatch" => BinOp::Match(true),
                "-notmatch" | "-inotmatch" => BinOp::NotMatch(false),
                "-cnotmatch" => BinOp::NotMatch(true),
                "-contains" | "-icontains" => BinOp::Contains(false),
                "-ccontains" => BinOp::Contains(true),
                "-notcontains" | "-inotcontains" => BinOp::NotContains(false),
                "-cnotcontains" => BinOp::NotContains(true),
                "-in" | "-iin" => BinOp::In(false),
                "-cin" => BinOp::In(true),
                "-notin" | "-inotin" => BinOp::NotIn(false),
                "-cnotin" => BinOp::NotIn(true),
                _ => break,
            };
            self.advance();
            let right = self.parse_additive()?;
            left = Expr::Binary(Box::new(left), op, Box::new(right));
        }
        Ok(left)
    }

    fn parse_additive(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_multiplicative()?;
        loop {
            let op = match self.peek().kind {
                TokenKind::Plus => BinOp::Add,
                TokenKind::Minus => BinOp::Sub,
                _ => break,
            };
            self.advance();
            let right = self.parse_multiplicative()?;
            left = Expr::Binary(Box::new(left), op, Box::new(right));
        }
        Ok(left)
    }

    fn parse_multiplicative(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_unary()?;
        loop {
            let op = match self.peek().kind {
                TokenKind::Star => BinOp::Mul,
                TokenKind::Slash => BinOp::Div,
                TokenKind::Percent => BinOp::Mod,
                _ => break,
            };
            self.advance();
            let right = self.parse_unary()?;
            left = Expr::Binary(Box::new(left), op, Box::new(right));
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<Expr, String> {
        match &self.peek().kind {
            TokenKind::Bang => {
                self.advance();
                Ok(Expr::Unary(UnaryOp::Not, Box::new(self.parse_unary()?)))
            }
            TokenKind::DashWord(w) if w.eq_ignore_ascii_case("-not") => {
                self.advance();
                Ok(Expr::Unary(UnaryOp::Not, Box::new(self.parse_unary()?)))
            }
            TokenKind::Minus => {
                self.advance();
                Ok(Expr::Unary(UnaryOp::Neg, Box::new(self.parse_unary()?)))
            }
            TokenKind::Plus => {
                self.advance();
                Ok(Expr::Unary(UnaryOp::Pos, Box::new(self.parse_unary()?)))
            }
            TokenKind::PlusPlus => {
                self.advance();
                if let TokenKind::Var(v) = self.advance().kind {
                    Ok(Expr::PreIncDec(v, true))
                } else {
                    Err(String::from("Expected variable after ++"))
                }
            }
            TokenKind::MinusMinus => {
                self.advance();
                if let TokenKind::Var(v) = self.advance().kind {
                    Ok(Expr::PreIncDec(v, false))
                } else {
                    Err(String::from("Expected variable after --"))
                }
            }
            _ => self.parse_range(),
        }
    }

    fn parse_range(&mut self) -> Result<Expr, String> {
        let left = self.parse_primary_and_postfix()?;
        if matches!(self.peek().kind, TokenKind::DotDot) {
            self.advance();
            let right = self.parse_primary_and_postfix()?;
            Ok(Expr::Range(Box::new(left), Box::new(right)))
        } else {
            Ok(left)
        }
    }

    fn parse_primary_and_postfix(&mut self) -> Result<Expr, String> {
        let mut expr = self.parse_primary()?;
        loop {
            match self.peek().kind {
                TokenKind::Dot => {
                    self.advance();
                    let member = match self.advance().kind {
                        TokenKind::Ident(m) => m,
                        other => {
                            return Err(format!("Expected member name after '.', got {:?}", other))
                        }
                    };
                    if matches!(self.peek().kind, TokenKind::LParen) && !self.peek().space_before {
                        let args = self.parse_arg_list()?;
                        expr = Expr::MethodCall(Box::new(expr), member, args);
                    } else {
                        expr = Expr::MemberAccess(Box::new(expr), member);
                    }
                }
                TokenKind::LBracket if !self.peek().space_before => {
                    self.advance();
                    let idx = self.parse_expr()?;
                    self.expect(&TokenKind::RBracket)?;
                    expr = Expr::Index(Box::new(expr), Box::new(idx));
                }
                TokenKind::PlusPlus if !self.peek().space_before => {
                    if let Expr::Var(v) = expr {
                        self.advance();
                        expr = Expr::PostIncDec(v, true);
                    } else {
                        break;
                    }
                }
                TokenKind::MinusMinus if !self.peek().space_before => {
                    if let Expr::Var(v) = expr {
                        self.advance();
                        expr = Expr::PostIncDec(v, false);
                    } else {
                        break;
                    }
                }
                _ => break,
            }
        }
        Ok(expr)
    }

    fn parse_arg_list(&mut self) -> Result<Vec<Expr>, String> {
        self.expect(&TokenKind::LParen)?;
        let mut args = Vec::new();
        self.skip_newlines();
        if !matches!(self.peek().kind, TokenKind::RParen) {
            loop {
                self.skip_newlines();
                // Parse single argument without consuming top-level comma as array literal
                args.push(self.parse_logical_or()?);
                self.skip_newlines();
                if matches!(self.peek().kind, TokenKind::Comma) {
                    self.advance();
                } else {
                    break;
                }
            }
        }
        self.expect(&TokenKind::RParen)?;
        Ok(args)
    }

    fn parse_primary(&mut self) -> Result<Expr, String> {
        let tok = self.peek().clone();
        match tok.kind {
            TokenKind::Int(n) => {
                self.advance();
                Ok(Expr::Int(n))
            }
            TokenKind::Float(f) => {
                self.advance();
                Ok(Expr::Float(f))
            }
            TokenKind::SingleStr(s) => {
                self.advance();
                Ok(Expr::Str(s))
            }
            TokenKind::DoubleStr(s) => {
                self.advance();
                Ok(Expr::DoubleQuoted(s))
            }
            TokenKind::Var(v) => {
                self.advance();
                if v.eq_ignore_ascii_case("true") {
                    Ok(Expr::Bool(true))
                } else if v.eq_ignore_ascii_case("false") {
                    Ok(Expr::Bool(false))
                } else if v.eq_ignore_ascii_case("null") {
                    Ok(Expr::Null)
                } else {
                    Ok(Expr::Var(v))
                }
            }
            TokenKind::TypeLiteral(tname) => {
                self.advance();
                if matches!(self.peek().kind, TokenKind::ColonColon) {
                    self.advance();
                    let member = match self.advance().kind {
                        TokenKind::Ident(m) => m,
                        other => {
                            return Err(format!(
                                "Expected static member name after '::', got {:?}",
                                other
                            ))
                        }
                    };
                    if matches!(self.peek().kind, TokenKind::LParen) && !self.peek().space_before {
                        let args = self.parse_arg_list()?;
                        Ok(Expr::StaticCall(tname, member, args))
                    } else {
                        Ok(Expr::StaticMember(tname, member))
                    }
                } else {
                    // Type cast: `[int]"42"`
                    let inner = self.parse_unary()?;
                    Ok(Expr::Cast(tname, Box::new(inner)))
                }
            }
            TokenKind::LParen => {
                self.advance();
                self.skip_newlines();
                let stmts = self.parse_paren_inner()?;
                self.expect(&TokenKind::RParen)?;
                if stmts.len() == 1 {
                    if let Stmt::Pipeline(p) = &stmts[0] {
                        if p.stages.len() == 1 && p.redirect.is_none() {
                            if let PipelineStage::Expr(e) = &p.stages[0] {
                                return Ok(e.clone());
                            }
                        }
                    }
                }
                Ok(Expr::SubExpr(stmts))
            }
            TokenKind::DollarLParen => {
                self.advance();
                let stmts = self.parse_paren_inner()?;
                self.expect(&TokenKind::RParen)?;
                Ok(Expr::SubExpr(stmts))
            }
            TokenKind::AtLParen => {
                self.advance();
                self.skip_newlines();
                if matches!(self.peek().kind, TokenKind::RParen) {
                    self.advance();
                    return Ok(Expr::ArrayLiteral(Vec::new()));
                }
                let stmts = self.parse_paren_inner()?;
                self.expect(&TokenKind::RParen)?;
                // Wrap as SubExpr coerced to array during eval
                Ok(Expr::Cast(
                    String::from("array"),
                    Box::new(Expr::SubExpr(stmts)),
                ))
            }
            TokenKind::AtLBrace => {
                self.advance();
                let mut pairs = Vec::new();
                self.skip_seps();
                while !matches!(self.peek().kind, TokenKind::RBrace | TokenKind::Eof) {
                    let key = match self.advance().kind {
                        TokenKind::Ident(k) | TokenKind::SingleStr(k) | TokenKind::DoubleStr(k) => {
                            k
                        }
                        TokenKind::Int(n) => format!("{}", n),
                        other => {
                            return Err(format!("Expected hashtable key, got {:?}", other))
                        }
                    };
                    self.expect(&TokenKind::Eq)?;
                    self.skip_newlines();
                    let val = self.parse_expr()?;
                    pairs.push((key, val));
                    self.skip_seps();
                }
                self.expect(&TokenKind::RBrace)?;
                Ok(Expr::HashtableLiteral(pairs))
            }
            TokenKind::LBrace => {
                let stmts = self.parse_block()?;
                Ok(Expr::ScriptBlock(stmts))
            }
            TokenKind::Ident(s) => {
                self.advance();
                Ok(Expr::Str(s))
            }
            other => Err(format!(
                "Unexpected token '{}' ({:?}) in expression",
                tok.raw, other
            )),
        }
    }

    fn parse_paren_inner(&mut self) -> Result<Vec<Stmt>, String> {
        let mut stmts = Vec::new();
        self.skip_seps();
        while !matches!(self.peek().kind, TokenKind::RParen | TokenKind::Eof) {
            stmts.push(self.parse_stmt()?);
            self.skip_seps();
        }
        Ok(stmts)
    }
}

fn try_extract_param_block(stmt: &Stmt) -> Option<Vec<String>> {
    if let Stmt::Pipeline(p) = stmt {
        if let Some(PipelineStage::Command(cmd)) = p.stages.first() {
            if cmd.name.eq_ignore_ascii_case("param") {
                let mut vars = Vec::new();
                for arg in &cmd.args {
                    if let CmdArg::Positional(expr) = arg {
                        collect_param_vars(expr, &mut vars);
                    }
                }
                if !vars.is_empty() {
                    return Some(vars);
                }
            }
        }
    }
    None
}

fn collect_param_vars(expr: &Expr, out: &mut Vec<String>) {
    match expr {
        Expr::Var(v) => out.push(v.clone()),
        Expr::ArrayLiteral(items) => {
            for item in items {
                collect_param_vars(item, out);
            }
        }
        Expr::SubExpr(stmts) => {
            for s in stmts {
                if let Stmt::Pipeline(p) = s {
                    for st in &p.stages {
                        if let PipelineStage::Expr(e) = st {
                            collect_param_vars(e, out);
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

fn is_known_switch_param(cmd_name: &str, flag: &str) -> bool {
    let f = flag.to_ascii_lowercase();
    let c = cmd_name.to_ascii_lowercase();
    match f.as_str() {
        "descending" | "unique" | "autosize" | "hidetableheaders" | "compress"
        | "notypeinformation" | "nonewline" | "recurse" | "force" | "file" | "directory"
        | "raw" | "sum" | "average" | "minimum" | "maximum" | "line" | "word" | "character"
        | "noelement" | "stream" | "quiet" | "simplematch" | "casesensitive" | "notmatch"
        | "valueonly" | "passthru" | "parent" | "leaf" | "qualifier" | "noqualifier" => true,
        _ if c == "sort-object" || c == "sort" => f == "desc",
        _ => false,
    }
}

// ============================================================================
// PowerShellEngine Runtime State & Evaluator
// ============================================================================

#[derive(Clone, Debug)]
struct UserFunction {
    params: Vec<String>,
    body: Vec<Stmt>,
}

enum FlowSignal {
    None,
    Return(Vec<PsValue>),
    Break,
    Continue,
}

struct ExecCtx {
    spans: Vec<PsOutputSpan>,
    clear_screen: bool,
    should_exit: bool,
    exit_code: i32,
    depth: usize,
}

impl ExecCtx {
    fn new() -> Self {
        Self {
            spans: Vec::new(),
            clear_screen: false,
            should_exit: false,
            exit_code: 0,
            depth: 0,
        }
    }

    fn emit_error(&mut self, msg: String) {
        self.spans.push(PsOutputSpan {
            text: msg,
            fg: Some(PsColor::Red),
            bg: None,
            is_error: true,
            newline: true,
        });
    }
}

/// Complete PowerShell 5.1/7 interpreter and object pipeline runtime.
pub struct PowerShellEngine {
    pub cwd: String,
    pub home: String,
    pub env: BTreeMap<String, String>,
    vars: Vec<BTreeMap<String, (String, PsValue)>>,
    functions: BTreeMap<String, UserFunction>,
    pub aliases: BTreeMap<String, String>,
    pub processes: Vec<PsProcess>,
    next_pid: u32,
    pub services: Vec<PsService>,
    pub vfs: BTreeMap<String, VfsEntry>,
    pub registry: BTreeMap<String, RegKey>,
    pub history: Vec<String>,
    pub last_exit_code: i32,
    pub last_success: bool,
    pub errors: Vec<String>,
    rng: PsRng,
    clock_ticks: u64,
}

impl Default for PowerShellEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl PowerShellEngine {
    /// Create a new PowerShell engine populated with realistic Windows VFS,
    /// Registry hives, processes, services, environment variables, and aliases.
    pub fn new() -> Self {
        let home = String::from("C:\\Users\\Administrator");
        let cwd = home.clone();

        let mut env = BTreeMap::new();
        env.insert(String::from("USERNAME"), String::from("Administrator"));
        env.insert(String::from("COMPUTERNAME"), String::from("VIBEDOS-PC"));
        env.insert(String::from("USERDOMAIN"), String::from("VIBEDOS-PC"));
        env.insert(String::from("USERPROFILE"), home.clone());
        env.insert(String::from("HOMEDRIVE"), String::from("C:"));
        env.insert(String::from("HOMEPATH"), String::from("\\Users\\Administrator"));
        env.insert(String::from("SystemRoot"), String::from("C:\\Windows"));
        env.insert(String::from("windir"), String::from("C:\\Windows"));
        env.insert(
            String::from("TEMP"),
            String::from("C:\\Users\\Administrator\\AppData\\Local\\Temp"),
        );
        env.insert(
            String::from("TMP"),
            String::from("C:\\Users\\Administrator\\AppData\\Local\\Temp"),
        );
        env.insert(String::from("OS"), String::from("Windows_NT"));
        env.insert(String::from("PROCESSOR_ARCHITECTURE"), String::from("AMD64"));
        env.insert(String::from("NUMBER_OF_PROCESSORS"), String::from("4"));
        env.insert(
            String::from("PATH"),
            String::from("C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\"),
        );

        let mut aliases = BTreeMap::new();
        let alias_pairs = [
            ("ps", "Get-Process"),
            ("gps", "Get-Process"),
            ("kill", "Stop-Process"),
            ("spps", "Stop-Process"),
            ("start", "Start-Process"),
            ("saps", "Start-Process"),
            ("gsv", "Get-Service"),
            ("sasv", "Start-Service"),
            ("spsv", "Stop-Service"),
            ("ls", "Get-ChildItem"),
            ("dir", "Get-ChildItem"),
            ("gci", "Get-ChildItem"),
            ("cd", "Set-Location"),
            ("sl", "Set-Location"),
            ("chdir", "Set-Location"),
            ("pwd", "Get-Location"),
            ("gl", "Get-Location"),
            ("cat", "Get-Content"),
            ("gc", "Get-Content"),
            ("type", "Get-Content"),
            ("sc", "Set-Content"),
            ("ac", "Add-Content"),
            ("ni", "New-Item"),
            ("mkdir", "New-Item"),
            ("md", "New-Item"),
            ("rm", "Remove-Item"),
            ("del", "Remove-Item"),
            ("ri", "Remove-Item"),
            ("rmdir", "Remove-Item"),
            ("rd", "Remove-Item"),
            ("erase", "Remove-Item"),
            ("cp", "Copy-Item"),
            ("copy", "Copy-Item"),
            ("cpi", "Copy-Item"),
            ("mv", "Move-Item"),
            ("move", "Move-Item"),
            ("mi", "Move-Item"),
            ("gp", "Get-ItemProperty"),
            ("sp", "Set-ItemProperty"),
            ("?", "Where-Object"),
            ("where", "Where-Object"),
            ("select", "Select-Object"),
            ("sort", "Sort-Object"),
            ("%", "ForEach-Object"),
            ("foreach", "ForEach-Object"),
            ("measure", "Measure-Object"),
            ("group", "Group-Object"),
            ("ft", "Format-Table"),
            ("fl", "Format-List"),
            ("echo", "Write-Output"),
            ("write", "Write-Output"),
            ("cls", "Clear-Host"),
            ("clear", "Clear-Host"),
            ("gcm", "Get-Command"),
            ("help", "Get-Help"),
            ("man", "Get-Help"),
            ("gal", "Get-Alias"),
            ("h", "Get-History"),
            ("history", "Get-History"),
            ("ghy", "Get-History"),
            ("gcim", "Get-CimInstance"),
            ("gwmi", "Get-WmiObject"),
            ("sls", "Select-String"),
            ("gv", "Get-Variable"),
            ("sv", "Set-Variable"),
            ("set", "Set-Variable"),
            ("rv", "Remove-Variable"),
            ("ping", "Test-Connection"),
        ];
        for (a, target) in alias_pairs {
            aliases.insert(a.to_ascii_lowercase(), target.to_string());
        }

        let processes = vec![
            PsProcess {
                id: 4,
                name: String::from("System"),
                handles: 1842,
                npm_kb: 0,
                pm_kb: 144,
                ws_mb: 1.8,
                cpu_sec: 48.2,
                session_id: 0,
                path: String::from("C:\\Windows\\System32\\ntoskrnl.exe"),
            },
            PsProcess {
                id: 344,
                name: String::from("smss"),
                handles: 53,
                npm_kb: 2,
                pm_kb: 420,
                ws_mb: 1.2,
                cpu_sec: 0.14,
                session_id: 0,
                path: String::from("C:\\Windows\\System32\\smss.exe"),
            },
            PsProcess {
                id: 468,
                name: String::from("csrss"),
                handles: 512,
                npm_kb: 14,
                pm_kb: 2400,
                ws_mb: 5.6,
                cpu_sec: 1.95,
                session_id: 1,
                path: String::from("C:\\Windows\\System32\\csrss.exe"),
            },
            PsProcess {
                id: 532,
                name: String::from("wininit"),
                handles: 148,
                npm_kb: 8,
                pm_kb: 1840,
                ws_mb: 4.8,
                cpu_sec: 0.42,
                session_id: 0,
                path: String::from("C:\\Windows\\System32\\wininit.exe"),
            },
            PsProcess {
                id: 620,
                name: String::from("services"),
                handles: 488,
                npm_kb: 18,
                pm_kb: 6120,
                ws_mb: 11.4,
                cpu_sec: 3.15,
                session_id: 0,
                path: String::from("C:\\Windows\\System32\\services.exe"),
            },
            PsProcess {
                id: 644,
                name: String::from("lsass"),
                handles: 912,
                npm_kb: 24,
                pm_kb: 9840,
                ws_mb: 18.6,
                cpu_sec: 4.72,
                session_id: 0,
                path: String::from("C:\\Windows\\System32\\lsass.exe"),
            },
            PsProcess {
                id: 812,
                name: String::from("svchost"),
                handles: 642,
                npm_kb: 28,
                pm_kb: 14200,
                ws_mb: 24.5,
                cpu_sec: 6.84,
                session_id: 0,
                path: String::from("C:\\Windows\\System32\\svchost.exe"),
            },
            PsProcess {
                id: 1104,
                name: String::from("dwm"),
                handles: 720,
                npm_kb: 32,
                pm_kb: 38400,
                ws_mb: 54.2,
                cpu_sec: 14.35,
                session_id: 1,
                path: String::from("C:\\Windows\\System32\\dwm.exe"),
            },
            PsProcess {
                id: 1420,
                name: String::from("explorer"),
                handles: 1320,
                npm_kb: 64,
                pm_kb: 52100,
                ws_mb: 78.4,
                cpu_sec: 19.60,
                session_id: 1,
                path: String::from("C:\\Windows\\explorer.exe"),
            },
            PsProcess {
                id: 2048,
                name: String::from("powershell"),
                handles: 584,
                npm_kb: 36,
                pm_kb: 44800,
                ws_mb: 62.1,
                cpu_sec: 2.85,
                session_id: 1,
                path: String::from(
                    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
                ),
            },
        ];

        let services = vec![
            PsService {
                name: String::from("Dhcp"),
                display_name: String::from("DHCP Client"),
                status: String::from("Running"),
                start_type: String::from("Automatic"),
            },
            PsService {
                name: String::from("Dnscache"),
                display_name: String::from("DNS Client"),
                status: String::from("Running"),
                start_type: String::from("Automatic"),
            },
            PsService {
                name: String::from("EventLog"),
                display_name: String::from("Windows Event Log"),
                status: String::from("Running"),
                start_type: String::from("Automatic"),
            },
            PsService {
                name: String::from("LanmanWorkstation"),
                display_name: String::from("Workstation"),
                status: String::from("Running"),
                start_type: String::from("Automatic"),
            },
            PsService {
                name: String::from("RpcSs"),
                display_name: String::from("Remote Procedure Call (RPC)"),
                status: String::from("Running"),
                start_type: String::from("Automatic"),
            },
            PsService {
                name: String::from("Spooler"),
                display_name: String::from("Print Spooler"),
                status: String::from("Running"),
                start_type: String::from("Automatic"),
            },
            PsService {
                name: String::from("Winmgmt"),
                display_name: String::from("Windows Management Instrumentation"),
                status: String::from("Running"),
                start_type: String::from("Automatic"),
            },
            PsService {
                name: String::from("wuauserv"),
                display_name: String::from("Windows Update"),
                status: String::from("Stopped"),
                start_type: String::from("Manual"),
            },
        ];

        let mut vfs = BTreeMap::new();
        let dirs = [
            "C:\\",
            "C:\\Users",
            "C:\\Users\\Administrator",
            "C:\\Users\\Administrator\\Desktop",
            "C:\\Users\\Administrator\\Documents",
            "C:\\Users\\Administrator\\Downloads",
            "C:\\Users\\Administrator\\AppData",
            "C:\\Users\\Administrator\\AppData\\Local",
            "C:\\Users\\Administrator\\AppData\\Local\\Temp",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Windows\\System32\\WindowsPowerShell",
            "C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
            "C:\\Windows\\System32\\drivers",
            "C:\\Windows\\System32\\drivers\\etc",
            "C:\\Program Files",
        ];
        for d in dirs {
            vfs.insert(
                d.to_string(),
                VfsEntry {
                    is_dir: true,
                    content: String::new(),
                    modified: String::from("2026-12-13 10:00:00"),
                },
            );
        }
        vfs.insert(
            String::from("C:\\Windows\\System32\\drivers\\etc\\hosts"),
            VfsEntry {
                is_dir: false,
                content: String::from("127.0.0.1       localhost\n::1             localhost\n"),
                modified: String::from("2026-12-13 10:00:00"),
            },
        );
        vfs.insert(
            String::from("C:\\Windows\\win.ini"),
            VfsEntry {
                is_dir: false,
                content: String::from("; for 16-bit app support\n[fonts]\n[extensions]\n[mci extensions]\n"),
                modified: String::from("2026-12-13 10:00:00"),
            },
        );
        vfs.insert(
            String::from("C:\\Users\\Administrator\\Documents\\readme.txt"),
            VfsEntry {
                is_dir: false,
                content: String::from("Welcome to PowerShell on vibeOS.\nType Get-Help or Get-Command to explore cmdlets.\n"),
                modified: String::from("2026-12-13 10:00:00"),
            },
        );

        let mut registry = BTreeMap::new();
        let mut cur_ver = BTreeMap::new();
        cur_ver.insert(
            String::from("ProductName"),
            PsValue::Str(String::from("Windows 10 Pro")),
        );
        cur_ver.insert(
            String::from("CurrentVersion"),
            PsValue::Str(String::from("6.3")),
        );
        cur_ver.insert(
            String::from("CurrentBuild"),
            PsValue::Str(String::from("19045")),
        );
        cur_ver.insert(
            String::from("DisplayVersion"),
            PsValue::Str(String::from("22H2")),
        );
        cur_ver.insert(
            String::from("SystemRoot"),
            PsValue::Str(String::from("C:\\Windows")),
        );
        registry.insert(String::from("HKLM:\\"), RegKey { values: BTreeMap::new() });
        registry.insert(
            String::from("HKLM:\\SOFTWARE"),
            RegKey { values: BTreeMap::new() },
        );
        registry.insert(
            String::from("HKLM:\\SOFTWARE\\Microsoft"),
            RegKey { values: BTreeMap::new() },
        );
        registry.insert(
            String::from("HKLM:\\SOFTWARE\\Microsoft\\Windows NT"),
            RegKey { values: BTreeMap::new() },
        );
        registry.insert(
            String::from("HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"),
            RegKey { values: cur_ver },
        );
        registry.insert(String::from("HKCU:\\"), RegKey { values: BTreeMap::new() });
        registry.insert(
            String::from("HKCU:\\Software"),
            RegKey { values: BTreeMap::new() },
        );
        let mut ps_cfg = BTreeMap::new();
        ps_cfg.insert(
            String::from("ExecutionPolicy"),
            PsValue::Str(String::from("RemoteSigned")),
        );
        registry.insert(
            String::from("HKCU:\\Software\\Microsoft\\PowerShell"),
            RegKey { values: ps_cfg },
        );

        Self {
            cwd,
            home,
            env,
            vars: vec![BTreeMap::new()],
            functions: BTreeMap::new(),
            aliases,
            processes,
            next_pid: 3000,
            services,
            vfs,
            registry,
            history: Vec::new(),
            last_exit_code: 0,
            last_success: true,
            errors: Vec::new(),
            rng: PsRng::new(0x51A7_E501_C0DE_BEEF),
            clock_ticks: 0,
        }
    }

    /// Return the current PowerShell prompt string (e.g. `PS C:\Users\Administrator> `).
    pub fn prompt(&self) -> String {
        format!("PS {}> ", self.cwd)
    }

    /// Execute a PowerShell command or multi-line script.
    pub fn execute(&mut self, script: &str) -> PsExecResult {
        let trimmed = script.trim();
        if !trimmed.is_empty() {
            self.history.push(trimmed.to_string());
        }
        self.clock_ticks = self.clock_ticks.wrapping_add(1);

        let mut ctx = ExecCtx::new();
        let tokens = match tokenize(script) {
            Ok(t) => t,
            Err(e) => {
                self.last_success = false;
                self.last_exit_code = 1;
                self.errors.push(e.clone());
                ctx.emit_error(e.clone());
                return PsExecResult {
                    values: Vec::new(),
                    spans: ctx.spans,
                    text: e,
                    exit_code: 1,
                    clear_screen: false,
                    should_exit: false,
                };
            }
        };

        let mut parser = Parser::new(tokens);
        let stmts = match parser.parse_script() {
            Ok(s) => s,
            Err(e) => {
                self.last_success = false;
                self.last_exit_code = 1;
                self.errors.push(e.clone());
                ctx.emit_error(e.clone());
                return PsExecResult {
                    values: Vec::new(),
                    spans: ctx.spans,
                    text: e,
                    exit_code: 1,
                    clear_screen: false,
                    should_exit: false,
                };
            }
        };

        let mut values = Vec::new();
        match self.eval_stmts(&stmts, &mut ctx) {
            Ok((vals, FlowSignal::Return(ret))) => {
                values.extend(vals);
                values.extend(ret);
                self.last_success = true;
            }
            Ok((vals, _)) => {
                values.extend(vals);
                self.last_success = true;
            }
            Err(e) => {
                self.last_success = false;
                self.last_exit_code = 1;
                self.errors.push(e.clone());
                ctx.emit_error(e);
            }
        }

        let mut text_parts = Vec::new();
        for span in &ctx.spans {
            if span.newline {
                text_parts.push(format!("{}\n", span.text));
            } else {
                text_parts.push(span.text.clone());
            }
        }
        let formatted_vals = format_default_output(&values);
        if !formatted_vals.is_empty() {
            text_parts.push(formatted_vals);
        }
        let text = text_parts.concat().trim_end_matches('\n').to_string();

        PsExecResult {
            values,
            spans: ctx.spans,
            text,
            exit_code: if ctx.should_exit {
                ctx.exit_code
            } else {
                self.last_exit_code
            },
            clear_screen: ctx.clear_screen,
            should_exit: ctx.should_exit,
        }
    }

    // ---- Variable scope helpers ----

    pub fn get_var(&self, name: &str) -> PsValue {
        if let Some(env_name) = strip_prefix_ci(name, "env:") {
            for (k, v) in &self.env {
                if k.eq_ignore_ascii_case(env_name) {
                    return PsValue::Str(v.clone());
                }
            }
            return PsValue::Null;
        }
        let lower = name.to_ascii_lowercase();
        match lower.as_str() {
            "true" => return PsValue::Bool(true),
            "false" => return PsValue::Bool(false),
            "null" => return PsValue::Null,
            "?" => return PsValue::Bool(self.last_success),
            "lastexitcode" => return PsValue::Int(self.last_exit_code as i64),
            "pwd" => {
                return PsValue::object(
                    "System.Management.Automation.PathInfo",
                    vec![("Path", PsValue::Str(self.cwd.clone()))],
                )
            }
            "home" => return PsValue::Str(self.home.clone()),
            "pid" => return PsValue::Int(2048),
            "psversiontable" => {
                let mut m = BTreeMap::new();
                m.insert(String::from("PSVersion"), PsValue::Str(String::from("7.4.6")));
                m.insert(String::from("PSEdition"), PsValue::Str(String::from("Core")));
                m.insert(String::from("Platform"), PsValue::Str(String::from("Win32NT")));
                m.insert(
                    String::from("OS"),
                    PsValue::Str(String::from("Microsoft Windows 10.0.19045")),
                );
                return PsValue::Hashtable(m);
            }
            "error" => {
                return PsValue::Array(
                    self.errors.iter().rev().map(|e| PsValue::Str(e.clone())).collect(),
                )
            }
            "psitem" => {
                for scope in self.vars.iter().rev() {
                    if let Some((_, v)) = scope.get("_") {
                        return v.clone();
                    }
                }
                return PsValue::Null;
            }
            _ => {}
        }
        for scope in self.vars.iter().rev() {
            if let Some((_, v)) = scope.get(&lower) {
                return v.clone();
            }
        }
        PsValue::Null
    }

    pub fn set_var(&mut self, name: &str, val: PsValue) {
        if let Some(env_name) = strip_prefix_ci(name, "env:") {
            let existing_key = self
                .env
                .keys()
                .find(|k| k.eq_ignore_ascii_case(env_name))
                .cloned();
            let key = existing_key.unwrap_or_else(|| env_name.to_string());
            self.env.insert(key, val.to_ps_string());
            return;
        }
        let lower = name.to_ascii_lowercase();
        let (key, display) = if lower == "psitem" {
            (String::from("_"), String::from("_"))
        } else {
            (lower, name.to_string())
        };
        if let Some(scope) = self.vars.last_mut() {
            scope.insert(key, (display, val));
        }
    }

    pub fn remove_var(&mut self, name: &str) -> bool {
        if let Some(env_name) = strip_prefix_ci(name, "env:") {
            let key = self
                .env
                .keys()
                .find(|k| k.eq_ignore_ascii_case(env_name))
                .cloned();
            if let Some(k) = key {
                self.env.remove(&k);
                return true;
            }
            return false;
        }
        let lower = name.to_ascii_lowercase();
        if let Some(scope) = self.vars.last_mut() {
            return scope.remove(&lower).is_some();
        }
        false
    }

    // ---- Statement evaluation ----

    fn eval_stmts(
        &mut self,
        stmts: &[Stmt],
        ctx: &mut ExecCtx,
    ) -> Result<(Vec<PsValue>, FlowSignal), String> {
        let mut out = Vec::new();
        for stmt in stmts {
            if ctx.should_exit {
                break;
            }
            let (vals, sig) = self.eval_stmt(stmt, ctx)?;
            out.extend(vals);
            match sig {
                FlowSignal::None => {}
                other => return Ok((out, other)),
            }
        }
        Ok((out, FlowSignal::None))
    }

    fn eval_stmt(
        &mut self,
        stmt: &Stmt,
        ctx: &mut ExecCtx,
    ) -> Result<(Vec<PsValue>, FlowSignal), String> {
        if ctx.depth > 128 {
            return Err(String::from("Maximum call/recursion depth exceeded"));
        }
        match stmt {
            Stmt::Pipeline(pipe) => {
                let vals = self.eval_pipeline(pipe, ctx)?;
                Ok((vals, FlowSignal::None))
            }
            Stmt::Assign { target, op, value } => {
                let vals = self.eval_pipeline(value, ctx)?;
                let rhs = collapse_pipeline_to_value(vals);
                match target {
                    AssignTarget::Var(name) => {
                        let new_val = match op {
                            AssignOp::Set => rhs,
                            _ => {
                                let cur = self.get_var(name);
                                apply_assign_op(cur, *op, rhs)?
                            }
                        };
                        self.set_var(name, new_val);
                    }
                    AssignTarget::Index(name, idx_expr) => {
                        let idx_val = self.eval_expr(idx_expr, ctx)?;
                        let mut container = self.get_var(name);
                        match &mut container {
                            PsValue::Array(arr) => {
                                let i = resolve_index(arr.len(), idx_val.as_i64().unwrap_or(0))
                                    .ok_or_else(|| String::from("Array index out of bounds"))?;
                                let new_val = match op {
                                    AssignOp::Set => rhs,
                                    _ => apply_assign_op(arr[i].clone(), *op, rhs)?,
                                };
                                arr[i] = new_val;
                            }
                            PsValue::Hashtable(map) => {
                                let key = idx_val.to_ps_string();
                                let new_val = match op {
                                    AssignOp::Set => rhs,
                                    _ => {
                                        let cur = map.get(&key).cloned().unwrap_or(PsValue::Null);
                                        apply_assign_op(cur, *op, rhs)?
                                    }
                                };
                                map.insert(key, new_val);
                            }
                            _ => return Err(String::from("Cannot index into this value")),
                        }
                        self.set_var(name, container);
                    }
                    AssignTarget::Prop(name, prop) => {
                        let mut container = self.get_var(name);
                        match &mut container {
                            PsValue::Hashtable(map) => {
                                let new_val = match op {
                                    AssignOp::Set => rhs,
                                    _ => {
                                        let cur = map.get(prop).cloned().unwrap_or(PsValue::Null);
                                        apply_assign_op(cur, *op, rhs)?
                                    }
                                };
                                map.insert(prop.clone(), new_val);
                            }
                            PsValue::Object { props, .. } => {
                                if let Some((_, existing)) =
                                    props.iter_mut().find(|(k, _)| k.eq_ignore_ascii_case(prop))
                                {
                                    *existing = match op {
                                        AssignOp::Set => rhs,
                                        _ => apply_assign_op(existing.clone(), *op, rhs)?,
                                    };
                                } else {
                                    props.push((prop.clone(), rhs));
                                }
                            }
                            _ => {
                                return Err(format!(
                                    "Cannot set property '{}' on type {}",
                                    prop,
                                    container.type_name()
                                ))
                            }
                        }
                        self.set_var(name, container);
                    }
                }
                Ok((Vec::new(), FlowSignal::None))
            }
            Stmt::If {
                branches,
                else_branch,
            } => {
                for (cond, body) in branches {
                    if self.eval_expr(cond, ctx)?.is_truthy() {
                        return self.eval_stmts(body, ctx);
                    }
                }
                if let Some(eb) = else_branch {
                    return self.eval_stmts(eb, ctx);
                }
                Ok((Vec::new(), FlowSignal::None))
            }
            Stmt::For {
                init,
                cond,
                step,
                body,
            } => {
                let mut out = Vec::new();
                if let Some(i) = init {
                    self.eval_stmt(i, ctx)?;
                }
                let mut iters = 0usize;
                loop {
                    if iters > 50_000 {
                        return Err(String::from("Loop iteration limit exceeded"));
                    }
                    iters += 1;
                    if let Some(c) = cond {
                        if !self.eval_expr(c, ctx)?.is_truthy() {
                            break;
                        }
                    }
                    let (vals, sig) = self.eval_stmts(body, ctx)?;
                    out.extend(vals);
                    match sig {
                        FlowSignal::Break => break,
                        FlowSignal::Return(r) => return Ok((out, FlowSignal::Return(r))),
                        FlowSignal::Continue | FlowSignal::None => {}
                    }
                    if let Some(s) = step {
                        self.eval_stmt(s, ctx)?;
                    }
                }
                Ok((out, FlowSignal::None))
            }
            Stmt::ForEach {
                var,
                iterable,
                body,
            } => {
                let iter_val = self.eval_expr(iterable, ctx)?;
                let items = match iter_val {
                    PsValue::Array(a) => a,
                    PsValue::Null => Vec::new(),
                    other => vec![other],
                };
                let mut out = Vec::new();
                for item in items {
                    self.set_var(var, item);
                    let (vals, sig) = self.eval_stmts(body, ctx)?;
                    out.extend(vals);
                    match sig {
                        FlowSignal::Break => break,
                        FlowSignal::Return(r) => return Ok((out, FlowSignal::Return(r))),
                        FlowSignal::Continue | FlowSignal::None => {}
                    }
                }
                Ok((out, FlowSignal::None))
            }
            Stmt::While { cond, body } => {
                let mut out = Vec::new();
                let mut iters = 0usize;
                while self.eval_expr(cond, ctx)?.is_truthy() {
                    if iters > 50_000 {
                        return Err(String::from("Loop iteration limit exceeded"));
                    }
                    iters += 1;
                    let (vals, sig) = self.eval_stmts(body, ctx)?;
                    out.extend(vals);
                    match sig {
                        FlowSignal::Break => break,
                        FlowSignal::Return(r) => return Ok((out, FlowSignal::Return(r))),
                        FlowSignal::Continue | FlowSignal::None => {}
                    }
                }
                Ok((out, FlowSignal::None))
            }
            Stmt::DoLoop {
                body,
                cond,
                is_until,
            } => {
                let mut out = Vec::new();
                let mut iters = 0usize;
                loop {
                    if iters > 50_000 {
                        return Err(String::from("Loop iteration limit exceeded"));
                    }
                    iters += 1;
                    let (vals, sig) = self.eval_stmts(body, ctx)?;
                    out.extend(vals);
                    match sig {
                        FlowSignal::Break => break,
                        FlowSignal::Return(r) => return Ok((out, FlowSignal::Return(r))),
                        FlowSignal::Continue | FlowSignal::None => {}
                    }
                    let c = self.eval_expr(cond, ctx)?.is_truthy();
                    if (*is_until && c) || (!*is_until && !c) {
                        break;
                    }
                }
                Ok((out, FlowSignal::None))
            }
            Stmt::FunctionDef { name, params, body } => {
                self.functions.insert(
                    name.to_ascii_lowercase(),
                    UserFunction {
                        params: params.clone(),
                        body: body.clone(),
                    },
                );
                Ok((Vec::new(), FlowSignal::None))
            }
            Stmt::Return(opt) => {
                let vals = if let Some(pipe) = opt {
                    self.eval_pipeline(pipe, ctx)?
                } else {
                    Vec::new()
                };
                Ok((Vec::new(), FlowSignal::Return(vals)))
            }
            Stmt::Break => Ok((Vec::new(), FlowSignal::Break)),
            Stmt::Continue => Ok((Vec::new(), FlowSignal::Continue)),
            Stmt::TryCatch {
                try_body,
                catch_body,
                finally_body,
            } => {
                let res = self.eval_stmts(try_body, ctx);
                let mut out = Vec::new();
                let flow = match res {
                    Ok((vals, sig)) => {
                        out.extend(vals);
                        sig
                    }
                    Err(err_msg) => {
                        let prev_item = self.get_var("_");
                        let err_obj = PsValue::object(
                            "System.Management.Automation.ErrorRecord",
                            vec![
                                ("Message", PsValue::Str(err_msg.clone())),
                                ("Exception", PsValue::Str(err_msg)),
                            ],
                        );
                        self.set_var("_", err_obj);
                        let (cvals, csig) = self.eval_stmts(catch_body, ctx)?;
                        self.set_var("_", prev_item);
                        out.extend(cvals);
                        csig
                    }
                };
                if !finally_body.is_empty() {
                    let (fvals, _) = self.eval_stmts(finally_body, ctx)?;
                    out.extend(fvals);
                }
                Ok((out, flow))
            }
        }
    }

    // ---- Pipeline evaluation ----

    fn eval_pipeline(
        &mut self,
        pipe: &Pipeline,
        ctx: &mut ExecCtx,
    ) -> Result<Vec<PsValue>, String> {
        let mut stream: Vec<PsValue> = Vec::new();
        for (idx, stage) in pipe.stages.iter().enumerate() {
            match stage {
                PipelineStage::Expr(expr) => {
                    let val = self.eval_expr(expr, ctx)?;
                    // Unroll top-level Array into pipeline stream when feeding another stage
                    if idx + 1 < pipe.stages.len() {
                        match val {
                            PsValue::Array(items) => stream = items,
                            PsValue::Null => stream = Vec::new(),
                            other => stream = vec![other],
                        }
                    } else if !matches!(val, PsValue::Null) {
                        stream = vec![val];
                    } else {
                        stream = Vec::new();
                    }
                }
                PipelineStage::Command(cmd) => {
                    stream = self.eval_command(cmd, stream, ctx)?;
                }
            }
        }

        if let Some((raw_path, append)) = &pipe.redirect {
            let expanded = self.expand_double_quoted(raw_path, ctx)?;
            let norm = normalize_ps_path(&expanded, &self.cwd, &self.home);
            let content = format_default_output(&stream);
            if *append {
                self.vfs_append_file(&norm, &content)?;
            } else {
                self.vfs_write_file(&norm, &content)?;
            }
            return Ok(Vec::new());
        }

        Ok(stream)
    }

    // ---- Expression evaluation ----

    fn eval_expr(&mut self, expr: &Expr, ctx: &mut ExecCtx) -> Result<PsValue, String> {
        match expr {
            Expr::Null => Ok(PsValue::Null),
            Expr::Bool(b) => Ok(PsValue::Bool(*b)),
            Expr::Int(n) => Ok(PsValue::Int(*n)),
            Expr::Float(f) => Ok(PsValue::Float(*f)),
            Expr::Str(s) => Ok(PsValue::Str(s.clone())),
            Expr::DoubleQuoted(raw) => {
                let s = self.expand_double_quoted(raw, ctx)?;
                Ok(PsValue::Str(s))
            }
            Expr::Var(v) => Ok(self.get_var(v)),
            Expr::ArrayLiteral(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    out.push(self.eval_expr(item, ctx)?);
                }
                Ok(PsValue::Array(out))
            }
            Expr::HashtableLiteral(pairs) => {
                let mut map = BTreeMap::new();
                for (k, v) in pairs {
                    let val = self.eval_expr(v, ctx)?;
                    map.insert(k.clone(), val);
                }
                Ok(PsValue::Hashtable(map))
            }
            Expr::ScriptBlock(_) => Ok(PsValue::Str(String::from("{ ... }"))),
            Expr::SubExpr(stmts) => {
                let (vals, _) = self.eval_stmts(stmts, ctx)?;
                Ok(collapse_pipeline_to_value(vals))
            }
            Expr::Range(a, b) => {
                let start = self
                    .eval_expr(a, ctx)?
                    .as_i64()
                    .ok_or_else(|| String::from("Range start must be an integer"))?;
                let end = self
                    .eval_expr(b, ctx)?
                    .as_i64()
                    .ok_or_else(|| String::from("Range end must be an integer"))?;
                let diff = (end - start).unsigned_abs();
                if diff > 100_000 {
                    return Err(String::from("Range size exceeds 100,000 elements"));
                }
                let mut out = Vec::with_capacity((diff + 1) as usize);
                if start <= end {
                    for n in start..=end {
                        out.push(PsValue::Int(n));
                    }
                } else {
                    let mut n = start;
                    loop {
                        out.push(PsValue::Int(n));
                        if n == end {
                            break;
                        }
                        n -= 1;
                    }
                }
                Ok(PsValue::Array(out))
            }
            Expr::Unary(op, inner) => {
                let v = self.eval_expr(inner, ctx)?;
                match op {
                    UnaryOp::Not => Ok(PsValue::Bool(!v.is_truthy())),
                    UnaryOp::Pos => Ok(v),
                    UnaryOp::Neg => match v {
                        PsValue::Int(n) => Ok(PsValue::Int(-n)),
                        PsValue::Float(f) => Ok(PsValue::Float(-f)),
                        other => {
                            if let Some(n) = other.as_i64() {
                                Ok(PsValue::Int(-n))
                            } else if let Some(f) = other.as_f64() {
                                Ok(PsValue::Float(-f))
                            } else {
                                Err(String::from("Cannot negate non-numeric value"))
                            }
                        }
                    },
                }
            }
            Expr::PostIncDec(v, is_inc) => {
                let cur = self.get_var(v);
                let n = cur.as_i64().unwrap_or(0);
                let next = if *is_inc { n + 1 } else { n - 1 };
                self.set_var(v, PsValue::Int(next));
                Ok(PsValue::Int(n))
            }
            Expr::PreIncDec(v, is_inc) => {
                let cur = self.get_var(v);
                let n = cur.as_i64().unwrap_or(0);
                let next = if *is_inc { n + 1 } else { n - 1 };
                self.set_var(v, PsValue::Int(next));
                Ok(PsValue::Int(next))
            }
            Expr::Binary(l, op, r) => {
                // Short-circuit logical ops
                if matches!(op, BinOp::And) {
                    let lv = self.eval_expr(l, ctx)?;
                    if !lv.is_truthy() {
                        return Ok(PsValue::Bool(false));
                    }
                    let rv = self.eval_expr(r, ctx)?;
                    return Ok(PsValue::Bool(rv.is_truthy()));
                }
                if matches!(op, BinOp::Or) {
                    let lv = self.eval_expr(l, ctx)?;
                    if lv.is_truthy() {
                        return Ok(PsValue::Bool(true));
                    }
                    let rv = self.eval_expr(r, ctx)?;
                    return Ok(PsValue::Bool(rv.is_truthy()));
                }
                let lv = self.eval_expr(l, ctx)?;
                let rv = self.eval_expr(r, ctx)?;
                eval_binary(lv, *op, rv)
            }
            Expr::MemberAccess(target, member) => {
                let val = self.eval_expr(target, ctx)?;
                Ok(val.get_prop(member).unwrap_or(PsValue::Null))
            }
            Expr::MethodCall(target, method, arg_exprs) => {
                let val = self.eval_expr(target, ctx)?;
                let mut args = Vec::with_capacity(arg_exprs.len());
                for a in arg_exprs {
                    args.push(self.eval_expr(a, ctx)?);
                }
                eval_instance_method(val, method, &args)
            }
            Expr::StaticMember(type_name, member) => self.eval_static_member(type_name, member),
            Expr::StaticCall(type_name, method, arg_exprs) => {
                let mut args = Vec::with_capacity(arg_exprs.len());
                for a in arg_exprs {
                    args.push(self.eval_expr(a, ctx)?);
                }
                self.eval_static_call(type_name, method, &args)
            }
            Expr::Index(target, idx_expr) => {
                let val = self.eval_expr(target, ctx)?;
                let idx = self.eval_expr(idx_expr, ctx)?;
                match val {
                    PsValue::Array(arr) => {
                        let i = idx.as_i64().unwrap_or(0);
                        Ok(resolve_index(arr.len(), i)
                            .and_then(|u| arr.get(u).cloned())
                            .unwrap_or(PsValue::Null))
                    }
                    PsValue::Hashtable(map) => {
                        let key = idx.to_ps_string();
                        for (k, v) in &map {
                            if k.eq_ignore_ascii_case(&key) {
                                return Ok(v.clone());
                            }
                        }
                        Ok(PsValue::Null)
                    }
                    PsValue::Str(s) => {
                        let chars: Vec<char> = s.chars().collect();
                        let i = idx.as_i64().unwrap_or(0);
                        Ok(resolve_index(chars.len(), i)
                            .and_then(|u| chars.get(u))
                            .map(|c| PsValue::Str(c.to_string()))
                            .unwrap_or(PsValue::Null))
                    }
                    PsValue::Object { props, .. } => {
                        let key = idx.to_ps_string();
                        Ok(props
                            .into_iter()
                            .find(|(k, _)| k.eq_ignore_ascii_case(&key))
                            .map(|(_, v)| v)
                            .unwrap_or(PsValue::Null))
                    }
                    _ => Ok(PsValue::Null),
                }
            }
            Expr::Cast(type_name, inner) => {
                let v = self.eval_expr(inner, ctx)?;
                eval_cast(type_name, v)
            }
        }
    }

    fn expand_double_quoted(&mut self, raw: &str, ctx: &mut ExecCtx) -> Result<String, String> {
        let chars: Vec<char> = raw.chars().collect();
        let n = chars.len();
        let mut i = 0usize;
        let mut out = String::new();

        while i < n {
            let ch = chars[i];
            if ch == '`' && i + 1 < n {
                i += 1;
                match chars[i] {
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    '0' => out.push('\0'),
                    'a' => out.push('\x07'),
                    'b' => out.push('\x08'),
                    other => out.push(other),
                }
                i += 1;
                continue;
            }
            if ch == '$' && i + 1 < n {
                if chars[i + 1] == '(' {
                    // Subexpression $( ... )
                    i += 2;
                    let start = i;
                    let mut depth = 1usize;
                    let mut in_sq = false;
                    let mut in_dq = false;
                    while i < n && depth > 0 {
                        let c = chars[i];
                        if c == '\'' && !in_dq {
                            in_sq = !in_sq;
                        } else if c == '"' && !in_sq {
                            in_dq = !in_dq;
                        } else if !in_sq && !in_dq {
                            if c == '(' {
                                depth += 1;
                            } else if c == ')' {
                                depth -= 1;
                                if depth == 0 {
                                    break;
                                }
                            }
                        }
                        i += 1;
                    }
                    let sub_src: String = chars[start..i].iter().collect();
                    if i < n && chars[i] == ')' {
                        i += 1;
                    }
                    let sub_toks = tokenize(&sub_src)?;
                    let mut sub_parser = Parser::new(sub_toks);
                    let sub_stmts = sub_parser.parse_script()?;
                    let (vals, _) = self.eval_stmts(&sub_stmts, ctx)?;
                    let val = collapse_pipeline_to_value(vals);
                    out.push_str(&val.to_ps_string());
                    continue;
                }
                if chars[i + 1] == '{' {
                    i += 2;
                    let start = i;
                    while i < n && chars[i] != '}' {
                        i += 1;
                    }
                    let vname: String = chars[start..i].iter().collect();
                    if i < n && chars[i] == '}' {
                        i += 1;
                    }
                    out.push_str(&self.get_var(&vname).to_ps_string());
                    continue;
                }
                if chars[i + 1] == '?' {
                    i += 2;
                    out.push_str(&self.get_var("?").to_ps_string());
                    continue;
                }
                if chars[i + 1].is_ascii_alphanumeric() || chars[i + 1] == '_' {
                    i += 1;
                    let start = i;
                    while i < n
                        && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == ':')
                    {
                        i += 1;
                    }
                    let vname: String = chars[start..i].iter().collect();
                    out.push_str(&self.get_var(&vname).to_ps_string());
                    continue;
                }
            }
            out.push(ch);
            i += 1;
        }
        Ok(out)
    }

    // ---- Static .NET members and methods ----

    fn current_datetime_obj(&self) -> PsValue {
        let sec = (self.clock_ticks % 60) as i64;
        let min = ((self.clock_ticks / 60) % 60) as i64;
        let dt_str = format!("Sunday, December 13, 2026 10:{:02}:{:02} AM", min, sec);
        PsValue::object(
            "System.DateTime",
            vec![
                ("Year", PsValue::Int(2026)),
                ("Month", PsValue::Int(12)),
                ("Day", PsValue::Int(13)),
                ("Hour", PsValue::Int(10)),
                ("Minute", PsValue::Int(min)),
                ("Second", PsValue::Int(sec)),
                ("DayOfWeek", PsValue::Str(String::from("Sunday"))),
                ("Ticks", PsValue::Int(639_012_456_000_000_000 + sec * 10_000_000)),
                ("DateTime", PsValue::Str(dt_str)),
            ],
        )
    }

    fn eval_static_member(&self, type_name: &str, member: &str) -> Result<PsValue, String> {
        let t = strip_prefix_ci(type_name, "System.").unwrap_or(type_name);
        match (t.to_ascii_lowercase().as_str(), member.to_ascii_lowercase().as_str()) {
            ("math", "pi") => Ok(PsValue::Float(core::f64::consts::PI)),
            ("math", "e") => Ok(PsValue::Float(core::f64::consts::E)),
            ("datetime", "now") | ("datetime", "utcnow") | ("datetime", "today") => {
                Ok(self.current_datetime_obj())
            }
            ("environment", "osversion") => Ok(PsValue::object(
                "System.OperatingSystem",
                vec![
                    ("Platform", PsValue::Str(String::from("Win32NT"))),
                    ("Version", PsValue::Str(String::from("10.0.19045.0"))),
                    (
                        "VersionString",
                        PsValue::Str(String::from("Microsoft Windows NT 10.0.19045.0")),
                    ),
                ],
            )),
            ("environment", "processorcount") => Ok(PsValue::Int(4)),
            ("environment", "username") => Ok(PsValue::Str(
                self.env
                    .get("USERNAME")
                    .cloned()
                    .unwrap_or_else(|| String::from("Administrator")),
            )),
            ("environment", "machinename") => Ok(PsValue::Str(
                self.env
                    .get("COMPUTERNAME")
                    .cloned()
                    .unwrap_or_else(|| String::from("VIBEDOS-PC")),
            )),
            ("environment", "currentdirectory") => Ok(PsValue::Str(self.cwd.clone())),
            ("environment", "newline") => Ok(PsValue::Str(String::from("\n"))),
            ("text.encoding", "utf8") | ("encoding", "utf8") => Ok(PsValue::object(
                "System.Text.UTF8Encoding",
                vec![("EncodingName", PsValue::Str(String::from("Unicode (UTF-8)")))],
            )),
            ("text.encoding", "ascii") | ("encoding", "ascii") => Ok(PsValue::object(
                "System.Text.ASCIIEncoding",
                vec![("EncodingName", PsValue::Str(String::from("US-ASCII")))],
            )),
            ("string", "empty") => Ok(PsValue::Str(String::new())),
            ("int32", "maxvalue") | ("int", "maxvalue") => Ok(PsValue::Int(i32::MAX as i64)),
            ("int32", "minvalue") | ("int", "minvalue") => Ok(PsValue::Int(i32::MIN as i64)),
            ("int64", "maxvalue") => Ok(PsValue::Int(i64::MAX)),
            _ => Err(format!("Unknown static property [{}]::{}", type_name, member)),
        }
    }

    fn eval_static_call(
        &mut self,
        type_name: &str,
        method: &str,
        args: &[PsValue],
    ) -> Result<PsValue, String> {
        let t = strip_prefix_ci(type_name, "System.").unwrap_or(type_name);
        match (t.to_ascii_lowercase().as_str(), method.to_ascii_lowercase().as_str()) {
            ("math", "sqrt") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(math_sqrt(x)))
            }
            ("math", "pow") => {
                let b = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                let e = args.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(math_pow(b, e)))
            }
            ("math", "abs") => match args.first() {
                Some(PsValue::Int(n)) => Ok(PsValue::Int(n.abs())),
                Some(v) => Ok(PsValue::Float(math_abs(v.as_f64().unwrap_or(0.0)))),
                None => Ok(PsValue::Int(0)),
            },
            ("math", "round") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                let digits = args.get(1).and_then(|v| v.as_i64()).unwrap_or(0);
                if digits <= 0 {
                    Ok(PsValue::Float(math_round(x)))
                } else {
                    let scale = math_pow(10.0, digits as f64);
                    Ok(PsValue::Float(math_round(x * scale) / scale))
                }
            }
            ("math", "floor") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(math_floor(x)))
            }
            ("math", "ceiling") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(math_ceil(x)))
            }
            ("math", "max") => {
                let a = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                let b = args.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(if a >= b { a } else { b }))
            }
            ("math", "min") => {
                let a = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                let b = args.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(if a <= b { a } else { b }))
            }
            ("math", "sin") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(math_sin(x)))
            }
            ("math", "cos") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(math_cos(x)))
            }
            ("math", "log") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(1.0);
                Ok(PsValue::Float(math_ln(x)))
            }
            ("math", "exp") => {
                let x = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                Ok(PsValue::Float(math_exp(x)))
            }
            ("guid", "newguid") => {
                let g = self.rng.next_guid();
                Ok(PsValue::object(
                    "System.Guid",
                    vec![("Guid", PsValue::Str(g))],
                ))
            }
            ("convert", "tobase64string") => {
                let bytes: Vec<u8> = match args.first() {
                    Some(PsValue::Array(arr)) => {
                        arr.iter().filter_map(|v| v.as_i64().map(|n| n as u8)).collect()
                    }
                    Some(v) => v.to_ps_string().into_bytes(),
                    None => Vec::new(),
                };
                Ok(PsValue::Str(base64_encode(&bytes)))
            }
            ("convert", "frombase64string") => {
                let s = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                let bytes = base64_decode(&s)?;
                Ok(PsValue::Array(
                    bytes.into_iter().map(|b| PsValue::Int(b as i64)).collect(),
                ))
            }
            ("convert", "toint32") => {
                let s = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                let base = args.get(1).and_then(|v| v.as_i64()).unwrap_or(10) as u32;
                let n = i64::from_str_radix(s.trim(), base)
                    .map_err(|_| format!("Cannot convert '{}' base {} to Int32", s, base))?;
                Ok(PsValue::Int(n))
            }
            ("convert", "tostring") => {
                let n = args.first().and_then(|v| v.as_i64()).unwrap_or(0);
                let base = args.get(1).and_then(|v| v.as_i64()).unwrap_or(10);
                let s = match base {
                    16 => format!("{:x}", n),
                    8 => format!("{:o}", n),
                    2 => format!("{:b}", n),
                    _ => format!("{}", n),
                };
                Ok(PsValue::Str(s))
            }
            ("environment", "getenvironmentvariable") => {
                let name = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                Ok(self.get_var(&format!("env:{}", name)))
            }
            ("string", "join") => {
                let sep = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                let items: Vec<String> = match args.get(1) {
                    Some(PsValue::Array(arr)) => arr.iter().map(|v| v.to_ps_string()).collect(),
                    Some(v) => vec![v.to_ps_string()],
                    None => Vec::new(),
                };
                Ok(PsValue::Str(items.join(&sep)))
            }
            ("string", "isnullorempty") => {
                let empty = match args.first() {
                    None | Some(PsValue::Null) => true,
                    Some(v) => v.to_ps_string().is_empty(),
                };
                Ok(PsValue::Bool(empty))
            }
            ("string", "isnullorwhitespace") => {
                let empty = match args.first() {
                    None | Some(PsValue::Null) => true,
                    Some(v) => v.to_ps_string().trim().is_empty(),
                };
                Ok(PsValue::Bool(empty))
            }
            _ => Err(format!("Unknown static method [{}]::{}()", type_name, method)),
        }
    }

    // ---- VFS & Registry helpers ----

    fn vfs_find_key(&self, norm_path: &str) -> Option<String> {
        self.vfs
            .keys()
            .find(|k| k.eq_ignore_ascii_case(norm_path))
            .cloned()
    }

    fn vfs_ensure_parents(&mut self, norm_path: &str) {
        let mut cur = path_parent(norm_path);
        let mut to_create = Vec::new();
        for _ in 0..32 {
            if self.vfs_find_key(&cur).is_some() {
                break;
            }
            to_create.push(cur.clone());
            let p = path_parent(&cur);
            if p.eq_ignore_ascii_case(&cur) {
                break;
            }
            cur = p;
        }
        for d in to_create {
            self.vfs.insert(
                d,
                VfsEntry {
                    is_dir: true,
                    content: String::new(),
                    modified: String::from("2026-12-13 10:00:00"),
                },
            );
        }
    }

    fn vfs_write_file(&mut self, norm_path: &str, content: &str) -> Result<(), String> {
        self.vfs_ensure_parents(norm_path);
        let key = self
            .vfs_find_key(norm_path)
            .unwrap_or_else(|| norm_path.to_string());
        if let Some(existing) = self.vfs.get(&key) {
            if existing.is_dir {
                return Err(format!("Cannot write file content to directory '{}'", key));
            }
        }
        self.vfs.insert(
            key,
            VfsEntry {
                is_dir: false,
                content: content.to_string(),
                modified: String::from("2026-12-13 10:00:00"),
            },
        );
        Ok(())
    }

    fn vfs_append_file(&mut self, norm_path: &str, content: &str) -> Result<(), String> {
        self.vfs_ensure_parents(norm_path);
        let key = self
            .vfs_find_key(norm_path)
            .unwrap_or_else(|| norm_path.to_string());
        if let Some(existing) = self.vfs.get_mut(&key) {
            if existing.is_dir {
                return Err(format!("Cannot append to directory '{}'", key));
            }
            if !existing.content.is_empty() && !existing.content.ends_with('\n') {
                existing.content.push('\n');
            }
            existing.content.push_str(content);
        } else {
            self.vfs.insert(
                key,
                VfsEntry {
                    is_dir: false,
                    content: content.to_string(),
                    modified: String::from("2026-12-13 10:00:00"),
                },
            );
        }
        Ok(())
    }

    fn reg_find_key(&self, norm_path: &str) -> Option<String> {
        self.registry
            .keys()
            .find(|k| k.eq_ignore_ascii_case(norm_path))
            .cloned()
    }
}

// ============================================================================
// Pure Expression Helpers (Binary, Cast, Instance Methods, Default Output)
// ============================================================================

fn collapse_pipeline_to_value(mut vals: Vec<PsValue>) -> PsValue {
    match vals.len() {
        0 => PsValue::Null,
        1 => vals.pop().unwrap_or(PsValue::Null),
        _ => PsValue::Array(vals),
    }
}

fn format_default_output(values: &[PsValue]) -> String {
    if values.is_empty() {
        return String::new();
    }
    let has_structured = values
        .iter()
        .any(|v| matches!(v, PsValue::Object { .. } | PsValue::Hashtable(_)));
    if has_structured {
        format_table(values, None, false)
    } else {
        let mut lines = Vec::new();
        for v in values {
            match v {
                PsValue::Array(arr) => {
                    for item in arr {
                        lines.push(item.to_ps_string());
                    }
                }
                other => lines.push(other.to_ps_string()),
            }
        }
        lines.join("\n")
    }
}

fn resolve_index(len: usize, idx: i64) -> Option<usize> {
    if len == 0 {
        return None;
    }
    if idx >= 0 {
        let u = idx as usize;
        if u < len {
            Some(u)
        } else {
            None
        }
    } else {
        let pos = (len as i64) + idx;
        if pos >= 0 && (pos as usize) < len {
            Some(pos as usize)
        } else {
            None
        }
    }
}

fn apply_assign_op(cur: PsValue, op: AssignOp, rhs: PsValue) -> Result<PsValue, String> {
    match op {
        AssignOp::Set => Ok(rhs),
        AssignOp::Add => eval_binary(cur, BinOp::Add, rhs),
        AssignOp::Sub => eval_binary(cur, BinOp::Sub, rhs),
        AssignOp::Mul => eval_binary(cur, BinOp::Mul, rhs),
        AssignOp::Div => eval_binary(cur, BinOp::Div, rhs),
        AssignOp::Mod => eval_binary(cur, BinOp::Mod, rhs),
    }
}

fn eval_binary(left: PsValue, op: BinOp, right: PsValue) -> Result<PsValue, String> {
    match op {
        BinOp::Add => match (left, right) {
            (PsValue::Int(a), PsValue::Int(b)) => Ok(PsValue::Int(a.wrapping_add(b))),
            (PsValue::Float(a), PsValue::Float(b)) => Ok(PsValue::Float(a + b)),
            (PsValue::Int(a), PsValue::Float(b)) => Ok(PsValue::Float((a as f64) + b)),
            (PsValue::Float(a), PsValue::Int(b)) => Ok(PsValue::Float(a + (b as f64))),
            (PsValue::Str(a), b) => Ok(PsValue::Str(format!("{}{}", a, b.to_ps_string()))),
            (PsValue::Array(mut a), PsValue::Array(b)) => {
                a.extend(b);
                Ok(PsValue::Array(a))
            }
            (PsValue::Array(mut a), b) => {
                a.push(b);
                Ok(PsValue::Array(a))
            }
            (PsValue::Null, b) => Ok(b),
            (a, PsValue::Null) => Ok(a),
            (a, b) => {
                if let (Some(x), Some(y)) = (a.as_f64(), b.as_f64()) {
                    Ok(PsValue::Float(x + y))
                } else {
                    Ok(PsValue::Str(format!(
                        "{}{}",
                        a.to_ps_string(),
                        b.to_ps_string()
                    )))
                }
            }
        },
        BinOp::Sub => match (left, right) {
            (PsValue::Int(a), PsValue::Int(b)) => Ok(PsValue::Int(a.wrapping_sub(b))),
            (a, b) => {
                let x = a.as_f64().unwrap_or(0.0);
                let y = b.as_f64().unwrap_or(0.0);
                Ok(PsValue::Float(x - y))
            }
        },
        BinOp::Mul => match (left, right) {
            (PsValue::Int(a), PsValue::Int(b)) => Ok(PsValue::Int(a.wrapping_mul(b))),
            (PsValue::Str(s), b) => {
                let count = b.as_i64().unwrap_or(0).max(0) as usize;
                Ok(PsValue::Str(s.repeat(count.min(10_000))))
            }
            (PsValue::Array(arr), b) => {
                let count = b.as_i64().unwrap_or(0).max(0) as usize;
                let mut out = Vec::with_capacity(arr.len().saturating_mul(count.min(1000)));
                for _ in 0..count.min(1000) {
                    out.extend(arr.iter().cloned());
                }
                Ok(PsValue::Array(out))
            }
            (a, b) => {
                let x = a.as_f64().unwrap_or(0.0);
                let y = b.as_f64().unwrap_or(0.0);
                Ok(PsValue::Float(x * y))
            }
        },
        BinOp::Div => {
            let x = left.as_f64().unwrap_or(0.0);
            let y = right.as_f64().unwrap_or(0.0);
            if y == 0.0 {
                return Err(String::from("Attempted to divide by zero"));
            }
            let res = x / y;
            if matches!((left, right), (PsValue::Int(_), PsValue::Int(_)))
                && (res as i64) as f64 == res
            {
                Ok(PsValue::Int(res as i64))
            } else {
                Ok(PsValue::Float(res))
            }
        }
        BinOp::Mod => match (left, right) {
            (PsValue::Int(a), PsValue::Int(b)) => {
                if b == 0 {
                    return Err(String::from("Attempted to divide by zero"));
                }
                Ok(PsValue::Int(a % b))
            }
            (a, b) => {
                let x = a.as_f64().unwrap_or(0.0);
                let y = b.as_f64().unwrap_or(0.0);
                if y == 0.0 {
                    return Err(String::from("Attempted to divide by zero"));
                }
                Ok(PsValue::Float(x % y))
            }
        },
        BinOp::Xor => Ok(PsValue::Bool(left.is_truthy() ^ right.is_truthy())),
        BinOp::And => Ok(PsValue::Bool(left.is_truthy() && right.is_truthy())),
        BinOp::Or => Ok(PsValue::Bool(left.is_truthy() || right.is_truthy())),
        BinOp::Contains(cs) => {
            let found = match &left {
                PsValue::Array(arr) => arr.iter().any(|item| item.ps_eq(&right, cs)),
                other => other.ps_eq(&right, cs),
            };
            Ok(PsValue::Bool(found))
        }
        BinOp::NotContains(cs) => {
            let found = match &left {
                PsValue::Array(arr) => arr.iter().any(|item| item.ps_eq(&right, cs)),
                other => other.ps_eq(&right, cs),
            };
            Ok(PsValue::Bool(!found))
        }
        BinOp::In(cs) => {
            let found = match &right {
                PsValue::Array(arr) => arr.iter().any(|item| left.ps_eq(item, cs)),
                other => left.ps_eq(other, cs),
            };
            Ok(PsValue::Bool(found))
        }
        BinOp::NotIn(cs) => {
            let found = match &right {
                PsValue::Array(arr) => arr.iter().any(|item| left.ps_eq(item, cs)),
                other => left.ps_eq(other, cs),
            };
            Ok(PsValue::Bool(!found))
        }
        // Array-filtering semantics for scalar comparisons when LHS is Array
        comp_op => {
            if let PsValue::Array(arr) = left {
                let mut matched = Vec::new();
                for item in arr {
                    if eval_scalar_comparison(&item, comp_op, &right) {
                        matched.push(item);
                    }
                }
                Ok(PsValue::Array(matched))
            } else {
                Ok(PsValue::Bool(eval_scalar_comparison(&left, comp_op, &right)))
            }
        }
    }
}

fn compare_order_cs(left: &PsValue, right: &PsValue, case_sensitive: bool) -> Ordering {
    if let (Some(a), Some(b)) = (left.as_f64(), right.as_f64()) {
        if left.is_numeric() || right.is_numeric() {
            return a.partial_cmp(&b).unwrap_or(Ordering::Equal);
        }
    }
    if case_sensitive {
        left.to_ps_string().cmp(&right.to_ps_string())
    } else {
        left.to_ps_string()
            .to_lowercase()
            .cmp(&right.to_ps_string().to_lowercase())
    }
}

fn eval_scalar_comparison(left: &PsValue, op: BinOp, right: &PsValue) -> bool {
    match op {
        BinOp::Eq(cs) => left.ps_eq(right, cs),
        BinOp::Ne(cs) => !left.ps_eq(right, cs),
        BinOp::Gt(cs) => compare_order_cs(left, right, cs) == Ordering::Greater,
        BinOp::Ge(cs) => matches!(
            compare_order_cs(left, right, cs),
            Ordering::Greater | Ordering::Equal
        ),
        BinOp::Lt(cs) => compare_order_cs(left, right, cs) == Ordering::Less,
        BinOp::Le(cs) => matches!(
            compare_order_cs(left, right, cs),
            Ordering::Less | Ordering::Equal
        ),
        BinOp::Like(cs) => wildcard_match(&left.to_ps_string(), &right.to_ps_string(), cs),
        BinOp::NotLike(cs) => !wildcard_match(&left.to_ps_string(), &right.to_ps_string(), cs),
        BinOp::Match(cs) => regex_match(&left.to_ps_string(), &right.to_ps_string(), cs),
        BinOp::NotMatch(cs) => !regex_match(&left.to_ps_string(), &right.to_ps_string(), cs),
        _ => false,
    }
}

fn eval_instance_method(
    val: PsValue,
    method: &str,
    args: &[PsValue],
) -> Result<PsValue, String> {
    let m = method.to_ascii_lowercase();
    if m == "tostring" {
        return Ok(PsValue::Str(val.to_ps_string()));
    }
    if m == "gettype" {
        return Ok(PsValue::object(
            "System.RuntimeType",
            vec![("FullName", PsValue::Str(val.type_name().to_string()))],
        ));
    }
    match val {
        PsValue::Str(s) => match m.as_str() {
            "toupper" => Ok(PsValue::Str(s.to_uppercase())),
            "tolower" => Ok(PsValue::Str(s.to_lowercase())),
            "trim" => Ok(PsValue::Str(s.trim().to_string())),
            "trimstart" => Ok(PsValue::Str(s.trim_start().to_string())),
            "trimend" => Ok(PsValue::Str(s.trim_end().to_string())),
            "split" => {
                let sep = args
                    .first()
                    .map(|v| v.to_ps_string())
                    .unwrap_or_else(|| String::from(" "));
                let parts: Vec<PsValue> = if sep.is_empty() {
                    s.split_whitespace()
                        .map(|p| PsValue::Str(p.to_string()))
                        .collect()
                } else {
                    s.split(&sep).map(|p| PsValue::Str(p.to_string())).collect()
                };
                Ok(PsValue::Array(parts))
            }
            "replace" => {
                let old = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                let new = args.get(1).map(|v| v.to_ps_string()).unwrap_or_default();
                Ok(PsValue::Str(s.replace(&old, &new)))
            }
            "substring" => {
                let start = args.first().and_then(|v| v.as_i64()).unwrap_or(0).max(0) as usize;
                let chars: Vec<char> = s.chars().collect();
                if start >= chars.len() {
                    return Ok(PsValue::Str(String::new()));
                }
                let end = if let Some(len) = args.get(1).and_then(|v| v.as_i64()) {
                    (start + (len.max(0) as usize)).min(chars.len())
                } else {
                    chars.len()
                };
                Ok(PsValue::Str(chars[start..end].iter().collect()))
            }
            "contains" => {
                let sub = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                Ok(PsValue::Bool(s.contains(&sub)))
            }
            "startswith" => {
                let sub = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                Ok(PsValue::Bool(s.starts_with(&sub)))
            }
            "endswith" => {
                let sub = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                Ok(PsValue::Bool(s.ends_with(&sub)))
            }
            "indexof" => {
                let sub = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                Ok(PsValue::Int(
                    s.find(&sub).map(|i| i as i64).unwrap_or(-1),
                ))
            }
            "padleft" => {
                let width = args.first().and_then(|v| v.as_i64()).unwrap_or(0).max(0) as usize;
                let ch = args
                    .get(1)
                    .and_then(|v| v.to_ps_string().chars().next())
                    .unwrap_or(' ');
                let len = s.chars().count();
                if len >= width {
                    Ok(PsValue::Str(s))
                } else {
                    let pad: String = core::iter::repeat(ch).take(width - len).collect();
                    Ok(PsValue::Str(format!("{}{}", pad, s)))
                }
            }
            "padright" => {
                let width = args.first().and_then(|v| v.as_i64()).unwrap_or(0).max(0) as usize;
                let ch = args
                    .get(1)
                    .and_then(|v| v.to_ps_string().chars().next())
                    .unwrap_or(' ');
                let len = s.chars().count();
                if len >= width {
                    Ok(PsValue::Str(s))
                } else {
                    let pad: String = core::iter::repeat(ch).take(width - len).collect();
                    Ok(PsValue::Str(format!("{}{}", s, pad)))
                }
            }
            _ => Err(format!("Method '{}' not found on System.String", method)),
        },
        PsValue::Hashtable(map) => match m.as_str() {
            "containskey" | "contains" => {
                let k = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                Ok(PsValue::Bool(
                    map.keys().any(|ek| ek.eq_ignore_ascii_case(&k)),
                ))
            }
            _ => Err(format!("Method '{}' not found on Hashtable", method)),
        },
        PsValue::Array(arr) => match m.as_str() {
            "contains" => {
                let target = args.first().cloned().unwrap_or(PsValue::Null);
                Ok(PsValue::Bool(arr.iter().any(|x| x.ps_eq(&target, false))))
            }
            _ => Err(format!("Method '{}' not found on Array", method)),
        },
        PsValue::Object { ref type_name, .. }
            if type_name == "System.Text.UTF8Encoding" || type_name == "System.Text.ASCIIEncoding" =>
        {
            match m.as_str() {
                "getbytes" => {
                    let s = args.first().map(|v| v.to_ps_string()).unwrap_or_default();
                    Ok(PsValue::Array(
                        s.into_bytes()
                            .into_iter()
                            .map(|b| PsValue::Int(b as i64))
                            .collect(),
                    ))
                }
                "getstring" => {
                    let bytes: Vec<u8> = match args.first() {
                        Some(PsValue::Array(arr)) => {
                            arr.iter().filter_map(|v| v.as_i64().map(|n| n as u8)).collect()
                        }
                        _ => Vec::new(),
                    };
                    Ok(PsValue::Str(String::from_utf8_lossy(&bytes).into_owned()))
                }
                _ => Err(format!("Method '{}' not found on {}", method, type_name)),
            }
        }
        other => Err(format!(
            "Method '{}' not found on {}",
            method,
            other.type_name()
        )),
    }
}

fn eval_cast(type_name: &str, val: PsValue) -> Result<PsValue, String> {
    match type_name.to_ascii_lowercase().as_str() {
        "int" | "int32" | "int64" | "long" => val
            .as_i64()
            .map(PsValue::Int)
            .ok_or_else(|| format!("Cannot convert '{}' to [{}]", val.to_ps_string(), type_name)),
        "double" | "float" | "single" | "decimal" => val
            .as_f64()
            .map(PsValue::Float)
            .ok_or_else(|| format!("Cannot convert '{}' to [{}]", val.to_ps_string(), type_name)),
        "string" | "str" => Ok(PsValue::Str(val.to_ps_string())),
        "bool" | "boolean" => Ok(PsValue::Bool(val.is_truthy())),
        "array" | "object[]" => match val {
            PsValue::Array(a) => Ok(PsValue::Array(a)),
            PsValue::Null => Ok(PsValue::Array(Vec::new())),
            other => Ok(PsValue::Array(vec![other])),
        },
        "pscustomobject" => match val {
            PsValue::Hashtable(map) => Ok(PsValue::Object {
                type_name: String::from("System.Management.Automation.PSCustomObject"),
                props: map.into_iter().collect(),
            }),
            other => Ok(other),
        },
        _ => Ok(val),
    }
}

// ============================================================================
// Built-in Cmdlet Catalog, Argument Helpers & Command Dispatch
// ============================================================================

struct CmdletInfo {
    name: &'static str,
    synopsis: &'static str,
    syntax: &'static str,
}

const BUILTIN_CMDLETS: &[CmdletInfo] = &[
    CmdletInfo { name: "Get-Process", synopsis: "Gets the processes running on the local computer.", syntax: "Get-Process [[-Name] <String[]>]" },
    CmdletInfo { name: "Stop-Process", synopsis: "Stops one or more running processes.", syntax: "Stop-Process [-Id <Int32>] [-Name <String>] [-Force]" },
    CmdletInfo { name: "Start-Process", synopsis: "Starts one or more processes on the local computer.", syntax: "Start-Process [-FilePath] <String> [-ArgumentList <String[]>] [-PassThru]" },
    CmdletInfo { name: "Get-Service", synopsis: "Gets the services on the computer.", syntax: "Get-Service [[-Name] <String[]>]" },
    CmdletInfo { name: "Start-Service", synopsis: "Starts one or more stopped services.", syntax: "Start-Service [-Name] <String>" },
    CmdletInfo { name: "Stop-Service", synopsis: "Stops one or more running services.", syntax: "Stop-Service [-Name] <String>" },
    CmdletInfo { name: "Get-ChildItem", synopsis: "Gets the items and child items in one or more specified locations.", syntax: "Get-ChildItem [[-Path] <String>] [-Filter <String>] [-Recurse] [-File] [-Directory]" },
    CmdletInfo { name: "Set-Location", synopsis: "Sets the current working location to a specified location.", syntax: "Set-Location [[-Path] <String>]" },
    CmdletInfo { name: "Get-Location", synopsis: "Gets information about the current working location.", syntax: "Get-Location" },
    CmdletInfo { name: "Get-Content", synopsis: "Gets the content of the item at the specified location.", syntax: "Get-Content [-Path] <String> [-TotalCount <Int64>] [-Tail <Int64>] [-Raw]" },
    CmdletInfo { name: "Set-Content", synopsis: "Writes new content or replaces the content in a file.", syntax: "Set-Content [-Path] <String> [-Value] <Object>" },
    CmdletInfo { name: "Add-Content", synopsis: "Adds content to the specified items, such as adding words to a file.", syntax: "Add-Content [-Path] <String> [-Value] <Object>" },
    CmdletInfo { name: "New-Item", synopsis: "Creates a new file, directory, or registry key.", syntax: "New-Item [-Path] <String> [-Name <String>] [-ItemType <String>] [-Value <Object>] [-Force]" },
    CmdletInfo { name: "Remove-Item", synopsis: "Deletes the specified items.", syntax: "Remove-Item [-Path] <String> [-Recurse] [-Force]" },
    CmdletInfo { name: "Copy-Item", synopsis: "Copies an item from one location to another.", syntax: "Copy-Item [-Path] <String> [-Destination] <String> [-Recurse]" },
    CmdletInfo { name: "Move-Item", synopsis: "Moves an item from one location to another.", syntax: "Move-Item [-Path] <String> [-Destination] <String>" },
    CmdletInfo { name: "Test-Path", synopsis: "Determines whether all elements of a path exist.", syntax: "Test-Path [-Path] <String> [-PathType <Leaf|Container|Any>]" },
    CmdletInfo { name: "Join-Path", synopsis: "Combines a path and a child path into a single path.", syntax: "Join-Path [-Path] <String> [-ChildPath] <String>" },
    CmdletInfo { name: "Split-Path", synopsis: "Returns the specified part of a path.", syntax: "Split-Path [-Path] <String> [-Parent] [-Leaf] [-Qualifier] [-NoQualifier]" },
    CmdletInfo { name: "Get-ItemProperty", synopsis: "Gets the properties of a specified registry key or item.", syntax: "Get-ItemProperty [-Path] <String> [[-Name] <String>]" },
    CmdletInfo { name: "Set-ItemProperty", synopsis: "Creates or changes the value of a property of an item.", syntax: "Set-ItemProperty [-Path] <String> [-Name] <String> [-Value] <Object>" },
    CmdletInfo { name: "Where-Object", synopsis: "Selects objects from a collection based on their property values.", syntax: "Where-Object [-FilterScript] <ScriptBlock>" },
    CmdletInfo { name: "Select-Object", synopsis: "Selects objects or object properties.", syntax: "Select-Object [[-Property] <Object[]>] [-First <Int32>] [-Last <Int32>] [-Skip <Int32>] [-ExpandProperty <String>] [-Unique]" },
    CmdletInfo { name: "Sort-Object", synopsis: "Sorts objects by property values.", syntax: "Sort-Object [[-Property] <Object[]>] [-Descending] [-Unique]" },
    CmdletInfo { name: "ForEach-Object", synopsis: "Performs an operation against each item in a collection of input objects.", syntax: "ForEach-Object [-Process] <ScriptBlock> [-Begin <ScriptBlock>] [-End <ScriptBlock>]" },
    CmdletInfo { name: "Measure-Object", synopsis: "Calculates the numeric properties of objects, and characters, words, and lines in strings.", syntax: "Measure-Object [[-Property] <String>] [-Sum] [-Average] [-Minimum] [-Maximum] [-Line] [-Word] [-Character]" },
    CmdletInfo { name: "Group-Object", synopsis: "Groups objects that contain the same value for specified properties.", syntax: "Group-Object [[-Property] <String>] [-NoElement]" },
    CmdletInfo { name: "Format-Table", synopsis: "Formats the output as a table.", syntax: "Format-Table [[-Property] <Object[]>] [-AutoSize] [-HideTableHeaders]" },
    CmdletInfo { name: "Format-List", synopsis: "Formats the output as a list of properties.", syntax: "Format-List [[-Property] <Object[]>]" },
    CmdletInfo { name: "Out-String", synopsis: "Outputs input objects as a string.", syntax: "Out-String [-Stream]" },
    CmdletInfo { name: "Out-Null", synopsis: "Deletes output instead of sending it down the pipeline.", syntax: "Out-Null" },
    CmdletInfo { name: "ConvertTo-Json", synopsis: "Converts an object to a JSON-formatted string.", syntax: "ConvertTo-Json [-Depth <Int32>] [-Compress]" },
    CmdletInfo { name: "ConvertFrom-Json", synopsis: "Converts a JSON-formatted string to a custom object or hash table.", syntax: "ConvertFrom-Json [-InputObject <String>]" },
    CmdletInfo { name: "ConvertTo-Csv", synopsis: "Converts objects into a series of character-separated value strings.", syntax: "ConvertTo-Csv [-Delimiter <Char>] [-NoTypeInformation]" },
    CmdletInfo { name: "Write-Output", synopsis: "Sends the specified objects to the next command in the pipeline.", syntax: "Write-Output [-InputObject] <Object[]>" },
    CmdletInfo { name: "Write-Host", synopsis: "Writes customized output to a host with optional foreground/background color.", syntax: "Write-Host [[-Object] <Object>] [-ForegroundColor <Color>] [-BackgroundColor <Color>] [-NoNewline]" },
    CmdletInfo { name: "Clear-Host", synopsis: "Clears the display in the host program.", syntax: "Clear-Host" },
    CmdletInfo { name: "Get-Date", synopsis: "Gets the current date and time.", syntax: "Get-Date [-Format <String>]" },
    CmdletInfo { name: "Get-Random", synopsis: "Gets a random number, or selects objects randomly from a collection.", syntax: "Get-Random [-Minimum <Int32>] [-Maximum <Int32>] [-Count <Int32>]" },
    CmdletInfo { name: "Get-Command", synopsis: "Gets all commands.", syntax: "Get-Command [[-Name] <String>]" },
    CmdletInfo { name: "Get-Help", synopsis: "Displays information about PowerShell commands and concepts.", syntax: "Get-Help [[-Name] <String>]" },
    CmdletInfo { name: "Get-Alias", synopsis: "Gets the aliases for the current session.", syntax: "Get-Alias [[-Name] <String>]" },
    CmdletInfo { name: "Get-History", synopsis: "Gets a list of the commands entered during the current session.", syntax: "Get-History [[-Count] <Int32>]" },
    CmdletInfo { name: "Get-Host", synopsis: "Gets an object that represents the current host program.", syntax: "Get-Host" },
    CmdletInfo { name: "Get-ComputerInfo", synopsis: "Gets a consolidated object of system and operating system properties.", syntax: "Get-ComputerInfo" },
    CmdletInfo { name: "Get-CimInstance", synopsis: "Gets the CIM instances of a class from a CIM server.", syntax: "Get-CimInstance [-ClassName] <String>" },
    CmdletInfo { name: "Get-WmiObject", synopsis: "Gets instances of WMI classes or information about the available classes.", syntax: "Get-WmiObject [-Class] <String>" },
    CmdletInfo { name: "Get-NetAdapter", synopsis: "Gets the basic network adapter properties.", syntax: "Get-NetAdapter [[-Name] <String>]" },
    CmdletInfo { name: "Get-NetIPAddress", synopsis: "Gets the IP address configuration.", syntax: "Get-NetIPAddress [[-InterfaceAlias] <String>]" },
    CmdletInfo { name: "Test-Connection", synopsis: "Sends ICMP echo request packets (pings) to one or more computers.", syntax: "Test-Connection [-ComputerName] <String> [-Count <Int32>] [-Quiet]" },
    CmdletInfo { name: "Select-String", synopsis: "Finds text in strings and files.", syntax: "Select-String [-Pattern] <String> [-Path <String>] [-SimpleMatch] [-CaseSensitive] [-NotMatch]" },
    CmdletInfo { name: "Get-Variable", synopsis: "Gets the variables in the current console.", syntax: "Get-Variable [[-Name] <String>] [-ValueOnly]" },
    CmdletInfo { name: "Set-Variable", synopsis: "Sets the value of a variable.", syntax: "Set-Variable [-Name] <String> [-Value] <Object>" },
    CmdletInfo { name: "Remove-Variable", synopsis: "Deletes a variable and its value.", syntax: "Remove-Variable [-Name] <String>" },
    CmdletInfo { name: "New-Object", synopsis: "Creates an instance of a .NET or custom PSObject.", syntax: "New-Object [-TypeName] <String> [-Property <Hashtable>]" },
    CmdletInfo { name: "Exit", synopsis: "Exits the current PowerShell session.", syntax: "Exit [ExitCode]" },
];

struct EvalArgs {
    named: Vec<(String, Option<PsValue>)>,
    positional: Vec<PsValue>,
    scriptblocks: Vec<(Option<String>, Vec<Stmt>)>,
}

impl EvalArgs {
    fn has_flag(&self, names: &[&str]) -> bool {
        self.named
            .iter()
            .any(|(k, _)| names.iter().any(|n| k.eq_ignore_ascii_case(n)))
    }

    fn get_named(&self, names: &[&str]) -> Option<&PsValue> {
        for (k, v) in &self.named {
            if names.iter().any(|n| k.eq_ignore_ascii_case(n)) {
                return v.as_ref();
            }
        }
        None
    }

    fn get_str(&self, names: &[&str], pos_idx: usize) -> Option<String> {
        if let Some(v) = self.get_named(names) {
            return Some(v.to_ps_string());
        }
        self.positional.get(pos_idx).map(|v| v.to_ps_string())
    }

    fn get_i64(&self, names: &[&str], pos_idx: Option<usize>) -> Option<i64> {
        if let Some(v) = self.get_named(names) {
            return v.as_i64();
        }
        pos_idx.and_then(|i| self.positional.get(i).and_then(|v| v.as_i64()))
    }

    fn get_prop_list(&self, names: &[&str], pos_idx: usize) -> Option<Vec<String>> {
        let val = self
            .get_named(names)
            .or_else(|| self.positional.get(pos_idx))?;
        let mut out = Vec::new();
        match val {
            PsValue::Array(items) => {
                for item in items {
                    for part in item.to_ps_string().split(',') {
                        let t = part.trim();
                        if !t.is_empty() {
                            out.push(t.to_string());
                        }
                    }
                }
            }
            other => {
                for part in other.to_ps_string().split(',') {
                    let t = part.trim();
                    if !t.is_empty() {
                        out.push(t.to_string());
                    }
                }
            }
        }
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }
}

impl PowerShellEngine {
    fn eval_command_args(
        &mut self,
        args: &[CmdArg],
        ctx: &mut ExecCtx,
    ) -> Result<EvalArgs, String> {
        let mut named = Vec::new();
        let mut positional = Vec::new();
        let mut scriptblocks = Vec::new();

        for arg in args {
            match arg {
                CmdArg::Named(k, Some(Expr::ScriptBlock(stmts))) => {
                    scriptblocks.push((Some(k.clone()), stmts.clone()));
                    named.push((k.clone(), None));
                }
                CmdArg::Named(k, Some(expr)) => {
                    let v = self.eval_expr(expr, ctx)?;
                    named.push((k.clone(), Some(v)));
                }
                CmdArg::Named(k, None) => {
                    named.push((k.clone(), None));
                }
                CmdArg::Positional(Expr::ScriptBlock(stmts)) => {
                    scriptblocks.push((None, stmts.clone()));
                }
                CmdArg::Positional(expr) => {
                    let v = self.eval_expr(expr, ctx)?;
                    positional.push(v);
                }
            }
        }

        Ok(EvalArgs {
            named,
            positional,
            scriptblocks,
        })
    }

    fn eval_command(
        &mut self,
        cmd: &CommandCall,
        input: Vec<PsValue>,
        ctx: &mut ExecCtx,
    ) -> Result<Vec<PsValue>, String> {
        let raw_lower = cmd.name.to_ascii_lowercase();

        // 1. Check user-defined functions first
        if let Some(func) = self.functions.get(&raw_lower).cloned() {
            let eargs = self.eval_command_args(&cmd.args, ctx)?;
            return self.invoke_user_function(&func, &eargs, input, ctx);
        }

        // 2. Resolve aliases
        let is_mkdir_alias = raw_lower == "mkdir" || raw_lower == "md";
        let resolved = self
            .aliases
            .get(&raw_lower)
            .cloned()
            .unwrap_or_else(|| cmd.name.clone());
        let canonical = resolved.to_ascii_lowercase();

        let eargs = self.eval_command_args(&cmd.args, ctx)?;

        match canonical.as_str() {
            // ---- Process & Service ----
            "get-process" => self.cmd_get_process(&eargs),
            "stop-process" => self.cmd_stop_process(&eargs, &input),
            "start-process" => self.cmd_start_process(&eargs),
            "get-service" => self.cmd_get_service(&eargs),
            "start-service" => self.cmd_set_service_status(&eargs, &input, "Running"),
            "stop-service" => self.cmd_set_service_status(&eargs, &input, "Stopped"),

            // ---- Filesystem VFS & Registry ----
            "get-childitem" => self.cmd_get_child_item(&eargs),
            "set-location" => self.cmd_set_location(&eargs),
            "get-location" => Ok(vec![PsValue::object(
                "System.Management.Automation.PathInfo",
                vec![("Path", PsValue::Str(self.cwd.clone()))],
            )]),
            "get-content" => self.cmd_get_content(&eargs),
            "set-content" => self.cmd_set_content(&eargs, &input, false),
            "add-content" => self.cmd_set_content(&eargs, &input, true),
            "new-item" => self.cmd_new_item(&eargs, is_mkdir_alias),
            "remove-item" => self.cmd_remove_item(&eargs),
            "copy-item" => self.cmd_copy_item(&eargs),
            "move-item" => self.cmd_move_item(&eargs),
            "test-path" => self.cmd_test_path(&eargs),
            "join-path" => self.cmd_join_path(&eargs),
            "split-path" => self.cmd_split_path(&eargs),
            "get-itemproperty" => self.cmd_get_item_property(&eargs),
            "set-itemproperty" => self.cmd_set_item_property(&eargs),

            // ---- Object Pipeline & Formatting ----
            "where-object" => self.cmd_where_object(&eargs, input, ctx),
            "select-object" => self.cmd_select_object(&eargs, input),
            "sort-object" => self.cmd_sort_object(&eargs, input),
            "foreach-object" => self.cmd_foreach_object(&eargs, input, ctx),
            "measure-object" => self.cmd_measure_object(&eargs, &input),
            "group-object" => self.cmd_group_object(&eargs, &input),
            "format-table" => {
                let props = eargs.get_prop_list(&["Property"], 0);
                let hide = eargs.has_flag(&["HideTableHeaders"]);
                let text = format_table(&input, props.as_deref(), hide);
                Ok(vec![PsValue::Str(text)])
            }
            "format-list" => {
                let props = eargs.get_prop_list(&["Property"], 0);
                let text = format_list(&input, props.as_deref());
                Ok(vec![PsValue::Str(text)])
            }
            "out-string" => {
                if eargs.has_flag(&["Stream"]) {
                    Ok(input
                        .iter()
                        .map(|v| PsValue::Str(v.to_ps_string()))
                        .collect())
                } else {
                    Ok(vec![PsValue::Str(format_default_output(&input))])
                }
            }
            "out-null" => Ok(Vec::new()),
            "convertto-json" => {
                let depth = eargs.get_i64(&["Depth"], None).unwrap_or(2).clamp(1, 16) as usize;
                let compress = eargs.has_flag(&["Compress"]);
                let val = if let Some(v) = eargs.get_named(&["InputObject"]).or_else(|| eargs.positional.first()) {
                    v.clone()
                } else {
                    collapse_pipeline_to_value(input)
                };
                Ok(vec![PsValue::Str(convert_to_json(&val, depth, compress))])
            }
            "convertfrom-json" => {
                let raw = if let Some(v) = eargs.get_named(&["InputObject"]).or_else(|| eargs.positional.first()) {
                    v.to_ps_string()
                } else {
                    input
                        .iter()
                        .map(|v| v.to_ps_string())
                        .collect::<Vec<_>>()
                        .join("\n")
                };
                let parsed = convert_from_json(&raw)?;
                Ok(vec![parsed])
            }
            "convertto-csv" => {
                let delim = eargs
                    .get_named(&["Delimiter"])
                    .and_then(|v| v.to_ps_string().chars().next())
                    .unwrap_or(',');
                let no_type = eargs.has_flag(&["NoTypeInformation"]);
                let text = convert_to_csv(&input, delim, no_type);
                Ok(vec![PsValue::Str(text)])
            }

            // ---- System, Network & Utility ----
            "write-output" => {
                if let Some(v) = eargs.get_named(&["InputObject"]) {
                    Ok(vec![v.clone()])
                } else if !eargs.positional.is_empty() {
                    let mut out = Vec::new();
                    for item in eargs.positional {
                        out.push(item);
                    }
                    Ok(out)
                } else {
                    Ok(input)
                }
            }
            "write-host" => {
                let fg = eargs
                    .get_named(&["ForegroundColor"])
                    .and_then(|v| PsColor::from_name(&v.to_ps_string()));
                let bg = eargs
                    .get_named(&["BackgroundColor"])
                    .and_then(|v| PsColor::from_name(&v.to_ps_string()));
                let no_newline = eargs.has_flag(&["NoNewline"]);
                let sep = eargs
                    .get_named(&["Separator"])
                    .map(|v| v.to_ps_string())
                    .unwrap_or_else(|| String::from(" "));
                let text = if let Some(v) = eargs.get_named(&["Object"]) {
                    v.to_ps_string()
                } else if !eargs.positional.is_empty() {
                    eargs
                        .positional
                        .iter()
                        .map(|v| v.to_ps_string())
                        .collect::<Vec<_>>()
                        .join(&sep)
                } else {
                    input
                        .iter()
                        .map(|v| v.to_ps_string())
                        .collect::<Vec<_>>()
                        .join(&sep)
                };
                ctx.spans.push(PsOutputSpan {
                    text,
                    fg,
                    bg,
                    is_error: false,
                    newline: !no_newline,
                });
                Ok(Vec::new())
            }
            "clear-host" => {
                ctx.clear_screen = true;
                Ok(Vec::new())
            }
            "get-date" => self.cmd_get_date(&eargs),
            "get-random" => self.cmd_get_random(&eargs, &input),
            "get-command" => self.cmd_get_command(&eargs),
            "get-help" => self.cmd_get_help(&eargs),
            "get-alias" => self.cmd_get_alias(&eargs),
            "get-history" => self.cmd_get_history(&eargs),
            "get-host" => Ok(vec![PsValue::object(
                "System.Management.Automation.Internal.Host.InternalHost",
                vec![
                    ("Name", PsValue::Str(String::from("ConsoleHost"))),
                    ("Version", PsValue::Str(String::from("7.4.6"))),
                    (
                        "InstanceId",
                        PsValue::Str(String::from("a1b2c3d4-e5f6-4789-a012-3456789abcde")),
                    ),
                    ("CurrentCulture", PsValue::Str(String::from("en-US"))),
                    ("CurrentUICulture", PsValue::Str(String::from("en-US"))),
                ],
            )]),
            "get-computerinfo" => self.cmd_get_computer_info(),
            "get-ciminstance" | "get-wmiobject" => self.cmd_get_cim_instance(&eargs),
            "get-netadapter" => self.cmd_get_net_adapter(&eargs),
            "get-netipaddress" => self.cmd_get_net_ip_address(&eargs),
            "test-connection" => self.cmd_test_connection(&eargs),
            "select-string" => self.cmd_select_string(&eargs, &input),
            "get-variable" => self.cmd_get_variable(&eargs),
            "set-variable" => self.cmd_set_variable(&eargs),
            "remove-variable" => self.cmd_remove_variable(&eargs),
            "new-object" => self.cmd_new_object(&eargs),
            "exit" => {
                ctx.should_exit = true;
                ctx.exit_code = eargs.get_i64(&["Code"], Some(0)).unwrap_or(0) as i32;
                self.last_exit_code = ctx.exit_code;
                Ok(Vec::new())
            }
            _ => Err(format!(
                "The term '{}' is not recognized as the name of a cmdlet, function, script file, or operable program.",
                cmd.name
            )),
        }
    }

    fn invoke_user_function(
        &mut self,
        func: &UserFunction,
        eargs: &EvalArgs,
        input: Vec<PsValue>,
        ctx: &mut ExecCtx,
    ) -> Result<Vec<PsValue>, String> {
        ctx.depth += 1;
        let mut scope = BTreeMap::new();
        // Flatten single array positional arg if user called `Func(1, 2)` and there are >1 params
        let flat_pos: Vec<PsValue> = if eargs.positional.len() == 1 && func.params.len() > 1 {
            if let PsValue::Array(items) = &eargs.positional[0] {
                items.clone()
            } else {
                eargs.positional.clone()
            }
        } else {
            eargs.positional.clone()
        };

        for (idx, pname) in func.params.iter().enumerate() {
            let val = eargs
                .get_named(&[pname.as_str()])
                .cloned()
                .or_else(|| flat_pos.get(idx).cloned())
                .unwrap_or(PsValue::Null);
            scope.insert(pname.to_ascii_lowercase(), (pname.clone(), val));
        }
        scope.insert(
            String::from("args"),
            (String::from("args"), PsValue::Array(flat_pos)),
        );
        scope.insert(
            String::from("input"),
            (String::from("input"), PsValue::Array(input)),
        );
        self.vars.push(scope);

        let res = self.eval_stmts(&func.body, ctx);
        self.vars.pop();
        ctx.depth -= 1;

        match res? {
            (mut vals, FlowSignal::Return(ret)) => {
                vals.extend(ret);
                Ok(vals)
            }
            (vals, _) => Ok(vals),
        }
    }

    // ---- Process & Service Cmdlets ----

    fn cmd_get_process(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let pattern = eargs.get_str(&["Name"], 0);
        let id_filter = eargs.get_i64(&["Id"], None);
        let mut out = Vec::new();
        for p in &self.processes {
            if let Some(id) = id_filter {
                if p.id as i64 != id {
                    continue;
                }
            }
            if let Some(ref pat) = pattern {
                if !wildcard_match(&p.name, pat, false) {
                    continue;
                }
            }
            out.push(p.to_ps_value());
        }
        Ok(out)
    }

    fn cmd_stop_process(
        &mut self,
        eargs: &EvalArgs,
        input: &[PsValue],
    ) -> Result<Vec<PsValue>, String> {
        let mut target_ids: Vec<u32> = Vec::new();
        if let Some(id) = eargs.get_i64(&["Id"], None) {
            target_ids.push(id as u32);
        }
        let name_pat = eargs.get_str(&["Name"], 0);
        for item in input {
            if let Some(id) = item.get_prop("Id").and_then(|v| v.as_i64()) {
                target_ids.push(id as u32);
            }
        }
        let before = self.processes.len();
        self.processes.retain(|p| {
            if target_ids.contains(&p.id) {
                return false;
            }
            if let Some(ref pat) = name_pat {
                if wildcard_match(&p.name, pat, false) {
                    return false;
                }
            }
            true
        });
        if self.processes.len() == before && (!target_ids.is_empty() || name_pat.is_some()) {
            return Err(String::from("Cannot find a process with the specified criteria"));
        }
        Ok(Vec::new())
    }

    fn cmd_start_process(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let file = eargs
            .get_str(&["FilePath"], 0)
            .ok_or_else(|| String::from("Start-Process requires -FilePath"))?;
        let leaf = path_leaf(&file);
        let proc_name = leaf
            .strip_suffix(".exe")
            .or_else(|| leaf.strip_suffix(".EXE"))
            .unwrap_or(&leaf)
            .to_string();
        let pid = self.next_pid;
        self.next_pid += 4;
        let full_path = if file.contains('\\') {
            file
        } else {
            format!("C:\\Windows\\System32\\{}.exe", proc_name)
        };
        let proc_entry = PsProcess {
            id: pid,
            name: proc_name,
            handles: 120,
            npm_kb: 8,
            pm_kb: 4096,
            ws_mb: 12.5,
            cpu_sec: 0.05,
            session_id: 1,
            path: full_path,
        };
        let val = proc_entry.to_ps_value();
        self.processes.push(proc_entry);
        if eargs.has_flag(&["PassThru"]) {
            Ok(vec![val])
        } else {
            Ok(Vec::new())
        }
    }

    fn cmd_get_service(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let pattern = eargs.get_str(&["Name"], 0);
        let mut out = Vec::new();
        for s in &self.services {
            if let Some(ref pat) = pattern {
                if !wildcard_match(&s.name, pat, false)
                    && !wildcard_match(&s.display_name, pat, false)
                {
                    continue;
                }
            }
            out.push(s.to_ps_value());
        }
        Ok(out)
    }

    fn cmd_set_service_status(
        &mut self,
        eargs: &EvalArgs,
        input: &[PsValue],
        new_status: &str,
    ) -> Result<Vec<PsValue>, String> {
        let mut names: Vec<String> = Vec::new();
        if let Some(n) = eargs.get_str(&["Name"], 0) {
            names.push(n);
        }
        for item in input {
            if let Some(n) = item.get_prop("Name") {
                names.push(n.to_ps_string());
            }
        }
        let mut changed = 0usize;
        for svc in &mut self.services {
            if names.iter().any(|pat| wildcard_match(&svc.name, pat, false)) {
                svc.status = new_status.to_string();
                changed += 1;
            }
        }
        if changed == 0 && !names.is_empty() {
            return Err(format!("Cannot find any service with name '{}'", names[0]));
        }
        Ok(Vec::new())
    }

    // ---- Filesystem VFS & Registry Cmdlets ----

    fn cmd_get_child_item(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let raw_path = eargs
            .get_str(&["Path"], 0)
            .unwrap_or_else(|| self.cwd.clone());
        let filter = eargs.get_str(&["Filter"], 1);
        let recurse = eargs.has_flag(&["Recurse"]);
        let only_files = eargs.has_flag(&["File"]);
        let only_dirs = eargs.has_flag(&["Directory"]);

        let norm = normalize_ps_path(&raw_path, &self.cwd, &self.home);
        if is_registry_path(&norm) {
            let prefix = if norm.ends_with('\\') {
                norm.clone()
            } else {
                format!("{}\\", norm)
            };
            let mut out = Vec::new();
            for (k, rk) in &self.registry {
                if let Some(rest) = strip_prefix_ci(k, &prefix) {
                    if rest.is_empty() {
                        continue;
                    }
                    if !recurse && rest.contains('\\') {
                        continue;
                    }
                    let name = path_leaf(k);
                    if let Some(ref f) = filter {
                        if !wildcard_match(&name, f, false) {
                            continue;
                        }
                    }
                    let prop_names: Vec<String> = rk.values.keys().cloned().collect();
                    out.push(PsValue::object(
                        "Microsoft.Win32.RegistryKey",
                        vec![
                            ("Name", PsValue::Str(k.clone())),
                            ("PSChildName", PsValue::Str(name)),
                            ("Property", PsValue::Str(prop_names.join(", "))),
                        ],
                    ));
                }
            }
            return Ok(out);
        }

        // Check if path itself is a single file
        if let Some(key) = self.vfs_find_key(&norm) {
            if let Some(entry) = self.vfs.get(&key) {
                if !entry.is_dir {
                    return Ok(vec![vfs_entry_to_ps_value(&key, entry)]);
                }
            }
        } else {
            return Err(format!("Cannot find path '{}' because it does not exist.", norm));
        }

        let prefix = if norm.ends_with('\\') {
            norm.clone()
        } else {
            format!("{}\\", norm)
        };
        let mut out = Vec::new();
        for (k, entry) in &self.vfs {
            if let Some(rest) = strip_prefix_ci(k, &prefix) {
                if rest.is_empty() {
                    continue;
                }
                if !recurse && rest.contains('\\') {
                    continue;
                }
                if only_files && entry.is_dir {
                    continue;
                }
                if only_dirs && !entry.is_dir {
                    continue;
                }
                let name = path_leaf(k);
                if let Some(ref f) = filter {
                    if !wildcard_match(&name, f, false) {
                        continue;
                    }
                }
                out.push(vfs_entry_to_ps_value(k, entry));
            }
        }
        Ok(out)
    }

    fn cmd_set_location(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let raw = eargs
            .get_str(&["Path"], 0)
            .unwrap_or_else(|| self.home.clone());
        let norm = normalize_ps_path(&raw, &self.cwd, &self.home);
        if is_registry_path(&norm) {
            if let Some(rk) = self.reg_find_key(&norm) {
                self.cwd = rk;
                return Ok(Vec::new());
            }
            return Err(format!("Cannot find registry path '{}'", norm));
        }
        if let Some(key) = self.vfs_find_key(&norm) {
            if self.vfs.get(&key).map_or(false, |e| e.is_dir) {
                self.cwd = key;
                return Ok(Vec::new());
            }
            return Err(format!("Cannot set location to file '{}'", key));
        }
        Err(format!("Cannot find path '{}' because it does not exist.", norm))
    }

    fn cmd_get_content(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let raw = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Get-Content requires -Path"))?;
        let norm = normalize_ps_path(&raw, &self.cwd, &self.home);
        let key = self
            .vfs_find_key(&norm)
            .ok_or_else(|| format!("Cannot find path '{}' because it does not exist.", norm))?;
        let entry = &self.vfs[&key];
        if entry.is_dir {
            return Err(format!("Cannot read content of directory '{}'", key));
        }
        if eargs.has_flag(&["Raw"]) {
            return Ok(vec![PsValue::Str(entry.content.clone())]);
        }
        let mut lines: Vec<PsValue> = entry
            .content
            .lines()
            .map(|l| PsValue::Str(l.to_string()))
            .collect();
        if let Some(head) = eargs.get_i64(&["TotalCount", "Head", "First"], None) {
            lines.truncate(head.max(0) as usize);
        }
        if let Some(tail) = eargs.get_i64(&["Tail", "Last"], None) {
            let t = tail.max(0) as usize;
            if t < lines.len() {
                lines = lines.split_off(lines.len() - t);
            }
        }
        Ok(lines)
    }

    fn cmd_set_content(
        &mut self,
        eargs: &EvalArgs,
        input: &[PsValue],
        append: bool,
    ) -> Result<Vec<PsValue>, String> {
        let raw = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Set-Content/Add-Content requires -Path"))?;
        let norm = normalize_ps_path(&raw, &self.cwd, &self.home);

        let content = if let Some(val) = eargs
            .get_named(&["Value"])
            .or_else(|| eargs.positional.get(1))
        {
            match val {
                PsValue::Array(items) => items
                    .iter()
                    .map(|v| v.to_ps_string())
                    .collect::<Vec<_>>()
                    .join("\n"),
                other => other.to_ps_string(),
            }
        } else if !input.is_empty() {
            input
                .iter()
                .map(|v| v.to_ps_string())
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            String::new()
        };

        if append {
            self.vfs_append_file(&norm, &content)?;
        } else {
            self.vfs_write_file(&norm, &content)?;
        }
        Ok(Vec::new())
    }

    fn cmd_new_item(
        &mut self,
        eargs: &EvalArgs,
        default_dir: bool,
    ) -> Result<Vec<PsValue>, String> {
        let base = eargs.get_str(&["Path"], 0);
        let name = eargs.get_named(&["Name"]).map(|v| v.to_ps_string());
        let combined = match (base, name) {
            (Some(b), Some(n)) => format!("{}\\{}", b.trim_end_matches('\\'), n),
            (Some(b), None) => b,
            (None, Some(n)) => n,
            (None, None) => return Err(String::from("New-Item requires -Path or -Name")),
        };
        let norm = normalize_ps_path(&combined, &self.cwd, &self.home);
        if is_registry_path(&norm) {
            self.registry
                .entry(norm.clone())
                .or_insert_with(|| RegKey {
                    values: BTreeMap::new(),
                });
            return Ok(vec![PsValue::object(
                "Microsoft.Win32.RegistryKey",
                vec![("Name", PsValue::Str(norm))],
            )]);
        }
        let item_type = eargs
            .get_named(&["ItemType"])
            .map(|v| v.to_ps_string())
            .unwrap_or_else(|| {
                if default_dir {
                    String::from("Directory")
                } else {
                    String::from("File")
                }
            });
        let is_dir = item_type.eq_ignore_ascii_case("Directory")
            || item_type.eq_ignore_ascii_case("Dir");
        let val = eargs
            .get_named(&["Value"])
            .map(|v| v.to_ps_string())
            .unwrap_or_default();
        self.vfs_ensure_parents(&norm);
        let entry = VfsEntry {
            is_dir,
            content: if is_dir { String::new() } else { val },
            modified: String::from("2026-12-13 10:00:00"),
        };
        let obj = vfs_entry_to_ps_value(&norm, &entry);
        self.vfs.insert(norm, entry);
        Ok(vec![obj])
    }

    fn cmd_remove_item(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let raw = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Remove-Item requires -Path"))?;
        let norm = normalize_ps_path(&raw, &self.cwd, &self.home);
        if is_registry_path(&norm) {
            let prefix = format!("{}\\", norm);
            let keys: Vec<String> = self
                .registry
                .keys()
                .filter(|k| k.eq_ignore_ascii_case(&norm) || strip_prefix_ci(k, &prefix).is_some())
                .cloned()
                .collect();
            if keys.is_empty() {
                return Err(format!("Cannot find registry path '{}'", norm));
            }
            for k in keys {
                self.registry.remove(&k);
            }
            return Ok(Vec::new());
        }
        let prefix = format!("{}\\", norm);
        let keys: Vec<String> = self
            .vfs
            .keys()
            .filter(|k| k.eq_ignore_ascii_case(&norm) || strip_prefix_ci(k, &prefix).is_some())
            .cloned()
            .collect();
        if keys.is_empty() {
            return Err(format!("Cannot find path '{}' because it does not exist.", norm));
        }
        for k in keys {
            self.vfs.remove(&k);
        }
        Ok(Vec::new())
    }

    fn cmd_copy_item(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let src_raw = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Copy-Item requires -Path"))?;
        let dst_raw = eargs
            .get_str(&["Destination"], 1)
            .ok_or_else(|| String::from("Copy-Item requires -Destination"))?;
        let src = normalize_ps_path(&src_raw, &self.cwd, &self.home);
        let mut dst = normalize_ps_path(&dst_raw, &self.cwd, &self.home);
        let src_key = self
            .vfs_find_key(&src)
            .ok_or_else(|| format!("Cannot find path '{}'", src))?;
        let entry = self.vfs[&src_key].clone();
        if let Some(dk) = self.vfs_find_key(&dst) {
            if self.vfs[&dk].is_dir && !entry.is_dir {
                dst = format!("{}\\{}", dk.trim_end_matches('\\'), path_leaf(&src_key));
            }
        }
        self.vfs_ensure_parents(&dst);
        self.vfs.insert(dst, entry);
        Ok(Vec::new())
    }

    fn cmd_move_item(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let src_raw = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Move-Item requires -Path"))?;
        let dst_raw = eargs
            .get_str(&["Destination"], 1)
            .ok_or_else(|| String::from("Move-Item requires -Destination"))?;
        let src = normalize_ps_path(&src_raw, &self.cwd, &self.home);
        let mut dst = normalize_ps_path(&dst_raw, &self.cwd, &self.home);
        let src_key = self
            .vfs_find_key(&src)
            .ok_or_else(|| format!("Cannot find path '{}'", src))?;
        let entry = self.vfs.remove(&src_key).expect("src_key exists");
        if let Some(dk) = self.vfs_find_key(&dst) {
            if self.vfs[&dk].is_dir && !entry.is_dir {
                dst = format!("{}\\{}", dk.trim_end_matches('\\'), path_leaf(&src_key));
            }
        }
        self.vfs_ensure_parents(&dst);
        self.vfs.insert(dst, entry);
        Ok(Vec::new())
    }

    fn cmd_test_path(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let raw = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Test-Path requires -Path"))?;
        let path_type = eargs
            .get_named(&["PathType"])
            .map(|v| v.to_ps_string())
            .unwrap_or_else(|| String::from("Any"));
        let norm = normalize_ps_path(&raw, &self.cwd, &self.home);
        if is_registry_path(&norm) {
            return Ok(vec![PsValue::Bool(self.reg_find_key(&norm).is_some())]);
        }
        let exists = if let Some(k) = self.vfs_find_key(&norm) {
            let entry = &self.vfs[&k];
            match path_type.to_ascii_lowercase().as_str() {
                "leaf" => !entry.is_dir,
                "container" => entry.is_dir,
                _ => true,
            }
        } else {
            false
        };
        Ok(vec![PsValue::Bool(exists)])
    }

    fn cmd_join_path(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let p = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Join-Path requires -Path"))?;
        let child = eargs
            .get_str(&["ChildPath"], 1)
            .ok_or_else(|| String::from("Join-Path requires -ChildPath"))?;
        let joined = format!(
            "{}\\{}",
            p.trim_end_matches(&['\\', '/'][..]),
            child.trim_start_matches(&['\\', '/'][..])
        );
        Ok(vec![PsValue::Str(joined)])
    }

    fn cmd_split_path(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let p = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Split-Path requires -Path"))?;
        let out = if eargs.has_flag(&["Leaf"]) {
            path_leaf(&p)
        } else if eargs.has_flag(&["Qualifier"]) {
            let (pref, _) = split_drive_prefix(&p);
            pref.trim_end_matches('\\').to_string()
        } else if eargs.has_flag(&["NoQualifier"]) {
            let (_, rest) = split_drive_prefix(&p);
            format!("\\{}", rest)
        } else {
            path_parent(&p)
        };
        Ok(vec![PsValue::Str(out)])
    }

    fn cmd_get_item_property(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let raw = eargs
            .get_str(&["Path"], 0)
            .unwrap_or_else(|| self.cwd.clone());
        let prop_name = eargs.get_str(&["Name"], 1);
        let norm = normalize_ps_path(&raw, &self.cwd, &self.home);

        if is_registry_path(&norm) {
            let key = self
                .reg_find_key(&norm)
                .ok_or_else(|| format!("Cannot find registry path '{}'", norm))?;
            let rk = &self.registry[&key];
            let mut props = Vec::new();
            if let Some(ref pn) = prop_name {
                for (k, v) in &rk.values {
                    if wildcard_match(k, pn, false) {
                        props.push((k.clone(), v.clone()));
                    }
                }
            } else {
                for (k, v) in &rk.values {
                    props.push((k.clone(), v.clone()));
                }
            }
            props.push((String::from("PSPath"), PsValue::Str(key)));
            return Ok(vec![PsValue::Object {
                type_name: String::from("System.Management.Automation.PSCustomObject"),
                props,
            }]);
        }

        let key = self
            .vfs_find_key(&norm)
            .ok_or_else(|| format!("Cannot find path '{}'", norm))?;
        Ok(vec![vfs_entry_to_ps_value(&key, &self.vfs[&key])])
    }

    fn cmd_set_item_property(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let raw = eargs
            .get_str(&["Path"], 0)
            .ok_or_else(|| String::from("Set-ItemProperty requires -Path"))?;
        let name = eargs
            .get_str(&["Name"], 1)
            .ok_or_else(|| String::from("Set-ItemProperty requires -Name"))?;
        let val = eargs
            .get_named(&["Value"])
            .or_else(|| eargs.positional.get(2))
            .cloned()
            .unwrap_or(PsValue::Null);
        let norm = normalize_ps_path(&raw, &self.cwd, &self.home);
        if is_registry_path(&norm) {
            let key = self.reg_find_key(&norm).unwrap_or(norm);
            let rk = self.registry.entry(key).or_insert_with(|| RegKey {
                values: BTreeMap::new(),
            });
            rk.values.insert(name, val);
            return Ok(Vec::new());
        }
        Err(format!("Set-ItemProperty is only supported on Registry paths, got '{}'", norm))
    }

    // ---- Object Pipeline Cmdlets ----

    fn cmd_where_object(
        &mut self,
        eargs: &EvalArgs,
        input: Vec<PsValue>,
        ctx: &mut ExecCtx,
    ) -> Result<Vec<PsValue>, String> {
        let mut out = Vec::new();
        if let Some((_, block)) = eargs.scriptblocks.first() {
            let prev = self.get_var("_");
            for item in input {
                self.set_var("_", item.clone());
                let (vals, _) = self.eval_stmts(block, ctx)?;
                let cond = collapse_pipeline_to_value(vals);
                if cond.is_truthy() {
                    out.push(item);
                }
            }
            self.set_var("_", prev);
            return Ok(out);
        }

        // Simplified syntax: `Where-Object Property -gt Value`
        let prop = eargs
            .get_str(&["Property"], 0)
            .ok_or_else(|| String::from("Where-Object requires a scriptblock or -Property"))?;
        let rhs = eargs
            .get_named(&["Value"])
            .or_else(|| eargs.positional.get(1))
            .cloned()
            .unwrap_or(PsValue::Bool(true));

        let op = if eargs.has_flag(&["eq"]) {
            Some(BinOp::Eq(false))
        } else if eargs.has_flag(&["ne"]) {
            Some(BinOp::Ne(false))
        } else if eargs.has_flag(&["gt"]) {
            Some(BinOp::Gt(false))
        } else if eargs.has_flag(&["ge"]) {
            Some(BinOp::Ge(false))
        } else if eargs.has_flag(&["lt"]) {
            Some(BinOp::Lt(false))
        } else if eargs.has_flag(&["le"]) {
            Some(BinOp::Le(false))
        } else if eargs.has_flag(&["like"]) {
            Some(BinOp::Like(false))
        } else if eargs.has_flag(&["notlike"]) {
            Some(BinOp::NotLike(false))
        } else if eargs.has_flag(&["match"]) {
            Some(BinOp::Match(false))
        } else if eargs.has_flag(&["notmatch"]) {
            Some(BinOp::NotMatch(false))
        } else {
            None
        };

        for item in input {
            let lhs = item.get_prop(&prop).unwrap_or(PsValue::Null);
            let keep = match op {
                Some(bop) => eval_scalar_comparison(&lhs, bop, &rhs),
                None => lhs.is_truthy(),
            };
            if keep {
                out.push(item);
            }
        }
        Ok(out)
    }

    fn cmd_select_object(
        &self,
        eargs: &EvalArgs,
        mut input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, String> {
        if let Some(skip) = eargs.get_i64(&["Skip"], None) {
            let s = (skip.max(0) as usize).min(input.len());
            input.drain(0..s);
        }
        if let Some(first) = eargs.get_i64(&["First"], None) {
            input.truncate(first.max(0) as usize);
        }
        if let Some(last) = eargs.get_i64(&["Last"], None) {
            let l = last.max(0) as usize;
            if l < input.len() {
                input = input.split_off(input.len() - l);
            }
        }

        if let Some(expand) = eargs.get_named(&["ExpandProperty"]).map(|v| v.to_ps_string()) {
            let mut expanded = Vec::new();
            for item in input {
                if let Some(v) = item.get_prop(&expand) {
                    match v {
                        PsValue::Array(arr) => expanded.extend(arr),
                        other => expanded.push(other),
                    }
                }
            }
            input = expanded;
        } else if let Some(props) = eargs.get_prop_list(&["Property"], 0) {
            let mut projected = Vec::with_capacity(input.len());
            for item in input {
                let mut new_props = Vec::new();
                for p in &props {
                    if p == "*" {
                        for k in item.prop_names() {
                            if let Some(v) = item.get_prop(&k) {
                                new_props.push((k, v));
                            }
                        }
                    } else {
                        let v = item.get_prop(p).unwrap_or(PsValue::Null);
                        new_props.push((p.clone(), v));
                    }
                }
                projected.push(PsValue::Object {
                    type_name: String::from("Selected.System.Management.Automation.PSCustomObject"),
                    props: new_props,
                });
            }
            input = projected;
        }

        if eargs.has_flag(&["Unique"]) {
            let mut uniq: Vec<PsValue> = Vec::new();
            for item in input {
                if !uniq.iter().any(|u| u.ps_eq(&item, false)) {
                    uniq.push(item);
                }
            }
            input = uniq;
        }

        Ok(input)
    }

    fn cmd_sort_object(
        &self,
        eargs: &EvalArgs,
        mut input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, String> {
        let props = eargs.get_prop_list(&["Property"], 0);
        let desc = eargs.has_flag(&["Descending", "Desc"]);
        input.sort_by(|a, b| {
            let ord = if let Some(ref pnames) = props {
                let mut res = Ordering::Equal;
                for p in pnames {
                    let av = a.get_prop(p).unwrap_or(PsValue::Null);
                    let bv = b.get_prop(p).unwrap_or(PsValue::Null);
                    res = av.compare_order(&bv);
                    if res != Ordering::Equal {
                        break;
                    }
                }
                res
            } else {
                a.compare_order(b)
            };
            if desc {
                ord.reverse()
            } else {
                ord
            }
        });
        if eargs.has_flag(&["Unique"]) {
            let mut uniq: Vec<PsValue> = Vec::new();
            for item in input {
                if !uniq.iter().any(|u| u.ps_eq(&item, false)) {
                    uniq.push(item);
                }
            }
            input = uniq;
        }
        Ok(input)
    }

    fn cmd_foreach_object(
        &mut self,
        eargs: &EvalArgs,
        input: Vec<PsValue>,
        ctx: &mut ExecCtx,
    ) -> Result<Vec<PsValue>, String> {
        let mut begin_block: Option<&Vec<Stmt>> = None;
        let mut process_block: Option<&Vec<Stmt>> = None;
        let mut end_block: Option<&Vec<Stmt>> = None;

        for (name, stmts) in &eargs.scriptblocks {
            match name.as_deref().map(|s| s.to_ascii_lowercase()).as_deref() {
                Some("begin") => begin_block = Some(stmts),
                Some("end") => end_block = Some(stmts),
                Some("process") | None => {
                    if process_block.is_none() {
                        process_block = Some(stmts);
                    }
                }
                _ => {}
            }
        }

        let mut out = Vec::new();
        if let Some(b) = begin_block {
            let (vals, _) = self.eval_stmts(b, ctx)?;
            out.extend(vals);
        }

        if let Some(p) = process_block {
            let prev = self.get_var("_");
            for item in input {
                self.set_var("_", item);
                let (vals, sig) = self.eval_stmts(p, ctx)?;
                out.extend(vals);
                if matches!(sig, FlowSignal::Break) {
                    break;
                }
            }
            self.set_var("_", prev);
        } else if let Some(member) = eargs.get_str(&["MemberName"], 0) {
            for item in input {
                if let Some(v) = item.get_prop(&member) {
                    out.push(v);
                }
            }
        }

        if let Some(e) = end_block {
            let (vals, _) = self.eval_stmts(e, ctx)?;
            out.extend(vals);
        }
        Ok(out)
    }

    fn cmd_measure_object(
        &self,
        eargs: &EvalArgs,
        input: &[PsValue],
    ) -> Result<Vec<PsValue>, String> {
        let prop = eargs.get_str(&["Property"], 0);
        let want_line = eargs.has_flag(&["Line"]);
        let want_word = eargs.has_flag(&["Word"]);
        let want_char = eargs.has_flag(&["Character"]);

        if want_line || want_word || want_char {
            let mut lines = 0i64;
            let mut words = 0i64;
            let mut chars = 0i64;
            for item in input {
                let s = if let Some(ref p) = prop {
                    item.get_prop(p).unwrap_or(PsValue::Null).to_ps_string()
                } else {
                    item.to_ps_string()
                };
                lines += s.lines().count().max(1) as i64;
                words += s.split_whitespace().count() as i64;
                chars += s.chars().count() as i64;
            }
            let mut props = Vec::new();
            if want_line {
                props.push(("Lines", PsValue::Int(lines)));
            }
            if want_word {
                props.push(("Words", PsValue::Int(words)));
            }
            if want_char {
                props.push(("Characters", PsValue::Int(chars)));
            }
            return Ok(vec![PsValue::object(
                "Microsoft.PowerShell.Commands.TextMeasureInfo",
                props,
            )]);
        }

        let want_sum = eargs.has_flag(&["Sum"]);
        let want_avg = eargs.has_flag(&["Average"]);
        let want_min = eargs.has_flag(&["Minimum"]);
        let want_max = eargs.has_flag(&["Maximum"]);

        let mut nums = Vec::new();
        for item in input {
            let v = if let Some(ref p) = prop {
                item.get_prop(p).unwrap_or(PsValue::Null)
            } else {
                item.clone()
            };
            if let Some(f) = v.as_f64() {
                nums.push(f);
            }
        }

        let count = input.len() as i64;
        let sum: f64 = nums.iter().copied().sum();
        let avg = if nums.is_empty() {
            PsValue::Null
        } else {
            PsValue::Float(sum / (nums.len() as f64))
        };
        let min = nums
            .iter()
            .copied()
            .reduce(|a, b| if a < b { a } else { b })
            .map(PsValue::Float)
            .unwrap_or(PsValue::Null);
        let max = nums
            .iter()
            .copied()
            .reduce(|a, b| if a > b { a } else { b })
            .map(PsValue::Float)
            .unwrap_or(PsValue::Null);

        let mut props = vec![("Count", PsValue::Int(count))];
        if want_avg {
            props.push(("Average", avg));
        }
        if want_sum {
            props.push(("Sum", PsValue::Float(sum)));
        }
        if want_max {
            props.push(("Maximum", max));
        }
        if want_min {
            props.push(("Minimum", min));
        }
        if let Some(p) = prop {
            props.push(("Property", PsValue::Str(p)));
        }
        Ok(vec![PsValue::object(
            "Microsoft.PowerShell.Commands.GenericMeasureInfo",
            props,
        )])
    }

    fn cmd_group_object(
        &self,
        eargs: &EvalArgs,
        input: &[PsValue],
    ) -> Result<Vec<PsValue>, String> {
        let prop = eargs.get_str(&["Property"], 0);
        let no_element = eargs.has_flag(&["NoElement"]);
        let mut groups: BTreeMap<String, Vec<PsValue>> = BTreeMap::new();
        for item in input {
            let key = if let Some(ref p) = prop {
                item.get_prop(p).unwrap_or(PsValue::Null).to_ps_string()
            } else {
                item.to_ps_string()
            };
            groups.entry(key).or_default().push(item.clone());
        }
        let mut out = Vec::new();
        for (k, items) in groups {
            let mut props = vec![
                ("Count", PsValue::Int(items.len() as i64)),
                ("Name", PsValue::Str(k)),
            ];
            if !no_element {
                props.push(("Group", PsValue::Array(items)));
            }
            out.push(PsValue::object(
                "Microsoft.PowerShell.Commands.GroupInfo",
                props,
            ));
        }
        Ok(out)
    }

    // ---- System, Network & Utility Cmdlets ----

    fn cmd_get_date(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        if let Some(fmt) = eargs.get_named(&["Format"]).map(|v| v.to_ps_string()) {
            let sec = self.clock_ticks % 60;
            let min = (self.clock_ticks / 60) % 60;
            let formatted = fmt
                .replace("yyyy", "2026")
                .replace("MM", "12")
                .replace("dd", "13")
                .replace("HH", "10")
                .replace("mm", &format!("{:02}", min))
                .replace("ss", &format!("{:02}", sec));
            return Ok(vec![PsValue::Str(formatted)]);
        }
        Ok(vec![self.current_datetime_obj()])
    }

    fn cmd_get_random(
        &mut self,
        eargs: &EvalArgs,
        input: &[PsValue],
    ) -> Result<Vec<PsValue>, String> {
        let count = eargs.get_i64(&["Count"], None).unwrap_or(1).max(1) as usize;
        if !input.is_empty() {
            let mut out = Vec::new();
            for _ in 0..count.min(input.len()) {
                let idx = (self.rng.next_u64() as usize) % input.len();
                out.push(input[idx].clone());
            }
            return Ok(out);
        }
        let min = eargs.get_i64(&["Minimum"], None).unwrap_or(0);
        let max = eargs.get_i64(&["Maximum"], Some(0)).unwrap_or(i32::MAX as i64);
        let span = (max - min).max(1) as u64;
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            let val = min + (self.rng.next_u64() % span) as i64;
            out.push(PsValue::Int(val));
        }
        Ok(out)
    }

    fn cmd_get_command(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let pat = eargs.get_str(&["Name"], 0);
        let mut out = Vec::new();
        for info in BUILTIN_CMDLETS {
            if let Some(ref p) = pat {
                if !wildcard_match(info.name, p, false) {
                    continue;
                }
            }
            out.push(PsValue::object(
                "System.Management.Automation.CmdletInfo",
                vec![
                    ("CommandType", PsValue::Str(String::from("Cmdlet"))),
                    ("Name", PsValue::Str(info.name.to_string())),
                    ("Version", PsValue::Str(String::from("7.4.6"))),
                    ("Source", PsValue::Str(String::from("Microsoft.PowerShell.Core"))),
                ],
            ));
        }
        for fname in self.functions.keys() {
            if let Some(ref p) = pat {
                if !wildcard_match(fname, p, false) {
                    continue;
                }
            }
            out.push(PsValue::object(
                "System.Management.Automation.FunctionInfo",
                vec![
                    ("CommandType", PsValue::Str(String::from("Function"))),
                    ("Name", PsValue::Str(fname.clone())),
                    ("Version", PsValue::Str(String::new())),
                    ("Source", PsValue::Str(String::new())),
                ],
            ));
        }
        Ok(out)
    }

    fn cmd_get_help(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        if let Some(name) = eargs.get_str(&["Name"], 0) {
            let resolved = self
                .aliases
                .get(&name.to_ascii_lowercase())
                .cloned()
                .unwrap_or(name);
            if let Some(info) = BUILTIN_CMDLETS
                .iter()
                .find(|c| c.name.eq_ignore_ascii_case(&resolved))
            {
                let aliases: Vec<String> = self
                    .aliases
                    .iter()
                    .filter(|(_, target)| target.eq_ignore_ascii_case(info.name))
                    .map(|(a, _)| a.clone())
                    .collect();
                let text = format!(
                    "NAME\n    {}\n\nSYNOPSIS\n    {}\n\nSYNTAX\n    {}\n\nALIASES\n    {}",
                    info.name,
                    info.synopsis,
                    info.syntax,
                    if aliases.is_empty() {
                        String::from("None")
                    } else {
                        aliases.join(", ")
                    }
                );
                return Ok(vec![PsValue::Str(text)]);
            }
            return Err(format!("No help topic found for '{}'", resolved));
        }
        let summary = format!(
            "PowerShell 7.4.6 Help ({} built-in cmdlets, {} aliases)\nUse 'Get-Help <CmdletName>' for syntax and aliases, or 'Get-Command' to list all commands.",
            BUILTIN_CMDLETS.len(),
            self.aliases.len()
        );
        Ok(vec![PsValue::Str(summary)])
    }

    fn cmd_get_alias(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let pat = eargs.get_str(&["Name"], 0);
        let mut out = Vec::new();
        for (a, target) in &self.aliases {
            if let Some(ref p) = pat {
                if !wildcard_match(a, p, false) {
                    continue;
                }
            }
            out.push(PsValue::object(
                "System.Management.Automation.AliasInfo",
                vec![
                    ("CommandType", PsValue::Str(String::from("Alias"))),
                    ("Name", PsValue::Str(a.clone())),
                    ("Definition", PsValue::Str(target.clone())),
                ],
            ));
        }
        Ok(out)
    }

    fn cmd_get_history(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let count = eargs.get_i64(&["Count"], Some(0)).map(|c| c.max(0) as usize);
        let total = self.history.len();
        let start = count.map(|c| total.saturating_sub(c)).unwrap_or(0);
        let mut out = Vec::new();
        for (idx, line) in self.history.iter().enumerate().skip(start) {
            out.push(PsValue::object(
                "Microsoft.PowerShell.Commands.HistoryInfo",
                vec![
                    ("Id", PsValue::Int((idx + 1) as i64)),
                    ("CommandLine", PsValue::Str(line.clone())),
                ],
            ));
        }
        Ok(out)
    }

    fn cmd_get_computer_info(&self) -> Result<Vec<PsValue>, String> {
        let cname = self
            .env
            .get("COMPUTERNAME")
            .cloned()
            .unwrap_or_else(|| String::from("VIBEDOS-PC"));
        Ok(vec![PsValue::object(
            "Microsoft.PowerShell.Commands.ComputerInfo",
            vec![
                ("CsName", PsValue::Str(cname)),
                ("OsName", PsValue::Str(String::from("Microsoft Windows 10 Pro"))),
                ("OsVersion", PsValue::Str(String::from("10.0.19045"))),
                ("OsBuildNumber", PsValue::Str(String::from("19045"))),
                ("OsArchitecture", PsValue::Str(String::from("64-bit"))),
                ("CsNumberOfProcessors", PsValue::Int(1)),
                ("CsNumberOfLogicalProcessors", PsValue::Int(4)),
                ("CsTotalPhysicalMemory", PsValue::Int(4_294_967_296)),
                ("WindowsProductName", PsValue::Str(String::from("Windows 10 Pro"))),
            ],
        )])
    }

    fn cmd_get_cim_instance(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let class = eargs
            .get_str(&["ClassName", "Class"], 0)
            .ok_or_else(|| String::from("Get-CimInstance requires -ClassName"))?;
        match class.to_ascii_lowercase().as_str() {
            "win32_operatingsystem" => Ok(vec![PsValue::object(
                "Microsoft.Management.Infrastructure.CimInstance#Win32_OperatingSystem",
                vec![
                    ("Caption", PsValue::Str(String::from("Microsoft Windows 10 Pro"))),
                    ("Version", PsValue::Str(String::from("10.0.19045"))),
                    ("BuildNumber", PsValue::Str(String::from("19045"))),
                    ("OSArchitecture", PsValue::Str(String::from("64-bit"))),
                    ("SystemDirectory", PsValue::Str(String::from("C:\\Windows\\system32"))),
                    ("TotalVisibleMemorySize", PsValue::Int(4_194_304)),
                    ("FreePhysicalMemory", PsValue::Int(3_145_728)),
                ],
            )]),
            "win32_processor" => Ok(vec![PsValue::object(
                "Microsoft.Management.Infrastructure.CimInstance#Win32_Processor",
                vec![
                    ("DeviceID", PsValue::Str(String::from("CPU0"))),
                    ("Name", PsValue::Str(String::from("vibeCPU Virtual x86_64 Processor"))),
                    ("NumberOfCores", PsValue::Int(4)),
                    ("NumberOfLogicalProcessors", PsValue::Int(4)),
                    ("MaxClockSpeed", PsValue::Int(3600)),
                    ("AddressWidth", PsValue::Int(64)),
                ],
            )]),
            "win32_computersystem" => Ok(vec![PsValue::object(
                "Microsoft.Management.Infrastructure.CimInstance#Win32_ComputerSystem",
                vec![
                    (
                        "Name",
                        PsValue::Str(
                            self.env
                                .get("COMPUTERNAME")
                                .cloned()
                                .unwrap_or_else(|| String::from("VIBEDOS-PC")),
                        ),
                    ),
                    ("Domain", PsValue::Str(String::from("WORKGROUP"))),
                    ("Manufacturer", PsValue::Str(String::from("vibeDOS"))),
                    ("Model", PsValue::Str(String::from("vibeBox Virtual PC"))),
                    ("NumberOfProcessors", PsValue::Int(1)),
                    ("NumberOfLogicalProcessors", PsValue::Int(4)),
                    ("TotalPhysicalMemory", PsValue::Int(4_294_967_296)),
                ],
            )]),
            "win32_logicaldisk" => Ok(vec![PsValue::object(
                "Microsoft.Management.Infrastructure.CimInstance#Win32_LogicalDisk",
                vec![
                    ("DeviceID", PsValue::Str(String::from("C:"))),
                    ("DriveType", PsValue::Int(3)),
                    ("VolumeName", PsValue::Str(String::from("Local Disk"))),
                    ("FileSystem", PsValue::Str(String::from("NTFS"))),
                    ("Size", PsValue::Int(68_719_476_736)),
                    ("FreeSpace", PsValue::Int(51_539_607_552)),
                ],
            )]),
            _ => Err(format!("Invalid CIM/WMI class '{}'", class)),
        }
    }

    fn cmd_get_net_adapter(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let pat = eargs.get_str(&["Name"], 0);
        if let Some(ref p) = pat {
            if !wildcard_match("Ethernet", p, false) {
                return Ok(Vec::new());
            }
        }
        Ok(vec![PsValue::object(
            "Microsoft.Management.Infrastructure.CimInstance#MSFT_NetAdapter",
            vec![
                ("Name", PsValue::Str(String::from("Ethernet"))),
                (
                    "InterfaceDescription",
                    PsValue::Str(String::from("vibeDOS Virtual Ethernet Adapter")),
                ),
                ("ifIndex", PsValue::Int(4)),
                ("Status", PsValue::Str(String::from("Up"))),
                ("MacAddress", PsValue::Str(String::from("52-54-00-12-34-56"))),
                ("LinkSpeed", PsValue::Str(String::from("1 Gbps"))),
            ],
        )])
    }

    fn cmd_get_net_ip_address(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let alias_pat = eargs.get_str(&["InterfaceAlias"], 0);
        let mut out = Vec::new();
        let entries = [
            ("10.0.2.15", "Ethernet", 4, "IPv4", 24, "Dhcp"),
            ("127.0.0.1", "Loopback Pseudo-Interface 1", 1, "IPv4", 8, "WellKnown"),
        ];
        for (ip, alias, idx, fam, pref, origin) in entries {
            if let Some(ref p) = alias_pat {
                if !wildcard_match(alias, p, false) {
                    continue;
                }
            }
            out.push(PsValue::object(
                "Microsoft.Management.Infrastructure.CimInstance#MSFT_NetIPAddress",
                vec![
                    ("IPAddress", PsValue::Str(ip.to_string())),
                    ("InterfaceIndex", PsValue::Int(idx)),
                    ("InterfaceAlias", PsValue::Str(alias.to_string())),
                    ("AddressFamily", PsValue::Str(fam.to_string())),
                    ("PrefixLength", PsValue::Int(pref)),
                    ("PrefixOrigin", PsValue::Str(origin.to_string())),
                ],
            ));
        }
        Ok(out)
    }

    fn cmd_test_connection(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let host = eargs
            .get_str(&["ComputerName", "TargetName"], 0)
            .ok_or_else(|| String::from("Test-Connection requires -ComputerName"))?;
        let count = eargs.get_i64(&["Count"], None).unwrap_or(4).clamp(1, 16);
        let quiet = eargs.has_flag(&["Quiet"]);
        if quiet {
            return Ok(vec![PsValue::Bool(true)]);
        }
        let ip = if host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" {
            String::from("127.0.0.1")
        } else if host.chars().all(|c| c.is_ascii_digit() || c == '.') {
            host.clone()
        } else {
            String::from("10.0.2.2")
        };
        let src = self
            .env
            .get("COMPUTERNAME")
            .cloned()
            .unwrap_or_else(|| String::from("VIBEDOS-PC"));
        let mut out = Vec::new();
        for seq in 0..count {
            out.push(PsValue::object(
                "Microsoft.PowerShell.Commands.TestConnectionCommand+PingStatus",
                vec![
                    ("Source", PsValue::Str(src.clone())),
                    ("Destination", PsValue::Str(host.clone())),
                    ("IPV4Address", PsValue::Str(ip.clone())),
                    ("Bytes", PsValue::Int(32)),
                    ("TimeMs", PsValue::Int(1 + (seq % 3))),
                ],
            ));
        }
        Ok(out)
    }

    fn cmd_select_string(
        &self,
        eargs: &EvalArgs,
        input: &[PsValue],
    ) -> Result<Vec<PsValue>, String> {
        let pattern = eargs
            .get_str(&["Pattern"], 0)
            .ok_or_else(|| String::from("Select-String requires -Pattern"))?;
        let simple = eargs.has_flag(&["SimpleMatch"]);
        let cs = eargs.has_flag(&["CaseSensitive"]);
        let invert = eargs.has_flag(&["NotMatch"]);

        let matches_line = |line: &str| -> bool {
            let hit = if simple {
                if cs {
                    line.contains(&pattern)
                } else {
                    line.to_lowercase().contains(&pattern.to_lowercase())
                }
            } else {
                regex_match(line, &pattern, cs)
            };
            if invert {
                !hit
            } else {
                hit
            }
        };

        let mut out = Vec::new();
        if let Some(raw_path) = eargs.get_named(&["Path"]).or_else(|| eargs.positional.get(1)) {
            let norm = normalize_ps_path(&raw_path.to_ps_string(), &self.cwd, &self.home);
            let key = self
                .vfs_find_key(&norm)
                .ok_or_else(|| format!("Cannot find path '{}'", norm))?;
            let fname = path_leaf(&key);
            for (idx, line) in self.vfs[&key].content.lines().enumerate() {
                if matches_line(line) {
                    out.push(PsValue::object(
                        "Microsoft.PowerShell.Commands.MatchInfo",
                        vec![
                            ("Path", PsValue::Str(key.clone())),
                            ("Filename", PsValue::Str(fname.clone())),
                            ("LineNumber", PsValue::Int((idx + 1) as i64)),
                            ("Line", PsValue::Str(line.to_string())),
                            ("Pattern", PsValue::Str(pattern.clone())),
                        ],
                    ));
                }
            }
        } else {
            for (idx, item) in input.iter().enumerate() {
                let line = item.to_ps_string();
                if matches_line(&line) {
                    out.push(PsValue::object(
                        "Microsoft.PowerShell.Commands.MatchInfo",
                        vec![
                            ("Path", PsValue::Str(String::from("InputStream"))),
                            ("Filename", PsValue::Str(String::from("InputStream"))),
                            ("LineNumber", PsValue::Int((idx + 1) as i64)),
                            ("Line", PsValue::Str(line)),
                            ("Pattern", PsValue::Str(pattern.clone())),
                        ],
                    ));
                }
            }
        }
        Ok(out)
    }

    fn cmd_get_variable(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let pat = eargs.get_str(&["Name"], 0);
        let val_only = eargs.has_flag(&["ValueOnly"]);
        let mut seen = BTreeMap::new();
        for scope in &self.vars {
            for (k, (disp, v)) in scope {
                seen.insert(k.clone(), (disp.clone(), v.clone()));
            }
        }
        let mut out = Vec::new();
        for (_, (disp, v)) in seen {
            if let Some(ref p) = pat {
                if !wildcard_match(&disp, p, false) {
                    continue;
                }
            }
            if val_only {
                out.push(v);
            } else {
                out.push(PsValue::object(
                    "System.Management.Automation.PSVariable",
                    vec![("Name", PsValue::Str(disp)), ("Value", v)],
                ));
            }
        }
        Ok(out)
    }

    fn cmd_set_variable(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let name = eargs
            .get_str(&["Name"], 0)
            .ok_or_else(|| String::from("Set-Variable requires -Name"))?;
        let val = eargs
            .get_named(&["Value"])
            .or_else(|| eargs.positional.get(1))
            .cloned()
            .unwrap_or(PsValue::Null);
        self.set_var(&name, val);
        Ok(Vec::new())
    }

    fn cmd_remove_variable(&mut self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let name = eargs
            .get_str(&["Name"], 0)
            .ok_or_else(|| String::from("Remove-Variable requires -Name"))?;
        if !self.remove_var(&name) {
            return Err(format!("Cannot find a variable with the name '{}'", name));
        }
        Ok(Vec::new())
    }

    fn cmd_new_object(&self, eargs: &EvalArgs) -> Result<Vec<PsValue>, String> {
        let type_name = eargs
            .get_str(&["TypeName"], 0)
            .unwrap_or_else(|| String::from("PSObject"));
        let mut props = Vec::new();
        if let Some(PsValue::Hashtable(map)) = eargs.get_named(&["Property"]) {
            for (k, v) in map {
                props.push((k.clone(), v.clone()));
            }
        }
        Ok(vec![PsValue::Object { type_name, props }])
    }

    // ========================================================================
    // Tab Completion (`complete_input`)
    // ========================================================================

    /// Return sorted tab-completion candidates for the final token of `input`:
    /// cmdlet names, aliases, user functions, `$variables` / `$env:...`, and VFS/Registry paths.
    pub fn complete_input(&self, input: &str) -> Vec<String> {
        let (prefix_ctx, token) = split_last_completion_token(input);
        let mut results: Vec<String> = Vec::new();

        // 1. Variable completion (`$var`, `$env:VAR`)
        if let Some(var_part) = token.strip_prefix('$') {
            if let Some(env_part) = strip_prefix_ci(var_part, "env:") {
                let low = env_part.to_ascii_lowercase();
                for k in self.env.keys() {
                    if k.to_ascii_lowercase().starts_with(&low) {
                        results.push(format!("$env:{}", k));
                    }
                }
            } else {
                let low = var_part.to_ascii_lowercase();
                let builtins = [
                    "true",
                    "false",
                    "null",
                    "PWD",
                    "HOME",
                    "PID",
                    "LASTEXITCODE",
                    "PSItem",
                    "PSVersionTable",
                    "Error",
                    "env:",
                ];
                for b in builtins {
                    if b.to_ascii_lowercase().starts_with(&low) {
                        results.push(format!("${}", b));
                    }
                }
                for scope in &self.vars {
                    for (k, (disp, _)) in scope {
                        if k.starts_with(&low) {
                            let cand = format!("${}", disp);
                            if !results.iter().any(|r| r.eq_ignore_ascii_case(&cand)) {
                                results.push(cand);
                            }
                        }
                    }
                }
            }
            results.sort();
            return results;
        }

        // 2. Command position (empty prefix or after `|`, `;`, `{`) -> cmdlets, aliases, functions
        let trimmed_ctx = prefix_ctx.trim_end();
        let is_cmd_pos = trimmed_ctx.is_empty()
            || trimmed_ctx.ends_with('|')
            || trimmed_ctx.ends_with(';')
            || trimmed_ctx.ends_with('{')
            || trimmed_ctx.ends_with('(');

        if is_cmd_pos && !token.contains('\\') && !token.contains('/') && !token.contains(':') {
            let low = token.to_ascii_lowercase();
            for info in BUILTIN_CMDLETS {
                if info.name.to_ascii_lowercase().starts_with(&low) {
                    results.push(info.name.to_string());
                }
            }
            for alias in self.aliases.keys() {
                if alias.starts_with(&low) {
                    results.push(alias.clone());
                }
            }
            for fname in self.functions.keys() {
                if fname.starts_with(&low) {
                    results.push(fname.clone());
                }
            }
            results.sort();
            results.dedup();
            return results;
        }

        // 3. VFS & Registry path completion
        let has_explicit_path =
            token.contains('\\') || token.contains('/') || token.contains(':') || token.starts_with('~');
        if has_explicit_path {
            let norm = normalize_ps_path(token, &self.cwd, &self.home);
            let low = norm.to_ascii_lowercase();
            if is_registry_path(&norm) {
                for k in self.registry.keys() {
                    if k.to_ascii_lowercase().starts_with(&low) {
                        results.push(k.clone());
                    }
                }
            } else {
                for k in self.vfs.keys() {
                    if k.to_ascii_lowercase().starts_with(&low) {
                        results.push(k.clone());
                    }
                }
            }
        } else {
            // Complete immediate children of current working directory
            let low = token.to_ascii_lowercase();
            let dir_prefix = if self.cwd.ends_with('\\') {
                self.cwd.clone()
            } else {
                format!("{}\\", self.cwd)
            };
            if is_registry_path(&self.cwd) {
                for k in self.registry.keys() {
                    if let Some(rest) = strip_prefix_ci(k, &dir_prefix) {
                        if !rest.is_empty() && !rest.contains('\\') && rest.to_ascii_lowercase().starts_with(&low) {
                            results.push(rest.to_string());
                        }
                    }
                }
            } else {
                for k in self.vfs.keys() {
                    if let Some(rest) = strip_prefix_ci(k, &dir_prefix) {
                        if !rest.is_empty() && !rest.contains('\\') && rest.to_ascii_lowercase().starts_with(&low) {
                            results.push(rest.to_string());
                        }
                    }
                }
            }
        }

        results.sort();
        results.dedup();
        results
    }
}

fn split_last_completion_token(input: &str) -> (&str, &str) {
    let mut split_idx = 0usize;
    for (idx, ch) in input.char_indices() {
        if matches!(ch, ' ' | '\t' | '|' | ';' | '(' | '{') {
            split_idx = idx + ch.len_utf8();
        }
    }
    (&input[..split_idx], &input[split_idx..])
}

fn vfs_entry_to_ps_value(full_path: &str, entry: &VfsEntry) -> PsValue {
    let mode = if entry.is_dir { "d-----" } else { "-a----" };
    let name = path_leaf(full_path);
    PsValue::object(
        if entry.is_dir {
            "System.IO.DirectoryInfo"
        } else {
            "System.IO.FileInfo"
        },
        vec![
            ("Mode", PsValue::Str(mode.to_string())),
            ("LastWriteTime", PsValue::Str(entry.modified.clone())),
            (
                "Length",
                if entry.is_dir {
                    PsValue::Null
                } else {
                    PsValue::Int(entry.content.len() as i64)
                },
            ),
            ("Name", PsValue::Str(name)),
            ("FullName", PsValue::Str(full_path.to_string())),
        ],
    )
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_process_pipeline_where_sort_select_format_table() {
        let mut ps = PowerShellEngine::new();
        let res = ps.execute(
            "Get-Process | Where-Object { $_.WorkingSetMB -gt 10 } | Sort-Object -Property CPU -Descending | Select-Object -First 3 | Format-Table",
        );
        assert!(res.exit_code == 0, "err: {}", res.text);
        assert!(res.text.contains("ProcessName"), "table header missing: {}", res.text);
        assert!(res.text.contains("explorer"), "expected explorer in top 3 CPU: {}", res.text);
        assert!(res.text.contains("dwm"), "expected dwm in top 3 CPU: {}", res.text);
        assert!(res.text.contains("svchost"), "expected svchost in top 3 CPU: {}", res.text);
        // System (ntoskrnl.exe) has WorkingSetMB 1.8 (<= 10) so it must be filtered out
        assert!(!res.text.contains("ntoskrnl.exe"), "System should be filtered out: {}", res.text);
    }

    #[test]
    fn test_range_foreach_measure_sum_average() {
        let mut ps = PowerShellEngine::new();
        let res = ps.execute("1..10 | ForEach-Object { $_ * $_ } | Measure-Object -Sum -Average");
        assert_eq!(res.values.len(), 1);
        let obj = &res.values[0];
        assert_eq!(obj.get_prop("Count"), Some(PsValue::Int(10)));
        assert_eq!(obj.get_prop("Sum"), Some(PsValue::Float(385.0)));
        assert_eq!(obj.get_prop("Average"), Some(PsValue::Float(38.5)));
    }

    #[test]
    fn test_functions_and_control_flow() {
        let mut ps = PowerShellEngine::new();
        let script = r#"
            function SumEvens($limit) {
                $total = 0
                for ($i = 1; $i -le $limit; $i++) {
                    if (($i % 2) -eq 0) {
                        $total += $i
                    }
                }
                return $total
            }
            $r1 = SumEvens 10

            $items = @(3, 5, 7)
            $r2 = 0
            foreach ($x in $items) {
                $r2 += $x
            }

            $msg = ""
            if ($r1 -eq 30 -and $r2 -eq 15) {
                $msg = "ok:$r1,$r2"
            } elseif ($r1 -gt 0) {
                $msg = "partial"
            } else {
                $msg = "fail"
            }
            $msg
        "#;
        let res = ps.execute(script);
        assert_eq!(res.text, "ok:30,15");
    }

    #[test]
    fn test_try_catch_and_string_interpolation() {
        let mut ps = PowerShellEngine::new();
        let script = r#"
            $name = "vida"
            $a = 20
            $b = 22
            $greeting = "Hello $name, sum=$($a + $b)"
            $caught = ""
            try {
                $z = 10 / 0
            } catch {
                $caught = $_.Message
            }
            "$greeting | $caught"
        "#;
        let res = ps.execute(script);
        assert!(res.text.contains("Hello vida, sum=42"), "got: {}", res.text);
        assert!(res.text.contains("divide by zero"), "got: {}", res.text);
    }

    #[test]
    fn test_dotnet_static_expressions() {
        let mut ps = PowerShellEngine::new();
        assert_eq!(ps.execute("[Math]::Pow(2, 10)").text, "1024");
        assert_eq!(ps.execute("[Math]::Sqrt(16)").text, "4");
        assert_eq!(ps.execute("[Math]::Abs(-5)").text, "5");
        assert_eq!(ps.execute("[Math]::Round(3.7)").text, "4");
        assert!(ps.execute("[Math]::PI").text.starts_with("3.14159"));
        assert_eq!(ps.execute("[Environment]::ProcessorCount").text, "4");
        assert_eq!(ps.execute("[Environment]::UserName").text, "Administrator");
        assert_eq!(ps.execute("[Environment]::MachineName").text, "VIBEDOS-PC");
        let os = ps.execute("[Environment]::OSVersion");
        assert!(os.text.contains("Win32NT"));
        let dt = ps.execute("[DateTime]::Now");
        assert!(dt.text.contains("2026"));
        let guid = ps.execute("[Guid]::NewGuid()");
        assert_eq!(guid.values[0].get_prop("Guid").unwrap().to_ps_string().len(), 36);
        assert_eq!(
            ps.execute("[Convert]::ToBase64String('hello')").text,
            "aGVsbG8="
        );
    }

    #[test]
    fn test_json_and_csv_roundtrip() {
        let mut ps = PowerShellEngine::new();
        let script = r#"
            $h = @{ name = "vibeOS"; version = 7; active = $true }
            $json = $h | ConvertTo-Json -Compress
            $parsed = $json | ConvertFrom-Json
            "$($parsed.name)-$($parsed.version)-$($parsed.active)"
        "#;
        let res = ps.execute(script);
        assert_eq!(res.text, "vibeOS-7-True");

        let csv = ps.execute("Get-Service | Select-Object -First 2 | ConvertTo-Csv -NoTypeInformation");
        assert!(csv.text.contains("\"Status\",\"Name\",\"DisplayName\",\"StartType\""));
        assert!(csv.text.contains("\"Dhcp\""));
    }

    #[test]
    fn test_vfs_content_select_string_and_registry() {
        let mut ps = PowerShellEngine::new();
        let res = ps.execute(
            r#"
            Set-Content -Path C:\notes.txt -Value "alpha`nbeta`ngamma"
            Add-Content -Path C:\notes.txt -Value "beta two"
            Get-Content C:\notes.txt | Select-String "beta"
            "#,
        );
        assert_eq!(res.values.len(), 2);
        assert_eq!(res.values[0].get_prop("Line"), Some(PsValue::Str(String::from("beta"))));
        assert_eq!(res.values[1].get_prop("Line"), Some(PsValue::Str(String::from("beta two"))));

        assert_eq!(ps.execute("Test-Path C:\\notes.txt").text, "True");
        assert_eq!(
            ps.execute("Join-Path C:\\Windows System32").text,
            "C:\\Windows\\System32"
        );
        assert_eq!(
            ps.execute("Split-Path C:\\Windows\\System32 -Leaf").text,
            "System32"
        );

        let reg = ps.execute(
            r#"
            Set-ItemProperty -Path HKCU:\Software\vibeOS -Name Theme -Value "Dark"
            (Get-ItemProperty -Path HKCU:\Software\vibeOS).Theme
            "#,
        );
        assert_eq!(reg.text, "Dark");
    }

    #[test]
    fn test_write_host_colored_spans() {
        let mut ps = PowerShellEngine::new();
        let res = ps.execute("Write-Host 'Build Succeeded' -ForegroundColor Green -NoNewline");
        assert!(res.values.is_empty());
        assert_eq!(res.spans.len(), 1);
        assert_eq!(res.spans[0].text, "Build Succeeded");
        assert_eq!(res.spans[0].fg, Some(PsColor::Green));
        assert!(!res.spans[0].newline);
    }

    #[test]
    fn test_expressions_methods_indexing_and_comparisons() {
        let mut ps = PowerShellEngine::new();
        assert_eq!(ps.execute("'ab' * 3").text, "ababab");
        assert_eq!(ps.execute("@(10, 20, 30)[-1]").text, "30");
        assert_eq!(ps.execute("'hello,world'.ToUpper().Replace(',', '-')").text, "HELLO-WORLD");
        assert_eq!(ps.execute("'a,b,c'.Split(',').Count").text, "3");
        assert_eq!(ps.execute("'PowerShell' -like 'power*'").text, "True");
        assert_eq!(ps.execute("'PowerShell' -ceq 'powershell'").text, "False");
        assert_eq!(ps.execute("'abc123' -match '\\d+'").text, "True");
        assert_eq!(ps.execute("@(1, 2, 3) -contains 2").text, "True");
        assert_eq!(ps.execute("2 -in @(1, 2, 3)").text, "True");
        assert_eq!(ps.execute("$env:USERNAME").text, "Administrator");
    }

    #[test]
    fn test_network_cim_and_service_lifecycle() {
        let mut ps = PowerShellEngine::new();
        let nic = ps.execute("Get-NetAdapter");
        assert_eq!(nic.values.len(), 1);
        assert_eq!(
            nic.values[0].get_prop("InterfaceDescription"),
            Some(PsValue::Str(String::from("vibeDOS Virtual Ethernet Adapter")))
        );

        let ip = ps.execute("Get-NetIPAddress -InterfaceAlias Ethernet");
        assert_eq!(
            ip.values[0].get_prop("IPAddress"),
            Some(PsValue::Str(String::from("10.0.2.15")))
        );

        let os = ps.execute("Get-CimInstance Win32_OperatingSystem");
        assert!(os.text.contains("Windows 10 Pro"));

        ps.execute("Start-Service wuauserv");
        let svc = ps.execute("Get-Service wuauserv");
        assert_eq!(svc.values[0].get_prop("Status"), Some(PsValue::Str(String::from("Running"))));

        let ping = ps.execute("Test-Connection localhost -Count 2");
        assert_eq!(ping.values.len(), 2);
    }

    #[test]
    fn test_tab_completion() {
        let mut ps = PowerShellEngine::new();
        ps.execute("$myCustomVar = 42");

        let cmd_cands = ps.complete_input("Get-Pr");
        assert!(cmd_cands.contains(&String::from("Get-Process")));

        let pipe_cands = ps.complete_input("Get-Process | Wh");
        assert!(pipe_cands.contains(&String::from("Where-Object")));

        let env_cands = ps.complete_input("$env:USER");
        assert!(env_cands.contains(&String::from("$env:USERNAME")));
        assert!(env_cands.contains(&String::from("$env:USERPROFILE")));

        let var_cands = ps.complete_input("$myCust");
        assert!(var_cands.contains(&String::from("$myCustomVar")));

        let path_cands = ps.complete_input("cd C:\\Win");
        assert!(path_cands.contains(&String::from("C:\\Windows")));
    }
}
