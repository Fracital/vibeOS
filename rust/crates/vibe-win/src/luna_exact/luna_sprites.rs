//! Procedural Windows XP Luna 9-slice sprite generator for Blue (`NormalColor`),
//! Olive Green (`HomeStead`), and Silver (`Metallic`).
//!
//! Generates RGBA32 pixel buffers with exact `uxtheme` `SIZINGMARGINS` and
//! `CONTENTMARGINS` so XP Luna renders accurately even when external
//! `luna.msstyles` bytes are not present (for example on `wasm32`).

use alloc::vec;
use alloc::vec::Vec;

use super::luna_metrics::{
    sample_gradient, GradientStop, LunaColorScheme, LunaThemeMetrics, Margins, Rgb, Rgba,
};

/// Visual style part identifiers for procedural XP Luna sprites.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LunaPart {
    /// `WP_CAPTION` (window title bar with 6px rounded top corners).
    WpCaption,
    /// `WP_FRAMELEFT` (4px left window frame border).
    WpFrameLeft,
    /// `WP_FRAMERIGHT` (4px right window frame border).
    WpFrameRight,
    /// `WP_FRAMEBOTTOM` (4px bottom window frame border).
    WpFrameBottom,
    /// `WP_CLOSEBUTTON` (21x21 rounded-square close button with `X` glyph).
    WpCloseButton,
    /// `WP_MINBUTTON` (21x21 rounded-square minimize button).
    WpMinButton,
    /// `WP_MAXBUTTON` (21x21 rounded-square maximize button).
    WpMaxButton,
    /// `WP_RESTOREBUTTON` (21x21 rounded-square restore button).
    WpRestoreButton,
    /// `TBP_BACKGROUNDBOTTOM` (30px glossy bottom taskbar).
    TbpBackgroundBottom,
    /// `START_BUTTON` (98x30 rounded-right glossy Start pill with 4-color flag).
    StartButton,
    /// `TNP_BACKGROUND` (30px glossy system tray well with left divider & chevron).
    TnpBackground,
    /// `TBP_TASKBANDBUTTON` (rounded glossy taskbar window button).
    TbpTaskbandButton,
    /// `BP_PUSHBUTTON` (XP rounded push button).
    BpPushButton,
    /// `HEADER_ITEM` (ListView column header item).
    HeaderItem,
    /// `EBP_NORMALGROUPHEAD` (Explorer Common Tasks normal group header).
    EbpNormalGroupHead,
    /// `EBP_SPECIALGROUPHEAD` (Explorer Common Tasks special group header).
    EbpSpecialGroupHead,
    /// `TABP_TABITEM` (Tab control item).
    TabpTabItem,
    /// `SBP_THUMBBTNVERT` (vertical scrollbar thumb with grip bars).
    SbpThumbBtnVert,
    /// `SBP_ARROWBTN` (17x17 scrollbar arrow button).
    SbpArrowBtn,
}

impl LunaPart {
    /// Every supported procedural Luna sprite part.
    pub const ALL: [LunaPart; 19] = [
        LunaPart::WpCaption,
        LunaPart::WpFrameLeft,
        LunaPart::WpFrameRight,
        LunaPart::WpFrameBottom,
        LunaPart::WpCloseButton,
        LunaPart::WpMinButton,
        LunaPart::WpMaxButton,
        LunaPart::WpRestoreButton,
        LunaPart::TbpBackgroundBottom,
        LunaPart::StartButton,
        LunaPart::TnpBackground,
        LunaPart::TbpTaskbandButton,
        LunaPart::BpPushButton,
        LunaPart::HeaderItem,
        LunaPart::EbpNormalGroupHead,
        LunaPart::EbpSpecialGroupHead,
        LunaPart::TabpTabItem,
        LunaPart::SbpThumbBtnVert,
        LunaPart::SbpArrowBtn,
    ];

    /// Corresponding section name in `luna.msstyles` `.ini` files.
    pub const fn ini_section(self) -> &'static str {
        match self {
            LunaPart::WpCaption => "Window.Caption",
            LunaPart::WpFrameLeft => "Window.FrameLeft",
            LunaPart::WpFrameRight => "Window.FrameRight",
            LunaPart::WpFrameBottom => "Window.FrameBottom",
            LunaPart::WpCloseButton => "Window.CloseButton",
            LunaPart::WpMinButton => "Window.MinButton",
            LunaPart::WpMaxButton => "Window.MaxButton",
            LunaPart::WpRestoreButton => "Window.RestoreButton",
            LunaPart::TbpBackgroundBottom => "TaskBar.BackgroundBottom",
            LunaPart::StartButton => "Start::Button",
            LunaPart::TnpBackground => "TrayNotifyHoriz::TrayNotify.Background",
            LunaPart::TbpTaskbandButton => "TaskBand::Toolbar.Button",
            LunaPart::BpPushButton => "Button.PushButton",
            LunaPart::HeaderItem => "Header.HeaderItem",
            LunaPart::EbpNormalGroupHead => "ExplorerBar.NormalGroupHead",
            LunaPart::EbpSpecialGroupHead => "ExplorerBar.SpecialGroupHead",
            LunaPart::TabpTabItem => "Tab.TabItem",
            LunaPart::SbpThumbBtnVert => "Scrollbar.ThumbBtnVert",
            LunaPart::SbpArrowBtn => "Scrollbar.ArrowBtn",
        }
    }
}

/// Interactive visual state for a `LunaPart`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LunaPartState {
    Normal,
    Hot,
    Pressed,
    Disabled,
    Inactive,
    Defaulted,
    Checked,
    CheckedHot,
}

/// A 9-slice RGBA32 sprite with exact `uxtheme` sizing and content margins.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LunaSprite {
    pub part: LunaPart,
    pub state: LunaPartState,
    pub scheme: LunaColorScheme,
    pub width: u32,
    pub height: u32,
    pub sizing_margins: Margins,
    pub content_margins: Margins,
    /// Row-major RGBA32 pixels (`width * height * 4` bytes).
    pub pixels: Vec<u8>,
}

impl LunaSprite {
    /// Read pixel `(x, y)` from the sprite, or `Rgba::TRANSPARENT` if out of bounds.
    pub fn pixel(&self, x: u32, y: u32) -> Rgba {
        if x >= self.width || y >= self.height {
            return Rgba::TRANSPARENT;
        }
        let idx = ((y * self.width + x) * 4) as usize;
        Rgba::new(
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        )
    }

    /// Returns `true` if the sprite contains at least one visible (alpha > 0) non-black pixel.
    pub fn is_non_blank(&self) -> bool {
        let mut i = 0;
        while i + 3 < self.pixels.len() {
            let a = self.pixels[i + 3];
            if a > 0 && (self.pixels[i] > 0 || self.pixels[i + 1] > 0 || self.pixels[i + 2] > 0) {
                return true;
            }
            i += 4;
        }
        false
    }

    /// Composite this sprite onto `dst` (RGBA32) at `(dst_x, dst_y)` with size
    /// `(out_w, out_h)` using 9-slice scaling defined by `self.sizing_margins`.
    #[allow(clippy::too_many_arguments)]
    pub fn blit_nine_slice(
        &self,
        dst: &mut [u8],
        dst_w: u32,
        dst_h: u32,
        dst_x: i32,
        dst_y: i32,
        out_w: u32,
        out_h: u32,
    ) {
        if self.width == 0 || self.height == 0 || out_w == 0 || out_h == 0 {
            return;
        }
        let ml = self.sizing_margins.left.min(self.width / 2).min(out_w / 2);
        let mr = self
            .sizing_margins
            .right
            .min(self.width.saturating_sub(ml))
            .min(out_w.saturating_sub(ml));
        let mt = self.sizing_margins.top.min(self.height / 2).min(out_h / 2);
        let mb = self
            .sizing_margins
            .bottom
            .min(self.height.saturating_sub(mt))
            .min(out_h.saturating_sub(mt));

        let src_mid_w = self.width.saturating_sub(ml + mr).max(1);
        let src_mid_h = self.height.saturating_sub(mt + mb).max(1);
        let dst_mid_w = out_w.saturating_sub(ml + mr).max(1);
        let dst_mid_h = out_h.saturating_sub(mt + mb).max(1);

        for oy in 0..out_h {
            let py = dst_y + oy as i32;
            if py < 0 || py >= dst_h as i32 {
                continue;
            }
            let sy = if oy < mt {
                oy
            } else if oy >= out_h - mb {
                self.height - (out_h - oy)
            } else {
                mt + ((oy - mt) * src_mid_h) / dst_mid_h
            }
            .min(self.height - 1);

            for ox in 0..out_w {
                let px = dst_x + ox as i32;
                if px < 0 || px >= dst_w as i32 {
                    continue;
                }
                let sx = if ox < ml {
                    ox
                } else if ox >= out_w - mr {
                    self.width - (out_w - ox)
                } else {
                    ml + ((ox - ml) * src_mid_w) / dst_mid_w
                }
                .min(self.width - 1);

                let sp = self.pixel(sx, sy);
                if sp.a == 0 {
                    continue;
                }
                let di = ((py as u32 * dst_w + px as u32) * 4) as usize;
                if di + 3 >= dst.len() {
                    continue;
                }
                if sp.a == 255 {
                    dst[di] = sp.r;
                    dst[di + 1] = sp.g;
                    dst[di + 2] = sp.b;
                    dst[di + 3] = 255;
                } else {
                    let a = sp.a as u32;
                    let inv = 255 - a;
                    dst[di] = ((sp.r as u32 * a + dst[di] as u32 * inv + 127) / 255) as u8;
                    dst[di + 1] = ((sp.g as u32 * a + dst[di + 1] as u32 * inv + 127) / 255) as u8;
                    dst[di + 2] = ((sp.b as u32 * a + dst[di + 2] as u32 * inv + 127) / 255) as u8;
                    dst[di + 3] = (a + (dst[di + 3] as u32 * inv + 127) / 255).min(255) as u8;
                }
            }
        }
    }
}

/// Generate a procedural 9-slice `LunaSprite` for the given color scheme, part, and state.
pub fn generate_sprite(
    scheme: LunaColorScheme,
    part: LunaPart,
    state: LunaPartState,
) -> LunaSprite {
    let m = LunaThemeMetrics::for_scheme(scheme);
    match part {
        LunaPart::WpCaption => gen_wp_caption(&m, state),
        LunaPart::WpFrameLeft => gen_wp_frame_side(&m, LunaPart::WpFrameLeft, state),
        LunaPart::WpFrameRight => gen_wp_frame_side(&m, LunaPart::WpFrameRight, state),
        LunaPart::WpFrameBottom => gen_wp_frame_bottom(&m, state),
        LunaPart::WpCloseButton => gen_caption_button(&m, LunaPart::WpCloseButton, state),
        LunaPart::WpMinButton => gen_caption_button(&m, LunaPart::WpMinButton, state),
        LunaPart::WpMaxButton => gen_caption_button(&m, LunaPart::WpMaxButton, state),
        LunaPart::WpRestoreButton => gen_caption_button(&m, LunaPart::WpRestoreButton, state),
        LunaPart::TbpBackgroundBottom => gen_taskbar_bg(&m, state),
        LunaPart::StartButton => gen_start_button(&m, state),
        LunaPart::TnpBackground => gen_tray_notify(&m, state),
        LunaPart::TbpTaskbandButton => gen_taskband_button(&m, state),
        LunaPart::BpPushButton => gen_push_button(&m, state),
        LunaPart::HeaderItem => gen_header_item(&m, state),
        LunaPart::EbpNormalGroupHead => gen_explorer_group_head(&m, false, state),
        LunaPart::EbpSpecialGroupHead => gen_explorer_group_head(&m, true, state),
        LunaPart::TabpTabItem => gen_tab_item(&m, state),
        LunaPart::SbpThumbBtnVert => gen_scroll_thumb_vert(&m, state),
        LunaPart::SbpArrowBtn => gen_scroll_arrow(&m, state),
    }
}

/// Generate the `Normal` state of all 19 procedural Luna parts for `scheme`.
pub fn generate_all_for_scheme(scheme: LunaColorScheme) -> Vec<LunaSprite> {
    LunaPart::ALL
        .iter()
        .map(|&part| generate_sprite(scheme, part, LunaPartState::Normal))
        .collect()
}

struct Canvas {
    w: u32,
    h: u32,
    pixels: Vec<u8>,
}

impl Canvas {
    fn new(w: u32, h: u32) -> Self {
        Self {
            w,
            h,
            pixels: vec![0u8; (w * h * 4) as usize],
        }
    }

    fn set(&mut self, x: u32, y: u32, c: Rgba) {
        if x >= self.w || y >= self.h {
            return;
        }
        let idx = ((y * self.w + x) * 4) as usize;
        self.pixels[idx] = c.r;
        self.pixels[idx + 1] = c.g;
        self.pixels[idx + 2] = c.b;
        self.pixels[idx + 3] = c.a;
    }

    fn set_rgb(&mut self, x: u32, y: u32, c: Rgb) {
        self.set(x, y, c.to_rgba(255));
    }

    fn fill_rect(&mut self, x0: u32, y0: u32, rw: u32, rh: u32, c: Rgba) {
        for y in y0..y0.saturating_add(rh).min(self.h) {
            for x in x0..x0.saturating_add(rw).min(self.w) {
                self.set(x, y, c);
            }
        }
    }

    fn into_sprite(
        self,
        part: LunaPart,
        state: LunaPartState,
        scheme: LunaColorScheme,
        sizing_margins: Margins,
        content_margins: Margins,
    ) -> LunaSprite {
        LunaSprite {
            part,
            state,
            scheme,
            width: self.w,
            height: self.h,
            sizing_margins,
            content_margins,
            pixels: self.pixels,
        }
    }
}

/// Returns `true` if `(x, y)` lies outside a circle of radius `r` tucked into
/// one of the top corners of a `w x h` rectangle.
fn outside_top_rounded_corner(x: u32, y: u32, w: u32, r: u32) -> bool {
    if r <= 1 || y >= r {
        return false;
    }
    let rad = r - 1;
    let dy = rad - y;
    if x < r {
        let dx = rad - x;
        dx * dx + dy * dy > rad * rad
    } else if x >= w.saturating_sub(r) {
        let dx = x - (w - r);
        dx * dx + dy * dy > rad * rad
    } else {
        false
    }
}

/// Returns `true` if `(x, y)` lies outside a `r`-pixel corner radius on any of the 4 corners.
fn outside_all_rounded_corners(x: u32, y: u32, w: u32, h: u32, r: u32) -> bool {
    if r <= 1 {
        return false;
    }
    if outside_top_rounded_corner(x, y, w, r) {
        return true;
    }
    let rad = r - 1;
    if y >= h.saturating_sub(r) {
        let dy = y - (h - r);
        if x < r {
            let dx = rad - x;
            return dx * dx + dy * dy > rad * rad;
        } else if x >= w.saturating_sub(r) {
            let dx = x - (w - r);
            return dx * dx + dy * dy > rad * rad;
        }
    }
    false
}

fn gen_wp_caption(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 80u32;
    let h = m.window.caption_height;
    let r = m.window.top_corner_radius;
    let inactive = matches!(state, LunaPartState::Inactive | LunaPartState::Disabled);
    let mut c = Canvas::new(w, h);

    for y in 0..h {
        let t = (y * 256) / h.saturating_sub(1).max(1);
        let grad = if inactive {
            sample_gradient(&m.window.inactive_caption_stops, t)
        } else {
            sample_gradient(&m.window.active_caption_stops, t)
        };
        let border = if inactive {
            m.window.inactive_border_outer
        } else {
            m.window.active_border_outer
        };

        for x in 0..w {
            if outside_top_rounded_corner(x, y, w, r) {
                continue;
            }
            let is_edge = y == 0
                || x == 0
                || x == w - 1
                || (y > 0 && outside_top_rounded_corner(x, y - 1, w, r))
                || (x > 0 && outside_top_rounded_corner(x - 1, y, w, r))
                || (x + 1 < w && outside_top_rounded_corner(x + 1, y, w, r));
            if is_edge {
                c.set_rgb(x, y, border);
            } else if y == 1 || y == 2 {
                // Bright glossy top rim highlight
                c.set_rgb(x, y, grad.lerp(Rgb::new(255, 255, 255), 80));
            } else if y == h - 1 {
                c.set_rgb(x, y, border.lerp(grad, 128));
            } else {
                c.set_rgb(x, y, grad);
            }
        }
    }

    c.into_sprite(
        LunaPart::WpCaption,
        state,
        m.scheme,
        m.window.caption_sizing_margins,
        m.window.caption_content_margins,
    )
}

fn gen_wp_frame_side(m: &LunaThemeMetrics, part: LunaPart, state: LunaPartState) -> LunaSprite {
    let w = if part == LunaPart::WpFrameLeft {
        m.window.border_left
    } else {
        m.window.border_right
    };
    let h = 32u32;
    let inactive = matches!(state, LunaPartState::Inactive | LunaPartState::Disabled);
    let outer = if inactive {
        m.window.inactive_border_outer
    } else {
        m.window.active_border_outer
    };
    let mid = if inactive {
        m.window.inactive_border_mid
    } else {
        m.window.active_border_mid
    };
    let inner = if inactive {
        m.window.inactive_border_mid.lerp(Rgb::new(255, 255, 255), 60)
    } else {
        m.window.active_border_inner
    };

    let mid_hi = mid.lerp(inner, 112);
    let cols = if part == LunaPart::WpFrameLeft {
        [outer, mid, mid_hi, inner]
    } else {
        [inner, mid_hi, mid, outer]
    };

    let mut c = Canvas::new(w, h);
    for y in 0..h {
        for x in 0..w {
            c.set_rgb(x, y, cols[(x as usize).min(3)]);
        }
    }

    c.into_sprite(
        part,
        state,
        m.scheme,
        m.window.frame_side_sizing_margins,
        Margins::new(0, 0, 0, 0),
    )
}

fn gen_wp_frame_bottom(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 32u32;
    let h = m.window.border_bottom;
    let inactive = matches!(state, LunaPartState::Inactive | LunaPartState::Disabled);
    let outer = if inactive {
        m.window.inactive_border_outer
    } else {
        m.window.active_border_outer
    };
    let mid = if inactive {
        m.window.inactive_border_mid
    } else {
        m.window.active_border_mid
    };
    let inner = if inactive {
        m.window.inactive_border_mid.lerp(Rgb::new(255, 255, 255), 60)
    } else {
        m.window.active_border_inner
    };
    let mid_hi = mid.lerp(inner, 112);
    let rows = [inner, mid_hi, mid, outer];

    let mut c = Canvas::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let color = if x == 0 || x == w - 1 {
                outer
            } else {
                rows[(y as usize).min(3)]
            };
            c.set_rgb(x, y, color);
        }
    }

    c.into_sprite(
        LunaPart::WpFrameBottom,
        state,
        m.scheme,
        m.window.frame_bottom_sizing_margins,
        Margins::new(0, 0, 0, 0),
    )
}

fn gen_caption_button(m: &LunaThemeMetrics, part: LunaPart, state: LunaPartState) -> LunaSprite {
    let w = m.window.button_width;
    let h = m.window.button_height;
    let is_close = part == LunaPart::WpCloseButton;

    let base_fill = match (is_close, state) {
        (true, LunaPartState::Hot) => m.window.close_btn_hot,
        (true, LunaPartState::Pressed) => m.window.close_btn_pressed,
        (true, LunaPartState::Inactive | LunaPartState::Disabled) => {
            m.window.close_btn_fill.lerp(Rgb::new(210, 210, 220), 110)
        }
        (true, _) => m.window.close_btn_fill,
        (false, LunaPartState::Hot) => m.window.caption_btn_hot,
        (false, LunaPartState::Pressed) => m.window.caption_btn_pressed,
        (false, LunaPartState::Inactive | LunaPartState::Disabled) => {
            m.window.caption_btn_fill.lerp(Rgb::new(210, 210, 220), 120)
        }
        (false, _) => m.window.caption_btn_fill,
    };

    let top_gloss = base_fill.lerp(Rgb::new(255, 255, 255), 115);
    let bottom_shade = base_fill.lerp(Rgb::new(0, 0, 0), 55);
    let white = Rgb::new(255, 255, 255);
    let rim_alpha = if matches!(state, LunaPartState::Inactive | LunaPartState::Disabled) {
        180
    } else {
        255
    };

    let mut c = Canvas::new(w, h);
    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let grad = top_gloss.lerp(bottom_shade, t);
        for x in 0..w {
            if outside_all_rounded_corners(x, y, w, h, 3) {
                continue;
            }
            let is_border = x == 0
                || x == w - 1
                || y == 0
                || y == h - 1
                || outside_all_rounded_corners(x.saturating_sub(1), y, w, h, 3)
                || outside_all_rounded_corners(x + 1, y, w, h, 3)
                || outside_all_rounded_corners(x, y.saturating_sub(1), w, h, 3)
                || outside_all_rounded_corners(x, y + 1, w, h, 3);
            if is_border {
                c.set(x, y, white.to_rgba(rim_alpha));
            } else {
                // Subtle upper-left specular dot typical of Luna buttons
                let dx = x.saturating_sub(3);
                let dy = y.saturating_sub(3);
                let gloss_boost = if dx * dx + dy * dy < 36 { 45 } else { 0 };
                c.set_rgb(x, y, grad.lerp(white, gloss_boost));
            }
        }
    }

    // Crisp 2px-thick white glyphs with 1px #0A1883 (scheme text_shadow) drop shadow
    // centered in the 21x21 glossy rounded-square button.
    let glyph_color = white.to_rgba(rim_alpha);
    let shadow_color = m.window.text_shadow.color.to_rgba(rim_alpha);
    let mut mask = [[false; 21]; 21];

    match part {
        LunaPart::WpCloseButton => {
            // 9x9 crisp 2px-thick X centered at (10, 10)
            for i in 0..9usize {
                let y1 = 6 + i;
                let x1 = 6 + i;
                let x2 = 14 - i;
                mask[y1][x1] = true;
                if x1 + 1 <= 15 {
                    mask[y1][x1 + 1] = true;
                }
                mask[y1][x2] = true;
                if x2 > 5 {
                    mask[y1][x2 - 1] = true;
                }
            }
        }
        LunaPart::WpMinButton => {
            // Crisp 8x3 minimize bar near bottom-left of center
            for y in 13..16 {
                for x in 6..14 {
                    mask[y][x] = true;
                }
            }
        }
        LunaPart::WpMaxButton => {
            // Crisp 11x9 window box with 3px top bar and 2px walls
            for x in 5..16 {
                mask[5][x] = true;
                mask[6][x] = true;
                mask[7][x] = true;
                mask[13][x] = true;
                mask[14][x] = true;
            }
            for y in 5..15 {
                mask[y][5] = true;
                mask[y][6] = true;
                mask[y][14] = true;
                mask[y][15] = true;
            }
        }
        LunaPart::WpRestoreButton => {
            // Back box (top-right): x in 8..=15, y in 4..=10 (2px top & right walls)
            for x in 8..=15 {
                mask[4][x] = true;
                mask[5][x] = true;
            }
            for y in 4..=10 {
                mask[y][14] = true;
                mask[y][15] = true;
            }
            mask[9][13] = true;
            mask[10][13] = true;
            // Front box (bottom-left): x in 5..=12, y in 8..=15 (2px top/bottom/side walls)
            for x in 5..=12 {
                mask[8][x] = true;
                mask[9][x] = true;
                mask[14][x] = true;
                mask[15][x] = true;
            }
            for y in 8..=15 {
                mask[y][5] = true;
                mask[y][6] = true;
                mask[y][11] = true;
                mask[y][12] = true;
            }
        }
        _ => {}
    }

    // Pass 1: 1px drop shadow at (+1, +1)
    for y in 0..20usize {
        for x in 0..20usize {
            if mask[y][x] && !mask[y + 1][x + 1] {
                c.set((x + 1) as u32, (y + 1) as u32, shadow_color);
            }
        }
    }
    // Pass 2: crisp 2px-thick white glyph
    for y in 0..21usize {
        for x in 0..21usize {
            if mask[y][x] {
                c.set(x as u32, y as u32, glyph_color);
            }
        }
    }

    c.into_sprite(
        part,
        state,
        m.scheme,
        m.window.button_sizing_margins,
        m.window.button_content_margins,
    )
}

fn gen_taskbar_bg(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 16u32;
    let h = m.taskbar.height;
    let mut c = Canvas::new(w, h);
    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let color = if y == 0 {
            m.taskbar.top_edge
        } else if y == 1 || y == 2 {
            m.taskbar.top_highlight
        } else if y == h - 1 {
            m.taskbar.bottom_shadow
        } else {
            sample_gradient(&m.taskbar.stops, t)
        };
        for x in 0..w {
            c.set_rgb(x, y, color);
        }
    }

    c.into_sprite(
        LunaPart::TbpBackgroundBottom,
        state,
        m.scheme,
        m.taskbar.sizing_margins,
        Margins::new(0, 0, 0, 0),
    )
}

fn gen_start_button(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = m.start_button.width;
    let h = m.start_button.height;
    let r = m.start_button.right_corner_radius;
    let sb = &m.start_button;

    let (g_top, g_mid, g_bot) = match state {
        LunaPartState::Hot => (sb.hot_top, sb.grad_top, sb.hot_bottom),
        LunaPartState::Pressed | LunaPartState::Checked => {
            (sb.pressed_top, sb.pressed_bottom, sb.bottom_bevel)
        }
        _ => (sb.grad_top, sb.grad_mid, sb.grad_bottom),
    };
    let stops = [
        GradientStop::new(0, sb.top_specular),
        GradientStop::new(36, g_top),
        GradientStop::new(140, g_mid),
        GradientStop::new(230, g_bot),
        GradientStop::new(256, sb.bottom_bevel),
    ];

    let outside_start_pill = |px: u32, py: u32| -> bool {
        if r <= 1 || px < w.saturating_sub(r) {
            return false;
        }
        let rad = r - 1;
        let dx = px - (w - r);
        if py < r {
            let dy = rad - py;
            dx * dx + dy * dy > rad * rad
        } else if py >= h.saturating_sub(r) {
            let dy = py - (h - r);
            dx * dx + dy * dy > rad * rad
        } else {
            false
        }
    };

    let mut c = Canvas::new(w, h);
    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let row_col = sample_gradient(&stops, t);
        for x in 0..w {
            // Rounded right pill (right top & right bottom corners transparent)
            if outside_start_pill(x, y) {
                continue;
            }
            let on_right_curve = x == w - 1
                || (x + 1 < w && outside_start_pill(x + 1, y))
                || (y > 0 && outside_start_pill(x, y - 1))
                || (y + 1 < h && outside_start_pill(x, y + 1));
            let col = if y == 0 {
                sb.top_specular
            } else if y == h - 1 || on_right_curve {
                sb.bottom_bevel
            } else {
                row_col
            };
            c.set_rgb(x, y, col);
        }
    }

    // 4-color Windows XP flag at (10..26, 7..23)
    c.fill_rect(10, 8, 6, 6, sb.flag_red.to_rgba(255));
    c.fill_rect(17, 9, 6, 6, sb.flag_green.to_rgba(255));
    c.fill_rect(10, 15, 6, 6, sb.flag_blue.to_rgba(255));
    c.fill_rect(17, 16, 6, 6, sb.flag_yellow.to_rgba(255));

    c.into_sprite(
        LunaPart::StartButton,
        state,
        m.scheme,
        sb.sizing_margins,
        sb.content_margins,
    )
}

fn gen_tray_notify(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 64u32;
    let h = m.tray_notify.height;
    let tn = &m.tray_notify;
    let mut c = Canvas::new(w, h);

    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let body = if y == 0 || y == 1 {
            tn.top_highlight
        } else {
            tn.grad_top.lerp(tn.grad_bottom, t)
        };
        for x in 0..w {
            if x == 0 {
                c.set_rgb(x, y, tn.left_divider);
            } else if x == 1 {
                c.set_rgb(x, y, tn.top_highlight);
            } else {
                c.set_rgb(x, y, body);
            }
        }
    }

    // Subtle circular chevron button on the left side of tray notify
    let cx = 10u32;
    let cy = h / 2;
    for i in 0..4u32 {
        c.set_rgb(cx - i, cy - i, tn.chevron_color);
        c.set_rgb(cx - i, cy + i, tn.chevron_color);
    }

    c.into_sprite(
        LunaPart::TnpBackground,
        state,
        m.scheme,
        tn.sizing_margins,
        tn.content_margins,
    )
}

fn gen_taskband_button(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 48u32;
    let h = 26u32;
    let fill = match state {
        LunaPartState::Hot | LunaPartState::CheckedHot => m.taskbar.taskband_btn_hot,
        LunaPartState::Pressed | LunaPartState::Checked => m.taskbar.taskband_btn_pressed,
        _ => m.taskbar.taskband_btn_fill,
    };
    let top = fill.lerp(Rgb::new(255, 255, 255), 75);
    let bot = fill.lerp(Rgb::new(0, 0, 0), 35);
    let border = m.taskbar.taskband_btn_border;

    let mut c = Canvas::new(w, h);
    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let grad = top.lerp(bot, t);
        for x in 0..w {
            if outside_all_rounded_corners(x, y, w, h, 3) {
                continue;
            }
            let is_border = x == 0
                || x == w - 1
                || y == 0
                || y == h - 1
                || outside_all_rounded_corners(x.saturating_sub(1), y, w, h, 3)
                || outside_all_rounded_corners(x + 1, y, w, h, 3)
                || outside_all_rounded_corners(x, y.saturating_sub(1), w, h, 3)
                || outside_all_rounded_corners(x, y + 1, w, h, 3);
            c.set_rgb(x, y, if is_border { border } else { grad });
        }
    }

    c.into_sprite(
        LunaPart::TbpTaskbandButton,
        state,
        m.scheme,
        m.taskbar.taskband_btn_sizing_margins,
        m.taskbar.taskband_btn_content_margins,
    )
}

fn gen_push_button(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 32u32;
    let h = 23u32;
    let ctrl = &m.controls;
    let top = Rgb::new(255, 255, 255);
    let bot = match state {
        LunaPartState::Pressed => ctrl.pushbutton_fill.lerp(Rgb::new(190, 188, 175), 140),
        LunaPartState::Disabled => ctrl.pushbutton_fill,
        _ => ctrl.pushbutton_fill.lerp(Rgb::new(214, 208, 197), 120),
    };
    let border = if matches!(state, LunaPartState::Disabled) {
        m.sys_colors.btn_shadow
    } else {
        ctrl.pushbutton_border
    };
    let inner_ring = match state {
        LunaPartState::Hot => Some(ctrl.pushbutton_hover_accent),
        LunaPartState::Defaulted => Some(ctrl.pushbutton_default_accent),
        _ => None,
    };

    let mut c = Canvas::new(w, h);
    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let grad = top.lerp(bot, t);
        for x in 0..w {
            if outside_all_rounded_corners(x, y, w, h, 3) {
                continue;
            }
            let is_border = x == 0
                || x == w - 1
                || y == 0
                || y == h - 1
                || outside_all_rounded_corners(x.saturating_sub(1), y, w, h, 3)
                || outside_all_rounded_corners(x + 1, y, w, h, 3)
                || outside_all_rounded_corners(x, y.saturating_sub(1), w, h, 3)
                || outside_all_rounded_corners(x, y + 1, w, h, 3);
            if is_border {
                c.set_rgb(x, y, border);
            } else if let Some(accent) = inner_ring {
                if x == 1 || x == w - 2 || y == 1 || y == h - 2 {
                    c.set_rgb(x, y, accent);
                } else {
                    c.set_rgb(x, y, grad);
                }
            } else {
                c.set_rgb(x, y, grad);
            }
        }
    }

    c.into_sprite(
        LunaPart::BpPushButton,
        state,
        m.scheme,
        ctrl.pushbutton_sizing_margins,
        ctrl.pushbutton_content_margins,
    )
}

fn gen_header_item(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 32u32;
    let h = 22u32;
    let ctrl = &m.controls;
    let top = ctrl.header_fill;
    let bot = ctrl.header_fill.lerp(m.sys_colors.btn_shadow, 60);
    let mut c = Canvas::new(w, h);

    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let grad = top.lerp(bot, t);
        for x in 0..w {
            if x == w - 1 {
                c.set_rgb(x, y, m.sys_colors.btn_shadow);
            } else if y >= h - 3 && matches!(state, LunaPartState::Hot) {
                c.set_rgb(x, y, ctrl.header_hover_accent);
            } else if y == h - 1 {
                c.set_rgb(x, y, m.sys_colors.btn_shadow);
            } else {
                c.set_rgb(x, y, grad);
            }
        }
    }

    c.into_sprite(
        LunaPart::HeaderItem,
        state,
        m.scheme,
        ctrl.header_sizing_margins,
        ctrl.header_content_margins,
    )
}

fn gen_explorer_group_head(
    m: &LunaThemeMetrics,
    special: bool,
    state: LunaPartState,
) -> LunaSprite {
    let w = 160u32;
    let h = 25u32;
    let eb = &m.explorer_bar;
    let (left_col, right_col, sizing, content, part) = if special {
        (
            eb.special_head_left,
            eb.special_head_right,
            eb.special_head_sizing_margins,
            eb.special_head_content_margins,
            LunaPart::EbpSpecialGroupHead,
        )
    } else {
        (
            eb.normal_head_left,
            eb.normal_head_right,
            eb.normal_head_sizing_margins,
            eb.normal_head_content_margins,
            LunaPart::EbpNormalGroupHead,
        )
    };

    let mut c = Canvas::new(w, h);
    for y in 0..h {
        for x in 0..w {
            if outside_top_rounded_corner(x, y, w, 4) {
                continue;
            }
            let t = (x * 256) / (w - 1);
            let mut col = left_col.lerp(right_col, t);
            if matches!(state, LunaPartState::Hot) {
                col = col.lerp(Rgb::new(255, 255, 255), 35);
            }
            c.set_rgb(x, y, col);
        }
    }

    // Circular expand/collapse chevron button at right end (cx = w - 13, cy = 12, r = 7)
    let cx = w - 13;
    let cy = h / 2;
    let btn_bg = if special {
        eb.special_head_right.lerp(Rgb::new(255, 255, 255), 40)
    } else {
        Rgb::new(255, 255, 255)
    };
    let chevron = if special {
        Rgb::new(255, 255, 255)
    } else {
        eb.normal_head_text
    };
    for dy in -7i32..=7 {
        for dx in -7i32..=7 {
            let d2 = dx * dx + dy * dy;
            if d2 <= 49 {
                let px = (cx as i32 + dx) as u32;
                let py = (cy as i32 + dy) as u32;
                if d2 >= 36 {
                    c.set_rgb(px, py, chevron);
                } else {
                    c.set_rgb(px, py, btn_bg);
                }
            }
        }
    }
    // Up-pointing double chevron inside circle
    for i in 0..3u32 {
        c.set_rgb(cx - i, cy - 2 + i, chevron);
        c.set_rgb(cx + i, cy - 2 + i, chevron);
        c.set_rgb(cx - i, cy + 1 + i, chevron);
        c.set_rgb(cx + i, cy + 1 + i, chevron);
    }

    c.into_sprite(part, state, m.scheme, sizing, content)
}

fn gen_tab_item(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = 32u32;
    let h = 22u32;
    let ctrl = &m.controls;
    let mut c = Canvas::new(w, h);

    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let grad = Rgb::new(255, 255, 255).lerp(ctrl.tab_fill, t);
        for x in 0..w {
            if outside_top_rounded_corner(x, y, w, 3) {
                continue;
            }
            let is_border = y == 0
                || x == 0
                || x == w - 1
                || (y > 0 && outside_top_rounded_corner(x, y - 1, w, 3))
                || (x > 0 && outside_top_rounded_corner(x - 1, y, w, 3))
                || (x + 1 < w && outside_top_rounded_corner(x + 1, y, w, 3));
            if is_border {
                c.set_rgb(x, y, ctrl.tab_border);
            } else if (y == 1 || y == 2) && matches!(state, LunaPartState::Hot) {
                c.set_rgb(x, y, ctrl.tab_hover_accent);
            } else {
                c.set_rgb(x, y, grad);
            }
        }
    }

    c.into_sprite(
        LunaPart::TabpTabItem,
        state,
        m.scheme,
        ctrl.tab_sizing_margins,
        ctrl.tab_content_margins,
    )
}

fn gen_scroll_thumb_vert(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = m.sys_metrics.scrollbar_width;
    let h = 32u32;
    let ctrl = &m.controls;
    let fill = match state {
        LunaPartState::Hot => ctrl.scroll_thumb_hot,
        LunaPartState::Pressed => ctrl.scroll_thumb_fill.lerp(Rgb::new(0, 0, 0), 40),
        _ => ctrl.scroll_thumb_fill,
    };
    let border = fill.lerp(Rgb::new(60, 85, 140), 120);
    let mut c = Canvas::new(w, h);

    for y in 0..h {
        for x in 0..w {
            if outside_all_rounded_corners(x, y, w, h, 2) {
                continue;
            }
            let is_border = x == 0
                || x == w - 1
                || y == 0
                || y == h - 1
                || outside_all_rounded_corners(x.saturating_sub(1), y, w, h, 3)
                || outside_all_rounded_corners(x + 1, y, w, h, 3)
                || outside_all_rounded_corners(x, y.saturating_sub(1), w, h, 3)
                || outside_all_rounded_corners(x, y + 1, w, h, 3);
            if is_border {
                c.set_rgb(x, y, border);
            } else {
                let t = (x * 256) / (w - 1);
                let col = Rgb::new(255, 255, 255).lerp(fill, t);
                c.set_rgb(x, y, col);
            }
        }
    }

    // 3 centered horizontal grip bars
    let mid = h / 2;
    for row in [mid - 3, mid, mid + 3] {
        for x in 4..w.saturating_sub(4) {
            c.set_rgb(x, row, border);
            c.set_rgb(x, row + 1, Rgb::new(255, 255, 255));
        }
    }

    c.into_sprite(
        LunaPart::SbpThumbBtnVert,
        state,
        m.scheme,
        ctrl.scroll_thumb_sizing_margins,
        ctrl.scroll_thumb_content_margins,
    )
}

fn gen_scroll_arrow(m: &LunaThemeMetrics, state: LunaPartState) -> LunaSprite {
    let w = m.sys_metrics.scrollbar_width;
    let h = m.sys_metrics.scrollbar_height;
    let ctrl = &m.controls;
    let fill = match state {
        LunaPartState::Hot => ctrl.scroll_thumb_hot,
        LunaPartState::Pressed => ctrl.scroll_arrow_fill.lerp(Rgb::new(0, 0, 0), 40),
        _ => ctrl.scroll_arrow_fill,
    };
    let border = fill.lerp(Rgb::new(60, 85, 140), 120);
    let arrow = Rgb::new(77, 97, 133);
    let mut c = Canvas::new(w, h);

    for y in 0..h {
        let t = (y * 256) / (h - 1);
        let grad = Rgb::new(255, 255, 255).lerp(fill, t);
        for x in 0..w {
            if outside_all_rounded_corners(x, y, w, h, 2) {
                continue;
            }
            let is_border = x == 0
                || x == w - 1
                || y == 0
                || y == h - 1
                || outside_all_rounded_corners(x.saturating_sub(1), y, w, h, 3)
                || outside_all_rounded_corners(x + 1, y, w, h, 3)
                || outside_all_rounded_corners(x, y.saturating_sub(1), w, h, 3)
                || outside_all_rounded_corners(x, y + 1, w, h, 3);
            if is_border {
                c.set_rgb(x, y, border);
            } else {
                c.set_rgb(x, y, grad);
            }
        }
    }

    // Centered up-arrow triangle
    let cx = w / 2;
    let top_y = h / 2 - 2;
    for row in 0..4u32 {
        for dx in 0..=row {
            c.set_rgb(cx - dx, top_y + row, arrow);
            c.set_rgb(cx + dx, top_y + row, arrow);
        }
    }

    c.into_sprite(
        LunaPart::SbpArrowBtn,
        state,
        m.scheme,
        ctrl.scroll_arrow_sizing_margins,
        ctrl.scroll_arrow_content_margins,
    )
}
