//! Compact binary GPU instruction set (VibeGpuOp / VibeGpuStream) for vibeOS.
//!
//! Designed for zero-copy transfer across worker threads and WASM boundaries.
//! All multi-byte fields use little-endian encoding.

use core::fmt;

/// Magic header for encoded VibeGpuStream binary buffers.
pub const STREAM_MAGIC: [u8; 4] = *b"VGPU";
/// Binary stream format version.
pub const STREAM_VERSION: u16 = 1;
/// Tag prefix for structured fixed-function uniform blocks (enables Pass 4 folding).
pub const FIXED_UNIFORM_TAG: [u8; 4] = *b"VFFU";

/// Column-major 4x4 matrix (OpenGL / WGSL convention).
pub type Mat4 = [f32; 16];

/// Identity 4x4 matrix.
pub const MAT4_IDENTITY: Mat4 = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
];

/// Multiplies two column-major 4x4 matrices: `a * b`.
pub fn mat4_mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0f32; 16];
    for col in 0..4 {
        for row in 0..4 {
            out[col * 4 + row] =
                a[row] * b[col * 4]
                + a[4 + row] * b[col * 4 + 1]
                + a[8 + row] * b[col * 4 + 2]
                + a[12 + row] * b[col * 4 + 3];
        }
    }
    out
}

/// Primitive draw topology.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Topology {
    Points = 0,
    Lines = 1,
    LineStrip = 2,
    Triangles = 3,
    TriangleStrip = 4,
    TriangleFan = 5,
}

impl Topology {
    pub fn from_u8(v: u8) -> Result<Self, DecodeError> {
        match v {
            0 => Ok(Self::Points),
            1 => Ok(Self::Lines),
            2 => Ok(Self::LineStrip),
            3 => Ok(Self::Triangles),
            4 => Ok(Self::TriangleStrip),
            5 => Ok(Self::TriangleFan),
            _ => Err(DecodeError::InvalidEnum("Topology", v)),
        }
    }

    /// True if adjacent draws with contiguous vertex/index ranges can be merged
    /// without introducing degenerate connectors.
    pub fn is_coalescable(self) -> bool {
        matches!(self, Self::Points | Self::Lines | Self::Triangles)
    }
}

/// Index buffer element format.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum IndexFormat {
    Uint16 = 0,
    Uint32 = 1,
}

impl IndexFormat {
    pub fn from_u8(v: u8) -> Result<Self, DecodeError> {
        match v {
            0 => Ok(Self::Uint16),
            1 => Ok(Self::Uint32),
            _ => Err(DecodeError::InvalidEnum("IndexFormat", v)),
        }
    }
}

/// Blend factor for color/alpha blending.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum BlendFactor {
    Zero = 0,
    One = 1,
    SrcColor = 2,
    OneMinusSrcColor = 3,
    DstColor = 4,
    OneMinusDstColor = 5,
    SrcAlpha = 6,
    OneMinusSrcAlpha = 7,
    DstAlpha = 8,
    OneMinusDstAlpha = 9,
}

impl BlendFactor {
    pub fn from_u8(v: u8) -> Result<Self, DecodeError> {
        match v {
            0 => Ok(Self::Zero),
            1 => Ok(Self::One),
            2 => Ok(Self::SrcColor),
            3 => Ok(Self::OneMinusSrcColor),
            4 => Ok(Self::DstColor),
            5 => Ok(Self::OneMinusDstColor),
            6 => Ok(Self::SrcAlpha),
            7 => Ok(Self::OneMinusSrcAlpha),
            8 => Ok(Self::DstAlpha),
            9 => Ok(Self::OneMinusDstAlpha),
            _ => Err(DecodeError::InvalidEnum("BlendFactor", v)),
        }
    }
}

/// Blend equation operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum BlendOp {
    Add = 0,
    Subtract = 1,
    ReverseSubtract = 2,
    Min = 3,
    Max = 4,
}

impl BlendOp {
    pub fn from_u8(v: u8) -> Result<Self, DecodeError> {
        match v {
            0 => Ok(Self::Add),
            1 => Ok(Self::Subtract),
            2 => Ok(Self::ReverseSubtract),
            3 => Ok(Self::Min),
            4 => Ok(Self::Max),
            _ => Err(DecodeError::InvalidEnum("BlendOp", v)),
        }
    }
}

/// Blend state configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct BlendState {
    pub enabled: bool,
    pub src_rgb: BlendFactor,
    pub dst_rgb: BlendFactor,
    pub src_alpha: BlendFactor,
    pub dst_alpha: BlendFactor,
    pub op_rgb: BlendOp,
    pub op_alpha: BlendOp,
}

impl Default for BlendState {
    fn default() -> Self {
        Self {
            enabled: false,
            src_rgb: BlendFactor::One,
            dst_rgb: BlendFactor::Zero,
            src_alpha: BlendFactor::One,
            dst_alpha: BlendFactor::Zero,
            op_rgb: BlendOp::Add,
            op_alpha: BlendOp::Add,
        }
    }
}

/// Comparison function for depth, stencil, and alpha tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum CompareFunc {
    Never = 0,
    Less = 1,
    Equal = 2,
    LessEqual = 3,
    Greater = 4,
    NotEqual = 5,
    GreaterEqual = 6,
    Always = 7,
}

impl CompareFunc {
    pub fn from_u8(v: u8) -> Result<Self, DecodeError> {
        match v {
            0 => Ok(Self::Never),
            1 => Ok(Self::Less),
            2 => Ok(Self::Equal),
            3 => Ok(Self::LessEqual),
            4 => Ok(Self::Greater),
            5 => Ok(Self::NotEqual),
            6 => Ok(Self::GreaterEqual),
            7 => Ok(Self::Always),
            _ => Err(DecodeError::InvalidEnum("CompareFunc", v)),
        }
    }
}

/// Depth and stencil state configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DepthStencilState {
    pub depth_test: bool,
    pub depth_write: bool,
    pub depth_func: CompareFunc,
    pub stencil_test: bool,
    pub stencil_func: CompareFunc,
    pub stencil_ref: u8,
    pub stencil_mask: u8,
}

impl Default for DepthStencilState {
    fn default() -> Self {
        Self {
            depth_test: false,
            depth_write: true,
            depth_func: CompareFunc::Less,
            stencil_test: false,
            stencil_func: CompareFunc::Always,
            stencil_ref: 0,
            stencil_mask: 0xFF,
        }
    }
}

/// Filtering mode for framebuffer blits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum BlitFilter {
    Nearest = 0,
    Linear = 1,
}

impl BlitFilter {
    pub fn from_u8(v: u8) -> Result<Self, DecodeError> {
        match v {
            0 => Ok(Self::Nearest),
            1 => Ok(Self::Linear),
            _ => Err(DecodeError::InvalidEnum("BlitFilter", v)),
        }
    }
}

/// Bitmask constants for `VibeGpuOp::Clear` and `VibeGpuOp::Blit`.
pub const CLEAR_COLOR_BIT: u8 = 1 << 0;
pub const CLEAR_DEPTH_BIT: u8 = 1 << 1;
pub const CLEAR_STENCIL_BIT: u8 = 1 << 2;

/// Structured payload for fixed-function uniform blocks (slot 0).
///
/// The frontend writes raw `projection` and `modelview` matrices with `mvp_folded = false`;
/// optimizer Pass 4 pre-multiplies `mvp = projection * modelview` and marks `mvp_folded = true`.
#[derive(Debug, Clone, PartialEq)]
pub struct FixedUniformBlock {
    pub mvp_folded: bool,
    pub projection: Mat4,
    pub modelview: Mat4,
    pub texture_matrix: Mat4,
    pub mvp: Mat4,
    pub fog_color: [f32; 4],
    pub fog_start: f32,
    pub fog_end: f32,
    pub alpha_ref: f32,
    pub light_dir: [f32; 4],
    pub light_color: [f32; 4],
}

impl Default for FixedUniformBlock {
    fn default() -> Self {
        Self {
            mvp_folded: false,
            projection: MAT4_IDENTITY,
            modelview: MAT4_IDENTITY,
            texture_matrix: MAT4_IDENTITY,
            mvp: MAT4_IDENTITY,
            fog_color: [0.0, 0.0, 0.0, 1.0],
            fog_start: 0.0,
            fog_end: 1.0,
            alpha_ref: 0.0,
            light_dir: [0.0, 0.0, 1.0, 0.0],
            light_color: [1.0, 1.0, 1.0, 1.0],
        }
    }
}

impl FixedUniformBlock {
    /// Serialized byte size: 4-byte tag + 1-byte folded flag + (64 + 15) * 4 bytes = 321 bytes.
    pub const ENCODED_LEN: usize = 4 + 1 + (16 * 4 + 4 + 3 + 4 + 4) * 4;

    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(Self::ENCODED_LEN);
        out.extend_from_slice(&FIXED_UNIFORM_TAG);
        out.push(u8::from(self.mvp_folded));
        for &v in &self.projection {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.modelview {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.texture_matrix {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.mvp {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.fog_color {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.extend_from_slice(&self.fog_start.to_le_bytes());
        out.extend_from_slice(&self.fog_end.to_le_bytes());
        out.extend_from_slice(&self.alpha_ref.to_le_bytes());
        for &v in &self.light_dir {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.light_color {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        if bytes.len() != Self::ENCODED_LEN || bytes[0..4] != FIXED_UNIFORM_TAG {
            return None;
        }
        let mvp_folded = bytes[4] != 0;
        let mut cur = 5;
        let mut read_f32 = || {
            let arr: [u8; 4] = bytes[cur..cur + 4].try_into().ok()?;
            cur += 4;
            Some(f32::from_le_bytes(arr))
        };
        let mut read_mat4 = || -> Option<Mat4> {
            let mut m = [0.0f32; 16];
            for item in &mut m {
                *item = read_f32()?;
            }
            Some(m)
        };
        let projection = read_mat4()?;
        let modelview = read_mat4()?;
        let texture_matrix = read_mat4()?;
        let mvp = read_mat4()?;
        let fog_color = [read_f32()?, read_f32()?, read_f32()?, read_f32()?];
        let fog_start = read_f32()?;
        let fog_end = read_f32()?;
        let alpha_ref = read_f32()?;
        let light_dir = [read_f32()?, read_f32()?, read_f32()?, read_f32()?];
        let light_color = [read_f32()?, read_f32()?, read_f32()?, read_f32()?];
        Some(Self {
            mvp_folded,
            projection,
            modelview,
            texture_matrix,
            mvp,
            fog_color,
            fog_start,
            fog_end,
            alpha_ref,
            light_dir,
            light_color,
        })
    }
}

/// Individual vibeOS GPU IR instruction.
#[derive(Debug, Clone, PartialEq)]
pub enum VibeGpuOp {
    SetPipeline {
        pipeline_id: u64,
    },
    SetViewport {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        min_depth: f32,
        max_depth: f32,
    },
    SetScissor {
        enabled: bool,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    },
    SetBlend(BlendState),
    SetDepthStencil(DepthStencilState),
    BindVertexBuffer {
        slot: u8,
        buffer_id: u32,
        offset: u32,
        stride: u16,
    },
    BindIndexBuffer {
        buffer_id: u32,
        offset: u32,
        format: IndexFormat,
    },
    BindTexture {
        unit: u8,
        texture_id: u32,
        sampler_id: u32,
    },
    SetUniformBlock {
        slot: u8,
        data: Vec<u8>,
    },
    Clear {
        mask: u8,
        color: [f32; 4],
        depth: f32,
        stencil: u8,
    },
    Draw {
        topology: Topology,
        first_vertex: u32,
        vertex_count: u32,
    },
    DrawIndexed {
        topology: Topology,
        index_count: u32,
        first_index: u32,
        base_vertex: i32,
    },
    DrawInstanced {
        topology: Topology,
        first_vertex: u32,
        vertex_count: u32,
        instance_count: u32,
        first_instance: u32,
    },
    Blit {
        src_fb: u32,
        dst_fb: u32,
        src_rect: [i32; 4],
        dst_rect: [i32; 4],
        mask: u8,
        filter: BlitFilter,
    },
    Barrier {
        flags: u32,
    },
}

/// Opcode byte tag for binary serialization.
#[repr(u8)]
enum Opcode {
    SetPipeline = 1,
    SetViewport = 2,
    SetScissor = 3,
    SetBlend = 4,
    SetDepthStencil = 5,
    BindVertexBuffer = 6,
    BindIndexBuffer = 7,
    BindTexture = 8,
    SetUniformBlock = 9,
    Clear = 10,
    Draw = 11,
    DrawIndexed = 12,
    DrawInstanced = 13,
    Blit = 14,
    Barrier = 15,
}

/// Binary decoding error for `VibeGpuStream::decode_bytes`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeError {
    BadMagic,
    UnsupportedVersion(u16),
    UnexpectedEof,
    UnknownOpcode(u8),
    InvalidEnum(&'static str, u8),
    TrailingBytes(usize),
}

impl fmt::Display for DecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadMagic => write!(f, "invalid VibeGpuStream magic header"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported VibeGpuStream version {}", v),
            Self::UnexpectedEof => write!(f, "unexpected end of VibeGpuStream buffer"),
            Self::UnknownOpcode(op) => write!(f, "unknown VibeGpuOp opcode {}", op),
            Self::InvalidEnum(name, v) => write!(f, "invalid {} discriminant {}", name, v),
            Self::TrailingBytes(n) => write!(f, "{} trailing bytes after stream end", n),
        }
    }
}

impl std::error::Error for DecodeError {}

/// Ordered stream of vibeOS GPU instructions with compact binary serialization.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct VibeGpuStream {
    pub ops: Vec<VibeGpuOp>,
}

impl VibeGpuStream {
    pub fn new() -> Self {
        Self { ops: Vec::new() }
    }

    pub fn with_ops(ops: Vec<VibeGpuOp>) -> Self {
        Self { ops }
    }

    pub fn push(&mut self, op: VibeGpuOp) {
        self.ops.push(op);
    }

    pub fn len(&self) -> usize {
        self.ops.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ops.is_empty()
    }

    /// Encodes the command stream into a compact little-endian binary buffer.
    pub fn encode_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(10 + self.ops.len() * 16);
        out.extend_from_slice(&STREAM_MAGIC);
        out.extend_from_slice(&STREAM_VERSION.to_le_bytes());
        out.extend_from_slice(&(self.ops.len() as u32).to_le_bytes());

        for op in &self.ops {
            match op {
                VibeGpuOp::SetPipeline { pipeline_id } => {
                    out.push(Opcode::SetPipeline as u8);
                    out.extend_from_slice(&pipeline_id.to_le_bytes());
                }
                VibeGpuOp::SetViewport {
                    x,
                    y,
                    width,
                    height,
                    min_depth,
                    max_depth,
                } => {
                    out.push(Opcode::SetViewport as u8);
                    out.extend_from_slice(&x.to_le_bytes());
                    out.extend_from_slice(&y.to_le_bytes());
                    out.extend_from_slice(&width.to_le_bytes());
                    out.extend_from_slice(&height.to_le_bytes());
                    out.extend_from_slice(&min_depth.to_le_bytes());
                    out.extend_from_slice(&max_depth.to_le_bytes());
                }
                VibeGpuOp::SetScissor {
                    enabled,
                    x,
                    y,
                    width,
                    height,
                } => {
                    out.push(Opcode::SetScissor as u8);
                    out.push(u8::from(*enabled));
                    out.extend_from_slice(&x.to_le_bytes());
                    out.extend_from_slice(&y.to_le_bytes());
                    out.extend_from_slice(&width.to_le_bytes());
                    out.extend_from_slice(&height.to_le_bytes());
                }
                VibeGpuOp::SetBlend(b) => {
                    out.push(Opcode::SetBlend as u8);
                    out.push(u8::from(b.enabled));
                    out.push(b.src_rgb as u8);
                    out.push(b.dst_rgb as u8);
                    out.push(b.src_alpha as u8);
                    out.push(b.dst_alpha as u8);
                    out.push(b.op_rgb as u8);
                    out.push(b.op_alpha as u8);
                }
                VibeGpuOp::SetDepthStencil(ds) => {
                    out.push(Opcode::SetDepthStencil as u8);
                    out.push(u8::from(ds.depth_test));
                    out.push(u8::from(ds.depth_write));
                    out.push(ds.depth_func as u8);
                    out.push(u8::from(ds.stencil_test));
                    out.push(ds.stencil_func as u8);
                    out.push(ds.stencil_ref);
                    out.push(ds.stencil_mask);
                }
                VibeGpuOp::BindVertexBuffer {
                    slot,
                    buffer_id,
                    offset,
                    stride,
                } => {
                    out.push(Opcode::BindVertexBuffer as u8);
                    out.push(*slot);
                    out.extend_from_slice(&buffer_id.to_le_bytes());
                    out.extend_from_slice(&offset.to_le_bytes());
                    out.extend_from_slice(&stride.to_le_bytes());
                }
                VibeGpuOp::BindIndexBuffer {
                    buffer_id,
                    offset,
                    format,
                } => {
                    out.push(Opcode::BindIndexBuffer as u8);
                    out.extend_from_slice(&buffer_id.to_le_bytes());
                    out.extend_from_slice(&offset.to_le_bytes());
                    out.push(*format as u8);
                }
                VibeGpuOp::BindTexture {
                    unit,
                    texture_id,
                    sampler_id,
                } => {
                    out.push(Opcode::BindTexture as u8);
                    out.push(*unit);
                    out.extend_from_slice(&texture_id.to_le_bytes());
                    out.extend_from_slice(&sampler_id.to_le_bytes());
                }
                VibeGpuOp::SetUniformBlock { slot, data } => {
                    out.push(Opcode::SetUniformBlock as u8);
                    out.push(*slot);
                    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
                    out.extend_from_slice(data);
                }
                VibeGpuOp::Clear {
                    mask,
                    color,
                    depth,
                    stencil,
                } => {
                    out.push(Opcode::Clear as u8);
                    out.push(*mask);
                    for c in color {
                        out.extend_from_slice(&c.to_le_bytes());
                    }
                    out.extend_from_slice(&depth.to_le_bytes());
                    out.push(*stencil);
                }
                VibeGpuOp::Draw {
                    topology,
                    first_vertex,
                    vertex_count,
                } => {
                    out.push(Opcode::Draw as u8);
                    out.push(*topology as u8);
                    out.extend_from_slice(&first_vertex.to_le_bytes());
                    out.extend_from_slice(&vertex_count.to_le_bytes());
                }
                VibeGpuOp::DrawIndexed {
                    topology,
                    index_count,
                    first_index,
                    base_vertex,
                } => {
                    out.push(Opcode::DrawIndexed as u8);
                    out.push(*topology as u8);
                    out.extend_from_slice(&index_count.to_le_bytes());
                    out.extend_from_slice(&first_index.to_le_bytes());
                    out.extend_from_slice(&base_vertex.to_le_bytes());
                }
                VibeGpuOp::DrawInstanced {
                    topology,
                    first_vertex,
                    vertex_count,
                    instance_count,
                    first_instance,
                } => {
                    out.push(Opcode::DrawInstanced as u8);
                    out.push(*topology as u8);
                    out.extend_from_slice(&first_vertex.to_le_bytes());
                    out.extend_from_slice(&vertex_count.to_le_bytes());
                    out.extend_from_slice(&instance_count.to_le_bytes());
                    out.extend_from_slice(&first_instance.to_le_bytes());
                }
                VibeGpuOp::Blit {
                    src_fb,
                    dst_fb,
                    src_rect,
                    dst_rect,
                    mask,
                    filter,
                } => {
                    out.push(Opcode::Blit as u8);
                    out.extend_from_slice(&src_fb.to_le_bytes());
                    out.extend_from_slice(&dst_fb.to_le_bytes());
                    for v in src_rect {
                        out.extend_from_slice(&v.to_le_bytes());
                    }
                    for v in dst_rect {
                        out.extend_from_slice(&v.to_le_bytes());
                    }
                    out.push(*mask);
                    out.push(*filter as u8);
                }
                VibeGpuOp::Barrier { flags } => {
                    out.push(Opcode::Barrier as u8);
                    out.extend_from_slice(&flags.to_le_bytes());
                }
            }
        }

        out
    }

    /// Decodes a binary buffer created by `encode_bytes`.
    pub fn decode_bytes(bytes: &[u8]) -> Result<Self, DecodeError> {
        let mut r = Reader::new(bytes);
        let magic = r.read_bytes(4)?;
        if magic != STREAM_MAGIC {
            return Err(DecodeError::BadMagic);
        }
        let version = r.read_u16()?;
        if version != STREAM_VERSION {
            return Err(DecodeError::UnsupportedVersion(version));
        }
        let count = r.read_u32()? as usize;
        let mut ops = Vec::with_capacity(count.min(1024));

        for _ in 0..count {
            let tag = r.read_u8()?;
            let op = match tag {
                1 => VibeGpuOp::SetPipeline {
                    pipeline_id: r.read_u64()?,
                },
                2 => VibeGpuOp::SetViewport {
                    x: r.read_i32()?,
                    y: r.read_i32()?,
                    width: r.read_u32()?,
                    height: r.read_u32()?,
                    min_depth: r.read_f32()?,
                    max_depth: r.read_f32()?,
                },
                3 => VibeGpuOp::SetScissor {
                    enabled: r.read_u8()? != 0,
                    x: r.read_i32()?,
                    y: r.read_i32()?,
                    width: r.read_u32()?,
                    height: r.read_u32()?,
                },
                4 => VibeGpuOp::SetBlend(BlendState {
                    enabled: r.read_u8()? != 0,
                    src_rgb: BlendFactor::from_u8(r.read_u8()?)?,
                    dst_rgb: BlendFactor::from_u8(r.read_u8()?)?,
                    src_alpha: BlendFactor::from_u8(r.read_u8()?)?,
                    dst_alpha: BlendFactor::from_u8(r.read_u8()?)?,
                    op_rgb: BlendOp::from_u8(r.read_u8()?)?,
                    op_alpha: BlendOp::from_u8(r.read_u8()?)?,
                }),
                5 => VibeGpuOp::SetDepthStencil(DepthStencilState {
                    depth_test: r.read_u8()? != 0,
                    depth_write: r.read_u8()? != 0,
                    depth_func: CompareFunc::from_u8(r.read_u8()?)?,
                    stencil_test: r.read_u8()? != 0,
                    stencil_func: CompareFunc::from_u8(r.read_u8()?)?,
                    stencil_ref: r.read_u8()?,
                    stencil_mask: r.read_u8()?,
                }),
                6 => VibeGpuOp::BindVertexBuffer {
                    slot: r.read_u8()?,
                    buffer_id: r.read_u32()?,
                    offset: r.read_u32()?,
                    stride: r.read_u16()?,
                },
                7 => VibeGpuOp::BindIndexBuffer {
                    buffer_id: r.read_u32()?,
                    offset: r.read_u32()?,
                    format: IndexFormat::from_u8(r.read_u8()?)?,
                },
                8 => VibeGpuOp::BindTexture {
                    unit: r.read_u8()?,
                    texture_id: r.read_u32()?,
                    sampler_id: r.read_u32()?,
                },
                9 => {
                    let slot = r.read_u8()?;
                    let len = r.read_u32()? as usize;
                    let data = r.read_bytes(len)?.to_vec();
                    VibeGpuOp::SetUniformBlock { slot, data }
                }
                10 => VibeGpuOp::Clear {
                    mask: r.read_u8()?,
                    color: [r.read_f32()?, r.read_f32()?, r.read_f32()?, r.read_f32()?],
                    depth: r.read_f32()?,
                    stencil: r.read_u8()?,
                },
                11 => VibeGpuOp::Draw {
                    topology: Topology::from_u8(r.read_u8()?)?,
                    first_vertex: r.read_u32()?,
                    vertex_count: r.read_u32()?,
                },
                12 => VibeGpuOp::DrawIndexed {
                    topology: Topology::from_u8(r.read_u8()?)?,
                    index_count: r.read_u32()?,
                    first_index: r.read_u32()?,
                    base_vertex: r.read_i32()?,
                },
                13 => VibeGpuOp::DrawInstanced {
                    topology: Topology::from_u8(r.read_u8()?)?,
                    first_vertex: r.read_u32()?,
                    vertex_count: r.read_u32()?,
                    instance_count: r.read_u32()?,
                    first_instance: r.read_u32()?,
                },
                14 => VibeGpuOp::Blit {
                    src_fb: r.read_u32()?,
                    dst_fb: r.read_u32()?,
                    src_rect: [r.read_i32()?, r.read_i32()?, r.read_i32()?, r.read_i32()?],
                    dst_rect: [r.read_i32()?, r.read_i32()?, r.read_i32()?, r.read_i32()?],
                    mask: r.read_u8()?,
                    filter: BlitFilter::from_u8(r.read_u8()?)?,
                },
                15 => VibeGpuOp::Barrier {
                    flags: r.read_u32()?,
                },
                other => return Err(DecodeError::UnknownOpcode(other)),
            };
            ops.push(op);
        }

        if r.remaining() != 0 {
            return Err(DecodeError::TrailingBytes(r.remaining()));
        }

        Ok(Self { ops })
    }
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    fn read_bytes(&mut self, n: usize) -> Result<&'a [u8], DecodeError> {
        let end = self.pos.checked_add(n).ok_or(DecodeError::UnexpectedEof)?;
        if end > self.data.len() {
            return Err(DecodeError::UnexpectedEof);
        }
        let slice = &self.data[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_u8(&mut self) -> Result<u8, DecodeError> {
        Ok(self.read_bytes(1)?[0])
    }

    fn read_u16(&mut self) -> Result<u16, DecodeError> {
        let b: [u8; 2] = self.read_bytes(2)?.try_into().unwrap();
        Ok(u16::from_le_bytes(b))
    }

    fn read_u32(&mut self) -> Result<u32, DecodeError> {
        let b: [u8; 4] = self.read_bytes(4)?.try_into().unwrap();
        Ok(u32::from_le_bytes(b))
    }

    fn read_i32(&mut self) -> Result<i32, DecodeError> {
        let b: [u8; 4] = self.read_bytes(4)?.try_into().unwrap();
        Ok(i32::from_le_bytes(b))
    }

    fn read_u64(&mut self) -> Result<u64, DecodeError> {
        let b: [u8; 8] = self.read_bytes(8)?.try_into().unwrap();
        Ok(u64::from_le_bytes(b))
    }

    fn read_f32(&mut self) -> Result<f32, DecodeError> {
        let b: [u8; 4] = self.read_bytes(4)?.try_into().unwrap();
        Ok(f32::from_le_bytes(b))
    }
}
