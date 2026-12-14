#![forbid(unsafe_code)]

//! Reassembled per-edition Windows Update UI and orchestration state machine.
//!
//! Covers three distinct Windows Update shells in pure safe Rust:
//! - Windows 7 (`wucltux.dll` inside Control Panel `CabinetWClass`): left task pane,
//!   heraldic green/amber/red shield status banner, Aero gradient buttons, important
//!   and optional update checkboxes, and hidden update restoration.
//! - Windows 10 (`SystemSettings.exe`, `ms-settings:windowsupdate`): Fluent Settings
//!   left navigation rail with accent indicator, flat status header, primary accent
//!   button, 7-day pause, active hours editor, and update history list.
//! - Windows 11 (`SystemSettings.exe`, WinUI 3 Mica): Mica layered backdrop, rounded
//!   elevation cards, pill primary button, "Get the latest updates as soon as they're
//!   available" toggle, multi-week pause, categorized update history, and automatic or
//!   manual active hours (1 to 18 hour span).
//!
//! Self-contained module with an interactive state machine, hit-tested layout, and
//! RGBA32 software renderer with an embedded 5x7 bitmap font.

use std::fmt;

// ---------------------------------------------------------------------------
// Authentic PE, service, window class, HRESULT, and virtual key constants
// ---------------------------------------------------------------------------

pub const PE_WIN7_CPL_DLL: &str = "wucltux.dll";
pub const PE_AGENT_SERVICE_DLL: &str = "wuaueng.dll";
pub const PE_USO_CLIENT_EXE: &str = "UsoClient.exe";
pub const PE_SETTINGS_HOST_EXE: &str = "SystemSettings.exe";
pub const SERVICE_WUAUSERV: &str = "wuauserv";
pub const SERVICE_USOSVC: &str = "UsoSvc";
pub const URI_MS_SETTINGS_UPDATE: &str = "ms-settings:windowsupdate";
pub const URI_MS_SETTINGS_HISTORY: &str = "ms-settings:windowsupdate-history";
pub const URI_MS_SETTINGS_ACTIVE_HOURS: &str = "ms-settings:windowsupdate-activehours";

pub const CLASS_WIN7_CONTROL_PANEL: &str = "CabinetWClass";
pub const CLASS_MODERN_SETTINGS: &str = "ApplicationFrameWindow";
pub const CLASS_CORE_WINDOW: &str = "Windows.UI.Core.CoreWindow";

pub const S_OK: u32 = 0x0000_0000;
pub const WU_S_ALREADY_INSTALLED: u32 = 0x0024_0006;
pub const WU_E_NO_SERVICE: u32 = 0x8024_001E;
pub const WU_E_NETWORK_UNAVAILABLE: u32 = 0x8024_402C;
pub const WU_E_REBOOT_REQUIRED: u32 = 0x8024_0020;
pub const WU_E_POLICY_BLOCKED: u32 = 0x8024_002E;

pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_UP: u16 = 0x26;
pub const VK_DOWN: u16 = 0x28;
pub const VK_F5: u16 = 0x74;

pub const MIN_ACTIVE_HOURS_SPAN: u8 = 1;
pub const MAX_ACTIVE_HOURS_SPAN: u8 = 18;
pub const MAX_PAUSE_WEEKS_WIN11: u8 = 5;

// ---------------------------------------------------------------------------
// Core types and enums
// ---------------------------------------------------------------------------

/// Supported Windows Update UI editions.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum UpdateEdition {
    Win7,
    Win10,
    Win11,
}

impl UpdateEdition {
    pub const ALL: [UpdateEdition; 3] = [Self::Win7, Self::Win10, Self::Win11];

    pub const fn window_title(self) -> &'static str {
        match self {
            Self::Win7 => "Windows Update - Control Panel",
            Self::Win10 => "Settings - Update & Security",
            Self::Win11 => "Settings - Windows Update",
        }
    }

    pub const fn host_binary(self) -> &'static str {
        match self {
            Self::Win7 => PE_WIN7_CPL_DLL,
            Self::Win10 | Self::Win11 => PE_SETTINGS_HOST_EXE,
        }
    }

    pub const fn window_class(self) -> &'static str {
        match self {
            Self::Win7 => CLASS_WIN7_CONTROL_PANEL,
            Self::Win10 | Self::Win11 => CLASS_MODERN_SETTINGS,
        }
    }

    pub const fn supports_dark_mode(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn supports_mica(self) -> bool {
        matches!(self, Self::Win11)
    }
}

/// Light or dark color scheme (Win7 Control Panel always renders light).
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum ThemeMode {
    Light,
    Dark,
}

/// Active sub-view inside the Windows Update shell.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum UpdateView {
    Main,
    UpdateHistory,
    ActiveHours,
    AdvancedOptions,
}

/// Update package classification matching Windows Update history groups.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum UpdateCategory {
    Quality,
    Security,
    Driver,
    Definition,
    Feature,
    Optional,
}

impl UpdateCategory {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Quality => "Quality Updates",
            Self::Security => "Security Updates",
            Self::Driver => "Driver Updates",
            Self::Definition => "Definition Updates",
            Self::Feature => "Feature Updates",
            Self::Optional => "Optional Updates",
        }
    }
}

/// Filter tabs for the update history view.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum HistoryFilter {
    All,
    Quality,
    Driver,
    Definition,
    Other,
}

impl HistoryFilter {
    pub const ALL: [HistoryFilter; 5] = [
        Self::All,
        Self::Quality,
        Self::Driver,
        Self::Definition,
        Self::Other,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::All => "All",
            Self::Quality => "Quality",
            Self::Driver => "Driver",
            Self::Definition => "Definition",
            Self::Other => "Other",
        }
    }

    pub fn matches(self, cat: UpdateCategory) -> bool {
        match self {
            Self::All => true,
            Self::Quality => matches!(cat, UpdateCategory::Quality | UpdateCategory::Security),
            Self::Driver => matches!(cat, UpdateCategory::Driver),
            Self::Definition => matches!(cat, UpdateCategory::Definition),
            Self::Other => matches!(cat, UpdateCategory::Feature | UpdateCategory::Optional),
        }
    }
}

/// Per-package installation state.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum UpdateInstallStatus {
    Available,
    PendingDownload,
    Downloading,
    PendingInstall,
    Installing,
    PendingRestart,
    Installed,
    Failed(u32),
    Hidden,
}

impl UpdateInstallStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Available => "Available",
            Self::PendingDownload => "Pending download",
            Self::Downloading => "Downloading",
            Self::PendingInstall => "Pending install",
            Self::Installing => "Installing",
            Self::PendingRestart => "Pending restart",
            Self::Installed => "Successfully installed",
            Self::Failed(_) => "Failed to install",
            Self::Hidden => "Hidden",
        }
    }
}

/// Single Windows Update package (pending or historical).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpdateEntry {
    pub kb_id: String,
    pub title: String,
    pub category: UpdateCategory,
    pub size_mb: u32,
    pub important: bool,
    pub requires_restart: bool,
    pub status: UpdateInstallStatus,
    pub progress_pct: u8,
    pub date_label: String,
    pub selected: bool,
}

/// Win7 Control Panel automatic update policy.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Win7Policy {
    AutoInstallRecommended,
    DownloadAskInstall,
    CheckAskDownload,
    NeverCheck,
}

impl Win7Policy {
    pub const fn label(self) -> &'static str {
        match self {
            Self::AutoInstallRecommended => "Install updates automatically (recommended)",
            Self::DownloadAskInstall => "Download updates but let me choose whether to install them",
            Self::CheckAskDownload => "Check for updates but let me choose whether to download and install them",
            Self::NeverCheck => "Never check for updates (not recommended)",
        }
    }
}

/// Visual shield / status tone used across all three editions.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ShieldTone {
    Green,
    Amber,
    Red,
    Blue,
}

/// Overall state machine phase for Windows Update.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpdateCheckPhase {
    UpToDate,
    Checking { progress_pct: u8 },
    UpdatesAvailable,
    Downloading { overall_pct: u8 },
    Installing { overall_pct: u8 },
    PendingRestart,
    Paused { weeks: u8 },
    Error { hresult: u32, message: String },
}

impl UpdateCheckPhase {
    pub fn shield_tone(&self) -> ShieldTone {
        match self {
            Self::UpToDate => ShieldTone::Green,
            Self::Checking { .. } | Self::Downloading { .. } | Self::Installing { .. } => {
                ShieldTone::Blue
            }
            Self::UpdatesAvailable | Self::PendingRestart | Self::Paused { .. } => {
                ShieldTone::Amber
            }
            Self::Error { .. } => ShieldTone::Red,
        }
    }

    pub fn is_busy(&self) -> bool {
        matches!(
            self,
            Self::Checking { .. } | Self::Downloading { .. } | Self::Installing { .. }
        )
    }
}

/// Active hours scheduling mode (Win10 1903+ and Win11 support Automatic).
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ActiveHoursMode {
    Manual,
    Automatic,
}

/// Validation errors for active hours ranges.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ActiveHoursError {
    InvalidHour,
    SpanTooShort,
    SpanTooLong,
}

impl fmt::Display for ActiveHoursError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidHour => write!(f, "Hour must be between 0 and 23"),
            Self::SpanTooShort => write!(f, "Active hours span must be at least 1 hour"),
            Self::SpanTooLong => write!(f, "Active hours span cannot exceed 18 hours"),
        }
    }
}

/// Active hours configuration preventing automatic restarts during work hours.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct ActiveHoursConfig {
    pub mode: ActiveHoursMode,
    pub start_hour: u8,
    pub end_hour: u8,
}

impl Default for ActiveHoursConfig {
    fn default() -> Self {
        Self {
            mode: ActiveHoursMode::Manual,
            start_hour: 8,
            end_hour: 17,
        }
    }
}

impl ActiveHoursConfig {
    /// Duration of the active window in hours (handles overnight wrap-around).
    pub fn span_hours(&self) -> u8 {
        if self.end_hour >= self.start_hour {
            self.end_hour - self.start_hour
        } else {
            24 - self.start_hour + self.end_hour
        }
    }

    /// Validate and apply a manual start/end hour range.
    pub fn set_range(&mut self, start_hour: u8, end_hour: u8) -> Result<(), ActiveHoursError> {
        if start_hour > 23 || end_hour > 23 {
            return Err(ActiveHoursError::InvalidHour);
        }
        let span = if end_hour >= start_hour {
            end_hour - start_hour
        } else {
            24 - start_hour + end_hour
        };
        if span < MIN_ACTIVE_HOURS_SPAN {
            return Err(ActiveHoursError::SpanTooShort);
        }
        if span > MAX_ACTIVE_HOURS_SPAN {
            return Err(ActiveHoursError::SpanTooLong);
        }
        self.start_hour = start_hour;
        self.end_hour = end_hour;
        self.mode = ActiveHoursMode::Manual;
        Ok(())
    }

    /// Adjust the start hour by +1 or -1 while respecting the 1..=18 hour span.
    pub fn step_start(&mut self, delta: i8) -> Result<(), ActiveHoursError> {
        let next = ((self.start_hour as i16 + delta as i16).rem_euclid(24)) as u8;
        self.set_range(next, self.end_hour)
    }

    /// Adjust the end hour by +1 or -1 while respecting the 1..=18 hour span.
    pub fn step_end(&mut self, delta: i8) -> Result<(), ActiveHoursError> {
        let next = ((self.end_hour as i16 + delta as i16).rem_euclid(24)) as u8;
        self.set_range(self.start_hour, next)
    }

    /// Returns true if `hour` (0..=23) falls inside the active hours window.
    pub fn is_within_active_hours(&self, hour: u8) -> bool {
        let h = hour % 24;
        if self.start_hour < self.end_hour {
            h >= self.start_hour && h < self.end_hour
        } else if self.start_hour > self.end_hour {
            h >= self.start_hour || h < self.end_hour
        } else {
            false
        }
    }

    /// Format a 24-hour value as a 12-hour Windows label (e.g. "8:00 AM").
    pub fn format_hour(hour: u8) -> String {
        let h = hour % 24;
        match h {
            0 => "12:00 AM".to_string(),
            1..=11 => format!("{h}:00 AM"),
            12 => "12:00 PM".to_string(),
            _ => format!("{}:00 PM", h - 12),
        }
    }

    /// Format the active hours range string shown in Settings.
    pub fn range_label(&self) -> String {
        format!(
            "{} to {}",
            Self::format_hour(self.start_hour),
            Self::format_hour(self.end_hour)
        )
    }
}

// ---------------------------------------------------------------------------
// Interactive events, hit-testing, and state machine
// ---------------------------------------------------------------------------

/// Rectangle in surface pixel coordinates.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub fn contains(&self, px: i32, py: i32) -> bool {
        self.w > 0
            && self.h > 0
            && px >= self.x
            && py >= self.y
            && px < self.x + self.w
            && py < self.y + self.h
    }
}

/// Interactive control identifiers bound to layout rectangles.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum ControlId {
    PrimaryAction,
    PauseToggle,
    OpenHistory,
    OpenActiveHours,
    OpenAdvanced,
    BackToMain,
    GetLatestToggle,
    ActiveHoursModeToggle,
    ActiveStartDec,
    ActiveStartInc,
    ActiveEndDec,
    ActiveEndInc,
    HistoryFilterTab(usize),
    HistoryRow(usize),
    PendingUpdateCheck(usize),
    RestoreHidden,
    MeteredToggle,
    OtherMsProductsToggle,
    Win7PolicyOption(usize),
}

/// Hit-test region recorded during layout/rendering.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct HitRegion {
    pub id: ControlId,
    pub rect: Rect,
}

/// Input events processed by `WinUpdateRecomp`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpdateEvent {
    ClickCheckForUpdates,
    ClickDownloadAndInstall,
    ClickRestartNow,
    PauseWeeks(u8),
    ResumeUpdates,
    OpenView(UpdateView),
    NavigateBack,
    SelectHistoryFilter(HistoryFilter),
    SelectHistoryRow(usize),
    ScrollHistory(i32),
    ToggleUpdateSelection(usize),
    HideUpdate(usize),
    RestoreHiddenUpdates,
    SetActiveHoursMode(ActiveHoursMode),
    SetActiveHoursRange { start_hour: u8, end_hour: u8 },
    StepActiveStart(i8),
    StepActiveEnd(i8),
    ToggleGetLatestUpdates,
    ToggleMeteredDownloads,
    ToggleOtherMsProducts,
    SetWin7Policy(Win7Policy),
    SetEdition(UpdateEdition),
    SetTheme(ThemeMode),
    SetCurrentHour(u8),
    InjectNetworkError(u32),
    Tick { delta_ms: u32 },
    PointerMove { x: i32, y: i32 },
    PointerDown { x: i32, y: i32 },
    PointerUp { x: i32, y: i32 },
    KeyDown { vk: u16 },
}

/// Outcome returned from `WinUpdateRecomp::dispatch`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpdateActionResult {
    pub handled: bool,
    pub needs_repaint: bool,
    pub restart_requested: bool,
    pub status_note: Option<String>,
}

impl UpdateActionResult {
    fn unchanged() -> Self {
        Self {
            handled: false,
            needs_repaint: false,
            restart_requested: false,
            status_note: None,
        }
    }

    fn changed(note: impl Into<String>) -> Self {
        Self {
            handled: true,
            needs_repaint: true,
            restart_requested: false,
            status_note: Some(note.into()),
        }
    }
}

/// Main interactive Windows Update state machine and renderer.
#[derive(Clone, Debug)]
pub struct WinUpdateRecomp {
    pub edition: UpdateEdition,
    pub theme: ThemeMode,
    pub view: UpdateView,
    pub phase: UpdateCheckPhase,
    pub last_checked_label: String,
    pub last_installed_label: String,
    pub current_hour: u8,
    pub active_hours: ActiveHoursConfig,
    pub win7_policy: Win7Policy,
    pub get_latest_updates: bool,
    pub allow_metered_downloads: bool,
    pub receive_other_ms_products: bool,
    pub pending_updates: Vec<UpdateEntry>,
    pub catalog_updates: Vec<UpdateEntry>,
    pub update_history: Vec<UpdateEntry>,
    pub history_filter: HistoryFilter,
    pub selected_history_idx: usize,
    pub history_scroll: usize,
    pub hovered_control: Option<ControlId>,
    pub pressed_control: Option<ControlId>,
    pub anim_tick: u32,
    pub layout_width: u32,
    pub layout_height: u32,
    hit_regions: Vec<HitRegion>,
    accum_ms: u32,
    batch_progress_ppm: u32,
    active_batch_kbs: Vec<String>,
    last_error_hresult: Option<u32>,
}

/// Map a Windows Update HRESULT to its authentic user-facing error message.
pub const fn hresult_message(hresult: u32) -> &'static str {
    match hresult {
        S_OK => "The operation completed successfully",
        WU_S_ALREADY_INSTALLED => "The update is already installed on this device",
        WU_E_NO_SERVICE => "Windows Update service is not running",
        WU_E_NETWORK_UNAVAILABLE => "Unable to reach Windows Update service",
        WU_E_REBOOT_REQUIRED => "A restart is required before installing more updates",
        WU_E_POLICY_BLOCKED => "Automatic updating is turned off by policy",
        _ => "Windows Update encountered an unexpected error",
    }
}

impl WinUpdateRecomp {
    /// Construct a Windows Update shell pre-populated with authentic edition defaults.
    pub fn new(edition: UpdateEdition) -> Self {
        let mut instance = Self {
            edition,
            theme: ThemeMode::Light,
            view: UpdateView::Main,
            phase: UpdateCheckPhase::UpToDate,
            last_checked_label: "Today, 9:41 AM".to_string(),
            last_installed_label: "Yesterday, 11:15 PM".to_string(),
            current_hour: 10,
            active_hours: ActiveHoursConfig::default(),
            win7_policy: Win7Policy::AutoInstallRecommended,
            get_latest_updates: matches!(edition, UpdateEdition::Win11),
            allow_metered_downloads: false,
            receive_other_ms_products: true,
            pending_updates: Vec::new(),
            catalog_updates: default_catalog_for_edition(edition),
            update_history: default_history_for_edition(edition),
            history_filter: HistoryFilter::All,
            selected_history_idx: 0,
            history_scroll: 0,
            hovered_control: None,
            pressed_control: None,
            anim_tick: 0,
            layout_width: 900,
            layout_height: 620,
            hit_regions: Vec::new(),
            accum_ms: 0,
            batch_progress_ppm: 0,
            active_batch_kbs: Vec::new(),
            last_error_hresult: None,
        };
        instance.rebuild_hit_regions(instance.layout_width, instance.layout_height);
        instance
    }

    /// Returns the effective theme (Win7 Control Panel always uses Light).
    pub fn effective_theme(&self) -> ThemeMode {
        if self.edition.supports_dark_mode() {
            self.theme
        } else {
            ThemeMode::Light
        }
    }

    /// Returns true if an automatic reboot should be deferred because of active hours.
    pub fn is_restart_deferred_by_active_hours(&self) -> bool {
        self.active_hours.is_within_active_hours(self.current_hour)
    }

    /// Returns true if a pending restart can proceed automatically at `current_hour`.
    pub fn can_auto_restart(&self) -> bool {
        matches!(self.phase, UpdateCheckPhase::PendingRestart)
            && !self.is_restart_deferred_by_active_hours()
    }

    /// Returns true if `kb_id` has an `Installed` record in `update_history`.
    pub fn is_kb_installed(&self, kb_id: &str) -> bool {
        self.update_history
            .iter()
            .any(|e| e.kb_id == kb_id && e.status == UpdateInstallStatus::Installed)
    }

    /// Returns the package currently downloading or installing, if any.
    pub fn active_package(&self) -> Option<&UpdateEntry> {
        self.pending_updates.iter().find(|u| {
            matches!(
                u.status,
                UpdateInstallStatus::Downloading | UpdateInstallStatus::Installing
            )
        })
    }

    /// Total download size (MB) of selected non-hidden pending updates eligible for install.
    pub fn total_selected_download_mb(&self) -> u32 {
        self.pending_updates
            .iter()
            .filter(|u| {
                u.selected
                    && matches!(
                        u.status,
                        UpdateInstallStatus::Available | UpdateInstallStatus::Failed(_)
                    )
            })
            .map(|u| u.size_mb)
            .sum()
    }

    /// Count of successfully installed entries in `update_history`.
    pub fn installed_history_count(&self) -> usize {
        self.update_history
            .iter()
            .filter(|e| e.status == UpdateInstallStatus::Installed)
            .count()
    }

    /// Count of failed installation entries in `update_history`.
    pub fn failed_history_count(&self) -> usize {
        self.update_history
            .iter()
            .filter(|e| matches!(e.status, UpdateInstallStatus::Failed(_)))
            .count()
    }

    /// Reset any failed pending updates and immediately retry downloading and installing them.
    pub fn retry_failed_updates(&mut self) -> UpdateActionResult {
        if self.phase.is_busy() {
            return UpdateActionResult::unchanged();
        }
        let mut reset_count = 0usize;
        for u in &mut self.pending_updates {
            if matches!(u.status, UpdateInstallStatus::Failed(_)) {
                u.status = UpdateInstallStatus::Available;
                u.progress_pct = 0;
                u.selected = true;
                reset_count += 1;
            }
        }
        if reset_count == 0 {
            return UpdateActionResult::unchanged();
        }
        self.last_error_hresult = None;
        self.phase = UpdateCheckPhase::UpdatesAvailable;
        self.start_download_and_install()
    }

    /// Returns the primary headline text for the current edition and phase.
    pub fn status_headline(&self) -> String {
        match &self.phase {
            UpdateCheckPhase::UpToDate => match self.edition {
                UpdateEdition::Win7 => "Windows is up to date".to_string(),
                UpdateEdition::Win10 | UpdateEdition::Win11 => "You're up to date".to_string(),
            },
            UpdateCheckPhase::Checking { .. } => "Checking for updates...".to_string(),
            UpdateCheckPhase::UpdatesAvailable => {
                let count = self.visible_pending_count();
                match self.edition {
                    UpdateEdition::Win7 => {
                        let imp = self
                            .pending_updates
                            .iter()
                            .filter(|u| u.important && u.status != UpdateInstallStatus::Hidden)
                            .count();
                        if imp > 0 {
                            format!("{imp} important update(s) available")
                        } else {
                            format!("{count} optional update(s) available")
                        }
                    }
                    UpdateEdition::Win10 | UpdateEdition::Win11 => {
                        format!("{count} update(s) available")
                    }
                }
            }
            UpdateCheckPhase::Downloading { overall_pct } => {
                format!("Downloading updates - {overall_pct}%")
            }
            UpdateCheckPhase::Installing { overall_pct } => {
                format!("Installing updates - {overall_pct}%")
            }
            UpdateCheckPhase::PendingRestart => "Restart required".to_string(),
            UpdateCheckPhase::Paused { weeks } => {
                if *weeks == 1 {
                    "Updates paused for 1 week".to_string()
                } else {
                    format!("Updates paused for {weeks} weeks")
                }
            }
            UpdateCheckPhase::Error { hresult, .. } => {
                format!("Error encountered (0x{hresult:08X})")
            }
        }
    }

    /// Returns the primary call-to-action button label.
    pub fn primary_button_label(&self) -> &'static str {
        match self.phase {
            UpdateCheckPhase::UpToDate | UpdateCheckPhase::Error { .. } => "Check for updates",
            UpdateCheckPhase::Checking { .. } => "Checking...",
            UpdateCheckPhase::UpdatesAvailable => match self.edition {
                UpdateEdition::Win7 => "Install updates",
                UpdateEdition::Win10 => "Download and install",
                UpdateEdition::Win11 => "Download & install",
            },
            UpdateCheckPhase::Downloading { .. } => "Downloading...",
            UpdateCheckPhase::Installing { .. } => "Installing...",
            UpdateCheckPhase::PendingRestart => "Restart now",
            UpdateCheckPhase::Paused { .. } => "Resume updates",
        }
    }

    /// Number of non-hidden pending updates.
    pub fn visible_pending_count(&self) -> usize {
        self.pending_updates
            .iter()
            .filter(|u| u.status != UpdateInstallStatus::Hidden)
            .count()
    }

    /// Number of hidden updates (Win7 restore flow).
    pub fn hidden_update_count(&self) -> usize {
        self.pending_updates
            .iter()
            .filter(|u| u.status == UpdateInstallStatus::Hidden)
            .count()
    }

    /// Filtered view of `update_history` matching `self.history_filter`.
    pub fn filtered_history(&self) -> Vec<&UpdateEntry> {
        self.update_history
            .iter()
            .filter(|entry| self.history_filter.matches(entry.category))
            .collect()
    }

    /// Current hit-test regions computed for `(layout_width, layout_height)`.
    pub fn hit_regions(&self) -> &[HitRegion] {
        &self.hit_regions
    }

    /// Lookup a control's bounding rectangle in the current layout.
    pub fn control_rect(&self, id: ControlId) -> Option<Rect> {
        self.hit_regions
            .iter()
            .find(|r| r.id == id)
            .map(|r| r.rect)
    }

    /// Stage custom updates to be discovered on the next `Check for updates`.
    pub fn set_catalog_updates(&mut self, updates: Vec<UpdateEntry>) {
        self.catalog_updates = updates;
    }

    /// Dispatch an event through the Windows Update state machine.
    pub fn dispatch(&mut self, event: UpdateEvent) -> UpdateActionResult {
        match event {
            UpdateEvent::ClickCheckForUpdates => self.start_check(),
            UpdateEvent::ClickDownloadAndInstall => self.start_download_and_install(),
            UpdateEvent::ClickRestartNow => self.perform_restart(),
            UpdateEvent::PauseWeeks(weeks) => {
                let max_w = if self.edition == UpdateEdition::Win11 {
                    MAX_PAUSE_WEEKS_WIN11
                } else {
                    1
                };
                let clamped = weeks.clamp(1, max_w);
                self.abort_in_flight_batch();
                self.phase = UpdateCheckPhase::Paused { weeks: clamped };
                self.rebuild_hit_regions(self.layout_width, self.layout_height);
                UpdateActionResult::changed(format!("Paused updates for {clamped} week(s)"))
            }
            UpdateEvent::ResumeUpdates => {
                if matches!(self.phase, UpdateCheckPhase::Paused { .. }) {
                    self.start_check()
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::OpenView(view) => {
                if self.view != view {
                    self.view = view;
                    self.rebuild_hit_regions(self.layout_width, self.layout_height);
                    UpdateActionResult::changed(format!("Opened view {:?}", view))
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::NavigateBack => {
                if self.view != UpdateView::Main {
                    self.view = UpdateView::Main;
                    self.rebuild_hit_regions(self.layout_width, self.layout_height);
                    UpdateActionResult::changed("Returned to Windows Update main view")
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::SelectHistoryFilter(filter) => {
                self.history_filter = filter;
                self.selected_history_idx = 0;
                self.history_scroll = 0;
                self.rebuild_hit_regions(self.layout_width, self.layout_height);
                UpdateActionResult::changed(format!("History filter: {}", filter.label()))
            }
            UpdateEvent::SelectHistoryRow(idx) => {
                let len = self.filtered_history().len();
                if idx < len {
                    self.selected_history_idx = idx;
                    UpdateActionResult::changed(format!("Selected history row {idx}"))
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::ScrollHistory(delta) => {
                let len = self.filtered_history().len();
                let max_scroll = len.saturating_sub(1);
                let next = (self.history_scroll as isize + delta as isize)
                    .clamp(0, max_scroll as isize) as usize;
                if next != self.history_scroll {
                    self.history_scroll = next;
                    self.rebuild_hit_regions(self.layout_width, self.layout_height);
                    UpdateActionResult::changed(format!("Scrolled history to {next}"))
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::ToggleUpdateSelection(idx) => {
                if let Some(u) = self.pending_updates.get_mut(idx) {
                    if u.status != UpdateInstallStatus::Hidden {
                        u.selected = !u.selected;
                        return UpdateActionResult::changed(format!(
                            "Toggled {} selection to {}",
                            u.kb_id, u.selected
                        ));
                    }
                }
                UpdateActionResult::unchanged()
            }
            UpdateEvent::HideUpdate(idx) => {
                let kb_id = if let Some(u) = self.pending_updates.get_mut(idx) {
                    u.status = UpdateInstallStatus::Hidden;
                    u.selected = false;
                    Some(u.kb_id.clone())
                } else {
                    None
                };
                if let Some(kb_id) = kb_id {
                    if self.visible_pending_count() == 0
                        && matches!(self.phase, UpdateCheckPhase::UpdatesAvailable)
                    {
                        self.phase = UpdateCheckPhase::UpToDate;
                    }
                    self.rebuild_hit_regions(self.layout_width, self.layout_height);
                    return UpdateActionResult::changed(format!("Hidden update {kb_id}"));
                }
                UpdateActionResult::unchanged()
            }
            UpdateEvent::RestoreHiddenUpdates => {
                let mut restored = 0usize;
                for u in &mut self.pending_updates {
                    if u.status == UpdateInstallStatus::Hidden {
                        u.status = UpdateInstallStatus::Available;
                        u.selected = u.important;
                        restored += 1;
                    }
                }
                if restored > 0 {
                    if matches!(self.phase, UpdateCheckPhase::UpToDate) {
                        self.phase = UpdateCheckPhase::UpdatesAvailable;
                    }
                    self.rebuild_hit_regions(self.layout_width, self.layout_height);
                    UpdateActionResult::changed(format!("Restored {restored} hidden update(s)"))
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::SetActiveHoursMode(mode) => {
                self.active_hours.mode = mode;
                UpdateActionResult::changed(format!("Active hours mode: {:?}", mode))
            }
            UpdateEvent::SetActiveHoursRange {
                start_hour,
                end_hour,
            } => match self.active_hours.set_range(start_hour, end_hour) {
                Ok(()) => UpdateActionResult::changed(format!(
                    "Active hours updated to {}",
                    self.active_hours.range_label()
                )),
                Err(err) => UpdateActionResult {
                    handled: true,
                    needs_repaint: false,
                    restart_requested: false,
                    status_note: Some(err.to_string()),
                },
            },
            UpdateEvent::StepActiveStart(delta) => match self.active_hours.step_start(delta) {
                Ok(()) => UpdateActionResult::changed(format!(
                    "Active hours updated to {}",
                    self.active_hours.range_label()
                )),
                Err(err) => UpdateActionResult {
                    handled: true,
                    needs_repaint: false,
                    restart_requested: false,
                    status_note: Some(err.to_string()),
                },
            },
            UpdateEvent::StepActiveEnd(delta) => match self.active_hours.step_end(delta) {
                Ok(()) => UpdateActionResult::changed(format!(
                    "Active hours updated to {}",
                    self.active_hours.range_label()
                )),
                Err(err) => UpdateActionResult {
                    handled: true,
                    needs_repaint: false,
                    restart_requested: false,
                    status_note: Some(err.to_string()),
                },
            },
            UpdateEvent::ToggleGetLatestUpdates => {
                self.get_latest_updates = !self.get_latest_updates;
                UpdateActionResult::changed(format!(
                    "Get latest updates: {}",
                    self.get_latest_updates
                ))
            }
            UpdateEvent::ToggleMeteredDownloads => {
                self.allow_metered_downloads = !self.allow_metered_downloads;
                UpdateActionResult::changed(format!(
                    "Metered downloads: {}",
                    self.allow_metered_downloads
                ))
            }
            UpdateEvent::ToggleOtherMsProducts => {
                self.receive_other_ms_products = !self.receive_other_ms_products;
                UpdateActionResult::changed(format!(
                    "Receive updates for other Microsoft products: {}",
                    self.receive_other_ms_products
                ))
            }
            UpdateEvent::SetWin7Policy(policy) => {
                self.win7_policy = policy;
                if policy == Win7Policy::NeverCheck && matches!(self.phase, UpdateCheckPhase::UpToDate) {
                    self.phase = UpdateCheckPhase::Error {
                        hresult: WU_E_POLICY_BLOCKED,
                        message: "Automatic updating is turned off".to_string(),
                    };
                } else if policy != Win7Policy::NeverCheck
                    && matches!(
                        self.phase,
                        UpdateCheckPhase::Error {
                            hresult: WU_E_POLICY_BLOCKED,
                            ..
                        }
                    )
                {
                    self.phase = UpdateCheckPhase::UpToDate;
                }
                UpdateActionResult::changed(format!("Win7 policy set to {:?}", policy))
            }
            UpdateEvent::SetEdition(edition) => {
                if self.edition != edition {
                    self.edition = edition;
                    self.rebuild_hit_regions(self.layout_width, self.layout_height);
                    UpdateActionResult::changed(format!("Switched edition to {:?}", edition))
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::SetTheme(theme) => {
                self.theme = theme;
                UpdateActionResult::changed(format!("Theme set to {:?}", theme))
            }
            UpdateEvent::SetCurrentHour(hour) => {
                self.current_hour = hour % 24;
                UpdateActionResult::changed(format!("Current hour set to {}", self.current_hour))
            }
            UpdateEvent::InjectNetworkError(hresult) => {
                self.last_error_hresult = Some(hresult);
                self.fail_in_flight_batch(hresult);
                self.phase = UpdateCheckPhase::Error {
                    hresult,
                    message: hresult_message(hresult).to_string(),
                };
                self.rebuild_hit_regions(self.layout_width, self.layout_height);
                UpdateActionResult::changed(format!("Error 0x{hresult:08X}"))
            }
            UpdateEvent::Tick { delta_ms } => self.tick(delta_ms),
            UpdateEvent::PointerMove { x, y } => {
                let hit = self.hit_test(x, y);
                if hit != self.hovered_control {
                    self.hovered_control = hit;
                    UpdateActionResult {
                        handled: true,
                        needs_repaint: true,
                        restart_requested: false,
                        status_note: None,
                    }
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            UpdateEvent::PointerDown { x, y } => {
                let hit = self.hit_test(x, y);
                self.hovered_control = hit;
                self.pressed_control = hit;
                UpdateActionResult {
                    handled: hit.is_some(),
                    needs_repaint: hit.is_some(),
                    restart_requested: false,
                    status_note: None,
                }
            }
            UpdateEvent::PointerUp { x, y } => {
                let hit = self.hit_test(x, y);
                let pressed = self.pressed_control.take();
                self.hovered_control = hit;
                if let (Some(p), Some(h)) = (pressed, hit) {
                    if p == h {
                        return self.activate_control(p);
                    }
                }
                UpdateActionResult {
                    handled: pressed.is_some(),
                    needs_repaint: pressed.is_some(),
                    restart_requested: false,
                    status_note: None,
                }
            }
            UpdateEvent::KeyDown { vk } => self.handle_key_down(vk),
        }
    }

    fn hit_test(&self, x: i32, y: i32) -> Option<ControlId> {
        self.hit_regions
            .iter()
            .rev()
            .find(|r| r.rect.contains(x, y))
            .map(|r| r.id)
    }

    fn activate_control(&mut self, id: ControlId) -> UpdateActionResult {
        match id {
            ControlId::PrimaryAction => match self.phase {
                UpdateCheckPhase::UpToDate | UpdateCheckPhase::Error { .. } => self.start_check(),
                UpdateCheckPhase::UpdatesAvailable => self.start_download_and_install(),
                UpdateCheckPhase::PendingRestart => self.perform_restart(),
                UpdateCheckPhase::Paused { .. } => self.start_check(),
                UpdateCheckPhase::Checking { .. }
                | UpdateCheckPhase::Downloading { .. }
                | UpdateCheckPhase::Installing { .. } => UpdateActionResult::unchanged(),
            },
            ControlId::PauseToggle => match self.phase {
                UpdateCheckPhase::Paused { .. } => self.dispatch(UpdateEvent::ResumeUpdates),
                _ => self.dispatch(UpdateEvent::PauseWeeks(1)),
            },
            ControlId::OpenHistory => self.dispatch(UpdateEvent::OpenView(UpdateView::UpdateHistory)),
            ControlId::OpenActiveHours => {
                self.dispatch(UpdateEvent::OpenView(UpdateView::ActiveHours))
            }
            ControlId::OpenAdvanced => {
                self.dispatch(UpdateEvent::OpenView(UpdateView::AdvancedOptions))
            }
            ControlId::BackToMain => self.dispatch(UpdateEvent::NavigateBack),
            ControlId::GetLatestToggle => self.dispatch(UpdateEvent::ToggleGetLatestUpdates),
            ControlId::ActiveHoursModeToggle => {
                let next = match self.active_hours.mode {
                    ActiveHoursMode::Manual => ActiveHoursMode::Automatic,
                    ActiveHoursMode::Automatic => ActiveHoursMode::Manual,
                };
                self.dispatch(UpdateEvent::SetActiveHoursMode(next))
            }
            ControlId::ActiveStartDec => self.dispatch(UpdateEvent::StepActiveStart(-1)),
            ControlId::ActiveStartInc => self.dispatch(UpdateEvent::StepActiveStart(1)),
            ControlId::ActiveEndDec => self.dispatch(UpdateEvent::StepActiveEnd(-1)),
            ControlId::ActiveEndInc => self.dispatch(UpdateEvent::StepActiveEnd(1)),
            ControlId::HistoryFilterTab(idx) => {
                if let Some(&filter) = HistoryFilter::ALL.get(idx) {
                    self.dispatch(UpdateEvent::SelectHistoryFilter(filter))
                } else {
                    UpdateActionResult::unchanged()
                }
            }
            ControlId::HistoryRow(idx) => self.dispatch(UpdateEvent::SelectHistoryRow(idx)),
            ControlId::PendingUpdateCheck(idx) => {
                self.dispatch(UpdateEvent::ToggleUpdateSelection(idx))
            }
            ControlId::RestoreHidden => self.dispatch(UpdateEvent::RestoreHiddenUpdates),
            ControlId::MeteredToggle => self.dispatch(UpdateEvent::ToggleMeteredDownloads),
            ControlId::OtherMsProductsToggle => self.dispatch(UpdateEvent::ToggleOtherMsProducts),
            ControlId::Win7PolicyOption(idx) => {
                let policy = match idx {
                    0 => Win7Policy::AutoInstallRecommended,
                    1 => Win7Policy::DownloadAskInstall,
                    2 => Win7Policy::CheckAskDownload,
                    _ => Win7Policy::NeverCheck,
                };
                self.dispatch(UpdateEvent::SetWin7Policy(policy))
            }
        }
    }

    fn handle_key_down(&mut self, vk: u16) -> UpdateActionResult {
        match vk {
            VK_F5 => self.start_check(),
            VK_ESCAPE => self.dispatch(UpdateEvent::NavigateBack),
            VK_RETURN => self.activate_control(ControlId::PrimaryAction),
            VK_SPACE if self.view == UpdateView::Main => {
                self.activate_control(ControlId::PrimaryAction)
            }
            VK_UP if self.view == UpdateView::UpdateHistory => {
                let next = self.selected_history_idx.saturating_sub(1);
                if next < self.history_scroll {
                    self.history_scroll = next;
                }
                self.dispatch(UpdateEvent::SelectHistoryRow(next))
            }
            VK_DOWN if self.view == UpdateView::UpdateHistory => {
                let next = self.selected_history_idx + 1;
                self.dispatch(UpdateEvent::SelectHistoryRow(next))
            }
            _ => UpdateActionResult::unchanged(),
        }
    }

    fn abort_in_flight_batch(&mut self) {
        for u in &mut self.pending_updates {
            if matches!(
                u.status,
                UpdateInstallStatus::PendingDownload
                    | UpdateInstallStatus::Downloading
                    | UpdateInstallStatus::PendingInstall
                    | UpdateInstallStatus::Installing
            ) {
                u.status = UpdateInstallStatus::Available;
                u.progress_pct = 0;
            }
        }
        self.active_batch_kbs.clear();
        self.batch_progress_ppm = 0;
    }

    fn fail_in_flight_batch(&mut self, hresult: u32) {
        let mut failed_history = Vec::new();
        for u in &mut self.pending_updates {
            match u.status {
                UpdateInstallStatus::Downloading | UpdateInstallStatus::Installing => {
                    u.status = UpdateInstallStatus::Failed(hresult);
                    let mut hist_entry = u.clone();
                    hist_entry.status = UpdateInstallStatus::Failed(hresult);
                    hist_entry.date_label = "Today".to_string();
                    hist_entry.selected = false;
                    failed_history.push(hist_entry);
                }
                UpdateInstallStatus::PendingDownload | UpdateInstallStatus::PendingInstall => {
                    u.status = UpdateInstallStatus::Available;
                    u.progress_pct = 0;
                }
                _ => {}
            }
        }
        for entry in failed_history.into_iter().rev() {
            self.update_history.insert(0, entry);
        }
        self.active_batch_kbs.clear();
        self.batch_progress_ppm = 0;
    }

    fn start_check(&mut self) -> UpdateActionResult {
        if self.phase.is_busy() || matches!(self.phase, UpdateCheckPhase::PendingRestart) {
            return UpdateActionResult::unchanged();
        }
        self.last_error_hresult = None;
        self.phase = UpdateCheckPhase::Checking { progress_pct: 0 };
        self.accum_ms = 0;
        self.batch_progress_ppm = 0;
        self.rebuild_hit_regions(self.layout_width, self.layout_height);
        UpdateActionResult::changed("Started checking for updates")
    }

    fn start_download_and_install(&mut self) -> UpdateActionResult {
        if self.phase.is_busy() || matches!(self.phase, UpdateCheckPhase::PendingRestart) {
            return UpdateActionResult::unchanged();
        }
        let mut batch_kbs = Vec::new();
        for u in &self.pending_updates {
            if u.selected
                && matches!(
                    u.status,
                    UpdateInstallStatus::Available | UpdateInstallStatus::Failed(_)
                )
            {
                batch_kbs.push(u.kb_id.clone());
            }
        }
        let selected_count = batch_kbs.len();
        if selected_count == 0 {
            return UpdateActionResult {
                handled: true,
                needs_repaint: false,
                restart_requested: false,
                status_note: Some("No updates selected".to_string()),
            };
        }
        let mut first = true;
        for u in &mut self.pending_updates {
            if batch_kbs.iter().any(|kb| kb == &u.kb_id) {
                u.status = if first {
                    first = false;
                    UpdateInstallStatus::Downloading
                } else {
                    UpdateInstallStatus::PendingDownload
                };
                u.progress_pct = 0;
            }
        }
        self.active_batch_kbs = batch_kbs;
        self.batch_progress_ppm = 0;
        self.accum_ms = 0;
        self.last_error_hresult = None;
        self.phase = UpdateCheckPhase::Downloading { overall_pct: 0 };
        UpdateActionResult::changed(format!("Downloading {selected_count} update(s)"))
    }

    fn perform_restart(&mut self) -> UpdateActionResult {
        if !matches!(self.phase, UpdateCheckPhase::PendingRestart) {
            return UpdateActionResult::unchanged();
        }
        let mut installed_count = 0usize;
        let mut remaining = Vec::new();
        for mut u in self.pending_updates.drain(..) {
            if u.status == UpdateInstallStatus::PendingRestart
                || u.status == UpdateInstallStatus::Installed
            {
                u.status = UpdateInstallStatus::Installed;
                u.progress_pct = 100;
                u.date_label = "Today".to_string();
                u.selected = false;
                self.update_history.insert(0, u);
                installed_count += 1;
            } else {
                remaining.push(u);
            }
        }
        self.pending_updates = remaining;
        self.active_batch_kbs.clear();
        self.batch_progress_ppm = 0;
        self.last_installed_label = "Just now".to_string();
        self.phase = if self.visible_pending_count() > 0 {
            UpdateCheckPhase::UpdatesAvailable
        } else {
            UpdateCheckPhase::UpToDate
        };
        self.rebuild_hit_regions(self.layout_width, self.layout_height);
        UpdateActionResult {
            handled: true,
            needs_repaint: true,
            restart_requested: true,
            status_note: Some(format!("Restart completed; finalized {installed_count} update(s)")),
        }
    }

    fn batch_total_weight(&self) -> u64 {
        let mut total = 0u64;
        for kb in &self.active_batch_kbs {
            if let Some(u) = self.pending_updates.iter().find(|p| &p.kb_id == kb) {
                total += u.size_mb.max(10) as u64;
            }
        }
        total.max(1)
    }

    fn tick(&mut self, delta_ms: u32) -> UpdateActionResult {
        if delta_ms == 0 {
            return UpdateActionResult::unchanged();
        }
        self.anim_tick = self.anim_tick.wrapping_add(1);
        self.accum_ms = self.accum_ms.saturating_add(delta_ms);

        match self.phase.clone() {
            UpdateCheckPhase::Checking { .. } => {
                let delta_ppm = ((delta_ms as u64 * 1_000_000) / 2500).max(1) as u32;
                self.batch_progress_ppm = self.batch_progress_ppm.saturating_add(delta_ppm);
                if self.batch_progress_ppm >= 1_000_000 {
                    self.batch_progress_ppm = 0;
                    self.last_checked_label = "Just now".to_string();
                    let mut skipped_installed = 0usize;
                    if !self.catalog_updates.is_empty() {
                        let staged = std::mem::take(&mut self.catalog_updates);
                        for mut u in staged {
                            if self.pending_updates.iter().any(|p| p.kb_id == u.kb_id) {
                                continue;
                            }
                            if u.category != UpdateCategory::Definition
                                && self.is_kb_installed(&u.kb_id)
                            {
                                skipped_installed += 1;
                                continue;
                            }
                            if self.edition == UpdateEdition::Win11
                                && self.get_latest_updates
                                && u.category == UpdateCategory::Optional
                            {
                                u.selected = true;
                            }
                            self.pending_updates.push(u);
                        }
                    }
                    if self.visible_pending_count() > 0 {
                        self.phase = UpdateCheckPhase::UpdatesAvailable;
                        self.rebuild_hit_regions(self.layout_width, self.layout_height);
                        UpdateActionResult::changed(format!(
                            "Found {} update(s)",
                            self.visible_pending_count()
                        ))
                    } else {
                        self.phase = UpdateCheckPhase::UpToDate;
                        self.rebuild_hit_regions(self.layout_width, self.layout_height);
                        let note = if skipped_installed > 0 {
                            format!(
                                "Device is up to date ({skipped_installed} update(s) already installed)"
                            )
                        } else {
                            "Device is up to date".to_string()
                        };
                        UpdateActionResult::changed(note)
                    }
                } else {
                    let pct = (self.batch_progress_ppm / 10_000).min(99) as u8;
                    self.phase = UpdateCheckPhase::Checking { progress_pct: pct };
                    UpdateActionResult {
                        handled: true,
                        needs_repaint: true,
                        restart_requested: false,
                        status_note: None,
                    }
                }
            }
            UpdateCheckPhase::Downloading { .. } => {
                let delta_ppm = ((delta_ms as u64 * 1_000_000) / 3000).max(1) as u32;
                self.batch_progress_ppm = self.batch_progress_ppm.saturating_add(delta_ppm);
                if self.batch_progress_ppm >= 1_000_000 {
                    self.batch_progress_ppm = 0;
                    let mut first = true;
                    for kb in &self.active_batch_kbs {
                        if let Some(u) = self.pending_updates.iter_mut().find(|p| &p.kb_id == kb) {
                            u.status = if first {
                                first = false;
                                UpdateInstallStatus::Installing
                            } else {
                                UpdateInstallStatus::PendingInstall
                            };
                            u.progress_pct = 0;
                        }
                    }
                    self.phase = UpdateCheckPhase::Installing { overall_pct: 0 };
                    UpdateActionResult::changed("Download complete; installing updates")
                } else {
                    let total_w = self.batch_total_weight();
                    let completed_w = (total_w * self.batch_progress_ppm as u64) / 1_000_000;
                    let mut acc = 0u64;
                    let batch_kbs = self.active_batch_kbs.clone();
                    for kb in &batch_kbs {
                        if let Some(u) = self.pending_updates.iter_mut().find(|p| &p.kb_id == kb) {
                            let w = u.size_mb.max(10) as u64;
                            if completed_w >= acc + w {
                                u.status = UpdateInstallStatus::PendingInstall;
                                u.progress_pct = 100;
                            } else if completed_w >= acc {
                                u.status = UpdateInstallStatus::Downloading;
                                u.progress_pct = (((completed_w - acc) * 100) / w).min(99) as u8;
                            } else {
                                u.status = UpdateInstallStatus::PendingDownload;
                                u.progress_pct = 0;
                            }
                            acc += w;
                        }
                    }
                    let overall_pct = (self.batch_progress_ppm / 10_000).min(99) as u8;
                    self.phase = UpdateCheckPhase::Downloading { overall_pct };
                    UpdateActionResult {
                        handled: true,
                        needs_repaint: true,
                        restart_requested: false,
                        status_note: None,
                    }
                }
            }
            UpdateCheckPhase::Installing { .. } => {
                let delta_ppm = ((delta_ms as u64 * 1_000_000) / 3500).max(1) as u32;
                self.batch_progress_ppm = self.batch_progress_ppm.saturating_add(delta_ppm);
                if self.batch_progress_ppm >= 1_000_000 {
                    self.batch_progress_ppm = 0;
                    let batch_kbs = std::mem::take(&mut self.active_batch_kbs);
                    let mut needs_restart = false;
                    let mut finished_no_restart = Vec::new();
                    let mut remaining = Vec::new();
                    for mut u in self.pending_updates.drain(..) {
                        if batch_kbs.iter().any(|kb| kb == &u.kb_id) {
                            u.progress_pct = 100;
                            if u.requires_restart {
                                u.status = UpdateInstallStatus::PendingRestart;
                                needs_restart = true;
                                remaining.push(u);
                            } else {
                                u.status = UpdateInstallStatus::Installed;
                                u.date_label = "Today".to_string();
                                u.selected = false;
                                finished_no_restart.push(u);
                            }
                        } else {
                            if u.status == UpdateInstallStatus::PendingRestart {
                                needs_restart = true;
                            }
                            remaining.push(u);
                        }
                    }
                    for u in finished_no_restart.into_iter().rev() {
                        self.update_history.insert(0, u);
                    }
                    self.pending_updates = remaining;
                    self.last_installed_label = "Just now".to_string();
                    if needs_restart {
                        self.phase = UpdateCheckPhase::PendingRestart;
                        self.rebuild_hit_regions(self.layout_width, self.layout_height);
                        let note = if self.is_restart_deferred_by_active_hours() {
                            "Restart required (deferred outside active hours)"
                        } else {
                            "Restart required to finish installing updates"
                        };
                        UpdateActionResult::changed(note)
                    } else if self.visible_pending_count() > 0 {
                        self.phase = UpdateCheckPhase::UpdatesAvailable;
                        self.rebuild_hit_regions(self.layout_width, self.layout_height);
                        UpdateActionResult::changed("Selected updates installed")
                    } else {
                        self.phase = UpdateCheckPhase::UpToDate;
                        self.rebuild_hit_regions(self.layout_width, self.layout_height);
                        UpdateActionResult::changed("All updates installed; up to date")
                    }
                } else {
                    let total_w = self.batch_total_weight();
                    let completed_w = (total_w * self.batch_progress_ppm as u64) / 1_000_000;
                    let mut acc = 0u64;
                    let batch_kbs = self.active_batch_kbs.clone();
                    for kb in &batch_kbs {
                        if let Some(u) = self.pending_updates.iter_mut().find(|p| &p.kb_id == kb) {
                            let w = u.size_mb.max(10) as u64;
                            if completed_w >= acc + w {
                                u.progress_pct = 100;
                                u.status = if u.requires_restart {
                                    UpdateInstallStatus::PendingRestart
                                } else {
                                    UpdateInstallStatus::Installed
                                };
                            } else if completed_w >= acc {
                                u.status = UpdateInstallStatus::Installing;
                                u.progress_pct = (((completed_w - acc) * 100) / w).min(99) as u8;
                            } else {
                                u.status = UpdateInstallStatus::PendingInstall;
                                u.progress_pct = 0;
                            }
                            acc += w;
                        }
                    }
                    let overall_pct = (self.batch_progress_ppm / 10_000).min(99) as u8;
                    self.phase = UpdateCheckPhase::Installing { overall_pct };
                    UpdateActionResult {
                        handled: true,
                        needs_repaint: true,
                        restart_requested: false,
                        status_note: None,
                    }
                }
            }
            _ => UpdateActionResult::unchanged(),
        }
    }

    // -----------------------------------------------------------------------
    // RGBA32 Rendering & Hit-Region Layout
    // -----------------------------------------------------------------------

    /// Render the current edition and view into a newly allocated RGBA32 surface.
    pub fn render_to_surface(&mut self, width: u32, height: u32) -> Rgba32Surface {
        let mut surface = Rgba32Surface::new(width, height);
        self.render_rgba32(&mut surface.pixels, width, height);
        surface
    }

    /// Render the current edition and view into a caller-supplied RGBA32 buffer
    /// (4 bytes per pixel: R, G, B, A). Also updates hit-test regions.
    pub fn render_rgba32(&mut self, buf: &mut [u8], width: u32, height: u32) {
        self.layout_width = width;
        self.layout_height = height;
        self.hit_regions.clear();

        let needed = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        if width == 0 || height == 0 || buf.len() < needed {
            return;
        }

        let mut canvas = Canvas {
            buf,
            w: width as i32,
            h: height as i32,
        };

        match self.edition {
            UpdateEdition::Win7 => self.render_win7(&mut canvas),
            UpdateEdition::Win10 => self.render_win10(&mut canvas),
            UpdateEdition::Win11 => self.render_win11(&mut canvas),
        }
    }

    /// Recompute hit-test regions without performing pixel output.
    fn rebuild_hit_regions(&mut self, width: u32, height: u32) {
        self.layout_width = width;
        self.layout_height = height;
        self.hit_regions.clear();
        if width == 0 || height == 0 {
            return;
        }
        let w = width as i32;
        let h = height as i32;
        match self.edition {
            UpdateEdition::Win7 => self.layout_win7_hits(w, h),
            UpdateEdition::Win10 => self.layout_win10_hits(w, h),
            UpdateEdition::Win11 => self.layout_win11_hits(w, h),
        }
    }

    fn push_hit(&mut self, id: ControlId, rect: Rect) {
        self.hit_regions.push(HitRegion { id, rect });
    }

    // -----------------------------------------------------------------------
    // Windows 7 Control Panel Renderer (Green/Amber/Red Shield)
    // -----------------------------------------------------------------------

    fn layout_win7_hits(&mut self, w: i32, h: i32) {
        let nav_w = (w / 4).clamp(170, 220);
        let content_x = nav_w + 20;
        let content_w = (w - content_x - 20).max(200);

        // Left Control Panel task pane links
        self.push_hit(ControlId::PrimaryAction, Rect::new(16, 72, nav_w - 32, 24));
        self.push_hit(ControlId::OpenAdvanced, Rect::new(16, 102, nav_w - 32, 24));
        self.push_hit(ControlId::OpenHistory, Rect::new(16, 132, nav_w - 32, 24));
        self.push_hit(ControlId::RestoreHidden, Rect::new(16, 162, nav_w - 32, 24));

        match self.view {
            UpdateView::Main => {
                // Primary Aero button inside the main content area
                self.push_hit(
                    ControlId::PrimaryAction,
                    Rect::new(content_x + 88, 132, 168, 28),
                );
                // Pending update checkboxes (gap-free for hidden updates)
                let mut visible_idx = 0i32;
                for i in 0..self.pending_updates.len() {
                    if self.pending_updates[i].status == UpdateInstallStatus::Hidden {
                        continue;
                    }
                    let row_y = 224 + visible_idx * 28;
                    if row_y + 24 < h - 16 {
                        self.push_hit(
                            ControlId::PendingUpdateCheck(i),
                            Rect::new(content_x, row_y, content_w, 24),
                        );
                    }
                    visible_idx += 1;
                }
            }
            UpdateView::UpdateHistory => {
                self.push_hit(ControlId::BackToMain, Rect::new(content_x, 54, 110, 24));
                self.layout_history_hits(content_x, 96, content_w, h - 120);
            }
            UpdateView::ActiveHours => {
                self.push_hit(ControlId::BackToMain, Rect::new(content_x, 54, 110, 24));
                self.layout_active_hours_hits(content_x, 108, content_w);
            }
            UpdateView::AdvancedOptions => {
                self.push_hit(ControlId::BackToMain, Rect::new(content_x, 54, 110, 24));
                for idx in 0..4 {
                    self.push_hit(
                        ControlId::Win7PolicyOption(idx),
                        Rect::new(content_x, 112 + (idx as i32) * 34, content_w, 28),
                    );
                }
                self.push_hit(
                    ControlId::OtherMsProductsToggle,
                    Rect::new(content_x, 268, content_w, 28),
                );
            }
        }
    }

    fn render_win7(&mut self, c: &mut Canvas<'_>) {
        let w = c.w;
        let h = c.h;
        self.layout_win7_hits(w, h);

        let nav_w = (w / 4).clamp(170, 220);
        let content_x = nav_w + 20;
        let content_w = (w - content_x - 20).max(200);

        // White Control Panel canvas
        c.fill_rect(Rect::new(0, 0, w, h), Rgba::rgb(255, 255, 255));

        // Top Aero Control Panel address bar band
        c.fill_vgradient_rect(
            Rect::new(0, 0, w, 38),
            Rgba::rgb(232, 241, 252),
            Rgba::rgb(206, 224, 245),
        );
        c.fill_rect(Rect::new(0, 38, w, 1), Rgba::rgb(165, 188, 214));
        c.draw_text(
            14,
            14,
            "Control Panel > System and Security > Windows Update",
            Rgba::rgb(28, 56, 98),
        );

        // Left Win7 task pane
        c.fill_vgradient_rect(
            Rect::new(0, 39, nav_w, h - 39),
            Rgba::rgb(241, 245, 251),
            Rgba::rgb(220, 232, 247),
        );
        c.fill_rect(Rect::new(nav_w, 39, 1, h - 39), Rgba::rgb(198, 214, 232));

        c.draw_text(16, 52, "Control Panel Home", Rgba::rgb(0, 51, 153));
        let nav_items = [
            (ControlId::PrimaryAction, "Check for updates", 72),
            (ControlId::OpenAdvanced, "Change settings", 102),
            (ControlId::OpenHistory, "View update history", 132),
            (ControlId::RestoreHidden, "Restore hidden updates", 162),
        ];
        for (id, label, y) in nav_items {
            let rect = Rect::new(16, y, nav_w - 32, 24);
            if self.hovered_control == Some(id) {
                c.fill_rounded_rect(rect, 3, Rgba::rgb(214, 231, 250));
            }
            c.draw_text(22, y + 8, label, Rgba::rgb(0, 102, 204));
        }
        c.draw_text(16, h - 42, "See also", Rgba::rgb(82, 102, 128));
        c.draw_text(16, h - 24, "Action Center", Rgba::rgb(0, 102, 204));

        match self.view {
            UpdateView::Main => {
                // Iconic Win7 green / amber / red shield vertical bar + heraldic shield
                let (grad_top, grad_bot, accent_border) = match self.phase.shield_tone() {
                    ShieldTone::Green => (
                        Rgba::rgb(46, 139, 34),
                        Rgba::rgb(75, 181, 54),
                        Rgba::rgb(34, 108, 25),
                    ),
                    ShieldTone::Amber => (
                        Rgba::rgb(229, 169, 16),
                        Rgba::rgb(245, 201, 66),
                        Rgba::rgb(184, 129, 8),
                    ),
                    ShieldTone::Red => (
                        Rgba::rgb(200, 40, 40),
                        Rgba::rgb(225, 76, 76),
                        Rgba::rgb(154, 24, 24),
                    ),
                    ShieldTone::Blue => (
                        Rgba::rgb(28, 114, 204),
                        Rgba::rgb(64, 152, 235),
                        Rgba::rgb(20, 86, 162),
                    ),
                };

                // Left vertical colored stripe next to shield (authentic Win7 Control Panel)
                c.fill_vgradient_rect(
                    Rect::new(content_x, 58, 12, 114),
                    grad_top,
                    grad_bot,
                );
                c.stroke_rect(Rect::new(content_x, 58, 12, 114), accent_border);

                // Heraldic Win7 shield icon
                c.draw_shield_icon(
                    Rect::new(content_x + 24, 66, 48, 56),
                    grad_top,
                    grad_bot,
                    self.phase.shield_tone(),
                );

                // Headline and sub-details
                let headline = self.status_headline();
                c.draw_text(content_x + 88, 70, &headline, Rgba::rgb(0, 51, 153));
                if let UpdateCheckPhase::Error { message, .. } = &self.phase {
                    c.draw_text(content_x + 88, 92, message, Rgba::rgb(176, 30, 30));
                    c.draw_text(
                        content_x + 88,
                        108,
                        &format!("Most recent check for updates: {}", self.last_checked_label),
                        Rgba::rgb(40, 40, 40),
                    );
                } else {
                    c.draw_text(
                        content_x + 88,
                        92,
                        &format!("Most recent check for updates: {}", self.last_checked_label),
                        Rgba::rgb(40, 40, 40),
                    );
                    c.draw_text(
                        content_x + 88,
                        108,
                        &format!("Updates were installed: {}", self.last_installed_label),
                        Rgba::rgb(40, 40, 40),
                    );
                }

                // Aero beveled primary button
                let btn_rect = Rect::new(content_x + 88, 132, 168, 28);
                let btn_hover = self.hovered_control == Some(ControlId::PrimaryAction);
                c.fill_vgradient_rect(
                    btn_rect,
                    if btn_hover {
                        Rgba::rgb(234, 246, 253)
                    } else {
                        Rgba::rgb(242, 242, 242)
                    },
                    if btn_hover {
                        Rgba::rgb(190, 230, 253)
                    } else {
                        Rgba::rgb(214, 214, 214)
                    },
                );
                c.stroke_rounded_rect(
                    btn_rect,
                    3,
                    if btn_hover {
                        Rgba::rgb(60, 127, 177)
                    } else {
                        Rgba::rgb(112, 112, 112)
                    },
                );
                c.draw_text(
                    btn_rect.x + 14,
                    btn_rect.y + 10,
                    self.primary_button_label(),
                    Rgba::rgb(20, 20, 20),
                );

                // Aero progress bar during checking/downloading/installing
                if let Some(pct) = self.active_progress_pct() {
                    let bar = Rect::new(content_x + 88, 172, (content_w - 100).max(160), 16);
                    c.draw_progress_bar(
                        bar,
                        pct,
                        Rgba::rgb(230, 230, 230),
                        Rgba::rgb(46, 176, 56),
                        Rgba::rgb(176, 176, 176),
                        2,
                    );
                }

                // Policy summary & pending updates list
                c.fill_rect(
                    Rect::new(content_x, 200, content_w, 1),
                    Rgba::rgb(220, 224, 230),
                );
                c.draw_text(
                    content_x,
                    208,
                    &format!("You receive updates: {}", self.win7_policy.label()),
                    Rgba::rgb(70, 70, 70),
                );

                let mut visible_idx = 0i32;
                for u in &self.pending_updates {
                    if u.status == UpdateInstallStatus::Hidden {
                        continue;
                    }
                    let row_y = 224 + visible_idx * 28;
                    visible_idx += 1;
                    if row_y + 24 >= h - 16 {
                        break;
                    }
                    let cb = Rect::new(content_x, row_y + 4, 14, 14);
                    c.fill_rect(cb, Rgba::rgb(255, 255, 255));
                    c.stroke_rect(cb, Rgba::rgb(112, 112, 112));
                    if u.selected {
                        c.fill_rect(
                            Rect::new(cb.x + 3, cb.y + 3, 8, 8),
                            Rgba::rgb(46, 139, 34),
                        );
                    }
                    let status_suffix = format_pending_status_suffix(u);
                    let row_label = if status_suffix.is_empty() {
                        format!("{} ({} MB) - {}", u.kb_id, u.size_mb, u.title)
                    } else {
                        format!(
                            "{} ({} MB) [{}] - {}",
                            u.kb_id, u.size_mb, status_suffix, u.title
                        )
                    };
                    c.draw_text(content_x + 22, row_y + 8, &row_label, Rgba::rgb(20, 20, 20));
                }
            }
            UpdateView::UpdateHistory => {
                self.draw_back_link(c, content_x, 54, Rgba::rgb(0, 102, 204));
                c.draw_text(
                    content_x + 120,
                    60,
                    "View update history",
                    Rgba::rgb(0, 51, 153),
                );
                self.render_history_panel(c, content_x, 96, content_w, h - 116, false);
            }
            UpdateView::ActiveHours => {
                self.draw_back_link(c, content_x, 54, Rgba::rgb(0, 102, 204));
                c.draw_text(
                    content_x + 120,
                    60,
                    "Maintenance and active hours",
                    Rgba::rgb(0, 51, 153),
                );
                self.render_active_hours_panel(c, content_x, 108, content_w, false);
            }
            UpdateView::AdvancedOptions => {
                self.draw_back_link(c, content_x, 54, Rgba::rgb(0, 102, 204));
                c.draw_text(content_x + 120, 60, "Change settings", Rgba::rgb(0, 51, 153));
                let policies = [
                    Win7Policy::AutoInstallRecommended,
                    Win7Policy::DownloadAskInstall,
                    Win7Policy::CheckAskDownload,
                    Win7Policy::NeverCheck,
                ];
                for (idx, p) in policies.iter().enumerate() {
                    let y = 112 + (idx as i32) * 34;
                    let selected = self.win7_policy == *p;
                    c.fill_circle(content_x + 10, y + 12, 6, Rgba::rgb(255, 255, 255));
                    c.stroke_circle(content_x + 10, y + 12, 6, Rgba::rgb(90, 90, 90));
                    if selected {
                        c.fill_circle(content_x + 10, y + 12, 3, Rgba::rgb(0, 102, 204));
                    }
                    c.draw_text(content_x + 24, y + 8, p.label(), Rgba::rgb(25, 25, 25));
                }
                c.draw_text(
                    content_x,
                    274,
                    &format!(
                        "[{}] Give me updates for other Microsoft products",
                        if self.receive_other_ms_products { "X" } else { " " }
                    ),
                    Rgba::rgb(25, 25, 25),
                );
            }
        }
    }

    // -----------------------------------------------------------------------
    // Windows 10 Fluent Settings Renderer
    // -----------------------------------------------------------------------

    fn layout_win10_hits(&mut self, w: i32, h: i32) {
        let rail_w = (w / 4).clamp(180, 240);
        let cx = rail_w + 28;
        let cw = (w - cx - 28).max(240);

        match self.view {
            UpdateView::Main => {
                self.push_hit(ControlId::PrimaryAction, Rect::new(cx, 138, 176, 34));
                self.push_hit(ControlId::PauseToggle, Rect::new(cx, 206, cw, 44));
                self.push_hit(ControlId::OpenActiveHours, Rect::new(cx, 256, cw, 44));
                self.push_hit(ControlId::OpenHistory, Rect::new(cx, 306, cw, 44));
                self.push_hit(ControlId::OpenAdvanced, Rect::new(cx, 356, cw, 44));
            }
            UpdateView::UpdateHistory => {
                self.push_hit(ControlId::BackToMain, Rect::new(cx, 48, 96, 28));
                self.layout_history_hits(cx, 96, cw, h - 120);
            }
            UpdateView::ActiveHours => {
                self.push_hit(ControlId::BackToMain, Rect::new(cx, 48, 96, 28));
                self.layout_active_hours_hits(cx, 104, cw);
            }
            UpdateView::AdvancedOptions => {
                self.push_hit(ControlId::BackToMain, Rect::new(cx, 48, 96, 28));
                self.push_hit(ControlId::OtherMsProductsToggle, Rect::new(cx, 112, cw, 40));
                self.push_hit(ControlId::MeteredToggle, Rect::new(cx, 160, cw, 40));
            }
        }
    }

    fn render_win10(&mut self, c: &mut Canvas<'_>) {
        let w = c.w;
        let h = c.h;
        self.layout_win10_hits(w, h);

        let dark = self.effective_theme() == ThemeMode::Dark;
        let bg = if dark { Rgba::rgb(31, 31, 31) } else { Rgba::rgb(255, 255, 255) };
        let rail_bg = if dark { Rgba::rgb(43, 43, 43) } else { Rgba::rgb(242, 242, 242) };
        let fg = if dark { Rgba::rgb(242, 242, 242) } else { Rgba::rgb(23, 23, 23) };
        let muted = if dark { Rgba::rgb(176, 176, 176) } else { Rgba::rgb(98, 98, 98) };
        let accent = Rgba::rgb(0, 120, 212);
        let hover_bg = if dark { Rgba::rgb(54, 54, 54) } else { Rgba::rgb(236, 236, 236) };

        let rail_w = (w / 4).clamp(180, 240);
        let cx = rail_w + 28;
        let cw = (w - cx - 28).max(240);

        c.fill_rect(Rect::new(0, 0, w, h), bg);
        c.fill_rect(Rect::new(0, 0, rail_w, h), rail_bg);

        // Fluent left navigation rail
        c.draw_text(18, 22, "Update & Security", fg);
        let rail_items = [
            "Windows Update",
            "Delivery Optimization",
            "Windows Security",
            "Backup",
            "Troubleshoot",
            "Recovery",
            "Activation",
        ];
        for (i, item) in rail_items.iter().enumerate() {
            let y = 58 + (i as i32) * 38;
            if i == 0 {
                c.fill_rect(Rect::new(0, y + 4, 4, 26), accent);
                c.fill_rect(Rect::new(4, y, rail_w - 4, 34), hover_bg);
            }
            c.draw_text(20, y + 13, item, if i == 0 { fg } else { muted });
        }

        match self.view {
            UpdateView::Main => {
                c.draw_text(cx, 24, "Windows Update", fg);

                // Status glyph + headline
                let glyph_color = match self.phase.shield_tone() {
                    ShieldTone::Green => Rgba::rgb(16, 124, 16),
                    ShieldTone::Amber => Rgba::rgb(216, 59, 1),
                    ShieldTone::Red => Rgba::rgb(209, 52, 56),
                    ShieldTone::Blue => accent,
                };
                c.stroke_circle(cx + 22, 84, 18, glyph_color);
                c.stroke_circle(cx + 22, 84, 17, glyph_color);
                if self.phase.is_busy() {
                    c.draw_arc_spinner(cx + 22, 84, 13, self.anim_tick, accent);
                } else {
                    c.fill_circle(cx + 22, 84, 6, glyph_color);
                }

                let headline = self.status_headline();
                c.draw_text(cx + 54, 72, &headline, fg);
                let sub_status = match &self.phase {
                    UpdateCheckPhase::Error { message, .. } => message.clone(),
                    _ => format!("Last checked: {}", self.last_checked_label),
                };
                c.draw_text(cx + 54, 92, &sub_status, muted);

                // Primary Fluent accent button
                let btn = Rect::new(cx, 138, 176, 34);
                let btn_col = if self.hovered_control == Some(ControlId::PrimaryAction) {
                    Rgba::rgb(0, 103, 184)
                } else {
                    accent
                };
                c.fill_rect(btn, btn_col);
                c.draw_text(
                    btn.x + 16,
                    btn.y + 13,
                    self.primary_button_label(),
                    Rgba::rgb(255, 255, 255),
                );

                if let Some(pct) = self.active_progress_pct() {
                    c.draw_progress_bar(
                        Rect::new(cx, 182, cw.min(360), 6),
                        pct,
                        hover_bg,
                        accent,
                        hover_bg,
                        0,
                    );
                }

                // Fluent stacked option rows
                let pause_label = if matches!(self.phase, UpdateCheckPhase::Paused { .. }) {
                    "Resume updates"
                } else {
                    "Pause updates for 7 days"
                };
                let ah_sub = format!("Current active hours: {}", self.active_hours.range_label());
                let rows = [
                    (ControlId::PauseToggle, pause_label, "Temporarily pause updates from being installed"),
                    (ControlId::OpenActiveHours, "Change active hours", ah_sub.as_str()),
                    (ControlId::OpenHistory, "View update history", "See quality, driver, and definition updates"),
                    (ControlId::OpenAdvanced, "Advanced options", "Update notifications and metered settings"),
                ];
                for (idx, (id, title, sub)) in rows.iter().enumerate() {
                    let row = Rect::new(cx, 206 + (idx as i32) * 50, cw, 44);
                    if self.hovered_control == Some(*id) {
                        c.fill_rect(row, hover_bg);
                    }
                    c.draw_text(row.x + 8, row.y + 8, title, fg);
                    c.draw_text(row.x + 8, row.y + 24, sub, muted);
                }

                // Active / pending update queue below the Fluent option rows
                let mut py = 416;
                for u in &self.pending_updates {
                    if u.status == UpdateInstallStatus::Hidden || py + 30 > h - 12 {
                        continue;
                    }
                    let line = format!("{} - {}", u.kb_id, u.title);
                    let st = format_pending_status_suffix(u);
                    let meta = if st.is_empty() {
                        format!("{} ({} MB)", u.status.label(), u.size_mb)
                    } else {
                        format!("{} ({} MB)", st, u.size_mb)
                    };
                    c.draw_text(cx + 8, py, &line, fg);
                    c.draw_text(cx + 8, py + 14, &meta, muted);
                    py += 34;
                }
            }
            UpdateView::UpdateHistory => {
                self.draw_back_link(c, cx, 48, accent);
                c.draw_text(cx + 108, 56, "View update history", fg);
                self.render_history_panel(c, cx, 96, cw, h - 116, dark);
            }
            UpdateView::ActiveHours => {
                self.draw_back_link(c, cx, 48, accent);
                c.draw_text(cx + 108, 56, "Active hours", fg);
                self.render_active_hours_panel(c, cx, 104, cw, dark);
            }
            UpdateView::AdvancedOptions => {
                self.draw_back_link(c, cx, 48, accent);
                c.draw_text(cx + 108, 56, "Advanced options", fg);
                self.draw_setting_toggle_row(
                    c,
                    Rect::new(cx, 112, cw, 40),
                    "Receive updates for other Microsoft products",
                    self.receive_other_ms_products,
                    dark,
                    false,
                );
                self.draw_setting_toggle_row(
                    c,
                    Rect::new(cx, 160, cw, 40),
                    "Download updates over metered connections",
                    self.allow_metered_downloads,
                    dark,
                    false,
                );
            }
        }
    }

    // -----------------------------------------------------------------------
    // Windows 11 WinUI 3 Mica Update Renderer
    // -----------------------------------------------------------------------

    fn layout_win11_hits(&mut self, w: i32, h: i32) {
        let rail_w = (w / 4).clamp(190, 250);
        let cx = rail_w + 32;
        let cw = (w - cx - 32).max(260);

        match self.view {
            UpdateView::Main => {
                let btn_w = 164;
                self.push_hit(
                    ControlId::PrimaryAction,
                    Rect::new(cx + cw - btn_w, 68, btn_w, 34),
                );
                // Rounded WinUI 3 cards
                self.push_hit(ControlId::GetLatestToggle, Rect::new(cx, 152, cw, 56));
                self.push_hit(ControlId::PauseToggle, Rect::new(cx, 218, cw, 56));
                self.push_hit(ControlId::OpenHistory, Rect::new(cx, 284, cw, 56));
                self.push_hit(ControlId::OpenActiveHours, Rect::new(cx, 350, cw, 56));
                self.push_hit(ControlId::OpenAdvanced, Rect::new(cx, 416, cw, 56));
            }
            UpdateView::UpdateHistory => {
                self.push_hit(ControlId::BackToMain, Rect::new(cx, 44, 110, 30));
                self.layout_history_hits(cx, 92, cw, h - 116);
            }
            UpdateView::ActiveHours => {
                self.push_hit(ControlId::BackToMain, Rect::new(cx, 44, 110, 30));
                self.layout_active_hours_hits(cx, 100, cw);
            }
            UpdateView::AdvancedOptions => {
                self.push_hit(ControlId::BackToMain, Rect::new(cx, 44, 110, 30));
                self.push_hit(ControlId::OtherMsProductsToggle, Rect::new(cx, 108, cw, 54));
                self.push_hit(ControlId::MeteredToggle, Rect::new(cx, 170, cw, 54));
            }
        }
    }

    fn render_win11(&mut self, c: &mut Canvas<'_>) {
        let w = c.w;
        let h = c.h;
        self.layout_win11_hits(w, h);

        let dark = self.effective_theme() == ThemeMode::Dark;
        // WinUI 3 Mica gradient backdrop
        let (mica_top, mica_bot) = if dark {
            (Rgba::rgb(32, 34, 40), Rgba::rgb(28, 28, 32))
        } else {
            (Rgba::rgb(239, 244, 249), Rgba::rgb(243, 243, 243))
        };
        let card_bg = if dark { Rgba::rgb(43, 43, 46) } else { Rgba::rgb(251, 251, 251) };
        let card_hover = if dark { Rgba::rgb(52, 52, 56) } else { Rgba::rgb(245, 247, 250) };
        let card_border = if dark { Rgba::rgb(62, 62, 66) } else { Rgba::rgb(228, 230, 234) };
        let fg = if dark { Rgba::rgb(250, 250, 250) } else { Rgba::rgb(26, 26, 26) };
        let muted = if dark { Rgba::rgb(180, 184, 192) } else { Rgba::rgb(96, 100, 108) };
        let accent = if dark {
            Rgba::rgb(96, 205, 255)
        } else {
            Rgba::rgb(0, 103, 192)
        };
        let btn_fg = if dark {
            Rgba::rgb(16, 16, 16)
        } else {
            Rgba::rgb(255, 255, 255)
        };

        c.fill_vgradient_rect(Rect::new(0, 0, w, h), mica_top, mica_bot);

        let rail_w = (w / 4).clamp(190, 250);
        let cx = rail_w + 32;
        let cw = (w - cx - 32).max(260);

        // Win11 left navigation rail with rounded pill active item
        c.draw_text(20, 22, "Settings", fg);
        c.fill_rounded_rect(Rect::new(16, 44, rail_w - 32, 28), 6, card_bg);
        c.stroke_rounded_rect(Rect::new(16, 44, rail_w - 32, 28), 6, card_border);
        c.draw_text(26, 54, "Find a setting", muted);

        let nav_items = [
            "System",
            "Bluetooth & devices",
            "Network & internet",
            "Personalization",
            "Apps",
            "Accounts",
            "Windows Update",
        ];
        for (i, item) in nav_items.iter().enumerate() {
            let y = 86 + (i as i32) * 36;
            let active = i == 6;
            if active {
                c.fill_rounded_rect(Rect::new(12, y, rail_w - 24, 32), 6, card_bg);
                c.fill_rounded_rect(Rect::new(14, y + 7, 4, 18), 2, accent);
            }
            c.draw_text(26, y + 12, item, if active { fg } else { muted });
        }

        match self.view {
            UpdateView::Main => {
                c.draw_text(cx, 22, "Windows Update", fg);

                // Hero status section with circular WinUI 3 badge
                let badge_col = match self.phase.shield_tone() {
                    ShieldTone::Green => Rgba::rgb(15, 123, 15),
                    ShieldTone::Amber => Rgba::rgb(196, 98, 0),
                    ShieldTone::Red => Rgba::rgb(196, 43, 28),
                    ShieldTone::Blue => accent,
                };
                c.fill_circle(cx + 26, 84, 22, badge_col);
                if self.phase.is_busy() {
                    c.draw_arc_spinner(cx + 26, 84, 14, self.anim_tick, Rgba::rgb(255, 255, 255));
                } else {
                    c.fill_circle(cx + 26, 84, 8, Rgba::rgb(255, 255, 255));
                }

                let headline = self.status_headline();
                c.draw_text(cx + 62, 70, &headline, fg);
                let sub_status = match &self.phase {
                    UpdateCheckPhase::Error { message, .. } => message.clone(),
                    _ => format!("Last checked: {}", self.last_checked_label),
                };
                c.draw_text(cx + 62, 90, &sub_status, muted);

                // WinUI 3 rounded pill primary button on the right
                let btn_w = 164;
                let btn = Rect::new(cx + cw - btn_w, 68, btn_w, 34);
                c.fill_rounded_rect(btn, 6, accent);
                c.draw_text(btn.x + 14, btn.y + 13, self.primary_button_label(), btn_fg);

                if let Some(pct) = self.active_progress_pct() {
                    c.draw_progress_bar(
                        Rect::new(cx, 124, cw, 8),
                        pct,
                        card_border,
                        accent,
                        card_border,
                        4,
                    );
                }

                // Card 1: Get the latest updates toggle
                let c1 = Rect::new(cx, 152, cw, 56);
                c.fill_rounded_rect(
                    c1,
                    8,
                    if self.hovered_control == Some(ControlId::GetLatestToggle) {
                        card_hover
                    } else {
                        card_bg
                    },
                );
                c.stroke_rounded_rect(c1, 8, card_border);
                c.draw_text(
                    c1.x + 16,
                    c1.y + 14,
                    "Get the latest updates as soon as they're available",
                    fg,
                );
                c.draw_text(
                    c1.x + 16,
                    c1.y + 32,
                    "Be among the first to get non-security updates and fixes",
                    muted,
                );
                c.draw_toggle_switch(
                    Rect::new(c1.x + c1.w - 58, c1.y + 17, 42, 22),
                    self.get_latest_updates,
                    accent,
                    muted,
                );

                // Cards 2..5: Pause, Update history, Active hours, Advanced options
                let (pause_title, pause_desc) = match self.phase {
                    UpdateCheckPhase::Paused { weeks: 1 } => {
                        ("Resume updates", "Paused for 1 week".to_string())
                    }
                    UpdateCheckPhase::Paused { weeks } => {
                        ("Resume updates", format!("Paused for {weeks} weeks"))
                    }
                    _ => ("Pause updates", "Pause updates for 1 week".to_string()),
                };
                let ah_desc = format!(
                    "{} ({})",
                    self.active_hours.range_label(),
                    match self.active_hours.mode {
                        ActiveHoursMode::Automatic => "Automatic",
                        ActiveHoursMode::Manual => "Manual",
                    }
                );
                let hist_desc = format!("{} updates recorded in history", self.update_history.len());
                let cards = [
                    (ControlId::PauseToggle, pause_title, pause_desc.as_str()),
                    (ControlId::OpenHistory, "Update history", hist_desc.as_str()),
                    (ControlId::OpenActiveHours, "Active hours", ah_desc.as_str()),
                    (
                        ControlId::OpenAdvanced,
                        "Advanced options",
                        "Delivery optimization, optional updates, metered connections",
                    ),
                ];
                for (idx, (id, title, sub)) in cards.iter().enumerate() {
                    let card = Rect::new(cx, 218 + (idx as i32) * 66, cw, 56);
                    c.fill_rounded_rect(
                        card,
                        8,
                        if self.hovered_control == Some(*id) {
                            card_hover
                        } else {
                            card_bg
                        },
                    );
                    c.stroke_rounded_rect(card, 8, card_border);
                    c.draw_text(card.x + 16, card.y + 14, title, fg);
                    c.draw_text(card.x + 16, card.y + 32, sub, muted);
                    c.draw_text(card.x + card.w - 22, card.y + 24, ">", muted);
                }

                // Active / pending update queue below the WinUI 3 cards
                let mut py = 484;
                for u in &self.pending_updates {
                    if u.status == UpdateInstallStatus::Hidden || py + 32 > h - 10 {
                        continue;
                    }
                    let qcard = Rect::new(cx, py, cw, 32);
                    c.fill_rounded_rect(qcard, 6, card_bg);
                    c.stroke_rounded_rect(qcard, 6, card_border);
                    let st = format_pending_status_suffix(u);
                    let line = if st.is_empty() {
                        format!("{} - {}", u.kb_id, u.title)
                    } else {
                        format!("{} [{}] - {}", u.kb_id, st, u.title)
                    };
                    c.draw_text(qcard.x + 12, qcard.y + 12, &line, fg);
                    py += 38;
                }
            }
            UpdateView::UpdateHistory => {
                self.draw_back_link(c, cx, 44, accent);
                c.draw_text(cx + 118, 54, "Update history", fg);
                self.render_history_panel(c, cx, 92, cw, h - 116, dark);
            }
            UpdateView::ActiveHours => {
                self.draw_back_link(c, cx, 44, accent);
                c.draw_text(cx + 118, 54, "Active hours", fg);
                self.render_active_hours_panel(c, cx, 100, cw, dark);
            }
            UpdateView::AdvancedOptions => {
                self.draw_back_link(c, cx, 44, accent);
                c.draw_text(cx + 118, 54, "Advanced options", fg);
                self.draw_setting_toggle_row(
                    c,
                    Rect::new(cx, 108, cw, 54),
                    "Receive updates for other Microsoft products",
                    self.receive_other_ms_products,
                    dark,
                    true,
                );
                self.draw_setting_toggle_row(
                    c,
                    Rect::new(cx, 170, cw, 54),
                    "Download updates over metered connections",
                    self.allow_metered_downloads,
                    dark,
                    true,
                );
            }
        }
    }

    // -----------------------------------------------------------------------
    // Shared sub-views: Update History & Active Hours
    // -----------------------------------------------------------------------

    fn layout_history_hits(&mut self, x: i32, y: i32, w: i32, h: i32) {
        let tab_w = 88;
        for idx in 0..HistoryFilter::ALL.len() {
            self.push_hit(
                ControlId::HistoryFilterTab(idx),
                Rect::new(x + (idx as i32) * (tab_w + 6), y, tab_w, 26),
            );
        }
        let rows_y = y + 38;
        let row_h = 34;
        let count = self.filtered_history().len();
        for vis_i in 0..count.saturating_sub(self.history_scroll) {
            let ry = rows_y + (vis_i as i32) * row_h;
            if ry + row_h > y + h {
                break;
            }
            self.push_hit(
                ControlId::HistoryRow(self.history_scroll + vis_i),
                Rect::new(x, ry, w, row_h - 4),
            );
        }
    }

    fn render_history_panel(
        &self,
        c: &mut Canvas<'_>,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        dark: bool,
    ) {
        let fg = if dark { Rgba::rgb(242, 242, 242) } else { Rgba::rgb(24, 24, 24) };
        let muted = if dark { Rgba::rgb(176, 176, 176) } else { Rgba::rgb(96, 96, 96) };
        let card_bg = if dark { Rgba::rgb(46, 46, 50) } else { Rgba::rgb(246, 248, 250) };
        let sel_bg = if dark { Rgba::rgb(52, 74, 98) } else { Rgba::rgb(218, 234, 250) };
        let accent = if dark {
            Rgba::rgb(96, 205, 255)
        } else {
            Rgba::rgb(0, 103, 192)
        };

        let tab_w = 88;
        for (idx, filter) in HistoryFilter::ALL.iter().enumerate() {
            let tab = Rect::new(x + (idx as i32) * (tab_w + 6), y, tab_w, 26);
            let active = self.history_filter == *filter;
            c.fill_rounded_rect(tab, 4, if active { accent } else { card_bg });
            c.draw_text(
                tab.x + 10,
                tab.y + 9,
                filter.label(),
                if active {
                    if dark {
                        Rgba::rgb(16, 16, 16)
                    } else {
                        Rgba::rgb(255, 255, 255)
                    }
                } else {
                    fg
                },
            );
        }

        let rows_y = y + 38;
        let row_h = 34;
        let filtered = self.filtered_history();
        if filtered.is_empty() {
            c.draw_text(x + 8, rows_y + 10, "No updates in this category.", muted);
            return;
        }
        for (vis_i, entry) in filtered.iter().skip(self.history_scroll).enumerate() {
            let actual_i = self.history_scroll + vis_i;
            let ry = rows_y + (vis_i as i32) * row_h;
            if ry + row_h > y + h {
                break;
            }
            let row = Rect::new(x, ry, w, row_h - 4);
            let bg = if actual_i == self.selected_history_idx {
                sel_bg
            } else {
                card_bg
            };
            c.fill_rounded_rect(row, 4, bg);
            let line = format!("{} - {}", entry.kb_id, entry.title);
            c.draw_text(row.x + 10, row.y + 6, &line, fg);
            let meta = match entry.status {
                UpdateInstallStatus::Failed(hr) => {
                    format!("{} (0x{:08X}) | {}", entry.status.label(), hr, entry.date_label)
                }
                _ => format!("{} | {}", entry.status.label(), entry.date_label),
            };
            c.draw_text(row.x + 10, row.y + 18, &meta, muted);
        }
    }

    fn layout_active_hours_hits(&mut self, x: i32, y: i32, w: i32) {
        self.push_hit(ControlId::ActiveHoursModeToggle, Rect::new(x, y, w, 40));
        self.push_hit(ControlId::ActiveStartDec, Rect::new(x + 140, y + 60, 28, 28));
        self.push_hit(ControlId::ActiveStartInc, Rect::new(x + 264, y + 60, 28, 28));
        self.push_hit(ControlId::ActiveEndDec, Rect::new(x + 140, y + 100, 28, 28));
        self.push_hit(ControlId::ActiveEndInc, Rect::new(x + 264, y + 100, 28, 28));
    }

    fn render_active_hours_panel(
        &self,
        c: &mut Canvas<'_>,
        x: i32,
        y: i32,
        w: i32,
        dark: bool,
    ) {
        let fg = if dark { Rgba::rgb(242, 242, 242) } else { Rgba::rgb(24, 24, 24) };
        let muted = if dark { Rgba::rgb(176, 176, 176) } else { Rgba::rgb(96, 96, 96) };
        let card_bg = if dark { Rgba::rgb(46, 46, 50) } else { Rgba::rgb(244, 246, 249) };
        let accent = if dark {
            Rgba::rgb(96, 205, 255)
        } else {
            Rgba::rgb(0, 103, 192)
        };

        self.draw_setting_toggle_row(
            c,
            Rect::new(x, y, w, 40),
            "Automatically adjust active hours for this device",
            self.active_hours.mode == ActiveHoursMode::Automatic,
            dark,
            self.edition == UpdateEdition::Win11,
        );

        let start_str = ActiveHoursConfig::format_hour(self.active_hours.start_hour);
        let end_str = ActiveHoursConfig::format_hour(self.active_hours.end_hour);

        c.draw_text(x + 8, y + 69, "Start time:", fg);
        c.fill_rounded_rect(Rect::new(x + 140, y + 60, 28, 28), 4, card_bg);
        c.draw_text(x + 151, y + 70, "-", fg);
        c.draw_text(x + 180, y + 70, &start_str, accent);
        c.fill_rounded_rect(Rect::new(x + 264, y + 60, 28, 28), 4, card_bg);
        c.draw_text(x + 275, y + 70, "+", fg);

        c.draw_text(x + 8, y + 109, "End time:", fg);
        c.fill_rounded_rect(Rect::new(x + 140, y + 100, 28, 28), 4, card_bg);
        c.draw_text(x + 151, y + 110, "-", fg);
        c.draw_text(x + 180, y + 110, &end_str, accent);
        c.fill_rounded_rect(Rect::new(x + 264, y + 100, 28, 28), 4, card_bg);
        c.draw_text(x + 275, y + 110, "+", fg);

        let span_msg = format!(
            "Active window: {} ({} hours, max 18 hours)",
            self.active_hours.range_label(),
            self.active_hours.span_hours()
        );
        c.draw_text(x + 8, y + 152, &span_msg, muted);
        let deferral_msg = if self.is_restart_deferred_by_active_hours() {
            format!(
                "Automatic restarts at {}: Deferred (within active hours)",
                ActiveHoursConfig::format_hour(self.current_hour)
            )
        } else {
            format!(
                "Automatic restarts at {}: Allowed (outside active hours)",
                ActiveHoursConfig::format_hour(self.current_hour)
            )
        };
        c.draw_text(x + 8, y + 172, &deferral_msg, muted);
    }

    fn draw_back_link(&self, c: &mut Canvas<'_>, x: i32, y: i32, color: Rgba) {
        c.draw_text(x + 4, y + 8, "< Back", color);
    }

    fn draw_setting_toggle_row(
        &self,
        c: &mut Canvas<'_>,
        rect: Rect,
        label: &str,
        on: bool,
        dark: bool,
        rounded: bool,
    ) {
        let fg = if dark { Rgba::rgb(242, 242, 242) } else { Rgba::rgb(24, 24, 24) };
        let muted = if dark { Rgba::rgb(176, 176, 176) } else { Rgba::rgb(110, 110, 110) };
        let bg = if dark { Rgba::rgb(46, 46, 50) } else { Rgba::rgb(246, 248, 250) };
        let accent = if dark {
            Rgba::rgb(96, 205, 255)
        } else {
            Rgba::rgb(0, 103, 192)
        };
        if rounded {
            c.fill_rounded_rect(rect, 8, bg);
        } else {
            c.fill_rect(rect, bg);
        }
        c.draw_text(rect.x + 12, rect.y + (rect.h / 2) - 4, label, fg);
        c.draw_toggle_switch(
            Rect::new(rect.x + rect.w - 54, rect.y + (rect.h / 2) - 10, 40, 20),
            on,
            accent,
            muted,
        );
    }

    fn active_progress_pct(&self) -> Option<u8> {
        match self.phase {
            UpdateCheckPhase::Checking { progress_pct } => Some(progress_pct),
            UpdateCheckPhase::Downloading { overall_pct } => Some(overall_pct),
            UpdateCheckPhase::Installing { overall_pct } => Some(overall_pct),
            _ => None,
        }
    }
}

fn format_pending_status_suffix(entry: &UpdateEntry) -> String {
    match entry.status {
        UpdateInstallStatus::Available => String::new(),
        UpdateInstallStatus::PendingDownload => "Pending download".to_string(),
        UpdateInstallStatus::Downloading => format!("Downloading {}%", entry.progress_pct),
        UpdateInstallStatus::PendingInstall => "Pending install".to_string(),
        UpdateInstallStatus::Installing => format!("Installing {}%", entry.progress_pct),
        UpdateInstallStatus::PendingRestart => "Pending restart".to_string(),
        UpdateInstallStatus::Installed => "Installed".to_string(),
        UpdateInstallStatus::Failed(hr) => format!("Failed 0x{hr:08X}"),
        UpdateInstallStatus::Hidden => "Hidden".to_string(),
    }
}

// ---------------------------------------------------------------------------
// Authentic per-edition default update catalogs and history lists
// ---------------------------------------------------------------------------

fn default_catalog_for_edition(edition: UpdateEdition) -> Vec<UpdateEntry> {
    match edition {
        UpdateEdition::Win7 => vec![
            UpdateEntry {
                kb_id: "KB4534310".to_string(),
                title: "Security Monthly Quality Rollup for Windows 7 (x64)".to_string(),
                category: UpdateCategory::Security,
                size_mb: 316,
                important: true,
                requires_restart: true,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: true,
            },
            UpdateEntry {
                kb_id: "KB2952664".to_string(),
                title: "Compatibility update for Windows 7".to_string(),
                category: UpdateCategory::Optional,
                size_mb: 9,
                important: false,
                requires_restart: false,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: false,
            },
        ],
        UpdateEdition::Win10 => vec![
            UpdateEntry {
                kb_id: "KB5034763".to_string(),
                title: "2024-02 Cumulative Update for Windows 10 Version 22H2 (x64)".to_string(),
                category: UpdateCategory::Quality,
                size_mb: 682,
                important: true,
                requires_restart: true,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: true,
            },
            UpdateEntry {
                kb_id: "KB2267602".to_string(),
                title: "Security Intelligence Update for Microsoft Defender Antivirus".to_string(),
                category: UpdateCategory::Definition,
                size_mb: 42,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: true,
            },
        ],
        UpdateEdition::Win11 => vec![
            UpdateEntry {
                kb_id: "KB5034765".to_string(),
                title: "2024-02 Cumulative Update for Windows 11 Version 23H2 (x64)".to_string(),
                category: UpdateCategory::Quality,
                size_mb: 744,
                important: true,
                requires_restart: true,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: true,
            },
            UpdateEntry {
                kb_id: "KB2267602".to_string(),
                title: "Security Intelligence Update for Microsoft Defender Antivirus".to_string(),
                category: UpdateCategory::Definition,
                size_mb: 46,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: true,
            },
        ],
    }
}

fn default_history_for_edition(edition: UpdateEdition) -> Vec<UpdateEntry> {
    match edition {
        UpdateEdition::Win7 => vec![
            UpdateEntry {
                kb_id: "KB4474419".to_string(),
                title: "SHA-2 code signing support update for Windows 7".to_string(),
                category: UpdateCategory::Security,
                size_mb: 53,
                important: true,
                requires_restart: true,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2020-01-14".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "KB4490628".to_string(),
                title: "Servicing stack update for Windows 7 SP1".to_string(),
                category: UpdateCategory::Quality,
                size_mb: 9,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2019-12-10".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "KB915597".to_string(),
                title: "Definition Update for Windows Defender".to_string(),
                category: UpdateCategory::Definition,
                size_mb: 18,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2020-01-12".to_string(),
                selected: false,
            },
        ],
        UpdateEdition::Win10 => vec![
            UpdateEntry {
                kb_id: "KB5034122".to_string(),
                title: "2024-01 Cumulative Update for Windows 10 Version 22H2".to_string(),
                category: UpdateCategory::Quality,
                size_mb: 660,
                important: true,
                requires_restart: true,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-01-09".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "KB5034441".to_string(),
                title: "Windows Recovery Environment update for Windows 10".to_string(),
                category: UpdateCategory::Security,
                size_mb: 14,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-01-10".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "DRV-NET-12".to_string(),
                title: "Intel - Net - 22.250.1.2".to_string(),
                category: UpdateCategory::Driver,
                size_mb: 11,
                important: false,
                requires_restart: false,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-01-04".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "KB2267602".to_string(),
                title: "Security Intelligence Update for Microsoft Defender".to_string(),
                category: UpdateCategory::Definition,
                size_mb: 40,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-02-01".to_string(),
                selected: false,
            },
        ],
        UpdateEdition::Win11 => vec![
            UpdateEntry {
                kb_id: "KB5034123".to_string(),
                title: "2024-01 Cumulative Update for Windows 11 Version 23H2".to_string(),
                category: UpdateCategory::Quality,
                size_mb: 728,
                important: true,
                requires_restart: true,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-01-09".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "KB5034204".to_string(),
                title: "2024-01 Cumulative Update Preview for Windows 11 23H2".to_string(),
                category: UpdateCategory::Optional,
                size_mb: 731,
                important: false,
                requires_restart: true,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-01-23".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "DRV-GPU-31".to_string(),
                title: "Display Adapter - WDDM 3.1 Driver Update".to_string(),
                category: UpdateCategory::Driver,
                size_mb: 128,
                important: false,
                requires_restart: false,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-01-18".to_string(),
                selected: false,
            },
            UpdateEntry {
                kb_id: "KB2267602".to_string(),
                title: "Security Intelligence Update for Microsoft Defender".to_string(),
                category: UpdateCategory::Definition,
                size_mb: 44,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Installed,
                progress_pct: 100,
                date_label: "2024-02-01".to_string(),
                selected: false,
            },
        ],
    }
}

// ---------------------------------------------------------------------------
// Self-contained RGBA32 software rasterizer & 5x7 ASCII bitmap font
// ---------------------------------------------------------------------------

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    fn lerp(a: Self, b: Self, num: i32, den: i32) -> Self {
        if den <= 0 {
            return a;
        }
        let t = num.clamp(0, den);
        let ch = |c0: u8, c1: u8| -> u8 {
            let v = (c0 as i32) * (den - t) + (c1 as i32) * t;
            (v / den).clamp(0, 255) as u8
        };
        Self {
            r: ch(a.r, b.r),
            g: ch(a.g, b.g),
            b: ch(a.b, b.b),
            a: ch(a.a, b.a),
        }
    }
}

/// Owned RGBA32 framebuffer returned by `WinUpdateRecomp::render_to_surface`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rgba32Surface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl Rgba32Surface {
    pub fn new(width: u32, height: u32) -> Self {
        let len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        Self {
            width,
            height,
            pixels: vec![0u8; len],
        }
    }

    pub fn pixel(&self, x: u32, y: u32) -> Option<Rgba> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let off = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Some(Rgba {
            r: self.pixels[off],
            g: self.pixels[off + 1],
            b: self.pixels[off + 2],
            a: self.pixels[off + 3],
        })
    }
}

struct Canvas<'a> {
    buf: &'a mut [u8],
    w: i32,
    h: i32,
}

impl<'a> Canvas<'a> {
    fn put_pixel(&mut self, x: i32, y: i32, c: Rgba) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h || c.a == 0 {
            return;
        }
        let off = ((y as usize) * (self.w as usize) + (x as usize)) * 4;
        if c.a == 255 {
            self.buf[off] = c.r;
            self.buf[off + 1] = c.g;
            self.buf[off + 2] = c.b;
            self.buf[off + 3] = 255;
        } else {
            let a = c.a as u32;
            let inv = 255 - a;
            self.buf[off] = ((c.r as u32 * a + self.buf[off] as u32 * inv) / 255) as u8;
            self.buf[off + 1] = ((c.g as u32 * a + self.buf[off + 1] as u32 * inv) / 255) as u8;
            self.buf[off + 2] = ((c.b as u32 * a + self.buf[off + 2] as u32 * inv) / 255) as u8;
            self.buf[off + 3] = 255;
        }
    }

    fn fill_rect(&mut self, rect: Rect, color: Rgba) {
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = (rect.x + rect.w).min(self.w);
        let y1 = (rect.y + rect.h).min(self.h);
        for y in y0..y1 {
            for x in x0..x1 {
                self.put_pixel(x, y, color);
            }
        }
    }

    fn stroke_rect(&mut self, rect: Rect, color: Rgba) {
        if rect.w <= 0 || rect.h <= 0 {
            return;
        }
        self.fill_rect(Rect::new(rect.x, rect.y, rect.w, 1), color);
        self.fill_rect(Rect::new(rect.x, rect.y + rect.h - 1, rect.w, 1), color);
        self.fill_rect(Rect::new(rect.x, rect.y, 1, rect.h), color);
        self.fill_rect(Rect::new(rect.x + rect.w - 1, rect.y, 1, rect.h), color);
    }

    fn fill_vgradient_rect(&mut self, rect: Rect, top: Rgba, bottom: Rgba) {
        if rect.w <= 0 || rect.h <= 0 {
            return;
        }
        let den = (rect.h - 1).max(1);
        for dy in 0..rect.h {
            let col = Rgba::lerp(top, bottom, dy, den);
            let y = rect.y + dy;
            if y < 0 || y >= self.h {
                continue;
            }
            let x0 = rect.x.max(0);
            let x1 = (rect.x + rect.w).min(self.w);
            for x in x0..x1 {
                self.put_pixel(x, y, col);
            }
        }
    }

    fn fill_rounded_rect(&mut self, rect: Rect, radius: i32, color: Rgba) {
        if rect.w <= 0 || rect.h <= 0 {
            return;
        }
        let r = radius.min(rect.w / 2).min(rect.h / 2).max(0);
        let r2 = r * r;
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = (rect.x + rect.w).min(self.w);
        let y1 = (rect.y + rect.h).min(self.h);
        for y in y0..y1 {
            for x in x0..x1 {
                let dx = if x < rect.x + r {
                    rect.x + r - x
                } else if x >= rect.x + rect.w - r {
                    x - (rect.x + rect.w - r - 1)
                } else {
                    0
                };
                let dy = if y < rect.y + r {
                    rect.y + r - y
                } else if y >= rect.y + rect.h - r {
                    y - (rect.y + rect.h - r - 1)
                } else {
                    0
                };
                if dx * dx + dy * dy <= r2 {
                    self.put_pixel(x, y, color);
                }
            }
        }
    }

    fn stroke_rounded_rect(&mut self, rect: Rect, radius: i32, color: Rgba) {
        if rect.w <= 0 || rect.h <= 0 {
            return;
        }
        let r = radius.min(rect.w / 2).min(rect.h / 2).max(0);
        let r2_out = r * r;
        let r_in = (r - 1).max(0);
        let r2_in = r_in * r_in;
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = (rect.x + rect.w).min(self.w);
        let y1 = (rect.y + rect.h).min(self.h);
        for y in y0..y1 {
            for x in x0..x1 {
                let on_edge = x == rect.x
                    || x == rect.x + rect.w - 1
                    || y == rect.y
                    || y == rect.y + rect.h - 1;
                let dx = if x < rect.x + r {
                    rect.x + r - x
                } else if x >= rect.x + rect.w - r {
                    x - (rect.x + rect.w - r - 1)
                } else {
                    0
                };
                let dy = if y < rect.y + r {
                    rect.y + r - y
                } else if y >= rect.y + rect.h - r {
                    y - (rect.y + rect.h - r - 1)
                } else {
                    0
                };
                let d2 = dx * dx + dy * dy;
                if dx > 0 && dy > 0 {
                    if d2 <= r2_out && d2 >= r2_in {
                        self.put_pixel(x, y, color);
                    }
                } else if on_edge {
                    self.put_pixel(x, y, color);
                }
            }
        }
    }

    fn fill_circle(&mut self, cx: i32, cy: i32, r: i32, color: Rgba) {
        let r2 = r * r;
        for dy in -r..=r {
            for dx in -r..=r {
                if dx * dx + dy * dy <= r2 {
                    self.put_pixel(cx + dx, cy + dy, color);
                }
            }
        }
    }

    fn stroke_circle(&mut self, cx: i32, cy: i32, r: i32, color: Rgba) {
        let r2_out = r * r;
        let r2_in = (r - 2).max(0) * (r - 2).max(0);
        for dy in -r..=r {
            for dx in -r..=r {
                let d2 = dx * dx + dy * dy;
                if d2 <= r2_out && d2 >= r2_in {
                    self.put_pixel(cx + dx, cy + dy, color);
                }
            }
        }
    }

    fn draw_arc_spinner(&mut self, cx: i32, cy: i32, r: i32, tick: u32, color: Rgba) {
        // 8-position rotating dot ring
        const OFFSETS: [(i32, i32); 8] = [
            (10, 0),
            (7, 7),
            (0, 10),
            (-7, 7),
            (-10, 0),
            (-7, -7),
            (0, -10),
            (7, -7),
        ];
        let head = (tick % 8) as usize;
        for step in 0..4 {
            let idx = (head + step) % 8;
            let (ox, oy) = OFFSETS[idx];
            let px = cx + (ox * r) / 10;
            let py = cy + (oy * r) / 10;
            self.fill_circle(px, py, 2, color);
        }
    }

    fn draw_shield_icon(&mut self, rect: Rect, top: Rgba, bot: Rgba, tone: ShieldTone) {
        let mid_x = rect.x + rect.w / 2;
        let split_y = rect.y + (rect.h * 55) / 100;
        let den = (rect.h - 1).max(1);

        for dy in 0..rect.h {
            let y = rect.y + dy;
            let half_w = if y < split_y {
                rect.w / 2
            } else {
                let rem = (rect.y + rect.h - y).max(0);
                let span = (rect.y + rect.h - split_y).max(1);
                ((rect.w / 2) * rem) / span
            };
            let base = Rgba::lerp(top, bot, dy, den);
            for dx in -half_w..=half_w {
                let x = mid_x + dx;
                let border = dx == -half_w || dx == half_w || dy == 0 || dy == rect.h - 1;
                let col = if border {
                    Rgba::rgb(255, 255, 255)
                } else if dy < rect.h / 3 {
                    Rgba::lerp(base, Rgba::rgb(255, 255, 255), 1, 4)
                } else {
                    base
                };
                self.put_pixel(x, y, col);
            }
        }

        // Inner emblem (checkmark for green, exclamation for amber/blue, cross for red)
        let white = Rgba::rgb(255, 255, 255);
        match tone {
            ShieldTone::Green => {
                for i in 0..7 {
                    self.fill_rect(Rect::new(mid_x - 9 + i, rect.y + 26 + i, 3, 3), white);
                }
                for i in 0..13 {
                    self.fill_rect(Rect::new(mid_x - 3 + i, rect.y + 32 - i, 3, 3), white);
                }
            }
            ShieldTone::Amber | ShieldTone::Blue => {
                self.fill_rect(Rect::new(mid_x - 2, rect.y + 15, 4, 16), white);
                self.fill_rect(Rect::new(mid_x - 2, rect.y + 35, 4, 4), white);
            }
            ShieldTone::Red => {
                for i in -8..=8 {
                    self.fill_rect(Rect::new(mid_x + i - 1, rect.y + 26 + i, 3, 3), white);
                    self.fill_rect(Rect::new(mid_x + i - 1, rect.y + 26 - i, 3, 3), white);
                }
            }
        }
    }

    fn draw_toggle_switch(&mut self, rect: Rect, on: bool, accent: Rgba, border: Rgba) {
        let r = rect.h / 2;
        if on {
            self.fill_rounded_rect(rect, r, accent);
            self.fill_circle(
                rect.x + rect.w - r,
                rect.y + r,
                (r - 3).max(2),
                Rgba::rgb(255, 255, 255),
            );
        } else {
            self.stroke_rounded_rect(rect, r, border);
            self.fill_circle(rect.x + r, rect.y + r, (r - 4).max(2), border);
        }
    }

    fn draw_progress_bar(
        &mut self,
        rect: Rect,
        pct: u8,
        track: Rgba,
        fill: Rgba,
        border: Rgba,
        radius: i32,
    ) {
        self.fill_rounded_rect(rect, radius, track);
        let fill_w = ((rect.w as u32 * (pct.min(100) as u32)) / 100) as i32;
        if fill_w > 0 {
            self.fill_rounded_rect(Rect::new(rect.x, rect.y, fill_w, rect.h), radius, fill);
        }
        self.stroke_rounded_rect(rect, radius, border);
    }

    fn draw_text(&mut self, mut x: i32, y: i32, text: &str, color: Rgba) {
        for ch in text.chars() {
            if x + 6 >= self.w {
                break;
            }
            let glyph = glyph_5x7(ch);
            for (row_idx, row_bits) in glyph.iter().enumerate() {
                for col_idx in 0..5 {
                    if (row_bits >> (4 - col_idx)) & 1 != 0 {
                        self.put_pixel(x + col_idx, y + row_idx as i32, color);
                    }
                }
            }
            x += 6;
        }
    }
}

/// Compact 5x7 bitmap glyphs for printable ASCII characters.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '%' => [0x19, 0x1A, 0x02, 0x04, 0x08, 0x0B, 0x13],
        '\'' => [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        _ => [0x00; 7],
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edition_metadata_and_defaults() {
        for edition in UpdateEdition::ALL {
            let wu = WinUpdateRecomp::new(edition);
            assert_eq!(wu.edition, edition);
            assert_eq!(wu.phase, UpdateCheckPhase::UpToDate);
            assert_eq!(wu.view, UpdateView::Main);
            assert!(!wu.update_history.is_empty());
            assert!(!wu.catalog_updates.is_empty());
            assert!(!edition.window_title().is_empty());
            assert!(!edition.host_binary().is_empty());
            assert!(!edition.window_class().is_empty());
        }

        let w7 = WinUpdateRecomp::new(UpdateEdition::Win7);
        assert_eq!(w7.status_headline(), "Windows is up to date");
        assert!(!w7.edition.supports_dark_mode());
        assert!(!w7.edition.supports_mica());

        let w10 = WinUpdateRecomp::new(UpdateEdition::Win10);
        assert_eq!(w10.status_headline(), "You're up to date");
        assert!(w10.edition.supports_dark_mode());
        assert!(!w10.edition.supports_mica());

        let w11 = WinUpdateRecomp::new(UpdateEdition::Win11);
        assert_eq!(w11.status_headline(), "You're up to date");
        assert!(w11.edition.supports_dark_mode());
        assert!(w11.edition.supports_mica());
        assert!(w11.get_latest_updates);
    }

    #[test]
    fn full_check_download_install_restart_lifecycle() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        let initial_history_len = wu.update_history.len();

        // 1. Check for updates
        let res = wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        assert!(res.handled);
        assert!(matches!(wu.phase, UpdateCheckPhase::Checking { .. }));

        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::UpdatesAvailable);
        assert_eq!(wu.visible_pending_count(), 2);
        assert_eq!(wu.primary_button_label(), "Download & install");

        // 2. Download and install
        let res = wu.dispatch(UpdateEvent::ClickDownloadAndInstall);
        assert!(res.handled);
        assert!(matches!(wu.phase, UpdateCheckPhase::Downloading { .. }));

        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert!(matches!(wu.phase, UpdateCheckPhase::Installing { .. }));

        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        // Defender definition update installs without restart; cumulative update requires restart.
        assert_eq!(wu.phase, UpdateCheckPhase::PendingRestart);
        assert_eq!(wu.primary_button_label(), "Restart now");
        assert_eq!(wu.update_history.len(), initial_history_len + 1);

        // 3. Restart now finalizes the restart-requiring cumulative update
        let res = wu.dispatch(UpdateEvent::ClickRestartNow);
        assert!(res.restart_requested);
        assert_eq!(wu.phase, UpdateCheckPhase::UpToDate);
        assert_eq!(wu.visible_pending_count(), 0);
        assert_eq!(wu.update_history.len(), initial_history_len + 2);
    }

    #[test]
    fn check_with_empty_catalog_stays_up_to_date() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win10);
        wu.set_catalog_updates(Vec::new());
        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 500 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::UpToDate);
        assert_eq!(wu.last_checked_label, "Just now");
    }

    #[test]
    fn active_hours_validation_and_overnight_wrap() {
        let mut ah = ActiveHoursConfig::default();
        assert_eq!(ah.span_hours(), 9);
        assert!(ah.is_within_active_hours(8));
        assert!(ah.is_within_active_hours(16));
        assert!(!ah.is_within_active_hours(17));
        assert!(!ah.is_within_active_hours(3));

        // Overnight range 22:00 to 06:00 (8 hours)
        assert_eq!(ah.set_range(22, 6), Ok(()));
        assert_eq!(ah.span_hours(), 8);
        assert!(ah.is_within_active_hours(23));
        assert!(ah.is_within_active_hours(0));
        assert!(ah.is_within_active_hours(5));
        assert!(!ah.is_within_active_hours(6));
        assert!(!ah.is_within_active_hours(14));

        // Reject invalid hour, 0-hour span, and >18-hour span
        assert_eq!(ah.set_range(24, 10), Err(ActiveHoursError::InvalidHour));
        assert_eq!(ah.set_range(10, 10), Err(ActiveHoursError::SpanTooShort));
        assert_eq!(ah.set_range(6, 1), Err(ActiveHoursError::SpanTooLong));
        assert_eq!(ah.set_range(6, 0), Ok(()));
        assert_eq!(ah.span_hours(), 18);
    }

    #[test]
    fn active_hours_deferral_and_stepping() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        wu.dispatch(UpdateEvent::SetCurrentHour(12));
        assert!(wu.is_restart_deferred_by_active_hours());

        wu.dispatch(UpdateEvent::SetCurrentHour(2));
        assert!(!wu.is_restart_deferred_by_active_hours());

        wu.dispatch(UpdateEvent::StepActiveStart(1));
        assert_eq!(wu.active_hours.start_hour, 9);
        wu.dispatch(UpdateEvent::StepActiveEnd(2));
        assert_eq!(wu.active_hours.end_hour, 19);
    }

    #[test]
    fn pause_and_resume_updates_per_edition() {
        let mut w10 = WinUpdateRecomp::new(UpdateEdition::Win10);
        w10.dispatch(UpdateEvent::PauseWeeks(4));
        // Win10 clamps to 1 week (7 days)
        assert_eq!(w10.phase, UpdateCheckPhase::Paused { weeks: 1 });
        w10.dispatch(UpdateEvent::ResumeUpdates);
        assert!(matches!(w10.phase, UpdateCheckPhase::Checking { .. }));

        let mut w11 = WinUpdateRecomp::new(UpdateEdition::Win11);
        w11.dispatch(UpdateEvent::PauseWeeks(5));
        assert_eq!(w11.phase, UpdateCheckPhase::Paused { weeks: 5 });
        w11.dispatch(UpdateEvent::PauseWeeks(9));
        assert_eq!(w11.phase, UpdateCheckPhase::Paused { weeks: 5 });
    }

    #[test]
    fn win7_hide_and_restore_updates_and_policy_red_shield() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win7);
        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..8 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::UpdatesAvailable);
        assert_eq!(wu.visible_pending_count(), 2);

        wu.dispatch(UpdateEvent::HideUpdate(0));
        wu.dispatch(UpdateEvent::HideUpdate(1));
        assert_eq!(wu.visible_pending_count(), 0);
        assert_eq!(wu.hidden_update_count(), 2);
        assert_eq!(wu.phase, UpdateCheckPhase::UpToDate);

        wu.dispatch(UpdateEvent::RestoreHiddenUpdates);
        assert_eq!(wu.visible_pending_count(), 2);
        assert_eq!(wu.hidden_update_count(), 0);
        assert_eq!(wu.phase, UpdateCheckPhase::UpdatesAvailable);

        // Setting policy to NeverCheck on an UpToDate Win7 triggers red shield warning
        let mut w7_clean = WinUpdateRecomp::new(UpdateEdition::Win7);
        w7_clean.dispatch(UpdateEvent::SetWin7Policy(Win7Policy::NeverCheck));
        assert_eq!(w7_clean.phase.shield_tone(), ShieldTone::Red);
        w7_clean.dispatch(UpdateEvent::SetWin7Policy(Win7Policy::AutoInstallRecommended));
        assert_eq!(w7_clean.phase.shield_tone(), ShieldTone::Green);
    }

    #[test]
    fn history_filtering_and_keyboard_navigation() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        wu.dispatch(UpdateEvent::OpenView(UpdateView::UpdateHistory));
        assert_eq!(wu.view, UpdateView::UpdateHistory);

        let all_count = wu.filtered_history().len();
        assert_eq!(all_count, 4);

        wu.dispatch(UpdateEvent::SelectHistoryFilter(HistoryFilter::Driver));
        assert_eq!(wu.filtered_history().len(), 1);
        assert_eq!(wu.filtered_history()[0].category, UpdateCategory::Driver);

        wu.dispatch(UpdateEvent::SelectHistoryFilter(HistoryFilter::All));
        wu.dispatch(UpdateEvent::KeyDown { vk: VK_DOWN });
        assert_eq!(wu.selected_history_idx, 1);
        wu.dispatch(UpdateEvent::KeyDown { vk: VK_UP });
        assert_eq!(wu.selected_history_idx, 0);

        wu.dispatch(UpdateEvent::KeyDown { vk: VK_ESCAPE });
        assert_eq!(wu.view, UpdateView::Main);

        wu.dispatch(UpdateEvent::KeyDown { vk: VK_F5 });
        assert!(matches!(wu.phase, UpdateCheckPhase::Checking { .. }));
    }

    #[test]
    fn pointer_hit_testing_across_all_editions() {
        for edition in UpdateEdition::ALL {
            let mut wu = WinUpdateRecomp::new(edition);
            let _surface = wu.render_to_surface(900, 620);

            // Click "OpenHistory" control
            let hist_rect = wu
                .control_rect(ControlId::OpenHistory)
                .expect("OpenHistory control should exist");
            let hx = hist_rect.x + hist_rect.w / 2;
            let hy = hist_rect.y + hist_rect.h / 2;
            wu.dispatch(UpdateEvent::PointerMove { x: hx, y: hy });
            assert_eq!(wu.hovered_control, Some(ControlId::OpenHistory));
            wu.dispatch(UpdateEvent::PointerDown { x: hx, y: hy });
            wu.dispatch(UpdateEvent::PointerUp { x: hx, y: hy });
            assert_eq!(wu.view, UpdateView::UpdateHistory);

            // Click "< Back" control
            let back_rect = wu
                .control_rect(ControlId::BackToMain)
                .expect("BackToMain control should exist");
            let bx = back_rect.x + back_rect.w / 2;
            let by = back_rect.y + back_rect.h / 2;
            wu.dispatch(UpdateEvent::PointerDown { x: bx, y: by });
            wu.dispatch(UpdateEvent::PointerUp { x: bx, y: by });
            assert_eq!(wu.view, UpdateView::Main);

            // Click PrimaryAction ("Check for updates")
            let pri_rect = wu
                .control_rect(ControlId::PrimaryAction)
                .expect("PrimaryAction control should exist");
            let px = pri_rect.x + pri_rect.w / 2;
            let py = pri_rect.y + pri_rect.h / 2;
            wu.dispatch(UpdateEvent::PointerDown { x: px, y: py });
            wu.dispatch(UpdateEvent::PointerUp { x: px, y: py });
            assert!(matches!(wu.phase, UpdateCheckPhase::Checking { .. }));
        }
    }

    #[test]
    fn render_win7_green_amber_red_shield_pixels() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win7);
        let nav_w = (900 / 4).clamp(170, 220);
        let stripe_x = (nav_w + 20 + 6) as u32;
        let stripe_y = 90u32;

        // Green shield banner when up to date
        let green_surf = wu.render_to_surface(900, 620);
        let p_green = green_surf.pixel(stripe_x, stripe_y).unwrap();
        assert!(p_green.g > p_green.r && p_green.g > p_green.b, "expected green stripe, got {:?}", p_green);
        assert_eq!(p_green.a, 255);

        // Amber banner when updates available
        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..8 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        let amber_surf = wu.render_to_surface(900, 620);
        let p_amber = amber_surf.pixel(stripe_x, stripe_y).unwrap();
        assert!(p_amber.r > 200 && p_amber.g > 140 && p_amber.b < 100, "expected amber stripe, got {:?}", p_amber);

        // Red banner on network error
        wu.dispatch(UpdateEvent::InjectNetworkError(WU_E_NETWORK_UNAVAILABLE));
        let red_surf = wu.render_to_surface(900, 620);
        let p_red = red_surf.pixel(stripe_x, stripe_y).unwrap();
        assert!(p_red.r > 180 && p_red.g < 100 && p_red.b < 100, "expected red stripe, got {:?}", p_red);
    }

    #[test]
    fn render_win10_and_win11_light_dark_and_subviews_deterministically() {
        for edition in [UpdateEdition::Win10, UpdateEdition::Win11] {
            for theme in [ThemeMode::Light, ThemeMode::Dark] {
                let mut wu = WinUpdateRecomp::new(edition);
                wu.dispatch(UpdateEvent::SetTheme(theme));
                let s1 = wu.render_to_surface(880, 600);
                let s2 = wu.render_to_surface(880, 600);
                assert_eq!(s1, s2, "rendering must be deterministic");

                // Verify background luminosity matches theme
                let bg_px = s1.pixel(860, 10).unwrap();
                if theme == ThemeMode::Dark {
                    assert!(bg_px.r < 60 && bg_px.g < 60 && bg_px.b < 60);
                } else {
                    assert!(bg_px.r > 220 && bg_px.g > 220 && bg_px.b > 220);
                }

                // Render UpdateHistory and ActiveHours subviews cleanly
                wu.dispatch(UpdateEvent::OpenView(UpdateView::UpdateHistory));
                let hist_surf = wu.render_to_surface(880, 600);
                assert_ne!(hist_surf.pixels, s1.pixels);

                wu.dispatch(UpdateEvent::OpenView(UpdateView::ActiveHours));
                let ah_surf = wu.render_to_surface(880, 600);
                assert_ne!(ah_surf.pixels, hist_surf.pixels);
            }
        }
    }

    #[test]
    fn render_handles_zero_and_undersized_buffers_safely() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        let mut empty: Vec<u8> = Vec::new();
        wu.render_rgba32(&mut empty, 0, 0);
        wu.render_rgba32(&mut empty, 100, 100);
        let mut tiny = [0u8; 16];
        wu.render_rgba32(&mut tiny, 64, 64);
        assert_eq!(tiny, [0u8; 16]);
    }

    #[test]
    fn sequential_per_package_download_and_install_state_transitions() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        let init_installed = wu.installed_history_count();

        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..30 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 100 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::UpdatesAvailable);
        assert_eq!(wu.total_selected_download_mb(), 744 + 46);

        // Start download: pkg 0 is Downloading, pkg 1 is PendingDownload
        wu.dispatch(UpdateEvent::ClickDownloadAndInstall);
        assert_eq!(wu.pending_updates[0].status, UpdateInstallStatus::Downloading);
        assert_eq!(
            wu.pending_updates[1].status,
            UpdateInstallStatus::PendingDownload
        );
        assert_eq!(wu.active_package().unwrap().kb_id, "KB5034765");

        // Advance with 100ms ticks until pkg 1 becomes actively Downloading
        let mut saw_pkg1_downloading = false;
        let mut saw_pkg0_pending_install = false;
        for _ in 0..35 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 100 });
            if wu.pending_updates.len() == 2 {
                if wu.pending_updates[0].status == UpdateInstallStatus::PendingInstall
                    && wu.pending_updates[1].status == UpdateInstallStatus::Downloading
                {
                    saw_pkg0_pending_install = true;
                    saw_pkg1_downloading = true;
                    break;
                }
            }
        }
        assert!(saw_pkg0_pending_install && saw_pkg1_downloading);

        // Finish download phase -> enter Installing with pkg 0 Installing and pkg 1 PendingInstall
        while matches!(wu.phase, UpdateCheckPhase::Downloading { .. }) {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 100 });
        }
        assert!(matches!(wu.phase, UpdateCheckPhase::Installing { .. }));
        assert_eq!(wu.pending_updates[0].status, UpdateInstallStatus::Installing);
        assert_eq!(
            wu.pending_updates[1].status,
            UpdateInstallStatus::PendingInstall
        );

        // Advance installing until pkg 0 reaches PendingRestart and pkg 1 enters Installing
        let mut saw_pkg1_installing = false;
        for _ in 0..40 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 100 });
            if wu.pending_updates.len() == 2
                && wu.pending_updates[0].status == UpdateInstallStatus::PendingRestart
                && wu.pending_updates[1].status == UpdateInstallStatus::Installing
            {
                saw_pkg1_installing = true;
                break;
            }
        }
        assert!(saw_pkg1_installing);

        while matches!(wu.phase, UpdateCheckPhase::Installing { .. }) {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 100 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::PendingRestart);
        assert_eq!(wu.installed_history_count(), init_installed + 1);
        assert!(wu.is_kb_installed("KB2267602"));

        let res = wu.dispatch(UpdateEvent::ClickRestartNow);
        assert!(res.restart_requested);
        assert_eq!(wu.phase, UpdateCheckPhase::UpToDate);
        assert_eq!(wu.installed_history_count(), init_installed + 2);
        assert!(wu.is_kb_installed("KB5034765"));
    }

    #[test]
    fn network_error_records_failed_history_and_retry_recovers() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win10);
        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::UpdatesAvailable);

        wu.dispatch(UpdateEvent::ClickDownloadAndInstall);
        wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        assert_eq!(wu.pending_updates[0].status, UpdateInstallStatus::Downloading);

        // Inject network failure mid-download
        wu.dispatch(UpdateEvent::InjectNetworkError(WU_E_NETWORK_UNAVAILABLE));
        assert_eq!(
            wu.phase,
            UpdateCheckPhase::Error {
                hresult: WU_E_NETWORK_UNAVAILABLE,
                message: hresult_message(WU_E_NETWORK_UNAVAILABLE).to_string(),
            }
        );
        assert_eq!(
            wu.pending_updates[0].status,
            UpdateInstallStatus::Failed(WU_E_NETWORK_UNAVAILABLE)
        );
        assert_eq!(wu.pending_updates[1].status, UpdateInstallStatus::Available);
        assert_eq!(wu.failed_history_count(), 1);
        assert_eq!(
            wu.update_history[0].status,
            UpdateInstallStatus::Failed(WU_E_NETWORK_UNAVAILABLE)
        );

        // Retry recovers and completes installation
        let retry = wu.retry_failed_updates();
        assert!(retry.handled);
        assert!(matches!(wu.phase, UpdateCheckPhase::Downloading { .. }));
        for _ in 0..25 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::PendingRestart);
        wu.dispatch(UpdateEvent::ClickRestartNow);
        assert_eq!(wu.phase, UpdateCheckPhase::UpToDate);
        assert!(wu.is_kb_installed("KB5034763"));
    }

    #[test]
    fn already_installed_kb_deduplication_and_definition_recurrence() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        assert!(wu.is_kb_installed("KB5034123"));

        // Stage an already-installed Quality update and a recurring Definition update
        wu.set_catalog_updates(vec![
            UpdateEntry {
                kb_id: "KB5034123".to_string(),
                title: "2024-01 Cumulative Update for Windows 11 Version 23H2".to_string(),
                category: UpdateCategory::Quality,
                size_mb: 728,
                important: true,
                requires_restart: true,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: true,
            },
            UpdateEntry {
                kb_id: "KB2267602".to_string(),
                title: "Security Intelligence Update for Microsoft Defender Antivirus".to_string(),
                category: UpdateCategory::Definition,
                size_mb: 46,
                important: true,
                requires_restart: false,
                status: UpdateInstallStatus::Available,
                progress_pct: 0,
                date_label: "Pending".to_string(),
                selected: true,
            },
        ]);

        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::UpdatesAvailable);
        assert_eq!(wu.visible_pending_count(), 1);
        assert_eq!(wu.pending_updates[0].kb_id, "KB2267602");

        // Now stage ONLY an already-installed Quality KB on a clean instance
        let mut wu2 = WinUpdateRecomp::new(UpdateEdition::Win11);
        wu2.set_catalog_updates(vec![UpdateEntry {
            kb_id: "KB5034123".to_string(),
            title: "Already installed cumulative update".to_string(),
            category: UpdateCategory::Quality,
            size_mb: 728,
            important: true,
            requires_restart: true,
            status: UpdateInstallStatus::Available,
            progress_pct: 0,
            date_label: "Pending".to_string(),
            selected: true,
        }]);
        wu2.dispatch(UpdateEvent::ClickCheckForUpdates);
        let mut final_note = None;
        for _ in 0..10 {
            let r = wu2.dispatch(UpdateEvent::Tick { delta_ms: 400 });
            if r.status_note.is_some() {
                final_note = r.status_note;
            }
        }
        assert_eq!(wu2.phase, UpdateCheckPhase::UpToDate);
        assert!(final_note
            .as_deref()
            .unwrap_or("")
            .contains("already installed"));
    }

    #[test]
    fn pause_aborts_in_flight_download_and_preserves_available_packages() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        wu.dispatch(UpdateEvent::ClickDownloadAndInstall);
        wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        assert!(wu.active_package().is_some());

        wu.dispatch(UpdateEvent::PauseWeeks(2));
        assert_eq!(wu.phase, UpdateCheckPhase::Paused { weeks: 2 });
        assert!(wu.active_package().is_none());
        assert!(wu
            .pending_updates
            .iter()
            .all(|u| u.status == UpdateInstallStatus::Available && u.progress_pct == 0));

        wu.dispatch(UpdateEvent::ResumeUpdates);
        assert!(matches!(wu.phase, UpdateCheckPhase::Checking { .. }));
    }

    #[test]
    fn active_hours_can_auto_restart_and_manual_override() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        wu.dispatch(UpdateEvent::ClickDownloadAndInstall);
        for _ in 0..25 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::PendingRestart);

        wu.dispatch(UpdateEvent::SetCurrentHour(12));
        assert!(!wu.can_auto_restart());

        wu.dispatch(UpdateEvent::SetCurrentHour(2));
        assert!(wu.can_auto_restart());

        // Manual Restart Now still succeeds even during active hours
        wu.dispatch(UpdateEvent::SetCurrentHour(12));
        let res = wu.dispatch(UpdateEvent::ClickRestartNow);
        assert!(res.restart_requested);
        assert_eq!(wu.phase, UpdateCheckPhase::UpToDate);
    }

    #[test]
    fn win7_hidden_update_gap_free_hit_regions_and_space_key() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win7);
        wu.dispatch(UpdateEvent::KeyDown { vk: VK_SPACE });
        assert!(matches!(wu.phase, UpdateCheckPhase::Checking { .. }));
        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.phase, UpdateCheckPhase::UpdatesAvailable);
        let first_y = wu.control_rect(ControlId::PendingUpdateCheck(0)).unwrap().y;
        wu.dispatch(UpdateEvent::HideUpdate(0));
        let moved_y = wu.control_rect(ControlId::PendingUpdateCheck(1)).unwrap().y;
        assert_eq!(moved_y, first_y);
    }

    #[test]
    fn win11_get_latest_auto_selects_optional_and_renders_queue_and_error() {
        let mut wu = WinUpdateRecomp::new(UpdateEdition::Win11);
        assert!(wu.get_latest_updates);
        wu.set_catalog_updates(vec![UpdateEntry {
            kb_id: "KB5035942".to_string(),
            title: "2024-03 Cumulative Update Preview for Windows 11 23H2".to_string(),
            category: UpdateCategory::Optional,
            size_mb: 610,
            important: false,
            requires_restart: true,
            status: UpdateInstallStatus::Available,
            progress_pct: 0,
            date_label: "Pending".to_string(),
            selected: false,
        }]);
        wu.dispatch(UpdateEvent::ClickCheckForUpdates);
        for _ in 0..10 {
            wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        }
        assert_eq!(wu.pending_updates.len(), 1);
        assert!(wu.pending_updates[0].selected);
        assert_eq!(wu.total_selected_download_mb(), 610);

        let s_avail = wu.render_to_surface(900, 620);
        wu.dispatch(UpdateEvent::ClickDownloadAndInstall);
        wu.dispatch(UpdateEvent::Tick { delta_ms: 400 });
        let s_dl = wu.render_to_surface(900, 620);
        assert_ne!(s_avail.pixels, s_dl.pixels);

        wu.dispatch(UpdateEvent::InjectNetworkError(WU_E_NO_SERVICE));
        let s_err = wu.render_to_surface(900, 620);
        assert_ne!(s_dl.pixels, s_err.pixels);

        wu.dispatch(UpdateEvent::OpenView(UpdateView::UpdateHistory));
        let s_hist = wu.render_to_surface(900, 620);
        assert_ne!(s_err.pixels, s_hist.pixels);
    }
}
