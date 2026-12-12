//! Windows cryptography subsystem (`crypt32.dll`, `bcrypt.dll` CNG, DPAPI,
//! X.509 certificate stores, and Authenticode `WinVerifyTrust`).
//!
//! Pure-Rust, zero-dependency implementation targeting both `x86_64` and
//! `wasm32-unknown-unknown`.

#![allow(dead_code)]

use std::fmt;

pub mod aes;
pub mod dpapi;
pub mod hash;
pub mod x509;

pub use aes::{
    AES_BLOCK_SIZE, Aes128, Aes256, AesCipher, aes_cbc_decrypt, aes_cbc_encrypt, aes_ctr_crypt,
    aes_ctr_xcrypt, pkcs7_pad, pkcs7_unpad,
};
pub use dpapi::{
    CRYPTPROTECT_AUDIT, CRYPTPROTECT_LOCAL_MACHINE, CRYPTPROTECT_UI_FORBIDDEN,
    CRYPTPROTECT_VERIFY_PROTECTION, DpapiContext, DpapiUnprotectedData,
};
pub use hash::{
    BCRYPT_ALG_HANDLE_HMAC_FLAG, BcryptAlgHandle, BcryptEngine, BcryptHashHandle, ChaCha20Rng,
    Hasher, HmacSha256, Md5, Sha1, Sha256, crypt_gen_random, hmac_sha256, md5, pbkdf2_hmac_sha256,
    sha1, sha256,
};
pub use x509::{
    AuthenticodeSubject, CertFindCriteria, CertStore, CertStoreHandle, CertStoreManager,
    CertificateInfo, DerElement, DerTagClass, DerTime, DerValue, SystemStoreKind,
    TrustVerificationResult, WINTRUST_ACTION_GENERIC_VERIFY_V2, WinTrustAction, WinTrustPolicy,
    parse_der, parse_x509_der,
};

// ---------------------------------------------------------------------------
// NTSTATUS / CryptoAPI / WinTrust status codes
// ---------------------------------------------------------------------------

pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_INVALID_HANDLE: u32 = 0xC000_0008;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_BUFFER_TOO_SMALL: u32 = 0xC000_0023;
pub const STATUS_NOT_SUPPORTED: u32 = 0xC000_00BB;
pub const STATUS_NOT_FOUND: u32 = 0xC000_0225;
pub const STATUS_AUTH_TAG_MISMATCH: u32 = 0xC000_A002;

pub const NTE_BAD_KEY: u32 = 0x8009_0003;
pub const NTE_BAD_DATA: u32 = 0x8009_0005;
pub const NTE_BAD_ALGID: u32 = 0x8009_0008;
pub const CRYPT_E_HASH_VALUE: u32 = 0x8009_1007;
pub const CRYPT_E_BAD_ENCODE: u32 = 0x8009_2002;
pub const CRYPT_E_NOT_FOUND: u32 = 0x8009_2004;

pub const TRUST_E_SUBJECT_NOT_TRUSTED: u32 = 0x800B_0004;
pub const TRUST_E_NOSIGNATURE: u32 = 0x800B_0100;
pub const CERT_E_EXPIRED: u32 = 0x800B_0101;
pub const CERT_E_UNTRUSTEDROOT: u32 = 0x800B_0109;
pub const CERT_E_CHAINING: u32 = 0x800B_010A;
pub const TRUST_E_EXPLICIT_DISTRUST: u32 = 0x800B_0111;

// ---------------------------------------------------------------------------
// Legacy CryptoAPI ALG_ID constants
// ---------------------------------------------------------------------------

pub const CALG_MD5: u32 = 0x0000_8003;
pub const CALG_SHA1: u32 = 0x0000_8004;
pub const CALG_SHA_256: u32 = 0x0000_800C;
pub const CALG_AES_128: u32 = 0x0000_660E;
pub const CALG_AES_256: u32 = 0x0000_6610;

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CryptoError {
    InvalidHandle,
    InvalidParameter(&'static str),
    InvalidKeyLength(usize),
    BufferTooSmall { needed: usize, provided: usize },
    UnsupportedAlgorithm(String),
    BadPadding,
    AuthenticationFailed,
    BadEncoding(&'static str),
    NotFound,
}

impl CryptoError {
    pub fn to_status(&self) -> u32 {
        match self {
            CryptoError::InvalidHandle => STATUS_INVALID_HANDLE,
            CryptoError::InvalidParameter(_) => STATUS_INVALID_PARAMETER,
            CryptoError::InvalidKeyLength(_) => NTE_BAD_KEY,
            CryptoError::BufferTooSmall { .. } => STATUS_BUFFER_TOO_SMALL,
            CryptoError::UnsupportedAlgorithm(_) => NTE_BAD_ALGID,
            CryptoError::BadPadding => NTE_BAD_DATA,
            CryptoError::AuthenticationFailed => STATUS_AUTH_TAG_MISMATCH,
            CryptoError::BadEncoding(_) => CRYPT_E_BAD_ENCODE,
            CryptoError::NotFound => CRYPT_E_NOT_FOUND,
        }
    }
}

impl fmt::Display for CryptoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CryptoError::InvalidHandle => write!(f, "invalid cryptographic handle"),
            CryptoError::InvalidParameter(msg) => write!(f, "invalid parameter: {msg}"),
            CryptoError::InvalidKeyLength(len) => write!(f, "invalid key length: {len} bytes"),
            CryptoError::BufferTooSmall { needed, provided } => {
                write!(f, "buffer too small: need {needed} bytes, got {provided}")
            }
            CryptoError::UnsupportedAlgorithm(name) => {
                write!(f, "unsupported algorithm: {name}")
            }
            CryptoError::BadPadding => write!(f, "invalid PKCS#7 padding"),
            CryptoError::AuthenticationFailed => write!(f, "authentication tag mismatch"),
            CryptoError::BadEncoding(msg) => write!(f, "bad DER/blob encoding: {msg}"),
            CryptoError::NotFound => write!(f, "cryptographic object not found"),
        }
    }
}

impl std::error::Error for CryptoError {}

// ---------------------------------------------------------------------------
// Algorithm enums
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HashAlgorithm {
    Md5,
    Sha1,
    Sha256,
}

impl HashAlgorithm {
    pub fn from_cng_name(name: &str) -> Option<Self> {
        match name.to_ascii_uppercase().as_str() {
            "MD5" => Some(Self::Md5),
            "SHA1" | "SHA-1" => Some(Self::Sha1),
            "SHA256" | "SHA-256" => Some(Self::Sha256),
            _ => None,
        }
    }

    pub fn cng_name(self) -> &'static str {
        match self {
            Self::Md5 => "MD5",
            Self::Sha1 => "SHA1",
            Self::Sha256 => "SHA256",
        }
    }

    pub fn digest_len(self) -> usize {
        match self {
            Self::Md5 => 16,
            Self::Sha1 => 20,
            Self::Sha256 => 32,
        }
    }

    pub fn block_len(self) -> usize {
        64
    }

    pub fn calg_id(self) -> u32 {
        match self {
            Self::Md5 => CALG_MD5,
            Self::Sha1 => CALG_SHA1,
            Self::Sha256 => CALG_SHA_256,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CipherAlgorithm {
    Aes128,
    Aes256,
}

impl CipherAlgorithm {
    pub fn from_cng_name(name: &str) -> Option<Self> {
        match name.to_ascii_uppercase().as_str() {
            "AES128" | "AES-128" => Some(Self::Aes128),
            "AES" | "AES256" | "AES-256" => Some(Self::Aes256),
            _ => None,
        }
    }

    pub fn key_len(self) -> usize {
        match self {
            Self::Aes128 => 16,
            Self::Aes256 => 32,
        }
    }

    pub fn block_len(self) -> usize {
        AES_BLOCK_SIZE
    }

    pub fn calg_id(self) -> u32 {
        match self {
            Self::Aes128 => CALG_AES_128,
            Self::Aes256 => CALG_AES_256,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CipherMode {
    Ecb,
    Cbc,
    Ctr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BcryptAlgId {
    Hash(HashAlgorithm),
    Cipher(CipherAlgorithm),
    Rng,
}

/// Constant-time slice equality to prevent timing leaks when verifying MACs or hashes.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn algorithm_lookup_and_metadata() {
        assert_eq!(HashAlgorithm::from_cng_name("md5"), Some(HashAlgorithm::Md5));
        assert_eq!(HashAlgorithm::from_cng_name("SHA-1"), Some(HashAlgorithm::Sha1));
        assert_eq!(HashAlgorithm::from_cng_name("SHA256"), Some(HashAlgorithm::Sha256));
        assert_eq!(HashAlgorithm::from_cng_name("UNKNOWN"), None);

        assert_eq!(HashAlgorithm::Md5.digest_len(), 16);
        assert_eq!(HashAlgorithm::Sha1.digest_len(), 20);
        assert_eq!(HashAlgorithm::Sha256.digest_len(), 32);

        assert_eq!(CipherAlgorithm::Aes128.key_len(), 16);
        assert_eq!(CipherAlgorithm::Aes256.key_len(), 32);
    }

    #[test]
    fn constant_time_eq_works() {
        assert!(ct_eq(b"hello", b"hello"));
        assert!(!ct_eq(b"hello", b"hellp"));
        assert!(!ct_eq(b"hello", b"hell"));
    }

    #[test]
    fn end_to_end_cng_dpapi_and_aes() {
        let mut engine = BcryptEngine::new_seeded([0x42u8; 32]);
        let mut key = [0u8; 32];
        let mut iv = [0u8; 16];
        engine.bcrypt_gen_random(&mut key).unwrap();
        engine.bcrypt_gen_random(&mut iv).unwrap();

        let msg = b"vibeOS crypto integration payload";
        let ct = aes_cbc_encrypt(&key, &iv, msg).unwrap();
        let pt = aes_cbc_decrypt(&key, &iv, &ct).unwrap();
        assert_eq!(pt, msg);

        let mut dpapi = DpapiContext::new_deterministic(key, [0x99u8; 32], [0x11u8; 32]);
        let blob = dpapi
            .crypt_protect_data(&ct, "encrypted-session", Some(b"entropy"), 0)
            .unwrap();
        let unsealed = dpapi
            .crypt_unprotect_data(&blob, Some(b"entropy"), 0)
            .unwrap();
        assert_eq!(unsealed.data, ct);
        assert_eq!(unsealed.description, "encrypted-session");
    }
}
