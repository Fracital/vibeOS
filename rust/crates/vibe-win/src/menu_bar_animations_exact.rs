#![forbid(unsafe_code)]

//! Wave 325: 1:1 Windows Menu Bar & Dropdown Menu Animation, Transition,
//! and Exact Text-Alignment Engine.
//!
//! Reference: real Windows `user32.dll` (`NT5.1/windows/core/ntuser/kernel/mndraw.c`
//! and `mnloop.c`) plus Windows Vista/7/8.1/10/11 `uxtheme` `Menu::BarItem` and
//! `Menu::PopupItem` parts and DWM `DWMWCP_ROUND` popup framing.
//!
//! Subsystems:
//! 1. `MenuEdition` & `MenuMetrics`: exact per-edition bar height, item padding,
//!    popup row height, icon gutter width, separator height, corner radius,
//!    slide-in distance, fade-in/fade-out/hover durations, and 400ms
//!    `SPI_GETMENUSHOWDELAY` submenu cascade delay.
//! 2. `MenuBarController`: smooth state and animation machine tracking
//!    `open_menu_idx`, `hovered_bar_idx`, `hovered_popup_idx`,
//!    `bar_hover_weights`, `popup_open_alpha`, `closing_popup` fade-out,
//!    `alt_mnemonics_visible`, and `submenu_hover_ms`, with instant hover-switch
//!    when a menu is open and full keyboard navigation (`Alt`, `Left`, `Right`,
//!    `Up`, `Down` skipping separators and wrapping, `Enter`, `Escape`, and
//!    mnemonic keys).
//! 3. `render_menu_bar_rgba32` & `render_popup_menu_rgba32`: exact vertically
//!    centered text baseline (`bar_y + (bar_h - text_h) / 2` and
//!    `row_y + (row_h - text_h) / 2`), right-aligned accelerators (`Ctrl+S`,
//!    `Alt+F4`), and per-edition RGBA32 (`0xAARRGGBB`) rendering across Classic
//!    3D bevel, XP Luna flat `#316AC5` + 3px drop shadow, Vista/7 Aero glass
//!    pill + 1px `#E2E3E3` gutter divider, Win 8.1/10 `#E5F3FF`/`#CCE8FF` +
//!    `#99D1FF` border, and Win 11 8px rounded corners + 4px slide-in + 4px
//!    rounded hover pill.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Constants & Font Metrics
// ============================================================================

/// Fixed height in pixels of the built-in crisp bitmap UI glyph set.
pub const MENU_TEXT_HEIGHT: i32 = 8;

/// Horizontal advance per ASCII character in the built-in bitmap UI font.
pub const MENU_CHAR_ADVANCE: i32 = 6;

/// Default Windows `SPI_GETMENUSHOWDELAY` cascade submenu delay in ms.
pub const DEFAULT_SUBMENU_DELAY_MS: f32 = 400.0;

// ============================================================================
// 1. Exact Per-Edition Menu Bar & Popup Metrics
// ============================================================================

/// Windows editions supported by the menu bar and dropdown animation engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MenuEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2k,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl MenuEdition {
    pub const ALL: [MenuEdition; 12] = [
        MenuEdition::Win31,
        MenuEdition::Win95,
        MenuEdition::Win98,
        MenuEdition::WinMe,
        MenuEdition::WinNt4,
        MenuEdition::Win2k,
        MenuEdition::WinXp,
        MenuEdition::WinVista,
        MenuEdition::Win7,
        MenuEdition::Win81,
        MenuEdition::Win10,
        MenuEdition::Win11,
    ];

    /// Returns true for Classic 3D beveled menu eras (Win 3.1 through Win 2000).
    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            MenuEdition::Win31
                | MenuEdition::Win95
                | MenuEdition::Win98
                | MenuEdition::WinMe
                | MenuEdition::WinNt4
                | MenuEdition::Win2k
        )
    }

    /// Returns true for Vista / Windows 7 Aero glass menus.
    pub const fn is_aero(self) -> bool {
        matches!(self, MenuEdition::WinVista | MenuEdition::Win7)
    }

    /// Returns true for Windows 8.1 / 10 flat crisp-border menus.
    pub const fn is_modern_flat(self) -> bool {
        matches!(self, MenuEdition::Win81 | MenuEdition::Win10)
    }

    /// Returns the exact per-edition menu bar and popup metrics.
    pub const fn metrics(self) -> MenuMetrics {
        MenuMetrics::for_edition(self)
    }

    /// Returns the authentic per-edition RGBA32 color palette.
    pub const fn palette(self) -> MenuPalette {
        MenuPalette::for_edition(self)
    }
}

/// Exact per-edition menu bar and dropdown popup geometry and animation timings.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MenuMetrics {
    pub bar_height: i32,
    pub item_pad_x: i32,
    pub popup_row_h: i32,
    pub gutter_w: i32,
    pub sep_h: i32,
    pub popup_pad_x: i32,
    pub popup_pad_y: i32,
    pub corner_radius: i32,
    pub item_corner_radius: i32,
    pub slide_in_px: i32,
    pub drop_shadow_px: i32,
    pub has_gutter_divider: bool,
    pub fade_in_ms: f32,
    pub fade_out_ms: f32,
    pub hover_fade_ms: f32,
    pub submenu_delay_ms: f32,
}

impl MenuMetrics {
    /// Returns the exact `user32.dll` / `uxtheme` metrics for the given edition.
    pub const fn for_edition(edition: MenuEdition) -> Self {
        match edition {
            MenuEdition::Win31
            | MenuEdition::Win95
            | MenuEdition::Win98
            | MenuEdition::WinMe
            | MenuEdition::WinNt4 => Self {
                bar_height: 19,
                item_pad_x: 6,
                popup_row_h: 19,
                gutter_w: 18,
                sep_h: 7,
                popup_pad_x: 3,
                popup_pad_y: 3,
                corner_radius: 0,
                item_corner_radius: 0,
                slide_in_px: 0,
                drop_shadow_px: 0,
                has_gutter_divider: false,
                fade_in_ms: 0.0,
                fade_out_ms: 0.0,
                hover_fade_ms: 0.0,
                submenu_delay_ms: DEFAULT_SUBMENU_DELAY_MS,
            },
            MenuEdition::Win2k => Self {
                bar_height: 19,
                item_pad_x: 6,
                popup_row_h: 19,
                gutter_w: 18,
                sep_h: 7,
                popup_pad_x: 3,
                popup_pad_y: 3,
                corner_radius: 0,
                item_corner_radius: 0,
                slide_in_px: 0,
                drop_shadow_px: 0,
                has_gutter_divider: false,
                fade_in_ms: 150.0,
                fade_out_ms: 0.0,
                hover_fade_ms: 0.0,
                submenu_delay_ms: DEFAULT_SUBMENU_DELAY_MS,
            },
            MenuEdition::WinXp => Self {
                bar_height: 19,
                item_pad_x: 6,
                popup_row_h: 20,
                gutter_w: 20,
                sep_h: 7,
                popup_pad_x: 2,
                popup_pad_y: 2,
                corner_radius: 0,
                item_corner_radius: 0,
                slide_in_px: 0,
                drop_shadow_px: 3,
                has_gutter_divider: false,
                fade_in_ms: 150.0,
                fade_out_ms: 80.0,
                hover_fade_ms: 60.0,
                submenu_delay_ms: DEFAULT_SUBMENU_DELAY_MS,
            },
            MenuEdition::WinVista | MenuEdition::Win7 => Self {
                bar_height: 20,
                item_pad_x: 7,
                popup_row_h: 22,
                gutter_w: 28,
                sep_h: 7,
                popup_pad_x: 3,
                popup_pad_y: 3,
                corner_radius: 0,
                item_corner_radius: 2,
                slide_in_px: 0,
                drop_shadow_px: 4,
                has_gutter_divider: true,
                fade_in_ms: 150.0,
                fade_out_ms: 100.0,
                hover_fade_ms: 80.0,
                submenu_delay_ms: DEFAULT_SUBMENU_DELAY_MS,
            },
            MenuEdition::Win81 | MenuEdition::Win10 => Self {
                bar_height: 20,
                item_pad_x: 7,
                popup_row_h: 22,
                gutter_w: 26,
                sep_h: 7,
                popup_pad_x: 2,
                popup_pad_y: 2,
                corner_radius: 0,
                item_corner_radius: 0,
                slide_in_px: 0,
                drop_shadow_px: 4,
                has_gutter_divider: false,
                fade_in_ms: 120.0,
                fade_out_ms: 80.0,
                hover_fade_ms: 60.0,
                submenu_delay_ms: DEFAULT_SUBMENU_DELAY_MS,
            },
            MenuEdition::Win11 => Self {
                bar_height: 22,
                item_pad_x: 8,
                popup_row_h: 28,
                gutter_w: 28,
                sep_h: 9,
                popup_pad_x: 4,
                popup_pad_y: 4,
                corner_radius: 8,
                item_corner_radius: 4,
                slide_in_px: 4,
                drop_shadow_px: 6,
                has_gutter_divider: false,
                fade_in_ms: 130.0,
                fade_out_ms: 90.0,
                hover_fade_ms: 75.0,
                submenu_delay_ms: DEFAULT_SUBMENU_DELAY_MS,
            },
        }
    }
}

/// Authentic RGBA32 (`0xAARRGGBB`) palette for a Windows edition's menu bar and popup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuPalette {
    pub bar_bg_top: u32,
    pub bar_bg_bottom: u32,
    pub bar_border_bottom: u32,
    pub bar_text: u32,
    pub bar_text_hot: u32,
    pub bar_text_open: u32,
    pub bar_text_disabled: u32,
    pub bar_hot_top: u32,
    pub bar_hot_bottom: u32,
    pub bar_hot_border: u32,
    pub bar_open_top: u32,
    pub bar_open_bottom: u32,
    pub bar_open_border: u32,
    pub popup_bg: u32,
    pub popup_border: u32,
    pub popup_inner_border: u32,
    pub popup_gutter_divider: u32,
    pub popup_gutter_highlight: u32,
    pub popup_hot_top: u32,
    pub popup_hot_bottom: u32,
    pub popup_hot_border: u32,
    pub popup_text: u32,
    pub popup_text_hot: u32,
    pub popup_text_disabled: u32,
    pub popup_text_disabled_emboss: u32,
    pub sep_top: u32,
    pub sep_bottom: u32,
    pub bevel_light: u32,
    pub bevel_shadow: u32,
    pub bevel_dark_shadow: u32,
}

impl MenuPalette {
    pub const fn for_edition(edition: MenuEdition) -> Self {
        match edition {
            MenuEdition::Win31 => Self {
                bar_bg_top: 0xFFFFFFFF,
                bar_bg_bottom: 0xFFFFFFFF,
                bar_border_bottom: 0xFF000000,
                bar_text: 0xFF000000,
                bar_text_hot: 0xFFFFFFFF,
                bar_text_open: 0xFFFFFFFF,
                bar_text_disabled: 0xFF808080,
                bar_hot_top: 0xFF000080,
                bar_hot_bottom: 0xFF000080,
                bar_hot_border: 0xFF000080,
                bar_open_top: 0xFF000080,
                bar_open_bottom: 0xFF000080,
                bar_open_border: 0xFF000080,
                popup_bg: 0xFFFFFFFF,
                popup_border: 0xFF000000,
                popup_inner_border: 0xFFFFFFFF,
                popup_gutter_divider: 0x00000000,
                popup_gutter_highlight: 0x00000000,
                popup_hot_top: 0xFF000080,
                popup_hot_bottom: 0xFF000080,
                popup_hot_border: 0xFF000080,
                popup_text: 0xFF000000,
                popup_text_hot: 0xFFFFFFFF,
                popup_text_disabled: 0xFF808080,
                popup_text_disabled_emboss: 0x00000000,
                sep_top: 0xFF808080,
                sep_bottom: 0x00000000,
                bevel_light: 0xFFFFFFFF,
                bevel_shadow: 0xFF808080,
                bevel_dark_shadow: 0xFF000000,
            },
            MenuEdition::Win95 | MenuEdition::Win98 | MenuEdition::WinNt4 => Self {
                bar_bg_top: 0xFFC0C0C0,
                bar_bg_bottom: 0xFFC0C0C0,
                bar_border_bottom: 0xFF808080,
                bar_text: 0xFF000000,
                bar_text_hot: 0xFF000000,
                bar_text_open: 0xFF000000,
                bar_text_disabled: 0xFF808080,
                bar_hot_top: 0xFFC0C0C0,
                bar_hot_bottom: 0xFFC0C0C0,
                bar_hot_border: 0xFFFFFFFF,
                bar_open_top: 0xFFC0C0C0,
                bar_open_bottom: 0xFFC0C0C0,
                bar_open_border: 0xFF808080,
                popup_bg: 0xFFC0C0C0,
                popup_border: 0xFF404040,
                popup_inner_border: 0xFFDFDFDF,
                popup_gutter_divider: 0x00000000,
                popup_gutter_highlight: 0x00000000,
                popup_hot_top: 0xFF000080,
                popup_hot_bottom: 0xFF000080,
                popup_hot_border: 0xFF000080,
                popup_text: 0xFF000000,
                popup_text_hot: 0xFFFFFFFF,
                popup_text_disabled: 0xFF808080,
                popup_text_disabled_emboss: 0xFFFFFFFF,
                sep_top: 0xFF808080,
                sep_bottom: 0xFFFFFFFF,
                bevel_light: 0xFFFFFFFF,
                bevel_shadow: 0xFF808080,
                bevel_dark_shadow: 0xFF404040,
            },
            MenuEdition::WinMe | MenuEdition::Win2k => Self {
                bar_bg_top: 0xFFD4D0C8,
                bar_bg_bottom: 0xFFD4D0C8,
                bar_border_bottom: 0xFF808080,
                bar_text: 0xFF000000,
                bar_text_hot: 0xFF000000,
                bar_text_open: 0xFF000000,
                bar_text_disabled: 0xFF808080,
                bar_hot_top: 0xFFD4D0C8,
                bar_hot_bottom: 0xFFD4D0C8,
                bar_hot_border: 0xFFFFFFFF,
                bar_open_top: 0xFFD4D0C8,
                bar_open_bottom: 0xFFD4D0C8,
                bar_open_border: 0xFF808080,
                popup_bg: 0xFFD4D0C8,
                popup_border: 0xFF404040,
                popup_inner_border: 0xFFD4D0C8,
                popup_gutter_divider: 0x00000000,
                popup_gutter_highlight: 0x00000000,
                popup_hot_top: 0xFF0A246A,
                popup_hot_bottom: 0xFF0A246A,
                popup_hot_border: 0xFF0A246A,
                popup_text: 0xFF000000,
                popup_text_hot: 0xFFFFFFFF,
                popup_text_disabled: 0xFF808080,
                popup_text_disabled_emboss: 0xFFFFFFFF,
                sep_top: 0xFF808080,
                sep_bottom: 0xFFFFFFFF,
                bevel_light: 0xFFFFFFFF,
                bevel_shadow: 0xFF808080,
                bevel_dark_shadow: 0xFF404040,
            },
            MenuEdition::WinXp => Self {
                bar_bg_top: 0xFFECE9D8,
                bar_bg_bottom: 0xFFECE9D8,
                bar_border_bottom: 0xFFD8D2BD,
                bar_text: 0xFF000000,
                bar_text_hot: 0xFFFFFFFF,
                bar_text_open: 0xFFFFFFFF,
                bar_text_disabled: 0xFFACA899,
                bar_hot_top: 0xFF316AC5,
                bar_hot_bottom: 0xFF316AC5,
                bar_hot_border: 0xFF316AC5,
                bar_open_top: 0xFF316AC5,
                bar_open_bottom: 0xFF316AC5,
                bar_open_border: 0xFF316AC5,
                popup_bg: 0xFFFFFFFF,
                popup_border: 0xFFACA899,
                popup_inner_border: 0xFFFFFFFF,
                popup_gutter_divider: 0x00000000,
                popup_gutter_highlight: 0x00000000,
                popup_hot_top: 0xFF316AC5,
                popup_hot_bottom: 0xFF316AC5,
                popup_hot_border: 0xFF316AC5,
                popup_text: 0xFF000000,
                popup_text_hot: 0xFFFFFFFF,
                popup_text_disabled: 0xFFACA899,
                popup_text_disabled_emboss: 0x00000000,
                sep_top: 0xFFACA899,
                sep_bottom: 0x00000000,
                bevel_light: 0xFFFFFFFF,
                bevel_shadow: 0xFFACA899,
                bevel_dark_shadow: 0xFF716F64,
            },
            MenuEdition::WinVista | MenuEdition::Win7 => Self {
                bar_bg_top: 0xFFF5F6F7,
                bar_bg_bottom: 0xFFE6EAF0,
                bar_border_bottom: 0xFFB6BCCC,
                bar_text: 0xFF000000,
                bar_text_hot: 0xFF000000,
                bar_text_open: 0xFF000000,
                bar_text_disabled: 0xFF6D6D6D,
                bar_hot_top: 0xFFEBF5FF,
                bar_hot_bottom: 0xFFCEE4FE,
                bar_hot_border: 0xFF7DA2CE,
                bar_open_top: 0xFFDCECFD,
                bar_open_bottom: 0xFFBBD9FC,
                bar_open_border: 0xFF7DA2CE,
                popup_bg: 0xFFF0F0F0,
                popup_border: 0xFF979797,
                popup_inner_border: 0xFFFFFFFF,
                popup_gutter_divider: 0xFFE2E3E3,
                popup_gutter_highlight: 0xFFFFFFFF,
                popup_hot_top: 0xFFEBF5FF,
                popup_hot_bottom: 0xFFCEE4FE,
                popup_hot_border: 0xFF7DA2CE,
                popup_text: 0xFF000000,
                popup_text_hot: 0xFF000000,
                popup_text_disabled: 0xFF6D6D6D,
                popup_text_disabled_emboss: 0x00000000,
                sep_top: 0xFFE0E0E0,
                sep_bottom: 0xFFFFFFFF,
                bevel_light: 0xFFFFFFFF,
                bevel_shadow: 0xFF979797,
                bevel_dark_shadow: 0xFF646464,
            },
            MenuEdition::Win81 | MenuEdition::Win10 => Self {
                bar_bg_top: 0xFFFFFFFF,
                bar_bg_bottom: 0xFFFFFFFF,
                bar_border_bottom: 0xFFE5E5E5,
                bar_text: 0xFF000000,
                bar_text_hot: 0xFF000000,
                bar_text_open: 0xFF000000,
                bar_text_disabled: 0xFF6D6D6D,
                bar_hot_top: 0xFFE5F3FF,
                bar_hot_bottom: 0xFFE5F3FF,
                bar_hot_border: 0xFF99D1FF,
                bar_open_top: 0xFFCCE8FF,
                bar_open_bottom: 0xFFCCE8FF,
                bar_open_border: 0xFF99D1FF,
                popup_bg: 0xFFF2F2F2,
                popup_border: 0xFFCCCCCC,
                popup_inner_border: 0xFFF2F2F2,
                popup_gutter_divider: 0x00000000,
                popup_gutter_highlight: 0x00000000,
                popup_hot_top: 0xFFE5F3FF,
                popup_hot_bottom: 0xFFE5F3FF,
                popup_hot_border: 0xFF99D1FF,
                popup_text: 0xFF000000,
                popup_text_hot: 0xFF000000,
                popup_text_disabled: 0xFF6D6D6D,
                popup_text_disabled_emboss: 0x00000000,
                sep_top: 0xFFD7D7D7,
                sep_bottom: 0x00000000,
                bevel_light: 0xFFFFFFFF,
                bevel_shadow: 0xFFCCCCCC,
                bevel_dark_shadow: 0xFF999999,
            },
            MenuEdition::Win11 => Self {
                bar_bg_top: 0xFFF9F9F9,
                bar_bg_bottom: 0xFFF9F9F9,
                bar_border_bottom: 0xFFE5E5E5,
                bar_text: 0xFF1A1A1A,
                bar_text_hot: 0xFF1A1A1A,
                bar_text_open: 0xFF1A1A1A,
                bar_text_disabled: 0xFF9E9E9E,
                bar_hot_top: 0xFFEAEAEA,
                bar_hot_bottom: 0xFFEAEAEA,
                bar_hot_border: 0xFFE2E2E2,
                bar_open_top: 0xFFE2E2E2,
                bar_open_bottom: 0xFFE2E2E2,
                bar_open_border: 0xFFD6D6D6,
                popup_bg: 0xFFFCFCFC,
                popup_border: 0xFFE0E0E0,
                popup_inner_border: 0xFFFFFFFF,
                popup_gutter_divider: 0x00000000,
                popup_gutter_highlight: 0x00000000,
                popup_hot_top: 0xFFEDEDED,
                popup_hot_bottom: 0xFFEDEDED,
                popup_hot_border: 0xFFE5E5E5,
                popup_text: 0xFF1A1A1A,
                popup_text_hot: 0xFF1A1A1A,
                popup_text_disabled: 0xFF9E9E9E,
                popup_text_disabled_emboss: 0x00000000,
                sep_top: 0xFFE5E5E5,
                sep_bottom: 0x00000000,
                bevel_light: 0xFFFFFFFF,
                bevel_shadow: 0xFFE0E0E0,
                bevel_dark_shadow: 0xFFC0C0C0,
            },
        }
    }
}

// ============================================================================
// Menu Data Model & Mnemonic Parsing
// ============================================================================

/// A single item inside a dropdown or cascaded popup menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuPopupItem {
    pub id: u32,
    pub label: String,
    pub accelerator: String,
    pub is_separator: bool,
    pub enabled: bool,
    pub checked: bool,
    pub is_radio: bool,
    pub is_default: bool,
    pub submenu: Vec<MenuPopupItem>,
}

impl MenuPopupItem {
    /// Creates an enabled command item with an optional right-aligned accelerator.
    pub fn command(id: u32, label: &str, accelerator: &str) -> Self {
        Self {
            id,
            label: String::from(label),
            accelerator: String::from(accelerator),
            is_separator: false,
            enabled: true,
            checked: false,
            is_radio: false,
            is_default: false,
            submenu: Vec::new(),
        }
    }

    /// Creates a horizontal menu separator (`MF_SEPARATOR`).
    pub fn separator() -> Self {
        Self {
            id: 0,
            label: String::new(),
            accelerator: String::new(),
            is_separator: true,
            enabled: false,
            checked: false,
            is_radio: false,
            is_default: false,
            submenu: Vec::new(),
        }
    }

    /// Creates a parent item that opens a cascaded submenu on 400ms hover or `Right`/`Enter`.
    pub fn submenu(id: u32, label: &str, children: Vec<MenuPopupItem>) -> Self {
        Self {
            id,
            label: String::from(label),
            accelerator: String::new(),
            is_separator: false,
            enabled: true,
            checked: false,
            is_radio: false,
            is_default: false,
            submenu: children,
        }
    }

    pub fn disabled(mut self) -> Self {
        self.enabled = false;
        self
    }

    pub fn checked(mut self) -> Self {
        self.checked = true;
        self
    }

    pub fn radio(mut self) -> Self {
        self.checked = true;
        self.is_radio = true;
        self
    }

    pub fn default_item(mut self) -> Self {
        self.is_default = true;
        self
    }

    pub fn has_submenu(&self) -> bool {
        !self.submenu.is_empty()
    }

    pub fn is_selectable(&self) -> bool {
        !self.is_separator
    }
}

/// A top-level menu bar entry (for example `&File`, `&Edit`, `&View`, `&Help`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuBarEntry {
    pub id: u32,
    pub label: String,
    pub enabled: bool,
    pub items: Vec<MenuPopupItem>,
}

impl MenuBarEntry {
    pub fn new(id: u32, label: &str, items: Vec<MenuPopupItem>) -> Self {
        Self {
            id,
            label: String::from(label),
            enabled: true,
            items,
        }
    }

    pub fn disabled(mut self) -> Self {
        self.enabled = false;
        self
    }
}

/// Parsed label text with `&` mnemonic markers resolved per Win32 `DrawText` rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedMnemonic {
    pub display: String,
    pub underline_index: Option<usize>,
    pub mnemonic_char: Option<char>,
}

/// Strips single `&` prefixes into mnemonic positions and collapses `&&` to `&`.
pub fn parse_mnemonic(raw: &str) -> ParsedMnemonic {
    let mut display = String::with_capacity(raw.len());
    let mut underline_index = None;
    let mut mnemonic_char = None;
    let mut chars = raw.chars().peekable();
    let mut char_pos = 0usize;

    while let Some(c) = chars.next() {
        if c == '&' {
            match chars.peek().copied() {
                Some('&') => {
                    chars.next();
                    display.push('&');
                    char_pos += 1;
                }
                Some(next_c) => {
                    chars.next();
                    if underline_index.is_none() {
                        underline_index = Some(char_pos);
                        mnemonic_char = Some(next_c.to_ascii_lowercase());
                    }
                    display.push(next_c);
                    char_pos += 1;
                }
                None => {}
            }
        } else {
            display.push(c);
            char_pos += 1;
        }
    }

    ParsedMnemonic {
        display,
        underline_index,
        mnemonic_char,
    }
}

/// Measures the rendered pixel width of an ASCII display string.
pub fn measure_text_px(text: &str) -> i32 {
    (text.chars().count() as i32) * MENU_CHAR_ADVANCE
}

/// Computes the exact vertically centered top Y coordinate for text of height
/// `text_h` inside a band starting at `band_y` with height `band_h`.
#[inline]
pub const fn centered_text_y(band_y: i32, band_h: i32, text_h: i32) -> i32 {
    band_y + (band_h - text_h) / 2
}

// ============================================================================
// Geometry & Exact Text-Alignment Layout
// ============================================================================

/// Exact layout rectangle for a single top-level menu bar item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuBarItemRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub text_x: i32,
    pub text_y: i32,
}

/// Exact layout rectangle for a single popup menu row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PopupItemRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub label_x: i32,
    pub accel_x: i32,
    pub text_y: i32,
}

/// Full popup window geometry and per-row layout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PopupLayout {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub gutter_x: i32,
    pub items: Vec<PopupItemRect>,
}

/// Computes exact horizontal positions and vertically centered text baselines
/// for every top-level entry in the menu bar.
pub fn compute_menu_bar_layout(
    bar_x: i32,
    bar_y: i32,
    metrics: MenuMetrics,
    entries: &[MenuBarEntry],
) -> Vec<MenuBarItemRect> {
    let mut rects = Vec::with_capacity(entries.len());
    let mut cursor_x = bar_x + 2;
    let text_y = centered_text_y(bar_y, metrics.bar_height, MENU_TEXT_HEIGHT);

    for entry in entries {
        let parsed = parse_mnemonic(&entry.label);
        let text_w = measure_text_px(&parsed.display);
        let item_w = text_w + metrics.item_pad_x * 2;
        rects.push(MenuBarItemRect {
            x: cursor_x,
            y: bar_y,
            w: item_w,
            h: metrics.bar_height,
            text_x: cursor_x + metrics.item_pad_x,
            text_y,
        });
        cursor_x += item_w;
    }

    rects
}

/// Computes exact popup window bounds, icon gutter divider X, right-aligned
/// accelerator columns, and vertically centered text baselines for every row.
pub fn compute_popup_layout(
    origin_x: i32,
    origin_y: i32,
    metrics: MenuMetrics,
    items: &[MenuPopupItem],
) -> PopupLayout {
    let mut max_label_w = 0i32;
    let mut max_accel_w = 0i32;
    let mut total_rows_h = 0i32;

    for item in items {
        if item.is_separator {
            total_rows_h += metrics.sep_h;
        } else {
            total_rows_h += metrics.popup_row_h;
            let parsed = parse_mnemonic(&item.label);
            let lw = measure_text_px(&parsed.display);
            if lw > max_label_w {
                max_label_w = lw;
            }
            if !item.accelerator.is_empty() {
                let aw = measure_text_px(&item.accelerator);
                if aw > max_accel_w {
                    max_accel_w = aw;
                }
            }
        }
    }

    let label_gap_after_gutter = 6;
    let accel_gap = if max_accel_w > 0 { 22 } else { 0 };
    let right_arrow_margin = 18;
    let content_w = (metrics.gutter_w
        + label_gap_after_gutter
        + max_label_w
        + accel_gap
        + max_accel_w
        + right_arrow_margin)
        .max(120);

    let popup_w = content_w + metrics.popup_pad_x * 2;
    let popup_h = total_rows_h + metrics.popup_pad_y * 2;
    let gutter_x = origin_x + metrics.popup_pad_x + metrics.gutter_w;
    let label_x = gutter_x + label_gap_after_gutter;
    let accel_right_edge = origin_x + popup_w - metrics.popup_pad_x - right_arrow_margin;

    let mut row_rects = Vec::with_capacity(items.len());
    let mut row_y = origin_y + metrics.popup_pad_y;

    for item in items {
        let row_h = if item.is_separator {
            metrics.sep_h
        } else {
            metrics.popup_row_h
        };
        let accel_w = measure_text_px(&item.accelerator);
        let accel_x = accel_right_edge - accel_w;
        let text_y = centered_text_y(row_y, row_h, MENU_TEXT_HEIGHT);
        row_rects.push(PopupItemRect {
            x: origin_x + metrics.popup_pad_x,
            y: row_y,
            w: content_w,
            h: row_h,
            label_x,
            accel_x,
            text_y,
        });
        row_y += row_h;
    }

    PopupLayout {
        x: origin_x,
        y: origin_y,
        w: popup_w,
        h: popup_h,
        gutter_x,
        items: row_rects,
    }
}

/// Computes the anchored origin for a top-level dropdown popup below its bar item.
pub fn popup_origin_for_bar_item(bar_item: MenuBarItemRect) -> (i32, i32) {
    (bar_item.x, bar_item.y + bar_item.h)
}

/// Computes the anchored origin for a cascaded submenu beside its parent popup row.
pub fn submenu_origin_for_parent_row(
    parent_layout: &PopupLayout,
    parent_row: PopupItemRect,
    metrics: MenuMetrics,
) -> (i32, i32) {
    (
        parent_layout.x + parent_layout.w - 3,
        parent_row.y - metrics.popup_pad_y,
    )
}

// ============================================================================
// 2. Smooth State & Animation Machine (`MenuBarController`)
// ============================================================================

/// Keyboard input events handled by `MenuBarController::on_key_down`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuKey {
    Alt,
    Left,
    Right,
    Up,
    Down,
    Enter,
    Escape,
    Char(char),
}

/// Outcome returned by mouse or keyboard interaction with the menu bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuAction {
    None,
    OpenedMenu(usize),
    ClosedMenu,
    ExecutedCommand(u32),
    OpenedSubmenu(usize),
    ToggledMnemonics(bool),
}

/// Interactive menu bar and dropdown popup state and animation controller.
#[derive(Debug, Clone)]
pub struct MenuBarController {
    pub edition: MenuEdition,
    pub metrics: MenuMetrics,
    pub entries: Vec<MenuBarEntry>,
    pub open_menu_idx: Option<usize>,
    pub hovered_bar_idx: Option<usize>,
    pub hovered_popup_idx: Option<usize>,
    pub bar_hover_weights: Vec<f32>,
    pub popup_hover_weights: Vec<f32>,
    pub popup_open_alpha: f32,
    pub closing_popup: Option<(usize, f32)>,
    pub alt_mnemonics_visible: bool,
    pub bar_focused: bool,
    pub submenu_hover_ms: f32,
    pub open_submenu_idx: Option<usize>,
    pub submenu_open_alpha: f32,
    pub hovered_submenu_item_idx: Option<usize>,
    pub last_executed_command: Option<u32>,
}

impl MenuBarController {
    /// Creates a new controller for the given Windows edition and menu entries.
    pub fn new(edition: MenuEdition, entries: Vec<MenuBarEntry>) -> Self {
        let count = entries.len();
        let metrics = MenuMetrics::for_edition(edition);
        Self {
            edition,
            metrics,
            entries,
            open_menu_idx: None,
            hovered_bar_idx: None,
            hovered_popup_idx: None,
            bar_hover_weights: vec![0.0; count],
            popup_hover_weights: Vec::new(),
            popup_open_alpha: 0.0,
            closing_popup: None,
            alt_mnemonics_visible: false,
            bar_focused: false,
            submenu_hover_ms: 0.0,
            open_submenu_idx: None,
            submenu_open_alpha: 0.0,
            hovered_submenu_item_idx: None,
            last_executed_command: None,
        }
    }

    /// Switches the active Windows edition and updates all metrics immediately.
    pub fn set_edition(&mut self, edition: MenuEdition) {
        self.edition = edition;
        self.metrics = MenuMetrics::for_edition(edition);
        if self.open_menu_idx.is_some() && self.metrics.fade_in_ms <= 0.0 {
            self.popup_open_alpha = 1.0;
        }
        if self.metrics.fade_out_ms <= 0.0 {
            self.closing_popup = None;
        }
    }

    /// Opens the top-level menu at `idx`, resetting fade-in and hover weights cleanly.
    pub fn open_menu(&mut self, idx: usize) -> MenuAction {
        if idx >= self.entries.len() || !self.entries[idx].enabled {
            return MenuAction::None;
        }
        let switching = self.open_menu_idx.is_some() && self.open_menu_idx != Some(idx);
        if switching {
            // Instant hover-switch discards any prior closing popup so menus never overlap.
            self.closing_popup = None;
        }
        self.open_menu_idx = Some(idx);
        self.hovered_bar_idx = Some(idx);
        self.hovered_popup_idx = None;
        self.open_submenu_idx = None;
        self.hovered_submenu_item_idx = None;
        self.submenu_hover_ms = 0.0;
        self.submenu_open_alpha = 0.0;
        self.popup_hover_weights = vec![0.0; self.entries[idx].items.len()];
        self.popup_open_alpha = if self.metrics.fade_in_ms > 0.0 {
            0.0
        } else {
            1.0
        };
        if idx < self.bar_hover_weights.len() && self.metrics.hover_fade_ms <= 0.0 {
            for (i, w) in self.bar_hover_weights.iter_mut().enumerate() {
                *w = if i == idx { 1.0 } else { 0.0 };
            }
        }
        MenuAction::OpenedMenu(idx)
    }

    /// Closes the currently open menu, starting a smooth fade-out when supported.
    pub fn close_menu(&mut self) -> MenuAction {
        let Some(old_idx) = self.open_menu_idx.take() else {
            self.bar_focused = false;
            self.alt_mnemonics_visible = false;
            return MenuAction::None;
        };

        if self.metrics.fade_out_ms > 0.0 && self.popup_open_alpha > 0.0 {
            self.closing_popup = Some((old_idx, self.popup_open_alpha));
        } else {
            self.closing_popup = None;
        }

        self.popup_open_alpha = 0.0;
        self.hovered_popup_idx = None;
        self.popup_hover_weights.clear();
        self.open_submenu_idx = None;
        self.hovered_submenu_item_idx = None;
        self.submenu_hover_ms = 0.0;
        self.submenu_open_alpha = 0.0;
        self.bar_focused = false;
        self.alt_mnemonics_visible = false;
        MenuAction::ClosedMenu
    }

    /// Handles pointer motion over the menu bar, open dropdown, and open submenu.
    /// When a menu is already open, moving onto another top-level header performs
    /// an instant hover-switch and resets the popup fade-in cleanly.
    pub fn on_mouse_move(
        &mut self,
        bar_x: i32,
        bar_y: i32,
        bar_w: i32,
        mx: i32,
        my: i32,
    ) -> MenuAction {
        let bar_rects = compute_menu_bar_layout(bar_x, bar_y, self.metrics, &self.entries);

        // 1. Check top-level menu bar hit-test.
        if mx >= bar_x && mx < bar_x + bar_w && my >= bar_y && my < bar_y + self.metrics.bar_height
        {
            let mut hit_bar = None;
            for (idx, rect) in bar_rects.iter().enumerate() {
                if point_in_rect(mx, my, rect.x, rect.y, rect.w, rect.h)
                    && self.entries[idx].enabled
                {
                    hit_bar = Some(idx);
                    break;
                }
            }
            self.hovered_bar_idx = hit_bar;

            if let Some(new_idx) = hit_bar {
                if let Some(cur_idx) = self.open_menu_idx {
                    if new_idx != cur_idx {
                        return self.open_menu(new_idx);
                    }
                }
            }
            return MenuAction::None;
        }

        // Pointer left the bar band.
        if self.open_menu_idx.is_none() {
            self.hovered_bar_idx = None;
            return MenuAction::None;
        }

        // 2. Check open cascade submenu hit-test first so moving into the submenu
        // preserves parent selection.
        let open_idx = match self.open_menu_idx {
            Some(i) => i,
            None => return MenuAction::None,
        };
        let (px, py) = popup_origin_for_bar_item(bar_rects[open_idx]);
        let popup_layout = compute_popup_layout(px, py, self.metrics, &self.entries[open_idx].items);

        if let Some(sub_idx) = self.open_submenu_idx {
            if sub_idx < self.entries[open_idx].items.len() {
                let parent_item = &self.entries[open_idx].items[sub_idx];
                if parent_item.has_submenu() {
                    let (sx, sy) = submenu_origin_for_parent_row(
                        &popup_layout,
                        popup_layout.items[sub_idx],
                        self.metrics,
                    );
                    let sub_layout =
                        compute_popup_layout(sx, sy, self.metrics, &parent_item.submenu);
                    if point_in_rect(mx, my, sub_layout.x, sub_layout.y, sub_layout.w, sub_layout.h)
                    {
                        self.hovered_submenu_item_idx = None;
                        for (i, r) in sub_layout.items.iter().enumerate() {
                            if point_in_rect(mx, my, r.x, r.y, r.w, r.h)
                                && parent_item.submenu[i].is_selectable()
                            {
                                self.hovered_submenu_item_idx = Some(i);
                                break;
                            }
                        }
                        return MenuAction::None;
                    }
                }
            }
        }

        // 3. Check primary open dropdown popup hit-test.
        if point_in_rect(
            mx,
            my,
            popup_layout.x,
            popup_layout.y,
            popup_layout.w,
            popup_layout.h,
        ) {
            self.hovered_submenu_item_idx = None;
            let mut hit_row = None;
            for (i, r) in popup_layout.items.iter().enumerate() {
                if point_in_rect(mx, my, r.x, r.y, r.w, r.h)
                    && self.entries[open_idx].items[i].is_selectable()
                {
                    hit_row = Some(i);
                    break;
                }
            }
            if hit_row != self.hovered_popup_idx {
                self.hovered_popup_idx = hit_row;
                self.submenu_hover_ms = 0.0;
                if let Some(r_idx) = hit_row {
                    if self.open_submenu_idx.is_some() && self.open_submenu_idx != Some(r_idx) {
                        self.open_submenu_idx = None;
                        self.submenu_open_alpha = 0.0;
                    }
                }
            }
            return MenuAction::None;
        }

        // Pointer is outside both bar and popup while open.
        if self.open_submenu_idx.is_none() {
            self.hovered_popup_idx = None;
            self.submenu_hover_ms = 0.0;
        }
        MenuAction::None
    }

    /// Handles left mouse button press on the menu bar, dropdown, submenu, or outside.
    pub fn on_mouse_down(
        &mut self,
        bar_x: i32,
        bar_y: i32,
        bar_w: i32,
        mx: i32,
        my: i32,
    ) -> MenuAction {
        let bar_rects = compute_menu_bar_layout(bar_x, bar_y, self.metrics, &self.entries);

        // 1. Click on top-level menu bar toggles the clicked header.
        if mx >= bar_x && mx < bar_x + bar_w && my >= bar_y && my < bar_y + self.metrics.bar_height
        {
            for (idx, rect) in bar_rects.iter().enumerate() {
                if point_in_rect(mx, my, rect.x, rect.y, rect.w, rect.h)
                    && self.entries[idx].enabled
                {
                    if self.open_menu_idx == Some(idx) {
                        return self.close_menu();
                    } else {
                        return self.open_menu(idx);
                    }
                }
            }
            return self.close_menu();
        }

        let Some(open_idx) = self.open_menu_idx else {
            return MenuAction::None;
        };

        let (px, py) = popup_origin_for_bar_item(bar_rects[open_idx]);
        let popup_layout = compute_popup_layout(px, py, self.metrics, &self.entries[open_idx].items);

        // 2. Click inside open cascade submenu.
        if let Some(sub_idx) = self.open_submenu_idx {
            if sub_idx < self.entries[open_idx].items.len() {
                let parent_item = &self.entries[open_idx].items[sub_idx];
                if parent_item.has_submenu() {
                    let (sx, sy) = submenu_origin_for_parent_row(
                        &popup_layout,
                        popup_layout.items[sub_idx],
                        self.metrics,
                    );
                    let sub_layout =
                        compute_popup_layout(sx, sy, self.metrics, &parent_item.submenu);
                    if point_in_rect(mx, my, sub_layout.x, sub_layout.y, sub_layout.w, sub_layout.h)
                    {
                        for (i, r) in sub_layout.items.iter().enumerate() {
                            if point_in_rect(mx, my, r.x, r.y, r.w, r.h) {
                                let child = &parent_item.submenu[i];
                                if !child.is_separator && child.enabled {
                                    let cmd_id = child.id;
                                    self.last_executed_command = Some(cmd_id);
                                    self.close_menu();
                                    return MenuAction::ExecutedCommand(cmd_id);
                                }
                                return MenuAction::None;
                            }
                        }
                        return MenuAction::None;
                    }
                }
            }
        }

        // 3. Click inside primary popup.
        if point_in_rect(
            mx,
            my,
            popup_layout.x,
            popup_layout.y,
            popup_layout.w,
            popup_layout.h,
        ) {
            for (i, r) in popup_layout.items.iter().enumerate() {
                if point_in_rect(mx, my, r.x, r.y, r.w, r.h) {
                    let item = &self.entries[open_idx].items[i];
                    if item.is_separator || !item.enabled {
                        return MenuAction::None;
                    }
                    if item.has_submenu() {
                        self.open_submenu_idx = Some(i);
                        self.submenu_open_alpha = if self.metrics.fade_in_ms > 0.0 {
                            0.0
                        } else {
                            1.0
                        };
                        self.hovered_submenu_item_idx =
                            first_selectable_index(&item.submenu);
                        return MenuAction::OpenedSubmenu(i);
                    }
                    let cmd_id = item.id;
                    self.last_executed_command = Some(cmd_id);
                    self.close_menu();
                    return MenuAction::ExecutedCommand(cmd_id);
                }
            }
            return MenuAction::None;
        }

        // 4. Click outside dismisses the open menu with fade-out.
        self.close_menu()
    }

    /// Handles keyboard navigation (`Alt`, `Left`, `Right`, `Up`, `Down`,
    /// `Enter`, `Escape`, and mnemonic characters).
    pub fn on_key_down(&mut self, key: MenuKey) -> MenuAction {
        match key {
            MenuKey::Alt => {
                if self.open_menu_idx.is_some() {
                    self.close_menu();
                    return MenuAction::ToggledMnemonics(false);
                }
                if self.bar_focused || self.alt_mnemonics_visible {
                    self.bar_focused = false;
                    self.alt_mnemonics_visible = false;
                    self.hovered_bar_idx = None;
                    MenuAction::ToggledMnemonics(false)
                } else {
                    self.bar_focused = true;
                    self.alt_mnemonics_visible = true;
                    self.hovered_bar_idx = self.first_enabled_bar_index();
                    MenuAction::ToggledMnemonics(true)
                }
            }
            MenuKey::Escape => {
                if self.open_submenu_idx.is_some() {
                    self.open_submenu_idx = None;
                    self.hovered_submenu_item_idx = None;
                    self.submenu_open_alpha = 0.0;
                    self.submenu_hover_ms = 0.0;
                    return MenuAction::None;
                }
                if self.open_menu_idx.is_some() {
                    return self.close_menu();
                }
                if self.bar_focused || self.alt_mnemonics_visible {
                    self.bar_focused = false;
                    self.alt_mnemonics_visible = false;
                    self.hovered_bar_idx = None;
                    return MenuAction::ClosedMenu;
                }
                MenuAction::None
            }
            MenuKey::Right => {
                if let Some(open_idx) = self.open_menu_idx {
                    // If focused popup item has a submenu and it is not open yet, open it.
                    if self.open_submenu_idx.is_none() {
                        if let Some(p_idx) = self.hovered_popup_idx {
                            let item = &self.entries[open_idx].items[p_idx];
                            if item.enabled && item.has_submenu() {
                                self.open_submenu_idx = Some(p_idx);
                                self.submenu_open_alpha = if self.metrics.fade_in_ms > 0.0 {
                                    0.0
                                } else {
                                    1.0
                                };
                                self.hovered_submenu_item_idx =
                                    first_selectable_index(&item.submenu);
                                return MenuAction::OpenedSubmenu(p_idx);
                            }
                        }
                    }
                    if let Some(next) = self.step_bar_index(open_idx, 1) {
                        let act = self.open_menu(next);
                        self.hovered_popup_idx =
                            first_selectable_index(&self.entries[next].items);
                        return act;
                    }
                } else if self.bar_focused {
                    let cur = self.hovered_bar_idx.unwrap_or(0);
                    self.hovered_bar_idx = self.step_bar_index(cur, 1);
                }
                MenuAction::None
            }
            MenuKey::Left => {
                if self.open_submenu_idx.is_some() {
                    self.open_submenu_idx = None;
                    self.hovered_submenu_item_idx = None;
                    self.submenu_open_alpha = 0.0;
                    self.submenu_hover_ms = 0.0;
                    return MenuAction::None;
                }
                if let Some(open_idx) = self.open_menu_idx {
                    if let Some(prev) = self.step_bar_index(open_idx, -1) {
                        let act = self.open_menu(prev);
                        self.hovered_popup_idx =
                            first_selectable_index(&self.entries[prev].items);
                        return act;
                    }
                } else if self.bar_focused {
                    let cur = self.hovered_bar_idx.unwrap_or(0);
                    self.hovered_bar_idx = self.step_bar_index(cur, -1);
                }
                MenuAction::None
            }
            MenuKey::Down => self.step_vertical(1),
            MenuKey::Up => self.step_vertical(-1),
            MenuKey::Enter => {
                if let Some(open_idx) = self.open_menu_idx {
                    if let Some(sub_idx) = self.open_submenu_idx {
                        if let Some(child_idx) = self.hovered_submenu_item_idx {
                            let child = &self.entries[open_idx].items[sub_idx].submenu[child_idx];
                            if !child.is_separator && child.enabled {
                                let cmd = child.id;
                                self.last_executed_command = Some(cmd);
                                self.close_menu();
                                return MenuAction::ExecutedCommand(cmd);
                            }
                        }
                        return MenuAction::None;
                    }
                    if let Some(p_idx) = self.hovered_popup_idx {
                        let item = &self.entries[open_idx].items[p_idx];
                        if !item.is_separator && item.enabled {
                            if item.has_submenu() {
                                self.open_submenu_idx = Some(p_idx);
                                self.submenu_open_alpha = if self.metrics.fade_in_ms > 0.0 {
                                    0.0
                                } else {
                                    1.0
                                };
                                self.hovered_submenu_item_idx =
                                    first_selectable_index(&item.submenu);
                                return MenuAction::OpenedSubmenu(p_idx);
                            }
                            let cmd = item.id;
                            self.last_executed_command = Some(cmd);
                            self.close_menu();
                            return MenuAction::ExecutedCommand(cmd);
                        }
                    }
                } else if self.bar_focused {
                    if let Some(bar_idx) = self.hovered_bar_idx.or_else(|| self.first_enabled_bar_index()) {
                        let act = self.open_menu(bar_idx);
                        self.hovered_popup_idx =
                            first_selectable_index(&self.entries[bar_idx].items);
                        return act;
                    }
                }
                MenuAction::None
            }
            MenuKey::Char(ch) => {
                let target = ch.to_ascii_lowercase();
                if let Some(open_idx) = self.open_menu_idx {
                    if let Some(sub_idx) = self.open_submenu_idx {
                        let children = &self.entries[open_idx].items[sub_idx].submenu;
                        for child in children {
                            if !child.is_separator && child.enabled {
                                if parse_mnemonic(&child.label).mnemonic_char == Some(target) {
                                    let cmd = child.id;
                                    self.last_executed_command = Some(cmd);
                                    self.close_menu();
                                    return MenuAction::ExecutedCommand(cmd);
                                }
                            }
                        }
                        return MenuAction::None;
                    }
                    for (i, item) in self.entries[open_idx].items.iter().enumerate() {
                        if !item.is_separator && item.enabled {
                            if parse_mnemonic(&item.label).mnemonic_char == Some(target) {
                                if item.has_submenu() {
                                    self.hovered_popup_idx = Some(i);
                                    self.open_submenu_idx = Some(i);
                                    self.submenu_open_alpha = if self.metrics.fade_in_ms > 0.0 {
                                        0.0
                                    } else {
                                        1.0
                                    };
                                    self.hovered_submenu_item_idx =
                                        first_selectable_index(&item.submenu);
                                    return MenuAction::OpenedSubmenu(i);
                                }
                                let cmd = item.id;
                                self.last_executed_command = Some(cmd);
                                self.close_menu();
                                return MenuAction::ExecutedCommand(cmd);
                            }
                        }
                    }
                } else if self.alt_mnemonics_visible || self.bar_focused {
                    for (idx, entry) in self.entries.iter().enumerate() {
                        if entry.enabled
                            && parse_mnemonic(&entry.label).mnemonic_char == Some(target)
                        {
                            let act = self.open_menu(idx);
                            self.hovered_popup_idx =
                                first_selectable_index(&self.entries[idx].items);
                            return act;
                        }
                    }
                }
                MenuAction::None
            }
        }
    }

    /// Advances all fade-in, fade-out, hover crossfade, and submenu delay timers.
    /// Returns `true` if any animation state changed and requires a redraw.
    pub fn tick(&mut self, dt_ms: f32) -> bool {
        if !dt_ms.is_finite() || dt_ms <= 0.0 {
            return false;
        }
        let mut changed = false;

        // 1. Top-level menu bar hover weight transitions.
        if self.bar_hover_weights.len() != self.entries.len() {
            self.bar_hover_weights.resize(self.entries.len(), 0.0);
        }
        for (i, weight) in self.bar_hover_weights.iter_mut().enumerate() {
            let target = if self.hovered_bar_idx == Some(i) || self.open_menu_idx == Some(i) {
                1.0
            } else {
                0.0
            };
            if advance_weight(weight, target, dt_ms, self.metrics.hover_fade_ms) {
                changed = true;
            }
        }

        // 2. Open popup item hover weight transitions.
        if let Some(open_idx) = self.open_menu_idx {
            let item_count = self.entries[open_idx].items.len();
            if self.popup_hover_weights.len() != item_count {
                self.popup_hover_weights.resize(item_count, 0.0);
            }
            for (i, weight) in self.popup_hover_weights.iter_mut().enumerate() {
                let target = if self.hovered_popup_idx == Some(i) {
                    1.0
                } else {
                    0.0
                };
                if advance_weight(weight, target, dt_ms, self.metrics.hover_fade_ms) {
                    changed = true;
                }
            }

            // 3. Popup fade-in curve.
            if self.popup_open_alpha < 1.0 {
                if self.metrics.fade_in_ms <= 0.0 {
                    self.popup_open_alpha = 1.0;
                } else {
                    self.popup_open_alpha =
                        (self.popup_open_alpha + dt_ms / self.metrics.fade_in_ms).min(1.0);
                }
                changed = true;
            }

            // 4. Submenu 400ms hover delay (`SPI_GETMENUSHOWDELAY`).
            let mut just_opened_submenu = false;
            if let Some(p_idx) = self.hovered_popup_idx {
                if p_idx < self.entries[open_idx].items.len() {
                    let item = &self.entries[open_idx].items[p_idx];
                    if item.enabled
                        && item.has_submenu()
                        && self.open_submenu_idx != Some(p_idx)
                    {
                        self.submenu_hover_ms += dt_ms;
                        changed = true;
                        if self.submenu_hover_ms >= self.metrics.submenu_delay_ms {
                            self.open_submenu_idx = Some(p_idx);
                            self.submenu_open_alpha = if self.metrics.fade_in_ms > 0.0 {
                                0.0
                            } else {
                                1.0
                            };
                            self.hovered_submenu_item_idx = None;
                            just_opened_submenu = true;
                        }
                    }
                }
            }

            // 5. Cascade submenu fade-in curve.
            if !just_opened_submenu && self.open_submenu_idx.is_some() && self.submenu_open_alpha < 1.0 {
                if self.metrics.fade_in_ms <= 0.0 {
                    self.submenu_open_alpha = 1.0;
                } else {
                    self.submenu_open_alpha =
                        (self.submenu_open_alpha + dt_ms / self.metrics.fade_in_ms).min(1.0);
                }
                changed = true;
            }
        }

        // 6. Closing popup fade-out curve.
        if let Some((closing_idx, alpha)) = self.closing_popup {
            if self.metrics.fade_out_ms <= 0.0 {
                self.closing_popup = None;
            } else {
                let next_alpha = alpha - dt_ms / self.metrics.fade_out_ms;
                if next_alpha <= 0.0 {
                    self.closing_popup = None;
                } else {
                    self.closing_popup = Some((closing_idx, next_alpha));
                }
            }
            changed = true;
        }

        changed
    }

    fn first_enabled_bar_index(&self) -> Option<usize> {
        self.entries.iter().position(|e| e.enabled)
    }

    fn step_bar_index(&self, current: usize, delta: i32) -> Option<usize> {
        let len = self.entries.len();
        if len == 0 {
            return None;
        }
        let mut idx = current;
        for _ in 0..len {
            idx = if delta >= 0 {
                (idx + 1) % len
            } else {
                (idx + len - 1) % len
            };
            if self.entries[idx].enabled {
                return Some(idx);
            }
        }
        None
    }

    fn step_vertical(&mut self, delta: i32) -> MenuAction {
        if let Some(open_idx) = self.open_menu_idx {
            if let Some(sub_idx) = self.open_submenu_idx {
                let children = &self.entries[open_idx].items[sub_idx].submenu;
                self.hovered_submenu_item_idx =
                    step_selectable_index(children, self.hovered_submenu_item_idx, delta);
                return MenuAction::None;
            }
            let items = &self.entries[open_idx].items;
            let next = step_selectable_index(items, self.hovered_popup_idx, delta);
            if next != self.hovered_popup_idx {
                self.hovered_popup_idx = next;
                self.submenu_hover_ms = 0.0;
            }
            return MenuAction::None;
        }

        if self.bar_focused {
            if let Some(bar_idx) = self.hovered_bar_idx.or_else(|| self.first_enabled_bar_index()) {
                let act = self.open_menu(bar_idx);
                let items = &self.entries[bar_idx].items;
                self.hovered_popup_idx = if delta >= 0 {
                    first_selectable_index(items)
                } else {
                    last_selectable_index(items)
                };
                return act;
            }
        }

        MenuAction::None
    }
}

fn advance_weight(weight: &mut f32, target: f32, dt_ms: f32, duration_ms: f32) -> bool {
    let diff = target - *weight;
    if diff.abs() <= 1e-6 {
        if *weight != target {
            *weight = target;
            return true;
        }
        return false;
    }
    if duration_ms <= 0.0 {
        *weight = target;
        return true;
    }
    let step = dt_ms / duration_ms;
    if diff > 0.0 {
        *weight = (*weight + step).min(target);
    } else {
        *weight = (*weight - step).max(target);
    }
    true
}

fn first_selectable_index(items: &[MenuPopupItem]) -> Option<usize> {
    items.iter().position(|item| item.is_selectable())
}

fn last_selectable_index(items: &[MenuPopupItem]) -> Option<usize> {
    items.iter().rposition(|item| item.is_selectable())
}

fn step_selectable_index(
    items: &[MenuPopupItem],
    current: Option<usize>,
    delta: i32,
) -> Option<usize> {
    let len = items.len();
    if len == 0 {
        return None;
    }
    let mut idx = match current {
        Some(c) => c,
        None => {
            return if delta >= 0 {
                first_selectable_index(items)
            } else {
                last_selectable_index(items)
            };
        }
    };
    for _ in 0..len {
        idx = if delta >= 0 {
            (idx + 1) % len
        } else {
            (idx + len - 1) % len
        };
        if items[idx].is_selectable() {
            return Some(idx);
        }
    }
    None
}

#[inline]
fn point_in_rect(px: i32, py: i32, rx: i32, ry: i32, rw: i32, rh: i32) -> bool {
    px >= rx && px < rx + rw && py >= ry && py < ry + rh
}

// ============================================================================
// 3. Exact Centered Text Baseline & RGBA32 Renderer
// ============================================================================

/// Renders the top-level Windows menu bar into an RGBA32 (`0xAARRGGBB`) framebuffer.
pub fn render_menu_bar_rgba32(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    bar_x: i32,
    bar_y: i32,
    bar_w: i32,
    ctrl: &MenuBarController,
) {
    let m = ctrl.metrics;
    let pal = MenuPalette::for_edition(ctrl.edition);

    // Background band and bottom hairline.
    fill_vgrad_rect(
        fb,
        fb_w,
        fb_h,
        bar_x,
        bar_y,
        bar_w,
        m.bar_height,
        pal.bar_bg_top,
        pal.bar_bg_bottom,
        1.0,
    );
    fill_solid_rect(
        fb,
        fb_w,
        fb_h,
        bar_x,
        bar_y + m.bar_height - 1,
        bar_w,
        1,
        pal.bar_border_bottom,
        1.0,
    );

    let bar_rects = compute_menu_bar_layout(bar_x, bar_y, m, &ctrl.entries);
    let show_mnemonics = ctrl.alt_mnemonics_visible
        || matches!(
            ctrl.edition,
            MenuEdition::Win31 | MenuEdition::Win95 | MenuEdition::Win98 | MenuEdition::WinNt4
        );

    for (idx, (entry, rect)) in ctrl.entries.iter().zip(bar_rects.iter()).enumerate() {
        let is_open = ctrl.open_menu_idx == Some(idx);
        let weight = ctrl.bar_hover_weights.get(idx).copied().unwrap_or(0.0);
        let is_hot = weight > 0.001 && !is_open;
        let parsed = parse_mnemonic(&entry.label);

        let mut text_offset_x = 0;
        let mut text_offset_y = 0;

        if entry.enabled {
            if ctrl.edition.is_classic() {
                if ctrl.edition == MenuEdition::Win31 {
                    if is_open || is_hot {
                        fill_solid_rect(
                            fb,
                            fb_w,
                            fb_h,
                            rect.x,
                            rect.y + 1,
                            rect.w,
                            rect.h - 2,
                            pal.bar_open_top,
                            1.0,
                        );
                    }
                } else if is_open {
                    // Classic 95/98/Me/NT4/2k sunken bevel + (+1, +1) text shift.
                    draw_bevel_rect(
                        fb,
                        fb_w,
                        fb_h,
                        rect.x,
                        rect.y + 1,
                        rect.w,
                        rect.h - 2,
                        pal.bevel_shadow,
                        pal.bevel_light,
                        1.0,
                    );
                    text_offset_x = 1;
                    text_offset_y = 1;
                } else if is_hot {
                    // Classic raised 3D hover bevel.
                    draw_bevel_rect(
                        fb,
                        fb_w,
                        fb_h,
                        rect.x,
                        rect.y + 1,
                        rect.w,
                        rect.h - 2,
                        pal.bevel_light,
                        pal.bevel_shadow,
                        1.0,
                    );
                }
            } else if ctrl.edition == MenuEdition::WinXp {
                let eff_alpha = if is_open { 1.0 } else { weight };
                if eff_alpha > 0.001 {
                    fill_solid_rect(
                        fb,
                        fb_w,
                        fb_h,
                        rect.x,
                        rect.y + 1,
                        rect.w,
                        rect.h - 2,
                        pal.bar_hot_top,
                        eff_alpha,
                    );
                }
            } else if ctrl.edition.is_aero() {
                let eff_alpha = if is_open { 1.0 } else { weight };
                if eff_alpha > 0.001 {
                    let (top, bot, border) = if is_open {
                        (pal.bar_open_top, pal.bar_open_bottom, pal.bar_open_border)
                    } else {
                        (pal.bar_hot_top, pal.bar_hot_bottom, pal.bar_hot_border)
                    };
                    draw_rounded_vgrad_pill(
                        fb,
                        fb_w,
                        fb_h,
                        rect.x,
                        rect.y + 1,
                        rect.w,
                        rect.h - 2,
                        m.item_corner_radius,
                        top,
                        bot,
                        border,
                        eff_alpha,
                    );
                }
            } else if ctrl.edition.is_modern_flat() {
                let eff_alpha = if is_open { 1.0 } else { weight };
                if eff_alpha > 0.001 {
                    let (fill, border) = if is_open {
                        (pal.bar_open_top, pal.bar_open_border)
                    } else {
                        (pal.bar_hot_top, pal.bar_hot_border)
                    };
                    fill_solid_rect(
                        fb,
                        fb_w,
                        fb_h,
                        rect.x,
                        rect.y + 1,
                        rect.w,
                        rect.h - 2,
                        fill,
                        eff_alpha,
                    );
                    draw_rect_outline(
                        fb,
                        fb_w,
                        fb_h,
                        rect.x,
                        rect.y + 1,
                        rect.w,
                        rect.h - 2,
                        border,
                        eff_alpha,
                    );
                }
            } else if ctrl.edition == MenuEdition::Win11 {
                let eff_alpha = if is_open { 1.0 } else { weight };
                if eff_alpha > 0.001 {
                    let (fill, border) = if is_open {
                        (pal.bar_open_top, pal.bar_open_border)
                    } else {
                        (pal.bar_hot_top, pal.bar_hot_border)
                    };
                    draw_rounded_vgrad_pill(
                        fb,
                        fb_w,
                        fb_h,
                        rect.x + 1,
                        rect.y + 2,
                        rect.w - 2,
                        rect.h - 4,
                        m.item_corner_radius,
                        fill,
                        fill,
                        border,
                        eff_alpha,
                    );
                }
            }
        }

        let text_color = if !entry.enabled {
            pal.bar_text_disabled
        } else if is_open {
            pal.bar_text_open
        } else if is_hot {
            lerp_argb(pal.bar_text, pal.bar_text_hot, weight)
        } else {
            pal.bar_text
        };

        draw_bitmap_text(
            fb,
            fb_w,
            fb_h,
            rect.text_x + text_offset_x,
            rect.text_y + text_offset_y,
            &parsed.display,
            text_color,
            1.0,
            if show_mnemonics {
                parsed.underline_index
            } else {
                None
            },
        );
    }
}

/// Renders the active dropdown popup menu (plus any closing fade-out popup and
/// any open cascaded submenu) into an RGBA32 (`0xAARRGGBB`) framebuffer.
pub fn render_popup_menu_rgba32(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    bar_x: i32,
    bar_y: i32,
    _bar_w: i32,
    ctrl: &MenuBarController,
) {
    let bar_rects = compute_menu_bar_layout(bar_x, bar_y, ctrl.metrics, &ctrl.entries);

    // 1. Render fading-out popup if present.
    if let Some((closing_idx, alpha)) = ctrl.closing_popup {
        if closing_idx < ctrl.entries.len() && alpha > 0.001 {
            let (px, py) = popup_origin_for_bar_item(bar_rects[closing_idx]);
            render_single_popup_rgba32(
                fb,
                fb_w,
                fb_h,
                px,
                py,
                ctrl.edition,
                ctrl.metrics,
                &ctrl.entries[closing_idx].items,
                None,
                &[],
                alpha,
                false,
                ctrl.alt_mnemonics_visible,
            );
        }
    }

    // 2. Render active open popup.
    let Some(open_idx) = ctrl.open_menu_idx else {
        return;
    };
    if open_idx >= ctrl.entries.len() || ctrl.popup_open_alpha <= 0.001 {
        return;
    }

    let (px, py) = popup_origin_for_bar_item(bar_rects[open_idx]);
    render_single_popup_rgba32(
        fb,
        fb_w,
        fb_h,
        px,
        py,
        ctrl.edition,
        ctrl.metrics,
        &ctrl.entries[open_idx].items,
        ctrl.hovered_popup_idx,
        &ctrl.popup_hover_weights,
        ctrl.popup_open_alpha,
        true,
        ctrl.alt_mnemonics_visible,
    );

    // 3. Render cascaded submenu if open.
    if let Some(sub_idx) = ctrl.open_submenu_idx {
        if sub_idx < ctrl.entries[open_idx].items.len() && ctrl.submenu_open_alpha > 0.001 {
            let parent_item = &ctrl.entries[open_idx].items[sub_idx];
            if parent_item.has_submenu() {
                let parent_layout =
                    compute_popup_layout(px, py, ctrl.metrics, &ctrl.entries[open_idx].items);
                let (sx, sy) = submenu_origin_for_parent_row(
                    &parent_layout,
                    parent_layout.items[sub_idx],
                    ctrl.metrics,
                );
                render_single_popup_rgba32(
                    fb,
                    fb_w,
                    fb_h,
                    sx,
                    sy,
                    ctrl.edition,
                    ctrl.metrics,
                    &parent_item.submenu,
                    ctrl.hovered_submenu_item_idx,
                    &[],
                    ctrl.submenu_open_alpha,
                    true,
                    ctrl.alt_mnemonics_visible,
                );
            }
        }
    }
}

/// Computes the vertical slide-in offset in pixels for a popup at `alpha` (`0.0..=1.0`).
/// Windows 11 slides smoothly down by 4px during fade-in (`-4..=0`).
pub fn popup_slide_offset_y(metrics: MenuMetrics, alpha: f32, is_opening: bool) -> i32 {
    if !is_opening || metrics.slide_in_px <= 0 {
        return 0;
    }
    let clamped = alpha.clamp(0.0, 1.0);
    // Cubic ease-out for crisp Fluent reveal.
    let inv = 1.0 - clamped;
    let eased = 1.0 - inv * inv * inv;
    let remaining = (1.0 - eased) * (metrics.slide_in_px as f32);
    -((remaining + 0.5) as i32)
}

#[allow(clippy::too_many_arguments)]
fn render_single_popup_rgba32(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    origin_x: i32,
    origin_y: i32,
    edition: MenuEdition,
    metrics: MenuMetrics,
    items: &[MenuPopupItem],
    hovered_idx: Option<usize>,
    hover_weights: &[f32],
    alpha: f32,
    is_opening: bool,
    alt_mnemonics_visible: bool,
) {
    let alpha = alpha.clamp(0.0, 1.0);
    if alpha <= 0.001 {
        return;
    }

    let slide_y = popup_slide_offset_y(metrics, alpha, is_opening);
    let layout = compute_popup_layout(origin_x, origin_y + slide_y, metrics, items);
    let pal = MenuPalette::for_edition(edition);

    // 1. Soft bottom-right drop shadow (XP 3px, Vista/7/8.1/10 4px, Win11 6px).
    if metrics.drop_shadow_px > 0 {
        draw_drop_shadow(
            fb,
            fb_w,
            fb_h,
            layout.x,
            layout.y,
            layout.w,
            layout.h,
            metrics.corner_radius,
            metrics.drop_shadow_px,
            alpha,
        );
    }

    // 2. Popup surface & frame.
    if metrics.corner_radius > 0 {
        draw_rounded_vgrad_pill(
            fb,
            fb_w,
            fb_h,
            layout.x,
            layout.y,
            layout.w,
            layout.h,
            metrics.corner_radius,
            pal.popup_bg,
            pal.popup_bg,
            pal.popup_border,
            alpha,
        );
    } else {
        fill_solid_rect(
            fb,
            fb_w,
            fb_h,
            layout.x,
            layout.y,
            layout.w,
            layout.h,
            pal.popup_bg,
            alpha,
        );
        if edition.is_classic() && edition != MenuEdition::Win31 {
            // Classic 2px EDGE_RAISED 3D frame.
            draw_bevel_rect(
                fb,
                fb_w,
                fb_h,
                layout.x,
                layout.y,
                layout.w,
                layout.h,
                pal.popup_inner_border,
                pal.bevel_dark_shadow,
                alpha,
            );
            draw_bevel_rect(
                fb,
                fb_w,
                fb_h,
                layout.x + 1,
                layout.y + 1,
                layout.w - 2,
                layout.h - 2,
                pal.bevel_light,
                pal.bevel_shadow,
                alpha,
            );
        } else {
            draw_rect_outline(
                fb,
                fb_w,
                fb_h,
                layout.x,
                layout.y,
                layout.w,
                layout.h,
                pal.popup_border,
                alpha,
            );
            if edition.is_aero() {
                draw_rect_outline(
                    fb,
                    fb_w,
                    fb_h,
                    layout.x + 1,
                    layout.y + 1,
                    layout.w - 2,
                    layout.h - 2,
                    pal.popup_inner_border,
                    alpha,
                );
            }
        }
    }

    // 3. Vista / Windows 7 1px `#E2E3E3` vertical gutter divider + `#FFFFFF` highlight.
    if metrics.has_gutter_divider {
        fill_solid_rect(
            fb,
            fb_w,
            fb_h,
            layout.gutter_x,
            layout.y + metrics.popup_pad_y,
            1,
            layout.h - metrics.popup_pad_y * 2,
            pal.popup_gutter_divider,
            alpha,
        );
        fill_solid_rect(
            fb,
            fb_w,
            fb_h,
            layout.gutter_x + 1,
            layout.y + metrics.popup_pad_y,
            1,
            layout.h - metrics.popup_pad_y * 2,
            pal.popup_gutter_highlight,
            alpha,
        );
    }

    let show_mnemonics = alt_mnemonics_visible
        || matches!(
            edition,
            MenuEdition::Win31 | MenuEdition::Win95 | MenuEdition::Win98 | MenuEdition::WinNt4
        );

    // 4. Rows (separators, hover pills, checkmarks/radio bullets, labels, accelerators, arrows).
    for (idx, (item, row)) in items.iter().zip(layout.items.iter()).enumerate() {
        if item.is_separator {
            let sep_y = row.y + row.h / 2;
            let sep_x = if metrics.has_gutter_divider {
                layout.gutter_x + 3
            } else {
                row.x + 2
            };
            let sep_w = (row.x + row.w - 2) - sep_x;
            fill_solid_rect(fb, fb_w, fb_h, sep_x, sep_y, sep_w, 1, pal.sep_top, alpha);
            if pal.sep_bottom != 0 {
                fill_solid_rect(
                    fb,
                    fb_w,
                    fb_h,
                    sep_x,
                    sep_y + 1,
                    sep_w,
                    1,
                    pal.sep_bottom,
                    alpha,
                );
            }
            continue;
        }

        let is_hovered = hovered_idx == Some(idx);
        let hw = hover_weights
            .get(idx)
            .copied()
            .unwrap_or(if is_hovered { 1.0 } else { 0.0 });
        let highlight_alpha = if is_hovered { hw.max(0.01) } else { hw };

        if item.enabled && highlight_alpha > 0.001 {
            let eff_a = highlight_alpha * alpha;
            if edition.is_aero() || edition == MenuEdition::Win11 {
                draw_rounded_vgrad_pill(
                    fb,
                    fb_w,
                    fb_h,
                    row.x + 1,
                    row.y + 1,
                    row.w - 2,
                    row.h - 2,
                    metrics.item_corner_radius,
                    pal.popup_hot_top,
                    pal.popup_hot_bottom,
                    pal.popup_hot_border,
                    eff_a,
                );
            } else if edition.is_modern_flat() {
                fill_solid_rect(
                    fb,
                    fb_w,
                    fb_h,
                    row.x,
                    row.y,
                    row.w,
                    row.h,
                    pal.popup_hot_top,
                    eff_a,
                );
                draw_rect_outline(
                    fb,
                    fb_w,
                    fb_h,
                    row.x,
                    row.y,
                    row.w,
                    row.h,
                    pal.popup_hot_border,
                    eff_a,
                );
            } else {
                // Classic and XP solid highlight rectangle.
                fill_solid_rect(
                    fb,
                    fb_w,
                    fb_h,
                    row.x,
                    row.y,
                    row.w,
                    row.h,
                    pal.popup_hot_top,
                    eff_a,
                );
            }
        }

        let text_color = if !item.enabled {
            pal.popup_text_disabled
        } else if highlight_alpha > 0.5 {
            pal.popup_text_hot
        } else {
            lerp_argb(pal.popup_text, pal.popup_text_hot, highlight_alpha)
        };

        // Checkmark or radio bullet centered vertically in gutter.
        if item.checked {
            let mark_x = row.x + (metrics.gutter_w - 6) / 2;
            let mark_y = centered_text_y(row.y, row.h, 6);
            if item.is_radio {
                draw_radio_bullet(fb, fb_w, fb_h, mark_x, mark_y, text_color, alpha);
            } else {
                draw_checkmark(fb, fb_w, fb_h, mark_x, mark_y, text_color, alpha);
            }
        }

        // Primary label vertically centered at `row_y + (row_h - text_h) / 2`.
        let parsed = parse_mnemonic(&item.label);
        if !item.enabled && pal.popup_text_disabled_emboss != 0 {
            draw_bitmap_text(
                fb,
                fb_w,
                fb_h,
                row.label_x + 1,
                row.text_y + 1,
                &parsed.display,
                pal.popup_text_disabled_emboss,
                alpha,
                None,
            );
        }
        draw_bitmap_text(
            fb,
            fb_w,
            fb_h,
            row.label_x,
            row.text_y,
            &parsed.display,
            text_color,
            alpha,
            if show_mnemonics {
                parsed.underline_index
            } else {
                None
            },
        );

        // Right-aligned accelerator text (`Ctrl+S`, `Alt+F4`) at exact same vertical center.
        if !item.accelerator.is_empty() {
            if !item.enabled && pal.popup_text_disabled_emboss != 0 {
                draw_bitmap_text(
                    fb,
                    fb_w,
                    fb_h,
                    row.accel_x + 1,
                    row.text_y + 1,
                    &item.accelerator,
                    pal.popup_text_disabled_emboss,
                    alpha,
                    None,
                );
            }
            draw_bitmap_text(
                fb,
                fb_w,
                fb_h,
                row.accel_x,
                row.text_y,
                &item.accelerator,
                text_color,
                alpha,
                None,
            );
        }

        // Cascade submenu right arrow (`OBI_MENUARROW`).
        if item.has_submenu() {
            let arrow_x = row.x + row.w - 11;
            let arrow_y = centered_text_y(row.y, row.h, 7);
            draw_submenu_arrow(fb, fb_w, fb_h, arrow_x, arrow_y, text_color, alpha);
        }
    }
}

// ============================================================================
// RGBA32 Pixel Primitives & Compact 5x8 Bitmap Font
// ============================================================================

#[inline]
fn blend_pixel(fb: &mut [u32], fb_w: usize, fb_h: usize, x: i32, y: i32, color: u32, alpha: f32) {
    if x < 0 || y < 0 || x >= fb_w as i32 || y >= fb_h as i32 {
        return;
    }
    let src_a = (((color >> 24) & 0xFF) as f32 / 255.0) * alpha.clamp(0.0, 1.0);
    if src_a <= 0.001 {
        return;
    }
    let idx = (y as usize) * fb_w + (x as usize);
    if idx >= fb.len() {
        return;
    }
    if src_a >= 0.999 {
        fb[idx] = 0xFF000000 | (color & 0x00FFFFFF);
        return;
    }
    let dst = fb[idx];
    let inv_a = 1.0 - src_a;
    let sr = ((color >> 16) & 0xFF) as f32;
    let sg = ((color >> 8) & 0xFF) as f32;
    let sb = (color & 0xFF) as f32;
    let dr = ((dst >> 16) & 0xFF) as f32;
    let dg = ((dst >> 8) & 0xFF) as f32;
    let db = (dst & 0xFF) as f32;
    let r = (sr * src_a + dr * inv_a + 0.5) as u32;
    let g = (sg * src_a + dg * inv_a + 0.5) as u32;
    let b = (sb * src_a + db * inv_a + 0.5) as u32;
    fb[idx] = 0xFF000000 | (r.min(255) << 16) | (g.min(255) << 8) | b.min(255);
}

#[inline]
fn lerp_argb(c0: u32, c1: u32, t: f32) -> u32 {
    let t = t.clamp(0.0, 1.0);
    let inv = 1.0 - t;
    let a = (((c0 >> 24) & 0xFF) as f32 * inv + ((c1 >> 24) & 0xFF) as f32 * t + 0.5) as u32;
    let r = (((c0 >> 16) & 0xFF) as f32 * inv + ((c1 >> 16) & 0xFF) as f32 * t + 0.5) as u32;
    let g = (((c0 >> 8) & 0xFF) as f32 * inv + ((c1 >> 8) & 0xFF) as f32 * t + 0.5) as u32;
    let b = ((c0 & 0xFF) as f32 * inv + (c1 & 0xFF) as f32 * t + 0.5) as u32;
    (a.min(255) << 24) | (r.min(255) << 16) | (g.min(255) << 8) | b.min(255)
}

#[allow(clippy::too_many_arguments)]
fn fill_solid_rect(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: u32,
    alpha: f32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    for py in y..(y + h) {
        for px in x..(x + w) {
            blend_pixel(fb, fb_w, fb_h, px, py, color, alpha);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn fill_vgrad_rect(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    top_color: u32,
    bottom_color: u32,
    alpha: f32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let denom = (h - 1).max(1) as f32;
    for row in 0..h {
        let t = (row as f32) / denom;
        let c = lerp_argb(top_color, bottom_color, t);
        for col in 0..w {
            blend_pixel(fb, fb_w, fb_h, x + col, y + row, c, alpha);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_rect_outline(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: u32,
    alpha: f32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    fill_solid_rect(fb, fb_w, fb_h, x, y, w, 1, color, alpha);
    fill_solid_rect(fb, fb_w, fb_h, x, y + h - 1, w, 1, color, alpha);
    fill_solid_rect(fb, fb_w, fb_h, x, y, 1, h, color, alpha);
    fill_solid_rect(fb, fb_w, fb_h, x + w - 1, y, 1, h, color, alpha);
}

#[allow(clippy::too_many_arguments)]
fn draw_bevel_rect(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    top_left: u32,
    bottom_right: u32,
    alpha: f32,
) {
    if w <= 1 || h <= 1 {
        return;
    }
    fill_solid_rect(fb, fb_w, fb_h, x, y, w - 1, 1, top_left, alpha);
    fill_solid_rect(fb, fb_w, fb_h, x, y, 1, h - 1, top_left, alpha);
    fill_solid_rect(fb, fb_w, fb_h, x, y + h - 1, w, 1, bottom_right, alpha);
    fill_solid_rect(fb, fb_w, fb_h, x + w - 1, y, 1, h, bottom_right, alpha);
}

#[allow(clippy::too_many_arguments)]
fn draw_rounded_vgrad_pill(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    radius: i32,
    top_color: u32,
    bottom_color: u32,
    border_color: u32,
    alpha: f32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let r = radius.min(w / 2).min(h / 2).max(0);
    let r_f = r as f32;
    let denom = (h - 1).max(1) as f32;

    for row in 0..h {
        let grad_c = lerp_argb(top_color, bottom_color, (row as f32) / denom);
        for col in 0..w {
            let dx = if col < r {
                (r - col) as f32 - 0.5
            } else if col >= w - r {
                (col - (w - r - 1)) as f32 - 0.5
            } else {
                0.0
            };
            let dy = if row < r {
                (r - row) as f32 - 0.5
            } else if row >= h - r {
                (row - (h - r - 1)) as f32 - 0.5
            } else {
                0.0
            };
            let dist = if dx > 0.0 && dy > 0.0 {
                sqrt_f32(dx * dx + dy * dy)
            } else {
                0.0
            };
            if r > 0 && dist > r_f + 0.5 {
                continue;
            }
            let cov = if r > 0 && dist > r_f - 0.5 {
                (r_f + 0.5 - dist).clamp(0.0, 1.0)
            } else {
                1.0
            };
            let is_border = row == 0
                || row == h - 1
                || col == 0
                || col == w - 1
                || (r > 0 && dist >= r_f - 1.25);
            let color = if is_border { border_color } else { grad_c };
            blend_pixel(fb, fb_w, fb_h, x + col, y + row, color, alpha * cov);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_drop_shadow(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    radius: i32,
    shadow_px: i32,
    alpha: f32,
) {
    for step in 1..=shadow_px {
        let layer_alpha = alpha * (0.18 / (step as f32));
        // Right shadow strip
        fill_solid_rect(
            fb,
            fb_w,
            fb_h,
            x + w + step - 1,
            y + shadow_px.min(3) + radius / 2,
            1,
            (h - shadow_px.min(3) - radius / 2 + step).max(0),
            0xFF000000,
            layer_alpha,
        );
        // Bottom shadow strip
        fill_solid_rect(
            fb,
            fb_w,
            fb_h,
            x + shadow_px.min(3) + radius / 2,
            y + h + step - 1,
            (w - shadow_px.min(3) - radius / 2 + step - 1).max(0),
            1,
            0xFF000000,
            layer_alpha,
        );
    }
}

fn draw_checkmark(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    color: u32,
    alpha: f32,
) {
    let pts = [(0, 3), (1, 4), (2, 5), (3, 4), (4, 3), (5, 2), (6, 1)];
    for (dx, dy) in pts {
        blend_pixel(fb, fb_w, fb_h, x + dx, y + dy, color, alpha);
        blend_pixel(fb, fb_w, fb_h, x + dx, y + dy - 1, color, alpha);
    }
}

fn draw_radio_bullet(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    color: u32,
    alpha: f32,
) {
    for dy in 1..=4 {
        for dx in 1..=4 {
            if (dx == 1 || dx == 4) && (dy == 1 || dy == 4) {
                continue;
            }
            blend_pixel(fb, fb_w, fb_h, x + dx, y + dy, color, alpha);
        }
    }
}

fn draw_submenu_arrow(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    color: u32,
    alpha: f32,
) {
    for col in 0..4 {
        let span = 3 - col;
        for row in (3 - span)..=(3 + span) {
            blend_pixel(fb, fb_w, fb_h, x + col, y + row, color, alpha);
        }
    }
}

/// Pure `core` Newton-Raphson square root for `f32` (no `std` dependency).
fn sqrt_f32(v: f32) -> f32 {
    if v <= 0.0 {
        return 0.0;
    }
    let mut x = v;
    for _ in 0..6 {
        x = 0.5 * (x + v / x);
    }
    x
}

#[allow(clippy::too_many_arguments)]
fn draw_bitmap_text(
    fb: &mut [u32],
    fb_w: usize,
    fb_h: usize,
    x: i32,
    y: i32,
    text: &str,
    color: u32,
    alpha: f32,
    underline_idx: Option<usize>,
) {
    let mut cursor_x = x;
    for (ci, ch) in text.chars().enumerate() {
        let glyph = bitmap_glyph_5x7(ch);
        for (row, &bits) in glyph.iter().enumerate() {
            for col in 0..5 {
                if (bits & (1 << (4 - col))) != 0 {
                    blend_pixel(
                        fb,
                        fb_w,
                        fb_h,
                        cursor_x + col,
                        y + row as i32,
                        color,
                        alpha,
                    );
                }
            }
        }
        if underline_idx == Some(ci) {
            for col in 0..5 {
                blend_pixel(
                    fb,
                    fb_w,
                    fb_h,
                    cursor_x + col,
                    y + MENU_TEXT_HEIGHT - 1,
                    color,
                    alpha,
                );
            }
        }
        cursor_x += MENU_CHAR_ADVANCE;
    }
}

/// Compact 5x7 monochrome bitmap glyphs (7 rows, 5 LSBs per row) for crisp
/// menu labels and accelerator shortcuts (`Ctrl+S`, `Alt+F4`, etc.).
const fn bitmap_glyph_5x7(ch: char) -> [u8; 7] {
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
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x08, 0x1E, 0x08, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x11, 0x11],
        'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1E, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x11, 0x11, 0x0F, 0x01, 0x11, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x01, 0x0E],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        _ => [0x0E, 0x11, 0x02, 0x04, 0x04, 0x00, 0x04],
    }
}

// ============================================================================
// 4. Comprehensive Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_entries() -> Vec<MenuBarEntry> {
        vec![
            MenuBarEntry::new(
                1,
                "&File",
                vec![
                    MenuPopupItem::command(101, "&New", "Ctrl+N"),
                    MenuPopupItem::command(102, "&Save", "Ctrl+S"),
                    MenuPopupItem::separator(),
                    MenuPopupItem::submenu(
                        103,
                        "&Recent",
                        vec![
                            MenuPopupItem::command(131, "notes.txt", ""),
                            MenuPopupItem::separator(),
                            MenuPopupItem::command(132, "readme.txt", ""),
                        ],
                    ),
                    MenuPopupItem::separator(),
                    MenuPopupItem::command(104, "E&xit", "Alt+F4"),
                ],
            ),
            MenuBarEntry::new(
                2,
                "&Edit",
                vec![
                    MenuPopupItem::command(201, "&Undo", "Ctrl+Z"),
                    MenuPopupItem::separator(),
                    MenuPopupItem::command(202, "Cu&t", "Ctrl+X"),
                    MenuPopupItem::command(203, "&Copy", "Ctrl+C"),
                ],
            ),
            MenuBarEntry::new(
                3,
                "&View",
                vec![
                    MenuPopupItem::command(301, "&Status Bar", "").checked(),
                    MenuPopupItem::command(302, "&Large Icons", "").radio(),
                ],
            ),
        ]
    }

    #[test]
    fn exact_per_edition_metrics_match_windows_specs() {
        for classic in [
            MenuEdition::Win31,
            MenuEdition::Win95,
            MenuEdition::Win98,
            MenuEdition::WinMe,
            MenuEdition::WinNt4,
        ] {
            let m = MenuMetrics::for_edition(classic);
            assert_eq!(m.bar_height, 19);
            assert_eq!(m.item_pad_x, 6);
            assert_eq!(m.popup_row_h, 19);
            assert_eq!(m.gutter_w, 18);
            assert_eq!(m.sep_h, 7);
            assert_eq!(m.fade_in_ms, 0.0);
            assert_eq!(m.hover_fade_ms, 0.0);
            assert_eq!(m.submenu_delay_ms, 400.0);
        }

        let w2k = MenuMetrics::for_edition(MenuEdition::Win2k);
        assert_eq!(w2k.bar_height, 19);
        assert_eq!(w2k.item_pad_x, 6);
        assert_eq!(w2k.popup_row_h, 19);
        assert_eq!(w2k.gutter_w, 18);
        assert_eq!(w2k.sep_h, 7);
        assert_eq!(w2k.fade_in_ms, 150.0);
        assert_eq!(w2k.hover_fade_ms, 0.0);
        assert_eq!(w2k.submenu_delay_ms, 400.0);

        let xp = MenuMetrics::for_edition(MenuEdition::WinXp);
        assert_eq!(xp.bar_height, 19);
        assert_eq!(xp.item_pad_x, 6);
        assert_eq!(xp.popup_row_h, 20);
        assert_eq!(xp.gutter_w, 20);
        assert_eq!(xp.sep_h, 7);
        assert_eq!(xp.fade_in_ms, 150.0);
        assert_eq!(xp.fade_out_ms, 80.0);
        assert_eq!(xp.hover_fade_ms, 60.0);
        assert_eq!(xp.submenu_delay_ms, 400.0);
        assert_eq!(xp.drop_shadow_px, 3);
        assert_eq!(MenuPalette::for_edition(MenuEdition::WinXp).bar_hot_top, 0xFF316AC5);

        for aero in [MenuEdition::WinVista, MenuEdition::Win7] {
            let m = MenuMetrics::for_edition(aero);
            let pal = MenuPalette::for_edition(aero);
            assert_eq!(m.bar_height, 20);
            assert_eq!(m.item_pad_x, 7);
            assert_eq!(m.popup_row_h, 22);
            assert_eq!(m.gutter_w, 28);
            assert_eq!(m.sep_h, 7);
            assert!(m.has_gutter_divider);
            assert_eq!(m.fade_in_ms, 150.0);
            assert_eq!(m.fade_out_ms, 100.0);
            assert_eq!(m.hover_fade_ms, 80.0);
            assert_eq!(m.submenu_delay_ms, 400.0);
            assert_eq!(pal.popup_gutter_divider, 0xFFE2E3E3);
            assert_eq!(pal.bar_hot_top, 0xFFEBF5FF);
            assert_eq!(pal.bar_hot_bottom, 0xFFCEE4FE);
            assert_eq!(pal.bar_hot_border, 0xFF7DA2CE);
        }

        for modern in [MenuEdition::Win81, MenuEdition::Win10] {
            let m = MenuMetrics::for_edition(modern);
            let pal = MenuPalette::for_edition(modern);
            assert_eq!(m.bar_height, 20);
            assert_eq!(m.item_pad_x, 7);
            assert_eq!(m.popup_row_h, 22);
            assert_eq!(m.gutter_w, 26);
            assert_eq!(m.fade_in_ms, 120.0);
            assert_eq!(m.fade_out_ms, 80.0);
            assert_eq!(m.hover_fade_ms, 60.0);
            assert_eq!(pal.bar_hot_top, 0xFFE5F3FF);
            assert_eq!(pal.bar_open_top, 0xFFCCE8FF);
            assert_eq!(pal.bar_hot_border, 0xFF99D1FF);
        }

        let w11 = MenuMetrics::for_edition(MenuEdition::Win11);
        assert_eq!(w11.bar_height, 22);
        assert_eq!(w11.item_pad_x, 8);
        assert_eq!(w11.popup_row_h, 28);
        assert_eq!(w11.gutter_w, 28);
        assert_eq!(w11.corner_radius, 8);
        assert_eq!(w11.item_corner_radius, 4);
        assert_eq!(w11.slide_in_px, 4);
        assert_eq!(w11.fade_in_ms, 130.0);
        assert_eq!(w11.fade_out_ms, 90.0);
        assert_eq!(w11.hover_fade_ms, 75.0);
    }

    #[test]
    fn fade_in_150ms_and_fade_out_curves_advance_accurately() {
        let mut ctrl = MenuBarController::new(MenuEdition::Win7, sample_entries());
        ctrl.open_menu(0);
        assert_eq!(ctrl.popup_open_alpha, 0.0);

        // Halfway through 150ms fade-in.
        assert!(ctrl.tick(75.0));
        assert!((ctrl.popup_open_alpha - 0.5).abs() < 1e-4);

        // Complete 150ms fade-in.
        assert!(ctrl.tick(75.0));
        assert_eq!(ctrl.popup_open_alpha, 1.0);

        // Close with Escape -> starts 100ms fade-out in Win7.
        assert_eq!(ctrl.on_key_down(MenuKey::Escape), MenuAction::ClosedMenu);
        assert_eq!(ctrl.open_menu_idx, None);
        assert_eq!(ctrl.closing_popup, Some((0, 1.0)));

        // Halfway through 100ms fade-out.
        assert!(ctrl.tick(50.0));
        let (closing_idx, closing_a) = ctrl.closing_popup.expect("closing popup active");
        assert_eq!(closing_idx, 0);
        assert!((closing_a - 0.5).abs() < 1e-4);

        // Finish fade-out.
        assert!(ctrl.tick(50.0));
        assert_eq!(ctrl.closing_popup, None);
    }

    #[test]
    fn instant_hover_switch_resets_fade_cleanly() {
        let mut ctrl = MenuBarController::new(MenuEdition::WinXp, sample_entries());
        let bar_rects = compute_menu_bar_layout(0, 0, ctrl.metrics, &ctrl.entries);

        // Open File (idx 0) and settle fade-in.
        ctrl.open_menu(0);
        ctrl.tick(150.0);
        assert_eq!(ctrl.popup_open_alpha, 1.0);

        // Hover over Edit (idx 1) -> switches immediately and resets fade-in to 0.0.
        let edit_r = bar_rects[1];
        let action = ctrl.on_mouse_move(0, 0, 400, edit_r.x + 2, edit_r.y + 4);
        assert_eq!(action, MenuAction::OpenedMenu(1));
        assert_eq!(ctrl.open_menu_idx, Some(1));
        assert_eq!(ctrl.popup_open_alpha, 0.0);
        assert_eq!(ctrl.closing_popup, None);
        assert_eq!(ctrl.hovered_popup_idx, None);
    }

    #[test]
    fn submenu_opens_only_after_400ms_hover_delay() {
        let mut ctrl = MenuBarController::new(MenuEdition::Win7, sample_entries());
        let bar_rects = compute_menu_bar_layout(0, 0, ctrl.metrics, &ctrl.entries);
        ctrl.open_menu(0);
        ctrl.tick(200.0);

        // Move pointer over "&Recent" submenu row (index 3 in File menu).
        let (px, py) = popup_origin_for_bar_item(bar_rects[0]);
        let layout = compute_popup_layout(px, py, ctrl.metrics, &ctrl.entries[0].items);
        let recent_r = layout.items[3];
        ctrl.on_mouse_move(0, 0, 400, recent_r.x + 10, recent_r.y + 4);
        assert_eq!(ctrl.hovered_popup_idx, Some(3));
        assert_eq!(ctrl.open_submenu_idx, None);

        // 399ms is still below the 400ms SPI_GETMENUSHOWDELAY threshold.
        ctrl.tick(399.0);
        assert_eq!(ctrl.open_submenu_idx, None);
        assert!((ctrl.submenu_hover_ms - 399.0).abs() < 1e-4);

        // Crossing 400ms opens the cascade submenu.
        ctrl.tick(1.0);
        assert_eq!(ctrl.open_submenu_idx, Some(3));
        assert_eq!(ctrl.submenu_open_alpha, 0.0);

        ctrl.tick(150.0);
        assert_eq!(ctrl.submenu_open_alpha, 1.0);
    }

    #[test]
    fn alt_mnemonic_toggle_and_keyboard_wrap_skipping_separators() {
        let mut ctrl = MenuBarController::new(MenuEdition::Win10, sample_entries());
        assert!(!ctrl.alt_mnemonics_visible);

        // Alt toggles mnemonics on and focuses menu bar.
        assert_eq!(
            ctrl.on_key_down(MenuKey::Alt),
            MenuAction::ToggledMnemonics(true)
        );
        assert!(ctrl.alt_mnemonics_visible);
        assert!(ctrl.bar_focused);
        assert_eq!(ctrl.hovered_bar_idx, Some(0));

        // Alt again toggles mnemonics off.
        assert_eq!(
            ctrl.on_key_down(MenuKey::Alt),
            MenuAction::ToggledMnemonics(false)
        );
        assert!(!ctrl.alt_mnemonics_visible);
        assert!(!ctrl.bar_focused);

        // Alt -> 'f' mnemonic opens File menu and selects first item (0: New).
        ctrl.on_key_down(MenuKey::Alt);
        assert_eq!(ctrl.on_key_down(MenuKey::Char('f')), MenuAction::OpenedMenu(0));
        assert_eq!(ctrl.hovered_popup_idx, Some(0));

        // Down -> 1 (Save), Down -> skips separator 2 to 3 (Recent), Down -> skips separator 4 to 5 (Exit),
        // Down -> wraps to 0 (New).
        ctrl.on_key_down(MenuKey::Down);
        assert_eq!(ctrl.hovered_popup_idx, Some(1));
        ctrl.on_key_down(MenuKey::Down);
        assert_eq!(ctrl.hovered_popup_idx, Some(3));
        ctrl.on_key_down(MenuKey::Down);
        assert_eq!(ctrl.hovered_popup_idx, Some(5));
        ctrl.on_key_down(MenuKey::Down);
        assert_eq!(ctrl.hovered_popup_idx, Some(0));

        // Up from 0 wraps to 5 (Exit), skipping separators backwards.
        ctrl.on_key_down(MenuKey::Up);
        assert_eq!(ctrl.hovered_popup_idx, Some(5));
        ctrl.on_key_down(MenuKey::Up);
        assert_eq!(ctrl.hovered_popup_idx, Some(3));

        // Enter on Exit (5) executes command 104 and starts fade-out.
        ctrl.on_key_down(MenuKey::Down);
        assert_eq!(
            ctrl.on_key_down(MenuKey::Enter),
            MenuAction::ExecutedCommand(104)
        );
        assert_eq!(ctrl.last_executed_command, Some(104));
        assert_eq!(ctrl.open_menu_idx, None);
    }

    #[test]
    fn exact_vertical_text_centering_across_all_editions() {
        let entries = sample_entries();
        for edition in MenuEdition::ALL {
            let m = MenuMetrics::for_edition(edition);
            let bar_y = 24;
            let bar_rects = compute_menu_bar_layout(10, bar_y, m, &entries);
            let expected_bar_text_y = bar_y + (m.bar_height - MENU_TEXT_HEIGHT) / 2;
            for r in &bar_rects {
                assert_eq!(r.text_y, expected_bar_text_y);
            }

            let (px, py) = popup_origin_for_bar_item(bar_rects[0]);
            let popup = compute_popup_layout(px, py, m, &entries[0].items);
            for (item, row) in entries[0].items.iter().zip(popup.items.iter()) {
                if !item.is_separator {
                    assert_eq!(row.h, m.popup_row_h);
                    assert_eq!(row.text_y, row.y + (row.h - MENU_TEXT_HEIGHT) / 2);
                    if !item.accelerator.is_empty() {
                        assert!(row.accel_x > row.label_x);
                    }
                } else {
                    assert_eq!(row.h, m.sep_h);
                }
            }
        }
    }

    #[test]
    fn win11_slide_in_and_rgba32_rendering_all_editions() {
        let m11 = MenuMetrics::for_edition(MenuEdition::Win11);
        assert_eq!(popup_slide_offset_y(m11, 0.0, true), -4);
        assert_eq!(popup_slide_offset_y(m11, 1.0, true), 0);
        assert_eq!(popup_slide_offset_y(m11, 0.5, false), 0);

        // Render menu bar and popup across representative editions into RGBA32 framebuffer.
        let fb_w = 320usize;
        let fb_h = 220usize;
        for edition in [
            MenuEdition::Win95,
            MenuEdition::WinXp,
            MenuEdition::Win7,
            MenuEdition::Win10,
            MenuEdition::Win11,
        ] {
            let mut fb = vec![0xFF202020u32; fb_w * fb_h];
            let mut ctrl = MenuBarController::new(edition, sample_entries());
            ctrl.open_menu(0);
            ctrl.hovered_popup_idx = Some(1);
            ctrl.tick(200.0);

            render_menu_bar_rgba32(&mut fb, fb_w, fb_h, 0, 0, fb_w as i32, &ctrl);
            render_popup_menu_rgba32(&mut fb, fb_w, fb_h, 0, 0, fb_w as i32, &ctrl);

            // Verify pixels were actually modified in both bar and popup regions.
            let bar_changed = fb[0..(fb_w * ctrl.metrics.bar_height as usize)]
                .iter()
                .any(|&px| px != 0xFF202020);
            let popup_changed = fb[(fb_w * 30)..(fb_w * 120)]
                .iter()
                .any(|&px| px != 0xFF202020);
            assert!(bar_changed, "menu bar rendered for {:?}", edition);
            assert!(popup_changed, "popup rendered for {:?}", edition);
        }
    }
}
