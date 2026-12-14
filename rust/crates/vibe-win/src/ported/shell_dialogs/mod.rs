#![forbid(unsafe_code)]

//! 1:1 port of Windows NT 5.1 shell dialogs:
//! - Run Dialog (`IDD_RUN`, `shell/shell32/rundlg.cpp` and `shell/shell32/shell32.rc`)
//! - About Windows (`winver.exe`, `shell/osshell/winver/winver.c` and `shell/shell32/about.c`)
//!
//! PORT-REF: shell32.dll:rundlg.cpp:RunFileDlg
//! PORT-REF: shell32.dll:rundlg.cpp:RunDlgProc
//! PORT-REF: shell32.dll:shell32.rc:IDD_RUN
//! PORT-REF: winver.exe:winver.c:WinMain
//! PORT-REF: shell32.dll:about.c:ShellAboutW
//! PORT-REF: shell32.dll:about.c:AboutDlgProc

pub mod run_dlg;
pub mod winver_dlg;

pub use run_dlg::{
    compute_run_dialog_layout, render_run_dialog_rgba32, BrowseFileEntry, BrowseFilePicker,
    RunControlId, RunDialogAction, RunDialogEvent, RunDialogLayout, RunDialogOutcome,
    RunDialogState, RunKey, DEFAULT_RUN_MRU, IDCANCEL, IDD_BROWSE, IDD_COMMAND, IDD_ICON,
    IDD_PROMPT, IDD_RUN, IDOK, MAX_RUN_MRU, RUN_DLG_BROWSE, RUN_DLG_CANCEL, RUN_DLG_DEFAULT_HEIGHT,
    RUN_DLG_DEFAULT_WIDTH, RUN_DLG_OK, RUN_DLG_OPEN_LABEL, RUN_DLG_PROMPT, RUN_DLG_TITLE,
};
pub use winver_dlg::{
    compute_winver_dialog_layout, format_number_with_commas, format_physical_memory_kb,
    render_winver_dialog_rgba32, winver_spec_for_edition, WinverDialogEvent, WinverDialogLayout,
    WinverDialogOutcome, WinverDialogState, WinverEditionSpec, WinverKey, DEFAULT_PHYSICAL_MEM_BYTES,
    DEFAULT_REGISTERED_ORG, DEFAULT_REGISTERED_USER, DLG_ABOUT, IDD_APPNAME, IDD_COMPANYNAME,
    IDD_COPYRIGHT, IDD_DIVIDER, IDD_EULA, IDD_PHYSICAL_MEM, IDD_USERNAME, IDD_VERSION,
    WINVER_DEFAULT_HEIGHT, WINVER_DEFAULT_WIDTH, WINVER_DLG_TITLE,
};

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
}

/// Software RGBA32 pixel canvas used by dialog renderers.
pub struct Canvas {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl Canvas {
    pub fn new(width: u32, height: u32, fill: Rgba) -> Self {
        let len = (width as usize).saturating_mul(height as usize).saturating_mul(4);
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
        let theme = DialogTheme::for_era(era);
        match era {
            DialogEra::Classic => {
                let inner = if is_default && enabled {
                    self.stroke_rect(r, theme.button_default_border);
                    r.inset(1, 1)
                } else {
                    r
                };
                self.fill_rect(inner, theme.button_bg_top);
                self.draw_bevel_raised(inner, theme.bevel_light, theme.bevel_shadow, theme.bevel_dark);
            }
            DialogEra::Xp => {
                let bg_top = if enabled { theme.button_bg_top } else { theme.button_disabled_bg };
                let bg_bot = if enabled { theme.button_bg_bottom } else { theme.button_disabled_bg };
                self.fill_vgradient(r.inset(1, 1), bg_top, bg_bot);
                if is_default && enabled {
                    self.stroke_rounded_rect(r.inset(1, 1), 2, theme.button_default_border);
                }
                let border = if enabled { theme.button_border } else { theme.bevel_shadow };
                self.stroke_rounded_rect(r, theme.corner_radius, border);
            }
            DialogEra::Win7 => {
                let top = if enabled { theme.button_bg_top } else { theme.button_disabled_bg };
                let bot = if enabled { theme.button_bg_bottom } else { theme.button_disabled_bg };
                self.fill_vgradient(r.inset(1, 1), top, bot);
                let border = if is_default && enabled {
                    theme.button_default_border
                } else if enabled {
                    theme.button_border
                } else {
                    theme.divider
                };
                self.stroke_rounded_rect(r, theme.corner_radius, border);
            }
            DialogEra::Win10 => {
                let bg = if enabled { theme.button_bg_top } else { theme.button_disabled_bg };
                self.fill_rect(r, bg);
                let border = if is_default && enabled {
                    theme.button_default_border
                } else {
                    theme.button_border
                };
                self.stroke_rect(r, border);
                if is_default && enabled {
                    self.stroke_rect(r.inset(1, 1), border);
                }
            }
            DialogEra::Win11 => {
                let bg = if !enabled {
                    theme.button_disabled_bg
                } else if is_default {
                    theme.button_default_border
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

        let text_w = measure_text(label, 1);
        let tx = r.x + (r.w - text_w) / 2;
        let ty = r.y + (r.h - 7) / 2;
        if !enabled && era == DialogEra::Classic {
            self.draw_text(tx + 1, ty + 1, label, theme.bevel_light);
            self.draw_text(tx, ty, label, theme.text_disabled);
        } else {
            let fg = if !enabled {
                theme.text_disabled
            } else if era == DialogEra::Win11 && is_default {
                Rgba::from_hex(0xFFFFFF)
            } else {
                theme.text_primary
            };
            self.draw_text(tx, ty, label, fg);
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
        let advance = 6 * s;
        let mut cx = x;
        for ch in text.chars() {
            let glyph = glyph_5x7(ch);
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if (bits & (1 << (4 - col))) != 0 {
                        for sy in 0..s {
                            for sx in 0..s {
                                self.set_pixel(
                                    cx + (col as i32) * s + sx,
                                    y + (row as i32) * s + sy,
                                    color,
                                );
                            }
                        }
                    }
                }
            }
            cx += advance;
        }
    }

    pub fn draw_text_clipped(&mut self, r: Rect, text: &str, color: Rgba) {
        let max_chars = ((r.w.max(0)) / 6) as usize;
        let truncated: String = text.chars().take(max_chars).collect();
        let ty = r.y + (r.h - 7).max(0) / 2;
        self.draw_text(r.x, ty, &truncated, color);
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
}

pub fn measure_text(text: &str, scale: i32) -> i32 {
    let s = scale.max(1);
    let count = text.chars().count() as i32;
    if count == 0 {
        0
    } else {
        count * 6 * s - s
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

/// 5x7 monochrome ASCII bitmap glyph table (MSB = left column).
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00],
        '$' => [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '\'' => [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x0A, 0x04, 0x1F, 0x04, 0x0A, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        ';' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x08],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '?' => [0x0E, 0x11, 0x01, 0x06, 0x04, 0x00, 0x04],
        '@' => [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E],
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
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        '\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '`' => [0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x08, 0x1E, 0x08, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x15, 0x11],
        'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x00, 0x1E, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1E, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x00, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        '{' => [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '}' => [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08],
        '~' => [0x00, 0x00, 0x08, 0x15, 0x02, 0x00, 0x00],
        _ => [0x0E, 0x11, 0x01, 0x06, 0x04, 0x00, 0x04],
    }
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
}
