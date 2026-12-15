#![forbid(unsafe_code)]

//! 1:1 port of Windows NT 5.1 through Windows 11 shell dialogs:
//! - MessageBoxW (`user32.dll:msgbox.c:MessageBoxWorker`, `MB_ICON*` 32x32 icons)
//! - Run Dialog (`IDD_RUN`, `shell/shell32/rundlg.cpp` and `shell/shell32/shell32.rc`)
//! - About Windows (`winver.exe`, `shell/osshell/winver/winver.c` and `shell/shell32/about.c`)
//!
//! PORT-REF: user32.dll:msgbox.c:MessageBoxW
//! PORT-REF: user32.dll:msgbox.c:MessageBoxWorker
//! PORT-REF: user32.dll:msgbox.c:SoftModalMessageBox
//! PORT-REF: shell32.dll:rundlg.cpp:RunFileDlg
//! PORT-REF: shell32.dll:rundlg.cpp:RunDlgProc
//! PORT-REF: shell32.dll:shell32.rc:IDD_RUN
//! PORT-REF: winver.exe:winver.c:WinMain
//! PORT-REF: shell32.dll:about.c:ShellAboutW
//! PORT-REF: shell32.dll:about.c:AboutDlgProc

pub mod choose_color_dlg;
pub mod find_replace_dlg;
pub mod run_dlg;
pub mod shutdown_dlg;
pub mod winver_dlg;

pub use choose_color_dlg::{
    compute_choose_color_layout, compute_choose_color_layout_at_dpi, hsl_to_rgb,
    render_choose_color_dialog_rgba32, rgb_to_hsl, ChooseColorControlId, ChooseColorDialogState,
    ChooseColorEvent, ChooseColorKey, ChooseColorLayout, ChooseColorOutcome, BASIC_COLORS_48,
    CHOOSE_COLOR_DEFAULT_HEIGHT, CHOOSE_COLOR_DEFAULT_WIDTH,
};
pub use find_replace_dlg::{
    compute_find_dialog_layout, compute_find_dialog_layout_at_dpi, compute_replace_dialog_layout,
    compute_replace_dialog_layout_at_dpi, render_find_dialog_rgba32, render_replace_dialog_rgba32,
    FindDialogLayout, FindDialogState, FindReplaceControlId, FindReplaceEvent, FindReplaceKey,
    FindReplaceOutcome, ReplaceDialogLayout, ReplaceDialogState, FIND_DLG_DEFAULT_HEIGHT,
    FIND_DLG_DEFAULT_WIDTH, REPLACE_DLG_DEFAULT_HEIGHT, REPLACE_DLG_DEFAULT_WIDTH,
};
pub use run_dlg::{
    compute_run_dialog_layout, compute_run_dialog_layout_at_dpi, render_run_dialog_rgba32,
    BrowseFileEntry, BrowseFilePicker, RunControlId, RunDialogAction, RunDialogEvent,
    RunDialogLayout, RunDialogOutcome, RunDialogState, RunKey, DEFAULT_RUN_MRU, IDCANCEL,
    IDD_BROWSE, IDD_COMMAND, IDD_ICON, IDD_PROMPT, IDD_RUN, IDOK, MAX_RUN_MRU, RUN_DLG_BROWSE,
    RUN_DLG_CANCEL, RUN_DLG_DEFAULT_HEIGHT, RUN_DLG_DEFAULT_WIDTH, RUN_DLG_OK, RUN_DLG_OPEN_LABEL,
    RUN_DLG_PROMPT, RUN_DLG_TITLE,
};
pub use shutdown_dlg::{
    compute_shutdown_dialog_layout, compute_shutdown_dialog_layout_at_dpi,
    render_shutdown_dialog_rgba32, ShutDownAction, ShutDownControlId, ShutDownDialogLayout,
    ShutDownDialogOutcome, ShutDownDialogState, ShutDownEvent, ShutDownKey,
    SHUTDOWN_DLG_DEFAULT_HEIGHT, SHUTDOWN_DLG_DEFAULT_WIDTH,
};
pub use winver_dlg::{
    compute_winver_dialog_layout, format_number_with_commas, format_physical_memory_kb,
    render_winver_dialog_rgba32, winver_spec_for_edition, WinverDialogEvent, WinverDialogLayout,
    WinverDialogOutcome, WinverDialogState, WinverEditionSpec, WinverKey,
    DEFAULT_PHYSICAL_MEM_BYTES, DEFAULT_REGISTERED_ORG, DEFAULT_REGISTERED_USER, DLG_ABOUT,
    IDD_APPNAME, IDD_COMPANYNAME, IDD_COPYRIGHT, IDD_DIVIDER, IDD_EULA, IDD_PHYSICAL_MEM,
    IDD_USERNAME, IDD_VERSION, WINVER_DEFAULT_HEIGHT, WINVER_DEFAULT_WIDTH, WINVER_DLG_TITLE,
};

use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, install_font_smoothing_mode, measure_text_px,
    TextStyle, WindowsFontSmoothingMode,
};

// Win32 MessageBoxW button type flags (winuser.h).
pub const MB_OK: u32 = 0x0000_0000;
pub const MB_OKCANCEL: u32 = 0x0000_0001;
pub const MB_ABORTRETRYIGNORE: u32 = 0x0000_0002;
pub const MB_YESNOCANCEL: u32 = 0x0000_0003;
pub const MB_YESNO: u32 = 0x0000_0004;
pub const MB_RETRYCANCEL: u32 = 0x0000_0005;
pub const MB_CANCELTRYCONTINUE: u32 = 0x0000_0006;
pub const MB_TYPEMASK: u32 = 0x0000_000F;

// Win32 MessageBoxW icon flags (winuser.h).
pub const MB_ICONHAND: u32 = 0x0000_0010;
pub const MB_ICONSTOP: u32 = MB_ICONHAND;
pub const MB_ICONERROR: u32 = MB_ICONHAND;
pub const MB_ICONQUESTION: u32 = 0x0000_0020;
pub const MB_ICONEXCLAMATION: u32 = 0x0000_0030;
pub const MB_ICONWARNING: u32 = MB_ICONEXCLAMATION;
pub const MB_ICONASTERISK: u32 = 0x0000_0040;
pub const MB_ICONINFORMATION: u32 = MB_ICONASTERISK;
pub const MB_ICONMASK: u32 = 0x0000_00F0;

// Win32 MessageBoxW default button flags (winuser.h).
pub const MB_DEFBUTTON1: u32 = 0x0000_0000;
pub const MB_DEFBUTTON2: u32 = 0x0000_0100;
pub const MB_DEFBUTTON3: u32 = 0x0000_0200;
pub const MB_DEFBUTTON4: u32 = 0x0000_0300;
pub const MB_DEFMASK: u32 = 0x0000_0F00;

// Win32 dialog command return IDs (IDOK=1 and IDCANCEL=2 are re-exported from run_dlg).
pub const IDABORT: u16 = 3;
pub const IDRETRY: u16 = 4;
pub const IDIGNORE: u16 = 5;
pub const IDYES: u16 = 6;
pub const IDNO: u16 = 7;
pub const IDTRYAGAIN: u16 = 10;
pub const IDCONTINUE: u16 = 11;

// Win32 MapDialogRect base units for 8pt MS Shell Dlg / Tahoma at 96 DPI.
// 50 DLU width = 75 px, 14 DLU button height = 23 px at 96 DPI.
pub const DIALOG_BASE_UNIT_X_96: i32 = 6;
pub const DIALOG_BASE_UNIT_Y_96: i32 = 13;
pub const DIALOG_BUTTON_WIDTH_DLU: i32 = 50;
pub const DIALOG_BUTTON_HEIGHT_DLU: i32 = 14;

/// Scales a 96 DPI logical pixel dimension to `dpi` (`96/120/144/192`) using Win32 `MulDiv`.
#[inline]
pub const fn scale_px_for_dpi(px_96: i32, dpi: u32) -> i32 {
    let eff_dpi = if dpi == 0 { 96 } else { dpi } as i64;
    if px_96 >= 0 {
        ((px_96 as i64 * eff_dpi + 48) / 96) as i32
    } else {
        -((((-px_96) as i64 * eff_dpi + 48) / 96) as i32)
    }
}

/// Converts horizontal Dialog Template Units (DLU) to pixels at `dpi` (`MulDiv(dlu * 6, dpi, 4 * 96)`).
#[inline]
pub const fn dlu_to_px_x(dlu_x: i32, dpi: u32) -> i32 {
    let eff_dpi = if dpi == 0 { 96 } else { dpi } as i64;
    ((dlu_x as i64 * DIALOG_BASE_UNIT_X_96 as i64 * eff_dpi + 192) / 384) as i32
}

/// Converts vertical Dialog Template Units (DLU) to pixels at `dpi` (`MulDiv(dlu * 13, dpi, 8 * 96)`).
#[inline]
pub const fn dlu_to_px_y(dlu_y: i32, dpi: u32) -> i32 {
    let eff_dpi = if dpi == 0 { 96 } else { dpi } as i64;
    ((dlu_y as i64 * DIALOG_BASE_UNIT_Y_96 as i64 * eff_dpi + 384) / 768) as i32
}

/// Returns standard Win32 pushbutton `(width, height)` in pixels for `dpi` (50x14 DLU = 75x23 at 96 DPI).
#[inline]
pub const fn dialog_button_size_for_dpi(dpi: u32) -> (i32, i32) {
    (
        dlu_to_px_x(DIALOG_BUTTON_WIDTH_DLU, dpi),
        dlu_to_px_y(DIALOG_BUTTON_HEIGHT_DLU, dpi),
    )
}

/// Axis-aligned integer rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const ZERO: Self = Self::new(0, 0, 0, 0);

    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn intersects(self, other: Rect) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }

    pub const fn inset(self, dx: i32, dy: i32) -> Rect {
        Rect {
            x: self.x + dx,
            y: self.y + dy,
            w: self.w - dx * 2,
            h: self.h - dy * 2,
        }
    }
}

/// Straight-alpha 8-bit sRGB RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a: 255,
        }
    }

    pub const fn from_hex_alpha(hex: u32, a: u8) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a,
        }
    }

    pub const fn with_alpha(self, a: u8) -> Self {
        Self {
            r: self.r,
            g: self.g,
            b: self.b,
            a,
        }
    }

    pub const fn lerp(self, other: Rgba, t: u8) -> Rgba {
        let inv = 255 - t as u32;
        let tf = t as u32;
        Rgba {
            r: ((self.r as u32 * inv + other.r as u32 * tf) / 255) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * tf) / 255) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * tf) / 255) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * tf) / 255) as u8,
        }
    }

    pub const fn blend_over(self, dst: Rgba) -> Rgba {
        if self.a == 255 {
            return self;
        }
        if self.a == 0 {
            return dst;
        }
        let a = self.a as u32;
        let inv = 255 - a;
        Rgba {
            r: ((self.r as u32 * a + dst.r as u32 * inv) / 255) as u8,
            g: ((self.g as u32 * a + dst.g as u32 * inv) / 255) as u8,
            b: ((self.b as u32 * a + dst.b as u32 * inv) / 255) as u8,
            a: 255,
        }
    }
}

/// Visual chrome era for shell dialogs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DialogEra {
    Classic,
    Xp,
    Win7,
    Win10,
    Win11,
}

impl DialogEra {
    pub const ALL: [DialogEra; 5] = [
        DialogEra::Classic,
        DialogEra::Xp,
        DialogEra::Win7,
        DialogEra::Win10,
        DialogEra::Win11,
    ];

    /// Native font smoothing pipeline for this Windows era.
    pub const fn font_smoothing_mode(self) -> WindowsFontSmoothingMode {
        match self {
            DialogEra::Classic => WindowsFontSmoothingMode::Aliased1Bit,
            DialogEra::Xp => WindowsFontSmoothingMode::ClearTypeGdiRgb,
            DialogEra::Win7 | DialogEra::Win10 | DialogEra::Win11 => {
                WindowsFontSmoothingMode::DirectWriteClearType
            }
        }
    }

    /// Standard dialog body font size in logical pixels (8pt MS Sans Serif / Tahoma, 9pt Segoe UI).
    pub const fn body_font_size_px(self) -> f32 {
        match self {
            DialogEra::Classic | DialogEra::Xp => 11.0,
            DialogEra::Win7 | DialogEra::Win10 | DialogEra::Win11 => 12.0,
        }
    }

    /// Per-era `TextStyle` for dialog body or emphasized labels.
    pub const fn text_style(self, bold: bool) -> TextStyle {
        TextStyle::new(self.body_font_size_px(), bold, false, false)
    }
}

/// Supported Windows editions for `winver.exe` and shell dialogs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    pub const ALL: [WindowsEdition; 10] = [
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::Win7,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    pub const fn era(self) -> DialogEra {
        match self {
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => DialogEra::Classic,
            WindowsEdition::WinXp => DialogEra::Xp,
            WindowsEdition::Win7 => DialogEra::Win7,
            WindowsEdition::Win81 | WindowsEdition::Win10 => DialogEra::Win10,
            WindowsEdition::Win11 => DialogEra::Win11,
        }
    }
}

/// Per-era color palette for shell dialog controls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DialogTheme {
    pub dialog_bg: Rgba,
    pub footer_bg: Rgba,
    pub text_primary: Rgba,
    pub text_disabled: Rgba,
    pub edit_bg: Rgba,
    pub edit_border: Rgba,
    pub edit_focus_border: Rgba,
    pub button_bg_top: Rgba,
    pub button_bg_bottom: Rgba,
    pub button_border: Rgba,
    pub button_default_border: Rgba,
    pub button_disabled_bg: Rgba,
    pub highlight_bg: Rgba,
    pub highlight_text: Rgba,
    pub divider: Rgba,
    pub bevel_light: Rgba,
    pub bevel_shadow: Rgba,
    pub bevel_dark: Rgba,
    pub corner_radius: i32,
}

impl DialogTheme {
    pub const fn for_era(era: DialogEra) -> Self {
        match era {
            DialogEra::Classic => Self {
                dialog_bg: Rgba::from_hex(0xD4D0C8),
                footer_bg: Rgba::from_hex(0xD4D0C8),
                text_primary: Rgba::from_hex(0x000000),
                text_disabled: Rgba::from_hex(0x808080),
                edit_bg: Rgba::from_hex(0xFFFFFF),
                edit_border: Rgba::from_hex(0x808080),
                edit_focus_border: Rgba::from_hex(0x0A246A),
                button_bg_top: Rgba::from_hex(0xD4D0C8),
                button_bg_bottom: Rgba::from_hex(0xD4D0C8),
                button_border: Rgba::from_hex(0x404040),
                button_default_border: Rgba::from_hex(0x000000),
                button_disabled_bg: Rgba::from_hex(0xD4D0C8),
                highlight_bg: Rgba::from_hex(0x0A246A),
                highlight_text: Rgba::from_hex(0xFFFFFF),
                divider: Rgba::from_hex(0x808080),
                bevel_light: Rgba::from_hex(0xFFFFFF),
                bevel_shadow: Rgba::from_hex(0x808080),
                bevel_dark: Rgba::from_hex(0x404040),
                corner_radius: 0,
            },
            DialogEra::Xp => Self {
                dialog_bg: Rgba::from_hex(0xECE9D8),
                footer_bg: Rgba::from_hex(0xECE9D8),
                text_primary: Rgba::from_hex(0x000000),
                text_disabled: Rgba::from_hex(0xACA899),
                edit_bg: Rgba::from_hex(0xFFFFFF),
                edit_border: Rgba::from_hex(0x7F9DB9),
                edit_focus_border: Rgba::from_hex(0x316AC5),
                button_bg_top: Rgba::from_hex(0xFFFFFF),
                button_bg_bottom: Rgba::from_hex(0xD6D0C5),
                button_border: Rgba::from_hex(0x003C74),
                button_default_border: Rgba::from_hex(0x6982EE),
                button_disabled_bg: Rgba::from_hex(0xF5F4EA),
                highlight_bg: Rgba::from_hex(0x316AC5),
                highlight_text: Rgba::from_hex(0xFFFFFF),
                divider: Rgba::from_hex(0xACA899),
                bevel_light: Rgba::from_hex(0xFFFFFF),
                bevel_shadow: Rgba::from_hex(0xACA899),
                bevel_dark: Rgba::from_hex(0x716F64),
                corner_radius: 3,
            },
            DialogEra::Win7 => Self {
                dialog_bg: Rgba::from_hex(0xF0F0F0),
                footer_bg: Rgba::from_hex(0xF0F0F0),
                text_primary: Rgba::from_hex(0x000000),
                text_disabled: Rgba::from_hex(0x838383),
                edit_bg: Rgba::from_hex(0xFFFFFF),
                edit_border: Rgba::from_hex(0xABADB3),
                edit_focus_border: Rgba::from_hex(0x3C7FB1),
                button_bg_top: Rgba::from_hex(0xF2F2F2),
                button_bg_bottom: Rgba::from_hex(0xCFCFCF),
                button_border: Rgba::from_hex(0x707070),
                button_default_border: Rgba::from_hex(0x3C7FB1),
                button_disabled_bg: Rgba::from_hex(0xF4F4F4),
                highlight_bg: Rgba::from_hex(0x3399FF),
                highlight_text: Rgba::from_hex(0xFFFFFF),
                divider: Rgba::from_hex(0xDFDFDF),
                bevel_light: Rgba::from_hex(0xFFFFFF),
                bevel_shadow: Rgba::from_hex(0xA0A0A0),
                bevel_dark: Rgba::from_hex(0x696969),
                corner_radius: 2,
            },
            DialogEra::Win10 => Self {
                dialog_bg: Rgba::from_hex(0xF0F0F0),
                footer_bg: Rgba::from_hex(0xF0F0F0),
                text_primary: Rgba::from_hex(0x000000),
                text_disabled: Rgba::from_hex(0x838383),
                edit_bg: Rgba::from_hex(0xFFFFFF),
                edit_border: Rgba::from_hex(0x7A7A7A),
                edit_focus_border: Rgba::from_hex(0x0078D7),
                button_bg_top: Rgba::from_hex(0xE1E1E1),
                button_bg_bottom: Rgba::from_hex(0xE1E1E1),
                button_border: Rgba::from_hex(0xADADAD),
                button_default_border: Rgba::from_hex(0x0078D7),
                button_disabled_bg: Rgba::from_hex(0xCCCCCC),
                highlight_bg: Rgba::from_hex(0x0078D7),
                highlight_text: Rgba::from_hex(0xFFFFFF),
                divider: Rgba::from_hex(0xD9D9D9),
                bevel_light: Rgba::from_hex(0xFFFFFF),
                bevel_shadow: Rgba::from_hex(0xADADAD),
                bevel_dark: Rgba::from_hex(0x7A7A7A),
                corner_radius: 0,
            },
            DialogEra::Win11 => Self {
                dialog_bg: Rgba::from_hex(0xF3F3F3),
                footer_bg: Rgba::from_hex(0xEEEEEE),
                text_primary: Rgba::from_hex(0x1B1B1B),
                text_disabled: Rgba::from_hex(0x9D9D9D),
                edit_bg: Rgba::from_hex(0xFFFFFF),
                edit_border: Rgba::from_hex(0xD1D1D1),
                edit_focus_border: Rgba::from_hex(0x0067C0),
                button_bg_top: Rgba::from_hex(0xFBFBFB),
                button_bg_bottom: Rgba::from_hex(0xF6F6F6),
                button_border: Rgba::from_hex(0xCCCCCC),
                button_default_border: Rgba::from_hex(0x0067C0),
                button_disabled_bg: Rgba::from_hex(0xF3F3F3),
                highlight_bg: Rgba::from_hex(0x0067C0),
                highlight_text: Rgba::from_hex(0xFFFFFF),
                divider: Rgba::from_hex(0xE5E5E5),
                bevel_light: Rgba::from_hex(0xFFFFFF),
                bevel_shadow: Rgba::from_hex(0xCCCCCC),
                bevel_dark: Rgba::from_hex(0x8A8A8A),
                corner_radius: 4,
            },
        }
    }

    /// Background color for the MessageBoxW content body area.
    /// Windows 7, 10, and 11 use a pure white message pane separated from the tinted footer.
    pub const fn message_body_bg(era: DialogEra) -> Rgba {
        match era {
            DialogEra::Classic | DialogEra::Xp => Self::for_era(era).dialog_bg,
            DialogEra::Win7 | DialogEra::Win10 | DialogEra::Win11 => Rgba::from_hex(0xFFFFFF),
        }
    }
}

/// Interactive visual state for a standard Windows pushbutton.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PushButtonVisualState {
    #[default]
    Normal,
    Hover,
    Pressed,
    Disabled,
}

/// Software RGBA32 pixel canvas used by dialog renderers.
pub struct Canvas {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl Canvas {
    pub fn new(width: u32, height: u32, fill: Rgba) -> Self {
        let len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        let mut pixels = vec![0u8; len];
        for chunk in pixels.chunks_exact_mut(4) {
            chunk[0] = fill.r;
            chunk[1] = fill.g;
            chunk[2] = fill.b;
            chunk[3] = fill.a;
        }
        Self {
            width,
            height,
            pixels,
        }
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn into_pixels(self) -> Vec<u8> {
        self.pixels
    }

    pub fn pixel_at(&self, x: i32, y: i32) -> Option<Rgba> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Some(Rgba::new(
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ))
    }

    #[inline]
    pub fn set_pixel(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if color.a == 255 {
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = 255;
        } else if color.a > 0 {
            let dst = Rgba::new(
                self.pixels[idx],
                self.pixels[idx + 1],
                self.pixels[idx + 2],
                self.pixels[idx + 3],
            );
            let out = color.blend_over(dst);
            self.pixels[idx] = out.r;
            self.pixels[idx + 1] = out.g;
            self.pixels[idx + 2] = out.b;
            self.pixels[idx + 3] = out.a;
        }
    }

    pub fn fill_rect(&mut self, r: Rect, color: Rgba) {
        if r.is_empty() {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.width as i32);
        let y1 = r.bottom().min(self.height as i32);
        for y in y0..y1 {
            for x in x0..x1 {
                self.set_pixel(x, y, color);
            }
        }
    }

    pub fn fill_vgradient(&mut self, r: Rect, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            self.draw_hline(r.x, r.y + dy, r.w, c);
        }
    }

    pub fn fill_hgradient(&mut self, r: Rect, left: Rgba, right: Rgba) {
        if r.is_empty() {
            return;
        }
        let denom = (r.w - 1).max(1);
        for dx in 0..r.w {
            let t = ((dx * 255) / denom).clamp(0, 255) as u8;
            let c = left.lerp(right, t);
            self.draw_vline(r.x + dx, r.y, r.h, c);
        }
    }

    pub fn draw_hline(&mut self, x: i32, y: i32, w: i32, color: Rgba) {
        if w <= 0 {
            return;
        }
        for dx in 0..w {
            self.set_pixel(x + dx, y, color);
        }
    }

    pub fn draw_vline(&mut self, x: i32, y: i32, h: i32, color: Rgba) {
        if h <= 0 {
            return;
        }
        for dy in 0..h {
            self.set_pixel(x, y + dy, color);
        }
    }

    pub fn stroke_rect(&mut self, r: Rect, color: Rgba) {
        if r.is_empty() {
            return;
        }
        self.draw_hline(r.x, r.y, r.w, color);
        self.draw_hline(r.x, r.bottom() - 1, r.w, color);
        self.draw_vline(r.x, r.y, r.h, color);
        self.draw_vline(r.right() - 1, r.y, r.h, color);
    }

    pub fn fill_rounded_rect(&mut self, r: Rect, radius: i32, color: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
        if rad == 0 {
            self.fill_rect(r, color);
            return;
        }
        for dy in 0..r.h {
            let trim = corner_trim(dy, r.h, rad);
            self.draw_hline(r.x + trim, r.y + dy, r.w - trim * 2, color);
        }
    }

    pub fn fill_rounded_vgradient(&mut self, r: Rect, radius: i32, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let trim = if rad > 0 { corner_trim(dy, r.h, rad) } else { 0 };
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            self.draw_hline(r.x + trim, r.y + dy, r.w - trim * 2, c);
        }
    }

    pub fn stroke_rounded_rect(&mut self, r: Rect, radius: i32, color: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
        if rad == 0 {
            self.stroke_rect(r, color);
            return;
        }
        for dy in 0..r.h {
            let trim = corner_trim(dy, r.h, rad);
            if dy == 0 || dy == r.h - 1 {
                self.draw_hline(r.x + trim, r.y + dy, r.w - trim * 2, color);
            } else {
                let prev_trim = corner_trim(dy - 1, r.h, rad);
                let next_trim = corner_trim(dy + 1, r.h, rad);
                let step_in = prev_trim.max(next_trim);
                if step_in > trim {
                    for dx in trim..=step_in {
                        self.set_pixel(r.x + dx, r.y + dy, color);
                        self.set_pixel(r.right() - 1 - dx, r.y + dy, color);
                    }
                } else {
                    self.set_pixel(r.x + trim, r.y + dy, color);
                    self.set_pixel(r.right() - 1 - trim, r.y + dy, color);
                }
            }
        }
    }

    pub fn draw_bevel_raised(&mut self, r: Rect, light: Rgba, shadow: Rgba, dark: Rgba) {
        if r.w < 3 || r.h < 3 {
            return;
        }
        self.draw_hline(r.x, r.y, r.w - 1, light);
        self.draw_vline(r.x, r.y, r.h - 1, light);
        self.draw_hline(r.x, r.bottom() - 1, r.w, dark);
        self.draw_vline(r.right() - 1, r.y, r.h, dark);
        self.draw_hline(r.x + 1, r.bottom() - 2, r.w - 2, shadow);
        self.draw_vline(r.right() - 2, r.y + 1, r.h - 2, shadow);
    }

    pub fn draw_bevel_sunken(&mut self, r: Rect, light: Rgba, shadow: Rgba, dark: Rgba) {
        if r.w < 3 || r.h < 3 {
            return;
        }
        self.draw_hline(r.x, r.y, r.w - 1, shadow);
        self.draw_vline(r.x, r.y, r.h - 1, shadow);
        self.draw_hline(r.x + 1, r.y + 1, r.w - 3, dark);
        self.draw_vline(r.x + 1, r.y + 1, r.h - 3, dark);
        self.draw_hline(r.x, r.bottom() - 1, r.w, light);
        self.draw_vline(r.right() - 1, r.y, r.h, light);
    }

    /// Subtle translucent drop shadow used under dropdowns and elevated overlays.
    pub fn draw_drop_shadow(&mut self, r: Rect, spread: i32) {
        if r.is_empty() || spread <= 0 {
            return;
        }
        for step in 1..=spread {
            let alpha = ((spread - step + 1) * 28 / spread).clamp(6, 48) as u8;
            let c = Rgba::new(0, 0, 0, alpha);
            self.draw_hline(r.x + step, r.bottom() - 1 + step, r.w, c);
            self.draw_vline(r.right() - 1 + step, r.y + step, r.h, c);
        }
    }

    /// Anti-aliased filled circle with vertical gradient.
    pub fn draw_circle_gradient_aa(
        &mut self,
        cx: f32,
        cy: f32,
        radius: f32,
        top: Rgba,
        bottom: Rgba,
    ) {
        let min_x = (cx - radius - 1.5).floor() as i32;
        let max_x = (cx + radius + 1.5).ceil() as i32;
        let min_y = (cy - radius - 1.5).floor() as i32;
        let max_y = (cy + radius + 1.5).ceil() as i32;
        let inv_diam = 1.0 / (radius * 2.0).max(1.0);
        for py in min_y..=max_y {
            let fy = py as f32 + 0.5;
            let t = (((fy - (cy - radius)) * inv_diam).clamp(0.0, 1.0) * 255.0) as u8;
            let base = top.lerp(bottom, t);
            for px in min_x..=max_x {
                let fx = px as f32 + 0.5;
                let dist = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
                let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = ((base.a as f32) * cov).round().clamp(0.0, 255.0) as u8;
                    self.set_pixel(px, py, base.with_alpha(a));
                }
            }
        }
    }

    /// Anti-aliased solid filled circle.
    pub fn draw_circle_aa(&mut self, cx: f32, cy: f32, radius: f32, fill: Rgba) {
        self.draw_circle_gradient_aa(cx, cy, radius, fill, fill);
    }

    /// Anti-aliased circular outline stroke.
    pub fn stroke_circle_aa(&mut self, cx: f32, cy: f32, radius: f32, width: f32, color: Rgba) {
        let half = (width * 0.5).max(0.5);
        let outer = radius + half;
        let min_x = (cx - outer - 1.5).floor() as i32;
        let max_x = (cx + outer + 1.5).ceil() as i32;
        let min_y = (cy - outer - 1.5).floor() as i32;
        let max_y = (cy + outer + 1.5).ceil() as i32;
        for py in min_y..=max_y {
            let fy = py as f32 + 0.5;
            for px in min_x..=max_x {
                let fx = px as f32 + 0.5;
                let dist = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
                let ring_dist = (dist - radius).abs();
                let cov = (half + 0.5 - ring_dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = ((color.a as f32) * cov).round().clamp(0.0, 255.0) as u8;
                    self.set_pixel(px, py, color.with_alpha(a));
                }
            }
        }
    }

    /// Anti-aliased thick line segment with rounded caps.
    pub fn draw_thick_line_aa(
        &mut self,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        half_width: f32,
        color: Rgba,
    ) {
        let min_x = (x0.min(x1) - half_width - 1.5).floor() as i32;
        let max_x = (x0.max(x1) + half_width + 1.5).ceil() as i32;
        let min_y = (y0.min(y1) - half_width - 1.5).floor() as i32;
        let max_y = (y0.max(y1) + half_width + 1.5).ceil() as i32;
        let dx = x1 - x0;
        let dy = y1 - y0;
        let len_sq = (dx * dx + dy * dy).max(1e-6);
        for py in min_y..=max_y {
            let fy = py as f32 + 0.5;
            for px in min_x..=max_x {
                let fx = px as f32 + 0.5;
                let t = (((fx - x0) * dx + (fy - y0) * dy) / len_sq).clamp(0.0, 1.0);
                let proj_x = x0 + t * dx;
                let proj_y = y0 + t * dy;
                let dist = ((fx - proj_x).powi(2) + (fy - proj_y).powi(2)).sqrt();
                let cov = (half_width + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = ((color.a as f32) * cov).round().clamp(0.0, 255.0) as u8;
                    self.set_pixel(px, py, color.with_alpha(a));
                }
            }
        }
    }

    /// Anti-aliased filled triangle with vertical gradient and 1px crisp border.
    pub fn draw_triangle_aa(
        &mut self,
        p0: (f32, f32),
        p1: (f32, f32),
        p2: (f32, f32),
        top: Rgba,
        bottom: Rgba,
        border: Rgba,
    ) {
        let min_x = p0.0.min(p1.0).min(p2.0).floor() as i32 - 2;
        let max_x = p0.0.max(p1.0).max(p2.0).ceil() as i32 + 2;
        let min_y_f = p0.1.min(p1.1).min(p2.1);
        let max_y_f = p0.1.max(p1.1).max(p2.1);
        let min_y = min_y_f.floor() as i32 - 2;
        let max_y = max_y_f.ceil() as i32 + 2;
        let inv_h = 1.0 / (max_y_f - min_y_f).max(1.0);

        for py in min_y..=max_y {
            let fy = py as f32 + 0.5;
            let t = (((fy - min_y_f) * inv_h).clamp(0.0, 1.0) * 255.0) as u8;
            let fill = top.lerp(bottom, t);
            for px in min_x..=max_x {
                let fx = px as f32 + 0.5;
                let sd = signed_distance_triangle((fx, fy), p0, p1, p2);
                let fill_cov = (0.5 - sd).clamp(0.0, 1.0);
                if fill_cov > 0.0 {
                    let a = ((fill.a as f32) * fill_cov).round().clamp(0.0, 255.0) as u8;
                    self.set_pixel(px, py, fill.with_alpha(a));
                }
                let border_cov = (0.75 - sd.abs()).clamp(0.0, 1.0);
                if border_cov > 0.0 {
                    let a = ((border.a as f32) * border_cov).round().clamp(0.0, 255.0) as u8;
                    self.set_pixel(px, py, border.with_alpha(a));
                }
            }
        }
    }

    /// Draw a standard Windows pushbutton styled for `era`.
    pub fn draw_push_button(
        &mut self,
        r: Rect,
        label: &str,
        era: DialogEra,
        enabled: bool,
        is_default: bool,
        focused: bool,
    ) {
        let visual = if enabled {
            PushButtonVisualState::Normal
        } else {
            PushButtonVisualState::Disabled
        };
        self.draw_push_button_ex(r, label, era, visual, is_default, focused);
    }

    /// Draw a standard Windows pushbutton with full hover/pressed/disabled per-era fidelity.
    pub fn draw_push_button_ex(
        &mut self,
        r: Rect,
        label: &str,
        era: DialogEra,
        state: PushButtonVisualState,
        is_default: bool,
        focused: bool,
    ) {
        let theme = DialogTheme::for_era(era);
        let enabled = state != PushButtonVisualState::Disabled;
        let pressed = state == PushButtonVisualState::Pressed && enabled;
        let hovered = state == PushButtonVisualState::Hover && enabled;

        match era {
            DialogEra::Classic => {
                let inner = if is_default && enabled {
                    self.stroke_rect(r, theme.button_default_border);
                    r.inset(1, 1)
                } else {
                    r
                };
                self.fill_rect(inner, theme.button_bg_top);
                if pressed {
                    self.stroke_rect(inner, theme.bevel_shadow);
                } else {
                    self.draw_bevel_raised(
                        inner,
                        theme.bevel_light,
                        theme.bevel_shadow,
                        theme.bevel_dark,
                    );
                }
            }
            DialogEra::Xp => {
                let (bg_top, bg_bot) = if !enabled {
                    (theme.button_disabled_bg, theme.button_disabled_bg)
                } else if pressed {
                    (Rgba::from_hex(0xE2DFD6), Rgba::from_hex(0xF5F4EE))
                } else if hovered {
                    (Rgba::from_hex(0xFFFDF7), Rgba::from_hex(0xE9E3D5))
                } else {
                    (theme.button_bg_top, theme.button_bg_bottom)
                };
                let inner = r.inset(1, 1);
                self.fill_rounded_vgradient(inner, (theme.corner_radius - 1).max(0), bg_top, bg_bot);
                if hovered {
                    // Authentic Luna amber hover rim.
                    self.stroke_rounded_rect(inner, 2, Rgba::from_hex(0xFDD889));
                } else if is_default && enabled {
                    // Authentic Luna blue default button inner glow.
                    self.stroke_rounded_rect(inner, 2, theme.button_default_border);
                    self.draw_hline(inner.x + 2, inner.y, inner.w - 4, Rgba::from_hex(0xCEF0FF));
                } else if enabled && !pressed {
                    self.draw_hline(inner.x + 2, inner.y, inner.w - 4, Rgba::from_hex(0xFFFFFF));
                }
                let border = if enabled {
                    theme.button_border
                } else {
                    theme.bevel_shadow
                };
                self.stroke_rounded_rect(r, theme.corner_radius, border);
            }
            DialogEra::Win7 => {
                let inner = r.inset(1, 1);
                let mid_h = inner.h / 2;
                let top_half = Rect::new(inner.x, inner.y, inner.w, mid_h);
                let bot_half = Rect::new(inner.x, inner.y + mid_h, inner.w, inner.h - mid_h);
                if !enabled {
                    self.fill_rounded_rect(inner, 1, theme.button_disabled_bg);
                } else if pressed {
                    self.fill_vgradient(top_half, Rgba::from_hex(0xE5F4FC), Rgba::from_hex(0xC4E5F6));
                    self.fill_vgradient(bot_half, Rgba::from_hex(0x98D1EF), Rgba::from_hex(0x68B3DB));
                } else if hovered {
                    self.fill_vgradient(top_half, Rgba::from_hex(0xEAF6FD), Rgba::from_hex(0xD9F0FC));
                    self.fill_vgradient(bot_half, Rgba::from_hex(0xBEE6FD), Rgba::from_hex(0xA7D9F5));
                } else {
                    self.fill_vgradient(top_half, Rgba::from_hex(0xF2F2F2), Rgba::from_hex(0xEBEBEB));
                    self.fill_vgradient(bot_half, Rgba::from_hex(0xDDDDDD), Rgba::from_hex(0xCFCFCF));
                }
                if enabled && !pressed {
                    let inner_rim = if is_default || hovered {
                        Rgba::from_hex_alpha(0xA9DBF6, 200)
                    } else {
                        Rgba::from_hex_alpha(0xFFFFFF, 190)
                    };
                    self.stroke_rect(inner, inner_rim);
                }
                let border = if !enabled {
                    theme.divider
                } else if pressed {
                    Rgba::from_hex(0x2C628B)
                } else if hovered || is_default {
                    theme.button_default_border
                } else {
                    theme.button_border
                };
                self.stroke_rounded_rect(r, theme.corner_radius, border);
            }
            DialogEra::Win10 => {
                let bg = if !enabled {
                    theme.button_disabled_bg
                } else if pressed {
                    Rgba::from_hex(0xCCE4F7)
                } else if hovered {
                    Rgba::from_hex(0xE5F1FB)
                } else {
                    theme.button_bg_top
                };
                self.fill_rect(r, bg);
                let border = if !enabled {
                    theme.button_border
                } else if pressed {
                    Rgba::from_hex(0x005499)
                } else if hovered || is_default {
                    theme.button_default_border
                } else {
                    theme.button_border
                };
                self.stroke_rect(r, border);
                if is_default && enabled && !hovered && !pressed {
                    self.stroke_rect(r.inset(1, 1), border);
                }
            }
            DialogEra::Win11 => {
                let bg = if !enabled {
                    theme.button_disabled_bg
                } else if is_default {
                    if pressed {
                        Rgba::from_hex(0x00549E)
                    } else if hovered {
                        Rgba::from_hex(0x1975C5)
                    } else {
                        theme.button_default_border
                    }
                } else if pressed {
                    Rgba::from_hex(0xF0F0F0)
                } else if hovered {
                    Rgba::from_hex(0xF6F6F6)
                } else {
                    theme.button_bg_top
                };
                self.fill_rounded_rect(r, theme.corner_radius, bg);
                let border = if is_default && enabled {
                    theme.button_default_border
                } else {
                    theme.button_border
                };
                self.stroke_rounded_rect(r, theme.corner_radius, border);
                if enabled && !pressed {
                    let bottom_accent = if is_default {
                        Rgba::from_hex(0x004684)
                    } else {
                        Rgba::from_hex(0xB5B5B5)
                    };
                    self.draw_hline(r.x + 3, r.bottom() - 1, (r.w - 6).max(0), bottom_accent);
                }
            }
        }

        if focused && enabled {
            let focus_r = r.inset(3, 3);
            let dot_color = if era == DialogEra::Win11 && is_default {
                Rgba::from_hex(0xFFFFFF)
            } else {
                theme.text_primary
            };
            self.draw_dotted_rect(focus_r, dot_color);
        }

        let _smoothing = install_font_smoothing_mode(era.font_smoothing_mode());
        let style = era.text_style(false);
        let text_w = measure_text_for_era(label, era, false);
        let press_offset = if pressed && era == DialogEra::Classic {
            1
        } else {
            0
        };
        let tx = (r.x + (r.w - text_w) / 2).max(r.x + 3) + press_offset;
        let text_h = if has_host_text_renderer() {
            style.size_px.round() as i32
        } else {
            7
        };
        let ty = r.y + (r.h - text_h).max(0) / 2 + press_offset;
        let clip_x = (r.right() - 2).max(r.x).min(self.width as i32);
        if !enabled && era == DialogEra::Classic {
            draw_text_rgba32(
                &mut self.pixels,
                self.width as usize,
                tx + 1,
                ty + 1,
                label,
                [
                    theme.bevel_light.r,
                    theme.bevel_light.g,
                    theme.bevel_light.b,
                    theme.bevel_light.a,
                ],
                style,
                clip_x,
            );
            draw_text_rgba32(
                &mut self.pixels,
                self.width as usize,
                tx,
                ty,
                label,
                [
                    theme.text_disabled.r,
                    theme.text_disabled.g,
                    theme.text_disabled.b,
                    theme.text_disabled.a,
                ],
                style,
                clip_x,
            );
        } else {
            let fg = if !enabled {
                theme.text_disabled
            } else if era == DialogEra::Win11 && is_default {
                Rgba::from_hex(0xFFFFFF)
            } else {
                theme.text_primary
            };
            draw_text_rgba32(
                &mut self.pixels,
                self.width as usize,
                tx,
                ty,
                label,
                [fg.r, fg.g, fg.b, fg.a],
                style,
                clip_x,
            );
        }
    }

    pub fn draw_dotted_rect(&mut self, r: Rect, color: Rgba) {
        if r.w < 2 || r.h < 2 {
            return;
        }
        for dx in (0..r.w).step_by(2) {
            self.set_pixel(r.x + dx, r.y, color);
            self.set_pixel(r.x + dx, r.bottom() - 1, color);
        }
        for dy in (0..r.h).step_by(2) {
            self.set_pixel(r.x, r.y + dy, color);
            self.set_pixel(r.right() - 1, r.y + dy, color);
        }
    }

    pub fn draw_text(&mut self, x: i32, y: i32, text: &str, color: Rgba) {
        self.draw_text_scaled(x, y, text, color, 1);
    }

    pub fn draw_text_scaled(&mut self, x: i32, y: i32, text: &str, color: Rgba, scale: i32) {
        let s = scale.max(1);
        let size_px = if s <= 1 { 11.0 } else { (s as f32) * 9.0 };
        let style = TextStyle::regular(size_px);
        draw_text_rgba32(
            &mut self.pixels,
            self.width as usize,
            x,
            y,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            self.width as i32,
        );
    }

    pub fn draw_text_for_era(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        color: Rgba,
        era: DialogEra,
        bold: bool,
    ) {
        let _smoothing = install_font_smoothing_mode(era.font_smoothing_mode());
        let style = era.text_style(bold);
        draw_text_rgba32(
            &mut self.pixels,
            self.width as usize,
            x,
            y,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            self.width as i32,
        );
    }

    pub fn draw_text_clipped(&mut self, r: Rect, text: &str, color: Rgba) {
        let ty = r.y + (r.h - 7).max(0) / 2;
        let style = TextStyle::regular(11.0);
        draw_text_rgba32(
            &mut self.pixels,
            self.width as usize,
            r.x,
            ty,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            r.right().min(self.width as i32),
        );
    }

    pub fn draw_text_clipped_for_era(
        &mut self,
        r: Rect,
        text: &str,
        color: Rgba,
        era: DialogEra,
        bold: bool,
    ) {
        let _smoothing = install_font_smoothing_mode(era.font_smoothing_mode());
        let style = era.text_style(bold);
        let glyph_h = if era.body_font_size_px() >= 12.0 { 9 } else { 7 };
        let ty = r.y + (r.h - glyph_h).max(0) / 2;
        draw_text_rgba32(
            &mut self.pixels,
            self.width as usize,
            r.x,
            ty,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            r.right().min(self.width as i32),
        );
    }

    pub fn draw_text_wrapped(&mut self, r: Rect, text: &str, color: Rgba, line_height: i32) -> i32 {
        let max_chars = ((r.w.max(6)) / 6) as usize;
        let lines = wrap_text(text, max_chars);
        let mut cy = r.y;
        for line in &lines {
            if cy + 7 > r.bottom() {
                break;
            }
            self.draw_text(r.x, cy, line, color);
            cy += line_height;
        }
        cy
    }

    pub fn draw_text_wrapped_for_era(
        &mut self,
        r: Rect,
        text: &str,
        color: Rgba,
        era: DialogEra,
        line_height: i32,
    ) -> i32 {
        let _smoothing = install_font_smoothing_mode(era.font_smoothing_mode());
        let style = era.text_style(false);
        let lines = wrap_text_px(text, r.w.max(24), era, false);
        let mut cy = r.y;
        for line in &lines {
            if cy + 8 > r.bottom() {
                break;
            }
            draw_text_rgba32(
                &mut self.pixels,
                self.width as usize,
                r.x,
                cy,
                line,
                [color.r, color.g, color.b, color.a],
                style,
                r.right().min(self.width as i32),
            );
            cy += line_height;
        }
        cy
    }
}

pub fn measure_text(text: &str, scale: i32) -> i32 {
    let s = scale.max(1);
    let size_px = if s <= 1 { 11.0 } else { (s as f32) * 9.0 };
    if has_host_text_renderer() {
        return measure_text_px(text, TextStyle::regular(size_px));
    }
    let count = text.chars().count() as i32;
    if count == 0 {
        0
    } else {
        count * 6 * s - s
    }
}

pub fn measure_text_for_era(text: &str, era: DialogEra, bold: bool) -> i32 {
    if has_host_text_renderer() {
        return measure_text_px(text, era.text_style(bold));
    }
    let count = text.chars().count() as i32;
    if count == 0 {
        0
    } else {
        count * 6 - 1
    }
}

pub fn wrap_text(text: &str, max_chars: usize) -> Vec<String> {
    let limit = max_chars.max(1);
    let mut lines = Vec::new();
    for para in text.split('\n') {
        let mut current = String::new();
        for word in para.split_whitespace() {
            if current.is_empty() {
                current.push_str(word);
            } else if current.chars().count() + 1 + word.chars().count() <= limit {
                current.push(' ');
                current.push_str(word);
            } else {
                lines.push(current);
                current = word.to_string();
            }
        }
        lines.push(current);
    }
    lines
}

pub fn wrap_text_px(text: &str, max_width_px: i32, era: DialogEra, bold: bool) -> Vec<String> {
    let max_w = max_width_px.max(12);
    let mut lines = Vec::new();
    for para in text.split('\n') {
        let mut current = String::new();
        for word in para.split_whitespace() {
            if current.is_empty() {
                current.push_str(word);
            } else {
                let candidate = format!("{} {}", current, word);
                if measure_text_for_era(&candidate, era, bold) <= max_w {
                    current = candidate;
                } else {
                    lines.push(current);
                    current = word.to_string();
                }
            }
        }
        lines.push(current);
    }
    lines
}

fn corner_trim(dy: i32, h: i32, rad: i32) -> i32 {
    let dist = if dy < rad {
        rad - 1 - dy
    } else if dy >= h - rad {
        dy - (h - rad)
    } else {
        return 0;
    };
    if dist >= rad - 1 {
        (rad - 1).min(2)
    } else if dist > 0 {
        1
    } else {
        0
    }
}

fn signed_distance_triangle(
    p: (f32, f32),
    p0: (f32, f32),
    p1: (f32, f32),
    p2: (f32, f32),
) -> f32 {
    let e0 = (p1.0 - p0.0, p1.1 - p0.1);
    let e1 = (p2.0 - p1.0, p2.1 - p1.1);
    let e2 = (p0.0 - p2.0, p0.1 - p2.1);

    let v0 = (p.0 - p0.0, p.1 - p0.1);
    let v1 = (p.0 - p1.0, p.1 - p1.1);
    let v2 = (p.0 - p2.0, p.1 - p2.1);

    let pq0 = project_edge(v0, e0);
    let pq1 = project_edge(v1, e1);
    let pq2 = project_edge(v2, e2);

    let s = (e0.0 * e2.1 - e0.1 * e2.0).signum();
    let d0 = (
        pq0.0 * pq0.0 + pq0.1 * pq0.1,
        s * (v0.0 * e0.1 - v0.1 * e0.0),
    );
    let d1 = (
        pq1.0 * pq1.0 + pq1.1 * pq1.1,
        s * (v1.0 * e1.1 - v1.1 * e1.0),
    );
    let d2 = (
        pq2.0 * pq2.0 + pq2.1 * pq2.1,
        s * (v2.0 * e2.1 - v2.1 * e2.0),
    );
    let min_dist_sq = d0.0.min(d1.0).min(d2.0);
    let min_side = d0.1.min(d1.1).min(d2.1);
    -min_dist_sq.sqrt() * min_side.signum()
}

fn project_edge(v: (f32, f32), e: (f32, f32)) -> (f32, f32) {
    let denom = (e.0 * e.0 + e.1 * e.1).max(1e-6);
    let t = ((v.0 * e.0 + v.1 * e.1) / denom).clamp(0.0, 1.0);
    (v.0 - e.0 * t, v.1 - e.1 * t)
}

// ============================================================================
// Per-era 32x32 MB_ICON* renderer (user32.dll / imageres.dll)
// ============================================================================

/// Standard Win32 `MessageBoxW` 32x32 icon variants.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MessageBoxIcon {
    None,
    Error,
    Question,
    Warning,
    Information,
}

impl MessageBoxIcon {
    pub const ALL_VISIBLE: [MessageBoxIcon; 4] = [
        MessageBoxIcon::Error,
        MessageBoxIcon::Question,
        MessageBoxIcon::Warning,
        MessageBoxIcon::Information,
    ];

    pub const fn from_u_type(u_type: u32) -> Self {
        match u_type & MB_ICONMASK {
            MB_ICONHAND => MessageBoxIcon::Error,
            MB_ICONQUESTION => MessageBoxIcon::Question,
            MB_ICONEXCLAMATION => MessageBoxIcon::Warning,
            MB_ICONASTERISK => MessageBoxIcon::Information,
            _ => MessageBoxIcon::None,
        }
    }

    pub const fn to_u_type(self) -> u32 {
        match self {
            MessageBoxIcon::None => 0,
            MessageBoxIcon::Error => MB_ICONERROR,
            MessageBoxIcon::Question => MB_ICONQUESTION,
            MessageBoxIcon::Warning => MB_ICONWARNING,
            MessageBoxIcon::Information => MB_ICONINFORMATION,
        }
    }
}

/// Render a standalone 32x32 RGBA32 `MB_ICON*` bitmap for `era`.
pub fn render_mb_icon_32x32_rgba32(icon: MessageBoxIcon, era: DialogEra) -> Vec<u8> {
    let mut canvas = Canvas::new(32, 32, Rgba::new(0, 0, 0, 0));
    draw_mb_icon_32x32(&mut canvas, 0, 0, icon, era);
    canvas.into_pixels()
}

/// Draw a crisp per-era 32x32 `MB_ICON*` icon onto `canvas` at `(ox, oy)`.
pub fn draw_mb_icon_32x32(
    canvas: &mut Canvas,
    ox: i32,
    oy: i32,
    icon: MessageBoxIcon,
    era: DialogEra,
) {
    match icon {
        MessageBoxIcon::None => {}
        MessageBoxIcon::Error => draw_mb_icon_error_32x32(canvas, ox, oy, era),
        MessageBoxIcon::Warning => draw_mb_icon_warning_32x32(canvas, ox, oy, era),
        MessageBoxIcon::Information => draw_mb_icon_info_32x32(canvas, ox, oy, era),
        MessageBoxIcon::Question => draw_mb_icon_question_32x32(canvas, ox, oy, era),
    }
}

fn draw_mb_icon_error_32x32(canvas: &mut Canvas, ox: i32, oy: i32, era: DialogEra) {
    let cx = ox as f32 + 16.0;
    let cy = oy as f32 + 16.0;
    let (top, bottom, border, shadow, glossy, x_width) = match era {
        DialogEra::Classic => (
            Rgba::from_hex(0xFF1A1A),
            Rgba::from_hex(0xB80000),
            Rgba::from_hex(0x000000),
            Some(Rgba::from_hex_alpha(0x000000, 96)),
            false,
            2.1,
        ),
        DialogEra::Xp => (
            Rgba::from_hex(0xFF6659),
            Rgba::from_hex(0xB80F0F),
            Rgba::from_hex(0x7A0000),
            Some(Rgba::from_hex_alpha(0x000000, 72)),
            true,
            2.3,
        ),
        DialogEra::Win7 => (
            Rgba::from_hex(0xFF7B73),
            Rgba::from_hex(0xA60E0E),
            Rgba::from_hex(0x7D0B0B),
            Some(Rgba::from_hex_alpha(0x000000, 64)),
            true,
            2.2,
        ),
        DialogEra::Win10 => (
            Rgba::from_hex(0xE81123),
            Rgba::from_hex(0xE81123),
            Rgba::from_hex(0xC50F1F),
            None,
            false,
            1.7,
        ),
        DialogEra::Win11 => (
            Rgba::from_hex(0xD13438),
            Rgba::from_hex(0xA4262C),
            Rgba::from_hex(0x8E1E22),
            Some(Rgba::from_hex_alpha(0x000000, 36)),
            false,
            1.8,
        ),
    };

    if let Some(sh) = shadow {
        canvas.draw_circle_aa(cx + 1.0, cy + 1.5, 13.5, sh);
    }
    canvas.draw_circle_gradient_aa(cx, cy, 13.5, top, bottom);
    if glossy {
        canvas.draw_circle_gradient_aa(
            cx,
            cy - 4.5,
            9.2,
            Rgba::from_hex_alpha(0xFFFFFF, 140),
            Rgba::from_hex_alpha(0xFFFFFF, 0),
        );
    }
    canvas.stroke_circle_aa(cx, cy, 13.5, 1.2, border);

    // Drop shadow under X on glossy/classic icons.
    if shadow.is_some() {
        let x_sh = Rgba::from_hex_alpha(0x400000, 120);
        canvas.draw_thick_line_aa(cx - 5.5, cy - 4.5, cx + 5.5, cy + 6.5, x_width, x_sh);
        canvas.draw_thick_line_aa(cx + 5.5, cy - 4.5, cx - 5.5, cy + 6.5, x_width, x_sh);
    }
    let white = Rgba::from_hex(0xFFFFFF);
    canvas.draw_thick_line_aa(cx - 5.5, cy - 5.5, cx + 5.5, cy + 5.5, x_width, white);
    canvas.draw_thick_line_aa(cx + 5.5, cy - 5.5, cx - 5.5, cy + 5.5, x_width, white);
}

fn draw_mb_icon_warning_32x32(canvas: &mut Canvas, ox: i32, oy: i32, era: DialogEra) {
    let p0 = (ox as f32 + 16.0, oy as f32 + 3.0);
    let p1 = (ox as f32 + 29.5, oy as f32 + 27.5);
    let p2 = (ox as f32 + 2.5, oy as f32 + 27.5);

    let (top, bottom, border, glyph, shadow, sheen) = match era {
        DialogEra::Classic => (
            Rgba::from_hex(0xFFFF00),
            Rgba::from_hex(0xF0D800),
            Rgba::from_hex(0x000000),
            Rgba::from_hex(0x000000),
            true,
            false,
        ),
        DialogEra::Xp => (
            Rgba::from_hex(0xFFF380),
            Rgba::from_hex(0xE89E00),
            Rgba::from_hex(0x8F5E00),
            Rgba::from_hex(0x1E1400),
            true,
            true,
        ),
        DialogEra::Win7 => (
            Rgba::from_hex(0xFFF6A3),
            Rgba::from_hex(0xE6A800),
            Rgba::from_hex(0x9C6E00),
            Rgba::from_hex(0x1F1800),
            true,
            true,
        ),
        DialogEra::Win10 => (
            Rgba::from_hex(0xFFB900),
            Rgba::from_hex(0xFFB900),
            Rgba::from_hex(0xD69C00),
            Rgba::from_hex(0x1A1A1A),
            false,
            false,
        ),
        DialogEra::Win11 => (
            Rgba::from_hex(0xFCE100),
            Rgba::from_hex(0xF2B100),
            Rgba::from_hex(0xC28E00),
            Rgba::from_hex(0x202020),
            false,
            false,
        ),
    };

    if shadow {
        let sh = Rgba::from_hex_alpha(0x000000, 68);
        canvas.draw_triangle_aa(
            (p0.0 + 1.0, p0.1 + 1.5),
            (p1.0 + 1.0, p1.1 + 1.5),
            (p2.0 + 1.0, p2.1 + 1.5),
            sh,
            sh,
            Rgba::new(0, 0, 0, 0),
        );
    }

    canvas.draw_triangle_aa(p0, p1, p2, top, bottom, border);

    if sheen {
        canvas.draw_triangle_aa(
            (p0.0, p0.1 + 2.2),
            (ox as f32 + 25.0, oy as f32 + 19.0),
            (ox as f32 + 7.0, oy as f32 + 19.0),
            Rgba::from_hex_alpha(0xFFFFFF, 110),
            Rgba::from_hex_alpha(0xFFFFFF, 0),
            Rgba::new(0, 0, 0, 0),
        );
    }

    // Crisp exclamation mark stem + dot.
    let cx = ox as f32 + 16.0;
    canvas.draw_thick_line_aa(cx, oy as f32 + 10.5, cx, oy as f32 + 19.2, 1.45, glyph);
    canvas.draw_circle_aa(cx, oy as f32 + 23.6, 1.75, glyph);
}

fn draw_mb_icon_info_32x32(canvas: &mut Canvas, ox: i32, oy: i32, era: DialogEra) {
    let cx = ox as f32 + 16.0;
    let cy = oy as f32 + 16.0;

    let (top, bottom, border, glyph, shadow, glossy) = match era {
        DialogEra::Classic => (
            Rgba::from_hex(0xFFFFFF),
            Rgba::from_hex(0xE8ECEF),
            Rgba::from_hex(0x000080),
            Rgba::from_hex(0x0000A8),
            true,
            false,
        ),
        DialogEra::Xp => (
            Rgba::from_hex(0x6EB8FF),
            Rgba::from_hex(0x0D47A1),
            Rgba::from_hex(0x08347A),
            Rgba::from_hex(0xFFFFFF),
            true,
            true,
        ),
        DialogEra::Win7 => (
            Rgba::from_hex(0x7CCBFF),
            Rgba::from_hex(0x0E4D96),
            Rgba::from_hex(0x0B3D78),
            Rgba::from_hex(0xFFFFFF),
            true,
            true,
        ),
        DialogEra::Win10 => (
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x005A9E),
            Rgba::from_hex(0xFFFFFF),
            false,
            false,
        ),
        DialogEra::Win11 => (
            Rgba::from_hex(0x0078D4),
            Rgba::from_hex(0x00529B),
            Rgba::from_hex(0x004582),
            Rgba::from_hex(0xFFFFFF),
            false,
            false,
        ),
    };

    if shadow {
        canvas.draw_circle_aa(cx + 1.0, cy + 1.5, 13.5, Rgba::from_hex_alpha(0x000000, 72));
    }
    canvas.draw_circle_gradient_aa(cx, cy, 13.5, top, bottom);
    if glossy {
        canvas.draw_circle_gradient_aa(
            cx,
            cy - 4.5,
            9.2,
            Rgba::from_hex_alpha(0xFFFFFF, 145),
            Rgba::from_hex_alpha(0xFFFFFF, 0),
        );
    }
    canvas.stroke_circle_aa(cx, cy, 13.5, 1.2, border);

    // Authentic 'i' dot + vertical stem + subtle serifs on Classic/XP/Win7.
    canvas.draw_circle_aa(cx, oy as f32 + 9.4, 1.85, glyph);
    canvas.draw_thick_line_aa(cx, oy as f32 + 14.2, cx, oy as f32 + 23.2, 1.55, glyph);
    if matches!(era, DialogEra::Classic | DialogEra::Xp | DialogEra::Win7) {
        canvas.draw_thick_line_aa(
            cx - 2.6,
            oy as f32 + 23.6,
            cx + 2.6,
            oy as f32 + 23.6,
            0.9,
            glyph,
        );
        canvas.draw_thick_line_aa(
            cx - 2.0,
            oy as f32 + 14.2,
            cx,
            oy as f32 + 14.2,
            0.85,
            glyph,
        );
    }
}

fn draw_mb_icon_question_32x32(canvas: &mut Canvas, ox: i32, oy: i32, era: DialogEra) {
    let cx = ox as f32 + 16.0;
    let cy = oy as f32 + 16.0;

    let (top, bottom, border, glyph, shadow, glossy) = match era {
        DialogEra::Classic => (
            Rgba::from_hex(0xFFFFFF),
            Rgba::from_hex(0xE8ECEF),
            Rgba::from_hex(0x000080),
            Rgba::from_hex(0x0000A8),
            true,
            false,
        ),
        DialogEra::Xp => (
            Rgba::from_hex(0x73BEFF),
            Rgba::from_hex(0x1252B3),
            Rgba::from_hex(0x093882),
            Rgba::from_hex(0xFFFFFF),
            true,
            true,
        ),
        DialogEra::Win7 => (
            Rgba::from_hex(0x7ECFFF),
            Rgba::from_hex(0x145BA8),
            Rgba::from_hex(0x0C3E78),
            Rgba::from_hex(0xFFFFFF),
            true,
            true,
        ),
        DialogEra::Win10 => (
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x005A9E),
            Rgba::from_hex(0xFFFFFF),
            false,
            false,
        ),
        DialogEra::Win11 => (
            Rgba::from_hex(0x0078D4),
            Rgba::from_hex(0x00529B),
            Rgba::from_hex(0x004582),
            Rgba::from_hex(0xFFFFFF),
            false,
            false,
        ),
    };

    if shadow {
        canvas.draw_circle_aa(cx + 1.0, cy + 1.5, 13.5, Rgba::from_hex_alpha(0x000000, 72));
    }
    canvas.draw_circle_gradient_aa(cx, cy, 13.5, top, bottom);
    if glossy {
        canvas.draw_circle_gradient_aa(
            cx,
            cy - 4.5,
            9.2,
            Rgba::from_hex_alpha(0xFFFFFF, 145),
            Rgba::from_hex_alpha(0xFFFFFF, 0),
        );
    }
    canvas.stroke_circle_aa(cx, cy, 13.5, 1.2, border);

    // Crisp question mark hook + stem + dot.
    let w = 1.45;
    canvas.draw_thick_line_aa(cx - 3.6, oy as f32 + 11.2, cx - 2.0, oy as f32 + 8.6, w, glyph);
    canvas.draw_thick_line_aa(cx - 2.0, oy as f32 + 8.6, cx + 1.8, oy as f32 + 8.6, w, glyph);
    canvas.draw_thick_line_aa(cx + 1.8, oy as f32 + 8.6, cx + 3.6, oy as f32 + 10.6, w, glyph);
    canvas.draw_thick_line_aa(cx + 3.6, oy as f32 + 10.6, cx + 3.2, oy as f32 + 13.4, w, glyph);
    canvas.draw_thick_line_aa(cx + 3.2, oy as f32 + 13.4, cx, oy as f32 + 16.0, w, glyph);
    canvas.draw_thick_line_aa(cx, oy as f32 + 16.0, cx, oy as f32 + 19.2, w, glyph);
    canvas.draw_circle_aa(cx, oy as f32 + 23.4, 1.75, glyph);
}

// ============================================================================
// MessageBoxW state machine, geometry, and per-era renderer
// ============================================================================

/// Standard Win32 `MessageBoxW` button combinations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MessageBoxButtons {
    Ok,
    OkCancel,
    AbortRetryIgnore,
    YesNoCancel,
    YesNo,
    RetryCancel,
    CancelTryContinue,
}

impl MessageBoxButtons {
    pub const fn from_u_type(u_type: u32) -> Self {
        match u_type & MB_TYPEMASK {
            MB_OKCANCEL => Self::OkCancel,
            MB_ABORTRETRYIGNORE => Self::AbortRetryIgnore,
            MB_YESNOCANCEL => Self::YesNoCancel,
            MB_YESNO => Self::YesNo,
            MB_RETRYCANCEL => Self::RetryCancel,
            MB_CANCELTRYCONTINUE => Self::CancelTryContinue,
            _ => Self::Ok,
        }
    }

    pub const fn button_defs(self) -> &'static [(u16, &'static str)] {
        match self {
            Self::Ok => &[(IDOK, "OK")],
            Self::OkCancel => &[(IDOK, "OK"), (IDCANCEL, "Cancel")],
            Self::AbortRetryIgnore => &[
                (IDABORT, "Abort"),
                (IDRETRY, "Retry"),
                (IDIGNORE, "Ignore"),
            ],
            Self::YesNoCancel => &[(IDYES, "Yes"), (IDNO, "No"), (IDCANCEL, "Cancel")],
            Self::YesNo => &[(IDYES, "Yes"), (IDNO, "No")],
            Self::RetryCancel => &[(IDRETRY, "Retry"), (IDCANCEL, "Cancel")],
            Self::CancelTryContinue => &[
                (IDCANCEL, "Cancel"),
                (IDTRYAGAIN, "Try Again"),
                (IDCONTINUE, "Continue"),
            ],
        }
    }

    /// True if Escape / window close button is allowed to dismiss this MessageBoxW.
    pub const fn allows_escape(self) -> bool {
        !matches!(self, Self::YesNo | Self::AbortRetryIgnore)
    }

    /// Command ID returned when Escape is pressed on a dismissible MessageBoxW.
    pub const fn escape_result(self) -> Option<u16> {
        match self {
            Self::Ok => Some(IDOK),
            Self::OkCancel
            | Self::YesNoCancel
            | Self::RetryCancel
            | Self::CancelTryContinue => Some(IDCANCEL),
            Self::YesNo | Self::AbortRetryIgnore => None,
        }
    }
}

/// Positioned button within a `MessageBoxW` layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MessageBoxButtonRect {
    pub id: u16,
    pub label: &'static str,
    pub rect: Rect,
}

/// Computed client-space layout for `MessageBoxW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageBoxLayout {
    pub client_rect: Rect,
    pub body_rect: Rect,
    pub footer_rect: Rect,
    pub divider_y: Option<i32>,
    pub icon_rect: Option<Rect>,
    pub text_rect: Rect,
    pub buttons: Vec<MessageBoxButtonRect>,
}

/// Keyboard events handled by `MessageBoxState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MessageBoxKey {
    Enter,
    Space,
    Escape,
    Tab,
    ShiftTab,
    Left,
    Right,
    CtrlC,
    Char(char),
}

/// Input events dispatched to `MessageBoxState::handle_event`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MessageBoxEvent {
    KeyDown(MessageBoxKey),
    MouseMove { x: i32, y: i32 },
    MouseDown { x: i32, y: i32 },
    MouseUp { x: i32, y: i32 },
}

/// Result of dispatching an event to `MessageBoxState`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MessageBoxOutcome {
    None,
    Redraw,
    CopyToClipboard(String),
    Dismissed(u16),
}

/// Complete state machine for Win32 `user32.dll!MessageBoxW`.
// PORT-REF: user32.dll:msgbox.c:MessageBoxWorker
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageBoxState {
    pub era: DialogEra,
    pub caption: String,
    pub text: String,
    pub u_type: u32,
    pub icon: MessageBoxIcon,
    pub buttons: MessageBoxButtons,
    pub default_button_index: usize,
    pub focused_button_index: usize,
    pub hovered_button_index: Option<usize>,
    pub pressed_button_index: Option<usize>,
    pub result: Option<u16>,
}

impl MessageBoxState {
    pub fn new(
        era: DialogEra,
        text: impl Into<String>,
        caption: impl Into<String>,
        u_type: u32,
    ) -> Self {
        let buttons = MessageBoxButtons::from_u_type(u_type);
        let defs = buttons.button_defs();
        let def_idx = match u_type & MB_DEFMASK {
            MB_DEFBUTTON2 => 1,
            MB_DEFBUTTON3 => 2,
            MB_DEFBUTTON4 => 3,
            _ => 0,
        }
        .min(defs.len().saturating_sub(1));

        let raw_caption = caption.into();
        let caption = if raw_caption.is_empty() {
            "Error".to_string()
        } else {
            raw_caption
        };

        Self {
            era,
            caption,
            text: text.into(),
            u_type,
            icon: MessageBoxIcon::from_u_type(u_type),
            buttons,
            default_button_index: def_idx,
            focused_button_index: def_idx,
            hovered_button_index: None,
            pressed_button_index: None,
            result: None,
        }
    }

    /// Compute authentic Windows `MessageBoxW` client dimensions for the message text and buttons.
    pub fn recommended_size(&self) -> (u32, u32) {
        let defs = self.buttons.button_defs();
        let btn_w = 75i32;
        let btn_gap = 8i32;
        let buttons_total_w =
            (defs.len() as i32) * btn_w + (defs.len().saturating_sub(1) as i32) * btn_gap + 32;

        let icon_allowance = if self.icon != MessageBoxIcon::None {
            48
        } else {
            0
        };
        let max_text_w = 400i32;
        let lines = wrap_text_px(&self.text, max_text_w, self.era, false);
        let longest_line_w = lines
            .iter()
            .map(|l| measure_text_for_era(l, self.era, false))
            .max()
            .unwrap_or(120);

        let content_w = (longest_line_w + icon_allowance + 40).max(buttons_total_w);
        let width = content_w.clamp(278, 520) as u32;

        let line_h = 15i32;
        let text_h = (lines.len().max(1) as i32) * line_h;
        let body_min_h = if self.icon != MessageBoxIcon::None {
            72
        } else {
            58
        };
        let body_h = (text_h + 36).max(body_min_h);
        let footer_h = 42i32;
        let height = (body_h + footer_h).clamp(114, 360) as u32;
        (width, height)
    }

    /// Format the authentic Win32 `Ctrl+C` MessageBoxW clipboard summary.
    pub fn format_clipboard_text(&self) -> String {
        let sep = "---------------------------";
        let btns: Vec<&str> = self
            .buttons
            .button_defs()
            .iter()
            .map(|(_, label)| *label)
            .collect();
        format!(
            "{sep}\r\n{caption}\r\n{sep}\r\n{text}\r\n{sep}\r\n{buttons}   \r\n{sep}\r\n",
            sep = sep,
            caption = self.caption,
            text = self.text,
            buttons = btns.join("   "),
        )
    }

    /// Dispatch a keyboard or mouse event and update dialog state.
    pub fn handle_event(
        &mut self,
        event: MessageBoxEvent,
        width: u32,
        height: u32,
    ) -> MessageBoxOutcome {
        let defs = self.buttons.button_defs();
        match event {
            MessageBoxEvent::KeyDown(key) => match key {
                MessageBoxKey::Enter | MessageBoxKey::Space => {
                    let id = defs[self.focused_button_index].0;
                    self.result = Some(id);
                    MessageBoxOutcome::Dismissed(id)
                }
                MessageBoxKey::Escape => {
                    if let Some(id) = self.buttons.escape_result() {
                        self.result = Some(id);
                        MessageBoxOutcome::Dismissed(id)
                    } else {
                        MessageBoxOutcome::None
                    }
                }
                MessageBoxKey::Tab | MessageBoxKey::Right => {
                    self.focused_button_index = (self.focused_button_index + 1) % defs.len();
                    MessageBoxOutcome::Redraw
                }
                MessageBoxKey::ShiftTab | MessageBoxKey::Left => {
                    self.focused_button_index =
                        (self.focused_button_index + defs.len() - 1) % defs.len();
                    MessageBoxOutcome::Redraw
                }
                MessageBoxKey::CtrlC => {
                    MessageBoxOutcome::CopyToClipboard(self.format_clipboard_text())
                }
                MessageBoxKey::Char(ch) => {
                    let upper = ch.to_ascii_uppercase();
                    if let Some((id, _)) = defs
                        .iter()
                        .find(|(_, label)| label.starts_with(upper))
                        .copied()
                    {
                        self.result = Some(id);
                        MessageBoxOutcome::Dismissed(id)
                    } else {
                        MessageBoxOutcome::None
                    }
                }
            },
            MessageBoxEvent::MouseMove { x, y } => {
                let layout = compute_message_box_layout(width, height, self);
                let next_hover = layout
                    .buttons
                    .iter()
                    .position(|b| b.rect.contains_point(x, y));
                if next_hover != self.hovered_button_index {
                    self.hovered_button_index = next_hover;
                    MessageBoxOutcome::Redraw
                } else {
                    MessageBoxOutcome::None
                }
            }
            MessageBoxEvent::MouseDown { x, y } => {
                let layout = compute_message_box_layout(width, height, self);
                if let Some(idx) = layout
                    .buttons
                    .iter()
                    .position(|b| b.rect.contains_point(x, y))
                {
                    self.focused_button_index = idx;
                    self.pressed_button_index = Some(idx);
                    self.hovered_button_index = Some(idx);
                    MessageBoxOutcome::Redraw
                } else {
                    self.pressed_button_index = None;
                    MessageBoxOutcome::None
                }
            }
            MessageBoxEvent::MouseUp { x, y } => {
                let pressed = self.pressed_button_index.take();
                let layout = compute_message_box_layout(width, height, self);
                if let Some(idx) = pressed {
                    if layout
                        .buttons
                        .get(idx)
                        .is_some_and(|b| b.rect.contains_point(x, y))
                    {
                        let id = layout.buttons[idx].id;
                        self.result = Some(id);
                        return MessageBoxOutcome::Dismissed(id);
                    }
                    return MessageBoxOutcome::Redraw;
                }
                MessageBoxOutcome::None
            }
        }
    }
}

/// Compute exact client-space geometry for `MessageBoxW`.
pub fn compute_message_box_layout(
    width: u32,
    height: u32,
    state: &MessageBoxState,
) -> MessageBoxLayout {
    compute_message_box_layout_at_dpi(width, height, state, 96)
}

/// Computes `MessageBoxW` client-space layout scaled to `dpi` (`96/120/144/192`).
pub fn compute_message_box_layout_at_dpi(
    width: u32,
    height: u32,
    state: &MessageBoxState,
    dpi: u32,
) -> MessageBoxLayout {
    let w = width as i32;
    let h = height as i32;
    let client_rect = Rect::new(0, 0, w, h);

    let (btn_w, btn_h) = dialog_button_size_for_dpi(dpi);
    let btn_gap = scale_px_for_dpi(8, dpi).max(4);
    let pad_x = scale_px_for_dpi(18, dpi);
    let pad_top = scale_px_for_dpi(18, dpi);
    let icon_sz = scale_px_for_dpi(32, dpi);
    let footer_h = scale_px_for_dpi(42, dpi).max(btn_h + 12).min(h / 2);
    let footer_y = (h - footer_h).max(0);
    let body_rect = Rect::new(0, 0, w, footer_y);
    let footer_rect = Rect::new(0, footer_y, w, h - footer_y);
    let divider_y = match state.era {
        DialogEra::Win7 | DialogEra::Win10 | DialogEra::Win11 => Some(footer_y),
        DialogEra::Classic | DialogEra::Xp => None,
    };

    let icon_rect = if state.icon != MessageBoxIcon::None {
        Some(Rect::new(pad_x, pad_top, icon_sz, icon_sz))
    } else {
        None
    };

    let text_x = if icon_rect.is_some() {
        pad_x + icon_sz + scale_px_for_dpi(14, dpi)
    } else {
        pad_x
    };
    let text_y = if icon_rect.is_some() {
        scale_px_for_dpi(22, dpi)
    } else {
        pad_top
    };
    let text_rect = Rect::new(
        text_x,
        text_y,
        (w - text_x - pad_x).max(40),
        (footer_y - text_y - scale_px_for_dpi(10, dpi)).max(16),
    );

    let defs = state.buttons.button_defs();
    let total_btn_w =
        (defs.len() as i32) * btn_w + (defs.len().saturating_sub(1) as i32) * btn_gap;
    let margin_x = scale_px_for_dpi(12, dpi);
    let right_margin = scale_px_for_dpi(14, dpi);
    let start_x = match state.era {
        // Classic & XP center buttons in MessageBoxW; Vista/Win7/Win10/Win11 right-align them.
        DialogEra::Classic | DialogEra::Xp => ((w - total_btn_w) / 2).max(margin_x),
        DialogEra::Win7 | DialogEra::Win10 | DialogEra::Win11 => {
            (w - right_margin - total_btn_w).max(margin_x)
        }
    };
    let btn_y = footer_y + (footer_h - btn_h) / 2;

    let mut buttons = Vec::with_capacity(defs.len());
    for (idx, &(id, label)) in defs.iter().enumerate() {
        let bx = start_x + (idx as i32) * (btn_w + btn_gap);
        buttons.push(MessageBoxButtonRect {
            id,
            label,
            rect: Rect::new(bx, btn_y, btn_w, btn_h),
        });
    }

    MessageBoxLayout {
        client_rect,
        body_rect,
        footer_rect,
        divider_y,
        icon_rect,
        text_rect,
        buttons,
    }
}

/// Render a pixel-accurate `MessageBoxW` client area into an RGBA32 buffer.
// PORT-REF: user32.dll:msgbox.c:SoftModalMessageBox
pub fn render_message_box_rgba32(state: &MessageBoxState, width: u32, height: u32) -> Vec<u8> {
    let theme = DialogTheme::for_era(state.era);
    let body_bg = DialogTheme::message_body_bg(state.era);
    let layout = compute_message_box_layout(width, height, state);
    let mut canvas = Canvas::new(width, height, body_bg);

    canvas.fill_rect(layout.footer_rect, theme.footer_bg);
    if let Some(dy) = layout.divider_y {
        canvas.draw_hline(0, dy, width as i32, theme.divider);
    }

    if let Some(icon_r) = layout.icon_rect {
        draw_mb_icon_32x32(&mut canvas, icon_r.x, icon_r.y, state.icon, state.era);
    }

    canvas.draw_text_wrapped_for_era(
        layout.text_rect,
        &state.text,
        theme.text_primary,
        state.era,
        15,
    );

    for (idx, btn) in layout.buttons.iter().enumerate() {
        let visual = if state.pressed_button_index == Some(idx) {
            PushButtonVisualState::Pressed
        } else if state.hovered_button_index == Some(idx) {
            PushButtonVisualState::Hover
        } else {
            PushButtonVisualState::Normal
        };
        let is_default = idx == state.default_button_index || idx == state.focused_button_index;
        let focused = idx == state.focused_button_index;
        canvas.draw_push_button_ex(btn.rect, btn.label, state.era, visual, is_default, focused);
    }

    canvas.into_pixels()
}

// ============================================================================
// Run Dialog (Win+R) autocomplete history & .exe / .cpl / .msc target resolver
// ============================================================================

/// Built-in Windows executables, Control Panel applets (`.cpl`), and MMC snap-ins (`.msc`)
/// offered by Run Dialog autocomplete after user MRU entries.
pub const BUILTIN_RUN_AUTOCOMPLETE_COMMANDS: &[&str] = &[
    // Standard executables (.exe)
    "cmd.exe",
    "notepad.exe",
    "explorer.exe",
    "calc.exe",
    "mspaint.exe",
    "taskmgr.exe",
    "regedit.exe",
    "control.exe",
    "winver.exe",
    "powershell.exe",
    "mstsc.exe",
    "msconfig.exe",
    "dxdiag.exe",
    "charmap.exe",
    "magnify.exe",
    "osk.exe",
    "cleanmgr.exe",
    "rstrui.exe",
    "sndvol32.exe",
    "write.exe",
    // Control Panel applets (.cpl)
    "appwiz.cpl",
    "desk.cpl",
    "ncpa.cpl",
    "sysdm.cpl",
    "timedate.cpl",
    "inetcpl.cpl",
    "mmsys.cpl",
    "powercfg.cpl",
    "firewall.cpl",
    "main.cpl",
    "intl.cpl",
    "hdwwiz.cpl",
    "nusrmgr.cpl",
    "wscui.cpl",
    // Microsoft Management Console snap-ins (.msc)
    "services.msc",
    "eventvwr.msc",
    "devmgmt.msc",
    "diskmgmt.msc",
    "compmgmt.msc",
    "gpedit.msc",
    "secpol.msc",
    "lusrmgr.msc",
    "perfmon.msc",
    "taskschd.msc",
    "fsmgmt.msc",
    "certmgr.msc",
    "wmimgmt.msc",
    "rsop.msc",
];

/// Inline autocomplete suggestion for the Win+R `IDD_COMMAND` edit control.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunAutocompleteMatch {
    /// Complete suggested command string.
    pub full_text: String,
    /// Byte length of the user-typed prefix.
    pub prefix_len: usize,
    /// Uncommitted suffix to display highlighted after the caret.
    pub suffix: String,
    /// True when matched from the user's `RunMRU` history rather than built-in system entries.
    pub from_mru: bool,
}

/// Authentic Windows `RunMRU` history + `SHAutoComplete` suggestion engine for Win+R.
// PORT-REF: shell32.dll:rundlg.cpp:FillListWithMRUList
// PORT-REF: shell32.dll:rundlg.cpp:AddPathToMRUList
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunAutocompleteHistory {
    entries: Vec<String>,
    max_entries: usize,
}

impl Default for RunAutocompleteHistory {
    fn default() -> Self {
        Self::with_defaults()
    }
}

impl RunAutocompleteHistory {
    pub fn empty() -> Self {
        Self {
            entries: Vec::new(),
            max_entries: MAX_RUN_MRU,
        }
    }

    pub fn with_defaults() -> Self {
        let entries = DEFAULT_RUN_MRU
            .iter()
            .take(MAX_RUN_MRU)
            .map(|s| (*s).to_string())
            .collect();
        Self {
            entries,
            max_entries: MAX_RUN_MRU,
        }
    }

    pub fn from_entries<I, S>(iter: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut hist = Self::empty();
        let collected: Vec<String> = iter.into_iter().map(Into::into).collect();
        for item in collected.into_iter().rev() {
            hist.record(&item);
        }
        hist
    }

    pub fn entries(&self) -> &[String] {
        &self.entries
    }

    /// Record an executed command at the front of `RunMRU` (case-insensitive dedup, max 26).
    pub fn record(&mut self, command: &str) {
        let trimmed = command.trim();
        if trimmed.is_empty() {
            return;
        }
        self.entries
            .retain(|existing| !existing.eq_ignore_ascii_case(trimmed));
        self.entries.insert(0, trimmed.to_string());
        if self.entries.len() > self.max_entries {
            self.entries.truncate(self.max_entries);
        }
    }

    /// Return the best inline autocomplete match for `prefix` (MRU first, then built-in system commands).
    pub fn suggest_inline(&self, prefix: &str) -> Option<RunAutocompleteMatch> {
        let trimmed_start = prefix.trim_start();
        if trimmed_start.is_empty() {
            return None;
        }
        let prefix_lower = trimmed_start.to_ascii_lowercase();

        for entry in &self.entries {
            if entry.len() > trimmed_start.len()
                && entry.to_ascii_lowercase().starts_with(&prefix_lower)
            {
                let suffix = entry[trimmed_start.len()..].to_string();
                return Some(RunAutocompleteMatch {
                    full_text: entry.clone(),
                    prefix_len: trimmed_start.len(),
                    suffix,
                    from_mru: true,
                });
            }
        }

        for &builtin in BUILTIN_RUN_AUTOCOMPLETE_COMMANDS {
            if builtin.len() > trimmed_start.len()
                && builtin.to_ascii_lowercase().starts_with(&prefix_lower)
            {
                let suffix = builtin[trimmed_start.len()..].to_string();
                return Some(RunAutocompleteMatch {
                    full_text: builtin.to_string(),
                    prefix_len: trimmed_start.len(),
                    suffix,
                    from_mru: false,
                });
            }
        }

        None
    }

    /// Return all matching MRU + built-in `.exe`/`.cpl`/`.msc` entries for a prefix, deduplicated.
    pub fn matching_entries(&self, prefix: &str) -> Vec<String> {
        let needle = prefix.trim().to_ascii_lowercase();
        let mut results = Vec::new();
        for entry in &self.entries {
            if needle.is_empty() || entry.to_ascii_lowercase().starts_with(&needle) {
                results.push(entry.clone());
            }
        }
        for &builtin in BUILTIN_RUN_AUTOCOMPLETE_COMMANDS {
            if !needle.is_empty()
                && builtin.to_ascii_lowercase().starts_with(&needle)
                && !results
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(builtin))
            {
                results.push(builtin.to_string());
            }
        }
        results
    }

    /// Export to Windows `RunMRU` registry layout: `(MRUList, [('a', "cmd\\1"), ...])`.
    pub fn export_mru_registry(&self) -> (String, Vec<(char, String)>) {
        let mut mru_list = String::new();
        let mut values = Vec::new();
        for (idx, entry) in self.entries.iter().take(MAX_RUN_MRU).enumerate() {
            let slot = (b'a' + idx as u8) as char;
            mru_list.push(slot);
            values.push((slot, format!("{}\\1", entry)));
        }
        (mru_list, values)
    }
}

/// Classification of a resolved Win+R launch target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunLaunchKind {
    /// Any `.exe`, `.com`, `.bat`, `.cmd`, or bare executable name.
    Executable { image_path: String, args: String },
    /// Any Control Panel applet (`.cpl`) hosted via `rundll32.exe shell32.dll,Control_RunDLL`.
    ControlPanelApplet {
        cpl_path: String,
        applet_args: String,
        host_command: String,
    },
    /// Any Microsoft Management Console snap-in (`.msc`) hosted via `mmc.exe`.
    ManagementConsoleSnapin {
        msc_path: String,
        args: String,
        host_command: String,
    },
    /// Directory, drive root, or UNC share opened in Explorer.
    ShellFolder { path: String },
    /// Web or shell URI (`http://`, `https://`, `mailto:`, `ftp://`, `ms-settings:`).
    Url { url: String },
}

/// Fully parsed and resolved Win+R launch target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunLaunchTarget {
    pub raw_input: String,
    pub expanded_input: String,
    pub kind: RunLaunchKind,
}

/// Errors returned by `resolve_run_command`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunLaunchError {
    EmptyCommand,
    InvalidSyntax(String),
}

/// Expand standard Windows environment variables inside a Win+R command string.
pub fn expand_windows_env_vars(input: &str) -> String {
    let vars: &[(&str, &str)] = &[
        ("%windir%", "C:\\WINDOWS"),
        ("%systemroot%", "C:\\WINDOWS"),
        ("%systemdrive%", "C:"),
        ("%comspec%", "C:\\WINDOWS\\system32\\cmd.exe"),
        ("%programfiles%", "C:\\Program Files"),
        ("%userprofile%", "C:\\Documents and Settings\\Darcy"),
        ("%appdata%", "C:\\Documents and Settings\\Darcy\\Application Data"),
        ("%localappdata%", "C:\\Documents and Settings\\Darcy\\Local Settings\\Application Data"),
        ("%temp%", "C:\\WINDOWS\\Temp"),
        ("%tmp%", "C:\\WINDOWS\\Temp"),
    ];

    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if let Some(rel_end) = input[i + 1..].find('%') {
                let end = i + 1 + rel_end;
                let token = &input[i..=end];
                if let Some((_, val)) = vars.iter().find(|(k, _)| k.eq_ignore_ascii_case(token)) {
                    out.push_str(val);
                    i = end + 1;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Split a Windows command line into `(program_token, remaining_args)`, honoring double quotes.
pub fn split_windows_command_line(cmd: &str) -> Result<(String, String), RunLaunchError> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return Err(RunLaunchError::EmptyCommand);
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let Some(end_quote) = rest.find('"') else {
            return Err(RunLaunchError::InvalidSyntax(
                "Unterminated double quote in command".to_string(),
            ));
        };
        let prog = rest[..end_quote].trim().to_string();
        if prog.is_empty() {
            return Err(RunLaunchError::EmptyCommand);
        }
        let args = rest[end_quote + 1..].trim().to_string();
        return Ok((prog, args));
    }

    if let Some(space_idx) = trimmed.find(char::is_whitespace) {
        let prog = trimmed[..space_idx].to_string();
        let args = trimmed[space_idx..].trim().to_string();
        Ok((prog, args))
    } else {
        Ok((trimmed.to_string(), String::new()))
    }
}

/// Resolve any Win+R command line (`.exe`, `.cpl`, `.msc`, bare command, folder, or URL).
// PORT-REF: shell32.dll:rundlg.cpp:OKPushed
pub fn resolve_run_command(raw: &str) -> Result<RunLaunchTarget, RunLaunchError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(RunLaunchError::EmptyCommand);
    }
    let expanded = expand_windows_env_vars(trimmed);
    let lower = expanded.to_ascii_lowercase();

    // URL / URI schemes.
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("ftp://")
        || lower.starts_with("mailto:")
        || lower.starts_with("ms-settings:")
        || lower.starts_with("shell:")
    {
        return Ok(RunLaunchTarget {
            raw_input: trimmed.to_string(),
            expanded_input: expanded.clone(),
            kind: RunLaunchKind::Url { url: expanded },
        });
    }

    // Folder / drive root / UNC share shortcuts.
    if expanded == "."
        || expanded == ".."
        || expanded.starts_with("\\\\")
        || expanded.ends_with('\\')
        || (expanded.len() == 2 && expanded.as_bytes()[1] == b':')
    {
        return Ok(RunLaunchTarget {
            raw_input: trimmed.to_string(),
            expanded_input: expanded.clone(),
            kind: RunLaunchKind::ShellFolder { path: expanded },
        });
    }

    let (token, args) = split_windows_command_line(&expanded)?;
    let token_lower = token.to_ascii_lowercase();

    // Any Control Panel applet (.cpl).
    if token_lower.ends_with(".cpl") {
        let cpl_path = qualify_system32_if_bare(&token);
        let host_command = if args.is_empty() {
            format!("C:\\WINDOWS\\system32\\rundll32.exe shell32.dll,Control_RunDLL {}", cpl_path)
        } else {
            format!(
                "C:\\WINDOWS\\system32\\rundll32.exe shell32.dll,Control_RunDLL {},{}",
                cpl_path, args
            )
        };
        return Ok(RunLaunchTarget {
            raw_input: trimmed.to_string(),
            expanded_input: expanded,
            kind: RunLaunchKind::ControlPanelApplet {
                cpl_path,
                applet_args: args,
                host_command,
            },
        });
    }

    // Any Microsoft Management Console snap-in (.msc).
    if token_lower.ends_with(".msc") {
        let msc_path = qualify_system32_if_bare(&token);
        let host_command = if args.is_empty() {
            format!("C:\\WINDOWS\\system32\\mmc.exe \"{}\"", msc_path)
        } else {
            format!("C:\\WINDOWS\\system32\\mmc.exe \"{}\" {}", msc_path, args)
        };
        return Ok(RunLaunchTarget {
            raw_input: trimmed.to_string(),
            expanded_input: expanded,
            kind: RunLaunchKind::ManagementConsoleSnapin {
                msc_path,
                args,
                host_command,
            },
        });
    }

    // Any explicit executable / script (.exe, .com, .bat, .cmd) or bare command name.
    let has_exec_ext = token_lower.ends_with(".exe")
        || token_lower.ends_with(".com")
        || token_lower.ends_with(".bat")
        || token_lower.ends_with(".cmd");

    let image_path = if has_exec_ext {
        qualify_system32_if_bare(&token)
    } else if token.contains('\\') || token.contains('/') || token.contains(':') {
        // Explicit path without a recognized executable extension: treat as folder if no dot in last segment.
        let last_seg = token.rsplit(['\\', '/']).next().unwrap_or(&token);
        if !last_seg.contains('.') {
            return Ok(RunLaunchTarget {
                raw_input: trimmed.to_string(),
                expanded_input: expanded,
                kind: RunLaunchKind::ShellFolder { path: token },
            });
        }
        token
    } else {
        format!("C:\\WINDOWS\\system32\\{}.exe", token)
    };

    Ok(RunLaunchTarget {
        raw_input: trimmed.to_string(),
        expanded_input: expanded,
        kind: RunLaunchKind::Executable { image_path, args },
    })
}

fn qualify_system32_if_bare(token: &str) -> String {
    if token.contains('\\') || token.contains('/') || token.contains(':') {
        token.to_string()
    } else {
        format!("C:\\WINDOWS\\system32\\{}", token)
    }
}

/// Construct the authentic Windows Run error `MessageBoxW` when a command cannot be found.
pub fn format_run_not_found_message_box(command: &str, era: DialogEra) -> MessageBoxState {
    let text = format!(
        "Windows cannot find '{}'. Make sure you typed the name correctly, and then try again.",
        command.trim()
    );
    MessageBoxState::new(era, text, command.trim(), MB_OK | MB_ICONERROR)
}

/// Render the upgraded Win+R Run Dialog with per-era typography, crisp 1px chrome,
/// inline autocomplete ghost highlight, and drop-shadowed MRU dropdown.
pub fn render_run_dialog_chrome_rgba32(
    state: &RunDialogState,
    history: Option<&RunAutocompleteHistory>,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let theme = DialogTheme::for_era(state.era);
    let layout = compute_run_dialog_layout(width, height, state);
    let mut canvas = Canvas::new(width, height, theme.dialog_bg);

    if matches!(state.era, DialogEra::Win11) {
        canvas.fill_rect(layout.footer_rect, theme.footer_bg);
        canvas.draw_hline(0, layout.footer_rect.y, width as i32, theme.divider);
    }

    draw_run_dialog_icon_32x32(&mut canvas, layout.icon_rect.x, layout.icon_rect.y, state.era);

    canvas.draw_text_wrapped_for_era(
        layout.prompt_rect,
        &state.prompt,
        theme.text_primary,
        state.era,
        13,
    );
    canvas.draw_text_for_era(
        layout.open_label_rect.x,
        layout.open_label_rect.y,
        RUN_DLG_OPEN_LABEL,
        theme.text_primary,
        state.era,
        false,
    );

    // Combobox frame.
    let combo_r = layout.combo_rect;
    let combo_focused = state.focused_control == RunControlId::ComboBox;
    match state.era {
        DialogEra::Classic => {
            canvas.fill_rect(combo_r, theme.edit_bg);
            canvas.draw_bevel_sunken(
                combo_r,
                theme.bevel_light,
                theme.bevel_shadow,
                theme.bevel_dark,
            );
        }
        DialogEra::Win11 => {
            canvas.fill_rounded_rect(combo_r, 3, theme.edit_bg);
            let border = if combo_focused {
                theme.edit_focus_border
            } else {
                theme.edit_border
            };
            canvas.stroke_rounded_rect(combo_r, 3, border);
            if combo_focused {
                canvas.draw_hline(
                    combo_r.x + 2,
                    combo_r.bottom() - 2,
                    combo_r.w - 4,
                    theme.edit_focus_border,
                );
            }
        }
        _ => {
            canvas.fill_rect(combo_r, theme.edit_bg);
            let border = if combo_focused {
                theme.edit_focus_border
            } else {
                theme.edit_border
            };
            canvas.stroke_rect(combo_r, border);
        }
    }

    // Edit text + inline autocomplete ghost selection when cursor is at end.
    let text_rect = Rect::new(
        layout.combo_edit_rect.x + 4,
        layout.combo_edit_rect.y,
        (layout.combo_edit_rect.w - 8).max(8),
        layout.combo_edit_rect.h,
    );
    canvas.draw_text_clipped_for_era(text_rect, &state.input, theme.text_primary, state.era, false);

    let typed_w = measure_text_for_era(&state.input, state.era, false);
    if combo_focused
        && !state.dropdown_open
        && state.browse_picker.is_none()
        && state.cursor_pos == state.input.chars().count()
    {
        if let Some(suggestion) = history.and_then(|h| h.suggest_inline(&state.input)) {
            let suffix_x = text_rect.x + typed_w + 1;
            let suffix_w = measure_text_for_era(&suggestion.suffix, state.era, false);
            let avail_w = (text_rect.right() - suffix_x).max(0);
            if avail_w > 4 {
                let sel_rect = Rect::new(
                    suffix_x,
                    text_rect.y + 2,
                    suffix_w.min(avail_w),
                    (text_rect.h - 4).max(8),
                );
                canvas.fill_rect(sel_rect, theme.highlight_bg);
                canvas.draw_text_clipped_for_era(
                    sel_rect,
                    &suggestion.suffix,
                    theme.highlight_text,
                    state.era,
                    false,
                );
            }
        }
    }

    // Caret inside edit box.
    if combo_focused && !state.dropdown_open && state.browse_picker.is_none() {
        let prefix: String = state.input.chars().take(state.cursor_pos).collect();
        let caret_x = text_rect.x + measure_text_for_era(&prefix, state.era, false);
        if caret_x < text_rect.right() {
            canvas.draw_vline(
                caret_x,
                text_rect.y + 3,
                (text_rect.h - 6).max(6),
                theme.text_primary,
            );
        }
    }

    // Combo dropdown button.
    let arrow = layout.combo_arrow_rect;
    match state.era {
        DialogEra::Classic => {
            let inner = arrow.inset(2, 2);
            canvas.fill_rect(inner, theme.button_bg_top);
            canvas.draw_bevel_raised(
                inner,
                theme.bevel_light,
                theme.bevel_shadow,
                theme.bevel_dark,
            );
        }
        DialogEra::Xp => {
            let inner = arrow.inset(1, 1);
            canvas.fill_vgradient(
                inner,
                Rgba::from_hex(0xDCE7FD),
                Rgba::from_hex(0xB6C9F7),
            );
            canvas.stroke_rect(inner, Rgba::from_hex(0x7F9DB9));
        }
        DialogEra::Win7 => {
            let inner = arrow.inset(1, 1);
            canvas.fill_vgradient(
                inner,
                Rgba::from_hex(0xF6F6F6),
                Rgba::from_hex(0xE0E0E0),
            );
            canvas.draw_vline(inner.x, inner.y, inner.h, theme.edit_border);
        }
        DialogEra::Win10 | DialogEra::Win11 => {
            let inner = arrow.inset(1, 1);
            canvas.fill_rect(inner, theme.edit_bg);
        }
    }
    let cx = arrow.x + arrow.w / 2;
    let cy = arrow.y + arrow.h / 2 - 1;
    for row in 0..4 {
        let half = 3 - row;
        canvas.draw_hline(cx - half, cy + row, half * 2 + 1, theme.text_primary);
    }

    // Pushbuttons.
    canvas.draw_push_button(
        layout.ok_btn_rect,
        RUN_DLG_OK,
        state.era,
        state.is_ok_enabled(),
        true,
        state.focused_control == RunControlId::OkButton,
    );
    canvas.draw_push_button(
        layout.cancel_btn_rect,
        RUN_DLG_CANCEL,
        state.era,
        true,
        false,
        state.focused_control == RunControlId::CancelButton,
    );
    canvas.draw_push_button(
        layout.browse_btn_rect,
        RUN_DLG_BROWSE,
        state.era,
        true,
        false,
        state.focused_control == RunControlId::BrowseButton,
    );

    // MRU dropdown with soft drop shadow.
    if let Some(drop_r) = layout.dropdown_rect {
        if !matches!(state.era, DialogEra::Classic) {
            canvas.draw_drop_shadow(drop_r, 3);
        }
        canvas.fill_rect(drop_r, theme.edit_bg);
        canvas.stroke_rect(drop_r, theme.edit_border);
        let active = state.dropdown_hover_index.or(state.mru_index);
        for (idx, r) in layout.dropdown_item_rects.iter().enumerate() {
            let Some(entry) = state.mru_list.get(idx) else {
                break;
            };
            let selected = active == Some(idx);
            if selected {
                canvas.fill_rect(*r, theme.highlight_bg);
            }
            let fg = if selected {
                theme.highlight_text
            } else {
                theme.text_primary
            };
            let item_r = Rect::new(r.x + 4, r.y, (r.w - 8).max(8), r.h);
            canvas.draw_text_clipped_for_era(item_r, entry, fg, state.era, false);
        }
    }

    canvas.into_pixels()
}

/// Crisp per-era 32x32 Run Dialog icon (`IDI_RUNDLG`: launching application window + motion streaks).
fn draw_run_dialog_icon_32x32(canvas: &mut Canvas, ox: i32, oy: i32, era: DialogEra) {
    let (title_l, title_r, frame, streak_hi, streak_lo) = match era {
        DialogEra::Classic => (
            Rgba::from_hex(0x000080),
            Rgba::from_hex(0x1084D0),
            Rgba::from_hex(0x404040),
            Rgba::from_hex(0x008080),
            Rgba::from_hex(0x00C0C0),
        ),
        DialogEra::Xp => (
            Rgba::from_hex(0x0054E3),
            Rgba::from_hex(0x3D95FF),
            Rgba::from_hex(0x003C74),
            Rgba::from_hex(0xFF9900),
            Rgba::from_hex(0xFFD24D),
        ),
        DialogEra::Win7 => (
            Rgba::from_hex(0x2B74C7),
            Rgba::from_hex(0x7EC0FA),
            Rgba::from_hex(0x2F5E8E),
            Rgba::from_hex(0x33A1FF),
            Rgba::from_hex(0x9ED6FF),
        ),
        DialogEra::Win10 => (
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x005A9E),
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x50A8F0),
        ),
        DialogEra::Win11 => (
            Rgba::from_hex(0x0067C0),
            Rgba::from_hex(0x2899F5),
            Rgba::from_hex(0x004E93),
            Rgba::from_hex(0x0078D4),
            Rgba::from_hex(0x60CDFF),
        ),
    };

    // Motion launch streaks on the left.
    for row in 0..3 {
        let y = oy + 10 + row * 6;
        let w = 8 - row;
        canvas.draw_hline(ox + 1, y, w, streak_hi);
        canvas.draw_hline(ox + 2, y + 1, w - 1, streak_lo);
    }

    // Mini application window on the right.
    let win_r = Rect::new(ox + 9, oy + 4, 21, 22);
    if !matches!(era, DialogEra::Classic) {
        canvas.draw_drop_shadow(win_r, 2);
    }
    canvas.fill_rect(win_r, Rgba::from_hex(0xFFFFFF));
    canvas.stroke_rect(win_r, frame);

    let title_r_rect = Rect::new(win_r.x + 1, win_r.y + 1, win_r.w - 2, 5);
    canvas.fill_hgradient(title_r_rect, title_l, title_r);
    // Tiny window caption buttons.
    canvas.fill_rect(
        Rect::new(title_r_rect.right() - 4, title_r_rect.y + 1, 3, 3),
        Rgba::from_hex(0xE81123),
    );
    canvas.fill_rect(
        Rect::new(title_r_rect.right() - 8, title_r_rect.y + 1, 3, 3),
        Rgba::from_hex(0xECE9D8),
    );

    // Subtle interior lines representing active app content.
    canvas.draw_hline(win_r.x + 3, win_r.y + 9, win_r.w - 6, Rgba::from_hex(0xC8D2DC));
    canvas.draw_hline(win_r.x + 3, win_r.y + 13, win_r.w - 9, Rgba::from_hex(0xD8E0E8));
    canvas.draw_hline(win_r.x + 3, win_r.y + 17, win_r.w - 7, Rgba::from_hex(0xC8D2DC));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editions_map_to_expected_eras() {
        assert_eq!(WindowsEdition::Win95.era(), DialogEra::Classic);
        assert_eq!(WindowsEdition::Win98.era(), DialogEra::Classic);
        assert_eq!(WindowsEdition::WinMe.era(), DialogEra::Classic);
        assert_eq!(WindowsEdition::WinNt4.era(), DialogEra::Classic);
        assert_eq!(WindowsEdition::Win2000.era(), DialogEra::Classic);
        assert_eq!(WindowsEdition::WinXp.era(), DialogEra::Xp);
        assert_eq!(WindowsEdition::Win7.era(), DialogEra::Win7);
        assert_eq!(WindowsEdition::Win81.era(), DialogEra::Win10);
        assert_eq!(WindowsEdition::Win10.era(), DialogEra::Win10);
        assert_eq!(WindowsEdition::Win11.era(), DialogEra::Win11);
    }

    #[test]
    fn run_dialog_and_winver_render_buffers_have_exact_size() {
        let run_state = RunDialogState::new(DialogEra::Xp);
        let run_buf = render_run_dialog_rgba32(
            &run_state,
            RUN_DLG_DEFAULT_WIDTH,
            RUN_DLG_DEFAULT_HEIGHT,
        );
        assert_eq!(
            run_buf.len(),
            (RUN_DLG_DEFAULT_WIDTH * RUN_DLG_DEFAULT_HEIGHT * 4) as usize
        );

        let winver_state = WinverDialogState::new(WindowsEdition::WinXp);
        let winver_buf = render_winver_dialog_rgba32(
            &winver_state,
            WINVER_DEFAULT_WIDTH,
            WINVER_DEFAULT_HEIGHT,
        );
        assert_eq!(
            winver_buf.len(),
            (WINVER_DEFAULT_WIDTH * WINVER_DEFAULT_HEIGHT * 4) as usize
        );
    }

    #[test]
    fn mb_icons_32x32_render_distinct_crisp_per_era_and_variant() {
        let mut seen_by_icon = Vec::new();
        for icon in MessageBoxIcon::ALL_VISIBLE {
            let mut era_buffers = Vec::new();
            for era in DialogEra::ALL {
                let buf = render_mb_icon_32x32_rgba32(icon, era);
                assert_eq!(buf.len(), 32 * 32 * 4);
                let opaque_pixels = buf.chunks_exact(4).filter(|px| px[3] > 200).count();
                assert!(
                    opaque_pixels > 250,
                    "icon {:?} in era {:?} should have rich pixel coverage, got {}",
                    icon,
                    era,
                    opaque_pixels
                );
                era_buffers.push((era, buf));
            }
            for i in 0..era_buffers.len() {
                for j in (i + 1)..era_buffers.len() {
                    assert_ne!(
                        era_buffers[i].1, era_buffers[j].1,
                        "icon {:?} must differ between {:?} and {:?}",
                        icon, era_buffers[i].0, era_buffers[j].0
                    );
                }
            }
            seen_by_icon.push((icon, era_buffers[1].1.clone()));
        }

        // All four visible icon types must be distinct in the same era.
        for i in 0..seen_by_icon.len() {
            for j in (i + 1)..seen_by_icon.len() {
                assert_ne!(
                    seen_by_icon[i].1, seen_by_icon[j].1,
                    "icons {:?} and {:?} must be visually distinct",
                    seen_by_icon[i].0, seen_by_icon[j].0
                );
            }
        }
    }

    #[test]
    fn mb_icon_color_signatures_match_windows_semantics() {
        // Error icon center-left should be predominantly red in Win10.
        let mut err = Canvas::new(32, 32, Rgba::new(0, 0, 0, 0));
        draw_mb_icon_32x32(&mut err, 0, 0, MessageBoxIcon::Error, DialogEra::Win10);
        let p = err.pixel_at(8, 16).unwrap();
        assert!(p.r > 180 && p.g < 60 && p.b < 60, "expected red error pixel, got {:?}", p);

        // Warning icon lower-left interior should be predominantly yellow/amber in Win10.
        let mut warn = Canvas::new(32, 32, Rgba::new(0, 0, 0, 0));
        draw_mb_icon_32x32(&mut warn, 0, 0, MessageBoxIcon::Warning, DialogEra::Win10);
        let p = warn.pixel_at(10, 22).unwrap();
        assert!(p.r > 200 && p.g > 150 && p.b < 50, "expected yellow warning pixel, got {:?}", p);

        // Information icon should be predominantly blue in Win10.
        let mut info = Canvas::new(32, 32, Rgba::new(0, 0, 0, 0));
        draw_mb_icon_32x32(&mut info, 0, 0, MessageBoxIcon::Information, DialogEra::Win10);
        let p = info.pixel_at(8, 16).unwrap();
        assert!(p.b > 180 && p.r < 40, "expected blue info pixel, got {:?}", p);
    }

    #[test]
    fn message_box_buttons_layout_and_keyboard_interactions() {
        let mut mb = MessageBoxState::new(
            DialogEra::Win7,
            "Do you want to save changes to Untitled?",
            "Notepad",
            MB_YESNOCANCEL | MB_ICONWARNING | MB_DEFBUTTON2,
        );
        assert_eq!(mb.icon, MessageBoxIcon::Warning);
        assert_eq!(mb.buttons, MessageBoxButtons::YesNoCancel);
        assert_eq!(mb.default_button_index, 1);
        assert_eq!(mb.focused_button_index, 1);

        let (w, h) = mb.recommended_size();
        let layout = compute_message_box_layout(w, h, &mb);
        assert_eq!(layout.buttons.len(), 3);
        assert!(layout.icon_rect.is_some());
        assert_eq!(layout.icon_rect.unwrap().w, 32);
        assert_eq!(layout.icon_rect.unwrap().h, 32);
        assert!(layout.divider_y.is_some());

        // Tab moves focus from No (1) to Cancel (2), Enter dismisses with IDCANCEL.
        assert_eq!(
            mb.handle_event(MessageBoxEvent::KeyDown(MessageBoxKey::Tab), w, h),
            MessageBoxOutcome::Redraw
        );
        assert_eq!(mb.focused_button_index, 2);
        assert_eq!(
            mb.handle_event(MessageBoxEvent::KeyDown(MessageBoxKey::Enter), w, h),
            MessageBoxOutcome::Dismissed(IDCANCEL)
        );
        assert_eq!(mb.result, Some(IDCANCEL));

        // Ctrl+C returns authentic Windows MessageBox clipboard format.
        let clip = mb.format_clipboard_text();
        assert!(clip.contains("Notepad"));
        assert!(clip.contains("Do you want to save changes to Untitled?"));
        assert!(clip.contains("Yes   No   Cancel"));
    }

    #[test]
    fn message_box_escape_and_mouse_click_behavior() {
        // MB_YESNO ignores Escape (authentic Win32 behavior).
        let mut yesno = MessageBoxState::new(DialogEra::Xp, "Proceed?", "Confirm", MB_YESNO | MB_ICONQUESTION);
        let (w, h) = yesno.recommended_size();
        assert_eq!(
            yesno.handle_event(MessageBoxEvent::KeyDown(MessageBoxKey::Escape), w, h),
            MessageBoxOutcome::None
        );

        // Clicking Yes button dismisses with IDYES.
        let layout = compute_message_box_layout(w, h, &yesno);
        let yes_r = layout.buttons[0].rect;
        let cx = yes_r.x + yes_r.w / 2;
        let cy = yes_r.y + yes_r.h / 2;
        assert_eq!(
            yesno.handle_event(MessageBoxEvent::MouseDown { x: cx, y: cy }, w, h),
            MessageBoxOutcome::Redraw
        );
        assert_eq!(
            yesno.handle_event(MessageBoxEvent::MouseUp { x: cx, y: cy }, w, h),
            MessageBoxOutcome::Dismissed(IDYES)
        );

        // MB_OK dismisses with IDOK on Escape.
        let mut ok_only = MessageBoxState::new(DialogEra::Win11, "Done.", "Info", MB_OK | MB_ICONINFORMATION);
        let (ow, oh) = ok_only.recommended_size();
        assert_eq!(
            ok_only.handle_event(MessageBoxEvent::KeyDown(MessageBoxKey::Escape), ow, oh),
            MessageBoxOutcome::Dismissed(IDOK)
        );
    }

    #[test]
    fn message_box_renders_distinct_frames_across_all_eras() {
        let mut frames = Vec::new();
        for era in DialogEra::ALL {
            let mb = MessageBoxState::new(
                era,
                "The operation completed successfully.",
                "vibeOS",
                MB_OKCANCEL | MB_ICONINFORMATION,
            );
            let buf = render_message_box_rgba32(&mb, 340, 140);
            assert_eq!(buf.len(), 340 * 140 * 4);
            frames.push((era, buf));
        }
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(
                    frames[i].1, frames[j].1,
                    "MessageBoxW frames must differ between {:?} and {:?}",
                    frames[i].0, frames[j].0
                );
            }
        }
    }

    #[test]
    fn run_autocomplete_history_mru_dedup_cap_and_suggestions() {
        let mut hist = RunAutocompleteHistory::with_defaults();
        hist.record("services.msc");
        assert_eq!(hist.entries()[0], "services.msc");

        // Case-insensitive dedup promotes existing entry without growing length.
        let len_before = hist.entries().len();
        hist.record("SERVICES.MSC");
        assert_eq!(hist.entries().len(), len_before);
        assert_eq!(hist.entries()[0], "SERVICES.MSC");

        // Inline autocomplete prefers MRU over built-in entries.
        let m = hist.suggest_inline("serv").unwrap();
        assert_eq!(m.full_text, "SERVICES.MSC");
        assert_eq!(m.suffix, "ICES.MSC");
        assert!(m.from_mru);

        // Falls back to built-in .cpl and .msc commands when not in MRU.
        let cpl = hist.suggest_inline("appw").unwrap();
        assert_eq!(cpl.full_text, "appwiz.cpl");
        assert!(!cpl.from_mru);

        let msc = hist.suggest_inline("devm").unwrap();
        assert_eq!(msc.full_text, "devmgmt.msc");
        assert!(!msc.from_mru);

        // Enforces 26-entry RunMRU cap and exports authentic a..z registry entries.
        for i in 0..35 {
            hist.record(&format!("tool{}.exe", i));
        }
        assert_eq!(hist.entries().len(), MAX_RUN_MRU);
        let (mru_list, reg_vals) = hist.export_mru_registry();
        assert_eq!(mru_list.len(), MAX_RUN_MRU);
        assert_eq!(reg_vals.len(), MAX_RUN_MRU);
        assert_eq!(reg_vals[0].0, 'a');
        assert!(reg_vals[0].1.ends_with("\\1"));
    }

    #[test]
    fn resolve_run_command_supports_any_exe_cpl_msc_env_and_url() {
        // Bare executable name.
        let r = resolve_run_command("notepad C:\\boot.ini").unwrap();
        assert_eq!(
            r.kind,
            RunLaunchKind::Executable {
                image_path: "C:\\WINDOWS\\system32\\notepad.exe".to_string(),
                args: "C:\\boot.ini".to_string(),
            }
        );

        // Quoted arbitrary .exe with arguments.
        let r = resolve_run_command("\"C:\\Program Files\\Custom\\mytool.exe\" --fast").unwrap();
        assert_eq!(
            r.kind,
            RunLaunchKind::Executable {
                image_path: "C:\\Program Files\\Custom\\mytool.exe".to_string(),
                args: "--fast".to_string(),
            }
        );

        // Any .cpl launches through rundll32 shell32.dll,Control_RunDLL.
        let r = resolve_run_command("appwiz.cpl").unwrap();
        assert_eq!(
            r.kind,
            RunLaunchKind::ControlPanelApplet {
                cpl_path: "C:\\WINDOWS\\system32\\appwiz.cpl".to_string(),
                applet_args: String::new(),
                host_command:
                    "C:\\WINDOWS\\system32\\rundll32.exe shell32.dll,Control_RunDLL C:\\WINDOWS\\system32\\appwiz.cpl"
                        .to_string(),
            }
        );

        let custom_cpl = resolve_run_command("D:\\Tools\\custom.cpl @0,1").unwrap();
        assert_eq!(
            custom_cpl.kind,
            RunLaunchKind::ControlPanelApplet {
                cpl_path: "D:\\Tools\\custom.cpl".to_string(),
                applet_args: "@0,1".to_string(),
                host_command:
                    "C:\\WINDOWS\\system32\\rundll32.exe shell32.dll,Control_RunDLL D:\\Tools\\custom.cpl,@0,1"
                        .to_string(),
            }
        );

        // Any .msc launches through mmc.exe.
        let r = resolve_run_command("services.msc").unwrap();
        assert_eq!(
            r.kind,
            RunLaunchKind::ManagementConsoleSnapin {
                msc_path: "C:\\WINDOWS\\system32\\services.msc".to_string(),
                args: String::new(),
                host_command:
                    "C:\\WINDOWS\\system32\\mmc.exe \"C:\\WINDOWS\\system32\\services.msc\""
                        .to_string(),
            }
        );

        let custom_msc = resolve_run_command("D:\\Admin\\audit.msc /s").unwrap();
        assert_eq!(
            custom_msc.kind,
            RunLaunchKind::ManagementConsoleSnapin {
                msc_path: "D:\\Admin\\audit.msc".to_string(),
                args: "/s".to_string(),
                host_command: "C:\\WINDOWS\\system32\\mmc.exe \"D:\\Admin\\audit.msc\" /s"
                    .to_string(),
            }
        );

        // Environment variable expansion.
        let env_cmd = resolve_run_command("%windir%\\system32\\devmgmt.msc").unwrap();
        assert!(matches!(
            env_cmd.kind,
            RunLaunchKind::ManagementConsoleSnapin { ref msc_path, .. }
                if msc_path == "C:\\WINDOWS\\system32\\devmgmt.msc"
        ));

        // URL and folder.
        assert!(matches!(
            resolve_run_command("https://example.com").unwrap().kind,
            RunLaunchKind::Url { .. }
        ));
        assert!(matches!(
            resolve_run_command("C:\\WINDOWS\\").unwrap().kind,
            RunLaunchKind::ShellFolder { .. }
        ));

        // Empty input errors cleanly and helper constructs MB_ICONERROR MessageBoxW.
        assert_eq!(resolve_run_command("   "), Err(RunLaunchError::EmptyCommand));
        let err_mb = format_run_not_found_message_box("missing.exe", DialogEra::Xp);
        assert_eq!(err_mb.icon, MessageBoxIcon::Error);
        assert!(err_mb.text.contains("missing.exe"));
    }

    #[test]
    fn run_dialog_chrome_renderer_renders_with_autocomplete_across_all_eras() {
        let hist = RunAutocompleteHistory::with_defaults();
        let mut frames = Vec::new();
        for era in DialogEra::ALL {
            let mut state = RunDialogState::new(era);
            state.input = "note".to_string();
            state.cursor_pos = 4;
            let buf = render_run_dialog_chrome_rgba32(
                &state,
                Some(&hist),
                RUN_DLG_DEFAULT_WIDTH,
                RUN_DLG_DEFAULT_HEIGHT,
            );
            assert_eq!(
                buf.len(),
                (RUN_DLG_DEFAULT_WIDTH * RUN_DLG_DEFAULT_HEIGHT * 4) as usize
            );
            frames.push((era, buf));
        }
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(frames[i].1, frames[j].1);
            }
        }
    }

    #[test]
    fn find_and_replace_dialogs_handle_events_and_render_all_eras() {
        let mut find = FindDialogState::new(DialogEra::Win10);
        assert!(!find.can_find());
        for ch in "hello".chars() {
            assert_eq!(
                find.handle_event(
                    FindReplaceEvent::KeyDown(FindReplaceKey::Char(ch)),
                    FIND_DLG_DEFAULT_WIDTH,
                    FIND_DLG_DEFAULT_HEIGHT,
                ),
                FindReplaceOutcome::Redraw
            );
        }
        assert!(find.can_find());
        let layout = compute_find_dialog_layout(FIND_DLG_DEFAULT_WIDTH, FIND_DLG_DEFAULT_HEIGHT);
        // Toggle Match case and Direction Up via mouse click.
        find.handle_event(
            FindReplaceEvent::MouseDown {
                x: layout.match_case_rect.x + 4,
                y: layout.match_case_rect.y + 4,
            },
            FIND_DLG_DEFAULT_WIDTH,
            FIND_DLG_DEFAULT_HEIGHT,
        );
        find.handle_event(
            FindReplaceEvent::MouseUp {
                x: layout.match_case_rect.x + 4,
                y: layout.match_case_rect.y + 4,
            },
            FIND_DLG_DEFAULT_WIDTH,
            FIND_DLG_DEFAULT_HEIGHT,
        );
        assert!(find.match_case);
        find.handle_event(
            FindReplaceEvent::MouseDown {
                x: layout.dir_up_rect.x + 4,
                y: layout.dir_up_rect.y + 4,
            },
            FIND_DLG_DEFAULT_WIDTH,
            FIND_DLG_DEFAULT_HEIGHT,
        );
        find.handle_event(
            FindReplaceEvent::MouseUp {
                x: layout.dir_up_rect.x + 4,
                y: layout.dir_up_rect.y + 4,
            },
            FIND_DLG_DEFAULT_WIDTH,
            FIND_DLG_DEFAULT_HEIGHT,
        );
        assert!(find.search_up);

        let out = find.handle_event(
            FindReplaceEvent::KeyDown(FindReplaceKey::Enter),
            FIND_DLG_DEFAULT_WIDTH,
            FIND_DLG_DEFAULT_HEIGHT,
        );
        assert_eq!(
            out,
            FindReplaceOutcome::FindNext {
                query: "hello".to_string(),
                match_whole_word: false,
                match_case: true,
                search_up: true,
            }
        );

        let mut replace = ReplaceDialogState::new(DialogEra::Win11).with_terms("foo", "bar");
        let rlayout =
            compute_replace_dialog_layout(REPLACE_DLG_DEFAULT_WIDTH, REPLACE_DLG_DEFAULT_HEIGHT);
        replace.handle_event(
            FindReplaceEvent::MouseDown {
                x: rlayout.replace_all_btn_rect.x + 10,
                y: rlayout.replace_all_btn_rect.y + 10,
            },
            REPLACE_DLG_DEFAULT_WIDTH,
            REPLACE_DLG_DEFAULT_HEIGHT,
        );
        let rout = replace.handle_event(
            FindReplaceEvent::MouseUp {
                x: rlayout.replace_all_btn_rect.x + 10,
                y: rlayout.replace_all_btn_rect.y + 10,
            },
            REPLACE_DLG_DEFAULT_WIDTH,
            REPLACE_DLG_DEFAULT_HEIGHT,
        );
        assert_eq!(
            rout,
            FindReplaceOutcome::ReplaceAll {
                query: "foo".to_string(),
                replacement: "bar".to_string(),
                match_whole_word: false,
                match_case: false,
            }
        );

        // Render both Find and Replace across all 5 eras and ensure distinct era chrome.
        let mut find_frames = Vec::new();
        let mut repl_frames = Vec::new();
        for era in DialogEra::ALL {
            let fs = FindDialogState::new(era).with_query("vibeOS");
            let fb = render_find_dialog_rgba32(&fs, FIND_DLG_DEFAULT_WIDTH, FIND_DLG_DEFAULT_HEIGHT);
            assert_eq!(fb.len(), (FIND_DLG_DEFAULT_WIDTH * FIND_DLG_DEFAULT_HEIGHT * 4) as usize);
            find_frames.push(fb);

            let rs = ReplaceDialogState::new(era).with_terms("old", "new");
            let rb = render_replace_dialog_rgba32(
                &rs,
                REPLACE_DLG_DEFAULT_WIDTH,
                REPLACE_DLG_DEFAULT_HEIGHT,
            );
            assert_eq!(
                rb.len(),
                (REPLACE_DLG_DEFAULT_WIDTH * REPLACE_DLG_DEFAULT_HEIGHT * 4) as usize
            );
            repl_frames.push(rb);
        }
        for i in 0..find_frames.len() {
            for j in (i + 1)..find_frames.len() {
                assert_ne!(find_frames[i], find_frames[j]);
                assert_ne!(repl_frames[i], repl_frames[j]);
            }
        }
    }

    #[test]
    fn shutdown_dialog_selects_actions_and_renders_across_editions() {
        let mut state = ShutDownDialogState::new(WindowsEdition::Win11);
        assert_eq!(state.selected_action(), ShutDownAction::ShutDown);
        assert_eq!(
            ShutDownAction::SignOut.label_for_era(DialogEra::Win11),
            "Sign out"
        );
        assert_eq!(
            ShutDownAction::SignOut.label_for_era(DialogEra::Xp),
            "Log off"
        );
        assert_eq!(
            ShutDownAction::Sleep.label_for_era(DialogEra::Classic),
            "Stand by"
        );

        // Down arrow moves from ShutDown to Restart; Enter confirms Restart.
        assert_eq!(
            state.handle_event(
                ShutDownEvent::KeyDown(ShutDownKey::Down),
                SHUTDOWN_DLG_DEFAULT_WIDTH,
                SHUTDOWN_DLG_DEFAULT_HEIGHT,
            ),
            ShutDownDialogOutcome::Redraw
        );
        assert_eq!(state.selected_action(), ShutDownAction::Restart);
        assert_eq!(
            state.handle_event(
                ShutDownEvent::KeyDown(ShutDownKey::Enter),
                SHUTDOWN_DLG_DEFAULT_WIDTH,
                SHUTDOWN_DLG_DEFAULT_HEIGHT,
            ),
            ShutDownDialogOutcome::Confirm(ShutDownAction::Restart)
        );

        // Render across all 5 eras (including open dropdown on Win7).
        let mut frames = Vec::new();
        for era in DialogEra::ALL {
            let mut s = ShutDownDialogState::for_era(era);
            if era == DialogEra::Win7 {
                s.dropdown_open = true;
            }
            let buf = render_shutdown_dialog_rgba32(
                &s,
                SHUTDOWN_DLG_DEFAULT_WIDTH,
                SHUTDOWN_DLG_DEFAULT_HEIGHT,
            );
            assert_eq!(
                buf.len(),
                (SHUTDOWN_DLG_DEFAULT_WIDTH * SHUTDOWN_DLG_DEFAULT_HEIGHT * 4) as usize
            );
            frames.push(buf);
        }
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(frames[i], frames[j]);
            }
        }
    }

    #[test]
    fn message_box_renders_all_four_icons_and_standard_button_sets() {
        let combos = [
            (MB_OK | MB_ICONINFORMATION, MessageBoxIcon::Information, vec![IDOK]),
            (
                MB_OKCANCEL | MB_ICONWARNING,
                MessageBoxIcon::Warning,
                vec![IDOK, IDCANCEL],
            ),
            (
                MB_YESNO | MB_ICONQUESTION,
                MessageBoxIcon::Question,
                vec![IDYES, IDNO],
            ),
            (
                MB_RETRYCANCEL | MB_ICONERROR,
                MessageBoxIcon::Error,
                vec![IDRETRY, IDCANCEL],
            ),
        ];

        let mut buffers = Vec::new();
        for (flags, expected_icon, expected_ids) in combos {
            let state = MessageBoxState::new(
                DialogEra::Win11,
                "Verify MessageBoxW icon and button rendering.",
                "vibeOS",
                flags,
            );
            assert_eq!(state.icon, expected_icon);
            let ids: Vec<u16> = state
                .buttons
                .button_defs()
                .iter()
                .map(|(id, _)| *id)
                .collect();
            assert_eq!(ids, expected_ids);

            let (w, h) = state.recommended_size();
            let buf = render_message_box_rgba32(&state, w, h);
            assert_eq!(buf.len(), (w * h * 4) as usize);
            buffers.push(buf);
        }
        for i in 0..buffers.len() {
            for j in (i + 1)..buffers.len() {
                assert_ne!(buffers[i], buffers[j]);
            }
        }
    }

    #[test]
    fn choose_color_dialog_hsl_roundtrip_custom_colors_and_all_eras() {
        // Basic HSL <-> RGB roundtrip sanity.
        let (h, s, l) = rgb_to_hsl(0xFF, 0x00, 0x00);
        assert_eq!(h, 0);
        assert_eq!(s, 240);
        assert_eq!(l, 120);
        assert_eq!(hsl_to_rgb(h, s, l), (0xFF, 0x00, 0x00));

        let mut dlg = ChooseColorDialogState::new(DialogEra::Win10, BASIC_COLORS_48[8]);
        assert_eq!(dlg.selected_basic_index, Some(8));
        assert_eq!(dlg.selected_color, Rgba::rgb(0xFF, 0x00, 0x00));

        let layout =
            compute_choose_color_layout(CHOOSE_COLOR_DEFAULT_WIDTH, CHOOSE_COLOR_DEFAULT_HEIGHT);
        // Click Basic swatch #28 (pure blue 0x0000FF).
        let sw = layout.basic_swatches[28];
        dlg.handle_event(
            ChooseColorEvent::MouseDown {
                x: sw.x + 4,
                y: sw.y + 4,
            },
            CHOOSE_COLOR_DEFAULT_WIDTH,
            CHOOSE_COLOR_DEFAULT_HEIGHT,
        );
        assert_eq!(dlg.selected_color, Rgba::rgb(0x00, 0x00, 0xFF));

        // Add to custom colors.
        let add = layout.add_custom_btn_rect;
        dlg.handle_event(
            ChooseColorEvent::MouseDown {
                x: add.x + 8,
                y: add.y + 8,
            },
            CHOOSE_COLOR_DEFAULT_WIDTH,
            CHOOSE_COLOR_DEFAULT_HEIGHT,
        );
        dlg.handle_event(
            ChooseColorEvent::MouseUp {
                x: add.x + 8,
                y: add.y + 8,
            },
            CHOOSE_COLOR_DEFAULT_WIDTH,
            CHOOSE_COLOR_DEFAULT_HEIGHT,
        );
        assert_eq!(dlg.custom_colors[0], Rgba::rgb(0x00, 0x00, 0xFF));

        // Confirm with OK.
        let ok = layout.ok_btn_rect;
        dlg.handle_event(
            ChooseColorEvent::MouseDown {
                x: ok.x + 8,
                y: ok.y + 8,
            },
            CHOOSE_COLOR_DEFAULT_WIDTH,
            CHOOSE_COLOR_DEFAULT_HEIGHT,
        );
        assert_eq!(
            dlg.handle_event(
                ChooseColorEvent::MouseUp {
                    x: ok.x + 8,
                    y: ok.y + 8,
                },
                CHOOSE_COLOR_DEFAULT_WIDTH,
                CHOOSE_COLOR_DEFAULT_HEIGHT,
            ),
            ChooseColorOutcome::Selected(Rgba::rgb(0x00, 0x00, 0xFF))
        );

        // Render across all 5 eras and ensure distinct era chrome.
        let mut frames = Vec::new();
        for era in DialogEra::ALL {
            let s = ChooseColorDialogState::new(era, Rgba::rgb(0x00, 0x78, 0xD4));
            let buf = render_choose_color_dialog_rgba32(
                &s,
                CHOOSE_COLOR_DEFAULT_WIDTH,
                CHOOSE_COLOR_DEFAULT_HEIGHT,
            );
            assert_eq!(
                buf.len(),
                (CHOOSE_COLOR_DEFAULT_WIDTH * CHOOSE_COLOR_DEFAULT_HEIGHT * 4) as usize
            );
            frames.push(buf);
        }
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(frames[i], frames[j]);
            }
        }
    }

    #[test]
    fn dlu_to_pixel_and_dpi_scaling_across_96_120_144_192() {
        // 50x14 DLU standard Win32 pushbutton = 75x23 px at 96 DPI.
        assert_eq!(dialog_button_size_for_dpi(96), (75, 23));
        assert_eq!(dialog_button_size_for_dpi(120), (94, 28));
        assert_eq!(dialog_button_size_for_dpi(144), (113, 34));
        assert_eq!(dialog_button_size_for_dpi(192), (150, 46));

        // Verify all common dialogs scale cleanly at 96/120/144/192 DPI without overlap.
        for dpi in [96u32, 120, 144, 192] {
            let sw = |w96: u32| scale_px_for_dpi(w96 as i32, dpi) as u32;

            // Find dialog: Up/Down radios stay strictly inside Direction group box, buttons aligned.
            let fl = compute_find_dialog_layout_at_dpi(
                sw(FIND_DLG_DEFAULT_WIDTH),
                sw(FIND_DLG_DEFAULT_HEIGHT),
                dpi,
            );
            assert!(fl.dir_up_rect.x > fl.direction_group_rect.x);
            assert!(fl.dir_down_rect.right() < fl.direction_group_rect.right());
            assert!(!fl.dir_up_rect.intersects(fl.dir_down_rect));
            assert!(!fl.find_label_rect.intersects(fl.find_edit_rect));
            assert!(!fl.find_edit_rect.intersects(fl.find_next_btn_rect));
            assert_eq!(fl.find_next_btn_rect.x, fl.cancel_btn_rect.x);
            assert_eq!(fl.find_next_btn_rect.h, dlu_to_px_y(14, dpi));
            assert!(!fl.find_next_btn_rect.intersects(fl.cancel_btn_rect));

            // Replace dialog: "Replace with:" label does not clip or intersect edit box.
            let rl = compute_replace_dialog_layout_at_dpi(
                sw(REPLACE_DLG_DEFAULT_WIDTH),
                sw(REPLACE_DLG_DEFAULT_HEIGHT),
                dpi,
            );
            assert!(!rl.find_label_rect.intersects(rl.find_edit_rect));
            assert!(!rl.replace_label_rect.intersects(rl.replace_edit_rect));
            assert!(!rl.find_edit_rect.intersects(rl.find_next_btn_rect));
            assert_eq!(rl.find_next_btn_rect.x, rl.replace_btn_rect.x);
            assert_eq!(rl.replace_btn_rect.x, rl.replace_all_btn_rect.x);
            assert_eq!(rl.replace_all_btn_rect.x, rl.cancel_btn_rect.x);
            assert!(!rl.find_next_btn_rect.intersects(rl.replace_btn_rect));
            assert!(!rl.replace_btn_rect.intersects(rl.replace_all_btn_rect));
            assert!(!rl.replace_all_btn_rect.intersects(rl.cancel_btn_rect));

            // ChooseColor dialog: OK / Cancel / Add Custom share baseline & height with no overlap.
            let cl = compute_choose_color_layout_at_dpi(
                sw(CHOOSE_COLOR_DEFAULT_WIDTH),
                sw(CHOOSE_COLOR_DEFAULT_HEIGHT),
                dpi,
            );
            assert_eq!(cl.ok_btn_rect.y, cl.cancel_btn_rect.y);
            assert_eq!(cl.cancel_btn_rect.y, cl.add_custom_btn_rect.y);
            assert_eq!(cl.ok_btn_rect.h, dlu_to_px_y(14, dpi));
            assert!(!cl.ok_btn_rect.intersects(cl.cancel_btn_rect));
            assert!(!cl.cancel_btn_rect.intersects(cl.add_custom_btn_rect));
            assert!(!cl.spectrum_rect.intersects(cl.lum_bar_rect));
            assert!(!cl.preview_rect.intersects(cl.add_custom_btn_rect));

            // Run dialog: OK / Cancel / Browse aligned with zero overlap.
            let run_st = RunDialogState::new(DialogEra::Win7);
            let run_l = compute_run_dialog_layout_at_dpi(
                sw(RUN_DLG_DEFAULT_WIDTH),
                sw(RUN_DLG_DEFAULT_HEIGHT),
                &run_st,
                dpi,
            );
            assert_eq!(run_l.ok_btn_rect.y, run_l.cancel_btn_rect.y);
            assert_eq!(run_l.cancel_btn_rect.y, run_l.browse_btn_rect.y);
            assert!(!run_l.ok_btn_rect.intersects(run_l.cancel_btn_rect));
            assert!(!run_l.cancel_btn_rect.intersects(run_l.browse_btn_rect));
            assert!(!run_l.open_label_rect.intersects(run_l.combo_rect));

            // ShutDown dialog: OK / Cancel / Help aligned with zero overlap.
            let sd_st = ShutDownDialogState::new(WindowsEdition::Win7);
            let sd_l = compute_shutdown_dialog_layout_at_dpi(
                sw(SHUTDOWN_DLG_DEFAULT_WIDTH),
                sw(SHUTDOWN_DLG_DEFAULT_HEIGHT),
                &sd_st,
                dpi,
            );
            assert_eq!(sd_l.ok_btn_rect.y, sd_l.cancel_btn_rect.y);
            assert_eq!(sd_l.cancel_btn_rect.y, sd_l.help_btn_rect.y);
            assert_eq!(sd_l.ok_btn_rect.h, dlu_to_px_y(14, dpi));
            assert!(!sd_l.ok_btn_rect.intersects(sd_l.cancel_btn_rect));
            assert!(!sd_l.cancel_btn_rect.intersects(sd_l.help_btn_rect));

            // MessageBoxW: Yes / No / Cancel aligned with zero overlap.
            let mb_st = MessageBoxState::new(
                DialogEra::Win7,
                "Save changes to Untitled?",
                "Notepad",
                MB_YESNOCANCEL | MB_ICONWARNING,
            );
            let mb_l = compute_message_box_layout_at_dpi(sw(360), sw(150), &mb_st, dpi);
            assert_eq!(mb_l.buttons.len(), 3);
            assert_eq!(mb_l.buttons[0].rect.y, mb_l.buttons[1].rect.y);
            assert_eq!(mb_l.buttons[1].rect.y, mb_l.buttons[2].rect.y);
            assert_eq!(mb_l.buttons[0].rect.h, dlu_to_px_y(14, dpi));
            assert!(!mb_l.buttons[0].rect.intersects(mb_l.buttons[1].rect));
            assert!(!mb_l.buttons[1].rect.intersects(mb_l.buttons[2].rect));
        }
    }

    #[test]
    fn dotted_focus_rectangles_render_on_focused_controls() {
        // ChooseColor focused swatch differs from unfocused swatch.
        let mut cc_unfocused = ChooseColorDialogState::new(DialogEra::Classic, BASIC_COLORS_48[0]);
        cc_unfocused.focused_control = ChooseColorControlId::OkButton;
        let mut cc_focused = cc_unfocused.clone();
        cc_focused.focused_control = ChooseColorControlId::BasicSwatch(3);
        let buf_a = render_choose_color_dialog_rgba32(
            &cc_unfocused,
            CHOOSE_COLOR_DEFAULT_WIDTH,
            CHOOSE_COLOR_DEFAULT_HEIGHT,
        );
        let buf_b = render_choose_color_dialog_rgba32(
            &cc_focused,
            CHOOSE_COLOR_DEFAULT_WIDTH,
            CHOOSE_COLOR_DEFAULT_HEIGHT,
        );
        assert_ne!(buf_a, buf_b, "Focused ChooseColor swatch must draw dotted focus rect");

        // ShutDown Classic combobox draws dotted focus rect when focused.
        let mut sd_combo = ShutDownDialogState::new(WindowsEdition::Win2000);
        sd_combo.focused_control = ShutDownControlId::ActionCombo;
        let mut sd_ok = sd_combo.clone();
        sd_ok.focused_control = ShutDownControlId::OkButton;
        let s_a = render_shutdown_dialog_rgba32(
            &sd_combo,
            SHUTDOWN_DLG_DEFAULT_WIDTH,
            SHUTDOWN_DLG_DEFAULT_HEIGHT,
        );
        let s_b = render_shutdown_dialog_rgba32(
            &sd_ok,
            SHUTDOWN_DLG_DEFAULT_WIDTH,
            SHUTDOWN_DLG_DEFAULT_HEIGHT,
        );
        assert_ne!(s_a, s_b, "Focused ShutDown ActionCombo must draw dotted focus rect");
    }
}
