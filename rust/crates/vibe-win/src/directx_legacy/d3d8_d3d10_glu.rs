//! Legacy Direct3D 8 (`d3d8.dll`), Direct3D 10 (`d3d10.dll`), and OpenGL
//! Utility Library (`glu32.dll`).
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::BTreeMap;
use std::fmt;

// ============================================================================
// Common math helpers
// ============================================================================

/// 4x4 row-major matrix used by Direct3D 8 and Direct3D 10.
///
/// Row-vector convention: `v' = v * M`, where element `(row, col)` is stored
/// at `m[row * 4 + col]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat4 {
    pub m: [f32; 16],
}

impl Default for Mat4 {
    fn default() -> Self {
        Self::identity()
    }
}

impl Mat4 {
    pub const fn identity() -> Self {
        Self {
            m: [
                1.0, 0.0, 0.0, 0.0, //
                0.0, 1.0, 0.0, 0.0, //
                0.0, 0.0, 1.0, 0.0, //
                0.0, 0.0, 0.0, 1.0,
            ],
        }
    }

    pub const fn from_rows(m: [f32; 16]) -> Self {
        Self { m }
    }

    pub fn translation(tx: f32, ty: f32, tz: f32) -> Self {
        Self {
            m: [
                1.0, 0.0, 0.0, 0.0, //
                0.0, 1.0, 0.0, 0.0, //
                0.0, 0.0, 1.0, 0.0, //
                tx, ty, tz, 1.0,
            ],
        }
    }

    pub fn scaling(sx: f32, sy: f32, sz: f32) -> Self {
        Self {
            m: [
                sx, 0.0, 0.0, 0.0, //
                0.0, sy, 0.0, 0.0, //
                0.0, 0.0, sz, 0.0, //
                0.0, 0.0, 0.0, 1.0,
            ],
        }
    }

    pub fn rotation_z(radians: f32) -> Self {
        let (s, c) = radians.sin_cos();
        Self {
            m: [
                c, s, 0.0, 0.0, //
                -s, c, 0.0, 0.0, //
                0.0, 0.0, 1.0, 0.0, //
                0.0, 0.0, 0.0, 1.0,
            ],
        }
    }

    /// Left-handed Direct3D perspective projection matrix (`z` in `[0, 1]`).
    pub fn perspective_fov_lh(fov_y_rad: f32, aspect: f32, zn: f32, zf: f32) -> Self {
        let y_scale = 1.0 / (fov_y_rad * 0.5).tan();
        let x_scale = y_scale / aspect;
        let q = zf / (zf - zn);
        Self {
            m: [
                x_scale, 0.0, 0.0, 0.0, //
                0.0, y_scale, 0.0, 0.0, //
                0.0, 0.0, q, 1.0, //
                0.0, 0.0, -zn * q, 0.0,
            ],
        }
    }

    /// Left-handed Direct3D look-at view matrix.
    pub fn look_at_lh(eye: [f32; 3], at: [f32; 3], up: [f32; 3]) -> Self {
        let zaxis = normalize3([at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]]);
        let xaxis = normalize3(cross3(up, zaxis));
        let yaxis = cross3(zaxis, xaxis);
        Self {
            m: [
                xaxis[0],
                yaxis[0],
                zaxis[0],
                0.0,
                xaxis[1],
                yaxis[1],
                zaxis[1],
                0.0,
                xaxis[2],
                yaxis[2],
                zaxis[2],
                0.0,
                -dot3(xaxis, eye),
                -dot3(yaxis, eye),
                -dot3(zaxis, eye),
                1.0,
            ],
        }
    }

    pub fn mul(self, rhs: Self) -> Self {
        let mut out = [0.0f32; 16];
        for r in 0..4 {
            for c in 0..4 {
                let mut sum = 0.0f32;
                for k in 0..4 {
                    sum += self.m[r * 4 + k] * rhs.m[k * 4 + c];
                }
                out[r * 4 + c] = sum;
            }
        }
        Self { m: out }
    }

    pub fn transform_vec4(self, v: [f32; 4]) -> [f32; 4] {
        let mut out = [0.0f32; 4];
        for c in 0..4 {
            out[c] = v[0] * self.m[c]
                + v[1] * self.m[4 + c]
                + v[2] * self.m[8 + c]
                + v[3] * self.m[12 + c];
        }
        out
    }

    pub fn transform_normal(self, n: [f32; 3]) -> [f32; 3] {
        normalize3([
            n[0] * self.m[0] + n[1] * self.m[4] + n[2] * self.m[8],
            n[0] * self.m[1] + n[1] * self.m[5] + n[2] * self.m[9],
            n[0] * self.m[2] + n[1] * self.m[6] + n[2] * self.m[10],
        ])
    }
}

fn dot3(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize3(v: [f32; 3]) -> [f32; 3] {
    let len = dot3(v, v).sqrt();
    if len > 1e-12 {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        [0.0, 0.0, 0.0]
    }
}

fn read_f32_le(bytes: &[u8], offset: usize) -> Option<f32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn argb_to_rgba_f32(argb: u32) -> [f32; 4] {
    let a = ((argb >> 24) & 0xFF) as f32 / 255.0;
    let r = ((argb >> 16) & 0xFF) as f32 / 255.0;
    let g = ((argb >> 8) & 0xFF) as f32 / 255.0;
    let b = (argb & 0xFF) as f32 / 255.0;
    [r, g, b, a]
}

fn rgba_f32_to_u8(c: [f32; 4]) -> [u8; 4] {
    [
        (c[0].clamp(0.0, 1.0) * 255.0).round() as u8,
        (c[1].clamp(0.0, 1.0) * 255.0).round() as u8,
        (c[2].clamp(0.0, 1.0) * 255.0).round() as u8,
        (c[3].clamp(0.0, 1.0) * 255.0).round() as u8,
    ]
}

fn blend_pixel(dst: [u8; 4], src: [u8; 4], alpha_blend: bool) -> [u8; 4] {
    if !alpha_blend {
        return src;
    }
    let sa = src[3] as f32 / 255.0;
    let inv = 1.0 - sa;
    [
        (src[0] as f32 * sa + dst[0] as f32 * inv).round() as u8,
        (src[1] as f32 * sa + dst[1] as f32 * inv).round() as u8,
        (src[2] as f32 * sa + dst[2] as f32 * inv).round() as u8,
        (src[3] as f32 + dst[3] as f32 * inv).clamp(0.0, 255.0).round() as u8,
    ]
}

// ============================================================================
// Direct3D 8 (`d3d8.dll`)
// ============================================================================

pub const D3DFVF_XYZ: u32 = 0x0002;
pub const D3DFVF_XYZRHW: u32 = 0x0004;
pub const D3DFVF_NORMAL: u32 = 0x0010;
pub const D3DFVF_DIFFUSE: u32 = 0x0040;
pub const D3DFVF_SPECULAR: u32 = 0x0080;
pub const D3DFVF_TEX0: u32 = 0x0000;
pub const D3DFVF_TEX1: u32 = 0x0100;
pub const D3DFVF_TEX2: u32 = 0x0200;
pub const D3DFVF_TEX3: u32 = 0x0300;
pub const D3DFVF_TEX4: u32 = 0x0400;
pub const D3DFVF_TEXCOUNT_MASK: u32 = 0x0F00;
pub const D3DFVF_TEXCOUNT_SHIFT: u32 = 8;

pub const D3DCLEAR_TARGET: u32 = 0x0000_0001;
pub const D3DCLEAR_ZBUFFER: u32 = 0x0000_0002;
pub const D3DCLEAR_STENCIL: u32 = 0x0000_0004;

pub const D3DCULL_NONE: u32 = 1;
pub const D3DCULL_CW: u32 = 2;
pub const D3DCULL_CCW: u32 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum D3D8Error {
    InvalidArgument(&'static str),
    NotInScene,
    AlreadyInScene,
    InvalidHandle(u32),
    MatrixStackUnderflow,
    MissingStreamSource,
    MissingIndexBuffer,
    BufferOutOfBounds,
}

impl fmt::Display for D3D8Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "D3D8 invalid argument: {msg}"),
            Self::NotInScene => write!(f, "D3D8 draw called outside BeginScene/EndScene"),
            Self::AlreadyInScene => write!(f, "D3D8 BeginScene called while already in scene"),
            Self::InvalidHandle(id) => write!(f, "D3D8 invalid resource handle {id}"),
            Self::MatrixStackUnderflow => write!(f, "D3D8 matrix stack underflow"),
            Self::MissingStreamSource => write!(f, "D3D8 stream source 0 not bound"),
            Self::MissingIndexBuffer => write!(f, "D3D8 index buffer not bound"),
            Self::BufferOutOfBounds => write!(f, "D3D8 vertex or index buffer out of bounds"),
        }
    }
}

/// Decoded byte offsets for a D3D8 Flexible Vertex Format (FVF).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FvfLayout {
    pub fvf: u32,
    pub stride: usize,
    pub pos_offset: Option<usize>,
    pub has_rhw: bool,
    pub normal_offset: Option<usize>,
    pub diffuse_offset: Option<usize>,
    pub specular_offset: Option<usize>,
    pub tex_offset: Option<usize>,
    pub tex_count: usize,
}

impl FvfLayout {
    pub fn from_fvf(fvf: u32) -> Self {
        let mut offset = 0usize;
        let mut pos_offset = None;
        let mut has_rhw = false;

        if (fvf & D3DFVF_XYZRHW) == D3DFVF_XYZRHW {
            pos_offset = Some(offset);
            has_rhw = true;
            offset += 16;
        } else if (fvf & D3DFVF_XYZ) == D3DFVF_XYZ {
            pos_offset = Some(offset);
            offset += 12;
        }

        let normal_offset = if (fvf & D3DFVF_NORMAL) != 0 {
            let off = offset;
            offset += 12;
            Some(off)
        } else {
            None
        };

        let diffuse_offset = if (fvf & D3DFVF_DIFFUSE) != 0 {
            let off = offset;
            offset += 4;
            Some(off)
        } else {
            None
        };

        let specular_offset = if (fvf & D3DFVF_SPECULAR) != 0 {
            let off = offset;
            offset += 4;
            Some(off)
        } else {
            None
        };

        let tex_count = ((fvf & D3DFVF_TEXCOUNT_MASK) >> D3DFVF_TEXCOUNT_SHIFT) as usize;
        let tex_offset = if tex_count > 0 {
            let off = offset;
            offset += tex_count * 8;
            Some(off)
        } else {
            None
        };

        Self {
            fvf,
            stride: offset,
            pos_offset,
            has_rhw,
            normal_offset,
            diffuse_offset,
            specular_offset,
            tex_offset,
            tex_count,
        }
    }
}

/// Returns the byte stride for a D3D8 FVF bitmask.
pub fn fvf_vertex_size(fvf: u32) -> usize {
    FvfLayout::from_fvf(fvf).stride
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum D3D8TransformState {
    World,
    View,
    Projection,
    Texture0,
    Texture1,
    Texture2,
    Texture3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum D3D8RenderState {
    ZEnable,
    FillMode,
    ShadeMode,
    ZWriteEnable,
    AlphaTestEnable,
    SrcBlend,
    DestBlend,
    CullMode,
    ZFunc,
    AlphaBlendEnable,
    FogEnable,
    Lighting,
    Ambient,
    ColorVertex,
    NormalizeNormals,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3D8PrimitiveType {
    PointList,
    LineList,
    LineStrip,
    TriangleList,
    TriangleStrip,
    TriangleFan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3D8IndexFormat {
    Index16,
    Index32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3D8Viewport {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub min_z: f32,
    pub max_z: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3D8Light {
    pub direction: [f32; 3],
    pub diffuse: [f32; 4],
    pub ambient: [f32; 4],
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3D8Material {
    pub diffuse: [f32; 4],
    pub ambient: [f32; 4],
    pub emissive: [f32; 4],
}

impl Default for D3D8Material {
    fn default() -> Self {
        Self {
            diffuse: [1.0, 1.0, 1.0, 1.0],
            ambient: [1.0, 1.0, 1.0, 1.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
        }
    }
}

#[derive(Debug, Clone)]
pub struct D3D8VertexBuffer {
    pub id: u32,
    pub fvf: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct D3D8IndexBuffer {
    pub id: u32,
    pub format: D3D8IndexFormat,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
struct D3D8StreamBinding {
    vb_id: u32,
    stride: usize,
}

/// Software-rasterizing Direct3D 8 device (`d3d8.dll`) with fixed-function
/// T&L matrix stacks, FVF vertex formats, render states, and vertex/index
/// buffers.
pub struct D3D8Device {
    width: u32,
    height: u32,
    back_buffer: Vec<u8>,
    front_buffer: Vec<u8>,
    depth_buffer: Vec<f32>,
    in_scene: bool,
    present_count: u64,
    draw_calls: u64,
    viewport: D3D8Viewport,
    active_fvf: u32,
    transforms: BTreeMap<D3D8TransformState, Vec<Mat4>>,
    render_states: BTreeMap<D3D8RenderState, u32>,
    lights: BTreeMap<u32, D3D8Light>,
    material: D3D8Material,
    next_id: u32,
    vertex_buffers: BTreeMap<u32, D3D8VertexBuffer>,
    index_buffers: BTreeMap<u32, D3D8IndexBuffer>,
    streams: BTreeMap<u32, D3D8StreamBinding>,
    active_ib: Option<(u32, i32)>,
}

impl D3D8Device {
    pub fn new(width: u32, height: u32) -> Result<Self, D3D8Error> {
        if width == 0 || height == 0 {
            return Err(D3D8Error::InvalidArgument("framebuffer dimensions must be non-zero"));
        }
        let pixel_count = (width as usize) * (height as usize);
        let mut transforms = BTreeMap::new();
        for state in [
            D3D8TransformState::World,
            D3D8TransformState::View,
            D3D8TransformState::Projection,
            D3D8TransformState::Texture0,
            D3D8TransformState::Texture1,
            D3D8TransformState::Texture2,
            D3D8TransformState::Texture3,
        ] {
            transforms.insert(state, vec![Mat4::identity()]);
        }

        let mut render_states = BTreeMap::new();
        render_states.insert(D3D8RenderState::ZEnable, 1);
        render_states.insert(D3D8RenderState::ZWriteEnable, 1);
        render_states.insert(D3D8RenderState::CullMode, D3DCULL_CCW);
        render_states.insert(D3D8RenderState::AlphaBlendEnable, 0);
        render_states.insert(D3D8RenderState::Lighting, 0);
        render_states.insert(D3D8RenderState::Ambient, 0xFF20_2020);
        render_states.insert(D3D8RenderState::ColorVertex, 1);

        Ok(Self {
            width,
            height,
            back_buffer: vec![0u8; pixel_count * 4],
            front_buffer: vec![0u8; pixel_count * 4],
            depth_buffer: vec![1.0f32; pixel_count],
            in_scene: false,
            present_count: 0,
            draw_calls: 0,
            viewport: D3D8Viewport {
                x: 0,
                y: 0,
                width,
                height,
                min_z: 0.0,
                max_z: 1.0,
            },
            active_fvf: 0,
            transforms,
            render_states,
            lights: BTreeMap::new(),
            material: D3D8Material::default(),
            next_id: 1,
            vertex_buffers: BTreeMap::new(),
            index_buffers: BTreeMap::new(),
            streams: BTreeMap::new(),
            active_ib: None,
        })
    }

    pub fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    pub fn present_count(&self) -> u64 {
        self.present_count
    }

    pub fn draw_calls(&self) -> u64 {
        self.draw_calls
    }

    pub fn front_buffer(&self) -> &[u8] {
        &self.front_buffer
    }

    pub fn back_buffer(&self) -> &[u8] {
        &self.back_buffer
    }

    pub fn set_viewport(&mut self, viewport: D3D8Viewport) {
        self.viewport = viewport;
    }

    pub fn viewport(&self) -> D3D8Viewport {
        self.viewport
    }

    pub fn set_render_state(&mut self, state: D3D8RenderState, value: u32) {
        self.render_states.insert(state, value);
    }

    pub fn get_render_state(&self, state: D3D8RenderState) -> u32 {
        self.render_states.get(&state).copied().unwrap_or(0)
    }

    pub fn set_transform(&mut self, state: D3D8TransformState, mat: Mat4) {
        let stack = self
            .transforms
            .entry(state)
            .or_insert_with(|| vec![Mat4::identity()]);
        if let Some(top) = stack.last_mut() {
            *top = mat;
        } else {
            stack.push(mat);
        }
    }

    pub fn get_transform(&self, state: D3D8TransformState) -> Mat4 {
        self.transforms
            .get(&state)
            .and_then(|s| s.last().copied())
            .unwrap_or_else(Mat4::identity)
    }

    pub fn multiply_transform(&mut self, state: D3D8TransformState, mat: Mat4) {
        let cur = self.get_transform(state);
        self.set_transform(state, mat.mul(cur));
    }

    pub fn push_matrix(&mut self, state: D3D8TransformState) {
        let cur = self.get_transform(state);
        self.transforms
            .entry(state)
            .or_insert_with(|| vec![Mat4::identity()])
            .push(cur);
    }

    pub fn pop_matrix(&mut self, state: D3D8TransformState) -> Result<Mat4, D3D8Error> {
        let stack = self
            .transforms
            .get_mut(&state)
            .ok_or(D3D8Error::MatrixStackUnderflow)?;
        if stack.len() <= 1 {
            return Err(D3D8Error::MatrixStackUnderflow);
        }
        let popped = stack.pop().ok_or(D3D8Error::MatrixStackUnderflow)?;
        Ok(popped)
    }

    pub fn set_light(&mut self, index: u32, light: D3D8Light) {
        self.lights.insert(index, light);
    }

    pub fn light_enable(&mut self, index: u32, enable: bool) {
        if let Some(light) = self.lights.get_mut(&index) {
            light.enabled = enable;
        }
    }

    pub fn set_material(&mut self, material: D3D8Material) {
        self.material = material;
    }

    pub fn create_vertex_buffer(&mut self, length: usize, fvf: u32) -> Result<u32, D3D8Error> {
        if length == 0 {
            return Err(D3D8Error::InvalidArgument("vertex buffer length must be > 0"));
        }
        let id = self.next_id;
        self.next_id += 1;
        self.vertex_buffers.insert(
            id,
            D3D8VertexBuffer {
                id,
                fvf,
                data: vec![0u8; length],
            },
        );
        Ok(id)
    }

    pub fn write_vertex_buffer(
        &mut self,
        vb_id: u32,
        offset: usize,
        bytes: &[u8],
    ) -> Result<(), D3D8Error> {
        let vb = self
            .vertex_buffers
            .get_mut(&vb_id)
            .ok_or(D3D8Error::InvalidHandle(vb_id))?;
        let end = offset
            .checked_add(bytes.len())
            .ok_or(D3D8Error::BufferOutOfBounds)?;
        if end > vb.data.len() {
            return Err(D3D8Error::BufferOutOfBounds);
        }
        vb.data[offset..end].copy_from_slice(bytes);
        Ok(())
    }

    pub fn create_index_buffer(
        &mut self,
        length: usize,
        format: D3D8IndexFormat,
    ) -> Result<u32, D3D8Error> {
        if length == 0 {
            return Err(D3D8Error::InvalidArgument("index buffer length must be > 0"));
        }
        let id = self.next_id;
        self.next_id += 1;
        self.index_buffers.insert(
            id,
            D3D8IndexBuffer {
                id,
                format,
                data: vec![0u8; length],
            },
        );
        Ok(id)
    }

    pub fn write_index_buffer(
        &mut self,
        ib_id: u32,
        offset: usize,
        bytes: &[u8],
    ) -> Result<(), D3D8Error> {
        let ib = self
            .index_buffers
            .get_mut(&ib_id)
            .ok_or(D3D8Error::InvalidHandle(ib_id))?;
        let end = offset
            .checked_add(bytes.len())
            .ok_or(D3D8Error::BufferOutOfBounds)?;
        if end > ib.data.len() {
            return Err(D3D8Error::BufferOutOfBounds);
        }
        ib.data[offset..end].copy_from_slice(bytes);
        Ok(())
    }

    pub fn set_vertex_shader(&mut self, fvf: u32) {
        self.active_fvf = fvf;
    }

    pub fn set_stream_source(
        &mut self,
        stream_number: u32,
        vb_id: u32,
        stride: usize,
    ) -> Result<(), D3D8Error> {
        if !self.vertex_buffers.contains_key(&vb_id) {
            return Err(D3D8Error::InvalidHandle(vb_id));
        }
        self.streams
            .insert(stream_number, D3D8StreamBinding { vb_id, stride });
        Ok(())
    }

    pub fn set_indices(&mut self, ib_id: u32, base_vertex_index: i32) -> Result<(), D3D8Error> {
        if !self.index_buffers.contains_key(&ib_id) {
            return Err(D3D8Error::InvalidHandle(ib_id));
        }
        self.active_ib = Some((ib_id, base_vertex_index));
        Ok(())
    }

    pub fn clear(&mut self, flags: u32, argb: u32, z: f32, _stencil: u32) {
        if (flags & D3DCLEAR_TARGET) != 0 {
            let rgba = rgba_f32_to_u8(argb_to_rgba_f32(argb));
            for px in self.back_buffer.chunks_exact_mut(4) {
                px.copy_from_slice(&rgba);
            }
        }
        if (flags & D3DCLEAR_ZBUFFER) != 0 {
            let z_clamped = z.clamp(0.0, 1.0);
            for d in &mut self.depth_buffer {
                *d = z_clamped;
            }
        }
    }

    pub fn begin_scene(&mut self) -> Result<(), D3D8Error> {
        if self.in_scene {
            return Err(D3D8Error::AlreadyInScene);
        }
        self.in_scene = true;
        Ok(())
    }

    pub fn end_scene(&mut self) -> Result<(), D3D8Error> {
        if !self.in_scene {
            return Err(D3D8Error::NotInScene);
        }
        self.in_scene = false;
        Ok(())
    }

    pub fn draw_primitive(
        &mut self,
        prim_type: D3D8PrimitiveType,
        start_vertex: u32,
        primitive_count: u32,
    ) -> Result<(), D3D8Error> {
        if !self.in_scene {
            return Err(D3D8Error::NotInScene);
        }
        let vertex_count = primitive_vertex_count(prim_type, primitive_count);
        if vertex_count == 0 {
            return Ok(());
        }
        let indices: Vec<u32> = (start_vertex..start_vertex + vertex_count as u32).collect();
        self.draw_resolved(prim_type, &indices)
    }

    pub fn draw_indexed_primitive(
        &mut self,
        prim_type: D3D8PrimitiveType,
        start_index: u32,
        primitive_count: u32,
    ) -> Result<(), D3D8Error> {
        if !self.in_scene {
            return Err(D3D8Error::NotInScene);
        }
        let (ib_id, base_vertex) = self.active_ib.ok_or(D3D8Error::MissingIndexBuffer)?;
        let ib = self
            .index_buffers
            .get(&ib_id)
            .ok_or(D3D8Error::InvalidHandle(ib_id))?;
        let index_count = primitive_vertex_count(prim_type, primitive_count);
        if index_count == 0 {
            return Ok(());
        }
        let mut indices = Vec::with_capacity(index_count);
        for i in 0..index_count {
            let idx_pos = start_index as usize + i;
            let raw = match ib.format {
                D3D8IndexFormat::Index16 => {
                    read_u16_le(&ib.data, idx_pos * 2).ok_or(D3D8Error::BufferOutOfBounds)? as i64
                }
                D3D8IndexFormat::Index32 => {
                    read_u32_le(&ib.data, idx_pos * 4).ok_or(D3D8Error::BufferOutOfBounds)? as i64
                }
            };
            let resolved = raw + base_vertex as i64;
            if resolved < 0 {
                return Err(D3D8Error::BufferOutOfBounds);
            }
            indices.push(resolved as u32);
        }
        self.draw_resolved(prim_type, &indices)
    }

    pub fn present(&mut self) -> &[u8] {
        self.front_buffer.copy_from_slice(&self.back_buffer);
        self.present_count += 1;
        &self.front_buffer
    }

    fn draw_resolved(
        &mut self,
        prim_type: D3D8PrimitiveType,
        indices: &[u32],
    ) -> Result<(), D3D8Error> {
        let binding = *self
            .streams
            .get(&0)
            .ok_or(D3D8Error::MissingStreamSource)?;
        let vb = self
            .vertex_buffers
            .get(&binding.vb_id)
            .ok_or(D3D8Error::InvalidHandle(binding.vb_id))?;
        let fvf = if self.active_fvf != 0 {
            self.active_fvf
        } else {
            vb.fvf
        };
        let layout = FvfLayout::from_fvf(fvf);
        let stride = if binding.stride > 0 {
            binding.stride
        } else {
            layout.stride
        };
        if stride == 0 || layout.pos_offset.is_none() {
            return Err(D3D8Error::InvalidArgument("invalid FVF or zero stride"));
        }

        let world = self.get_transform(D3D8TransformState::World);
        let view = self.get_transform(D3D8TransformState::View);
        let proj = self.get_transform(D3D8TransformState::Projection);
        let wvp = world.mul(view).mul(proj);
        let lighting_enabled = self.get_render_state(D3D8RenderState::Lighting) != 0;
        let ambient_col = argb_to_rgba_f32(self.get_render_state(D3D8RenderState::Ambient));
        let cull_mode = self.get_render_state(D3D8RenderState::CullMode);
        let z_enable = self.get_render_state(D3D8RenderState::ZEnable) != 0;
        let z_write = self.get_render_state(D3D8RenderState::ZWriteEnable) != 0;
        let alpha_blend = self.get_render_state(D3D8RenderState::AlphaBlendEnable) != 0;

        let mut verts = Vec::with_capacity(indices.len());
        for &idx in indices {
            let base = (idx as usize)
                .checked_mul(stride)
                .ok_or(D3D8Error::BufferOutOfBounds)?;
            let pos_off = base + layout.pos_offset.unwrap();
            let px = read_f32_le(&vb.data, pos_off).ok_or(D3D8Error::BufferOutOfBounds)?;
            let py = read_f32_le(&vb.data, pos_off + 4).ok_or(D3D8Error::BufferOutOfBounds)?;
            let pz = read_f32_le(&vb.data, pos_off + 8).ok_or(D3D8Error::BufferOutOfBounds)?;

            let screen_pos = if layout.has_rhw {
                [px, py, pz.clamp(0.0, 1.0)]
            } else {
                let clip = wvp.transform_vec4([px, py, pz, 1.0]);
                let inv_w = if clip[3].abs() > 1e-6 {
                    1.0 / clip[3]
                } else {
                    1.0
                };
                let ndc_x = clip[0] * inv_w;
                let ndc_y = clip[1] * inv_w;
                let ndc_z = clip[2] * inv_w;
                [
                    self.viewport.x as f32 + (ndc_x + 1.0) * 0.5 * self.viewport.width as f32,
                    self.viewport.y as f32 + (1.0 - ndc_y) * 0.5 * self.viewport.height as f32,
                    self.viewport.min_z + ndc_z * (self.viewport.max_z - self.viewport.min_z),
                ]
            };

            let mut color = if let Some(doff) = layout.diffuse_offset {
                let argb = read_u32_le(&vb.data, base + doff).ok_or(D3D8Error::BufferOutOfBounds)?;
                argb_to_rgba_f32(argb)
            } else {
                self.material.diffuse
            };

            if lighting_enabled && !layout.has_rhw {
                let normal = if let Some(noff) = layout.normal_offset {
                    let nx = read_f32_le(&vb.data, base + noff).unwrap_or(0.0);
                    let ny = read_f32_le(&vb.data, base + noff + 4).unwrap_or(0.0);
                    let nz = read_f32_le(&vb.data, base + noff + 8).unwrap_or(1.0);
                    world.transform_normal([nx, ny, nz])
                } else {
                    [0.0, 0.0, -1.0]
                };

                let mut accum = [
                    self.material.emissive[0] + self.material.ambient[0] * ambient_col[0],
                    self.material.emissive[1] + self.material.ambient[1] * ambient_col[1],
                    self.material.emissive[2] + self.material.ambient[2] * ambient_col[2],
                    self.material.diffuse[3],
                ];
                for light in self.lights.values() {
                    if !light.enabled {
                        continue;
                    }
                    let ldir = normalize3([
                        -light.direction[0],
                        -light.direction[1],
                        -light.direction[2],
                    ]);
                    let ndotl = dot3(normal, ldir).max(0.0);
                    for c in 0..3 {
                        accum[c] += self.material.ambient[c] * light.ambient[c]
                            + self.material.diffuse[c] * light.diffuse[c] * ndotl;
                    }
                }
                color = [
                    accum[0].clamp(0.0, 1.0),
                    accum[1].clamp(0.0, 1.0),
                    accum[2].clamp(0.0, 1.0),
                    accum[3].clamp(0.0, 1.0),
                ];
            }

            verts.push(ScreenVertex {
                x: screen_pos[0],
                y: screen_pos[1],
                z: screen_pos[2],
                color,
            });
        }

        let target = RasterTarget {
            width: self.width,
            height: self.height,
            color: &mut self.back_buffer,
            depth: Some(&mut self.depth_buffer),
            scissor: None,
            z_enable,
            z_write,
            alpha_blend,
        };
        rasterize_primitives(prim_type, &verts, cull_mode, target);
        self.draw_calls += 1;
        Ok(())
    }
}

fn primitive_vertex_count(prim_type: D3D8PrimitiveType, count: u32) -> usize {
    let c = count as usize;
    if c == 0 {
        return 0;
    }
    match prim_type {
        D3D8PrimitiveType::PointList => c,
        D3D8PrimitiveType::LineList => c * 2,
        D3D8PrimitiveType::LineStrip => c + 1,
        D3D8PrimitiveType::TriangleList => c * 3,
        D3D8PrimitiveType::TriangleStrip | D3D8PrimitiveType::TriangleFan => c + 2,
    }
}

#[derive(Debug, Clone, Copy)]
struct ScreenVertex {
    x: f32,
    y: f32,
    z: f32,
    color: [f32; 4],
}

struct RasterTarget<'a> {
    width: u32,
    height: u32,
    color: &'a mut [u8],
    depth: Option<&'a mut [f32]>,
    scissor: Option<[i32; 4]>,
    z_enable: bool,
    z_write: bool,
    alpha_blend: bool,
}

impl<'a> RasterTarget<'a> {
    fn plot(&mut self, x: i32, y: i32, z: f32, color: [f32; 4]) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        if let Some([sx0, sy0, sx1, sy1]) = self.scissor
            && (x < sx0 || y < sy0 || x >= sx1 || y >= sy1)
        {
            return;
        }
        let idx = (y as usize) * (self.width as usize) + (x as usize);
        if self.z_enable
            && let Some(ref mut db) = self.depth
        {
            if z > db[idx] {
                return;
            }
            if self.z_write {
                db[idx] = z;
            }
        }
        let off = idx * 4;
        let dst = [
            self.color[off],
            self.color[off + 1],
            self.color[off + 2],
            self.color[off + 3],
        ];
        let src = rgba_f32_to_u8(color);
        let blended = blend_pixel(dst, src, self.alpha_blend);
        self.color[off..off + 4].copy_from_slice(&blended);
    }

    fn draw_line(&mut self, v0: ScreenVertex, v1: ScreenVertex) {
        let dx = v1.x - v0.x;
        let dy = v1.y - v0.y;
        let steps = dx.abs().max(dy.abs()).ceil().max(1.0) as i32;
        for s in 0..=steps {
            let t = s as f32 / steps as f32;
            let x = (v0.x + dx * t).round() as i32;
            let y = (v0.y + dy * t).round() as i32;
            let z = v0.z + (v1.z - v0.z) * t;
            let c = [
                v0.color[0] + (v1.color[0] - v0.color[0]) * t,
                v0.color[1] + (v1.color[1] - v0.color[1]) * t,
                v0.color[2] + (v1.color[2] - v0.color[2]) * t,
                v0.color[3] + (v1.color[3] - v0.color[3]) * t,
            ];
            self.plot(x, y, z, c);
        }
    }

    fn draw_triangle(&mut self, v0: ScreenVertex, v1: ScreenVertex, v2: ScreenVertex, cull: u32) {
        let area = edge_fn(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
        if area.abs() < 1e-6 {
            return;
        }
        // In screen space (+X right, +Y down), positive area is clockwise.
        if cull == D3DCULL_CW && area > 0.0 {
            return;
        }
        if cull == D3DCULL_CCW && area < 0.0 {
            return;
        }
        let min_x = v0.x.min(v1.x).min(v2.x).floor().max(0.0) as i32;
        let max_x = v0
            .x
            .max(v1.x)
            .max(v2.x)
            .ceil()
            .min(self.width as f32 - 1.0) as i32;
        let min_y = v0.y.min(v1.y).min(v2.y).floor().max(0.0) as i32;
        let max_y = v0
            .y
            .max(v1.y)
            .max(v2.y)
            .ceil()
            .min(self.height as f32 - 1.0) as i32;

        let sign = if area > 0.0 { 1.0 } else { -1.0 };
        let inv_area = 1.0 / area;

        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let px = x as f32 + 0.5;
                let py = y as f32 + 0.5;
                let w0 = edge_fn(v1.x, v1.y, v2.x, v2.y, px, py);
                let w1 = edge_fn(v2.x, v2.y, v0.x, v0.y, px, py);
                let w2 = edge_fn(v0.x, v0.y, v1.x, v1.y, px, py);
                if w0 * sign >= 0.0 && w1 * sign >= 0.0 && w2 * sign >= 0.0 {
                    let b0 = w0 * inv_area;
                    let b1 = w1 * inv_area;
                    let b2 = w2 * inv_area;
                    let z = b0 * v0.z + b1 * v1.z + b2 * v2.z;
                    let c = [
                        b0 * v0.color[0] + b1 * v1.color[0] + b2 * v2.color[0],
                        b0 * v0.color[1] + b1 * v1.color[1] + b2 * v2.color[1],
                        b0 * v0.color[2] + b1 * v1.color[2] + b2 * v2.color[2],
                        b0 * v0.color[3] + b1 * v1.color[3] + b2 * v2.color[3],
                    ];
                    self.plot(x, y, z, c);
                }
            }
        }
    }
}

fn edge_fn(ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32) -> f32 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

fn rasterize_primitives(
    prim_type: D3D8PrimitiveType,
    verts: &[ScreenVertex],
    cull: u32,
    mut target: RasterTarget<'_>,
) {
    match prim_type {
        D3D8PrimitiveType::PointList => {
            for &v in verts {
                target.plot(v.x.round() as i32, v.y.round() as i32, v.z, v.color);
            }
        }
        D3D8PrimitiveType::LineList => {
            for pair in verts.chunks_exact(2) {
                target.draw_line(pair[0], pair[1]);
            }
        }
        D3D8PrimitiveType::LineStrip => {
            for pair in verts.windows(2) {
                target.draw_line(pair[0], pair[1]);
            }
        }
        D3D8PrimitiveType::TriangleList => {
            for tri in verts.chunks_exact(3) {
                target.draw_triangle(tri[0], tri[1], tri[2], cull);
            }
        }
        D3D8PrimitiveType::TriangleStrip => {
            for i in 0..verts.len().saturating_sub(2) {
                if i % 2 == 0 {
                    target.draw_triangle(verts[i], verts[i + 1], verts[i + 2], cull);
                } else {
                    target.draw_triangle(verts[i + 1], verts[i], verts[i + 2], cull);
                }
            }
        }
        D3D8PrimitiveType::TriangleFan => {
            for i in 1..verts.len().saturating_sub(1) {
                target.draw_triangle(verts[0], verts[i], verts[i + 1], cull);
            }
        }
    }
}

// ============================================================================
// Direct3D 10 (`d3d10.dll`)
// ============================================================================

pub const D3D10_BIND_VERTEX_BUFFER: u32 = 0x0001;
pub const D3D10_BIND_INDEX_BUFFER: u32 = 0x0002;
pub const D3D10_BIND_CONSTANT_BUFFER: u32 = 0x0004;
pub const D3D10_BIND_SHADER_RESOURCE: u32 = 0x0008;
pub const D3D10_BIND_RENDER_TARGET: u32 = 0x0020;
pub const D3D10_BIND_DEPTH_STENCIL: u32 = 0x0040;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum D3D10Error {
    InvalidArgument(&'static str),
    InvalidHandle(u32),
    MissingInputLayout,
    MissingVertexBuffer,
    MissingIndexBuffer,
    MissingRenderTarget,
    BufferOutOfBounds,
}

impl fmt::Display for D3D10Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "D3D10 invalid argument: {msg}"),
            Self::InvalidHandle(id) => write!(f, "D3D10 invalid object handle {id}"),
            Self::MissingInputLayout => write!(f, "D3D10 input layout not bound"),
            Self::MissingVertexBuffer => write!(f, "D3D10 vertex buffer not bound"),
            Self::MissingIndexBuffer => write!(f, "D3D10 index buffer not bound"),
            Self::MissingRenderTarget => write!(f, "D3D10 render target view not bound"),
            Self::BufferOutOfBounds => write!(f, "D3D10 buffer access out of bounds"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3D10Format {
    R32G32Float,
    R32G32B32Float,
    R32G32B32A32Float,
    R8G8B8A8Unorm,
    R16Uint,
    R32Uint,
    D32Float,
}

impl D3D10Format {
    pub const fn byte_size(self) -> usize {
        match self {
            Self::R16Uint => 2,
            Self::R8G8B8A8Unorm | Self::R32Uint | Self::D32Float => 4,
            Self::R32G32Float => 8,
            Self::R32G32B32Float => 12,
            Self::R32G32B32A32Float => 16,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3D10PrimitiveTopology {
    PointList,
    LineList,
    LineStrip,
    TriangleList,
    TriangleStrip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3D10CullMode {
    None,
    Front,
    Back,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D10BlendDesc {
    pub blend_enable: bool,
    pub render_target_write_mask: u8,
}

impl Default for D3D10BlendDesc {
    fn default() -> Self {
        Self {
            blend_enable: false,
            render_target_write_mask: 0x0F,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D10RasterizerDesc {
    pub cull_mode: D3D10CullMode,
    pub front_counter_clockwise: bool,
    pub scissor_enable: bool,
}

impl Default for D3D10RasterizerDesc {
    fn default() -> Self {
        Self {
            cull_mode: D3D10CullMode::Back,
            front_counter_clockwise: false,
            scissor_enable: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D10DepthStencilDesc {
    pub depth_enable: bool,
    pub depth_write: bool,
}

impl Default for D3D10DepthStencilDesc {
    fn default() -> Self {
        Self {
            depth_enable: true,
            depth_write: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D10InputElementDesc {
    pub semantic_name: String,
    pub semantic_index: u32,
    pub format: D3D10Format,
    pub input_slot: u32,
    pub aligned_byte_offset: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D10InputLayout {
    pub id: u32,
    pub elements: Vec<D3D10InputElementDesc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D10BufferDesc {
    pub byte_width: usize,
    pub bind_flags: u32,
}

#[derive(Debug, Clone)]
pub struct D3D10Buffer {
    pub id: u32,
    pub desc: D3D10BufferDesc,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D10Texture2DDesc {
    pub width: u32,
    pub height: u32,
    pub format: D3D10Format,
    pub bind_flags: u32,
}

#[derive(Debug, Clone)]
pub struct D3D10Texture2D {
    pub id: u32,
    pub desc: D3D10Texture2DDesc,
    pub rgba_data: Vec<u8>,
    pub depth_data: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3D10Viewport {
    pub top_left_x: i32,
    pub top_left_y: i32,
    pub width: u32,
    pub height: u32,
    pub min_depth: f32,
    pub max_depth: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D10Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy)]
struct D3D10VbSlot {
    buffer_id: u32,
    stride: usize,
    offset: usize,
}

/// Immediate-mode Direct3D 10 device (`d3d10.dll`) with immutable state
/// objects, input layouts, constant buffers, render target views, and
/// `draw` / `draw_indexed`.
pub struct D3D10Device {
    next_id: u32,
    buffers: BTreeMap<u32, D3D10Buffer>,
    textures: BTreeMap<u32, D3D10Texture2D>,
    rtvs: BTreeMap<u32, u32>,
    dsvs: BTreeMap<u32, u32>,
    input_layouts: BTreeMap<u32, D3D10InputLayout>,
    blend_states: BTreeMap<u32, D3D10BlendDesc>,
    rasterizer_states: BTreeMap<u32, D3D10RasterizerDesc>,
    depth_stencil_states: BTreeMap<u32, D3D10DepthStencilDesc>,
    active_input_layout: Option<u32>,
    active_topology: D3D10PrimitiveTopology,
    vertex_slots: BTreeMap<u32, D3D10VbSlot>,
    active_index_buffer: Option<(u32, D3D10Format, usize)>,
    vs_cbuffers: BTreeMap<u32, u32>,
    ps_cbuffers: BTreeMap<u32, u32>,
    active_rtvs: Vec<u32>,
    active_dsv: Option<u32>,
    active_blend: D3D10BlendDesc,
    active_rasterizer: D3D10RasterizerDesc,
    active_depth_stencil: D3D10DepthStencilDesc,
    viewport: Option<D3D10Viewport>,
    scissor: Option<D3D10Rect>,
    draw_calls: u64,
}

impl Default for D3D10Device {
    fn default() -> Self {
        Self::new()
    }
}

impl D3D10Device {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            buffers: BTreeMap::new(),
            textures: BTreeMap::new(),
            rtvs: BTreeMap::new(),
            dsvs: BTreeMap::new(),
            input_layouts: BTreeMap::new(),
            blend_states: BTreeMap::new(),
            rasterizer_states: BTreeMap::new(),
            depth_stencil_states: BTreeMap::new(),
            active_input_layout: None,
            active_topology: D3D10PrimitiveTopology::TriangleList,
            vertex_slots: BTreeMap::new(),
            active_index_buffer: None,
            vs_cbuffers: BTreeMap::new(),
            ps_cbuffers: BTreeMap::new(),
            active_rtvs: Vec::new(),
            active_dsv: None,
            active_blend: D3D10BlendDesc::default(),
            active_rasterizer: D3D10RasterizerDesc::default(),
            active_depth_stencil: D3D10DepthStencilDesc::default(),
            viewport: None,
            scissor: None,
            draw_calls: 0,
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn draw_calls(&self) -> u64 {
        self.draw_calls
    }

    pub fn create_buffer(
        &mut self,
        desc: D3D10BufferDesc,
        initial_data: Option<&[u8]>,
    ) -> Result<u32, D3D10Error> {
        if desc.byte_width == 0 {
            return Err(D3D10Error::InvalidArgument("buffer byte_width must be > 0"));
        }
        let mut data = vec![0u8; desc.byte_width];
        if let Some(init) = initial_data {
            if init.len() > desc.byte_width {
                return Err(D3D10Error::BufferOutOfBounds);
            }
            data[..init.len()].copy_from_slice(init);
        }
        let id = self.alloc_id();
        self.buffers.insert(id, D3D10Buffer { id, desc, data });
        Ok(id)
    }

    pub fn update_subresource(&mut self, buffer_id: u32, data: &[u8]) -> Result<(), D3D10Error> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(D3D10Error::InvalidHandle(buffer_id))?;
        if data.len() > buf.data.len() {
            return Err(D3D10Error::BufferOutOfBounds);
        }
        buf.data[..data.len()].copy_from_slice(data);
        Ok(())
    }

    pub fn create_texture_2d(&mut self, desc: D3D10Texture2DDesc) -> Result<u32, D3D10Error> {
        if desc.width == 0 || desc.height == 0 {
            return Err(D3D10Error::InvalidArgument("texture dimensions must be > 0"));
        }
        let pixels = (desc.width as usize) * (desc.height as usize);
        let id = self.alloc_id();
        let (rgba_data, depth_data) = match desc.format {
            D3D10Format::D32Float => (Vec::new(), vec![1.0f32; pixels]),
            _ => (vec![0u8; pixels * 4], Vec::new()),
        };
        self.textures.insert(
            id,
            D3D10Texture2D {
                id,
                desc,
                rgba_data,
                depth_data,
            },
        );
        Ok(id)
    }

    pub fn create_render_target_view(&mut self, texture_id: u32) -> Result<u32, D3D10Error> {
        let tex = self
            .textures
            .get(&texture_id)
            .ok_or(D3D10Error::InvalidHandle(texture_id))?;
        if (tex.desc.bind_flags & D3D10_BIND_RENDER_TARGET) == 0 {
            return Err(D3D10Error::InvalidArgument(
                "texture missing D3D10_BIND_RENDER_TARGET",
            ));
        }
        let id = self.alloc_id();
        self.rtvs.insert(id, texture_id);
        Ok(id)
    }

    pub fn create_depth_stencil_view(&mut self, texture_id: u32) -> Result<u32, D3D10Error> {
        let tex = self
            .textures
            .get(&texture_id)
            .ok_or(D3D10Error::InvalidHandle(texture_id))?;
        if (tex.desc.bind_flags & D3D10_BIND_DEPTH_STENCIL) == 0 {
            return Err(D3D10Error::InvalidArgument(
                "texture missing D3D10_BIND_DEPTH_STENCIL",
            ));
        }
        let id = self.alloc_id();
        self.dsvs.insert(id, texture_id);
        Ok(id)
    }

    pub fn create_input_layout(
        &mut self,
        elements: Vec<D3D10InputElementDesc>,
    ) -> Result<u32, D3D10Error> {
        if elements.is_empty() {
            return Err(D3D10Error::InvalidArgument("input layout cannot be empty"));
        }
        let id = self.alloc_id();
        self.input_layouts
            .insert(id, D3D10InputLayout { id, elements });
        Ok(id)
    }

    pub fn create_blend_state(&mut self, desc: D3D10BlendDesc) -> u32 {
        let id = self.alloc_id();
        self.blend_states.insert(id, desc);
        id
    }

    pub fn create_rasterizer_state(&mut self, desc: D3D10RasterizerDesc) -> u32 {
        let id = self.alloc_id();
        self.rasterizer_states.insert(id, desc);
        id
    }

    pub fn create_depth_stencil_state(&mut self, desc: D3D10DepthStencilDesc) -> u32 {
        let id = self.alloc_id();
        self.depth_stencil_states.insert(id, desc);
        id
    }

    pub fn ia_set_input_layout(&mut self, layout_id: u32) -> Result<(), D3D10Error> {
        if !self.input_layouts.contains_key(&layout_id) {
            return Err(D3D10Error::InvalidHandle(layout_id));
        }
        self.active_input_layout = Some(layout_id);
        Ok(())
    }

    pub fn ia_set_primitive_topology(&mut self, topology: D3D10PrimitiveTopology) {
        self.active_topology = topology;
    }

    pub fn ia_set_vertex_buffers(
        &mut self,
        start_slot: u32,
        buffer_ids: &[u32],
        strides: &[usize],
        offsets: &[usize],
    ) -> Result<(), D3D10Error> {
        if buffer_ids.len() != strides.len() || buffer_ids.len() != offsets.len() {
            return Err(D3D10Error::InvalidArgument(
                "vertex buffer slice lengths must match",
            ));
        }
        for i in 0..buffer_ids.len() {
            let id = buffer_ids[i];
            if !self.buffers.contains_key(&id) {
                return Err(D3D10Error::InvalidHandle(id));
            }
            self.vertex_slots.insert(
                start_slot + i as u32,
                D3D10VbSlot {
                    buffer_id: id,
                    stride: strides[i],
                    offset: offsets[i],
                },
            );
        }
        Ok(())
    }

    pub fn ia_set_index_buffer(
        &mut self,
        buffer_id: u32,
        format: D3D10Format,
        offset: usize,
    ) -> Result<(), D3D10Error> {
        if !self.buffers.contains_key(&buffer_id) {
            return Err(D3D10Error::InvalidHandle(buffer_id));
        }
        if !matches!(format, D3D10Format::R16Uint | D3D10Format::R32Uint) {
            return Err(D3D10Error::InvalidArgument(
                "index buffer format must be R16Uint or R32Uint",
            ));
        }
        self.active_index_buffer = Some((buffer_id, format, offset));
        Ok(())
    }

    pub fn vs_set_constant_buffers(
        &mut self,
        start_slot: u32,
        buffer_ids: &[u32],
    ) -> Result<(), D3D10Error> {
        for (i, &id) in buffer_ids.iter().enumerate() {
            if !self.buffers.contains_key(&id) {
                return Err(D3D10Error::InvalidHandle(id));
            }
            self.vs_cbuffers.insert(start_slot + i as u32, id);
        }
        Ok(())
    }

    pub fn ps_set_constant_buffers(
        &mut self,
        start_slot: u32,
        buffer_ids: &[u32],
    ) -> Result<(), D3D10Error> {
        for (i, &id) in buffer_ids.iter().enumerate() {
            if !self.buffers.contains_key(&id) {
                return Err(D3D10Error::InvalidHandle(id));
            }
            self.ps_cbuffers.insert(start_slot + i as u32, id);
        }
        Ok(())
    }

    pub fn om_set_render_targets(
        &mut self,
        rtv_ids: &[u32],
        dsv_id: Option<u32>,
    ) -> Result<(), D3D10Error> {
        for &id in rtv_ids {
            if !self.rtvs.contains_key(&id) {
                return Err(D3D10Error::InvalidHandle(id));
            }
        }
        if let Some(dsv) = dsv_id
            && !self.dsvs.contains_key(&dsv)
        {
            return Err(D3D10Error::InvalidHandle(dsv));
        }
        self.active_rtvs = rtv_ids.to_vec();
        self.active_dsv = dsv_id;
        Ok(())
    }

    pub fn om_set_blend_state(&mut self, state_id: u32) -> Result<(), D3D10Error> {
        let desc = *self
            .blend_states
            .get(&state_id)
            .ok_or(D3D10Error::InvalidHandle(state_id))?;
        self.active_blend = desc;
        Ok(())
    }

    pub fn om_set_depth_stencil_state(&mut self, state_id: u32) -> Result<(), D3D10Error> {
        let desc = *self
            .depth_stencil_states
            .get(&state_id)
            .ok_or(D3D10Error::InvalidHandle(state_id))?;
        self.active_depth_stencil = desc;
        Ok(())
    }

    pub fn rs_set_state(&mut self, state_id: u32) -> Result<(), D3D10Error> {
        let desc = *self
            .rasterizer_states
            .get(&state_id)
            .ok_or(D3D10Error::InvalidHandle(state_id))?;
        self.active_rasterizer = desc;
        Ok(())
    }

    pub fn rs_set_viewports(&mut self, viewports: &[D3D10Viewport]) {
        self.viewport = viewports.first().copied();
    }

    pub fn rs_set_scissor_rects(&mut self, rects: &[D3D10Rect]) {
        self.scissor = rects.first().copied();
    }

    pub fn clear_render_target_view(
        &mut self,
        rtv_id: u32,
        rgba: [f32; 4],
    ) -> Result<(), D3D10Error> {
        let tex_id = *self
            .rtvs
            .get(&rtv_id)
            .ok_or(D3D10Error::InvalidHandle(rtv_id))?;
        let tex = self
            .textures
            .get_mut(&tex_id)
            .ok_or(D3D10Error::InvalidHandle(tex_id))?;
        let px = rgba_f32_to_u8(rgba);
        for chunk in tex.rgba_data.chunks_exact_mut(4) {
            chunk.copy_from_slice(&px);
        }
        Ok(())
    }

    pub fn clear_depth_stencil_view(&mut self, dsv_id: u32, depth: f32) -> Result<(), D3D10Error> {
        let tex_id = *self
            .dsvs
            .get(&dsv_id)
            .ok_or(D3D10Error::InvalidHandle(dsv_id))?;
        let tex = self
            .textures
            .get_mut(&tex_id)
            .ok_or(D3D10Error::InvalidHandle(tex_id))?;
        let z = depth.clamp(0.0, 1.0);
        for d in &mut tex.depth_data {
            *d = z;
        }
        Ok(())
    }

    pub fn texture_rgba(&self, texture_id: u32) -> Option<&[u8]> {
        self.textures.get(&texture_id).map(|t| t.rgba_data.as_slice())
    }

    pub fn draw(&mut self, vertex_count: u32, start_vertex_location: u32) -> Result<(), D3D10Error> {
        let indices: Vec<u32> = (start_vertex_location..start_vertex_location + vertex_count).collect();
        self.draw_resolved(&indices)
    }

    pub fn draw_indexed(
        &mut self,
        index_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
    ) -> Result<(), D3D10Error> {
        let (ib_id, fmt, byte_offset) = self
            .active_index_buffer
            .ok_or(D3D10Error::MissingIndexBuffer)?;
        let ib = self
            .buffers
            .get(&ib_id)
            .ok_or(D3D10Error::InvalidHandle(ib_id))?;
        let mut indices = Vec::with_capacity(index_count as usize);
        for i in 0..index_count as usize {
            let idx_pos = start_index_location as usize + i;
            let raw = match fmt {
                D3D10Format::R16Uint => {
                    read_u16_le(&ib.data, byte_offset + idx_pos * 2)
                        .ok_or(D3D10Error::BufferOutOfBounds)? as i64
                }
                D3D10Format::R32Uint => {
                    read_u32_le(&ib.data, byte_offset + idx_pos * 4)
                        .ok_or(D3D10Error::BufferOutOfBounds)? as i64
                }
                _ => return Err(D3D10Error::InvalidArgument("unsupported index format")),
            };
            let resolved = raw + base_vertex_location as i64;
            if resolved < 0 {
                return Err(D3D10Error::BufferOutOfBounds);
            }
            indices.push(resolved as u32);
        }
        self.draw_resolved(&indices)
    }

    fn read_cbuffer_mvp(&self) -> Mat4 {
        let Some(&cb_id) = self.vs_cbuffers.get(&0) else {
            return Mat4::identity();
        };
        let Some(buf) = self.buffers.get(&cb_id) else {
            return Mat4::identity();
        };
        if buf.data.len() < 64 {
            return Mat4::identity();
        }
        let mut m = [0.0f32; 16];
        for (i, slot) in m.iter_mut().enumerate() {
            *slot = read_f32_le(&buf.data, i * 4).unwrap_or(0.0);
        }
        Mat4::from_rows(m)
    }

    fn read_ps_tint(&self) -> [f32; 4] {
        let Some(&cb_id) = self.ps_cbuffers.get(&0) else {
            return [1.0, 1.0, 1.0, 1.0];
        };
        let Some(buf) = self.buffers.get(&cb_id) else {
            return [1.0, 1.0, 1.0, 1.0];
        };
        if buf.data.len() < 16 {
            return [1.0, 1.0, 1.0, 1.0];
        }
        [
            read_f32_le(&buf.data, 0).unwrap_or(1.0),
            read_f32_le(&buf.data, 4).unwrap_or(1.0),
            read_f32_le(&buf.data, 8).unwrap_or(1.0),
            read_f32_le(&buf.data, 12).unwrap_or(1.0),
        ]
    }

    fn draw_resolved(&mut self, indices: &[u32]) -> Result<(), D3D10Error> {
        let layout_id = self
            .active_input_layout
            .ok_or(D3D10Error::MissingInputLayout)?;
        let layout = self
            .input_layouts
            .get(&layout_id)
            .ok_or(D3D10Error::InvalidHandle(layout_id))?
            .clone();
        let rtv_id = *self
            .active_rtvs
            .first()
            .ok_or(D3D10Error::MissingRenderTarget)?;
        let rt_tex_id = *self
            .rtvs
            .get(&rtv_id)
            .ok_or(D3D10Error::InvalidHandle(rtv_id))?;
        let dsv_tex_id = self.active_dsv.and_then(|id| self.dsvs.get(&id).copied());

        let (rt_w, rt_h) = {
            let tex = self
                .textures
                .get(&rt_tex_id)
                .ok_or(D3D10Error::InvalidHandle(rt_tex_id))?;
            (tex.desc.width, tex.desc.height)
        };
        let vp = self.viewport.unwrap_or(D3D10Viewport {
            top_left_x: 0,
            top_left_y: 0,
            width: rt_w,
            height: rt_h,
            min_depth: 0.0,
            max_depth: 1.0,
        });

        let mvp = self.read_cbuffer_mvp();
        let ps_tint = self.read_ps_tint();

        let pos_elem = layout
            .elements
            .iter()
            .find(|e| e.semantic_name.eq_ignore_ascii_case("POSITION"))
            .ok_or(D3D10Error::InvalidArgument(
                "input layout missing POSITION semantic",
            ))?;
        let col_elem = layout
            .elements
            .iter()
            .find(|e| e.semantic_name.eq_ignore_ascii_case("COLOR"));

        let mut verts = Vec::with_capacity(indices.len());
        for &idx in indices {
            let pos_slot = self
                .vertex_slots
                .get(&pos_elem.input_slot)
                .ok_or(D3D10Error::MissingVertexBuffer)?;
            let pos_buf = self
                .buffers
                .get(&pos_slot.buffer_id)
                .ok_or(D3D10Error::InvalidHandle(pos_slot.buffer_id))?;
            let pos_base = pos_slot.offset + (idx as usize) * pos_slot.stride + pos_elem.aligned_byte_offset;
            let (px, py, pz, pw) = match pos_elem.format {
                D3D10Format::R32G32Float => (
                    read_f32_le(&pos_buf.data, pos_base).ok_or(D3D10Error::BufferOutOfBounds)?,
                    read_f32_le(&pos_buf.data, pos_base + 4).ok_or(D3D10Error::BufferOutOfBounds)?,
                    0.0,
                    1.0,
                ),
                D3D10Format::R32G32B32Float => (
                    read_f32_le(&pos_buf.data, pos_base).ok_or(D3D10Error::BufferOutOfBounds)?,
                    read_f32_le(&pos_buf.data, pos_base + 4).ok_or(D3D10Error::BufferOutOfBounds)?,
                    read_f32_le(&pos_buf.data, pos_base + 8).ok_or(D3D10Error::BufferOutOfBounds)?,
                    1.0,
                ),
                D3D10Format::R32G32B32A32Float => (
                    read_f32_le(&pos_buf.data, pos_base).ok_or(D3D10Error::BufferOutOfBounds)?,
                    read_f32_le(&pos_buf.data, pos_base + 4).ok_or(D3D10Error::BufferOutOfBounds)?,
                    read_f32_le(&pos_buf.data, pos_base + 8).ok_or(D3D10Error::BufferOutOfBounds)?,
                    read_f32_le(&pos_buf.data, pos_base + 12).ok_or(D3D10Error::BufferOutOfBounds)?,
                ),
                _ => return Err(D3D10Error::InvalidArgument("unsupported POSITION format")),
            };

            let clip = mvp.transform_vec4([px, py, pz, pw]);
            let inv_w = if clip[3].abs() > 1e-6 {
                1.0 / clip[3]
            } else {
                1.0
            };
            let sx = vp.top_left_x as f32 + (clip[0] * inv_w + 1.0) * 0.5 * vp.width as f32;
            let sy = vp.top_left_y as f32 + (1.0 - clip[1] * inv_w) * 0.5 * vp.height as f32;
            let sz = vp.min_depth + (clip[2] * inv_w) * (vp.max_depth - vp.min_depth);

            let mut color = [1.0f32, 1.0, 1.0, 1.0];
            if let Some(ce) = col_elem {
                let col_slot = self
                    .vertex_slots
                    .get(&ce.input_slot)
                    .ok_or(D3D10Error::MissingVertexBuffer)?;
                let col_buf = self
                    .buffers
                    .get(&col_slot.buffer_id)
                    .ok_or(D3D10Error::InvalidHandle(col_slot.buffer_id))?;
                let col_base =
                    col_slot.offset + (idx as usize) * col_slot.stride + ce.aligned_byte_offset;
                color = match ce.format {
                    D3D10Format::R32G32B32A32Float => [
                        read_f32_le(&col_buf.data, col_base).ok_or(D3D10Error::BufferOutOfBounds)?,
                        read_f32_le(&col_buf.data, col_base + 4)
                            .ok_or(D3D10Error::BufferOutOfBounds)?,
                        read_f32_le(&col_buf.data, col_base + 8)
                            .ok_or(D3D10Error::BufferOutOfBounds)?,
                        read_f32_le(&col_buf.data, col_base + 12)
                            .ok_or(D3D10Error::BufferOutOfBounds)?,
                    ],
                    D3D10Format::R8G8B8A8Unorm => {
                        let s = col_buf
                            .data
                            .get(col_base..col_base + 4)
                            .ok_or(D3D10Error::BufferOutOfBounds)?;
                        [
                            s[0] as f32 / 255.0,
                            s[1] as f32 / 255.0,
                            s[2] as f32 / 255.0,
                            s[3] as f32 / 255.0,
                        ]
                    }
                    _ => [1.0, 1.0, 1.0, 1.0],
                };
            }
            for c in 0..4 {
                color[c] *= ps_tint[c];
            }

            verts.push(ScreenVertex {
                x: sx,
                y: sy,
                z: sz,
                color,
            });
        }

        let prim = match self.active_topology {
            D3D10PrimitiveTopology::PointList => D3D8PrimitiveType::PointList,
            D3D10PrimitiveTopology::LineList => D3D8PrimitiveType::LineList,
            D3D10PrimitiveTopology::LineStrip => D3D8PrimitiveType::LineStrip,
            D3D10PrimitiveTopology::TriangleList => D3D8PrimitiveType::TriangleList,
            D3D10PrimitiveTopology::TriangleStrip => D3D8PrimitiveType::TriangleStrip,
        };

        let cull = match (
            self.active_rasterizer.cull_mode,
            self.active_rasterizer.front_counter_clockwise,
        ) {
            (D3D10CullMode::None, _) => D3DCULL_NONE,
            (D3D10CullMode::Back, false) | (D3D10CullMode::Front, true) => D3DCULL_CCW,
            (D3D10CullMode::Back, true) | (D3D10CullMode::Front, false) => D3DCULL_CW,
        };

        let scissor = if self.active_rasterizer.scissor_enable {
            self.scissor.map(|r| [r.left, r.top, r.right, r.bottom])
        } else {
            None
        };

        // Temporarily extract depth buffer if bound so we can borrow RT and DSV simultaneously.
        let mut depth_vec = if let Some(d_id) = dsv_tex_id {
            self.textures
                .get_mut(&d_id)
                .map(|t| std::mem::take(&mut t.depth_data))
        } else {
            None
        };

        {
            let rt_tex = self
                .textures
                .get_mut(&rt_tex_id)
                .ok_or(D3D10Error::InvalidHandle(rt_tex_id))?;
            let target = RasterTarget {
                width: rt_w,
                height: rt_h,
                color: &mut rt_tex.rgba_data,
                depth: depth_vec.as_deref_mut(),
                scissor,
                z_enable: self.active_depth_stencil.depth_enable,
                z_write: self.active_depth_stencil.depth_write,
                alpha_blend: self.active_blend.blend_enable,
            };
            rasterize_primitives(prim, &verts, cull, target);
        }

        if let (Some(d_id), Some(d_vec)) = (dsv_tex_id, depth_vec)
            && let Some(d_tex) = self.textures.get_mut(&d_id)
        {
            d_tex.depth_data = d_vec;
        }

        self.draw_calls += 1;
        Ok(())
    }
}

// ============================================================================
// OpenGL Utility Library (`glu32.dll`)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GluError {
    InvalidArgument(&'static str),
    SingularMatrix,
    ProjectionFailed,
}

impl fmt::Display for GluError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "GLU invalid argument: {msg}"),
            Self::SingularMatrix => write!(f, "GLU matrix is singular and cannot be inverted"),
            Self::ProjectionFailed => write!(f, "GLU projection produced zero W component"),
        }
    }
}

/// A single level in a 2D mipmap chain generated by `Glu32::glu_build_2d_mipmaps`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GluMipLevel {
    pub level: u32,
    pub width: u32,
    pub height: u32,
    pub channels: u32,
    pub data: Vec<u8>,
}

/// Stateless OpenGL Utility Library (`glu32.dll`) routines using OpenGL
/// column-major `[f64; 16]` matrices (`m[col * 4 + row]`).
pub struct Glu32;

impl Glu32 {
    /// Column-major perspective projection matrix matching `gluPerspective`.
    pub fn glu_perspective(
        fovy_deg: f64,
        aspect: f64,
        z_near: f64,
        z_far: f64,
    ) -> Result<[f64; 16], GluError> {
        if fovy_deg <= 0.0 || fovy_deg >= 180.0 || aspect <= 0.0 || z_near <= 0.0 || z_far <= z_near
        {
            return Err(GluError::InvalidArgument(
                "invalid perspective frustum parameters",
            ));
        }
        let f = 1.0 / (fovy_deg.to_radians() * 0.5).tan();
        let nf = 1.0 / (z_near - z_far);
        let mut m = [0.0f64; 16];
        m[0] = f / aspect;
        m[5] = f;
        m[10] = (z_far + z_near) * nf;
        m[11] = -1.0;
        m[14] = (2.0 * z_far * z_near) * nf;
        Ok(m)
    }

    /// Column-major viewing matrix matching `gluLookAt`.
    pub fn glu_look_at(
        eye: [f64; 3],
        center: [f64; 3],
        up: [f64; 3],
    ) -> Result<[f64; 16], GluError> {
        let f = normalize3_f64([
            center[0] - eye[0],
            center[1] - eye[1],
            center[2] - eye[2],
        ])
        .ok_or(GluError::InvalidArgument("eye and center cannot coincide"))?;
        let s = normalize3_f64(cross3_f64(f, up))
            .ok_or(GluError::InvalidArgument("up vector is parallel to view direction"))?;
        let u = cross3_f64(s, f);

        // Column-major layout: element (row, col) is at col * 4 + row.
        Ok([
            s[0],
            u[0],
            -f[0],
            0.0,
            s[1],
            u[1],
            -f[1],
            0.0,
            s[2],
            u[2],
            -f[2],
            0.0,
            -dot3_f64(s, eye),
            -dot3_f64(u, eye),
            dot3_f64(f, eye),
            1.0,
        ])
    }

    /// Column-major 2D orthographic projection matching `gluOrtho2D`.
    pub fn glu_ortho_2d(
        left: f64,
        right: f64,
        bottom: f64,
        top: f64,
    ) -> Result<[f64; 16], GluError> {
        if (right - left).abs() < 1e-12 || (top - bottom).abs() < 1e-12 {
            return Err(GluError::InvalidArgument(
                "ortho bounds must have non-zero width and height",
            ));
        }
        let mut m = [0.0f64; 16];
        m[0] = 2.0 / (right - left);
        m[5] = 2.0 / (top - bottom);
        m[10] = -1.0;
        m[12] = -(right + left) / (right - left);
        m[13] = -(top + bottom) / (top - bottom);
        m[15] = 1.0;
        Ok(m)
    }

    /// Maps object coordinates to window coordinates matching `gluProject`.
    pub fn glu_project(
        obj: [f64; 3],
        model: &[f64; 16],
        proj: &[f64; 16],
        viewport: [i32; 4],
    ) -> Result<[f64; 3], GluError> {
        if viewport[2] <= 0 || viewport[3] <= 0 {
            return Err(GluError::InvalidArgument("viewport dimensions must be > 0"));
        }
        let eye = mul_mat4_vec4_col(model, [obj[0], obj[1], obj[2], 1.0]);
        let clip = mul_mat4_vec4_col(proj, eye);
        if clip[3].abs() < 1e-12 {
            return Err(GluError::ProjectionFailed);
        }
        let ndc_x = clip[0] / clip[3];
        let ndc_y = clip[1] / clip[3];
        let ndc_z = clip[2] / clip[3];
        Ok([
            viewport[0] as f64 + (viewport[2] as f64) * (ndc_x + 1.0) * 0.5,
            viewport[1] as f64 + (viewport[3] as f64) * (ndc_y + 1.0) * 0.5,
            (ndc_z + 1.0) * 0.5,
        ])
    }

    /// Maps window coordinates back to object coordinates matching `gluUnProject`.
    pub fn glu_un_project(
        win: [f64; 3],
        model: &[f64; 16],
        proj: &[f64; 16],
        viewport: [i32; 4],
    ) -> Result<[f64; 3], GluError> {
        if viewport[2] <= 0 || viewport[3] <= 0 {
            return Err(GluError::InvalidArgument("viewport dimensions must be > 0"));
        }
        let mvp = mul_mat4_col(proj, model);
        let inv = invert_mat4_col(&mvp).ok_or(GluError::SingularMatrix)?;
        let ndc = [
            (win[0] - viewport[0] as f64) * 2.0 / (viewport[2] as f64) - 1.0,
            (win[1] - viewport[1] as f64) * 2.0 / (viewport[3] as f64) - 1.0,
            win[2] * 2.0 - 1.0,
            1.0,
        ];
        let obj = mul_mat4_vec4_col(&inv, ndc);
        if obj[3].abs() < 1e-12 {
            return Err(GluError::ProjectionFailed);
        }
        Ok([obj[0] / obj[3], obj[1] / obj[3], obj[2] / obj[3]])
    }

    /// Generates a full 2D box-filter mipmap chain down to 1x1 matching
    /// `gluBuild2DMipmaps`.
    pub fn glu_build_2d_mipmaps(
        width: u32,
        height: u32,
        channels: u32,
        data: &[u8],
    ) -> Result<Vec<GluMipLevel>, GluError> {
        if width == 0 || height == 0 || channels == 0 || channels > 4 {
            return Err(GluError::InvalidArgument(
                "width, height must be > 0 and channels in 1..=4",
            ));
        }
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|v| v.checked_mul(channels as usize))
            .ok_or(GluError::InvalidArgument("image dimensions overflow"))?;
        if data.len() != expected {
            return Err(GluError::InvalidArgument(
                "input buffer length does not match width * height * channels",
            ));
        }

        let mut levels = Vec::new();
        levels.push(GluMipLevel {
            level: 0,
            width,
            height,
            channels,
            data: data.to_vec(),
        });

        let mut cur_w = width;
        let mut cur_h = height;
        let mut level_idx = 0u32;
        let ch = channels as usize;

        while cur_w > 1 || cur_h > 1 {
            let next_w = (cur_w / 2).max(1);
            let next_h = (cur_h / 2).max(1);
            let prev = &levels[level_idx as usize].data;
            let mut next = vec![0u8; (next_w as usize) * (next_h as usize) * ch];

            for y in 0..next_h {
                let sy0 = (y * 2).min(cur_h - 1);
                let sy1 = (y * 2 + 1).min(cur_h - 1);
                for x in 0..next_w {
                    let sx0 = (x * 2).min(cur_w - 1);
                    let sx1 = (x * 2 + 1).min(cur_w - 1);
                    let p00 = ((sy0 as usize) * (cur_w as usize) + (sx0 as usize)) * ch;
                    let p10 = ((sy0 as usize) * (cur_w as usize) + (sx1 as usize)) * ch;
                    let p01 = ((sy1 as usize) * (cur_w as usize) + (sx0 as usize)) * ch;
                    let p11 = ((sy1 as usize) * (cur_w as usize) + (sx1 as usize)) * ch;
                    let dst = ((y as usize) * (next_w as usize) + (x as usize)) * ch;
                    for c in 0..ch {
                        let sum = prev[p00 + c] as u32
                            + prev[p10 + c] as u32
                            + prev[p01 + c] as u32
                            + prev[p11 + c] as u32;
                        next[dst + c] = ((sum + 2) / 4) as u8;
                    }
                }
            }

            level_idx += 1;
            cur_w = next_w;
            cur_h = next_h;
            levels.push(GluMipLevel {
                level: level_idx,
                width: cur_w,
                height: cur_h,
                channels,
                data: next,
            });
        }

        Ok(levels)
    }
}

fn dot3_f64(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross3_f64(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize3_f64(v: [f64; 3]) -> Option<[f64; 3]> {
    let len = dot3_f64(v, v).sqrt();
    if len > 1e-12 {
        Some([v[0] / len, v[1] / len, v[2] / len])
    } else {
        None
    }
}

fn mul_mat4_vec4_col(m: &[f64; 16], v: [f64; 4]) -> [f64; 4] {
    let mut out = [0.0f64; 4];
    for r in 0..4 {
        out[r] = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3];
    }
    out
}

fn mul_mat4_col(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0f64; 16];
    for c in 0..4 {
        for r in 0..4 {
            let mut sum = 0.0f64;
            for k in 0..4 {
                sum += a[k * 4 + r] * b[c * 4 + k];
            }
            out[c * 4 + r] = sum;
        }
    }
    out
}

/// Gauss-Jordan inversion of a 4x4 column-major matrix.
fn invert_mat4_col(m: &[f64; 16]) -> Option<[f64; 16]> {
    // Convert to row-major augmented [A | I] for pivoting.
    let mut aug = [[0.0f64; 8]; 4];
    for r in 0..4 {
        for c in 0..4 {
            aug[r][c] = m[c * 4 + r];
        }
        aug[r][4 + r] = 1.0;
    }

    for col in 0..4 {
        let mut pivot_row = col;
        let mut max_val = aug[col][col].abs();
        for (r, row) in aug.iter().enumerate().skip(col + 1) {
            if row[col].abs() > max_val {
                max_val = row[col].abs();
                pivot_row = r;
            }
        }
        if max_val < 1e-12 {
            return None;
        }
        if pivot_row != col {
            aug.swap(col, pivot_row);
        }
        let diag = aug[col][col];
        for cell in &mut aug[col] {
            *cell /= diag;
        }
        let pivot_vals = aug[col];
        for (r, row) in aug.iter_mut().enumerate() {
            if r != col {
                let factor = row[col];
                for k in 0..8 {
                    row[k] -= factor * pivot_vals[k];
                }
            }
        }
    }

    let mut inv = [0.0f64; 16];
    for r in 0..4 {
        for c in 0..4 {
            inv[c * 4 + r] = aug[r][4 + c];
        }
    }
    Some(inv)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn d3d8_fvf_sizes_and_matrix_stack() {
        assert_eq!(fvf_vertex_size(D3DFVF_XYZ | D3DFVF_DIFFUSE), 16);
        assert_eq!(
            fvf_vertex_size(D3DFVF_XYZ | D3DFVF_NORMAL | D3DFVF_DIFFUSE | D3DFVF_TEX2),
            12 + 12 + 4 + 16
        );
        assert_eq!(fvf_vertex_size(D3DFVF_XYZRHW | D3DFVF_DIFFUSE), 20);

        let mut dev = D3D8Device::new(32, 32).unwrap();
        dev.set_transform(D3D8TransformState::World, Mat4::translation(1.0, 2.0, 3.0));
        dev.push_matrix(D3D8TransformState::World);
        dev.set_transform(D3D8TransformState::World, Mat4::scaling(2.0, 2.0, 2.0));
        assert_eq!(
            dev.get_transform(D3D8TransformState::World),
            Mat4::scaling(2.0, 2.0, 2.0)
        );
        dev.pop_matrix(D3D8TransformState::World).unwrap();
        assert_eq!(
            dev.get_transform(D3D8TransformState::World),
            Mat4::translation(1.0, 2.0, 3.0)
        );
        assert_eq!(
            dev.pop_matrix(D3D8TransformState::World),
            Err(D3D8Error::MatrixStackUnderflow)
        );
    }

    #[test]
    fn d3d8_draws_and_presents_triangle() {
        let mut dev = D3D8Device::new(16, 16).unwrap();
        dev.set_render_state(D3D8RenderState::CullMode, D3DCULL_NONE);
        dev.clear(D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER, 0xFF00_0000, 1.0, 0);

        let fvf = D3DFVF_XYZ | D3DFVF_DIFFUSE;
        let mut vb_bytes = Vec::new();
        let verts: [([f32; 3], u32); 3] = [
            ([0.0, 0.8, 0.5], 0xFFFF_0000),
            ([0.8, -0.8, 0.5], 0xFFFF_0000),
            ([-0.8, -0.8, 0.5], 0xFFFF_0000),
        ];
        for (pos, col) in verts {
            for c in pos {
                vb_bytes.extend_from_slice(&c.to_le_bytes());
            }
            vb_bytes.extend_from_slice(&col.to_le_bytes());
        }
        let vb = dev.create_vertex_buffer(vb_bytes.len(), fvf).unwrap();
        dev.write_vertex_buffer(vb, 0, &vb_bytes).unwrap();
        dev.set_vertex_shader(fvf);
        dev.set_stream_source(0, vb, fvf_vertex_size(fvf)).unwrap();

        dev.begin_scene().unwrap();
        dev.draw_primitive(D3D8PrimitiveType::TriangleList, 0, 1)
            .unwrap();
        dev.end_scene().unwrap();

        let front = dev.present();
        let center_off = (8 * 16 + 8) * 4;
        assert_eq!(&front[center_off..center_off + 4], &[255, 0, 0, 255]);
        assert_eq!(dev.present_count(), 1);
    }

    #[test]
    fn d3d10_state_objects_cbuffer_and_draw_indexed() {
        let mut dev = D3D10Device::new();
        let tex = dev
            .create_texture_2d(D3D10Texture2DDesc {
                width: 16,
                height: 16,
                format: D3D10Format::R8G8B8A8Unorm,
                bind_flags: D3D10_BIND_RENDER_TARGET,
            })
            .unwrap();
        let rtv = dev.create_render_target_view(tex).unwrap();
        dev.om_set_render_targets(&[rtv], None).unwrap();
        dev.clear_render_target_view(rtv, [0.0, 0.0, 0.0, 1.0])
            .unwrap();

        let rs = dev.create_rasterizer_state(D3D10RasterizerDesc {
            cull_mode: D3D10CullMode::None,
            front_counter_clockwise: false,
            scissor_enable: false,
        });
        dev.rs_set_state(rs).unwrap();

        let layout = dev
            .create_input_layout(vec![D3D10InputElementDesc {
                semantic_name: "POSITION".to_string(),
                semantic_index: 0,
                format: D3D10Format::R32G32B32Float,
                input_slot: 0,
                aligned_byte_offset: 0,
            }])
            .unwrap();
        dev.ia_set_input_layout(layout).unwrap();
        dev.ia_set_primitive_topology(D3D10PrimitiveTopology::TriangleList);

        let mut vb_data = Vec::new();
        for p in [
            [-0.8f32, -0.8, 0.2],
            [0.8, -0.8, 0.2],
            [0.8, 0.8, 0.2],
            [-0.8, 0.8, 0.2],
        ] {
            for f in p {
                vb_data.extend_from_slice(&f.to_le_bytes());
            }
        }
        let vb = dev
            .create_buffer(
                D3D10BufferDesc {
                    byte_width: vb_data.len(),
                    bind_flags: D3D10_BIND_VERTEX_BUFFER,
                },
                Some(&vb_data),
            )
            .unwrap();
        let mut ib_data = Vec::new();
        for i in [0u16, 1, 2, 0, 2, 3] {
            ib_data.extend_from_slice(&i.to_le_bytes());
        }
        let ib = dev
            .create_buffer(
                D3D10BufferDesc {
                    byte_width: ib_data.len(),
                    bind_flags: D3D10_BIND_INDEX_BUFFER,
                },
                Some(&ib_data),
            )
            .unwrap();

        let mut ps_cb_data = Vec::new();
        for f in [0.0f32, 1.0, 0.0, 1.0] {
            ps_cb_data.extend_from_slice(&f.to_le_bytes());
        }
        let ps_cb = dev
            .create_buffer(
                D3D10BufferDesc {
                    byte_width: ps_cb_data.len(),
                    bind_flags: D3D10_BIND_CONSTANT_BUFFER,
                },
                Some(&ps_cb_data),
            )
            .unwrap();

        dev.ia_set_vertex_buffers(0, &[vb], &[12], &[0]).unwrap();
        dev.ia_set_index_buffer(ib, D3D10Format::R16Uint, 0)
            .unwrap();
        dev.ps_set_constant_buffers(0, &[ps_cb]).unwrap();
        dev.draw_indexed(6, 0, 0).unwrap();

        let pixels = dev.texture_rgba(tex).unwrap();
        let center = (8 * 16 + 8) * 4;
        assert_eq!(&pixels[center..center + 4], &[0, 255, 0, 255]);
        assert_eq!(dev.draw_calls(), 1);
    }

    #[test]
    fn glu_project_unproject_roundtrip_and_mipmaps() {
        let proj = Glu32::glu_perspective(60.0, 4.0 / 3.0, 0.1, 100.0).unwrap();
        let model = Glu32::glu_look_at([0.0, 2.0, 5.0], [0.0, 0.0, 0.0], [0.0, 1.0, 0.0]).unwrap();
        let vp = [0, 0, 800, 600];

        let obj = [1.25, -0.5, -1.0];
        let win = Glu32::glu_project(obj, &model, &proj, vp).unwrap();
        let back = Glu32::glu_un_project(win, &model, &proj, vp).unwrap();
        for i in 0..3 {
            assert!((obj[i] - back[i]).abs() < 1e-6);
        }

        let ortho = Glu32::glu_ortho_2d(0.0, 100.0, 0.0, 50.0).unwrap();
        let ident = [
            1.0, 0.0, 0.0, 0.0, //
            0.0, 1.0, 0.0, 0.0, //
            0.0, 0.0, 1.0, 0.0, //
            0.0, 0.0, 0.0, 1.0,
        ];
        let p = Glu32::glu_project([50.0, 25.0, 0.0], &ident, &ortho, [0, 0, 100, 50]).unwrap();
        assert!((p[0] - 50.0).abs() < 1e-6);
        assert!((p[1] - 25.0).abs() < 1e-6);

        // 4x4 RGBA image: top half red (200), bottom half blue (200) -> 1x1 averages to (100, 0, 100, 255).
        let mut img = Vec::with_capacity(4 * 4 * 4);
        for y in 0..4 {
            for _x in 0..4 {
                if y < 2 {
                    img.extend_from_slice(&[200, 0, 0, 255]);
                } else {
                    img.extend_from_slice(&[0, 0, 200, 255]);
                }
            }
        }
        let mips = Glu32::glu_build_2d_mipmaps(4, 4, 4, &img).unwrap();
        assert_eq!(mips.len(), 3);
        assert_eq!((mips[0].width, mips[0].height), (4, 4));
        assert_eq!((mips[1].width, mips[1].height), (2, 2));
        assert_eq!((mips[2].width, mips[2].height), (1, 1));
        assert_eq!(mips[2].data, vec![100, 0, 100, 255]);
    }
}
