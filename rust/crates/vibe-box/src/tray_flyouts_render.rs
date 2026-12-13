//! 1:1 era-authentic RGBA32 renderers for Windows taskbar tray flyouts and the
//! tray overflow chevron button.
//!
//! Covers Classic (Win95/98/ME/NT4/2000), Windows XP, Windows 7 (Aero Glass
//! with 2-pass backdrop blur, inner white glass bevel, and 1px dark outer
//! border), Windows 10 (dark `#1F1F1F` Acrylic borderless flat flyout), and
//! Windows 11 (rounded 8px floating Mica/Acrylic card with 12px taskbar gap):
//! - Tray Icon Slot Renderer with era colors & hover/pressed pills (`render_tray_icon_slot_rgba32`)
//! - Per-edition Tray Icon Right-Click Context Menus (`tray_icon_context_menu`)
//! - Tray Overflow Drawer (`render_tray_overflow_flyout`)
//! - Volume / Mixer Flyout (`render_volume_flyout`)
//! - Network Flyout (`render_network_flyout`)
//! - Time & Calendar Flyout with real Win7 analog clock (`render_clock_calendar_flyout`)
//! - Crisp 7x4 1px tray chevron (`draw_tray_chevron_1px`)
//!
//! Self-contained with zero external crate dependencies and `#![forbid(unsafe_code)]`.

#![forbid(unsafe_code)]

use std::f32::consts::PI;

// ============================================================================
// Core Types, Eras, and Text Callback
// ============================================================================

/// Visual era for taskbar tray flyouts and tray chevron rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FlyoutEra {
    /// Windows 95, 98, ME, NT 4.0, and 2000 classic 3D beveled gray chrome.
    Classic,
    /// Windows XP Luna beveled chrome.
    WinXp,
    /// Windows 7 Aero Glass rounded floating popup.
    Win7,
    /// Windows 10 dark `#1F1F1F` Acrylic borderless flat flyout.
    Win10,
    /// Windows 11 rounded 8px floating Mica/Acrylic card with 12px taskbar gap.
    Win11,
}

impl FlyoutEra {
    /// Gap in pixels between the bottom edge of a flyout and the top of the taskbar.
    pub const fn taskbar_gap(self) -> i32 {
        match self {
            Self::Classic | Self::WinXp => 2,
            Self::Win7 => 8,
            Self::Win10 => 0,
            Self::Win11 => 12,
        }
    }

    /// Corner radius in pixels for flyout containers.
    pub const fn corner_radius(self) -> i32 {
        match self {
            Self::Classic | Self::WinXp | Self::Win10 => 0,
            Self::Win7 => 7,
            Self::Win11 => 8,
        }
    }
}

/// Font weight/style hint passed to the caller's text callback (e.g. FreeType).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlyoutFontStyle {
    Regular,
    Semibold,
    Bold,
    Light,
}

/// Callback signature for rendering anti-aliased text into an RGBA32 buffer.
///
/// Arguments:
/// `(rgba_buf, buf_w, buf_h, x, y, px_size, style, color_rgba, max_x, text)`
pub type TextDrawFn<'a> = &'a mut dyn FnMut(
    &mut [u8],
    usize,
    usize,
    i32,
    i32,
    f32,
    FlyoutFontStyle,
    [u8; 4],
    i32,
    &str,
);

/// Simple integer rectangle for layout and hit-testing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FlyoutRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl FlyoutRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

/// Computes the top-left `(x, y)` position of a flyout anchored above the taskbar.
///
/// `anchor_right_x` is the desired right edge (e.g. `screen_w - 8` or chevron center + w/2).
/// `taskbar_top_y` is the Y coordinate of the top edge of the taskbar.
pub fn compute_flyout_origin(
    era: FlyoutEra,
    flyout_w: i32,
    flyout_h: i32,
    anchor_right_x: i32,
    taskbar_top_y: i32,
    screen_w: i32,
    screen_h: i32,
) -> (i32, i32) {
    let margin = match era {
        FlyoutEra::Win10 => 0,
        FlyoutEra::Win11 => 12,
        FlyoutEra::Win7 => 8,
        FlyoutEra::Classic | FlyoutEra::WinXp => 4,
    };
    let mut x = anchor_right_x - flyout_w;
    if x + flyout_w > screen_w - margin {
        x = screen_w - margin - flyout_w;
    }
    if x < margin {
        x = margin;
    }
    let y = (taskbar_top_y - era.taskbar_gap() - flyout_h)
        .max(margin)
        .min((screen_h - flyout_h).max(0));
    (x, y)
}

// ============================================================================
// Tray Chevron (7x4 Exact 1px Stroke)
// ============================================================================

/// Returns the authentic Windows tray chevron foreground RGBA color for the era.
pub const fn tray_chevron_color(era: FlyoutEra, dark_taskbar: bool) -> [u8; 4] {
    match era {
        FlyoutEra::Classic => [0x00, 0x00, 0x00, 0xFF],
        FlyoutEra::WinXp => [0xFF, 0xFF, 0xFF, 0xFF],
        FlyoutEra::Win7 => [0xFF, 0xFF, 0xFF, 0xFF],
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            if dark_taskbar {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x1A, 0x1A, 0x1A, 0xFF]
            }
        }
    }
}

/// Draws the exact 7x4 1px Windows taskbar tray `^` chevron centered at `(cx, cy)`.
///
/// Exact 7x4 pixel geometry (1px stroke thickness):
/// ```text
///    #      (dy = -2, dx =  0)
///   # #     (dy = -1, dx = -1, +1)
///  #   #    (dy =  0, dx = -2, +2)
/// #     #   (dy = +1, dx = -3, +3)
/// ```
/// On Windows 7, draws a subtle 1px drop shadow directly below the white glyph
/// matching `ExplorerFrame` / `traynotify` rendering on Aero glass.
pub fn draw_tray_chevron_1px(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    cx: i32,
    cy: i32,
    era: FlyoutEra,
    dark_taskbar: bool,
    inverted: bool,
) {
    let fg = tray_chevron_color(era, dark_taskbar);
    let points: [(i32, i32); 7] = if !inverted {
        [
            (0, -2),
            (-1, -1),
            (1, -1),
            (-2, 0),
            (2, 0),
            (-3, 1),
            (3, 1),
        ]
    } else {
        [
            (-3, -2),
            (3, -2),
            (-2, -1),
            (2, -1),
            (-1, 0),
            (1, 0),
            (0, 1),
        ]
    };

    if era == FlyoutEra::Win7 {
        let shadow = [0x00, 0x00, 0x00, 0x70];
        for (dx, dy) in points {
            blend_pixel(buf, bw, bh, cx + dx, cy + dy + 1, shadow);
        }
    }

    for (dx, dy) in points {
        blend_pixel(buf, bw, bh, cx + dx, cy + dy, fg);
    }
}

/// Draws the tray chevron toggle button background (hover/active state) plus the
/// crisp 7x4 1px chevron centered inside `rect`.
pub fn draw_tray_chevron_button(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    era: FlyoutEra,
    dark_taskbar: bool,
    hovered: bool,
    open: bool,
) {
    if hovered || open {
        match era {
            FlyoutEra::Classic | FlyoutEra::WinXp => {
                draw_classic_bevel(buf, bw, bh, rect, !open);
            }
            FlyoutEra::Win7 => {
                let fill = if open {
                    [0xFF, 0xFF, 0xFF, 0x48]
                } else {
                    [0xFF, 0xFF, 0xFF, 0x30]
                };
                fill_rounded_rect(buf, bw, bh, rect, 3, fill);
                stroke_rounded_rect(buf, bw, bh, rect, 3, [0xFF, 0xFF, 0xFF, 0x80]);
            }
            FlyoutEra::Win10 => {
                let fill = if dark_taskbar {
                    if open {
                        [0xFF, 0xFF, 0xFF, 0x26]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0x1A]
                    }
                } else if open {
                    [0x00, 0x00, 0x00, 0x1A]
                } else {
                    [0x00, 0x00, 0x00, 0x10]
                };
                fill_rect(buf, bw, bh, rect, fill);
            }
            FlyoutEra::Win11 => {
                let pill = FlyoutRect::new(rect.x + 2, rect.y + 4, rect.w - 4, rect.h - 8);
                let fill = if dark_taskbar {
                    if open {
                        [0xFF, 0xFF, 0xFF, 0x22]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0x14]
                    }
                } else if open {
                    [0x00, 0x00, 0x00, 0x14]
                } else {
                    [0x00, 0x00, 0x00, 0x0B]
                };
                fill_rounded_rect(buf, bw, bh, pill, 4, fill);
            }
        }
    }

    let cx = rect.x + rect.w / 2;
    let cy = rect.y + rect.h / 2;
    let inverted = open && era == FlyoutEra::Win11;
    draw_tray_chevron_1px(buf, bw, bh, cx, cy, era, dark_taskbar, inverted);
}

// ============================================================================
// 0. Exact Era Tray Icon Slot Renderer (Colors & Hover/Pressed Highlights)
// ============================================================================

/// Visual interaction state of a notification area (system tray) icon slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TraySlotState {
    /// Resting state (pointer outside slot, flyout closed).
    Normal,
    /// Pointer hovering over the tray icon slot.
    Hovered,
    /// Slot pressed or associated flyout currently open.
    Pressed,
}

/// Icon rendered inside a notification area (system tray) slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TraySlotIcon {
    /// Master speaker/volume tray icon (`volume` in `0..=100`).
    Volume { volume: u8, muted: bool },
    /// Real Ethernet adapter tray icon.
    Network { connected: bool },
    /// Hidden icons overflow chevron (`^`).
    HiddenIcons { open: bool },
    /// Clock slot (renders only the era hover/pressed highlight; caller draws clock text).
    Clock,
    /// Generic 16x16 tray icon from [`TrayIconKind`].
    Overflow(TrayIconKind),
}

/// Parameters for [`render_tray_icon_slot_rgba32`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TraySlotParams {
    pub era: FlyoutEra,
    pub icon: TraySlotIcon,
    pub state: TraySlotState,
    /// True when the taskbar surface is dark (relevant for Win10/Win11 contrast).
    pub dark_taskbar: bool,
}

/// Renders a 1:1 era-authentic notification area tray icon slot into an RGBA32
/// buffer, including its exact era hover/pressed highlight pill and crisp icon.
///
/// Era behavior:
/// - `Classic` (Win 95/98/ME/NT4/2000): 16-color/256-color speaker
///   (`#C0C0C0`/`#808080`/`#000000` with blue sound waves), teal/green
///   (`#008080`/`#00FF00`) dual-monitor network icon, no hover box at rest or
///   hover, classic sunken 3D bevel when pressed.
/// - `WinXp` (Luna): vibrant blue-silver speaker and dual-monitor Ethernet
///   (`#1B65C7`/`#52A5FF`/`#FFFFFF`) with subtle Luna hover glow pill.
/// - `Win7` (Vista/7 Aero): pure-white `#FFFFFF` monochrome-glass speaker and
///   Ethernet monitor+cable icon with 1px `#102030` drop shadow, frosted Aero
///   glass hover pill (`rgba(255,255,255,0.22)` + 1px `rgba(255,255,255,0.45)`
///   rim, 2px radius), and brighter pressed glass pill when the flyout is open.
/// - `Win10` (Win 8/8.1/10): crisp `#FFFFFF` Fluent monochrome icons, flat
///   translucent `rgba(255,255,255,0.12)` hover rect and `rgba(255,255,255,0.20)`
///   pressed rect.
/// - `Win11`: crisp Fluent monochrome icons inside a 4px-rounded translucent
///   hover pill (`rgba(255,255,255,0.08)` dark / `rgba(0,0,0,0.05)` light).
pub fn render_tray_icon_slot_rgba32(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    params: &TraySlotParams,
) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }

    // 1. Era-exact hover / pressed highlight background
    draw_tray_slot_highlight(buf, bw, bh, rect, params.era, params.state, params.dark_taskbar);

    // 2. Era-exact icon glyph centered in `rect`
    let cx = rect.x + rect.w / 2;
    let cy = rect.y + rect.h / 2;
    let ix = cx - 8;
    let iy = cy - 8;

    match params.icon {
        TraySlotIcon::Volume { volume, muted } => {
            draw_era_tray_speaker_16(
                buf,
                bw,
                bh,
                ix,
                iy,
                params.era,
                params.dark_taskbar,
                volume.min(100),
                muted,
            );
        }
        TraySlotIcon::Network { connected } => {
            draw_era_tray_network_16(
                buf,
                bw,
                bh,
                ix,
                iy,
                params.era,
                params.dark_taskbar,
                connected,
            );
        }
        TraySlotIcon::HiddenIcons { open } => {
            let inverted = open && params.era == FlyoutEra::Win11;
            draw_tray_chevron_1px(buf, bw, bh, cx, cy, params.era, params.dark_taskbar, inverted);
        }
        TraySlotIcon::Clock => {
            // Clock text is drawn by the taskbar renderer over this highlight slot.
        }
        TraySlotIcon::Overflow(kind) => {
            draw_tray_icon_16(buf, bw, bh, ix, iy, kind);
        }
    }
}

fn draw_tray_slot_highlight(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    era: FlyoutEra,
    state: TraySlotState,
    dark_taskbar: bool,
) {
    if state == TraySlotState::Normal {
        return;
    }
    match era {
        FlyoutEra::Classic => {
            // Classic Win 95/98/ME/NT4/2000: no hover box; sunken 3D bevel only when pressed.
            if state == TraySlotState::Pressed {
                draw_classic_bevel(buf, bw, bh, rect, false);
            }
        }
        FlyoutEra::WinXp => {
            let pill = FlyoutRect::new(
                rect.x + 1,
                rect.y + 2,
                (rect.w - 2).max(1),
                (rect.h - 4).max(1),
            );
            match state {
                TraySlotState::Hovered => {
                    fill_rounded_rect(buf, bw, bh, pill, 2, [0xFF, 0xFF, 0xFF, 0x3D]);
                    fill_rect(
                        buf,
                        bw,
                        bh,
                        FlyoutRect::new(pill.x + 1, pill.y + 1, (pill.w - 2).max(0), 2),
                        [0xFF, 0xFF, 0xFF, 0x30],
                    );
                    stroke_rounded_rect(buf, bw, bh, pill, 2, [0xB4, 0xE0, 0xFF, 0x8C]);
                }
                TraySlotState::Pressed => {
                    fill_rounded_rect(buf, bw, bh, pill, 2, [0x0F, 0x4B, 0xA5, 0x60]);
                    stroke_rounded_rect(buf, bw, bh, pill, 2, [0xA0, 0xD7, 0xFF, 0xA6]);
                }
                TraySlotState::Normal => {}
            }
        }
        FlyoutEra::Win7 => {
            let pill = FlyoutRect::new(
                rect.x + 1,
                rect.y + 2,
                (rect.w - 2).max(1),
                (rect.h - 4).max(1),
            );
            match state {
                TraySlotState::Hovered => {
                    // Frosted Aero glass hover pill: rgba(255,255,255,0.22) + 1px rgba(255,255,255,0.45) rim, 2px radius
                    fill_rounded_rect(buf, bw, bh, pill, 2, [0xFF, 0xFF, 0xFF, 56]);
                    stroke_rounded_rect(buf, bw, bh, pill, 2, [0xFF, 0xFF, 0xFF, 115]);
                }
                TraySlotState::Pressed => {
                    // Brighter pressed Aero glass pill when flyout is open
                    fill_rounded_rect(buf, bw, bh, pill, 2, [0xFF, 0xFF, 0xFF, 92]);
                    fill_rect(
                        buf,
                        bw,
                        bh,
                        FlyoutRect::new(pill.x + 1, pill.y + 1, (pill.w - 2).max(0), (pill.h / 2).max(1)),
                        [0xFF, 0xFF, 0xFF, 38],
                    );
                    stroke_rounded_rect(buf, bw, bh, pill, 2, [0xFF, 0xFF, 0xFF, 178]);
                }
                TraySlotState::Normal => {}
            }
        }
        FlyoutEra::Win10 => {
            // Flat translucent rect: rgba(255,255,255,0.12) hover, rgba(255,255,255,0.20) pressed
            let col = if dark_taskbar {
                match state {
                    TraySlotState::Hovered => [0xFF, 0xFF, 0xFF, 31],
                    TraySlotState::Pressed => [0xFF, 0xFF, 0xFF, 51],
                    TraySlotState::Normal => [0, 0, 0, 0],
                }
            } else {
                match state {
                    TraySlotState::Hovered => [0x00, 0x00, 0x00, 20],
                    TraySlotState::Pressed => [0x00, 0x00, 0x00, 36],
                    TraySlotState::Normal => [0, 0, 0, 0],
                }
            };
            fill_rect(buf, bw, bh, rect, col);
        }
        FlyoutEra::Win11 => {
            // 4px-rounded translucent pill: rgba(255,255,255,0.08) dark / rgba(0,0,0,0.05) light on hover
            let pill = FlyoutRect::new(
                rect.x + 2,
                rect.y + 4,
                (rect.w - 4).max(1),
                (rect.h - 8).max(1),
            );
            let col = if dark_taskbar {
                match state {
                    TraySlotState::Hovered => [0xFF, 0xFF, 0xFF, 20],
                    TraySlotState::Pressed => [0xFF, 0xFF, 0xFF, 36],
                    TraySlotState::Normal => [0, 0, 0, 0],
                }
            } else {
                match state {
                    TraySlotState::Hovered => [0x00, 0x00, 0x00, 13],
                    TraySlotState::Pressed => [0x00, 0x00, 0x00, 23],
                    TraySlotState::Normal => [0, 0, 0, 0],
                }
            };
            fill_rounded_rect(buf, bw, bh, pill, 4, col);
        }
    }
}

/// Renders an era-authentic 16x16 taskbar tray speaker icon at `(x, y)`.
#[allow(clippy::too_many_arguments)]
fn draw_era_tray_speaker_16(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    era: FlyoutEra,
    dark_taskbar: bool,
    volume: u8,
    muted: bool,
) {
    match era {
        FlyoutEra::Classic => {
            // Classic 16-color/256-color speaker: #C0C0C0 body, #808080 shade, #000000 outline, blue sound waves
            let black = [0x00, 0x00, 0x00, 0xFF];
            let silver = [0xC0, 0xC0, 0xC0, 0xFF];
            let dark_gray = [0x80, 0x80, 0x80, 0xFF];
            let wave_blue = [0x00, 0x00, 0xFF, 0xFF];

            // Outer black outline for box + cone
            fill_rect(buf, bw, bh, FlyoutRect::new(x, y + 4, 4, 8), black);
            for col_i in 0..5 {
                let top = (y + 4 - col_i).max(y + 1);
                let bot = (y + 11 + col_i).min(y + 14);
                fill_rect(buf, bw, bh, FlyoutRect::new(x + 4 + col_i, top, 1, bot - top + 1), black);
            }
            // Inner #C0C0C0 face + #808080 lower shading
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 5, 3, 6), silver);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 9, 3, 2), dark_gray);
            for col_i in 0..4 {
                let top = (y + 5 - col_i).max(y + 2);
                let bot = (y + 10 + col_i).min(y + 13);
                fill_rect(buf, bw, bh, FlyoutRect::new(x + 4 + col_i, top, 1, bot - top + 1), silver);
                fill_rect(buf, bw, bh, FlyoutRect::new(x + 4 + col_i, (bot - 1).max(top), 1, 2), dark_gray);
            }

            if muted || volume == 0 {
                draw_red_mute_slash_badge(buf, bw, bh, x + 12, y + 11, 4.0);
            } else {
                fill_rect(buf, bw, bh, FlyoutRect::new(x + 11, y + 6, 1, 4), wave_blue);
                if volume >= 33 {
                    fill_rect(buf, bw, bh, FlyoutRect::new(x + 13, y + 4, 1, 8), wave_blue);
                }
                if volume >= 66 {
                    fill_rect(buf, bw, bh, FlyoutRect::new(x + 15, y + 2, 1, 12), wave_blue);
                }
            }
        }
        FlyoutEra::WinXp => {
            // XP Luna vibrant blue-silver speaker (#1B65C7 / #52A5FF / #FFFFFF)
            let xp_blue = [0x1B, 0x65, 0xC7, 0xFF];
            let xp_sky = [0x52, 0xA5, 0xFF, 0xFF];
            let white = [0xFF, 0xFF, 0xFF, 0xFF];

            draw_speaker_icon(buf, bw, bh, x, y, volume, muted, xp_blue, xp_sky);
            // Specular highlight along upper cone
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 2, y + 6, 2, 2), white);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 5, y + 4, 2, 2), xp_sky);
            blend_pixel(buf, bw, bh, x + 6, y + 3, white);
        }
        FlyoutEra::Win7 => {
            // Win Vista / Win 7 Aero: pure-white #FFFFFF monochrome-glass icon with 1px dark #102030 drop shadow
            let shadow = [0x10, 0x20, 0x30, 0xC8];
            let white = [0xFF, 0xFF, 0xFF, 0xFF];
            draw_monochrome_speaker_16(buf, bw, bh, x, y + 1, volume, false, shadow);
            draw_monochrome_speaker_16(buf, bw, bh, x, y, volume, muted, white);
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            // Fluent monochrome speaker (#FFFFFF on dark taskbar, #1A1A1A on light)
            let fg = if dark_taskbar {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x1A, 0x1A, 0x1A, 0xFF]
            };
            draw_monochrome_speaker_16(buf, bw, bh, x, y, volume, muted, fg);
        }
    }
}

fn draw_monochrome_speaker_16(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    volume: u8,
    muted: bool,
    fg: [u8; 4],
) {
    // Speaker box + cone
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 5, 3, 6), fg);
    for col_i in 0..5 {
        let top = (y + 5 - col_i).max(y + 1);
        let bot = (y + 10 + col_i).min(y + 14);
        fill_rect(buf, bw, bh, FlyoutRect::new(x + 4 + col_i, top, 1, bot - top + 1), fg);
    }
    if muted || volume == 0 {
        draw_red_mute_slash_badge(buf, bw, bh, x + 13, y + 11, 4.0);
    } else {
        if volume > 0 {
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 11, y + 6, 1, 4), fg);
        }
        if volume >= 33 {
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 13, y + 4, 1, 8), fg);
        }
        if volume >= 66 {
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 15, y + 2, 1, 12), fg);
        }
    }
}

/// Renders an era-authentic 16x16 taskbar tray Ethernet network icon at `(x, y)`.
#[allow(clippy::too_many_arguments)]
fn draw_era_tray_network_16(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    era: FlyoutEra,
    dark_taskbar: bool,
    connected: bool,
) {
    match era {
        FlyoutEra::Classic => {
            // Classic Win 95-2000 dual-monitor network icon (#008080 teal / #00FF00 active green)
            let black = [0x00, 0x00, 0x00, 0xFF];
            let silver = [0xC0, 0xC0, 0xC0, 0xFF];
            let dark_gray = [0x80, 0x80, 0x80, 0xFF];
            let teal = [0x00, 0x80, 0x80, 0xFF];
            let active_green = [0x00, 0xFF, 0x00, 0xFF];

            // Back-right monitor
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 6, y + 1, 9, 8), black);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 7, y + 2, 7, 6), silver);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 8, y + 3, 5, 4), teal);
            // Front-left monitor
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 6, 9, 8), black);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 2, y + 7, 7, 6), silver);
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(x + 3, y + 8, 5, 4),
                if connected { active_green } else { dark_gray },
            );
            // Base stands
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 4, y + 14, 4, 1), black);
            if !connected {
                draw_red_mute_slash_badge(buf, bw, bh, x + 12, y + 12, 3.8);
            }
        }
        FlyoutEra::WinXp => {
            // XP Luna dual-monitor Ethernet (#1B65C7 / #52A5FF / #FFFFFF)
            let xp_blue = [0x1B, 0x65, 0xC7, 0xFF];
            let xp_sky = [0x52, 0xA5, 0xFF, 0xFF];
            let white = [0xFF, 0xFF, 0xFF, 0xFF];

            // Back monitor
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 6, y + 1, 9, 8), xp_blue);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 7, y + 2, 7, 6), xp_sky);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 8, y + 3, 2, 2), white);
            // Front monitor
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 6, 9, 8), xp_blue);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 2, y + 7, 7, 6), xp_sky);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 3, y + 8, 2, 2), white);
            if connected {
                fill_rect(buf, bw, bh, FlyoutRect::new(x + 6, y + 10, 2, 2), [0x4C, 0xE8, 0x66, 0xFF]);
            } else {
                draw_red_mute_slash_badge(buf, bw, bh, x + 12, y + 12, 3.8);
            }
        }
        FlyoutEra::Win7 => {
            // Win Vista / Win 7 Aero: crisp pure-white #FFFFFF Ethernet monitor+cable with 1px #102030 drop shadow
            let shadow = [0x10, 0x20, 0x30, 0xC8];
            let white = [0xFF, 0xFF, 0xFF, 0xFF];
            draw_monochrome_ethernet_16(buf, bw, bh, x, y + 1, shadow);
            draw_monochrome_ethernet_16(buf, bw, bh, x, y, white);
            if !connected {
                draw_red_mute_slash_badge(buf, bw, bh, x + 12, y + 12, 3.8);
            }
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            let fg = if dark_taskbar {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x1A, 0x1A, 0x1A, 0xFF]
            };
            draw_monochrome_ethernet_16(buf, bw, bh, x, y, fg);
            if !connected {
                draw_red_mute_slash_badge(buf, bw, bh, x + 12, y + 12, 3.8);
            }
        }
    }
}

/// Draws a crisp 16x16 monochrome Ethernet monitor + RJ45 cable plug glyph.
fn draw_monochrome_ethernet_16(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    fg: [u8; 4],
) {
    // Monitor bezel outline (11x9)
    stroke_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 2, 11, 9), fg);
    // Monitor stand neck + foot
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 5, y + 11, 3, 2), fg);
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 3, y + 13, 7, 1), fg);
    // Ethernet cable + plug on right side
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 13, y + 4, 2, 5), fg);
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 14, y + 9, 1, 5), fg);
}

// ============================================================================
// 1. Tray Overflow Drawer
// ============================================================================

/// Built-in tray icon glyphs for the overflow drawer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayIconKind {
    SafelyRemove,
    WindowsSecurity,
    Bluetooth,
    OneDrive,
    AudioManager,
    WindowsUpdate,
    Network,
    Power,
    Custom([u8; 4]),
}

/// Single icon entry inside the tray overflow drawer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayOverflowItem {
    pub label: String,
    pub kind: TrayIconKind,
}

impl TrayOverflowItem {
    pub fn new(label: impl Into<String>, kind: TrayIconKind) -> Self {
        Self {
            label: label.into(),
            kind,
        }
    }
}

/// State passed to [`render_tray_overflow_flyout`].
#[derive(Debug, Clone)]
pub struct TrayOverflowState {
    pub items: Vec<TrayOverflowItem>,
    pub hovered_index: Option<usize>,
    pub customize_hovered: bool,
    pub light_theme: bool,
}

impl Default for TrayOverflowState {
    fn default() -> Self {
        Self {
            items: vec![
                TrayOverflowItem::new("Safely Remove Hardware", TrayIconKind::SafelyRemove),
                TrayOverflowItem::new("Windows Security", TrayIconKind::WindowsSecurity),
                TrayOverflowItem::new("Bluetooth Devices", TrayIconKind::Bluetooth),
                TrayOverflowItem::new("OneDrive", TrayIconKind::OneDrive),
                TrayOverflowItem::new("Realtek HD Audio", TrayIconKind::AudioManager),
                TrayOverflowItem::new("Windows Update", TrayIconKind::WindowsUpdate),
            ],
            hovered_index: None,
            customize_hovered: false,
            light_theme: false,
        }
    }
}

/// Hit-test geometry returned by [`render_tray_overflow_flyout`].
#[derive(Debug, Clone, Default)]
pub struct TrayOverflowLayout {
    pub panel: FlyoutRect,
    pub item_rects: Vec<FlyoutRect>,
    pub customize_link: Option<FlyoutRect>,
}

/// Renders the era-authentic Windows taskbar tray overflow drawer.
///
/// - `Win7`: Aero Glass floating rounded panel with 3x2 icon grid and blue
///   `Customize...` link at bottom.
/// - `Win10`: Dark `#1F1F1F` Acrylic borderless flat 3-column icon grid.
/// - `Win11`: Rounded 8px floating Mica/Acrylic 3-column icon grid.
/// - `Classic` / `WinXp`: Raised 3D beveled 3-column icon popup.
pub fn render_tray_overflow_flyout(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    era: FlyoutEra,
    chevron_center_x: i32,
    taskbar_top_y: i32,
    state: &TrayOverflowState,
    mut draw_text: Option<TextDrawFn<'_>>,
) -> TrayOverflowLayout {
    let cols = 3usize;
    let count = state.items.len().max(1);
    let rows = count.div_ceil(cols).max(if era == FlyoutEra::Win7 { 2 } else { 1 });

    let (cell_w, cell_h, pad_x, pad_top, footer_h) = match era {
        FlyoutEra::Win7 => (38, 36, 10, 10, 30),
        FlyoutEra::Win10 => (40, 40, 4, 4, 4),
        FlyoutEra::Win11 => (40, 40, 6, 6, 6),
        FlyoutEra::Classic | FlyoutEra::WinXp => (34, 34, 6, 6, 6),
    };

    let flyout_w = (cols as i32) * cell_w + pad_x * 2;
    let flyout_h = (rows as i32) * cell_h + pad_top + footer_h;
    let (fx, fy) = compute_flyout_origin(
        era,
        flyout_w,
        flyout_h,
        chevron_center_x + flyout_w / 2,
        taskbar_top_y,
        bw as i32,
        bh as i32,
    );
    let panel = FlyoutRect::new(fx, fy, flyout_w, flyout_h);

    draw_flyout_chrome(buf, bw, bh, panel, era, state.light_theme);

    let grid_x = fx + pad_x;
    let grid_y = fy + pad_top;

    if era == FlyoutEra::Win7 {
        let inner = FlyoutRect::new(
            grid_x - 3,
            grid_y - 3,
            (cols as i32) * cell_w + 6,
            (rows as i32) * cell_h + 6,
        );
        fill_rect(buf, bw, bh, inner, [0xFF, 0xFF, 0xFF, 0xFF]);
        stroke_rect(buf, bw, bh, inner, [0x8E, 0x9B, 0xA8, 0xFF]);
    }

    let mut item_rects = Vec::with_capacity(state.items.len());
    for (idx, item) in state.items.iter().enumerate() {
        let c = (idx % cols) as i32;
        let r = (idx / cols) as i32;
        let cell = FlyoutRect::new(grid_x + c * cell_w, grid_y + r * cell_h, cell_w, cell_h);
        item_rects.push(cell);

        if state.hovered_index == Some(idx) {
            match era {
                FlyoutEra::Win7 => {
                    let h = FlyoutRect::new(cell.x + 2, cell.y + 2, cell.w - 4, cell.h - 4);
                    fill_vgrad_rect(
                        buf,
                        bw,
                        bh,
                        h,
                        [0xF2, 0xF9, 0xFF, 0xFF],
                        [0xD2, 0xE9, 0xFF, 0xFF],
                    );
                    stroke_rounded_rect(buf, bw, bh, h, 2, [0x7D, 0xB8, 0xEE, 0xFF]);
                }
                FlyoutEra::Win10 => {
                    let col = if state.light_theme {
                        [0x00, 0x00, 0x00, 0x14]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0x1A]
                    };
                    fill_rect(buf, bw, bh, cell, col);
                }
                FlyoutEra::Win11 => {
                    let h = FlyoutRect::new(cell.x + 2, cell.y + 2, cell.w - 4, cell.h - 4);
                    let col = if state.light_theme {
                        [0x00, 0x00, 0x00, 0x0E]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0x14]
                    };
                    fill_rounded_rect(buf, bw, bh, h, 4, col);
                }
                FlyoutEra::Classic | FlyoutEra::WinXp => {
                    let h = FlyoutRect::new(cell.x + 1, cell.y + 1, cell.w - 2, cell.h - 2);
                    draw_classic_bevel(buf, bw, bh, h, true);
                }
            }
        }

        let icx = cell.x + cell.w / 2;
        let icy = cell.y + cell.h / 2;
        draw_tray_icon_16(buf, bw, bh, icx - 8, icy - 8, item.kind);
    }

    let customize_link = if era == FlyoutEra::Win7 {
        let link_rect = FlyoutRect::new(fx + 14, fy + flyout_h - 23, flyout_w - 28, 18);
        let col = if state.customize_hovered {
            [0x33, 0x99, 0xFF, 0xFF]
        } else {
            [0x00, 0x66, 0xCC, 0xFF]
        };
        let label = "Customize...";
        let tx = fx + (flyout_w - estimate_text_width(label, 12.0)) / 2;
        let ty = fy + flyout_h - 21;
        emit_text(
            buf,
            bw,
            bh,
            tx,
            ty,
            12.0,
            FlyoutFontStyle::Regular,
            col,
            fx + flyout_w - 8,
            label,
            &mut draw_text,
        );
        if state.customize_hovered {
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(tx, ty + 13, estimate_text_width(label, 12.0), 1),
                col,
            );
        }
        Some(link_rect)
    } else {
        None
    };

    TrayOverflowLayout {
        panel,
        item_rects,
        customize_link,
    }
}

// ============================================================================
// 2. Volume / Mixer Flyout
// ============================================================================

/// State passed to [`render_volume_flyout`].
#[derive(Debug, Clone)]
pub struct VolumeFlyoutState {
    /// Master volume level in `0..=100`.
    pub volume: u8,
    /// True when audio is muted.
    pub muted: bool,
    /// Live audio peak meter in `0.0..=1.0` (used on Win7 SndVolSSO green meter).
    pub peak_level: f32,
    /// Active playback device name (used on Win10/11 header).
    pub device_name: String,
    pub light_theme: bool,
    pub mixer_hovered: bool,
}

impl Default for VolumeFlyoutState {
    fn default() -> Self {
        Self {
            volume: 68,
            muted: false,
            peak_level: 0.42,
            device_name: "Speakers (vibeDOS High Definition Audio)".to_string(),
            light_theme: false,
            mixer_hovered: false,
        }
    }
}

/// Hit-test geometry returned by [`render_volume_flyout`].
#[derive(Debug, Clone, Default)]
pub struct VolumeFlyoutLayout {
    pub panel: FlyoutRect,
    pub slider_track: FlyoutRect,
    pub mute_button: FlyoutRect,
    pub mixer_link: Option<FlyoutRect>,
}

/// Renders the era-authentic Windows Volume / Mixer flyout.
///
/// - `Classic` / `WinXp` (`sndvol32`): `84x176` `EDGE_RAISED` gray dialog with
///   `Volume` title, vertical grooved track with tick marks, raised thumb, and
///   `Mute` checkbox.
/// - `Win7` (`SndVolSSO`): `90x252` Aero Glass floating popup with speaker icon
///   at top, blue-filled vertical track with glossy pill thumb, live green peak
///   meter bar, mute icon button, and blue `#0066CC` `Mixer` link at bottom.
/// - `Win10` / `Win11`: `360x104` flyout with output device header, speaker
///   icon, `#0078D7` / `#0067C0` horizontal slider + thumb, and numeric `0..100`
///   readout.
pub fn render_volume_flyout(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    era: FlyoutEra,
    anchor_right_x: i32,
    taskbar_top_y: i32,
    state: &VolumeFlyoutState,
    mut draw_text: Option<TextDrawFn<'_>>,
) -> VolumeFlyoutLayout {
    let vol = state.volume.min(100);
    let peak = if state.muted {
        0.0
    } else {
        state.peak_level.clamp(0.0, 1.0)
    };

    match era {
        FlyoutEra::Classic | FlyoutEra::WinXp => {
            let (fw, fh) = (84, 176);
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            draw_flyout_chrome(buf, bw, bh, panel, era, true);

            // Title "Volume"
            let title = "Volume";
            let tx = fx + (fw - estimate_text_width(title, 11.0)) / 2;
            emit_text(
                buf,
                bw,
                bh,
                tx,
                fy + 10,
                11.0,
                FlyoutFontStyle::Regular,
                [0x00, 0x00, 0x00, 0xFF],
                fx + fw - 4,
                title,
                &mut draw_text,
            );

            // Vertical grooved track with 11 tick marks on both sides
            let track = FlyoutRect::new(fx + 40, fy + 32, 4, 102);
            draw_classic_sunken_groove(buf, bw, bh, track);

            for i in 0..=10 {
                let ty = track.y + 4 + (i * (track.h - 8)) / 10;
                let tick_len = if i == 0 || i == 5 || i == 10 { 5 } else { 3 };
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(track.x - 4 - tick_len, ty, tick_len, 1),
                    [0x40, 0x40, 0x40, 0xFF],
                );
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(track.right() + 4, ty, tick_len, 1),
                    [0x40, 0x40, 0x40, 0xFF],
                );
            }

            // Raised 3D slider thumb
            let usable_h = track.h - 11;
            let thumb_y = track.y + ((100 - vol as i32) * usable_h) / 100;
            let thumb = FlyoutRect::new(fx + 31, thumb_y, 22, 11);
            let face = if era == FlyoutEra::WinXp {
                [0xEC, 0xE9, 0xD8, 0xFF]
            } else {
                [0xD4, 0xD0, 0xC8, 0xFF]
            };
            fill_rect(buf, bw, bh, thumb, face);
            draw_classic_bevel(buf, bw, bh, thumb, true);

            // Mute checkbox at bottom
            let cb = FlyoutRect::new(fx + 14, fy + 148, 13, 13);
            fill_rect(buf, bw, bh, cb, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_classic_bevel(buf, bw, bh, cb, false);
            if state.muted {
                draw_classic_checkmark(buf, bw, bh, cb.x + 3, cb.y + 3, [0x00, 0x00, 0x00, 0xFF]);
            }
            emit_text(
                buf,
                bw,
                bh,
                cb.right() + 6,
                cb.y + 1,
                11.0,
                FlyoutFontStyle::Regular,
                [0x00, 0x00, 0x00, 0xFF],
                fx + fw - 4,
                "Mute",
                &mut draw_text,
            );

            VolumeFlyoutLayout {
                panel,
                slider_track: FlyoutRect::new(fx + 22, track.y, 40, track.h),
                mute_button: FlyoutRect::new(cb.x, cb.y, fw - 24, 16),
                mixer_link: None,
            }
        }
        FlyoutEra::Win7 => {
            let (fw, fh) = (90, 252);
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            draw_flyout_chrome(buf, bw, bh, panel, era, false);

            // White inner client panel
            let inner = FlyoutRect::new(fx + 8, fy + 8, fw - 16, fh - 38);
            fill_rect(buf, bw, bh, inner, [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(buf, bw, bh, inner, [0x8E, 0x9B, 0xA8, 0xFF]);

            // Top speaker icon (24x24 centered)
            draw_speaker_icon(
                buf,
                bw,
                bh,
                fx + fw / 2 - 10,
                inner.y + 10,
                vol,
                state.muted,
                [0x2A, 0x4A, 0x6E, 0xFF],
                [0x33, 0x99, 0xFF, 0xFF],
            );

            // Crisp grooved vertical slider track + live green peak meter bar
            let track = FlyoutRect::new(fx + fw / 2 - 3, inner.y + 42, 6, 122);
            fill_rounded_rect(buf, bw, bh, track, 2, [0xE6, 0xEA, 0xEE, 0xFF]);
            draw_classic_sunken_groove(buf, bw, bh, track);
            stroke_rounded_rect(buf, bw, bh, track, 2, [0xAC, 0xB4, 0xBC, 0xFF]);

            // Blue filled portion below thumb
            let filled_h = ((vol as i32) * (track.h - 2)) / 100;
            if filled_h > 0 && !state.muted {
                let fill_r = FlyoutRect::new(
                    track.x + 1,
                    track.bottom() - 1 - filled_h,
                    track.w - 2,
                    filled_h,
                );
                fill_vgrad_rect(
                    buf,
                    bw,
                    bh,
                    fill_r,
                    [0x55, 0xB5, 0xFF, 0xFF],
                    [0x00, 0x78, 0xD7, 0xFF],
                );
            }

            // Live green peak meter bar (overlays inside the track, authentic SndVolSSO)
            let peak_h = (peak * (track.h - 2) as f32).round() as i32;
            if peak_h > 0 {
                let pr = FlyoutRect::new(
                    track.x + 1,
                    track.bottom() - 1 - peak_h,
                    track.w - 2,
                    peak_h,
                );
                fill_vgrad_rect(
                    buf,
                    bw,
                    bh,
                    pr,
                    [0x5E, 0xE6, 0x6A, 0xFF],
                    [0x19, 0xA8, 0x35, 0xFF],
                );
            }

            // 11 horizontal tick marks along the track
            for i in 0..=10 {
                let ty = track.y + 4 + (i * (track.h - 8)) / 10;
                let tw = if i == 0 || i == 5 || i == 10 { 5 } else { 3 };
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(track.right() + 5, ty, tw, 1),
                    [0x8E, 0x97, 0xA2, 0xFF],
                );
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(track.x - 5 - tw, ty, tw, 1),
                    [0x8E, 0x97, 0xA2, 0xFF],
                );
            }

            // Glossy Aero pill thumb
            let thumb_w = 24;
            let thumb_h = 11;
            let thumb_y = track.y + ((100 - vol as i32) * (track.h - thumb_h)) / 100;
            let thumb = FlyoutRect::new(fx + fw / 2 - thumb_w / 2, thumb_y, thumb_w, thumb_h);
            fill_rounded_rect(buf, bw, bh, thumb, 3, [0xE4, 0xEC, 0xF5, 0xFF]);
            // Top glossy sheen
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(thumb.x + 2, thumb.y + 1, thumb.w - 4, 4),
                [0xFF, 0xFF, 0xFF, 0xD8],
            );
            // Bottom blue-tinted gradient
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(thumb.x + 2, thumb.y + 5, thumb.w - 4, 4),
                [0xB8, 0xD8, 0xF5, 0xFF],
            );
            stroke_rounded_rect(buf, bw, bh, thumb, 3, [0x3C, 0x7F, 0xB1, 0xFF]);

            // Mute icon button below slider (with red slash badge when muted)
            let mute_btn = FlyoutRect::new(fx + fw / 2 - 14, inner.bottom() - 32, 28, 24);
            if state.muted {
                fill_rounded_rect(buf, bw, bh, mute_btn, 3, [0xFB, 0xE6, 0xE6, 0xFF]);
                stroke_rounded_rect(buf, bw, bh, mute_btn, 3, [0xC9, 0x4A, 0x4A, 0xFF]);
            } else {
                fill_rounded_rect(buf, bw, bh, mute_btn, 3, [0xF2, 0xF5, 0xF8, 0xFF]);
                stroke_rounded_rect(buf, bw, bh, mute_btn, 3, [0xB6, 0xC0, 0xCA, 0xFF]);
            }
            draw_speaker_icon(
                buf,
                bw,
                bh,
                mute_btn.x + 5,
                mute_btn.y + 4,
                vol,
                state.muted,
                [0x33, 0x4B, 0x63, 0xFF],
                [0x33, 0x99, 0xFF, 0xFF],
            );

            // Bottom blue "Mixer" link in Aero glass footer
            let mixer_label = "Mixer";
            let mixer_col = if state.mixer_hovered {
                [0x33, 0x99, 0xFF, 0xFF]
            } else {
                [0x00, 0x66, 0xCC, 0xFF]
            };
            let mx = fx + (fw - estimate_text_width(mixer_label, 12.0)) / 2;
            let my = fy + fh - 22;
            emit_text(
                buf,
                bw,
                bh,
                mx,
                my,
                12.0,
                FlyoutFontStyle::Regular,
                mixer_col,
                fx + fw - 6,
                mixer_label,
                &mut draw_text,
            );
            if state.mixer_hovered {
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(mx, my + 13, estimate_text_width(mixer_label, 12.0), 1),
                    mixer_col,
                );
            }

            VolumeFlyoutLayout {
                panel,
                slider_track: FlyoutRect::new(fx + 20, track.y, fw - 40, track.h),
                mute_button: mute_btn,
                mixer_link: Some(FlyoutRect::new(fx + 14, fy + fh - 25, fw - 28, 20)),
            }
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            let (fw, fh) = (360, 104);
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            let light = state.light_theme && era == FlyoutEra::Win11;
            draw_flyout_chrome(buf, bw, bh, panel, era, light);

            let fg = if light {
                [0x1A, 0x1A, 0x1A, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            let accent = if era == FlyoutEra::Win11 {
                if light {
                    [0x00, 0x67, 0xC0, 0xFF]
                } else {
                    [0x60, 0xCD, 0xFF, 0xFF]
                }
            } else {
                [0x00, 0x78, 0xD7, 0xFF]
            };
            let track_bg = if light {
                [0x00, 0x00, 0x00, 0x38]
            } else {
                [0xFF, 0xFF, 0xFF, 0x42]
            };

            // Output device header
            let device = if state.device_name.is_empty() {
                "Speakers (vibeDOS High Definition Audio)"
            } else {
                &state.device_name
            };
            emit_text(
                buf,
                bw,
                bh,
                fx + 18,
                fy + 16,
                14.0,
                FlyoutFontStyle::Regular,
                fg,
                fx + fw - 36,
                device,
                &mut draw_text,
            );

            // Speaker mute button on left
            let mute_btn = FlyoutRect::new(fx + 14, fy + 50, 36, 36);
            draw_speaker_icon(
                buf,
                bw,
                bh,
                mute_btn.x + 8,
                mute_btn.y + 10,
                vol,
                state.muted,
                fg,
                fg,
            );

            // Horizontal slider track
            let track = FlyoutRect::new(fx + 58, fy + 66, 232, 4);
            fill_rounded_rect(buf, bw, bh, track, 2, track_bg);

            let fill_w = ((vol as i32) * track.w) / 100;
            if fill_w > 0 && !state.muted {
                fill_rounded_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(track.x, track.y, fill_w, track.h),
                    2,
                    accent,
                );
            }

            // Slider thumb
            let thumb_cx = track.x + ((vol as i32) * track.w) / 100;
            let thumb_cy = track.y + track.h / 2;
            if era == FlyoutEra::Win11 {
                // Win11 circular thumb with white ring and accent core
                fill_circle_aa(buf, bw, bh, thumb_cx as f32, thumb_cy as f32, 9.0, [0x45, 0x45, 0x45, 0xFF]);
                fill_circle_aa(buf, bw, bh, thumb_cx as f32, thumb_cy as f32, 8.0, [0xFF, 0xFF, 0xFF, 0xFF]);
                fill_circle_aa(buf, bw, bh, thumb_cx as f32, thumb_cy as f32, 4.5, accent);
            } else {
                // Win10 vertical rounded pill thumb
                let pill = FlyoutRect::new(thumb_cx - 4, thumb_cy - 11, 8, 22);
                fill_rounded_rect(buf, bw, bh, pill, 4, accent);
            }

            // Numeric readout 0..100
            let readout = format!("{}", if state.muted { 0 } else { vol });
            emit_text(
                buf,
                bw,
                bh,
                fx + 306,
                fy + 56,
                20.0,
                FlyoutFontStyle::Regular,
                fg,
                fx + fw - 10,
                &readout,
                &mut draw_text,
            );

            VolumeFlyoutLayout {
                panel,
                slider_track: FlyoutRect::new(track.x, track.y - 12, track.w, 28),
                mute_button: mute_btn,
                mixer_link: None,
            }
        }
    }
}

/// Interactive hit-test result for a click or drag inside [`render_volume_flyout`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeFlyoutHit {
    Outside,
    Panel,
    Slider { volume: u8 },
    MuteButton,
    MixerLink,
}

/// Performs interactive hit-testing against a [`VolumeFlyoutLayout`].
pub fn hit_test_volume_flyout(
    layout: &VolumeFlyoutLayout,
    era: FlyoutEra,
    px: i32,
    py: i32,
) -> VolumeFlyoutHit {
    if !layout.panel.contains(px, py) {
        return VolumeFlyoutHit::Outside;
    }
    if let Some(link) = layout.mixer_link {
        if link.contains(px, py) {
            return VolumeFlyoutHit::MixerLink;
        }
    }
    if layout.mute_button.contains(px, py) {
        return VolumeFlyoutHit::MuteButton;
    }
    if layout.slider_track.contains(px, py) {
        let vol = match era {
            FlyoutEra::Win10 | FlyoutEra::Win11 => {
                let w = layout.slider_track.w.max(1);
                (((px - layout.slider_track.x) * 100) / w).clamp(0, 100) as u8
            }
            FlyoutEra::Classic | FlyoutEra::WinXp | FlyoutEra::Win7 => {
                let h = layout.slider_track.h.max(1);
                (((layout.slider_track.bottom() - py) * 100) / h).clamp(0, 100) as u8
            }
        };
        return VolumeFlyoutHit::Slider { volume: vol };
    }
    VolumeFlyoutHit::Panel
}

// ============================================================================
// 2b. Full Windows Volume Mixer Window (SndVol.exe / sndvol32.exe)
// ============================================================================

/// Visual 32x32 icon category for a Volume Mixer column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MixerAppIconKind {
    Speakers,
    SystemSounds,
    Browser,
    MediaPlayer,
    Terminal,
    GenericApp,
}

/// Single per-application audio session column in [`VolumeMixerState`].
#[derive(Debug, Clone, PartialEq)]
pub struct VolumeMixerSession {
    pub id: u32,
    pub name: String,
    /// Session volume in `0..=100`.
    pub volume: u8,
    pub muted: bool,
    /// Live audio peak meter in `0.0..=1.0`.
    pub peak_level: f32,
    pub icon: MixerAppIconKind,
}

impl VolumeMixerSession {
    pub fn new(
        id: u32,
        name: impl Into<String>,
        volume: u8,
        muted: bool,
        peak_level: f32,
        icon: MixerAppIconKind,
    ) -> Self {
        Self {
            id,
            name: name.into(),
            volume: volume.min(100),
            muted,
            peak_level: peak_level.clamp(0.0, 1.0),
            icon,
        }
    }
}

/// State passed to [`render_volume_mixer_window`].
#[derive(Debug, Clone)]
pub struct VolumeMixerState {
    pub device_name: String,
    /// Master device volume in `0..=100`.
    pub master_volume: u8,
    pub master_muted: bool,
    /// Live master audio peak meter in `0.0..=1.0`.
    pub master_peak_level: f32,
    pub sessions: Vec<VolumeMixerSession>,
    /// Column index (`0` = Device, `i + 1` = session `i`) whose mute button is hovered.
    pub hovered_mute_col: Option<usize>,
    /// Column index (`0` = Device, `i + 1` = session `i`) currently being dragged.
    pub active_slider_col: Option<usize>,
    pub light_theme: bool,
}

impl Default for VolumeMixerState {
    fn default() -> Self {
        Self {
            device_name: "Speakers".to_string(),
            master_volume: 75,
            master_muted: false,
            master_peak_level: 0.42,
            sessions: vec![
                VolumeMixerSession::new(
                    1,
                    "System Sounds",
                    100,
                    false,
                    0.18,
                    MixerAppIconKind::SystemSounds,
                ),
                VolumeMixerSession::new(
                    2,
                    "Internet Explorer",
                    100,
                    false,
                    0.34,
                    MixerAppIconKind::Browser,
                ),
                VolumeMixerSession::new(
                    3,
                    "Windows Media Player",
                    85,
                    false,
                    0.56,
                    MixerAppIconKind::MediaPlayer,
                ),
            ],
            hovered_mute_col: None,
            active_slider_col: None,
            light_theme: true,
        }
    }
}

/// Hit-test geometry for a single vertical channel strip inside Volume Mixer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct VolumeMixerChannelLayout {
    /// `None` for the left `Device` master column, `Some(session_id)` for an app column.
    pub session_id: Option<u32>,
    pub column_rect: FlyoutRect,
    pub icon_rect: FlyoutRect,
    pub slider_track: FlyoutRect,
    pub thumb_rect: FlyoutRect,
    pub mute_button: FlyoutRect,
}

/// Complete hit-test geometry returned by [`render_volume_mixer_window`].
#[derive(Debug, Clone, Default)]
pub struct VolumeMixerLayout {
    pub window_rect: FlyoutRect,
    pub title_bar: FlyoutRect,
    pub close_button: FlyoutRect,
    pub divider_x: i32,
    pub device_channel: VolumeMixerChannelLayout,
    pub app_channels: Vec<VolumeMixerChannelLayout>,
}

/// Interactive click/drag hit-test result for Volume Mixer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeMixerHit {
    Outside,
    WindowBody,
    TitleBar,
    CloseButton,
    MasterSlider { volume: u8 },
    MasterMuteButton,
    SessionSlider { session_id: u32, volume: u8 },
    SessionMuteButton { session_id: u32 },
}

/// Maps a vertical cursor coordinate `py` onto a `0..=100` slider volume for `track`.
pub fn vertical_slider_volume_from_y(track: FlyoutRect, py: i32) -> u8 {
    let h = track.h.max(1);
    (((track.bottom() - py) * 100) / h).clamp(0, 100) as u8
}

/// Performs interactive click/drag hit-testing against a [`VolumeMixerLayout`].
pub fn hit_test_volume_mixer(layout: &VolumeMixerLayout, px: i32, py: i32) -> VolumeMixerHit {
    if !layout.window_rect.contains(px, py) {
        return VolumeMixerHit::Outside;
    }
    if layout.close_button.contains(px, py) {
        return VolumeMixerHit::CloseButton;
    }
    if layout.title_bar.contains(px, py) {
        return VolumeMixerHit::TitleBar;
    }
    if layout.device_channel.mute_button.contains(px, py) {
        return VolumeMixerHit::MasterMuteButton;
    }
    if layout.device_channel.slider_track.contains(px, py)
        || layout.device_channel.thumb_rect.contains(px, py)
    {
        return VolumeMixerHit::MasterSlider {
            volume: vertical_slider_volume_from_y(layout.device_channel.slider_track, py),
        };
    }
    for ch in &layout.app_channels {
        let sid = ch.session_id.unwrap_or(0);
        if ch.mute_button.contains(px, py) {
            return VolumeMixerHit::SessionMuteButton { session_id: sid };
        }
        if ch.slider_track.contains(px, py) || ch.thumb_rect.contains(px, py) {
            return VolumeMixerHit::SessionSlider {
                session_id: sid,
                volume: vertical_slider_volume_from_y(ch.slider_track, py),
            };
        }
    }
    VolumeMixerHit::WindowBody
}

/// Computes updated slider volume (`0..=100`) while dragging a captured mixer column
/// (`active_col == 0` for Master Device, `active_col == i + 1` for session `i`).
pub fn apply_volume_mixer_drag(
    layout: &VolumeMixerLayout,
    active_col: usize,
    py: i32,
) -> Option<u8> {
    if active_col == 0 {
        return Some(vertical_slider_volume_from_y(
            layout.device_channel.slider_track,
            py,
        ));
    }
    let ch = layout.app_channels.get(active_col - 1)?;
    Some(vertical_slider_volume_from_y(ch.slider_track, py))
}

/// Renders the full 1:1 Windows Volume Mixer window (`SndVol.exe` / `sndvol32.exe`):
/// left `Device` column (`Speakers`), crisp vertical divider, and right
/// `Applications` columns (`System Sounds` + active apps), each with its own
/// 32x32 icon, vertical slider with 11 horizontal tick marks, live green peak
/// meter bar, and bottom mute toggle button with red slash when muted.
pub fn render_volume_mixer_window(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    era: FlyoutEra,
    origin_x: i32,
    origin_y: i32,
    state: &VolumeMixerState,
    mut draw_text: Option<TextDrawFn<'_>>,
) -> VolumeMixerLayout {
    let device_col_w = 114;
    let app_col_w = 104;
    let app_count = state.sessions.len().max(1) as i32;
    let divider_gap = 16;
    let pad_x = 14;
    let title_h = 30;
    let win_w = pad_x * 2 + device_col_w + divider_gap + app_count * app_col_w;
    let win_h = 312;

    let wx = origin_x.clamp(4, (bw as i32 - win_w - 4).max(4));
    let wy = origin_y.clamp(4, (bh as i32 - win_h - 4).max(4));
    let window_rect = FlyoutRect::new(wx, wy, win_w, win_h);
    let title_bar = FlyoutRect::new(wx, wy, win_w, title_h);

    let is_dark = matches!(era, FlyoutEra::Win10 | FlyoutEra::Win11) && !state.light_theme;

    // Window outer chrome
    draw_flyout_chrome(buf, bw, bh, window_rect, era, !is_dark);

    let (client_rect, close_button) = match era {
        FlyoutEra::Classic | FlyoutEra::WinXp => {
            let tb = FlyoutRect::new(wx + 3, wy + 3, win_w - 6, 22);
            let tb_col = if era == FlyoutEra::WinXp {
                [0x0A, 0x5E, 0xD6, 0xFF]
            } else {
                [0x00, 0x00, 0x80, 0xFF]
            };
            fill_rect(buf, bw, bh, tb, tb_col);
            let close = FlyoutRect::new(tb.right() - 19, tb.y + 3, 16, 16);
            fill_rect(buf, bw, bh, close, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_classic_bevel(buf, bw, bh, close, true);
            draw_close_x_glyph(buf, bw, bh, close.x + 4, close.y + 4, [0x00, 0x00, 0x00, 0xFF]);
            (
                FlyoutRect::new(wx + 4, wy + 27, win_w - 8, win_h - 31),
                close,
            )
        }
        FlyoutEra::Win7 => {
            // Aero Glass glossy title bar header + red close button
            let close = FlyoutRect::new(wx + win_w - 38, wy + 1, 30, 19);
            fill_vgrad_rect(
                buf,
                bw,
                bh,
                close,
                [0xE6, 0x8B, 0x7E, 0xFF],
                [0xC2, 0x39, 0x2B, 0xFF],
            );
            stroke_rect(buf, bw, bh, close, [0x7A, 0x26, 0x1E, 0xFF]);
            draw_close_x_glyph(buf, bw, bh, close.x + 11, close.y + 5, [0xFF, 0xFF, 0xFF, 0xFF]);

            let client = FlyoutRect::new(wx + 7, wy + title_h, win_w - 14, win_h - title_h - 7);
            fill_rect(buf, bw, bh, client, [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(buf, bw, bh, client, [0x8E, 0x9B, 0xA8, 0xFF]);
            (client, close)
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            let tb_bg = if is_dark {
                [0x24, 0x24, 0x24, 0xFF]
            } else {
                [0xF3, 0xF3, 0xF3, 0xFF]
            };
            fill_rect(buf, bw, bh, FlyoutRect::new(wx + 1, wy + 1, win_w - 2, title_h - 1), tb_bg);
            let close = FlyoutRect::new(wx + win_w - 36, wy + 1, 35, title_h - 1);
            let close_fg = if is_dark {
                [0xEE, 0xEE, 0xEE, 0xFF]
            } else {
                [0x22, 0x22, 0x22, 0xFF]
            };
            draw_close_x_glyph(buf, bw, bh, close.x + 13, close.y + 10, close_fg);

            let client_bg = if is_dark {
                [0x1E, 0x1E, 0x1E, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            let client = FlyoutRect::new(wx + 1, wy + title_h, win_w - 2, win_h - title_h - 1);
            fill_rect(buf, bw, bh, client, client_bg);
            (client, close)
        }
    };

    // Title text
    let dev_short = if state.device_name.is_empty() {
        "Speakers"
    } else {
        state.device_name.as_str()
    };
    let title_str = match era {
        FlyoutEra::Classic | FlyoutEra::WinXp => "Volume Control".to_string(),
        _ => format!("Volume Mixer - {dev_short}"),
    };
    let title_fg = match era {
        FlyoutEra::Classic | FlyoutEra::WinXp => [0xFF, 0xFF, 0xFF, 0xFF],
        FlyoutEra::Win7 => [0x11, 0x1E, 0x2B, 0xFF],
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            if is_dark {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x1A, 0x1A, 0x1A, 0xFF]
            }
        }
    };
    emit_text(
        buf,
        bw,
        bh,
        wx + 10,
        wy + 8,
        12.0,
        FlyoutFontStyle::Regular,
        title_fg,
        close_button.x - 6,
        &title_str,
        &mut draw_text,
    );

    // Section headers: "Device" on left, "Applications" on right
    let header_col = match era {
        FlyoutEra::Win7 => [0x00, 0x33, 0x99, 0xFF],
        FlyoutEra::Classic | FlyoutEra::WinXp => [0x00, 0x00, 0x00, 0xFF],
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            if is_dark {
                [0x7C, 0xC8, 0xFF, 0xFF]
            } else {
                [0x00, 0x5A, 0x9E, 0xFF]
            }
        }
    };
    let label_col = if is_dark {
        [0xF0, 0xF0, 0xF0, 0xFF]
    } else {
        [0x1E, 0x1E, 0x1E, 0xFF]
    };
    let divider_col = if is_dark {
        [0x3E, 0x3E, 0x3E, 0xFF]
    } else {
        [0xD2, 0xDA, 0xE2, 0xFF]
    };

    let device_col_x = wx + pad_x;
    let divider_x = device_col_x + device_col_w + divider_gap / 2;
    let apps_start_x = device_col_x + device_col_w + divider_gap;

    emit_text(
        buf,
        bw,
        bh,
        device_col_x + 6,
        client_rect.y + 8,
        12.0,
        FlyoutFontStyle::Semibold,
        header_col,
        divider_x - 4,
        "Device",
        &mut draw_text,
    );
    emit_text(
        buf,
        bw,
        bh,
        apps_start_x + 6,
        client_rect.y + 8,
        12.0,
        FlyoutFontStyle::Semibold,
        header_col,
        client_rect.right() - 8,
        "Applications",
        &mut draw_text,
    );

    // Vertical divider between Device and Applications
    fill_rect(
        buf,
        bw,
        bh,
        FlyoutRect::new(divider_x, client_rect.y + 10, 1, client_rect.h - 20),
        divider_col,
    );
    if matches!(era, FlyoutEra::Classic | FlyoutEra::WinXp) {
        fill_rect(
            buf,
            bw,
            bh,
            FlyoutRect::new(divider_x + 1, client_rect.y + 10, 1, client_rect.h - 20),
            [0xFF, 0xFF, 0xFF, 0xFF],
        );
    }

    // Left master Device channel
    let device_channel = draw_mixer_channel_column(
        buf,
        bw,
        bh,
        era,
        is_dark,
        FlyoutRect::new(device_col_x, client_rect.y + 28, device_col_w, client_rect.h - 36),
        None,
        dev_short,
        MixerAppIconKind::Speakers,
        state.master_volume,
        state.master_muted,
        state.master_peak_level,
        state.hovered_mute_col == Some(0),
        state.active_slider_col == Some(0),
        label_col,
        &mut draw_text,
    );

    // Right Applications channels
    let mut app_channels = Vec::with_capacity(state.sessions.len());
    if state.sessions.is_empty() {
        emit_text(
            buf,
            bw,
            bh,
            apps_start_x + 8,
            client_rect.y + 110,
            11.0,
            FlyoutFontStyle::Regular,
            [0x70, 0x78, 0x80, 0xFF],
            client_rect.right() - 8,
            "No apps",
            &mut draw_text,
        );
    } else {
        for (idx, sess) in state.sessions.iter().enumerate() {
            let cx = apps_start_x + (idx as i32) * app_col_w;
            let eff_peak = if state.master_muted || sess.muted {
                0.0
            } else {
                (sess.peak_level * (state.master_volume as f32 / 100.0)).clamp(0.0, 1.0)
            };
            let ch = draw_mixer_channel_column(
                buf,
                bw,
                bh,
                era,
                is_dark,
                FlyoutRect::new(cx, client_rect.y + 28, app_col_w, client_rect.h - 36),
                Some(sess.id),
                &sess.name,
                sess.icon,
                sess.volume,
                sess.muted,
                eff_peak,
                state.hovered_mute_col == Some(idx + 1),
                state.active_slider_col == Some(idx + 1),
                label_col,
                &mut draw_text,
            );
            app_channels.push(ch);
        }
    }

    VolumeMixerLayout {
        window_rect,
        title_bar,
        close_button,
        divider_x,
        device_channel,
        app_channels,
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_mixer_channel_column(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    era: FlyoutEra,
    is_dark: bool,
    col_rect: FlyoutRect,
    session_id: Option<u32>,
    label: &str,
    icon_kind: MixerAppIconKind,
    volume: u8,
    muted: bool,
    peak_level: f32,
    mute_hovered: bool,
    slider_active: bool,
    label_col: [u8; 4],
    draw_text: &mut Option<TextDrawFn<'_>>,
) -> VolumeMixerChannelLayout {
    let vol = volume.min(100);
    let peak = if muted { 0.0 } else { peak_level.clamp(0.0, 1.0) };
    let cx = col_rect.x + col_rect.w / 2;

    // Centered column name (clipped to column width)
    let short_label = if label.len() > 14 {
        &label[..14]
    } else {
        label
    };
    let lx = cx - estimate_text_width(short_label, 11.0) / 2;
    emit_text(
        buf,
        bw,
        bh,
        lx.max(col_rect.x + 2),
        col_rect.y + 2,
        11.0,
        FlyoutFontStyle::Regular,
        label_col,
        col_rect.right() - 2,
        short_label,
        draw_text,
    );

    // 32x32 application / device icon
    let icon_rect = FlyoutRect::new(cx - 16, col_rect.y + 22, 32, 32);
    draw_mixer_icon_32(buf, bw, bh, icon_rect.x, icon_rect.y, icon_kind, vol, muted);

    // Grooved vertical slider track with 11 horizontal tick marks + live green peak meter
    let track = FlyoutRect::new(cx - 3, col_rect.y + 64, 6, 122);
    let track_bg = if is_dark {
        [0x36, 0x36, 0x36, 0xFF]
    } else {
        [0xE6, 0xEA, 0xEE, 0xFF]
    };
    let track_border = if is_dark {
        [0x5A, 0x5A, 0x5A, 0xFF]
    } else {
        [0xAC, 0xB4, 0xBC, 0xFF]
    };
    fill_rounded_rect(buf, bw, bh, track, 2, track_bg);
    if matches!(era, FlyoutEra::Classic | FlyoutEra::WinXp | FlyoutEra::Win7) {
        draw_classic_sunken_groove(buf, bw, bh, track);
    }
    stroke_rounded_rect(buf, bw, bh, track, 2, track_border);

    // Blue fill below thumb
    let filled_h = ((vol as i32) * (track.h - 2)) / 100;
    if filled_h > 0 && !muted {
        let fill_r = FlyoutRect::new(
            track.x + 1,
            track.bottom() - 1 - filled_h,
            track.w - 2,
            filled_h,
        );
        fill_vgrad_rect(
            buf,
            bw,
            bh,
            fill_r,
            [0x55, 0xB5, 0xFF, 0xFF],
            [0x00, 0x78, 0xD7, 0xFF],
        );
    }

    // Live green peak meter bar inside track
    let peak_h = (peak * (track.h - 2) as f32).round() as i32;
    if peak_h > 0 {
        let pr = FlyoutRect::new(
            track.x + 1,
            track.bottom() - 1 - peak_h,
            track.w - 2,
            peak_h,
        );
        fill_vgrad_rect(
            buf,
            bw,
            bh,
            pr,
            [0x5E, 0xE6, 0x6A, 0xFF],
            [0x19, 0xA8, 0x35, 0xFF],
        );
    }

    // 11 horizontal tick marks on both sides of the track
    let tick_col = if is_dark {
        [0x7A, 0x7A, 0x7A, 0xFF]
    } else {
        [0x8E, 0x97, 0xA2, 0xFF]
    };
    for i in 0..=10 {
        let ty = track.y + 4 + (i * (track.h - 8)) / 10;
        let tw = if i == 0 || i == 5 || i == 10 { 5 } else { 3 };
        fill_rect(buf, bw, bh, FlyoutRect::new(track.right() + 5, ty, tw, 1), tick_col);
        fill_rect(buf, bw, bh, FlyoutRect::new(track.x - 5 - tw, ty, tw, 1), tick_col);
    }

    // Slider thumb
    let thumb_w = 24;
    let thumb_h = 11;
    let thumb_y = track.y + ((100 - vol as i32) * (track.h - thumb_h)) / 100;
    let thumb_rect = FlyoutRect::new(cx - thumb_w / 2, thumb_y, thumb_w, thumb_h);
    match era {
        FlyoutEra::Classic | FlyoutEra::WinXp => {
            let face = if era == FlyoutEra::WinXp {
                [0xEC, 0xE9, 0xD8, 0xFF]
            } else {
                [0xD4, 0xD0, 0xC8, 0xFF]
            };
            fill_rect(buf, bw, bh, thumb_rect, face);
            draw_classic_bevel(buf, bw, bh, thumb_rect, true);
        }
        FlyoutEra::Win7 => {
            fill_rounded_rect(buf, bw, bh, thumb_rect, 3, [0xE4, 0xEC, 0xF5, 0xFF]);
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(thumb_rect.x + 2, thumb_rect.y + 1, thumb_rect.w - 4, 4),
                [0xFF, 0xFF, 0xFF, 0xD8],
            );
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(thumb_rect.x + 2, thumb_rect.y + 5, thumb_rect.w - 4, 4),
                if slider_active {
                    [0x86, 0xC4, 0xF8, 0xFF]
                } else {
                    [0xB8, 0xD8, 0xF5, 0xFF]
                },
            );
            stroke_rounded_rect(buf, bw, bh, thumb_rect, 3, [0x3C, 0x7F, 0xB1, 0xFF]);
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            let tcol = if slider_active {
                [0x33, 0x99, 0xFF, 0xFF]
            } else {
                [0x00, 0x78, 0xD7, 0xFF]
            };
            fill_rounded_rect(buf, bw, bh, thumb_rect, 4, tcol);
        }
    }

    // Bottom mute button
    let mute_button = FlyoutRect::new(cx - 14, track.bottom() + 14, 28, 24);
    if matches!(era, FlyoutEra::Classic | FlyoutEra::WinXp) {
        let cb = FlyoutRect::new(cx - 24, track.bottom() + 18, 13, 13);
        fill_rect(buf, bw, bh, cb, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_classic_bevel(buf, bw, bh, cb, false);
        if muted {
            draw_classic_checkmark(buf, bw, bh, cb.x + 3, cb.y + 3, [0x00, 0x00, 0x00, 0xFF]);
        }
        emit_text(
            buf,
            bw,
            bh,
            cb.right() + 5,
            cb.y + 1,
            10.5,
            FlyoutFontStyle::Regular,
            [0x00, 0x00, 0x00, 0xFF],
            col_rect.right() - 2,
            "Mute",
            draw_text,
        );
    } else {
        let (btn_bg, btn_border) = if muted {
            ([0xFB, 0xE6, 0xE6, 0xFF], [0xC9, 0x4A, 0x4A, 0xFF])
        } else if mute_hovered {
            ([0xE5, 0xF1, 0xFB, 0xFF], [0x5B, 0x9B, 0xD5, 0xFF])
        } else if is_dark {
            ([0x2E, 0x2E, 0x2E, 0xFF], [0x50, 0x50, 0x50, 0xFF])
        } else {
            ([0xF2, 0xF5, 0xF8, 0xFF], [0xB6, 0xC0, 0xCA, 0xFF])
        };
        fill_rounded_rect(buf, bw, bh, mute_button, 3, btn_bg);
        stroke_rounded_rect(buf, bw, bh, mute_button, 3, btn_border);
        let spk_body = if is_dark && !muted {
            [0xEE, 0xEE, 0xEE, 0xFF]
        } else {
            [0x33, 0x4B, 0x63, 0xFF]
        };
        draw_speaker_icon(
            buf,
            bw,
            bh,
            mute_button.x + 5,
            mute_button.y + 4,
            vol,
            muted,
            spk_body,
            [0x33, 0x99, 0xFF, 0xFF],
        );
    }

    VolumeMixerChannelLayout {
        session_id,
        column_rect: col_rect,
        icon_rect,
        slider_track: FlyoutRect::new(cx - 18, track.y, 36, track.h),
        thumb_rect,
        mute_button: if matches!(era, FlyoutEra::Classic | FlyoutEra::WinXp) {
            FlyoutRect::new(cx - 26, track.bottom() + 14, 56, 20)
        } else {
            mute_button
        },
    }
}

fn draw_close_x_glyph(buf: &mut [u8], bw: usize, bh: usize, x: i32, y: i32, col: [u8; 4]) {
    for i in 0..8 {
        blend_pixel(buf, bw, bh, x + i, y + i, col);
        blend_pixel(buf, bw, bh, x + 7 - i, y + i, col);
    }
}

fn draw_mixer_icon_32(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    kind: MixerAppIconKind,
    volume: u8,
    muted: bool,
) {
    match kind {
        MixerAppIconKind::Speakers => {
            // 32x32 desktop speaker enclosure with woofer cone and tweeter
            let body = FlyoutRect::new(x + 4, y + 3, 16, 26);
            fill_rounded_rect(buf, bw, bh, body, 3, [0x45, 0x52, 0x60, 0xFF]);
            stroke_rounded_rect(buf, bw, bh, body, 3, [0x26, 0x30, 0x3A, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 12) as f32, (y + 10) as f32, 3.0, [0x92, 0xA4, 0xB8, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 12) as f32, (y + 21) as f32, 5.5, [0x20, 0x28, 0x30, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 12) as f32, (y + 21) as f32, 2.2, [0xB4, 0xC4, 0xD4, 0xFF]);
            if muted {
                draw_red_mute_slash_badge(buf, bw, bh, x + 23, y + 23, 6.0);
            } else if volume > 0 {
                let wcol = [0x29, 0x8F, 0xEA, 0xFF];
                fill_rect(buf, bw, bh, FlyoutRect::new(x + 23, y + 12, 2, 8), wcol);
                if volume >= 40 {
                    fill_rect(buf, bw, bh, FlyoutRect::new(x + 26, y + 9, 2, 14), wcol);
                }
                if volume >= 75 {
                    fill_rect(buf, bw, bh, FlyoutRect::new(x + 29, y + 6, 2, 20), wcol);
                }
            }
        }
        MixerAppIconKind::SystemSounds => {
            // Classic Windows megaphone / bell chime emblem
            let card = FlyoutRect::new(x + 3, y + 4, 26, 24);
            fill_rounded_rect(buf, bw, bh, card, 4, [0xEA, 0xF3, 0xFC, 0xFF]);
            stroke_rounded_rect(buf, bw, bh, card, 4, [0x5A, 0x8F, 0xC4, 0xFF]);
            draw_speaker_icon(
                buf,
                bw,
                bh,
                x + 7,
                y + 8,
                volume,
                muted,
                [0x23, 0x5B, 0x99, 0xFF],
                [0x33, 0x99, 0xFF, 0xFF],
            );
        }
        MixerAppIconKind::Browser => {
            // Blue globe + golden orbit ring
            fill_circle_aa(buf, bw, bh, (x + 16) as f32, (y + 16) as f32, 12.0, [0x1C, 0x82, 0xE6, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 16) as f32, (y + 16) as f32, 7.5, [0x66, 0xB8, 0xFF, 0xFF]);
            draw_line_aa(
                buf,
                bw,
                bh,
                (x + 5) as f32,
                (y + 23) as f32,
                (x + 27) as f32,
                (y + 9) as f32,
                2.0,
                [0xF5, 0xC4, 0x3D, 0xFF],
            );
        }
        MixerAppIconKind::MediaPlayer => {
            // Blue media circle + white play triangle
            fill_circle_aa(buf, bw, bh, (x + 16) as f32, (y + 16) as f32, 12.0, [0x17, 0x72, 0xC8, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 16) as f32, (y + 16) as f32, 9.5, [0x3D, 0xA0, 0xF5, 0xFF]);
            for col_i in 0..8 {
                let half = 7 - col_i;
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(x + 13 + col_i, y + 16 - half, 1, half * 2 + 1),
                    [0xFF, 0xFF, 0xFF, 0xFF],
                );
            }
        }
        MixerAppIconKind::Terminal => {
            let win = FlyoutRect::new(x + 3, y + 5, 26, 22);
            fill_rounded_rect(buf, bw, bh, win, 2, [0x14, 0x18, 0x1E, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 4, y + 6, 24, 4), [0x33, 0x6B, 0xAD, 0xFF]);
            stroke_rect(buf, bw, bh, win, [0x58, 0x64, 0x72, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 7, y + 14, 6, 2), [0xD8, 0xE2, 0xEC, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 15, y + 18, 6, 2), [0xD8, 0xE2, 0xEC, 0xFF]);
        }
        MixerAppIconKind::GenericApp => {
            let win = FlyoutRect::new(x + 3, y + 5, 26, 22);
            fill_rounded_rect(buf, bw, bh, win, 3, [0xF0, 0xF4, 0xF8, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 4, y + 6, 24, 5), [0x2B, 0x73, 0xC4, 0xFF]);
            stroke_rounded_rect(buf, bw, bh, win, 3, [0x6E, 0x82, 0x98, 0xFF]);
        }
    }
}

fn draw_red_mute_slash_badge(buf: &mut [u8], bw: usize, bh: usize, cx: i32, cy: i32, radius: f32) {
    let red = [0xD9, 0x26, 0x26, 0xFF];
    fill_circle_aa(buf, bw, bh, cx as f32, cy as f32, radius, red);
    fill_circle_aa(
        buf,
        bw,
        bh,
        cx as f32,
        cy as f32,
        (radius - 1.6).max(1.0),
        [0xFF, 0xFF, 0xFF, 0xFF],
    );
    let d = radius * 0.65;
    draw_line_aa(
        buf,
        bw,
        bh,
        cx as f32 - d,
        cy as f32 - d,
        cx as f32 + d,
        cy as f32 + d,
        1.6,
        red,
    );
}

// ============================================================================
// 3. Network Flyout - Single Real vibeDOS Virtual Ethernet Adapter Only
// ============================================================================

/// Formats a byte counter into a concise human-readable unit (`B`, `KB`, `MB`, `GB`).
fn format_net_bytes(bytes: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = 1024 * 1024;
    const GB: u64 = 1024 * 1024 * 1024;
    if bytes >= GB {
        format!("{:.1} GB", bytes as f64 / GB as f64)
    } else if bytes >= MB {
        format!("{:.1} MB", bytes as f64 / MB as f64)
    } else if bytes >= KB {
        format!("{:.1} KB", bytes as f64 / KB as f64)
    } else {
        format!("{bytes} B")
    }
}

/// State passed to [`render_network_flyout`].
///
/// Exposes ONLY the single real `vibeDOS Virtual Ethernet Adapter` NIC with
/// zero spoofed Wi-Fi networks or fake wireless radios.
#[derive(Debug, Clone)]
pub struct NetworkFlyoutState {
    /// Optional override for the connection name. When empty, defaults to
    /// `Local Area Connection` (Classic/XP/Win7) or `Ethernet` (Win10/11).
    pub adapter_name: String,
    /// Real NIC driver name (`vibeDOS Virtual Ethernet Adapter`).
    pub driver_name: String,
    /// Connectivity status label (`Internet access` / `Connected`).
    pub status_text: String,
    /// True when the virtual Ethernet link is up.
    pub connected: bool,
    /// True when the NIC advertises unlimited host-speed link.
    pub link_speed_unlimited: bool,
    /// IPv4 address assigned to the adapter (default `10.0.2.15`).
    pub ipv4_address: String,
    /// Live transmitted byte counter.
    pub tx_bytes: u64,
    /// Live received byte counter.
    pub rx_bytes: u64,
    /// Live transmitted packet counter.
    pub tx_packets: u64,
    /// Live received packet counter.
    pub rx_packets: u64,
    pub adapter_hovered: bool,
    pub settings_link_hovered: bool,
    pub light_theme: bool,
}

impl Default for NetworkFlyoutState {
    fn default() -> Self {
        Self {
            adapter_name: String::new(),
            driver_name: "vibeDOS Virtual Ethernet Adapter".to_string(),
            status_text: "Internet access".to_string(),
            connected: true,
            link_speed_unlimited: true,
            ipv4_address: "10.0.2.15".to_string(),
            tx_bytes: 0,
            rx_bytes: 0,
            tx_packets: 0,
            rx_packets: 0,
            adapter_hovered: false,
            settings_link_hovered: false,
            light_theme: false,
        }
    }
}

impl NetworkFlyoutState {
    fn resolved_adapter_name(&self, era: FlyoutEra) -> &str {
        if !self.adapter_name.is_empty() {
            &self.adapter_name
        } else {
            match era {
                FlyoutEra::Classic | FlyoutEra::WinXp | FlyoutEra::Win7 => "Local Area Connection",
                FlyoutEra::Win10 | FlyoutEra::Win11 => "Ethernet",
            }
        }
    }

    fn resolved_driver_name(&self) -> &str {
        if self.driver_name.is_empty() {
            "vibeDOS Virtual Ethernet Adapter"
        } else {
            &self.driver_name
        }
    }

    fn resolved_speed_label(&self) -> &'static str {
        if !self.connected {
            "Disconnected"
        } else if self.link_speed_unlimited {
            "Unlimited (Host)"
        } else {
            "1.0 Gbps"
        }
    }

    fn resolved_ipv4(&self) -> &str {
        if self.ipv4_address.is_empty() {
            "10.0.2.15"
        } else {
            &self.ipv4_address
        }
    }
}

/// Hit-test geometry returned by [`render_network_flyout`].
#[derive(Debug, Clone, Default)]
pub struct NetworkFlyoutLayout {
    pub panel: FlyoutRect,
    pub adapter_row: FlyoutRect,
    pub settings_link: Option<FlyoutRect>,
}

/// Renders the era-authentic Windows Network flyout for the single real
/// `vibeDOS Virtual Ethernet Adapter` NIC (zero fake Wi-Fi networks).
///
/// - `Classic` / `WinXp`: `264x218` raised `Local Area Connection Status` dialog.
/// - `Win7` (`pnidui`): `280x216` Aero Glass floating popup with
///   `Currently connected to:` (`Local Area Connection` + `Internet access`),
///   real adapter details (`vibeDOS Virtual Ethernet Adapter`, `Unlimited (Host)`,
///   IPv4 `10.0.2.15`, live TX/RX counters), and `Open Network and Sharing Center`.
/// - `Win10` / `Win11`: `360x224` flyout with connected `Ethernet` card,
///   real NIC telemetry, and `Network & Internet settings`.
pub fn render_network_flyout(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    era: FlyoutEra,
    anchor_right_x: i32,
    taskbar_top_y: i32,
    state: &NetworkFlyoutState,
    mut draw_text: Option<TextDrawFn<'_>>,
) -> NetworkFlyoutLayout {
    let adapter_name = state.resolved_adapter_name(era);
    let driver_name = state.resolved_driver_name();
    let speed_label = state.resolved_speed_label();
    let ipv4 = state.resolved_ipv4();
    let tx_str = format_net_bytes(state.tx_bytes);
    let rx_str = format_net_bytes(state.rx_bytes);

    match era {
        FlyoutEra::Classic | FlyoutEra::WinXp => {
            let (fw, fh) = (264, 218);
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            draw_flyout_chrome(buf, bw, bh, panel, era, true);

            // Title bar strip
            let title_bar = FlyoutRect::new(fx + 3, fy + 3, fw - 6, 20);
            let tb_col = if era == FlyoutEra::WinXp {
                [0x0A, 0x5E, 0xD6, 0xFF]
            } else {
                [0x00, 0x00, 0x80, 0xFF]
            };
            fill_rect(buf, bw, bh, title_bar, tb_col);
            emit_text(
                buf,
                bw,
                bh,
                title_bar.x + 6,
                title_bar.y + 4,
                11.0,
                FlyoutFontStyle::Bold,
                [0xFF, 0xFF, 0xFF, 0xFF],
                title_bar.right() - 6,
                "Local Area Connection Status",
                &mut draw_text,
            );

            // Connection group box
            let grp = FlyoutRect::new(fx + 10, fy + 32, fw - 20, 140);
            stroke_rect(buf, bw, bh, grp, [0x80, 0x80, 0x80, 0xFF]);
            draw_ethernet_icon(buf, bw, bh, grp.x + 10, grp.y + 12, state.connected);
            emit_text(
                buf,
                bw,
                bh,
                grp.x + 38,
                grp.y + 10,
                11.0,
                FlyoutFontStyle::Bold,
                [0x00, 0x00, 0x00, 0xFF],
                grp.right() - 6,
                adapter_name,
                &mut draw_text,
            );
            emit_text(
                buf,
                bw,
                bh,
                grp.x + 38,
                grp.y + 26,
                10.0,
                FlyoutFontStyle::Regular,
                [0x3A, 0x3A, 0x3A, 0xFF],
                grp.right() - 6,
                driver_name,
                &mut draw_text,
            );

            let status_line = if state.connected {
                "Status: Connected"
            } else {
                "Status: Disconnected"
            };
            let speed_line = format!("Speed: {speed_label}");
            let ip_line = format!("IPv4: {ipv4}");
            let counters_line = format!(
                "TX: {} ({tx_str})  RX: {} ({rx_str})",
                state.tx_packets, state.rx_packets
            );

            for (idx, line) in [status_line, &speed_line, &ip_line, &counters_line]
                .iter()
                .enumerate()
            {
                emit_text(
                    buf,
                    bw,
                    bh,
                    grp.x + 10,
                    grp.y + 52 + (idx as i32) * 20,
                    10.5,
                    FlyoutFontStyle::Regular,
                    [0x00, 0x00, 0x00, 0xFF],
                    grp.right() - 6,
                    line,
                    &mut draw_text,
                );
            }

            // Properties button
            let prop_btn = FlyoutRect::new(fx + 10, fy + fh - 34, 84, 23);
            draw_classic_bevel(buf, bw, bh, prop_btn, true);
            emit_text(
                buf,
                bw,
                bh,
                prop_btn.x + 14,
                prop_btn.y + 5,
                11.0,
                FlyoutFontStyle::Regular,
                [0x00, 0x00, 0x00, 0xFF],
                prop_btn.right() - 4,
                "Properties",
                &mut draw_text,
            );

            NetworkFlyoutLayout {
                panel,
                adapter_row: grp,
                settings_link: Some(prop_btn),
            }
        }
        FlyoutEra::Win7 => {
            let (fw, fh) = (280, 216);
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            draw_flyout_chrome(buf, bw, bh, panel, era, false);

            // White inner client panel
            let inner = FlyoutRect::new(fx + 8, fy + 8, fw - 16, fh - 40);
            fill_rect(buf, bw, bh, inner, [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(buf, bw, bh, inner, [0x8E, 0x9B, 0xA8, 0xFF]);

            // "Currently connected to:" header
            emit_text(
                buf,
                bw,
                bh,
                inner.x + 12,
                inner.y + 10,
                11.5,
                FlyoutFontStyle::Regular,
                [0x4C, 0x5E, 0x70, 0xFF],
                inner.right() - 10,
                "Currently connected to:",
                &mut draw_text,
            );

            // Active single real Ethernet adapter row
            let adapter_row = FlyoutRect::new(inner.x + 6, inner.y + 28, inner.w - 12, 42);
            if state.adapter_hovered {
                fill_vgrad_rect(
                    buf,
                    bw,
                    bh,
                    adapter_row,
                    [0xF0, 0xF8, 0xFF, 0xFF],
                    [0xD5, 0xEB, 0xFF, 0xFF],
                );
                stroke_rounded_rect(buf, bw, bh, adapter_row, 2, [0x82, 0xBD, 0xEE, 0xFF]);
            }
            draw_ethernet_icon(
                buf,
                bw,
                bh,
                adapter_row.x + 8,
                adapter_row.y + 10,
                state.connected,
            );
            emit_text(
                buf,
                bw,
                bh,
                adapter_row.x + 36,
                adapter_row.y + 5,
                12.0,
                FlyoutFontStyle::Semibold,
                [0x1E, 0x1E, 0x1E, 0xFF],
                adapter_row.right() - 8,
                adapter_name,
                &mut draw_text,
            );
            let status_sub = if state.connected {
                if state.status_text.is_empty() {
                    "Internet access"
                } else {
                    &state.status_text
                }
            } else {
                "Not connected"
            };
            emit_text(
                buf,
                bw,
                bh,
                adapter_row.x + 36,
                adapter_row.y + 22,
                11.0,
                FlyoutFontStyle::Regular,
                [0x5A, 0x6A, 0x7A, 0xFF],
                adapter_row.right() - 8,
                status_sub,
                &mut draw_text,
            );

            // Separator
            let sep_y = adapter_row.bottom() + 6;
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(inner.x + 10, sep_y, inner.w - 20, 1),
                [0xD8, 0xE1, 0xEA, 0xFF],
            );

            // Real NIC hardware & live telemetry (zero fake Wi-Fi)
            emit_text(
                buf,
                bw,
                bh,
                inner.x + 12,
                sep_y + 10,
                11.5,
                FlyoutFontStyle::Semibold,
                [0x1F, 0x4E, 0x79, 0xFF],
                inner.right() - 10,
                driver_name,
                &mut draw_text,
            );
            let speed_line = format!("Speed: {speed_label}");
            let ip_line = format!("IPv4: {ipv4}");
            let counters_line = format!(
                "TX: {} ({tx_str})  RX: {} ({rx_str})",
                state.tx_packets, state.rx_packets
            );
            for (idx, line) in [&speed_line, &ip_line, &counters_line].iter().enumerate() {
                emit_text(
                    buf,
                    bw,
                    bh,
                    inner.x + 12,
                    sep_y + 30 + (idx as i32) * 18,
                    10.5,
                    FlyoutFontStyle::Regular,
                    [0x4C, 0x5A, 0x68, 0xFF],
                    inner.right() - 10,
                    line,
                    &mut draw_text,
                );
            }

            // Bottom Aero glass link: "Open Network and Sharing Center"
            let link_text = "Open Network and Sharing Center";
            let link_col = if state.settings_link_hovered {
                [0x33, 0x99, 0xFF, 0xFF]
            } else {
                [0x00, 0x66, 0xCC, 0xFF]
            };
            let lx = fx + (fw - estimate_text_width(link_text, 12.0)) / 2;
            let ly = fy + fh - 24;
            emit_text(
                buf,
                bw,
                bh,
                lx,
                ly,
                12.0,
                FlyoutFontStyle::Regular,
                link_col,
                fx + fw - 8,
                link_text,
                &mut draw_text,
            );
            if state.settings_link_hovered {
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(lx, ly + 13, estimate_text_width(link_text, 12.0), 1),
                    link_col,
                );
            }

            NetworkFlyoutLayout {
                panel,
                adapter_row,
                settings_link: Some(FlyoutRect::new(fx + 16, fy + fh - 28, fw - 32, 22)),
            }
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            let (fw, fh) = (360, 224);
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            let light = state.light_theme && era == FlyoutEra::Win11;
            draw_flyout_chrome(buf, bw, bh, panel, era, light);

            let fg = if light {
                [0x1A, 0x1A, 0x1A, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            let muted = if light {
                [0x5C, 0x5C, 0x5C, 0xFF]
            } else {
                [0xB0, 0xB0, 0xB0, 0xFF]
            };
            let link_col = if light {
                [0x00, 0x67, 0xC0, 0xFF]
            } else {
                [0x66, 0xB2, 0xFF, 0xFF]
            };
            let sep_col = if light {
                [0x00, 0x00, 0x00, 0x18]
            } else {
                [0xFF, 0xFF, 0xFF, 0x1C]
            };

            // Connected real Ethernet adapter card at top
            let card = FlyoutRect::new(fx + 8, fy + 10, fw - 16, 72);
            let card_bg = if state.adapter_hovered {
                if light {
                    [0x00, 0x00, 0x00, 0x12]
                } else {
                    [0xFF, 0xFF, 0xFF, 0x1B]
                }
            } else if light {
                [0x00, 0x00, 0x00, 0x0A]
            } else {
                [0xFF, 0xFF, 0xFF, 0x12]
            };
            if era == FlyoutEra::Win11 {
                fill_rounded_rect(buf, bw, bh, card, 6, card_bg);
            } else {
                fill_rect(buf, bw, bh, card, card_bg);
            }
            draw_ethernet_icon(buf, bw, bh, card.x + 14, card.y + 24, state.connected);
            emit_text(
                buf,
                bw,
                bh,
                card.x + 48,
                card.y + 10,
                14.0,
                FlyoutFontStyle::Semibold,
                fg,
                card.right() - 12,
                adapter_name,
                &mut draw_text,
            );
            let conn_sub = if state.connected {
                "Connected"
            } else {
                "Not connected"
            };
            emit_text(
                buf,
                bw,
                bh,
                card.x + 48,
                card.y + 30,
                12.0,
                FlyoutFontStyle::Regular,
                muted,
                card.right() - 12,
                conn_sub,
                &mut draw_text,
            );
            emit_text(
                buf,
                bw,
                bh,
                card.x + 48,
                card.y + 48,
                11.0,
                FlyoutFontStyle::Regular,
                muted,
                card.right() - 12,
                driver_name,
                &mut draw_text,
            );

            // Real NIC telemetry lines (speed, IPv4, live TX/RX counters)
            let speed_ip = format!("Link speed: {speed_label}   IPv4: {ipv4}");
            let counters = format!(
                "TX: {} pkts ({tx_str})   RX: {} pkts ({rx_str})",
                state.tx_packets, state.rx_packets
            );
            emit_text(
                buf,
                bw,
                bh,
                fx + 16,
                card.bottom() + 14,
                11.5,
                FlyoutFontStyle::Regular,
                fg,
                fx + fw - 16,
                &speed_ip,
                &mut draw_text,
            );
            emit_text(
                buf,
                bw,
                bh,
                fx + 16,
                card.bottom() + 34,
                11.0,
                FlyoutFontStyle::Regular,
                muted,
                fx + fw - 16,
                &counters,
                &mut draw_text,
            );

            // Separator above settings link
            let footer_y = fy + fh - 64;
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(fx + 12, footer_y, fw - 24, 1),
                sep_col,
            );

            // "Network & Internet settings" link
            let link_rect = FlyoutRect::new(fx + 16, footer_y + 12, fw - 32, 38);
            emit_text(
                buf,
                bw,
                bh,
                link_rect.x,
                link_rect.y,
                13.0,
                FlyoutFontStyle::Regular,
                link_col,
                link_rect.right(),
                "Network & Internet settings",
                &mut draw_text,
            );
            emit_text(
                buf,
                bw,
                bh,
                link_rect.x,
                link_rect.y + 18,
                11.0,
                FlyoutFontStyle::Regular,
                muted,
                link_rect.right(),
                "Change settings, such as making a connection metered.",
                &mut draw_text,
            );

            NetworkFlyoutLayout {
                panel,
                adapter_row: card,
                settings_link: Some(link_rect),
            }
        }
    }
}

// ============================================================================
// 4. Time & Calendar Flyout (with Real Win7 Analog Clock)
// ============================================================================

/// State passed to [`render_clock_calendar_flyout`].
#[derive(Debug, Clone)]
pub struct ClockCalendarState {
    /// Current real date (highlighted as "today").
    pub today_year: i32,
    pub today_month: u8,
    pub today_day: u8,
    /// Displayed calendar month/year (can be navigated with `<` and `>`).
    pub view_year: i32,
    pub view_month: u8,
    /// Optional user-selected day in the displayed month.
    pub selected_day: Option<u8>,
    /// Current wall-clock time (24-hour `0..=23`, `0..=59`, `0..=59`).
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub settings_hovered: bool,
    pub light_theme: bool,
}

impl Default for ClockCalendarState {
    fn default() -> Self {
        Self {
            today_year: 2026,
            today_month: 12,
            today_day: 13,
            view_year: 2026,
            view_month: 12,
            selected_day: None,
            hour: 21,
            minute: 0,
            second: 0,
            settings_hovered: false,
            light_theme: false,
        }
    }
}

/// Hit-test geometry returned by [`render_clock_calendar_flyout`].
#[derive(Debug, Clone, Default)]
pub struct ClockCalendarLayout {
    pub panel: FlyoutRect,
    pub prev_month_btn: FlyoutRect,
    pub next_month_btn: FlyoutRect,
    pub settings_link: Option<FlyoutRect>,
    /// `(day_rect, year, month, day)` for all 42 calendar cells.
    pub day_cells: Vec<(FlyoutRect, i32, u8, u8)>,
}

/// Renders the era-authentic Windows Time & Calendar flyout.
///
/// - `Win7`: `318x226` Aero Glass floating popup with top blue date link
///   (`Sunday, December 13, 2026`), left 7-column Gregorian month calendar with
///   highlighted blue box around today, right real Windows 7 analog clock face
///   (circular glossy bezel, 12 hour tick marks, anti-aliased hour/minute/red
///   second hands) + live `9:00:00 PM` digital readout below, and bottom
///   `Change date and time settings...` link.
/// - `Win10` / `Win11`: `360x440` flyout with huge live digital clock, date
///   subtitle, horizontal rule, `< December 2026 >`, 7-column calendar grid
///   with `#0078D7` / `#0067C0` accent on today.
/// - `Classic` / `WinXp`: `296x218` raised dialog with calendar + analog clock.
pub fn render_clock_calendar_flyout(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    era: FlyoutEra,
    anchor_right_x: i32,
    taskbar_top_y: i32,
    state: &ClockCalendarState,
    mut draw_text: Option<TextDrawFn<'_>>,
) -> ClockCalendarLayout {
    let view_month = state.view_month.clamp(1, 12);
    let today_month = state.today_month.clamp(1, 12);
    let today_day = state.today_day.clamp(1, days_in_month(state.today_year, today_month));

    let full_date = format!(
        "{}, {} {}, {}",
        weekday_name(weekday_of(state.today_year, today_month, today_day)),
        month_name(today_month),
        today_day,
        state.today_year
    );
    let time_12h = format_time_12h(state.hour, state.minute, state.second);
    let month_year = format!("{} {}", month_name(view_month), state.view_year);
    let grid = build_calendar_grid(state.view_year, view_month);

    match era {
        FlyoutEra::Win7 | FlyoutEra::Classic | FlyoutEra::WinXp => {
            let (fw, fh) = if era == FlyoutEra::Win7 {
                (318, 226)
            } else {
                (296, 218)
            };
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            draw_flyout_chrome(buf, bw, bh, panel, era, era != FlyoutEra::Win7);

            let inner = if era == FlyoutEra::Win7 {
                let r = FlyoutRect::new(fx + 8, fy + 8, fw - 16, fh - 38);
                fill_rect(buf, bw, bh, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                stroke_rect(buf, bw, bh, r, [0x8E, 0x9B, 0xA8, 0xFF]);
                r
            } else {
                FlyoutRect::new(fx + 6, fy + 6, fw - 12, fh - 28)
            };

            // Top blue date link: "Sunday, December 13, 2026"
            let date_col = if era == FlyoutEra::Win7 {
                [0x00, 0x66, 0xCC, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0xFF]
            };
            let dtx = inner.x + (inner.w - estimate_text_width(&full_date, 12.0)) / 2;
            emit_text(
                buf,
                bw,
                bh,
                dtx,
                inner.y + 8,
                12.0,
                FlyoutFontStyle::Regular,
                date_col,
                inner.right() - 8,
                &full_date,
                &mut draw_text,
            );

            // Left side: 7-column Gregorian month calendar
            let cal_x = inner.x + 12;
            let cal_y = inner.y + 30;
            let cell_w = 22;
            let cell_h = 18;
            let cal_w = cell_w * 7;

            let prev_btn = FlyoutRect::new(cal_x, cal_y, 16, 16);
            let next_btn = FlyoutRect::new(cal_x + cal_w - 16, cal_y, 16, 16);
            draw_small_arrow(buf, bw, bh, prev_btn.x + 8, prev_btn.y + 8, true, [0x45, 0x55, 0x66, 0xFF]);
            draw_small_arrow(buf, bw, bh, next_btn.x + 8, next_btn.y + 8, false, [0x45, 0x55, 0x66, 0xFF]);

            let my_x = cal_x + (cal_w - estimate_text_width(&month_year, 11.5)) / 2;
            emit_text(
                buf,
                bw,
                bh,
                my_x,
                cal_y + 2,
                11.5,
                FlyoutFontStyle::Semibold,
                [0x1E, 0x1E, 0x1E, 0xFF],
                next_btn.x - 2,
                &month_year,
                &mut draw_text,
            );

            // Weekday header: Su Mo Tu We Th Fr Sa
            const DOW: [&str; 7] = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
            let dow_y = cal_y + 20;
            for (c, name) in DOW.iter().enumerate() {
                let cx = cal_x + (c as i32) * cell_w + 4;
                emit_text(
                    buf,
                    bw,
                    bh,
                    cx,
                    dow_y,
                    10.5,
                    FlyoutFontStyle::Regular,
                    [0x3B, 0x4A, 0x5A, 0xFF],
                    cal_x + cal_w,
                    name,
                    &mut draw_text,
                );
            }
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(cal_x, dow_y + 14, cal_w, 1),
                [0xD8, 0xE0, 0xE8, 0xFF],
            );

            // 6x7 day cells
            let mut day_cells = Vec::with_capacity(42);
            let days_top = dow_y + 17;
            for (idx, &(cy, cm, cd, in_month)) in grid.iter().enumerate() {
                let c = (idx % 7) as i32;
                let r = (idx / 7) as i32;
                let rect = FlyoutRect::new(cal_x + c * cell_w, days_top + r * cell_h, cell_w, cell_h);
                day_cells.push((rect, cy, cm, cd));

                let is_today =
                    cy == state.today_year && cm == today_month && cd == today_day;
                let is_selected = in_month && state.selected_day == Some(cd);

                if is_today {
                    let box_r = FlyoutRect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
                    fill_rect(buf, bw, bh, box_r, [0xDC, 0xEB, 0xFF, 0xFF]);
                    stroke_rect(buf, bw, bh, box_r, [0x33, 0x99, 0xFF, 0xFF]);
                } else if is_selected {
                    let box_r = FlyoutRect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
                    stroke_rect(buf, bw, bh, box_r, [0x7D, 0xB8, 0xEE, 0xFF]);
                }

                let label = format!("{cd}");
                let col = if !in_month {
                    [0x99, 0x99, 0x99, 0xFF]
                } else if is_today {
                    [0x00, 0x52, 0xA4, 0xFF]
                } else {
                    [0x1E, 0x1E, 0x1E, 0xFF]
                };
                let lx = rect.x + (rect.w - estimate_text_width(&label, 10.5)) / 2;
                emit_text(
                    buf,
                    bw,
                    bh,
                    lx,
                    rect.y + 3,
                    10.5,
                    if is_today {
                        FlyoutFontStyle::Semibold
                    } else {
                        FlyoutFontStyle::Regular
                    },
                    col,
                    rect.right(),
                    &label,
                    &mut draw_text,
                );
            }

            // Right side: real Windows 7 analog clock face + live digital time below
            let clock_cx = cal_x + cal_w + (inner.right() - (cal_x + cal_w)) / 2;
            let clock_cy = inner.y + 92;
            let clock_r = if era == FlyoutEra::Win7 { 48.0 } else { 42.0 };
            draw_win7_analog_clock(
                buf,
                bw,
                bh,
                clock_cx as f32,
                clock_cy as f32,
                clock_r,
                state.hour,
                state.minute,
                state.second,
            );

            // Live digital time readout below the analog clock
            let ttx = clock_cx - estimate_text_width(&time_12h, 12.0) / 2;
            emit_text(
                buf,
                bw,
                bh,
                ttx,
                clock_cy + clock_r as i32 + 10,
                12.0,
                FlyoutFontStyle::Regular,
                [0x1E, 0x1E, 0x1E, 0xFF],
                inner.right() - 4,
                &time_12h,
                &mut draw_text,
            );

            // Bottom "Change date and time settings..." link (Win7 Aero glass footer)
            let settings_link = if era == FlyoutEra::Win7 {
                let link_text = "Change date and time settings...";
                let col = if state.settings_hovered {
                    [0x33, 0x99, 0xFF, 0xFF]
                } else {
                    [0x00, 0x66, 0xCC, 0xFF]
                };
                let lx = fx + (fw - estimate_text_width(link_text, 12.0)) / 2;
                let ly = fy + fh - 23;
                emit_text(
                    buf,
                    bw,
                    bh,
                    lx,
                    ly,
                    12.0,
                    FlyoutFontStyle::Regular,
                    col,
                    fx + fw - 8,
                    link_text,
                    &mut draw_text,
                );
                if state.settings_hovered {
                    fill_rect(
                        buf,
                        bw,
                        bh,
                        FlyoutRect::new(lx, ly + 13, estimate_text_width(link_text, 12.0), 1),
                        col,
                    );
                }
                Some(FlyoutRect::new(fx + 24, fy + fh - 26, fw - 48, 20))
            } else {
                None
            };

            ClockCalendarLayout {
                panel,
                prev_month_btn: prev_btn,
                next_month_btn: next_btn,
                settings_link,
                day_cells,
            }
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            let (fw, fh) = (360, 440);
            let (fx, fy) = compute_flyout_origin(
                era,
                fw,
                fh,
                anchor_right_x,
                taskbar_top_y,
                bw as i32,
                bh as i32,
            );
            let panel = FlyoutRect::new(fx, fy, fw, fh);
            let light = state.light_theme && era == FlyoutEra::Win11;
            draw_flyout_chrome(buf, bw, bh, panel, era, light);

            let fg = if light {
                [0x1A, 0x1A, 0x1A, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            let muted = if light {
                [0x76, 0x76, 0x76, 0xFF]
            } else {
                [0x80, 0x80, 0x80, 0xFF]
            };
            let accent = if era == FlyoutEra::Win11 {
                if light {
                    [0x00, 0x67, 0xC0, 0xFF]
                } else {
                    [0x60, 0xCD, 0xFF, 0xFF]
                }
            } else {
                [0x00, 0x78, 0xD7, 0xFF]
            };
            let link_col = if light {
                [0x00, 0x67, 0xC0, 0xFF]
            } else {
                [0x66, 0xB2, 0xFF, 0xFF]
            };
            let sep_col = if light {
                [0x00, 0x00, 0x00, 0x18]
            } else {
                [0xFF, 0xFF, 0xFF, 0x1E]
            };

            // Huge live digital clock
            emit_text(
                buf,
                bw,
                bh,
                fx + 24,
                fy + 20,
                38.0,
                FlyoutFontStyle::Light,
                fg,
                fx + fw - 20,
                &time_12h,
                &mut draw_text,
            );

            // Date subtitle
            emit_text(
                buf,
                bw,
                bh,
                fx + 24,
                fy + 68,
                14.0,
                FlyoutFontStyle::Regular,
                link_col,
                fx + fw - 20,
                &full_date,
                &mut draw_text,
            );

            // Horizontal rule
            fill_rect(buf, bw, bh, FlyoutRect::new(fx + 1, fy + 102, fw - 2, 1), sep_col);

            // Month navigation header: "December 2026" + < > buttons
            let nav_y = fy + 118;
            emit_text(
                buf,
                bw,
                bh,
                fx + 24,
                nav_y + 4,
                14.5,
                FlyoutFontStyle::Semibold,
                fg,
                fx + fw - 88,
                &month_year,
                &mut draw_text,
            );

            let prev_btn = FlyoutRect::new(fx + fw - 76, nav_y, 28, 28);
            let next_btn = FlyoutRect::new(fx + fw - 42, nav_y, 28, 28);
            draw_small_arrow(buf, bw, bh, prev_btn.x + 14, prev_btn.y + 14, true, fg);
            draw_small_arrow(buf, bw, bh, next_btn.x + 14, next_btn.y + 14, false, fg);

            // 7-column calendar grid
            const DOW: [&str; 7] = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
            let cal_x = fx + 18;
            let cell_w = 46;
            let cell_h = 38;
            let dow_y = nav_y + 38;
            for (c, name) in DOW.iter().enumerate() {
                let cx = cal_x + (c as i32) * cell_w + (cell_w - estimate_text_width(name, 12.0)) / 2;
                emit_text(
                    buf,
                    bw,
                    bh,
                    cx,
                    dow_y,
                    12.0,
                    FlyoutFontStyle::Semibold,
                    fg,
                    fx + fw - 12,
                    name,
                    &mut draw_text,
                );
            }

            let mut day_cells = Vec::with_capacity(42);
            let days_top = dow_y + 24;
            for (idx, &(cy, cm, cd, in_month)) in grid.iter().enumerate() {
                let c = (idx % 7) as i32;
                let r = (idx / 7) as i32;
                let rect = FlyoutRect::new(cal_x + c * cell_w, days_top + r * cell_h, cell_w, cell_h);
                day_cells.push((rect, cy, cm, cd));

                let is_today =
                    cy == state.today_year && cm == today_month && cd == today_day;
                let is_selected = in_month && state.selected_day == Some(cd);

                if is_today {
                    if era == FlyoutEra::Win11 {
                        fill_circle_aa(
                            buf,
                            bw,
                            bh,
                            (rect.x + rect.w / 2) as f32,
                            (rect.y + rect.h / 2) as f32,
                            16.0,
                            accent,
                        );
                    } else {
                        // Win10 exact #0078D7 accent square on today
                        let sq = FlyoutRect::new(rect.x + 3, rect.y + 2, rect.w - 6, rect.h - 4);
                        fill_rect(buf, bw, bh, sq, accent);
                    }
                } else if is_selected {
                    let sq = FlyoutRect::new(rect.x + 3, rect.y + 2, rect.w - 6, rect.h - 4);
                    stroke_rect(buf, bw, bh, sq, accent);
                }

                let label = format!("{cd}");
                let col = if is_today {
                    if era == FlyoutEra::Win11 && !light {
                        [0x00, 0x00, 0x00, 0xFF]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    }
                } else if !in_month {
                    muted
                } else {
                    fg
                };
                let lx = rect.x + (rect.w - estimate_text_width(&label, 13.0)) / 2;
                let ly = rect.y + (rect.h - 14) / 2;
                emit_text(
                    buf,
                    bw,
                    bh,
                    lx,
                    ly,
                    13.0,
                    if is_today {
                        FlyoutFontStyle::Semibold
                    } else {
                        FlyoutFontStyle::Regular
                    },
                    col,
                    rect.right(),
                    &label,
                    &mut draw_text,
                );
            }

            // Bottom separator + "Date and time settings" link
            let foot_y = fy + fh - 34;
            fill_rect(buf, bw, bh, FlyoutRect::new(fx + 1, foot_y, fw - 2, 1), sep_col);
            let link_rect = FlyoutRect::new(fx + 24, foot_y + 8, fw - 48, 20);
            emit_text(
                buf,
                bw,
                bh,
                link_rect.x,
                link_rect.y,
                12.5,
                FlyoutFontStyle::Regular,
                link_col,
                link_rect.right(),
                "Date and time settings",
                &mut draw_text,
            );

            ClockCalendarLayout {
                panel,
                prev_month_btn: prev_btn,
                next_month_btn: next_btn,
                settings_link: Some(link_rect),
                day_cells,
            }
        }
    }
}

// ============================================================================
// Gregorian Calendar Math
// ============================================================================

/// Returns true if `year` is a Gregorian leap year.
pub const fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// Returns the number of days in `(year, month)` for `month` in `1..=12`.
pub const fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Returns the day of week (`0 = Sunday ..= 6 = Saturday`) via Sakamoto's algorithm.
pub fn weekday_of(year: i32, month: u8, day: u8) -> u8 {
    const T: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let m = month.clamp(1, 12) as usize;
    let y = if m < 3 { year - 1 } else { year };
    let d = day as i32;
    ((y + y / 4 - y / 100 + y / 400 + T[m - 1] + d).rem_euclid(7)) as u8
}

/// English month name for `month` in `1..=12`.
pub const fn month_name(month: u8) -> &'static str {
    match month {
        1 => "January",
        2 => "February",
        3 => "March",
        4 => "April",
        5 => "May",
        6 => "June",
        7 => "July",
        8 => "August",
        9 => "September",
        10 => "October",
        11 => "November",
        12 => "December",
        _ => "December",
    }
}

/// English weekday name for `0 = Sunday ..= 6 = Saturday`.
pub const fn weekday_name(dow: u8) -> &'static str {
    match dow % 7 {
        0 => "Sunday",
        1 => "Monday",
        2 => "Tuesday",
        3 => "Wednesday",
        4 => "Thursday",
        5 => "Friday",
        _ => "Saturday",
    }
}

/// Formats 24-hour `(hour, minute, second)` into 12-hour `h:mm:ss AM/PM`.
pub fn format_time_12h(hour: u8, minute: u8, second: u8) -> String {
    let h24 = hour % 24;
    let period = if h24 < 12 { "AM" } else { "PM" };
    let h12 = match h24 % 12 {
        0 => 12,
        v => v,
    };
    format!("{}:{:02}:{:02} {}", h12, minute % 60, second % 60, period)
}

/// Builds the 42-cell (6 rows x 7 cols, Sunday-first) Gregorian calendar grid.
/// Each tuple is `(year, month, day, is_current_month)`.
pub fn build_calendar_grid(year: i32, month: u8) -> [(i32, u8, u8, bool); 42] {
    let m = month.clamp(1, 12);
    let first_dow = weekday_of(year, m, 1) as usize;
    let cur_days = days_in_month(year, m);

    let (prev_y, prev_m) = if m == 1 { (year - 1, 12) } else { (year, m - 1) };
    let (next_y, next_m) = if m == 12 { (year + 1, 1) } else { (year, m + 1) };
    let prev_days = days_in_month(prev_y, prev_m);

    let mut out = [(year, m, 1u8, true); 42];
    for (idx, slot) in out.iter_mut().enumerate() {
        if idx < first_dow {
            let d = prev_days - (first_dow - 1 - idx) as u8;
            *slot = (prev_y, prev_m, d, false);
        } else {
            let offset = idx - first_dow;
            if offset < cur_days as usize {
                *slot = (year, m, (offset + 1) as u8, true);
            } else {
                let d = (offset - cur_days as usize + 1) as u8;
                *slot = (next_y, next_m, d, false);
            }
        }
    }
    out
}

// ============================================================================
// Era Chrome: Aero Glass (2-Pass Blur), Acrylic, Mica, Classic 3D
// ============================================================================

/// Renders the era-authentic container chrome (drop shadow, blurred glass /
/// acrylic / mica / classic bevel, inner highlight, and outer border).
fn draw_flyout_chrome(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    era: FlyoutEra,
    light_theme: bool,
) {
    match era {
        FlyoutEra::Classic => {
            fill_rect(buf, bw, bh, rect, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_classic_bevel(buf, bw, bh, rect, true);
        }
        FlyoutEra::WinXp => {
            fill_rect(buf, bw, bh, rect, [0xEC, 0xE9, 0xD8, 0xFF]);
            draw_classic_bevel(buf, bw, bh, rect, true);
        }
        FlyoutEra::Win7 => {
            let r = era.corner_radius();
            // Soft outer drop shadow
            draw_soft_shadow(buf, bw, bh, rect, r, 6, 0x58);
            // 2-pass backdrop blur of underlying pixels
            let blurred = blur_region_2pass(buf, bw, bh, rect, 5);
            // Composite Aero Glass tint + subtle diagonal reflection streak
            composite_win7_aero_glass(buf, bw, bh, rect, r, &blurred);
            // Inner 1px white glass bevel
            let inner = FlyoutRect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
            stroke_rounded_rect(buf, bw, bh, inner, (r - 1).max(1), [0xFF, 0xFF, 0xFF, 0xA8]);
            // Outer 1px dark glass border
            stroke_rounded_rect(buf, bw, bh, rect, r, [0x1C, 0x29, 0x38, 0xC8]);
        }
        FlyoutEra::Win10 => {
            // Subtle shadow + 2-pass Acrylic blur + #1F1F1F tint + noise grain
            draw_soft_shadow(buf, bw, bh, rect, 0, 4, 0x48);
            let blurred = blur_region_2pass(buf, bw, bh, rect, 7);
            let tint = if light_theme {
                [0xEE, 0xEE, 0xEE, 0xD8]
            } else {
                [0x1F, 0x1F, 0x1F, 0xDC]
            };
            composite_acrylic_region(buf, bw, bh, rect, 0, &blurred, tint);
            let border = if light_theme {
                [0xC8, 0xC8, 0xC8, 0xFF]
            } else {
                [0x38, 0x38, 0x38, 0xFF]
            };
            stroke_rect(buf, bw, bh, rect, border);
        }
        FlyoutEra::Win11 => {
            let r = era.corner_radius();
            draw_soft_shadow(buf, bw, bh, rect, r, 8, 0x52);
            let blurred = blur_region_2pass(buf, bw, bh, rect, 8);
            let tint = if light_theme {
                [0xF3, 0xF3, 0xF3, 0xDF]
            } else {
                [0x24, 0x24, 0x24, 0xDF]
            };
            composite_acrylic_region(buf, bw, bh, rect, r, &blurred, tint);
            let border = if light_theme {
                [0x00, 0x00, 0x00, 0x20]
            } else {
                [0xFF, 0xFF, 0xFF, 0x1C]
            };
            stroke_rounded_rect(buf, bw, bh, rect, r, border);
        }
    }
}

/// Captures `rect` from `buf` and runs a 2-pass separable box blur (H+V, twice).
fn blur_region_2pass(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    radius: usize,
) -> Vec<u8> {
    let w = rect.w.max(0) as usize;
    let h = rect.h.max(0) as usize;
    if w == 0 || h == 0 || bw == 0 || bh == 0 {
        return Vec::new();
    }

    let mut cur = vec![0u8; w * h * 4];
    for ry in 0..h {
        let sy = (rect.y + ry as i32).clamp(0, bh as i32 - 1) as usize;
        for rx in 0..w {
            let sx = (rect.x + rx as i32).clamp(0, bw as i32 - 1) as usize;
            let src = (sy * bw + sx) * 4;
            let dst = (ry * w + rx) * 4;
            if src + 3 < buf.len() {
                cur[dst..dst + 4].copy_from_slice(&buf[src..src + 4]);
            }
        }
    }

    if radius == 0 {
        return cur;
    }

    let mut tmp = vec![0u8; w * h * 4];
    for _pass in 0..2 {
        box_blur_h(&cur, &mut tmp, w, h, radius);
        box_blur_v(&tmp, &mut cur, w, h, radius);
    }
    cur
}

fn box_blur_h(src: &[u8], dst: &mut [u8], w: usize, h: usize, radius: usize) {
    let win = (radius * 2 + 1) as u32;
    for y in 0..h {
        let row = y * w;
        let mut sr = 0u32;
        let mut sg = 0u32;
        let mut sb = 0u32;
        for k in -(radius as isize)..=(radius as isize) {
            let x = k.clamp(0, w as isize - 1) as usize;
            let i = (row + x) * 4;
            sr += src[i] as u32;
            sg += src[i + 1] as u32;
            sb += src[i + 2] as u32;
        }
        for x in 0..w {
            let o = (row + x) * 4;
            dst[o] = (sr / win) as u8;
            dst[o + 1] = (sg / win) as u8;
            dst[o + 2] = (sb / win) as u8;
            dst[o + 3] = 255;

            let old_x = (x as isize - radius as isize).clamp(0, w as isize - 1) as usize;
            let new_x = (x as isize + radius as isize + 1).clamp(0, w as isize - 1) as usize;
            let oi = (row + old_x) * 4;
            let ni = (row + new_x) * 4;
            sr = sr + src[ni] as u32 - src[oi] as u32;
            sg = sg + src[ni + 1] as u32 - src[oi + 1] as u32;
            sb = sb + src[ni + 2] as u32 - src[oi + 2] as u32;
        }
    }
}

fn box_blur_v(src: &[u8], dst: &mut [u8], w: usize, h: usize, radius: usize) {
    let win = (radius * 2 + 1) as u32;
    for x in 0..w {
        let mut sr = 0u32;
        let mut sg = 0u32;
        let mut sb = 0u32;
        for k in -(radius as isize)..=(radius as isize) {
            let y = k.clamp(0, h as isize - 1) as usize;
            let i = (y * w + x) * 4;
            sr += src[i] as u32;
            sg += src[i + 1] as u32;
            sb += src[i + 2] as u32;
        }
        for y in 0..h {
            let o = (y * w + x) * 4;
            dst[o] = (sr / win) as u8;
            dst[o + 1] = (sg / win) as u8;
            dst[o + 2] = (sb / win) as u8;
            dst[o + 3] = 255;

            let old_y = (y as isize - radius as isize).clamp(0, h as isize - 1) as usize;
            let new_y = (y as isize + radius as isize + 1).clamp(0, h as isize - 1) as usize;
            let oi = (old_y * w + x) * 4;
            let ni = (new_y * w + x) * 4;
            sr = sr + src[ni] as u32 - src[oi] as u32;
            sg = sg + src[ni + 1] as u32 - src[oi + 1] as u32;
            sb = sb + src[ni + 2] as u32 - src[oi + 2] as u32;
        }
    }
}

fn composite_win7_aero_glass(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    radius: i32,
    blurred: &[u8],
) {
    let w = rect.w.max(0) as usize;
    let h = rect.h.max(0) as usize;
    if blurred.len() < w * h * 4 {
        return;
    }
    // Authentic Win7 Aero Sky Glass tint (#74B8FC at ~42% + subtle white top sheen)
    for ry in 0..h {
        let py = rect.y + ry as i32;
        if py < 0 || py >= bh as i32 {
            continue;
        }
        let top_sheen = if ry < 26 {
            ((26 - ry) as f32 / 26.0) * 0.24
        } else {
            0.0
        };
        for rx in 0..w {
            let px = rect.x + rx as i32;
            if px < 0 || px >= bw as i32 {
                continue;
            }
            let cov = rounded_rect_coverage(rx as f32 + 0.5, ry as f32 + 0.5, w as f32, h as f32, radius as f32);
            if cov <= 0.0 {
                continue;
            }
            let bi = (ry * w + rx) * 4;
            let br = blurred[bi] as f32;
            let bg = blurred[bi + 1] as f32;
            let bb = blurred[bi + 2] as f32;

            // Subtle diagonal Aero reflection streak
            let diag = (rx as i32 - ry as i32 * 2).rem_euclid(140);
            let streak = if (24..46).contains(&diag) { 0.10 } else { 0.0 };

            let r_val = (br * 0.52 + 0xB8 as f32 * 0.48 + 255.0 * (top_sheen + streak)).min(255.0);
            let g_val = (bg * 0.52 + 0xD6 as f32 * 0.48 + 255.0 * (top_sheen + streak)).min(255.0);
            let b_val = (bb * 0.52 + 0xF2 as f32 * 0.48 + 255.0 * (top_sheen + streak)).min(255.0);

            blend_pixel(
                buf,
                bw,
                bh,
                px,
                py,
                [
                    r_val as u8,
                    g_val as u8,
                    b_val as u8,
                    (cov * 255.0).round() as u8,
                ],
            );
        }
    }
}

fn composite_acrylic_region(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    radius: i32,
    blurred: &[u8],
    tint: [u8; 4],
) {
    let w = rect.w.max(0) as usize;
    let h = rect.h.max(0) as usize;
    if blurred.len() < w * h * 4 {
        return;
    }
    let ta = tint[3] as f32 / 255.0;
    let inv_ta = 1.0 - ta;
    for ry in 0..h {
        let py = rect.y + ry as i32;
        if py < 0 || py >= bh as i32 {
            continue;
        }
        for rx in 0..w {
            let px = rect.x + rx as i32;
            if px < 0 || px >= bw as i32 {
                continue;
            }
            let cov = if radius > 0 {
                rounded_rect_coverage(rx as f32 + 0.5, ry as f32 + 0.5, w as f32, h as f32, radius as f32)
            } else {
                1.0
            };
            if cov <= 0.0 {
                continue;
            }
            let bi = (ry * w + rx) * 4;
            // Subtle deterministic Acrylic micro-noise (+/- 2 luma)
            let hash = ((rx.wrapping_mul(374761393)) ^ (ry.wrapping_mul(668265263))) & 0xFF;
            let grain = (hash as f32 / 255.0 - 0.5) * 4.0;

            let r_val = (blurred[bi] as f32 * inv_ta + tint[0] as f32 * ta + grain).clamp(0.0, 255.0);
            let g_val = (blurred[bi + 1] as f32 * inv_ta + tint[1] as f32 * ta + grain).clamp(0.0, 255.0);
            let b_val = (blurred[bi + 2] as f32 * inv_ta + tint[2] as f32 * ta + grain).clamp(0.0, 255.0);

            blend_pixel(
                buf,
                bw,
                bh,
                px,
                py,
                [
                    r_val as u8,
                    g_val as u8,
                    b_val as u8,
                    (cov * 255.0).round() as u8,
                ],
            );
        }
    }
}

fn draw_soft_shadow(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    rect: FlyoutRect,
    radius: i32,
    spread: i32,
    max_alpha: u8,
) {
    for step in (1..=spread).rev() {
        let frac = 1.0 - (step as f32 / (spread as f32 + 1.0));
        let alpha = (max_alpha as f32 * frac * frac * 0.45).round() as u8;
        if alpha == 0 {
            continue;
        }
        let s = FlyoutRect::new(
            rect.x - step,
            rect.y - step + 2,
            rect.w + step * 2,
            rect.h + step * 2,
        );
        stroke_rounded_rect(buf, bw, bh, s, radius + step, [0, 0, 0, alpha]);
    }
}

// ============================================================================
// Real Windows 7 Analog Clock Face (Anti-Aliased Bezel, Ticks, & Hands)
// ============================================================================

/// Renders the authentic Windows 7 analog clock face with glossy metallic bezel,
/// 12 hour tick marks, anti-aliased hour/minute/red-second hands, and center cap.
pub fn draw_win7_analog_clock(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    cx: f32,
    cy: f32,
    radius: f32,
    hour: u8,
    minute: u8,
    second: u8,
) {
    let min_x = (cx - radius - 2.0).floor() as i32;
    let max_x = (cx + radius + 2.0).ceil() as i32;
    let min_y = (cy - radius - 2.0).floor() as i32;
    let max_y = (cy + radius + 2.0).ceil() as i32;

    let inner_r = radius - 5.0;
    let bevel_mid = radius - 2.5;

    for py in min_y..=max_y {
        if py < 0 || py >= bh as i32 {
            continue;
        }
        let dy = py as f32 + 0.5 - cy;
        for px in min_x..=max_x {
            if px < 0 || px >= bw as i32 {
                continue;
            }
            let dx = px as f32 + 0.5 - cx;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist > radius + 1.0 {
                continue;
            }
            let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }

            let col = if dist >= inner_r {
                // Metallic glossy bezel ring (lighter on top-left, darker bottom-right)
                let light_dir = (-dx * 0.55 - dy * 0.83) / radius.max(1.0);
                let rim = if (dist - bevel_mid).abs() < 1.3 {
                    0.18
                } else {
                    0.0
                };
                let t = (0.55 + light_dir * 0.35 + rim).clamp(0.15, 0.98);
                let r = (70.0 + t * 165.0).min(255.0) as u8;
                let g = (92.0 + t * 155.0).min(255.0) as u8;
                let b = (118.0 + t * 135.0).min(255.0) as u8;
                [r, g, b, (cov * 255.0) as u8]
            } else {
                // Clock dial face: crisp white with subtle cool radial vignette + top glass arc
                let radial = (dist / inner_r).clamp(0.0, 1.0);
                let mut r = 252.0 - radial * radial * 18.0;
                let mut g = 254.0 - radial * radial * 14.0;
                let mut b = 255.0 - radial * radial * 6.0;
                // Subtle glossy upper crescent highlight
                if dy < -inner_r * 0.12 && dist < inner_r * 0.88 {
                    r = (r + 10.0).min(255.0);
                    g = (g + 10.0).min(255.0);
                    b = (b + 10.0).min(255.0);
                }
                [r as u8, g as u8, b as u8, (cov * 255.0) as u8]
            };
            blend_pixel(buf, bw, bh, px, py, col);
        }
    }

    // 12 hour tick marks
    for h in 0..12 {
        let angle = (h as f32) * (PI / 6.0) - PI / 2.0;
        let cos = angle.cos();
        let sin = angle.sin();
        let is_cardinal = h % 3 == 0;
        let r0 = inner_r - if is_cardinal { 8.0 } else { 5.5 };
        let r1 = inner_r - 2.0;
        let thick = if is_cardinal { 1.6 } else { 1.0 };
        let col = if is_cardinal {
            [0x2C, 0x45, 0x5E, 0xFF]
        } else {
            [0x6A, 0x7E, 0x92, 0xFF]
        };
        draw_line_aa(
            buf,
            bw,
            bh,
            cx + cos * r0,
            cy + sin * r0,
            cx + cos * r1,
            cy + sin * r1,
            thick,
            col,
        );
    }

    // Compute smooth hand angles (12 o'clock = -PI/2)
    let sec_f = (second % 60) as f32;
    let min_f = (minute % 60) as f32 + sec_f / 60.0;
    let hour_f = (hour % 12) as f32 + min_f / 60.0;

    let hour_ang = hour_f * (PI / 6.0) - PI / 2.0;
    let min_ang = min_f * (PI / 30.0) - PI / 2.0;
    let sec_ang = sec_f * (PI / 30.0) - PI / 2.0;

    // Hour hand (dark slate blue, thick)
    draw_line_aa(
        buf,
        bw,
        bh,
        cx - hour_ang.cos() * 4.0,
        cy - hour_ang.sin() * 4.0,
        cx + hour_ang.cos() * (inner_r * 0.54),
        cy + hour_ang.sin() * (inner_r * 0.54),
        2.4,
        [0x1E, 0x35, 0x4D, 0xFF],
    );

    // Minute hand (dark slate blue, medium)
    draw_line_aa(
        buf,
        bw,
        bh,
        cx - min_ang.cos() * 5.0,
        cy - min_ang.sin() * 5.0,
        cx + min_ang.cos() * (inner_r * 0.78),
        cy + min_ang.sin() * (inner_r * 0.78),
        1.7,
        [0x24, 0x3E, 0x5A, 0xFF],
    );

    // Red second hand (thin, with counterweight tail)
    draw_line_aa(
        buf,
        bw,
        bh,
        cx - sec_ang.cos() * 8.0,
        cy - sec_ang.sin() * 8.0,
        cx + sec_ang.cos() * (inner_r * 0.82),
        cy + sec_ang.sin() * (inner_r * 0.82),
        1.25,
        [0xD0, 0x20, 0x20, 0xFF],
    );

    // Center cap
    fill_circle_aa(buf, bw, bh, cx, cy, 3.0, [0x2C, 0x45, 0x5E, 0xFF]);
    fill_circle_aa(buf, bw, bh, cx, cy, 1.4, [0xCC, 0x24, 0x24, 0xFF]);
}

// ============================================================================
// Crisp Vector / Pixel Icon Primitives
// ============================================================================

fn draw_speaker_icon(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    volume: u8,
    muted: bool,
    body_col: [u8; 4],
    wave_col: [u8; 4],
) {
    // Speaker box + cone (16x16 footprint)
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 5, 3, 6), body_col);
    for col_i in 0..5 {
        let top = (y + 5 - col_i).max(y + 1);
        let bot = (y + 10 + col_i).min(y + 14);
        fill_rect(
            buf,
            bw,
            bh,
            FlyoutRect::new(x + 4 + col_i, top, 1, bot - top + 1),
            body_col,
        );
    }

    if muted || volume == 0 {
        // Authentic Windows red no-entry circle with diagonal slash
        draw_red_mute_slash_badge(buf, bw, bh, x + 13, y + 11, 4.5);
    } else {
        let waves = if volume >= 66 {
            3
        } else if volume >= 33 {
            2
        } else {
            1
        };
        if waves >= 1 {
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 11, y + 6, 1, 4), wave_col);
        }
        if waves >= 2 {
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 13, y + 4, 1, 8), wave_col);
        }
        if waves >= 3 {
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 15, y + 2, 1, 12), wave_col);
        }
    }
}

fn draw_ethernet_icon(buf: &mut [u8], bw: usize, bh: usize, x: i32, y: i32, connected: bool) {
    // Monitor frame
    let frame = FlyoutRect::new(x + 1, y + 1, 18, 13);
    fill_rect(buf, bw, bh, frame, [0x2B, 0x57, 0x80, 0xFF]);
    let screen = FlyoutRect::new(x + 3, y + 3, 14, 9);
    let screen_col = if connected {
        [0x5A, 0xB8, 0xF5, 0xFF]
    } else {
        [0x8A, 0x94, 0x9E, 0xFF]
    };
    fill_rect(buf, bw, bh, screen, screen_col);
    // Stand
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 8, y + 14, 4, 2), [0x4A, 0x55, 0x62, 0xFF]);
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 5, y + 16, 10, 2), [0x4A, 0x55, 0x62, 0xFF]);
    // Network cable plug badge on right
    if connected {
        fill_rect(buf, bw, bh, FlyoutRect::new(x + 14, y + 11, 5, 5), [0x2E, 0xB8, 0x45, 0xFF]);
    } else {
        fill_rect(buf, bw, bh, FlyoutRect::new(x + 14, y + 11, 5, 5), [0xD9, 0x30, 0x25, 0xFF]);
    }
}

fn draw_tray_icon_16(buf: &mut [u8], bw: usize, bh: usize, x: i32, y: i32, kind: TrayIconKind) {
    match kind {
        TrayIconKind::SafelyRemove => {
            // USB plug + green checkmark circle
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 4, y + 2, 8, 9), [0x58, 0x65, 0x74, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 6, y + 4, 4, 4), [0xD0, 0xD8, 0xE0, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 12) as f32, (y + 12) as f32, 4.0, [0x2E, 0xB8, 0x45, 0xFF]);
        }
        TrayIconKind::WindowsSecurity => {
            // Classic blue/green shield
            fill_rounded_rect(buf, bw, bh, FlyoutRect::new(x + 2, y + 1, 12, 13), 3, [0x1A, 0x73, 0xE8, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 4, y + 3, 4, 5), [0xFF, 0xFF, 0xFF, 0xC0]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 8, y + 8, 4, 4), [0x34, 0xA8, 0x53, 0xFF]);
        }
        TrayIconKind::Bluetooth => {
            fill_rounded_rect(buf, bw, bh, FlyoutRect::new(x + 3, y + 1, 10, 14), 4, [0x0A, 0x66, 0xC2, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 7, y + 3, 2, 10), [0xFF, 0xFF, 0xFF, 0xFF]);
            blend_pixel(buf, bw, bh, x + 9, y + 5, [0xFF, 0xFF, 0xFF, 0xFF]);
            blend_pixel(buf, bw, bh, x + 9, y + 10, [0xFF, 0xFF, 0xFF, 0xFF]);
        }
        TrayIconKind::OneDrive => {
            fill_circle_aa(buf, bw, bh, (x + 6) as f32, (y + 10) as f32, 4.2, [0x00, 0x78, 0xD4, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 10) as f32, (y + 9) as f32, 4.5, [0x28, 0xA8, 0xEA, 0xFF]);
        }
        TrayIconKind::AudioManager => {
            draw_speaker_icon(
                buf,
                bw,
                bh,
                x,
                y,
                80,
                false,
                [0xE0, 0x7A, 0x24, 0xFF],
                [0xF5, 0xA6, 0x23, 0xFF],
            );
        }
        TrayIconKind::WindowsUpdate => {
            fill_circle_aa(buf, bw, bh, (x + 8) as f32, (y + 8) as f32, 6.5, [0x00, 0x78, 0xD7, 0xFF]);
            fill_circle_aa(buf, bw, bh, (x + 8) as f32, (y + 8) as f32, 3.8, [0xFF, 0xFF, 0xFF, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 8, y + 2, 5, 5), [0x00, 0x78, 0xD7, 0xFF]);
        }
        TrayIconKind::Network => {
            draw_ethernet_icon(buf, bw, bh, x - 2, y - 1, true);
        }
        TrayIconKind::Power => {
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 3, y + 4, 10, 8), [0x2E, 0xB8, 0x45, 0xFF]);
            stroke_rect(buf, bw, bh, FlyoutRect::new(x + 2, y + 3, 12, 10), [0x33, 0x33, 0x33, 0xFF]);
            fill_rect(buf, bw, bh, FlyoutRect::new(x + 14, y + 6, 2, 4), [0x33, 0x33, 0x33, 0xFF]);
        }
        TrayIconKind::Custom(col) => {
            fill_rounded_rect(buf, bw, bh, FlyoutRect::new(x + 2, y + 2, 12, 12), 3, col);
        }
    }
}

fn draw_small_arrow(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    cx: i32,
    cy: i32,
    left: bool,
    col: [u8; 4],
) {
    let dir = if left { 1 } else { -1 };
    for step in 0..4 {
        blend_pixel(buf, bw, bh, cx + dir * (step - 1), cy - step, col);
        blend_pixel(buf, bw, bh, cx + dir * (step - 1), cy + step, col);
    }
}

fn draw_classic_checkmark(buf: &mut [u8], bw: usize, bh: usize, x: i32, y: i32, col: [u8; 4]) {
    let pts = [(0, 3), (1, 4), (2, 5), (3, 4), (4, 3), (5, 2), (6, 1)];
    for (dx, dy) in pts {
        blend_pixel(buf, bw, bh, x + dx, y + dy, col);
        blend_pixel(buf, bw, bh, x + dx, y + dy + 1, col);
    }
}

fn draw_classic_bevel(buf: &mut [u8], bw: usize, bh: usize, r: FlyoutRect, raised: bool) {
    let (tl_out, tl_in, br_in, br_out) = if raised {
        (
            [0xFF, 0xFF, 0xFF, 0xFF],
            [0xDF, 0xDF, 0xDF, 0xFF],
            [0x80, 0x80, 0x80, 0xFF],
            [0x40, 0x40, 0x40, 0xFF],
        )
    } else {
        (
            [0x80, 0x80, 0x80, 0xFF],
            [0x40, 0x40, 0x40, 0xFF],
            [0xDF, 0xDF, 0xDF, 0xFF],
            [0xFF, 0xFF, 0xFF, 0xFF],
        )
    };
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.y, r.w, 1), tl_out);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.y, 1, r.h), tl_out);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x + 1, r.y + 1, r.w - 2, 1), tl_in);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x + 1, r.y + 1, 1, r.h - 2), tl_in);

    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.bottom() - 1, r.w, 1), br_out);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.right() - 1, r.y, 1, r.h), br_out);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x + 1, r.bottom() - 2, r.w - 2, 1), br_in);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.right() - 2, r.y + 1, 1, r.h - 2), br_in);
}

fn draw_classic_sunken_groove(buf: &mut [u8], bw: usize, bh: usize, r: FlyoutRect) {
    fill_rect(buf, bw, bh, r, [0xC0, 0xC0, 0xC0, 0xFF]);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.y, r.w, 1), [0x80, 0x80, 0x80, 0xFF]);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.y, 1, r.h), [0x80, 0x80, 0x80, 0xFF]);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.bottom() - 1, r.w, 1), [0xFF, 0xFF, 0xFF, 0xFF]);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.right() - 1, r.y, 1, r.h), [0xFF, 0xFF, 0xFF, 0xFF]);
}

// ============================================================================
// Low-Level RGBA32 Raster Primitives
// ============================================================================

#[inline]
fn blend_pixel(buf: &mut [u8], bw: usize, bh: usize, x: i32, y: i32, src: [u8; 4]) {
    if x < 0 || y < 0 || x >= bw as i32 || y >= bh as i32 || src[3] == 0 {
        return;
    }
    let idx = (y as usize * bw + x as usize) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    let a = src[3] as u32;
    if a == 255 {
        buf[idx] = src[0];
        buf[idx + 1] = src[1];
        buf[idx + 2] = src[2];
        buf[idx + 3] = 255;
        return;
    }
    let inv = 255 - a;
    buf[idx] = ((src[0] as u32 * a + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((src[1] as u32 * a + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((src[2] as u32 * a + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = 255;
}

fn fill_rect(buf: &mut [u8], bw: usize, bh: usize, r: FlyoutRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(bw as i32);
    let y1 = r.bottom().min(bh as i32);
    for py in y0..y1 {
        for px in x0..x1 {
            blend_pixel(buf, bw, bh, px, py, col);
        }
    }
}

fn fill_vgrad_rect(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    r: FlyoutRect,
    top: [u8; 4],
    bot: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let denom = (r.h - 1).max(1) as f32;
    for ry in 0..r.h {
        let t = ry as f32 / denom;
        let col = [
            (top[0] as f32 + (bot[0] as f32 - top[0] as f32) * t) as u8,
            (top[1] as f32 + (bot[1] as f32 - top[1] as f32) * t) as u8,
            (top[2] as f32 + (bot[2] as f32 - top[2] as f32) * t) as u8,
            (top[3] as f32 + (bot[3] as f32 - top[3] as f32) * t) as u8,
        ];
        fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.y + ry, r.w, 1), col);
    }
}

fn stroke_rect(buf: &mut [u8], bw: usize, bh: usize, r: FlyoutRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.y, r.w, 1), col);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.bottom() - 1, r.w, 1), col);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.x, r.y + 1, 1, (r.h - 2).max(0)), col);
    fill_rect(buf, bw, bh, FlyoutRect::new(r.right() - 1, r.y + 1, 1, (r.h - 2).max(0)), col);
}

#[inline]
fn rounded_rect_sdf(px: f32, py: f32, w: f32, h: f32, r: f32) -> f32 {
    let rr = r.min(w * 0.5).min(h * 0.5).max(0.0);
    let hx = w * 0.5 - rr;
    let hy = h * 0.5 - rr;
    let qx = (px - w * 0.5).abs() - hx;
    let qy = (py - h * 0.5).abs() - hy;
    let outside = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
    let inside = qx.max(qy).min(0.0);
    outside + inside - rr
}

#[inline]
fn rounded_rect_coverage(px: f32, py: f32, w: f32, h: f32, r: f32) -> f32 {
    (0.5 - rounded_rect_sdf(px, py, w, h, r)).clamp(0.0, 1.0)
}

fn fill_rounded_rect(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    r: FlyoutRect,
    radius: i32,
    col: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    if radius <= 0 {
        fill_rect(buf, bw, bh, r, col);
        return;
    }
    let wf = r.w as f32;
    let hf = r.h as f32;
    let rf = radius as f32;
    for ry in 0..r.h {
        for rx in 0..r.w {
            let cov = rounded_rect_coverage(rx as f32 + 0.5, ry as f32 + 0.5, wf, hf, rf);
            if cov > 0.0 {
                let a = ((col[3] as f32) * cov).round() as u8;
                blend_pixel(buf, bw, bh, r.x + rx, r.y + ry, [col[0], col[1], col[2], a]);
            }
        }
    }
}

fn stroke_rounded_rect(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    r: FlyoutRect,
    radius: i32,
    col: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    if radius <= 0 {
        stroke_rect(buf, bw, bh, r, col);
        return;
    }
    let wf = r.w as f32;
    let hf = r.h as f32;
    let rf = radius as f32;
    for ry in 0..r.h {
        for rx in 0..r.w {
            let d = rounded_rect_sdf(rx as f32 + 0.5, ry as f32 + 0.5, wf, hf, rf);
            if d <= 0.5 && d >= -1.2 {
                let ring = (1.0 - (d + 0.35).abs() * 1.25).clamp(0.0, 1.0);
                let a = ((col[3] as f32) * ring).round() as u8;
                blend_pixel(buf, bw, bh, r.x + rx, r.y + ry, [col[0], col[1], col[2], a]);
            }
        }
    }
}

fn fill_circle_aa(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    cx: f32,
    cy: f32,
    radius: f32,
    col: [u8; 4],
) {
    let x0 = (cx - radius - 1.0).floor() as i32;
    let x1 = (cx + radius + 1.0).ceil() as i32;
    let y0 = (cy - radius - 1.0).floor() as i32;
    let y1 = (cy + radius + 1.0).ceil() as i32;
    for py in y0..=y1 {
        let dy = py as f32 + 0.5 - cy;
        for px in x0..=x1 {
            let dx = px as f32 + 0.5 - cx;
            let dist = (dx * dx + dy * dy).sqrt();
            let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                let a = ((col[3] as f32) * cov).round() as u8;
                blend_pixel(buf, bw, bh, px, py, [col[0], col[1], col[2], a]);
            }
        }
    }
}

/// Anti-aliased line segment renderer using distance-to-segment SDF coverage.
fn draw_line_aa(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    thickness: f32,
    col: [u8; 4],
) {
    let half = (thickness * 0.5).max(0.5);
    let pad = half + 1.5;
    let min_x = x0.min(x1).floor() as i32 - pad.ceil() as i32;
    let max_x = x0.max(x1).ceil() as i32 + pad.ceil() as i32;
    let min_y = y0.min(y1).floor() as i32 - pad.ceil() as i32;
    let max_y = y0.max(y1).ceil() as i32 + pad.ceil() as i32;

    let vx = x1 - x0;
    let vy = y1 - y0;
    let len2 = (vx * vx + vy * vy).max(1e-6);

    for py in min_y..=max_y {
        let fy = py as f32 + 0.5;
        for px in min_x..=max_x {
            let fx = px as f32 + 0.5;
            let t = (((fx - x0) * vx + (fy - y0) * vy) / len2).clamp(0.0, 1.0);
            let proj_x = x0 + t * vx;
            let proj_y = y0 + t * vy;
            let dist = ((fx - proj_x).powi(2) + (fy - proj_y).powi(2)).sqrt();
            let cov = (half + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                let a = ((col[3] as f32) * cov).round() as u8;
                blend_pixel(buf, bw, bh, px, py, [col[0], col[1], col[2], a]);
            }
        }
    }
}

// ============================================================================
// Text Dispatch + Built-In Fallback Pixel Font
// ============================================================================

#[inline]
fn estimate_text_width(text: &str, px: f32) -> i32 {
    (text.chars().count() as f32 * px * 0.54).round() as i32
}

#[allow(clippy::too_many_arguments)]
fn emit_text(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    px: f32,
    style: FlyoutFontStyle,
    col: [u8; 4],
    max_x: i32,
    text: &str,
    draw_text: &mut Option<TextDrawFn<'_>>,
) {
    if let Some(cb) = draw_text.as_deref_mut() {
        cb(buf, bw, bh, x, y, px, style, col, max_x, text);
    } else {
        fallback_draw_text(buf, bw, bh, x, y, px, col, max_x, text);
    }
}

/// Built-in crisp 5x7 ASCII fallback renderer used when no FreeType callback is passed.
fn fallback_draw_text(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    px: f32,
    col: [u8; 4],
    max_x: i32,
    text: &str,
) {
    let scale = (px / 11.0).round().max(1.0) as i32;
    let adv = 6 * scale;
    let mut pen_x = x;
    for ch in text.chars() {
        if pen_x + adv > max_x && pen_x > x {
            break;
        }
        let glyph = ascii_5x7(ch);
        for (row, &bits) in glyph.iter().enumerate() {
            for col_i in 0..5 {
                if (bits & (1 << (4 - col_i))) != 0 {
                    fill_rect(
                        buf,
                        bw,
                        bh,
                        FlyoutRect::new(
                            pen_x + col_i * scale,
                            y + (row as i32) * scale,
                            scale,
                            scale,
                        ),
                        col,
                    );
                }
            }
        }
        pen_x += adv;
    }
}

fn ascii_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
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
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        _ => [0x00; 7],
    }
}

// ============================================================================
// 5. Per-Edition Tray Icon Right-Click Context Menus
// ============================================================================

/// Notification area icon targeted by a right-click context menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TrayIconTarget {
    Volume,
    Network,
    Clock,
    HiddenIcons,
}

/// Command dispatched when the user activates a tray context menu item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TrayContextMenuAction {
    // Volume
    OpenVolumeMixer,
    OpenVolumeControl,
    AdjustAudioProperties,
    PlaybackDevices,
    RecordingDevices,
    Sounds,
    VolumeControlOptions,
    OpenSoundSettings,
    SpatialSound,
    TroubleshootSoundProblems,
    // Network
    NetworkStatus,
    NetworkRepair,
    OpenNetworkConnections,
    TroubleshootProblems,
    OpenNetworkAndSharingCenter,
    OpenNetworkAndInternetSettings,
    // Clock & Taskbar
    AdjustDateTime,
    CustomizeNotificationIcons,
    Toolbars,
    CascadeWindows,
    ShowWindowsStacked,
    ShowWindowsSideBySide,
    ShowTheDesktop,
    StartTaskManager,
    LockTheTaskbar,
    TaskbarProperties,
    TaskbarSettings,
}

/// Single entry inside a notification area right-click context menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrayContextMenuItem {
    pub label: &'static str,
    pub action: Option<TrayContextMenuAction>,
    pub is_separator: bool,
    pub is_default: bool,
    pub checked: bool,
    pub has_submenu: bool,
}

impl TrayContextMenuItem {
    pub const fn item(label: &'static str, action: TrayContextMenuAction) -> Self {
        Self {
            label,
            action: Some(action),
            is_separator: false,
            is_default: false,
            checked: false,
            has_submenu: false,
        }
    }

    pub const fn default_item(label: &'static str, action: TrayContextMenuAction) -> Self {
        Self {
            label,
            action: Some(action),
            is_separator: false,
            is_default: true,
            checked: false,
            has_submenu: false,
        }
    }

    pub const fn submenu(label: &'static str, action: TrayContextMenuAction) -> Self {
        Self {
            label,
            action: Some(action),
            is_separator: false,
            is_default: false,
            checked: false,
            has_submenu: true,
        }
    }

    pub const fn checkbox(label: &'static str, action: TrayContextMenuAction, checked: bool) -> Self {
        Self {
            label,
            action: Some(action),
            is_separator: false,
            is_default: false,
            checked,
            has_submenu: false,
        }
    }

    pub const fn separator() -> Self {
        Self {
            label: "",
            action: None,
            is_separator: true,
            is_default: false,
            checked: false,
            has_submenu: false,
        }
    }
}

/// Returns the exact per-edition Windows right-click context menu for a
/// notification area tray icon (`Volume`, `Network`, `Clock`, `HiddenIcons`),
/// assuming the taskbar is locked by default.
pub fn tray_icon_context_menu(
    era: FlyoutEra,
    target: TrayIconTarget,
) -> Vec<TrayContextMenuItem> {
    tray_icon_context_menu_with_lock(era, target, true)
}

/// Returns the exact per-edition Windows right-click context menu for a
/// notification area tray icon, with explicit `taskbar_locked` checkmark state.
pub fn tray_icon_context_menu_with_lock(
    era: FlyoutEra,
    target: TrayIconTarget,
    taskbar_locked: bool,
) -> Vec<TrayContextMenuItem> {
    use TrayContextMenuAction as Act;
    use TrayContextMenuItem as Item;

    match (era, target) {
        // ---- Volume ----
        (FlyoutEra::Classic | FlyoutEra::WinXp, TrayIconTarget::Volume) => vec![
            Item::default_item("Open Volume Control", Act::OpenVolumeControl),
            Item::item("Adjust Audio Properties", Act::AdjustAudioProperties),
        ],
        (FlyoutEra::Win7, TrayIconTarget::Volume) => vec![
            Item::item("Open Volume Mixer", Act::OpenVolumeMixer),
            Item::item("Playback devices", Act::PlaybackDevices),
            Item::item("Recording devices", Act::RecordingDevices),
            Item::item("Sounds", Act::Sounds),
            Item::item("Volume control options", Act::VolumeControlOptions),
        ],
        (FlyoutEra::Win10 | FlyoutEra::Win11, TrayIconTarget::Volume) => vec![
            Item::item("Open Sound settings", Act::OpenSoundSettings),
            Item::item("Open Volume mixer", Act::OpenVolumeMixer),
            Item::submenu("Spatial sound (Off)", Act::SpatialSound),
            Item::item("Sounds", Act::Sounds),
            Item::item("Troubleshoot sound problems", Act::TroubleshootSoundProblems),
        ],

        // ---- Network ----
        (FlyoutEra::Classic | FlyoutEra::WinXp, TrayIconTarget::Network) => vec![
            Item::default_item("Status", Act::NetworkStatus),
            Item::item("Repair", Act::NetworkRepair),
            Item::separator(),
            Item::item("Open Network Connections", Act::OpenNetworkConnections),
        ],
        (FlyoutEra::Win7, TrayIconTarget::Network) => vec![
            Item::item("Troubleshoot problems", Act::TroubleshootProblems),
            Item::item(
                "Open Network and Sharing Center",
                Act::OpenNetworkAndSharingCenter,
            ),
        ],
        (FlyoutEra::Win10 | FlyoutEra::Win11, TrayIconTarget::Network) => vec![
            Item::item("Troubleshoot problems", Act::TroubleshootProblems),
            Item::item(
                "Open Network & Internet settings",
                Act::OpenNetworkAndInternetSettings,
            ),
        ],

        // ---- Clock ----
        (FlyoutEra::Classic | FlyoutEra::WinXp, TrayIconTarget::Clock) => vec![
            Item::item("Adjust Date/Time", Act::AdjustDateTime),
            Item::separator(),
            Item::submenu("Toolbars", Act::Toolbars),
            Item::separator(),
            Item::item("Cascade Windows", Act::CascadeWindows),
            Item::item("Tile Windows Horizontally", Act::ShowWindowsStacked),
            Item::item("Tile Windows Vertically", Act::ShowWindowsSideBySide),
            Item::item("Show the Desktop", Act::ShowTheDesktop),
            Item::separator(),
            Item::item("Task Manager", Act::StartTaskManager),
            Item::separator(),
            Item::checkbox("Lock the Taskbar", Act::LockTheTaskbar, taskbar_locked),
            Item::item("Properties", Act::TaskbarProperties),
        ],
        (FlyoutEra::Win7, TrayIconTarget::Clock) => vec![
            Item::item("Adjust date/time", Act::AdjustDateTime),
            Item::item(
                "Customize notification icons",
                Act::CustomizeNotificationIcons,
            ),
            Item::separator(),
            Item::submenu("Toolbars", Act::Toolbars),
            Item::item("Cascade windows", Act::CascadeWindows),
            Item::item("Show windows stacked", Act::ShowWindowsStacked),
            Item::item("Show windows side by side", Act::ShowWindowsSideBySide),
            Item::item("Show the desktop", Act::ShowTheDesktop),
            Item::separator(),
            Item::item("Start Task Manager", Act::StartTaskManager),
            Item::checkbox("Lock the taskbar", Act::LockTheTaskbar, taskbar_locked),
            Item::item("Properties", Act::TaskbarProperties),
        ],
        (FlyoutEra::Win10 | FlyoutEra::Win11, TrayIconTarget::Clock) => vec![
            Item::item("Adjust date/time", Act::AdjustDateTime),
            Item::item("Notification area icons", Act::CustomizeNotificationIcons),
            Item::separator(),
            Item::submenu("Toolbars", Act::Toolbars),
            Item::item("Cascade windows", Act::CascadeWindows),
            Item::item("Show windows stacked", Act::ShowWindowsStacked),
            Item::item("Show windows side by side", Act::ShowWindowsSideBySide),
            Item::item("Show the desktop", Act::ShowTheDesktop),
            Item::separator(),
            Item::item("Task Manager", Act::StartTaskManager),
            Item::checkbox("Lock the taskbar", Act::LockTheTaskbar, taskbar_locked),
            Item::item("Taskbar settings", Act::TaskbarSettings),
        ],

        // ---- Hidden Icons (^) ----
        (FlyoutEra::Classic | FlyoutEra::WinXp | FlyoutEra::Win7, TrayIconTarget::HiddenIcons) => {
            vec![
                Item::item(
                    "Customize notification icons",
                    Act::CustomizeNotificationIcons,
                ),
                Item::separator(),
                Item::item("Properties", Act::TaskbarProperties),
            ]
        }
        (FlyoutEra::Win10 | FlyoutEra::Win11, TrayIconTarget::HiddenIcons) => vec![
            Item::item("Taskbar settings", Act::TaskbarSettings),
        ],
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn make_backdrop(w: usize, h: usize) -> Vec<u8> {
        let mut buf = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                buf[i] = ((x * 255) / w.max(1)) as u8;
                buf[i + 1] = ((y * 255) / h.max(1)) as u8;
                buf[i + 2] = 140;
                buf[i + 3] = 255;
            }
        }
        buf
    }

    fn count_changed_pixels(before: &[u8], after: &[u8]) -> usize {
        before
            .chunks_exact(4)
            .zip(after.chunks_exact(4))
            .filter(|(a, b)| a != b)
            .count()
    }

    #[test]
    fn tray_chevron_1px_exact_geometry_and_color() {
        let (w, h) = (32, 32);
        let mut buf = vec![0u8; w * h * 4];
        draw_tray_chevron_1px(&mut buf, w, h, 16, 16, FlyoutEra::Win10, true, false);

        // Exact 7 pixels lit in white, 1px thick, 7x4 bounding box
        let mut lit = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                if buf[i] == 255 && buf[i + 1] == 255 && buf[i + 2] == 255 {
                    lit.push((x as i32 - 16, y as i32 - 16));
                }
            }
        }
        assert_eq!(lit.len(), 7);
        assert!(lit.contains(&(0, -2)));
        assert!(lit.contains(&(-3, 1)));
        assert!(lit.contains(&(3, 1)));
    }

    #[test]
    fn gregorian_calendar_math_matches_real_dates() {
        assert_eq!(weekday_of(2026, 12, 13), 0); // Sunday, December 13, 2026
        assert_eq!(weekday_of(2024, 2, 29), 4); // Thursday, leap day
        assert!(is_leap_year(2024));
        assert!(!is_leap_year(2026));
        assert_eq!(days_in_month(2024, 2), 29);
        assert_eq!(days_in_month(2026, 2), 28);
        assert_eq!(format_time_12h(21, 0, 0), "9:00:00 PM");
        assert_eq!(format_time_12h(0, 5, 9), "12:05:09 AM");

        let grid = build_calendar_grid(2026, 12);
        // Dec 1, 2026 is Tuesday (index 2)
        assert_eq!(grid[2], (2026, 12, 1, true));
        assert_eq!(grid[0], (2026, 11, 29, false));
        assert_eq!(grid[32], (2026, 12, 31, true));
        assert_eq!(grid[33], (2027, 1, 1, false));
    }

    #[test]
    fn tray_overflow_renders_all_eras_and_win7_customize_link() {
        let state = TrayOverflowState::default();
        for era in [
            FlyoutEra::Classic,
            FlyoutEra::WinXp,
            FlyoutEra::Win7,
            FlyoutEra::Win10,
            FlyoutEra::Win11,
        ] {
            let before = make_backdrop(640, 480);
            let mut after = before.clone();
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let layout =
                render_tray_overflow_flyout(&mut after, 640, 480, era, 520, 440, &state, Some(&mut cb));
            assert_eq!(layout.item_rects.len(), 6);
            assert!(count_changed_pixels(&before, &after) > 5000);
            if era == FlyoutEra::Win7 {
                assert!(layout.customize_link.is_some());
                assert!(texts.iter().any(|t| t == "Customize..."));
            } else {
                assert!(layout.customize_link.is_none());
            }
        }
    }

    #[test]
    fn volume_flyout_exact_dimensions_across_eras() {
        let state = VolumeFlyoutState::default();
        let cases = [
            (FlyoutEra::Classic, 84, 176),
            (FlyoutEra::WinXp, 84, 176),
            (FlyoutEra::Win7, 90, 252),
            (FlyoutEra::Win10, 360, 104),
            (FlyoutEra::Win11, 360, 104),
        ];
        for (era, ew, eh) in cases {
            let before = make_backdrop(800, 600);
            let mut after = before.clone();
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let layout =
                render_volume_flyout(&mut after, 800, 600, era, 790, 560, &state, Some(&mut cb));
            assert_eq!((layout.panel.w, layout.panel.h), (ew, eh));
            assert!(count_changed_pixels(&before, &after) > (ew * eh / 2) as usize);
            match era {
                FlyoutEra::Classic | FlyoutEra::WinXp => {
                    assert!(texts.iter().any(|t| t == "Volume"));
                    assert!(texts.iter().any(|t| t == "Mute"));
                }
                FlyoutEra::Win7 => {
                    assert!(layout.mixer_link.is_some());
                    assert!(texts.iter().any(|t| t == "Mixer"));
                }
                FlyoutEra::Win10 | FlyoutEra::Win11 => {
                    assert!(texts.iter().any(|t| t.contains("Speakers")));
                    assert!(texts.iter().any(|t| t == "68"));
                }
            }
        }
    }

    #[test]
    fn network_flyout_single_real_vibedos_ethernet_adapter_only() {
        let state = NetworkFlyoutState {
            tx_bytes: 2048,
            rx_bytes: 16_384,
            tx_packets: 12,
            rx_packets: 34,
            ..NetworkFlyoutState::default()
        };
        let cases = [
            (FlyoutEra::Classic, 264, 218),
            (FlyoutEra::WinXp, 264, 218),
            (FlyoutEra::Win7, 280, 216),
            (FlyoutEra::Win10, 360, 224),
            (FlyoutEra::Win11, 360, 224),
        ];
        for (era, ew, eh) in cases {
            let before = make_backdrop(800, 600);
            let mut after = before.clone();
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let layout =
                render_network_flyout(&mut after, 800, 600, era, 790, 560, &state, Some(&mut cb));
            assert_eq!((layout.panel.w, layout.panel.h), (ew, eh));
            assert!(layout.settings_link.is_some());
            assert!(count_changed_pixels(&before, &after) > (ew * eh / 2) as usize);

            // Real vibeDOS Ethernet adapter details must appear, zero fake Wi-Fi SSIDs.
            assert!(texts.iter().any(|t| t.contains("vibeDOS Virtual Ethernet Adapter")));
            assert!(texts.iter().any(|t| t.contains("Unlimited (Host)")));
            assert!(texts.iter().any(|t| t.contains("10.0.2.15")));
            assert!(!texts.iter().any(|t| t.contains("Home-5G") || t.contains("NETGEAR") || t.contains("xfinity")));

            match era {
                FlyoutEra::Classic | FlyoutEra::WinXp => {
                    assert!(texts.iter().any(|t| t == "Local Area Connection"));
                }
                FlyoutEra::Win7 => {
                    assert!(texts.iter().any(|t| t == "Currently connected to:"));
                    assert!(texts.iter().any(|t| t == "Local Area Connection"));
                    assert!(texts.iter().any(|t| t == "Open Network and Sharing Center"));
                }
                FlyoutEra::Win10 | FlyoutEra::Win11 => {
                    assert!(texts.iter().any(|t| t == "Ethernet"));
                    assert!(texts.iter().any(|t| t == "Network & Internet settings"));
                }
            }
        }
    }

    #[test]
    fn volume_mixer_window_renders_all_eras_and_hit_tests() {
        let state = VolumeMixerState::default();
        for era in [
            FlyoutEra::Classic,
            FlyoutEra::WinXp,
            FlyoutEra::Win7,
            FlyoutEra::Win10,
            FlyoutEra::Win11,
        ] {
            let before = make_backdrop(800, 600);
            let mut after = before.clone();
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let layout =
                render_volume_mixer_window(&mut after, 800, 600, era, 120, 120, &state, Some(&mut cb));
            assert_eq!(layout.app_channels.len(), 3);
            assert!(layout.divider_x > layout.device_channel.column_rect.right());
            assert!(count_changed_pixels(&before, &after) > 50_000);
            assert!(texts.iter().any(|t| t == "Device"));
            assert!(texts.iter().any(|t| t == "Applications"));
            assert!(texts.iter().any(|t| t == "Speakers"));
            assert!(texts.iter().any(|t| t == "System Sounds"));

            // Hit-testing: close button, master mute, master slider top/bottom, session slider & mute.
            let cb_r = layout.close_button;
            assert_eq!(
                hit_test_volume_mixer(&layout, cb_r.x + 2, cb_r.y + 2),
                VolumeMixerHit::CloseButton
            );
            let mm = layout.device_channel.mute_button;
            assert_eq!(
                hit_test_volume_mixer(&layout, mm.x + 4, mm.y + 4),
                VolumeMixerHit::MasterMuteButton
            );
            let mt = layout.device_channel.slider_track;
            assert_eq!(
                hit_test_volume_mixer(&layout, mt.x + mt.w / 2, mt.y + 1),
                VolumeMixerHit::MasterSlider { volume: 99 }
            );
            let app0 = layout.app_channels[0];
            assert_eq!(
                hit_test_volume_mixer(&layout, app0.mute_button.x + 4, app0.mute_button.y + 4),
                VolumeMixerHit::SessionMuteButton { session_id: 1 }
            );
            assert_eq!(
                apply_volume_mixer_drag(&layout, 0, mt.bottom()),
                Some(0)
            );
            assert_eq!(
                apply_volume_mixer_drag(&layout, 1, app0.slider_track.y),
                Some(100)
            );
        }
    }

    #[test]
    fn volume_flyout_hit_test_and_muted_red_slash() {
        let state = VolumeFlyoutState {
            volume: 60,
            muted: true,
            ..VolumeFlyoutState::default()
        };
        let mut buf = make_backdrop(800, 600);
        let layout = render_volume_flyout(&mut buf, 800, 600, FlyoutEra::Win7, 790, 560, &state, None);
        let ml = layout.mixer_link.unwrap();
        assert_eq!(
            hit_test_volume_flyout(&layout, FlyoutEra::Win7, ml.x + 4, ml.y + 4),
            VolumeFlyoutHit::MixerLink
        );
        assert_eq!(
            hit_test_volume_flyout(
                &layout,
                FlyoutEra::Win7,
                layout.mute_button.x + 4,
                layout.mute_button.y + 4
            ),
            VolumeFlyoutHit::MuteButton
        );
        // Verify red slash pixels are rendered inside the mute button when muted.
        let mut red_px = 0;
        for py in layout.mute_button.y..layout.mute_button.bottom() {
            for px in layout.mute_button.x..layout.mute_button.right() {
                let i = (py as usize * 800 + px as usize) * 4;
                if buf[i] > 180 && buf[i] > buf[i + 1].saturating_add(80) && buf[i] > buf[i + 2].saturating_add(80) {
                    red_px += 1;
                }
            }
        }
        assert!(red_px >= 10, "expected red mute slash pixels, got {red_px}");
    }

    #[test]
    fn clock_calendar_flyout_win7_analog_and_win10_win11() {
        let state = ClockCalendarState::default();
        let cases = [
            (FlyoutEra::Win7, 318, 226),
            (FlyoutEra::Win10, 360, 440),
            (FlyoutEra::Win11, 360, 440),
        ];
        for (era, ew, eh) in cases {
            let before = make_backdrop(800, 600);
            let mut after = before.clone();
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let layout = render_clock_calendar_flyout(
                &mut after,
                800,
                600,
                era,
                790,
                560,
                &state,
                Some(&mut cb),
            );
            assert_eq!((layout.panel.w, layout.panel.h), (ew, eh));
            assert_eq!(layout.day_cells.len(), 42);
            assert!(texts.iter().any(|t| t == "Sunday, December 13, 2026"));
            assert!(texts.iter().any(|t| t == "9:00:00 PM"));
            assert!(texts.iter().any(|t| t == "December 2026"));
            assert!(count_changed_pixels(&before, &after) > (ew * eh / 2) as usize);
        }
    }

    #[test]
    fn win7_analog_clock_draws_red_second_hand() {
        let (w, h) = (128, 128);
        let mut buf = vec![0u8; w * h * 4];
        draw_win7_analog_clock(&mut buf, w, h, 64.0, 64.0, 48.0, 9, 0, 15);
        // Second hand at 15 seconds points right (+x) from center
        let mut red_pixels = 0;
        for x in 70..100 {
            let i = (64 * w + x) * 4;
            if buf[i] > 180 && buf[i] > buf[i + 1].saturating_add(80) && buf[i] > buf[i + 2].saturating_add(80) {
                red_pixels += 1;
            }
        }
        assert!(red_pixels >= 15, "expected red second hand pixels, got {red_pixels}");
    }

    #[test]
    fn win11_taskbar_gap_is_12px_and_fallback_font_renders() {
        let state = VolumeFlyoutState::default();
        let before = make_backdrop(800, 600);
        let mut after = before.clone();
        let taskbar_top = 552;
        let layout = render_volume_flyout(
            &mut after,
            800,
            600,
            FlyoutEra::Win11,
            788,
            taskbar_top,
            &state,
            None,
        );
        assert_eq!(taskbar_top - layout.panel.bottom(), 12);
        assert!(count_changed_pixels(&before, &after) > 20_000);
    }

    #[test]
    fn tray_chevron_button_draws_hover_and_win7_shadow() {
        let (w, h) = (40, 40);
        let mut buf = vec![0x30u8; w * h * 4];
        draw_tray_chevron_button(
            &mut buf,
            w,
            h,
            FlyoutRect::new(4, 4, 24, 32),
            FlyoutEra::Win7,
            true,
            true,
            false,
        );
        // Center pixel of the 7x4 chevron peak at (16, 18) should be white
        let i = (18 * w + 16) * 4;
        assert_eq!((buf[i], buf[i + 1], buf[i + 2]), (255, 255, 255));
    }

    #[test]
    fn tray_icon_slot_all_eras_rest_hover_pressed_and_exact_colors() {
        let (w, h) = (48, 48);
        let slot = FlyoutRect::new(8, 8, 28, 32);

        // 1. Classic (Win 95/98/ME/NT4/2000): no hover box at rest or hover, sunken bevel on pressed
        let base_classic = vec![0xC0u8; w * h * 4];
        let mut classic_rest = base_classic.clone();
        let mut classic_hover = base_classic.clone();
        let mut classic_pressed = base_classic.clone();
        render_tray_icon_slot_rgba32(
            &mut classic_rest,
            w,
            h,
            slot,
            &TraySlotParams {
                era: FlyoutEra::Classic,
                icon: TraySlotIcon::Volume { volume: 75, muted: false },
                state: TraySlotState::Normal,
                dark_taskbar: false,
            },
        );
        render_tray_icon_slot_rgba32(
            &mut classic_hover,
            w,
            h,
            slot,
            &TraySlotParams {
                era: FlyoutEra::Classic,
                icon: TraySlotIcon::Volume { volume: 75, muted: false },
                state: TraySlotState::Hovered,
                dark_taskbar: false,
            },
        );
        render_tray_icon_slot_rgba32(
            &mut classic_pressed,
            w,
            h,
            slot,
            &TraySlotParams {
                era: FlyoutEra::Classic,
                icon: TraySlotIcon::Volume { volume: 75, muted: false },
                state: TraySlotState::Pressed,
                dark_taskbar: false,
            },
        );
        assert_eq!(classic_rest, classic_hover, "Classic tray slot must have no hover box");
        assert_ne!(classic_rest, classic_pressed, "Classic pressed tray slot must draw sunken bevel");
        // Top-left border of classic sunken bevel is #808080
        let tl_idx = (slot.y as usize * w + slot.x as usize) * 4;
        assert_eq!(
            (classic_pressed[tl_idx], classic_pressed[tl_idx + 1], classic_pressed[tl_idx + 2]),
            (0x80, 0x80, 0x80)
        );
        // Classic speaker must have blue wave pixels and black outline pixels
        let mut has_blue_wave = false;
        let mut has_black_outline = false;
        for chunk in classic_rest.chunks_exact(4) {
            if chunk[0] == 0x00 && chunk[1] == 0x00 && chunk[2] == 0xFF {
                has_blue_wave = true;
            }
            if chunk[0] == 0x00 && chunk[1] == 0x00 && chunk[2] == 0x00 {
                has_black_outline = true;
            }
        }
        assert!(has_blue_wave, "Classic speaker must render blue sound waves");
        assert!(has_black_outline, "Classic speaker must render #000000 outline");

        // Classic network icon must contain #008080 teal and #00FF00 active green
        let mut classic_net = base_classic.clone();
        render_tray_icon_slot_rgba32(
            &mut classic_net,
            w,
            h,
            slot,
            &TraySlotParams {
                era: FlyoutEra::Classic,
                icon: TraySlotIcon::Network { connected: true },
                state: TraySlotState::Normal,
                dark_taskbar: false,
            },
        );
        assert!(classic_net.chunks_exact(4).any(|p| p[0] == 0x00 && p[1] == 0x80 && p[2] == 0x80));
        assert!(classic_net.chunks_exact(4).any(|p| p[0] == 0x00 && p[1] == 0xFF && p[2] == 0x00));

        // 2. WinXP Luna: #1B65C7 / #52A5FF / #FFFFFF icon and hover glow pill
        let base_xp = vec![0x20u8; w * h * 4];
        let mut xp_rest = base_xp.clone();
        let mut xp_hover = base_xp.clone();
        render_tray_icon_slot_rgba32(
            &mut xp_rest,
            w,
            h,
            slot,
            &TraySlotParams {
                era: FlyoutEra::WinXp,
                icon: TraySlotIcon::Network { connected: true },
                state: TraySlotState::Normal,
                dark_taskbar: true,
            },
        );
        render_tray_icon_slot_rgba32(
            &mut xp_hover,
            w,
            h,
            slot,
            &TraySlotParams {
                era: FlyoutEra::WinXp,
                icon: TraySlotIcon::Network { connected: true },
                state: TraySlotState::Hovered,
                dark_taskbar: true,
            },
        );
        assert!(xp_rest.chunks_exact(4).any(|p| p[0] == 0x1B && p[1] == 0x65 && p[2] == 0xC7));
        assert!(xp_rest.chunks_exact(4).any(|p| p[0] == 0x52 && p[1] == 0xA5 && p[2] == 0xFF));
        assert!(count_changed_pixels(&xp_rest, &xp_hover) > 150);

        // 3. Win7 Aero: pure-white #FFFFFF icon with dark #102030 drop shadow, frosted hover & brighter pressed pill
        let base_aero = vec![0x40u8; w * h * 4];
        let mut w7_rest = base_aero.clone();
        let mut w7_hover = base_aero.clone();
        let mut w7_pressed = base_aero.clone();
        for (buf, st) in [
            (&mut w7_rest, TraySlotState::Normal),
            (&mut w7_hover, TraySlotState::Hovered),
            (&mut w7_pressed, TraySlotState::Pressed),
        ] {
            render_tray_icon_slot_rgba32(
                buf,
                w,
                h,
                slot,
                &TraySlotParams {
                    era: FlyoutEra::Win7,
                    icon: TraySlotIcon::Volume { volume: 80, muted: false },
                    state: st,
                    dark_taskbar: true,
                },
            );
        }
        assert!(w7_rest.chunks_exact(4).any(|p| p[0] == 0xFF && p[1] == 0xFF && p[2] == 0xFF));
        // Dark drop shadow must darken at least some pixels below the white icon relative to 0x40 backdrop
        assert!(w7_rest.chunks_exact(4).any(|p| p[0] < 0x30 && p[1] < 0x35));
        // Pressed glass pill must be brighter than hovered glass pill at an interior non-icon corner pixel
        let bg_px = ((slot.y + 4) as usize * w + (slot.x + 4) as usize) * 4;
        assert!(w7_hover[bg_px] > w7_rest[bg_px]);
        assert!(w7_pressed[bg_px] > w7_hover[bg_px]);

        // 4. Win10 & Win11: flat translucent vs 4px-rounded hover/pressed pills
        for era in [FlyoutEra::Win10, FlyoutEra::Win11] {
            let base = vec![0x18u8; w * h * 4];
            let mut rest = base.clone();
            let mut hover = base.clone();
            let mut pressed = base.clone();
            for (buf, st) in [
                (&mut rest, TraySlotState::Normal),
                (&mut hover, TraySlotState::Hovered),
                (&mut pressed, TraySlotState::Pressed),
            ] {
                render_tray_icon_slot_rgba32(
                    buf,
                    w,
                    h,
                    slot,
                    &TraySlotParams {
                        era,
                        icon: TraySlotIcon::Network { connected: true },
                        state: st,
                        dark_taskbar: true,
                    },
                );
            }
            assert!(rest.chunks_exact(4).any(|p| p[0] == 0xFF && p[1] == 0xFF && p[2] == 0xFF));
            assert!(count_changed_pixels(&rest, &hover) > 100);
            assert!(count_changed_pixels(&hover, &pressed) > 100);
        }

        // Win11 light taskbar hover pill darkens light backdrop
        let base_light = vec![0xF0u8; w * h * 4];
        let mut w11_light_hover = base_light.clone();
        render_tray_icon_slot_rgba32(
            &mut w11_light_hover,
            w,
            h,
            slot,
            &TraySlotParams {
                era: FlyoutEra::Win11,
                icon: TraySlotIcon::Clock,
                state: TraySlotState::Hovered,
                dark_taskbar: false,
            },
        );
        let center_px = ((slot.y + slot.h / 2) as usize * w + (slot.x + slot.w / 2) as usize) * 4;
        assert!(w11_light_hover[center_px] < base_light[center_px]);
    }

    #[test]
    fn win7_analog_clock_and_calendar_flyout_complete() {
        let state = ClockCalendarState {
            today_year: 2026,
            today_month: 12,
            today_day: 13,
            view_year: 2026,
            view_month: 12,
            selected_day: Some(15),
            hour: 23,
            minute: 8,
            second: 42,
            settings_hovered: true,
            light_theme: false,
        };
        // Win7: analog clock + calendar + "Change date and time settings..."
        let mut w7_buf = make_backdrop(800, 600);
        let mut w7_texts = Vec::<String>::new();
        let mut w7_cb = |_b: &mut [u8],
                         _bw: usize,
                         _bh: usize,
                         _x: i32,
                         _y: i32,
                         _px: f32,
                         _st: FlyoutFontStyle,
                         _col: [u8; 4],
                         _mx: i32,
                         t: &str| {
            w7_texts.push(t.to_string());
        };
        let w7_layout = render_clock_calendar_flyout(
            &mut w7_buf,
            800,
            600,
            FlyoutEra::Win7,
            790,
            560,
            &state,
            Some(&mut w7_cb),
        );
        assert!(w7_layout.settings_link.is_some());
        assert_eq!(w7_layout.day_cells.len(), 42);
        assert!(w7_texts.iter().any(|t| t == "Change date and time settings..."));
        assert!(w7_texts.iter().any(|t| t == "11:08:42 PM"));
        assert!(w7_texts.iter().any(|t| t == "Sunday, December 13, 2026"));

        // Win10 & Win11: large digital clock "11:08:42 PM" + full date + calendar grid
        for era in [FlyoutEra::Win10, FlyoutEra::Win11] {
            let mut buf = make_backdrop(800, 600);
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let layout = render_clock_calendar_flyout(
                &mut buf,
                800,
                600,
                era,
                790,
                560,
                &state,
                Some(&mut cb),
            );
            assert_eq!(layout.day_cells.len(), 42);
            assert!(texts.iter().any(|t| t == "11:08:42 PM"));
            assert!(texts.iter().any(|t| t == "Sunday, December 13, 2026"));
            assert!(texts.iter().any(|t| t == "December 2026"));
        }
    }

    #[test]
    fn volume_flyout_slider_mute_and_vibedos_device_header() {
        // Win7 SndVolSSO: green peak-level bar pixels + Mixer link + vertical slider hit test
        let state = VolumeFlyoutState {
            volume: 72,
            muted: false,
            peak_level: 0.65,
            ..VolumeFlyoutState::default()
        };
        let mut w7_buf = make_backdrop(800, 600);
        let w7_layout = render_volume_flyout(
            &mut w7_buf,
            800,
            600,
            FlyoutEra::Win7,
            790,
            560,
            &state,
            None,
        );
        assert!(w7_layout.mixer_link.is_some());
        // Verify green peak-level bar pixels inside slider track
        let tr = w7_layout.slider_track;
        let mut green_px = 0;
        for py in tr.y..tr.bottom() {
            for px in tr.x..tr.right() {
                let i = (py as usize * 800 + px as usize) * 4;
                if w7_buf[i + 1] > 150
                    && w7_buf[i + 1] > w7_buf[i].saturating_add(50)
                    && w7_buf[i + 1] > w7_buf[i + 2].saturating_add(40)
                {
                    green_px += 1;
                }
            }
        }
        assert!(green_px >= 40, "expected live green peak-level pixels in Win7 SndVolSSO, got {green_px}");

        // Win10 / Win11: Speakers (vibeDOS High Definition Audio) header + horizontal slider
        for era in [FlyoutEra::Win10, FlyoutEra::Win11] {
            let mut buf = make_backdrop(800, 600);
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let layout = render_volume_flyout(&mut buf, 800, 600, era, 790, 560, &state, Some(&mut cb));
            assert!(
                texts.iter().any(|t| t == "Speakers (vibeDOS High Definition Audio)"),
                "expected exact vibeDOS audio device header, got {texts:?}"
            );
            assert!(texts.iter().any(|t| t == "72"));
            let hit_mid = hit_test_volume_flyout(
                &layout,
                era,
                layout.slider_track.x + layout.slider_track.w / 2,
                layout.slider_track.y + layout.slider_track.h / 2,
            );
            assert_eq!(hit_mid, VolumeFlyoutHit::Slider { volume: 50 });
        }
    }

    #[test]
    fn network_flyout_ethernet_only_zero_wifi_strings() {
        let state = NetworkFlyoutState {
            tx_bytes: 4096,
            rx_bytes: 32_768,
            tx_packets: 25,
            rx_packets: 80,
            ..NetworkFlyoutState::default()
        };
        let forbidden_wifi = ["wi-fi", "wifi", "wireless", "ssid", "home-5g", "netgear", "xfinity", "wlan"];
        for era in [
            FlyoutEra::Classic,
            FlyoutEra::WinXp,
            FlyoutEra::Win7,
            FlyoutEra::Win10,
            FlyoutEra::Win11,
        ] {
            let mut buf = make_backdrop(800, 600);
            let mut texts = Vec::<String>::new();
            let mut cb = |_b: &mut [u8],
                          _bw: usize,
                          _bh: usize,
                          _x: i32,
                          _y: i32,
                          _px: f32,
                          _st: FlyoutFontStyle,
                          _col: [u8; 4],
                          _mx: i32,
                          t: &str| {
                texts.push(t.to_string());
            };
            let _layout = render_network_flyout(&mut buf, 800, 600, era, 790, 560, &state, Some(&mut cb));
            assert!(texts.iter().any(|t| t.contains("vibeDOS Virtual Ethernet Adapter")));
            assert!(texts.iter().any(|t| t.contains("Unlimited (Host)")));
            assert!(texts.iter().any(|t| t.contains("TX:") && t.contains("RX:")));
            for text in &texts {
                let lower = text.to_ascii_lowercase();
                for bad in forbidden_wifi {
                    assert!(
                        !lower.contains(bad),
                        "Network flyout for {era:?} must contain zero Wi-Fi strings, found {text:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn tray_icon_context_menus_per_edition_exact_items() {
        // Win7 Volume right-click exact 5 items
        let vol_w7 = tray_icon_context_menu(FlyoutEra::Win7, TrayIconTarget::Volume);
        let vol_w7_labels: Vec<&str> = vol_w7.iter().map(|i| i.label).collect();
        assert_eq!(
            vol_w7_labels,
            vec![
                "Open Volume Mixer",
                "Playback devices",
                "Recording devices",
                "Sounds",
                "Volume control options",
            ]
        );

        // Win7 Network right-click exact 2 items
        let net_w7 = tray_icon_context_menu(FlyoutEra::Win7, TrayIconTarget::Network);
        let net_w7_labels: Vec<&str> = net_w7.iter().map(|i| i.label).collect();
        assert_eq!(
            net_w7_labels,
            vec![
                "Troubleshoot problems",
                "Open Network and Sharing Center",
            ]
        );

        // Win7 Clock right-click exact 12 entries (including 2 separators)
        let clk_w7 = tray_icon_context_menu(FlyoutEra::Win7, TrayIconTarget::Clock);
        let clk_w7_labels: Vec<&str> = clk_w7
            .iter()
            .map(|i| if i.is_separator { "---" } else { i.label })
            .collect();
        assert_eq!(
            clk_w7_labels,
            vec![
                "Adjust date/time",
                "Customize notification icons",
                "---",
                "Toolbars",
                "Cascade windows",
                "Show windows stacked",
                "Show windows side by side",
                "Show the desktop",
                "---",
                "Start Task Manager",
                "Lock the taskbar",
                "Properties",
            ]
        );
        assert!(clk_w7[3].has_submenu);
        assert!(clk_w7[10].checked);

        // Lock state toggle works
        let clk_unlocked = tray_icon_context_menu_with_lock(FlyoutEra::Win7, TrayIconTarget::Clock, false);
        assert!(!clk_unlocked[10].checked);

        // Classic/WinXp and Win10/Win11 edition menus are non-empty and era-authentic
        let vol_xp = tray_icon_context_menu(FlyoutEra::WinXp, TrayIconTarget::Volume);
        assert_eq!(vol_xp[0].label, "Open Volume Control");
        assert!(vol_xp[0].is_default);

        let net_10 = tray_icon_context_menu(FlyoutEra::Win10, TrayIconTarget::Network);
        assert_eq!(net_10[1].label, "Open Network & Internet settings");

        let clk_11 = tray_icon_context_menu(FlyoutEra::Win11, TrayIconTarget::Clock);
        assert_eq!(clk_11.last().unwrap().label, "Taskbar settings");
    }
}
