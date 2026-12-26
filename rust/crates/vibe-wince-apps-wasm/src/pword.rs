//! RichEdit / Pocket Word (`pword`) RTF lexer and plain-text extractor.
//! Grounded in `/home/dev/src/WINCE600/PRIVATE/WCEAPPSFE/OFFICE/WORD/RE3/SRC/rtflex.cpp`.

pub const RTF_SIG: &[u8; 5] = b"{\\rtf";

// Character classification bit flags from RE3 rtflex.cpp.
pub const F_CT: u8 = 0x01; // control char
pub const F_SP: u8 = 0x02; // whitespace
pub const F_BL: u8 = 0x04; // blank (0x20)
pub const F_PN: u8 = 0x08; // punctuation
pub const F_DG: u8 = 0x10; // digit
pub const F_HX: u8 = 0x20; // hex letter
pub const F_UC: u8 = 0x40; // uppercase ASCII
pub const F_LC: u8 = 0x80; // lowercase ASCII

const F_CS: u8 = F_CT | F_SP;
const F_SB: u8 = F_BL | F_SP;
const F_HD: u8 = F_HX | F_DG;
const F_HU: u8 = F_HX | F_UC;
const F_HL: u8 = F_HX | F_LC;

/// Exact 256-entry `rgbCharClass` table from `rtflex.cpp`.
pub const RGB_CHAR_CLASS: [u8; 256] = [
    F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CS, F_CS, F_CS, F_CS, F_CS, F_CT, F_CT,
    F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT, F_CT,
    F_SB, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN,
    F_HD, F_HD, F_HD, F_HD, F_HD, F_HD, F_HD, F_HD, F_HD, F_HD, F_PN, F_PN, F_PN, F_PN, F_PN, F_PN,
    F_PN, F_HU, F_HU, F_HU, F_HU, F_HU, F_HU, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC,
    F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_UC, F_PN, F_PN, F_PN, F_PN, F_PN,
    F_PN, F_HL, F_HL, F_HL, F_HL, F_HL, F_HL, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC,
    F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_LC, F_PN, F_PN, F_PN, F_PN, F_PN,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RtfStats {
    pub out_len: u32,
    pub paragraphs: u32,
    pub bold_toggles: u32,
    pub italic_toggles: u32,
    pub underline_toggles: u32,
    pub max_depth: u32,
}

#[inline]
pub fn is_alpha(b: u8) -> bool {
    (RGB_CHAR_CLASS[b as usize] & (F_UC | F_LC)) != 0
}

#[inline]
pub fn is_digit(b: u8) -> bool {
    (RGB_CHAR_CLASS[b as usize] & F_DG) != 0
}

#[inline]
pub fn is_rtf_document(data: &[u8]) -> bool {
    if data.len() < RTF_SIG.len() {
        return false;
    }
    data[0] == b'{'
        && data[1] == b'\\'
        && (data[2] | 0x20) == b'r'
        && (data[3] | 0x20) == b't'
        && (data[4] | 0x20) == b'f'
}

fn hex_val(b: u8) -> Option<u8> {
    if (b'0'..=b'9').contains(&b) {
        Some(b - b'0')
    } else if (b'a'..=b'f').contains(&b) {
        Some(b - b'a' + 10)
    } else if (b'A'..=b'F').contains(&b) {
        Some(b - b'A' + 10)
    } else {
        None
    }
}

fn push_byte(out: &mut [u8], pos: &mut usize, b: u8) {
    if *pos < out.len() {
        out[*pos] = b;
        *pos += 1;
    }
}

fn is_skip_group_word(word: &[u8]) -> bool {
    matches!(
        word,
        b"fonttbl" | b"colortbl" | b"stylesheet" | b"info" | b"generator" | b"pict" | b"object"
    )
}

fn eq_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if (a[i] | 0x20) != (b[i] | 0x20) {
            return false;
        }
        i += 1;
    }
    true
}

/// Extract plain text and formatting statistics from an RTF buffer.
pub fn extract_rtf_text(input: &[u8], out: &mut [u8]) -> RtfStats {
    let mut stats = RtfStats::default();
    let mut pos = 0usize;
    let mut i = 0usize;
    let mut depth = 0u32;
    let mut skip_depth: Option<u32> = None;
    let mut uc_skip: u8 = 1;
    let mut pending_uc_skip: u8 = 0;

    while i < input.len() {
        let ch = input[i];
        match ch {
            b'{' => {
                depth += 1;
                if depth > stats.max_depth {
                    stats.max_depth = depth;
                }
                i += 1;
            }
            b'}' => {
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= input.len() {
                    break;
                }
                let next = input[i];
                if next == b'*' {
                    if skip_depth.is_none() {
                        skip_depth = Some(depth);
                    }
                    i += 1;
                    continue;
                }
                if next == b'\\' || next == b'{' || next == b'}' {
                    if skip_depth.is_none() {
                        push_byte(out, &mut pos, next);
                    }
                    i += 1;
                    continue;
                }
                if next == b'\'' {
                    i += 1;
                    if i + 1 < input.len() {
                        if let (Some(hi), Some(lo)) = (hex_val(input[i]), hex_val(input[i + 1])) {
                            if skip_depth.is_none() {
                                if pending_uc_skip > 0 {
                                    pending_uc_skip -= 1;
                                } else {
                                    push_byte(out, &mut pos, (hi << 4) | lo);
                                }
                            }
                            i += 2;
                        }
                    }
                    continue;
                }
                if !is_alpha(next) {
                    i += 1;
                    continue;
                }
                let wstart = i;
                while i < input.len() && is_alpha(input[i]) {
                    i += 1;
                }
                let word = &input[wstart..i];
                // Optional signed numeric parameter
                let mut neg = false;
                let mut has_param = false;
                let mut param: i32 = 0;
                if i < input.len() && input[i] == b'-' {
                    neg = true;
                    i += 1;
                }
                while i < input.len() && is_digit(input[i]) {
                    has_param = true;
                    param = param.saturating_mul(10).saturating_add((input[i] - b'0') as i32);
                    i += 1;
                }
                if neg {
                    param = -param;
                }
                // Consume optional single space delimiter
                if i < input.len() && input[i] == b' ' {
                    i += 1;
                }

                if skip_depth.is_none() && is_skip_group_word(word) {
                    skip_depth = Some(depth);
                    continue;
                }
                if skip_depth.is_some() {
                    continue;
                }

                if eq_ci(word, b"par") || eq_ci(word, b"line") {
                    push_byte(out, &mut pos, b'\n');
                    stats.paragraphs += 1;
                } else if eq_ci(word, b"tab") {
                    push_byte(out, &mut pos, b'\t');
                } else if eq_ci(word, b"b") {
                    if !has_param || param != 0 {
                        stats.bold_toggles += 1;
                    }
                } else if eq_ci(word, b"i") {
                    if !has_param || param != 0 {
                        stats.italic_toggles += 1;
                    }
                } else if eq_ci(word, b"ul") {
                    if !has_param || param != 0 {
                        stats.underline_toggles += 1;
                    }
                } else if eq_ci(word, b"uc") && has_param && (0..=16).contains(&param) {
                    uc_skip = param as u8;
                } else if eq_ci(word, b"u") && has_param {
                    let cp = if param < 0 { (param + 65536) as u32 } else { param as u32 };
                    let mut buf = [0u8; 4];
                    if let Some(c) = char::from_u32(cp) {
                        let s = c.encode_utf8(&mut buf);
                        for &b in s.as_bytes() {
                            push_byte(out, &mut pos, b);
                        }
                    } else {
                        push_byte(out, &mut pos, b'?');
                    }
                    pending_uc_skip = uc_skip;
                }
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            _ => {
                if skip_depth.is_none() {
                    if pending_uc_skip > 0 {
                        pending_uc_skip -= 1;
                    } else {
                        push_byte(out, &mut pos, ch);
                    }
                }
                i += 1;
            }
        }
    }
    stats.out_len = pos as u32;
    stats
}
