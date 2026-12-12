//! `LogonUI.exe` and the Credential Provider Framework (`ICredentialProvider`).
//!
//! Implements era-aware interactive logon policies (Win9x quick logon, NT4/2k
//! GINA classic dialog, XP Welcome Screen, Vista/7 Glass LogonUI, Win8.1/10/11
//! Lock Screen with Acrylic/Mica) and the zero-stall `AutoAdminLogon = 1` fast
//! path that generates the user token, SID, and environment block immediately.

use std::collections::BTreeMap;

use super::LogonEra;

/// Standard Credential Provider CLSID for the Windows Password Provider.
pub const CLSID_PASSWORD_CREDENTIAL_PROVIDER: &str = "{60B78E88-EAD8-445C-9CFD-0B87F74EA6CD}";
/// Standard Credential Provider CLSID for the Windows Hello PIN Provider.
pub const CLSID_PIN_CREDENTIAL_PROVIDER: &str = "{D6886603-9D2F-4EB2-B667-1971041FA96B}";
/// Synthetic CLSID for the vibeOS instant AutoAdminLogon provider.
pub const CLSID_AUTOLOGON_CREDENTIAL_PROVIDER: &str = "{V1BE0500-A070-4106-8000-000000000001}";

/// Default machine domain SID prefix used for local user accounts.
pub const DEFAULT_MACHINE_DOMAIN_SID: &str = "S-1-5-21-3623811015-3361044348-30300820";

/// Visual and architectural style of the logon surface for a given Windows era.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogonUiStyle {
    /// Windows 3.1: no logon gate, goes straight to Program Manager.
    Win31DirectShell,
    /// Windows 95/98/Me: quick network/Windows logon dialog.
    Win9xQuickLogon,
    /// Windows NT 4.0 / 2000: `msgina.dll` Ctrl+Alt+Del classic dialog.
    GinaClassicDialog,
    /// Windows XP: friendly Welcome Screen tile picker.
    XpWelcomeScreen,
    /// Windows Vista / 7: Aero Glass `LogonUI.exe` with Credential Providers.
    Vista7GlassLogonUi,
    /// Windows 8.1 / 10 / 11: Lock Screen + Acrylic/Mica `LogonUI.exe`.
    ModernLockAndAcrylic,
}

/// Era-resolved logon policy governing SAS, credential providers, and fast user switching.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogonPolicy {
    pub era: LogonEra,
    pub style: LogonUiStyle,
    pub require_ctrl_alt_del: bool,
    pub uses_credential_providers: bool,
    pub has_lock_screen_curtain: bool,
    pub supports_fast_user_switching: bool,
    pub supports_pin_logon: bool,
    pub surface_material: &'static str,
}

impl LogonPolicy {
    pub fn for_era(era: LogonEra) -> Self {
        match era {
            LogonEra::Win31 => Self {
                era,
                style: LogonUiStyle::Win31DirectShell,
                require_ctrl_alt_del: false,
                uses_credential_providers: false,
                has_lock_screen_curtain: false,
                supports_fast_user_switching: false,
                supports_pin_logon: false,
                surface_material: "None",
            },
            LogonEra::Win95 | LogonEra::Win98 | LogonEra::WinMe => Self {
                era,
                style: LogonUiStyle::Win9xQuickLogon,
                require_ctrl_alt_del: false,
                uses_credential_providers: false,
                has_lock_screen_curtain: false,
                supports_fast_user_switching: false,
                supports_pin_logon: false,
                surface_material: "Win9xDialog",
            },
            LogonEra::WinNt4 | LogonEra::Win2k | LogonEra::ReactOs => Self {
                era,
                style: LogonUiStyle::GinaClassicDialog,
                require_ctrl_alt_del: true,
                uses_credential_providers: false,
                has_lock_screen_curtain: false,
                supports_fast_user_switching: false,
                supports_pin_logon: false,
                surface_material: "ClassicGina",
            },
            LogonEra::WinXp => Self {
                era,
                style: LogonUiStyle::XpWelcomeScreen,
                require_ctrl_alt_del: false,
                uses_credential_providers: false,
                has_lock_screen_curtain: false,
                supports_fast_user_switching: true,
                supports_pin_logon: false,
                surface_material: "LunaWelcome",
            },
            LogonEra::WinVista | LogonEra::Win7 => Self {
                era,
                style: LogonUiStyle::Vista7GlassLogonUi,
                require_ctrl_alt_del: false,
                uses_credential_providers: true,
                has_lock_screen_curtain: false,
                supports_fast_user_switching: true,
                supports_pin_logon: false,
                surface_material: "AeroGlass",
            },
            LogonEra::Win81 | LogonEra::Win10 | LogonEra::Win11 => Self {
                era,
                style: LogonUiStyle::ModernLockAndAcrylic,
                require_ctrl_alt_del: false,
                uses_credential_providers: true,
                has_lock_screen_curtain: true,
                supports_fast_user_switching: true,
                supports_pin_logon: true,
                surface_material: if matches!(era, LogonEra::Win11) {
                    "Mica"
                } else {
                    "Acrylic"
                },
            },
        }
    }
}

/// `CREDENTIAL_PROVIDER_USAGE_SCENARIO` values from `credentialprovider.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageScenario {
    Logon,
    UnlockWorkstation,
    ChangePassword,
    CredUi,
    Plap,
}

/// `CREDENTIAL_PROVIDER_FIELD_TYPE` values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldType {
    LargeText,
    SmallText,
    CommandLink,
    EditText,
    PasswordText,
    TileImage,
    CheckBox,
    SubmitButton,
    ComboBox,
}

/// A single UI field exposed by an `ICredentialProviderCredential` tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialField {
    pub id: u32,
    pub field_type: FieldType,
    pub label: String,
    pub value: String,
    pub visible: bool,
    pub interactive: bool,
}

/// A tile rendered by `LogonUI.exe` for a credential provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialTile {
    pub provider_guid: String,
    pub username: String,
    pub domain: String,
    pub sid: String,
    pub display_name: String,
    pub is_default: bool,
    pub fields: Vec<CredentialField>,
}

/// Serialized credential package handed from `LogonUI.exe` to `winlogon.exe` / `lsass.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialSerialization {
    pub provider_guid: String,
    pub auth_package: String,
    pub username: String,
    pub domain: String,
    pub password_fingerprint: u64,
    pub auto_logon: bool,
}

/// Rust trait corresponding to Windows `ICredentialProvider`.
pub trait CredentialProvider {
    fn guid(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn supports_scenario(&self, scenario: UsageScenario) -> bool;
    fn enumerate_tiles(
        &self,
        scenario: UsageScenario,
        default_user: &str,
        domain: &str,
    ) -> Vec<CredentialTile>;
    fn serialize(
        &self,
        username: &str,
        domain: &str,
        secret: &str,
    ) -> Result<CredentialSerialization, LogonError>;
}

/// Standard username + password credential provider (`PasswordProvider`).
#[derive(Debug, Default, Clone)]
pub struct PasswordCredentialProvider;

impl CredentialProvider for PasswordCredentialProvider {
    fn guid(&self) -> &'static str {
        CLSID_PASSWORD_CREDENTIAL_PROVIDER
    }

    fn name(&self) -> &'static str {
        "PasswordProvider"
    }

    fn supports_scenario(&self, scenario: UsageScenario) -> bool {
        matches!(
            scenario,
            UsageScenario::Logon
                | UsageScenario::UnlockWorkstation
                | UsageScenario::ChangePassword
                | UsageScenario::CredUi
        )
    }

    fn enumerate_tiles(
        &self,
        scenario: UsageScenario,
        default_user: &str,
        domain: &str,
    ) -> Vec<CredentialTile> {
        if !self.supports_scenario(scenario) {
            return Vec::new();
        }
        let sid = build_user_sid(default_user);
        vec![CredentialTile {
            provider_guid: self.guid().to_string(),
            username: default_user.to_string(),
            domain: domain.to_string(),
            sid,
            display_name: default_user.to_string(),
            is_default: true,
            fields: vec![
                CredentialField {
                    id: 0,
                    field_type: FieldType::TileImage,
                    label: "Avatar".to_string(),
                    value: "user.bmp".to_string(),
                    visible: true,
                    interactive: false,
                },
                CredentialField {
                    id: 1,
                    field_type: FieldType::LargeText,
                    label: "User".to_string(),
                    value: default_user.to_string(),
                    visible: true,
                    interactive: false,
                },
                CredentialField {
                    id: 2,
                    field_type: FieldType::PasswordText,
                    label: "Password".to_string(),
                    value: String::new(),
                    visible: true,
                    interactive: true,
                },
                CredentialField {
                    id: 3,
                    field_type: FieldType::SubmitButton,
                    label: "Sign in".to_string(),
                    value: String::new(),
                    visible: true,
                    interactive: true,
                },
            ],
        }]
    }

    fn serialize(
        &self,
        username: &str,
        domain: &str,
        secret: &str,
    ) -> Result<CredentialSerialization, LogonError> {
        if username.trim().is_empty() {
            return Err(LogonError::EmptyUsername);
        }
        Ok(CredentialSerialization {
            provider_guid: self.guid().to_string(),
            auth_package: "MSV1_0".to_string(),
            username: username.to_string(),
            domain: domain.to_string(),
            password_fingerprint: fnv1a_64(secret.as_bytes()),
            auto_logon: false,
        })
    }
}

/// Windows Hello PIN credential provider (Win8.1/10/11).
#[derive(Debug, Default, Clone)]
pub struct PinCredentialProvider;

impl CredentialProvider for PinCredentialProvider {
    fn guid(&self) -> &'static str {
        CLSID_PIN_CREDENTIAL_PROVIDER
    }

    fn name(&self) -> &'static str {
        "WinBioPinProvider"
    }

    fn supports_scenario(&self, scenario: UsageScenario) -> bool {
        matches!(
            scenario,
            UsageScenario::Logon | UsageScenario::UnlockWorkstation
        )
    }

    fn enumerate_tiles(
        &self,
        scenario: UsageScenario,
        default_user: &str,
        domain: &str,
    ) -> Vec<CredentialTile> {
        if !self.supports_scenario(scenario) {
            return Vec::new();
        }
        vec![CredentialTile {
            provider_guid: self.guid().to_string(),
            username: default_user.to_string(),
            domain: domain.to_string(),
            sid: build_user_sid(default_user),
            display_name: format!("{} (PIN)", default_user),
            is_default: false,
            fields: vec![
                CredentialField {
                    id: 0,
                    field_type: FieldType::LargeText,
                    label: "User".to_string(),
                    value: default_user.to_string(),
                    visible: true,
                    interactive: false,
                },
                CredentialField {
                    id: 1,
                    field_type: FieldType::PasswordText,
                    label: "PIN".to_string(),
                    value: String::new(),
                    visible: true,
                    interactive: true,
                },
            ],
        }]
    }

    fn serialize(
        &self,
        username: &str,
        domain: &str,
        secret: &str,
    ) -> Result<CredentialSerialization, LogonError> {
        if username.trim().is_empty() {
            return Err(LogonError::EmptyUsername);
        }
        if secret.len() < 4 || !secret.chars().all(|c| c.is_ascii_digit()) {
            return Err(LogonError::InvalidPinFormat);
        }
        Ok(CredentialSerialization {
            provider_guid: self.guid().to_string(),
            auth_package: "CloudAP".to_string(),
            username: username.to_string(),
            domain: domain.to_string(),
            password_fingerprint: fnv1a_64(secret.as_bytes()),
            auto_logon: false,
        })
    }
}

/// Instant `AutoAdminLogon = 1` provider that bypasses interactive UI entirely.
#[derive(Debug, Default, Clone)]
pub struct AutoLogonCredentialProvider;

impl CredentialProvider for AutoLogonCredentialProvider {
    fn guid(&self) -> &'static str {
        CLSID_AUTOLOGON_CREDENTIAL_PROVIDER
    }

    fn name(&self) -> &'static str {
        "AutoAdminLogonProvider"
    }

    fn supports_scenario(&self, scenario: UsageScenario) -> bool {
        matches!(scenario, UsageScenario::Logon)
    }

    fn enumerate_tiles(
        &self,
        _scenario: UsageScenario,
        _default_user: &str,
        _domain: &str,
    ) -> Vec<CredentialTile> {
        // Fast path bypasses rendering any interactive tile.
        Vec::new()
    }

    fn serialize(
        &self,
        username: &str,
        domain: &str,
        secret: &str,
    ) -> Result<CredentialSerialization, LogonError> {
        if username.trim().is_empty() {
            return Err(LogonError::EmptyUsername);
        }
        Ok(CredentialSerialization {
            provider_guid: self.guid().to_string(),
            auth_package: "MSV1_0".to_string(),
            username: username.to_string(),
            domain: domain.to_string(),
            password_fingerprint: fnv1a_64(secret.as_bytes()),
            auto_logon: true,
        })
    }
}

/// Registry-backed `Winlogon` auto-logon settings (`HKLM\...\Winlogon`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoAdminLogonConfig {
    /// Mirrors `AutoAdminLogon` (`"1"` = enabled, `"0"` = disabled).
    pub auto_admin_logon: bool,
    /// Default user profile name (`"Administrator"` or `"User"`).
    pub default_user_name: String,
    /// Machine or domain name (`"VIBEOS"`).
    pub default_domain_name: String,
    /// Optional password stored in LSA secrets (`DefaultPassword`).
    pub default_password: String,
    /// Optional remaining auto-logon count (`AutoLogonCount`). `None` means unlimited.
    pub auto_logon_count: Option<u32>,
    /// Mirrors `ForceAutoLogon` (re-logon even after explicit logoff).
    pub force_auto_logon: bool,
}

impl Default for AutoAdminLogonConfig {
    fn default() -> Self {
        Self::administrator()
    }
}

impl AutoAdminLogonConfig {
    /// Instant zero-stall AutoAdminLogon as `Administrator`.
    pub fn administrator() -> Self {
        Self {
            auto_admin_logon: true,
            default_user_name: "Administrator".to_string(),
            default_domain_name: "VIBEOS".to_string(),
            default_password: String::new(),
            auto_logon_count: None,
            force_auto_logon: false,
        }
    }

    /// Instant zero-stall AutoAdminLogon as standard profile `User`.
    pub fn standard_user() -> Self {
        Self {
            auto_admin_logon: true,
            default_user_name: "User".to_string(),
            default_domain_name: "VIBEOS".to_string(),
            default_password: String::new(),
            auto_logon_count: None,
            force_auto_logon: false,
        }
    }

    /// Disabled auto-logon for testing interactive credential flows.
    pub fn disabled() -> Self {
        Self {
            auto_admin_logon: false,
            default_user_name: "User".to_string(),
            default_domain_name: "VIBEOS".to_string(),
            default_password: String::new(),
            auto_logon_count: None,
            force_auto_logon: false,
        }
    }
}

/// Token mandatory integrity level.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IntegrityLevel {
    Low,
    Medium,
    High,
    System,
}

/// Primary interactive logon token produced by `lsass.exe` / `LogonUI.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogonSessionToken {
    pub logon_id: u64,
    pub session_id: u32,
    pub username: String,
    pub domain: String,
    pub user_sid: String,
    pub group_sids: Vec<String>,
    pub privileges: Vec<String>,
    pub integrity_level: IntegrityLevel,
    pub is_elevated: bool,
}

/// Result of a completed logon handed off to `winlogon.exe` and `userinit.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogonOutcome {
    pub era: LogonEra,
    pub style: LogonUiStyle,
    pub fast_path_used: bool,
    pub ui_rendered: bool,
    pub stall_us: u64,
    pub token: LogonSessionToken,
    pub serialization: CredentialSerialization,
    pub environment: BTreeMap<String, String>,
}

/// Current state machine phase of `LogonUI.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogonUiState {
    Idle,
    LockCurtain,
    AwaitingCredentials,
    Authenticating,
    Authenticated,
    Locked,
}

/// Errors returned by credential providers or `LogonUiHost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogonError {
    EmptyUsername,
    InvalidPinFormat,
    PinNotSupportedForEra,
    InvalidCredentials,
    AccountLockedOut,
}

/// `LogonUI.exe` host managing era logon policy, credential providers, and AutoAdminLogon.
pub struct LogonUiHost {
    era: LogonEra,
    policy: LogonPolicy,
    auto_logon: AutoAdminLogonConfig,
    computer_name: String,
    state: LogonUiState,
    next_logon_id: u64,
    active_token: Option<LogonSessionToken>,
    password_provider: PasswordCredentialProvider,
    pin_provider: PinCredentialProvider,
    auto_provider: AutoLogonCredentialProvider,
}

impl LogonUiHost {
    pub fn new(era: LogonEra, auto_logon: AutoAdminLogonConfig) -> Self {
        let policy = LogonPolicy::for_era(era);
        let computer_name = if auto_logon.default_domain_name.is_empty() {
            "VIBEOS".to_string()
        } else {
            auto_logon.default_domain_name.clone()
        };
        Self {
            era,
            policy,
            auto_logon,
            computer_name,
            state: LogonUiState::Idle,
            next_logon_id: 0x0003_E700,
            active_token: None,
            password_provider: PasswordCredentialProvider,
            pin_provider: PinCredentialProvider,
            auto_provider: AutoLogonCredentialProvider,
        }
    }

    pub fn policy(&self) -> &LogonPolicy {
        &self.policy
    }

    pub fn state(&self) -> LogonUiState {
        self.state
    }

    pub fn active_token(&self) -> Option<&LogonSessionToken> {
        self.active_token.as_ref()
    }

    /// Evaluates `AutoAdminLogon = 1` (or Win3.1 direct shell).
    ///
    /// When enabled and `auto_logon_count` is not exhausted, flies straight past
    /// LogonUI with `stall_us == 0` and `ui_rendered == false`.
    pub fn try_auto_logon(&mut self) -> Option<LogonOutcome> {
        let count_ok = match self.auto_logon.auto_logon_count {
            Some(0) => false,
            Some(_) | None => true,
        };
        let should_fast_path =
            self.policy.style == LogonUiStyle::Win31DirectShell
                || (self.auto_logon.auto_admin_logon && count_ok);

        if !should_fast_path {
            self.state = if self.policy.has_lock_screen_curtain {
                LogonUiState::LockCurtain
            } else {
                LogonUiState::AwaitingCredentials
            };
            return None;
        }

        if let Some(ref mut count) = self.auto_logon.auto_logon_count {
            *count = count.saturating_sub(1);
        }

        let username = if self.auto_logon.default_user_name.trim().is_empty() {
            "Administrator".to_string()
        } else {
            self.auto_logon.default_user_name.clone()
        };
        let domain = if self.auto_logon.default_domain_name.trim().is_empty() {
            self.computer_name.clone()
        } else {
            self.auto_logon.default_domain_name.clone()
        };

        let serialization = self
            .auto_provider
            .serialize(&username, &domain, &self.auto_logon.default_password)
            .expect("auto logon username is non-empty");
        let token = self.mint_token(&username, &domain, 1);
        let environment = build_user_environment(self.era, &username, &domain, &self.computer_name);

        self.active_token = Some(token.clone());
        self.state = LogonUiState::Authenticated;

        Some(LogonOutcome {
            era: self.era,
            style: self.policy.style,
            fast_path_used: true,
            ui_rendered: false,
            stall_us: 0,
            token,
            serialization,
            environment,
        })
    }

    /// Dismisses the Win8.1/10/11 Lock Screen curtain to show credential tiles.
    pub fn dismiss_lock_curtain(&mut self) {
        if self.state == LogonUiState::LockCurtain {
            self.state = LogonUiState::AwaitingCredentials;
        }
    }

    /// Enumerates active credential provider tiles for the current era and scenario.
    pub fn enumerate_tiles(&mut self, scenario: UsageScenario) -> Vec<CredentialTile> {
        if self.state == LogonUiState::LockCurtain {
            self.state = LogonUiState::AwaitingCredentials;
        }
        let default_user = if self.auto_logon.default_user_name.is_empty() {
            "User"
        } else {
            self.auto_logon.default_user_name.as_str()
        };
        let mut tiles = self
            .password_provider
            .enumerate_tiles(scenario, default_user, &self.computer_name);
        if self.policy.supports_pin_logon {
            tiles.extend(self.pin_provider.enumerate_tiles(
                scenario,
                default_user,
                &self.computer_name,
            ));
        }
        tiles
    }

    /// Interactive password logon through `PasswordCredentialProvider`.
    pub fn submit_password_logon(
        &mut self,
        username: &str,
        domain: &str,
        password: &str,
    ) -> Result<LogonOutcome, LogonError> {
        self.state = LogonUiState::Authenticating;
        let dom = if domain.trim().is_empty() {
            self.computer_name.clone()
        } else {
            domain.to_string()
        };
        let serialization = self.password_provider.serialize(username, &dom, password)?;
        let token = self.mint_token(username, &dom, 1);
        let environment = build_user_environment(self.era, username, &dom, &self.computer_name);

        self.active_token = Some(token.clone());
        self.state = LogonUiState::Authenticated;

        Ok(LogonOutcome {
            era: self.era,
            style: self.policy.style,
            fast_path_used: false,
            ui_rendered: true,
            stall_us: 0,
            token,
            serialization,
            environment,
        })
    }

    /// Interactive Windows Hello PIN logon (Win8.1/10/11 only).
    pub fn submit_pin_logon(
        &mut self,
        username: &str,
        domain: &str,
        pin: &str,
    ) -> Result<LogonOutcome, LogonError> {
        if !self.policy.supports_pin_logon {
            return Err(LogonError::PinNotSupportedForEra);
        }
        self.state = LogonUiState::Authenticating;
        let dom = if domain.trim().is_empty() {
            self.computer_name.clone()
        } else {
            domain.to_string()
        };
        let serialization = self.pin_provider.serialize(username, &dom, pin)?;
        let token = self.mint_token(username, &dom, 1);
        let environment = build_user_environment(self.era, username, &dom, &self.computer_name);

        self.active_token = Some(token.clone());
        self.state = LogonUiState::Authenticated;

        Ok(LogonOutcome {
            era: self.era,
            style: self.policy.style,
            fast_path_used: false,
            ui_rendered: true,
            stall_us: 0,
            token,
            serialization,
            environment,
        })
    }

    /// Locks the active interactive session.
    pub fn lock_workstation(&mut self) {
        if self.state == LogonUiState::Authenticated {
            self.state = LogonUiState::Locked;
        }
    }

    /// Unlocks a locked workstation for the active user.
    pub fn unlock_workstation(&mut self, password: &str) -> Result<(), LogonError> {
        if self.state != LogonUiState::Locked {
            return Ok(());
        }
        let user = self
            .active_token
            .as_ref()
            .map(|t| t.username.clone())
            .ok_or(LogonError::InvalidCredentials)?;
        let dom = self
            .active_token
            .as_ref()
            .map(|t| t.domain.clone())
            .unwrap_or_else(|| self.computer_name.clone());
        let _ = self.password_provider.serialize(&user, &dom, password)?;
        self.state = LogonUiState::Authenticated;
        Ok(())
    }

    fn mint_token(&mut self, username: &str, domain: &str, session_id: u32) -> LogonSessionToken {
        let logon_id = self.next_logon_id;
        self.next_logon_id += 1;

        let is_admin = username.eq_ignore_ascii_case("Administrator")
            || username.eq_ignore_ascii_case("Admin")
            || username.eq_ignore_ascii_case("User");
        let user_sid = build_user_sid(username);

        let mut group_sids = vec![
            "S-1-1-0".to_string(),       // Everyone
            "S-1-5-4".to_string(),       // Interactive
            "S-1-5-11".to_string(),      // Authenticated Users
            "S-1-5-32-545".to_string(),  // BUILTIN\Users
        ];
        if is_admin {
            group_sids.push("S-1-5-32-544".to_string()); // BUILTIN\Administrators
        }

        let mut privileges = vec![
            "SeChangeNotifyPrivilege".to_string(),
            "SeShutdownPrivilege".to_string(),
            "SeUndockPrivilege".to_string(),
        ];
        if is_admin {
            privileges.extend([
                "SeDebugPrivilege".to_string(),
                "SeBackupPrivilege".to_string(),
                "SeRestorePrivilege".to_string(),
                "SeTakeOwnershipPrivilege".to_string(),
                "SeLoadDriverPrivilege".to_string(),
                "SeSecurityPrivilege".to_string(),
            ]);
        }

        LogonSessionToken {
            logon_id,
            session_id,
            username: username.to_string(),
            domain: domain.to_string(),
            user_sid,
            group_sids,
            privileges,
            integrity_level: if is_admin {
                IntegrityLevel::High
            } else {
                IntegrityLevel::Medium
            },
            is_elevated: is_admin,
        }
    }
}

/// Deterministically derives a Windows user SID (`-500` for Administrator, `-1001+` for others).
pub fn build_user_sid(username: &str) -> String {
    if username.eq_ignore_ascii_case("Administrator") {
        format!("{}-500", DEFAULT_MACHINE_DOMAIN_SID)
    } else if username.eq_ignore_ascii_case("Guest") {
        format!("{}-501", DEFAULT_MACHINE_DOMAIN_SID)
    } else {
        let rid = 1001 + (fnv1a_64(username.to_ascii_lowercase().as_bytes()) % 9000) as u32;
        format!("{}-{}", DEFAULT_MACHINE_DOMAIN_SID, rid)
    }
}

/// Builds the era-accurate user environment block (`USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, etc.).
pub fn build_user_environment(
    era: LogonEra,
    username: &str,
    domain: &str,
    computer_name: &str,
) -> BTreeMap<String, String> {
    let sysroot = era.system_root();
    let user_profile = if matches!(era, LogonEra::Win31) {
        sysroot.to_string()
    } else {
        format!("{}\\{}", era.profile_base_dir(), username)
    };

    let (appdata, local_appdata, temp_dir) = match era {
        LogonEra::Win31 | LogonEra::Win95 | LogonEra::Win98 | LogonEra::WinMe => (
            format!("{}\\Application Data", user_profile),
            format!("{}\\Local Settings\\Application Data", user_profile),
            format!("{}\\TEMP", sysroot),
        ),
        LogonEra::WinNt4 | LogonEra::Win2k | LogonEra::WinXp | LogonEra::ReactOs => (
            format!("{}\\Application Data", user_profile),
            format!("{}\\Local Settings\\Application Data", user_profile),
            format!("{}\\Local Settings\\Temp", user_profile),
        ),
        LogonEra::WinVista | LogonEra::Win7 | LogonEra::Win81 | LogonEra::Win10 | LogonEra::Win11 => {
            (
                format!("{}\\AppData\\Roaming", user_profile),
                format!("{}\\AppData\\Local", user_profile),
                format!("{}\\AppData\\Local\\Temp", user_profile),
            )
        }
    };

    let home_path = user_profile
        .strip_prefix("C:")
        .unwrap_or("\\")
        .to_string();

    let comspec = if era.is_win9x() {
        format!("{}\\COMMAND.COM", sysroot)
    } else {
        format!("{}\\system32\\cmd.exe", sysroot)
    };

    let default_path = if era.is_win9x() {
        format!("{};{}\\COMMAND", sysroot, sysroot)
    } else {
        format!(
            "{}\\system32;{};{}\\System32\\Wbem",
            sysroot, sysroot, sysroot
        )
    };

    let mut env = BTreeMap::new();
    env.insert("USERNAME".to_string(), username.to_string());
    env.insert("USERDOMAIN".to_string(), domain.to_string());
    env.insert("COMPUTERNAME".to_string(), computer_name.to_string());
    env.insert("USERPROFILE".to_string(), user_profile);
    env.insert("APPDATA".to_string(), appdata);
    env.insert("LOCALAPPDATA".to_string(), local_appdata);
    env.insert("TEMP".to_string(), temp_dir.clone());
    env.insert("TMP".to_string(), temp_dir);
    env.insert("HOMEDRIVE".to_string(), "C:".to_string());
    env.insert("HOMEPATH".to_string(), home_path);
    env.insert("SYSTEMDRIVE".to_string(), "C:".to_string());
    env.insert("SYSTEMROOT".to_string(), sysroot.to_string());
    env.insert("WINDIR".to_string(), sysroot.to_string());
    env.insert("COMSPEC".to_string(), comspec);
    env.insert("PATH".to_string(), default_path);
    env.insert(
        "PATHEXT".to_string(),
        ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC".to_string(),
    );
    env.insert("PROGRAMFILES".to_string(), "C:\\Program Files".to_string());
    env.insert("PUBLIC".to_string(), "C:\\Users\\Public".to_string());
    env.insert(
        "ALLUSERSPROFILE".to_string(),
        if matches!(
            era,
            LogonEra::WinVista | LogonEra::Win7 | LogonEra::Win81 | LogonEra::Win10 | LogonEra::Win11
        ) {
            "C:\\ProgramData".to_string()
        } else {
            format!("{}\\All Users", era.profile_base_dir())
        },
    );
    env
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn era_policies_match_expected_styles() {
        assert_eq!(
            LogonPolicy::for_era(LogonEra::Win98).style,
            LogonUiStyle::Win9xQuickLogon
        );
        assert_eq!(
            LogonPolicy::for_era(LogonEra::WinNt4).style,
            LogonUiStyle::GinaClassicDialog
        );
        assert!(LogonPolicy::for_era(LogonEra::Win2k).require_ctrl_alt_del);
        assert_eq!(
            LogonPolicy::for_era(LogonEra::WinXp).style,
            LogonUiStyle::XpWelcomeScreen
        );
        assert_eq!(
            LogonPolicy::for_era(LogonEra::Win7).style,
            LogonUiStyle::Vista7GlassLogonUi
        );
        let win11 = LogonPolicy::for_era(LogonEra::Win11);
        assert_eq!(win11.style, LogonUiStyle::ModernLockAndAcrylic);
        assert!(win11.has_lock_screen_curtain);
        assert!(win11.supports_pin_logon);
        assert_eq!(win11.surface_material, "Mica");
    }

    #[test]
    fn auto_admin_logon_fast_path_has_zero_stall_and_full_env() {
        let mut host = LogonUiHost::new(LogonEra::WinXp, AutoAdminLogonConfig::administrator());
        let outcome = host.try_auto_logon().expect("auto logon should fire");
        assert!(outcome.fast_path_used);
        assert!(!outcome.ui_rendered);
        assert_eq!(outcome.stall_us, 0);
        assert_eq!(outcome.token.username, "Administrator");
        assert!(outcome.token.user_sid.ends_with("-500"));
        assert!(outcome.token.is_elevated);
        assert_eq!(
            outcome.environment.get("USERPROFILE").map(String::as_str),
            Some("C:\\Documents and Settings\\Administrator")
        );
        assert_eq!(
            outcome.environment.get("APPDATA").map(String::as_str),
            Some("C:\\Documents and Settings\\Administrator\\Application Data")
        );
        assert_eq!(
            outcome.environment.get("TEMP").map(String::as_str),
            Some("C:\\Documents and Settings\\Administrator\\Local Settings\\Temp")
        );
    }

    #[test]
    fn auto_logon_count_decrements_and_falls_back_to_ui() {
        let mut cfg = AutoAdminLogonConfig::standard_user();
        cfg.auto_logon_count = Some(1);
        let mut host = LogonUiHost::new(LogonEra::Win11, cfg);

        assert!(host.try_auto_logon().is_some());
        assert!(host.try_auto_logon().is_none());
        assert_eq!(host.state(), LogonUiState::LockCurtain);

        host.dismiss_lock_curtain();
        assert_eq!(host.state(), LogonUiState::AwaitingCredentials);
        let tiles = host.enumerate_tiles(UsageScenario::Logon);
        assert_eq!(tiles.len(), 2); // Password + PIN on Win11
    }

    #[test]
    fn pin_logon_validation_and_lock_unlock_flow() {
        let mut host = LogonUiHost::new(LogonEra::Win10, AutoAdminLogonConfig::disabled());
        assert_eq!(
            host.submit_pin_logon("User", "VIBEOS", "12"),
            Err(LogonError::InvalidPinFormat)
        );
        let outcome = host
            .submit_pin_logon("User", "VIBEOS", "1234")
            .expect("valid PIN should succeed");
        assert_eq!(outcome.serialization.auth_package, "CloudAP");

        host.lock_workstation();
        assert_eq!(host.state(), LogonUiState::Locked);
        host.unlock_workstation("pw").expect("unlock should succeed");
        assert_eq!(host.state(), LogonUiState::Authenticated);

        // Win7 does not support PIN logon.
        let mut win7_host = LogonUiHost::new(LogonEra::Win7, AutoAdminLogonConfig::disabled());
        assert_eq!(
            win7_host.submit_pin_logon("User", "VIBEOS", "1234"),
            Err(LogonError::PinNotSupportedForEra)
        );
    }
}
