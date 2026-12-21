//! Freestanding Rust port of the pure pixel, gradient, 3D bevel, and Aero gloss
//! compositor kernels from `src/nt/x86hle/dwmCompositor.ts`.
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and zero
//! heap allocations. Every rounding rule, clamping bound, corner inset, and alpha
//! blending formula matches `src/nt/x86hle/dwmCompositor.ts` byte-for-byte.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const DWM_WASM_VERSION: u32 = 1;

/// 4 MiB static RGBA scratch buffer (fits up to 1024x1024 RGBA pixels).
pub const DWM_BUF_CAP: usize = 4 * 1024 * 1024;

#[inline]
pub const fn pack_rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16) | ((a as u32) << 24)
}

#[inline]
pub const fn unpack_rgba(rgba: u32) -> (u8, u8, u8, u8) {
    (
        (rgba & 0xff) as u8,
        ((rgba >> 8) & 0xff) as u8,
        ((rgba >> 16) & 0xff) as u8,
        ((rgba >> 24) & 0xff) as u8,
    )
}

/// Exact match for JavaScript `Math.round(x)` clamped to `[0, 255]` for non-negative `x`.
#[inline]
fn js_round_u8(x: f64) -> u8 {
    if x <= 0.0 {
        return 0;
    }
    if x >= 255.0 {
        return 255;
    }
    let i = x as u32;
    let frac = x - (i as f64);
    let r = if frac >= 0.5 { i + 1 } else { i };
    if r > 255 { 255 } else { r as u8 }
}

/// Exact integer square root `floor(sqrt(n))` for non-negative `n`.
#[inline]
fn isqrt_u64(n: u64) -> u64 {
    if n < 2 {
        return n;
    }
    let mut x = 1u64 << ((64 - n.leading_zeros()).div_ceil(2));
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            return x;
        }
        x = y;
    }
}

#[inline]
pub fn lerp_color(c0: u32, c1: u32, t: f64) -> u32 {
    let clamped = if t < 0.0 {
        0.0
    } else if t > 1.0 {
        1.0
    } else {
        t
    };
    let (r0, g0, b0, a0) = unpack_rgba(c0);
    let (r1, g1, b1, a1) = unpack_rgba(c1);
    let r = js_round_u8((r0 as f64) + ((r1 as i32 - r0 as i32) as f64) * clamped);
    let g = js_round_u8((g0 as f64) + ((g1 as i32 - g0 as i32) as f64) * clamped);
    let b = js_round_u8((b0 as f64) + ((b1 as i32 - b0 as i32) as f64) * clamped);
    let a = js_round_u8((a0 as f64) + ((a1 as i32 - a0 as i32) as f64) * clamped);
    pack_rgba(r, g, b, a)
}

#[inline]
fn valid_surface_bytes(buf: &[u8], buf_w: i32, buf_h: i32) -> Option<usize> {
    if buf_w <= 0 || buf_h <= 0 {
        return None;
    }
    let bytes = (buf_w as usize)
        .checked_mul(buf_h as usize)?
        .checked_mul(4)?;
    if bytes <= buf.len() { Some(bytes) } else { None }
}

#[inline]
pub fn blend_pixel(buf: &mut [u8], buf_w: i32, buf_h: i32, x: i32, y: i32, rgba: u32) {
    let (r, g, b, a) = unpack_rgba(rgba);
    if x < 0 || y < 0 || x >= buf_w || y >= buf_h || a == 0 {
        return;
    }
    if valid_surface_bytes(buf, buf_w, buf_h).is_none() {
        return;
    }
    let idx = ((y as usize) * (buf_w as usize) + (x as usize)) * 4;
    if a == 255 {
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
        buf[idx + 3] = 255;
        return;
    }
    let sa = (a as f64) / 255.0;
    let inv = 1.0 - sa;
    buf[idx] = js_round_u8((r as f64) * sa + (buf[idx] as f64) * inv);
    buf[idx + 1] = js_round_u8((g as f64) * sa + (buf[idx + 1] as f64) * inv);
    buf[idx + 2] = js_round_u8((b as f64) * sa + (buf[idx + 2] as f64) * inv);
    buf[idx + 3] = js_round_u8((a as f64) + (buf[idx + 3] as f64) * inv);
}

#[inline]
fn fill_span(row: &mut [u8], sx: usize, ex: usize, rgba: u32) {
    let (r, g, b, a) = unpack_rgba(rgba);
    if a == 0 || ex <= sx {
        return;
    }
    let start = sx * 4;
    let end = ex * 4;
    let slice = &mut row[start..end];
    if a == 255 {
        for px in slice.chunks_exact_mut(4) {
            px[0] = r;
            px[1] = g;
            px[2] = b;
            px[3] = 255;
        }
        return;
    }
    let sa = (a as f64) / 255.0;
    let inv = 1.0 - sa;
    let rs = (r as f64) * sa;
    let gs = (g as f64) * sa;
    let bs = (b as f64) * sa;
    let af = a as f64;
    for px in slice.chunks_exact_mut(4) {
        px[0] = js_round_u8(rs + (px[0] as f64) * inv);
        px[1] = js_round_u8(gs + (px[1] as f64) * inv);
        px[2] = js_round_u8(bs + (px[2] as f64) * inv);
        px[3] = js_round_u8(af + (px[3] as f64) * inv);
    }
}

pub fn fill_rect(
    buf: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    rgba: u32,
) {
    if valid_surface_bytes(buf, buf_w, buf_h).is_none() {
        return;
    }
    let a = ((rgba >> 24) & 0xff) as u8;
    let left = core::cmp::max(0, x0);
    let top = core::cmp::max(0, y0);
    let right = core::cmp::min(buf_w, x1);
    let bottom = core::cmp::min(buf_h, y1);
    if right <= left || bottom <= top || a == 0 {
        return;
    }
    let stride = (buf_w as usize) * 4;
    let sx = left as usize;
    let ex = right as usize;
    for y in top..bottom {
        let row_off = (y as usize) * stride;
        fill_span(&mut buf[row_off..row_off + stride], sx, ex, rgba);
    }
}

#[allow(clippy::too_many_arguments)]
pub fn fill_vertical_gradient(
    buf: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    top_rgba: u32,
    bot_rgba: u32,
    corner_radius: i32,
) {
    if valid_surface_bytes(buf, buf_w, buf_h).is_none() {
        return;
    }
    let width = x1.saturating_sub(x0);
    let height = y1.saturating_sub(y0);
    if width <= 0 || height <= 0 {
        return;
    }
    let r = core::cmp::min(corner_radius, core::cmp::min(width / 2, height / 2));
    let denom = core::cmp::max(1, height - 1) as f64;
    let stride = (buf_w as usize) * 4;
    let y_start = core::cmp::max(0, y0);
    let y_end = core::cmp::min(buf_h, y1);
    let r_sq = if r > 0 { (r as u64) * (r as u64) } else { 0 };

    for y in y_start..y_end {
        let t = ((y - y0) as f64) / denom;
        let c = lerp_color(top_rgba, bot_rgba, t);
        let mut inset = 0i32;
        if r > 0 {
            let dy_top = y0 + r - 1 - y;
            let dy_bot = y - (y1 - r);
            let dy = core::cmp::max(dy_top, dy_bot);
            if dy > 0 {
                let dy_sq = (dy as u64) * (dy as u64);
                let root = isqrt_u64(r_sq.saturating_sub(dy_sq)) as i32;
                inset = core::cmp::max(0, r - root);
            }
        }
        let sx = core::cmp::max(0, x0 + inset);
        let ex = core::cmp::min(buf_w, x1 - inset);
        if ex > sx {
            let row_off = (y as usize) * stride;
            fill_span(
                &mut buf[row_off..row_off + stride],
                sx as usize,
                ex as usize,
                c,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn fill_horizontal_gradient(
    buf: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    left_rgba: u32,
    right_rgba: u32,
) {
    if valid_surface_bytes(buf, buf_w, buf_h).is_none() {
        return;
    }
    let width = x1.saturating_sub(x0);
    if width <= 0 || y1 <= y0 {
        return;
    }
    let denom = core::cmp::max(1, width - 1) as f64;
    let sy = core::cmp::max(0, y0);
    let ey = core::cmp::min(buf_h, y1);
    let sx = core::cmp::max(0, x0);
    let ex = core::cmp::min(buf_w, x1);
    if ex <= sx || ey <= sy {
        return;
    }
    let stride = (buf_w as usize) * 4;
    let left_a = ((left_rgba >> 24) & 0xff) as u8;
    let right_a = ((right_rgba >> 24) & 0xff) as u8;

    if left_a == 255 && right_a == 255 {
        // Every row is identical when both endpoints are opaque: render the first row
        // and copy it down to the remaining scanlines.
        let first_row_off = (sy as usize) * stride;
        let span_start = first_row_off + (sx as usize) * 4;
        let span_end = first_row_off + (ex as usize) * 4;
        for x in sx..ex {
            let c = lerp_color(left_rgba, right_rgba, ((x - x0) as f64) / denom);
            let (r, g, b, _) = unpack_rgba(c);
            let idx = first_row_off + (x as usize) * 4;
            buf[idx] = r;
            buf[idx + 1] = g;
            buf[idx + 2] = b;
            buf[idx + 3] = 255;
        }
        for y in (sy + 1)..ey {
            let dst_start = (y as usize) * stride + (sx as usize) * 4;
            buf.copy_within(span_start..span_end, dst_start);
        }
        return;
    }

    for x in sx..ex {
        let c = lerp_color(left_rgba, right_rgba, ((x - x0) as f64) / denom);
        let (r, g, b, a) = unpack_rgba(c);
        if a == 0 {
            continue;
        }
        let x_off = (x as usize) * 4;
        if a == 255 {
            for y in sy..ey {
                let idx = (y as usize) * stride + x_off;
                buf[idx] = r;
                buf[idx + 1] = g;
                buf[idx + 2] = b;
                buf[idx + 3] = 255;
            }
        } else {
            let sa = (a as f64) / 255.0;
            let inv = 1.0 - sa;
            let rs = (r as f64) * sa;
            let gs = (g as f64) * sa;
            let bs = (b as f64) * sa;
            let af = a as f64;
            for y in sy..ey {
                let idx = (y as usize) * stride + x_off;
                buf[idx] = js_round_u8(rs + (buf[idx] as f64) * inv);
                buf[idx + 1] = js_round_u8(gs + (buf[idx + 1] as f64) * inv);
                buf[idx + 2] = js_round_u8(bs + (buf[idx + 2] as f64) * inv);
                buf[idx + 3] = js_round_u8(af + (buf[idx + 3] as f64) * inv);
            }
        }
    }
}

pub fn stroke_rect(
    buf: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    rgba: u32,
) {
    if x1 <= x0 || y1 <= y0 {
        return;
    }
    fill_rect(buf, buf_w, buf_h, x0, y0, x1, y0 + 1, rgba);
    fill_rect(buf, buf_w, buf_h, x0, y1 - 1, x1, y1, rgba);
    fill_rect(buf, buf_w, buf_h, x0, y0, x0 + 1, y1, rgba);
    fill_rect(buf, buf_w, buf_h, x1 - 1, y0, x1, y1, rgba);
}

#[allow(clippy::too_many_arguments)]
pub fn draw_bevel_3d(
    buf: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    outer_tl: u32,
    inner_tl: u32,
    outer_br: u32,
    inner_br: u32,
) {
    fill_rect(buf, buf_w, buf_h, x0, y0, x1 - 1, y0 + 1, outer_tl);
    fill_rect(buf, buf_w, buf_h, x0, y0, x0 + 1, y1 - 1, outer_tl);
    fill_rect(buf, buf_w, buf_h, x0, y1 - 1, x1, y1, outer_br);
    fill_rect(buf, buf_w, buf_h, x1 - 1, y0, x1, y1, outer_br);

    if x1 - x0 > 3 && y1 - y0 > 3 {
        fill_rect(buf, buf_w, buf_h, x0 + 1, y0 + 1, x1 - 2, y0 + 2, inner_tl);
        fill_rect(buf, buf_w, buf_h, x0 + 1, y0 + 1, x0 + 2, y1 - 2, inner_tl);
        fill_rect(buf, buf_w, buf_h, x0 + 1, y1 - 2, x1 - 1, y1 - 1, inner_br);
        fill_rect(buf, buf_w, buf_h, x1 - 2, y0 + 1, x1 - 1, y1 - 1, inner_br);
    }
}

#[allow(clippy::too_many_arguments)]
pub fn draw_aero_gloss_rect(
    buf: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    top_rgba: u32,
    bot_rgba: u32,
    border_rgba: u32,
    corner_radius: i32,
) {
    let white = pack_rgba(255, 255, 255, 255);
    let mid_y = ((y0 as i64 + y1 as i64) >> 1) as i32;
    let upper_shine = lerp_color(top_rgba, white, 0.35);
    let lower_base = lerp_color(bot_rgba, white, 0.12);

    fill_vertical_gradient(
        buf,
        buf_w,
        buf_h,
        x0 + 1,
        y0 + 1,
        x1 - 1,
        mid_y,
        upper_shine,
        top_rgba,
        corner_radius,
    );
    fill_vertical_gradient(
        buf,
        buf_w,
        buf_h,
        x0 + 1,
        mid_y,
        x1 - 1,
        y1 - 1,
        bot_rgba,
        lower_base,
        0,
    );
    stroke_rect(buf, buf_w, buf_h, x0, y0, x1, y1, border_rgba);
    // Subtle inner top specular line
    fill_rect(
        buf,
        buf_w,
        buf_h,
        x0 + 2,
        y0 + 1,
        x1 - 2,
        y0 + 2,
        pack_rgba(255, 255, 255, 165),
    );
}

static mut BUF: [u8; DWM_BUF_CAP] = [0u8; DWM_BUF_CAP];

#[inline]
#[allow(static_mut_refs)]
fn buf_mut() -> &'static mut [u8; DWM_BUF_CAP] {
    unsafe { &mut BUF }
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_get_version() -> u32 {
    DWM_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_buf_ptr() -> *mut u8 {
    buf_mut().as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_buf_cap() -> u32 {
    DWM_BUF_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_lerp_color(c0: u32, c1: u32, t: f64) -> u32 {
    lerp_color(c0, c1, t)
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_blend_pixel(buf_w: i32, buf_h: i32, x: i32, y: i32, rgba: u32) {
    blend_pixel(buf_mut(), buf_w, buf_h, x, y, rgba);
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_fill_rect(
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    rgba: u32,
) {
    fill_rect(buf_mut(), buf_w, buf_h, x0, y0, x1, y1, rgba);
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_fill_vertical_gradient(
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    top_rgba: u32,
    bot_rgba: u32,
    corner_radius: i32,
) {
    fill_vertical_gradient(
        buf_mut(),
        buf_w,
        buf_h,
        x0,
        y0,
        x1,
        y1,
        top_rgba,
        bot_rgba,
        corner_radius,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_fill_horizontal_gradient(
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    left_rgba: u32,
    right_rgba: u32,
) {
    fill_horizontal_gradient(
        buf_mut(),
        buf_w,
        buf_h,
        x0,
        y0,
        x1,
        y1,
        left_rgba,
        right_rgba,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_stroke_rect(
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    rgba: u32,
) {
    stroke_rect(buf_mut(), buf_w, buf_h, x0, y0, x1, y1, rgba);
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_draw_bevel_3d(
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    outer_tl: u32,
    inner_tl: u32,
    outer_br: u32,
    inner_br: u32,
) {
    draw_bevel_3d(
        buf_mut(),
        buf_w,
        buf_h,
        x0,
        y0,
        x1,
        y1,
        outer_tl,
        inner_tl,
        outer_br,
        inner_br,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn dwm_draw_aero_gloss_rect(
    buf_w: i32,
    buf_h: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    top_rgba: u32,
    bot_rgba: u32,
    border_rgba: u32,
    corner_radius: i32,
) {
    draw_aero_gloss_rect(
        buf_mut(),
        buf_w,
        buf_h,
        x0,
        y0,
        x1,
        y1,
        top_rgba,
        bot_rgba,
        border_rgba,
        corner_radius,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_js_round_u8_half_up() {
        assert_eq!(js_round_u8(0.0), 0);
        assert_eq!(js_round_u8(0.49999999999999994), 0);
        assert_eq!(js_round_u8(0.5), 1);
        assert_eq!(js_round_u8(1.5), 2);
        assert_eq!(js_round_u8(2.5), 3);
        assert_eq!(js_round_u8(254.5), 255);
        assert_eq!(js_round_u8(300.0), 255);
        assert_eq!(js_round_u8(-5.0), 0);
    }

    #[test]
    fn test_isqrt_u64() {
        for n in 0..10_000u64 {
            let expected = (n as f64).sqrt().floor() as u64;
            assert_eq!(isqrt_u64(n), expected, "n={n}");
        }
    }

    #[test]
    fn test_lerp_color_endpoints_and_mid() {
        let a = pack_rgba(10, 20, 30, 100);
        let b = pack_rgba(210, 120, 30, 200);
        assert_eq!(lerp_color(a, b, -0.5), a);
        assert_eq!(lerp_color(a, b, 0.0), a);
        assert_eq!(lerp_color(a, b, 1.0), b);
        assert_eq!(lerp_color(a, b, 2.5), b);
        assert_eq!(lerp_color(a, b, 0.5), pack_rgba(110, 70, 30, 150));
    }

    #[test]
    fn test_fill_rect_opaque_and_alpha() {
        let mut buf = vec![0u8; 8 * 8 * 4];
        fill_rect(&mut buf, 8, 8, 1, 1, 5, 5, pack_rgba(100, 150, 200, 255));
        assert_eq!(&buf[(1 * 8 + 1) * 4..(1 * 8 + 2) * 4], &[100, 150, 200, 255]);
        assert_eq!(&buf[0..4], &[0, 0, 0, 0]);

        // Semi-transparent overlay
        fill_rect(&mut buf, 8, 8, 2, 2, 4, 4, pack_rgba(255, 0, 0, 128));
        let px = &buf[(2 * 8 + 2) * 4..(2 * 8 + 3) * 4];
        let sa = 128.0 / 255.0;
        let inv = 1.0 - sa;
        assert_eq!(px[0], js_round_u8(255.0 * sa + 100.0 * inv));
        assert_eq!(px[1], js_round_u8(0.0 * sa + 150.0 * inv));
        assert_eq!(px[2], js_round_u8(0.0 * sa + 200.0 * inv));
        assert_eq!(px[3], 255);
    }

    #[test]
    fn test_vertical_gradient_with_corner_radius() {
        let mut buf = vec![0u8; 20 * 20 * 4];
        fill_vertical_gradient(
            &mut buf,
            20,
            20,
            2,
            2,
            18,
            18,
            pack_rgba(255, 255, 255, 255),
            pack_rgba(0, 0, 0, 255),
            4,
        );
        // Corner pixel (2, 2) should be clipped by corner_radius=4
        assert_eq!(&buf[(2 * 20 + 2) * 4..(2 * 20 + 3) * 4], &[0, 0, 0, 0]);
        // Center of top row (10, 2) should be top color
        assert_eq!(
            &buf[(2 * 20 + 10) * 4..(2 * 20 + 11) * 4],
            &[255, 255, 255, 255]
        );
        // Center of bottom row (10, 17) should be bottom color
        assert_eq!(
            &buf[(17 * 20 + 10) * 4..(17 * 20 + 11) * 4],
            &[0, 0, 0, 255]
        );
    }

    #[test]
    fn test_horizontal_gradient_opaque_and_alpha() {
        let mut buf = vec![0u8; 16 * 4 * 4];
        fill_horizontal_gradient(
            &mut buf,
            16,
            4,
            0,
            0,
            16,
            4,
            pack_rgba(0, 0, 128, 255),
            pack_rgba(16, 132, 208, 255),
        );
        // Row 0 and Row 3 must match identically
        assert_eq!(&buf[0..64], &buf[3 * 64..4 * 64]);
        assert_eq!(&buf[0..4], &[0, 0, 128, 255]);
        assert_eq!(&buf[15 * 4..16 * 4], &[16, 132, 208, 255]);
    }

    #[test]
    fn test_bevel_3d_and_aero_gloss() {
        let mut buf = vec![0u8; 32 * 24 * 4];
        draw_bevel_3d(
            &mut buf,
            32,
            24,
            2,
            2,
            30,
            22,
            pack_rgba(255, 255, 255, 255),
            pack_rgba(223, 223, 223, 255),
            pack_rgba(0, 0, 0, 255),
            pack_rgba(128, 128, 128, 255),
        );
        assert_eq!(&buf[(2 * 32 + 2) * 4..(2 * 32 + 3) * 4], &[255, 255, 255, 255]);
        assert_eq!(&buf[(21 * 32 + 29) * 4..(21 * 32 + 30) * 4], &[0, 0, 0, 255]);

        let mut aero = vec![0u8; 64 * 32 * 4];
        draw_aero_gloss_rect(
            &mut aero,
            64,
            32,
            0,
            0,
            64,
            32,
            pack_rgba(0xf2, 0xf2, 0xf2, 255),
            pack_rgba(0xcf, 0xcf, 0xcf, 255),
            pack_rgba(0x70, 0x70, 0x70, 255),
            3,
        );
        // Border pixel at (0, 0)
        assert_eq!(&aero[0..4], &[0x70, 0x70, 0x70, 255]);
        // Interior specular line pixel at (4, 1) must be brighter than top_rgba
        assert!(aero[(1 * 64 + 4) * 4] > 0xf2);
    }
}
