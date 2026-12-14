//! Draw-call emission, hit-region layout, and software RGBA32 renderer for
//! Display Properties (`desk.cpl`) and Personalization (Win 95 through Win 11).
//!
//! PORT-REF: desk.cpl:desknt5/desk.rc:DLG_BACKGROUND
//! PORT-REF: themeui.dll:themeui/resource.rc:DLG_THEMESPG
//! PORT-REF: themeui.dll:themeui/resource.rc:DLG_SCREENSAVER
//! PORT-REF: themeui.dll:themeui/resource.rc:DLG_APPEARANCEPG
//! PORT-REF: themeui.dll:themeui/resource.rc:DLG_SINGLEMONITOR
//! PORT-REF: themeui.dll:themeui/previewth.cpp:CThemePreview::_Paint
//! PORT-REF: themeui.dll:themeui/previewsm.cpp:CSystemMetricsPreview::_Paint

use super::state::{
    AeroBottomLink, AeroSubPage, AeroTaskLink, ColorQuality, ColorSchemeSpec,
    DisplayPersonalizationState, DisplayTab, FluentAppMode, FluentNavSection, HitRegion, HitTarget,
    ScreenSaverKind, WallpaperPattern, WallpaperPosition, WallpaperSpec, AERO_GLASS_COLORS,
    AERO_THEMES, CLASSIC_THEMES, COLOR_SCHEMES, FLUENT_ACCENT_SWATCHES, STANDARD_RESOLUTIONS,
    WALLPAPERS,
};
use super::{Rect, Rgba};

/// Horizontal text alignment for draw calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// Platform-independent 2D draw call emitted by Display Properties / Personalization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrawCall {
    FillRect {
        rect: Rect,
        color: Rgba,
    },
    VerticalGradient {
        rect: Rect,
        top: Rgba,
        bottom: Rgba,
    },
    HorizontalGradient {
        rect: Rect,
        left: Rgba,
        right: Rgba,
    },
    StrokeRect {
        rect: Rect,
        color: Rgba,
        thickness: i32,
    },
    Line {
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        color: Rgba,
    },
    Text {
        rect: Rect,
        text: String,
        color: Rgba,
        font_size: u16,
        bold: bool,
        underline: bool,
        align: TextAlign,
    },
}

pub const COLOR_WHITE: Rgba = Rgba::from_hex(0xFFFFFF);
pub const COLOR_BLACK: Rgba = Rgba::from_hex(0x000000);
pub const COLOR_CLASSIC_FACE: Rgba = Rgba::from_hex(0xD4D0C8);
pub const COLOR_XP_FACE: Rgba = Rgba::from_hex(0xECE9D8);
pub const COLOR_XP_TAB_ACCENT: Rgba = Rgba::from_hex(0xE68B2C);
pub const COLOR_BORDER_LIGHT: Rgba = Rgba::from_hex(0xFFFFFF);
pub const COLOR_BORDER_SHADOW: Rgba = Rgba::from_hex(0x808080);
pub const COLOR_BORDER_DARK: Rgba = Rgba::from_hex(0x404040);
pub const COLOR_CLASSIC_SELECTION: Rgba = Rgba::from_hex(0x0A246A);
pub const COLOR_XP_SELECTION: Rgba = Rgba::from_hex(0x316AC5);
pub const COLOR_AERO_PANE_TOP: Rgba = Rgba::from_hex(0xF1F5FB);
pub const COLOR_AERO_PANE_BOTTOM: Rgba = Rgba::from_hex(0xDDE8F6);
pub const COLOR_AERO_HEADING: Rgba = Rgba::from_hex(0x003399);
pub const COLOR_AERO_LINK: Rgba = Rgba::from_hex(0x0066CC);
pub const COLOR_AERO_BORDER: Rgba = Rgba::from_hex(0xB6C7DE);
pub const COLOR_AERO_SELECTED_BG: Rgba = Rgba::from_hex(0xDCEBFF);
pub const COLOR_AERO_SELECTED_BORDER: Rgba = Rgba::from_hex(0x7DA2CE);

/// Computes interactive hit regions matching the emitted draw calls.
pub fn compute_hit_regions(
    state: &DisplayPersonalizationState,
    width: i32,
    height: i32,
) -> Vec<HitRegion> {
    let mut calls = Vec::new();
    let mut hits = Vec::new();
    build_scene(state, width, height, &mut calls, &mut hits);
    hits
}

/// Emits the complete draw call list for the current edition and state.
pub fn emit_draw_calls(
    state: &DisplayPersonalizationState,
    width: i32,
    height: i32,
) -> Vec<DrawCall> {
    let mut calls = Vec::new();
    let mut hits = Vec::new();
    build_scene(state, width, height, &mut calls, &mut hits);
    calls
}

/// Renders the Display Properties / Personalization client area to an RGBA32 buffer.
pub fn render_display_personalization_rgba32(
    state: &DisplayPersonalizationState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 {
        return Vec::new();
    }
    let mut buf = vec![0u8; w * h * 4];
    let calls = emit_draw_calls(state, width as i32, height as i32);
    for call in calls {
        match call {
            DrawCall::FillRect { rect, color } => fill_rect(&mut buf, w, h, rect, color),
            DrawCall::VerticalGradient { rect, top, bottom } => {
                fill_vgrad(&mut buf, w, h, rect, top, bottom)
            }
            DrawCall::HorizontalGradient { rect, left, right } => {
                fill_hgrad(&mut buf, w, h, rect, left, right)
            }
            DrawCall::StrokeRect {
                rect,
                color,
                thickness,
            } => {
                let t = thickness.max(1);
                fill_rect(&mut buf, w, h, Rect::new(rect.x, rect.y, rect.w, t), color);
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    Rect::new(rect.x, rect.bottom() - t, rect.w, t),
                    color,
                );
                fill_rect(&mut buf, w, h, Rect::new(rect.x, rect.y, t, rect.h), color);
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    Rect::new(rect.right() - t, rect.y, t, rect.h),
                    color,
                );
            }
            DrawCall::Line {
                x0,
                y0,
                x1,
                y1,
                color,
            } => draw_line(&mut buf, w, h, x0, y0, x1, y1, color),
            DrawCall::Text {
                rect,
                text,
                color,
                underline,
                align,
                ..
            } => {
                draw_text_5x7(&mut buf, w, h, rect, &text, color, align);
                if underline && !text.is_empty() {
                    let line_w = ((text.chars().count() as i32) * 6).min(rect.w);
                    let uy = rect.y + ((rect.h - 7) / 2).max(0) + 8;
                    draw_line(&mut buf, w, h, rect.x, uy, rect.x + line_w, uy, color);
                }
            }
        }
    }
    buf
}

fn build_scene(
    state: &DisplayPersonalizationState,
    width: i32,
    height: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    if width <= 0 || height <= 0 {
        return;
    }
    if state.edition.is_classic_property_sheet() {
        build_classic_property_sheet(state, width, height, calls, hits);
    } else if state.edition.is_aero_personalization() {
        build_aero_personalization(state, width, height, calls, hits);
    } else {
        build_fluent_settings(state, width, height, calls, hits);
    }
}

fn push_3d_box(calls: &mut Vec<DrawCall>, rect: Rect, face: Rgba, sunken: bool) {
    calls.push(DrawCall::FillRect { rect, color: face });
    let (tl_outer, br_outer, tl_inner, br_inner) = if sunken {
        (
            COLOR_BORDER_SHADOW,
            COLOR_BORDER_LIGHT,
            COLOR_BORDER_DARK,
            face,
        )
    } else {
        (
            COLOR_BORDER_LIGHT,
            COLOR_BORDER_DARK,
            face,
            COLOR_BORDER_SHADOW,
        )
    };
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.y,
        x1: rect.right() - 1,
        y1: rect.y,
        color: tl_outer,
    });
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.y,
        x1: rect.x,
        y1: rect.bottom() - 1,
        color: tl_outer,
    });
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.bottom() - 1,
        x1: rect.right() - 1,
        y1: rect.bottom() - 1,
        color: br_outer,
    });
    calls.push(DrawCall::Line {
        x0: rect.right() - 1,
        y0: rect.y,
        x1: rect.right() - 1,
        y1: rect.bottom() - 1,
        color: br_outer,
    });
    if rect.w > 3 && rect.h > 3 {
        calls.push(DrawCall::Line {
            x0: rect.x + 1,
            y0: rect.y + 1,
            x1: rect.right() - 2,
            y1: rect.y + 1,
            color: tl_inner,
        });
        calls.push(DrawCall::Line {
            x0: rect.x + 1,
            y0: rect.y + 1,
            x1: rect.x + 1,
            y1: rect.bottom() - 2,
            color: tl_inner,
        });
        calls.push(DrawCall::Line {
            x0: rect.x + 1,
            y0: rect.bottom() - 2,
            x1: rect.right() - 2,
            y1: rect.bottom() - 2,
            color: br_inner,
        });
        calls.push(DrawCall::Line {
            x0: rect.right() - 2,
            y0: rect.y + 1,
            x1: rect.right() - 2,
            y1: rect.bottom() - 2,
            color: br_inner,
        });
    }
}

fn push_classic_button(
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
    rect: Rect,
    label: &str,
    face: Rgba,
    enabled: bool,
    is_xp: bool,
    target: HitTarget,
) {
    if is_xp {
        calls.push(DrawCall::VerticalGradient {
            rect,
            top: COLOR_WHITE,
            bottom: face,
        });
        calls.push(DrawCall::StrokeRect {
            rect,
            color: if enabled {
                Rgba::from_hex(0x003C74)
            } else {
                Rgba::from_hex(0xB8B5A8)
            },
            thickness: 1,
        });
    } else {
        push_3d_box(calls, rect, face, false);
    }
    calls.push(DrawCall::Text {
        rect,
        text: label.to_string(),
        color: if enabled {
            COLOR_BLACK
        } else {
            COLOR_BORDER_SHADOW
        },
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Center,
    });
    if enabled {
        hits.push(HitRegion { rect, target });
    }
}

fn push_groupbox(calls: &mut Vec<DrawCall>, rect: Rect, title: &str, face: Rgba, is_xp: bool) {
    let border_color = if is_xp {
        Rgba::from_hex(0xD0D0BF)
    } else {
        COLOR_BORDER_SHADOW
    };
    let box_rect = Rect::new(rect.x, rect.y + 5, rect.w, (rect.h - 5).max(1));
    calls.push(DrawCall::StrokeRect {
        rect: box_rect,
        color: border_color,
        thickness: 1,
    });
    let label_w = ((title.len() as i32) * 6 + 8).min(rect.w - 12).max(16);
    let label_rect = Rect::new(rect.x + 8, rect.y, label_w, 12);
    calls.push(DrawCall::FillRect {
        rect: label_rect,
        color: face,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(label_rect.x + 3, label_rect.y, label_rect.w - 6, 12),
        text: title.to_string(),
        color: if is_xp {
            Rgba::from_hex(0x0046D5)
        } else {
            COLOR_BLACK
        },
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
}

/// Renders the live wallpaper pattern inside `screen_rect` honoring Center/Tile/Stretch.
fn emit_wallpaper_preview(
    calls: &mut Vec<DrawCall>,
    screen_rect: Rect,
    wallpaper: &WallpaperSpec,
    position: WallpaperPosition,
    desktop_bg: Rgba,
) {
    calls.push(DrawCall::FillRect {
        rect: screen_rect,
        color: desktop_bg,
    });
    if wallpaper.id == "none" {
        return;
    }

    match position {
        WallpaperPosition::Stretch => {
            emit_wallpaper_tile(calls, screen_rect, wallpaper);
        }
        WallpaperPosition::Center => {
            let cw = (screen_rect.w * 2 / 3).max(20);
            let ch = (screen_rect.h * 2 / 3).max(16);
            let cx = screen_rect.x + (screen_rect.w - cw) / 2;
            let cy = screen_rect.y + (screen_rect.h - ch) / 2;
            let inner = Rect::new(cx, cy, cw, ch);
            emit_wallpaper_tile(calls, inner, wallpaper);
            calls.push(DrawCall::StrokeRect {
                rect: inner,
                color: Rgba::from_hex(0x202020),
                thickness: 1,
            });
        }
        WallpaperPosition::Tile => {
            let cols = 3;
            let rows = 2;
            let tw = (screen_rect.w / cols).max(8);
            let th = (screen_rect.h / rows).max(8);
            for r in 0..rows {
                for c in 0..cols {
                    let tile = Rect::new(screen_rect.x + c * tw, screen_rect.y + r * th, tw, th);
                    emit_wallpaper_tile(calls, tile, wallpaper);
                }
            }
        }
    }
}

fn emit_wallpaper_tile(calls: &mut Vec<DrawCall>, rect: Rect, wp: &WallpaperSpec) {
    match wp.pattern {
        WallpaperPattern::Solid => {
            calls.push(DrawCall::VerticalGradient {
                rect,
                top: wp.primary,
                bottom: wp.secondary,
            });
        }
        WallpaperPattern::Clouds => {
            calls.push(DrawCall::VerticalGradient {
                rect,
                top: wp.primary,
                bottom: wp.secondary,
            });
            let c1 = Rect::new(
                rect.x + rect.w / 6,
                rect.y + rect.h / 4,
                (rect.w / 3).max(6),
                (rect.h / 5).max(4),
            );
            let c2 = Rect::new(
                rect.x + rect.w / 2,
                rect.y + rect.h / 2,
                (rect.w / 3).max(6),
                (rect.h / 5).max(4),
            );
            calls.push(DrawCall::FillRect {
                rect: c1,
                color: wp.accent,
            });
            calls.push(DrawCall::FillRect {
                rect: c2,
                color: wp.accent,
            });
        }
        WallpaperPattern::BlissHills => {
            let sky_h = (rect.h * 55 / 100).max(4);
            calls.push(DrawCall::VerticalGradient {
                rect: Rect::new(rect.x, rect.y, rect.w, sky_h),
                top: wp.primary,
                bottom: wp.accent,
            });
            calls.push(DrawCall::VerticalGradient {
                rect: Rect::new(rect.x, rect.y + sky_h, rect.w, (rect.h - sky_h).max(1)),
                top: wp.secondary.lerp(COLOR_WHITE, 40),
                bottom: wp.secondary,
            });
        }
        WallpaperPattern::AeroBloom => {
            calls.push(DrawCall::VerticalGradient {
                rect,
                top: wp.primary,
                bottom: wp.secondary,
            });
            let glow = Rect::new(
                rect.x + rect.w / 4,
                rect.y + rect.h / 4,
                (rect.w / 2).max(6),
                (rect.h / 2).max(6),
            );
            calls.push(DrawCall::HorizontalGradient {
                rect: glow,
                left: wp.secondary,
                right: wp.accent,
            });
        }
        WallpaperPattern::FluentHero => {
            calls.push(DrawCall::VerticalGradient {
                rect,
                top: wp.primary,
                bottom: wp.secondary,
            });
            let beam = Rect::new(
                rect.x + rect.w * 2 / 5,
                rect.y + rect.h / 5,
                (rect.w / 3).max(6),
                (rect.h * 3 / 5).max(6),
            );
            calls.push(DrawCall::HorizontalGradient {
                rect: beam,
                left: wp.secondary,
                right: wp.accent,
            });
        }
        WallpaperPattern::Win11Bloom => {
            calls.push(DrawCall::VerticalGradient {
                rect,
                top: wp.primary,
                bottom: wp.secondary,
            });
            let petal1 = Rect::new(
                rect.x + rect.w / 4,
                rect.y + rect.h / 4,
                (rect.w / 2).max(8),
                (rect.h / 2).max(8),
            );
            let petal2 = Rect::new(
                rect.x + rect.w / 3,
                rect.y + rect.h / 3,
                (rect.w / 3).max(6),
                (rect.h / 3).max(6),
            );
            calls.push(DrawCall::VerticalGradient {
                rect: petal1,
                top: wp.accent,
                bottom: wp.secondary,
            });
            calls.push(DrawCall::FillRect {
                rect: petal2,
                color: wp.primary.lerp(wp.accent, 140),
            });
        }
        WallpaperPattern::GeometricTiles | WallpaperPattern::SunsetHorizon => {
            let top_h = (rect.h / 2).max(2);
            calls.push(DrawCall::VerticalGradient {
                rect: Rect::new(rect.x, rect.y, rect.w, top_h),
                top: wp.primary,
                bottom: wp.secondary,
            });
            calls.push(DrawCall::VerticalGradient {
                rect: Rect::new(rect.x, rect.y + top_h, rect.w, (rect.h - top_h).max(1)),
                top: wp.accent,
                bottom: wp.primary,
            });
        }
    }
}

/// Renders mini Inactive + Active windows in the selected color scheme inside `area`.
///
/// PORT-REF: themeui.dll:themeui/previewsm.cpp:CSystemMetricsPreview::_Paint
fn emit_mini_windows_preview(calls: &mut Vec<DrawCall>, area: Rect, scheme: &ColorSchemeSpec) {
    if area.w < 40 || area.h < 30 {
        return;
    }
    // Inactive window (back left)
    let inact = Rect::new(
        area.x + 8,
        area.y + 6,
        (area.w * 62 / 100).max(36),
        (area.h * 58 / 100).max(24),
    );
    push_3d_box(calls, inact, scheme.button_face, false);
    let inact_cap = Rect::new(inact.x + 2, inact.y + 2, (inact.w - 4).max(1), 10);
    calls.push(DrawCall::HorizontalGradient {
        rect: inact_cap,
        left: scheme.inactive_caption_left,
        right: scheme.inactive_caption_right,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(
            inact_cap.x + 3,
            inact_cap.y,
            (inact_cap.w - 6).max(1),
            10,
        ),
        text: "Inactive Window".to_string(),
        color: scheme.inactive_caption_text,
        font_size: 9,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    // Active window (front center-right)
    let act = Rect::new(
        area.x + area.w / 6,
        area.y + 20,
        (area.w * 68 / 100).max(40),
        (area.h - 28).max(26),
    );
    push_3d_box(calls, act, scheme.button_face, false);
    let act_cap = Rect::new(act.x + 2, act.y + 2, (act.w - 4).max(1), 11);
    calls.push(DrawCall::HorizontalGradient {
        rect: act_cap,
        left: scheme.active_caption_left,
        right: scheme.active_caption_right,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(act_cap.x + 3, act_cap.y, (act_cap.w - 14).max(1), 11),
        text: "Active Window".to_string(),
        color: scheme.active_caption_text,
        font_size: 9,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });
    // Close button on mini active window
    let close_btn = Rect::new(act_cap.right() - 10, act_cap.y + 1, 9, 9);
    push_3d_box(calls, close_btn, scheme.button_face, false);
    calls.push(DrawCall::Text {
        rect: close_btn,
        text: "X".to_string(),
        color: COLOR_BLACK,
        font_size: 8,
        bold: true,
        underline: false,
        align: TextAlign::Center,
    });

    // Client area
    let client = Rect::new(
        act.x + 3,
        act_cap.bottom() + 2,
        (act.w - 6).max(1),
        (act.bottom() - act_cap.bottom() - 5).max(1),
    );
    calls.push(DrawCall::FillRect {
        rect: client,
        color: scheme.window_bg,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(client.x + 4, client.y + 3, (client.w - 8).max(1), 10),
        text: "Window Text".to_string(),
        color: scheme.window_text,
        font_size: 9,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    // Mini OK button inside active window
    if client.w > 40 && client.h > 24 {
        let mini_ok = Rect::new(client.right() - 34, client.bottom() - 15, 30, 12);
        push_3d_box(calls, mini_ok, scheme.button_face, false);
        calls.push(DrawCall::Text {
            rect: mini_ok,
            text: "OK".to_string(),
            color: COLOR_BLACK,
            font_size: 8,
            bold: false,
            underline: false,
            align: TextAlign::Center,
        });
    }
}

/// Renders the CRT / LCD Monitor bezel and returns the inner screen Rect.
///
/// PORT-REF: themeui.dll:themeui/resource.rc:IDB_MONITOR
fn emit_monitor_bezel(calls: &mut Vec<DrawCall>, center_x: i32, top_y: i32, is_xp: bool) -> Rect {
    let bezel_w = 172;
    let bezel_h = 114;
    let bx = center_x - bezel_w / 2;
    let bezel = Rect::new(bx, top_y, bezel_w, bezel_h);
    let casing = if is_xp {
        Rgba::from_hex(0xD8D6CE)
    } else {
        Rgba::from_hex(0xC8C4B8)
    };
    push_3d_box(calls, bezel, casing, false);

    let screen = Rect::new(bx + 12, top_y + 10, bezel_w - 24, bezel_h - 24);
    calls.push(DrawCall::StrokeRect {
        rect: Rect::new(screen.x - 1, screen.y - 1, screen.w + 2, screen.h + 2),
        color: COLOR_BORDER_DARK,
        thickness: 1,
    });

    // Power LED
    calls.push(DrawCall::FillRect {
        rect: Rect::new(bezel.right() - 18, bezel.bottom() - 9, 6, 4),
        color: Rgba::from_hex(0x28C840),
    });

    // Stand neck and base
    let neck = Rect::new(center_x - 18, bezel.bottom(), 36, 9);
    push_3d_box(calls, neck, casing.lerp(COLOR_BORDER_SHADOW, 60), false);
    let base = Rect::new(center_x - 42, neck.bottom(), 84, 8);
    push_3d_box(calls, base, casing, false);

    screen
}

fn emit_screensaver_preview(calls: &mut Vec<DrawCall>, screen: Rect, kind: ScreenSaverKind) {
    match kind {
        ScreenSaverKind::None => {}
        ScreenSaverKind::Blank => {
            calls.push(DrawCall::FillRect {
                rect: screen,
                color: COLOR_BLACK,
            });
        }
        ScreenSaverKind::Starfield => {
            calls.push(DrawCall::FillRect {
                rect: screen,
                color: COLOR_BLACK,
            });
            let stars = [
                (14, 12),
                (40, 26),
                (72, 18),
                (110, 14),
                (128, 38),
                (24, 52),
                (64, 62),
                (96, 54),
                (132, 70),
                (48, 76),
                (86, 36),
                (18, 72),
            ];
            for (dx, dy) in stars {
                if dx < screen.w - 3 && dy < screen.h - 3 {
                    calls.push(DrawCall::FillRect {
                        rect: Rect::new(screen.x + dx, screen.y + dy, 2, 2),
                        color: COLOR_WHITE,
                    });
                }
            }
        }
        ScreenSaverKind::Mystify => {
            calls.push(DrawCall::FillRect {
                rect: screen,
                color: COLOR_BLACK,
            });
            let c1 = Rgba::from_hex(0x00E5FF);
            let c2 = Rgba::from_hex(0xFF40C0);
            calls.push(DrawCall::Line {
                x0: screen.x + 12,
                y0: screen.y + 14,
                x1: screen.right() - 18,
                y1: screen.y + 24,
                color: c1,
            });
            calls.push(DrawCall::Line {
                x0: screen.right() - 18,
                y0: screen.y + 24,
                x1: screen.right() - 28,
                y1: screen.bottom() - 14,
                color: c1,
            });
            calls.push(DrawCall::Line {
                x0: screen.x + 20,
                y0: screen.bottom() - 16,
                x1: screen.right() - 12,
                y1: screen.y + 18,
                color: c2,
            });
        }
        ScreenSaverKind::Marquee => {
            calls.push(DrawCall::FillRect {
                rect: screen,
                color: Rgba::from_hex(0x000040),
            });
            calls.push(DrawCall::Text {
                rect: screen,
                text: "vibeOS Display".to_string(),
                color: Rgba::from_hex(0xFFFF00),
                font_size: 11,
                bold: true,
                underline: false,
                align: TextAlign::Center,
            });
        }
        ScreenSaverKind::ThreeDPipes => {
            calls.push(DrawCall::FillRect {
                rect: screen,
                color: COLOR_BLACK,
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(screen.x + 22, screen.y + 18, 70, 8),
                color: Rgba::from_hex(0x28B860),
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(screen.x + 84, screen.y + 18, 8, 46),
                color: Rgba::from_hex(0x28B860),
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(screen.x + 42, screen.y + 44, 72, 8),
                color: Rgba::from_hex(0xD85038),
            });
        }
        ScreenSaverKind::WindowsXpLogo => {
            calls.push(DrawCall::FillRect {
                rect: screen,
                color: COLOR_BLACK,
            });
            let cx = screen.x + screen.w / 2 - 14;
            let cy = screen.y + screen.h / 2 - 14;
            calls.push(DrawCall::FillRect {
                rect: Rect::new(cx, cy, 12, 12),
                color: Rgba::from_hex(0xF25022),
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(cx + 14, cy, 12, 12),
                color: Rgba::from_hex(0x7FBA00),
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(cx, cy + 14, 12, 12),
                color: Rgba::from_hex(0x00A4EF),
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(cx + 14, cy + 14, 12, 12),
                color: Rgba::from_hex(0xFFB900),
            });
        }
    }
}

/// Renders Win 95 / 98 / ME / NT4 / 2000 / XP `desk.cpl` 5-tab property sheet.
fn build_classic_property_sheet(
    state: &DisplayPersonalizationState,
    width: i32,
    height: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let is_xp = state.edition.is_xp();
    let face = if is_xp {
        COLOR_XP_FACE
    } else {
        COLOR_CLASSIC_FACE
    };
    let sel_bg = if is_xp {
        COLOR_XP_SELECTION
    } else {
        COLOR_CLASSIC_SELECTION
    };

    calls.push(DrawCall::FillRect {
        rect: Rect::new(0, 0, width, height),
        color: face,
    });

    let pad = 8;
    let footer_h = 34;
    let tab_h = 22;
    let tab_top = pad;
    let panel_rect = Rect::new(
        pad,
        tab_top + tab_h,
        (width - pad * 2).max(100),
        (height - tab_top - tab_h - footer_h - pad).max(100),
    );

    // Tab strip (SysTabControl32)
    let mut tx = pad + 2;
    for tab in DisplayTab::ALL {
        let label = tab.label();
        let tw = ((label.len() as i32) * 6 + 16).max(52);
        let active = state.active_tab == tab;
        let ty = if active { tab_top } else { tab_top + 2 };
        let th = if active { tab_h + 1 } else { tab_h - 2 };
        let tab_rect = Rect::new(tx, ty, tw, th);

        if is_xp && active {
            calls.push(DrawCall::FillRect {
                rect: tab_rect,
                color: Rgba::from_hex(0xFCFCFE),
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(tab_rect.x, tab_rect.y, tab_rect.w, 3),
                color: COLOR_XP_TAB_ACCENT,
            });
            calls.push(DrawCall::StrokeRect {
                rect: tab_rect,
                color: Rgba::from_hex(0x919B9C),
                thickness: 1,
            });
        } else {
            push_3d_box(calls, tab_rect, face, false);
        }

        calls.push(DrawCall::Text {
            rect: Rect::new(tab_rect.x + 2, tab_rect.y + 3, tab_rect.w - 4, th - 4),
            text: label.to_string(),
            color: COLOR_BLACK,
            font_size: 11,
            bold: active,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: tab_rect,
            target: HitTarget::Tab(tab),
        });
        tx += tw + 2;
    }

    // Main tab page panel
    let page_bg = if is_xp {
        Rgba::from_hex(0xFCFCFE)
    } else {
        face
    };
    if is_xp {
        calls.push(DrawCall::FillRect {
            rect: panel_rect,
            color: page_bg,
        });
        calls.push(DrawCall::StrokeRect {
            rect: panel_rect,
            color: Rgba::from_hex(0x919B9C),
            thickness: 1,
        });
    } else {
        push_3d_box(calls, panel_rect, face, false);
    }

    let inner = Rect::new(
        panel_rect.x + 10,
        panel_rect.y + 10,
        (panel_rect.w - 20).max(40),
        (panel_rect.h - 20).max(40),
    );

    match state.active_tab {
        DisplayTab::Themes => build_tab_themes(state, inner, page_bg, sel_bg, is_xp, calls, hits),
        DisplayTab::Desktop => build_tab_desktop(state, inner, page_bg, sel_bg, is_xp, calls, hits),
        DisplayTab::ScreenSaver => {
            build_tab_screensaver(state, inner, page_bg, sel_bg, is_xp, calls, hits)
        }
        DisplayTab::Appearance => {
            build_tab_appearance(state, inner, page_bg, sel_bg, is_xp, calls, hits)
        }
        DisplayTab::Settings => {
            build_tab_settings(state, inner, page_bg, sel_bg, is_xp, calls, hits)
        }
    }

    // Bottom property sheet buttons: OK | Cancel | Apply
    let btn_w = 72;
    let btn_h = 23;
    let btn_y = height - footer_h + 4;
    let apply_rect = Rect::new(width - pad - btn_w, btn_y, btn_w, btn_h);
    let cancel_rect = Rect::new(apply_rect.x - 6 - btn_w, btn_y, btn_w, btn_h);
    let ok_rect = Rect::new(cancel_rect.x - 6 - btn_w, btn_y, btn_w, btn_h);

    push_classic_button(
        calls,
        hits,
        ok_rect,
        "OK",
        face,
        true,
        is_xp,
        HitTarget::ButtonOk,
    );
    push_classic_button(
        calls,
        hits,
        cancel_rect,
        "Cancel",
        face,
        true,
        is_xp,
        HitTarget::ButtonCancel,
    );
    push_classic_button(
        calls,
        hits,
        apply_rect,
        "Apply",
        face,
        state.dirty,
        is_xp,
        HitTarget::ButtonApply,
    );
}

fn build_tab_themes(
    state: &DisplayPersonalizationState,
    inner: Rect,
    face: Rgba,
    sel_bg: Rgba,
    is_xp: bool,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let screen = emit_monitor_bezel(calls, inner.x + inner.w / 2, inner.y, is_xp);
    let wp = state.current_wallpaper();
    let scheme = state.current_color_scheme();
    emit_wallpaper_preview(calls, screen, wp, state.draft.wallpaper_position, scheme.desktop_bg);
    emit_mini_windows_preview(calls, screen, scheme);

    let y0 = inner.y + 138;
    calls.push(DrawCall::Text {
        rect: Rect::new(inner.x, y0, inner.w, 12),
        text: "Theme:".to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    let list_rect = Rect::new(inner.x, y0 + 16, inner.w, (inner.bottom() - y0 - 20).max(56));
    push_3d_box(calls, list_rect, COLOR_WHITE, true);
    for (idx, preset) in CLASSIC_THEMES.iter().enumerate() {
        let row = Rect::new(
            list_rect.x + 2,
            list_rect.y + 2 + (idx as i32) * 18,
            list_rect.w - 4,
            17,
        );
        if row.bottom() > list_rect.bottom() - 2 {
            break;
        }
        let selected = state.draft.theme_index == idx;
        if selected {
            calls.push(DrawCall::FillRect {
                rect: row,
                color: sel_bg,
            });
        }
        calls.push(DrawCall::Text {
            rect: Rect::new(row.x + 6, row.y + 2, row.w - 12, 13),
            text: preset.name.to_string(),
            color: if selected { COLOR_WHITE } else { COLOR_BLACK },
            font_size: 11,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: row,
            target: HitTarget::ThemePreset(idx),
        });
    }
    let _ = face;
}

fn build_tab_desktop(
    state: &DisplayPersonalizationState,
    inner: Rect,
    face: Rgba,
    sel_bg: Rgba,
    is_xp: bool,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let screen = emit_monitor_bezel(calls, inner.x + inner.w / 2, inner.y, is_xp);
    let wp = state.current_wallpaper();
    let scheme = state.current_color_scheme();
    emit_wallpaper_preview(calls, screen, wp, state.draft.wallpaper_position, scheme.desktop_bg);

    let y0 = inner.y + 138;
    let right_col_w = 108;
    let list_w = (inner.w - right_col_w - 10).max(80);
    let list_h = (inner.bottom() - y0 - 16).max(60);

    calls.push(DrawCall::Text {
        rect: Rect::new(inner.x, y0, list_w, 12),
        text: "Background:".to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    let list_rect = Rect::new(inner.x, y0 + 14, list_w, list_h);
    push_3d_box(calls, list_rect, COLOR_WHITE, true);

    for (idx, item) in WALLPAPERS.iter().enumerate() {
        let row = Rect::new(
            list_rect.x + 2,
            list_rect.y + 2 + (idx as i32) * 16,
            list_rect.w - 4,
            15,
        );
        if row.bottom() > list_rect.bottom() - 2 {
            break;
        }
        let selected = state.draft.wallpaper_index == idx;
        if selected {
            calls.push(DrawCall::FillRect {
                rect: row,
                color: sel_bg,
            });
        }
        calls.push(DrawCall::Text {
            rect: Rect::new(row.x + 5, row.y + 1, row.w - 10, 13),
            text: item.name.to_string(),
            color: if selected { COLOR_WHITE } else { COLOR_BLACK },
            font_size: 11,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: row,
            target: HitTarget::WallpaperItem(idx),
        });
    }

    // Right column: Position (Center / Tile / Stretch)
    let rx = inner.x + list_w + 10;
    calls.push(DrawCall::Text {
        rect: Rect::new(rx, y0, right_col_w, 12),
        text: "Position:".to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    for (i, pos) in WallpaperPosition::ALL.iter().enumerate() {
        let btn_rect = Rect::new(rx, y0 + 16 + (i as i32) * 24, right_col_w, 20);
        let active = state.draft.wallpaper_position == *pos;
        push_3d_box(
            calls,
            btn_rect,
            if active { sel_bg } else { face },
            active,
        );
        calls.push(DrawCall::Text {
            rect: btn_rect,
            text: pos.label().to_string(),
            color: if active { COLOR_WHITE } else { COLOR_BLACK },
            font_size: 11,
            bold: active,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: btn_rect,
            target: HitTarget::WallpaperPos(*pos),
        });
    }
}

fn build_tab_screensaver(
    state: &DisplayPersonalizationState,
    inner: Rect,
    face: Rgba,
    sel_bg: Rgba,
    is_xp: bool,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let screen = emit_monitor_bezel(calls, inner.x + inner.w / 2, inner.y, is_xp);
    let wp = state.current_wallpaper();
    let scheme = state.current_color_scheme();
    emit_wallpaper_preview(calls, screen, wp, state.draft.wallpaper_position, scheme.desktop_bg);
    emit_screensaver_preview(calls, screen, state.draft.screen_saver);

    let grp = Rect::new(inner.x, inner.y + 136, inner.w, 118);
    push_groupbox(calls, grp, "Screen saver", face, is_xp);

    // Screen saver selector list (compact horizontal chips / rows)
    let list_w = (grp.w - 92).max(80);
    let list_rect = Rect::new(grp.x + 8, grp.y + 16, list_w, 66);
    push_3d_box(calls, list_rect, COLOR_WHITE, true);
    for (idx, kind) in ScreenSaverKind::ALL.iter().enumerate() {
        let row = Rect::new(
            list_rect.x + 2,
            list_rect.y + 2 + (idx as i32) * 14,
            list_rect.w - 4,
            13,
        );
        if row.bottom() > list_rect.bottom() - 2 {
            break;
        }
        let selected = state.draft.screen_saver == *kind;
        if selected {
            calls.push(DrawCall::FillRect {
                rect: row,
                color: sel_bg,
            });
        }
        calls.push(DrawCall::Text {
            rect: Rect::new(row.x + 4, row.y, row.w - 8, 12),
            text: kind.label().to_string(),
            color: if selected { COLOR_WHITE } else { COLOR_BLACK },
            font_size: 10,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: row,
            target: HitTarget::ScreenSaverItem(idx),
        });
    }

    let preview_btn = Rect::new(list_rect.right() + 8, grp.y + 18, 70, 22);
    push_classic_button(
        calls,
        hits,
        preview_btn,
        "Preview",
        face,
        true,
        is_xp,
        HitTarget::ScreenSaverPreview,
    );
    let power_btn = Rect::new(list_rect.right() + 8, grp.y + 46, 70, 22);
    push_classic_button(
        calls,
        hits,
        power_btn,
        "Power...",
        face,
        true,
        is_xp,
        HitTarget::ScreenSaverPower,
    );

    // Wait minutes stepper + password checkbox
    let wy = grp.y + 90;
    calls.push(DrawCall::Text {
        rect: Rect::new(grp.x + 8, wy + 2, 34, 14),
        text: "Wait:".to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    let dec_btn = Rect::new(grp.x + 44, wy, 16, 18);
    push_classic_button(
        calls,
        hits,
        dec_btn,
        "-",
        face,
        true,
        is_xp,
        HitTarget::ScreenSaverWaitDec,
    );
    let val_box = Rect::new(dec_btn.right() + 2, wy, 28, 18);
    push_3d_box(calls, val_box, COLOR_WHITE, true);
    calls.push(DrawCall::Text {
        rect: val_box,
        text: state.draft.screen_saver_wait_minutes.to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Center,
    });
    let inc_btn = Rect::new(val_box.right() + 2, wy, 16, 18);
    push_classic_button(
        calls,
        hits,
        inc_btn,
        "+",
        face,
        true,
        is_xp,
        HitTarget::ScreenSaverWaitInc,
    );
    calls.push(DrawCall::Text {
        rect: Rect::new(inc_btn.right() + 6, wy + 2, 48, 14),
        text: "minutes".to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    let chk_rect = Rect::new(inc_btn.right() + 58, wy + 2, 14, 14);
    push_3d_box(calls, chk_rect, COLOR_WHITE, true);
    if state.draft.password_protect {
        calls.push(DrawCall::Text {
            rect: chk_rect,
            text: "X".to_string(),
            color: COLOR_BLACK,
            font_size: 10,
            bold: true,
            underline: false,
            align: TextAlign::Center,
        });
    }
    let chk_label = Rect::new(
        chk_rect.right() + 4,
        wy + 2,
        (grp.right() - chk_rect.right() - 8).max(20),
        14,
    );
    calls.push(DrawCall::Text {
        rect: chk_label,
        text: "Password protect".to_string(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    hits.push(HitRegion {
        rect: Rect::new(chk_rect.x, wy, chk_rect.w + chk_label.w + 4, 18),
        target: HitTarget::ScreenSaverPasswordToggle,
    });
}

fn build_tab_appearance(
    state: &DisplayPersonalizationState,
    inner: Rect,
    face: Rgba,
    sel_bg: Rgba,
    is_xp: bool,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let screen = emit_monitor_bezel(calls, inner.x + inner.w / 2, inner.y, is_xp);
    let wp = state.current_wallpaper();
    let scheme = state.current_color_scheme();
    emit_wallpaper_preview(calls, screen, wp, state.draft.wallpaper_position, scheme.desktop_bg);
    emit_mini_windows_preview(calls, screen, scheme);

    let y0 = inner.y + 138;
    calls.push(DrawCall::Text {
        rect: Rect::new(inner.x, y0, inner.w, 12),
        text: "Color scheme:".to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    let right_btn_w = 82;
    let list_w = (inner.w - right_btn_w - 10).max(80);
    let list_h = (inner.bottom() - y0 - 16).max(56);
    let list_rect = Rect::new(inner.x, y0 + 14, list_w, list_h);
    push_3d_box(calls, list_rect, COLOR_WHITE, true);

    for (idx, item) in COLOR_SCHEMES.iter().enumerate() {
        let row = Rect::new(
            list_rect.x + 2,
            list_rect.y + 2 + (idx as i32) * 16,
            list_rect.w - 4,
            15,
        );
        if row.bottom() > list_rect.bottom() - 2 {
            break;
        }
        let selected = state.draft.color_scheme_index == idx;
        if selected {
            calls.push(DrawCall::FillRect {
                rect: row,
                color: sel_bg,
            });
        }
        calls.push(DrawCall::Text {
            rect: Rect::new(row.x + 5, row.y + 1, row.w - 10, 13),
            text: item.name.to_string(),
            color: if selected { COLOR_WHITE } else { COLOR_BLACK },
            font_size: 11,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: row,
            target: HitTarget::ColorSchemeItem(idx),
        });
    }

    let rx = inner.x + list_w + 10;
    push_classic_button(
        calls,
        hits,
        Rect::new(rx, y0 + 16, right_btn_w, 22),
        "Effects...",
        face,
        true,
        is_xp,
        HitTarget::AppearanceEffects,
    );
    push_classic_button(
        calls,
        hits,
        Rect::new(rx, y0 + 44, right_btn_w, 22),
        "Advanced",
        face,
        true,
        is_xp,
        HitTarget::AppearanceAdvanced,
    );
}

/// Renders the `Settings` tab (`DLG_SINGLEMONITOR`): live monitor box (`1`),
/// Screen resolution trackbar (`640x480`..`1920x1080`), and Color quality dropdown.
fn build_tab_settings(
    state: &DisplayPersonalizationState,
    inner: Rect,
    face: Rgba,
    sel_bg: Rgba,
    is_xp: bool,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    // Live monitor arrangement box (IDC_DISPLAYDESK)
    let desk_rect = Rect::new(inner.x, inner.y, inner.w, 108);
    push_3d_box(calls, desk_rect, Rgba::from_hex(0xFFFFFF), true);

    let res = state.current_resolution();
    let mon_w = if res.width >= 1440 { 96 } else { 78 };
    let mon_h = 62;
    let mon_rect = Rect::new(
        desk_rect.x + (desk_rect.w - mon_w) / 2,
        desk_rect.y + (desk_rect.h - mon_h) / 2,
        mon_w,
        mon_h,
    );
    calls.push(DrawCall::FillRect {
        rect: mon_rect,
        color: Rgba::from_hex(0x008080),
    });
    calls.push(DrawCall::StrokeRect {
        rect: mon_rect,
        color: COLOR_BLACK,
        thickness: 2,
    });
    calls.push(DrawCall::Text {
        rect: mon_rect,
        text: state.selected_monitor.to_string(),
        color: COLOR_WHITE,
        font_size: 20,
        bold: true,
        underline: false,
        align: TextAlign::Center,
    });

    // Display adapter label
    let adapter_y = desk_rect.bottom() + 6;
    calls.push(DrawCall::Text {
        rect: Rect::new(inner.x, adapter_y, inner.w, 12),
        text: "Display: Plug and Play Monitor on vibeOS Display Adapter".to_string(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    // Two side-by-side groupboxes: Screen resolution | Color quality
    let grp_y = adapter_y + 18;
    let grp_h = 84;
    let gap = 8;
    let left_w = (inner.w - gap) / 2;
    let right_w = inner.w - gap - left_w;

    let res_grp = Rect::new(inner.x, grp_y, left_w, grp_h);
    push_groupbox(calls, res_grp, "Screen resolution", face, is_xp);

    calls.push(DrawCall::Text {
        rect: Rect::new(res_grp.x + 8, res_grp.y + 22, 28, 12),
        text: "Less".to_string(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(res_grp.right() - 36, res_grp.y + 22, 28, 12),
        text: "More".to_string(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Right,
    });

    // Trackbar groove and 7 clickable ticks (640x480 .. 1920x1080)
    let track_x = res_grp.x + 38;
    let track_w = (res_grp.w - 76).max(42);
    let track_y = res_grp.y + 26;
    push_3d_box(
        calls,
        Rect::new(track_x, track_y, track_w, 4),
        COLOR_WHITE,
        true,
    );

    let count = STANDARD_RESOLUTIONS.len();
    let step = (track_w - 8).max(6) / (count as i32 - 1).max(1);
    for idx in 0..count {
        let tx = track_x + 4 + (idx as i32) * step;
        calls.push(DrawCall::Line {
            x0: tx,
            y0: track_y + 7,
            x1: tx,
            y1: track_y + 12,
            color: COLOR_BORDER_SHADOW,
        });
        let hit_w = step.max(10);
        hits.push(HitRegion {
            rect: Rect::new(tx - hit_w / 2, track_y - 8, hit_w, 26),
            target: HitTarget::ResolutionTick(idx),
        });
    }

    // Slider thumb at current resolution_index
    let thumb_x = track_x + 4 + (state.draft.resolution_index as i32) * step - 4;
    let thumb_rect = Rect::new(thumb_x, track_y - 5, 9, 14);
    push_3d_box(calls, thumb_rect, face, false);

    // Live pixel readout ("1024 by 768 pixels")
    calls.push(DrawCall::Text {
        rect: Rect::new(res_grp.x + 6, res_grp.y + 52, res_grp.w - 12, 16),
        text: res.format_pixels(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Center,
    });

    // Right groupbox: Color quality
    let col_grp = Rect::new(res_grp.right() + gap, grp_y, right_w, grp_h);
    push_groupbox(calls, col_grp, "Color quality", face, is_xp);

    let combo_rect = Rect::new(col_grp.x + 8, col_grp.y + 20, col_grp.w - 16, 20);
    push_3d_box(calls, combo_rect, COLOR_WHITE, true);
    calls.push(DrawCall::Text {
        rect: Rect::new(combo_rect.x + 5, combo_rect.y + 3, combo_rect.w - 22, 14),
        text: state.draft.color_quality.label().to_string(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    let drop_btn = Rect::new(combo_rect.right() - 16, combo_rect.y + 1, 15, 18);
    push_3d_box(calls, drop_btn, face, false);
    calls.push(DrawCall::Text {
        rect: drop_btn,
        text: "v".to_string(),
        color: COLOR_BLACK,
        font_size: 9,
        bold: true,
        underline: false,
        align: TextAlign::Center,
    });
    hits.push(HitRegion {
        rect: combo_rect,
        target: HitTarget::ColorQualityToggle,
    });

    // Color sample gradient bar (IDC_COLORSAMPLE)
    let sample_bar = Rect::new(col_grp.x + 8, col_grp.y + 48, col_grp.w - 16, 14);
    let seg_w = (sample_bar.w / 3).max(1);
    calls.push(DrawCall::HorizontalGradient {
        rect: Rect::new(sample_bar.x, sample_bar.y, seg_w, sample_bar.h),
        left: Rgba::from_hex(0xFF0000),
        right: Rgba::from_hex(0x00FF00),
    });
    calls.push(DrawCall::HorizontalGradient {
        rect: Rect::new(sample_bar.x + seg_w, sample_bar.y, seg_w, sample_bar.h),
        left: Rgba::from_hex(0x00FF00),
        right: Rgba::from_hex(0x0000FF),
    });
    calls.push(DrawCall::HorizontalGradient {
        rect: Rect::new(
            sample_bar.x + seg_w * 2,
            sample_bar.y,
            (sample_bar.w - seg_w * 2).max(1),
            sample_bar.h,
        ),
        left: Rgba::from_hex(0x0000FF),
        right: Rgba::from_hex(0xFF00FF),
    });
    calls.push(DrawCall::StrokeRect {
        rect: sample_bar,
        color: COLOR_BORDER_SHADOW,
        thickness: 1,
    });

    // Bottom buttons inside Settings tab: Troubleshoot... | Advanced
    let b_y = (col_grp.bottom() + 8).min(inner.bottom() - 22);
    let adv_rect = Rect::new(inner.right() - 78, b_y, 78, 22);
    let trb_rect = Rect::new(adv_rect.x - 98, b_y, 92, 22);
    push_classic_button(
        calls,
        hits,
        trb_rect,
        "Troubleshoot...",
        face,
        true,
        is_xp,
        HitTarget::SettingsTroubleshoot,
    );
    push_classic_button(
        calls,
        hits,
        adv_rect,
        "Advanced",
        face,
        true,
        is_xp,
        HitTarget::SettingsAdvanced,
    );

    // Open dropdown overlay rendered last so it stays on top of controls and hit-tests first.
    if state.color_dropdown_open {
        let popup = Rect::new(combo_rect.x, combo_rect.bottom(), combo_rect.w, 38);
        calls.push(DrawCall::FillRect {
            rect: popup,
            color: COLOR_WHITE,
        });
        calls.push(DrawCall::StrokeRect {
            rect: popup,
            color: COLOR_BLACK,
            thickness: 1,
        });
        for (idx, q) in ColorQuality::ALL.iter().enumerate() {
            let row = Rect::new(popup.x + 1, popup.y + 1 + (idx as i32) * 18, popup.w - 2, 18);
            let active = state.draft.color_quality == *q;
            if active {
                calls.push(DrawCall::FillRect {
                    rect: row,
                    color: sel_bg,
                });
            }
            calls.push(DrawCall::Text {
                rect: Rect::new(row.x + 4, row.y + 3, row.w - 8, 12),
                text: q.label().to_string(),
                color: if active { COLOR_WHITE } else { COLOR_BLACK },
                font_size: 10,
                bold: false,
                underline: false,
                align: TextAlign::Left,
            });
            hits.push(HitRegion {
                rect: row,
                target: HitTarget::ColorQualityOption(*q),
            });
        }
    }
}

/// Renders Windows 7 / 8.1 Personalization Control Panel page.
fn build_aero_personalization(
    state: &DisplayPersonalizationState,
    width: i32,
    height: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    calls.push(DrawCall::FillRect {
        rect: Rect::new(0, 0, width, height),
        color: COLOR_WHITE,
    });

    let pane_w = 186.min(width / 3).max(120);
    let pane_rect = Rect::new(0, 0, pane_w, height);
    calls.push(DrawCall::VerticalGradient {
        rect: pane_rect,
        top: COLOR_AERO_PANE_TOP,
        bottom: COLOR_AERO_PANE_BOTTOM,
    });
    calls.push(DrawCall::Line {
        x0: pane_w - 1,
        y0: 0,
        x1: pane_w - 1,
        y1: height,
        color: COLOR_AERO_BORDER,
    });

    // Left task pane links
    let mut ly = 18;
    for link in AeroTaskLink::ALL {
        let lrect = Rect::new(12, ly, pane_w - 20, 20);
        calls.push(DrawCall::Text {
            rect: lrect,
            text: link.label().to_string(),
            color: COLOR_AERO_LINK,
            font_size: 11,
            bold: link == AeroTaskLink::ControlPanelHome,
            underline: state.hovered_hit == Some(HitTarget::AeroTask(link)),
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: lrect,
            target: HitTarget::AeroTask(link),
        });
        ly += 24;
    }

    // Right main content area
    let mx = pane_w + 16;
    let mw = (width - mx - 16).max(120);

    calls.push(DrawCall::Text {
        rect: Rect::new(mx, 14, mw, 18),
        text: "Change the visuals and sounds on your computer".to_string(),
        color: COLOR_AERO_HEADING,
        font_size: 14,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    // Aero Theme Card Gallery (7 authentic themes)
    calls.push(DrawCall::Text {
        rect: Rect::new(mx, 38, mw, 14),
        text: "Aero Themes".to_string(),
        color: COLOR_AERO_HEADING,
        font_size: 11,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    let card_w = 104;
    let card_h = 74;
    let gap_x = 10;
    let gap_y = 10;
    let cols = ((mw + gap_x) / (card_w + gap_x)).max(1);
    let gallery_top = 56;

    for (idx, theme) in AERO_THEMES.iter().enumerate() {
        let col = (idx as i32) % cols;
        let row = (idx as i32) / cols;
        let card = Rect::new(
            mx + col * (card_w + gap_x),
            gallery_top + row * (card_h + gap_y),
            card_w,
            card_h,
        );
        let selected = state.draft.aero_theme_index == idx;
        if selected {
            calls.push(DrawCall::FillRect {
                rect: card,
                color: COLOR_AERO_SELECTED_BG,
            });
            calls.push(DrawCall::StrokeRect {
                rect: card,
                color: COLOR_AERO_SELECTED_BORDER,
                thickness: 1,
            });
        } else {
            calls.push(DrawCall::StrokeRect {
                rect: card,
                color: Rgba::from_hex(0xE0E6EE),
                thickness: 1,
            });
        }

        // Stacked thumbnail preview inside card
        let thumb = Rect::new(card.x + 8, card.y + 6, card.w - 16, 44);
        calls.push(DrawCall::VerticalGradient {
            rect: thumb,
            top: theme.preview_top,
            bottom: theme.preview_bottom,
        });
        // Glass window strip preview
        let glass_c = AERO_GLASS_COLORS[theme.glass_color_index].color;
        calls.push(DrawCall::FillRect {
            rect: Rect::new(thumb.x + 10, thumb.y + 16, thumb.w - 20, 18),
            color: glass_c.lerp(COLOR_WHITE, 80),
        });
        calls.push(DrawCall::StrokeRect {
            rect: thumb,
            color: COLOR_WHITE,
            thickness: 1,
        });

        calls.push(DrawCall::Text {
            rect: Rect::new(card.x + 4, card.y + 54, card.w - 8, 16),
            text: theme.name.to_string(),
            color: COLOR_BLACK,
            font_size: 10,
            bold: selected,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: card,
            target: HitTarget::AeroThemeCard(idx),
        });
    }

    let rows_used = ((AERO_THEMES.len() as i32) + cols - 1) / cols;
    let swatch_y = gallery_top + rows_used * (card_h + gap_y) + 8;

    // Aero Glass color swatch picker
    let subpage_tag = match state.aero_subpage {
        AeroSubPage::ThemesGallery => "Window Color (Aero Glass):",
        AeroSubPage::DesktopBackground => "Desktop Background - Window Color:",
        AeroSubPage::WindowColor => "Change the color of your window borders (Aero Glass):",
        AeroSubPage::ScreenSaver => "Screen Saver & Window Color:",
    };
    calls.push(DrawCall::Text {
        rect: Rect::new(mx, swatch_y, mw, 14),
        text: subpage_tag.to_string(),
        color: COLOR_AERO_HEADING,
        font_size: 11,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    let sw_size = 24;
    let sw_gap = 6;
    for (idx, sw) in AERO_GLASS_COLORS.iter().enumerate() {
        let sx = mx + (idx as i32) * (sw_size + sw_gap);
        if sx + sw_size > mx + mw {
            break;
        }
        let srect = Rect::new(sx, swatch_y + 18, sw_size, sw_size);
        calls.push(DrawCall::VerticalGradient {
            rect: srect,
            top: sw.color.lerp(COLOR_WHITE, 70),
            bottom: sw.color,
        });
        let selected = state.draft.aero_glass_color_index == idx;
        calls.push(DrawCall::StrokeRect {
            rect: srect,
            color: if selected {
                COLOR_BLACK
            } else {
                COLOR_AERO_BORDER
            },
            thickness: if selected { 2 } else { 1 },
        });
        hits.push(HitRegion {
            rect: srect,
            target: HitTarget::AeroGlassSwatch(idx),
        });
    }

    // Transparency toggle
    let tr_y = swatch_y + 48;
    let tr_box = Rect::new(mx, tr_y, 14, 14);
    calls.push(DrawCall::StrokeRect {
        rect: tr_box,
        color: COLOR_AERO_BORDER,
        thickness: 1,
    });
    if state.draft.aero_transparency {
        calls.push(DrawCall::Text {
            rect: tr_box,
            text: "X".to_string(),
            color: COLOR_AERO_HEADING,
            font_size: 10,
            bold: true,
            underline: false,
            align: TextAlign::Center,
        });
    }
    calls.push(DrawCall::Text {
        rect: Rect::new(mx + 20, tr_y, 160, 14),
        text: "Enable transparency".to_string(),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    hits.push(HitRegion {
        rect: Rect::new(mx, tr_y, 180, 16),
        target: HitTarget::AeroTransparencyToggle,
    });

    // Bottom 4 live links: Desktop Background | Window Color | Sounds | Screen Saver
    let bottom_y = (height - 54).max(tr_y + 24);
    calls.push(DrawCall::Line {
        x0: mx,
        y0: bottom_y - 6,
        x1: mx + mw,
        y1: bottom_y - 6,
        color: COLOR_AERO_BORDER,
    });
    let link_w = (mw / 4).max(60);
    for (idx, link) in AeroBottomLink::ALL.iter().enumerate() {
        let lrect = Rect::new(mx + (idx as i32) * link_w, bottom_y, link_w - 6, 44);
        let subtitle = match link {
            AeroBottomLink::DesktopBackground => state.current_wallpaper().name,
            AeroBottomLink::WindowColor => state.current_aero_glass_color().name,
            AeroBottomLink::Sounds => "Windows Default",
            AeroBottomLink::ScreenSaver => state.draft.screen_saver.label(),
        };
        calls.push(DrawCall::Text {
            rect: Rect::new(lrect.x, lrect.y + 4, lrect.w, 16),
            text: link.label().to_string(),
            color: COLOR_AERO_LINK,
            font_size: 11,
            bold: true,
            underline: state.hovered_hit == Some(HitTarget::AeroBottom(*link)),
            align: TextAlign::Left,
        });
        calls.push(DrawCall::Text {
            rect: Rect::new(lrect.x, lrect.y + 22, lrect.w, 14),
            text: subtitle.to_string(),
            color: Rgba::from_hex(0x555555),
            font_size: 10,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: lrect,
            target: HitTarget::AeroBottom(*link),
        });
    }
}

/// Renders Windows 10 / 11 `Settings -> Personalization`.
fn build_fluent_settings(
    state: &DisplayPersonalizationState,
    width: i32,
    height: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let dark = state.draft.fluent_mode == FluentAppMode::Dark;
    let accent = state.current_fluent_accent().color;
    let nav_bg = if dark {
        Rgba::from_hex(0x202020)
    } else {
        Rgba::from_hex(0xF3F3F3)
    };
    let body_bg = if dark {
        Rgba::from_hex(0x191919)
    } else {
        Rgba::from_hex(0xFFFFFF)
    };
    let card_bg = if dark {
        Rgba::from_hex(0x2B2B2B)
    } else {
        Rgba::from_hex(0xF6F6F6)
    };
    let fg = if dark {
        Rgba::from_hex(0xF5F5F5)
    } else {
        Rgba::from_hex(0x1A1A1A)
    };
    let muted = if dark {
        Rgba::from_hex(0xA6A6A6)
    } else {
        Rgba::from_hex(0x5F5F5F)
    };
    let border = if dark {
        Rgba::from_hex(0x3A3A3A)
    } else {
        Rgba::from_hex(0xE0E0E0)
    };

    calls.push(DrawCall::FillRect {
        rect: Rect::new(0, 0, width, height),
        color: body_bg,
    });

    // Left Fluent navigation rail
    let nav_w = 176.min(width / 3).max(116);
    calls.push(DrawCall::FillRect {
        rect: Rect::new(0, 0, nav_w, height),
        color: nav_bg,
    });
    calls.push(DrawCall::Line {
        x0: nav_w - 1,
        y0: 0,
        x1: nav_w - 1,
        y1: height,
        color: border,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(14, 14, nav_w - 20, 18),
        text: "Personalization".to_string(),
        color: fg,
        font_size: 13,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    for (idx, section) in FluentNavSection::ALL.iter().enumerate() {
        let item = Rect::new(8, 44 + (idx as i32) * 32, nav_w - 16, 28);
        let active = state.fluent_section == *section;
        if active {
            calls.push(DrawCall::FillRect {
                rect: item,
                color: card_bg,
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(item.x, item.y + 5, 3, item.h - 10),
                color: accent,
            });
        }
        calls.push(DrawCall::Text {
            rect: Rect::new(item.x + 12, item.y + 6, item.w - 16, 16),
            text: section.label().to_string(),
            color: fg,
            font_size: 11,
            bold: active,
            underline: false,
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: item,
            target: HitTarget::FluentNav(*section),
        });
    }

    // Right content area
    let cx = nav_w + 20;
    let cw = (width - cx - 20).max(140);

    calls.push(DrawCall::Text {
        rect: Rect::new(cx, 14, cw, 20),
        text: state.fluent_section.label().to_string(),
        color: fg,
        font_size: 16,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    // Live preview monitor card
    let preview_w = 240.min(cw);
    let preview_h = 126;
    let preview = Rect::new(cx, 42, preview_w, preview_h);
    let wp = state.current_wallpaper();
    emit_wallpaper_preview(calls, preview, wp, WallpaperPosition::Stretch, wp.primary);
    calls.push(DrawCall::StrokeRect {
        rect: preview,
        color: border,
        thickness: 2,
    });

    // Mini Fluent window inside preview card
    let mini_win = Rect::new(preview.x + 28, preview.y + 18, 128, 72);
    calls.push(DrawCall::FillRect {
        rect: mini_win,
        color: body_bg,
    });
    calls.push(DrawCall::FillRect {
        rect: Rect::new(mini_win.x, mini_win.y, mini_win.w, 14),
        color: accent,
    });
    calls.push(DrawCall::StrokeRect {
        rect: mini_win,
        color: border,
        thickness: 1,
    });
    calls.push(DrawCall::FillRect {
        rect: Rect::new(mini_win.x + 10, mini_win.y + 24, 54, 14),
        color: accent,
    });
    // Mini taskbar at bottom of preview
    calls.push(DrawCall::FillRect {
        rect: Rect::new(preview.x + 2, preview.bottom() - 16, preview.w - 4, 14),
        color: nav_bg,
    });

    // Light / Dark mode toggle
    let mode_y = preview.bottom() + 14;
    calls.push(DrawCall::Text {
        rect: Rect::new(cx, mode_y, cw, 14),
        text: "Choose your mode".to_string(),
        color: muted,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    for (idx, mode) in [FluentAppMode::Light, FluentAppMode::Dark]
        .iter()
        .enumerate()
    {
        let mrect = Rect::new(cx + (idx as i32) * 86, mode_y + 18, 78, 24);
        let active = state.draft.fluent_mode == *mode;
        calls.push(DrawCall::FillRect {
            rect: mrect,
            color: if active { accent } else { card_bg },
        });
        calls.push(DrawCall::StrokeRect {
            rect: mrect,
            color: if active { accent } else { border },
            thickness: 1,
        });
        calls.push(DrawCall::Text {
            rect: mrect,
            text: mode.label().to_string(),
            color: if active { COLOR_WHITE } else { fg },
            font_size: 11,
            bold: active,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: mrect,
            target: HitTarget::FluentModeToggle(*mode),
        });
    }

    // Accent color swatch grid (2 rows x 6 cols)
    let acc_y = mode_y + 52;
    calls.push(DrawCall::Text {
        rect: Rect::new(cx, acc_y, cw, 14),
        text: format!("Accent color: {}", state.current_fluent_accent().name),
        color: muted,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    let sw_size = 24;
    let sw_gap = 6;
    for (idx, sw) in FLUENT_ACCENT_SWATCHES.iter().enumerate() {
        let col = (idx as i32) % 6;
        let row = (idx as i32) / 6;
        let srect = Rect::new(
            cx + col * (sw_size + sw_gap),
            acc_y + 18 + row * (sw_size + sw_gap),
            sw_size,
            sw_size,
        );
        calls.push(DrawCall::FillRect {
            rect: srect,
            color: sw.color,
        });
        if state.draft.fluent_accent_index == idx {
            calls.push(DrawCall::StrokeRect {
                rect: srect,
                color: fg,
                thickness: 2,
            });
        }
        hits.push(HitRegion {
            rect: srect,
            target: HitTarget::FluentAccent(idx),
        });
    }

    // Wallpaper thumbnail strip
    let wp_y = acc_y + 84;
    calls.push(DrawCall::Text {
        rect: Rect::new(cx, wp_y, cw, 14),
        text: "Recent images".to_string(),
        color: muted,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    let tw = 56;
    let th = 36;
    let tgap = 8;
    for (idx, item) in WALLPAPERS.iter().skip(1).take(6).enumerate() {
        let wp_idx = idx + 1;
        let tx = cx + (idx as i32) * (tw + tgap);
        if tx + tw > cx + cw {
            break;
        }
        let trect = Rect::new(tx, wp_y + 18, tw, th);
        emit_wallpaper_tile(calls, trect, item);
        let selected = state.draft.wallpaper_index == wp_idx;
        calls.push(DrawCall::StrokeRect {
            rect: trect,
            color: if selected { accent } else { border },
            thickness: if selected { 2 } else { 1 },
        });
        hits.push(HitRegion {
            rect: trect,
            target: HitTarget::FluentWallpaperThumb(wp_idx),
        });
    }
}

fn put_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, c: Rgba) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    buf[idx] = c.r;
    buf[idx + 1] = c.g;
    buf[idx + 2] = c.b;
    buf[idx + 3] = c.a;
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, rect: Rect, c: Rgba) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);
    for y in y0..y1 {
        let row_off = (y as usize) * w * 4;
        for x in x0..x1 {
            let idx = row_off + (x as usize) * 4;
            buf[idx] = c.r;
            buf[idx + 1] = c.g;
            buf[idx + 2] = c.b;
            buf[idx + 3] = c.a;
        }
    }
}

fn fill_vgrad(buf: &mut [u8], w: usize, h: usize, rect: Rect, top: Rgba, bottom: Rgba) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);
    let span = (rect.h - 1).max(1) as u32;
    for y in y0..y1 {
        let t = (((y - rect.y).max(0) as u32 * 255) / span).min(255) as u8;
        let c = top.lerp(bottom, t);
        let row_off = (y as usize) * w * 4;
        for x in x0..x1 {
            let idx = row_off + (x as usize) * 4;
            buf[idx] = c.r;
            buf[idx + 1] = c.g;
            buf[idx + 2] = c.b;
            buf[idx + 3] = c.a;
        }
    }
}

fn fill_hgrad(buf: &mut [u8], w: usize, h: usize, rect: Rect, left: Rgba, right: Rgba) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);
    let span = (rect.w - 1).max(1) as u32;
    for x in x0..x1 {
        let t = (((x - rect.x).max(0) as u32 * 255) / span).min(255) as u8;
        let c = left.lerp(right, t);
        for y in y0..y1 {
            put_pixel(buf, w, h, x, y, c);
        }
    }
}

fn draw_line(buf: &mut [u8], w: usize, h: usize, x0: i32, y0: i32, x1: i32, y1: i32, c: Rgba) {
    let mut x = x0;
    let mut y = y0;
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        put_pixel(buf, w, h, x, y, c);
        if x == x1 && y == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x += sx;
        }
        if e2 <= dx {
            err += dx;
            y += sy;
        }
    }
}

fn draw_text_5x7(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    text: &str,
    color: Rgba,
    align: TextAlign,
) {
    if rect.is_empty() || text.is_empty() {
        return;
    }
    let char_w = 6;
    let total_w = (text.chars().count() as i32) * char_w;
    let mut cx = match align {
        TextAlign::Left => rect.x,
        TextAlign::Center => rect.x + ((rect.w - total_w) / 2).max(0),
        TextAlign::Right => (rect.right() - total_w).max(rect.x),
    };
    let cy = rect.y + ((rect.h - 7) / 2).max(0);
    for ch in text.chars() {
        if cx + 5 > rect.right() {
            break;
        }
        let glyph = glyph_5x7(ch);
        for (row_idx, bits) in glyph.iter().enumerate() {
            for col_idx in 0..5 {
                if (bits >> (4 - col_idx)) & 1 != 0 {
                    put_pixel(buf, w, h, cx + col_idx, cy + row_idx as i32, color);
                }
            }
        }
        cx += char_w;
    }
}

fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0E],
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
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        _ => [0x00, 0x0E, 0x11, 0x02, 0x04, 0x00, 0x04],
    }
}
