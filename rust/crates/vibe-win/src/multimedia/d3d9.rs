//! Direct3D 9 (`d3d9.dll`) state machine and optimized draw command recorder.
//!
//! Implements `Direct3D9`, `D3D9Device`, adapter capabilities, render states,
//! texture stages, sampler states, vertex/index buffers, 2D textures, viewport,
//! matrix transforms, and scene/present command recording with state
//! deduplication and dirty-state coalescing.
//!
//! Zero external dependencies; compiles cleanly on `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::BTreeMap;

/// Standard Direct3D 9 SDK version constant (`D3D_SDK_VERSION`).
pub const D3D_SDK_VERSION: u32 = 32;

/// Default adapter ordinal (`D3DADAPTER_DEFAULT`).
pub const D3DADAPTER_DEFAULT: u32 = 0;

/// Maximum simultaneous texture stages exposed by the device.
pub const D3D9_MAX_TEXTURE_STAGES: usize = 8;

/// Maximum simultaneous vertex streams exposed by the device.
pub const D3D9_MAX_STREAMS: usize = 16;

/// Direct3D 9 HRESULT error codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3d9Error {
    InvalidCall,
    NotAvailable,
    OutOfVideoMemory,
    OutOfMemory,
    DeviceLost,
    InvalidHandle,
    ResourceLocked,
    ResourceNotLocked,
    SceneAlreadyActive,
    SceneNotActive,
    UnsupportedFormat,
}

impl D3d9Error {
    /// Returns the numeric Windows HRESULT value for this error.
    pub const fn hresult(self) -> u32 {
        match self {
            Self::InvalidCall
            | Self::InvalidHandle
            | Self::ResourceLocked
            | Self::ResourceNotLocked
            | Self::SceneAlreadyActive
            | Self::SceneNotActive => 0x8876_086C, // D3DERR_INVALIDCALL
            Self::NotAvailable | Self::UnsupportedFormat => 0x8876_086A, // D3DERR_NOTAVAILABLE
            Self::OutOfVideoMemory => 0x8876_017C, // D3DERR_OUTOFVIDEOMEMORY
            Self::OutOfMemory => 0x8007_000E, // E_OUTOFMEMORY
            Self::DeviceLost => 0x8876_0868, // D3DERR_DEVICELOST
        }
    }
}

/// Surface and index buffer formats (`D3DFORMAT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3dFormat {
    Unknown,
    R8G8B8,
    A8R8G8B8,
    X8R8G8B8,
    R5G6B5,
    A1R5G5B5,
    A4R4G4B4,
    L8,
    D16,
    D24S8,
    D32,
    Index16,
    Index32,
    Dxt1,
    Dxt3,
    Dxt5,
}

impl D3dFormat {
    /// Bytes per pixel for uncompressed formats, or `None` for block-compressed formats.
    pub const fn bytes_per_pixel(self) -> Option<usize> {
        match self {
            Self::L8 => Some(1),
            Self::R5G6B5 | Self::A1R5G5B5 | Self::A4R4G4B4 | Self::D16 | Self::Index16 => Some(2),
            Self::R8G8B8 => Some(3),
            Self::A8R8G8B8 | Self::X8R8G8B8 | Self::D24S8 | Self::D32 | Self::Index32 => Some(4),
            Self::Unknown | Self::Dxt1 | Self::Dxt3 | Self::Dxt5 => None,
        }
    }

    /// Computes byte size for a 2D surface of `width` x `height`.
    pub const fn surface_byte_size(self, width: u32, height: u32) -> usize {
        match self.bytes_per_pixel() {
            Some(bpp) => (width as usize) * (height as usize) * bpp,
            None => {
                let bw = (width as usize).div_ceil(4);
                let bh = (height as usize).div_ceil(4);
                match self {
                    Self::Dxt1 => bw * bh * 8,
                    Self::Dxt3 | Self::Dxt5 => bw * bh * 16,
                    _ => 0,
                }
            }
        }
    }

    /// True if this format is a depth or depth-stencil format.
    pub const fn is_depth(self) -> bool {
        matches!(self, Self::D16 | Self::D24S8 | Self::D32)
    }
}

/// Memory pool for Direct3D 9 resources (`D3DPOOL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3dPool {
    Default,
    Managed,
    SystemMem,
    Scratch,
}

/// Resource usage flags (`D3DUSAGE_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct D3dUsage(pub u32);

impl D3dUsage {
    pub const NONE: Self = Self(0);
    pub const RENDER_TARGET: Self = Self(0x0000_0001);
    pub const DEPTH_STENCIL: Self = Self(0x0000_0002);
    pub const WRITEONLY: Self = Self(0x0000_0008);
    pub const SOFTWAREPROCESSING: Self = Self(0x0000_0010);
    pub const DYNAMIC: Self = Self(0x0000_0200);
    pub const AUTOGENMIPMAP: Self = Self(0x0000_0400);

    pub const fn contains(self, other: Self) -> bool {
        (self.0 & other.0) == other.0
    }
}

/// Primitive topology (`D3DPRIMITIVETYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3dPrimitiveType {
    PointList = 1,
    LineList = 2,
    LineStrip = 3,
    TriangleList = 4,
    TriangleStrip = 5,
    TriangleFan = 6,
}

impl D3dPrimitiveType {
    /// Number of vertices consumed for `primitive_count` primitives.
    pub const fn vertex_count(self, primitive_count: u32) -> u32 {
        if primitive_count == 0 {
            return 0;
        }
        match self {
            Self::PointList => primitive_count,
            Self::LineList => primitive_count.saturating_mul(2),
            Self::LineStrip => primitive_count.saturating_add(1),
            Self::TriangleList => primitive_count.saturating_mul(3),
            Self::TriangleStrip | Self::TriangleFan => primitive_count.saturating_add(2),
        }
    }
}

/// Clear target flags (`D3DCLEAR_*`).
pub const D3DCLEAR_TARGET: u32 = 0x0000_0001;
pub const D3DCLEAR_ZBUFFER: u32 = 0x0000_0002;
pub const D3DCLEAR_STENCIL: u32 = 0x0000_0004;

/// Transform matrix slots (`D3DTRANSFORMSTATETYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum D3dTransformState {
    View = 2,
    Projection = 3,
    Texture0 = 16,
    Texture1 = 17,
    Texture2 = 18,
    Texture3 = 19,
    Texture4 = 20,
    Texture5 = 21,
    Texture6 = 22,
    Texture7 = 23,
    World = 256,
    World1 = 257,
    World2 = 258,
    World3 = 259,
}

/// Render state identifiers (`D3DRENDERSTATETYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum D3dRenderState {
    ZEnable = 7,
    FillMode = 8,
    ShadeMode = 9,
    ZWriteEnable = 14,
    AlphaTestEnable = 15,
    SrcBlend = 19,
    DestBlend = 20,
    CullMode = 22,
    ZFunc = 23,
    AlphaRef = 24,
    AlphaFunc = 25,
    DitherEnable = 26,
    AlphaBlendEnable = 27,
    FogEnable = 28,
    SpecularEnable = 29,
    FogColor = 34,
    FogTableMode = 35,
    FogStart = 36,
    FogEnd = 37,
    FogDensity = 38,
    StencilEnable = 52,
    StencilFail = 53,
    StencilZFail = 54,
    StencilPass = 55,
    StencilFunc = 56,
    StencilRef = 57,
    StencilMask = 58,
    StencilWriteMask = 59,
    TextureFactor = 60,
    Lighting = 137,
    Ambient = 139,
    ColorVertex = 141,
    NormalizeNormals = 143,
    ColorWriteEnable = 168,
    BlendOp = 171,
    ScissorTestEnable = 174,
}

/// Texture stage state identifiers (`D3DTEXTURESTAGESTATETYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum D3dTextureStageState {
    ColorOp = 1,
    ColorArg1 = 2,
    ColorArg2 = 3,
    AlphaOp = 4,
    AlphaArg1 = 5,
    AlphaArg2 = 6,
    TexCoordIndex = 11,
    TextureTransformFlags = 24,
    ColorArg0 = 26,
    AlphaArg0 = 27,
    ResultArg = 28,
    Constant = 32,
}

/// Sampler state identifiers (`D3DSAMPLERSTATETYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum D3dSamplerState {
    AddressU = 1,
    AddressV = 2,
    AddressW = 3,
    BorderColor = 4,
    MagFilter = 5,
    MinFilter = 6,
    MipFilter = 7,
    MipMapLodBias = 8,
    MaxMipLevel = 9,
    MaxAnisotropy = 10,
    SrgbTexture = 11,
}

/// Viewport specification (`D3DVIEWPORT9`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3dViewport {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub min_z: f32,
    pub max_z: f32,
}

impl D3dViewport {
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
            min_z: 0.0,
            max_z: 1.0,
        }
    }
}

/// Integer rectangle (`RECT` / `D3DRECT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3dRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// Row-major 4x4 matrix (`D3DMATRIX`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3dMatrix {
    pub m: [[f32; 4]; 4],
}

impl D3dMatrix {
    pub const fn identity() -> Self {
        Self {
            m: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    pub const fn translation(x: f32, y: f32, z: f32) -> Self {
        Self {
            m: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [x, y, z, 1.0],
            ],
        }
    }

    pub const fn scaling(sx: f32, sy: f32, sz: f32) -> Self {
        Self {
            m: [
                [sx, 0.0, 0.0, 0.0],
                [0.0, sy, 0.0, 0.0],
                [0.0, 0.0, sz, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// Left-handed perspective projection matrix (`D3DXMatrixPerspectiveFovLH`).
    pub fn perspective_fov_lh(fov_y_rad: f32, aspect: f32, z_near: f32, z_far: f32) -> Self {
        let y_scale = 1.0 / (fov_y_rad * 0.5).tan();
        let x_scale = y_scale / aspect;
        let q = z_far / (z_far - z_near);
        Self {
            m: [
                [x_scale, 0.0, 0.0, 0.0],
                [0.0, y_scale, 0.0, 0.0],
                [0.0, 0.0, q, 1.0],
                [0.0, 0.0, -z_near * q, 0.0],
            ],
        }
    }

    /// Row-major matrix multiplication (`self * rhs`).
    pub fn multiply(&self, rhs: &Self) -> Self {
        let mut out = [[0.0f32; 4]; 4];
        for r in 0..4 {
            for c in 0..4 {
                out[r][c] = self.m[r][0] * rhs.m[0][c]
                    + self.m[r][1] * rhs.m[1][c]
                    + self.m[r][2] * rhs.m[2][c]
                    + self.m[r][3] * rhs.m[3][c];
            }
        }
        Self { m: out }
    }
}

/// Display mode (`D3DDISPLAYMODE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3dDisplayMode {
    pub width: u32,
    pub height: u32,
    pub refresh_rate: u32,
    pub format: D3dFormat,
}

/// Adapter identity (`D3DADAPTER_IDENTIFIER9`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3dAdapterIdentifier {
    pub driver: String,
    pub description: String,
    pub device_name: String,
    pub vendor_id: u32,
    pub device_id: u32,
    pub subsys_id: u32,
    pub revision: u32,
    pub driver_version: u64,
}

/// Hardware capability summary (`D3DCAPS9`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3dCaps9 {
    pub adapter_ordinal: u32,
    pub max_texture_width: u32,
    pub max_texture_height: u32,
    pub max_texture_repeat: u32,
    pub max_anisotropy: u32,
    pub max_active_lights: u32,
    pub max_user_clip_planes: u32,
    pub max_vertex_blend_matrices: u32,
    pub max_simultaneous_textures: u32,
    pub max_texture_blend_stages: u32,
    pub max_streams: u32,
    pub max_stream_stride: u32,
    pub max_primitive_count: u32,
    pub max_vertex_index: u32,
    pub vertex_shader_version: u32,
    pub pixel_shader_version: u32,
    pub num_simultaneous_rts: u32,
}

impl D3dCaps9 {
    /// Shader Model 3.0 feature profile for the vibeOS virtual adapter.
    pub const fn shader_model_3(adapter_ordinal: u32) -> Self {
        Self {
            adapter_ordinal,
            max_texture_width: 4096,
            max_texture_height: 4096,
            max_texture_repeat: 8192,
            max_anisotropy: 16,
            max_active_lights: 8,
            max_user_clip_planes: 6,
            max_vertex_blend_matrices: 4,
            max_simultaneous_textures: D3D9_MAX_TEXTURE_STAGES as u32,
            max_texture_blend_stages: D3D9_MAX_TEXTURE_STAGES as u32,
            max_streams: D3D9_MAX_STREAMS as u32,
            max_stream_stride: 255,
            max_primitive_count: 1_048_575,
            max_vertex_index: 1_048_575,
            vertex_shader_version: 0xFFFE_0300, // vs_3_0
            pixel_shader_version: 0xFFFF_0300,  // ps_3_0
            num_simultaneous_rts: 4,
        }
    }
}

/// Presentation parameters (`D3DPRESENT_PARAMETERS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3dPresentParameters {
    pub back_buffer_width: u32,
    pub back_buffer_height: u32,
    pub back_buffer_format: D3dFormat,
    pub back_buffer_count: u32,
    pub windowed: bool,
    pub enable_auto_depth_stencil: bool,
    pub auto_depth_stencil_format: D3dFormat,
    pub presentation_interval: u32,
}

impl Default for D3dPresentParameters {
    fn default() -> Self {
        Self {
            back_buffer_width: 800,
            back_buffer_height: 600,
            back_buffer_format: D3dFormat::A8R8G8B8,
            back_buffer_count: 1,
            windowed: true,
            enable_auto_depth_stencil: true,
            auto_depth_stencil_format: D3dFormat::D24S8,
            presentation_interval: 1,
        }
    }
}

/// Handle for a Direct3D 9 vertex buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct VertexBufferHandle(pub u32);

/// Handle for a Direct3D 9 index buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct IndexBufferHandle(pub u32);

/// Handle for a Direct3D 9 2D texture.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TextureHandle(pub u32);

/// Vertex buffer resource (`IDirect3DVertexBuffer9`).
#[derive(Debug, Clone)]
pub struct D3d9VertexBuffer {
    pub handle: VertexBufferHandle,
    pub length: usize,
    pub usage: D3dUsage,
    pub fvf: u32,
    pub pool: D3dPool,
    pub data: Vec<u8>,
    pub locked: bool,
}

/// Index buffer resource (`IDirect3DIndexBuffer9`).
#[derive(Debug, Clone)]
pub struct D3d9IndexBuffer {
    pub handle: IndexBufferHandle,
    pub length: usize,
    pub usage: D3dUsage,
    pub format: D3dFormat,
    pub pool: D3dPool,
    pub data: Vec<u8>,
    pub locked: bool,
}

/// Single mip level of a 2D texture.
#[derive(Debug, Clone)]
pub struct D3d9MipLevel {
    pub width: u32,
    pub height: u32,
    pub pitch: usize,
    pub data: Vec<u8>,
    pub locked: bool,
}

/// 2D texture resource (`IDirect3DTexture9`).
#[derive(Debug, Clone)]
pub struct D3d9Texture2D {
    pub handle: TextureHandle,
    pub width: u32,
    pub height: u32,
    pub format: D3dFormat,
    pub usage: D3dUsage,
    pub pool: D3dPool,
    pub levels: Vec<D3d9MipLevel>,
}

/// Bound vertex stream source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3d9StreamSource {
    pub buffer: VertexBufferHandle,
    pub offset_in_bytes: u32,
    pub stride: u32,
}

/// Recorded Direct3D 9 command stream entry.
#[derive(Debug, Clone, PartialEq)]
pub enum D3d9DrawCommand {
    Clear {
        rects: Vec<D3dRect>,
        flags: u32,
        color: u32,
        z: f32,
        stencil: u32,
    },
    SetViewport(D3dViewport),
    SetScissorRect(D3dRect),
    SetTransform {
        state: D3dTransformState,
        matrix: D3dMatrix,
    },
    SetRenderState {
        state: D3dRenderState,
        value: u32,
    },
    SetTexture {
        stage: u32,
        texture: Option<TextureHandle>,
    },
    SetTextureStageState {
        stage: u32,
        state: D3dTextureStageState,
        value: u32,
    },
    SetSamplerState {
        stage: u32,
        state: D3dSamplerState,
        value: u32,
    },
    SetFvf(u32),
    SetStreamSource {
        stream: u32,
        source: Option<D3d9StreamSource>,
    },
    SetIndices(Option<IndexBufferHandle>),
    DrawPrimitive {
        primitive_type: D3dPrimitiveType,
        start_vertex: u32,
        primitive_count: u32,
    },
    DrawIndexedPrimitive {
        primitive_type: D3dPrimitiveType,
        base_vertex_index: i32,
        min_vertex_index: u32,
        num_vertices: u32,
        start_index: u32,
        primitive_count: u32,
    },
    DrawPrimitiveUp {
        primitive_type: D3dPrimitiveType,
        primitive_count: u32,
        stride: u32,
        vertex_data: Vec<u8>,
    },
    Present {
        frame_index: u64,
    },
}

/// Telemetry for a presented frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct D3d9FrameStats {
    pub frame_index: u64,
    pub draw_calls: u32,
    pub primitives_submitted: u64,
    pub state_changes_recorded: u32,
    pub state_changes_elided: u32,
    pub commands_recorded: usize,
}

/// Direct3D 9 factory (`IDirect3D9`).
#[derive(Debug, Clone)]
pub struct Direct3D9 {
    sdk_version: u32,
    adapters: Vec<(D3dAdapterIdentifier, D3dCaps9, Vec<D3dDisplayMode>)>,
}

impl Direct3D9 {
    /// Creates a Direct3D 9 interface (`Direct3DCreate9`).
    pub fn new(sdk_version: u32) -> Result<Self, D3d9Error> {
        if sdk_version == 0 {
            return Err(D3d9Error::InvalidCall);
        }
        let ident = D3dAdapterIdentifier {
            driver: String::from("vibed3d9.dll"),
            description: String::from("vibeOS Direct3D 9 Virtual Adapter"),
            device_name: String::from("\\\\.\\DISPLAY1"),
            vendor_id: 0x1B36,
            device_id: 0x0009,
            subsys_id: 0x0001,
            revision: 1,
            driver_version: (9u64 << 48) | (14u64 << 32) | (10u64 << 16) | 1,
        };
        let caps = D3dCaps9::shader_model_3(D3DADAPTER_DEFAULT);
        let modes = vec![
            D3dDisplayMode {
                width: 640,
                height: 480,
                refresh_rate: 60,
                format: D3dFormat::X8R8G8B8,
            },
            D3dDisplayMode {
                width: 800,
                height: 600,
                refresh_rate: 60,
                format: D3dFormat::X8R8G8B8,
            },
            D3dDisplayMode {
                width: 1024,
                height: 768,
                refresh_rate: 60,
                format: D3dFormat::X8R8G8B8,
            },
            D3dDisplayMode {
                width: 1280,
                height: 720,
                refresh_rate: 60,
                format: D3dFormat::X8R8G8B8,
            },
            D3dDisplayMode {
                width: 1920,
                height: 1080,
                refresh_rate: 60,
                format: D3dFormat::X8R8G8B8,
            },
        ];
        Ok(Self {
            sdk_version,
            adapters: vec![(ident, caps, modes)],
        })
    }

    pub const fn sdk_version(&self) -> u32 {
        self.sdk_version
    }

    pub fn adapter_count(&self) -> u32 {
        self.adapters.len() as u32
    }

    pub fn adapter_identifier(&self, adapter: u32) -> Result<&D3dAdapterIdentifier, D3d9Error> {
        self.adapters
            .get(adapter as usize)
            .map(|(id, _, _)| id)
            .ok_or(D3d9Error::InvalidCall)
    }

    pub fn device_caps(&self, adapter: u32) -> Result<D3dCaps9, D3d9Error> {
        self.adapters
            .get(adapter as usize)
            .map(|(_, caps, _)| *caps)
            .ok_or(D3d9Error::InvalidCall)
    }

    pub fn adapter_display_mode(&self, adapter: u32) -> Result<D3dDisplayMode, D3d9Error> {
        let (_, _, modes) = self
            .adapters
            .get(adapter as usize)
            .ok_or(D3d9Error::InvalidCall)?;
        modes
            .get(2)
            .or_else(|| modes.first())
            .copied()
            .ok_or(D3d9Error::NotAvailable)
    }

    pub fn adapter_modes(&self, adapter: u32, format: D3dFormat) -> Result<Vec<D3dDisplayMode>, D3d9Error> {
        let (_, _, modes) = self
            .adapters
            .get(adapter as usize)
            .ok_or(D3d9Error::InvalidCall)?;
        Ok(modes.iter().copied().filter(|m| m.format == format).collect())
    }

    /// Creates a Direct3D 9 rendering device (`IDirect3D9::CreateDevice`).
    pub fn create_device(
        &self,
        adapter: u32,
        params: D3dPresentParameters,
    ) -> Result<D3D9Device, D3d9Error> {
        let caps = self.device_caps(adapter)?;
        if params.back_buffer_width == 0 || params.back_buffer_height == 0 {
            return Err(D3d9Error::InvalidCall);
        }
        Ok(D3D9Device::new(caps, params))
    }
}

#[derive(Debug, Clone)]
struct D3d9PipelineState {
    viewport: D3dViewport,
    scissor_rect: D3dRect,
    transforms: BTreeMap<D3dTransformState, D3dMatrix>,
    render_states: BTreeMap<D3dRenderState, u32>,
    textures: [Option<TextureHandle>; D3D9_MAX_TEXTURE_STAGES],
    texture_stage_states: [BTreeMap<D3dTextureStageState, u32>; D3D9_MAX_TEXTURE_STAGES],
    sampler_states: [BTreeMap<D3dSamplerState, u32>; D3D9_MAX_TEXTURE_STAGES],
    fvf: u32,
    streams: [Option<D3d9StreamSource>; D3D9_MAX_STREAMS],
    indices: Option<IndexBufferHandle>,
}

impl D3d9PipelineState {
    fn default_for(params: &D3dPresentParameters) -> Self {
        let mut render_states = BTreeMap::new();
        render_states.insert(
            D3dRenderState::ZEnable,
            u32::from(params.enable_auto_depth_stencil),
        );
        render_states.insert(D3dRenderState::FillMode, 3); // D3DFILL_SOLID
        render_states.insert(D3dRenderState::ShadeMode, 2); // D3DSHADE_GOURAUD
        render_states.insert(D3dRenderState::ZWriteEnable, 1);
        render_states.insert(D3dRenderState::CullMode, 3); // D3DCULL_CCW
        render_states.insert(D3dRenderState::ZFunc, 4); // D3DCMP_LESSEQUAL
        render_states.insert(D3dRenderState::AlphaBlendEnable, 0);
        render_states.insert(D3dRenderState::SrcBlend, 2); // D3DBLEND_ONE
        render_states.insert(D3dRenderState::DestBlend, 1); // D3DBLEND_ZERO
        render_states.insert(D3dRenderState::Lighting, 1);
        render_states.insert(D3dRenderState::ColorWriteEnable, 0xF);

        let mut transforms = BTreeMap::new();
        transforms.insert(D3dTransformState::World, D3dMatrix::identity());
        transforms.insert(D3dTransformState::View, D3dMatrix::identity());
        transforms.insert(D3dTransformState::Projection, D3dMatrix::identity());

        let mut texture_stage_states: [BTreeMap<D3dTextureStageState, u32>; D3D9_MAX_TEXTURE_STAGES] =
            std::array::from_fn(|_| BTreeMap::new());
        // Stage 0 defaults to MODULATE(TEXTURE, CURRENT); stages 1..7 default to DISABLE.
        texture_stage_states[0].insert(D3dTextureStageState::ColorOp, 4); // D3DTOP_MODULATE
        texture_stage_states[0].insert(D3dTextureStageState::ColorArg1, 2); // D3DTA_TEXTURE
        texture_stage_states[0].insert(D3dTextureStageState::ColorArg2, 1); // D3DTA_CURRENT
        texture_stage_states[0].insert(D3dTextureStageState::AlphaOp, 2); // D3DTOP_SELECTARG1
        texture_stage_states[0].insert(D3dTextureStageState::AlphaArg1, 2);
        texture_stage_states[0].insert(D3dTextureStageState::AlphaArg2, 1);
        for stage in texture_stage_states.iter_mut().skip(1) {
            stage.insert(D3dTextureStageState::ColorOp, 1); // D3DTOP_DISABLE
            stage.insert(D3dTextureStageState::AlphaOp, 1);
        }

        let sampler_states: [BTreeMap<D3dSamplerState, u32>; D3D9_MAX_TEXTURE_STAGES] =
            std::array::from_fn(|_| {
                let mut m = BTreeMap::new();
                m.insert(D3dSamplerState::AddressU, 1); // D3DTADDRESS_WRAP
                m.insert(D3dSamplerState::AddressV, 1);
                m.insert(D3dSamplerState::AddressW, 1);
                m.insert(D3dSamplerState::MagFilter, 1); // D3DTEXF_POINT
                m.insert(D3dSamplerState::MinFilter, 1);
                m.insert(D3dSamplerState::MipFilter, 0); // D3DTEXF_NONE
                m.insert(D3dSamplerState::MaxAnisotropy, 1);
                m
            });

        Self {
            viewport: D3dViewport::new(0, 0, params.back_buffer_width, params.back_buffer_height),
            scissor_rect: D3dRect {
                left: 0,
                top: 0,
                right: params.back_buffer_width as i32,
                bottom: params.back_buffer_height as i32,
            },
            transforms,
            render_states,
            textures: [None; D3D9_MAX_TEXTURE_STAGES],
            texture_stage_states,
            sampler_states,
            fvf: 0,
            streams: [None; D3D9_MAX_STREAMS],
            indices: None,
        }
    }
}

/// Direct3D 9 rendering device (`IDirect3DDevice9`).
///
/// Tracks pending vs. committed pipeline state so redundant state updates and
/// overwritten changes before a draw call are automatically coalesced out of
/// the recorded command stream.
#[derive(Debug)]
pub struct D3D9Device {
    caps: D3dCaps9,
    present_params: D3dPresentParameters,
    in_scene: bool,
    device_lost: bool,
    frame_index: u64,
    next_handle: u32,
    vertex_buffers: BTreeMap<VertexBufferHandle, D3d9VertexBuffer>,
    index_buffers: BTreeMap<IndexBufferHandle, D3d9IndexBuffer>,
    textures: BTreeMap<TextureHandle, D3d9Texture2D>,
    pending: D3d9PipelineState,
    committed: D3d9PipelineState,
    commands: Vec<D3d9DrawCommand>,
    last_presented_commands: Vec<D3d9DrawCommand>,
    current_stats: D3d9FrameStats,
    last_frame_stats: D3d9FrameStats,
}

impl D3D9Device {
    fn new(caps: D3dCaps9, present_params: D3dPresentParameters) -> Self {
        let initial = D3d9PipelineState::default_for(&present_params);
        Self {
            caps,
            present_params,
            in_scene: false,
            device_lost: false,
            frame_index: 0,
            next_handle: 1,
            vertex_buffers: BTreeMap::new(),
            index_buffers: BTreeMap::new(),
            textures: BTreeMap::new(),
            committed: initial.clone(),
            pending: initial,
            commands: Vec::new(),
            last_presented_commands: Vec::new(),
            current_stats: D3d9FrameStats::default(),
            last_frame_stats: D3d9FrameStats::default(),
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        id
    }

    pub const fn caps(&self) -> D3dCaps9 {
        self.caps
    }

    pub const fn present_parameters(&self) -> D3dPresentParameters {
        self.present_params
    }

    pub const fn in_scene(&self) -> bool {
        self.in_scene
    }

    pub const fn frame_index(&self) -> u64 {
        self.frame_index
    }

    pub fn last_presented_commands(&self) -> &[D3d9DrawCommand] {
        &self.last_presented_commands
    }

    pub const fn last_frame_stats(&self) -> D3d9FrameStats {
        self.last_frame_stats
    }

    pub fn test_cooperative_level(&self) -> Result<(), D3d9Error> {
        if self.device_lost {
            Err(D3d9Error::DeviceLost)
        } else {
            Ok(())
        }
    }

    /// Resets the device with new presentation parameters and releases `D3DPOOL_DEFAULT` resources.
    pub fn reset(&mut self, params: D3dPresentParameters) -> Result<(), D3d9Error> {
        if params.back_buffer_width == 0 || params.back_buffer_height == 0 {
            return Err(D3d9Error::InvalidCall);
        }
        self.vertex_buffers.retain(|_, vb| vb.pool != D3dPool::Default);
        self.index_buffers.retain(|_, ib| ib.pool != D3dPool::Default);
        self.textures.retain(|_, tex| tex.pool != D3dPool::Default);
        self.present_params = params;
        self.in_scene = false;
        self.device_lost = false;
        let fresh = D3d9PipelineState::default_for(&params);
        self.pending = fresh.clone();
        self.committed = fresh;
        self.commands.clear();
        self.current_stats = D3d9FrameStats {
            frame_index: self.frame_index,
            ..D3d9FrameStats::default()
        };
        Ok(())
    }

    // ---- Resource creation and locking ----

    pub fn create_vertex_buffer(
        &mut self,
        length: usize,
        usage: D3dUsage,
        fvf: u32,
        pool: D3dPool,
    ) -> Result<VertexBufferHandle, D3d9Error> {
        if length == 0 {
            return Err(D3d9Error::InvalidCall);
        }
        let handle = VertexBufferHandle(self.alloc_id());
        self.vertex_buffers.insert(
            handle,
            D3d9VertexBuffer {
                handle,
                length,
                usage,
                fvf,
                pool,
                data: vec![0u8; length],
                locked: false,
            },
        );
        Ok(handle)
    }

    pub fn lock_vertex_buffer(&mut self, handle: VertexBufferHandle) -> Result<&mut [u8], D3d9Error> {
        let vb = self
            .vertex_buffers
            .get_mut(&handle)
            .ok_or(D3d9Error::InvalidHandle)?;
        if vb.locked {
            return Err(D3d9Error::ResourceLocked);
        }
        vb.locked = true;
        Ok(&mut vb.data)
    }

    pub fn unlock_vertex_buffer(&mut self, handle: VertexBufferHandle) -> Result<(), D3d9Error> {
        let vb = self
            .vertex_buffers
            .get_mut(&handle)
            .ok_or(D3d9Error::InvalidHandle)?;
        if !vb.locked {
            return Err(D3d9Error::ResourceNotLocked);
        }
        vb.locked = false;
        Ok(())
    }

    pub fn vertex_buffer(&self, handle: VertexBufferHandle) -> Option<&D3d9VertexBuffer> {
        self.vertex_buffers.get(&handle)
    }

    pub fn release_vertex_buffer(&mut self, handle: VertexBufferHandle) -> bool {
        for slot in &mut self.pending.streams {
            if slot.map(|s| s.buffer) == Some(handle) {
                *slot = None;
            }
        }
        self.vertex_buffers.remove(&handle).is_some()
    }

    pub fn create_index_buffer(
        &mut self,
        length: usize,
        usage: D3dUsage,
        format: D3dFormat,
        pool: D3dPool,
    ) -> Result<IndexBufferHandle, D3d9Error> {
        if length == 0 || !matches!(format, D3dFormat::Index16 | D3dFormat::Index32) {
            return Err(D3d9Error::InvalidCall);
        }
        let handle = IndexBufferHandle(self.alloc_id());
        self.index_buffers.insert(
            handle,
            D3d9IndexBuffer {
                handle,
                length,
                usage,
                format,
                pool,
                data: vec![0u8; length],
                locked: false,
            },
        );
        Ok(handle)
    }

    pub fn lock_index_buffer(&mut self, handle: IndexBufferHandle) -> Result<&mut [u8], D3d9Error> {
        let ib = self
            .index_buffers
            .get_mut(&handle)
            .ok_or(D3d9Error::InvalidHandle)?;
        if ib.locked {
            return Err(D3d9Error::ResourceLocked);
        }
        ib.locked = true;
        Ok(&mut ib.data)
    }

    pub fn unlock_index_buffer(&mut self, handle: IndexBufferHandle) -> Result<(), D3d9Error> {
        let ib = self
            .index_buffers
            .get_mut(&handle)
            .ok_or(D3d9Error::InvalidHandle)?;
        if !ib.locked {
            return Err(D3d9Error::ResourceNotLocked);
        }
        ib.locked = false;
        Ok(())
    }

    pub fn index_buffer(&self, handle: IndexBufferHandle) -> Option<&D3d9IndexBuffer> {
        self.index_buffers.get(&handle)
    }

    pub fn release_index_buffer(&mut self, handle: IndexBufferHandle) -> bool {
        if self.pending.indices == Some(handle) {
            self.pending.indices = None;
        }
        self.index_buffers.remove(&handle).is_some()
    }

    /// Creates a 2D texture with `levels` mipmap levels (`0` allocates a full mip chain).
    pub fn create_texture(
        &mut self,
        width: u32,
        height: u32,
        levels: u32,
        usage: D3dUsage,
        format: D3dFormat,
        pool: D3dPool,
    ) -> Result<TextureHandle, D3d9Error> {
        if width == 0
            || height == 0
            || width > self.caps.max_texture_width
            || height > self.caps.max_texture_height
        {
            return Err(D3d9Error::InvalidCall);
        }
        if format == D3dFormat::Unknown {
            return Err(D3d9Error::UnsupportedFormat);
        }
        let max_levels = (width.max(height)).ilog2() + 1;
        let level_count = if levels == 0 {
            max_levels
        } else {
            levels.min(max_levels)
        };

        let mut mip_levels = Vec::with_capacity(level_count as usize);
        let mut w = width;
        let mut h = height;
        for _ in 0..level_count {
            let size = format.surface_byte_size(w, h);
            let pitch = match format.bytes_per_pixel() {
                Some(bpp) => (w as usize) * bpp,
                None => (w as usize).div_ceil(4) * if format == D3dFormat::Dxt1 { 8 } else { 16 },
            };
            mip_levels.push(D3d9MipLevel {
                width: w,
                height: h,
                pitch,
                data: vec![0u8; size],
                locked: false,
            });
            w = (w / 2).max(1);
            h = (h / 2).max(1);
        }

        let handle = TextureHandle(self.alloc_id());
        self.textures.insert(
            handle,
            D3d9Texture2D {
                handle,
                width,
                height,
                format,
                usage,
                pool,
                levels: mip_levels,
            },
        );
        Ok(handle)
    }

    pub fn write_texture_level(
        &mut self,
        handle: TextureHandle,
        level: usize,
        pixels: &[u8],
    ) -> Result<(), D3d9Error> {
        let tex = self.textures.get_mut(&handle).ok_or(D3d9Error::InvalidHandle)?;
        let mip = tex.levels.get_mut(level).ok_or(D3d9Error::InvalidCall)?;
        if mip.data.len() != pixels.len() {
            return Err(D3d9Error::InvalidCall);
        }
        mip.data.copy_from_slice(pixels);
        Ok(())
    }

    pub fn texture(&self, handle: TextureHandle) -> Option<&D3d9Texture2D> {
        self.textures.get(&handle)
    }

    pub fn release_texture(&mut self, handle: TextureHandle) -> bool {
        for slot in &mut self.pending.textures {
            if *slot == Some(handle) {
                *slot = None;
            }
        }
        self.textures.remove(&handle).is_some()
    }

    // ---- Pipeline state setters/getters ----

    pub fn set_render_state(&mut self, state: D3dRenderState, value: u32) {
        if self.pending.render_states.get(&state) == Some(&value) {
            self.current_stats.state_changes_elided += 1;
            return;
        }
        self.pending.render_states.insert(state, value);
    }

    pub fn get_render_state(&self, state: D3dRenderState) -> u32 {
        self.pending.render_states.get(&state).copied().unwrap_or(0)
    }

    pub fn set_texture(&mut self, stage: u32, texture: Option<TextureHandle>) -> Result<(), D3d9Error> {
        let idx = stage as usize;
        if idx >= D3D9_MAX_TEXTURE_STAGES {
            return Err(D3d9Error::InvalidCall);
        }
        if let Some(h) = texture
            && !self.textures.contains_key(&h)
        {
            return Err(D3d9Error::InvalidHandle);
        }
        if self.pending.textures[idx] == texture {
            self.current_stats.state_changes_elided += 1;
            return Ok(());
        }
        self.pending.textures[idx] = texture;
        Ok(())
    }

    pub fn get_texture(&self, stage: u32) -> Result<Option<TextureHandle>, D3d9Error> {
        self.pending
            .textures
            .get(stage as usize)
            .copied()
            .ok_or(D3d9Error::InvalidCall)
    }

    pub fn set_texture_stage_state(
        &mut self,
        stage: u32,
        state: D3dTextureStageState,
        value: u32,
    ) -> Result<(), D3d9Error> {
        let idx = stage as usize;
        if idx >= D3D9_MAX_TEXTURE_STAGES {
            return Err(D3d9Error::InvalidCall);
        }
        if self.pending.texture_stage_states[idx].get(&state) == Some(&value) {
            self.current_stats.state_changes_elided += 1;
            return Ok(());
        }
        self.pending.texture_stage_states[idx].insert(state, value);
        Ok(())
    }

    pub fn get_texture_stage_state(
        &self,
        stage: u32,
        state: D3dTextureStageState,
    ) -> Result<u32, D3d9Error> {
        let idx = stage as usize;
        let map = self
            .pending
            .texture_stage_states
            .get(idx)
            .ok_or(D3d9Error::InvalidCall)?;
        Ok(map.get(&state).copied().unwrap_or(0))
    }

    pub fn set_sampler_state(
        &mut self,
        stage: u32,
        state: D3dSamplerState,
        value: u32,
    ) -> Result<(), D3d9Error> {
        let idx = stage as usize;
        if idx >= D3D9_MAX_TEXTURE_STAGES {
            return Err(D3d9Error::InvalidCall);
        }
        if self.pending.sampler_states[idx].get(&state) == Some(&value) {
            self.current_stats.state_changes_elided += 1;
            return Ok(());
        }
        self.pending.sampler_states[idx].insert(state, value);
        Ok(())
    }

    pub fn get_sampler_state(&self, stage: u32, state: D3dSamplerState) -> Result<u32, D3d9Error> {
        let idx = stage as usize;
        let map = self
            .pending
            .sampler_states
            .get(idx)
            .ok_or(D3d9Error::InvalidCall)?;
        Ok(map.get(&state).copied().unwrap_or(0))
    }

    pub fn set_viewport(&mut self, viewport: D3dViewport) -> Result<(), D3d9Error> {
        if viewport.width == 0 || viewport.height == 0 {
            return Err(D3d9Error::InvalidCall);
        }
        if self.pending.viewport == viewport {
            self.current_stats.state_changes_elided += 1;
            return Ok(());
        }
        self.pending.viewport = viewport;
        Ok(())
    }

    pub const fn get_viewport(&self) -> D3dViewport {
        self.pending.viewport
    }

    pub fn set_scissor_rect(&mut self, rect: D3dRect) -> Result<(), D3d9Error> {
        if rect.right < rect.left || rect.bottom < rect.top {
            return Err(D3d9Error::InvalidCall);
        }
        if self.pending.scissor_rect == rect {
            self.current_stats.state_changes_elided += 1;
            return Ok(());
        }
        self.pending.scissor_rect = rect;
        Ok(())
    }

    pub const fn get_scissor_rect(&self) -> D3dRect {
        self.pending.scissor_rect
    }

    pub fn set_transform(&mut self, state: D3dTransformState, matrix: D3dMatrix) {
        if self.pending.transforms.get(&state) == Some(&matrix) {
            self.current_stats.state_changes_elided += 1;
            return;
        }
        self.pending.transforms.insert(state, matrix);
    }

    pub fn get_transform(&self, state: D3dTransformState) -> D3dMatrix {
        self.pending
            .transforms
            .get(&state)
            .copied()
            .unwrap_or_else(D3dMatrix::identity)
    }

    pub fn multiply_transform(&mut self, state: D3dTransformState, rhs: D3dMatrix) {
        let current = self.get_transform(state);
        self.set_transform(state, current.multiply(&rhs));
    }

    pub fn set_fvf(&mut self, fvf: u32) {
        if self.pending.fvf == fvf {
            self.current_stats.state_changes_elided += 1;
            return;
        }
        self.pending.fvf = fvf;
    }

    pub const fn get_fvf(&self) -> u32 {
        self.pending.fvf
    }

    pub fn set_stream_source(
        &mut self,
        stream: u32,
        buffer: Option<VertexBufferHandle>,
        offset_in_bytes: u32,
        stride: u32,
    ) -> Result<(), D3d9Error> {
        let idx = stream as usize;
        if idx >= D3D9_MAX_STREAMS {
            return Err(D3d9Error::InvalidCall);
        }
        let next = match buffer {
            Some(h) => {
                if !self.vertex_buffers.contains_key(&h) {
                    return Err(D3d9Error::InvalidHandle);
                }
                Some(D3d9StreamSource {
                    buffer: h,
                    offset_in_bytes,
                    stride,
                })
            }
            None => None,
        };
        if self.pending.streams[idx] == next {
            self.current_stats.state_changes_elided += 1;
            return Ok(());
        }
        self.pending.streams[idx] = next;
        Ok(())
    }

    pub fn set_indices(&mut self, buffer: Option<IndexBufferHandle>) -> Result<(), D3d9Error> {
        if let Some(h) = buffer
            && !self.index_buffers.contains_key(&h)
        {
            return Err(D3d9Error::InvalidHandle);
        }
        if self.pending.indices == buffer {
            self.current_stats.state_changes_elided += 1;
            return Ok(());
        }
        self.pending.indices = buffer;
        Ok(())
    }

    // ---- Scene and command emission ----

    pub fn begin_scene(&mut self) -> Result<(), D3d9Error> {
        if self.device_lost {
            return Err(D3d9Error::DeviceLost);
        }
        if self.in_scene {
            return Err(D3d9Error::SceneAlreadyActive);
        }
        self.in_scene = true;
        Ok(())
    }

    pub fn end_scene(&mut self) -> Result<(), D3d9Error> {
        if !self.in_scene {
            return Err(D3d9Error::SceneNotActive);
        }
        self.in_scene = false;
        Ok(())
    }

    /// Flushes only the state slots that actually differ between `committed` and `pending`.
    fn flush_dirty_state(&mut self) {
        if self.pending.viewport != self.committed.viewport {
            self.commands.push(D3d9DrawCommand::SetViewport(self.pending.viewport));
            self.committed.viewport = self.pending.viewport;
            self.current_stats.state_changes_recorded += 1;
        }
        if self.pending.scissor_rect != self.committed.scissor_rect {
            self.commands
                .push(D3d9DrawCommand::SetScissorRect(self.pending.scissor_rect));
            self.committed.scissor_rect = self.pending.scissor_rect;
            self.current_stats.state_changes_recorded += 1;
        }
        for (&state, &mat) in &self.pending.transforms {
            if self.committed.transforms.get(&state) != Some(&mat) {
                self.commands.push(D3d9DrawCommand::SetTransform {
                    state,
                    matrix: mat,
                });
                self.committed.transforms.insert(state, mat);
                self.current_stats.state_changes_recorded += 1;
            }
        }
        for (&state, &val) in &self.pending.render_states {
            if self.committed.render_states.get(&state) != Some(&val) {
                self.commands.push(D3d9DrawCommand::SetRenderState { state, value: val });
                self.committed.render_states.insert(state, val);
                self.current_stats.state_changes_recorded += 1;
            }
        }
        for stage in 0..D3D9_MAX_TEXTURE_STAGES {
            if self.pending.textures[stage] != self.committed.textures[stage] {
                self.commands.push(D3d9DrawCommand::SetTexture {
                    stage: stage as u32,
                    texture: self.pending.textures[stage],
                });
                self.committed.textures[stage] = self.pending.textures[stage];
                self.current_stats.state_changes_recorded += 1;
            }
            for (&state, &val) in &self.pending.texture_stage_states[stage] {
                if self.committed.texture_stage_states[stage].get(&state) != Some(&val) {
                    self.commands.push(D3d9DrawCommand::SetTextureStageState {
                        stage: stage as u32,
                        state,
                        value: val,
                    });
                    self.committed.texture_stage_states[stage].insert(state, val);
                    self.current_stats.state_changes_recorded += 1;
                }
            }
            for (&state, &val) in &self.pending.sampler_states[stage] {
                if self.committed.sampler_states[stage].get(&state) != Some(&val) {
                    self.commands.push(D3d9DrawCommand::SetSamplerState {
                        stage: stage as u32,
                        state,
                        value: val,
                    });
                    self.committed.sampler_states[stage].insert(state, val);
                    self.current_stats.state_changes_recorded += 1;
                }
            }
        }
        if self.pending.fvf != self.committed.fvf {
            self.commands.push(D3d9DrawCommand::SetFvf(self.pending.fvf));
            self.committed.fvf = self.pending.fvf;
            self.current_stats.state_changes_recorded += 1;
        }
        for stream in 0..D3D9_MAX_STREAMS {
            if self.pending.streams[stream] != self.committed.streams[stream] {
                self.commands.push(D3d9DrawCommand::SetStreamSource {
                    stream: stream as u32,
                    source: self.pending.streams[stream],
                });
                self.committed.streams[stream] = self.pending.streams[stream];
                self.current_stats.state_changes_recorded += 1;
            }
        }
        if self.pending.indices != self.committed.indices {
            self.commands.push(D3d9DrawCommand::SetIndices(self.pending.indices));
            self.committed.indices = self.pending.indices;
            self.current_stats.state_changes_recorded += 1;
        }
    }

    pub fn clear(
        &mut self,
        rects: &[D3dRect],
        flags: u32,
        color: u32,
        z: f32,
        stencil: u32,
    ) -> Result<(), D3d9Error> {
        if flags == 0 {
            return Err(D3d9Error::InvalidCall);
        }
        if self.pending.viewport != self.committed.viewport {
            self.commands.push(D3d9DrawCommand::SetViewport(self.pending.viewport));
            self.committed.viewport = self.pending.viewport;
            self.current_stats.state_changes_recorded += 1;
        }
        self.commands.push(D3d9DrawCommand::Clear {
            rects: rects.to_vec(),
            flags,
            color,
            z,
            stencil,
        });
        Ok(())
    }

    pub fn draw_primitive(
        &mut self,
        primitive_type: D3dPrimitiveType,
        start_vertex: u32,
        primitive_count: u32,
    ) -> Result<(), D3d9Error> {
        if !self.in_scene || primitive_count == 0 || primitive_count > self.caps.max_primitive_count {
            return Err(D3d9Error::InvalidCall);
        }
        if self.pending.streams[0].is_none() {
            return Err(D3d9Error::InvalidCall);
        }
        self.flush_dirty_state();
        self.commands.push(D3d9DrawCommand::DrawPrimitive {
            primitive_type,
            start_vertex,
            primitive_count,
        });
        self.current_stats.draw_calls += 1;
        self.current_stats.primitives_submitted += primitive_count as u64;
        Ok(())
    }

    pub fn draw_indexed_primitive(
        &mut self,
        primitive_type: D3dPrimitiveType,
        base_vertex_index: i32,
        min_vertex_index: u32,
        num_vertices: u32,
        start_index: u32,
        primitive_count: u32,
    ) -> Result<(), D3d9Error> {
        if !self.in_scene
            || primitive_count == 0
            || primitive_count > self.caps.max_primitive_count
            || self.pending.streams[0].is_none()
            || self.pending.indices.is_none()
        {
            return Err(D3d9Error::InvalidCall);
        }
        self.flush_dirty_state();
        self.commands.push(D3d9DrawCommand::DrawIndexedPrimitive {
            primitive_type,
            base_vertex_index,
            min_vertex_index,
            num_vertices,
            start_index,
            primitive_count,
        });
        self.current_stats.draw_calls += 1;
        self.current_stats.primitives_submitted += primitive_count as u64;
        Ok(())
    }

    pub fn draw_primitive_up(
        &mut self,
        primitive_type: D3dPrimitiveType,
        primitive_count: u32,
        vertex_data: &[u8],
        stride: u32,
    ) -> Result<(), D3d9Error> {
        if !self.in_scene || primitive_count == 0 || stride == 0 {
            return Err(D3d9Error::InvalidCall);
        }
        let needed = (primitive_type.vertex_count(primitive_count) as usize) * (stride as usize);
        if vertex_data.len() < needed {
            return Err(D3d9Error::InvalidCall);
        }
        self.flush_dirty_state();
        self.commands.push(D3d9DrawCommand::DrawPrimitiveUp {
            primitive_type,
            primitive_count,
            stride,
            vertex_data: vertex_data[..needed].to_vec(),
        });
        self.current_stats.draw_calls += 1;
        self.current_stats.primitives_submitted += primitive_count as u64;
        Ok(())
    }

    /// Completes the frame, archives the command stream for presentation, and resets the recording buffer.
    pub fn present(&mut self) -> Result<D3d9FrameStats, D3d9Error> {
        if self.device_lost {
            return Err(D3d9Error::DeviceLost);
        }
        if self.in_scene {
            return Err(D3d9Error::SceneAlreadyActive);
        }
        self.commands.push(D3d9DrawCommand::Present {
            frame_index: self.frame_index,
        });
        self.current_stats.frame_index = self.frame_index;
        self.current_stats.commands_recorded = self.commands.len();
        let stats = self.current_stats;
        self.last_frame_stats = stats;
        self.last_presented_commands = std::mem::take(&mut self.commands);
        self.frame_index += 1;
        self.current_stats = D3d9FrameStats {
            frame_index: self.frame_index,
            ..D3d9FrameStats::default()
        };
        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn d3d9_adapter_and_device_creation() {
        let d3d = Direct3D9::new(D3D_SDK_VERSION).expect("create Direct3D9");
        assert_eq!(d3d.adapter_count(), 1);
        let caps = d3d.device_caps(D3DADAPTER_DEFAULT).expect("caps");
        assert_eq!(caps.vertex_shader_version, 0xFFFE_0300);
        assert_eq!(caps.max_simultaneous_textures, 8);
        let dev = d3d
            .create_device(D3DADAPTER_DEFAULT, D3dPresentParameters::default())
            .expect("create device");
        assert_eq!(dev.get_viewport().width, 800);
        assert_eq!(dev.get_viewport().height, 600);
    }

    #[test]
    fn d3d9_draw_and_state_coalescing() {
        let d3d = Direct3D9::new(D3D_SDK_VERSION).unwrap();
        let mut dev = d3d
            .create_device(D3DADAPTER_DEFAULT, D3dPresentParameters::default())
            .unwrap();

        let vb = dev
            .create_vertex_buffer(96, D3dUsage::WRITEONLY, 0x0042, D3dPool::Managed)
            .unwrap();
        {
            let slice = dev.lock_vertex_buffer(vb).unwrap();
            slice[0..4].copy_from_slice(&1.0f32.to_le_bytes());
        }
        dev.unlock_vertex_buffer(vb).unwrap();

        let ib = dev
            .create_index_buffer(12, D3dUsage::WRITEONLY, D3dFormat::Index16, D3dPool::Managed)
            .unwrap();
        {
            let slice = dev.lock_index_buffer(ib).unwrap();
            for (i, idx) in [0u16, 1, 2].iter().enumerate() {
                slice[i * 2..i * 2 + 2].copy_from_slice(&idx.to_le_bytes());
            }
        }
        dev.unlock_index_buffer(ib).unwrap();

        let tex = dev
            .create_texture(16, 16, 0, D3dUsage::NONE, D3dFormat::A8R8G8B8, D3dPool::Managed)
            .unwrap();
        assert_eq!(dev.texture(tex).unwrap().levels.len(), 5);

        dev.begin_scene().unwrap();
        dev.clear(&[], D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER, 0xFF10_2030, 1.0, 0)
            .unwrap();

        // Repeated and overwritten render state changes coalesce before draw.
        dev.set_render_state(D3dRenderState::AlphaBlendEnable, 1);
        dev.set_render_state(D3dRenderState::AlphaBlendEnable, 1); // elided
        dev.set_render_state(D3dRenderState::Lighting, 0);
        dev.set_texture(0, Some(tex)).unwrap();
        dev.set_fvf(0x0042);
        dev.set_stream_source(0, Some(vb), 0, 32).unwrap();
        dev.set_indices(Some(ib)).unwrap();
        dev.set_transform(D3dTransformState::World, D3dMatrix::translation(1.0, 2.0, 3.0));

        dev.draw_indexed_primitive(D3dPrimitiveType::TriangleList, 0, 0, 3, 0, 1)
            .unwrap();
        dev.end_scene().unwrap();

        let stats = dev.present().unwrap();
        assert_eq!(stats.draw_calls, 1);
        assert_eq!(stats.primitives_submitted, 1);
        assert!(stats.state_changes_elided >= 1);
        assert!(matches!(
            dev.last_presented_commands().last(),
            Some(D3d9DrawCommand::Present { frame_index: 0 })
        ));
    }

    #[test]
    fn d3d9_reset_releases_default_pool_only() {
        let d3d = Direct3D9::new(D3D_SDK_VERSION).unwrap();
        let mut dev = d3d
            .create_device(D3DADAPTER_DEFAULT, D3dPresentParameters::default())
            .unwrap();
        let default_vb = dev
            .create_vertex_buffer(64, D3dUsage::DYNAMIC, 0, D3dPool::Default)
            .unwrap();
        let managed_vb = dev
            .create_vertex_buffer(64, D3dUsage::NONE, 0, D3dPool::Managed)
            .unwrap();

        dev.reset(D3dPresentParameters {
            back_buffer_width: 1280,
            back_buffer_height: 720,
            ..D3dPresentParameters::default()
        })
        .unwrap();

        assert!(dev.vertex_buffer(default_vb).is_none());
        assert!(dev.vertex_buffer(managed_vb).is_some());
        assert_eq!(dev.get_viewport().width, 1280);
    }
}
