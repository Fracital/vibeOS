//! Fast O(1)-per-pixel separable box blur and Windows DWM material shaders.
//!
//! Implements:
//! - 3-pass sliding-window separable box blur approximating a Gaussian kernel
//!   (`sigma = 5.0` by default) over dirty rectangles with fixed-point
//!   reciprocal scaling (no per-pixel division in the inner loop).
//! - Windows 7 `uDWM.dll` / `dwmcore.dll` Aero Glass colorization, luminance-weighted
//!   afterglow, and 125-degree diagonal glass reflection streaks.
//! - Windows 10 Acrylic luminosity normalization and procedural noise grain.
//! - Windows 11 Mica wallpaper-sampled backdrop tinting.
//!
//! Zero external crate dependencies; compiles cleanly on `wasm32-unknown-unknown`.

/// Packed 8-bit sRGB RGBA pixel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba8 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba8 {
    #[inline]
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Construct from Win32 `0xAARRGGBB` colorization value.
    #[inline]
    pub const fn from_argb(argb: u32) -> Self {
        Self {
            a: ((argb >> 24) & 0xff) as u8,
            r: ((argb >> 16) & 0xff) as u8,
            g: ((argb >> 8) & 0xff) as u8,
            b: (argb & 0xff) as u8,
        }
    }

    /// Convert to Win32 `0xAARRGGBB`.
    #[inline]
    pub const fn to_argb(self) -> u32 {
        ((self.a as u32) << 24)
            | ((self.r as u32) << 16)
            | ((self.g as u32) << 8)
            | (self.b as u32)
    }

    /// Straight-alpha Porter-Duff source-over composite (`src` over `dst`).
    #[inline]
    pub fn over(dst: Self, src: Self) -> Self {
        let sa = src.a as u32;
        if sa == 0 {
            return dst;
        }
        if sa == 255 {
            return src;
        }
        let inv = 255 - sa;
        let r = (src.r as u32 * sa + dst.r as u32 * inv + 127) / 255;
        let g = (src.g as u32 * sa + dst.g as u32 * inv + 127) / 255;
        let b = (src.b as u32 * sa + dst.b as u32 * inv + 127) / 255;
        let a = sa + ((dst.a as u32 * inv + 127) / 255);
        Self {
            r: r.min(255) as u8,
            g: g.min(255) as u8,
            b: b.min(255) as u8,
            a: a.min(255) as u8,
        }
    }

    /// Linearly interpolate between `self` and `other` with factor `t` in `[0.0, 1.0]`.
    #[inline]
    pub fn lerp(self, other: Self, t: f32) -> Self {
        let t = t.clamp(0.0, 1.0);
        let inv = 1.0 - t;
        Self {
            r: (self.r as f32 * inv + other.r as f32 * t + 0.5) as u8,
            g: (self.g as f32 * inv + other.g as f32 * t + 0.5) as u8,
            b: (self.b as f32 * inv + other.b as f32 * t + 0.5) as u8,
            a: (self.a as f32 * inv + other.a as f32 * t + 0.5) as u8,
        }
    }
}

/// Signed integer rectangle in desktop pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    #[inline]
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    #[inline]
    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    #[inline]
    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    #[inline]
    pub fn intersect(self, other: Self) -> Self {
        let x0 = self.x.max(other.x);
        let y0 = self.y.max(other.y);
        let x1 = self.right().min(other.right());
        let y1 = self.bottom().min(other.bottom());
        if x1 <= x0 || y1 <= y0 {
            Self::default()
        } else {
            Self::new(x0, y0, x1 - x0, y1 - y0)
        }
    }

    #[inline]
    pub fn expand(self, pad: i32) -> Self {
        if self.is_empty() {
            return self;
        }
        Self::new(self.x - pad, self.y - pad, self.w + pad * 2, self.h + pad * 2)
    }

    #[inline]
    pub fn clamp_to_bounds(self, width: u32, height: u32) -> Self {
        self.intersect(Self::new(0, 0, width as i32, height as i32))
    }

    #[inline]
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Tightly packed RGBA8 pixel surface (`4 * width * height` bytes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Surface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl Surface {
    pub fn new(width: u32, height: u32, fill: Rgba8) -> Self {
        let count = (width as usize).saturating_mul(height as usize);
        let mut pixels = vec![0u8; count * 4];
        for chunk in pixels.chunks_exact_mut(4) {
            chunk[0] = fill.r;
            chunk[1] = fill.g;
            chunk[2] = fill.b;
            chunk[3] = fill.a;
        }
        Self {
            width,
            height,
            pixels,
        }
    }

    pub fn from_pixels(width: u32, height: u32, pixels: Vec<u8>) -> Option<Self> {
        let expected = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
        if pixels.len() != expected {
            return None;
        }
        Some(Self {
            width,
            height,
            pixels,
        })
    }

    #[inline]
    pub fn bounds(&self) -> Rect {
        Rect::new(0, 0, self.width as i32, self.height as i32)
    }

    #[inline]
    pub fn get_pixel(&self, x: i32, y: i32) -> Rgba8 {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return Rgba8::default();
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Rgba8::new(
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        )
    }

    #[inline]
    pub fn set_pixel(&mut self, x: i32, y: i32, c: Rgba8) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        self.pixels[idx] = c.r;
        self.pixels[idx + 1] = c.g;
        self.pixels[idx + 2] = c.b;
        self.pixels[idx + 3] = c.a;
    }

    #[inline]
    pub fn blend_pixel(&mut self, x: i32, y: i32, src: Rgba8) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        let dst = Rgba8::new(
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        );
        let out = Rgba8::over(dst, src);
        self.pixels[idx] = out.r;
        self.pixels[idx + 1] = out.g;
        self.pixels[idx + 2] = out.b;
        self.pixels[idx + 3] = out.a;
    }

    pub fn fill_rect(&mut self, rect: Rect, color: Rgba8) {
        let r = rect.clamp_to_bounds(self.width, self.height);
        if r.is_empty() {
            return;
        }
        let stride = self.width as usize * 4;
        for y in r.y..r.bottom() {
            let row_start = y as usize * stride + r.x as usize * 4;
            let row_end = row_start + r.w as usize * 4;
            for px in self.pixels[row_start..row_end].chunks_exact_mut(4) {
                px[0] = color.r;
                px[1] = color.g;
                px[2] = color.b;
                px[3] = color.a;
            }
        }
    }

    /// Generate a deterministic gradient wallpaper surface for testing and previews.
    pub fn win7_harmony_wallpaper(width: u32, height: u32) -> Self {
        let mut s = Self::new(width, height, Rgba8::new(24, 92, 168, 255));
        let w = width.max(1) as f32;
        let h = height.max(1) as f32;
        for y in 0..height {
            let ny = y as f32 / h;
            for x in 0..width {
                let nx = x as f32 / w;
                let glow = (1.0 - ((nx - 0.5).hypot(ny - 0.45) * 1.4).min(1.0)).powi(2);
                let r = (14.0 + 48.0 * nx + 115.0 * glow).clamp(0.0, 255.0) as u8;
                let g = (74.0 + 96.0 * (1.0 - ny) + 90.0 * glow).clamp(0.0, 255.0) as u8;
                let b = (150.0 + 78.0 * (1.0 - 0.5 * ny) + 45.0 * glow).clamp(0.0, 255.0) as u8;
                s.set_pixel(x as i32, y as i32, Rgba8::new(r, g, b, 255));
            }
        }
        s
    }
}

/// DWM colorization parameters matching `DwmGetColorizationParameters` (`uDWM.dll`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ColorizationParams {
    /// Primary glass tint color (`0xAARRGGBB`).
    pub colorization_color: u32,
    /// Luminance-modulated afterglow color (`0xAARRGGBB`).
    pub afterglow_color: u32,
    /// Weight of the primary colorization tint in `[0.0, 1.0]`.
    pub color_balance: f32,
    /// Weight of the afterglow term in `[0.0, 1.0]`.
    pub afterglow_balance: f32,
    /// Weight of the blurred backdrop in `[0.0, 1.0]`.
    pub blur_balance: f32,
    /// Strength of the 125-degree Aero diagonal glass reflection streaks in `[0.0, 1.0]`.
    pub glass_reflection_intensity: f32,
}

impl ColorizationParams {
    /// Windows 7 default Sky Aero active glass parameters.
    pub const fn win7_sky_active() -> Self {
        Self {
            colorization_color: 0xff74_b8fc,
            afterglow_color: 0xff74_b8fc,
            color_balance: 0.24,
            afterglow_balance: 0.32,
            blur_balance: 0.52,
            glass_reflection_intensity: 0.55,
        }
    }

    /// Windows 7 default Sky Aero inactive glass parameters (higher backdrop pass-through).
    pub const fn win7_sky_inactive() -> Self {
        Self {
            colorization_color: 0xff9a_c6f0,
            afterglow_color: 0xff9a_c6f0,
            color_balance: 0.12,
            afterglow_balance: 0.18,
            blur_balance: 0.72,
            glass_reflection_intensity: 0.34,
        }
    }

    /// Windows 10 Acrylic light backdrop parameters.
    pub const fn win10_acrylic_light() -> Self {
        Self {
            colorization_color: 0xfffa_fafa,
            afterglow_color: 0xffff_ffff,
            color_balance: 0.62,
            afterglow_balance: 0.20,
            blur_balance: 0.38,
            glass_reflection_intensity: 0.0,
        }
    }

    /// Windows 10 Acrylic dark backdrop parameters.
    pub const fn win10_acrylic_dark() -> Self {
        Self {
            colorization_color: 0xff1f_1f1f,
            afterglow_color: 0xff2c_2c2c,
            color_balance: 0.64,
            afterglow_balance: 0.12,
            blur_balance: 0.36,
            glass_reflection_intensity: 0.0,
        }
    }

    /// Windows 11 Mica light backdrop parameters.
    pub const fn win11_mica_light() -> Self {
        Self {
            colorization_color: 0xfff3_f3f3,
            afterglow_color: 0xffff_ffff,
            color_balance: 0.80,
            afterglow_balance: 0.05,
            blur_balance: 0.20,
            glass_reflection_intensity: 0.0,
        }
    }

    /// Windows 11 Mica dark backdrop parameters.
    pub const fn win11_mica_dark() -> Self {
        Self {
            colorization_color: 0xff20_2020,
            afterglow_color: 0xff2c_2c2c,
            color_balance: 0.84,
            afterglow_balance: 0.04,
            blur_balance: 0.16,
            glass_reflection_intensity: 0.0,
        }
    }
}

impl Default for ColorizationParams {
    fn default() -> Self {
        Self::win7_sky_active()
    }
}

/// Reusable scratch buffers for zero-allocation dirty-rect blur passes.
#[derive(Debug, Default, Clone)]
pub struct BlurScratch {
    buf_a: Vec<u8>,
    buf_b: Vec<u8>,
}

impl BlurScratch {
    pub fn new() -> Self {
        Self::default()
    }

    fn ensure_len(&mut self, byte_len: usize) {
        if self.buf_a.len() < byte_len {
            self.buf_a.resize(byte_len, 0);
        }
        if self.buf_b.len() < byte_len {
            self.buf_b.resize(byte_len, 0);
        }
    }
}

/// Compute 3 integer box-filter radii approximating a Gaussian blur of standard deviation `sigma`.
///
/// Uses Peter Kovesi's exact variance-matching formula (`w_ideal = sqrt(12 * sigma^2 / n + 1)`).
/// For `sigma = 5.0`, returns `[4, 4, 5]` (box widths `9, 9, 11`, combined sigma = 4.83).
pub fn box_radii_for_sigma(sigma: f32) -> [usize; 3] {
    if sigma <= 0.35 {
        return [0, 0, 0];
    }
    let s2 = sigma * sigma;
    let w_ideal = (4.0 * s2 + 1.0).sqrt();
    let mut wl = w_ideal.floor() as i32;
    if wl % 2 == 0 {
        wl -= 1;
    }
    let wl = wl.max(1);
    let wu = wl + 2;
    let m_ideal = (12.0 * s2 - 3.0 * (wl * wl) as f32 - 12.0 * wl as f32 - 9.0)
        / (-4.0 * wl as f32 - 4.0);
    let m = (m_ideal.round() as i32).clamp(0, 3) as usize;
    let rl = ((wl - 1) / 2) as usize;
    let ru = ((wu - 1) / 2) as usize;
    [
        if 0 < m { rl } else { ru },
        if 1 < m { rl } else { ru },
        if 2 < m { rl } else { ru },
    ]
}

/// Horizontal O(1)-per-pixel sliding-window box blur pass with fixed-point reciprocal scaling.
fn box_blur_h_rgba(src: &[u8], dst: &mut [u8], w: usize, h: usize, radius: usize) {
    if radius == 0 || w == 0 || h == 0 {
        dst[..w * h * 4].copy_from_slice(&src[..w * h * 4]);
        return;
    }
    let win = (radius * 2 + 1) as u32;
    // Fixed-point reciprocal: (sum * inv + 32768) >> 16 == round(sum / win)
    let inv = ((1u64 << 16) + (win as u64 / 2)) / (win as u64);
    let inv = inv as u32;
    let r_i = radius as isize;
    let w_i = w as isize;
    let last_x = w - 1;

    for y in 0..h {
        let row = y * w * 4;
        let first_idx = row;
        let fr = src[first_idx] as u32;
        let fg = src[first_idx + 1] as u32;
        let fb = src[first_idx + 2] as u32;
        let fa = src[first_idx + 3] as u32;

        // Seed sliding window for x = 0: radius+1 copies of x=0 plus x=1..=radius.
        let mut sr = fr * (radius as u32 + 1);
        let mut sg = fg * (radius as u32 + 1);
        let mut sb = fb * (radius as u32 + 1);
        let mut sa = fa * (radius as u32 + 1);

        for k in 1..=radius {
            let sx = k.min(last_x);
            let idx = row + sx * 4;
            sr += src[idx] as u32;
            sg += src[idx + 1] as u32;
            sb += src[idx + 2] as u32;
            sa += src[idx + 3] as u32;
        }

        for x in 0..w {
            let out_idx = row + x * 4;
            dst[out_idx] = ((sr * inv + 0x8000) >> 16).min(255) as u8;
            dst[out_idx + 1] = ((sg * inv + 0x8000) >> 16).min(255) as u8;
            dst[out_idx + 2] = ((sb * inv + 0x8000) >> 16).min(255) as u8;
            dst[out_idx + 3] = ((sa * inv + 0x8000) >> 16).min(255) as u8;

            let sub_x = (x as isize - r_i).clamp(0, w_i - 1) as usize;
            let add_x = (x as isize + r_i + 1).clamp(0, w_i - 1) as usize;
            let sub_idx = row + sub_x * 4;
            let add_idx = row + add_x * 4;

            sr = sr + src[add_idx] as u32 - src[sub_idx] as u32;
            sg = sg + src[add_idx + 1] as u32 - src[sub_idx + 1] as u32;
            sb = sb + src[add_idx + 2] as u32 - src[sub_idx + 2] as u32;
            sa = sa + src[add_idx + 3] as u32 - src[sub_idx + 3] as u32;
        }
    }
}

/// Vertical O(1)-per-pixel sliding-window box blur pass with fixed-point reciprocal scaling.
fn box_blur_v_rgba(src: &[u8], dst: &mut [u8], w: usize, h: usize, radius: usize) {
    if radius == 0 || w == 0 || h == 0 {
        dst[..w * h * 4].copy_from_slice(&src[..w * h * 4]);
        return;
    }
    let win = (radius * 2 + 1) as u32;
    let inv = (((1u64 << 16) + (win as u64 / 2)) / (win as u64)) as u32;
    let stride = w * 4;
    let r_i = radius as isize;
    let h_i = h as isize;
    let last_y = h - 1;

    for x in 0..w {
        let col = x * 4;
        let fr = src[col] as u32;
        let fg = src[col + 1] as u32;
        let fb = src[col + 2] as u32;
        let fa = src[col + 3] as u32;

        let mut sr = fr * (radius as u32 + 1);
        let mut sg = fg * (radius as u32 + 1);
        let mut sb = fb * (radius as u32 + 1);
        let mut sa = fa * (radius as u32 + 1);

        for k in 1..=radius {
            let sy = k.min(last_y);
            let idx = sy * stride + col;
            sr += src[idx] as u32;
            sg += src[idx + 1] as u32;
            sb += src[idx + 2] as u32;
            sa += src[idx + 3] as u32;
        }

        for y in 0..h {
            let out_idx = y * stride + col;
            dst[out_idx] = ((sr * inv + 0x8000) >> 16).min(255) as u8;
            dst[out_idx + 1] = ((sg * inv + 0x8000) >> 16).min(255) as u8;
            dst[out_idx + 2] = ((sb * inv + 0x8000) >> 16).min(255) as u8;
            dst[out_idx + 3] = ((sa * inv + 0x8000) >> 16).min(255) as u8;

            let sub_y = (y as isize - r_i).clamp(0, h_i - 1) as usize;
            let add_y = (y as isize + r_i + 1).clamp(0, h_i - 1) as usize;
            let sub_idx = sub_y * stride + col;
            let add_idx = add_y * stride + col;

            sr = sr + src[add_idx] as u32 - src[sub_idx] as u32;
            sg = sg + src[add_idx + 1] as u32 - src[sub_idx + 1] as u32;
            sb = sb + src[add_idx + 2] as u32 - src[sub_idx + 2] as u32;
            sa = sa + src[add_idx + 3] as u32 - src[sub_idx + 3] as u32;
        }
    }
}

/// Run a 3-pass sliding-window separable box blur over `dirty` in `src`, writing blurred
/// pixels into `dst` (which must have the same dimensions as `src`).
///
/// The sampling region is expanded by the combined 3-pass support radius (`sum(radii)`)
/// so that tiled dirty-rect recomposition matches a full-surface blur bit-for-bit.
pub fn box_blur_3pass_dirty(
    src: &Surface,
    dst: &mut Surface,
    dirty: Rect,
    sigma: f32,
    scratch: &mut BlurScratch,
) {
    assert_eq!(src.width, dst.width, "src and dst width must match");
    assert_eq!(src.height, dst.height, "src and dst height must match");

    let clipped = dirty.clamp_to_bounds(src.width, src.height);
    if clipped.is_empty() {
        return;
    }

    let radii = box_radii_for_sigma(sigma);
    let pad = (radii[0] + radii[1] + radii[2]) as i32;
    let region = clipped.expand(pad).clamp_to_bounds(src.width, src.height);
    let rw = region.w as usize;
    let rh = region.h as usize;
    let byte_len = rw * rh * 4;
    scratch.ensure_len(byte_len);

    // Copy padded region from src into scratch.buf_a.
    let src_stride = src.width as usize * 4;
    let reg_stride = rw * 4;
    for row in 0..rh {
        let sy = (region.y as usize) + row;
        let src_off = sy * src_stride + (region.x as usize) * 4;
        let dst_off = row * reg_stride;
        scratch.buf_a[dst_off..dst_off + reg_stride]
            .copy_from_slice(&src.pixels[src_off..src_off + reg_stride]);
    }

    // 3 separable passes: H(a -> b), V(b -> a).
    for &radius in &radii {
        if radius == 0 {
            continue;
        }
        box_blur_h_rgba(&scratch.buf_a, &mut scratch.buf_b, rw, rh, radius);
        box_blur_v_rgba(&scratch.buf_b, &mut scratch.buf_a, rw, rh, radius);
    }

    // Copy only the unpadded dirty rect back to dst.
    let ox = (clipped.x - region.x) as usize;
    let oy = (clipped.y - region.y) as usize;
    let cw_bytes = clipped.w as usize * 4;
    let dst_stride = dst.width as usize * 4;
    for row in 0..(clipped.h as usize) {
        let src_off = (oy + row) * reg_stride + ox * 4;
        let dst_off = ((clipped.y as usize) + row) * dst_stride + (clipped.x as usize) * 4;
        dst.pixels[dst_off..dst_off + cw_bytes]
            .copy_from_slice(&scratch.buf_a[src_off..src_off + cw_bytes]);
    }
}

/// Evaluate the Windows 7 Aero 125-degree diagonal glass reflection streak intensity in `[0.0, 1.0]`.
///
/// The 125-degree vector has direction `(-0.5736, 0.8192)`, so lines of constant
/// `u = x * 0.819152 + y * 0.573576` run at 125 degrees across the glass frame.
#[inline]
pub fn win7_glass_reflection_streak(local_x: i32, local_y: i32, frame_h: i32) -> f32 {
    // Project onto the axis perpendicular to 125 degrees.
    let u = local_x as f32 * 0.819_152 + local_y as f32 * 0.573_576;
    // Repeating 260px glass texture period matching Windows 7 aero.msstyles reflection sheet.
    let phase = u.rem_euclid(260.0) / 260.0;

    // Primary broad sheen band centered around phase 0.24.
    let band1 = {
        let d = (phase - 0.24).abs() / 0.13;
        if d < 1.0 {
            let s = 1.0 - d;
            s * s * 0.28
        } else {
            0.0
        }
    };
    // Crisp narrow specular highlight band centered around phase 0.30.
    let band2 = {
        let d = (phase - 0.30).abs() / 0.032;
        if d < 1.0 {
            let s = 1.0 - d;
            s * s * 0.42
        } else {
            0.0
        }
    };
    // Secondary subtle streak centered around phase 0.68.
    let band3 = {
        let d = (phase - 0.68).abs() / 0.08;
        if d < 1.0 {
            let s = 1.0 - d;
            s * s * 0.18
        } else {
            0.0
        }
    };

    // Vertical falloff keeps titlebar gloss crisp and tapers gently down side borders.
    let h = frame_h.max(1) as f32;
    let ny = (local_y as f32 / h).clamp(0.0, 1.0);
    let vertical_fade = 1.0 - ny * 0.45;

    ((band1 + band2 + band3) * vertical_fade).clamp(0.0, 1.0)
}

/// Apply the Windows 7 `uDWM` Aero Glass colorization, afterglow, and reflection formula
/// to a single blurred backdrop pixel.
#[inline]
pub fn apply_win7_aero_glass_pixel(
    blurred: Rgba8,
    params: &ColorizationParams,
    local_x: i32,
    local_y: i32,
    frame_h: i32,
) -> Rgba8 {
    let br = blurred.r as f32 / 255.0;
    let bg = blurred.g as f32 / 255.0;
    let bb = blurred.b as f32 / 255.0;

    // Rec. 709 luminance drives the uDWM afterglow halo.
    let lum = 0.2126 * br + 0.7152 * bg + 0.0722 * bb;

    let col = Rgba8::from_argb(params.colorization_color);
    let ag = Rgba8::from_argb(params.afterglow_color);

    let cr = col.r as f32 / 255.0;
    let cg = col.g as f32 / 255.0;
    let cb = col.b as f32 / 255.0;

    let ar = ag.r as f32 / 255.0;
    let ag_g = ag.g as f32 / 255.0;
    let ab = ag.b as f32 / 255.0;

    let mut r = br * params.blur_balance
        + ar * lum * params.afterglow_balance
        + cr * params.color_balance;
    let mut g = bg * params.blur_balance
        + ag_g * lum * params.afterglow_balance
        + cg * params.color_balance;
    let mut b = bb * params.blur_balance
        + ab * lum * params.afterglow_balance
        + cb * params.color_balance;

    let streak = win7_glass_reflection_streak(local_x, local_y, frame_h)
        * params.glass_reflection_intensity.clamp(0.0, 1.0);

    // Soft screen-like specular blend preserves highlight saturation without hard clipping.
    r = (r + streak * (1.0 - r * 0.35)).clamp(0.0, 1.0);
    g = (g + streak * (1.0 - g * 0.35)).clamp(0.0, 1.0);
    b = (b + streak * (1.0 - b * 0.35)).clamp(0.0, 1.0);

    Rgba8::new(
        (r * 255.0 + 0.5) as u8,
        (g * 255.0 + 0.5) as u8,
        (b * 255.0 + 0.5) as u8,
        255,
    )
}

/// Deterministic fast 2D integer hash returning signed procedural grain in `[-1.0, 1.0]`.
#[inline]
pub fn acrylic_noise_grain(x: i32, y: i32) -> f32 {
    let mut h = (x as u32).wrapping_mul(0x27d4_eb2d) ^ (y as u32).wrapping_mul(0x1656_67b1);
    h ^= h >> 15;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^= h >> 16;
    // Map top 16 bits to [-1.0, 1.0].
    let unit = ((h >> 16) as f32) * (1.0 / 32767.5) - 1.0;
    unit.clamp(-1.0, 1.0)
}

/// Apply Windows 10 Acrylic luminosity normalization, tint, and subtle procedural noise grain.
#[inline]
pub fn apply_win10_acrylic_pixel(
    blurred: Rgba8,
    params: &ColorizationParams,
    x: i32,
    y: i32,
    dark_mode: bool,
) -> Rgba8 {
    let br = blurred.r as f32 / 255.0;
    let bg = blurred.g as f32 / 255.0;
    let bb = blurred.b as f32 / 255.0;

    // Luminosity blend clamps extreme backdrop contrast so foreground text stays readable.
    let target_lum = if dark_mode { 0.14 } else { 0.92 };
    let lum_weight = if dark_mode { 0.38 } else { 0.44 };
    let nr = br * (1.0 - lum_weight) + target_lum * lum_weight;
    let ng = bg * (1.0 - lum_weight) + target_lum * lum_weight;
    let nb = bb * (1.0 - lum_weight) + target_lum * lum_weight;

    let tint = Rgba8::from_argb(params.colorization_color);
    let tr = tint.r as f32 / 255.0;
    let tg = tint.g as f32 / 255.0;
    let tb = tint.b as f32 / 255.0;

    let tint_w = params.color_balance.clamp(0.0, 1.0);
    let blur_w = 1.0 - tint_w;
    let grain = acrylic_noise_grain(x, y) * 0.022;

    let r = (nr * blur_w + tr * tint_w + grain).clamp(0.0, 1.0);
    let g = (ng * blur_w + tg * tint_w + grain).clamp(0.0, 1.0);
    let b = (nb * blur_w + tb * tint_w + grain).clamp(0.0, 1.0);

    Rgba8::new(
        (r * 255.0 + 0.5) as u8,
        (g * 255.0 + 0.5) as u8,
        (b * 255.0 + 0.5) as u8,
        255,
    )
}

/// Apply Windows 11 Mica wallpaper-sampled backdrop tinting.
///
/// Active windows blend a heavily blurred desktop wallpaper sample with the theme base;
/// inactive windows fall back to the solid theme base surface (`#f3f3f3` light / `#202020` dark).
#[inline]
pub fn apply_win11_mica_pixel(
    blurred_wallpaper: Rgba8,
    params: &ColorizationParams,
    active: bool,
    dark_mode: bool,
) -> Rgba8 {
    let base = Rgba8::from_argb(params.colorization_color);
    if !active {
        return Rgba8::new(base.r, base.g, base.b, 255);
    }

    let wr = blurred_wallpaper.r as f32 / 255.0;
    let wg = blurred_wallpaper.g as f32 / 255.0;
    let wb = blurred_wallpaper.b as f32 / 255.0;

    // Gentle saturation boost on wallpaper tint before mixing into Mica base.
    let lum = 0.2126 * wr + 0.7152 * wg + 0.0722 * wb;
    let sat = if dark_mode { 1.18 } else { 1.25 };
    let sr = (lum + (wr - lum) * sat).clamp(0.0, 1.0);
    let sg = (lum + (wg - lum) * sat).clamp(0.0, 1.0);
    let sb = (lum + (wb - lum) * sat).clamp(0.0, 1.0);

    let base_w = params.color_balance.clamp(0.0, 1.0);
    let wp_w = 1.0 - base_w;

    let br = base.r as f32 / 255.0;
    let bg = base.g as f32 / 255.0;
    let bb = base.b as f32 / 255.0;

    let r = (br * base_w + sr * wp_w).clamp(0.0, 1.0);
    let g = (bg * base_w + sg * wp_w).clamp(0.0, 1.0);
    let b = (bb * base_w + sb * wp_w).clamp(0.0, 1.0);

    Rgba8::new(
        (r * 255.0 + 0.5) as u8,
        (g * 255.0 + 0.5) as u8,
        (b * 255.0 + 0.5) as u8,
        255,
    )
}
