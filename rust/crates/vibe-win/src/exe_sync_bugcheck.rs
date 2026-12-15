#![forbid(unsafe_code)]

//! Strict Real-EXE vs Native-Port Lockstep Sync Bugcheck Engine for vibeDOS.
//!
//! Compares every active Windows `.exe` surface and runtime state against its
//! vibeDOS native-port counterpart on each lockstep tick. Flags all 7 classes
//! of desynchronization with deterministic `0xE501`..`0xE507` bugcheck codes,
//! tracks per-window sync health scores (`0..=100`), and renders a diagnostic
//! Windows-style BSOD stop screen overlay (`RGBA32`) when a bugcheck fires.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::fmt::Write as _;

/// Bugcheck stop codes for real-EXE vs vibeDOS native-port lockstep sync.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u32)]
pub enum BugcheckCode {
    /// Logical state desync (for example active menu or modal dialog mismatch).
    ExeDesync = 0xE501,
    /// Real `.exe` rendered a blank, all-transparent, uniform, or frozen frame
    /// while the native port rendered active non-background content.
    ExeBlankOrFrozenFrame = 0xE502,
    /// Client/window width or height drifted beyond the allowed pixel tolerance.
    ExeGeometryDrift = 0xE503,
    /// Pixel-level RGBA MAE or quadrant MAE exceeded the strict visual threshold.
    ExeVisualMismatch = 0xE504,
    /// Real `.exe` failed to acknowledge input events in lockstep with the native port.
    ExeInputStall = 0xE505,
    /// Window title or executable process identity drifted between sides.
    ExeTitleOrProcessDrift = 0xE506,
    /// Real `.exe` exited or crashed while the native-port window remained alive.
    ExeCrashWhileNativeAlive = 0xE507,
}

impl BugcheckCode {
    pub const ALL: [BugcheckCode; 7] = [
        BugcheckCode::ExeDesync,
        BugcheckCode::ExeBlankOrFrozenFrame,
        BugcheckCode::ExeGeometryDrift,
        BugcheckCode::ExeVisualMismatch,
        BugcheckCode::ExeInputStall,
        BugcheckCode::ExeTitleOrProcessDrift,
        BugcheckCode::ExeCrashWhileNativeAlive,
    ];

    #[inline]
    pub const fn as_u32(self) -> u32 {
        self as u32
    }

    pub const fn from_u32(code: u32) -> Option<Self> {
        match code {
            0xE501 => Some(BugcheckCode::ExeDesync),
            0xE502 => Some(BugcheckCode::ExeBlankOrFrozenFrame),
            0xE503 => Some(BugcheckCode::ExeGeometryDrift),
            0xE504 => Some(BugcheckCode::ExeVisualMismatch),
            0xE505 => Some(BugcheckCode::ExeInputStall),
            0xE506 => Some(BugcheckCode::ExeTitleOrProcessDrift),
            0xE507 => Some(BugcheckCode::ExeCrashWhileNativeAlive),
            _ => None,
        }
    }

    pub const fn symbolic_name(self) -> &'static str {
        match self {
            BugcheckCode::ExeDesync => "EXE_DESYNC",
            BugcheckCode::ExeBlankOrFrozenFrame => "EXE_BLANK_OR_FROZEN_FRAME",
            BugcheckCode::ExeGeometryDrift => "EXE_GEOMETRY_DRIFT",
            BugcheckCode::ExeVisualMismatch => "EXE_VISUAL_MISMATCH",
            BugcheckCode::ExeInputStall => "EXE_INPUT_STALL",
            BugcheckCode::ExeTitleOrProcessDrift => "EXE_TITLE_OR_PROCESS_DRIFT",
            BugcheckCode::ExeCrashWhileNativeAlive => "EXE_CRASH_WHILE_NATIVE_ALIVE",
        }
    }
}

/// Severity level assigned to a lockstep bugcheck report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BugcheckSeverity {
    Warning,
    Critical,
    FatalBugcheck,
}

impl BugcheckSeverity {
    pub const fn as_str(self) -> &'static str {
        match self {
            BugcheckSeverity::Warning => "Warning",
            BugcheckSeverity::Critical => "Critical",
            BugcheckSeverity::FatalBugcheck => "FatalBugcheck",
        }
    }

    pub const fn health_penalty(self) -> u8 {
        match self {
            BugcheckSeverity::Warning => 12,
            BugcheckSeverity::Critical => 30,
            BugcheckSeverity::FatalBugcheck => 65,
        }
    }
}

/// Point-in-time snapshot of either the real `.exe` or the vibeDOS native port.
#[derive(Debug, Clone, Copy)]
pub struct SyncSnapshot<'a> {
    pub exe_name: &'a str,
    pub title: &'a str,
    pub width: u32,
    pub height: u32,
    pub rgba: &'a [u8],
    pub tick: u64,
    pub acked_input_seq: u64,
    pub alive: bool,
    pub active_menu_or_dialog: Option<&'a str>,
}

/// Structured bugcheck report emitted when lockstep sync fails.
#[derive(Debug, Clone, PartialEq)]
pub struct VibeDosBugcheckReport {
    pub code: BugcheckCode,
    pub severity: BugcheckSeverity,
    pub win_id: u32,
    pub exe_name: String,
    pub tick: u64,
    pub mae_0_255: f32,
    pub quadrant_mae: [f32; 4],
    pub changed_pixel_ratio: f32,
    pub input_skew: u64,
    pub summary: String,
    pub details: String,
}

impl VibeDosBugcheckReport {
    /// Serializes this bugcheck report to a deterministic JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(384);
        let _ = write!(
            out,
            "{{\"code\":{},\"code_hex\":\"0x{:04X}\",\"code_name\":\"{}\",\"severity\":\"{}\",\"win_id\":{},\"exe_name\":\"",
            self.code.as_u32(),
            self.code.as_u32(),
            self.code.symbolic_name(),
            self.severity.as_str(),
            self.win_id
        );
        push_json_escaped(&mut out, &self.exe_name);
        let _ = write!(
            out,
            "\",\"tick\":{},\"mae_0_255\":{:.3},\"quadrant_mae\":[{:.3},{:.3},{:.3},{:.3}],\"changed_pixel_ratio\":{:.5},\"input_skew\":{},\"summary\":\"",
            self.tick,
            self.mae_0_255,
            self.quadrant_mae[0],
            self.quadrant_mae[1],
            self.quadrant_mae[2],
            self.quadrant_mae[3],
            self.changed_pixel_ratio,
            self.input_skew
        );
        push_json_escaped(&mut out, &self.summary);
        out.push_str("\",\"details\":\"");
        push_json_escaped(&mut out, &self.details);
        out.push_str("\"}");
        out
    }
}

/// Result of a pixel-level RGBA MAE and 4-quadrant comparison.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FrameMaeMetrics {
    pub mae_0_255: f32,
    pub quadrant_mae: [f32; 4],
    pub changed_pixel_ratio: f32,
    pub compared_pixels: usize,
}

impl FrameMaeMetrics {
    pub const ZERO: Self = Self {
        mae_0_255: 0.0,
        quadrant_mae: [0.0; 4],
        changed_pixel_ratio: 0.0,
        compared_pixels: 0,
    };
}

/// Configurable strictness thresholds for [`ExeSyncBugcheckMonitor`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BugcheckThresholds {
    /// Maximum allowed width or height difference in pixels (default: 2).
    pub max_geometry_drift_px: u32,
    /// Maximum allowed lag in acknowledged input sequence numbers (default: 2).
    pub max_input_skew: u64,
    /// Maximum allowed overall RGBA MAE in `[0, 255]` (default: 12.0).
    pub max_mae_0_255: f32,
    /// MAE threshold at or above which `ExeVisualMismatch` escalates to `Critical` (default: 32.0).
    pub critical_mae_0_255: f32,
    /// Maximum allowed single-quadrant RGBA MAE in `[0, 255]` (default: 20.0).
    pub max_quadrant_mae: f32,
    /// Minimum fraction of non-background pixels on the native port before a
    /// blank or uniform real-EXE surface is treated as fatal (default: 0.01 = 1%).
    pub min_native_non_bg_ratio: f32,
    /// Consecutive ticks where native port changes on input while real `.exe`
    /// stays byte-identical before flagging a frozen frame (default: 3).
    pub max_frozen_ticks: u32,
    /// Per-channel delta above which a pixel counts as changed (default: 4).
    pub changed_pixel_channel_delta: u8,
}

impl Default for BugcheckThresholds {
    fn default() -> Self {
        Self {
            max_geometry_drift_px: 2,
            max_input_skew: 2,
            max_mae_0_255: 12.0,
            critical_mae_0_255: 32.0,
            max_quadrant_mae: 20.0,
            min_native_non_bg_ratio: 0.01,
            max_frozen_ticks: 3,
            changed_pixel_channel_delta: 4,
        }
    }
}

/// Per-window lockstep tracking state inside [`ExeSyncBugcheckMonitor`].
#[derive(Debug, Clone)]
pub struct WindowSyncState {
    pub win_id: u32,
    pub exe_name: String,
    pub health_score: u8,
    pub total_checks: u64,
    pub clean_checks: u64,
    pub bugcheck_count: u64,
    pub last_tick: u64,
    pub last_mae_0_255: f32,
    pub last_real_hash: u64,
    pub last_native_hash: u64,
    pub last_input_seq: u64,
    pub frozen_streak: u32,
}

impl WindowSyncState {
    fn new(win_id: u32, exe_name: &str) -> Self {
        Self {
            win_id,
            exe_name: exe_name.to_string(),
            health_score: 100,
            total_checks: 0,
            clean_checks: 0,
            bugcheck_count: 0,
            last_tick: 0,
            last_mae_0_255: 0.0,
            last_real_hash: 0,
            last_native_hash: 0,
            last_input_seq: 0,
            frozen_streak: 0,
        }
    }
}

/// Computes overall RGBA MAE (`0..=255`), 4-quadrant MAE `[TL, TR, BL, BR]`,
/// and changed pixel ratio over the overlapping area of two RGBA32 surfaces.
pub fn compute_frame_mae(
    real_rgba: &[u8],
    real_w: u32,
    real_h: u32,
    native_rgba: &[u8],
    native_w: u32,
    native_h: u32,
    changed_delta: u8,
) -> FrameMaeMetrics {
    let overlap_w = real_w.min(native_w) as usize;
    let overlap_h = real_h.min(native_h) as usize;
    if overlap_w == 0 || overlap_h == 0 || real_rgba.is_empty() || native_rgba.is_empty() {
        return FrameMaeMetrics::ZERO;
    }

    let real_stride = (real_w as usize).saturating_mul(4);
    let native_stride = (native_w as usize).saturating_mul(4);
    let mid_x = overlap_w / 2;
    let mid_y = overlap_h / 2;

    let mut total_abs_sum: u64 = 0;
    let mut total_pixels: usize = 0;
    let mut changed_pixels: usize = 0;
    let mut quad_abs_sum: [u64; 4] = [0; 4];
    let mut quad_pixels: [usize; 4] = [0; 4];

    for y in 0..overlap_h {
        let real_row = y.saturating_mul(real_stride);
        let native_row = y.saturating_mul(native_stride);
        if real_row.saturating_add(overlap_w * 4) > real_rgba.len()
            || native_row.saturating_add(overlap_w * 4) > native_rgba.len()
        {
            break;
        }
        let q_row = if y < mid_y { 0 } else { 2 };

        for x in 0..overlap_w {
            let r_off = real_row + x * 4;
            let n_off = native_row + x * 4;

            let dr = real_rgba[r_off].abs_diff(native_rgba[n_off]);
            let dg = real_rgba[r_off + 1].abs_diff(native_rgba[n_off + 1]);
            let db = real_rgba[r_off + 2].abs_diff(native_rgba[n_off + 2]);
            let da = real_rgba[r_off + 3].abs_diff(native_rgba[n_off + 3]);

            let px_sum = (dr as u64) + (dg as u64) + (db as u64) + (da as u64);
            total_abs_sum += px_sum;
            total_pixels += 1;

            if dr > changed_delta || dg > changed_delta || db > changed_delta || da > changed_delta
            {
                changed_pixels += 1;
            }

            let q_idx = q_row + if x < mid_x { 0 } else { 1 };
            quad_abs_sum[q_idx] += px_sum;
            quad_pixels[q_idx] += 1;
        }
    }

    if total_pixels == 0 {
        return FrameMaeMetrics::ZERO;
    }

    let mae_0_255 = (total_abs_sum as f64 / (total_pixels as f64 * 4.0)) as f32;
    let mut quadrant_mae = [0.0f32; 4];
    for q in 0..4 {
        if quad_pixels[q] > 0 {
            quadrant_mae[q] = (quad_abs_sum[q] as f64 / (quad_pixels[q] as f64 * 4.0)) as f32;
        }
    }
    let changed_pixel_ratio = (changed_pixels as f64 / total_pixels as f64) as f32;

    FrameMaeMetrics {
        mae_0_255,
        quadrant_mae,
        changed_pixel_ratio,
        compared_pixels: total_pixels,
    }
}

/// Inspects a single RGBA32 frame for transparency, uniformity, and content ratio.
#[derive(Debug, Clone, Copy)]
struct FrameContentStats {
    total_pixels: usize,
    all_transparent: bool,
    single_color: bool,
    non_bg_ratio: f32,
    fnv1a_hash: u64,
}

fn inspect_frame_content(rgba: &[u8], width: u32, height: u32) -> FrameContentStats {
    let expected_pixels = (width as usize).saturating_mul(height as usize);
    let available_pixels = rgba.len() / 4;
    let count = expected_pixels.min(available_pixels);
    if count == 0 {
        return FrameContentStats {
            total_pixels: 0,
            all_transparent: true,
            single_color: true,
            non_bg_ratio: 0.0,
            fnv1a_hash: 0,
        };
    }

    let bg = [rgba[0], rgba[1], rgba[2], rgba[3]];
    let mut all_transparent = true;
    let mut single_color = true;
    let mut non_bg_pixels: usize = 0;
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;

    for i in 0..count {
        let off = i * 4;
        let r = rgba[off];
        let g = rgba[off + 1];
        let b = rgba[off + 2];
        let a = rgba[off + 3];

        if a > 0 {
            all_transparent = false;
        }
        if r != bg[0] || g != bg[1] || b != bg[2] || a != bg[3] {
            single_color = false;
            // Count as non-background when difference from corner pixel exceeds minor noise.
            if r.abs_diff(bg[0]) > 4
                || g.abs_diff(bg[1]) > 4
                || b.abs_diff(bg[2]) > 4
                || a.abs_diff(bg[3]) > 4
            {
                non_bg_pixels += 1;
            }
        }

        // Sample into FNV-1a hash (every pixel for small frames, stride for large frames).
        let packed = u32::from_le_bytes([r, g, b, a]) as u64;
        hash ^= packed;
        hash = hash.wrapping_mul(0x0000_0100_0000_01B3);
    }

    FrameContentStats {
        total_pixels: count,
        all_transparent,
        single_color,
        non_bg_ratio: (non_bg_pixels as f64 / count as f64) as f32,
        fnv1a_hash: hash,
    }
}

/// Lockstep sync monitor that audits real `.exe` execution against the native port.
#[derive(Debug, Clone)]
pub struct ExeSyncBugcheckMonitor {
    thresholds: BugcheckThresholds,
    windows: BTreeMap<u32, WindowSyncState>,
    history: Vec<VibeDosBugcheckReport>,
    total_bugchecks: u64,
    max_history: usize,
}

impl Default for ExeSyncBugcheckMonitor {
    fn default() -> Self {
        Self::new(BugcheckThresholds::default())
    }
}

impl ExeSyncBugcheckMonitor {
    pub fn new(thresholds: BugcheckThresholds) -> Self {
        Self {
            thresholds,
            windows: BTreeMap::new(),
            history: Vec::new(),
            total_bugchecks: 0,
            max_history: 256,
        }
    }

    pub const fn thresholds(&self) -> &BugcheckThresholds {
        &self.thresholds
    }

    pub fn set_thresholds(&mut self, thresholds: BugcheckThresholds) {
        self.thresholds = thresholds;
    }

    pub fn total_bugchecks(&self) -> u64 {
        self.total_bugchecks
    }

    pub fn history(&self) -> &[VibeDosBugcheckReport] {
        &self.history
    }

    pub fn window_state(&self, win_id: u32) -> Option<&WindowSyncState> {
        self.windows.get(&win_id)
    }

    /// Returns the current sync health score (`0..=100`) for `win_id` (100 if unseen).
    pub fn window_health_score(&self, win_id: u32) -> u8 {
        self.windows
            .get(&win_id)
            .map(|w| w.health_score)
            .unwrap_or(100)
    }

    /// Returns the average sync health score across all monitored windows (`0..=100`).
    pub fn overall_health_score(&self) -> u8 {
        if self.windows.is_empty() {
            return 100;
        }
        let sum: u64 = self.windows.values().map(|w| w.health_score as u64).sum();
        (sum / self.windows.len() as u64) as u8
    }

    /// Runs all 7 strict lockstep checks for `win_id` and returns any emitted bugcheck reports.
    pub fn check_lockstep(
        &mut self,
        win_id: u32,
        real_exe: &SyncSnapshot<'_>,
        native_port: &SyncSnapshot<'_>,
    ) -> Vec<VibeDosBugcheckReport> {
        let tick = real_exe.tick.max(native_port.tick);
        let exe_label = if !native_port.exe_name.is_empty() {
            native_port.exe_name
        } else {
            real_exe.exe_name
        };

        let real_stats = inspect_frame_content(real_exe.rgba, real_exe.width, real_exe.height);
        let native_stats =
            inspect_frame_content(native_port.rgba, native_port.width, native_port.height);

        let mae_metrics = if !real_exe.rgba.is_empty()
            && !native_port.rgba.is_empty()
            && real_exe.width > 0
            && real_exe.height > 0
            && native_port.width > 0
            && native_port.height > 0
        {
            compute_frame_mae(
                real_exe.rgba,
                real_exe.width,
                real_exe.height,
                native_port.rgba,
                native_port.width,
                native_port.height,
                self.thresholds.changed_pixel_channel_delta,
            )
        } else {
            FrameMaeMetrics::ZERO
        };

        let input_skew = native_port
            .acked_input_seq
            .saturating_sub(real_exe.acked_input_seq);

        let mut reports: Vec<VibeDosBugcheckReport> = Vec::new();

        // 1. Real EXE crashed or exited while native port is still alive (0xE507).
        if !real_exe.alive && native_port.alive {
            reports.push(VibeDosBugcheckReport {
                code: BugcheckCode::ExeCrashWhileNativeAlive,
                severity: BugcheckSeverity::FatalBugcheck,
                win_id,
                exe_name: exe_label.to_string(),
                tick,
                mae_0_255: mae_metrics.mae_0_255,
                quadrant_mae: mae_metrics.quadrant_mae,
                changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                input_skew,
                summary: format!(
                    "Real EXE '{}' terminated while native port window {} remained alive",
                    exe_label, win_id
                ),
                details: format!(
                    "real.alive=false native.alive=true tick={} real_dim={}x{} native_dim={}x{}",
                    tick, real_exe.width, real_exe.height, native_port.width, native_port.height
                ),
            });
        }

        // 2. Geometry drift exceeding tolerance (0xE503).
        let dw = real_exe.width.abs_diff(native_port.width);
        let dh = real_exe.height.abs_diff(native_port.height);
        if dw > self.thresholds.max_geometry_drift_px || dh > self.thresholds.max_geometry_drift_px
        {
            reports.push(VibeDosBugcheckReport {
                code: BugcheckCode::ExeGeometryDrift,
                severity: BugcheckSeverity::Critical,
                win_id,
                exe_name: exe_label.to_string(),
                tick,
                mae_0_255: mae_metrics.mae_0_255,
                quadrant_mae: mae_metrics.quadrant_mae,
                changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                input_skew,
                summary: format!(
                    "Window geometry drift on '{}': real {}x{} vs native {}x{}",
                    exe_label,
                    real_exe.width,
                    real_exe.height,
                    native_port.width,
                    native_port.height
                ),
                details: format!(
                    "dw={}px dh={}px max_allowed={}px",
                    dw, dh, self.thresholds.max_geometry_drift_px
                ),
            });
        }

        // 3. Blank, all-transparent, uniform, or frozen real EXE frame (0xE502).
        let native_has_content = native_stats.total_pixels > 0
            && !native_stats.all_transparent
            && native_stats.non_bg_ratio > self.thresholds.min_native_non_bg_ratio;

        let real_is_blank_or_uniform = real_stats.total_pixels == 0
            || real_stats.all_transparent
            || real_stats.single_color;

        let prev_state = self.windows.get(&win_id);
        let mut next_frozen_streak = 0u32;
        if let Some(prev) = prev_state {
            let native_changed = native_stats.fnv1a_hash != prev.last_native_hash;
            let real_unchanged = real_stats.fnv1a_hash == prev.last_real_hash;
            let input_advanced = native_port.acked_input_seq > prev.last_input_seq;
            if native_has_content && real_unchanged && (native_changed || input_advanced) {
                next_frozen_streak = prev.frozen_streak.saturating_add(1);
            }
        }

        if native_has_content && real_is_blank_or_uniform {
            let reason = if real_stats.total_pixels == 0 {
                "empty framebuffer"
            } else if real_stats.all_transparent {
                "all-transparent surface"
            } else {
                "single-color uniform surface"
            };
            reports.push(VibeDosBugcheckReport {
                code: BugcheckCode::ExeBlankOrFrozenFrame,
                severity: BugcheckSeverity::FatalBugcheck,
                win_id,
                exe_name: exe_label.to_string(),
                tick,
                mae_0_255: mae_metrics.mae_0_255,
                quadrant_mae: mae_metrics.quadrant_mae,
                changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                input_skew,
                summary: format!(
                    "Real EXE '{}' produced {} while native port has {:.1}% content",
                    exe_label,
                    reason,
                    native_stats.non_bg_ratio * 100.0
                ),
                details: format!(
                    "real_pixels={} all_transparent={} single_color={} native_non_bg_ratio={:.4}",
                    real_stats.total_pixels,
                    real_stats.all_transparent,
                    real_stats.single_color,
                    native_stats.non_bg_ratio
                ),
            });
        } else if next_frozen_streak >= self.thresholds.max_frozen_ticks {
            reports.push(VibeDosBugcheckReport {
                code: BugcheckCode::ExeBlankOrFrozenFrame,
                severity: BugcheckSeverity::Critical,
                win_id,
                exe_name: exe_label.to_string(),
                tick,
                mae_0_255: mae_metrics.mae_0_255,
                quadrant_mae: mae_metrics.quadrant_mae,
                changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                input_skew,
                summary: format!(
                    "Real EXE '{}' frame frozen for {} consecutive active ticks",
                    exe_label, next_frozen_streak
                ),
                details: format!(
                    "real_hash=0x{:016X} native_hash=0x{:016X} frozen_streak={}",
                    real_stats.fnv1a_hash, native_stats.fnv1a_hash, next_frozen_streak
                ),
            });
        }

        // 4. Input acknowledgement stall (0xE505).
        if input_skew > self.thresholds.max_input_skew {
            reports.push(VibeDosBugcheckReport {
                code: BugcheckCode::ExeInputStall,
                severity: BugcheckSeverity::Critical,
                win_id,
                exe_name: exe_label.to_string(),
                tick,
                mae_0_255: mae_metrics.mae_0_255,
                quadrant_mae: mae_metrics.quadrant_mae,
                changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                input_skew,
                summary: format!(
                    "Real EXE '{}' input stalled by {} events behind native port",
                    exe_label, input_skew
                ),
                details: format!(
                    "real_acked_seq={} native_acked_seq={} max_input_skew={}",
                    real_exe.acked_input_seq,
                    native_port.acked_input_seq,
                    self.thresholds.max_input_skew
                ),
            });
        }

        // 5a. Executable process name or window title drift (0xE506).
        let exe_name_matches = eq_ignore_ascii_trimmed(real_exe.exe_name, native_port.exe_name);
        let title_matches = eq_ignore_ascii_trimmed(real_exe.title, native_port.title);
        if !exe_name_matches || !title_matches {
            let severity = if !exe_name_matches {
                BugcheckSeverity::Critical
            } else {
                BugcheckSeverity::Warning
            };
            reports.push(VibeDosBugcheckReport {
                code: BugcheckCode::ExeTitleOrProcessDrift,
                severity,
                win_id,
                exe_name: exe_label.to_string(),
                tick,
                mae_0_255: mae_metrics.mae_0_255,
                quadrant_mae: mae_metrics.quadrant_mae,
                changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                input_skew,
                summary: if !exe_name_matches {
                    format!(
                        "Process identity drift: real '{}' vs native '{}'",
                        real_exe.exe_name, native_port.exe_name
                    )
                } else {
                    format!(
                        "Window title drift on '{}': real '{}' vs native '{}'",
                        exe_label, real_exe.title, native_port.title
                    )
                },
                details: format!(
                    "real_exe='{}' native_exe='{}' real_title='{}' native_title='{}'",
                    real_exe.exe_name, native_port.exe_name, real_exe.title, native_port.title
                ),
            });
        }

        // 5b. Active menu or modal dialog state desync (0xE501).
        let menu_matches = match (
            real_exe.active_menu_or_dialog,
            native_port.active_menu_or_dialog,
        ) {
            (None, None) => true,
            (Some(a), Some(b)) => eq_ignore_ascii_trimmed(a, b),
            _ => false,
        };
        if !menu_matches {
            reports.push(VibeDosBugcheckReport {
                code: BugcheckCode::ExeDesync,
                severity: BugcheckSeverity::Critical,
                win_id,
                exe_name: exe_label.to_string(),
                tick,
                mae_0_255: mae_metrics.mae_0_255,
                quadrant_mae: mae_metrics.quadrant_mae,
                changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                input_skew,
                summary: format!(
                    "Menu/dialog lockstep desync on '{}': real {:?} vs native {:?}",
                    exe_label, real_exe.active_menu_or_dialog, native_port.active_menu_or_dialog
                ),
                details: format!(
                    "real_active_menu={:?} native_active_menu={:?}",
                    real_exe.active_menu_or_dialog, native_port.active_menu_or_dialog
                ),
            });
        }

        // 6. Pixel-level RGBA MAE + 4-quadrant MAE mismatch (0xE504).
        if mae_metrics.compared_pixels > 0 {
            let max_quad = mae_metrics
                .quadrant_mae
                .iter()
                .copied()
                .fold(0.0f32, f32::max);
            if mae_metrics.mae_0_255 > self.thresholds.max_mae_0_255
                || max_quad > self.thresholds.max_quadrant_mae
            {
                let severity = if mae_metrics.mae_0_255 >= self.thresholds.critical_mae_0_255
                    || max_quad >= self.thresholds.critical_mae_0_255 * 1.25
                {
                    BugcheckSeverity::Critical
                } else {
                    BugcheckSeverity::Warning
                };
                reports.push(VibeDosBugcheckReport {
                    code: BugcheckCode::ExeVisualMismatch,
                    severity,
                    win_id,
                    exe_name: exe_label.to_string(),
                    tick,
                    mae_0_255: mae_metrics.mae_0_255,
                    quadrant_mae: mae_metrics.quadrant_mae,
                    changed_pixel_ratio: mae_metrics.changed_pixel_ratio,
                    input_skew,
                    summary: format!(
                        "Visual parity mismatch on '{}': MAE {:.2}/255 (max quadrant {:.2}/255)",
                        exe_label, mae_metrics.mae_0_255, max_quad
                    ),
                    details: format!(
                        "mae={:.3} threshold={:.3} q=[{:.2},{:.2},{:.2},{:.2}] changed_ratio={:.4}",
                        mae_metrics.mae_0_255,
                        self.thresholds.max_mae_0_255,
                        mae_metrics.quadrant_mae[0],
                        mae_metrics.quadrant_mae[1],
                        mae_metrics.quadrant_mae[2],
                        mae_metrics.quadrant_mae[3],
                        mae_metrics.changed_pixel_ratio
                    ),
                });
            }
        }

        // Update per-window health and cumulative history.
        let state = self
            .windows
            .entry(win_id)
            .or_insert_with(|| WindowSyncState::new(win_id, exe_label));
        state.exe_name = exe_label.to_string();
        state.total_checks = state.total_checks.saturating_add(1);
        state.last_tick = tick;
        state.last_mae_0_255 = mae_metrics.mae_0_255;
        state.last_real_hash = real_stats.fnv1a_hash;
        state.last_native_hash = native_stats.fnv1a_hash;
        state.last_input_seq = native_port.acked_input_seq;
        state.frozen_streak = next_frozen_streak;

        if reports.is_empty() {
            state.clean_checks = state.clean_checks.saturating_add(1);
            // Recover health gradually on consecutive clean lockstep checks.
            state.health_score = state.health_score.saturating_add(15).min(100);
        } else {
            let total_penalty: u8 = reports
                .iter()
                .map(|r| r.severity.health_penalty())
                .fold(0u8, |acc, p| acc.saturating_add(p));
            state.health_score = state.health_score.saturating_sub(total_penalty);
            state.bugcheck_count = state.bugcheck_count.saturating_add(reports.len() as u64);
            self.total_bugchecks = self.total_bugchecks.saturating_add(reports.len() as u64);

            for r in &reports {
                if self.history.len() >= self.max_history {
                    self.history.remove(0);
                }
                self.history.push(r.clone());
            }
        }

        reports
    }

    /// Serializes aggregate monitor health and recent bugchecks to JSON.
    pub fn summary_json(&self) -> String {
        let mut out = String::with_capacity(512);
        let _ = write!(
            out,
            "{{\"total_bugchecks\":{},\"overall_health_score\":{},\"windows\":[",
            self.total_bugchecks,
            self.overall_health_score()
        );
        for (idx, w) in self.windows.values().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            let _ = write!(out, "{{\"win_id\":{},\"exe_name\":\"", w.win_id);
            push_json_escaped(&mut out, &w.exe_name);
            let _ = write!(
                out,
                "\",\"health_score\":{},\"total_checks\":{},\"clean_checks\":{},\"bugcheck_count\":{},\"last_mae_0_255\":{:.3}}}",
                w.health_score, w.total_checks, w.clean_checks, w.bugcheck_count, w.last_mae_0_255
            );
        }
        out.push_str("]}");
        out
    }
}

/// Renders an authentic Windows-style vibeDOS Bugcheck stop diagnostic overlay
/// (`RGBA32`, `width * height * 4` bytes) containing the exact `0xE50X` stop
/// code, symbolic name, and lockstep mismatch metrics.
pub fn trigger_bugcheck_stop_screen_rgba32(
    report: &VibeDosBugcheckReport,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 {
        return Vec::new();
    }

    let bg: [u8; 4] = match report.severity {
        BugcheckSeverity::FatalBugcheck => [0x00, 0x00, 0xAA, 0xFF],
        BugcheckSeverity::Critical => [0x8B, 0x00, 0x18, 0xFF],
        BugcheckSeverity::Warning => [0x12, 0x34, 0x66, 0xFF],
    };
    let header_bg: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
    let header_fg: [u8; 4] = bg;
    let text_fg: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    let accent_fg: [u8; 4] = [0xFF, 0xE0, 0x66, 0xFF];
    let border_fg: [u8; 4] = [0xD8, 0xD8, 0xE8, 0xFF];

    let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
    for px in buf.chunks_exact_mut(4) {
        px.copy_from_slice(&bg);
    }

    // Outer frame border (2px inset).
    if w > 8 && h > 8 {
        draw_rect_outline(&mut buf, w, h, 4, 4, w - 8, h - 8, border_fg);
    }

    let scale = if w >= 640 && h >= 400 { 2usize } else { 1usize };
    let line_h = 10 * scale;
    let margin_x = (16 * scale).min(w.saturating_sub(8));
    let mut cursor_y = (14 * scale).min(h.saturating_sub(8));

    // Classic centered silver banner ("VIBEDOS LOCKSTEP BUGCHECK").
    let banner = " VIBEDOS LOCKSTEP BUGCHECK ";
    let banner_w = banner.len() * 6 * scale;
    let banner_h = 9 * scale;
    let banner_x = w.saturating_sub(banner_w) / 2;
    fill_rect(&mut buf, w, h, banner_x, cursor_y, banner_w, banner_h, header_bg);
    draw_text_5x7(
        &mut buf,
        w,
        h,
        banner_x + scale,
        cursor_y + scale,
        scale,
        banner,
        header_fg,
    );
    cursor_y += line_h + 6 * scale;

    let stop_line = format!(
        "STOP: 0x{:04X} ({})",
        report.code.as_u32(),
        report.code.symbolic_name()
    );
    draw_text_5x7(&mut buf, w, h, margin_x, cursor_y, scale, &stop_line, accent_fg);
    cursor_y += line_h + 2 * scale;

    let proc_line = format!(
        "EXE: {}  WIN_ID: {}  TICK: {}  SEV: {}",
        report.exe_name,
        report.win_id,
        report.tick,
        report.severity.as_str()
    );
    draw_text_5x7(&mut buf, w, h, margin_x, cursor_y, scale, &proc_line, text_fg);
    cursor_y += line_h;

    let metric_line = format!(
        "MAE: {:.2}/255  CHANGED: {:.1}%  INPUT_SKEW: {}",
        report.mae_0_255,
        report.changed_pixel_ratio * 100.0,
        report.input_skew
    );
    draw_text_5x7(&mut buf, w, h, margin_x, cursor_y, scale, &metric_line, text_fg);
    cursor_y += line_h;

    let quad_line = format!(
        "QUADRANTS: TL={:.1} TR={:.1} BL={:.1} BR={:.1}",
        report.quadrant_mae[0],
        report.quadrant_mae[1],
        report.quadrant_mae[2],
        report.quadrant_mae[3]
    );
    draw_text_5x7(&mut buf, w, h, margin_x, cursor_y, scale, &quad_line, text_fg);
    cursor_y += line_h + 4 * scale;

    draw_text_5x7(
        &mut buf,
        w,
        h,
        margin_x,
        cursor_y,
        scale,
        &report.summary,
        text_fg,
    );
    cursor_y += line_h + 2 * scale;

    draw_text_5x7(
        &mut buf,
        w,
        h,
        margin_x,
        cursor_y,
        scale,
        &report.details,
        border_fg,
    );

    // Visual MAE gauge bar near the bottom.
    let bar_h = 8 * scale;
    if h > cursor_y + bar_h + 20 * scale && w > margin_x * 2 + 16 {
        let bar_y = h - bar_h - 14 * scale;
        let bar_w = w - margin_x * 2;
        draw_rect_outline(&mut buf, w, h, margin_x, bar_y, bar_w, bar_h, border_fg);
        let fill_ratio = (report.mae_0_255 / 255.0).clamp(0.0, 1.0);
        let fill_w = ((bar_w.saturating_sub(2)) as f32 * fill_ratio) as usize;
        if fill_w > 0 {
            fill_rect(
                &mut buf,
                w,
                h,
                margin_x + 1,
                bar_y + 1,
                fill_w,
                bar_h.saturating_sub(2),
                accent_fg,
            );
        }
    }

    buf
}

fn eq_ignore_ascii_trimmed(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

fn push_json_escaped(out: &mut String, s: &str) {
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04X}", c as u32);
            }
            c => out.push(c),
        }
    }
}

fn put_px(buf: &mut [u8], w: usize, h: usize, x: usize, y: usize, color: [u8; 4]) {
    if x < w && y < h {
        let off = (y * w + x) * 4;
        buf[off..off + 4].copy_from_slice(&color);
    }
}

fn fill_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: usize,
    y0: usize,
    rw: usize,
    rh: usize,
    color: [u8; 4],
) {
    let x_end = x0.saturating_add(rw).min(w);
    let y_end = y0.saturating_add(rh).min(h);
    for y in y0..y_end {
        for x in x0..x_end {
            put_px(buf, w, h, x, y, color);
        }
    }
}

fn draw_rect_outline(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: usize,
    y0: usize,
    rw: usize,
    rh: usize,
    color: [u8; 4],
) {
    if rw == 0 || rh == 0 {
        return;
    }
    fill_rect(buf, w, h, x0, y0, rw, 1, color);
    fill_rect(buf, w, h, x0, y0 + rh - 1, rw, 1, color);
    fill_rect(buf, w, h, x0, y0, 1, rh, color);
    fill_rect(buf, w, h, x0 + rw - 1, y0, 1, rh, color);
}

fn draw_text_5x7(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: usize,
    y0: usize,
    scale: usize,
    text: &str,
    color: [u8; 4],
) {
    let mut cx = x0;
    let advance = 6 * scale;
    for ch in text.chars() {
        if cx + 5 * scale >= w {
            break;
        }
        let glyph = glyph_5x7(ch.to_ascii_uppercase());
        for (row, &bits) in glyph.iter().enumerate() {
            for col in 0..5 {
                if (bits & (1 << (4 - col))) != 0 {
                    fill_rect(
                        buf,
                        w,
                        h,
                        cx + col * scale,
                        y0 + row * scale,
                        scale,
                        scale,
                        color,
                    );
                }
            }
        }
        cx += advance;
    }
}

fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E],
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
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x04],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '\'' => [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        ' ' => [0x00; 7],
        _ => [0x0E, 0x11, 0x02, 0x04, 0x04, 0x00, 0x04],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_patterned_frame(w: u32, h: u32, seed: u8) -> Vec<u8> {
        let mut rgba = vec![0u8; (w as usize) * (h as usize) * 4];
        for y in 0..h {
            for x in 0..w {
                let off = ((y * w + x) * 4) as usize;
                let stripe = ((x / 4 + y / 4) % 2) as u8;
                rgba[off] = if stripe == 0 { 240 } else { 32u8.wrapping_add(seed) };
                rgba[off + 1] = if stripe == 0 { 240 } else { 64u8.wrapping_add(seed) };
                rgba[off + 2] = if stripe == 0 { 245 } else { 140u8.wrapping_add(seed) };
                rgba[off + 3] = 255;
            }
        }
        rgba
    }

    fn make_solid_frame(w: u32, h: u32, color: [u8; 4]) -> Vec<u8> {
        let mut rgba = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in rgba.chunks_exact_mut(4) {
            px.copy_from_slice(&color);
        }
        rgba
    }

    fn snap<'a>(
        exe_name: &'a str,
        title: &'a str,
        w: u32,
        h: u32,
        rgba: &'a [u8],
        tick: u64,
        seq: u64,
        alive: bool,
        menu: Option<&'a str>,
    ) -> SyncSnapshot<'a> {
        SyncSnapshot {
            exe_name,
            title,
            width: w,
            height: h,
            rgba,
            tick,
            acked_input_seq: seq,
            alive,
            active_menu_or_dialog: menu,
        }
    }

    #[test]
    fn clean_synced_frames_emit_zero_bugchecks_and_score_100() {
        let mut mon = ExeSyncBugcheckMonitor::default();
        let frame = make_patterned_frame(64, 48, 0);
        let real = snap("notepad.exe", "Untitled - Notepad", 64, 48, &frame, 10, 5, true, None);
        let native = snap("notepad.exe", "Untitled - Notepad", 64, 48, &frame, 10, 5, true, None);

        let reports = mon.check_lockstep(1, &real, &native);
        assert!(reports.is_empty(), "expected 0 bugchecks, got {:?}", reports);
        assert_eq!(mon.window_health_score(1), 100);
        assert_eq!(mon.overall_health_score(), 100);
        assert_eq!(mon.total_bugchecks(), 0);
    }

    #[test]
    fn detects_all_seven_bugcheck_codes() {
        let frame_a = make_patterned_frame(64, 48, 0);
        let frame_b = make_patterned_frame(64, 48, 120);
        let blank_transparent = make_solid_frame(64, 48, [0, 0, 0, 0]);
        let uniform_white = make_solid_frame(64, 48, [255, 255, 255, 255]);

        // 0xE501 ExeDesync (active menu/dialog mismatch)
        {
            let mut mon = ExeSyncBugcheckMonitor::default();
            let real = snap("notepad.exe", "Untitled - Notepad", 64, 48, &frame_a, 1, 1, true, None);
            let native = snap(
                "notepad.exe",
                "Untitled - Notepad",
                64,
                48,
                &frame_a,
                1,
                1,
                true,
                Some("File"),
            );
            let reports = mon.check_lockstep(10, &real, &native);
            assert!(reports.iter().any(|r| r.code == BugcheckCode::ExeDesync));
            assert!(mon.window_health_score(10) < 100);
        }

        // 0xE502 ExeBlankOrFrozenFrame (transparent & single-color)
        for bad_frame in [&blank_transparent, &uniform_white] {
            let mut mon = ExeSyncBugcheckMonitor::default();
            let real = snap("mspaint.exe", "untitled - Paint", 64, 48, bad_frame, 2, 1, true, None);
            let native = snap("mspaint.exe", "untitled - Paint", 64, 48, &frame_a, 2, 1, true, None);
            let reports = mon.check_lockstep(11, &real, &native);
            let hit = reports
                .iter()
                .find(|r| r.code == BugcheckCode::ExeBlankOrFrozenFrame)
                .expect("expected 0xE502");
            assert_eq!(hit.severity, BugcheckSeverity::FatalBugcheck);
        }

        // 0xE503 ExeGeometryDrift (|w1-w2| > 2)
        {
            let mut mon = ExeSyncBugcheckMonitor::default();
            let small = make_patterned_frame(50, 48, 0);
            let real = snap("calc.exe", "Calculator", 50, 48, &small, 3, 1, true, None);
            let native = snap("calc.exe", "Calculator", 64, 48, &frame_a, 3, 1, true, None);
            let reports = mon.check_lockstep(12, &real, &native);
            let hit = reports
                .iter()
                .find(|r| r.code == BugcheckCode::ExeGeometryDrift)
                .expect("expected 0xE503");
            assert_eq!(hit.severity, BugcheckSeverity::Critical);
        }

        // 0xE504 ExeVisualMismatch (RGBA MAE + quadrant MAE)
        {
            let mut mon = ExeSyncBugcheckMonitor::default();
            let real = snap("taskmgr.exe", "Windows Task Manager", 64, 48, &frame_b, 4, 1, true, None);
            let native = snap("taskmgr.exe", "Windows Task Manager", 64, 48, &frame_a, 4, 1, true, None);
            let reports = mon.check_lockstep(13, &real, &native);
            let hit = reports
                .iter()
                .find(|r| r.code == BugcheckCode::ExeVisualMismatch)
                .expect("expected 0xE504");
            assert!(hit.mae_0_255 > 12.0);
            assert!(hit.changed_pixel_ratio > 0.25);
        }

        // 0xE505 ExeInputStall
        {
            let mut mon = ExeSyncBugcheckMonitor::default();
            let real = snap("cmd.exe", "Command Prompt", 64, 48, &frame_a, 5, 1, true, None);
            let native = snap("cmd.exe", "Command Prompt", 64, 48, &frame_a, 5, 9, true, None);
            let reports = mon.check_lockstep(14, &real, &native);
            let hit = reports
                .iter()
                .find(|r| r.code == BugcheckCode::ExeInputStall)
                .expect("expected 0xE505");
            assert_eq!(hit.severity, BugcheckSeverity::Critical);
            assert_eq!(hit.input_skew, 8);
        }

        // 0xE506 ExeTitleOrProcessDrift
        {
            let mut mon = ExeSyncBugcheckMonitor::default();
            let real = snap("wordpad.exe", "Document - WordPad", 64, 48, &frame_a, 6, 1, true, None);
            let native = snap("wordpad.exe", "Untitled - WordPad", 64, 48, &frame_a, 6, 1, true, None);
            let reports = mon.check_lockstep(15, &real, &native);
            let hit = reports
                .iter()
                .find(|r| r.code == BugcheckCode::ExeTitleOrProcessDrift)
                .expect("expected 0xE506");
            assert_eq!(hit.severity, BugcheckSeverity::Warning);
        }

        // 0xE507 ExeCrashWhileNativeAlive
        {
            let mut mon = ExeSyncBugcheckMonitor::default();
            let real = snap("regedit.exe", "Registry Editor", 64, 48, &frame_a, 7, 1, false, None);
            let native = snap("regedit.exe", "Registry Editor", 64, 48, &frame_a, 7, 1, true, None);
            let reports = mon.check_lockstep(16, &real, &native);
            let hit = reports
                .iter()
                .find(|r| r.code == BugcheckCode::ExeCrashWhileNativeAlive)
                .expect("expected 0xE507");
            assert_eq!(hit.severity, BugcheckSeverity::FatalBugcheck);
        }
    }

    #[test]
    fn multi_iteration_lockstep_detects_frozen_frame_and_recovers_on_resync() {
        let mut mon = ExeSyncBugcheckMonitor::default();
        let frozen_real = make_patterned_frame(64, 48, 0);

        // Tick 1: synced baseline
        let n1 = make_patterned_frame(64, 48, 0);
        assert!(mon
            .check_lockstep(
                20,
                &snap("explorer.exe", "My Computer", 64, 48, &frozen_real, 1, 1, true, None),
                &snap("explorer.exe", "My Computer", 64, 48, &n1, 1, 1, true, None),
            )
            .is_empty());

        // Ticks 2..=4: native advances subtly each tick on input while real stays identical
        let mut saw_frozen = false;
        for step in 1u64..=3 {
            let n_next = make_patterned_frame(64, 48, (step * 3) as u8);
            let reports = mon.check_lockstep(
                20,
                &snap("explorer.exe", "My Computer", 64, 48, &frozen_real, 1 + step, 1 + step, true, None),
                &snap("explorer.exe", "My Computer", 64, 48, &n_next, 1 + step, 1 + step, true, None),
            );
            if reports
                .iter()
                .any(|r| r.code == BugcheckCode::ExeBlankOrFrozenFrame)
            {
                saw_frozen = true;
            }
        }
        assert!(saw_frozen, "expected frozen frame bugcheck after 3 ticks");
        let degraded = mon.window_health_score(20);
        assert!(degraded < 100);

        // Resync over several clean iterations restores health back to 100.
        for step in 5u64..=12 {
            let synced = make_patterned_frame(64, 48, (step * 5) as u8);
            let reports = mon.check_lockstep(
                20,
                &snap("explorer.exe", "My Computer", 64, 48, &synced, step, step, true, None),
                &snap("explorer.exe", "My Computer", 64, 48, &synced, step, step, true, None),
            );
            assert!(reports.is_empty());
        }
        assert_eq!(mon.window_health_score(20), 100);
    }

    #[test]
    fn report_json_and_stop_screen_rendering_are_valid() {
        let report = VibeDosBugcheckReport {
            code: BugcheckCode::ExeVisualMismatch,
            severity: BugcheckSeverity::FatalBugcheck,
            win_id: 42,
            exe_name: "notepad.exe".to_string(),
            tick: 128,
            mae_0_255: 48.25,
            quadrant_mae: [12.0, 64.5, 50.0, 66.5],
            changed_pixel_ratio: 0.72,
            input_skew: 3,
            summary: "Visual parity mismatch on \"notepad.exe\"".to_string(),
            details: "mae=48.250 threshold=12.000".to_string(),
        };

        let json = report.to_json();
        assert!(json.contains("\"code_hex\":\"0xE504\""));
        assert!(json.contains("\"code_name\":\"EXE_VISUAL_MISMATCH\""));
        assert!(json.contains("\"severity\":\"FatalBugcheck\""));
        assert!(json.contains("\\\"notepad.exe\\\""));

        let rgba = trigger_bugcheck_stop_screen_rgba32(&report, 640, 400);
        assert_eq!(rgba.len(), 640 * 400 * 4);
        // Verify BSOD blue background is present and white/yellow text pixels were drawn.
        let mut blue_px = 0usize;
        let mut bright_text_px = 0usize;
        for px in rgba.chunks_exact(4) {
            assert_eq!(px[3], 255);
            if px[0] == 0x00 && px[1] == 0x00 && px[2] == 0xAA {
                blue_px += 1;
            }
            if px[0] >= 0xC0 && px[1] >= 0xC0 {
                bright_text_px += 1;
            }
        }
        assert!(blue_px > 100_000, "expected BSOD royal blue background");
        assert!(bright_text_px > 2_000, "expected rendered diagnostic banner and text");
    }
}
