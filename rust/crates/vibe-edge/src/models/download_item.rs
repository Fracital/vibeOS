//! Faithful 1:1 port of `LegacyEdge/Models/DownloadItem.cs` (lines 1-342).

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::util::{Guid, current_unix_seconds, extract_uri_host, format_general_datetime};

/// Mirrors `LegacyEdge.Models.LegacyDownloadState` (L8-L21).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum LegacyDownloadState {
    #[default]
    Queued,
    Running,
    Paused,
    WaitingForNetwork,
    WaitingForUnmeteredNetwork,
    PausedBySystem,
    WaitingToRetry,
    Completed,
    Failed,
    Canceled,
    Missing,
}

impl LegacyDownloadState {
    /// Exact C# `Enum.ToString()` name used in `DownloadRecords.json`.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Queued => "Queued",
            Self::Running => "Running",
            Self::Paused => "Paused",
            Self::WaitingForNetwork => "WaitingForNetwork",
            Self::WaitingForUnmeteredNetwork => "WaitingForUnmeteredNetwork",
            Self::PausedBySystem => "PausedBySystem",
            Self::WaitingToRetry => "WaitingToRetry",
            Self::Completed => "Completed",
            Self::Failed => "Failed",
            Self::Canceled => "Canceled",
            Self::Missing => "Missing",
        }
    }

    /// Mirrors `DownloadItem.IsActiveState(LegacyDownloadState)` (L235-L244).
    pub fn is_active(self) -> bool {
        matches!(
            self,
            Self::Queued
                | Self::Running
                | Self::Paused
                | Self::WaitingForNetwork
                | Self::WaitingForUnmeteredNetwork
                | Self::PausedBySystem
                | Self::WaitingToRetry
        )
    }
}

impl fmt::Display for LegacyDownloadState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for LegacyDownloadState {
    type Err = ();

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "Queued" => Ok(Self::Queued),
            "Running" => Ok(Self::Running),
            "Paused" => Ok(Self::Paused),
            "WaitingForNetwork" => Ok(Self::WaitingForNetwork),
            "WaitingForUnmeteredNetwork" => Ok(Self::WaitingForUnmeteredNetwork),
            "PausedBySystem" => Ok(Self::PausedBySystem),
            "WaitingToRetry" => Ok(Self::WaitingToRetry),
            "Completed" => Ok(Self::Completed),
            "Failed" => Ok(Self::Failed),
            "Canceled" => Ok(Self::Canceled),
            "Missing" => Ok(Self::Missing),
            _ => Err(()),
        }
    }
}

/// Mirrors `Windows.UI.Xaml.Visibility` used by `DownloadItem` presentation properties (L222-L231).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Visibility {
    Visible,
    Collapsed,
}

impl Visibility {
    pub fn from_bool(visible: bool) -> Self {
        if visible {
            Self::Visible
        } else {
            Self::Collapsed
        }
    }
}

/// Persisted download DTO and per-view presentation model.
///
/// Mirrors `LegacyEdge.Models.DownloadItem` (L25-L341).
/// `DownloadCoordinator` never publishes live instances; callers receive detached copies
/// via `clone_snapshot`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadItem {
    /// `public string Id { get; set; } = Guid.NewGuid().ToString("D");` (L38)
    pub id: String,
    /// `public string Title` (L40-L44)
    pub title: String,
    /// `public string SourceUrl` (L46-L54)
    pub source_url: String,
    /// `public string FileToken` (L56-L60)
    pub file_token: String,
    /// `public string FilePath` (L62-L66)
    pub file_path: String,
    /// `public string OperationId` (L68-L72)
    pub operation_id: String,
    /// `public DateTimeOffset Added { get; set; } = DateTimeOffset.Now;` (L74)
    pub added: i64,
    /// `public DateTimeOffset? CompletedAt` (L76-L87)
    pub completed_at: Option<i64>,
    /// `public LegacyDownloadState State` (L89-L97)
    pub state: LegacyDownloadState,
    /// `public ulong BytesReceived` (L99-L109)
    pub bytes_received: u64,
    /// `public ulong TotalBytes` (L111-L122)
    pub total_bytes: u64,
    /// `public string ErrorMessage` (L124-L135)
    pub error_message: Option<String>,
}

impl Default for DownloadItem {
    fn default() -> Self {
        Self {
            id: Guid::new_v4().to_hyphenated(),
            title: String::new(),
            source_url: String::new(),
            file_token: String::new(),
            file_path: String::new(),
            operation_id: String::new(),
            added: current_unix_seconds(),
            completed_at: None,
            state: LegacyDownloadState::Queued,
            bytes_received: 0,
            total_bytes: 0,
            error_message: None,
        }
    }
}

impl DownloadItem {
    /// Presentation property names notified when `State` changes (L305-L329).
    pub const PRESENTATION_PROPERTIES: &'static [&'static str] = &[
        "StatusText",
        "HubStatusText",
        "ProgressValue",
        "IsIndeterminate",
        "ProgressVisibility",
        "PauseVisibility",
        "ResumeVisibility",
        "CancelVisibility",
        "RetryVisibility",
        "OpenVisibility",
        "RemoveVisibility",
        "ActiveVisibility",
        "TerminalVisibility",
        "FailureVisibility",
        "IsActive",
        "IsTerminal",
        "IsFailure",
        "CanPause",
        "CanResume",
        "CanCancel",
        "CanRetry",
        "CanOpen",
    ];

    /// Mirrors `public string SourceText` (L137-L145).
    pub fn source_text(&self) -> String {
        if let Some(host) = extract_uri_host(&self.source_url) {
            return host;
        }
        self.source_url.clone()
    }

    /// Mirrors `public string StatusText` (L147-L183).
    pub fn status_text(&self) -> String {
        match self.state {
            LegacyDownloadState::Queued => "Starting\u{2026}".to_string(),
            LegacyDownloadState::Running => self.progress_text("Downloading"),
            LegacyDownloadState::Paused => self.progress_text("Paused"),
            LegacyDownloadState::WaitingForNetwork => {
                self.progress_text("Waiting for a network connection")
            }
            LegacyDownloadState::WaitingForUnmeteredNetwork => {
                self.progress_text("Waiting for an unmetered network")
            }
            LegacyDownloadState::PausedBySystem => self.progress_text("Paused by Windows"),
            LegacyDownloadState::WaitingToRetry => match self.non_empty_error() {
                None => self.progress_text("Waiting to retry"),
                Some(err) => format!("Waiting to retry \u{2014} {err}"),
            },
            LegacyDownloadState::Completed => {
                let size = self.bytes_received.max(self.total_bytes);
                let completed = self.completed_at.unwrap_or(self.added);
                let prefix = if size > 0 {
                    format!("{}  \u{2022}  ", Self::format_bytes(size))
                } else {
                    String::new()
                };
                format!("{prefix}Downloaded {}", format_general_datetime(completed))
            }
            LegacyDownloadState::Canceled => "Canceled".to_string(),
            LegacyDownloadState::Missing => "File moved or deleted".to_string(),
            LegacyDownloadState::Failed => match self.non_empty_error() {
                None => "Couldn't download".to_string(),
                Some(err) => format!("Couldn't download \u{2014} {err}"),
            },
        }
    }

    /// Mirrors `public string HubStatusText` (L185-L209).
    pub fn hub_status_text(&self) -> String {
        let amount = if self.bytes_received > 0 {
            format!("{}  ", Self::format_bytes(self.bytes_received))
        } else {
            String::new()
        };
        let percent = if self.total_bytes > 0 {
            format!("{}%", round_to_even_i32(self.progress_value()))
        } else {
            String::new()
        };
        match self.state {
            LegacyDownloadState::Running => {
                let suffix = if !percent.is_empty() {
                    format!(" - {percent}")
                } else {
                    "\u{2026}".to_string()
                };
                format!("{amount}Downloading{suffix}")
            }
            LegacyDownloadState::Paused => {
                let suffix = if !percent.is_empty() {
                    format!(" - {percent}")
                } else {
                    String::new()
                };
                format!("{amount}Paused{suffix}")
            }
            LegacyDownloadState::WaitingForNetwork => {
                format!("{amount}Waiting for a network connection")
            }
            LegacyDownloadState::WaitingForUnmeteredNetwork => {
                format!("{amount}Waiting for an unmetered network")
            }
            LegacyDownloadState::PausedBySystem => format!("{amount}Paused by Windows"),
            LegacyDownloadState::WaitingToRetry => format!("{amount}Waiting to retry"),
            _ => self.status_text(),
        }
    }

    /// Mirrors `public double ProgressValue` (L211).
    pub fn progress_value(&self) -> f64 {
        if self.total_bytes == 0 {
            0.0
        } else {
            ((self.bytes_received as f64) * 100.0 / (self.total_bytes as f64)).min(100.0)
        }
    }

    /// Mirrors `public bool IsIndeterminate` (L212).
    pub fn is_indeterminate(&self) -> bool {
        self.total_bytes == 0
            && matches!(
                self.state,
                LegacyDownloadState::Queued | LegacyDownloadState::Running
            )
    }

    /// Mirrors `public bool IsActive` (L213).
    pub fn is_active(&self) -> bool {
        Self::is_active_state(self.state)
    }

    /// Mirrors `public bool IsTerminal` (L214).
    pub fn is_terminal(&self) -> bool {
        !self.is_active()
    }

    /// Mirrors `public bool IsFailure` (L215).
    pub fn is_failure(&self) -> bool {
        matches!(
            self.state,
            LegacyDownloadState::Failed
                | LegacyDownloadState::Canceled
                | LegacyDownloadState::Missing
        )
    }

    /// Mirrors `public bool CanPause` (L216).
    pub fn can_pause(&self) -> bool {
        self.state == LegacyDownloadState::Running
    }

    /// Mirrors `public bool CanResume` (L217).
    pub fn can_resume(&self) -> bool {
        self.state == LegacyDownloadState::Paused
    }

    /// Mirrors `public bool CanCancel` (L218).
    pub fn can_cancel(&self) -> bool {
        self.is_active()
    }

    /// Mirrors `public bool CanRetry` (L219).
    pub fn can_retry(&self) -> bool {
        matches!(
            self.state,
            LegacyDownloadState::Failed
                | LegacyDownloadState::Canceled
                | LegacyDownloadState::Missing
        )
    }

    /// Mirrors `public bool CanOpen` (L220).
    pub fn can_open(&self) -> bool {
        self.state == LegacyDownloadState::Completed
    }

    pub fn active_visibility(&self) -> Visibility {
        Visibility::from_bool(self.is_active())
    }
    pub fn terminal_visibility(&self) -> Visibility {
        Visibility::from_bool(self.is_terminal())
    }
    pub fn failure_visibility(&self) -> Visibility {
        Visibility::from_bool(self.is_failure())
    }
    pub fn progress_visibility(&self) -> Visibility {
        Visibility::from_bool(self.is_active())
    }
    pub fn pause_visibility(&self) -> Visibility {
        Visibility::from_bool(self.can_pause())
    }
    pub fn resume_visibility(&self) -> Visibility {
        Visibility::from_bool(self.can_resume())
    }
    pub fn cancel_visibility(&self) -> Visibility {
        Visibility::from_bool(self.can_cancel())
    }
    pub fn retry_visibility(&self) -> Visibility {
        Visibility::from_bool(self.can_retry())
    }
    pub fn open_visibility(&self) -> Visibility {
        Visibility::from_bool(self.can_open())
    }
    pub fn remove_visibility(&self) -> Visibility {
        Visibility::from_bool(self.is_terminal())
    }

    /// Mirrors `internal static bool IsActiveState(LegacyDownloadState)` (L235-L244).
    pub fn is_active_state(state: LegacyDownloadState) -> bool {
        state.is_active()
    }

    /// Mirrors `internal DownloadItem CloneSnapshot()` (L246-L263).
    pub fn clone_snapshot(&self) -> Self {
        self.clone()
    }

    /// Mirrors `internal void CopyPresentationFrom(DownloadItem source)` (L265-L280).
    /// Returns the list of property names notified.
    pub fn copy_presentation_from(&mut self, source: &Self) -> Vec<&'static str> {
        let mut changed = Vec::new();
        if self.title != source.title {
            self.title = source.title.clone();
            changed.push("Title");
        }
        if self.source_url != source.source_url {
            self.source_url = source.source_url.clone();
            changed.push("SourceUrl");
            changed.push("SourceText");
        }
        if self.file_token != source.file_token {
            self.file_token = source.file_token.clone();
            changed.push("FileToken");
        }
        if self.file_path != source.file_path {
            self.file_path = source.file_path.clone();
            changed.push("FilePath");
        }
        if self.operation_id != source.operation_id {
            self.operation_id = source.operation_id.clone();
            changed.push("OperationId");
        }
        self.added = source.added;
        if self.completed_at != source.completed_at {
            self.completed_at = source.completed_at;
            changed.push("CompletedAt");
        }
        if self.state != source.state {
            self.state = source.state;
            changed.push("State");
        }
        if self.bytes_received != source.bytes_received {
            self.bytes_received = source.bytes_received;
            changed.push("BytesReceived");
        }
        if self.total_bytes != source.total_bytes {
            self.total_bytes = source.total_bytes;
            changed.push("TotalBytes");
        }
        if self.error_message != source.error_message {
            self.error_message = source.error_message.clone();
            changed.push("ErrorMessage");
        }
        changed.extend_from_slice(Self::PRESENTATION_PROPERTIES);
        changed
    }

    /// Mirrors `private string ProgressText(string prefix)` (L284-L290).
    pub fn progress_text(&self, prefix: &str) -> String {
        if self.total_bytes > 0 {
            return format!(
                "{prefix} \u{2014} {} of {} ({}%)",
                Self::format_bytes(self.bytes_received),
                Self::format_bytes(self.total_bytes),
                round_to_even_i32(self.progress_value())
            );
        }
        if self.bytes_received > 0 {
            return format!("{prefix} \u{2014} {}", Self::format_bytes(self.bytes_received));
        }
        let suffix = if matches!(
            self.state,
            LegacyDownloadState::Running | LegacyDownloadState::Queued
        ) {
            "\u{2026}"
        } else {
            ""
        };
        format!("{prefix}{suffix}")
    }

    /// Mirrors `private static string FormatBytes(ulong bytes)` (L292-L303).
    pub fn format_bytes(bytes: u64) -> String {
        const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
        let mut value = bytes as f64;
        let mut unit = 0usize;
        while value >= 1024.0 && unit < UNITS.len() - 1 {
            value /= 1024.0;
            unit += 1;
        }
        let number = if unit == 0 {
            format!("{value:.0}")
        } else if value >= 10.0 {
            format!("{value:.1}")
        } else {
            format!("{value:.2}")
        };
        format!("{number} {}", UNITS[unit])
    }

    /// Estimates remaining time in seconds given an instantaneous transfer rate in bytes/sec.
    pub fn estimate_eta_seconds(&self, bytes_per_second: f64) -> Option<u64> {
        if self.total_bytes <= self.bytes_received || bytes_per_second <= 0.0 {
            return None;
        }
        let remaining = (self.total_bytes - self.bytes_received) as f64;
        Some((remaining / bytes_per_second).ceil() as u64)
    }

    /// Formats a byte transfer rate (e.g. `"2.50 MB/s"`).
    pub fn format_speed(bytes_per_second: u64) -> String {
        format!("{}/s", Self::format_bytes(bytes_per_second))
    }

    /// Formats an ETA duration in seconds into compact human text (`"45s"`, `"3m 12s"`, `"1h 05m"`).
    pub fn format_eta(seconds: u64) -> String {
        if seconds < 60 {
            format!("{seconds}s")
        } else if seconds < 3600 {
            let m = seconds / 60;
            let s = seconds % 60;
            format!("{m}m {s:02}s")
        } else {
            let h = seconds / 3600;
            let m = (seconds % 3600) / 60;
            format!("{h}h {m:02}m")
        }
    }

    fn non_empty_error(&self) -> Option<&str> {
        self.error_message
            .as_deref()
            .filter(|s| !s.trim().is_empty())
    }
}

/// Matches .NET `Math.Round(double)` (banker's rounding: ties to even).
fn round_to_even_i32(value: f64) -> i32 {
    value.round_ties_even() as i32
}
