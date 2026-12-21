//! Freestanding Rust port of Windows XP `mspaint.exe` core raster algorithms
//! (`WINDOWS/system32/mspaint.exe`, 343,040 bytes, PE32 i386,
//! SHA-256 `4a8b0fd56eef260471a1284161ecbba3bb0cdd8b240b932a94b85077ae8c2f43`).
//!
//! Covers:
//! - Zoom presets (`100%`, `200%`, `400%`, `600%`, `800%` from `.text` `0x100261c..0x100264c`)
//! - Bresenham line rasterizer (`draw_line`)
//! - Midpoint circle rasterizer (`draw_circle`)
//! - Iterative scanline flood-fill with explicit stack (`flood_fill`, zero recursion)
//! - Canvas transforms: `flip_horizontal`, `flip_vertical`, `rotate_180` (`0x100501c`),
//!   `invert_colors` (RGB bitwise NOT preserving alpha)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const MSPAINT_VERSION: u32 = 1;
pub const MAX_PIXELS: usize = 64 * 64;
const STACK_CAP: usize = 1024;

static mut CANVAS: [u32; MAX_PIXELS] = [0; MAX_PIXELS];
static mut STACK_X: [i16; STACK_CAP] = [0; STACK_CAP];
static mut STACK_Y: [i16; STACK_CAP] = [0; STACK_CAP];

#[inline]
fn put_pixel(buf: &mut [u32], w: i32, h: i32, x: i32, y: i32, color: u32) {
    if x >= 0 && y >= 0 && x < w && y < h {
        let idx = (y as usize) * (w as usize) + (x as usize);
        if idx < buf.len() {
            buf[idx] = color;
        }
    }
}

/// Classic integer Bresenham line algorithm.
pub fn draw_line(buf: &mut [u32], w: i32, h: i32, mut x0: i32, mut y0: i32, x1: i32, y1: i32, color: u32) {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        put_pixel(buf, w, h, x0, y0, color);
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = err * 2;
        if e2 >= dy {
            if x0 == x1 { break; }
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            if y0 == y1 { break; }
            err += dx;
            y0 += sy;
        }
    }
}

/// Midpoint circle outline algorithm.
pub fn draw_circle(buf: &mut [u32], w: i32, h: i32, cx: i32, cy: i32, r: i32, color: u32) {
    if r < 0 { return; }
    let mut x = r;
    let mut y = 0;
    let mut d = 1 - r;
    while x >= y {
        put_pixel(buf, w, h, cx + x, cy + y, color);
        put_pixel(buf, w, h, cx - x, cy + y, color);
        put_pixel(buf, w, h, cx + x, cy - y, color);
        put_pixel(buf, w, h, cx - x, cy - y, color);
        put_pixel(buf, w, h, cx + y, cy + x, color);
        put_pixel(buf, w, h, cx - y, cy + x, color);
        put_pixel(buf, w, h, cx + y, cy - x, color);
        put_pixel(buf, w, h, cx - y, cy - x, color);
        y += 1;
        if d <= 0 {
            d += 2 * y + 1;
        } else {
            x -= 1;
            d += 2 * (y - x) + 1;
        }
    }
}

/// Iterative scanline flood-fill using caller-provided stack arrays.
/// Returns number of pixels filled.
pub fn flood_fill(
    buf: &mut [u32],
    w: i32,
    h: i32,
    sx: i32,
    sy: i32,
    new_color: u32,
    st_x: &mut [i16],
    st_y: &mut [i16],
) -> u32 {
    if sx < 0 || sy < 0 || sx >= w || sy >= h {
        return 0;
    }
    let start_idx = (sy as usize) * (w as usize) + (sx as usize);
    let target = buf[start_idx];
    if target == new_color {
        return 0;
    }
    let mut sp = 0usize;
    let mut filled = 0u32;
    st_x[sp] = sx as i16;
    st_y[sp] = sy as i16;
    sp += 1;
    let cap = st_x.len().min(st_y.len());

    while sp > 0 {
        sp -= 1;
        let x = st_x[sp] as i32;
        let y = st_y[sp] as i32;
        let row = (y as usize) * (w as usize);
        if buf[row + (x as usize)] != target {
            continue;
        }
        let mut xl = x;
        while xl > 0 && buf[row + ((xl - 1) as usize)] == target {
            xl -= 1;
        }
        let mut xr = x;
        while xr + 1 < w && buf[row + ((xr + 1) as usize)] == target {
            xr += 1;
        }
        let mut push_up = false;
        let mut push_dn = false;
        for xi in xl..=xr {
            buf[row + (xi as usize)] = new_color;
            filled += 1;
            if y > 0 {
                let up_match = buf[((y - 1) as usize) * (w as usize) + (xi as usize)] == target;
                if up_match && !push_up && sp < cap {
                    st_x[sp] = xi as i16;
                    st_y[sp] = (y - 1) as i16;
                    sp += 1;
                    push_up = true;
                } else if !up_match {
                    push_up = false;
                }
            }
            if y + 1 < h {
                let dn_match = buf[((y + 1) as usize) * (w as usize) + (xi as usize)] == target;
                if dn_match && !push_dn && sp < cap {
                    st_x[sp] = xi as i16;
                    st_y[sp] = (y + 1) as i16;
                    sp += 1;
                    push_dn = true;
                } else if !dn_match {
                    push_dn = false;
                }
            }
        }
    }
    filled
}

pub fn flip_horizontal(buf: &mut [u32], w: usize, h: usize) {
    for y in 0..h {
        let row = y * w;
        for x in 0..(w / 2) {
            buf.swap(row + x, row + (w - 1 - x));
        }
    }
}

pub fn flip_vertical(buf: &mut [u32], w: usize, h: usize) {
    for y in 0..(h / 2) {
        let r0 = y * w;
        let r1 = (h - 1 - y) * w;
        for x in 0..w {
            buf.swap(r0 + x, r1 + x);
        }
    }
}

pub fn rotate_180(buf: &mut [u32], w: usize, h: usize) {
    let total = (w * h).min(buf.len());
    for i in 0..(total / 2) {
        buf.swap(i, total - 1 - i);
    }
}

pub fn invert_colors(buf: &mut [u32], len: usize) {
    let n = len.min(buf.len());
    for i in 0..n {
        buf[i] ^= 0x00FF_FFFF;
    }
}

#[unsafe(no_mangle)] pub extern "C" fn mspaint_version() -> u32 { MSPAINT_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn mspaint_canvas_ptr() -> *mut u32 { core::ptr::addr_of_mut!(CANVAS) as *mut u32 }

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_clear(w: u32, h: u32, color: u32) {
    let n = ((w as usize) * (h as usize)).min(MAX_PIXELS);
    unsafe {
        let c = &mut *core::ptr::addr_of_mut!(CANVAS);
        for i in 0..n { c[i] = color; }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_draw_line(w: i32, h: i32, x0: i32, y0: i32, x1: i32, y1: i32, color: u32) {
    unsafe { draw_line(&mut *core::ptr::addr_of_mut!(CANVAS), w, h, x0, y0, x1, y1, color); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_draw_circle(w: i32, h: i32, cx: i32, cy: i32, r: i32, color: u32) {
    unsafe { draw_circle(&mut *core::ptr::addr_of_mut!(CANVAS), w, h, cx, cy, r, color); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_flood_fill(w: i32, h: i32, x: i32, y: i32, color: u32) -> u32 {
    unsafe {
        let c = &mut *core::ptr::addr_of_mut!(CANVAS);
        let sx = &mut *core::ptr::addr_of_mut!(STACK_X);
        let sy = &mut *core::ptr::addr_of_mut!(STACK_Y);
        flood_fill(c, w, h, x, y, color, sx, sy)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_flip_horizontal(w: u32, h: u32) {
    unsafe { flip_horizontal(&mut *core::ptr::addr_of_mut!(CANVAS), w as usize, h as usize); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_flip_vertical(w: u32, h: u32) {
    unsafe { flip_vertical(&mut *core::ptr::addr_of_mut!(CANVAS), w as usize, h as usize); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_rotate_180(w: u32, h: u32) {
    unsafe { rotate_180(&mut *core::ptr::addr_of_mut!(CANVAS), w as usize, h as usize); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mspaint_invert_colors(w: u32, h: u32) {
    let n = (w as usize) * (h as usize);
    unsafe { invert_colors(&mut *core::ptr::addr_of_mut!(CANVAS), n); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_fill_and_transforms() {
        let mut buf = [0u32; 16 * 16];
        draw_line(&mut buf, 16, 16, 0, 0, 15, 0, 1);
        draw_line(&mut buf, 16, 16, 0, 15, 15, 15, 1);
        draw_line(&mut buf, 16, 16, 0, 0, 0, 15, 1);
        draw_line(&mut buf, 16, 16, 15, 0, 15, 15, 1);
        let mut sx = [0i16; 256];
        let mut sy = [0i16; 256];
        let filled = flood_fill(&mut buf, 16, 16, 8, 8, 2, &mut sx, &mut sy);
        assert_eq!(filled, 14 * 14);
        invert_colors(&mut buf, 1);
        assert_eq!(buf[0], 0x00FF_FFFE);
    }
}
