//! Software rasterizer for Direct3D 9/11/12, Direct2D 1.1, and OpenGL32.
//!
//! Designed to be `#![no_std]`-compatible using `core` and `alloc` only, with no
//! external crate dependencies. Provides:
//! - [`RenderTarget`]: RGBA32 color framebuffer, f32 Z-buffer, scissor rect, and viewport.
//! - [`Vec2`], [`Vec3`], [`Vec4`], [`Mat4`]: 3D linear algebra primitives.
//! - [`raster3d`]: Perspective-correct 3D triangle rasterizer with depth testing,
//!   backface culling, Gouraud/Phong lighting, bilinear texturing, and alpha blending.
//! - [`d2d_raster`]: Direct2D 1.1 anti-aliased 2D rasterizer (SDF rounded rectangles,
//!   gradients, drop shadows, cubic Bezier paths, clip layers, Mica/Acrylic blur-tint).
//! - [`api_bridge`]: Unified `DirectXDevice` and `OpenGlContext` state machines.

extern crate alloc;

use alloc::vec;
use alloc::vec::Vec;

pub mod api_bridge;
pub mod d2d_raster;
pub mod raster3d;

// ---------------------------------------------------------------------------
// no_std math helpers
// ---------------------------------------------------------------------------

pub const PI: f32 = core::f32::consts::PI;
pub const TAU: f32 = core::f32::consts::TAU;

#[inline]
pub fn clamp_f32(v: f32, lo: f32, hi: f32) -> f32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline]
pub fn clamp01(v: f32) -> f32 {
    clamp_f32(v, 0.0, 1.0)
}

#[inline]
pub fn lerp_f32(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline]
pub fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    if edge1 <= edge0 {
        return if x < edge0 { 0.0 } else { 1.0 };
    }
    let t = clamp01((x - edge0) / (edge1 - edge0));
    t * t * (3.0 - 2.0 * t)
}

#[inline]
pub fn floor_f32(x: f32) -> f32 {
    let i = x as i64;
    let f = i as f32;
    if x < f { f - 1.0 } else { f }
}

#[inline]
pub fn ceil_f32(x: f32) -> f32 {
    let i = x as i64;
    let f = i as f32;
    if x > f { f + 1.0 } else { f }
}

#[inline]
pub fn round_f32(x: f32) -> f32 {
    if x >= 0.0 {
        floor_f32(x + 0.5)
    } else {
        ceil_f32(x - 0.5)
    }
}

#[inline]
pub fn fract_f32(x: f32) -> f32 {
    x - floor_f32(x)
}

#[inline]
pub fn sqrt_f32(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    // Initial approximation via IEEE-754 exponent halving, refined by 4 Newton steps.
    let bits = x.to_bits();
    let approx_bits = (bits >> 1) + (0x3f80_0000 >> 1);
    let mut y = f32::from_bits(approx_bits);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y
}

/// Range-reduced sine in radians using a 7th-order minimax/Taylor polynomial.
#[inline]
pub fn sin_f32(mut x: f32) -> f32 {
    // Reduce to [-PI, PI]
    x -= floor_f32((x + PI) / TAU) * TAU;
    // Fold into [-PI/2, PI/2]
    let half_pi = PI * 0.5;
    if x > half_pi {
        x = PI - x;
    } else if x < -half_pi {
        x = -PI - x;
    }
    let x2 = x * x;
    x * (1.0 - x2 * (1.0 / 6.0 - x2 * (1.0 / 120.0 - x2 * (1.0 / 5040.0))))
}

#[inline]
pub fn cos_f32(x: f32) -> f32 {
    sin_f32(x + PI * 0.5)
}

#[inline]
pub fn tan_f32(x: f32) -> f32 {
    let c = cos_f32(x);
    if c.abs() < 1e-7 {
        if c < 0.0 { -1e7 } else { 1e7 }
    } else {
        sin_f32(x) / c
    }
}

/// Computes `base.powf(exp)` for `base >= 0.0` in `no_std`.
#[inline]
pub fn pow_f32(base: f32, exp: f32) -> f32 {
    if exp == 0.0 {
        return 1.0;
    }
    if base <= 0.0 {
        return 0.0;
    }
    // Fast path for small non-negative integer exponents (common in Phong specular).
    let int_exp = exp as i32;
    if (int_exp as f32 - exp).abs() < 1e-6 && int_exp >= 0 && int_exp <= 256 {
        let mut result = 1.0f32;
        let mut b = base;
        let mut e = int_exp as u32;
        while e > 0 {
            if (e & 1) != 0 {
                result *= b;
            }
            b *= b;
            e >>= 1;
        }
        return result;
    }
    exp_f32(exp * ln_f32(base))
}

/// Natural logarithm for `x > 0.0` using IEEE-754 mantissa/exponent decomposition.
#[inline]
pub fn ln_f32(x: f32) -> f32 {
    if x <= 0.0 {
        return -88.0;
    }
    let bits = x.to_bits();
    let exp = ((bits >> 23) & 0xff) as i32 - 127;
    let mant_bits = (bits & 0x007f_ffff) | 0x3f80_0000;
    let m = f32::from_bits(mant_bits);
    // Series: ln(m) = 2 * (y + y^3/3 + y^5/5 + y^7/7) where y = (m - 1) / (m + 1)
    let y = (m - 1.0) / (m + 1.0);
    let y2 = y * y;
    let ln_m = 2.0 * y * (1.0 + y2 * (1.0 / 3.0 + y2 * (1.0 / 5.0 + y2 * (1.0 / 7.0))));
    ln_m + (exp as f32) * core::f32::consts::LN_2
}

/// Exponential function `e^x` in `no_std`.
#[inline]
pub fn exp_f32(x: f32) -> f32 {
    let x = clamp_f32(x, -87.0, 88.0);
    let k = round_f32(x * core::f32::consts::LOG2_E);
    let r = x - k * core::f32::consts::LN_2;
    let poly = 1.0 + r * (1.0 + r * (0.5 + r * (1.0 / 6.0 + r * (1.0 / 24.0 + r * (1.0 / 120.0)))));
    let exp_bits = (((k as i32) + 127).clamp(1, 254) as u32) << 23;
    poly * f32::from_bits(exp_bits)
}

#[inline]
pub fn f32_to_u8(v: f32) -> u8 {
    round_f32(clamp01(v) * 255.0) as u8
}

#[inline]
pub fn u8_to_f32(v: u8) -> f32 {
    (v as f32) * (1.0 / 255.0)
}

#[inline]
pub fn pack_rgba(rgba: [u8; 4]) -> u32 {
    u32::from_le_bytes(rgba)
}

#[inline]
pub fn unpack_rgba(pixel: u32) -> [u8; 4] {
    pixel.to_le_bytes()
}

#[inline]
pub fn vec4_to_rgba(c: Vec4) -> [u8; 4] {
    [f32_to_u8(c.x), f32_to_u8(c.y), f32_to_u8(c.z), f32_to_u8(c.w)]
}

#[inline]
pub fn rgba_to_vec4(c: [u8; 4]) -> Vec4 {
    Vec4::new(u8_to_f32(c[0]), u8_to_f32(c[1]), u8_to_f32(c[2]), u8_to_f32(c[3]))
}

// ---------------------------------------------------------------------------
// Linear algebra: Vec2, Vec3, Vec4, Mat4
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Vec2 {
    pub x: f32,
    pub y: f32,
}

impl Vec2 {
    #[inline]
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }

    #[inline]
    pub fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y)
    }

    #[inline]
    pub fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y)
    }

    #[inline]
    pub fn scale(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s)
    }

    #[inline]
    pub fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y
    }

    #[inline]
    pub fn length_sq(self) -> f32 {
        self.dot(self)
    }

    #[inline]
    pub fn length(self) -> f32 {
        sqrt_f32(self.length_sq())
    }

    #[inline]
    pub fn lerp(self, o: Self, t: f32) -> Self {
        Self::new(lerp_f32(self.x, o.x, t), lerp_f32(self.y, o.y, t))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Vec3 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, z: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0, z: 1.0 };

    #[inline]
    pub const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }

    #[inline]
    pub fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }

    #[inline]
    pub fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }

    #[inline]
    pub fn scale(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }

    #[inline]
    pub fn mul_comp(self, o: Self) -> Self {
        Self::new(self.x * o.x, self.y * o.y, self.z * o.z)
    }

    #[inline]
    pub fn neg(self) -> Self {
        Self::new(-self.x, -self.y, -self.z)
    }

    #[inline]
    pub fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }

    #[inline]
    pub fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }

    #[inline]
    pub fn length_sq(self) -> f32 {
        self.dot(self)
    }

    #[inline]
    pub fn length(self) -> f32 {
        sqrt_f32(self.length_sq())
    }

    #[inline]
    pub fn normalize(self) -> Self {
        let len = self.length();
        if len > 1e-7 {
            self.scale(1.0 / len)
        } else {
            Self::new(0.0, 0.0, 1.0)
        }
    }

    #[inline]
    pub fn reflect(self, normal: Self) -> Self {
        self.sub(normal.scale(2.0 * self.dot(normal)))
    }

    #[inline]
    pub fn lerp(self, o: Self, t: f32) -> Self {
        Self::new(
            lerp_f32(self.x, o.x, t),
            lerp_f32(self.y, o.y, t),
            lerp_f32(self.z, o.z, t),
        )
    }

    #[inline]
    pub fn extend(self, w: f32) -> Vec4 {
        Vec4::new(self.x, self.y, self.z, w)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Vec4 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub w: f32,
}

impl Vec4 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, z: 0.0, w: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0, z: 1.0, w: 1.0 };

    #[inline]
    pub const fn new(x: f32, y: f32, z: f32, w: f32) -> Self {
        Self { x, y, z, w }
    }

    #[inline]
    pub fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z, self.w + o.w)
    }

    #[inline]
    pub fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z, self.w - o.w)
    }

    #[inline]
    pub fn scale(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s, self.w * s)
    }

    #[inline]
    pub fn mul_comp(self, o: Self) -> Self {
        Self::new(self.x * o.x, self.y * o.y, self.z * o.z, self.w * o.w)
    }

    #[inline]
    pub fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y + self.z * o.z + self.w * o.w
    }

    #[inline]
    pub fn xyz(self) -> Vec3 {
        Vec3::new(self.x, self.y, self.z)
    }

    #[inline]
    pub fn lerp(self, o: Self, t: f32) -> Self {
        Self::new(
            lerp_f32(self.x, o.x, t),
            lerp_f32(self.y, o.y, t),
            lerp_f32(self.z, o.z, t),
            lerp_f32(self.w, o.w, t),
        )
    }
}

/// Column-major 4x4 matrix (`cols[col][row]`), matching OpenGL and DirectXMath column-vector convention.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat4 {
    pub cols: [[f32; 4]; 4],
}

impl Default for Mat4 {
    fn default() -> Self {
        Self::identity()
    }
}

impl Mat4 {
    #[inline]
    pub const fn identity() -> Self {
        Self {
            cols: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    #[inline]
    pub const fn from_cols(cols: [[f32; 4]; 4]) -> Self {
        Self { cols }
    }

    #[inline]
    pub fn from_col_major_array(m: &[f32; 16]) -> Self {
        Self {
            cols: [
                [m[0], m[1], m[2], m[3]],
                [m[4], m[5], m[6], m[7]],
                [m[8], m[9], m[10], m[11]],
                [m[12], m[13], m[14], m[15]],
            ],
        }
    }

    #[inline]
    pub fn translation(x: f32, y: f32, z: f32) -> Self {
        let mut m = Self::identity();
        m.cols[3][0] = x;
        m.cols[3][1] = y;
        m.cols[3][2] = z;
        m
    }

    #[inline]
    pub fn scale(x: f32, y: f32, z: f32) -> Self {
        Self {
            cols: [
                [x, 0.0, 0.0, 0.0],
                [0.0, y, 0.0, 0.0],
                [0.0, 0.0, z, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    #[inline]
    pub fn rotation_x(rad: f32) -> Self {
        let (s, c) = (sin_f32(rad), cos_f32(rad));
        Self {
            cols: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, c, s, 0.0],
                [0.0, -s, c, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    #[inline]
    pub fn rotation_y(rad: f32) -> Self {
        let (s, c) = (sin_f32(rad), cos_f32(rad));
        Self {
            cols: [
                [c, 0.0, -s, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [s, 0.0, c, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    #[inline]
    pub fn rotation_z(rad: f32) -> Self {
        let (s, c) = (sin_f32(rad), cos_f32(rad));
        Self {
            cols: [
                [c, s, 0.0, 0.0],
                [-s, c, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    #[inline]
    pub fn rotation_axis(axis: Vec3, rad: f32) -> Self {
        let a = axis.normalize();
        let (s, c) = (sin_f32(rad), cos_f32(rad));
        let t = 1.0 - c;
        Self {
            cols: [
                [t * a.x * a.x + c, t * a.x * a.y + s * a.z, t * a.x * a.z - s * a.y, 0.0],
                [t * a.x * a.y - s * a.z, t * a.y * a.y + c, t * a.y * a.z + s * a.x, 0.0],
                [t * a.x * a.z + s * a.y, t * a.y * a.z - s * a.x, t * a.z * a.z + c, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// Right-handed OpenGL-style perspective projection mapping Z to [-1, 1].
    pub fn perspective_rh(fov_y_rad: f32, aspect: f32, near: f32, far: f32) -> Self {
        let f = 1.0 / tan_f32(fov_y_rad * 0.5);
        let nf = 1.0 / (near - far);
        Self {
            cols: [
                [f / aspect.max(1e-6), 0.0, 0.0, 0.0],
                [0.0, f, 0.0, 0.0],
                [0.0, 0.0, (far + near) * nf, -1.0],
                [0.0, 0.0, 2.0 * far * near * nf, 0.0],
            ],
        }
    }

    /// Left-handed Direct3D-style perspective projection mapping Z to [0, 1] (normalized to [-1, 1] in NDC).
    pub fn perspective_lh(fov_y_rad: f32, aspect: f32, near: f32, far: f32) -> Self {
        let f = 1.0 / tan_f32(fov_y_rad * 0.5);
        let fn_diff = (far - near).max(1e-6);
        Self {
            cols: [
                [f / aspect.max(1e-6), 0.0, 0.0, 0.0],
                [0.0, f, 0.0, 0.0],
                [0.0, 0.0, (far + near) / fn_diff, 1.0],
                [0.0, 0.0, -(2.0 * far * near) / fn_diff, 0.0],
            ],
        }
    }

    /// Right-handed OpenGL `glOrtho` projection.
    pub fn ortho_rh(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> Self {
        let rl = (right - left).max(1e-6);
        let tb = (top - bottom).max(1e-6);
        let fn_diff = far - near;
        let inv_fn = if fn_diff.abs() < 1e-6 { 1.0 } else { 1.0 / fn_diff };
        Self {
            cols: [
                [2.0 / rl, 0.0, 0.0, 0.0],
                [0.0, 2.0 / tb, 0.0, 0.0],
                [0.0, 0.0, -2.0 * inv_fn, 0.0],
                [
                    -(right + left) / rl,
                    -(top + bottom) / tb,
                    -(far + near) * inv_fn,
                    1.0,
                ],
            ],
        }
    }

    /// Right-handed OpenGL `glFrustum` projection.
    pub fn frustum(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> Self {
        let rl = (right - left).max(1e-6);
        let tb = (top - bottom).max(1e-6);
        let fn_diff = (far - near).max(1e-6);
        Self {
            cols: [
                [2.0 * near / rl, 0.0, 0.0, 0.0],
                [0.0, 2.0 * near / tb, 0.0, 0.0],
                [
                    (right + left) / rl,
                    (top + bottom) / tb,
                    -(far + near) / fn_diff,
                    -1.0,
                ],
                [0.0, 0.0, -(2.0 * far * near) / fn_diff, 0.0],
            ],
        }
    }

    /// Right-handed look-at view matrix.
    pub fn look_at_rh(eye: Vec3, target: Vec3, up: Vec3) -> Self {
        let f = target.sub(eye).normalize();
        let s = f.cross(up).normalize();
        let u = s.cross(f);
        Self {
            cols: [
                [s.x, u.x, -f.x, 0.0],
                [s.y, u.y, -f.y, 0.0],
                [s.z, u.z, -f.z, 0.0],
                [-s.dot(eye), -u.dot(eye), f.dot(eye), 1.0],
            ],
        }
    }

    /// Left-handed look-at view matrix.
    pub fn look_at_lh(eye: Vec3, target: Vec3, up: Vec3) -> Self {
        let f = target.sub(eye).normalize();
        let s = up.cross(f).normalize();
        let u = f.cross(s);
        Self {
            cols: [
                [s.x, u.x, f.x, 0.0],
                [s.y, u.y, f.y, 0.0],
                [s.z, u.z, f.z, 0.0],
                [-s.dot(eye), -u.dot(eye), -f.dot(eye), 1.0],
            ],
        }
    }

    #[inline]
    pub fn mul(&self, rhs: &Self) -> Self {
        let mut out = [[0.0f32; 4]; 4];
        for c in 0..4 {
            for r in 0..4 {
                out[c][r] = self.cols[0][r] * rhs.cols[c][0]
                    + self.cols[1][r] * rhs.cols[c][1]
                    + self.cols[2][r] * rhs.cols[c][2]
                    + self.cols[3][r] * rhs.cols[c][3];
            }
        }
        Self { cols: out }
    }

    #[inline]
    pub fn transform_vec4(&self, v: Vec4) -> Vec4 {
        Vec4::new(
            self.cols[0][0] * v.x + self.cols[1][0] * v.y + self.cols[2][0] * v.z + self.cols[3][0] * v.w,
            self.cols[0][1] * v.x + self.cols[1][1] * v.y + self.cols[2][1] * v.z + self.cols[3][1] * v.w,
            self.cols[0][2] * v.x + self.cols[1][2] * v.y + self.cols[2][2] * v.z + self.cols[3][2] * v.w,
            self.cols[0][3] * v.x + self.cols[1][3] * v.y + self.cols[2][3] * v.z + self.cols[3][3] * v.w,
        )
    }

    #[inline]
    pub fn transform_point(&self, p: Vec3) -> Vec3 {
        let v = self.transform_vec4(p.extend(1.0));
        if v.w.abs() > 1e-7 {
            v.xyz().scale(1.0 / v.w)
        } else {
            v.xyz()
        }
    }

    #[inline]
    pub fn transform_normal(&self, n: Vec3) -> Vec3 {
        Vec3::new(
            self.cols[0][0] * n.x + self.cols[1][0] * n.y + self.cols[2][0] * n.z,
            self.cols[0][1] * n.x + self.cols[1][1] * n.y + self.cols[2][1] * n.z,
            self.cols[0][2] * n.x + self.cols[1][2] * n.y + self.cols[2][2] * n.z,
        )
    }
}

// ---------------------------------------------------------------------------
// ScissorRect, Viewport, RenderTarget
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScissorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl ScissorRect {
    #[inline]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    #[inline]
    pub fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x
            && py >= self.y
            && px < self.x.saturating_add(self.width as i32)
            && py < self.y.saturating_add(self.height as i32)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Viewport {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub min_depth: f32,
    pub max_depth: f32,
}

impl Viewport {
    #[inline]
    pub const fn full(width: u32, height: u32) -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            width: width as f32,
            height: height as f32,
            min_depth: 0.0,
            max_depth: 1.0,
        }
    }
}

/// RGBA32 color framebuffer + f32 Z-buffer + scissor rect + viewport.
#[derive(Debug, Clone)]
pub struct RenderTarget {
    pub width: u32,
    pub height: u32,
    /// Packed RGBA32 pixels (`u32::from_le_bytes([r, g, b, a])`).
    pub color: Vec<u32>,
    /// Per-pixel f32 depth values (default 1.0 = far plane).
    pub depth: Vec<f32>,
    pub scissor: Option<ScissorRect>,
    pub viewport: Viewport,
}

impl RenderTarget {
    pub fn new(width: u32, height: u32) -> Self {
        let len = (width as usize).saturating_mul(height as usize);
        Self {
            width,
            height,
            color: vec![0u32; len],
            depth: vec![1.0f32; len],
            scissor: None,
            viewport: Viewport::full(width, height),
        }
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        self.width = width;
        self.height = height;
        let len = (width as usize).saturating_mul(height as usize);
        self.color.resize(len, 0);
        self.depth.resize(len, 1.0);
        self.viewport = Viewport::full(width, height);
    }

    #[inline]
    pub fn set_scissor(&mut self, rect: Option<ScissorRect>) {
        self.scissor = rect;
    }

    #[inline]
    pub fn set_viewport(&mut self, viewport: Viewport) {
        self.viewport = viewport;
    }

    #[inline]
    pub fn clip_bounds(&self) -> (i32, i32, i32, i32) {
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (0i32, 0i32, self.width as i32, self.height as i32);
        if let Some(sc) = self.scissor {
            min_x = min_x.max(sc.x);
            min_y = min_y.max(sc.y);
            max_x = max_x.min(sc.x.saturating_add(sc.width as i32));
            max_y = max_y.min(sc.y.saturating_add(sc.height as i32));
        }
        (min_x, min_y, max_x, max_y)
    }

    #[inline]
    pub fn in_bounds(&self, x: i32, y: i32) -> bool {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return false;
        }
        if let Some(sc) = self.scissor {
            sc.contains(x, y)
        } else {
            true
        }
    }

    pub fn clear_color(&mut self, rgba: [u8; 4]) {
        let packed = pack_rgba(rgba);
        if let Some(sc) = self.scissor {
            let (min_x, min_y, max_x, max_y) = self.clip_bounds();
            let _ = sc;
            for y in min_y..max_y {
                let row = (y as usize) * (self.width as usize);
                for x in min_x..max_x {
                    self.color[row + (x as usize)] = packed;
                }
            }
        } else {
            self.color.fill(packed);
        }
    }

    pub fn clear_depth(&mut self, depth_val: f32) {
        if self.scissor.is_some() {
            let (min_x, min_y, max_x, max_y) = self.clip_bounds();
            for y in min_y..max_y {
                let row = (y as usize) * (self.width as usize);
                for x in min_x..max_x {
                    self.depth[row + (x as usize)] = depth_val;
                }
            }
        } else {
            self.depth.fill(depth_val);
        }
    }

    pub fn clear(&mut self, rgba: [u8; 4], depth_val: f32) {
        self.clear_color(rgba);
        self.clear_depth(depth_val);
    }

    #[inline]
    pub fn get_pixel(&self, x: u32, y: u32) -> [u8; 4] {
        if x >= self.width || y >= self.height {
            return [0, 0, 0, 0];
        }
        unpack_rgba(self.color[(y as usize) * (self.width as usize) + (x as usize)])
    }

    #[inline]
    pub fn set_pixel(&mut self, x: u32, y: u32, rgba: [u8; 4]) {
        if !self.in_bounds(x as i32, y as i32) {
            return;
        }
        self.color[(y as usize) * (self.width as usize) + (x as usize)] = pack_rgba(rgba);
    }

    #[inline]
    pub fn get_depth(&self, x: u32, y: u32) -> f32 {
        if x >= self.width || y >= self.height {
            return 1.0;
        }
        self.depth[(y as usize) * (self.width as usize) + (x as usize)]
    }

    #[inline]
    pub fn set_depth(&mut self, x: u32, y: u32, z: f32) {
        if !self.in_bounds(x as i32, y as i32) {
            return;
        }
        self.depth[(y as usize) * (self.width as usize) + (x as usize)] = z;
    }

    /// Standard SrcAlpha / InvSrcAlpha over-operator pixel blend.
    #[inline]
    pub fn blend_pixel_over(&mut self, x: u32, y: u32, src: Vec4) {
        if !self.in_bounds(x as i32, y as i32) {
            return;
        }
        let a = clamp01(src.w);
        if a <= 0.0 {
            return;
        }
        let idx = (y as usize) * (self.width as usize) + (x as usize);
        if a >= 1.0 {
            self.color[idx] = pack_rgba(vec4_to_rgba(Vec4::new(src.x, src.y, src.z, 1.0)));
            return;
        }
        let dst = rgba_to_vec4(unpack_rgba(self.color[idx]));
        let inv_a = 1.0 - a;
        let out_r = src.x * a + dst.x * inv_a;
        let out_g = src.y * a + dst.y * inv_a;
        let out_b = src.z * a + dst.z * inv_a;
        let out_a = a + dst.w * inv_a;
        self.color[idx] = pack_rgba(vec4_to_rgba(Vec4::new(out_r, out_g, out_b, out_a)));
    }

    /// Copies the RGBA32 framebuffer into a byte slice (`width * height * 4` bytes).
    pub fn present_to_rgba_bytes(&self, dst: &mut [u8]) -> usize {
        let count = self.color.len().min(dst.len() / 4);
        for (i, &px) in self.color.iter().take(count).enumerate() {
            let bytes = px.to_le_bytes();
            let o = i * 4;
            dst[o] = bytes[0];
            dst[o + 1] = bytes[1];
            dst[o + 2] = bytes[2];
            dst[o + 3] = bytes[3];
        }
        count * 4
    }

    /// Returns a newly allocated RGBA8 byte buffer of the framebuffer.
    pub fn to_rgba_bytes(&self) -> Vec<u8> {
        let mut out = vec![0u8; self.color.len() * 4];
        self.present_to_rgba_bytes(&mut out);
        out
    }

    /// Blits `src` onto `self` at `(dst_x, dst_y)` with alpha blending when `alpha_blend` is true.
    pub fn blit_from(&mut self, src: &RenderTarget, dst_x: i32, dst_y: i32, alpha_blend: bool) {
        let (min_x, min_y, max_x, max_y) = self.clip_bounds();
        for sy in 0..src.height as i32 {
            let dy = dst_y + sy;
            if dy < min_y || dy >= max_y {
                continue;
            }
            for sx in 0..src.width as i32 {
                let dx = dst_x + sx;
                if dx < min_x || dx >= max_x {
                    continue;
                }
                let spx = src.get_pixel(sx as u32, sy as u32);
                if alpha_blend {
                    self.blend_pixel_over(dx as u32, dy as u32, rgba_to_vec4(spx));
                } else {
                    self.set_pixel(dx as u32, dy as u32, spx);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use api_bridge::*;
    use d2d_raster::*;
    use raster3d::*;

    #[test]
    fn test_3d_textured_lit_depth_occlusion() {
        let mut rt = RenderTarget::new(64, 64);
        rt.clear([0, 0, 0, 255], 1.0);

        // Checkerboard texture (bright cyan / bright yellow)
        let tex = Texture2D::checkerboard(16, 16, 4, [60, 220, 255, 255], [255, 240, 80, 255]);

        let mut state = PipelineState::default();
        state.model = Mat4::identity();
        state.view = Mat4::look_at_rh(
            Vec3::new(0.0, 0.0, 3.0),
            Vec3::new(0.0, 0.0, 0.0),
            Vec3::new(0.0, 1.0, 0.0),
        );
        state.projection = Mat4::perspective_rh(PI / 3.0, 1.0, 0.1, 100.0);
        state.camera_pos = Vec3::new(0.0, 0.0, 3.0);
        state.depth_test = true;
        state.depth_write = true;
        state.depth_func = DepthFunc::Less;
        state.cull_mode = CullMode::None;
        state.use_texture = true;
        state.use_lighting = true;
        state.light = DirectionalLight {
            direction: Vec3::new(0.0, 0.0, -1.0),
            color: Vec3::new(1.0, 1.0, 1.0),
            ambient: Vec3::new(0.25, 0.25, 0.25),
            specular_color: Vec3::new(0.3, 0.3, 0.3),
            shininess: 16.0,
            enabled: true,
        };

        // Far triangle at z = -1.0 (pure green vertex color, untextured first)
        state.use_texture = false;
        let far_tri = [
            Vertex::new(Vec3::new(-1.5, -1.5, -1.0), Vec3::new(0.0, 0.0, 1.0), Vec4::new(0.0, 1.0, 0.0, 1.0), Vec2::new(0.0, 0.0)),
            Vertex::new(Vec3::new(1.5, -1.5, -1.0), Vec3::new(0.0, 0.0, 1.0), Vec4::new(0.0, 1.0, 0.0, 1.0), Vec2::new(1.0, 0.0)),
            Vertex::new(Vec3::new(0.0, 1.5, -1.0), Vec3::new(0.0, 0.0, 1.0), Vec4::new(0.0, 1.0, 0.0, 1.0), Vec2::new(0.5, 1.0)),
        ];
        draw_triangle(&mut rt, &state, None, &far_tri);
        let far_center_px = rt.get_pixel(32, 32);
        let far_center_z = rt.get_depth(32, 32);
        assert!(far_center_px[1] > 180, "far green triangle should be visible: {:?}", far_center_px);
        assert!(far_center_z < 1.0, "far depth should be written");

        // Closer textured & lit triangle at z = +0.5 (reddish tint modulated by checkerboard texture)
        state.use_texture = true;
        let near_tri = [
            Vertex::new(Vec3::new(-0.8, -0.8, 0.5), Vec3::new(0.0, 0.0, 1.0), Vec4::new(1.0, 0.2, 0.2, 1.0), Vec2::new(0.0, 0.0)),
            Vertex::new(Vec3::new(0.8, -0.8, 0.5), Vec3::new(0.0, 0.0, 1.0), Vec4::new(1.0, 0.2, 0.2, 1.0), Vec2::new(1.0, 0.0)),
            Vertex::new(Vec3::new(0.0, 0.8, 0.5), Vec3::new(0.0, 0.0, 1.0), Vec4::new(1.0, 0.2, 0.2, 1.0), Vec2::new(0.5, 1.0)),
        ];
        draw_triangle(&mut rt, &state, Some(&tex), &near_tri);
        let near_center_px = rt.get_pixel(32, 32);
        let near_center_z = rt.get_depth(32, 32);
        assert!(near_center_z < far_center_z, "closer triangle must write smaller depth");
        assert!(near_center_px[0] > near_center_px[1], "closer red-tinted triangle must occlude far green: {:?}", near_center_px);

        // Draw an even farther blue triangle at z = -2.0; it must be occluded at center (32, 32)
        state.use_texture = false;
        let farthest_tri = [
            Vertex::new(Vec3::new(-2.0, -2.0, -2.0), Vec3::new(0.0, 0.0, 1.0), Vec4::new(0.0, 0.0, 1.0, 1.0), Vec2::new(0.0, 0.0)),
            Vertex::new(Vec3::new(2.0, -2.0, -2.0), Vec3::new(0.0, 0.0, 1.0), Vec4::new(0.0, 0.0, 1.0, 1.0), Vec2::new(1.0, 0.0)),
            Vertex::new(Vec3::new(0.0, 2.0, -2.0), Vec3::new(0.0, 0.0, 1.0), Vec4::new(0.0, 0.0, 1.0, 1.0), Vec2::new(0.5, 1.0)),
        ];
        draw_triangle(&mut rt, &state, None, &farthest_tri);
        assert_eq!(
            rt.get_pixel(32, 32),
            near_center_px,
            "farthest triangle must be occluded by closer triangle"
        );
    }

    #[test]
    fn test_alpha_blended_quad_exact_rgba() {
        let mut dev = DirectXDevice::new(32, 32);
        // Clear background to opaque blue: (0, 0, 200, 255)
        dev.backbuffer_mut().clear([0, 0, 200, 255], 1.0);

        let mut state = PipelineState::default();
        state.depth_test = false;
        state.depth_write = false;
        state.cull_mode = CullMode::None;
        state.use_lighting = false;
        state.use_texture = false;
        state.blend_mode = BlendMode::Alpha;
        dev.set_pipeline_state(state);

        // Fullscreen NDC quad with red (200/255, 0, 0) at 50% alpha (0.5)
        let r_f = 200.0 / 255.0;
        let col = Vec4::new(r_f, 0.0, 0.0, 0.5);
        let verts = vec![
            Vertex::new(Vec3::new(-1.0, -1.0, 0.0), Vec3::new(0.0, 0.0, 1.0), col, Vec2::new(0.0, 0.0)),
            Vertex::new(Vec3::new(1.0, -1.0, 0.0), Vec3::new(0.0, 0.0, 1.0), col, Vec2::new(1.0, 0.0)),
            Vertex::new(Vec3::new(1.0, 1.0, 0.0), Vec3::new(0.0, 0.0, 1.0), col, Vec2::new(1.0, 1.0)),
            Vertex::new(Vec3::new(-1.0, 1.0, 0.0), Vec3::new(0.0, 0.0, 1.0), col, Vec2::new(0.0, 1.0)),
        ];
        dev.SetVertexBuffer(0, verts);
        dev.SetIndexBuffer(vec![0, 1, 2, 0, 2, 3]);
        dev.DrawIndexed(6, 0, 0);
        let _front = dev.Present();

        let px = dev.frontbuffer().get_pixel(16, 16);
        // Expected: R = 200 * 0.5 + 0 * 0.5 = 100, G = 0, B = 0 * 0.5 + 200 * 0.5 = 100, A = 255
        assert!((px[0] as i32 - 100).abs() <= 1, "expected R~100, got {:?}", px);
        assert_eq!(px[1], 0, "expected G=0, got {:?}", px);
        assert!((px[2] as i32 - 100).abs() <= 1, "expected B~100, got {:?}", px);
        assert_eq!(px[3], 255, "expected A=255, got {:?}", px);
    }

    #[test]
    fn test_d2d_rounded_rect_linear_gradient_and_effects() {
        let mut rt = RenderTarget::new(128, 128);
        rt.clear([20, 24, 32, 255], 1.0);
        let mut d2d = D2DRenderContext::new();

        // Drop shadow behind rounded rect
        d2d.draw_drop_shadow(&mut rt, 16.0, 16.0, 96.0, 96.0, 16.0, 4.0, 4.0, 8.0, Vec4::new(0.0, 0.0, 0.0, 0.5));

        // Linear gradient from left (red) to right (blue)
        let grad = Brush::LinearGradient {
            start: Vec2::new(16.0, 64.0),
            end: Vec2::new(112.0, 64.0),
            stops: vec![
                GradientStop { offset: 0.0, color: Vec4::new(1.0, 0.2, 0.1, 1.0) },
                GradientStop { offset: 1.0, color: Vec4::new(0.1, 0.4, 1.0, 1.0) },
            ],
        };
        d2d.fill_rounded_rect(&mut rt, 16.0, 16.0, 96.0, 96.0, 16.0, 16.0, &grad);

        let left_px = rt.get_pixel(24, 64);
        let mid_px = rt.get_pixel(64, 64);
        let right_px = rt.get_pixel(104, 64);
        // Outside the rounded corner (16, 16) should remain near background, not full red
        let corner_px = rt.get_pixel(16, 16);

        assert!(left_px[0] > 200 && left_px[2] < 80, "left side should be reddish: {:?}", left_px);
        assert!(right_px[2] > 200 && right_px[0] < 80, "right side should be bluish: {:?}", right_px);
        assert!(mid_px[0] > 100 && mid_px[2] > 100, "middle should blend red and blue: {:?}", mid_px);
        assert!(corner_px[0] < 60, "rounded corner outside arc should not be filled: {:?}", corner_px);

        // Verify clip layer blocks drawing outside clip rect
        let before_clip_outside = rt.get_pixel(24, 64);
        d2d.push_clip_rect(80.0, 80.0, 32.0, 32.0);
        d2d.fill_rect(&mut rt, 0.0, 0.0, 128.0, 128.0, &Brush::Solid(Vec4::new(0.0, 1.0, 0.0, 1.0)));
        d2d.pop_clip();
        assert_eq!(rt.get_pixel(24, 64), before_clip_outside, "pixel outside clip layer must not change");
        assert_eq!(rt.get_pixel(96, 96), [0, 255, 0, 255], "pixel inside clip layer must be green");

        // Verify cubic Bezier stroking and filling
        let mut path = Path2D::new();
        path.move_to(20.0, 100.0);
        path.cubic_to(48.0, 20.0, 80.0, 110.0, 108.0, 28.0);
        d2d.stroke_path(&mut rt, &path, 3.0, &Brush::Solid(Vec4::new(1.0, 1.0, 1.0, 1.0)));

        let mut closed = Path2D::new();
        closed.move_to(30.0, 30.0);
        closed.line_to(50.0, 30.0);
        closed.line_to(50.0, 50.0);
        closed.line_to(30.0, 50.0);
        closed.close();
        let radial = Brush::RadialGradient {
            center: Vec2::new(40.0, 40.0),
            radius_x: 12.0,
            radius_y: 12.0,
            stops: vec![
                GradientStop { offset: 0.0, color: Vec4::new(1.0, 1.0, 0.0, 1.0) },
                GradientStop { offset: 1.0, color: Vec4::new(0.0, 0.0, 0.0, 1.0) },
            ],
        };
        d2d.fill_path(&mut rt, &closed, &radial);
        let rad_center = rt.get_pixel(40, 40);
        assert!(rad_center[0] > 220 && rad_center[1] > 220, "radial gradient center should be yellow: {:?}", rad_center);

        // Verify Mica/Acrylic blur-tint compositing runs without panic and alters region
        let before = rt.get_pixel(64, 64);
        d2d.apply_mica_acrylic(
            &mut rt,
            ScissorRect::new(40, 40, 48, 48),
            Vec4::new(0.9, 0.95, 1.0, 1.0),
            0.35,
            3,
            0.2,
        );
        let after = rt.get_pixel(64, 64);
        assert_ne!(before, after, "Mica/Acrylic pass should composite tint/blur");
    }

    #[test]
    fn test_opengl_immediate_mode_triangle() {
        let mut gl = OpenGlContext::new(64, 64);
        gl.glViewport(0, 0, 64, 64);
        gl.glClearColor(0.0, 0.0, 0.0, 1.0);
        gl.glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);

        gl.glMatrixMode(GL_PROJECTION);
        gl.glLoadIdentity();
        gl.glOrtho(-1.0, 1.0, -1.0, 1.0, -1.0, 1.0);

        gl.glMatrixMode(GL_MODELVIEW);
        gl.glLoadIdentity();

        gl.glBegin(GL_TRIANGLES);
        gl.glColor4f(1.0, 0.5, 0.25, 1.0);
        gl.glVertex3f(-0.5, -0.5, 0.0);
        gl.glVertex3f(0.5, -0.5, 0.0);
        gl.glVertex3f(0.0, 0.5, 0.0);
        gl.glEnd();

        let center = gl.framebuffer().get_pixel(32, 32);
        let outside = gl.framebuffer().get_pixel(4, 4);
        assert_eq!(center, [255, 128, 64, 255], "triangle center should match glColor4f");
        assert_eq!(outside, [0, 0, 0, 255], "outside triangle should remain clear color");
    }
}
