//! Exact Windows XP Luna theme metrics, system colors, sizing margins,
//! content margins, text shadow parameters, and `.msstyles` resource names.
//!
//! Values are derived from Windows XP SP1 `shell/themes/themedir/luna/`:
//! `themes.ini`, `blue/blue.ini` (`NormalColor`), `homestead/homestead.ini`
//! (`HomeStead`), and `metallic/metallic.ini` (`Metallic`).

/// The three official Windows XP Luna visual style color schemes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LunaColorScheme {
    /// Default Luna Blue (`ColorScheme.NormalColor`, `BLUE_INI` / `NORMALBLUE_INI`).
    Blue,
    /// Luna Olive Green (`ColorScheme.HomeStead`, `HOMESTEAD_INI`).
    OliveGreen,
    /// Luna Silver (`ColorScheme.Metallic`, `METALLIC_INI`).
    Silver,
}

impl LunaColorScheme {
    /// Returns all three Luna color schemes in canonical order.
    pub const ALL: [LunaColorScheme; 3] = [
        LunaColorScheme::Blue,
        LunaColorScheme::OliveGreen,
        LunaColorScheme::Silver,
    ];

    /// Section suffix in `luna\themes.ini`.
    pub const fn ini_scheme_name(self) -> &'static str {
        match self {
            LunaColorScheme::Blue => "NormalColor",
            LunaColorScheme::OliveGreen => "HomeStead",
            LunaColorScheme::Silver => "Metallic",
        }
    }

    /// Display name from `luna\themes.ini`.
    pub const fn display_name(self) -> &'static str {
        match self {
            LunaColorScheme::Blue => "Default (blue)",
            LunaColorScheme::OliveGreen => "Olive Green",
            LunaColorScheme::Silver => "Silver",
        }
    }

    /// `TEXTFILE` resource name inside `luna.msstyles` for NormalSize.
    pub const fn ini_resource_name(self) -> &'static str {
        match self {
            LunaColorScheme::Blue => "NORMALBLUE_INI",
            LunaColorScheme::OliveGreen => "HOMESTEAD_INI",
            LunaColorScheme::Silver => "METALLIC_INI",
        }
    }

    /// Resource prefix for `BITMAP` entries inside `luna.msstyles`.
    pub const fn bitmap_prefix(self) -> &'static str {
        match self {
            LunaColorScheme::Blue => "BLUE_",
            LunaColorScheme::OliveGreen => "HOMESTEAD_",
            LunaColorScheme::Silver => "METALLIC_",
        }
    }
}

/// Font/DPI size substitutions defined in `luna\themes.ini`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LunaSizeScheme {
    NormalSize,
    LargeFonts,
    ExtraLargeFonts,
}

/// 24-bit sRGB color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    /// Construct from `0xRRGGBB`.
    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
        }
    }

    /// Convert to `0xRRGGBB`.
    pub const fn to_hex(self) -> u32 {
        ((self.r as u32) << 16) | ((self.g as u32) << 8) | (self.b as u32)
    }

    /// Convert to Win32 `COLORREF` (`0x00BBGGRR`).
    pub const fn to_colorref(self) -> u32 {
        ((self.b as u32) << 16) | ((self.g as u32) << 8) | (self.r as u32)
    }

    /// Convert to opaque `Rgba`.
    pub const fn to_rgba(self, a: u8) -> Rgba {
        Rgba {
            r: self.r,
            g: self.g,
            b: self.b,
            a,
        }
    }

    /// Linearly interpolate between `self` and `other` with `t` in `0..=256`.
    pub const fn lerp(self, other: Rgb, t: u32) -> Rgb {
        let clamped = if t > 256 { 256 } else { t };
        let inv = 256 - clamped;
        Rgb {
            r: ((self.r as u32 * inv + other.r as u32 * clamped + 128) >> 8) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * clamped + 128) >> 8) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * clamped + 128) >> 8) as u8,
        }
    }
}

/// 32-bit RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const TRANSPARENT: Rgba = Rgba {
        r: 0,
        g: 0,
        b: 0,
        a: 0,
    };

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }
}

/// 9-slice or content inset margins (`left, right, top, bottom`), matching
/// `uxtheme` `MARGINS` (`cxLeftWidth, cxRightWidth, cyTopHeight, cyBottomHeight`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Margins {
    pub left: u32,
    pub right: u32,
    pub top: u32,
    pub bottom: u32,
}

impl Margins {
    pub const fn new(left: u32, right: u32, top: u32, bottom: u32) -> Self {
        Self {
            left,
            right,
            top,
            bottom,
        }
    }
}

/// Text shadow specification (`TEXTSHADOWOFFSET`, `TEXTSHADOWCOLOR`, `TEXTSHADOWTYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ShadowSpec {
    pub offset_x: i32,
    pub offset_y: i32,
    pub color: Rgb,
    /// `true` for `TextShadowType = continuous`, `false` for `Single`.
    pub continuous: bool,
}

/// Font specification from `luna\themes.ini`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FontSpec {
    pub family: &'static str,
    pub size_pt: u32,
    pub bold: bool,
    pub italic: bool,
}

/// A gradient stop where `pos_256` is in `0..=256`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct GradientStop {
    pub pos_256: u32,
    pub color: Rgb,
}

impl GradientStop {
    pub const fn new(pos_256: u32, color: Rgb) -> Self {
        Self { pos_256, color }
    }
}

/// Sample a multi-stop linear gradient at `t` in `0..=256`.
pub fn sample_gradient(stops: &[GradientStop], t: u32) -> Rgb {
    if stops.is_empty() {
        return Rgb::new(0, 0, 0);
    }
    if t <= stops[0].pos_256 {
        return stops[0].color;
    }
    let last = stops[stops.len() - 1];
    if t >= last.pos_256 {
        return last.color;
    }
    let mut i = 0;
    while i + 1 < stops.len() {
        let a = stops[i];
        let b = stops[i + 1];
        if t >= a.pos_256 && t <= b.pos_256 {
            let span = b.pos_256.saturating_sub(a.pos_256);
            if span == 0 {
                return b.color;
            }
            let local_t = ((t - a.pos_256) * 256) / span;
            return a.color.lerp(b.color, local_t);
        }
        i += 1;
    }
    last.color
}

/// Classic Win32 `COLOR_*` system colors from `[SysMetrics]` in `blue.ini`,
/// `homestead.ini`, and `metallic.ini`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SysColors {
    pub window: Rgb,
    pub menu_bar: Rgb,
    pub menu: Rgb,
    pub background: Rgb,
    pub btn_face: Rgb,
    pub highlight: Rgb,
    pub active_caption: Rgb,
    pub caption_text: Rgb,
    pub inactive_caption: Rgb,
    pub inactive_caption_text: Rgb,
    pub gradient_active_caption: Rgb,
    pub gradient_inactive_caption: Rgb,
    pub highlight_text: Rgb,
    pub menu_hilight: Rgb,
    pub btn_shadow: Rgb,
    pub gray_text: Rgb,
    pub btn_highlight: Rgb,
    pub dk_shadow_3d: Rgb,
    pub light_3d: Rgb,
    pub info_bk: Rgb,
    pub info_text: Rgb,
}

impl SysColors {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        match scheme {
            LunaColorScheme::Blue => Self {
                window: Rgb::from_hex(0xFFFFFF),
                menu_bar: Rgb::from_hex(0xECE9D8),
                menu: Rgb::from_hex(0xFFFFFF),
                background: Rgb::from_hex(0x004E98),
                btn_face: Rgb::from_hex(0xECE9D8),
                highlight: Rgb::from_hex(0x316AC5),
                active_caption: Rgb::from_hex(0x0054E3),
                caption_text: Rgb::from_hex(0xFFFFFF),
                inactive_caption: Rgb::from_hex(0x7A96DF),
                inactive_caption_text: Rgb::from_hex(0xD8E4F8),
                gradient_active_caption: Rgb::from_hex(0x3D95FF),
                gradient_inactive_caption: Rgb::from_hex(0x9DB9EB),
                highlight_text: Rgb::from_hex(0xFFFFFF),
                menu_hilight: Rgb::from_hex(0x316AC5),
                btn_shadow: Rgb::from_hex(0xACA899),
                gray_text: Rgb::from_hex(0xACA899),
                btn_highlight: Rgb::from_hex(0xFFFFFF),
                dk_shadow_3d: Rgb::from_hex(0x716F64),
                light_3d: Rgb::from_hex(0xF1EFE2),
                info_bk: Rgb::from_hex(0xFFFFE1),
                info_text: Rgb::from_hex(0x000000),
            },
            LunaColorScheme::OliveGreen => Self {
                window: Rgb::from_hex(0xFFFFFF),
                menu_bar: Rgb::from_hex(0xECE9D8),
                menu: Rgb::from_hex(0xFFFFFF),
                background: Rgb::from_hex(0x9DACBD),
                btn_face: Rgb::from_hex(0xECE9D8),
                highlight: Rgb::from_hex(0x93A070),
                active_caption: Rgb::from_hex(0x8BA169),
                caption_text: Rgb::from_hex(0xFFFFFF),
                inactive_caption: Rgb::from_hex(0xD4D6BA),
                inactive_caption_text: Rgb::from_hex(0xFFFFFF),
                gradient_active_caption: Rgb::from_hex(0xB4C58D),
                gradient_inactive_caption: Rgb::from_hex(0xDCE0C5),
                highlight_text: Rgb::from_hex(0xFFFFFF),
                menu_hilight: Rgb::from_hex(0x93A070),
                btn_shadow: Rgb::from_hex(0xACA899),
                gray_text: Rgb::from_hex(0xACA899),
                btn_highlight: Rgb::from_hex(0xFFFFFF),
                dk_shadow_3d: Rgb::from_hex(0x716F64),
                light_3d: Rgb::from_hex(0xF1EFE2),
                info_bk: Rgb::from_hex(0xFFFFE1),
                info_text: Rgb::from_hex(0x000000),
            },
            LunaColorScheme::Silver => Self {
                window: Rgb::from_hex(0xFFFFFF),
                menu_bar: Rgb::from_hex(0xE0E2EB),
                menu: Rgb::from_hex(0xFFFFFF),
                background: Rgb::from_hex(0x585768),
                btn_face: Rgb::from_hex(0xE0DFE3),
                highlight: Rgb::from_hex(0xB2B4BF),
                active_caption: Rgb::from_hex(0xC0C0C0),
                caption_text: Rgb::from_hex(0x0E1010),
                inactive_caption: Rgb::from_hex(0xFFFFFF),
                inactive_caption_text: Rgb::from_hex(0xA2A1A1),
                gradient_active_caption: Rgb::from_hex(0xD7D7E5),
                gradient_inactive_caption: Rgb::from_hex(0xECECF2),
                highlight_text: Rgb::from_hex(0x000000),
                menu_hilight: Rgb::from_hex(0xB2B4BF),
                btn_shadow: Rgb::from_hex(0x9D9DA1),
                gray_text: Rgb::from_hex(0xACA899),
                btn_highlight: Rgb::from_hex(0xFFFFFF),
                dk_shadow_3d: Rgb::from_hex(0x716F64),
                light_3d: Rgb::from_hex(0xF1EFE2),
                info_bk: Rgb::from_hex(0xFFFFE1),
                info_text: Rgb::from_hex(0x000000),
            },
        }
    }
}

/// System dimensions and fonts from `[SysMetrics]` and `[Subst.*Size]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SysMetrics {
    pub scrollbar_width: u32,
    pub scrollbar_height: u32,
    /// `CaptionBarHeight` from `themes.ini` (25px inner bar at NormalSize).
    pub caption_bar_height: u32,
    pub sm_caption_bar_height: u32,
    pub sm_caption_bar_width: u32,
    pub flat_menus: bool,
    pub min_color_depth: u32,
    pub caption_font: FontSpec,
    pub small_caption_font: FontSpec,
    pub menu_font: FontSpec,
    pub status_font: FontSpec,
    pub msg_box_font: FontSpec,
    pub icon_title_font: FontSpec,
    pub start_panel_font: FontSpec,
    pub start_button_font: FontSpec,
}

impl SysMetrics {
    pub const fn for_size(size: LunaSizeScheme) -> Self {
        match size {
            LunaSizeScheme::NormalSize => Self {
                scrollbar_width: 17,
                scrollbar_height: 17,
                caption_bar_height: 25,
                sm_caption_bar_height: 17,
                sm_caption_bar_width: 17,
                flat_menus: true,
                min_color_depth: 15,
                caption_font: FontSpec {
                    family: "Trebuchet MS",
                    size_pt: 10,
                    bold: true,
                    italic: false,
                },
                small_caption_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 8,
                    bold: true,
                    italic: false,
                },
                menu_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 8,
                    bold: false,
                    italic: false,
                },
                status_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 8,
                    bold: false,
                    italic: false,
                },
                msg_box_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 8,
                    bold: false,
                    italic: false,
                },
                icon_title_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 8,
                    bold: false,
                    italic: false,
                },
                start_panel_font: FontSpec {
                    family: "Franklin Gothic Medium",
                    size_pt: 14,
                    bold: false,
                    italic: false,
                },
                start_button_font: FontSpec {
                    family: "Franklin Gothic Medium",
                    size_pt: 14,
                    bold: false,
                    italic: true,
                },
            },
            LunaSizeScheme::LargeFonts => Self {
                scrollbar_width: 19,
                scrollbar_height: 19,
                caption_bar_height: 29,
                sm_caption_bar_height: 19,
                sm_caption_bar_width: 19,
                flat_menus: true,
                min_color_depth: 15,
                caption_font: FontSpec {
                    family: "Trebuchet MS",
                    size_pt: 14,
                    bold: true,
                    italic: false,
                },
                small_caption_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 9,
                    bold: true,
                    italic: false,
                },
                menu_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 10,
                    bold: false,
                    italic: false,
                },
                status_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 10,
                    bold: false,
                    italic: false,
                },
                msg_box_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 10,
                    bold: false,
                    italic: false,
                },
                icon_title_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 10,
                    bold: false,
                    italic: false,
                },
                start_panel_font: FontSpec {
                    family: "Franklin Gothic Medium",
                    size_pt: 17,
                    bold: false,
                    italic: false,
                },
                start_button_font: FontSpec {
                    family: "Franklin Gothic Medium",
                    size_pt: 17,
                    bold: false,
                    italic: true,
                },
            },
            LunaSizeScheme::ExtraLargeFonts => Self {
                scrollbar_width: 21,
                scrollbar_height: 21,
                caption_bar_height: 35,
                sm_caption_bar_height: 21,
                sm_caption_bar_width: 21,
                flat_menus: true,
                min_color_depth: 15,
                caption_font: FontSpec {
                    family: "Trebuchet MS",
                    size_pt: 17,
                    bold: true,
                    italic: false,
                },
                small_caption_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 10,
                    bold: true,
                    italic: false,
                },
                menu_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 12,
                    bold: false,
                    italic: false,
                },
                status_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 12,
                    bold: false,
                    italic: false,
                },
                msg_box_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 12,
                    bold: false,
                    italic: false,
                },
                icon_title_font: FontSpec {
                    family: "Tahoma",
                    size_pt: 12,
                    bold: false,
                    italic: false,
                },
                start_panel_font: FontSpec {
                    family: "Franklin Gothic Medium",
                    size_pt: 20,
                    bold: false,
                    italic: false,
                },
                start_button_font: FontSpec {
                    family: "Franklin Gothic Medium",
                    size_pt: 20,
                    bold: false,
                    italic: true,
                },
            },
        }
    }
}

/// Window frame, caption bar, and caption button metrics from `[Window*]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowMetrics {
    /// Total caption height including rounded top edge (30px at NormalSize).
    pub caption_height: u32,
    /// Rounded top-left / top-right corner radius (6px).
    pub top_corner_radius: u32,
    /// Left, right, and bottom glossy frame border width (`SM_CXSIZEFRAME = 4px`).
    pub border_left: u32,
    pub border_right: u32,
    pub border_bottom: u32,
    /// Caption button width and height (21x21).
    pub button_width: u32,
    pub button_height: u32,
    pub button_gap: u32,
    pub button_top_offset: u32,
    pub close_right_offset: u32,
    pub max_right_offset: u32,
    pub min_right_offset: u32,
    pub caption_sizing_margins: Margins,
    pub caption_content_margins: Margins,
    pub caption_margins: Margins,
    pub frame_side_sizing_margins: Margins,
    pub frame_bottom_sizing_margins: Margins,
    pub button_sizing_margins: Margins,
    pub button_content_margins: Margins,
    pub text_shadow: ShadowSpec,
    pub active_caption_stops: [GradientStop; 5],
    pub inactive_caption_stops: [GradientStop; 3],
    pub active_border_outer: Rgb,
    pub active_border_mid: Rgb,
    pub active_border_inner: Rgb,
    pub inactive_border_outer: Rgb,
    pub inactive_border_mid: Rgb,
    pub close_btn_fill: Rgb,
    pub close_btn_hot: Rgb,
    pub close_btn_pressed: Rgb,
    pub caption_btn_fill: Rgb,
    pub caption_btn_hot: Rgb,
    pub caption_btn_pressed: Rgb,
}

impl WindowMetrics {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        let base_caption_sizing = Margins::new(28, 35, 9, 17);
        let base_caption_content = Margins::new(1, 1, 1, 1);
        let base_caption_margins = Margins::new(4, 3, 0, 0);
        let base_frame_side = Margins::new(2, 2, 0, 0);
        let base_frame_bottom = Margins::new(5, 5, 2, 2);
        let base_btn_sizing = Margins::new(5, 5, 5, 5);
        let base_btn_content = Margins::new(2, 2, 2, 2);

        match scheme {
            LunaColorScheme::Blue => Self {
                caption_height: 30,
                top_corner_radius: 6,
                border_left: 4,
                border_right: 4,
                border_bottom: 4,
                button_width: 21,
                button_height: 21,
                button_gap: 2,
                button_top_offset: 5,
                close_right_offset: 27,
                max_right_offset: 50,
                min_right_offset: 73,
                caption_sizing_margins: base_caption_sizing,
                caption_content_margins: base_caption_content,
                caption_margins: base_caption_margins,
                frame_side_sizing_margins: base_frame_side,
                frame_bottom_sizing_margins: base_frame_bottom,
                button_sizing_margins: base_btn_sizing,
                button_content_margins: base_btn_content,
                text_shadow: ShadowSpec {
                    offset_x: 1,
                    offset_y: 1,
                    color: Rgb::from_hex(0x0A1883),
                    continuous: false,
                },
                active_caption_stops: [
                    GradientStop::new(0, Rgb::from_hex(0x0058EE)),
                    GradientStop::new(28, Rgb::from_hex(0x3D95FF)),
                    GradientStop::new(96, Rgb::from_hex(0x0054E3)),
                    GradientStop::new(210, Rgb::from_hex(0x0046D5)),
                    GradientStop::new(256, Rgb::from_hex(0x003DDC)),
                ],
                inactive_caption_stops: [
                    GradientStop::new(0, Rgb::from_hex(0x7A96DF)),
                    GradientStop::new(80, Rgb::from_hex(0x9DB9EB)),
                    GradientStop::new(256, Rgb::from_hex(0x7A96DF)),
                ],
                active_border_outer: Rgb::from_hex(0x00138C),
                active_border_mid: Rgb::from_hex(0x0054E3),
                active_border_inner: Rgb::from_hex(0x3D95FF),
                inactive_border_outer: Rgb::from_hex(0x6982C6),
                inactive_border_mid: Rgb::from_hex(0x7A96DF),
                close_btn_fill: Rgb::from_hex(0xE45D3D),
                close_btn_hot: Rgb::from_hex(0xF67653),
                close_btn_pressed: Rgb::from_hex(0xB83A1E),
                caption_btn_fill: Rgb::from_hex(0x4A79F6),
                caption_btn_hot: Rgb::from_hex(0x6D98FF),
                caption_btn_pressed: Rgb::from_hex(0x1E4CC4),
            },
            LunaColorScheme::OliveGreen => Self {
                caption_height: 30,
                top_corner_radius: 6,
                border_left: 4,
                border_right: 4,
                border_bottom: 4,
                button_width: 21,
                button_height: 21,
                button_gap: 2,
                button_top_offset: 5,
                close_right_offset: 27,
                max_right_offset: 50,
                min_right_offset: 73,
                caption_sizing_margins: base_caption_sizing,
                caption_content_margins: base_caption_content,
                caption_margins: base_caption_margins,
                frame_side_sizing_margins: base_frame_side,
                frame_bottom_sizing_margins: base_frame_bottom,
                button_sizing_margins: base_btn_sizing,
                button_content_margins: base_btn_content,
                text_shadow: ShadowSpec {
                    offset_x: 1,
                    offset_y: 1,
                    color: Rgb::from_hex(0x41400A),
                    continuous: false,
                },
                active_caption_stops: [
                    GradientStop::new(0, Rgb::from_hex(0xA4B87C)),
                    GradientStop::new(28, Rgb::from_hex(0xC5D4A0)),
                    GradientStop::new(96, Rgb::from_hex(0xAAB886)),
                    GradientStop::new(210, Rgb::from_hex(0x8BA169)),
                    GradientStop::new(256, Rgb::from_hex(0x748850)),
                ],
                inactive_caption_stops: [
                    GradientStop::new(0, Rgb::from_hex(0xD4D6BA)),
                    GradientStop::new(80, Rgb::from_hex(0xE1E3CB)),
                    GradientStop::new(256, Rgb::from_hex(0xC4C6A8)),
                ],
                active_border_outer: Rgb::from_hex(0x657445),
                active_border_mid: Rgb::from_hex(0x8BA169),
                active_border_inner: Rgb::from_hex(0xC2D19F),
                inactive_border_outer: Rgb::from_hex(0xB3B597),
                inactive_border_mid: Rgb::from_hex(0xD4D6BA),
                close_btn_fill: Rgb::from_hex(0xD66939),
                close_btn_hot: Rgb::from_hex(0xEA8450),
                close_btn_pressed: Rgb::from_hex(0xAE4921),
                caption_btn_fill: Rgb::from_hex(0xA6B67D),
                caption_btn_hot: Rgb::from_hex(0xBECD96),
                caption_btn_pressed: Rgb::from_hex(0x7F9059),
            },
            LunaColorScheme::Silver => Self {
                caption_height: 30,
                top_corner_radius: 6,
                border_left: 4,
                border_right: 4,
                border_bottom: 4,
                button_width: 21,
                button_height: 21,
                button_gap: 2,
                button_top_offset: 5,
                close_right_offset: 27,
                max_right_offset: 50,
                min_right_offset: 73,
                caption_sizing_margins: base_caption_sizing,
                caption_content_margins: base_caption_content,
                caption_margins: base_caption_margins,
                frame_side_sizing_margins: base_frame_side,
                frame_bottom_sizing_margins: base_frame_bottom,
                button_sizing_margins: base_btn_sizing,
                button_content_margins: base_btn_content,
                text_shadow: ShadowSpec {
                    offset_x: 1,
                    offset_y: 1,
                    color: Rgb::from_hex(0xC7C2D1),
                    continuous: false,
                },
                active_caption_stops: [
                    GradientStop::new(0, Rgb::from_hex(0xE8E8F2)),
                    GradientStop::new(28, Rgb::from_hex(0xF5F5FA)),
                    GradientStop::new(96, Rgb::from_hex(0xC2C2D4)),
                    GradientStop::new(210, Rgb::from_hex(0xA4A3BE)),
                    GradientStop::new(256, Rgb::from_hex(0x8887A4)),
                ],
                inactive_caption_stops: [
                    GradientStop::new(0, Rgb::from_hex(0xF4F4F8)),
                    GradientStop::new(80, Rgb::from_hex(0xE8E8F0)),
                    GradientStop::new(256, Rgb::from_hex(0xD4D4E0)),
                ],
                active_border_outer: Rgb::from_hex(0x6E6D82),
                active_border_mid: Rgb::from_hex(0xA4A3BE),
                active_border_inner: Rgb::from_hex(0xE6E6F0),
                inactive_border_outer: Rgb::from_hex(0xB4B4C2),
                inactive_border_mid: Rgb::from_hex(0xDCDCE6),
                close_btn_fill: Rgb::from_hex(0xCF6E5E),
                close_btn_hot: Rgb::from_hex(0xE58370),
                close_btn_pressed: Rgb::from_hex(0xA64B3C),
                caption_btn_fill: Rgb::from_hex(0xC6C6D8),
                caption_btn_hot: Rgb::from_hex(0xDCDCEB),
                caption_btn_pressed: Rgb::from_hex(0x9C9CB2),
            },
        }
    }

    /// Exact 16x16 titlebar icon offset relative to the window origin:
    /// `(border_left + 4, (caption_height - 16) / 2)` = `(8, 7)` at NormalSize.
    pub const fn icon_pos(&self) -> (u32, u32) {
        (self.border_left + 4, (self.caption_height - 16) / 2)
    }

    /// Exact caption title text X offset relative to the window origin (`icon_x + 20`).
    pub const fn title_x(&self) -> u32 {
        self.border_left + 4 + 20
    }
}

/// Taskbar metrics from `[TaskBar.BackgroundBottom]` and `[TaskBand::Toolbar.Button]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TaskbarMetrics {
    pub height: u32,
    pub sizing_margins: Margins,
    pub top_edge: Rgb,
    pub top_highlight: Rgb,
    pub body_top: Rgb,
    pub body_mid: Rgb,
    pub bottom_shadow: Rgb,
    pub stops: [GradientStop; 5],
    pub taskband_btn_sizing_margins: Margins,
    pub taskband_btn_content_margins: Margins,
    pub taskband_btn_fill: Rgb,
    pub taskband_btn_hot: Rgb,
    pub taskband_btn_pressed: Rgb,
    pub taskband_btn_border: Rgb,
}

impl TaskbarMetrics {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        let btn_sizing = Margins::new(17, 5, 15, 8);
        let btn_content = Margins::new(0, 4, 4, 4);
        match scheme {
            LunaColorScheme::Blue => Self {
                height: 30,
                sizing_margins: Margins::new(0, 0, 15, 11),
                top_edge: Rgb::from_hex(0x3168D5),
                top_highlight: Rgb::from_hex(0x4993E6),
                body_top: Rgb::from_hex(0x245EDC),
                body_mid: Rgb::from_hex(0x2056CF),
                bottom_shadow: Rgb::from_hex(0x1941A5),
                stops: [
                    GradientStop::new(0, Rgb::from_hex(0x3168D5)),
                    GradientStop::new(26, Rgb::from_hex(0x4993E6)),
                    GradientStop::new(68, Rgb::from_hex(0x245EDC)),
                    GradientStop::new(212, Rgb::from_hex(0x2056CF)),
                    GradientStop::new(256, Rgb::from_hex(0x1941A5)),
                ],
                taskband_btn_sizing_margins: btn_sizing,
                taskband_btn_content_margins: btn_content,
                taskband_btn_fill: Rgb::from_hex(0x367FEF),
                taskband_btn_hot: Rgb::from_hex(0x5296FF),
                taskband_btn_pressed: Rgb::from_hex(0x1B4EB5),
                taskband_btn_border: Rgb::from_hex(0x1744A4),
            },
            LunaColorScheme::OliveGreen => Self {
                height: 30,
                sizing_margins: Margins::new(0, 0, 17, 12),
                top_edge: Rgb::from_hex(0x9FB174),
                top_highlight: Rgb::from_hex(0xC5D29F),
                body_top: Rgb::from_hex(0xAAB883),
                body_mid: Rgb::from_hex(0x9BA974),
                bottom_shadow: Rgb::from_hex(0x76864E),
                stops: [
                    GradientStop::new(0, Rgb::from_hex(0x9FB174)),
                    GradientStop::new(26, Rgb::from_hex(0xC5D29F)),
                    GradientStop::new(68, Rgb::from_hex(0xAAB883)),
                    GradientStop::new(212, Rgb::from_hex(0x9BA974)),
                    GradientStop::new(256, Rgb::from_hex(0x76864E)),
                ],
                taskband_btn_sizing_margins: btn_sizing,
                taskband_btn_content_margins: btn_content,
                taskband_btn_fill: Rgb::from_hex(0xB6C38E),
                taskband_btn_hot: Rgb::from_hex(0xCAD6A4),
                taskband_btn_pressed: Rgb::from_hex(0x88995E),
                taskband_btn_border: Rgb::from_hex(0x6D7C48),
            },
            LunaColorScheme::Silver => Self {
                height: 30,
                sizing_margins: Margins::new(0, 0, 17, 12),
                top_edge: Rgb::from_hex(0xC6C7D8),
                top_highlight: Rgb::from_hex(0xF0F1F8),
                body_top: Rgb::from_hex(0xA8A9BF),
                body_mid: Rgb::from_hex(0x9C9DB5),
                bottom_shadow: Rgb::from_hex(0x7E7F99),
                stops: [
                    GradientStop::new(0, Rgb::from_hex(0xC6C7D8)),
                    GradientStop::new(26, Rgb::from_hex(0xF0F1F8)),
                    GradientStop::new(68, Rgb::from_hex(0xA8A9BF)),
                    GradientStop::new(212, Rgb::from_hex(0x9C9DB5)),
                    GradientStop::new(256, Rgb::from_hex(0x7E7F99)),
                ],
                taskband_btn_sizing_margins: btn_sizing,
                taskband_btn_content_margins: btn_content,
                taskband_btn_fill: Rgb::from_hex(0xD4D5E2),
                taskband_btn_hot: Rgb::from_hex(0xE6E7F2),
                taskband_btn_pressed: Rgb::from_hex(0x9B9CB4),
                taskband_btn_border: Rgb::from_hex(0x7D7E96),
            },
        }
    }
}

/// Start button metrics from `[Start::Button]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartButtonMetrics {
    pub width: u32,
    pub height: u32,
    pub right_corner_radius: u32,
    pub sizing_margins: Margins,
    pub content_margins: Margins,
    pub top_specular: Rgb,
    pub grad_top: Rgb,
    pub grad_mid: Rgb,
    pub grad_bottom: Rgb,
    pub bottom_bevel: Rgb,
    pub hot_top: Rgb,
    pub hot_bottom: Rgb,
    pub pressed_top: Rgb,
    pub pressed_bottom: Rgb,
    pub text_color: Rgb,
    pub text_shadow: ShadowSpec,
    pub flag_red: Rgb,
    pub flag_green: Rgb,
    pub flag_blue: Rgb,
    pub flag_yellow: Rgb,
    pub label: &'static str,
}

impl StartButtonMetrics {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        let base_sizing = Margins::new(6, 52, 13, 14);
        let base_content = Margins::new(10, 24, 2, 4);
        let base_shadow = ShadowSpec {
            offset_x: 2,
            offset_y: 2,
            color: Rgb::from_hex(0x454C10),
            continuous: true,
        };
        let flag_red = Rgb::from_hex(0xF25022);
        let flag_green = Rgb::from_hex(0x7FBA00);
        let flag_blue = Rgb::from_hex(0x00A4EF);
        let flag_yellow = Rgb::from_hex(0xFFB900);

        match scheme {
            LunaColorScheme::Blue | LunaColorScheme::Silver => Self {
                width: 98,
                height: 30,
                right_corner_radius: 11,
                sizing_margins: base_sizing,
                content_margins: base_content,
                top_specular: Rgb::from_hex(0x7AD67A),
                grad_top: Rgb::from_hex(0x3C9F3C),
                grad_mid: Rgb::from_hex(0x2B8A2B),
                grad_bottom: Rgb::from_hex(0x1D7E1D),
                bottom_bevel: Rgb::from_hex(0x135913),
                hot_top: Rgb::from_hex(0x52B852),
                hot_bottom: Rgb::from_hex(0x289328),
                pressed_top: Rgb::from_hex(0x247324),
                pressed_bottom: Rgb::from_hex(0x155E15),
                text_color: Rgb::from_hex(0xFFFFFF),
                text_shadow: base_shadow,
                flag_red,
                flag_green,
                flag_blue,
                flag_yellow,
                label: "start",
            },
            LunaColorScheme::OliveGreen => Self {
                width: 98,
                height: 30,
                right_corner_radius: 11,
                sizing_margins: base_sizing,
                content_margins: base_content,
                top_specular: Rgb::from_hex(0xF5B57B),
                grad_top: Rgb::from_hex(0xDE7D2A),
                grad_mid: Rgb::from_hex(0xC9691A),
                grad_bottom: Rgb::from_hex(0xAD5410),
                bottom_bevel: Rgb::from_hex(0x823A08),
                hot_top: Rgb::from_hex(0xEE923E),
                hot_bottom: Rgb::from_hex(0xC2661A),
                pressed_top: Rgb::from_hex(0xB55B14),
                pressed_bottom: Rgb::from_hex(0x8E430A),
                text_color: Rgb::from_hex(0xFFFFFF),
                text_shadow: base_shadow,
                flag_red,
                flag_green,
                flag_blue,
                flag_yellow,
                label: "start",
            },
        }
    }

    /// Exact 4-color Windows XP flag rectangle `(x, y, w, h)` inside the 98x30 Start pill.
    pub const fn flag_rect(&self) -> (u32, u32, u32, u32) {
        (self.content_margins.left, 8, 13, 14)
    }

    /// Exact `"start"` pill label origin `(x, y)` inside the 98x30 Start pill, aligned 5px to
    /// the right of the 4-color flag and vertically centered with clearance for the `(2, 2)`
    /// drop shadow so neither the text nor shadow is cut off.
    pub const fn text_pos(&self) -> (u32, u32) {
        (self.content_margins.left + 18, 6)
    }
}

/// System tray notification well metrics from `[TrayNotifyHoriz::TrayNotify.Background]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrayNotifyMetrics {
    pub height: u32,
    pub sizing_margins: Margins,
    pub content_margins: Margins,
    pub top_highlight: Rgb,
    pub grad_top: Rgb,
    pub grad_bottom: Rgb,
    pub left_divider: Rgb,
    pub chevron_color: Rgb,
    pub clock_text_color: Rgb,
}

impl TrayNotifyMetrics {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        let sizing = Margins::new(34, 10, 12, 12);
        let content = Margins::new(19, 7, 0, 0);
        match scheme {
            LunaColorScheme::Blue => Self {
                height: 30,
                sizing_margins: sizing,
                content_margins: content,
                top_highlight: Rgb::from_hex(0x52B5FA),
                grad_top: Rgb::from_hex(0x0F8FEF),
                grad_bottom: Rgb::from_hex(0x1290E9),
                left_divider: Rgb::from_hex(0x095BC9),
                chevron_color: Rgb::from_hex(0xFFFFFF),
                clock_text_color: Rgb::from_hex(0xFFFFFF),
            },
            LunaColorScheme::OliveGreen => Self {
                height: 30,
                sizing_margins: sizing,
                content_margins: content,
                top_highlight: Rgb::from_hex(0xF5F0D2),
                grad_top: Rgb::from_hex(0xEAE2B2),
                grad_bottom: Rgb::from_hex(0xD8CE94),
                left_divider: Rgb::from_hex(0x89985F),
                chevron_color: Rgb::from_hex(0x41400A),
                clock_text_color: Rgb::from_hex(0x000000),
            },
            LunaColorScheme::Silver => Self {
                height: 30,
                sizing_margins: sizing,
                content_margins: content,
                top_highlight: Rgb::from_hex(0xF5F5FC),
                grad_top: Rgb::from_hex(0xCBCCDA),
                grad_bottom: Rgb::from_hex(0xB4B5C8),
                left_divider: Rgb::from_hex(0x8889A0),
                chevron_color: Rgb::from_hex(0x282936),
                clock_text_color: Rgb::from_hex(0x000000),
            },
        }
    }
}

/// Two-column XP Luna Start Menu metrics from `[StartPanel.*]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartPanelMetrics {
    pub width: u32,
    /// Visual glossy user header height (54px).
    pub header_height: u32,
    /// `DefaultPaneSize` height in `luna\*\*.ini` (64px including top bevel).
    pub ini_user_pane_height: u32,
    pub left_col_width: u32,
    pub right_col_width: u32,
    pub prog_list_height: u32,
    pub places_list_height: u32,
    pub more_programs_height: u32,
    /// Visual glossy Log Off / Turn Off Computer footer height (42px).
    pub footer_height: u32,
    /// `DefaultPaneSize` height in `luna\*\*.ini` (40px inner).
    pub ini_logoff_height: u32,
    pub avatar_size: u32,
    pub avatar_border_px: u32,
    pub header_grad_top: Rgb,
    pub header_grad_bottom: Rgb,
    pub header_text_color: Rgb,
    pub header_text_shadow: ShadowSpec,
    pub left_bg: Rgb,
    pub left_text: Rgb,
    pub right_bg: Rgb,
    pub right_left_border: Rgb,
    pub right_text: Rgb,
    pub footer_grad_top: Rgb,
    pub footer_grad_bottom: Rgb,
    pub footer_text: Rgb,
    pub outer_frame_dark: Rgb,
    pub outer_frame_light: Rgb,
    pub all_programs_arrow: Rgb,
    pub user_pane_sizing_margins: Margins,
    pub prog_list_sizing_margins: Margins,
    pub prog_list_content_margins: Margins,
    pub places_list_sizing_margins: Margins,
    pub places_list_content_margins: Margins,
    pub more_programs_sizing_margins: Margins,
    pub more_programs_content_margins: Margins,
    pub logoff_sizing_margins: Margins,
    pub logoff_content_margins: Margins,
}

impl StartPanelMetrics {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        let user_sizing = Margins::new(59, 60, 62, 0);
        let prog_sizing = Margins::new(2, 153, 3, 0);
        let prog_content = Margins::new(6, 4, 9, 5);
        let places_sizing = Margins::new(172, 7, 3, 1);
        let places_content = Margins::new(4, 6, 9, 5);
        let more_sizing = Margins::new(3, 0, 0, 1);
        let more_content = Margins::new(8, 8, 0, 6);
        let logoff_sizing = Margins::new(49, 47, 0, 38);
        let logoff_content = Margins::new(0, 0, 4, 2);

        match scheme {
            LunaColorScheme::Blue => Self {
                width: 380,
                header_height: 54,
                ini_user_pane_height: 64,
                left_col_width: 190,
                right_col_width: 190,
                prog_list_height: 306,
                places_list_height: 336,
                more_programs_height: 30,
                footer_height: 42,
                ini_logoff_height: 40,
                avatar_size: 48,
                avatar_border_px: 2,
                header_grad_top: Rgb::from_hex(0x1D56C8),
                header_grad_bottom: Rgb::from_hex(0x4282E6),
                header_text_color: Rgb::from_hex(0xFFFFFF),
                header_text_shadow: ShadowSpec {
                    offset_x: 2,
                    offset_y: 2,
                    color: Rgb::from_hex(0x09428B),
                    continuous: true,
                },
                left_bg: Rgb::from_hex(0xFFFFFF),
                left_text: Rgb::from_hex(0x373738),
                right_bg: Rgb::from_hex(0xD3E5FA),
                right_left_border: Rgb::from_hex(0x95BDEE),
                right_text: Rgb::from_hex(0x0A246A),
                footer_grad_top: Rgb::from_hex(0x4282E6),
                footer_grad_bottom: Rgb::from_hex(0x1D56C8),
                footer_text: Rgb::from_hex(0xFFFFFF),
                outer_frame_dark: Rgb::from_hex(0x0A246A),
                outer_frame_light: Rgb::from_hex(0x245EDC),
                all_programs_arrow: Rgb::from_hex(0x3C9F3C),
                user_pane_sizing_margins: user_sizing,
                prog_list_sizing_margins: prog_sizing,
                prog_list_content_margins: prog_content,
                places_list_sizing_margins: places_sizing,
                places_list_content_margins: places_content,
                more_programs_sizing_margins: more_sizing,
                more_programs_content_margins: more_content,
                logoff_sizing_margins: logoff_sizing,
                logoff_content_margins: logoff_content,
            },
            LunaColorScheme::OliveGreen => Self {
                width: 380,
                header_height: 54,
                ini_user_pane_height: 64,
                left_col_width: 190,
                right_col_width: 190,
                prog_list_height: 306,
                places_list_height: 336,
                more_programs_height: 30,
                footer_height: 42,
                ini_logoff_height: 40,
                avatar_size: 48,
                avatar_border_px: 2,
                header_grad_top: Rgb::from_hex(0x8FA467),
                header_grad_bottom: Rgb::from_hex(0xB7C793),
                header_text_color: Rgb::from_hex(0xFFFFFF),
                header_text_shadow: ShadowSpec {
                    offset_x: 2,
                    offset_y: 2,
                    color: Rgb::from_hex(0x183802),
                    continuous: true,
                },
                left_bg: Rgb::from_hex(0xFFFFFF),
                left_text: Rgb::from_hex(0x373738),
                right_bg: Rgb::from_hex(0xF2F1E4),
                right_left_border: Rgb::from_hex(0xC9CCAE),
                right_text: Rgb::from_hex(0x545F38),
                footer_grad_top: Rgb::from_hex(0xB7C793),
                footer_grad_bottom: Rgb::from_hex(0x8FA467),
                footer_text: Rgb::from_hex(0x41400A),
                outer_frame_dark: Rgb::from_hex(0x657445),
                outer_frame_light: Rgb::from_hex(0x9FB174),
                all_programs_arrow: Rgb::from_hex(0xDE7D2A),
                user_pane_sizing_margins: user_sizing,
                prog_list_sizing_margins: prog_sizing,
                prog_list_content_margins: prog_content,
                places_list_sizing_margins: places_sizing,
                places_list_content_margins: places_content,
                more_programs_sizing_margins: more_sizing,
                more_programs_content_margins: more_content,
                logoff_sizing_margins: logoff_sizing,
                logoff_content_margins: logoff_content,
            },
            LunaColorScheme::Silver => Self {
                width: 380,
                header_height: 54,
                ini_user_pane_height: 64,
                left_col_width: 190,
                right_col_width: 190,
                prog_list_height: 306,
                places_list_height: 336,
                more_programs_height: 30,
                footer_height: 42,
                ini_logoff_height: 40,
                avatar_size: 48,
                avatar_border_px: 2,
                header_grad_top: Rgb::from_hex(0x9D9DB4),
                header_grad_bottom: Rgb::from_hex(0xCECEDB),
                header_text_color: Rgb::from_hex(0xFFFFFF),
                header_text_shadow: ShadowSpec {
                    offset_x: 2,
                    offset_y: 2,
                    color: Rgb::from_hex(0x1F2226),
                    continuous: true,
                },
                left_bg: Rgb::from_hex(0xFFFFFF),
                left_text: Rgb::from_hex(0x373738),
                right_bg: Rgb::from_hex(0xF0F1F5),
                right_left_border: Rgb::from_hex(0xC6C7D4),
                right_text: Rgb::from_hex(0x0A246A),
                footer_grad_top: Rgb::from_hex(0xCECEDB),
                footer_grad_bottom: Rgb::from_hex(0x9D9DB4),
                footer_text: Rgb::from_hex(0x000000),
                outer_frame_dark: Rgb::from_hex(0x6E6D82),
                outer_frame_light: Rgb::from_hex(0xA8A9BF),
                all_programs_arrow: Rgb::from_hex(0x3C9F3C),
                user_pane_sizing_margins: user_sizing,
                prog_list_sizing_margins: prog_sizing,
                prog_list_content_margins: prog_content,
                places_list_sizing_margins: places_sizing,
                places_list_content_margins: places_content,
                more_programs_sizing_margins: more_sizing,
                more_programs_content_margins: more_content,
                logoff_sizing_margins: logoff_sizing,
                logoff_content_margins: logoff_content,
            },
        }
    }
}

/// Explorer Common Tasks Pane metrics from `[ExplorerBar.*]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExplorerBarMetrics {
    pub pane_backdrop_top: Rgb,
    pub pane_backdrop_bottom: Rgb,
    pub normal_head_left: Rgb,
    pub normal_head_right: Rgb,
    pub normal_head_text: Rgb,
    pub normal_head_sizing_margins: Margins,
    pub normal_head_content_margins: Margins,
    pub normal_body_bg: Rgb,
    pub normal_body_border: Rgb,
    pub normal_body_text: Rgb,
    pub normal_body_sizing_margins: Margins,
    pub normal_body_content_margins: Margins,
    pub special_head_left: Rgb,
    pub special_head_right: Rgb,
    pub special_head_text: Rgb,
    pub special_head_sizing_margins: Margins,
    pub special_head_content_margins: Margins,
    pub special_body_bg: Rgb,
    pub special_body_border: Rgb,
    pub special_body_text: Rgb,
    pub special_body_sizing_margins: Margins,
    pub special_body_content_margins: Margins,
}

impl ExplorerBarMetrics {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        let head_sizing = Margins::new(3, 106, 3, 1);
        let body_sizing = Margins::new(3, 3, 3, 3);
        let content = Margins::new(8, 8, 7, 7);

        match scheme {
            LunaColorScheme::Blue => Self {
                pane_backdrop_top: Rgb::from_hex(0x7BA2E7),
                pane_backdrop_bottom: Rgb::from_hex(0x6375D6),
                normal_head_left: Rgb::from_hex(0xFFFFFF),
                normal_head_right: Rgb::from_hex(0xC6D3F7),
                normal_head_text: Rgb::from_hex(0x215DC6),
                normal_head_sizing_margins: head_sizing,
                normal_head_content_margins: content,
                normal_body_bg: Rgb::from_hex(0xD6DFF7),
                normal_body_border: Rgb::from_hex(0xFFFFFF),
                normal_body_text: Rgb::from_hex(0x215DC6),
                normal_body_sizing_margins: body_sizing,
                normal_body_content_margins: content,
                special_head_left: Rgb::from_hex(0x0248B2),
                special_head_right: Rgb::from_hex(0x2763D6),
                special_head_text: Rgb::from_hex(0xFFFFFF),
                special_head_sizing_margins: head_sizing,
                special_head_content_margins: content,
                special_body_bg: Rgb::from_hex(0xEFF3FF),
                special_body_border: Rgb::from_hex(0xFFFFFF),
                special_body_text: Rgb::from_hex(0x265CC0),
                special_body_sizing_margins: body_sizing,
                special_body_content_margins: content,
            },
            LunaColorScheme::OliveGreen => Self {
                pane_backdrop_top: Rgb::from_hex(0xC8D3A6),
                pane_backdrop_bottom: Rgb::from_hex(0xA5B874),
                normal_head_left: Rgb::from_hex(0xFFFFFF),
                normal_head_right: Rgb::from_hex(0xE9EDC8),
                normal_head_text: Rgb::from_hex(0x215DC6),
                normal_head_sizing_margins: head_sizing,
                normal_head_content_margins: content,
                normal_body_bg: Rgb::from_hex(0xF6F6EC),
                normal_body_border: Rgb::from_hex(0xFFFFFF),
                normal_body_text: Rgb::from_hex(0x265CC0),
                normal_body_sizing_margins: body_sizing,
                normal_body_content_margins: content,
                special_head_left: Rgb::from_hex(0x778C40),
                special_head_right: Rgb::from_hex(0x96AA60),
                special_head_text: Rgb::from_hex(0xFFFFFF),
                special_head_sizing_margins: head_sizing,
                special_head_content_margins: content,
                special_body_bg: Rgb::from_hex(0xF6F6EC),
                special_body_border: Rgb::from_hex(0xFFFFFF),
                special_body_text: Rgb::from_hex(0x265CC0),
                special_body_sizing_margins: body_sizing,
                special_body_content_margins: content,
            },
            LunaColorScheme::Silver => Self {
                pane_backdrop_top: Rgb::from_hex(0xC8CADB),
                pane_backdrop_bottom: Rgb::from_hex(0x9FA2BA),
                normal_head_left: Rgb::from_hex(0xFFFFFF),
                normal_head_right: Rgb::from_hex(0xD8D9E5),
                normal_head_text: Rgb::from_hex(0x265CC0),
                normal_head_sizing_margins: head_sizing,
                normal_head_content_margins: content,
                normal_body_bg: Rgb::from_hex(0xF0F1F5),
                normal_body_border: Rgb::from_hex(0xFFFFFF),
                normal_body_text: Rgb::from_hex(0x265CC0),
                normal_body_sizing_margins: body_sizing,
                normal_body_content_margins: content,
                special_head_left: Rgb::from_hex(0x777792),
                special_head_right: Rgb::from_hex(0x9999B4),
                special_head_text: Rgb::from_hex(0xFFFFFF),
                special_head_sizing_margins: head_sizing,
                special_head_content_margins: content,
                special_body_bg: Rgb::from_hex(0xF6F6F6),
                special_body_border: Rgb::from_hex(0xFFFFFF),
                special_body_text: Rgb::from_hex(0x265CC0),
                special_body_sizing_margins: body_sizing,
                special_body_content_margins: content,
            },
        }
    }
}

/// Common control metrics (`Button.PushButton`, `Header.HeaderItem`, `Tab.TabItem`,
/// `Scrollbar.ThumbBtnVert`, `Scrollbar.ArrowBtn`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ControlMetrics {
    pub pushbutton_sizing_margins: Margins,
    pub pushbutton_content_margins: Margins,
    pub pushbutton_fill: Rgb,
    pub pushbutton_border: Rgb,
    pub pushbutton_hover_accent: Rgb,
    pub pushbutton_default_accent: Rgb,
    pub header_sizing_margins: Margins,
    pub header_content_margins: Margins,
    pub header_fill: Rgb,
    pub header_hover_accent: Rgb,
    pub tab_sizing_margins: Margins,
    pub tab_content_margins: Margins,
    pub tab_fill: Rgb,
    pub tab_border: Rgb,
    pub tab_hover_accent: Rgb,
    pub scroll_thumb_sizing_margins: Margins,
    pub scroll_thumb_content_margins: Margins,
    pub scroll_thumb_fill: Rgb,
    pub scroll_thumb_hot: Rgb,
    pub scroll_arrow_sizing_margins: Margins,
    pub scroll_arrow_content_margins: Margins,
    pub scroll_arrow_fill: Rgb,
}

impl ControlMetrics {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        let pb_sizing = Margins::new(8, 8, 9, 9);
        let pb_content = Margins::new(3, 3, 3, 3);
        let hdr_sizing = Margins::new(8, 8, 3, 4);
        let hdr_content = Margins::new(3, 0, 0, 0);
        let tab_sizing = Margins::new(6, 6, 6, 6);
        let tab_content = Margins::new(0, 0, 0, 0);
        let thumb_sizing = Margins::new(5, 5, 5, 5);
        let thumb_content = Margins::new(0, 0, 4, 4);
        let arrow_sizing = Margins::new(5, 5, 5, 5);
        let arrow_content = Margins::new(0, 0, 3, 3);

        match scheme {
            LunaColorScheme::Blue => Self {
                pushbutton_sizing_margins: pb_sizing,
                pushbutton_content_margins: pb_content,
                pushbutton_fill: Rgb::from_hex(0xF3F3EF),
                pushbutton_border: Rgb::from_hex(0x003C74),
                pushbutton_hover_accent: Rgb::from_hex(0xFAC458),
                pushbutton_default_accent: Rgb::from_hex(0x89B4E5),
                header_sizing_margins: hdr_sizing,
                header_content_margins: hdr_content,
                header_fill: Rgb::from_hex(0xFAF8F3),
                header_hover_accent: Rgb::from_hex(0xFCC247),
                tab_sizing_margins: tab_sizing,
                tab_content_margins: tab_content,
                tab_fill: Rgb::from_hex(0xF8F8F6),
                tab_border: Rgb::from_hex(0x91A7B4),
                tab_hover_accent: Rgb::from_hex(0xFFC83C),
                scroll_thumb_sizing_margins: thumb_sizing,
                scroll_thumb_content_margins: thumb_content,
                scroll_thumb_fill: Rgb::from_hex(0xC6D5FD),
                scroll_thumb_hot: Rgb::from_hex(0xDCE6FF),
                scroll_arrow_sizing_margins: arrow_sizing,
                scroll_arrow_content_margins: arrow_content,
                scroll_arrow_fill: Rgb::from_hex(0xC8D6FB),
            },
            LunaColorScheme::OliveGreen => Self {
                pushbutton_sizing_margins: pb_sizing,
                pushbutton_content_margins: pb_content,
                pushbutton_fill: Rgb::from_hex(0xF6F6F0),
                pushbutton_border: Rgb::from_hex(0x376206),
                pushbutton_hover_accent: Rgb::from_hex(0xE89836),
                pushbutton_default_accent: Rgb::from_hex(0xB4C782),
                header_sizing_margins: hdr_sizing,
                header_content_margins: hdr_content,
                header_fill: Rgb::from_hex(0xFAF8F3),
                header_hover_accent: Rgb::from_hex(0xE89836),
                tab_sizing_margins: tab_sizing,
                tab_content_margins: tab_content,
                tab_fill: Rgb::from_hex(0xF8F8F2),
                tab_border: Rgb::from_hex(0xA4AC8A),
                tab_hover_accent: Rgb::from_hex(0xE89836),
                scroll_thumb_sizing_margins: thumb_sizing,
                scroll_thumb_content_margins: thumb_content,
                scroll_thumb_fill: Rgb::from_hex(0xD3DDB8),
                scroll_thumb_hot: Rgb::from_hex(0xE2EACD),
                scroll_arrow_sizing_margins: arrow_sizing,
                scroll_arrow_content_margins: arrow_content,
                scroll_arrow_fill: Rgb::from_hex(0xD5DFBC),
            },
            LunaColorScheme::Silver => Self {
                pushbutton_sizing_margins: pb_sizing,
                pushbutton_content_margins: pb_content,
                pushbutton_fill: Rgb::from_hex(0xF2F2F6),
                pushbutton_border: Rgb::from_hex(0x4E5066),
                pushbutton_hover_accent: Rgb::from_hex(0xFAC458),
                pushbutton_default_accent: Rgb::from_hex(0xB0B4CC),
                header_sizing_margins: hdr_sizing,
                header_content_margins: hdr_content,
                header_fill: Rgb::from_hex(0xF4F4F8),
                header_hover_accent: Rgb::from_hex(0xFAC458),
                tab_sizing_margins: tab_sizing,
                tab_content_margins: tab_content,
                tab_fill: Rgb::from_hex(0xF6F6FA),
                tab_border: Rgb::from_hex(0xA2A3B4),
                tab_hover_accent: Rgb::from_hex(0xFFC83C),
                scroll_thumb_sizing_margins: thumb_sizing,
                scroll_thumb_content_margins: thumb_content,
                scroll_thumb_fill: Rgb::from_hex(0xD2D3E0),
                scroll_thumb_hot: Rgb::from_hex(0xE4E5F0),
                scroll_arrow_sizing_margins: arrow_sizing,
                scroll_arrow_content_margins: arrow_content,
                scroll_arrow_fill: Rgb::from_hex(0xD6D7E4),
            },
        }
    }
}

/// Canonical `luna.msstyles` resource names for a given color scheme.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LunaResourceNames {
    pub ini_textfile: &'static str,
    pub frame_caption: &'static str,
    pub frame_left: &'static str,
    pub frame_right: &'static str,
    pub frame_bottom: &'static str,
    pub close_button: &'static str,
    pub caption_button: &'static str,
    pub taskbar_background: &'static str,
    pub start_button: &'static str,
    pub taskbar_tray: &'static str,
    pub taskband_button: &'static str,
    pub start_user_panel: &'static str,
    pub start_prog_list: &'static str,
    pub start_places_list: &'static str,
    pub start_logoff: &'static str,
    pub pushbutton: &'static str,
    pub header_item: &'static str,
    pub tab_item: &'static str,
    pub scroll_thumb_vert: &'static str,
    pub scroll_arrows: &'static str,
    pub normal_group_head: &'static str,
    pub normal_group_bg: &'static str,
    pub special_group_head: &'static str,
    pub special_group_bg: &'static str,
}

impl LunaResourceNames {
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        match scheme {
            LunaColorScheme::Blue => Self {
                ini_textfile: "NORMALBLUE_INI",
                frame_caption: "BLUE_FRAMECAPTION_BMP",
                frame_left: "BLUE_FRAMELEFT_BMP",
                frame_right: "BLUE_FRAMERIGHT_BMP",
                frame_bottom: "BLUE_FRAMEBOTTOM_BMP",
                close_button: "BLUE_CLOSEBUTTON_BMP",
                caption_button: "BLUE_CAPTIONBUTTON_BMP",
                taskbar_background: "BLUE_TASKBARBACKGROUND_BMP",
                start_button: "BLUE_STARTBUTTON_BMP",
                taskbar_tray: "BLUE_TASKBARTRAY_BMP",
                taskband_button: "BLUE_TASKBANDBUTTON_BMP",
                start_user_panel: "BLUE_STARTUSERPANEL_BMP",
                start_prog_list: "BLUE_STARTPANELMFUBACKGROUND_BMP",
                start_places_list: "BLUE_STARTPANELPLACESBACKGROUND_BMP",
                start_logoff: "BLUE_STARTPANELLOGOFFBACKGROUND_BMP",
                pushbutton: "BLUE_BUTTON_BMP",
                header_item: "BLUE_LISTVIEWHEADER_BMP",
                tab_item: "BLUE_TABITEM_BMP",
                scroll_thumb_vert: "BLUE_SCROLLTHUMBVERTICAL_BMP",
                scroll_arrows: "BLUE_SCROLLARROWS_BMP",
                normal_group_head: "BLUE_NORMALGROUPHEAD_BMP",
                normal_group_bg: "BLUE_NORMALGROUPBACKGROUND_BMP",
                special_group_head: "BLUE_SPECIALGROUPHEAD_BMP",
                special_group_bg: "BLUE_SPECIALGROUPBACKGROUND_BMP",
            },
            LunaColorScheme::OliveGreen => Self {
                ini_textfile: "HOMESTEAD_INI",
                frame_caption: "HOMESTEAD_FRAMECAPTION_BMP",
                frame_left: "HOMESTEAD_FRAMELEFT_BMP",
                frame_right: "HOMESTEAD_FRAMERIGHT_BMP",
                frame_bottom: "HOMESTEAD_FRAMEBOTTOM_BMP",
                close_button: "HOMESTEAD_CLOSEBUTTON_BMP",
                caption_button: "HOMESTEAD_CAPTIONBUTTON_BMP",
                taskbar_background: "HOMESTEAD_TASKBARBACKGROUND_BMP",
                start_button: "HOMESTEAD_STARTBUTTON_BMP",
                taskbar_tray: "HOMESTEAD_TASKBARTRAY_BMP",
                taskband_button: "HOMESTEAD_TASKBANDBUTTON_BMP",
                start_user_panel: "HOMESTEAD_STARTUSERPANEL_BMP",
                start_prog_list: "HOMESTEAD_STARTPANELMFUBACKGROUND_BMP",
                start_places_list: "HOMESTEAD_STARTPANELPLACESBACKGROUND_BMP",
                start_logoff: "HOMESTEAD_STARTPANELLOGOFFBACKGROUND_BMP",
                pushbutton: "HOMESTEAD_BUTTON_BMP",
                header_item: "HOMESTEAD_LISTVIEWHEADER_BMP",
                tab_item: "HOMESTEAD_TABITEM_BMP",
                scroll_thumb_vert: "HOMESTEAD_SCROLLTHUMBVERTICAL_BMP",
                scroll_arrows: "HOMESTEAD_SCROLLARROWS_BMP",
                normal_group_head: "HOMESTEAD_NORMALGROUPHEAD_BMP",
                normal_group_bg: "HOMESTEAD_NORMALGROUPBACKGROUND_BMP",
                special_group_head: "HOMESTEAD_SPECIALGROUPHEAD_BMP",
                special_group_bg: "HOMESTEAD_SPECIALGROUPBACKGROUND_BMP",
            },
            LunaColorScheme::Silver => Self {
                ini_textfile: "METALLIC_INI",
                frame_caption: "METALLIC_FRAMECAPTION_BMP",
                frame_left: "METALLIC_FRAMELEFT_BMP",
                frame_right: "METALLIC_FRAMERIGHT_BMP",
                frame_bottom: "METALLIC_FRAMEBOTTOM_BMP",
                close_button: "METALLIC_CLOSEBUTTON_BMP",
                caption_button: "METALLIC_CAPTIONBUTTON_BMP",
                taskbar_background: "METALLIC_TASKBARBACKGROUND_BMP",
                start_button: "METALLIC_STARTBUTTON_BMP",
                taskbar_tray: "METALLIC_TASKBARTRAY_BMP",
                taskband_button: "METALLIC_TASKBANDBUTTON_BMP",
                start_user_panel: "METALLIC_STARTUSERPANEL_BMP",
                start_prog_list: "METALLIC_STARTPANELMFUBACKGROUND_BMP",
                start_places_list: "METALLIC_STARTPANELPLACESBACKGROUND_BMP",
                start_logoff: "METALLIC_STARTPANELLOGOFFBACKGROUND_BMP",
                pushbutton: "METALLIC_BUTTON_BMP",
                header_item: "METALLIC_LISTVIEWHEADER_BMP",
                tab_item: "METALLIC_TABITEM_BMP",
                scroll_thumb_vert: "METALLIC_SCROLLTHUMBVERTICAL_BMP",
                scroll_arrows: "METALLIC_SCROLLARROWS_BMP",
                normal_group_head: "METALLIC_NORMALGROUPHEAD_BMP",
                normal_group_bg: "METALLIC_NORMALGROUPBACKGROUND_BMP",
                special_group_head: "METALLIC_SPECIALGROUPHEAD_BMP",
                special_group_bg: "METALLIC_SPECIALGROUPBACKGROUND_BMP",
            },
        }
    }
}

/// Complete Windows XP Luna theme specification for a color scheme and size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LunaThemeMetrics {
    pub scheme: LunaColorScheme,
    pub size: LunaSizeScheme,
    pub sys_colors: SysColors,
    pub sys_metrics: SysMetrics,
    pub window: WindowMetrics,
    pub taskbar: TaskbarMetrics,
    pub start_button: StartButtonMetrics,
    pub tray_notify: TrayNotifyMetrics,
    pub start_panel: StartPanelMetrics,
    pub explorer_bar: ExplorerBarMetrics,
    pub controls: ControlMetrics,
    pub resources: LunaResourceNames,
}

impl LunaThemeMetrics {
    /// Build metrics for the given color scheme at `LunaSizeScheme::NormalSize`.
    pub const fn for_scheme(scheme: LunaColorScheme) -> Self {
        Self::for_scheme_and_size(scheme, LunaSizeScheme::NormalSize)
    }

    /// Build metrics for the given color scheme and font size.
    pub const fn for_scheme_and_size(scheme: LunaColorScheme, size: LunaSizeScheme) -> Self {
        Self {
            scheme,
            size,
            sys_colors: SysColors::for_scheme(scheme),
            sys_metrics: SysMetrics::for_size(size),
            window: WindowMetrics::for_scheme(scheme),
            taskbar: TaskbarMetrics::for_scheme(scheme),
            start_button: StartButtonMetrics::for_scheme(scheme),
            tray_notify: TrayNotifyMetrics::for_scheme(scheme),
            start_panel: StartPanelMetrics::for_scheme(scheme),
            explorer_bar: ExplorerBarMetrics::for_scheme(scheme),
            controls: ControlMetrics::for_scheme(scheme),
            resources: LunaResourceNames::for_scheme(scheme),
        }
    }
}
