//! Windows Security & Cryptography (`advapi32`, `bcrypt`, `crypt32`, `secur32`):
//! pure-Rust MD5, SHA-1, SHA-256, HMAC-SHA256, PBKDF2-HMAC-SHA256, RC4,
//! AES-128/256 CBC/GCM, ChaCha20/deterministic CSPRNG (`BCryptGenRandom` /
//! `CryptGenRandom`), DPAPI (`CryptProtectData` / `CryptUnprotectData`), and
//! SDDL/SID/ACL security descriptor parser.

use std::collections::BTreeMap;
use std::fmt;

use super::{Handle, NtStatus, WinError};

// CryptoAPI algorithm IDs.
pub const CALG_MD5: u32 = 0x0000_8003;
pub const CALG_SHA1: u32 = 0x0000_8004;
pub const CALG_SHA_256: u32 = 0x0000_800C;

// CNG flags.
pub const BCRYPT_ALG_HANDLE_HMAC_FLAG: u32 = 0x0000_0008;
pub const BCRYPT_BLOCK_PADDING: u32 = 0x0000_0001;

// DPAPI flags.
pub const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x0000_0001;
pub const CRYPTPROTECT_LOCAL_MACHINE: u32 = 0x0000_0004;

// Generic & standard access mask bits for SDDL/ACL.
pub const GENERIC_ALL: u32 = 0x1000_0000;
pub const GENERIC_EXECUTE: u32 = 0x2000_0000;
pub const GENERIC_WRITE: u32 = 0x4000_0000;
pub const GENERIC_READ: u32 = 0x8000_0000;
pub const FILE_ALL_ACCESS: u32 = 0x001F_01FF;
pub const FILE_GENERIC_READ: u32 = 0x0012_0089;
pub const FILE_GENERIC_WRITE: u32 = 0x0012_0116;
pub const FILE_GENERIC_EXECUTE: u32 = 0x0012_00A0;
pub const KEY_ALL_ACCESS: u32 = 0x000F_003F;
pub const KEY_READ: u32 = 0x0002_0019;
pub const KEY_WRITE: u32 = 0x0002_0006;

const DPAPI_MAGIC: &[u8; 8] = b"VBDPAPI1";

// ============================================================================
// Pure-Rust Cryptographic Primitives
// ============================================================================

// --- MD5 (RFC 1321) ---

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
    14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
    21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xD76A_A478, 0xE8C7_B756, 0x2420_70DB, 0xC1BD_CEEE, 0xF57C_0FAF, 0x4787_C62A, 0xA830_4613,
    0xFD46_9501, 0x6980_98D8, 0x8B44_F7AF, 0xFFFF_5BB1, 0x895C_D7BE, 0x6B90_1122, 0xFD98_7193,
    0xA679_438E, 0x49B4_0821, 0xF61E_2562, 0xC040_B340, 0x265E_5A51, 0xE9B6_C7AA, 0xD62F_105D,
    0x0244_1453, 0xD8A1_E681, 0xE7D3_FBC8, 0x21E1_CDE6, 0xC337_07D6, 0xF4D5_0D87, 0x455A_14ED,
    0xA9E3_E905, 0xFCEF_A3F8, 0x676F_02D9, 0x8D2A_4C8A, 0xFFFA_3942, 0x8771_F681, 0x6D9D_6122,
    0xFDE5_380C, 0xA4BE_EA44, 0x4BDE_CFA9, 0xF6BB_4B60, 0xBEBF_BC70, 0x289B_7EC6, 0xEAA1_27FA,
    0xD4EF_3085, 0x0488_1D05, 0xD9D4_D039, 0xE6DB_99E5, 0x1FA2_7CF8, 0xC4AC_5665, 0xF429_2244,
    0x432A_FF97, 0xAB94_23A7, 0xFC93_A039, 0x655B_59C3, 0x8F0C_CC92, 0xFFEF_F47D, 0x8584_5DD1,
    0x6FA8_7E4F, 0xFE2C_E6E0, 0xA301_4314, 0x4E08_11A1, 0xF753_7E82, 0xBD3A_F235, 0x2AD7_D2BB,
    0xEB86_D391,
];

pub fn md5(data: &[u8]) -> [u8; 16] {
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x6745_2301;
    let mut b0: u32 = 0xEFCD_AB89;
    let mut c0: u32 = 0x98BA_DCFE;
    let mut d0: u32 = 0x1032_5476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a
                .wrapping_add(f)
                .wrapping_add(MD5_K[i])
                .wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(MD5_S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

// --- SHA-1 (FIPS 180-4) ---

pub fn sha1(data: &[u8]) -> [u8; 20] {
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for i in 0..80 {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(w[i]);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

// --- SHA-256 (FIPS 180-4) ---

const SHA256_K: [u32; 64] = [
    0x428A_2F98, 0x7137_4491, 0xB5C0_FBCF, 0xE9B5_DBA5, 0x3956_C25B, 0x59F1_11F1, 0x923F_82A4,
    0xAB1C_5ED5, 0xD807_AA98, 0x1283_5B01, 0x2431_85BE, 0x550C_7DC3, 0x72BE_5D74, 0x80DE_B1FE,
    0x9BDC_06A7, 0xC19B_F174, 0xE49B_69C1, 0xEFBE_4786, 0x0FC1_9DC6, 0x240C_A1CC, 0x2DE9_2C6F,
    0x4A74_84AA, 0x5CB0_A9DC, 0x76F9_88DA, 0x983E_5152, 0xA831_C66D, 0xB003_27C8, 0xBF59_7FC7,
    0xC6E0_0BF3, 0xD5A7_9147, 0x06CA_6351, 0x1429_2967, 0x27B7_0A85, 0x2E1B_2138, 0x4D2C_6DFC,
    0x5338_0D13, 0x650A_7354, 0x766A_0ABB, 0x81C2_C92E, 0x9272_2C85, 0xA2BF_E8A1, 0xA81A_664B,
    0xC24B_8B70, 0xC76C_51A3, 0xD192_E819, 0xD699_0624, 0xF40E_3585, 0x106A_A070, 0x19A4_C116,
    0x1E37_6C08, 0x2748_774C, 0x34B0_BCB5, 0x391C_0CB3, 0x4ED8_AA4A, 0x5B9C_CA4F, 0x682E_6FF3,
    0x748F_82EE, 0x78A5_636F, 0x84C8_7814, 0x8CC7_0208, 0x90BE_FFFA, 0xA450_6CEB, 0xBEF9_A3F7,
    0xC671_78F2,
];

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut h: [u32; 8] = [
        0x6A09_E667,
        0xBB67_AE85,
        0x3C6E_F372,
        0xA54F_F53A,
        0x510E_527F,
        0x9B05_688C,
        0x1F83_D9AB,
        0x5BE0_CD19,
    ];

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

// --- HMAC & PBKDF2 ---

pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let digest = sha256(key);
        k_block[..32].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = Vec::with_capacity(64 + data.len());
    for b in k_block {
        ipad.push(b ^ 0x36);
    }
    ipad.extend_from_slice(data);
    let inner = sha256(&ipad);

    let mut opad = [0u8; 64 + 32];
    for i in 0..64 {
        opad[i] = k_block[i] ^ 0x5C;
    }
    opad[64..96].copy_from_slice(&inner);
    sha256(&opad)
}

pub fn hmac_sha1(key: &[u8], data: &[u8]) -> [u8; 20] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let digest = sha1(key);
        k_block[..20].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = Vec::with_capacity(64 + data.len());
    for b in k_block {
        ipad.push(b ^ 0x36);
    }
    ipad.extend_from_slice(data);
    let inner = sha1(&ipad);

    let mut opad = [0u8; 64 + 20];
    for i in 0..64 {
        opad[i] = k_block[i] ^ 0x5C;
    }
    opad[64..84].copy_from_slice(&inner);
    sha1(&opad)
}

pub fn hmac_md5(key: &[u8], data: &[u8]) -> [u8; 16] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let digest = md5(key);
        k_block[..16].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = Vec::with_capacity(64 + data.len());
    for b in k_block {
        ipad.push(b ^ 0x36);
    }
    ipad.extend_from_slice(data);
    let inner = md5(&ipad);

    let mut opad = [0u8; 64 + 16];
    for i in 0..64 {
        opad[i] = k_block[i] ^ 0x5C;
    }
    opad[64..80].copy_from_slice(&inner);
    md5(&opad)
}

pub fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32, dk_len: usize) -> Vec<u8> {
    let iters = iterations.max(1);
    let blocks = dk_len.div_ceil(32);
    let mut out = Vec::with_capacity(blocks * 32);
    for block_idx in 1..=(blocks as u32) {
        let mut msg = Vec::with_capacity(salt.len() + 4);
        msg.extend_from_slice(salt);
        msg.extend_from_slice(&block_idx.to_be_bytes());
        let mut u = hmac_sha256(password, &msg);
        let mut t = u;
        for _ in 1..iters {
            u = hmac_sha256(password, &u);
            for i in 0..32 {
                t[i] ^= u[i];
            }
        }
        out.extend_from_slice(&t);
    }
    out.truncate(dk_len);
    out
}

// --- RC4 ---

pub fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    if key.is_empty() {
        return data.to_vec();
    }
    let mut s = [0u8; 256];
    for i in 0..256 {
        s[i] = i as u8;
    }
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let mut i: u8 = 0;
    let mut j: u8 = 0;
    let mut out = Vec::with_capacity(data.len());
    for &b in data {
        i = i.wrapping_add(1);
        j = j.wrapping_add(s[i as usize]);
        s.swap(i as usize, j as usize);
        let k = s[s[i as usize].wrapping_add(s[j as usize]) as usize];
        out.push(b ^ k);
    }
    out
}

// --- AES-128 / AES-256 (FIPS 197), CBC, and GCM (NIST SP 800-38D) ---

const AES_SBOX: [u8; 256] = [
    0x63, 0x7C, 0x77, 0x7B, 0xF2, 0x6B, 0x6F, 0xC5, 0x30, 0x01, 0x67, 0x2B, 0xFE, 0xD7, 0xAB, 0x76,
    0xCA, 0x82, 0xC9, 0x7D, 0xFA, 0x59, 0x47, 0xF0, 0xAD, 0xD4, 0xA2, 0xAF, 0x9C, 0xA4, 0x72, 0xC0,
    0xB7, 0xFD, 0x93, 0x26, 0x36, 0x3F, 0xF7, 0xCC, 0x34, 0xA5, 0xE5, 0xF1, 0x71, 0xD8, 0x31, 0x15,
    0x04, 0xC7, 0x23, 0xC3, 0x18, 0x96, 0x05, 0x9A, 0x07, 0x12, 0x80, 0xE2, 0xEB, 0x27, 0xB2, 0x75,
    0x09, 0x83, 0x2C, 0x1A, 0x1B, 0x6E, 0x5A, 0xA0, 0x52, 0x3B, 0xD6, 0xB3, 0x29, 0xE3, 0x2F, 0x84,
    0x53, 0xD1, 0x00, 0xED, 0x20, 0xFC, 0xB1, 0x5B, 0x6A, 0xCB, 0xBE, 0x39, 0x4A, 0x4C, 0x58, 0xCF,
    0xD0, 0xEF, 0xAA, 0xFB, 0x43, 0x4D, 0x33, 0x85, 0x45, 0xF9, 0x02, 0x7F, 0x50, 0x3C, 0x9F, 0xA8,
    0x51, 0xA3, 0x40, 0x8F, 0x92, 0x9D, 0x38, 0xF5, 0xBC, 0xB6, 0xDA, 0x21, 0x10, 0xFF, 0xF3, 0xD2,
    0xCD, 0x0C, 0x13, 0xEC, 0x5F, 0x97, 0x44, 0x17, 0xC4, 0xA7, 0x7E, 0x3D, 0x64, 0x5D, 0x19, 0x73,
    0x60, 0x81, 0x4F, 0xDC, 0x22, 0x2A, 0x90, 0x88, 0x46, 0xEE, 0xB8, 0x14, 0xDE, 0x5E, 0x0B, 0xDB,
    0xE0, 0x32, 0x3A, 0x0A, 0x49, 0x06, 0x24, 0x5C, 0xC2, 0xD3, 0xAC, 0x62, 0x91, 0x95, 0xE4, 0x79,
    0xE7, 0xC8, 0x37, 0x6D, 0x8D, 0xD5, 0x4E, 0xA9, 0x6C, 0x56, 0xF4, 0xEA, 0x65, 0x7A, 0xAE, 0x08,
    0xBA, 0x78, 0x25, 0x2E, 0x1C, 0xA6, 0xB4, 0xC6, 0xE8, 0xDD, 0x74, 0x1F, 0x4B, 0xBD, 0x8B, 0x8A,
    0x70, 0x3E, 0xB5, 0x66, 0x48, 0x03, 0xF6, 0x0E, 0x61, 0x35, 0x57, 0xB9, 0x86, 0xC1, 0x1D, 0x9E,
    0xE1, 0xF8, 0x98, 0x11, 0x69, 0xD9, 0x8E, 0x94, 0x9B, 0x1E, 0x87, 0xE9, 0xCE, 0x55, 0x28, 0xDF,
    0x8C, 0xA1, 0x89, 0x0D, 0xBF, 0xE6, 0x42, 0x68, 0x41, 0x99, 0x2D, 0x0F, 0xB0, 0x54, 0xBB, 0x16,
];

const AES_INV_SBOX: [u8; 256] = [
    0x52, 0x09, 0x6A, 0xD5, 0x30, 0x36, 0xA5, 0x38, 0xBF, 0x40, 0xA3, 0x9E, 0x81, 0xF3, 0xD7, 0xFB,
    0x7C, 0xE3, 0x39, 0x82, 0x9B, 0x2F, 0xFF, 0x87, 0x34, 0x8E, 0x43, 0x44, 0xC4, 0xDE, 0xE9, 0xCB,
    0x54, 0x7B, 0x94, 0x32, 0xA6, 0xC2, 0x23, 0x3D, 0xEE, 0x4C, 0x95, 0x0B, 0x42, 0xFA, 0xC3, 0x4E,
    0x08, 0x2E, 0xA1, 0x66, 0x28, 0xD9, 0x24, 0xB2, 0x76, 0x5B, 0xA2, 0x49, 0x6D, 0x8B, 0xD1, 0x25,
    0x72, 0xF8, 0xF6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xD4, 0xA4, 0x5C, 0xCC, 0x5D, 0x65, 0xB6, 0x92,
    0x6C, 0x70, 0x48, 0x50, 0xFD, 0xED, 0xB9, 0xDA, 0x5E, 0x15, 0x46, 0x57, 0xA7, 0x8D, 0x9D, 0x84,
    0x90, 0xD8, 0xAB, 0x00, 0x8C, 0xBC, 0xD3, 0x0A, 0xF7, 0xE4, 0x58, 0x05, 0xB8, 0xB3, 0x45, 0x06,
    0xD0, 0x2C, 0x1E, 0x8F, 0xCA, 0x3F, 0x0F, 0x02, 0xC1, 0xAF, 0xBD, 0x03, 0x01, 0x13, 0x8A, 0x6B,
    0x3A, 0x91, 0x11, 0x41, 0x4F, 0x67, 0xDC, 0xEA, 0x97, 0xF2, 0xCF, 0xCE, 0xF0, 0xB4, 0xE6, 0x73,
    0x96, 0xAC, 0x74, 0x22, 0xE7, 0xAD, 0x35, 0x85, 0xE2, 0xF9, 0x37, 0xE8, 0x1C, 0x75, 0xDF, 0x6E,
    0x47, 0xF1, 0x1A, 0x71, 0x1D, 0x29, 0xC5, 0x89, 0x6F, 0xB7, 0x62, 0x0E, 0xAA, 0x18, 0xBE, 0x1B,
    0xFC, 0x56, 0x3E, 0x4B, 0xC6, 0xD2, 0x79, 0x20, 0x9A, 0xDB, 0xC0, 0xFE, 0x78, 0xCD, 0x5A, 0xF4,
    0x1F, 0xDD, 0xA8, 0x33, 0x88, 0x07, 0xC7, 0x31, 0xB1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xEC, 0x5F,
    0x60, 0x51, 0x7F, 0xA9, 0x19, 0xB5, 0x4A, 0x0D, 0x2D, 0xE5, 0x7A, 0x9F, 0x93, 0xC9, 0x9C, 0xEF,
    0xA0, 0xE0, 0x3B, 0x4D, 0xAE, 0x2A, 0xF5, 0xB0, 0xC8, 0xEB, 0xBB, 0x3C, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2B, 0x04, 0x7E, 0xBA, 0x77, 0xD6, 0x26, 0xE1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0C, 0x7D,
];

const AES_RCON: [u8; 11] = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36];

#[inline]
fn xtime(a: u8) -> u8 {
    let hi = (a & 0x80) != 0;
    let res = a << 1;
    if hi { res ^ 0x1B } else { res }
}

#[inline]
fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            p ^= a;
        }
        a = xtime(a);
        b >>= 1;
    }
    p
}

/// Expanded AES-128 or AES-256 key schedule.
#[derive(Debug, Clone)]
pub struct AesKey {
    rounds: usize,
    round_keys: Vec<[u8; 16]>,
}

impl AesKey {
    pub fn new(key: &[u8]) -> Result<Self, NtStatus> {
        let (nk, nr) = match key.len() {
            16 => (4usize, 10usize),
            32 => (8usize, 14usize),
            _ => return Err(NtStatus::STATUS_INVALID_PARAMETER),
        };
        let total_words = 4 * (nr + 1);
        let mut w = vec![[0u8; 4]; total_words];
        for i in 0..nk {
            w[i].copy_from_slice(&key[i * 4..i * 4 + 4]);
        }
        for i in nk..total_words {
            let mut temp = w[i - 1];
            if i % nk == 0 {
                temp = [
                    AES_SBOX[temp[1] as usize] ^ AES_RCON[i / nk],
                    AES_SBOX[temp[2] as usize],
                    AES_SBOX[temp[3] as usize],
                    AES_SBOX[temp[0] as usize],
                ];
            } else if nk > 6 && i % nk == 4 {
                for b in &mut temp {
                    *b = AES_SBOX[*b as usize];
                }
            }
            for k in 0..4 {
                w[i][k] = w[i - nk][k] ^ temp[k];
            }
        }
        let mut round_keys = Vec::with_capacity(nr + 1);
        for r in 0..=nr {
            let mut rk = [0u8; 16];
            for c in 0..4 {
                rk[c * 4..c * 4 + 4].copy_from_slice(&w[r * 4 + c]);
            }
            round_keys.push(rk);
        }
        Ok(Self {
            rounds: nr,
            round_keys,
        })
    }

    pub fn encrypt_block(&self, input: &[u8; 16]) -> [u8; 16] {
        let mut s = *input;
        for i in 0..16 {
            s[i] ^= self.round_keys[0][i];
        }
        for r in 1..=self.rounds {
            // SubBytes
            for b in &mut s {
                *b = AES_SBOX[*b as usize];
            }
            // ShiftRows
            let t = s;
            s[1] = t[5];
            s[5] = t[9];
            s[9] = t[13];
            s[13] = t[1];
            s[2] = t[10];
            s[6] = t[14];
            s[10] = t[2];
            s[14] = t[6];
            s[3] = t[15];
            s[7] = t[3];
            s[11] = t[7];
            s[15] = t[11];

            // MixColumns (omitted on final round)
            if r < self.rounds {
                for c in 0..4 {
                    let i = c * 4;
                    let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
                    let t = a0 ^ a1 ^ a2 ^ a3;
                    s[i] = a0 ^ t ^ xtime(a0 ^ a1);
                    s[i + 1] = a1 ^ t ^ xtime(a1 ^ a2);
                    s[i + 2] = a2 ^ t ^ xtime(a2 ^ a3);
                    s[i + 3] = a3 ^ t ^ xtime(a3 ^ a0);
                }
            }
            // AddRoundKey
            for i in 0..16 {
                s[i] ^= self.round_keys[r][i];
            }
        }
        s
    }

    pub fn decrypt_block(&self, input: &[u8; 16]) -> [u8; 16] {
        let mut s = *input;
        for i in 0..16 {
            s[i] ^= self.round_keys[self.rounds][i];
        }
        for r in (0..self.rounds).rev() {
            // InvShiftRows
            let t = s;
            s[1] = t[13];
            s[5] = t[1];
            s[9] = t[5];
            s[13] = t[9];
            s[2] = t[10];
            s[6] = t[14];
            s[10] = t[2];
            s[14] = t[6];
            s[3] = t[7];
            s[7] = t[11];
            s[11] = t[15];
            s[15] = t[3];
            // InvSubBytes
            for b in &mut s {
                *b = AES_INV_SBOX[*b as usize];
            }
            // AddRoundKey
            for i in 0..16 {
                s[i] ^= self.round_keys[r][i];
            }
            // InvMixColumns (omitted on round 0)
            if r > 0 {
                for c in 0..4 {
                    let i = c * 4;
                    let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
                    s[i] = gf_mul(a0, 14) ^ gf_mul(a1, 11) ^ gf_mul(a2, 13) ^ gf_mul(a3, 9);
                    s[i + 1] = gf_mul(a0, 9) ^ gf_mul(a1, 14) ^ gf_mul(a2, 11) ^ gf_mul(a3, 13);
                    s[i + 2] = gf_mul(a0, 13) ^ gf_mul(a1, 9) ^ gf_mul(a2, 14) ^ gf_mul(a3, 11);
                    s[i + 3] = gf_mul(a0, 11) ^ gf_mul(a1, 13) ^ gf_mul(a2, 9) ^ gf_mul(a3, 14);
                }
            }
        }
        s
    }
}

pub fn aes_cbc_encrypt(
    key: &[u8],
    iv: &[u8; 16],
    plaintext: &[u8],
    pkcs7_padding: bool,
) -> Result<Vec<u8>, NtStatus> {
    let aes = AesKey::new(key)?;
    let mut padded = plaintext.to_vec();
    if pkcs7_padding {
        let pad_len = 16 - (padded.len() % 16);
        padded.resize(padded.len() + pad_len, pad_len as u8);
    } else if padded.len() % 16 != 0 {
        return Err(NtStatus::STATUS_INVALID_PARAMETER);
    }
    let mut out = Vec::with_capacity(padded.len());
    let mut prev = *iv;
    for chunk in padded.chunks_exact(16) {
        let mut blk = [0u8; 16];
        for i in 0..16 {
            blk[i] = chunk[i] ^ prev[i];
        }
        let ct = aes.encrypt_block(&blk);
        out.extend_from_slice(&ct);
        prev = ct;
    }
    Ok(out)
}

pub fn aes_cbc_decrypt(
    key: &[u8],
    iv: &[u8; 16],
    ciphertext: &[u8],
    pkcs7_padding: bool,
) -> Result<Vec<u8>, NtStatus> {
    if ciphertext.len() % 16 != 0 {
        return Err(NtStatus::STATUS_INVALID_PARAMETER);
    }
    let aes = AesKey::new(key)?;
    let mut out = Vec::with_capacity(ciphertext.len());
    let mut prev = *iv;
    for chunk in ciphertext.chunks_exact(16) {
        let mut blk = [0u8; 16];
        blk.copy_from_slice(chunk);
        let dec = aes.decrypt_block(&blk);
        for i in 0..16 {
            out.push(dec[i] ^ prev[i]);
        }
        prev = blk;
    }
    if pkcs7_padding {
        let Some(&pad) = out.last() else {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        };
        let pad_len = pad as usize;
        if pad_len == 0 || pad_len > 16 || pad_len > out.len() {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        if !out[out.len() - pad_len..].iter().all(|&b| b == pad) {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        out.truncate(out.len() - pad_len);
    }
    Ok(out)
}

fn gf128_mul(x: [u8; 16], y: [u8; 16]) -> [u8; 16] {
    let mut z = [0u8; 16];
    let mut v = y;
    for i in 0..128 {
        let bit = (x[i / 8] >> (7 - (i % 8))) & 1;
        if bit != 0 {
            for k in 0..16 {
                z[k] ^= v[k];
            }
        }
        let lsb = v[15] & 1;
        for k in (1..16).rev() {
            v[k] = (v[k] >> 1) | ((v[k - 1] & 1) << 7);
        }
        v[0] >>= 1;
        if lsb != 0 {
            v[0] ^= 0xE1;
        }
    }
    z
}

fn ghash(h: &[u8; 16], aad: &[u8], ct: &[u8]) -> [u8; 16] {
    let mut y = [0u8; 16];
    let mut process_blocks = |data: &[u8]| {
        for chunk in data.chunks(16) {
            for (i, &b) in chunk.iter().enumerate() {
                y[i] ^= b;
            }
            y = gf128_mul(y, *h);
        }
    };
    process_blocks(aad);
    process_blocks(ct);
    let mut len_blk = [0u8; 16];
    len_blk[0..8].copy_from_slice(&((aad.len() as u64) * 8).to_be_bytes());
    len_blk[8..16].copy_from_slice(&((ct.len() as u64) * 8).to_be_bytes());
    for i in 0..16 {
        y[i] ^= len_blk[i];
    }
    gf128_mul(y, *h)
}

fn inc32(counter: &mut [u8; 16]) {
    let v = u32::from_be_bytes([counter[12], counter[13], counter[14], counter[15]]).wrapping_add(1);
    counter[12..16].copy_from_slice(&v.to_be_bytes());
}

fn aes_gcm_crypt_ctr(aes: &AesKey, j0: &[u8; 16], input: &[u8]) -> Vec<u8> {
    let mut ctr = *j0;
    let mut out = Vec::with_capacity(input.len());
    for chunk in input.chunks(16) {
        inc32(&mut ctr);
        let ks = aes.encrypt_block(&ctr);
        for (i, &b) in chunk.iter().enumerate() {
            out.push(b ^ ks[i]);
        }
    }
    out
}

pub fn aes_gcm_encrypt(
    key: &[u8],
    nonce: &[u8; 12],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(Vec<u8>, [u8; 16]), NtStatus> {
    let aes = AesKey::new(key)?;
    let h = aes.encrypt_block(&[0u8; 16]);
    let mut j0 = [0u8; 16];
    j0[0..12].copy_from_slice(nonce);
    j0[15] = 1;

    let ct = aes_gcm_crypt_ctr(&aes, &j0, plaintext);
    let s = ghash(&h, aad, &ct);
    let e_j0 = aes.encrypt_block(&j0);
    let mut tag = [0u8; 16];
    for i in 0..16 {
        tag[i] = s[i] ^ e_j0[i];
    }
    Ok((ct, tag))
}

pub fn aes_gcm_decrypt(
    key: &[u8],
    nonce: &[u8; 12],
    aad: &[u8],
    ciphertext: &[u8],
    tag: &[u8; 16],
) -> Result<Vec<u8>, NtStatus> {
    let aes = AesKey::new(key)?;
    let h = aes.encrypt_block(&[0u8; 16]);
    let mut j0 = [0u8; 16];
    j0[0..12].copy_from_slice(nonce);
    j0[15] = 1;

    let s = ghash(&h, aad, ciphertext);
    let e_j0 = aes.encrypt_block(&j0);
    let mut diff = 0u8;
    for i in 0..16 {
        diff |= (s[i] ^ e_j0[i]) ^ tag[i];
    }
    if diff != 0 {
        return Err(NtStatus::STATUS_AUTH_TAG_MISMATCH);
    }
    Ok(aes_gcm_crypt_ctr(&aes, &j0, ciphertext))
}

// --- ChaCha20 (RFC 8439) & Deterministic CSPRNG ---

#[inline]
fn chacha_qr(s: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    s[a] = s[a].wrapping_add(s[b]);
    s[d] ^= s[a];
    s[d] = s[d].rotate_left(16);
    s[c] = s[c].wrapping_add(s[d]);
    s[b] ^= s[c];
    s[b] = s[b].rotate_left(12);
    s[a] = s[a].wrapping_add(s[b]);
    s[d] ^= s[a];
    s[d] = s[d].rotate_left(8);
    s[c] = s[c].wrapping_add(s[d]);
    s[b] ^= s[c];
    s[b] = s[b].rotate_left(7);
}

pub fn chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
    let mut init = [0u32; 16];
    init[0] = 0x6170_7865; // "expa"
    init[1] = 0x3320_646E; // "nd 3"
    init[2] = 0x7962_2D32; // "2-by"
    init[3] = 0x6B20_6574; // "te k"
    for i in 0..8 {
        init[4 + i] = u32::from_le_bytes([
            key[i * 4],
            key[i * 4 + 1],
            key[i * 4 + 2],
            key[i * 4 + 3],
        ]);
    }
    init[12] = counter;
    for i in 0..3 {
        init[13 + i] = u32::from_le_bytes([
            nonce[i * 4],
            nonce[i * 4 + 1],
            nonce[i * 4 + 2],
            nonce[i * 4 + 3],
        ]);
    }

    let mut work = init;
    for _ in 0..10 {
        chacha_qr(&mut work, 0, 4, 8, 12);
        chacha_qr(&mut work, 1, 5, 9, 13);
        chacha_qr(&mut work, 2, 6, 10, 14);
        chacha_qr(&mut work, 3, 7, 11, 15);
        chacha_qr(&mut work, 0, 5, 10, 15);
        chacha_qr(&mut work, 1, 6, 11, 12);
        chacha_qr(&mut work, 2, 7, 8, 13);
        chacha_qr(&mut work, 3, 4, 9, 14);
    }

    let mut out = [0u8; 64];
    for i in 0..16 {
        let w = work[i].wrapping_add(init[i]);
        out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
    }
    out
}

pub fn chacha20_xor(key: &[u8; 32], counter: u32, nonce: &[u8; 12], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut ctr = counter;
    for chunk in data.chunks(64) {
        let block = chacha20_block(key, ctr, nonce);
        ctr = ctr.wrapping_add(1);
        for (i, &b) in chunk.iter().enumerate() {
            out.push(b ^ block[i]);
        }
    }
    out
}

/// Deterministic ChaCha20-based CSPRNG safe for `wasm32-unknown-unknown`.
#[derive(Debug, Clone)]
pub struct Csprng {
    key: [u8; 32],
    nonce: [u8; 12],
    counter: u32,
    buf: [u8; 64],
    pos: usize,
}

impl Default for Csprng {
    fn default() -> Self {
        Self::from_seed(b"vibeOS-deterministic-csprng-seed-2026")
    }
}

impl Csprng {
    pub fn from_seed(seed: &[u8]) -> Self {
        let key = sha256(seed);
        let nonce_hash = sha256(&key);
        let mut nonce = [0u8; 12];
        nonce.copy_from_slice(&nonce_hash[..12]);
        Self {
            key,
            nonce,
            counter: 1,
            buf: [0u8; 64],
            pos: 64,
        }
    }

    pub fn fill_bytes(&mut self, dest: &mut [u8]) {
        let mut off = 0;
        while off < dest.len() {
            if self.pos >= 64 {
                self.buf = chacha20_block(&self.key, self.counter, &self.nonce);
                self.counter = self.counter.wrapping_add(1);
                self.pos = 0;
            }
            let take = (dest.len() - off).min(64 - self.pos);
            dest[off..off + take].copy_from_slice(&self.buf[self.pos..self.pos + take]);
            self.pos += take;
            off += take;
        }
    }
}

// ============================================================================
// SID / ACL / SDDL Security Descriptor Parser
// ============================================================================

/// Windows Security Identifier (`SID`), e.g. `S-1-5-18`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Sid {
    pub revision: u8,
    pub authority: [u8; 6],
    pub sub_authorities: Vec<u32>,
}

impl Sid {
    pub fn new(authority_u48: u64, sub_authorities: Vec<u32>) -> Self {
        let b = authority_u48.to_be_bytes();
        Self {
            revision: 1,
            authority: [b[2], b[3], b[4], b[5], b[6], b[7]],
            sub_authorities,
        }
    }

    pub fn parse(s: &str) -> Result<Self, WinError> {
        let trimmed = s.trim();
        if let Some(well_known) = Self::from_sddl_alias(trimmed) {
            return Ok(well_known);
        }
        let parts: Vec<&str> = trimmed.split('-').collect();
        if parts.len() < 3 || !parts[0].eq_ignore_ascii_case("S") {
            return Err(WinError::ERROR_INVALID_SID);
        }
        let revision = parts[1]
            .parse::<u8>()
            .map_err(|_| WinError::ERROR_INVALID_SID)?;
        let auth_u64 = if let Some(hex) = parts[2]
            .strip_prefix("0x")
            .or_else(|| parts[2].strip_prefix("0X"))
        {
            u64::from_str_radix(hex, 16).map_err(|_| WinError::ERROR_INVALID_SID)?
        } else {
            parts[2]
                .parse::<u64>()
                .map_err(|_| WinError::ERROR_INVALID_SID)?
        };
        if auth_u64 > 0x0000_FFFF_FFFF_FFFF {
            return Err(WinError::ERROR_INVALID_SID);
        }
        let mut subs = Vec::with_capacity(parts.len() - 3);
        for p in &parts[3..] {
            subs.push(p.parse::<u32>().map_err(|_| WinError::ERROR_INVALID_SID)?);
        }
        let ab = auth_u64.to_be_bytes();
        Ok(Self {
            revision,
            authority: [ab[2], ab[3], ab[4], ab[5], ab[6], ab[7]],
            sub_authorities: subs,
        })
    }

    pub fn from_sddl_alias(alias: &str) -> Option<Self> {
        match alias {
            "WD" => Some(Self::new(1, vec![0])),            // Everyone (S-1-1-0)
            "CO" => Some(Self::new(3, vec![0])),            // Creator Owner (S-1-3-0)
            "OW" => Some(Self::new(3, vec![4])),            // Owner Rights (S-1-3-4)
            "IU" => Some(Self::new(5, vec![4])),            // Interactive (S-1-5-4)
            "AU" => Some(Self::new(5, vec![11])),           // Authenticated Users (S-1-5-11)
            "SY" => Some(Self::new(5, vec![18])),           // Local System (S-1-5-18)
            "LS" => Some(Self::new(5, vec![19])),           // Local Service (S-1-5-19)
            "NS" => Some(Self::new(5, vec![20])),           // Network Service (S-1-5-20)
            "BA" => Some(Self::new(5, vec![32, 544])),      // Builtin Administrators
            "BU" => Some(Self::new(5, vec![32, 545])),      // Builtin Users
            "BG" => Some(Self::new(5, vec![32, 546])),      // Builtin Guests
            _ => None,
        }
    }

    pub fn authority_u64(&self) -> u64 {
        u64::from_be_bytes([
            0,
            0,
            self.authority[0],
            self.authority[1],
            self.authority[2],
            self.authority[3],
            self.authority[4],
            self.authority[5],
        ])
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + self.sub_authorities.len() * 4);
        out.push(self.revision);
        out.push(self.sub_authorities.len() as u8);
        out.extend_from_slice(&self.authority);
        for &sa in &self.sub_authorities {
            out.extend_from_slice(&sa.to_le_bytes());
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, WinError> {
        if bytes.len() < 8 {
            return Err(WinError::ERROR_INVALID_SID);
        }
        let revision = bytes[0];
        let count = bytes[1] as usize;
        if bytes.len() < 8 + count * 4 {
            return Err(WinError::ERROR_INVALID_SID);
        }
        let mut authority = [0u8; 6];
        authority.copy_from_slice(&bytes[2..8]);
        let mut subs = Vec::with_capacity(count);
        for i in 0..count {
            let off = 8 + i * 4;
            subs.push(u32::from_le_bytes([
                bytes[off],
                bytes[off + 1],
                bytes[off + 2],
                bytes[off + 3],
            ]));
        }
        Ok(Self {
            revision,
            authority,
            sub_authorities: subs,
        })
    }
}

impl fmt::Display for Sid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "S-{}-{}", self.revision, self.authority_u64())?;
        for sa in &self.sub_authorities {
            write!(f, "-{sa}")?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AceType {
    AccessAllowed,
    AccessDenied,
    SystemAudit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ace {
    pub ace_type: AceType,
    pub flags: Vec<String>,
    pub access_mask: u32,
    pub sid: Sid,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Acl {
    pub flags: Vec<String>,
    pub aces: Vec<Ace>,
}

/// Parsed Windows Security Descriptor (`O:`, `G:`, `D:`, `S:`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SecurityDescriptor {
    pub owner: Option<Sid>,
    pub group: Option<Sid>,
    pub dacl: Option<Acl>,
    pub sacl: Option<Acl>,
}

fn parse_sddl_rights(rights: &str) -> Result<u32, WinError> {
    let s = rights.trim();
    if s.is_empty() {
        return Ok(0);
    }
    if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        return u32::from_str_radix(hex, 16).map_err(|_| WinError::ERROR_INVALID_ACL);
    }
    if s.len() % 2 != 0 {
        return Err(WinError::ERROR_INVALID_ACL);
    }
    let mut mask = 0u32;
    let bytes = s.as_bytes();
    for pair in bytes.chunks_exact(2) {
        let code = std::str::from_utf8(pair).map_err(|_| WinError::ERROR_INVALID_ACL)?;
        mask |= match code {
            "GA" => GENERIC_ALL,
            "GR" => GENERIC_READ,
            "GW" => GENERIC_WRITE,
            "GX" => GENERIC_EXECUTE,
            "FA" => FILE_ALL_ACCESS,
            "FR" => FILE_GENERIC_READ,
            "FW" => FILE_GENERIC_WRITE,
            "FX" => FILE_GENERIC_EXECUTE,
            "KA" => KEY_ALL_ACCESS,
            "KR" => KEY_READ,
            "KW" => KEY_WRITE,
            "SD" => 0x0001_0000,
            "RC" => 0x0002_0000,
            "WD" => 0x0004_0000,
            "WO" => 0x0008_0000,
            _ => return Err(WinError::ERROR_INVALID_ACL),
        };
    }
    Ok(mask)
}

fn parse_sddl_acl(body: &str) -> Result<Acl, WinError> {
    let mut acl = Acl::default();
    let first_paren = body.find('(').unwrap_or(body.len());
    let flag_str = &body[..first_paren];
    let mut i = 0;
    let fb = flag_str.as_bytes();
    while i < fb.len() {
        if fb[i] == b'P' {
            acl.flags.push("P".to_string());
            i += 1;
        } else if i + 2 <= fb.len() {
            let tok = std::str::from_utf8(&fb[i..i + 2]).map_err(|_| WinError::ERROR_INVALID_ACL)?;
            acl.flags.push(tok.to_string());
            i += 2;
        } else {
            return Err(WinError::ERROR_INVALID_ACL);
        }
    }

    let mut rest = &body[first_paren..];
    while !rest.is_empty() {
        if !rest.starts_with('(') {
            return Err(WinError::ERROR_INVALID_ACL);
        }
        let close = rest.find(')').ok_or(WinError::ERROR_INVALID_ACL)?;
        let inner = &rest[1..close];
        rest = &rest[close + 1..];

        let fields: Vec<&str> = inner.split(';').collect();
        if fields.len() != 6 {
            return Err(WinError::ERROR_INVALID_ACL);
        }
        let ace_type = match fields[0] {
            "A" => AceType::AccessAllowed,
            "D" => AceType::AccessDenied,
            "AU" => AceType::SystemAudit,
            _ => return Err(WinError::ERROR_INVALID_ACL),
        };
        let mut ace_flags = Vec::new();
        let af = fields[1].as_bytes();
        if af.len() % 2 != 0 {
            return Err(WinError::ERROR_INVALID_ACL);
        }
        for pair in af.chunks_exact(2) {
            ace_flags.push(
                std::str::from_utf8(pair)
                    .map_err(|_| WinError::ERROR_INVALID_ACL)?
                    .to_string(),
            );
        }
        let access_mask = parse_sddl_rights(fields[2])?;
        let sid = Sid::parse(fields[5])?;
        acl.aces.push(Ace {
            ace_type,
            flags: ace_flags,
            access_mask,
            sid,
        });
    }
    Ok(acl)
}

impl SecurityDescriptor {
    /// Parse an SDDL string such as `O:SYG:BAD:P(A;OICI;GA;;;SY)(D;;GW;;;WD)`.
    pub fn parse_sddl(sddl: &str) -> Result<Self, WinError> {
        let mut sd = Self::default();
        let bytes = sddl.as_bytes();
        let mut sections: Vec<(u8, usize, usize)> = Vec::new();
        let mut depth = 0usize;
        let mut i = 0usize;
        while i < bytes.len() {
            match bytes[i] {
                b'(' => depth += 1,
                b')' => depth = depth.saturating_sub(1),
                b'O' | b'G' | b'D' | b'S' if depth == 0 && i + 1 < bytes.len() && bytes[i + 1] == b':' => {
                    if let Some(last) = sections.last_mut() {
                        last.2 = i;
                    }
                    sections.push((bytes[i], i + 2, bytes.len()));
                    i += 2;
                    continue;
                }
                _ => {}
            }
            i += 1;
        }
        if sections.is_empty() {
            return Err(WinError::ERROR_INVALID_SECURITY_DESCR);
        }

        for (tag, start, end) in sections {
            let body = &sddl[start..end];
            match tag {
                b'O' => sd.owner = Some(Sid::parse(body)?),
                b'G' => sd.group = Some(Sid::parse(body)?),
                b'D' => sd.dacl = Some(parse_sddl_acl(body)?),
                b'S' => sd.sacl = Some(parse_sddl_acl(body)?),
                _ => {}
            }
        }
        Ok(sd)
    }

    pub fn to_sddl(&self) -> String {
        let mut out = String::new();
        if let Some(o) = &self.owner {
            out.push_str(&format!("O:{o}"));
        }
        if let Some(g) = &self.group {
            out.push_str(&format!("G:{g}"));
        }
        if let Some(d) = &self.dacl {
            out.push_str("D:");
            for fl in &d.flags {
                out.push_str(fl);
            }
            for ace in &d.aces {
                let ty = match ace.ace_type {
                    AceType::AccessAllowed => "A",
                    AceType::AccessDenied => "D",
                    AceType::SystemAudit => "AU",
                };
                let fl: String = ace.flags.concat();
                out.push_str(&format!("({ty};{fl};0x{:X};;;{})", ace.access_mask, ace.sid));
            }
        }
        out
    }

    /// Evaluate DACL against `token_sids` for `desired_access` bits.
    pub fn access_check(&self, token_sids: &[Sid], desired_access: u32) -> bool {
        let Some(dacl) = &self.dacl else {
            // Null DACL grants full access on Windows.
            return true;
        };
        let mut remaining = desired_access;
        for ace in &dacl.aces {
            if !token_sids.iter().any(|s| s == &ace.sid) {
                continue;
            }
            match ace.ace_type {
                AceType::AccessDenied => {
                    if (ace.access_mask & remaining) != 0 {
                        return false;
                    }
                }
                AceType::AccessAllowed => {
                    if (ace.access_mask & GENERIC_ALL) != 0 {
                        return true;
                    }
                    remaining &= !ace.access_mask;
                    if remaining == 0 {
                        return true;
                    }
                }
                AceType::SystemAudit => {}
            }
        }
        remaining == 0
    }
}

// ============================================================================
// SecurityRuntime (advapi32 / bcrypt / crypt32 / secur32)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HashAlgorithm {
    Md5,
    Sha1,
    Sha256,
}

#[derive(Debug, Clone)]
enum BcryptProvider {
    Hash { alg: HashAlgorithm, hmac: bool },
    Aes,
    Rng,
}

#[derive(Debug, Clone)]
struct HashState {
    alg: HashAlgorithm,
    hmac_key: Option<Vec<u8>>,
    buffer: Vec<u8>,
}

#[derive(Debug, Clone)]
struct SymmetricKeyObj {
    raw_key: Vec<u8>,
}

/// Windows Security / Crypto runtime (`advapi32`, `bcrypt`, `crypt32`, `secur32`).
pub struct SecurityRuntime {
    next_handle: u64,
    pub csprng: Csprng,
    dpapi_user_master: [u8; 32],
    dpapi_machine_master: [u8; 32],
    bcrypt_providers: BTreeMap<Handle, BcryptProvider>,
    bcrypt_hashes: BTreeMap<Handle, HashState>,
    bcrypt_keys: BTreeMap<Handle, SymmetricKeyObj>,
    capi_contexts: BTreeMap<Handle, String>,
    capi_hashes: BTreeMap<Handle, HashState>,
}

impl Default for SecurityRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl SecurityRuntime {
    pub fn new() -> Self {
        Self {
            next_handle: 0x6400_0004,
            csprng: Csprng::default(),
            dpapi_user_master: sha256(b"vibeOS-dpapi-user-master-key-v1"),
            dpapi_machine_master: sha256(b"vibeOS-dpapi-machine-master-key-v1"),
            bcrypt_providers: BTreeMap::new(),
            bcrypt_hashes: BTreeMap::new(),
            bcrypt_keys: BTreeMap::new(),
            capi_contexts: BTreeMap::new(),
            capi_hashes: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> Handle {
        let h = Handle(self.next_handle);
        self.next_handle += 4;
        h
    }

    // --- RNG ---

    pub fn bcrypt_gen_random(&mut self, buf: &mut [u8]) -> NtStatus {
        self.csprng.fill_bytes(buf);
        NtStatus::STATUS_SUCCESS
    }

    pub fn crypt_gen_random(&mut self, buf: &mut [u8]) -> WinError {
        self.csprng.fill_bytes(buf);
        WinError::ERROR_SUCCESS
    }

    // --- CNG (bcrypt.dll) ---

    pub fn bcrypt_open_algorithm_provider(
        &mut self,
        alg_id: &str,
        flags: u32,
    ) -> Result<Handle, NtStatus> {
        let hmac = (flags & BCRYPT_ALG_HANDLE_HMAC_FLAG) != 0;
        let prov = match alg_id.to_ascii_uppercase().as_str() {
            "MD5" => BcryptProvider::Hash {
                alg: HashAlgorithm::Md5,
                hmac,
            },
            "SHA1" => BcryptProvider::Hash {
                alg: HashAlgorithm::Sha1,
                hmac,
            },
            "SHA256" => BcryptProvider::Hash {
                alg: HashAlgorithm::Sha256,
                hmac,
            },
            "AES" => BcryptProvider::Aes,
            "RNG" => BcryptProvider::Rng,
            _ => return Err(NtStatus::STATUS_NOT_FOUND),
        };
        let h = self.alloc_handle();
        self.bcrypt_providers.insert(h, prov);
        Ok(h)
    }

    pub fn bcrypt_close_algorithm_provider(&mut self, handle: Handle) -> Result<(), NtStatus> {
        self.bcrypt_providers
            .remove(&handle)
            .map(|_| ())
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)
    }

    pub fn bcrypt_create_hash(
        &mut self,
        alg_handle: Handle,
        secret: Option<&[u8]>,
    ) -> Result<Handle, NtStatus> {
        let BcryptProvider::Hash { alg, hmac } = self
            .bcrypt_providers
            .get(&alg_handle)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?
            .clone()
        else {
            return Err(NtStatus::STATUS_INVALID_HANDLE);
        };
        let hmac_key = if hmac {
            Some(secret.unwrap_or(&[]).to_vec())
        } else {
            None
        };
        let h = self.alloc_handle();
        self.bcrypt_hashes.insert(
            h,
            HashState {
                alg,
                hmac_key,
                buffer: Vec::new(),
            },
        );
        Ok(h)
    }

    pub fn bcrypt_hash_data(&mut self, hash_handle: Handle, data: &[u8]) -> Result<(), NtStatus> {
        let st = self
            .bcrypt_hashes
            .get_mut(&hash_handle)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        st.buffer.extend_from_slice(data);
        Ok(())
    }

    pub fn bcrypt_finish_hash(&self, hash_handle: Handle) -> Result<Vec<u8>, NtStatus> {
        let st = self
            .bcrypt_hashes
            .get(&hash_handle)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        Ok(compute_hash(st))
    }

    pub fn bcrypt_destroy_hash(&mut self, hash_handle: Handle) -> Result<(), NtStatus> {
        self.bcrypt_hashes
            .remove(&hash_handle)
            .map(|_| ())
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)
    }

    pub fn bcrypt_generate_symmetric_key(
        &mut self,
        alg_handle: Handle,
        secret: &[u8],
    ) -> Result<Handle, NtStatus> {
        match self.bcrypt_providers.get(&alg_handle) {
            Some(BcryptProvider::Aes) => {
                if secret.len() != 16 && secret.len() != 32 {
                    return Err(NtStatus::STATUS_INVALID_PARAMETER);
                }
                let h = self.alloc_handle();
                self.bcrypt_keys.insert(
                    h,
                    SymmetricKeyObj {
                        raw_key: secret.to_vec(),
                    },
                );
                Ok(h)
            }
            _ => Err(NtStatus::STATUS_INVALID_HANDLE),
        }
    }

    pub fn bcrypt_encrypt_cbc(
        &self,
        key_handle: Handle,
        iv: &[u8; 16],
        plaintext: &[u8],
        flags: u32,
    ) -> Result<Vec<u8>, NtStatus> {
        let key = self
            .bcrypt_keys
            .get(&key_handle)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        aes_cbc_encrypt(
            &key.raw_key,
            iv,
            plaintext,
            (flags & BCRYPT_BLOCK_PADDING) != 0,
        )
    }

    pub fn bcrypt_decrypt_cbc(
        &self,
        key_handle: Handle,
        iv: &[u8; 16],
        ciphertext: &[u8],
        flags: u32,
    ) -> Result<Vec<u8>, NtStatus> {
        let key = self
            .bcrypt_keys
            .get(&key_handle)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        aes_cbc_decrypt(
            &key.raw_key,
            iv,
            ciphertext,
            (flags & BCRYPT_BLOCK_PADDING) != 0,
        )
    }

    pub fn bcrypt_encrypt_gcm(
        &self,
        key_handle: Handle,
        nonce: &[u8; 12],
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<(Vec<u8>, [u8; 16]), NtStatus> {
        let key = self
            .bcrypt_keys
            .get(&key_handle)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        aes_gcm_encrypt(&key.raw_key, nonce, aad, plaintext)
    }

    pub fn bcrypt_decrypt_gcm(
        &self,
        key_handle: Handle,
        nonce: &[u8; 12],
        aad: &[u8],
        ciphertext: &[u8],
        tag: &[u8; 16],
    ) -> Result<Vec<u8>, NtStatus> {
        let key = self
            .bcrypt_keys
            .get(&key_handle)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        aes_gcm_decrypt(&key.raw_key, nonce, aad, ciphertext, tag)
    }

    pub fn bcrypt_destroy_key(&mut self, key_handle: Handle) -> Result<(), NtStatus> {
        self.bcrypt_keys
            .remove(&key_handle)
            .map(|_| ())
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)
    }

    // --- Classic CryptoAPI (advapi32.dll) ---

    pub fn crypt_acquire_context(&mut self, provider: &str) -> Handle {
        let h = self.alloc_handle();
        self.capi_contexts.insert(h, provider.to_string());
        h
    }

    pub fn crypt_release_context(&mut self, prov: Handle) -> Result<(), WinError> {
        self.capi_contexts
            .remove(&prov)
            .map(|_| ())
            .ok_or(WinError::ERROR_INVALID_HANDLE)
    }

    pub fn crypt_create_hash(&mut self, prov: Handle, alg_id: u32) -> Result<Handle, WinError> {
        if !self.capi_contexts.contains_key(&prov) {
            return Err(WinError::ERROR_INVALID_HANDLE);
        }
        let alg = match alg_id {
            CALG_MD5 => HashAlgorithm::Md5,
            CALG_SHA1 => HashAlgorithm::Sha1,
            CALG_SHA_256 => HashAlgorithm::Sha256,
            _ => return Err(WinError::ERROR_INVALID_PARAMETER),
        };
        let h = self.alloc_handle();
        self.capi_hashes.insert(
            h,
            HashState {
                alg,
                hmac_key: None,
                buffer: Vec::new(),
            },
        );
        Ok(h)
    }

    pub fn crypt_hash_data(&mut self, hash: Handle, data: &[u8]) -> Result<(), WinError> {
        let st = self
            .capi_hashes
            .get_mut(&hash)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        st.buffer.extend_from_slice(data);
        Ok(())
    }

    pub fn crypt_get_hash_value(&self, hash: Handle) -> Result<Vec<u8>, WinError> {
        let st = self
            .capi_hashes
            .get(&hash)
            .ok_or(WinError::ERROR_INVALID_HANDLE)?;
        Ok(compute_hash(st))
    }

    pub fn crypt_destroy_hash(&mut self, hash: Handle) -> Result<(), WinError> {
        self.capi_hashes
            .remove(&hash)
            .map(|_| ())
            .ok_or(WinError::ERROR_INVALID_HANDLE)
    }

    // --- DPAPI (crypt32.dll) ---

    fn derive_dpapi_key(&self, machine_scope: bool, salt: &[u8; 16], entropy: Option<&[u8]>) -> [u8; 32] {
        let master = if machine_scope {
            &self.dpapi_machine_master
        } else {
            &self.dpapi_user_master
        };
        let mut msg = Vec::with_capacity(16 + entropy.map_or(0, |e| e.len()));
        msg.extend_from_slice(salt);
        if let Some(ent) = entropy {
            msg.extend_from_slice(ent);
        }
        hmac_sha256(master, &msg)
    }

    /// `CryptProtectData`: encrypt `plaintext` into an authenticated DPAPI envelope.
    pub fn crypt_protect_data(
        &mut self,
        plaintext: &[u8],
        description: Option<&str>,
        optional_entropy: Option<&[u8]>,
        flags: u32,
    ) -> Result<Vec<u8>, WinError> {
        let machine_scope = (flags & CRYPTPROTECT_LOCAL_MACHINE) != 0;
        let mut salt = [0u8; 16];
        let mut nonce = [0u8; 12];
        self.csprng.fill_bytes(&mut salt);
        self.csprng.fill_bytes(&mut nonce);

        let desc_bytes = description.unwrap_or("").as_bytes();
        let desc_len = desc_bytes.len().min(u16::MAX as usize);
        let key = self.derive_dpapi_key(machine_scope, &salt, optional_entropy);

        let mut aad = Vec::with_capacity(8 + 1 + 16 + 2 + desc_len);
        aad.extend_from_slice(DPAPI_MAGIC);
        aad.push(if machine_scope { 1 } else { 0 });
        aad.extend_from_slice(&salt);
        aad.extend_from_slice(&(desc_len as u16).to_le_bytes());
        aad.extend_from_slice(&desc_bytes[..desc_len]);

        let (ct, tag) = aes_gcm_encrypt(&key, &nonce, &aad, plaintext)
            .map_err(|_| WinError::ERROR_INVALID_DATA)?;

        let mut blob = Vec::with_capacity(aad.len() + 12 + 16 + ct.len());
        blob.extend_from_slice(&aad);
        blob.extend_from_slice(&nonce);
        blob.extend_from_slice(&tag);
        blob.extend_from_slice(&ct);
        Ok(blob)
    }

    /// `CryptUnprotectData`: verify and decrypt a DPAPI envelope.
    pub fn crypt_unprotect_data(
        &self,
        blob: &[u8],
        optional_entropy: Option<&[u8]>,
    ) -> Result<(Vec<u8>, Option<String>), WinError> {
        // Minimum: magic(8) + scope(1) + salt(16) + desc_len(2) + nonce(12) + tag(16) = 55.
        if blob.len() < 55 || &blob[0..8] != DPAPI_MAGIC {
            return Err(WinError::ERROR_INVALID_DATA);
        }
        let machine_scope = blob[8] != 0;
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&blob[9..25]);
        let desc_len = u16::from_le_bytes([blob[25], blob[26]]) as usize;
        let aad_end = 27 + desc_len;
        if blob.len() < aad_end + 12 + 16 {
            return Err(WinError::ERROR_INVALID_DATA);
        }
        let desc_bytes = &blob[27..aad_end];
        let aad = &blob[0..aad_end];
        let mut nonce = [0u8; 12];
        nonce.copy_from_slice(&blob[aad_end..aad_end + 12]);
        let mut tag = [0u8; 16];
        tag.copy_from_slice(&blob[aad_end + 12..aad_end + 28]);
        let ct = &blob[aad_end + 28..];

        let key = self.derive_dpapi_key(machine_scope, &salt, optional_entropy);
        let pt = aes_gcm_decrypt(&key, &nonce, aad, ct, &tag)
            .map_err(|_| WinError::ERROR_INVALID_DATA)?;
        let desc = if desc_len == 0 {
            None
        } else {
            Some(String::from_utf8_lossy(desc_bytes).into_owned())
        };
        Ok((pt, desc))
    }
}

fn compute_hash(st: &HashState) -> Vec<u8> {
    match (&st.hmac_key, st.alg) {
        (Some(k), HashAlgorithm::Md5) => hmac_md5(k, &st.buffer).to_vec(),
        (Some(k), HashAlgorithm::Sha1) => hmac_sha1(k, &st.buffer).to_vec(),
        (Some(k), HashAlgorithm::Sha256) => hmac_sha256(k, &st.buffer).to_vec(),
        (None, HashAlgorithm::Md5) => md5(&st.buffer).to_vec(),
        (None, HashAlgorithm::Sha1) => sha1(&st.buffer).to_vec(),
        (None, HashAlgorithm::Sha256) => sha256(&st.buffer).to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_hex(bytes: &[u8]) -> String {
        let mut s = String::with_capacity(bytes.len() * 2);
        for b in bytes {
            s.push_str(&format!("{b:02x}"));
        }
        s
    }

    #[test]
    fn hash_and_hmac_known_answer_vectors() {
        // MD5("abc")
        assert_eq!(
            to_hex(&md5(b"abc")),
            "900150983cd24fb0d6963f7d28e17f72"
        );
        // SHA-1("abc")
        assert_eq!(
            to_hex(&sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        // SHA-256("abc")
        assert_eq!(
            to_hex(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // RFC 4231 Test Case 2: HMAC-SHA256("Jefe", "what do ya want for nothing?")
        assert_eq!(
            to_hex(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn rc4_and_chacha20_known_answer_vectors() {
        // RC4("Key", "Plaintext") = BBF316E8D940AF0AD3
        assert_eq!(to_hex(&rc4(b"Key", b"Plaintext")), "bbf316e8d940af0ad3");

        // RFC 8439 Section 2.3.2 ChaCha20 block test vector.
        let mut key = [0u8; 32];
        for i in 0..32 {
            key[i] = i as u8;
        }
        let nonce = [0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x4A, 0x00, 0x00, 0x00, 0x00];
        let blk = chacha20_block(&key, 1, &nonce);
        assert_eq!(&blk[0..8], &[0x10, 0xF1, 0xE7, 0xE4, 0xD1, 0x3B, 0x59, 0x15]);
        assert_eq!(&blk[60..64], &[0xA2, 0x50, 0x3C, 0x4E]);
    }

    #[test]
    fn aes_128_256_cbc_and_gcm_roundtrip_and_tamper_detection() {
        // FIPS 197 Appendix B AES-128 single-block test vector.
        let key128 = [
            0x2B, 0x7E, 0x15, 0x16, 0x28, 0xAE, 0xD2, 0xA6, 0xAB, 0xF7, 0x15, 0x88, 0x09, 0xCF,
            0x4F, 0x3C,
        ];
        let pt128 = [
            0x32, 0x43, 0xF6, 0xA8, 0x88, 0x5A, 0x30, 0x8D, 0x31, 0x31, 0x98, 0xA2, 0xE0, 0x37,
            0x07, 0x34,
        ];
        let expected_ct = [
            0x39, 0x25, 0x84, 0x1D, 0x02, 0xDC, 0x09, 0xFB, 0xDC, 0x11, 0x85, 0x97, 0x19, 0x6A,
            0x0B, 0x32,
        ];
        let aes = AesKey::new(&key128).unwrap();
        assert_eq!(aes.encrypt_block(&pt128), expected_ct);
        assert_eq!(aes.decrypt_block(&expected_ct), pt128);

        // AES-256-CBC with PKCS#7 padding via BCrypt API.
        let mut sec = SecurityRuntime::new();
        let alg = sec.bcrypt_open_algorithm_provider("AES", 0).unwrap();
        let key256 = sha256(b"super-secret-aes256-key");
        let kh = sec.bcrypt_generate_symmetric_key(alg, &key256).unwrap();
        let iv = [0x11u8; 16];
        let msg = b"Hello Windows CNG AES-256-CBC!";
        let ct = sec
            .bcrypt_encrypt_cbc(kh, &iv, msg, BCRYPT_BLOCK_PADDING)
            .unwrap();
        let dec = sec
            .bcrypt_decrypt_cbc(kh, &iv, &ct, BCRYPT_BLOCK_PADDING)
            .unwrap();
        assert_eq!(dec, msg);

        // AES-256-GCM round-trip + tag mismatch on tamper.
        let nonce = [0x22u8; 12];
        let aad = b"associated-header";
        let (gcm_ct, tag) = sec.bcrypt_encrypt_gcm(kh, &nonce, aad, msg).unwrap();
        assert_eq!(
            sec.bcrypt_decrypt_gcm(kh, &nonce, aad, &gcm_ct, &tag)
                .unwrap(),
            msg
        );
        let mut bad_tag = tag;
        bad_tag[0] ^= 0x01;
        assert_eq!(
            sec.bcrypt_decrypt_gcm(kh, &nonce, aad, &gcm_ct, &bad_tag),
            Err(NtStatus::STATUS_AUTH_TAG_MISMATCH)
        );
    }

    #[test]
    fn dpapi_protect_unprotect_and_entropy_check() {
        let mut sec = SecurityRuntime::new();
        let secret = b"chrome-cookie-master-key";
        let entropy = b"optional-salt-42";
        let blob = sec
            .crypt_protect_data(secret, Some("CookieKey"), Some(entropy), 0)
            .unwrap();

        let (plain, desc) = sec.crypt_unprotect_data(&blob, Some(entropy)).unwrap();
        assert_eq!(plain, secret);
        assert_eq!(desc.as_deref(), Some("CookieKey"));

        // Wrong entropy fails authentication.
        assert_eq!(
            sec.crypt_unprotect_data(&blob, Some(b"wrong")),
            Err(WinError::ERROR_INVALID_DATA)
        );
    }

    #[test]
    fn sddl_parse_sid_roundtrip_and_acl_access_check() {
        let sd =
            SecurityDescriptor::parse_sddl("O:SYG:BAD:P(D;;GW;;;WD)(A;OICI;GA;;;SY)(A;;GR;;;WD)")
                .unwrap();
        let sy = Sid::parse("SY").unwrap();
        let wd = Sid::parse("WD").unwrap();
        assert_eq!(sy.to_string(), "S-1-5-18");
        assert_eq!(Sid::from_bytes(&sy.to_bytes()).unwrap(), sy);

        // Everyone is explicitly denied write, allowed read.
        assert!(!sd.access_check(&[wd.clone()], GENERIC_WRITE));
        assert!(sd.access_check(&[wd.clone()], GENERIC_READ));
        // Local System gets GENERIC_ALL (when not matching the WD deny).
        assert!(sd.access_check(&[sy.clone()], GENERIC_READ | GENERIC_WRITE));
        assert!(sd.to_sddl().starts_with("O:S-1-5-18G:S-1-5-32-544D:P"));
    }

    #[test]
    fn bcrypt_and_capi_hash_and_csprng() {
        let mut sec = SecurityRuntime::new();
        let mut r1 = [0u8; 32];
        let mut r2 = [0u8; 32];
        assert_eq!(sec.bcrypt_gen_random(&mut r1), NtStatus::STATUS_SUCCESS);
        assert_eq!(sec.crypt_gen_random(&mut r2), WinError::ERROR_SUCCESS);
        assert_ne!(r1, r2);

        let prov = sec.crypt_acquire_context("Microsoft Enhanced RSA and AES");
        let h = sec.crypt_create_hash(prov, CALG_SHA_256).unwrap();
        sec.crypt_hash_data(h, b"ab").unwrap();
        sec.crypt_hash_data(h, b"c").unwrap();
        assert_eq!(sec.crypt_get_hash_value(h).unwrap(), sha256(b"abc"));
        sec.crypt_destroy_hash(h).unwrap();
        sec.crypt_release_context(prov).unwrap();

        let alg = sec
            .bcrypt_open_algorithm_provider("SHA256", BCRYPT_ALG_HANDLE_HMAC_FLAG)
            .unwrap();
        let bh = sec.bcrypt_create_hash(alg, Some(b"Jefe")).unwrap();
        sec.bcrypt_hash_data(bh, b"what do ya want for nothing?")
            .unwrap();
        assert_eq!(
            sec.bcrypt_finish_hash(bh).unwrap(),
            hmac_sha256(b"Jefe", b"what do ya want for nothing?")
        );
        sec.bcrypt_destroy_hash(bh).unwrap();
        sec.bcrypt_close_algorithm_provider(alg).unwrap();
    }
}
