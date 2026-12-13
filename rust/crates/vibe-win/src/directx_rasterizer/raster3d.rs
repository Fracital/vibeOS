//! Perspective-correct 3D software triangle rasterizer.
//!
//! Implements edge-function half-space testing, near-plane clip-space clipping,
//! Z-buffer depth testing, backface culling, Gouraud vertex color interpolation,
//! bilinear/nearest texture sampling, alpha/additive blending, and directional
//! Phong lighting.

use super::alloc::vec;
use super::alloc::vec::Vec;

use super::{
    Mat4, RenderTarget, Vec2, Vec3, Vec4, ceil_f32, clamp01, floor_f32, fract_f32, pack_rgba,
    pow_f32, rgba_to_vec4, unpack_rgba, vec4_to_rgba,
};

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Vertex {
    pub position: Vec3,
    pub normal: Vec3,
    pub color: Vec4,
    pub uv: Vec2,
}

impl Vertex {
    #[inline]
    pub const fn new(position: Vec3, normal: Vec3, color: Vec4, uv: Vec2) -> Self {
        Self { position, normal, color, uv }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddressMode {
    Wrap,
    Clamp,
    Mirror,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilterMode {
    Nearest,
    Bilinear,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SamplerState {
    pub address_u: AddressMode,
    pub address_v: AddressMode,
    pub filter: FilterMode,
}

impl Default for SamplerState {
    fn default() -> Self {
        Self {
            address_u: AddressMode::Wrap,
            address_v: AddressMode::Wrap,
            filter: FilterMode::Bilinear,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Texture2D {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<[u8; 4]>,
}

impl Texture2D {
    pub fn new(width: u32, height: u32, pixels: Vec<[u8; 4]>) -> Self {
        let expected = (width as usize).saturating_mul(height as usize);
        let mut buf = pixels;
        buf.resize(expected, [255, 255, 255, 255]);
        Self { width: width.max(1), height: height.max(1), pixels: buf }
    }

    pub fn from_rgba_bytes(width: u32, height: u32, bytes: &[u8]) -> Self {
        let count = (width as usize).saturating_mul(height as usize);
        let mut pixels = vec![[255u8; 4]; count];
        for (i, px) in pixels.iter_mut().enumerate() {
            let o = i * 4;
            if o + 3 < bytes.len() {
                *px = [bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]];
            }
        }
        Self { width: width.max(1), height: height.max(1), pixels }
    }

    pub fn solid(rgba: [u8; 4]) -> Self {
        Self { width: 1, height: 1, pixels: vec![rgba] }
    }

    pub fn checkerboard(width: u32, height: u32, tile: u32, c0: [u8; 4], c1: [u8; 4]) -> Self {
        let tile = tile.max(1);
        let mut pixels = Vec::with_capacity((width as usize) * (height as usize));
        for y in 0..height {
            for x in 0..width {
                let even = ((x / tile) + (y / tile)) % 2 == 0;
                pixels.push(if even { c0 } else { c1 });
            }
        }
        Self { width: width.max(1), height: height.max(1), pixels }
    }

    #[inline]
    fn address_coord(coord: f32, mode: AddressMode) -> f32 {
        match mode {
            AddressMode::Wrap => fract_f32(coord),
            AddressMode::Clamp => clamp01(coord),
            AddressMode::Mirror => {
                let f = fract_f32(coord * 0.5) * 2.0;
                if f > 1.0 { 2.0 - f } else { f }
            }
        }
    }

    #[inline]
    fn fetch(&self, x: u32, y: u32) -> Vec4 {
        let cx = x.min(self.width - 1);
        let cy = y.min(self.height - 1);
        rgba_to_vec4(self.pixels[(cy as usize) * (self.width as usize) + (cx as usize)])
    }

    #[inline]
    fn wrap_index(i: i32, size: u32, mode: AddressMode) -> u32 {
        let s = size as i32;
        match mode {
            AddressMode::Wrap => i.rem_euclid(s) as u32,
            AddressMode::Clamp => i.clamp(0, s - 1) as u32,
            AddressMode::Mirror => {
                let period = (s * 2).max(1);
                let m = i.rem_euclid(period);
                if m >= s { (period - 1 - m) as u32 } else { m as u32 }
            }
        }
    }

    pub fn sample(&self, u: f32, v: f32, sampler: &SamplerState) -> Vec4 {
        let au = Self::address_coord(u, sampler.address_u);
        let av = Self::address_coord(v, sampler.address_v);
        match sampler.filter {
            FilterMode::Nearest => {
                let x = (floor_f32(au * self.width as f32) as i32).clamp(0, self.width as i32 - 1) as u32;
                let y = (floor_f32(av * self.height as f32) as i32).clamp(0, self.height as i32 - 1) as u32;
                self.fetch(x, y)
            }
            FilterMode::Bilinear => {
                let fx = au * (self.width as f32) - 0.5;
                let fy = av * (self.height as f32) - 0.5;
                let x0 = floor_f32(fx) as i32;
                let y0 = floor_f32(fy) as i32;
                let tx = fx - (x0 as f32);
                let ty = fy - (y0 as f32);

                let ix0 = Self::wrap_index(x0, self.width, sampler.address_u);
                let ix1 = Self::wrap_index(x0 + 1, self.width, sampler.address_u);
                let iy0 = Self::wrap_index(y0, self.height, sampler.address_v);
                let iy1 = Self::wrap_index(y0 + 1, self.height, sampler.address_v);

                let c00 = self.fetch(ix0, iy0);
                let c10 = self.fetch(ix1, iy0);
                let c01 = self.fetch(ix0, iy1);
                let c11 = self.fetch(ix1, iy1);

                let top = c00.lerp(c10, tx);
                let bot = c01.lerp(c11, tx);
                top.lerp(bot, ty)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DepthFunc {
    Never,
    Less,
    Equal,
    LessEqual,
    Greater,
    NotEqual,
    GreaterEqual,
    Always,
}

impl DepthFunc {
    #[inline]
    pub fn passes(self, incoming: f32, current: f32) -> bool {
        match self {
            Self::Never => false,
            Self::Less => incoming < current,
            Self::Equal => (incoming - current).abs() <= 1e-6,
            Self::LessEqual => incoming <= current,
            Self::Greater => incoming > current,
            Self::NotEqual => (incoming - current).abs() > 1e-6,
            Self::GreaterEqual => incoming >= current,
            Self::Always => true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CullMode {
    None,
    Back,
    Front,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrontFace {
    Ccw,
    Cw,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlendFactor {
    Zero,
    One,
    SrcAlpha,
    InvSrcAlpha,
    DstAlpha,
    InvDstAlpha,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlendMode {
    Opaque,
    /// SrcAlpha / InvSrcAlpha
    Alpha,
    /// One / One
    Additive,
    /// One / InvSrcAlpha
    PremultipliedAlpha,
    Custom {
        src: BlendFactor,
        dst: BlendFactor,
    },
}

impl BlendMode {
    #[inline]
    fn eval_factor(factor: BlendFactor, src_a: f32, dst_a: f32) -> f32 {
        match factor {
            BlendFactor::Zero => 0.0,
            BlendFactor::One => 1.0,
            BlendFactor::SrcAlpha => src_a,
            BlendFactor::InvSrcAlpha => 1.0 - src_a,
            BlendFactor::DstAlpha => dst_a,
            BlendFactor::InvDstAlpha => 1.0 - dst_a,
        }
    }

    #[inline]
    pub fn blend(self, src: Vec4, dst: Vec4) -> Vec4 {
        match self {
            Self::Opaque => Vec4::new(clamp01(src.x), clamp01(src.y), clamp01(src.z), clamp01(src.w)),
            Self::Alpha => {
                let a = clamp01(src.w);
                let inv = 1.0 - a;
                Vec4::new(
                    clamp01(src.x * a + dst.x * inv),
                    clamp01(src.y * a + dst.y * inv),
                    clamp01(src.z * a + dst.z * inv),
                    clamp01(a + dst.w * inv),
                )
            }
            Self::Additive => Vec4::new(
                clamp01(src.x + dst.x),
                clamp01(src.y + dst.y),
                clamp01(src.z + dst.z),
                clamp01(src.w + dst.w),
            ),
            Self::PremultipliedAlpha => {
                let inv = 1.0 - clamp01(src.w);
                Vec4::new(
                    clamp01(src.x + dst.x * inv),
                    clamp01(src.y + dst.y * inv),
                    clamp01(src.z + dst.z * inv),
                    clamp01(src.w + dst.w * inv),
                )
            }
            Self::Custom { src: sf, dst: df } => {
                let s = Self::eval_factor(sf, clamp01(src.w), clamp01(dst.w));
                let d = Self::eval_factor(df, clamp01(src.w), clamp01(dst.w));
                Vec4::new(
                    clamp01(src.x * s + dst.x * d),
                    clamp01(src.y * s + dst.y * d),
                    clamp01(src.z * s + dst.z * d),
                    clamp01(src.w * s + dst.w * d),
                )
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DirectionalLight {
    /// Direction rays travel (e.g. `(0, 0, -1)` shines down `-Z`).
    pub direction: Vec3,
    pub color: Vec3,
    pub ambient: Vec3,
    pub specular_color: Vec3,
    pub shininess: f32,
    pub enabled: bool,
}

impl Default for DirectionalLight {
    fn default() -> Self {
        Self {
            direction: Vec3::new(-0.4, -0.7, -0.6),
            color: Vec3::new(0.95, 0.95, 0.95),
            ambient: Vec3::new(0.2, 0.2, 0.2),
            specular_color: Vec3::new(0.4, 0.4, 0.4),
            shininess: 32.0,
            enabled: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PipelineState {
    pub model: Mat4,
    pub view: Mat4,
    pub projection: Mat4,
    pub camera_pos: Vec3,
    pub depth_test: bool,
    pub depth_write: bool,
    pub depth_func: DepthFunc,
    pub cull_mode: CullMode,
    pub front_face: FrontFace,
    pub blend_mode: BlendMode,
    pub sampler: SamplerState,
    pub light: DirectionalLight,
    pub use_texture: bool,
    pub use_lighting: bool,
}

impl Default for PipelineState {
    fn default() -> Self {
        Self {
            model: Mat4::identity(),
            view: Mat4::identity(),
            projection: Mat4::identity(),
            camera_pos: Vec3::new(0.0, 0.0, 1.0),
            depth_test: true,
            depth_write: true,
            depth_func: DepthFunc::Less,
            cull_mode: CullMode::Back,
            front_face: FrontFace::Ccw,
            blend_mode: BlendMode::Opaque,
            sampler: SamplerState::default(),
            light: DirectionalLight::default(),
            use_texture: false,
            use_lighting: false,
        }
    }
}

#[derive(Clone, Copy)]
struct ClipVertex {
    clip: Vec4,
    world_pos: Vec3,
    normal: Vec3,
    color: Vec4,
    uv: Vec2,
}

impl ClipVertex {
    #[inline]
    fn lerp(self, other: Self, t: f32) -> Self {
        Self {
            clip: self.clip.lerp(other.clip, t),
            world_pos: self.world_pos.lerp(other.world_pos, t),
            normal: self.normal.lerp(other.normal, t),
            color: self.color.lerp(other.color, t),
            uv: self.uv.lerp(other.uv, t),
        }
    }
}

#[derive(Clone, Copy)]
struct ScreenVertex {
    sx: f32,
    sy: f32,
    sz: f32,
    inv_w: f32,
    color_over_w: Vec4,
    uv_over_w: Vec2,
    normal_over_w: Vec3,
    world_over_w: Vec3,
}

#[inline]
fn edge_fn(ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32) -> f32 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

#[inline]
fn is_top_left(ax: f32, ay: f32, bx: f32, by: f32) -> bool {
    let dy = by - ay;
    let dx = bx - ax;
    (dy < 0.0) || (dy == 0.0 && dx < 0.0)
}

/// Clips a triangle against the near plane `clip.z + clip.w >= 0` and `clip.w >= 1e-4`.
fn clip_near_plane(tri: [ClipVertex; 3]) -> ([ClipVertex; 4], usize) {
    const W_EPS: f32 = 1e-4;
    let mut out = [tri[0]; 4];
    let mut count = 0usize;

    let dist = |v: &ClipVertex| -> f32 { (v.clip.z + v.clip.w).min(v.clip.w - W_EPS) };

    for i in 0..3 {
        let cur = tri[i];
        let nxt = tri[(i + 1) % 3];
        let d_cur = dist(&cur);
        let d_nxt = dist(&nxt);
        let cur_in = d_cur >= 0.0;
        let nxt_in = d_nxt >= 0.0;

        if cur_in && count < 4 {
            out[count] = cur;
            count += 1;
        }
        if cur_in != nxt_in {
            let denom = d_cur - d_nxt;
            if denom.abs() > 1e-7 && count < 4 {
                let t = clamp01(d_cur / denom);
                out[count] = cur.lerp(nxt, t);
                count += 1;
            }
        }
    }
    (out, count)
}

fn to_screen_vertex(v: ClipVertex, rt: &RenderTarget) -> ScreenVertex {
    let inv_w = if v.clip.w.abs() > 1e-7 { 1.0 / v.clip.w } else { 1.0 };
    let ndc_x = v.clip.x * inv_w;
    let ndc_y = v.clip.y * inv_w;
    let ndc_z = v.clip.z * inv_w;

    let vp = rt.viewport;
    let sx = vp.x + (ndc_x * 0.5 + 0.5) * vp.width;
    let sy = vp.y + (1.0 - (ndc_y * 0.5 + 0.5)) * vp.height;
    let sz = vp.min_depth + (ndc_z * 0.5 + 0.5) * (vp.max_depth - vp.min_depth);

    ScreenVertex {
        sx,
        sy,
        sz,
        inv_w,
        color_over_w: v.color.scale(inv_w),
        uv_over_w: v.uv.scale(inv_w),
        normal_over_w: v.normal.scale(inv_w),
        world_over_w: v.world_pos.scale(inv_w),
    }
}

fn rasterize_screen_triangle(
    rt: &mut RenderTarget,
    state: &PipelineState,
    texture: Option<&Texture2D>,
    v0: ScreenVertex,
    v1: ScreenVertex,
    v2: ScreenVertex,
) {
    // Signed doubled area in screen space (y points down, so CCW in NDC has area < 0).
    let area = edge_fn(v0.sx, v0.sy, v1.sx, v1.sy, v2.sx, v2.sy);
    if area.abs() < 1e-6 {
        return;
    }

    let is_front = match state.front_face {
        FrontFace::Ccw => area < 0.0,
        FrontFace::Cw => area > 0.0,
    };
    match state.cull_mode {
        CullMode::None => {}
        CullMode::Back => {
            if !is_front {
                return;
            }
        }
        CullMode::Front => {
            if is_front {
                return;
            }
        }
    }

    // Normalize winding so edge functions are >= 0 inside the triangle.
    let (a, b, c, signed_area) = if area > 0.0 {
        (v0, v1, v2, area)
    } else {
        (v0, v2, v1, -area)
    };
    let inv_area = 1.0 / signed_area;

    let (clip_min_x, clip_min_y, clip_max_x, clip_max_y) = rt.clip_bounds();
    let vp_min_x = (floor_f32(rt.viewport.x) as i32).max(clip_min_x);
    let vp_min_y = (floor_f32(rt.viewport.y) as i32).max(clip_min_y);
    let vp_max_x = (ceil_f32(rt.viewport.x + rt.viewport.width) as i32).min(clip_max_x);
    let vp_max_y = (ceil_f32(rt.viewport.y + rt.viewport.height) as i32).min(clip_max_y);

    let min_x = (floor_f32(a.sx.min(b.sx).min(c.sx)) as i32).max(vp_min_x);
    let min_y = (floor_f32(a.sy.min(b.sy).min(c.sy)) as i32).max(vp_min_y);
    let max_x = (ceil_f32(a.sx.max(b.sx).max(c.sx)) as i32).min(vp_max_x);
    let max_y = (ceil_f32(a.sy.max(b.sy).max(c.sy)) as i32).min(vp_max_y);

    if min_x >= max_x || min_y >= max_y {
        return;
    }

    let tl0 = is_top_left(b.sx, b.sy, c.sx, c.sy);
    let tl1 = is_top_left(c.sx, c.sy, a.sx, a.sy);
    let tl2 = is_top_left(a.sx, a.sy, b.sx, b.sy);

    let light_active = state.use_lighting && state.light.enabled;
    let light_dir_to_src = state.light.direction.neg().normalize();
    let stride = rt.width as usize;

    for py in min_y..max_y {
        let fy = (py as f32) + 0.5;
        let row = (py as usize) * stride;
        for px in min_x..max_x {
            let fx = (px as f32) + 0.5;

            let e0 = edge_fn(b.sx, b.sy, c.sx, c.sy, fx, fy);
            let e1 = edge_fn(c.sx, c.sy, a.sx, a.sy, fx, fy);
            let e2 = edge_fn(a.sx, a.sy, b.sx, b.sy, fx, fy);

            let in0 = if tl0 { e0 >= 0.0 } else { e0 > 0.0 };
            let in1 = if tl1 { e1 >= 0.0 } else { e1 > 0.0 };
            let in2 = if tl2 { e2 >= 0.0 } else { e2 > 0.0 };
            if !(in0 && in1 && in2) {
                continue;
            }

            let w0 = e0 * inv_area;
            let w1 = e1 * inv_area;
            let w2 = e2 * inv_area;

            let z = a.sz * w0 + b.sz * w1 + c.sz * w2;
            let idx = row + (px as usize);

            if state.depth_test && !state.depth_func.passes(z, rt.depth[idx]) {
                continue;
            }

            let inv_w = a.inv_w * w0 + b.inv_w * w1 + c.inv_w * w2;
            let w = if inv_w.abs() > 1e-8 { 1.0 / inv_w } else { 1.0 };

            // Perspective-correct Gouraud vertex color interpolation
            let mut color = a
                .color_over_w
                .scale(w0)
                .add(b.color_over_w.scale(w1))
                .add(c.color_over_w.scale(w2))
                .scale(w);

            // Perspective-correct texture sampling
            if state.use_texture {
                if let Some(tex) = texture {
                    let uv = a
                        .uv_over_w
                        .scale(w0)
                        .add(b.uv_over_w.scale(w1))
                        .add(c.uv_over_w.scale(w2))
                        .scale(w);
                    let texel = tex.sample(uv.x, uv.y, &state.sampler);
                    color = color.mul_comp(texel);
                }
            }

            // Directional Phong lighting
            if light_active {
                let normal = a
                    .normal_over_w
                    .scale(w0)
                    .add(b.normal_over_w.scale(w1))
                    .add(c.normal_over_w.scale(w2))
                    .scale(w)
                    .normalize();
                let world_pos = a
                    .world_over_w
                    .scale(w0)
                    .add(b.world_over_w.scale(w1))
                    .add(c.world_over_w.scale(w2))
                    .scale(w);

                let ndotl = normal.dot(light_dir_to_src).max(0.0);
                let diffuse = state.light.color.scale(ndotl);

                let view_dir = state.camera_pos.sub(world_pos).normalize();
                let reflect_dir = light_dir_to_src.neg().reflect(normal);
                let rdotv = reflect_dir.dot(view_dir).max(0.0);
                let spec_factor = if ndotl > 0.0 && rdotv > 0.0 {
                    pow_f32(rdotv, state.light.shininess.max(1.0))
                } else {
                    0.0
                };
                let spec = state.light.specular_color.scale(spec_factor);

                let lit_rgb = color
                    .xyz()
                    .mul_comp(state.light.ambient.add(diffuse))
                    .add(spec);
                color = Vec4::new(clamp01(lit_rgb.x), clamp01(lit_rgb.y), clamp01(lit_rgb.z), color.w);
            }

            let final_color = match state.blend_mode {
                BlendMode::Opaque => color,
                mode => {
                    let dst = rgba_to_vec4(unpack_rgba(rt.color[idx]));
                    mode.blend(color, dst)
                }
            };

            rt.color[idx] = pack_rgba(vec4_to_rgba(final_color));
            if state.depth_write {
                rt.depth[idx] = z;
            }
        }
    }
}

/// Transforms, clips, and rasterizes a single 3D triangle into `rt`.
pub fn draw_triangle(
    rt: &mut RenderTarget,
    state: &PipelineState,
    texture: Option<&Texture2D>,
    verts: &[Vertex; 3],
) {
    let vp_mat = state.projection.mul(&state.view);
    let mut clip_tri = [ClipVertex {
        clip: Vec4::ZERO,
        world_pos: Vec3::ZERO,
        normal: Vec3::new(0.0, 0.0, 1.0),
        color: Vec4::ONE,
        uv: Vec2::new(0.0, 0.0),
    }; 3];

    for i in 0..3 {
        let v = verts[i];
        let world_pos = state.model.transform_point(v.position);
        let normal = state.model.transform_normal(v.normal).normalize();
        let clip = vp_mat.transform_vec4(world_pos.extend(1.0));
        clip_tri[i] = ClipVertex {
            clip,
            world_pos,
            normal,
            color: v.color,
            uv: v.uv,
        };
    }

    let (clipped, count) = clip_near_plane(clip_tri);
    if count < 3 {
        return;
    }

    let s0 = to_screen_vertex(clipped[0], rt);
    for i in 1..(count - 1) {
        let s1 = to_screen_vertex(clipped[i], rt);
        let s2 = to_screen_vertex(clipped[i + 1], rt);
        rasterize_screen_triangle(rt, state, texture, s0, s1, s2);
    }
}

/// Draws a triangle list from a vertex slice.
pub fn draw_triangles(
    rt: &mut RenderTarget,
    state: &PipelineState,
    texture: Option<&Texture2D>,
    vertices: &[Vertex],
) {
    let mut i = 0;
    while i + 2 < vertices.len() {
        draw_triangle(rt, state, texture, &[vertices[i], vertices[i + 1], vertices[i + 2]]);
        i += 3;
    }
}

/// Draws an indexed triangle list from vertex and index slices.
pub fn draw_indexed_triangles(
    rt: &mut RenderTarget,
    state: &PipelineState,
    texture: Option<&Texture2D>,
    vertices: &[Vertex],
    indices: &[u32],
    base_vertex: i32,
) {
    let mut i = 0;
    while i + 2 < indices.len() {
        let i0 = (indices[i] as i32).wrapping_add(base_vertex) as usize;
        let i1 = (indices[i + 1] as i32).wrapping_add(base_vertex) as usize;
        let i2 = (indices[i + 2] as i32).wrapping_add(base_vertex) as usize;
        if i0 < vertices.len() && i1 < vertices.len() && i2 < vertices.len() {
            draw_triangle(rt, state, texture, &[vertices[i0], vertices[i1], vertices[i2]]);
        }
        i += 3;
    }
}
