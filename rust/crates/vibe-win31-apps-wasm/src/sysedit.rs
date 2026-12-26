//! Windows 3.1 SysEdit core grounded in `WIN31/WIN31/APPS/SYSEDIT/SYSEDIT.H`.

/// Canonical 4 files opened by Windows 3.1 `SYSEDIT.EXE`.
pub const SYSEDIT_FILES: [&[u8]; 4] = [
    b"AUTOEXEC.BAT",
    b"CONFIG.SYS",
    b"WIN.INI",
    b"SYSTEM.INI",
];

#[inline]
fn ascii_lower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' { b + 32 } else { b }
}

#[inline]
fn eq_at(haystack: &[u8], off: usize, needle: &[u8], match_case: bool) -> bool {
    let mut j = 0usize;
    while j < needle.len() {
        let a = haystack[off + j];
        let b = needle[j];
        if match_case {
            if a != b {
                return false;
            }
        } else if ascii_lower(a) != ascii_lower(b) {
            return false;
        }
        j += 1;
    }
    true
}

/// Forward/backward find matching SysEdit `IDD_FIND` / `IDD_PREV` / `IDD_NEXT` / `IDD_CASE`.
pub fn find_text(haystack: &[u8], needle: &[u8], start_off: usize, forward: bool, match_case: bool) -> i32 {
    if needle.is_empty() || needle.len() > haystack.len() {
        return -1;
    }
    let last = haystack.len() - needle.len();
    if forward {
        let mut i = start_off.min(last + 1);
        while i <= last {
            if eq_at(haystack, i, needle, match_case) {
                return i as i32;
            }
            i += 1;
        }
        -1
    } else {
        let mut i = start_off.min(last) as isize;
        while i >= 0 {
            if eq_at(haystack, i as usize, needle, match_case) {
                return i as i32;
            }
            i -= 1;
        }
        -1
    }
}
