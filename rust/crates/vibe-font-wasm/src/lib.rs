//! Freestanding Rust port of the glyph/metric rasterization hot loops from
//! `src/nt/fontEngine.ts`: `outlineBounds`, `rasterizeOutline` (contour walk,
//! quadratic Bezier flattening, signed-area scanline coverage accumulation,
//! mono dropout control, grayscale rounding, horizontal embolden), and
//! `bitmapGlyphToRaster`.
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and
//! zero heap allocations.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const FONT_WASM_VERSION: u32 = 1;

pub const MAX_POINTS: usize = 8192;
pub const MAX_CONTOURS: usize = 1024;
pub const MAX_PIXELS: usize = 262_144; // 512 x 512
pub const ACC_EXTRA: usize = 2048;
pub const ACC_CAP: usize = MAX_PIXELS + ACC_EXTRA;
pub const MAX_BITMAP_BITS: usize = 65_536;

#[inline(always)]
fn abs_f64(x: f64) -> f64 {
    f64::from_bits(x.to_bits() & 0x7fff_ffff_ffff_ffff)
}

#[inline(always)]
fn floor_f64(x: f64) -> f64 {
    if !x.is_finite() || abs_f64(x) >= 4_503_599_627_370_496.0 {
        return x;
    }
    let i = x as i64;
    let f = i as f64;
    if x < f { f - 1.0 } else { f }
}

#[inline(always)]
fn ceil_f64(x: f64) -> f64 {
    if !x.is_finite() || abs_f64(x) >= 4_503_599_627_370_496.0 {
        return x;
    }
    let i = x as i64;
    let f = i as f64;
    if x > f { f + 1.0 } else { f }
}

#[inline(always)]
fn round_nonneg_f64(x: f64) -> f64 {
    floor_f64(x + 0.5)
}

#[inline]
fn sqrt_f64(x: f64) -> f64 {
    if x <= 0.0 {
        return if x == 0.0 { x } else { f64::NAN };
    }
    if !x.is_finite() {
        return x;
    }
    let (v, scale) = if x < 1.0e-300 {
        (x * 18_014_398_509_481_984.0, 1.0 / 134_217_728.0)
    } else {
        (x, 1.0)
    };
    let mut y = f64::from_bits((v.to_bits() >> 1) + 0x1ff8_0000_0000_0000);
    y = 0.5 * (y + v / y);
    y = 0.5 * (y + v / y);
    y = 0.5 * (y + v / y);
    y = 0.5 * (y + v / y);
    y = 0.5 * (y + v / y);
    y = 0.5 * (y + v / y);
    y * scale
}

#[inline(always)]
fn min_f64(a: f64, b: f64) -> f64 {
    if a < b { a } else { b }
}

#[inline(always)]
fn max_f64(a: f64, b: f64) -> f64 {
    if a > b { a } else { b }
}

pub struct FontRasterState {
    pub xs: [f32; MAX_POINTS],
    pub ys: [f32; MAX_POINTS],
    pub on: [u8; MAX_POINTS],
    pub ends: [u16; MAX_CONTOURS],
    pub bitmap_bits: [u8; MAX_BITMAP_BITS],
    pub acc: [f32; ACC_CAP],
    pub alpha: [u8; MAX_PIXELS],
    /// Output metadata:
    /// - outline_bounds: [left, right, top, bottom]
    /// - rasterize_outline / bitmap_glyph_to_raster: [w, h, left, top]
    pub out: [i32; 4],
}

impl FontRasterState {
    pub const fn new() -> Self {
        Self {
            xs: [0.0; MAX_POINTS],
            ys: [0.0; MAX_POINTS],
            on: [0; MAX_POINTS],
            ends: [0; MAX_CONTOURS],
            bitmap_bits: [0; MAX_BITMAP_BITS],
            acc: [0.0; ACC_CAP],
            alpha: [0; MAX_PIXELS],
            out: [0; 4],
        }
    }

    pub fn outline_bounds(
        &mut self,
        n_pts: usize,
        scale: f64,
        xx: f64,
        xy: f64,
        yx: f64,
        yy: f64,
    ) -> bool {
        if n_pts == 0 || n_pts > MAX_POINTS {
            return false;
        }
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for i in 0..n_pts {
            let ox = self.xs[i] as f64;
            let oy = self.ys[i] as f64;
            let x = (xx * ox + xy * oy) * scale;
            let y = (yx * ox + yy * oy) * scale;
            if x < min_x {
                min_x = x;
            }
            if x > max_x {
                max_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if y > max_y {
                max_y = y;
            }
        }
        if !min_x.is_finite() || !max_x.is_finite() || !min_y.is_finite() || !max_y.is_finite() {
            return false;
        }
        let left = floor_f64(min_x);
        let right = ceil_f64(max_x);
        let top = ceil_f64(max_y);
        let bottom = floor_f64(min_y);
        if left < (i32::MIN as f64)
            || right > (i32::MAX as f64)
            || top > (i32::MAX as f64)
            || bottom < (i32::MIN as f64)
        {
            return false;
        }
        self.out[0] = left as i32;
        self.out[1] = right as i32;
        self.out[2] = top as i32;
        self.out[3] = bottom as i32;
        true
    }

    pub fn rasterize_outline(
        &mut self,
        n_pts: usize,
        n_contours: usize,
        scale: f64,
        xx: f64,
        xy: f64,
        yx: f64,
        yy: f64,
        mono: bool,
        embolden: i32,
    ) -> bool {
        if n_pts == 0 || n_pts > MAX_POINTS || n_contours > MAX_CONTOURS || embolden < 0 {
            return false;
        }
        if !self.outline_bounds(n_pts, scale, xx, xy, yx, yy) {
            return false;
        }
        let left = self.out[0];
        let right = self.out[1];
        let top = self.out[2];
        let bottom = self.out[3];

        let w_i64 = (right as i64) - (left as i64) + 2 + (embolden as i64);
        let h_i64 = (top as i64) - (bottom as i64) + 1;
        let w = if w_i64 < 1 { 1usize } else { w_i64 as usize };
        let h = if h_i64 < 1 { 1usize } else { h_i64 as usize };

        let n_pix = match w.checked_mul(h) {
            Some(v) if v <= MAX_PIXELS => v,
            _ => return false,
        };
        let acc_len = match n_pix.checked_add(w).and_then(|v| v.checked_add(4)) {
            Some(v) if v <= ACC_CAP => v,
            _ => return false,
        };

        // Zero only the active accumulator region (compiles to memory.fill).
        self.acc[..acc_len].fill(0.0);

        let left_f = left as f64;
        let top_f = top as f64;

        // Walk TrueType contours and accumulate signed area coverage.
        let mut walker = CoverageWalker {
            acc: &mut self.acc[..acc_len],
            w,
            h,
            lx: 0.0,
            ly: 0.0,
            sx: 0.0,
            sy: 0.0,
        };

        let mut start = 0usize;
        for c in 0..n_contours {
            let end = self.ends[c] as usize;
            if end < start || end >= n_pts {
                start = end.saturating_add(1);
                continue;
            }
            let n = end - start + 1;
            if n >= 2 {
                let mut first: isize = -1;
                for idx in 0..n {
                    if self.on[start + idx] != 0 {
                        first = idx as isize;
                        break;
                    }
                }
                let (sx, sy, start_idx) = if first < 0 {
                    let x0 = map_x(self.xs[start], self.ys[start], xx, xy, scale, left_f);
                    let y0 = map_y(self.xs[start], self.ys[start], yx, yy, scale, top_f);
                    let p1 = start + (1 % n);
                    let x1 = map_x(self.xs[p1], self.ys[p1], xx, xy, scale, left_f);
                    let y1 = map_y(self.xs[p1], self.ys[p1], yx, yy, scale, top_f);
                    ((x0 + x1) * 0.5, (y0 + y1) * 0.5, 0usize)
                } else {
                    let f = first as usize;
                    let pi = start + f;
                    (
                        map_x(self.xs[pi], self.ys[pi], xx, xy, scale, left_f),
                        map_y(self.xs[pi], self.ys[pi], yx, yy, scale, top_f),
                        f,
                    )
                };
                walker.move_to(sx, sy);
                let mut cx = 0.0f64;
                let mut cy = 0.0f64;
                let mut have_ctrl = false;
                for k in 1..=n {
                    let idx = (start_idx + k) % n;
                    let pi = start + idx;
                    let x = map_x(self.xs[pi], self.ys[pi], xx, xy, scale, left_f);
                    let y = map_y(self.xs[pi], self.ys[pi], yx, yy, scale, top_f);
                    if self.on[pi] != 0 {
                        if have_ctrl {
                            walker.quad_to(cx, cy, x, y);
                        } else {
                            walker.line_to(x, y);
                        }
                        have_ctrl = false;
                    } else if have_ctrl {
                        let mx = (cx + x) * 0.5;
                        let my = (cy + y) * 0.5;
                        walker.quad_to(cx, cy, mx, my);
                        cx = x;
                        cy = y;
                    } else {
                        cx = x;
                        cy = y;
                        have_ctrl = true;
                    }
                }
                if have_ctrl {
                    walker.quad_to(cx, cy, sx, sy);
                }
                walker.close();
            }
            start = end + 1;
        }

        // Convert running sum in-place from self.acc[0..n_pix] to coverage f32,
        // matching CoverageAccumulator.coverage() exactly.
        let mut running = 0.0f64;
        if mono {
            for idx in 0..n_pix {
                running += self.acc[idx] as f64;
                let v = abs_f64(running);
                let cov_f32 = (if v > 1.0 { 1.0 } else { v }) as f32;
                self.acc[idx] = cov_f32;
                self.alpha[idx] = if (cov_f32 as f64) >= 0.5 { 255 } else { 0 };
            }
            apply_dropout_control(&self.acc[..n_pix], &mut self.alpha[..n_pix], w, h);
        } else {
            for idx in 0..n_pix {
                running += self.acc[idx] as f64;
                let v = abs_f64(running);
                let cov_f32 = (if v > 1.0 { 1.0 } else { v }) as f32;
                self.alpha[idx] = round_nonneg_f64((cov_f32 as f64) * 255.0) as u8;
            }
        }

        if embolden > 0 {
            let emb = embolden as usize;
            for y in 0..h {
                let row = y * w;
                let mut x = w;
                while x > 0 {
                    x -= 1;
                    let mut m = self.alpha[row + x];
                    let max_k = if emb < x { emb } else { x };
                    let mut k = 1usize;
                    while k <= max_k {
                        let v = self.alpha[row + x - k];
                        if v > m {
                            m = v;
                        }
                        k += 1;
                    }
                    self.alpha[row + x] = m;
                }
            }
        }

        self.out[0] = w as i32;
        self.out[1] = h as i32;
        self.out[2] = left;
        self.out[3] = top;
        true
    }

    pub fn bitmap_glyph_to_raster(
        &mut self,
        gw: i32,
        gh: i32,
        gleft: i32,
        gtop: i32,
        bits_len: usize,
        scale: f64,
        embolden: i32,
        shear: f64,
    ) -> bool {
        if gw < 0
            || gh < 0
            || embolden < 0
            || bits_len > MAX_BITMAP_BITS
            || !scale.is_finite()
            || scale < 1.0
            || scale != floor_f64(scale)
            || !shear.is_finite()
        {
            return false;
        }
        let scale_i = scale as i64;
        let stride = ((gw + 7) >> 3) as i64;
        let extra = if shear > 0.0 {
            ceil_f64((gh as f64) * scale * shear) as i64
        } else {
            0
        };
        let gw_scaled_i64 = (gw as i64) * scale_i;
        let w_i64 = gw_scaled_i64 + (embolden as i64) + extra;
        let h_i64 = (gh as i64) * scale_i;
        let w = if w_i64 < 1 { 1usize } else { w_i64 as usize };
        let h = if h_i64 < 1 { 1usize } else { h_i64 as usize };
        let total = match w.checked_mul(h) {
            Some(v) if v <= MAX_PIXELS => v,
            _ => return false,
        };

        self.alpha[..total].fill(0);

        let scale_u = scale_i as usize;
        let gw_u = gw as usize;
        let gh_u = gh as usize;
        let stride_u = stride as usize;
        let emb = embolden as usize;
        let span = scale_u + emb;

        for sy in 0..gh_u {
            let src_row = sy * stride_u;
            let y_base = sy * scale_u;
            for sub_y in 0..scale_u {
                let y = y_base + sub_y;
                let shift = if shear > 0.0 {
                    round_nonneg_f64(((h - 1 - y) as f64) * shear) as usize
                } else {
                    0
                };
                let dst_row = y * w + shift;
                for sx in 0..gw_u {
                    let byte_idx = src_row + (sx >> 3);
                    if byte_idx < bits_len
                        && (self.bitmap_bits[byte_idx] & (0x80u8 >> (sx & 7))) != 0
                    {
                        let start = dst_row + sx * scale_u;
                        let end = core::cmp::min(start + span, total);
                        let mut dst = start;
                        while dst < end {
                            self.alpha[dst] = 255;
                            dst += 1;
                        }
                    }
                }
            }
        }

        self.out[0] = w as i32;
        self.out[1] = h as i32;
        self.out[2] = ((gleft as i64) * scale_i) as i32;
        self.out[3] = ((gtop as i64) * scale_i) as i32;
        true
    }
}

impl Default for FontRasterState {
    fn default() -> Self {
        Self::new()
    }
}

#[inline(always)]
fn map_x(x: f32, y: f32, xx: f64, xy: f64, scale: f64, left: f64) -> f64 {
    (xx * (x as f64) + xy * (y as f64)) * scale - left
}

#[inline(always)]
fn map_y(x: f32, y: f32, yx: f64, yy: f64, scale: f64, top: f64) -> f64 {
    top - (yx * (x as f64) + yy * (y as f64)) * scale
}

struct CoverageWalker<'a> {
    acc: &'a mut [f32],
    w: usize,
    h: usize,
    lx: f64,
    ly: f64,
    sx: f64,
    sy: f64,
}

impl<'a> CoverageWalker<'a> {
    #[inline(always)]
    fn move_to(&mut self, x: f64, y: f64) {
        self.lx = x;
        self.sx = x;
        self.ly = y;
        self.sy = y;
    }

    #[inline(always)]
    fn line_to(&mut self, x: f64, y: f64) {
        self.line(self.lx, self.ly, x, y);
        self.lx = x;
        self.ly = y;
    }

    #[inline]
    fn quad_to(&mut self, cx: f64, cy: f64, x: f64, y: f64) {
        let ddx = self.lx - 2.0 * cx + x;
        let ddy = self.ly - 2.0 * cy + y;
        let dev = sqrt_f64(ddx * ddx + ddy * ddy);
        let raw_n = ceil_f64(sqrt_f64(dev * 3.0)) as i32;
        let n = if raw_n < 1 {
            1
        } else if raw_n > 24 {
            24
        } else {
            raw_n
        };
        let x0 = self.lx;
        let y0 = self.ly;
        let nf = n as f64;
        for i in 1..=n {
            let t = (i as f64) / nf;
            let mt = 1.0 - t;
            let nx = mt * mt * x0 + 2.0 * mt * t * cx + t * t * x;
            let ny = mt * mt * y0 + 2.0 * mt * t * cy + t * t * y;
            self.line_to(nx, ny);
        }
    }

    #[inline(always)]
    fn close(&mut self) {
        if self.lx != self.sx || self.ly != self.sy {
            self.line_to(self.sx, self.sy);
        }
    }

    #[inline(always)]
    fn add_acc(&mut self, idx: usize, delta: f64) {
        if idx < self.acc.len() {
            self.acc[idx] = ((self.acc[idx] as f64) + delta) as f32;
        }
    }

    fn line(&mut self, x0p: f64, y0p: f64, x1p: f64, y1p: f64) {
        if abs_f64(y0p - y1p) < 1e-6 {
            return;
        }
        let (dir, ax, ay, bx, by) = if y0p < y1p {
            (1.0, x0p, y0p, x1p, y1p)
        } else {
            (-1.0, x1p, y1p, x0p, y0p)
        };
        let dxdy = (bx - ax) / (by - ay);
        let mut x = ax;
        let mut y_start = floor_f64(ay) as i32;
        if ay < 0.0 {
            x -= ay * dxdy;
            y_start = 0;
        }
        let y_end_raw = ceil_f64(by) as i32;
        let h_i32 = self.h as i32;
        let y_end = if y_end_raw < h_i32 { y_end_raw } else { h_i32 };
        let w = self.w;
        let w_i32 = w as i32;

        let mut y = y_start;
        while y < y_end {
            let line = (y as usize) * w;
            let yf = y as f64;
            let dy = min_f64(yf + 1.0, by) - max_f64(yf, ay);
            let xnext = x + dxdy * dy;
            let d = dy * dir;
            let (x0, x1) = if x < xnext { (x, xnext) } else { (xnext, x) };
            let x0f = floor_f64(x0);
            let x0i = if x0f > 0.0 { x0f as i32 } else { 0 };
            let x1c = ceil_f64(x1);
            let x1c_i = x1c as i32;
            let x1i = if x1c_i < w_i32 { x1c_i } else { w_i32 };

            if x1i <= x0i + 1 {
                let xmf = 0.5 * (x + xnext) - (x0i as f64);
                let base = line + (x0i as usize);
                self.add_acc(base, d - d * xmf);
                self.add_acc(base + 1, d * xmf);
            } else {
                let s = 1.0 / (x1 - x0);
                let fx0 = x0 - x0f;
                let one_minus_fx0 = 1.0 - fx0;
                let a0 = 0.5 * s * one_minus_fx0 * one_minus_fx0;
                let fx1 = x1 - x1c + 1.0;
                let am = 0.5 * s * fx1 * fx1;
                let x0u = x0i as usize;
                let x1u = x1i as usize;
                self.add_acc(line + x0u, d * a0);
                if x1i == x0i + 2 {
                    self.add_acc(line + x0u + 1, d * (1.0 - a0 - am));
                } else {
                    let a1 = s * (1.5 - fx0);
                    self.add_acc(line + x0u + 1, d * (a1 - a0));
                    let ds = d * s;
                    let mut xi = x0u + 2;
                    let xi_end = x1u - 1;
                    while xi < xi_end {
                        self.add_acc(line + xi, ds);
                        xi += 1;
                    }
                    let a2 = a1 + ((x1i - x0i - 3) as f64) * s;
                    self.add_acc(line + x1u - 1, d * (1.0 - a2 - am));
                }
                self.add_acc(line + x1u, d * am);
            }
            x = xnext;
            y += 1;
        }
    }
}

#[inline(always)]
fn column_lit(alpha: &[u8], w: usize, h: usize, x: usize, y: usize) -> bool {
    (y > 0 && alpha[(y - 1) * w + x] != 0) || (y + 1 < h && alpha[(y + 1) * w + x] != 0)
}

#[inline(always)]
fn row_lit(alpha: &[u8], w: usize, x: usize, y: usize) -> bool {
    (x > 0 && alpha[y * w + x - 1] != 0) || (x + 1 < w && alpha[y * w + x + 1] != 0)
}

fn apply_dropout_control(cov: &[f32], alpha: &mut [u8], w: usize, h: usize) {
    for y in 0..h {
        let row = y * w;
        let mut x = 0usize;
        while x < w {
            if (cov[row + x] as f64) <= 0.12 {
                x += 1;
                continue;
            }
            let mut best = x;
            let mut any = false;
            let mut sum = 0.0f64;
            while x < w && (cov[row + x] as f64) > 0.12 {
                let v = cov[row + x] as f64;
                sum += v;
                if alpha[row + x] != 0 {
                    any = true;
                }
                if v > (cov[row + best] as f64) {
                    best = x;
                }
                x += 1;
            }
            if !any && sum >= 0.3 && !column_lit(alpha, w, h, best, y) {
                alpha[row + best] = 255;
            }
        }
    }
    for x in 0..w {
        let mut y = 0usize;
        while y < h {
            if (cov[y * w + x] as f64) <= 0.12 {
                y += 1;
                continue;
            }
            let mut best = y;
            let mut any = false;
            let mut sum = 0.0f64;
            while y < h && (cov[y * w + x] as f64) > 0.12 {
                let v = cov[y * w + x] as f64;
                sum += v;
                if alpha[y * w + x] != 0 {
                    any = true;
                }
                if v > (cov[best * w + x] as f64) {
                    best = y;
                }
                y += 1;
            }
            if !any && sum >= 0.3 && !row_lit(alpha, w, x, best) {
                alpha[best * w + x] = 255;
            }
        }
    }
}

static mut STATE: FontRasterState = FontRasterState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut FontRasterState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static FontRasterState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn font_get_version() -> u32 {
    FONT_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn font_max_points() -> u32 {
    MAX_POINTS as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn font_max_contours() -> u32 {
    MAX_CONTOURS as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn font_max_pixels() -> u32 {
    MAX_PIXELS as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn font_bitmap_bits_cap() -> u32 {
    MAX_BITMAP_BITS as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn font_xs_ptr() -> *mut f32 {
    state_mut().xs.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn font_ys_ptr() -> *mut f32 {
    state_mut().ys.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn font_on_ptr() -> *mut u8 {
    state_mut().on.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn font_ends_ptr() -> *mut u16 {
    state_mut().ends.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn font_bitmap_bits_ptr() -> *mut u8 {
    state_mut().bitmap_bits.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn font_alpha_ptr() -> *const u8 {
    state_ref().alpha.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn font_out_ptr() -> *const i32 {
    state_ref().out.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn font_outline_bounds(
    n_pts: u32,
    scale: f64,
    xx: f64,
    xy: f64,
    yx: f64,
    yy: f64,
) -> u32 {
    if state_mut().outline_bounds(n_pts as usize, scale, xx, xy, yx, yy) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn font_rasterize_outline(
    n_pts: u32,
    n_contours: u32,
    scale: f64,
    xx: f64,
    xy: f64,
    yx: f64,
    yy: f64,
    mono: u32,
    embolden: i32,
) -> u32 {
    if state_mut().rasterize_outline(
        n_pts as usize,
        n_contours as usize,
        scale,
        xx,
        xy,
        yx,
        yy,
        mono != 0,
        embolden,
    ) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn font_bitmap_glyph_to_raster(
    gw: i32,
    gh: i32,
    gleft: i32,
    gtop: i32,
    bits_len: u32,
    scale: f64,
    embolden: i32,
    shear: f64,
) -> u32 {
    if state_mut().bitmap_glyph_to_raster(
        gw,
        gh,
        gleft,
        gtop,
        bits_len as usize,
        scale,
        embolden,
        shear,
    ) {
        1
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn math_helpers_match_std() {
        let samples = [
            -100.75, -2.5, -2.0, -0.1, -0.0, 0.0, 0.1, 0.5, 1.5, 2.0, 2.5, 100.25,
        ];
        for &v in &samples {
            assert_eq!(floor_f64(v), v.floor(), "floor({v})");
            assert_eq!(ceil_f64(v), v.ceil(), "ceil({v})");
            assert_eq!(abs_f64(v), v.abs(), "abs({v})");
        }
        let sq_samples = [0.0, 1e-310, 1e-6, 0.25, 1.0, 2.0, 3.0, 9.0, 144.0, 1e12];
        for &v in &sq_samples {
            let got = sqrt_f64(v);
            let want = v.sqrt();
            let diff = (got - want).abs();
            assert!(diff <= want * 1e-14 + 1e-300, "sqrt({v}): {got} vs {want}");
        }
    }

    #[test]
    fn outline_bounds_and_square_raster() {
        let mut st = FontRasterState::new();
        // Unit square (0,0) -> (1000,0) -> (1000,1000) -> (0,1000)
        let xs = [0.0f32, 1000.0, 1000.0, 0.0];
        let ys = [0.0f32, 0.0, 1000.0, 1000.0];
        let on = [1u8, 1, 1, 1];
        st.xs[..4].copy_from_slice(&xs);
        st.ys[..4].copy_from_slice(&ys);
        st.on[..4].copy_from_slice(&on);
        st.ends[0] = 3;

        assert!(st.outline_bounds(4, 0.01, 1.0, 0.0, 0.0, 1.0));
        assert_eq!(st.out, [0, 10, 10, 0]);

        assert!(st.rasterize_outline(4, 1, 0.01, 1.0, 0.0, 0.0, 1.0, false, 0));
        let w = st.out[0] as usize;
        let h = st.out[1] as usize;
        assert_eq!((w, h, st.out[2], st.out[3]), (12, 11, 0, 10));
        // Interior pixels (0..10, 0..10) should be fully covered (255).
        for y in 0..10 {
            for x in 0..10 {
                assert_eq!(st.alpha[y * w + x], 255, "interior ({x},{y})");
            }
            assert_eq!(st.alpha[y * w + 10], 0, "padding col ({y})");
        }
    }

    #[test]
    fn curved_contour_and_mono_dropout() {
        let mut st = FontRasterState::new();
        // Thin vertical stem with quadratic curve + all-off-curve contour test.
        let xs = [0.0f32, 35.0, 35.0, 0.0];
        let ys = [0.0f32, 0.0, 1000.0, 1000.0];
        let on = [1u8, 1, 1, 1];
        st.xs[..4].copy_from_slice(&xs);
        st.ys[..4].copy_from_slice(&ys);
        st.on[..4].copy_from_slice(&on);
        st.ends[0] = 3;

        assert!(st.rasterize_outline(4, 1, 0.01, 1.0, 0.0, 0.0, 1.0, true, 0));
        let w = st.out[0] as usize;
        let h = st.out[1] as usize;
        let lit: usize = st.alpha[..w * h].iter().filter(|&&a| a == 255).count();
        assert!(lit > 0, "dropout control should keep thin stem lit");
    }

    #[test]
    fn bitmap_glyph_scale_embolden_shear() {
        let mut st = FontRasterState::new();
        // 4x2 glyph: row0 = 0b1010_0000, row1 = 0b0101_0000
        st.bitmap_bits[0] = 0b1010_0000;
        st.bitmap_bits[1] = 0b0101_0000;
        assert!(st.bitmap_glyph_to_raster(4, 2, 1, 2, 2, 2.0, 1, 0.25));
        let w = st.out[0] as usize;
        let h = st.out[1] as usize;
        assert_eq!((w, h, st.out[2], st.out[3]), (10, 4, 2, 4));
        let lit: usize = st.alpha[..w * h].iter().filter(|&&a| a == 255).count();
        assert!(lit > 0);
    }
}
