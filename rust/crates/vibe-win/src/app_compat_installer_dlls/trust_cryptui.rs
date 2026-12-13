//! `wintrust.dll`, `softpub.dll`, and `cryptui.dll` implementation.
//!
//! Covers Authenticode policy verification (`WinVerifyTrust`, `WinVerifyTrustEx`,
//! `WTHelperProvDataFromStateData`, `CryptCATAdminAcquireContext2`), the Software
//! Publishing Trust Provider (`SoftpubInitialize`, `SoftpubLoadSignature`,
//! `SoftpubCheckCert`, `SoftpubCleanup`), and headless/non-blocking Crypto UI
//! dialogs (`CryptUIDlgViewContext`, `CryptUIDlgSelectCertificateFromStore`,
//! `CryptUIWizDigitalSign`).

use std::collections::{BTreeMap, BTreeSet};

use super::sfc_wrp::sha256_hex;

// Authenticode and WinVerifyTrust status codes (HRESULT / LONG).
pub const TRUST_S_OK: i32 = 0;
pub const TRUST_E_PROVIDER_UNKNOWN: i32 = 0x800B_0001u32 as i32;
pub const TRUST_E_ACTION_UNKNOWN: i32 = 0x800B_0002u32 as i32;
pub const TRUST_E_SUBJECT_FORM_UNKNOWN: i32 = 0x800B_0003u32 as i32;
pub const TRUST_E_SUBJECT_NOT_TRUSTED: i32 = 0x800B_0004u32 as i32;
pub const TRUST_E_NOSIGNATURE: i32 = 0x800B_0100u32 as i32;
pub const CERT_E_EXPIRED: i32 = 0x800B_0101u32 as i32;
pub const CERT_E_UNTRUSTEDROOT: i32 = 0x800B_0109u32 as i32;
pub const CERT_E_REVOKED: i32 = 0x800B_010Cu32 as i32;
pub const TRUST_E_EXPLICIT_DISTRUST: i32 = 0x800B_0111u32 as i32;
pub const TRUST_E_BAD_DIGEST: i32 = 0x8009_6010u32 as i32;
pub const E_INVALIDARG: i32 = 0x8007_0057u32 as i32;

// Standard WinVerifyTrust action GUID strings.
pub const WINTRUST_ACTION_GENERIC_VERIFY_V2: &str = "{00AAC56B-CD44-11D0-8CC2-00C04FC295EE}";
pub const WINTRUST_ACTION_GENERIC_CERT_VERIFY: &str = "{189A3842-3041-11D1-85E1-00C04FC295EE}";
pub const DRIVER_ACTION_VERIFY: &str = "{F750E6C3-38EE-11D1-85E5-00C04FC295EE}";
pub const HTTPSPROV_ACTION: &str = "{573E31F8-AABA-11D0-8CCB-00C04FC295EE}";

// Catalog subsystem GUIDs.
pub const DRIVER_ACTION_SUBSYSTEM: &str = "{F750E6C3-38EE-11D1-85E5-00C04FC295EE}";

/// `WTD_UI_*` choices for `WINTRUST_DATA`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WtdUiChoice {
    All = 1,
    None = 2,
    NoBad = 3,
    NoGood = 4,
}

/// `WTD_REVOKE_*` revocation check policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WtdRevocationChecks {
    None = 0,
    WholeChain = 1,
}

/// `WTD_CHOICE_*` union discriminator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WtdUnionChoice {
    File = 1,
    Catalog = 2,
    Blob = 3,
    Signer = 4,
    Cert = 5,
}

/// `WTD_STATEACTION_*` lifecycle control.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WtdStateAction {
    Ignore = 0,
    Verify = 1,
    Close = 2,
    AutoCache = 3,
    AutoCacheFlush = 4,
}

/// Embedded Authenticode signature metadata attached to a registered binary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthenticodeSignature {
    pub subject_name: String,
    pub issuer_name: String,
    pub thumbprint: String,
    pub digest_algorithm: String,
    pub signed_sha256: String,
    pub timestamp_utc: Option<u64>,
    pub expired: bool,
    pub self_signed: bool,
}

/// `WINTRUST_FILE_INFO` input descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinTrustFileInfo {
    pub file_path: String,
    pub file_bytes: Option<Vec<u8>>,
}

/// `WINTRUST_DATA` input structure passed to `WinVerifyTrust` / `WinVerifyTrustEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinTrustData {
    pub ui_choice: WtdUiChoice,
    pub revocation_checks: WtdRevocationChecks,
    pub union_choice: WtdUnionChoice,
    pub state_action: WtdStateAction,
    pub state_data_handle: u32,
    pub file_info: Option<WinTrustFileInfo>,
    pub catalog_hash: Option<String>,
}

impl WinTrustData {
    pub fn for_file(file_path: impl Into<String>, state_action: WtdStateAction) -> Self {
        Self {
            ui_choice: WtdUiChoice::None,
            revocation_checks: WtdRevocationChecks::WholeChain,
            union_choice: WtdUnionChoice::File,
            state_action,
            state_data_handle: 0,
            file_info: Some(WinTrustFileInfo {
                file_path: file_path.into(),
                file_bytes: None,
            }),
            catalog_hash: None,
        }
    }
}

/// Signer record inside `CRYPT_PROVIDER_DATA`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CryptProviderSigner {
    pub subject_name: String,
    pub issuer_name: String,
    pub thumbprint: String,
    pub is_timestamped: bool,
    pub trusted_root: bool,
}

/// `CRYPT_PROVIDER_DATA` returned by `WTHelperProvDataFromStateData`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CryptProviderData {
    pub state_handle: u32,
    pub action_guid: String,
    pub file_path: String,
    pub trust_status: i32,
    pub signers: Vec<CryptProviderSigner>,
    pub computed_sha256: Option<String>,
}

/// Handle context acquired via `CryptCATAdminAcquireContext2`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatAdminContext {
    pub handle: u32,
    pub subsystem_guid: String,
    pub hash_algorithm: String,
    pub flags: u32,
}

/// Security catalog mapping a file digest to a signed `.cat` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogEntry {
    pub catalog_path: String,
    pub file_hash: String,
    pub signer_subject: String,
    pub signer_issuer: String,
    pub thumbprint: String,
}

/// `wintrust.dll` state holding trusted roots, distrusted/revoked lists, signed
/// file registry, security catalogs, and open state handles.
#[derive(Debug, Clone)]
pub struct WinTrustState {
    next_state_handle: u32,
    next_cat_handle: u32,
    trusted_roots: BTreeSet<String>,
    revoked_thumbprints: BTreeSet<String>,
    distrusted_thumbprints: BTreeSet<String>,
    signed_files: BTreeMap<String, AuthenticodeSignature>,
    catalogs: BTreeMap<String, CatalogEntry>,
    state_data: BTreeMap<u32, CryptProviderData>,
    cat_contexts: BTreeMap<u32, CatAdminContext>,
}

impl Default for WinTrustState {
    fn default() -> Self {
        Self::new()
    }
}

impl WinTrustState {
    pub fn new() -> Self {
        let mut trusted_roots = BTreeSet::new();
        trusted_roots.insert("Microsoft Root Certificate Authority 2011".to_string());
        trusted_roots.insert("Microsoft Windows Production PCA 2011".to_string());
        trusted_roots.insert("vibeOS Trusted Root CA".to_string());

        Self {
            next_state_handle: 0x3000,
            next_cat_handle: 0x4000,
            trusted_roots,
            revoked_thumbprints: BTreeSet::new(),
            distrusted_thumbprints: BTreeSet::new(),
            signed_files: BTreeMap::new(),
            catalogs: BTreeMap::new(),
            state_data: BTreeMap::new(),
            cat_contexts: BTreeMap::new(),
        }
    }

    pub fn register_trusted_root(&mut self, issuer_name: impl Into<String>) {
        self.trusted_roots.insert(issuer_name.into());
    }

    pub fn register_revoked_thumbprint(&mut self, thumbprint: impl Into<String>) {
        self.revoked_thumbprints
            .insert(thumbprint.into().to_ascii_uppercase());
    }

    pub fn register_distrusted_thumbprint(&mut self, thumbprint: impl Into<String>) {
        self.distrusted_thumbprints
            .insert(thumbprint.into().to_ascii_uppercase());
    }

    pub fn register_signed_file(&mut self, file_path: &str, signature: AuthenticodeSignature) {
        self.signed_files
            .insert(normalize_path(file_path), signature);
    }

    pub fn register_catalog_entry(&mut self, entry: CatalogEntry) {
        self.catalogs
            .insert(entry.file_hash.to_ascii_lowercase(), entry);
    }

    /// `WinVerifyTrust`: verifies trust policy for a file or catalog subject.
    pub fn win_verify_trust(&mut self, action_guid: &str, data: &mut WinTrustData) -> i32 {
        self.win_verify_trust_ex(action_guid, data)
    }

    /// `WinVerifyTrustEx`: extended verification returning status code and populating
    /// `data.state_data_handle` when `WtdStateAction::Verify` is requested.
    pub fn win_verify_trust_ex(&mut self, action_guid: &str, data: &mut WinTrustData) -> i32 {
        let upper_guid = action_guid.to_ascii_uppercase();
        if upper_guid != WINTRUST_ACTION_GENERIC_VERIFY_V2
            && upper_guid != WINTRUST_ACTION_GENERIC_CERT_VERIFY
            && upper_guid != DRIVER_ACTION_VERIFY
            && upper_guid != HTTPSPROV_ACTION
        {
            return TRUST_E_ACTION_UNKNOWN;
        }

        if data.state_action == WtdStateAction::Close {
            if data.state_data_handle != 0 {
                self.state_data.remove(&data.state_data_handle);
                data.state_data_handle = 0;
            }
            return TRUST_S_OK;
        }

        let (file_path, computed_hash, signature_opt) = match data.union_choice {
            WtdUnionChoice::File => {
                let Some(ref info) = data.file_info else {
                    return TRUST_E_SUBJECT_FORM_UNKNOWN;
                };
                let norm = normalize_path(&info.file_path);
                let computed = info.file_bytes.as_deref().map(sha256_hex);
                let sig = self.signed_files.get(&norm).cloned().or_else(|| {
                    computed.as_ref().and_then(|h| {
                        self.catalogs.get(h).map(|cat| AuthenticodeSignature {
                            subject_name: cat.signer_subject.clone(),
                            issuer_name: cat.signer_issuer.clone(),
                            thumbprint: cat.thumbprint.clone(),
                            digest_algorithm: "SHA256".to_string(),
                            signed_sha256: cat.file_hash.clone(),
                            timestamp_utc: Some(1_700_000_000),
                            expired: false,
                            self_signed: false,
                        })
                    })
                });
                (info.file_path.clone(), computed, sig)
            }
            WtdUnionChoice::Catalog => {
                let Some(ref hash) = data.catalog_hash else {
                    return TRUST_E_SUBJECT_FORM_UNKNOWN;
                };
                let lower_hash = hash.to_ascii_lowercase();
                let sig = self.catalogs.get(&lower_hash).map(|cat| AuthenticodeSignature {
                    subject_name: cat.signer_subject.clone(),
                    issuer_name: cat.signer_issuer.clone(),
                    thumbprint: cat.thumbprint.clone(),
                    digest_algorithm: "SHA256".to_string(),
                    signed_sha256: cat.file_hash.clone(),
                    timestamp_utc: Some(1_700_000_000),
                    expired: false,
                    self_signed: false,
                });
                (format!("catalog:{}", lower_hash), Some(lower_hash), sig)
            }
            _ => return TRUST_E_SUBJECT_FORM_UNKNOWN,
        };

        let (status, signers) = match signature_opt {
            None => (TRUST_E_NOSIGNATURE, Vec::new()),
            Some(sig) => {
                let status = self.evaluate_signature(&sig, computed_hash.as_deref(), data.revocation_checks);
                let trusted_root = self.trusted_roots.contains(&sig.issuer_name);
                let signer = CryptProviderSigner {
                    subject_name: sig.subject_name,
                    issuer_name: sig.issuer_name,
                    thumbprint: sig.thumbprint,
                    is_timestamped: sig.timestamp_utc.is_some(),
                    trusted_root,
                };
                (status, vec![signer])
            }
        };

        if data.state_action == WtdStateAction::Verify {
            let handle = self.next_state_handle;
            self.next_state_handle = self.next_state_handle.wrapping_add(1).max(0x3000);
            data.state_data_handle = handle;
            self.state_data.insert(
                handle,
                CryptProviderData {
                    state_handle: handle,
                    action_guid: upper_guid,
                    file_path,
                    trust_status: status,
                    signers,
                    computed_sha256: computed_hash,
                },
            );
        }

        status
    }

    fn evaluate_signature(
        &self,
        sig: &AuthenticodeSignature,
        computed_hash: Option<&str>,
        revocation: WtdRevocationChecks,
    ) -> i32 {
        let thumb_upper = sig.thumbprint.to_ascii_uppercase();
        if self.distrusted_thumbprints.contains(&thumb_upper) {
            return TRUST_E_EXPLICIT_DISTRUST;
        }
        if let Some(actual) = computed_hash {
            if !sig.signed_sha256.is_empty() && !actual.eq_ignore_ascii_case(&sig.signed_sha256) {
                return TRUST_E_BAD_DIGEST;
            }
        }
        if revocation == WtdRevocationChecks::WholeChain
            && self.revoked_thumbprints.contains(&thumb_upper)
        {
            return CERT_E_REVOKED;
        }
        if sig.expired && sig.timestamp_utc.is_none() {
            return CERT_E_EXPIRED;
        }
        if sig.self_signed || !self.trusted_roots.contains(&sig.issuer_name) {
            return CERT_E_UNTRUSTEDROOT;
        }
        TRUST_S_OK
    }

    /// `WTHelperProvDataFromStateData`: fetches provider state captured by `WinVerifyTrust`.
    pub fn wt_helper_prov_data_from_state_data(
        &self,
        state_data_handle: u32,
    ) -> Option<&CryptProviderData> {
        self.state_data.get(&state_data_handle)
    }

    /// `CryptCATAdminAcquireContext2`: acquires a catalog administrator context for a hash algorithm.
    pub fn crypt_cat_admin_acquire_context2(
        &mut self,
        subsystem_guid: Option<&str>,
        hash_algorithm: &str,
        flags: u32,
    ) -> Result<u32, i32> {
        let alg = hash_algorithm.trim().to_ascii_uppercase();
        if alg != "SHA256" && alg != "SHA1" && alg != "SHA384" && alg != "SHA512" {
            return Err(E_INVALIDARG);
        }
        let handle = self.next_cat_handle;
        self.next_cat_handle = self.next_cat_handle.wrapping_add(1).max(0x4000);
        self.cat_contexts.insert(
            handle,
            CatAdminContext {
                handle,
                subsystem_guid: subsystem_guid
                    .unwrap_or(DRIVER_ACTION_SUBSYSTEM)
                    .to_string(),
                hash_algorithm: alg,
                flags,
            },
        );
        Ok(handle)
    }

    /// Releases a catalog admin context handle.
    pub fn crypt_cat_admin_release_context(&mut self, handle: u32) -> bool {
        self.cat_contexts.remove(&handle).is_some()
    }

    /// Computes a file digest using the catalog context's hash algorithm.
    pub fn crypt_cat_admin_calc_hash(&self, handle: u32, file_bytes: &[u8]) -> Result<String, i32> {
        if !self.cat_contexts.contains_key(&handle) {
            return Err(E_INVALIDARG);
        }
        Ok(sha256_hex(file_bytes))
    }

    /// Finds a catalog entry matching `file_hash`.
    pub fn crypt_cat_admin_enum_catalog_from_hash(
        &self,
        handle: u32,
        file_hash: &str,
    ) -> Option<&CatalogEntry> {
        if !self.cat_contexts.contains_key(&handle) {
            return None;
        }
        self.catalogs.get(&file_hash.to_ascii_lowercase())
    }
}

// ============================================================================
// softpub.dll: Software Publishing Trust Provider
// ============================================================================

/// Internal session state for a `softpub.dll` verification pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoftpubProvData {
    pub session_id: u32,
    pub subject_path: String,
    pub initialized: bool,
    pub loaded_signature: Option<AuthenticodeSignature>,
    pub cert_status: i32,
}

/// `softpub.dll` Software Publishing Trust Provider state.
#[derive(Debug, Clone)]
pub struct SoftpubState {
    next_session_id: u32,
    sessions: BTreeMap<u32, SoftpubProvData>,
}

impl Default for SoftpubState {
    fn default() -> Self {
        Self::new()
    }
}

impl SoftpubState {
    pub fn new() -> Self {
        Self {
            next_session_id: 1,
            sessions: BTreeMap::new(),
        }
    }

    /// `SoftpubInitialize`: initializes provider data for a verification target.
    pub fn softpub_initialize(&mut self, subject_path: &str) -> Result<u32, i32> {
        if subject_path.trim().is_empty() {
            return Err(E_INVALIDARG);
        }
        let id = self.next_session_id;
        self.next_session_id += 1;
        self.sessions.insert(
            id,
            SoftpubProvData {
                session_id: id,
                subject_path: subject_path.to_string(),
                initialized: true,
                loaded_signature: None,
                cert_status: TRUST_E_NOSIGNATURE,
            },
        );
        Ok(id)
    }

    /// `SoftpubLoadSignature`: loads the Authenticode signature into the provider session.
    pub fn softpub_load_signature(
        &mut self,
        session_id: u32,
        wintrust: &WinTrustState,
        explicit_signature: Option<AuthenticodeSignature>,
    ) -> i32 {
        let Some(session) = self.sessions.get_mut(&session_id) else {
            return E_INVALIDARG;
        };
        let sig = explicit_signature.or_else(|| {
            wintrust
                .signed_files
                .get(&normalize_path(&session.subject_path))
                .cloned()
        });
        match sig {
            Some(s) => {
                session.loaded_signature = Some(s);
                TRUST_S_OK
            }
            None => {
                session.loaded_signature = None;
                TRUST_E_NOSIGNATURE
            }
        }
    }

    /// `SoftpubCheckCert`: checks the loaded signer certificate against trust roots and revocation.
    pub fn softpub_check_cert(
        &mut self,
        session_id: u32,
        wintrust: &WinTrustState,
        file_bytes: Option<&[u8]>,
    ) -> i32 {
        let Some(session) = self.sessions.get_mut(&session_id) else {
            return E_INVALIDARG;
        };
        let Some(ref sig) = session.loaded_signature else {
            session.cert_status = TRUST_E_NOSIGNATURE;
            return TRUST_E_NOSIGNATURE;
        };
        let computed = file_bytes.map(sha256_hex);
        let status = wintrust.evaluate_signature(
            sig,
            computed.as_deref(),
            WtdRevocationChecks::WholeChain,
        );
        session.cert_status = status;
        status
    }

    /// `SoftpubCleanup`: frees resources for the provider session.
    pub fn softpub_cleanup(&mut self, session_id: u32) -> i32 {
        if self.sessions.remove(&session_id).is_some() {
            TRUST_S_OK
        } else {
            E_INVALIDARG
        }
    }

    pub fn get_session(&self, session_id: u32) -> Option<&SoftpubProvData> {
        self.sessions.get(&session_id)
    }
}

// ============================================================================
// cryptui.dll: Headless/non-blocking Crypto UI dialogs and signing wizard
// ============================================================================

/// Context type passed to `CryptUIDlgViewContext`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CryptUiContextType {
    Certificate = 1,
    Crl = 2,
    Ctl = 3,
}

/// Certificate record presented in `cryptui.dll` store selection and signing APIs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CryptUiCertRecord {
    pub subject: String,
    pub issuer: String,
    pub thumbprint: String,
    pub friendly_name: String,
    pub valid_for_code_signing: bool,
}

/// Headless policy controlling non-blocking dialog results.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeadlessUiPolicy {
    AutoAccept,
    AutoCancel,
}

/// Audit record of each non-blocking dialog call handled by `cryptui.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CryptUiDialogRecord {
    pub api_name: String,
    pub title: String,
    pub accepted: bool,
    pub detail: String,
}

/// Input parameters for `CryptUIWizDigitalSign`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CryptUiSignInfo {
    pub file_path: String,
    pub file_bytes: Vec<u8>,
    pub signer_cert_thumbprint: Option<String>,
    pub timestamp_url: Option<String>,
    pub no_ui: bool,
}

/// Output result of `CryptUIWizDigitalSign`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CryptUiSignResult {
    pub succeeded: bool,
    pub hresult: i32,
    pub signature: Option<AuthenticodeSignature>,
}

/// `cryptui.dll` headless UI state and certificate store cache.
#[derive(Debug, Clone)]
pub struct CryptUiState {
    pub policy: HeadlessUiPolicy,
    store_certs: Vec<CryptUiCertRecord>,
    dialog_history: Vec<CryptUiDialogRecord>,
}

impl Default for CryptUiState {
    fn default() -> Self {
        Self::new()
    }
}

impl CryptUiState {
    pub fn new() -> Self {
        Self {
            policy: HeadlessUiPolicy::AutoAccept,
            store_certs: vec![CryptUiCertRecord {
                subject: "CN=vibeOS Code Signing".to_string(),
                issuer: "vibeOS Trusted Root CA".to_string(),
                thumbprint: "A1B2C3D4E5F60718293A4B5C6D7E8F9011223344".to_string(),
                friendly_name: "vibeOS Default Signer".to_string(),
                valid_for_code_signing: true,
            }],
            dialog_history: Vec::new(),
        }
    }

    pub fn add_store_certificate(&mut self, cert: CryptUiCertRecord) {
        self.store_certs.push(cert);
    }

    /// `CryptUIDlgViewContext`: headless/non-blocking certificate/CRL/CTL viewer.
    /// Returns `true` when accepted/displayed without blocking, `false` when canceled.
    pub fn crypt_ui_dlg_view_context(
        &mut self,
        context_type: CryptUiContextType,
        subject_label: &str,
        title: Option<&str>,
    ) -> bool {
        let accepted = self.policy == HeadlessUiPolicy::AutoAccept;
        self.dialog_history.push(CryptUiDialogRecord {
            api_name: "CryptUIDlgViewContext".to_string(),
            title: title.unwrap_or("Certificate").to_string(),
            accepted,
            detail: format!("{:?}: {}", context_type, subject_label),
        });
        accepted
    }

    /// `CryptUIDlgSelectCertificateFromStore`: non-blocking certificate selector.
    /// Picks the first matching certificate (optionally filtered by code-signing usage)
    /// when `HeadlessUiPolicy::AutoAccept` is active, or `None` when canceled.
    pub fn crypt_ui_dlg_select_certificate_from_store(
        &mut self,
        title: Option<&str>,
        require_code_signing: bool,
    ) -> Option<CryptUiCertRecord> {
        if self.policy == HeadlessUiPolicy::AutoCancel {
            self.dialog_history.push(CryptUiDialogRecord {
                api_name: "CryptUIDlgSelectCertificateFromStore".to_string(),
                title: title.unwrap_or("Select Certificate").to_string(),
                accepted: false,
                detail: "Canceled by headless policy".to_string(),
            });
            return None;
        }

        let selected = self
            .store_certs
            .iter()
            .find(|c| !require_code_signing || c.valid_for_code_signing)
            .cloned();

        self.dialog_history.push(CryptUiDialogRecord {
            api_name: "CryptUIDlgSelectCertificateFromStore".to_string(),
            title: title.unwrap_or("Select Certificate").to_string(),
            accepted: selected.is_some(),
            detail: selected
                .as_ref()
                .map(|c| c.thumbprint.clone())
                .unwrap_or_else(|| "No matching certificate".to_string()),
        });
        selected
    }

    /// `CryptUIWizDigitalSign`: non-blocking digital signing wizard. Computes the file's
    /// SHA-256 digest, produces an `AuthenticodeSignature`, and optionally registers it
    /// in `wintrust`.
    pub fn crypt_ui_wiz_digital_sign(
        &mut self,
        info: &CryptUiSignInfo,
        wintrust: Option<&mut WinTrustState>,
    ) -> CryptUiSignResult {
        if !info.no_ui && self.policy == HeadlessUiPolicy::AutoCancel {
            self.dialog_history.push(CryptUiDialogRecord {
                api_name: "CryptUIWizDigitalSign".to_string(),
                title: "Digital Signature Wizard".to_string(),
                accepted: false,
                detail: format!("Canceled signing {}", info.file_path),
            });
            return CryptUiSignResult {
                succeeded: false,
                hresult: TRUST_E_SUBJECT_NOT_TRUSTED,
                signature: None,
            };
        }

        let cert = match &info.signer_cert_thumbprint {
            Some(tp) => self
                .store_certs
                .iter()
                .find(|c| c.thumbprint.eq_ignore_ascii_case(tp))
                .cloned(),
            None => self
                .store_certs
                .iter()
                .find(|c| c.valid_for_code_signing)
                .cloned(),
        };

        let Some(cert) = cert else {
            return CryptUiSignResult {
                succeeded: false,
                hresult: CERT_E_UNTRUSTEDROOT,
                signature: None,
            };
        };

        let digest = sha256_hex(&info.file_bytes);
        let sig = AuthenticodeSignature {
            subject_name: cert.subject,
            issuer_name: cert.issuer,
            thumbprint: cert.thumbprint,
            digest_algorithm: "SHA256".to_string(),
            signed_sha256: digest,
            timestamp_utc: info.timestamp_url.as_ref().map(|_| 1_700_000_000),
            expired: false,
            self_signed: false,
        };

        if let Some(wt) = wintrust {
            wt.register_signed_file(&info.file_path, sig.clone());
        }

        self.dialog_history.push(CryptUiDialogRecord {
            api_name: "CryptUIWizDigitalSign".to_string(),
            title: "Digital Signature Wizard".to_string(),
            accepted: true,
            detail: format!("Signed {} with {}", info.file_path, sig.thumbprint),
        });

        CryptUiSignResult {
            succeeded: true,
            hresult: TRUST_S_OK,
            signature: Some(sig),
        }
    }

    pub fn dialog_history(&self) -> &[CryptUiDialogRecord] {
        &self.dialog_history
    }
}

fn normalize_path(path: &str) -> String {
    path.trim().replace('/', "\\").to_ascii_lowercase()
}
