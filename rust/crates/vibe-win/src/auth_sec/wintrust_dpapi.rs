//! `wintrust.dll` (PKCS#7/CMS SignedData, Authenticode PE hashing, `.cat` catalog lookup,
//! `WinVerifyTrustEx`) and `dpapisrv.dll` (per-user GUID-indexed 64-byte MasterKey store,
//! backup/recovery policy, and key rotation).

use std::collections::BTreeMap;
use std::fmt;

use super::kerberos_msv::{
    DerReader, ct_eq, der_ctx, der_int, der_octet_string, der_oid, der_seq, der_set, der_tag,
    der_tlv, hmac_sha256, pbkdf2_hmac_sha256, seal_authenticated, sha1, sha256,
    unseal_authenticated,
};

// ============================================================================
// Standard PKCS#7 / Authenticode OIDs
// ============================================================================

/// PKCS#7 `signedData` OID.
pub const OID_PKCS7_SIGNED_DATA: &str = "1.2.840.113549.1.7.2";
/// Authenticode `SpcIndirectDataContent` OID.
pub const OID_SPC_INDIRECT_DATA_CONTENT: &str = "1.3.6.1.4.1.311.2.1.4";
/// Authenticode `SpcPeImageData` OID.
pub const OID_SPC_PE_IMAGE_DATA: &str = "1.3.6.1.4.1.311.2.1.15";
/// Microsoft Certificate Trust List (`.cat` catalog) OID.
pub const OID_CTL_TRUST_LIST: &str = "1.3.6.1.4.1.311.10.1";
/// SHA-1 digest OID.
pub const OID_SHA1: &str = "1.3.14.3.2.26";
/// SHA-256 digest OID.
pub const OID_SHA256: &str = "2.16.840.1.101.3.4.2.1";
/// `sha256WithRSAEncryption` OID.
pub const OID_SHA256_WITH_RSA: &str = "1.2.840.113549.1.1.11";
/// `sha1WithRSAEncryption` OID.
pub const OID_SHA1_WITH_RSA: &str = "1.2.840.113549.1.1.5";
/// PKCS#9 `contentType` authenticated attribute OID.
pub const OID_ATTR_CONTENT_TYPE: &str = "1.2.840.113549.1.9.3";
/// PKCS#9 `messageDigest` authenticated attribute OID.
pub const OID_ATTR_MESSAGE_DIGEST: &str = "1.2.840.113549.1.9.4";

// ============================================================================
// Part 1: WinTrust (`wintrust.dll`)
// ============================================================================

/// Digest algorithm supported by Authenticode and catalog verification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HashAlgorithm {
    Sha1,
    Sha256,
}

impl HashAlgorithm {
    pub fn oid(self) -> &'static str {
        match self {
            Self::Sha1 => OID_SHA1,
            Self::Sha256 => OID_SHA256,
        }
    }

    pub fn from_oid(oid: &str) -> Result<Self, WinTrustError> {
        match oid {
            OID_SHA1 => Ok(Self::Sha1),
            OID_SHA256 => Ok(Self::Sha256),
            _ => Err(WinTrustError::UnsupportedAlgorithm(oid.to_string())),
        }
    }

    pub fn hash(self, data: &[u8]) -> Vec<u8> {
        match self {
            Self::Sha1 => sha1(data).to_vec(),
            Self::Sha256 => sha256(data).to_vec(),
        }
    }
}

/// Errors returned while parsing PKCS#7 signatures or PE images.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinTrustError {
    MalformedDer(String),
    MalformedPe(String),
    UnsupportedAlgorithm(String),
    NotSignedData(String),
}

impl fmt::Display for WinTrustError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MalformedDer(m) => write!(f, "malformed DER: {m}"),
            Self::MalformedPe(m) => write!(f, "malformed PE: {m}"),
            Self::UnsupportedAlgorithm(a) => write!(f, "unsupported hash algorithm: {a}"),
            Self::NotSignedData(oid) => write!(f, "ContentInfo is not SignedData: {oid}"),
        }
    }
}

impl std::error::Error for WinTrustError {}

/// ASN.1 `AlgorithmIdentifier`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlgorithmIdentifier {
    pub oid: String,
    pub has_null_params: bool,
}

impl AlgorithmIdentifier {
    pub fn new(oid: &str) -> Self {
        Self { oid: oid.to_string(), has_null_params: true }
    }

    pub fn encode_der(&self) -> Result<Vec<u8>, WinTrustError> {
        let oid_der =
            der_oid(&self.oid).map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let mut fields = vec![oid_der];
        if self.has_null_params {
            fields.push(der_tlv(der_tag::NULL, &[]));
        }
        Ok(der_seq(&fields))
    }

    pub(crate) fn decode_der(r: &mut DerReader<'_>) -> Result<Self, WinTrustError> {
        let mut seq = r
            .read_seq()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let oid = seq
            .read_oid()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let mut has_null_params = false;
        if !seq.is_empty() {
            let (tag, _) = seq
                .read_tlv()
                .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
            has_null_params = tag == der_tag::NULL;
        }
        Ok(Self { oid, has_null_params })
    }
}

/// Authenticode `SpcIndirectDataContent` (OID `1.3.6.1.4.1.311.2.1.4`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpcIndirectDataContent {
    pub data_type_oid: String,
    pub digest_algorithm: AlgorithmIdentifier,
    pub digest: Vec<u8>,
}

impl SpcIndirectDataContent {
    pub fn encode_der(&self) -> Result<Vec<u8>, WinTrustError> {
        let data_oid = der_oid(&self.data_type_oid)
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let data_attr = der_seq(&[data_oid, der_tlv(der_tag::NULL, &[])]);
        let digest_info = der_seq(&[
            self.digest_algorithm.encode_der()?,
            der_octet_string(&self.digest),
        ]);
        Ok(der_seq(&[data_attr, digest_info]))
    }

    pub fn decode_der(bytes: &[u8]) -> Result<Self, WinTrustError> {
        let mut r = DerReader::new(bytes);
        let mut seq = r
            .read_seq()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let mut data_attr = seq
            .read_seq()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let data_type_oid = data_attr
            .read_oid()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let mut digest_info = seq
            .read_seq()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let digest_algorithm = AlgorithmIdentifier::decode_der(&mut digest_info)?;
        let digest = digest_info
            .read_octet_string()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
            .to_vec();
        Ok(Self { data_type_oid, digest_algorithm, digest })
    }
}

/// Embedded signer certificate descriptor inside PKCS#7 `SignedData.certificates`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddedCert {
    pub subject_cn: String,
    pub issuer_cn: String,
    pub serial_number: Vec<u8>,
    pub not_before: u64,
    pub not_after: u64,
    pub public_key: Vec<u8>,
    pub is_ca: bool,
    pub code_signing_eku: bool,
    pub thumbprint_sha256: [u8; 32],
}

impl EmbeddedCert {
    /// Build a certificate and compute its SHA-256 thumbprint.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        subject_cn: &str,
        issuer_cn: &str,
        serial_number: Vec<u8>,
        not_before: u64,
        not_after: u64,
        public_key: Vec<u8>,
        is_ca: bool,
        code_signing_eku: bool,
    ) -> Self {
        let mut cert = Self {
            subject_cn: subject_cn.to_string(),
            issuer_cn: issuer_cn.to_string(),
            serial_number,
            not_before,
            not_after,
            public_key,
            is_ca,
            code_signing_eku,
            thumbprint_sha256: [0u8; 32],
        };
        let raw = cert.encode_der();
        cert.thumbprint_sha256 = sha256(&raw);
        cert
    }

    pub fn encode_der(&self) -> Vec<u8> {
        let flags: i64 = (if self.is_ca { 1 } else { 0 }) | (if self.code_signing_eku { 2 } else { 0 });
        der_seq(&[
            der_tlv(der_tag::UTF8_STRING, self.subject_cn.as_bytes()),
            der_tlv(der_tag::UTF8_STRING, self.issuer_cn.as_bytes()),
            der_octet_string(&self.serial_number),
            der_int(self.not_before as i64),
            der_int(self.not_after as i64),
            der_octet_string(&self.public_key),
            der_int(flags),
        ])
    }

    pub fn decode_der(raw: &[u8]) -> Result<Self, WinTrustError> {
        let thumbprint_sha256 = sha256(raw);
        let mut r = DerReader::new(raw);
        let mut seq = r
            .read_seq()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let subject_cn = String::from_utf8(
            seq.expect_tag(der_tag::UTF8_STRING)
                .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
                .to_vec(),
        )
        .map_err(|_| WinTrustError::MalformedDer("invalid UTF-8 subject CN".into()))?;
        let issuer_cn = String::from_utf8(
            seq.expect_tag(der_tag::UTF8_STRING)
                .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
                .to_vec(),
        )
        .map_err(|_| WinTrustError::MalformedDer("invalid UTF-8 issuer CN".into()))?;
        let serial_number = seq
            .read_octet_string()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
            .to_vec();
        let not_before = seq
            .read_int()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))? as u64;
        let not_after = seq
            .read_int()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))? as u64;
        let public_key = seq
            .read_octet_string()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
            .to_vec();
        let flags = seq
            .read_int()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        Ok(Self {
            subject_cn,
            issuer_cn,
            serial_number,
            not_before,
            not_after,
            public_key,
            is_ca: (flags & 1) != 0,
            code_signing_eku: (flags & 2) != 0,
            thumbprint_sha256,
        })
    }
}

/// PKCS#7 `SignerInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignerInfo {
    pub version: u32,
    pub issuer_cn: String,
    pub serial_number: Vec<u8>,
    pub digest_algorithm: AlgorithmIdentifier,
    pub authenticated_attrs: Vec<(String, Vec<u8>)>,
    pub signature_algorithm: AlgorithmIdentifier,
    pub encrypted_digest: Vec<u8>,
}

impl SignerInfo {
    pub fn encode_der(&self) -> Result<Vec<u8>, WinTrustError> {
        let issuer_and_serial = der_seq(&[
            der_tlv(der_tag::UTF8_STRING, self.issuer_cn.as_bytes()),
            der_octet_string(&self.serial_number),
        ]);
        let mut fields = vec![
            der_int(self.version as i64),
            issuer_and_serial,
            self.digest_algorithm.encode_der()?,
        ];
        if !self.authenticated_attrs.is_empty() {
            let mut attr_items = Vec::with_capacity(self.authenticated_attrs.len());
            for (oid, val) in &self.authenticated_attrs {
                let oid_der =
                    der_oid(oid).map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
                attr_items.push(der_seq(&[oid_der, der_set(&[der_octet_string(val)])]));
            }
            let total: usize = attr_items.iter().map(Vec::len).sum();
            let mut body = Vec::with_capacity(total);
            for a in attr_items {
                body.extend_from_slice(&a);
            }
            fields.push(der_tlv(der_tag::ctx(0), &body));
        }
        fields.push(self.signature_algorithm.encode_der()?);
        fields.push(der_octet_string(&self.encrypted_digest));
        Ok(der_seq(&fields))
    }

    pub(crate) fn decode_der(r: &mut DerReader<'_>) -> Result<Self, WinTrustError> {
        let mut seq = r
            .read_seq()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let version = seq
            .read_int()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))? as u32;
        let mut ias = seq
            .read_seq()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
        let issuer_cn = String::from_utf8(
            ias.expect_tag(der_tag::UTF8_STRING)
                .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
                .to_vec(),
        )
        .map_err(|_| WinTrustError::MalformedDer("invalid issuer CN".into()))?;
        let serial_number = ias
            .read_octet_string()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
            .to_vec();
        let digest_algorithm = AlgorithmIdentifier::decode_der(&mut seq)?;

        let mut authenticated_attrs = Vec::new();
        if let Some(mut attrs_r) = seq
            .try_read_ctx(0)
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
        {
            while !attrs_r.is_empty() {
                let mut attr_seq = attrs_r
                    .read_seq()
                    .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
                let attr_oid = attr_seq
                    .read_oid()
                    .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
                let set_bytes = attr_seq
                    .expect_tag(der_tag::SET)
                    .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
                let mut set_r = DerReader::new(set_bytes);
                let attr_val = set_r
                    .read_octet_string()
                    .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
                    .to_vec();
                authenticated_attrs.push((attr_oid, attr_val));
            }
        }

        let signature_algorithm = AlgorithmIdentifier::decode_der(&mut seq)?;
        let encrypted_digest = seq
            .read_octet_string()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
            .to_vec();

        Ok(Self {
            version,
            issuer_cn,
            serial_number,
            digest_algorithm,
            authenticated_attrs,
            signature_algorithm,
            encrypted_digest,
        })
    }

    pub fn message_digest_attr(&self) -> Option<&[u8]> {
        self.authenticated_attrs
            .iter()
            .find(|(oid, _)| oid == OID_ATTR_MESSAGE_DIGEST)
            .map(|(_, v)| v.as_slice())
    }
}

/// Parsed PKCS#7 / CMS `SignedData` structure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedData {
    pub version: u32,
    pub digest_algorithms: Vec<AlgorithmIdentifier>,
    pub encap_content_type: String,
    pub encap_content: Vec<u8>,
    pub spc_indirect_data: Option<SpcIndirectDataContent>,
    pub certificates: Vec<EmbeddedCert>,
    pub signer_infos: Vec<SignerInfo>,
}

/// Compute a deterministic signature tag over `data` using the signer's key material.
pub fn compute_signer_tag(signer_public_key: &[u8], content_digest: &[u8]) -> [u8; 32] {
    let mut msg = Vec::with_capacity(24 + content_digest.len());
    msg.extend_from_slice(b"WINTRUST-PKCS7-SIG-V1:");
    msg.extend_from_slice(content_digest);
    hmac_sha256(signer_public_key, &msg)
}

/// Build an ASN.1 DER PKCS#7 `ContentInfo(SignedData)` for Authenticode or Catalog signing.
pub fn build_pkcs7_signed_data(
    encap_content_type: &str,
    encap_content: &[u8],
    digest_alg: HashAlgorithm,
    signer_cert: &EmbeddedCert,
    extra_certs: &[EmbeddedCert],
) -> Result<Vec<u8>, WinTrustError> {
    let alg_id = AlgorithmIdentifier::new(digest_alg.oid());
    let sig_alg = match digest_alg {
        HashAlgorithm::Sha1 => AlgorithmIdentifier::new(OID_SHA1_WITH_RSA),
        HashAlgorithm::Sha256 => AlgorithmIdentifier::new(OID_SHA256_WITH_RSA),
    };
    let content_digest = digest_alg.hash(encap_content);
    let sig_tag = compute_signer_tag(&signer_cert.public_key, &content_digest);

    let signer_info = SignerInfo {
        version: 1,
        issuer_cn: signer_cert.issuer_cn.clone(),
        serial_number: signer_cert.serial_number.clone(),
        digest_algorithm: alg_id.clone(),
        authenticated_attrs: vec![
            (OID_ATTR_CONTENT_TYPE.to_string(), encap_content_type.as_bytes().to_vec()),
            (OID_ATTR_MESSAGE_DIGEST.to_string(), content_digest),
        ],
        signature_algorithm: sig_alg,
        encrypted_digest: sig_tag.to_vec(),
    };

    let encap_oid =
        der_oid(encap_content_type).map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    let encap_ci = der_seq(&[encap_oid, der_ctx(0, &der_octet_string(encap_content))]);

    let mut certs_body = Vec::new();
    certs_body.extend_from_slice(&signer_cert.encode_der());
    for c in extra_certs {
        certs_body.extend_from_slice(&c.encode_der());
    }

    let signed_data = der_seq(&[
        der_int(1),
        der_set(&[alg_id.encode_der()?]),
        encap_ci,
        der_tlv(der_tag::ctx(0), &certs_body),
        der_set(&[signer_info.encode_der()?]),
    ]);

    let pkcs7_oid =
        der_oid(OID_PKCS7_SIGNED_DATA).map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    Ok(der_seq(&[pkcs7_oid, der_ctx(0, &signed_data)]))
}

/// Parse an ASN.1 DER PKCS#7 / CMS `ContentInfo(SignedData)`.
pub fn parse_pkcs7_signed_data(der: &[u8]) -> Result<SignedData, WinTrustError> {
    let mut root = DerReader::new(der);
    let mut ci = root
        .read_seq()
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    let ct_oid = ci
        .read_oid()
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    if ct_oid != OID_PKCS7_SIGNED_DATA {
        return Err(WinTrustError::NotSignedData(ct_oid));
    }
    let mut sd_ctx = ci
        .read_ctx(0)
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    let mut sd = sd_ctx
        .read_seq()
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;

    let version = sd
        .read_int()
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))? as u32;

    let dalgs_bytes = sd
        .expect_tag(der_tag::SET)
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    let mut dalgs_r = DerReader::new(dalgs_bytes);
    let mut digest_algorithms = Vec::new();
    while !dalgs_r.is_empty() {
        digest_algorithms.push(AlgorithmIdentifier::decode_der(&mut dalgs_r)?);
    }

    let mut encap_ci = sd
        .read_seq()
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    let encap_content_type = encap_ci
        .read_oid()
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    let encap_content = if let Some(mut c0) = encap_ci
        .try_read_ctx(0)
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
    {
        c0.read_octet_string()
            .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
            .to_vec()
    } else {
        Vec::new()
    };

    let spc_indirect_data = if encap_content_type == OID_SPC_INDIRECT_DATA_CONTENT {
        Some(SpcIndirectDataContent::decode_der(&encap_content)?)
    } else {
        None
    };

    let mut certificates = Vec::new();
    if let Some(mut certs_r) = sd
        .try_read_ctx(0)
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?
    {
        while !certs_r.is_empty() {
            let (tag, val) = certs_r
                .read_tlv()
                .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
            let raw = der_tlv(tag, val);
            certificates.push(EmbeddedCert::decode_der(&raw)?);
        }
    }

    // Optional CRLs `[1]` skipped if present.
    let _ = sd
        .try_read_ctx(1)
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;

    let signers_bytes = sd
        .expect_tag(der_tag::SET)
        .map_err(|e| WinTrustError::MalformedDer(e.to_string()))?;
    let mut signers_r = DerReader::new(signers_bytes);
    let mut signer_infos = Vec::new();
    while !signers_r.is_empty() {
        signer_infos.push(SignerInfo::decode_der(&mut signers_r)?);
    }

    Ok(SignedData {
        version,
        digest_algorithms,
        encap_content_type,
        encap_content,
        spc_indirect_data,
        certificates,
        signer_infos,
    })
}

// ============================================================================
// PE Authenticode Hash Computation & WIN_CERTIFICATE Handling
// ============================================================================

fn read_u16_le(buf: &[u8], off: usize) -> Result<u16, WinTrustError> {
    if off + 2 > buf.len() {
        return Err(WinTrustError::MalformedPe("PE header truncated (u16)".into()));
    }
    Ok(u16::from_le_bytes([buf[off], buf[off + 1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Result<u32, WinTrustError> {
    if off + 4 > buf.len() {
        return Err(WinTrustError::MalformedPe("PE header truncated (u32)".into()));
    }
    Ok(u32::from_le_bytes([
        buf[off],
        buf[off + 1],
        buf[off + 2],
        buf[off + 3],
    ]))
}

struct PeLayout {
    checksum_offset: usize,
    cert_dir_offset: usize,
    cert_table_rva: usize,
    cert_table_size: usize,
    size_of_headers: usize,
    sections: Vec<(usize, usize)>, // (pointer_to_raw_data, size_of_raw_data)
}

fn parse_pe_layout(pe: &[u8]) -> Result<PeLayout, WinTrustError> {
    if pe.len() < 0x40 || &pe[0..2] != b"MZ" {
        return Err(WinTrustError::MalformedPe("missing MZ header".into()));
    }
    let pe_off = read_u32_le(pe, 0x3C)? as usize;
    if pe_off + 24 > pe.len() || &pe[pe_off..pe_off + 4] != b"PE\0\0" {
        return Err(WinTrustError::MalformedPe("missing PE\\0\\0 signature".into()));
    }
    let num_sections = read_u16_le(pe, pe_off + 6)? as usize;
    let opt_size = read_u16_le(pe, pe_off + 20)? as usize;
    let opt_off = pe_off + 24;
    if opt_off + opt_size > pe.len() || opt_size < 96 {
        return Err(WinTrustError::MalformedPe("invalid OptionalHeader size".into()));
    }
    let magic = read_u16_le(pe, opt_off)?;
    let (data_dir_off, num_rva_off) = match magic {
        0x010B => (opt_off + 96, opt_off + 92),  // PE32
        0x020B => (opt_off + 112, opt_off + 108), // PE32+
        _ => return Err(WinTrustError::MalformedPe(format!("unknown PE magic 0x{magic:04X}"))),
    };
    let size_of_headers = read_u32_le(pe, opt_off + 60)? as usize;
    let checksum_offset = opt_off + 64;
    let num_rva = read_u32_le(pe, num_rva_off)? as usize;
    if num_rva <= 4 || data_dir_off + 5 * 8 > pe.len() {
        return Err(WinTrustError::MalformedPe("missing Certificate Table DataDirectory".into()));
    }
    // Security / Certificate Table is DataDirectory[4].
    let cert_dir_offset = data_dir_off + 4 * 8;
    let cert_table_rva = read_u32_le(pe, cert_dir_offset)? as usize;
    let cert_table_size = read_u32_le(pe, cert_dir_offset + 4)? as usize;

    let sec_table_off = opt_off + opt_size;
    let mut sections = Vec::with_capacity(num_sections);
    for i in 0..num_sections {
        let s_off = sec_table_off + i * 40;
        if s_off + 40 > pe.len() {
            return Err(WinTrustError::MalformedPe("truncated section table".into()));
        }
        let raw_size = read_u32_le(pe, s_off + 16)? as usize;
        let raw_ptr = read_u32_le(pe, s_off + 20)? as usize;
        if raw_size > 0 {
            if raw_ptr + raw_size > pe.len() {
                return Err(WinTrustError::MalformedPe("section extends past EOF".into()));
            }
            sections.push((raw_ptr, raw_size));
        }
    }
    sections.sort_by_key(|&(ptr, _)| ptr);

    if size_of_headers > pe.len() {
        return Err(WinTrustError::MalformedPe("SizeOfHeaders exceeds file length".into()));
    }

    Ok(PeLayout {
        checksum_offset,
        cert_dir_offset,
        cert_table_rva,
        cert_table_size,
        size_of_headers,
        sections,
    })
}

/// Compute the Microsoft PE Authenticode image hash, omitting `CheckSum`, the
/// Certificate Table DataDirectory entry, and the trailing `WIN_CERTIFICATE` blob.
pub fn compute_pe_authenticode_hash(
    pe: &[u8],
    alg: HashAlgorithm,
) -> Result<Vec<u8>, WinTrustError> {
    let layout = parse_pe_layout(pe)?;
    let mut buf = Vec::with_capacity(pe.len());

    // 1. DOS + PE headers up to CheckSum (skip 4 bytes).
    buf.extend_from_slice(&pe[0..layout.checksum_offset]);
    // 2. After CheckSum up to Security Directory entry (skip 8 bytes).
    buf.extend_from_slice(&pe[layout.checksum_offset + 4..layout.cert_dir_offset]);
    // 3. After Security Directory entry up to SizeOfHeaders.
    buf.extend_from_slice(&pe[layout.cert_dir_offset + 8..layout.size_of_headers]);

    // 4. Sections sorted by PointerToRawData.
    let mut sum_of_bytes = layout.size_of_headers;
    for &(ptr, size) in &layout.sections {
        buf.extend_from_slice(&pe[ptr..ptr + size]);
        sum_of_bytes = sum_of_bytes.max(ptr + size);
    }

    // 5. Remaining overlay bytes, excluding the embedded WIN_CERTIFICATE table.
    let end_without_cert = pe.len().saturating_sub(layout.cert_table_size);
    if end_without_cert > sum_of_bytes {
        buf.extend_from_slice(&pe[sum_of_bytes..end_without_cert]);
    }

    Ok(alg.hash(&buf))
}

/// Extract embedded PKCS#7 `SignedData` bytes from a PE `WIN_CERTIFICATE` table.
pub fn extract_pe_embedded_signature(pe: &[u8]) -> Result<Option<Vec<u8>>, WinTrustError> {
    let layout = parse_pe_layout(pe)?;
    if layout.cert_table_rva == 0 || layout.cert_table_size == 0 {
        return Ok(None);
    }
    let off = layout.cert_table_rva;
    if off + 8 > pe.len() || off + layout.cert_table_size > pe.len() {
        return Err(WinTrustError::MalformedPe("WIN_CERTIFICATE out of bounds".into()));
    }
    let dw_length = read_u32_le(pe, off)? as usize;
    let w_cert_type = read_u16_le(pe, off + 6)?;
    if w_cert_type != 0x0002 {
        return Err(WinTrustError::MalformedPe(format!(
            "unsupported WIN_CERTIFICATE type 0x{w_cert_type:04X}"
        )));
    }
    if dw_length < 8 || off + dw_length > pe.len() {
        return Err(WinTrustError::MalformedPe("invalid WIN_CERTIFICATE dwLength".into()));
    }
    Ok(Some(pe[off + 8..off + dw_length].to_vec()))
}

/// Embed a PKCS#7 `SignedData` blob into a PE image as a `WIN_CERTIFICATE` table.
pub fn embed_pe_signature(pe: &[u8], pkcs7_der: &[u8]) -> Result<Vec<u8>, WinTrustError> {
    let layout = parse_pe_layout(pe)?;
    let mut out = pe.to_vec();
    // Pad to 8-byte alignment before WIN_CERTIFICATE.
    while out.len() % 8 != 0 {
        out.push(0);
    }
    let cert_rva = out.len();
    let dw_len = 8 + pkcs7_der.len();
    out.extend_from_slice(&(dw_len as u32).to_le_bytes());
    out.extend_from_slice(&0x0200u16.to_le_bytes()); // WIN_CERT_REVISION_2_0
    out.extend_from_slice(&0x0002u16.to_le_bytes()); // WIN_CERT_TYPE_PKCS_SIGNED_DATA
    out.extend_from_slice(pkcs7_der);
    let cert_size = out.len() - cert_rva;

    out[layout.cert_dir_offset..layout.cert_dir_offset + 4]
        .copy_from_slice(&(cert_rva as u32).to_le_bytes());
    out[layout.cert_dir_offset + 4..layout.cert_dir_offset + 8]
        .copy_from_slice(&(cert_size as u32).to_le_bytes());
    Ok(out)
}

/// Build a minimal valid PE32+ executable image for testing Authenticode signing.
pub fn build_minimal_pe64(code_payload: &[u8]) -> Vec<u8> {
    let mut pe = vec![0u8; 0x200];
    pe[0..2].copy_from_slice(b"MZ");
    let pe_off: usize = 0x80;
    pe[0x3C..0x40].copy_from_slice(&(pe_off as u32).to_le_bytes());
    pe[pe_off..pe_off + 4].copy_from_slice(b"PE\0\0");
    // Machine = AMD64 (0x8664), NumberOfSections = 1, SizeOfOptionalHeader = 0xF0.
    pe[pe_off + 4..pe_off + 6].copy_from_slice(&0x8664u16.to_le_bytes());
    pe[pe_off + 6..pe_off + 8].copy_from_slice(&1u16.to_le_bytes());
    pe[pe_off + 20..pe_off + 22].copy_from_slice(&0x00F0u16.to_le_bytes());
    let opt = pe_off + 24;
    pe[opt..opt + 2].copy_from_slice(&0x020Bu16.to_le_bytes()); // PE32+
    pe[opt + 60..opt + 64].copy_from_slice(&0x0200u32.to_le_bytes()); // SizeOfHeaders
    pe[opt + 108..opt + 112].copy_from_slice(&16u32.to_le_bytes()); // NumberOfRvaAndSizes

    let sec = opt + 0xF0;
    pe[sec..sec + 5].copy_from_slice(b".text");
    let raw_size = code_payload.len().max(0x200);
    let aligned_size = (raw_size + 0x1FF) & !0x1FF;
    pe[sec + 16..sec + 20].copy_from_slice(&(aligned_size as u32).to_le_bytes());
    pe[sec + 20..sec + 24].copy_from_slice(&0x0200u32.to_le_bytes());

    let mut section_bytes = vec![0u8; aligned_size];
    section_bytes[..code_payload.len()].copy_from_slice(code_payload);
    pe.extend_from_slice(&section_bytes);
    pe
}

// ============================================================================
// Catalog File (`.cat`) Store & WinVerifyTrustEx Policy Engine
// ============================================================================

/// Single file hash entry inside a Windows `.cat` security catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogEntry {
    pub tag_hash: Vec<u8>,
    pub hash_alg: HashAlgorithm,
    pub file_name: Option<String>,
    pub attributes: BTreeMap<String, String>,
}

/// Signed Windows `.cat` catalog file.
#[derive(Debug, Clone)]
pub struct CatalogFile {
    pub name: String,
    pub signed_data_der: Vec<u8>,
    pub entries: Vec<CatalogEntry>,
}

/// Catalog database (mirrors `%SystemRoot%\System32\CatRoot`).
#[derive(Debug, Clone, Default)]
pub struct CatalogStore {
    catalogs: BTreeMap<String, CatalogFile>,
}

impl CatalogStore {
    pub fn new() -> Self {
        Self { catalogs: BTreeMap::new() }
    }

    pub fn add_catalog(&mut self, cat: CatalogFile) {
        self.catalogs.insert(cat.name.to_ascii_lowercase(), cat);
    }

    pub fn remove_catalog(&mut self, name: &str) -> bool {
        self.catalogs.remove(&name.to_ascii_lowercase()).is_some()
    }

    /// Look up a catalog containing `digest` for `alg`.
    pub fn lookup_by_hash(&self, digest: &[u8], alg: HashAlgorithm) -> Option<(&CatalogFile, &CatalogEntry)> {
        for cat in self.catalogs.values() {
            for entry in &cat.entries {
                if entry.hash_alg == alg && ct_eq(&entry.tag_hash, digest) {
                    return Some((cat, entry));
                }
            }
        }
        None
    }
}

/// Action GUIDs accepted by `WinVerifyTrustEx`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustActionGuid {
    WinTrustActionGenericVerifyV2,
    WinTrustActionGenericCertVerify,
    DriverActionVerify,
}

/// Verification policy bitflags.
pub mod trust_policy {
    pub const REQUIRE_TRUSTED_ROOT: u32 = 1 << 0;
    pub const CHECK_REVOCATION: u32 = 1 << 1;
    pub const ALLOW_CATALOG_LOOKUP: u32 = 1 << 2;
    pub const ALLOW_EXPIRED_CERT: u32 = 1 << 3;
    pub const REQUIRE_CODE_SIGNING_EKU: u32 = 1 << 4;
    pub const DEFAULT_POLICY: u32 =
        REQUIRE_TRUSTED_ROOT | CHECK_REVOCATION | ALLOW_CATALOG_LOOKUP | REQUIRE_CODE_SIGNING_EKU;
}

/// Subject passed to `WinVerifyTrustEx`.
#[derive(Debug, Clone)]
pub enum TrustSubject<'a> {
    PeFile { path: &'a str, bytes: &'a [u8] },
    SignedBlob { name: &'a str, signature_der: &'a [u8] },
}

/// Windows `WinVerifyTrustEx` HRESULT status codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum TrustStatus {
    Trusted = 0x0000_0000,
    NoSignature = 0x800B_0100,
    CertExpired = 0x800B_0101,
    UntrustedRoot = 0x800B_0109,
    CertRevoked = 0x800B_010C,
    WrongUsage = 0x800B_0110,
    ExplicitDistrust = 0x800B_0111,
    BadDigest = 0x8009_6010,
    MalformedSignature = 0x8009_6004,
}

/// Detailed result returned by `WinTrustEngine::win_verify_trust_ex`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinVerifyTrustResult {
    pub status: TrustStatus,
    pub signer_cn: Option<String>,
    pub catalog_name: Option<String>,
    pub detail: String,
}

/// `wintrust.dll` verification engine.
#[derive(Debug, Clone, Default)]
pub struct WinTrustEngine {
    trusted_roots: BTreeMap<String, EmbeddedCert>,
    revoked_thumbprints: Vec<[u8; 32]>,
    disallowed_thumbprints: Vec<[u8; 32]>,
    pub catalogs: CatalogStore,
}

impl WinTrustEngine {
    pub fn new() -> Self {
        Self::default()
    }

    /// Install a trusted root CA certificate into the Root store.
    pub fn add_trusted_root(&mut self, root_cert: EmbeddedCert) {
        self.trusted_roots.insert(root_cert.subject_cn.clone(), root_cert);
    }

    /// Mark a certificate thumbprint as revoked (CRL/OCSP).
    pub fn revoke_certificate(&mut self, thumbprint: [u8; 32]) {
        if !self.revoked_thumbprints.contains(&thumbprint) {
            self.revoked_thumbprints.push(thumbprint);
        }
    }

    /// Add a certificate thumbprint to the Disallowed (untrusted) store.
    pub fn disallow_certificate(&mut self, thumbprint: [u8; 32]) {
        if !self.disallowed_thumbprints.contains(&thumbprint) {
            self.disallowed_thumbprints.push(thumbprint);
        }
    }

    fn verify_signed_data_core(
        &self,
        sd: &SignedData,
        flags: u32,
        now: u64,
    ) -> Result<String, (TrustStatus, String)> {
        let signer = sd
            .signer_infos
            .first()
            .ok_or((TrustStatus::MalformedSignature, "SignedData has no SignerInfo".into()))?;
        let cert = sd
            .certificates
            .iter()
            .find(|c| c.issuer_cn == signer.issuer_cn && c.serial_number == signer.serial_number)
            .ok_or((TrustStatus::MalformedSignature, "signer certificate not found".into()))?;

        // Check explicit distrust and revocation.
        if self.disallowed_thumbprints.contains(&cert.thumbprint_sha256) {
            return Err((TrustStatus::ExplicitDistrust, format!("{} is explicitly distrusted", cert.subject_cn)));
        }
        if (flags & trust_policy::CHECK_REVOCATION) != 0
            && self.revoked_thumbprints.contains(&cert.thumbprint_sha256)
        {
            return Err((TrustStatus::CertRevoked, format!("{} has been revoked", cert.subject_cn)));
        }

        // Check validity window.
        if (flags & trust_policy::ALLOW_EXPIRED_CERT) == 0
            && (now < cert.not_before || now > cert.not_after)
        {
            return Err((TrustStatus::CertExpired, format!("{} is outside validity window", cert.subject_cn)));
        }

        // Check Code Signing EKU.
        if (flags & trust_policy::REQUIRE_CODE_SIGNING_EKU) != 0 && !cert.code_signing_eku {
            return Err((TrustStatus::WrongUsage, format!("{} lacks code-signing EKU", cert.subject_cn)));
        }

        // Check trust chain to a trusted root.
        if (flags & trust_policy::REQUIRE_TRUSTED_ROOT) != 0 {
            let root_ok = self.trusted_roots.contains_key(&cert.issuer_cn)
                || self.trusted_roots.values().any(|r| r.thumbprint_sha256 == cert.thumbprint_sha256);
            if !root_ok {
                return Err((TrustStatus::UntrustedRoot, format!("issuer {} not in trusted roots", cert.issuer_cn)));
            }
        }

        // Verify content digest and cryptographic signature tag.
        let alg = HashAlgorithm::from_oid(&signer.digest_algorithm.oid)
            .map_err(|e| (TrustStatus::MalformedSignature, e.to_string()))?;
        let actual_content_digest = alg.hash(&sd.encap_content);
        if let Some(attr_digest) = signer.message_digest_attr() {
            if !ct_eq(attr_digest, &actual_content_digest) {
                return Err((TrustStatus::BadDigest, "SignerInfo messageDigest mismatch".into()));
            }
        }
        let expected_sig = compute_signer_tag(&cert.public_key, &actual_content_digest);
        if !ct_eq(&signer.encrypted_digest, &expected_sig) {
            return Err((TrustStatus::BadDigest, "PKCS#7 encryptedDigest signature mismatch".into()));
        }

        Ok(cert.subject_cn.clone())
    }

    /// Execute `WinVerifyTrustEx` against a PE image (embedded or `.cat` catalog) or PKCS#7 blob.
    pub fn win_verify_trust_ex(
        &self,
        _action: TrustActionGuid,
        subject: &TrustSubject<'_>,
        flags: u32,
        now: u64,
    ) -> WinVerifyTrustResult {
        match subject {
            TrustSubject::SignedBlob { name, signature_der } => {
                let sd = match parse_pkcs7_signed_data(signature_der) {
                    Ok(s) => s,
                    Err(e) => {
                        return WinVerifyTrustResult {
                            status: TrustStatus::MalformedSignature,
                            signer_cn: None,
                            catalog_name: None,
                            detail: format!("{name}: {e}"),
                        };
                    }
                };
                match self.verify_signed_data_core(&sd, flags, now) {
                    Ok(cn) => WinVerifyTrustResult {
                        status: TrustStatus::Trusted,
                        signer_cn: Some(cn),
                        catalog_name: None,
                        detail: format!("{name}: verified PKCS#7 SignedData"),
                    },
                    Err((status, detail)) => WinVerifyTrustResult {
                        status,
                        signer_cn: None,
                        catalog_name: None,
                        detail,
                    },
                }
            }
            TrustSubject::PeFile { path, bytes } => {
                // 1. Check embedded Authenticode signature in PE Certificate Table.
                match extract_pe_embedded_signature(bytes) {
                    Ok(Some(sig_der)) => {
                        let sd = match parse_pkcs7_signed_data(&sig_der) {
                            Ok(s) => s,
                            Err(e) => {
                                return WinVerifyTrustResult {
                                    status: TrustStatus::MalformedSignature,
                                    signer_cn: None,
                                    catalog_name: None,
                                    detail: format!("{path}: {e}"),
                                };
                            }
                        };
                        let spc = match &sd.spc_indirect_data {
                            Some(s) => s,
                            None => {
                                return WinVerifyTrustResult {
                                    status: TrustStatus::MalformedSignature,
                                    signer_cn: None,
                                    catalog_name: None,
                                    detail: format!("{path}: missing SpcIndirectDataContent"),
                                };
                            }
                        };
                        let alg = match HashAlgorithm::from_oid(&spc.digest_algorithm.oid) {
                            Ok(a) => a,
                            Err(e) => {
                                return WinVerifyTrustResult {
                                    status: TrustStatus::MalformedSignature,
                                    signer_cn: None,
                                    catalog_name: None,
                                    detail: e.to_string(),
                                };
                            }
                        };
                        let pe_hash = match compute_pe_authenticode_hash(bytes, alg) {
                            Ok(h) => h,
                            Err(e) => {
                                return WinVerifyTrustResult {
                                    status: TrustStatus::MalformedSignature,
                                    signer_cn: None,
                                    catalog_name: None,
                                    detail: e.to_string(),
                                };
                            }
                        };
                        if !ct_eq(&pe_hash, &spc.digest) {
                            return WinVerifyTrustResult {
                                status: TrustStatus::BadDigest,
                                signer_cn: None,
                                catalog_name: None,
                                detail: format!("{path}: PE Authenticode hash mismatch"),
                            };
                        }
                        match self.verify_signed_data_core(&sd, flags, now) {
                            Ok(cn) => WinVerifyTrustResult {
                                status: TrustStatus::Trusted,
                                signer_cn: Some(cn),
                                catalog_name: None,
                                detail: format!("{path}: embedded Authenticode signature verified"),
                            },
                            Err((status, detail)) => WinVerifyTrustResult {
                                status,
                                signer_cn: None,
                                catalog_name: None,
                                detail,
                            },
                        }
                    }
                    Ok(None) => {
                        // 2. Fall back to `.cat` security catalog lookup if policy allows.
                        if (flags & trust_policy::ALLOW_CATALOG_LOOKUP) != 0 {
                            if let Ok(pe_sha256) =
                                compute_pe_authenticode_hash(bytes, HashAlgorithm::Sha256)
                            {
                                if let Some((cat, _entry)) =
                                    self.catalogs.lookup_by_hash(&pe_sha256, HashAlgorithm::Sha256)
                                {
                                    let sd = match parse_pkcs7_signed_data(&cat.signed_data_der) {
                                        Ok(s) => s,
                                        Err(e) => {
                                            return WinVerifyTrustResult {
                                                status: TrustStatus::MalformedSignature,
                                                signer_cn: None,
                                                catalog_name: Some(cat.name.clone()),
                                                detail: e.to_string(),
                                            };
                                        }
                                    };
                                    return match self.verify_signed_data_core(&sd, flags, now) {
                                        Ok(cn) => WinVerifyTrustResult {
                                            status: TrustStatus::Trusted,
                                            signer_cn: Some(cn),
                                            catalog_name: Some(cat.name.clone()),
                                            detail: format!(
                                                "{path}: verified via catalog {}",
                                                cat.name
                                            ),
                                        },
                                        Err((status, detail)) => WinVerifyTrustResult {
                                            status,
                                            signer_cn: None,
                                            catalog_name: Some(cat.name.clone()),
                                            detail,
                                        },
                                    };
                                }
                            }
                        }
                        WinVerifyTrustResult {
                            status: TrustStatus::NoSignature,
                            signer_cn: None,
                            catalog_name: None,
                            detail: format!("{path}: no embedded signature or catalog entry"),
                        }
                    }
                    Err(e) => WinVerifyTrustResult {
                        status: TrustStatus::MalformedSignature,
                        signer_cn: None,
                        catalog_name: None,
                        detail: format!("{path}: {e}"),
                    },
                }
            }
        }
    }
}

// ============================================================================
// Part 2: DPAPI Server (`dpapisrv.dll`) MasterKey Manager
// ============================================================================

/// Default Windows DPAPI MasterKey lifetime (90 days in seconds).
pub const DEFAULT_MASTERKEY_LIFETIME_SECS: u64 = 90 * 86_400;

/// 16-byte GUID indexing a DPAPI MasterKey.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct MasterKeyGuid(pub [u8; 16]);

impl MasterKeyGuid {
    pub fn to_string_repr(self) -> String {
        let b = self.0;
        let d1 = u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
        let d2 = u16::from_be_bytes([b[4], b[5]]);
        let d3 = u16::from_be_bytes([b[6], b[7]]);
        format!(
            "{d1:08x}-{d2:04x}-{d3:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
        )
    }
}

/// Errors returned by `DpapiServer`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DpapiError {
    UnknownUser(String),
    UnknownMasterKey(String),
    KeyRevoked(String),
    DecryptionFailed(String),
    BackupPolicyUnavailable(String),
    MalformedBlob(String),
}

impl fmt::Display for DpapiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownUser(u) => write!(f, "unknown DPAPI user SID: {u}"),
            Self::UnknownMasterKey(g) => write!(f, "unknown DPAPI MasterKey: {g}"),
            Self::KeyRevoked(g) => write!(f, "DPAPI MasterKey revoked: {g}"),
            Self::DecryptionFailed(m) => write!(f, "DPAPI decryption failed: {m}"),
            Self::BackupPolicyUnavailable(m) => write!(f, "DPAPI backup policy unavailable: {m}"),
            Self::MalformedBlob(m) => write!(f, "malformed DPAPI blob: {m}"),
        }
    }
}

impl std::error::Error for DpapiError {}

/// Backup and recovery policy for a user's DPAPI MasterKeys.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackupRecoveryPolicy {
    /// Local workstation mode: protected only by user credential hash.
    LocalUserOnly,
    /// Domain backup key (MS-BKRP): every MasterKey also stores a copy sealed under the DC backup key.
    DomainBackupKey {
        domain_key_guid: MasterKeyGuid,
        domain_backup_secret: [u8; 32],
    },
    /// Enterprise recovery agent key: MasterKey also sealed under recovery agent secret.
    RecoveryAgent {
        agent_name: String,
        recovery_secret: [u8; 32],
    },
}

/// Lifecycle state of a DPAPI MasterKey.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MasterKeyState {
    Active,
    Rotated,
    Recovered,
    Revoked,
}

/// Stored 64-byte DPAPI MasterKey record (encrypted at rest).
#[derive(Debug, Clone)]
pub struct MasterKeyRecord {
    pub guid: MasterKeyGuid,
    pub version: u32,
    pub created_at: u64,
    pub expires_at: u64,
    pub state: MasterKeyState,
    pub salt: [u8; 16],
    pub pbkdf2_rounds: u32,
    pub encrypted_master_key: Vec<u8>,
    pub backup_blob: Option<Vec<u8>>,
}

/// Public summary of a MasterKey record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MasterKeySummary {
    pub guid: MasterKeyGuid,
    pub created_at: u64,
    pub expires_at: u64,
    pub state: MasterKeyState,
    pub is_preferred: bool,
    pub has_backup: bool,
}

/// Per-user DPAPI MasterKey store.
#[derive(Debug, Clone)]
pub struct UserMasterKeyStore {
    pub user_sid: String,
    pub preferred_guid: Option<MasterKeyGuid>,
    pub policy: BackupRecoveryPolicy,
    pub rotation_interval_secs: u64,
    pub keys: BTreeMap<MasterKeyGuid, MasterKeyRecord>,
}

/// `dpapisrv.dll` MasterKey manager and blob protector.
#[derive(Debug, Clone)]
pub struct DpapiServer {
    stores: BTreeMap<String, UserMasterKeyStore>,
    entropy_counter: u64,
    pub pbkdf2_rounds: u32,
}

impl Default for DpapiServer {
    fn default() -> Self {
        Self::new()
    }
}

impl DpapiServer {
    pub fn new() -> Self {
        Self {
            stores: BTreeMap::new(),
            entropy_counter: 1,
            pbkdf2_rounds: 64,
        }
    }

    fn next_bytes_64(&mut self, label: &str, sid: &str, now: u64) -> [u8; 64] {
        let c = self.entropy_counter;
        self.entropy_counter = self.entropy_counter.wrapping_add(1);
        let seed_a = format!("DPAPI-MK-A:{label}:{sid}:{now}:{c}");
        let seed_b = format!("DPAPI-MK-B:{label}:{sid}:{now}:{c}");
        let a = sha256(seed_a.as_bytes());
        let b = sha256(seed_b.as_bytes());
        let mut out = [0u8; 64];
        out[..32].copy_from_slice(&a);
        out[32..64].copy_from_slice(&b);
        out
    }

    fn next_bytes_16(&mut self, label: &str, sid: &str, now: u64) -> [u8; 16] {
        let c = self.entropy_counter;
        self.entropy_counter = self.entropy_counter.wrapping_add(1);
        let h = sha256(format!("DPAPI-16:{label}:{sid}:{now}:{c}").as_bytes());
        let mut out = [0u8; 16];
        out.copy_from_slice(&h[..16]);
        out
    }

    fn derive_wrap_key(user_sid: &str, user_cred_hash: &[u8], salt: &[u8; 16], rounds: u32) -> [u8; 32] {
        let mut pwd = Vec::with_capacity(user_cred_hash.len() + user_sid.len());
        pwd.extend_from_slice(user_cred_hash);
        pwd.extend_from_slice(user_sid.as_bytes());
        let derived = pbkdf2_hmac_sha256(&pwd, salt, rounds, 32);
        let mut key = [0u8; 32];
        key.copy_from_slice(&derived);
        key
    }

    fn wrap_backup(policy: &BackupRecoveryPolicy, guid: MasterKeyGuid, mk: &[u8; 64]) -> Option<Vec<u8>> {
        match policy {
            BackupRecoveryPolicy::LocalUserOnly => None,
            BackupRecoveryPolicy::DomainBackupKey { domain_backup_secret, .. } => {
                let mut dom = b"DPAPI-DOMAIN-BACKUP:".to_vec();
                dom.extend_from_slice(&guid.0);
                Some(seal_authenticated(domain_backup_secret, &dom, mk))
            }
            BackupRecoveryPolicy::RecoveryAgent { recovery_secret, .. } => {
                let mut dom = b"DPAPI-RECOVERY-AGENT:".to_vec();
                dom.extend_from_slice(&guid.0);
                Some(seal_authenticated(recovery_secret, &dom, mk))
            }
        }
    }

    fn create_master_key_record(
        &mut self,
        user_sid: &str,
        user_cred_hash: &[u8],
        policy: &BackupRecoveryPolicy,
        rotation_interval_secs: u64,
        now: u64,
    ) -> MasterKeyRecord {
        let guid = MasterKeyGuid(self.next_bytes_16("GUID", user_sid, now));
        let salt = self.next_bytes_16("SALT", user_sid, now);
        let raw_mk = self.next_bytes_64("MASTERKEY", user_sid, now);
        let rounds = self.pbkdf2_rounds;
        let wrap_key = Self::derive_wrap_key(user_sid, user_cred_hash, &salt, rounds);
        let mut dom = b"DPAPI-MK-WRAP:".to_vec();
        dom.extend_from_slice(&guid.0);
        let encrypted_master_key = seal_authenticated(&wrap_key, &dom, &raw_mk);
        let backup_blob = Self::wrap_backup(policy, guid, &raw_mk);

        MasterKeyRecord {
            guid,
            version: 2,
            created_at: now,
            expires_at: now.saturating_add(rotation_interval_secs),
            state: MasterKeyState::Active,
            salt,
            pbkdf2_rounds: rounds,
            encrypted_master_key,
            backup_blob,
        }
    }

    fn unwrap_record(
        user_sid: &str,
        rec: &MasterKeyRecord,
        user_cred_hash: &[u8],
    ) -> Result<[u8; 64], DpapiError> {
        if rec.state == MasterKeyState::Revoked {
            return Err(DpapiError::KeyRevoked(rec.guid.to_string_repr()));
        }
        let wrap_key = Self::derive_wrap_key(user_sid, user_cred_hash, &rec.salt, rec.pbkdf2_rounds);
        let mut dom = b"DPAPI-MK-WRAP:".to_vec();
        dom.extend_from_slice(&rec.guid.0);
        let plain = unseal_authenticated(&wrap_key, &dom, &rec.encrypted_master_key)
            .map_err(|_| DpapiError::DecryptionFailed("invalid user credential hash".into()))?;
        if plain.len() != 64 {
            return Err(DpapiError::DecryptionFailed("corrupt 64-byte MasterKey".into()));
        }
        let mut out = [0u8; 64];
        out.copy_from_slice(&plain);
        Ok(out)
    }

    /// Provision a per-user DPAPI store and generate the initial 64-byte MasterKey.
    pub fn provision_user(
        &mut self,
        user_sid: &str,
        user_cred_hash: &[u8],
        policy: BackupRecoveryPolicy,
        now: u64,
    ) -> MasterKeyGuid {
        let interval = DEFAULT_MASTERKEY_LIFETIME_SECS;
        let rec = self.create_master_key_record(user_sid, user_cred_hash, &policy, interval, now);
        let guid = rec.guid;
        let mut keys = BTreeMap::new();
        keys.insert(guid, rec);
        self.stores.insert(
            user_sid.to_string(),
            UserMasterKeyStore {
                user_sid: user_sid.to_string(),
                preferred_guid: Some(guid),
                policy,
                rotation_interval_secs: interval,
                keys,
            },
        );
        guid
    }

    /// Rotate a user's preferred MasterKey, preserving older keys for decrypting existing blobs.
    pub fn rotate_master_key(
        &mut self,
        user_sid: &str,
        user_cred_hash: &[u8],
        now: u64,
    ) -> Result<MasterKeyGuid, DpapiError> {
        let (policy, interval, old_pref) = {
            let store = self
                .stores
                .get(user_sid)
                .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
            (store.policy.clone(), store.rotation_interval_secs, store.preferred_guid)
        };
        let new_rec =
            self.create_master_key_record(user_sid, user_cred_hash, &policy, interval, now);
        let new_guid = new_rec.guid;
        let store = self
            .stores
            .get_mut(user_sid)
            .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
        if let Some(old_g) = old_pref {
            if let Some(old_rec) = store.keys.get_mut(&old_g) {
                if old_rec.state == MasterKeyState::Active {
                    old_rec.state = MasterKeyState::Rotated;
                }
            }
        }
        store.keys.insert(new_guid, new_rec);
        store.preferred_guid = Some(new_guid);
        Ok(new_guid)
    }

    /// Retrieve the preferred 64-byte MasterKey, auto-rotating if expired.
    pub fn get_preferred_master_key(
        &mut self,
        user_sid: &str,
        user_cred_hash: &[u8],
        now: u64,
    ) -> Result<(MasterKeyGuid, [u8; 64]), DpapiError> {
        let needs_rotation = {
            let store = self
                .stores
                .get(user_sid)
                .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
            match store.preferred_guid.and_then(|g| store.keys.get(&g)) {
                Some(rec) => now >= rec.expires_at || rec.state == MasterKeyState::Revoked,
                None => true,
            }
        };
        if needs_rotation {
            self.rotate_master_key(user_sid, user_cred_hash, now)?;
        }
        let store = self
            .stores
            .get(user_sid)
            .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
        let guid = store
            .preferred_guid
            .ok_or_else(|| DpapiError::UnknownMasterKey("no preferred key".into()))?;
        let rec = store
            .keys
            .get(&guid)
            .ok_or_else(|| DpapiError::UnknownMasterKey(guid.to_string_repr()))?;
        let mk = Self::unwrap_record(user_sid, rec, user_cred_hash)?;
        Ok((guid, mk))
    }

    /// Retrieve a specific 64-byte MasterKey by GUID.
    pub fn get_master_key(
        &self,
        user_sid: &str,
        guid: MasterKeyGuid,
        user_cred_hash: &[u8],
    ) -> Result<[u8; 64], DpapiError> {
        let store = self
            .stores
            .get(user_sid)
            .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
        let rec = store
            .keys
            .get(&guid)
            .ok_or_else(|| DpapiError::UnknownMasterKey(guid.to_string_repr()))?;
        Self::unwrap_record(user_sid, rec, user_cred_hash)
    }

    /// Re-wrap all non-revoked MasterKeys when a user changes their password.
    pub fn update_user_credential(
        &mut self,
        user_sid: &str,
        old_cred_hash: &[u8],
        new_cred_hash: &[u8],
    ) -> Result<usize, DpapiError> {
        let store = self
            .stores
            .get_mut(user_sid)
            .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
        let mut rewrapped = 0usize;
        for rec in store.keys.values_mut() {
            if rec.state == MasterKeyState::Revoked {
                continue;
            }
            let raw_mk = Self::unwrap_record(user_sid, rec, old_cred_hash)?;
            let new_wrap =
                Self::derive_wrap_key(user_sid, new_cred_hash, &rec.salt, rec.pbkdf2_rounds);
            let mut dom = b"DPAPI-MK-WRAP:".to_vec();
            dom.extend_from_slice(&rec.guid.0);
            rec.encrypted_master_key = seal_authenticated(&new_wrap, &dom, &raw_mk);
            rewrapped += 1;
        }
        Ok(rewrapped)
    }

    /// Recover a 64-byte MasterKey via the domain backup or recovery agent key and re-wrap it
    /// under `new_cred_hash`.
    pub fn recover_master_key_with_backup(
        &mut self,
        user_sid: &str,
        guid: MasterKeyGuid,
        backup_secret: &[u8; 32],
        new_cred_hash: &[u8],
    ) -> Result<[u8; 64], DpapiError> {
        let store = self
            .stores
            .get_mut(user_sid)
            .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
        let domain_prefix: &[u8] = match &store.policy {
            BackupRecoveryPolicy::LocalUserOnly => {
                return Err(DpapiError::BackupPolicyUnavailable(
                    "user store is LocalUserOnly".into(),
                ));
            }
            BackupRecoveryPolicy::DomainBackupKey { .. } => b"DPAPI-DOMAIN-BACKUP:",
            BackupRecoveryPolicy::RecoveryAgent { .. } => b"DPAPI-RECOVERY-AGENT:",
        };
        let rec = store
            .keys
            .get_mut(&guid)
            .ok_or_else(|| DpapiError::UnknownMasterKey(guid.to_string_repr()))?;
        let backup = rec
            .backup_blob
            .as_deref()
            .ok_or_else(|| DpapiError::BackupPolicyUnavailable("no backup blob stored".into()))?;
        let mut dom = domain_prefix.to_vec();
        dom.extend_from_slice(&guid.0);
        let raw = unseal_authenticated(backup_secret, &dom, backup)
            .map_err(|_| DpapiError::DecryptionFailed("invalid backup/recovery secret".into()))?;
        if raw.len() != 64 {
            return Err(DpapiError::DecryptionFailed("corrupt recovered MasterKey".into()));
        }
        let mut mk = [0u8; 64];
        mk.copy_from_slice(&raw);

        let new_wrap = Self::derive_wrap_key(user_sid, new_cred_hash, &rec.salt, rec.pbkdf2_rounds);
        let mut wrap_dom = b"DPAPI-MK-WRAP:".to_vec();
        wrap_dom.extend_from_slice(&guid.0);
        rec.encrypted_master_key = seal_authenticated(&new_wrap, &wrap_dom, &mk);
        rec.state = MasterKeyState::Recovered;
        Ok(mk)
    }

    /// Revoke a MasterKey so it can no longer be unwrapped.
    pub fn revoke_master_key(&mut self, user_sid: &str, guid: MasterKeyGuid) -> Result<(), DpapiError> {
        let store = self
            .stores
            .get_mut(user_sid)
            .ok_or_else(|| DpapiError::UnknownUser(user_sid.to_string()))?;
        let rec = store
            .keys
            .get_mut(&guid)
            .ok_or_else(|| DpapiError::UnknownMasterKey(guid.to_string_repr()))?;
        rec.state = MasterKeyState::Revoked;
        Ok(())
    }

    /// List all MasterKeys for a user SID.
    pub fn list_master_keys(&self, user_sid: &str) -> Vec<MasterKeySummary> {
        let Some(store) = self.stores.get(user_sid) else {
            return Vec::new();
        };
        store
            .keys
            .values()
            .map(|rec| MasterKeySummary {
                guid: rec.guid,
                created_at: rec.created_at,
                expires_at: rec.expires_at,
                state: rec.state,
                is_preferred: store.preferred_guid == Some(rec.guid),
                has_backup: rec.backup_blob.is_some(),
            })
            .collect()
    }

    /// Protect plaintext using the user's preferred DPAPI MasterKey (producing a binary DPAPI blob).
    pub fn protect_data(
        &mut self,
        user_sid: &str,
        user_cred_hash: &[u8],
        plaintext: &[u8],
        optional_entropy: &[u8],
        description: &str,
        now: u64,
    ) -> Result<Vec<u8>, DpapiError> {
        let (guid, mk) = self.get_preferred_master_key(user_sid, user_cred_hash, now)?;
        let salt = self.next_bytes_16("BLOB-SALT", user_sid, now);
        let mut key_seed = Vec::with_capacity(16 + optional_entropy.len());
        key_seed.extend_from_slice(&salt);
        key_seed.extend_from_slice(optional_entropy);
        let session_key = hmac_sha256(&mk, &key_seed);
        let sealed = seal_authenticated(&session_key, b"DPAPI-BLOB-V1", plaintext);

        // Wire layout: "DPAP" | ver(u32) | guid(16) | salt(16) | desc_len(u32) | desc | ct_len(u32) | ct
        let desc_bytes = description.as_bytes();
        let mut out = Vec::with_capacity(4 + 4 + 16 + 16 + 4 + desc_bytes.len() + 4 + sealed.len());
        out.extend_from_slice(b"DPAP");
        out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&guid.0);
        out.extend_from_slice(&salt);
        out.extend_from_slice(&(desc_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(desc_bytes);
        out.extend_from_slice(&(sealed.len() as u32).to_le_bytes());
        out.extend_from_slice(&sealed);
        Ok(out)
    }

    /// Unprotect a DPAPI blob using the GUID-indexed MasterKey stored for `user_sid`.
    pub fn unprotect_data(
        &self,
        user_sid: &str,
        user_cred_hash: &[u8],
        blob: &[u8],
        optional_entropy: &[u8],
    ) -> Result<(Vec<u8>, String), DpapiError> {
        if blob.len() < 48 || &blob[0..4] != b"DPAP" {
            return Err(DpapiError::MalformedBlob("missing DPAP header".into()));
        }
        let mut guid_bytes = [0u8; 16];
        guid_bytes.copy_from_slice(&blob[8..24]);
        let guid = MasterKeyGuid(guid_bytes);
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&blob[24..40]);
        let desc_len = u32::from_le_bytes([blob[40], blob[41], blob[42], blob[43]]) as usize;
        if 44 + desc_len + 4 > blob.len() {
            return Err(DpapiError::MalformedBlob("truncated DPAPI description".into()));
        }
        let description = String::from_utf8(blob[44..44 + desc_len].to_vec())
            .map_err(|_| DpapiError::MalformedBlob("invalid UTF-8 description".into()))?;
        let ct_off = 44 + desc_len;
        let ct_len = u32::from_le_bytes([
            blob[ct_off],
            blob[ct_off + 1],
            blob[ct_off + 2],
            blob[ct_off + 3],
        ]) as usize;
        if ct_off + 4 + ct_len != blob.len() {
            return Err(DpapiError::MalformedBlob("truncated DPAPI ciphertext".into()));
        }
        let sealed = &blob[ct_off + 4..];

        let mk = self.get_master_key(user_sid, guid, user_cred_hash)?;
        let mut key_seed = Vec::with_capacity(16 + optional_entropy.len());
        key_seed.extend_from_slice(&salt);
        key_seed.extend_from_slice(optional_entropy);
        let session_key = hmac_sha256(&mk, &key_seed);
        let plain = unseal_authenticated(&session_key, b"DPAPI-BLOB-V1", sealed)
            .map_err(|_| DpapiError::DecryptionFailed("blob MAC or entropy mismatch".into()))?;
        Ok((plain, description))
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wintrust_pe_authenticode_sign_verify_and_tamper_detection() {
        let root_cert = EmbeddedCert::new(
            "VibeOS Root CA",
            "VibeOS Root CA",
            vec![0x01],
            1_000,
            9_000_000,
            b"ROOT-CA-PUBKEY".to_vec(),
            true,
            true,
        );
        let signer_cert = EmbeddedCert::new(
            "VibeOS Code Signer",
            "VibeOS Root CA",
            vec![0x10, 0x20],
            1_000,
            5_000_000,
            b"SIGNER-PUBKEY-BYTES".to_vec(),
            false,
            true,
        );

        let pe = build_minimal_pe64(b"\x90\x90\xC3vibeOS-native-binary");
        let pe_hash = compute_pe_authenticode_hash(&pe, HashAlgorithm::Sha256).unwrap();
        let spc = SpcIndirectDataContent {
            data_type_oid: OID_SPC_PE_IMAGE_DATA.to_string(),
            digest_algorithm: AlgorithmIdentifier::new(OID_SHA256),
            digest: pe_hash,
        };
        let pkcs7_der = build_pkcs7_signed_data(
            OID_SPC_INDIRECT_DATA_CONTENT,
            &spc.encode_der().unwrap(),
            HashAlgorithm::Sha256,
            &signer_cert,
            &[root_cert.clone()],
        )
        .unwrap();
        let signed_pe = embed_pe_signature(&pe, &pkcs7_der).unwrap();

        let mut engine = WinTrustEngine::new();
        engine.add_trusted_root(root_cert);

        let res = engine.win_verify_trust_ex(
            TrustActionGuid::WinTrustActionGenericVerifyV2,
            &TrustSubject::PeFile { path: "C:\\Windows\\notepad.exe", bytes: &signed_pe },
            trust_policy::DEFAULT_POLICY,
            2_000,
        );
        assert_eq!(res.status, TrustStatus::Trusted);
        assert_eq!(res.signer_cn.as_deref(), Some("VibeOS Code Signer"));

        // Tampering with .text code flips the Authenticode hash -> BadDigest.
        let mut tampered = signed_pe.clone();
        tampered[0x200] ^= 0xFF;
        let bad = engine.win_verify_trust_ex(
            TrustActionGuid::WinTrustActionGenericVerifyV2,
            &TrustSubject::PeFile { path: "C:\\Windows\\notepad.exe", bytes: &tampered },
            trust_policy::DEFAULT_POLICY,
            2_000,
        );
        assert_eq!(bad.status, TrustStatus::BadDigest);

        // Revoking the signer certificate -> CertRevoked.
        engine.revoke_certificate(signer_cert.thumbprint_sha256);
        let rev = engine.win_verify_trust_ex(
            TrustActionGuid::WinTrustActionGenericVerifyV2,
            &TrustSubject::PeFile { path: "C:\\Windows\\notepad.exe", bytes: &signed_pe },
            trust_policy::DEFAULT_POLICY,
            2_000,
        );
        assert_eq!(rev.status, TrustStatus::CertRevoked);
    }

    #[test]
    fn wintrust_catalog_file_lookup_verifies_unsigned_pe() {
        let root_cert = EmbeddedCert::new(
            "Microsoft Windows Root",
            "Microsoft Windows Root",
            vec![0x01],
            100,
            10_000_000,
            b"MS-ROOT-KEY".to_vec(),
            true,
            true,
        );
        let cat_signer = EmbeddedCert::new(
            "Microsoft Windows Component Publisher",
            "Microsoft Windows Root",
            vec![0x55],
            100,
            10_000_000,
            b"MS-CAT-KEY".to_vec(),
            false,
            true,
        );

        let pe = build_minimal_pe64(b"unsigned-but-catalog-signed-driver");
        let pe_hash = compute_pe_authenticode_hash(&pe, HashAlgorithm::Sha256).unwrap();
        let cat_sig = build_pkcs7_signed_data(
            OID_CTL_TRUST_LIST,
            &pe_hash,
            HashAlgorithm::Sha256,
            &cat_signer,
            &[],
        )
        .unwrap();

        let mut engine = WinTrustEngine::new();
        engine.add_trusted_root(root_cert);
        engine.catalogs.add_catalog(CatalogFile {
            name: "nt5.cat".into(),
            signed_data_der: cat_sig,
            entries: vec![CatalogEntry {
                tag_hash: pe_hash,
                hash_alg: HashAlgorithm::Sha256,
                file_name: Some("vibe.sys".into()),
                attributes: BTreeMap::new(),
            }],
        });

        let res = engine.win_verify_trust_ex(
            TrustActionGuid::DriverActionVerify,
            &TrustSubject::PeFile { path: "C:\\Windows\\System32\\drivers\\vibe.sys", bytes: &pe },
            trust_policy::DEFAULT_POLICY,
            5_000,
        );
        assert_eq!(res.status, TrustStatus::Trusted);
        assert_eq!(res.catalog_name.as_deref(), Some("nt5.cat"));
    }

    #[test]
    fn dpapisrv_masterkey_rotation_password_change_and_domain_backup_recovery() {
        let mut dpapi = DpapiServer::new();
        let sid = "S-1-5-21-1000-2000-3000-1001";
        let old_cred = sha256(b"initial-password");
        let new_cred = sha256(b"rotated-password");
        let domain_secret = [0xD1u8; 32];
        let policy = BackupRecoveryPolicy::DomainBackupKey {
            domain_key_guid: MasterKeyGuid([0xAA; 16]),
            domain_backup_secret: domain_secret,
        };

        let mk1 = dpapi.provision_user(sid, &old_cred, policy, 1_000);
        let blob1 = dpapi
            .protect_data(sid, &old_cred, b"chrome-cookie-key", b"app-entropy", "Cookies", 1_010)
            .unwrap();

        // Explicit rotation keeps mk1 readable for old blobs while sealing new blobs with mk2.
        let mk2 = dpapi.rotate_master_key(sid, &old_cred, 2_000).unwrap();
        assert_ne!(mk1, mk2);
        let blob2 = dpapi
            .protect_data(sid, &old_cred, b"ssh-agent-secret", b"", "SSH", 2_010)
            .unwrap();

        assert_eq!(dpapi.list_master_keys(sid).len(), 2);
        assert_eq!(
            dpapi.unprotect_data(sid, &old_cred, &blob1, b"app-entropy").unwrap().0,
            b"chrome-cookie-key"
        );
        assert_eq!(
            dpapi.unprotect_data(sid, &old_cred, &blob2, b"").unwrap().0,
            b"ssh-agent-secret"
        );

        // Password change re-wraps both MasterKeys.
        assert_eq!(dpapi.update_user_credential(sid, &old_cred, &new_cred).unwrap(), 2);
        assert!(dpapi.unprotect_data(sid, &old_cred, &blob1, b"app-entropy").is_err());
        assert_eq!(
            dpapi.unprotect_data(sid, &new_cred, &blob1, b"app-entropy").unwrap().0,
            b"chrome-cookie-key"
        );

        // Simulated forgotten password: recover mk2 via DomainBackupKey and re-wrap under reset_cred.
        let reset_cred = sha256(b"admin-reset-password");
        let recovered = dpapi
            .recover_master_key_with_backup(sid, mk2, &domain_secret, &reset_cred)
            .unwrap();
        assert_eq!(recovered.len(), 64);
        assert_eq!(
            dpapi.unprotect_data(sid, &reset_cred, &blob2, b"").unwrap().0,
            b"ssh-agent-secret"
        );
    }
}
