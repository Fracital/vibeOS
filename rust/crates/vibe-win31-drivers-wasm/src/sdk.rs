//! Windows 3.1 `SDK/VER` (`VS_FIXEDFILEINFO` parser) and `SDK/COMMDLG`
//! filter/wildcard pattern matcher.

pub const VS_FFI_SIGNATURE: u32 = 0xFEEF_04BD;
pub const VS_FIXEDFILEINFO_LEN: usize = 52;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FixedFileInfo {
    pub signature: u32,
    pub struc_version: u32,
    pub file_version_ms: u32,
    pub file_version_ls: u32,
    pub product_version_ms: u32,
    pub product_version_ls: u32,
    pub file_flags_mask: u32,
    pub file_flags: u32,
    pub file_os: u32,
    pub file_type: u32,
    pub file_subtype: u32,
    pub file_date_ms: u32,
    pub file_date_ls: u32,
}

fn read_u32_le(data: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

/// Find the byte offset of `VS_FFI_SIGNATURE` (`0xFEEF04BD`) inside a version resource blob.
pub fn find_fixed_file_info(data: &[u8]) -> i32 {
    if data.len() < VS_FIXEDFILEINFO_LEN {
        return -1;
    }
    let sig_bytes = VS_FFI_SIGNATURE.to_le_bytes();
    let end = data.len() - VS_FIXEDFILEINFO_LEN;
    let mut i = 0;
    while i <= end {
        if data[i..i + 4] == sig_bytes {
            return i as i32;
        }
        i += 1;
    }
    -1
}

/// Parse a `VS_FIXEDFILEINFO` structure starting at offset 0 of `data`.
pub fn parse_fixed_file_info(data: &[u8]) -> Option<FixedFileInfo> {
    if data.len() < VS_FIXEDFILEINFO_LEN {
        return None;
    }
    let sig = read_u32_le(data, 0);
    if sig != VS_FFI_SIGNATURE {
        return None;
    }
    Some(FixedFileInfo {
        signature: sig,
        struc_version: read_u32_le(data, 4),
        file_version_ms: read_u32_le(data, 8),
        file_version_ls: read_u32_le(data, 12),
        product_version_ms: read_u32_le(data, 16),
        product_version_ls: read_u32_le(data, 20),
        file_flags_mask: read_u32_le(data, 24),
        file_flags: read_u32_le(data, 28),
        file_os: read_u32_le(data, 32),
        file_type: read_u32_le(data, 36),
        file_subtype: read_u32_le(data, 40),
        file_date_ms: read_u32_le(data, 44),
        file_date_ls: read_u32_le(data, 48),
    })
}

fn ascii_upper(b: u8) -> u8 {
    if b.is_ascii_lowercase() {
        b - 32
    } else {
        b
    }
}

/// Case-insensitive wildcard matcher supporting `*` and `?` for COMMDLG file dialogs.
pub fn match_pattern(pattern: &[u8], name: &[u8]) -> bool {
    let mut pi = 0usize;
    let mut ni = 0usize;
    let mut star_pi: Option<usize> = None;
    let mut star_ni = 0usize;

    while ni < name.len() {
        if pi < pattern.len() && (pattern[pi] == b'?' || ascii_upper(pattern[pi]) == ascii_upper(name[ni])) {
            pi += 1;
            ni += 1;
        } else if pi < pattern.len() && pattern[pi] == b'*' {
            star_pi = Some(pi);
            pi += 1;
            star_ni = ni;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ni += 1;
            ni = star_ni;
        } else {
            return false;
        }
    }

    while pi < pattern.len() && pattern[pi] == b'*' {
        pi += 1;
    }

    pi == pattern.len()
}

/// Match a filename against a semicolon-separated COMMDLG filter list such as `"*.TXT;*.INI"`.
pub fn match_filter_list(filters: &[u8], name: &[u8]) -> bool {
    let mut start = 0usize;
    while start <= filters.len() {
        let mut end = start;
        while end < filters.len() && filters[end] != b';' {
            end += 1;
        }
        let mut pat = &filters[start..end];
        while !pat.is_empty() && pat[0] == b' ' {
            pat = &pat[1..];
        }
        while !pat.is_empty() && pat[pat.len() - 1] == b' ' {
            pat = &pat[..pat.len() - 1];
        }
        if !pat.is_empty() && match_pattern(pat, name) {
            return true;
        }
        if end == filters.len() {
            break;
        }
        start = end + 1;
    }
    false
}
