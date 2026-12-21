//! Freestanding zero-import Rust/WASM port of Windows XP Magnifier (`magnify.exe`)
//! core engine:
//! - Source viewport clamping & cursor tracking (`compute_viewport`)
//! - Nearest-neighbor RGBA integer magnification (`zoom_nearest`)
//! - Color inversion filter preserving alpha (`invert_rgba`)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const MAGNIFY_VERSION: u32 = 1;
const SRC_CAP: usize = 64 * 64;
const DST_CAP: usize = 128 * 128;

static mut SRC_BUF: [u32; SRC_CAP] = [0; SRC_CAP];
static mut DST_BUF: [u32; DST_CAP] = [0; DST_CAP];

/// Computes clamped top-left `(src_x, src_y)` for a magnification lens centered on `(cx, cy)`.
#[inline]
pub fn compute_viewport(cx: i32, cy: i32, screen_w: i32, screen_h: i32, dst_w: i32, dst_h: i32, zoom: i32) -> (i32, i32) {
    let z = zoom.clamp(1, 9);
    let src_w = (dst_w / z).max(1).min(screen_w.max(1));
    let src_h = (dst_h / z).max(1).min(screen_h.max(1));
    let max_x = (screen_w - src_w).max(0);
    let max_y = (screen_h - src_h).max(0);
    let sx = (cx - src_w / 2).clamp(0, max_x);
    let sy = (cy - src_h / 2).clamp(0, max_y);
    (sx, sy)
}

/// Nearest-neighbor pixel zoom with optional color inversion (preserving alpha byte).
pub fn zoom_nearest(
    src: &[u32],
    src_w: usize,
    src_h: usize,
    dst: &mut [u32],
    dst_w: usize,
    dst_h: usize,
    ox: usize,
    oy: usize,
    zoom: usize,
    invert: bool,
) -> usize {
    let z = zoom.clamp(1, 9);
    let mask = if invert { 0x00FF_FFFFu32 } else { 0 };
    let mut written = 0usize;
    for dy in 0..dst_h {
        let sy = (oy + dy / z).min(src_h.saturating_sub(1));
        let srow = sy * src_w;
        let drow = dy * dst_w;
        if drow >= dst.len() { break; }
        for dx in 0..dst_w {
            let sx = (ox + dx / z).min(src_w.saturating_sub(1));
            if drow + dx < dst.len() && srow + sx < src.len() {
                dst[drow + dx] = src[srow + sx] ^ mask;
                written += 1;
            }
        }
    }
    written
}

#[unsafe(no_mangle)] pub extern "C" fn magnify_version() -> u32 { MAGNIFY_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn magnify_src_ptr() -> *mut u32 { core::ptr::addr_of_mut!(SRC_BUF) as *mut u32 }
#[unsafe(no_mangle)] pub extern "C" fn magnify_dst_ptr() -> *mut u32 { core::ptr::addr_of_mut!(DST_BUF) as *mut u32 }

/// Returns packed `(src_y << 16) | (src_x & 0xffff)`.
#[unsafe(no_mangle)]
pub extern "C" fn magnify_compute_viewport(
    cx: i32, cy: i32, screen_w: i32, screen_h: i32, dst_w: i32, dst_h: i32, zoom: i32,
) -> u32 {
    let (sx, sy) = compute_viewport(cx, cy, screen_w, screen_h, dst_w, dst_h, zoom);
    ((sy as u32) << 16) | ((sx as u32) & 0xFFFF)
}

#[unsafe(no_mangle)]
pub extern "C" fn magnify_zoom_nearest(
    src_w: u32, src_h: u32, dst_w: u32, dst_h: u32, ox: u32, oy: u32, zoom: u32, invert: u32,
) -> u32 {
    unsafe {
        zoom_nearest(
            &*core::ptr::addr_of!(SRC_BUF),
            src_w as usize, src_h as usize,
            &mut *core::ptr::addr_of_mut!(DST_BUF),
            dst_w as usize, dst_h as usize,
            ox as usize, oy as usize,
            zoom as usize, invert != 0,
        ) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewport_and_zoom() {
        assert_eq!(compute_viewport(0, 0, 800, 600, 200, 100, 2), (0, 0));
        assert_eq!(compute_viewport(800, 600, 800, 600, 200, 100, 2), (700, 550));
        let src = [0xff112233u32, 0xff445566, 0xff778899, 0xffaabbcc];
        let mut dst = [0u32; 16];
        assert_eq!(zoom_nearest(&src, 2, 2, &mut dst, 4, 4, 0, 0, 2, false), 16);
        assert_eq!(dst[0], 0xff112233);
        assert_eq!(dst[1], 0xff112233);
        assert_eq!(dst[15], 0xffaabbcc);
        zoom_nearest(&src, 2, 2, &mut dst, 4, 4, 0, 0, 2, true);
        assert_eq!(dst[0], 0xffeeddcc);
    }
}
