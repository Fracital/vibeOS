//! Local Security Authority Subsystem (`lsass.exe`) and Windows Start-Up
//! Application (`wininit.exe`).
//!
//! Provides SID/LUID types, access tokens, privileges, interactive/service logon
//! sessions, LSA policy queries, SAM user accounts (`Administrator`, `SYSTEM`,
//! `vibeOS User`), and Session 0 `wininit.exe` bootstrap + critical process
//! monitoring (`CRITICAL_PROCESS_DIED` 0x000000EF).

use std::collections::BTreeMap;
use std::fmt;

use super::WindowsEra;
use super::smss::ProcessTable;

pub const LSA_STATUS_SUCCESS: u32 = 0x0000_0000;
pub const LSA_STATUS_INVALID_HANDLE: u32 = 0xc000_0008;
pub const LSA_STATUS_ACCESS_DENIED: u32 = 0xc000_0022;
pub const LSA_STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xc000_0034;

pub const BUGCHECK_CRITICAL_PROCESS_DIED: u32 = 0x0000_00ef;

pub const DEFAULT_MACHINE_DOMAIN_SID: &str = "S-1-5-21-3623811015-3361044348-30300820";

pub const SID_EVERYONE: &str = "S-1-1-0";
pub const SID_LOCAL: &str = "S-1-2-0";
pub const SID_INTERACTIVE: &str = "S-1-5-4";
pub const SID_SERVICE: &str = "S-1-5-6";
pub const SID_AUTHENTICATED_USERS: &str = "S-1-5-11";
pub const SID_SYSTEM: &str = "S-1-5-18";
pub const SID_LOCAL_SERVICE: &str = "S-1-5-19";
pub const SID_NETWORK_SERVICE: &str = "S-1-5-20";
pub const SID_BUILTIN_DOMAIN: &str = "S-1-5-32";
pub const SID_ADMINISTRATORS: &str = "S-1-5-32-544";
pub const SID_USERS: &str = "S-1-5-32-545";
pub const SID_GUESTS: &str = "S-1-5-32-546";
pub const SID_INTEGRITY_UNTRUSTED: &str = "S-1-16-0";
pub const SID_INTEGRITY_LOW: &str = "S-1-16-4096";
pub const SID_INTEGRITY_MEDIUM: &str = "S-1-16-8192";
pub const SID_INTEGRITY_HIGH: &str = "S-1-16-12288";
pub const SID_INTEGRITY_SYSTEM: &str = "S-1-16-16384";

pub const SE_PRIVILEGE_DISABLED: u32 = 0x0000_0000;
pub const SE_PRIVILEGE_ENABLED_BY_DEFAULT: u32 = 0x0000_0001;
pub const SE_PRIVILEGE_ENABLED: u32 = 0x0000_0002;

pub const SE_GROUP_MANDATORY: u32 = 0x0000_0001;
pub const SE_GROUP_ENABLED_BY_DEFAULT: u32 = 0x0000_0002;
pub const SE_GROUP_ENABLED: u32 = 0x0000_0004;
pub const SE_GROUP_OWNER: u32 = 0x0000_0008;
pub const SE_GROUP_USE_FOR_DENY_ONLY: u32 = 0x0000_0010;
pub const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
pub const SE_GROUP_INTEGRITY_ENABLED: u32 = 0x0000_0040;

pub const POLICY_VIEW_LOCAL_INFORMATION: u32 = 0x0001;
pub const POLICY_LOOKUP_NAMES: u32 = 0x0800;
pub const POLICY_ALL_ACCESS: u32 = 0x000f_0fff;

pub const DEFAULT_CRITICAL_IMAGES: &[&str] = &[
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "services.exe",
    "lsass.exe",
    "winlogon.exe",
];

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Sid {
    pub revision: u8,
    pub authority: u64,
    pub sub_authorities: Vec<u32>,
}

impl Sid {
    pub fn parse(s: &str) -> Result<Self, String> {
        let parts: Vec<&str> = s.trim().split('-').collect();
        if parts.len() < 3 || !parts[0].eq_ignore_ascii_case("S") {
            return Err(format!("invalid SID '{}'", s));
        }
        let revision = parts[1]
            .parse::<u8>()
            .map_err(|_| format!("invalid SID revision in '{}'", s))?;
        let authority = parts[2]
            .parse::<u64>()
            .map_err(|_| format!("invalid SID authority in '{}'", s))?;
        let mut sub_authorities = Vec::with_capacity(parts.len() - 3);
        for sub in &parts[3..] {
            let val = sub
                .parse::<u32>()
                .map_err(|_| format!("invalid SID subauthority '{}' in '{}'", sub, s))?;
            sub_authorities.push(val);
        }
        Ok(Self {
            revision,
            authority,
            sub_authorities,
        })
    }

    pub fn rid(&self) -> Option<u32> {
        self.sub_authorities.last().copied()
    }
}

impl fmt::Display for Sid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "S-{}-{}", self.revision, self.authority)?;
        for sub in &self.sub_authorities {
            write!(f, "-{}", sub)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Privilege {
    SeAssignPrimaryTokenPrivilege,
    SeIncreaseQuotaPrivilege,
    SeTcbPrivilege,
    SeSecurityPrivilege,
    SeTakeOwnershipPrivilege,
    SeLoadDriverPrivilege,
    SeSystemtimePrivilege,
    SeBackupPrivilege,
    SeRestorePrivilege,
    SeShutdownPrivilege,
    SeDebugPrivilege,
    SeChangeNotifyPrivilege,
    SeImpersonatePrivilege,
}

impl Privilege {
    pub const fn name(self) -> &'static str {
        match self {
            Self::SeAssignPrimaryTokenPrivilege => "SeAssignPrimaryTokenPrivilege",
            Self::SeIncreaseQuotaPrivilege => "SeIncreaseQuotaPrivilege",
            Self::SeTcbPrivilege => "SeTcbPrivilege",
            Self::SeSecurityPrivilege => "SeSecurityPrivilege",
            Self::SeTakeOwnershipPrivilege => "SeTakeOwnershipPrivilege",
            Self::SeLoadDriverPrivilege => "SeLoadDriverPrivilege",
            Self::SeSystemtimePrivilege => "SeSystemtimePrivilege",
            Self::SeBackupPrivilege => "SeBackupPrivilege",
            Self::SeRestorePrivilege => "SeRestorePrivilege",
            Self::SeShutdownPrivilege => "SeShutdownPrivilege",
            Self::SeDebugPrivilege => "SeDebugPrivilege",
            Self::SeChangeNotifyPrivilege => "SeChangeNotifyPrivilege",
            Self::SeImpersonatePrivilege => "SeImpersonatePrivilege",
        }
    }

    pub const fn luid(self) -> Luid {
        let low = match self {
            Self::SeAssignPrimaryTokenPrivilege => 3,
            Self::SeIncreaseQuotaPrivilege => 5,
            Self::SeTcbPrivilege => 7,
            Self::SeSecurityPrivilege => 8,
            Self::SeTakeOwnershipPrivilege => 9,
            Self::SeLoadDriverPrivilege => 10,
            Self::SeSystemtimePrivilege => 12,
            Self::SeBackupPrivilege => 17,
            Self::SeRestorePrivilege => 18,
            Self::SeShutdownPrivilege => 19,
            Self::SeDebugPrivilege => 20,
            Self::SeChangeNotifyPrivilege => 23,
            Self::SeImpersonatePrivilege => 29,
        };
        Luid::new(low, 0)
    }

    pub const ALL: &'static [Privilege] = &[
        Self::SeAssignPrimaryTokenPrivilege,
        Self::SeIncreaseQuotaPrivilege,
        Self::SeTcbPrivilege,
        Self::SeSecurityPrivilege,
        Self::SeTakeOwnershipPrivilege,
        Self::SeLoadDriverPrivilege,
        Self::SeSystemtimePrivilege,
        Self::SeBackupPrivilege,
        Self::SeRestorePrivilege,
        Self::SeShutdownPrivilege,
        Self::SeDebugPrivilege,
        Self::SeChangeNotifyPrivilege,
        Self::SeImpersonatePrivilege,
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum SidNameUse {
    User = 1,
    Group = 2,
    Domain = 3,
    Alias = 4,
    WellKnownGroup = 5,
    DeletedAccount = 6,
    Invalid = 7,
    Unknown = 8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum LogonType {
    Interactive = 2,
    Network = 3,
    Batch = 4,
    Service = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenType {
    Primary,
    Impersonation,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SidAndAttributes {
    pub sid: String,
    pub attributes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LuidAndAttributes {
    pub luid: Luid,
    pub privilege: Privilege,
    pub attributes: u32,
}

impl LuidAndAttributes {
    pub fn is_enabled(&self) -> bool {
        (self.attributes & SE_PRIVILEGE_ENABLED) != 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessToken {
    pub handle: u32,
    pub logon_id: Luid,
    pub username: String,
    pub domain: String,
    pub logon_type: LogonType,
    pub token_type: TokenType,
    pub user: SidAndAttributes,
    pub groups: Vec<SidAndAttributes>,
    pub privileges: Vec<LuidAndAttributes>,
    pub owner: String,
    pub primary_group: String,
    pub integrity_level: String,
    pub elevated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogonSession {
    pub logon_id: Luid,
    pub username: String,
    pub domain: String,
    pub user_sid: String,
    pub logon_type: LogonType,
    pub session_id: u32,
    pub token_handle: u32,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LsaPolicyInfo {
    pub machine_name: String,
    pub domain_name: String,
    pub domain_sid: String,
    pub audit_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SamUserAccount {
    pub sid: String,
    pub name: String,
    pub domain: String,
    pub use_kind: SidNameUse,
    pub password: Option<String>,
    pub groups: Vec<String>,
    pub privileges: Vec<(Privilege, bool)>,
    pub integrity_level: String,
    pub elevated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LsaTranslatedSid {
    pub query: String,
    pub sid: Option<String>,
    pub domain: Option<String>,
    pub use_kind: SidNameUse,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LsaTranslatedName {
    pub sid: String,
    pub name: Option<String>,
    pub domain: Option<String>,
    pub use_kind: SidNameUse,
}

#[derive(Debug, Clone)]
pub struct LsaAuthority {
    pub machine_name: String,
    pub machine_domain_sid: String,
    accounts_by_sid: BTreeMap<String, SamUserAccount>,
    name_to_sid: BTreeMap<String, String>,
    policy_handles: BTreeMap<u32, u32>,
    tokens: BTreeMap<u32, AccessToken>,
    logon_sessions: BTreeMap<Luid, LogonSession>,
    next_policy_handle: u32,
    next_token_handle: u32,
    next_luid_low: u32,
    next_user_rid: u32,
}

impl LsaAuthority {
    pub fn new(machine_name: &str) -> Self {
        let mut lsa = Self {
            machine_name: machine_name.trim().to_ascii_uppercase(),
            machine_domain_sid: DEFAULT_MACHINE_DOMAIN_SID.to_string(),
            accounts_by_sid: BTreeMap::new(),
            name_to_sid: BTreeMap::new(),
            policy_handles: BTreeMap::new(),
            tokens: BTreeMap::new(),
            logon_sessions: BTreeMap::new(),
            next_policy_handle: 0x200,
            next_token_handle: 0x400,
            next_luid_low: 0x10000,
            next_user_rid: 1001,
        };
        lsa.seed_well_known_accounts();
        lsa
    }

    pub fn allocate_luid(&mut self) -> Luid {
        let low = self.next_luid_low;
        self.next_luid_low = self.next_luid_low.saturating_add(1);
        Luid::new(low, 0)
    }

    fn index_account(&mut self, account: SamUserAccount) {
        let sid_key = account.sid.to_ascii_uppercase();
        let name_key = account.name.to_ascii_lowercase();
        let qualified_key = if account.domain.is_empty() {
            None
        } else {
            Some(format!("{}\\{}", account.domain, account.name).to_ascii_lowercase())
        };
        self.accounts_by_sid.insert(sid_key.clone(), account);
        self.name_to_sid.insert(name_key, sid_key.clone());
        if let Some(q) = qualified_key {
            self.name_to_sid.insert(q, sid_key);
        }
    }

    fn seed_well_known_accounts(&mut self) {
        let well_known = vec![
            SamUserAccount {
                sid: SID_EVERYONE.to_string(),
                name: "Everyone".to_string(),
                domain: String::new(),
                use_kind: SidNameUse::WellKnownGroup,
                password: None,
                groups: Vec::new(),
                privileges: Vec::new(),
                integrity_level: SID_INTEGRITY_MEDIUM.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: SID_INTERACTIVE.to_string(),
                name: "INTERACTIVE".to_string(),
                domain: "NT AUTHORITY".to_string(),
                use_kind: SidNameUse::WellKnownGroup,
                password: None,
                groups: Vec::new(),
                privileges: Vec::new(),
                integrity_level: SID_INTEGRITY_MEDIUM.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: SID_SERVICE.to_string(),
                name: "SERVICE".to_string(),
                domain: "NT AUTHORITY".to_string(),
                use_kind: SidNameUse::WellKnownGroup,
                password: None,
                groups: Vec::new(),
                privileges: Vec::new(),
                integrity_level: SID_INTEGRITY_HIGH.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: SID_AUTHENTICATED_USERS.to_string(),
                name: "Authenticated Users".to_string(),
                domain: "NT AUTHORITY".to_string(),
                use_kind: SidNameUse::WellKnownGroup,
                password: None,
                groups: Vec::new(),
                privileges: Vec::new(),
                integrity_level: SID_INTEGRITY_MEDIUM.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: SID_SYSTEM.to_string(),
                name: "SYSTEM".to_string(),
                domain: "NT AUTHORITY".to_string(),
                use_kind: SidNameUse::WellKnownGroup,
                password: None,
                groups: vec![
                    SID_ADMINISTRATORS.to_string(),
                    SID_AUTHENTICATED_USERS.to_string(),
                    SID_EVERYONE.to_string(),
                ],
                privileges: Privilege::ALL.iter().map(|&p| (p, true)).collect(),
                integrity_level: SID_INTEGRITY_SYSTEM.to_string(),
                elevated: true,
            },
            SamUserAccount {
                sid: SID_LOCAL_SERVICE.to_string(),
                name: "LOCAL SERVICE".to_string(),
                domain: "NT AUTHORITY".to_string(),
                use_kind: SidNameUse::WellKnownGroup,
                password: None,
                groups: vec![
                    SID_USERS.to_string(),
                    SID_SERVICE.to_string(),
                    SID_AUTHENTICATED_USERS.to_string(),
                    SID_EVERYONE.to_string(),
                ],
                privileges: vec![
                    (Privilege::SeChangeNotifyPrivilege, true),
                    (Privilege::SeImpersonatePrivilege, true),
                    (Privilege::SeShutdownPrivilege, false),
                ],
                integrity_level: SID_INTEGRITY_SYSTEM.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: SID_NETWORK_SERVICE.to_string(),
                name: "NETWORK SERVICE".to_string(),
                domain: "NT AUTHORITY".to_string(),
                use_kind: SidNameUse::WellKnownGroup,
                password: None,
                groups: vec![
                    SID_USERS.to_string(),
                    SID_SERVICE.to_string(),
                    SID_AUTHENTICATED_USERS.to_string(),
                    SID_EVERYONE.to_string(),
                ],
                privileges: vec![
                    (Privilege::SeChangeNotifyPrivilege, true),
                    (Privilege::SeImpersonatePrivilege, true),
                    (Privilege::SeAssignPrimaryTokenPrivilege, false),
                ],
                integrity_level: SID_INTEGRITY_SYSTEM.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: SID_ADMINISTRATORS.to_string(),
                name: "Administrators".to_string(),
                domain: "BUILTIN".to_string(),
                use_kind: SidNameUse::Alias,
                password: None,
                groups: Vec::new(),
                privileges: Vec::new(),
                integrity_level: SID_INTEGRITY_HIGH.to_string(),
                elevated: true,
            },
            SamUserAccount {
                sid: SID_USERS.to_string(),
                name: "Users".to_string(),
                domain: "BUILTIN".to_string(),
                use_kind: SidNameUse::Alias,
                password: None,
                groups: Vec::new(),
                privileges: Vec::new(),
                integrity_level: SID_INTEGRITY_MEDIUM.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: SID_GUESTS.to_string(),
                name: "Guests".to_string(),
                domain: "BUILTIN".to_string(),
                use_kind: SidNameUse::Alias,
                password: None,
                groups: Vec::new(),
                privileges: Vec::new(),
                integrity_level: SID_INTEGRITY_LOW.to_string(),
                elevated: false,
            },
            SamUserAccount {
                sid: format!("{}-500", self.machine_domain_sid),
                name: "Administrator".to_string(),
                domain: self.machine_name.clone(),
                use_kind: SidNameUse::User,
                password: Some(String::new()),
                groups: vec![
                    SID_ADMINISTRATORS.to_string(),
                    SID_USERS.to_string(),
                    SID_INTERACTIVE.to_string(),
                    SID_AUTHENTICATED_USERS.to_string(),
                    SID_EVERYONE.to_string(),
                ],
                privileges: vec![
                    (Privilege::SeDebugPrivilege, true),
                    (Privilege::SeShutdownPrivilege, true),
                    (Privilege::SeBackupPrivilege, true),
                    (Privilege::SeRestorePrivilege, true),
                    (Privilege::SeSecurityPrivilege, true),
                    (Privilege::SeTakeOwnershipPrivilege, true),
                    (Privilege::SeLoadDriverPrivilege, true),
                    (Privilege::SeChangeNotifyPrivilege, true),
                ],
                integrity_level: SID_INTEGRITY_HIGH.to_string(),
                elevated: true,
            },
            SamUserAccount {
                sid: format!("{}-501", self.machine_domain_sid),
                name: "Guest".to_string(),
                domain: self.machine_name.clone(),
                use_kind: SidNameUse::User,
                password: Some(String::new()),
                groups: vec![SID_GUESTS.to_string(), SID_EVERYONE.to_string()],
                privileges: vec![(Privilege::SeChangeNotifyPrivilege, true)],
                integrity_level: SID_INTEGRITY_LOW.to_string(),
                elevated: false,
            },
        ];

        for acc in well_known {
            self.index_account(acc);
        }

        self.name_to_sid
            .insert("localsystem".to_string(), SID_SYSTEM.to_string());
        self.name_to_sid
            .insert("localservice".to_string(), SID_LOCAL_SERVICE.to_string());
        self.name_to_sid
            .insert("networkservice".to_string(), SID_NETWORK_SERVICE.to_string());

        self.register_user("vibeOS User", "", true, Some(1000));
    }

    pub fn register_user(
        &mut self,
        username: &str,
        password: &str,
        is_admin: bool,
        explicit_rid: Option<u32>,
    ) -> SamUserAccount {
        let rid = explicit_rid.unwrap_or_else(|| {
            let r = self.next_user_rid;
            self.next_user_rid = self.next_user_rid.saturating_add(1);
            r
        });
        let sid = format!("{}-{}", self.machine_domain_sid, rid);
        let groups = if is_admin {
            vec![
                SID_ADMINISTRATORS.to_string(),
                SID_USERS.to_string(),
                SID_INTERACTIVE.to_string(),
                SID_AUTHENTICATED_USERS.to_string(),
                SID_EVERYONE.to_string(),
            ]
        } else {
            vec![
                SID_USERS.to_string(),
                SID_INTERACTIVE.to_string(),
                SID_AUTHENTICATED_USERS.to_string(),
                SID_EVERYONE.to_string(),
            ]
        };
        let privileges = if is_admin {
            vec![
                (Privilege::SeDebugPrivilege, false),
                (Privilege::SeShutdownPrivilege, true),
                (Privilege::SeBackupPrivilege, false),
                (Privilege::SeRestorePrivilege, false),
                (Privilege::SeChangeNotifyPrivilege, true),
            ]
        } else {
            vec![
                (Privilege::SeShutdownPrivilege, true),
                (Privilege::SeChangeNotifyPrivilege, true),
            ]
        };
        let account = SamUserAccount {
            sid,
            name: username.to_string(),
            domain: self.machine_name.clone(),
            use_kind: SidNameUse::User,
            password: Some(password.to_string()),
            groups,
            privileges,
            integrity_level: if is_admin {
                SID_INTEGRITY_HIGH.to_string()
            } else {
                SID_INTEGRITY_MEDIUM.to_string()
            },
            elevated: is_admin,
        };
        self.index_account(account.clone());
        account
    }

    pub fn lookup_account_by_name(&self, name: &str) -> Option<&SamUserAccount> {
        let sid = self.name_to_sid.get(&name.trim().to_ascii_lowercase())?;
        self.accounts_by_sid.get(sid)
    }

    pub fn lookup_account_by_sid(&self, sid: &str) -> Option<&SamUserAccount> {
        self.accounts_by_sid.get(&sid.trim().to_ascii_uppercase())
    }

    pub fn list_sam_users(&self) -> Vec<&SamUserAccount> {
        self.accounts_by_sid
            .values()
            .filter(|a| a.use_kind == SidNameUse::User)
            .collect()
    }

    pub fn open_policy(&mut self, desired_access: u32) -> u32 {
        let handle = self.next_policy_handle;
        self.next_policy_handle = self.next_policy_handle.saturating_add(4);
        self.policy_handles.insert(handle, desired_access);
        handle
    }

    pub fn close_policy(&mut self, handle: u32) -> bool {
        self.policy_handles.remove(&handle).is_some()
    }

    pub fn query_policy_info(&self, policy_handle: u32) -> Result<LsaPolicyInfo, u32> {
        let access = self
            .policy_handles
            .get(&policy_handle)
            .copied()
            .ok_or(LSA_STATUS_INVALID_HANDLE)?;
        if (access & POLICY_VIEW_LOCAL_INFORMATION) == 0 {
            return Err(LSA_STATUS_ACCESS_DENIED);
        }
        Ok(LsaPolicyInfo {
            machine_name: self.machine_name.clone(),
            domain_name: self.machine_name.clone(),
            domain_sid: self.machine_domain_sid.clone(),
            audit_enabled: true,
        })
    }

    pub fn lookup_names(
        &self,
        policy_handle: u32,
        names: &[&str],
    ) -> Result<Vec<LsaTranslatedSid>, u32> {
        let access = self
            .policy_handles
            .get(&policy_handle)
            .copied()
            .ok_or(LSA_STATUS_INVALID_HANDLE)?;
        if (access & POLICY_LOOKUP_NAMES) == 0 {
            return Err(LSA_STATUS_ACCESS_DENIED);
        }
        let mut results = Vec::with_capacity(names.len());
        let mut any_found = false;
        for &raw in names {
            if let Some(acc) = self.lookup_account_by_name(raw) {
                any_found = true;
                results.push(LsaTranslatedSid {
                    query: raw.to_string(),
                    sid: Some(acc.sid.clone()),
                    domain: Some(acc.domain.clone()),
                    use_kind: acc.use_kind,
                });
            } else {
                results.push(LsaTranslatedSid {
                    query: raw.to_string(),
                    sid: None,
                    domain: None,
                    use_kind: SidNameUse::Unknown,
                });
            }
        }
        if any_found {
            Ok(results)
        } else {
            Err(LSA_STATUS_OBJECT_NAME_NOT_FOUND)
        }
    }

    pub fn lookup_sids(
        &self,
        policy_handle: u32,
        sids: &[&str],
    ) -> Result<Vec<LsaTranslatedName>, u32> {
        let access = self
            .policy_handles
            .get(&policy_handle)
            .copied()
            .ok_or(LSA_STATUS_INVALID_HANDLE)?;
        if (access & POLICY_LOOKUP_NAMES) == 0 {
            return Err(LSA_STATUS_ACCESS_DENIED);
        }
        let mut results = Vec::with_capacity(sids.len());
        let mut any_found = false;
        for &raw_sid in sids {
            if let Some(acc) = self.lookup_account_by_sid(raw_sid) {
                any_found = true;
                results.push(LsaTranslatedName {
                    sid: acc.sid.clone(),
                    name: Some(acc.name.clone()),
                    domain: Some(acc.domain.clone()),
                    use_kind: acc.use_kind,
                });
            } else {
                results.push(LsaTranslatedName {
                    sid: raw_sid.to_string(),
                    name: None,
                    domain: None,
                    use_kind: SidNameUse::Unknown,
                });
            }
        }
        if any_found {
            Ok(results)
        } else {
            Err(LSA_STATUS_OBJECT_NAME_NOT_FOUND)
        }
    }

    fn build_token(
        &mut self,
        account: &SamUserAccount,
        logon_type: LogonType,
        session_id: u32,
    ) -> AccessToken {
        let handle = self.next_token_handle;
        self.next_token_handle = self.next_token_handle.saturating_add(4);
        let logon_id = self.allocate_luid();

        let groups: Vec<SidAndAttributes> = account
            .groups
            .iter()
            .map(|sid| {
                let owner_flag = if sid == SID_ADMINISTRATORS {
                    SE_GROUP_OWNER
                } else {
                    0
                };
                SidAndAttributes {
                    sid: sid.clone(),
                    attributes: SE_GROUP_MANDATORY
                        | SE_GROUP_ENABLED_BY_DEFAULT
                        | SE_GROUP_ENABLED
                        | owner_flag,
                }
            })
            .collect();

        let privileges: Vec<LuidAndAttributes> = account
            .privileges
            .iter()
            .map(|&(privilege, enabled)| LuidAndAttributes {
                luid: privilege.luid(),
                privilege,
                attributes: if enabled {
                    SE_PRIVILEGE_ENABLED | SE_PRIVILEGE_ENABLED_BY_DEFAULT
                } else {
                    SE_PRIVILEGE_DISABLED
                },
            })
            .collect();

        let owner = if account.groups.iter().any(|s| s == SID_ADMINISTRATORS) {
            SID_ADMINISTRATORS.to_string()
        } else {
            account.sid.clone()
        };
        let primary_group = account
            .groups
            .first()
            .cloned()
            .unwrap_or_else(|| SID_USERS.to_string());

        let token = AccessToken {
            handle,
            logon_id,
            username: account.name.clone(),
            domain: if account.domain.is_empty() {
                self.machine_name.clone()
            } else {
                account.domain.clone()
            },
            logon_type,
            token_type: TokenType::Primary,
            user: SidAndAttributes {
                sid: account.sid.clone(),
                attributes: 0,
            },
            groups,
            privileges,
            owner,
            primary_group,
            integrity_level: account.integrity_level.clone(),
            elevated: account.elevated,
        };

        self.logon_sessions.insert(
            logon_id,
            LogonSession {
                logon_id,
                username: token.username.clone(),
                domain: token.domain.clone(),
                user_sid: account.sid.clone(),
                logon_type,
                session_id,
                token_handle: handle,
                active: true,
            },
        );
        self.tokens.insert(handle, token.clone());
        token
    }

    pub fn logon_user(
        &mut self,
        username: &str,
        domain: Option<&str>,
        password: &str,
        logon_type: LogonType,
        session_id: u32,
    ) -> Result<AccessToken, u32> {
        let clean_user = username.trim();
        let clean_domain = domain.map(str::trim).unwrap_or("");
        let lookup_key = if !clean_domain.is_empty() && clean_domain != "." {
            format!("{}\\{}", clean_domain, clean_user)
        } else {
            clean_user.to_string()
        };

        let account = self
            .lookup_account_by_name(&lookup_key)
            .or_else(|| self.lookup_account_by_name(clean_user))
            .cloned()
            .ok_or(LSA_STATUS_OBJECT_NAME_NOT_FOUND)?;

        if account.use_kind != SidNameUse::User {
            return Err(LSA_STATUS_OBJECT_NAME_NOT_FOUND);
        }
        if !clean_domain.is_empty()
            && clean_domain != "."
            && !account.domain.eq_ignore_ascii_case(clean_domain)
        {
            return Err(LSA_STATUS_ACCESS_DENIED);
        }
        if let Some(expected_pw) = &account.password {
            if expected_pw != password {
                return Err(LSA_STATUS_ACCESS_DENIED);
            }
        }

        Ok(self.build_token(&account, logon_type, session_id))
    }

    pub fn create_service_token(&mut self, account_sid: &str) -> Result<AccessToken, u32> {
        let account = self
            .lookup_account_by_sid(account_sid)
            .cloned()
            .ok_or(LSA_STATUS_OBJECT_NAME_NOT_FOUND)?;
        Ok(self.build_token(&account, LogonType::Service, 0))
    }

    pub fn check_token_membership(&self, token_handle: u32, sid: &str) -> Result<bool, u32> {
        let token = self
            .tokens
            .get(&token_handle)
            .ok_or(LSA_STATUS_INVALID_HANDLE)?;
        let target = sid.trim().to_ascii_uppercase();
        if token.user.sid.eq_ignore_ascii_case(&target) {
            return Ok(true);
        }
        let found = token.groups.iter().any(|g| {
            g.sid.eq_ignore_ascii_case(&target)
                && (g.attributes & SE_GROUP_ENABLED) != 0
                && (g.attributes & SE_GROUP_USE_FOR_DENY_ONLY) == 0
        });
        Ok(found)
    }

    pub fn has_privilege(&self, token_handle: u32, privilege: Privilege) -> Result<bool, u32> {
        let token = self
            .tokens
            .get(&token_handle)
            .ok_or(LSA_STATUS_INVALID_HANDLE)?;
        Ok(token
            .privileges
            .iter()
            .any(|p| p.privilege == privilege && p.is_enabled()))
    }

    pub fn adjust_token_privilege(
        &mut self,
        token_handle: u32,
        privilege: Privilege,
        enable: bool,
    ) -> u32 {
        let Some(token) = self.tokens.get_mut(&token_handle) else {
            return LSA_STATUS_INVALID_HANDLE;
        };
        for entry in &mut token.privileges {
            if entry.privilege == privilege {
                if enable {
                    entry.attributes |= SE_PRIVILEGE_ENABLED;
                } else {
                    entry.attributes &= !SE_PRIVILEGE_ENABLED;
                }
                return LSA_STATUS_SUCCESS;
            }
        }
        LSA_STATUS_OBJECT_NAME_NOT_FOUND
    }

    pub fn get_token(&self, token_handle: u32) -> Option<&AccessToken> {
        self.tokens.get(&token_handle)
    }

    pub fn close_token(&mut self, token_handle: u32) -> bool {
        self.tokens.remove(&token_handle).is_some()
    }

    pub fn list_logon_sessions(&self) -> Vec<&LogonSession> {
        self.logon_sessions.values().collect()
    }

    pub fn logoff_session(&mut self, logon_id: Luid) -> bool {
        if let Some(sess) = self.logon_sessions.get_mut(&logon_id) {
            sess.active = false;
            self.tokens.remove(&sess.token_handle);
            return true;
        }
        false
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CriticalProcessEntry {
    pub pid: u32,
    pub image_name: String,
    pub session_id: u32,
    pub break_on_termination: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BugcheckPayload {
    pub code: u32,
    pub code_name: &'static str,
    pub parameters: [u32; 4],
    pub pid: u32,
    pub image_name: String,
    pub session_id: u32,
    pub exit_code: u32,
    pub era: WindowsEra,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session0Environment {
    pub window_station: String,
    pub desktop: String,
    pub base_named_objects: String,
    pub temp_directory: String,
}

/// `wininit.exe` Session 0 bootstrapper and critical-process watchdog (Vista/Win7+).
#[derive(Debug, Clone)]
pub struct WininitState {
    pub pid: u32,
    pub parent_pid: u32,
    pub era: WindowsEra,
    pub system_root: String,
    pub environment: Session0Environment,
    pub services_pid: Option<u32>,
    pub lsass_pid: Option<u32>,
    pub lsm_pid: Option<u32>,
    pub fontdrvhost_pid: Option<u32>,
    pub critical_processes: BTreeMap<u32, CriticalProcessEntry>,
    pub bugchecks: Vec<BugcheckPayload>,
}

impl WininitState {
    pub fn start(
        wininit_pid: u32,
        parent_pid: u32,
        era: WindowsEra,
        process_table: &mut ProcessTable,
    ) -> Result<Self, String> {
        if !era.uses_wininit() {
            return Err(format!("wininit.exe is not used in era {:?}", era));
        }
        let system_root = era.system_root().to_string();
        let sys32 = format!("{}\\System32", system_root);

        let mut state = Self {
            pid: wininit_pid,
            parent_pid,
            era,
            system_root: system_root.clone(),
            environment: Session0Environment {
                window_station: "Service-0x0-3e7$".to_string(),
                desktop: "Default".to_string(),
                base_named_objects: "\\Sessions\\0\\BaseNamedObjects".to_string(),
                temp_directory: format!("{}\\TEMP", system_root),
            },
            services_pid: None,
            lsass_pid: None,
            lsm_pid: None,
            fontdrvhost_pid: None,
            critical_processes: BTreeMap::new(),
            bugchecks: Vec::new(),
        };

        for proc in process_table.list() {
            let lower = proc.image_name.to_ascii_lowercase();
            let is_default_crit = DEFAULT_CRITICAL_IMAGES.iter().any(|&n| n == lower);
            if proc.exit_code.is_none() && (proc.critical || is_default_crit) {
                state.mark_critical(proc.pid, proc.image_name.clone(), proc.session_id, true);
            }
        }
        state.mark_critical(wininit_pid, "wininit.exe".to_string(), 0, true);

        let services = process_table.spawn(
            wininit_pid,
            "services.exe",
            format!("{}\\services.exe", sys32),
            format!("{}\\services.exe", sys32),
            0,
            "Services",
            true,
        );
        state.services_pid = Some(services.pid);
        state.mark_critical(services.pid, services.image_name, 0, true);

        let lsass = process_table.spawn(
            wininit_pid,
            "lsass.exe",
            format!("{}\\lsass.exe", sys32),
            format!("{}\\lsass.exe", sys32),
            0,
            "Services",
            true,
        );
        state.lsass_pid = Some(lsass.pid);
        state.mark_critical(lsass.pid, lsass.image_name, 0, true);

        if era.uses_lsm() {
            let lsm = process_table.spawn(
                wininit_pid,
                "lsm.exe",
                format!("{}\\lsm.exe", sys32),
                format!("{}\\lsm.exe", sys32),
                0,
                "Services",
                true,
            );
            state.lsm_pid = Some(lsm.pid);
            state.mark_critical(lsm.pid, lsm.image_name, 0, true);
        } else if era.uses_font_drv_host() {
            let fdh = process_table.spawn(
                wininit_pid,
                "fontdrvhost.exe",
                format!("{}\\fontdrvhost.exe", sys32),
                "fontdrvhost.exe",
                0,
                "Services",
                false,
            );
            state.fontdrvhost_pid = Some(fdh.pid);
        }

        Ok(state)
    }

    pub fn mark_critical(
        &mut self,
        pid: u32,
        image_name: String,
        session_id: u32,
        break_on_termination: bool,
    ) {
        self.critical_processes.insert(
            pid,
            CriticalProcessEntry {
                pid,
                image_name,
                session_id,
                break_on_termination,
            },
        );
    }

    pub fn handle_process_termination(&mut self, pid: u32, exit_code: u32) -> Option<BugcheckPayload> {
        let entry = self.critical_processes.get(&pid)?;
        if !entry.break_on_termination {
            return None;
        }
        let payload = BugcheckPayload {
            code: BUGCHECK_CRITICAL_PROCESS_DIED,
            code_name: "CRITICAL_PROCESS_DIED",
            parameters: [pid, 0, entry.session_id, exit_code],
            pid,
            image_name: entry.image_name.clone(),
            session_id: entry.session_id,
            exit_code,
            era: self.era,
            message: format!(
                "CRITICAL_PROCESS_DIED (0x000000EF): {} (PID {}, Session {}) terminated with 0x{:08x}",
                entry.image_name, pid, entry.session_id, exit_code
            ),
        };
        self.bugchecks.push(payload.clone());
        Some(payload)
    }

    pub fn spawned_pids(&self) -> Vec<(u32, &'static str)> {
        let mut out = Vec::new();
        if let Some(p) = self.services_pid {
            out.push((p, "services.exe"));
        }
        if let Some(p) = self.lsass_pid {
            out.push((p, "lsass.exe"));
        }
        if let Some(p) = self.lsm_pid {
            out.push((p, "lsm.exe"));
        }
        if let Some(p) = self.fontdrvhost_pid {
            out.push((p, "fontdrvhost.exe"));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sid_parsing_and_formatting() {
        let sid = Sid::parse(SID_ADMINISTRATORS).expect("parse BUILTIN\\Administrators");
        assert_eq!(sid.revision, 1);
        assert_eq!(sid.authority, 5);
        assert_eq!(sid.rid(), Some(544));
        assert_eq!(sid.to_string(), SID_ADMINISTRATORS);
        assert!(Sid::parse("NOT-A-SID").is_err());
    }

    #[test]
    fn lsa_seeds_sam_accounts_and_logon_tokens() {
        let mut lsa = LsaAuthority::new("VIBEOS-PC");
        assert!(lsa.lookup_account_by_name("Administrator").is_some());
        assert!(lsa.lookup_account_by_name("SYSTEM").is_some());
        assert!(lsa.lookup_account_by_name("vibeOS User").is_some());

        let token = lsa
            .logon_user("vibeOS User", None, "", LogonType::Interactive, 1)
            .expect("interactive logon");
        assert!(token.elevated);
        assert_eq!(
            lsa.check_token_membership(token.handle, SID_ADMINISTRATORS),
            Ok(true)
        );
        assert_eq!(
            lsa.has_privilege(token.handle, Privilege::SeDebugPrivilege),
            Ok(false)
        );
        assert_eq!(
            lsa.adjust_token_privilege(token.handle, Privilege::SeDebugPrivilege, true),
            LSA_STATUS_SUCCESS
        );
        assert_eq!(
            lsa.has_privilege(token.handle, Privilege::SeDebugPrivilege),
            Ok(true)
        );

        let sys_token = lsa
            .create_service_token(SID_SYSTEM)
            .expect("SYSTEM service token");
        assert_eq!(
            lsa.has_privilege(sys_token.handle, Privilege::SeTcbPrivilege),
            Ok(true)
        );
    }

    #[test]
    fn lsa_policy_lookup_and_wininit_bugcheck() {
        let mut lsa = LsaAuthority::new("VIBEOS-10");
        let policy = lsa.open_policy(POLICY_ALL_ACCESS);
        let info = lsa.query_policy_info(policy).expect("policy info");
        assert_eq!(info.machine_name, "VIBEOS-10");

        let translated = lsa
            .lookup_names(policy, &["SYSTEM", "Administrator"])
            .expect("lookup names");
        assert_eq!(translated[0].sid.as_deref(), Some(SID_SYSTEM));

        let mut table = ProcessTable::new();
        let wininit_proc = table.spawn(
            260,
            "wininit.exe",
            "C:\\Windows\\System32\\wininit.exe",
            "C:\\Windows\\System32\\wininit.exe",
            0,
            "Services",
            true,
        );
        let mut wininit =
            WininitState::start(wininit_proc.pid, 260, WindowsEra::Win10, &mut table)
                .expect("start wininit");
        assert!(wininit.services_pid.is_some());
        assert!(wininit.lsass_pid.is_some());
        assert!(wininit.fontdrvhost_pid.is_some());

        let lsass_pid = wininit.lsass_pid.unwrap();
        let bugcheck = wininit
            .handle_process_termination(lsass_pid, 0xc000_0005)
            .expect("bugcheck on lsass death");
        assert_eq!(bugcheck.code, BUGCHECK_CRITICAL_PROCESS_DIED);
    }
}
