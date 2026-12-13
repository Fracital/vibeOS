//! Authentic Windows UAC Consent / Elevation Dialog (`consent.exe`).
//!
//! Models Secure Desktop dimming, Verified Publisher (blue header) vs Unknown
//! Publisher (yellow/amber header) vs Admin Approval shield, expandable
//! `Show more details` (command line + certificate), Yes/No consent flow, and
//! all four Windows UAC slider levels (`AlwaysNotify`, `Default`,
//! `DefaultNoDim`, `NeverNotify`).

use super::types::{OverlayLayoutBox, Rect, Rgba, RgbaSurface, WindowsEdition};

/// Windows UAC slider levels (UserAccountControlSettings.exe).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UacLevel {
    /// Always notify on apps and Windows settings; dims Secure Desktop.
    AlwaysNotify,
    /// Notify only when apps try to make changes; dims Secure Desktop.
    Default,
    /// Notify only when apps try to make changes; does NOT dim desktop.
    DefaultNoDim,
    /// Never notify; auto-elevates without prompting.
    NeverNotify,
}

/// Digital signature verification state of the requesting binary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PublisherTrust {
    Verified {
        publisher: String,
        certificate_issuer: String,
        thumbprint: String,
    },
    Unknown,
    WindowsComponent {
        component_name: String,
    },
}

/// Visual header banner style for the UAC dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UacHeaderStyle {
    /// Blue header bar for Authenticode-verified publishers.
    BlueVerified,
    /// Yellow/amber header bar for unsigned or unknown publishers.
    AmberUnknown,
    /// Blue-teal Windows Admin Approval shield header for built-in OS tools.
    AdminApprovalShield,
}

impl UacHeaderStyle {
    /// Returns the authentic Windows header banner RGBA color.
    pub fn banner_color(self) -> Rgba {
        match self {
            Self::BlueVerified => Rgba::rgb(0x00, 0x5A, 0x9E),
            Self::AmberUnknown => Rgba::rgb(0xD8, 0x96, 0x00),
            Self::AdminApprovalShield => Rgba::rgb(0x0F, 0x6C, 0xBD),
        }
    }
}

/// Decision state of a UAC elevation prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UacDecision {
    Pending,
    Approved,
    Denied,
    AutoElevated,
    TimedOut,
}

/// Elevation request submitted to `consent.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UacRequest {
    pub app_name: String,
    pub publisher_trust: PublisherTrust,
    pub file_origin: String,
    pub command_line: String,
    pub is_windows_setting: bool,
    pub requires_admin_credentials: bool,
}

/// State of an active or resolved UAC Consent dialog.
#[derive(Debug, Clone)]
pub struct UacPromptState {
    pub edition: WindowsEdition,
    pub level: UacLevel,
    pub request: UacRequest,
    pub header_style: UacHeaderStyle,
    pub show_admin_shield: bool,
    pub secure_desktop_active: bool,
    pub dim_secure_desktop: bool,
    pub details_expanded: bool,
    pub decision: UacDecision,
    pub timeout_ms: u32,
    pub elapsed_ms: u32,
}

impl UacPromptState {
    /// Evaluates `request` under `edition` and `level`, returning a `UacPromptState`.
    pub fn new(edition: WindowsEdition, level: UacLevel, request: UacRequest) -> Self {
        let header_style = match &request.publisher_trust {
            PublisherTrust::Verified { .. } => UacHeaderStyle::BlueVerified,
            PublisherTrust::Unknown => UacHeaderStyle::AmberUnknown,
            PublisherTrust::WindowsComponent { .. } => UacHeaderStyle::AdminApprovalShield,
        };

        let auto_elevate = !edition.has_uac()
            || level == UacLevel::NeverNotify
            || (matches!(level, UacLevel::Default | UacLevel::DefaultNoDim)
                && request.is_windows_setting
                && !request.requires_admin_credentials);

        let (decision, secure_desktop_active, dim_secure_desktop) = if auto_elevate {
            (UacDecision::AutoElevated, false, false)
        } else {
            let dim = matches!(level, UacLevel::AlwaysNotify | UacLevel::Default);
            (UacDecision::Pending, dim, dim)
        };

        Self {
            edition,
            level,
            request,
            header_style,
            show_admin_shield: true,
            secure_desktop_active,
            dim_secure_desktop,
            details_expanded: false,
            decision,
            timeout_ms: 120_000,
            elapsed_ms: 0,
        }
    }

    /// Returns true if the UAC modal is currently awaiting user input.
    pub fn is_pending(&self) -> bool {
        self.decision == UacDecision::Pending
    }

    /// Returns the authentic prompt headline for the current Windows edition.
    pub fn prompt_question(&self) -> &'static str {
        match self.edition {
            WindowsEdition::Win10 | WindowsEdition::Win11 => {
                "Do you want to allow this app to make changes to your device?"
            }
            WindowsEdition::Win7 | WindowsEdition::Win8_1 => {
                "Do you want to allow the following program to make changes to this computer?"
            }
            WindowsEdition::WinVista => "A program needs your permission to continue",
            WindowsEdition::WinXP => "Run as Administrator",
        }
    }

    /// Returns the displayed publisher string ("Verified publisher: ..." or "Publisher: Unknown").
    pub fn publisher_line(&self) -> String {
        match &self.request.publisher_trust {
            PublisherTrust::Verified { publisher, .. } => {
                format!("Verified publisher: {}", publisher)
            }
            PublisherTrust::Unknown => "Publisher: Unknown".to_string(),
            PublisherTrust::WindowsComponent { component_name } => {
                format!("Verified publisher: Microsoft Windows ({})", component_name)
            }
        }
    }

    /// Returns the header banner color (blue for verified, amber for unknown).
    pub fn header_color(&self) -> Rgba {
        self.header_style.banner_color()
    }

    /// Toggles the `Show more details` / `Hide details` disclosure section.
    pub fn toggle_details(&mut self) {
        self.details_expanded = !self.details_expanded;
    }

    /// Returns the expanded detail lines (command line and certificate info) when expanded.
    pub fn detail_lines(&self) -> Vec<String> {
        if !self.details_expanded {
            return Vec::new();
        }
        let mut lines = vec![
            format!("File origin: {}", self.request.file_origin),
            format!("Program location: {}", self.request.command_line),
        ];
        match &self.request.publisher_trust {
            PublisherTrust::Verified {
                publisher,
                certificate_issuer,
                thumbprint,
            } => {
                lines.push(format!("Certificate subject: {}", publisher));
                lines.push(format!("Certificate issuer: {}", certificate_issuer));
                lines.push(format!("SHA-256 thumbprint: {}", thumbprint));
            }
            PublisherTrust::Unknown => {
                lines.push("Digital signature: None (unsigned binary)".to_string());
            }
            PublisherTrust::WindowsComponent { component_name } => {
                lines.push(format!(
                    "Certificate issuer: Microsoft Windows Production PCA ({})",
                    component_name
                ));
            }
        }
        lines
    }

    /// User clicks `Yes` to grant elevation.
    pub fn approve(&mut self) -> UacDecision {
        if self.decision == UacDecision::Pending {
            self.decision = UacDecision::Approved;
            self.secure_desktop_active = false;
        }
        self.decision
    }

    /// User clicks `No` (or presses Escape) to deny elevation.
    pub fn deny(&mut self) -> UacDecision {
        if self.decision == UacDecision::Pending {
            self.decision = UacDecision::Denied;
            self.secure_desktop_active = false;
        }
        self.decision
    }

    /// Advances the consent timeout clock; automatically denies/times out after 120 seconds.
    pub fn tick(&mut self, dt_ms: u32) {
        if self.decision != UacDecision::Pending {
            return;
        }
        self.elapsed_ms = self.elapsed_ms.saturating_add(dt_ms);
        if self.elapsed_ms >= self.timeout_ms {
            self.decision = UacDecision::TimedOut;
            self.secure_desktop_active = false;
        }
    }

    /// Produces the dimmed Secure Desktop background surface when `dim_secure_desktop` is true.
    pub fn render_secure_desktop_backdrop(&self, desktop: &RgbaSurface) -> RgbaSurface {
        if self.dim_secure_desktop && self.decision == UacDecision::Pending {
            desktop.dimmed(148)
        } else {
            desktop.clone()
        }
    }

    /// Computes dialog layout boxes centered within `viewport`.
    pub fn layout_boxes(&self, viewport: Rect) -> Vec<OverlayLayoutBox> {
        if self.decision != UacDecision::Pending {
            return Vec::new();
        }
        let width = 456;
        let height = if self.details_expanded { 340 } else { 256 };
        let x = viewport.x + (viewport.width - width) / 2;
        let y = viewport.y + (viewport.height - height) / 2;

        vec![
            OverlayLayoutBox::new(
                "uac_header",
                "User Account Control",
                Rect::new(x, y, width, 72),
                true,
                false,
            ),
            OverlayLayoutBox::new(
                "uac_toggle_details",
                if self.details_expanded {
                    "Hide details"
                } else {
                    "Show more details"
                },
                Rect::new(x + 24, y + 168, 160, 24),
                true,
                false,
            ),
            OverlayLayoutBox::new(
                "uac_yes",
                "Yes",
                Rect::new(x + 24, y + height - 48, 196, 32),
                true,
                false,
            ),
            OverlayLayoutBox::new(
                "uac_no",
                "No",
                Rect::new(x + 236, y + height - 48, 196, 32),
                true,
                true,
            ),
        ]
    }
}
