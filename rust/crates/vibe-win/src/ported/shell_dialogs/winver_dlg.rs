//! 1:1 port of `winver.exe` and `shell32.dll!ShellAboutW` (`About Windows`).
//!
//! PORT-REF: winver.exe:winver.c:WinMain
//! PORT-REF: shell32.dll:about.c:ShellAboutW
//! PORT-REF: shell32.dll:about.c:AboutDlgProc
//! PORT-REF: shell32.dll:about.c:_InitAboutDlg
//! PORT-REF: shell32.dll:about.c:GlobalMemoryStatusEx

use super::{Canvas, DialogTheme, Rect, Rgba, WindowsEdition};

// PORT-REF: shell32.dll:shell32.rc:DLG_ABOUT
pub const DLG_ABOUT: u16 = 14352;
pub const IDD_APPNAME: u16 = 13095;
pub const IDD_VERSION: u16 = 13097;
pub const IDD_COPYRIGHT: u16 = 13098;
pub const IDD_EULA: u16 = 13099;
pub const IDD_USERNAME: u16 = 13100;
pub const IDD_COMPANYNAME: u16 = 13101;
pub const IDD_PHYSICAL_MEM: u16 = 13102;
pub const IDD_DIVIDER: u16 = 13103;

pub const WINVER_DLG_TITLE: &str = "About Windows";
pub const DEFAULT_REGISTERED_USER: &str = "Darcy Reed";
pub const DEFAULT_REGISTERED_ORG: &str = "vibeOS";

/// Default 512 MiB physical RAM (524,288 KB) when live host stats are not supplied.
pub const DEFAULT_PHYSICAL_MEM_BYTES: u64 = 512 * 1024 * 1024;

/// Default client area dimensions matching `DLG_ABOUT` across NT 5.1 through Win11.
pub const WINVER_DEFAULT_WIDTH: u32 = 414;
pub const WINVER_DEFAULT_HEIGHT: u32 = 324;

pub const EULA_NOTICE_TEXT: &str =
    "This product is licensed under the Microsoft Software License Terms to:";

/// Static metadata for a specific Windows edition rendered by `winver.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinverEditionSpec {
    pub edition: WindowsEdition,
    pub banner_title: &'static str,
    pub product_line: &'static str,
    pub version_line: &'static str,
    pub copyright_line: &'static str,
    pub eula_line: &'static str,
    pub show_physical_memory: bool,
    pub banner_bg_top: Rgba,
    pub banner_bg_bottom: Rgba,
    pub banner_accent_stripe: Option<Rgba>,
    pub banner_text_color: Rgba,
}

/// Return the official `winver.exe` edition specification for `edition`.
// PORT-REF: shell32.dll:about.c:_InitAboutDlg
pub const fn winver_spec_for_edition(edition: WindowsEdition) -> WinverEditionSpec {
    match edition {
        WindowsEdition::Win95 => WinverEditionSpec {
            edition,
            banner_title: "Windows 95",
            product_line: "Microsoft Windows 95",
            version_line: "Version 4.00.950",
            copyright_line: "Copyright (C) 1981-1995 Microsoft Corp.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: false,
            banner_bg_top: Rgba::from_hex(0x008080),
            banner_bg_bottom: Rgba::from_hex(0x004080),
            banner_accent_stripe: None,
            banner_text_color: Rgba::from_hex(0xFFFFFF),
        },
        WindowsEdition::Win98 => WinverEditionSpec {
            edition,
            banner_title: "Windows 98",
            product_line: "Microsoft Windows 98",
            version_line: "Version 4.10.2222 A",
            copyright_line: "Copyright (C) 1981-1999 Microsoft Corp.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: false,
            banner_bg_top: Rgba::from_hex(0x0A3A7A),
            banner_bg_bottom: Rgba::from_hex(0x5DA5E8),
            banner_accent_stripe: None,
            banner_text_color: Rgba::from_hex(0xFFFFFF),
        },
        WindowsEdition::WinMe => WinverEditionSpec {
            edition,
            banner_title: "Windows Me",
            product_line: "Microsoft Windows Millennium Edition",
            version_line: "Version 4.90.3000",
            copyright_line: "Copyright (C) 1981-2000 Microsoft Corp.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: false,
            banner_bg_top: Rgba::from_hex(0x1D4E89),
            banner_bg_bottom: Rgba::from_hex(0x7FB3D5),
            banner_accent_stripe: Some(Rgba::from_hex(0xC0D8EC)),
            banner_text_color: Rgba::from_hex(0xFFFFFF),
        },
        WindowsEdition::WinNt4 => WinverEditionSpec {
            edition,
            banner_title: "Windows NT 4.0",
            product_line: "Microsoft Windows NT Workstation",
            version_line: "Version 4.0 (Build 1381: Service Pack 6)",
            copyright_line: "Copyright (C) 1985-1996 Microsoft Corp.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: true,
            banner_bg_top: Rgba::from_hex(0x000080),
            banner_bg_bottom: Rgba::from_hex(0x006080),
            banner_accent_stripe: None,
            banner_text_color: Rgba::from_hex(0xFFFFFF),
        },
        WindowsEdition::Win2000 => WinverEditionSpec {
            edition,
            banner_title: "Windows 2000 Professional",
            product_line: "Microsoft Windows 2000 Professional",
            version_line: "Version 5.0 (Build 2195: Service Pack 4)",
            copyright_line: "Copyright (C) 1981-2000 Microsoft Corp.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: true,
            banner_bg_top: Rgba::from_hex(0x164C96),
            banner_bg_bottom: Rgba::from_hex(0x3A7AD5),
            banner_accent_stripe: Some(Rgba::from_hex(0x00A2E8)),
            banner_text_color: Rgba::from_hex(0xFFFFFF),
        },
        WindowsEdition::WinXp => WinverEditionSpec {
            edition,
            banner_title: "Windows XP Professional",
            product_line: "Microsoft Windows",
            version_line: "Version 5.1 (Build 2600.xpsp1: Service Pack 1)",
            copyright_line: "Copyright (C) 1985-2001 Microsoft Corporation",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: true,
            banner_bg_top: Rgba::from_hex(0x235AD7),
            banner_bg_bottom: Rgba::from_hex(0x5C8CEB),
            banner_accent_stripe: Some(Rgba::from_hex(0xF28D28)),
            banner_text_color: Rgba::from_hex(0xFFFFFF),
        },
        WindowsEdition::Win7 => WinverEditionSpec {
            edition,
            banner_title: "Windows 7 Ultimate",
            product_line: "Microsoft Windows",
            version_line: "Version 6.1 (Build 7601: Service Pack 1)",
            copyright_line: "Copyright (C) 2009 Microsoft Corporation. All rights reserved.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: false,
            banner_bg_top: Rgba::from_hex(0xFFFFFF),
            banner_bg_bottom: Rgba::from_hex(0xEEF5FC),
            banner_accent_stripe: None,
            banner_text_color: Rgba::from_hex(0x1E5799),
        },
        WindowsEdition::Win81 => WinverEditionSpec {
            edition,
            banner_title: "Windows 8.1 Pro",
            product_line: "Microsoft Windows",
            version_line: "Version 6.3 (Build 9600)",
            copyright_line: "Copyright (C) 2013 Microsoft Corporation. All rights reserved.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: false,
            banner_bg_top: Rgba::from_hex(0xFFFFFF),
            banner_bg_bottom: Rgba::from_hex(0xFFFFFF),
            banner_accent_stripe: None,
            banner_text_color: Rgba::from_hex(0x00ADEF),
        },
        WindowsEdition::Win10 => WinverEditionSpec {
            edition,
            banner_title: "Windows 10 Pro",
            product_line: "Microsoft Windows",
            version_line: "Version 22H2 (OS Build 19045.4894)",
            copyright_line: "Copyright (C) Microsoft Corporation. All rights reserved.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: false,
            banner_bg_top: Rgba::from_hex(0xFFFFFF),
            banner_bg_bottom: Rgba::from_hex(0xFFFFFF),
            banner_accent_stripe: None,
            banner_text_color: Rgba::from_hex(0x0078D7),
        },
        WindowsEdition::Win11 => WinverEditionSpec {
            edition,
            banner_title: "Windows 11 Pro",
            product_line: "Microsoft Windows",
            version_line: "Version 24H2 (OS Build 26100.2033)",
            copyright_line: "Copyright (C) Microsoft Corporation. All rights reserved.",
            eula_line: EULA_NOTICE_TEXT,
            show_physical_memory: false,
            banner_bg_top: Rgba::from_hex(0xFFFFFF),
            banner_bg_bottom: Rgba::from_hex(0xFFFFFF),
            banner_accent_stripe: None,
            banner_text_color: Rgba::from_hex(0x0067C0),
        },
    }
}

/// Format an unsigned integer with ASCII comma thousands separators (e.g. `524,288`).
pub fn format_number_with_commas(value: u64) -> String {
    let digits = value.to_string();
    let len = digits.len();
    let mut out = String::with_capacity(len + len / 3);
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// Exact `shell32/about.c` physical memory line derived from `GlobalMemoryStatusEx`.
// PORT-REF: shell32.dll:about.c:GlobalMemoryStatusEx
pub fn format_physical_memory_kb(total_phys_bytes: u64) -> String {
    let kb = total_phys_bytes / 1024;
    format!(
        "Physical memory available to Windows: {} KB",
        format_number_with_commas(kb)
    )
}

/// Keyboard input for `AboutDlgProc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinverKey {
    Enter,
    Escape,
    Space,
}

/// Input events accepted by `WinverDialogState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinverDialogEvent {
    KeyDown(WinverKey),
    MouseDown { x: i32, y: i32 },
}

/// Outcome returned by `WinverDialogState::handle_event`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinverDialogOutcome {
    None,
    Closed,
}

/// Computed client-space layout for `DLG_ABOUT`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinverDialogLayout {
    pub client_rect: Rect,
    pub banner_rect: Rect,
    pub top_divider_y: i32,
    pub body_rect: Rect,
    pub bottom_divider_y: Option<i32>,
    pub phys_mem_rect: Option<Rect>,
    pub ok_btn_rect: Rect,
}

/// Complete state for `About Windows` (`winver.exe` + `shell32.dll!ShellAboutW`).
// PORT-REF: shell32.dll:about.c:ShellAboutW
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinverDialogState {
    pub edition: WindowsEdition,
    pub title: String,
    pub registered_user: String,
    pub registered_org: String,
    pub physical_memory_bytes: u64,
    pub closed: bool,
}

impl WinverDialogState {
    // PORT-REF: winver.exe:winver.c:WinMain
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            title: WINVER_DLG_TITLE.to_string(),
            registered_user: DEFAULT_REGISTERED_USER.to_string(),
            registered_org: DEFAULT_REGISTERED_ORG.to_string(),
            physical_memory_bytes: DEFAULT_PHYSICAL_MEM_BYTES,
            closed: false,
        }
    }

    pub fn with_physical_memory_bytes(mut self, bytes: u64) -> Self {
        self.physical_memory_bytes = bytes;
        self
    }

    pub fn update_physical_memory_bytes(&mut self, bytes: u64) {
        self.physical_memory_bytes = bytes;
    }

    pub fn spec(&self) -> WinverEditionSpec {
        winver_spec_for_edition(self.edition)
    }

    /// Return the formatted physical memory string on NT 4.0, Win2000, and WinXP.
    pub fn physical_memory_line(&self) -> Option<String> {
        if self.spec().show_physical_memory {
            Some(format_physical_memory_kb(self.physical_memory_bytes))
        } else {
            None
        }
    }

    // PORT-REF: shell32.dll:about.c:AboutDlgProc
    pub fn handle_event(
        &mut self,
        event: WinverDialogEvent,
        width: u32,
        height: u32,
    ) -> WinverDialogOutcome {
        match event {
            WinverDialogEvent::KeyDown(WinverKey::Enter | WinverKey::Escape | WinverKey::Space) => {
                self.closed = true;
                WinverDialogOutcome::Closed
            }
            WinverDialogEvent::MouseDown { x, y } => {
                let layout = compute_winver_dialog_layout(width, height, self);
                if layout.ok_btn_rect.contains_point(x, y) {
                    self.closed = true;
                    WinverDialogOutcome::Closed
                } else {
                    WinverDialogOutcome::None
                }
            }
        }
    }
}

/// Compute client-space geometry for `DLG_ABOUT`.
// PORT-REF: shell32.dll:shell32.rc:DLG_ABOUT
pub fn compute_winver_dialog_layout(
    width: u32,
    height: u32,
    state: &WinverDialogState,
) -> WinverDialogLayout {
    let w = width as i32;
    let h = height as i32;
    let client_rect = Rect::new(0, 0, w, h);

    let banner_h = 72;
    let banner_rect = Rect::new(0, 0, w, banner_h);
    let top_divider_y = banner_h;

    let (btn_w, btn_h) = match state.edition.era() {
        super::DialogEra::Win10 | super::DialogEra::Win11 => (78, 25),
        _ => (75, 23),
    };
    let ok_btn_rect = Rect::new(w - 14 - btn_w, h - 12 - btn_h, btn_w, btn_h);

    let spec = state.spec();
    let (bottom_divider_y, phys_mem_rect, body_bottom) = if spec.show_physical_memory {
        let div_y = ok_btn_rect.y - 32;
        let mem_r = Rect::new(16, div_y + 8, (w - 32).max(40), 16);
        (Some(div_y), Some(mem_r), div_y - 6)
    } else {
        (None, None, ok_btn_rect.y - 10)
    };

    let body_rect = Rect::new(16, top_divider_y + 12, (w - 32).max(60), (body_bottom - (top_divider_y + 12)).max(40));

    WinverDialogLayout {
        client_rect,
        banner_rect,
        top_divider_y,
        body_rect,
        bottom_divider_y,
        phys_mem_rect,
        ok_btn_rect,
    }
}

/// Computed logo and title placement inside the `winver.exe` edition banner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinverBannerGeometry {
    pub logo_rect: Rect,
    pub title_x: i32,
    pub title_y: i32,
    pub title_scale: i32,
    pub eyebrow_y: Option<i32>,
}

/// Compute non-overlapping logo and title geometry inside `banner_rect`.
pub const fn compute_winver_banner_geometry(
    banner_rect: Rect,
    spec: &WinverEditionSpec,
) -> WinverBannerGeometry {
    let logo_w = 26;
    let logo_h = 28;
    let flag_x = banner_rect.x + 18;
    let flag_y = banner_rect.y + (banner_rect.h - logo_h) / 2;
    // Always place the heading cleanly to the right of the logo with a 14px gap.
    let title_x = flag_x + logo_w + 14;
    let title_scale = if spec.banner_title.len() <= 16 { 2 } else { 1 };
    let (eyebrow_y, title_y) = if title_scale == 1 {
        (Some(banner_rect.y + 18), banner_rect.y + 32)
    } else {
        (None, banner_rect.y + (banner_rect.h - 18) / 2)
    };
    WinverBannerGeometry {
        logo_rect: Rect::new(flag_x, flag_y, logo_w, logo_h),
        title_x,
        title_y,
        title_scale,
        eyebrow_y,
    }
}

/// Render `About Windows` (`DLG_ABOUT`) into an RGBA32 pixel buffer.
// PORT-REF: shell32.dll:about.c:AboutDlgProc
pub fn render_winver_dialog_rgba32(
    state: &WinverDialogState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    render_winver_dialog_rgba32_with_banner(state, width, height, true)
}

/// Render `About Windows` (`DLG_ABOUT`) into an RGBA32 pixel buffer, optionally
/// suppressing the procedural logo/title in the banner when the host composites
/// an authentic edition banner bitmap over `banner_rect`.
pub fn render_winver_dialog_rgba32_with_banner(
    state: &WinverDialogState,
    width: u32,
    height: u32,
    draw_procedural_banner_content: bool,
) -> Vec<u8> {
    let era = state.edition.era();
    let theme = DialogTheme::for_era(era);
    let spec = state.spec();
    let layout = compute_winver_dialog_layout(width, height, state);
    let mut canvas = Canvas::new(width, height, theme.dialog_bg);

    draw_edition_banner(&mut canvas, layout.banner_rect, &spec, draw_procedural_banner_content);

    // 1px horizontal divider line directly below the edition banner.
    canvas.draw_hline(0, layout.top_divider_y, width as i32, theme.divider);

    let mut y = layout.body_rect.y;
    let body_x = layout.body_rect.x;
    let body_w = layout.body_rect.w;

    canvas.draw_text_for_era(body_x, y, spec.product_line, theme.text_primary, era, false);
    y += 14;

    canvas.draw_text_wrapped_for_era(
        Rect::new(body_x, y, body_w, 26),
        spec.version_line,
        theme.text_primary,
        era,
        13,
    );
    y += 18;

    y = canvas.draw_text_wrapped_for_era(
        Rect::new(body_x, y, body_w, 28),
        spec.copyright_line,
        theme.text_primary,
        era,
        13,
    );
    y += 8;

    y = canvas.draw_text_wrapped_for_era(
        Rect::new(body_x, y, body_w, 30),
        spec.eula_line,
        theme.text_primary,
        era,
        13,
    );
    y += 6;

    // Registered user and organization (indented as in NT 5.1 `DLG_ABOUT`).
    canvas.draw_text_for_era(body_x + 14, y, &state.registered_user, theme.text_primary, era, false);
    y += 13;
    canvas.draw_text_for_era(body_x + 14, y, &state.registered_org, theme.text_primary, era, false);

    if let (Some(div_y), Some(mem_r), Some(mem_text)) = (
        layout.bottom_divider_y,
        layout.phys_mem_rect,
        state.physical_memory_line(),
    ) {
        canvas.draw_hline(14, div_y, width as i32 - 28, theme.divider);
        canvas.draw_text_clipped_for_era(mem_r, &mem_text, theme.text_primary, era, false);
    }

    canvas.draw_push_button(layout.ok_btn_rect, "OK", era, true, true, true);

    canvas.into_pixels()
}

fn draw_edition_banner(
    canvas: &mut Canvas,
    r: Rect,
    spec: &WinverEditionSpec,
    draw_content: bool,
) {
    canvas.fill_vgradient(r, spec.banner_bg_top, spec.banner_bg_bottom);

    if let Some(stripe) = spec.banner_accent_stripe {
        canvas.fill_rect(Rect::new(r.x, r.bottom() - 4, r.w, 4), stripe);
    }

    if !draw_content {
        return;
    }

    let geom = compute_winver_banner_geometry(r, spec);
    draw_windows_flag(canvas, geom.logo_rect.x, geom.logo_rect.y, spec.edition);

    if let Some(eyebrow_y) = geom.eyebrow_y {
        // Draw small "Microsoft" eyebrow above longer edition names.
        canvas.draw_text(geom.title_x, eyebrow_y, "Microsoft", spec.banner_text_color);
        canvas.draw_text_scaled(
            geom.title_x,
            geom.title_y,
            spec.banner_title,
            spec.banner_text_color,
            1,
        );
    } else {
        canvas.draw_text_scaled(
            geom.title_x,
            geom.title_y,
            spec.banner_title,
            spec.banner_text_color,
            geom.title_scale,
        );
    }
}

fn draw_windows_flag(canvas: &mut Canvas, x: i32, y: i32, edition: WindowsEdition) {
    match edition {
        WindowsEdition::Win81 => {
            let cyan = Rgba::from_hex(0x00ADEF);
            canvas.fill_rect(Rect::new(x, y + 2, 11, 11), cyan);
            canvas.fill_rect(Rect::new(x + 13, y, 13, 13), cyan);
            canvas.fill_rect(Rect::new(x, y + 15, 11, 11), cyan);
            canvas.fill_rect(Rect::new(x + 13, y + 15, 13, 13), cyan);
        }
        WindowsEdition::Win10 => {
            let blue = Rgba::from_hex(0x0078D7);
            canvas.fill_rect(Rect::new(x, y + 2, 11, 11), blue);
            canvas.fill_rect(Rect::new(x + 13, y, 13, 13), blue);
            canvas.fill_rect(Rect::new(x, y + 15, 11, 11), blue);
            canvas.fill_rect(Rect::new(x + 13, y + 15, 13, 13), blue);
        }
        WindowsEdition::Win11 => {
            let top = Rgba::from_hex(0x0078D4);
            let bot = Rgba::from_hex(0x2899F5);
            canvas.fill_vgradient(Rect::new(x, y, 12, 12), top, bot);
            canvas.fill_vgradient(Rect::new(x + 14, y, 12, 12), top, bot);
            canvas.fill_vgradient(Rect::new(x, y + 14, 12, 12), top, bot);
            canvas.fill_vgradient(Rect::new(x + 14, y + 14, 12, 12), top, bot);
        }
        _ => {
            // Classic 4-color Windows flag (red, green, blue, yellow).
            canvas.fill_rect(Rect::new(x, y, 12, 12), Rgba::from_hex(0xF25022));
            canvas.fill_rect(Rect::new(x + 14, y + 1, 12, 12), Rgba::from_hex(0x7FBA00));
            canvas.fill_rect(Rect::new(x, y + 14, 12, 12), Rgba::from_hex(0x00A4EF));
            canvas.fill_rect(Rect::new(x + 14, y + 15, 12, 12), Rgba::from_hex(0xFFB900));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_ten_editions_have_exact_official_banners_and_versions() {
        let expected = [
            (WindowsEdition::Win95, "Windows 95", "Version 4.00.950", false),
            (WindowsEdition::Win98, "Windows 98", "Version 4.10.2222 A", false),
            (WindowsEdition::WinMe, "Windows Me", "Version 4.90.3000", false),
            (
                WindowsEdition::WinNt4,
                "Windows NT 4.0",
                "Version 4.0 (Build 1381: Service Pack 6)",
                true,
            ),
            (
                WindowsEdition::Win2000,
                "Windows 2000 Professional",
                "Version 5.0 (Build 2195: Service Pack 4)",
                true,
            ),
            (
                WindowsEdition::WinXp,
                "Windows XP Professional",
                "Version 5.1 (Build 2600.xpsp1: Service Pack 1)",
                true,
            ),
            (
                WindowsEdition::Win7,
                "Windows 7 Ultimate",
                "Version 6.1 (Build 7601: Service Pack 1)",
                false,
            ),
            (
                WindowsEdition::Win81,
                "Windows 8.1 Pro",
                "Version 6.3 (Build 9600)",
                false,
            ),
            (
                WindowsEdition::Win10,
                "Windows 10 Pro",
                "Version 22H2 (OS Build 19045.4894)",
                false,
            ),
            (
                WindowsEdition::Win11,
                "Windows 11 Pro",
                "Version 24H2 (OS Build 26100.2033)",
                false,
            ),
        ];

        assert_eq!(expected.len(), WindowsEdition::ALL.len());
        for (edition, banner, version, has_mem) in expected {
            let spec = winver_spec_for_edition(edition);
            assert_eq!(spec.banner_title, banner);
            assert_eq!(spec.version_line, version);
            assert_eq!(spec.show_physical_memory, has_mem);
            assert_eq!(spec.eula_line, EULA_NOTICE_TEXT);
            assert!(spec.copyright_line.contains("Microsoft"));
        }
    }

    #[test]
    fn default_registered_owner_and_org_match_darcy_reed_vibeos() {
        let state = WinverDialogState::new(WindowsEdition::WinXp);
        assert_eq!(state.registered_user, "Darcy Reed");
        assert_eq!(state.registered_org, "vibeOS");
    }

    #[test]
    fn physical_memory_formatting_matches_about_c_global_memory_status_ex() {
        assert_eq!(
            format_physical_memory_kb(512 * 1024 * 1024),
            "Physical memory available to Windows: 524,288 KB"
        );
        assert_eq!(
            format_physical_memory_kb(2 * 1024 * 1024 * 1024),
            "Physical memory available to Windows: 2,097,152 KB"
        );
        assert_eq!(
            format_physical_memory_kb(64 * 1024),
            "Physical memory available to Windows: 64 KB"
        );

        let mut xp = WinverDialogState::new(WindowsEdition::WinXp);
        xp.update_physical_memory_bytes(1024 * 1024 * 1024);
        assert_eq!(
            xp.physical_memory_line().as_deref(),
            Some("Physical memory available to Windows: 1,048,576 KB")
        );

        let win11 = WinverDialogState::new(WindowsEdition::Win11);
        assert!(win11.physical_memory_line().is_none());
    }

    #[test]
    fn ok_button_and_keyboard_close_winver_dialog() {
        let mut state = WinverDialogState::new(WindowsEdition::Win7);
        let layout = compute_winver_dialog_layout(
            WINVER_DEFAULT_WIDTH,
            WINVER_DEFAULT_HEIGHT,
            &state,
        );
        let out = state.handle_event(
            WinverDialogEvent::MouseDown {
                x: layout.ok_btn_rect.x + 10,
                y: layout.ok_btn_rect.y + 10,
            },
            WINVER_DEFAULT_WIDTH,
            WINVER_DEFAULT_HEIGHT,
        );
        assert_eq!(out, WinverDialogOutcome::Closed);
        assert!(state.closed);

        let mut state2 = WinverDialogState::new(WindowsEdition::Win10);
        let out2 = state2.handle_event(
            WinverDialogEvent::KeyDown(WinverKey::Escape),
            WINVER_DEFAULT_WIDTH,
            WINVER_DEFAULT_HEIGHT,
        );
        assert_eq!(out2, WinverDialogOutcome::Closed);
        assert!(state2.closed);
    }

    #[test]
    fn renders_distinct_rgba32_frames_across_all_ten_editions() {
        let mut rendered = Vec::new();
        for edition in WindowsEdition::ALL {
            let state = WinverDialogState::new(edition)
                .with_physical_memory_bytes(1024 * 1024 * 1024);
            let buf = render_winver_dialog_rgba32(
                &state,
                WINVER_DEFAULT_WIDTH,
                WINVER_DEFAULT_HEIGHT,
            );
            assert_eq!(
                buf.len(),
                (WINVER_DEFAULT_WIDTH * WINVER_DEFAULT_HEIGHT * 4) as usize
            );
            rendered.push((edition, buf));
        }

        for i in 0..rendered.len() {
            for j in (i + 1)..rendered.len() {
                assert_ne!(
                    rendered[i].1, rendered[j].1,
                    "editions {:?} and {:?} rendered identically",
                    rendered[i].0, rendered[j].0
                );
            }
        }
    }

    #[test]
    fn banner_logo_and_title_never_overlap_across_all_editions() {
        for edition in WindowsEdition::ALL {
            let state = WinverDialogState::new(edition);
            let spec = state.spec();
            let layout = compute_winver_dialog_layout(
                WINVER_DEFAULT_WIDTH,
                WINVER_DEFAULT_HEIGHT,
                &state,
            );
            let geom = compute_winver_banner_geometry(layout.banner_rect, &spec);
            assert!(
                geom.title_x >= geom.logo_rect.right() + 14,
                "edition {:?} logo ({:?}) overlaps title_x={}",
                edition,
                geom.logo_rect,
                geom.title_x
            );

            let bg_only = render_winver_dialog_rgba32_with_banner(
                &state,
                WINVER_DEFAULT_WIDTH,
                WINVER_DEFAULT_HEIGHT,
                false,
            );
            let full = render_winver_dialog_rgba32(
                &state,
                WINVER_DEFAULT_WIDTH,
                WINVER_DEFAULT_HEIGHT,
            );
            let stride = (WINVER_DEFAULT_WIDTH * 4) as usize;

            // Verify logo region contains painted pixels differing from banner background.
            let mut logo_diff = 0usize;
            for py in geom.logo_rect.y..geom.logo_rect.bottom() {
                for px in geom.logo_rect.x..geom.logo_rect.right() {
                    let off = (py as usize) * stride + (px as usize) * 4;
                    if full[off..off + 4] != bg_only[off..off + 4] {
                        logo_diff += 1;
                    }
                }
            }
            assert!(logo_diff > 100, "edition {:?} logo did not render", edition);

            // Verify the horizontal gap strip between logo and title has zero painted pixels.
            let gap_x0 = geom.logo_rect.right() + 1;
            let gap_x1 = geom.title_x - 1;
            for py in layout.banner_rect.y..(layout.banner_rect.bottom() - 4) {
                for px in gap_x0..gap_x1 {
                    let off = (py as usize) * stride + (px as usize) * 4;
                    assert_eq!(
                        full[off..off + 4],
                        bg_only[off..off + 4],
                        "edition {:?} painted into logo/title gap at ({}, {})",
                        edition,
                        px,
                        py
                    );
                }
            }

            // Verify title region contains painted text pixels.
            let mut title_diff = 0usize;
            for py in layout.banner_rect.y..(layout.banner_rect.bottom() - 4) {
                for px in geom.title_x..(layout.banner_rect.right() - 4) {
                    let off = (py as usize) * stride + (px as usize) * 4;
                    if full[off..off + 4] != bg_only[off..off + 4] {
                        title_diff += 1;
                    }
                }
            }
            assert!(title_diff > 40, "edition {:?} banner title did not render", edition);
        }

        // Verify WinXP uses the authentic blue gradient + orange stripe banner (not Win7 white).
        let xp_spec = winver_spec_for_edition(WindowsEdition::WinXp);
        assert_eq!(xp_spec.banner_title, "Windows XP Professional");
        assert_eq!(xp_spec.banner_bg_top, Rgba::from_hex(0x235AD7));
        assert_eq!(xp_spec.banner_bg_bottom, Rgba::from_hex(0x5C8CEB));
        assert_eq!(xp_spec.banner_accent_stripe, Some(Rgba::from_hex(0xF28D28)));
    }
}
