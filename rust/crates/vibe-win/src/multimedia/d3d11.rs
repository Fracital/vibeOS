//! Direct3D 11 (`d3d11.dll`) device, immediate/deferred context, pipeline state
//! objects, resources, and draw/compute dispatch recorder.
//!
//! Implements `D3D11Device`, `D3D11DeviceContext`, `D3D11Buffer` (vertex, index,
//! constant), `D3D11Texture2D`, `BlendState`, `RasterizerState`,
//! `DepthStencilState`, `InputLayout`, stage binders (`ia_set_*`, `vs_set_*`,
//! `ps_set_*`, `rs_set_*`, `om_set_*`, `cs_set_*`), and `draw`/`draw_indexed`/
//! `dispatch` compute commands.
//!
//! Zero external dependencies; compiles cleanly on `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::BTreeMap;

/// Maximum simultaneous input assembler vertex buffer slots.
pub const D3D11_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT: usize = 32;

/// Maximum constant buffer slots per shader stage.
pub const D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT: usize = 14;

/// Maximum shader resource view slots per shader stage.
pub const D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT: usize = 16;

/// Maximum sampler slots per shader stage.
pub const D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT: usize = 16;

/// Maximum simultaneous render targets bound to Output Merger.
pub const D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT: usize = 8;

/// Maximum unordered access views bound to Compute Shader.
pub const D3D11_PS_CS_UAV_REGISTER_COUNT: usize = 8;

/// Direct3D 11 error codes mapped to Windows HRESULTs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3d11Error {
    InvalidArg,
    InvalidCall,
    InvalidHandle,
    ConstantBufferUnaligned,
    BufferImmutable,
    AlreadyMapped,
    NotMapped,
    MissingComputeShader,
    MissingInputTopology,
    MissingIndexBuffer,
    OutOfBoundsSlot,
}

impl D3d11Error {
    pub const fn hresult(self) -> u32 {
        match self {
            Self::InvalidArg | Self::ConstantBufferUnaligned | Self::OutOfBoundsSlot => 0x8007_0057, // E_INVALIDARG
            Self::InvalidCall
            | Self::InvalidHandle
            | Self::BufferImmutable
            | Self::AlreadyMapped
            | Self::NotMapped
            | Self::MissingComputeShader
            | Self::MissingInputTopology
            | Self::MissingIndexBuffer => 0x887A_0001, // DXGI_ERROR_INVALID_CALL
        }
    }
}

/// Direct3D feature levels (`D3D_FEATURE_LEVEL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum D3dFeatureLevel {
    Level9_1 = 0x9100,
    Level9_3 = 0x9300,
    Level10_0 = 0xA000,
    Level10_1 = 0xA100,
    Level11_0 = 0xB000,
    Level11_1 = 0xB100,
}

/// DXGI resource formats (`DXGI_FORMAT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DxgiFormat {
    Unknown,
    R32G32B32A32Float,
    R32G32B32Float,
    R32G32Float,
    R32Float,
    R32Uint,
    R16Uint,
    R8G8B8A8Unorm,
    R8G8B8A8UnormSrgb,
    B8G8R8A8Unorm,
    D24UnormS8Uint,
    D32Float,
    Bc1Unorm,
    Bc3Unorm,
    Bc7Unorm,
}

impl DxgiFormat {
    /// Byte size of one uncompressed texel or element, or `None` for block-compressed formats.
    pub const fn byte_size(self) -> Option<usize> {
        match self {
            Self::R32G32B32A32Float => Some(16),
            Self::R32G32B32Float => Some(12),
            Self::R32G32Float => Some(8),
            Self::R32Float
            | Self::R32Uint
            | Self::R8G8B8A8Unorm
            | Self::R8G8B8A8UnormSrgb
            | Self::B8G8R8A8Unorm
            | Self::D24UnormS8Uint
            | Self::D32Float => Some(4),
            Self::R16Uint => Some(2),
            Self::Unknown | Self::Bc1Unorm | Self::Bc3Unorm | Self::Bc7Unorm => None,
        }
    }

    pub const fn surface_byte_size(self, width: u32, height: u32) -> usize {
        match self.byte_size() {
            Some(bpp) => (width as usize) * (height as usize) * bpp,
            None => {
                let bw = (width as usize).div_ceil(4);
                let bh = (height as usize).div_ceil(4);
                match self {
                    Self::Bc1Unorm => bw * bh * 8,
                    Self::Bc3Unorm | Self::Bc7Unorm => bw * bh * 16,
                    _ => 0,
                }
            }
        }
    }
}

/// Resource usage model (`D3D11_USAGE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3d11Usage {
    Default,
    Immutable,
    Dynamic,
    Staging,
}

/// Bind flags (`D3D11_BIND_FLAG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct D3d11BindFlags(pub u32);

impl D3d11BindFlags {
    pub const NONE: Self = Self(0);
    pub const VERTEX_BUFFER: Self = Self(0x01);
    pub const INDEX_BUFFER: Self = Self(0x02);
    pub const CONSTANT_BUFFER: Self = Self(0x04);
    pub const SHADER_RESOURCE: Self = Self(0x08);
    pub const RENDER_TARGET: Self = Self(0x20);
    pub const DEPTH_STENCIL: Self = Self(0x40);
    pub const UNORDERED_ACCESS: Self = Self(0x80);

    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub const fn contains(self, other: Self) -> bool {
        (self.0 & other.0) == other.0
    }
}

/// CPU access flags (`D3D11_CPU_ACCESS_FLAG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct D3d11CpuAccessFlags(pub u32);

impl D3d11CpuAccessFlags {
    pub const NONE: Self = Self(0);
    pub const WRITE: Self = Self(0x1_0000);
    pub const READ: Self = Self(0x2_0000);
}

/// Primitive topology (`D3D11_PRIMITIVE_TOPOLOGY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3d11PrimitiveTopology {
    Undefined,
    PointList,
    LineList,
    LineStrip,
    TriangleList,
    TriangleStrip,
}

/// Comparison function (`D3D11_COMPARISON_FUNC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3d11ComparisonFunc {
    Never = 1,
    Less = 2,
    Equal = 3,
    LessEqual = 4,
    Greater = 5,
    NotEqual = 6,
    GreaterEqual = 7,
    Always = 8,
}

/// Fill mode (`D3D11_FILL_MODE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3d11FillMode {
    Wireframe = 2,
    Solid = 3,
}

/// Cull mode (`D3D11_CULL_MODE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3d11CullMode {
    None = 1,
    Front = 2,
    Back = 3,
}

/// Blend factor (`D3D11_BLEND`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3d11Blend {
    Zero = 1,
    One = 2,
    SrcColor = 3,
    InvSrcColor = 4,
    SrcAlpha = 5,
    InvSrcAlpha = 6,
    DestAlpha = 7,
    InvDestAlpha = 8,
    DestColor = 9,
    InvDestColor = 10,
}

/// Blend operation (`D3D11_BLEND_OP`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3d11BlendOp {
    Add = 1,
    Subtract = 2,
    RevSubtract = 3,
    Min = 4,
    Max = 5,
}

// ---- Strongly typed handles ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BufferHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Texture2DHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RenderTargetViewHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DepthStencilViewHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ShaderResourceViewHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct UnorderedAccessViewHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct InputLayoutHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct VertexShaderHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PixelShaderHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ComputeShaderHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BlendStateHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RasterizerStateHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DepthStencilStateHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SamplerStateHandle(pub u32);

// ---- Resource descriptors and objects ----

/// Buffer description (`D3D11_BUFFER_DESC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3d11BufferDesc {
    pub byte_width: u32,
    pub usage: D3d11Usage,
    pub bind_flags: D3d11BindFlags,
    pub cpu_access_flags: D3d11CpuAccessFlags,
    pub structure_byte_stride: u32,
}

/// Direct3D 11 buffer (`ID3D11Buffer`) supporting vertex, index, and constant buffers.
#[derive(Debug, Clone)]
pub struct D3D11Buffer {
    pub handle: BufferHandle,
    pub desc: D3d11BufferDesc,
    pub data: Vec<u8>,
    pub mapped: bool,
}

/// 2D texture description (`D3D11_TEXTURE2D_DESC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3d11Texture2DDesc {
    pub width: u32,
    pub height: u32,
    pub mip_levels: u32,
    pub array_size: u32,
    pub format: DxgiFormat,
    pub sample_count: u32,
    pub usage: D3d11Usage,
    pub bind_flags: D3d11BindFlags,
    pub cpu_access_flags: D3d11CpuAccessFlags,
}

/// Direct3D 11 2D texture (`ID3D11Texture2D`).
#[derive(Debug, Clone)]
pub struct D3D11Texture2D {
    pub handle: Texture2DHandle,
    pub desc: D3d11Texture2DDesc,
    pub subresources: Vec<Vec<u8>>,
}

/// View target resource reference.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3d11ViewTarget {
    Buffer(BufferHandle),
    Texture2D(Texture2DHandle),
}

/// Per-render-target blend configuration (`D3D11_RENDER_TARGET_BLEND_DESC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RenderTargetBlendDesc {
    pub blend_enable: bool,
    pub src_blend: D3d11Blend,
    pub dest_blend: D3d11Blend,
    pub blend_op: D3d11BlendOp,
    pub src_blend_alpha: D3d11Blend,
    pub dest_blend_alpha: D3d11Blend,
    pub blend_op_alpha: D3d11BlendOp,
    pub render_target_write_mask: u8,
}

impl Default for RenderTargetBlendDesc {
    fn default() -> Self {
        Self {
            blend_enable: false,
            src_blend: D3d11Blend::One,
            dest_blend: D3d11Blend::Zero,
            blend_op: D3d11BlendOp::Add,
            src_blend_alpha: D3d11Blend::One,
            dest_blend_alpha: D3d11Blend::Zero,
            blend_op_alpha: D3d11BlendOp::Add,
            render_target_write_mask: 0x0F,
        }
    }
}

/// Blend state object (`ID3D11BlendState`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlendState {
    pub handle: BlendStateHandle,
    pub alpha_to_coverage_enable: bool,
    pub independent_blend_enable: bool,
    pub render_target: [RenderTargetBlendDesc; D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT],
}

/// Blend state descriptor (`D3D11_BLEND_DESC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlendStateDesc {
    pub alpha_to_coverage_enable: bool,
    pub independent_blend_enable: bool,
    pub render_target: [RenderTargetBlendDesc; D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT],
}

impl Default for BlendStateDesc {
    fn default() -> Self {
        Self {
            alpha_to_coverage_enable: false,
            independent_blend_enable: false,
            render_target: [RenderTargetBlendDesc::default(); D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT],
        }
    }
}

/// Rasterizer state descriptor (`D3D11_RASTERIZER_DESC`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RasterizerStateDesc {
    pub fill_mode: D3d11FillMode,
    pub cull_mode: D3d11CullMode,
    pub front_counter_clockwise: bool,
    pub depth_bias: i32,
    pub depth_clip_enable: bool,
    pub scissor_enable: bool,
    pub multisample_enable: bool,
    pub antialiased_line_enable: bool,
}

impl Default for RasterizerStateDesc {
    fn default() -> Self {
        Self {
            fill_mode: D3d11FillMode::Solid,
            cull_mode: D3d11CullMode::Back,
            front_counter_clockwise: false,
            depth_bias: 0,
            depth_clip_enable: true,
            scissor_enable: false,
            multisample_enable: false,
            antialiased_line_enable: false,
        }
    }
}

/// Rasterizer state object (`ID3D11RasterizerState`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RasterizerState {
    pub handle: RasterizerStateHandle,
    pub desc: RasterizerStateDesc,
}

/// Depth-stencil state descriptor (`D3D11_DEPTH_STENCIL_DESC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DepthStencilStateDesc {
    pub depth_enable: bool,
    pub depth_write_enable: bool,
    pub depth_func: D3d11ComparisonFunc,
    pub stencil_enable: bool,
    pub stencil_read_mask: u8,
    pub stencil_write_mask: u8,
}

impl Default for DepthStencilStateDesc {
    fn default() -> Self {
        Self {
            depth_enable: true,
            depth_write_enable: true,
            depth_func: D3d11ComparisonFunc::Less,
            stencil_enable: false,
            stencil_read_mask: 0xFF,
            stencil_write_mask: 0xFF,
        }
    }
}

/// Depth-stencil state object (`ID3D11DepthStencilState`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DepthStencilState {
    pub handle: DepthStencilStateHandle,
    pub desc: DepthStencilStateDesc,
}

/// Sampler state descriptor (`D3D11_SAMPLER_DESC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SamplerStateDesc {
    pub filter: u32,
    pub address_u: u32,
    pub address_v: u32,
    pub address_w: u32,
    pub max_anisotropy: u32,
    pub comparison_func: D3d11ComparisonFunc,
}

impl Default for SamplerStateDesc {
    fn default() -> Self {
        Self {
            filter: 0x15, // D3D11_FILTER_MIN_MAG_MIP_LINEAR
            address_u: 3, // D3D11_TEXTURE_ADDRESS_CLAMP
            address_v: 3,
            address_w: 3,
            max_anisotropy: 1,
            comparison_func: D3d11ComparisonFunc::Never,
        }
    }
}

/// Vertex input element (`D3D11_INPUT_ELEMENT_DESC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3d11InputElementDesc {
    pub semantic_name: String,
    pub semantic_index: u32,
    pub format: DxgiFormat,
    pub input_slot: u32,
    pub aligned_byte_offset: u32,
    pub per_instance: bool,
    pub instance_data_step_rate: u32,
}

/// Input layout object (`ID3D11InputLayout`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InputLayout {
    pub handle: InputLayoutHandle,
    pub elements: Vec<D3d11InputElementDesc>,
}

/// Viewport (`D3D11_VIEWPORT`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3d11Viewport {
    pub top_left_x: f32,
    pub top_left_y: f32,
    pub width: f32,
    pub height: f32,
    pub min_depth: f32,
    pub max_depth: f32,
}

/// Scissor rectangle (`D3D11_RECT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3d11Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// Bound vertex buffer slot in the Input Assembler.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VertexBufferBinding {
    pub buffer: BufferHandle,
    pub stride: u32,
    pub offset: u32,
}

/// Bound index buffer in the Input Assembler.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexBufferBinding {
    pub buffer: BufferHandle,
    pub format: DxgiFormat,
    pub offset: u32,
}

/// Recorded Direct3D 11 execution command.
#[derive(Debug, Clone, PartialEq)]
pub enum D3d11Command {
    ClearRenderTargetView {
        rtv: RenderTargetViewHandle,
        color: [f32; 4],
    },
    ClearDepthStencilView {
        dsv: DepthStencilViewHandle,
        clear_depth: bool,
        clear_stencil: bool,
        depth: f32,
        stencil: u8,
    },
    Draw {
        vertex_count: u32,
        start_vertex_location: u32,
        topology: D3d11PrimitiveTopology,
        input_layout: Option<InputLayoutHandle>,
        vs: Option<VertexShaderHandle>,
        ps: Option<PixelShaderHandle>,
    },
    DrawIndexed {
        index_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
        topology: D3d11PrimitiveTopology,
        index_buffer: IndexBufferBinding,
        vs: Option<VertexShaderHandle>,
        ps: Option<PixelShaderHandle>,
    },
    DrawInstanced {
        vertex_count_per_instance: u32,
        instance_count: u32,
        start_vertex_location: u32,
        start_instance_location: u32,
        topology: D3d11PrimitiveTopology,
    },
    DrawIndexedInstanced {
        index_count_per_instance: u32,
        instance_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
        start_instance_location: u32,
        topology: D3d11PrimitiveTopology,
    },
    Dispatch {
        cs: ComputeShaderHandle,
        thread_group_count_x: u32,
        thread_group_count_y: u32,
        thread_group_count_z: u32,
    },
}

/// Execution counters for a `D3D11DeviceContext`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct D3d11ContextStats {
    pub draw_calls: u32,
    pub dispatch_calls: u32,
    pub clear_calls: u32,
    pub total_thread_groups: u64,
}

/// Direct3D 11 device (`ID3D11Device`).
#[derive(Debug)]
pub struct D3D11Device {
    feature_level: D3dFeatureLevel,
    next_handle: u32,
    buffers: BTreeMap<BufferHandle, D3D11Buffer>,
    textures_2d: BTreeMap<Texture2DHandle, D3D11Texture2D>,
    rtvs: BTreeMap<RenderTargetViewHandle, (D3d11ViewTarget, DxgiFormat)>,
    dsvs: BTreeMap<DepthStencilViewHandle, (Texture2DHandle, DxgiFormat)>,
    srvs: BTreeMap<ShaderResourceViewHandle, (D3d11ViewTarget, DxgiFormat)>,
    uavs: BTreeMap<UnorderedAccessViewHandle, (D3d11ViewTarget, DxgiFormat)>,
    input_layouts: BTreeMap<InputLayoutHandle, InputLayout>,
    vertex_shaders: BTreeMap<VertexShaderHandle, Vec<u8>>,
    pixel_shaders: BTreeMap<PixelShaderHandle, Vec<u8>>,
    compute_shaders: BTreeMap<ComputeShaderHandle, Vec<u8>>,
    blend_states: BTreeMap<BlendStateHandle, BlendState>,
    rasterizer_states: BTreeMap<RasterizerStateHandle, RasterizerState>,
    depth_stencil_states: BTreeMap<DepthStencilStateHandle, DepthStencilState>,
    sampler_states: BTreeMap<SamplerStateHandle, SamplerStateDesc>,
}

impl D3D11Device {
    /// Creates a Direct3D 11 device and its immediate context (`D3D11CreateDevice`).
    pub fn create(feature_level: D3dFeatureLevel) -> (Self, D3D11DeviceContext) {
        let device = Self {
            feature_level,
            next_handle: 1,
            buffers: BTreeMap::new(),
            textures_2d: BTreeMap::new(),
            rtvs: BTreeMap::new(),
            dsvs: BTreeMap::new(),
            srvs: BTreeMap::new(),
            uavs: BTreeMap::new(),
            input_layouts: BTreeMap::new(),
            vertex_shaders: BTreeMap::new(),
            pixel_shaders: BTreeMap::new(),
            compute_shaders: BTreeMap::new(),
            blend_states: BTreeMap::new(),
            rasterizer_states: BTreeMap::new(),
            depth_stencil_states: BTreeMap::new(),
            sampler_states: BTreeMap::new(),
        };
        (device, D3D11DeviceContext::new())
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        id
    }

    pub const fn feature_level(&self) -> D3dFeatureLevel {
        self.feature_level
    }

    pub fn create_buffer(
        &mut self,
        desc: D3d11BufferDesc,
        initial_data: Option<&[u8]>,
    ) -> Result<BufferHandle, D3d11Error> {
        if desc.byte_width == 0 {
            return Err(D3d11Error::InvalidArg);
        }
        // D3D11 requires constant buffer byte_width to be a multiple of 16.
        if desc.bind_flags.contains(D3d11BindFlags::CONSTANT_BUFFER) && (desc.byte_width % 16) != 0 {
            return Err(D3d11Error::ConstantBufferUnaligned);
        }
        let len = desc.byte_width as usize;
        let data = match initial_data {
            Some(src) => {
                if src.len() < len {
                    return Err(D3d11Error::InvalidArg);
                }
                src[..len].to_vec()
            }
            None => {
                if desc.usage == D3d11Usage::Immutable {
                    return Err(D3d11Error::InvalidArg);
                }
                vec![0u8; len]
            }
        };
        let handle = BufferHandle(self.alloc_id());
        self.buffers.insert(
            handle,
            D3D11Buffer {
                handle,
                desc,
                data,
                mapped: false,
            },
        );
        Ok(handle)
    }

    pub fn buffer(&self, handle: BufferHandle) -> Option<&D3D11Buffer> {
        self.buffers.get(&handle)
    }

    pub fn update_buffer(&mut self, handle: BufferHandle, src: &[u8]) -> Result<(), D3d11Error> {
        let buf = self
            .buffers
            .get_mut(&handle)
            .ok_or(D3d11Error::InvalidHandle)?;
        if buf.desc.usage == D3d11Usage::Immutable {
            return Err(D3d11Error::BufferImmutable);
        }
        if src.len() > buf.data.len() {
            return Err(D3d11Error::InvalidArg);
        }
        buf.data[..src.len()].copy_from_slice(src);
        Ok(())
    }

    pub fn map_buffer(&mut self, handle: BufferHandle) -> Result<&mut [u8], D3d11Error> {
        let buf = self
            .buffers
            .get_mut(&handle)
            .ok_or(D3d11Error::InvalidHandle)?;
        if buf.desc.usage == D3d11Usage::Immutable {
            return Err(D3d11Error::BufferImmutable);
        }
        if buf.mapped {
            return Err(D3d11Error::AlreadyMapped);
        }
        buf.mapped = true;
        Ok(&mut buf.data)
    }

    pub fn unmap_buffer(&mut self, handle: BufferHandle) -> Result<(), D3d11Error> {
        let buf = self
            .buffers
            .get_mut(&handle)
            .ok_or(D3d11Error::InvalidHandle)?;
        if !buf.mapped {
            return Err(D3d11Error::NotMapped);
        }
        buf.mapped = false;
        Ok(())
    }

    pub fn create_texture2d(
        &mut self,
        mut desc: D3d11Texture2DDesc,
        initial_subresources: Option<&[&[u8]]>,
    ) -> Result<Texture2DHandle, D3d11Error> {
        if desc.width == 0 || desc.height == 0 || desc.array_size == 0 || desc.format == DxgiFormat::Unknown {
            return Err(D3d11Error::InvalidArg);
        }
        let max_mips = desc.width.max(desc.height).ilog2() + 1;
        if desc.mip_levels == 0 {
            desc.mip_levels = max_mips;
        } else {
            desc.mip_levels = desc.mip_levels.min(max_mips);
        }
        let total_subresources = (desc.mip_levels as usize) * (desc.array_size as usize);
        let mut subresources = Vec::with_capacity(total_subresources);
        for _array_slice in 0..desc.array_size {
            let mut w = desc.width;
            let mut h = desc.height;
            for _mip in 0..desc.mip_levels {
                let bytes = desc.format.surface_byte_size(w, h);
                let idx = subresources.len();
                let data = match initial_subresources.and_then(|s| s.get(idx)) {
                    Some(src) => {
                        if src.len() < bytes {
                            return Err(D3d11Error::InvalidArg);
                        }
                        src[..bytes].to_vec()
                    }
                    None => vec![0u8; bytes],
                };
                subresources.push(data);
                w = (w / 2).max(1);
                h = (h / 2).max(1);
            }
        }
        let handle = Texture2DHandle(self.alloc_id());
        self.textures_2d.insert(
            handle,
            D3D11Texture2D {
                handle,
                desc,
                subresources,
            },
        );
        Ok(handle)
    }

    pub fn texture2d(&self, handle: Texture2DHandle) -> Option<&D3D11Texture2D> {
        self.textures_2d.get(&handle)
    }

    pub fn create_render_target_view(
        &mut self,
        target: D3d11ViewTarget,
        format: DxgiFormat,
    ) -> Result<RenderTargetViewHandle, D3d11Error> {
        match target {
            D3d11ViewTarget::Texture2D(h) => {
                let tex = self.textures_2d.get(&h).ok_or(D3d11Error::InvalidHandle)?;
                if !tex.desc.bind_flags.contains(D3d11BindFlags::RENDER_TARGET) {
                    return Err(D3d11Error::InvalidCall);
                }
            }
            D3d11ViewTarget::Buffer(h) => {
                let buf = self.buffers.get(&h).ok_or(D3d11Error::InvalidHandle)?;
                if !buf.desc.bind_flags.contains(D3d11BindFlags::RENDER_TARGET) {
                    return Err(D3d11Error::InvalidCall);
                }
            }
        }
        let handle = RenderTargetViewHandle(self.alloc_id());
        self.rtvs.insert(handle, (target, format));
        Ok(handle)
    }

    pub fn create_depth_stencil_view(
        &mut self,
        tex_handle: Texture2DHandle,
        format: DxgiFormat,
    ) -> Result<DepthStencilViewHandle, D3d11Error> {
        let tex = self
            .textures_2d
            .get(&tex_handle)
            .ok_or(D3d11Error::InvalidHandle)?;
        if !tex.desc.bind_flags.contains(D3d11BindFlags::DEPTH_STENCIL) {
            return Err(D3d11Error::InvalidCall);
        }
        let handle = DepthStencilViewHandle(self.alloc_id());
        self.dsvs.insert(handle, (tex_handle, format));
        Ok(handle)
    }

    pub fn create_shader_resource_view(
        &mut self,
        target: D3d11ViewTarget,
        format: DxgiFormat,
    ) -> Result<ShaderResourceViewHandle, D3d11Error> {
        match target {
            D3d11ViewTarget::Texture2D(h) => {
                let tex = self.textures_2d.get(&h).ok_or(D3d11Error::InvalidHandle)?;
                if !tex.desc.bind_flags.contains(D3d11BindFlags::SHADER_RESOURCE) {
                    return Err(D3d11Error::InvalidCall);
                }
            }
            D3d11ViewTarget::Buffer(h) => {
                let buf = self.buffers.get(&h).ok_or(D3d11Error::InvalidHandle)?;
                if !buf.desc.bind_flags.contains(D3d11BindFlags::SHADER_RESOURCE) {
                    return Err(D3d11Error::InvalidCall);
                }
            }
        }
        let handle = ShaderResourceViewHandle(self.alloc_id());
        self.srvs.insert(handle, (target, format));
        Ok(handle)
    }

    pub fn create_unordered_access_view(
        &mut self,
        target: D3d11ViewTarget,
        format: DxgiFormat,
    ) -> Result<UnorderedAccessViewHandle, D3d11Error> {
        match target {
            D3d11ViewTarget::Texture2D(h) => {
                let tex = self.textures_2d.get(&h).ok_or(D3d11Error::InvalidHandle)?;
                if !tex.desc.bind_flags.contains(D3d11BindFlags::UNORDERED_ACCESS) {
                    return Err(D3d11Error::InvalidCall);
                }
            }
            D3d11ViewTarget::Buffer(h) => {
                let buf = self.buffers.get(&h).ok_or(D3d11Error::InvalidHandle)?;
                if !buf.desc.bind_flags.contains(D3d11BindFlags::UNORDERED_ACCESS) {
                    return Err(D3d11Error::InvalidCall);
                }
            }
        }
        let handle = UnorderedAccessViewHandle(self.alloc_id());
        self.uavs.insert(handle, (target, format));
        Ok(handle)
    }

    pub fn create_input_layout(
        &mut self,
        elements: Vec<D3d11InputElementDesc>,
    ) -> Result<InputLayoutHandle, D3d11Error> {
        if elements.is_empty() {
            return Err(D3d11Error::InvalidArg);
        }
        let handle = InputLayoutHandle(self.alloc_id());
        self.input_layouts
            .insert(handle, InputLayout { handle, elements });
        Ok(handle)
    }

    pub fn input_layout(&self, handle: InputLayoutHandle) -> Option<&InputLayout> {
        self.input_layouts.get(&handle)
    }

    pub fn create_vertex_shader(&mut self, bytecode: &[u8]) -> Result<VertexShaderHandle, D3d11Error> {
        if bytecode.is_empty() {
            return Err(D3d11Error::InvalidArg);
        }
        let handle = VertexShaderHandle(self.alloc_id());
        self.vertex_shaders.insert(handle, bytecode.to_vec());
        Ok(handle)
    }

    pub fn create_pixel_shader(&mut self, bytecode: &[u8]) -> Result<PixelShaderHandle, D3d11Error> {
        if bytecode.is_empty() {
            return Err(D3d11Error::InvalidArg);
        }
        let handle = PixelShaderHandle(self.alloc_id());
        self.pixel_shaders.insert(handle, bytecode.to_vec());
        Ok(handle)
    }

    pub fn create_compute_shader(&mut self, bytecode: &[u8]) -> Result<ComputeShaderHandle, D3d11Error> {
        if bytecode.is_empty() {
            return Err(D3d11Error::InvalidArg);
        }
        let handle = ComputeShaderHandle(self.alloc_id());
        self.compute_shaders.insert(handle, bytecode.to_vec());
        Ok(handle)
    }

    pub fn create_blend_state(&mut self, desc: BlendStateDesc) -> BlendStateHandle {
        let handle = BlendStateHandle(self.alloc_id());
        self.blend_states.insert(
            handle,
            BlendState {
                handle,
                alpha_to_coverage_enable: desc.alpha_to_coverage_enable,
                independent_blend_enable: desc.independent_blend_enable,
                render_target: desc.render_target,
            },
        );
        handle
    }

    pub fn blend_state(&self, handle: BlendStateHandle) -> Option<&BlendState> {
        self.blend_states.get(&handle)
    }

    pub fn create_rasterizer_state(&mut self, desc: RasterizerStateDesc) -> RasterizerStateHandle {
        let handle = RasterizerStateHandle(self.alloc_id());
        self.rasterizer_states
            .insert(handle, RasterizerState { handle, desc });
        handle
    }

    pub fn rasterizer_state(&self, handle: RasterizerStateHandle) -> Option<&RasterizerState> {
        self.rasterizer_states.get(&handle)
    }

    pub fn create_depth_stencil_state(
        &mut self,
        desc: DepthStencilStateDesc,
    ) -> DepthStencilStateHandle {
        let handle = DepthStencilStateHandle(self.alloc_id());
        self.depth_stencil_states
            .insert(handle, DepthStencilState { handle, desc });
        handle
    }

    pub fn depth_stencil_state(&self, handle: DepthStencilStateHandle) -> Option<&DepthStencilState> {
        self.depth_stencil_states.get(&handle)
    }

    pub fn create_sampler_state(&mut self, desc: SamplerStateDesc) -> SamplerStateHandle {
        let handle = SamplerStateHandle(self.alloc_id());
        self.sampler_states.insert(handle, desc);
        handle
    }
}

/// Direct3D 11 device context (`ID3D11DeviceContext`).
#[derive(Debug)]
pub struct D3D11DeviceContext {
    // Input Assembler (IA)
    ia_input_layout: Option<InputLayoutHandle>,
    ia_topology: D3d11PrimitiveTopology,
    ia_vertex_buffers: [Option<VertexBufferBinding>; D3D11_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT],
    ia_index_buffer: Option<IndexBufferBinding>,

    // Vertex Shader (VS)
    vs_shader: Option<VertexShaderHandle>,
    vs_constant_buffers: [Option<BufferHandle>; D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT],
    vs_srvs: [Option<ShaderResourceViewHandle>; D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT],
    vs_samplers: [Option<SamplerStateHandle>; D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT],

    // Rasterizer (RS)
    rs_state: Option<RasterizerStateHandle>,
    rs_viewports: Vec<D3d11Viewport>,
    rs_scissor_rects: Vec<D3d11Rect>,

    // Pixel Shader (PS)
    ps_shader: Option<PixelShaderHandle>,
    ps_constant_buffers: [Option<BufferHandle>; D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT],
    ps_srvs: [Option<ShaderResourceViewHandle>; D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT],
    ps_samplers: [Option<SamplerStateHandle>; D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT],

    // Output Merger (OM)
    om_rtvs: [Option<RenderTargetViewHandle>; D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT],
    om_dsv: Option<DepthStencilViewHandle>,
    om_blend_state: Option<BlendStateHandle>,
    om_blend_factor: [f32; 4],
    om_sample_mask: u32,
    om_depth_stencil_state: Option<DepthStencilStateHandle>,
    om_stencil_ref: u32,

    // Compute Shader (CS)
    cs_shader: Option<ComputeShaderHandle>,
    cs_constant_buffers: [Option<BufferHandle>; D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT],
    cs_srvs: [Option<ShaderResourceViewHandle>; D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT],
    cs_uavs: [Option<UnorderedAccessViewHandle>; D3D11_PS_CS_UAV_REGISTER_COUNT],
    cs_samplers: [Option<SamplerStateHandle>; D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT],

    // Command stream
    commands: Vec<D3d11Command>,
    stats: D3d11ContextStats,
}

impl D3D11DeviceContext {
    pub fn new() -> Self {
        Self {
            ia_input_layout: None,
            ia_topology: D3d11PrimitiveTopology::Undefined,
            ia_vertex_buffers: [None; D3D11_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT],
            ia_index_buffer: None,
            vs_shader: None,
            vs_constant_buffers: [None; D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT],
            vs_srvs: [None; D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT],
            vs_samplers: [None; D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT],
            rs_state: None,
            rs_viewports: Vec::new(),
            rs_scissor_rects: Vec::new(),
            ps_shader: None,
            ps_constant_buffers: [None; D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT],
            ps_srvs: [None; D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT],
            ps_samplers: [None; D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT],
            om_rtvs: [None; D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT],
            om_dsv: None,
            om_blend_state: None,
            om_blend_factor: [1.0, 1.0, 1.0, 1.0],
            om_sample_mask: 0xFFFF_FFFF,
            om_depth_stencil_state: None,
            om_stencil_ref: 0,
            cs_shader: None,
            cs_constant_buffers: [None; D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT],
            cs_srvs: [None; D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT],
            cs_uavs: [None; D3D11_PS_CS_UAV_REGISTER_COUNT],
            cs_samplers: [None; D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT],
            commands: Vec::new(),
            stats: D3d11ContextStats::default(),
        }
    }

    // ---- Input Assembler (IA) ----

    pub fn ia_set_input_layout(&mut self, layout: Option<InputLayoutHandle>) {
        self.ia_input_layout = layout;
    }

    pub fn ia_set_primitive_topology(&mut self, topology: D3d11PrimitiveTopology) {
        self.ia_topology = topology;
    }

    pub fn ia_set_vertex_buffers(
        &mut self,
        start_slot: usize,
        bindings: &[Option<VertexBufferBinding>],
    ) -> Result<(), D3d11Error> {
        if start_slot + bindings.len() > D3D11_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT {
            return Err(D3d11Error::OutOfBoundsSlot);
        }
        for (offset, binding) in bindings.iter().enumerate() {
            self.ia_vertex_buffers[start_slot + offset] = *binding;
        }
        Ok(())
    }

    pub fn ia_set_index_buffer(&mut self, binding: Option<IndexBufferBinding>) {
        self.ia_index_buffer = binding;
    }

    // ---- Vertex Shader (VS) ----

    pub fn vs_set_shader(&mut self, shader: Option<VertexShaderHandle>) {
        self.vs_shader = shader;
    }

    pub fn vs_set_constant_buffers(
        &mut self,
        start_slot: usize,
        buffers: &[Option<BufferHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.vs_constant_buffers, start_slot, buffers)
    }

    pub fn vs_set_shader_resources(
        &mut self,
        start_slot: usize,
        srvs: &[Option<ShaderResourceViewHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.vs_srvs, start_slot, srvs)
    }

    pub fn vs_set_samplers(
        &mut self,
        start_slot: usize,
        samplers: &[Option<SamplerStateHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.vs_samplers, start_slot, samplers)
    }

    // ---- Rasterizer (RS) ----

    pub fn rs_set_state(&mut self, state: Option<RasterizerStateHandle>) {
        self.rs_state = state;
    }

    pub fn rs_set_viewports(&mut self, viewports: &[D3d11Viewport]) {
        self.rs_viewports.clear();
        self.rs_viewports.extend_from_slice(viewports);
    }

    pub fn rs_set_scissor_rects(&mut self, rects: &[D3d11Rect]) {
        self.rs_scissor_rects.clear();
        self.rs_scissor_rects.extend_from_slice(rects);
    }

    // ---- Pixel Shader (PS) ----

    pub fn ps_set_shader(&mut self, shader: Option<PixelShaderHandle>) {
        self.ps_shader = shader;
    }

    pub fn ps_set_constant_buffers(
        &mut self,
        start_slot: usize,
        buffers: &[Option<BufferHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.ps_constant_buffers, start_slot, buffers)
    }

    pub fn ps_set_shader_resources(
        &mut self,
        start_slot: usize,
        srvs: &[Option<ShaderResourceViewHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.ps_srvs, start_slot, srvs)
    }

    pub fn ps_set_samplers(
        &mut self,
        start_slot: usize,
        samplers: &[Option<SamplerStateHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.ps_samplers, start_slot, samplers)
    }

    // ---- Output Merger (OM) ----

    pub fn om_set_render_targets(
        &mut self,
        rtvs: &[Option<RenderTargetViewHandle>],
        dsv: Option<DepthStencilViewHandle>,
    ) -> Result<(), D3d11Error> {
        if rtvs.len() > D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT {
            return Err(D3d11Error::OutOfBoundsSlot);
        }
        self.om_rtvs = [None; D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT];
        for (i, rtv) in rtvs.iter().enumerate() {
            self.om_rtvs[i] = *rtv;
        }
        self.om_dsv = dsv;
        Ok(())
    }

    pub fn om_set_blend_state(
        &mut self,
        state: Option<BlendStateHandle>,
        blend_factor: [f32; 4],
        sample_mask: u32,
    ) {
        self.om_blend_state = state;
        self.om_blend_factor = blend_factor;
        self.om_sample_mask = sample_mask;
    }

    pub fn om_set_depth_stencil_state(
        &mut self,
        state: Option<DepthStencilStateHandle>,
        stencil_ref: u32,
    ) {
        self.om_depth_stencil_state = state;
        self.om_stencil_ref = stencil_ref;
    }

    // ---- Compute Shader (CS) ----

    pub fn cs_set_shader(&mut self, shader: Option<ComputeShaderHandle>) {
        self.cs_shader = shader;
    }

    pub fn cs_set_constant_buffers(
        &mut self,
        start_slot: usize,
        buffers: &[Option<BufferHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.cs_constant_buffers, start_slot, buffers)
    }

    pub fn cs_set_shader_resources(
        &mut self,
        start_slot: usize,
        srvs: &[Option<ShaderResourceViewHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.cs_srvs, start_slot, srvs)
    }

    pub fn cs_set_unordered_access_views(
        &mut self,
        start_slot: usize,
        uavs: &[Option<UnorderedAccessViewHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.cs_uavs, start_slot, uavs)
    }

    pub fn cs_set_samplers(
        &mut self,
        start_slot: usize,
        samplers: &[Option<SamplerStateHandle>],
    ) -> Result<(), D3d11Error> {
        set_slots(&mut self.cs_samplers, start_slot, samplers)
    }

    // ---- Clear, Draw, and Dispatch ----

    pub fn clear_render_target_view(&mut self, rtv: RenderTargetViewHandle, color: [f32; 4]) {
        self.commands
            .push(D3d11Command::ClearRenderTargetView { rtv, color });
        self.stats.clear_calls += 1;
    }

    pub fn clear_depth_stencil_view(
        &mut self,
        dsv: DepthStencilViewHandle,
        clear_depth: bool,
        clear_stencil: bool,
        depth: f32,
        stencil: u8,
    ) {
        self.commands.push(D3d11Command::ClearDepthStencilView {
            dsv,
            clear_depth,
            clear_stencil,
            depth,
            stencil,
        });
        self.stats.clear_calls += 1;
    }

    pub fn draw(
        &mut self,
        vertex_count: u32,
        start_vertex_location: u32,
    ) -> Result<(), D3d11Error> {
        if self.ia_topology == D3d11PrimitiveTopology::Undefined {
            return Err(D3d11Error::MissingInputTopology);
        }
        if vertex_count == 0 {
            return Ok(());
        }
        self.commands.push(D3d11Command::Draw {
            vertex_count,
            start_vertex_location,
            topology: self.ia_topology,
            input_layout: self.ia_input_layout,
            vs: self.vs_shader,
            ps: self.ps_shader,
        });
        self.stats.draw_calls += 1;
        Ok(())
    }

    pub fn draw_indexed(
        &mut self,
        index_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
    ) -> Result<(), D3d11Error> {
        if self.ia_topology == D3d11PrimitiveTopology::Undefined {
            return Err(D3d11Error::MissingInputTopology);
        }
        let index_buffer = self
            .ia_index_buffer
            .ok_or(D3d11Error::MissingIndexBuffer)?;
        if index_count == 0 {
            return Ok(());
        }
        self.commands.push(D3d11Command::DrawIndexed {
            index_count,
            start_index_location,
            base_vertex_location,
            topology: self.ia_topology,
            index_buffer,
            vs: self.vs_shader,
            ps: self.ps_shader,
        });
        self.stats.draw_calls += 1;
        Ok(())
    }

    pub fn draw_instanced(
        &mut self,
        vertex_count_per_instance: u32,
        instance_count: u32,
        start_vertex_location: u32,
        start_instance_location: u32,
    ) -> Result<(), D3d11Error> {
        if self.ia_topology == D3d11PrimitiveTopology::Undefined {
            return Err(D3d11Error::MissingInputTopology);
        }
        if vertex_count_per_instance == 0 || instance_count == 0 {
            return Ok(());
        }
        self.commands.push(D3d11Command::DrawInstanced {
            vertex_count_per_instance,
            instance_count,
            start_vertex_location,
            start_instance_location,
            topology: self.ia_topology,
        });
        self.stats.draw_calls += 1;
        Ok(())
    }

    pub fn draw_indexed_instanced(
        &mut self,
        index_count_per_instance: u32,
        instance_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
        start_instance_location: u32,
    ) -> Result<(), D3d11Error> {
        if self.ia_topology == D3d11PrimitiveTopology::Undefined {
            return Err(D3d11Error::MissingInputTopology);
        }
        if self.ia_index_buffer.is_none() {
            return Err(D3d11Error::MissingIndexBuffer);
        }
        if index_count_per_instance == 0 || instance_count == 0 {
            return Ok(());
        }
        self.commands.push(D3d11Command::DrawIndexedInstanced {
            index_count_per_instance,
            instance_count,
            start_index_location,
            base_vertex_location,
            start_instance_location,
            topology: self.ia_topology,
        });
        self.stats.draw_calls += 1;
        Ok(())
    }

    /// Dispatches a compute shader grid (`ID3D11DeviceContext::Dispatch`).
    pub fn dispatch(
        &mut self,
        thread_group_count_x: u32,
        thread_group_count_y: u32,
        thread_group_count_z: u32,
    ) -> Result<(), D3d11Error> {
        let cs = self.cs_shader.ok_or(D3d11Error::MissingComputeShader)?;
        if thread_group_count_x == 0 || thread_group_count_y == 0 || thread_group_count_z == 0 {
            return Ok(());
        }
        self.commands.push(D3d11Command::Dispatch {
            cs,
            thread_group_count_x,
            thread_group_count_y,
            thread_group_count_z,
        });
        self.stats.dispatch_calls += 1;
        self.stats.total_thread_groups += (thread_group_count_x as u64)
            * (thread_group_count_y as u64)
            * (thread_group_count_z as u64);
        Ok(())
    }

    pub fn recorded_commands(&self) -> &[D3d11Command] {
        &self.commands
    }

    pub const fn stats(&self) -> D3d11ContextStats {
        self.stats
    }

    /// Drains all recorded commands, simulating `ID3D11DeviceContext::Flush`.
    pub fn flush(&mut self) -> Vec<D3d11Command> {
        std::mem::take(&mut self.commands)
    }

    pub fn clear_state(&mut self) {
        let commands = std::mem::take(&mut self.commands);
        let stats = self.stats;
        *self = Self::new();
        self.commands = commands;
        self.stats = stats;
    }
}

impl Default for D3D11DeviceContext {
    fn default() -> Self {
        Self::new()
    }
}

fn set_slots<T: Copy>(dest: &mut [Option<T>], start_slot: usize, src: &[Option<T>]) -> Result<(), D3d11Error> {
    if start_slot + src.len() > dest.len() {
        return Err(D3d11Error::OutOfBoundsSlot);
    }
    for (i, item) in src.iter().enumerate() {
        dest[start_slot + i] = *item;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn d3d11_constant_buffer_alignment_enforced() {
        let (mut dev, _ctx) = D3D11Device::create(D3dFeatureLevel::Level11_0);
        let bad = dev.create_buffer(
            D3d11BufferDesc {
                byte_width: 24,
                usage: D3d11Usage::Dynamic,
                bind_flags: D3d11BindFlags::CONSTANT_BUFFER,
                cpu_access_flags: D3d11CpuAccessFlags::WRITE,
                structure_byte_stride: 0,
            },
            None,
        );
        assert_eq!(bad, Err(D3d11Error::ConstantBufferUnaligned));

        let good = dev.create_buffer(
            D3d11BufferDesc {
                byte_width: 64,
                usage: D3d11Usage::Dynamic,
                bind_flags: D3d11BindFlags::CONSTANT_BUFFER,
                cpu_access_flags: D3d11CpuAccessFlags::WRITE,
                structure_byte_stride: 0,
            },
            None,
        );
        assert!(good.is_ok());
    }

    #[test]
    fn d3d11_graphics_and_compute_pipeline() {
        let (mut dev, mut ctx) = D3D11Device::create(D3dFeatureLevel::Level11_1);

        let rt_tex = dev
            .create_texture2d(
                D3d11Texture2DDesc {
                    width: 640,
                    height: 480,
                    mip_levels: 1,
                    array_size: 1,
                    format: DxgiFormat::R8G8B8A8Unorm,
                    sample_count: 1,
                    usage: D3d11Usage::Default,
                    bind_flags: D3d11BindFlags::RENDER_TARGET.union(D3d11BindFlags::SHADER_RESOURCE),
                    cpu_access_flags: D3d11CpuAccessFlags::NONE,
                },
                None,
            )
            .unwrap();
        let rtv = dev
            .create_render_target_view(D3d11ViewTarget::Texture2D(rt_tex), DxgiFormat::R8G8B8A8Unorm)
            .unwrap();

        let vb = dev
            .create_buffer(
                D3d11BufferDesc {
                    byte_width: 96,
                    usage: D3d11Usage::Default,
                    bind_flags: D3d11BindFlags::VERTEX_BUFFER,
                    cpu_access_flags: D3d11CpuAccessFlags::NONE,
                    structure_byte_stride: 0,
                },
                None,
            )
            .unwrap();
        let ib = dev
            .create_buffer(
                D3d11BufferDesc {
                    byte_width: 12,
                    usage: D3d11Usage::Default,
                    bind_flags: D3d11BindFlags::INDEX_BUFFER,
                    cpu_access_flags: D3d11CpuAccessFlags::NONE,
                    structure_byte_stride: 0,
                },
                None,
            )
            .unwrap();
        let cb = dev
            .create_buffer(
                D3d11BufferDesc {
                    byte_width: 64,
                    usage: D3d11Usage::Dynamic,
                    bind_flags: D3d11BindFlags::CONSTANT_BUFFER,
                    cpu_access_flags: D3d11CpuAccessFlags::WRITE,
                    structure_byte_stride: 0,
                },
                None,
            )
            .unwrap();
        let uav_buf = dev
            .create_buffer(
                D3d11BufferDesc {
                    byte_width: 256,
                    usage: D3d11Usage::Default,
                    bind_flags: D3d11BindFlags::UNORDERED_ACCESS,
                    cpu_access_flags: D3d11CpuAccessFlags::NONE,
                    structure_byte_stride: 16,
                },
                None,
            )
            .unwrap();
        let uav = dev
            .create_unordered_access_view(D3d11ViewTarget::Buffer(uav_buf), DxgiFormat::R32G32B32A32Float)
            .unwrap();

        let layout = dev
            .create_input_layout(vec![D3d11InputElementDesc {
                semantic_name: String::from("POSITION"),
                semantic_index: 0,
                format: DxgiFormat::R32G32B32Float,
                input_slot: 0,
                aligned_byte_offset: 0,
                per_instance: false,
                instance_data_step_rate: 0,
            }])
            .unwrap();
        let vs = dev.create_vertex_shader(b"DXBC_VS").unwrap();
        let ps = dev.create_pixel_shader(b"DXBC_PS").unwrap();
        let cs = dev.create_compute_shader(b"DXBC_CS").unwrap();
        let blend = dev.create_blend_state(BlendStateDesc::default());
        let rast = dev.create_rasterizer_state(RasterizerStateDesc::default());
        let ds = dev.create_depth_stencil_state(DepthStencilStateDesc::default());

        ctx.om_set_render_targets(&[Some(rtv)], None).unwrap();
        ctx.om_set_blend_state(Some(blend), [1.0; 4], 0xFFFF_FFFF);
        ctx.om_set_depth_stencil_state(Some(ds), 0);
        ctx.rs_set_state(Some(rast));
        ctx.rs_set_viewports(&[D3d11Viewport {
            top_left_x: 0.0,
            top_left_y: 0.0,
            width: 640.0,
            height: 480.0,
            min_depth: 0.0,
            max_depth: 1.0,
        }]);
        ctx.clear_render_target_view(rtv, [0.1, 0.2, 0.3, 1.0]);
        ctx.ia_set_input_layout(Some(layout));
        ctx.ia_set_primitive_topology(D3d11PrimitiveTopology::TriangleList);
        ctx.ia_set_vertex_buffers(
            0,
            &[Some(VertexBufferBinding {
                buffer: vb,
                stride: 12,
                offset: 0,
            })],
        )
        .unwrap();
        ctx.ia_set_index_buffer(Some(IndexBufferBinding {
            buffer: ib,
            format: DxgiFormat::R16Uint,
            offset: 0,
        }));
        ctx.vs_set_shader(Some(vs));
        ctx.vs_set_constant_buffers(0, &[Some(cb)]).unwrap();
        ctx.ps_set_shader(Some(ps));
        ctx.draw_indexed(3, 0, 0).unwrap();

        ctx.cs_set_shader(Some(cs));
        ctx.cs_set_unordered_access_views(0, &[Some(uav)]).unwrap();
        ctx.dispatch(8, 4, 1).unwrap();

        assert_eq!(ctx.stats().clear_calls, 1);
        assert_eq!(ctx.stats().draw_calls, 1);
        assert_eq!(ctx.stats().dispatch_calls, 1);
        assert_eq!(ctx.stats().total_thread_groups, 32);
        let cmds = ctx.flush();
        assert_eq!(cmds.len(), 3);
        assert!(ctx.recorded_commands().is_empty());
    }
}
