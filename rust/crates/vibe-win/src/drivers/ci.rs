//! Code Integrity (`ci.dll`) and Kernel Security Device Driver (`ksecdd.sys`).
//!
//! Provides instant boot-driver and PE image signature validation with a catalog hash
//! cache and vibeOS trusted publisher fast path (so Windows 7/8.1/10/11 never stall on
//! driver verification during boot), plus `ksecdd.sys` kernel RNG and memory encryption
//! IOCTLs (`IOCTL_KSEC_RNG`, `IOCTL_KSEC_ENCRYPT_MEMORY`).

use std::collections::BTreeMap;

use super::{Irp, NtStatus};

/// `ksecdd.sys` IOCTL codes (`ntddksec.h`).
pub const IOCTL_KSEC_CONNECT_LSA: u32 = 0x0039_0000;
pub const IOCTL_KSEC_RNG: u32 = 0x0039_0004;
pub const IOCTL_KSEC_RNG_REKEY: u32 = 0x0039_0008;
pub const IOCTL_KSEC_ENCRYPT_MEMORY: u32 = 0x0039_000E;
pub const IOCTL_KSEC_DECRYPT_MEMORY: u32 = 0x0039_0012;
pub const IOCTL_KSEC_ENCRYPT_MEMORY_CROSS_PROC: u32 = 0x0039_0016;
pub const IOCTL_KSEC_DECRYPT_MEMORY_CROSS_PROC: u32 = 0x0039_001A;

/// Block size required by `RtlEncryptMemory` / `IOCTL_KSEC_ENCRYPT_MEMORY`.
pub const KSEC_ENCRYPT_BLOCK_SIZE: usize = 16;

/// Code Integrity policy mode (`ci.dll`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CiPolicyMode {
    /// Instant approval for boot drivers, trusted publishers, cached catalog hashes, and test-signed images.
    VibeOsFastPath,
    /// Allows test-signed and catalog-verified drivers.
    TestSigning,
    /// Requires catalog hash or trusted publisher + Authenticode signature.
    StrictCatalog,
    /// Logs failures but allows execution.
    AuditOnly,
}

/// Outcome of a `ci.dll` signature validation check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CiSignatureState {
    ValidTrustedPublisher,
    ValidCatalogHash,
    ValidTestSigned,
    UnsignedAllowedByPolicy,
    InvalidHash,
    Revoked,
}

/// Header metadata supplied to `CiValidateImageHeader`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CiImageHeaderInfo {
    pub image_name: String,
    pub image_size: u64,
    pub sha256: [u8; 32],
    pub publisher: Option<String>,
    pub is_boot_driver: bool,
    pub has_authenticode: bool,
}

/// Validation result returned by `CiValidateImageHeader` and `CiCheckSignedFile`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CiValidationResult {
    pub status: NtStatus,
    pub state: CiSignatureState,
    pub cached: bool,
    /// Windows signing level (`SE_SIGNING_LEVEL_*`: 12 = Windows, 8 = Microsoft, 4 = Authenticode, 0 = Unchecked).
    pub signing_level: u8,
}

/// Code Integrity subsystem (`ci.dll`).
#[derive(Debug, Clone)]
pub struct CodeIntegrity {
    pub policy: CiPolicyMode,
    pub test_signing_enabled: bool,
    pub trusted_publishers: Vec<String>,
    catalog_hash_cache: BTreeMap<[u8; 32], CiSignatureState>,
    revoked_hashes: Vec<[u8; 32]>,
    pub validations_performed: u64,
    pub cache_hits: u64,
}

impl Default for CodeIntegrity {
    fn default() -> Self {
        Self::new()
    }
}

impl CodeIntegrity {
    /// Creates `ci.dll` configured with the vibeOS fast path and standard trusted publishers.
    pub fn new() -> Self {
        Self {
            policy: CiPolicyMode::VibeOsFastPath,
            test_signing_enabled: true,
            trusted_publishers: vec![
                String::from("Microsoft Windows"),
                String::from("Microsoft Windows Hardware Compatibility Publisher"),
                String::from("Microsoft Corporation"),
                String::from("vibeOS Trusted Boot Publisher"),
            ],
            catalog_hash_cache: BTreeMap::new(),
            revoked_hashes: Vec::new(),
            validations_performed: 0,
            cache_hits: 0,
        }
    }

    /// Pre-populates a known-good SHA-256 hash into the catalog cache.
    pub fn add_catalog_hash(&mut self, hash: [u8; 32]) {
        self.catalog_hash_cache
            .insert(hash, CiSignatureState::ValidCatalogHash);
    }

    /// Adds a SHA-256 hash to the revocation list (overrides fast path and cache).
    pub fn revoke_hash(&mut self, hash: [u8; 32]) {
        self.catalog_hash_cache.remove(&hash);
        if !self.revoked_hashes.contains(&hash) {
            self.revoked_hashes.push(hash);
        }
    }

    /// `CiValidateImageHeader`: validates a PE image header against revocation, catalog cache,
    /// trusted publishers, and the active policy mode.
    pub fn ci_validate_image_header(&mut self, info: &CiImageHeaderInfo) -> CiValidationResult {
        self.validations_performed = self.validations_performed.saturating_add(1);

        if self.revoked_hashes.contains(&info.sha256) {
            return CiValidationResult {
                status: NtStatus::STATUS_IMAGE_CERT_REVOKED,
                state: CiSignatureState::Revoked,
                cached: false,
                signing_level: 0,
            };
        }

        if let Some(&state) = self.catalog_hash_cache.get(&info.sha256) {
            self.cache_hits = self.cache_hits.saturating_add(1);
            return CiValidationResult {
                status: NtStatus::STATUS_SUCCESS,
                state,
                cached: true,
                signing_level: 12,
            };
        }

        let publisher_trusted = info.publisher.as_deref().is_some_and(|p| {
            self.trusted_publishers
                .iter()
                .any(|tp| tp.eq_ignore_ascii_case(p))
        });

        let (status, state, signing_level) = if publisher_trusted && info.has_authenticode {
            (
                NtStatus::STATUS_SUCCESS,
                CiSignatureState::ValidTrustedPublisher,
                12,
            )
        } else {
            match self.policy {
                CiPolicyMode::VibeOsFastPath => {
                    if publisher_trusted {
                        (
                            NtStatus::STATUS_SUCCESS,
                            CiSignatureState::ValidTrustedPublisher,
                            12,
                        )
                    } else if info.is_boot_driver || self.test_signing_enabled {
                        (
                            NtStatus::STATUS_SUCCESS,
                            CiSignatureState::ValidTestSigned,
                            8,
                        )
                    } else {
                        (
                            NtStatus::STATUS_SUCCESS,
                            CiSignatureState::UnsignedAllowedByPolicy,
                            4,
                        )
                    }
                }
                CiPolicyMode::TestSigning => {
                    if self.test_signing_enabled && (info.has_authenticode || info.is_boot_driver) {
                        (
                            NtStatus::STATUS_SUCCESS,
                            CiSignatureState::ValidTestSigned,
                            4,
                        )
                    } else {
                        (
                            NtStatus::STATUS_INVALID_IMAGE_HASH,
                            CiSignatureState::InvalidHash,
                            0,
                        )
                    }
                }
                CiPolicyMode::StrictCatalog => (
                    NtStatus::STATUS_INVALID_IMAGE_HASH,
                    CiSignatureState::InvalidHash,
                    0,
                ),
                CiPolicyMode::AuditOnly => (
                    NtStatus::STATUS_SUCCESS,
                    CiSignatureState::UnsignedAllowedByPolicy,
                    0,
                ),
            }
        };

        if status.is_success() {
            self.catalog_hash_cache.insert(info.sha256, state);
        }

        CiValidationResult {
            status,
            state,
            cached: false,
            signing_level,
        }
    }

    /// `CiCheckSignedFile`: computes the SHA-256 digest of `file_bytes` and validates it.
    pub fn ci_check_signed_file(
        &mut self,
        image_name: &str,
        file_bytes: &[u8],
        publisher: Option<&str>,
        is_boot_driver: bool,
    ) -> CiValidationResult {
        let digest = sha256(file_bytes);
        let info = CiImageHeaderInfo {
            image_name: image_name.to_string(),
            image_size: file_bytes.len() as u64,
            sha256: digest,
            publisher: publisher.map(ToString::to_string),
            is_boot_driver,
            has_authenticode: publisher.is_some(),
        };
        self.ci_validate_image_header(&info)
    }

    /// Number of entries currently in the catalog hash cache.
    pub fn cache_len(&self) -> usize {
        self.catalog_hash_cache.len()
    }
}

/// Memory encryption scope for `ksecdd.sys`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum KsecEncryptScope {
    SameProcess,
    CrossProcess,
    SameLogon,
}

/// Kernel Security Device Driver (`ksecdd.sys`).
#[derive(Debug, Clone)]
pub struct KsecDriver {
    rng_state: [u8; 32],
    rng_counter: u64,
    session_key: [u8; 32],
    cross_proc_key: [u8; 32],
    logon_key: [u8; 32],
    pub rng_bytes_generated: u64,
    pub rekey_count: u64,
    pub lsa_connected: bool,
}

impl Default for KsecDriver {
    fn default() -> Self {
        Self::new(0x5649_4245_4B53_4543)
    }
}

impl KsecDriver {
    /// Initializes `ksecdd.sys` with deterministic seed material (wasm32-safe, zero OS deps).
    pub fn new(seed: u64) -> Self {
        let seed_bytes = seed.to_le_bytes();
        let mut s0 = Vec::with_capacity(24);
        s0.extend_from_slice(b"vibeOS-ksec-rng:");
        s0.extend_from_slice(&seed_bytes);
        let rng_state = sha256(&s0);

        let mut s1 = Vec::with_capacity(24);
        s1.extend_from_slice(b"vibeOS-ksec-ses:");
        s1.extend_from_slice(&seed_bytes);
        let session_key = sha256(&s1);

        let mut s2 = Vec::with_capacity(24);
        s2.extend_from_slice(b"vibeOS-ksec-xpr:");
        s2.extend_from_slice(&seed_bytes);
        let cross_proc_key = sha256(&s2);

        let mut s3 = Vec::with_capacity(24);
        s3.extend_from_slice(b"vibeOS-ksec-lgn:");
        s3.extend_from_slice(&seed_bytes);
        let logon_key = sha256(&s3);

        Self {
            rng_state,
            rng_counter: 1,
            session_key,
            cross_proc_key,
            logon_key,
            rng_bytes_generated: 0,
            rekey_count: 0,
            lsa_connected: false,
        }
    }

    /// Generates kernel entropy into `out` (`IOCTL_KSEC_RNG`).
    pub fn fill_rng(&mut self, out: &mut [u8]) {
        let mut offset = 0;
        while offset < out.len() {
            let mut input = [0u8; 40];
            input[0..32].copy_from_slice(&self.rng_state);
            input[32..40].copy_from_slice(&self.rng_counter.to_le_bytes());
            let block = sha256(&input);
            self.rng_counter = self.rng_counter.saturating_add(1);

            let take = (out.len() - offset).min(32);
            out[offset..offset + take].copy_from_slice(&block[..take]);
            offset += take;
        }
        // Ratchet forward for backtracking resistance.
        let mut ratchet = [0u8; 40];
        ratchet[0..32].copy_from_slice(&self.rng_state);
        ratchet[32..40].copy_from_slice(&self.rng_counter.to_le_bytes());
        self.rng_state = sha256(&ratchet);
        self.rng_bytes_generated = self.rng_bytes_generated.saturating_add(out.len() as u64);
    }

    /// Mixes additional entropy into the kernel RNG state (`IOCTL_KSEC_RNG_REKEY`).
    pub fn rekey(&mut self, extra_entropy: &[u8]) {
        let mut buf = Vec::with_capacity(40 + extra_entropy.len());
        buf.extend_from_slice(&self.rng_state);
        buf.extend_from_slice(&self.rng_counter.to_le_bytes());
        buf.extend_from_slice(extra_entropy);
        self.rng_state = sha256(&buf);
        self.rng_counter = self.rng_counter.saturating_add(1);
        self.rekey_count = self.rekey_count.saturating_add(1);
    }

    /// Encrypts `data` in place using the session key for `scope` (`IOCTL_KSEC_ENCRYPT_MEMORY`).
    /// Length must be a non-zero multiple of 16 bytes (`KSEC_ENCRYPT_BLOCK_SIZE`).
    pub fn encrypt_memory(&self, data: &mut [u8], scope: KsecEncryptScope) -> NtStatus {
        self.xor_keystream(data, scope)
    }

    /// Decrypts `data` in place using the session key for `scope` (`IOCTL_KSEC_DECRYPT_MEMORY`).
    pub fn decrypt_memory(&self, data: &mut [u8], scope: KsecEncryptScope) -> NtStatus {
        self.xor_keystream(data, scope)
    }

    fn xor_keystream(&self, data: &mut [u8], scope: KsecEncryptScope) -> NtStatus {
        if data.is_empty() || data.len() % KSEC_ENCRYPT_BLOCK_SIZE != 0 {
            return NtStatus::STATUS_INVALID_PARAMETER;
        }
        let key = match scope {
            KsecEncryptScope::SameProcess => &self.session_key,
            KsecEncryptScope::CrossProcess => &self.cross_proc_key,
            KsecEncryptScope::SameLogon => &self.logon_key,
        };
        for (block_idx, chunk) in data.chunks_mut(KSEC_ENCRYPT_BLOCK_SIZE).enumerate() {
            let mut ctr_in = [0u8; 40];
            ctr_in[0..32].copy_from_slice(key);
            ctr_in[32..40].copy_from_slice(&(block_idx as u64).to_le_bytes());
            let mask = sha256(&ctr_in);
            for (b, m) in chunk.iter_mut().zip(mask.iter()) {
                *b ^= *m;
            }
        }
        NtStatus::STATUS_SUCCESS
    }

    /// Dispatches `ksecdd.sys` device IOCTLs (`\Device\KsecDD`).
    pub fn dispatch_ioctl(&mut self, irp: &mut Irp) -> NtStatus {
        match irp.ioctl_code {
            IOCTL_KSEC_CONNECT_LSA => {
                self.lsa_connected = true;
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IOCTL_KSEC_RNG => {
                let len = irp.output_capacity.max(32);
                let mut out = vec![0u8; len];
                self.fill_rng(&mut out);
                irp.output_buffer = out;
                irp.complete(NtStatus::STATUS_SUCCESS, len)
            }
            IOCTL_KSEC_RNG_REKEY => {
                self.rekey(&irp.input_buffer);
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IOCTL_KSEC_ENCRYPT_MEMORY => {
                let mut buf = irp.input_buffer.clone();
                let st = self.encrypt_memory(&mut buf, KsecEncryptScope::SameProcess);
                let len = if st.is_success() { buf.len() } else { 0 };
                irp.output_buffer = buf;
                irp.complete(st, len)
            }
            IOCTL_KSEC_DECRYPT_MEMORY => {
                let mut buf = irp.input_buffer.clone();
                let st = self.decrypt_memory(&mut buf, KsecEncryptScope::SameProcess);
                let len = if st.is_success() { buf.len() } else { 0 };
                irp.output_buffer = buf;
                irp.complete(st, len)
            }
            IOCTL_KSEC_ENCRYPT_MEMORY_CROSS_PROC => {
                let mut buf = irp.input_buffer.clone();
                let st = self.encrypt_memory(&mut buf, KsecEncryptScope::CrossProcess);
                let len = if st.is_success() { buf.len() } else { 0 };
                irp.output_buffer = buf;
                irp.complete(st, len)
            }
            IOCTL_KSEC_DECRYPT_MEMORY_CROSS_PROC => {
                let mut buf = irp.input_buffer.clone();
                let st = self.decrypt_memory(&mut buf, KsecEncryptScope::CrossProcess);
                let len = if st.is_success() { buf.len() } else { 0 };
                irp.output_buffer = buf;
                irp.complete(st, len)
            }
            _ => irp.complete(NtStatus::STATUS_INVALID_DEVICE_REQUEST, 0),
        }
    }
}

/// Pure-Rust SHA-256 (FIPS 180-4) with zero external crate dependencies.
pub fn sha256(data: &[u8]) -> [u8; 32] {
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
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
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
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_abc_vector() {
        let digest = sha256(b"abc");
        let expected = [
            0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d, 0xae,
            0x22, 0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10, 0xff, 0x61,
            0xf2, 0x00, 0x15, 0xad,
        ];
        assert_eq!(digest, expected);
    }

    #[test]
    fn ci_fast_path_cache_and_revocation() {
        let mut ci = CodeIntegrity::new();
        let driver_bytes = b"MZ\x90\x00vibeos-boot-driver";

        let r1 = ci.ci_check_signed_file(
            "pci.sys",
            driver_bytes,
            Some("vibeOS Trusted Boot Publisher"),
            true,
        );
        assert!(r1.status.is_success());
        assert_eq!(r1.state, CiSignatureState::ValidTrustedPublisher);
        assert!(!r1.cached);

        // Second check hits the catalog hash cache immediately.
        let r2 = ci.ci_check_signed_file("pci.sys", driver_bytes, None, true);
        assert!(r2.status.is_success());
        assert!(r2.cached);
        assert_eq!(ci.cache_hits, 1);

        // Revoking the hash blocks execution even in fast path mode.
        let hash = sha256(driver_bytes);
        ci.revoke_hash(hash);
        let r3 = ci.ci_check_signed_file(
            "pci.sys",
            driver_bytes,
            Some("Microsoft Windows"),
            true,
        );
        assert_eq!(r3.status, NtStatus::STATUS_IMAGE_CERT_REVOKED);
        assert_eq!(r3.state, CiSignatureState::Revoked);
    }

    #[test]
    fn ksecdd_rng_and_memory_encryption_ioctls() {
        let mut ksec = KsecDriver::default();

        // IOCTL_KSEC_RNG returns non-zero entropy and differs on subsequent calls.
        let mut rng1 = Irp::ioctl(r"\Device\KsecDD", IOCTL_KSEC_RNG, Vec::new(), 32);
        assert!(ksec.dispatch_ioctl(&mut rng1).is_success());
        let mut rng2 = Irp::ioctl(r"\Device\KsecDD", IOCTL_KSEC_RNG, Vec::new(), 32);
        assert!(ksec.dispatch_ioctl(&mut rng2).is_success());
        assert_ne!(rng1.output_buffer, rng2.output_buffer);
        assert_eq!(ksec.rng_bytes_generated, 64);

        // IOCTL_KSEC_ENCRYPT_MEMORY / DECRYPT_MEMORY round-trip.
        let plain = b"0123456789ABCDEFsecret-win-token".to_vec();
        let mut enc_irp = Irp::ioctl(
            r"\Device\KsecDD",
            IOCTL_KSEC_ENCRYPT_MEMORY,
            plain.clone(),
            plain.len(),
        );
        assert!(ksec.dispatch_ioctl(&mut enc_irp).is_success());
        assert_ne!(enc_irp.output_buffer, plain);

        let mut dec_irp = Irp::ioctl(
            r"\Device\KsecDD",
            IOCTL_KSEC_DECRYPT_MEMORY,
            enc_irp.output_buffer.clone(),
            plain.len(),
        );
        assert!(ksec.dispatch_ioctl(&mut dec_irp).is_success());
        assert_eq!(dec_irp.output_buffer, plain);

        // Unaligned buffer rejected with STATUS_INVALID_PARAMETER.
        let mut bad_irp = Irp::ioctl(
            r"\Device\KsecDD",
            IOCTL_KSEC_ENCRYPT_MEMORY,
            b"short".to_vec(),
            5,
        );
        assert_eq!(
            ksec.dispatch_ioctl(&mut bad_irp),
            NtStatus::STATUS_INVALID_PARAMETER
        );
    }
}
