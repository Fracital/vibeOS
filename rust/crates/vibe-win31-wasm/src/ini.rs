//! Windows 3.1 `WIN.INI` / `SYSTEM.INI` profile reader, writer, and section/key enumerator.
//! Grounded in `CORE/KERNEL/UP.C`.

#[inline]
pub fn ascii_upper(b: u8) -> u8 {
    if b >= b'a' && b <= b'z' {
        b - 32
    } else {
        b
    }
}

pub fn eq_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        if ascii_upper(a[i]) != ascii_upper(b[i]) {
            return false;
        }
    }
    true
}

pub fn trim_ws(mut s: &[u8]) -> &[u8] {
    while !s.is_empty() && matches!(s[0], b' ' | b'\t' | b'\r' | b'\n') {
        s = &s[1..];
    }
    while !s.is_empty() && matches!(s[s.len() - 1], b' ' | b'\t' | b'\r' | b'\n') {
        s = &s[..s.len() - 1];
    }
    s
}

/// Looks up `[section]` / `key=value` in a `WIN.INI` or `SYSTEM.INI` buffer.
pub fn ini_get<'a>(ini: &'a [u8], section: &[u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut in_sec = false;
    let mut start = 0usize;
    while start < ini.len() {
        let mut end = start;
        while end < ini.len() && ini[end] != b'\n' {
            end += 1;
        }
        let line = trim_ws(&ini[start..end]);
        start = end + 1;
        if line.is_empty() || line[0] == b';' {
            continue;
        }
        if line[0] == b'[' && line[line.len() - 1] == b']' {
            let name = trim_ws(&line[1..line.len() - 1]);
            in_sec = eq_icase(name, section);
            continue;
        }
        if in_sec {
            if let Some(eq) = line.iter().position(|&c| c == b'=') {
                let k = trim_ws(&line[..eq]);
                if eq_icase(k, key) {
                    return Some(trim_ws(&line[eq + 1..]));
                }
            }
        }
    }
    None
}

/// Parses an integer value from `[section]` / `key` (like `GetPrivateProfileInt`).
pub fn ini_get_int(ini: &[u8], section: &[u8], key: &[u8], default: i32) -> i32 {
    let Some(val) = ini_get(ini, section, key) else {
        return default;
    };
    if val.is_empty() {
        return default;
    }
    let mut i = 0usize;
    let neg = if val[0] == b'-' {
        i = 1;
        true
    } else if val[0] == b'+' {
        i = 1;
        false
    } else {
        false
    };
    let mut acc: i32 = 0;
    let mut saw_digit = false;
    while i < val.len() && val[i] >= b'0' && val[i] <= b'9' {
        saw_digit = true;
        acc = acc.wrapping_mul(10).wrapping_add((val[i] - b'0') as i32);
        i += 1;
    }
    if !saw_digit {
        return default;
    }
    if neg {
        acc.wrapping_neg()
    } else {
        acc
    }
}

/// Enumerates all `[section]` names into `out` as a double-NUL-terminated byte list.
/// Returns the byte length written (excluding the final extra NUL if empty, or including both NULs).
pub fn ini_enum_sections(ini: &[u8], out: &mut [u8]) -> usize {
    if out.len() < 2 {
        return 0;
    }
    let mut pos = 0usize;
    let mut start = 0usize;
    while start < ini.len() {
        let mut end = start;
        while end < ini.len() && ini[end] != b'\n' {
            end += 1;
        }
        let line = trim_ws(&ini[start..end]);
        start = end + 1;
        if line.len() >= 2 && line[0] == b'[' && line[line.len() - 1] == b']' {
            let name = trim_ws(&line[1..line.len() - 1]);
            if name.is_empty() {
                continue;
            }
            if pos + name.len() + 2 > out.len() {
                break;
            }
            out[pos..pos + name.len()].copy_from_slice(name);
            pos += name.len();
            out[pos] = 0;
            pos += 1;
        }
    }
    out[pos] = 0;
    if pos == 0 {
        0
    } else {
        pos + 1
    }
}

/// Enumerates all key names in `[section]` into `out` as a double-NUL-terminated byte list.
pub fn ini_enum_keys(ini: &[u8], section: &[u8], out: &mut [u8]) -> usize {
    if out.len() < 2 {
        return 0;
    }
    let mut in_sec = false;
    let mut pos = 0usize;
    let mut start = 0usize;
    while start < ini.len() {
        let mut end = start;
        while end < ini.len() && ini[end] != b'\n' {
            end += 1;
        }
        let line = trim_ws(&ini[start..end]);
        start = end + 1;
        if line.is_empty() || line[0] == b';' {
            continue;
        }
        if line[0] == b'[' && line[line.len() - 1] == b']' {
            let name = trim_ws(&line[1..line.len() - 1]);
            in_sec = eq_icase(name, section);
            continue;
        }
        if in_sec {
            if let Some(eq) = line.iter().position(|&c| c == b'=') {
                let k = trim_ws(&line[..eq]);
                if k.is_empty() {
                    continue;
                }
                if pos + k.len() + 2 > out.len() {
                    break;
                }
                out[pos..pos + k.len()].copy_from_slice(k);
                pos += k.len();
                out[pos] = 0;
                pos += 1;
            }
        }
    }
    out[pos] = 0;
    if pos == 0 {
        0
    } else {
        pos + 1
    }
}

/// Writes/updates/deletes a key or section inside `src` into `dst` (matching `WritePrivateProfileString`).
/// - `key == None`: deletes the entire `[section]`.
/// - `value == None`: deletes `key` inside `[section]`.
/// - Otherwise: replaces `key=value` if present, appends to `[section]` if present, or creates `[section]`.
/// Returns the new length in `dst`, or `None` if `dst` is too small.
pub fn ini_set(
    src: &[u8],
    dst: &mut [u8],
    section: &[u8],
    key: Option<&[u8]>,
    value: Option<&[u8]>,
) -> Option<usize> {
    let mut out_len = 0usize;
    let push_bytes = |d: &mut [u8], len: &mut usize, b: &[u8]| -> bool {
        if *len + b.len() > d.len() {
            return false;
        }
        d[*len..*len + b.len()].copy_from_slice(b);
        *len += b.len();
        true
    };

    let mut in_sec = false;
    let mut saw_sec = false;
    let mut replaced_key = false;
    let mut start = 0usize;

    while start < src.len() {
        let mut end = start;
        while end < src.len() && src[end] != b'\n' {
            end += 1;
        }
        let line_end = if end < src.len() { end + 1 } else { end };
        let raw_line = &src[start..line_end];
        let trimmed = trim_ws(&src[start..end]);
        start = line_end;

        let is_header = trimmed.len() >= 2 && trimmed[0] == b'[' && trimmed[trimmed.len() - 1] == b']';
        if is_header {
            // If we are leaving the target section and need to append a new key
            if in_sec && !replaced_key {
                if let (Some(k), Some(v)) = (key, value) {
                    if !push_bytes(dst, &mut out_len, k)
                        || !push_bytes(dst, &mut out_len, b"=")
                        || !push_bytes(dst, &mut out_len, v)
                        || !push_bytes(dst, &mut out_len, b"\r\n")
                    {
                        return None;
                    }
                    replaced_key = true;
                }
            }
            let name = trim_ws(&trimmed[1..trimmed.len() - 1]);
            in_sec = eq_icase(name, section);
            if in_sec {
                saw_sec = true;
                if key.is_none() {
                    // Delete entire section header
                    continue;
                }
            }
            if !push_bytes(dst, &mut out_len, raw_line) {
                return None;
            }
            continue;
        }

        if in_sec {
            if key.is_none() {
                // Deleting whole section: skip all lines inside it
                continue;
            }
            if !trimmed.is_empty() && trimmed[0] != b';' {
                if let Some(eq) = trimmed.iter().position(|&c| c == b'=') {
                    let k = trim_ws(&trimmed[..eq]);
                    if let Some(target_key) = key {
                        if eq_icase(k, target_key) {
                            replaced_key = true;
                            if let Some(v) = value {
                                if !push_bytes(dst, &mut out_len, k)
                                    || !push_bytes(dst, &mut out_len, b"=")
                                    || !push_bytes(dst, &mut out_len, v)
                                    || !push_bytes(dst, &mut out_len, b"\r\n")
                                {
                                    return None;
                                }
                            }
                            continue;
                        }
                    }
                }
            }
        }

        if !push_bytes(dst, &mut out_len, raw_line) {
            return None;
        }
    }

    // If still inside target section at EOF and key wasn't found yet
    if in_sec && !replaced_key {
        if let (Some(k), Some(v)) = (key, value) {
            if out_len > 0 && dst[out_len - 1] != b'\n' {
                if !push_bytes(dst, &mut out_len, b"\r\n") {
                    return None;
                }
            }
            if !push_bytes(dst, &mut out_len, k)
                || !push_bytes(dst, &mut out_len, b"=")
                || !push_bytes(dst, &mut out_len, v)
                || !push_bytes(dst, &mut out_len, b"\r\n")
            {
                return None;
            }
            replaced_key = true;
        }
    }

    // If section didn't exist and we're writing a key=value
    if !saw_sec && !replaced_key {
        if let (Some(k), Some(v)) = (key, value) {
            if out_len > 0 && dst[out_len - 1] != b'\n' {
                if !push_bytes(dst, &mut out_len, b"\r\n") {
                    return None;
                }
            }
            if !push_bytes(dst, &mut out_len, b"[")
                || !push_bytes(dst, &mut out_len, section)
                || !push_bytes(dst, &mut out_len, b"]\r\n")
                || !push_bytes(dst, &mut out_len, k)
                || !push_bytes(dst, &mut out_len, b"=")
                || !push_bytes(dst, &mut out_len, v)
                || !push_bytes(dst, &mut out_len, b"\r\n")
            {
                return None;
            }
        }
    }

    Some(out_len)
}
