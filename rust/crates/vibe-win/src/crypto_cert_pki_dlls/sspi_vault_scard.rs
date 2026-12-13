//! SSPI authentication packages, CNG Key Isolation / Software KSP, Windows Vault,
//! Credential UI, and Smart Card Resource Manager (PC/SC APDU router) for:
//! `sspicli.dll`, `secur32.dll`, `kerberos.dll`, `msv1_0.dll`, `wdigest.dll`,
//! `negotiat.dll`, `pku2u.dll`, `tspkg.dll`, `ncryptprov.dll`, `keyiso.dll`,
//! `vaultcli.dll`, `credui.dll`, and `winscard.dll`.

use std::collections::{BTreeMap, HashMap, VecDeque};

use super::crypt32_pki::{ct_eq, hmac_sha256, sha256, sha256_ctr_xor};

// ---------------------------------------------------------------------------
// SSPI status codes, flags, and constants
// ---------------------------------------------------------------------------

pub const SEC_E_OK: i32 = 0x0000_0000;
pub const SEC_I_CONTINUE_NEEDED: i32 = 0x0009_0312;
pub const SEC_I_COMPLETE_NEEDED: i32 = 0x0009_0313;
pub const SEC_E_INVALID_HANDLE: i32 = -2_146_893_055; // 0x80090301
pub const SEC_E_UNSUPPORTED_FUNCTION: i32 = -2_146_893_054; // 0x80090302
pub const SEC_E_SECPKG_NOT_FOUND: i32 = -2_146_893_051; // 0x80090305
pub const SEC_E_INVALID_TOKEN: i32 = -2_146_893_048; // 0x80090308
pub const SEC_E_LOGON_DENIED: i32 = -2_146_893_044; // 0x8009030C
pub const SEC_E_MESSAGE_ALTERED: i32 = -2_146_893_041; // 0x8009030F
pub const SEC_E_OUT_OF_SEQUENCE: i32 = -2_146_893_040; // 0x80090310
pub const SEC_E_INCOMPLETE_MESSAGE: i32 = -2_146_893_032; // 0x80090318

pub const SECPKG_CRED_INBOUND: u32 = 0x0000_0001;
pub const SECPKG_CRED_OUTBOUND: u32 = 0x0000_0002;
pub const SECPKG_CRED_BOTH: u32 = 0x0000_0003;

pub const ISC_REQ_DELEGATE: u32 = 0x0000_0001;
pub const ISC_REQ_MUTUAL_AUTH: u32 = 0x0000_0002;
pub const ISC_REQ_REPLAY_DETECT: u32 = 0x0000_0004;
pub const ISC_REQ_SEQUENCE_DETECT: u32 = 0x0000_0008;
pub const ISC_REQ_CONFIDENTIALITY: u32 = 0x0000_0010;
pub const ISC_REQ_INTEGRITY: u32 = 0x0001_0000;

pub const SECPKG_FLAG_INTEGRITY: u32 = 0x0000_0001;
pub const SECPKG_FLAG_PRIVACY: u32 = 0x0000_0002;
pub const SECPKG_FLAG_TOKEN_ONLY: u32 = 0x0000_0004;
pub const SECPKG_FLAG_CONNECTION: u32 = 0x0000_0010;
pub const SECPKG_FLAG_MULTI_REQUIRED: u32 = 0x0000_0020;
pub const SECPKG_FLAG_MUTUAL_AUTH: u32 = 0x0000_0200;
pub const SECPKG_FLAG_DELEGATION: u32 = 0x0000_0400;
pub const SECPKG_FLAG_NEGOTIABLE: u32 = 0x0000_0800;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityError {
    pub status: i32,
    pub message: String,
}

impl SecurityError {
    pub fn new(status: i32, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for SecurityError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "SecurityError(0x{:08X}): {}", self.status as u32, self.message)
    }
}

impl std::error::Error for SecurityError {}

// ---------------------------------------------------------------------------
// SSPI data types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecPkgInfoW {
    pub capabilities: u32,
    pub version: u16,
    pub rpc_id: u16,
    pub max_token: u32,
    pub name: String,
    pub comment: String,
    pub dll_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CredHandle(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CtxtHandle(pub u64);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecAuthIdentity {
    pub user: String,
    pub domain: String,
    pub password: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecContextStep {
    pub status: i32,
    pub context: CtxtHandle,
    pub output_token: Vec<u8>,
    pub context_attr: u32,
    pub expiry_unix_seconds: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextAttributeQuery {
    Sizes,
    Names,
    Lifespan,
    PackageInfo,
    SessionKey,
    NegotiationInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecPkgContextSizes {
    pub max_token: u32,
    pub max_signature: u32,
    pub block_size: u32,
    pub security_trailer: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContextAttributeValue {
    Sizes(SecPkgContextSizes),
    Names { username: String },
    Lifespan { start: i64, expiry: i64 },
    PackageInfo(SecPkgInfoW),
    SessionKey(Vec<u8>),
    NegotiationInfo { package_name: String, state: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptedSecMessage {
    pub trailer: Vec<u8>,
    pub ciphertext: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtendedNameFormat {
    SamCompatible,
    UserPrincipal,
    Display,
    FullyQualifiedDn,
}

// ---------------------------------------------------------------------------
// NCryptProv / KeyIso (`ncryptprov.dll`, `keyiso.dll`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct NCryptProvHandle(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct NCryptKeyHandle(pub u64);

#[derive(Debug, Clone)]
struct PersistedKeyRecord {
    name: String,
    algorithm: String,
    finalized: bool,
    secret_material: [u8; 32],
    exportable: bool,
}

// ---------------------------------------------------------------------------
// Internal credential & context state for SSPI
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct CredentialRecord {
    principal: String,
    package_name: String,
    credential_use: u32,
    auth_identity: Option<SecAuthIdentity>,
    expiry: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ContextRole {
    Client,
    Server,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HandshakePhase {
    Init,
    ChallengeSent,
    Established,
}

#[derive(Debug, Clone)]
struct SecurityContextRecord {
    package_name: String,
    negotiated_package: String,
    role: ContextRole,
    phase: HandshakePhase,
    principal: String,
    target_name: String,
    context_attr: u32,
    challenge: [u8; 16],
    session_key: [u8; 32],
    next_send_seq: u32,
    next_recv_seq: u32,
    start_time: i64,
    expiry: i64,
}

/// Unified SSPI & KeyIso engine for `sspicli.dll`, `secur32.dll`, `kerberos.dll`,
/// `msv1_0.dll`, `wdigest.dll`, `negotiat.dll`, `pku2u.dll`, `tspkg.dll`,
/// `ncryptprov.dll`, and `keyiso.dll`.
pub struct SspiAuthPackages {
    packages: Vec<SecPkgInfoW>,
    credentials: HashMap<CredHandle, CredentialRecord>,
    contexts: HashMap<CtxtHandle, SecurityContextRecord>,
    next_handle: u64,
    challenge_counter: u64,
    current_user: String,
    current_domain: String,
    current_unix_time: i64,
    // KeyIso / NCryptProv state
    ksp_providers: HashMap<NCryptProvHandle, String>,
    ksp_keys: HashMap<NCryptKeyHandle, PersistedKeyRecord>,
    ksp_name_index: HashMap<(String, String), NCryptKeyHandle>,
}

impl Default for SspiAuthPackages {
    fn default() -> Self {
        Self::new()
    }
}

impl SspiAuthPackages {
    pub fn new() -> Self {
        let packages = vec![
            SecPkgInfoW {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MULTI_REQUIRED
                    | SECPKG_FLAG_MUTUAL_AUTH
                    | SECPKG_FLAG_DELEGATION
                    | SECPKG_FLAG_NEGOTIABLE,
                version: 1,
                rpc_id: 9,
                max_token: 12_288,
                name: "Negotiate".to_string(),
                comment: "Microsoft Package Negotiator".to_string(),
                dll_name: "negotiat.dll".to_string(),
            },
            SecPkgInfoW {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MUTUAL_AUTH
                    | SECPKG_FLAG_DELEGATION,
                version: 1,
                rpc_id: 16,
                max_token: 48_000,
                name: "Kerberos".to_string(),
                comment: "Microsoft Kerberos V1.0".to_string(),
                dll_name: "kerberos.dll".to_string(),
            },
            SecPkgInfoW {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MULTI_REQUIRED,
                version: 1,
                rpc_id: 10,
                max_token: 2_888,
                name: "NTLM".to_string(),
                comment: "NTLM Security Package".to_string(),
                dll_name: "msv1_0.dll".to_string(),
            },
            SecPkgInfoW {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_TOKEN_ONLY
                    | SECPKG_FLAG_MULTI_REQUIRED,
                version: 1,
                rpc_id: 21,
                max_token: 4_096,
                name: "WDigest".to_string(),
                comment: "Digest Authentication for Windows".to_string(),
                dll_name: "wdigest.dll".to_string(),
            },
            SecPkgInfoW {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MUTUAL_AUTH,
                version: 1,
                rpc_id: 14,
                max_token: 24_576,
                name: "Schannel".to_string(),
                comment: "Schannel Security Package".to_string(),
                dll_name: "secur32.dll".to_string(),
            },
            SecPkgInfoW {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_MUTUAL_AUTH,
                version: 1,
                rpc_id: 26,
                max_token: 16_384,
                name: "PKU2U".to_string(),
                comment: "PKU2U Peer-to-Peer Security Package".to_string(),
                dll_name: "pku2u.dll".to_string(),
            },
            SecPkgInfoW {
                capabilities: SECPKG_FLAG_INTEGRITY
                    | SECPKG_FLAG_PRIVACY
                    | SECPKG_FLAG_CONNECTION
                    | SECPKG_FLAG_DELEGATION,
                version: 1,
                rpc_id: 27,
                max_token: 12_288,
                name: "TSSSP".to_string(),
                comment: "Terminal Services Security Support Provider (CredSSP)".to_string(),
                dll_name: "tspkg.dll".to_string(),
            },
        ];

        Self {
            packages,
            credentials: HashMap::new(),
            contexts: HashMap::new(),
            next_handle: 1,
            challenge_counter: 1,
            current_user: "vida".to_string(),
            current_domain: "VIBEOS".to_string(),
            current_unix_time: 1_797_033_600,
            ksp_providers: HashMap::new(),
            ksp_keys: HashMap::new(),
            ksp_name_index: HashMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_handle;
        self.next_handle += 1;
        id
    }

    fn next_challenge(&mut self, domain_tag: &[u8]) -> [u8; 16] {
        let ctr = self.challenge_counter;
        self.challenge_counter = self.challenge_counter.wrapping_add(1);
        let h = sha256(&[domain_tag, &ctr.to_le_bytes()].concat());
        let mut out = [0u8; 16];
        out.copy_from_slice(&h[..16]);
        out
    }

    /// `secur32.dll!GetUserNameExW`.
    pub fn get_user_name_ex_w(&self, format: ExtendedNameFormat) -> String {
        match format {
            ExtendedNameFormat::SamCompatible => {
                format!("{}\\{}", self.current_domain, self.current_user)
            }
            ExtendedNameFormat::UserPrincipal => {
                format!(
                    "{}@{}.local",
                    self.current_user,
                    self.current_domain.to_ascii_lowercase()
                )
            }
            ExtendedNameFormat::Display => self.current_user.clone(),
            ExtendedNameFormat::FullyQualifiedDn => {
                format!(
                    "CN={},CN=Users,DC={},DC=local",
                    self.current_user, self.current_domain
                )
            }
        }
    }

    /// `sspicli.dll!EnumerateSecurityPackagesW` / `secur32.dll!EnumerateSecurityPackagesW`.
    pub fn enumerate_security_packages_w(&self) -> Vec<SecPkgInfoW> {
        self.packages.clone()
    }

    /// `sspicli.dll!QuerySecurityPackageInfoW`.
    pub fn query_security_package_info_w(&self, package: &str) -> Result<SecPkgInfoW, SecurityError> {
        self.packages
            .iter()
            .find(|p| p.name.eq_ignore_ascii_case(package))
            .cloned()
            .ok_or_else(|| {
                SecurityError::new(
                    SEC_E_SECPKG_NOT_FOUND,
                    format!("security package '{}' not found", package),
                )
            })
    }

    /// `sspicli.dll!AcquireCredentialsHandleW`.
    pub fn acquire_credentials_handle_w(
        &mut self,
        principal: Option<&str>,
        package: &str,
        credential_use: u32,
        auth_identity: Option<SecAuthIdentity>,
    ) -> Result<(CredHandle, i64), SecurityError> {
        let pkg = self.query_security_package_info_w(package)?;
        if credential_use == 0 || (credential_use & !SECPKG_CRED_BOTH) != 0 {
            return Err(SecurityError::new(
                SEC_E_UNSUPPORTED_FUNCTION,
                "invalid credential_use flags",
            ));
        }
        let resolved_principal = principal
            .map(str::to_string)
            .or_else(|| {
                auth_identity
                    .as_ref()
                    .map(|id| format!("{}\\{}", id.domain, id.user))
            })
            .unwrap_or_else(|| self.get_user_name_ex_w(ExtendedNameFormat::SamCompatible));

        let handle = CredHandle(self.alloc_id());
        let expiry = self.current_unix_time + 36_000;
        self.credentials.insert(
            handle,
            CredentialRecord {
                principal: resolved_principal,
                package_name: pkg.name,
                credential_use,
                auth_identity,
                expiry,
            },
        );
        Ok((handle, expiry))
    }

    /// `sspicli.dll!FreeCredentialsHandle`.
    pub fn free_credentials_handle(&mut self, handle: CredHandle) -> Result<(), SecurityError> {
        self.credentials
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid credential handle"))
    }

    pub fn credential_auth_identity(&self, handle: CredHandle) -> Option<&SecAuthIdentity> {
        self.credentials
            .get(&handle)
            .and_then(|c| c.auth_identity.as_ref())
    }

    fn derive_shared_session_key(
        package: &str,
        principal: &str,
        target: &str,
        nonce: &[u8],
    ) -> [u8; 32] {
        let mut mat = Vec::new();
        mat.extend_from_slice(b"vibeos-sspi-session-key:");
        mat.extend_from_slice(package.as_bytes());
        mat.push(b':');
        mat.extend_from_slice(principal.as_bytes());
        mat.push(b':');
        mat.extend_from_slice(target.as_bytes());
        mat.push(b':');
        mat.extend_from_slice(nonce);
        sha256(&mat)
    }

    /// `sspicli.dll!InitializeSecurityContextW` (client leg).
    pub fn initialize_security_context_w(
        &mut self,
        cred: CredHandle,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<SecContextStep, SecurityError> {
        let cred_rec = self
            .credentials
            .get(&cred)
            .cloned()
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid credential handle"))?;
        if (cred_rec.credential_use & SECPKG_CRED_OUTBOUND) == 0 {
            return Err(SecurityError::new(
                SEC_E_INVALID_HANDLE,
                "credential not acquired for outbound use",
            ));
        }

        let pkg = cred_rec.package_name.as_str();
        match pkg {
            "NTLM" => self.isc_ntlm(&cred_rec, existing_ctx, target_name, context_req, input_token),
            "Negotiate" => {
                self.isc_negotiate(&cred_rec, existing_ctx, target_name, context_req, input_token)
            }
            "Kerberos" | "PKU2U" | "TSSSP" | "Schannel" => {
                self.isc_ticket_based(&cred_rec, existing_ctx, target_name, context_req, input_token)
            }
            "WDigest" => {
                self.isc_wdigest(&cred_rec, existing_ctx, target_name, context_req, input_token)
            }
            _ => Err(SecurityError::new(
                SEC_E_SECPKG_NOT_FOUND,
                "unsupported security package",
            )),
        }
    }

    fn isc_ntlm(
        &mut self,
        cred_rec: &CredentialRecord,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<SecContextStep, SecurityError> {
        if let Some(ctx_handle) = existing_ctx {
            // Leg 3: consume Type 2 CHALLENGE, emit Type 3 AUTHENTICATE
            let challenge_tok = input_token
                .ok_or_else(|| SecurityError::new(SEC_E_INVALID_TOKEN, "missing NTLM Type 2 token"))?;
            if challenge_tok.len() < 28 || &challenge_tok[0..8] != b"NTLMSSP\0" {
                return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "invalid NTLMSSP header"));
            }
            let msg_type = u32::from_le_bytes([
                challenge_tok[8],
                challenge_tok[9],
                challenge_tok[10],
                challenge_tok[11],
            ]);
            if msg_type != 2 {
                return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "expected NTLM Type 2"));
            }
            let mut challenge = [0u8; 16];
            challenge.copy_from_slice(&challenge_tok[12..28]);

            let ctx = self
                .contexts
                .get_mut(&ctx_handle)
                .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid context handle"))?;
            if ctx.role != ContextRole::Client {
                return Err(SecurityError::new(
                    SEC_E_INVALID_HANDLE,
                    "expected client security context",
                ));
            }
            ctx.challenge = challenge;
            let session_key =
                Self::derive_shared_session_key("NTLM", &ctx.principal, &ctx.target_name, &challenge);
            ctx.session_key = session_key;
            ctx.phase = HandshakePhase::Established;

            let mut out = Vec::new();
            out.extend_from_slice(b"NTLMSSP\0");
            out.extend_from_slice(&3u32.to_le_bytes()); // Type 3 AUTHENTICATE
            let response_mac = hmac_sha256(&session_key, &challenge);
            out.extend_from_slice(&response_mac);
            let p_bytes = ctx.principal.as_bytes();
            out.extend_from_slice(&(p_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(p_bytes);
            let t_bytes = ctx.target_name.as_bytes();
            out.extend_from_slice(&(t_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(t_bytes);

            Ok(SecContextStep {
                status: SEC_E_OK,
                context: ctx_handle,
                output_token: out,
                context_attr: ctx.context_attr,
                expiry_unix_seconds: ctx.expiry,
            })
        } else {
            // Leg 1: emit Type 1 NEGOTIATE
            let ctx_handle = CtxtHandle(self.alloc_id());
            let expiry = cred_rec.expiry;
            self.contexts.insert(
                ctx_handle,
                SecurityContextRecord {
                    package_name: "NTLM".to_string(),
                    negotiated_package: "NTLM".to_string(),
                    role: ContextRole::Client,
                    phase: HandshakePhase::Init,
                    principal: cred_rec.principal.clone(),
                    target_name: target_name.to_string(),
                    context_attr: context_req,
                    challenge: [0u8; 16],
                    session_key: [0u8; 32],
                    next_send_seq: 0,
                    next_recv_seq: 0,
                    start_time: self.current_unix_time,
                    expiry,
                },
            );
            let mut out = Vec::new();
            out.extend_from_slice(b"NTLMSSP\0");
            out.extend_from_slice(&1u32.to_le_bytes()); // Type 1 NEGOTIATE
            out.extend_from_slice(&context_req.to_le_bytes());
            Ok(SecContextStep {
                status: SEC_I_CONTINUE_NEEDED,
                context: ctx_handle,
                output_token: out,
                context_attr: context_req,
                expiry_unix_seconds: expiry,
            })
        }
    }

    fn isc_negotiate(
        &mut self,
        cred_rec: &CredentialRecord,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<SecContextStep, SecurityError> {
        // SPNEGO wrapper preferring Kerberos when a target SPN is supplied, else NTLM
        let mut inner_cred = cred_rec.clone();
        let chosen = if target_name.contains('/') {
            "Kerberos"
        } else {
            "NTLM"
        };
        inner_cred.package_name = chosen.to_string();

        if let Some(ctx_handle) = existing_ctx {
            let tok = input_token.ok_or_else(|| {
                SecurityError::new(SEC_E_INVALID_TOKEN, "missing SPNEGO response token")
            })?;
            let inner_tok = tok
                .strip_prefix(b"SPNEGO1:")
                .ok_or_else(|| SecurityError::new(SEC_E_INVALID_TOKEN, "invalid SPNEGO prefix"))?;
            let step = if chosen == "Kerberos" {
                self.isc_ticket_based(&inner_cred, Some(ctx_handle), target_name, context_req, Some(inner_tok))?
            } else {
                self.isc_ntlm(&inner_cred, Some(ctx_handle), target_name, context_req, Some(inner_tok))?
            };
            if let Some(ctx) = self.contexts.get_mut(&step.context) {
                ctx.package_name = "Negotiate".to_string();
                ctx.negotiated_package = chosen.to_string();
            }
            let mut wrapped = b"SPNEGO1:".to_vec();
            wrapped.extend_from_slice(&step.output_token);
            Ok(SecContextStep {
                output_token: wrapped,
                ..step
            })
        } else {
            let step = if chosen == "Kerberos" {
                self.isc_ticket_based(&inner_cred, None, target_name, context_req, None)?
            } else {
                self.isc_ntlm(&inner_cred, None, target_name, context_req, None)?
            };
            if let Some(ctx) = self.contexts.get_mut(&step.context) {
                ctx.package_name = "Negotiate".to_string();
                ctx.negotiated_package = chosen.to_string();
            }
            let mut wrapped = b"SPNEGO1:".to_vec();
            wrapped.extend_from_slice(&step.output_token);
            Ok(SecContextStep {
                output_token: wrapped,
                ..step
            })
        }
    }

    fn isc_ticket_based(
        &mut self,
        cred_rec: &CredentialRecord,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<SecContextStep, SecurityError> {
        let pkg = cred_rec.package_name.as_str();
        if let Some(ctx_handle) = existing_ctx {
            let ap_rep = input_token
                .ok_or_else(|| SecurityError::new(SEC_E_INVALID_TOKEN, "missing AP-REP token"))?;
            let ctx = self
                .contexts
                .get_mut(&ctx_handle)
                .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid context handle"))?;
            if ctx.role != ContextRole::Client {
                return Err(SecurityError::new(
                    SEC_E_INVALID_HANDLE,
                    "expected client security context",
                ));
            }
            let expected_tag = hmac_sha256(&ctx.session_key, b"AP-REP-MUTUAL");
            if ap_rep.len() != 36 || &ap_rep[0..4] != b"APRP" || !ct_eq(&ap_rep[4..36], &expected_tag) {
                return Err(SecurityError::new(
                    SEC_E_INVALID_TOKEN,
                    "mutual authentication AP-REP verification failed",
                ));
            }
            ctx.phase = HandshakePhase::Established;
            Ok(SecContextStep {
                status: SEC_E_OK,
                context: ctx_handle,
                output_token: Vec::new(),
                context_attr: ctx.context_attr,
                expiry_unix_seconds: ctx.expiry,
            })
        } else {
            let nonce = self.next_challenge(pkg.as_bytes());
            let session_key =
                Self::derive_shared_session_key(pkg, &cred_rec.principal, target_name, &nonce);
            let ctx_handle = CtxtHandle(self.alloc_id());
            let mutual = (context_req & ISC_REQ_MUTUAL_AUTH) != 0;
            let expiry = cred_rec.expiry;
            self.contexts.insert(
                ctx_handle,
                SecurityContextRecord {
                    package_name: pkg.to_string(),
                    negotiated_package: pkg.to_string(),
                    role: ContextRole::Client,
                    phase: if mutual {
                        HandshakePhase::ChallengeSent
                    } else {
                        HandshakePhase::Established
                    },
                    principal: cred_rec.principal.clone(),
                    target_name: target_name.to_string(),
                    context_attr: context_req,
                    challenge: nonce,
                    session_key,
                    next_send_seq: 0,
                    next_recv_seq: 0,
                    start_time: self.current_unix_time,
                    expiry,
                },
            );

            // AP-REQ token layout: "APRQ"(4) | pkg_len(1) | pkg | nonce(16) | p_len(2) | p | t_len(2) | t | mac(32)
            let mut tok = Vec::new();
            tok.extend_from_slice(b"APRQ");
            tok.push(pkg.len() as u8);
            tok.extend_from_slice(pkg.as_bytes());
            tok.extend_from_slice(&nonce);
            tok.extend_from_slice(&(cred_rec.principal.len() as u16).to_le_bytes());
            tok.extend_from_slice(cred_rec.principal.as_bytes());
            tok.extend_from_slice(&(target_name.len() as u16).to_le_bytes());
            tok.extend_from_slice(target_name.as_bytes());
            let mac = hmac_sha256(&session_key, &tok);
            tok.extend_from_slice(&mac);

            Ok(SecContextStep {
                status: if mutual {
                    SEC_I_CONTINUE_NEEDED
                } else {
                    SEC_E_OK
                },
                context: ctx_handle,
                output_token: tok,
                context_attr: context_req,
                expiry_unix_seconds: expiry,
            })
        }
    }

    fn isc_wdigest(
        &mut self,
        cred_rec: &CredentialRecord,
        existing_ctx: Option<CtxtHandle>,
        target_name: &str,
        context_req: u32,
        input_token: Option<&[u8]>,
    ) -> Result<SecContextStep, SecurityError> {
        let nonce_slice = input_token.unwrap_or(b"default-digest-nonce");
        let nonce_hash = sha256(nonce_slice);
        let mut challenge = [0u8; 16];
        challenge.copy_from_slice(&nonce_hash[..16]);
        let session_key =
            Self::derive_shared_session_key("WDigest", &cred_rec.principal, target_name, &challenge);

        let ctx_handle = existing_ctx.unwrap_or_else(|| CtxtHandle(self.alloc_id()));
        self.contexts.insert(
            ctx_handle,
            SecurityContextRecord {
                package_name: "WDigest".to_string(),
                negotiated_package: "WDigest".to_string(),
                role: ContextRole::Client,
                phase: HandshakePhase::Established,
                principal: cred_rec.principal.clone(),
                target_name: target_name.to_string(),
                context_attr: context_req,
                challenge,
                session_key,
                next_send_seq: 0,
                next_recv_seq: 0,
                start_time: self.current_unix_time,
                expiry: cred_rec.expiry,
            },
        );

        let mut tok = Vec::new();
        tok.extend_from_slice(b"WDIG");
        tok.extend_from_slice(&challenge);
        tok.extend_from_slice(&(cred_rec.principal.len() as u16).to_le_bytes());
        tok.extend_from_slice(cred_rec.principal.as_bytes());
        tok.extend_from_slice(&(target_name.len() as u16).to_le_bytes());
        tok.extend_from_slice(target_name.as_bytes());
        let response = hmac_sha256(&session_key, &tok);
        tok.extend_from_slice(&response);

        Ok(SecContextStep {
            status: SEC_E_OK,
            context: ctx_handle,
            output_token: tok,
            context_attr: context_req,
            expiry_unix_seconds: cred_rec.expiry,
        })
    }

    /// `sspicli.dll!AcceptSecurityContext` (server leg).
    pub fn accept_security_context(
        &mut self,
        cred: CredHandle,
        existing_ctx: Option<CtxtHandle>,
        input_token: &[u8],
        context_req: u32,
    ) -> Result<SecContextStep, SecurityError> {
        let cred_rec = self
            .credentials
            .get(&cred)
            .cloned()
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid credential handle"))?;
        if (cred_rec.credential_use & SECPKG_CRED_INBOUND) == 0 {
            return Err(SecurityError::new(
                SEC_E_INVALID_HANDLE,
                "credential not acquired for inbound use",
            ));
        }

        // Unwrap SPNEGO if present
        let (is_spnego, token) = if let Some(stripped) = input_token.strip_prefix(b"SPNEGO1:") {
            (true, stripped)
        } else {
            (false, input_token)
        };

        let mut step = if token.starts_with(b"NTLMSSP\0") {
            self.asc_ntlm(&cred_rec, existing_ctx, token, context_req)?
        } else if token.starts_with(b"APRQ") {
            self.asc_ticket_based(&cred_rec, token, context_req)?
        } else if token.starts_with(b"WDIG") {
            self.asc_wdigest(&cred_rec, token, context_req)?
        } else {
            return Err(SecurityError::new(
                SEC_E_INVALID_TOKEN,
                "unrecognized SSPI token format",
            ));
        };

        if is_spnego {
            if let Some(ctx) = self.contexts.get_mut(&step.context) {
                ctx.package_name = "Negotiate".to_string();
            }
            if !step.output_token.is_empty() {
                let mut wrapped = b"SPNEGO1:".to_vec();
                wrapped.extend_from_slice(&step.output_token);
                step.output_token = wrapped;
            }
        }
        Ok(step)
    }

    fn asc_ntlm(
        &mut self,
        cred_rec: &CredentialRecord,
        existing_ctx: Option<CtxtHandle>,
        token: &[u8],
        context_req: u32,
    ) -> Result<SecContextStep, SecurityError> {
        if token.len() < 12 {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "short NTLMSSP token"));
        }
        let msg_type = u32::from_le_bytes([token[8], token[9], token[10], token[11]]);
        match msg_type {
            1 => {
                // Type 1 NEGOTIATE -> emit Type 2 CHALLENGE
                let challenge = self.next_challenge(b"NTLM-CHALLENGE");
                let ctx_handle = CtxtHandle(self.alloc_id());
                self.contexts.insert(
                    ctx_handle,
                    SecurityContextRecord {
                        package_name: "NTLM".to_string(),
                        negotiated_package: "NTLM".to_string(),
                        role: ContextRole::Server,
                        phase: HandshakePhase::ChallengeSent,
                        principal: String::new(),
                        target_name: String::new(),
                        context_attr: context_req,
                        challenge,
                        session_key: [0u8; 32],
                        next_send_seq: 0,
                        next_recv_seq: 0,
                        start_time: self.current_unix_time,
                        expiry: cred_rec.expiry,
                    },
                );
                let mut out = Vec::with_capacity(28);
                out.extend_from_slice(b"NTLMSSP\0");
                out.extend_from_slice(&2u32.to_le_bytes());
                out.extend_from_slice(&challenge);
                Ok(SecContextStep {
                    status: SEC_I_CONTINUE_NEEDED,
                    context: ctx_handle,
                    output_token: out,
                    context_attr: context_req,
                    expiry_unix_seconds: cred_rec.expiry,
                })
            }
            3 => {
                // Type 3 AUTHENTICATE -> verify response MAC
                let ctx_handle = existing_ctx.ok_or_else(|| {
                    SecurityError::new(SEC_E_INVALID_HANDLE, "missing server NTLM context")
                })?;
                if token.len() < 12 + 32 + 4 {
                    return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "truncated NTLM Type 3"));
                }
                let provided_mac = &token[12..44];
                let mut pos = 44usize;
                let p_len = u16::from_le_bytes([token[pos], token[pos + 1]]) as usize;
                pos += 2;
                if pos + p_len + 2 > token.len() {
                    return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "bad NTLM principal"));
                }
                let principal = String::from_utf8_lossy(&token[pos..pos + p_len]).into_owned();
                pos += p_len;
                let t_len = u16::from_le_bytes([token[pos], token[pos + 1]]) as usize;
                pos += 2;
                if pos + t_len != token.len() {
                    return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "bad NTLM target"));
                }
                let target = String::from_utf8_lossy(&token[pos..pos + t_len]).into_owned();

                let ctx = self.contexts.get_mut(&ctx_handle).ok_or_else(|| {
                    SecurityError::new(SEC_E_INVALID_HANDLE, "invalid server context")
                })?;
                if ctx.role != ContextRole::Server {
                    return Err(SecurityError::new(
                        SEC_E_INVALID_HANDLE,
                        "expected server security context",
                    ));
                }
                let session_key =
                    Self::derive_shared_session_key("NTLM", &principal, &target, &ctx.challenge);
                let expected_mac = hmac_sha256(&session_key, &ctx.challenge);
                if !ct_eq(provided_mac, &expected_mac) {
                    return Err(SecurityError::new(
                        SEC_E_LOGON_DENIED,
                        "NTLM challenge response mismatch",
                    ));
                }
                ctx.principal = principal;
                ctx.target_name = target;
                ctx.session_key = session_key;
                ctx.phase = HandshakePhase::Established;

                Ok(SecContextStep {
                    status: SEC_E_OK,
                    context: ctx_handle,
                    output_token: Vec::new(),
                    context_attr: ctx.context_attr,
                    expiry_unix_seconds: ctx.expiry,
                })
            }
            _ => Err(SecurityError::new(
                SEC_E_INVALID_TOKEN,
                "unexpected NTLMSSP message type",
            )),
        }
    }

    fn asc_ticket_based(
        &mut self,
        cred_rec: &CredentialRecord,
        token: &[u8],
        context_req: u32,
    ) -> Result<SecContextStep, SecurityError> {
        if token.len() < 4 + 1 + 16 + 4 + 32 {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "truncated AP-REQ"));
        }
        let body_len = token.len() - 32;
        let provided_mac = &token[body_len..];
        let mut pos = 4usize;
        let pkg_len = token[pos] as usize;
        pos += 1;
        if pos + pkg_len + 16 + 2 > body_len {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "bad AP-REQ package"));
        }
        let pkg = String::from_utf8_lossy(&token[pos..pos + pkg_len]).into_owned();
        pos += pkg_len;
        let mut nonce = [0u8; 16];
        nonce.copy_from_slice(&token[pos..pos + 16]);
        pos += 16;
        let p_len = u16::from_le_bytes([token[pos], token[pos + 1]]) as usize;
        pos += 2;
        if pos + p_len + 2 > body_len {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "bad AP-REQ principal"));
        }
        let principal = String::from_utf8_lossy(&token[pos..pos + p_len]).into_owned();
        pos += p_len;
        let t_len = u16::from_le_bytes([token[pos], token[pos + 1]]) as usize;
        pos += 2;
        if pos + t_len != body_len {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "bad AP-REQ target"));
        }
        let target = String::from_utf8_lossy(&token[pos..pos + t_len]).into_owned();

        let session_key = Self::derive_shared_session_key(&pkg, &principal, &target, &nonce);
        let expected_mac = hmac_sha256(&session_key, &token[..body_len]);
        if !ct_eq(provided_mac, &expected_mac) {
            return Err(SecurityError::new(
                SEC_E_LOGON_DENIED,
                "AP-REQ ticket MAC verification failed",
            ));
        }

        let ctx_handle = CtxtHandle(self.alloc_id());
        self.contexts.insert(
            ctx_handle,
            SecurityContextRecord {
                package_name: pkg.clone(),
                negotiated_package: pkg,
                role: ContextRole::Server,
                phase: HandshakePhase::Established,
                principal,
                target_name: target,
                context_attr: context_req,
                challenge: nonce,
                session_key,
                next_send_seq: 0,
                next_recv_seq: 0,
                start_time: self.current_unix_time,
                expiry: cred_rec.expiry,
            },
        );

        let mut ap_rep = Vec::with_capacity(36);
        ap_rep.extend_from_slice(b"APRP");
        ap_rep.extend_from_slice(&hmac_sha256(&session_key, b"AP-REP-MUTUAL"));

        Ok(SecContextStep {
            status: SEC_E_OK,
            context: ctx_handle,
            output_token: ap_rep,
            context_attr: context_req,
            expiry_unix_seconds: cred_rec.expiry,
        })
    }

    fn asc_wdigest(
        &mut self,
        cred_rec: &CredentialRecord,
        token: &[u8],
        context_req: u32,
    ) -> Result<SecContextStep, SecurityError> {
        if token.len() < 4 + 16 + 4 + 32 {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "truncated WDigest token"));
        }
        let body_len = token.len() - 32;
        let provided_mac = &token[body_len..];
        let mut challenge = [0u8; 16];
        challenge.copy_from_slice(&token[4..20]);
        let mut pos = 20usize;
        let p_len = u16::from_le_bytes([token[pos], token[pos + 1]]) as usize;
        pos += 2;
        if pos + p_len + 2 > body_len {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "bad WDigest principal"));
        }
        let principal = String::from_utf8_lossy(&token[pos..pos + p_len]).into_owned();
        pos += p_len;
        let t_len = u16::from_le_bytes([token[pos], token[pos + 1]]) as usize;
        pos += 2;
        if pos + t_len != body_len {
            return Err(SecurityError::new(SEC_E_INVALID_TOKEN, "bad WDigest target"));
        }
        let target = String::from_utf8_lossy(&token[pos..pos + t_len]).into_owned();

        let session_key = Self::derive_shared_session_key("WDigest", &principal, &target, &challenge);
        let expected_mac = hmac_sha256(&session_key, &token[..body_len]);
        if !ct_eq(provided_mac, &expected_mac) {
            return Err(SecurityError::new(
                SEC_E_LOGON_DENIED,
                "WDigest verification failed",
            ));
        }

        let ctx_handle = CtxtHandle(self.alloc_id());
        self.contexts.insert(
            ctx_handle,
            SecurityContextRecord {
                package_name: "WDigest".to_string(),
                negotiated_package: "WDigest".to_string(),
                role: ContextRole::Server,
                phase: HandshakePhase::Established,
                principal,
                target_name: target,
                context_attr: context_req,
                challenge,
                session_key,
                next_send_seq: 0,
                next_recv_seq: 0,
                start_time: self.current_unix_time,
                expiry: cred_rec.expiry,
            },
        );

        Ok(SecContextStep {
            status: SEC_E_OK,
            context: ctx_handle,
            output_token: Vec::new(),
            context_attr: context_req,
            expiry_unix_seconds: cred_rec.expiry,
        })
    }

    /// `sspicli.dll!QueryContextAttributesW`.
    pub fn query_context_attributes_w(
        &self,
        ctx: CtxtHandle,
        query: ContextAttributeQuery,
    ) -> Result<ContextAttributeValue, SecurityError> {
        let rec = self
            .contexts
            .get(&ctx)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid context handle"))?;
        let pkg = self.query_security_package_info_w(&rec.negotiated_package)?;
        match query {
            ContextAttributeQuery::Sizes => Ok(ContextAttributeValue::Sizes(SecPkgContextSizes {
                max_token: pkg.max_token,
                max_signature: 36,
                block_size: 1,
                security_trailer: 40,
            })),
            ContextAttributeQuery::Names => Ok(ContextAttributeValue::Names {
                username: rec.principal.clone(),
            }),
            ContextAttributeQuery::Lifespan => Ok(ContextAttributeValue::Lifespan {
                start: rec.start_time,
                expiry: rec.expiry,
            }),
            ContextAttributeQuery::PackageInfo => Ok(ContextAttributeValue::PackageInfo(pkg)),
            ContextAttributeQuery::SessionKey => {
                Ok(ContextAttributeValue::SessionKey(rec.session_key.to_vec()))
            }
            ContextAttributeQuery::NegotiationInfo => Ok(ContextAttributeValue::NegotiationInfo {
                package_name: rec.negotiated_package.clone(),
                state: if rec.phase == HandshakePhase::Established {
                    0
                } else {
                    1
                },
            }),
        }
    }

    /// `sspicli.dll!EncryptMessage` (authenticated encryption with sequence number).
    pub fn encrypt_message(
        &mut self,
        ctx: CtxtHandle,
        qop: u32,
        plaintext: &[u8],
        seq_no: Option<u32>,
    ) -> Result<EncryptedSecMessage, SecurityError> {
        let rec = self
            .contexts
            .get_mut(&ctx)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid context handle"))?;
        if rec.phase != HandshakePhase::Established {
            return Err(SecurityError::new(
                SEC_E_OUT_OF_SEQUENCE,
                "security context is not established",
            ));
        }
        let seq = seq_no.unwrap_or(rec.next_send_seq);
        rec.next_send_seq = seq.wrapping_add(1);

        let mut nonce = Vec::with_capacity(8);
        nonce.extend_from_slice(&seq.to_le_bytes());
        nonce.extend_from_slice(&qop.to_le_bytes());
        let ciphertext = sha256_ctr_xor(&rec.session_key, &nonce, plaintext);

        let mut mac_input = Vec::with_capacity(8 + ciphertext.len());
        mac_input.extend_from_slice(&nonce);
        mac_input.extend_from_slice(&ciphertext);
        let mac = hmac_sha256(&rec.session_key, &mac_input);

        let mut trailer = Vec::with_capacity(40);
        trailer.extend_from_slice(&seq.to_le_bytes());
        trailer.extend_from_slice(&qop.to_le_bytes());
        trailer.extend_from_slice(&mac);

        Ok(EncryptedSecMessage {
            trailer,
            ciphertext,
        })
    }

    /// `sspicli.dll!DecryptMessage` (verifies MAC and sequence number before decrypting).
    pub fn decrypt_message(
        &mut self,
        ctx: CtxtHandle,
        msg: &EncryptedSecMessage,
        expected_seq_no: Option<u32>,
    ) -> Result<(Vec<u8>, u32), SecurityError> {
        let rec = self
            .contexts
            .get_mut(&ctx)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid context handle"))?;
        if rec.phase != HandshakePhase::Established {
            return Err(SecurityError::new(
                SEC_E_OUT_OF_SEQUENCE,
                "security context is not established",
            ));
        }
        if msg.trailer.len() != 40 {
            return Err(SecurityError::new(
                SEC_E_INCOMPLETE_MESSAGE,
                "invalid SSPI security trailer length",
            ));
        }
        let seq = u32::from_le_bytes([
            msg.trailer[0],
            msg.trailer[1],
            msg.trailer[2],
            msg.trailer[3],
        ]);
        let qop = u32::from_le_bytes([
            msg.trailer[4],
            msg.trailer[5],
            msg.trailer[6],
            msg.trailer[7],
        ]);
        let provided_mac = &msg.trailer[8..40];

        if let Some(exp) = expected_seq_no {
            if seq != exp {
                return Err(SecurityError::new(
                    SEC_E_OUT_OF_SEQUENCE,
                    format!("expected sequence {}, got {}", exp, seq),
                ));
            }
        } else if (rec.context_attr & (ISC_REQ_SEQUENCE_DETECT | ISC_REQ_REPLAY_DETECT)) != 0
            && seq != rec.next_recv_seq
        {
            return Err(SecurityError::new(
                SEC_E_OUT_OF_SEQUENCE,
                format!("out-of-sequence message: expected {}, got {}", rec.next_recv_seq, seq),
            ));
        }

        let mut mac_input = Vec::with_capacity(8 + msg.ciphertext.len());
        mac_input.extend_from_slice(&msg.trailer[0..8]);
        mac_input.extend_from_slice(&msg.ciphertext);
        let expected_mac = hmac_sha256(&rec.session_key, &mac_input);
        if !ct_eq(provided_mac, &expected_mac) {
            return Err(SecurityError::new(
                SEC_E_MESSAGE_ALTERED,
                "SSPI message MAC verification failed",
            ));
        }

        rec.next_recv_seq = seq.wrapping_add(1);
        let plaintext = sha256_ctr_xor(&rec.session_key, &msg.trailer[0..8], &msg.ciphertext);
        Ok((plaintext, qop))
    }

    /// `sspicli.dll!DeleteSecurityContext`.
    pub fn delete_security_context(&mut self, ctx: CtxtHandle) -> Result<(), SecurityError> {
        self.contexts
            .remove(&ctx)
            .map(|_| ())
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid context handle"))
    }

    // -----------------------------------------------------------------------
    // `ncryptprov.dll` & `keyiso.dll` (Software Key Storage Provider)
    // -----------------------------------------------------------------------

    pub fn ncrypt_open_storage_provider(
        &mut self,
        provider_name: Option<&str>,
    ) -> NCryptProvHandle {
        let name = provider_name
            .unwrap_or("Microsoft Software Key Storage Provider")
            .to_string();
        let handle = NCryptProvHandle(self.alloc_id());
        self.ksp_providers.insert(handle, name);
        handle
    }

    pub fn ncrypt_create_persisted_key(
        &mut self,
        provider: NCryptProvHandle,
        algorithm: &str,
        key_name: &str,
        exportable: bool,
    ) -> Result<NCryptKeyHandle, SecurityError> {
        let prov_name = self
            .ksp_providers
            .get(&provider)
            .cloned()
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid KSP handle"))?;
        let key_handle = NCryptKeyHandle(self.alloc_id());
        let seed = sha256(&[prov_name.as_bytes(), b":", algorithm.as_bytes(), b":", key_name.as_bytes()].concat());
        self.ksp_keys.insert(
            key_handle,
            PersistedKeyRecord {
                name: key_name.to_string(),
                algorithm: algorithm.to_string(),
                finalized: false,
                secret_material: seed,
                exportable,
            },
        );
        self.ksp_name_index
            .insert((prov_name, key_name.to_string()), key_handle);
        Ok(key_handle)
    }

    pub fn ncrypt_finalize_key(&mut self, key: NCryptKeyHandle) -> Result<(), SecurityError> {
        let rec = self
            .ksp_keys
            .get_mut(&key)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid NCrypt key handle"))?;
        rec.finalized = true;
        Ok(())
    }

    pub fn ncrypt_open_key(
        &self,
        provider: NCryptProvHandle,
        key_name: &str,
    ) -> Result<NCryptKeyHandle, SecurityError> {
        let prov_name = self
            .ksp_providers
            .get(&provider)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid KSP handle"))?;
        self.ksp_name_index
            .get(&(prov_name.clone(), key_name.to_string()))
            .copied()
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "persisted key not found"))
    }

    pub fn ncrypt_sign_hash(
        &self,
        key: NCryptKeyHandle,
        hash: &[u8],
    ) -> Result<Vec<u8>, SecurityError> {
        let rec = self
            .ksp_keys
            .get(&key)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid NCrypt key handle"))?;
        if !rec.finalized {
            return Err(SecurityError::new(
                SEC_E_OUT_OF_SEQUENCE,
                "key must be finalized before signing",
            ));
        }
        Ok(hmac_sha256(&rec.secret_material, hash).to_vec())
    }

    pub fn ncrypt_verify_signature(
        &self,
        key: NCryptKeyHandle,
        hash: &[u8],
        signature: &[u8],
    ) -> Result<bool, SecurityError> {
        let expected = self.ncrypt_sign_hash(key, hash)?;
        Ok(ct_eq(&expected, signature))
    }

    pub fn ncrypt_encrypt(
        &self,
        key: NCryptKeyHandle,
        plaintext: &[u8],
    ) -> Result<Vec<u8>, SecurityError> {
        let rec = self
            .ksp_keys
            .get(&key)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid NCrypt key handle"))?;
        if !rec.finalized {
            return Err(SecurityError::new(
                SEC_E_OUT_OF_SEQUENCE,
                "key must be finalized before encryption",
            ));
        }
        let ct = sha256_ctr_xor(&rec.secret_material, rec.algorithm.as_bytes(), plaintext);
        let mac = hmac_sha256(&rec.secret_material, &ct);
        let mut out = Vec::with_capacity(ct.len() + 32);
        out.extend_from_slice(&ct);
        out.extend_from_slice(&mac);
        Ok(out)
    }

    pub fn ncrypt_decrypt(
        &self,
        key: NCryptKeyHandle,
        ciphertext_with_mac: &[u8],
    ) -> Result<Vec<u8>, SecurityError> {
        let rec = self
            .ksp_keys
            .get(&key)
            .ok_or_else(|| SecurityError::new(SEC_E_INVALID_HANDLE, "invalid NCrypt key handle"))?;
        if !rec.finalized || ciphertext_with_mac.len() < 32 {
            return Err(SecurityError::new(
                SEC_E_INVALID_TOKEN,
                "invalid NCrypt ciphertext or unfinalized key",
            ));
        }
        let split = ciphertext_with_mac.len() - 32;
        let ct = &ciphertext_with_mac[..split];
        let mac = &ciphertext_with_mac[split..];
        let expected = hmac_sha256(&rec.secret_material, ct);
        if !ct_eq(mac, &expected) {
            return Err(SecurityError::new(
                SEC_E_MESSAGE_ALTERED,
                "NCrypt ciphertext integrity check failed",
            ));
        }
        Ok(sha256_ctr_xor(&rec.secret_material, rec.algorithm.as_bytes(), ct))
    }

    pub fn ncrypt_key_metadata(&self, key: NCryptKeyHandle) -> Option<(&str, &str, bool)> {
        self.ksp_keys
            .get(&key)
            .map(|k| (k.name.as_str(), k.algorithm.as_str(), k.exportable))
    }
}

// ---------------------------------------------------------------------------
// Vault (`vaultcli.dll`), CredUI (`credui.dll`), SmartCard (`winscard.dll`)
// ---------------------------------------------------------------------------

pub const VAULT_WEB_CREDENTIALS_GUID: &str = "4bf4c442-9b8a-41a0-b380-dd4a704ddb28";
pub const VAULT_WINDOWS_CREDENTIALS_GUID: &str = "77bc582b-f0a6-4e15-4e80-61736b6f3b29";

pub const SCARD_S_SUCCESS: u32 = 0x0000_0000;
pub const SCARD_E_INVALID_HANDLE: u32 = 0x8010_0003;
pub const SCARD_E_INVALID_PARAMETER: u32 = 0x8010_0004;
pub const SCARD_E_NO_READERS_AVAILABLE: u32 = 0x8010_002E;
pub const SCARD_E_UNKNOWN_READER: u32 = 0x8010_0009;
pub const SCARD_W_REMOVED_CARD: u32 = 0x8010_0069;

pub const SCARD_SCOPE_USER: u32 = 0;
pub const SCARD_SCOPE_SYSTEM: u32 = 2;

pub const SCARD_SHARE_EXCLUSIVE: u32 = 1;
pub const SCARD_SHARE_SHARED: u32 = 2;
pub const SCARD_SHARE_DIRECT: u32 = 3;

pub const SCARD_PROTOCOL_T0: u32 = 0x0001;
pub const SCARD_PROTOCOL_T1: u32 = 0x0002;

pub const SCARD_STATE_EMPTY: u32 = 0x0010;
pub const SCARD_STATE_PRESENT: u32 = 0x0020;

pub const CREDUIWIN_GENERIC: u32 = 0x0000_0001;
pub const CREDUIWIN_CHECKBOX: u32 = 0x0000_0002;
pub const CREDUIWIN_IN_CRED_ONLY: u32 = 0x0000_0020;

pub const ERROR_CANCELLED: u32 = 1223;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultScardError {
    pub code: u32,
    pub message: String,
}

impl VaultScardError {
    pub fn new(code: u32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for VaultScardError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "VaultScardError(0x{:08X}): {}", self.code, self.message)
    }
}

impl std::error::Error for VaultScardError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct VaultHandle(pub u64);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultItem {
    pub schema_id: String,
    pub friendly_name: String,
    pub resource: String,
    pub identity: String,
    pub authenticator: Vec<u8>,
    pub package_sid: Option<String>,
    pub last_written_unix: i64,
    pub flags: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredUiInfo {
    pub caption: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredUiPromptResult {
    pub auth_package: u32,
    pub out_auth_buffer: Vec<u8>,
    pub save_checked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptedCredResponse {
    pub username: String,
    pub password: String,
    pub save_checked: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SCardContext(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SCardHandle(pub u64);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApduResponse {
    pub data: Vec<u8>,
    pub sw1: u8,
    pub sw2: u8,
}

impl ApduResponse {
    pub fn ok(data: Vec<u8>) -> Self {
        Self {
            data,
            sw1: 0x90,
            sw2: 0x00,
        }
    }

    pub fn status(sw1: u8, sw2: u8) -> Self {
        Self {
            data: Vec::new(),
            sw1,
            sw2,
        }
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.data.len() + 2);
        out.extend_from_slice(&self.data);
        out.push(self.sw1);
        out.push(self.sw2);
        out
    }

    pub fn is_ok(&self) -> bool {
        self.sw1 == 0x90 && self.sw2 == 0x00
    }
}

#[derive(Debug, Clone)]
pub struct VirtualSmartCard {
    pub reader_name: String,
    pub card_present: bool,
    pub atr: Vec<u8>,
    pub pin: Vec<u8>,
    pub pin_retries_left: u8,
    pub pin_verified: bool,
    pub selected_aid: Option<Vec<u8>>,
    pub card_key: [u8; 32],
    pub objects: BTreeMap<u16, Vec<u8>>,
    pub supported_aids: Vec<Vec<u8>>,
    pub last_challenge: [u8; 8],
    challenge_seq: u64,
}

impl VirtualSmartCard {
    pub fn default_piv(reader_name: impl Into<String>) -> Self {
        // Standard NIST PIV AID: A0 00 00 03 08 00 00 10 00
        let piv_aid = vec![0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00];
        let mut objects = BTreeMap::new();
        // Tag 0x5FC102: CHUID (Card Holder Unique Identifier)
        objects.insert(0xC102, b"VIBEOS-PIV-CHUID-0001".to_vec());
        // Tag 0x5FC105: X.509 Certificate for PIV Authentication placeholder
        objects.insert(0xC105, b"VIBEOS-PIV-AUTH-CERT".to_vec());

        Self {
            reader_name: reader_name.into(),
            card_present: true,
            atr: vec![0x3B, 0x8F, 0x80, 0x01, 0x80, 0x4F, 0x0C, 0xA0, 0x00, 0x00, 0x03, 0x08],
            pin: b"123456".to_vec(),
            pin_retries_left: 3,
            pin_verified: false,
            selected_aid: None,
            card_key: sha256(b"vibeos-virtual-piv-card-key-v1"),
            objects,
            supported_aids: vec![piv_aid, vec![0x3F, 0x00]],
            last_challenge: [0u8; 8],
            challenge_seq: 1,
        }
    }

    fn process_apdu(&mut self, apdu: &[u8]) -> ApduResponse {
        if apdu.len() < 4 {
            return ApduResponse::status(0x67, 0x00); // Wrong length
        }
        let _cla = apdu[0];
        let ins = apdu[1];
        let p1 = apdu[2];
        let p2 = apdu[3];

        // Parse short-length Lc / Data / Le
        let (data, _le): (&[u8], Option<usize>) = if apdu.len() == 4 {
            (&[], None)
        } else if apdu.len() == 5 {
            (&[], Some(apdu[4] as usize))
        } else {
            let lc = apdu[4] as usize;
            if 5 + lc > apdu.len() {
                return ApduResponse::status(0x67, 0x00);
            }
            let d = &apdu[5..5 + lc];
            let le = apdu.get(5 + lc).map(|&b| b as usize);
            (d, le)
        };

        match ins {
            // SELECT (0xA4)
            0xA4 => {
                if self.supported_aids.iter().any(|aid| aid.as_slice() == data) {
                    self.selected_aid = Some(data.to_vec());
                    // Return FCI template with selected AID
                    let mut fci = vec![0x61, (data.len() + 2) as u8, 0x4F, data.len() as u8];
                    fci.extend_from_slice(data);
                    ApduResponse::ok(fci)
                } else {
                    ApduResponse::status(0x6A, 0x82) // File or application not found
                }
            }
            // VERIFY PIN (0x20)
            0x20 => {
                if self.pin_retries_left == 0 {
                    return ApduResponse::status(0x69, 0x83); // Authentication method blocked
                }
                if data.is_empty() {
                    // Status query returns remaining retries in 63 Cx
                    return ApduResponse::status(0x63, 0xC0 | (self.pin_retries_left & 0x0F));
                }
                if ct_eq(data, &self.pin) {
                    self.pin_verified = true;
                    self.pin_retries_left = 3;
                    ApduResponse::ok(Vec::new())
                } else {
                    self.pin_verified = false;
                    self.pin_retries_left = self.pin_retries_left.saturating_sub(1);
                    if self.pin_retries_left == 0 {
                        ApduResponse::status(0x69, 0x83)
                    } else {
                        ApduResponse::status(0x63, 0xC0 | (self.pin_retries_left & 0x0F))
                    }
                }
            }
            // GET CHALLENGE (0x84)
            0x84 => {
                self.challenge_seq = self.challenge_seq.wrapping_add(1);
                let h = sha256(&[&self.card_key[..], &self.challenge_seq.to_le_bytes()].concat());
                self.last_challenge.copy_from_slice(&h[..8]);
                ApduResponse::ok(self.last_challenge.to_vec())
            }
            // GET DATA (0xCA)
            0xCA => {
                if self.selected_aid.is_none() {
                    return ApduResponse::status(0x69, 0x85); // Conditions of use not satisfied
                }
                let tag = u16::from_be_bytes([p1, p2]);
                if let Some(obj) = self.objects.get(&tag) {
                    ApduResponse::ok(obj.clone())
                } else {
                    ApduResponse::status(0x6A, 0x88) // Referenced data not found
                }
            }
            // INTERNAL AUTHENTICATE (0x88) / GENERAL AUTHENTICATE (0x87)
            0x87 | 0x88 => {
                if !self.pin_verified {
                    return ApduResponse::status(0x69, 0x82); // Security status not satisfied
                }
                let sig = hmac_sha256(&self.card_key, data);
                ApduResponse::ok(sig.to_vec())
            }
            _ => ApduResponse::status(0x6D, 0x00), // Instruction code not supported
        }
    }
}

#[derive(Debug, Clone)]
struct SCardConnection {
    context: SCardContext,
    reader_name: String,
    active_protocol: u32,
}

/// Unified host for `vaultcli.dll`, `credui.dll`, and `winscard.dll`.
pub struct VaultCredSmartCard {
    vaults: BTreeMap<String, Vec<VaultItem>>,
    open_vaults: HashMap<VaultHandle, String>,
    next_handle: u64,
    current_unix_time: i64,
    credui_queue: VecDeque<ScriptedCredResponse>,
    scard_contexts: HashMap<SCardContext, u32>,
    scard_readers: BTreeMap<String, VirtualSmartCard>,
    scard_connections: HashMap<SCardHandle, SCardConnection>,
}

impl Default for VaultCredSmartCard {
    fn default() -> Self {
        Self::new()
    }
}

impl VaultCredSmartCard {
    pub fn new() -> Self {
        let mut vaults = BTreeMap::new();
        vaults.insert(VAULT_WEB_CREDENTIALS_GUID.to_string(), Vec::new());
        vaults.insert(VAULT_WINDOWS_CREDENTIALS_GUID.to_string(), Vec::new());

        let mut scard_readers = BTreeMap::new();
        let default_reader = "vibeOS Virtual Smart Card 0".to_string();
        scard_readers.insert(
            default_reader.clone(),
            VirtualSmartCard::default_piv(default_reader),
        );

        Self {
            vaults,
            open_vaults: HashMap::new(),
            next_handle: 1,
            current_unix_time: 1_797_033_600,
            credui_queue: VecDeque::new(),
            scard_contexts: HashMap::new(),
            scard_readers,
            scard_connections: HashMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_handle;
        self.next_handle += 1;
        id
    }

    // -----------------------------------------------------------------------
    // `vaultcli.dll`
    // -----------------------------------------------------------------------

    pub fn vault_enumerate_vaults(&self) -> Vec<String> {
        self.vaults.keys().cloned().collect()
    }

    /// `vaultcli.dll!VaultOpenVault`.
    pub fn vault_open_vault(&mut self, vault_guid: &str) -> Result<VaultHandle, VaultScardError> {
        let normalized = vault_guid.trim().to_ascii_lowercase();
        if normalized.is_empty() {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_PARAMETER,
                "vault GUID cannot be empty",
            ));
        }
        self.vaults.entry(normalized.clone()).or_default();
        let handle = VaultHandle(self.alloc_id());
        self.open_vaults.insert(handle, normalized);
        Ok(handle)
    }

    pub fn vault_close_vault(&mut self, handle: VaultHandle) -> Result<(), VaultScardError> {
        self.open_vaults
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid vault handle"))
    }

    /// `vaultcli.dll!VaultAddItem`.
    pub fn vault_add_item(
        &mut self,
        handle: VaultHandle,
        mut item: VaultItem,
    ) -> Result<(), VaultScardError> {
        let guid = self
            .open_vaults
            .get(&handle)
            .cloned()
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid vault handle"))?;
        item.last_written_unix = self.current_unix_time;
        let list = self.vaults.entry(guid).or_default();
        if let Some(existing) = list.iter_mut().find(|i| {
            i.schema_id == item.schema_id
                && i.resource == item.resource
                && i.identity == item.identity
        }) {
            *existing = item;
        } else {
            list.push(item);
        }
        Ok(())
    }

    /// `vaultcli.dll!VaultGetItem`.
    pub fn vault_get_item(
        &self,
        handle: VaultHandle,
        schema_id: &str,
        resource: &str,
        identity: &str,
    ) -> Result<Option<VaultItem>, VaultScardError> {
        let guid = self
            .open_vaults
            .get(&handle)
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid vault handle"))?;
        let found = self.vaults.get(guid).and_then(|items| {
            items
                .iter()
                .find(|i| {
                    i.schema_id == schema_id && i.resource == resource && i.identity == identity
                })
                .cloned()
        });
        Ok(found)
    }

    /// `vaultcli.dll!VaultEnumerateItems`.
    pub fn vault_enumerate_items(
        &self,
        handle: VaultHandle,
    ) -> Result<Vec<VaultItem>, VaultScardError> {
        let guid = self
            .open_vaults
            .get(&handle)
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid vault handle"))?;
        Ok(self.vaults.get(guid).cloned().unwrap_or_default())
    }

    /// `vaultcli.dll!VaultRemoveItem`.
    pub fn vault_remove_item(
        &mut self,
        handle: VaultHandle,
        schema_id: &str,
        resource: &str,
        identity: &str,
    ) -> Result<bool, VaultScardError> {
        let guid = self
            .open_vaults
            .get(&handle)
            .cloned()
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid vault handle"))?;
        let Some(items) = self.vaults.get_mut(&guid) else {
            return Ok(false);
        };
        let before = items.len();
        items.retain(|i| {
            !(i.schema_id == schema_id && i.resource == resource && i.identity == identity)
        });
        Ok(items.len() != before)
    }

    // -----------------------------------------------------------------------
    // `credui.dll`
    // -----------------------------------------------------------------------

    /// Queue a scripted user response for headless `CredUIPromptForWindowsCredentialsW`.
    pub fn queue_credui_response(&mut self, response: ScriptedCredResponse) {
        self.credui_queue.push_back(response);
    }

    /// `credui.dll!CredPackAuthenticationBufferW`.
    pub fn cred_pack_authentication_buffer_w(username: &str, password: &str) -> Vec<u8> {
        let u = username.as_bytes();
        let p = password.as_bytes();
        let mut out = Vec::with_capacity(4 + 4 + u.len() + 4 + p.len());
        out.extend_from_slice(b"CRAB");
        out.extend_from_slice(&(u.len() as u32).to_le_bytes());
        out.extend_from_slice(u);
        out.extend_from_slice(&(p.len() as u32).to_le_bytes());
        out.extend_from_slice(p);
        out
    }

    /// `credui.dll!CredUnPackAuthenticationBufferW`.
    pub fn cred_unpack_authentication_buffer_w(
        buf: &[u8],
    ) -> Result<(String, String), VaultScardError> {
        if buf.len() < 12 || &buf[0..4] != b"CRAB" {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_PARAMETER,
                "invalid packed authentication buffer",
            ));
        }
        let u_len = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
        if 8 + u_len + 4 > buf.len() {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_PARAMETER,
                "truncated username in auth buffer",
            ));
        }
        let username = String::from_utf8_lossy(&buf[8..8 + u_len]).into_owned();
        let p_off = 8 + u_len;
        let p_len = u32::from_le_bytes([buf[p_off], buf[p_off + 1], buf[p_off + 2], buf[p_off + 3]])
            as usize;
        if p_off + 4 + p_len != buf.len() {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_PARAMETER,
                "truncated password in auth buffer",
            ));
        }
        let password = String::from_utf8_lossy(&buf[p_off + 4..p_off + 4 + p_len]).into_owned();
        Ok((username, password))
    }

    /// `credui.dll!CredUIParseUserNameW` (`DOMAIN\user` or `user@domain`).
    pub fn credui_parse_user_name_w(full_user: &str) -> (String, String) {
        if let Some((domain, user)) = full_user.split_once('\\') {
            (domain.to_string(), user.to_string())
        } else if let Some((user, domain)) = full_user.split_once('@') {
            (domain.to_string(), user.to_string())
        } else {
            (String::new(), full_user.to_string())
        }
    }

    /// `credui.dll!CredUIPromptForWindowsCredentialsW`.
    pub fn credui_prompt_for_windows_credentials_w(
        &mut self,
        _ui_info: &CredUiInfo,
        _auth_error: u32,
        auth_package: u32,
        in_auth_buffer: Option<&[u8]>,
        _flags: u32,
    ) -> Result<CredUiPromptResult, VaultScardError> {
        if let Some(resp) = self.credui_queue.pop_front() {
            if resp.cancelled {
                return Err(VaultScardError::new(
                    ERROR_CANCELLED,
                    "user cancelled credential prompt",
                ));
            }
            let packed = Self::cred_pack_authentication_buffer_w(&resp.username, &resp.password);
            return Ok(CredUiPromptResult {
                auth_package,
                out_auth_buffer: packed,
                save_checked: resp.save_checked,
            });
        }
        if let Some(existing) = in_auth_buffer {
            return Ok(CredUiPromptResult {
                auth_package,
                out_auth_buffer: existing.to_vec(),
                save_checked: false,
            });
        }
        Err(VaultScardError::new(
            ERROR_CANCELLED,
            "no scripted credential response queued",
        ))
    }

    // -----------------------------------------------------------------------
    // `winscard.dll` (PC/SC Smart Card Resource Manager & APDU Router)
    // -----------------------------------------------------------------------

    /// `winscard.dll!SCardEstablishContext`.
    pub fn scard_establish_context(&mut self, scope: u32) -> Result<SCardContext, VaultScardError> {
        if scope != SCARD_SCOPE_USER && scope != SCARD_SCOPE_SYSTEM {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_PARAMETER,
                "invalid SCard scope",
            ));
        }
        let ctx = SCardContext(self.alloc_id());
        self.scard_contexts.insert(ctx, scope);
        Ok(ctx)
    }

    /// `winscard.dll!SCardReleaseContext`.
    pub fn scard_release_context(&mut self, ctx: SCardContext) -> Result<(), VaultScardError> {
        self.scard_contexts
            .remove(&ctx)
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid SCard context"))?;
        self.scard_connections.retain(|_, c| c.context != ctx);
        Ok(())
    }

    pub fn scard_register_reader(&mut self, card: VirtualSmartCard) {
        self.scard_readers.insert(card.reader_name.clone(), card);
    }

    pub fn scard_reader_mut(&mut self, reader_name: &str) -> Option<&mut VirtualSmartCard> {
        self.scard_readers.get_mut(reader_name)
    }

    /// `winscard.dll!SCardListReadersW`.
    pub fn scard_list_readers_w(&self, ctx: SCardContext) -> Result<Vec<String>, VaultScardError> {
        if !self.scard_contexts.contains_key(&ctx) {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_HANDLE,
                "invalid SCard context",
            ));
        }
        if self.scard_readers.is_empty() {
            return Err(VaultScardError::new(
                SCARD_E_NO_READERS_AVAILABLE,
                "no smart card readers available",
            ));
        }
        Ok(self.scard_readers.keys().cloned().collect())
    }

    /// `winscard.dll!SCardConnectW`.
    pub fn scard_connect_w(
        &mut self,
        ctx: SCardContext,
        reader_name: &str,
        share_mode: u32,
        preferred_protocols: u32,
    ) -> Result<(SCardHandle, u32), VaultScardError> {
        if !self.scard_contexts.contains_key(&ctx) {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_HANDLE,
                "invalid SCard context",
            ));
        }
        if !matches!(
            share_mode,
            SCARD_SHARE_EXCLUSIVE | SCARD_SHARE_SHARED | SCARD_SHARE_DIRECT
        ) {
            return Err(VaultScardError::new(
                SCARD_E_INVALID_PARAMETER,
                "invalid SCard share mode",
            ));
        }
        let reader = self.scard_readers.get(reader_name).ok_or_else(|| {
            VaultScardError::new(
                SCARD_E_UNKNOWN_READER,
                format!("unknown smart card reader '{}'", reader_name),
            )
        })?;
        if !reader.card_present {
            return Err(VaultScardError::new(
                SCARD_W_REMOVED_CARD,
                "no smart card inserted in reader",
            ));
        }
        let active_protocol = if (preferred_protocols & SCARD_PROTOCOL_T1) != 0 {
            SCARD_PROTOCOL_T1
        } else if (preferred_protocols & SCARD_PROTOCOL_T0) != 0 {
            SCARD_PROTOCOL_T0
        } else {
            SCARD_PROTOCOL_T1
        };

        let handle = SCardHandle(self.alloc_id());
        self.scard_connections.insert(
            handle,
            SCardConnection {
                context: ctx,
                reader_name: reader_name.to_string(),
                active_protocol,
            },
        );
        Ok((handle, active_protocol))
    }

    /// `winscard.dll!SCardDisconnect`.
    pub fn scard_disconnect(&mut self, handle: SCardHandle) -> Result<(), VaultScardError> {
        self.scard_connections
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid SCard handle"))
    }

    /// `winscard.dll!SCardTransmit` (routes ISO 7816-4 APDUs to the connected smart card).
    pub fn scard_transmit(
        &mut self,
        handle: SCardHandle,
        apdu: &[u8],
    ) -> Result<ApduResponse, VaultScardError> {
        let conn = self
            .scard_connections
            .get(&handle)
            .cloned()
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid SCard handle"))?;
        let reader = self.scard_readers.get_mut(&conn.reader_name).ok_or_else(|| {
            VaultScardError::new(SCARD_E_UNKNOWN_READER, "reader no longer present")
        })?;
        if !reader.card_present {
            return Err(VaultScardError::new(
                SCARD_W_REMOVED_CARD,
                "smart card removed",
            ));
        }
        let _ = conn.active_protocol;
        Ok(reader.process_apdu(apdu))
    }

    /// `winscard.dll!SCardStatusW` returning `(reader_name, state_flags, atr)`.
    pub fn scard_status_w(
        &self,
        handle: SCardHandle,
    ) -> Result<(String, u32, Vec<u8>), VaultScardError> {
        let conn = self
            .scard_connections
            .get(&handle)
            .ok_or_else(|| VaultScardError::new(SCARD_E_INVALID_HANDLE, "invalid SCard handle"))?;
        let reader = self.scard_readers.get(&conn.reader_name).ok_or_else(|| {
            VaultScardError::new(SCARD_E_UNKNOWN_READER, "reader no longer present")
        })?;
        let state = if reader.card_present {
            SCARD_STATE_PRESENT
        } else {
            SCARD_STATE_EMPTY
        };
        Ok((reader.reader_name.clone(), state, reader.atr.clone()))
    }
}
