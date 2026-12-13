//! Unified RGBA32 executor for `WinDrawList` streams.
//!
//! Renders all 15 `WinDrawCall` variants into an RGBA8888 framebuffer while
//! tracking active clipping state, UxTheme sprite hits/misses, and per-call
//! telemetry.

use alloc::collections::BTreeMap;

use super::call_stream::{
    BDR_RAISEDINNER, BDR_RAISEDOUTER, BDR_SUNKENINNER, BDR_SUNKENOUTER, BF_BOTTOM, BF_FLAT,
    BF_LEFT, BF_MIDDLE, BF_MONO, BF_RIGHT, BF_SOFT, BF_TOP, BitmapData, BlendOp, DFC_BUTTON,
    DFC_CAPTION, DFC_SCROLL, DFCS_BUTTONCHECK, DFCS_BUTTONPUSH, DFCS_BUTTONRADIO,
    DFCS_CAPTIONCLOSE, DFCS_CAPTIONHELP, DFCS_CAPTIONMAX, DFCS_CAPTIONMIN, DFCS_CAPTIONRESTORE,
    DFCS_CHECKED, DFCS_INACTIVE, DFCS_PUSHED, DFCS_SCROLLDOWN, DFCS_SCROLLLEFT, DFCS_SCROLLRIGHT,
    DFCS_SCROLLUP, DT_BOTTOM, DT_CENTER, DT_RIGHT, DT_VCENTER, DrawCallStats, EDGE_RAISED,
    EDGE_SUNKEN, GradientDirection, ROP_BLACKNESS, ROP_DSTINVERT, ROP_NOTSRCCOPY, ROP_SRCAND,
    ROP_SRCCOPY, ROP_SRCINVERT, ROP_SRCPAINT, ROP_WHITENESS, Rect, Rgba, TextStyle, ThemeClass,
    WinDrawCall, WinDrawList,
};
use super::uxtheme_nineslice::{NineSliceSprite, draw_nine_slice_state_id};

/// Provider of UxTheme nine-slice sprites and optional icons for `WinDrawExecutor`.
pub trait ThemeSpriteProvider {
    /// Look up the nine-slice sprite for `(class, part_id, state_id)`.
    fn get_sprite(
        &self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
    ) -> Option<&NineSliceSprite>;

    /// Optional solid fallback fill color when no sprite is registered.
    fn fallback_fill(&self, _class: ThemeClass, _part_id: i32, _state_id: i32) -> Option<Rgba> {
        None
    }

    /// Optional icon pixel lookup for `DrawIconEx` when inline pixels are omitted.
    fn get_icon(&self, _icon_id: u32, _width: u32, _height: u32) -> Option<&BitmapData> {
        None
    }
}

/// Empty theme provider that returns `None` for all lookups.
#[derive(Debug, Clone, Copy, Default)]
pub struct NullThemeProvider;

impl ThemeSpriteProvider for NullThemeProvider {
    fn get_sprite(
        &self,
        _class: ThemeClass,
        _part_id: i32,
        _state_id: i32,
    ) -> Option<&NineSliceSprite> {
        None
    }
}

/// In-memory `BTreeMap`-backed `ThemeSpriteProvider` keyed by `(ThemeClass, part_id)`
/// with optional per-state overrides and icon registry.
#[derive(Debug, Clone, Default)]
pub struct MapThemeProvider {
    part_sprites: BTreeMap<(ThemeClass, i32), NineSliceSprite>,
    state_sprites: BTreeMap<(ThemeClass, i32, i32), NineSliceSprite>,
    fallbacks: BTreeMap<(ThemeClass, i32), Rgba>,
    icons: BTreeMap<u32, BitmapData>,
}

impl MapThemeProvider {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a state-strip sprite shared across all states of `(class, part_id)`.
    pub fn insert_part_sprite(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        sprite: NineSliceSprite,
    ) {
        self.part_sprites.insert((class, part_id), sprite);
    }

    /// Register a sprite override for a specific `(class, part_id, state_id)`.
    pub fn insert_state_sprite(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        sprite: NineSliceSprite,
    ) {
        self.state_sprites
            .insert((class, part_id, state_id), sprite);
    }

    pub fn insert_fallback(&mut self, class: ThemeClass, part_id: i32, color: Rgba) {
        self.fallbacks.insert((class, part_id), color);
    }

    pub fn insert_icon(&mut self, icon_id: u32, bitmap: BitmapData) {
        self.icons.insert(icon_id, bitmap);
    }
}

impl ThemeSpriteProvider for MapThemeProvider {
    fn get_sprite(
        &self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
    ) -> Option<&NineSliceSprite> {
        self.state_sprites
            .get(&(class, part_id, state_id))
            .or_else(|| self.part_sprites.get(&(class, part_id)))
    }

    fn fallback_fill(&self, class: ThemeClass, part_id: i32, _state_id: i32) -> Option<Rgba> {
        self.fallbacks.get(&(class, part_id)).copied()
    }

    fn get_icon(&self, icon_id: u32, _width: u32, _height: u32) -> Option<&BitmapData> {
        self.icons.get(&icon_id)
    }
}

/// NT 5.1 classic 3D color palette used by `DrawEdge` and `DrawFrameControl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SysPalette {
    pub btn_face: Rgba,
    pub btn_highlight: Rgba,
    pub btn_light: Rgba,
    pub btn_shadow: Rgba,
    pub btn_dk_shadow: Rgba,
    pub btn_text: Rgba,
    pub gray_text: Rgba,
    pub window_bg: Rgba,
    pub window_frame: Rgba,
}

impl Default for SysPalette {
    fn default() -> Self {
        Self::xp_luna_classic()
    }
}

impl SysPalette {
    /// Standard Windows XP / NT 5.1 3D face and bevel colors.
    pub const fn xp_luna_classic() -> Self {
        Self {
            btn_face: Rgba::rgb(236, 233, 216),
            btn_highlight: Rgba::rgb(255, 255, 255),
            btn_light: Rgba::rgb(241, 239, 226),
            btn_shadow: Rgba::rgb(172, 168, 153),
            btn_dk_shadow: Rgba::rgb(113, 111, 100),
            btn_text: Rgba::rgb(0, 0, 0),
            gray_text: Rgba::rgb(172, 168, 153),
            window_bg: Rgba::rgb(255, 255, 255),
            window_frame: Rgba::rgb(0, 0, 0),
        }
    }
}

/// Summary returned by `WinDrawExecutor::execute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ExecutionReport {
    pub stats: DrawCallStats,
    pub theme_sprite_hits: u64,
    pub theme_sprite_misses: u64,
}

/// Software RGBA32 executor for `WinDrawList` streams.
#[derive(Debug, Clone, Copy, Default)]
pub struct WinDrawExecutor {
    pub palette: SysPalette,
}

impl WinDrawExecutor {
    pub const fn new() -> Self {
        Self {
            palette: SysPalette::xp_luna_classic(),
        }
    }

    pub const fn with_palette(palette: SysPalette) -> Self {
        Self { palette }
    }

    /// Execute every recorded `WinDrawCall` in `list` into `fb` (`w * h * 4` RGBA8888 bytes).
    pub fn execute(
        &self,
        list: &WinDrawList,
        provider: &dyn ThemeSpriteProvider,
        fb: &mut [u8],
        w: u32,
        h: u32,
    ) -> ExecutionReport {
        let mut report = ExecutionReport::default();
        if w == 0 || h == 0 || fb.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4)
        {
            return report;
        }

        let fb_bounds = Rect::new(0, 0, w as i32, h as i32);
        let mut active_clip = fb_bounds;

        for call in list.calls() {
            report.stats.record(call);
            match call {
                WinDrawCall::SetClip { rect } => {
                    active_clip = rect.normalize().intersect(fb_bounds);
                }
                WinDrawCall::ClearClip => {
                    active_clip = fb_bounds;
                }
                WinDrawCall::FillRect { rect, color } => {
                    fill_rect_clipped(fb, w, *rect, *color, active_clip);
                }
                WinDrawCall::FrameRect {
                    rect,
                    color,
                    thickness,
                } => {
                    frame_rect_clipped(fb, w, *rect, *color, *thickness, active_clip);
                }
                WinDrawCall::DrawEdge { rect, edge, flags } => {
                    self.draw_edge(fb, w, *rect, *edge, *flags, active_clip);
                }
                WinDrawCall::DrawFrameControl {
                    rect,
                    control_type,
                    state,
                } => {
                    self.draw_frame_control(fb, w, *rect, *control_type, *state, active_clip);
                }
                WinDrawCall::GradientFill {
                    rect,
                    start_color,
                    end_color,
                    direction,
                } => {
                    gradient_fill_clipped(
                        fb,
                        w,
                        *rect,
                        *start_color,
                        *end_color,
                        *direction,
                        active_clip,
                    );
                }
                WinDrawCall::DrawThemeBackground {
                    class,
                    part_id,
                    state_id,
                    rect,
                    clip_rect,
                } => {
                    let eff_clip = match clip_rect {
                        Some(c) => active_clip.intersect(c.normalize()),
                        None => active_clip,
                    };
                    if let Some(sprite) = provider.get_sprite(*class, *part_id, *state_id) {
                        report.theme_sprite_hits += 1;
                        draw_nine_slice_state_id(fb, w, h, sprite, *state_id, *rect, Some(eff_clip));
                    } else {
                        report.theme_sprite_misses += 1;
                        if let Some(fill) = provider.fallback_fill(*class, *part_id, *state_id) {
                            fill_rect_clipped(fb, w, *rect, fill, eff_clip);
                        }
                    }
                }
                WinDrawCall::DrawThemeText {
                    text,
                    rect,
                    style,
                    ..
                } => {
                    draw_text_in_rect(fb, w, text, *rect, *style, active_clip);
                }
                WinDrawCall::ExtTextOut {
                    x,
                    y,
                    clip_rect,
                    opaque_bg,
                    text,
                    style,
                } => {
                    let eff_clip = match clip_rect {
                        Some(c) => active_clip.intersect(c.normalize()),
                        None => active_clip,
                    };
                    if let Some(bg) = opaque_bg {
                        if let Some(c) = clip_rect {
                            fill_rect_clipped(fb, w, *c, *bg, eff_clip);
                        } else {
                            let text_w = measure_text_width(text, *style);
                            let text_h = glyph_cell_height(*style);
                            fill_rect_clipped(
                                fb,
                                w,
                                Rect::from_xywh(*x, *y, text_w, text_h),
                                *bg,
                                eff_clip,
                            );
                        }
                    }
                    draw_text_at(fb, w, *x, *y, text, *style, eff_clip);
                }
                WinDrawCall::DrawIconEx {
                    x,
                    y,
                    width,
                    height,
                    icon_id,
                    pixels,
                } => {
                    let bmp = pixels
                        .as_ref()
                        .or_else(|| provider.get_icon(*icon_id, *width, *height));
                    if let Some(src) = bmp {
                        let dst_rect = Rect::from_xywh(*x, *y, *width as i32, *height as i32);
                        let src_rect = Rect::from_xywh(0, 0, src.width as i32, src.height as i32);
                        alpha_blend_clipped(
                            fb,
                            w,
                            dst_rect,
                            src,
                            src_rect,
                            BlendOp::default(),
                            active_clip,
                        );
                    }
                }
                WinDrawCall::BitBlt {
                    dst_x,
                    dst_y,
                    width,
                    height,
                    src,
                    src_x,
                    src_y,
                    rop,
                } => {
                    let dst_rect = Rect::from_xywh(*dst_x, *dst_y, *width as i32, *height as i32);
                    let src_rect = Rect::from_xywh(*src_x, *src_y, *width as i32, *height as i32);
                    stretch_blt_clipped(fb, w, dst_rect, src, src_rect, *rop, active_clip);
                }
                WinDrawCall::StretchBlt {
                    dst_rect,
                    src,
                    src_rect,
                    rop,
                } => {
                    stretch_blt_clipped(fb, w, *dst_rect, src, *src_rect, *rop, active_clip);
                }
                WinDrawCall::AlphaBlend {
                    dst_rect,
                    src,
                    src_rect,
                    blend,
                } => {
                    alpha_blend_clipped(fb, w, *dst_rect, src, *src_rect, *blend, active_clip);
                }
                WinDrawCall::Line {
                    x0,
                    y0,
                    x1,
                    y1,
                    color,
                    thickness,
                } => {
                    draw_line_clipped(fb, w, *x0, *y0, *x1, *y1, *color, *thickness, active_clip);
                }
            }
        }

        report
    }

    fn draw_edge(&self, fb: &mut [u8], fb_w: u32, rect: Rect, edge: u32, flags: u32, clip: Rect) {
        let mut r = rect.normalize();
        if r.is_empty() {
            return;
        }

        let is_flat = (flags & BF_FLAT) != 0;
        let is_mono = (flags & BF_MONO) != 0;
        let is_soft = (flags & BF_SOFT) != 0;

        // Outer border pass.
        if (edge & (BDR_RAISEDOUTER | BDR_SUNKENOUTER)) != 0 {
            let raised = (edge & BDR_RAISEDOUTER) != 0;
            let (tl, br) = if is_mono {
                (self.palette.window_frame, self.palette.window_frame)
            } else if is_flat {
                (self.palette.btn_shadow, self.palette.btn_shadow)
            } else if raised {
                let tl = if is_soft {
                    self.palette.btn_highlight
                } else {
                    self.palette.btn_light
                };
                (tl, self.palette.btn_dk_shadow)
            } else {
                let tl = if is_soft {
                    self.palette.btn_dk_shadow
                } else {
                    self.palette.btn_shadow
                };
                (tl, self.palette.btn_highlight)
            };
            draw_bevel_ring(fb, fb_w, r, flags, tl, br, clip);
            r = shrink_rect_by_flags(r, flags);
        }

        // Inner border pass.
        if !r.is_empty() && (edge & (BDR_RAISEDINNER | BDR_SUNKENINNER)) != 0 {
            let raised = (edge & BDR_RAISEDINNER) != 0;
            let (tl, br) = if is_mono {
                (self.palette.window_bg, self.palette.window_bg)
            } else if is_flat {
                (self.palette.btn_face, self.palette.btn_face)
            } else if raised {
                let tl = if is_soft {
                    self.palette.btn_light
                } else {
                    self.palette.btn_highlight
                };
                (tl, self.palette.btn_shadow)
            } else {
                let tl = if is_soft {
                    self.palette.btn_shadow
                } else {
                    self.palette.btn_dk_shadow
                };
                (tl, self.palette.btn_light)
            };
            draw_bevel_ring(fb, fb_w, r, flags, tl, br, clip);
            r = shrink_rect_by_flags(r, flags);
        }

        if (flags & BF_MIDDLE) != 0 && !r.is_empty() {
            fill_rect_clipped(fb, fb_w, r, self.palette.btn_face, clip);
        }
    }

    fn draw_frame_control(
        &self,
        fb: &mut [u8],
        fb_w: u32,
        rect: Rect,
        control_type: u32,
        state: u32,
        clip: Rect,
    ) {
        let r = rect.normalize();
        if r.is_empty() {
            return;
        }

        let pushed = (state & DFCS_PUSHED) != 0;
        let inactive = (state & DFCS_INACTIVE) != 0;
        let glyph_color = if inactive {
            self.palette.gray_text
        } else {
            self.palette.btn_text
        };

        match control_type {
            DFC_CAPTION => {
                let edge = if pushed { EDGE_SUNKEN } else { EDGE_RAISED };
                self.draw_edge(
                    fb,
                    fb_w,
                    r,
                    edge,
                    BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM | BF_MIDDLE,
                    clip,
                );
                let sub = state & 0x001F;
                let offset = if pushed { 1 } else { 0 };
                let cx = r.left + r.width() / 2 + offset;
                let cy = r.top + r.height() / 2 + offset;
                match sub {
                    DFCS_CAPTIONCLOSE => {
                        draw_line_clipped(fb, fb_w, cx - 3, cy - 3, cx + 3, cy + 3, glyph_color, 1, clip);
                        draw_line_clipped(fb, fb_w, cx + 3, cy - 3, cx - 3, cy + 3, glyph_color, 1, clip);
                    }
                    DFCS_CAPTIONMIN => {
                        fill_rect_clipped(fb, fb_w, Rect::from_xywh(cx - 3, cy + 2, 7, 2), glyph_color, clip);
                    }
                    DFCS_CAPTIONMAX => {
                        frame_rect_clipped(fb, fb_w, Rect::from_xywh(cx - 4, cy - 3, 9, 7), glyph_color, 1, clip);
                        fill_rect_clipped(fb, fb_w, Rect::from_xywh(cx - 4, cy - 3, 9, 2), glyph_color, clip);
                    }
                    DFCS_CAPTIONRESTORE => {
                        frame_rect_clipped(fb, fb_w, Rect::from_xywh(cx - 2, cy - 4, 6, 5), glyph_color, 1, clip);
                        frame_rect_clipped(fb, fb_w, Rect::from_xywh(cx - 4, cy - 1, 6, 5), glyph_color, 1, clip);
                    }
                    DFCS_CAPTIONHELP => {
                        let style = TextStyle {
                            font_height: 7,
                            bold: true,
                            color: glyph_color,
                            flags: DT_CENTER | DT_VCENTER,
                        };
                        draw_text_in_rect(fb, fb_w, "?", r, style, clip);
                    }
                    _ => {}
                }
            }
            DFC_BUTTON => {
                let sub = state & 0x001F;
                if (sub & DFCS_BUTTONPUSH) != 0 {
                    let edge = if pushed { EDGE_SUNKEN } else { EDGE_RAISED };
                    self.draw_edge(
                        fb,
                        fb_w,
                        r,
                        edge,
                        BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM | BF_MIDDLE,
                        clip,
                    );
                } else if (sub & DFCS_BUTTONRADIO) != 0 {
                    fill_rect_clipped(fb, fb_w, r, self.palette.window_bg, clip);
                    self.draw_edge(
                        fb,
                        fb_w,
                        r,
                        EDGE_SUNKEN,
                        BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM,
                        clip,
                    );
                    if (state & DFCS_CHECKED) != 0 {
                        let cx = r.left + r.width() / 2;
                        let cy = r.top + r.height() / 2;
                        fill_rect_clipped(
                            fb,
                            fb_w,
                            Rect::from_xywh(cx - 2, cy - 2, 4, 4),
                            glyph_color,
                            clip,
                        );
                    }
                } else if sub == DFCS_BUTTONCHECK {
                    fill_rect_clipped(fb, fb_w, r, self.palette.window_bg, clip);
                    self.draw_edge(
                        fb,
                        fb_w,
                        r,
                        EDGE_SUNKEN,
                        BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM,
                        clip,
                    );
                    if (state & DFCS_CHECKED) != 0 {
                        let cx = r.left + r.width() / 2;
                        let cy = r.top + r.height() / 2;
                        draw_line_clipped(fb, fb_w, cx - 3, cy, cx - 1, cy + 2, glyph_color, 1, clip);
                        draw_line_clipped(fb, fb_w, cx - 1, cy + 2, cx + 3, cy - 2, glyph_color, 1, clip);
                    }
                }
            }
            DFC_SCROLL => {
                let edge = if pushed { EDGE_SUNKEN } else { EDGE_RAISED };
                self.draw_edge(
                    fb,
                    fb_w,
                    r,
                    edge,
                    BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM | BF_MIDDLE,
                    clip,
                );
                let sub = state & 0x001F;
                let cx = r.left + r.width() / 2;
                let cy = r.top + r.height() / 2;
                match sub {
                    DFCS_SCROLLUP => {
                        for row in 0..3 {
                            fill_rect_clipped(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - row, cy - 1 + row, row * 2 + 1, 1),
                                glyph_color,
                                clip,
                            );
                        }
                    }
                    DFCS_SCROLLDOWN => {
                        for row in 0..3 {
                            fill_rect_clipped(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - (2 - row), cy - 1 + row, (2 - row) * 2 + 1, 1),
                                glyph_color,
                                clip,
                            );
                        }
                    }
                    DFCS_SCROLLLEFT => {
                        for col in 0..3 {
                            fill_rect_clipped(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - 1 + col, cy - col, 1, col * 2 + 1),
                                glyph_color,
                                clip,
                            );
                        }
                    }
                    DFCS_SCROLLRIGHT => {
                        for col in 0..3 {
                            fill_rect_clipped(
                                fb,
                                fb_w,
                                Rect::from_xywh(cx - 1 + col, cy - (2 - col), 1, (2 - col) * 2 + 1),
                                glyph_color,
                                clip,
                            );
                        }
                    }
                    _ => {}
                }
            }
            _ => {
                self.draw_edge(
                    fb,
                    fb_w,
                    r,
                    EDGE_RAISED,
                    BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM | BF_MIDDLE,
                    clip,
                );
            }
        }
    }
}

#[inline]
fn shrink_rect_by_flags(mut r: Rect, flags: u32) -> Rect {
    if (flags & BF_LEFT) != 0 {
        r.left += 1;
    }
    if (flags & BF_TOP) != 0 {
        r.top += 1;
    }
    if (flags & BF_RIGHT) != 0 {
        r.right -= 1;
    }
    if (flags & BF_BOTTOM) != 0 {
        r.bottom -= 1;
    }
    r
}

fn draw_bevel_ring(
    fb: &mut [u8],
    fb_w: u32,
    r: Rect,
    flags: u32,
    tl_color: Rgba,
    br_color: Rgba,
    clip: Rect,
) {
    if (flags & BF_TOP) != 0 {
        fill_rect_clipped(fb, fb_w, Rect::new(r.left, r.top, r.right, r.top + 1), tl_color, clip);
    }
    if (flags & BF_LEFT) != 0 {
        fill_rect_clipped(fb, fb_w, Rect::new(r.left, r.top, r.left + 1, r.bottom), tl_color, clip);
    }
    if (flags & BF_BOTTOM) != 0 {
        fill_rect_clipped(
            fb,
            fb_w,
            Rect::new(r.left, r.bottom - 1, r.right, r.bottom),
            br_color,
            clip,
        );
    }
    if (flags & BF_RIGHT) != 0 {
        fill_rect_clipped(
            fb,
            fb_w,
            Rect::new(r.right - 1, r.top, r.right, r.bottom),
            br_color,
            clip,
        );
    }
}

#[inline]
fn put_pixel_clipped(fb: &mut [u8], fb_w: u32, x: i32, y: i32, color: Rgba, clip: Rect) {
    if !clip.contains(x, y) {
        return;
    }
    let idx = ((y as usize)
        .saturating_mul(fb_w as usize)
        .saturating_add(x as usize))
    .saturating_mul(4);
    if idx + 4 > fb.len() {
        return;
    }
    if color.a == 255 {
        fb[idx] = color.r;
        fb[idx + 1] = color.g;
        fb[idx + 2] = color.b;
        fb[idx + 3] = 255;
    } else if color.a > 0 {
        let sa = color.a as u32;
        let inv = 255 - sa;
        fb[idx] = ((color.r as u32 * sa + fb[idx] as u32 * inv + 127) / 255) as u8;
        fb[idx + 1] = ((color.g as u32 * sa + fb[idx + 1] as u32 * inv + 127) / 255) as u8;
        fb[idx + 2] = ((color.b as u32 * sa + fb[idx + 2] as u32 * inv + 127) / 255) as u8;
        fb[idx + 3] = (sa + (fb[idx + 3] as u32 * inv + 127) / 255).min(255) as u8;
    }
}

fn fill_rect_clipped(fb: &mut [u8], fb_w: u32, rect: Rect, color: Rgba, clip: Rect) {
    let draw = rect.normalize().intersect(clip);
    if draw.is_empty() || color.a == 0 {
        return;
    }
    for y in draw.top..draw.bottom {
        for x in draw.left..draw.right {
            put_pixel_clipped(fb, fb_w, x, y, color, clip);
        }
    }
}

fn frame_rect_clipped(
    fb: &mut [u8],
    fb_w: u32,
    rect: Rect,
    color: Rgba,
    thickness: u32,
    clip: Rect,
) {
    let r = rect.normalize();
    let t = thickness.max(1) as i32;
    if r.is_empty() {
        return;
    }
    fill_rect_clipped(fb, fb_w, Rect::new(r.left, r.top, r.right, (r.top + t).min(r.bottom)), color, clip);
    fill_rect_clipped(fb, fb_w, Rect::new(r.left, (r.bottom - t).max(r.top), r.right, r.bottom), color, clip);
    fill_rect_clipped(fb, fb_w, Rect::new(r.left, r.top, (r.left + t).min(r.right), r.bottom), color, clip);
    fill_rect_clipped(fb, fb_w, Rect::new((r.right - t).max(r.left), r.top, r.right, r.bottom), color, clip);
}

fn gradient_fill_clipped(
    fb: &mut [u8],
    fb_w: u32,
    rect: Rect,
    start: Rgba,
    end: Rgba,
    direction: GradientDirection,
    clip: Rect,
) {
    let r = rect.normalize();
    let draw = r.intersect(clip);
    if draw.is_empty() {
        return;
    }
    let span = match direction {
        GradientDirection::Horizontal => (r.width() - 1).max(1) as i64,
        GradientDirection::Vertical => (r.height() - 1).max(1) as i64,
    };

    for y in draw.top..draw.bottom {
        for x in draw.left..draw.right {
            let pos = match direction {
                GradientDirection::Horizontal => (x - r.left) as i64,
                GradientDirection::Vertical => (y - r.top) as i64,
            };
            let lerp = |a: u8, b: u8| -> u8 {
                let v = (a as i64) * (span - pos) + (b as i64) * pos;
                ((v + span / 2) / span).clamp(0, 255) as u8
            };
            let c = Rgba::new(
                lerp(start.r, end.r),
                lerp(start.g, end.g),
                lerp(start.b, end.b),
                lerp(start.a, end.a),
            );
            put_pixel_clipped(fb, fb_w, x, y, c, clip);
        }
    }
}

fn stretch_blt_clipped(
    fb: &mut [u8],
    fb_w: u32,
    dst_rect: Rect,
    src: &BitmapData,
    src_rect: Rect,
    rop: u32,
    clip: Rect,
) {
    let dst = dst_rect.normalize();
    let draw = dst.intersect(clip);
    if draw.is_empty() {
        return;
    }
    let dw = dst.width() as u64;
    let dh = dst.height() as u64;
    let sr = src_rect.normalize();
    let sw = sr.width().max(0) as u64;
    let sh = sr.height().max(0) as u64;

    for py in draw.top..draw.bottom {
        let dy = (py - dst.top) as u64;
        let sy = if sh == 0 {
            sr.top
        } else {
            sr.top + ((dy * sh) / dh).min(sh - 1) as i32
        };
        for px in draw.left..draw.right {
            let dx = (px - dst.left) as u64;
            let sx = if sw == 0 {
                sr.left
            } else {
                sr.left + ((dx * sw) / dw).min(sw - 1) as i32
            };
            let idx = ((py as usize)
                .saturating_mul(fb_w as usize)
                .saturating_add(px as usize))
            .saturating_mul(4);
            if idx + 4 > fb.len() {
                continue;
            }
            let sp = if sx >= 0 && sy >= 0 {
                src.pixel_at(sx as u32, sy as u32).unwrap_or([0, 0, 0, 255])
            } else {
                [0, 0, 0, 255]
            };
            let dp = [fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]];
            let out = apply_rop(sp, dp, rop);
            fb[idx] = out[0];
            fb[idx + 1] = out[1];
            fb[idx + 2] = out[2];
            fb[idx + 3] = out[3];
        }
    }
}

#[inline]
fn apply_rop(src: [u8; 4], dst: [u8; 4], rop: u32) -> [u8; 4] {
    match rop {
        ROP_SRCCOPY => [src[0], src[1], src[2], 255],
        ROP_SRCPAINT => [src[0] | dst[0], src[1] | dst[1], src[2] | dst[2], 255],
        ROP_SRCAND => [src[0] & dst[0], src[1] & dst[1], src[2] & dst[2], 255],
        ROP_SRCINVERT => [src[0] ^ dst[0], src[1] ^ dst[1], src[2] ^ dst[2], 255],
        ROP_NOTSRCCOPY => [!src[0], !src[1], !src[2], 255],
        ROP_DSTINVERT => [!dst[0], !dst[1], !dst[2], 255],
        ROP_BLACKNESS => [0, 0, 0, 255],
        ROP_WHITENESS => [255, 255, 255, 255],
        _ => [src[0], src[1], src[2], 255],
    }
}

fn alpha_blend_clipped(
    fb: &mut [u8],
    fb_w: u32,
    dst_rect: Rect,
    src: &BitmapData,
    src_rect: Rect,
    blend: BlendOp,
    clip: Rect,
) {
    let dst = dst_rect.normalize();
    let draw = dst.intersect(clip);
    if draw.is_empty() || blend.source_constant_alpha == 0 {
        return;
    }
    let sr = src_rect.normalize();
    if sr.is_empty() {
        return;
    }
    let dw = dst.width() as u64;
    let dh = dst.height() as u64;
    let sw = sr.width() as u64;
    let sh = sr.height() as u64;
    let sca = blend.source_constant_alpha as u32;

    for py in draw.top..draw.bottom {
        let dy = (py - dst.top) as u64;
        let sy = sr.top + ((dy * sh) / dh).min(sh - 1) as i32;
        for px in draw.left..draw.right {
            let dx = (px - dst.left) as u64;
            let sx = sr.left + ((dx * sw) / dw).min(sw - 1) as i32;
            if sx < 0 || sy < 0 {
                continue;
            }
            let Some(sp) = src.pixel_at(sx as u32, sy as u32) else {
                continue;
            };
            let idx = ((py as usize)
                .saturating_mul(fb_w as usize)
                .saturating_add(px as usize))
            .saturating_mul(4);
            if idx + 4 > fb.len() {
                continue;
            }

            let eff_a = if blend.per_pixel_alpha {
                ((sp[3] as u32) * sca + 127) / 255
            } else {
                sca
            };
            if eff_a == 0 {
                continue;
            }
            let inv = 255 - eff_a;
            let dr = fb[idx] as u32;
            let dg = fb[idx + 1] as u32;
            let db = fb[idx + 2] as u32;
            let da = fb[idx + 3] as u32;

            if blend.premultiplied {
                let sr_p = ((sp[0] as u32) * sca + 127) / 255;
                let sg_p = ((sp[1] as u32) * sca + 127) / 255;
                let sb_p = ((sp[2] as u32) * sca + 127) / 255;
                fb[idx] = (sr_p + (dr * inv + 127) / 255).min(255) as u8;
                fb[idx + 1] = (sg_p + (dg * inv + 127) / 255).min(255) as u8;
                fb[idx + 2] = (sb_p + (db * inv + 127) / 255).min(255) as u8;
                fb[idx + 3] = (eff_a + (da * inv + 127) / 255).min(255) as u8;
            } else {
                fb[idx] = ((sp[0] as u32 * eff_a + dr * inv + 127) / 255) as u8;
                fb[idx + 1] = ((sp[1] as u32 * eff_a + dg * inv + 127) / 255) as u8;
                fb[idx + 2] = ((sp[2] as u32 * eff_a + db * inv + 127) / 255) as u8;
                fb[idx + 3] = (eff_a + (da * inv + 127) / 255).min(255) as u8;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_line_clipped(
    fb: &mut [u8],
    fb_w: u32,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    color: Rgba,
    thickness: u32,
    clip: Rect,
) {
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let half = (thickness.max(1) as i32) / 2;
    let size = thickness.max(1) as i32;

    loop {
        if size <= 1 {
            put_pixel_clipped(fb, fb_w, x0, y0, color, clip);
        } else {
            fill_rect_clipped(
                fb,
                fb_w,
                Rect::from_xywh(x0 - half, y0 - half, size, size),
                color,
                clip,
            );
        }
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = err * 2;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

#[inline]
fn glyph_scale(style: TextStyle) -> i32 {
    (style.font_height / 7).max(1) as i32
}

#[inline]
fn glyph_cell_height(style: TextStyle) -> i32 {
    7 * glyph_scale(style)
}

fn measure_text_width(text: &str, style: TextStyle) -> i32 {
    let scale = glyph_scale(style);
    let advance = 6 * scale;
    let count = text.chars().count() as i32;
    if count == 0 {
        0
    } else {
        count * advance - scale + if style.bold { 1 } else { 0 }
    }
}

fn draw_text_in_rect(
    fb: &mut [u8],
    fb_w: u32,
    text: &str,
    rect: Rect,
    style: TextStyle,
    clip: Rect,
) {
    let r = rect.normalize();
    let eff_clip = r.intersect(clip);
    if eff_clip.is_empty() || text.is_empty() {
        return;
    }

    let tw = measure_text_width(text, style);
    let th = glyph_cell_height(style);

    let x = if (style.flags & DT_CENTER) != 0 {
        r.left + (r.width() - tw) / 2
    } else if (style.flags & DT_RIGHT) != 0 {
        r.right - tw
    } else {
        r.left
    };

    let y = if (style.flags & DT_VCENTER) != 0 {
        r.top + (r.height() - th) / 2
    } else if (style.flags & DT_BOTTOM) != 0 {
        r.bottom - th
    } else {
        r.top
    };

    draw_text_at(fb, fb_w, x, y, text, style, eff_clip);
}

fn draw_text_at(
    fb: &mut [u8],
    fb_w: u32,
    x: i32,
    y: i32,
    text: &str,
    style: TextStyle,
    clip: Rect,
) {
    if clip.is_empty() || text.is_empty() {
        return;
    }
    let scale = glyph_scale(style);
    let mut cursor_x = x;

    for ch in text.chars() {
        let rows = glyph_5x7(ch);
        for (row_idx, &bits) in rows.iter().enumerate() {
            for col_idx in 0..5 {
                if (bits & (1 << (4 - col_idx))) != 0 {
                    let px = cursor_x + col_idx * scale;
                    let py = y + (row_idx as i32) * scale;
                    fill_rect_clipped(
                        fb,
                        fb_w,
                        Rect::from_xywh(px, py, scale, scale),
                        style.color,
                        clip,
                    );
                    if style.bold {
                        fill_rect_clipped(
                            fb,
                            fb_w,
                            Rect::from_xywh(px + 1, py, scale, scale),
                            style.color,
                            clip,
                        );
                    }
                }
            }
        }
        cursor_x += 6 * scale;
    }
}

/// Compact 5x7 uppercase/ASCII bitmap glyph table for `#![no_std]` text rasterization.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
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
        _ => [0x1F, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1F],
    }
}
