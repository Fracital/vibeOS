use std::collections::BTreeMap;

use super::net_providers::{
    ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER,
    ERROR_NOT_SUPPORTED,
};

// ============================================================================
// 1. MsAsn1Codec (msasn1.dll) - Real DER/BER ASN.1 Encoder & Decoder
// ============================================================================

pub const TAG_BOOLEAN: u8 = 0x01;
pub const TAG_INTEGER: u8 = 0x02;
pub const TAG_OCTET_STRING: u8 = 0x04;
pub const TAG_NULL: u8 = 0x05;
pub const TAG_OBJECT_IDENTIFIER: u8 = 0x06;
pub const TAG_UTF8_STRING: u8 = 0x0C;
pub const TAG_SEQUENCE: u8 = 0x30;
pub const TAG_SET: u8 = 0x31;

const MAX_ASN1_DEPTH: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Asn1Error {
    UnexpectedEof,
    InvalidLength,
    InvalidOid,
    InvalidUtf8,
    UnsupportedTag(u8),
    TrailingBytes,
    DepthLimitExceeded,
    InvalidContextTag(u8),
    IndefiniteLengthNotAllowed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContextContent {
    Primitive(Vec<u8>),
    Constructed(Vec<Asn1Value>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Asn1Value {
    Boolean(bool),
    Integer(Vec<u8>),
    OctetString(Vec<u8>),
    Null,
    ObjectIdentifier(Vec<u32>),
    Utf8String(String),
    Sequence(Vec<Asn1Value>),
    Set(Vec<Asn1Value>),
    ContextSpecific {
        tag_number: u8,
        content: ContextContent,
    },
}

impl Asn1Value {
    /// Encodes a signed 64-bit integer into minimal big-endian two's complement bytes.
    pub fn from_i64(value: i64) -> Self {
        let raw = value.to_be_bytes();
        let mut start = 0usize;
        if value >= 0 {
            while start < raw.len() - 1 && raw[start] == 0x00 && (raw[start + 1] & 0x80) == 0 {
                start += 1;
            }
        } else {
            while start < raw.len() - 1 && raw[start] == 0xFF && (raw[start + 1] & 0x80) != 0 {
                start += 1;
            }
        }
        Asn1Value::Integer(raw[start..].to_vec())
    }

    pub fn as_i64(&self) -> Option<i64> {
        let bytes = match self {
            Asn1Value::Integer(b) if !b.is_empty() && b.len() <= 8 => b,
            _ => return None,
        };
        let negative = (bytes[0] & 0x80) != 0;
        let mut acc: i64 = if negative { -1 } else { 0 };
        for &b in bytes {
            acc = (acc << 8) | i64::from(b);
        }
        Some(acc)
    }

    pub fn context_primitive(tag_number: u8, data: Vec<u8>) -> Self {
        Asn1Value::ContextSpecific {
            tag_number,
            content: ContextContent::Primitive(data),
        }
    }

    pub fn context_constructed(tag_number: u8, items: Vec<Asn1Value>) -> Self {
        Asn1Value::ContextSpecific {
            tag_number,
            content: ContextContent::Constructed(items),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct MsAsn1Codec;

impl MsAsn1Codec {
    pub fn new() -> Self {
        Self
    }

    /// Encodes an `Asn1Value` in strict DER format.
    pub fn encode_der(&self, value: &Asn1Value) -> Result<Vec<u8>, Asn1Error> {
        let mut out = Vec::new();
        Self::encode_into(value, &mut out, 0)?;
        Ok(out)
    }

    /// Decodes a BER-encoded ASN.1 element (supports definite and indefinite lengths).
    pub fn decode_ber(&self, input: &[u8]) -> Result<Asn1Value, Asn1Error> {
        let (val, consumed) = Self::decode_at(input, true, 0)?;
        if consumed != input.len() {
            return Err(Asn1Error::TrailingBytes);
        }
        Ok(val)
    }

    /// Decodes a strict DER-encoded ASN.1 element (rejects indefinite lengths).
    pub fn decode_der(&self, input: &[u8]) -> Result<Asn1Value, Asn1Error> {
        let (val, consumed) = Self::decode_at(input, false, 0)?;
        if consumed != input.len() {
            return Err(Asn1Error::TrailingBytes);
        }
        Ok(val)
    }

    fn encode_length(len: usize, out: &mut Vec<u8>) {
        if len < 0x80 {
            out.push(len as u8);
        } else {
            let bytes = len.to_be_bytes();
            let first_non_zero = bytes
                .iter()
                .position(|&b| b != 0)
                .unwrap_or(bytes.len() - 1);
            let slice = &bytes[first_non_zero..];
            out.push(0x80 | (slice.len() as u8));
            out.extend_from_slice(slice);
        }
    }

    fn encode_oid_body(arcs: &[u32]) -> Result<Vec<u8>, Asn1Error> {
        if arcs.len() < 2 {
            return Err(Asn1Error::InvalidOid);
        }
        let first = arcs[0];
        let second = arcs[1];
        if first > 2 || (first < 2 && second >= 40) {
            return Err(Asn1Error::InvalidOid);
        }
        let combined = first
            .checked_mul(40)
            .and_then(|v| v.checked_add(second))
            .ok_or(Asn1Error::InvalidOid)?;
        let mut body = Vec::new();
        Self::encode_base128(combined, &mut body);
        for &arc in &arcs[2..] {
            Self::encode_base128(arc, &mut body);
        }
        Ok(body)
    }

    fn encode_base128(mut value: u32, out: &mut Vec<u8>) {
        let mut stack = [0u8; 5];
        let mut count = 0usize;
        stack[count] = (value & 0x7F) as u8;
        count += 1;
        value >>= 7;
        while value > 0 {
            stack[count] = ((value & 0x7F) as u8) | 0x80;
            count += 1;
            value >>= 7;
        }
        for i in (0..count).rev() {
            out.push(stack[i]);
        }
    }

    fn decode_oid_body(bytes: &[u8]) -> Result<Vec<u32>, Asn1Error> {
        if bytes.is_empty() {
            return Err(Asn1Error::InvalidOid);
        }
        let mut arcs = Vec::new();
        let mut idx = 0usize;
        while idx < bytes.len() {
            let mut val: u32 = 0;
            let mut steps = 0usize;
            loop {
                if idx >= bytes.len() {
                    return Err(Asn1Error::InvalidOid);
                }
                let b = bytes[idx];
                idx += 1;
                if steps == 0 && b == 0x80 {
                    // Non-minimal leading zero in base-128 VLQ
                    return Err(Asn1Error::InvalidOid);
                }
                steps += 1;
                if steps > 5 {
                    return Err(Asn1Error::InvalidOid);
                }
                val = val
                    .checked_shl(7)
                    .ok_or(Asn1Error::InvalidOid)?
                    | u32::from(b & 0x7F);
                if (b & 0x80) == 0 {
                    break;
                }
            }
            if arcs.is_empty() {
                if val < 40 {
                    arcs.push(0);
                    arcs.push(val);
                } else if val < 80 {
                    arcs.push(1);
                    arcs.push(val - 40);
                } else {
                    arcs.push(2);
                    arcs.push(val - 80);
                }
            } else {
                arcs.push(val);
            }
        }
        if arcs.len() < 2 {
            return Err(Asn1Error::InvalidOid);
        }
        Ok(arcs)
    }

    fn normalize_integer_bytes(bytes: &[u8]) -> Vec<u8> {
        if bytes.is_empty() {
            return vec![0];
        }
        let mut start = 0usize;
        while start + 1 < bytes.len() {
            if bytes[start] == 0x00 && (bytes[start + 1] & 0x80) == 0 {
                start += 1;
            } else if bytes[start] == 0xFF && (bytes[start + 1] & 0x80) != 0 {
                start += 1;
            } else {
                break;
            }
        }
        bytes[start..].to_vec()
    }

    fn encode_into(value: &Asn1Value, out: &mut Vec<u8>, depth: usize) -> Result<(), Asn1Error> {
        if depth > MAX_ASN1_DEPTH {
            return Err(Asn1Error::DepthLimitExceeded);
        }
        match value {
            Asn1Value::Boolean(b) => {
                out.push(TAG_BOOLEAN);
                out.push(1);
                out.push(if *b { 0xFF } else { 0x00 });
            }
            Asn1Value::Integer(bytes) => {
                let norm = Self::normalize_integer_bytes(bytes);
                out.push(TAG_INTEGER);
                Self::encode_length(norm.len(), out);
                out.extend_from_slice(&norm);
            }
            Asn1Value::OctetString(bytes) => {
                out.push(TAG_OCTET_STRING);
                Self::encode_length(bytes.len(), out);
                out.extend_from_slice(bytes);
            }
            Asn1Value::Null => {
                out.push(TAG_NULL);
                out.push(0);
            }
            Asn1Value::ObjectIdentifier(arcs) => {
                let body = Self::encode_oid_body(arcs)?;
                out.push(TAG_OBJECT_IDENTIFIER);
                Self::encode_length(body.len(), out);
                out.extend_from_slice(&body);
            }
            Asn1Value::Utf8String(s) => {
                let bytes = s.as_bytes();
                out.push(TAG_UTF8_STRING);
                Self::encode_length(bytes.len(), out);
                out.extend_from_slice(bytes);
            }
            Asn1Value::Sequence(items) => {
                let mut body = Vec::new();
                for item in items {
                    Self::encode_into(item, &mut body, depth + 1)?;
                }
                out.push(TAG_SEQUENCE);
                Self::encode_length(body.len(), out);
                out.extend_from_slice(&body);
            }
            Asn1Value::Set(items) => {
                let mut encoded_items = Vec::with_capacity(items.len());
                for item in items {
                    let mut buf = Vec::new();
                    Self::encode_into(item, &mut buf, depth + 1)?;
                    encoded_items.push(buf);
                }
                // DER canonical order for SET elements is lexicographical by encoded bytes
                encoded_items.sort();
                let total_len: usize = encoded_items.iter().map(|b| b.len()).sum();
                out.push(TAG_SET);
                Self::encode_length(total_len, out);
                for buf in encoded_items {
                    out.extend_from_slice(&buf);
                }
            }
            Asn1Value::ContextSpecific {
                tag_number,
                content,
            } => {
                if *tag_number > 30 {
                    return Err(Asn1Error::InvalidContextTag(*tag_number));
                }
                match content {
                    ContextContent::Primitive(data) => {
                        out.push(0x80 | *tag_number);
                        Self::encode_length(data.len(), out);
                        out.extend_from_slice(data);
                    }
                    ContextContent::Constructed(items) => {
                        let mut body = Vec::new();
                        for item in items {
                            Self::encode_into(item, &mut body, depth + 1)?;
                        }
                        out.push(0xA0 | *tag_number);
                        Self::encode_length(body.len(), out);
                        out.extend_from_slice(&body);
                    }
                }
            }
        }
        Ok(())
    }

    fn decode_length(input: &[u8], allow_ber: bool) -> Result<(Option<usize>, usize), Asn1Error> {
        if input.is_empty() {
            return Err(Asn1Error::UnexpectedEof);
        }
        let first = input[0];
        if (first & 0x80) == 0 {
            return Ok((Some(usize::from(first)), 1));
        }
        let num_bytes = usize::from(first & 0x7F);
        if num_bytes == 0 {
            if allow_ber {
                return Ok((None, 1));
            }
            return Err(Asn1Error::IndefiniteLengthNotAllowed);
        }
        if num_bytes > 8 || input.len() < 1 + num_bytes {
            return Err(Asn1Error::InvalidLength);
        }
        let mut len: usize = 0;
        for &b in &input[1..1 + num_bytes] {
            len = len
                .checked_shl(8)
                .ok_or(Asn1Error::InvalidLength)?
                | usize::from(b);
        }
        Ok((Some(len), 1 + num_bytes))
    }

    fn decode_children_definite(
        slice: &[u8],
        allow_ber: bool,
        depth: usize,
    ) -> Result<Vec<Asn1Value>, Asn1Error> {
        let mut items = Vec::new();
        let mut pos = 0usize;
        while pos < slice.len() {
            let (item, consumed) = Self::decode_at(&slice[pos..], allow_ber, depth + 1)?;
            items.push(item);
            pos += consumed;
        }
        Ok(items)
    }

    fn decode_children_indefinite(
        slice: &[u8],
        allow_ber: bool,
        depth: usize,
    ) -> Result<(Vec<Asn1Value>, usize), Asn1Error> {
        let mut items = Vec::new();
        let mut pos = 0usize;
        loop {
            if pos + 2 <= slice.len() && slice[pos] == 0x00 && slice[pos + 1] == 0x00 {
                return Ok((items, pos + 2));
            }
            if pos >= slice.len() {
                return Err(Asn1Error::UnexpectedEof);
            }
            let (item, consumed) = Self::decode_at(&slice[pos..], allow_ber, depth + 1)?;
            items.push(item);
            pos += consumed;
        }
    }

    fn decode_at(
        input: &[u8],
        allow_ber: bool,
        depth: usize,
    ) -> Result<(Asn1Value, usize), Asn1Error> {
        if depth > MAX_ASN1_DEPTH {
            return Err(Asn1Error::DepthLimitExceeded);
        }
        if input.is_empty() {
            return Err(Asn1Error::UnexpectedEof);
        }
        let tag = input[0];
        let (opt_len, len_bytes) = Self::decode_length(&input[1..], allow_ber)?;
        let body_start = 1 + len_bytes;
        let is_constructed = (tag & 0x20) != 0;
        let tag_class = tag & 0xC0;

        if opt_len.is_none() {
            if !is_constructed {
                return Err(Asn1Error::InvalidLength);
            }
            let (items, body_consumed) =
                Self::decode_children_indefinite(&input[body_start..], allow_ber, depth)?;
            let total = body_start + body_consumed;
            let val = match tag {
                TAG_SEQUENCE => Asn1Value::Sequence(items),
                TAG_SET => Asn1Value::Set(items),
                t if tag_class == 0x80 => {
                    let tag_number = t & 0x1F;
                    Asn1Value::ContextSpecific {
                        tag_number,
                        content: ContextContent::Constructed(items),
                    }
                }
                _ => return Err(Asn1Error::UnsupportedTag(tag)),
            };
            return Ok((val, total));
        }

        let len = opt_len.unwrap();
        let end = body_start.checked_add(len).ok_or(Asn1Error::InvalidLength)?;
        if end > input.len() {
            return Err(Asn1Error::UnexpectedEof);
        }
        let body = &input[body_start..end];

        let val = match tag {
            TAG_BOOLEAN => {
                if body.len() != 1 {
                    return Err(Asn1Error::InvalidLength);
                }
                Asn1Value::Boolean(body[0] != 0)
            }
            TAG_INTEGER => {
                if body.is_empty() {
                    return Err(Asn1Error::InvalidLength);
                }
                Asn1Value::Integer(body.to_vec())
            }
            TAG_OCTET_STRING => Asn1Value::OctetString(body.to_vec()),
            TAG_NULL => {
                if !body.is_empty() {
                    return Err(Asn1Error::InvalidLength);
                }
                Asn1Value::Null
            }
            TAG_OBJECT_IDENTIFIER => {
                let arcs = Self::decode_oid_body(body)?;
                Asn1Value::ObjectIdentifier(arcs)
            }
            TAG_UTF8_STRING => {
                let s = std::str::from_utf8(body).map_err(|_| Asn1Error::InvalidUtf8)?;
                Asn1Value::Utf8String(s.to_string())
            }
            TAG_SEQUENCE => {
                let items = Self::decode_children_definite(body, allow_ber, depth)?;
                Asn1Value::Sequence(items)
            }
            TAG_SET => {
                let items = Self::decode_children_definite(body, allow_ber, depth)?;
                Asn1Value::Set(items)
            }
            t if tag_class == 0x80 => {
                let tag_number = t & 0x1F;
                if is_constructed {
                    let items = Self::decode_children_definite(body, allow_ber, depth)?;
                    Asn1Value::ContextSpecific {
                        tag_number,
                        content: ContextContent::Constructed(items),
                    }
                } else {
                    Asn1Value::ContextSpecific {
                        tag_number,
                        content: ContextContent::Primitive(body.to_vec()),
                    }
                }
            }
            _ => return Err(Asn1Error::UnsupportedTag(tag)),
        };

        Ok((val, end))
    }
}

// ============================================================================
// Pure-Rust Cryptographic Hashes (SHA-256, SHA-1, MD5) for RsaEnhCsp
// ============================================================================

fn sha256_digest(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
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
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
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
                .wrapping_add(K[i])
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
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [
        0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0,
    ];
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
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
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
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn md5_digest(data: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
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
            let f = f
                .wrapping_add(a)
                .wrapping_add(K[i])
                .wrapping_add(m[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(f.rotate_left(S[i]));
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

// ============================================================================
// 2. RsaEnhCsp (rsaenh.dll + dssenh.dll + cryptsp.dll + ncrypt.dll + schannel.dll)
// ============================================================================

pub const PROV_RSA_FULL: u32 = 1;
pub const PROV_DSS_DH: u32 = 13;
pub const PROV_RSA_AES: u32 = 24;

pub const CALG_MD5: u32 = 0x8003;
pub const CALG_SHA1: u32 = 0x8004;
pub const CALG_SHA_256: u32 = 0x800C;
pub const CALG_3DES: u32 = 0x6603;
pub const CALG_AES_128: u32 = 0x660E;
pub const CALG_AES_256: u32 = 0x6610;

pub const HP_ALGID: u32 = 0x0001;
pub const HP_HASHVAL: u32 = 0x0002;
pub const HP_HASHSIZE: u32 = 0x0004;

pub const SP_PROT_TLS1_2_SERVER: u32 = 0x0000_0400;
pub const SP_PROT_TLS1_2_CLIENT: u32 = 0x0000_0800;
pub const SP_PROT_TLS1_3_SERVER: u32 = 0x0000_1000;
pub const SP_PROT_TLS1_3_CLIENT: u32 = 0x0000_2000;
pub const SECPKG_CRED_INBOUND: u32 = 0x0000_0001;
pub const SECPKG_CRED_OUTBOUND: u32 = 0x0000_0002;

#[derive(Debug, Clone)]
struct CspContext {
    _container: String,
    _provider_name: String,
    _prov_type: u32,
}

#[derive(Debug, Clone)]
struct HashObject {
    _h_prov: u64,
    alg_id: u32,
    buffer: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DerivedKeyRecord {
    pub handle: u64,
    pub alg_id: u32,
    pub key_bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NCryptKeyRecord {
    pub handle: u64,
    pub provider_handle: u64,
    pub alg_id: String,
    pub key_name: Option<String>,
    pub finalized: bool,
    pub material: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchannelCredHandle {
    pub lower: u64,
    pub upper: u64,
    pub package: String,
    pub principal: Option<String>,
    pub credential_use: u32,
    pub enabled_protocols: u32,
    pub tls12_enabled: bool,
    pub tls13_enabled: bool,
}

#[derive(Debug, Clone)]
pub struct RsaEnhCsp {
    next_handle: u64,
    prng_state: [u8; 32],
    prng_counter: u64,
    contexts: BTreeMap<u64, CspContext>,
    hashes: BTreeMap<u64, HashObject>,
    keys: BTreeMap<u64, DerivedKeyRecord>,
    ncrypt_providers: BTreeMap<u64, String>,
    ncrypt_keys: BTreeMap<u64, NCryptKeyRecord>,
    schannel_creds: BTreeMap<u64, SchannelCredHandle>,
}

impl Default for RsaEnhCsp {
    fn default() -> Self {
        Self::new()
    }
}

impl RsaEnhCsp {
    pub fn new() -> Self {
        Self {
            next_handle: 0x10000,
            prng_state: sha256_digest(b"vibeOS-RsaEnhCsp-DRBG-Seed-v1"),
            prng_counter: 0,
            contexts: BTreeMap::new(),
            hashes: BTreeMap::new(),
            keys: BTreeMap::new(),
            ncrypt_providers: BTreeMap::new(),
            ncrypt_keys: BTreeMap::new(),
            schannel_creds: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> u64 {
        let h = self.next_handle;
        self.next_handle += 1;
        h
    }

    fn next_random_bytes(&mut self, len: usize) -> Vec<u8> {
        let mut out = Vec::with_capacity(len);
        while out.len() < len {
            self.prng_counter = self.prng_counter.wrapping_add(1);
            let mut input = Vec::with_capacity(40);
            input.extend_from_slice(&self.prng_state);
            input.extend_from_slice(&self.prng_counter.to_le_bytes());
            let block = sha256_digest(&input);
            // Rekey state for forward secrecy
            let mut rekey = Vec::with_capacity(33);
            rekey.extend_from_slice(&block);
            rekey.push(0x01);
            self.prng_state = sha256_digest(&rekey);
            let need = (len - out.len()).min(block.len());
            out.extend_from_slice(&block[..need]);
        }
        out
    }

    /// Implements `CryptAcquireContextW` (rsaenh.dll / dssenh.dll / cryptsp.dll).
    pub fn crypt_acquire_context_w(
        &mut self,
        container: Option<&str>,
        provider: Option<&str>,
        prov_type: u32,
        _flags: u32,
    ) -> Result<u64, u32> {
        if !matches!(prov_type, PROV_RSA_FULL | PROV_DSS_DH | PROV_RSA_AES) {
            return Err(ERROR_NOT_SUPPORTED);
        }
        let default_prov = match prov_type {
            PROV_DSS_DH => "Microsoft Enhanced DSS and Diffie-Hellman Cryptographic Provider",
            PROV_RSA_AES => "Microsoft Enhanced RSA and AES Cryptographic Provider",
            _ => "Microsoft Enhanced Cryptographic Provider v1.0",
        };
        let handle = self.alloc_handle();
        self.contexts.insert(
            handle,
            CspContext {
                _container: container.unwrap_or("DefaultContainer").to_string(),
                _provider_name: provider.unwrap_or(default_prov).to_string(),
                _prov_type: prov_type,
            },
        );
        Ok(handle)
    }

    /// Implements `CryptReleaseContext`.
    pub fn crypt_release_context(&mut self, h_prov: u64) -> Result<(), u32> {
        self.contexts
            .remove(&h_prov)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    /// Implements `CryptCreateHash`.
    pub fn crypt_create_hash(&mut self, h_prov: u64, alg_id: u32) -> Result<u64, u32> {
        if !self.contexts.contains_key(&h_prov) {
            return Err(ERROR_INVALID_HANDLE);
        }
        if !matches!(alg_id, CALG_MD5 | CALG_SHA1 | CALG_SHA_256) {
            return Err(ERROR_NOT_SUPPORTED);
        }
        let handle = self.alloc_handle();
        self.hashes.insert(
            handle,
            HashObject {
                _h_prov: h_prov,
                alg_id,
                buffer: Vec::new(),
            },
        );
        Ok(handle)
    }

    /// Implements `CryptHashData`.
    pub fn crypt_hash_data(&mut self, h_hash: u64, data: &[u8]) -> Result<(), u32> {
        let obj = self.hashes.get_mut(&h_hash).ok_or(ERROR_INVALID_HANDLE)?;
        obj.buffer.extend_from_slice(data);
        Ok(())
    }

    fn compute_hash(obj: &HashObject) -> Vec<u8> {
        match obj.alg_id {
            CALG_MD5 => md5_digest(&obj.buffer).to_vec(),
            CALG_SHA1 => sha1_digest(&obj.buffer).to_vec(),
            CALG_SHA_256 => sha256_digest(&obj.buffer).to_vec(),
            _ => Vec::new(),
        }
    }

    /// Implements `CryptGetHashParam`.
    pub fn crypt_get_hash_param(&self, h_hash: u64, param: u32) -> Result<Vec<u8>, u32> {
        let obj = self.hashes.get(&h_hash).ok_or(ERROR_INVALID_HANDLE)?;
        match param {
            HP_ALGID => Ok(obj.alg_id.to_le_bytes().to_vec()),
            HP_HASHSIZE => {
                let sz: u32 = match obj.alg_id {
                    CALG_MD5 => 16,
                    CALG_SHA1 => 20,
                    CALG_SHA_256 => 32,
                    _ => return Err(ERROR_NOT_SUPPORTED),
                };
                Ok(sz.to_le_bytes().to_vec())
            }
            HP_HASHVAL => Ok(Self::compute_hash(obj)),
            _ => Err(ERROR_INVALID_PARAMETER),
        }
    }

    /// Implements `CryptDestroyHash`.
    pub fn crypt_destroy_hash(&mut self, h_hash: u64) -> Result<(), u32> {
        self.hashes
            .remove(&h_hash)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    /// Implements `CryptGenRandom`.
    pub fn crypt_gen_random(&mut self, h_prov: u64, len: usize) -> Result<Vec<u8>, u32> {
        if !self.contexts.contains_key(&h_prov) {
            return Err(ERROR_INVALID_HANDLE);
        }
        Ok(self.next_random_bytes(len))
    }

    /// Implements `CryptDeriveKey` (derives key material from a hash object).
    pub fn crypt_derive_key(
        &mut self,
        h_prov: u64,
        alg_id: u32,
        h_base_data: u64,
        _flags: u32,
    ) -> Result<u64, u32> {
        if !self.contexts.contains_key(&h_prov) {
            return Err(ERROR_INVALID_HANDLE);
        }
        let hash_obj = self.hashes.get(&h_base_data).ok_or(ERROR_INVALID_HANDLE)?;
        let digest = Self::compute_hash(hash_obj);
        let key_len = match alg_id {
            CALG_AES_128 => 16,
            CALG_3DES => 24,
            CALG_AES_256 => 32,
            _ => return Err(ERROR_NOT_SUPPORTED),
        };
        // Expand with SHA-256 if the base hash is shorter than the target key length
        let mut key_bytes = Vec::with_capacity(key_len);
        let mut block = digest;
        while key_bytes.len() < key_len {
            let take = (key_len - key_bytes.len()).min(block.len());
            key_bytes.extend_from_slice(&block[..take]);
            block = sha256_digest(&block).to_vec();
        }
        let handle = self.alloc_handle();
        self.keys.insert(
            handle,
            DerivedKeyRecord {
                handle,
                alg_id,
                key_bytes,
            },
        );
        Ok(handle)
    }

    pub fn get_derived_key(&self, h_key: u64) -> Option<&DerivedKeyRecord> {
        self.keys.get(&h_key)
    }

    /// Implements `NCryptOpenStorageProvider` (ncrypt.dll).
    pub fn ncrypt_open_storage_provider(
        &mut self,
        provider_name: Option<&str>,
    ) -> Result<u64, u32> {
        let name = provider_name
            .unwrap_or("Microsoft Software Key Storage Provider")
            .to_string();
        let handle = self.alloc_handle();
        self.ncrypt_providers.insert(handle, name);
        Ok(handle)
    }

    /// Implements `NCryptCreatePersistedKey` (ncrypt.dll).
    pub fn ncrypt_create_persisted_key(
        &mut self,
        h_provider: u64,
        alg_id: &str,
        key_name: Option<&str>,
        _flags: u32,
    ) -> Result<u64, u32> {
        if !self.ncrypt_providers.contains_key(&h_provider) {
            return Err(ERROR_INVALID_HANDLE);
        }
        if alg_id.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let handle = self.alloc_handle();
        let material = self.next_random_bytes(32);
        self.ncrypt_keys.insert(
            handle,
            NCryptKeyRecord {
                handle,
                provider_handle: h_provider,
                alg_id: alg_id.to_string(),
                key_name: key_name.map(|s| s.to_string()),
                finalized: false,
                material,
            },
        );
        Ok(handle)
    }

    /// Implements `NCryptFinalizeKey` (ncrypt.dll).
    pub fn ncrypt_finalize_key(&mut self, h_key: u64) -> Result<(), u32> {
        let key = self
            .ncrypt_keys
            .get_mut(&h_key)
            .ok_or(ERROR_INVALID_HANDLE)?;
        key.finalized = true;
        Ok(())
    }

    pub fn ncrypt_get_key_info(&self, h_key: u64) -> Option<&NCryptKeyRecord> {
        self.ncrypt_keys.get(&h_key)
    }

    /// Implements `AcquireCredentialsHandleW` for `schannel.dll` (TLS 1.2 / 1.3).
    pub fn acquire_credentials_handle_w(
        &mut self,
        principal: Option<&str>,
        package: &str,
        credential_use: u32,
        enabled_protocols: u32,
    ) -> Result<SchannelCredHandle, u32> {
        let pkg_lower = package.to_ascii_lowercase();
        if !pkg_lower.contains("schannel")
            && !pkg_lower.contains("unified security protocol")
        {
            return Err(ERROR_NOT_SUPPORTED);
        }
        if credential_use != SECPKG_CRED_INBOUND
            && credential_use != SECPKG_CRED_OUTBOUND
            && credential_use != (SECPKG_CRED_INBOUND | SECPKG_CRED_OUTBOUND)
        {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let effective = if enabled_protocols == 0 {
            SP_PROT_TLS1_2_CLIENT | SP_PROT_TLS1_3_CLIENT
        } else {
            enabled_protocols
        };
        let tls12_enabled = (effective & (SP_PROT_TLS1_2_CLIENT | SP_PROT_TLS1_2_SERVER)) != 0;
        let tls13_enabled = (effective & (SP_PROT_TLS1_3_CLIENT | SP_PROT_TLS1_3_SERVER)) != 0;
        let lower = self.alloc_handle();
        let upper = 0x5343_484E; // "SCHN"
        let cred = SchannelCredHandle {
            lower,
            upper,
            package: package.to_string(),
            principal: principal.map(|s| s.to_string()),
            credential_use,
            enabled_protocols: effective,
            tls12_enabled,
            tls13_enabled,
        };
        self.schannel_creds.insert(lower, cred.clone());
        Ok(cred)
    }
}

// ============================================================================
// 3. NetlogonSecHost (netlogon.dll, mspriv.dll, ntmarta.dll, scesrv.dll, samlib.dll)
// ============================================================================

pub const OWNER_SECURITY_INFORMATION: u32 = 0x0000_0001;
pub const GROUP_SECURITY_INFORMATION: u32 = 0x0000_0002;
pub const DACL_SECURITY_INFORMATION: u32 = 0x0000_0004;
pub const SACL_SECURITY_INFORMATION: u32 = 0x0000_0008;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SeObjectType {
    FileObject = 1,
    Service = 2,
    RegistryKey = 4,
    KernelObject = 6,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AceEntry {
    pub sid: String,
    pub access_mask: u32,
    pub allow: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityDescriptor {
    pub owner_sid: String,
    pub group_sid: String,
    pub dacl: Vec<AceEntry>,
    pub sacl: Vec<AceEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DsDomainControllerInfo {
    pub dc_name: String,
    pub dc_address: String,
    pub domain_name: String,
    pub dns_forest_name: String,
    pub flags: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SamUserInfo {
    pub rid: u32,
    pub username: String,
    pub full_name: String,
    pub admin_comment: String,
    pub account_control: u32,
    pub primary_group_rid: u32,
}

#[derive(Debug, Clone)]
enum SamHandleKind {
    Server,
    Domain,
    User(u32),
}

// Privilege table for mspriv.dll
const MSPRIV_TABLE: &[(&str, u64, &str)] = &[
    ("SeCreateTokenPrivilege", 2, "Create a token object"),
    ("SeAssignPrimaryTokenPrivilege", 3, "Replace a process level token"),
    ("SeLockMemoryPrivilege", 4, "Lock pages in memory"),
    ("SeIncreaseQuotaPrivilege", 5, "Adjust memory quotas for a process"),
    ("SeTcbPrivilege", 7, "Act as part of the operating system"),
    ("SeSecurityPrivilege", 8, "Manage auditing and security log"),
    ("SeTakeOwnershipPrivilege", 9, "Take ownership of files or other objects"),
    ("SeLoadDriverPrivilege", 10, "Load and unload device drivers"),
    ("SeSystemProfilePrivilege", 11, "Profile system performance"),
    ("SeSystemtimePrivilege", 12, "Change the system time"),
    ("SeBackupPrivilege", 17, "Back up files and directories"),
    ("SeRestorePrivilege", 18, "Restore files and directories"),
    ("SeShutdownPrivilege", 19, "Shut down the system"),
    ("SeDebugPrivilege", 20, "Debug programs"),
    ("SeAuditPrivilege", 21, "Generate security audits"),
    ("SeChangeNotifyPrivilege", 23, "Bypass traverse checking"),
    ("SeRemoteShutdownPrivilege", 24, "Force shutdown from a remote system"),
    ("SeManageVolumePrivilege", 28, "Perform volume maintenance tasks"),
    ("SeImpersonatePrivilege", 29, "Impersonate a client after authentication"),
];

#[derive(Debug, Clone)]
pub struct NetlogonSecHost {
    domain_name: String,
    dc_name: String,
    dc_address: String,
    security_objects: BTreeMap<(SeObjectType, String), SecurityDescriptor>,
    sce_policies: BTreeMap<String, String>,
    sam_domain_sid: String,
    sam_users: BTreeMap<u32, SamUserInfo>,
    next_sam_handle: u64,
    sam_handles: BTreeMap<u64, SamHandleKind>,
}

impl Default for NetlogonSecHost {
    fn default() -> Self {
        Self::new()
    }
}

impl NetlogonSecHost {
    pub fn new() -> Self {
        let mut security_objects = BTreeMap::new();
        security_objects.insert(
            (SeObjectType::FileObject, "C:\\WINDOWS".to_string()),
            SecurityDescriptor {
                owner_sid: "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
                    .to_string(),
                group_sid: "S-1-5-18".to_string(),
                dacl: vec![
                    AceEntry {
                        sid: "S-1-5-18".to_string(),
                        access_mask: 0x001F_01FF,
                        allow: true,
                    },
                    AceEntry {
                        sid: "S-1-5-32-544".to_string(),
                        access_mask: 0x001F_01FF,
                        allow: true,
                    },
                ],
                sacl: Vec::new(),
            },
        );

        let mut sce_policies = BTreeMap::new();
        sce_policies.insert("MinimumPasswordLength".to_string(), "8".to_string());
        sce_policies.insert("PasswordComplexity".to_string(), "1".to_string());
        sce_policies.insert("LockoutBadCount".to_string(), "5".to_string());
        sce_policies.insert("AuditLogonEvents".to_string(), "3".to_string());
        sce_policies.insert("EnableAdminAccount".to_string(), "1".to_string());

        let mut sam_users = BTreeMap::new();
        sam_users.insert(
            500,
            SamUserInfo {
                rid: 500,
                username: "Administrator".to_string(),
                full_name: "Built-in Administrator".to_string(),
                admin_comment: "Local administrator".to_string(),
                account_control: 0x0210,
                primary_group_rid: 513,
            },
        );
        sam_users.insert(
            501,
            SamUserInfo {
                rid: 501,
                username: "Guest".to_string(),
                full_name: "Guest".to_string(),
                admin_comment: "Built-in guest".to_string(),
                account_control: 0x0211,
                primary_group_rid: 514,
            },
        );
        sam_users.insert(
            1001,
            SamUserInfo {
                rid: 1001,
                username: "vibeUser".to_string(),
                full_name: "vibeOS User".to_string(),
                admin_comment: "Primary interactive account".to_string(),
                account_control: 0x0210,
                primary_group_rid: 513,
            },
        );

        Self {
            domain_name: "VIBEOS.LOCAL".to_string(),
            dc_name: "\\\\DC01.VIBEOS.LOCAL".to_string(),
            dc_address: "\\\\10.0.2.2".to_string(),
            security_objects,
            sce_policies,
            sam_domain_sid: "S-1-5-21-1982345678-1234567890-987654321".to_string(),
            sam_users,
            next_sam_handle: 0x5000,
            sam_handles: BTreeMap::new(),
        }
    }

    // ---- mspriv.dll ----

    pub fn lookup_privilege_display_name(&self, priv_name: &str) -> Option<&'static str> {
        MSPRIV_TABLE
            .iter()
            .find(|(name, _, _)| name.eq_ignore_ascii_case(priv_name))
            .map(|(_, _, display)| *display)
    }

    pub fn lookup_privilege_luid(&self, priv_name: &str) -> Option<u64> {
        MSPRIV_TABLE
            .iter()
            .find(|(name, _, _)| name.eq_ignore_ascii_case(priv_name))
            .map(|(_, luid, _)| *luid)
    }

    pub fn list_privileges(&self) -> Vec<(&'static str, u64, &'static str)> {
        MSPRIV_TABLE.to_vec()
    }

    // ---- netlogon.dll ----

    /// Implements `DsGetDcNameW` (netlogon.dll).
    pub fn ds_get_dc_name_w(
        &self,
        domain_name: Option<&str>,
    ) -> Result<DsDomainControllerInfo, u32> {
        let requested = domain_name.unwrap_or(&self.domain_name);
        if !requested.eq_ignore_ascii_case(&self.domain_name) && !requested.eq_ignore_ascii_case("VIBEOS") {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        Ok(DsDomainControllerInfo {
            dc_name: self.dc_name.clone(),
            dc_address: self.dc_address.clone(),
            domain_name: self.domain_name.clone(),
            dns_forest_name: self.domain_name.clone(),
            flags: 0x0000_00F1,
        })
    }

    /// Verifies the Netlogon secure channel status for a domain.
    pub fn net_logon_verify_secure_channel(&self, domain_name: &str) -> Result<bool, u32> {
        if domain_name.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        Ok(domain_name.eq_ignore_ascii_case(&self.domain_name)
            || domain_name.eq_ignore_ascii_case("VIBEOS"))
    }

    // ---- ntmarta.dll ----

    /// Implements `GetNamedSecurityInfoW` (ntmarta.dll).
    pub fn get_named_security_info_w(
        &self,
        object_name: &str,
        object_type: SeObjectType,
        sec_info: u32,
    ) -> Result<SecurityDescriptor, u32> {
        if object_name.is_empty() || sec_info == 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let key = (object_type, object_name.to_ascii_uppercase());
        let sd = self
            .security_objects
            .get(&key)
            .ok_or(ERROR_FILE_NOT_FOUND)?;
        Ok(SecurityDescriptor {
            owner_sid: if (sec_info & OWNER_SECURITY_INFORMATION) != 0 {
                sd.owner_sid.clone()
            } else {
                String::new()
            },
            group_sid: if (sec_info & GROUP_SECURITY_INFORMATION) != 0 {
                sd.group_sid.clone()
            } else {
                String::new()
            },
            dacl: if (sec_info & DACL_SECURITY_INFORMATION) != 0 {
                sd.dacl.clone()
            } else {
                Vec::new()
            },
            sacl: if (sec_info & SACL_SECURITY_INFORMATION) != 0 {
                sd.sacl.clone()
            } else {
                Vec::new()
            },
        })
    }

    /// Implements `SetNamedSecurityInfoW` (ntmarta.dll).
    #[allow(clippy::too_many_arguments)]
    pub fn set_named_security_info_w(
        &mut self,
        object_name: &str,
        object_type: SeObjectType,
        sec_info: u32,
        owner_sid: Option<String>,
        group_sid: Option<String>,
        dacl: Option<Vec<AceEntry>>,
        sacl: Option<Vec<AceEntry>>,
    ) -> Result<(), u32> {
        if object_name.is_empty() || sec_info == 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let key = (object_type, object_name.to_ascii_uppercase());
        let entry = self
            .security_objects
            .entry(key)
            .or_insert_with(|| SecurityDescriptor {
                owner_sid: "S-1-5-32-544".to_string(),
                group_sid: "S-1-5-32-544".to_string(),
                dacl: Vec::new(),
                sacl: Vec::new(),
            });
        if (sec_info & OWNER_SECURITY_INFORMATION) != 0 {
            if let Some(owner) = owner_sid {
                entry.owner_sid = owner;
            }
        }
        if (sec_info & GROUP_SECURITY_INFORMATION) != 0 {
            if let Some(group) = group_sid {
                entry.group_sid = group;
            }
        }
        if (sec_info & DACL_SECURITY_INFORMATION) != 0 {
            if let Some(list) = dacl {
                entry.dacl = list;
            }
        }
        if (sec_info & SACL_SECURITY_INFORMATION) != 0 {
            if let Some(list) = sacl {
                entry.sacl = list;
            }
        }
        Ok(())
    }

    // ---- scesrv.dll ----

    pub fn sce_get_policy(&self, key: &str) -> Option<&str> {
        self.sce_policies.get(key).map(|s| s.as_str())
    }

    pub fn sce_set_policy(&mut self, key: &str, value: &str) -> Result<(), u32> {
        if key.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.sce_policies.insert(key.to_string(), value.to_string());
        Ok(())
    }

    pub fn sce_configure_system_template(
        &mut self,
        entries: &[(&str, &str)],
    ) -> Result<usize, u32> {
        let mut applied = 0usize;
        for &(k, v) in entries {
            self.sce_set_policy(k, v)?;
            applied += 1;
        }
        Ok(applied)
    }

    // ---- samlib.dll ----

    fn alloc_sam_handle(&mut self, kind: SamHandleKind) -> u64 {
        let h = self.next_sam_handle;
        self.next_sam_handle += 1;
        self.sam_handles.insert(h, kind);
        h
    }

    pub fn sam_domain_sid(&self) -> &str {
        &self.sam_domain_sid
    }

    /// Implements `SamConnect` (samlib.dll).
    pub fn sam_connect(
        &mut self,
        _server_name: Option<&str>,
        desired_access: u32,
    ) -> Result<u64, u32> {
        if desired_access == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        Ok(self.alloc_sam_handle(SamHandleKind::Server))
    }

    /// Implements `SamOpenDomain` (samlib.dll).
    pub fn sam_open_domain(
        &mut self,
        server_handle: u64,
        desired_access: u32,
        domain_sid: &str,
    ) -> Result<u64, u32> {
        if desired_access == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        match self.sam_handles.get(&server_handle) {
            Some(SamHandleKind::Server) => {}
            _ => return Err(ERROR_INVALID_HANDLE),
        }
        if !domain_sid.eq_ignore_ascii_case(&self.sam_domain_sid) {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        Ok(self.alloc_sam_handle(SamHandleKind::Domain))
    }

    /// Implements `SamOpenUser` (samlib.dll).
    pub fn sam_open_user(
        &mut self,
        domain_handle: u64,
        desired_access: u32,
        user_rid: u32,
    ) -> Result<u64, u32> {
        if desired_access == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        match self.sam_handles.get(&domain_handle) {
            Some(SamHandleKind::Domain) => {}
            _ => return Err(ERROR_INVALID_HANDLE),
        }
        if !self.sam_users.contains_key(&user_rid) {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        Ok(self.alloc_sam_handle(SamHandleKind::User(user_rid)))
    }

    /// Implements `SamQueryInformationUser` (samlib.dll).
    pub fn sam_query_information_user(&self, user_handle: u64) -> Result<SamUserInfo, u32> {
        let rid = match self.sam_handles.get(&user_handle) {
            Some(SamHandleKind::User(rid)) => *rid,
            _ => return Err(ERROR_INVALID_HANDLE),
        };
        self.sam_users
            .get(&rid)
            .cloned()
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// Implements `SamCloseHandle` (samlib.dll).
    pub fn sam_close_handle(&mut self, handle: u64) -> Result<(), u32> {
        self.sam_handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }
}
