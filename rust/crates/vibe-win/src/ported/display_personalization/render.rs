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
    AeroBottomLink, AeroSubPage, AeroTaskLink, ColorQuality, ColorSchemeSpec, DisplayEdition,
    DisplayPersonalizationState, DisplayTab, FluentAppMode, FluentNavSection, FluentWallpaperFit,
    HitRegion, HitTarget, ModernSettingsCategory, ScreenSaverKind, WallpaperPattern,
    WallpaperPosition, WallpaperSpec, AERO_GLASS_COLORS, AERO_THEMES, CLASSIC_THEMES,
    COLOR_SCHEMES, FLUENT_ACCENT_SWATCHES, STANDARD_RESOLUTIONS,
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
    WallpaperTile {
        rect: Rect,
        pattern: WallpaperPattern,
        primary: Rgba,
        secondary: Rgba,
        accent: Rgba,
        dark_mode: bool,
    },
    UserAvatarCircle {
        rect: Rect,
        border: Rgba,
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
    if state.edition.is_fluent_settings()
        && state.settings_category != ModernSettingsCategory::Personalization
    {
        return if state.edition == DisplayEdition::Win10 {
            state.win10_settings.render_fluent_rgba32(width, height)
        } else {
            state.win11_settings.render_rgba32(width, height)
        };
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
                font_size,
                bold,
                underline,
                align,
            } => {
                draw_text_crisp(&mut buf, w, h, rect, &text, color, font_size, bold, align);
                if underline && !text.is_empty() {
                    let style = if bold {
                        crate::ported::text_render::TextStyle::bold(font_size.max(9) as f32)
                    } else {
                        crate::ported::text_render::TextStyle::regular(font_size.max(9) as f32)
                    };
                    let line_w =
                        crate::ported::text_render::measure_text_px(&text, style).min(rect.w);
                    let text_h = (font_size as i32).max(9);
                    let uy = rect.y + ((rect.h - text_h) / 2).max(0) + text_h;
                    draw_line(&mut buf, w, h, rect.x, uy, rect.x + line_w, uy, color);
                }
            }
            DrawCall::WallpaperTile {
                rect,
                pattern,
                primary,
                secondary,
                accent,
                dark_mode,
            } => {
                rasterize_wallpaper_tile(
                    &mut buf, w, h, rect, pattern, primary, secondary, accent, dark_mode,
                );
            }
            DrawCall::UserAvatarCircle { rect, border } => {
                rasterize_user_avatar_circle(&mut buf, w, h, rect, border);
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
    emit_wallpaper_preview_mode(calls, screen_rect, wallpaper, position, desktop_bg, false);
}

fn emit_wallpaper_preview_mode(
    calls: &mut Vec<DrawCall>,
    screen_rect: Rect,
    wallpaper: &WallpaperSpec,
    position: WallpaperPosition,
    desktop_bg: Rgba,
    dark_mode: bool,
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
            emit_wallpaper_tile_mode(calls, screen_rect, wallpaper, dark_mode);
        }
        WallpaperPosition::Center => {
            let cw = (screen_rect.w * 2 / 3).max(20);
            let ch = (screen_rect.h * 2 / 3).max(16);
            let cx = screen_rect.x + (screen_rect.w - cw) / 2;
            let cy = screen_rect.y + (screen_rect.h - ch) / 2;
            let inner = Rect::new(cx, cy, cw, ch);
            emit_wallpaper_tile_mode(calls, inner, wallpaper, dark_mode);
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
                    emit_wallpaper_tile_mode(calls, tile, wallpaper, dark_mode);
                }
            }
        }
    }
}

fn emit_wallpaper_tile_mode(
    calls: &mut Vec<DrawCall>,
    rect: Rect,
    wp: &WallpaperSpec,
    dark_mode: bool,
) {
    calls.push(DrawCall::WallpaperTile {
        rect,
        pattern: wp.pattern,
        primary: wp.primary,
        secondary: wp.secondary,
        accent: wp.accent,
        dark_mode,
    });
}

/// Renders a miniature era taskbar at the bottom of the monitor preview.
fn emit_mini_classic_taskbar(
    calls: &mut Vec<DrawCall>,
    screen: Rect,
    scheme: &ColorSchemeSpec,
    is_xp: bool,
) {
    if screen.w < 40 || screen.h < 24 {
        return;
    }
    let bar_h = 10;
    let bar = Rect::new(screen.x, screen.bottom() - bar_h, screen.w, bar_h);
    if is_xp {
        calls.push(DrawCall::VerticalGradient {
            rect: bar,
            top: Rgba::from_hex(0x3B80E8),
            bottom: Rgba::from_hex(0x1E54C8),
        });
        // Green Luna Start button
        calls.push(DrawCall::VerticalGradient {
            rect: Rect::new(bar.x, bar.y, 26, bar_h),
            top: Rgba::from_hex(0x52B848),
            bottom: Rgba::from_hex(0x2F8828),
        });
        // System tray on right
        calls.push(DrawCall::VerticalGradient {
            rect: Rect::new(bar.right() - 22, bar.y, 22, bar_h),
            top: Rgba::from_hex(0x1698EC),
            bottom: Rgba::from_hex(0x0D74C8),
        });
    } else {
        calls.push(DrawCall::FillRect {
            rect: bar,
            color: scheme.button_face,
        });
        calls.push(DrawCall::Line {
            x0: bar.x,
            y0: bar.y,
            x1: bar.right() - 1,
            y1: bar.y,
            color: scheme.button_highlight,
        });
        // Classic Start button
        push_3d_box(
            calls,
            Rect::new(bar.x + 2, bar.y + 1, 22, bar_h - 2),
            scheme.button_face,
            false,
        );
        // Classic clock tray
        push_3d_box(
            calls,
            Rect::new(bar.right() - 22, bar.y + 1, 20, bar_h - 2),
            scheme.button_face,
            true,
        );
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
    let work_area = Rect::new(screen.x, screen.y, screen.w, (screen.h - 10).max(20));
    emit_mini_windows_preview(calls, work_area, scheme);
    emit_mini_classic_taskbar(calls, screen, scheme, is_xp);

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
    emit_mini_classic_taskbar(calls, screen, scheme, is_xp);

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
    let work_area = Rect::new(screen.x, screen.y, screen.w, (screen.h - 10).max(20));
    emit_mini_windows_preview(calls, work_area, scheme);
    emit_mini_classic_taskbar(calls, screen, scheme, is_xp);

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

    let is_win81 = state.edition == DisplayEdition::Win81;

    // Aero / Metro Theme Card Gallery (7 authentic themes)
    calls.push(DrawCall::Text {
        rect: Rect::new(mx, 38, mw, 14),
        text: if is_win81 {
            "Windows Default Themes".to_string()
        } else {
            "Aero Themes".to_string()
        },
        color: COLOR_AERO_HEADING,
        font_size: 11,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    let card_w = 104;
    let card_h = 76;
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

        // Stacked thumbnail preview inside card with real procedural wallpaper
        let wp_idx = if is_win81 && idx == 0 {
            8 // Lines and Colors
        } else {
            theme.wallpaper_index.min(WALLPAPERS.len() - 1)
        };
        let wp = &WALLPAPERS[wp_idx];
        let thumb = Rect::new(card.x + 8, card.y + 6, card.w - 16, 46);
        if !is_win81 {
            // Win 7 stacked photo back-edge
            let back = Rect::new(thumb.x + 3, thumb.y - 2, thumb.w - 2, thumb.h);
            calls.push(DrawCall::FillRect {
                rect: back,
                color: Rgba::from_hex(0xD8E2EE),
            });
            calls.push(DrawCall::StrokeRect {
                rect: back,
                color: COLOR_AERO_BORDER,
                thickness: 1,
            });
        }
        emit_wallpaper_tile_mode(calls, thumb, wp, false);

        // Window color glass / flat Metro strip overlay inside thumbnail
        let glass_c = AERO_GLASS_COLORS[theme.glass_color_index].color;
        let win_strip = Rect::new(thumb.x + 10, thumb.y + 18, thumb.w - 20, 20);
        if is_win81 || theme.is_classic {
            calls.push(DrawCall::FillRect {
                rect: win_strip,
                color: glass_c,
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(win_strip.x + 2, win_strip.y + 6, win_strip.w - 4, win_strip.h - 8),
                color: COLOR_WHITE,
            });
        } else {
            calls.push(DrawCall::VerticalGradient {
                rect: win_strip,
                top: glass_c.lerp(COLOR_WHITE, 120),
                bottom: glass_c.lerp(COLOR_BLACK, 24),
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(win_strip.x + 2, win_strip.y + 7, win_strip.w - 4, win_strip.h - 9),
                color: Rgba::from_hex(0xF6F9FC),
            });
            calls.push(DrawCall::StrokeRect {
                rect: win_strip,
                color: Rgba::from_hex(0xFFFFFF),
                thickness: 1,
            });
        }
        calls.push(DrawCall::StrokeRect {
            rect: thumb,
            color: COLOR_WHITE,
            thickness: 1,
        });

        let card_label = if is_win81 && idx == 0 {
            "Lines and Colors"
        } else {
            theme.name
        };
        calls.push(DrawCall::Text {
            rect: Rect::new(card.x + 4, card.y + 55, card.w - 8, 16),
            text: card_label.to_string(),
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

    // When on a sub-page (Desktop Background, Window Color, Screen Saver), show a live Back link.
    if state.aero_subpage != AeroSubPage::ThemesGallery {
        let back_rect = Rect::new(mx + mw - 148, 14, 148, 18);
        calls.push(DrawCall::Text {
            rect: back_rect,
            text: "< Back to Personalization".to_string(),
            color: COLOR_AERO_LINK,
            font_size: 10,
            bold: true,
            underline: state.hovered_hit == Some(HitTarget::AeroBackToGallery),
            align: TextAlign::Right,
        });
        hits.push(HitRegion {
            rect: back_rect,
            target: HitTarget::AeroBackToGallery,
        });
    }

    // Sub-page interactive controls (Desktop Background wallpapers, Screen Saver picker, or Aero Glass colors)
    let tr_y = match state.aero_subpage {
        AeroSubPage::DesktopBackground => {
            calls.push(DrawCall::Text {
                rect: Rect::new(mx, swatch_y, mw, 14),
                text: format!("Desktop Background ({}):", state.current_wallpaper().name),
                color: COLOR_AERO_HEADING,
                font_size: 11,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            let wp_w = 56;
            let wp_h = 34;
            let wp_gap = 6;
            for (idx, wp) in WALLPAPERS.iter().enumerate() {
                let wx = mx + (idx as i32) * (wp_w + wp_gap);
                if wx + wp_w > mx + mw {
                    break;
                }
                let wrect = Rect::new(wx, swatch_y + 18, wp_w, wp_h);
                emit_wallpaper_tile_mode(calls, wrect, wp, false);
                let selected = state.draft.wallpaper_index == idx;
                calls.push(DrawCall::StrokeRect {
                    rect: wrect,
                    color: if selected {
                        COLOR_AERO_HEADING
                    } else {
                        COLOR_AERO_BORDER
                    },
                    thickness: if selected { 2 } else { 1 },
                });
                hits.push(HitRegion {
                    rect: wrect,
                    target: HitTarget::WallpaperItem(idx),
                });
            }
            swatch_y + 56
        }
        AeroSubPage::ScreenSaver => {
            calls.push(DrawCall::Text {
                rect: Rect::new(mx, swatch_y, mw, 14),
                text: format!("Screen Saver ({}):", state.draft.screen_saver.label()),
                color: COLOR_AERO_HEADING,
                font_size: 11,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            let mut sx = mx;
            for (idx, kind) in ScreenSaverKind::ALL.iter().enumerate() {
                let label = kind.label();
                let bw = ((label.len() as i32) * 6 + 14).max(54);
                if sx + bw > mx + mw - 72 {
                    break;
                }
                let brect = Rect::new(sx, swatch_y + 18, bw, 22);
                let selected = state.draft.screen_saver == *kind;
                calls.push(DrawCall::FillRect {
                    rect: brect,
                    color: if selected {
                        COLOR_AERO_SELECTED_BG
                    } else {
                        COLOR_WHITE
                    },
                });
                calls.push(DrawCall::StrokeRect {
                    rect: brect,
                    color: if selected {
                        COLOR_AERO_SELECTED_BORDER
                    } else {
                        COLOR_AERO_BORDER
                    },
                    thickness: 1,
                });
                calls.push(DrawCall::Text {
                    rect: brect,
                    text: label.to_string(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: selected,
                    underline: false,
                    align: TextAlign::Center,
                });
                hits.push(HitRegion {
                    rect: brect,
                    target: HitTarget::ScreenSaverItem(idx),
                });
                sx += bw + 6;
            }
            let prev_rect = Rect::new(mx + mw - 66, swatch_y + 18, 66, 22);
            calls.push(DrawCall::FillRect {
                rect: prev_rect,
                color: Rgba::from_hex(0xEEF3FA),
            });
            calls.push(DrawCall::StrokeRect {
                rect: prev_rect,
                color: COLOR_AERO_BORDER,
                thickness: 1,
            });
            calls.push(DrawCall::Text {
                rect: prev_rect,
                text: "Preview".to_string(),
                color: COLOR_BLACK,
                font_size: 10,
                bold: false,
                underline: false,
                align: TextAlign::Center,
            });
            hits.push(HitRegion {
                rect: prev_rect,
                target: HitTarget::ScreenSaverPreview,
            });
            swatch_y + 48
        }
        AeroSubPage::ThemesGallery | AeroSubPage::WindowColor => {
            let subpage_tag = if state.aero_subpage == AeroSubPage::WindowColor {
                "Change the color of your window borders (Aero Glass):"
            } else {
                "Window Color (Aero Glass):"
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
            swatch_y + 48
        }
    };

    // Transparency toggle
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

/// Renders Windows 10 / 11 `Settings -> Personalization -> Background` integrated
/// with the authentic PE-reassembled Settings category navigation rail.
fn build_fluent_settings(
    state: &DisplayPersonalizationState,
    width: i32,
    height: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let is_win11 = state.edition == DisplayEdition::Win11;
    let dark = state.draft.fluent_mode == FluentAppMode::Dark;
    let accent = state.current_fluent_accent().color;
    let nav_bg = if dark {
        Rgba::from_hex(0x202020)
    } else if is_win11 {
        Rgba::from_hex(0xF3F3F3)
    } else {
        Rgba::from_hex(0xE6E6E6)
    };
    let body_bg = if dark {
        Rgba::from_hex(0x1C1C1C)
    } else if is_win11 {
        Rgba::from_hex(0xF9F9F9)
    } else {
        Rgba::from_hex(0xFFFFFF)
    };
    let card_bg = if dark {
        Rgba::from_hex(0x2B2B2B)
    } else {
        Rgba::from_hex(0xFFFFFF)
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

    // Left authentic Settings navigation rail (PE-reassembled category list)
    let nav_w = 178.min(width / 3).max(132);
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

    // Win 10/11 Settings sidebar user card with real circular avatar (never "DR" initials)
    let avatar = Rect::new(12, 10, 28, 28);
    calls.push(DrawCall::UserAvatarCircle {
        rect: avatar,
        border: accent,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(46, 10, nav_w - 52, 14),
        text: "Darcy Reed".to_string(),
        color: fg,
        font_size: 11,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(46, 24, nav_w - 52, 12),
        text: "C:\\Users\\user".to_string(),
        color: muted,
        font_size: 9,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    hits.push(HitRegion {
        rect: Rect::new(8, 6, nav_w - 16, 36),
        target: HitTarget::FluentSettingsCategory(ModernSettingsCategory::Accounts),
    });
    let nav_list_y = 48;

    let categories: &[ModernSettingsCategory] = if is_win11 {
        &ModernSettingsCategory::ALL_WIN11
    } else {
        &ModernSettingsCategory::ALL_WIN10
    };
    let cat_row_h = if is_win11 { 26 } else { 30 };
    for (idx, cat) in categories.iter().enumerate() {
        let item = Rect::new(8, nav_list_y + (idx as i32) * cat_row_h, nav_w - 16, cat_row_h - 3);
        if item.bottom() > height - 4 {
            break;
        }
        let active = state.settings_category == *cat;
        if active {
            calls.push(DrawCall::FillRect {
                rect: item,
                color: card_bg,
            });
            calls.push(DrawCall::FillRect {
                rect: Rect::new(item.x, item.y + 4, 3, item.h - 8),
                color: accent,
            });
        }
        calls.push(DrawCall::Text {
            rect: Rect::new(item.x + 10, item.y + 4, item.w - 14, item.h - 8),
            text: cat.label_for_edition(state.edition).to_string(),
            color: fg,
            font_size: 10,
            bold: active,
            underline: false,
            align: TextAlign::Left,
        });
        hits.push(HitRegion {
            rect: item,
            target: HitTarget::FluentSettingsCategory(*cat),
        });
    }

    // Right content area: Personalization > <section>
    let cx = nav_w + 18;
    let cw = (width - cx - 18).max(160);

    calls.push(DrawCall::Text {
        rect: Rect::new(cx, 12, cw, 20),
        text: format!("Personalization > {}", state.fluent_section.label()),
        color: fg,
        font_size: 15,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    // Personalization sub-section bar (Background | Colors | Lock screen | Themes | Fonts | Start | Taskbar)
    let sub_y = 36;
    let mut sx = cx;
    for section in FluentNavSection::ALL {
        let label = section.label();
        let sw = ((label.len() as i32) * 5 + 14).max(42);
        let srect = Rect::new(sx, sub_y, sw, 22);
        let active = state.fluent_section == section;
        calls.push(DrawCall::FillRect {
            rect: srect,
            color: if active { card_bg } else { nav_bg },
        });
        calls.push(DrawCall::StrokeRect {
            rect: srect,
            color: if active { accent } else { border },
            thickness: 1,
        });
        if active {
            calls.push(DrawCall::FillRect {
                rect: Rect::new(srect.x + 2, srect.bottom() - 2, srect.w - 4, 2),
                color: accent,
            });
        }
        calls.push(DrawCall::Text {
            rect: srect,
            text: label.to_string(),
            color: fg,
            font_size: 10,
            bold: active,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: srect,
            target: HitTarget::FluentNav(section),
        });
        sx += sw + 4;
    }

    // Live Settings monitor preview card
    let preview_y = 66;
    let preview_w = 224.min(cw);
    let preview_h = 122;
    let preview = Rect::new(cx, preview_y, preview_w, preview_h);
    let wp = state.current_wallpaper();
    emit_wallpaper_preview_mode(
        calls,
        preview,
        wp,
        state.draft.fluent_wallpaper_fit.to_wallpaper_position(),
        if dark {
            Rgba::from_hex(0x0A1633)
        } else {
            Rgba::from_hex(0xD8E7F9)
        },
        dark,
    );
    calls.push(DrawCall::StrokeRect {
        rect: preview,
        color: border,
        thickness: 2,
    });

    // Mini Fluent / Mica window inside Settings monitor preview
    let mini_win = Rect::new(preview.x + 26, preview.y + 16, 122, 68);
    calls.push(DrawCall::FillRect {
        rect: mini_win,
        color: body_bg,
    });
    calls.push(DrawCall::FillRect {
        rect: Rect::new(mini_win.x, mini_win.y, mini_win.w, 13),
        color: if is_win11 { nav_bg } else { accent },
    });
    calls.push(DrawCall::StrokeRect {
        rect: mini_win,
        color: border,
        thickness: 1,
    });
    calls.push(DrawCall::FillRect {
        rect: Rect::new(mini_win.x + 10, mini_win.y + 22, 52, 13),
        color: accent,
    });

    // Mini taskbar at bottom of preview (Win 11 centered icons vs Win 10 left Start + search)
    let tb = Rect::new(preview.x + 2, preview.bottom() - 16, preview.w - 4, 14);
    calls.push(DrawCall::FillRect {
        rect: tb,
        color: if dark {
            Rgba::from_hex(0x181818)
        } else {
            Rgba::from_hex(0xE8EEF6)
        },
    });
    if is_win11 {
        let icon_start = tb.x + tb.w / 2 - 22;
        for i in 0..5 {
            calls.push(DrawCall::FillRect {
                rect: Rect::new(icon_start + i * 10, tb.y + 4, 6, 6),
                color: if i == 0 { accent } else { muted },
            });
        }
    } else {
        calls.push(DrawCall::FillRect {
            rect: Rect::new(tb.x + 4, tb.y + 4, 6, 6),
            color: accent,
        });
        calls.push(DrawCall::FillRect {
            rect: Rect::new(tb.x + 14, tb.y + 3, 36, 8),
            color: card_bg,
        });
    }

    // Right of preview: Fit dropdown + Light / Dark mode toggle
    let ctrl_x = preview.right() + 14;
    let ctrl_w = (cx + cw - ctrl_x).max(120);
    let fit_combo_rect = Rect::new(ctrl_x, preview_y + 18, ctrl_w.min(180), 24);
    if ctrl_x + 120 <= cx + cw {
        calls.push(DrawCall::Text {
            rect: Rect::new(ctrl_x, preview_y, ctrl_w, 14),
            text: "Choose a fit for your desktop image".to_string(),
            color: muted,
            font_size: 10,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        calls.push(DrawCall::FillRect {
            rect: fit_combo_rect,
            color: card_bg,
        });
        calls.push(DrawCall::StrokeRect {
            rect: fit_combo_rect,
            color: if state.fit_dropdown_open { accent } else { border },
            thickness: 1,
        });
        calls.push(DrawCall::Text {
            rect: Rect::new(
                fit_combo_rect.x + 8,
                fit_combo_rect.y + 4,
                fit_combo_rect.w - 24,
                16,
            ),
            text: state.draft.fluent_wallpaper_fit.label().to_string(),
            color: fg,
            font_size: 11,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        calls.push(DrawCall::Text {
            rect: Rect::new(fit_combo_rect.right() - 18, fit_combo_rect.y + 4, 14, 16),
            text: "v".to_string(),
            color: muted,
            font_size: 10,
            bold: true,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: fit_combo_rect,
            target: HitTarget::FluentFitToggle,
        });
    }

    // Light / Dark mode toggle (right of preview below Fit, or stacked cleanly)
    let mode_x = if ctrl_x + 160 <= cx + cw { ctrl_x } else { cx };
    let mode_y = if ctrl_x + 160 <= cx + cw {
        preview_y + 54
    } else {
        preview.bottom() + 12
    };
    calls.push(DrawCall::Text {
        rect: Rect::new(mode_x, mode_y, 170, 14),
        text: "Choose your mode".to_string(),
        color: muted,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    for (idx, mode) in [FluentAppMode::Light, FluentAppMode::Dark]
        .iter()
        .enumerate()
    {
        let mrect = Rect::new(mode_x + (idx as i32) * 82, mode_y + 18, 76, 24);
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

    // Clickable recent-wallpaper thumbnail tiles backed by real vibeOS wallpaper assets
    let wp_y = preview.bottom() + 14;
    calls.push(DrawCall::Text {
        rect: Rect::new(cx, wp_y, cw, 14),
        text: "Recent images".to_string(),
        color: muted,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
    let tw = 82;
    let th = 48;
    let tgap = 8;
    for (slot, &wp_idx) in state.recent_wallpapers.iter().enumerate() {
        let Some(item) = WALLPAPERS.get(wp_idx) else {
            continue;
        };
        let tx = cx + (slot as i32) * (tw + tgap);
        if tx + tw > cx + cw + 4 {
            break;
        }
        let trect = Rect::new(tx, wp_y + 18, tw, th);
        emit_wallpaper_tile_mode(calls, trect, item, dark);
        let selected = state.draft.wallpaper_index == wp_idx;
        calls.push(DrawCall::StrokeRect {
            rect: trect,
            color: if selected { accent } else { border },
            thickness: if selected { 2 } else { 1 },
        });
        calls.push(DrawCall::Text {
            rect: Rect::new(tx, trect.bottom() + 2, tw, 13),
            text: item.name.to_string(),
            color: if selected { fg } else { muted },
            font_size: 9,
            bold: selected,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: Rect::new(tx, trect.y, tw, th + 15),
            target: HitTarget::FluentWallpaperThumb(wp_idx),
        });
    }

    // Accent color swatch grid (2 rows x 6 cols)
    let acc_y = wp_y + th + 42;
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

    // Open Fit dropdown overlay rendered last so it stays on top and hit-tests first.
    if state.fit_dropdown_open && ctrl_x + 120 <= cx + cw {
        let item_h = 22;
        let popup_h = (FluentWallpaperFit::ALL.len() as i32) * item_h + 4;
        let popup = Rect::new(fit_combo_rect.x, fit_combo_rect.bottom() + 2, fit_combo_rect.w, popup_h);
        calls.push(DrawCall::FillRect {
            rect: popup,
            color: card_bg,
        });
        calls.push(DrawCall::StrokeRect {
            rect: popup,
            color: border,
            thickness: 1,
        });
        for (idx, fit) in FluentWallpaperFit::ALL.iter().enumerate() {
            let row = Rect::new(
                popup.x + 2,
                popup.y + 2 + (idx as i32) * item_h,
                popup.w - 4,
                item_h,
            );
            let active = state.draft.fluent_wallpaper_fit == *fit;
            if active {
                calls.push(DrawCall::FillRect {
                    rect: row,
                    color: accent,
                });
            }
            calls.push(DrawCall::Text {
                rect: Rect::new(row.x + 8, row.y + 3, row.w - 16, item_h - 6),
                text: fit.label().to_string(),
                color: if active { COLOR_WHITE } else { fg },
                font_size: 10,
                bold: active,
                underline: false,
                align: TextAlign::Left,
            });
            hits.push(HitRegion {
                rect: row,
                target: HitTarget::FluentFitOption(*fit),
            });
        }
    }
}

fn rasterize_user_avatar_circle(buf: &mut [u8], w: usize, h: usize, rect: Rect, border: Rgba) {
    if rect.is_empty() {
        return;
    }
    let cx = rect.x as f32 + (rect.w as f32) * 0.5;
    let cy = rect.y as f32 + (rect.h as f32) * 0.5;
    let radius = (rect.w.min(rect.h) as f32) * 0.5;
    let inner_r = (radius - 1.2).max(1.0);
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);

    for py in y0..y1 {
        let dy = (py as f32 + 0.5) - cy;
        let v = ((py - rect.y) as f32 + 0.5) / (rect.h.max(1) as f32);
        for px in x0..x1 {
            let dx = (px as f32 + 0.5) - cx;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist > radius + 0.5 {
                continue;
            }
            let u = ((px - rect.x) as f32 + 0.5) / (rect.w.max(1) as f32);
            let (sr, sg, sb) = if dist >= inner_r {
                (border.r, border.g, border.b)
            } else {
                crate::ported::user_avatar::sample_user_avatar_rgb(u, v)
            };
            let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
            let idx = ((py as usize) * w + (px as usize)) * 4;
            let inv = 1.0 - cov;
            buf[idx] = (sr as f32 * cov + buf[idx] as f32 * inv).round() as u8;
            buf[idx + 1] = (sg as f32 * cov + buf[idx + 1] as f32 * inv).round() as u8;
            buf[idx + 2] = (sb as f32 * cov + buf[idx + 2] as f32 * inv).round() as u8;
            buf[idx + 3] = 255;
        }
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

fn clamp01(v: f32) -> f32 {
    if v < 0.0 {
        0.0
    } else if v > 1.0 {
        1.0
    } else {
        v
    }
}

fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = clamp01((x - edge0) / (edge1 - edge0).max(1e-5));
    t * t * (3.0 - 2.0 * t)
}

fn lerp_rgb(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    let t = clamp01(t);
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

fn rgb_from_hex(hex: u32) -> [f32; 3] {
    [
        ((hex >> 16) & 0xFF) as f32,
        ((hex >> 8) & 0xFF) as f32,
        (hex & 0xFF) as f32,
    ]
}

fn blend_over(dst: [f32; 3], src: [f32; 3], alpha: f32) -> [f32; 3] {
    lerp_rgb(dst, src, clamp01(alpha))
}

fn cloud_density(u: f32, v: f32, lobes: &[(f32, f32, f32, f32)]) -> f32 {
    let mut acc = 0.0f32;
    for &(cx, cy, rx, ry) in lobes {
        let dx = (u - cx) / rx;
        let dy = (v - cy) / ry;
        let d2 = dx * dx + dy * dy;
        if d2 < 2.2 {
            acc += (-d2 * 1.9).exp();
        }
    }
    smoothstep(0.32, 0.92, acc)
}

/// Rasterizes authentic miniature procedural Windows wallpapers pixel-by-pixel.
#[allow(clippy::too_many_arguments)]
fn rasterize_wallpaper_tile(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    pattern: WallpaperPattern,
    primary: Rgba,
    secondary: Rgba,
    _accent: Rgba,
    dark_mode: bool,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);
    let rw = (rect.w.max(1)) as f32;
    let rh = (rect.h.max(1)) as f32;

    for py in y0..y1 {
        let v = ((py - rect.y) as f32 + 0.5) / rh;
        let row_off = (py as usize) * w * 4;
        for px in x0..x1 {
            let u = ((px - rect.x) as f32 + 0.5) / rw;
            let rgb = match pattern {
                WallpaperPattern::Solid => {
                    let c0 = [primary.r as f32, primary.g as f32, primary.b as f32];
                    let c1 = [secondary.r as f32, secondary.g as f32, secondary.b as f32];
                    lerp_rgb(c0, c1, v * 0.25)
                }
                WallpaperPattern::Clouds => {
                    // Classic Windows 95/98/ME sky blue + soft layered cumulus clouds
                    let sky_top = rgb_from_hex(0x4E94E0);
                    let sky_bot = rgb_from_hex(0x9BC9F6);
                    let mut c = lerp_rgb(sky_top, sky_bot, v);
                    const CLOUD_LOBES: [(f32, f32, f32, f32); 11] = [
                        (0.22, 0.28, 0.14, 0.10),
                        (0.32, 0.25, 0.12, 0.09),
                        (0.15, 0.31, 0.10, 0.07),
                        (0.66, 0.24, 0.16, 0.10),
                        (0.76, 0.28, 0.12, 0.08),
                        (0.57, 0.29, 0.11, 0.08),
                        (0.42, 0.60, 0.17, 0.11),
                        (0.54, 0.57, 0.14, 0.10),
                        (0.31, 0.64, 0.12, 0.08),
                        (0.84, 0.68, 0.14, 0.09),
                        (0.12, 0.72, 0.13, 0.08),
                    ];
                    let dens = cloud_density(u, v, &CLOUD_LOBES);
                    if dens > 0.001 {
                        let shade = smoothstep(0.20, 0.80, v);
                        let cloud_col = lerp_rgb(
                            rgb_from_hex(0xFFFFFF),
                            rgb_from_hex(0xD2E4F7),
                            shade * 0.45,
                        );
                        c = blend_over(c, cloud_col, dens * 0.92);
                    }
                    c
                }
                WallpaperPattern::BlissHills => {
                    // Windows XP Bliss: vibrant azure sky (#2B6FD6 -> #7AB4F5), cumulus clouds,
                    // and rolling bright green hills (#4E9A2F -> #78BE20)
                    let sky_top = rgb_from_hex(0x2B6FD6);
                    let sky_mid = rgb_from_hex(0x5295EA);
                    let sky_hor = rgb_from_hex(0x7AB4F5);
                    let mut c = if v < 0.34 {
                        lerp_rgb(sky_top, sky_mid, v / 0.34)
                    } else {
                        lerp_rgb(sky_mid, sky_hor, clamp01((v - 0.34) / 0.26))
                    };
                    const BLISS_CLOUDS: [(f32, f32, f32, f32); 8] = [
                        (0.24, 0.22, 0.15, 0.075),
                        (0.34, 0.20, 0.11, 0.065),
                        (0.16, 0.25, 0.09, 0.055),
                        (0.64, 0.18, 0.16, 0.070),
                        (0.75, 0.22, 0.12, 0.060),
                        (0.55, 0.23, 0.10, 0.055),
                        (0.86, 0.30, 0.11, 0.050),
                        (0.45, 0.33, 0.12, 0.045),
                    ];
                    if v < 0.56 {
                        let cd = cloud_density(u, v, &BLISS_CLOUDS);
                        if cd > 0.001 {
                            let ccol = lerp_rgb(
                                rgb_from_hex(0xFFFFFF),
                                rgb_from_hex(0xDCEAF8),
                                smoothstep(0.18, 0.40, v) * 0.5,
                            );
                            c = blend_over(c, ccol, cd * 0.88);
                        }
                    }
                    // Far rolling hill
                    let ridge_far = 0.51 - 0.065 * (u * 3.6 + 0.35).sin() - 0.02 * (u * 7.2).cos();
                    let far_mask = smoothstep(ridge_far - 0.012, ridge_far + 0.012, v);
                    if far_mask > 0.001 {
                        let depth = clamp01((v - ridge_far) / 0.45);
                        let far_green = lerp_rgb(
                            rgb_from_hex(0x66B428),
                            rgb_from_hex(0x4E9A2F),
                            depth,
                        );
                        c = blend_over(c, far_green, far_mask);
                    }
                    // Foreground sweeping sunlit XP hill
                    let dx = u - 0.32;
                    let ridge_near = 0.57 + 0.06 * (u * 3.1 - 0.9).sin() + 0.05 * dx * dx;
                    let near_mask = smoothstep(ridge_near - 0.014, ridge_near + 0.014, v);
                    if near_mask > 0.001 {
                        let depth = clamp01((v - ridge_near) / 0.42);
                        let grass_wave = 0.5 + 0.5 * (u * 14.0 + v * 6.0).sin();
                        let crest = rgb_from_hex(0x78BE20);
                        let valley = rgb_from_hex(0x4E9A2F);
                        let near_green = lerp_rgb(crest, valley, depth * 0.82 + grass_wave * 0.08);
                        c = blend_over(c, near_green, near_mask);
                    }
                    c
                }
                WallpaperPattern::AeroBloom => {
                    // Windows 7 Harmony: rich cyan-blue Aero gradient (#0B4F9C -> #33A6E8),
                    // translucent sweeping glass ribbons, subtle 4-pane Windows glow in center
                    let top_c = rgb_from_hex(0x0B4F9C);
                    let bot_c = rgb_from_hex(0x33A6E8);
                    let diag = clamp01(0.55 * v + 0.45 * (1.0 - (u - 0.5).abs() * 1.4));
                    let mut c = lerp_rgb(top_c, bot_c, diag);

                    // Radial Aero light aura at center
                    let dcx = (u - 0.50) * 1.35;
                    let dcy = (v - 0.46) * 1.65;
                    let radial = (-(dcx * dcx + dcy * dcy) * 2.8).exp();
                    c = blend_over(c, rgb_from_hex(0x7EE6FF), radial * 0.48);

                    // Sweeping translucent glass ribbons
                    let r1 = (v - (0.76 - 0.52 * u + 0.10 * (u * 5.2).sin())).abs();
                    let r2 = (v - (0.64 - 0.36 * u - 0.08 * (u * 4.4 + 0.8).sin())).abs();
                    let r3 = (v - (0.88 - 0.44 * u + 0.07 * (u * 6.0 + 1.4).sin())).abs();
                    let rib1 = (-r1 * r1 * 140.0).exp();
                    let rib2 = (-r2 * r2 * 180.0).exp();
                    let rib3 = (-r3 * r3 * 220.0).exp();
                    c = blend_over(c, rgb_from_hex(0xB8F2FF), rib1 * 0.42);
                    c = blend_over(c, rgb_from_hex(0x6CD2FA), rib2 * 0.36);
                    c = blend_over(c, rgb_from_hex(0xE0FAFF), rib3 * 0.28);

                    // Subtle 4-pane Windows light glow in center
                    let lx = u - 0.50;
                    let ly = v - 0.46 - 0.018 * (lx * 18.0).sin();
                    if lx.abs() < 0.14 && ly.abs() < 0.15 {
                        let gap_x = smoothstep(0.008, 0.018, lx.abs());
                        let gap_y = smoothstep(0.010, 0.020, ly.abs());
                        let edge_x = 1.0 - smoothstep(0.10, 0.14, lx.abs());
                        let edge_y = 1.0 - smoothstep(0.11, 0.15, ly.abs());
                        let pane_alpha = gap_x * gap_y * edge_x * edge_y * 0.72;
                        let pane_col = match (lx < 0.0, ly < 0.0) {
                            (true, true) => rgb_from_hex(0xF25022),
                            (false, true) => rgb_from_hex(0x7FBA00),
                            (true, false) => rgb_from_hex(0x00A4EF),
                            (false, false) => rgb_from_hex(0xFFB900),
                        };
                        c = blend_over(c, pane_col, pane_alpha);
                    }
                    c
                }
                WallpaperPattern::GeometricTiles => {
                    // Windows 8.1 Lines and Colors: crisp Metro teal/blue/magenta/orange
                    // overlapping angled geometric bands
                    let mut c = lerp_rgb(rgb_from_hex(0x004B7A), rgb_from_hex(0x008272), u);

                    // Wide diagonal Metro teal band
                    let d_teal = (u * 0.65 + v * 0.76) - 0.48;
                    let m_teal = smoothstep(-0.22, -0.20, d_teal) * (1.0 - smoothstep(0.14, 0.16, d_teal));
                    c = blend_over(c, rgb_from_hex(0x00A89A), m_teal * 0.90);

                    // Crossing electric Metro blue angled band
                    let d_blue = (u * 0.80 - v * 0.60) - 0.08;
                    let m_blue = smoothstep(-0.14, -0.12, d_blue) * (1.0 - smoothstep(0.18, 0.20, d_blue));
                    c = blend_over(c, rgb_from_hex(0x0078D7), m_blue * 0.86);

                    // Vibrant Metro magenta upper-right wedge
                    let d_mag = (u * 0.55 + v * 0.84) - 0.86;
                    let m_mag = smoothstep(-0.18, -0.16, d_mag) * (1.0 - smoothstep(0.08, 0.10, d_mag));
                    c = blend_over(c, rgb_from_hex(0xD80073), m_mag * 0.88);

                    // Warm Metro orange lower-right ribbon
                    let d_org = (u * 0.72 - v * 0.69) - 0.16;
                    let m_org = smoothstep(0.02, 0.04, d_org) * (1.0 - smoothstep(0.24, 0.26, d_org));
                    c = blend_over(c, rgb_from_hex(0xF06418), m_org * 0.90);

                    // Crisp luminous cyan accent stripe
                    let d_hi = (u * 0.65 + v * 0.76) - 0.64;
                    let m_hi = smoothstep(-0.02, -0.01, d_hi) * (1.0 - smoothstep(0.015, 0.025, d_hi));
                    c = blend_over(c, rgb_from_hex(0x64E4F8), m_hi * 0.75);
                    c
                }
                WallpaperPattern::FluentHero => {
                    // Windows 10 Hero: deep navy #061A3A with volumetric diagonal cyan-blue
                    // light beams radiating through a dark 4-pane perspective Windows logo on right
                    let mut c = lerp_rgb(
                        rgb_from_hex(0x030E24),
                        rgb_from_hex(0x061A3A),
                        clamp01(u * 0.8 + v * 0.2),
                    );

                    // Volumetric diagonal cyan-blue light beams from the right window origin
                    let ox = 0.74;
                    let oy = 0.48;
                    let dx = u - ox;
                    let dy = v - oy;
                    if dx < 0.16 {
                        let dist = (dx * dx + dy * dy).sqrt().max(0.01);
                        let slope = dy / (-dx).max(0.04);
                        let beam_upper = (-((slope + 0.34) * 3.6).powi(2)).exp();
                        let beam_mid = (-((slope - 0.05) * 4.2).powi(2)).exp();
                        let beam_lower = (-((slope - 0.44) * 3.4).powi(2)).exp();
                        let falloff = (-dist * 1.9).exp();
                        let intensity = (beam_upper * 0.75 + beam_mid * 0.95 + beam_lower * 0.70) * falloff;
                        let beam_col = lerp_rgb(
                            rgb_from_hex(0x0E68C8),
                            rgb_from_hex(0x6CE0FF),
                            clamp01(intensity * 1.15),
                        );
                        c = blend_over(c, beam_col, clamp01(intensity * 0.92));
                    }

                    // Bright atmospheric glow right behind the 4-pane logo
                    let glow = (-(((u - 0.72) * 3.6).powi(2) + ((v - 0.48) * 3.2).powi(2))).exp();
                    c = blend_over(c, rgb_from_hex(0x3DBBF8), glow * 0.65);

                    // Dark 4-pane perspective Windows logo on the right (u in 0.54..0.88)
                    if u >= 0.54 && u <= 0.88 {
                        let t = (u - 0.54) / 0.34; // 0 left (narrower) -> 1 right (taller)
                        let half_h = 0.16 + 0.14 * t;
                        let top_e = 0.48 - half_h;
                        let bot_e = 0.48 + half_h;
                        if v >= top_e && v <= bot_e {
                            let vm = (v - top_e) / (bot_e - top_e);
                            let on_v_bar = (t - 0.46).abs() < 0.045;
                            let on_h_bar = (vm - 0.50).abs() < 0.042;
                            if on_v_bar || on_h_bar {
                                c = blend_over(c, rgb_from_hex(0x98EEFF), 0.90);
                            } else {
                                let pane_c = lerp_rgb(
                                    rgb_from_hex(0x04122B),
                                    rgb_from_hex(0x0C3468),
                                    t * 0.55,
                                );
                                c = blend_over(c, pane_c, 0.92);
                            }
                        }
                    }
                    c
                }
                WallpaperPattern::Win11Bloom => {
                    // Windows 11 Bloom: soft light-blue #D8E7F9 or dark-mode #0A1633 backdrop
                    // with layered translucent curved blue/indigo floral petals centered
                    let mut c = if dark_mode {
                        lerp_rgb(rgb_from_hex(0x0A1633), rgb_from_hex(0x050C1F), v)
                    } else {
                        lerp_rgb(rgb_from_hex(0xE8F1FC), rgb_from_hex(0xD8E7F9), v)
                    };

                    let px_n = u - 0.50;
                    let py_n = v - 0.52;

                    // Soft radial bloom glow behind petals
                    let aura = (-(px_n * px_n * 8.0 + py_n * py_n * 10.0)).exp();
                    let aura_col = if dark_mode {
                        rgb_from_hex(0x16449E)
                    } else {
                        rgb_from_hex(0x98C6F8)
                    };
                    c = blend_over(c, aura_col, aura * 0.55);

                    // 5 layered curved floral petals (offset rotated ellipses)
                    let petals: [(f32, f32, f32, f32, f32, u32, f32); 5] = [
                        (-0.11, -0.05, 0.22, 0.13, -0.45, 0x1648B8, 0.85),
                        (0.11, -0.04, 0.22, 0.13, 0.42, 0x1E6AE8, 0.84),
                        (-0.07, 0.08, 0.21, 0.12, 0.52, 0x263BA8, 0.86),
                        (0.08, 0.07, 0.20, 0.12, -0.48, 0x368CF6, 0.86),
                        (0.00, -0.01, 0.16, 0.11, 0.12, 0x74C4FF, 0.78),
                    ];
                    for &(ox, oy, rx, ry, ang, hex, alpha) in &petals {
                        let ca = ang.cos();
                        let sa = ang.sin();
                        let lx = px_n - ox;
                        let ly = py_n - oy;
                        let rx_p = (lx * ca - ly * sa) / rx;
                        let ry_p = (lx * sa + ly * ca) / ry;
                        let d2 = rx_p * rx_p + ry_p * ry_p;
                        if d2 < 1.35 {
                            let mask = 1.0 - smoothstep(0.68, 1.05, d2);
                            let rim = smoothstep(0.45, 0.92, d2) * mask;
                            let base_col = rgb_from_hex(hex);
                            let col = lerp_rgb(base_col, rgb_from_hex(0xB8E4FF), rim * 0.48);
                            c = blend_over(c, col, mask * alpha);
                        }
                    }
                    c
                }
                WallpaperPattern::SunsetHorizon => {
                    // Autumn: warm amber sunset sky + glowing low sun + rolling russet hills
                    let mut c = lerp_rgb(rgb_from_hex(0xB84A24), rgb_from_hex(0xF5D278), clamp01(v * 1.4));
                    let sd2 = ((u - 0.62) * 2.8).powi(2) + ((v - 0.48) * 3.4).powi(2);
                    let sun = (-sd2 * 5.0).exp();
                    c = blend_over(c, rgb_from_hex(0xFFF3B8), sun * 0.85);
                    let ridge = 0.56 - 0.05 * (u * 4.5).sin() + 0.03 * (u * 9.0).cos();
                    let hill = smoothstep(ridge - 0.015, ridge + 0.015, v);
                    if hill > 0.001 {
                        let hcol = lerp_rgb(
                            rgb_from_hex(0x9C3E1A),
                            rgb_from_hex(0x4E2212),
                            clamp01((v - ridge) / 0.42),
                        );
                        c = blend_over(c, hcol, hill);
                    }
                    c
                }
            };

            let idx = row_off + (px as usize) * 4;
            buf[idx] = rgb[0].clamp(0.0, 255.0) as u8;
            buf[idx + 1] = rgb[1].clamp(0.0, 255.0) as u8;
            buf[idx + 2] = rgb[2].clamp(0.0, 255.0) as u8;
            buf[idx + 3] = 255;
        }
    }
}

fn draw_text_crisp(
    buf: &mut [u8],
    w: usize,
    _h: usize,
    rect: Rect,
    text: &str,
    color: Rgba,
    font_size: u16,
    bold: bool,
    align: TextAlign,
) {
    if rect.is_empty() || text.is_empty() {
        return;
    }
    let size = (font_size as f32).clamp(9.0, 22.0);
    let style = if bold {
        crate::ported::text_render::TextStyle::bold(size)
    } else {
        crate::ported::text_render::TextStyle::regular(size)
    };
    let total_w = crate::ported::text_render::measure_text_px(text, style);
    let cx = match align {
        TextAlign::Left => rect.x,
        TextAlign::Center => rect.x + ((rect.w - total_w) / 2).max(0),
        TextAlign::Right => (rect.right() - total_w).max(rect.x),
    };
    let line_h = (font_size as i32).max(9);
    let cy = rect.y + ((rect.h - line_h) / 2).max(0);
    crate::ported::text_render::draw_text_rgba32(
        buf,
        w,
        cx,
        cy,
        text,
        [color.r, color.g, color.b, color.a],
        style,
        rect.right(),
    );
}
