//! DOSSHELL directory entry sorter, attribute helpers, and DOSSHELL.INI parser.
//! Grounded in `/home/dev/src/dos-6.0/dosshell/shell/sort.c` and
//! `/home/dev/src/dos-6.0/dosshell/iniparse/iniparse.c`.

pub const ATTR_RDONLY: u8 = 0x01;
pub const ATTR_HIDDEN: u8 = 0x02;
pub const ATTR_SYSTEM: u8 = 0x04;
pub const ATTR_VOLID: u8 = 0x08;
pub const ATTR_SUBDIR: u8 = 0x10;
pub const ATTR_ARCHIVE: u8 = 0x20;

pub const SORT_NAME: u8 = 0;
pub const SORT_EXT: u8 = 1;
pub const SORT_DATE: u8 = 2;
pub const SORT_SIZE: u8 = 3;
pub const SORT_DISK: u8 = 4;

pub const DIR_ENTRY_SIZE: usize = 32;
pub const MAX_SORT_ENTRIES: usize = 256;

fn u16_le(b: &[u8], off: usize) -> u16 {
    (b[off] as u16) | ((b[off + 1] as u16) << 8)
}

fn u32_le(b: &[u8], off: usize) -> u32 {
    (b[off] as u32)
        | ((b[off + 1] as u32) << 8)
        | ((b[off + 2] as u32) << 16)
        | ((b[off + 3] as u32) << 24)
}

fn cmp_bytes(a: &[u8], b: &[u8]) -> i32 {
    let n = a.len().min(b.len());
    let mut i = 0usize;
    while i < n {
        if a[i] != b[i] {
            return (a[i] as i32) - (b[i] as i32);
        }
        i += 1;
    }
    (a.len() as i32) - (b.len() as i32)
}

fn entry_cmp(entries: &[u8], ia: usize, ib: usize, sort_key: u8, dirs_first: bool) -> i32 {
    let a = &entries[ia * DIR_ENTRY_SIZE..(ia + 1) * DIR_ENTRY_SIZE];
    let b = &entries[ib * DIR_ENTRY_SIZE..(ib + 1) * DIR_ENTRY_SIZE];

    if dirs_first {
        let da = (a[11] & ATTR_SUBDIR) != 0;
        let db = (b[11] & ATTR_SUBDIR) != 0;
        if da != db {
            return if da { -1 } else { 1 };
        }
    }

    let primary = match sort_key {
        SORT_EXT => {
            let c = cmp_bytes(&a[8..11], &b[8..11]);
            if c != 0 { c } else { cmp_bytes(&a[0..8], &b[0..8]) }
        }
        SORT_DATE => {
            let da = u16_le(a, 24) as i32;
            let db = u16_le(b, 24) as i32;
            if da != db {
                da - db
            } else {
                (u16_le(a, 22) as i32) - (u16_le(b, 22) as i32)
            }
        }
        SORT_SIZE => {
            let sa = u32_le(a, 28);
            let sb = u32_le(b, 28);
            if sa < sb { -1 } else if sa > sb { 1 } else { 0 }
        }
        SORT_DISK => (ia as i32) - (ib as i32),
        _ => {
            let c = cmp_bytes(&a[0..8], &b[0..8]);
            if c != 0 { c } else { cmp_bytes(&a[8..11], &b[8..11]) }
        }
    };

    if primary != 0 {
        primary
    } else {
        cmp_bytes(&a[0..11], &b[0..11])
    }
}

/// Sort an array of 32-byte DOS directory entries.
/// Writes sorted 0-based indices (u16 LE) into `out` and returns the count.
pub fn dosshell_sort_entries(
    entries: &[u8],
    sort_key: u8,
    descending: bool,
    dirs_first: bool,
    out: &mut [u8],
) -> usize {
    let total = (entries.len() / DIR_ENTRY_SIZE).min(MAX_SORT_ENTRIES);
    let mut idxs = [0u16; MAX_SORT_ENTRIES];
    let mut count = 0usize;

    let mut i = 0usize;
    while i < total {
        let base = i * DIR_ENTRY_SIZE;
        let first = entries[base];
        // Skip empty (0x00), deleted (0xE5), or volume label entries
        if first != 0x00 && first != 0xE5 && (entries[base + 11] & ATTR_VOLID) == 0 {
            idxs[count] = i as u16;
            count += 1;
        }
        i += 1;
    }

    // Insertion sort (stable, small no_std footprint, ideal for directory views)
    let mut a = 1usize;
    while a < count {
        let key = idxs[a];
        let mut b = a;
        while b > 0 {
            let mut c = entry_cmp(entries, idxs[b - 1] as usize, key as usize, sort_key, dirs_first);
            if descending {
                c = -c;
            }
            if c > 0 {
                idxs[b] = idxs[b - 1];
                b -= 1;
            } else {
                break;
            }
        }
        idxs[b] = key;
        a += 1;
    }

    let max_out = (out.len() / 2).min(count);
    let mut k = 0usize;
    while k < max_out {
        out[k * 2] = (idxs[k] & 0xff) as u8;
        out[k * 2 + 1] = ((idxs[k] >> 8) & 0xff) as u8;
        k += 1;
    }
    max_out
}

fn eq_ascii_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0usize;
    while i < a.len() {
        let ca = if a[i] >= b'a' && a[i] <= b'z' { a[i] - 32 } else { a[i] };
        let cb = if b[i] >= b'a' && b[i] <= b'z' { b[i] - 32 } else { b[i] };
        if ca != cb {
            return false;
        }
        i += 1;
    }
    true
}

fn trim(s: &[u8]) -> &[u8] {
    let mut start = 0usize;
    let mut end = s.len();
    while start < end && (s[start] == b' ' || s[start] == b'\t' || s[start] == b'\r') {
        start += 1;
    }
    while end > start && (s[end - 1] == b' ' || s[end - 1] == b'\t' || s[end - 1] == b'\r') {
        end -= 1;
    }
    &s[start..end]
}

/// Look up `key` inside `[section]` in a DOSSHELL.INI text buffer.
/// Returns byte length written to `out`, or `-1` if not found.
pub fn dosshell_ini_get(ini: &[u8], section: &[u8], key: &[u8], out: &mut [u8]) -> i32 {
    let mut in_section = section.is_empty();
    let mut pos = 0usize;

    while pos < ini.len() {
        let start = pos;
        while pos < ini.len() && ini[pos] != b'\n' {
            pos += 1;
        }
        let line = trim(&ini[start..pos]);
        if pos < ini.len() {
            pos += 1;
        }
        if line.is_empty() || line[0] == b';' {
            continue;
        }
        if line[0] == b'[' {
            if let Some(close) = line.iter().position(|&c| c == b']') {
                let sec = trim(&line[1..close]);
                in_section = eq_ascii_ci(sec, section);
            }
            continue;
        }
        if in_section {
            if let Some(eq) = line.iter().position(|&c| c == b'=') {
                let k = trim(&line[..eq]);
                if eq_ascii_ci(k, key) {
                    let val = trim(&line[eq + 1..]);
                    let n = val.len().min(out.len());
                    let mut j = 0usize;
                    while j < n {
                        out[j] = val[j];
                        j += 1;
                    }
                    return n as i32;
                }
            }
        }
    }
    -1
}
