//! Registry Editor (`regedt32`) hive header (`regf`), HKEY path splitter,
//! and value type/data formatters.
//! Grounded in `/home/dev/src/NT-782/PRIVATE/UTILS/REGEDIT/` and NT `regf` hive format.

pub const HKEY_CLASSES_ROOT: u32 = 0x8000_0000;
pub const HKEY_CURRENT_USER: u32 = 0x8000_0001;
pub const HKEY_LOCAL_MACHINE: u32 = 0x8000_0002;
pub const HKEY_USERS: u32 = 0x8000_0003;
pub const HKEY_CURRENT_CONFIG: u32 = 0x8000_0005;

pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_DWORD_BIG_ENDIAN: u32 = 5;
pub const REG_LINK: u32 = 6;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_RESOURCE_LIST: u32 = 8;
pub const REG_QWORD: u32 = 11;

pub const REGF_MAGIC: u32 = 0x6667_6572; // "regf"
pub const REGF_HEADER_SIZE: usize = 512;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RegfHeader {
    pub seq1: u32,
    pub seq2: u32,
    pub major_ver: u32,
    pub minor_ver: u32,
    pub root_cell_offset: u32,
    pub hive_bins_size: u32,
    pub checksum: u32,
    pub checksum_ok: bool,
    pub dirty: bool,
}

#[inline]
fn rd_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

pub fn compute_regf_checksum(buf: &[u8]) -> u32 {
    let mut x = 0u32;
    let mut i = 0usize;
    while i + 4 <= 508 && i + 4 <= buf.len() {
        x ^= rd_u32(buf, i);
        i += 4;
    }
    if x == 0xffff_ffff {
        0xffff_fffe
    } else if x == 0 {
        1
    } else {
        x
    }
}

pub fn parse_regf_header(buf: &[u8]) -> Option<RegfHeader> {
    if buf.len() < REGF_HEADER_SIZE || rd_u32(buf, 0) != REGF_MAGIC {
        return None;
    }
    let seq1 = rd_u32(buf, 4);
    let seq2 = rd_u32(buf, 8);
    let major_ver = rd_u32(buf, 20);
    let minor_ver = rd_u32(buf, 24);
    let root_cell_offset = rd_u32(buf, 36);
    let hive_bins_size = rd_u32(buf, 40);
    let checksum = rd_u32(buf, 508);
    let computed = compute_regf_checksum(buf);
    Some(RegfHeader {
        seq1,
        seq2,
        major_ver,
        minor_ver,
        root_cell_offset,
        hive_bins_size,
        checksum,
        checksum_ok: checksum == computed,
        dirty: seq1 != seq2,
    })
}

pub fn value_type_name(reg_type: u32) -> &'static [u8] {
    match reg_type {
        REG_NONE => b"REG_NONE",
        REG_SZ => b"REG_SZ",
        REG_EXPAND_SZ => b"REG_EXPAND_SZ",
        REG_BINARY => b"REG_BINARY",
        REG_DWORD => b"REG_DWORD",
        REG_DWORD_BIG_ENDIAN => b"REG_DWORD_BIG_ENDIAN",
        REG_LINK => b"REG_LINK",
        REG_MULTI_SZ => b"REG_MULTI_SZ",
        REG_RESOURCE_LIST => b"REG_RESOURCE_LIST",
        REG_QWORD => b"REG_QWORD",
        _ => b"REG_UNKNOWN",
    }
}

fn eq_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        if a[i].to_ascii_uppercase() != b[i].to_ascii_uppercase() {
            return false;
        }
    }
    true
}

/// Resolves root hive prefix from a path like `HKLM\SOFTWARE\Microsoft`.
/// Returns `(hkey_id, subkey_offset)`. Returns `(0, 0)` if unrecognized.
pub fn split_hive_path(path: &[u8]) -> (u32, usize) {
    let sep = path.iter().position(|&c| c == b'\\' || c == b'/').unwrap_or(path.len());
    let head = &path[..sep];
    let sub_off = if sep < path.len() { sep + 1 } else { path.len() };
    let hkey = if eq_ci(head, b"HKCR") || eq_ci(head, b"HKEY_CLASSES_ROOT") {
        HKEY_CLASSES_ROOT
    } else if eq_ci(head, b"HKCU") || eq_ci(head, b"HKEY_CURRENT_USER") {
        HKEY_CURRENT_USER
    } else if eq_ci(head, b"HKLM") || eq_ci(head, b"HKEY_LOCAL_MACHINE") {
        HKEY_LOCAL_MACHINE
    } else if eq_ci(head, b"HKU") || eq_ci(head, b"HKEY_USERS") {
        HKEY_USERS
    } else if eq_ci(head, b"HKCC") || eq_ci(head, b"HKEY_CURRENT_CONFIG") {
        HKEY_CURRENT_CONFIG
    } else {
        0
    };
    if hkey == 0 {
        (0, 0)
    } else {
        (hkey, sub_off)
    }
}

pub fn format_dword_value(v: u32, out: &mut [u8]) -> usize {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut pos = 0usize;
    if pos + 10 <= out.len() {
        out[pos] = b'0';
        out[pos + 1] = b'x';
        pos += 2;
        for shift in (0..8).rev() {
            let nibble = ((v >> (shift * 4)) & 0xf) as usize;
            out[pos] = HEX[nibble];
            pos += 1;
        }
    }
    if pos + 2 <= out.len() {
        out[pos] = b' ';
        out[pos + 1] = b'(';
        pos += 2;
    }
    let mut tmp = [0u8; 12];
    let mut n = 0;
    let mut d = v;
    if d == 0 {
        tmp[0] = b'0';
        n = 1;
    } else {
        while d > 0 {
            tmp[n] = b'0' + (d % 10) as u8;
            d /= 10;
            n += 1;
        }
    }
    while n > 0 && pos < out.len() {
        n -= 1;
        out[pos] = tmp[n];
        pos += 1;
    }
    if pos < out.len() {
        out[pos] = b')';
        pos += 1;
    }
    pos
}
