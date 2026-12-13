//! `SecurityHealthService.exe` - Windows Security Health Service.
//!
//! Aggregates health telemetry across Antivirus, Firewall, SmartScreen, and
//! Device Security (TPM / Secure Boot / Core Isolation HVCI) into a unified
//! Windows Security health report.

/// Severity/health status of a security pillar or overall machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum HealthStatus {
    Healthy,
    Warning,
    Critical,
}

/// Security pillar monitored by `SecurityHealthService.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecurityPillar {
    Antivirus,
    Firewall,
    SmartScreen,
    DeviceSecurity,
}

/// Health report for one security pillar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PillarHealth {
    pub pillar: SecurityPillar,
    pub status: HealthStatus,
    pub issues: Vec<String>,
}

/// Aggregate machine health report published by `SecurityHealthService.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityHealthReport {
    pub overall: HealthStatus,
    pub pillars: Vec<PillarHealth>,
    pub action_required_count: usize,
}

/// Firewall profile state across Domain, Private, and Public networks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FirewallProfiles {
    pub domain_enabled: bool,
    pub private_enabled: bool,
    pub public_enabled: bool,
}

impl Default for FirewallProfiles {
    fn default() -> Self {
        Self {
            domain_enabled: true,
            private_enabled: true,
            public_enabled: true,
        }
    }
}

/// Windows Security Health Service (`SecurityHealthService.exe`).
#[derive(Debug, Clone)]
pub struct SecurityHealthServiceDaemon {
    pub av_realtime_enabled: bool,
    pub av_definitions_up_to_date: bool,
    pub active_threats: u32,
    pub firewall: FirewallProfiles,
    pub smartscreen_apps_enabled: bool,
    pub smartscreen_browser_enabled: bool,
    pub tpm_present: bool,
    pub secure_boot_enabled: bool,
    pub hvci_memory_integrity: bool,
}

impl Default for SecurityHealthServiceDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl SecurityHealthServiceDaemon {
    pub fn new() -> Self {
        Self {
            av_realtime_enabled: true,
            av_definitions_up_to_date: true,
            active_threats: 0,
            firewall: FirewallProfiles::default(),
            smartscreen_apps_enabled: true,
            smartscreen_browser_enabled: true,
            tpm_present: true,
            secure_boot_enabled: true,
            hvci_memory_integrity: true,
        }
    }

    /// Computes the aggregate health report across AV, Firewall, SmartScreen, and Device Security.
    pub fn evaluate_health(&self) -> SecurityHealthReport {
        let mut av_issues = Vec::new();
        let mut av_status = HealthStatus::Healthy;
        if !self.av_realtime_enabled {
            av_issues.push("Real-time virus protection is turned off".to_string());
            av_status = HealthStatus::Critical;
        }
        if self.active_threats > 0 {
            av_issues.push(format!("{} active threat(s) require action", self.active_threats));
            av_status = HealthStatus::Critical;
        }
        if !self.av_definitions_up_to_date {
            av_issues.push("Antimalware definitions are out of date".to_string());
            av_status = av_status.max(HealthStatus::Warning);
        }

        let mut fw_issues = Vec::new();
        if !self.firewall.domain_enabled {
            fw_issues.push("Domain firewall profile is off".to_string());
        }
        if !self.firewall.private_enabled {
            fw_issues.push("Private firewall profile is off".to_string());
        }
        if !self.firewall.public_enabled {
            fw_issues.push("Public firewall profile is off".to_string());
        }
        let fw_status = if !self.firewall.public_enabled {
            HealthStatus::Critical
        } else if !fw_issues.is_empty() {
            HealthStatus::Warning
        } else {
            HealthStatus::Healthy
        };

        let mut ss_issues = Vec::new();
        if !self.smartscreen_apps_enabled {
            ss_issues.push("SmartScreen for apps and files is off".to_string());
        }
        if !self.smartscreen_browser_enabled {
            ss_issues.push("SmartScreen for browser downloads is off".to_string());
        }
        let ss_status = if ss_issues.is_empty() {
            HealthStatus::Healthy
        } else {
            HealthStatus::Warning
        };

        let mut dev_issues = Vec::new();
        if !self.tpm_present {
            dev_issues.push("TPM security processor not detected".to_string());
        }
        if !self.secure_boot_enabled {
            dev_issues.push("Secure Boot is disabled".to_string());
        }
        if !self.hvci_memory_integrity {
            dev_issues.push("Core Isolation memory integrity (HVCI) is off".to_string());
        }
        let dev_status = if !self.tpm_present || !self.secure_boot_enabled {
            HealthStatus::Warning
        } else if !self.hvci_memory_integrity {
            HealthStatus::Warning
        } else {
            HealthStatus::Healthy
        };

        let pillars = vec![
            PillarHealth {
                pillar: SecurityPillar::Antivirus,
                status: av_status,
                issues: av_issues,
            },
            PillarHealth {
                pillar: SecurityPillar::Firewall,
                status: fw_status,
                issues: fw_issues,
            },
            PillarHealth {
                pillar: SecurityPillar::SmartScreen,
                status: ss_status,
                issues: ss_issues,
            },
            PillarHealth {
                pillar: SecurityPillar::DeviceSecurity,
                status: dev_status,
                issues: dev_issues,
            },
        ];

        let overall = pillars
            .iter()
            .map(|p| p.status)
            .max()
            .unwrap_or(HealthStatus::Healthy);
        let action_required_count = pillars.iter().map(|p| p.issues.len()).sum();

        SecurityHealthReport {
            overall,
            pillars,
            action_required_count,
        }
    }
}
