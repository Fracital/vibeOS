//! `RuntimeBroker.exe` - WinRT/UWP Permission Broker.
//!
//! Enforces AppContainer capability declarations, per-AppUserModelId user
//! consent, global privacy toggles (Location/Microphone/Webcam), and brokered
//! access audit logging.

use std::collections::{BTreeMap, BTreeSet};

/// WinRT/UWP capabilities brokered by `RuntimeBroker.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum UwpCapability {
    Filesystem,
    Location,
    Microphone,
    Webcam,
    Network,
    PrivateNetwork,
    Notifications,
}

/// Per-user privacy consent decision for an app capability.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsentDecision {
    Allow,
    Deny,
    Prompt,
}

/// Result of a brokered permission check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrokerCheckResult {
    Granted,
    DeniedNotDeclared,
    DeniedByUser,
    DeniedByGlobalPrivacy,
    PromptRequired,
    UnknownApp,
}

/// Permission profile for a single packaged app (`AppUserModelId`).
#[derive(Debug, Clone)]
pub struct AppPermissionProfile {
    pub aumid: String,
    pub declared_capabilities: BTreeSet<UwpCapability>,
    pub user_consent: BTreeMap<UwpCapability, ConsentDecision>,
    pub active_brokered_handles: u32,
}

impl AppPermissionProfile {
    pub fn new(aumid: impl Into<String>, declared: impl IntoIterator<Item = UwpCapability>) -> Self {
        Self {
            aumid: aumid.into(),
            declared_capabilities: declared.into_iter().collect(),
            user_consent: BTreeMap::new(),
            active_brokered_handles: 0,
        }
    }
}

/// Audit trail entry for a capability access check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerAuditRecord {
    pub aumid: String,
    pub capability: UwpCapability,
    pub result: BrokerCheckResult,
    pub resource: String,
}

/// `RuntimeBroker.exe` daemon state.
#[derive(Debug, Clone)]
pub struct RuntimeBrokerDaemon {
    pub apps: BTreeMap<String, AppPermissionProfile>,
    pub global_privacy_enabled: BTreeMap<UwpCapability, bool>,
    pub audit_log: Vec<BrokerAuditRecord>,
}

impl Default for RuntimeBrokerDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl RuntimeBrokerDaemon {
    pub fn new() -> Self {
        let mut global = BTreeMap::new();
        for cap in [
            UwpCapability::Filesystem,
            UwpCapability::Location,
            UwpCapability::Microphone,
            UwpCapability::Webcam,
            UwpCapability::Network,
            UwpCapability::PrivateNetwork,
            UwpCapability::Notifications,
        ] {
            global.insert(cap, true);
        }
        Self {
            apps: BTreeMap::new(),
            global_privacy_enabled: global,
            audit_log: Vec::new(),
        }
    }

    pub fn register_app(&mut self, profile: AppPermissionProfile) {
        self.apps.insert(profile.aumid.clone(), profile);
    }

    pub fn set_global_privacy(&mut self, cap: UwpCapability, enabled: bool) {
        self.global_privacy_enabled.insert(cap, enabled);
    }

    pub fn set_user_consent(
        &mut self,
        aumid: &str,
        cap: UwpCapability,
        decision: ConsentDecision,
    ) -> bool {
        if let Some(app) = self.apps.get_mut(aumid) {
            app.user_consent.insert(cap, decision);
            true
        } else {
            false
        }
    }

    /// Checks whether `aumid` may access `cap` for `resource`.
    pub fn check_capability(
        &mut self,
        aumid: &str,
        cap: UwpCapability,
        resource: impl Into<String>,
    ) -> BrokerCheckResult {
        let resource = resource.into();
        let global_ok = self
            .global_privacy_enabled
            .get(&cap)
            .copied()
            .unwrap_or(true);

        let result = match self.apps.get_mut(aumid) {
            None => BrokerCheckResult::UnknownApp,
            Some(app) => {
                if !app.declared_capabilities.contains(&cap) {
                    BrokerCheckResult::DeniedNotDeclared
                } else if !global_ok {
                    BrokerCheckResult::DeniedByGlobalPrivacy
                } else {
                    let default_consent = match cap {
                        UwpCapability::Network
                        | UwpCapability::PrivateNetwork
                        | UwpCapability::Notifications => ConsentDecision::Allow,
                        UwpCapability::Filesystem
                        | UwpCapability::Location
                        | UwpCapability::Microphone
                        | UwpCapability::Webcam => ConsentDecision::Prompt,
                    };
                    match app
                        .user_consent
                        .get(&cap)
                        .copied()
                        .unwrap_or(default_consent)
                    {
                        ConsentDecision::Allow => {
                            app.active_brokered_handles =
                                app.active_brokered_handles.saturating_add(1);
                            BrokerCheckResult::Granted
                        }
                        ConsentDecision::Deny => BrokerCheckResult::DeniedByUser,
                        ConsentDecision::Prompt => BrokerCheckResult::PromptRequired,
                    }
                }
            }
        };

        self.audit_log.push(BrokerAuditRecord {
            aumid: aumid.to_string(),
            capability: cap,
            result,
            resource,
        });
        result
    }
}
