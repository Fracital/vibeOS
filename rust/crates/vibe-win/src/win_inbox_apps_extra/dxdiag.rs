//! `dxdiag.exe`: DirectX Diagnostic Tool.
//!
//! Models the System, Display, Sound, and Input diagnostic tabs, DirectDraw /
//! Direct3D / AGP Texture Acceleration status, `DxDiag.txt` report export,
//! interactive mouse/keyboard input, and RGBA32 rendering via
//! `crate::ported::text_render`.

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in DirectX Diagnostic Tool.
pub const DXDIAG_OWNER_NAME: &str = "Darcy Reed";
pub const DXDIAG_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const DXDIAG_USER_PROFILE: &str = r"C:\Users\user";

/// Active tab in `dxdiag.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DxDiagTab {
    System,
    Display,
    Sound,
    Input,
}

impl DxDiagTab {
    pub fn all() -> &'static [DxDiagTab] {
        &[
            DxDiagTab::System,
            DxDiagTab::Display,
            DxDiagTab::Sound,
            DxDiagTab::Input,
        ]
    }

    pub fn label(self) -> &'static str {
        match self {
            DxDiagTab::System => "System",
            DxDiagTab::Display => "Display",
            DxDiagTab::Sound => "Sound",
            DxDiagTab::Input => "Input",
        }
    }

    pub fn next(self) -> Self {
        match self {
            DxDiagTab::System => DxDiagTab::Display,
            DxDiagTab::Display => DxDiagTab::Sound,
            DxDiagTab::Sound => DxDiagTab::Input,
            DxDiagTab::Input => DxDiagTab::System,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            DxDiagTab::System => DxDiagTab::Input,
            DxDiagTab::Display => DxDiagTab::System,
            DxDiagTab::Sound => DxDiagTab::Display,
            DxDiagTab::Input => DxDiagTab::Sound,
        }
    }
}

/// Acceleration feature toggle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccelerationStatus {
    Enabled,
    Disabled,
    NotAvailable,
}

impl AccelerationStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            AccelerationStatus::Enabled => "Enabled",
            AccelerationStatus::Disabled => "Disabled",
            AccelerationStatus::NotAvailable => "Not Available",
        }
    }
}

/// System tab information.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxDiagSystemInfo {
    pub machine_name: String,
    pub operating_system: String,
    pub language: String,
    pub processor: String,
    pub memory_mb: u32,
    pub page_file_used_mb: u32,
    pub page_file_available_mb: u32,
    pub directx_version: String,
}

/// Display tab information.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxDiagDisplayInfo {
    pub card_name: String,
    pub manufacturer: String,
    pub chip_type: String,
    pub dac_type: String,
    pub dedicated_memory_mb: u32,
    pub current_mode: String,
    pub driver_name: String,
    pub driver_version: String,
    pub whql_logo: bool,
    pub ddraw_status: AccelerationStatus,
    pub d3d_status: AccelerationStatus,
    pub agp_status: AccelerationStatus,
    pub notes: Vec<String>,
}

/// Sound tab information.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxDiagSoundInfo {
    pub description: String,
    pub hardware_id: String,
    pub driver_name: String,
    pub driver_version: String,
    pub default_sound_playback: bool,
    pub notes: Vec<String>,
}

/// DirectInput device entry for the Input tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxDiagInputDevice {
    pub name: String,
    pub attached: bool,
    pub vendor_id: u16,
    pub product_id: u16,
}

/// `dxdiag.exe` application state.
#[derive(Debug, Clone)]
pub struct DxDiagApp {
    pub active_tab: DxDiagTab,
    pub check_whql_signatures: bool,
    pub system: DxDiagSystemInfo,
    pub displays: Vec<DxDiagDisplayInfo>,
    pub sounds: Vec<DxDiagSoundInfo>,
    pub input_devices: Vec<DxDiagInputDevice>,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub selected_input_index: usize,
    pub last_saved_path: Option<String>,
    pub status_message: String,
}

impl Default for DxDiagApp {
    fn default() -> Self {
        Self::new()
    }
}

impl DxDiagApp {
    pub fn new() -> Self {
        Self {
            active_tab: DxDiagTab::System,
            check_whql_signatures: true,
            system: DxDiagSystemInfo {
                machine_name: "VIBEOS-PC".to_string(),
                operating_system: "Windows 10 Pro 64-bit (10.0, Build 19045)".to_string(),
                language: "English (Regional Setting: English)".to_string(),
                processor: "vibeCPU x86_64 (4 CPUs), ~3.2GHz".to_string(),
                memory_mb: 8192,
                page_file_used_mb: 1420,
                page_file_available_mb: 8820,
                directx_version: "DirectX 12".to_string(),
            },
            displays: vec![DxDiagDisplayInfo {
                card_name: "vibeOS Virtual GPU WDDM 2.7".to_string(),
                manufacturer: "vibeOS Graphics".to_string(),
                chip_type: "vibeGPU".to_string(),
                dac_type: "Internal DAC(400MHz)".to_string(),
                dedicated_memory_mb: 256,
                current_mode: "1920 x 1080 (32 bit) (60Hz)".to_string(),
                driver_name: "vibegpu.sys".to_string(),
                driver_version: "27.20.100.8681".to_string(),
                whql_logo: true,
                ddraw_status: AccelerationStatus::Enabled,
                d3d_status: AccelerationStatus::Enabled,
                agp_status: AccelerationStatus::Enabled,
                notes: vec!["No problems found.".to_string()],
            }],
            sounds: vec![DxDiagSoundInfo {
                description: "Speakers (High Definition Audio Device)".to_string(),
                hardware_id: "HDAUDIO\\FUNC_01&VEN_1AF4&DEV_0012".to_string(),
                driver_name: "HdAudio.sys".to_string(),
                driver_version: "10.0.19041.264".to_string(),
                default_sound_playback: true,
                notes: vec!["No problems found.".to_string()],
            }],
            input_devices: vec![
                DxDiagInputDevice {
                    name: "Mouse".to_string(),
                    attached: true,
                    vendor_id: 0x0000,
                    product_id: 0x0000,
                },
                DxDiagInputDevice {
                    name: "Keyboard".to_string(),
                    attached: true,
                    vendor_id: 0x0000,
                    product_id: 0x0000,
                },
            ],
            owner_name: DXDIAG_OWNER_NAME.to_string(),
            owner_email: DXDIAG_OWNER_EMAIL.to_string(),
            user_profile: DXDIAG_USER_PROFILE.to_string(),
            selected_input_index: 0,
            last_saved_path: None,
            status_message: "DirectX Diagnostic Tool ready".to_string(),
        }
    }

    /// Returns true if every display reports DirectDraw, Direct3D, and AGP enabled.
    pub fn all_graphics_accelerations_enabled(&self) -> bool {
        !self.displays.is_empty()
            && self.displays.iter().all(|d| {
                d.ddraw_status == AccelerationStatus::Enabled
                    && d.d3d_status == AccelerationStatus::Enabled
                    && d.agp_status == AccelerationStatus::Enabled
            })
    }

    /// Exports the full diagnostic summary in `DxDiag.txt` format.
    pub fn export_dxdiag_txt(&self) -> String {
        let mut out = String::new();
        out.push_str("------------------\n");
        out.push_str("System Information\n");
        out.push_str("------------------\n");
        out.push_str(&format!("      Machine name: {}\n", self.system.machine_name));
        out.push_str(&format!(
            "  Operating System: {}\n",
            self.system.operating_system
        ));
        out.push_str(&format!("          Language: {}\n", self.system.language));
        out.push_str(&format!("         Processor: {}\n", self.system.processor));
        out.push_str(&format!("            Memory: {}MB RAM\n", self.system.memory_mb));
        out.push_str(&format!(
            "         Page File: {}MB used, {}MB available\n",
            self.system.page_file_used_mb, self.system.page_file_available_mb
        ));
        out.push_str(&format!(
            "   DirectX Version: {}\n\n",
            self.system.directx_version
        ));

        out.push_str("---------------\n");
        out.push_str("Display Devices\n");
        out.push_str("---------------\n");
        for d in &self.displays {
            out.push_str(&format!("           Card name: {}\n", d.card_name));
            out.push_str(&format!("        Manufacturer: {}\n", d.manufacturer));
            out.push_str(&format!("           Chip type: {}\n", d.chip_type));
            out.push_str(&format!("            DAC type: {}\n", d.dac_type));
            out.push_str(&format!(
                "    Dedicated Memory: {} MB\n",
                d.dedicated_memory_mb
            ));
            out.push_str(&format!("        Current Mode: {}\n", d.current_mode));
            out.push_str(&format!("         Driver Name: {}\n", d.driver_name));
            out.push_str(&format!("      Driver Version: {}\n", d.driver_version));
            out.push_str(&format!(
                "       WHQL Logo'd: {}\n",
                if d.whql_logo { "Yes" } else { "No" }
            ));
            out.push_str(&format!(
                "        DDraw Status: {}\n",
                d.ddraw_status.as_str()
            ));
            out.push_str(&format!("          D3D Status: {}\n", d.d3d_status.as_str()));
            out.push_str(&format!("          AGP Status: {}\n", d.agp_status.as_str()));
            for note in &d.notes {
                out.push_str(&format!("               Notes: {}\n", note));
            }
            out.push('\n');
        }

        out.push_str("-------------\n");
        out.push_str("Sound Devices\n");
        out.push_str("-------------\n");
        for s in &self.sounds {
            out.push_str(&format!("         Description: {}\n", s.description));
            out.push_str(&format!("         Hardware ID: {}\n", s.hardware_id));
            out.push_str(&format!("         Driver Name: {}\n", s.driver_name));
            out.push_str(&format!("      Driver Version: {}\n", s.driver_version));
            out.push_str(&format!(
                " Default Sound Playback: {}\n",
                if s.default_sound_playback { "Yes" } else { "No" }
            ));
            for note in &s.notes {
                out.push_str(&format!("               Notes: {}\n", note));
            }
            out.push('\n');
        }

        out.push_str("-------------------\n");
        out.push_str("DirectInput Devices\n");
        out.push_str("-------------------\n");
        for inp in &self.input_devices {
            out.push_str(&format!(
                "      Device Name: {} (Attached: {}, VID: 0x{:04X}, PID: 0x{:04X})\n",
                inp.name,
                if inp.attached { "1" } else { "0" },
                inp.vendor_id,
                inp.product_id
            ));
        }

        out
    }

    /// Saves `DxDiag.txt` metadata to the user's Desktop profile path.
    pub fn save_all_information(&mut self) -> String {
        let report = self.export_dxdiag_txt();
        let path = format!(r"{}\Desktop\DxDiag.txt", self.user_profile);
        self.last_saved_path = Some(path.clone());
        self.status_message = format!("Saved {} ({} bytes)", path, report.len());
        report
    }

    fn toggle_accel(status: &mut AccelerationStatus) {
        *status = match *status {
            AccelerationStatus::Enabled => AccelerationStatus::Disabled,
            AccelerationStatus::Disabled | AccelerationStatus::NotAvailable => {
                AccelerationStatus::Enabled
            }
        };
    }

    /// Handles a left mouse click at `(x, y)` in a viewport of `(width, height)`.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let wi = width.max(520) as i32;
        let hi = height.max(360) as i32;
        if x < 0 || y < 0 || x >= wi || y >= hi {
            return false;
        }

        // Top tab strip (y: 32..56)
        if (32..=56).contains(&y) {
            for (i, &tab) in DxDiagTab::all().iter().enumerate() {
                let tx = 14 + (i as i32) * 86;
                if x >= tx && x < tx + 82 {
                    self.active_tab = tab;
                    self.status_message = format!("Active tab: {}", tab.label());
                    return true;
                }
            }
        }

        // Tab-specific interactive controls
        match self.active_tab {
            DxDiagTab::Display => {
                if let Some(disp) = self.displays.first_mut() {
                    // DirectX Features toggle buttons (x: wi-138..wi-26)
                    if x >= wi - 138 && x <= wi - 26 {
                        if (196..=218).contains(&y) {
                            Self::toggle_accel(&mut disp.ddraw_status);
                            self.status_message =
                                format!("DirectDraw: {}", disp.ddraw_status.as_str());
                            return true;
                        }
                        if (222..=244).contains(&y) {
                            Self::toggle_accel(&mut disp.d3d_status);
                            self.status_message =
                                format!("Direct3D: {}", disp.d3d_status.as_str());
                            return true;
                        }
                        if (248..=270).contains(&y) {
                            Self::toggle_accel(&mut disp.agp_status);
                            self.status_message =
                                format!("AGP Texture: {}", disp.agp_status.as_str());
                            return true;
                        }
                    }
                }
            }
            DxDiagTab::Input => {
                // Input device list rows starting at y = 104
                if x >= 22 && x < wi - 22 && y >= 104 && y < hi - 72 {
                    let row_idx = ((y - 104) / 24) as usize;
                    if row_idx < self.input_devices.len() {
                        self.selected_input_index = row_idx;
                        self.status_message = format!(
                            "Selected input device: {}",
                            self.input_devices[row_idx].name
                        );
                        return true;
                    }
                }
            }
            DxDiagTab::System | DxDiagTab::Sound => {}
        }

        // Bottom bar controls (y: hi-54..hi-24)
        let bar_y = hi - 52;
        if y >= bar_y && y <= bar_y + 26 {
            // WHQL checkbox (x: 14..240)
            if (14..=240).contains(&x) {
                self.check_whql_signatures = !self.check_whql_signatures;
                self.status_message = if self.check_whql_signatures {
                    "WHQL signature verification enabled".to_string()
                } else {
                    "WHQL signature verification disabled".to_string()
                };
                return true;
            }
            // Next Page button
            if x >= wi - 246 && x <= wi - 154 {
                self.active_tab = self.active_tab.next();
                self.status_message = format!("Active tab: {}", self.active_tab.label());
                return true;
            }
            // Save All Information button
            if x >= wi - 146 && x <= wi - 14 {
                let _ = self.save_all_information();
                return true;
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            0x09 | 0x27 => {
                // VK_TAB / VK_RIGHT
                self.active_tab = self.active_tab.next();
                self.status_message = format!("Active tab: {}", self.active_tab.label());
                true
            }
            0x25 => {
                // VK_LEFT
                self.active_tab = self.active_tab.prev();
                self.status_message = format!("Active tab: {}", self.active_tab.label());
                true
            }
            0x26 => {
                // VK_UP
                if self.active_tab == DxDiagTab::Input && self.selected_input_index > 0 {
                    self.selected_input_index -= 1;
                    return true;
                }
                false
            }
            0x28 => {
                // VK_DOWN
                if self.active_tab == DxDiagTab::Input
                    && self.selected_input_index + 1 < self.input_devices.len()
                {
                    self.selected_input_index += 1;
                    return true;
                }
                false
            }
            0x20 => {
                // VK_SPACE toggles WHQL check
                self.check_whql_signatures = !self.check_whql_signatures;
                self.status_message = if self.check_whql_signatures {
                    "WHQL signature verification enabled".to_string()
                } else {
                    "WHQL signature verification disabled".to_string()
                };
                true
            }
            0x0D => {
                // VK_RETURN saves diagnostic report
                let _ = self.save_all_information();
                true
            }
            _ => false,
        }
    }

    /// Renders DirectX Diagnostic Tool to an RGBA32 framebuffer using `crate::ported::text_render`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(520) as usize;
        let h = height.max(360) as usize;
        let wi = w as i32;
        let hi = h as i32;
        let mut buf = vec![0xFFu8; w * h * 4];

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xBD, 0xBD, 0xBD, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x58, 0x58, 0x58, 0xFF];
        let accent = [0x00, 0x66, 0xCC, 0xFF];
        let sel_bg = [0xD6, 0xEA, 0xFA, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Header banner
        fill_rect(&mut buf, w, 0, 0, wi, 28, [0xE4, 0xE8, 0xF0, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            12,
            6,
            "DirectX Diagnostic Tool",
            fg,
            TextStyle::bold(12.0),
            210,
        );
        let owner_line = format!(
            "{} <{}> | {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            216,
            7,
            &owner_line,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        // Tab strip
        for (i, &tab) in DxDiagTab::all().iter().enumerate() {
            let tx = 14 + (i as i32) * 86;
            let active = tab == self.active_tab;
            fill_rect(
                &mut buf,
                w,
                tx,
                32,
                82,
                24,
                if active { surface } else { [0xE2, 0xE2, 0xE2, 0xFF] },
            );
            stroke_rect(&mut buf, w, tx, 32, 82, 24, border);
            if active {
                fill_rect(&mut buf, w, tx + 1, 32, 80, 2, accent);
            }
            let tw = measure_text_px(tab.label(), TextStyle::bold(10.5));
            draw_text_rgba32(
                &mut buf,
                w,
                tx + ((82 - tw) / 2).max(4),
                38,
                tab.label(),
                fg,
                TextStyle::bold(10.5),
                tx + 78,
            );
        }

        // Tab content frame
        let body_x = 14;
        let body_y = 56;
        let body_w = wi - 28;
        let body_h = hi - 116;
        fill_rect(&mut buf, w, body_x, body_y, body_w, body_h, surface);
        stroke_rect(&mut buf, w, body_x, body_y, body_w, body_h, border);

        match self.active_tab {
            DxDiagTab::System => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    body_x + 12,
                    body_y + 10,
                    "System Information",
                    fg,
                    TextStyle::bold(11.5),
                    body_x + body_w - 12,
                );
                let rows = [
                    ("Current User:", format!("{} ({})", self.owner_name, self.owner_email)),
                    ("User Profile:", self.user_profile.clone()),
                    ("Computer Name:", self.system.machine_name.clone()),
                    ("Operating System:", self.system.operating_system.clone()),
                    ("Language:", self.system.language.clone()),
                    ("Processor:", self.system.processor.clone()),
                    ("Memory:", format!("{}MB RAM", self.system.memory_mb)),
                    (
                        "Page File:",
                        format!(
                            "{}MB used, {}MB available",
                            self.system.page_file_used_mb, self.system.page_file_available_mb
                        ),
                    ),
                    ("DirectX Version:", self.system.directx_version.clone()),
                ];
                for (i, (k, v)) in rows.iter().enumerate() {
                    let ry = body_y + 34 + (i as i32) * 20;
                    if ry + 16 > body_y + body_h {
                        break;
                    }
                    draw_text_rgba32(&mut buf, w, body_x + 14, ry, k, muted, TextStyle::bold(10.0), body_x + 142);
                    draw_text_rgba32(&mut buf, w, body_x + 146, ry, v, fg, TextStyle::regular(10.0), body_x + body_w - 10);
                }
            }
            DxDiagTab::Display => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    body_x + 12,
                    body_y + 10,
                    "Display Device & DirectX Features",
                    fg,
                    TextStyle::bold(11.5),
                    body_x + body_w - 12,
                );
                if let Some(d) = self.displays.first() {
                    let info = [
                        ("Name:", d.card_name.clone()),
                        ("Manufacturer:", d.manufacturer.clone()),
                        ("Chip Type:", format!("{} ({})", d.chip_type, d.dac_type)),
                        ("VRAM / Mode:", format!("{} MB - {}", d.dedicated_memory_mb, d.current_mode)),
                        ("Driver:", format!("{} v{} (WHQL: {})", d.driver_name, d.driver_version, if d.whql_logo { "Yes" } else { "No" })),
                    ];
                    for (i, (k, v)) in info.iter().enumerate() {
                        let ry = body_y + 34 + (i as i32) * 19;
                        draw_text_rgba32(&mut buf, w, body_x + 14, ry, k, muted, TextStyle::bold(10.0), body_x + 126);
                        draw_text_rgba32(&mut buf, w, body_x + 130, ry, v, fg, TextStyle::regular(10.0), body_x + body_w - 10);
                    }

                    // Interactive DirectX Features section
                    let feat_rows = [
                        ("DirectDraw Acceleration:", d.ddraw_status, 196),
                        ("Direct3D Acceleration:", d.d3d_status, 222),
                        ("AGP Texture Acceleration:", d.agp_status, 248),
                    ];
                    for (lbl, st, ry) in feat_rows {
                        draw_text_rgba32(&mut buf, w, body_x + 14, ry + 4, lbl, fg, TextStyle::regular(10.5), wi - 144);
                        let btn_lbl = st.as_str();
                        draw_button(&mut buf, w, wi - 138, ry, 112, 22, btn_lbl, fg);
                    }
                }
            }
            DxDiagTab::Sound => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    body_x + 12,
                    body_y + 10,
                    "Sound Device",
                    fg,
                    TextStyle::bold(11.5),
                    body_x + body_w - 12,
                );
                if let Some(s) = self.sounds.first() {
                    let info = [
                        ("Name:", s.description.clone()),
                        ("Hardware ID:", s.hardware_id.clone()),
                        ("Driver:", format!("{} ({})", s.driver_name, s.driver_version)),
                        (
                            "Default Playback:",
                            if s.default_sound_playback { "Yes" } else { "No" }.to_string(),
                        ),
                        ("Notes:", s.notes.join(" ")),
                    ];
                    for (i, (k, v)) in info.iter().enumerate() {
                        let ry = body_y + 36 + (i as i32) * 24;
                        draw_text_rgba32(&mut buf, w, body_x + 14, ry, k, muted, TextStyle::bold(10.0), body_x + 136);
                        draw_text_rgba32(&mut buf, w, body_x + 140, ry, v, fg, TextStyle::regular(10.0), body_x + body_w - 10);
                    }
                }
            }
            DxDiagTab::Input => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    body_x + 12,
                    body_y + 10,
                    "DirectInput Devices",
                    fg,
                    TextStyle::bold(11.5),
                    body_x + body_w - 12,
                );
                fill_rect(&mut buf, w, body_x + 8, 82, body_w - 16, 20, [0xEC, 0xEC, 0xEC, 0xFF]);
                draw_text_rgba32(&mut buf, w, body_x + 14, 86, "Device Name", fg, TextStyle::bold(10.0), body_x + 180);
                draw_text_rgba32(&mut buf, w, body_x + 186, 86, "Attached", fg, TextStyle::bold(10.0), body_x + 266);
                draw_text_rgba32(&mut buf, w, body_x + 272, 86, "Vendor / Product ID", fg, TextStyle::bold(10.0), body_x + body_w - 12);

                for (i, dev) in self.input_devices.iter().enumerate() {
                    let ry = 104 + (i as i32) * 24;
                    if ry + 22 > body_y + body_h {
                        break;
                    }
                    if i == self.selected_input_index {
                        fill_rect(&mut buf, w, body_x + 8, ry, body_w - 16, 22, sel_bg);
                    }
                    draw_text_rgba32(&mut buf, w, body_x + 14, ry + 5, &dev.name, fg, TextStyle::regular(10.5), body_x + 180);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        body_x + 186,
                        ry + 5,
                        if dev.attached { "Yes" } else { "No" },
                        muted,
                        TextStyle::regular(10.5),
                        body_x + 266,
                    );
                    let ids = format!("0x{:04X} / 0x{:04X}", dev.vendor_id, dev.product_id);
                    draw_text_rgba32(&mut buf, w, body_x + 272, ry + 5, &ids, muted, TextStyle::regular(10.5), body_x + body_w - 12);
                }
            }
        }

        // Bottom controls bar
        let bar_y = hi - 52;
        fill_rect(&mut buf, w, 16, bar_y + 6, 13, 13, surface);
        stroke_rect(&mut buf, w, 16, bar_y + 6, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
        if self.check_whql_signatures {
            fill_rect(&mut buf, w, 19, bar_y + 9, 7, 7, accent);
        }
        draw_text_rgba32(
            &mut buf,
            w,
            34,
            bar_y + 6,
            "Check for WHQL digital signatures",
            fg,
            TextStyle::regular(10.0),
            wi - 252,
        );

        draw_button(&mut buf, w, wi - 246, bar_y, 92, 24, "Next Page", fg);
        draw_button(&mut buf, w, wi - 146, bar_y, 132, 24, "Save All Info...", fg);

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 16,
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
    let tw = measure_text_px(label, TextStyle::regular(10.0));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(
        buf,
        stride_px,
        tx,
        y + 5,
        label,
        fg,
        TextStyle::regular(10.0),
        x + w - 4,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dxdiag_interactive_mouse_keyboard_identity_and_host_text_renderer() {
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

        let mut app = DxDiagApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 580u32;
        let h = 380u32;
        let fb_system = app.render_rgba32(w, h);

        // Click Display tab (index 1 -> x = 14 + 86 = 100)
        assert!(app.handle_mouse_click(120, 42, w, h));
        assert_eq!(app.active_tab, DxDiagTab::Display);
        let fb_display = app.render_rgba32(w, h);
        assert_ne!(fb_system, fb_display);

        // Click Direct3D Acceleration toggle button (y: 222..244)
        assert!(app.handle_mouse_click((w as i32) - 80, 232, w, h));
        assert_eq!(app.displays[0].d3d_status, AccelerationStatus::Disabled);
        let fb_d3d_off = app.render_rgba32(w, h);
        assert_ne!(fb_display, fb_d3d_off);

        // Click WHQL checkbox to disable it
        assert!(app.handle_mouse_click(40, (h as i32) - 42, w, h));
        assert!(!app.check_whql_signatures);
        let fb_whql_off = app.render_rgba32(w, h);
        assert_ne!(fb_d3d_off, fb_whql_off);

        // Tab twice to Input tab, then VK_DOWN to select Keyboard
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.active_tab, DxDiagTab::Sound);
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.active_tab, DxDiagTab::Input);
        let fb_input = app.render_rgba32(w, h);
        assert_ne!(fb_whql_off, fb_input);

        assert!(app.handle_keydown(0x28));
        assert_eq!(app.selected_input_index, 1);
        let fb_input_kb = app.render_rgba32(w, h);
        assert_ne!(fb_input, fb_input_kb);

        // Enter saves DxDiag.txt into Darcy's profile Desktop
        assert!(app.handle_keydown(0x0D));
        assert_eq!(
            app.last_saved_path.as_deref(),
            Some(r"C:\Users\user\Desktop\DxDiag.txt")
        );

        // Verify host TrueType text renderer draw & measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
