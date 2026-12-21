//! Standalone software 3D rasterizer, column-major 4x4 matrix math, and D2D
//! fill/line/blend kernels compiled to `public/vibedos-wasm/vibe-gfx.wasm`
//! (zero host imports).
//!
//! Mirrors the mat4 helpers, `rasterizeTriangleScreen`, `rasterizeLineScreen`,
//! `d2dBlendPixel`, `d2dFillRect`, and `d2dDrawLine` in
//! `src/nt/x86hle/winGraphics.ts` with byte-for-byte parity.

// ---------------------------------------------------------------------------
// OpenGL constants used by the rasterizer
// ---------------------------------------------------------------------------
pub const GL_NEVER: i32 = 0x0200;
pub const GL_LESS: i32 = 0x0201;
pub const GL_EQUAL: i32 = 0x0202;
pub const GL_LEQUAL: i32 = 0x0203;
pub const GL_GREATER: i32 = 0x0204;
pub const GL_NOTEQUAL: i32 = 0x0205;
pub const GL_GEQUAL: i32 = 0x0206;
pub const GL_ALWAYS: i32 = 0x0207;

pub const GL_ZERO: i32 = 0;
pub const GL_ONE: i32 = 1;
pub const GL_SRC_COLOR: i32 = 0x0300;
pub const GL_ONE_MINUS_SRC_COLOR: i32 = 0x0301;
pub const GL_SRC_ALPHA: i32 = 0x0302;
pub const GL_ONE_MINUS_SRC_ALPHA: i32 = 0x0303;
pub const GL_DST_ALPHA: i32 = 0x0304;
pub const GL_ONE_MINUS_DST_ALPHA: i32 = 0x0305;
pub const GL_DST_COLOR: i32 = 0x0306;
pub const GL_ONE_MINUS_DST_COLOR: i32 = 0x0307;

pub const GL_FRONT: i32 = 0x0404;
pub const GL_BACK: i32 = 0x0405;
pub const GL_FRONT_AND_BACK: i32 = 0x0408;

pub const GL_CCW: i32 = 0x0901;

pub const GL_CLAMP: i32 = 0x2900;
pub const GL_CLAMP_TO_EDGE: i32 = 0x812f;

// ---------------------------------------------------------------------------
// Math helpers matching JavaScript semantics
// ---------------------------------------------------------------------------
#[inline]
fn clamp01(v: f64) -> f64 {
    if v < 0.0 {
        0.0
    } else if v > 1.0 {
        1.0
    } else {
        v
    }
}

#[inline]
fn clamp_byte(v: f64) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        // Match JS `(v | 0)` truncation for values in (0, 255)
        v as u8
    }
}

/// JavaScript `Math.round(x)` rounds half toward +Infinity (`Math.floor(x + 0.5)`).
#[inline]
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// JavaScript `a || 1` for numbers: returns 1.0 if `a == 0.0` or `a.is_nan()`.
#[inline]
fn nz_or_one(a: f64) -> f64 {
    if a == 0.0 || a.is_nan() { 1.0 } else { a }
}

// ---------------------------------------------------------------------------
// Column-major 4x4 matrix math (OpenGL convention: m[col * 4 + row])
// ---------------------------------------------------------------------------
pub fn mat4_identity() -> [f32; 16] {
    let mut m = [0.0f32; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = 1.0;
    m[15] = 1.0;
    m
}

pub fn mat4_multiply(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    for col in 0..4 {
        let b0 = b[col * 4] as f64;
        let b1 = b[col * 4 + 1] as f64;
        let b2 = b[col * 4 + 2] as f64;
        let b3 = b[col * 4 + 3] as f64;
        out[col * 4] =
            (a[0] as f64 * b0 + a[4] as f64 * b1 + a[8] as f64 * b2 + a[12] as f64 * b3) as f32;
        out[col * 4 + 1] =
            (a[1] as f64 * b0 + a[5] as f64 * b1 + a[9] as f64 * b2 + a[13] as f64 * b3) as f32;
        out[col * 4 + 2] =
            (a[2] as f64 * b0 + a[6] as f64 * b1 + a[10] as f64 * b2 + a[14] as f64 * b3) as f32;
        out[col * 4 + 3] =
            (a[3] as f64 * b0 + a[7] as f64 * b1 + a[11] as f64 * b2 + a[15] as f64 * b3) as f32;
    }
    out
}

pub fn mat4_transform_vec4(m: &[f32; 16], x: f64, y: f64, z: f64, w: f64) -> [f64; 4] {
    [
        m[0] as f64 * x + m[4] as f64 * y + m[8] as f64 * z + m[12] as f64 * w,
        m[1] as f64 * x + m[5] as f64 * y + m[9] as f64 * z + m[13] as f64 * w,
        m[2] as f64 * x + m[6] as f64 * y + m[10] as f64 * z + m[14] as f64 * w,
        m[3] as f64 * x + m[7] as f64 * y + m[11] as f64 * z + m[15] as f64 * w,
    ]
}

pub fn mat4_ortho(
    left: f64,
    right: f64,
    bottom: f64,
    top: f64,
    z_near: f64,
    z_far: f64,
) -> [f32; 16] {
    let mut m = [0.0f32; 16];
    let rl = nz_or_one(right - left);
    let tb = nz_or_one(top - bottom);
    let fn_ = nz_or_one(z_far - z_near);
    m[0] = (2.0 / rl) as f32;
    m[5] = (2.0 / tb) as f32;
    m[10] = (-2.0 / fn_) as f32;
    m[12] = (-(right + left) / rl) as f32;
    m[13] = (-(top + bottom) / tb) as f32;
    m[14] = (-(z_far + z_near) / fn_) as f32;
    m[15] = 1.0;
    m
}

pub fn mat4_frustum(
    left: f64,
    right: f64,
    bottom: f64,
    top: f64,
    z_near: f64,
    z_far: f64,
) -> [f32; 16] {
    let mut m = [0.0f32; 16];
    let rl = nz_or_one(right - left);
    let tb = nz_or_one(top - bottom);
    let fn_ = nz_or_one(z_far - z_near);
    m[0] = ((2.0 * z_near) / rl) as f32;
    m[5] = ((2.0 * z_near) / tb) as f32;
    m[8] = ((right + left) / rl) as f32;
    m[9] = ((top + bottom) / tb) as f32;
    m[10] = (-(z_far + z_near) / fn_) as f32;
    m[11] = -1.0;
    m[14] = (-(2.0 * z_far * z_near) / fn_) as f32;
    m
}

pub fn mat4_translate(x: f64, y: f64, z: f64) -> [f32; 16] {
    let mut m = mat4_identity();
    m[12] = x as f32;
    m[13] = y as f32;
    m[14] = z as f32;
    m
}

pub fn mat4_scale(x: f64, y: f64, z: f64) -> [f32; 16] {
    let mut m = mat4_identity();
    m[0] = x as f32;
    m[5] = y as f32;
    m[10] = z as f32;
    m
}

/// Match JS `Math.hypot(x, y, z)` scaling behavior for bit-exact parity.
#[inline]
fn js_hypot3(x: f64, y: f64, z: f64) -> f64 {
    let ax = x.abs();
    let ay = y.abs();
    let az = z.abs();
    let max = ax.max(ay).max(az);
    if max == 0.0 {
        return 0.0;
    }
    if max.is_infinite() {
        return f64::INFINITY;
    }
    let rx = ax / max;
    let ry = ay / max;
    let rz = az / max;
    max * (rx * rx + ry * ry + rz * rz).sqrt()
}

pub fn mat4_rotate(angle_deg: f64, x: f64, y: f64, z: f64) -> [f32; 16] {
    let len = js_hypot3(x, y, z);
    if len == 0.0 {
        return mat4_identity();
    }
    let nx = x / len;
    let ny = y / len;
    let nz = z / len;
    let rad = (angle_deg * core::f64::consts::PI) / 180.0;
    let c = rad.cos();
    let s = rad.sin();
    let t = 1.0 - c;
    let mut m = mat4_identity();
    m[0] = (nx * nx * t + c) as f32;
    m[1] = (ny * nx * t + nz * s) as f32;
    m[2] = (nz * nx * t - ny * s) as f32;
    m[4] = (nx * ny * t - nz * s) as f32;
    m[5] = (ny * ny * t + c) as f32;
    m[6] = (nz * ny * t + nx * s) as f32;
    m[8] = (nx * nz * t + ny * s) as f32;
    m[9] = (ny * nz * t - nx * s) as f32;
    m[10] = (nz * nz * t + c) as f32;
    m
}

#[allow(clippy::too_many_arguments)]
pub fn mat4_look_at(
    eye_x: f64,
    eye_y: f64,
    eye_z: f64,
    center_x: f64,
    center_y: f64,
    center_z: f64,
    up_x: f64,
    up_y: f64,
    up_z: f64,
) -> [f32; 16] {
    let mut fx = center_x - eye_x;
    let mut fy = center_y - eye_y;
    let mut fz = center_z - eye_z;
    let f_len = nz_or_one(js_hypot3(fx, fy, fz));
    fx /= f_len;
    fy /= f_len;
    fz /= f_len;

    let mut ux = up_x;
    let mut uy = up_y;
    let mut uz = up_z;
    let u_len = nz_or_one(js_hypot3(ux, uy, uz));
    ux /= u_len;
    uy /= u_len;
    uz /= u_len;

    // s = f x u
    let mut sx = fy * uz - fz * uy;
    let mut sy = fz * ux - fx * uz;
    let mut sz = fx * uy - fy * ux;
    let s_len = nz_or_one(js_hypot3(sx, sy, sz));
    sx /= s_len;
    sy /= s_len;
    sz /= s_len;

    // u' = s x f
    let ux2 = sy * fz - sz * fy;
    let uy2 = sz * fx - sx * fz;
    let uz2 = sx * fy - sy * fx;

    let mut m = mat4_identity();
    m[0] = sx as f32;
    m[4] = sy as f32;
    m[8] = sz as f32;
    m[1] = ux2 as f32;
    m[5] = uy2 as f32;
    m[9] = uz2 as f32;
    m[2] = (-fx) as f32;
    m[6] = (-fy) as f32;
    m[10] = (-fz) as f32;
    m[12] = (-(sx * eye_x + sy * eye_y + sz * eye_z)) as f32;
    m[13] = (-(ux2 * eye_x + uy2 * eye_y + uz2 * eye_z)) as f32;
    m[14] = (fx * eye_x + fy * eye_y + fz * eye_z) as f32;
    m
}

// ---------------------------------------------------------------------------
// Software 3D rasterizer
// ---------------------------------------------------------------------------
#[derive(Clone, Copy, Debug)]
pub struct ScreenVertex {
    pub sx: f64,
    pub sy: f64,
    pub z: f64,
    pub inv_w: f64,
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
    pub u: f64,
    pub v: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct SoftwareTextureDesc<'a> {
    pub width: i32,
    pub height: i32,
    pub data: &'a [u8],
    pub wrap_s: i32,
    pub wrap_t: i32,
}

#[derive(Clone, Copy, Debug)]
pub struct RasterParams {
    pub width: i32,
    pub height: i32,
    pub scissor_enabled: bool,
    pub scissor_x: i32,
    pub scissor_y: i32,
    pub scissor_w: i32,
    pub scissor_h: i32,
    pub depth_test: bool,
    pub depth_mask: bool,
    pub depth_func: i32,
    pub blend_enabled: bool,
    pub blend_src: i32,
    pub blend_dst: i32,
    pub cull_enabled: bool,
    pub cull_mode: i32,
    pub front_face: i32,
    pub tex_width: i32,
    pub tex_height: i32,
    pub tex_wrap_s: i32,
    pub tex_wrap_t: i32,
}

#[inline]
pub fn eval_depth_func(func: i32, z: f64, buf_z: f64) -> bool {
    match func {
        GL_NEVER => false,
        GL_LESS => z < buf_z,
        GL_EQUAL => (z - buf_z).abs() < 1e-6,
        GL_LEQUAL => z <= buf_z,
        GL_GREATER => z > buf_z,
        GL_NOTEQUAL => (z - buf_z).abs() >= 1e-6,
        GL_GEQUAL => z >= buf_z,
        GL_ALWAYS => true,
        _ => z < buf_z,
    }
}

#[inline]
#[allow(clippy::too_many_arguments)]
pub fn blend_factor(
    factor: i32,
    sr: f64,
    sg: f64,
    sb: f64,
    sa: f64,
    dr: f64,
    dg: f64,
    db: f64,
    da: f64,
) -> [f64; 4] {
    match factor {
        GL_ZERO => [0.0, 0.0, 0.0, 0.0],
        GL_ONE => [1.0, 1.0, 1.0, 1.0],
        GL_SRC_COLOR => [sr, sg, sb, sa],
        GL_ONE_MINUS_SRC_COLOR => [1.0 - sr, 1.0 - sg, 1.0 - sb, 1.0 - sa],
        GL_DST_COLOR => [dr, dg, db, da],
        GL_ONE_MINUS_DST_COLOR => [1.0 - dr, 1.0 - dg, 1.0 - db, 1.0 - da],
        GL_SRC_ALPHA => [sa, sa, sa, sa],
        GL_ONE_MINUS_SRC_ALPHA => [1.0 - sa, 1.0 - sa, 1.0 - sa, 1.0 - sa],
        GL_DST_ALPHA => [da, da, da, da],
        GL_ONE_MINUS_DST_ALPHA => [1.0 - da, 1.0 - da, 1.0 - da, 1.0 - da],
        _ => [1.0, 1.0, 1.0, 1.0],
    }
}

#[inline]
fn wrap_coord(coord: f64, wrap_mode: i32) -> f64 {
    if wrap_mode == GL_CLAMP || wrap_mode == GL_CLAMP_TO_EDGE {
        return clamp01(coord);
    }
    let f = coord - coord.floor();
    if f < 0.0 { f + 1.0 } else { f }
}

#[inline]
fn sample_texture(tex: SoftwareTextureDesc<'_>, u: f64, v: f64) -> [f64; 4] {
    if tex.width <= 0 || tex.height <= 0 || tex.data.is_empty() {
        return [1.0, 1.0, 1.0, 1.0];
    }
    let wu = wrap_coord(u, tex.wrap_s);
    let wv = wrap_coord(v, tex.wrap_t);
    let tx = (wu * tex.width as f64)
        .floor()
        .max(0.0)
        .min((tex.width - 1) as f64) as usize;
    let ty = (wv * tex.height as f64)
        .floor()
        .max(0.0)
        .min((tex.height - 1) as f64) as usize;
    let idx = (ty * tex.width as usize + tx) * 4;
    if idx + 3 >= tex.data.len() {
        return [1.0, 1.0, 1.0, 1.0];
    }
    [
        tex.data[idx] as f64 / 255.0,
        tex.data[idx + 1] as f64 / 255.0,
        tex.data[idx + 2] as f64 / 255.0,
        tex.data[idx + 3] as f64 / 255.0,
    ]
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn write_raster_pixel(
    rgba: &mut [u8],
    depth: &mut [f32],
    params: &RasterParams,
    px: i32,
    py: i32,
    z: f64,
    r: f64,
    g: f64,
    b: f64,
    a: f64,
) {
    if px < 0 || py < 0 || px >= params.width || py >= params.height {
        return;
    }
    let p_idx = py as usize * params.width as usize + px as usize;
    let o_idx = p_idx * 4;
    if o_idx + 3 >= rgba.len() || p_idx >= depth.len() {
        return;
    }
    if params.depth_test && !eval_depth_func(params.depth_func, z, depth[p_idx] as f64) {
        return;
    }
    if params.depth_mask && params.depth_test {
        depth[p_idx] = z as f32;
    }
    let mut out_r = clamp01(r);
    let mut out_g = clamp01(g);
    let mut out_b = clamp01(b);
    let mut out_a = clamp01(a);
    if params.blend_enabled {
        let dr = rgba[o_idx] as f64 / 255.0;
        let dg = rgba[o_idx + 1] as f64 / 255.0;
        let db = rgba[o_idx + 2] as f64 / 255.0;
        let da = rgba[o_idx + 3] as f64 / 255.0;
        let sf = blend_factor(params.blend_src, out_r, out_g, out_b, out_a, dr, dg, db, da);
        let df = blend_factor(params.blend_dst, out_r, out_g, out_b, out_a, dr, dg, db, da);
        out_r = clamp01(out_r * sf[0] + dr * df[0]);
        out_g = clamp01(out_g * sf[1] + dg * df[1]);
        out_b = clamp01(out_b * sf[2] + db * df[2]);
        out_a = clamp01(out_a * sf[3] + da * df[3]);
    }
    rgba[o_idx] = clamp_byte(js_round(out_r * 255.0));
    rgba[o_idx + 1] = clamp_byte(js_round(out_g * 255.0));
    rgba[o_idx + 2] = clamp_byte(js_round(out_b * 255.0));
    rgba[o_idx + 3] = clamp_byte(js_round(out_a * 255.0));
}

#[inline]
fn edge_fn(ax: f64, ay: f64, bx: f64, by: f64, px: f64, py: f64) -> f64 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

pub fn rasterize_triangle_screen(
    rgba: &mut [u8],
    depth: &mut [f32],
    params: &RasterParams,
    tex: Option<SoftwareTextureDesc<'_>>,
    v0: ScreenVertex,
    v1: ScreenVertex,
    v2: ScreenVertex,
) {
    let mut area = edge_fn(v0.sx, v0.sy, v1.sx, v1.sy, v2.sx, v2.sy);
    if area.abs() < 1e-6 {
        return;
    }

    if params.cull_enabled {
        let is_front = if params.front_face == GL_CCW {
            area < 0.0
        } else {
            area > 0.0
        };
        if params.cull_mode == GL_FRONT_AND_BACK {
            return;
        }
        if params.cull_mode == GL_BACK && !is_front {
            return;
        }
        if params.cull_mode == GL_FRONT && is_front {
            return;
        }
    }

    let a = v0;
    let (b, c) = if area < 0.0 {
        area = -area;
        (v2, v1)
    } else {
        (v1, v2)
    };

    let inv_area = 1.0 / area;
    let mut min_x = 0i32.max(a.sx.min(b.sx).min(c.sx).floor() as i32);
    let mut max_x = (params.width - 1).min(a.sx.max(b.sx).max(c.sx).ceil() as i32);
    let mut min_y = 0i32.max(a.sy.min(b.sy).min(c.sy).floor() as i32);
    let mut max_y = (params.height - 1).min(a.sy.max(b.sy).max(c.sy).ceil() as i32);

    if params.scissor_enabled {
        let sc_min_x = 0i32.max(params.scissor_x);
        let sc_max_x = (params.width - 1).min(params.scissor_x + params.scissor_w - 1);
        let sc_top = 0i32.max(params.height - (params.scissor_y + params.scissor_h));
        let sc_bot = (params.height - 1).min(params.height - 1 - params.scissor_y);
        min_x = min_x.max(sc_min_x);
        max_x = max_x.min(sc_max_x);
        min_y = min_y.max(sc_top);
        max_y = max_y.min(sc_bot);
    }

    let a_inv_w = a.inv_w;
    let b_inv_w = b.inv_w;
    let c_inv_w = c.inv_w;

    for py in min_y..=max_y {
        let cy = py as f64 + 0.5;
        for px in min_x..=max_x {
            let cx = px as f64 + 0.5;
            let w0 = edge_fn(b.sx, b.sy, c.sx, c.sy, cx, cy);
            let w1 = edge_fn(c.sx, c.sy, a.sx, a.sy, cx, cy);
            let w2 = edge_fn(a.sx, a.sy, b.sx, b.sy, cx, cy);
            if w0 < 0.0 || w1 < 0.0 || w2 < 0.0 {
                continue;
            }

            let l0 = w0 * inv_area;
            let l1 = w1 * inv_area;
            let l2 = w2 * inv_area;

            let z = l0 * a.z + l1 * b.z + l2 * c.z;
            let interp_inv_w = l0 * a_inv_w + l1 * b_inv_w + l2 * c_inv_w;
            let w_corr = if interp_inv_w > 1e-8 {
                1.0 / interp_inv_w
            } else {
                1.0
            };

            let mut r = (l0 * a.r * a_inv_w + l1 * b.r * b_inv_w + l2 * c.r * c_inv_w) * w_corr;
            let mut g = (l0 * a.g * a_inv_w + l1 * b.g * b_inv_w + l2 * c.g * c_inv_w) * w_corr;
            let mut bl = (l0 * a.b * a_inv_w + l1 * b.b * b_inv_w + l2 * c.b * c_inv_w) * w_corr;
            let mut al = (l0 * a.a * a_inv_w + l1 * b.a * b_inv_w + l2 * c.a * c_inv_w) * w_corr;

            if let Some(t) = tex {
                let u = (l0 * a.u * a_inv_w + l1 * b.u * b_inv_w + l2 * c.u * c_inv_w) * w_corr;
                let v = (l0 * a.v * a_inv_w + l1 * b.v * b_inv_w + l2 * c.v * c_inv_w) * w_corr;
                let [tr, tg, tb, ta] = sample_texture(t, u, v);
                r *= tr;
                g *= tg;
                bl *= tb;
                al *= ta;
            }

            write_raster_pixel(rgba, depth, params, px, py, z, r, g, bl, al);
        }
    }
}

pub fn rasterize_line_screen(
    rgba: &mut [u8],
    depth: &mut [f32],
    params: &RasterParams,
    v0: ScreenVertex,
    v1: ScreenVertex,
) {
    let mut x0 = js_round(v0.sx) as i32;
    let mut y0 = js_round(v0.sy) as i32;
    let x1 = js_round(v1.sx) as i32;
    let y1 = js_round(v1.sy) as i32;
    let dx = (x1 - x0).abs();
    let dy = (y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx - dy;
    let steps = dx.max(dy).max(1);

    for i in 0..=steps {
        let t = i as f64 / steps as f64;
        let z = v0.z + (v1.z - v0.z) * t;
        let r = v0.r + (v1.r - v0.r) * t;
        let g = v0.g + (v1.g - v0.g) * t;
        let b = v0.b + (v1.b - v0.b) * t;
        let a = v0.a + (v1.a - v0.a) * t;
        write_raster_pixel(rgba, depth, params, x0, y0, z, r, g, b, a);
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = err * 2;
        if e2 > -dy {
            err -= dy;
            x0 += sx;
        }
        if e2 < dx {
            err += dx;
            y0 += sy;
        }
    }
}

// ---------------------------------------------------------------------------
// Direct2D pixel blend, solid fill rect, and stroked line
// ---------------------------------------------------------------------------
#[allow(clippy::too_many_arguments)]
pub fn d2d_blend_pixel(
    rgba: &mut [u8],
    width: i32,
    height: i32,
    x: i32,
    y: i32,
    r: f64,
    g: f64,
    b: f64,
    a: f64,
) {
    if x < 0 || y < 0 || x >= width || y >= height {
        return;
    }
    let idx = (y as usize * width as usize + x as usize) * 4;
    if idx + 3 >= rgba.len() {
        return;
    }
    let sa = clamp01(a);
    if sa <= 0.0 {
        return;
    }
    if sa >= 0.999 {
        rgba[idx] = clamp_byte(js_round(clamp01(r) * 255.0));
        rgba[idx + 1] = clamp_byte(js_round(clamp01(g) * 255.0));
        rgba[idx + 2] = clamp_byte(js_round(clamp01(b) * 255.0));
        rgba[idx + 3] = 255;
        return;
    }
    let inv = 1.0 - sa;
    let dr = rgba[idx] as f64 / 255.0;
    let dg = rgba[idx + 1] as f64 / 255.0;
    let db = rgba[idx + 2] as f64 / 255.0;
    let da = rgba[idx + 3] as f64 / 255.0;
    rgba[idx] = clamp_byte(js_round((clamp01(r) * sa + dr * inv) * 255.0));
    rgba[idx + 1] = clamp_byte(js_round((clamp01(g) * sa + dg * inv) * 255.0));
    rgba[idx + 2] = clamp_byte(js_round((clamp01(b) * sa + db * inv) * 255.0));
    rgba[idx + 3] = clamp_byte(js_round(clamp01(sa + da * inv) * 255.0));
}

#[allow(clippy::too_many_arguments)]
pub fn d2d_fill_rect(
    rgba: &mut [u8],
    width: i32,
    height: i32,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    r: f64,
    g: f64,
    b: f64,
    alpha: f64,
) {
    let x0 = 0i32.max(left.min(right).floor() as i32);
    let y0 = 0i32.max(top.min(bottom).floor() as i32);
    let x1 = width.min(left.max(right).ceil() as i32);
    let y1 = height.min(top.max(bottom).ceil() as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            d2d_blend_pixel(rgba, width, height, x, y, r, g, b, alpha);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn d2d_draw_line(
    rgba: &mut [u8],
    width: i32,
    height: i32,
    x0f: f64,
    y0f: f64,
    x1f: f64,
    y1f: f64,
    r: f64,
    g: f64,
    b: f64,
    alpha: f64,
    stroke_width: f64,
) {
    let mut x0 = js_round(x0f) as i32;
    let mut y0 = js_round(y0f) as i32;
    let x1 = js_round(x1f) as i32;
    let y1 = js_round(y1f) as i32;
    let dx = (x1 - x0).abs();
    let dy = (y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx - dy;
    let half = 0i32.max(((stroke_width.max(1.0) - 1.0) / 2.0).floor() as i32);
    loop {
        for oy in -half..=half {
            for ox in -half..=half {
                d2d_blend_pixel(rgba, width, height, x0 + ox, y0 + oy, r, g, b, alpha);
            }
        }
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = err * 2;
        if e2 > -dy {
            err -= dy;
            x0 += sx;
        }
        if e2 < dx {
            err += dx;
            y0 += sy;
        }
    }
}

// ---------------------------------------------------------------------------
// Linear-memory allocator and C ABI exports for WebAssembly
// ---------------------------------------------------------------------------
#[unsafe(no_mangle)]
pub extern "C" fn gfx_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must have been returned by `gfx_alloc(len)` and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn gfx_alloc_f32(len: usize) -> *mut f32 {
    let mut v = Vec::<f32>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must have been returned by `gfx_alloc_f32(len)` and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_free_f32(ptr: *mut f32, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn gfx_alloc_f64(len: usize) -> *mut f64 {
    let mut v = Vec::<f64>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must have been returned by `gfx_alloc_f64(len)` and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_free_f64(ptr: *mut f64, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn gfx_alloc_i32(len: usize) -> *mut i32 {
    let mut v = Vec::<i32>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must have been returned by `gfx_alloc_i32(len)` and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_free_i32(ptr: *mut i32, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

/// # Safety
/// `out_ptr` must point to 16 writable `f32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_identity_wasm(out_ptr: *mut f32) {
    if out_ptr.is_null() {
        return;
    }
    let m = mat4_identity();
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

/// # Safety
/// `a_ptr`, `b_ptr`, and `out_ptr` must each point to 16 valid `f32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_multiply_wasm(
    a_ptr: *const f32,
    b_ptr: *const f32,
    out_ptr: *mut f32,
) {
    if a_ptr.is_null() || b_ptr.is_null() || out_ptr.is_null() {
        return;
    }
    let a: &[f32; 16] = unsafe { &*(a_ptr as *const [f32; 16]) };
    let b: &[f32; 16] = unsafe { &*(b_ptr as *const [f32; 16]) };
    let m = mat4_multiply(a, b);
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

/// # Safety
/// `m_ptr` must point to 16 readable `f32` elements and `out_ptr` to 4 writable `f64` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_transform_vec4_wasm(
    m_ptr: *const f32,
    x: f64,
    y: f64,
    z: f64,
    w: f64,
    out_ptr: *mut f64,
) {
    if m_ptr.is_null() || out_ptr.is_null() {
        return;
    }
    let m: &[f32; 16] = unsafe { &*(m_ptr as *const [f32; 16]) };
    let v = mat4_transform_vec4(m, x, y, z, w);
    unsafe {
        std::ptr::copy_nonoverlapping(v.as_ptr(), out_ptr, 4);
    }
}

/// # Safety
/// `out_ptr` must point to 16 writable `f32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_ortho_wasm(
    left: f64,
    right: f64,
    bottom: f64,
    top: f64,
    z_near: f64,
    z_far: f64,
    out_ptr: *mut f32,
) {
    if out_ptr.is_null() {
        return;
    }
    let m = mat4_ortho(left, right, bottom, top, z_near, z_far);
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

/// # Safety
/// `out_ptr` must point to 16 writable `f32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_frustum_wasm(
    left: f64,
    right: f64,
    bottom: f64,
    top: f64,
    z_near: f64,
    z_far: f64,
    out_ptr: *mut f32,
) {
    if out_ptr.is_null() {
        return;
    }
    let m = mat4_frustum(left, right, bottom, top, z_near, z_far);
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

/// # Safety
/// `out_ptr` must point to 16 writable `f32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_translate_wasm(x: f64, y: f64, z: f64, out_ptr: *mut f32) {
    if out_ptr.is_null() {
        return;
    }
    let m = mat4_translate(x, y, z);
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

/// # Safety
/// `out_ptr` must point to 16 writable `f32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_scale_wasm(x: f64, y: f64, z: f64, out_ptr: *mut f32) {
    if out_ptr.is_null() {
        return;
    }
    let m = mat4_scale(x, y, z);
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

/// # Safety
/// `out_ptr` must point to 16 writable `f32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_rotate_wasm(
    angle_deg: f64,
    x: f64,
    y: f64,
    z: f64,
    out_ptr: *mut f32,
) {
    if out_ptr.is_null() {
        return;
    }
    let m = mat4_rotate(angle_deg, x, y, z);
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

/// # Safety
/// `out_ptr` must point to 16 writable `f32` elements.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_mat4_look_at_wasm(
    eye_x: f64,
    eye_y: f64,
    eye_z: f64,
    center_x: f64,
    center_y: f64,
    center_z: f64,
    up_x: f64,
    up_y: f64,
    up_z: f64,
    out_ptr: *mut f32,
) {
    if out_ptr.is_null() {
        return;
    }
    let m = mat4_look_at(
        eye_x, eye_y, eye_z, center_x, center_y, center_z, up_x, up_y, up_z,
    );
    unsafe {
        std::ptr::copy_nonoverlapping(m.as_ptr(), out_ptr, 16);
    }
}

unsafe fn read_raster_params(params_ptr: *const i32) -> RasterParams {
    let p = unsafe { std::slice::from_raw_parts(params_ptr, 18) };
    let flags = p[2];
    RasterParams {
        width: p[0],
        height: p[1],
        scissor_enabled: (flags & 1) != 0,
        depth_test: (flags & 2) != 0,
        depth_mask: (flags & 4) != 0,
        blend_enabled: (flags & 8) != 0,
        cull_enabled: (flags & 16) != 0,
        scissor_x: p[3],
        scissor_y: p[4],
        scissor_w: p[5],
        scissor_h: p[6],
        depth_func: p[7],
        blend_src: p[8],
        blend_dst: p[9],
        cull_mode: p[10],
        front_face: p[11],
        tex_width: p[12],
        tex_height: p[13],
        tex_wrap_s: p[14],
        tex_wrap_t: p[15],
    }
}

unsafe fn read_screen_vertex(ptr: *const f64) -> ScreenVertex {
    let v = unsafe { std::slice::from_raw_parts(ptr, 10) };
    ScreenVertex {
        sx: v[0],
        sy: v[1],
        z: v[2],
        inv_w: v[3],
        r: v[4],
        g: v[5],
        b: v[6],
        a: v[7],
        u: v[8],
        v: v[9],
    }
}

/// Rasterizes a screen-space triangle into `rgba_ptr` / `depth_ptr`.
///
/// `params_ptr` layout (18 `i32`s, last 2 reserved):
/// `[width, height, flags, scissorX, scissorY, scissorW, scissorH, depthFunc,
///   blendSrc, blendDst, cullMode, frontFace, texWidth, texHeight, texWrapS, texWrapT, 0, 0]`
/// `flags`: bit0=scissor, bit1=depthTest, bit2=depthMask, bit3=blend, bit4=cull, bit5=hasTexture
/// Each vertex pointer holds 10 `f64`s: `[sx, sy, z, invW, r, g, b, a, u, v]`.
///
/// # Safety
/// All non-null pointers must be valid for the documented lengths.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_rasterize_triangle_wasm(
    rgba_ptr: *mut u8,
    rgba_len: usize,
    depth_ptr: *mut f32,
    depth_len: usize,
    params_ptr: *const i32,
    tex_ptr: *const u8,
    tex_len: usize,
    v0_ptr: *const f64,
    v1_ptr: *const f64,
    v2_ptr: *const f64,
) {
    if rgba_ptr.is_null()
        || depth_ptr.is_null()
        || params_ptr.is_null()
        || v0_ptr.is_null()
        || v1_ptr.is_null()
        || v2_ptr.is_null()
    {
        return;
    }
    let rgba = unsafe { std::slice::from_raw_parts_mut(rgba_ptr, rgba_len) };
    let depth = unsafe { std::slice::from_raw_parts_mut(depth_ptr, depth_len) };
    let params = unsafe { read_raster_params(params_ptr) };
    let flags = unsafe { *params_ptr.add(2) };
    let tex = if (flags & 32) != 0 && !tex_ptr.is_null() {
        Some(SoftwareTextureDesc {
            width: params.tex_width,
            height: params.tex_height,
            data: unsafe { std::slice::from_raw_parts(tex_ptr, tex_len) },
            wrap_s: params.tex_wrap_s,
            wrap_t: params.tex_wrap_t,
        })
    } else {
        None
    };
    let v0 = unsafe { read_screen_vertex(v0_ptr) };
    let v1 = unsafe { read_screen_vertex(v1_ptr) };
    let v2 = unsafe { read_screen_vertex(v2_ptr) };
    rasterize_triangle_screen(rgba, depth, &params, tex, v0, v1, v2);
}

/// Rasterizes a screen-space Bresenham line into `rgba_ptr` / `depth_ptr`.
///
/// # Safety
/// All non-null pointers must be valid for the documented lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_rasterize_line_wasm(
    rgba_ptr: *mut u8,
    rgba_len: usize,
    depth_ptr: *mut f32,
    depth_len: usize,
    params_ptr: *const i32,
    v0_ptr: *const f64,
    v1_ptr: *const f64,
) {
    if rgba_ptr.is_null()
        || depth_ptr.is_null()
        || params_ptr.is_null()
        || v0_ptr.is_null()
        || v1_ptr.is_null()
    {
        return;
    }
    let rgba = unsafe { std::slice::from_raw_parts_mut(rgba_ptr, rgba_len) };
    let depth = unsafe { std::slice::from_raw_parts_mut(depth_ptr, depth_len) };
    let params = unsafe { read_raster_params(params_ptr) };
    let v0 = unsafe { read_screen_vertex(v0_ptr) };
    let v1 = unsafe { read_screen_vertex(v1_ptr) };
    rasterize_line_screen(rgba, depth, &params, v0, v1);
}

/// # Safety
/// `rgba_ptr` must be valid for `rgba_len` writable bytes.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_d2d_blend_pixel_wasm(
    rgba_ptr: *mut u8,
    rgba_len: usize,
    width: i32,
    height: i32,
    x: i32,
    y: i32,
    r: f64,
    g: f64,
    b: f64,
    a: f64,
) {
    if rgba_ptr.is_null() {
        return;
    }
    let rgba = unsafe { std::slice::from_raw_parts_mut(rgba_ptr, rgba_len) };
    d2d_blend_pixel(rgba, width, height, x, y, r, g, b, a);
}

/// # Safety
/// `rgba_ptr` must be valid for `rgba_len` writable bytes.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_d2d_fill_rect_wasm(
    rgba_ptr: *mut u8,
    rgba_len: usize,
    width: i32,
    height: i32,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    r: f64,
    g: f64,
    b: f64,
    alpha: f64,
) {
    if rgba_ptr.is_null() {
        return;
    }
    let rgba = unsafe { std::slice::from_raw_parts_mut(rgba_ptr, rgba_len) };
    d2d_fill_rect(rgba, width, height, left, top, right, bottom, r, g, b, alpha);
}

/// # Safety
/// `rgba_ptr` must be valid for `rgba_len` writable bytes.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gfx_d2d_draw_line_wasm(
    rgba_ptr: *mut u8,
    rgba_len: usize,
    width: i32,
    height: i32,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    r: f64,
    g: f64,
    b: f64,
    alpha: f64,
    stroke_width: f64,
) {
    if rgba_ptr.is_null() {
        return;
    }
    let rgba = unsafe { std::slice::from_raw_parts_mut(rgba_ptr, rgba_len) };
    d2d_draw_line(
        rgba,
        width,
        height,
        x0,
        y0,
        x1,
        y1,
        r,
        g,
        b,
        alpha,
        stroke_width,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_params(width: i32, height: i32) -> RasterParams {
        RasterParams {
            width,
            height,
            scissor_enabled: false,
            scissor_x: 0,
            scissor_y: 0,
            scissor_w: width,
            scissor_h: height,
            depth_test: false,
            depth_mask: true,
            depth_func: GL_LESS,
            blend_enabled: false,
            blend_src: GL_ONE,
            blend_dst: GL_ZERO,
            cull_enabled: false,
            cull_mode: GL_BACK,
            front_face: GL_CCW,
            tex_width: 0,
            tex_height: 0,
            tex_wrap_s: GL_CLAMP_TO_EDGE,
            tex_wrap_t: GL_CLAMP_TO_EDGE,
        }
    }

    #[test]
    fn mat4_identity_and_multiply() {
        let id = mat4_identity();
        let t = mat4_translate(3.0, -4.0, 5.0);
        assert_eq!(mat4_multiply(&id, &t), t);
        let v = mat4_transform_vec4(&t, 1.0, 2.0, 3.0, 1.0);
        assert_eq!(v, [4.0, -2.0, 8.0, 1.0]);
    }

    #[test]
    fn mat4_ortho_and_frustum() {
        let o = mat4_ortho(0.0, 100.0, 0.0, 50.0, -1.0, 1.0);
        assert!((o[0] - 0.02).abs() < 1e-6);
        assert!((o[5] - 0.04).abs() < 1e-6);
        assert_eq!(o[15], 1.0);
        let f = mat4_frustum(-1.0, 1.0, -1.0, 1.0, 1.0, 10.0);
        assert_eq!(f[0], 1.0);
        assert_eq!(f[11], -1.0);
    }

    #[test]
    fn triangle_rasterize_writes_center_pixel() {
        let w = 16;
        let h = 16;
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        let mut depth = vec![1.0f32; (w * h) as usize];
        let params = default_params(w, h);
        let v0 = ScreenVertex {
            sx: 2.0,
            sy: 2.0,
            z: 0.5,
            inv_w: 1.0,
            r: 1.0,
            g: 0.0,
            b: 0.0,
            a: 1.0,
            u: 0.0,
            v: 0.0,
        };
        let v1 = ScreenVertex {
            sx: 14.0,
            sy: 2.0,
            z: 0.5,
            inv_w: 1.0,
            r: 0.0,
            g: 1.0,
            b: 0.0,
            a: 1.0,
            u: 1.0,
            v: 0.0,
        };
        let v2 = ScreenVertex {
            sx: 8.0,
            sy: 14.0,
            z: 0.5,
            inv_w: 1.0,
            r: 0.0,
            g: 0.0,
            b: 1.0,
            a: 1.0,
            u: 0.5,
            v: 1.0,
        };
        rasterize_triangle_screen(&mut rgba, &mut depth, &params, None, v0, v1, v2);
        let idx = (6 * w as usize + 8) * 4;
        assert_eq!(rgba[idx + 3], 255);
        assert!(rgba[idx] > 0 && rgba[idx + 1] > 0 && rgba[idx + 2] > 0);
    }

    #[test]
    fn d2d_fill_and_blend() {
        let w = 8;
        let h = 8;
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        d2d_fill_rect(&mut rgba, w, h, 1.0, 1.0, 4.0, 4.0, 1.0, 0.0, 0.0, 1.0);
        d2d_blend_pixel(&mut rgba, w, h, 2, 2, 0.0, 0.0, 1.0, 0.5);
        let idx = (2 * w as usize + 2) * 4;
        assert_eq!(&rgba[idx..idx + 4], &[128, 0, 128, 255]);
    }
}
