//! SIMD128 per-pixel DIBSection, surface blit, and window composition kernels.
//!
//! Pixel format conventions (little-endian):
//! - Guest 32bpp DIBSection: `[B, G, R, A/X]` bytes (`0xAARRGGBB` as u32)
//! - Host RGBA8888 surface: `[R, G, B, A]` bytes (`0xAABBGGRR` as u32)
//!
//! Used in two modes:
//! 1. Linked as a Rust `rlib` directly inside `vibe-hle-wasm` so guest DIBSection
//!    to composed RGBA8888 framebuffer stays 100% inside WASM linear memory with
//!    zero copies.
//! 2. Compiled as standalone `public/vibedos-wasm/vibe-surface.wasm` (zero host
//!    imports, wasm32 SIMD128) for the TypeScript `X86HleKernel` / `GdiEngine`
//!    host path (`src/nt/x86hle/surfaceWasm.ts`).

use std::cell::RefCell;

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
use core::arch::wasm32::{
    i8x16, i8x16_swizzle, u32x4_splat, u8x16_bitmask, u8x16_eq, v128, v128_load, v128_or,
    v128_store,
};

const ALPHA_OPAQUE: u32 = 0xff00_0000;

#[inline(always)]
fn bgra_to_rgba_scalar(px: u32, force_opaque: bool) -> u32 {
    let swapped = (px & 0xff00_ff00) | ((px & 0x00ff_0000) >> 16) | ((px & 0x0000_00ff) << 16);
    if force_opaque {
        swapped | ALPHA_OPAQUE
    } else {
        swapped
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn bgra_swizzle_mask() -> v128 {
    i8x16(2, 1, 0, 3, 6, 5, 4, 7, 10, 9, 8, 11, 14, 13, 12, 15)
}

/// Converts a slice of 32bpp BGRA/BGRX pixels to RGBA8888 in place.
/// Uses wasm32 SIMD128 (4 pixels per instruction, 2x unrolled = 8 pixels/iter)
/// when compiled with `+simd128`.
pub fn dib32_bgra_to_rgba_slice_inplace(buf: &mut [u32], force_opaque: bool) {
    let len = buf.len();
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let mask = bgra_swizzle_mask();
        let alpha = u32x4_splat(ALPHA_OPAQUE);
        let ptr = buf.as_mut_ptr();
        if force_opaque {
            while i + 8 <= len {
                let p0 = ptr.add(i) as *mut v128;
                let p1 = ptr.add(i + 4) as *mut v128;
                let v0 = v128_or(i8x16_swizzle(v128_load(p0), mask), alpha);
                let v1 = v128_or(i8x16_swizzle(v128_load(p1), mask), alpha);
                v128_store(p0, v0);
                v128_store(p1, v1);
                i += 8;
            }
            while i + 4 <= len {
                let p0 = ptr.add(i) as *mut v128;
                let v0 = v128_or(i8x16_swizzle(v128_load(p0), mask), alpha);
                v128_store(p0, v0);
                i += 4;
            }
        } else {
            while i + 8 <= len {
                let p0 = ptr.add(i) as *mut v128;
                let p1 = ptr.add(i + 4) as *mut v128;
                let v0 = i8x16_swizzle(v128_load(p0), mask);
                let v1 = i8x16_swizzle(v128_load(p1), mask);
                v128_store(p0, v0);
                v128_store(p1, v1);
                i += 8;
            }
            while i + 4 <= len {
                let p0 = ptr.add(i) as *mut v128;
                let v0 = i8x16_swizzle(v128_load(p0), mask);
                v128_store(p0, v0);
                i += 4;
            }
        }
    }

    while i < len {
        buf[i] = bgra_to_rgba_scalar(buf[i], force_opaque);
        i += 1;
    }
}

/// Converts a single row from `src` (BGRA/BGRX) into `dst` (RGBA8888).
#[inline]
pub fn dib32_bgra_to_rgba_row(src: &[u32], dst: &mut [u32], force_opaque: bool) {
    let len = src.len().min(dst.len());
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let mask = bgra_swizzle_mask();
        let alpha = u32x4_splat(ALPHA_OPAQUE);
        let sp = src.as_ptr();
        let dp = dst.as_mut_ptr();
        if force_opaque {
            while i + 8 <= len {
                let v0 = v128_or(i8x16_swizzle(v128_load(sp.add(i) as *const v128), mask), alpha);
                let v1 = v128_or(i8x16_swizzle(v128_load(sp.add(i + 4) as *const v128), mask), alpha);
                v128_store(dp.add(i) as *mut v128, v0);
                v128_store(dp.add(i + 4) as *mut v128, v1);
                i += 8;
            }
            while i + 4 <= len {
                let v0 = v128_or(i8x16_swizzle(v128_load(sp.add(i) as *const v128), mask), alpha);
                v128_store(dp.add(i) as *mut v128, v0);
                i += 4;
            }
        } else {
            while i + 8 <= len {
                let v0 = i8x16_swizzle(v128_load(sp.add(i) as *const v128), mask);
                let v1 = i8x16_swizzle(v128_load(sp.add(i + 4) as *const v128), mask);
                v128_store(dp.add(i) as *mut v128, v0);
                v128_store(dp.add(i + 4) as *mut v128, v1);
                i += 8;
            }
            while i + 4 <= len {
                let v0 = i8x16_swizzle(v128_load(sp.add(i) as *const v128), mask);
                v128_store(dp.add(i) as *mut v128, v0);
                i += 4;
            }
        }
    }

    while i < len {
        dst[i] = bgra_to_rgba_scalar(src[i], force_opaque);
        i += 1;
    }
}

/// Converts a packed `span x rows` BGRA/BGRX buffer to RGBA8888 in place,
/// optionally flipping vertically (bottom-up DIB) in the same pass.
pub fn dib32_bgra_to_rgba_rect_inplace(
    buf: &mut [u32],
    span: usize,
    rows: usize,
    flip_y: bool,
    force_opaque: bool,
) {
    let total = match span.checked_mul(rows) {
        Some(n) if n > 0 && n <= buf.len() => n,
        _ => return,
    };
    if !flip_y {
        dib32_bgra_to_rgba_slice_inplace(&mut buf[..total], force_opaque);
        return;
    }

    let half = rows / 2;
    for r in 0..half {
        let top_off = r * span;
        let bot_off = (rows - 1 - r) * span;
        let (head, tail) = buf.split_at_mut(bot_off);
        let top_row = &mut head[top_off..top_off + span];
        let bot_row = &mut tail[..span];
        swap_and_convert_rows(top_row, bot_row, force_opaque);
    }
    if rows & 1 == 1 {
        let mid_off = half * span;
        dib32_bgra_to_rgba_slice_inplace(&mut buf[mid_off..mid_off + span], force_opaque);
    }
}

#[inline]
fn swap_and_convert_rows(top_row: &mut [u32], bot_row: &mut [u32], force_opaque: bool) {
    let len = top_row.len().min(bot_row.len());
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let mask = bgra_swizzle_mask();
        let alpha = u32x4_splat(ALPHA_OPAQUE);
        let tp = top_row.as_mut_ptr();
        let bp = bot_row.as_mut_ptr();
        if force_opaque {
            while i + 4 <= len {
                let p_top = tp.add(i) as *mut v128;
                let p_bot = bp.add(i) as *mut v128;
                let vt = v128_or(i8x16_swizzle(v128_load(p_top), mask), alpha);
                let vb = v128_or(i8x16_swizzle(v128_load(p_bot), mask), alpha);
                v128_store(p_top, vb);
                v128_store(p_bot, vt);
                i += 4;
            }
        } else {
            while i + 4 <= len {
                let p_top = tp.add(i) as *mut v128;
                let p_bot = bp.add(i) as *mut v128;
                let vt = i8x16_swizzle(v128_load(p_top), mask);
                let vb = i8x16_swizzle(v128_load(p_bot), mask);
                v128_store(p_top, vb);
                v128_store(p_bot, vt);
                i += 4;
            }
        }
    }

    while i < len {
        let t = bgra_to_rgba_scalar(top_row[i], force_opaque);
        let b = bgra_to_rgba_scalar(bot_row[i], force_opaque);
        top_row[i] = b;
        bot_row[i] = t;
        i += 1;
    }
}

/// Direct 2-buffer fused DIBSection 32bpp BGRA/BGRX -> RGBA8888 sub-rect blit.
/// Zero-copy when both `src` (guest RAM) and `dst` (composed framebuffer) live
/// inside the same WASM linear memory (e.g. `vibe-hle-wasm`).
#[allow(clippy::too_many_arguments)]
pub fn dib32_to_rgba_blit(
    src: &[u32],
    src_stride: usize,
    src_h: usize,
    src_x: usize,
    src_y: usize,
    dst: &mut [u32],
    dst_stride: usize,
    dst_x: usize,
    dst_y: usize,
    span_w: usize,
    span_h: usize,
    top_down: bool,
    force_opaque: bool,
) -> usize {
    if span_w == 0 || span_h == 0 || src_stride == 0 || dst_stride == 0 {
        return 0;
    }
    if src_x + span_w > src_stride || src_y + span_h > src_h {
        return 0;
    }
    if dst_x + span_w > dst_stride {
        return 0;
    }
    let max_src = src_h.checked_mul(src_stride).unwrap_or(usize::MAX);
    let max_dst = (dst_y + span_h).checked_mul(dst_stride).unwrap_or(usize::MAX);
    if max_src > src.len() || max_dst > dst.len() {
        return 0;
    }

    for row in 0..span_h {
        let s_row = src_y + row;
        let mem_row = if top_down { s_row } else { src_h - 1 - s_row };
        let s_off = mem_row * src_stride + src_x;
        let d_off = (dst_y + row) * dst_stride + dst_x;
        dib32_bgra_to_rgba_row(
            &src[s_off..s_off + span_w],
            &mut dst[d_off..d_off + span_w],
            force_opaque,
        );
    }
    span_w * span_h
}

/// Forces opaque alpha (`0xff00_0000`) on a packed RGBA8888 slice in place.
/// Mirrors window-DC SRCCOPY in `GdiEngine.bitBlt`.
pub fn srccopy_opaque_inplace(buf: &mut [u32]) {
    let len = buf.len();
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let alpha = u32x4_splat(ALPHA_OPAQUE);
        let ptr = buf.as_mut_ptr();
        while i + 8 <= len {
            let p0 = ptr.add(i) as *mut v128;
            let p1 = ptr.add(i + 4) as *mut v128;
            v128_store(p0, v128_or(v128_load(p0), alpha));
            v128_store(p1, v128_or(v128_load(p1), alpha));
            i += 8;
        }
        while i + 4 <= len {
            let p0 = ptr.add(i) as *mut v128;
            v128_store(p0, v128_or(v128_load(p0), alpha));
            i += 4;
        }
    }

    while i < len {
        buf[i] |= ALPHA_OPAQUE;
        i += 1;
    }
}

/// 2-buffer window SRCCOPY with opaque alpha fold (`dst = src | 0xff00_0000`).
#[allow(clippy::too_many_arguments)]
pub fn srccopy_opaque_blit(
    src: &[u32],
    src_stride: usize,
    src_x: usize,
    src_y: usize,
    dst: &mut [u32],
    dst_stride: usize,
    dst_x: usize,
    dst_y: usize,
    span_w: usize,
    span_h: usize,
) -> usize {
    if span_w == 0 || span_h == 0 || src_stride == 0 || dst_stride == 0 {
        return 0;
    }
    for row in 0..span_h {
        let s_off = (src_y + row) * src_stride + src_x;
        let d_off = (dst_y + row) * dst_stride + dst_x;
        if s_off + span_w > src.len() || d_off + span_w > dst.len() {
            return 0;
        }
        let s_row = &src[s_off..s_off + span_w];
        let d_row = &mut dst[d_off..d_off + span_w];
        let mut i = 0usize;
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        unsafe {
            let alpha = u32x4_splat(ALPHA_OPAQUE);
            let sp = s_row.as_ptr();
            let dp = d_row.as_mut_ptr();
            while i + 8 <= span_w {
                v128_store(dp.add(i) as *mut v128, v128_or(v128_load(sp.add(i) as *const v128), alpha));
                v128_store(
                    dp.add(i + 4) as *mut v128,
                    v128_or(v128_load(sp.add(i + 4) as *const v128), alpha),
                );
                i += 8;
            }
            while i + 4 <= span_w {
                v128_store(dp.add(i) as *mut v128, v128_or(v128_load(sp.add(i) as *const v128), alpha));
                i += 4;
            }
        }
        while i < span_w {
            d_row[i] = s_row[i] | ALPHA_OPAQUE;
            i += 1;
        }
    }
    span_w * span_h
}

/// 1:1 window surface and layered `prcDirty` Porter-Duff source-over composition.
/// Matches `GdiEngine.alphaBlend` integer rounding (`(x + 127) / 255`) bit-for-bit.
#[allow(clippy::too_many_arguments)]
pub fn compose_over_rect(
    dst: &mut [u32],
    dst_stride: usize,
    dst_x: usize,
    dst_y: usize,
    src: &[u32],
    src_stride: usize,
    src_x: usize,
    src_y: usize,
    span_w: usize,
    span_h: usize,
    const_alpha: u32,
    use_src_alpha: bool,
    preserve_dst_alpha: bool,
) -> usize {
    let sca = const_alpha & 0xff;
    if sca == 0 || span_w == 0 || span_h == 0 || dst_stride == 0 || src_stride == 0 {
        return 0;
    }
    if sca == 255 && !use_src_alpha {
        if preserve_dst_alpha {
            for row in 0..span_h {
                let s_off = (src_y + row) * src_stride + src_x;
                let d_off = (dst_y + row) * dst_stride + dst_x;
                if s_off + span_w > src.len() || d_off + span_w > dst.len() {
                    return 0;
                }
                dst[d_off..d_off + span_w].copy_from_slice(&src[s_off..s_off + span_w]);
            }
            return span_w * span_h;
        }
        return srccopy_opaque_blit(
            src, src_stride, src_x, src_y, dst, dst_stride, dst_x, dst_y, span_w, span_h,
        );
    }

    let inv_sca = 255 - sca;
    for row in 0..span_h {
        let s_off = (src_y + row) * src_stride + src_x;
        let d_off = (dst_y + row) * dst_stride + dst_x;
        if s_off + span_w > src.len() || d_off + span_w > dst.len() {
            return 0;
        }
        let s_row = &src[s_off..s_off + span_w];
        let d_row = &mut dst[d_off..d_off + span_w];

        if use_src_alpha {
            if sca == 255 {
                for i in 0..span_w {
                    let sp = s_row[i];
                    if sp == 0 {
                        continue;
                    }
                    let sa = sp >> 24;
                    if sa == 255 && !preserve_dst_alpha {
                        d_row[i] = sp | ALPHA_OPAQUE;
                        continue;
                    }
                    let dp = d_row[i];
                    let sr = sp & 0xff;
                    let sg = (sp >> 8) & 0xff;
                    let sb = (sp >> 16) & 0xff;
                    let dr = dp & 0xff;
                    let dg = (dp >> 8) & 0xff;
                    let db = (dp >> 16) & 0xff;
                    let inv_a = 255 - sa;
                    let r = (sr + (dr * inv_a + 127) / 255).min(255);
                    let g = (sg + (dg * inv_a + 127) / 255).min(255);
                    let b = (sb + (db * inv_a + 127) / 255).min(255);
                    let a = if preserve_dst_alpha {
                        let da = dp >> 24;
                        (sa + (da * inv_a + 127) / 255).min(255)
                    } else {
                        255
                    };
                    d_row[i] = r | (g << 8) | (b << 16) | (a << 24);
                }
            } else {
                for i in 0..span_w {
                    let sp = s_row[i];
                    if sp == 0 {
                        continue;
                    }
                    let dp = d_row[i];
                    let sr = sp & 0xff;
                    let sg = (sp >> 8) & 0xff;
                    let sb = (sp >> 16) & 0xff;
                    let sa = sp >> 24;
                    let dr = dp & 0xff;
                    let dg = (dp >> 8) & 0xff;
                    let db = (dp >> 16) & 0xff;
                    let eff_a = (sa * sca + 127) / 255;
                    let inv_eff_a = 255 - eff_a;
                    let r = ((sr * sca + dr * inv_eff_a + 127) / 255).min(255);
                    let g = ((sg * sca + dg * inv_eff_a + 127) / 255).min(255);
                    let b = ((sb * sca + db * inv_eff_a + 127) / 255).min(255);
                    let a = if preserve_dst_alpha {
                        let da = dp >> 24;
                        (eff_a + (da * inv_eff_a + 127) / 255).min(255)
                    } else {
                        255
                    };
                    d_row[i] = r | (g << 8) | (b << 16) | (a << 24);
                }
            }
        } else {
            for i in 0..span_w {
                let sp = s_row[i];
                let dp = d_row[i];
                let sr = sp & 0xff;
                let sg = (sp >> 8) & 0xff;
                let sb = (sp >> 16) & 0xff;
                let dr = dp & 0xff;
                let dg = (dp >> 8) & 0xff;
                let db = (dp >> 16) & 0xff;
                let r = (sr * sca + dr * inv_sca + 127) / 255;
                let g = (sg * sca + dg * inv_sca + 127) / 255;
                let b = (sb * sca + db * inv_sca + 127) / 255;
                d_row[i] = r | (g << 8) | (b << 16) | ALPHA_OPAQUE;
            }
        }
    }
    span_w * span_h
}

/// Fast SIMD128 equality check over two `u32` pixel buffers.
pub fn pixels_equal_u32(a: &[u32], b: &[u32]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let len = a.len();
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let ap = a.as_ptr();
        let bp = b.as_ptr();
        while i + 4 <= len {
            let va = v128_load(ap.add(i) as *const v128);
            let vb = v128_load(bp.add(i) as *const v128);
            if u8x16_bitmask(u8x16_eq(va, vb)) != 0xffff {
                return false;
            }
            i += 4;
        }
    }

    while i < len {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// SIMD128 64-byte unrolled 32-bit solid fill (native WASM equivalent of `qt_memfill32_sse2`).
/// Fills `dst` with `value`, writing 16 pixels (64 bytes) per loop iteration with `v128_store`.
pub fn memfill32_slice(dst: &mut [u32], value: u32) {
    let len = dst.len();
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let v = u32x4_splat(value);
        let ptr = dst.as_mut_ptr();
        while i + 16 <= len {
            v128_store(ptr.add(i) as *mut v128, v);
            v128_store(ptr.add(i + 4) as *mut v128, v);
            v128_store(ptr.add(i + 8) as *mut v128, v);
            v128_store(ptr.add(i + 12) as *mut v128, v);
            i += 16;
        }
        while i + 4 <= len {
            v128_store(ptr.add(i) as *mut v128, v);
            i += 4;
        }
    }

    while i < len {
        dst[i] = value;
        i += 1;
    }
}

/// Bulk sRGB8 -> linear16 LUT conversion matching `QColorTrcLut::toLinear64`.
/// Reads 32-bit BGRA/ARGB pixels (`[c0, c1, c2, a]` bytes), looks up `c0`, `c1`, `c2`
/// in the 256-entry `lut16` table, expands alpha `a * 257`, and writes 64-bit `QRgba64`
/// (`[u16; 4]` packed into `u64`: `(c0_16) | (c1_16 << 16) | (c2_16 << 32) | (a_16 << 48)`).
pub fn srgb8_to_linear16_lut_slice(src: &[u32], dst_rgba64: &mut [u64], lut16: &[u16; 256]) -> usize {
    let len = src.len().min(dst_rgba64.len());
    for i in 0..len {
        let px = src[i];
        let c0 = lut16[(px & 0xff) as usize] as u64;
        let c1 = lut16[((px >> 8) & 0xff) as usize] as u64;
        let c2 = lut16[((px >> 16) & 0xff) as usize] as u64;
        let a8 = ((px >> 24) & 0xff) as u64;
        let a16 = (a8 << 8) | a8;
        dst_rgba64[i] = c0 | (c1 << 16) | (c2 << 32) | (a16 << 48);
    }
    len
}

/// Bulk `QRgba64` 16-bit-per-channel shift-and-round scaling (`(ch * weight + 0x8000) >> 16`,
/// matching Qt5Gui's `shrd $0x10` rounding loop in `QRgba64` image rescaling).
/// Accumulates `src_a * weight_a + src_b * weight_b` (with `weight_a + weight_b == 65536`)
/// per 16-bit channel with exact `+ 0x8000` rounding.
pub fn rgba64_lerp_round_slice(
    src_a: &[u64],
    src_b: &[u64],
    dst: &mut [u64],
    weight_a: u32,
    weight_b: u32,
) -> usize {
    let len = src_a.len().min(src_b.len()).min(dst.len());
    let wa = weight_a as u64;
    let wb = weight_b as u64;
    for i in 0..len {
        let pa = src_a[i];
        let pb = src_b[i];
        let c0 = (((pa & 0xffff) * wa + (pb & 0xffff) * wb + 0x8000) >> 16).min(0xffff);
        let c1 = ((((pa >> 16) & 0xffff) * wa + ((pb >> 16) & 0xffff) * wb + 0x8000) >> 16).min(0xffff);
        let c2 = ((((pa >> 32) & 0xffff) * wa + ((pb >> 32) & 0xffff) * wb + 0x8000) >> 16).min(0xffff);
        let c3 = ((((pa >> 48) & 0xffff) * wa + ((pb >> 48) & 0xffff) * wb + 0x8000) >> 16).min(0xffff);
        dst[i] = c0 | (c1 << 16) | (c2 << 32) | (c3 << 48);
    }
    len
}

// =============================================================================
// C-ABI WASM exports (zero host imports, persistent scratch buffers)
// =============================================================================

thread_local! {
    static SCRATCH_A: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    static SCRATCH_B: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    static COMPOSED_FB: RefCell<ComposedFb> = const { RefCell::new(ComposedFb::new()) };
}

/// 16-byte-aligned composed RGBA8888 framebuffer owned in WASM linear memory,
/// with dirty-rect tracking and a monotonic generation counter so JS hosts
/// detect both `WebAssembly.Memory` growth and guest window resize reallocations.
pub struct ComposedFb {
    /// Backing storage with up to 3 u32 padding words for 16-byte alignment.
    storage: Vec<u32>,
    /// Start index into `storage` aligned to 16 bytes (4 u32s).
    aligned_offset: usize,
    pub width: usize,
    pub height: usize,
    pub generation: u32,
    pub dirty_l: i32,
    pub dirty_t: i32,
    pub dirty_r: i32,
    pub dirty_b: i32,
}

impl ComposedFb {
    pub const fn new() -> Self {
        Self {
            storage: Vec::new(),
            aligned_offset: 0,
            width: 0,
            height: 0,
            generation: 0,
            dirty_l: 0,
            dirty_t: 0,
            dirty_r: 0,
            dirty_b: 0,
        }
    }

    pub fn resize(&mut self, width: usize, height: usize) -> *mut u32 {
        let w = width.clamp(1, 4096);
        let h = height.clamp(1, 4096);
        let pixels = match w.checked_mul(h) {
            Some(n) if n > 0 => n,
            _ => return core::ptr::null_mut(),
        };
        let need = pixels + 4;
        if self.storage.len() < need {
            self.storage.resize(need, ALPHA_OPAQUE);
        }
        let base_addr = self.storage.as_ptr() as usize;
        let rem = base_addr & 15;
        let pad_bytes = if rem == 0 { 0 } else { 16 - rem };
        self.aligned_offset = pad_bytes / 4;
        self.width = w;
        self.height = h;
        self.generation = self.generation.wrapping_add(1);
        self.dirty_l = 0;
        self.dirty_t = 0;
        self.dirty_r = w as i32;
        self.dirty_b = h as i32;
        unsafe { self.storage.as_mut_ptr().add(self.aligned_offset) }
    }

    pub fn as_ptr(&self) -> *const u32 {
        if self.width == 0 || self.height == 0 {
            return core::ptr::null();
        }
        unsafe { self.storage.as_ptr().add(self.aligned_offset) }
    }

    pub fn as_mut_slice(&mut self) -> &mut [u32] {
        let len = self.width * self.height;
        if len == 0 {
            return &mut [];
        }
        &mut self.storage[self.aligned_offset..self.aligned_offset + len]
    }

    pub fn byte_len(&self) -> usize {
        self.width * self.height * 4
    }

    pub fn mark_dirty(&mut self, l: i32, t: i32, r: i32, b: i32) {
        let cl = l.clamp(0, self.width as i32);
        let ct = t.clamp(0, self.height as i32);
        let cr = r.clamp(0, self.width as i32);
        let cb = b.clamp(0, self.height as i32);
        if cl >= cr || ct >= cb {
            return;
        }
        if self.dirty_l >= self.dirty_r || self.dirty_t >= self.dirty_b {
            self.dirty_l = cl;
            self.dirty_t = ct;
            self.dirty_r = cr;
            self.dirty_b = cb;
        } else {
            if cl < self.dirty_l {
                self.dirty_l = cl;
            }
            if ct < self.dirty_t {
                self.dirty_t = ct;
            }
            if cr > self.dirty_r {
                self.dirty_r = cr;
            }
            if cb > self.dirty_b {
                self.dirty_b = cb;
            }
        }
    }

    pub fn clear_dirty(&mut self) {
        self.dirty_l = self.width as i32;
        self.dirty_t = self.height as i32;
        self.dirty_r = 0;
        self.dirty_b = 0;
    }
}

/// Resizes the WASM-owned 16-byte-aligned composed RGBA8888 framebuffer and returns `fb_ptr`.
#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_resize(width: usize, height: usize) -> *mut u32 {
    COMPOSED_FB.with(|cell| cell.borrow_mut().resize(width, height))
}

/// Returns the current 16-byte-aligned `fb_ptr` (re-query after resize or memory growth).
#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_ptr() -> *const u32 {
    COMPOSED_FB.with(|cell| cell.borrow().as_ptr())
}

/// Returns `width * height * 4` byte length of the composed framebuffer.
#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_byte_len() -> usize {
    COMPOSED_FB.with(|cell| cell.borrow().byte_len())
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_width() -> usize {
    COMPOSED_FB.with(|cell| cell.borrow().width)
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_height() -> usize {
    COMPOSED_FB.with(|cell| cell.borrow().height)
}

/// Monotonic counter incremented on every `surface_fb_resize` call.
#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_generation() -> u32 {
    COMPOSED_FB.with(|cell| cell.borrow().generation)
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_dirty_l() -> i32 {
    COMPOSED_FB.with(|cell| cell.borrow().dirty_l)
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_dirty_t() -> i32 {
    COMPOSED_FB.with(|cell| cell.borrow().dirty_t)
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_dirty_r() -> i32 {
    COMPOSED_FB.with(|cell| cell.borrow().dirty_r)
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_dirty_b() -> i32 {
    COMPOSED_FB.with(|cell| cell.borrow().dirty_b)
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_mark_dirty(l: i32, t: i32, r: i32, b: i32) {
    COMPOSED_FB.with(|cell| cell.borrow_mut().mark_dirty(l, t, r, b));
}

#[unsafe(no_mangle)]
pub extern "C" fn surface_fb_clear_dirty() {
    COMPOSED_FB.with(|cell| cell.borrow_mut().clear_dirty());
}

fn ensure_scratch(cell: &'static std::thread::LocalKey<RefCell<Vec<u32>>>, min_len: usize) -> *mut u32 {
    cell.with(|buf| {
        let mut v = buf.borrow_mut();
        if v.len() < min_len {
            let cap = min_len.next_power_of_two().max(4096);
            v.resize(cap, 0);
        }
        v.as_mut_ptr()
    })
}

/// Returns a pointer to a persistent u32 scratch buffer of at least `min_len` pixels.
#[unsafe(no_mangle)]
pub extern "C" fn surface_scratch_u32_ptr(min_len: usize) -> *mut u32 {
    if min_len == 0 || min_len > 64 * 1024 * 1024 {
        return core::ptr::null_mut();
    }
    ensure_scratch(&SCRATCH_A, min_len)
}

/// Returns a pointer to a second persistent u32 scratch buffer (for 2-buffer compose).
#[unsafe(no_mangle)]
pub extern "C" fn surface_scratch2_u32_ptr(min_len: usize) -> *mut u32 {
    if min_len == 0 || min_len > 64 * 1024 * 1024 {
        return core::ptr::null_mut();
    }
    ensure_scratch(&SCRATCH_B, min_len)
}

/// In-place 32bpp BGRA/BGRX -> RGBA8888 conversion for a packed `span x rows` buffer.
/// `flip_y != 0` vertically flips rows in the same pass (bottom-up DIB).
/// `force_opaque != 0` sets alpha to `0xff` (window DC SRCCOPY).
#[unsafe(no_mangle)]
pub extern "C" fn surface_dib32_bgra_to_rgba_inplace(
    buf_ptr: *mut u32,
    span: usize,
    rows: usize,
    flip_y: i32,
    force_opaque: i32,
) -> usize {
    if buf_ptr.is_null() {
        return 0;
    }
    let total = match span.checked_mul(rows) {
        Some(n) if n > 0 => n,
        _ => return 0,
    };
    let slice = unsafe { core::slice::from_raw_parts_mut(buf_ptr, total) };
    dib32_bgra_to_rgba_rect_inplace(slice, span, rows, flip_y != 0, force_opaque != 0);
    total
}

/// Direct 2-buffer 32bpp BGRA/BGRX -> RGBA8888 sub-rect blit inside WASM linear memory.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn surface_dib32_to_rgba_blit(
    src_ptr: *const u32,
    src_stride: usize,
    src_h: usize,
    src_x: usize,
    src_y: usize,
    dst_ptr: *mut u32,
    dst_stride: usize,
    dst_x: usize,
    dst_y: usize,
    span_w: usize,
    span_h: usize,
    top_down: i32,
    force_opaque: i32,
) -> usize {
    if src_ptr.is_null() || dst_ptr.is_null() || span_w == 0 || span_h == 0 {
        return 0;
    }
    let src_len = match src_stride.checked_mul(src_h) {
        Some(n) if n > 0 => n,
        _ => return 0,
    };
    let dst_rows = match dst_y.checked_add(span_h) {
        Some(n) => n,
        None => return 0,
    };
    let dst_len = match dst_stride.checked_mul(dst_rows) {
        Some(n) if n > 0 => n,
        _ => return 0,
    };
    let src = unsafe { core::slice::from_raw_parts(src_ptr, src_len) };
    let dst = unsafe { core::slice::from_raw_parts_mut(dst_ptr, dst_len) };
    dib32_to_rgba_blit(
        src,
        src_stride,
        src_h,
        src_x,
        src_y,
        dst,
        dst_stride,
        dst_x,
        dst_y,
        span_w,
        span_h,
        top_down != 0,
        force_opaque != 0,
    )
}

/// In-place opaque alpha fold (`px |= 0xff00_0000`) for `count` RGBA8888 pixels.
#[unsafe(no_mangle)]
pub extern "C" fn surface_srccopy_opaque_inplace(buf_ptr: *mut u32, count: usize) -> usize {
    if buf_ptr.is_null() || count == 0 {
        return 0;
    }
    let slice = unsafe { core::slice::from_raw_parts_mut(buf_ptr, count) };
    srccopy_opaque_inplace(slice);
    count
}

/// 1:1 window surface & layered `prcDirty` alpha composition over a packed or strided rect.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn surface_compose_over(
    dst_ptr: *mut u32,
    dst_stride: usize,
    dst_x: usize,
    dst_y: usize,
    src_ptr: *const u32,
    src_stride: usize,
    src_x: usize,
    src_y: usize,
    span_w: usize,
    span_h: usize,
    const_alpha: u32,
    use_src_alpha: i32,
    preserve_dst_alpha: i32,
) -> usize {
    if dst_ptr.is_null() || src_ptr.is_null() || span_w == 0 || span_h == 0 {
        return 0;
    }
    let dst_rows = match dst_y.checked_add(span_h) {
        Some(n) => n,
        None => return 0,
    };
    let src_rows = match src_y.checked_add(span_h) {
        Some(n) => n,
        None => return 0,
    };
    let dst_len = match dst_stride.checked_mul(dst_rows) {
        Some(n) if n > 0 => n,
        _ => return 0,
    };
    let src_len = match src_stride.checked_mul(src_rows) {
        Some(n) if n > 0 => n,
        _ => return 0,
    };
    let dst = unsafe { core::slice::from_raw_parts_mut(dst_ptr, dst_len) };
    let src = unsafe { core::slice::from_raw_parts(src_ptr, src_len) };
    compose_over_rect(
        dst,
        dst_stride,
        dst_x,
        dst_y,
        src,
        src_stride,
        src_x,
        src_y,
        span_w,
        span_h,
        const_alpha,
        use_src_alpha != 0,
        preserve_dst_alpha != 0,
    )
}

/// Returns 1 if `a[..count] == b[..count]`, else 0.
#[unsafe(no_mangle)]
pub extern "C" fn surface_pixels_equal(a_ptr: *const u32, b_ptr: *const u32, count: usize) -> i32 {
    if count == 0 {
        return 1;
    }
    if a_ptr.is_null() || b_ptr.is_null() {
        return 0;
    }
    let a = unsafe { core::slice::from_raw_parts(a_ptr, count) };
    let b = unsafe { core::slice::from_raw_parts(b_ptr, count) };
    if pixels_equal_u32(a, b) { 1 } else { 0 }
}

/// SIMD128 64-byte unrolled 32-bit solid fill (`qt_memfill32_sse2` equivalent).
#[unsafe(no_mangle)]
pub extern "C" fn surface_memfill32(dst_ptr: *mut u32, count: usize, value: u32) -> usize {
    if dst_ptr.is_null() || count == 0 {
        return 0;
    }
    let dst = unsafe { core::slice::from_raw_parts_mut(dst_ptr, count) };
    memfill32_slice(dst, value);
    count
}

/// Bulk sRGB8 -> linear16 LUT conversion (`QColorTrcLut::toLinear64` equivalent).
#[unsafe(no_mangle)]
pub extern "C" fn surface_srgb8_to_linear16_lut(
    src_ptr: *const u32,
    dst_rgba64_ptr: *mut u64,
    lut16_ptr: *const u16,
    count: usize,
) -> usize {
    if src_ptr.is_null() || dst_rgba64_ptr.is_null() || lut16_ptr.is_null() || count == 0 {
        return 0;
    }
    let src = unsafe { core::slice::from_raw_parts(src_ptr, count) };
    let dst = unsafe { core::slice::from_raw_parts_mut(dst_rgba64_ptr, count) };
    let lut_slice = unsafe { core::slice::from_raw_parts(lut16_ptr, 256) };
    let lut: &[u16; 256] = match lut_slice.try_into() {
        Ok(arr) => arr,
        Err(_) => return 0,
    };
    srgb8_to_linear16_lut_slice(src, dst, lut)
}

/// Bulk `QRgba64` 16-bit-per-channel shift-and-round lerp (`shrd $0x10` equivalent).
#[unsafe(no_mangle)]
pub extern "C" fn surface_rgba64_lerp_round(
    src_a_ptr: *const u64,
    src_b_ptr: *const u64,
    dst_ptr: *mut u64,
    count: usize,
    weight_a: u32,
    weight_b: u32,
) -> usize {
    if src_a_ptr.is_null() || src_b_ptr.is_null() || dst_ptr.is_null() || count == 0 {
        return 0;
    }
    let src_a = unsafe { core::slice::from_raw_parts(src_a_ptr, count) };
    let src_b = unsafe { core::slice::from_raw_parts(src_b_ptr, count) };
    let dst = unsafe { core::slice::from_raw_parts_mut(dst_ptr, count) };
    rgba64_lerp_round_slice(src_a, src_b, dst, weight_a, weight_b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dib32_top_down_and_bottom_up_odd_width() {
        // 5x3 BGRX image (odd width and odd height to exercise SIMD tail + middle row)
        let w = 5usize;
        let h = 3usize;
        let mut src = vec![0u32; w * h];
        for y in 0..h {
            for x in 0..w {
                let b = ((x * 17 + y * 3) & 0xff) as u32;
                let g = ((y * 41 + x * 5) & 0xff) as u32;
                let r = ((x * 29 + y * 13) & 0xff) as u32;
                let a = ((x + y) & 0x7f) as u32;
                src[y * w + x] = b | (g << 8) | (r << 16) | (a << 24);
            }
        }

        // Top-down opaque
        let mut buf_td = src.clone();
        dib32_bgra_to_rgba_rect_inplace(&mut buf_td, w, h, false, true);
        let mut dst_td = vec![0u32; w * h];
        assert_eq!(
            dib32_to_rgba_blit(&src, w, h, 0, 0, &mut dst_td, w, 0, 0, w, h, true, true),
            w * h
        );
        assert_eq!(buf_td, dst_td);
        assert_eq!(buf_td[0], bgra_to_rgba_scalar(src[0], true));

        // Bottom-up preserve alpha
        let mut buf_bu = src.clone();
        dib32_bgra_to_rgba_rect_inplace(&mut buf_bu, w, h, true, false);
        let mut dst_bu = vec![0u32; w * h];
        assert_eq!(
            dib32_to_rgba_blit(&src, w, h, 0, 0, &mut dst_bu, w, 0, 0, w, h, false, false),
            w * h
        );
        assert_eq!(buf_bu, dst_bu);
        assert_eq!(buf_bu[0], bgra_to_rgba_scalar(src[(h - 1) * w], false));
    }

    #[test]
    fn srccopy_opaque_sets_alpha_ff() {
        let mut buf = vec![0x00112233u32, 0x7f445566, 0xff778899, 0x10aabbcc, 0x00deadbe];
        srccopy_opaque_inplace(&mut buf);
        assert_eq!(
            buf,
            vec![0xff112233u32, 0xff445566, 0xff778899, 0xffaabbcc, 0xffdeadbe]
        );
    }

    #[test]
    fn compose_over_matches_win32_rounding() {
        let src = vec![0x80204060u32; 9]; // premultiplied R=0x60, G=0x40, B=0x20, A=0x80
        let mut dst = vec![0xff102030u32; 9];
        assert_eq!(
            compose_over_rect(&mut dst, 3, 0, 0, &src, 3, 0, 0, 3, 3, 255, true, false),
            9
        );
        let inv_a = 255u32 - 0x80;
        let r = (0x60 + (0x30 * inv_a + 127) / 255).min(255);
        let g = (0x40 + (0x20 * inv_a + 127) / 255).min(255);
        let b = (0x20 + (0x10 * inv_a + 127) / 255).min(255);
        let expected = r | (g << 8) | (b << 16) | 0xff00_0000;
        assert_eq!(dst[4], expected);
    }

    #[test]
    fn pixels_equal_detects_single_bit_diff() {
        let a = vec![0xff112233u32; 17];
        let mut b = a.clone();
        assert!(pixels_equal_u32(&a, &b));
        b[16] ^= 1;
        assert!(!pixels_equal_u32(&a, &b));
    }

    #[test]
    fn memfill32_fills_unrolled_and_tail() {
        let mut buf = vec![0u32; 35]; // 2x16 + 3 tail
        memfill32_slice(&mut buf, 0xff2b2b2b);
        assert!(buf.iter().all(|&p| p == 0xff2b2b2b));
    }

    #[test]
    fn srgb8_to_linear16_and_rgba64_lerp_round_exact() {
        let mut lut = [0u16; 256];
        for i in 0..256 {
            lut[i] = ((i * i * 65535 + 32512) / (255 * 255)) as u16;
        }
        let src = [0x80_ff_80_00u32, 0xff_40_20_10u32];
        let mut lin = [0u64; 2];
        assert_eq!(srgb8_to_linear16_lut_slice(&src, &mut lin, &lut), 2);
        let p0 = lin[0];
        assert_eq!(p0 & 0xffff, lut[0] as u64);
        assert_eq!((p0 >> 16) & 0xffff, lut[0x80] as u64);
        assert_eq!((p0 >> 32) & 0xffff, lut[0xff] as u64);
        assert_eq!((p0 >> 48) & 0xffff, 0x8080);

        let a = [0x0000_ffff_8000_0000u64];
        let b = [0xffff_0000_8000_ffffu64];
        let mut out = [0u64; 1];
        assert_eq!(rgba64_lerp_round_slice(&a, &b, &mut out, 32768, 32768), 1);
        // 50/50 blend of 0x0000 and 0xffff = (0xffff * 32768 + 0x8000) >> 16 = 0x8000
        assert_eq!(out[0] & 0xffff, 0x8000);
        assert_eq!((out[0] >> 16) & 0xffff, 0x8000);
        assert_eq!((out[0] >> 32) & 0xffff, 0x8000);
        assert_eq!((out[0] >> 48) & 0xffff, 0x8000);
    }
}
