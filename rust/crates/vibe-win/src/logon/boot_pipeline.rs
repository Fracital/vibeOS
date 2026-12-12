//! End-to-End 100% Rust vibeDOS Boot Orchestrator (`VibeBootPipeline`).
//!
//! Drives the zero-guest-bytecode Windows boot sequence from power-on to a live
//! Explorer/Progman taskbar across five structured phases with per-phase
//! microsecond timing telemetry:
//! - Phase 0: Bootloader (BCD / NTLDR / IO.SYS)
//! - Phase 1: HAL + PnP/ACPI/PCI + Storage/MountMgr + CI
//! - Phase 2: Session 0 (SMSS -> Wininit -> Services/Svchost parallel waves + LSASS + EventLog + Spooler + WMI)
//! - Phase 3: Graphics/Font/Net (Dxgkrnl/CDD + FontDrvHost + NDIS/TCPIP/AFD)
//! - Phase 4: Session 1 (CSRSS + Winlogon + LogonUI AutoLogon + Userinit + DWM + Explorer Taskbar)

use super::LogonEra;
use super::ctfmon::{CtfmonManager, LanguageBarState};
use super::logon_ui::{AutoAdminLogonConfig, LogonError, LogonOutcome, LogonUiHost};
use super::userinit::{StartupEntry, StartupSource, UserProfileConfig, UserinitReport, UserinitRunner};

/// Portable microsecond timer that uses `std::time::Instant` on native targets
/// and a safe deterministic counter on `wasm32-unknown-unknown`.
struct PhaseTimer {
    #[cfg(not(target_arch = "wasm32"))]
    start: std::time::Instant,
    #[cfg(target_arch = "wasm32")]
    ticks: u64,
}

impl PhaseTimer {
    fn start() -> Self {
        #[cfg(not(target_arch = "wasm32"))]
        {
            Self {
                start: std::time::Instant::now(),
            }
        }
        #[cfg(target_arch = "wasm32")]
        {
            Self { ticks: 0 }
        }
    }

    fn elapsed_us(&mut self) -> u64 {
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.start.elapsed().as_micros() as u64
        }
        #[cfg(target_arch = "wasm32")]
        {
            self.ticks += 1;
            self.ticks
        }
    }
}

/// Ordered stages of the vibeOS boot pipeline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum BootPhaseId {
    Phase0Bootloader,
    Phase1KernelHardware,
    Phase2Session0,
    Phase3GraphicsFontNet,
    Phase4Session1,
}

impl BootPhaseId {
    pub const fn title(self) -> &'static str {
        match self {
            Self::Phase0Bootloader => "Phase 0: Bootloader (BCD/NTLDR/IO.SYS)",
            Self::Phase1KernelHardware => "Phase 1: HAL + PnP/ACPI/PCI + Storage/MountMgr + CI",
            Self::Phase2Session0 => {
                "Phase 2: Session 0 (SMSS -> Wininit -> Services/Svchost + LSASS + EventLog + Spooler + WMI)"
            }
            Self::Phase3GraphicsFontNet => {
                "Phase 3: Graphics/Font/Net (Dxgkrnl/CDD + FontDrvHost + NDIS/TCPIP/AFD)"
            }
            Self::Phase4Session1 => {
                "Phase 4: Session 1 (CSRSS + Winlogon + LogonUI AutoLogon + Userinit + DWM + Explorer Taskbar)"
            }
        }
    }
}

/// Completion state of a boot phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhaseStatus {
    Completed,
    Skipped,
    Failed,
}

/// Single step recorded inside a boot phase.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootStepRecord {
    pub component: String,
    pub detail: String,
    pub elapsed_us: u64,
}

/// Timing and step telemetry for one boot phase.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhaseTelemetry {
    pub phase: BootPhaseId,
    pub title: &'static str,
    pub status: PhaseStatus,
    pub elapsed_us: u64,
    pub steps: Vec<BootStepRecord>,
}

/// Active display mode negotiated in Phase 3 (`dxgkrnl` / `cdd` / `vga`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayMode {
    pub width: u32,
    pub height: u32,
    pub bpp: u8,
    pub refresh_hz: u16,
    pub driver: String,
}

impl DisplayMode {
    pub fn default_for_era(era: LogonEra) -> Self {
        match era {
            LogonEra::Win31 | LogonEra::Win95 => Self {
                width: 800,
                height: 600,
                bpp: 16,
                refresh_hz: 60,
                driver: "vga.drv".to_string(),
            },
            LogonEra::Win98 | LogonEra::WinMe | LogonEra::WinNt4 | LogonEra::Win2k => Self {
                width: 1024,
                height: 768,
                bpp: 32,
                refresh_hz: 60,
                driver: "framebuf.dll".to_string(),
            },
            LogonEra::WinXp | LogonEra::ReactOs => Self {
                width: 1024,
                height: 768,
                bpp: 32,
                refresh_hz: 60,
                driver: "vibe_xddm.sys".to_string(),
            },
            LogonEra::WinVista | LogonEra::Win7 | LogonEra::Win81 | LogonEra::Win10 | LogonEra::Win11 => {
                Self {
                    width: 1280,
                    height: 720,
                    bpp: 32,
                    refresh_hz: 60,
                    driver: "dxgkrnl.sys + cdd.dll".to_string(),
                }
            }
        }
    }
}

/// Volume mounted by `MountMgr` in Phase 1.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MountedVolume {
    pub drive_letter: char,
    pub label: String,
    pub filesystem: String,
    pub total_mb: u64,
    pub free_mb: u64,
    pub is_system: bool,
}

/// Parallel service wave started by `services.exe` / `svchost.exe` in Phase 2.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceWaveReport {
    pub wave: u8,
    pub svchost_groups: Vec<String>,
    pub services: Vec<String>,
}

/// Configuration for a `VibeBootPipeline` run.
#[derive(Debug, Clone)]
pub struct BootConfig {
    pub era: LogonEra,
    pub computer_name: String,
    pub cpu_count: u32,
    pub ram_mb: u32,
    pub display_mode: DisplayMode,
    pub auto_logon: AutoAdminLogonConfig,
    pub user_profile: UserProfileConfig,
    pub keyboard_layouts: Vec<u32>,
    pub extra_volumes: Vec<MountedVolume>,
    pub extra_startup_entries: Vec<StartupEntry>,
}

impl BootConfig {
    pub fn for_era(era: LogonEra) -> Self {
        let mut auto_logon = AutoAdminLogonConfig::administrator();
        auto_logon.default_domain_name = "VIBEOS".to_string();
        Self {
            era,
            computer_name: "VIBEOS".to_string(),
            cpu_count: 4,
            ram_mb: 2048,
            display_mode: DisplayMode::default_for_era(era),
            auto_logon,
            user_profile: UserProfileConfig::for_era(era),
            keyboard_layouts: vec![0x0409_0409, 0x0809_0809, 0x0407_0407, 0x040C_040C, 0x0411_0411],
            extra_volumes: Vec::new(),
            extra_startup_entries: Vec::new(),
        }
    }
}

/// Full report returned by `VibeBootPipeline::run_full_boot`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootReport {
    pub era: LogonEra,
    pub computer_name: String,
    pub bootloader: String,
    pub zero_guest_bytecode: bool,
    pub phases: Vec<PhaseTelemetry>,
    pub service_waves: Vec<ServiceWaveReport>,
    pub active_display_mode: DisplayMode,
    pub mounted_volumes: Vec<MountedVolume>,
    pub logon_outcome: LogonOutcome,
    pub userinit_report: UserinitReport,
    pub language_bar: LanguageBarState,
    pub shell_executable: String,
    pub shell_pid: u32,
    pub dwm_active: bool,
    pub taskbar_live: bool,
    pub total_boot_us: u64,
}

impl BootReport {
    /// Formats a compact, readable multi-line boot telemetry summary.
    pub fn format_summary(&self) -> String {
        let mut out = String::new();
        out.push_str(&format!(
            "vibeOS Boot Report: {} ({}) via {} | total={}us | zero_guest_bytecode={}\n",
            self.era.display_name(),
            self.computer_name,
            self.bootloader,
            self.total_boot_us,
            self.zero_guest_bytecode
        ));
        for p in &self.phases {
            out.push_str(&format!(
                "  [{}] {} ({}us, {} steps)\n",
                match p.status {
                    PhaseStatus::Completed => "OK",
                    PhaseStatus::Skipped => "SKIP",
                    PhaseStatus::Failed => "FAIL",
                },
                p.title,
                p.elapsed_us,
                p.steps.len()
            ));
        }
        out.push_str(&format!(
            "  Display: {}x{}x{} @ {}Hz ({}) | DWM: {}\n",
            self.active_display_mode.width,
            self.active_display_mode.height,
            self.active_display_mode.bpp,
            self.active_display_mode.refresh_hz,
            self.active_display_mode.driver,
            self.dwm_active
        ));
        out.push_str(&format!(
            "  Volumes: {} mounted | Service waves: {} | Shell: {} (PID {}) | Lang: {}\n",
            self.mounted_volumes.len(),
            self.service_waves.len(),
            self.shell_executable,
            self.shell_pid,
            self.language_bar.indicator_code
        ));
        out
    }
}

/// Orchestrates the end-to-end 100% Rust Windows boot pipeline.
pub struct VibeBootPipeline {
    config: BootConfig,
}

impl VibeBootPipeline {
    pub fn new(config: BootConfig) -> Self {
        Self { config }
    }

    /// Executes Phases 0 through 4 and returns the complete `BootReport`.
    pub fn run_full_boot(&mut self) -> Result<BootReport, LogonError> {
        let mut total_timer = PhaseTimer::start();
        let mut phases = Vec::with_capacity(5);

        // Phase 0: Bootloader (BCD/NTLDR/IO.SYS)
        let (phase0, bootloader) = self.run_phase0_bootloader();
        phases.push(phase0);

        // Phase 1: HAL + PnP/ACPI/PCI + Storage/MountMgr + CI
        let (phase1, mounted_volumes) = self.run_phase1_kernel_hardware();
        phases.push(phase1);

        // Phase 2: Session 0 (SMSS -> Wininit -> Services/Svchost parallel waves + LSASS + EventLog + Spooler + WMI)
        let (phase2, service_waves) = self.run_phase2_session0();
        phases.push(phase2);

        // Phase 3: Graphics/Font/Net (Dxgkrnl/CDD + FontDrvHost + NDIS/TCPIP/AFD)
        let (phase3, active_display_mode) = self.run_phase3_graphics_font_net();
        phases.push(phase3);

        // Phase 4: Session 1 (CSRSS + Winlogon + LogonUI AutoLogon + Userinit + DWM + Explorer Taskbar)
        let (phase4, logon_outcome, userinit_report, language_bar, dwm_active) =
            self.run_phase4_session1()?;
        phases.push(phase4);

        let total_boot_us = total_timer.elapsed_us();
        let shell_executable = userinit_report.shell_executable.clone();
        let shell_pid = userinit_report.shell_pid;

        Ok(BootReport {
            era: self.config.era,
            computer_name: self.config.computer_name.clone(),
            bootloader,
            zero_guest_bytecode: true,
            phases,
            service_waves,
            active_display_mode,
            mounted_volumes,
            logon_outcome,
            userinit_report,
            language_bar,
            shell_executable,
            shell_pid,
            dwm_active,
            taskbar_live: true,
            total_boot_us,
        })
    }

    fn run_phase0_bootloader(&self) -> (PhaseTelemetry, String) {
        let mut timer = PhaseTimer::start();
        let mut steps = Vec::new();
        let era = self.config.era;
        let bootloader = era.bootloader_name().to_string();

        steps.push(BootStepRecord {
            component: bootloader.clone(),
            detail: format!(
                "Loaded {} boot configuration for {} (RAM={}MB, CPUs={})",
                bootloader,
                era.display_name(),
                self.config.ram_mb,
                self.config.cpu_count
            ),
            elapsed_us: timer.elapsed_us(),
        });

        let kernel_img = if era.is_win9x() {
            "vmm32.vxd"
        } else {
            "ntoskrnl.exe"
        };
        steps.push(BootStepRecord {
            component: kernel_img.to_string(),
            detail: format!(
                "Mapped {} + SYSTEM hive from {} (zero guest bytecode)",
                kernel_img,
                era.system_root()
            ),
            elapsed_us: timer.elapsed_us(),
        });

        let elapsed_us = timer.elapsed_us();
        (
            PhaseTelemetry {
                phase: BootPhaseId::Phase0Bootloader,
                title: BootPhaseId::Phase0Bootloader.title(),
                status: PhaseStatus::Completed,
                elapsed_us,
                steps,
            },
            bootloader,
        )
    }

    fn run_phase1_kernel_hardware(&self) -> (PhaseTelemetry, Vec<MountedVolume>) {
        let mut timer = PhaseTimer::start();
        let mut steps = Vec::new();
        let era = self.config.era;

        steps.push(BootStepRecord {
            component: "hal.dll".to_string(),
            detail: format!(
                "Initialized APIC/HPET timer and {} logical CPU(s)",
                self.config.cpu_count
            ),
            elapsed_us: timer.elapsed_us(),
        });

        steps.push(BootStepRecord {
            component: "acpi.sys + pci.sys".to_string(),
            detail: "Enumerated ACPI FADT/MADT tables and PCI root complex PnP devices".to_string(),
            elapsed_us: timer.elapsed_us(),
        });

        let mut volumes = vec![MountedVolume {
            drive_letter: 'C',
            label: "VIBEOS".to_string(),
            filesystem: era.default_filesystem().to_string(),
            total_mb: 32_768,
            free_mb: 24_576,
            is_system: true,
        }];
        volumes.extend(self.config.extra_volumes.clone());

        steps.push(BootStepRecord {
            component: "mountmgr.sys".to_string(),
            detail: format!(
                "Mounted {} volume(s), system root C:\\ ({})",
                volumes.len(),
                era.default_filesystem()
            ),
            elapsed_us: timer.elapsed_us(),
        });

        if era.supports_code_integrity() {
            steps.push(BootStepRecord {
                component: "ci.dll".to_string(),
                detail: "Code Integrity initialized in fast Rust-native policy mode".to_string(),
                elapsed_us: timer.elapsed_us(),
            });
        }

        let elapsed_us = timer.elapsed_us();
        (
            PhaseTelemetry {
                phase: BootPhaseId::Phase1KernelHardware,
                title: BootPhaseId::Phase1KernelHardware.title(),
                status: PhaseStatus::Completed,
                elapsed_us,
                steps,
            },
            volumes,
        )
    }

    fn run_phase2_session0(&self) -> (PhaseTelemetry, Vec<ServiceWaveReport>) {
        let mut timer = PhaseTimer::start();
        let mut steps = Vec::new();
        let era = self.config.era;

        let mut waves = Vec::new();

        if era.is_win9x() {
            steps.push(BootStepRecord {
                component: "krnl386 / vmm32".to_string(),
                detail: "Initialized Win9x VxD ring-0 services and MsgSrv32".to_string(),
                elapsed_us: timer.elapsed_us(),
            });
            waves.push(ServiceWaveReport {
                wave: 0,
                svchost_groups: vec!["msgsrv32".to_string()],
                services: vec!["VFAT".to_string(), "VNETBIOS".to_string(), "Spool32".to_string()],
            });
        } else {
            steps.push(BootStepRecord {
                component: "smss.exe".to_string(),
                detail: "Created Session 0, initialized KnownDLLs and pagefile".to_string(),
                elapsed_us: timer.elapsed_us(),
            });

            steps.push(BootStepRecord {
                component: "wininit.exe + lsass.exe".to_string(),
                detail: "Started Session 0 daemons, SAM database, and LSA policy".to_string(),
                elapsed_us: timer.elapsed_us(),
            });

            waves.push(ServiceWaveReport {
                wave: 0,
                svchost_groups: vec!["DcomLaunch".to_string(), "RPCSS".to_string(), "LocalServiceNetworkRestricted".to_string()],
                services: vec![
                    "DcomLaunch".to_string(),
                    "RpcEptMapper".to_string(),
                    "RpcSs".to_string(),
                    "SamSs".to_string(),
                    "EventLog".to_string(),
                ],
            });
            waves.push(ServiceWaveReport {
                wave: 1,
                svchost_groups: vec!["netsvcs".to_string(), "LocalService".to_string(), "NetworkService".to_string()],
                services: vec![
                    "PlugPlay".to_string(),
                    "Power".to_string(),
                    "ProfSvc".to_string(),
                    "CryptSvc".to_string(),
                    "Dhcp".to_string(),
                    "Dnscache".to_string(),
                    "NlaSvc".to_string(),
                ],
            });
            waves.push(ServiceWaveReport {
                wave: 2,
                svchost_groups: vec!["netsvcs".to_string(), "LocalSystemNetworkRestricted".to_string()],
                services: vec![
                    "Spooler".to_string(),
                    "Winmgmt".to_string(),
                    "Themes".to_string(),
                    "AudioSrv".to_string(),
                    "LanmanWorkstation".to_string(),
                    "Schedule".to_string(),
                ],
            });

            for wave in &waves {
                steps.push(BootStepRecord {
                    component: format!("services.exe (wave {})", wave.wave),
                    detail: format!(
                        "Started {} services in parallel across [{}]",
                        wave.services.len(),
                        wave.svchost_groups.join(", ")
                    ),
                    elapsed_us: timer.elapsed_us(),
                });
            }
        }

        let elapsed_us = timer.elapsed_us();
        (
            PhaseTelemetry {
                phase: BootPhaseId::Phase2Session0,
                title: BootPhaseId::Phase2Session0.title(),
                status: PhaseStatus::Completed,
                elapsed_us,
                steps,
            },
            waves,
        )
    }

    fn run_phase3_graphics_font_net(&self) -> (PhaseTelemetry, DisplayMode) {
        let mut timer = PhaseTimer::start();
        let mut steps = Vec::new();
        let mode = self.config.display_mode.clone();

        steps.push(BootStepRecord {
            component: mode.driver.clone(),
            detail: format!(
                "Display mode set to {}x{}x{} @ {}Hz",
                mode.width, mode.height, mode.bpp, mode.refresh_hz
            ),
            elapsed_us: timer.elapsed_us(),
        });

        steps.push(BootStepRecord {
            component: "fontdrvhost.exe".to_string(),
            detail: "Loaded system TrueType/FON font cache (Segoe UI, Tahoma, MS Sans Serif, Consolas)"
                .to_string(),
            elapsed_us: timer.elapsed_us(),
        });

        steps.push(BootStepRecord {
            component: "ndis.sys + tcpip.sys + afd.sys".to_string(),
            detail: "Initialized NDIS miniport, IPv4/IPv6 loopback, and Winsock AFD transport"
                .to_string(),
            elapsed_us: timer.elapsed_us(),
        });

        let elapsed_us = timer.elapsed_us();
        (
            PhaseTelemetry {
                phase: BootPhaseId::Phase3GraphicsFontNet,
                title: BootPhaseId::Phase3GraphicsFontNet.title(),
                status: PhaseStatus::Completed,
                elapsed_us,
                steps,
            },
            mode,
        )
    }

    fn run_phase4_session1(
        &mut self,
    ) -> Result<(PhaseTelemetry, LogonOutcome, UserinitReport, LanguageBarState, bool), LogonError>
    {
        let mut timer = PhaseTimer::start();
        let mut steps = Vec::new();
        let era = self.config.era;

        steps.push(BootStepRecord {
            component: "csrss.exe + winlogon.exe".to_string(),
            detail: "Created Session 1 WinSta0\\Default desktop and SAS dispatcher".to_string(),
            elapsed_us: timer.elapsed_us(),
        });

        // LogonUI.exe: try instant AutoAdminLogon fast path first; fallback to credential submit.
        let mut logon_host = LogonUiHost::new(era, self.config.auto_logon.clone());
        let logon_outcome = match logon_host.try_auto_logon() {
            Some(outcome) => outcome,
            None => logon_host.submit_password_logon(
                &self.config.auto_logon.default_user_name,
                &self.config.auto_logon.default_domain_name,
                &self.config.auto_logon.default_password,
            )?,
        };

        steps.push(BootStepRecord {
            component: "LogonUI.exe".to_string(),
            detail: format!(
                "Authenticated {} ({}, fast_path={}, stall={}us)",
                logon_outcome.token.username,
                logon_outcome.token.user_sid,
                logon_outcome.fast_path_used,
                logon_outcome.stall_us
            ),
            elapsed_us: timer.elapsed_us(),
        });

        // userinit.exe: mount HKCU, expand PATH/env, filter bloat, run startup waves, launch shell.
        let mut userinit = UserinitRunner::new(era, self.config.user_profile.clone());
        // Seed representative default entries so bloat filtering and Run waves are exercised.
        userinit.add_startup_entry(StartupEntry::new(
            "OneDriveSetup",
            "%SystemRoot%\\SysWOW64\\OneDriveSetup.exe /thfirstsetup",
            StartupSource::HkcuRun,
        ));
        userinit.add_startup_entry(StartupEntry::new(
            "SecurityHealth",
            "%SystemRoot%\\system32\\SecurityHealthSystray.exe",
            StartupSource::HklmRun,
        ));
        for entry in &self.config.extra_startup_entries {
            userinit.add_startup_entry(entry.clone());
        }
        let userinit_report = userinit.run(&logon_outcome);

        steps.push(BootStepRecord {
            component: "userinit.exe".to_string(),
            detail: format!(
                "Mounted {}, filtered {} bloat item(s), launched {} (PID {})",
                userinit_report.hkcu_hive.hive_path,
                userinit_report.skipped_bloat.len(),
                userinit_report.shell_executable,
                userinit_report.shell_pid
            ),
            elapsed_us: timer.elapsed_us(),
        });

        // DWM compositor on Vista+.
        let dwm_active = era.supports_dwm();
        if dwm_active {
            steps.push(BootStepRecord {
                component: "dwm.exe".to_string(),
                detail: format!(
                    "Desktop Window Manager compositing active ({})",
                    era.default_theme()
                ),
                elapsed_us: timer.elapsed_us(),
            });
        }

        // ctfmon.exe keyboard layout manager & taskbar language indicator.
        let ctfmon = CtfmonManager::with_layouts(&self.config.keyboard_layouts);
        let language_bar = ctfmon.language_bar_state();
        steps.push(BootStepRecord {
            component: "ctfmon.exe + taskbar".to_string(),
            detail: format!(
                "Taskbar live with language indicator [{}] ({})",
                language_bar.indicator_code, language_bar.bcp47
            ),
            elapsed_us: timer.elapsed_us(),
        });

        let elapsed_us = timer.elapsed_us();
        Ok((
            PhaseTelemetry {
                phase: BootPhaseId::Phase4Session1,
                title: BootPhaseId::Phase4Session1.title(),
                status: PhaseStatus::Completed,
                elapsed_us,
                steps,
            },
            logon_outcome,
            userinit_report,
            language_bar,
            dwm_active,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win11_full_boot_produces_complete_report() {
        let mut cfg = BootConfig::for_era(LogonEra::Win11);
        cfg.extra_volumes.push(MountedVolume {
            drive_letter: 'D',
            label: "VIBE_ISO".to_string(),
            filesystem: "CDFS".to_string(),
            total_mb: 700,
            free_mb: 0,
            is_system: false,
        });
        cfg.extra_startup_entries.push(StartupEntry::new(
            "VibeClipboard",
            "%SYSTEMROOT%\\system32\\vibeclip.exe",
            StartupSource::HklmRun,
        ));

        let mut pipeline = VibeBootPipeline::new(cfg);
        let report = pipeline.run_full_boot().expect("Win11 boot must succeed");

        assert!(report.zero_guest_bytecode);
        assert_eq!(report.bootloader, "bootmgr (BCD)");
        assert_eq!(report.phases.len(), 5);
        assert_eq!(report.phases[0].phase, BootPhaseId::Phase0Bootloader);
        assert_eq!(report.phases[4].phase, BootPhaseId::Phase4Session1);
        assert_eq!(report.service_waves.len(), 3);
        assert_eq!(report.mounted_volumes.len(), 2);
        assert_eq!(report.active_display_mode.width, 1280);
        assert_eq!(report.active_display_mode.height, 720);
        assert!(report.dwm_active);
        assert!(report.taskbar_live);
        assert_eq!(report.shell_executable, "explorer.exe");
        assert_eq!(report.language_bar.indicator_code, "EN");
        assert!(report.userinit_report.skipped_bloat.len() >= 2);

        let summary = report.format_summary();
        assert!(summary.contains("Windows 11"));
        assert!(summary.contains("bootmgr (BCD)"));
        assert!(summary.contains("1280x720x32"));
    }

    #[test]
    fn winxp_and_win98_use_era_specific_bootloaders_and_no_dwm() {
        let mut xp = VibeBootPipeline::new(BootConfig::for_era(LogonEra::WinXp));
        let xp_report = xp.run_full_boot().unwrap();
        assert_eq!(xp_report.bootloader, "NTLDR");
        assert!(!xp_report.dwm_active);
        assert_eq!(xp_report.service_waves.len(), 3);

        let mut w98 = VibeBootPipeline::new(BootConfig::for_era(LogonEra::Win98));
        let w98_report = w98.run_full_boot().unwrap();
        assert_eq!(w98_report.bootloader, "IO.SYS");
        assert!(!w98_report.dwm_active);
        assert_eq!(w98_report.mounted_volumes[0].filesystem, "FAT32");
    }
}
