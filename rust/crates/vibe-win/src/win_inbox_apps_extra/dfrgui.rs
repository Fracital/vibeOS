//! `dfrgui.exe`: Disk Defragmenter and Optimize Drives.
//!
//! Models drive analysis, fragmentation percentage calculation, HDD multi-pass
//! defragmentation versus SSD TRIM optimization, and scheduled optimization.

/// Physical storage media type detected by Optimize Drives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriveMediaType {
    HardDiskDrive,
    SolidStateDrive,
}

impl DriveMediaType {
    pub fn display_name(self) -> &'static str {
        match self {
            DriveMediaType::HardDiskDrive => "Hard disk drive",
            DriveMediaType::SolidStateDrive => "Solid state drive",
        }
    }
}

/// Scheduled optimization frequency.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OptimizeFrequency {
    Daily,
    Weekly,
    Monthly,
}

/// Optimization schedule settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OptimizeSchedule {
    pub enabled: bool,
    pub frequency: OptimizeFrequency,
    pub notify_if_missed_three: bool,
}

impl Default for OptimizeSchedule {
    fn default() -> Self {
        Self {
            enabled: true,
            frequency: OptimizeFrequency::Weekly,
            notify_if_missed_three: true,
        }
    }
}

/// A single volume visible in `dfrgui.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OptimizableDrive {
    pub letter: char,
    pub label: String,
    pub filesystem: String,
    pub media_type: DriveMediaType,
    pub total_clusters: u64,
    pub fragmented_clusters: u64,
    pub trim_pending_blocks: u64,
    pub last_status: String,
    pub last_run_tick: Option<u64>,
}

impl OptimizableDrive {
    /// Returns integer fragmentation percentage (0 to 100).
    pub fn fragmentation_percent(&self) -> u8 {
        if self.total_clusters == 0 {
            return 0;
        }
        ((self.fragmented_clusters.saturating_mul(100)) / self.total_clusters).min(100) as u8
    }
}

/// Result of running Analyze on a drive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveAnalysisResult {
    pub letter: char,
    pub media_type: DriveMediaType,
    pub fragmentation_percent: u8,
    pub needs_optimization: bool,
}

/// Result of running Optimize (Defrag or TRIM) on a drive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveOptimizeResult {
    pub letter: char,
    pub operation: &'static str,
    pub before_frag_pct: u8,
    pub after_frag_pct: u8,
    pub trimmed_blocks: u64,
}

/// `dfrgui.exe` state.
#[derive(Debug, Clone)]
pub struct DfrgUiApp {
    pub drives: Vec<OptimizableDrive>,
    pub schedule: OptimizeSchedule,
    tick_counter: u64,
}

impl Default for DfrgUiApp {
    fn default() -> Self {
        Self::new()
    }
}

impl DfrgUiApp {
    pub fn new() -> Self {
        Self {
            drives: vec![
                OptimizableDrive {
                    letter: 'C',
                    label: "Windows".to_string(),
                    filesystem: "NTFS".to_string(),
                    media_type: DriveMediaType::SolidStateDrive,
                    total_clusters: 100_000,
                    fragmented_clusters: 4_000,
                    trim_pending_blocks: 18_500,
                    last_status: "Needs optimization".to_string(),
                    last_run_tick: None,
                },
                OptimizableDrive {
                    letter: 'D',
                    label: "Data".to_string(),
                    filesystem: "NTFS".to_string(),
                    media_type: DriveMediaType::HardDiskDrive,
                    total_clusters: 200_000,
                    fragmented_clusters: 36_000,
                    trim_pending_blocks: 0,
                    last_status: "Needs optimization".to_string(),
                    last_run_tick: None,
                },
            ],
            schedule: OptimizeSchedule::default(),
            tick_counter: 1,
        }
    }

    /// Analyzes a drive by letter and updates its status string.
    pub fn analyze_drive(&mut self, letter: char) -> Option<DriveAnalysisResult> {
        let target = letter.to_ascii_uppercase();
        let drive = self.drives.iter_mut().find(|d| d.letter == target)?;
        let frag = drive.fragmentation_percent();
        let needs = match drive.media_type {
            DriveMediaType::HardDiskDrive => frag >= 10,
            DriveMediaType::SolidStateDrive => drive.trim_pending_blocks > 0,
        };
        drive.last_status = match drive.media_type {
            DriveMediaType::HardDiskDrive => {
                if needs {
                    format!("Needs optimization ({}% fragmented)", frag)
                } else {
                    format!("OK ({}% fragmented)", frag)
                }
            }
            DriveMediaType::SolidStateDrive => {
                if needs {
                    "Needs optimization (TRIM recommended)".to_string()
                } else {
                    "OK (0 days since last retrim)".to_string()
                }
            }
        };
        Some(DriveAnalysisResult {
            letter: drive.letter,
            media_type: drive.media_type,
            fragmentation_percent: frag,
            needs_optimization: needs,
        })
    }

    /// Optimizes a drive: defragments HDDs, runs TRIM retrim on SSDs.
    pub fn optimize_drive(&mut self, letter: char) -> Option<DriveOptimizeResult> {
        let target = letter.to_ascii_uppercase();
        self.tick_counter += 1;
        let tick = self.tick_counter;
        let drive = self.drives.iter_mut().find(|d| d.letter == target)?;
        let before = drive.fragmentation_percent();

        let (operation, trimmed_blocks) = match drive.media_type {
            DriveMediaType::HardDiskDrive => {
                drive.fragmented_clusters = 0;
                drive.last_status = "OK (0% fragmented)".to_string();
                ("Defragmentation", 0)
            }
            DriveMediaType::SolidStateDrive => {
                let reclaimed = drive.trim_pending_blocks;
                drive.trim_pending_blocks = 0;
                drive.last_status = "OK (0 days since last retrim)".to_string();
                ("TRIM", reclaimed)
            }
        };
        drive.last_run_tick = Some(tick);
        let after = drive.fragmentation_percent();

        Some(DriveOptimizeResult {
            letter: drive.letter,
            operation,
            before_frag_pct: before,
            after_frag_pct: after,
            trimmed_blocks,
        })
    }

    /// Updates optimization schedule settings.
    pub fn set_schedule(&mut self, enabled: bool, frequency: OptimizeFrequency) {
        self.schedule.enabled = enabled;
        self.schedule.frequency = frequency;
    }
}
