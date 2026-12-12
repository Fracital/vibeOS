//! Kerberos 5 (`kerberos.dll`), MSV1_0 (`msv1_0.dll`), and CredSSP (`credssp.dll`).
//!
//! Zero-dependency, `wasm32-unknown-unknown` clean implementation of:
//! - ASN.1 DER framing and cryptographic primitives (MD4, SHA-1, SHA-256, HMAC, PBKDF2).
//! - `KerberosPackage`: KRB5 principal/realm/ticket/TGT/service-ticket structures,
//!   `AS-REQ`, `AS-REP`, `TGS-REQ`, `TGS-REP`, `AP-REQ` ASN.1 DER framing, ticket cache
//!   (`klist`, `kinit`, `kdestroy`), and PAC (Privilege Attribute Certificate) SID claims.
//! - `Msv1_0Package`: interactive, network, batch, and service SAM logon
//!   (`LsaApLogonUserEx2`), NT hash verification, logon sessions, and supplementary groups.
//! - `CredSsp`: `TSRequest` v6 ASN.1 DER framing, `TSCredentials`, `TSPasswordCreds`,
//!   and v6 `pubKeyAuth` binding hash.

use std::collections::BTreeMap;
use std::fmt;

// ============================================================================
// Common Error Type
// ============================================================================

/// Error returned by Kerberos, MSV1_0, and CredSSP operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    /// Malformed or truncated ASN.1 DER input.
    DerError(String),
    /// Unexpected ASN.1 tag encountered during decoding.
    UnexpectedTag { expected: u8, found: u8 },
    /// Cryptographic integrity or decryption failure.
    CryptoFailed(String),
    /// Principal or user account was not found.
    UnknownPrincipal(String),
    /// Password or NT hash verification failed.
    InvalidCredentials(String),
    /// Account is disabled.
    AccountDisabled(String),
    /// Account is locked out due to bad password attempts.
    AccountLockedOut(String),
    /// Ticket is expired or not yet valid.
    TicketExpired(String),
    /// Required ticket was not found in the ticket cache.
    NoTicket(String),
    /// PAC checksum or structure verification failed.
    InvalidPac(String),
    /// Protocol-level mismatch (version, nonce, realm, or binding hash).
    ProtocolError(String),
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DerError(m) => write!(f, "DER error: {m}"),
            Self::UnexpectedTag { expected, found } => {
                write!(f, "unexpected ASN.1 tag: expected 0x{expected:02X}, found 0x{found:02X}")
            }
            Self::CryptoFailed(m) => write!(f, "crypto error: {m}"),
            Self::UnknownPrincipal(m) => write!(f, "unknown principal: {m}"),
            Self::InvalidCredentials(m) => write!(f, "invalid credentials: {m}"),
            Self::AccountDisabled(m) => write!(f, "account disabled: {m}"),
            Self::AccountLockedOut(m) => write!(f, "account locked out: {m}"),
            Self::TicketExpired(m) => write!(f, "ticket expired: {m}"),
            Self::NoTicket(m) => write!(f, "no matching ticket: {m}"),
            Self::InvalidPac(m) => write!(f, "invalid PAC: {m}"),
            Self::ProtocolError(m) => write!(f, "protocol error: {m}"),
        }
    }
}

impl std::error::Error for AuthError {}

// ============================================================================
// Zero-Dependency Cryptographic Primitives (MD4, SHA-1, SHA-256, HMAC, PBKDF2)
// ============================================================================

/// Compute RFC 1320 MD4 digest (used for Windows NT password hashes).
pub fn md4(data: &[u8]) -> [u8; 16] {
    let mut a: u32 = 0x6745_2301;
    let mut b: u32 = 0xEFCD_AB89;
    let mut c: u32 = 0x98BA_DCFE;
    let mut d: u32 = 0x1032_5476;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let f = |x: u32, y: u32, z: u32| (x & y) | (!x & z);
    let g = |x: u32, y: u32, z: u32| (x & y) | (x & z) | (y & z);
    let h = |x: u32, y: u32, z: u32| x ^ y ^ z;

    for chunk in msg.chunks_exact(64) {
        let mut x = [0u32; 16];
        for i in 0..16 {
            x[i] = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }

        let (aa, bb, cc, dd) = (a, b, c, d);

        // Round 1
        for i in (0..16).step_by(4) {
            a = a.wrapping_add(f(b, c, d)).wrapping_add(x[i]).rotate_left(3);
            d = d.wrapping_add(f(a, b, c)).wrapping_add(x[i + 1]).rotate_left(7);
            c = c.wrapping_add(f(d, a, b)).wrapping_add(x[i + 2]).rotate_left(11);
            b = b.wrapping_add(f(c, d, a)).wrapping_add(x[i + 3]).rotate_left(19);
        }

        // Round 2
        for i in 0..4 {
            a = a
                .wrapping_add(g(b, c, d))
                .wrapping_add(x[i])
                .wrapping_add(0x5A82_7999)
                .rotate_left(3);
            d = d
                .wrapping_add(g(a, b, c))
                .wrapping_add(x[i + 4])
                .wrapping_add(0x5A82_7999)
                .rotate_left(5);
            c = c
                .wrapping_add(g(d, a, b))
                .wrapping_add(x[i + 8])
                .wrapping_add(0x5A82_7999)
                .rotate_left(9);
            b = b
                .wrapping_add(g(c, d, a))
                .wrapping_add(x[i + 12])
                .wrapping_add(0x5A82_7999)
                .rotate_left(13);
        }

        // Round 3
        const R3_ORDER: [usize; 4] = [0, 2, 1, 3];
        for &i in &R3_ORDER {
            a = a
                .wrapping_add(h(b, c, d))
                .wrapping_add(x[i])
                .wrapping_add(0x6ED9_EBA1)
                .rotate_left(3);
            d = d
                .wrapping_add(h(a, b, c))
                .wrapping_add(x[i + 8])
                .wrapping_add(0x6ED9_EBA1)
                .rotate_left(9);
            c = c
                .wrapping_add(h(d, a, b))
                .wrapping_add(x[i + 4])
                .wrapping_add(0x6ED9_EBA1)
                .rotate_left(11);
            b = b
                .wrapping_add(h(c, d, a))
                .wrapping_add(x[i + 12])
                .wrapping_add(0x6ED9_EBA1)
                .rotate_left(15);
        }

        a = a.wrapping_add(aa);
        b = b.wrapping_add(bb);
        c = c.wrapping_add(cc);
        d = d.wrapping_add(dd);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a.to_le_bytes());
    out[4..8].copy_from_slice(&b.to_le_bytes());
    out[8..12].copy_from_slice(&c.to_le_bytes());
    out[12..16].copy_from_slice(&d.to_le_bytes());
    out
}

/// Compute FIPS 180-4 SHA-1 digest.
pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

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
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A82_7999u32),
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

/// Compute FIPS 180-4 SHA-256 digest.
pub fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1,
        0x923f_82a4, 0xab1c_5ed5, 0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3,
        0x72be_5d74, 0x80de_b1fe, 0x9bdc_06a7, 0xc19b_f174, 0xe49b_69c1, 0xefbe_4786,
        0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f, 0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da,
        0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7, 0xc6e0_0bf3, 0xd5a7_9147,
        0x06ca_6351, 0x1429_2967, 0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc, 0x5338_0d13,
        0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85, 0xa2bf_e8a1, 0xa81a_664b,
        0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070,
        0x19a4_c116, 0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a,
        0x5b9c_ca4f, 0x682e_6ff3, 0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208,
        0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7, 0xc671_78f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09_e667, 0xbb67_ae85, 0x3c6e_f372, 0xa54f_f53a,
        0x510e_527f, 0x9b05_688c, 0x1f83_d9ab, 0x5be0_cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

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
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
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

/// Compute RFC 2104 HMAC-SHA256.
pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = Vec::with_capacity(64 + data.len());
    let mut opad = Vec::with_capacity(64 + 32);
    for &b in &k_block {
        ipad.push(b ^ 0x36);
        opad.push(b ^ 0x5C);
    }
    ipad.extend_from_slice(data);
    let inner = sha256(&ipad);
    opad.extend_from_slice(&inner);
    sha256(&opad)
}

/// Compute RFC 2898 PBKDF2-HMAC-SHA256.
pub fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32, out_len: usize) -> Vec<u8> {
    let rounds = iterations.max(1);
    let mut out = Vec::with_capacity(out_len);
    let mut block_idx: u32 = 1;
    while out.len() < out_len {
        let mut salt_block = Vec::with_capacity(salt.len() + 4);
        salt_block.extend_from_slice(salt);
        salt_block.extend_from_slice(&block_idx.to_be_bytes());
        let mut u = hmac_sha256(password, &salt_block);
        let mut t = u;
        for _ in 1..rounds {
            u = hmac_sha256(password, &u);
            for (dst, src) in t.iter_mut().zip(u.iter()) {
                *dst ^= *src;
            }
        }
        let take = (out_len - out.len()).min(32);
        out.extend_from_slice(&t[..take]);
        block_idx = block_idx.wrapping_add(1);
    }
    out
}

/// Constant-time byte slice equality comparison.
pub(crate) fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Authenticated symmetric seal (HMAC-SHA256 counter-mode stream + 16-byte MAC).
pub(crate) fn seal_authenticated(key: &[u8], domain: &[u8], plaintext: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(plaintext.len() + 16);
    let mut offset = 0usize;
    let mut counter: u32 = 0;
    while offset < plaintext.len() {
        let mut ctr_input = Vec::with_capacity(domain.len() + 4);
        ctr_input.extend_from_slice(domain);
        ctr_input.extend_from_slice(&counter.to_be_bytes());
        let pad = hmac_sha256(key, &ctr_input);
        let take = (plaintext.len() - offset).min(32);
        for i in 0..take {
            out.push(plaintext[offset + i] ^ pad[i]);
        }
        offset += take;
        counter = counter.wrapping_add(1);
    }
    let mut mac_input = Vec::with_capacity(domain.len() + out.len());
    mac_input.extend_from_slice(domain);
    mac_input.extend_from_slice(&out);
    let mac = hmac_sha256(key, &mac_input);
    out.extend_from_slice(&mac[..16]);
    out
}

/// Authenticated symmetric unseal matching [`seal_authenticated`].
pub(crate) fn unseal_authenticated(
    key: &[u8],
    domain: &[u8],
    ciphertext_with_mac: &[u8],
) -> Result<Vec<u8>, AuthError> {
    if ciphertext_with_mac.len() < 16 {
        return Err(AuthError::CryptoFailed("ciphertext shorter than MAC".into()));
    }
    let split = ciphertext_with_mac.len() - 16;
    let (ct, tag) = ciphertext_with_mac.split_at(split);
    let mut mac_input = Vec::with_capacity(domain.len() + ct.len());
    mac_input.extend_from_slice(domain);
    mac_input.extend_from_slice(ct);
    let expected = hmac_sha256(key, &mac_input);
    if !ct_eq(tag, &expected[..16]) {
        return Err(AuthError::CryptoFailed("HMAC verification failed".into()));
    }
    let mut plain = Vec::with_capacity(ct.len());
    let mut offset = 0usize;
    let mut counter: u32 = 0;
    while offset < ct.len() {
        let mut ctr_input = Vec::with_capacity(domain.len() + 4);
        ctr_input.extend_from_slice(domain);
        ctr_input.extend_from_slice(&counter.to_be_bytes());
        let pad = hmac_sha256(key, &ctr_input);
        let take = (ct.len() - offset).min(32);
        for i in 0..take {
            plain.push(ct[offset + i] ^ pad[i]);
        }
        offset += take;
        counter = counter.wrapping_add(1);
    }
    Ok(plain)
}

/// Compute Windows NT password hash: `MD4(UTF-16LE(password))`.
pub fn compute_nt_hash(password: &str) -> [u8; 16] {
    let mut utf16 = Vec::with_capacity(password.len() * 2);
    for unit in password.encode_utf16() {
        utf16.extend_from_slice(&unit.to_le_bytes());
    }
    md4(&utf16)
}

/// Encode a UTF-8 string as UTF-16LE bytes.
pub(crate) fn encode_utf16le(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 2);
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

/// Decode UTF-16LE bytes into a `String`.
pub(crate) fn decode_utf16le(bytes: &[u8]) -> Result<String, AuthError> {
    if bytes.len() % 2 != 0 {
        return Err(AuthError::DerError("odd UTF-16LE byte length".into()));
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16(&units).map_err(|_| AuthError::DerError("invalid UTF-16LE".into()))
}

// ============================================================================
// Minimal ASN.1 DER Codec (shared with wintrust_dpapi)
// ============================================================================

/// Common ASN.1 DER tags.
pub(crate) mod der_tag {
    pub const INTEGER: u8 = 0x02;
    pub const BIT_STRING: u8 = 0x03;
    pub const OCTET_STRING: u8 = 0x04;
    pub const NULL: u8 = 0x05;
    pub const OID: u8 = 0x06;
    pub const UTF8_STRING: u8 = 0x0C;
    pub const GENERALIZED_TIME: u8 = 0x18;
    pub const GENERAL_STRING: u8 = 0x1B;
    pub const SEQUENCE: u8 = 0x30;
    pub const SET: u8 = 0x31;

    /// Construct a context-specific constructed tag `[n]`.
    pub const fn ctx(n: u8) -> u8 {
        0xA0 | (n & 0x1F)
    }

    /// Construct an application constructed tag `[APPLICATION n]`.
    pub const fn app(n: u8) -> u8 {
        0x60 | (n & 0x1F)
    }
}

/// Encode a DER TLV (tag, length, value).
pub(crate) fn der_tlv(tag: u8, value: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + 5 + value.len());
    out.push(tag);
    der_push_len(&mut out, value.len());
    out.extend_from_slice(value);
    out
}

/// Push a DER length field onto `out`.
pub(crate) fn der_push_len(out: &mut Vec<u8>, len: usize) {
    if len < 128 {
        out.push(len as u8);
    } else if len <= 0xFF {
        out.push(0x81);
        out.push(len as u8);
    } else if len <= 0xFFFF {
        out.push(0x82);
        out.push((len >> 8) as u8);
        out.push((len & 0xFF) as u8);
    } else if len <= 0xFF_FFFF {
        out.push(0x83);
        out.push((len >> 16) as u8);
        out.push(((len >> 8) & 0xFF) as u8);
        out.push((len & 0xFF) as u8);
    } else {
        out.push(0x84);
        out.extend_from_slice(&(len as u32).to_be_bytes());
    }
}

/// Encode a signed 64-bit integer as DER `INTEGER`.
pub(crate) fn der_int(val: i64) -> Vec<u8> {
    let bytes = val.to_be_bytes();
    let mut start = 0;
    if val >= 0 {
        while start < 7 && bytes[start] == 0 && (bytes[start + 1] & 0x80) == 0 {
            start += 1;
        }
    } else {
        while start < 7 && bytes[start] == 0xFF && (bytes[start + 1] & 0x80) != 0 {
            start += 1;
        }
    }
    der_tlv(der_tag::INTEGER, &bytes[start..])
}

/// Encode a u32 as DER `BIT STRING` (32 bits, 0 unused bits, big-endian).
pub(crate) fn der_bit_string_u32(bits: u32) -> Vec<u8> {
    let mut val = [0u8; 5];
    val[0] = 0; // unused bits
    val[1..5].copy_from_slice(&bits.to_be_bytes());
    der_tlv(der_tag::BIT_STRING, &val)
}

/// Encode an `OCTET STRING`.
pub(crate) fn der_octet_string(data: &[u8]) -> Vec<u8> {
    der_tlv(der_tag::OCTET_STRING, data)
}

/// Encode a `GeneralString` (used by Kerberos 5).
pub(crate) fn der_general_string(s: &str) -> Vec<u8> {
    der_tlv(der_tag::GENERAL_STRING, s.as_bytes())
}

/// Encode a `GeneralizedTime` from Unix epoch seconds (`YYYYMMDDHHMMSSZ`).
pub(crate) fn der_generalized_time(epoch_secs: u64) -> Vec<u8> {
    let s = format_generalized_time(epoch_secs);
    der_tlv(der_tag::GENERALIZED_TIME, s.as_bytes())
}

/// Encode a dotted OID string (e.g. `"1.3.6.1.4.1.311.2.1.4"`) as DER `OID`.
pub(crate) fn der_oid(dotted: &str) -> Result<Vec<u8>, AuthError> {
    let parts: Result<Vec<u64>, _> = dotted.split('.').map(|p| p.parse::<u64>()).collect();
    let parts = parts.map_err(|_| AuthError::DerError(format!("invalid OID: {dotted}")))?;
    if parts.len() < 2 || parts[0] > 2 || (parts[0] < 2 && parts[1] >= 40) {
        return Err(AuthError::DerError(format!("invalid OID arcs: {dotted}")));
    }
    let mut body = Vec::new();
    body.push((parts[0] * 40 + parts[1]) as u8);
    for &arc in &parts[2..] {
        let mut buf = [0u8; 10];
        let mut n = 0usize;
        let mut v = arc;
        buf[0] = (v & 0x7F) as u8;
        n += 1;
        v >>= 7;
        while v > 0 {
            buf[n] = ((v & 0x7F) as u8) | 0x80;
            n += 1;
            v >>= 7;
        }
        for i in (0..n).rev() {
            body.push(buf[i]);
        }
    }
    Ok(der_tlv(der_tag::OID, &body))
}

/// Decode a DER `OID` value slice (excluding tag and length) into dotted notation.
pub(crate) fn decode_oid_value(bytes: &[u8]) -> Result<String, AuthError> {
    if bytes.is_empty() {
        return Err(AuthError::DerError("empty OID".into()));
    }
    let first = bytes[0] as u64;
    let (a0, a1) = if first < 40 {
        (0, first)
    } else if first < 80 {
        (1, first - 40)
    } else {
        (2, first - 80)
    };
    let mut out = format!("{a0}.{a1}");
    let mut idx = 1usize;
    while idx < bytes.len() {
        let mut val: u64 = 0;
        let mut cont = true;
        let mut count = 0;
        while cont {
            if idx >= bytes.len() || count > 9 {
                return Err(AuthError::DerError("truncated or overflowing OID arc".into()));
            }
            let b = bytes[idx];
            idx += 1;
            val = (val << 7) | ((b & 0x7F) as u64);
            cont = (b & 0x80) != 0;
            count += 1;
        }
        out.push('.');
        out.push_str(&val.to_string());
    }
    Ok(out)
}

/// Wrap encoded child elements into a DER `SEQUENCE`.
pub(crate) fn der_seq(children: &[Vec<u8>]) -> Vec<u8> {
    let total: usize = children.iter().map(Vec::len).sum();
    let mut body = Vec::with_capacity(total);
    for c in children {
        body.extend_from_slice(c);
    }
    der_tlv(der_tag::SEQUENCE, &body)
}

/// Wrap encoded child elements into a DER `SET`.
pub(crate) fn der_set(children: &[Vec<u8>]) -> Vec<u8> {
    let total: usize = children.iter().map(Vec::len).sum();
    let mut body = Vec::with_capacity(total);
    for c in children {
        body.extend_from_slice(c);
    }
    der_tlv(der_tag::SET, &body)
}

/// Wrap a DER element in an explicit context tag `[n]`.
pub(crate) fn der_ctx(n: u8, inner: &[u8]) -> Vec<u8> {
    der_tlv(der_tag::ctx(n), inner)
}

/// Wrap a DER element in an application tag `[APPLICATION n]`.
pub(crate) fn der_app(n: u8, inner: &[u8]) -> Vec<u8> {
    der_tlv(der_tag::app(n), inner)
}

/// Zero-copy ASN.1 DER cursor.
#[derive(Debug, Clone)]
pub(crate) struct DerReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> DerReader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    pub fn is_empty(&self) -> bool {
        self.pos >= self.data.len()
    }

    pub fn peek_tag(&self) -> Option<u8> {
        self.data.get(self.pos).copied()
    }

    pub fn read_tlv(&mut self) -> Result<(u8, &'a [u8]), AuthError> {
        if self.pos >= self.data.len() {
            return Err(AuthError::DerError("unexpected EOF reading tag".into()));
        }
        let tag = self.data[self.pos];
        self.pos += 1;
        if self.pos >= self.data.len() {
            return Err(AuthError::DerError("unexpected EOF reading length".into()));
        }
        let len_byte = self.data[self.pos];
        self.pos += 1;
        let len = if len_byte < 128 {
            len_byte as usize
        } else {
            let num_octets = (len_byte & 0x7F) as usize;
            if num_octets == 0 || num_octets > 4 || self.pos + num_octets > self.data.len() {
                return Err(AuthError::DerError("invalid DER length".into()));
            }
            let mut l = 0usize;
            for _ in 0..num_octets {
                l = (l << 8) | (self.data[self.pos] as usize);
                self.pos += 1;
            }
            l
        };
        if self.pos + len > self.data.len() {
            return Err(AuthError::DerError("DER value exceeds buffer".into()));
        }
        let val = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Ok((tag, val))
    }

    pub fn expect_tag(&mut self, expected: u8) -> Result<&'a [u8], AuthError> {
        let (tag, val) = self.read_tlv()?;
        if tag != expected {
            return Err(AuthError::UnexpectedTag { expected, found: tag });
        }
        Ok(val)
    }

    pub fn read_seq(&mut self) -> Result<DerReader<'a>, AuthError> {
        let val = self.expect_tag(der_tag::SEQUENCE)?;
        Ok(DerReader::new(val))
    }

    pub fn read_ctx(&mut self, n: u8) -> Result<DerReader<'a>, AuthError> {
        let val = self.expect_tag(der_tag::ctx(n))?;
        Ok(DerReader::new(val))
    }

    pub fn try_read_ctx(&mut self, n: u8) -> Result<Option<DerReader<'a>>, AuthError> {
        if self.peek_tag() == Some(der_tag::ctx(n)) {
            Ok(Some(self.read_ctx(n)?))
        } else {
            Ok(None)
        }
    }

    pub fn read_app(&mut self, n: u8) -> Result<DerReader<'a>, AuthError> {
        let val = self.expect_tag(der_tag::app(n))?;
        Ok(DerReader::new(val))
    }

    pub fn read_int(&mut self) -> Result<i64, AuthError> {
        let val = self.expect_tag(der_tag::INTEGER)?;
        if val.is_empty() || val.len() > 8 {
            return Err(AuthError::DerError("integer out of i64 range".into()));
        }
        let sign_ext = if (val[0] & 0x80) != 0 { 0xFF } else { 0x00 };
        let mut buf = [sign_ext; 8];
        buf[8 - val.len()..].copy_from_slice(val);
        Ok(i64::from_be_bytes(buf))
    }

    pub fn read_octet_string(&mut self) -> Result<&'a [u8], AuthError> {
        self.expect_tag(der_tag::OCTET_STRING)
    }

    pub fn read_bit_string_u32(&mut self) -> Result<u32, AuthError> {
        let val = self.expect_tag(der_tag::BIT_STRING)?;
        if val.len() < 5 || val[0] != 0 {
            return Err(AuthError::DerError("invalid 32-bit BIT STRING".into()));
        }
        Ok(u32::from_be_bytes([val[1], val[2], val[3], val[4]]))
    }

    pub fn read_general_string(&mut self) -> Result<String, AuthError> {
        let val = self.expect_tag(der_tag::GENERAL_STRING)?;
        String::from_utf8(val.to_vec())
            .map_err(|_| AuthError::DerError("invalid UTF-8 in GeneralString".into()))
    }

    pub fn read_generalized_time(&mut self) -> Result<u64, AuthError> {
        let val = self.expect_tag(der_tag::GENERALIZED_TIME)?;
        let s = std::str::from_utf8(val)
            .map_err(|_| AuthError::DerError("invalid GeneralizedTime".into()))?;
        parse_generalized_time(s)
    }

    pub fn read_oid(&mut self) -> Result<String, AuthError> {
        let val = self.expect_tag(der_tag::OID)?;
        decode_oid_value(val)
    }
}

/// Convert Unix epoch seconds to `YYYYMMDDHHMMSSZ` GeneralizedTime.
fn format_generalized_time(epoch_secs: u64) -> String {
    let days = (epoch_secs / 86_400) as i64;
    let rem = epoch_secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    // Howard Hinnant civil-from-days algorithm.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}{m:02}{d:02}{hour:02}{min:02}{sec:02}Z")
}

/// Parse `YYYYMMDDHHMMSSZ` GeneralizedTime back into Unix epoch seconds.
fn parse_generalized_time(s: &str) -> Result<u64, AuthError> {
    if s.len() != 15 || !s.ends_with('Z') {
        return Err(AuthError::DerError(format!("invalid GeneralizedTime: {s}")));
    }
    let year: i64 = s[0..4].parse().map_err(|_| AuthError::DerError("bad year".into()))?;
    let month: u64 = s[4..6].parse().map_err(|_| AuthError::DerError("bad month".into()))?;
    let day: u64 = s[6..8].parse().map_err(|_| AuthError::DerError("bad day".into()))?;
    let hour: u64 = s[8..10].parse().map_err(|_| AuthError::DerError("bad hour".into()))?;
    let min: u64 = s[10..12].parse().map_err(|_| AuthError::DerError("bad min".into()))?;
    let sec: u64 = s[12..14].parse().map_err(|_| AuthError::DerError("bad sec".into()))?;

    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + (doe as i64) - 719_468;
    if days < 0 {
        return Err(AuthError::DerError("GeneralizedTime before 1970".into()));
    }
    Ok((days as u64) * 86_400 + hour * 3600 + min * 60 + sec)
}

// ============================================================================
// Part 1: Kerberos 5 (`kerberos.dll`)
// ============================================================================

/// Kerberos 5 protocol version number (RFC 4120).
pub const KRB5_PVNO: u32 = 5;

/// Pre-authentication data type: `PA-TGS-REQ` (RFC 4120).
pub const PA_TGS_REQ: i32 = 1;
/// Pre-authentication data type: `PA-ENC-TIMESTAMP` (RFC 4120).
pub const PA_ENC_TIMESTAMP: i32 = 2;
/// Pre-authentication data type: `PA-PAC-REQUEST` (MS-KILE).
pub const PA_PAC_REQUEST: i32 = 128;

/// Kerberos ticket flags (RFC 4120 Section 5.3).
pub mod ticket_flags {
    pub const FORWARDABLE: u32 = 1 << 30;
    pub const FORWARDED: u32 = 1 << 29;
    pub const PROXIABLE: u32 = 1 << 28;
    pub const RENEWABLE: u32 = 1 << 23;
    pub const INITIAL: u32 = 1 << 22;
    pub const PRE_AUTHENT: u32 = 1 << 21;
    pub const OK_AS_DELEGATE: u32 = 1 << 18;
}

/// Kerberos 5 message types.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum KrbMsgType {
    AsReq = 10,
    AsRep = 11,
    TgsReq = 12,
    TgsRep = 13,
    ApReq = 14,
    ApRep = 15,
    KrbError = 30,
}

/// Kerberos principal name type (RFC 4120 Section 6.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum PrincipalNameType {
    NtUnknown = 0,
    NtPrincipal = 1,
    NtSrvInst = 2,
    NtSrvHst = 3,
    NtEnterprise = 10,
}

impl PrincipalNameType {
    fn from_i32(v: i32) -> Self {
        match v {
            1 => Self::NtPrincipal,
            2 => Self::NtSrvInst,
            3 => Self::NtSrvHst,
            10 => Self::NtEnterprise,
            _ => Self::NtUnknown,
        }
    }
}

/// Kerberos encryption types (RFC 3961 / RFC 3962 / RFC 4757).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum EncryptionType {
    Aes128CtsHmacSha1 = 17,
    Aes256CtsHmacSha1 = 18,
    Rc4Hmac = 23,
}

impl EncryptionType {
    fn from_i32(v: i32) -> Result<Self, AuthError> {
        match v {
            17 => Ok(Self::Aes128CtsHmacSha1),
            18 => Ok(Self::Aes256CtsHmacSha1),
            23 => Ok(Self::Rc4Hmac),
            _ => Err(AuthError::ProtocolError(format!("unsupported etype {v}"))),
        }
    }
}

/// Kerberos `PrincipalName` (RFC 4120 Section 5.2.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrincipalName {
    pub name_type: PrincipalNameType,
    pub name_string: Vec<String>,
}

impl PrincipalName {
    pub fn user(name: &str) -> Self {
        Self {
            name_type: PrincipalNameType::NtPrincipal,
            name_string: vec![name.to_string()],
        }
    }

    pub fn service(service: &str, host_or_realm: &str) -> Self {
        Self {
            name_type: PrincipalNameType::NtSrvInst,
            name_string: vec![service.to_string(), host_or_realm.to_string()],
        }
    }

    pub fn parse_spn(spn: &str) -> Self {
        if let Some((svc, host)) = spn.split_once('/') {
            Self::service(svc, host)
        } else {
            Self::user(spn)
        }
    }

    pub fn to_string_repr(&self) -> String {
        self.name_string.join("/")
    }

    pub fn encode_der(&self) -> Vec<u8> {
        let names: Vec<Vec<u8>> = self
            .name_string
            .iter()
            .map(|s| der_general_string(s))
            .collect();
        der_seq(&[
            der_ctx(0, &der_int(self.name_type as i64)),
            der_ctx(1, &der_seq(&names)),
        ])
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let nt = seq.read_ctx(0)?.read_int()? as i32;
        let mut name_seq = seq.read_ctx(1)?.read_seq()?;
        let mut name_string = Vec::new();
        while !name_seq.is_empty() {
            name_string.push(name_seq.read_general_string()?);
        }
        Ok(Self {
            name_type: PrincipalNameType::from_i32(nt),
            name_string,
        })
    }
}

/// Kerberos `EncryptionKey` (RFC 4120 Section 5.2.9).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptionKey {
    pub keytype: EncryptionType,
    pub keyvalue: Vec<u8>,
}

impl EncryptionKey {
    /// Derive a key from password, realm, and principal name.
    pub fn from_password(etype: EncryptionType, password: &str, realm: &str, principal: &str) -> Self {
        match etype {
            EncryptionType::Rc4Hmac => Self {
                keytype: etype,
                keyvalue: compute_nt_hash(password).to_vec(),
            },
            EncryptionType::Aes128CtsHmacSha1 => {
                let salt = format!("{realm}{principal}");
                Self {
                    keytype: etype,
                    keyvalue: pbkdf2_hmac_sha256(password.as_bytes(), salt.as_bytes(), 64, 16),
                }
            }
            EncryptionType::Aes256CtsHmacSha1 => {
                let salt = format!("{realm}{principal}");
                Self {
                    keytype: etype,
                    keyvalue: pbkdf2_hmac_sha256(password.as_bytes(), salt.as_bytes(), 64, 32),
                }
            }
        }
    }

    pub fn encode_der(&self) -> Vec<u8> {
        der_seq(&[
            der_ctx(0, &der_int(self.keytype as i64)),
            der_ctx(1, &der_octet_string(&self.keyvalue)),
        ])
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let kt = EncryptionType::from_i32(seq.read_ctx(0)?.read_int()? as i32)?;
        let kv = seq.read_ctx(1)?.read_octet_string()?.to_vec();
        Ok(Self { keytype: kt, keyvalue: kv })
    }
}

/// Kerberos `EncryptedData` (RFC 4120 Section 5.2.9).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptedData {
    pub etype: EncryptionType,
    pub kvno: Option<u32>,
    pub cipher: Vec<u8>,
}

impl EncryptedData {
    pub fn seal(key: &EncryptionKey, usage: u32, kvno: Option<u32>, plaintext: &[u8]) -> Self {
        let domain = format!("KRB5-USAGE-{usage}-ETYPE-{}", key.keytype as i32);
        let cipher = seal_authenticated(&key.keyvalue, domain.as_bytes(), plaintext);
        Self { etype: key.keytype, kvno, cipher }
    }

    pub fn unseal(&self, key: &EncryptionKey, usage: u32) -> Result<Vec<u8>, AuthError> {
        if self.etype != key.keytype {
            return Err(AuthError::CryptoFailed(format!(
                "etype mismatch: data {:?} vs key {:?}",
                self.etype, key.keytype
            )));
        }
        let domain = format!("KRB5-USAGE-{usage}-ETYPE-{}", key.keytype as i32);
        unseal_authenticated(&key.keyvalue, domain.as_bytes(), &self.cipher)
    }

    pub fn encode_der(&self) -> Vec<u8> {
        let mut fields = vec![der_ctx(0, &der_int(self.etype as i64))];
        if let Some(k) = self.kvno {
            fields.push(der_ctx(1, &der_int(k as i64)));
        }
        fields.push(der_ctx(2, &der_octet_string(&self.cipher)));
        der_seq(&fields)
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let etype = EncryptionType::from_i32(seq.read_ctx(0)?.read_int()? as i32)?;
        let kvno = if let Some(mut c1) = seq.try_read_ctx(1)? {
            Some(c1.read_int()? as u32)
        } else {
            None
        };
        let cipher = seq.read_ctx(2)?.read_octet_string()?.to_vec();
        Ok(Self { etype, kvno, cipher })
    }
}

/// Windows Security Identifier (SID), used in PAC claims and MSV1_0 logon sessions.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct SecurityId {
    pub revision: u8,
    pub identifier_authority: [u8; 6],
    pub sub_authorities: Vec<u32>,
}

impl SecurityId {
    /// Construct a SID from authority value (lower 48 bits) and sub-authorities.
    pub fn new(authority: u64, sub_authorities: Vec<u32>) -> Self {
        let b = authority.to_be_bytes();
        let mut auth = [0u8; 6];
        auth.copy_from_slice(&b[2..8]);
        Self {
            revision: 1,
            identifier_authority: auth,
            sub_authorities,
        }
    }

    /// Append a relative identifier (RID) to a domain SID.
    pub fn with_rid(&self, rid: u32) -> Self {
        let mut subs = self.sub_authorities.clone();
        subs.push(rid);
        Self {
            revision: self.revision,
            identifier_authority: self.identifier_authority,
            sub_authorities: subs,
        }
    }

    /// Parse standard string form `S-1-5-21-...`.
    pub fn parse(s: &str) -> Result<Self, AuthError> {
        let parts: Vec<&str> = s.split('-').collect();
        if parts.len() < 3 || parts[0] != "S" {
            return Err(AuthError::InvalidPac(format!("invalid SID: {s}")));
        }
        let rev: u8 = parts[1]
            .parse()
            .map_err(|_| AuthError::InvalidPac(format!("invalid SID revision: {s}")))?;
        let auth: u64 = parts[2]
            .parse()
            .map_err(|_| AuthError::InvalidPac(format!("invalid SID authority: {s}")))?;
        let mut subs = Vec::with_capacity(parts.len() - 3);
        for p in &parts[3..] {
            let sub: u32 = p
                .parse()
                .map_err(|_| AuthError::InvalidPac(format!("invalid SID sub-authority: {s}")))?;
            subs.push(sub);
        }
        let mut sid = Self::new(auth, subs);
        sid.revision = rev;
        Ok(sid)
    }

    /// Render as `S-1-5-...`.
    pub fn to_string_repr(&self) -> String {
        let mut auth_bytes = [0u8; 8];
        auth_bytes[2..8].copy_from_slice(&self.identifier_authority);
        let auth = u64::from_be_bytes(auth_bytes);
        let mut out = format!("S-{}-{auth}", self.revision);
        for sub in &self.sub_authorities {
            out.push('-');
            out.push_str(&sub.to_string());
        }
        out
    }

    /// Serialize to binary Windows SID layout.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + self.sub_authorities.len() * 4);
        out.push(self.revision);
        out.push(self.sub_authorities.len() as u8);
        out.extend_from_slice(&self.identifier_authority);
        for &sub in &self.sub_authorities {
            out.extend_from_slice(&sub.to_le_bytes());
        }
        out
    }

    /// Parse binary Windows SID layout.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, AuthError> {
        if bytes.len() < 8 {
            return Err(AuthError::InvalidPac("truncated SID".into()));
        }
        let revision = bytes[0];
        let count = bytes[1] as usize;
        if bytes.len() < 8 + count * 4 {
            return Err(AuthError::InvalidPac("truncated SID sub-authorities".into()));
        }
        let mut auth = [0u8; 6];
        auth.copy_from_slice(&bytes[2..8]);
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
            identifier_authority: auth,
            sub_authorities: subs,
        })
    }
}

/// Group membership entry inside a Kerberos PAC (MS-PAC `GROUP_MEMBERSHIP`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PacGroupMembership {
    pub rid: u32,
    pub attributes: u32,
}

/// PAC Logon Information (`KERB_VALIDATION_INFO`, MS-PAC Section 2.5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PacLogonInfo {
    pub logon_time: u64,
    pub effective_name: String,
    pub full_name: String,
    pub user_id: u32,
    pub primary_group_id: u32,
    pub domain_name: String,
    pub domain_sid: SecurityId,
    pub group_ids: Vec<PacGroupMembership>,
    pub extra_sids: Vec<(SecurityId, u32)>,
}

/// Microsoft Kerberos Privilege Attribute Certificate (MS-PAC).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PacData {
    pub logon_info: PacLogonInfo,
    pub client_name: String,
    pub auth_time: u64,
    pub upn: Option<String>,
    pub dns_domain: Option<String>,
    pub server_checksum: [u8; 32],
    pub kdc_checksum: [u8; 32],
}

impl PacData {
    /// Canonical payload bytes covered by the PAC server checksum.
    fn canonical_body(&self) -> Vec<u8> {
        let mut fields = vec![
            der_int(self.logon_info.logon_time as i64),
            der_general_string(&self.logon_info.effective_name),
            der_general_string(&self.logon_info.full_name),
            der_int(self.logon_info.user_id as i64),
            der_int(self.logon_info.primary_group_id as i64),
            der_general_string(&self.logon_info.domain_name),
            der_octet_string(&self.logon_info.domain_sid.to_bytes()),
            der_seq(
                &self
                    .logon_info
                    .group_ids
                    .iter()
                    .map(|g| der_seq(&[der_int(g.rid as i64), der_int(g.attributes as i64)]))
                    .collect::<Vec<_>>(),
            ),
            der_seq(
                &self
                    .logon_info
                    .extra_sids
                    .iter()
                    .map(|(s, a)| der_seq(&[der_octet_string(&s.to_bytes()), der_int(*a as i64)]))
                    .collect::<Vec<_>>(),
            ),
            der_general_string(&self.client_name),
            der_int(self.auth_time as i64),
        ];
        if let Some(ref upn) = self.upn {
            fields.push(der_ctx(0, &der_general_string(upn)));
        }
        if let Some(ref dns) = self.dns_domain {
            fields.push(der_ctx(1, &der_general_string(dns)));
        }
        der_seq(&fields)
    }

    /// Compute and attach PAC server and KDC HMAC-SHA256 checksums.
    pub fn sign(&mut self, server_key: &[u8], kdc_key: &[u8]) {
        let body = self.canonical_body();
        self.server_checksum = hmac_sha256(server_key, &body);
        self.kdc_checksum = hmac_sha256(kdc_key, &self.server_checksum);
    }

    /// Verify PAC server checksum and optional KDC checksum.
    pub fn verify(&self, server_key: &[u8], kdc_key: Option<&[u8]>) -> Result<(), AuthError> {
        let body = self.canonical_body();
        let expected_srv = hmac_sha256(server_key, &body);
        if !ct_eq(&self.server_checksum, &expected_srv) {
            return Err(AuthError::InvalidPac("PAC server checksum mismatch".into()));
        }
        if let Some(kk) = kdc_key {
            let expected_kdc = hmac_sha256(kk, &self.server_checksum);
            if !ct_eq(&self.kdc_checksum, &expected_kdc) {
                return Err(AuthError::InvalidPac("PAC KDC checksum mismatch".into()));
            }
        }
        Ok(())
    }

    /// Collect every SID claim granted by this PAC (user SID, domain groups, extra SIDs).
    pub fn all_sids(&self) -> Vec<SecurityId> {
        let mut sids = Vec::new();
        sids.push(self.logon_info.domain_sid.with_rid(self.logon_info.user_id));
        sids.push(self.logon_info.domain_sid.with_rid(self.logon_info.primary_group_id));
        for g in &self.logon_info.group_ids {
            let sid = self.logon_info.domain_sid.with_rid(g.rid);
            if !sids.contains(&sid) {
                sids.push(sid);
            }
        }
        for (extra, _) in &self.logon_info.extra_sids {
            if !sids.contains(extra) {
                sids.push(extra.clone());
            }
        }
        sids
    }

    /// Encode PAC as DER (embedded inside `EncTicketPart` authorization data).
    pub fn encode_der(&self) -> Vec<u8> {
        der_seq(&[
            self.canonical_body(),
            der_octet_string(&self.server_checksum),
            der_octet_string(&self.kdc_checksum),
        ])
    }

    /// Decode PAC from DER.
    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut outer = r.read_seq()?;
        let mut body = outer.read_seq()?;
        let logon_time = body.read_int()? as u64;
        let effective_name = body.read_general_string()?;
        let full_name = body.read_general_string()?;
        let user_id = body.read_int()? as u32;
        let primary_group_id = body.read_int()? as u32;
        let domain_name = body.read_general_string()?;
        let domain_sid = SecurityId::from_bytes(body.read_octet_string()?)?;

        let mut grp_seq = body.read_seq()?;
        let mut group_ids = Vec::new();
        while !grp_seq.is_empty() {
            let mut g = grp_seq.read_seq()?;
            let rid = g.read_int()? as u32;
            let attributes = g.read_int()? as u32;
            group_ids.push(PacGroupMembership { rid, attributes });
        }

        let mut extra_seq = body.read_seq()?;
        let mut extra_sids = Vec::new();
        while !extra_seq.is_empty() {
            let mut e = extra_seq.read_seq()?;
            let sid = SecurityId::from_bytes(e.read_octet_string()?)?;
            let attr = e.read_int()? as u32;
            extra_sids.push((sid, attr));
        }

        let client_name = body.read_general_string()?;
        let auth_time = body.read_int()? as u64;
        let upn = if let Some(mut c0) = body.try_read_ctx(0)? {
            Some(c0.read_general_string()?)
        } else {
            None
        };
        let dns_domain = if let Some(mut c1) = body.try_read_ctx(1)? {
            Some(c1.read_general_string()?)
        } else {
            None
        };

        let srv_bytes = outer.read_octet_string()?;
        let kdc_bytes = outer.read_octet_string()?;
        if srv_bytes.len() != 32 || kdc_bytes.len() != 32 {
            return Err(AuthError::InvalidPac("invalid PAC checksum length".into()));
        }
        let mut server_checksum = [0u8; 32];
        let mut kdc_checksum = [0u8; 32];
        server_checksum.copy_from_slice(srv_bytes);
        kdc_checksum.copy_from_slice(kdc_bytes);

        Ok(Self {
            logon_info: PacLogonInfo {
                logon_time,
                effective_name,
                full_name,
                user_id,
                primary_group_id,
                domain_name,
                domain_sid,
                group_ids,
                extra_sids,
            },
            client_name,
            auth_time,
            upn,
            dns_domain,
            server_checksum,
            kdc_checksum,
        })
    }
}

/// Kerberos `Ticket` (`[APPLICATION 1]`, RFC 4120 Section 5.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ticket {
    pub tkt_vno: u32,
    pub realm: String,
    pub sname: PrincipalName,
    pub enc_part: EncryptedData,
}

impl Ticket {
    pub fn encode_der(&self) -> Vec<u8> {
        let seq = der_seq(&[
            der_ctx(0, &der_int(self.tkt_vno as i64)),
            der_ctx(1, &der_general_string(&self.realm)),
            der_ctx(2, &self.sname.encode_der()),
            der_ctx(3, &self.enc_part.encode_der()),
        ]);
        der_app(1, &seq)
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut app = r.read_app(1)?;
        let mut seq = app.read_seq()?;
        let tkt_vno = seq.read_ctx(0)?.read_int()? as u32;
        let realm = seq.read_ctx(1)?.read_general_string()?;
        let sname_val = seq.expect_tag(der_tag::ctx(2))?;
        let sname = PrincipalName::decode_der(sname_val)?;
        let enc_val = seq.expect_tag(der_tag::ctx(3))?;
        let enc_part = EncryptedData::decode_der(enc_val)?;
        Ok(Self { tkt_vno, realm, sname, enc_part })
    }
}

/// Decrypted `EncTicketPart` (`[APPLICATION 3]`, RFC 4120 Section 5.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncTicketPart {
    pub flags: u32,
    pub key: EncryptionKey,
    pub crealm: String,
    pub cname: PrincipalName,
    pub authtime: u64,
    pub starttime: u64,
    pub endtime: u64,
    pub renew_till: u64,
    pub pac: Option<PacData>,
}

impl EncTicketPart {
    pub fn encode_der(&self) -> Vec<u8> {
        let mut fields = vec![
            der_ctx(0, &der_bit_string_u32(self.flags)),
            der_ctx(1, &self.key.encode_der()),
            der_ctx(2, &der_general_string(&self.crealm)),
            der_ctx(3, &self.cname.encode_der()),
            der_ctx(5, &der_generalized_time(self.authtime)),
            der_ctx(6, &der_generalized_time(self.starttime)),
            der_ctx(7, &der_generalized_time(self.endtime)),
            der_ctx(8, &der_generalized_time(self.renew_till)),
        ];
        if let Some(ref pac) = self.pac {
            // AuthorizationData: AD-WIN2K-PAC (type 128)
            let ad_entry = der_seq(&[
                der_ctx(0, &der_int(128)),
                der_ctx(1, &der_octet_string(&pac.encode_der())),
            ]);
            fields.push(der_ctx(10, &der_seq(&[ad_entry])));
        }
        der_app(3, &der_seq(&fields))
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut app = r.read_app(3)?;
        let mut seq = app.read_seq()?;
        let flags = seq.read_ctx(0)?.read_bit_string_u32()?;
        let key_bytes = seq.expect_tag(der_tag::ctx(1))?;
        let key = EncryptionKey::decode_der(key_bytes)?;
        let crealm = seq.read_ctx(2)?.read_general_string()?;
        let cname_bytes = seq.expect_tag(der_tag::ctx(3))?;
        let cname = PrincipalName::decode_der(cname_bytes)?;
        let authtime = seq.read_ctx(5)?.read_generalized_time()?;
        let starttime = seq.read_ctx(6)?.read_generalized_time()?;
        let endtime = seq.read_ctx(7)?.read_generalized_time()?;
        let renew_till = seq.read_ctx(8)?.read_generalized_time()?;
        let mut pac = None;
        if let Some(mut c10) = seq.try_read_ctx(10)? {
            let mut ad_list = c10.read_seq()?;
            while !ad_list.is_empty() {
                let mut ad = ad_list.read_seq()?;
                let ad_type = ad.read_ctx(0)?.read_int()?;
                let ad_data = ad.read_ctx(1)?.read_octet_string()?;
                if ad_type == 128 {
                    pac = Some(PacData::decode_der(ad_data)?);
                }
            }
        }
        Ok(Self {
            flags,
            key,
            crealm,
            cname,
            authtime,
            starttime,
            endtime,
            renew_till,
            pac,
        })
    }
}

/// Kerberos `PA-DATA` (RFC 4120 Section 5.2.7).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaData {
    pub padata_type: i32,
    pub padata_value: Vec<u8>,
}

impl PaData {
    pub fn encode_der(&self) -> Vec<u8> {
        der_seq(&[
            der_ctx(1, &der_int(self.padata_type as i64)),
            der_ctx(2, &der_octet_string(&self.padata_value)),
        ])
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let padata_type = seq.read_ctx(1)?.read_int()? as i32;
        let padata_value = seq.read_ctx(2)?.read_octet_string()?.to_vec();
        Ok(Self { padata_type, padata_value })
    }
}

/// Kerberos `KDC-REQ-BODY` (RFC 4120 Section 5.4.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KdcReqBody {
    pub kdc_options: u32,
    pub cname: Option<PrincipalName>,
    pub realm: String,
    pub sname: Option<PrincipalName>,
    pub till: u64,
    pub rtime: Option<u64>,
    pub nonce: u32,
    pub etype: Vec<EncryptionType>,
}

impl KdcReqBody {
    pub fn encode_der(&self) -> Vec<u8> {
        let mut fields = vec![der_ctx(0, &der_bit_string_u32(self.kdc_options))];
        if let Some(ref cname) = self.cname {
            fields.push(der_ctx(1, &cname.encode_der()));
        }
        fields.push(der_ctx(2, &der_general_string(&self.realm)));
        if let Some(ref sname) = self.sname {
            fields.push(der_ctx(3, &sname.encode_der()));
        }
        fields.push(der_ctx(5, &der_generalized_time(self.till)));
        if let Some(rtime) = self.rtime {
            fields.push(der_ctx(6, &der_generalized_time(rtime)));
        }
        fields.push(der_ctx(7, &der_int(self.nonce as i64)));
        let etypes: Vec<Vec<u8>> = self.etype.iter().map(|e| der_int(*e as i64)).collect();
        fields.push(der_ctx(8, &der_seq(&etypes)));
        der_seq(&fields)
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let kdc_options = seq.read_ctx(0)?.read_bit_string_u32()?;
        let cname = if seq.peek_tag() == Some(der_tag::ctx(1)) {
            let b = seq.expect_tag(der_tag::ctx(1))?;
            Some(PrincipalName::decode_der(b)?)
        } else {
            None
        };
        let realm = seq.read_ctx(2)?.read_general_string()?;
        let sname = if seq.peek_tag() == Some(der_tag::ctx(3)) {
            let b = seq.expect_tag(der_tag::ctx(3))?;
            Some(PrincipalName::decode_der(b)?)
        } else {
            None
        };
        let till = seq.read_ctx(5)?.read_generalized_time()?;
        let rtime = if let Some(mut c6) = seq.try_read_ctx(6)? {
            Some(c6.read_generalized_time()?)
        } else {
            None
        };
        let nonce = seq.read_ctx(7)?.read_int()? as u32;
        let mut et_seq = seq.read_ctx(8)?.read_seq()?;
        let mut etype = Vec::new();
        while !et_seq.is_empty() {
            etype.push(EncryptionType::from_i32(et_seq.read_int()? as i32)?);
        }
        Ok(Self { kdc_options, cname, realm, sname, till, rtime, nonce, etype })
    }
}

/// Kerberos `AS-REQ` (`[APPLICATION 10]`) and `TGS-REQ` (`[APPLICATION 12]`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KdcReq {
    pub pvno: u32,
    pub msg_type: KrbMsgType,
    pub padata: Vec<PaData>,
    pub req_body: KdcReqBody,
}

impl KdcReq {
    pub fn encode_der(&self) -> Vec<u8> {
        let app_tag = match self.msg_type {
            KrbMsgType::AsReq => 10,
            KrbMsgType::TgsReq => 12,
            _ => 10,
        };
        let mut fields = vec![
            der_ctx(1, &der_int(self.pvno as i64)),
            der_ctx(2, &der_int(self.msg_type as i64)),
        ];
        if !self.padata.is_empty() {
            let pa_list: Vec<Vec<u8>> = self.padata.iter().map(PaData::encode_der).collect();
            fields.push(der_ctx(3, &der_seq(&pa_list)));
        }
        fields.push(der_ctx(4, &self.req_body.encode_der()));
        der_app(app_tag, &der_seq(&fields))
    }

    pub fn decode_der(data: &[u8], expected_type: KrbMsgType) -> Result<Self, AuthError> {
        let app_tag = match expected_type {
            KrbMsgType::AsReq => 10,
            KrbMsgType::TgsReq => 12,
            _ => return Err(AuthError::ProtocolError("expected AsReq or TgsReq".into())),
        };
        let mut r = DerReader::new(data);
        let mut app = r.read_app(app_tag)?;
        let mut seq = app.read_seq()?;
        let pvno = seq.read_ctx(1)?.read_int()? as u32;
        let mt = seq.read_ctx(2)?.read_int()? as u8;
        if pvno != KRB5_PVNO || mt != expected_type as u8 {
            return Err(AuthError::ProtocolError("KDC-REQ version or msg_type mismatch".into()));
        }
        let mut padata = Vec::new();
        if let Some(mut c3) = seq.try_read_ctx(3)? {
            let mut pa_seq = c3.read_seq()?;
            while !pa_seq.is_empty() {
                let (tag, val) = pa_seq.read_tlv()?;
                let raw = der_tlv(tag, val);
                padata.push(PaData::decode_der(&raw)?);
            }
        }
        let body_bytes = seq.expect_tag(der_tag::ctx(4))?;
        let req_body = KdcReqBody::decode_der(body_bytes)?;
        Ok(Self { pvno, msg_type: expected_type, padata, req_body })
    }
}

/// Decrypted `EncKDCRepPart` carried inside `AS-REP` / `TGS-REP`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncKdcRepPart {
    pub key: EncryptionKey,
    pub nonce: u32,
    pub flags: u32,
    pub authtime: u64,
    pub starttime: u64,
    pub endtime: u64,
    pub renew_till: u64,
    pub srealm: String,
    pub sname: PrincipalName,
}

impl EncKdcRepPart {
    pub fn encode_der(&self) -> Vec<u8> {
        der_app(
            25,
            &der_seq(&[
                der_ctx(0, &self.key.encode_der()),
                der_ctx(2, &der_int(self.nonce as i64)),
                der_ctx(4, &der_bit_string_u32(self.flags)),
                der_ctx(5, &der_generalized_time(self.authtime)),
                der_ctx(6, &der_generalized_time(self.starttime)),
                der_ctx(7, &der_generalized_time(self.endtime)),
                der_ctx(8, &der_generalized_time(self.renew_till)),
                der_ctx(9, &der_general_string(&self.srealm)),
                der_ctx(10, &self.sname.encode_der()),
            ]),
        )
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut app = r.read_app(25)?;
        let mut seq = app.read_seq()?;
        let key_bytes = seq.expect_tag(der_tag::ctx(0))?;
        let key = EncryptionKey::decode_der(key_bytes)?;
        let nonce = seq.read_ctx(2)?.read_int()? as u32;
        let flags = seq.read_ctx(4)?.read_bit_string_u32()?;
        let authtime = seq.read_ctx(5)?.read_generalized_time()?;
        let starttime = seq.read_ctx(6)?.read_generalized_time()?;
        let endtime = seq.read_ctx(7)?.read_generalized_time()?;
        let renew_till = seq.read_ctx(8)?.read_generalized_time()?;
        let srealm = seq.read_ctx(9)?.read_general_string()?;
        let sname_bytes = seq.expect_tag(der_tag::ctx(10))?;
        let sname = PrincipalName::decode_der(sname_bytes)?;
        Ok(Self {
            key,
            nonce,
            flags,
            authtime,
            starttime,
            endtime,
            renew_till,
            srealm,
            sname,
        })
    }
}

/// Kerberos `AS-REP` (`[APPLICATION 11]`) and `TGS-REP` (`[APPLICATION 13]`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KdcRep {
    pub pvno: u32,
    pub msg_type: KrbMsgType,
    pub crealm: String,
    pub cname: PrincipalName,
    pub ticket: Ticket,
    pub enc_part: EncryptedData,
}

impl KdcRep {
    pub fn encode_der(&self) -> Vec<u8> {
        let app_tag = match self.msg_type {
            KrbMsgType::AsRep => 11,
            KrbMsgType::TgsRep => 13,
            _ => 11,
        };
        der_app(
            app_tag,
            &der_seq(&[
                der_ctx(0, &der_int(self.pvno as i64)),
                der_ctx(1, &der_int(self.msg_type as i64)),
                der_ctx(3, &der_general_string(&self.crealm)),
                der_ctx(4, &self.cname.encode_der()),
                der_ctx(5, &self.ticket.encode_der()),
                der_ctx(6, &self.enc_part.encode_der()),
            ]),
        )
    }

    pub fn decode_der(data: &[u8], expected_type: KrbMsgType) -> Result<Self, AuthError> {
        let app_tag = match expected_type {
            KrbMsgType::AsRep => 11,
            KrbMsgType::TgsRep => 13,
            _ => return Err(AuthError::ProtocolError("expected AsRep or TgsRep".into())),
        };
        let mut r = DerReader::new(data);
        let mut app = r.read_app(app_tag)?;
        let mut seq = app.read_seq()?;
        let pvno = seq.read_ctx(0)?.read_int()? as u32;
        let mt = seq.read_ctx(1)?.read_int()? as u8;
        if pvno != KRB5_PVNO || mt != expected_type as u8 {
            return Err(AuthError::ProtocolError("KDC-REP version or msg_type mismatch".into()));
        }
        let crealm = seq.read_ctx(3)?.read_general_string()?;
        let cname = PrincipalName::decode_der(seq.expect_tag(der_tag::ctx(4))?)?;
        let ticket = Ticket::decode_der(seq.expect_tag(der_tag::ctx(5))?)?;
        let enc_part = EncryptedData::decode_der(seq.expect_tag(der_tag::ctx(6))?)?;
        Ok(Self { pvno, msg_type: expected_type, crealm, cname, ticket, enc_part })
    }
}

/// Kerberos `Authenticator` (`[APPLICATION 2]`, RFC 4120 Section 5.5.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KrbAuthenticator {
    pub authenticator_vno: u32,
    pub crealm: String,
    pub cname: PrincipalName,
    pub cusec: u32,
    pub ctime: u64,
    pub seq_number: Option<u32>,
}

impl KrbAuthenticator {
    pub fn encode_der(&self) -> Vec<u8> {
        let mut fields = vec![
            der_ctx(0, &der_int(self.authenticator_vno as i64)),
            der_ctx(1, &der_general_string(&self.crealm)),
            der_ctx(2, &self.cname.encode_der()),
            der_ctx(4, &der_int(self.cusec as i64)),
            der_ctx(5, &der_generalized_time(self.ctime)),
        ];
        if let Some(sn) = self.seq_number {
            fields.push(der_ctx(7, &der_int(sn as i64)));
        }
        der_app(2, &der_seq(&fields))
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut app = r.read_app(2)?;
        let mut seq = app.read_seq()?;
        let authenticator_vno = seq.read_ctx(0)?.read_int()? as u32;
        let crealm = seq.read_ctx(1)?.read_general_string()?;
        let cname = PrincipalName::decode_der(seq.expect_tag(der_tag::ctx(2))?)?;
        let cusec = seq.read_ctx(4)?.read_int()? as u32;
        let ctime = seq.read_ctx(5)?.read_generalized_time()?;
        let seq_number = if let Some(mut c7) = seq.try_read_ctx(7)? {
            Some(c7.read_int()? as u32)
        } else {
            None
        };
        Ok(Self {
            authenticator_vno,
            crealm,
            cname,
            cusec,
            ctime,
            seq_number,
        })
    }
}

/// Kerberos `AP-REQ` (`[APPLICATION 14]`, RFC 4120 Section 5.5.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApReq {
    pub pvno: u32,
    pub msg_type: KrbMsgType,
    pub ap_options: u32,
    pub ticket: Ticket,
    pub authenticator: EncryptedData,
}

impl ApReq {
    pub fn encode_der(&self) -> Vec<u8> {
        der_app(
            14,
            &der_seq(&[
                der_ctx(0, &der_int(self.pvno as i64)),
                der_ctx(1, &der_int(self.msg_type as i64)),
                der_ctx(2, &der_bit_string_u32(self.ap_options)),
                der_ctx(3, &self.ticket.encode_der()),
                der_ctx(4, &self.authenticator.encode_der()),
            ]),
        )
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut app = r.read_app(14)?;
        let mut seq = app.read_seq()?;
        let pvno = seq.read_ctx(0)?.read_int()? as u32;
        let mt = seq.read_ctx(1)?.read_int()? as u8;
        if pvno != KRB5_PVNO || mt != KrbMsgType::ApReq as u8 {
            return Err(AuthError::ProtocolError("AP-REQ version or msg_type mismatch".into()));
        }
        let ap_options = seq.read_ctx(2)?.read_bit_string_u32()?;
        let ticket = Ticket::decode_der(seq.expect_tag(der_tag::ctx(3))?)?;
        let authenticator = EncryptedData::decode_der(seq.expect_tag(der_tag::ctx(4))?)?;
        Ok(Self {
            pvno,
            msg_type: KrbMsgType::ApReq,
            ap_options,
            ticket,
            authenticator,
        })
    }
}

/// Cached Kerberos credential entry (TGT or service ticket).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedTicket {
    pub client: PrincipalName,
    pub crealm: String,
    pub server: PrincipalName,
    pub srealm: String,
    pub session_key: EncryptionKey,
    pub flags: u32,
    pub authtime: u64,
    pub starttime: u64,
    pub endtime: u64,
    pub renew_till: u64,
    pub ticket: Ticket,
}

/// Summary row returned by `klist`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KlistEntry {
    pub client: String,
    pub server: String,
    pub etype: EncryptionType,
    pub flags: u32,
    pub start_time: u64,
    pub end_time: u64,
    pub renew_till: u64,
}

/// Client ticket cache (`klist` / `kinit` / `kdestroy`).
#[derive(Debug, Clone, Default)]
pub struct TicketCache {
    tickets: BTreeMap<String, CachedTicket>,
}

impl TicketCache {
    pub fn new() -> Self {
        Self { tickets: BTreeMap::new() }
    }

    pub fn store(&mut self, cred: CachedTicket) {
        let key = format!("{}@{}", cred.server.to_string_repr(), cred.srealm);
        self.tickets.insert(key, cred);
    }

    pub fn find_tgt(&self, realm: &str) -> Option<&CachedTicket> {
        let key = format!("krbtgt/{realm}@{realm}");
        self.tickets.get(&key)
    }

    pub fn find_service(&self, spn: &str, realm: &str) -> Option<&CachedTicket> {
        let key = format!("{spn}@{realm}");
        self.tickets.get(&key)
    }

    pub fn klist(&self) -> Vec<KlistEntry> {
        self.tickets
            .values()
            .map(|c| KlistEntry {
                client: format!("{}@{}", c.client.to_string_repr(), c.crealm),
                server: format!("{}@{}", c.server.to_string_repr(), c.srealm),
                etype: c.session_key.keytype,
                flags: c.flags,
                start_time: c.starttime,
                end_time: c.endtime,
                renew_till: c.renew_till,
            })
            .collect()
    }

    pub fn kdestroy(&mut self) -> usize {
        let count = self.tickets.len();
        self.tickets.clear();
        count
    }

    pub fn purge_expired(&mut self, now: u64) -> usize {
        let before = self.tickets.len();
        self.tickets.retain(|_, v| v.endtime > now);
        before - self.tickets.len()
    }
}

/// Account registered in the KDC database.
#[derive(Debug, Clone)]
pub struct KdcPrincipalRecord {
    pub principal: String,
    pub full_name: String,
    pub key: EncryptionKey,
    pub user_rid: u32,
    pub primary_group_rid: u32,
    pub group_rids: Vec<u32>,
    pub extra_sids: Vec<SecurityId>,
    pub enabled: bool,
}

/// Result of verifying an `AP-REQ` on a target service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedApReq {
    pub client: PrincipalName,
    pub crealm: String,
    pub server: PrincipalName,
    pub session_key: EncryptionKey,
    pub pac: Option<PacData>,
    pub ctime: u64,
}

/// `kerberos.dll` KRB5 client + local KDC / ticket cache package.
#[derive(Debug, Clone)]
pub struct KerberosPackage {
    pub realm: String,
    pub domain_netbios: String,
    pub domain_sid: SecurityId,
    krbtgt_key: EncryptionKey,
    principals: BTreeMap<String, KdcPrincipalRecord>,
    pub cache: TicketCache,
    nonce_counter: u32,
    pub default_ticket_lifetime_secs: u64,
}

impl KerberosPackage {
    /// Create a new Kerberos 5 package for `realm` (e.g. `"CORP.LOCAL"`).
    pub fn new(realm: &str, domain_netbios: &str, domain_sid: SecurityId, krbtgt_secret: &str) -> Self {
        let realm_up = realm.to_ascii_uppercase();
        let krbtgt_key = EncryptionKey::from_password(
            EncryptionType::Aes256CtsHmacSha1,
            krbtgt_secret,
            &realm_up,
            "krbtgt",
        );
        Self {
            realm: realm_up,
            domain_netbios: domain_netbios.to_ascii_uppercase(),
            domain_sid,
            krbtgt_key,
            principals: BTreeMap::new(),
            cache: TicketCache::new(),
            nonce_counter: 0x1000_0001,
            default_ticket_lifetime_secs: 10 * 3600,
        }
    }

    fn next_nonce(&mut self) -> u32 {
        let n = self.nonce_counter;
        self.nonce_counter = self.nonce_counter.wrapping_add(1);
        n
    }

    fn derive_session_key(&mut self, etype: EncryptionType, label: &str, now: u64) -> EncryptionKey {
        let nonce = self.next_nonce();
        let seed = format!("{label}:{}:{nonce}:{now}", self.realm);
        let raw = hmac_sha256(&self.krbtgt_key.keyvalue, seed.as_bytes());
        let len = match etype {
            EncryptionType::Aes256CtsHmacSha1 => 32,
            EncryptionType::Aes128CtsHmacSha1 | EncryptionType::Rc4Hmac => 16,
        };
        EncryptionKey {
            keytype: etype,
            keyvalue: raw[..len].to_vec(),
        }
    }

    /// Register a user principal in the KDC with PAC group claims.
    pub fn register_user(
        &mut self,
        username: &str,
        full_name: &str,
        password: &str,
        user_rid: u32,
        primary_group_rid: u32,
        group_rids: Vec<u32>,
    ) {
        let key = EncryptionKey::from_password(
            EncryptionType::Aes256CtsHmacSha1,
            password,
            &self.realm,
            username,
        );
        self.principals.insert(
            username.to_ascii_lowercase(),
            KdcPrincipalRecord {
                principal: username.to_string(),
                full_name: full_name.to_string(),
                key,
                user_rid,
                primary_group_rid,
                group_rids,
                extra_sids: Vec::new(),
                enabled: true,
            },
        );
    }

    /// Register a service principal name (SPN, e.g. `"HTTP/web01.corp.local"`).
    pub fn register_service(&mut self, spn: &str, service_secret: &str) {
        let key = EncryptionKey::from_password(
            EncryptionType::Aes256CtsHmacSha1,
            service_secret,
            &self.realm,
            spn,
        );
        self.principals.insert(
            spn.to_ascii_lowercase(),
            KdcPrincipalRecord {
                principal: spn.to_string(),
                full_name: spn.to_string(),
                key,
                user_rid: 0,
                primary_group_rid: 515,
                group_rids: Vec::new(),
                extra_sids: Vec::new(),
                enabled: true,
            },
        );
    }

    /// Build a DER-encoded `AS-REQ` with `PA-ENC-TIMESTAMP` and `PA-PAC-REQUEST`.
    pub fn build_as_req(
        &mut self,
        username: &str,
        password: &str,
        now: u64,
    ) -> (Vec<u8>, u32, EncryptionKey) {
        let nonce = self.next_nonce();
        let client_key = EncryptionKey::from_password(
            EncryptionType::Aes256CtsHmacSha1,
            password,
            &self.realm,
            username,
        );
        let ts_der = der_seq(&[der_ctx(0, &der_generalized_time(now))]);
        let enc_ts = EncryptedData::seal(&client_key, 1, None, &ts_der);
        let pac_req = der_seq(&[der_ctx(0, &der_tlv(0x01, &[0xFF]))]); // include-pac = TRUE
        let req = KdcReq {
            pvno: KRB5_PVNO,
            msg_type: KrbMsgType::AsReq,
            padata: vec![
                PaData { padata_type: PA_ENC_TIMESTAMP, padata_value: enc_ts.encode_der() },
                PaData { padata_type: PA_PAC_REQUEST, padata_value: pac_req },
            ],
            req_body: KdcReqBody {
                kdc_options: ticket_flags::FORWARDABLE | ticket_flags::RENEWABLE,
                cname: Some(PrincipalName::user(username)),
                realm: self.realm.clone(),
                sname: Some(PrincipalName::service("krbtgt", &self.realm)),
                till: now + self.default_ticket_lifetime_secs,
                rtime: Some(now + 7 * 86_400),
                nonce,
                etype: vec![EncryptionType::Aes256CtsHmacSha1, EncryptionType::Rc4Hmac],
            },
        };
        (req.encode_der(), nonce, client_key)
    }

    /// Process a DER-encoded `AS-REQ` on the KDC and emit a DER-encoded `AS-REP`.
    pub fn process_as_req(&mut self, as_req_der: &[u8], now: u64) -> Result<Vec<u8>, AuthError> {
        let req = KdcReq::decode_der(as_req_der, KrbMsgType::AsReq)?;
        if req.req_body.realm != self.realm {
            return Err(AuthError::ProtocolError(format!(
                "realm mismatch: {} vs {}",
                req.req_body.realm, self.realm
            )));
        }
        let cname = req
            .req_body
            .cname
            .clone()
            .ok_or_else(|| AuthError::ProtocolError("AS-REQ missing cname".into()))?;
        let uname = cname.to_string_repr();
        let rec = self
            .principals
            .get(&uname.to_ascii_lowercase())
            .cloned()
            .ok_or_else(|| AuthError::UnknownPrincipal(uname.clone()))?;
        if !rec.enabled {
            return Err(AuthError::AccountDisabled(uname));
        }

        // Verify PA-ENC-TIMESTAMP pre-authentication.
        let pa_ts = req
            .padata
            .iter()
            .find(|p| p.padata_type == PA_ENC_TIMESTAMP)
            .ok_or_else(|| AuthError::InvalidCredentials("missing PA-ENC-TIMESTAMP".into()))?;
        let enc_ts = EncryptedData::decode_der(&pa_ts.padata_value)?;
        let ts_plain = enc_ts
            .unseal(&rec.key, 1)
            .map_err(|_| AuthError::InvalidCredentials("pre-auth timestamp decrypt failed".into()))?;
        let mut ts_r = DerReader::new(&ts_plain);
        let ts_val = ts_r.read_seq()?.read_ctx(0)?.read_generalized_time()?;
        if now.abs_diff(ts_val) > 300 {
            return Err(AuthError::ProtocolError("clock skew exceeds 5 minutes".into()));
        }

        let session_key = self.derive_session_key(EncryptionType::Aes256CtsHmacSha1, "TGT", now);
        let flags = ticket_flags::INITIAL
            | ticket_flags::PRE_AUTHENT
            | ticket_flags::FORWARDABLE
            | ticket_flags::RENEWABLE;
        let endtime = req.req_body.till.min(now + self.default_ticket_lifetime_secs);
        let renew_till = req.req_body.rtime.unwrap_or(now + 7 * 86_400);

        let mut pac = PacData {
            logon_info: PacLogonInfo {
                logon_time: now,
                effective_name: rec.principal.clone(),
                full_name: rec.full_name.clone(),
                user_id: rec.user_rid,
                primary_group_id: rec.primary_group_rid,
                domain_name: self.domain_netbios.clone(),
                domain_sid: self.domain_sid.clone(),
                group_ids: rec
                    .group_rids
                    .iter()
                    .map(|&rid| PacGroupMembership { rid, attributes: 0x0000_0007 })
                    .collect(),
                extra_sids: rec.extra_sids.iter().map(|s| (s.clone(), 0x0000_0007)).collect(),
            },
            client_name: rec.principal.clone(),
            auth_time: now,
            upn: Some(format!("{}@{}", rec.principal, self.realm.to_ascii_lowercase())),
            dns_domain: Some(self.realm.to_ascii_lowercase()),
            server_checksum: [0u8; 32],
            kdc_checksum: [0u8; 32],
        };
        pac.sign(&self.krbtgt_key.keyvalue, &self.krbtgt_key.keyvalue);

        let enc_tkt_part = EncTicketPart {
            flags,
            key: session_key.clone(),
            crealm: self.realm.clone(),
            cname: cname.clone(),
            authtime: now,
            starttime: now,
            endtime,
            renew_till,
            pac: Some(pac),
        };
        let sname = PrincipalName::service("krbtgt", &self.realm);
        let ticket = Ticket {
            tkt_vno: KRB5_PVNO,
            realm: self.realm.clone(),
            sname: sname.clone(),
            enc_part: EncryptedData::seal(&self.krbtgt_key, 2, Some(1), &enc_tkt_part.encode_der()),
        };

        let enc_rep_part = EncKdcRepPart {
            key: session_key,
            nonce: req.req_body.nonce,
            flags,
            authtime: now,
            starttime: now,
            endtime,
            renew_till,
            srealm: self.realm.clone(),
            sname,
        };
        let rep = KdcRep {
            pvno: KRB5_PVNO,
            msg_type: KrbMsgType::AsRep,
            crealm: self.realm.clone(),
            cname,
            ticket,
            enc_part: EncryptedData::seal(&rec.key, 3, None, &enc_rep_part.encode_der()),
        };
        Ok(rep.encode_der())
    }

    /// Perform `kinit`: authenticate via `AS-REQ`/`AS-REP` and store TGT in `self.cache`.
    pub fn kinit(
        &mut self,
        username: &str,
        password: &str,
        now: u64,
    ) -> Result<CachedTicket, AuthError> {
        let (as_req_der, nonce, client_key) = self.build_as_req(username, password, now);
        let as_rep_der = self.process_as_req(&as_req_der, now)?;
        let rep = KdcRep::decode_der(&as_rep_der, KrbMsgType::AsRep)?;
        let enc_plain = rep.enc_part.unseal(&client_key, 3)?;
        let enc_rep = EncKdcRepPart::decode_der(&enc_plain)?;
        if enc_rep.nonce != nonce {
            return Err(AuthError::ProtocolError("AS-REP nonce mismatch".into()));
        }
        let cached = CachedTicket {
            client: rep.cname,
            crealm: rep.crealm,
            server: enc_rep.sname,
            srealm: enc_rep.srealm,
            session_key: enc_rep.key,
            flags: enc_rep.flags,
            authtime: enc_rep.authtime,
            starttime: enc_rep.starttime,
            endtime: enc_rep.endtime,
            renew_till: enc_rep.renew_till,
            ticket: rep.ticket,
        };
        self.cache.store(cached.clone());
        Ok(cached)
    }

    /// Build a DER-encoded `TGS-REQ` using the cached TGT.
    pub fn build_tgs_req(&mut self, spn: &str, now: u64) -> Result<(Vec<u8>, u32, EncryptionKey), AuthError> {
        let tgt = self
            .cache
            .find_tgt(&self.realm)
            .cloned()
            .ok_or_else(|| AuthError::NoTicket(format!("no TGT for {}", self.realm)))?;
        if now >= tgt.endtime {
            return Err(AuthError::TicketExpired("TGT has expired".into()));
        }
        let nonce = self.next_nonce();
        let auth = KrbAuthenticator {
            authenticator_vno: KRB5_PVNO,
            crealm: tgt.crealm.clone(),
            cname: tgt.client.clone(),
            cusec: 0,
            ctime: now,
            seq_number: Some(nonce),
        };
        let ap_req = ApReq {
            pvno: KRB5_PVNO,
            msg_type: KrbMsgType::ApReq,
            ap_options: 0,
            ticket: tgt.ticket.clone(),
            authenticator: EncryptedData::seal(&tgt.session_key, 7, None, &auth.encode_der()),
        };
        let tgs_req = KdcReq {
            pvno: KRB5_PVNO,
            msg_type: KrbMsgType::TgsReq,
            padata: vec![PaData {
                padata_type: PA_TGS_REQ,
                padata_value: ap_req.encode_der(),
            }],
            req_body: KdcReqBody {
                kdc_options: ticket_flags::FORWARDABLE,
                cname: None,
                realm: self.realm.clone(),
                sname: Some(PrincipalName::parse_spn(spn)),
                till: now + self.default_ticket_lifetime_secs,
                rtime: None,
                nonce,
                etype: vec![EncryptionType::Aes256CtsHmacSha1],
            },
        };
        Ok((tgs_req.encode_der(), nonce, tgt.session_key))
    }

    /// Process a DER-encoded `TGS-REQ` on the KDC and emit a DER-encoded `TGS-REP`.
    pub fn process_tgs_req(&mut self, tgs_req_der: &[u8], now: u64) -> Result<Vec<u8>, AuthError> {
        let req = KdcReq::decode_der(tgs_req_der, KrbMsgType::TgsReq)?;
        let pa_tgs = req
            .padata
            .iter()
            .find(|p| p.padata_type == PA_TGS_REQ)
            .ok_or_else(|| AuthError::ProtocolError("TGS-REQ missing PA-TGS-REQ".into()))?;
        let ap_req = ApReq::decode_der(&pa_tgs.padata_value)?;

        // Decrypt TGT with krbtgt key and verify authenticator with TGT session key.
        let tgt_plain = ap_req.ticket.enc_part.unseal(&self.krbtgt_key, 2)?;
        let tgt_part = EncTicketPart::decode_der(&tgt_plain)?;
        if now >= tgt_part.endtime {
            return Err(AuthError::TicketExpired("TGT expired".into()));
        }
        let auth_plain = ap_req.authenticator.unseal(&tgt_part.key, 7)?;
        let auth = KrbAuthenticator::decode_der(&auth_plain)?;
        if auth.cname != tgt_part.cname || auth.crealm != tgt_part.crealm {
            return Err(AuthError::ProtocolError("TGS authenticator principal mismatch".into()));
        }

        // Verify PAC from TGT before re-signing for target service.
        let mut pac = tgt_part.pac.clone();
        if let Some(ref p) = pac {
            p.verify(&self.krbtgt_key.keyvalue, Some(&self.krbtgt_key.keyvalue))?;
        }

        let sname = req
            .req_body
            .sname
            .clone()
            .ok_or_else(|| AuthError::ProtocolError("TGS-REQ missing sname".into()))?;
        let spn = sname.to_string_repr();
        let svc_rec = self
            .principals
            .get(&spn.to_ascii_lowercase())
            .cloned()
            .ok_or_else(|| AuthError::UnknownPrincipal(spn.clone()))?;

        if let Some(ref mut p) = pac {
            p.sign(&svc_rec.key.keyvalue, &self.krbtgt_key.keyvalue);
        }

        let svc_session_key =
            self.derive_session_key(EncryptionType::Aes256CtsHmacSha1, &spn, now);
        let flags = ticket_flags::FORWARDABLE | ticket_flags::PRE_AUTHENT;
        let endtime = req.req_body.till.min(tgt_part.endtime);

        let svc_enc_tkt = EncTicketPart {
            flags,
            key: svc_session_key.clone(),
            crealm: tgt_part.crealm.clone(),
            cname: tgt_part.cname.clone(),
            authtime: tgt_part.authtime,
            starttime: now,
            endtime,
            renew_till: tgt_part.renew_till,
            pac,
        };
        let svc_ticket = Ticket {
            tkt_vno: KRB5_PVNO,
            realm: self.realm.clone(),
            sname: sname.clone(),
            enc_part: EncryptedData::seal(&svc_rec.key, 2, Some(1), &svc_enc_tkt.encode_der()),
        };

        let enc_rep = EncKdcRepPart {
            key: svc_session_key,
            nonce: req.req_body.nonce,
            flags,
            authtime: tgt_part.authtime,
            starttime: now,
            endtime,
            renew_till: tgt_part.renew_till,
            srealm: self.realm.clone(),
            sname,
        };
        let rep = KdcRep {
            pvno: KRB5_PVNO,
            msg_type: KrbMsgType::TgsRep,
            crealm: tgt_part.crealm,
            cname: tgt_part.cname,
            ticket: svc_ticket,
            enc_part: EncryptedData::seal(&tgt_part.key, 8, None, &enc_rep.encode_der()),
        };
        Ok(rep.encode_der())
    }

    /// Obtain a service ticket for `spn` via `TGS-REQ`/`TGS-REP` and cache it.
    pub fn request_service_ticket(&mut self, spn: &str, now: u64) -> Result<CachedTicket, AuthError> {
        let (tgs_req_der, nonce, tgt_session_key) = self.build_tgs_req(spn, now)?;
        let tgs_rep_der = self.process_tgs_req(&tgs_req_der, now)?;
        let rep = KdcRep::decode_der(&tgs_rep_der, KrbMsgType::TgsRep)?;
        let enc_plain = rep.enc_part.unseal(&tgt_session_key, 8)?;
        let enc_rep = EncKdcRepPart::decode_der(&enc_plain)?;
        if enc_rep.nonce != nonce {
            return Err(AuthError::ProtocolError("TGS-REP nonce mismatch".into()));
        }
        let cached = CachedTicket {
            client: rep.cname,
            crealm: rep.crealm,
            server: enc_rep.sname,
            srealm: enc_rep.srealm,
            session_key: enc_rep.key,
            flags: enc_rep.flags,
            authtime: enc_rep.authtime,
            starttime: enc_rep.starttime,
            endtime: enc_rep.endtime,
            renew_till: enc_rep.renew_till,
            ticket: rep.ticket,
        };
        self.cache.store(cached.clone());
        Ok(cached)
    }

    /// Build a DER-encoded `AP-REQ` for authenticating to `spn` using a cached service ticket.
    pub fn build_ap_req(&mut self, spn: &str, now: u64) -> Result<Vec<u8>, AuthError> {
        let cred = self
            .cache
            .find_service(spn, &self.realm)
            .cloned()
            .ok_or_else(|| AuthError::NoTicket(format!("no service ticket for {spn}")))?;
        if now >= cred.endtime {
            return Err(AuthError::TicketExpired(format!("ticket for {spn} expired")));
        }
        let seq = self.next_nonce();
        let auth = KrbAuthenticator {
            authenticator_vno: KRB5_PVNO,
            crealm: cred.crealm,
            cname: cred.client,
            cusec: 0,
            ctime: now,
            seq_number: Some(seq),
        };
        let ap_req = ApReq {
            pvno: KRB5_PVNO,
            msg_type: KrbMsgType::ApReq,
            ap_options: 0x2000_0000, // MUTUAL-REQUIRED
            ticket: cred.ticket,
            authenticator: EncryptedData::seal(&cred.session_key, 11, None, &auth.encode_der()),
        };
        Ok(ap_req.encode_der())
    }

    /// Verify a DER-encoded `AP-REQ` on service `spn`, including PAC signature validation.
    pub fn verify_ap_req(
        &self,
        spn: &str,
        ap_req_der: &[u8],
        now: u64,
    ) -> Result<VerifiedApReq, AuthError> {
        let svc_rec = self
            .principals
            .get(&spn.to_ascii_lowercase())
            .ok_or_else(|| AuthError::UnknownPrincipal(spn.to_string()))?;
        let ap_req = ApReq::decode_der(ap_req_der)?;
        let tkt_plain = ap_req.ticket.enc_part.unseal(&svc_rec.key, 2)?;
        let tkt_part = EncTicketPart::decode_der(&tkt_plain)?;
        if now < tkt_part.starttime || now >= tkt_part.endtime {
            return Err(AuthError::TicketExpired("service ticket outside validity window".into()));
        }
        let auth_plain = ap_req.authenticator.unseal(&tkt_part.key, 11)?;
        let auth = KrbAuthenticator::decode_der(&auth_plain)?;
        if auth.cname != tkt_part.cname || auth.crealm != tkt_part.crealm {
            return Err(AuthError::ProtocolError("AP-REQ authenticator principal mismatch".into()));
        }
        if now.abs_diff(auth.ctime) > 300 {
            return Err(AuthError::ProtocolError("AP-REQ authenticator clock skew".into()));
        }
        if let Some(ref pac) = tkt_part.pac {
            pac.verify(&svc_rec.key.keyvalue, Some(&self.krbtgt_key.keyvalue))?;
        }
        Ok(VerifiedApReq {
            client: tkt_part.cname,
            crealm: tkt_part.crealm,
            server: ap_req.ticket.sname,
            session_key: tkt_part.key,
            pac: tkt_part.pac,
            ctime: auth.ctime,
        })
    }

    /// List cached tickets (`klist`).
    pub fn klist(&self) -> Vec<KlistEntry> {
        self.cache.klist()
    }

    /// Destroy all cached tickets (`kdestroy`).
    pub fn kdestroy(&mut self) -> usize {
        self.cache.kdestroy()
    }
}

// ============================================================================
// Part 2: MSV1_0 (`msv1_0.dll`) SAM Logon Package
// ============================================================================

/// Windows LSA logon type (`SECURITY_LOGON_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum LogonType {
    Interactive = 2,
    Network = 3,
    Batch = 4,
    Service = 5,
    Unlock = 7,
    NetworkCleartext = 8,
    CachedInteractive = 11,
}

/// Locally Unique Identifier (`LUID`) identifying a logon session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Luid {
    pub low_part: u32,
    pub high_part: i32,
}

impl Luid {
    pub fn to_u64(self) -> u64 {
        ((self.high_part as u32 as u64) << 32) | (self.low_part as u64)
    }
}

/// Group attribute flags (`SE_GROUP_*`).
pub mod se_group {
    pub const MANDATORY: u32 = 0x0000_0001;
    pub const ENABLED_BY_DEFAULT: u32 = 0x0000_0002;
    pub const ENABLED: u32 = 0x0000_0004;
    pub const OWNER: u32 = 0x0000_0008;
    pub const LOGON_ID: u32 = 0xC000_0000;
    pub const INTEGRITY: u32 = 0x0000_0020;
    pub const INTEGRITY_ENABLED: u32 = 0x0000_0040;
}

/// Supplementary group entry attached to a logon session token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenGroup {
    pub sid: SecurityId,
    pub attributes: u32,
}

/// SAM user account stored by `msv1_0.dll`.
#[derive(Debug, Clone)]
pub struct SamUserAccount {
    pub username: String,
    pub full_name: String,
    pub user_rid: u32,
    pub primary_group_rid: u32,
    pub nt_hash: [u8; 16],
    pub group_rids: Vec<u32>,
    pub disabled: bool,
    pub locked_out: bool,
    pub bad_pwd_count: u32,
    pub password_last_set: u64,
}

/// Logon request passed to `Msv1_0Package::lsa_ap_logon_user_ex2`.
#[derive(Debug, Clone)]
pub enum MsvLogonRequest {
    Interactive {
        domain: String,
        username: String,
        password: String,
    },
    Network {
        domain: String,
        username: String,
        server_challenge: [u8; 8],
        client_challenge: [u8; 8],
        nt_proof_str: [u8; 16],
    },
    Batch {
        domain: String,
        username: String,
        password: String,
    },
    Service {
        domain: String,
        username: String,
        password: String,
    },
}

/// Active LSA logon session built by `msv1_0.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogonSession {
    pub logon_id: Luid,
    pub logon_type: LogonType,
    pub username: String,
    pub domain: String,
    pub user_sid: SecurityId,
    pub primary_group_sid: SecurityId,
    pub groups: Vec<TokenGroup>,
    pub privileges: Vec<String>,
    pub logon_time: u64,
    pub auth_package: String,
    pub user_session_key: [u8; 16],
}

/// Compute NTLMv2 proof string `HMAC-SHA256(nt_hash, uppercase(user) || uppercase(domain) || server_chal || client_chal)[..16]`.
pub fn compute_ntlm_proof(
    nt_hash: &[u8; 16],
    username: &str,
    domain: &str,
    server_challenge: &[u8; 8],
    client_challenge: &[u8; 8],
) -> [u8; 16] {
    let mut id_buf = encode_utf16le(&username.to_ascii_uppercase());
    id_buf.extend_from_slice(&encode_utf16le(&domain.to_ascii_uppercase()));
    let response_key = hmac_sha256(nt_hash, &id_buf);
    let mut chal = [0u8; 16];
    chal[..8].copy_from_slice(server_challenge);
    chal[8..16].copy_from_slice(client_challenge);
    let mac = hmac_sha256(&response_key, &chal);
    let mut proof = [0u8; 16];
    proof.copy_from_slice(&mac[..16]);
    proof
}

/// `msv1_0.dll` SAM authentication package (`LsaApLogonUserEx2`).
#[derive(Debug, Clone)]
pub struct Msv1_0Package {
    pub domain_name: String,
    pub domain_sid: SecurityId,
    pub lockout_threshold: u32,
    accounts: BTreeMap<String, SamUserAccount>,
    sessions: BTreeMap<u64, LogonSession>,
    next_luid_low: u32,
}

impl Msv1_0Package {
    pub fn new(domain_name: &str, domain_sid: SecurityId) -> Self {
        Self {
            domain_name: domain_name.to_ascii_uppercase(),
            domain_sid,
            lockout_threshold: 5,
            accounts: BTreeMap::new(),
            sessions: BTreeMap::new(),
            next_luid_low: 0x0003_E800,
        }
    }

    /// Add a SAM user account with its NT hash computed via `MD4(UTF-16LE(password))`.
    pub fn add_user(
        &mut self,
        username: &str,
        full_name: &str,
        password: &str,
        user_rid: u32,
        primary_group_rid: u32,
        group_rids: Vec<u32>,
        now: u64,
    ) {
        self.accounts.insert(
            username.to_ascii_lowercase(),
            SamUserAccount {
                username: username.to_string(),
                full_name: full_name.to_string(),
                user_rid,
                primary_group_rid,
                nt_hash: compute_nt_hash(password),
                group_rids,
                disabled: false,
                locked_out: false,
                bad_pwd_count: 0,
                password_last_set: now,
            },
        );
    }

    /// Verify a candidate NT hash against a SAM user account in constant time.
    pub fn verify_nt_hash(&self, username: &str, candidate_hash: &[u8; 16]) -> bool {
        self.accounts
            .get(&username.to_ascii_lowercase())
            .map(|a| ct_eq(&a.nt_hash, candidate_hash))
            .unwrap_or(false)
    }

    /// Disable or enable an account.
    pub fn set_disabled(&mut self, username: &str, disabled: bool) -> Result<(), AuthError> {
        let acct = self
            .accounts
            .get_mut(&username.to_ascii_lowercase())
            .ok_or_else(|| AuthError::UnknownPrincipal(username.to_string()))?;
        acct.disabled = disabled;
        Ok(())
    }

    /// Unlock a locked-out account and reset its bad password count.
    pub fn unlock_account(&mut self, username: &str) -> Result<(), AuthError> {
        let acct = self
            .accounts
            .get_mut(&username.to_ascii_lowercase())
            .ok_or_else(|| AuthError::UnknownPrincipal(username.to_string()))?;
        acct.locked_out = false;
        acct.bad_pwd_count = 0;
        Ok(())
    }

    /// Authenticate a user via `LsaApLogonUserEx2` and construct a logon session with
    /// supplementary groups and privileges.
    pub fn lsa_ap_logon_user_ex2(
        &mut self,
        req: &MsvLogonRequest,
        now: u64,
    ) -> Result<LogonSession, AuthError> {
        let (logon_type, req_domain, username) = match req {
            MsvLogonRequest::Interactive { domain, username, .. } => {
                (LogonType::Interactive, domain.as_str(), username.as_str())
            }
            MsvLogonRequest::Network { domain, username, .. } => {
                (LogonType::Network, domain.as_str(), username.as_str())
            }
            MsvLogonRequest::Batch { domain, username, .. } => {
                (LogonType::Batch, domain.as_str(), username.as_str())
            }
            MsvLogonRequest::Service { domain, username, .. } => {
                (LogonType::Service, domain.as_str(), username.as_str())
            }
        };

        if !req_domain.is_empty() && !req_domain.eq_ignore_ascii_case(&self.domain_name) {
            return Err(AuthError::UnknownPrincipal(format!(
                "unknown domain {req_domain}"
            )));
        }

        let key = username.to_ascii_lowercase();
        let acct = self
            .accounts
            .get_mut(&key)
            .ok_or_else(|| AuthError::UnknownPrincipal(username.to_string()))?;

        if acct.disabled {
            return Err(AuthError::AccountDisabled(acct.username.clone()));
        }
        if acct.locked_out {
            return Err(AuthError::AccountLockedOut(acct.username.clone()));
        }

        let verified = match req {
            MsvLogonRequest::Interactive { password, .. }
            | MsvLogonRequest::Batch { password, .. }
            | MsvLogonRequest::Service { password, .. } => {
                let candidate = compute_nt_hash(password);
                ct_eq(&acct.nt_hash, &candidate)
            }
            MsvLogonRequest::Network {
                server_challenge,
                client_challenge,
                nt_proof_str,
                ..
            } => {
                let expected = compute_ntlm_proof(
                    &acct.nt_hash,
                    &acct.username,
                    &self.domain_name,
                    server_challenge,
                    client_challenge,
                );
                ct_eq(&expected, nt_proof_str)
            }
        };

        if !verified {
            acct.bad_pwd_count += 1;
            if self.lockout_threshold > 0 && acct.bad_pwd_count >= self.lockout_threshold {
                acct.locked_out = true;
            }
            return Err(AuthError::InvalidCredentials(format!(
                "NT hash check failed for {}",
                acct.username
            )));
        }

        acct.bad_pwd_count = 0;
        let acct_snapshot = acct.clone();

        let logon_id = Luid { low_part: self.next_luid_low, high_part: 0 };
        self.next_luid_low = self.next_luid_low.wrapping_add(1);

        let user_sid = self.domain_sid.with_rid(acct_snapshot.user_rid);
        let primary_group_sid = self.domain_sid.with_rid(acct_snapshot.primary_group_rid);
        let is_admin = acct_snapshot.user_rid == 500
            || acct_snapshot.group_rids.contains(&512)
            || acct_snapshot.group_rids.contains(&544);

        let std_flags = se_group::MANDATORY | se_group::ENABLED_BY_DEFAULT | se_group::ENABLED;
        let mut groups = Vec::new();
        groups.push(TokenGroup { sid: primary_group_sid.clone(), attributes: std_flags });
        for &rid in &acct_snapshot.group_rids {
            let gsid = self.domain_sid.with_rid(rid);
            if !groups.iter().any(|g| g.sid == gsid) {
                groups.push(TokenGroup { sid: gsid, attributes: std_flags });
            }
        }
        // Well-known supplementary groups.
        groups.push(TokenGroup { sid: SecurityId::new(1, vec![0]), attributes: std_flags }); // Everyone S-1-1-0
        groups.push(TokenGroup { sid: SecurityId::new(5, vec![11]), attributes: std_flags }); // Authenticated Users S-1-5-11
        let logon_type_sid = match logon_type {
            LogonType::Interactive | LogonType::Unlock | LogonType::CachedInteractive => {
                SecurityId::new(5, vec![4]) // INTERACTIVE
            }
            LogonType::Network | LogonType::NetworkCleartext => SecurityId::new(5, vec![2]), // NETWORK
            LogonType::Batch => SecurityId::new(5, vec![3]), // BATCH
            LogonType::Service => SecurityId::new(5, vec![6]), // SERVICE
        };
        groups.push(TokenGroup { sid: logon_type_sid, attributes: std_flags });
        // Unique logon session SID: S-1-5-5-0-<low_part>
        groups.push(TokenGroup {
            sid: SecurityId::new(5, vec![5, 0, logon_id.low_part]),
            attributes: std_flags | se_group::LOGON_ID,
        });

        if is_admin {
            groups.push(TokenGroup {
                sid: SecurityId::new(5, vec![32, 544]), // BUILTIN\Administrators
                attributes: std_flags | se_group::OWNER,
            });
            groups.push(TokenGroup {
                sid: SecurityId::new(16, vec![0x3000]), // High Mandatory Level
                attributes: se_group::INTEGRITY | se_group::INTEGRITY_ENABLED,
            });
        } else {
            groups.push(TokenGroup {
                sid: SecurityId::new(5, vec![32, 545]), // BUILTIN\Users
                attributes: std_flags,
            });
            groups.push(TokenGroup {
                sid: SecurityId::new(16, vec![0x2000]), // Medium Mandatory Level
                attributes: se_group::INTEGRITY | se_group::INTEGRITY_ENABLED,
            });
        }

        let mut privileges = vec![
            "SeChangeNotifyPrivilege".to_string(),
            "SeShutdownPrivilege".to_string(),
            "SeUndockPrivilege".to_string(),
        ];
        if is_admin {
            privileges.push("SeDebugPrivilege".to_string());
            privileges.push("SeBackupPrivilege".to_string());
            privileges.push("SeRestorePrivilege".to_string());
            privileges.push("SeTakeOwnershipPrivilege".to_string());
            privileges.push("SeTcbPrivilege".to_string());
        }

        let sk_full = hmac_sha256(&acct_snapshot.nt_hash, &logon_id.to_u64().to_le_bytes());
        let mut user_session_key = [0u8; 16];
        user_session_key.copy_from_slice(&sk_full[..16]);

        let session = LogonSession {
            logon_id,
            logon_type,
            username: acct_snapshot.username,
            domain: self.domain_name.clone(),
            user_sid,
            primary_group_sid,
            groups,
            privileges,
            logon_time: now,
            auth_package: "MICROSOFT_AUTHENTICATION_PACKAGE_V1_0".to_string(),
            user_session_key,
        };
        self.sessions.insert(logon_id.to_u64(), session.clone());
        Ok(session)
    }

    pub fn get_session(&self, logon_id: Luid) -> Option<&LogonSession> {
        self.sessions.get(&logon_id.to_u64())
    }

    pub fn logoff_session(&mut self, logon_id: Luid) -> bool {
        self.sessions.remove(&logon_id.to_u64()).is_some()
    }

    pub fn active_session_count(&self) -> usize {
        self.sessions.len()
    }
}

// ============================================================================
// Part 3: CredSSP (`credssp.dll` TSRequest v6 ASN.1 DER Framing, MS-CSSP)
// ============================================================================

/// CredSSP protocol version 6 (includes `clientNonce` binding hash).
pub const CREDSSP_VERSION_6: u32 = 6;

/// `TSPasswordCreds` (MS-CSSP Section 2.2.1.2.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TsPasswordCreds {
    pub domain_name: String,
    pub user_name: String,
    pub password: String,
}

impl TsPasswordCreds {
    pub fn encode_der(&self) -> Vec<u8> {
        der_seq(&[
            der_ctx(0, &der_octet_string(&encode_utf16le(&self.domain_name))),
            der_ctx(1, &der_octet_string(&encode_utf16le(&self.user_name))),
            der_ctx(2, &der_octet_string(&encode_utf16le(&self.password))),
        ])
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let domain_name = decode_utf16le(seq.read_ctx(0)?.read_octet_string()?)?;
        let user_name = decode_utf16le(seq.read_ctx(1)?.read_octet_string()?)?;
        let password = decode_utf16le(seq.read_ctx(2)?.read_octet_string()?)?;
        Ok(Self { domain_name, user_name, password })
    }
}

/// `TSCredentials` (MS-CSSP Section 2.2.1.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TsCredentials {
    pub cred_type: u32,
    pub credentials: Vec<u8>,
}

impl TsCredentials {
    pub fn from_password(creds: &TsPasswordCreds) -> Self {
        Self { cred_type: 1, credentials: creds.encode_der() }
    }

    pub fn encode_der(&self) -> Vec<u8> {
        der_seq(&[
            der_ctx(0, &der_int(self.cred_type as i64)),
            der_ctx(1, &der_octet_string(&self.credentials)),
        ])
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let cred_type = seq.read_ctx(0)?.read_int()? as u32;
        let credentials = seq.read_ctx(1)?.read_octet_string()?.to_vec();
        Ok(Self { cred_type, credentials })
    }
}

/// `TSRequest` v6 ASN.1 DER structure (MS-CSSP Section 2.2.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TsRequest {
    pub version: u32,
    pub nego_tokens: Vec<Vec<u8>>,
    pub auth_info: Option<Vec<u8>>,
    pub pub_key_auth: Option<Vec<u8>>,
    pub error_code: Option<i32>,
    pub client_nonce: Option<Vec<u8>>,
}

impl TsRequest {
    pub fn new_v6() -> Self {
        Self {
            version: CREDSSP_VERSION_6,
            nego_tokens: Vec::new(),
            auth_info: None,
            pub_key_auth: None,
            error_code: None,
            client_nonce: None,
        }
    }

    pub fn encode_der(&self) -> Vec<u8> {
        let mut fields = vec![der_ctx(0, &der_int(self.version as i64))];
        if !self.nego_tokens.is_empty() {
            let items: Vec<Vec<u8>> = self
                .nego_tokens
                .iter()
                .map(|tok| der_seq(&[der_ctx(0, &der_octet_string(tok))]))
                .collect();
            fields.push(der_ctx(1, &der_seq(&items)));
        }
        if let Some(ref ai) = self.auth_info {
            fields.push(der_ctx(2, &der_octet_string(ai)));
        }
        if let Some(ref pka) = self.pub_key_auth {
            fields.push(der_ctx(3, &der_octet_string(pka)));
        }
        if let Some(ec) = self.error_code {
            fields.push(der_ctx(4, &der_int(ec as i64)));
        }
        if let Some(ref nonce) = self.client_nonce {
            fields.push(der_ctx(5, &der_octet_string(nonce)));
        }
        der_seq(&fields)
    }

    pub fn decode_der(data: &[u8]) -> Result<Self, AuthError> {
        let mut r = DerReader::new(data);
        let mut seq = r.read_seq()?;
        let version = seq.read_ctx(0)?.read_int()? as u32;
        let mut nego_tokens = Vec::new();
        if let Some(mut c1) = seq.try_read_ctx(1)? {
            let mut list = c1.read_seq()?;
            while !list.is_empty() {
                let mut item = list.read_seq()?;
                nego_tokens.push(item.read_ctx(0)?.read_octet_string()?.to_vec());
            }
        }
        let auth_info = if let Some(mut c2) = seq.try_read_ctx(2)? {
            Some(c2.read_octet_string()?.to_vec())
        } else {
            None
        };
        let pub_key_auth = if let Some(mut c3) = seq.try_read_ctx(3)? {
            Some(c3.read_octet_string()?.to_vec())
        } else {
            None
        };
        let error_code = if let Some(mut c4) = seq.try_read_ctx(4)? {
            Some(c4.read_int()? as i32)
        } else {
            None
        };
        let client_nonce = if let Some(mut c5) = seq.try_read_ctx(5)? {
            Some(c5.read_octet_string()?.to_vec())
        } else {
            None
        };
        Ok(Self {
            version,
            nego_tokens,
            auth_info,
            pub_key_auth,
            error_code,
            client_nonce,
        })
    }
}

/// `credssp.dll` helper for MS-CSSP v6 binding and credential wrapping.
pub struct CredSsp;

impl CredSsp {
    const CLIENT_TO_SERVER_MAGIC: &'static [u8] = b"CredSSP Client-To-Server Binding Hash\0";
    const SERVER_TO_CLIENT_MAGIC: &'static [u8] = b"CredSSP Server-To-Client Binding Hash\0";

    /// Compute the CredSSP v6 SHA-256 `pubKeyAuth` binding hash.
    pub fn compute_pub_key_auth_v6(
        client_to_server: bool,
        server_pub_key: &[u8],
        client_nonce: &[u8],
    ) -> [u8; 32] {
        let magic = if client_to_server {
            Self::CLIENT_TO_SERVER_MAGIC
        } else {
            Self::SERVER_TO_CLIENT_MAGIC
        };
        let mut buf = Vec::with_capacity(magic.len() + client_nonce.len() + server_pub_key.len());
        buf.extend_from_slice(magic);
        buf.extend_from_slice(client_nonce);
        buf.extend_from_slice(server_pub_key);
        sha256(&buf)
    }

    /// Build a client `TSRequest` v6 carrying SPNEGO/Kerberos token, `pubKeyAuth`, and `clientNonce`.
    pub fn build_pub_key_auth_message(
        nego_token: Vec<u8>,
        session_key: &[u8],
        server_pub_key: &[u8],
        client_nonce: [u8; 32],
    ) -> Vec<u8> {
        let binding = Self::compute_pub_key_auth_v6(true, server_pub_key, &client_nonce);
        let sealed = seal_authenticated(session_key, b"CREDSSP-PUBKEYAUTH-V6", &binding);
        let mut req = TsRequest::new_v6();
        req.nego_tokens.push(nego_token);
        req.pub_key_auth = Some(sealed);
        req.client_nonce = Some(client_nonce.to_vec());
        req.encode_der()
    }

    /// Verify a client `TSRequest` v6 `pubKeyAuth` and build the server response `TSRequest`.
    pub fn verify_client_and_reply(
        client_msg_der: &[u8],
        session_key: &[u8],
        server_pub_key: &[u8],
    ) -> Result<Vec<u8>, AuthError> {
        let req = TsRequest::decode_der(client_msg_der)?;
        if req.version < CREDSSP_VERSION_6 {
            return Err(AuthError::ProtocolError("CredSSP version below 6 rejected".into()));
        }
        let nonce = req
            .client_nonce
            .as_deref()
            .ok_or_else(|| AuthError::ProtocolError("missing clientNonce".into()))?;
        let sealed = req
            .pub_key_auth
            .as_deref()
            .ok_or_else(|| AuthError::ProtocolError("missing pubKeyAuth".into()))?;
        let plain = unseal_authenticated(session_key, b"CREDSSP-PUBKEYAUTH-V6", sealed)?;
        let expected = Self::compute_pub_key_auth_v6(true, server_pub_key, nonce);
        if !ct_eq(&plain, &expected) {
            return Err(AuthError::ProtocolError("CredSSP v6 client pubKeyAuth mismatch".into()));
        }
        let srv_binding = Self::compute_pub_key_auth_v6(false, server_pub_key, nonce);
        let srv_sealed = seal_authenticated(session_key, b"CREDSSP-PUBKEYAUTH-V6", &srv_binding);
        let mut resp = TsRequest::new_v6();
        resp.pub_key_auth = Some(srv_sealed);
        Ok(resp.encode_der())
    }

    /// Wrap `TsPasswordCreds` into a `TSRequest` v6 `authInfo` message.
    pub fn build_auth_info_message(session_key: &[u8], creds: &TsPasswordCreds) -> Vec<u8> {
        let ts_creds = TsCredentials::from_password(creds);
        let sealed = seal_authenticated(session_key, b"CREDSSP-AUTHINFO-V6", &ts_creds.encode_der());
        let mut req = TsRequest::new_v6();
        req.auth_info = Some(sealed);
        req.encode_der()
    }

    /// Extract and decrypt `TsPasswordCreds` from a `TSRequest` v6 `authInfo` message.
    pub fn extract_password_creds(
        msg_der: &[u8],
        session_key: &[u8],
    ) -> Result<TsPasswordCreds, AuthError> {
        let req = TsRequest::decode_der(msg_der)?;
        let sealed = req
            .auth_info
            .as_deref()
            .ok_or_else(|| AuthError::ProtocolError("missing authInfo".into()))?;
        let plain = unseal_authenticated(session_key, b"CREDSSP-AUTHINFO-V6", sealed)?;
        let ts_creds = TsCredentials::decode_der(&plain)?;
        if ts_creds.cred_type != 1 {
            return Err(AuthError::ProtocolError(format!(
                "unsupported TSCredentials credType {}",
                ts_creds.cred_type
            )));
        }
        TsPasswordCreds::decode_der(&ts_creds.credentials)
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md4_and_nt_hash_match_rfc1320_and_windows_vectors() {
        // RFC 1320 test vector: MD4("") = 31d6cfe0d16ae931b73c59d7e0c089c0
        let empty = md4(b"");
        assert_eq!(
            empty,
            [
                0x31, 0xd6, 0xcf, 0xe0, 0xd1, 0x6a, 0xe9, 0x31,
                0xb7, 0x3c, 0x59, 0xd7, 0xe0, 0xc0, 0x89, 0xc0
            ]
        );
        // Windows NT hash of empty password is the same MD4("") vector.
        assert_eq!(compute_nt_hash(""), empty);
        // Well-known Windows NT hash of "Password" = a4f49c406510bdcab6824ee7c30fd852
        assert_eq!(
            compute_nt_hash("Password"),
            [
                0xa4, 0xf4, 0x9c, 0x40, 0x65, 0x10, 0xbd, 0xca,
                0xb6, 0x82, 0x4e, 0xe7, 0xc3, 0x0f, 0xd8, 0x52
            ]
        );
    }

    #[test]
    fn kerberos_full_as_tgs_ap_flow_and_pac_sids() {
        let dom_sid = SecurityId::parse("S-1-5-21-1000-2000-3000").unwrap();
        let mut krb = KerberosPackage::new("CORP.LOCAL", "CORP", dom_sid.clone(), "krbtgt-secret!");
        krb.register_user("vida", "Vida Admin", "S3cr3t!", 1001, 513, vec![512, 513, 520]);
        krb.register_service("HTTP/web01.corp.local", "web01-svc-key");

        let now = 1_796_000_000;
        let tgt = krb.kinit("vida", "S3cr3t!", now).unwrap();
        assert_eq!(tgt.server.to_string_repr(), "krbtgt/CORP.LOCAL");
        assert_eq!(krb.klist().len(), 1);

        let svc = krb.request_service_ticket("HTTP/web01.corp.local", now + 5).unwrap();
        assert_eq!(svc.server.to_string_repr(), "HTTP/web01.corp.local");
        assert_eq!(krb.klist().len(), 2);

        let ap_req_der = krb.build_ap_req("HTTP/web01.corp.local", now + 10).unwrap();
        let verified = krb.verify_ap_req("HTTP/web01.corp.local", &ap_req_der, now + 12).unwrap();
        assert_eq!(verified.client.to_string_repr(), "vida");
        let pac = verified.pac.expect("PAC must be present");
        let sids = pac.all_sids();
        assert!(sids.contains(&dom_sid.with_rid(1001)));
        assert!(sids.contains(&dom_sid.with_rid(512)));
        assert!(sids.contains(&dom_sid.with_rid(520)));

        // Wrong password fails kinit.
        assert!(matches!(
            krb.kinit("vida", "wrong-pass", now),
            Err(AuthError::InvalidCredentials(_))
        ));

        // kdestroy clears ticket cache.
        assert_eq!(krb.kdestroy(), 2);
        assert!(krb.klist().is_empty());
    }

    #[test]
    fn msv1_0_interactive_network_batch_and_lockout() {
        let dom_sid = SecurityId::parse("S-1-5-21-555-666-777").unwrap();
        let mut msv = Msv1_0Package::new("VIBEOS-PC", dom_sid.clone());
        msv.lockout_threshold = 2;
        msv.add_user("vida", "Vida", "hunter2", 1001, 513, vec![512], 1000);

        // Interactive logon builds admin supplementary groups.
        let sess = msv
            .lsa_ap_logon_user_ex2(
                &MsvLogonRequest::Interactive {
                    domain: "VIBEOS-PC".into(),
                    username: "vida".into(),
                    password: "hunter2".into(),
                },
                2000,
            )
            .unwrap();
        assert_eq!(sess.user_sid, dom_sid.with_rid(1001));
        assert!(sess.groups.iter().any(|g| g.sid.to_string_repr() == "S-1-5-32-544"));
        assert!(sess.groups.iter().any(|g| g.sid.to_string_repr() == "S-1-5-4"));

        // Network logon using NTLMv2 proof.
        let nt_hash = compute_nt_hash("hunter2");
        let srv_chal = [1u8, 2, 3, 4, 5, 6, 7, 8];
        let cli_chal = [9u8, 10, 11, 12, 13, 14, 15, 16];
        let proof = compute_ntlm_proof(&nt_hash, "vida", "VIBEOS-PC", &srv_chal, &cli_chal);
        let net_sess = msv
            .lsa_ap_logon_user_ex2(
                &MsvLogonRequest::Network {
                    domain: "VIBEOS-PC".into(),
                    username: "vida".into(),
                    server_challenge: srv_chal,
                    client_challenge: cli_chal,
                    nt_proof_str: proof,
                },
                2010,
            )
            .unwrap();
        assert_eq!(net_sess.logon_type, LogonType::Network);
        assert!(net_sess.groups.iter().any(|g| g.sid.to_string_repr() == "S-1-5-2"));

        // Lockout after 2 bad password attempts.
        let bad_req = MsvLogonRequest::Batch {
            domain: "VIBEOS-PC".into(),
            username: "vida".into(),
            password: "nope".into(),
        };
        assert!(matches!(msv.lsa_ap_logon_user_ex2(&bad_req, 2020), Err(AuthError::InvalidCredentials(_))));
        assert!(matches!(msv.lsa_ap_logon_user_ex2(&bad_req, 2021), Err(AuthError::InvalidCredentials(_))));
        assert!(matches!(msv.lsa_ap_logon_user_ex2(&bad_req, 2022), Err(AuthError::AccountLockedOut(_))));

        msv.unlock_account("vida").unwrap();
        assert!(msv.logoff_session(sess.logon_id));
        assert_eq!(msv.active_session_count(), 1);
    }

    #[test]
    fn credssp_tsrequest_v6_roundtrip_and_binding() {
        let session_key = [0x42u8; 32];
        let server_pub_key = b"RSA-SPKI-SERVER-PUBKEY-BYTES";
        let client_nonce = [0xABu8; 32];

        let client_msg = CredSsp::build_pub_key_auth_message(
            b"SPNEGO-KRB5-TOKEN".to_vec(),
            &session_key,
            server_pub_key,
            client_nonce,
        );
        let server_reply =
            CredSsp::verify_client_and_reply(&client_msg, &session_key, server_pub_key).unwrap();
        let parsed_reply = TsRequest::decode_der(&server_reply).unwrap();
        assert_eq!(parsed_reply.version, CREDSSP_VERSION_6);
        assert!(parsed_reply.pub_key_auth.is_some());

        let creds = TsPasswordCreds {
            domain_name: "CORP".into(),
            user_name: "vida".into(),
            password: "S3cr3t!".into(),
        };
        let auth_info_der = CredSsp::build_auth_info_message(&session_key, &creds);
        let decoded = CredSsp::extract_password_creds(&auth_info_der, &session_key).unwrap();
        assert_eq!(decoded, creds);
    }
}
