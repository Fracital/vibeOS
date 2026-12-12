//! Pure-Rust, RFC-exact cryptographic hash functions, KDFs, CNG `BCrypt*`
//! streaming hash provider, and ChaCha20 CSPRNG.
//!
//! Implemented standards:
//! - MD5 (RFC 1321)
//! - SHA-1 (FIPS 180-4)
//! - SHA-256 (FIPS 180-4)
//! - HMAC-SHA256 (RFC 2104 / RFC 4231)
//! - PBKDF2-HMAC-SHA256 (RFC 2898 / RFC 6070)
//! - ChaCha20 quarter-round core (RFC 8439) for `BCryptGenRandom` / `CryptGenRandom`

use std::collections::BTreeMap;

use super::{BcryptAlgId, CipherAlgorithm, CryptoError, HashAlgorithm};

pub const BCRYPT_ALG_HANDLE_HMAC_FLAG: u32 = 0x0000_0008;

// ===========================================================================
// MD5 (RFC 1321)
// ===========================================================================

const MD5_SHIFTS: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xD76A_A478, 0xE8C7_B756, 0x2420_70DB, 0xC1BD_CEEE,
    0xF57C_0FAF, 0x4787_C62A, 0xA830_4613, 0xFD46_9501,
    0x6980_98D8, 0x8B44_F7AF, 0xFFFF_5BB1, 0x895C_D7BE,
    0x6B90_1122, 0xFD98_7193, 0xA679_438E, 0x49B4_0821,
    0xF61E_2562, 0xC040_B340, 0x265E_5A51, 0xE9B6_C7AA,
    0xD62F_105D, 0x0244_1453, 0xD8A1_E681, 0xE7D3_FBC8,
    0x21E1_CDE6, 0xC337_07D6, 0xF4D5_0D87, 0x455A_14ED,
    0xA9E3_E905, 0xFCEF_A3F8, 0x676F_02D9, 0x8D2A_4C8A,
    0xFFFA_3942, 0x8771_F681, 0x6D9D_6122, 0xFDE5_380C,
    0xA4BE_EA44, 0x4BDE_CFA9, 0xF6BB_4B60, 0xBEBF_BC70,
    0x289B_7EC6, 0xEAA1_27FA, 0xD4EF_3085, 0x0488_1D05,
    0xD9D4_D039, 0xE6DB_99E5, 0x1FA2_7CF8, 0xC4AC_5665,
    0xF429_2244, 0x432A_FF97, 0xAB94_23A7, 0xFC93_A039,
    0x655B_59C3, 0x8F0C_CC92, 0xFFEF_F47D, 0x8584_5DD1,
    0x6FA8_7E4F, 0xFE2C_E6E0, 0xA301_4314, 0x4E08_11A1,
    0xF753_7E82, 0xBD3A_F235, 0x2AD7_D2BB, 0xEB86_D391,
];

#[derive(Debug, Clone)]
pub struct Md5 {
    state: [u32; 4],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Default for Md5 {
    fn default() -> Self {
        Self::new()
    }
}

impl Md5 {
    pub fn new() -> Self {
        Self {
            state: [0x6745_2301, 0xEFCD_AB89, 0x98BA_DCFE, 0x1032_5476],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);

        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }

        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }

        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize(mut self) -> [u8; 16] {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;

        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buf;
            self.compress(&block);
            self.buf = [0u8; 64];
            self.buf_len = 0;
        } else {
            for b in &mut self.buf[self.buf_len..56] {
                *b = 0;
            }
        }

        self.buf[56..64].copy_from_slice(&bit_len.to_le_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 16];
        for (i, &w) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }

        let [mut a, mut b, mut c, mut d] = self.state;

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
            b = b.wrapping_add(sum.rotate_left(MD5_SHIFTS[i]));
            a = temp;
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
    }
}

pub fn md5(data: &[u8]) -> [u8; 16] {
    let mut h = Md5::new();
    h.update(data);
    h.finalize()
}

// ===========================================================================
// SHA-1 (FIPS 180-4)
// ===========================================================================

#[derive(Debug, Clone)]
pub struct Sha1 {
    state: [u32; 5],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Default for Sha1 {
    fn default() -> Self {
        Self::new()
    }
}

impl Sha1 {
    pub fn new() -> Self {
        Self {
            state: [
                0x6745_2301,
                0xEFCD_AB89,
                0x98BA_DCFE,
                0x1032_5476,
                0xC3D2_E1F0,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);

        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }

        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }

        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize(mut self) -> [u8; 20] {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;

        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buf;
            self.compress(&block);
            self.buf = [0u8; 64];
            self.buf_len = 0;
        } else {
            for b in &mut self.buf[self.buf_len..56] {
                *b = 0;
            }
        }

        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 20];
        for (i, &w) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let [mut a, mut b, mut c, mut d, mut e] = self.state;

        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDCu32),
                _ => (b ^ c ^ d, 0xCA62_C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
    }
}

pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h = Sha1::new();
    h.update(data);
    h.finalize()
}

// ===========================================================================
// SHA-256 (FIPS 180-4)
// ===========================================================================

const SHA256_K: [u32; 64] = [
    0x428A_2F98, 0x7137_4491, 0xB5C0_FBCF, 0xE9B5_DBA5,
    0x3956_C25B, 0x59F1_11F1, 0x923F_82A4, 0xAB1C_5ED5,
    0xD807_AA98, 0x1283_5B01, 0x2431_85BE, 0x550C_7DC3,
    0x72BE_5D74, 0x80DE_B1FE, 0x9BDC_06A7, 0xC19B_F174,
    0xE49B_69C1, 0xEFBE_4786, 0x0FC1_9DC6, 0x240C_A1CC,
    0x2DE9_2C6F, 0x4A74_84AA, 0x5CB0_A9DC, 0x76F9_88DA,
    0x983E_5152, 0xA831_C66D, 0xB003_27C8, 0xBF59_7FC7,
    0xC6E0_0BF3, 0xD5A7_9147, 0x06CA_6351, 0x1429_2967,
    0x27B7_0A85, 0x2E1B_2138, 0x4D2C_6DFC, 0x5338_0D13,
    0x650A_7354, 0x766A_0ABB, 0x81C2_C92E, 0x9272_2C85,
    0xA2BF_E8A1, 0xA81A_664B, 0xC24B_8B70, 0xC76C_51A3,
    0xD192_E819, 0xD699_0624, 0xF40E_3585, 0x106A_A070,
    0x19A4_C116, 0x1E37_6C08, 0x2748_774C, 0x34B0_BCB5,
    0x391C_0CB3, 0x4ED8_AA4A, 0x5B9C_CA4F, 0x682E_6FF3,
    0x748F_82EE, 0x78A5_636F, 0x84C8_7814, 0x8CC7_0208,
    0x90BE_FFFA, 0xA450_6CEB, 0xBEF9_A3F7, 0xC671_78F2,
];

#[derive(Debug, Clone)]
pub struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Default for Sha256 {
    fn default() -> Self {
        Self::new()
    }
}

impl Sha256 {
    pub fn new() -> Self {
        Self {
            state: [
                0x6A09_E667,
                0xBB67_AE85,
                0x3C6E_F372,
                0xA54F_F53A,
                0x510E_527F,
                0x9B05_688C,
                0x1F83_D9AB,
                0x5BE0_CD19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);

        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }

        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }

        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize(mut self) -> [u8; 32] {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;

        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buf;
            self.compress(&block);
            self.buf = [0u8; 64];
            self.buf_len = 0;
        } else {
            for b in &mut self.buf[self.buf_len..56] {
                *b = 0;
            }
        }

        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 32];
        for (i, &w) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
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

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize()
}

// ===========================================================================
// HMAC-SHA256 (RFC 2104)
// ===========================================================================

#[derive(Debug, Clone)]
pub struct HmacSha256 {
    inner: Sha256,
    o_key_pad: [u8; 64],
}

impl HmacSha256 {
    pub fn new(key: &[u8]) -> Self {
        let mut key_block = [0u8; 64];
        if key.len() > 64 {
            let hashed = sha256(key);
            key_block[..32].copy_from_slice(&hashed);
        } else {
            key_block[..key.len()].copy_from_slice(key);
        }

        let mut i_key_pad = [0x36u8; 64];
        let mut o_key_pad = [0x5Cu8; 64];
        for i in 0..64 {
            i_key_pad[i] ^= key_block[i];
            o_key_pad[i] ^= key_block[i];
        }

        let mut inner = Sha256::new();
        inner.update(&i_key_pad);

        Self { inner, o_key_pad }
    }

    pub fn update(&mut self, data: &[u8]) {
        self.inner.update(data);
    }

    pub fn finalize(self) -> [u8; 32] {
        let inner_digest = self.inner.finalize();
        let mut outer = Sha256::new();
        outer.update(&self.o_key_pad);
        outer.update(&inner_digest);
        outer.finalize()
    }
}

pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut mac = HmacSha256::new(key);
    mac.update(data);
    mac.finalize()
}

// ===========================================================================
// PBKDF2-HMAC-SHA256 (RFC 2898)
// ===========================================================================

pub fn pbkdf2_hmac_sha256(
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    out: &mut [u8],
) -> Result<(), CryptoError> {
    if iterations == 0 {
        return Err(CryptoError::InvalidParameter("PBKDF2 iterations must be >= 1"));
    }
    if out.is_empty() {
        return Ok(());
    }

    let mut block_index = 1u32;
    let mut offset = 0usize;

    while offset < out.len() {
        let mut mac = HmacSha256::new(password);
        mac.update(salt);
        mac.update(&block_index.to_be_bytes());
        let mut u = mac.finalize();
        let mut t = u;

        for _ in 1..iterations {
            u = hmac_sha256(password, &u);
            for j in 0..32 {
                t[j] ^= u[j];
            }
        }

        let take = (out.len() - offset).min(32);
        out[offset..offset + take].copy_from_slice(&t[..take]);
        offset += take;
        block_index = block_index
            .checked_add(1)
            .ok_or(CryptoError::InvalidParameter("PBKDF2 output length overflow"))?;
    }

    Ok(())
}

// ===========================================================================
// Streaming Hasher interface
// ===========================================================================

#[derive(Debug, Clone)]
pub enum Hasher {
    Md5(Md5),
    Sha1(Sha1),
    Sha256(Sha256),
    HmacSha256(HmacSha256),
}

impl Hasher {
    pub fn new(alg: HashAlgorithm) -> Self {
        match alg {
            HashAlgorithm::Md5 => Self::Md5(Md5::new()),
            HashAlgorithm::Sha1 => Self::Sha1(Sha1::new()),
            HashAlgorithm::Sha256 => Self::Sha256(Sha256::new()),
        }
    }

    pub fn new_hmac(alg: HashAlgorithm, key: &[u8]) -> Result<Self, CryptoError> {
        match alg {
            HashAlgorithm::Sha256 => Ok(Self::HmacSha256(HmacSha256::new(key))),
            other => Err(CryptoError::UnsupportedAlgorithm(format!(
                "HMAC-{}",
                other.cng_name()
            ))),
        }
    }

    pub fn algorithm(&self) -> HashAlgorithm {
        match self {
            Self::Md5(_) => HashAlgorithm::Md5,
            Self::Sha1(_) => HashAlgorithm::Sha1,
            Self::Sha256(_) | Self::HmacSha256(_) => HashAlgorithm::Sha256,
        }
    }

    pub fn digest_len(&self) -> usize {
        self.algorithm().digest_len()
    }

    pub fn update(&mut self, data: &[u8]) {
        match self {
            Self::Md5(h) => h.update(data),
            Self::Sha1(h) => h.update(data),
            Self::Sha256(h) => h.update(data),
            Self::HmacSha256(h) => h.update(data),
        }
    }

    pub fn finalize(self) -> Vec<u8> {
        match self {
            Self::Md5(h) => h.finalize().to_vec(),
            Self::Sha1(h) => h.finalize().to_vec(),
            Self::Sha256(h) => h.finalize().to_vec(),
            Self::HmacSha256(h) => h.finalize().to_vec(),
        }
    }
}

// ===========================================================================
// ChaCha20 CSPRNG (RFC 8439 quarter-round core)
// ===========================================================================

#[inline]
fn quarter_round(state: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(16);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(12);

    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(8);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(7);
}

/// Computes a single 64-byte ChaCha20 keystream block per RFC 8439 Section 2.3.
pub fn chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
    let mut initial = [0u32; 16];
    initial[0] = 0x6170_7865; // "expa"
    initial[1] = 0x3320_646E; // "nd 3"
    initial[2] = 0x7962_2D32; // "2-by"
    initial[3] = 0x6B20_6574; // "te k"
    for i in 0..8 {
        initial[4 + i] = u32::from_le_bytes([
            key[i * 4],
            key[i * 4 + 1],
            key[i * 4 + 2],
            key[i * 4 + 3],
        ]);
    }
    initial[12] = counter;
    for i in 0..3 {
        initial[13 + i] = u32::from_le_bytes([
            nonce[i * 4],
            nonce[i * 4 + 1],
            nonce[i * 4 + 2],
            nonce[i * 4 + 3],
        ]);
    }

    let mut working = initial;
    for _ in 0..10 {
        // Column rounds
        quarter_round(&mut working, 0, 4, 8, 12);
        quarter_round(&mut working, 1, 5, 9, 13);
        quarter_round(&mut working, 2, 6, 10, 14);
        quarter_round(&mut working, 3, 7, 11, 15);
        // Diagonal rounds
        quarter_round(&mut working, 0, 5, 10, 15);
        quarter_round(&mut working, 1, 6, 11, 12);
        quarter_round(&mut working, 2, 7, 8, 13);
        quarter_round(&mut working, 3, 4, 9, 14);
    }

    let mut out = [0u8; 64];
    for i in 0..16 {
        let word = working[i].wrapping_add(initial[i]);
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_le_bytes());
    }
    out
}

/// Deterministic, reseedable CSPRNG built on the ChaCha20 block function.
#[derive(Debug, Clone)]
pub struct ChaCha20Rng {
    key: [u8; 32],
    nonce: [u8; 12],
    counter: u32,
    buf: [u8; 64],
    buf_pos: usize,
}

impl Default for ChaCha20Rng {
    fn default() -> Self {
        Self::from_seed(sha256(b"vibeos-default-csprng-seed-v1"))
    }
}

impl ChaCha20Rng {
    pub fn from_seed(seed: [u8; 32]) -> Self {
        Self {
            key: seed,
            nonce: [0u8; 12],
            counter: 0,
            buf: [0u8; 64],
            buf_pos: 64,
        }
    }

    pub fn from_u64(seed: u64) -> Self {
        Self::from_seed(sha256(&seed.to_le_bytes()))
    }

    /// Mixes additional entropy into the internal key and discards buffered output.
    pub fn reseed(&mut self, entropy: &[u8]) {
        let mut h = Sha256::new();
        h.update(&self.key);
        h.update(&self.nonce);
        h.update(&self.counter.to_le_bytes());
        h.update(entropy);
        self.key = h.finalize();
        // Rotate nonce so counter restarts cleanly on a fresh (key, nonce) pair.
        let nonce_hash = sha256(&self.key);
        self.nonce.copy_from_slice(&nonce_hash[..12]);
        self.counter = 0;
        self.buf_pos = 64;
    }

    fn refill(&mut self) {
        self.buf = chacha20_block(&self.key, self.counter, &self.nonce);
        self.buf_pos = 0;
        if let Some(next) = self.counter.checked_add(1) {
            self.counter = next;
        } else {
            // Avoid counter wrap by deriving a fresh key and nonce.
            let next_key = sha256(&self.key);
            self.key = next_key;
            let next_nonce = sha256(&self.buf);
            self.nonce.copy_from_slice(&next_nonce[..12]);
            self.counter = 0;
        }
    }

    pub fn fill_bytes(&mut self, mut dst: &mut [u8]) {
        while !dst.is_empty() {
            if self.buf_pos >= 64 {
                self.refill();
            }
            let avail = 64 - self.buf_pos;
            let take = avail.min(dst.len());
            dst[..take].copy_from_slice(&self.buf[self.buf_pos..self.buf_pos + take]);
            self.buf_pos += take;
            dst = &mut dst[take..];
        }
    }

    pub fn next_u32(&mut self) -> u32 {
        let mut b = [0u8; 4];
        self.fill_bytes(&mut b);
        u32::from_le_bytes(b)
    }

    pub fn next_u64(&mut self) -> u64 {
        let mut b = [0u8; 8];
        self.fill_bytes(&mut b);
        u64::from_le_bytes(b)
    }
}

/// Legacy CryptoAPI `CryptGenRandom` helper.
pub fn crypt_gen_random(rng: &mut ChaCha20Rng, buf: &mut [u8]) -> Result<(), CryptoError> {
    rng.fill_bytes(buf);
    Ok(())
}

// ===========================================================================
// CNG BCrypt provider (`bcrypt.dll`)
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BcryptAlgHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BcryptHashHandle(pub u32);

#[derive(Debug, Clone)]
struct AlgEntry {
    alg: BcryptAlgId,
    hmac_mode: bool,
}

#[derive(Debug, Clone)]
pub struct BcryptEngine {
    next_handle: u32,
    alg_handles: BTreeMap<BcryptAlgHandle, AlgEntry>,
    hash_handles: BTreeMap<BcryptHashHandle, Hasher>,
    rng: ChaCha20Rng,
}

impl Default for BcryptEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl BcryptEngine {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            alg_handles: BTreeMap::new(),
            hash_handles: BTreeMap::new(),
            rng: ChaCha20Rng::default(),
        }
    }

    pub fn new_seeded(seed: [u8; 32]) -> Self {
        Self {
            next_handle: 1,
            alg_handles: BTreeMap::new(),
            hash_handles: BTreeMap::new(),
            rng: ChaCha20Rng::from_seed(seed),
        }
    }

    pub fn reseed_rng(&mut self, entropy: &[u8]) {
        self.rng.reseed(entropy);
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        id
    }

    /// `BCryptOpenAlgorithmProvider`
    pub fn bcrypt_open_algorithm_provider(
        &mut self,
        alg_id: &str,
        flags: u32,
    ) -> Result<BcryptAlgHandle, CryptoError> {
        let hmac_mode = (flags & BCRYPT_ALG_HANDLE_HMAC_FLAG) != 0;
        let parsed = if alg_id.eq_ignore_ascii_case("RNG") {
            BcryptAlgId::Rng
        } else if let Some(h) = HashAlgorithm::from_cng_name(alg_id) {
            BcryptAlgId::Hash(h)
        } else if let Some(c) = CipherAlgorithm::from_cng_name(alg_id) {
            BcryptAlgId::Cipher(c)
        } else {
            return Err(CryptoError::UnsupportedAlgorithm(alg_id.to_string()));
        };

        if hmac_mode {
            match parsed {
                BcryptAlgId::Hash(HashAlgorithm::Sha256) => {}
                _ => {
                    return Err(CryptoError::UnsupportedAlgorithm(format!(
                        "HMAC flag unsupported for {alg_id}"
                    )));
                }
            }
        }

        let handle = BcryptAlgHandle(self.alloc_id());
        self.alg_handles.insert(
            handle,
            AlgEntry {
                alg: parsed,
                hmac_mode,
            },
        );
        Ok(handle)
    }

    /// `BCryptCloseAlgorithmProvider`
    pub fn bcrypt_close_algorithm_provider(
        &mut self,
        handle: BcryptAlgHandle,
    ) -> Result<(), CryptoError> {
        self.alg_handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(CryptoError::InvalidHandle)
    }

    /// Queries `BCRYPT_HASH_LENGTH` for an open hash algorithm provider.
    pub fn bcrypt_get_hash_length(&self, alg: BcryptAlgHandle) -> Result<usize, CryptoError> {
        let entry = self
            .alg_handles
            .get(&alg)
            .ok_or(CryptoError::InvalidHandle)?;
        match entry.alg {
            BcryptAlgId::Hash(h) => Ok(h.digest_len()),
            _ => Err(CryptoError::InvalidParameter("algorithm handle is not a hash provider")),
        }
    }

    /// `BCryptCreateHash`
    pub fn bcrypt_create_hash(
        &mut self,
        alg: BcryptAlgHandle,
        secret: Option<&[u8]>,
    ) -> Result<BcryptHashHandle, CryptoError> {
        let entry = self
            .alg_handles
            .get(&alg)
            .cloned()
            .ok_or(CryptoError::InvalidHandle)?;

        let hash_alg = match entry.alg {
            BcryptAlgId::Hash(h) => h,
            _ => {
                return Err(CryptoError::InvalidParameter(
                    "BCryptCreateHash requires a hash algorithm handle",
                ));
            }
        };

        let hasher = if entry.hmac_mode {
            let key = secret.unwrap_or(&[]);
            Hasher::new_hmac(hash_alg, key)?
        } else {
            Hasher::new(hash_alg)
        };

        let handle = BcryptHashHandle(self.alloc_id());
        self.hash_handles.insert(handle, hasher);
        Ok(handle)
    }

    /// `BCryptHashData`
    pub fn bcrypt_hash_data(
        &mut self,
        hash: BcryptHashHandle,
        data: &[u8],
    ) -> Result<(), CryptoError> {
        let hasher = self
            .hash_handles
            .get_mut(&hash)
            .ok_or(CryptoError::InvalidHandle)?;
        hasher.update(data);
        Ok(())
    }

    /// `BCryptFinishHash`
    pub fn bcrypt_finish_hash(
        &mut self,
        hash: BcryptHashHandle,
        out: &mut [u8],
    ) -> Result<usize, CryptoError> {
        let needed = self
            .hash_handles
            .get(&hash)
            .ok_or(CryptoError::InvalidHandle)?
            .digest_len();
        if out.len() < needed {
            return Err(CryptoError::BufferTooSmall {
                needed,
                provided: out.len(),
            });
        }
        let hasher = self
            .hash_handles
            .remove(&hash)
            .ok_or(CryptoError::InvalidHandle)?;
        let digest = hasher.finalize();
        out[..digest.len()].copy_from_slice(&digest);
        Ok(digest.len())
    }

    /// `BCryptDestroyHash`
    pub fn bcrypt_destroy_hash(&mut self, hash: BcryptHashHandle) -> Result<(), CryptoError> {
        self.hash_handles
            .remove(&hash)
            .map(|_| ())
            .ok_or(CryptoError::InvalidHandle)
    }

    /// `BCryptGenRandom`
    pub fn bcrypt_gen_random(&mut self, buf: &mut [u8]) -> Result<(), CryptoError> {
        self.rng.fill_bytes(buf);
        Ok(())
    }
}

// ===========================================================================
// Tests (RFC 1321, FIPS 180-4, RFC 4231, RFC 6070, RFC 8439)
// ===========================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn to_hex(bytes: &[u8]) -> String {
        let mut s = String::with_capacity(bytes.len() * 2);
        for &b in bytes {
            use std::fmt::Write;
            let _ = write!(&mut s, "{b:02x}");
        }
        s
    }

    #[test]
    fn md5_rfc1321_vectors() {
        let vectors = [
            ("", "d41d8cd98f00b204e9800998ecf8427e"),
            ("a", "0cc175b9c0f1b6a831c399e269772661"),
            ("abc", "900150983cd24fb0d6963f7d28e17f72"),
            ("message digest", "f96b697d7cb7938d525a2f31aaf161d0"),
            ("abcdefghijklmnopqrstuvwxyz", "c3fcd3d76192e4007dfb496cca67e13b"),
            (
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
                "d174ab98d277d9f5a5611c2c9f419d9f",
            ),
            (
                "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
                "57edf4a22be3c955ac49da2e2107b67a",
            ),
        ];
        for (input, expected) in vectors {
            assert_eq!(to_hex(&md5(input.as_bytes())), expected, "MD5 mismatch for {input:?}");
        }
    }

    #[test]
    fn sha1_fips180_4_vectors() {
        assert_eq!(
            to_hex(&sha1(b"")),
            "da39a3ee5e6b4b0d3255bfef95601890afd80709"
        );
        assert_eq!(
            to_hex(&sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            to_hex(&sha1(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
        let million_a = vec![b'a'; 1_000_000];
        assert_eq!(
            to_hex(&sha1(&million_a)),
            "34aa973cd4c4daa4f61eeb2bdbad27316534016f"
        );
    }

    #[test]
    fn sha256_fips180_4_vectors() {
        assert_eq!(
            to_hex(&sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            to_hex(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            to_hex(&sha256(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        let million_a = vec![b'a'; 1_000_000];
        assert_eq!(
            to_hex(&sha256(&million_a)),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
    }

    #[test]
    fn hmac_sha256_rfc4231_vectors() {
        // Test Case 1
        let k1 = [0x0bu8; 20];
        assert_eq!(
            to_hex(&hmac_sha256(&k1, b"Hi There")),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );

        // Test Case 2
        assert_eq!(
            to_hex(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );

        // Test Case 3
        let k3 = [0xaau8; 20];
        let d3 = [0xddu8; 50];
        assert_eq!(
            to_hex(&hmac_sha256(&k3, &d3)),
            "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe"
        );

        // Test Case 6 (key longer than block size = 131 bytes of 0xaa)
        let k6 = [0xaau8; 131];
        assert_eq!(
            to_hex(&hmac_sha256(
                &k6,
                b"Test Using Larger Than Block-Size Key - Hash Key First"
            )),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );

        // Test Case 7
        assert_eq!(
            to_hex(&hmac_sha256(
                &k6,
                b"This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."
            )),
            "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2"
        );
    }

    #[test]
    fn pbkdf2_hmac_sha256_vectors() {
        let mut out = [0u8; 32];

        pbkdf2_hmac_sha256(b"password", b"salt", 1, &mut out).unwrap();
        assert_eq!(
            to_hex(&out),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b"
        );

        pbkdf2_hmac_sha256(b"password", b"salt", 2, &mut out).unwrap();
        assert_eq!(
            to_hex(&out),
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43"
        );

        pbkdf2_hmac_sha256(b"password", b"salt", 4096, &mut out).unwrap();
        assert_eq!(
            to_hex(&out),
            "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a"
        );

        let mut out40 = [0u8; 40];
        pbkdf2_hmac_sha256(
            b"passwordPASSWORDpassword",
            b"saltSALTsaltSALTsaltSALTsaltSALTsalt",
            4096,
            &mut out40,
        )
        .unwrap();
        assert_eq!(
            to_hex(&out40),
            "348c89dbcbd32b2f32d814b8116e84cf2b17347ebc1800181c4e2a1fb8dd53e1c635518c7dac47e9"
        );
    }

    #[test]
    fn chacha20_rfc8439_section_2_3_2_vector() {
        let key: [u8; 32] = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
            0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
            0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
            0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f,
        ];
        let nonce: [u8; 12] = [
            0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00,
        ];
        let block = chacha20_block(&key, 1, &nonce);
        let expected = concat!(
            "10f1e7e4d13b5915500fdd1fa32071c4",
            "c7d1f4c733c068030422aa9ac3d46c4e",
            "d2826446079faa0914c2d705d98b02a2",
            "b5129cd1de164eb9cbd083e8a2503c4e"
        );
        assert_eq!(to_hex(&block), expected);
    }

    #[test]
    fn chacha20_rng_deterministic_and_reseedable() {
        let mut r1 = ChaCha20Rng::from_u64(12345);
        let mut r2 = ChaCha20Rng::from_u64(12345);
        let mut b1 = [0u8; 100];
        let mut b2 = [0u8; 100];
        r1.fill_bytes(&mut b1);
        r2.fill_bytes(&mut b2);
        assert_eq!(b1, b2);

        r1.reseed(b"extra-entropy");
        r1.fill_bytes(&mut b1);
        r2.fill_bytes(&mut b2);
        assert_ne!(b1, b2);
    }

    #[test]
    fn streaming_bcrypt_lifecycle() {
        let mut engine = BcryptEngine::new_seeded([0x77u8; 32]);
        let alg = engine.bcrypt_open_algorithm_provider("SHA256", 0).unwrap();
        assert_eq!(engine.bcrypt_get_hash_length(alg).unwrap(), 32);

        let h = engine.bcrypt_create_hash(alg, None).unwrap();
        engine.bcrypt_hash_data(h, b"ab").unwrap();
        engine.bcrypt_hash_data(h, b"c").unwrap();
        let mut out = [0u8; 32];
        let n = engine.bcrypt_finish_hash(h, &mut out).unwrap();
        assert_eq!(n, 32);
        assert_eq!(
            to_hex(&out),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        engine.bcrypt_close_algorithm_provider(alg).unwrap();

        // HMAC via CNG provider
        let hmac_alg = engine
            .bcrypt_open_algorithm_provider("SHA256", BCRYPT_ALG_HANDLE_HMAC_FLAG)
            .unwrap();
        let hh = engine.bcrypt_create_hash(hmac_alg, Some(b"Jefe")).unwrap();
        engine
            .bcrypt_hash_data(hh, b"what do ya want for nothing?")
            .unwrap();
        let mut mac_out = [0u8; 32];
        engine.bcrypt_finish_hash(hh, &mut mac_out).unwrap();
        assert_eq!(
            to_hex(&mac_out),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }
}
