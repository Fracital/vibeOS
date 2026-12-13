#![forbid(unsafe_code)]

//! Zero-dependency pure-Rust implementation of 18 Windows PKI, Certificate,
//! SmartCard, Vault, and Authentication Provider DLLs:
//! `crypt32.dll`, `cryptui.dll`, `cryptnet.dll`, `cryptbase.dll`, `dpapi.dll`,
//! `vaultcli.dll`, `winscard.dll`, `credui.dll`, `sspicli.dll`, `secur32.dll`,
//! `kerberos.dll`, `msv1_0.dll`, `wdigest.dll`, `negotiat.dll`, `pku2u.dll`,
//! `tspkg.dll`, `ncryptprov.dll`, and `keyiso.dll`.

pub mod crypt32_pki;
pub mod sspi_vault_scard;

pub use crypt32_pki::{
    BasicConstraints, CERT_E_CHAINING, CERT_E_CN_NO_MATCH, CERT_E_EXPIRED, CERT_E_PURPOSE,
    CERT_E_UNTRUSTEDROOT, CERT_STORE_ADD_ALWAYS, CERT_STORE_ADD_NEW,
    CERT_STORE_ADD_REPLACE_EXISTING, CERT_STORE_ADD_USE_EXISTING,
    CERT_TRUST_INVALID_BASIC_CONSTRAINTS, CERT_TRUST_IS_NOT_TIME_VALID,
    CERT_TRUST_IS_PARTIAL_CHAIN, CERT_TRUST_IS_REVOKED, CERT_TRUST_IS_SELF_SIGNED,
    CERT_TRUST_IS_UNTRUSTED_ROOT, CERT_TRUST_NO_ERROR, CRYPT_E_ASN1_CORRUPT, CRYPT_E_BAD_ENCODE,
    CRYPT_E_EXISTS, CRYPT_E_NOT_FOUND, CRYPT_E_REVOKED, CRYPT_STRING_ANY, CRYPT_STRING_BASE64,
    CRYPT_STRING_BASE64_ANY, CRYPT_STRING_BASE64HEADER, CRYPT_STRING_BASE64REQUESTHEADER,
    CRYPT_STRING_BINARY, CRYPT_STRING_HEX, CRYPT_STRING_HEX_ANY, CRYPT_STRING_HEXASCII,
    CRYPT_STRING_HEXRAW, CRYPT_STRING_NOCR, CRYPT_STRING_NOCRLF, CRYPTPROTECT_LOCAL_MACHINE,
    CRYPTPROTECT_UI_FORBIDDEN, CertContextId, CertFindCriteria, CertStoreHandle, CertTime,
    CertUiSummary, CertValidity, CertificateChain, CertificateChainElement, ChainPolicy,
    ChainPolicyParams, ChainPolicyStatus, Crypt32Store, CryptError, DerElement, DerReader,
    DpapiProtectedBlob, DpapiUnprotectedData, ERROR_INVALID_DATA, ERROR_INVALID_PARAMETER,
    ERROR_NOT_FOUND, ERROR_SUCCESS, NTE_BAD_DATA, NTE_BAD_KEY, RTL_ENCRYPT_MEMORY_SIZE,
    SubjectPublicKeyInfo, X500Attribute, X500Name, X509BuildParams, X509Certificate,
    X509Extension, build_x509_v3_der, bytes_to_hex_lower, crypt_binary_to_string_w,
    crypt_string_to_binary_w, ct_eq, decode_oid, der_integer, der_wrap, encode_oid, hmac_sha256,
    oid_friendly_name, sha1, sha256, sha256_ctr_xor,
};

pub use sspi_vault_scard::{
    ApduResponse, CREDUIWIN_CHECKBOX, CREDUIWIN_GENERIC, CREDUIWIN_IN_CRED_ONLY,
    ContextAttributeQuery, ContextAttributeValue, CredHandle, CredUiInfo, CredUiPromptResult,
    CtxtHandle, ERROR_CANCELLED, EncryptedSecMessage, ExtendedNameFormat, ISC_REQ_CONFIDENTIALITY,
    ISC_REQ_DELEGATE, ISC_REQ_INTEGRITY, ISC_REQ_MUTUAL_AUTH, ISC_REQ_REPLAY_DETECT,
    ISC_REQ_SEQUENCE_DETECT, NCryptKeyHandle, NCryptProvHandle, SCARD_E_INVALID_HANDLE,
    SCARD_E_INVALID_PARAMETER, SCARD_E_NO_READERS_AVAILABLE, SCARD_E_UNKNOWN_READER,
    SCARD_PROTOCOL_T0, SCARD_PROTOCOL_T1, SCARD_S_SUCCESS, SCARD_SCOPE_SYSTEM, SCARD_SCOPE_USER,
    SCARD_SHARE_DIRECT, SCARD_SHARE_EXCLUSIVE, SCARD_SHARE_SHARED, SCARD_STATE_EMPTY,
    SCARD_STATE_PRESENT, SCARD_W_REMOVED_CARD, SEC_E_INCOMPLETE_MESSAGE, SEC_E_INVALID_HANDLE,
    SEC_E_INVALID_TOKEN, SEC_E_LOGON_DENIED, SEC_E_MESSAGE_ALTERED, SEC_E_OK,
    SEC_E_OUT_OF_SEQUENCE, SEC_E_SECPKG_NOT_FOUND, SEC_E_UNSUPPORTED_FUNCTION,
    SEC_I_COMPLETE_NEEDED, SEC_I_CONTINUE_NEEDED, SECPKG_CRED_BOTH, SECPKG_CRED_INBOUND,
    SECPKG_CRED_OUTBOUND, SECPKG_FLAG_CONNECTION, SECPKG_FLAG_DELEGATION, SECPKG_FLAG_INTEGRITY,
    SECPKG_FLAG_MULTI_REQUIRED, SECPKG_FLAG_MUTUAL_AUTH, SECPKG_FLAG_NEGOTIABLE,
    SECPKG_FLAG_PRIVACY, SECPKG_FLAG_TOKEN_ONLY, SCardContext, SCardHandle, ScriptedCredResponse,
    SecAuthIdentity, SecContextStep, SecPkgContextSizes, SecPkgInfoW, SecurityError,
    SspiAuthPackages, VAULT_WEB_CREDENTIALS_GUID, VAULT_WINDOWS_CREDENTIALS_GUID,
    VaultCredSmartCard, VaultHandle, VaultItem, VaultScardError, VirtualSmartCard,
};

/// All 18 DLLs implemented by this module.
pub const IMPLEMENTED_DLLS: [&str; 18] = [
    "crypt32.dll",
    "cryptui.dll",
    "cryptnet.dll",
    "cryptbase.dll",
    "dpapi.dll",
    "vaultcli.dll",
    "winscard.dll",
    "credui.dll",
    "sspicli.dll",
    "secur32.dll",
    "kerberos.dll",
    "msv1_0.dll",
    "wdigest.dll",
    "negotiat.dll",
    "pku2u.dll",
    "tspkg.dll",
    "ncryptprov.dll",
    "keyiso.dll",
];

/// Unified facade combining certificate stores/PKI/DPAPI, SSPI/KeyIso, and Vault/CredUI/SmartCard.
pub struct CryptoPkiSuite {
    pub crypt32: Crypt32Store,
    pub sspi: SspiAuthPackages,
    pub vault_scard: VaultCredSmartCard,
}

impl Default for CryptoPkiSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl CryptoPkiSuite {
    pub fn new() -> Self {
        Self {
            crypt32: Crypt32Store::new(),
            sspi: SspiAuthPackages::new(),
            vault_scard: VaultCredSmartCard::new(),
        }
    }

    pub fn dll_manifest() -> &'static [&'static str; 18] {
        &IMPLEMENTED_DLLS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_chain_certs() -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        let t_start = CertTime::from_ymd_hms(2025, 1, 1, 0, 0, 0).expect("valid start");
        let t_end = CertTime::from_ymd_hms(2030, 12, 31, 23, 59, 59).expect("valid end");

        let root_der = build_x509_v3_der(&X509BuildParams {
            serial: &[0x01, 0x00, 0x01],
            issuer_cn: "vibeOS Root CA",
            issuer_org: "vibeOS Trust",
            subject_cn: "vibeOS Root CA",
            subject_org: "vibeOS Trust",
            not_before: t_start,
            not_after: t_end,
            public_key_bytes: &[0x30, 0x0D, 0x02, 0x05, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE],
            is_ca: true,
            dns_sans: &[],
        })
        .expect("root der");

        let inter_der = build_x509_v3_der(&X509BuildParams {
            serial: &[0x02, 0x00, 0x02],
            issuer_cn: "vibeOS Root CA",
            issuer_org: "vibeOS Trust",
            subject_cn: "vibeOS Intermediate CA",
            subject_org: "vibeOS Trust",
            not_before: t_start,
            not_after: t_end,
            public_key_bytes: &[0x30, 0x0D, 0x02, 0x05, 0x11, 0x22, 0x33, 0x44, 0x55],
            is_ca: true,
            dns_sans: &[],
        })
        .expect("inter der");

        let leaf_der = build_x509_v3_der(&X509BuildParams {
            serial: &[0x03, 0x00, 0x99],
            issuer_cn: "vibeOS Intermediate CA",
            issuer_org: "vibeOS Trust",
            subject_cn: "api.vibeos.local",
            subject_org: "vibeOS Services",
            not_before: t_start,
            not_after: t_end,
            public_key_bytes: &[0x30, 0x0D, 0x02, 0x05, 0x77, 0x88, 0x99, 0xAA, 0xBB],
            is_ca: false,
            dns_sans: &["api.vibeos.local", "*.edge.vibeos.local"],
        })
        .expect("leaf der");

        (root_der, inter_der, leaf_der)
    }

    #[test]
    fn test_sha1_sha256_hmac_nist_vectors() {
        assert_eq!(
            bytes_to_hex_lower(&sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            bytes_to_hex_lower(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        assert_eq!(
            bytes_to_hex_lower(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn test_x509_v3_der_parse_and_thumbprints() {
        let (_, _, leaf_der) = sample_chain_certs();
        let cert = X509Certificate::from_der(&leaf_der).expect("parse X.509 v3");
        assert_eq!(cert.version, 3);
        assert_eq!(cert.serial_hex(), "030099");
        assert_eq!(cert.subject.common_name(), Some("api.vibeos.local"));
        assert_eq!(cert.issuer.common_name(), Some("vibeOS Intermediate CA"));
        assert_eq!(cert.signature_algorithm_name, "sha256WithRSAEncryption");
        assert_eq!(cert.public_key.algorithm_name, "rsaEncryption");
        assert_eq!(cert.public_key.key_bit_len, 72);
        assert_eq!(
            cert.subject_alt_names,
            vec!["api.vibeos.local", "*.edge.vibeos.local"]
        );
        assert_eq!(
            cert.basic_constraints,
            Some(BasicConstraints {
                is_ca: false,
                path_len: None
            })
        );
        assert_eq!(cert.sha1_thumbprint, sha1(&leaf_der));
        assert_eq!(cert.sha256_thumbprint, sha256(&leaf_der));
    }

    #[test]
    fn test_cert_stores_chain_and_policy_verification() {
        let mut store = Crypt32Store::new();
        let (root_der, inter_der, leaf_der) = sample_chain_certs();

        let h_root = store.cert_open_system_store_w("ROOT").expect("open ROOT");
        let h_ca = store.cert_open_system_store_w("CA").expect("open CA");
        let h_my = store.cert_open_system_store_w("MY").expect("open MY");
        let h_trust = store.cert_open_system_store_w("TRUST").expect("open TRUST");

        let root_cert = store
            .cert_add_encoded_certificate_to_store(h_root, &root_der, CERT_STORE_ADD_NEW)
            .expect("add root");
        store
            .cert_add_encoded_certificate_to_store(h_ca, &inter_der, CERT_STORE_ADD_NEW)
            .expect("add intermediate");
        let leaf_cert = store
            .cert_add_encoded_certificate_to_store(h_my, &leaf_der, CERT_STORE_ADD_REPLACE_EXISTING)
            .expect("add leaf");

        // Duplicate with ADD_NEW must fail
        let dup = store.cert_add_encoded_certificate_to_store(h_root, &root_der, CERT_STORE_ADD_NEW);
        assert_eq!(dup.unwrap_err().code, CRYPT_E_EXISTS);

        // Find by SHA-1, SHA-256, and subject substring
        let found_sha1 = store
            .cert_find_certificate_in_store(h_my, &CertFindCriteria::Sha1Hash(leaf_cert.sha1_thumbprint))
            .expect("find sha1");
        assert_eq!(found_sha1.as_ref().map(|c| c.serial_hex()), Some("030099".to_string()));
        let found_sub = store
            .cert_find_certificate_in_store(h_root, &CertFindCriteria::SubjectSubstring("Root CA".into()))
            .expect("find subject");
        assert_eq!(found_sub.as_ref().map(|c| c.sha256_thumbprint), Some(root_cert.sha256_thumbprint));

        // Build chain: leaf -> intermediate -> root (trusted)
        let chain = store.cert_get_certificate_chain(&leaf_cert, None);
        assert_eq!(chain.elements.len(), 3);
        assert_eq!(chain.overall_error_status, CERT_TRUST_NO_ERROR);

        // Base & SSL policy checks
        let base_res = store.cert_verify_certificate_chain_policy(&chain, &ChainPolicyParams::base());
        assert_eq!(base_res.error, ERROR_SUCCESS);

        let ssl_ok = store.cert_verify_certificate_chain_policy(
            &chain,
            &ChainPolicyParams::ssl("node1.edge.vibeos.local"),
        );
        assert_eq!(ssl_ok.error, ERROR_SUCCESS);

        let ssl_bad = store.cert_verify_certificate_chain_policy(
            &chain,
            &ChainPolicyParams::ssl("wrong.example.com"),
        );
        assert_eq!(ssl_bad.error, CERT_E_CN_NO_MATCH);

        // Time validity check in year 2035 -> expired
        let expired_time = CertTime::from_ymd_hms(2035, 6, 1, 0, 0, 0).unwrap().unix_seconds;
        let expired_chain = store.cert_get_certificate_chain(&leaf_cert, Some(expired_time));
        let exp_res =
            store.cert_verify_certificate_chain_policy(&expired_chain, &ChainPolicyParams::base());
        assert_eq!(exp_res.error, CERT_E_EXPIRED);

        // Revocation check via cryptnet CRL serial list
        store.add_revoked_serial(&leaf_cert.issuer.display(), &leaf_cert.serial_number);
        let rev_chain = store.cert_get_certificate_chain(&leaf_cert, None);
        let rev_res =
            store.cert_verify_certificate_chain_policy(&rev_chain, &ChainPolicyParams::base());
        assert_eq!(rev_res.error, CRYPT_E_REVOKED);

        store.cert_close_store(h_trust).expect("close TRUST");
    }

    #[test]
    fn test_dpapi_protect_unprotect_entropy_and_tamper() {
        let mut store = Crypt32Store::new();
        let secret = b"super-secret-oauth-refresh-token-9942";
        let entropy = b"app-specific-entropy";

        let blob = store
            .crypt_protect_data(
                secret,
                "vibeOS OAuth Token",
                Some(entropy),
                CRYPTPROTECT_UI_FORBIDDEN,
            )
            .expect("protect");
        assert_ne!(blob.bytes, secret);

        let plain = store
            .crypt_unprotect_data(&blob, Some(entropy), CRYPTPROTECT_UI_FORBIDDEN)
            .expect("unprotect");
        assert_eq!(plain.plaintext, secret);
        assert_eq!(plain.description, "vibeOS OAuth Token");

        // Wrong entropy fails
        assert!(store
            .crypt_unprotect_data(&blob, Some(b"wrong-entropy"), CRYPTPROTECT_UI_FORBIDDEN)
            .is_err());

        // Machine scope mismatch fails
        assert_eq!(
            store
                .crypt_unprotect_data(&blob, Some(entropy), CRYPTPROTECT_LOCAL_MACHINE)
                .unwrap_err()
                .code,
            NTE_BAD_KEY
        );

        // Tampered ciphertext fails MAC verification
        let mut tampered = blob.clone();
        let mid = tampered.bytes.len() / 2;
        tampered.bytes[mid] ^= 0x01;
        assert_eq!(
            store
                .crypt_unprotect_data(&tampered, Some(entropy), CRYPTPROTECT_UI_FORBIDDEN)
                .unwrap_err()
                .code,
            NTE_BAD_DATA
        );
    }

    #[test]
    fn test_crypt_string_binary_pem_base64_hex() {
        let (_, _, leaf_der) = sample_chain_certs();

        let pem = crypt_binary_to_string_w(&leaf_der, CRYPT_STRING_BASE64HEADER).expect("pem");
        assert!(pem.starts_with("-----BEGIN CERTIFICATE-----"));
        assert!(pem.contains("-----END CERTIFICATE-----"));
        let (decoded_pem, fmt) = crypt_string_to_binary_w(&pem, CRYPT_STRING_BASE64_ANY).expect("decode pem");
        assert_eq!(fmt, CRYPT_STRING_BASE64HEADER);
        assert_eq!(decoded_pem, leaf_der);

        let b64 = crypt_binary_to_string_w(b"hello vibeOS!", CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF)
            .expect("b64");
        assert_eq!(b64, "aGVsbG8gdmliZU9TIQ==");
        let (decoded_b64, _) = crypt_string_to_binary_w(&b64, CRYPT_STRING_BASE64).expect("dec b64");
        assert_eq!(decoded_b64, b"hello vibeOS!");

        let hex = crypt_binary_to_string_w(&[0xDE, 0xAD, 0xBE, 0xEF], CRYPT_STRING_HEX | CRYPT_STRING_NOCRLF)
            .expect("hex");
        assert_eq!(hex, "de ad be ef");
        let (decoded_hex, _) = crypt_string_to_binary_w(&hex, CRYPT_STRING_HEX_ANY).expect("dec hex");
        assert_eq!(decoded_hex, vec![0xDE, 0xAD, 0xBE, 0xEF]);
    }

    #[test]
    fn test_cryptui_cryptnet_and_cryptbase() {
        let mut store = Crypt32Store::new();
        let (_, _, leaf_der) = sample_chain_certs();
        let cert = X509Certificate::from_der(&leaf_der).unwrap();

        let summary = store.cryptui_dlg_view_certificate_w(&cert, Some("Inspect Leaf"));
        assert_eq!(summary.title, "Inspect Leaf");
        assert!(summary.subject.contains("CN=api.vibeos.local"));
        assert!(!summary.is_ca);

        store.cryptnet_cache_url("http://crl.vibeos.local/root.crl", vec![0x30, 0x03, 0x01, 0x01, 0x00]);
        assert_eq!(
            store
                .crypt_retrieve_object_by_url_w("http://crl.vibeos.local/root.crl")
                .unwrap()
                .len(),
            5
        );

        let mut rnd1 = [0u8; 24];
        let mut rnd2 = [0u8; 24];
        store.rtl_gen_random(&mut rnd1);
        store.rtl_gen_random(&mut rnd2);
        assert_ne!(rnd1, rnd2);

        let mut mem = *b"0123456789ABCDEF";
        store.rtl_encrypt_memory(&mut mem, 0).expect("encrypt mem");
        assert_ne!(&mem, b"0123456789ABCDEF");
        store.rtl_decrypt_memory(&mut mem, 0).expect("decrypt mem");
        assert_eq!(&mem, b"0123456789ABCDEF");
    }

    #[test]
    fn test_sspi_enumerate_packages_and_ntlm_handshake_encrypt_decrypt() {
        let mut sspi = SspiAuthPackages::new();
        let pkgs = sspi.enumerate_security_packages_w();
        let names: Vec<&str> = pkgs.iter().map(|p| p.name.as_str()).collect();
        for expected in ["Negotiate", "Kerberos", "NTLM", "WDigest", "Schannel", "PKU2U", "TSSSP"] {
            assert!(names.contains(&expected), "missing SSPI package {}", expected);
        }
        assert_eq!(
            sspi.get_user_name_ex_w(ExtendedNameFormat::SamCompatible),
            "VIBEOS\\vida"
        );

        let (cli_cred, _) = sspi
            .acquire_credentials_handle_w(Some("VIBEOS\\vida"), "NTLM", SECPKG_CRED_OUTBOUND, None)
            .expect("client cred");
        let (srv_cred, _) = sspi
            .acquire_credentials_handle_w(Some("VIBEOS\\srv$"), "NTLM", SECPKG_CRED_INBOUND, None)
            .expect("server cred");

        let req = ISC_REQ_CONFIDENTIALITY | ISC_REQ_INTEGRITY | ISC_REQ_SEQUENCE_DETECT;
        // Leg 1: client Type 1 NEGOTIATE
        let step1 = sspi
            .initialize_security_context_w(cli_cred, None, "HTTP/intranet.vibeos.local", req, None)
            .expect("ntlm leg 1");
        assert_eq!(step1.status, SEC_I_CONTINUE_NEEDED);

        // Leg 2: server Type 2 CHALLENGE
        let step2 = sspi
            .accept_security_context(srv_cred, None, &step1.output_token, req)
            .expect("ntlm leg 2");
        assert_eq!(step2.status, SEC_I_CONTINUE_NEEDED);

        // Leg 3: client Type 3 AUTHENTICATE
        let step3 = sspi
            .initialize_security_context_w(
                cli_cred,
                Some(step1.context),
                "HTTP/intranet.vibeos.local",
                req,
                Some(&step2.output_token),
            )
            .expect("ntlm leg 3");
        assert_eq!(step3.status, SEC_E_OK);

        // Server verifies Type 3
        let step4 = sspi
            .accept_security_context(srv_cred, Some(step2.context), &step3.output_token, req)
            .expect("ntlm accept");
        assert_eq!(step4.status, SEC_E_OK);

        // Both sides derived identical session key
        let cli_key = sspi
            .query_context_attributes_w(step3.context, ContextAttributeQuery::SessionKey)
            .unwrap();
        let srv_key = sspi
            .query_context_attributes_w(step4.context, ContextAttributeQuery::SessionKey)
            .unwrap();
        assert_eq!(cli_key, srv_key);

        // EncryptMessage -> DecryptMessage
        let enc = sspi
            .encrypt_message(step3.context, 0, b"confidential-smb-payload", None)
            .expect("encrypt");
        let (dec, qop) = sspi
            .decrypt_message(step4.context, &enc, None)
            .expect("decrypt");
        assert_eq!(dec, b"confidential-smb-payload");
        assert_eq!(qop, 0);

        // Replay of same message must fail sequence check
        let replay = sspi.decrypt_message(step4.context, &enc, None);
        assert_eq!(replay.unwrap_err().status, SEC_E_OUT_OF_SEQUENCE);

        // Tampering with ciphertext must fail integrity check
        let mut enc2 = sspi
            .encrypt_message(step3.context, 0, b"second-frame", None)
            .expect("encrypt 2");
        enc2.ciphertext[0] ^= 0xFF;
        let altered = sspi.decrypt_message(step4.context, &enc2, None);
        assert_eq!(altered.unwrap_err().status, SEC_E_MESSAGE_ALTERED);
    }

    #[test]
    fn test_sspi_negotiate_kerberos_wdigest_and_ncrypt_keyiso() {
        let mut sspi = SspiAuthPackages::new();
        let (c_cred, _) = sspi
            .acquire_credentials_handle_w(None, "Negotiate", SECPKG_CRED_OUTBOUND, None)
            .unwrap();
        let (s_cred, _) = sspi
            .acquire_credentials_handle_w(None, "Negotiate", SECPKG_CRED_INBOUND, None)
            .unwrap();

        let c1 = sspi
            .initialize_security_context_w(
                c_cred,
                None,
                "cifs/fileserver.vibeos.local",
                ISC_REQ_MUTUAL_AUTH | ISC_REQ_CONFIDENTIALITY,
                None,
            )
            .unwrap();
        assert_eq!(c1.status, SEC_I_CONTINUE_NEEDED);
        let s1 = sspi
            .accept_security_context(s_cred, None, &c1.output_token, ISC_REQ_MUTUAL_AUTH)
            .unwrap();
        assert_eq!(s1.status, SEC_E_OK);
        let c2 = sspi
            .initialize_security_context_w(
                c_cred,
                Some(c1.context),
                "cifs/fileserver.vibeos.local",
                ISC_REQ_MUTUAL_AUTH,
                Some(&s1.output_token),
            )
            .unwrap();
        assert_eq!(c2.status, SEC_E_OK);
        let neg = sspi
            .query_context_attributes_w(c2.context, ContextAttributeQuery::NegotiationInfo)
            .unwrap();
        assert_eq!(
            neg,
            ContextAttributeValue::NegotiationInfo {
                package_name: "Kerberos".to_string(),
                state: 0,
            }
        );

        // WDigest round-trip
        let (wd_c, _) = sspi
            .acquire_credentials_handle_w(None, "WDigest", SECPKG_CRED_OUTBOUND, None)
            .unwrap();
        let (wd_s, _) = sspi
            .acquire_credentials_handle_w(None, "WDigest", SECPKG_CRED_INBOUND, None)
            .unwrap();
        let w1 = sspi
            .initialize_security_context_w(wd_c, None, "HTTP/proxy.vibeos.local", 0, Some(b"nonce-42"))
            .unwrap();
        let w2 = sspi
            .accept_security_context(wd_s, None, &w1.output_token, 0)
            .unwrap();
        assert_eq!(w2.status, SEC_E_OK);

        // NCryptProv / KeyIso persisted key lifecycle
        let prov = sspi.ncrypt_open_storage_provider(None);
        let key = sspi
            .ncrypt_create_persisted_key(prov, "ECDSA_P256", "vibeos-device-key", false)
            .unwrap();
        sspi.ncrypt_finalize_key(key).unwrap();
        let reopened = sspi.ncrypt_open_key(prov, "vibeos-device-key").unwrap();
        assert_eq!(key, reopened);
        let digest = sha256(b"attestation-payload");
        let sig = sspi.ncrypt_sign_hash(reopened, &digest).unwrap();
        assert!(sspi.ncrypt_verify_signature(reopened, &digest, &sig).unwrap());
        let ct = sspi.ncrypt_encrypt(reopened, b"sealed-key-blob").unwrap();
        let pt = sspi.ncrypt_decrypt(reopened, &ct).unwrap();
        assert_eq!(pt, b"sealed-key-blob");
    }

    #[test]
    fn test_vaultcli_and_credui() {
        let mut vcs = VaultCredSmartCard::new();
        let vaults = vcs.vault_enumerate_vaults();
        assert!(vaults.contains(&VAULT_WEB_CREDENTIALS_GUID.to_string()));
        assert!(vaults.contains(&VAULT_WINDOWS_CREDENTIALS_GUID.to_string()));

        let vh = vcs
            .vault_open_vault(VAULT_WEB_CREDENTIALS_GUID)
            .expect("open web vault");
        vcs.vault_add_item(
            vh,
            VaultItem {
                schema_id: "3CCD5499-87A8-4B10-A215-608888DD3B55".to_string(),
                friendly_name: "GitHub".to_string(),
                resource: "https://github.com".to_string(),
                identity: "e9x".to_string(),
                authenticator: b"ghp_test_token".to_vec(),
                package_sid: None,
                last_written_unix: 0,
                flags: 0,
            },
        )
        .expect("add vault item");

        let got = vcs
            .vault_get_item(
                vh,
                "3CCD5499-87A8-4B10-A215-608888DD3B55",
                "https://github.com",
                "e9x",
            )
            .unwrap()
            .expect("found item");
        assert_eq!(got.authenticator, b"ghp_test_token");
        assert_eq!(vcs.vault_enumerate_items(vh).unwrap().len(), 1);

        // CredUI prompt + pack/unpack + username parsing
        vcs.queue_credui_response(ScriptedCredResponse {
            username: "VIBEOS\\vida".to_string(),
            password: "correct-horse-battery".to_string(),
            save_checked: true,
            cancelled: false,
        });
        let res = vcs
            .credui_prompt_for_windows_credentials_w(
                &CredUiInfo {
                    caption: "Windows Security".to_string(),
                    message: "Enter credentials for vibeOS".to_string(),
                },
                0,
                0,
                None,
                CREDUIWIN_GENERIC | CREDUIWIN_CHECKBOX,
            )
            .expect("credui prompt");
        assert!(res.save_checked);
        let (u, p) = VaultCredSmartCard::cred_unpack_authentication_buffer_w(&res.out_auth_buffer)
            .expect("unpack");
        assert_eq!(u, "VIBEOS\\vida");
        assert_eq!(p, "correct-horse-battery");
        assert_eq!(
            VaultCredSmartCard::credui_parse_user_name_w(&u),
            ("VIBEOS".to_string(), "vida".to_string())
        );
        assert_eq!(
            VaultCredSmartCard::credui_parse_user_name_w("vida@vibeos.local"),
            ("vibeos.local".to_string(), "vida".to_string())
        );
    }

    #[test]
    fn test_winscard_apdu_router_piv_flow() {
        let mut vcs = VaultCredSmartCard::new();
        let ctx = vcs
            .scard_establish_context(SCARD_SCOPE_USER)
            .expect("establish ctx");
        let readers = vcs.scard_list_readers_w(ctx).expect("list readers");
        assert_eq!(readers.len(), 1);

        let (card, proto) = vcs
            .scard_connect_w(ctx, &readers[0], SCARD_SHARE_SHARED, SCARD_PROTOCOL_T1)
            .expect("connect");
        assert_eq!(proto, SCARD_PROTOCOL_T1);

        // 1. SELECT PIV AID (A0 00 00 03 08 00 00 10 00)
        let select_piv = [
            0x00, 0xA4, 0x04, 0x00, 0x09, 0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00,
        ];
        let r_sel = vcs.scard_transmit(card, &select_piv).expect("select piv");
        assert!(r_sel.is_ok());
        assert!(!r_sel.data.is_empty());

        // 2. GET DATA CHUID (0xC102)
        let get_chuid = [0x00, 0xCA, 0xC1, 0x02, 0x00];
        let r_chuid = vcs.scard_transmit(card, &get_chuid).expect("get chuid");
        assert!(r_chuid.is_ok());
        assert_eq!(r_chuid.data, b"VIBEOS-PIV-CHUID-0001");

        // 3. INTERNAL AUTHENTICATE before PIN must return 69 82 (Security status not satisfied)
        let auth_apdu = [0x00, 0x88, 0x00, 0x00, 0x04, 0x11, 0x22, 0x33, 0x44];
        let r_unauth = vcs.scard_transmit(card, &auth_apdu).expect("unauth");
        assert_eq!((r_unauth.sw1, r_unauth.sw2), (0x69, 0x82));

        // 4. Wrong PIN decrements retry counter (63 C2)
        let bad_pin = [0x00, 0x20, 0x00, 0x80, 0x06, b'0', b'0', b'0', b'0', b'0', b'0'];
        let r_bad = vcs.scard_transmit(card, &bad_pin).expect("bad pin");
        assert_eq!((r_bad.sw1, r_bad.sw2), (0x63, 0xC2));

        // 5. Correct PIN (123456) returns 90 00
        let good_pin = [0x00, 0x20, 0x00, 0x80, 0x06, b'1', b'2', b'3', b'4', b'5', b'6'];
        let r_good = vcs.scard_transmit(card, &good_pin).expect("good pin");
        assert!(r_good.is_ok());

        // 6. INTERNAL AUTHENTICATE after PIN succeeds with 32-byte HMAC signature
        let r_auth = vcs.scard_transmit(card, &auth_apdu).expect("auth");
        assert!(r_auth.is_ok());
        assert_eq!(r_auth.data.len(), 32);

        vcs.scard_disconnect(card).expect("disconnect");
        vcs.scard_release_context(ctx).expect("release ctx");
    }

    #[test]
    fn test_crypto_pki_suite_manifest_and_cross_dll_integration() {
        assert_eq!(CryptoPkiSuite::dll_manifest().len(), 18);
        let mut suite = CryptoPkiSuite::new();

        // Generate X.509 cert -> PEM encode -> decode -> protect with DPAPI -> store in Vault
        let (_, _, leaf_der) = sample_chain_certs();
        let pem = crypt_binary_to_string_w(&leaf_der, CRYPT_STRING_BASE64HEADER).unwrap();
        let (roundtrip_der, _) = crypt_string_to_binary_w(&pem, CRYPT_STRING_ANY).unwrap();
        let protected = suite
            .crypt32
            .crypt_protect_data(&roundtrip_der, "LeafCertBackup", None, CRYPTPROTECT_UI_FORBIDDEN)
            .unwrap();

        let vh = suite
            .vault_scard
            .vault_open_vault(VAULT_WINDOWS_CREDENTIALS_GUID)
            .unwrap();
        suite
            .vault_scard
            .vault_add_item(
                vh,
                VaultItem {
                    schema_id: "vibeos-cert-backup".to_string(),
                    friendly_name: "API Leaf Backup".to_string(),
                    resource: "api.vibeos.local".to_string(),
                    identity: "service".to_string(),
                    authenticator: protected.bytes.clone(),
                    package_sid: None,
                    last_written_unix: 0,
                    flags: 0,
                },
            )
            .unwrap();

        let retrieved = suite
            .vault_scard
            .vault_get_item(vh, "vibeos-cert-backup", "api.vibeos.local", "service")
            .unwrap()
            .unwrap();
        let unprotected = suite
            .crypt32
            .crypt_unprotect_data(
                &DpapiProtectedBlob {
                    bytes: retrieved.authenticator,
                },
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
            )
            .unwrap();
        let parsed = X509Certificate::from_der(&unprotected.plaintext).unwrap();
        assert_eq!(parsed.subject.common_name(), Some("api.vibeos.local"));
    }
}
