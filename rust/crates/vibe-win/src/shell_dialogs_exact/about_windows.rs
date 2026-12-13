//! Authentic About Windows (`winver.exe` / `shell32.dll!ShellAboutW`) dialog
//! across Windows 3.1 through Windows 11.

use super::edition::{
    format_bytes_with_commas, DialogButton, DialogButtonId, DialogLifecycle, WindowsEdition,
};

/// Visual banner style rendered at the top of `winver.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WinverBannerStyle {
    Win31FlagIcon,
    Win95CloudsBanner,
    Win98Banner,
    WinMeBanner,
    WinNt4WorkstationBanner,
    Win2000ProfessionalBanner,
    WinXpLunaBanner,
    WinVistaAeroBanner,
    Win7AeroBanner,
    Win8MetroBanner,
    Win81MetroBanner,
    Win10BlueLogoBanner,
    Win11FluentLogoBanner,
}

impl WinverBannerStyle {
    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win31 => Self::Win31FlagIcon,
            WindowsEdition::Win95 => Self::Win95CloudsBanner,
            WindowsEdition::Win98 => Self::Win98Banner,
            WindowsEdition::WinMe => Self::WinMeBanner,
            WindowsEdition::WinNt4 => Self::WinNt4WorkstationBanner,
            WindowsEdition::Win2000 => Self::Win2000ProfessionalBanner,
            WindowsEdition::WinXp => Self::WinXpLunaBanner,
            WindowsEdition::WinVista => Self::WinVistaAeroBanner,
            WindowsEdition::Win7 => Self::Win7AeroBanner,
            WindowsEdition::Win8 => Self::Win8MetroBanner,
            WindowsEdition::Win81 => Self::Win81MetroBanner,
            WindowsEdition::Win10 => Self::Win10BlueLogoBanner,
            WindowsEdition::Win11 => Self::Win11FluentLogoBanner,
        }
    }

    /// Primary RGB accent color of the banner header.
    pub const fn banner_accent_rgb(self) -> (u8, u8, u8) {
        match self {
            Self::Win31FlagIcon => (0, 0, 128),
            Self::Win95CloudsBanner => (0, 128, 128),
            Self::Win98Banner => (0, 84, 166),
            Self::WinMeBanner => (43, 108, 176),
            Self::WinNt4WorkstationBanner => (0, 78, 152),
            Self::Win2000ProfessionalBanner => (36, 94, 169),
            Self::WinXpLunaBanner => (38, 99, 214),
            Self::WinVistaAeroBanner => (30, 114, 158),
            Self::Win7AeroBanner => (48, 128, 198),
            Self::Win8MetroBanner | Self::Win81MetroBanner => (0, 120, 215),
            Self::Win10BlueLogoBanner => (0, 120, 215),
            Self::Win11FluentLogoBanner => (0, 103, 192),
        }
    }
}

/// Interactive state of About Windows (`winver.exe` / `ShellAboutW`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AboutWindowsDialog {
    pub edition: WindowsEdition,
    pub app_title: String,
    pub extra_info: Option<String>,
    pub license_holder: String,
    pub organization: String,
    pub physical_memory_kb: u64,
    pub lifecycle: DialogLifecycle,
}

impl AboutWindowsDialog {
    /// Open standard `winver.exe` About Windows dialog with default license holder
    /// (`User`) and organization (`vibeOS`).
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            app_title: "Windows".to_string(),
            extra_info: None,
            license_holder: "User".to_string(),
            organization: "vibeOS".to_string(),
            physical_memory_kb: default_memory_kb_for(edition),
            lifecycle: DialogLifecycle::Open,
        }
    }

    /// Open `shell32.dll!ShellAboutW` for a specific application (e.g. Notepad, Program Manager).
    pub fn shell_about(
        edition: WindowsEdition,
        app_title: impl Into<String>,
        other_stuff: Option<String>,
    ) -> Self {
        let mut dlg = Self::new(edition);
        dlg.app_title = app_title.into();
        dlg.extra_info = other_stuff;
        dlg
    }

    /// Customize the registered license holder and organization.
    pub fn with_license(
        mut self,
        holder: impl Into<String>,
        organization: impl Into<String>,
    ) -> Self {
        self.license_holder = holder.into();
        self.organization = organization.into();
        self
    }

    /// Dialog caption bar text (`About Windows` or `About <app>`).
    pub fn title(&self) -> String {
        format!("About {}", self.app_title)
    }

    /// Visual banner style for this edition.
    pub const fn banner_style(&self) -> WinverBannerStyle {
        WinverBannerStyle::for_edition(self.edition)
    }

    /// Primary edition banner heading text.
    pub const fn banner_text(&self) -> &'static str {
        self.edition.display_name()
    }

    /// Product name line printed in the body.
    pub const fn product_line(&self) -> &'static str {
        self.edition.product_name()
    }

    /// Version and OS build line.
    pub const fn version_line(&self) -> &'static str {
        self.edition.version_build_string()
    }

    /// Copyright line.
    pub const fn copyright_line(&self) -> &'static str {
        self.edition.copyright_notice()
    }

    /// Era-exact license preamble line.
    pub const fn license_preamble(&self) -> &'static str {
        if self.edition.supports_uac() {
            "This product is licensed under the Microsoft Software License Terms to:"
        } else {
            "This product is licensed to:"
        }
    }

    /// Optional physical memory / system resources footer shown on Win3.1 through XP.
    pub fn memory_line(&self) -> Option<String> {
        if self.edition.supports_uac() {
            return None;
        }
        let formatted = format_bytes_with_commas(self.physical_memory_kb);
        if self.edition.is_win16() {
            Some(format!("Memory: {} KB Free (386 Enhanced Mode)", formatted))
        } else {
            Some(format!(
                "Physical memory available to Windows: {} KB",
                formatted
            ))
        }
    }

    /// Footer buttons (`OK`).
    pub fn buttons(&self) -> Vec<DialogButton> {
        vec![DialogButton::new(DialogButtonId::Ok, "OK", true, true)]
    }

    /// Click `OK` to dismiss About Windows.
    pub fn accept(&mut self) {
        self.lifecycle = DialogLifecycle::Accepted;
    }
}

const fn default_memory_kb_for(edition: WindowsEdition) -> u64 {
    match edition {
        WindowsEdition::Win31 => 16_384,
        WindowsEdition::Win95 => 32_768,
        WindowsEdition::Win98 => 65_536,
        WindowsEdition::WinMe => 131_072,
        WindowsEdition::WinNt4 => 65_536,
        WindowsEdition::Win2000 => 262_144,
        WindowsEdition::WinXp => 524_288,
        WindowsEdition::WinVista | WindowsEdition::Win7 => 2_097_152,
        WindowsEdition::Win8 | WindowsEdition::Win81 => 4_194_304,
        WindowsEdition::Win10 | WindowsEdition::Win11 => 8_388_608,
    }
}
