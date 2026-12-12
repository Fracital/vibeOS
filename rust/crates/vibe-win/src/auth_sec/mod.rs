//! Authentication and security DLLs for vibeOS:
//! - [`kerberos_msv`]: `kerberos.dll` (KRB5 ASN.1 DER `AS-REQ`/`AS-REP`/`TGS-REQ`/`TGS-REP`/`AP-REQ`,
//!   ticket cache, PAC SID claims), `msv1_0.dll` (`LsaApLogonUserEx2` SAM logon, NT hash verification,
//!   logon sessions and supplementary groups), and `credssp.dll` (`TSRequest` v6 ASN.1 DER framing).
//! - [`wintrust_dpapi`]: `wintrust.dll` (PKCS#7/CMS `SignedData` ASN.1 DER parser/builder,
//!   Authenticode `SpcIndirectDataContent` PE hash computation, `.cat` catalog lookup,
//!   `WinVerifyTrustEx` policy engine) and `dpapisrv.dll` (per-user GUID-indexed 64-byte
//!   MasterKey store, backup/recovery policy, and key rotation).

pub mod kerberos_msv;
pub mod wintrust_dpapi;

pub use kerberos_msv::{
    ApReq, AuthError, CREDSSP_VERSION_6, CachedTicket, CredSsp, EncKdcRepPart, EncTicketPart,
    EncryptedData, EncryptionKey, EncryptionType, KRB5_PVNO, KdcPrincipalRecord, KdcRep, KdcReq,
    KdcReqBody, KerberosPackage, KlistEntry, KrbAuthenticator, KrbMsgType, LogonSession, LogonType,
    Luid, Msv1_0Package, MsvLogonRequest, PA_ENC_TIMESTAMP, PA_PAC_REQUEST, PA_TGS_REQ, PaData,
    PacData, PacGroupMembership, PacLogonInfo, PrincipalName, PrincipalNameType, SamUserAccount,
    SecurityId, Ticket, TicketCache, TokenGroup, TsCredentials, TsPasswordCreds, TsRequest,
    VerifiedApReq, compute_nt_hash, compute_ntlm_proof, hmac_sha256, md4, pbkdf2_hmac_sha256,
    se_group, sha1, sha256, ticket_flags,
};
pub use wintrust_dpapi::{
    AlgorithmIdentifier, BackupRecoveryPolicy, CatalogEntry, CatalogFile, CatalogStore,
    DEFAULT_MASTERKEY_LIFETIME_SECS, DpapiError, DpapiServer, EmbeddedCert, HashAlgorithm,
    MasterKeyGuid, MasterKeyRecord, MasterKeyState, MasterKeySummary, OID_ATTR_CONTENT_TYPE,
    OID_ATTR_MESSAGE_DIGEST, OID_CTL_TRUST_LIST, OID_PKCS7_SIGNED_DATA, OID_SHA1,
    OID_SHA1_WITH_RSA, OID_SHA256, OID_SHA256_WITH_RSA, OID_SPC_INDIRECT_DATA_CONTENT,
    OID_SPC_PE_IMAGE_DATA, SignedData, SignerInfo, SpcIndirectDataContent, TrustActionGuid,
    TrustStatus, TrustSubject, UserMasterKeyStore, WinTrustEngine, WinTrustError,
    WinVerifyTrustResult, build_minimal_pe64, build_pkcs7_signed_data,
    compute_pe_authenticode_hash, compute_signer_tag, embed_pe_signature,
    extract_pe_embedded_signature, parse_pkcs7_signed_data, trust_policy,
};

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn end_to_end_kerberos_credssp_msv1_0_dpapi_and_wintrust() {
        let now = 1_796_100_000u64;
        let dom_sid = SecurityId::parse("S-1-5-21-2026-1212-5050").unwrap();

        // 1. Provision Kerberos 5 KDC and perform kinit + TGS-REQ for TERMSRV (RDP).
        let mut krb = KerberosPackage::new("VIBE.LOCAL", "VIBE", dom_sid.clone(), "kdc-master-key");
        krb.register_user("vida", "Vida", "WasmProxy!2026", 1001, 513, vec![512, 513]);
        krb.register_service("TERMSRV/rdp01.vibe.local", "rdp01-svc-secret");

        krb.kinit("vida", "WasmProxy!2026", now).unwrap();
        let svc_tkt = krb.request_service_ticket("TERMSRV/rdp01.vibe.local", now + 2).unwrap();
        let ap_req_der = krb.build_ap_req("TERMSRV/rdp01.vibe.local", now + 3).unwrap();

        // 2. Wrap the Kerberos AP-REQ inside a CredSSP v6 TSRequest with pubKeyAuth binding.
        let rdp_server_pubkey = b"RDP-TLS-SERVER-PUBLIC-KEY";
        let client_nonce = [0x77u8; 32];
        let ts_req_der = CredSsp::build_pub_key_auth_message(
            ap_req_der,
            &svc_tkt.session_key.keyvalue,
            rdp_server_pubkey,
            client_nonce,
        );

        // Server decodes TSRequest, verifies embedded Kerberos AP-REQ + PAC, and verifies CredSSP v6 binding.
        let ts_req = TsRequest::decode_der(&ts_req_der).unwrap();
        assert_eq!(ts_req.version, CREDSSP_VERSION_6);
        let verified_ap = krb
            .verify_ap_req("TERMSRV/rdp01.vibe.local", &ts_req.nego_tokens[0], now + 4)
            .unwrap();
        let pac = verified_ap.pac.expect("PAC present in TERMSRV ticket");
        let user_sid_str = dom_sid.with_rid(1001).to_string_repr();
        assert!(pac.all_sids().iter().any(|s| s.to_string_repr() == user_sid_str));

        let srv_reply_der = CredSsp::verify_client_and_reply(
            &ts_req_der,
            &verified_ap.session_key.keyvalue,
            rdp_server_pubkey,
        )
        .unwrap();
        assert!(TsRequest::decode_der(&srv_reply_der).unwrap().pub_key_auth.is_some());

        // Client sends delegated password credentials in TSRequest.authInfo.
        let auth_info_der = CredSsp::build_auth_info_message(
            &svc_tkt.session_key.keyvalue,
            &TsPasswordCreds {
                domain_name: "VIBE".into(),
                user_name: "vida".into(),
                password: "WasmProxy!2026".into(),
            },
        );
        let delegated = CredSsp::extract_password_creds(
            &auth_info_der,
            &verified_ap.session_key.keyvalue,
        )
        .unwrap();

        // 3. Server passes delegated credentials to MSV1_0 LsaApLogonUserEx2.
        let mut msv = Msv1_0Package::new("VIBE", dom_sid);
        msv.add_user("vida", "Vida", "WasmProxy!2026", 1001, 513, vec![512], now);
        let logon_sess = msv
            .lsa_ap_logon_user_ex2(
                &MsvLogonRequest::Interactive {
                    domain: delegated.domain_name,
                    username: delegated.user_name,
                    password: delegated.password.clone(),
                },
                now + 5,
            )
            .unwrap();
        assert_eq!(logon_sess.user_sid.to_string_repr(), user_sid_str);

        // 4. Provision DPAPI MasterKey for the logged-on user SID and protect a secret, then auto-rotate on expiry.
        let mut dpapi = DpapiServer::new();
        let cred_hash = compute_nt_hash(&delegated.password);
        let initial_guid = dpapi.provision_user(
            &user_sid_str,
            &cred_hash,
            BackupRecoveryPolicy::RecoveryAgent {
                agent_name: "VIBE-DRA".into(),
                recovery_secret: [0x99u8; 32],
            },
            now + 6,
        );
        let protected = dpapi
            .protect_data(
                &user_sid_str,
                &cred_hash,
                b"rdp-credential-vault-secret",
                b"vault",
                "RDP Vault",
                now + 7,
            )
            .unwrap();

        // Advance clock past 90-day MasterKey lifetime: next protect auto-rotates.
        let future = now + DEFAULT_MASTERKEY_LIFETIME_SECS + 100;
        let (rotated_guid, _) = dpapi
            .get_preferred_master_key(&user_sid_str, &cred_hash, future)
            .unwrap();
        assert_ne!(initial_guid, rotated_guid);
        // Old blob still decrypts via its GUID-indexed rotated MasterKey.
        let (unprotected, desc) = dpapi
            .unprotect_data(&user_sid_str, &cred_hash, &protected, b"vault")
            .unwrap();
        assert_eq!(unprotected, b"rdp-credential-vault-secret");
        assert_eq!(desc, "RDP Vault");

        // 5. Verify a signed system binary with WinTrustEngine before launching the user's shell.
        let root = EmbeddedCert::new(
            "VibeOS Trusted Root",
            "VibeOS Trusted Root",
            vec![0x01],
            now - 10_000,
            now + 10_000_000,
            b"VIBE-ROOT-PUB".to_vec(),
            true,
            true,
        );
        let publisher = EmbeddedCert::new(
            "VibeOS Shell Publisher",
            "VibeOS Trusted Root",
            vec![0x02],
            now - 10_000,
            now + 10_000_000,
            b"VIBE-SHELL-PUB".to_vec(),
            false,
            true,
        );
        let pe = build_minimal_pe64(b"explorer.exe-code-section");
        let digest = compute_pe_authenticode_hash(&pe, HashAlgorithm::Sha256).unwrap();
        let spc = SpcIndirectDataContent {
            data_type_oid: OID_SPC_PE_IMAGE_DATA.into(),
            digest_algorithm: AlgorithmIdentifier::new(OID_SHA256),
            digest,
        };
        let pkcs7 = build_pkcs7_signed_data(
            OID_SPC_INDIRECT_DATA_CONTENT,
            &spc.encode_der().unwrap(),
            HashAlgorithm::Sha256,
            &publisher,
            &[],
        )
        .unwrap();
        let signed_explorer = embed_pe_signature(&pe, &pkcs7).unwrap();

        let mut wintrust = WinTrustEngine::new();
        wintrust.add_trusted_root(root);
        let verify = wintrust.win_verify_trust_ex(
            TrustActionGuid::WinTrustActionGenericVerifyV2,
            &TrustSubject::PeFile { path: "C:\\Windows\\explorer.exe", bytes: &signed_explorer },
            trust_policy::DEFAULT_POLICY,
            now + 10,
        );
        assert_eq!(verify.status, TrustStatus::Trusted);
        assert_eq!(verify.signer_cn.as_deref(), Some("VibeOS Shell Publisher"));
    }
}
