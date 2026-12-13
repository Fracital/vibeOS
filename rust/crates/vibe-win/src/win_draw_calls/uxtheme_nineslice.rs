//! NT 5.1 `uxtheme.dll` `CImageFile::DrawBackground` and `DrawNineGrid2`
//! nine-slice renderer.
//!
//! Reference files studied:
//! - `shell/themes/uxtheme/imagefile.h` (`DIBINFO`, `CImageFile`)
//! - `shell/themes/uxtheme/imagefile.cpp` (`CImageFile::DrawBackground`,
//!   `CImageFile::DrawImageInfo`, `CImageFile::DrawBackgroundDNG`,
//!   `CImageFile::GetOffsets`)
//! - `shell/themes/uxtheme/ninegrid2.cpp` (`DrawNineGrid2`, `DNG_DrawRow`)

use alloc::vec::Vec;

use super::call_stream::{Rect, TRANSPARENT_MAGENTA};

/// Four-edge sizing margins (`MARGINS` in `uxtheme.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SizingMargins {
    pub left: u32,
    pub right: u32,
    pub top: u32,
    pub bottom: u32,
}

impl SizingMargins {
    #[inline]
    pub const fn new(left: u32, right: u32, top: u32, bottom: u32) -> Self {
        Self {
            left,
            right,
            top,
            bottom,
        }
    }

    #[inline]
    pub const fn uniform(margin: u32) -> Self {
        Self {
            left: margin,
            right: margin,
            top: margin,
            bottom: margin,
        }
    }
}

/// UxTheme `SIZINGTYPE` (`tmschema.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SizingType {
    /// `ST_TRUESIZE`: draw image at its native 1:1 size without nine-slicing.
    TrueSize,
    /// `ST_STRETCH`: stretch the 4 edges and center cell to fill `dst_rect`.
    #[default]
    Stretch,
    /// `ST_TILE`: tile the 4 edges and center cell to fill `dst_rect`.
    Tile,
}

/// UxTheme `IMAGELAYOUT` (`tmschema.h`) for state-strip atlases.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ImageLayout {
    /// `IL_VERTICAL`: states are stacked top-to-bottom.
    #[default]
    Vertical,
    /// `IL_HORIZONTAL`: states are laid out left-to-right.
    Horizontal,
}

/// Horizontal alignment for `SizingType::TrueSize` (`HALIGN` in `tmschema.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum HAlign {
    #[default]
    Left,
    Center,
    Right,
}

/// Vertical alignment for `SizingType::TrueSize` (`VALIGN` in `tmschema.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum VAlign {
    #[default]
    Top,
    Center,
    Bottom,
}

/// Pixel compositing mode for a `NineSliceSprite`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AlphaMode {
    /// Opaque copy (destination alpha forced to 255).
    #[default]
    Opaque,
    /// Straight (non-premultiplied) per-pixel alpha blending over destination.
    StraightAlpha,
    /// Premultiplied per-pixel alpha (`AC_SRC_OVER` + `AC_SRC_ALPHA`, used by
    /// Windows XP 32-bit theme DIBs).
    PremultipliedAlpha,
}

/// Nine-slice visual style sprite sheet with state-strip metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NineSliceSprite {
    /// Total sprite sheet width in pixels.
    pub width: u32,
    /// Total sprite sheet height in pixels.
    pub height: u32,
    /// Tightly packed RGBA8888 pixel buffer (`width * height * 4` bytes).
    pub pixels: Vec<u8>,
    /// Unstretched corner and border margins.
    pub margins: SizingMargins,
    /// Sizing behavior for edges and center (`TrueSize`, `Stretch`, `Tile`).
    pub sizing_type: SizingType,
    /// Orientation of the state strip (`Vertical` or `Horizontal`).
    pub image_layout: ImageLayout,
    /// Number of state frames packed into this sprite strip (minimum 1).
    pub image_count: u32,
    /// Optional Win32 `COLORREF` (`0x00BBGGRR`) chroma-key color to skip
    /// (typically `Some(0x00FF_00FF)` magenta).
    pub transparent_color: Option<u32>,
    /// Per-pixel alpha compositing mode.
    pub alpha_mode: AlphaMode,
    /// When true (`DIBINFO::fBorderOnly`), skip drawing the center cell.
    pub border_only: bool,
    /// Horizontal alignment used when `sizing_type == SizingType::TrueSize`.
    pub h_align: HAlign,
    /// Vertical alignment used when `sizing_type == SizingType::TrueSize`.
    pub v_align: VAlign,
}

impl NineSliceSprite {
    /// Create a single-state stretchable nine-slice sprite with magenta chroma-key disabled.
    pub fn new(width: u32, height: u32, pixels: Vec<u8>, margins: SizingMargins) -> Self {
        Self {
            width,
            height,
            pixels,
            margins,
            sizing_type: SizingType::Stretch,
            image_layout: ImageLayout::Vertical,
            image_count: 1,
            transparent_color: None,
            alpha_mode: AlphaMode::Opaque,
            border_only: false,
            h_align: HAlign::Left,
            v_align: VAlign::Top,
        }
    }

    /// Enable the standard UxTheme magenta (`0x00FF00FF`) chroma-key.
    pub fn with_magenta_key(mut self) -> Self {
        self.transparent_color = Some(TRANSPARENT_MAGENTA);
        self
    }

    pub fn with_sizing_type(mut self, sizing_type: SizingType) -> Self {
        self.sizing_type = sizing_type;
        self
    }

    pub fn with_state_strip(mut self, layout: ImageLayout, image_count: u32) -> Self {
        self.image_layout = layout;
        self.image_count = image_count.max(1);
        self
    }

    pub fn with_alpha_mode(mut self, alpha_mode: AlphaMode) -> Self {
        self.alpha_mode = alpha_mode;
        self
    }

    pub fn with_border_only(mut self, border_only: bool) -> Self {
        self.border_only = border_only;
        self
    }

    pub fn with_alignment(mut self, h_align: HAlign, v_align: VAlign) -> Self {
        self.h_align = h_align;
        self.v_align = v_align;
        self
    }

    /// Convert a 1-based Win32 UxTheme `iStateId` into a 0-based state index
    /// clamped to `0..image_count` (matching `CImageFile::GetOffsets`).
    #[inline]
    pub fn state_index_from_id(&self, state_id: i32) -> u32 {
        let count = self.image_count.max(1);
        if state_id <= 1 {
            0
        } else {
            let idx = (state_id - 1) as u32;
            idx.min(count - 1)
        }
    }

    /// Compute the source sub-rectangle `(x, y, single_w, single_h)` for a
    /// 0-based `state_index` clamped to `0..image_count`.
    #[inline]
    pub fn state_subrect(&self, state_index: u32) -> (u32, u32, u32, u32) {
        let count = self.image_count.max(1);
        let clamped = state_index.min(count - 1);
        match self.image_layout {
            ImageLayout::Vertical => {
                let single_h = self.height / count;
                (0, clamped.saturating_mul(single_h), self.width, single_h)
            }
            ImageLayout::Horizontal => {
                let single_w = self.width / count;
                (clamped.saturating_mul(single_w), 0, single_w, self.height)
            }
        }
    }

    #[inline]
    fn sample(&self, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y as usize)
            .saturating_mul(self.width as usize)
            .saturating_add(x as usize))
        .saturating_mul(4);
        if idx + 4 <= self.pixels.len() {
            [
                self.pixels[idx],
                self.pixels[idx + 1],
                self.pixels[idx + 2],
                self.pixels[idx + 3],
            ]
        } else {
            [0, 0, 0, 0]
        }
    }
}

/// Composite a single source pixel onto the RGBA32 framebuffer according to
/// the sprite's chroma-key and alpha compositing settings.
#[inline]
fn composite_pixel(
    fb: &mut [u8],
    fb_w: u32,
    dst_x: i32,
    dst_y: i32,
    src: [u8; 4],
    transparent_color: Option<u32>,
    alpha_mode: AlphaMode,
) {
    if let Some(cr) = transparent_color {
        let src_rgb = (src[0] as u32) | ((src[1] as u32) << 8) | ((src[2] as u32) << 16);
        if src_rgb == (cr & 0x00FF_FFFF) {
            return;
        }
    }

    let idx = ((dst_y as usize)
        .saturating_mul(fb_w as usize)
        .saturating_add(dst_x as usize))
    .saturating_mul(4);
    if idx + 4 > fb.len() {
        return;
    }

    match alpha_mode {
        AlphaMode::Opaque => {
            fb[idx] = src[0];
            fb[idx + 1] = src[1];
            fb[idx + 2] = src[2];
            fb[idx + 3] = 255;
        }
        AlphaMode::StraightAlpha => {
            let sa = src[3] as u32;
            if sa == 0 {
                return;
            }
            if sa == 255 {
                fb[idx] = src[0];
                fb[idx + 1] = src[1];
                fb[idx + 2] = src[2];
                fb[idx + 3] = 255;
                return;
            }
            let inv = 255 - sa;
            let dr = fb[idx] as u32;
            let dg = fb[idx + 1] as u32;
            let db = fb[idx + 2] as u32;
            let da = fb[idx + 3] as u32;
            fb[idx] = ((src[0] as u32 * sa + dr * inv + 127) / 255) as u8;
            fb[idx + 1] = ((src[1] as u32 * sa + dg * inv + 127) / 255) as u8;
            fb[idx + 2] = ((src[2] as u32 * sa + db * inv + 127) / 255) as u8;
            fb[idx + 3] = (sa + (da * inv + 127) / 255).min(255) as u8;
        }
        AlphaMode::PremultipliedAlpha => {
            let sa = src[3] as u32;
            if sa == 0 && src[0] == 0 && src[1] == 0 && src[2] == 0 {
                return;
            }
            if sa == 255 {
                fb[idx] = src[0];
                fb[idx + 1] = src[1];
                fb[idx + 2] = src[2];
                fb[idx + 3] = 255;
                return;
            }
            let inv = 255 - sa;
            let dr = fb[idx] as u32;
            let dg = fb[idx + 1] as u32;
            let db = fb[idx + 2] as u32;
            let da = fb[idx + 3] as u32;
            fb[idx] = ((src[0] as u32) + (dr * inv + 127) / 255).min(255) as u8;
            fb[idx + 1] = ((src[1] as u32) + (dg * inv + 127) / 255).min(255) as u8;
            fb[idx + 2] = ((src[2] as u32) + (db * inv + 127) / 255).min(255) as u8;
            fb[idx + 3] = (sa + (da * inv + 127) / 255).min(255) as u8;
        }
    }
}

/// Map a destination offset `d` in `0..dst_len` to a source offset in `0..src_len`.
#[inline]
fn map_coord(d: u32, dst_len: u32, src_len: u32, tile: bool) -> u32 {
    if src_len <= 1 || dst_len == 0 {
        0
    } else if tile {
        d % src_len
    } else if dst_len == src_len {
        d
    } else {
        (((d as u64) * (src_len as u64)) / (dst_len as u64)).min((src_len - 1) as u64) as u32
    }
}

/// Render a single cell of the 9-grid from `(src_x, src_y, src_w, src_h)` into
/// `(dst_x, dst_y, dst_w, dst_h)` clipped to `eff_clip`.
#[allow(clippy::too_many_arguments)]
fn draw_cell(
    fb: &mut [u8],
    fb_w: u32,
    sprite: &NineSliceSprite,
    src_x: u32,
    src_y: u32,
    src_w: u32,
    src_h: u32,
    dst_x: i32,
    dst_y: i32,
    dst_w: u32,
    dst_h: u32,
    tile_x: bool,
    tile_y: bool,
    eff_clip: Rect,
) {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return;
    }

    let cell_rect = Rect::from_xywh(dst_x, dst_y, dst_w as i32, dst_h as i32);
    let draw_rect = cell_rect.intersect(eff_clip);
    if draw_rect.is_empty() {
        return;
    }

    for py in draw_rect.top..draw_rect.bottom {
        let local_dy = (py - dst_y) as u32;
        let sy = src_y + map_coord(local_dy, dst_h, src_h, tile_y);
        for px in draw_rect.left..draw_rect.right {
            let local_dx = (px - dst_x) as u32;
            let sx = src_x + map_coord(local_dx, dst_w, src_w, tile_x);
            let src_px = sprite.sample(sx, sy);
            composite_pixel(
                fb,
                fb_w,
                px,
                py,
                src_px,
                sprite.transparent_color,
                sprite.alpha_mode,
            );
        }
    }
}

/// Execute NT 5.1 `CImageFile::DrawBackground` nine-slice rendering into an
/// RGBA32 framebuffer using a 0-based `state_index` (clamped to `0..image_count`).
pub fn draw_nine_slice(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    sprite: &NineSliceSprite,
    state_index: u32,
    dst_rect: Rect,
    clip: Option<Rect>,
) {
    if fb_w == 0 || fb_h == 0 || sprite.width == 0 || sprite.height == 0 {
        return;
    }

    let dst = dst_rect.normalize();
    if dst.is_empty() {
        return;
    }

    let fb_bounds = Rect::new(0, 0, fb_w as i32, fb_h as i32);
    let mut eff_clip = dst.intersect(fb_bounds);
    if let Some(c) = clip {
        eff_clip = eff_clip.intersect(c.normalize());
    }
    if eff_clip.is_empty() {
        return;
    }

    let (base_sx, base_sy, sw, sh) = sprite.state_subrect(state_index);
    if sw == 0 || sh == 0 {
        return;
    }

    let dw = dst.width() as u32;
    let dh = dst.height() as u32;

    if sprite.sizing_type == SizingType::TrueSize {
        let ox = if dw > sw {
            match sprite.h_align {
                HAlign::Left => dst.left,
                HAlign::Center => dst.left + ((dw - sw) / 2) as i32,
                HAlign::Right => dst.right - sw as i32,
            }
        } else {
            dst.left
        };
        let oy = if dh > sh {
            match sprite.v_align {
                VAlign::Top => dst.top,
                VAlign::Center => dst.top + ((dh - sh) / 2) as i32,
                VAlign::Bottom => dst.bottom - sh as i32,
            }
        } else {
            dst.top
        };

        draw_cell(
            fb,
            fb_w,
            sprite,
            base_sx,
            base_sy,
            sw,
            sh,
            ox,
            oy,
            sw,
            sh,
            false,
            false,
            eff_clip,
        );
        return;
    }

    // Clamp source margins to source frame bounds.
    let ml = sprite.margins.left.min(sw);
    let mr = sprite.margins.right.min(sw.saturating_sub(ml));
    let mt = sprite.margins.top.min(sh);
    let mb = sprite.margins.bottom.min(sh.saturating_sub(mt));

    let s_mid_w = sw.saturating_sub(ml + mr);
    let s_mid_h = sh.saturating_sub(mt + mb);

    // Compute destination margin widths matching `DrawNineGrid2` (ninegrid2.cpp).
    let (dml, dmr, d_mid_w) = if dw > ml + mr {
        (ml, mr, dw - ml - mr)
    } else if dw == ml + mr {
        (ml, mr, 0)
    } else if ml + mr == 0 {
        (0, 0, dw)
    } else {
        let scaled_l = ((ml as u64 * dw as u64) / ((ml + mr) as u64)) as u32;
        (scaled_l, dw - scaled_l, 0)
    };

    let (dmt, dmb, d_mid_h) = if dh > mt + mb {
        (mt, mb, dh - mt - mb)
    } else if dh == mt + mb {
        (mt, mb, 0)
    } else if mt + mb == 0 {
        (0, 0, dh)
    } else {
        let scaled_t = ((mt as u64 * dh as u64) / ((mt + mb) as u64)) as u32;
        (scaled_t, dh - scaled_t, 0)
    };

    let tile = sprite.sizing_type == SizingType::Tile;

    let sx0 = base_sx;
    let sx1 = base_sx + ml;
    let sx2 = base_sx + ml + s_mid_w;

    let sy0 = base_sy;
    let sy1 = base_sy + mt;
    let sy2 = base_sy + mt + s_mid_h;

    let dx0 = dst.left;
    let dx1 = dst.left + dml as i32;
    let dx2 = dst.left + (dml + d_mid_w) as i32;

    let dy0 = dst.top;
    let dy1 = dst.top + dmt as i32;
    let dy2 = dst.top + (dmt + d_mid_h) as i32;

    // 4 unstretched corners (TL, TR, BL, BR).
    draw_cell(fb, fb_w, sprite, sx0, sy0, ml, mt, dx0, dy0, dml, dmt, false, false, eff_clip);
    draw_cell(fb, fb_w, sprite, sx2, sy0, mr, mt, dx2, dy0, dmr, dmt, false, false, eff_clip);
    draw_cell(fb, fb_w, sprite, sx0, sy2, ml, mb, dx0, dy2, dml, dmb, false, false, eff_clip);
    draw_cell(fb, fb_w, sprite, sx2, sy2, mr, mb, dx2, dy2, dmr, dmb, false, false, eff_clip);

    // 4 stretched/tiled edges (Top, Bottom, Left, Right).
    draw_cell(fb, fb_w, sprite, sx1, sy0, s_mid_w, mt, dx1, dy0, d_mid_w, dmt, tile, false, eff_clip);
    draw_cell(fb, fb_w, sprite, sx1, sy2, s_mid_w, mb, dx1, dy2, d_mid_w, dmb, tile, false, eff_clip);
    draw_cell(fb, fb_w, sprite, sx0, sy1, ml, s_mid_h, dx0, dy1, dml, d_mid_h, false, tile, eff_clip);
    draw_cell(fb, fb_w, sprite, sx2, sy1, mr, s_mid_h, dx2, dy1, dmr, d_mid_h, false, tile, eff_clip);

    // 1 stretched/tiled center (omitted when `border_only` is set).
    if !sprite.border_only {
        draw_cell(
            fb, fb_w, sprite, sx1, sy1, s_mid_w, s_mid_h, dx1, dy1, d_mid_w, d_mid_h, tile, tile,
            eff_clip,
        );
    }
}

/// Convenience wrapper that accepts a 1-based Win32 UxTheme `iStateId` and
/// slices `(state_id - 1)` clamped to `0..image_count`.
pub fn draw_nine_slice_state_id(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    sprite: &NineSliceSprite,
    state_id: i32,
    dst_rect: Rect,
    clip: Option<Rect>,
) {
    let state_index = sprite.state_index_from_id(state_id);
    draw_nine_slice(fb, fb_w, fb_h, sprite, state_index, dst_rect, clip);
}
