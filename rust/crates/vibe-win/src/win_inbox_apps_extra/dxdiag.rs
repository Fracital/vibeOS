//! `dxdiag.exe`: DirectX Diagnostic Tool.
//!
//! Models the System, Display, Sound, and Input diagnostic tabs, DirectDraw /
//! Direct3D / AGP Texture Acceleration status, and `DxDiag.txt` report export.

/// Active tab in `dxdiag.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DxDiagTab {
    System,
    Display,
    Sound,
    Input,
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
}
