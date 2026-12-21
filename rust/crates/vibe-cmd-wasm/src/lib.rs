//! Freestanding Rust port of Windows XP `cmd.exe`
//! (`WINDOWS/system32/cmd.exe`, 389,120 bytes, PE32 i386,
//! SHA-256 `62abed7d45040381bbced97ea7b6c697b418448fd3322fd4bfb2bbfdb6155eb4`).
//!
//! Recovered from `cmd.exe` `.text` (`0x4ad016fc..0x4ad0adc0`):
//! - Operator/delimiter sets: `()|&=,;"` (`0x4ad029b4`), `&<|>` (`0x4ad0a434`)
//! - Default prompt `$P$G` (`0x4ad0a11c`)
//! - Quote-aware (`"..."`) & caret-escaped (`^`) command-line tokenizer
//! - Redirection/chain operator classifier (`>`, `>>`, `<`, `|`, `&`, `&&`, `||`)
//! - Builtin command lookup table (case-insensitive)
//! - `%VAR%` environment substitution engine
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CMD_VERSION: u32 = 1;

// Operator/chaining token kinds.
pub const OP_NONE: u32 = 0;
pub const OP_REDIR_OUT: u32 = 1; // >
pub const OP_REDIR_APPEND: u32 = 2; // >>
pub const OP_REDIR_IN: u32 = 3; // <
pub const OP_PIPE: u32 = 4; // |
pub const OP_CHAIN_ALWAYS: u32 = 5; // &
pub const OP_CHAIN_AND: u32 = 6; // &&
pub const OP_CHAIN_OR: u32 = 7; // ||

// Builtin command IDs.
pub const CMD_UNKNOWN: u32 = 0;
pub const CMD_DIR: u32 = 1;
pub const CMD_CD: u32 = 2;
pub const CMD_CLS: u32 = 3;
pub const CMD_COPY: u32 = 4;
pub const CMD_DEL: u32 = 5;
pub const CMD_ECHO: u32 = 6;
pub const CMD_EXIT: u32 = 7;
pub const CMD_FOR: u32 = 8;
pub const CMD_GOTO: u32 = 9;
pub const CMD_IF: u32 = 10;
pub const CMD_MD: u32 = 11;
pub const CMD_MOVE: u32 = 12;
pub const CMD_PATH: u32 = 13;
pub const CMD_PAUSE: u32 = 14;
pub const CMD_PROMPT: u32 = 15;
pub const CMD_RD: u32 = 16;
pub const CMD_REN: u32 = 17;
pub const CMD_SET: u32 = 18;
pub const CMD_SHIFT: u32 = 19;
pub const CMD_START: u32 = 20;
pub const CMD_TYPE: u32 = 21;
pub const CMD_VER: u32 = 22;
pub const CMD_VOL: u32 = 23;
pub const CMD_CALL: u32 = 24;
pub const CMD_COLOR: u32 = 25;
pub const CMD_TITLE: u32 = 26;

#[inline]
fn ascii_upper(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' { b - 32 } else { b }
}

fn eq_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    for i in 0..a.len() {
        if ascii_upper(a[i]) != ascii_upper(b[i]) { return false; }
    }
    true
}

/// Classifies a Windows XP `cmd.exe` builtin command name (case-insensitive).
pub fn lookup_builtin(name: &[u8]) -> u32 {
    let table: &[(&[u8], u32)] = &[
        (b"DIR", CMD_DIR),
        (b"CD", CMD_CD),
        (b"CHDIR", CMD_CD),
        (b"CLS", CMD_CLS),
        (b"COPY", CMD_COPY),
        (b"DEL", CMD_DEL),
        (b"ERASE", CMD_DEL),
        (b"ECHO", CMD_ECHO),
        (b"EXIT", CMD_EXIT),
        (b"FOR", CMD_FOR),
        (b"GOTO", CMD_GOTO),
        (b"IF", CMD_IF),
        (b"MD", CMD_MD),
        (b"MKDIR", CMD_MD),
        (b"MOVE", CMD_MOVE),
        (b"PATH", CMD_PATH),
        (b"PAUSE", CMD_PAUSE),
        (b"PROMPT", CMD_PROMPT),
        (b"RD", CMD_RD),
        (b"RMDIR", CMD_RD),
        (b"REN", CMD_REN),
        (b"RENAME", CMD_REN),
        (b"SET", CMD_SET),
        (b"SHIFT", CMD_SHIFT),
        (b"START", CMD_START),
        (b"TYPE", CMD_TYPE),
        (b"VER", CMD_VER),
        (b"VOL", CMD_VOL),
        (b"CALL", CMD_CALL),
        (b"COLOR", CMD_COLOR),
        (b"TITLE", CMD_TITLE),
    ];
    for &(k, id) in table {
        if eq_icase(name, k) {
            return id;
        }
    }
    CMD_UNKNOWN
}

/// Classifies leading redirection/pipe/chain operator at `s[0..]` and returns `(op_kind, bytes_consumed)`.
pub fn parse_operator(s: &[u8]) -> (u32, usize) {
    if s.is_empty() { return (OP_NONE, 0); }
    match s[0] {
        b'>' => {
            if s.len() >= 2 && s[1] == b'>' { (OP_REDIR_APPEND, 2) } else { (OP_REDIR_OUT, 1) }
        }
        b'<' => (OP_REDIR_IN, 1),
        b'|' => {
            if s.len() >= 2 && s[1] == b'|' { (OP_CHAIN_OR, 2) } else { (OP_PIPE, 1) }
        }
        b'&' => {
            if s.len() >= 2 && s[1] == b'&' { (OP_CHAIN_AND, 2) } else { (OP_CHAIN_ALWAYS, 1) }
        }
        _ => (OP_NONE, 0),
    }
}

/// Counts tokens in a command line using cmd.exe quoting (`"..."`), `^` escapes,
/// and operator splitting (`&<|>`).
pub fn count_tokens(line: &[u8]) -> u32 {
    let mut i = 0usize;
    let mut count = 0u32;
    while i < line.len() {
        while i < line.len() && (line[i] == b' ' || line[i] == b'\t') {
            i += 1;
        }
        if i >= line.len() { break; }
        let (op, consumed) = parse_operator(&line[i..]);
        if op != OP_NONE {
            count += 1;
            i += consumed;
            continue;
        }
        count += 1;
        let mut in_quotes = false;
        while i < line.len() {
            let b = line[i];
            if b == b'^' && !in_quotes && i + 1 < line.len() {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_quotes = !in_quotes;
                i += 1;
                continue;
            }
            if !in_quotes {
                if b == b' ' || b == b'\t' { break; }
                let (o2, _) = parse_operator(&line[i..]);
                if o2 != OP_NONE { break; }
            }
            i += 1;
        }
    }
    count
}

/// Expands `cmd.exe` prompt tokens (`$P`, `$G`, `$L`, `$B`, `$Q`, `$S`, `$$`, `$_`)
/// matching default `$P$G` (`0x4ad0a11c`).
pub fn expand_prompt(template: &[u8], cwd: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    let mut o = 0usize;
    while i < template.len() && o < out.len() {
        if template[i] == b'$' && i + 1 < template.len() {
            let code = ascii_upper(template[i + 1]);
            match code {
                b'P' => {
                    for &b in cwd {
                        if o >= out.len() { break; }
                        out[o] = b;
                        o += 1;
                    }
                }
                b'G' => { out[o] = b'>'; o += 1; }
                b'L' => { out[o] = b'<'; o += 1; }
                b'B' => { out[o] = b'|'; o += 1; }
                b'Q' => { out[o] = b'='; o += 1; }
                b'S' => { out[o] = b' '; o += 1; }
                b'$' => { out[o] = b'$'; o += 1; }
                b'_' => {
                    if o + 1 < out.len() {
                        out[o] = b'\r';
                        out[o + 1] = b'\n';
                        o += 2;
                    }
                }
                _ => {
                    out[o] = template[i];
                    o += 1;
                    if o < out.len() {
                        out[o] = template[i + 1];
                        o += 1;
                    }
                }
            }
            i += 2;
        } else {
            out[o] = template[i];
            o += 1;
            i += 1;
        }
    }
    o
}

/// Expands a single `%NAME%` environment lookup from `key`/`val` pair or passes literal text.
pub fn expand_single_var(line: &[u8], var_name: &[u8], var_val: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    let mut o = 0usize;
    while i < line.len() && o < out.len() {
        if line[i] == b'%' {
            if i + 1 < line.len() && line[i + 1] == b'%' {
                out[o] = b'%';
                o += 1;
                i += 2;
                continue;
            }
            let mut end = i + 1;
            while end < line.len() && line[end] != b'%' {
                end += 1;
            }
            if end < line.len() {
                let candidate = &line[i + 1..end];
                if eq_icase(candidate, var_name) {
                    for &b in var_val {
                        if o >= out.len() { break; }
                        out[o] = b;
                        o += 1;
                    }
                } else {
                    for &b in &line[i..=end] {
                        if o >= out.len() { break; }
                        out[o] = b;
                        o += 1;
                    }
                }
                i = end + 1;
                continue;
            }
        }
        out[o] = line[i];
        o += 1;
        i += 1;
    }
    o
}

const BUF_CAP: usize = 2048;
const SMALL_CAP: usize = 256;

static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut OUT_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut META_BUF: [u8; SMALL_CAP] = [0; SMALL_CAP];

#[unsafe(no_mangle)] pub extern "C" fn cmd_version() -> u32 { CMD_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn cmd_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn cmd_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn cmd_meta_ptr() -> *mut u8 { core::ptr::addr_of_mut!(META_BUF) as *mut u8 }

#[unsafe(no_mangle)]
pub extern "C" fn cmd_lookup_builtin(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { lookup_builtin(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn cmd_count_tokens(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe { count_tokens(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn cmd_expand_prompt(tpl_len: u32, cwd_len: u32) -> u32 {
    let tl = (tpl_len as usize).min(BUF_CAP);
    let cl = (cwd_len as usize).min(SMALL_CAP);
    unsafe {
        let tpl = &(&*core::ptr::addr_of!(IN_BUF))[..tl];
        let cwd = &(&*core::ptr::addr_of!(META_BUF))[..cl];
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        expand_prompt(tpl, cwd, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cmd_expand_var(line_len: u32, key_len: u32, val_len: u32) -> u32 {
    let ll = (line_len as usize).min(BUF_CAP);
    let kl = (key_len as usize).min(SMALL_CAP);
    let vl = (val_len as usize).min(SMALL_CAP - kl);
    unsafe {
        let line = &(&*core::ptr::addr_of!(IN_BUF))[..ll];
        let meta = &*core::ptr::addr_of!(META_BUF);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        expand_single_var(line, &meta[..kl], &meta[kl..kl + vl], out) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_tokens_and_prompt() {
        assert_eq!(lookup_builtin(b"dir"), CMD_DIR);
        assert_eq!(lookup_builtin(b"MKDIR"), CMD_MD);
        assert_eq!(lookup_builtin(b"notepad"), CMD_UNKNOWN);
        assert_eq!(count_tokens(br#"echo "hello world" >> out.txt && dir /w"#), 7);
        let mut out = [0u8; 64];
        let n = expand_prompt(b"$P$G", b"C:\\WINDOWS", &mut out);
        assert_eq!(&out[..n], b"C:\\WINDOWS>");
        let n2 = expand_single_var(b"echo %USER% %%", b"user", b"Admin", &mut out);
        assert_eq!(&out[..n2], b"echo Admin %");
    }
}
