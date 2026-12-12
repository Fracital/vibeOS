//! Windows Data Protection API (DPAPI): `CryptProtectData` and
//! `CryptUnprotectData`.
//!
//! Blobs are authenticated-encrypted using AES-256-CTR + HMAC-SHA256
//! (Encrypt-then-MAC) with per-blob salt, IV, description metadata, scope
//! flags, and optional caller entropy.

use super::aes::aes_ctr_crypt;
use super::hash::{ChaCha20Rng, HmacSha256, pbkdf2_hmac_sha256, sha256};
use super::{CryptoError, ct_eq};

pub const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x0000_0001;
pub const CRYPTPROTECT_LOCAL_MACHINE: u32 = 0x0000_0004;
pub const CRYPTPROTECT_AUDIT: u32 = 0x0000_0010;
pub const CRYPTPROTECT_VERIFY_PROTECTION: u32 = 0x0000_0040;

const DPAPI_MAGIC: [u8; 4] = *b"VDPA";
const DPAPI_VERSION: u16 = 1;
const DPAPI_SALT_LEN: usize = 16;
const DPAPI_IV_LEN: usize = 16;
const DPAPI_TAG_LEN: usize = 32;
// magic(4) + version(2) + flags(4) + salt(16) + iv(16) + desc_len(4) + ct_len(4)
const DPAPI_MIN_HEADER_LEN: usize = 4 + 2 + 4 + DPAPI_SALT_LEN + DPAPI_IV_LEN + 4 + 4;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DpapiUnprotectedData {
    pub data: Vec<u8>,
    pub description: String,
    pub flags: u32,
}

#[derive(Debug, Clone)]
pub struct DpapiContext {
    user_master_key: [u8; 32],
    machine_master_key: [u8; 32],
    rng: ChaCha20Rng,
}

impl Default for DpapiContext {
    fn default() -> Self {
        Self {
            user_master_key: sha256(b"vibeos-dpapi-default-user-master-key"),
            machine_master_key: sha256(b"vibeos-dpapi-default-machine-master-key"),
            rng: ChaCha20Rng::default(),
        }
    }
}

impl DpapiContext {
    pub fn new_deterministic(
        user_master_key: [u8; 32],
        machine_master_key: [u8; 32],
        rng_seed: [u8; 32],
    ) -> Self {
        Self {
            user_master_key,
            machine_master_key,
            rng: ChaCha20Rng::from_seed(rng_seed),
        }
    }

    /// Derives user and machine master keys from SID/password and machine secret
    /// via PBKDF2-HMAC-SHA256.
    pub fn from_credentials(
        user_sid: &str,
        user_password: &[u8],
        machine_secret: &[u8],
        rng_seed: [u8; 32],
    ) -> Result<Self, CryptoError> {
        let mut user_key = [0u8; 32];
        pbkdf2_hmac_sha256(user_password, user_sid.as_bytes(), 1000, &mut user_key)?;
        let mut machine_key = [0u8; 32];
        pbkdf2_hmac_sha256(machine_secret, b"vibeos-dpapi-machine-salt", 1000, &mut machine_key)?;
        Ok(Self::new_deterministic(user_key, machine_key, rng_seed))
    }

    fn derive_subkeys(
        &self,
        flags: u32,
        salt: &[u8; DPAPI_SALT_LEN],
        optional_entropy: Option<&[u8]>,
    ) -> ([u8; 32], [u8; 32]) {
        let base_key = if (flags & CRYPTPROTECT_LOCAL_MACHINE) != 0 {
            &self.machine_master_key
        } else {
            &self.user_master_key
        };

        let mut enc_mac = HmacSha256::new(base_key);
        enc_mac.update(b"vibe-dpapi-enc-v1");
        enc_mac.update(salt);
        if let Some(ent) = optional_entropy {
            enc_mac.update(&(ent.len() as u32).to_le_bytes());
            enc_mac.update(ent);
        }
        let enc_key = enc_mac.finalize();

        let mut auth_mac = HmacSha256::new(base_key);
        auth_mac.update(b"vibe-dpapi-mac-v1");
        auth_mac.update(salt);
        if let Some(ent) = optional_entropy {
            auth_mac.update(&(ent.len() as u32).to_le_bytes());
            auth_mac.update(ent);
        }
        let mac_key = auth_mac.finalize();

        (enc_key, mac_key)
    }

    /// `CryptProtectData`
    pub fn crypt_protect_data(
        &mut self,
        data: &[u8],
        description: &str,
        optional_entropy: Option<&[u8]>,
        flags: u32,
    ) -> Result<Vec<u8>, CryptoError> {
        let desc_bytes = description.as_bytes();
        let mut salt = [0u8; DPAPI_SALT_LEN];
        let mut iv = [0u8; DPAPI_IV_LEN];
        self.rng.fill_bytes(&mut salt);
        self.rng.fill_bytes(&mut iv);

        let (enc_key, mac_key) = self.derive_subkeys(flags, &salt, optional_entropy);
        let ciphertext = aes_ctr_crypt(&enc_key, &iv, data)?;

        let mut blob = Vec::with_capacity(
            DPAPI_MIN_HEADER_LEN + desc_bytes.len() + ciphertext.len() + DPAPI_TAG_LEN,
        );
        blob.extend_from_slice(&DPAPI_MAGIC);
        blob.extend_from_slice(&DPAPI_VERSION.to_le_bytes());
        blob.extend_from_slice(&flags.to_le_bytes());
        blob.extend_from_slice(&salt);
        blob.extend_from_slice(&iv);
        blob.extend_from_slice(&(desc_bytes.len() as u32).to_le_bytes());
        blob.extend_from_slice(desc_bytes);
        blob.extend_from_slice(&(ciphertext.len() as u32).to_le_bytes());
        blob.extend_from_slice(&ciphertext);

        let mut mac = HmacSha256::new(&mac_key);
        mac.update(&blob);
        if let Some(ent) = optional_entropy {
            mac.update(ent);
        }
        let tag = mac.finalize();
        blob.extend_from_slice(&tag);

        Ok(blob)
    }

    /// `CryptUnprotectData`
    pub fn crypt_unprotect_data(
        &self,
        blob: &[u8],
        optional_entropy: Option<&[u8]>,
        _flags: u32,
    ) -> Result<DpapiUnprotectedData, CryptoError> {
        if blob.len() < DPAPI_MIN_HEADER_LEN + DPAPI_TAG_LEN {
            return Err(CryptoError::BadEncoding("DPAPI blob too short"));
        }

        if blob[0..4] != DPAPI_MAGIC {
            return Err(CryptoError::BadEncoding("invalid DPAPI magic"));
        }

        let version = u16::from_le_bytes([blob[4], blob[5]]);
        if version != DPAPI_VERSION {
            return Err(CryptoError::BadEncoding("unsupported DPAPI blob version"));
        }

        let stored_flags = u32::from_le_bytes([blob[6], blob[7], blob[8], blob[9]]);
        let mut salt = [0u8; DPAPI_SALT_LEN];
        salt.copy_from_slice(&blob[10..26]);
        let mut iv = [0u8; DPAPI_IV_LEN];
        iv.copy_from_slice(&blob[26..42]);

        let desc_len = u32::from_le_bytes([blob[42], blob[43], blob[44], blob[45]]) as usize;
        let desc_start = 46usize;
        let desc_end = desc_start
            .checked_add(desc_len)
            .ok_or(CryptoError::BadEncoding("DPAPI description length overflow"))?;

        if desc_end + 4 + DPAPI_TAG_LEN > blob.len() {
            return Err(CryptoError::BadEncoding("DPAPI description truncated"));
        }

        let ct_len = u32::from_le_bytes([
            blob[desc_end],
            blob[desc_end + 1],
            blob[desc_end + 2],
            blob[desc_end + 3],
        ]) as usize;
        let ct_start = desc_end + 4;
        let ct_end = ct_start
            .checked_add(ct_len)
            .ok_or(CryptoError::BadEncoding("DPAPI ciphertext length overflow"))?;

        if ct_end + DPAPI_TAG_LEN != blob.len() {
            return Err(CryptoError::BadEncoding("DPAPI blob length mismatch"));
        }

        let payload_without_tag = &blob[..ct_end];
        let stored_tag = &blob[ct_end..];

        let (enc_key, mac_key) = self.derive_subkeys(stored_flags, &salt, optional_entropy);
        let mut mac = HmacSha256::new(&mac_key);
        mac.update(payload_without_tag);
        if let Some(ent) = optional_entropy {
            mac.update(ent);
        }
        let expected_tag = mac.finalize();

        if !ct_eq(&expected_tag, stored_tag) {
            return Err(CryptoError::AuthenticationFailed);
        }

        let description = std::str::from_utf8(&blob[desc_start..desc_end])
            .map_err(|_| CryptoError::BadEncoding("DPAPI description is not valid UTF-8"))?
            .to_string();

        let plaintext = aes_ctr_crypt(&enc_key, &iv, &blob[ct_start..ct_end])?;

        Ok(DpapiUnprotectedData {
            data: plaintext,
            description,
            flags: stored_flags,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpapi_roundtrip_user_and_machine_scopes() {
        let mut ctx = DpapiContext::from_credentials(
            "S-1-5-21-1000-2000-3000-1001",
            b"hunter2",
            b"machine-secret-key",
            [0x55u8; 32],
        )
        .unwrap();

        let secret = b"chrome-cookie-encryption-key-bytes";
        let blob = ctx
            .crypt_protect_data(secret, "Chrome Safe Storage", Some(b"app-entropy"), 0)
            .unwrap();
        let res = ctx
            .crypt_unprotect_data(&blob, Some(b"app-entropy"), 0)
            .unwrap();
        assert_eq!(res.data, secret);
        assert_eq!(res.description, "Chrome Safe Storage");
        assert_eq!(res.flags, 0);

        // Local-machine scoped blob
        let m_blob = ctx
            .crypt_protect_data(
                b"service-token",
                "Machine Token",
                None,
                CRYPTPROTECT_LOCAL_MACHINE,
            )
            .unwrap();
        let m_res = ctx.crypt_unprotect_data(&m_blob, None, 0).unwrap();
        assert_eq!(m_res.data, b"service-token");
        assert_eq!(m_res.flags, CRYPTPROTECT_LOCAL_MACHINE);
    }

    #[test]
    fn dpapi_rejects_wrong_entropy_wrong_key_and_tampering() {
        let mut ctx = DpapiContext::new_deterministic([0x11u8; 32], [0x22u8; 32], [0x33u8; 32]);
        let blob = ctx
            .crypt_protect_data(b"sensitive payload", "desc", Some(b"correct"), 0)
            .unwrap();

        // Wrong entropy
        assert_eq!(
            ctx.crypt_unprotect_data(&blob, Some(b"wrong"), 0),
            Err(CryptoError::AuthenticationFailed)
        );
        // Missing entropy
        assert_eq!(
            ctx.crypt_unprotect_data(&blob, None, 0),
            Err(CryptoError::AuthenticationFailed)
        );

        // Different user master key cannot decrypt user-scoped blob
        let other = DpapiContext::new_deterministic([0x99u8; 32], [0x22u8; 32], [0x33u8; 32]);
        assert_eq!(
            other.crypt_unprotect_data(&blob, Some(b"correct"), 0),
            Err(CryptoError::AuthenticationFailed)
        );

        // Flip a bit in ciphertext
        let mut tampered_ct = blob.clone();
        tampered_ct[55] ^= 0x80;
        assert_eq!(
            ctx.crypt_unprotect_data(&tampered_ct, Some(b"correct"), 0),
            Err(CryptoError::AuthenticationFailed)
        );

        // Flip a bit in flags header
        let mut tampered_flags = blob.clone();
        tampered_flags[6] ^= 0x04;
        assert_eq!(
            ctx.crypt_unprotect_data(&tampered_flags, Some(b"correct"), 0),
            Err(CryptoError::AuthenticationFailed)
        );

        // Flip a bit in MAC tag
        let mut tampered_tag = blob.clone();
        let last = tampered_tag.len() - 1;
        tampered_tag[last] ^= 0x01;
        assert_eq!(
            ctx.crypt_unprotect_data(&tampered_tag, Some(b"correct"), 0),
            Err(CryptoError::AuthenticationFailed)
        );

        // Truncated blob
        assert!(matches!(
            ctx.crypt_unprotect_data(&blob[..10], Some(b"correct"), 0),
            Err(CryptoError::BadEncoding(_))
        ));
    }
}
