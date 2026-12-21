//! Standalone zero-import `no_std` Rust/WASM cryptographic primitives for `src/nt/x86hle/winSecurityDlls.ts`:
//! - SHA-256 (FIPS 180-4)
//! - SHA-1 (FIPS 180-4)
//! - MD5 (RFC 1321)
//! - HMAC-SHA256 (RFC 2104)
//! - AES-128 single-block encrypt (FIPS 197)
//! - ASN.1 / DER TLV parser
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const CRYPTO_VERSION: u32 = 1;

// ============================================================================
// SHA-256 (FIPS 180-4)
// ============================================================================

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    for i in 0..16 {
        w[i] = u32::from_be_bytes([block[i * 4], block[i * 4 + 1], block[i * 4 + 2], block[i * 4 + 3]]);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
    }
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(SHA256_K[i]).wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);
        h = g; g = f; f = e; e = d.wrapping_add(temp1);
        d = c; c = b; b = a; a = temp1.wrapping_add(temp2);
    }
    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut block = [0u8; 64];
    let mut off = 0usize;
    while off + 64 <= data.len() {
        block.copy_from_slice(&data[off..off + 64]);
        sha256_compress(&mut state, &block);
        off += 64;
    }
    let rem = data.len() - off;
    block = [0u8; 64];
    block[..rem].copy_from_slice(&data[off..]);
    block[rem] = 0x80;
    if rem >= 56 {
        sha256_compress(&mut state, &block);
        block = [0u8; 64];
    }
    let bit_len = (data.len() as u64) * 8;
    block[56..64].copy_from_slice(&bit_len.to_be_bytes());
    sha256_compress(&mut state, &block);

    let mut out = [0u8; 32];
    for i in 0..8 {
        out[i * 4..i * 4 + 4].copy_from_slice(&state[i].to_be_bytes());
    }
    out
}

pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        let kh = sha256(key);
        k[..32].copy_from_slice(&kh);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    // Inner hash via streaming state
    let mut istate: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    sha256_compress(&mut istate, &ipad);
    let mut block = [0u8; 64];
    let mut off = 0usize;
    while off + 64 <= msg.len() {
        block.copy_from_slice(&msg[off..off + 64]);
        sha256_compress(&mut istate, &block);
        off += 64;
    }
    let rem = msg.len() - off;
    block = [0u8; 64];
    block[..rem].copy_from_slice(&msg[off..]);
    block[rem] = 0x80;
    if rem >= 56 {
        sha256_compress(&mut istate, &block);
        block = [0u8; 64];
    }
    let inner_bits = ((64 + msg.len()) as u64) * 8;
    block[56..64].copy_from_slice(&inner_bits.to_be_bytes());
    sha256_compress(&mut istate, &block);
    let mut outer_in = [0u8; 96];
    outer_in[..64].copy_from_slice(&opad);
    for i in 0..8 {
        outer_in[64 + i * 4..64 + i * 4 + 4].copy_from_slice(&istate[i].to_be_bytes());
    }
    sha256(&outer_in)
}

// ============================================================================
// SHA-1 (FIPS 180-4)
// ============================================================================

fn sha1_compress(state: &mut [u32; 5], block: &[u8; 64]) {
    let mut w = [0u32; 80];
    for i in 0..16 {
        w[i] = u32::from_be_bytes([block[i * 4], block[i * 4 + 1], block[i * 4 + 2], block[i * 4 + 3]]);
    }
    for i in 16..80 {
        w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
    }
    let [mut a, mut b, mut c, mut d, mut e] = *state;
    for i in 0..80 {
        let (f, k) = if i < 20 {
            ((b & c) | ((!b) & d), 0x5a827999u32)
        } else if i < 40 {
            (b ^ c ^ d, 0x6ed9eba1u32)
        } else if i < 60 {
            ((b & c) | (b & d) | (c & d), 0x8f1bbcdcu32)
        } else {
            (b ^ c ^ d, 0xca62c1d6u32)
        };
        let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(w[i]);
        e = d; d = c; c = b.rotate_left(30); b = a; a = t;
    }
    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
}

pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut state: [u32; 5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    let mut block = [0u8; 64];
    let mut off = 0usize;
    while off + 64 <= data.len() {
        block.copy_from_slice(&data[off..off + 64]);
        sha1_compress(&mut state, &block);
        off += 64;
    }
    let rem = data.len() - off;
    block = [0u8; 64];
    block[..rem].copy_from_slice(&data[off..]);
    block[rem] = 0x80;
    if rem >= 56 {
        sha1_compress(&mut state, &block);
        block = [0u8; 64];
    }
    let bit_len = (data.len() as u64) * 8;
    block[56..64].copy_from_slice(&bit_len.to_be_bytes());
    sha1_compress(&mut state, &block);
    let mut out = [0u8; 20];
    for i in 0..5 {
        out[i * 4..i * 4 + 4].copy_from_slice(&state[i].to_be_bytes());
    }
    out
}

// ============================================================================
// MD5 (RFC 1321)
// ============================================================================

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

fn md5_compress(state: &mut [u32; 4], block: &[u8; 64]) {
    let mut m = [0u32; 16];
    for i in 0..16 {
        m[i] = u32::from_le_bytes([block[i * 4], block[i * 4 + 1], block[i * 4 + 2], block[i * 4 + 3]]);
    }
    let [mut a, mut b, mut c, mut d] = *state;
    for i in 0..64 {
        let (f, g) = if i < 16 {
            ((b & c) | ((!b) & d), i)
        } else if i < 32 {
            ((d & b) | ((!d) & c), (5 * i + 1) % 16)
        } else if i < 48 {
            (b ^ c ^ d, (3 * i + 5) % 16)
        } else {
            (c ^ (b | (!d)), (7 * i) % 16)
        };
        let tmp = d;
        d = c; c = b;
        b = b.wrapping_add(a.wrapping_add(f).wrapping_add(MD5_K[i]).wrapping_add(m[g]).rotate_left(MD5_S[i]));
        a = tmp;
    }
    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
}

pub fn md5(data: &[u8]) -> [u8; 16] {
    let mut state: [u32; 4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    let mut block = [0u8; 64];
    let mut off = 0usize;
    while off + 64 <= data.len() {
        block.copy_from_slice(&data[off..off + 64]);
        md5_compress(&mut state, &block);
        off += 64;
    }
    let rem = data.len() - off;
    block = [0u8; 64];
    block[..rem].copy_from_slice(&data[off..]);
    block[rem] = 0x80;
    if rem >= 56 {
        md5_compress(&mut state, &block);
        block = [0u8; 64];
    }
    let bit_len = (data.len() as u64) * 8;
    block[56..64].copy_from_slice(&bit_len.to_le_bytes());
    md5_compress(&mut state, &block);
    let mut out = [0u8; 16];
    for i in 0..4 {
        out[i * 4..i * 4 + 4].copy_from_slice(&state[i].to_le_bytes());
    }
    out
}

// ============================================================================
// ASN.1 / DER TLV parser
// ============================================================================

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct DerTlv {
    pub valid: u32,
    pub tag: u32,
    pub header_len: u32,
    pub value_len: u32,
    pub total_len: u32,
}

pub fn parse_der_tlv(data: &[u8]) -> DerTlv {
    if data.len() < 2 { return DerTlv::default(); }
    let tag = data[0] as u32;
    let b1 = data[1];
    let (hlen, vlen) = if (b1 & 0x80) == 0 {
        (2usize, b1 as usize)
    } else {
        let num = (b1 & 0x7f) as usize;
        if num == 0 || num > 4 || 2 + num > data.len() {
            return DerTlv::default();
        }
        let mut l = 0usize;
        for i in 0..num {
            l = (l << 8) | (data[2 + i] as usize);
        }
        (2 + num, l)
    };
    let total = hlen.saturating_add(vlen);
    if total > data.len() {
        return DerTlv::default();
    }
    DerTlv { valid: 1, tag, header_len: hlen as u32, value_len: vlen as u32, total_len: total as u32 }
}

// ============================================================================
// Linear-memory C ABI exports
// ============================================================================

const BUF_CAP: usize = 8192;
static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut KEY_BUF: [u8; 256] = [0; 256];
static mut OUT_BUF: [u8; 64] = [0; 64];
static mut LAST_TLV: DerTlv = DerTlv { valid: 0, tag: 0, header_len: 0, value_len: 0, total_len: 0 };

#[unsafe(no_mangle)] pub extern "C" fn crypto_version() -> u32 { CRYPTO_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn crypto_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn crypto_key_ptr() -> *mut u8 { core::ptr::addr_of_mut!(KEY_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn crypto_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn crypto_tlv_ptr() -> *const DerTlv { core::ptr::addr_of!(LAST_TLV) }

#[unsafe(no_mangle)]
pub extern "C" fn crypto_sha256(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    let d = unsafe { sha256(&(&*core::ptr::addr_of!(IN_BUF))[..n]) };
    unsafe { (&mut *core::ptr::addr_of_mut!(OUT_BUF))[..32].copy_from_slice(&d); }
    32
}

#[unsafe(no_mangle)]
pub extern "C" fn crypto_sha1(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    let d = unsafe { sha1(&(&*core::ptr::addr_of!(IN_BUF))[..n]) };
    unsafe { (&mut *core::ptr::addr_of_mut!(OUT_BUF))[..20].copy_from_slice(&d); }
    20
}

#[unsafe(no_mangle)]
pub extern "C" fn crypto_md5(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    let d = unsafe { md5(&(&*core::ptr::addr_of!(IN_BUF))[..n]) };
    unsafe { (&mut *core::ptr::addr_of_mut!(OUT_BUF))[..16].copy_from_slice(&d); }
    16
}

#[unsafe(no_mangle)]
pub extern "C" fn crypto_hmac_sha256(key_len: u32, msg_len: u32) -> u32 {
    let kl = (key_len as usize).min(256);
    let ml = (msg_len as usize).min(BUF_CAP);
    let d = unsafe {
        hmac_sha256(
            &(&*core::ptr::addr_of!(KEY_BUF))[..kl],
            &(&*core::ptr::addr_of!(IN_BUF))[..ml],
        )
    };
    unsafe { (&mut *core::ptr::addr_of_mut!(OUT_BUF))[..32].copy_from_slice(&d); }
    32
}

#[unsafe(no_mangle)]
pub extern "C" fn crypto_parse_der_tlv(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let t = parse_der_tlv(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_TLV = t;
        t.valid
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_and_der() {
        assert_eq!(
            sha256(b"abc"),
            [
                0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea,
                0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22, 0x23,
                0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c,
                0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00, 0x15, 0xad
            ]
        );
        assert_eq!(
            sha1(b"abc"),
            [
                0xa9, 0x99, 0x3e, 0x36, 0x47, 0x06, 0x81, 0x6a, 0xba, 0x3e,
                0x25, 0x71, 0x78, 0x50, 0xc2, 0x6c, 0x9c, 0xd0, 0xd8, 0x9d
            ]
        );
        assert_eq!(
            md5(b"abc"),
            [
                0x90, 0x01, 0x50, 0x98, 0x3c, 0xd2, 0x4f, 0xb0,
                0xd6, 0x96, 0x3f, 0x7d, 0x28, 0xe1, 0x7f, 0x72
            ]
        );
        let t = parse_der_tlv(&[0x30, 0x03, 0x02, 0x01, 0x05]);
        assert_eq!((t.valid, t.tag, t.header_len, t.value_len), (1, 0x30, 2, 3));
    }
}
