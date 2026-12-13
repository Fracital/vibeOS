//! 1:1 era-authentic RGBA32 renderers for Windows taskbar tray flyouts and the
//! tray overflow chevron button.
//!
//! Covers Classic (Win95/98/ME/NT4/2000), Windows XP, Windows 7 (Aero Glass
//! with 2-pass backdrop blur, inner white glass bevel, and 1px dark outer
//! border), Windows 10 (dark `#1F1F1F` Acrylic borderless flat flyout), and
//! Windows 11 (rounded 8px floating Mica/Acrylic card with 12px taskbar gap):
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
            device_name: "Speakers (High Definition Audio Device)".to_string(),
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

            // Vertical slider track + live green peak meter bar
            let track = FlyoutRect::new(fx + fw / 2 - 3, inner.y + 42, 6, 122);
            fill_rounded_rect(buf, bw, bh, track, 2, [0xE6, 0xEA, 0xEE, 0xFF]);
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

            // Tick marks on the right of the track
            for i in 0..=10 {
                let ty = track.y + 4 + (i * (track.h - 8)) / 10;
                let tw = if i == 0 || i == 5 || i == 10 { 4 } else { 2 };
                fill_rect(
                    buf,
                    bw,
                    bh,
                    FlyoutRect::new(track.right() + 6, ty, tw, 1),
                    [0x9C, 0xA4, 0xAE, 0xFF],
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

            // Mute icon button below slider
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
                "Speakers (High Definition Audio Device)"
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

// ============================================================================
// 3. Network Flyout
// ============================================================================

/// Single Wi-Fi network entry inside the Network flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WifiNetworkEntry {
    pub ssid: String,
    /// Signal strength in `1..=5` bars.
    pub signal_bars: u8,
    pub secured: bool,
    pub connected: bool,
}

impl WifiNetworkEntry {
    pub fn new(ssid: impl Into<String>, signal_bars: u8, secured: bool, connected: bool) -> Self {
        Self {
            ssid: ssid.into(),
            signal_bars: signal_bars.clamp(1, 5),
            secured,
            connected,
        }
    }
}

/// State passed to [`render_network_flyout`].
#[derive(Debug, Clone)]
pub struct NetworkFlyoutState {
    pub active_name: String,
    pub active_status: String,
    pub wired_connected: bool,
    pub wifi_enabled: bool,
    pub airplane_mode: bool,
    pub wifi_networks: Vec<WifiNetworkEntry>,
    pub hovered_wifi: Option<usize>,
    pub settings_link_hovered: bool,
    pub light_theme: bool,
}

impl Default for NetworkFlyoutState {
    fn default() -> Self {
        Self {
            active_name: "Network".to_string(),
            active_status: "Internet access".to_string(),
            wired_connected: true,
            wifi_enabled: true,
            airplane_mode: false,
            wifi_networks: vec![
                WifiNetworkEntry::new("Home-5G", 5, true, false),
                WifiNetworkEntry::new("NETGEAR42", 4, true, false),
                WifiNetworkEntry::new("xfinitywifi", 3, false, false),
                WifiNetworkEntry::new("ATT-Fiber-88", 2, true, false),
            ],
            hovered_wifi: None,
            settings_link_hovered: false,
            light_theme: false,
        }
    }
}

/// Hit-test geometry returned by [`render_network_flyout`].
#[derive(Debug, Clone, Default)]
pub struct NetworkFlyoutLayout {
    pub panel: FlyoutRect,
    pub wifi_rows: Vec<FlyoutRect>,
    pub settings_link: Option<FlyoutRect>,
    pub wifi_tile: Option<FlyoutRect>,
    pub airplane_tile: Option<FlyoutRect>,
}

/// Renders the era-authentic Windows Network flyout.
///
/// - `Win7` (`pnidui`): `280x320` Aero Glass floating popup with
///   `Currently connected to:` section (`Network` + `Internet access` +
///   Ethernet icon), separator, `Wireless Network Connection` list with 5-bar
///   signal strength icons + lock badge, and `Open Network and Sharing Center`
///   link at bottom.
/// - `Win10` / `Win11`: `360x420` flyout with connected `Network (Connected)`
///   card, Wi-Fi list, and `Network & Internet settings` + `Wi-Fi` / `Airplane
///   mode` quick tiles at bottom.
/// - `Classic` / `WinXp`: Classic `260x216` raised status dialog.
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
    match era {
        FlyoutEra::Classic | FlyoutEra::WinXp => {
            let (fw, fh) = (260, 216);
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
            let grp = FlyoutRect::new(fx + 12, fy + 34, fw - 24, 128);
            stroke_rect(buf, bw, bh, grp, [0x80, 0x80, 0x80, 0xFF]);
            draw_ethernet_icon(buf, bw, bh, grp.x + 12, grp.y + 16, true);
            emit_text(
                buf,
                bw,
                bh,
                grp.x + 42,
                grp.y + 16,
                11.0,
                FlyoutFontStyle::Bold,
                [0x00, 0x00, 0x00, 0xFF],
                grp.right() - 8,
                &state.active_name,
                &mut draw_text,
            );
            let status_line = if state.wired_connected {
                "Status: Connected"
            } else {
                "Status: Disconnected"
            };
            emit_text(
                buf,
                bw,
                bh,
                grp.x + 42,
                grp.y + 34,
                11.0,
                FlyoutFontStyle::Regular,
                [0x00, 0x00, 0x00, 0xFF],
                grp.right() - 8,
                status_line,
                &mut draw_text,
            );
            emit_text(
                buf,
                bw,
                bh,
                grp.x + 12,
                grp.y + 66,
                11.0,
                FlyoutFontStyle::Regular,
                [0x00, 0x00, 0x00, 0xFF],
                grp.right() - 8,
                "Speed: 100.0 Mbps",
                &mut draw_text,
            );
            emit_text(
                buf,
                bw,
                bh,
                grp.x + 12,
                grp.y + 88,
                11.0,
                FlyoutFontStyle::Regular,
                [0x00, 0x00, 0x00, 0xFF],
                grp.right() - 8,
                &state.active_status,
                &mut draw_text,
            );

            // Properties button
            let prop_btn = FlyoutRect::new(fx + 12, fy + fh - 36, 84, 23);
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
                wifi_rows: Vec::new(),
                settings_link: Some(prop_btn),
                wifi_tile: None,
                airplane_tile: None,
            }
        }
        FlyoutEra::Win7 => {
            let (fw, fh) = (280, 320);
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

            // Active connection row
            let active_y = inner.y + 30;
            draw_ethernet_icon(buf, bw, bh, inner.x + 14, active_y + 4, state.wired_connected);
            emit_text(
                buf,
                bw,
                bh,
                inner.x + 42,
                active_y + 2,
                12.0,
                FlyoutFontStyle::Semibold,
                [0x1E, 0x1E, 0x1E, 0xFF],
                inner.right() - 10,
                &state.active_name,
                &mut draw_text,
            );
            emit_text(
                buf,
                bw,
                bh,
                inner.x + 42,
                active_y + 18,
                11.0,
                FlyoutFontStyle::Regular,
                [0x5A, 0x6A, 0x7A, 0xFF],
                inner.right() - 10,
                &state.active_status,
                &mut draw_text,
            );

            // Separator
            let sep_y = active_y + 42;
            fill_rect(
                buf,
                bw,
                bh,
                FlyoutRect::new(inner.x + 10, sep_y, inner.w - 20, 1),
                [0xD8, 0xE1, 0xEA, 0xFF],
            );

            // "Wireless Network Connection" header
            emit_text(
                buf,
                bw,
                bh,
                inner.x + 12,
                sep_y + 10,
                11.5,
                FlyoutFontStyle::Semibold,
                [0x1F, 0x4E, 0x79, 0xFF],
                inner.right() - 28,
                "Wireless Network Connection",
                &mut draw_text,
            );

            // Wi-Fi list rows (up to 4 visible)
            let mut wifi_rows = Vec::new();
            let row_h = 42;
            let list_y = sep_y + 30;
            for (idx, net) in state.wifi_networks.iter().take(4).enumerate() {
                let row = FlyoutRect::new(
                    inner.x + 6,
                    list_y + (idx as i32) * row_h,
                    inner.w - 12,
                    row_h - 2,
                );
                wifi_rows.push(row);

                if state.hovered_wifi == Some(idx) || net.connected {
                    fill_vgrad_rect(
                        buf,
                        bw,
                        bh,
                        row,
                        [0xF0, 0xF8, 0xFF, 0xFF],
                        [0xD5, 0xEB, 0xFF, 0xFF],
                    );
                    stroke_rounded_rect(buf, bw, bh, row, 2, [0x82, 0xBD, 0xEE, 0xFF]);
                }

                // SSID name
                emit_text(
                    buf,
                    bw,
                    bh,
                    row.x + 10,
                    row.y + 6,
                    12.0,
                    if net.connected {
                        FlyoutFontStyle::Semibold
                    } else {
                        FlyoutFontStyle::Regular
                    },
                    [0x1A, 0x1A, 0x1A, 0xFF],
                    row.right() - 44,
                    &net.ssid,
                    &mut draw_text,
                );
                let sub = if net.connected {
                    "Connected"
                } else if net.secured {
                    "Secured"
                } else {
                    "Open"
                };
                emit_text(
                    buf,
                    bw,
                    bh,
                    row.x + 10,
                    row.y + 22,
                    10.5,
                    FlyoutFontStyle::Regular,
                    [0x66, 0x72, 0x7E, 0xFF],
                    row.right() - 44,
                    sub,
                    &mut draw_text,
                );

                // 5-bar signal strength icon + optional lock badge
                draw_signal_bars_5(
                    buf,
                    bw,
                    bh,
                    row.right() - 32,
                    row.y + 12,
                    net.signal_bars,
                    [0x39, 0xB5, 0x4A, 0xFF],
                    [0xC8, 0xD0, 0xD8, 0xFF],
                );
                if net.secured {
                    draw_lock_badge(buf, bw, bh, row.right() - 13, row.y + 20);
                }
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
                wifi_rows,
                settings_link: Some(FlyoutRect::new(fx + 16, fy + fh - 28, fw - 32, 22)),
                wifi_tile: None,
                airplane_tile: None,
            }
        }
        FlyoutEra::Win10 | FlyoutEra::Win11 => {
            let (fw, fh) = (360, 420);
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
                [0xFF, 0xFF, 0xFF, 0x1C]
            };

            // Connected Network card at top
            let card = FlyoutRect::new(fx + 8, fy + 8, fw - 16, 62);
            let card_bg = if light {
                [0x00, 0x00, 0x00, 0x0A]
            } else {
                [0xFF, 0xFF, 0xFF, 0x12]
            };
            if era == FlyoutEra::Win11 {
                fill_rounded_rect(buf, bw, bh, card, 6, card_bg);
            } else {
                fill_rect(buf, bw, bh, card, card_bg);
            }
            draw_ethernet_icon(buf, bw, bh, card.x + 14, card.y + 20, state.wired_connected);
            emit_text(
                buf,
                bw,
                bh,
                card.x + 48,
                card.y + 14,
                14.0,
                FlyoutFontStyle::Semibold,
                fg,
                card.right() - 12,
                &state.active_name,
                &mut draw_text,
            );
            let conn_sub = if state.wired_connected {
                "Connected"
            } else {
                "Not connected"
            };
            emit_text(
                buf,
                bw,
                bh,
                card.x + 48,
                card.y + 34,
                12.0,
                FlyoutFontStyle::Regular,
                muted,
                card.right() - 12,
                conn_sub,
                &mut draw_text,
            );

            // Wi-Fi list
            let mut wifi_rows = Vec::new();
            let list_y = card.bottom() + 10;
            let row_h = 52;
            for (idx, net) in state.wifi_networks.iter().take(4).enumerate() {
                let row = FlyoutRect::new(
                    fx + 8,
                    list_y + (idx as i32) * row_h,
                    fw - 16,
                    row_h - 4,
                );
                wifi_rows.push(row);

                if state.hovered_wifi == Some(idx) {
                    let hcol = if light {
                        [0x00, 0x00, 0x00, 0x0D]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0x16]
                    };
                    if era == FlyoutEra::Win11 {
                        fill_rounded_rect(buf, bw, bh, row, 4, hcol);
                    } else {
                        fill_rect(buf, bw, bh, row, hcol);
                    }
                }

                // Signal bars on left
                draw_signal_bars_5(
                    buf,
                    bw,
                    bh,
                    row.x + 14,
                    row.y + 16,
                    net.signal_bars,
                    fg,
                    if light {
                        [0x00, 0x00, 0x00, 0x2A]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0x35]
                    },
                );
                if net.secured {
                    draw_lock_badge(buf, bw, bh, row.x + 32, row.y + 24);
                }

                emit_text(
                    buf,
                    bw,
                    bh,
                    row.x + 48,
                    row.y + 9,
                    13.5,
                    FlyoutFontStyle::Regular,
                    fg,
                    row.right() - 12,
                    &net.ssid,
                    &mut draw_text,
                );
                let sub = if net.connected {
                    "Connected, secured"
                } else if net.secured {
                    "Secured"
                } else {
                    "Open"
                };
                emit_text(
                    buf,
                    bw,
                    bh,
                    row.x + 48,
                    row.y + 27,
                    11.5,
                    FlyoutFontStyle::Regular,
                    muted,
                    row.right() - 12,
                    sub,
                    &mut draw_text,
                );
            }

            // Separator above settings & quick tiles
            let footer_y = fy + fh - 124;
            fill_rect(buf, bw, bh, FlyoutRect::new(fx + 12, footer_y, fw - 24, 1), sep_col);

            // "Network & Internet settings" link
            let link_rect = FlyoutRect::new(fx + 16, footer_y + 10, fw - 32, 34);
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

            // Bottom quick tiles: Wi-Fi & Airplane mode
            let tile_y = fy + fh - 68;
            let tile_w = 104;
            let tile_h = 56;
            let wifi_tile = FlyoutRect::new(fx + 16, tile_y, tile_w, tile_h);
            let air_tile = FlyoutRect::new(fx + 16 + tile_w + 8, tile_y, tile_w, tile_h);

            let inactive_tile = if light {
                [0x00, 0x00, 0x00, 0x10]
            } else {
                [0x38, 0x38, 0x38, 0xFF]
            };
            let tile_radius = if era == FlyoutEra::Win11 { 4 } else { 0 };

            // Wi-Fi tile
            let wifi_bg = if state.wifi_enabled && !state.airplane_mode {
                accent
            } else {
                inactive_tile
            };
            let wifi_fg = if state.wifi_enabled && !state.airplane_mode {
                if era == FlyoutEra::Win11 && !light {
                    [0x00, 0x00, 0x00, 0xFF]
                } else {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                }
            } else {
                fg
            };
            fill_rounded_rect(buf, bw, bh, wifi_tile, tile_radius, wifi_bg);
            draw_signal_bars_5(
                buf,
                bw,
                bh,
                wifi_tile.x + 10,
                wifi_tile.y + 10,
                4,
                wifi_fg,
                [wifi_fg[0], wifi_fg[1], wifi_fg[2], 0x44],
            );
            emit_text(
                buf,
                bw,
                bh,
                wifi_tile.x + 10,
                wifi_tile.y + 34,
                11.5,
                FlyoutFontStyle::Regular,
                wifi_fg,
                wifi_tile.right() - 6,
                "Wi-Fi",
                &mut draw_text,
            );

            // Airplane mode tile
            let air_bg = if state.airplane_mode {
                accent
            } else {
                inactive_tile
            };
            let air_fg = if state.airplane_mode {
                if era == FlyoutEra::Win11 && !light {
                    [0x00, 0x00, 0x00, 0xFF]
                } else {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                }
            } else {
                fg
            };
            fill_rounded_rect(buf, bw, bh, air_tile, tile_radius, air_bg);
            draw_airplane_icon(buf, bw, bh, air_tile.x + 10, air_tile.y + 9, air_fg);
            emit_text(
                buf,
                bw,
                bh,
                air_tile.x + 10,
                air_tile.y + 34,
                11.5,
                FlyoutFontStyle::Regular,
                air_fg,
                air_tile.right() - 6,
                "Airplane mode",
                &mut draw_text,
            );

            NetworkFlyoutLayout {
                panel,
                wifi_rows,
                settings_link: Some(link_rect),
                wifi_tile: Some(wifi_tile),
                airplane_tile: Some(air_tile),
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
        // Crisp red X on right
        let red = [0xD9, 0x30, 0x25, 0xFF];
        for i in 0..6 {
            blend_pixel(buf, bw, bh, x + 11 + i, y + 5 + i, red);
            blend_pixel(buf, bw, bh, x + 16 - i, y + 5 + i, red);
        }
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
    // Network cable plug badge on left
    if connected {
        fill_rect(buf, bw, bh, FlyoutRect::new(x + 14, y + 11, 5, 5), [0x2E, 0xB8, 0x45, 0xFF]);
    } else {
        fill_rect(buf, bw, bh, FlyoutRect::new(x + 14, y + 11, 5, 5), [0xD9, 0x30, 0x25, 0xFF]);
    }
}

fn draw_signal_bars_5(
    buf: &mut [u8],
    bw: usize,
    bh: usize,
    x: i32,
    y: i32,
    bars: u8,
    active_col: [u8; 4],
    inactive_col: [u8; 4],
) {
    let active = bars.clamp(0, 5);
    for i in 0..5u8 {
        let bar_h = 3 + (i as i32) * 2;
        let bx = x + (i as i32) * 3;
        let by = y + 12 - bar_h;
        let col = if i < active { active_col } else { inactive_col };
        fill_rect(buf, bw, bh, FlyoutRect::new(bx, by, 2, bar_h), col);
    }
}

fn draw_lock_badge(buf: &mut [u8], bw: usize, bh: usize, x: i32, y: i32) {
    let gold = [0xE6, 0xB8, 0x30, 0xFF];
    let dark = [0x7A, 0x5A, 0x10, 0xFF];
    // Shackle
    stroke_rect(buf, bw, bh, FlyoutRect::new(x + 1, y, 5, 4), dark);
    // Body
    fill_rect(buf, bw, bh, FlyoutRect::new(x, y + 3, 7, 5), gold);
    stroke_rect(buf, bw, bh, FlyoutRect::new(x, y + 3, 7, 5), dark);
}

fn draw_airplane_icon(buf: &mut [u8], bw: usize, bh: usize, x: i32, y: i32, col: [u8; 4]) {
    // Crisp 14x14 airplane silhouette
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 6, y + 1, 2, 12), col);
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 1, y + 6, 12, 2), col);
    fill_rect(buf, bw, bh, FlyoutRect::new(x + 4, y + 11, 6, 2), col);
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
    fn network_flyout_exact_dimensions_and_content() {
        let state = NetworkFlyoutState::default();
        let cases = [
            (FlyoutEra::Win7, 280, 320),
            (FlyoutEra::Win10, 360, 420),
            (FlyoutEra::Win11, 360, 420),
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
            assert_eq!(layout.wifi_rows.len(), 4);
            assert!(count_changed_pixels(&before, &after) > (ew * eh / 2) as usize);
            if era == FlyoutEra::Win7 {
                assert!(texts.iter().any(|t| t == "Currently connected to:"));
                assert!(texts.iter().any(|t| t == "Open Network and Sharing Center"));
            } else {
                assert!(layout.wifi_tile.is_some());
                assert!(layout.airplane_tile.is_some());
                assert!(texts.iter().any(|t| t == "Network & Internet settings"));
            }
        }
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
}
