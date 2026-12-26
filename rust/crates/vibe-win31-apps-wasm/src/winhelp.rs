//! Windows 3.1 WinHelp core grounded in `WIN31/WINHELP/HELP3.1/SRC/ZECK/{ZECK.H, ZKDECO.C}`.

pub const HLP_MAGIC: u32 = 0x0003_5F3F; // "?_\x03\x00"
pub const CB_BUF_MAX: usize = 4096;
pub const CB_INDEX: usize = 2;
pub const CB_STR_MAX: usize = 16 + CB_INDEX; // 18
pub const RING_MOD: usize = CB_BUF_MAX - 1; // 4095, matching ZKDECO.C `%= cbBufMax - 1`

#[inline]
pub fn validate_hlp_magic(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == HLP_MAGIC
}

/// Exact Zeck LZ77 decompressor matching `CbDecompress()` in `ZKDECO.C`.
/// Caller provides `ring` of length `CB_BUF_MAX` (4096 bytes) so zero heap allocation occurs.
/// Returns number of bytes written to `out`.
pub fn zeck_decompress(src: &[u8], out: &mut [u8], ring: &mut [u8; CB_BUF_MAX]) -> usize {
    let init_len = CB_BUF_MAX - CB_STR_MAX;
    let mut i = 0usize;
    while i < init_len {
        ring[i] = b' ';
        i += 1;
    }
    let mut ib_buf_cur = init_len;
    let mut f_flags: u32 = 0;
    let mut sp = 0usize;
    let mut dp = 0usize;

    while sp < src.len() {
        let mut b = src[sp];
        sp += 1;

        f_flags >>= 1;
        if (f_flags & 0x100) == 0 {
            f_flags = (b as u32) | 0xFF00;
            if sp >= src.len() {
                break;
            }
            b = src[sp];
            sp += 1;
        }

        if (f_flags & 1) != 0 {
            if dp < out.len() {
                out[dp] = b;
            }
            dp += 1;
            ring[ib_buf_cur] = b;
            ib_buf_cur = (ib_buf_cur + 1) % RING_MOD;
        } else {
            if sp >= src.len() {
                break;
            }
            let cb_byte = src[sp];
            sp += 1;
            let ib_start = (((cb_byte as usize) & 0xF0) << 4) | (b as usize);
            let count = ((cb_byte as usize) & 0x0F) + CB_INDEX;
            let mut ib = 0usize;
            while ib <= count {
                let decoded = ring[(ib_start + ib) % RING_MOD];
                if dp < out.len() {
                    out[dp] = decoded;
                }
                dp += 1;
                ring[ib_buf_cur] = decoded;
                ib_buf_cur = (ib_buf_cur + 1) % RING_MOD;
                ib += 1;
            }
        }
    }
    dp.min(out.len())
}
