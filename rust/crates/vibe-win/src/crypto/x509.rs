//! Minimal zero-dependency ASN.1 DER TLV parser, X.509 certificate parser,
//! `crypt32.dll` Certificate Store (`ROOT`, `CA`, `MY`, `TRUSTEDPUBLISHER`),
//! and Authenticode `WinVerifyTrust` policy evaluator.

use std::collections::BTreeMap;

use super::hash::{sha1, sha256};
use super::{
    CERT_E_CHAINING, CERT_E_EXPIRED, CERT_E_UNTRUSTEDROOT, CRYPT_E_BAD_ENCODE, CRYPT_E_HASH_VALUE,
    CryptoError, STATUS_SUCCESS, TRUST_E_EXPLICIT_DISTRUST, TRUST_E_NOSIGNATURE, ct_eq,
};

/// `{00AAC56B-CD44-11d0-8CC2-00C04FC295EE}` (`WINTRUST_ACTION_GENERIC_VERIFY_V2`).
pub const WINTRUST_ACTION_GENERIC_VERIFY_V2: [u8; 16] = [
    0x6b, 0xc5, 0xaa, 0x00, 0x44, 0xcd, 0xd0, 0x11,
    0x8c, 0xc2, 0x00, 0xc0, 0x4f, 0xc2, 0x95, 0xee,
];

const OID_COMMON_NAME: &str = "2.5.4.3";
const OID_BASIC_CONSTRAINTS: &str = "2.5.29.19";

// ===========================================================================
// ASN.1 DER TLV Parser
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DerTagClass {
    Universal,
    Application,
    ContextSpecific,
    Private,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct DerTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl DerTime {
    /// Converts UTC civil date-time to Unix timestamp (seconds since 1970-01-01T00:00:00Z).
    pub fn to_unix_timestamp(self) -> i64 {
        let days = days_from_civil(self.year as i64, self.month as u32, self.day as u32);
        days * 86_400
            + (self.hour as i64) * 3_600
            + (self.minute as i64) * 60
            + (self.second as i64)
    }
}

/// Howard Hinnant's civil-to-days algorithm (days since 1970-01-01).
fn days_from_civil(mut y: i64, m: u32, d: u32) -> i64 {
    if m <= 2 {
        y -= 1;
    }
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + (d as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DerValue<'a> {
    Boolean(bool),
    Integer(&'a [u8]),
    BitString { unused_bits: u8, bytes: &'a [u8] },
    OctetString(&'a [u8]),
    Null,
    Oid(String),
    Utf8String(&'a str),
    PrintableString(&'a str),
    Ia5String(&'a str),
    UtcTime(DerTime),
    GeneralizedTime(DerTime),
    Sequence(Vec<DerElement<'a>>),
    Set(Vec<DerElement<'a>>),
    Context { tag: u32, constructed: bool, data: &'a [u8] },
    Other { tag: u32, constructed: bool, data: &'a [u8] },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DerElement<'a> {
    pub class: DerTagClass,
    pub constructed: bool,
    pub tag_number: u32,
    pub raw: &'a [u8],
    pub value: DerValue<'a>,
}

/// Parses a single DER TLV element from `input`, returning `(element, remainder)`.
pub fn parse_der(input: &[u8]) -> Result<(DerElement<'_>, &[u8]), CryptoError> {
    if input.is_empty() {
        return Err(CryptoError::BadEncoding("unexpected end of DER input"));
    }

    let first = input[0];
    let class = match first >> 6 {
        0 => DerTagClass::Universal,
        1 => DerTagClass::Application,
        2 => DerTagClass::ContextSpecific,
        _ => DerTagClass::Private,
    };
    let constructed = (first & 0x20) != 0;
    let mut pos = 1usize;

    let tag_number = if (first & 0x1F) == 0x1F {
        // High-tag-number form (base-128)
        let mut tag = 0u32;
        loop {
            if pos >= input.len() {
                return Err(CryptoError::BadEncoding("truncated DER high tag"));
            }
            let b = input[pos];
            pos += 1;
            tag = tag
                .checked_shl(7)
                .ok_or(CryptoError::BadEncoding("DER tag overflow"))?
                | u32::from(b & 0x7F);
            if (b & 0x80) == 0 {
                break;
            }
        }
        tag
    } else {
        u32::from(first & 0x1F)
    };

    if pos >= input.len() {
        return Err(CryptoError::BadEncoding("truncated DER length"));
    }

    let len_byte = input[pos];
    pos += 1;
    let length = if (len_byte & 0x80) == 0 {
        len_byte as usize
    } else {
        let count = (len_byte & 0x7F) as usize;
        if count == 0 || count > 4 {
            return Err(CryptoError::BadEncoding("indefinite or unsupported DER length"));
        }
        if pos + count > input.len() {
            return Err(CryptoError::BadEncoding("truncated DER long length"));
        }
        let mut l = 0usize;
        for &b in &input[pos..pos + count] {
            l = (l << 8) | (b as usize);
        }
        pos += count;
        l
    };

    let end = pos
        .checked_add(length)
        .ok_or(CryptoError::BadEncoding("DER length overflow"))?;
    if end > input.len() {
        return Err(CryptoError::BadEncoding("DER value exceeds input buffer"));
    }

    let content = &input[pos..end];
    let raw = &input[..end];
    let rest = &input[end..];

    let value = match class {
        DerTagClass::ContextSpecific => DerValue::Context {
            tag: tag_number,
            constructed,
            data: content,
        },
        DerTagClass::Universal => match tag_number {
            0x01 => {
                if content.len() != 1 {
                    return Err(CryptoError::BadEncoding("invalid BOOLEAN length"));
                }
                DerValue::Boolean(content[0] != 0)
            }
            0x02 => {
                if content.is_empty() {
                    return Err(CryptoError::BadEncoding("empty INTEGER"));
                }
                DerValue::Integer(content)
            }
            0x03 => {
                if content.is_empty() {
                    return Err(CryptoError::BadEncoding("empty BIT STRING"));
                }
                let unused_bits = content[0];
                if unused_bits > 7 {
                    return Err(CryptoError::BadEncoding("invalid BIT STRING unused bits"));
                }
                DerValue::BitString {
                    unused_bits,
                    bytes: &content[1..],
                }
            }
            0x04 => DerValue::OctetString(content),
            0x05 => {
                if !content.is_empty() {
                    return Err(CryptoError::BadEncoding("non-empty NULL"));
                }
                DerValue::Null
            }
            0x06 => DerValue::Oid(decode_oid(content)?),
            0x0C => {
                let s = std::str::from_utf8(content)
                    .map_err(|_| CryptoError::BadEncoding("invalid UTF8String"))?;
                DerValue::Utf8String(s)
            }
            0x13 => {
                let s = std::str::from_utf8(content)
                    .map_err(|_| CryptoError::BadEncoding("invalid PrintableString"))?;
                DerValue::PrintableString(s)
            }
            0x16 => {
                let s = std::str::from_utf8(content)
                    .map_err(|_| CryptoError::BadEncoding("invalid IA5String"))?;
                DerValue::Ia5String(s)
            }
            0x17 => DerValue::UtcTime(parse_utc_time(content)?),
            0x18 => DerValue::GeneralizedTime(parse_generalized_time(content)?),
            0x10 if constructed => DerValue::Sequence(parse_der_children(content)?),
            0x11 if constructed => DerValue::Set(parse_der_children(content)?),
            _ => DerValue::Other {
                tag: tag_number,
                constructed,
                data: content,
            },
        },
        _ => DerValue::Other {
            tag: tag_number,
            constructed,
            data: content,
        },
    };

    Ok((
        DerElement {
            class,
            constructed,
            tag_number,
            raw,
            value,
        },
        rest,
    ))
}

fn parse_der_children(mut buf: &[u8]) -> Result<Vec<DerElement<'_>>, CryptoError> {
    let mut items = Vec::new();
    while !buf.is_empty() {
        let (el, rest) = parse_der(buf)?;
        items.push(el);
        buf = rest;
    }
    Ok(items)
}

fn decode_oid(bytes: &[u8]) -> Result<String, CryptoError> {
    if bytes.is_empty() {
        return Err(CryptoError::BadEncoding("empty OID"));
    }
    let first = bytes[0];
    let (arc0, arc1) = if first < 40 {
        (0u32, u32::from(first))
    } else if first < 80 {
        (1u32, u32::from(first - 40))
    } else {
        (2u32, u32::from(first - 80))
    };

    let mut out = format!("{arc0}.{arc1}");
    let mut val = 0u64;
    let mut in_arc = false;

    for &b in &bytes[1..] {
        val = val
            .checked_shl(7)
            .ok_or(CryptoError::BadEncoding("OID arc overflow"))?
            | u64::from(b & 0x7F);
        in_arc = true;
        if (b & 0x80) == 0 {
            use std::fmt::Write;
            let _ = write!(&mut out, ".{val}");
            val = 0;
            in_arc = false;
        }
    }
    if in_arc {
        return Err(CryptoError::BadEncoding("truncated OID arc"));
    }
    Ok(out)
}

fn parse_2_digits(b: &[u8]) -> Result<u8, CryptoError> {
    if b.len() < 2 || !b[0].is_ascii_digit() || !b[1].is_ascii_digit() {
        return Err(CryptoError::BadEncoding("invalid DER time digits"));
    }
    Ok((b[0] - b'0') * 10 + (b[1] - b'0'))
}

fn parse_utc_time(bytes: &[u8]) -> Result<DerTime, CryptoError> {
    // Format: YYMMDDHHMMSSZ (13 bytes)
    if bytes.len() != 13 || bytes[12] != b'Z' {
        return Err(CryptoError::BadEncoding("invalid UTCTime format"));
    }
    let yy = u16::from(parse_2_digits(&bytes[0..2])?);
    // RFC 5280 Section 4.1.2.5.1: 50-99 => 1950-1999, 00-49 => 2000-2049
    let year = if yy >= 50 { 1900 + yy } else { 2000 + yy };
    Ok(DerTime {
        year,
        month: parse_2_digits(&bytes[2..4])?,
        day: parse_2_digits(&bytes[4..6])?,
        hour: parse_2_digits(&bytes[6..8])?,
        minute: parse_2_digits(&bytes[8..10])?,
        second: parse_2_digits(&bytes[10..12])?,
    })
}

fn parse_generalized_time(bytes: &[u8]) -> Result<DerTime, CryptoError> {
    // Format: YYYYMMDDHHMMSSZ (15 bytes)
    if bytes.len() != 15 || bytes[14] != b'Z' {
        return Err(CryptoError::BadEncoding("invalid GeneralizedTime format"));
    }
    let hi = u16::from(parse_2_digits(&bytes[0..2])?);
    let lo = u16::from(parse_2_digits(&bytes[2..4])?);
    Ok(DerTime {
        year: hi * 100 + lo,
        month: parse_2_digits(&bytes[4..6])?,
        day: parse_2_digits(&bytes[6..8])?,
        hour: parse_2_digits(&bytes[8..10])?,
        minute: parse_2_digits(&bytes[10..12])?,
        second: parse_2_digits(&bytes[12..14])?,
    })
}

// ===========================================================================
// Minimal DER Encoder helpers (for building certificates & tests)
// ===========================================================================

pub fn der_encode_tlv(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(content.len() + 6);
    out.push(tag);
    let len = content.len();
    if len < 0x80 {
        out.push(len as u8);
    } else if len <= 0xFF {
        out.push(0x81);
        out.push(len as u8);
    } else if len <= 0xFFFF {
        out.push(0x82);
        out.push((len >> 8) as u8);
        out.push((len & 0xFF) as u8);
    } else {
        out.push(0x83);
        out.push((len >> 16) as u8);
        out.push(((len >> 8) & 0xFF) as u8);
        out.push((len & 0xFF) as u8);
    }
    out.extend_from_slice(content);
    out
}

pub fn der_encode_oid(arcs: &[u32]) -> Vec<u8> {
    assert!(arcs.len() >= 2);
    let mut content = Vec::new();
    content.push((arcs[0] * 40 + arcs[1]) as u8);
    for &arc in &arcs[2..] {
        if arc == 0 {
            content.push(0);
            continue;
        }
        let mut tmp = Vec::new();
        let mut v = arc;
        while v > 0 {
            tmp.push((v & 0x7F) as u8);
            v >>= 7;
        }
        for i in (0..tmp.len()).rev() {
            let b = if i == 0 { tmp[i] } else { tmp[i] | 0x80 };
            content.push(b);
        }
    }
    der_encode_tlv(0x06, &content)
}

// ===========================================================================
// X.509 Certificate Parser
// ===========================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertificateInfo {
    pub version: u8,
    pub serial_number: Vec<u8>,
    pub signature_algorithm_oid: String,
    pub issuer_cn: Option<String>,
    pub issuer_rdns: Vec<(String, String)>,
    pub subject_cn: Option<String>,
    pub subject_rdns: Vec<(String, String)>,
    pub not_before: DerTime,
    pub not_after: DerTime,
    pub subject_public_key_alg_oid: String,
    pub subject_public_key: Vec<u8>,
    pub is_ca: bool,
    pub sha1_thumbprint: [u8; 20],
    pub sha256_thumbprint: [u8; 32],
    pub raw_der: Vec<u8>,
}

impl CertificateInfo {
    pub fn is_valid_at(&self, unix_time: i64) -> bool {
        unix_time >= self.not_before.to_unix_timestamp()
            && unix_time <= self.not_after.to_unix_timestamp()
    }

    pub fn is_self_issued(&self) -> bool {
        self.subject_rdns == self.issuer_rdns && !self.subject_rdns.is_empty()
    }
}

fn extract_time(el: &DerElement<'_>) -> Result<DerTime, CryptoError> {
    match el.value {
        DerValue::UtcTime(t) | DerValue::GeneralizedTime(t) => Ok(t),
        _ => Err(CryptoError::BadEncoding("expected UTCTime or GeneralizedTime")),
    }
}

fn extract_name_rdns(el: &DerElement<'_>) -> Result<(Option<String>, Vec<(String, String)>), CryptoError> {
    let seq = match &el.value {
        DerValue::Sequence(items) => items,
        _ => return Err(CryptoError::BadEncoding("X.509 Name must be SEQUENCE")),
    };

    let mut rdns = Vec::new();
    let mut cn = None;

    for rdn in seq {
        let set_items = match &rdn.value {
            DerValue::Set(items) => items,
            _ => continue,
        };
        for atv in set_items {
            let pair = match &atv.value {
                DerValue::Sequence(items) if items.len() >= 2 => items,
                _ => continue,
            };
            let oid = match &pair[0].value {
                DerValue::Oid(o) => o.clone(),
                _ => continue,
            };
            let val = match &pair[1].value {
                DerValue::Utf8String(s)
                | DerValue::PrintableString(s)
                | DerValue::Ia5String(s) => (*s).to_string(),
                DerValue::OctetString(b) => String::from_utf8_lossy(b).into_owned(),
                _ => continue,
            };
            if oid == OID_COMMON_NAME && cn.is_none() {
                cn = Some(val.clone());
            }
            rdns.push((oid, val));
        }
    }

    Ok((cn, rdns))
}

fn extract_alg_oid(el: &DerElement<'_>) -> Result<String, CryptoError> {
    let items = match &el.value {
        DerValue::Sequence(items) if !items.is_empty() => items,
        _ => return Err(CryptoError::BadEncoding("AlgorithmIdentifier must be SEQUENCE")),
    };
    match &items[0].value {
        DerValue::Oid(oid) => Ok(oid.clone()),
        _ => Err(CryptoError::BadEncoding("AlgorithmIdentifier missing OID")),
    }
}

fn parse_basic_constraints_is_ca(ext_wrapper_data: &[u8]) -> bool {
    let Ok((seq_el, _)) = parse_der(ext_wrapper_data) else {
        return false;
    };
    let DerValue::Sequence(exts) = seq_el.value else {
        return false;
    };
    for ext in exts {
        let DerValue::Sequence(fields) = ext.value else {
            continue;
        };
        if fields.len() < 2 {
            continue;
        }
        let DerValue::Oid(ref oid) = fields[0].value else {
            continue;
        };
        if oid != OID_BASIC_CONSTRAINTS {
            continue;
        }
        let octets = match fields.last().map(|f| &f.value) {
            Some(DerValue::OctetString(b)) => b,
            _ => continue,
        };
        if let Ok((bc_el, _)) = parse_der(octets) {
            if let DerValue::Sequence(bc_fields) = bc_el.value {
                if let Some(first) = bc_fields.first() {
                    if let DerValue::Boolean(is_ca) = first.value {
                        return is_ca;
                    }
                }
            }
        }
    }
    false
}

/// Parses an ASN.1 DER encoded X.509 certificate into [`CertificateInfo`].
pub fn parse_x509_der(der: &[u8]) -> Result<CertificateInfo, CryptoError> {
    let (cert_el, rest) = parse_der(der)?;
    if !rest.is_empty() {
        return Err(CryptoError::BadEncoding("trailing bytes after X.509 certificate"));
    }

    let cert_fields = match cert_el.value {
        DerValue::Sequence(items) if items.len() >= 3 => items,
        _ => return Err(CryptoError::BadEncoding("X.509 Certificate must be 3-element SEQUENCE")),
    };

    let tbs_fields = match &cert_fields[0].value {
        DerValue::Sequence(items) => items,
        _ => return Err(CryptoError::BadEncoding("TBSCertificate must be SEQUENCE")),
    };

    let mut idx = 0usize;
    let version = match tbs_fields.get(idx).map(|e| &e.value) {
        Some(DerValue::Context {
            tag: 0,
            constructed: true,
            data,
        }) => {
            idx += 1;
            let (ver_el, _) = parse_der(data)?;
            match ver_el.value {
                DerValue::Integer(b) if b.len() == 1 => b[0].saturating_add(1),
                _ => return Err(CryptoError::BadEncoding("invalid X.509 version")),
            }
        }
        _ => 1, // Default X.509 v1 when [0] EXPLICIT version is omitted
    };

    if tbs_fields.len() < idx + 6 {
        return Err(CryptoError::BadEncoding("TBSCertificate missing mandatory fields"));
    }

    let serial_number = match tbs_fields[idx].value {
        DerValue::Integer(b) => b.to_vec(),
        _ => return Err(CryptoError::BadEncoding("serialNumber must be INTEGER")),
    };

    let signature_algorithm_oid = extract_alg_oid(&tbs_fields[idx + 1])?;
    let (issuer_cn, issuer_rdns) = extract_name_rdns(&tbs_fields[idx + 2])?;

    let (not_before, not_after) = match &tbs_fields[idx + 3].value {
        DerValue::Sequence(times) if times.len() == 2 => {
            (extract_time(&times[0])?, extract_time(&times[1])?)
        }
        _ => return Err(CryptoError::BadEncoding("Validity must be 2-element SEQUENCE")),
    };

    let (subject_cn, subject_rdns) = extract_name_rdns(&tbs_fields[idx + 4])?;

    let (subject_public_key_alg_oid, subject_public_key) = match &tbs_fields[idx + 5].value {
        DerValue::Sequence(spki) if spki.len() >= 2 => {
            let alg = extract_alg_oid(&spki[0])?;
            let pk = match spki[1].value {
                DerValue::BitString { bytes, .. } => bytes.to_vec(),
                _ => return Err(CryptoError::BadEncoding("subjectPublicKey must be BIT STRING")),
            };
            (alg, pk)
        }
        _ => return Err(CryptoError::BadEncoding("SubjectPublicKeyInfo must be SEQUENCE")),
    };

    let mut is_ca = false;
    for extra in &tbs_fields[idx + 6..] {
        if let DerValue::Context {
            tag: 3,
            constructed: true,
            data,
        } = extra.value
        {
            is_ca = parse_basic_constraints_is_ca(data);
        }
    }

    Ok(CertificateInfo {
        version,
        serial_number,
        signature_algorithm_oid,
        issuer_cn,
        issuer_rdns,
        subject_cn,
        subject_rdns,
        not_before,
        not_after,
        subject_public_key_alg_oid,
        subject_public_key,
        is_ca,
        sha1_thumbprint: sha1(der),
        sha256_thumbprint: sha256(der),
        raw_der: der.to_vec(),
    })
}

// ===========================================================================
// Certificate Store (`crypt32.dll`)
// ===========================================================================

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SystemStoreKind {
    Root,
    Ca,
    My,
    TrustedPublisher,
    Disallowed,
    Custom(String),
}

impl SystemStoreKind {
    pub fn from_name(name: &str) -> Self {
        match name.to_ascii_uppercase().as_str() {
            "ROOT" => Self::Root,
            "CA" => Self::Ca,
            "MY" => Self::My,
            "TRUSTEDPUBLISHER" => Self::TrustedPublisher,
            "DISALLOWED" => Self::Disallowed,
            other => Self::Custom(other.to_string()),
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Self::Root => "ROOT",
            Self::Ca => "CA",
            Self::My => "MY",
            Self::TrustedPublisher => "TRUSTEDPUBLISHER",
            Self::Disallowed => "DISALLOWED",
            Self::Custom(s) => s.as_str(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CertStoreHandle(pub u32);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CertFindCriteria {
    Any,
    SubjectCn(String),
    SubjectSubstr(String),
    IssuerCn(String),
    Sha1Thumbprint([u8; 20]),
    Sha256Thumbprint([u8; 32]),
    SerialNumber(Vec<u8>),
}

impl CertFindCriteria {
    pub fn matches(&self, cert: &CertificateInfo) -> bool {
        match self {
            Self::Any => true,
            Self::SubjectCn(cn) => cert
                .subject_cn
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(cn)),
            Self::SubjectSubstr(sub) => {
                let needle = sub.to_ascii_lowercase();
                cert.subject_cn
                    .as_deref()
                    .is_some_and(|s| s.to_ascii_lowercase().contains(&needle))
            }
            Self::IssuerCn(cn) => cert
                .issuer_cn
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(cn)),
            Self::Sha1Thumbprint(fp) => ct_eq(&cert.sha1_thumbprint, fp),
            Self::Sha256Thumbprint(fp) => ct_eq(&cert.sha256_thumbprint, fp),
            Self::SerialNumber(serial) => cert.serial_number == *serial,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct CertStore {
    certs: Vec<CertificateInfo>,
}

impl CertStore {
    pub fn new() -> Self {
        Self { certs: Vec::new() }
    }

    pub fn add_encoded(&mut self, der: &[u8]) -> Result<CertificateInfo, CryptoError> {
        let info = parse_x509_der(der)?;
        if let Some(existing) = self
            .certs
            .iter_mut()
            .find(|c| c.sha256_thumbprint == info.sha256_thumbprint)
        {
            *existing = info.clone();
        } else {
            self.certs.push(info.clone());
        }
        Ok(info)
    }

    pub fn remove_by_sha256(&mut self, thumbprint: &[u8; 32]) -> bool {
        let before = self.certs.len();
        self.certs.retain(|c| c.sha256_thumbprint != *thumbprint);
        self.certs.len() != before
    }

    pub fn find(&self, criteria: &CertFindCriteria) -> Option<&CertificateInfo> {
        self.certs.iter().find(|c| criteria.matches(c))
    }

    pub fn enumerate(&self) -> Vec<&CertificateInfo> {
        self.certs.iter().collect()
    }

    pub fn contains_sha256(&self, thumbprint: &[u8; 32]) -> bool {
        self.certs
            .iter()
            .any(|c| ct_eq(&c.sha256_thumbprint, thumbprint))
    }

    pub fn len(&self) -> usize {
        self.certs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.certs.is_empty()
    }
}

// ===========================================================================
// Authenticode `WinVerifyTrust` (`wintrust.dll`)
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinTrustAction {
    AuthenticodeVerify,
    DriverVerify,
    GenericCertVerify,
}

#[derive(Debug, Clone)]
pub struct AuthenticodeSubject {
    pub file_hash_sha256: [u8; 32],
    pub signed_hash_sha256: Option<[u8; 32]>,
    pub signer_cert_der: Option<Vec<u8>>,
    pub chain_certs_der: Vec<Vec<u8>>,
    pub verify_time_unix: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct WinTrustPolicy {
    pub check_expiry: bool,
    pub require_trusted_root: bool,
    pub allow_self_signed_in_root: bool,
}

impl Default for WinTrustPolicy {
    fn default() -> Self {
        Self {
            check_expiry: true,
            require_trusted_root: true,
            allow_self_signed_in_root: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustVerificationResult {
    pub status: u32,
    pub trusted: bool,
    pub signer_cn: Option<String>,
    pub chain_subjects: Vec<String>,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct CertStoreManager {
    stores: BTreeMap<SystemStoreKind, CertStore>,
    open_handles: BTreeMap<CertStoreHandle, SystemStoreKind>,
    next_handle: u32,
}

impl Default for CertStoreManager {
    fn default() -> Self {
        Self::new()
    }
}

impl CertStoreManager {
    pub fn new() -> Self {
        let mut stores = BTreeMap::new();
        stores.insert(SystemStoreKind::Root, CertStore::new());
        stores.insert(SystemStoreKind::Ca, CertStore::new());
        stores.insert(SystemStoreKind::My, CertStore::new());
        stores.insert(SystemStoreKind::TrustedPublisher, CertStore::new());
        stores.insert(SystemStoreKind::Disallowed, CertStore::new());
        Self {
            stores,
            open_handles: BTreeMap::new(),
            next_handle: 1,
        }
    }

    /// `CertOpenSystemStore`
    pub fn cert_open_system_store(&mut self, name: &str) -> Result<CertStoreHandle, CryptoError> {
        if name.trim().is_empty() {
            return Err(CryptoError::InvalidParameter("store name cannot be empty"));
        }
        let kind = SystemStoreKind::from_name(name);
        self.stores.entry(kind.clone()).or_default();
        let handle = CertStoreHandle(self.next_handle);
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.open_handles.insert(handle, kind);
        Ok(handle)
    }

    /// `CertCloseStore`
    pub fn cert_close_store(&mut self, handle: CertStoreHandle) -> Result<(), CryptoError> {
        self.open_handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(CryptoError::InvalidHandle)
    }

    /// `CertAddEncodedCertificateToStore`
    pub fn cert_add_encoded_certificate_to_store(
        &mut self,
        handle: CertStoreHandle,
        der: &[u8],
    ) -> Result<CertificateInfo, CryptoError> {
        let kind = self
            .open_handles
            .get(&handle)
            .cloned()
            .ok_or(CryptoError::InvalidHandle)?;
        let store = self.stores.entry(kind).or_default();
        store.add_encoded(der)
    }

    /// `CertDeleteCertificateFromStore`
    pub fn cert_delete_certificate_from_store(
        &mut self,
        handle: CertStoreHandle,
        sha256_thumbprint: &[u8; 32],
    ) -> Result<bool, CryptoError> {
        let kind = self
            .open_handles
            .get(&handle)
            .cloned()
            .ok_or(CryptoError::InvalidHandle)?;
        let store = self.stores.entry(kind).or_default();
        Ok(store.remove_by_sha256(sha256_thumbprint))
    }

    /// `CertFindCertificateInStore`
    pub fn cert_find_certificate_in_store(
        &self,
        handle: CertStoreHandle,
        criteria: &CertFindCriteria,
    ) -> Result<Option<&CertificateInfo>, CryptoError> {
        let kind = self
            .open_handles
            .get(&handle)
            .ok_or(CryptoError::InvalidHandle)?;
        Ok(self.stores.get(kind).and_then(|s| s.find(criteria)))
    }

    /// `CertEnumCertificatesInStore`
    pub fn cert_enum_certificates_in_store(
        &self,
        handle: CertStoreHandle,
    ) -> Result<Vec<&CertificateInfo>, CryptoError> {
        let kind = self
            .open_handles
            .get(&handle)
            .ok_or(CryptoError::InvalidHandle)?;
        Ok(self
            .stores
            .get(kind)
            .map(|s| s.enumerate())
            .unwrap_or_default())
    }

    pub fn store(&self, kind: &SystemStoreKind) -> Option<&CertStore> {
        self.stores.get(kind)
    }

    /// Evaluates Authenticode / certificate chain trust (`WinVerifyTrust`).
    pub fn win_verify_trust(
        &self,
        _action: WinTrustAction,
        subject: &AuthenticodeSubject,
        policy: &WinTrustPolicy,
    ) -> TrustVerificationResult {
        let Some(ref signer_der) = subject.signer_cert_der else {
            return TrustVerificationResult {
                status: TRUST_E_NOSIGNATURE,
                trusted: false,
                signer_cn: None,
                chain_subjects: Vec::new(),
                reason: "no signature present on subject".to_string(),
            };
        };

        let signer = match parse_x509_der(signer_der) {
            Ok(c) => c,
            Err(e) => {
                return TrustVerificationResult {
                    status: CRYPT_E_BAD_ENCODE,
                    trusted: false,
                    signer_cn: None,
                    chain_subjects: Vec::new(),
                    reason: format!("failed to decode signer certificate: {e}"),
                };
            }
        };

        let signer_cn = signer.subject_cn.clone();

        // Check explicit distrust on signer
        if self
            .stores
            .get(&SystemStoreKind::Disallowed)
            .is_some_and(|s| s.contains_sha256(&signer.sha256_thumbprint))
        {
            return TrustVerificationResult {
                status: TRUST_E_EXPLICIT_DISTRUST,
                trusted: false,
                signer_cn,
                chain_subjects: vec![signer.subject_cn.clone().unwrap_or_default()],
                reason: "signer certificate is explicitly disallowed".to_string(),
            };
        }

        // Verify signed Authenticode digest against computed file digest
        if let Some(signed_hash) = subject.signed_hash_sha256 {
            if !ct_eq(&subject.file_hash_sha256, &signed_hash) {
                return TrustVerificationResult {
                    status: CRYPT_E_HASH_VALUE,
                    trusted: false,
                    signer_cn,
                    chain_subjects: vec![signer.subject_cn.clone().unwrap_or_default()],
                    reason: "file SHA-256 digest does not match signed Authenticode hash"
                        .to_string(),
                };
            }
        }

        // Check signer validity window
        if policy.check_expiry && !signer.is_valid_at(subject.verify_time_unix) {
            return TrustVerificationResult {
                status: CERT_E_EXPIRED,
                trusted: false,
                signer_cn,
                chain_subjects: vec![signer.subject_cn.clone().unwrap_or_default()],
                reason: "signer certificate is expired or not yet valid".to_string(),
            };
        }

        // Parse caller-supplied intermediate certificates
        let mut pool: Vec<CertificateInfo> = Vec::new();
        for der in &subject.chain_certs_der {
            if let Ok(c) = parse_x509_der(der) {
                pool.push(c);
            }
        }
        if let Some(ca_store) = self.stores.get(&SystemStoreKind::Ca) {
            for c in ca_store.enumerate() {
                pool.push(c.clone());
            }
        }

        let root_store = self.stores.get(&SystemStoreKind::Root);
        let pub_store = self.stores.get(&SystemStoreKind::TrustedPublisher);
        let disallowed_store = self.stores.get(&SystemStoreKind::Disallowed);

        // Build chain from leaf to root (capped at 10 links to prevent cycles)
        let mut chain = vec![signer.clone()];
        let mut current = signer;

        for _ in 0..10 {
            let in_root = root_store.is_some_and(|s| s.contains_sha256(&current.sha256_thumbprint));
            let in_pub = pub_store.is_some_and(|s| s.contains_sha256(&current.sha256_thumbprint));

            if in_root && (current.is_self_issued() || policy.allow_self_signed_in_root) {
                return TrustVerificationResult {
                    status: STATUS_SUCCESS,
                    trusted: true,
                    signer_cn,
                    chain_subjects: chain
                        .iter()
                        .map(|c| c.subject_cn.clone().unwrap_or_default())
                        .collect(),
                    reason: "certificate chain verified to trusted root".to_string(),
                };
            }

            if in_pub && chain.len() == 1 && !policy.require_trusted_root {
                return TrustVerificationResult {
                    status: STATUS_SUCCESS,
                    trusted: true,
                    signer_cn,
                    chain_subjects: chain
                        .iter()
                        .map(|c| c.subject_cn.clone().unwrap_or_default())
                        .collect(),
                    reason: "signer found in TRUSTEDPUBLISHER store".to_string(),
                };
            }

            if current.is_self_issued() {
                break;
            }

            // Look for issuer first in ROOT, then in CA / supplied chain pool
            let next_cert = root_store
                .and_then(|s| {
                    s.enumerate()
                        .into_iter()
                        .find(|c| c.subject_rdns == current.issuer_rdns)
                        .cloned()
                })
                .or_else(|| {
                    pool.iter()
                        .find(|c| c.subject_rdns == current.issuer_rdns)
                        .cloned()
                });

            let Some(issuer) = next_cert else {
                return TrustVerificationResult {
                    status: CERT_E_CHAINING,
                    trusted: false,
                    signer_cn,
                    chain_subjects: chain
                        .iter()
                        .map(|c| c.subject_cn.clone().unwrap_or_default())
                        .collect(),
                    reason: "unable to locate issuer certificate in chain or store".to_string(),
                };
            };

            if disallowed_store.is_some_and(|s| s.contains_sha256(&issuer.sha256_thumbprint)) {
                return TrustVerificationResult {
                    status: TRUST_E_EXPLICIT_DISTRUST,
                    trusted: false,
                    signer_cn,
                    chain_subjects: chain
                        .iter()
                        .map(|c| c.subject_cn.clone().unwrap_or_default())
                        .collect(),
                    reason: "issuer certificate is explicitly disallowed".to_string(),
                };
            }

            if policy.check_expiry && !issuer.is_valid_at(subject.verify_time_unix) {
                return TrustVerificationResult {
                    status: CERT_E_EXPIRED,
                    trusted: false,
                    signer_cn,
                    chain_subjects: chain
                        .iter()
                        .map(|c| c.subject_cn.clone().unwrap_or_default())
                        .collect(),
                    reason: "issuer certificate in chain is expired".to_string(),
                };
            }

            if chain
                .iter()
                .any(|c| c.sha256_thumbprint == issuer.sha256_thumbprint)
            {
                return TrustVerificationResult {
                    status: CERT_E_CHAINING,
                    trusted: false,
                    signer_cn,
                    chain_subjects: chain
                        .iter()
                        .map(|c| c.subject_cn.clone().unwrap_or_default())
                        .collect(),
                    reason: "cycle detected in certificate chain".to_string(),
                };
            }

            chain.push(issuer.clone());
            current = issuer;
        }

        if !policy.require_trusted_root {
            return TrustVerificationResult {
                status: STATUS_SUCCESS,
                trusted: true,
                signer_cn,
                chain_subjects: chain
                    .iter()
                    .map(|c| c.subject_cn.clone().unwrap_or_default())
                    .collect(),
                reason: "certificate verified without trusted root requirement".to_string(),
            };
        }

        TrustVerificationResult {
            status: CERT_E_UNTRUSTEDROOT,
            trusted: false,
            signer_cn,
            chain_subjects: chain
                .iter()
                .map(|c| c.subject_cn.clone().unwrap_or_default())
                .collect(),
            reason: "certificate chain terminates in an untrusted root".to_string(),
        }
    }
}

// ===========================================================================
// Tests
// ===========================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn build_name(cn: &str) -> Vec<u8> {
        let oid = der_encode_oid(&[2, 5, 4, 3]); // CN
        let val = der_encode_tlv(0x0C, cn.as_bytes()); // UTF8String
        let mut atv_body = Vec::new();
        atv_body.extend_from_slice(&oid);
        atv_body.extend_from_slice(&val);
        let atv = der_encode_tlv(0x30, &atv_body);
        let rdn = der_encode_tlv(0x31, &atv);
        der_encode_tlv(0x30, &rdn)
    }

    fn build_test_cert_der(
        serial: &[u8],
        issuer_cn: &str,
        subject_cn: &str,
        not_before_utc: &str,
        not_after_utc: &str,
        is_ca: bool,
    ) -> Vec<u8> {
        // Version: [0] EXPLICIT INTEGER 2 (v3)
        let ver_int = der_encode_tlv(0x02, &[2]);
        let ver_ctx = der_encode_tlv(0xA0, &ver_int);

        let serial_tlv = der_encode_tlv(0x02, serial);

        // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
        let sig_oid = der_encode_oid(&[1, 2, 840, 113549, 1, 1, 11]);
        let null_tlv = der_encode_tlv(0x05, &[]);
        let mut alg_body = Vec::new();
        alg_body.extend_from_slice(&sig_oid);
        alg_body.extend_from_slice(&null_tlv);
        let sig_alg = der_encode_tlv(0x30, &alg_body);

        let issuer = build_name(issuer_cn);
        let subject = build_name(subject_cn);

        let mut validity_body = Vec::new();
        validity_body.extend_from_slice(&der_encode_tlv(0x17, not_before_utc.as_bytes()));
        validity_body.extend_from_slice(&der_encode_tlv(0x17, not_after_utc.as_bytes()));
        let validity = der_encode_tlv(0x30, &validity_body);

        // SubjectPublicKeyInfo
        let pk_oid = der_encode_oid(&[1, 2, 840, 113549, 1, 1, 1]);
        let mut pk_alg_body = Vec::new();
        pk_alg_body.extend_from_slice(&pk_oid);
        pk_alg_body.extend_from_slice(&null_tlv);
        let pk_alg = der_encode_tlv(0x30, &pk_alg_body);
        let pk_bits = der_encode_tlv(0x03, &[0x00, 0xAA, 0xBB, 0xCC, 0xDD]);
        let mut spki_body = Vec::new();
        spki_body.extend_from_slice(&pk_alg);
        spki_body.extend_from_slice(&pk_bits);
        let spki = der_encode_tlv(0x30, &spki_body);

        let mut tbs_body = Vec::new();
        tbs_body.extend_from_slice(&ver_ctx);
        tbs_body.extend_from_slice(&serial_tlv);
        tbs_body.extend_from_slice(&sig_alg);
        tbs_body.extend_from_slice(&issuer);
        tbs_body.extend_from_slice(&validity);
        tbs_body.extend_from_slice(&subject);
        tbs_body.extend_from_slice(&spki);

        if is_ca {
            // Extensions [3] EXPLICIT SEQUENCE { Extension(BasicConstraints, TRUE) }
            let bc_bool = der_encode_tlv(0x01, &[0xFF]);
            let bc_seq = der_encode_tlv(0x30, &bc_bool);
            let bc_octets = der_encode_tlv(0x04, &bc_seq);
            let bc_oid = der_encode_oid(&[2, 5, 29, 19]);
            let mut ext_body = Vec::new();
            ext_body.extend_from_slice(&bc_oid);
            ext_body.extend_from_slice(&bc_octets);
            let ext = der_encode_tlv(0x30, &ext_body);
            let exts_seq = der_encode_tlv(0x30, &ext);
            let exts_ctx = der_encode_tlv(0xA3, &exts_seq);
            tbs_body.extend_from_slice(&exts_ctx);
        }

        let tbs = der_encode_tlv(0x30, &tbs_body);
        let sig_val = der_encode_tlv(0x03, &[0x00, 0xDE, 0xAD, 0xBE, 0xEF]);

        let mut cert_body = Vec::new();
        cert_body.extend_from_slice(&tbs);
        cert_body.extend_from_slice(&sig_alg);
        cert_body.extend_from_slice(&sig_val);
        der_encode_tlv(0x30, &cert_body)
    }

    #[test]
    fn der_oid_and_x509_parsing() {
        let cert_der = build_test_cert_der(
            &[0x01, 0x23, 0x45],
            "vibeOS Root CA",
            "vibeOS Code Signer",
            "250101000000Z",
            "300101000000Z",
            false,
        );
        let info = parse_x509_der(&cert_der).unwrap();
        assert_eq!(info.version, 3);
        assert_eq!(info.serial_number, vec![0x01, 0x23, 0x45]);
        assert_eq!(info.signature_algorithm_oid, "1.2.840.113549.1.1.11");
        assert_eq!(info.issuer_cn.as_deref(), Some("vibeOS Root CA"));
        assert_eq!(info.subject_cn.as_deref(), Some("vibeOS Code Signer"));
        assert_eq!(info.not_before.year, 2025);
        assert_eq!(info.not_after.year, 2030);
        assert!(!info.is_ca);
        assert_eq!(info.sha1_thumbprint, sha1(&cert_der));
        assert_eq!(info.sha256_thumbprint, sha256(&cert_der));
    }

    #[test]
    fn cert_store_open_add_find_enum_and_delete() {
        let mut mgr = CertStoreManager::new();
        let root_h = mgr.cert_open_system_store("ROOT").unwrap();
        let my_h = mgr.cert_open_system_store("MY").unwrap();

        let root_der = build_test_cert_der(
            &[0x01],
            "vibeOS Root CA",
            "vibeOS Root CA",
            "200101000000Z",
            "350101000000Z",
            true,
        );
        let added = mgr
            .cert_add_encoded_certificate_to_store(root_h, &root_der)
            .unwrap();
        assert!(added.is_ca);

        let found_cn = mgr
            .cert_find_certificate_in_store(
                root_h,
                &CertFindCriteria::SubjectCn("vibeos root ca".to_string()),
            )
            .unwrap();
        assert!(found_cn.is_some());

        let found_fp = mgr
            .cert_find_certificate_in_store(
                root_h,
                &CertFindCriteria::Sha256Thumbprint(added.sha256_thumbprint),
            )
            .unwrap();
        assert!(found_fp.is_some());

        assert_eq!(mgr.cert_enum_certificates_in_store(root_h).unwrap().len(), 1);
        assert_eq!(mgr.cert_enum_certificates_in_store(my_h).unwrap().len(), 0);

        assert!(
            mgr.cert_delete_certificate_from_store(root_h, &added.sha256_thumbprint)
                .unwrap()
        );
        assert_eq!(mgr.cert_enum_certificates_in_store(root_h).unwrap().len(), 0);

        mgr.cert_close_store(root_h).unwrap();
        assert_eq!(
            mgr.cert_enum_certificates_in_store(root_h),
            Err(CryptoError::InvalidHandle)
        );
    }

    #[test]
    fn win_verify_trust_chain_expiry_hash_and_distrust() {
        let mut mgr = CertStoreManager::new();
        let root_h = mgr.cert_open_system_store("ROOT").unwrap();
        let ca_h = mgr.cert_open_system_store("CA").unwrap();

        let root_der = build_test_cert_der(
            &[0x01],
            "vibeOS Root CA",
            "vibeOS Root CA",
            "200101000000Z",
            "350101000000Z",
            true,
        );
        let inter_der = build_test_cert_der(
            &[0x02],
            "vibeOS Root CA",
            "vibeOS Intermediate CA",
            "220101000000Z",
            "320101000000Z",
            true,
        );
        let leaf_der = build_test_cert_der(
            &[0x03],
            "vibeOS Intermediate CA",
            "vibeOS App Publisher",
            "240101000000Z",
            "280101000000Z",
            false,
        );

        mgr.cert_add_encoded_certificate_to_store(root_h, &root_der)
            .unwrap();
        mgr.cert_add_encoded_certificate_to_store(ca_h, &inter_der)
            .unwrap();

        let file_hash = sha256(b"signed PE binary content");
        let mid_2026 = DerTime {
            year: 2026,
            month: 6,
            day: 15,
            hour: 0,
            minute: 0,
            second: 0,
        }
        .to_unix_timestamp();

        // 1. Valid chain & matching hash -> STATUS_SUCCESS
        let subject = AuthenticodeSubject {
            file_hash_sha256: file_hash,
            signed_hash_sha256: Some(file_hash),
            signer_cert_der: Some(leaf_der.clone()),
            chain_certs_der: Vec::new(),
            verify_time_unix: mid_2026,
        };
        let res = mgr.win_verify_trust(
            WinTrustAction::AuthenticodeVerify,
            &subject,
            &WinTrustPolicy::default(),
        );
        assert!(res.trusted, "expected trusted, got: {res:?}");
        assert_eq!(res.status, STATUS_SUCCESS);
        assert_eq!(
            res.chain_subjects,
            vec![
                "vibeOS App Publisher",
                "vibeOS Intermediate CA",
                "vibeOS Root CA"
            ]
        );

        // 2. Tampered file hash -> CRYPT_E_HASH_VALUE
        let mut bad_hash_sub = subject.clone();
        bad_hash_sub.file_hash_sha256[0] ^= 0xFF;
        let res_bad_hash = mgr.win_verify_trust(
            WinTrustAction::AuthenticodeVerify,
            &bad_hash_sub,
            &WinTrustPolicy::default(),
        );
        assert!(!res_bad_hash.trusted);
        assert_eq!(res_bad_hash.status, CRYPT_E_HASH_VALUE);

        // 3. Expired time (2029) -> CERT_E_EXPIRED
        let mut expired_sub = subject.clone();
        expired_sub.verify_time_unix = DerTime {
            year: 2029,
            month: 1,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
        }
        .to_unix_timestamp();
        let res_exp = mgr.win_verify_trust(
            WinTrustAction::AuthenticodeVerify,
            &expired_sub,
            &WinTrustPolicy::default(),
        );
        assert!(!res_exp.trusted);
        assert_eq!(res_exp.status, CERT_E_EXPIRED);

        // 4. Unsigned subject -> TRUST_E_NOSIGNATURE
        let mut unsigned_sub = subject.clone();
        unsigned_sub.signer_cert_der = None;
        let res_nosig = mgr.win_verify_trust(
            WinTrustAction::AuthenticodeVerify,
            &unsigned_sub,
            &WinTrustPolicy::default(),
        );
        assert!(!res_nosig.trusted);
        assert_eq!(res_nosig.status, TRUST_E_NOSIGNATURE);

        // 5. Explicitly disallowed signer -> TRUST_E_EXPLICIT_DISTRUST
        let dis_h = mgr.cert_open_system_store("DISALLOWED").unwrap();
        mgr.cert_add_encoded_certificate_to_store(dis_h, &leaf_der)
            .unwrap();
        let res_dis = mgr.win_verify_trust(
            WinTrustAction::AuthenticodeVerify,
            &subject,
            &WinTrustPolicy::default(),
        );
        assert!(!res_dis.trusted);
        assert_eq!(res_dis.status, TRUST_E_EXPLICIT_DISTRUST);
    }
}
