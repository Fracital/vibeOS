//! `uxtheme` Visual Styles Engine: era visual style presets, `.msstyles` INI
//! section parser, `HTHEME` handle table (`open_theme_data`, `get_theme_part_size`,
//! `get_theme_color`, `get_theme_margins`), and full 31-entry `GetSysColor`
//! tables across all Windows eras.

use std::collections::{BTreeMap, HashMap};

use super::{
    COLOR_3DDKSHADOW, COLOR_3DLIGHT, COLOR_ACTIVEBORDER, COLOR_ACTIVECAPTION, COLOR_APPWORKSPACE,
    COLOR_BACKGROUND, COLOR_BTNFACE, COLOR_BTNHIGHLIGHT, COLOR_BTNSHADOW, COLOR_BTNTEXT,
    COLOR_CAPTIONTEXT, COLOR_GRADIENTACTIVECAPTION, COLOR_GRADIENTINACTIVECAPTION, COLOR_GRAYTEXT,
    COLOR_HIGHLIGHT, COLOR_HIGHLIGHTTEXT, COLOR_HOTLIGHT, COLOR_INACTIVEBORDER,
    COLOR_INACTIVECAPTION, COLOR_INACTIVECAPTIONTEXT, COLOR_INFOBK, COLOR_INFOTEXT, COLOR_MENU,
    COLOR_MENUBAR, COLOR_MENUHILIGHT, COLOR_MENUTEXT, COLOR_SCROLLBAR, COLOR_WINDOW,
    COLOR_WINDOWFRAME, COLOR_WINDOWTEXT, ColorRef, Size, WindowsEra,
};

// UxTheme THEMESIZE enum
pub const TS_MIN: u32 = 0;
pub const TS_TRUE: u32 = 1;
pub const TS_DRAW: u32 = 2;

// UxTheme property IDs (TMT_*)
pub const TMT_SIZINGMARGINS: u32 = 3601;
pub const TMT_CONTENTMARGINS: u32 = 3602;
pub const TMT_CAPTIONMARGINS: u32 = 3603;
pub const TMT_BORDERCOLOR: u32 = 3801;
pub const TMT_FILLCOLOR: u32 = 3802;
pub const TMT_TEXTCOLOR: u32 = 3803;
pub const TMT_EDGELIGHTCOLOR: u32 = 3804;
pub const TMT_EDGEHIGHLIGHTCOLOR: u32 = 3805;
pub const TMT_EDGESHADOWCOLOR: u32 = 3806;
pub const TMT_EDGEDKSHADOWCOLOR: u32 = 3807;
pub const TMT_GRADIENTCOLOR1: u32 = 3810;
pub const TMT_GRADIENTCOLOR2: u32 = 3811;
pub const TMT_GLYPHCOLOR: u32 = 3819;
pub const TMT_BORDERSIZE: u32 = 2403;
pub const TMT_ROUNDCORNERWIDTH: u32 = 2404;
pub const TMT_ROUNDCORNERHEIGHT: u32 = 2405;

// Common UxTheme parts
pub const BP_PUSHBUTTON: u32 = 1;
pub const BP_RADIOBUTTON: u32 = 2;
pub const BP_CHECKBOX: u32 = 3;
pub const EP_EDITTEXT: u32 = 1;
pub const TABP_TABITEM: u32 = 1;
pub const PP_BAR: u32 = 1;
pub const PP_CHUNK: u32 = 3;
pub const SBP_ARROWBTN: u32 = 1;
pub const SBP_THUMBBTNHORZ: u32 = 2;
pub const WP_CAPTION: u32 = 1;
pub const WP_CLOSEBUTTON: u32 = 18;

// Common button states
pub const PBS_NORMAL: u32 = 1;
pub const PBS_HOT: u32 = 2;
pub const PBS_PRESSED: u32 = 3;
pub const PBS_DISABLED: u32 = 4;

/// Theme margins (`MARGINS` returned by `GetThemeMargins`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ThemeMargins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

impl ThemeMargins {
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            left,
            right,
            top,
            bottom,
        }
    }
}

/// Era visual style preset.
#[derive(Debug, Clone)]
pub struct ThemePreset {
    pub era: WindowsEra,
    pub name: &'static str,
    pub visual_styles_enabled: bool,
    pub sys_colors: [ColorRef; 31],
    pub accent: ColorRef,
    pub button_fill: ColorRef,
    pub button_hot_fill: ColorRef,
    pub button_pressed_fill: ColorRef,
    pub button_border: ColorRef,
    pub button_hot_border: ColorRef,
    pub progress_fill: ColorRef,
    pub corner_radius: i32,
}

impl ThemePreset {
    pub fn for_era(era: WindowsEra) -> Self {
        let mut sys = [ColorRef::BLACK; 31];
        match era {
            WindowsEra::Win31 => {
                sys[COLOR_SCROLLBAR as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_BACKGROUND as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_ACTIVECAPTION as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_INACTIVECAPTION as usize] = ColorRef::WHITE;
                sys[COLOR_MENU as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOW as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOWFRAME as usize] = ColorRef::BLACK;
                sys[COLOR_MENUTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_WINDOWTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_CAPTIONTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_ACTIVEBORDER as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_INACTIVEBORDER as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_APPWORKSPACE as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_HIGHLIGHT as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_HIGHLIGHTTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_BTNFACE as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_BTNSHADOW as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_GRAYTEXT as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_BTNTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INACTIVECAPTIONTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_BTNHIGHLIGHT as usize] = ColorRef::WHITE;
                sys[COLOR_3DDKSHADOW as usize] = ColorRef::BLACK;
                sys[COLOR_3DLIGHT as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_INFOTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INFOBK as usize] = ColorRef::rgb(255, 255, 225);
                sys[COLOR_HOTLIGHT as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_GRADIENTACTIVECAPTION as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_GRADIENTINACTIVECAPTION as usize] = ColorRef::WHITE;
                sys[COLOR_MENUHILIGHT as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_MENUBAR as usize] = ColorRef::WHITE;
                Self {
                    era,
                    name: "Windows 3.1 Standard",
                    visual_styles_enabled: false,
                    sys_colors: sys,
                    accent: ColorRef::rgb(0, 0, 128),
                    button_fill: ColorRef::rgb(192, 192, 192),
                    button_hot_fill: ColorRef::rgb(208, 208, 208),
                    button_pressed_fill: ColorRef::rgb(160, 160, 160),
                    button_border: ColorRef::BLACK,
                    button_hot_border: ColorRef::BLACK,
                    progress_fill: ColorRef::rgb(0, 0, 128),
                    corner_radius: 0,
                }
            }
            WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe => {
                let grad_active = if matches!(era, WindowsEra::Win98 | WindowsEra::WinMe) {
                    ColorRef::rgb(16, 132, 208)
                } else {
                    ColorRef::rgb(0, 0, 128)
                };
                sys[COLOR_SCROLLBAR as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_BACKGROUND as usize] = ColorRef::rgb(0, 128, 128);
                sys[COLOR_ACTIVECAPTION as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_INACTIVECAPTION as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_MENU as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_WINDOW as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOWFRAME as usize] = ColorRef::BLACK;
                sys[COLOR_MENUTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_WINDOWTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_CAPTIONTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_ACTIVEBORDER as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_INACTIVEBORDER as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_APPWORKSPACE as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_HIGHLIGHT as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_HIGHLIGHTTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_BTNFACE as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_BTNSHADOW as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_GRAYTEXT as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_BTNTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INACTIVECAPTIONTEXT as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_BTNHIGHLIGHT as usize] = ColorRef::WHITE;
                sys[COLOR_3DDKSHADOW as usize] = ColorRef::BLACK;
                sys[COLOR_3DLIGHT as usize] = ColorRef::rgb(223, 223, 223);
                sys[COLOR_INFOTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INFOBK as usize] = ColorRef::rgb(255, 255, 225);
                sys[COLOR_HOTLIGHT as usize] = ColorRef::rgb(0, 0, 255);
                sys[COLOR_GRADIENTACTIVECAPTION as usize] = grad_active;
                sys[COLOR_GRADIENTINACTIVECAPTION as usize] = ColorRef::rgb(181, 181, 181);
                sys[COLOR_MENUHILIGHT as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_MENUBAR as usize] = ColorRef::rgb(192, 192, 192);
                Self {
                    era,
                    name: "Windows Classic",
                    visual_styles_enabled: false,
                    sys_colors: sys,
                    accent: ColorRef::rgb(0, 0, 128),
                    button_fill: ColorRef::rgb(192, 192, 192),
                    button_hot_fill: ColorRef::rgb(204, 204, 204),
                    button_pressed_fill: ColorRef::rgb(176, 176, 176),
                    button_border: ColorRef::rgb(128, 128, 128),
                    button_hot_border: ColorRef::BLACK,
                    progress_fill: ColorRef::rgb(0, 0, 128),
                    corner_radius: 0,
                }
            }
            WindowsEra::Win2000 => {
                sys[COLOR_SCROLLBAR as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_BACKGROUND as usize] = ColorRef::rgb(58, 110, 165);
                sys[COLOR_ACTIVECAPTION as usize] = ColorRef::rgb(10, 36, 106);
                sys[COLOR_INACTIVECAPTION as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_MENU as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_WINDOW as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOWFRAME as usize] = ColorRef::BLACK;
                sys[COLOR_MENUTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_WINDOWTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_CAPTIONTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_ACTIVEBORDER as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_INACTIVEBORDER as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_APPWORKSPACE as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_HIGHLIGHT as usize] = ColorRef::rgb(10, 36, 106);
                sys[COLOR_HIGHLIGHTTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_BTNFACE as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_BTNSHADOW as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_GRAYTEXT as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_BTNTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INACTIVECAPTIONTEXT as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_BTNHIGHLIGHT as usize] = ColorRef::WHITE;
                sys[COLOR_3DDKSHADOW as usize] = ColorRef::rgb(64, 64, 64);
                sys[COLOR_3DLIGHT as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_INFOTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INFOBK as usize] = ColorRef::rgb(255, 255, 225);
                sys[COLOR_HOTLIGHT as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_GRADIENTACTIVECAPTION as usize] = ColorRef::rgb(166, 202, 240);
                sys[COLOR_GRADIENTINACTIVECAPTION as usize] = ColorRef::rgb(192, 192, 192);
                sys[COLOR_MENUHILIGHT as usize] = ColorRef::rgb(10, 36, 106);
                sys[COLOR_MENUBAR as usize] = ColorRef::rgb(212, 208, 200);
                Self {
                    era,
                    name: "Windows 2000 Standard",
                    visual_styles_enabled: false,
                    sys_colors: sys,
                    accent: ColorRef::rgb(10, 36, 106),
                    button_fill: ColorRef::rgb(212, 208, 200),
                    button_hot_fill: ColorRef::rgb(224, 220, 212),
                    button_pressed_fill: ColorRef::rgb(192, 188, 180),
                    button_border: ColorRef::rgb(128, 128, 128),
                    button_hot_border: ColorRef::rgb(64, 64, 64),
                    progress_fill: ColorRef::rgb(10, 36, 106),
                    corner_radius: 0,
                }
            }
            WindowsEra::WinXp => {
                sys[COLOR_SCROLLBAR as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_BACKGROUND as usize] = ColorRef::rgb(0, 78, 152);
                sys[COLOR_ACTIVECAPTION as usize] = ColorRef::rgb(0, 84, 227);
                sys[COLOR_INACTIVECAPTION as usize] = ColorRef::rgb(122, 150, 223);
                sys[COLOR_MENU as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOW as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOWFRAME as usize] = ColorRef::BLACK;
                sys[COLOR_MENUTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_WINDOWTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_CAPTIONTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_ACTIVEBORDER as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_INACTIVEBORDER as usize] = ColorRef::rgb(212, 208, 200);
                sys[COLOR_APPWORKSPACE as usize] = ColorRef::rgb(128, 128, 128);
                sys[COLOR_HIGHLIGHT as usize] = ColorRef::rgb(49, 106, 197);
                sys[COLOR_HIGHLIGHTTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_BTNFACE as usize] = ColorRef::rgb(236, 233, 216);
                sys[COLOR_BTNSHADOW as usize] = ColorRef::rgb(172, 168, 153);
                sys[COLOR_GRAYTEXT as usize] = ColorRef::rgb(172, 168, 153);
                sys[COLOR_BTNTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INACTIVECAPTIONTEXT as usize] = ColorRef::rgb(216, 228, 248);
                sys[COLOR_BTNHIGHLIGHT as usize] = ColorRef::WHITE;
                sys[COLOR_3DDKSHADOW as usize] = ColorRef::rgb(113, 111, 100);
                sys[COLOR_3DLIGHT as usize] = ColorRef::rgb(241, 239, 226);
                sys[COLOR_INFOTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INFOBK as usize] = ColorRef::rgb(255, 255, 225);
                sys[COLOR_HOTLIGHT as usize] = ColorRef::rgb(0, 0, 128);
                sys[COLOR_GRADIENTACTIVECAPTION as usize] = ColorRef::rgb(61, 149, 255);
                sys[COLOR_GRADIENTINACTIVECAPTION as usize] = ColorRef::rgb(157, 185, 235);
                sys[COLOR_MENUHILIGHT as usize] = ColorRef::rgb(49, 106, 197);
                sys[COLOR_MENUBAR as usize] = ColorRef::rgb(236, 233, 216);
                Self {
                    era,
                    name: "Windows XP Luna (Blue)",
                    visual_styles_enabled: true,
                    sys_colors: sys,
                    accent: ColorRef::rgb(49, 106, 197),
                    button_fill: ColorRef::rgb(245, 245, 240),
                    button_hot_fill: ColorRef::rgb(255, 248, 224),
                    button_pressed_fill: ColorRef::rgb(224, 222, 212),
                    button_border: ColorRef::rgb(0, 60, 116),
                    button_hot_border: ColorRef::rgb(230, 149, 0),
                    progress_fill: ColorRef::rgb(40, 210, 44),
                    corner_radius: 3,
                }
            }
            WindowsEra::WinVista | WindowsEra::Win7 => {
                sys[COLOR_SCROLLBAR as usize] = ColorRef::rgb(200, 200, 200);
                sys[COLOR_BACKGROUND as usize] = ColorRef::rgb(31, 93, 153);
                sys[COLOR_ACTIVECAPTION as usize] = ColorRef::rgb(153, 180, 209);
                sys[COLOR_INACTIVECAPTION as usize] = ColorRef::rgb(191, 205, 219);
                sys[COLOR_MENU as usize] = ColorRef::rgb(240, 240, 240);
                sys[COLOR_WINDOW as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOWFRAME as usize] = ColorRef::rgb(100, 100, 100);
                sys[COLOR_MENUTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_WINDOWTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_CAPTIONTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_ACTIVEBORDER as usize] = ColorRef::rgb(180, 180, 180);
                sys[COLOR_INACTIVEBORDER as usize] = ColorRef::rgb(244, 247, 252);
                sys[COLOR_APPWORKSPACE as usize] = ColorRef::rgb(171, 171, 171);
                sys[COLOR_HIGHLIGHT as usize] = ColorRef::rgb(51, 153, 255);
                sys[COLOR_HIGHLIGHTTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_BTNFACE as usize] = ColorRef::rgb(240, 240, 240);
                sys[COLOR_BTNSHADOW as usize] = ColorRef::rgb(160, 160, 160);
                sys[COLOR_GRAYTEXT as usize] = ColorRef::rgb(109, 109, 109);
                sys[COLOR_BTNTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INACTIVECAPTIONTEXT as usize] = ColorRef::rgb(67, 78, 84);
                sys[COLOR_BTNHIGHLIGHT as usize] = ColorRef::WHITE;
                sys[COLOR_3DDKSHADOW as usize] = ColorRef::rgb(105, 105, 105);
                sys[COLOR_3DLIGHT as usize] = ColorRef::rgb(227, 227, 227);
                sys[COLOR_INFOTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INFOBK as usize] = ColorRef::rgb(255, 255, 225);
                sys[COLOR_HOTLIGHT as usize] = ColorRef::rgb(0, 102, 204);
                sys[COLOR_GRADIENTACTIVECAPTION as usize] = ColorRef::rgb(185, 209, 234);
                sys[COLOR_GRADIENTINACTIVECAPTION as usize] = ColorRef::rgb(215, 228, 242);
                sys[COLOR_MENUHILIGHT as usize] = ColorRef::rgb(51, 153, 255);
                sys[COLOR_MENUBAR as usize] = ColorRef::rgb(240, 240, 240);
                Self {
                    era,
                    name: "Windows Aero",
                    visual_styles_enabled: true,
                    sys_colors: sys,
                    accent: ColorRef::rgb(51, 153, 255),
                    button_fill: ColorRef::rgb(235, 235, 235),
                    button_hot_fill: ColorRef::rgb(218, 240, 252),
                    button_pressed_fill: ColorRef::rgb(196, 229, 246),
                    button_border: ColorRef::rgb(112, 112, 112),
                    button_hot_border: ColorRef::rgb(60, 127, 177),
                    progress_fill: ColorRef::rgb(6, 176, 37),
                    corner_radius: 3,
                }
            }
            WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => {
                let (name, accent, btn_face, radius) = match era {
                    WindowsEra::Win81 => ("Windows 8.1 Metro", ColorRef::rgb(0, 120, 215), ColorRef::rgb(240, 240, 240), 0),
                    WindowsEra::Win10 => ("Windows 10 Fluent", ColorRef::rgb(0, 120, 215), ColorRef::rgb(240, 240, 240), 0),
                    _ => ("Windows 11 Mica", ColorRef::rgb(0, 103, 192), ColorRef::rgb(243, 243, 243), 4),
                };
                sys[COLOR_SCROLLBAR as usize] = ColorRef::rgb(200, 200, 200);
                sys[COLOR_BACKGROUND as usize] = accent;
                sys[COLOR_ACTIVECAPTION as usize] = ColorRef::rgb(153, 180, 209);
                sys[COLOR_INACTIVECAPTION as usize] = ColorRef::rgb(191, 205, 219);
                sys[COLOR_MENU as usize] = btn_face;
                sys[COLOR_WINDOW as usize] = ColorRef::WHITE;
                sys[COLOR_WINDOWFRAME as usize] = ColorRef::rgb(100, 100, 100);
                sys[COLOR_MENUTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_WINDOWTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_CAPTIONTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_ACTIVEBORDER as usize] = ColorRef::rgb(180, 180, 180);
                sys[COLOR_INACTIVEBORDER as usize] = ColorRef::rgb(244, 247, 252);
                sys[COLOR_APPWORKSPACE as usize] = ColorRef::rgb(171, 171, 171);
                sys[COLOR_HIGHLIGHT as usize] = accent;
                sys[COLOR_HIGHLIGHTTEXT as usize] = ColorRef::WHITE;
                sys[COLOR_BTNFACE as usize] = btn_face;
                sys[COLOR_BTNSHADOW as usize] = ColorRef::rgb(160, 160, 160);
                sys[COLOR_GRAYTEXT as usize] = ColorRef::rgb(109, 109, 109);
                sys[COLOR_BTNTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INACTIVECAPTIONTEXT as usize] = ColorRef::rgb(67, 78, 84);
                sys[COLOR_BTNHIGHLIGHT as usize] = ColorRef::WHITE;
                sys[COLOR_3DDKSHADOW as usize] = ColorRef::rgb(105, 105, 105);
                sys[COLOR_3DLIGHT as usize] = ColorRef::rgb(227, 227, 227);
                sys[COLOR_INFOTEXT as usize] = ColorRef::BLACK;
                sys[COLOR_INFOBK as usize] = ColorRef::rgb(255, 255, 225);
                sys[COLOR_HOTLIGHT as usize] = ColorRef::rgb(0, 102, 204);
                sys[COLOR_GRADIENTACTIVECAPTION as usize] = ColorRef::rgb(185, 209, 234);
                sys[COLOR_GRADIENTINACTIVECAPTION as usize] = ColorRef::rgb(215, 228, 242);
                sys[COLOR_MENUHILIGHT as usize] = accent;
                sys[COLOR_MENUBAR as usize] = btn_face;
                Self {
                    era,
                    name,
                    visual_styles_enabled: true,
                    sys_colors: sys,
                    accent,
                    button_fill: ColorRef::rgb(225, 225, 225),
                    button_hot_fill: ColorRef::rgb(229, 241, 251),
                    button_pressed_fill: ColorRef::rgb(204, 228, 247),
                    button_border: ColorRef::rgb(173, 173, 173),
                    button_hot_border: accent,
                    progress_fill: ColorRef::rgb(6, 176, 37),
                    corner_radius: radius,
                }
            }
        }
    }
}

/// Parsed `.msstyles` section table.
#[derive(Debug, Clone, Default)]
pub struct ParsedMsstyles {
    /// Lowercased section name -> (lowercased key -> raw value).
    pub sections: BTreeMap<String, BTreeMap<String, String>>,
    /// Parsed `[SysMetrics]` colors keyed by lowercased metric name.
    pub sys_metric_colors: BTreeMap<String, ColorRef>,
    /// Parsed `[SysMetrics]` integer values keyed by lowercased metric name.
    pub sys_metric_ints: BTreeMap<String, i32>,
}

impl ParsedMsstyles {
    /// Parse a `.msstyles` INI text resource (`[SysMetrics]`, `[Button.PushButton]`, etc.).
    pub fn parse_ini(text: &str) -> Self {
        let mut out = Self::default();
        let mut current_section = String::new();

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                current_section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                out.sections.entry(current_section.clone()).or_default();
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().to_string();
                if key.is_empty() {
                    continue;
                }
                if current_section == "sysmetrics" {
                    if let Some(col) = parse_color_value(&val) {
                        out.sys_metric_colors.insert(key.clone(), col);
                    } else if let Ok(n) = val.parse::<i32>() {
                        out.sys_metric_ints.insert(key.clone(), n);
                    }
                }
                out.sections
                    .entry(current_section.clone())
                    .or_default()
                    .insert(key, val);
            }
        }
        out
    }

    /// Detect a PE `.msstyles` binary (`MZ` + `PE\0\0`) and extract any embedded
    /// ASCII INI section text (such as `[SysMetrics]`).
    pub fn parse_pe_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 64 || &bytes[0..2] != b"MZ" {
            return None;
        }
        let pe_off = u32::from_le_bytes([bytes[60], bytes[61], bytes[62], bytes[63]]) as usize;
        if pe_off + 4 > bytes.len() || &bytes[pe_off..pe_off + 4] != b"PE\0\0" {
            return None;
        }
        // Scan for ASCII "[SysMetrics]" or "[Documentation]" INI blocks inside the PE image.
        let needle = b"[SysMetrics]";
        if let Some(pos) = bytes.windows(needle.len()).position(|w| w.eq_ignore_ascii_case(needle)) {
            let mut end = pos;
            while end < bytes.len() && bytes[end] != 0 {
                end += 1;
            }
            if let Ok(text) = std::str::from_utf8(&bytes[pos..end]) {
                return Some(Self::parse_ini(text));
            }
        }
        Some(Self::default())
    }

    pub fn get_color(&self, section: &str, key: &str) -> Option<ColorRef> {
        let val = self
            .sections
            .get(&section.to_ascii_lowercase())?
            .get(&key.to_ascii_lowercase())?;
        parse_color_value(val)
    }

    pub fn get_margins(&self, section: &str, key: &str) -> Option<ThemeMargins> {
        let val = self
            .sections
            .get(&section.to_ascii_lowercase())?
            .get(&key.to_ascii_lowercase())?;
        parse_margins_value(val)
    }
}

/// Parse `"R G B"`, `"R, G, B"`, or `"#RRGGBB"` into a [`ColorRef`].
pub fn parse_color_value(raw: &str) -> Option<ColorRef> {
    let s = raw.trim();
    if let Some(hex) = s.strip_prefix('#') {
        if hex.len() == 6 {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
            return Some(ColorRef::rgb(r, g, b));
        }
    }
    let parts: Vec<&str> = s
        .split(|c: char| c == ',' || c.is_ascii_whitespace())
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() == 3 {
        let r = parts[0].parse::<u8>().ok()?;
        let g = parts[1].parse::<u8>().ok()?;
        let b = parts[2].parse::<u8>().ok()?;
        return Some(ColorRef::rgb(r, g, b));
    }
    None
}

/// Parse `"left, right, top, bottom"` into [`ThemeMargins`].
pub fn parse_margins_value(raw: &str) -> Option<ThemeMargins> {
    let parts: Vec<&str> = raw
        .split(|c: char| c == ',' || c.is_ascii_whitespace())
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() == 4 {
        Some(ThemeMargins::new(
            parts[0].parse().ok()?,
            parts[1].parse().ok()?,
            parts[2].parse().ok()?,
            parts[3].parse().ok()?,
        ))
    } else {
        None
    }
}

#[derive(Debug, Clone)]
struct OpenThemeHandle {
    hwnd: u32,
    class_name: String,
}

/// Complete Win32 `uxtheme` Theme Engine.
pub struct ThemeEngine {
    preset: ThemePreset,
    sys_colors: [ColorRef; 31],
    msstyles: Option<ParsedMsstyles>,
    next_htheme: u32,
    handles: HashMap<u32, OpenThemeHandle>,
}

impl Default for ThemeEngine {
    fn default() -> Self {
        Self::new(WindowsEra::WinXp)
    }
}

impl ThemeEngine {
    pub fn new(era: WindowsEra) -> Self {
        let preset = ThemePreset::for_era(era);
        let sys_colors = preset.sys_colors;
        Self {
            preset,
            sys_colors,
            msstyles: None,
            next_htheme: 0x0040_0000,
            handles: HashMap::new(),
        }
    }

    pub fn era(&self) -> WindowsEra {
        self.preset.era
    }

    pub fn preset(&self) -> &ThemePreset {
        &self.preset
    }

    pub fn set_era(&mut self, era: WindowsEra) {
        self.preset = ThemePreset::for_era(era);
        self.sys_colors = self.preset.sys_colors;
    }

    pub fn is_theme_active(&self) -> bool {
        self.preset.visual_styles_enabled
    }

    pub fn load_msstyles_ini(&mut self, ini_text: &str) {
        let parsed = ParsedMsstyles::parse_ini(ini_text);
        self.apply_msstyles_sys_colors(&parsed);
        self.msstyles = Some(parsed);
    }

    fn apply_msstyles_sys_colors(&mut self, parsed: &ParsedMsstyles) {
        let map: [(&str, u32); 10] = [
            ("activecaption", COLOR_ACTIVECAPTION),
            ("inactivecaption", COLOR_INACTIVECAPTION),
            ("btnface", COLOR_BTNFACE),
            ("btntext", COLOR_BTNTEXT),
            ("window", COLOR_WINDOW),
            ("windowtext", COLOR_WINDOWTEXT),
            ("highlight", COLOR_HIGHLIGHT),
            ("highlighttext", COLOR_HIGHLIGHTTEXT),
            ("captiontext", COLOR_CAPTIONTEXT),
            ("gradientactivecaption", COLOR_GRADIENTACTIVECAPTION),
        ];
        for (name, idx) in map {
            if let Some(&col) = parsed.sys_metric_colors.get(name) {
                self.sys_colors[idx as usize] = col;
            }
        }
    }

    pub fn get_sys_color(&self, index: u32) -> ColorRef {
        self.sys_colors
            .get(index as usize)
            .copied()
            .unwrap_or(ColorRef::BLACK)
    }

    pub fn get_sys_color_for_era(era: WindowsEra, index: u32) -> ColorRef {
        let preset = ThemePreset::for_era(era);
        preset
            .sys_colors
            .get(index as usize)
            .copied()
            .unwrap_or(ColorRef::BLACK)
    }

    pub fn set_sys_colors(&mut self, pairs: &[(u32, ColorRef)]) {
        for &(idx, col) in pairs {
            if let Some(slot) = self.sys_colors.get_mut(idx as usize) {
                *slot = col;
            }
        }
    }

    /// `OpenThemeData(hwnd, pszClassList)` supporting semicolon-separated fallback classes.
    pub fn open_theme_data(&mut self, hwnd: u32, class_list: &str) -> Option<u32> {
        if !self.preset.visual_styles_enabled {
            return None;
        }
        let supported = [
            "button", "edit", "tab", "trackbar", "progress", "scrollbar",
            "listview", "treeview", "toolbar", "header", "status", "window",
        ];
        let mut chosen: Option<String> = None;
        for part in class_list.split(';') {
            let base = part
                .trim()
                .rsplit("::")
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            if supported.contains(&base.as_str()) {
                chosen = Some(base);
                break;
            }
        }
        let class_name = chosen?;
        let htheme = self.next_htheme;
        self.next_htheme = self.next_htheme.wrapping_add(4);
        self.handles
            .insert(htheme, OpenThemeHandle { hwnd, class_name });
        Some(htheme)
    }

    pub fn close_theme_data(&mut self, htheme: u32) -> bool {
        self.handles.remove(&htheme).is_some()
    }

    pub fn theme_hwnd(&self, htheme: u32) -> Option<u32> {
        self.handles.get(&htheme).map(|h| h.hwnd)
    }

    /// `GetThemePartSize(hTheme, hdc, iPartId, iStateId, prc, eSize, psz)`
    pub fn get_theme_part_size(
        &self,
        htheme: u32,
        part_id: u32,
        _state_id: u32,
        size_type: u32,
    ) -> Option<Size> {
        let handle = self.handles.get(&htheme)?;
        let base = match (handle.class_name.as_str(), part_id) {
            ("button", BP_CHECKBOX | BP_RADIOBUTTON) => Size::new(13, 13),
            ("button", BP_PUSHBUTTON) => Size::new(75, 23),
            ("scrollbar", SBP_ARROWBTN) => Size::new(17, 17),
            ("scrollbar", SBP_THUMBBTNHORZ) => Size::new(17, 17),
            ("progress", PP_BAR) => Size::new(100, 15),
            ("progress", PP_CHUNK) => Size::new(8, 12),
            ("tab", TABP_TABITEM) => Size::new(60, 22),
            ("window", WP_CAPTION) => Size::new(0, 30),
            ("window", WP_CLOSEBUTTON) => match self.preset.era {
                WindowsEra::WinXp => Size::new(21, 21),
                WindowsEra::Win7 => Size::new(47, 20),
                _ => Size::new(46, 30),
            },
            ("edit", EP_EDITTEXT) => Size::new(80, 21),
            _ => Size::new(16, 16),
        };
        if size_type == TS_MIN {
            Some(Size::new(base.cx.min(16), base.cy.min(16)))
        } else {
            Some(base)
        }
    }

    /// `GetThemeColor(hTheme, iPartId, iStateId, iPropId, pColor)`
    pub fn get_theme_color(
        &self,
        htheme: u32,
        part_id: u32,
        state_id: u32,
        prop_id: u32,
    ) -> Option<ColorRef> {
        let handle = self.handles.get(&htheme)?;

        // Check loaded .msstyles section overrides first.
        if let Some(ref ms) = self.msstyles {
            let prop_key = match prop_id {
                TMT_FILLCOLOR => Some("fillcolor"),
                TMT_TEXTCOLOR => Some("textcolor"),
                TMT_BORDERCOLOR => Some("bordercolor"),
                TMT_GRADIENTCOLOR1 => Some("gradientcolor1"),
                TMT_GRADIENTCOLOR2 => Some("gradientcolor2"),
                _ => None,
            };
            if let Some(key) = prop_key {
                if let Some(col) = ms.get_color(&handle.class_name, key) {
                    return Some(col);
                }
            }
        }

        let color = match (handle.class_name.as_str(), part_id, prop_id) {
            ("button", BP_PUSHBUTTON, TMT_FILLCOLOR) => match state_id {
                PBS_HOT => self.preset.button_hot_fill,
                PBS_PRESSED => self.preset.button_pressed_fill,
                PBS_DISABLED => self.get_sys_color(COLOR_BTNFACE),
                _ => self.preset.button_fill,
            },
            ("button", _, TMT_BORDERCOLOR) => match state_id {
                PBS_HOT => self.preset.button_hot_border,
                _ => self.preset.button_border,
            },
            ("button", _, TMT_TEXTCOLOR) => match state_id {
                PBS_DISABLED => self.get_sys_color(COLOR_GRAYTEXT),
                _ => self.get_sys_color(COLOR_BTNTEXT),
            },
            ("progress", PP_CHUNK, TMT_FILLCOLOR) => self.preset.progress_fill,
            ("progress", PP_BAR, TMT_FILLCOLOR) => self.get_sys_color(COLOR_WINDOW),
            ("edit", EP_EDITTEXT, TMT_FILLCOLOR) => self.get_sys_color(COLOR_WINDOW),
            ("edit", EP_EDITTEXT, TMT_TEXTCOLOR) => self.get_sys_color(COLOR_WINDOWTEXT),
            ("window", WP_CAPTION, TMT_GRADIENTCOLOR1) => self.get_sys_color(COLOR_ACTIVECAPTION),
            ("window", WP_CAPTION, TMT_GRADIENTCOLOR2) => {
                self.get_sys_color(COLOR_GRADIENTACTIVECAPTION)
            }
            ("window", WP_CAPTION, TMT_TEXTCOLOR) => self.get_sys_color(COLOR_CAPTIONTEXT),
            (_, _, TMT_FILLCOLOR) => self.get_sys_color(COLOR_BTNFACE),
            (_, _, TMT_TEXTCOLOR) => self.get_sys_color(COLOR_WINDOWTEXT),
            (_, _, TMT_BORDERCOLOR) => self.preset.button_border,
            (_, _, TMT_EDGEHIGHLIGHTCOLOR) => self.get_sys_color(COLOR_BTNHIGHLIGHT),
            (_, _, TMT_EDGESHADOWCOLOR) => self.get_sys_color(COLOR_BTNSHADOW),
            (_, _, TMT_EDGEDKSHADOWCOLOR) => self.get_sys_color(COLOR_3DDKSHADOW),
            (_, _, TMT_EDGELIGHTCOLOR) => self.get_sys_color(COLOR_3DLIGHT),
            (_, _, TMT_GLYPHCOLOR) => self.get_sys_color(COLOR_BTNTEXT),
            _ => return None,
        };
        Some(color)
    }

    /// `GetThemeMargins(hTheme, hdc, iPartId, iStateId, iPropId, prc, pMargins)`
    pub fn get_theme_margins(
        &self,
        htheme: u32,
        part_id: u32,
        _state_id: u32,
        prop_id: u32,
    ) -> Option<ThemeMargins> {
        let handle = self.handles.get(&htheme)?;

        if let Some(ref ms) = self.msstyles {
            let key = match prop_id {
                TMT_SIZINGMARGINS => Some("sizingmargins"),
                TMT_CONTENTMARGINS => Some("contentmargins"),
                TMT_CAPTIONMARGINS => Some("captionmargins"),
                _ => None,
            };
            if let Some(k) = key {
                if let Some(m) = ms.get_margins(&handle.class_name, k) {
                    return Some(m);
                }
            }
        }

        match (handle.class_name.as_str(), part_id, prop_id) {
            ("button", BP_PUSHBUTTON, TMT_SIZINGMARGINS) => Some(ThemeMargins::new(4, 4, 4, 4)),
            ("button", BP_PUSHBUTTON, TMT_CONTENTMARGINS) => Some(ThemeMargins::new(3, 3, 3, 3)),
            ("edit", EP_EDITTEXT, TMT_CONTENTMARGINS) => Some(ThemeMargins::new(2, 2, 2, 2)),
            ("window", WP_CAPTION, TMT_CAPTIONMARGINS) => Some(ThemeMargins::new(6, 6, 4, 4)),
            (_, _, TMT_SIZINGMARGINS | TMT_CONTENTMARGINS | TMT_CAPTIONMARGINS) => {
                Some(ThemeMargins::new(2, 2, 2, 2))
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sys_colors_across_eras() {
        assert_eq!(
            ThemeEngine::get_sys_color_for_era(WindowsEra::Win95, COLOR_BACKGROUND),
            ColorRef::rgb(0, 128, 128)
        );
        assert_eq!(
            ThemeEngine::get_sys_color_for_era(WindowsEra::Win2000, COLOR_BTNFACE),
            ColorRef::rgb(212, 208, 200)
        );
        assert_eq!(
            ThemeEngine::get_sys_color_for_era(WindowsEra::WinXp, COLOR_BTNFACE),
            ColorRef::rgb(236, 233, 216)
        );
        assert_eq!(
            ThemeEngine::get_sys_color_for_era(WindowsEra::Win11, COLOR_HIGHLIGHT),
            ColorRef::rgb(0, 103, 192)
        );
    }

    #[test]
    fn open_theme_data_and_queries() {
        let mut classic = ThemeEngine::new(WindowsEra::Win98);
        assert!(!classic.is_theme_active());
        assert!(classic.open_theme_data(1, "BUTTON").is_none());

        let mut xp = ThemeEngine::new(WindowsEra::WinXp);
        assert!(xp.is_theme_active());
        let ht = xp.open_theme_data(10, "Explorer::Button;Button").unwrap();
        assert_eq!(
            xp.get_theme_part_size(ht, BP_CHECKBOX, PBS_NORMAL, TS_TRUE),
            Some(Size::new(13, 13))
        );
        assert_eq!(
            xp.get_theme_color(ht, BP_PUSHBUTTON, PBS_HOT, TMT_BORDERCOLOR),
            Some(ColorRef::rgb(230, 149, 0))
        );
        assert_eq!(
            xp.get_theme_margins(ht, BP_PUSHBUTTON, PBS_NORMAL, TMT_SIZINGMARGINS),
            Some(ThemeMargins::new(4, 4, 4, 4))
        );
        assert!(xp.close_theme_data(ht));
    }

    #[test]
    fn msstyles_ini_parser_and_override() {
        let ini = r#"
[SysMetrics]
ActiveCaption = 10 20 30
BtnFace = 240, 235, 225
CaptionBarHeight = 25

[Button]
FillColor = #112233
SizingMargins = 5, 6, 7, 8
"#;
        let mut eng = ThemeEngine::new(WindowsEra::Win7);
        eng.load_msstyles_ini(ini);

        assert_eq!(eng.get_sys_color(COLOR_ACTIVECAPTION), ColorRef::rgb(10, 20, 30));
        assert_eq!(eng.get_sys_color(COLOR_BTNFACE), ColorRef::rgb(240, 235, 225));

        let ht = eng.open_theme_data(1, "BUTTON").unwrap();
        assert_eq!(
            eng.get_theme_color(ht, BP_PUSHBUTTON, PBS_NORMAL, TMT_FILLCOLOR),
            Some(ColorRef::rgb(0x11, 0x22, 0x33))
        );
        assert_eq!(
            eng.get_theme_margins(ht, BP_PUSHBUTTON, PBS_NORMAL, TMT_SIZINGMARGINS),
            Some(ThemeMargins::new(5, 6, 7, 8))
        );
    }
}
