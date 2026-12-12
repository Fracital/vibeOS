//! `msvcrt.dll` / `ucrtbase.dll` stdio, `printf` formatting engine, and Windows codepages.
//!
//! Implements:
//! - Full `printf` / `sprintf` / `snprintf` format engine (`%d`, `%u`, `%x`, `%X`, `%o`,
//!   `%p`, `%s`, `%c`, `%f`, `%e`, `%g`, width/precision/flags `-+ 0#`, lengths `h`/`hh`/`l`/`ll`/`z`/`I64`).
//! - Buffered `FILE*` stdio (`fopen`, `fread`, `fwrite`, `fseek`, `ftell`, `fgets`, `fputs`,
//!   `fgetc`, `fputc`, `ungetc`, `fprintf`, `fflush`, `fclose`, plus `stdin`/`stdout`/`stderr`).
//! - Exact Windows codepage tables (`CP1252` Windows-1252, `CP437` OEM DOS) and
//!   `UTF-16LE` <-> `UTF-8` (`MultiByteToWideChar` / `WideCharToMultiByte`).

use std::collections::{BTreeMap, VecDeque};

// -----------------------------------------------------------------------------
// Standard CRT constants
// -----------------------------------------------------------------------------

pub const STDIN_HANDLE: FileHandle = 0;
pub const STDOUT_HANDLE: FileHandle = 1;
pub const STDERR_HANDLE: FileHandle = 2;

pub const ENOENT: i32 = 2;
pub const EBADF: i32 = 9;
pub const EACCES: i32 = 13;
pub const EEXIST: i32 = 17;
pub const EINVAL: i32 = 22;

pub const CP_ACP: u32 = 0;
pub const CP_OEMCP: u32 = 1;
pub const CP_437: u32 = 437;
pub const CP_1252: u32 = 1252;
pub const CP_28591: u32 = 28591;
pub const CP_UTF8: u32 = 65001;

pub const MB_ERR_INVALID_CHARS: u32 = 0x0000_0008;
pub const WC_NO_BEST_FIT_CHARS: u32 = 0x0000_0400;

pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_NO_UNICODE_TRANSLATION: u32 = 1113;

/// Handle identifying an open `FILE*` stream inside [`MsvcrtRuntime`].
pub type FileHandle = u32;

/// Seek origin matching C `SEEK_SET`, `SEEK_CUR`, `SEEK_END`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum SeekOrigin {
    Set = 0,
    Cur = 1,
    End = 2,
}

/// Error returned by buffered `FILE*` operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StdioError {
    NotFound,
    BadFile,
    AccessDenied,
    InvalidArgument,
}

impl StdioError {
    pub const fn errno(self) -> i32 {
        match self {
            Self::NotFound => ENOENT,
            Self::BadFile => EBADF,
            Self::AccessDenied => EACCES,
            Self::InvalidArgument => EINVAL,
        }
    }
}

// -----------------------------------------------------------------------------
// Exact Windows Codepage Tables (CP1252 and CP437)
// -----------------------------------------------------------------------------

/// Exact Windows-1252 (CP1252) mapping for bytes `0x80..=0xFF` to UTF-16 code units.
pub const CP1252_HIGH: [u16; 128] = [
    0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, // 0x80..0x87
    0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D, 0x017D, 0x008F, // 0x88..0x8F
    0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, // 0x90..0x97
    0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178, // 0x98..0x9F
    0x00A0, 0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, // 0xA0..0xA7
    0x00A8, 0x00A9, 0x00AA, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x00AF, // 0xA8..0xAF
    0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6, 0x00B7, // 0xB0..0xB7
    0x00B8, 0x00B9, 0x00BA, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF, // 0xB8..0xBF
    0x00C0, 0x00C1, 0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, // 0xC0..0xC7
    0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC, 0x00CD, 0x00CE, 0x00CF, // 0xC8..0xCF
    0x00D0, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x00D7, // 0xD0..0xD7
    0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x00DD, 0x00DE, 0x00DF, // 0xD8..0xDF
    0x00E0, 0x00E1, 0x00E2, 0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, // 0xE0..0xE7
    0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED, 0x00EE, 0x00EF, // 0xE8..0xEF
    0x00F0, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x00F7, // 0xF0..0xF7
    0x00F8, 0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x00FD, 0x00FE, 0x00FF, // 0xF8..0xFF
];

/// Exact OEM US DOS (CP437) mapping for bytes `0x80..=0xFF` to UTF-16 code units.
pub const CP437_HIGH: [u16; 128] = [
    0x00C7, 0x00FC, 0x00E9, 0x00E2, 0x00E4, 0x00E0, 0x00E5, 0x00E7, // 0x80..0x87
    0x00EA, 0x00EB, 0x00E8, 0x00EF, 0x00EE, 0x00EC, 0x00C4, 0x00C5, // 0x88..0x8F
    0x00C9, 0x00E6, 0x00C6, 0x00F4, 0x00F6, 0x00F2, 0x00FB, 0x00F9, // 0x90..0x97
    0x00FF, 0x00D6, 0x00DC, 0x00A2, 0x00A3, 0x00A5, 0x20A7, 0x0192, // 0x98..0x9F
    0x00E1, 0x00ED, 0x00F3, 0x00FA, 0x00F1, 0x00D1, 0x00AA, 0x00BA, // 0xA0..0xA7
    0x00BF, 0x2310, 0x00AC, 0x00BD, 0x00BC, 0x00A1, 0x00AB, 0x00BB, // 0xA8..0xAF
    0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561, 0x2562, 0x2556, // 0xB0..0xB7
    0x2555, 0x2563, 0x2551, 0x2557, 0x255D, 0x255C, 0x255B, 0x2510, // 0xB8..0xBF
    0x2514, 0x2534, 0x252C, 0x251C, 0x2500, 0x253C, 0x255E, 0x255F, // 0xC0..0xC7
    0x255A, 0x2554, 0x2569, 0x2566, 0x2560, 0x2550, 0x256C, 0x2567, // 0xC8..0xCF
    0x2568, 0x2564, 0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256B, // 0xD0..0xD7
    0x256A, 0x2518, 0x250C, 0x2588, 0x2584, 0x258C, 0x2590, 0x2580, // 0xD8..0xDF
    0x03B1, 0x00DF, 0x0393, 0x03C0, 0x03A3, 0x03C3, 0x00B5, 0x03C4, // 0xE0..0xE7
    0x03A6, 0x0398, 0x03A9, 0x03B4, 0x221E, 0x03C6, 0x03B5, 0x2229, // 0xE8..0xEF
    0x2261, 0x00B1, 0x2265, 0x2264, 0x2320, 0x2321, 0x00F7, 0x2248, // 0xF0..0xF7
    0x00B0, 0x2219, 0x00B7, 0x221A, 0x207F, 0x00B2, 0x25A0, 0x00A0, // 0xF8..0xFF
];

/// Encodes a UTF-8 string into UTF-16 code units.
pub fn utf8_to_utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// Decodes UTF-16 code units into a UTF-8 string, replacing unpaired surrogates with U+FFFD.
pub fn utf16_to_utf8(units: &[u16]) -> String {
    char::decode_utf16(units.iter().copied())
        .map(|r| r.unwrap_or('\u{FFFD}'))
        .collect()
}

/// Encodes a UTF-8 string into little-endian UTF-16 bytes.
pub fn utf8_to_utf16le_bytes(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 2);
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out
}

/// Decodes little-endian UTF-16 bytes into a UTF-8 string.
pub fn utf16le_bytes_to_utf8(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut chunks = bytes.chunks_exact(2);
    for c in &mut chunks {
        units.push(u16::from_le_bytes([c[0], c[1]]));
    }
    utf16_to_utf8(&units)
}

fn lookup_single_byte(table: &[u16; 128], u: u16) -> Option<u8> {
    if u < 0x80 {
        return Some(u as u8);
    }
    table
        .iter()
        .position(|&cp| cp == u)
        .map(|idx| (idx + 0x80) as u8)
}

/// Win32 `MultiByteToWideChar` supporting `CP_ACP` (1252), `CP_OEMCP` (437),
/// `CP_1252`, `CP_437`, `CP_28591`, and `CP_UTF8`.
pub fn multi_byte_to_wide_char(
    code_page: u32,
    flags: u32,
    input: &[u8],
) -> Result<Vec<u16>, u32> {
    let effective = match code_page {
        CP_ACP => CP_1252,
        CP_OEMCP => CP_437,
        other => other,
    };

    match effective {
        CP_UTF8 => match std::str::from_utf8(input) {
            Ok(s) => Ok(utf8_to_utf16(s)),
            Err(_) => {
                if (flags & MB_ERR_INVALID_CHARS) != 0 {
                    Err(ERROR_NO_UNICODE_TRANSLATION)
                } else {
                    let lossy = String::from_utf8_lossy(input);
                    Ok(utf8_to_utf16(&lossy))
                }
            }
        },
        CP_1252 => {
            let mut out = Vec::with_capacity(input.len());
            for &b in input {
                if b < 0x80 {
                    out.push(b as u16);
                } else {
                    out.push(CP1252_HIGH[(b - 0x80) as usize]);
                }
            }
            Ok(out)
        }
        CP_437 => {
            let mut out = Vec::with_capacity(input.len());
            for &b in input {
                if b < 0x80 {
                    out.push(b as u16);
                } else {
                    out.push(CP437_HIGH[(b - 0x80) as usize]);
                }
            }
            Ok(out)
        }
        CP_28591 => Ok(input.iter().map(|&b| b as u16).collect()),
        _ => Err(ERROR_INVALID_PARAMETER),
    }
}

/// Win32 `WideCharToMultiByte` supporting `CP_ACP` (1252), `CP_OEMCP` (437),
/// `CP_1252`, `CP_437`, `CP_28591`, and `CP_UTF8`.
///
/// Returns `(encoded_bytes, used_default_char)`.
pub fn wide_char_to_multi_byte(
    code_page: u32,
    _flags: u32,
    input: &[u16],
    default_char: Option<u8>,
) -> Result<(Vec<u8>, bool), u32> {
    let effective = match code_page {
        CP_ACP => CP_1252,
        CP_OEMCP => CP_437,
        other => other,
    };
    let fallback = default_char.unwrap_or(b'?');

    match effective {
        CP_UTF8 => {
            let s = utf16_to_utf8(input);
            Ok((s.into_bytes(), false))
        }
        CP_1252 => {
            let mut out = Vec::with_capacity(input.len());
            let mut used_default = false;
            for &u in input {
                if let Some(b) = lookup_single_byte(&CP1252_HIGH, u) {
                    out.push(b);
                } else {
                    out.push(fallback);
                    used_default = true;
                }
            }
            Ok((out, used_default))
        }
        CP_437 => {
            let mut out = Vec::with_capacity(input.len());
            let mut used_default = false;
            for &u in input {
                if let Some(b) = lookup_single_byte(&CP437_HIGH, u) {
                    out.push(b);
                } else {
                    out.push(fallback);
                    used_default = true;
                }
            }
            Ok((out, used_default))
        }
        CP_28591 => {
            let mut out = Vec::with_capacity(input.len());
            let mut used_default = false;
            for &u in input {
                if u <= 0xFF {
                    out.push(u as u8);
                } else {
                    out.push(fallback);
                    used_default = true;
                }
            }
            Ok((out, used_default))
        }
        _ => Err(ERROR_INVALID_PARAMETER),
    }
}

// -----------------------------------------------------------------------------
// `printf` / `sprintf` / `snprintf` Format Engine
// -----------------------------------------------------------------------------

/// Dynamic argument passed to [`format_printf`], [`snprintf`], or [`MsvcrtRuntime::fprintf`].
#[derive(Debug, Clone, PartialEq)]
pub enum PrintfArg {
    Int(i64),
    Uint(u64),
    Float(f64),
    Char(char),
    Str(String),
    Ptr(u64),
}

impl PrintfArg {
    fn as_i64(&self) -> i64 {
        match self {
            Self::Int(v) => *v,
            Self::Uint(v) => *v as i64,
            Self::Float(v) => *v as i64,
            Self::Char(c) => *c as i64,
            Self::Ptr(p) => *p as i64,
            Self::Str(_) => 0,
        }
    }

    fn as_u64(&self) -> u64 {
        match self {
            Self::Uint(v) => *v,
            Self::Int(v) => *v as u64,
            Self::Float(v) => *v as u64,
            Self::Char(c) => *c as u64,
            Self::Ptr(p) => *p,
            Self::Str(_) => 0,
        }
    }

    fn as_f64(&self) -> f64 {
        match self {
            Self::Float(v) => *v,
            Self::Int(v) => *v as f64,
            Self::Uint(v) => *v as f64,
            Self::Char(c) => (*c as u32) as f64,
            Self::Ptr(p) => *p as f64,
            Self::Str(_) => 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LengthMod {
    None,
    Hh,
    H,
    L,
    Ll,
    Z,
    I64,
}

#[derive(Debug, Default)]
struct FormatSpec {
    left_align: bool,
    force_sign: bool,
    space_sign: bool,
    zero_pad: bool,
    alt_form: bool,
    width: Option<usize>,
    precision: Option<usize>,
    length: Option<LengthMod>,
    specifier: char,
}

fn apply_width(
    out: &mut String,
    prefix: &str,
    body: &str,
    spec: &FormatSpec,
    allow_zero_pad: bool,
) {
    let total_len = prefix.len() + body.len();
    let width = spec.width.unwrap_or(0);
    if width <= total_len {
        out.push_str(prefix);
        out.push_str(body);
        return;
    }
    let pad = width - total_len;
    if spec.left_align {
        out.push_str(prefix);
        out.push_str(body);
        for _ in 0..pad {
            out.push(' ');
        }
    } else if spec.zero_pad && allow_zero_pad {
        out.push_str(prefix);
        for _ in 0..pad {
            out.push('0');
        }
        out.push_str(body);
    } else {
        for _ in 0..pad {
            out.push(' ');
        }
        out.push_str(prefix);
        out.push_str(body);
    }
}

fn mask_unsigned(val: u64, length: LengthMod) -> u64 {
    match length {
        LengthMod::Hh => val & 0xFF,
        LengthMod::H => val & 0xFFFF,
        LengthMod::None | LengthMod::L => val & 0xFFFF_FFFF,
        LengthMod::Ll | LengthMod::Z | LengthMod::I64 => val,
    }
}

fn narrow_signed(val: i64, length: LengthMod) -> i64 {
    match length {
        LengthMod::Hh => (val as i8) as i64,
        LengthMod::H => (val as i16) as i64,
        LengthMod::None | LengthMod::L => (val as i32) as i64,
        LengthMod::Ll | LengthMod::Z | LengthMod::I64 => val,
    }
}

fn format_radix(val: u64, radix: u32, uppercase: bool) -> String {
    if val == 0 {
        return "0".to_string();
    }
    let digits = if uppercase {
        b"0123456789ABCDEF"
    } else {
        b"0123456789abcdef"
    };
    let mut buf = Vec::new();
    let mut n = val;
    while n > 0 {
        buf.push(digits[(n % radix as u64) as usize] as char);
        n /= radix as u64;
    }
    buf.into_iter().rev().collect()
}

fn format_float_scientific(val: f64, prec: usize, uppercase: bool, alt_form: bool) -> String {
    let abs = val.abs();
    let (mantissa, exp) = if abs == 0.0 {
        (0.0, 0i32)
    } else {
        let e = abs.log10().floor() as i32;
        let scaled = abs / 10f64.powi(e);
        // Handle rounding overflow such as 9.999 -> 10.00.
        let factor = 10f64.powi(prec as i32);
        if (scaled * factor).round() >= 10.0 * factor {
            (1.0, e + 1)
        } else {
            (scaled, e)
        }
    };
    let mut m_str = format!("{mantissa:.prec$}");
    if prec == 0 && alt_form && !m_str.contains('.') {
        m_str.push('.');
    }
    let e_ch = if uppercase { 'E' } else { 'e' };
    let e_sign = if exp < 0 { '-' } else { '+' };
    format!("{m_str}{e_ch}{e_sign}{:02}", exp.abs())
}

fn trim_trailing_zeros(s: &mut String) {
    if let Some(dot) = s.find('.') {
        while s.ends_with('0') {
            s.pop();
        }
        if s.len() == dot + 1 {
            s.pop();
        }
    }
}

fn format_float_general(val: f64, prec: usize, uppercase: bool, alt_form: bool) -> String {
    let p = prec.max(1);
    let abs = val.abs();
    let exp = if abs == 0.0 {
        0
    } else {
        abs.log10().floor() as i32
    };
    if exp < -4 || exp >= p as i32 {
        let mut s = format_float_scientific(val, p - 1, uppercase, alt_form);
        if !alt_form {
            let e_ch = if uppercase { 'E' } else { 'e' };
            if let Some(pos) = s.find(e_ch) {
                let mut head = s[..pos].to_string();
                let tail = s[pos..].to_string();
                trim_trailing_zeros(&mut head);
                s = format!("{head}{tail}");
            }
        }
        s
    } else {
        let frac = ((p as i32) - 1 - exp).max(0) as usize;
        let mut s = format!("{abs:.frac$}");
        if !alt_form {
            trim_trailing_zeros(&mut s);
        } else if frac == 0 && !s.contains('.') {
            s.push('.');
        }
        s
    }
}

/// Formats a C `printf` format string against typed arguments.
pub fn format_printf(fmt: &str, args: &[PrintfArg]) -> String {
    let chars: Vec<char> = fmt.chars().collect();
    let mut out = String::with_capacity(fmt.len());
    let mut i = 0usize;
    let mut arg_idx = 0usize;

    let next_arg = |idx: &mut usize| -> Option<&PrintfArg> {
        let a = args.get(*idx);
        *idx += 1;
        a
    };

    while i < chars.len() {
        if chars[i] != '%' {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= chars.len() {
            break;
        }
        if chars[i] == '%' {
            out.push('%');
            i += 1;
            continue;
        }

        let mut spec = FormatSpec::default();
        // 1. Flags
        while i < chars.len() {
            match chars[i] {
                '-' => spec.left_align = true,
                '+' => spec.force_sign = true,
                ' ' => spec.space_sign = true,
                '0' => spec.zero_pad = true,
                '#' => spec.alt_form = true,
                _ => break,
            }
            i += 1;
        }

        // 2. Width
        if i < chars.len() && chars[i] == '*' {
            i += 1;
            let w = next_arg(&mut arg_idx).map_or(0, PrintfArg::as_i64);
            if w < 0 {
                spec.left_align = true;
                spec.width = Some((-w) as usize);
            } else {
                spec.width = Some(w as usize);
            }
        } else {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            if i > start {
                let s: String = chars[start..i].iter().collect();
                spec.width = s.parse().ok();
            }
        }

        // 3. Precision
        if i < chars.len() && chars[i] == '.' {
            i += 1;
            if i < chars.len() && chars[i] == '*' {
                i += 1;
                let p = next_arg(&mut arg_idx).map_or(0, PrintfArg::as_i64);
                if p >= 0 {
                    spec.precision = Some(p as usize);
                }
            } else {
                let start = i;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
                if i > start {
                    let s: String = chars[start..i].iter().collect();
                    spec.precision = s.parse().ok();
                } else {
                    spec.precision = Some(0);
                }
            }
        }

        // 4. Length modifier
        let mut length = LengthMod::None;
        if i < chars.len() {
            match chars[i] {
                'h' => {
                    i += 1;
                    if i < chars.len() && chars[i] == 'h' {
                        i += 1;
                        length = LengthMod::Hh;
                    } else {
                        length = LengthMod::H;
                    }
                }
                'l' => {
                    i += 1;
                    if i < chars.len() && chars[i] == 'l' {
                        i += 1;
                        length = LengthMod::Ll;
                    } else {
                        length = LengthMod::L;
                    }
                }
                'z' | 't' | 'j' => {
                    i += 1;
                    length = LengthMod::Z;
                }
                'L' => {
                    i += 1;
                    length = LengthMod::Ll;
                }
                'I' => {
                    if i + 2 < chars.len() && chars[i + 1] == '6' && chars[i + 2] == '4' {
                        i += 3;
                        length = LengthMod::I64;
                    } else if i + 2 < chars.len() && chars[i + 1] == '3' && chars[i + 2] == '2' {
                        i += 3;
                        length = LengthMod::L;
                    } else {
                        i += 1;
                        length = LengthMod::Z;
                    }
                }
                _ => {}
            }
        }
        spec.length = Some(length);

        if i >= chars.len() {
            break;
        }
        spec.specifier = chars[i];
        i += 1;

        match spec.specifier {
            'd' | 'i' => {
                let raw = next_arg(&mut arg_idx).map_or(0, PrintfArg::as_i64);
                let val = narrow_signed(raw, length);
                let prefix = if val < 0 {
                    "-"
                } else if spec.force_sign {
                    "+"
                } else if spec.space_sign {
                    " "
                } else {
                    ""
                };
                let mag = val.unsigned_abs();
                let mut body = if mag == 0 && spec.precision == Some(0) {
                    String::new()
                } else {
                    mag.to_string()
                };
                if let Some(prec) = spec.precision
                    && body.len() < prec
                {
                    body = format!("{}{}", "0".repeat(prec - body.len()), body);
                }
                apply_width(&mut out, prefix, &body, &spec, spec.precision.is_none());
            }
            'u' | 'x' | 'X' | 'o' => {
                let raw = next_arg(&mut arg_idx).map_or(0, PrintfArg::as_u64);
                let val = mask_unsigned(raw, length);
                let (radix, uppercase) = match spec.specifier {
                    'u' => (10, false),
                    'x' => (16, false),
                    'X' => (16, true),
                    'o' => (8, false),
                    _ => unreachable!(),
                };
                let mut body = if val == 0 && spec.precision == Some(0) {
                    String::new()
                } else {
                    format_radix(val, radix, uppercase)
                };
                if let Some(prec) = spec.precision
                    && body.len() < prec
                {
                    body = format!("{}{}", "0".repeat(prec - body.len()), body);
                }
                let prefix = if spec.alt_form {
                    match spec.specifier {
                        'x' if val != 0 => "0x",
                        'X' if val != 0 => "0X",
                        'o' if !body.starts_with('0') => "0",
                        _ => "",
                    }
                } else {
                    ""
                };
                apply_width(&mut out, prefix, &body, &spec, spec.precision.is_none());
            }
            'p' => {
                let ptr = next_arg(&mut arg_idx).map_or(0, PrintfArg::as_u64);
                let body = format!("{ptr:08X}");
                apply_width(&mut out, "0x", &body, &spec, false);
            }
            'c' => {
                let ch = match next_arg(&mut arg_idx) {
                    Some(PrintfArg::Char(c)) => *c,
                    Some(other) => char::from_u32((other.as_u64() & 0xFF) as u32).unwrap_or('\0'),
                    None => '\0',
                };
                let body = ch.to_string();
                apply_width(&mut out, "", &body, &spec, false);
            }
            's' => {
                let s = match next_arg(&mut arg_idx) {
                    Some(PrintfArg::Str(st)) => st.as_str(),
                    _ => "(null)",
                };
                let body = if let Some(prec) = spec.precision {
                    s.chars().take(prec).collect::<String>()
                } else {
                    s.to_string()
                };
                apply_width(&mut out, "", &body, &spec, false);
            }
            'f' | 'F' | 'e' | 'E' | 'g' | 'G' => {
                let val = next_arg(&mut arg_idx).map_or(0.0, PrintfArg::as_f64);
                let uppercase = matches!(spec.specifier, 'F' | 'E' | 'G');
                let prefix = if val.is_sign_negative() && !val.is_nan() {
                    "-"
                } else if spec.force_sign {
                    "+"
                } else if spec.space_sign {
                    " "
                } else {
                    ""
                };
                if val.is_nan() {
                    let body = if uppercase { "NAN" } else { "nan" };
                    apply_width(&mut out, prefix, body, &spec, false);
                } else if val.is_infinite() {
                    let body = if uppercase { "INF" } else { "inf" };
                    apply_width(&mut out, prefix, body, &spec, false);
                } else {
                    let prec = spec.precision.unwrap_or(6);
                    let body = match spec.specifier {
                        'f' | 'F' => {
                            let abs = val.abs();
                            let mut b = format!("{abs:.prec$}");
                            if prec == 0 && spec.alt_form && !b.contains('.') {
                                b.push('.');
                            }
                            b
                        }
                        'e' | 'E' => format_float_scientific(val, prec, uppercase, spec.alt_form),
                        'g' | 'G' => format_float_general(val, prec, uppercase, spec.alt_form),
                        _ => unreachable!(),
                    };
                    apply_width(&mut out, prefix, &body, &spec, true);
                }
            }
            other => {
                out.push('%');
                out.push(other);
            }
        }
    }

    out
}

/// C `snprintf` semantics: returns `(written_string, total_required_bytes)` where
/// `written_string` fits inside `buf_len.saturating_sub(1)` bytes (leaving room for NUL).
pub fn snprintf(buf_len: usize, fmt: &str, args: &[PrintfArg]) -> (String, usize) {
    let full = format_printf(fmt, args);
    let total = full.len();
    if buf_len == 0 {
        return (String::new(), total);
    }
    let max_bytes = buf_len - 1;
    if total <= max_bytes {
        return (full, total);
    }
    let mut end = max_bytes;
    while end > 0 && !full.is_char_boundary(end) {
        end -= 1;
    }
    (full[..end].to_string(), total)
}

// -----------------------------------------------------------------------------
// Buffered `FILE*` Stdio Runtime (`MsvcrtRuntime`)
// -----------------------------------------------------------------------------

const WRITE_BUFFER_THRESHOLD: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamKind {
    Stdin,
    Stdout,
    Stderr,
    File,
}

#[derive(Debug, Clone)]
struct FileStream {
    kind: StreamKind,
    path: String,
    readable: bool,
    writable: bool,
    append: bool,
    pos: usize,
    eof: bool,
    error: bool,
    unget: Option<u8>,
    write_buf: Vec<u8>,
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").to_ascii_lowercase()
}

/// Self-contained `msvcrt.dll` / `ucrtbase.dll` stdio runtime backed by an in-memory VFS.
#[derive(Debug, Clone)]
pub struct MsvcrtRuntime {
    files: BTreeMap<String, Vec<u8>>,
    streams: BTreeMap<FileHandle, FileStream>,
    next_handle: FileHandle,
    stdin_buf: VecDeque<u8>,
    stdout_buf: Vec<u8>,
    stderr_buf: Vec<u8>,
    pub errno: i32,
}

impl Default for MsvcrtRuntime {
    fn default() -> Self {
        let mut streams = BTreeMap::new();
        streams.insert(
            STDIN_HANDLE,
            FileStream {
                kind: StreamKind::Stdin,
                path: String::new(),
                readable: true,
                writable: false,
                append: false,
                pos: 0,
                eof: false,
                error: false,
                unget: None,
                write_buf: Vec::new(),
            },
        );
        streams.insert(
            STDOUT_HANDLE,
            FileStream {
                kind: StreamKind::Stdout,
                path: String::new(),
                readable: false,
                writable: true,
                append: false,
                pos: 0,
                eof: false,
                error: false,
                unget: None,
                write_buf: Vec::new(),
            },
        );
        streams.insert(
            STDERR_HANDLE,
            FileStream {
                kind: StreamKind::Stderr,
                path: String::new(),
                readable: false,
                writable: true,
                append: false,
                pos: 0,
                eof: false,
                error: false,
                unget: None,
                write_buf: Vec::new(),
            },
        );
        Self {
            files: BTreeMap::new(),
            streams,
            next_handle: 3,
            stdin_buf: VecDeque::new(),
            stdout_buf: Vec::new(),
            stderr_buf: Vec::new(),
            errno: 0,
        }
    }
}

impl MsvcrtRuntime {
    pub fn new() -> Self {
        Self::default()
    }

    /// Seeds a file in the in-memory VFS.
    pub fn insert_file(&mut self, path: &str, data: Vec<u8>) {
        self.files.insert(normalize_path(path), data);
    }

    /// Reads the current persisted contents of a file in the in-memory VFS.
    pub fn get_file(&self, path: &str) -> Option<&[u8]> {
        self.files.get(&normalize_path(path)).map(Vec::as_slice)
    }

    /// Appends bytes to `stdin`.
    pub fn push_stdin(&mut self, data: &[u8]) {
        self.stdin_buf.extend(data);
    }

    /// Flushes `stdout` and returns its accumulated output as UTF-8.
    pub fn take_stdout(&mut self) -> String {
        let _ = self.fflush(STDOUT_HANDLE);
        String::from_utf8_lossy(&std::mem::take(&mut self.stdout_buf)).into_owned()
    }

    /// Flushes `stderr` and returns its accumulated output as UTF-8.
    pub fn take_stderr(&mut self) -> String {
        let _ = self.fflush(STDERR_HANDLE);
        String::from_utf8_lossy(&std::mem::take(&mut self.stderr_buf)).into_owned()
    }

    /// Opens a buffered `FILE*` stream (`"r"`, `"w"`, `"a"`, `"r+"`, `"w+"`, `"a+"`, with optional `b`/`t`).
    pub fn fopen(&mut self, path: &str, mode: &str) -> Result<FileHandle, StdioError> {
        let base = mode.chars().next().ok_or(StdioError::InvalidArgument)?;
        let plus = mode.contains('+');
        let (readable, writable, append, truncate, create) = match base {
            'r' => (true, plus, false, false, false),
            'w' => (plus, true, false, true, true),
            'a' => (plus, true, true, false, true),
            _ => {
                self.errno = EINVAL;
                return Err(StdioError::InvalidArgument);
            }
        };

        let key = normalize_path(path);
        if !self.files.contains_key(&key) {
            if !create {
                self.errno = ENOENT;
                return Err(StdioError::NotFound);
            }
            self.files.insert(key.clone(), Vec::new());
        } else if truncate {
            self.files.insert(key.clone(), Vec::new());
        }

        let pos = if append {
            self.files.get(&key).map_or(0, Vec::len)
        } else {
            0
        };

        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(3);
        self.streams.insert(
            handle,
            FileStream {
                kind: StreamKind::File,
                path: key,
                readable,
                writable,
                append,
                pos,
                eof: false,
                error: false,
                unget: None,
                write_buf: Vec::new(),
            },
        );
        Ok(handle)
    }

    /// Flushes buffered writes on `handle` to the backing store or stdout/stderr.
    pub fn fflush(&mut self, handle: FileHandle) -> Result<(), StdioError> {
        let Some(stream) = self.streams.get_mut(&handle) else {
            self.errno = EBADF;
            return Err(StdioError::BadFile);
        };
        if stream.write_buf.is_empty() {
            return Ok(());
        }
        let pending = std::mem::take(&mut stream.write_buf);
        match stream.kind {
            StreamKind::Stdout => self.stdout_buf.extend_from_slice(&pending),
            StreamKind::Stderr => self.stderr_buf.extend_from_slice(&pending),
            StreamKind::Stdin => {}
            StreamKind::File => {
                let entry = self.files.entry(stream.path.clone()).or_default();
                let start = if stream.append {
                    entry.len()
                } else {
                    stream.pos.saturating_sub(pending.len())
                };
                if start > entry.len() {
                    entry.resize(start, 0);
                }
                let end = start + pending.len();
                if end > entry.len() {
                    entry.resize(end, 0);
                }
                entry[start..end].copy_from_slice(&pending);
                if stream.append {
                    stream.pos = entry.len();
                }
            }
        }
        Ok(())
    }

    /// Reads up to `count` items of `elem_size` bytes into `dst`. Returns items read.
    pub fn fread(
        &mut self,
        handle: FileHandle,
        dst: &mut [u8],
        elem_size: usize,
        count: usize,
    ) -> Result<usize, StdioError> {
        if elem_size == 0 || count == 0 {
            return Ok(0);
        }
        self.fflush(handle)?;
        let max_bytes = elem_size.saturating_mul(count).min(dst.len());
        let Some(stream) = self.streams.get_mut(&handle) else {
            self.errno = EBADF;
            return Err(StdioError::BadFile);
        };
        if !stream.readable {
            stream.error = true;
            self.errno = EACCES;
            return Err(StdioError::AccessDenied);
        }

        let mut read = 0usize;
        if let Some(b) = stream.unget.take() {
            dst[0] = b;
            read = 1;
            stream.pos = stream.pos.saturating_add(1);
        }

        match stream.kind {
            StreamKind::Stdin => {
                while read < max_bytes {
                    if let Some(b) = self.stdin_buf.pop_front() {
                        dst[read] = b;
                        read += 1;
                        stream.pos += 1;
                    } else {
                        stream.eof = true;
                        break;
                    }
                }
            }
            StreamKind::File => {
                let data = self.files.get(&stream.path).map(Vec::as_slice).unwrap_or(&[]);
                let avail = data.len().saturating_sub(stream.pos);
                let to_copy = (max_bytes - read).min(avail);
                if to_copy > 0 {
                    dst[read..read + to_copy]
                        .copy_from_slice(&data[stream.pos..stream.pos + to_copy]);
                    stream.pos += to_copy;
                    read += to_copy;
                }
                if read < max_bytes {
                    stream.eof = true;
                }
            }
            StreamKind::Stdout | StreamKind::Stderr => {
                stream.error = true;
                return Err(StdioError::AccessDenied);
            }
        }

        Ok(read / elem_size)
    }

    /// Writes `count` items of `elem_size` bytes from `src`. Returns items written.
    pub fn fwrite(
        &mut self,
        handle: FileHandle,
        src: &[u8],
        elem_size: usize,
        count: usize,
    ) -> Result<usize, StdioError> {
        if elem_size == 0 || count == 0 {
            return Ok(0);
        }
        let total_bytes = elem_size.saturating_mul(count).min(src.len());
        let should_flush = {
            let Some(stream) = self.streams.get_mut(&handle) else {
                self.errno = EBADF;
                return Err(StdioError::BadFile);
            };
            if !stream.writable {
                stream.error = true;
                self.errno = EACCES;
                return Err(StdioError::AccessDenied);
            }
            stream.unget = None;
            stream.write_buf.extend_from_slice(&src[..total_bytes]);
            stream.pos = stream.pos.saturating_add(total_bytes);
            stream.kind == StreamKind::Stderr || stream.write_buf.len() >= WRITE_BUFFER_THRESHOLD
        };
        if should_flush {
            self.fflush(handle)?;
        }
        Ok(total_bytes / elem_size)
    }

    /// Repositions the stream indicator (`fseek`).
    pub fn fseek(
        &mut self,
        handle: FileHandle,
        offset: i64,
        origin: SeekOrigin,
    ) -> Result<(), StdioError> {
        self.fflush(handle)?;
        let Some(stream) = self.streams.get_mut(&handle) else {
            self.errno = EBADF;
            return Err(StdioError::BadFile);
        };
        let file_len = match stream.kind {
            StreamKind::File => self.files.get(&stream.path).map_or(0, Vec::len) as i64,
            _ => stream.pos as i64,
        };
        let base = match origin {
            SeekOrigin::Set => 0i64,
            SeekOrigin::Cur => stream.pos as i64,
            SeekOrigin::End => file_len,
        };
        let target = base.checked_add(offset).ok_or(StdioError::InvalidArgument)?;
        if target < 0 {
            self.errno = EINVAL;
            return Err(StdioError::InvalidArgument);
        }
        stream.pos = target as usize;
        stream.eof = false;
        stream.unget = None;
        Ok(())
    }

    /// Returns the current byte offset (`ftell`).
    pub fn ftell(&self, handle: FileHandle) -> Result<usize, StdioError> {
        let Some(stream) = self.streams.get(&handle) else {
            return Err(StdioError::BadFile);
        };
        Ok(stream.pos)
    }

    /// Reads a single byte (`fgetc`), returning `None` on EOF.
    pub fn fgetc(&mut self, handle: FileHandle) -> Result<Option<u8>, StdioError> {
        let mut b = [0u8; 1];
        let n = self.fread(handle, &mut b, 1, 1)?;
        Ok(if n == 1 { Some(b[0]) } else { None })
    }

    /// Pushes a single byte back onto the stream (`ungetc`).
    pub fn ungetc(&mut self, handle: FileHandle, byte: u8) -> Result<u8, StdioError> {
        let Some(stream) = self.streams.get_mut(&handle) else {
            self.errno = EBADF;
            return Err(StdioError::BadFile);
        };
        stream.unget = Some(byte);
        stream.eof = false;
        stream.pos = stream.pos.saturating_sub(1);
        Ok(byte)
    }

    /// Reads a line up to `max_len - 1` bytes or `\n` (`fgets`).
    pub fn fgets(&mut self, handle: FileHandle, max_len: usize) -> Result<Option<String>, StdioError> {
        if max_len == 0 {
            return Ok(None);
        }
        let mut buf = Vec::new();
        let limit = max_len.saturating_sub(1);
        while buf.len() < limit {
            match self.fgetc(handle)? {
                Some(b) => {
                    buf.push(b);
                    if b == b'\n' {
                        break;
                    }
                }
                None => break,
            }
        }
        if buf.is_empty() {
            Ok(None)
        } else {
            Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
        }
    }

    /// Writes a formatted string to `handle` (`fprintf`).
    pub fn fprintf(
        &mut self,
        handle: FileHandle,
        fmt: &str,
        args: &[PrintfArg],
    ) -> Result<usize, StdioError> {
        let formatted = format_printf(fmt, args);
        let bytes = formatted.as_bytes();
        self.fwrite(handle, bytes, 1, bytes.len())
    }

    /// Writes a formatted string to `stdout` (`printf`).
    pub fn printf(&mut self, fmt: &str, args: &[PrintfArg]) -> Result<usize, StdioError> {
        self.fprintf(STDOUT_HANDLE, fmt, args)
    }

    pub fn feof(&self, handle: FileHandle) -> bool {
        self.streams.get(&handle).is_some_and(|s| s.eof)
    }

    pub fn ferror(&self, handle: FileHandle) -> bool {
        self.streams.get(&handle).is_some_and(|s| s.error)
    }

    pub fn clearerr(&mut self, handle: FileHandle) {
        if let Some(s) = self.streams.get_mut(&handle) {
            s.eof = false;
            s.error = false;
        }
    }

    pub fn rewind(&mut self, handle: FileHandle) -> Result<(), StdioError> {
        self.fseek(handle, 0, SeekOrigin::Set)?;
        self.clearerr(handle);
        Ok(())
    }

    /// Flushes and closes `handle` (`fclose`). Standard streams flush but remain open.
    pub fn fclose(&mut self, handle: FileHandle) -> Result<(), StdioError> {
        self.fflush(handle)?;
        if handle <= STDERR_HANDLE {
            return Ok(());
        }
        self.streams.remove(&handle).ok_or(StdioError::BadFile)?;
        Ok(())
    }
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn printf_integers_flags_widths_and_lengths() {
        assert_eq!(
            format_printf("%+06d", &[PrintfArg::Int(42)]),
            "+00042"
        );
        assert_eq!(
            format_printf("%-6d|", &[PrintfArg::Int(-7)]),
            "-7    |"
        );
        assert_eq!(
            format_printf("%#x %#X %#o", &[PrintfArg::Uint(255), PrintfArg::Uint(255), PrintfArg::Uint(8)]),
            "0xff 0XFF 010"
        );
        assert_eq!(
            format_printf("%I64u %lld %zu", &[
                PrintfArg::Uint(10_000_000_000),
                PrintfArg::Int(-5_000_000_000),
                PrintfArg::Uint(1234),
            ]),
            "10000000000 -5000000000 1234"
        );
        assert_eq!(
            format_printf("%*.*s %c %p %%", &[
                PrintfArg::Int(6),
                PrintfArg::Int(3),
                PrintfArg::Str("abcdef".to_string()),
                PrintfArg::Char('Z'),
                PrintfArg::Ptr(0x0040_1000),
            ]),
            "   abc Z 0x00401000 %"
        );
    }

    #[test]
    fn printf_floats_and_snprintf_truncation() {
        assert_eq!(
            format_printf("%.2f %+.1e %g %g", &[
                PrintfArg::Float(3.14159),
                PrintfArg::Float(1234.5),
                PrintfArg::Float(0.000012),
                PrintfArg::Float(12.500),
            ]),
            "3.14 +1.2e+03 1.2e-05 12.5"
        );

        let (trunc, total) = snprintf(6, "hello %s", &[PrintfArg::Str("world".to_string())]);
        assert_eq!(trunc, "hello");
        assert_eq!(total, 11);
    }

    #[test]
    fn stdio_file_read_write_seek_fgets_and_std_streams() {
        let mut rt = MsvcrtRuntime::new();
        rt.push_stdin(b"line one\nline two\n");
        assert_eq!(rt.fgets(STDIN_HANDLE, 64).unwrap().as_deref(), Some("line one\n"));
        assert_eq!(rt.fgets(STDIN_HANDLE, 64).unwrap().as_deref(), Some("line two\n"));
        assert_eq!(rt.fgets(STDIN_HANDLE, 64).unwrap(), None);
        assert!(rt.feof(STDIN_HANDLE));

        rt.printf("count=%d\n", &[PrintfArg::Int(9)]).unwrap();
        assert_eq!(rt.take_stdout(), "count=9\n");

        let fh = rt.fopen("C:\\temp\\test.txt", "w+b").unwrap();
        rt.fprintf(fh, "alpha\nbeta\n", &[]).unwrap();
        rt.fflush(fh).unwrap();
        assert_eq!(rt.ftell(fh).unwrap(), 11);

        rt.fseek(fh, 0, SeekOrigin::Set).unwrap();
        assert_eq!(rt.fgets(fh, 32).unwrap().as_deref(), Some("alpha\n"));
        let mut rest = [0u8; 16];
        let n = rt.fread(fh, &mut rest, 1, 16).unwrap();
        assert_eq!(&rest[..n], b"beta\n");
        rt.fclose(fh).unwrap();
        assert_eq!(rt.get_file("C:/TEMP/TEST.TXT"), Some(b"alpha\nbeta\n".as_slice()));
    }

    #[test]
    fn codepage_cp1252_cp437_and_utf16le_roundtrips() {
        // CP1252: Euro (0x80), trademark (0x99), e-acute (0xE9)
        let wide_1252 = multi_byte_to_wide_char(CP_1252, 0, &[0x80, 0x99, 0xE9]).unwrap();
        assert_eq!(wide_1252, vec![0x20AC, 0x2122, 0x00E9]);
        let (back_1252, used_def) = wide_char_to_multi_byte(CP_1252, 0, &wide_1252, None).unwrap();
        assert_eq!(back_1252, vec![0x80, 0x99, 0xE9]);
        assert!(!used_def);

        // CP437: box drawing (0xC9, 0xCD, 0xBB) and pi (0xE3)
        let wide_437 = multi_byte_to_wide_char(CP_437, 0, &[0xC9, 0xCD, 0xBB, 0xE3]).unwrap();
        assert_eq!(wide_437, vec![0x2554, 0x2550, 0x2557, 0x03C0]);
        let (back_437, used_def_437) = wide_char_to_multi_byte(CP_437, 0, &wide_437, None).unwrap();
        assert_eq!(back_437, vec![0xC9, 0xCD, 0xBB, 0xE3]);
        assert!(!used_def_437);

        // UTF-16LE <-> UTF-8 including non-BMP surrogate pair
        let sample = "vibeOS \u{20AC} \u{1F680}";
        let le = utf8_to_utf16le_bytes(sample);
        assert_eq!(utf16le_bytes_to_utf8(&le), sample);

        // MultiByteToWideChar UTF-8 with invalid bytes + MB_ERR_INVALID_CHARS
        assert_eq!(
            multi_byte_to_wide_char(CP_UTF8, MB_ERR_INVALID_CHARS, &[0xFF, 0xFE]),
            Err(ERROR_NO_UNICODE_TRANSLATION)
        );
    }
}
