//! `cleanmgr.exe`: Windows Disk Cleanup.
//!
//! Scans cleanup categories (Temporary Files, Recycle Bin, Thumbnails,
//! Windows Update Cache, Logs), calculates reclaimable bytes, and executes
//! cleanup while respecting locked files. Includes interactive mouse/keyboard
//! handling and an RGBA32 renderer routed through `crate::ported::text_render`.

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in Disk Cleanup.
pub const CLEANMGR_OWNER_NAME: &str = "Darcy Reed";
pub const CLEANMGR_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const CLEANMGR_USER_PROFILE: &str = r"C:\Users\user";

/// Active tab in `cleanmgr.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CleanMgrTab {
    DiskCleanup,
    MoreOptions,
}

/// Standard Disk Cleanup categories.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum CleanupCategoryId {
    TemporaryFiles,
    RecycleBin,
    Thumbnails,
    WindowsUpdateCache,
    SystemLogs,
    TemporaryInternetFiles,
}

impl CleanupCategoryId {
    pub fn display_name(self) -> &'static str {
        match self {
            CleanupCategoryId::TemporaryFiles => "Temporary files",
            CleanupCategoryId::RecycleBin => "Recycle Bin",
            CleanupCategoryId::Thumbnails => "Thumbnails",
            CleanupCategoryId::WindowsUpdateCache => "Windows Update Cleanup",
            CleanupCategoryId::SystemLogs => "Windows error reporting and log files",
            CleanupCategoryId::TemporaryInternetFiles => "Temporary Internet Files",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            CleanupCategoryId::TemporaryFiles => {
                "Programs sometimes store temporary information in a TEMP folder."
            }
            CleanupCategoryId::RecycleBin => {
                "The Recycle Bin contains files you have deleted from your computer."
            }
            CleanupCategoryId::Thumbnails => {
                "Windows keeps a copy of all your picture, video, and document thumbnails."
            }
            CleanupCategoryId::WindowsUpdateCache => {
                "Windows keeps copies of installed updates even after newer versions are installed."
            }
            CleanupCategoryId::SystemLogs => {
                "Files used for error reporting and system servicing diagnostics."
            }
            CleanupCategoryId::TemporaryInternetFiles => {
                "The Temporary Internet Files folder contains web pages stored on your hard disk."
            }
        }
    }
}

/// An individual candidate file discovered during scan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupItem {
    pub path: String,
    pub size_bytes: u64,
    pub locked: bool,
}

/// Scanned state of a cleanup category.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupCategory {
    pub id: CleanupCategoryId,
    pub selected: bool,
    pub requires_elevation: bool,
    pub items: Vec<CleanupItem>,
}

impl CleanupCategory {
    pub fn total_bytes(&self) -> u64 {
        self.items.iter().map(|i| i.size_bytes).sum()
    }

    pub fn reclaimable_bytes(&self) -> u64 {
        self.items
            .iter()
            .filter(|i| !i.locked)
            .map(|i| i.size_bytes)
            .sum()
    }
}

/// Result summary returned after running Disk Cleanup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupReport {
    pub drive_letter: char,
    pub bytes_reclaimed: u64,
    pub files_deleted: usize,
    pub files_skipped_locked: usize,
}

/// `cleanmgr.exe` state.
#[derive(Debug, Clone)]
pub struct CleanMgrApp {
    pub drive_letter: char,
    pub elevated: bool,
    pub categories: Vec<CleanupCategory>,
    pub scanned: bool,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub active_tab: CleanMgrTab,
    pub selected_index: usize,
    pub last_report: Option<CleanupReport>,
    pub status_message: String,
}

impl Default for CleanMgrApp {
    fn default() -> Self {
        Self::new('C')
    }
}

impl CleanMgrApp {
    pub fn new(drive_letter: char) -> Self {
        let drive = drive_letter.to_ascii_uppercase();
        Self {
            drive_letter: drive,
            elevated: false,
            categories: Vec::new(),
            scanned: false,
            owner_name: CLEANMGR_OWNER_NAME.to_string(),
            owner_email: CLEANMGR_OWNER_EMAIL.to_string(),
            user_profile: CLEANMGR_USER_PROFILE.to_string(),
            active_tab: CleanMgrTab::DiskCleanup,
            selected_index: 0,
            last_report: None,
            status_message: format!("Ready to scan drive ({}:)", drive),
        }
    }

    /// Scans the target drive and populates cleanup categories.
    pub fn scan_drive(&mut self) {
        let d = self.drive_letter;
        self.categories = vec![
            CleanupCategory {
                id: CleanupCategoryId::TemporaryFiles,
                selected: true,
                requires_elevation: false,
                items: vec![
                    CleanupItem {
                        path: format!("{}:\\Windows\\Temp\\cab_4102_1.tmp", d),
                        size_bytes: 18_432_000,
                        locked: false,
                    },
                    CleanupItem {
                        path: format!("{}:\\Users\\user\\AppData\\Local\\Temp\\active.lock", d),
                        size_bytes: 4_096,
                        locked: true,
                    },
                ],
            },
            CleanupCategory {
                id: CleanupCategoryId::RecycleBin,
                selected: true,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!("{}:\\$Recycle.Bin\\old_installer.iso", d),
                    size_bytes: 420_000_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::Thumbnails,
                selected: true,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!(
                        "{}:\\Users\\user\\AppData\\Local\\Microsoft\\Windows\\Explorer\\thumbcache_256.db",
                        d
                    ),
                    size_bytes: 24_576_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::WindowsUpdateCache,
                selected: self.elevated,
                requires_elevation: true,
                items: vec![CleanupItem {
                    path: format!(
                        "{}:\\Windows\\SoftwareDistribution\\Download\\kb5034441.cab",
                        d
                    ),
                    size_bytes: 1_250_000_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::SystemLogs,
                selected: false,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!("{}:\\Windows\\Logs\\CBS\\CBS.persist.log", d),
                    size_bytes: 64_000_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::TemporaryInternetFiles,
                selected: true,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!(
                        "{}:\\Users\\user\\AppData\\Local\\Microsoft\\Windows\\INetCache\\bundle.js",
                        d
                    ),
                    size_bytes: 12_800_000,
                    locked: false,
                }],
            },
        ];
        self.scanned = true;
        if self.selected_index >= self.categories.len() {
            self.selected_index = 0;
        }
        self.status_message = format!(
            "Scanned ({}:) for {}: {} reclaimable",
            d,
            self.owner_name,
            format_bytes_short(self.selected_reclaimable_bytes())
        );
    }

    /// Toggles selection for a specific category.
    pub fn set_category_selected(&mut self, id: CleanupCategoryId, selected: bool) -> bool {
        if let Some(cat) = self.categories.iter_mut().find(|c| c.id == id) {
            if cat.requires_elevation && !self.elevated && selected {
                return false;
            }
            cat.selected = selected;
            true
        } else {
            false
        }
    }

    /// Calculates total bytes that will be reclaimed across currently selected categories.
    pub fn selected_reclaimable_bytes(&self) -> u64 {
        self.categories
            .iter()
            .filter(|c| c.selected && (!c.requires_elevation || self.elevated))
            .map(|c| c.reclaimable_bytes())
            .sum()
    }

    /// Executes cleanup on all selected categories, removing unlocked items.
    pub fn execute_cleanup(&mut self) -> CleanupReport {
        let mut bytes_reclaimed = 0u64;
        let mut files_deleted = 0usize;
        let mut files_skipped_locked = 0usize;

        for cat in &mut self.categories {
            if !cat.selected || (cat.requires_elevation && !self.elevated) {
                continue;
            }
            let mut remaining = Vec::new();
            for item in cat.items.drain(..) {
                if item.locked {
                    files_skipped_locked += 1;
                    remaining.push(item);
                } else {
                    bytes_reclaimed += item.size_bytes;
                    files_deleted += 1;
                }
            }
            cat.items = remaining;
        }

        let report = CleanupReport {
            drive_letter: self.drive_letter,
            bytes_reclaimed,
            files_deleted,
            files_skipped_locked,
        };
        self.status_message = format!(
            "Cleaned ({}:): {} freed, {} files deleted, {} locked skipped",
            report.drive_letter,
            format_bytes_short(report.bytes_reclaimed),
            report.files_deleted,
            report.files_skipped_locked
        );
        self.last_report = Some(report.clone());
        report
    }

    /// Elevates Disk Cleanup to include system files and rescans the drive.
    pub fn elevate_and_rescan(&mut self) {
        self.elevated = true;
        self.scan_drive();
        self.status_message = format!(
            "Elevated system scan on ({}:) for {} complete",
            self.drive_letter, self.owner_name
        );
    }

    /// Handles a mouse click at `(x, y)` inside a viewport of `width x height`.
    /// Returns `true` when state changed.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(360) as i32;
        let h = height.max(340) as i32;

        // Tab strip: y in [10, 34)
        if (10..34).contains(&y) {
            if (12..122).contains(&x) && self.active_tab != CleanMgrTab::DiskCleanup {
                self.active_tab = CleanMgrTab::DiskCleanup;
                return true;
            }
            if (124..234).contains(&x) && self.active_tab != CleanMgrTab::MoreOptions {
                self.active_tab = CleanMgrTab::MoreOptions;
                return true;
            }
        }

        // Bottom button bar
        let btn_y = h - 46;
        let btn_h = 26;
        if (btn_y..btn_y + btn_h).contains(&y) {
            // Left button: Clean up system files
            if (14..174).contains(&x) {
                self.elevate_and_rescan();
                return true;
            }
            // Middle-right button: Rescan
            let rescan_x = w - 186;
            if (rescan_x..rescan_x + 80).contains(&x) {
                self.scan_drive();
                return true;
            }
            // Far-right button: OK (Run Cleanup)
            let ok_x = w - 96;
            if (ok_x..ok_x + 82).contains(&x) {
                if !self.scanned {
                    self.scan_drive();
                }
                self.execute_cleanup();
                return true;
            }
        }

        match self.active_tab {
            CleanMgrTab::DiskCleanup => {
                // Category list area: y in [104, 104 + rows * 24)
                let list_x = 18;
                let list_w = w - 36;
                let list_y = 104;
                let row_h = 24;
                if (list_x..list_x + list_w).contains(&x) && y >= list_y {
                    let idx = ((y - list_y) / row_h) as usize;
                    if idx < self.categories.len() {
                        self.selected_index = idx;
                        let cat_id = self.categories[idx].id;
                        let cur_sel = self.categories[idx].selected;
                        // Clicking checkbox area (left 30px) or double-action toggles selection
                        if x < list_x + 30 {
                            if !self.set_category_selected(cat_id, !cur_sel) {
                                self.status_message = format!(
                                    "{} requires administrator elevation",
                                    cat_id.display_name()
                                );
                            } else {
                                self.status_message = format!(
                                    "{}: {} selected",
                                    cat_id.display_name(),
                                    format_bytes_short(self.selected_reclaimable_bytes())
                                );
                            }
                        }
                        return true;
                    }
                }
                false
            }
            CleanMgrTab::MoreOptions => {
                // Two "Clean up..." buttons in More Options tab
                let btn_x = w - 124;
                if (btn_x..btn_x + 96).contains(&x) && (122..148).contains(&y) {
                    self.status_message =
                        "Opened Programs and Features cleanup helper".to_string();
                    return true;
                }
                if (btn_x..btn_x + 96).contains(&x) && (204..230).contains(&y) {
                    self.status_message =
                        "Removed older System Restore points and Shadow Copies".to_string();
                    return true;
                }
                false
            }
        }
    }

    /// Handles a Win32 virtual key press (`VK_*`). Returns `true` when state changed.
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            // VK_TAB: switch between Disk Cleanup and More Options tabs
            0x09 => {
                self.active_tab = match self.active_tab {
                    CleanMgrTab::DiskCleanup => CleanMgrTab::MoreOptions,
                    CleanMgrTab::MoreOptions => CleanMgrTab::DiskCleanup,
                };
                true
            }
            // VK_UP
            0x26 => {
                if !self.categories.is_empty() && self.selected_index > 0 {
                    self.selected_index -= 1;
                    true
                } else {
                    false
                }
            }
            // VK_DOWN
            0x28 => {
                if self.selected_index + 1 < self.categories.len() {
                    self.selected_index += 1;
                    true
                } else {
                    false
                }
            }
            // VK_SPACE: toggle selected category checkbox
            0x20 => {
                if self.active_tab == CleanMgrTab::DiskCleanup
                    && self.selected_index < self.categories.len()
                {
                    let cat_id = self.categories[self.selected_index].id;
                    let cur_sel = self.categories[self.selected_index].selected;
                    if !self.set_category_selected(cat_id, !cur_sel) {
                        self.status_message = format!(
                            "{} requires administrator elevation",
                            cat_id.display_name()
                        );
                    }
                    true
                } else {
                    false
                }
            }
            // VK_RETURN: scan or execute cleanup
            0x0D => {
                if !self.scanned {
                    self.scan_drive();
                } else {
                    self.execute_cleanup();
                }
                true
            }
            // VK_F5: rescan
            0x74 => {
                self.scan_drive();
                true
            }
            _ => false,
        }
    }

    /// Renders the Disk Cleanup UI into an RGBA32 framebuffer using host TrueType text rendering.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(360) as usize;
        let h = height.max(340) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        // Dialog background (#F0F0F0)
        fill_rect(&mut buf, w, 0, 0, wi, hi, [0xF0, 0xF0, 0xF0, 0xFF]);

        // Tab strip
        let tab_bg_inactive = [0xE1, 0xE1, 0xE1, 0xFF];
        let tab_bg_active = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xAD, 0xAD, 0xAD, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x55, 0x55, 0x55, 0xFF];

        let dc_active = self.active_tab == CleanMgrTab::DiskCleanup;
        fill_rect(
            &mut buf,
            w,
            12,
            10,
            110,
            24,
            if dc_active { tab_bg_active } else { tab_bg_inactive },
        );
        stroke_rect(&mut buf, w, 12, 10, 110, 24, border);
        draw_text_rgba32(
            &mut buf,
            w,
            22,
            16,
            "Disk Cleanup",
            fg,
            if dc_active {
                TextStyle::bold(11.0)
            } else {
                TextStyle::regular(11.0)
            },
            118,
        );

        fill_rect(
            &mut buf,
            w,
            124,
            10,
            110,
            24,
            if !dc_active { tab_bg_active } else { tab_bg_inactive },
        );
        stroke_rect(&mut buf, w, 124, 10, 110, 24, border);
        draw_text_rgba32(
            &mut buf,
            w,
            136,
            16,
            "More Options",
            fg,
            if !dc_active {
                TextStyle::bold(11.0)
            } else {
                TextStyle::regular(11.0)
            },
            230,
        );

        // Main tab page panel
        fill_rect(&mut buf, w, 12, 34, wi - 24, hi - 88, [0xFF, 0xFF, 0xFF, 0xFF]);
        stroke_rect(&mut buf, w, 12, 34, wi - 24, hi - 88, border);

        if dc_active {
            // Header
            let header = format!(
                "Disk Cleanup for Windows ({}:) - {} ({})",
                self.drive_letter, self.owner_name, self.user_profile
            );
            draw_text_rgba32(&mut buf, w, 20, 44, &header, fg, TextStyle::bold(12.0), wi - 20);
            let sub = format!(
                "Account: {} | Total selected to free: {}",
                self.owner_email,
                format_bytes_short(self.selected_reclaimable_bytes())
            );
            draw_text_rgba32(&mut buf, w, 20, 64, &sub, muted, TextStyle::regular(11.0), wi - 20);
            draw_text_rgba32(
                &mut buf,
                w,
                20,
                84,
                "Files to delete:",
                fg,
                TextStyle::regular(11.0),
                wi - 20,
            );

            // Category list box
            let list_x = 18;
            let list_y = 104;
            let list_w = wi - 36;
            let list_h = (self.categories.len().max(1) as i32 * 24).min(hi - 220).max(48);
            fill_rect(&mut buf, w, list_x, list_y, list_w, list_h, [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(&mut buf, w, list_x, list_y, list_w, list_h, border);

            for (i, cat) in self.categories.iter().enumerate() {
                let ry = list_y + (i as i32) * 24;
                if ry + 24 > list_y + list_h {
                    break;
                }
                let is_sel = i == self.selected_index;
                if is_sel {
                    fill_rect(&mut buf, w, list_x + 1, ry + 1, list_w - 2, 22, [0xD6, 0xEA, 0xFA, 0xFF]);
                }
                // Checkbox
                let cb_x = list_x + 8;
                let cb_y = ry + 5;
                fill_rect(&mut buf, w, cb_x, cb_y, 13, 13, [0xFF, 0xFF, 0xFF, 0xFF]);
                stroke_rect(&mut buf, w, cb_x, cb_y, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
                if cat.selected {
                    fill_rect(&mut buf, w, cb_x + 3, cb_y + 3, 7, 7, [0x00, 0x67, 0xC0, 0xFF]);
                }

                let size_str = format_bytes_short(cat.reclaimable_bytes());
                let size_w = measure_text_px(&size_str, TextStyle::regular(11.0));
                let size_x = (list_x + list_w - size_w - 10).max(list_x + 180);
                let label = if cat.requires_elevation && !self.elevated {
                    format!("{} (Admin)", cat.id.display_name())
                } else {
                    cat.id.display_name().to_string()
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    list_x + 28,
                    ry + 5,
                    &label,
                    fg,
                    TextStyle::regular(11.0),
                    size_x - 8,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    size_x,
                    ry + 5,
                    &size_str,
                    muted,
                    TextStyle::regular(11.0),
                    list_x + list_w - 4,
                );
            }

            // Description box
            let desc_y = list_y + list_h + 10;
            if desc_y + 44 < hi - 54 {
                stroke_rect(&mut buf, w, 18, desc_y, wi - 36, 44, border);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    24,
                    desc_y + 4,
                    "Description",
                    fg,
                    TextStyle::bold(11.0),
                    wi - 24,
                );
                let desc = self
                    .categories
                    .get(self.selected_index)
                    .map(|c| c.id.description())
                    .unwrap_or("Click Rescan to discover reclaimable files.");
                draw_text_rgba32(
                    &mut buf,
                    w,
                    24,
                    desc_y + 22,
                    desc,
                    muted,
                    TextStyle::regular(10.0),
                    wi - 24,
                );
            }
        } else {
            // More Options tab
            draw_text_rgba32(
                &mut buf,
                w,
                22,
                50,
                "Programs and Features",
                fg,
                TextStyle::bold(12.0),
                wi - 22,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                22,
                72,
                "You can free more disk space by removing programs that you do not use.",
                muted,
                TextStyle::regular(11.0),
                wi - 22,
            );
            draw_button(&mut buf, w, wi - 124, 122, 96, 26, "Clean up...", fg);

            draw_text_rgba32(
                &mut buf,
                w,
                22,
                164,
                "System Restore and Shadow Copies",
                fg,
                TextStyle::bold(12.0),
                wi - 22,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                22,
                184,
                "Remove all but the most recent restore point on this drive.",
                muted,
                TextStyle::regular(11.0),
                wi - 22,
            );
            draw_button(&mut buf, w, wi - 124, 204, 96, 26, "Clean up...", fg);
        }

        // Bottom buttons
        let btn_y = hi - 46;
        let sys_label = if self.elevated {
            "System files (Admin)"
        } else {
            "Clean up system files"
        };
        draw_button(&mut buf, w, 14, btn_y, 160, 26, sys_label, fg);
        draw_button(&mut buf, w, wi - 186, btn_y, 80, 26, "Rescan", fg);
        draw_button(&mut buf, w, wi - 96, btn_y, 82, 26, "OK", fg);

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

fn format_bytes_short(bytes: u64) -> String {
    if bytes >= 1_000_000_000 {
        format!("{:.2} GB", bytes as f64 / 1_000_000_000.0)
    } else if bytes >= 1_000_000 {
        format!("{:.1} MB", bytes as f64 / 1_000_000.0)
    } else if bytes >= 1_000 {
        format!("{} KB", bytes / 1_000)
    } else {
        format!("{} B", bytes)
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
    fn cleanmgr_interactive_mouse_keyboard_identity_and_host_text_renderer() {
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

        let mut app = CleanMgrApp::new('C');
        app.scan_drive();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");
        assert!(app.categories.iter().any(|c| {
            c.items
                .iter()
                .any(|item| item.path.contains(r"C:\Users\user\"))
        }));

        let w = 480u32;
        let h = 420u32;
        let fb_initial = app.render_rgba32(w, h);

        // Keyboard down + space toggles Recycle Bin checkbox and mutates RGBA32 pixels
        let before_bytes = app.selected_reclaimable_bytes();
        assert!(app.handle_keydown(0x28)); // VK_DOWN -> Recycle Bin
        assert_eq!(app.selected_index, 1);
        assert!(app.handle_keydown(0x20)); // VK_SPACE -> uncheck Recycle Bin
        assert!(app.selected_reclaimable_bytes() < before_bytes);
        let fb_unchecked = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_unchecked);

        // Mouse click on "Clean up system files" elevates and unlocks Windows Update Cleanup
        assert!(!app.elevated);
        assert!(app.handle_mouse_click(50, (h as i32) - 34, w, h));
        assert!(app.elevated);
        let fb_elevated = app.render_rgba32(w, h);
        assert_ne!(fb_unchecked, fb_elevated);

        // Mouse click on More Options tab switches tab and produces visual diff
        assert!(app.handle_mouse_click(160, 20, w, h));
        assert_eq!(app.active_tab, CleanMgrTab::MoreOptions);
        let fb_more = app.render_rgba32(w, h);
        assert_ne!(fb_elevated, fb_more);

        // VK_TAB returns to Disk Cleanup and clicking OK executes cleanup
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.active_tab, CleanMgrTab::DiskCleanup);
        assert!(app.handle_mouse_click((w as i32) - 50, (h as i32) - 34, w, h));
        assert!(app.last_report.as_ref().unwrap().bytes_reclaimed > 0);
        let fb_after_clean = app.render_rgba32(w, h);
        assert_ne!(fb_elevated, fb_after_clean);

        // Host TrueType text renderer callbacks fire for draw and measure
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
