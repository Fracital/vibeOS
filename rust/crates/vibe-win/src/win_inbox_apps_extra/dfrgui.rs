//! `dfrgui.exe`: Disk Defragmenter and Optimize Drives.
//!
//! Models drive analysis, fragmentation percentage calculation, HDD multi-pass
//! defragmentation versus SSD TRIM optimization, scheduled optimization,
//! interactive mouse/keyboard input, and RGBA32 rendering through
//! `crate::ported::text_render`.

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in Optimize Drives.
pub const DFRGUI_OWNER_NAME: &str = "Darcy Reed";
pub const DFRGUI_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const DFRGUI_USER_PROFILE: &str = r"C:\Users\user";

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

impl OptimizeFrequency {
    pub fn display_name(self) -> &'static str {
        match self {
            OptimizeFrequency::Daily => "Daily",
            OptimizeFrequency::Weekly => "Weekly",
            OptimizeFrequency::Monthly => "Monthly",
        }
    }

    pub fn next(self) -> Self {
        match self {
            OptimizeFrequency::Daily => OptimizeFrequency::Weekly,
            OptimizeFrequency::Weekly => OptimizeFrequency::Monthly,
            OptimizeFrequency::Monthly => OptimizeFrequency::Daily,
        }
    }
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
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub selected_drive_index: usize,
    pub last_analysis: Option<DriveAnalysisResult>,
    pub last_optimize: Option<DriveOptimizeResult>,
    pub status_message: String,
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
            owner_name: DFRGUI_OWNER_NAME.to_string(),
            owner_email: DFRGUI_OWNER_EMAIL.to_string(),
            user_profile: DFRGUI_USER_PROFILE.to_string(),
            selected_drive_index: 0,
            last_analysis: None,
            last_optimize: None,
            status_message: "Select a drive to analyze or optimize.".to_string(),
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
        self.status_message = if enabled {
            format!("Scheduled optimization: {}", frequency.display_name())
        } else {
            "Scheduled optimization turned off".to_string()
        };
    }

    /// Returns the letter of the currently selected drive, if any.
    pub fn selected_drive_letter(&self) -> Option<char> {
        self.drives.get(self.selected_drive_index).map(|d| d.letter)
    }

    /// Analyzes the currently selected drive.
    pub fn analyze_selected(&mut self) -> Option<DriveAnalysisResult> {
        let letter = self.selected_drive_letter()?;
        let res = self.analyze_drive(letter)?;
        self.status_message = format!(
            "Analyzed ({}:): {}% fragmented",
            res.letter, res.fragmentation_percent
        );
        self.last_analysis = Some(res.clone());
        Some(res)
    }

    /// Optimizes the currently selected drive.
    pub fn optimize_selected(&mut self) -> Option<DriveOptimizeResult> {
        let letter = self.selected_drive_letter()?;
        let res = self.optimize_drive(letter)?;
        self.status_message = format!(
            "Optimized ({}:) via {} ({}% -> {}%)",
            res.letter, res.operation, res.before_frag_pct, res.after_frag_pct
        );
        self.last_optimize = Some(res.clone());
        Some(res)
    }

    /// Handles a mouse click at `(x, y)` inside a `width x height` viewport.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(440) as i32;
        let h = height.max(320) as i32;

        // Drive list rows start at y = 100, row height = 28
        let list_x = 16;
        let list_w = w - 32;
        let row_y0 = 100;
        let row_h = 28;
        if (list_x..list_x + list_w).contains(&x) && y >= row_y0 {
            let idx = ((y - row_y0) / row_h) as usize;
            if idx < self.drives.len() {
                self.selected_drive_index = idx;
                let drv = &self.drives[idx];
                self.status_message = format!(
                    "Selected {} ({}:) - {}",
                    drv.label, drv.letter, drv.last_status
                );
                return true;
            }
        }

        // Action buttons row (Analyze / Optimize) at y = 196..222
        let act_y = 196;
        if (act_y..act_y + 26).contains(&y) {
            let analyze_x = w - 210;
            let opt_x = w - 110;
            if (analyze_x..analyze_x + 92).contains(&x) {
                return self.analyze_selected().is_some();
            }
            if (opt_x..opt_x + 94).contains(&x) {
                return self.optimize_selected().is_some();
            }
        }

        // Scheduled optimization group box controls
        let sched_y = (h - 94).max(232);
        if (sched_y + 26..sched_y + 52).contains(&y) {
            // Checkbox toggle on left
            if (26..210).contains(&x) {
                let next_enabled = !self.schedule.enabled;
                self.set_schedule(next_enabled, self.schedule.frequency);
                return true;
            }
            // Frequency button on right
            let freq_x = w - 150;
            if (freq_x..freq_x + 124).contains(&x) {
                let next_freq = self.schedule.frequency.next();
                self.set_schedule(self.schedule.enabled, next_freq);
                return true;
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            // VK_UP
            0x26 => {
                if !self.drives.is_empty() && self.selected_drive_index > 0 {
                    self.selected_drive_index -= 1;
                    true
                } else {
                    false
                }
            }
            // VK_DOWN
            0x28 => {
                if self.selected_drive_index + 1 < self.drives.len() {
                    self.selected_drive_index += 1;
                    true
                } else {
                    false
                }
            }
            // 'A': analyze selected drive
            0x41 => self.analyze_selected().is_some(),
            // 'O' or VK_RETURN: optimize selected drive
            0x4F | 0x0D => self.optimize_selected().is_some(),
            // VK_SPACE: toggle scheduled optimization
            0x20 => {
                let next_enabled = !self.schedule.enabled;
                self.set_schedule(next_enabled, self.schedule.frequency);
                true
            }
            // VK_TAB: cycle optimization frequency
            0x09 => {
                let next_freq = self.schedule.frequency.next();
                self.set_schedule(self.schedule.enabled, next_freq);
                true
            }
            _ => false,
        }
    }

    /// Renders Optimize Drives (`dfrgui.exe`) to RGBA32 using host TrueType text rendering.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(440) as usize;
        let h = height.max(320) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xB4, 0xB4, 0xB4, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x55, 0x55, 0x55, 0xFF];
        let accent = [0x00, 0x67, 0xC0, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Header
        draw_text_rgba32(
            &mut buf,
            w,
            16,
            12,
            "Optimize Drives",
            fg,
            TextStyle::bold(14.0),
            wi - 16,
        );
        let subtitle = format!(
            "Signed in: {} ({}) | Profile: {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            16,
            34,
            &subtitle,
            muted,
            TextStyle::regular(10.5),
            wi - 16,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            16,
            54,
            "Status:",
            fg,
            TextStyle::bold(11.0),
            wi - 16,
        );

        // Drive list container
        let list_x = 16;
        let list_y = 74;
        let list_w = wi - 32;
        let list_h = 114;
        fill_rect(&mut buf, w, list_x, list_y, list_w, list_h, surface);
        stroke_rect(&mut buf, w, list_x, list_y, list_w, list_h, border);

        // Column header row
        fill_rect(&mut buf, w, list_x + 1, list_y + 1, list_w - 2, 24, [0xEC, 0xEC, 0xEC, 0xFF]);
        let col_drive = list_x + 8;
        let col_media = list_x + 126;
        let col_status = list_x + 256;
        draw_text_rgba32(&mut buf, w, col_drive, list_y + 6, "Drive", fg, TextStyle::bold(10.5), col_media - 4);
        draw_text_rgba32(&mut buf, w, col_media, list_y + 6, "Media type", fg, TextStyle::bold(10.5), col_status - 4);
        draw_text_rgba32(&mut buf, w, col_status, list_y + 6, "Current status", fg, TextStyle::bold(10.5), list_x + list_w - 6);

        // Drive rows
        for (i, drv) in self.drives.iter().enumerate() {
            let ry = 100 + (i as i32) * 28;
            if ry + 26 > list_y + list_h {
                break;
            }
            if i == self.selected_drive_index {
                fill_rect(&mut buf, w, list_x + 1, ry, list_w - 2, 26, [0xD6, 0xEA, 0xFA, 0xFF]);
            }
            let drv_name = format!("{} ({}:)", drv.label, drv.letter);
            draw_text_rgba32(
                &mut buf,
                w,
                col_drive,
                ry + 6,
                &drv_name,
                fg,
                TextStyle::regular(11.0),
                col_media - 4,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                col_media,
                ry + 6,
                drv.media_type.display_name(),
                muted,
                TextStyle::regular(10.5),
                col_status - 4,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                col_status,
                ry + 6,
                &drv.last_status,
                fg,
                TextStyle::regular(10.5),
                list_x + list_w - 6,
            );
        }

        // Action buttons
        let act_y = 196;
        draw_button(&mut buf, w, wi - 210, act_y, 92, 26, "Analyze", fg);
        draw_button(&mut buf, w, wi - 110, act_y, 94, 26, "Optimize", fg);

        // Scheduled optimization group
        let sched_y = (hi - 94).max(232);
        fill_rect(&mut buf, w, 16, sched_y, wi - 32, 66, surface);
        stroke_rect(&mut buf, w, 16, sched_y, wi - 32, 66, border);
        draw_text_rgba32(
            &mut buf,
            w,
            24,
            sched_y + 6,
            "Scheduled optimization",
            fg,
            TextStyle::bold(11.0),
            wi - 24,
        );

        // Checkbox
        let cb_x = 26;
        let cb_y = sched_y + 32;
        fill_rect(&mut buf, w, cb_x, cb_y, 13, 13, surface);
        stroke_rect(&mut buf, w, cb_x, cb_y, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
        if self.schedule.enabled {
            fill_rect(&mut buf, w, cb_x + 3, cb_y + 3, 7, 7, accent);
        }
        let sched_label = if self.schedule.enabled {
            "On (Recommended)"
        } else {
            "Off"
        };
        draw_text_rgba32(
            &mut buf,
            w,
            cb_x + 20,
            cb_y,
            sched_label,
            fg,
            TextStyle::regular(11.0),
            wi - 160,
        );

        let freq_label = format!("Frequency: {}", self.schedule.frequency.display_name());
        draw_button(&mut buf, w, wi - 150, sched_y + 26, 124, 26, &freq_label, fg);

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 18, wi, 18, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 15,
            &self.status_message,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(11.0));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(buf, stride_px, tx, y + 6, label, fg, TextStyle::regular(11.0), x + w - 4);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dfrgui_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = DfrgUiApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 520u32;
        let h = 340u32;
        let fb_initial = app.render_rgba32(w, h);

        // Select second drive (D:) via mouse click
        assert!(app.handle_mouse_click(60, 134, w, h));
        assert_eq!(app.selected_drive_index, 1);
        let fb_select_d = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_select_d);

        // Click Optimize button -> defragments D: to 0%
        assert!(app.handle_mouse_click((w as i32) - 60, 206, w, h));
        assert_eq!(app.drives[1].fragmentation_percent(), 0);
        let fb_optimized = app.render_rgba32(w, h);
        assert_ne!(fb_select_d, fb_optimized);

        // Keyboard space toggles schedule off and tab cycles frequency
        assert!(app.schedule.enabled);
        assert!(app.handle_keydown(0x20));
        assert!(!app.schedule.enabled);
        let fb_sched_off = app.render_rgba32(w, h);
        assert_ne!(fb_optimized, fb_sched_off);

        let freq_before = app.schedule.frequency;
        assert!(app.handle_keydown(0x09));
        assert_ne!(app.schedule.frequency, freq_before);
        let fb_freq_next = app.render_rgba32(w, h);
        assert_ne!(fb_sched_off, fb_freq_next);

        // Verify host TrueType text renderer draw & measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
