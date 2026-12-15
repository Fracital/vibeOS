#![forbid(unsafe_code)]

//! Exact Windows Start Button, Marlett 0x34 submenu triangle, and multi-era
//! Start Menu geometry across Classic (95/98/Me/NT4/2000), XP Luna, Win 7 Aero,
//! Win 10, and Win 11.
//!
//! PORT-REF: explorer.exe:tray.cpp:CTray::_CreateStartButton
//! PORT-REF: explorer.exe:startmnu.cpp:StartMenuHost_Create
//! PORT-REF: explorer.exe:desktop2/sfthost.cpp:SFTBarHost::_CreateMarlett
//! PORT-REF: explorer.exe:desktop2/moreprog.cpp:CMorePrograms::_CreateMarlett

use alloc::vec::Vec;

use super::banner::{ClassicEdition, CLASSIC_BEVEL_WIDTH, SIDEBAR_WIDTH};
use super::{Rect, Rgba};

/// Marlett.ttf character code for the right-pointing cascading submenu triangle ('4').
pub const MARLETT_SUBMENU_GLYPH_CODE: u8 = 0x34;

/// Exact width of the Marlett 0x34 submenu triangle in pixels.
pub const MARLETT_ARROW_WIDTH: i32 = 4;

/// Exact height of the Marlett 0x34 submenu triangle in pixels.
pub const MARLETT_ARROW_HEIGHT: i32 = 7;

/// Distance from a menu row's right edge to the left edge of the Marlett 0x34 arrow.
pub const MARLETT_ARROW_RIGHT_INSET: i32 = 10;

/// Exact 4x7 pixel bitmap for Marlett.ttf glyph 0x34 ('4').
/// Bit 3 (0b1000) is the leftmost column; bit 0 (0b0001) is the tip on the right.
pub const MARLETT_ARROW_0X34: [u8; 7] = [
    0b1000,
    0b1100,
    0b1110,
    0b1111,
    0b1110,
    0b1100,
    0b1000,
];

/// Classic Start Menu top-level row height (large 32x32 icon rows).
pub const CLASSIC_TOP_ROW_HEIGHT: i32 = 32;

/// Classic Start Menu cascading submenu row height (small 16x16 icon rows).
pub const CLASSIC_SUBMENU_ROW_HEIGHT: i32 = 20;

/// Classic Start Menu horizontal separator row height.
pub const CLASSIC_SEPARATOR_HEIGHT: i32 = 9;

/// Default Classic Start Menu total width including 3px bevels and 21px banner.
pub const CLASSIC_DEFAULT_MENU_WIDTH: i32 = 196;

/// Classic Start button exact dimensions (`54x22` on a `28px` taskbar, `y = tb_y + 3`).
pub const CLASSIC_TASKBAR_HEIGHT: i32 = 28;
pub const CLASSIC_START_BTN_X: i32 = 2;
pub const CLASSIC_START_BTN_TOP_OFFSET: i32 = 3;
pub const CLASSIC_START_BTN_WIDTH: i32 = 54;
pub const CLASSIC_START_BTN_HEIGHT: i32 = 22;
pub const CLASSIC_START_FLAG_SIZE: i32 = 16;

/// Windows XP Luna Start button and 2-column Start Menu dimensions.
pub const XP_LUNA_TASKBAR_HEIGHT: i32 = 30;
pub const XP_LUNA_START_BTN_WIDTH: i32 = 97;
pub const XP_LUNA_START_BTN_HEIGHT: i32 = 30;
pub const XP_LUNA_START_FLAG_SIZE: i32 = 18;
pub const XP_LUNA_MENU_WIDTH: i32 = 380;
pub const XP_LUNA_HEADER_HEIGHT: i32 = 54;
pub const XP_LUNA_FOOTER_HEIGHT: i32 = 36;
pub const XP_LUNA_AVATAR_SIZE: i32 = 48;

/// Windows 7 Aero Superbar Start Orb and 2-column Start Menu dimensions.
pub const WIN7_SUPERBAR_HEIGHT: i32 = 40;
pub const WIN7_START_ORB_WIDTH: i32 = 54;
pub const WIN7_START_ORB_HEIGHT: i32 = 40;
pub const WIN7_START_ORB_TOP_OVERHANG: i32 = 7;
pub const WIN7_AERO_MENU_WIDTH: i32 = 405;
pub const WIN7_AERO_LEFT_COL_WIDTH: i32 = 250;
pub const WIN7_AERO_RIGHT_COL_WIDTH: i32 = 143;
pub const WIN7_AERO_FRAME_PADDING: i32 = 6;
pub const WIN7_AERO_AVATAR_SIZE: i32 = 56;
pub const WIN7_AERO_AVATAR_TOP_OVERHANG: i32 = 16;

/// Windows 10 taskbar and Start Menu dimensions.
pub const WIN10_TASKBAR_HEIGHT: i32 = 40;
pub const WIN10_START_BTN_WIDTH: i32 = 48;
pub const WIN10_START_BTN_HEIGHT: i32 = 40;
pub const WIN10_START_LOGO_SIZE: i32 = 16;
pub const WIN10_MENU_WIDTH: i32 = 640;
pub const WIN10_MENU_HEIGHT: i32 = 520;

/// Windows 11 taskbar and floating centered Start Menu dimensions.
pub const WIN11_TASKBAR_HEIGHT: i32 = 48;
pub const WIN11_START_BTN_SIZE: i32 = 40;
pub const WIN11_START_LOGO_SIZE: i32 = 24;
pub const WIN11_MENU_WIDTH: i32 = 640;
pub const WIN11_MENU_HEIGHT: i32 = 720;
pub const WIN11_MENU_BOTTOM_GAP: i32 = 12;
pub const WIN11_MENU_CORNER_RADIUS: i32 = 8;

/// Canonical Windows Start Menu and chrome font family names.
pub const FONT_MS_SANS_SERIF: &str = "MS Sans Serif";
pub const FONT_TAHOMA: &str = "Tahoma";
pub const FONT_TREBUCHET_MS: &str = "Trebuchet MS";
pub const FONT_FRANKLIN_GOTHIC_MEDIUM: &str = "Franklin Gothic Medium";
pub const FONT_SEGOE_UI: &str = "Segoe UI";

/// Canonical 96-DPI font metrics for Windows Start Menu eras.
pub const CLASSIC_FONT_PT: u8 = 8;
pub const CLASSIC_FONT_PX: i32 = 11;
pub const TAHOMA_FONT_PT: u8 = 8;
pub const TAHOMA_FONT_PX: i32 = 11;
pub const SEGOE_UI_FONT_PT: u8 = 9;
pub const SEGOE_UI_FONT_PX: i32 = 12;

/// Authentic Windows XP Luna titlebar caption typography (Trebuchet MS Bold 10pt / 13px)
/// and Start button typography (Franklin Gothic Medium Bold Italic 14px).
pub const XP_LUNA_CAPTION_FONT_PT: u8 = 10;
pub const XP_LUNA_CAPTION_FONT_PX: i32 = 13;
pub const XP_LUNA_CAPTION_SHADOW: Rgba = Rgba::rgb(0x0A, 0x18, 0x83);
pub const XP_LUNA_START_BTN_FONT_PT: u8 = 11;
pub const XP_LUNA_START_BTN_FONT_PX: i32 = 14;
pub const XP_LUNA_START_BTN_SHADOW: Rgba = Rgba::rgb(0x1E, 0x4D, 0x1E);

/// Typography specification for a window titlebar caption or Start button label.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChromeLabelTypography {
    pub font_family: &'static str,
    pub font_size_pt: u8,
    pub font_size_px: i32,
    pub bold: bool,
    pub italic: bool,
    pub shadow_color: Option<Rgba>,
    pub shadow_offset_x: i32,
    pub shadow_offset_y: i32,
}

/// Exact typography and hover highlight padding for a Windows Start Menu era.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuTypography {
    pub font_family: &'static str,
    pub font_size_pt: u8,
    pub font_size_px: i32,
    pub ascent_px: i32,
    pub descent_px: i32,
    pub hover_pad_x: i32,
    pub hover_pad_y: i32,
}

impl StartMenuTypography {
    /// Windows 95 / 98 / Me / NT4 Classic: MS Sans Serif 8pt (11px), edge-to-edge highlight.
    pub const MS_SANS_SERIF_8PT: Self = Self {
        font_family: FONT_MS_SANS_SERIF,
        font_size_pt: CLASSIC_FONT_PT,
        font_size_px: CLASSIC_FONT_PX,
        ascent_px: 9,
        descent_px: 2,
        hover_pad_x: 0,
        hover_pad_y: 0,
    };

    /// Windows 2000 Classic: Tahoma 8pt (11px), edge-to-edge highlight.
    pub const TAHOMA_8PT_CLASSIC: Self = Self {
        font_family: FONT_TAHOMA,
        font_size_pt: TAHOMA_FONT_PT,
        font_size_px: TAHOMA_FONT_PX,
        ascent_px: 9,
        descent_px: 2,
        hover_pad_x: 0,
        hover_pad_y: 0,
    };

    /// Windows XP Luna: Tahoma 8pt (11px), 2x1px highlight inset.
    pub const TAHOMA_8PT_XP: Self = Self {
        font_family: FONT_TAHOMA,
        font_size_pt: TAHOMA_FONT_PT,
        font_size_px: TAHOMA_FONT_PX,
        ascent_px: 9,
        descent_px: 2,
        hover_pad_x: 2,
        hover_pad_y: 1,
    };

    /// Windows 7 Aero: Segoe UI 9pt (12px), 2x1px glass highlight inset.
    pub const SEGOE_UI_9PT_WIN7: Self = Self {
        font_family: FONT_SEGOE_UI,
        font_size_pt: SEGOE_UI_FONT_PT,
        font_size_px: SEGOE_UI_FONT_PX,
        ascent_px: 10,
        descent_px: 2,
        hover_pad_x: 2,
        hover_pad_y: 1,
    };

    /// Windows 8.1: Segoe UI 9pt (12px), 4x2px flat highlight inset.
    pub const SEGOE_UI_9PT_WIN81: Self = Self {
        font_family: FONT_SEGOE_UI,
        font_size_pt: SEGOE_UI_FONT_PT,
        font_size_px: SEGOE_UI_FONT_PX,
        ascent_px: 10,
        descent_px: 2,
        hover_pad_x: 4,
        hover_pad_y: 2,
    };

    /// Windows 10: Segoe UI 9pt (12px), 4x2px Fluent reveal highlight inset.
    pub const SEGOE_UI_9PT_WIN10: Self = Self {
        font_family: FONT_SEGOE_UI,
        font_size_pt: SEGOE_UI_FONT_PT,
        font_size_px: SEGOE_UI_FONT_PX,
        ascent_px: 10,
        descent_px: 2,
        hover_pad_x: 4,
        hover_pad_y: 2,
    };

    /// Windows 11: Segoe UI 9pt (12px), 6x2px rounded highlight inset.
    pub const SEGOE_UI_9PT_WIN11: Self = Self {
        font_family: FONT_SEGOE_UI,
        font_size_pt: SEGOE_UI_FONT_PT,
        font_size_px: SEGOE_UI_FONT_PX,
        ascent_px: 10,
        descent_px: 2,
        hover_pad_x: 6,
        hover_pad_y: 2,
    };

    /// Returns the top Y coordinate for vertically centered text inside a row.
    #[inline]
    pub const fn text_top_y(&self, container_y: i32, container_h: i32) -> i32 {
        vcenter_y(container_y, container_h, self.font_size_px)
    }

    /// Returns the crisp integer baseline Y coordinate for vertically centered text inside a row.
    #[inline]
    pub const fn text_baseline_y(&self, container_y: i32, container_h: i32) -> i32 {
        vcenter_baseline_y(container_y, container_h, self.font_size_px, self.ascent_px)
    }

    /// Computes the exact hover highlight rectangle inside `row_rect`.
    #[inline]
    pub const fn hover_rect(&self, row_rect: Rect) -> Rect {
        let px = if self.hover_pad_x * 2 < row_rect.w {
            self.hover_pad_x
        } else {
            0
        };
        let py = if self.hover_pad_y * 2 < row_rect.h {
            self.hover_pad_y
        } else {
            0
        };
        Rect::new(
            row_rect.x + px,
            row_rect.y + py,
            row_rect.w - px * 2,
            row_rect.h - py * 2,
        )
    }

    /// Conservative proportional pixel width estimate at 96 DPI to prevent label clipping.
    pub fn estimate_label_width_px(&self, label: &str) -> i32 {
        let mut width = 0i32;
        let is_segoe = self.font_size_px >= SEGOE_UI_FONT_PX;
        for ch in label.chars() {
            let adv = match ch {
                'i' | 'l' | 'I' | '!' | '.' | ',' | ':' | ';' | '\'' | '|' => 3,
                ' ' | 'j' | 't' | 'f' | 'r' | '(' | ')' | '-' => 4,
                'W' | 'M' | 'm' | 'w' | '@' | '%' => {
                    if is_segoe { 9 } else { 8 }
                }
                'A'..='Z' => {
                    if is_segoe { 7 } else { 6 }
                }
                _ => {
                    if is_segoe { 6 } else { 5 }
                }
            };
            width += adv;
        }
        width
    }
}

/// Windows shell era for Start button and Start Menu layout computation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartEra {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXpLuna,
    Win7Aero,
    Win10,
    Win11,
}

impl StartEra {
    /// Returns the Classic banner edition if this era uses the Classic Start Menu.
    pub const fn classic_edition(self) -> Option<ClassicEdition> {
        match self {
            StartEra::Win95 => Some(ClassicEdition::Win95),
            StartEra::Win98 => Some(ClassicEdition::Win98),
            StartEra::WinMe => Some(ClassicEdition::WinMe),
            StartEra::WinNt4 => Some(ClassicEdition::WinNt4),
            StartEra::Win2000 => Some(ClassicEdition::Win2000),
            StartEra::WinXpLuna
            | StartEra::Win7Aero
            | StartEra::Win10
            | StartEra::Win11 => None,
        }
    }

    /// Returns the default taskbar height in pixels for this era.
    pub const fn taskbar_height(self) -> i32 {
        match self {
            StartEra::Win95
            | StartEra::Win98
            | StartEra::WinMe
            | StartEra::WinNt4
            | StartEra::Win2000 => CLASSIC_TASKBAR_HEIGHT,
            StartEra::WinXpLuna => XP_LUNA_TASKBAR_HEIGHT,
            StartEra::Win7Aero => WIN7_SUPERBAR_HEIGHT,
            StartEra::Win10 => WIN10_TASKBAR_HEIGHT,
            StartEra::Win11 => WIN11_TASKBAR_HEIGHT,
        }
    }

    /// Returns the exact typography and hover highlight padding for this era.
    pub const fn typography(self) -> StartMenuTypography {
        match self {
            StartEra::Win95 | StartEra::Win98 | StartEra::WinMe | StartEra::WinNt4 => {
                StartMenuTypography::MS_SANS_SERIF_8PT
            }
            StartEra::Win2000 => StartMenuTypography::TAHOMA_8PT_CLASSIC,
            StartEra::WinXpLuna => StartMenuTypography::TAHOMA_8PT_XP,
            StartEra::Win7Aero => StartMenuTypography::SEGOE_UI_9PT_WIN7,
            StartEra::Win10 => StartMenuTypography::SEGOE_UI_9PT_WIN10,
            StartEra::Win11 => StartMenuTypography::SEGOE_UI_9PT_WIN11,
        }
    }

    /// Returns the canonical font family name for this era.
    pub const fn font_family(self) -> &'static str {
        self.typography().font_family
    }

    /// Returns the canonical font point size for this era (8pt Classic/XP, 9pt Win7+).
    pub const fn font_size_pt(self) -> u8 {
        self.typography().font_size_pt
    }

    /// Returns the canonical 96-DPI pixel height for this era (11px Classic/XP, 12px Win7+).
    pub const fn font_size_px(self) -> i32 {
        self.typography().font_size_px
    }

    /// Returns the authentic window titlebar caption typography for this era.
    ///
    /// Windows XP Luna uses Trebuchet MS Bold 10pt (13px) with a 1px `#0A1883` drop shadow
    /// rather than Tahoma.
    pub const fn titlebar_caption_typography(self) -> ChromeLabelTypography {
        match self {
            StartEra::Win95 | StartEra::Win98 | StartEra::WinMe | StartEra::WinNt4 => {
                ChromeLabelTypography {
                    font_family: FONT_MS_SANS_SERIF,
                    font_size_pt: CLASSIC_FONT_PT,
                    font_size_px: CLASSIC_FONT_PX,
                    bold: true,
                    italic: false,
                    shadow_color: None,
                    shadow_offset_x: 0,
                    shadow_offset_y: 0,
                }
            }
            StartEra::Win2000 => ChromeLabelTypography {
                font_family: FONT_TAHOMA,
                font_size_pt: TAHOMA_FONT_PT,
                font_size_px: TAHOMA_FONT_PX,
                bold: true,
                italic: false,
                shadow_color: None,
                shadow_offset_x: 0,
                shadow_offset_y: 0,
            },
            StartEra::WinXpLuna => ChromeLabelTypography {
                font_family: FONT_TREBUCHET_MS,
                font_size_pt: XP_LUNA_CAPTION_FONT_PT,
                font_size_px: XP_LUNA_CAPTION_FONT_PX,
                bold: true,
                italic: false,
                shadow_color: Some(XP_LUNA_CAPTION_SHADOW),
                shadow_offset_x: 1,
                shadow_offset_y: 1,
            },
            StartEra::Win7Aero | StartEra::Win10 | StartEra::Win11 => ChromeLabelTypography {
                font_family: FONT_SEGOE_UI,
                font_size_pt: SEGOE_UI_FONT_PT,
                font_size_px: SEGOE_UI_FONT_PX,
                bold: false,
                italic: false,
                shadow_color: None,
                shadow_offset_x: 0,
                shadow_offset_y: 0,
            },
        }
    }

    /// Returns the authentic Start button label typography for eras that display a text label.
    ///
    /// Windows XP Luna uses Franklin Gothic Medium Bold Italic (14px) with a 1px `#1E4D1E`
    /// dark-green drop shadow.
    pub const fn start_button_typography(self) -> Option<ChromeLabelTypography> {
        match self {
            StartEra::Win95 | StartEra::Win98 | StartEra::WinMe | StartEra::WinNt4 => {
                Some(ChromeLabelTypography {
                    font_family: FONT_MS_SANS_SERIF,
                    font_size_pt: CLASSIC_FONT_PT,
                    font_size_px: CLASSIC_FONT_PX,
                    bold: true,
                    italic: false,
                    shadow_color: None,
                    shadow_offset_x: 0,
                    shadow_offset_y: 0,
                })
            }
            StartEra::Win2000 => Some(ChromeLabelTypography {
                font_family: FONT_TAHOMA,
                font_size_pt: TAHOMA_FONT_PT,
                font_size_px: TAHOMA_FONT_PX,
                bold: true,
                italic: false,
                shadow_color: None,
                shadow_offset_x: 0,
                shadow_offset_y: 0,
            }),
            StartEra::WinXpLuna => Some(ChromeLabelTypography {
                font_family: FONT_FRANKLIN_GOTHIC_MEDIUM,
                font_size_pt: XP_LUNA_START_BTN_FONT_PT,
                font_size_px: XP_LUNA_START_BTN_FONT_PX,
                bold: true,
                italic: true,
                shadow_color: Some(XP_LUNA_START_BTN_SHADOW),
                shadow_offset_x: 1,
                shadow_offset_y: 1,
            }),
            StartEra::Win7Aero | StartEra::Win10 | StartEra::Win11 => None,
        }
    }
}

/// Exact Win32 `DT_VCENTER` integer vertical centering formula.
#[inline]
pub const fn vcenter_y(container_y: i32, container_h: i32, content_h: i32) -> i32 {
    container_y + (container_h - content_h) / 2
}

/// Exact integer text baseline Y coordinate for vertically centered text inside a container.
#[inline]
pub const fn vcenter_baseline_y(
    container_y: i32,
    container_h: i32,
    font_px: i32,
    ascent_px: i32,
) -> i32 {
    vcenter_y(container_y, container_h, font_px) + ascent_px
}

/// Computes the exact hover highlight rectangle for a Start Menu row in `era`.
#[inline]
pub const fn row_hover_rect(row_rect: Rect, era: StartEra) -> Rect {
    era.typography().hover_rect(row_rect)
}

/// Computes the exact vertically centered text baseline Y coordinate for a Start Menu row in `era`.
#[inline]
pub const fn row_text_baseline_y(row_rect: Rect, era: StartEra) -> i32 {
    era.typography().text_baseline_y(row_rect.y, row_rect.h)
}

#[inline]
const fn rect_contains(rect: Rect, x: i32, y: i32) -> bool {
    rect.w > 0 && rect.h > 0 && x >= rect.x && x < rect.right() && y >= rect.y && y < rect.bottom()
}

/// Returns the active pixel width of row `row_idx` (0..7) in `MARLETT_ARROW_0X34`.
#[inline]
pub const fn marlett_arrow_row_width(row_idx: usize) -> u32 {
    if row_idx >= MARLETT_ARROW_0X34.len() {
        return 0;
    }
    MARLETT_ARROW_0X34[row_idx].count_ones()
}

/// Computes the exact 4x7 destination rectangle for a Marlett 0x34 submenu triangle inside `row`.
#[inline]
pub const fn marlett_submenu_arrow_rect(row: Rect) -> Rect {
    Rect::new(
        row.right() - MARLETT_ARROW_RIGHT_INSET,
        vcenter_y(row.y, row.h, MARLETT_ARROW_HEIGHT),
        MARLETT_ARROW_WIDTH,
        MARLETT_ARROW_HEIGHT,
    )
}

/// Blits the exact 4x7 `Marlett.ttf` `0x34` submenu triangle into an RGBA8 framebuffer.
pub fn render_marlett_arrow_0x34_rgba32(
    buf: &mut [u8],
    stride_px: u32,
    buf_h: u32,
    row: Rect,
    color: Rgba,
) -> Rect {
    let arrow_rect = marlett_submenu_arrow_rect(row);
    for (dy, &bits) in MARLETT_ARROW_0X34.iter().enumerate() {
        let py = arrow_rect.y + dy as i32;
        if py < 0 || py >= buf_h as i32 {
            continue;
        }
        for dx in 0..MARLETT_ARROW_WIDTH {
            let mask = 1u8 << (3 - dx);
            if (bits & mask) == 0 {
                continue;
            }
            let px = arrow_rect.x + dx;
            if px < 0 || px >= stride_px as i32 {
                continue;
            }
            let idx = ((py as usize) * (stride_px as usize) + (px as usize)) * 4;
            if idx + 4 <= buf.len() {
                buf[idx] = color.r;
                buf[idx + 1] = color.g;
                buf[idx + 2] = color.b;
                buf[idx + 3] = color.a;
            }
        }
    }
    arrow_rect
}

/// Exact Start button layout including icon and `DT_VCENTER` text placement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartButtonLayout {
    pub era: StartEra,
    pub button_rect: Rect,
    pub icon_rect: Rect,
    pub text_rect: Option<Rect>,
    pub label: &'static str,
    pub bold: bool,
    pub italic: bool,
    pub top_overhang_px: i32,
}

impl StartButtonLayout {
    /// Returns true if `(x, y)` hits the Start button (including the Win 7 orb overhang).
    #[inline]
    pub const fn hit_test(&self, x: i32, y: i32) -> bool {
        rect_contains(self.button_rect, x, y)
            || (self.top_overhang_px > 0 && rect_contains(self.icon_rect, x, y))
    }

    /// Returns the vertically centered baseline Y coordinate of the Start button label, if any.
    #[inline]
    pub const fn text_baseline_y(&self) -> Option<i32> {
        match self.text_rect {
            Some(tr) => {
                let typo = self.era.typography();
                let ascent = if tr.h > 2 { tr.h - typo.descent_px } else { tr.h };
                Some(tr.y + ascent)
            }
            None => None,
        }
    }
}

/// Computes the exact Start button geometry for `era` on a taskbar starting at `tb_y`.
///
/// `text_h` is the pixel height of the Start button label font (for example `11` px
/// in Classic MS Sans Serif / Tahoma, or `14` px in XP Luna Franklin Gothic Medium).
/// Passing `<= 0` falls back to the era's canonical font height.
pub fn compute_start_button_layout(
    era: StartEra,
    tb_y: i32,
    viewport_w: i32,
    text_h: i32,
) -> StartButtonLayout {
    let effective_text_h = if text_h > 0 {
        text_h
    } else if era == StartEra::WinXpLuna {
        XP_LUNA_START_BTN_FONT_PX
    } else {
        era.font_size_px()
    };
    match era {
        StartEra::Win95
        | StartEra::Win98
        | StartEra::WinMe
        | StartEra::WinNt4
        | StartEra::Win2000 => {
            let btn_x = CLASSIC_START_BTN_X;
            let btn_y = tb_y + CLASSIC_START_BTN_TOP_OFFSET;
            let button_rect = Rect::new(
                btn_x,
                btn_y,
                CLASSIC_START_BTN_WIDTH,
                CLASSIC_START_BTN_HEIGHT,
            );
            let icon_rect = Rect::new(
                btn_x + 4,
                btn_y + 3,
                CLASSIC_START_FLAG_SIZE,
                CLASSIC_START_FLAG_SIZE,
            );
            let text_x = icon_rect.right() + 3;
            let text_w = (button_rect.right() - 4 - text_x).max(0);
            let text_y = vcenter_y(button_rect.y, button_rect.h, effective_text_h);
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: Some(Rect::new(text_x, text_y, text_w, effective_text_h)),
                label: "Start",
                bold: true,
                italic: false,
                top_overhang_px: 0,
            }
        }
        StartEra::WinXpLuna => {
            let button_rect = Rect::new(
                0,
                tb_y,
                XP_LUNA_START_BTN_WIDTH,
                XP_LUNA_START_BTN_HEIGHT,
            );
            let icon_rect = Rect::new(
                10,
                vcenter_y(button_rect.y, button_rect.h, XP_LUNA_START_FLAG_SIZE),
                XP_LUNA_START_FLAG_SIZE,
                XP_LUNA_START_FLAG_SIZE,
            );
            let text_x = icon_rect.right() + 5;
            let text_w = (button_rect.right() - 10 - text_x).max(0);
            let text_y = vcenter_y(button_rect.y, button_rect.h, effective_text_h);
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: Some(Rect::new(text_x, text_y, text_w, effective_text_h)),
                label: "start",
                bold: true,
                italic: true,
                top_overhang_px: 0,
            }
        }
        StartEra::Win7Aero => {
            let button_rect = Rect::new(
                0,
                tb_y,
                WIN7_START_ORB_WIDTH,
                WIN7_START_ORB_HEIGHT,
            );
            let orb_visual_h = WIN7_START_ORB_HEIGHT + WIN7_START_ORB_TOP_OVERHANG;
            let icon_rect = Rect::new(
                0,
                tb_y - WIN7_START_ORB_TOP_OVERHANG,
                WIN7_START_ORB_WIDTH,
                orb_visual_h,
            );
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: None,
                label: "",
                bold: false,
                italic: false,
                top_overhang_px: WIN7_START_ORB_TOP_OVERHANG,
            }
        }
        StartEra::Win10 => {
            let button_rect = Rect::new(
                0,
                tb_y,
                WIN10_START_BTN_WIDTH,
                WIN10_START_BTN_HEIGHT,
            );
            let icon_rect = Rect::new(
                (WIN10_START_BTN_WIDTH - WIN10_START_LOGO_SIZE) / 2,
                vcenter_y(button_rect.y, button_rect.h, WIN10_START_LOGO_SIZE),
                WIN10_START_LOGO_SIZE,
                WIN10_START_LOGO_SIZE,
            );
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: None,
                label: "",
                bold: false,
                italic: false,
                top_overhang_px: 0,
            }
        }
        StartEra::Win11 => {
            let btn_x = (viewport_w - WIN11_START_BTN_SIZE) / 2;
            let btn_y = vcenter_y(tb_y, WIN11_TASKBAR_HEIGHT, WIN11_START_BTN_SIZE);
            let button_rect = Rect::new(btn_x, btn_y, WIN11_START_BTN_SIZE, WIN11_START_BTN_SIZE);
            let icon_rect = Rect::new(
                btn_x + (WIN11_START_BTN_SIZE - WIN11_START_LOGO_SIZE) / 2,
                vcenter_y(button_rect.y, button_rect.h, WIN11_START_LOGO_SIZE),
                WIN11_START_LOGO_SIZE,
                WIN11_START_LOGO_SIZE,
            );
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: None,
                label: "",
                bold: false,
                italic: false,
                top_overhang_px: 0,
            }
        }
    }
}

/// Input descriptor for one row in a Start Menu or Classic cascading submenu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuItemSpec {
    pub label: &'static str,
    pub is_separator: bool,
    pub has_submenu: bool,
}

impl StartMenuItemSpec {
    pub const fn item(label: &'static str, has_submenu: bool) -> Self {
        Self {
            label,
            is_separator: false,
            has_submenu,
        }
    }

    pub const fn separator() -> Self {
        Self {
            label: "",
            is_separator: true,
            has_submenu: false,
        }
    }
}

/// Computed geometry for a single Start Menu or submenu row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuRowLayout {
    pub index: usize,
    pub rect: Rect,
    pub icon_rect: Rect,
    pub text_rect: Rect,
    pub submenu_arrow: Option<Rect>,
    pub is_separator: bool,
    pub is_submenu_row: bool,
}

/// Complete Start Menu geometry across Classic, XP Luna, Win 7 Aero, Win 10, and Win 11.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuLayout {
    pub era: StartEra,
    pub menu_rect: Rect,
    pub bevel_width: i32,
    pub corner_radius_px: i32,
    pub banner_rect: Option<Rect>,
    pub header_rect: Option<Rect>,
    pub footer_rect: Option<Rect>,
    pub left_column_rect: Rect,
    pub right_column_rect: Option<Rect>,
    pub avatar_rect: Option<Rect>,
    pub avatar_overhang_px: i32,
    pub search_box_rect: Option<Rect>,
    pub shutdown_split_button_rect: Option<Rect>,
    pub shutdown_split_arrow_rect: Option<Rect>,
    pub rows: Vec<StartMenuRowLayout>,
}

/// Default Classic top-level Start Menu item list (Programs .. Shut Down...).
pub const CLASSIC_DEFAULT_ITEMS: [StartMenuItemSpec; 8] = [
    StartMenuItemSpec::item("Programs", true),
    StartMenuItemSpec::item("Documents", true),
    StartMenuItemSpec::item("Settings", true),
    StartMenuItemSpec::item("Find", true),
    StartMenuItemSpec::item("Help", false),
    StartMenuItemSpec::item("Run...", false),
    StartMenuItemSpec::separator(),
    StartMenuItemSpec::item("Shut Down...", false),
];

/// Computes the exact Classic Start Menu layout (with 21px left banner, 3px bevels, 32px rows,
/// and 4x7 Marlett 0x34 submenu triangles).
pub fn compute_classic_start_menu_layout(
    edition: ClassicEdition,
    tb_y: i32,
    items: &[StartMenuItemSpec],
    menu_width: i32,
) -> StartMenuLayout {
    let era = match edition {
        ClassicEdition::Win95 => StartEra::Win95,
        ClassicEdition::Win98 => StartEra::Win98,
        ClassicEdition::WinMe => StartEra::WinMe,
        ClassicEdition::WinNt4 => StartEra::WinNt4,
        ClassicEdition::Win2000 => StartEra::Win2000,
    };

    let typo = era.typography();
    let content_h: i32 = items
        .iter()
        .map(|it| {
            if it.is_separator {
                CLASSIC_SEPARATOR_HEIGHT
            } else {
                CLASSIC_TOP_ROW_HEIGHT
            }
        })
        .sum();
    let min_col_w = items
        .iter()
        .filter(|it| !it.is_separator)
        .map(|it| {
            let right_pad = if it.has_submenu {
                MARLETT_ARROW_RIGHT_INSET + 4
            } else {
                6
            };
            6 + 24 + 6 + typo.estimate_label_width_px(it.label) + right_pad
        })
        .max()
        .unwrap_or(0)
        .max(120);
    let total_h = content_h + CLASSIC_BEVEL_WIDTH * 2;
    let total_w = menu_width.max(CLASSIC_BEVEL_WIDTH * 2 + SIDEBAR_WIDTH as i32 + min_col_w);
    let menu_x = 0;
    let menu_y = (tb_y - total_h).max(0);
    let menu_rect = Rect::new(menu_x, menu_y, total_w, total_h);

    let banner_rect = Rect::new(
        menu_x + CLASSIC_BEVEL_WIDTH,
        menu_y + CLASSIC_BEVEL_WIDTH,
        SIDEBAR_WIDTH as i32,
        content_h,
    );

    let left_col_x = banner_rect.right();
    let left_col_w = total_w - CLASSIC_BEVEL_WIDTH * 2 - SIDEBAR_WIDTH as i32;
    let left_column_rect = Rect::new(left_col_x, menu_y + CLASSIC_BEVEL_WIDTH, left_col_w, content_h);

    let mut rows = Vec::with_capacity(items.len());
    let mut cy = left_column_rect.y;
    for (index, item) in items.iter().enumerate() {
        let row_h = if item.is_separator {
            CLASSIC_SEPARATOR_HEIGHT
        } else {
            CLASSIC_TOP_ROW_HEIGHT
        };
        let row_rect = Rect::new(left_col_x, cy, left_col_w, row_h);
        let icon_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(row_rect.x + 6, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
        };
        let submenu_arrow = if !item.is_separator && item.has_submenu {
            Some(marlett_submenu_arrow_rect(row_rect))
        } else {
            None
        };
        let text_x = icon_rect.right() + 6;
        let text_right = submenu_arrow
            .map(|a| a.x - 4)
            .unwrap_or(row_rect.right() - 6);
        let text_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(
                text_x,
                typo.text_top_y(row_rect.y, row_rect.h),
                (text_right - text_x).max(0),
                typo.font_size_px,
            )
        };
        rows.push(StartMenuRowLayout {
            index,
            rect: row_rect,
            icon_rect,
            text_rect,
            submenu_arrow,
            is_separator: item.is_separator,
            is_submenu_row: false,
        });
        cy += row_h;
    }

    StartMenuLayout {
        era,
        menu_rect,
        bevel_width: CLASSIC_BEVEL_WIDTH,
        corner_radius_px: 0,
        banner_rect: Some(banner_rect),
        header_rect: None,
        footer_rect: None,
        left_column_rect,
        right_column_rect: None,
        avatar_rect: None,
        avatar_overhang_px: 0,
        search_box_rect: None,
        shutdown_split_button_rect: None,
        shutdown_split_arrow_rect: None,
        rows,
    }
}

/// Computes a Classic cascading submenu popup anchored beside `parent_row` (20px rows, no banner,
/// exact 4x7 Marlett 0x34 arrows on nested submenus).
pub fn compute_classic_submenu_layout(
    edition: ClassicEdition,
    parent_row: Rect,
    items: &[StartMenuItemSpec],
    submenu_width: i32,
) -> StartMenuLayout {
    let era = match edition {
        ClassicEdition::Win95 => StartEra::Win95,
        ClassicEdition::Win98 => StartEra::Win98,
        ClassicEdition::WinMe => StartEra::WinMe,
        ClassicEdition::WinNt4 => StartEra::WinNt4,
        ClassicEdition::Win2000 => StartEra::Win2000,
    };

    let typo = era.typography();
    let content_h: i32 = items
        .iter()
        .map(|it| {
            if it.is_separator {
                CLASSIC_SEPARATOR_HEIGHT
            } else {
                CLASSIC_SUBMENU_ROW_HEIGHT
            }
        })
        .sum();
    let min_inner_w = items
        .iter()
        .filter(|it| !it.is_separator)
        .map(|it| {
            let right_pad = if it.has_submenu {
                MARLETT_ARROW_RIGHT_INSET + 4
            } else {
                6
            };
            4 + 16 + 5 + typo.estimate_label_width_px(it.label) + right_pad
        })
        .max()
        .unwrap_or(0)
        .max(120 - CLASSIC_BEVEL_WIDTH * 2);
    let total_h = content_h + CLASSIC_BEVEL_WIDTH * 2;
    let total_w = submenu_width.max(CLASSIC_BEVEL_WIDTH * 2 + min_inner_w);
    let menu_x = parent_row.right() - CLASSIC_BEVEL_WIDTH;
    let menu_y = (parent_row.y - CLASSIC_BEVEL_WIDTH).max(0);
    let menu_rect = Rect::new(menu_x, menu_y, total_w, total_h);

    let inner_x = menu_x + CLASSIC_BEVEL_WIDTH;
    let inner_w = total_w - CLASSIC_BEVEL_WIDTH * 2;
    let left_column_rect = Rect::new(inner_x, menu_y + CLASSIC_BEVEL_WIDTH, inner_w, content_h);

    let mut rows = Vec::with_capacity(items.len());
    let mut cy = left_column_rect.y;
    for (index, item) in items.iter().enumerate() {
        let row_h = if item.is_separator {
            CLASSIC_SEPARATOR_HEIGHT
        } else {
            CLASSIC_SUBMENU_ROW_HEIGHT
        };
        let row_rect = Rect::new(inner_x, cy, inner_w, row_h);
        let icon_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 16), 16, 16)
        };
        let submenu_arrow = if !item.is_separator && item.has_submenu {
            Some(marlett_submenu_arrow_rect(row_rect))
        } else {
            None
        };
        let text_x = icon_rect.right() + 5;
        let text_right = submenu_arrow
            .map(|a| a.x - 4)
            .unwrap_or(row_rect.right() - 6);
        let text_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(
                text_x,
                typo.text_top_y(row_rect.y, row_rect.h),
                (text_right - text_x).max(0),
                typo.font_size_px,
            )
        };
        rows.push(StartMenuRowLayout {
            index,
            rect: row_rect,
            icon_rect,
            text_rect,
            submenu_arrow,
            is_separator: item.is_separator,
            is_submenu_row: true,
        });
        cy += row_h;
    }

    StartMenuLayout {
        era,
        menu_rect,
        bevel_width: CLASSIC_BEVEL_WIDTH,
        corner_radius_px: 0,
        banner_rect: None,
        header_rect: None,
        footer_rect: None,
        left_column_rect,
        right_column_rect: None,
        avatar_rect: None,
        avatar_overhang_px: 0,
        search_box_rect: None,
        shutdown_split_button_rect: None,
        shutdown_split_arrow_rect: None,
        rows,
    }
}

/// Computes the exact Start Menu geometry for any Windows era (`Win95` through `Win11`).
pub fn compute_start_menu_layout(
    era: StartEra,
    viewport_w: i32,
    tb_y: i32,
    items: &[StartMenuItemSpec],
) -> StartMenuLayout {
    if let Some(edition) = era.classic_edition() {
        return compute_classic_start_menu_layout(edition, tb_y, items, CLASSIC_DEFAULT_MENU_WIDTH);
    }

    match era {
        StartEra::WinXpLuna => {
            let body_h = 372;
            let total_h = XP_LUNA_HEADER_HEIGHT + body_h + XP_LUNA_FOOTER_HEIGHT;
            let menu_y = (tb_y - total_h).max(0);
            let menu_rect = Rect::new(0, menu_y, XP_LUNA_MENU_WIDTH, total_h);
            let header_rect = Rect::new(0, menu_y, XP_LUNA_MENU_WIDTH, XP_LUNA_HEADER_HEIGHT);
            let avatar_rect = Rect::new(
                8,
                vcenter_y(header_rect.y, header_rect.h, XP_LUNA_AVATAR_SIZE),
                XP_LUNA_AVATAR_SIZE,
                XP_LUNA_AVATAR_SIZE,
            );
            let left_col_w = XP_LUNA_MENU_WIDTH / 2;
            let right_col_w = XP_LUNA_MENU_WIDTH - left_col_w;
            let left_column_rect = Rect::new(0, header_rect.bottom(), left_col_w, body_h);
            let right_column_rect = Rect::new(left_col_w, header_rect.bottom(), right_col_w, body_h);
            let footer_rect = Rect::new(
                0,
                left_column_rect.bottom(),
                XP_LUNA_MENU_WIDTH,
                XP_LUNA_FOOTER_HEIGHT,
            );

            let typo = era.typography();
            let mut rows = Vec::with_capacity(items.len());
            let mut cy = left_column_rect.y + 6;
            for (index, item) in items.iter().enumerate() {
                let row_h = if item.is_separator { 7 } else { 32 };
                let row_rect = Rect::new(left_column_rect.x + 4, cy, left_column_rect.w - 8, row_h);
                let icon_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
                };
                let submenu_arrow = if !item.is_separator && item.has_submenu {
                    Some(marlett_submenu_arrow_rect(row_rect))
                } else {
                    None
                };
                let text_x = icon_rect.right() + 6;
                let text_right = submenu_arrow
                    .map(|a| a.x - 4)
                    .unwrap_or(row_rect.right() - 6);
                let text_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(
                        text_x,
                        typo.text_top_y(row_rect.y, row_rect.h),
                        (text_right - text_x).max(0),
                        typo.font_size_px,
                    )
                };
                rows.push(StartMenuRowLayout {
                    index,
                    rect: row_rect,
                    icon_rect,
                    text_rect,
                    submenu_arrow,
                    is_separator: item.is_separator,
                    is_submenu_row: false,
                });
                cy += row_h;
            }

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: 2,
                corner_radius_px: 6,
                banner_rect: None,
                header_rect: Some(header_rect),
                footer_rect: Some(footer_rect),
                left_column_rect,
                right_column_rect: Some(right_column_rect),
                avatar_rect: Some(avatar_rect),
                avatar_overhang_px: 0,
                search_box_rect: None,
                shutdown_split_button_rect: None,
                shutdown_split_arrow_rect: None,
                rows,
            }
        }
        StartEra::Win7Aero => {
            let typo = era.typography();
            let total_h = 468;
            let menu_y = (tb_y - total_h).max(WIN7_AERO_AVATAR_TOP_OVERHANG);
            let menu_rect = Rect::new(0, menu_y, WIN7_AERO_MENU_WIDTH, total_h);
            let inner_top = menu_y + WIN7_AERO_FRAME_PADDING;
            let footer_h = 38;
            let body_h = total_h - WIN7_AERO_FRAME_PADDING * 2 - footer_h;

            let left_column_rect = Rect::new(
                WIN7_AERO_FRAME_PADDING,
                inner_top,
                WIN7_AERO_LEFT_COL_WIDTH,
                body_h,
            );
            let right_column_rect = Rect::new(
                left_column_rect.right(),
                inner_top,
                WIN7_AERO_RIGHT_COL_WIDTH,
                body_h,
            );

            // Top-right 56x56 user avatar overlaps the Start Menu top edge by 16px.
            let avatar_x = right_column_rect.x
                + (right_column_rect.w - WIN7_AERO_AVATAR_SIZE) / 2;
            let avatar_rect = Rect::new(
                avatar_x,
                menu_y - WIN7_AERO_AVATAR_TOP_OVERHANG,
                WIN7_AERO_AVATAR_SIZE,
                WIN7_AERO_AVATAR_SIZE,
            );

            let footer_rect = Rect::new(
                WIN7_AERO_FRAME_PADDING,
                left_column_rect.bottom(),
                WIN7_AERO_LEFT_COL_WIDTH + WIN7_AERO_RIGHT_COL_WIDTH,
                footer_h,
            );
            let search_box_rect = Rect::new(
                left_column_rect.x + 6,
                vcenter_y(footer_rect.y, footer_rect.h, 24),
                left_column_rect.w - 12,
                24,
            );
            let shutdown_split_button_rect = Rect::new(
                right_column_rect.x + 10,
                vcenter_y(footer_rect.y, footer_rect.h, 24),
                right_column_rect.w - 20,
                24,
            );
            let shutdown_split_arrow_rect = marlett_submenu_arrow_rect(shutdown_split_button_rect);

            let mut rows = Vec::with_capacity(items.len());
            let mut cy = left_column_rect.y + 6;
            for (index, item) in items.iter().enumerate() {
                let row_h = if item.is_separator { 7 } else { 32 };
                let row_rect = Rect::new(left_column_rect.x + 4, cy, left_column_rect.w - 8, row_h);
                let icon_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
                };
                let submenu_arrow = if !item.is_separator && item.has_submenu {
                    Some(marlett_submenu_arrow_rect(row_rect))
                } else {
                    None
                };
                let text_x = icon_rect.right() + 6;
                let text_right = submenu_arrow
                    .map(|a| a.x - 4)
                    .unwrap_or(row_rect.right() - 6);
                let text_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(
                        text_x,
                        typo.text_top_y(row_rect.y, row_rect.h),
                        (text_right - text_x).max(0),
                        typo.font_size_px,
                    )
                };
                rows.push(StartMenuRowLayout {
                    index,
                    rect: row_rect,
                    icon_rect,
                    text_rect,
                    submenu_arrow,
                    is_separator: item.is_separator,
                    is_submenu_row: false,
                });
                cy += row_h;
            }

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: WIN7_AERO_FRAME_PADDING,
                corner_radius_px: 6,
                banner_rect: None,
                header_rect: None,
                footer_rect: Some(footer_rect),
                left_column_rect,
                right_column_rect: Some(right_column_rect),
                avatar_rect: Some(avatar_rect),
                avatar_overhang_px: WIN7_AERO_AVATAR_TOP_OVERHANG,
                search_box_rect: Some(search_box_rect),
                shutdown_split_button_rect: Some(shutdown_split_button_rect),
                shutdown_split_arrow_rect: Some(shutdown_split_arrow_rect),
                rows,
            }
        }
        StartEra::Win10 => {
            let typo = era.typography();
            let total_h = WIN10_MENU_HEIGHT.min(tb_y);
            let menu_y = (tb_y - total_h).max(0);
            let menu_rect = Rect::new(0, menu_y, WIN10_MENU_WIDTH, total_h);
            let rail_w = 48;
            let app_list_w = 256;
            let tiles_w = WIN10_MENU_WIDTH - rail_w - app_list_w;
            let left_column_rect = Rect::new(rail_w, menu_y, app_list_w, total_h);
            let right_column_rect = Rect::new(rail_w + app_list_w, menu_y, tiles_w, total_h);

            let mut rows = Vec::with_capacity(items.len());
            let mut cy = menu_y + 12;
            for (index, item) in items.iter().enumerate() {
                let row_h = if item.is_separator { 8 } else { 36 };
                let row_rect = Rect::new(left_column_rect.x + 8, cy, left_column_rect.w - 16, row_h);
                let icon_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
                };
                let submenu_arrow = if !item.is_separator && item.has_submenu {
                    Some(marlett_submenu_arrow_rect(row_rect))
                } else {
                    None
                };
                let text_x = icon_rect.right() + 10;
                let text_right = submenu_arrow
                    .map(|a| a.x - 4)
                    .unwrap_or(row_rect.right() - 8);
                let text_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(
                        text_x,
                        typo.text_top_y(row_rect.y, row_rect.h),
                        (text_right - text_x).max(0),
                        typo.font_size_px,
                    )
                };
                rows.push(StartMenuRowLayout {
                    index,
                    rect: row_rect,
                    icon_rect,
                    text_rect,
                    submenu_arrow,
                    is_separator: item.is_separator,
                    is_submenu_row: false,
                });
                cy += row_h;
            }

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: 1,
                corner_radius_px: 0,
                banner_rect: None,
                header_rect: None,
                footer_rect: None,
                left_column_rect,
                right_column_rect: Some(right_column_rect),
                avatar_rect: None,
                avatar_overhang_px: 0,
                search_box_rect: None,
                shutdown_split_button_rect: None,
                shutdown_split_arrow_rect: None,
                rows,
            }
        }
        StartEra::Win11 => {
            let typo = era.typography();
            let max_h = (tb_y - WIN11_MENU_BOTTOM_GAP).max(320);
            let total_h = WIN11_MENU_HEIGHT.min(max_h);
            let menu_w = WIN11_MENU_WIDTH.min(viewport_w.max(320));
            let menu_x = ((viewport_w - menu_w) / 2).max(0);
            let menu_y = (tb_y - WIN11_MENU_BOTTOM_GAP - total_h).max(0);
            let menu_rect = Rect::new(menu_x, menu_y, menu_w, total_h);

            let header_rect = Rect::new(menu_x + 32, menu_y + 24, menu_w - 64, 36);
            let footer_h = 64;
            let footer_rect = Rect::new(menu_x, menu_rect.bottom() - footer_h, menu_w, footer_h);
            let body_y = header_rect.bottom() + 16;
            let body_h = (footer_rect.y - body_y - 16).max(0);
            let left_column_rect = Rect::new(menu_x + 32, body_y, menu_w - 64, body_h);
            let avatar_rect = Rect::new(
                footer_rect.x + 32,
                vcenter_y(footer_rect.y, footer_rect.h, 32),
                32,
                32,
            );

            let mut rows = Vec::with_capacity(items.len());
            let mut cy = left_column_rect.y;
            for (index, item) in items.iter().enumerate() {
                let row_h = if item.is_separator { 8 } else { 36 };
                let row_rect = Rect::new(left_column_rect.x, cy, left_column_rect.w, row_h);
                let icon_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(row_rect.x + 8, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
                };
                let submenu_arrow = if !item.is_separator && item.has_submenu {
                    Some(marlett_submenu_arrow_rect(row_rect))
                } else {
                    None
                };
                let text_x = icon_rect.right() + 10;
                let text_right = submenu_arrow
                    .map(|a| a.x - 4)
                    .unwrap_or(row_rect.right() - 8);
                let text_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(
                        text_x,
                        typo.text_top_y(row_rect.y, row_rect.h),
                        (text_right - text_x).max(0),
                        typo.font_size_px,
                    )
                };
                rows.push(StartMenuRowLayout {
                    index,
                    rect: row_rect,
                    icon_rect,
                    text_rect,
                    submenu_arrow,
                    is_separator: item.is_separator,
                    is_submenu_row: false,
                });
                cy += row_h;
            }

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: 1,
                corner_radius_px: WIN11_MENU_CORNER_RADIUS,
                banner_rect: None,
                header_rect: Some(header_rect),
                footer_rect: Some(footer_rect),
                left_column_rect,
                right_column_rect: None,
                avatar_rect: Some(avatar_rect),
                avatar_overhang_px: 0,
                search_box_rect: Some(header_rect),
                shutdown_split_button_rect: None,
                shutdown_split_arrow_rect: None,
                rows,
            }
        }
        StartEra::Win95
        | StartEra::Win98
        | StartEra::WinMe
        | StartEra::WinNt4
        | StartEra::Win2000 => unreachable!(),
    }
}

/// Interactive hit-test target inside a laid-out Start Menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMenuHit {
    Outside,
    Banner,
    Header,
    Footer,
    Avatar,
    SearchBox,
    ShutdownButton,
    ShutdownSplitArrow,
    Row { index: usize, on_submenu_arrow: bool },
    RightColumn,
    MenuBackground,
}

impl StartMenuLayout {
    /// Returns the era's typography and hover padding specification.
    #[inline]
    pub const fn typography(&self) -> StartMenuTypography {
        self.era.typography()
    }

    /// Returns the exact hover highlight rectangle for row `index`, or `None` for separators/OOB.
    pub fn row_hover_rect(&self, index: usize) -> Option<Rect> {
        let row = self.rows.get(index)?;
        if row.is_separator {
            return None;
        }
        Some(row_hover_rect(row.rect, self.era))
    }

    /// Returns the crisp vertically centered text baseline Y for row `index`.
    pub fn row_text_baseline_y(&self, index: usize) -> Option<i32> {
        let row = self.rows.get(index)?;
        if row.is_separator {
            return None;
        }
        Some(row_text_baseline_y(row.rect, self.era))
    }

    /// Hit-tests `(x, y)` against all interactive Start Menu regions in front-to-back order.
    pub fn hit_test(&self, x: i32, y: i32) -> StartMenuHit {
        if let Some(avatar) = self.avatar_rect {
            if rect_contains(avatar, x, y) {
                return StartMenuHit::Avatar;
            }
        }
        if let Some(arrow) = self.shutdown_split_arrow_rect {
            if rect_contains(arrow, x, y) {
                return StartMenuHit::ShutdownSplitArrow;
            }
        }
        if let Some(btn) = self.shutdown_split_button_rect {
            if rect_contains(btn, x, y) {
                return StartMenuHit::ShutdownButton;
            }
        }
        if let Some(search) = self.search_box_rect {
            if rect_contains(search, x, y) {
                return StartMenuHit::SearchBox;
            }
        }
        for row in &self.rows {
            if !row.is_separator && rect_contains(row.rect, x, y) {
                let on_submenu_arrow = row
                    .submenu_arrow
                    .map(|a| rect_contains(a, x, y))
                    .unwrap_or(false);
                return StartMenuHit::Row {
                    index: row.index,
                    on_submenu_arrow,
                };
            }
        }
        if let Some(banner) = self.banner_rect {
            if rect_contains(banner, x, y) {
                return StartMenuHit::Banner;
            }
        }
        if let Some(header) = self.header_rect {
            if rect_contains(header, x, y) {
                return StartMenuHit::Header;
            }
        }
        if let Some(footer) = self.footer_rect {
            if rect_contains(footer, x, y) {
                return StartMenuHit::Footer;
            }
        }
        if let Some(right_col) = self.right_column_rect {
            if rect_contains(right_col, x, y) {
                return StartMenuHit::RightColumn;
            }
        }
        if rect_contains(self.menu_rect, x, y) {
            StartMenuHit::MenuBackground
        } else {
            StartMenuHit::Outside
        }
    }

    /// Advances keyboard focus by `delta` (`+1` down, `-1` up), skipping separators and wrapping.
    pub fn next_interactive_row(&self, current: Option<usize>, delta: i32) -> Option<usize> {
        let len = self.rows.len();
        if len == 0 || delta == 0 {
            return None;
        }
        let step: isize = if delta > 0 { 1 } else { -1 };
        let mut idx: isize = match current {
            Some(c) if c < len => c as isize,
            _ if step > 0 => -1,
            _ => len as isize,
        };
        for _ in 0..len {
            idx = (idx + step).rem_euclid(len as isize);
            let candidate = idx as usize;
            if !self.rows[candidate].is_separator {
                return Some(candidate);
            }
        }
        None
    }
}

/// Interactive open/hover/focus/submenu state machine for a Start Menu session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct StartMenuInteractionState {
    pub open: bool,
    pub hovered_row: Option<usize>,
    pub focused_row: Option<usize>,
    pub open_submenu_row: Option<usize>,
    pub search_focused: bool,
}

impl StartMenuInteractionState {
    pub const fn new() -> Self {
        Self {
            open: false,
            hovered_row: None,
            focused_row: None,
            open_submenu_row: None,
            search_focused: false,
        }
    }

    /// Toggles the Start Menu open/closed when the Start button is clicked.
    pub fn toggle_start_button(&mut self) -> bool {
        if self.open {
            self.close_menu();
        } else {
            self.open = true;
            self.hovered_row = None;
            self.focused_row = None;
            self.open_submenu_row = None;
            self.search_focused = false;
        }
        self.open
    }

    /// Closes the Start Menu and resets transient hover, focus, and submenu state.
    pub fn close_menu(&mut self) {
        self.open = false;
        self.hovered_row = None;
        self.focused_row = None;
        self.open_submenu_row = None;
        self.search_focused = false;
    }

    /// Updates hover and submenu state for a pointer move at `(x, y)`.
    pub fn pointer_move(&mut self, layout: &StartMenuLayout, x: i32, y: i32) -> StartMenuHit {
        if !self.open {
            return StartMenuHit::Outside;
        }
        let hit = layout.hit_test(x, y);
        match hit {
            StartMenuHit::Row { index, .. } => {
                self.hovered_row = Some(index);
                self.focused_row = Some(index);
                if layout
                    .rows
                    .get(index)
                    .and_then(|r| r.submenu_arrow)
                    .is_some()
                {
                    self.open_submenu_row = Some(index);
                } else {
                    self.open_submenu_row = None;
                }
            }
            _ => {
                self.hovered_row = None;
            }
        }
        hit
    }

    /// Processes a pointer click at `(x, y)` and returns the hit region.
    pub fn pointer_click(&mut self, layout: &StartMenuLayout, x: i32, y: i32) -> StartMenuHit {
        if !self.open {
            return StartMenuHit::Outside;
        }
        let hit = layout.hit_test(x, y);
        match hit {
            StartMenuHit::Outside => {
                self.close_menu();
            }
            StartMenuHit::SearchBox => {
                self.search_focused = true;
                self.open_submenu_row = None;
            }
            StartMenuHit::Row { index, .. } => {
                self.search_focused = false;
                self.focused_row = Some(index);
                self.hovered_row = Some(index);
                let has_sub = layout
                    .rows
                    .get(index)
                    .and_then(|r| r.submenu_arrow)
                    .is_some();
                if has_sub {
                    self.open_submenu_row = Some(index);
                } else {
                    self.close_menu();
                }
            }
            StartMenuHit::ShutdownButton | StartMenuHit::Avatar => {
                self.search_focused = false;
                self.close_menu();
            }
            StartMenuHit::ShutdownSplitArrow => {
                self.search_focused = false;
            }
            _ => {
                self.search_focused = false;
            }
        }
        hit
    }

    /// Moves keyboard selection up (`delta < 0`) or down (`delta > 0`), skipping separators.
    pub fn key_move(&mut self, layout: &StartMenuLayout, delta: i32) -> Option<usize> {
        if !self.open {
            return None;
        }
        let next = layout.next_interactive_row(self.focused_row, delta);
        self.focused_row = next;
        self.hovered_row = next;
        self.search_focused = false;
        next
    }

    /// Activates the currently focused row (opens its submenu or closes the menu on leaf launch).
    pub fn key_activate(&mut self, layout: &StartMenuLayout) -> Option<usize> {
        if !self.open {
            return None;
        }
        let idx = self.focused_row?;
        let row = layout.rows.get(idx)?;
        if row.is_separator {
            return None;
        }
        if row.submenu_arrow.is_some() {
            self.open_submenu_row = Some(idx);
        } else {
            self.close_menu();
        }
        Some(idx)
    }

    /// Handles Escape: closes an open submenu first, otherwise closes the Start Menu.
    /// Returns true if the menu remains open.
    pub fn key_escape(&mut self) -> bool {
        if !self.open {
            return false;
        }
        if self.open_submenu_row.is_some() {
            self.open_submenu_row = None;
            true
        } else {
            self.close_menu();
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL_ERAS: [StartEra; 9] = [
        StartEra::Win95,
        StartEra::Win98,
        StartEra::WinMe,
        StartEra::WinNt4,
        StartEra::Win2000,
        StartEra::WinXpLuna,
        StartEra::Win7Aero,
        StartEra::Win10,
        StartEra::Win11,
    ];

    #[test]
    fn exact_typography_per_windows_era() {
        for era in [StartEra::Win95, StartEra::Win98, StartEra::WinMe, StartEra::WinNt4] {
            let t = era.typography();
            assert_eq!(t.font_family, "MS Sans Serif");
            assert_eq!(t.font_size_pt, 8);
            assert_eq!(t.font_size_px, 11);
            assert_eq!(t.ascent_px + t.descent_px, t.font_size_px);
            assert_eq!(t.hover_pad_x, 0);
            assert_eq!(t.hover_pad_y, 0);
        }

        let w2k = StartEra::Win2000.typography();
        assert_eq!(w2k.font_family, "Tahoma");
        assert_eq!(w2k.font_size_pt, 8);
        assert_eq!(w2k.font_size_px, 11);
        assert_eq!(w2k.ascent_px + w2k.descent_px, 11);
        assert_eq!(w2k.hover_pad_x, 0);
        assert_eq!(w2k.hover_pad_y, 0);

        let xp = StartEra::WinXpLuna.typography();
        assert_eq!(xp.font_family, "Tahoma");
        assert_eq!(xp.font_size_pt, 8);
        assert_eq!(xp.font_size_px, 11);
        assert_eq!(xp.ascent_px + xp.descent_px, 11);
        assert_eq!(xp.hover_pad_x, 2);
        assert_eq!(xp.hover_pad_y, 1);

        let win81 = StartMenuTypography::SEGOE_UI_9PT_WIN81;
        assert_eq!(win81.font_family, "Segoe UI");
        assert_eq!(win81.font_size_pt, 9);
        assert_eq!(win81.font_size_px, 12);
        assert_eq!(win81.ascent_px + win81.descent_px, 12);
        assert_eq!(win81.hover_pad_x, 4);
        assert_eq!(win81.hover_pad_y, 2);

        for era in [StartEra::Win7Aero, StartEra::Win10, StartEra::Win11] {
            let t = era.typography();
            assert_eq!(t.font_family, "Segoe UI");
            assert_eq!(t.font_size_pt, 9);
            assert_eq!(t.font_size_px, 12);
            assert_eq!(t.ascent_px + t.descent_px, 12);
        }
    }

    #[test]
    fn crisp_centered_text_baselines_and_hover_padding_every_era() {
        for era in ALL_ERAS {
            let layout = compute_start_menu_layout(era, 1280, 720, &CLASSIC_DEFAULT_ITEMS);
            let typo = layout.typography();
            assert_eq!(layout.rows.len(), CLASSIC_DEFAULT_ITEMS.len());

            for (idx, (row, spec)) in layout.rows.iter().zip(CLASSIC_DEFAULT_ITEMS.iter()).enumerate() {
                if spec.is_separator {
                    assert!(row.is_separator);
                    assert_eq!(row.text_rect, Rect::ZERO);
                    assert!(layout.row_hover_rect(idx).is_none());
                    assert!(layout.row_text_baseline_y(idx).is_none());
                    continue;
                }

                // Exact font height and vertical centering within <= 1px integer rounding.
                assert_eq!(row.text_rect.h, typo.font_size_px, "{era:?} row {idx}");
                let top_pad = row.text_rect.y - row.rect.y;
                let bottom_pad = row.rect.bottom() - row.text_rect.bottom();
                assert!(
                    (top_pad - bottom_pad).abs() <= 1,
                    "{era:?} row {idx}: off-center top={top_pad} bottom={bottom_pad}"
                );

                // Crisp baseline inside row bounds.
                let baseline = layout.row_text_baseline_y(idx).expect("non-separator baseline");
                assert_eq!(baseline, row.text_rect.y + typo.ascent_px);
                assert!(baseline > row.rect.y && baseline < row.rect.bottom());

                // Zero horizontal overlap with icon or submenu arrow, and zero clipped labels.
                assert!(row.text_rect.x >= row.icon_rect.right());
                let label_w = typo.estimate_label_width_px(spec.label);
                assert!(
                    row.text_rect.w >= label_w,
                    "{era:?} row {idx} ({}) clipped: text_w={} < label_w={}",
                    spec.label,
                    row.text_rect.w,
                    label_w
                );
                if let Some(arrow) = row.submenu_arrow {
                    assert!(row.text_rect.right() <= arrow.x - 4);
                } else {
                    assert!(row.text_rect.right() <= row.rect.right() - 6);
                }

                // Exact hover highlight padding inside row rect.
                let hover = layout.row_hover_rect(idx).expect("hover rect");
                assert_eq!(hover.x, row.rect.x + typo.hover_pad_x);
                assert_eq!(hover.y, row.rect.y + typo.hover_pad_y);
                assert_eq!(hover.w, row.rect.w - typo.hover_pad_x * 2);
                assert_eq!(hover.h, row.rect.h - typo.hover_pad_y * 2);
                assert!(hover.x >= row.rect.x && hover.right() <= row.rect.right());
                assert!(hover.y >= row.rect.y && hover.bottom() <= row.rect.bottom());
            }
        }
    }

    #[test]
    fn long_labels_never_clip_in_classic_menu_and_submenu() {
        let long_items = [
            StartMenuItemSpec::item("Windows Update and System Configuration", true),
            StartMenuItemSpec::item("Administrative Tools (Local Machine)", false),
        ];
        let menu = compute_classic_start_menu_layout(
            ClassicEdition::Win2000,
            740,
            &long_items,
            CLASSIC_DEFAULT_MENU_WIDTH,
        );
        let typo = menu.typography();
        assert_eq!(typo.font_family, "Tahoma");
        assert_eq!(typo.font_size_px, 11);

        for (row, spec) in menu.rows.iter().zip(long_items.iter()) {
            let needed = typo.estimate_label_width_px(spec.label);
            assert!(
                row.text_rect.w >= needed,
                "Classic row '{}' clipped: text_w={} < needed={}",
                spec.label,
                row.text_rect.w,
                needed
            );
            if let Some(arrow) = row.submenu_arrow {
                assert!(row.text_rect.right() <= arrow.x - 4);
            }
        }

        let sub = compute_classic_submenu_layout(
            ClassicEdition::Win98,
            menu.rows[0].rect,
            &long_items,
            120,
        );
        let sub_typo = sub.typography();
        assert_eq!(sub_typo.font_family, "MS Sans Serif");
        assert_eq!(sub_typo.font_size_px, 11);
        for (row, spec) in sub.rows.iter().zip(long_items.iter()) {
            let needed = sub_typo.estimate_label_width_px(spec.label);
            assert!(row.text_rect.w >= needed);
            assert_eq!(row.text_rect.h, 11);
            let top_pad = row.text_rect.y - row.rect.y;
            let bottom_pad = row.rect.bottom() - row.text_rect.bottom();
            assert!((top_pad - bottom_pad).abs() <= 1);
        }
    }

    #[test]
    fn interactive_hit_test_and_navigation_end_to_end() {
        // Start button hit testing including Win 7 Aero top overhang.
        let win7_btn = compute_start_button_layout(StartEra::Win7Aero, 728, 1280, 0);
        assert!(win7_btn.hit_test(10, 728 - 5));
        assert!(win7_btn.hit_test(10, 740));
        assert!(!win7_btn.hit_test(60, 740));

        // Win 7 Aero Start Menu hit targets.
        let win7 = compute_start_menu_layout(StartEra::Win7Aero, 1280, 728, &CLASSIC_DEFAULT_ITEMS);
        let avatar = win7.avatar_rect.unwrap();
        assert_eq!(win7.hit_test(avatar.x + 10, avatar.y + 5), StartMenuHit::Avatar);
        let search = win7.search_box_rect.unwrap();
        assert_eq!(win7.hit_test(search.x + 10, search.y + 10), StartMenuHit::SearchBox);
        let arrow = win7.shutdown_split_arrow_rect.unwrap();
        assert_eq!(
            win7.hit_test(arrow.x + 1, arrow.y + 3),
            StartMenuHit::ShutdownSplitArrow
        );
        let shut = win7.shutdown_split_button_rect.unwrap();
        assert_eq!(
            win7.hit_test(shut.x + 4, shut.y + 10),
            StartMenuHit::ShutdownButton
        );
        assert_eq!(win7.hit_test(1200, 10), StartMenuHit::Outside);

        // End-to-end pointer + keyboard interaction flow.
        let mut state = StartMenuInteractionState::new();
        assert!(!state.open);
        assert!(state.toggle_start_button());
        assert!(state.open);

        // Hover row 0 ("Programs", has submenu).
        let r0 = win7.rows[0].rect;
        let hit = state.pointer_move(&win7, r0.x + 12, r0.y + 12);
        assert_eq!(
            hit,
            StartMenuHit::Row {
                index: 0,
                on_submenu_arrow: false
            }
        );
        assert_eq!(state.hovered_row, Some(0));
        assert_eq!(state.open_submenu_row, Some(0));

        // Escape closes submenu first while keeping menu open.
        assert!(state.key_escape());
        assert!(state.open);
        assert_eq!(state.open_submenu_row, None);

        // Keyboard navigation skips separator at index 6 and wraps cleanly.
        state.focused_row = Some(5);
        assert_eq!(state.key_move(&win7, 1), Some(7));
        assert_eq!(state.key_move(&win7, 1), Some(0));
        assert_eq!(state.key_move(&win7, -1), Some(7));

        // Activating leaf row 7 ("Shut Down...") closes the menu.
        assert_eq!(state.key_activate(&win7), Some(7));
        assert!(!state.open);
    }

    #[test]
    fn winxp_luna_caption_and_start_button_typography() {
        let cap = StartEra::WinXpLuna.titlebar_caption_typography();
        assert_eq!(cap.font_family, "Trebuchet MS");
        assert_eq!(cap.font_size_pt, 10);
        assert_eq!(cap.font_size_px, 13);
        assert!(cap.bold);
        assert!(!cap.italic);
        assert_eq!(cap.shadow_color, Some(Rgba::rgb(0x0A, 0x18, 0x83)));
        assert_eq!((cap.shadow_offset_x, cap.shadow_offset_y), (1, 1));

        let sb = StartEra::WinXpLuna
            .start_button_typography()
            .expect("XP Luna Start button has typography");
        assert_eq!(sb.font_family, "Franklin Gothic Medium");
        assert_eq!(sb.font_size_px, 14);
        assert!(sb.bold);
        assert!(sb.italic);
        assert_eq!(sb.shadow_color, Some(Rgba::rgb(0x1E, 0x4D, 0x1E)));
        assert_eq!((sb.shadow_offset_x, sb.shadow_offset_y), (1, 1));

        // Passing text_h = 0 defaults to authentic 14px height on XP Luna.
        let layout = compute_start_button_layout(StartEra::WinXpLuna, 738, 1024, 0);
        let tr = layout.text_rect.expect("XP Luna Start button text rect");
        assert_eq!(tr.h, 14);
    }
}
