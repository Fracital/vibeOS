//! 1:1 pixel-exact Windows `uDWM.dll` / `dwmcore.dll` window frame renderer.
//!
//! Supports:
//! - Windows 7 Aero Glass: `7px` rounded top corners, 3-layer border (outer
//!   `rgba(0,0,0,0.55)`, middle specular `rgba(255,255,255,0.65)`, inner client
//!   inset `rgba(0,0,0,0.35)`), soft white caption text halo, joined
//!   `29/27/49 x 20 px` glass caption button pill (`border-radius: 0 0 4px 4px`)
//!   with cyan Min/Max hover bloom and crimson Close glow.
//! - Windows 11 Mica: `8px` rounded corners, `1px` specular top rim,
//!   wallpaper-sampled Mica backdrop tint, and `46 x 32 px` caption buttons
//!   with `#e81123` Close hover.
//! - Windows 10 Acrylic: luminosity + procedural grain backdrop, `1px` accent
//!   border, and `46 x 32 px` caption buttons with `#e81123` Close hover.
//! - Classic Win32 fallback frame.
//!
//! All renderers accept an optional `dirty: Option<Rect>` for bit-exact partial
//! dirty-rect recomposition.

use super::aero_blur::{
    BlurScratch, ColorizationParams, Rect, Rgba8, Surface, apply_win7_aero_glass_pixel,
    apply_win10_acrylic_pixel, apply_win11_mica_pixel, box_blur_3pass_dirty,
};

/// Active DWM visual style profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwmStyle {
    AeroGlass7,
    Acrylic10,
    Mica11,
    Classic,
}

/// Interactive state of a caption button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ButtonState {
    #[default]
    Normal,
    Hover,
    Pressed,
    Disabled,
}

/// Caption button identifier used for hit-testing and mouseup-only activation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CaptionButtonId {
    Minimize,
    Maximize,
    Close,
}

/// Window action emitted only on mouseup inside the captured caption button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CaptionButtonAction {
    Minimize,
    Maximize,
    Restore,
    Close,
}

/// Caption button states for Minimize, Maximize/Restore, and Close.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CaptionButtonStates {
    pub minimize: ButtonState,
    pub maximize: ButtonState,
    pub close: ButtonState,
}

impl CaptionButtonStates {
    #[inline]
    pub const fn get(&self, id: CaptionButtonId) -> ButtonState {
        match id {
            CaptionButtonId::Minimize => self.minimize,
            CaptionButtonId::Maximize => self.maximize,
            CaptionButtonId::Close => self.close,
        }
    }

    #[inline]
    pub fn set(&mut self, id: CaptionButtonId, state: ButtonState) {
        match id {
            CaptionButtonId::Minimize => self.minimize = state,
            CaptionButtonId::Maximize => self.maximize = state,
            CaptionButtonId::Close => self.close = state,
        }
    }
}

/// Era-agnostic caption button interaction controller implementing standard Win32
/// mouseup-only activation, drag-out cancel, re-entry restore, and Disabled guards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CaptionButtonController {
    pub states: CaptionButtonStates,
    pub captured: Option<CaptionButtonId>,
    pub hovered: Option<CaptionButtonId>,
}

impl CaptionButtonController {
    pub const fn new() -> Self {
        Self {
            states: CaptionButtonStates {
                minimize: ButtonState::Normal,
                maximize: ButtonState::Normal,
                close: ButtonState::Normal,
            },
            captured: None,
            hovered: None,
        }
    }

    /// Enable or disable a caption button. Disabling clears capture/hover for that button.
    pub fn set_disabled(&mut self, id: CaptionButtonId, disabled: bool) {
        if disabled {
            self.states.set(id, ButtonState::Disabled);
            if self.captured == Some(id) {
                self.captured = None;
            }
            if self.hovered == Some(id) {
                self.hovered = None;
            }
        } else if self.states.get(id) == ButtonState::Disabled {
            self.states.set(id, ButtonState::Normal);
        }
    }

    fn sync_visuals(&mut self) -> bool {
        let prev = self.states;
        for id in [
            CaptionButtonId::Minimize,
            CaptionButtonId::Maximize,
            CaptionButtonId::Close,
        ] {
            if self.states.get(id) == ButtonState::Disabled {
                continue;
            }
            let next = if let Some(cap) = self.captured {
                if cap == id && self.hovered == Some(id) {
                    ButtonState::Pressed
                } else {
                    ButtonState::Normal
                }
            } else if self.hovered == Some(id) {
                ButtonState::Hover
            } else {
                ButtonState::Normal
            };
            self.states.set(id, next);
        }
        self.states != prev
    }

    /// Update hover/drag state when the pointer moves. Returns `true` if visual states changed.
    pub fn on_mouse_move(&mut self, hit: Option<CaptionButtonId>) -> bool {
        self.hovered = hit.filter(|&id| self.states.get(id) != ButtonState::Disabled);
        self.sync_visuals()
    }

    /// Press left mouse button on `hit`. Sets `Pressed` and captures the button without
    /// firing any action on mousedown (always returns `None`).
    pub fn on_mouse_down(&mut self, hit: Option<CaptionButtonId>) -> Option<CaptionButtonAction> {
        let valid = hit.filter(|&id| self.states.get(id) != ButtonState::Disabled);
        self.hovered = valid;
        self.captured = valid;
        self.sync_visuals();
        None
    }

    /// Release left mouse button on `hit`. Fires the action ONLY if the pointer is still
    /// inside the same enabled button that was captured on mousedown.
    pub fn on_mouse_up(
        &mut self,
        hit: Option<CaptionButtonId>,
        maximized: bool,
    ) -> Option<CaptionButtonAction> {
        let cap = self.captured.take();
        let valid_hit = hit.filter(|&id| self.states.get(id) != ButtonState::Disabled);
        self.hovered = valid_hit;
        self.sync_visuals();

        match (cap, valid_hit) {
            (Some(c), Some(h)) if c == h => Some(match c {
                CaptionButtonId::Minimize => CaptionButtonAction::Minimize,
                CaptionButtonId::Maximize => {
                    if maximized {
                        CaptionButtonAction::Restore
                    } else {
                        CaptionButtonAction::Maximize
                    }
                }
                CaptionButtonId::Close => CaptionButtonAction::Close,
            }),
            _ => None,
        }
    }

    /// Pointer left the window frame. Cancels hover and visual Pressed state (preserving Disabled).
    pub fn on_mouse_leave(&mut self) -> bool {
        self.hovered = None;
        self.sync_visuals()
    }
}

/// Window frame specification passed to `uDWM` frame renderers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowFrameSpec {
    /// Outer window bounds in desktop surface coordinates.
    pub bounds: Rect,
    /// Whether the window is the foreground active window.
    pub active: bool,
    /// Maximized windows square off rounded corners.
    pub maximized: bool,
    /// Whether Minimize and Maximize buttons are shown.
    pub has_minimize: bool,
    pub has_maximize: bool,
    /// Per-button hover/pressed states.
    pub buttons: CaptionButtonStates,
    /// Pixel width of the titlebar caption text (drives Win 7 white glow halo).
    pub title_width: u32,
    /// Dark mode flag for Windows 10 Acrylic and Windows 11 Mica.
    pub dark_mode: bool,
    /// DWM colorization / afterglow / blur balance parameters.
    pub colorization: ColorizationParams,
}

impl WindowFrameSpec {
    pub fn win7_default(bounds: Rect, active: bool) -> Self {
        Self {
            bounds,
            active,
            maximized: false,
            has_minimize: true,
            has_maximize: true,
            buttons: CaptionButtonStates::default(),
            title_width: 140,
            dark_mode: false,
            colorization: if active {
                ColorizationParams::win7_sky_active()
            } else {
                ColorizationParams::win7_sky_inactive()
            },
        }
    }

    pub fn win11_mica(bounds: Rect, active: bool, dark_mode: bool) -> Self {
        Self {
            bounds,
            active,
            maximized: false,
            has_minimize: true,
            has_maximize: true,
            buttons: CaptionButtonStates::default(),
            title_width: 140,
            dark_mode,
            colorization: if dark_mode {
                ColorizationParams::win11_mica_dark()
            } else {
                ColorizationParams::win11_mica_light()
            },
        }
    }

    pub fn win10_acrylic(bounds: Rect, active: bool, dark_mode: bool) -> Self {
        Self {
            bounds,
            active,
            maximized: false,
            has_minimize: true,
            has_maximize: true,
            buttons: CaptionButtonStates::default(),
            title_width: 140,
            dark_mode,
            colorization: if dark_mode {
                ColorizationParams::win10_acrylic_dark()
            } else {
                ColorizationParams::win10_acrylic_light()
            },
        }
    }
}

/// Exact pixel geometry computed for a window frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameMetrics {
    pub corner_radius_top: u32,
    pub corner_radius_bottom: u32,
    pub border_left: u32,
    pub border_right: u32,
    pub border_bottom: u32,
    pub titlebar_height: u32,
    pub client_rect: Rect,
    pub min_btn: Rect,
    pub max_btn: Rect,
    pub close_btn: Rect,
    pub caption_pill: Rect,
}

impl FrameMetrics {
    /// Compute exact per-style `uDWM` frame and caption button geometry.
    pub fn for_style(style: DwmStyle, bounds: Rect, maximized: bool) -> Self {
        match style {
            DwmStyle::AeroGlass7 => {
                let border = if maximized { 0 } else { 8 };
                let titlebar_h = 30i32;
                let pill_h = 20i32;
                let close_w = 49i32;
                let max_w = 27i32;
                let min_w = 29i32;
                let right_inset = if maximized { 0 } else { 7 };
                let top_inset = 1i32;

                let close_x = bounds.right() - right_inset - close_w;
                let max_x = close_x - max_w;
                let min_x = max_x - min_w;
                let btn_y = bounds.y + top_inset;

                let close_btn = Rect::new(close_x, btn_y, close_w, pill_h);
                let max_btn = Rect::new(max_x, btn_y, max_w, pill_h);
                let min_btn = Rect::new(min_x, btn_y, min_w, pill_h);
                let caption_pill = Rect::new(min_x, btn_y, min_w + max_w + close_w, pill_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - titlebar_h - border).max(0),
                );

                Self {
                    corner_radius_top: if maximized { 0 } else { 7 },
                    corner_radius_bottom: 0,
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
            DwmStyle::Mica11 => {
                let border = if maximized { 0 } else { 1 };
                let titlebar_h = 32i32;
                let btn_w = 46i32;
                let btn_h = titlebar_h - border;
                let close_x = bounds.right() - border - btn_w;
                let max_x = close_x - btn_w;
                let min_x = max_x - btn_w;
                let btn_y = bounds.y + border;

                let close_btn = Rect::new(close_x, btn_y, btn_w, btn_h);
                let max_btn = Rect::new(max_x, btn_y, btn_w, btn_h);
                let min_btn = Rect::new(min_x, btn_y, btn_w, btn_h);
                let caption_pill = Rect::new(min_x, btn_y, btn_w * 3, btn_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - titlebar_h - border).max(0),
                );

                Self {
                    corner_radius_top: if maximized { 0 } else { 8 },
                    corner_radius_bottom: if maximized { 0 } else { 8 },
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
            DwmStyle::Acrylic10 => {
                let border = if maximized { 0 } else { 1 };
                let titlebar_h = 32i32;
                let btn_w = 46i32;
                let btn_h = titlebar_h - border;
                let close_x = bounds.right() - border - btn_w;
                let max_x = close_x - btn_w;
                let min_x = max_x - btn_w;
                let btn_y = bounds.y + border;

                let close_btn = Rect::new(close_x, btn_y, btn_w, btn_h);
                let max_btn = Rect::new(max_x, btn_y, btn_w, btn_h);
                let min_btn = Rect::new(min_x, btn_y, btn_w, btn_h);
                let caption_pill = Rect::new(min_x, btn_y, btn_w * 3, btn_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - titlebar_h - border).max(0),
                );

                Self {
                    corner_radius_top: 0,
                    corner_radius_bottom: 0,
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
            DwmStyle::Classic => {
                // Exact Win95/98/ME/NT4/2000 metrics verified from NT5.1 caption.c:
                // SM_CXSIZEFRAME = 4px (2px EDGE_RAISED + 2px COLOR_ACTIVEBORDER),
                // SM_CYCAPTION = 19px (18px caption bar + 1px gap),
                // 16x14 DrawFrameControl buttons with 2px gap before Close and 0px between Min/Max.
                let border = if maximized { 0 } else { 4 };
                let titlebar_h = 19i32;
                let btn_w = 16i32;
                let btn_h = 14i32;
                let btn_y = bounds.y + border + 2;
                let close_x = bounds.right() - border - 2 - btn_w;
                let max_x = close_x - 2 - btn_w;
                let min_x = max_x - btn_w;

                let close_btn = Rect::new(close_x, btn_y, btn_w, btn_h);
                let max_btn = Rect::new(max_x, btn_y, btn_w, btn_h);
                let min_btn = Rect::new(min_x, btn_y, btn_w, btn_h);
                let caption_pill = Rect::new(min_x, btn_y, close_btn.right() - min_x, btn_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + border + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - border * 2 - titlebar_h).max(0),
                );

                Self {
                    corner_radius_top: 0,
                    corner_radius_bottom: 0,
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
        }
    }

    /// Exact 16x16 titlebar icon rectangle for the given [`DwmStyle`].
    pub const fn icon_rect(style: DwmStyle, bounds: Rect, maximized: bool) -> Rect {
        match style {
            DwmStyle::Classic => {
                let border = if maximized { 0 } else { 4 };
                Rect::new(bounds.x + border + 2, bounds.y + border + 1, 16, 16)
            }
            DwmStyle::AeroGlass7 => {
                let border = if maximized { 0 } else { 8 };
                let cap_h = if maximized { 22 } else { 29 };
                Rect::new(bounds.x + border + 2, bounds.y + (cap_h - 16) / 2, 16, 16)
            }
            DwmStyle::Acrylic10 | DwmStyle::Mica11 => Rect::new(bounds.x + 8, bounds.y + 8, 16, 16),
        }
    }

    /// Exact caption button hit-testing in desktop surface coordinates.
    pub fn hit_test_caption_button(
        &self,
        x: i32,
        y: i32,
        has_minimize: bool,
        has_maximize: bool,
    ) -> Option<CaptionButtonId> {
        if self.close_btn.contains(x, y) {
            Some(CaptionButtonId::Close)
        } else if has_maximize && self.max_btn.contains(x, y) {
            Some(CaptionButtonId::Maximize)
        } else if has_minimize && self.min_btn.contains(x, y) {
            Some(CaptionButtonId::Minimize)
        } else {
            None
        }
    }
}

/// Exact Windows 3.1 window frame geometry (`border = 3px`, `caption_h = 18px`,
/// `18x18` system menu box + `18x18` minimize and maximize buttons).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win31FrameMetrics {
    pub border: i32,
    pub caption_height: i32,
    pub sysmenu_btn: Rect,
    pub min_btn: Rect,
    pub max_btn: Rect,
    pub caption_rect: Rect,
    pub client_rect: Rect,
}

impl Win31FrameMetrics {
    pub const fn compute(bounds: Rect, maximized: bool) -> Self {
        let border = if maximized { 0 } else { 3 };
        let caption_height = 18;
        let inner_x = bounds.x + border;
        let inner_y = bounds.y + border;
        let inner_r = bounds.x + bounds.w - border;
        let sysmenu_btn = Rect::new(inner_x, inner_y, 18, 18);
        let max_btn = Rect::new(inner_r - 18, inner_y, 18, 18);
        let min_btn = Rect::new(inner_r - 36, inner_y, 18, 18);
        let caption_rect = Rect::new(
            inner_x + 18,
            inner_y,
            if bounds.w - border * 2 - 54 > 0 {
                bounds.w - border * 2 - 54
            } else {
                0
            },
            caption_height,
        );
        let client_rect = Rect::new(
            inner_x,
            inner_y + caption_height + 1,
            if bounds.w - border * 2 > 0 {
                bounds.w - border * 2
            } else {
                0
            },
            if bounds.h - border * 2 - caption_height - 1 > 0 {
                bounds.h - border * 2 - caption_height - 1
            } else {
                0
            },
        );
        Self {
            border,
            caption_height,
            sysmenu_btn,
            min_btn,
            max_btn,
            caption_rect,
            client_rect,
        }
    }

    /// Exact Windows 3.1 caption button hit-testing (`min_btn`, `max_btn`).
    pub fn hit_test_caption_button(
        &self,
        x: i32,
        y: i32,
        has_minimize: bool,
        has_maximize: bool,
    ) -> Option<CaptionButtonId> {
        if has_maximize && self.max_btn.contains(x, y) {
            Some(CaptionButtonId::Maximize)
        } else if has_minimize && self.min_btn.contains(x, y) {
            Some(CaptionButtonId::Minimize)
        } else {
            None
        }
    }
}

/// Signed distance to a rounded rectangle with independent top and bottom corner radii.
/// Negative values are inside the shape, positive values are outside.
#[inline]
fn rounded_rect_sdf(px: f32, py: f32, w: f32, h: f32, r_top: f32, r_bottom: f32) -> f32 {
    let cx = px - w * 0.5;
    let cy = py - h * 0.5;
    let r = if cy < 0.0 { r_top } else { r_bottom };
    let qx = cx.abs() - (w * 0.5 - r);
    let qy = cy.abs() - (h * 0.5 - r);
    let out_dist = qx.max(0.0).hypot(qy.max(0.0));
    let in_dist = qx.max(qy).min(0.0);
    out_dist + in_dist - r
}

/// Convert signed distance to anti-aliased pixel coverage in `[0.0, 1.0]`.
#[inline]
fn sdf_coverage(sdf: f32) -> f32 {
    (0.5 - sdf).clamp(0.0, 1.0)
}

/// Compute a 1px ring coverage around a given inward inset `inset_px` from the rounded boundary.
#[inline]
fn sdf_ring_coverage(sdf: f32, inset_px: f32) -> f32 {
    // Band spans [-(inset_px + 1.0), -inset_px] in signed distance.
    let outer = (0.5 - (sdf + inset_px)).clamp(0.0, 1.0);
    let inner = (0.5 - (sdf + inset_px + 1.0)).clamp(0.0, 1.0);
    (outer - inner).clamp(0.0, 1.0)
}

/// Pixel-exact 9x9 Marlett bitmap glyphs for Classic Win95/98/ME/NT4/2000
/// `DrawFrameControl` caption buttons (never thin hand-drawn lines).
const MARLETT_MIN_9X9: [u16; 9] = [
    0b0_0000_0000,
    0b0_0000_0000,
    0b0_0000_0000,
    0b0_0000_0000,
    0b0_0000_0000,
    0b0_0000_0000,
    0b0_0000_0000,
    0b0_0111_1110,
    0b0_0111_1110,
];

const MARLETT_MAX_9X9: [u16; 9] = [
    0b1_1111_1111,
    0b1_1111_1111,
    0b1_0000_0001,
    0b1_0000_0001,
    0b1_0000_0001,
    0b1_0000_0001,
    0b1_0000_0001,
    0b1_0000_0001,
    0b1_1111_1111,
];

const MARLETT_RESTORE_9X9: [u16; 9] = [
    0b0_0011_1111,
    0b0_0011_1111,
    0b0_0010_0001,
    0b0_1111_1101,
    0b0_1111_1101,
    0b0_1000_0111,
    0b0_1000_0100,
    0b0_1000_0100,
    0b0_1111_1100,
];

const MARLETT_CLOSE_9X9: [u16; 9] = [
    0b0_0000_0000,
    0b1_1000_0011,
    0b0_1100_0110,
    0b0_0110_1100,
    0b0_0011_1000,
    0b0_0110_1100,
    0b0_1100_0110,
    0b1_1000_0011,
    0b0_0000_0000,
];

/// Draw a pixel-exact 9x9 Marlett glyph centered inside `btn` (with optional pressed offset).
fn draw_marlett_glyph(
    out: &mut Surface,
    btn: Rect,
    clip: Rect,
    kind: u8,
    maximized: bool,
    pressed: bool,
    fg: Rgba8,
) {
    let rows = match kind {
        0 => &MARLETT_MIN_9X9,
        1 if maximized => &MARLETT_RESTORE_9X9,
        1 => &MARLETT_MAX_9X9,
        _ => &MARLETT_CLOSE_9X9,
    };
    let ox = btn.x + (btn.w - 9) / 2 + if pressed { 1 } else { 0 };
    let oy = btn.y + (btn.h - 9) / 2 + if pressed { 1 } else { 0 };
    for (ry, &bits) in rows.iter().enumerate() {
        let py = oy + ry as i32;
        for rx in 0..9i32 {
            if (bits & (1u16 << (8 - rx))) != 0 {
                let px = ox + rx;
                if clip.contains(px, py) {
                    out.blend_pixel(px, py, fg);
                }
            }
        }
    }
}

/// Draw crisp 10x10 1px anti-aliased Segoe MDL2 / Fluent caption glyphs centered in `btn`
/// (Windows 10 / 11 46x32 buttons).
fn draw_modern_mdl2_glyph(
    out: &mut Surface,
    btn: Rect,
    clip: Rect,
    kind: u8,
    maximized: bool,
    fg: Rgba8,
) {
    let x0 = btn.x + (btn.w - 10) / 2;
    let y0 = btn.y + (btn.h - 10) / 2;

    let mut put_a = |x: i32, y: i32, alpha_scale: f32| {
        if !clip.contains(x, y) {
            return;
        }
        let a = ((fg.a as f32) * alpha_scale + 0.5) as u8;
        if a > 0 {
            out.blend_pixel(x, y, Rgba8::new(fg.r, fg.g, fg.b, a));
        }
    };

    match kind {
        // Minimize: crisp 10x1 horizontal line centered vertically
        0 => {
            for dx in 0..10 {
                put_a(x0 + dx, y0 + 5, 1.0);
            }
        }
        // Restore: overlapping 8x8 1px squares inside 10x10
        1 if maximized => {
            // Back square (top-right): (x0+2..=x0+9, y0..=y0+7)
            for dx in 2..=9 {
                put_a(x0 + dx, y0, 1.0);
            }
            for dy in 1..=7 {
                put_a(x0 + 9, y0 + dy, 1.0);
            }
            put_a(x0 + 2, y0 + 1, 1.0);
            put_a(x0 + 8, y0 + 7, 1.0);
            // Front square (bottom-left): (x0..=x0+7, y0+2..=y0+9)
            for dx in 0..=7 {
                put_a(x0 + dx, y0 + 2, 1.0);
                put_a(x0 + dx, y0 + 9, 1.0);
            }
            for dy in 3..=8 {
                put_a(x0, y0 + dy, 1.0);
                put_a(x0 + 7, y0 + dy, 1.0);
            }
        }
        // Maximize: crisp 10x10 1px hollow square
        1 => {
            for dx in 0..10 {
                put_a(x0 + dx, y0, 1.0);
                put_a(x0 + dx, y0 + 9, 1.0);
            }
            for dy in 1..9 {
                put_a(x0, y0 + dy, 1.0);
                put_a(x0 + 9, y0 + dy, 1.0);
            }
        }
        // Close: crisp 10x10 1px anti-aliased diagonal X
        _ => {
            for d in 0..10 {
                let x1 = x0 + d;
                let x2 = x0 + 9 - d;
                let y = y0 + d;
                put_a(x1, y, 1.0);
                put_a(x2, y, 1.0);
                // Subtle diagonal anti-aliasing fringes matching ClearType / DirectWrite MDL2.
                if d + 1 < 10 {
                    put_a(x1 + 1, y, 0.24);
                    put_a(x2 - 1, y, 0.24);
                }
                if d > 0 {
                    put_a(x1 - 1, y, 0.24);
                    put_a(x2 + 1, y, 0.24);
                }
            }
        }
    }
}

/// Draw crisp 2-pass mathematically centered Aero caption glyphs (1px dark outline +
/// 2px white foreground) clipped to `clip`. Supports Minimize, Maximize, Restore, and Close.
fn draw_caption_glyph(
    out: &mut Surface,
    btn: Rect,
    clip: Rect,
    kind: u8, // 0 = min, 1 = max/restore, 2 = close
    maximized: bool,
    fg: Rgba8,
    shadow: Option<Rgba8>,
) {
    const MAX_PAD_W: usize = 12;
    const MAX_PAD_H: usize = 10;
    let mut mask = [[false; MAX_PAD_W]; MAX_PAD_H];

    let (glyph_w, glyph_h): (usize, usize) = match kind {
        // Minimize: crisp 8x2 bar centered inside the Aero pill button.
        0 => {
            for x in 0..8 {
                mask[1][1 + x] = true;
                mask[2][1 + x] = true;
            }
            (8, 2)
        }
        // Restore: crisp 10x8 overlapping double-box.
        1 if maximized => {
            for x in 3..=9 {
                mask[1][1 + x] = true;
                mask[2][1 + x] = true;
            }
            for y in 0..=5 {
                mask[1 + y][1 + 8] = true;
                mask[1 + y][1 + 9] = true;
            }
            mask[1 + 5][1 + 7] = true;
            for x in 0..=6 {
                mask[1 + 2][1 + x] = true;
                mask[1 + 3][1 + x] = true;
                mask[1 + 7][1 + x] = true;
            }
            for y in 2..=7 {
                mask[1 + y][1] = true;
                mask[1 + y][1 + 1] = true;
                mask[1 + y][1 + 5] = true;
                mask[1 + y][1 + 6] = true;
            }
            (10, 8)
        }
        // Maximize: crisp 10x8 hollow box with 2px top bar and 2px side walls.
        1 => {
            for x in 0..10 {
                mask[1][1 + x] = true;
                mask[2][1 + x] = true;
                mask[1 + 7][1 + x] = true;
            }
            for y in 0..8 {
                mask[1 + y][1] = true;
                mask[1 + y][1 + 1] = true;
                mask[1 + y][1 + 8] = true;
                mask[1 + y][1 + 9] = true;
            }
            (10, 8)
        }
        // Close: symmetric 9x8 diagonal cross with 2px-wide strokes.
        _ => {
            for d in 0..8usize {
                let y = 1 + d;
                let x1 = 1 + d;
                let x2 = 1 + (7 - d);
                mask[y][x1] = true;
                mask[y][x1 + 1] = true;
                mask[y][x2] = true;
                mask[y][x2 + 1] = true;
            }
            (9, 8)
        }
    };

    let ox = btn.x + (btn.w - glyph_w as i32) / 2;
    let oy = btn.y + (btn.h - glyph_h as i32) / 2;
    let pad_w = glyph_w + 2;
    let pad_h = glyph_h + 2;

    if let Some(sh) = shadow {
        for py_i in 0..pad_h {
            for px_i in 0..pad_w {
                if mask[py_i][px_i] {
                    continue;
                }
                let mut touches = false;
                let y0 = py_i.saturating_sub(1);
                let y1 = (py_i + 1).min(pad_h - 1);
                let x0 = px_i.saturating_sub(1);
                let x1 = (px_i + 1).min(pad_w - 1);
                for ny in y0..=y1 {
                    for nx in x0..=x1 {
                        if mask[ny][nx] {
                            touches = true;
                            break;
                        }
                    }
                    if touches {
                        break;
                    }
                }
                if touches {
                    let px = ox - 1 + px_i as i32;
                    let py = oy - 1 + py_i as i32;
                    if clip.contains(px, py) {
                        out.blend_pixel(px, py, sh);
                    }
                }
            }
        }
    }

    for y in 0..glyph_h {
        for x in 0..glyph_w {
            if mask[y + 1][x + 1] {
                let px = ox + x as i32;
                let py = oy + y as i32;
                if clip.contains(px, py) {
                    out.blend_pixel(px, py, fg);
                }
            }
        }
    }
}

/// Render the Windows 7 joined `29/27/49 x 20 px` glass caption button pill (`border-radius: 0 0 4px 4px`).
fn draw_win7_caption_pill(
    out: &mut Surface,
    metrics: &FrameMetrics,
    spec: &WindowFrameSpec,
    clip: Rect,
) {
    let pill = metrics.caption_pill;
    let draw_rect = pill.intersect(clip);
    if draw_rect.is_empty() {
        return;
    }

    let pw = pill.w as f32;
    let ph = pill.h as f32;

    for y in draw_rect.y..draw_rect.bottom() {
        let ly = (y - pill.y) as f32 + 0.5;
        let ny = ly / ph;
        for x in draw_rect.x..draw_rect.right() {
            let lx = (x - pill.x) as f32 + 0.5;
            // Top corners square (0px), bottom corners rounded 4px.
            let sdf = rounded_rect_sdf(lx, ly, pw, ph, 0.0, 4.0);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            let in_close = x >= metrics.close_btn.x;
            let in_max = !in_close && x >= metrics.max_btn.x;
            let btn_rect = if in_close {
                metrics.close_btn
            } else if in_max {
                metrics.max_btn
            } else {
                metrics.min_btn
            };
            let btn_state = if in_close {
                spec.buttons.close
            } else if in_max {
                spec.buttons.maximize
            } else {
                spec.buttons.minimize
            };

            // Split glass highlight: bright upper half (y < 50%), deeper lower half.
            let upper = ny < 0.5;
            let base = if in_close {
                match btn_state {
                    ButtonState::Hover => {
                        if upper {
                            Rgba8::new(248, 126, 110, 235)
                        } else {
                            Rgba8::new(212, 42, 28, 240)
                        }
                    }
                    ButtonState::Pressed => {
                        if upper {
                            Rgba8::new(190, 58, 46, 242)
                        } else {
                            Rgba8::new(146, 24, 18, 245)
                        }
                    }
                    _ => {
                        if spec.active {
                            if upper {
                                Rgba8::new(224, 114, 102, 200)
                            } else {
                                Rgba8::new(186, 62, 50, 212)
                            }
                        } else if upper {
                            Rgba8::new(255, 255, 255, 86)
                        } else {
                            Rgba8::new(160, 178, 198, 72)
                        }
                    }
                }
            } else {
                match btn_state {
                    ButtonState::Hover => {
                        if upper {
                            Rgba8::new(166, 232, 255, 215)
                        } else {
                            Rgba8::new(42, 168, 235, 224)
                        }
                    }
                    ButtonState::Pressed => {
                        if upper {
                            Rgba8::new(98, 178, 226, 225)
                        } else {
                            Rgba8::new(24, 118, 184, 232)
                        }
                    }
                    _ => {
                        if upper {
                            Rgba8::new(255, 255, 255, 108)
                        } else {
                            Rgba8::new(112, 152, 192, 96)
                        }
                    }
                }
            };

            let alpha = ((base.a as f32) * cov + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(base.r, base.g, base.b, alpha));

            // Radial bloom glow on hover (cyan for Min/Max, crimson for Close).
            if btn_state == ButtonState::Hover {
                let bcx = btn_rect.x as f32 + btn_rect.w as f32 * 0.5;
                let bcy = btn_rect.y as f32 + btn_rect.h as f32 * 0.72;
                let dist = ((x as f32 + 0.5 - bcx) / (btn_rect.w as f32 * 0.55))
                    .hypot((y as f32 + 0.5 - bcy) / (btn_rect.h as f32 * 0.65));
                if dist < 1.0 {
                    let bloom = (1.0 - dist) * (1.0 - dist);
                    let glow = if in_close {
                        Rgba8::new(255, 92, 76, (bloom * 155.0 * cov) as u8)
                    } else {
                        Rgba8::new(72, 218, 255, (bloom * 150.0 * cov) as u8)
                    };
                    out.blend_pixel(x, y, glow);
                }
            }

            // Crisp 1px pill border and inter-button dividers.
            let ring = sdf_ring_coverage(sdf, 0.0);
            if ring > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring * 130.0) as u8));
            } else if x == metrics.max_btn.x || x == metrics.close_btn.x {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (96.0 * cov) as u8));
            } else if x == metrics.max_btn.x + 1 || x == metrics.close_btn.x + 1 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, (115.0 * cov) as u8));
            }
        }
    }

    let glyph_fg_for = |state: ButtonState| {
        if state == ButtonState::Disabled {
            Rgba8::new(220, 228, 236, 110)
        } else {
            Rgba8::new(255, 255, 255, 245)
        }
    };
    let glyph_sh_for = |state: ButtonState| {
        if state == ButtonState::Disabled {
            Some(Rgba8::new(0, 0, 0, 55))
        } else {
            Some(Rgba8::new(0, 0, 0, 145))
        }
    };
    if spec.has_minimize {
        draw_caption_glyph(
            out,
            metrics.min_btn,
            draw_rect,
            0,
            spec.maximized,
            glyph_fg_for(spec.buttons.minimize),
            glyph_sh_for(spec.buttons.minimize),
        );
    }
    if spec.has_maximize {
        draw_caption_glyph(
            out,
            metrics.max_btn,
            draw_rect,
            1,
            spec.maximized,
            glyph_fg_for(spec.buttons.maximize),
            glyph_sh_for(spec.buttons.maximize),
        );
    }
    draw_caption_glyph(
        out,
        metrics.close_btn,
        draw_rect,
        2,
        spec.maximized,
        glyph_fg_for(spec.buttons.close),
        glyph_sh_for(spec.buttons.close),
    );
}

/// Render a 1:1 pixel-exact Windows 7 `uDWM` Aero Glass window frame into `out`.
///
/// Only pixels inside `spec.bounds ∩ dirty` (or `spec.bounds` when `dirty` is `None`)
/// are recomposited. Returns the computed [`FrameMetrics`].
pub fn render_aero_frame(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::AeroGlass7, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    // 1. Fast O(1)-per-pixel 3-pass separable box blur (sigma = 5.0) over the dirty region.
    let mut blurred = Surface::new(desktop_bg.width, desktop_bg.height, Rgba8::default());
    box_blur_3pass_dirty(desktop_bg, &mut blurred, region, 5.0, scratch);

    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;

    // 3-layer Aero border colors matching Windows 7 aero.msstyles:
    // outer hairline rgba(0,0,0,0.55), middle specular rgba(255,255,255,0.65),
    // inner client inset rgba(0,0,0,0.35).
    let outer_alpha = if spec.active { 140.0_f32 } else { 90.0_f32 }; // 0.55 * 255 = 140.25
    let middle_alpha = if spec.active { 166.0_f32 } else { 115.0_f32 }; // 0.65 * 255 = 165.75
    let client_inset_alpha = 89u8; // 0.35 * 255 = 89.25

    // Title text halo ellipse bounds (behind window title in titlebar).
    let halo_x0 = win.x + 26;
    let halo_x1 = (halo_x0 + spec.title_width as i32).min(metrics.caption_pill.x - 10);
    let halo_cy = win.y as f32 + 15.0;

    // 2. Shade non-client Aero Glass pixels + 3-layer border + white caption text halo.
    for y in region.y..region.bottom() {
        let ly = (y - win.y) as f32 + 0.5;
        for x in region.x..region.right() {
            // Skip interior of the client rect (client surface is composited separately).
            if metrics.client_rect.contains(x, y) {
                continue;
            }

            let lx = (x - win.x) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            let bg_px = blurred.get_pixel(x, y);
            let glass = apply_win7_aero_glass_pixel(
                bg_px,
                &spec.colorization,
                x - win.x,
                y - win.y,
                win.h,
            );
            let glass_a = (cov * 255.0 + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(glass.r, glass.g, glass.b, glass_a));

            // Soft white caption text halo in the titlebar.
            if y >= win.y + 4 && y < win.y + 26 && halo_x1 > halo_x0 && x >= halo_x0 - 12 && x <= halo_x1 + 12 {
                let clamped_x = (x as f32).clamp(halo_x0 as f32, halo_x1 as f32);
                let dx = (x as f32 - clamped_x) / 12.0;
                let dy = (y as f32 + 0.5 - halo_cy) / 9.5;
                let d = dx.hypot(dy);
                if d < 1.0 {
                    let s = 1.0 - d;
                    let halo = s * s * if spec.active { 0.78 } else { 0.52 };
                    let ha = (halo * 255.0 * cov) as u8;
                    if ha > 0 {
                        out.blend_pixel(x, y, Rgba8::new(255, 255, 255, ha));
                    }
                }
            }

            // Layer 1: Outer 1px border hairline rgba(0, 0, 0, 0.55).
            let ring0 = sdf_ring_coverage(sdf, 0.0);
            if ring0 > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring0 * outer_alpha + 0.5) as u8));
            }

            // Layer 2: Middle 1px specular rim rgba(255, 255, 255, 0.65).
            let ring1 = sdf_ring_coverage(sdf, 1.0);
            if ring1 > 0.0 {
                out.blend_pixel(
                    x,
                    y,
                    Rgba8::new(255, 255, 255, (ring1 * middle_alpha + 0.5) as u8),
                );
            }

            // Layer 3: Inner 1px client-area inset border rgba(0, 0, 0, 0.35).
            let cr = metrics.client_rect;
            let on_client_inset = !cr.is_empty()
                && ((x >= cr.x - 1
                    && x <= cr.right()
                    && (y == cr.y - 1 || y == cr.bottom()))
                    || (y >= cr.y - 1
                        && y <= cr.bottom()
                        && (x == cr.x - 1 || x == cr.right())));
            if on_client_inset {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, client_inset_alpha));
            }
        }
    }

    // 3. Joined 29/27/49 x 20 px glass caption button pill.
    draw_win7_caption_pill(out, &metrics, spec, region);

    metrics
}

/// Draw Windows 10/11 `46 x 32 px` modern caption buttons with `#e81123` Close hover.
fn draw_modern_caption_buttons(
    out: &mut Surface,
    metrics: &FrameMetrics,
    spec: &WindowFrameSpec,
    clip: Rect,
) {
    let win = spec.bounds;
    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;

    let buttons = [
        (0u8, metrics.min_btn, spec.buttons.minimize, spec.has_minimize),
        (1u8, metrics.max_btn, spec.buttons.maximize, spec.has_maximize),
        (2u8, metrics.close_btn, spec.buttons.close, true),
    ];

    for (kind, rect, state, enabled) in buttons {
        if !enabled {
            continue;
        }
        let draw_r = rect.intersect(clip);
        if draw_r.is_empty() {
            continue;
        }

        let is_close = kind == 2;
        let bg = match state {
            ButtonState::Hover => {
                if is_close {
                    // Exact Windows 10/11 Close hover crimson #e81123.
                    Some(Rgba8::new(0xe8, 0x11, 0x23, 255))
                } else if spec.dark_mode {
                    Some(Rgba8::new(255, 255, 255, 24))
                } else {
                    Some(Rgba8::new(0, 0, 0, 16))
                }
            }
            ButtonState::Pressed => {
                if is_close {
                    Some(Rgba8::new(0xf1, 0x70, 0x7a, 255))
                } else if spec.dark_mode {
                    Some(Rgba8::new(255, 255, 255, 16))
                } else {
                    Some(Rgba8::new(0, 0, 0, 28))
                }
            }
            _ => None,
        };

        if let Some(fill) = bg {
            for y in draw_r.y..draw_r.bottom() {
                let ly = (y - win.y) as f32 + 0.5;
                for x in draw_r.x..draw_r.right() {
                    let lx = (x - win.x) as f32 + 0.5;
                    let cov = sdf_coverage(rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot));
                    if cov > 0.0 {
                        let a = ((fill.a as f32) * cov + 0.5) as u8;
                        out.blend_pixel(x, y, Rgba8::new(fill.r, fill.g, fill.b, a));
                    }
                }
            }
        }

        let glyph_fg = if state == ButtonState::Disabled {
            if spec.dark_mode {
                Rgba8::new(158, 158, 158, 96)
            } else {
                Rgba8::new(138, 138, 138, 96)
            }
        } else if is_close && matches!(state, ButtonState::Hover | ButtonState::Pressed) {
            Rgba8::new(255, 255, 255, 255)
        } else if spec.dark_mode {
            if spec.active {
                Rgba8::new(255, 255, 255, 235)
            } else {
                Rgba8::new(158, 158, 158, 220)
            }
        } else if spec.active {
            Rgba8::new(24, 24, 24, 240)
        } else {
            Rgba8::new(138, 138, 138, 220)
        };

        draw_modern_mdl2_glyph(out, rect, draw_r, kind, spec.maximized, glyph_fg);
    }
}

/// Render a 1:1 pixel-exact Windows 11 Mica window frame into `out`.
///
/// Features `8px` rounded corners, `1px` specular top rim, wallpaper-sampled Mica backdrop,
/// and `46 x 32 px` caption buttons with `#e81123` Close hover.
pub fn render_mica_frame(
    wallpaper: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::Mica11, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    // Heavy wallpaper blur for Mica tint sampling (sigma = 10.0).
    let mut blurred_wp = Surface::new(wallpaper.width, wallpaper.height, Rgba8::default());
    box_blur_3pass_dirty(wallpaper, &mut blurred_wp, region, 10.0, scratch);

    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;

    let outer_border = if spec.dark_mode {
        Rgba8::new(117, 117, 117, 102)
    } else {
        // Exact Windows 11 1px outer border: #000000 at 18% opacity (0.18 * 255 = 46).
        Rgba8::new(0, 0, 0, 46)
    };
    let top_rim = if spec.dark_mode {
        Rgba8::new(255, 255, 255, 42)
    } else {
        Rgba8::new(255, 255, 255, 184)
    };

    for y in region.y..region.bottom() {
        let ly = (y - win.y) as f32 + 0.5;
        for x in region.x..region.right() {
            if metrics.client_rect.contains(x, y) {
                continue;
            }
            let lx = (x - win.x) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            let wp_px = blurred_wp.get_pixel(x, y);
            let mica = apply_win11_mica_pixel(wp_px, &spec.colorization, spec.active, spec.dark_mode);
            let a = (cov * 255.0 + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(mica.r, mica.g, mica.b, a));

            // 1px outer frame stroke.
            let ring0 = sdf_ring_coverage(sdf, 0.0);
            if ring0 > 0.0 {
                let ba = ((outer_border.a as f32) * ring0 + 0.5) as u8;
                out.blend_pixel(x, y, Rgba8::new(outer_border.r, outer_border.g, outer_border.b, ba));
            }

            // 1px specular top rim inside top edge.
            if y == win.y + 1 && x >= win.x + metrics.corner_radius_top as i32 && x < win.right() - metrics.corner_radius_top as i32 {
                out.blend_pixel(x, y, top_rim);
            }
        }
    }

    draw_modern_caption_buttons(out, &metrics, spec, region);
    metrics
}

/// Render a 1:1 pixel-exact Windows 10 Acrylic window frame into `out`.
///
/// Features blurred backdrop + luminosity normalization + procedural noise grain,
/// `1px` accent border, and `46 x 32 px` caption buttons with `#e81123` Close hover.
pub fn render_acrylic_frame(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::Acrylic10, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    let mut blurred = Surface::new(desktop_bg.width, desktop_bg.height, Rgba8::default());
    box_blur_3pass_dirty(desktop_bg, &mut blurred, region, 8.0, scratch);

    let border_col = if spec.active {
        // Exact Windows 10 1px active accent border #1883D7.
        Rgba8::new(0x18, 0x83, 0xd7, 255)
    } else if spec.dark_mode {
        Rgba8::new(0x4a, 0x4a, 0x4a, 255)
    } else {
        // Exact Windows 10 1px inactive border #AAAAAA.
        Rgba8::new(0xaa, 0xaa, 0xaa, 255)
    };

    for y in region.y..region.bottom() {
        for x in region.x..region.right() {
            if metrics.client_rect.contains(x, y) {
                continue;
            }
            let on_edge =
                x == win.x || x == win.right() - 1 || y == win.y || y == win.bottom() - 1;
            if on_edge && !spec.maximized {
                out.set_pixel(x, y, border_col);
                continue;
            }
            let bg_px = blurred.get_pixel(x, y);
            let acrylic = apply_win10_acrylic_pixel(bg_px, &spec.colorization, x, y, spec.dark_mode);
            out.set_pixel(x, y, acrylic);
        }
    }

    draw_modern_caption_buttons(out, &metrics, spec, region);
    metrics
}

/// Draw a Classic Win32 3D beveled button (`EDGE_RAISED` / `EDGE_SUNKEN`).
fn draw_classic_bevel_button(
    out: &mut Surface,
    rect: Rect,
    clip: Rect,
    pressed: bool,
) {
    let draw_r = rect.intersect(clip);
    if draw_r.is_empty() {
        return;
    }
    let face = Rgba8::new(0xc0, 0xc0, 0xc0, 255);
    let hi_outer = if pressed {
        Rgba8::new(0x00, 0x00, 0x00, 255)
    } else {
        Rgba8::new(0xff, 0xff, 0xff, 255)
    };
    let hi_inner = if pressed {
        Rgba8::new(0x80, 0x80, 0x80, 255)
    } else {
        Rgba8::new(0xdf, 0xdf, 0xdf, 255)
    };
    let sh_inner = if pressed {
        Rgba8::new(0xdf, 0xdf, 0xdf, 255)
    } else {
        Rgba8::new(0x80, 0x80, 0x80, 255)
    };
    let sh_outer = if pressed {
        Rgba8::new(0xff, 0xff, 0xff, 255)
    } else {
        Rgba8::new(0x00, 0x00, 0x00, 255)
    };

    for y in draw_r.y..draw_r.bottom() {
        let ly = y - rect.y;
        let by = rect.bottom() - 1 - y;
        for x in draw_r.x..draw_r.right() {
            let lx = x - rect.x;
            let rx = rect.right() - 1 - x;
            let px = if lx == 0 || ly == 0 {
                if rx == 0 || by == 0 { sh_outer } else { hi_outer }
            } else if rx == 0 || by == 0 {
                sh_outer
            } else if lx == 1 || ly == 1 {
                if rx == 1 || by == 1 { sh_inner } else { hi_inner }
            } else if rx == 1 || by == 1 {
                sh_inner
            } else {
                face
            };
            out.set_pixel(x, y, px);
        }
    }
}

/// Render a Classic Win32 3D beveled frame (Win 95 / 98 / ME / NT 4 / 2000) into `out`:
/// exact 4px `SM_CXSIZEFRAME` (2px `EDGE_RAISED` outer bevel + 2px `COLOR_ACTIVEBORDER`),
/// `SM_CYCAPTION = 19px` (18px caption bar + 1px gap), and 16x14 `DrawFrameControl`
/// beveled buttons with pixel-exact 9x9 Marlett bitmap glyphs.
pub fn render_classic_frame(
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::Classic, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    let face = Rgba8::new(0xc0, 0xc0, 0xc0, 255);
    let bevel_tl_outer = Rgba8::new(0xdf, 0xdf, 0xdf, 255);
    let bevel_tl_inner = Rgba8::new(0xff, 0xff, 0xff, 255);
    let bevel_br_inner = Rgba8::new(0x80, 0x80, 0x80, 255);
    let bevel_br_outer = Rgba8::new(0x00, 0x00, 0x00, 255);
    let title_a = if spec.active {
        Rgba8::new(0x00, 0x00, 0x80, 255)
    } else {
        Rgba8::new(0x80, 0x80, 0x80, 255)
    };
    let title_b = if spec.active {
        Rgba8::new(0x10, 0x84, 0xd0, 255)
    } else {
        Rgba8::new(0xb5, 0xb5, 0xb5, 255)
    };

    let b = metrics.border_left as i32;
    let cap_bar_h = 18i32;

    for y in region.y..region.bottom() {
        let ly = y - win.y;
        let by = win.bottom() - 1 - y;
        for x in region.x..region.right() {
            if metrics.client_rect.contains(x, y) {
                continue;
            }
            let lx = x - win.x;
            let rx = win.right() - 1 - x;

            // Exact 2px EDGE_RAISED outer bevel (when not maximized).
            if !spec.maximized && (lx < 2 || ly < 2 || rx < 2 || by < 2) {
                let col = if rx == 0 || by == 0 {
                    bevel_br_outer
                } else if lx == 0 || ly == 0 {
                    bevel_tl_outer
                } else if rx == 1 || by == 1 {
                    bevel_br_inner
                } else {
                    bevel_tl_inner
                };
                out.set_pixel(x, y, col);
            } else if y >= win.y + b
                && y < win.y + b + cap_bar_h
                && x >= win.x + b
                && x < win.right() - b
            {
                let t = ((x - win.x) as f32 / win.w.max(1) as f32).clamp(0.0, 1.0);
                out.set_pixel(x, y, title_a.lerp(title_b, t));
            } else {
                // 2px COLOR_ACTIVEBORDER + 1px gap below the 18px caption bar.
                out.set_pixel(x, y, face);
            }
        }
    }

    // 16x14 DrawFrameControl beveled buttons with pixel-exact 9x9 Marlett bitmap glyphs.
    let glyph_fg = Rgba8::new(0x00, 0x00, 0x00, 255);
    let buttons = [
        (0u8, metrics.min_btn, spec.buttons.minimize, spec.has_minimize),
        (1u8, metrics.max_btn, spec.buttons.maximize, spec.has_maximize),
        (2u8, metrics.close_btn, spec.buttons.close, true),
    ];
    for (kind, rect, state, enabled) in buttons {
        if !enabled {
            continue;
        }
        let disabled = state == ButtonState::Disabled;
        let pressed = state == ButtonState::Pressed;
        draw_classic_bevel_button(out, rect, region, pressed);
        if disabled {
            // Classic Win32 embossed disabled glyph: white offset (+1,+1) under #808080 gray.
            draw_marlett_glyph(
                out,
                rect,
                region,
                kind,
                spec.maximized,
                true,
                Rgba8::new(0xff, 0xff, 0xff, 255),
            );
            draw_marlett_glyph(
                out,
                rect,
                region,
                kind,
                spec.maximized,
                false,
                Rgba8::new(0x80, 0x80, 0x80, 255),
            );
        } else {
            draw_marlett_glyph(out, rect, region, kind, spec.maximized, pressed, glyph_fg);
        }
    }

    metrics
}

/// Render a Windows 3.1 window frame (`border = 3px`, `caption_h = 18px`,
/// `18x18` system menu box + `18x18` minimize/maximize buttons with crisp centered triangles).
pub fn render_win31_frame(
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
) -> Win31FrameMetrics {
    let m = Win31FrameMetrics::compute(spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return m;
    }

    let black = Rgba8::new(0x00, 0x00, 0x00, 255);
    let gray = Rgba8::new(0xc0, 0xc0, 0xc0, 255);
    let white = Rgba8::new(0xff, 0xff, 0xff, 255);
    let dark = Rgba8::new(0x80, 0x80, 0x80, 255);
    let cap_bg = if spec.active {
        Rgba8::new(0x00, 0x00, 0x80, 255)
    } else {
        white
    };

    for y in region.y..region.bottom() {
        for x in region.x..region.right() {
            if m.client_rect.contains(x, y) {
                continue;
            }
            let on_outer = !spec.maximized
                && (x == win.x || x == win.right() - 1 || y == win.y || y == win.bottom() - 1);
            let on_sep = y == win.y + m.border + m.caption_height;
            if on_outer || on_sep {
                out.set_pixel(x, y, black);
            } else if m.caption_rect.contains(x, y) {
                out.set_pixel(x, y, cap_bg);
            } else {
                out.set_pixel(x, y, gray);
            }
        }
    }

    // 18x18 system menu box (centered horizontal bar).
    let sm = m.sysmenu_btn;
    let sm_draw = sm.intersect(region);
    for y in sm_draw.y..sm_draw.bottom() {
        for x in sm_draw.x..sm_draw.right() {
            let on_right = x == sm.right() - 1;
            out.set_pixel(x, y, if on_right { black } else { gray });
        }
    }
    let bar = Rect::new(sm.x + 3, sm.y + 8, 11, 3).intersect(region);
    for y in bar.y..bar.bottom() {
        for x in bar.x..bar.right() {
            let edge = x == sm.x + 3 || x == sm.x + 13 || y == sm.y + 8 || y == sm.y + 10;
            out.set_pixel(x, y, if edge { black } else { white });
        }
    }

    // 18x18 Minimize (down triangle) and Maximize/Restore (up or double triangle) buttons.
    let draw_tri_btn = |out: &mut Surface,
                        btn: Rect,
                        up: bool,
                        restore: bool,
                        state: ButtonState| {
        let disabled = state == ButtonState::Disabled;
        let pressed = state == ButtonState::Pressed;
        let dr = btn.intersect(region);
        for y in dr.y..dr.bottom() {
            for x in dr.x..dr.right() {
                let col = if x == btn.x {
                    black
                } else if x == btn.x + 1 || y == btn.y {
                    if pressed { dark } else { white }
                } else if x == btn.right() - 1 || y == btn.bottom() - 1 {
                    if pressed { white } else { dark }
                } else {
                    gray
                };
                out.set_pixel(x, y, col);
            }
        }
        let glyph_col = if disabled { dark } else { black };
        let cx = btn.x + btn.w / 2 + if pressed { 1 } else { 0 };
        let cy = btn.y + btn.h / 2 + if pressed { 1 } else { 0 };
        if restore {
            // Classic Win3.1 Restore double-headed triangle (up above, down below).
            for row in 0..4i32 {
                let half = row;
                let py = cy - 5 + row;
                for dx in -half..=half {
                    let px = cx + dx;
                    if region.contains(px, py) {
                        out.set_pixel(px, py, glyph_col);
                    }
                }
            }
            for row in 0..4i32 {
                let half = 3 - row;
                let py = cy + 1 + row;
                for dx in -half..=half {
                    let px = cx + dx;
                    if region.contains(px, py) {
                        out.set_pixel(px, py, glyph_col);
                    }
                }
            }
        } else {
            // Crisp 7x4 centered triangle.
            for row in 0..4i32 {
                let half = if up { row } else { 3 - row };
                let py = cy - 2 + row;
                for dx in -half..=half {
                    let px = cx + dx;
                    if region.contains(px, py) {
                        out.set_pixel(px, py, glyph_col);
                    }
                }
            }
        }
    };

    if spec.has_minimize {
        draw_tri_btn(out, m.min_btn, false, false, spec.buttons.minimize);
    }
    if spec.has_maximize {
        draw_tri_btn(out, m.max_btn, true, spec.maximized, spec.buttons.maximize);
    }

    m
}

/// Dispatch frame rendering by [`DwmStyle`].
pub fn render_window_frame(
    style: DwmStyle,
    backdrop: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    match style {
        DwmStyle::AeroGlass7 => render_aero_frame(backdrop, out, spec, dirty, scratch),
        DwmStyle::Acrylic10 => render_acrylic_frame(backdrop, out, spec, dirty, scratch),
        DwmStyle::Mica11 => render_mica_frame(backdrop, out, spec, dirty, scratch),
        DwmStyle::Classic => render_classic_frame(out, spec, dirty),
    }
}
