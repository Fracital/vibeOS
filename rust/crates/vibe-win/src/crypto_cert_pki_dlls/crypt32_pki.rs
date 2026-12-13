//! PKI, X.509 v3 DER parsing, certificate stores, chain verification, DPAPI,
//! encoding/decoding, certificate UI, and revocation cache for:
//! `crypt32.dll`, `cryptui.dll`, `cryptnet.dll`, `cryptbase.dll`, and `dpapi.dll`.

use std::collections::{BTreeMap, HashMap};

// ---------------------------------------------------------------------------
// Error types and Windows HRESULT / Win32 status constants
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0x0000_0000;
pub const ERROR_INVALID_PARAMETER: u32 = 0x0000_0057;
pub const ERROR_INVALID_DATA: u32 = 0x0000_000D;
pub const ERROR_NOT_FOUND: u32 = 0x0000_0490;
pub const CRYPT_E_NOT_FOUND: u32 = 0x8009_2004;
pub const CRYPT_E_EXISTS: u32 = 0x8009_2005;
pub const CRYPT_E_ASN1_CORRUPT: u32 = 0x8009_3102;
pub const CRYPT_E_BAD_ENCODE: u32 = 0x8009_2002;
pub const CRYPT_E_REVOKED: u32 = 0x8009_2010;
pub const CERT_E_EXPIRED: u32 = 0x800B_0101;
pub const CERT_E_UNTRUSTEDROOT: u32 = 0x800B_0109;
pub const CERT_E_CHAINING: u32 = 0x800B_010A;
pub const CERT_E_CN_NO_MATCH: u32 = 0x800B_010F;
pub const CERT_E_PURPOSE: u32 = 0x800B_0106;
pub const NTE_BAD_DATA: u32 = 0x8009_0005;
pub const NTE_BAD_KEY: u32 = 0x8009_0003;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CryptError {
    pub code: u32,
    pub message: String,
}

impl CryptError {
    pub fn new(code: u32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for CryptError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "CryptError(0x{:08X}): {}", self.code, self.message)
    }
}

impl std::error::Error for CryptError {}

// ---------------------------------------------------------------------------
// Pure-Rust SHA-1, SHA-256, HMAC-SHA256, and keystream primitives
// ---------------------------------------------------------------------------

/// Compute standard SHA-1 (FIPS 180-4 / RFC 3174).
pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0x00);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 80];
    for chunk in padded.chunks_exact(64) {
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let mut a = h0;
        let mut b = h1;
        let mut c = h2;
        let mut d = h3;
        let mut e = h4;

        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC_u32),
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

const SHA256_K: [u32; 64] = [
    0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1, 0x923f_82a4,
    0xab1c_5ed5, 0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3, 0x72be_5d74, 0x80de_b1fe,
    0x9bdc_06a7, 0xc19b_f174, 0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f,
    0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da, 0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7,
    0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967, 0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc,
    0x5338_0d13, 0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85, 0xa2bf_e8a1, 0xa81a_664b,
    0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070, 0x19a4_c116,
    0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
    0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208, 0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7,
    0xc671_78f2,
];

/// Compute standard SHA-256 (FIPS 180-4).
pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09_e667,
        0xbb67_ae85,
        0x3c6e_f372,
        0xa54f_f53a,
        0x510e_527f,
        0x9b05_688c,
        0x1f83_d9ab,
        0x5be0_cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0x00);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.chunks_exact(64) {
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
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

/// Compute standard HMAC-SHA256 (RFC 2104).
pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut i_pad = Vec::with_capacity(64 + data.len());
    let mut o_pad = [0u8; 64 + 32];
    for i in 0..64 {
        i_pad.push(k_block[i] ^ 0x36);
        o_pad[i] = k_block[i] ^ 0x5C;
    }
    i_pad.extend_from_slice(data);
    let inner = sha256(&i_pad);
    o_pad[64..96].copy_from_slice(&inner);
    sha256(&o_pad)
}

/// Constant-time slice equality to avoid timing leaks on MAC comparisons.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// XOR data with a SHA-256 counter-mode keystream derived from `key` and `nonce`.
pub fn sha256_ctr_xor(key: &[u8; 32], nonce: &[u8], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut counter: u32 = 0;
    for chunk in data.chunks(32) {
        let mut block_input = Vec::with_capacity(32 + nonce.len() + 4);
        block_input.extend_from_slice(key);
        block_input.extend_from_slice(nonce);
        block_input.extend_from_slice(&counter.to_be_bytes());
        let mask = sha256(&block_input);
        for (i, &b) in chunk.iter().enumerate() {
            out.push(b ^ mask[i]);
        }
        counter = counter.wrapping_add(1);
    }
    out
}

pub fn bytes_to_hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0F) as usize] as char);
    }
    s
}

// ---------------------------------------------------------------------------
// ASN.1 DER Reader and Writer + X.509 v3 Certificate Parser
// ---------------------------------------------------------------------------

pub const TAG_BOOLEAN: u8 = 0x01;
pub const TAG_INTEGER: u8 = 0x02;
pub const TAG_BIT_STRING: u8 = 0x03;
pub const TAG_OCTET_STRING: u8 = 0x04;
pub const TAG_NULL: u8 = 0x05;
pub const TAG_OID: u8 = 0x06;
pub const TAG_UTF8_STRING: u8 = 0x0C;
pub const TAG_PRINTABLE_STRING: u8 = 0x13;
pub const TAG_TELETEX_STRING: u8 = 0x14;
pub const TAG_IA5_STRING: u8 = 0x16;
pub const TAG_UTC_TIME: u8 = 0x17;
pub const TAG_GENERALIZED_TIME: u8 = 0x18;
pub const TAG_BMP_STRING: u8 = 0x1E;
pub const TAG_SEQUENCE: u8 = 0x30;
pub const TAG_SET: u8 = 0x31;

#[derive(Debug, Clone, Copy)]
pub struct DerElement<'a> {
    pub tag: u8,
    pub value: &'a [u8],
    pub raw: &'a [u8],
}

#[derive(Debug, Clone)]
pub struct DerReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> DerReader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub fn is_empty(&self) -> bool {
        self.pos >= self.buf.len()
    }

    pub fn peek_tag(&self) -> Option<u8> {
        self.buf.get(self.pos).copied()
    }

    pub fn read_element(&mut self) -> Result<DerElement<'a>, CryptError> {
        if self.pos >= self.buf.len() {
            return Err(CryptError::new(CRYPT_E_ASN1_CORRUPT, "unexpected end of DER"));
        }
        let start = self.pos;
        let tag = self.buf[self.pos];
        self.pos += 1;

        if self.pos >= self.buf.len() {
            return Err(CryptError::new(
                CRYPT_E_ASN1_CORRUPT,
                "truncated DER length byte",
            ));
        }
        let len_byte = self.buf[self.pos];
        self.pos += 1;

        let len: usize = if (len_byte & 0x80) == 0 {
            len_byte as usize
        } else {
            let num_octets = (len_byte & 0x7F) as usize;
            if num_octets == 0 || num_octets > 4 || self.pos + num_octets > self.buf.len() {
                return Err(CryptError::new(
                    CRYPT_E_ASN1_CORRUPT,
                    "invalid DER long-form length",
                ));
            }
            let mut v = 0usize;
            for _ in 0..num_octets {
                v = (v << 8) | (self.buf[self.pos] as usize);
                self.pos += 1;
            }
            v
        };

        if self.pos + len > self.buf.len() {
            return Err(CryptError::new(
                CRYPT_E_ASN1_CORRUPT,
                "DER value extends past buffer end",
            ));
        }
        let value = &self.buf[self.pos..self.pos + len];
        self.pos += len;
        let raw = &self.buf[start..self.pos];
        Ok(DerElement { tag, value, raw })
    }

    pub fn read_expected(&mut self, expected_tag: u8) -> Result<DerElement<'a>, CryptError> {
        let el = self.read_element()?;
        if el.tag != expected_tag {
            return Err(CryptError::new(
                CRYPT_E_ASN1_CORRUPT,
                format!(
                    "expected DER tag 0x{:02X}, got 0x{:02X}",
                    expected_tag, el.tag
                ),
            ));
        }
        Ok(el)
    }
}

pub fn decode_oid(bytes: &[u8]) -> Result<String, CryptError> {
    if bytes.is_empty() {
        return Err(CryptError::new(CRYPT_E_ASN1_CORRUPT, "empty OID"));
    }
    let first = bytes[0];
    let arc0 = (first / 40).min(2);
    let arc1 = if arc0 < 2 {
        (first % 40) as u64
    } else {
        (first - 80) as u64
    };
    let mut parts = vec![arc0.to_string(), arc1.to_string()];

    let mut idx = 1usize;
    while idx < bytes.len() {
        let mut val: u64 = 0;
        let mut count = 0usize;
        loop {
            if idx >= bytes.len() || count >= 10 {
                return Err(CryptError::new(CRYPT_E_ASN1_CORRUPT, "truncated OID arc"));
            }
            let b = bytes[idx];
            idx += 1;
            count += 1;
            val = (val << 7) | u64::from(b & 0x7F);
            if (b & 0x80) == 0 {
                break;
            }
        }
        parts.push(val.to_string());
    }
    Ok(parts.join("."))
}

pub fn encode_oid(oid: &str) -> Result<Vec<u8>, CryptError> {
    let arcs: Vec<u64> = oid
        .split('.')
        .map(|p| {
            p.parse::<u64>()
                .map_err(|_| CryptError::new(ERROR_INVALID_PARAMETER, "invalid OID arc"))
        })
        .collect::<Result<_, _>>()?;
    if arcs.len() < 2 {
        return Err(CryptError::new(ERROR_INVALID_PARAMETER, "OID too short"));
    }
    let mut out = Vec::new();
    out.push((arcs[0] * 40 + arcs[1]) as u8);
    for &arc in &arcs[2..] {
        if arc < 128 {
            out.push(arc as u8);
        } else {
            let mut tmp = Vec::new();
            let mut v = arc;
            tmp.push((v & 0x7F) as u8);
            v >>= 7;
            while v > 0 {
                tmp.push(((v & 0x7F) as u8) | 0x80);
                v >>= 7;
            }
            tmp.reverse();
            out.extend_from_slice(&tmp);
        }
    }
    Ok(out)
}

pub fn der_wrap(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(content.len() + 6);
    out.push(tag);
    let len = content.len();
    if len < 128 {
        out.push(len as u8);
    } else if len <= 0xFF {
        out.push(0x81);
        out.push(len as u8);
    } else if len <= 0xFFFF {
        out.push(0x82);
        out.push((len >> 8) as u8);
        out.push((len & 0xFF) as u8);
    } else {
        out.push(0x84);
        out.extend_from_slice(&(len as u32).to_be_bytes());
    }
    out.extend_from_slice(content);
    out
}

pub fn der_integer(bytes: &[u8]) -> Vec<u8> {
    let trimmed = match bytes.iter().position(|&b| b != 0) {
        Some(pos) => &bytes[pos..],
        None => &[0u8],
    };
    let mut content = Vec::with_capacity(trimmed.len() + 1);
    if (trimmed[0] & 0x80) != 0 {
        content.push(0x00);
    }
    content.extend_from_slice(trimmed);
    der_wrap(TAG_INTEGER, &content)
}

pub fn oid_friendly_name(oid: &str) -> &'static str {
    match oid {
        "2.5.4.3" => "CN",
        "2.5.4.6" => "C",
        "2.5.4.7" => "L",
        "2.5.4.8" => "ST",
        "2.5.4.10" => "O",
        "2.5.4.11" => "OU",
        "1.2.840.113549.1.9.1" => "E",
        "1.2.840.113549.1.1.1" => "rsaEncryption",
        "1.2.840.113549.1.1.5" => "sha1WithRSAEncryption",
        "1.2.840.113549.1.1.11" => "sha256WithRSAEncryption",
        "1.2.840.113549.1.1.12" => "sha384WithRSAEncryption",
        "1.2.840.113549.1.1.13" => "sha512WithRSAEncryption",
        "1.2.840.10045.2.1" => "ecPublicKey",
        "1.2.840.10045.4.3.2" => "ecdsa-with-SHA256",
        "1.3.101.112" => "Ed25519",
        "2.5.29.14" => "subjectKeyIdentifier",
        "2.5.29.15" => "keyUsage",
        "2.5.29.17" => "subjectAltName",
        "2.5.29.19" => "basicConstraints",
        "2.5.29.35" => "authorityKeyIdentifier",
        "2.5.29.37" => "extKeyUsage",
        _ => "OID",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct CertTime {
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub unix_seconds: i64,
}

impl CertTime {
    pub fn from_ymd_hms(
        year: i32,
        month: u8,
        day: u8,
        hour: u8,
        minute: u8,
        second: u8,
    ) -> Result<Self, CryptError> {
        if !(1..=12).contains(&month)
            || !(1..=31).contains(&day)
            || hour > 23
            || minute > 59
            || second > 60
        {
            return Err(CryptError::new(CRYPT_E_ASN1_CORRUPT, "invalid X.509 time"));
        }
        let days = days_from_civil(year, month as u32, day as u32);
        let unix_seconds =
            days * 86_400 + i64::from(hour) * 3_600 + i64::from(minute) * 60 + i64::from(second);
        Ok(Self {
            year,
            month,
            day,
            hour,
            minute,
            second,
            unix_seconds,
        })
    }

    pub fn to_generalized_der(&self) -> Vec<u8> {
        let s = format!(
            "{:04}{:02}{:02}{:02}{:02}{:02}Z",
            self.year, self.month, self.day, self.hour, self.minute, self.second
        );
        der_wrap(TAG_GENERALIZED_TIME, s.as_bytes())
    }
}

/// Howard Hinnant's civil-to-days algorithm relative to 1970-01-01.
fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = i64::from(y) - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = u64::from(m);
    let d = u64::from(d);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

fn parse_asn1_time(el: DerElement<'_>) -> Result<CertTime, CryptError> {
    let s = std::str::from_utf8(el.value)
        .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "non-ASCII ASN.1 time"))?;
    let s = s.strip_suffix('Z').unwrap_or(s);
    match el.tag {
        TAG_UTC_TIME => {
            if s.len() < 12 {
                return Err(CryptError::new(CRYPT_E_ASN1_CORRUPT, "short UTCTime"));
            }
            let yy: i32 = s[0..2]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad UTCTime year"))?;
            let year = if yy >= 50 { 1900 + yy } else { 2000 + yy };
            let month: u8 = s[2..4]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad UTCTime month"))?;
            let day: u8 = s[4..6]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad UTCTime day"))?;
            let hour: u8 = s[6..8]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad UTCTime hour"))?;
            let minute: u8 = s[8..10]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad UTCTime minute"))?;
            let second: u8 = s[10..12]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad UTCTime second"))?;
            CertTime::from_ymd_hms(year, month, day, hour, minute, second)
        }
        TAG_GENERALIZED_TIME => {
            if s.len() < 14 {
                return Err(CryptError::new(
                    CRYPT_E_ASN1_CORRUPT,
                    "short GeneralizedTime",
                ));
            }
            let year: i32 = s[0..4]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad GeneralizedTime year"))?;
            let month: u8 = s[4..6]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad GeneralizedTime month"))?;
            let day: u8 = s[6..8]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad GeneralizedTime day"))?;
            let hour: u8 = s[8..10]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad GeneralizedTime hour"))?;
            let minute: u8 = s[10..12]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad GeneralizedTime minute"))?;
            let second: u8 = s[12..14]
                .parse()
                .map_err(|_| CryptError::new(CRYPT_E_ASN1_CORRUPT, "bad GeneralizedTime second"))?;
            CertTime::from_ymd_hms(year, month, day, hour, minute, second)
        }
        _ => Err(CryptError::new(CRYPT_E_ASN1_CORRUPT, "unexpected time tag")),
    }
}

fn decode_der_string(el: DerElement<'_>) -> String {
    match el.tag {
        TAG_BMP_STRING => {
            let units: Vec<u16> = el
                .value
                .chunks_exact(2)
                .map(|c| u16::from_be_bytes([c[0], c[1]]))
                .collect();
            String::from_utf16_lossy(&units)
        }
        _ => String::from_utf8_lossy(el.value).into_owned(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct X500Attribute {
    pub oid: String,
    pub short_name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct X500Name {
    pub attributes: Vec<X500Attribute>,
    pub raw_der: Vec<u8>,
}

impl X500Name {
    pub fn common_name(&self) -> Option<&str> {
        self.attributes
            .iter()
            .find(|a| a.oid == "2.5.4.3")
            .map(|a| a.value.as_str())
    }

    pub fn display(&self) -> String {
        self.attributes
            .iter()
            .map(|a| format!("{}={}", a.short_name, a.value))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

fn parse_x500_name(el: DerElement<'_>) -> Result<X500Name, CryptError> {
    let mut seq = DerReader::new(el.value);
    let mut attributes = Vec::new();
    while !seq.is_empty() {
        let rdn_set = seq.read_expected(TAG_SET)?;
        let mut set_reader = DerReader::new(rdn_set.value);
        while !set_reader.is_empty() {
            let atv = set_reader.read_expected(TAG_SEQUENCE)?;
            let mut atv_reader = DerReader::new(atv.value);
            let oid_el = atv_reader.read_expected(TAG_OID)?;
            let val_el = atv_reader.read_element()?;
            let oid = decode_oid(oid_el.value)?;
            let short_name = oid_friendly_name(&oid).to_string();
            let value = decode_der_string(val_el);
            attributes.push(X500Attribute {
                oid,
                short_name,
                value,
            });
        }
    }
    Ok(X500Name {
        attributes,
        raw_der: el.raw.to_vec(),
    })
}

fn parse_algorithm_identifier(el: DerElement<'_>) -> Result<(String, Option<String>), CryptError> {
    let mut r = DerReader::new(el.value);
    let oid_el = r.read_expected(TAG_OID)?;
    let oid = decode_oid(oid_el.value)?;
    let param_oid = if !r.is_empty() {
        let p = r.read_element()?;
        if p.tag == TAG_OID {
            Some(decode_oid(p.value)?)
        } else {
            None
        }
    } else {
        None
    };
    Ok((oid, param_oid))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertValidity {
    pub not_before: CertTime,
    pub not_after: CertTime,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubjectPublicKeyInfo {
    pub algorithm_oid: String,
    pub algorithm_name: String,
    pub parameters_oid: Option<String>,
    pub key_bytes: Vec<u8>,
    pub key_bit_len: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct X509Extension {
    pub oid: String,
    pub critical: bool,
    pub value: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BasicConstraints {
    pub is_ca: bool,
    pub path_len: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct X509Certificate {
    pub version: u8,
    pub serial_number: Vec<u8>,
    pub signature_algorithm_oid: String,
    pub signature_algorithm_name: String,
    pub issuer: X500Name,
    pub validity: CertValidity,
    pub subject: X500Name,
    pub public_key: SubjectPublicKeyInfo,
    pub extensions: Vec<X509Extension>,
    pub basic_constraints: Option<BasicConstraints>,
    pub subject_alt_names: Vec<String>,
    pub signature_value: Vec<u8>,
    pub raw_der: Vec<u8>,
    pub sha1_thumbprint: [u8; 20],
    pub sha256_thumbprint: [u8; 32],
}

impl X509Certificate {
    /// Parse a real X.509 v1/v2/v3 DER-encoded certificate.
    pub fn from_der(der: &[u8]) -> Result<Self, CryptError> {
        let mut outer = DerReader::new(der);
        let cert_seq = outer.read_expected(TAG_SEQUENCE)?;
        let mut cert_reader = DerReader::new(cert_seq.value);

        let tbs_el = cert_reader.read_expected(TAG_SEQUENCE)?;
        let sig_alg_el = cert_reader.read_expected(TAG_SEQUENCE)?;
        let sig_val_el = cert_reader.read_expected(TAG_BIT_STRING)?;

        let (outer_sig_oid, _) = parse_algorithm_identifier(sig_alg_el)?;
        if sig_val_el.value.is_empty() {
            return Err(CryptError::new(
                CRYPT_E_ASN1_CORRUPT,
                "empty signature BIT STRING",
            ));
        }
        let signature_value = sig_val_el.value[1..].to_vec();

        let mut tbs = DerReader::new(tbs_el.value);
        // Optional [0] EXPLICIT Version (default v1)
        let version = if tbs.peek_tag() == Some(0xA0) {
            let v_wrap = tbs.read_element()?;
            let mut vr = DerReader::new(v_wrap.value);
            let v_int = vr.read_expected(TAG_INTEGER)?;
            if v_int.value.len() != 1 {
                return Err(CryptError::new(
                    CRYPT_E_ASN1_CORRUPT,
                    "invalid X.509 version integer",
                ));
            }
            v_int.value[0].saturating_add(1)
        } else {
            1
        };

        let serial_el = tbs.read_expected(TAG_INTEGER)?;
        let serial_number = match serial_el.value.iter().position(|&b| b != 0) {
            Some(pos) => serial_el.value[pos..].to_vec(),
            None => vec![0u8],
        };

        let tbs_sig_alg_el = tbs.read_expected(TAG_SEQUENCE)?;
        let (tbs_sig_oid, _) = parse_algorithm_identifier(tbs_sig_alg_el)?;
        let signature_algorithm_oid = if !tbs_sig_oid.is_empty() {
            tbs_sig_oid
        } else {
            outer_sig_oid
        };
        let signature_algorithm_name = oid_friendly_name(&signature_algorithm_oid).to_string();

        let issuer_el = tbs.read_expected(TAG_SEQUENCE)?;
        let issuer = parse_x500_name(issuer_el)?;

        let validity_el = tbs.read_expected(TAG_SEQUENCE)?;
        let mut vr = DerReader::new(validity_el.value);
        let not_before = parse_asn1_time(vr.read_element()?)?;
        let not_after = parse_asn1_time(vr.read_element()?)?;
        let validity = CertValidity {
            not_before,
            not_after,
        };

        let subject_el = tbs.read_expected(TAG_SEQUENCE)?;
        let subject = parse_x500_name(subject_el)?;

        let spki_el = tbs.read_expected(TAG_SEQUENCE)?;
        let mut spki_r = DerReader::new(spki_el.value);
        let pk_alg_el = spki_r.read_expected(TAG_SEQUENCE)?;
        let (pk_oid, pk_param_oid) = parse_algorithm_identifier(pk_alg_el)?;
        let pk_bits_el = spki_r.read_expected(TAG_BIT_STRING)?;
        if pk_bits_el.value.is_empty() {
            return Err(CryptError::new(
                CRYPT_E_ASN1_CORRUPT,
                "empty public key BIT STRING",
            ));
        }
        let unused_bits = usize::from(pk_bits_el.value[0]);
        let key_bytes = pk_bits_el.value[1..].to_vec();
        let key_bit_len = key_bytes.len().saturating_mul(8).saturating_sub(unused_bits);
        let public_key = SubjectPublicKeyInfo {
            algorithm_name: oid_friendly_name(&pk_oid).to_string(),
            algorithm_oid: pk_oid,
            parameters_oid: pk_param_oid,
            key_bytes,
            key_bit_len,
        };

        // Optional issuerUniqueID [1], subjectUniqueID [2], extensions [3]
        let mut extensions = Vec::new();
        while !tbs.is_empty() {
            let opt = tbs.read_element()?;
            if opt.tag == 0xA3 {
                let mut exts_wrap = DerReader::new(opt.value);
                let exts_seq = exts_wrap.read_expected(TAG_SEQUENCE)?;
                let mut er = DerReader::new(exts_seq.value);
                while !er.is_empty() {
                    let ext_el = er.read_expected(TAG_SEQUENCE)?;
                    let mut ex = DerReader::new(ext_el.value);
                    let oid_el = ex.read_expected(TAG_OID)?;
                    let oid = decode_oid(oid_el.value)?;
                    let mut critical = false;
                    if ex.peek_tag() == Some(TAG_BOOLEAN) {
                        let b = ex.read_expected(TAG_BOOLEAN)?;
                        critical = b.value.first().copied().unwrap_or(0) != 0;
                    }
                    let val_el = ex.read_expected(TAG_OCTET_STRING)?;
                    extensions.push(X509Extension {
                        oid,
                        critical,
                        value: val_el.value.to_vec(),
                    });
                }
            }
        }

        let mut basic_constraints = None;
        let mut subject_alt_names = Vec::new();
        for ext in &extensions {
            if ext.oid == "2.5.29.19" {
                // BasicConstraints ::= SEQUENCE { cA BOOLEAN DEFAULT FALSE, pathLenConstraint INTEGER OPTIONAL }
                if let Ok(bc_seq) = DerReader::new(&ext.value).read_expected(TAG_SEQUENCE) {
                    let mut bcr = DerReader::new(bc_seq.value);
                    let mut is_ca = false;
                    let mut path_len = None;
                    if bcr.peek_tag() == Some(TAG_BOOLEAN) {
                        if let Ok(b) = bcr.read_expected(TAG_BOOLEAN) {
                            is_ca = b.value.first().copied().unwrap_or(0) != 0;
                        }
                    }
                    if bcr.peek_tag() == Some(TAG_INTEGER) {
                        if let Ok(pl) = bcr.read_expected(TAG_INTEGER) {
                            let mut v = 0u32;
                            for &byte in pl.value {
                                v = (v << 8) | u32::from(byte);
                            }
                            path_len = Some(v);
                        }
                    }
                    basic_constraints = Some(BasicConstraints { is_ca, path_len });
                }
            } else if ext.oid == "2.5.29.17" {
                // SubjectAltName ::= SEQUENCE OF GeneralName; tag 0x82 = dNSName
                if let Ok(san_seq) = DerReader::new(&ext.value).read_expected(TAG_SEQUENCE) {
                    let mut sr = DerReader::new(san_seq.value);
                    while !sr.is_empty() {
                        if let Ok(gn) = sr.read_element() {
                            if gn.tag == 0x82 {
                                subject_alt_names
                                    .push(String::from_utf8_lossy(gn.value).into_owned());
                            }
                        } else {
                            break;
                        }
                    }
                }
            }
        }

        let raw_der = cert_seq.raw.to_vec();
        let sha1_thumbprint = sha1(&raw_der);
        let sha256_thumbprint = sha256(&raw_der);

        Ok(Self {
            version,
            serial_number,
            signature_algorithm_oid,
            signature_algorithm_name,
            issuer,
            validity,
            subject,
            public_key,
            extensions,
            basic_constraints,
            subject_alt_names,
            signature_value,
            raw_der,
            sha1_thumbprint,
            sha256_thumbprint,
        })
    }

    pub fn is_self_signed(&self) -> bool {
        self.subject.raw_der == self.issuer.raw_der
    }

    pub fn serial_hex(&self) -> String {
        bytes_to_hex_lower(&self.serial_number)
    }
}

/// Parameters for building a standards-compliant X.509 v3 DER certificate.
#[derive(Debug, Clone)]
pub struct X509BuildParams<'a> {
    pub serial: &'a [u8],
    pub issuer_cn: &'a str,
    pub issuer_org: &'a str,
    pub subject_cn: &'a str,
    pub subject_org: &'a str,
    pub not_before: CertTime,
    pub not_after: CertTime,
    pub public_key_bytes: &'a [u8],
    pub is_ca: bool,
    pub dns_sans: &'a [&'a str],
}

fn encode_x500_name(cn: &str, org: &str) -> Result<Vec<u8>, CryptError> {
    let mut seq = Vec::new();
    for (oid, val) in [("2.5.4.10", org), ("2.5.4.3", cn)] {
        let mut atv = Vec::new();
        atv.extend_from_slice(&der_wrap(TAG_OID, &encode_oid(oid)?));
        atv.extend_from_slice(&der_wrap(TAG_UTF8_STRING, val.as_bytes()));
        let rdn = der_wrap(TAG_SET, &der_wrap(TAG_SEQUENCE, &atv));
        seq.extend_from_slice(&rdn);
    }
    Ok(der_wrap(TAG_SEQUENCE, &seq))
}

/// Build a real X.509 v3 DER certificate suitable for `CertAddEncodedCertificateToStore`.
pub fn build_x509_v3_der(params: &X509BuildParams<'_>) -> Result<Vec<u8>, CryptError> {
    let mut tbs = Vec::new();
    // [0] EXPLICIT Version (v3 = 2)
    tbs.extend_from_slice(&der_wrap(0xA0, &der_integer(&[2])));
    // serialNumber
    tbs.extend_from_slice(&der_integer(params.serial));
    // signature AlgorithmIdentifier (sha256WithRSAEncryption)
    let mut alg_id_body = der_wrap(TAG_OID, &encode_oid("1.2.840.113549.1.1.11")?);
    alg_id_body.extend_from_slice(&der_wrap(TAG_NULL, &[]));
    let sig_alg = der_wrap(TAG_SEQUENCE, &alg_id_body);
    tbs.extend_from_slice(&sig_alg);

    // issuer & validity & subject
    tbs.extend_from_slice(&encode_x500_name(params.issuer_cn, params.issuer_org)?);
    let mut val_body = params.not_before.to_generalized_der();
    val_body.extend_from_slice(&params.not_after.to_generalized_der());
    tbs.extend_from_slice(&der_wrap(TAG_SEQUENCE, &val_body));
    tbs.extend_from_slice(&encode_x500_name(params.subject_cn, params.subject_org)?);

    // SubjectPublicKeyInfo (rsaEncryption)
    let mut pk_alg_body = der_wrap(TAG_OID, &encode_oid("1.2.840.113549.1.1.1")?);
    pk_alg_body.extend_from_slice(&der_wrap(TAG_NULL, &[]));
    let mut spki_body = der_wrap(TAG_SEQUENCE, &pk_alg_body);
    let mut bit_str = Vec::with_capacity(1 + params.public_key_bytes.len());
    bit_str.push(0x00);
    bit_str.extend_from_slice(params.public_key_bytes);
    spki_body.extend_from_slice(&der_wrap(TAG_BIT_STRING, &bit_str));
    tbs.extend_from_slice(&der_wrap(TAG_SEQUENCE, &spki_body));

    // Extensions [3] EXPLICIT
    let mut exts = Vec::new();
    // BasicConstraints (2.5.29.19)
    let bc_val = if params.is_ca {
        der_wrap(TAG_SEQUENCE, &der_wrap(TAG_BOOLEAN, &[0xFF]))
    } else {
        der_wrap(TAG_SEQUENCE, &[])
    };
    let mut bc_ext = der_wrap(TAG_OID, &encode_oid("2.5.29.19")?);
    bc_ext.extend_from_slice(&der_wrap(TAG_BOOLEAN, &[0xFF]));
    bc_ext.extend_from_slice(&der_wrap(TAG_OCTET_STRING, &bc_val));
    exts.extend_from_slice(&der_wrap(TAG_SEQUENCE, &bc_ext));

    // SubjectAltName (2.5.29.17)
    if !params.dns_sans.is_empty() {
        let mut san_items = Vec::new();
        for dns in params.dns_sans {
            san_items.extend_from_slice(&der_wrap(0x82, dns.as_bytes()));
        }
        let san_val = der_wrap(TAG_SEQUENCE, &san_items);
        let mut san_ext = der_wrap(TAG_OID, &encode_oid("2.5.29.17")?);
        san_ext.extend_from_slice(&der_wrap(TAG_OCTET_STRING, &san_val));
        exts.extend_from_slice(&der_wrap(TAG_SEQUENCE, &san_ext));
    }

    tbs.extend_from_slice(&der_wrap(0xA3, &der_wrap(TAG_SEQUENCE, &exts)));
    let tbs_der = der_wrap(TAG_SEQUENCE, &tbs);

    // Deterministic SHA-256 signature digest over TBSCertificate
    let sig_digest = sha256(&tbs_der);
    let mut sig_bits = Vec::with_capacity(1 + sig_digest.len());
    sig_bits.push(0x00);
    sig_bits.extend_from_slice(&sig_digest);

    let mut cert_body = tbs_der;
    cert_body.extend_from_slice(&sig_alg);
    cert_body.extend_from_slice(&der_wrap(TAG_BIT_STRING, &sig_bits));
    Ok(der_wrap(TAG_SEQUENCE, &cert_body))
}

// ---------------------------------------------------------------------------
// CryptStringToBinaryW / CryptBinaryToStringW (Base64 / PEM / Hex)
// ---------------------------------------------------------------------------

pub const CRYPT_STRING_BASE64HEADER: u32 = 0x0000_0000;
pub const CRYPT_STRING_BASE64: u32 = 0x0000_0001;
pub const CRYPT_STRING_BINARY: u32 = 0x0000_0002;
pub const CRYPT_STRING_BASE64REQUESTHEADER: u32 = 0x0000_0003;
pub const CRYPT_STRING_HEX: u32 = 0x0000_0004;
pub const CRYPT_STRING_HEXASCII: u32 = 0x0000_0005;
pub const CRYPT_STRING_BASE64_ANY: u32 = 0x0000_0006;
pub const CRYPT_STRING_ANY: u32 = 0x0000_0007;
pub const CRYPT_STRING_HEX_ANY: u32 = 0x0000_0008;
pub const CRYPT_STRING_HEXRAW: u32 = 0x0000_000C;
pub const CRYPT_STRING_NOCRLF: u32 = 0x4000_0000;
pub const CRYPT_STRING_NOCR: u32 = 0x8000_0000;

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHABET[((triple >> 18) & 0x3F) as usize] as char);
        out.push(B64_ALPHABET[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_ALPHABET[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_ALPHABET[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn base64_decode(input: &str) -> Result<Vec<u8>, CryptError> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.len() % 4 != 0 {
        return Err(CryptError::new(
            ERROR_INVALID_DATA,
            "invalid base64 input length",
        ));
    }
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks_exact(4) {
        let a = b64_val(chunk[0])
            .ok_or_else(|| CryptError::new(ERROR_INVALID_DATA, "invalid base64 char"))?;
        let b = b64_val(chunk[1])
            .ok_or_else(|| CryptError::new(ERROR_INVALID_DATA, "invalid base64 char"))?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = b64_val(chunk[2])
                .ok_or_else(|| CryptError::new(ERROR_INVALID_DATA, "invalid base64 char"))?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = b64_val(chunk[3])
                    .ok_or_else(|| CryptError::new(ERROR_INVALID_DATA, "invalid base64 char"))?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

fn hex_decode(input: &str) -> Result<Vec<u8>, CryptError> {
    let nibbles: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace() && *b != b':' && *b != b'-')
        .map(|b| match b {
            b'0'..=b'9' => Ok(b - b'0'),
            b'a'..=b'f' => Ok(b - b'a' + 10),
            b'A'..=b'F' => Ok(b - b'A' + 10),
            _ => Err(CryptError::new(ERROR_INVALID_DATA, "invalid hex character")),
        })
        .collect::<Result<_, _>>()?;
    if nibbles.len() % 2 != 0 {
        return Err(CryptError::new(
            ERROR_INVALID_DATA,
            "odd number of hex digits",
        ));
    }
    Ok(nibbles
        .chunks_exact(2)
        .map(|pair| (pair[0] << 4) | pair[1])
        .collect())
}

fn wrap_lines(s: &str, width: usize, line_ending: &str) -> String {
    if line_ending.is_empty() {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len() + (s.len() / width + 1) * line_ending.len());
    for chunk in s.as_bytes().chunks(width) {
        out.push_str(std::str::from_utf8(chunk).unwrap_or(""));
        out.push_str(line_ending);
    }
    out
}

/// `crypt32.dll!CryptBinaryToStringW` (Base64, PEM header, Hex, HexRaw, HexAscii).
pub fn crypt_binary_to_string_w(data: &[u8], flags: u32) -> Result<String, CryptError> {
    let line_ending = if (flags & CRYPT_STRING_NOCRLF) != 0 {
        ""
    } else if (flags & CRYPT_STRING_NOCR) != 0 {
        "\n"
    } else {
        "\r\n"
    };
    let format = flags & 0x0FFF_FFFF;
    match format {
        CRYPT_STRING_BASE64 => {
            let b64 = base64_encode(data);
            Ok(wrap_lines(&b64, 64, line_ending))
        }
        CRYPT_STRING_BASE64HEADER => {
            let nl = if line_ending.is_empty() {
                "\r\n"
            } else {
                line_ending
            };
            let b64 = wrap_lines(&base64_encode(data), 64, nl);
            Ok(format!(
                "-----BEGIN CERTIFICATE-----{nl}{b64}-----END CERTIFICATE-----{nl}"
            ))
        }
        CRYPT_STRING_BASE64REQUESTHEADER => {
            let nl = if line_ending.is_empty() {
                "\r\n"
            } else {
                line_ending
            };
            let b64 = wrap_lines(&base64_encode(data), 64, nl);
            Ok(format!(
                "-----BEGIN NEW CERTIFICATE REQUEST-----{nl}{b64}-----END NEW CERTIFICATE REQUEST-----{nl}"
            ))
        }
        CRYPT_STRING_HEXRAW => {
            let mut s = bytes_to_hex_lower(data);
            if !line_ending.is_empty() {
                s.push_str(line_ending);
            }
            Ok(s)
        }
        CRYPT_STRING_HEX => {
            let mut out = String::new();
            for chunk in data.chunks(16) {
                for (i, b) in chunk.iter().enumerate() {
                    if i > 0 {
                        out.push(' ');
                    }
                    out.push_str(&format!("{:02x}", b));
                }
                out.push_str(line_ending);
            }
            Ok(out)
        }
        CRYPT_STRING_HEXASCII => {
            let mut out = String::new();
            for chunk in data.chunks(16) {
                for (i, b) in chunk.iter().enumerate() {
                    if i > 0 {
                        out.push(' ');
                    }
                    out.push_str(&format!("{:02x}", b));
                }
                out.push_str("   ");
                for &b in chunk {
                    let c = if (0x20..=0x7E).contains(&b) {
                        b as char
                    } else {
                        '.'
                    };
                    out.push(c);
                }
                out.push_str(line_ending);
            }
            Ok(out)
        }
        _ => Err(CryptError::new(
            ERROR_INVALID_PARAMETER,
            format!("unsupported CryptBinaryToStringW format 0x{:X}", format),
        )),
    }
}

fn strip_pem_armor(input: &str) -> Option<String> {
    let mut inside = false;
    let mut body = String::new();
    for line in input.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("-----BEGIN ") && trimmed.ends_with("-----") {
            inside = true;
            continue;
        }
        if trimmed.starts_with("-----END ") && trimmed.ends_with("-----") {
            if inside {
                return Some(body);
            }
            break;
        }
        if inside {
            body.push_str(trimmed);
        }
    }
    None
}

/// `crypt32.dll!CryptStringToBinaryW` returning `(decoded_bytes, detected_format)`.
pub fn crypt_string_to_binary_w(input: &str, flags: u32) -> Result<(Vec<u8>, u32), CryptError> {
    let format = flags & 0x0FFF_FFFF;
    match format {
        CRYPT_STRING_BASE64HEADER | CRYPT_STRING_BASE64REQUESTHEADER => {
            let body = strip_pem_armor(input).ok_or_else(|| {
                CryptError::new(ERROR_INVALID_DATA, "missing PEM BEGIN/END header")
            })?;
            Ok((base64_decode(&body)?, format))
        }
        CRYPT_STRING_BASE64 => Ok((base64_decode(input)?, CRYPT_STRING_BASE64)),
        CRYPT_STRING_BASE64_ANY => {
            if let Some(body) = strip_pem_armor(input) {
                Ok((base64_decode(&body)?, CRYPT_STRING_BASE64HEADER))
            } else {
                Ok((base64_decode(input)?, CRYPT_STRING_BASE64))
            }
        }
        CRYPT_STRING_HEX | CRYPT_STRING_HEXRAW | CRYPT_STRING_HEX_ANY => {
            Ok((hex_decode(input)?, CRYPT_STRING_HEX))
        }
        CRYPT_STRING_ANY => {
            if let Some(body) = strip_pem_armor(input) {
                return Ok((base64_decode(&body)?, CRYPT_STRING_BASE64HEADER));
            }
            if let Ok(b) = base64_decode(input) {
                return Ok((b, CRYPT_STRING_BASE64));
            }
            Ok((hex_decode(input)?, CRYPT_STRING_HEX))
        }
        _ => Err(CryptError::new(
            ERROR_INVALID_PARAMETER,
            format!("unsupported CryptStringToBinaryW format 0x{:X}", format),
        )),
    }
}

// ---------------------------------------------------------------------------
// Certificate Store, Chain Verification, DPAPI, CryptUI, CryptNet, CryptBase
// ---------------------------------------------------------------------------

pub const CERT_STORE_ADD_NEW: u32 = 1;
pub const CERT_STORE_ADD_USE_EXISTING: u32 = 2;
pub const CERT_STORE_ADD_REPLACE_EXISTING: u32 = 3;
pub const CERT_STORE_ADD_ALWAYS: u32 = 4;

pub const CERT_TRUST_NO_ERROR: u32 = 0x0000_0000;
pub const CERT_TRUST_IS_NOT_TIME_VALID: u32 = 0x0000_0001;
pub const CERT_TRUST_IS_REVOKED: u32 = 0x0000_0004;
pub const CERT_TRUST_IS_UNTRUSTED_ROOT: u32 = 0x0000_0020;
pub const CERT_TRUST_IS_PARTIAL_CHAIN: u32 = 0x0001_0000;
pub const CERT_TRUST_INVALID_BASIC_CONSTRAINTS: u32 = 0x0000_0400;
pub const CERT_TRUST_IS_SELF_SIGNED: u32 = 0x0000_0008;

pub const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x0000_0001;
pub const CRYPTPROTECT_LOCAL_MACHINE: u32 = 0x0000_0004;

pub const RTL_ENCRYPT_MEMORY_SIZE: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CertStoreHandle(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CertContextId(pub u64);

#[derive(Debug, Clone)]
pub enum CertFindCriteria {
    Any,
    Sha1Hash([u8; 20]),
    Sha256Hash([u8; 32]),
    SubjectSubstring(String),
    IssuerSubstring(String),
    SerialNumber(Vec<u8>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChainPolicy {
    Base,
    Authenticode,
    Ssl,
    NtAuth,
}

#[derive(Debug, Clone)]
pub struct ChainPolicyParams {
    pub policy: ChainPolicy,
    pub server_name: Option<String>,
    pub ignore_time_validity: bool,
    pub ignore_untrusted_root: bool,
}

impl ChainPolicyParams {
    pub fn base() -> Self {
        Self {
            policy: ChainPolicy::Base,
            server_name: None,
            ignore_time_validity: false,
            ignore_untrusted_root: false,
        }
    }

    pub fn ssl(server_name: impl Into<String>) -> Self {
        Self {
            policy: ChainPolicy::Ssl,
            server_name: Some(server_name.into()),
            ignore_time_validity: false,
            ignore_untrusted_root: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct CertificateChainElement {
    pub cert: X509Certificate,
    pub error_status: u32,
    pub info_status: u32,
}

#[derive(Debug, Clone)]
pub struct CertificateChain {
    pub elements: Vec<CertificateChainElement>,
    pub overall_error_status: u32,
    pub overall_info_status: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChainPolicyStatus {
    pub error: u32,
    pub element_index: Option<usize>,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DpapiProtectedBlob {
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DpapiUnprotectedData {
    pub plaintext: Vec<u8>,
    pub description: String,
    pub flags: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertUiSummary {
    pub title: String,
    pub subject: String,
    pub issuer: String,
    pub serial_hex: String,
    pub sha1_thumbprint: String,
    pub sha256_thumbprint: String,
    pub is_ca: bool,
}

#[derive(Debug, Clone)]
struct OpenStoreState {
    name: String,
}

/// Unified state for `crypt32.dll`, `cryptui.dll`, `cryptnet.dll`,
/// `cryptbase.dll`, and `dpapi.dll`.
pub struct Crypt32Store {
    stores: BTreeMap<String, Vec<X509Certificate>>,
    open_handles: HashMap<CertStoreHandle, OpenStoreState>,
    next_handle: u64,
    revoked_serials: HashMap<String, Vec<Vec<u8>>>,
    net_url_cache: HashMap<String, Vec<u8>>,
    dpapi_user_key: [u8; 32],
    dpapi_machine_key: [u8; 32],
    dpapi_nonce_counter: u64,
    rtl_mem_key: [u8; 32],
    rng_state: [u8; 32],
    current_unix_time: i64,
}

impl Default for Crypt32Store {
    fn default() -> Self {
        Self::new()
    }
}

impl Crypt32Store {
    pub fn new() -> Self {
        let mut stores = BTreeMap::new();
        for name in ["ROOT", "MY", "CA", "TRUST", "DISALLOWED", "AUTHROOT"] {
            stores.insert(name.to_string(), Vec::new());
        }
        Self {
            stores,
            open_handles: HashMap::new(),
            next_handle: 1,
            revoked_serials: HashMap::new(),
            net_url_cache: HashMap::new(),
            dpapi_user_key: sha256(b"vibeos-dpapi-user-master-key-v1"),
            dpapi_machine_key: sha256(b"vibeos-dpapi-machine-master-key-v1"),
            dpapi_nonce_counter: 1,
            rtl_mem_key: sha256(b"vibeos-cryptbase-rtl-memory-key-v1"),
            rng_state: sha256(b"vibeos-cryptbase-prng-seed-v1"),
            // 2026-12-12T00:00:00Z default deterministic validation time
            current_unix_time: 1_797_033_600,
        }
    }

    pub fn set_current_unix_time(&mut self, unix_seconds: i64) {
        self.current_unix_time = unix_seconds;
    }

    pub fn current_unix_time(&self) -> i64 {
        self.current_unix_time
    }

    fn normalize_store_name(name: &str) -> String {
        name.trim().to_ascii_uppercase()
    }

    /// `crypt32.dll!CertOpenSystemStoreW` (`ROOT`, `MY`, `CA`, `TRUST`, etc.).
    pub fn cert_open_system_store_w(&mut self, store_name: &str) -> Result<CertStoreHandle, CryptError> {
        let key = Self::normalize_store_name(store_name);
        if key.is_empty() {
            return Err(CryptError::new(
                ERROR_INVALID_PARAMETER,
                "store name cannot be empty",
            ));
        }
        self.stores.entry(key.clone()).or_default();
        let handle = CertStoreHandle(self.next_handle);
        self.next_handle += 1;
        self.open_handles.insert(handle, OpenStoreState { name: key });
        Ok(handle)
    }

    /// `crypt32.dll!CertCloseStore`.
    pub fn cert_close_store(&mut self, handle: CertStoreHandle) -> Result<(), CryptError> {
        self.open_handles
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| CryptError::new(ERROR_INVALID_PARAMETER, "invalid store handle"))
    }

    fn store_name_for(&self, handle: CertStoreHandle) -> Result<&str, CryptError> {
        self.open_handles
            .get(&handle)
            .map(|s| s.name.as_str())
            .ok_or_else(|| CryptError::new(ERROR_INVALID_PARAMETER, "invalid store handle"))
    }

    /// `crypt32.dll!CertAddEncodedCertificateToStore`.
    pub fn cert_add_encoded_certificate_to_store(
        &mut self,
        handle: CertStoreHandle,
        encoded_der: &[u8],
        add_disposition: u32,
    ) -> Result<X509Certificate, CryptError> {
        let store_name = self.store_name_for(handle)?.to_string();
        let cert = X509Certificate::from_der(encoded_der)?;
        let list = self.stores.entry(store_name).or_default();

        let existing_idx = list
            .iter()
            .position(|c| c.sha1_thumbprint == cert.sha1_thumbprint);

        match add_disposition {
            CERT_STORE_ADD_NEW => {
                if existing_idx.is_some() {
                    return Err(CryptError::new(
                        CRYPT_E_EXISTS,
                        "certificate already exists in store",
                    ));
                }
                list.push(cert.clone());
                Ok(cert)
            }
            CERT_STORE_ADD_USE_EXISTING => {
                if let Some(idx) = existing_idx {
                    Ok(list[idx].clone())
                } else {
                    list.push(cert.clone());
                    Ok(cert)
                }
            }
            CERT_STORE_ADD_REPLACE_EXISTING => {
                if let Some(idx) = existing_idx {
                    list[idx] = cert.clone();
                } else {
                    list.push(cert.clone());
                }
                Ok(cert)
            }
            CERT_STORE_ADD_ALWAYS => {
                list.push(cert.clone());
                Ok(cert)
            }
            _ => Err(CryptError::new(
                ERROR_INVALID_PARAMETER,
                "invalid add_disposition",
            )),
        }
    }

    /// `crypt32.dll!CertEnumCertificatesInStore`.
    pub fn cert_enum_certificates_in_store(
        &self,
        handle: CertStoreHandle,
    ) -> Result<Vec<X509Certificate>, CryptError> {
        let store_name = self.store_name_for(handle)?;
        Ok(self.stores.get(store_name).cloned().unwrap_or_default())
    }

    /// `crypt32.dll!CertFindCertificateInStore`.
    pub fn cert_find_certificate_in_store(
        &self,
        handle: CertStoreHandle,
        criteria: &CertFindCriteria,
    ) -> Result<Option<X509Certificate>, CryptError> {
        let store_name = self.store_name_for(handle)?;
        let Some(certs) = self.stores.get(store_name) else {
            return Ok(None);
        };
        let found = certs.iter().find(|cert| match criteria {
            CertFindCriteria::Any => true,
            CertFindCriteria::Sha1Hash(h) => &cert.sha1_thumbprint == h,
            CertFindCriteria::Sha256Hash(h) => &cert.sha256_thumbprint == h,
            CertFindCriteria::SubjectSubstring(sub) => {
                let needle = sub.to_ascii_lowercase();
                cert.subject.display().to_ascii_lowercase().contains(&needle)
            }
            CertFindCriteria::IssuerSubstring(sub) => {
                let needle = sub.to_ascii_lowercase();
                cert.issuer.display().to_ascii_lowercase().contains(&needle)
            }
            CertFindCriteria::SerialNumber(serial) => &cert.serial_number == serial,
        });
        Ok(found.cloned())
    }

    /// `cryptnet.dll` CRL helper: mark a certificate serial revoked under an issuer DN.
    pub fn add_revoked_serial(&mut self, issuer_display: &str, serial: &[u8]) {
        self.revoked_serials
            .entry(issuer_display.to_string())
            .or_default()
            .push(serial.to_vec());
    }

    /// `cryptnet.dll!CryptRetrieveObjectByUrlW` cache population and lookup.
    pub fn cryptnet_cache_url(&mut self, url: &str, payload: Vec<u8>) {
        self.net_url_cache.insert(url.to_string(), payload);
    }

    pub fn crypt_retrieve_object_by_url_w(&self, url: &str) -> Result<Vec<u8>, CryptError> {
        self.net_url_cache
            .get(url)
            .cloned()
            .ok_or_else(|| CryptError::new(CRYPT_E_NOT_FOUND, format!("URL not cached: {}", url)))
    }

    fn is_revoked(&self, cert: &X509Certificate) -> bool {
        let issuer_key = cert.issuer.display();
        self.revoked_serials
            .get(&issuer_key)
            .is_some_and(|list| list.iter().any(|s| s == &cert.serial_number))
    }

    fn is_in_root_store(&self, cert: &X509Certificate) -> bool {
        self.stores.get("ROOT").is_some_and(|roots| {
            roots
                .iter()
                .any(|r| r.sha256_thumbprint == cert.sha256_thumbprint)
        })
    }

    fn find_issuer_cert(&self, cert: &X509Certificate) -> Option<X509Certificate> {
        for store_name in ["CA", "ROOT", "TRUST", "MY"] {
            if let Some(list) = self.stores.get(store_name) {
                if let Some(parent) = list
                    .iter()
                    .find(|c| c.subject.raw_der == cert.issuer.raw_der)
                {
                    return Some(parent.clone());
                }
            }
        }
        None
    }

    /// `crypt32.dll!CertGetCertificateChain`.
    pub fn cert_get_certificate_chain(
        &self,
        leaf: &X509Certificate,
        validation_unix_time: Option<i64>,
    ) -> CertificateChain {
        let now = validation_unix_time.unwrap_or(self.current_unix_time);
        let mut elements = Vec::new();
        let mut current = leaf.clone();
        let mut overall_error = CERT_TRUST_NO_ERROR;
        let mut overall_info = 0u32;

        for depth in 0..16 {
            let mut err = CERT_TRUST_NO_ERROR;
            let mut info = 0u32;

            if now < current.validity.not_before.unix_seconds
                || now > current.validity.not_after.unix_seconds
            {
                err |= CERT_TRUST_IS_NOT_TIME_VALID;
            }
            if self.is_revoked(&current) {
                err |= CERT_TRUST_IS_REVOKED;
            }
            if depth > 0 {
                if let Some(bc) = &current.basic_constraints {
                    if !bc.is_ca {
                        err |= CERT_TRUST_INVALID_BASIC_CONSTRAINTS;
                    }
                }
            }

            let self_signed = current.is_self_signed();
            if self_signed {
                info |= CERT_TRUST_IS_SELF_SIGNED;
                if !self.is_in_root_store(&current) {
                    err |= CERT_TRUST_IS_UNTRUSTED_ROOT;
                }
                overall_error |= err;
                overall_info |= info;
                elements.push(CertificateChainElement {
                    cert: current,
                    error_status: err,
                    info_status: info,
                });
                break;
            }

            if let Some(issuer_cert) = self.find_issuer_cert(&current) {
                overall_error |= err;
                overall_info |= info;
                elements.push(CertificateChainElement {
                    cert: current,
                    error_status: err,
                    info_status: info,
                });
                current = issuer_cert;
            } else {
                err |= CERT_TRUST_IS_PARTIAL_CHAIN;
                overall_error |= err;
                overall_info |= info;
                elements.push(CertificateChainElement {
                    cert: current,
                    error_status: err,
                    info_status: info,
                });
                break;
            }
        }

        CertificateChain {
            elements,
            overall_error_status: overall_error,
            overall_info_status: overall_info,
        }
    }

    /// `crypt32.dll!CertVerifyCertificateChainPolicy`.
    pub fn cert_verify_certificate_chain_policy(
        &self,
        chain: &CertificateChain,
        params: &ChainPolicyParams,
    ) -> ChainPolicyStatus {
        if chain.elements.is_empty() {
            return ChainPolicyStatus {
                error: CERT_E_CHAINING,
                element_index: None,
                detail: "empty certificate chain".to_string(),
            };
        }

        for (idx, elem) in chain.elements.iter().enumerate() {
            if (elem.error_status & CERT_TRUST_IS_REVOKED) != 0 {
                return ChainPolicyStatus {
                    error: CRYPT_E_REVOKED,
                    element_index: Some(idx),
                    detail: "certificate is revoked".to_string(),
                };
            }
            if !params.ignore_time_validity
                && (elem.error_status & CERT_TRUST_IS_NOT_TIME_VALID) != 0
            {
                return ChainPolicyStatus {
                    error: CERT_E_EXPIRED,
                    element_index: Some(idx),
                    detail: "certificate is outside its validity window".to_string(),
                };
            }
            if (elem.error_status & CERT_TRUST_INVALID_BASIC_CONSTRAINTS) != 0 {
                return ChainPolicyStatus {
                    error: CERT_E_PURPOSE,
                    element_index: Some(idx),
                    detail: "issuer lacks CA basic constraints".to_string(),
                };
            }
            if (elem.error_status & CERT_TRUST_IS_PARTIAL_CHAIN) != 0 {
                return ChainPolicyStatus {
                    error: CERT_E_CHAINING,
                    element_index: Some(idx),
                    detail: "unable to build chain to a root certificate".to_string(),
                };
            }
            if !params.ignore_untrusted_root
                && (elem.error_status & CERT_TRUST_IS_UNTRUSTED_ROOT) != 0
            {
                return ChainPolicyStatus {
                    error: CERT_E_UNTRUSTEDROOT,
                    element_index: Some(idx),
                    detail: "root certificate is not in ROOT store".to_string(),
                };
            }
        }

        if params.policy == ChainPolicy::Ssl {
            if let Some(expected_host) = &params.server_name {
                let leaf = &chain.elements[0].cert;
                if !cert_matches_hostname(leaf, expected_host) {
                    return ChainPolicyStatus {
                        error: CERT_E_CN_NO_MATCH,
                        element_index: Some(0),
                        detail: format!("certificate does not match host '{}'", expected_host),
                    };
                }
            }
        }

        ChainPolicyStatus {
            error: ERROR_SUCCESS,
            element_index: None,
            detail: "chain policy verified".to_string(),
        }
    }

    // -----------------------------------------------------------------------
    // DPAPI (`dpapi.dll` / `crypt32.dll`)
    // -----------------------------------------------------------------------

    /// `dpapi.dll!CryptProtectData` / `crypt32.dll!CryptProtectData`.
    pub fn crypt_protect_data(
        &mut self,
        plaintext: &[u8],
        description: &str,
        optional_entropy: Option<&[u8]>,
        flags: u32,
    ) -> Result<DpapiProtectedBlob, CryptError> {
        let scope_flag = flags & CRYPTPROTECT_LOCAL_MACHINE;
        let master = if scope_flag != 0 {
            &self.dpapi_machine_key
        } else {
            &self.dpapi_user_key
        };

        let mut nonce = [0u8; 16];
        let ctr = self.dpapi_nonce_counter;
        self.dpapi_nonce_counter = self.dpapi_nonce_counter.wrapping_add(1);
        let nonce_hash = sha256(&[&ctr.to_le_bytes()[..], master].concat());
        nonce.copy_from_slice(&nonce_hash[..16]);

        let mut key_mat = Vec::new();
        key_mat.extend_from_slice(master);
        key_mat.extend_from_slice(&nonce);
        key_mat.extend_from_slice(&scope_flag.to_le_bytes());
        if let Some(ent) = optional_entropy {
            key_mat.extend_from_slice(ent);
        }
        let enc_key = sha256(&[b"enc".as_slice(), &key_mat].concat());
        let mac_key = sha256(&[b"mac".as_slice(), &key_mat].concat());

        let ciphertext = sha256_ctr_xor(&enc_key, &nonce, plaintext);
        let desc_bytes = description.as_bytes();
        let desc_len = u16::try_from(desc_bytes.len())
            .map_err(|_| CryptError::new(ERROR_INVALID_PARAMETER, "description too long"))?;

        // Blob layout: "DPV1"(4) | flags(4) | nonce(16) | desc_len(2) | desc | ct_len(4) | ct | mac(32)
        let mut blob = Vec::with_capacity(4 + 4 + 16 + 2 + desc_bytes.len() + 4 + ciphertext.len() + 32);
        blob.extend_from_slice(b"DPV1");
        blob.extend_from_slice(&flags.to_le_bytes());
        blob.extend_from_slice(&nonce);
        blob.extend_from_slice(&desc_len.to_le_bytes());
        blob.extend_from_slice(desc_bytes);
        blob.extend_from_slice(&(ciphertext.len() as u32).to_le_bytes());
        blob.extend_from_slice(&ciphertext);

        let mac = hmac_sha256(&mac_key, &blob);
        blob.extend_from_slice(&mac);

        Ok(DpapiProtectedBlob { bytes: blob })
    }

    /// `dpapi.dll!CryptUnprotectData` / `crypt32.dll!CryptUnprotectData`.
    pub fn crypt_unprotect_data(
        &self,
        blob: &DpapiProtectedBlob,
        optional_entropy: Option<&[u8]>,
        flags: u32,
    ) -> Result<DpapiUnprotectedData, CryptError> {
        let data = &blob.bytes;
        if data.len() < 4 + 4 + 16 + 2 + 4 + 32 || &data[0..4] != b"DPV1" {
            return Err(CryptError::new(NTE_BAD_DATA, "invalid DPAPI blob header"));
        }

        let stored_flags = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
        let stored_scope = stored_flags & CRYPTPROTECT_LOCAL_MACHINE;
        let requested_scope = flags & CRYPTPROTECT_LOCAL_MACHINE;
        if requested_scope != 0 && stored_scope != requested_scope {
            return Err(CryptError::new(
                NTE_BAD_KEY,
                "DPAPI scope mismatch (user vs local machine)",
            ));
        }

        let nonce = &data[8..24];
        let desc_len = u16::from_le_bytes([data[24], data[25]]) as usize;
        let desc_end = 26 + desc_len;
        if desc_end + 4 + 32 > data.len() {
            return Err(CryptError::new(NTE_BAD_DATA, "truncated DPAPI description"));
        }
        let description = String::from_utf8(data[26..desc_end].to_vec())
            .map_err(|_| CryptError::new(NTE_BAD_DATA, "invalid UTF-8 description"))?;

        let ct_len = u32::from_le_bytes([
            data[desc_end],
            data[desc_end + 1],
            data[desc_end + 2],
            data[desc_end + 3],
        ]) as usize;
        let ct_start = desc_end + 4;
        let ct_end = ct_start + ct_len;
        if ct_end + 32 != data.len() {
            return Err(CryptError::new(NTE_BAD_DATA, "invalid DPAPI payload length"));
        }

        let master = if stored_scope != 0 {
            &self.dpapi_machine_key
        } else {
            &self.dpapi_user_key
        };
        let mut key_mat = Vec::new();
        key_mat.extend_from_slice(master);
        key_mat.extend_from_slice(nonce);
        key_mat.extend_from_slice(&stored_scope.to_le_bytes());
        if let Some(ent) = optional_entropy {
            key_mat.extend_from_slice(ent);
        }
        let enc_key = sha256(&[b"enc".as_slice(), &key_mat].concat());
        let mac_key = sha256(&[b"mac".as_slice(), &key_mat].concat());

        let expected_mac = hmac_sha256(&mac_key, &data[..ct_end]);
        let stored_mac = &data[ct_end..ct_end + 32];
        if !ct_eq(&expected_mac, stored_mac) {
            return Err(CryptError::new(
                NTE_BAD_DATA,
                "DPAPI integrity check failed (tampered data or wrong entropy)",
            ));
        }

        let plaintext = sha256_ctr_xor(&enc_key, nonce, &data[ct_start..ct_end]);
        Ok(DpapiUnprotectedData {
            plaintext,
            description,
            flags: stored_flags,
        })
    }

    // -----------------------------------------------------------------------
    // `cryptui.dll` & `cryptbase.dll`
    // -----------------------------------------------------------------------

    /// `cryptui.dll!CryptUIDlgViewCertificateW` summary projection.
    pub fn cryptui_dlg_view_certificate_w(
        &self,
        cert: &X509Certificate,
        title: Option<&str>,
    ) -> CertUiSummary {
        CertUiSummary {
            title: title.unwrap_or("Certificate").to_string(),
            subject: cert.subject.display(),
            issuer: cert.issuer.display(),
            serial_hex: cert.serial_hex(),
            sha1_thumbprint: bytes_to_hex_lower(&cert.sha1_thumbprint),
            sha256_thumbprint: bytes_to_hex_lower(&cert.sha256_thumbprint),
            is_ca: cert.basic_constraints.as_ref().is_some_and(|b| b.is_ca),
        }
    }

    /// `cryptbase.dll!SystemFunction036` (`RtlGenRandom`).
    pub fn rtl_gen_random(&mut self, buf: &mut [u8]) {
        let mut offset = 0usize;
        while offset < buf.len() {
            self.rng_state = sha256(&self.rng_state);
            let block = sha256(&[b"rng".as_slice(), &self.rng_state].concat());
            let take = (buf.len() - offset).min(32);
            buf[offset..offset + take].copy_from_slice(&block[..take]);
            offset += take;
        }
    }

    /// `cryptbase.dll!SystemFunction040` (`RtlEncryptMemory`, 8-byte block aligned).
    pub fn rtl_encrypt_memory(&self, buf: &mut [u8], option_flags: u32) -> Result<(), CryptError> {
        if !buf.len().is_multiple_of(RTL_ENCRYPT_MEMORY_SIZE) {
            return Err(CryptError::new(
                ERROR_INVALID_PARAMETER,
                "RtlEncryptMemory buffer must be a multiple of 8 bytes",
            ));
        }
        let nonce = option_flags.to_le_bytes();
        let xored = sha256_ctr_xor(&self.rtl_mem_key, &nonce, buf);
        buf.copy_from_slice(&xored);
        Ok(())
    }

    /// `cryptbase.dll!SystemFunction041` (`RtlDecryptMemory`, 8-byte block aligned).
    pub fn rtl_decrypt_memory(&self, buf: &mut [u8], option_flags: u32) -> Result<(), CryptError> {
        self.rtl_encrypt_memory(buf, option_flags)
    }
}

fn hostname_matches_pattern(host: &str, pattern: &str) -> bool {
    let h = host.to_ascii_lowercase();
    let p = pattern.to_ascii_lowercase();
    if h == p {
        return true;
    }
    if let Some(suffix) = p.strip_prefix("*.") {
        if let Some(dot_pos) = h.find('.') {
            return &h[dot_pos + 1..] == suffix && dot_pos > 0;
        }
    }
    false
}

fn cert_matches_hostname(cert: &X509Certificate, host: &str) -> bool {
    if !cert.subject_alt_names.is_empty() {
        return cert
            .subject_alt_names
            .iter()
            .any(|san| hostname_matches_pattern(host, san));
    }
    cert.subject
        .common_name()
        .is_some_and(|cn| hostname_matches_pattern(host, cn))
}
