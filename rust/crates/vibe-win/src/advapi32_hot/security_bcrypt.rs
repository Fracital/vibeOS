//! Zero-dependency `#![forbid(unsafe_code)]` Win32 Security, Token, DACL,
//! Event Log (`advapi32.dll` / `sechost.dll`), and CNG (`bcrypt.dll`) hot paths.

#![allow(non_snake_case)]

use std::collections::BTreeMap;

// Win32 error codes used by Security and Event Log APIs.
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_NO_TOKEN: u32 = 1008;
pub const ERROR_NOT_ALL_ASSIGNED: u32 = 1300;
pub const ERROR_INVALID_SID: u32 = 1337;
pub const ERROR_NO_SUCH_PRIVILEGE: u32 = 1313;

// NTSTATUS codes used by bcrypt.dll.
pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_INVALID_HANDLE: u32 = 0xC000_0008;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_BUFFER_TOO_SMALL: u32 = 0xC000_0023;
pub const STATUS_NOT_SUPPORTED: u32 = 0xC000_00BB;
pub const STATUS_NOT_FOUND: u32 = 0xC000_0225;
pub const STATUS_AUTH_TAG_MISMATCH: u32 = 0xC000_A002;

// Token access rights.
pub const TOKEN_ASSIGN_PRIMARY: u32 = 0x0001;
pub const TOKEN_DUPLICATE: u32 = 0x0002;
pub const TOKEN_IMPERSONATE: u32 = 0x0004;
pub const TOKEN_QUERY: u32 = 0x0008;
pub const TOKEN_QUERY_SOURCE: u32 = 0x0010;
pub const TOKEN_ADJUST_PRIVILEGES: u32 = 0x0020;
pub const TOKEN_ADJUST_GROUPS: u32 = 0x0040;
pub const TOKEN_ADJUST_DEFAULT: u32 = 0x0080;
pub const TOKEN_ADJUST_SESSIONID: u32 = 0x0100;
pub const TOKEN_ALL_ACCESS: u32 = 0x000F_01FF;
pub const MAXIMUM_ALLOWED: u32 = 0x0200_0000;

// Generic access rights for AccessCheck mapping.
pub const GENERIC_READ: u32 = 0x8000_0000;
pub const GENERIC_WRITE: u32 = 0x4000_0000;
pub const GENERIC_EXECUTE: u32 = 0x2000_0000;
pub const GENERIC_ALL: u32 = 0x1000_0000;

// Token group attributes.
pub const SE_GROUP_MANDATORY: u32 = 0x0000_0001;
pub const SE_GROUP_ENABLED_BY_DEFAULT: u32 = 0x0000_0002;
pub const SE_GROUP_ENABLED: u32 = 0x0000_0004;
pub const SE_GROUP_OWNER: u32 = 0x0000_0008;
pub const SE_GROUP_USE_FOR_DENY_ONLY: u32 = 0x0000_0010;
pub const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
pub const SE_GROUP_INTEGRITY_ENABLED: u32 = 0x0000_0040;

// Privilege attributes.
pub const SE_PRIVILEGE_ENABLED_BY_DEFAULT: u32 = 0x0000_0001;
pub const SE_PRIVILEGE_ENABLED: u32 = 0x0000_0002;
pub const SE_PRIVILEGE_REMOVED: u32 = 0x0000_0004;

// Well-known privilege LUIDs (low_part).
pub const SE_TCB_PRIVILEGE: u32 = 7;
pub const SE_SECURITY_PRIVILEGE: u32 = 8;
pub const SE_BACKUP_PRIVILEGE: u32 = 17;
pub const SE_RESTORE_PRIVILEGE: u32 = 18;
pub const SE_SHUTDOWN_PRIVILEGE: u32 = 19;
pub const SE_DEBUG_PRIVILEGE: u32 = 20;
pub const SE_CHANGE_NOTIFY_PRIVILEGE: u32 = 23;
pub const SE_IMPERSONATE_PRIVILEGE: u32 = 29;

// ACE types.
pub const ACCESS_ALLOWED_ACE_TYPE: u8 = 0x00;
pub const ACCESS_DENIED_ACE_TYPE: u8 = 0x01;

// Event Log types.
pub const EVENTLOG_SUCCESS: u16 = 0x0000;
pub const EVENTLOG_ERROR_TYPE: u16 = 0x0001;
pub const EVENTLOG_WARNING_TYPE: u16 = 0x0002;
pub const EVENTLOG_INFORMATION_TYPE: u16 = 0x0004;
pub const EVENTLOG_AUDIT_SUCCESS: u16 = 0x0008;
pub const EVENTLOG_AUDIT_FAILURE: u16 = 0x0010;

// BCrypt algorithm names.
pub const BCRYPT_RNG_ALGORITHM: &str = "RNG";
pub const BCRYPT_SHA256_ALGORITHM: &str = "SHA256";
pub const BCRYPT_SHA1_ALGORITHM: &str = "SHA1";
pub const BCRYPT_MD5_ALGORITHM: &str = "MD5";
pub const BCRYPT_AES_ALGORITHM: &str = "AES";

// BCrypt properties and chaining modes.
pub const BCRYPT_CHAINING_MODE: &str = "ChainingMode";
pub const BCRYPT_CHAIN_MODE_CBC: &str = "ChainingModeCBC";
pub const BCRYPT_CHAIN_MODE_CTR: &str = "ChainingModeCTR";
pub const BCRYPT_CHAIN_MODE_GCM: &str = "ChainingModeGCM";
pub const BCRYPT_CHAIN_MODE_ECB: &str = "ChainingModeECB";

// BCrypt flags.
pub const BCRYPT_BLOCK_PADDING: u32 = 0x0000_0001;
pub const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
pub const BCRYPT_ALG_HANDLE_HMAC_FLAG: u32 = 0x0000_0008;

/// Token handle.
pub type TokenHandle = u64;
/// Event log handle.
pub type EventLogHandle = u64;
/// BCrypt algorithm provider handle.
pub type BcryptAlgHandle = u64;
/// BCrypt hash handle.
pub type BcryptHashHandle = u64;
/// BCrypt symmetric key handle.
pub type BcryptKeyHandle = u64;

// ============================================================================
// SIDs
// ============================================================================

/// Windows Security Identifier (`SID`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Sid {
    pub revision: u8,
    pub identifier_authority: [u8; 6],
    pub sub_authorities: Vec<u32>,
}

impl Sid {
    /// Creates a new SID with revision 1.
    pub fn new(authority: u64, sub_authorities: Vec<u32>) -> Self {
        let be = authority.to_be_bytes();
        Self {
            revision: 1,
            identifier_authority: [be[2], be[3], be[4], be[5], be[6], be[7]],
            sub_authorities,
        }
    }

    /// Returns the 48-bit identifier authority as a `u64`.
    pub fn authority_u64(&self) -> u64 {
        let mut be = [0u8; 8];
        be[2..8].copy_from_slice(&self.identifier_authority);
        u64::from_be_bytes(be)
    }

    /// Well-known `NT AUTHORITY\SYSTEM` (`S-1-5-18`).
    pub fn local_system() -> Self {
        Self::new(5, vec![18])
    }

    /// Well-known `BUILTIN\Administrators` (`S-1-5-32-544`).
    pub fn administrators() -> Self {
        Self::new(5, vec![32, 544])
    }

    /// Well-known `BUILTIN\Users` (`S-1-5-32-545`).
    pub fn users() -> Self {
        Self::new(5, vec![32, 545])
    }

    /// Well-known `Everyone` / World (`S-1-1-0`).
    pub fn everyone() -> Self {
        Self::new(1, vec![0])
    }

    /// Mandatory Integrity Level SID (`S-1-16-<rid>`).
    pub fn integrity_level(rid: u32) -> Self {
        Self::new(16, vec![rid])
    }

    pub fn low_integrity() -> Self {
        Self::integrity_level(0x1000)
    }

    pub fn medium_integrity() -> Self {
        Self::integrity_level(0x2000)
    }

    pub fn high_integrity() -> Self {
        Self::integrity_level(0x3000)
    }

    pub fn system_integrity() -> Self {
        Self::integrity_level(0x4000)
    }

    /// Serializes to the canonical Windows binary SID wire format.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + self.sub_authorities.len() * 4);
        out.push(self.revision);
        out.push(self.sub_authorities.len() as u8);
        out.extend_from_slice(&self.identifier_authority);
        for &sub in &self.sub_authorities {
            out.extend_from_slice(&sub.to_le_bytes());
        }
        out
    }

    /// Parses a canonical Windows binary SID.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, u32> {
        if bytes.len() < 8 {
            return Err(ERROR_INVALID_SID);
        }
        let revision = bytes[0];
        let count = bytes[1] as usize;
        if revision != 1 || count > 15 || bytes.len() < 8 + count * 4 {
            return Err(ERROR_INVALID_SID);
        }
        let mut identifier_authority = [0u8; 6];
        identifier_authority.copy_from_slice(&bytes[2..8]);
        let mut sub_authorities = Vec::with_capacity(count);
        for i in 0..count {
            let off = 8 + i * 4;
            sub_authorities.push(u32::from_le_bytes([
                bytes[off],
                bytes[off + 1],
                bytes[off + 2],
                bytes[off + 3],
            ]));
        }
        Ok(Self {
            revision,
            identifier_authority,
            sub_authorities,
        })
    }
}

/// `ConvertSidToStringSidW`: formats a `Sid` as `S-1-<auth>-<sub0>-...`.
pub fn ConvertSidToStringSidW(sid: &Sid) -> String {
    let auth = sid.authority_u64();
    let mut out = if auth >= (1u64 << 32) {
        format!("S-{}-0x{:x}", sid.revision, auth)
    } else {
        format!("S-{}-{}", sid.revision, auth)
    };
    for &sub in &sid.sub_authorities {
        out.push('-');
        out.push_str(&sub.to_string());
    }
    out
}

/// `ConvertStringSidToSidW`: parses a string SID (`S-1-...`).
pub fn ConvertStringSidToSidW(s: &str) -> Result<Sid, u32> {
    let mut parts = s.split('-');
    let prefix = parts.next().ok_or(ERROR_INVALID_SID)?;
    if !prefix.eq_ignore_ascii_case("S") {
        return Err(ERROR_INVALID_SID);
    }
    let rev_str = parts.next().ok_or(ERROR_INVALID_SID)?;
    let revision: u8 = rev_str.parse().map_err(|_| ERROR_INVALID_SID)?;
    if revision != 1 {
        return Err(ERROR_INVALID_SID);
    }
    let auth_str = parts.next().ok_or(ERROR_INVALID_SID)?;
    let auth: u64 = if let Some(hex) = auth_str
        .strip_prefix("0x")
        .or_else(|| auth_str.strip_prefix("0X"))
    {
        u64::from_str_radix(hex, 16).map_err(|_| ERROR_INVALID_SID)?
    } else {
        auth_str.parse().map_err(|_| ERROR_INVALID_SID)?
    };
    if auth >= (1u64 << 48) {
        return Err(ERROR_INVALID_SID);
    }
    let mut subs = Vec::new();
    for p in parts {
        let sub: u32 = p.parse().map_err(|_| ERROR_INVALID_SID)?;
        subs.push(sub);
    }
    if subs.len() > 15 {
        return Err(ERROR_INVALID_SID);
    }
    Ok(Sid::new(auth, subs))
}

// ============================================================================
// Tokens, Privileges, DACL, AccessCheck, Event Log
// ============================================================================

/// Locally Unique Identifier (`LUID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Luid {
    pub low_part: u32,
    pub high_part: i32,
}

impl Luid {
    pub const fn new(low_part: u32, high_part: i32) -> Self {
        Self {
            low_part,
            high_part,
        }
    }
}

/// `LUID_AND_ATTRIBUTES`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LuidAndAttributes {
    pub luid: Luid,
    pub attributes: u32,
}

/// `SID_AND_ATTRIBUTES`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SidAndAttributes {
    pub sid: Sid,
    pub attributes: u32,
}

/// `TOKEN_TYPE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenType {
    TokenPrimary = 1,
    TokenImpersonation = 2,
}

/// `SECURITY_IMPERSONATION_LEVEL`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SecurityImpersonationLevel {
    SecurityAnonymous = 0,
    SecurityIdentification = 1,
    SecurityImpersonation = 2,
    SecurityDelegation = 3,
}

/// `TOKEN_INFORMATION_CLASS` subset for `GetTokenInformation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenInformationClass {
    TokenUser,
    TokenGroups,
    TokenPrivileges,
    TokenElevation,
    TokenIntegrityLevel,
}

/// `TOKEN_ELEVATION`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TokenElevation {
    pub token_is_elevated: bool,
}

/// Value returned by `GetTokenInformation`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenInformation {
    TokenUser(SidAndAttributes),
    TokenGroups(Vec<SidAndAttributes>),
    TokenPrivileges(Vec<LuidAndAttributes>),
    TokenElevation(TokenElevation),
    TokenIntegrityLevel(SidAndAttributes),
}

/// Full security token state.
#[derive(Debug, Clone)]
pub struct SecurityToken {
    pub user: SidAndAttributes,
    pub groups: Vec<SidAndAttributes>,
    pub privileges: Vec<LuidAndAttributes>,
    pub elevated: bool,
    pub integrity_level: SidAndAttributes,
    pub token_type: TokenType,
    pub impersonation_level: SecurityImpersonationLevel,
    pub granted_access: u32,
}

impl SecurityToken {
    /// Creates an elevated `NT AUTHORITY\SYSTEM` primary token.
    pub fn system_token() -> Self {
        Self {
            user: SidAndAttributes {
                sid: Sid::local_system(),
                attributes: 0,
            },
            groups: vec![
                SidAndAttributes {
                    sid: Sid::administrators(),
                    attributes: SE_GROUP_MANDATORY
                        | SE_GROUP_ENABLED_BY_DEFAULT
                        | SE_GROUP_ENABLED
                        | SE_GROUP_OWNER,
                },
                SidAndAttributes {
                    sid: Sid::everyone(),
                    attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
                },
            ],
            privileges: vec![
                LuidAndAttributes {
                    luid: Luid::new(SE_DEBUG_PRIVILEGE, 0),
                    attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
                },
                LuidAndAttributes {
                    luid: Luid::new(SE_TCB_PRIVILEGE, 0),
                    attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
                },
                LuidAndAttributes {
                    luid: Luid::new(SE_BACKUP_PRIVILEGE, 0),
                    attributes: 0,
                },
                LuidAndAttributes {
                    luid: Luid::new(SE_RESTORE_PRIVILEGE, 0),
                    attributes: 0,
                },
                LuidAndAttributes {
                    luid: Luid::new(SE_IMPERSONATE_PRIVILEGE, 0),
                    attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
                },
            ],
            elevated: true,
            integrity_level: SidAndAttributes {
                sid: Sid::system_integrity(),
                attributes: SE_GROUP_INTEGRITY | SE_GROUP_INTEGRITY_ENABLED,
            },
            token_type: TokenType::TokenPrimary,
            impersonation_level: SecurityImpersonationLevel::SecurityImpersonation,
            granted_access: TOKEN_ALL_ACCESS,
        }
    }

    /// Creates a standard non-elevated interactive user token.
    pub fn standard_user_token(user_sid: Sid) -> Self {
        Self {
            user: SidAndAttributes {
                sid: user_sid,
                attributes: 0,
            },
            groups: vec![
                SidAndAttributes {
                    sid: Sid::users(),
                    attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
                },
                SidAndAttributes {
                    sid: Sid::everyone(),
                    attributes: SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED,
                },
            ],
            privileges: vec![
                LuidAndAttributes {
                    luid: Luid::new(SE_CHANGE_NOTIFY_PRIVILEGE, 0),
                    attributes: SE_PRIVILEGE_ENABLED_BY_DEFAULT | SE_PRIVILEGE_ENABLED,
                },
                LuidAndAttributes {
                    luid: Luid::new(SE_SHUTDOWN_PRIVILEGE, 0),
                    attributes: 0,
                },
            ],
            elevated: false,
            integrity_level: SidAndAttributes {
                sid: Sid::medium_integrity(),
                attributes: SE_GROUP_INTEGRITY | SE_GROUP_INTEGRITY_ENABLED,
            },
            token_type: TokenType::TokenPrimary,
            impersonation_level: SecurityImpersonationLevel::SecurityImpersonation,
            granted_access: TOKEN_ALL_ACCESS,
        }
    }
}

/// Access Control Entry (`ACCESS_ALLOWED_ACE` / `ACCESS_DENIED_ACE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ace {
    pub ace_type: u8,
    pub flags: u8,
    pub access_mask: u32,
    pub sid: Sid,
}

impl Ace {
    pub fn access_allowed(sid: Sid, access_mask: u32) -> Self {
        Self {
            ace_type: ACCESS_ALLOWED_ACE_TYPE,
            flags: 0,
            access_mask,
            sid,
        }
    }

    pub fn access_denied(sid: Sid, access_mask: u32) -> Self {
        Self {
            ace_type: ACCESS_DENIED_ACE_TYPE,
            flags: 0,
            access_mask,
            sid,
        }
    }
}

/// Discretionary Access Control List (`DACL`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Acl {
    pub aces: Vec<Ace>,
}

impl Acl {
    pub fn new(aces: Vec<Ace>) -> Self {
        Self { aces }
    }
}

/// `SECURITY_DESCRIPTOR` with optional owner, group, and DACL.
/// `dacl: None` represents a NULL DACL (grants all access);
/// `dacl: Some(empty)` represents an empty DACL (denies all access).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SecurityDescriptor {
    pub owner: Option<Sid>,
    pub group: Option<Sid>,
    pub dacl: Option<Acl>,
}

/// `GENERIC_MAPPING` for mapping `GENERIC_*` bits to object-specific rights.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GenericMapping {
    pub generic_read: u32,
    pub generic_write: u32,
    pub generic_execute: u32,
    pub generic_all: u32,
}

impl GenericMapping {
    pub fn map_access(&self, mut mask: u32) -> u32 {
        if (mask & GENERIC_READ) != 0 {
            mask &= !GENERIC_READ;
            mask |= self.generic_read;
        }
        if (mask & GENERIC_WRITE) != 0 {
            mask &= !GENERIC_WRITE;
            mask |= self.generic_write;
        }
        if (mask & GENERIC_EXECUTE) != 0 {
            mask &= !GENERIC_EXECUTE;
            mask |= self.generic_execute;
        }
        if (mask & GENERIC_ALL) != 0 {
            mask &= !GENERIC_ALL;
            mask |= self.generic_all;
        }
        mask
    }
}

/// Output of `AccessCheck`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccessCheckResult {
    pub granted_access: u32,
    pub access_status: bool,
}

/// Captured Windows Event Log entry written via `ReportEventW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventLogRecord {
    pub record_number: u64,
    pub unc_server: Option<String>,
    pub source_name: String,
    pub event_type: u16,
    pub category: u16,
    pub event_id: u32,
    pub user_sid: Option<Sid>,
    pub strings: Vec<String>,
    pub raw_data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct EventSourceRegistration {
    unc_server: Option<String>,
    source_name: String,
}

/// Unified security token table, `AccessCheck` evaluator, and Event Log store.
#[derive(Debug, Clone)]
pub struct SecurityStore {
    process_tokens: BTreeMap<u32, SecurityToken>,
    thread_tokens: BTreeMap<u32, SecurityToken>,
    open_tokens: BTreeMap<TokenHandle, SecurityToken>,
    event_sources: BTreeMap<EventLogHandle, EventSourceRegistration>,
    event_records: Vec<EventLogRecord>,
    next_token_handle: TokenHandle,
    next_event_handle: EventLogHandle,
    next_record_number: u64,
}

impl Default for SecurityStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SecurityStore {
    pub fn new() -> Self {
        let mut process_tokens = BTreeMap::new();
        process_tokens.insert(4, SecurityToken::system_token());
        Self {
            process_tokens,
            thread_tokens: BTreeMap::new(),
            open_tokens: BTreeMap::new(),
            event_sources: BTreeMap::new(),
            event_records: Vec::new(),
            next_token_handle: 0x0000_0400,
            next_event_handle: 0x0000_0800,
            next_record_number: 1,
        }
    }

    /// Assigns the primary token for a process ID.
    pub fn set_process_token(&mut self, pid: u32, token: SecurityToken) {
        self.process_tokens.insert(pid, token);
    }

    /// Assigns (or clears) the impersonation token for a thread ID.
    pub fn set_thread_token(&mut self, tid: u32, token: Option<SecurityToken>) {
        match token {
            Some(t) => {
                self.thread_tokens.insert(tid, t);
            }
            None => {
                self.thread_tokens.remove(&tid);
            }
        }
    }

    fn alloc_token_handle(&mut self, token: SecurityToken) -> TokenHandle {
        let h = self.next_token_handle;
        self.next_token_handle = self.next_token_handle.wrapping_add(4);
        self.open_tokens.insert(h, token);
        h
    }

    /// `OpenProcessToken`: opens a handle to the primary token of `process_id`.
    pub fn OpenProcessToken(
        &mut self,
        process_id: u32,
        desired_access: u32,
    ) -> Result<TokenHandle, u32> {
        let mut token = self
            .process_tokens
            .get(&process_id)
            .cloned()
            .ok_or(ERROR_INVALID_HANDLE)?;
        token.granted_access = if desired_access == MAXIMUM_ALLOWED || desired_access == 0 {
            TOKEN_ALL_ACCESS
        } else {
            desired_access
        };
        Ok(self.alloc_token_handle(token))
    }

    /// `OpenThreadToken`: opens a handle to the impersonation token of `thread_id`.
    pub fn OpenThreadToken(
        &mut self,
        thread_id: u32,
        desired_access: u32,
        _open_as_self: bool,
    ) -> Result<TokenHandle, u32> {
        let mut token = self
            .thread_tokens
            .get(&thread_id)
            .cloned()
            .ok_or(ERROR_NO_TOKEN)?;
        token.granted_access = if desired_access == MAXIMUM_ALLOWED || desired_access == 0 {
            TOKEN_ALL_ACCESS
        } else {
            desired_access
        };
        Ok(self.alloc_token_handle(token))
    }

    /// `DuplicateTokenEx`: duplicates an existing token as primary or impersonation.
    pub fn DuplicateTokenEx(
        &mut self,
        existing_token: TokenHandle,
        desired_access: u32,
        impersonation_level: SecurityImpersonationLevel,
        token_type: TokenType,
    ) -> Result<TokenHandle, u32> {
        let src = self
            .open_tokens
            .get(&existing_token)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if (src.granted_access & TOKEN_DUPLICATE) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        let mut dup = src.clone();
        dup.token_type = token_type;
        dup.impersonation_level = impersonation_level;
        dup.granted_access = if desired_access == 0 || desired_access == MAXIMUM_ALLOWED {
            src.granted_access
        } else {
            desired_access
        };
        Ok(self.alloc_token_handle(dup))
    }

    /// Closes an open token handle.
    pub fn CloseToken(&mut self, handle: TokenHandle) -> u32 {
        if self.open_tokens.remove(&handle).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    /// `GetTokenInformation`: queries user, groups, privileges, elevation, or integrity level.
    pub fn GetTokenInformation(
        &self,
        token_handle: TokenHandle,
        info_class: TokenInformationClass,
    ) -> Result<TokenInformation, u32> {
        let token = self
            .open_tokens
            .get(&token_handle)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if (token.granted_access & TOKEN_QUERY) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        Ok(match info_class {
            TokenInformationClass::TokenUser => TokenInformation::TokenUser(token.user.clone()),
            TokenInformationClass::TokenGroups => {
                TokenInformation::TokenGroups(token.groups.clone())
            }
            TokenInformationClass::TokenPrivileges => {
                TokenInformation::TokenPrivileges(token.privileges.clone())
            }
            TokenInformationClass::TokenElevation => {
                TokenInformation::TokenElevation(TokenElevation {
                    token_is_elevated: token.elevated,
                })
            }
            TokenInformationClass::TokenIntegrityLevel => {
                TokenInformation::TokenIntegrityLevel(token.integrity_level.clone())
            }
        })
    }

    /// `CheckTokenMembership`: returns true if `sid_to_check` matches the token user
    /// or an enabled (non-deny-only) group SID in the token.
    pub fn CheckTokenMembership(
        &self,
        token_handle: TokenHandle,
        sid_to_check: &Sid,
    ) -> Result<bool, u32> {
        let token = self
            .open_tokens
            .get(&token_handle)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if (token.granted_access & TOKEN_QUERY) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        if &token.user.sid == sid_to_check {
            return Ok(true);
        }
        for grp in &token.groups {
            let enabled = (grp.attributes & SE_GROUP_ENABLED) != 0;
            let deny_only = (grp.attributes & SE_GROUP_USE_FOR_DENY_ONLY) != 0;
            if enabled && !deny_only && &grp.sid == sid_to_check {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// `AdjustTokenPrivileges`: enables, disables, or removes privileges on a token.
    /// Returns `(previous_state, status)` where `status` is `ERROR_SUCCESS` or
    /// `ERROR_NOT_ALL_ASSIGNED` if any requested privilege was absent from the token.
    pub fn AdjustTokenPrivileges(
        &mut self,
        token_handle: TokenHandle,
        disable_all_privileges: bool,
        new_state: &[LuidAndAttributes],
    ) -> Result<(Vec<LuidAndAttributes>, u32), u32> {
        let token = self
            .open_tokens
            .get_mut(&token_handle)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if (token.granted_access & TOKEN_ADJUST_PRIVILEGES) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }

        let mut previous = Vec::new();
        if disable_all_privileges {
            for priv_entry in &mut token.privileges {
                previous.push(*priv_entry);
                priv_entry.attributes &= !SE_PRIVILEGE_ENABLED;
            }
            return Ok((previous, ERROR_SUCCESS));
        }

        let mut all_assigned = true;
        let mut to_remove = Vec::new();
        for req in new_state {
            if let Some((idx, entry)) = token
                .privileges
                .iter_mut()
                .enumerate()
                .find(|(_, p)| p.luid == req.luid)
            {
                previous.push(*entry);
                if (req.attributes & SE_PRIVILEGE_REMOVED) != 0 {
                    to_remove.push(idx);
                } else if (req.attributes & SE_PRIVILEGE_ENABLED) != 0 {
                    entry.attributes |= SE_PRIVILEGE_ENABLED;
                } else {
                    entry.attributes &= !SE_PRIVILEGE_ENABLED;
                }
            } else {
                all_assigned = false;
            }
        }
        to_remove.sort_unstable();
        to_remove.dedup();
        for idx in to_remove.into_iter().rev() {
            token.privileges.remove(idx);
        }

        let status = if all_assigned {
            ERROR_SUCCESS
        } else {
            ERROR_NOT_ALL_ASSIGNED
        };
        Ok((previous, status))
    }

    /// `AccessCheck`: evaluates `desired_access` against `sd`'s DACL for `client_token`.
    pub fn AccessCheck(
        &self,
        sd: &SecurityDescriptor,
        client_token: TokenHandle,
        desired_access: u32,
        generic_mapping: &GenericMapping,
    ) -> Result<AccessCheckResult, u32> {
        let token = self
            .open_tokens
            .get(&client_token)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if (token.granted_access & TOKEN_QUERY) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }

        let request_max = (desired_access & MAXIMUM_ALLOWED) != 0;
        let mapped_desired = generic_mapping.map_access(desired_access & !MAXIMUM_ALLOWED);

        // NULL DACL grants all requested access.
        let Some(dacl) = &sd.dacl else {
            let granted = if request_max {
                generic_mapping.generic_all | mapped_desired
            } else {
                mapped_desired
            };
            return Ok(AccessCheckResult {
                granted_access: granted,
                access_status: true,
            });
        };

        let token_matches_sid = |sid: &Sid, is_deny_ace: bool| -> bool {
            if &token.user.sid == sid {
                return true;
            }
            for grp in &token.groups {
                let enabled = (grp.attributes & SE_GROUP_ENABLED) != 0;
                let deny_only = (grp.attributes & SE_GROUP_USE_FOR_DENY_ONLY) != 0;
                if &grp.sid == sid && (enabled || (is_deny_ace && deny_only)) {
                    if !is_deny_ace && deny_only {
                        continue;
                    }
                    return true;
                }
            }
            false
        };

        if request_max {
            let mut denied_mask = 0u32;
            let mut allowed_mask = 0u32;
            for ace in &dacl.aces {
                let ace_mask = generic_mapping.map_access(ace.access_mask);
                match ace.ace_type {
                    ACCESS_DENIED_ACE_TYPE if token_matches_sid(&ace.sid, true) => {
                        denied_mask |= ace_mask;
                    }
                    ACCESS_ALLOWED_ACE_TYPE if token_matches_sid(&ace.sid, false) => {
                        allowed_mask |= ace_mask & !denied_mask;
                    }
                    _ => {}
                }
            }
            let granted = allowed_mask;
            let ok = (granted & mapped_desired) == mapped_desired && (granted != 0 || mapped_desired == 0);
            return Ok(AccessCheckResult {
                granted_access: if ok { granted } else { 0 },
                access_status: ok,
            });
        }

        let mut remaining = mapped_desired;
        if remaining == 0 {
            return Ok(AccessCheckResult {
                granted_access: 0,
                access_status: true,
            });
        }

        for ace in &dacl.aces {
            let ace_mask = generic_mapping.map_access(ace.access_mask);
            match ace.ace_type {
                ACCESS_DENIED_ACE_TYPE if token_matches_sid(&ace.sid, true) => {
                    if (ace_mask & remaining) != 0 {
                        return Ok(AccessCheckResult {
                            granted_access: 0,
                            access_status: false,
                        });
                    }
                }
                ACCESS_ALLOWED_ACE_TYPE if token_matches_sid(&ace.sid, false) => {
                    remaining &= !ace_mask;
                    if remaining == 0 {
                        return Ok(AccessCheckResult {
                            granted_access: mapped_desired,
                            access_status: true,
                        });
                    }
                }
                _ => {}
            }
        }

        Ok(AccessCheckResult {
            granted_access: 0,
            access_status: false,
        })
    }

    /// `RegisterEventSourceW`: registers an event log source and returns its handle.
    pub fn RegisterEventSourceW(
        &mut self,
        unc_server_name: Option<&str>,
        source_name: &str,
    ) -> Result<EventLogHandle, u32> {
        if source_name.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let h = self.next_event_handle;
        self.next_event_handle = self.next_event_handle.wrapping_add(4);
        self.event_sources.insert(
            h,
            EventSourceRegistration {
                unc_server: unc_server_name.map(str::to_string),
                source_name: source_name.to_string(),
            },
        );
        Ok(h)
    }

    /// `ReportEventW`: appends an event record for a registered event source handle.
    pub fn ReportEventW(
        &mut self,
        event_log: EventLogHandle,
        event_type: u16,
        category: u16,
        event_id: u32,
        user_sid: Option<&Sid>,
        strings: &[&str],
        raw_data: &[u8],
    ) -> u32 {
        let Some(src) = self.event_sources.get(&event_log) else {
            return ERROR_INVALID_HANDLE;
        };
        let record_number = self.next_record_number;
        self.next_record_number = self.next_record_number.wrapping_add(1);
        self.event_records.push(EventLogRecord {
            record_number,
            unc_server: src.unc_server.clone(),
            source_name: src.source_name.clone(),
            event_type,
            category,
            event_id,
            user_sid: user_sid.cloned(),
            strings: strings.iter().map(|s| (*s).to_string()).collect(),
            raw_data: raw_data.to_vec(),
        });
        ERROR_SUCCESS
    }

    /// `DeregisterEventSource`: closes an event source handle.
    pub fn DeregisterEventSource(&mut self, event_log: EventLogHandle) -> u32 {
        if self.event_sources.remove(&event_log).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    /// Returns all event log records emitted so far.
    pub fn event_records(&self) -> &[EventLogRecord] {
        &self.event_records
    }
}

// ============================================================================
// bcrypt.dll CNG Fast Paths
// ============================================================================

/// xoshiro256++ PRNG seeded from OS entropy (or an explicit seed).
#[derive(Debug, Clone)]
struct Xoshiro256PlusPlus {
    s: [u64; 4],
}

impl Xoshiro256PlusPlus {
    fn from_seed(seed: u64) -> Self {
        let mut z = seed;
        let mut next_sm64 = || -> u64 {
            z = z.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut x = z;
            x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            x ^ (x >> 31)
        };
        let mut s = [next_sm64(), next_sm64(), next_sm64(), next_sm64()];
        if s == [0; 4] {
            s[0] = 1;
        }
        Self { s }
    }

    fn from_os_entropy() -> Self {
        #[cfg(unix)]
        {
            use std::io::Read;
            let mut seed_bytes = [0u8; 32];
            if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
                if f.read_exact(&mut seed_bytes).is_ok() {
                    let mut s = [0u64; 4];
                    for (i, chunk) in seed_bytes.chunks_exact(8).enumerate() {
                        s[i] = u64::from_le_bytes([
                            chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6],
                            chunk[7],
                        ]);
                    }
                    if s != [0; 4] {
                        return Self { s };
                    }
                }
            }
        }
        // Deterministic fallback for targets without OS RNG (such as wasm32-unknown-unknown).
        Self::from_seed(0xD1B5_4A32_D192_ED03)
    }

    fn next_u64(&mut self) -> u64 {
        let result = self.s[0]
            .wrapping_add(self.s[3])
            .rotate_left(23)
            .wrapping_add(self.s[0]);
        let t = self.s[1] << 17;
        self.s[2] ^= self.s[0];
        self.s[3] ^= self.s[1];
        self.s[1] ^= self.s[2];
        self.s[0] ^= self.s[3];
        self.s[2] ^= t;
        self.s[3] = self.s[3].rotate_left(45);
        result
    }

    fn fill_bytes(&mut self, dest: &mut [u8]) {
        let mut chunks = dest.chunks_exact_mut(8);
        for chunk in &mut chunks {
            chunk.copy_from_slice(&self.next_u64().to_le_bytes());
        }
        let rem = chunks.into_remainder();
        if !rem.is_empty() {
            let bytes = self.next_u64().to_le_bytes();
            rem.copy_from_slice(&bytes[..rem.len()]);
        }
    }
}

// ----------------------------------------------------------------------------
// SHA-256 (FIPS 180-4)
// ----------------------------------------------------------------------------

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

#[derive(Debug, Clone)]
struct Sha256State {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bytes: u64,
}

impl Sha256State {
    fn new() -> Self {
        Self {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_bytes: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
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

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        self.h[0] = self.h[0].wrapping_add(a);
        self.h[1] = self.h[1].wrapping_add(b);
        self.h[2] = self.h[2].wrapping_add(c);
        self.h[3] = self.h[3].wrapping_add(d);
        self.h[4] = self.h[4].wrapping_add(e);
        self.h[5] = self.h[5].wrapping_add(f);
        self.h[6] = self.h[6].wrapping_add(g);
        self.h[7] = self.h[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize(mut self) -> [u8; 32] {
        let bit_len = self.total_bytes.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 32];
        for (i, &word) in self.h.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }
}

// ----------------------------------------------------------------------------
// SHA-1 (FIPS 180-4 / RFC 3174)
// ----------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Sha1State {
    h: [u32; 5],
    buf: [u8; 64],
    buf_len: usize,
    total_bytes: u64,
}

impl Sha1State {
    fn new() -> Self {
        Self {
            h: [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0],
            buf: [0u8; 64],
            buf_len: 0,
            total_bytes: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let [mut a, mut b, mut c, mut d, mut e] = self.h;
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

        self.h[0] = self.h[0].wrapping_add(a);
        self.h[1] = self.h[1].wrapping_add(b);
        self.h[2] = self.h[2].wrapping_add(c);
        self.h[3] = self.h[3].wrapping_add(d);
        self.h[4] = self.h[4].wrapping_add(e);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize(mut self) -> [u8; 20] {
        let bit_len = self.total_bytes.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 20];
        for (i, &word) in self.h.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }
}

// ----------------------------------------------------------------------------
// MD5 (RFC 1321)
// ----------------------------------------------------------------------------

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
    14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
    21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

#[derive(Debug, Clone)]
struct Md5State {
    h: [u32; 4],
    buf: [u8; 64],
    buf_len: usize,
    total_bytes: u64,
}

impl Md5State {
    fn new() -> Self {
        Self {
            h: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476],
            buf: [0u8; 64],
            buf_len: 0,
            total_bytes: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }

        let [mut a, mut b, mut c, mut d] = self.h;
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            b = b.wrapping_add(
                a.wrapping_add(f)
                    .wrapping_add(MD5_K[i])
                    .wrapping_add(m[g])
                    .rotate_left(MD5_S[i]),
            );
            a = temp;
        }

        self.h[0] = self.h[0].wrapping_add(a);
        self.h[1] = self.h[1].wrapping_add(b);
        self.h[2] = self.h[2].wrapping_add(c);
        self.h[3] = self.h[3].wrapping_add(d);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize(mut self) -> [u8; 16] {
        let bit_len = self.total_bytes.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_le_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 16];
        for (i, &word) in self.h.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_le_bytes());
        }
        out
    }
}

// ----------------------------------------------------------------------------
// AES-128 & AES-256 (FIPS 197) + CBC / CTR / GCM / ECB + PKCS#7
// ----------------------------------------------------------------------------

const AES_SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const AES_INV_SBOX: [u8; 256] = [
    0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
    0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
    0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
    0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
    0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
    0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
    0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
    0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
    0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
    0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
    0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
    0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
    0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
    0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
    0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
];

const AES_RCON: [u8; 11] = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

#[derive(Debug, Clone)]
struct AesKey {
    round_keys: Vec<[u8; 16]>,
    rounds: usize,
}

impl AesKey {
    fn new(key: &[u8]) -> Result<Self, u32> {
        let (nk, rounds) = match key.len() {
            16 => (4usize, 10usize),
            32 => (8usize, 14usize),
            _ => return Err(STATUS_INVALID_PARAMETER),
        };
        let total_words = 4 * (rounds + 1);
        let mut w = vec![[0u8; 4]; total_words];
        for i in 0..nk {
            w[i].copy_from_slice(&key[i * 4..i * 4 + 4]);
        }
        for i in nk..total_words {
            let mut temp = w[i - 1];
            if i % nk == 0 {
                temp = [
                    AES_SBOX[temp[1] as usize] ^ AES_RCON[i / nk],
                    AES_SBOX[temp[2] as usize],
                    AES_SBOX[temp[3] as usize],
                    AES_SBOX[temp[0] as usize],
                ];
            } else if nk == 8 && i % nk == 4 {
                temp = [
                    AES_SBOX[temp[0] as usize],
                    AES_SBOX[temp[1] as usize],
                    AES_SBOX[temp[2] as usize],
                    AES_SBOX[temp[3] as usize],
                ];
            }
            for j in 0..4 {
                w[i][j] = w[i - nk][j] ^ temp[j];
            }
        }
        let mut round_keys = Vec::with_capacity(rounds + 1);
        for r in 0..=rounds {
            let mut rk = [0u8; 16];
            for c in 0..4 {
                rk[c * 4..c * 4 + 4].copy_from_slice(&w[r * 4 + c]);
            }
            round_keys.push(rk);
        }
        Ok(Self { round_keys, rounds })
    }

    fn encrypt_block(&self, input: &[u8; 16]) -> [u8; 16] {
        let mut s = *input;
        add_round_key(&mut s, &self.round_keys[0]);
        for r in 1..self.rounds {
            sub_bytes(&mut s);
            shift_rows(&mut s);
            mix_columns(&mut s);
            add_round_key(&mut s, &self.round_keys[r]);
        }
        sub_bytes(&mut s);
        shift_rows(&mut s);
        add_round_key(&mut s, &self.round_keys[self.rounds]);
        s
    }

    fn decrypt_block(&self, input: &[u8; 16]) -> [u8; 16] {
        let mut s = *input;
        add_round_key(&mut s, &self.round_keys[self.rounds]);
        for r in (1..self.rounds).rev() {
            inv_shift_rows(&mut s);
            inv_sub_bytes(&mut s);
            add_round_key(&mut s, &self.round_keys[r]);
            inv_mix_columns(&mut s);
        }
        inv_shift_rows(&mut s);
        inv_sub_bytes(&mut s);
        add_round_key(&mut s, &self.round_keys[0]);
        s
    }
}

fn add_round_key(s: &mut [u8; 16], rk: &[u8; 16]) {
    for i in 0..16 {
        s[i] ^= rk[i];
    }
}

fn sub_bytes(s: &mut [u8; 16]) {
    for b in s.iter_mut() {
        *b = AES_SBOX[*b as usize];
    }
}

fn inv_sub_bytes(s: &mut [u8; 16]) {
    for b in s.iter_mut() {
        *b = AES_INV_SBOX[*b as usize];
    }
}

fn shift_rows(s: &mut [u8; 16]) {
    // Row 1: left by 1
    let t = s[1];
    s[1] = s[5];
    s[5] = s[9];
    s[9] = s[13];
    s[13] = t;
    // Row 2: left by 2
    s.swap(2, 10);
    s.swap(6, 14);
    // Row 3: left by 3 (right by 1)
    let t = s[15];
    s[15] = s[11];
    s[11] = s[7];
    s[7] = s[3];
    s[3] = t;
}

fn inv_shift_rows(s: &mut [u8; 16]) {
    // Row 1: right by 1
    let t = s[13];
    s[13] = s[9];
    s[9] = s[5];
    s[5] = s[1];
    s[1] = t;
    // Row 2: right by 2
    s.swap(2, 10);
    s.swap(6, 14);
    // Row 3: right by 3 (left by 1)
    let t = s[3];
    s[3] = s[7];
    s[7] = s[11];
    s[11] = s[15];
    s[15] = t;
}

#[inline]
fn xtime(x: u8) -> u8 {
    (x << 1) ^ (((x >> 7) & 1).wrapping_neg() & 0x1b)
}

#[inline]
fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            p ^= a;
        }
        a = xtime(a);
        b >>= 1;
    }
    p
}

fn mix_columns(s: &mut [u8; 16]) {
    for c in 0..4 {
        let i = c * 4;
        let a0 = s[i];
        let a1 = s[i + 1];
        let a2 = s[i + 2];
        let a3 = s[i + 3];
        s[i] = xtime(a0) ^ (xtime(a1) ^ a1) ^ a2 ^ a3;
        s[i + 1] = a0 ^ xtime(a1) ^ (xtime(a2) ^ a2) ^ a3;
        s[i + 2] = a0 ^ a1 ^ xtime(a2) ^ (xtime(a3) ^ a3);
        s[i + 3] = (xtime(a0) ^ a0) ^ a1 ^ a2 ^ xtime(a3);
    }
}

fn inv_mix_columns(s: &mut [u8; 16]) {
    for c in 0..4 {
        let i = c * 4;
        let a0 = s[i];
        let a1 = s[i + 1];
        let a2 = s[i + 2];
        let a3 = s[i + 3];
        s[i] = gf_mul(a0, 0x0e) ^ gf_mul(a1, 0x0b) ^ gf_mul(a2, 0x0d) ^ gf_mul(a3, 0x09);
        s[i + 1] = gf_mul(a0, 0x09) ^ gf_mul(a1, 0x0e) ^ gf_mul(a2, 0x0b) ^ gf_mul(a3, 0x0d);
        s[i + 2] = gf_mul(a0, 0x0d) ^ gf_mul(a1, 0x09) ^ gf_mul(a2, 0x0e) ^ gf_mul(a3, 0x0b);
        s[i + 3] = gf_mul(a0, 0x0b) ^ gf_mul(a1, 0x0d) ^ gf_mul(a2, 0x09) ^ gf_mul(a3, 0x0e);
    }
}

fn inc_be128(counter: &mut [u8; 16]) {
    for b in counter.iter_mut().rev() {
        let (next, overflow) = b.overflowing_add(1);
        *b = next;
        if !overflow {
            break;
        }
    }
}

fn inc_gcm32(counter: &mut [u8; 16]) {
    let v = u32::from_be_bytes([counter[12], counter[13], counter[14], counter[15]]).wrapping_add(1);
    counter[12..16].copy_from_slice(&v.to_be_bytes());
}

fn gf128_mul(x: [u8; 16], y: [u8; 16]) -> [u8; 16] {
    let mut z = 0u128;
    let mut v = u128::from_be_bytes(y);
    let x_int = u128::from_be_bytes(x);
    let r = 0xE100_0000_0000_0000_0000_0000_0000_0000u128;
    for i in 0..128 {
        if ((x_int >> (127 - i)) & 1) != 0 {
            z ^= v;
        }
        let lsb = v & 1;
        v >>= 1;
        if lsb != 0 {
            v ^= r;
        }
    }
    z.to_be_bytes()
}

fn ghash_update(h: &[u8; 16], acc: &mut [u8; 16], data: &[u8]) {
    for chunk in data.chunks(16) {
        let mut block = [0u8; 16];
        block[..chunk.len()].copy_from_slice(chunk);
        for i in 0..16 {
            acc[i] ^= block[i];
        }
        *acc = gf128_mul(*acc, *h);
    }
}

fn gcm_j0(h: &[u8; 16], iv: &[u8]) -> [u8; 16] {
    if iv.len() == 12 {
        let mut j0 = [0u8; 16];
        j0[..12].copy_from_slice(iv);
        j0[15] = 1;
        j0
    } else {
        let mut acc = [0u8; 16];
        ghash_update(h, &mut acc, iv);
        let mut len_block = [0u8; 16];
        len_block[8..16].copy_from_slice(&((iv.len() as u64) * 8).to_be_bytes());
        ghash_update(h, &mut acc, &len_block);
        acc
    }
}

fn gcm_gctr(key: &AesKey, icb: [u8; 16], input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut cb = icb;
    for chunk in input.chunks(16) {
        let ks = key.encrypt_block(&cb);
        for (i, &b) in chunk.iter().enumerate() {
            out.push(b ^ ks[i]);
        }
        inc_gcm32(&mut cb);
    }
    out
}

fn gcm_compute_tag(key: &AesKey, h: &[u8; 16], j0: &[u8; 16], aad: &[u8], ct: &[u8]) -> [u8; 16] {
    let mut s = [0u8; 16];
    ghash_update(h, &mut s, aad);
    ghash_update(h, &mut s, ct);
    let mut lens = [0u8; 16];
    lens[0..8].copy_from_slice(&((aad.len() as u64) * 8).to_be_bytes());
    lens[8..16].copy_from_slice(&((ct.len() as u64) * 8).to_be_bytes());
    ghash_update(h, &mut s, &lens);
    let e_j0 = key.encrypt_block(j0);
    let mut tag = [0u8; 16];
    for i in 0..16 {
        tag[i] = s[i] ^ e_j0[i];
    }
    tag
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn pkcs7_pad(input: &[u8]) -> Vec<u8> {
    let pad_len = 16 - (input.len() % 16);
    let mut out = Vec::with_capacity(input.len() + pad_len);
    out.extend_from_slice(input);
    out.resize(input.len() + pad_len, pad_len as u8);
    out
}

fn pkcs7_unpad(data: &[u8]) -> Result<Vec<u8>, u32> {
    if data.is_empty() || data.len() % 16 != 0 {
        return Err(STATUS_INVALID_PARAMETER);
    }
    let pad_len = *data.last().unwrap() as usize;
    if pad_len == 0 || pad_len > 16 || pad_len > data.len() {
        return Err(STATUS_INVALID_PARAMETER);
    }
    let pad_start = data.len() - pad_len;
    if !data[pad_start..].iter().all(|&b| b as usize == pad_len) {
        return Err(STATUS_INVALID_PARAMETER);
    }
    Ok(data[..pad_start].to_vec())
}

// ----------------------------------------------------------------------------
// BCrypt Provider Handle Table & Public API
// ----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AlgKind {
    Rng,
    Sha256,
    Sha1,
    Md5,
    Aes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AesChainingMode {
    Cbc,
    Ctr,
    Gcm,
    Ecb,
}

#[derive(Debug, Clone)]
struct AlgEntry {
    kind: AlgKind,
    hmac: bool,
    chaining_mode: AesChainingMode,
}

#[derive(Debug, Clone)]
enum HashEngine {
    Sha256(Sha256State),
    Sha1(Sha1State),
    Md5(Md5State),
}

impl HashEngine {
    fn new(kind: AlgKind) -> Option<Self> {
        match kind {
            AlgKind::Sha256 => Some(Self::Sha256(Sha256State::new())),
            AlgKind::Sha1 => Some(Self::Sha1(Sha1State::new())),
            AlgKind::Md5 => Some(Self::Md5(Md5State::new())),
            _ => None,
        }
    }

    fn digest_len(&self) -> usize {
        match self {
            Self::Sha256(_) => 32,
            Self::Sha1(_) => 20,
            Self::Md5(_) => 16,
        }
    }

    fn update(&mut self, data: &[u8]) {
        match self {
            Self::Sha256(s) => s.update(data),
            Self::Sha1(s) => s.update(data),
            Self::Md5(s) => s.update(data),
        }
    }

    fn finalize(self) -> Vec<u8> {
        match self {
            Self::Sha256(s) => s.finalize().to_vec(),
            Self::Sha1(s) => s.finalize().to_vec(),
            Self::Md5(s) => s.finalize().to_vec(),
        }
    }
}

#[derive(Debug, Clone)]
struct HashEntry {
    kind: AlgKind,
    inner: HashEngine,
    hmac_opad: Option<[u8; 64]>,
    finished: bool,
}

#[derive(Debug, Clone)]
struct SymKeyEntry {
    aes: AesKey,
    mode: AesChainingMode,
}

/// Output of `BCryptEncrypt` (ciphertext plus optional 16-byte GCM auth tag).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BcryptCipherOutput {
    pub ciphertext: Vec<u8>,
    pub tag: Option<[u8; 16]>,
}

/// Pure-Rust `bcrypt.dll` CNG provider supporting RNG, SHA-256, SHA-1, MD5,
/// HMAC-SHA256/SHA1/MD5, and AES-128/256 (CBC/CTR/GCM/ECB + PKCS#7).
#[derive(Debug, Clone)]
pub struct BcryptProvider {
    algs: BTreeMap<BcryptAlgHandle, AlgEntry>,
    hashes: BTreeMap<BcryptHashHandle, HashEntry>,
    keys: BTreeMap<BcryptKeyHandle, SymKeyEntry>,
    rng: Xoshiro256PlusPlus,
    next_handle: u64,
}

impl Default for BcryptProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl BcryptProvider {
    pub fn new() -> Self {
        Self {
            algs: BTreeMap::new(),
            hashes: BTreeMap::new(),
            keys: BTreeMap::new(),
            rng: Xoshiro256PlusPlus::from_os_entropy(),
            next_handle: 0x0000_1000,
        }
    }

    /// Creates a provider with a deterministic xoshiro256++ seed (for reproducible tests).
    pub fn with_rng_seed(seed: u64) -> Self {
        Self {
            algs: BTreeMap::new(),
            hashes: BTreeMap::new(),
            keys: BTreeMap::new(),
            rng: Xoshiro256PlusPlus::from_seed(seed),
            next_handle: 0x0000_1000,
        }
    }

    fn alloc_handle(&mut self) -> u64 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        h
    }

    /// `BCryptOpenAlgorithmProvider`: opens a CNG algorithm provider handle.
    pub fn BCryptOpenAlgorithmProvider(
        &mut self,
        alg_id: &str,
        _implementation: Option<&str>,
        flags: u32,
    ) -> Result<BcryptAlgHandle, u32> {
        let kind = match alg_id.to_ascii_uppercase().as_str() {
            "RNG" => AlgKind::Rng,
            "SHA256" => AlgKind::Sha256,
            "SHA1" => AlgKind::Sha1,
            "MD5" => AlgKind::Md5,
            "AES" => AlgKind::Aes,
            _ => return Err(STATUS_NOT_FOUND),
        };
        let hmac = (flags & BCRYPT_ALG_HANDLE_HMAC_FLAG) != 0;
        if hmac && matches!(kind, AlgKind::Rng | AlgKind::Aes) {
            return Err(STATUS_INVALID_PARAMETER);
        }
        let h = self.alloc_handle();
        self.algs.insert(
            h,
            AlgEntry {
                kind,
                hmac,
                chaining_mode: AesChainingMode::Cbc,
            },
        );
        Ok(h)
    }

    /// `BCryptCloseAlgorithmProvider`: closes an algorithm provider handle.
    pub fn BCryptCloseAlgorithmProvider(&mut self, alg_handle: BcryptAlgHandle, _flags: u32) -> u32 {
        if self.algs.remove(&alg_handle).is_some() {
            STATUS_SUCCESS
        } else {
            STATUS_INVALID_HANDLE
        }
    }

    /// `BCryptSetProperty`: sets a property (such as `ChainingMode`) on an algorithm handle.
    pub fn BCryptSetProperty(
        &mut self,
        alg_handle: BcryptAlgHandle,
        property: &str,
        value: &str,
    ) -> u32 {
        let Some(entry) = self.algs.get_mut(&alg_handle) else {
            return STATUS_INVALID_HANDLE;
        };
        if property.eq_ignore_ascii_case(BCRYPT_CHAINING_MODE) {
            if entry.kind != AlgKind::Aes {
                return STATUS_NOT_SUPPORTED;
            }
            entry.chaining_mode = match value {
                BCRYPT_CHAIN_MODE_CBC => AesChainingMode::Cbc,
                BCRYPT_CHAIN_MODE_CTR => AesChainingMode::Ctr,
                BCRYPT_CHAIN_MODE_GCM => AesChainingMode::Gcm,
                BCRYPT_CHAIN_MODE_ECB => AesChainingMode::Ecb,
                _ => return STATUS_NOT_SUPPORTED,
            };
            return STATUS_SUCCESS;
        }
        STATUS_NOT_SUPPORTED
    }

    /// `BCryptGenRandom`: fills `buffer` using the xoshiro256++ RNG.
    pub fn BCryptGenRandom(
        &mut self,
        alg_handle: Option<BcryptAlgHandle>,
        buffer: &mut [u8],
        flags: u32,
    ) -> u32 {
        match alg_handle {
            Some(h) => {
                let Some(entry) = self.algs.get(&h) else {
                    return STATUS_INVALID_HANDLE;
                };
                if entry.kind != AlgKind::Rng {
                    return STATUS_INVALID_HANDLE;
                }
            }
            None => {
                if (flags & BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0 {
                    return STATUS_INVALID_PARAMETER;
                }
            }
        }
        self.rng.fill_bytes(buffer);
        STATUS_SUCCESS
    }

    /// `BCryptCreateHash`: creates a hash or HMAC object from an algorithm provider.
    pub fn BCryptCreateHash(
        &mut self,
        alg_handle: BcryptAlgHandle,
        secret: Option<&[u8]>,
        _flags: u32,
    ) -> Result<BcryptHashHandle, u32> {
        let alg = self
            .algs
            .get(&alg_handle)
            .cloned()
            .ok_or(STATUS_INVALID_HANDLE)?;
        let mut inner = HashEngine::new(alg.kind).ok_or(STATUS_NOT_SUPPORTED)?;

        let hmac_opad = if alg.hmac {
            let key = secret.unwrap_or(&[]);
            let mut key_block = [0u8; 64];
            if key.len() > 64 {
                let mut kh = HashEngine::new(alg.kind).ok_or(STATUS_NOT_SUPPORTED)?;
                kh.update(key);
                let digest = kh.finalize();
                key_block[..digest.len()].copy_from_slice(&digest);
            } else {
                key_block[..key.len()].copy_from_slice(key);
            }
            let mut ipad = [0u8; 64];
            let mut opad = [0u8; 64];
            for i in 0..64 {
                ipad[i] = key_block[i] ^ 0x36;
                opad[i] = key_block[i] ^ 0x5c;
            }
            inner.update(&ipad);
            Some(opad)
        } else {
            None
        };

        let h = self.alloc_handle();
        self.hashes.insert(
            h,
            HashEntry {
                kind: alg.kind,
                inner,
                hmac_opad,
                finished: false,
            },
        );
        Ok(h)
    }

    /// `BCryptHashData`: feeds input bytes into an active hash or HMAC object.
    pub fn BCryptHashData(
        &mut self,
        hash_handle: BcryptHashHandle,
        input: &[u8],
        _flags: u32,
    ) -> u32 {
        let Some(entry) = self.hashes.get_mut(&hash_handle) else {
            return STATUS_INVALID_HANDLE;
        };
        if entry.finished {
            return STATUS_INVALID_HANDLE;
        }
        entry.inner.update(input);
        STATUS_SUCCESS
    }

    /// `BCryptFinishHash`: finalizes the hash or HMAC and writes the digest into `output`.
    pub fn BCryptFinishHash(
        &mut self,
        hash_handle: BcryptHashHandle,
        output: &mut [u8],
        _flags: u32,
    ) -> u32 {
        let Some(entry) = self.hashes.get_mut(&hash_handle) else {
            return STATUS_INVALID_HANDLE;
        };
        if entry.finished {
            return STATUS_INVALID_HANDLE;
        }
        let digest_len = entry.inner.digest_len();
        if output.len() < digest_len {
            return STATUS_BUFFER_TOO_SMALL;
        }
        let inner_digest = entry.inner.clone().finalize();
        let final_digest = if let Some(opad) = entry.hmac_opad {
            let Some(mut outer) = HashEngine::new(entry.kind) else {
                return STATUS_NOT_SUPPORTED;
            };
            outer.update(&opad);
            outer.update(&inner_digest);
            outer.finalize()
        } else {
            inner_digest
        };
        output[..digest_len].copy_from_slice(&final_digest);
        entry.finished = true;
        STATUS_SUCCESS
    }

    /// `BCryptDestroyHash`: destroys a hash handle.
    pub fn BCryptDestroyHash(&mut self, hash_handle: BcryptHashHandle) -> u32 {
        if self.hashes.remove(&hash_handle).is_some() {
            STATUS_SUCCESS
        } else {
            STATUS_INVALID_HANDLE
        }
    }

    /// `BCryptGenerateSymmetricKey`: expands an AES-128 (16B) or AES-256 (32B) key.
    pub fn BCryptGenerateSymmetricKey(
        &mut self,
        alg_handle: BcryptAlgHandle,
        secret: &[u8],
        _flags: u32,
    ) -> Result<BcryptKeyHandle, u32> {
        let alg = self
            .algs
            .get(&alg_handle)
            .cloned()
            .ok_or(STATUS_INVALID_HANDLE)?;
        if alg.kind != AlgKind::Aes {
            return Err(STATUS_NOT_SUPPORTED);
        }
        let aes = AesKey::new(secret)?;
        let h = self.alloc_handle();
        self.keys.insert(
            h,
            SymKeyEntry {
                aes,
                mode: alg.chaining_mode,
            },
        );
        Ok(h)
    }

    /// `BCryptDestroyKey`: destroys a symmetric key handle.
    pub fn BCryptDestroyKey(&mut self, key_handle: BcryptKeyHandle) -> u32 {
        if self.keys.remove(&key_handle).is_some() {
            STATUS_SUCCESS
        } else {
            STATUS_INVALID_HANDLE
        }
    }

    /// `BCryptEncrypt`: encrypts plaintext under AES-128/256 in CBC, CTR, GCM, or ECB mode.
    pub fn BCryptEncrypt(
        &self,
        key_handle: BcryptKeyHandle,
        input: &[u8],
        iv: Option<&[u8]>,
        aad: Option<&[u8]>,
        flags: u32,
    ) -> Result<BcryptCipherOutput, u32> {
        let entry = self.keys.get(&key_handle).ok_or(STATUS_INVALID_HANDLE)?;
        let use_padding = (flags & BCRYPT_BLOCK_PADDING) != 0;

        match entry.mode {
            AesChainingMode::Ecb => {
                let data = if use_padding {
                    pkcs7_pad(input)
                } else {
                    if input.len() % 16 != 0 {
                        return Err(STATUS_INVALID_PARAMETER);
                    }
                    input.to_vec()
                };
                let mut out = Vec::with_capacity(data.len());
                for chunk in data.chunks_exact(16) {
                    let mut blk = [0u8; 16];
                    blk.copy_from_slice(chunk);
                    out.extend_from_slice(&entry.aes.encrypt_block(&blk));
                }
                Ok(BcryptCipherOutput {
                    ciphertext: out,
                    tag: None,
                })
            }
            AesChainingMode::Cbc => {
                let iv_bytes = iv.ok_or(STATUS_INVALID_PARAMETER)?;
                if iv_bytes.len() != 16 {
                    return Err(STATUS_INVALID_PARAMETER);
                }
                let data = if use_padding {
                    pkcs7_pad(input)
                } else {
                    if input.len() % 16 != 0 {
                        return Err(STATUS_INVALID_PARAMETER);
                    }
                    input.to_vec()
                };
                let mut prev = [0u8; 16];
                prev.copy_from_slice(iv_bytes);
                let mut out = Vec::with_capacity(data.len());
                for chunk in data.chunks_exact(16) {
                    let mut blk = [0u8; 16];
                    for i in 0..16 {
                        blk[i] = chunk[i] ^ prev[i];
                    }
                    let enc = entry.aes.encrypt_block(&blk);
                    out.extend_from_slice(&enc);
                    prev = enc;
                }
                Ok(BcryptCipherOutput {
                    ciphertext: out,
                    tag: None,
                })
            }
            AesChainingMode::Ctr => {
                let iv_bytes = iv.ok_or(STATUS_INVALID_PARAMETER)?;
                if iv_bytes.len() != 16 {
                    return Err(STATUS_INVALID_PARAMETER);
                }
                let mut counter = [0u8; 16];
                counter.copy_from_slice(iv_bytes);
                let mut out = Vec::with_capacity(input.len());
                for chunk in input.chunks(16) {
                    let ks = entry.aes.encrypt_block(&counter);
                    for (i, &b) in chunk.iter().enumerate() {
                        out.push(b ^ ks[i]);
                    }
                    inc_be128(&mut counter);
                }
                Ok(BcryptCipherOutput {
                    ciphertext: out,
                    tag: None,
                })
            }
            AesChainingMode::Gcm => {
                let iv_bytes = iv.ok_or(STATUS_INVALID_PARAMETER)?;
                if iv_bytes.is_empty() {
                    return Err(STATUS_INVALID_PARAMETER);
                }
                let h = entry.aes.encrypt_block(&[0u8; 16]);
                let j0 = gcm_j0(&h, iv_bytes);
                let mut icb = j0;
                inc_gcm32(&mut icb);
                let ct = gcm_gctr(&entry.aes, icb, input);
                let tag = gcm_compute_tag(&entry.aes, &h, &j0, aad.unwrap_or(&[]), &ct);
                Ok(BcryptCipherOutput {
                    ciphertext: ct,
                    tag: Some(tag),
                })
            }
        }
    }

    /// `BCryptDecrypt`: decrypts ciphertext under AES-128/256 in CBC, CTR, GCM, or ECB mode.
    pub fn BCryptDecrypt(
        &self,
        key_handle: BcryptKeyHandle,
        input: &[u8],
        iv: Option<&[u8]>,
        aad: Option<&[u8]>,
        tag: Option<&[u8]>,
        flags: u32,
    ) -> Result<Vec<u8>, u32> {
        let entry = self.keys.get(&key_handle).ok_or(STATUS_INVALID_HANDLE)?;
        let use_padding = (flags & BCRYPT_BLOCK_PADDING) != 0;

        match entry.mode {
            AesChainingMode::Ecb => {
                if input.len() % 16 != 0 {
                    return Err(STATUS_INVALID_PARAMETER);
                }
                let mut out = Vec::with_capacity(input.len());
                for chunk in input.chunks_exact(16) {
                    let mut blk = [0u8; 16];
                    blk.copy_from_slice(chunk);
                    out.extend_from_slice(&entry.aes.decrypt_block(&blk));
                }
                if use_padding {
                    pkcs7_unpad(&out)
                } else {
                    Ok(out)
                }
            }
            AesChainingMode::Cbc => {
                let iv_bytes = iv.ok_or(STATUS_INVALID_PARAMETER)?;
                if iv_bytes.len() != 16 || input.len() % 16 != 0 {
                    return Err(STATUS_INVALID_PARAMETER);
                }
                let mut prev = [0u8; 16];
                prev.copy_from_slice(iv_bytes);
                let mut out = Vec::with_capacity(input.len());
                for chunk in input.chunks_exact(16) {
                    let mut blk = [0u8; 16];
                    blk.copy_from_slice(chunk);
                    let dec = entry.aes.decrypt_block(&blk);
                    for i in 0..16 {
                        out.push(dec[i] ^ prev[i]);
                    }
                    prev = blk;
                }
                if use_padding {
                    pkcs7_unpad(&out)
                } else {
                    Ok(out)
                }
            }
            AesChainingMode::Ctr => {
                let iv_bytes = iv.ok_or(STATUS_INVALID_PARAMETER)?;
                if iv_bytes.len() != 16 {
                    return Err(STATUS_INVALID_PARAMETER);
                }
                let mut counter = [0u8; 16];
                counter.copy_from_slice(iv_bytes);
                let mut out = Vec::with_capacity(input.len());
                for chunk in input.chunks(16) {
                    let ks = entry.aes.encrypt_block(&counter);
                    for (i, &b) in chunk.iter().enumerate() {
                        out.push(b ^ ks[i]);
                    }
                    inc_be128(&mut counter);
                }
                Ok(out)
            }
            AesChainingMode::Gcm => {
                let iv_bytes = iv.ok_or(STATUS_INVALID_PARAMETER)?;
                let expected_tag = tag.ok_or(STATUS_INVALID_PARAMETER)?;
                if iv_bytes.is_empty() || expected_tag.is_empty() || expected_tag.len() > 16 {
                    return Err(STATUS_INVALID_PARAMETER);
                }
                let h = entry.aes.encrypt_block(&[0u8; 16]);
                let j0 = gcm_j0(&h, iv_bytes);
                let computed = gcm_compute_tag(&entry.aes, &h, &j0, aad.unwrap_or(&[]), input);
                if !ct_eq(&computed[..expected_tag.len()], expected_tag) {
                    return Err(STATUS_AUTH_TAG_MISMATCH);
                }
                let mut icb = j0;
                inc_gcm32(&mut icb);
                Ok(gcm_gctr(&entry.aes, icb, input))
            }
        }
    }
}
