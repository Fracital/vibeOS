#![forbid(unsafe_code)]

//! Premultiplied-alpha bilinear and area-average RGBA icon resampler plus exact
//! Win32 `user32!TrackPopupMenuEx` context menu screen-clamping and positioning.
//!
//! PORT-REF: comctl32.dll:imagelist:ImageList_DrawEx
//! PORT-REF: user32.dll:mnloop:TrackPopupMenuEx
//! PORT-REF: win32kfull.sys:mncreate:FindBestPos

/// Win32 `TPM_LEFTALIGN`: menu left edge aligns to anchor X (default).
pub const TPM_LEFTALIGN: u32 = 0x0000;
/// Win32 `TPM_CENTERALIGN`: menu centers horizontally on anchor X.
pub const TPM_CENTERALIGN: u32 = 0x0004;
/// Win32 `TPM_RIGHTALIGN`: menu right edge aligns to anchor X.
pub const TPM_RIGHTALIGN: u32 = 0x0008;
/// Win32 `TPM_TOPALIGN`: menu top edge aligns to anchor Y (default).
pub const TPM_TOPALIGN: u32 = 0x0000;
/// Win32 `TPM_VCENTERALIGN`: menu centers vertically on anchor Y.
pub const TPM_VCENTERALIGN: u32 = 0x0010;
/// Win32 `TPM_BOTTOMALIGN`: menu bottom edge aligns to anchor Y.
pub const TPM_BOTTOMALIGN: u32 = 0x0020;

const TPM_HORIZ_MASK: u32 = TPM_CENTERALIGN | TPM_RIGHTALIGN;
const TPM_VERT_MASK: u32 = TPM_VCENTERALIGN | TPM_BOTTOMALIGN;

/// Integer pixel rectangle in top-left screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x.saturating_add(self.w)
    }

    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.h)
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    /// Returns true if `self` and `other` share at least one pixel.
    pub const fn intersects(self, other: Self) -> bool {
        if self.is_empty() || other.is_empty() {
            return false;
        }
        self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }

    /// Returns true if `other` lies completely inside `self`.
    pub const fn contains_rect(self, other: Self) -> bool {
        if self.is_empty() || other.is_empty() {
            return false;
        }
        other.x >= self.x
            && other.y >= self.y
            && other.right() <= self.right()
            && other.bottom() <= self.bottom()
    }
}

/// Computes the 1D source tap range `(start_idx, end_idx_exclusive)` and filter
/// footprint for a single destination pixel along one axis.
///
/// When `src_len > dst_len`, uses exact box-area integration over the source
/// span `[dst_i * scale, (dst_i + 1) * scale]` so downscaling (such as
/// `48 -> 24`, `48 -> 20`, `48 -> 16`, `32 -> 16`) averages every contributing
/// source texel without aliasing or dropped strokes.
///
/// When `src_len <= dst_len`, uses bilinear tent weights around the pixel
/// center `(dst_i + 0.5) * scale - 0.5`, reducing to an exact 1:1 tap when
/// `src_len == dst_len`.
#[inline]
fn sample_premul_pixel(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    dx: u32,
    dy: u32,
    dst_w: u32,
    dst_h: u32,
) -> (f32, f32, f32, f32) {
    let sw_f = src_w as f32;
    let sh_f = src_h as f32;
    let dw_f = dst_w as f32;
    let dh_f = dst_h as f32;

    let downscale_x = src_w > dst_w;
    let downscale_y = src_h > dst_h;

    let (x0, x1, fx0, fx1, ux) = if downscale_x {
        let a = (dx as f32) * sw_f / dw_f;
        let b = ((dx + 1) as f32) * sw_f / dw_f;
        let s0 = (a.floor() as i32).clamp(0, (src_w - 1) as i32) as u32;
        let s1 = (b.ceil() as i32).clamp(1, src_w as i32) as u32;
        (s0, s1.max(s0 + 1), a, b, 0.0_f32)
    } else {
        let center = ((dx as f32) + 0.5) * sw_f / dw_f - 0.5;
        let clamped = center.clamp(0.0, (src_w - 1) as f32);
        let s0 = clamped.floor() as u32;
        let s1 = (s0 + 1).min(src_w - 1);
        let frac = clamped - (s0 as f32);
        (s0, s1 + 1, 0.0_f32, 0.0_f32, frac)
    };

    let (y0, y1, fy0, fy1, uy) = if downscale_y {
        let a = (dy as f32) * sh_f / dh_f;
        let b = ((dy + 1) as f32) * sh_f / dh_f;
        let s0 = (a.floor() as i32).clamp(0, (src_h - 1) as i32) as u32;
        let s1 = (b.ceil() as i32).clamp(1, src_h as i32) as u32;
        (s0, s1.max(s0 + 1), a, b, 0.0_f32)
    } else {
        let center = ((dy as f32) + 0.5) * sh_f / dh_f - 0.5;
        let clamped = center.clamp(0.0, (src_h - 1) as f32);
        let s0 = clamped.floor() as u32;
        let s1 = (s0 + 1).min(src_h - 1);
        let frac = clamped - (s0 as f32);
        (s0, s1 + 1, 0.0_f32, 0.0_f32, frac)
    };

    let mut sum_pr = 0.0_f32;
    let mut sum_pg = 0.0_f32;
    let mut sum_pb = 0.0_f32;
    let mut sum_pa = 0.0_f32;
    let mut sum_w = 0.0_f32;

    let stride = (src_w as usize) * 4;
    for sy in y0..y1 {
        let wy = if downscale_y {
            let p0 = sy as f32;
            let p1 = (sy + 1) as f32;
            (fy1.min(p1) - fy0.max(p0)).max(0.0)
        } else if y0 + 1 == y1 {
            1.0
        } else if sy == y0 {
            1.0 - uy
        } else {
            uy
        };
        if wy <= 0.0 {
            continue;
        }
        let row = (sy as usize) * stride;

        for sx in x0..x1 {
            let wx = if downscale_x {
                let p0 = sx as f32;
                let p1 = (sx + 1) as f32;
                (fx1.min(p1) - fx0.max(p0)).max(0.0)
            } else if x0 + 1 == x1 {
                1.0
            } else if sx == x0 {
                1.0 - ux
            } else {
                ux
            };
            let w = wx * wy;
            if w <= 0.0 {
                continue;
            }

            let idx = row + (sx as usize) * 4;
            let r = src[idx] as f32;
            let g = src[idx + 1] as f32;
            let b = src[idx + 2] as f32;
            let a = (src[idx + 3] as f32) / 255.0;

            // Premultiply RGB by alpha before filtering so transparent pixels
            // with RGB = (0, 0, 0) never bleed dark fringes into opaque edges.
            sum_pr += r * a * w;
            sum_pg += g * a * w;
            sum_pb += b * a * w;
            sum_pa += a * w;
            sum_w += w;
        }
    }

    if sum_w <= 0.0 {
        return (0.0, 0.0, 0.0, 0.0);
    }
    let inv_w = 1.0 / sum_w;
    (sum_pr * inv_w, sum_pg * inv_w, sum_pb * inv_w, sum_pa * inv_w)
}

#[inline]
fn round_u8(v: f32) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        (v + 0.5) as u8
    }
}

/// Composites a premultiplied source sample `(src_pr, src_pg, src_pb, src_a)`
/// over a straight RGBA32 destination pixel using Porter-Duff source-over.
#[inline]
fn composite_premul_over_rgba32(
    dst_px: &mut [u8],
    src_pr: f32,
    src_pg: f32,
    src_pb: f32,
    src_a: f32,
) {
    if src_a <= 0.0 {
        return;
    }
    let inv_sa = (1.0 - src_a).max(0.0);
    let dst_a = (dst_px[3] as f32) / 255.0;

    let out_a = src_a + dst_a * inv_sa;
    if out_a <= 0.0 {
        dst_px[0] = 0;
        dst_px[1] = 0;
        dst_px[2] = 0;
        dst_px[3] = 0;
        return;
    }

    let dst_factor = dst_a * inv_sa;
    let out_pr = src_pr + (dst_px[0] as f32) * dst_factor;
    let out_pg = src_pg + (dst_px[1] as f32) * dst_factor;
    let out_pb = src_pb + (dst_px[2] as f32) * dst_factor;

    let inv_out_a = 1.0 / out_a;
    dst_px[0] = round_u8(out_pr * inv_out_a);
    dst_px[1] = round_u8(out_pg * inv_out_a);
    dst_px[2] = round_u8(out_pb * inv_out_a);
    dst_px[3] = round_u8(out_a * 255.0);
}

/// Resamples a straight RGBA32 icon buffer into a new straight RGBA32 buffer
/// using premultiplied-alpha area-average downscaling and bilinear upscaling.
///
/// Returns an empty `Vec` if dimensions are zero or `src` is undersized.
pub fn resample_rgba_premul(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return Vec::new();
    }
    let expected_src = (src_w as usize)
        .saturating_mul(src_h as usize)
        .saturating_mul(4);
    if src.len() < expected_src {
        return Vec::new();
    }

    let out_len = (dst_w as usize)
        .saturating_mul(dst_h as usize)
        .saturating_mul(4);
    let mut out = vec![0u8; out_len];

    for dy in 0..dst_h {
        let row = (dy as usize) * (dst_w as usize) * 4;
        for dx in 0..dst_w {
            let (pr, pg, pb, pa) = sample_premul_pixel(src, src_w, src_h, dx, dy, dst_w, dst_h);
            let idx = row + (dx as usize) * 4;
            if pa <= 0.0 {
                continue;
            }
            let inv_a = 1.0 / pa;
            out[idx] = round_u8(pr * inv_a);
            out[idx + 1] = round_u8(pg * inv_a);
            out[idx + 2] = round_u8(pb * inv_a);
            out[idx + 3] = round_u8(pa * 255.0);
        }
    }

    out
}

/// Resamples a straight RGBA32 source icon into a straight RGBA32 destination
/// framebuffer using premultiplied-alpha area-average downscaling and bilinear
/// upscaling, with Porter-Duff source-over compositing and bounds clipping.
///
/// Downscaling `48x48` or `32x32` Windows PE icons to `16x16`, `20x20`, or
/// `24x24` integrates the full source pixel footprint in premultiplied space,
/// preventing aliasing, dropped strokes, and dark transparent-edge halos.
#[allow(clippy::too_many_arguments)]
pub fn blit_rgba_bilinear_premul(
    dst: &mut [u8],
    dst_buf_w: u32,
    dst_buf_h: u32,
    dst_x: i32,
    dst_y: i32,
    dst_w: u32,
    dst_h: u32,
    src: &[u8],
    src_w: u32,
    src_h: u32,
) {
    blit_rgba_bilinear_premul_opacity(
        dst, dst_buf_w, dst_buf_h, dst_x, dst_y, dst_w, dst_h, src, src_w, src_h, 255,
    );
}

/// Same as [`blit_rgba_bilinear_premul`], modulated by a global `opacity`
/// byte (`0` = fully transparent, `255` = full source alpha).
#[allow(clippy::too_many_arguments)]
pub fn blit_rgba_bilinear_premul_opacity(
    dst: &mut [u8],
    dst_buf_w: u32,
    dst_buf_h: u32,
    dst_x: i32,
    dst_y: i32,
    dst_w: u32,
    dst_h: u32,
    src: &[u8],
    src_w: u32,
    src_h: u32,
    opacity: u8,
) {
    if opacity == 0
        || dst_buf_w == 0
        || dst_buf_h == 0
        || dst_w == 0
        || dst_h == 0
        || src_w == 0
        || src_h == 0
    {
        return;
    }

    let expected_dst = (dst_buf_w as usize)
        .saturating_mul(dst_buf_h as usize)
        .saturating_mul(4);
    let expected_src = (src_w as usize)
        .saturating_mul(src_h as usize)
        .saturating_mul(4);
    if dst.len() < expected_dst || src.len() < expected_src {
        return;
    }

    let vis_x0 = dst_x.max(0);
    let vis_y0 = dst_y.max(0);
    let vis_x1 = dst_x.saturating_add(dst_w as i32).min(dst_buf_w as i32);
    let vis_y1 = dst_y.saturating_add(dst_h as i32).min(dst_buf_h as i32);
    if vis_x0 >= vis_x1 || vis_y0 >= vis_y1 {
        return;
    }

    let op_f = (opacity as f32) / 255.0;
    let dst_stride = (dst_buf_w as usize) * 4;

    for py in vis_y0..vis_y1 {
        let dy = (py - dst_y) as u32;
        let row = (py as usize) * dst_stride;
        for px in vis_x0..vis_x1 {
            let dx = (px - dst_x) as u32;
            let (pr, pg, pb, pa) = sample_premul_pixel(src, src_w, src_h, dx, dy, dst_w, dst_h);
            let eff_a = pa * op_f;
            if eff_a <= 0.0 {
                continue;
            }
            let idx = row + (px as usize) * 4;
            composite_premul_over_rgba32(
                &mut dst[idx..idx + 4],
                pr * op_f,
                pg * op_f,
                pb * op_f,
                eff_a,
            );
        }
    }
}

/// Subtracts a docked taskbar rectangle from `work_area` if they overlap.
///
/// When `work_area` already excludes `taskbar_rect` (as returned by
/// `SystemParametersInfoW(SPI_GETWORKAREA)`), this returns `work_area`
/// unchanged. When a caller passes full monitor bounds together with a docked
/// taskbar on any edge (bottom, top, left, or right), this trims that edge so
/// popup menus can never overlap the taskbar.
pub fn subtract_taskbar_from_work_area(work_area: Rect, taskbar_rect: Rect) -> Rect {
    if work_area.is_empty() || taskbar_rect.is_empty() || !work_area.intersects(taskbar_rect) {
        return work_area;
    }

    let mut left = work_area.x;
    let mut top = work_area.y;
    let mut right = work_area.right();
    let mut bottom = work_area.bottom();

    if taskbar_rect.w >= taskbar_rect.h {
        // Horizontal taskbar docked at top or bottom.
        let dist_top = (taskbar_rect.y - work_area.y).abs();
        let dist_bottom = (work_area.bottom() - taskbar_rect.bottom()).abs();
        if dist_bottom <= dist_top {
            bottom = bottom.min(taskbar_rect.y);
        } else {
            top = top.max(taskbar_rect.bottom());
        }
    } else {
        // Vertical taskbar docked at left or right.
        let dist_left = (taskbar_rect.x - work_area.x).abs();
        let dist_right = (work_area.right() - taskbar_rect.right()).abs();
        if dist_right <= dist_left {
            right = right.min(taskbar_rect.x);
        } else {
            left = left.max(taskbar_rect.right());
        }
    }

    Rect::new(left, top, (right - left).max(0), (bottom - top).max(0))
}

/// Computes the screen-clamped context menu rectangle matching Win32
/// `user32!TrackPopupMenuEx` with default `TPM_LEFTALIGN | TPM_TOPALIGN`.
///
/// Behavior matches real Windows `FindBestPos`:
/// - Opens to the right and below `(anchor_x, anchor_y)` when it fits inside
///   the usable work area.
/// - Flips left (`anchor_x - menu_w`) when the menu would cross the right edge.
/// - Flips upward (`anchor_y - menu_h`) when the menu would cross the bottom
///   edge or touch the taskbar.
/// - Never overlaps `taskbar_rect` (even if the user right-clicks directly on
///   the taskbar) and never clips outside `work_area`.
pub fn place_context_menu_rect(
    anchor_x: i32,
    anchor_y: i32,
    menu_w: i32,
    menu_h: i32,
    work_area: Rect,
    taskbar_rect: Rect,
) -> Rect {
    place_context_menu_rect_ex(
        anchor_x,
        anchor_y,
        menu_w,
        menu_h,
        work_area,
        taskbar_rect,
        TPM_LEFTALIGN | TPM_TOPALIGN,
    )
}

/// Computes the screen-clamped context menu rectangle matching Win32
/// `user32!TrackPopupMenuEx` with explicit `TPM_*` alignment flags.
pub fn place_context_menu_rect_ex(
    anchor_x: i32,
    anchor_y: i32,
    menu_w: i32,
    menu_h: i32,
    work_area: Rect,
    taskbar_rect: Rect,
    flags: u32,
) -> Rect {
    let usable = subtract_taskbar_from_work_area(work_area, taskbar_rect);
    let raw_w = menu_w.max(0);
    let raw_h = menu_h.max(0);

    if usable.is_empty() {
        return Rect::new(usable.x, usable.y, 0, 0);
    }

    let eff_w = raw_w.min(usable.w);
    let eff_h = raw_h.min(usable.h);

    let min_x = usable.x;
    let max_x = usable.right() - eff_w;
    let min_y = usable.y;
    let max_y = usable.bottom() - eff_h;

    let mut x = match flags & TPM_HORIZ_MASK {
        TPM_RIGHTALIGN => {
            let preferred = anchor_x.saturating_sub(eff_w);
            if preferred >= min_x && preferred <= max_x {
                preferred
            } else if anchor_x >= min_x && anchor_x <= max_x {
                anchor_x
            } else {
                preferred.clamp(min_x, max_x)
            }
        }
        TPM_CENTERALIGN => anchor_x.saturating_sub(eff_w / 2).clamp(min_x, max_x),
        _ => {
            // Default TPM_LEFTALIGN: open right, flip left on right-edge overflow.
            if anchor_x.saturating_add(eff_w) <= usable.right() && anchor_x >= min_x {
                anchor_x
            } else if anchor_x.saturating_add(eff_w) > usable.right() {
                let flipped = anchor_x.saturating_sub(eff_w);
                if flipped >= min_x && flipped <= max_x {
                    flipped
                } else {
                    max_x
                }
            } else {
                min_x
            }
        }
    };

    let mut y = match flags & TPM_VERT_MASK {
        TPM_BOTTOMALIGN => {
            let preferred = anchor_y.saturating_sub(eff_h);
            if preferred >= min_y && preferred <= max_y {
                preferred
            } else if anchor_y >= min_y && anchor_y <= max_y {
                anchor_y
            } else {
                preferred.clamp(min_y, max_y)
            }
        }
        TPM_VCENTERALIGN => anchor_y.saturating_sub(eff_h / 2).clamp(min_y, max_y),
        _ => {
            // Default TPM_TOPALIGN: open down, flip upward on bottom/taskbar overflow.
            if anchor_y.saturating_add(eff_h) <= usable.bottom() && anchor_y >= min_y {
                anchor_y
            } else if anchor_y.saturating_add(eff_h) > usable.bottom() {
                let flipped = anchor_y.saturating_sub(eff_h);
                if flipped >= min_y && flipped <= max_y {
                    flipped
                } else {
                    max_y
                }
            } else {
                min_y
            }
        }
    };

    x = x.clamp(min_x, max_x);
    y = y.clamp(min_y, max_y);

    Rect::new(x, y, eff_w, eff_h)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_solid_rgba(w: u32, h: u32, rgba: [u8; 4]) -> Vec<u8> {
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&rgba);
        }
        buf
    }

    fn get_px(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    fn set_px(buf: &mut [u8], w: u32, x: u32, y: u32, rgba: [u8; 4]) {
        let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }

    #[test]
    fn premul_alpha_has_zero_dark_halo_on_transparent_edges() {
        // 48x48 icon: left 23 columns are opaque pure white (255,255,255,255),
        // right 25 columns are fully transparent black (0,0,0,0).
        // Downscaling 48 -> 24 makes column x=11 straddle sx=22 (white, a=255)
        // and sx=23 (transparent black, a=0).
        let mut src = make_solid_rgba(48, 48, [0, 0, 0, 0]);
        for y in 0..48 {
            for x in 0..23 {
                set_px(&mut src, 48, x, y, [255, 255, 255, 255]);
            }
        }

        // Check resampled standalone buffer: straddling pixel must stay pure white RGB
        // with ~50% alpha, never darkened to (128, 128, 128, 128).
        let resampled = resample_rgba_premul(&src, 48, 48, 24, 24);
        let edge_px = get_px(&resampled, 24, 11, 12);
        assert_eq!(edge_px[0], 255, "red channel must not darken at edge");
        assert_eq!(edge_px[1], 255, "green channel must not darken at edge");
        assert_eq!(edge_px[2], 255, "blue channel must not darken at edge");
        assert!(
            (edge_px[3] as i32 - 128).abs() <= 1,
            "expected ~50% alpha, got {}",
            edge_px[3]
        );

        // Blitting onto a solid white taskbar must produce pure white everywhere
        // with zero gray/dark fringe.
        let mut dst = make_solid_rgba(32, 32, [255, 255, 255, 255]);
        blit_rgba_bilinear_premul(&mut dst, 32, 32, 4, 4, 24, 24, &src, 48, 48);
        for y in 0..32 {
            for x in 0..32 {
                assert_eq!(
                    get_px(&dst, 32, x, y),
                    [255, 255, 255, 255],
                    "dark halo detected at ({x}, {y})"
                );
            }
        }
    }

    #[test]
    fn premul_colored_icon_preserves_hue_at_transparent_edge() {
        // Colored icon (240, 120, 60, 255) next to transparent (0, 0, 0, 0).
        let mut src = make_solid_rgba(48, 48, [0, 0, 0, 0]);
        for y in 0..48 {
            for x in 0..23 {
                set_px(&mut src, 48, x, y, [240, 120, 60, 255]);
            }
        }

        let resampled = resample_rgba_premul(&src, 48, 48, 24, 24);
        let edge_px = get_px(&resampled, 24, 11, 10);
        assert_eq!(edge_px[0], 240);
        assert_eq!(edge_px[1], 120);
        assert_eq!(edge_px[2], 60);
        assert!((edge_px[3] as i32 - 128).abs() <= 1);
    }

    #[test]
    fn downscale_48x48_to_24x24_exact_2x2_area_average() {
        let mut src = vec![0u8; 48 * 48 * 4];
        // Four distinct quadrants plus a known 2x2 block at (0..2, 0..2).
        for y in 0..48 {
            for x in 0..48 {
                let color = match (x < 24, y < 24) {
                    (true, true) => [200, 40, 80, 255],
                    (false, true) => [40, 200, 80, 255],
                    (true, false) => [40, 80, 200, 255],
                    (false, false) => [220, 220, 40, 255],
                };
                set_px(&mut src, 48, x, y, color);
            }
        }
        // Override top-left 2x2 block with 4 distinct values whose exact average is (100, 140, 180, 255).
        set_px(&mut src, 48, 0, 0, [40, 80, 120, 255]);
        set_px(&mut src, 48, 1, 0, [80, 120, 160, 255]);
        set_px(&mut src, 48, 0, 1, [120, 160, 200, 255]);
        set_px(&mut src, 48, 1, 1, [160, 200, 240, 255]);

        let mut dst = make_solid_rgba(24, 24, [0, 0, 0, 255]);
        blit_rgba_bilinear_premul(&mut dst, 24, 24, 0, 0, 24, 24, &src, 48, 48);

        assert_eq!(get_px(&dst, 24, 0, 0), [100, 140, 180, 255]);
        assert_eq!(get_px(&dst, 24, 5, 5), [200, 40, 80, 255]);
        assert_eq!(get_px(&dst, 24, 18, 5), [40, 200, 80, 255]);
        assert_eq!(get_px(&dst, 24, 5, 18), [40, 80, 200, 255]);
        assert_eq!(get_px(&dst, 24, 18, 18), [220, 220, 40, 255]);
    }

    #[test]
    fn downscale_48x48_to_16x16_exact_3x3_area_average() {
        let mut src = make_solid_rgba(48, 48, [30, 60, 90, 255]);
        // Put a single bright 1px center dot at (1, 1) inside the top-left 3x3 block (0..3, 0..3).
        // Naive 2x2 bilinear sampling misses the center of a 3x3 block or weights it unevenly;
        // exact 3x3 area-average gives (8 * 30 + 210) / 9 = 50, (8 * 60 + 240) / 9 = 80,
        // (8 * 90 + 180) / 9 = 100.
        set_px(&mut src, 48, 1, 1, [210, 240, 180, 255]);

        let mut dst = make_solid_rgba(16, 16, [0, 0, 0, 255]);
        blit_rgba_bilinear_premul(&mut dst, 16, 16, 0, 0, 16, 16, &src, 48, 48);

        assert_eq!(get_px(&dst, 16, 0, 0), [50, 80, 100, 255]);
        assert_eq!(get_px(&dst, 16, 8, 8), [30, 60, 90, 255]);
    }

    #[test]
    fn downscale_48x48_to_20x20_fractional_uniform_and_edge_safe() {
        let src = make_solid_rgba(48, 48, [12, 145, 231, 255]);
        let mut dst = make_solid_rgba(20, 20, [0, 0, 0, 255]);
        blit_rgba_bilinear_premul(&mut dst, 20, 20, 0, 0, 20, 20, &src, 48, 48);

        for y in 0..20 {
            for x in 0..20 {
                assert_eq!(get_px(&dst, 20, x, y), [12, 145, 231, 255]);
            }
        }
    }

    #[test]
    fn identity_1to1_and_clipping_are_safe() {
        let mut src = make_solid_rgba(16, 16, [10, 20, 30, 255]);
        set_px(&mut src, 16, 15, 15, [250, 100, 50, 255]);

        // Partially off-screen at (-8, -8) so only bottom-right 8x8 of icon lands at (0..8, 0..8).
        let mut dst = make_solid_rgba(16, 16, [0, 0, 0, 255]);
        blit_rgba_bilinear_premul(&mut dst, 16, 16, -8, -8, 16, 16, &src, 16, 16);

        assert_eq!(get_px(&dst, 16, 7, 7), [250, 100, 50, 255]);
        assert_eq!(get_px(&dst, 16, 8, 8), [0, 0, 0, 255]);

        // Undersized buffers and zero dimensions must never panic.
        let mut tiny = [0u8; 4];
        blit_rgba_bilinear_premul(&mut tiny, 16, 16, 0, 0, 16, 16, &src, 16, 16);
        blit_rgba_bilinear_premul(&mut dst, 16, 16, 0, 0, 0, 16, &src, 16, 16);
    }

    #[test]
    fn upscale_16x16_to_32x32_bilinear_without_dark_halo() {
        let mut src = make_solid_rgba(16, 16, [0, 0, 0, 0]);
        for y in 0..16 {
            for x in 0..8 {
                set_px(&mut src, 16, x, y, [255, 255, 255, 255]);
            }
        }

        let mut dst = make_solid_rgba(32, 32, [255, 255, 255, 255]);
        blit_rgba_bilinear_premul(&mut dst, 32, 32, 0, 0, 32, 32, &src, 16, 16);

        for y in 0..32 {
            for x in 0..32 {
                assert_eq!(get_px(&dst, 32, x, y), [255, 255, 255, 255]);
            }
        }
    }

    #[test]
    fn place_context_menu_all_four_corners_with_bottom_taskbar() {
        let work_area = Rect::new(0, 0, 1280, 672);
        let taskbar = Rect::new(0, 672, 1280, 48);
        let menu_w = 220;
        let menu_h = 260;

        // 1. Top-left corner: opens down and right.
        let tl = place_context_menu_rect(12, 12, menu_w, menu_h, work_area, taskbar);
        assert_eq!(tl, Rect::new(12, 12, menu_w, menu_h));
        assert!(work_area.contains_rect(tl));
        assert!(!tl.intersects(taskbar));

        // 2. Top-right corner: flips left of cursor, opens downward.
        let tr = place_context_menu_rect(1200, 12, menu_w, menu_h, work_area, taskbar);
        assert_eq!(tr, Rect::new(980, 12, menu_w, menu_h));
        assert!(work_area.contains_rect(tr));
        assert!(!tr.intersects(taskbar));

        // 3. Bottom-left corner near taskbar: flips upward above cursor.
        let bl = place_context_menu_rect(12, 650, menu_w, menu_h, work_area, taskbar);
        assert_eq!(bl, Rect::new(12, 390, menu_w, menu_h));
        assert_eq!(bl.bottom(), 650);
        assert!(work_area.contains_rect(bl));
        assert!(!bl.intersects(taskbar));

        // 4. Bottom-right corner near taskbar: flips both left and upward.
        let br = place_context_menu_rect(1200, 650, menu_w, menu_h, work_area, taskbar);
        assert_eq!(br, Rect::new(980, 390, menu_w, menu_h));
        assert!(work_area.contains_rect(br));
        assert!(!br.intersects(taskbar));
    }

    #[test]
    fn place_context_menu_right_click_on_taskbar_never_overlaps() {
        let work_area = Rect::new(0, 0, 1280, 672);
        let taskbar = Rect::new(0, 672, 1280, 48);

        // User right-clicks directly on the bottom taskbar at y=700.
        let r = place_context_menu_rect(500, 700, 220, 260, work_area, taskbar);
        assert_eq!(r, Rect::new(500, 412, 220, 260));
        assert_eq!(r.bottom(), taskbar.y);
        assert!(!r.intersects(taskbar));
        assert!(work_area.contains_rect(r));

        // Even when a caller passes full screen as work_area, taskbar is excluded.
        let full_screen = Rect::new(0, 0, 1280, 720);
        let r2 = place_context_menu_rect(1260, 705, 220, 260, full_screen, taskbar);
        assert_eq!(r2, Rect::new(1040, 412, 220, 260));
        assert!(!r2.intersects(taskbar));
        assert!(work_area.contains_rect(r2));
    }

    #[test]
    fn place_context_menu_top_left_and_right_docked_taskbars() {
        let full_screen = Rect::new(0, 0, 1280, 720);

        // Top taskbar: clicking near top clamps below taskbar.
        let top_bar = Rect::new(0, 0, 1280, 48);
        let r_top = place_context_menu_rect(100, 20, 200, 240, full_screen, top_bar);
        assert_eq!(r_top, Rect::new(100, 48, 200, 240));
        assert!(!r_top.intersects(top_bar));

        // Left taskbar: clicking near left clamps right of taskbar.
        let left_bar = Rect::new(0, 0, 64, 720);
        let r_left = place_context_menu_rect(24, 100, 200, 240, full_screen, left_bar);
        assert_eq!(r_left, Rect::new(64, 100, 200, 240));
        assert!(!r_left.intersects(left_bar));

        // Right taskbar: clicking near right flips left of taskbar.
        let right_bar = Rect::new(1216, 0, 64, 720);
        let r_right = place_context_menu_rect(1240, 100, 200, 240, full_screen, right_bar);
        assert_eq!(r_right, Rect::new(1016, 100, 200, 240));
        assert!(!r_right.intersects(right_bar));
    }

    #[test]
    fn place_context_menu_multimonitor_and_oversized_clamping() {
        // Secondary monitor to the left of primary with negative X coordinates.
        let work_area = Rect::new(-1280, 0, 1280, 672);
        let taskbar = Rect::new(-1280, 672, 1280, 48);

        let r = place_context_menu_rect(-50, 660, 220, 260, work_area, taskbar);
        assert_eq!(r, Rect::new(-270, 400, 220, 260));
        assert!(work_area.contains_rect(r));
        assert!(!r.intersects(taskbar));

        // Menu taller than work_area is clamped cleanly inside usable bounds.
        let tall = place_context_menu_rect(-1200, 500, 220, 900, work_area, taskbar);
        assert_eq!(tall, Rect::new(-1200, 0, 220, 672));
        assert!(work_area.contains_rect(tall));
        assert!(!tall.intersects(taskbar));
    }

    #[test]
    fn place_context_menu_ex_alignment_flags() {
        let work_area = Rect::new(0, 0, 1280, 672);
        let taskbar = Rect::new(0, 672, 1280, 48);

        let r = place_context_menu_rect_ex(
            600,
            400,
            200,
            150,
            work_area,
            taskbar,
            TPM_RIGHTALIGN | TPM_BOTTOMALIGN,
        );
        assert_eq!(r, Rect::new(400, 250, 200, 150));

        // TPM_RIGHTALIGN near left edge falls back to opening rightward.
        let r_left = place_context_menu_rect_ex(
            50,
            400,
            200,
            150,
            work_area,
            taskbar,
            TPM_RIGHTALIGN | TPM_TOPALIGN,
        );
        assert_eq!(r_left, Rect::new(50, 400, 200, 150));
    }
}
