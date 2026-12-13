//! Authentic Windows NT Multi-User Architecture.
//!
//! Implements the four core layers of Windows NT multi-user isolation:
//! 1. [`SamAccountStore`]: Security Identifiers (SIDs), local user accounts,
//!    built-in service accounts (`SYSTEM`, `LOCAL SERVICE`, `NETWORK SERVICE`),
//!    local groups, and salted SHA-256 credential verification.
//! 2. [`AccessToken`]: Primary/impersonation tokens, privilege sets, group
//!    membership checks (`CheckTokenMembership`), and Vista+ UAC split-token
//!    elevation (`TokenElevationType::Limited` -> `TokenElevationType::Full`).
//! 3. [`UserProfileManager`]: Era-exact per-user profile trees
//!    (`C:\Documents and Settings\<User>` for NT5/XP and `C:\Users\<User>` for
//!    Vista+), per-SID `HKU\<SID>` registry hives, dynamic `HKCU` binding, and
//!    per-user environment blocks.
//! 4. [`MultiUserSessionManager`]: Terminal Services / Session 0 isolation for
//!    system services, concurrent interactive sessions `1..N`, Fast User
//!    Switching, Lock/Unlock on the `Winlogon` desktop, and
//!    `CreateProcessWithLogonW` (`runas`).

#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::fmt;

// ============================================================================
// Well-Known SIDs & Constants
// ============================================================================

/// Default local machine domain SID (authentic NT 3-subauthority format).
pub const MACHINE_SID: &str = "S-1-5-21-3623811015-3361044348-30300820";

pub const SID_EVERYONE: &str = "S-1-1-0";
pub const SID_INTERACTIVE: &str = "S-1-5-4";
pub const SID_AUTHENTICATED_USERS: &str = "S-1-5-11";
pub const SID_SYSTEM: &str = "S-1-5-18";
pub const SID_LOCAL_SERVICE: &str = "S-1-5-19";
pub const SID_NETWORK_SERVICE: &str = "S-1-5-20";

pub const SID_BUILTIN_ADMINISTRATORS: &str = "S-1-5-32-544";
pub const SID_BUILTIN_USERS: &str = "S-1-5-32-545";
pub const SID_BUILTIN_GUESTS: &str = "S-1-5-32-546";
pub const SID_BUILTIN_POWER_USERS: &str = "S-1-5-32-547";
pub const SID_BUILTIN_REMOTE_DESKTOP_USERS: &str = "S-1-5-32-555";

pub const SID_MEDIUM_MANDATORY_LEVEL: &str = "S-1-16-8192";
pub const SID_HIGH_MANDATORY_LEVEL: &str = "S-1-16-12288";
pub const SID_SYSTEM_MANDATORY_LEVEL: &str = "S-1-16-16384";

pub const RID_ADMINISTRATOR: u32 = 500;
pub const RID_GUEST: u32 = 501;
pub const RID_DEFAULT_USER: u32 = 1001;

// ============================================================================
// Self-Contained FIPS 180-4 SHA-256 (Zero External Dependencies)
// ============================================================================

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

fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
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

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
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

fn salted_password_hash(salt: &[u8; 16], password: &str) -> [u8; 32] {
    let mut buf = Vec::with_capacity(salt.len() + password.len() + 16);
    buf.extend_from_slice(b"vibe-nt-sam-v1:");
    buf.extend_from_slice(salt);
    buf.push(b':');
    buf.extend_from_slice(password.as_bytes());
    let first = sha256(&buf);
    let mut second_in = Vec::with_capacity(salt.len() + 32);
    second_in.extend_from_slice(&first);
    second_in.extend_from_slice(salt);
    sha256(&second_in)
}

fn constant_time_eq(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for i in 0..32 {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

// ============================================================================
// 1. SID & SAM Account Store
// ============================================================================

/// Windows Security Identifier (e.g. `S-1-5-21-3623811015-3361044348-30300820-1001`).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Sid(String);

impl Sid {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn from_machine_rid(machine_sid: &str, rid: u32) -> Self {
        Self(format!("{}-{}", machine_sid, rid))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn rid(&self) -> Option<u32> {
        self.0.rsplit('-').next()?.parse::<u32>().ok()
    }
}

impl fmt::Display for Sid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SamAccountType {
    SystemService,
    LocalUser,
}

#[derive(Debug, Clone)]
pub struct SamUserAccount {
    pub username: String,
    pub full_name: String,
    pub comment: String,
    pub sid: Sid,
    pub rid: u32,
    pub account_type: SamAccountType,
    pub enabled: bool,
    password_salt: [u8; 16],
    password_hash: [u8; 32],
    pub has_password: bool,
    pub password_never_expires: bool,
}

impl SamUserAccount {
    /// Returns the stored salted SHA-256 digest (never plaintext).
    pub fn password_digest(&self) -> &[u8; 32] {
        &self.password_hash
    }

    /// Returns the per-account salt.
    pub fn password_salt(&self) -> &[u8; 16] {
        &self.password_salt
    }

    fn verify_password(&self, password: &str) -> bool {
        let candidate = salted_password_hash(&self.password_salt, password);
        constant_time_eq(&self.password_hash, &candidate)
    }
}

#[derive(Debug, Clone)]
pub struct SamLocalGroup {
    pub name: String,
    pub sid: Sid,
    pub description: String,
    pub members: Vec<Sid>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SamError {
    UserAlreadyExists(String),
    UserNotFound(String),
    GroupNotFound(String),
    CannotDeleteBuiltinAccount(String),
    AccountDisabled(String),
    InvalidCredentials,
    InvalidUsername(String),
}

impl fmt::Display for SamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UserAlreadyExists(u) => write!(f, "The account '{}' already exists.", u),
            Self::UserNotFound(u) => write!(f, "The user name '{}' could not be found.", u),
            Self::GroupNotFound(g) => write!(f, "The local group '{}' does not exist.", g),
            Self::CannotDeleteBuiltinAccount(u) => {
                write!(f, "Cannot delete built-in account '{}'.", u)
            }
            Self::AccountDisabled(u) => write!(f, "The account '{}' is currently disabled.", u),
            Self::InvalidCredentials => write!(f, "Logon failure: unknown user name or bad password."),
            Self::InvalidUsername(u) => write!(f, "The user name '{}' is invalid.", u),
        }
    }
}

/// Security Accounts Manager (SAM) local account and group database.
#[derive(Debug, Clone)]
pub struct SamAccountStore {
    pub computer_name: String,
    pub machine_sid: String,
    next_rid: u32,
    salt_counter: u64,
    users: BTreeMap<String, SamUserAccount>,
    groups: BTreeMap<String, SamLocalGroup>,
}

impl Default for SamAccountStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SamAccountStore {
    pub fn new() -> Self {
        Self::with_computer_name("VIBEOS")
    }

    pub fn with_computer_name(computer_name: &str) -> Self {
        let mut store = Self {
            computer_name: computer_name.to_string(),
            machine_sid: MACHINE_SID.to_string(),
            next_rid: RID_DEFAULT_USER + 1,
            salt_counter: 1,
            users: BTreeMap::new(),
            groups: BTreeMap::new(),
        };

        // Built-in local groups
        for (name, sid, desc) in [
            (
                "Administrators",
                SID_BUILTIN_ADMINISTRATORS,
                "Administrators have complete and unrestricted access to the computer/domain",
            ),
            (
                "Users",
                SID_BUILTIN_USERS,
                "Users are prevented from making accidental or intentional system-wide changes",
            ),
            (
                "Guests",
                SID_BUILTIN_GUESTS,
                "Guests have the same access as members of the Users group by default",
            ),
            (
                "Power Users",
                SID_BUILTIN_POWER_USERS,
                "Power Users are included for backwards compatibility",
            ),
            (
                "Remote Desktop Users",
                SID_BUILTIN_REMOTE_DESKTOP_USERS,
                "Members in this group are granted the right to logon remotely",
            ),
        ] {
            store.groups.insert(
                name.to_ascii_lowercase(),
                SamLocalGroup {
                    name: name.to_string(),
                    sid: Sid::new(sid),
                    description: desc.to_string(),
                    members: Vec::new(),
                },
            );
        }

        // Built-in NT service accounts
        store.insert_builtin_service("SYSTEM", SID_SYSTEM, 18, "NT AUTHORITY\\SYSTEM");
        store.insert_builtin_service(
            "LOCAL SERVICE",
            SID_LOCAL_SERVICE,
            19,
            "NT AUTHORITY\\LOCAL SERVICE",
        );
        store.insert_builtin_service(
            "NETWORK SERVICE",
            SID_NETWORK_SERVICE,
            20,
            "NT AUTHORITY\\NETWORK SERVICE",
        );

        // Built-in local accounts: Administrator (500), Guest (501), default User (1001)
        let admin_sid = Sid::from_machine_rid(&store.machine_sid, RID_ADMINISTRATOR);
        store.insert_account_internal(
            "Administrator",
            "",
            "Administrator",
            "Built-in account for administering the computer/domain",
            admin_sid.clone(),
            RID_ADMINISTRATOR,
            SamAccountType::LocalUser,
            true,
        );
        let _ = store.add_to_group("Administrator", "Administrators");

        let guest_sid = Sid::from_machine_rid(&store.machine_sid, RID_GUEST);
        store.insert_account_internal(
            "Guest",
            "",
            "Guest",
            "Built-in account for guest access to the computer/domain",
            guest_sid,
            RID_GUEST,
            SamAccountType::LocalUser,
            false,
        );
        let _ = store.add_to_group("Guest", "Guests");

        let user_sid = Sid::from_machine_rid(&store.machine_sid, RID_DEFAULT_USER);
        store.insert_account_internal(
            "User",
            "",
            "Default User",
            "Default interactive local account",
            user_sid,
            RID_DEFAULT_USER,
            SamAccountType::LocalUser,
            true,
        );
        let _ = store.add_to_group("User", "Users");
        let _ = store.add_to_group("User", "Administrators");

        store
    }

    fn next_salt(&mut self, username: &str) -> [u8; 16] {
        self.salt_counter = self.salt_counter.wrapping_add(1);
        let mut seed = Vec::with_capacity(64);
        seed.extend_from_slice(&self.salt_counter.to_le_bytes());
        seed.extend_from_slice(self.machine_sid.as_bytes());
        seed.extend_from_slice(username.as_bytes());
        let digest = sha256(&seed);
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&digest[..16]);
        salt
    }

    fn insert_builtin_service(&mut self, name: &str, sid: &str, rid: u32, full_name: &str) {
        self.insert_account_internal(
            name,
            "",
            full_name,
            "Built-in NT service security principal",
            Sid::new(sid),
            rid,
            SamAccountType::SystemService,
            true,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_account_internal(
        &mut self,
        username: &str,
        password: &str,
        full_name: &str,
        comment: &str,
        sid: Sid,
        rid: u32,
        account_type: SamAccountType,
        enabled: bool,
    ) {
        let salt = self.next_salt(username);
        let hash = salted_password_hash(&salt, password);
        let acct = SamUserAccount {
            username: username.to_string(),
            full_name: full_name.to_string(),
            comment: comment.to_string(),
            sid,
            rid,
            account_type,
            enabled,
            password_salt: salt,
            password_hash: hash,
            has_password: !password.is_empty(),
            password_never_expires: true,
        };
        self.users.insert(username.to_ascii_lowercase(), acct);
    }

    pub fn create_user(
        &mut self,
        name: &str,
        password: &str,
        full_name: &str,
        is_admin: bool,
    ) -> Result<&SamUserAccount, SamError> {
        let trimmed = name.trim();
        if trimmed.is_empty()
            || trimmed.len() > 20
            || trimmed
                .chars()
                .any(|c| matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        {
            return Err(SamError::InvalidUsername(name.to_string()));
        }
        let key = trimmed.to_ascii_lowercase();
        if self.users.contains_key(&key) {
            return Err(SamError::UserAlreadyExists(trimmed.to_string()));
        }

        let rid = self.next_rid;
        self.next_rid += 1;
        let sid = Sid::from_machine_rid(&self.machine_sid, rid);
        let display_full = if full_name.trim().is_empty() {
            trimmed
        } else {
            full_name.trim()
        };

        self.insert_account_internal(
            trimmed,
            password,
            display_full,
            "",
            sid,
            rid,
            SamAccountType::LocalUser,
            true,
        );
        let _ = self.add_to_group(trimmed, "Users");
        if is_admin {
            let _ = self.add_to_group(trimmed, "Administrators");
        }
        Ok(self.users.get(&key).expect("newly created user must exist"))
    }

    pub fn delete_user(&mut self, name: &str) -> Result<(), SamError> {
        let key = name.trim().to_ascii_lowercase();
        let (rid, account_type, sid, display_name) = match self.users.get(&key) {
            Some(u) => (u.rid, u.account_type, u.sid.clone(), u.username.clone()),
            None => return Err(SamError::UserNotFound(name.to_string())),
        };
        if rid < 1000 || account_type == SamAccountType::SystemService {
            return Err(SamError::CannotDeleteBuiltinAccount(display_name));
        }
        self.users.remove(&key);
        for grp in self.groups.values_mut() {
            grp.members.retain(|m| m != &sid);
        }
        Ok(())
    }

    pub fn set_password(&mut self, name: &str, new_password: &str) -> Result<(), SamError> {
        let key = name.trim().to_ascii_lowercase();
        if !self.users.contains_key(&key) {
            return Err(SamError::UserNotFound(name.to_string()));
        }
        let salt = self.next_salt(name);
        let hash = salted_password_hash(&salt, new_password);
        let user = self.users.get_mut(&key).expect("checked above");
        user.password_salt = salt;
        user.password_hash = hash;
        user.has_password = !new_password.is_empty();
        Ok(())
    }

    pub fn set_enabled(&mut self, name: &str, enabled: bool) -> Result<(), SamError> {
        let key = name.trim().to_ascii_lowercase();
        let user = self
            .users
            .get_mut(&key)
            .ok_or_else(|| SamError::UserNotFound(name.to_string()))?;
        user.enabled = enabled;
        Ok(())
    }

    pub fn add_to_group(&mut self, username: &str, group_name: &str) -> Result<(), SamError> {
        let user_sid = self
            .users
            .get(&username.trim().to_ascii_lowercase())
            .ok_or_else(|| SamError::UserNotFound(username.to_string()))?
            .sid
            .clone();
        let grp = self
            .groups
            .get_mut(&group_name.trim().to_ascii_lowercase())
            .ok_or_else(|| SamError::GroupNotFound(group_name.to_string()))?;
        if !grp.members.contains(&user_sid) {
            grp.members.push(user_sid);
        }
        Ok(())
    }

    pub fn remove_from_group(&mut self, username: &str, group_name: &str) -> Result<(), SamError> {
        let user_sid = self
            .users
            .get(&username.trim().to_ascii_lowercase())
            .ok_or_else(|| SamError::UserNotFound(username.to_string()))?
            .sid
            .clone();
        let grp = self
            .groups
            .get_mut(&group_name.trim().to_ascii_lowercase())
            .ok_or_else(|| SamError::GroupNotFound(group_name.to_string()))?;
        grp.members.retain(|m| m != &user_sid);
        Ok(())
    }

    pub fn authenticate(&self, name: &str, password: &str) -> Result<&SamUserAccount, SamError> {
        let key = name.trim().to_ascii_lowercase();
        let user = self.users.get(&key).ok_or(SamError::InvalidCredentials)?;
        if !user.enabled {
            return Err(SamError::AccountDisabled(user.username.clone()));
        }
        if !user.verify_password(password) {
            return Err(SamError::InvalidCredentials);
        }
        Ok(user)
    }

    pub fn get_user(&self, name: &str) -> Option<&SamUserAccount> {
        self.users.get(&name.trim().to_ascii_lowercase())
    }

    pub fn get_user_by_sid(&self, sid: &Sid) -> Option<&SamUserAccount> {
        self.users.values().find(|u| &u.sid == sid)
    }

    pub fn list_users(&self) -> Vec<&SamUserAccount> {
        self.users.values().collect()
    }

    pub fn list_local_users(&self) -> Vec<&SamUserAccount> {
        self.users
            .values()
            .filter(|u| u.account_type == SamAccountType::LocalUser)
            .collect()
    }

    pub fn get_group(&self, name: &str) -> Option<&SamLocalGroup> {
        self.groups.get(&name.trim().to_ascii_lowercase())
    }

    pub fn list_groups(&self) -> Vec<&SamLocalGroup> {
        self.groups.values().collect()
    }

    pub fn groups_for_sid(&self, sid: &Sid) -> Vec<&SamLocalGroup> {
        self.groups
            .values()
            .filter(|g| g.members.contains(sid))
            .collect()
    }

    pub fn is_member_of(&self, sid: &Sid, group_name: &str) -> bool {
        self.groups
            .get(&group_name.trim().to_ascii_lowercase())
            .is_some_and(|g| g.members.contains(sid))
    }
}

// ============================================================================
// 2. Access Tokens & UAC Split-Token Model
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenElevationType {
    Default,
    Full,
    Limited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenType {
    Primary,
    Impersonation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImpersonationLevel {
    Anonymous,
    Identification,
    Impersonation,
    Delegation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Privilege {
    SeShutdownPrivilege,
    SeChangeNotifyPrivilege,
    SeDebugPrivilege,
    SeBackupPrivilege,
    SeRestorePrivilege,
    SeTakeOwnershipPrivilege,
}

impl Privilege {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SeShutdownPrivilege => "SeShutdownPrivilege",
            Self::SeChangeNotifyPrivilege => "SeChangeNotifyPrivilege",
            Self::SeDebugPrivilege => "SeDebugPrivilege",
            Self::SeBackupPrivilege => "SeBackupPrivilege",
            Self::SeRestorePrivilege => "SeRestorePrivilege",
            Self::SeTakeOwnershipPrivilege => "SeTakeOwnershipPrivilege",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenPrivilege {
    pub privilege: Privilege,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenGroup {
    pub name: String,
    pub sid: Sid,
    pub enabled: bool,
    pub use_for_deny_only: bool,
}

/// Windows NT security access token supporting UAC split-token elevation.
#[derive(Debug, Clone)]
pub struct AccessToken {
    pub token_id: u64,
    pub user_sid: Sid,
    pub username: String,
    pub domain: String,
    pub groups: Vec<TokenGroup>,
    pub privileges: Vec<TokenPrivilege>,
    pub session_id: u32,
    pub elevation_type: TokenElevationType,
    pub is_elevated: bool,
    pub token_type: TokenType,
    pub impersonation_level: ImpersonationLevel,
    pub integrity_sid: Sid,
    pub linked_token_id: Option<u64>,
}

impl AccessToken {
    /// Builds a primary access token for `account` in `session_id`.
    ///
    /// When `uac_split` is true and the account is a member of `Administrators`
    /// (other than built-in `SYSTEM` or RID 500 `Administrator` in classic mode),
    /// the returned token is the filtered `TokenElevationType::Limited` token:
    /// `BUILTIN\Administrators` is marked `use_for_deny_only = true` (`enabled = false`),
    /// administrative privileges are stripped, and integrity is set to Medium.
    pub fn create_for_account(
        account: &SamUserAccount,
        sam: &SamAccountStore,
        session_id: u32,
        uac_split: bool,
        token_id: u64,
    ) -> Self {
        let is_system = account.account_type == SamAccountType::SystemService;
        let is_admin = is_system || sam.is_member_of(&account.sid, "Administrators");
        let domain = if is_system {
            "NT AUTHORITY".to_string()
        } else {
            sam.computer_name.clone()
        };

        let (elevation_type, is_elevated, integrity_sid) = if is_system {
            (
                TokenElevationType::Default,
                true,
                Sid::new(SID_SYSTEM_MANDATORY_LEVEL),
            )
        } else if is_admin && uac_split {
            (
                TokenElevationType::Limited,
                false,
                Sid::new(SID_MEDIUM_MANDATORY_LEVEL),
            )
        } else if is_admin {
            (
                TokenElevationType::Full,
                true,
                Sid::new(SID_HIGH_MANDATORY_LEVEL),
            )
        } else {
            (
                TokenElevationType::Default,
                false,
                Sid::new(SID_MEDIUM_MANDATORY_LEVEL),
            )
        };

        let mut groups = vec![
            TokenGroup {
                name: "Everyone".to_string(),
                sid: Sid::new(SID_EVERYONE),
                enabled: true,
                use_for_deny_only: false,
            },
            TokenGroup {
                name: "NT AUTHORITY\\Authenticated Users".to_string(),
                sid: Sid::new(SID_AUTHENTICATED_USERS),
                enabled: true,
                use_for_deny_only: false,
            },
        ];

        if session_id > 0 {
            groups.push(TokenGroup {
                name: "NT AUTHORITY\\INTERACTIVE".to_string(),
                sid: Sid::new(SID_INTERACTIVE),
                enabled: true,
                use_for_deny_only: false,
            });
        }

        for grp in sam.groups_for_sid(&account.sid) {
            let deny_only =
                elevation_type == TokenElevationType::Limited && grp.sid.as_str() == SID_BUILTIN_ADMINISTRATORS;
            groups.push(TokenGroup {
                name: format!("BUILTIN\\{}", grp.name),
                sid: grp.sid.clone(),
                enabled: !deny_only,
                use_for_deny_only: deny_only,
            });
        }

        let privileges = Self::build_privileges(is_elevated);

        Self {
            token_id,
            user_sid: account.sid.clone(),
            username: account.username.clone(),
            domain,
            groups,
            privileges,
            session_id,
            elevation_type,
            is_elevated,
            token_type: TokenType::Primary,
            impersonation_level: ImpersonationLevel::Impersonation,
            integrity_sid,
            linked_token_id: None,
        }
    }

    fn build_privileges(elevated: bool) -> Vec<TokenPrivilege> {
        if elevated {
            vec![
                TokenPrivilege {
                    privilege: Privilege::SeShutdownPrivilege,
                    enabled: true,
                },
                TokenPrivilege {
                    privilege: Privilege::SeChangeNotifyPrivilege,
                    enabled: true,
                },
                TokenPrivilege {
                    privilege: Privilege::SeDebugPrivilege,
                    enabled: true,
                },
                TokenPrivilege {
                    privilege: Privilege::SeBackupPrivilege,
                    enabled: true,
                },
                TokenPrivilege {
                    privilege: Privilege::SeRestorePrivilege,
                    enabled: true,
                },
                TokenPrivilege {
                    privilege: Privilege::SeTakeOwnershipPrivilege,
                    enabled: true,
                },
            ]
        } else {
            vec![
                TokenPrivilege {
                    privilege: Privilege::SeShutdownPrivilege,
                    enabled: false,
                },
                TokenPrivilege {
                    privilege: Privilege::SeChangeNotifyPrivilege,
                    enabled: true,
                },
            ]
        }
    }

    /// Win32 `DuplicateTokenEx`: clones this token as a new primary or impersonation token.
    pub fn duplicate_token_ex(
        &self,
        new_token_type: TokenType,
        impersonation_level: ImpersonationLevel,
        new_token_id: u64,
    ) -> Self {
        let mut dup = self.clone();
        dup.token_id = new_token_id;
        dup.token_type = new_token_type;
        dup.impersonation_level = impersonation_level;
        dup
    }

    /// Win32 `CheckTokenMembership`: true only if `sid` is enabled and not deny-only.
    pub fn check_token_membership(&self, sid: &Sid) -> bool {
        self.groups
            .iter()
            .any(|g| &g.sid == sid && g.enabled && !g.use_for_deny_only)
    }

    pub fn has_privilege(&self, priv_kind: Privilege) -> bool {
        self.privileges
            .iter()
            .any(|p| p.privilege == priv_kind && p.enabled)
    }

    /// UAC elevation: converts a `Limited` admin token into its linked `Full` elevated token.
    pub fn elevate_token(
        &self,
        sam: &SamAccountStore,
        new_token_id: u64,
    ) -> Result<Self, SamError> {
        let is_system = self.user_sid.as_str() == SID_SYSTEM
            || self.user_sid.as_str() == SID_LOCAL_SERVICE
            || self.user_sid.as_str() == SID_NETWORK_SERVICE;
        if !is_system && !sam.is_member_of(&self.user_sid, "Administrators") {
            return Err(SamError::InvalidCredentials);
        }

        let mut elevated = self.clone();
        elevated.token_id = new_token_id;
        elevated.linked_token_id = Some(self.token_id);
        elevated.elevation_type = TokenElevationType::Full;
        elevated.is_elevated = true;
        elevated.integrity_sid = if is_system {
            Sid::new(SID_SYSTEM_MANDATORY_LEVEL)
        } else {
            Sid::new(SID_HIGH_MANDATORY_LEVEL)
        };
        for grp in &mut elevated.groups {
            if grp.sid.as_str() == SID_BUILTIN_ADMINISTRATORS {
                grp.enabled = true;
                grp.use_for_deny_only = false;
            }
        }
        elevated.privileges = Self::build_privileges(true);
        Ok(elevated)
    }
}

// ============================================================================
// 3. Per-User Profile & HKU / HKCU Registry Hive Isolation
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProfileLayout {
    /// NT 5.x (Windows 2000 / XP / Server 2003): `C:\Documents and Settings\<User>`
    DocumentsAndSettings,
    /// NT 6.x+ (Windows Vista / 7 / 8.1 / 10 / 11): `C:\Users\<User>`
    Users,
}

#[derive(Debug, Clone)]
pub struct UserProfile {
    pub sid: Sid,
    pub username: String,
    pub layout: ProfileLayout,
    pub profile_dir: String,
    pub directories: Vec<String>,
    pub ntuser_dat_path: String,
    pub loaded: bool,
}

/// Per-user registry hive (`HKEY_USERS\<SID>`).
#[derive(Debug, Clone)]
pub struct UserRegistryHive {
    pub sid: Sid,
    values: BTreeMap<String, BTreeMap<String, String>>,
}

impl UserRegistryHive {
    pub fn new(sid: Sid, profile_dir: &str, layout: ProfileLayout) -> Self {
        let mut hive = Self {
            sid,
            values: BTreeMap::new(),
        };
        let (docs, appdata, temp) = match layout {
            ProfileLayout::DocumentsAndSettings => (
                format!("{}\\My Documents", profile_dir),
                format!("{}\\Application Data", profile_dir),
                format!("{}\\Local Settings\\Temp", profile_dir),
            ),
            ProfileLayout::Users => (
                format!("{}\\Documents", profile_dir),
                format!("{}\\AppData\\Roaming", profile_dir),
                format!("{}\\AppData\\Local\\Temp", profile_dir),
            ),
        };
        hive.set("Environment", "TEMP", &temp);
        hive.set("Environment", "TMP", &temp);
        hive.set("Control Panel\\Desktop", "Wallpaper", "C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg");
        hive.set("Control Panel\\Desktop", "TileWallpaper", "0");
        hive.set(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
            "AppsUseLightTheme",
            "1",
        );
        hive.set(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders",
            "Desktop",
            &format!("{}\\Desktop", profile_dir),
        );
        hive.set(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders",
            "Personal",
            &docs,
        );
        hive.set(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders",
            "AppData",
            &appdata,
        );
        hive.set(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\RunMRU",
            "MRUList",
            "",
        );
        hive
    }

    pub fn get(&self, subkey: &str, name: &str) -> Option<&str> {
        self.values
            .get(&subkey.to_ascii_lowercase())?
            .get(&name.to_ascii_lowercase())
            .map(String::as_str)
    }

    pub fn set(&mut self, subkey: &str, name: &str, value: &str) {
        self.values
            .entry(subkey.to_ascii_lowercase())
            .or_default()
            .insert(name.to_ascii_lowercase(), value.to_string());
    }

    pub fn delete(&mut self, subkey: &str, name: &str) -> bool {
        self.values
            .get_mut(&subkey.to_ascii_lowercase())
            .and_then(|m| m.remove(&name.to_ascii_lowercase()))
            .is_some()
    }
}

/// Manages per-user profile directories, `HKU\<SID>` hives, and dynamic `HKCU` resolution.
#[derive(Debug, Clone)]
pub struct UserProfileManager {
    pub layout: ProfileLayout,
    pub computer_name: String,
    pub shared_profile_dirs: Vec<String>,
    profiles: BTreeMap<String, UserProfile>,
    hku_hives: BTreeMap<String, UserRegistryHive>,
    active_hkcu_sid: Option<Sid>,
}

impl UserProfileManager {
    pub fn new(layout: ProfileLayout, computer_name: &str) -> Self {
        let shared_profile_dirs = match layout {
            ProfileLayout::DocumentsAndSettings => vec![
                "C:\\Documents and Settings".to_string(),
                "C:\\Documents and Settings\\All Users".to_string(),
                "C:\\Documents and Settings\\All Users\\Desktop".to_string(),
                "C:\\Documents and Settings\\All Users\\Documents".to_string(),
                "C:\\Documents and Settings\\Default User".to_string(),
            ],
            ProfileLayout::Users => vec![
                "C:\\Users".to_string(),
                "C:\\Users\\Public".to_string(),
                "C:\\Users\\Public\\Desktop".to_string(),
                "C:\\Users\\Public\\Documents".to_string(),
                "C:\\Users\\Public\\Downloads".to_string(),
                "C:\\Users\\Default".to_string(),
            ],
        };
        Self {
            layout,
            computer_name: computer_name.to_string(),
            shared_profile_dirs,
            profiles: BTreeMap::new(),
            hku_hives: BTreeMap::new(),
            active_hkcu_sid: None,
        }
    }

    pub fn profile_path_for(username: &str, layout: ProfileLayout) -> String {
        match layout {
            ProfileLayout::DocumentsAndSettings => {
                format!("C:\\Documents and Settings\\{}", username)
            }
            ProfileLayout::Users => format!("C:\\Users\\{}", username),
        }
    }

    pub fn ensure_profile(&mut self, sid: &Sid, username: &str) -> &UserProfile {
        let key = sid.as_str().to_string();
        if !self.profiles.contains_key(&key) {
            let profile_dir = Self::profile_path_for(username, self.layout);
            let directories = match self.layout {
                ProfileLayout::DocumentsAndSettings => vec![
                    profile_dir.clone(),
                    format!("{}\\Desktop", profile_dir),
                    format!("{}\\My Documents", profile_dir),
                    format!("{}\\Application Data", profile_dir),
                    format!("{}\\Local Settings", profile_dir),
                    format!("{}\\Local Settings\\Application Data", profile_dir),
                    format!("{}\\Local Settings\\Temp", profile_dir),
                    format!("{}\\Start Menu", profile_dir),
                ],
                ProfileLayout::Users => vec![
                    profile_dir.clone(),
                    format!("{}\\Desktop", profile_dir),
                    format!("{}\\Documents", profile_dir),
                    format!("{}\\Downloads", profile_dir),
                    format!("{}\\AppData", profile_dir),
                    format!("{}\\AppData\\Roaming", profile_dir),
                    format!("{}\\AppData\\Local", profile_dir),
                    format!("{}\\AppData\\Local\\Temp", profile_dir),
                ],
            };
            let ntuser_dat_path = format!("{}\\NTUSER.DAT", profile_dir);
            let profile = UserProfile {
                sid: sid.clone(),
                username: username.to_string(),
                layout: self.layout,
                profile_dir: profile_dir.clone(),
                directories,
                ntuser_dat_path,
                loaded: true,
            };
            self.profiles.insert(key.clone(), profile);
            self.hku_hives.insert(
                key.clone(),
                UserRegistryHive::new(sid.clone(), &profile_dir, self.layout),
            );
        } else if let Some(p) = self.profiles.get_mut(&key) {
            p.loaded = true;
        }
        self.profiles.get(&key).expect("profile ensured")
    }

    pub fn unload_profile(&mut self, sid: &Sid) {
        if let Some(p) = self.profiles.get_mut(sid.as_str()) {
            p.loaded = false;
        }
    }

    pub fn get_profile(&self, sid: &Sid) -> Option<&UserProfile> {
        self.profiles.get(sid.as_str())
    }

    pub fn get_user_profile_directory(&self, sid: &Sid) -> Option<&str> {
        self.profiles
            .get(sid.as_str())
            .map(|p| p.profile_dir.as_str())
    }

    pub fn bind_hkcu(&mut self, sid: Option<Sid>) {
        self.active_hkcu_sid = sid;
    }

    pub fn active_hkcu_sid(&self) -> Option<&Sid> {
        self.active_hkcu_sid.as_ref()
    }

    pub fn hkcu_get(&self, subkey: &str, name: &str) -> Option<&str> {
        let sid = self.active_hkcu_sid.as_ref()?;
        self.hku_get(sid, subkey, name)
    }

    pub fn hkcu_set(&mut self, subkey: &str, name: &str, value: &str) -> Result<(), String> {
        let sid = self
            .active_hkcu_sid
            .clone()
            .ok_or_else(|| "No active user session bound to HKCU".to_string())?;
        self.hku_set(&sid, subkey, name, value)
    }

    pub fn hku_get(&self, sid: &Sid, subkey: &str, name: &str) -> Option<&str> {
        self.hku_hives.get(sid.as_str())?.get(subkey, name)
    }

    pub fn hku_set(
        &mut self,
        sid: &Sid,
        subkey: &str,
        name: &str,
        value: &str,
    ) -> Result<(), String> {
        let hive = self
            .hku_hives
            .get_mut(sid.as_str())
            .ok_or_else(|| format!("HKU hive not loaded for SID {}", sid))?;
        hive.set(subkey, name, value);
        Ok(())
    }

    /// Win32 `CreateEnvironmentBlock`: produces the authentic per-user environment block.
    pub fn create_environment_block(
        &self,
        sid: &Sid,
        layout: ProfileLayout,
    ) -> BTreeMap<String, String> {
        let username = self
            .profiles
            .get(sid.as_str())
            .map(|p| p.username.as_str())
            .unwrap_or("User");
        let profile_dir = Self::profile_path_for(username, layout);
        let homepath = profile_dir
            .strip_prefix("C:")
            .unwrap_or(&profile_dir)
            .to_string();

        let (appdata, localappdata, temp, shared_key, shared_val) = match layout {
            ProfileLayout::DocumentsAndSettings => (
                format!("{}\\Application Data", profile_dir),
                format!("{}\\Local Settings\\Application Data", profile_dir),
                format!("{}\\Local Settings\\Temp", profile_dir),
                "ALLUSERSPROFILE",
                "C:\\Documents and Settings\\All Users",
            ),
            ProfileLayout::Users => (
                format!("{}\\AppData\\Roaming", profile_dir),
                format!("{}\\AppData\\Local", profile_dir),
                format!("{}\\AppData\\Local\\Temp", profile_dir),
                "PUBLIC",
                "C:\\Users\\Public",
            ),
        };

        let mut env = BTreeMap::new();
        env.insert("USERNAME".to_string(), username.to_string());
        env.insert("USERDOMAIN".to_string(), self.computer_name.clone());
        env.insert("COMPUTERNAME".to_string(), self.computer_name.clone());
        env.insert("USERPROFILE".to_string(), profile_dir);
        env.insert("HOMEDRIVE".to_string(), "C:".to_string());
        env.insert("HOMEPATH".to_string(), homepath);
        env.insert("APPDATA".to_string(), appdata);
        env.insert("LOCALAPPDATA".to_string(), localappdata);
        env.insert("TEMP".to_string(), temp.clone());
        env.insert("TMP".to_string(), temp);
        env.insert(shared_key.to_string(), shared_val.to_string());
        if layout == ProfileLayout::Users {
            env.insert("ALLUSERSPROFILE".to_string(), "C:\\ProgramData".to_string());
        }
        env
    }
}

// ============================================================================
// 4. Terminal Services / Session 0 Isolation & Fast User Switching
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WtsSessionState {
    Active,
    Connected,
    Disconnected,
    Locked,
    Init,
}

impl WtsSessionState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Active => "Active",
            Self::Connected => "Conn",
            Self::Disconnected => "Disc",
            Self::Locked => "Locked",
            Self::Init => "Init",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopKind {
    Default,
    Winlogon,
    ScreenSaver,
}

#[derive(Debug, Clone)]
pub struct WindowStation {
    pub name: String,
    pub desktops: Vec<DesktopKind>,
    pub active_desktop: DesktopKind,
}

impl WindowStation {
    pub fn interactive() -> Self {
        Self {
            name: "WinSta0".to_string(),
            desktops: vec![
                DesktopKind::Default,
                DesktopKind::Winlogon,
                DesktopKind::ScreenSaver,
            ],
            active_desktop: DesktopKind::Default,
        }
    }

    pub fn services() -> Self {
        Self {
            name: "Service-0x0-3e7$".to_string(),
            desktops: vec![DesktopKind::Default],
            active_desktop: DesktopKind::Default,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SessionProcess {
    pub pid: u32,
    pub image_name: String,
    pub session_id: u32,
    pub user_sid: Sid,
    pub username: String,
    pub command_line: String,
}

#[derive(Debug, Clone)]
pub struct UserSession {
    pub session_id: u32,
    pub win_station_name: String,
    pub state: WtsSessionState,
    pub window_station: WindowStation,
    pub token: AccessToken,
    pub processes: Vec<SessionProcess>,
    pub clipboard: String,
    pub hkcu_sid: Sid,
    pub logon_tick: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsSessionInfo {
    pub session_id: u32,
    pub win_station_name: String,
    pub username: String,
    pub user_sid: Sid,
    pub state: WtsSessionState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionError {
    Sam(SamError),
    SessionNotFound(u32),
    Session0Protected,
    SessionLocked(u32),
}

impl From<SamError> for SessionError {
    fn from(err: SamError) -> Self {
        Self::Sam(err)
    }
}

impl fmt::Display for SessionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sam(e) => write!(f, "{}", e),
            Self::SessionNotFound(id) => write!(f, "Session {} does not exist.", id),
            Self::Session0Protected => {
                write!(f, "Session 0 is reserved for non-interactive system services.")
            }
            Self::SessionLocked(id) => write!(f, "Session {} is locked.", id),
        }
    }
}

/// Terminal Services / Local Session Manager (`lsm.exe`) orchestrator.
#[derive(Debug, Clone)]
pub struct MultiUserSessionManager {
    pub sam: SamAccountStore,
    pub profiles: UserProfileManager,
    sessions: BTreeMap<u32, UserSession>,
    active_console_session_id: Option<u32>,
    next_session_id: u32,
    next_pid: u32,
    next_token_id: u64,
    tick: u64,
    pub uac_enabled: bool,
}

impl Default for MultiUserSessionManager {
    fn default() -> Self {
        Self::new(ProfileLayout::Users)
    }
}

impl MultiUserSessionManager {
    pub fn new(layout: ProfileLayout) -> Self {
        let sam = SamAccountStore::new();
        let profiles = UserProfileManager::new(layout, &sam.computer_name);
        let mut mgr = Self {
            sam,
            profiles,
            sessions: BTreeMap::new(),
            active_console_session_id: None,
            next_session_id: 1,
            next_pid: 400,
            next_token_id: 1,
            tick: 1,
            uac_enabled: layout == ProfileLayout::Users,
        };
        mgr.init_session_0();
        mgr
    }

    fn alloc_pid(&mut self) -> u32 {
        let pid = self.next_pid;
        self.next_pid += 4;
        pid
    }

    fn alloc_token_id(&mut self) -> u64 {
        let id = self.next_token_id;
        self.next_token_id += 1;
        id
    }

    fn init_session_0(&mut self) {
        let sys_acct = self
            .sam
            .get_user("SYSTEM")
            .expect("SYSTEM account must exist")
            .clone();
        let local_svc = self
            .sam
            .get_user("LOCAL SERVICE")
            .expect("LOCAL SERVICE must exist")
            .clone();
        let net_svc = self
            .sam
            .get_user("NETWORK SERVICE")
            .expect("NETWORK SERVICE must exist")
            .clone();

        let tok_id = self.alloc_token_id();
        let sys_token = AccessToken::create_for_account(&sys_acct, &self.sam, 0, false, tok_id);

        let mut procs = Vec::new();
        for (image, cmd, acct) in [
            ("smss.exe", "\\SystemRoot\\System32\\smss.exe", &sys_acct),
            ("csrss.exe", "C:\\Windows\\System32\\csrss.exe ObjectDirectory=\\Windows", &sys_acct),
            ("wininit.exe", "C:\\Windows\\System32\\wininit.exe", &sys_acct),
            ("services.exe", "C:\\Windows\\System32\\services.exe", &sys_acct),
            ("lsass.exe", "C:\\Windows\\System32\\lsass.exe", &sys_acct),
            ("svchost.exe", "C:\\Windows\\System32\\svchost.exe -k LocalService", &local_svc),
            ("svchost.exe", "C:\\Windows\\System32\\svchost.exe -k NetworkService", &net_svc),
        ] {
            let pid = self.alloc_pid();
            procs.push(SessionProcess {
                pid,
                image_name: image.to_string(),
                session_id: 0,
                user_sid: acct.sid.clone(),
                username: acct.username.clone(),
                command_line: cmd.to_string(),
            });
        }

        let session0 = UserSession {
            session_id: 0,
            win_station_name: "Services".to_string(),
            state: WtsSessionState::Disconnected,
            window_station: WindowStation::services(),
            token: sys_token,
            processes: procs,
            clipboard: String::new(),
            hkcu_sid: sys_acct.sid,
            logon_tick: self.tick,
        };
        self.sessions.insert(0, session0);
    }

    /// Win32 `LogonUserW`: authenticates a user, creates an isolated interactive
    /// session `1..N`, loads their profile and `HKU\<SID>`, and switches the active
    /// console to the new session (disconnecting any prior console session cleanly).
    pub fn logon_user_w(
        &mut self,
        username: &str,
        _domain: &str,
        password: &str,
    ) -> Result<u32, SessionError> {
        let account = self.sam.authenticate(username, password)?.clone();
        if account.account_type == SamAccountType::SystemService {
            return Err(SessionError::Session0Protected);
        }

        let session_id = self.next_session_id;
        self.next_session_id += 1;
        self.tick += 1;

        let tok_id = self.alloc_token_id();
        let token = AccessToken::create_for_account(
            &account,
            &self.sam,
            session_id,
            self.uac_enabled,
            tok_id,
        );

        self.profiles.ensure_profile(&account.sid, &account.username);

        // Disconnect any currently active console session without killing its processes
        if let Some(prev_id) = self.active_console_session_id {
            if let Some(prev) = self.sessions.get_mut(&prev_id) {
                if prev.state == WtsSessionState::Active {
                    prev.state = WtsSessionState::Disconnected;
                }
                prev.win_station_name.clear();
            }
        }

        let csrss_pid = self.alloc_pid();
        let winlogon_pid = self.alloc_pid();
        let explorer_pid = self.alloc_pid();
        let sys_sid = Sid::new(SID_SYSTEM);

        let processes = vec![
            SessionProcess {
                pid: csrss_pid,
                image_name: "csrss.exe".to_string(),
                session_id,
                user_sid: sys_sid.clone(),
                username: "SYSTEM".to_string(),
                command_line: "C:\\Windows\\System32\\csrss.exe".to_string(),
            },
            SessionProcess {
                pid: winlogon_pid,
                image_name: "winlogon.exe".to_string(),
                session_id,
                user_sid: sys_sid,
                username: "SYSTEM".to_string(),
                command_line: "C:\\Windows\\System32\\winlogon.exe".to_string(),
            },
            SessionProcess {
                pid: explorer_pid,
                image_name: "explorer.exe".to_string(),
                session_id,
                user_sid: account.sid.clone(),
                username: account.username.clone(),
                command_line: "C:\\Windows\\explorer.exe".to_string(),
            },
        ];

        let session = UserSession {
            session_id,
            win_station_name: "Console".to_string(),
            state: WtsSessionState::Active,
            window_station: WindowStation::interactive(),
            token,
            processes,
            clipboard: String::new(),
            hkcu_sid: account.sid.clone(),
            logon_tick: self.tick,
        };

        self.sessions.insert(session_id, session);
        self.active_console_session_id = Some(session_id);
        self.profiles.bind_hkcu(Some(account.sid));
        Ok(session_id)
    }

    /// Fast User Switching: disconnects the currently active interactive session
    /// (preserving all of its processes, desktop, and clipboard) and activates
    /// `target_session_id`, rebinding `HKCU` to the target user's SID.
    pub fn switch_active_session(&mut self, target_session_id: u32) -> Result<(), SessionError> {
        if target_session_id == 0 {
            return Err(SessionError::Session0Protected);
        }
        if !self.sessions.contains_key(&target_session_id) {
            return Err(SessionError::SessionNotFound(target_session_id));
        }

        if let Some(prev_id) = self.active_console_session_id {
            if prev_id != target_session_id {
                if let Some(prev) = self.sessions.get_mut(&prev_id) {
                    if prev.state == WtsSessionState::Active {
                        prev.state = WtsSessionState::Disconnected;
                    }
                    prev.win_station_name.clear();
                }
            }
        }

        let target_sid = {
            let target = self
                .sessions
                .get_mut(&target_session_id)
                .ok_or(SessionError::SessionNotFound(target_session_id))?;
            target.win_station_name = "Console".to_string();
            if target.state != WtsSessionState::Locked {
                target.state = WtsSessionState::Active;
                target.window_station.active_desktop = DesktopKind::Default;
            }
            target.hkcu_sid.clone()
        };

        self.active_console_session_id = Some(target_session_id);
        self.profiles.bind_hkcu(Some(target_sid));
        Ok(())
    }

    /// Locks an interactive session and switches its window station to the `Winlogon` desktop.
    pub fn lock_session(&mut self, session_id: u32) -> Result<(), SessionError> {
        if session_id == 0 {
            return Err(SessionError::Session0Protected);
        }
        let session = self
            .sessions
            .get_mut(&session_id)
            .ok_or(SessionError::SessionNotFound(session_id))?;
        session.state = WtsSessionState::Locked;
        session.window_station.active_desktop = DesktopKind::Winlogon;
        Ok(())
    }

    /// Unlocks a locked session after verifying the session owner's credentials in SAM.
    pub fn unlock_session(
        &mut self,
        session_id: u32,
        password: &str,
    ) -> Result<(), SessionError> {
        if session_id == 0 {
            return Err(SessionError::Session0Protected);
        }
        let username = self
            .sessions
            .get(&session_id)
            .ok_or(SessionError::SessionNotFound(session_id))?
            .token
            .username
            .clone();
        self.sam.authenticate(&username, password)?;

        let is_console = self.active_console_session_id == Some(session_id);
        let session = self
            .sessions
            .get_mut(&session_id)
            .ok_or(SessionError::SessionNotFound(session_id))?;
        session.state = if is_console {
            WtsSessionState::Active
        } else {
            WtsSessionState::Disconnected
        };
        session.window_station.active_desktop = DesktopKind::Default;
        Ok(())
    }

    /// Logs off an interactive session, terminating its processes and unloading its
    /// profile if no other session holds a reference to that user's SID.
    pub fn logoff_session(&mut self, session_id: u32) -> Result<(), SessionError> {
        if session_id == 0 {
            return Err(SessionError::Session0Protected);
        }
        let removed = self
            .sessions
            .remove(&session_id)
            .ok_or(SessionError::SessionNotFound(session_id))?;

        let sid_still_in_use = self
            .sessions
            .values()
            .any(|s| s.session_id != 0 && s.hkcu_sid == removed.hkcu_sid);
        if !sid_still_in_use {
            self.profiles.unload_profile(&removed.hkcu_sid);
        }

        if self.active_console_session_id == Some(session_id) {
            self.active_console_session_id = None;
            self.profiles.bind_hkcu(None);
        }
        Ok(())
    }

    /// Win32 `WTSEnumerateSessionsW`.
    pub fn wts_enumerate_sessions(&self) -> Vec<WtsSessionInfo> {
        self.sessions
            .values()
            .map(|s| WtsSessionInfo {
                session_id: s.session_id,
                win_station_name: s.win_station_name.clone(),
                username: if s.session_id == 0 {
                    String::new()
                } else {
                    s.token.username.clone()
                },
                user_sid: s.token.user_sid.clone(),
                state: s.state,
            })
            .collect()
    }

    /// Win32 `WTSQueryUserToken`.
    pub fn wts_query_user_token(&self, session_id: u32) -> Result<&AccessToken, SessionError> {
        self.sessions
            .get(&session_id)
            .map(|s| &s.token)
            .ok_or(SessionError::SessionNotFound(session_id))
    }

    /// Win32 `GetUserProfileDirectoryW` for a given session's logged-on user.
    pub fn get_user_profile_directory_w(&self, session_id: u32) -> Result<&str, SessionError> {
        let session = self
            .sessions
            .get(&session_id)
            .ok_or(SessionError::SessionNotFound(session_id))?;
        self.profiles
            .get_user_profile_directory(&session.token.user_sid)
            .ok_or(SessionError::SessionNotFound(session_id))
    }

    /// Win32 `CreateProcessWithLogonW` (`runas`): authenticates another user and
    /// spawns a process running under that user's SID inside `target_session_id`.
    pub fn create_process_with_logon_w(
        &mut self,
        username: &str,
        _domain: &str,
        password: &str,
        application_name: &str,
        command_line: &str,
        target_session_id: u32,
    ) -> Result<SessionProcess, SessionError> {
        if target_session_id == 0 {
            return Err(SessionError::Session0Protected);
        }
        if !self.sessions.contains_key(&target_session_id) {
            return Err(SessionError::SessionNotFound(target_session_id));
        }
        let account = self.sam.authenticate(username, password)?.clone();
        self.profiles.ensure_profile(&account.sid, &account.username);

        let pid = self.alloc_pid();
        let proc_entry = SessionProcess {
            pid,
            image_name: application_name.to_string(),
            session_id: target_session_id,
            user_sid: account.sid,
            username: account.username,
            command_line: command_line.to_string(),
        };
        if let Some(session) = self.sessions.get_mut(&target_session_id) {
            session.processes.push(proc_entry.clone());
        }
        Ok(proc_entry)
    }

    pub fn active_console_session_id(&self) -> Option<u32> {
        self.active_console_session_id
    }

    pub fn active_session(&self) -> Option<&UserSession> {
        let id = self.active_console_session_id?;
        self.sessions.get(&id)
    }

    pub fn session(&self, session_id: u32) -> Option<&UserSession> {
        self.sessions.get(&session_id)
    }

    pub fn session_mut(&mut self, session_id: u32) -> Option<&mut UserSession> {
        self.sessions.get_mut(&session_id)
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sam_builtin_accounts_and_sids() {
        let sam = SamAccountStore::new();
        assert_eq!(sam.machine_sid, MACHINE_SID);

        let sys = sam.get_user("SYSTEM").expect("SYSTEM");
        assert_eq!(sys.sid.as_str(), SID_SYSTEM);
        assert_eq!(sys.account_type, SamAccountType::SystemService);

        let ls = sam.get_user("LOCAL SERVICE").expect("LOCAL SERVICE");
        assert_eq!(ls.sid.as_str(), SID_LOCAL_SERVICE);

        let ns = sam.get_user("NETWORK SERVICE").expect("NETWORK SERVICE");
        assert_eq!(ns.sid.as_str(), SID_NETWORK_SERVICE);

        let admin = sam.get_user("Administrator").expect("Administrator");
        assert_eq!(admin.rid, 500);
        assert_eq!(admin.sid.as_str(), format!("{}-500", MACHINE_SID));
        assert!(admin.enabled);
        assert!(sam.is_member_of(&admin.sid, "Administrators"));

        let guest = sam.get_user("Guest").expect("Guest");
        assert_eq!(guest.rid, 501);
        assert!(!guest.enabled);
        assert!(sam.is_member_of(&guest.sid, "Guests"));

        let user = sam.get_user("User").expect("User");
        assert_eq!(user.rid, 1001);
        assert!(sam.is_member_of(&user.sid, "Users"));
    }

    #[test]
    fn test_sam_crud_and_builtin_delete_rejection() {
        let mut sam = SamAccountStore::new();
        let alice = sam
            .create_user("Alice", "S3cret!", "Alice Smith", false)
            .expect("create Alice")
            .clone();
        assert_eq!(alice.rid, 1002);
        assert!(sam.is_member_of(&alice.sid, "Users"));
        assert!(!sam.is_member_of(&alice.sid, "Administrators"));

        // Duplicate creation rejected (case-insensitive)
        assert_eq!(
            sam.create_user("alice", "other", "", false).unwrap_err(),
            SamError::UserAlreadyExists("alice".to_string())
        );

        // Built-in accounts (RID < 1000) cannot be deleted
        assert!(matches!(
            sam.delete_user("Administrator"),
            Err(SamError::CannotDeleteBuiltinAccount(_))
        ));
        assert!(matches!(
            sam.delete_user("Guest"),
            Err(SamError::CannotDeleteBuiltinAccount(_))
        ));
        assert!(matches!(
            sam.delete_user("SYSTEM"),
            Err(SamError::CannotDeleteBuiltinAccount(_))
        ));

        // Add/remove group membership
        sam.add_to_group("Alice", "Remote Desktop Users").unwrap();
        assert!(sam.is_member_of(&alice.sid, "Remote Desktop Users"));
        sam.remove_from_group("Alice", "Remote Desktop Users").unwrap();
        assert!(!sam.is_member_of(&alice.sid, "Remote Desktop Users"));

        // User-created account can be deleted cleanly
        sam.delete_user("Alice").unwrap();
        assert!(sam.get_user("Alice").is_none());
    }

    #[test]
    fn test_sam_salted_password_authentication_and_disable() {
        let mut sam = SamAccountStore::new();
        sam.create_user("Bob", "hunter2", "Bob Jones", false).unwrap();
        sam.create_user("Carol", "hunter2", "Carol Lee", false).unwrap();

        let bob = sam.get_user("Bob").unwrap();
        let carol = sam.get_user("Carol").unwrap();
        // Same password yields distinct salted hashes
        assert_ne!(bob.password_salt(), carol.password_salt());
        assert_ne!(bob.password_digest(), carol.password_digest());

        assert!(sam.authenticate("Bob", "hunter2").is_ok());
        assert_eq!(
            sam.authenticate("Bob", "wrong").unwrap_err(),
            SamError::InvalidCredentials
        );

        // Password change updates salt and digest
        sam.set_password("Bob", "newpass99").unwrap();
        assert_eq!(
            sam.authenticate("Bob", "hunter2").unwrap_err(),
            SamError::InvalidCredentials
        );
        assert!(sam.authenticate("Bob", "newpass99").is_ok());

        // Disabled accounts are rejected even with valid password
        sam.set_enabled("Bob", false).unwrap();
        assert_eq!(
            sam.authenticate("Bob", "newpass99").unwrap_err(),
            SamError::AccountDisabled("Bob".to_string())
        );
    }

    #[test]
    fn test_uac_split_token_and_elevation() {
        let mut sam = SamAccountStore::new();
        sam.create_user("AdminUser", "pass", "Admin User", true).unwrap();
        sam.create_user("StdUser", "pass", "Standard User", false).unwrap();

        let admin_acct = sam.get_user("AdminUser").unwrap();
        let limited = AccessToken::create_for_account(admin_acct, &sam, 1, true, 10);
        assert_eq!(limited.elevation_type, TokenElevationType::Limited);
        assert!(!limited.is_elevated);
        assert_eq!(limited.integrity_sid.as_str(), SID_MEDIUM_MANDATORY_LEVEL);
        // Administrators group is deny-only in limited token
        assert!(!limited.check_token_membership(&Sid::new(SID_BUILTIN_ADMINISTRATORS)));
        assert!(limited.check_token_membership(&Sid::new(SID_BUILTIN_USERS)));
        assert!(!limited.has_privilege(Privilege::SeDebugPrivilege));
        assert!(limited.has_privilege(Privilege::SeChangeNotifyPrivilege));

        // Elevate via UAC
        let full = limited.elevate_token(&sam, 11).expect("elevate admin");
        assert_eq!(full.elevation_type, TokenElevationType::Full);
        assert!(full.is_elevated);
        assert_eq!(full.linked_token_id, Some(10));
        assert_eq!(full.integrity_sid.as_str(), SID_HIGH_MANDATORY_LEVEL);
        assert!(full.check_token_membership(&Sid::new(SID_BUILTIN_ADMINISTRATORS)));
        assert!(full.has_privilege(Privilege::SeDebugPrivilege));
        assert!(full.has_privilege(Privilege::SeBackupPrivilege));

        // DuplicateTokenEx preserves membership and changes token type/impersonation level
        let imp = full.duplicate_token_ex(
            TokenType::Impersonation,
            ImpersonationLevel::Delegation,
            12,
        );
        assert_eq!(imp.token_type, TokenType::Impersonation);
        assert_eq!(imp.impersonation_level, ImpersonationLevel::Delegation);
        assert!(imp.check_token_membership(&Sid::new(SID_BUILTIN_ADMINISTRATORS)));

        // Standard user cannot elevate
        let std_acct = sam.get_user("StdUser").unwrap();
        let std_tok = AccessToken::create_for_account(std_acct, &sam, 1, true, 13);
        assert_eq!(std_tok.elevation_type, TokenElevationType::Default);
        assert_eq!(
            std_tok.elevate_token(&sam, 14).unwrap_err(),
            SamError::InvalidCredentials
        );
    }

    #[test]
    fn test_profile_layout_xp_vs_win10_and_environment_blocks() {
        let sid = Sid::from_machine_rid(MACHINE_SID, 1002);

        let mut xp_mgr = UserProfileManager::new(ProfileLayout::DocumentsAndSettings, "XPBOX");
        let xp_prof = xp_mgr.ensure_profile(&sid, "Alice");
        assert_eq!(xp_prof.profile_dir, "C:\\Documents and Settings\\Alice");
        assert_eq!(
            xp_prof.ntuser_dat_path,
            "C:\\Documents and Settings\\Alice\\NTUSER.DAT"
        );
        assert!(xp_prof
            .directories
            .contains(&"C:\\Documents and Settings\\Alice\\My Documents".to_string()));
        assert!(xp_mgr
            .shared_profile_dirs
            .contains(&"C:\\Documents and Settings\\All Users".to_string()));

        let xp_env = xp_mgr.create_environment_block(&sid, ProfileLayout::DocumentsAndSettings);
        assert_eq!(xp_env.get("USERPROFILE").map(String::as_str), Some("C:\\Documents and Settings\\Alice"));
        assert_eq!(xp_env.get("HOMEPATH").map(String::as_str), Some("\\Documents and Settings\\Alice"));
        assert_eq!(xp_env.get("ALLUSERSPROFILE").map(String::as_str), Some("C:\\Documents and Settings\\All Users"));

        let mut w10_mgr = UserProfileManager::new(ProfileLayout::Users, "WIN10BOX");
        let w10_prof = w10_mgr.ensure_profile(&sid, "Alice");
        assert_eq!(w10_prof.profile_dir, "C:\\Users\\Alice");
        assert!(w10_prof
            .directories
            .contains(&"C:\\Users\\Alice\\Downloads".to_string()));
        assert!(w10_prof
            .directories
            .contains(&"C:\\Users\\Alice\\AppData\\Local\\Temp".to_string()));
        assert!(w10_mgr
            .shared_profile_dirs
            .contains(&"C:\\Users\\Public".to_string()));

        let w10_env = w10_mgr.create_environment_block(&sid, ProfileLayout::Users);
        assert_eq!(w10_env.get("USERNAME").map(String::as_str), Some("Alice"));
        assert_eq!(w10_env.get("USERPROFILE").map(String::as_str), Some("C:\\Users\\Alice"));
        assert_eq!(w10_env.get("APPDATA").map(String::as_str), Some("C:\\Users\\Alice\\AppData\\Roaming"));
        assert_eq!(w10_env.get("LOCALAPPDATA").map(String::as_str), Some("C:\\Users\\Alice\\AppData\\Local"));
        assert_eq!(w10_env.get("PUBLIC").map(String::as_str), Some("C:\\Users\\Public"));
    }

    #[test]
    fn test_session_0_isolation_and_protection() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        let s0 = mgr.session(0).expect("Session 0 must always exist");
        assert_eq!(s0.win_station_name, "Services");
        assert_eq!(s0.token.user_sid.as_str(), SID_SYSTEM);

        let names: Vec<&str> = s0.processes.iter().map(|p| p.image_name.as_str()).collect();
        for expected in ["smss.exe", "csrss.exe", "wininit.exe", "services.exe", "lsass.exe", "svchost.exe"] {
            assert!(names.contains(&expected), "Session 0 missing {}", expected);
        }

        // Cannot switch to, lock, unlock, logoff, or runas into Session 0
        assert_eq!(mgr.switch_active_session(0), Err(SessionError::Session0Protected));
        assert_eq!(mgr.lock_session(0), Err(SessionError::Session0Protected));
        assert_eq!(mgr.unlock_session(0, ""), Err(SessionError::Session0Protected));
        assert_eq!(mgr.logoff_session(0), Err(SessionError::Session0Protected));
        assert_eq!(
            mgr.create_process_with_logon_w("User", "VIBEOS", "", "cmd.exe", "cmd.exe", 0)
                .unwrap_err(),
            SessionError::Session0Protected
        );
    }

    #[test]
    fn test_fast_user_switching_and_hkcu_isolation() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        mgr.sam.create_user("Alice", "alicepw", "Alice", false).unwrap();
        mgr.sam.create_user("Bob", "bobpw", "Bob", true).unwrap();

        let s_alice = mgr.logon_user_w("Alice", "VIBEOS", "alicepw").unwrap();
        assert_eq!(s_alice, 1);
        assert_eq!(mgr.active_console_session_id(), Some(1));
        mgr.profiles
            .hkcu_set("Control Panel\\Desktop", "Wallpaper", "C:\\Users\\Alice\\aurora.jpg")
            .unwrap();
        mgr.session_mut(s_alice).unwrap().clipboard = "Alice secret clip".to_string();

        // Log on Bob in Session 2 -> Alice's Session 1 disconnects, stays alive
        let s_bob = mgr.logon_user_w("Bob", "VIBEOS", "bobpw").unwrap();
        assert_eq!(s_bob, 2);
        assert_eq!(mgr.active_console_session_id(), Some(2));
        assert_eq!(mgr.session(s_alice).unwrap().state, WtsSessionState::Disconnected);
        assert!(!mgr.session(s_alice).unwrap().processes.is_empty());

        // HKCU now points to Bob, completely isolated from Alice
        assert_ne!(
            mgr.profiles.hkcu_get("Control Panel\\Desktop", "Wallpaper"),
            Some("C:\\Users\\Alice\\aurora.jpg")
        );
        mgr.profiles
            .hkcu_set("Control Panel\\Desktop", "Wallpaper", "C:\\Users\\Bob\\bliss.bmp")
            .unwrap();
        mgr.session_mut(s_bob).unwrap().clipboard = "Bob clip".to_string();

        // Fast User Switch back to Alice
        mgr.switch_active_session(s_alice).unwrap();
        assert_eq!(mgr.active_console_session_id(), Some(s_alice));
        assert_eq!(mgr.session(s_alice).unwrap().state, WtsSessionState::Active);
        assert_eq!(mgr.session(s_bob).unwrap().state, WtsSessionState::Disconnected);
        assert_eq!(
            mgr.profiles.hkcu_get("Control Panel\\Desktop", "Wallpaper"),
            Some("C:\\Users\\Alice\\aurora.jpg")
        );
        assert_eq!(mgr.session(s_alice).unwrap().clipboard, "Alice secret clip");
        assert_eq!(mgr.session(s_bob).unwrap().clipboard, "Bob clip");
    }

    #[test]
    fn test_lock_and_unlock_session() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        mgr.sam.create_user("Alice", "pw123", "Alice", false).unwrap();
        let sid = mgr.logon_user_w("Alice", "VIBEOS", "pw123").unwrap();

        mgr.lock_session(sid).unwrap();
        let s = mgr.session(sid).unwrap();
        assert_eq!(s.state, WtsSessionState::Locked);
        assert_eq!(s.window_station.active_desktop, DesktopKind::Winlogon);

        // Wrong password fails unlock
        assert_eq!(
            mgr.unlock_session(sid, "wrong"),
            Err(SessionError::Sam(SamError::InvalidCredentials))
        );
        assert_eq!(mgr.session(sid).unwrap().state, WtsSessionState::Locked);

        // Correct password restores Active state and Default desktop
        mgr.unlock_session(sid, "pw123").unwrap();
        let s = mgr.session(sid).unwrap();
        assert_eq!(s.state, WtsSessionState::Active);
        assert_eq!(s.window_station.active_desktop, DesktopKind::Default);
    }

    #[test]
    fn test_logoff_cleanup_and_profile_unload() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        mgr.sam.create_user("Alice", "pw", "Alice", false).unwrap();
        let alice_sid = mgr.sam.get_user("Alice").unwrap().sid.clone();

        let s1 = mgr.logon_user_w("Alice", "VIBEOS", "pw").unwrap();
        assert!(mgr.profiles.get_profile(&alice_sid).unwrap().loaded);

        mgr.logoff_session(s1).unwrap();
        assert!(mgr.session(s1).is_none());
        assert_eq!(mgr.active_console_session_id(), None);
        assert_eq!(mgr.profiles.active_hkcu_sid(), None);
        assert!(!mgr.profiles.get_profile(&alice_sid).unwrap().loaded);
    }

    #[test]
    fn test_wts_enumeration_query_token_and_profile_dir() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        let s1 = mgr.logon_user_w("User", "VIBEOS", "").unwrap();

        let sessions = mgr.wts_enumerate_sessions();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].session_id, 0);
        assert_eq!(sessions[0].win_station_name, "Services");
        assert_eq!(sessions[1].session_id, s1);
        assert_eq!(sessions[1].username, "User");
        assert_eq!(sessions[1].state, WtsSessionState::Active);

        let tok = mgr.wts_query_user_token(s1).unwrap();
        assert_eq!(tok.username, "User");
        assert_eq!(tok.session_id, s1);

        let dir = mgr.get_user_profile_directory_w(s1).unwrap();
        assert_eq!(dir, "C:\\Users\\User");
    }

    #[test]
    fn test_create_process_with_logon_w_runas() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        mgr.sam.create_user("Alice", "alicepw", "Alice", false).unwrap();
        mgr.sam.create_user("Admin2", "adminpw", "Admin2", true).unwrap();

        let s1 = mgr.logon_user_w("Alice", "VIBEOS", "alicepw").unwrap();

        // Wrong password rejected
        assert_eq!(
            mgr.create_process_with_logon_w(
                "Admin2",
                "VIBEOS",
                "bad",
                "cmd.exe",
                "cmd.exe",
                s1
            )
            .unwrap_err(),
            SessionError::Sam(SamError::InvalidCredentials)
        );

        // Valid runas spawns Admin2's process inside Alice's interactive session
        let proc_info = mgr
            .create_process_with_logon_w(
                "Admin2",
                "VIBEOS",
                "adminpw",
                "cmd.exe",
                "C:\\Windows\\System32\\cmd.exe",
                s1,
            )
            .expect("runas should succeed");
        assert_eq!(proc_info.session_id, s1);
        assert_eq!(proc_info.username, "Admin2");
        assert_eq!(
            proc_info.user_sid,
            mgr.sam.get_user("Admin2").unwrap().sid
        );
        assert!(mgr
            .session(s1)
            .unwrap()
            .processes
            .iter()
            .any(|p| p.pid == proc_info.pid && p.username == "Admin2"));
    }

    #[test]
    fn test_invalid_usernames_and_disabled_guest_logon() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        assert!(matches!(
            mgr.sam.create_user("bad\\name", "", "", false),
            Err(SamError::InvalidUsername(_))
        ));
        assert!(matches!(
            mgr.sam.create_user("", "", "", false),
            Err(SamError::InvalidUsername(_))
        ));
        // Guest is disabled by default
        assert_eq!(
            mgr.logon_user_w("Guest", "VIBEOS", ""),
            Err(SessionError::Sam(SamError::AccountDisabled(
                "Guest".to_string()
            )))
        );
    }

    #[test]
    fn test_sha256_nist_vector() {
        // FIPS 180-4 test vector: SHA-256("abc")
        let digest = sha256(b"abc");
        let hex: String = digest.iter().map(|b| format!("{:02x}", b)).collect();
        assert_eq!(
            hex,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn test_concurrent_same_user_sessions_keep_profile_loaded_until_last_logoff() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        mgr.sam.create_user("Dev", "devpw", "Developer", true).unwrap();
        let dev_sid = mgr.sam.get_user("Dev").unwrap().sid.clone();

        let s1 = mgr.logon_user_w("Dev", "VIBEOS", "devpw").unwrap();
        let s2 = mgr.logon_user_w("Dev", "VIBEOS", "devpw").unwrap();
        assert_ne!(s1, s2);
        assert!(mgr.profiles.get_profile(&dev_sid).unwrap().loaded);

        // Logging off s1 keeps profile loaded because s2 still references Dev's SID
        mgr.logoff_session(s1).unwrap();
        assert!(mgr.profiles.get_profile(&dev_sid).unwrap().loaded);

        // Logging off s2 unloads the profile
        mgr.logoff_session(s2).unwrap();
        assert!(!mgr.profiles.get_profile(&dev_sid).unwrap().loaded);
    }

    #[test]
    fn test_hku_direct_access_and_unbound_hkcu() {
        let mut mgr = MultiUserSessionManager::new(ProfileLayout::Users);
        // Before any interactive logon, HKCU is unbound
        assert_eq!(mgr.profiles.active_hkcu_sid(), None);
        assert!(mgr
            .profiles
            .hkcu_set("Environment", "FOO", "BAR")
            .is_err());

        mgr.sam.create_user("Eve", "evepw", "Eve", false).unwrap();
        let eve_sid = mgr.sam.get_user("Eve").unwrap().sid.clone();
        let _s1 = mgr.logon_user_w("Eve", "VIBEOS", "evepw").unwrap();

        mgr.profiles.hkcu_set("Environment", "CUSTOM", "42").unwrap();
        assert_eq!(
            mgr.profiles.hku_get(&eve_sid, "Environment", "CUSTOM"),
            Some("42")
        );
    }
}
