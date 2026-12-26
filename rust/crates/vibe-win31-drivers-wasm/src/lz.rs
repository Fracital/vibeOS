//! Windows 3.1 `CORE/LZ/LZEXPAND` decompression grounded in `LZPRIV.H`.
//! Supports SZDD (`SZDD\x88\xF0\x27\x33`) and KWAJ (`KWAJ\x88\xF0\x27\xD1`) headers
//! and ring-buffer LZSS expansion.

pub const SZDD_MAGIC: [u8; 8] = [0x53, 0x5A, 0x44, 0x44, 0x88, 0xF0, 0x27, 0x33];
pub const KWAJ_MAGIC: [u8; 8] = [0x4B, 0x57, 0x41, 0x4A, 0x88, 0xF0, 0x27, 0xD1];

pub const SZDD_HEADER_LEN: usize = 14;
pub const KWAJ_MIN_HEADER_LEN: usize = 14;

/// Constants from `LZPRIV.H`.
pub const RING_BUF_LEN: usize = 4096;
pub const MAX_RING_BUF_LEN: usize = 4224;
pub const RING_INIT_POS: usize = RING_BUF_LEN - 16; // 0x0FF0

pub fn is_szdd(data: &[u8]) -> bool {
    data.len() >= SZDD_HEADER_LEN && data[..8] == SZDD_MAGIC
}

pub fn is_kwaj(data: &[u8]) -> bool {
    data.len() >= KWAJ_MIN_HEADER_LEN && data[..8] == KWAJ_MAGIC
}

pub fn szdd_missing_char(data: &[u8]) -> u8 {
    if is_szdd(data) {
        data[9]
    } else {
        0
    }
}

pub fn szdd_uncomp_size(data: &[u8]) -> u32 {
    if !is_szdd(data) {
        return 0;
    }
    u32::from_le_bytes([data[10], data[11], data[12], data[13]])
}

/// Decompress an SZDD stream (`algorithm == b'A'`) using a 4096-byte ring buffer.
/// Returns the number of bytes written to `out`, or a negative error code.
pub fn szdd_decompress(input: &[u8], out: &mut [u8], ring: &mut [u8; MAX_RING_BUF_LEN]) -> i32 {
    if !is_szdd(input) {
        return -1;
    }
    if input[8] != b'A' {
        return -2;
    }
    let expected = szdd_uncomp_size(input) as usize;
    ring[..RING_BUF_LEN].fill(b' ');

    let mut rpos = RING_INIT_POS;
    let mut ip = SZDD_HEADER_LEN;
    let mut op = 0usize;
    let mut flags: u32 = 0;

    while ip < input.len() {
        flags >>= 1;
        if (flags & 0x100) == 0 {
            flags = (input[ip] as u32) | 0xFF00;
            ip += 1;
            if ip >= input.len() {
                break;
            }
        }
        if (flags & 1) != 0 {
            let b = input[ip];
            ip += 1;
            if op < out.len() {
                out[op] = b;
            }
            op += 1;
            ring[rpos] = b;
            rpos = (rpos + 1) & (RING_BUF_LEN - 1);
        } else {
            if ip + 1 >= input.len() {
                break;
            }
            let b0 = input[ip] as usize;
            let b1 = input[ip + 1] as usize;
            ip += 2;
            let mut match_pos = b0 | ((b1 & 0xF0) << 4);
            let match_len = (b1 & 0x0F) + 3;
            for _ in 0..match_len {
                let b = ring[match_pos & (RING_BUF_LEN - 1)];
                match_pos = match_pos.wrapping_add(1);
                if op < out.len() {
                    out[op] = b;
                }
                op += 1;
                ring[rpos] = b;
                rpos = (rpos + 1) & (RING_BUF_LEN - 1);
                if expected > 0 && op >= expected {
                    break;
                }
            }
        }
        if op >= out.len() || (expected > 0 && op >= expected) {
            break;
        }
    }

    op.min(out.len()) as i32
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KwajHeader {
    pub method: u16,
    pub data_offset: usize,
    pub header_flags: u16,
    pub uncomp_size: u32,
}

pub fn parse_kwaj_header(data: &[u8]) -> Option<KwajHeader> {
    if !is_kwaj(data) {
        return None;
    }
    let method = u16::from_le_bytes([data[8], data[9]]);
    let data_offset = u16::from_le_bytes([data[10], data[11]]) as usize;
    let header_flags = u16::from_le_bytes([data[12], data[13]]);
    if data_offset > data.len() || data_offset < KWAJ_MIN_HEADER_LEN {
        return None;
    }
    let mut uncomp_size = 0u32;
    let cursor = KWAJ_MIN_HEADER_LEN;
    if (header_flags & 0x01) != 0 {
        if cursor + 4 > data_offset {
            return None;
        }
        uncomp_size = u32::from_le_bytes([
            data[cursor],
            data[cursor + 1],
            data[cursor + 2],
            data[cursor + 3],
        ]);
    }
    Some(KwajHeader {
        method,
        data_offset,
        header_flags,
        uncomp_size,
    })
}

/// Decompress a KWAJ stream supporting methods:
/// - 0: stored (raw copy)
/// - 1: XOR 0xFF stored
/// - 3: LZSS (4096-byte ring buffer, matching Win3.1 LZEXPAND variant)
pub fn kwaj_decompress(input: &[u8], out: &mut [u8], ring: &mut [u8; MAX_RING_BUF_LEN]) -> i32 {
    let Some(hdr) = parse_kwaj_header(input) else {
        return -1;
    };
    let payload = &input[hdr.data_offset..];
    match hdr.method {
        0 => {
            let n = payload.len().min(out.len());
            out[..n].copy_from_slice(&payload[..n]);
            n as i32
        }
        1 => {
            let n = payload.len().min(out.len());
            for i in 0..n {
                out[i] = payload[i] ^ 0xFF;
            }
            n as i32
        }
        3 => {
            ring[..RING_BUF_LEN].fill(b' ');
            let mut rpos = RING_INIT_POS;
            let mut ip = 0usize;
            let mut op = 0usize;
            let mut flags: u32 = 0;
            let expected = hdr.uncomp_size as usize;

            while ip < payload.len() {
                flags >>= 1;
                if (flags & 0x100) == 0 {
                    flags = (payload[ip] as u32) | 0xFF00;
                    ip += 1;
                    if ip >= payload.len() {
                        break;
                    }
                }
                if (flags & 1) != 0 {
                    let b = payload[ip];
                    ip += 1;
                    if op < out.len() {
                        out[op] = b;
                    }
                    op += 1;
                    ring[rpos] = b;
                    rpos = (rpos + 1) & (RING_BUF_LEN - 1);
                } else {
                    if ip + 1 >= payload.len() {
                        break;
                    }
                    let b0 = payload[ip] as usize;
                    let b1 = payload[ip + 1] as usize;
                    ip += 2;
                    let mut match_pos = b0 | ((b1 & 0xF0) << 4);
                    let match_len = (b1 & 0x0F) + 3;
                    for _ in 0..match_len {
                        let b = ring[match_pos & (RING_BUF_LEN - 1)];
                        match_pos = match_pos.wrapping_add(1);
                        if op < out.len() {
                            out[op] = b;
                        }
                        op += 1;
                        ring[rpos] = b;
                        rpos = (rpos + 1) & (RING_BUF_LEN - 1);
                        if expected > 0 && op >= expected {
                            break;
                        }
                    }
                }
                if op >= out.len() || (expected > 0 && op >= expected) {
                    break;
                }
            }
            op.min(out.len()) as i32
        }
        _ => -2,
    }
}
