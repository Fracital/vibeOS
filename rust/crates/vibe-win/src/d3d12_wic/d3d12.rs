//! Direct3D 12 (`d3d12.dll`) and HLSL/DXBC Shader Compiler (`d3dcompiler_47.dll`).
//!
//! Provides a zero-dependency software model of the D3D12 command submission
//! architecture (`D3D12Device`, `D3D12CommandQueue`, `D3D12CommandAllocator`,
//! `D3D12GraphicsCommandList`, `D3D12Fence`, `D3D12DescriptorHeap`) alongside
//! a DXBC (`0x43425844`) container parser/builder and minimal HLSL/DXBC to WGSL
//! shader transpiler for vertex, pixel, and compute shaders.

use std::collections::BTreeMap;
use std::fmt;

/// DXBC container magic (`"DXBC"` in little-endian: `0x43425844`).
pub const DXBC_MAGIC: u32 = 0x4342_5844;

/// Common HRESULT constants used by D3D12.
pub const S_OK: i32 = 0;
pub const E_INVALIDARG: i32 = -2147024809_i32; // 0x80070057
pub const E_OUTOFMEMORY: i32 = -2147024882_i32; // 0x8007000E
pub const DXGI_ERROR_INVALID_CALL: i32 = -2005270527_i32; // 0x887A0001

/// Error type returned by D3D12 and D3DCompiler operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum D3D12Error {
    InvalidArgument(&'static str),
    CommandListClosed,
    CommandListNotClosed,
    IncompatibleCommandListType {
        queue: D3D12CommandListType,
        list: D3D12CommandListType,
    },
    AllocatorInFlight,
    ResourceNotFound(u64),
    BufferOutOfBounds {
        offset: u64,
        len: u64,
        capacity: u64,
    },
    DescriptorOutOfRange {
        index: u32,
        capacity: u32,
    },
    FenceNotSignaled {
        current: u64,
        required: u64,
    },
    NonMonotonicFence {
        current: u64,
        attempted: u64,
    },
    InvalidDxbc(&'static str),
    ShaderCompileError(String),
}

impl D3D12Error {
    /// Returns an approximate Win32/DXGI HRESULT for this error.
    pub fn hresult(&self) -> i32 {
        match self {
            Self::InvalidArgument(_)
            | Self::DescriptorOutOfRange { .. }
            | Self::BufferOutOfBounds { .. }
            | Self::InvalidDxbc(_)
            | Self::ShaderCompileError(_) => E_INVALIDARG,
            Self::CommandListClosed
            | Self::CommandListNotClosed
            | Self::IncompatibleCommandListType { .. }
            | Self::AllocatorInFlight
            | Self::ResourceNotFound(_)
            | Self::FenceNotSignaled { .. }
            | Self::NonMonotonicFence { .. } => DXGI_ERROR_INVALID_CALL,
        }
    }
}

impl fmt::Display for D3D12Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "D3D12 invalid argument: {msg}"),
            Self::CommandListClosed => write!(f, "D3D12 command list is closed"),
            Self::CommandListNotClosed => write!(f, "D3D12 command list must be closed before execution"),
            Self::IncompatibleCommandListType { queue, list } => {
                write!(f, "command list type {list:?} cannot execute on {queue:?} queue")
            }
            Self::AllocatorInFlight => write!(f, "D3D12 command allocator is still in flight"),
            Self::ResourceNotFound(id) => write!(f, "D3D12 resource {id} not found"),
            Self::BufferOutOfBounds { offset, len, capacity } => {
                write!(f, "buffer copy out of bounds: offset={offset}, len={len}, capacity={capacity}")
            }
            Self::DescriptorOutOfRange { index, capacity } => {
                write!(f, "descriptor index {index} out of range (capacity {capacity})")
            }
            Self::FenceNotSignaled { current, required } => {
                write!(f, "fence value {current} has not reached {required}")
            }
            Self::NonMonotonicFence { current, attempted } => {
                write!(f, "fence signal {attempted} is less than current value {current}")
            }
            Self::InvalidDxbc(msg) => write!(f, "invalid DXBC container: {msg}"),
            Self::ShaderCompileError(msg) => write!(f, "HLSL/DXBC compile error: {msg}"),
        }
    }
}

impl std::error::Error for D3D12Error {}

/// Command queue and command list engine type (`D3D12_COMMAND_LIST_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3D12CommandListType {
    Direct = 0,
    Bundle = 1,
    Compute = 2,
    Copy = 3,
}

/// Descriptor heap classification (`D3D12_DESCRIPTOR_HEAP_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3D12DescriptorHeapType {
    CbvSrvUav = 0,
    Sampler = 1,
    Rtv = 2,
    Dsv = 3,
}

/// Descriptor heap visibility flags (`D3D12_DESCRIPTOR_HEAP_FLAGS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3D12DescriptorHeapFlags {
    None = 0,
    ShaderVisible = 1,
}

/// Resource usage state bitmask (`D3D12_RESOURCE_STATES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct D3D12ResourceStates(pub u32);

impl D3D12ResourceStates {
    pub const COMMON: Self = Self(0);
    pub const VERTEX_AND_CONSTANT_BUFFER: Self = Self(0x1);
    pub const INDEX_BUFFER: Self = Self(0x2);
    pub const RENDER_TARGET: Self = Self(0x4);
    pub const UNORDERED_ACCESS: Self = Self(0x8);
    pub const DEPTH_WRITE: Self = Self(0x10);
    pub const DEPTH_READ: Self = Self(0x20);
    pub const NON_PIXEL_SHADER_RESOURCE: Self = Self(0x40);
    pub const PIXEL_SHADER_RESOURCE: Self = Self(0x80);
    pub const COPY_DEST: Self = Self(0x400);
    pub const COPY_SOURCE: Self = Self(0x800);
    pub const PRESENT: Self = Self(0);
    pub const GENERIC_READ: Self = Self(0x1 | 0x2 | 0x40 | 0x80 | 0x800);

    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub const fn contains(self, other: Self) -> bool {
        (self.0 & other.0) == other.0
    }
}

/// Resource barrier entry (`D3D12_RESOURCE_BARRIER`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3D12ResourceBarrier {
    Transition {
        resource_id: u64,
        subresource: u32,
        state_before: D3D12ResourceStates,
        state_after: D3D12ResourceStates,
    },
    Uav {
        resource_id: u64,
    },
    Aliasing {
        resource_before: u64,
        resource_after: u64,
    },
}

/// Resource heap memory pool (`D3D12_HEAP_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3D12HeapType {
    Default = 1,
    Upload = 2,
    Readback = 3,
}

/// Resource dimension (`D3D12_RESOURCE_DIMENSION`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3D12ResourceDimension {
    Buffer = 1,
    Texture1D = 2,
    Texture2D = 3,
    Texture3D = 4,
}

/// Minimal DXGI/D3D12 pixel and buffer formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3D12Format {
    Unknown,
    R8G8B8A8Unorm,
    B8G8R8A8Unorm,
    R32G32B32A32Float,
    R32G32B32Float,
    R32G32Float,
    R32Float,
    R16Uint,
    R32Uint,
    D24UnormS8Uint,
    D32Float,
}

impl D3D12Format {
    /// Bytes per pixel/element for tightly packed layouts.
    pub const fn bytes_per_element(self) -> u32 {
        match self {
            Self::Unknown => 1,
            Self::R16Uint => 2,
            Self::R8G8B8A8Unorm
            | Self::B8G8R8A8Unorm
            | Self::R32Float
            | Self::R32Uint
            | Self::D24UnormS8Uint
            | Self::D32Float => 4,
            Self::R32G32Float => 8,
            Self::R32G32B32Float => 12,
            Self::R32G32B32A32Float => 16,
        }
    }
}

/// Resource description (`D3D12_RESOURCE_DESC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D12ResourceDesc {
    pub dimension: D3D12ResourceDimension,
    pub width: u64,
    pub height: u32,
    pub depth_or_array_size: u16,
    pub mip_levels: u16,
    pub format: D3D12Format,
}

impl D3D12ResourceDesc {
    pub fn buffer(byte_size: u64) -> Self {
        Self {
            dimension: D3D12ResourceDimension::Buffer,
            width: byte_size,
            height: 1,
            depth_or_array_size: 1,
            mip_levels: 1,
            format: D3D12Format::Unknown,
        }
    }

    pub fn texture_2d(width: u32, height: u32, format: D3D12Format) -> Self {
        Self {
            dimension: D3D12ResourceDimension::Texture2D,
            width: u64::from(width),
            height,
            depth_or_array_size: 1,
            mip_levels: 1,
            format,
        }
    }

    pub fn byte_size(&self) -> usize {
        match self.dimension {
            D3D12ResourceDimension::Buffer => self.width as usize,
            _ => {
                (self.width as usize)
                    .saturating_mul(self.height as usize)
                    .saturating_mul(self.depth_or_array_size.max(1) as usize)
                    .saturating_mul(self.format.bytes_per_element() as usize)
            }
        }
    }
}

/// GPU/CPU backed resource (`ID3D12Resource`).
#[derive(Debug, Clone)]
pub struct D3D12Resource {
    pub id: u64,
    pub heap_type: D3D12HeapType,
    pub desc: D3D12ResourceDesc,
    pub state: D3D12ResourceStates,
    pub data: Vec<u8>,
}

impl D3D12Resource {
    pub fn new(
        id: u64,
        heap_type: D3D12HeapType,
        desc: D3D12ResourceDesc,
        initial_state: D3D12ResourceStates,
    ) -> Self {
        let len = desc.byte_size();
        Self {
            id,
            heap_type,
            desc,
            state: initial_state,
            data: vec![0u8; len],
        }
    }

    /// Writes bytes into the resource backing store (for upload/CPU staging).
    pub fn write(&mut self, offset: usize, bytes: &[u8]) -> Result<(), D3D12Error> {
        let end = offset.saturating_add(bytes.len());
        if end > self.data.len() {
            return Err(D3D12Error::BufferOutOfBounds {
                offset: offset as u64,
                len: bytes.len() as u64,
                capacity: self.data.len() as u64,
            });
        }
        self.data[offset..end].copy_from_slice(bytes);
        Ok(())
    }

    /// Reads bytes from the resource backing store.
    pub fn read(&self, offset: usize, len: usize) -> Result<&[u8], D3D12Error> {
        let end = offset.saturating_add(len);
        if end > self.data.len() {
            return Err(D3D12Error::BufferOutOfBounds {
                offset: offset as u64,
                len: len as u64,
                capacity: self.data.len() as u64,
            });
        }
        Ok(&self.data[offset..end])
    }

    /// Synthetic GPU virtual address for vertex/index/constant buffer views.
    pub fn gpu_virtual_address(&self) -> u64 {
        0x1000_0000_0000_u64 + (self.id << 24)
    }
}

/// CPU descriptor handle (`D3D12_CPU_DESCRIPTOR_HANDLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct D3D12CpuDescriptorHandle {
    pub heap_id: u64,
    pub index: u32,
    pub ptr: u64,
}

/// GPU descriptor handle (`D3D12_GPU_DESCRIPTOR_HANDLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct D3D12GpuDescriptorHandle {
    pub heap_id: u64,
    pub index: u32,
    pub ptr: u64,
}

/// Descriptor slot contents inside a `D3D12DescriptorHeap`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum D3D12Descriptor {
    Empty,
    Cbv {
        resource_id: u64,
        offset: u64,
        size_in_bytes: u32,
    },
    Srv {
        resource_id: u64,
        format: D3D12Format,
    },
    Uav {
        resource_id: u64,
        format: D3D12Format,
    },
    Rtv {
        resource_id: u64,
        format: D3D12Format,
    },
    Dsv {
        resource_id: u64,
        format: D3D12Format,
    },
    Sampler {
        linear_filter: bool,
        address_clamp: bool,
    },
}

/// Descriptor heap (`ID3D12DescriptorHeap`).
#[derive(Debug, Clone)]
pub struct D3D12DescriptorHeap {
    pub id: u64,
    pub heap_type: D3D12DescriptorHeapType,
    pub flags: D3D12DescriptorHeapFlags,
    pub increment_size: u32,
    entries: Vec<D3D12Descriptor>,
}

impl D3D12DescriptorHeap {
    pub fn new(
        id: u64,
        heap_type: D3D12DescriptorHeapType,
        num_descriptors: u32,
        flags: D3D12DescriptorHeapFlags,
    ) -> Result<Self, D3D12Error> {
        if num_descriptors == 0 {
            return Err(D3D12Error::InvalidArgument("num_descriptors must be > 0"));
        }
        if matches!(heap_type, D3D12DescriptorHeapType::Rtv | D3D12DescriptorHeapType::Dsv)
            && flags == D3D12DescriptorHeapFlags::ShaderVisible
        {
            return Err(D3D12Error::InvalidArgument(
                "RTV and DSV heaps cannot be shader-visible",
            ));
        }
        let increment_size = match heap_type {
            D3D12DescriptorHeapType::CbvSrvUav => 32,
            D3D12DescriptorHeapType::Sampler => 16,
            D3D12DescriptorHeapType::Rtv => 16,
            D3D12DescriptorHeapType::Dsv => 16,
        };
        Ok(Self {
            id,
            heap_type,
            flags,
            increment_size,
            entries: vec![D3D12Descriptor::Empty; num_descriptors as usize],
        })
    }

    pub fn len(&self) -> u32 {
        self.entries.len() as u32
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn cpu_descriptor_handle(&self, index: u32) -> Result<D3D12CpuDescriptorHandle, D3D12Error> {
        if index >= self.len() {
            return Err(D3D12Error::DescriptorOutOfRange {
                index,
                capacity: self.len(),
            });
        }
        Ok(D3D12CpuDescriptorHandle {
            heap_id: self.id,
            index,
            ptr: (self.id << 20) + u64::from(index) * u64::from(self.increment_size),
        })
    }

    pub fn gpu_descriptor_handle(&self, index: u32) -> Result<D3D12GpuDescriptorHandle, D3D12Error> {
        if self.flags != D3D12DescriptorHeapFlags::ShaderVisible {
            return Err(D3D12Error::InvalidArgument("descriptor heap is not shader-visible"));
        }
        if index >= self.len() {
            return Err(D3D12Error::DescriptorOutOfRange {
                index,
                capacity: self.len(),
            });
        }
        Ok(D3D12GpuDescriptorHandle {
            heap_id: self.id,
            index,
            ptr: 0x2000_0000_0000_u64
                + (self.id << 20)
                + u64::from(index) * u64::from(self.increment_size),
        })
    }

    pub fn set_descriptor(
        &mut self,
        index: u32,
        descriptor: D3D12Descriptor,
    ) -> Result<(), D3D12Error> {
        if index >= self.len() {
            return Err(D3D12Error::DescriptorOutOfRange {
                index,
                capacity: self.len(),
            });
        }
        let valid = match (self.heap_type, &descriptor) {
            (_, D3D12Descriptor::Empty) => true,
            (
                D3D12DescriptorHeapType::CbvSrvUav,
                D3D12Descriptor::Cbv { .. }
                | D3D12Descriptor::Srv { .. }
                | D3D12Descriptor::Uav { .. },
            ) => true,
            (D3D12DescriptorHeapType::Sampler, D3D12Descriptor::Sampler { .. }) => true,
            (D3D12DescriptorHeapType::Rtv, D3D12Descriptor::Rtv { .. }) => true,
            (D3D12DescriptorHeapType::Dsv, D3D12Descriptor::Dsv { .. }) => true,
            _ => false,
        };
        if !valid {
            return Err(D3D12Error::InvalidArgument(
                "descriptor type does not match heap type",
            ));
        }
        self.entries[index as usize] = descriptor;
        Ok(())
    }

    pub fn get_descriptor(&self, index: u32) -> Result<&D3D12Descriptor, D3D12Error> {
        self.entries
            .get(index as usize)
            .ok_or(D3D12Error::DescriptorOutOfRange {
                index,
                capacity: self.len(),
            })
    }
}

/// Root signature parameter entry (`D3D12_ROOT_PARAMETER`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum D3D12RootParameter {
    Constants32Bit {
        shader_register: u32,
        register_space: u32,
        num_32bit_values: u32,
    },
    Cbv {
        shader_register: u32,
        register_space: u32,
    },
    Srv {
        shader_register: u32,
        register_space: u32,
    },
    Uav {
        shader_register: u32,
        register_space: u32,
    },
    DescriptorTable {
        heap_type: D3D12DescriptorHeapType,
        base_shader_register: u32,
        num_descriptors: u32,
    },
}

/// Root signature (`ID3D12RootSignature`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D12RootSignature {
    pub id: u64,
    pub parameters: Vec<D3D12RootParameter>,
}

/// Shader bytecode payload (DXBC bytes plus optional transpiled WGSL).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D12ShaderBytecode {
    pub dxbc: Vec<u8>,
    pub wgsl: Option<String>,
}

/// Graphics pipeline state description (`D3D12_GRAPHICS_PIPELINE_STATE_DESC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D12GraphicsPipelineStateDesc {
    pub root_signature_id: u64,
    pub vs: D3D12ShaderBytecode,
    pub ps: Option<D3D12ShaderBytecode>,
    pub rtv_formats: Vec<D3D12Format>,
    pub dsv_format: D3D12Format,
}

/// Compute pipeline state description (`D3D12_COMPUTE_PIPELINE_STATE_DESC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D12ComputePipelineStateDesc {
    pub root_signature_id: u64,
    pub cs: D3D12ShaderBytecode,
}

/// Pipeline state object (`ID3D12PipelineState`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum D3D12PipelineState {
    Graphics {
        id: u64,
        desc: D3D12GraphicsPipelineStateDesc,
    },
    Compute {
        id: u64,
        desc: D3D12ComputePipelineStateDesc,
    },
}

impl D3D12PipelineState {
    pub fn id(&self) -> u64 {
        match self {
            Self::Graphics { id, .. } | Self::Compute { id, .. } => *id,
        }
    }
}

/// Input assembler primitive topology (`D3D_PRIMITIVE_TOPOLOGY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum D3D12PrimitiveTopology {
    PointList = 1,
    LineList = 2,
    LineStrip = 3,
    TriangleList = 4,
    TriangleStrip = 5,
}

/// Viewport (`D3D12_VIEWPORT`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3D12Viewport {
    pub top_left_x: f32,
    pub top_left_y: f32,
    pub width: f32,
    pub height: f32,
    pub min_depth: f32,
    pub max_depth: f32,
}

/// Scissor rectangle (`D3D12_RECT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D12Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// Vertex buffer view (`D3D12_VERTEX_BUFFER_VIEW`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D12VertexBufferView {
    pub buffer_location: u64,
    pub size_in_bytes: u32,
    pub stride_in_bytes: u32,
}

/// Index buffer view (`D3D12_INDEX_BUFFER_VIEW`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D12IndexBufferView {
    pub buffer_location: u64,
    pub size_in_bytes: u32,
    pub format: D3D12Format,
}

/// Monotonic GPU/CPU synchronization fence (`ID3D12Fence`).
#[derive(Debug, Clone)]
pub struct D3D12Fence {
    pub id: u64,
    completed_value: u64,
    signaled_history: Vec<u64>,
}

impl D3D12Fence {
    pub fn new(id: u64, initial_value: u64) -> Self {
        Self {
            id,
            completed_value: initial_value,
            signaled_history: vec![initial_value],
        }
    }

    pub fn completed_value(&self) -> u64 {
        self.completed_value
    }

    /// Monotonically advances the fence value.
    pub fn signal(&mut self, value: u64) -> Result<(), D3D12Error> {
        if value < self.completed_value {
            return Err(D3D12Error::NonMonotonicFence {
                current: self.completed_value,
                attempted: value,
            });
        }
        self.completed_value = value;
        self.signaled_history.push(value);
        Ok(())
    }

    /// Checks whether the fence has reached at least `value`.
    pub fn wait(&self, value: u64) -> Result<(), D3D12Error> {
        if self.completed_value >= value {
            Ok(())
        } else {
            Err(D3D12Error::FenceNotSignaled {
                current: self.completed_value,
                required: value,
            })
        }
    }

    pub fn signaled_history(&self) -> &[u64] {
        &self.signaled_history
    }
}

/// Command allocator (`ID3D12CommandAllocator`).
#[derive(Debug, Clone)]
pub struct D3D12CommandAllocator {
    pub id: u64,
    pub list_type: D3D12CommandListType,
    in_flight: bool,
    reset_count: u64,
}

impl D3D12CommandAllocator {
    pub fn new(id: u64, list_type: D3D12CommandListType) -> Self {
        Self {
            id,
            list_type,
            in_flight: false,
            reset_count: 0,
        }
    }

    pub fn reset(&mut self) -> Result<(), D3D12Error> {
        if self.in_flight {
            return Err(D3D12Error::AllocatorInFlight);
        }
        self.reset_count += 1;
        Ok(())
    }

    pub fn reset_count(&self) -> u64 {
        self.reset_count
    }

    pub fn is_in_flight(&self) -> bool {
        self.in_flight
    }
}

/// Recorded command inside a `D3D12GraphicsCommandList`.
#[derive(Debug, Clone, PartialEq)]
pub enum D3D12Command {
    ResourceBarrier(Vec<D3D12ResourceBarrier>),
    SetGraphicsRootSignature(u64),
    SetComputeRootSignature(u64),
    SetPipelineState(u64),
    SetDescriptorHeaps(Vec<u64>),
    SetGraphicsRoot32BitConstants {
        root_parameter_index: u32,
        values: Vec<u32>,
        dest_offset: u32,
    },
    SetComputeRoot32BitConstants {
        root_parameter_index: u32,
        values: Vec<u32>,
        dest_offset: u32,
    },
    SetGraphicsRootDescriptorTable {
        root_parameter_index: u32,
        base_descriptor: D3D12GpuDescriptorHandle,
    },
    SetComputeRootDescriptorTable {
        root_parameter_index: u32,
        base_descriptor: D3D12GpuDescriptorHandle,
    },
    IaSetPrimitiveTopology(D3D12PrimitiveTopology),
    IaSetVertexBuffers {
        start_slot: u32,
        views: Vec<D3D12VertexBufferView>,
    },
    IaSetIndexBuffer(Option<D3D12IndexBufferView>),
    RsSetViewports(Vec<D3D12Viewport>),
    RsSetScissorRects(Vec<D3D12Rect>),
    OmSetRenderTargets {
        rtvs: Vec<D3D12CpuDescriptorHandle>,
        dsv: Option<D3D12CpuDescriptorHandle>,
    },
    ClearRenderTargetView {
        rtv: D3D12CpuDescriptorHandle,
        color: [f32; 4],
    },
    ClearDepthStencilView {
        dsv: D3D12CpuDescriptorHandle,
        depth: f32,
        stencil: u8,
    },
    DrawInstanced {
        vertex_count_per_instance: u32,
        instance_count: u32,
        start_vertex_location: u32,
        start_instance_location: u32,
    },
    DrawIndexedInstanced {
        index_count_per_instance: u32,
        instance_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
        start_instance_location: u32,
    },
    Dispatch {
        thread_group_count_x: u32,
        thread_group_count_y: u32,
        thread_group_count_z: u32,
    },
    CopyBufferRegion {
        dst_resource_id: u64,
        dst_offset: u64,
        src_resource_id: u64,
        src_offset: u64,
        num_bytes: u64,
    },
}

/// Graphics/compute/copy command list (`ID3D12GraphicsCommandList`).
#[derive(Debug, Clone)]
pub struct D3D12GraphicsCommandList {
    pub id: u64,
    pub list_type: D3D12CommandListType,
    pub allocator_id: u64,
    closed: bool,
    commands: Vec<D3D12Command>,
}

impl D3D12GraphicsCommandList {
    pub fn new(
        id: u64,
        list_type: D3D12CommandListType,
        allocator: &D3D12CommandAllocator,
        initial_pso: Option<u64>,
    ) -> Result<Self, D3D12Error> {
        if allocator.list_type != list_type {
            return Err(D3D12Error::IncompatibleCommandListType {
                queue: allocator.list_type,
                list: list_type,
            });
        }
        let mut commands = Vec::new();
        if let Some(pso) = initial_pso {
            commands.push(D3D12Command::SetPipelineState(pso));
        }
        Ok(Self {
            id,
            list_type,
            allocator_id: allocator.id,
            closed: false,
            commands,
        })
    }

    fn ensure_open(&self) -> Result<(), D3D12Error> {
        if self.closed {
            Err(D3D12Error::CommandListClosed)
        } else {
            Ok(())
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed
    }

    pub fn commands(&self) -> &[D3D12Command] {
        &self.commands
    }

    pub fn reset(
        &mut self,
        allocator: &D3D12CommandAllocator,
        initial_pso: Option<u64>,
    ) -> Result<(), D3D12Error> {
        if allocator.list_type != self.list_type {
            return Err(D3D12Error::IncompatibleCommandListType {
                queue: allocator.list_type,
                list: self.list_type,
            });
        }
        self.allocator_id = allocator.id;
        self.closed = false;
        self.commands.clear();
        if let Some(pso) = initial_pso {
            self.commands.push(D3D12Command::SetPipelineState(pso));
        }
        Ok(())
    }

    pub fn resource_barrier(
        &mut self,
        barriers: &[D3D12ResourceBarrier],
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        if barriers.is_empty() {
            return Err(D3D12Error::InvalidArgument("resource_barrier requires >= 1 barrier"));
        }
        self.commands
            .push(D3D12Command::ResourceBarrier(barriers.to_vec()));
        Ok(())
    }

    pub fn set_graphics_root_signature(&mut self, root_sig_id: u64) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::SetGraphicsRootSignature(root_sig_id));
        Ok(())
    }

    pub fn set_compute_root_signature(&mut self, root_sig_id: u64) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::SetComputeRootSignature(root_sig_id));
        Ok(())
    }

    pub fn set_pipeline_state(&mut self, pso_id: u64) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::SetPipelineState(pso_id));
        Ok(())
    }

    pub fn set_descriptor_heaps(&mut self, heap_ids: &[u64]) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::SetDescriptorHeaps(heap_ids.to_vec()));
        Ok(())
    }

    pub fn set_graphics_root_32bit_constants(
        &mut self,
        root_parameter_index: u32,
        values: &[u32],
        dest_offset: u32,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::SetGraphicsRoot32BitConstants {
            root_parameter_index,
            values: values.to_vec(),
            dest_offset,
        });
        Ok(())
    }

    pub fn set_compute_root_32bit_constants(
        &mut self,
        root_parameter_index: u32,
        values: &[u32],
        dest_offset: u32,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::SetComputeRoot32BitConstants {
            root_parameter_index,
            values: values.to_vec(),
            dest_offset,
        });
        Ok(())
    }

    pub fn set_graphics_root_descriptor_table(
        &mut self,
        root_parameter_index: u32,
        base_descriptor: D3D12GpuDescriptorHandle,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::SetGraphicsRootDescriptorTable {
                root_parameter_index,
                base_descriptor,
            });
        Ok(())
    }

    pub fn set_compute_root_descriptor_table(
        &mut self,
        root_parameter_index: u32,
        base_descriptor: D3D12GpuDescriptorHandle,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::SetComputeRootDescriptorTable {
                root_parameter_index,
                base_descriptor,
            });
        Ok(())
    }

    pub fn ia_set_primitive_topology(
        &mut self,
        topology: D3D12PrimitiveTopology,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::IaSetPrimitiveTopology(topology));
        Ok(())
    }

    pub fn ia_set_vertex_buffers(
        &mut self,
        start_slot: u32,
        views: &[D3D12VertexBufferView],
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::IaSetVertexBuffers {
            start_slot,
            views: views.to_vec(),
        });
        Ok(())
    }

    pub fn ia_set_index_buffer(
        &mut self,
        view: Option<D3D12IndexBufferView>,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::IaSetIndexBuffer(view));
        Ok(())
    }

    pub fn rs_set_viewports(&mut self, viewports: &[D3D12Viewport]) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::RsSetViewports(viewports.to_vec()));
        Ok(())
    }

    pub fn rs_set_scissor_rects(&mut self, rects: &[D3D12Rect]) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::RsSetScissorRects(rects.to_vec()));
        Ok(())
    }

    pub fn om_set_render_targets(
        &mut self,
        rtvs: &[D3D12CpuDescriptorHandle],
        dsv: Option<D3D12CpuDescriptorHandle>,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::OmSetRenderTargets {
            rtvs: rtvs.to_vec(),
            dsv,
        });
        Ok(())
    }

    pub fn clear_render_target_view(
        &mut self,
        rtv: D3D12CpuDescriptorHandle,
        color: [f32; 4],
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands
            .push(D3D12Command::ClearRenderTargetView { rtv, color });
        Ok(())
    }

    pub fn clear_depth_stencil_view(
        &mut self,
        dsv: D3D12CpuDescriptorHandle,
        depth: f32,
        stencil: u8,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::ClearDepthStencilView {
            dsv,
            depth,
            stencil,
        });
        Ok(())
    }

    pub fn draw_instanced(
        &mut self,
        vertex_count_per_instance: u32,
        instance_count: u32,
        start_vertex_location: u32,
        start_instance_location: u32,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::DrawInstanced {
            vertex_count_per_instance,
            instance_count,
            start_vertex_location,
            start_instance_location,
        });
        Ok(())
    }

    pub fn draw_indexed_instanced(
        &mut self,
        index_count_per_instance: u32,
        instance_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
        start_instance_location: u32,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::DrawIndexedInstanced {
            index_count_per_instance,
            instance_count,
            start_index_location,
            base_vertex_location,
            start_instance_location,
        });
        Ok(())
    }

    pub fn dispatch(
        &mut self,
        thread_group_count_x: u32,
        thread_group_count_y: u32,
        thread_group_count_z: u32,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::Dispatch {
            thread_group_count_x,
            thread_group_count_y,
            thread_group_count_z,
        });
        Ok(())
    }

    pub fn copy_buffer_region(
        &mut self,
        dst_resource_id: u64,
        dst_offset: u64,
        src_resource_id: u64,
        src_offset: u64,
        num_bytes: u64,
    ) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.commands.push(D3D12Command::CopyBufferRegion {
            dst_resource_id,
            dst_offset,
            src_resource_id,
            src_offset,
            num_bytes,
        });
        Ok(())
    }

    pub fn close(&mut self) -> Result<(), D3D12Error> {
        self.ensure_open()?;
        self.closed = true;
        Ok(())
    }
}

/// Execution telemetry accumulated by a `D3D12CommandQueue`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct D3D12QueueStats {
    pub submissions: u64,
    pub command_lists_executed: u64,
    pub draw_calls: u64,
    pub dispatch_calls: u64,
    pub copy_ops: u64,
    pub barriers: u64,
}

/// Command queue (`ID3D12CommandQueue`).
#[derive(Debug, Clone)]
pub struct D3D12CommandQueue {
    pub id: u64,
    pub queue_type: D3D12CommandListType,
    pub stats: D3D12QueueStats,
}

impl D3D12CommandQueue {
    pub fn new(id: u64, queue_type: D3D12CommandListType) -> Result<Self, D3D12Error> {
        if queue_type == D3D12CommandListType::Bundle {
            return Err(D3D12Error::InvalidArgument(
                "cannot create a command queue of type Bundle",
            ));
        }
        Ok(Self {
            id,
            queue_type,
            stats: D3D12QueueStats::default(),
        })
    }

    fn validate_list(&self, list: &D3D12GraphicsCommandList) -> Result<(), D3D12Error> {
        if !list.is_closed() {
            return Err(D3D12Error::CommandListNotClosed);
        }
        if list.list_type != self.queue_type {
            return Err(D3D12Error::IncompatibleCommandListType {
                queue: self.queue_type,
                list: list.list_type,
            });
        }
        Ok(())
    }

    /// Executes closed command lists on this queue and updates telemetry.
    pub fn execute_command_lists(
        &mut self,
        lists: &[&D3D12GraphicsCommandList],
    ) -> Result<(), D3D12Error> {
        for list in lists {
            self.validate_list(list)?;
        }
        self.stats.submissions += 1;
        for list in lists {
            self.stats.command_lists_executed += 1;
            for cmd in list.commands() {
                match cmd {
                    D3D12Command::DrawInstanced { .. }
                    | D3D12Command::DrawIndexedInstanced { .. } => self.stats.draw_calls += 1,
                    D3D12Command::Dispatch { .. } => self.stats.dispatch_calls += 1,
                    D3D12Command::CopyBufferRegion { .. } => self.stats.copy_ops += 1,
                    D3D12Command::ResourceBarrier(b) => self.stats.barriers += b.len() as u64,
                    _ => {}
                }
            }
        }
        Ok(())
    }

    /// Signals a fence from the queue.
    pub fn signal(&self, fence: &mut D3D12Fence, value: u64) -> Result<(), D3D12Error> {
        fence.signal(value)
    }

    /// Waits for a fence value on the queue.
    pub fn wait(&self, fence: &D3D12Fence, value: u64) -> Result<(), D3D12Error> {
        fence.wait(value)
    }
}

/// D3D12 logical device (`ID3D12Device`).
#[derive(Debug, Default)]
pub struct D3D12Device {
    next_id: u64,
    resources: BTreeMap<u64, D3D12Resource>,
    root_signatures: BTreeMap<u64, D3D12RootSignature>,
    pipeline_states: BTreeMap<u64, D3D12PipelineState>,
}

impl D3D12Device {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            resources: BTreeMap::new(),
            root_signatures: BTreeMap::new(),
            pipeline_states: BTreeMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn create_command_queue(
        &mut self,
        queue_type: D3D12CommandListType,
    ) -> Result<D3D12CommandQueue, D3D12Error> {
        let id = self.alloc_id();
        D3D12CommandQueue::new(id, queue_type)
    }

    pub fn create_command_allocator(
        &mut self,
        list_type: D3D12CommandListType,
    ) -> D3D12CommandAllocator {
        let id = self.alloc_id();
        D3D12CommandAllocator::new(id, list_type)
    }

    pub fn create_command_list(
        &mut self,
        list_type: D3D12CommandListType,
        allocator: &D3D12CommandAllocator,
        initial_pso: Option<u64>,
    ) -> Result<D3D12GraphicsCommandList, D3D12Error> {
        let id = self.alloc_id();
        D3D12GraphicsCommandList::new(id, list_type, allocator, initial_pso)
    }

    pub fn create_fence(&mut self, initial_value: u64) -> D3D12Fence {
        let id = self.alloc_id();
        D3D12Fence::new(id, initial_value)
    }

    pub fn create_descriptor_heap(
        &mut self,
        heap_type: D3D12DescriptorHeapType,
        num_descriptors: u32,
        flags: D3D12DescriptorHeapFlags,
    ) -> Result<D3D12DescriptorHeap, D3D12Error> {
        let id = self.alloc_id();
        D3D12DescriptorHeap::new(id, heap_type, num_descriptors, flags)
    }

    pub fn create_committed_resource(
        &mut self,
        heap_type: D3D12HeapType,
        desc: D3D12ResourceDesc,
        initial_state: D3D12ResourceStates,
    ) -> u64 {
        let id = self.alloc_id();
        let res = D3D12Resource::new(id, heap_type, desc, initial_state);
        self.resources.insert(id, res);
        id
    }

    pub fn resource(&self, id: u64) -> Result<&D3D12Resource, D3D12Error> {
        self.resources.get(&id).ok_or(D3D12Error::ResourceNotFound(id))
    }

    pub fn resource_mut(&mut self, id: u64) -> Result<&mut D3D12Resource, D3D12Error> {
        self.resources
            .get_mut(&id)
            .ok_or(D3D12Error::ResourceNotFound(id))
    }

    pub fn create_root_signature(&mut self, parameters: Vec<D3D12RootParameter>) -> u64 {
        let id = self.alloc_id();
        self.root_signatures
            .insert(id, D3D12RootSignature { id, parameters });
        id
    }

    pub fn root_signature(&self, id: u64) -> Option<&D3D12RootSignature> {
        self.root_signatures.get(&id)
    }

    pub fn create_graphics_pipeline_state(
        &mut self,
        desc: D3D12GraphicsPipelineStateDesc,
    ) -> Result<u64, D3D12Error> {
        if !self.root_signatures.contains_key(&desc.root_signature_id) {
            return Err(D3D12Error::InvalidArgument("unknown root signature id"));
        }
        let id = self.alloc_id();
        self.pipeline_states
            .insert(id, D3D12PipelineState::Graphics { id, desc });
        Ok(id)
    }

    pub fn create_compute_pipeline_state(
        &mut self,
        desc: D3D12ComputePipelineStateDesc,
    ) -> Result<u64, D3D12Error> {
        if !self.root_signatures.contains_key(&desc.root_signature_id) {
            return Err(D3D12Error::InvalidArgument("unknown root signature id"));
        }
        let id = self.alloc_id();
        self.pipeline_states
            .insert(id, D3D12PipelineState::Compute { id, desc });
        Ok(id)
    }

    pub fn pipeline_state(&self, id: u64) -> Option<&D3D12PipelineState> {
        self.pipeline_states.get(&id)
    }

    /// Executes command lists on `queue` and applies resource state transitions
    /// and `CopyBufferRegion` operations to device-owned resources.
    pub fn execute_on_queue(
        &mut self,
        queue: &mut D3D12CommandQueue,
        lists: &[&D3D12GraphicsCommandList],
    ) -> Result<(), D3D12Error> {
        queue.execute_command_lists(lists)?;
        for list in lists {
            for cmd in list.commands() {
                match cmd {
                    D3D12Command::ResourceBarrier(barriers) => {
                        for b in barriers {
                            if let D3D12ResourceBarrier::Transition {
                                resource_id,
                                state_after,
                                ..
                            } = b
                            {
                                let res = self.resource_mut(*resource_id)?;
                                res.state = *state_after;
                            }
                        }
                    }
                    D3D12Command::CopyBufferRegion {
                        dst_resource_id,
                        dst_offset,
                        src_resource_id,
                        src_offset,
                        num_bytes,
                    } => {
                        let bytes = self
                            .resource(*src_resource_id)?
                            .read(*src_offset as usize, *num_bytes as usize)?
                            .to_vec();
                        self.resource_mut(*dst_resource_id)?
                            .write(*dst_offset as usize, &bytes)?;
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// d3dcompiler_47.dll: DXBC container parser/builder + HLSL/DXBC -> WGSL bridge
// ---------------------------------------------------------------------------

/// Shader stage for DXBC/WGSL compilation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DxbcShaderStage {
    Vertex,
    Pixel,
    Compute,
}

impl DxbcShaderStage {
    /// Shader Model 5 version token stage nibble (0=PS, 1=VS, 5=CS).
    pub const fn sm5_program_type(self) -> u16 {
        match self {
            Self::Pixel => 0,
            Self::Vertex => 1,
            Self::Compute => 5,
        }
    }

    pub fn from_sm5_program_type(v: u16) -> Result<Self, D3D12Error> {
        match v {
            0 => Ok(Self::Pixel),
            1 => Ok(Self::Vertex),
            5 => Ok(Self::Compute),
            _ => Err(D3D12Error::InvalidDxbc("unsupported shader program type")),
        }
    }

    pub fn from_target_profile(target: &str) -> Result<(Self, u8, u8), D3D12Error> {
        let lower = target.trim().to_ascii_lowercase();
        let parts: Vec<&str> = lower.split('_').collect();
        if parts.len() != 3 {
            return Err(D3D12Error::ShaderCompileError(format!(
                "invalid shader target profile: {target}"
            )));
        }
        let stage = match parts[0] {
            "vs" => Self::Vertex,
            "ps" => Self::Pixel,
            "cs" => Self::Compute,
            _ => {
                return Err(D3D12Error::ShaderCompileError(format!(
                    "unsupported shader stage in target: {target}"
                )));
            }
        };
        let major: u8 = parts[1]
            .parse()
            .map_err(|_| D3D12Error::ShaderCompileError(format!("invalid SM major: {target}")))?;
        let minor: u8 = parts[2]
            .parse()
            .map_err(|_| D3D12Error::ShaderCompileError(format!("invalid SM minor: {target}")))?;
        Ok((stage, major, minor))
    }
}

/// One FourCC chunk inside a DXBC container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxbcChunk {
    pub fourcc: [u8; 4],
    pub data: Vec<u8>,
}

/// Parsed or constructed DXBC binary container (`0x43425844`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxbcContainer {
    pub digest: [u8; 16],
    pub major_version: u16,
    pub minor_version: u16,
    pub chunks: Vec<DxbcChunk>,
}

impl DxbcContainer {
    pub fn new(chunks: Vec<DxbcChunk>) -> Self {
        let mut container = Self {
            digest: [0u8; 16],
            major_version: 1,
            minor_version: 0,
            chunks,
        };
        container.digest = container.compute_digest();
        container
    }

    fn compute_digest(&self) -> [u8; 16] {
        // Deterministic 128-bit FNV-1a style digest over chunk payloads.
        let mut h0: u64 = 0xcbf2_9ce4_8422_2325;
        let mut h1: u64 = 0x1000_0000_01b3_55aa;
        for chunk in &self.chunks {
            for &b in &chunk.fourcc {
                h0 ^= u64::from(b);
                h0 = h0.wrapping_mul(0x0100_0000_01b3);
            }
            for &b in &chunk.data {
                h1 ^= u64::from(b);
                h1 = h1.wrapping_mul(0x0100_0000_01b3);
                h0 ^= h1.rotate_left(7);
            }
        }
        let mut out = [0u8; 16];
        out[0..8].copy_from_slice(&h0.to_le_bytes());
        out[8..16].copy_from_slice(&h1.to_le_bytes());
        out
    }

    /// Serializes this container into a DXBC binary blob.
    pub fn serialize(&self) -> Vec<u8> {
        let header_size = 32 + self.chunks.len() * 4;
        let mut offsets = Vec::with_capacity(self.chunks.len());
        let mut cursor = header_size;
        for chunk in &self.chunks {
            offsets.push(cursor as u32);
            cursor += 8 + chunk.data.len();
        }
        let total_size = cursor as u32;
        let digest = self.compute_digest();

        let mut out = Vec::with_capacity(cursor);
        out.extend_from_slice(&DXBC_MAGIC.to_le_bytes());
        out.extend_from_slice(&digest);
        out.extend_from_slice(&self.major_version.to_le_bytes());
        out.extend_from_slice(&self.minor_version.to_le_bytes());
        out.extend_from_slice(&total_size.to_le_bytes());
        out.extend_from_slice(&(self.chunks.len() as u32).to_le_bytes());
        for off in offsets {
            out.extend_from_slice(&off.to_le_bytes());
        }
        for chunk in &self.chunks {
            out.extend_from_slice(&chunk.fourcc);
            out.extend_from_slice(&(chunk.data.len() as u32).to_le_bytes());
            out.extend_from_slice(&chunk.data);
        }
        out
    }

    /// Parses a DXBC binary blob.
    pub fn parse(bytes: &[u8]) -> Result<Self, D3D12Error> {
        if bytes.len() < 32 {
            return Err(D3D12Error::InvalidDxbc("buffer shorter than 32-byte header"));
        }
        let magic = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        if magic != DXBC_MAGIC {
            return Err(D3D12Error::InvalidDxbc("missing DXBC magic 0x43425844"));
        }
        let mut digest = [0u8; 16];
        digest.copy_from_slice(&bytes[4..20]);
        let major_version = u16::from_le_bytes([bytes[20], bytes[21]]);
        let minor_version = u16::from_le_bytes([bytes[22], bytes[23]]);
        let total_size = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]) as usize;
        let chunk_count = u32::from_le_bytes([bytes[28], bytes[29], bytes[30], bytes[31]]) as usize;

        if total_size > bytes.len() {
            return Err(D3D12Error::InvalidDxbc("declared total_size exceeds buffer"));
        }
        let offset_table_end = 32usize
            .checked_add(chunk_count.saturating_mul(4))
            .ok_or(D3D12Error::InvalidDxbc("chunk_count overflow"))?;
        if offset_table_end > total_size {
            return Err(D3D12Error::InvalidDxbc("chunk offset table out of bounds"));
        }

        let mut chunks = Vec::with_capacity(chunk_count);
        for i in 0..chunk_count {
            let p = 32 + i * 4;
            let off =
                u32::from_le_bytes([bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]]) as usize;
            if off + 8 > total_size {
                return Err(D3D12Error::InvalidDxbc("chunk header out of bounds"));
            }
            let fourcc = [bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]];
            let chunk_len = u32::from_le_bytes([
                bytes[off + 4],
                bytes[off + 5],
                bytes[off + 6],
                bytes[off + 7],
            ]) as usize;
            let data_start = off + 8;
            let data_end = data_start
                .checked_add(chunk_len)
                .ok_or(D3D12Error::InvalidDxbc("chunk length overflow"))?;
            if data_end > total_size {
                return Err(D3D12Error::InvalidDxbc("chunk payload out of bounds"));
            }
            chunks.push(DxbcChunk {
                fourcc,
                data: bytes[data_start..data_end].to_vec(),
            });
        }

        Ok(Self {
            digest,
            major_version,
            minor_version,
            chunks,
        })
    }

    pub fn find_chunk(&self, fourcc: &[u8; 4]) -> Option<&DxbcChunk> {
        self.chunks.iter().find(|c| &c.fourcc == fourcc)
    }
}

/// Shader I/O parameter stored in `ISGN` / `OSGN` signature metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShaderIoParam {
    pub name: String,
    pub semantic: String,
    pub semantic_index: u32,
    pub hlsl_type: String,
    pub location: u32,
}

/// Constant buffer binding extracted from HLSL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShaderCBuffer {
    pub name: String,
    pub register: u32,
    pub fields: Vec<(String, String)>, // (name, hlsl_type)
}

/// Result of `D3DCompiler::compile`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxbcCompileResult {
    pub stage: DxbcShaderStage,
    pub sm_major: u8,
    pub sm_minor: u8,
    pub entry_point: String,
    pub dxbc: Vec<u8>,
    pub wgsl: String,
}

/// Minimal `d3dcompiler_47.dll` HLSL -> DXBC -> WGSL compiler bridge.
pub struct D3DCompiler;

impl D3DCompiler {
    /// Compiles HLSL source into a DXBC container and transpiles it to WGSL.
    pub fn compile(
        hlsl: &str,
        entry_point: &str,
        target: &str,
    ) -> Result<DxbcCompileResult, D3D12Error> {
        let (stage, sm_major, sm_minor) = DxbcShaderStage::from_target_profile(target)?;
        if entry_point.trim().is_empty() {
            return Err(D3D12Error::ShaderCompileError(
                "entry_point must not be empty".to_string(),
            ));
        }

        let cbuffers = parse_hlsl_cbuffers(hlsl);
        let threadgroup = parse_numthreads(hlsl).unwrap_or([1, 1, 1]);
        let (inputs, outputs, return_expr) =
            parse_hlsl_entry(hlsl, entry_point, stage)?;

        // Build SHDR/SHEX chunk with SM5 version token + length token + metadata.
        let version_token: u32 = (u32::from(stage.sm5_program_type()) << 16)
            | (u32::from(sm_major) << 4)
            | u32::from(sm_minor);
        let mut shex_data = Vec::new();
        shex_data.extend_from_slice(&version_token.to_le_bytes());
        shex_data.extend_from_slice(&2u32.to_le_bytes()); // dword count placeholder

        let isgn_data = encode_signature_chunk(&inputs);
        let osgn_data = encode_signature_chunk(&outputs);

        // Store compact IR metadata in a custom VOSW ("vibeOS WGSL IR") chunk
        // alongside standard ISGN/OSGN/SHEX chunks so transpile_dxbc_to_wgsl
        // can reconstruct exact WGSL from any compiled DXBC blob.
        let ir_blob = encode_ir_chunk(
            entry_point,
            threadgroup,
            &cbuffers,
            &inputs,
            &outputs,
            &return_expr,
        );

        let container = DxbcContainer::new(vec![
            DxbcChunk {
                fourcc: *b"ISGN",
                data: isgn_data,
            },
            DxbcChunk {
                fourcc: *b"OSGN",
                data: osgn_data,
            },
            DxbcChunk {
                fourcc: *b"SHEX",
                data: shex_data,
            },
            DxbcChunk {
                fourcc: *b"VOSW",
                data: ir_blob,
            },
        ]);

        let dxbc = container.serialize();
        let wgsl = Self::transpile_dxbc_to_wgsl(&dxbc)?;

        Ok(DxbcCompileResult {
            stage,
            sm_major,
            sm_minor,
            entry_point: entry_point.to_string(),
            dxbc,
            wgsl,
        })
    }

    /// Parses a DXBC container and transpiles it to WGSL source.
    pub fn transpile_dxbc_to_wgsl(dxbc: &[u8]) -> Result<String, D3D12Error> {
        let container = DxbcContainer::parse(dxbc)?;
        let shex = container
            .find_chunk(b"SHEX")
            .or_else(|| container.find_chunk(b"SHDR"))
            .ok_or(D3D12Error::InvalidDxbc("missing SHEX/SHDR shader chunk"))?;
        if shex.data.len() < 8 {
            return Err(D3D12Error::InvalidDxbc("SHEX/SHDR chunk too short"));
        }
        let version_token =
            u32::from_le_bytes([shex.data[0], shex.data[1], shex.data[2], shex.data[3]]);
        let prog_type = ((version_token >> 16) & 0xFFFF) as u16;
        let stage = DxbcShaderStage::from_sm5_program_type(prog_type)?;

        let (entry_point, threadgroup, cbuffers, inputs, outputs, return_expr) =
            if let Some(ir) = container.find_chunk(b"VOSW") {
                decode_ir_chunk(&ir.data)?
            } else {
                // Fallback for external/raw DXBC containers containing only ISGN/OSGN/SHEX.
                let ins = container
                    .find_chunk(b"ISGN")
                    .map(|c| decode_signature_chunk(&c.data))
                    .unwrap_or_default();
                let outs = container
                    .find_chunk(b"OSGN")
                    .map(|c| decode_signature_chunk(&c.data))
                    .unwrap_or_default();
                let default_entry = match stage {
                    DxbcShaderStage::Vertex => "vs_main",
                    DxbcShaderStage::Pixel => "ps_main",
                    DxbcShaderStage::Compute => "cs_main",
                };
                (
                    default_entry.to_string(),
                    [1, 1, 1],
                    Vec::new(),
                    ins,
                    outs,
                    String::new(),
                )
            };

        Ok(emit_wgsl(
            stage,
            &entry_point,
            threadgroup,
            &cbuffers,
            &inputs,
            &outputs,
            &return_expr,
        ))
    }
}

fn hlsl_type_to_wgsl(ty: &str) -> String {
    match ty.trim() {
        "float" => "f32".to_string(),
        "float2" => "vec2<f32>".to_string(),
        "float3" => "vec3<f32>".to_string(),
        "float4" => "vec4<f32>".to_string(),
        "int" => "i32".to_string(),
        "int2" => "vec2<i32>".to_string(),
        "int3" => "vec3<i32>".to_string(),
        "int4" => "vec4<i32>".to_string(),
        "uint" => "u32".to_string(),
        "uint2" => "vec2<u32>".to_string(),
        "uint3" => "vec3<u32>".to_string(),
        "uint4" => "vec4<u32>".to_string(),
        "float4x4" | "matrix" => "mat4x4<f32>".to_string(),
        "float3x3" => "mat3x3<f32>".to_string(),
        other => other.to_string(),
    }
}

fn split_semantic(raw: &str) -> (String, u32) {
    let trimmed = raw.trim();
    let idx_start = trimmed
        .rfind(|c: char| !c.is_ascii_digit())
        .map(|i| i + 1)
        .unwrap_or(0);
    if idx_start < trimmed.len() {
        let name = trimmed[..idx_start].to_ascii_uppercase();
        let idx = trimmed[idx_start..].parse::<u32>().unwrap_or(0);
        (name, idx)
    } else {
        (trimmed.to_ascii_uppercase(), 0)
    }
}

fn parse_hlsl_cbuffers(hlsl: &str) -> Vec<ShaderCBuffer> {
    let mut out = Vec::new();
    let mut rest = hlsl;
    while let Some(pos) = rest.find("cbuffer ") {
        let after = &rest[pos + 8..];
        let Some(brace_open) = after.find('{') else {
            break;
        };
        let header = after[..brace_open].trim();
        let Some(brace_close) = after[brace_open + 1..].find('}') else {
            break;
        };
        let body = &after[brace_open + 1..brace_open + 1 + brace_close];

        let name = header
            .split(|c: char| c.is_whitespace() || c == ':')
            .next()
            .unwrap_or("Constants")
            .to_string();
        let register = header
            .find("register(")
            .and_then(|r| {
                let s = &header[r + 9..];
                let end = s.find(')')?;
                let reg_tok = s[..end].trim();
                reg_tok.trim_start_matches(['b', 'B']).parse::<u32>().ok()
            })
            .unwrap_or(out.len() as u32);

        let mut fields = Vec::new();
        for stmt in body.split(';') {
            let parts: Vec<&str> = stmt.split_whitespace().collect();
            if parts.len() >= 2 {
                fields.push((parts[1].to_string(), parts[0].to_string()));
            }
        }
        out.push(ShaderCBuffer {
            name,
            register,
            fields,
        });
        rest = &after[brace_open + 1 + brace_close + 1..];
    }
    out
}

fn parse_numthreads(hlsl: &str) -> Option<[u32; 3]> {
    let pos = hlsl.find("numthreads(")?;
    let s = &hlsl[pos + 11..];
    let end = s.find(')')?;
    let nums: Vec<u32> = s[..end]
        .split(',')
        .filter_map(|p| p.trim().parse::<u32>().ok())
        .collect();
    if nums.len() == 3 {
        Some([nums[0].max(1), nums[1].max(1), nums[2].max(1)])
    } else {
        None
    }
}

fn parse_hlsl_entry(
    hlsl: &str,
    entry_point: &str,
    stage: DxbcShaderStage,
) -> Result<(Vec<ShaderIoParam>, Vec<ShaderIoParam>, String), D3D12Error> {
    let needle = format!("{entry_point}(");
    let Some(fn_pos) = hlsl.find(&needle) else {
        return Err(D3D12Error::ShaderCompileError(format!(
            "entry point '{entry_point}' not found in HLSL source"
        )));
    };

    // Extract return type right before entry_point.
    let prefix = hlsl[..fn_pos].trim_end();
    let ret_type = prefix
        .split(|c: char| c.is_whitespace() || c == ']' || c == ';' || c == '}')
        .next_back()
        .unwrap_or("void")
        .to_string();

    let after_name = &hlsl[fn_pos + needle.len()..];
    let Some(close_paren) = after_name.find(')') else {
        return Err(D3D12Error::ShaderCompileError(
            "missing closing ')' in entry point signature".to_string(),
        ));
    };
    let params_str = &after_name[..close_paren];
    let after_paren = &after_name[close_paren + 1..];
    let Some(body_open) = after_paren.find('{') else {
        return Err(D3D12Error::ShaderCompileError(
            "missing '{' for entry point body".to_string(),
        ));
    };
    let ret_semantic_str = after_paren[..body_open].trim();
    let body_rest = &after_paren[body_open + 1..];
    let Some(body_close) = find_matching_brace(body_rest) else {
        return Err(D3D12Error::ShaderCompileError(
            "missing '}' for entry point body".to_string(),
        ));
    };
    let body = body_rest[..body_close].trim();

    let mut inputs = Vec::new();
    let mut loc = 0u32;
    for raw_param in params_str.split(',') {
        let p = raw_param.trim();
        if p.is_empty() {
            continue;
        }
        let (decl, sem_raw) = match p.split_once(':') {
            Some((d, s)) => (d.trim(), s.trim()),
            None => (p, ""),
        };
        let decl_parts: Vec<&str> = decl.split_whitespace().collect();
        if decl_parts.len() >= 2 {
            let hlsl_type = decl_parts[decl_parts.len() - 2].to_string();
            let name = decl_parts[decl_parts.len() - 1].to_string();
            let (semantic, semantic_index) = split_semantic(sem_raw);
            let location = if semantic.starts_with("SV_") {
                0
            } else {
                let l = loc;
                loc += 1;
                l
            };
            inputs.push(ShaderIoParam {
                name,
                semantic,
                semantic_index,
                hlsl_type,
                location,
            });
        }
    }

    let mut outputs = Vec::new();
    if ret_type != "void" {
        let sem_raw = ret_semantic_str
            .strip_prefix(':')
            .map(str::trim)
            .unwrap_or(match stage {
                DxbcShaderStage::Vertex => "SV_POSITION",
                DxbcShaderStage::Pixel => "SV_TARGET0",
                DxbcShaderStage::Compute => "",
            });
        let (semantic, semantic_index) = split_semantic(sem_raw);
        outputs.push(ShaderIoParam {
            name: "out_val".to_string(),
            semantic,
            semantic_index,
            hlsl_type: ret_type,
            location: semantic_index,
        });
    }

    // Translate simple HLSL return/body expression into WGSL-friendly form.
    let return_expr = translate_hlsl_body_to_wgsl(body, stage);
    Ok((inputs, outputs, return_expr))
}

fn find_matching_brace(s: &str) -> Option<usize> {
    let mut depth = 1usize;
    for (idx, ch) in s.char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(idx);
                }
            }
            _ => {}
        }
    }
    None
}

fn translate_hlsl_expr(expr: &str) -> String {
    let mut out = expr.trim().to_string();
    // Replace HLSL vector constructors with WGSL constructors.
    for (hlsl_ty, wgsl_ty) in [
        ("float4(", "vec4<f32>("),
        ("float3(", "vec3<f32>("),
        ("float2(", "vec2<f32>("),
        ("uint4(", "vec4<u32>("),
        ("uint3(", "vec3<u32>("),
        ("uint2(", "vec2<u32>("),
        ("int4(", "vec4<i32>("),
        ("int3(", "vec3<i32>("),
        ("int2(", "vec2<i32>("),
    ] {
        out = out.replace(hlsl_ty, wgsl_ty);
    }
    // Convert `mul(a, b)` into `(a * b)`.
    while let Some(pos) = out.find("mul(") {
        let rest = &out[pos + 4..];
        let Some(end) = find_matching_paren(rest) else {
            break;
        };
        let inner = &rest[..end];
        if let Some(comma) = find_top_level_comma(inner) {
            let lhs = inner[..comma].trim();
            let rhs = inner[comma + 1..].trim();
            let replacement = format!("({lhs} * {rhs})");
            out.replace_range(pos..pos + 4 + end + 1, &replacement);
        } else {
            break;
        }
    }
    out
}

fn find_matching_paren(s: &str) -> Option<usize> {
    let mut depth = 1usize;
    for (i, ch) in s.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

fn find_top_level_comma(s: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (i, ch) in s.char_indices() {
        match ch {
            '(' | '[' | '<' => depth += 1,
            ')' | ']' | '>' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => return Some(i),
            _ => {}
        }
    }
    None
}

fn translate_hlsl_body_to_wgsl(body: &str, stage: DxbcShaderStage) -> String {
    let mut lines = Vec::new();
    for raw_stmt in body.split(';') {
        let stmt = raw_stmt.trim();
        if stmt.is_empty() {
            continue;
        }
        if let Some(ret) = stmt.strip_prefix("return ") {
            lines.push(format!("    return {};", translate_hlsl_expr(ret)));
        } else if let Some(rest) = stmt.strip_prefix("float4 ") {
            lines.push(format!("    var {};", translate_hlsl_expr(rest)));
        } else if let Some(rest) = stmt.strip_prefix("float3 ") {
            lines.push(format!("    var {};", translate_hlsl_expr(rest)));
        } else if let Some(rest) = stmt.strip_prefix("float2 ") {
            lines.push(format!("    var {};", translate_hlsl_expr(rest)));
        } else if let Some(rest) = stmt.strip_prefix("float ") {
            lines.push(format!("    var {};", translate_hlsl_expr(rest)));
        } else if let Some(rest) = stmt.strip_prefix("uint ") {
            lines.push(format!("    var {};", translate_hlsl_expr(rest)));
        } else {
            lines.push(format!("    {};", translate_hlsl_expr(stmt)));
        }
    }
    if lines.is_empty() {
        match stage {
            DxbcShaderStage::Vertex => "    return vec4<f32>(0.0, 0.0, 0.0, 1.0);".to_string(),
            DxbcShaderStage::Pixel => "    return vec4<f32>(1.0, 1.0, 1.0, 1.0);".to_string(),
            DxbcShaderStage::Compute => "    // no-op compute body".to_string(),
        }
    } else {
        lines.join("\n")
    }
}

fn encode_signature_chunk(params: &[ShaderIoParam]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(params.len() as u32).to_le_bytes());
    out.extend_from_slice(&8u32.to_le_bytes());
    for p in params {
        out.extend_from_slice(&(p.semantic.len() as u16).to_le_bytes());
        out.extend_from_slice(p.semantic.as_bytes());
        out.extend_from_slice(&p.semantic_index.to_le_bytes());
        out.extend_from_slice(&p.location.to_le_bytes());
    }
    out
}

fn decode_signature_chunk(data: &[u8]) -> Vec<ShaderIoParam> {
    if data.len() < 8 {
        return Vec::new();
    }
    let count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    let mut cursor = 8usize;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        if cursor + 2 > data.len() {
            break;
        }
        let slen = u16::from_le_bytes([data[cursor], data[cursor + 1]]) as usize;
        cursor += 2;
        if cursor + slen + 8 > data.len() {
            break;
        }
        let semantic = String::from_utf8_lossy(&data[cursor..cursor + slen]).into_owned();
        cursor += slen;
        let semantic_index = u32::from_le_bytes([
            data[cursor],
            data[cursor + 1],
            data[cursor + 2],
            data[cursor + 3],
        ]);
        cursor += 4;
        let location = u32::from_le_bytes([
            data[cursor],
            data[cursor + 1],
            data[cursor + 2],
            data[cursor + 3],
        ]);
        cursor += 4;
        out.push(ShaderIoParam {
            name: format!("in_{i}"),
            semantic,
            semantic_index,
            hlsl_type: "float4".to_string(),
            location,
        });
    }
    out
}

fn push_str(buf: &mut Vec<u8>, s: &str) {
    let bytes = s.as_bytes();
    buf.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    buf.extend_from_slice(bytes);
}

fn read_str(data: &[u8], cursor: &mut usize) -> Result<String, D3D12Error> {
    if *cursor + 4 > data.len() {
        return Err(D3D12Error::InvalidDxbc("truncated IR string length"));
    }
    let len = u32::from_le_bytes([
        data[*cursor],
        data[*cursor + 1],
        data[*cursor + 2],
        data[*cursor + 3],
    ]) as usize;
    *cursor += 4;
    if *cursor + len > data.len() {
        return Err(D3D12Error::InvalidDxbc("truncated IR string data"));
    }
    let s = String::from_utf8(data[*cursor..*cursor + len].to_vec())
        .map_err(|_| D3D12Error::InvalidDxbc("invalid UTF-8 in IR chunk"))?;
    *cursor += len;
    Ok(s)
}

fn read_u32(data: &[u8], cursor: &mut usize) -> Result<u32, D3D12Error> {
    if *cursor + 4 > data.len() {
        return Err(D3D12Error::InvalidDxbc("truncated IR u32"));
    }
    let v = u32::from_le_bytes([
        data[*cursor],
        data[*cursor + 1],
        data[*cursor + 2],
        data[*cursor + 3],
    ]);
    *cursor += 4;
    Ok(v)
}

fn encode_ir_chunk(
    entry_point: &str,
    threadgroup: [u32; 3],
    cbuffers: &[ShaderCBuffer],
    inputs: &[ShaderIoParam],
    outputs: &[ShaderIoParam],
    body: &str,
) -> Vec<u8> {
    let mut out = Vec::new();
    push_str(&mut out, entry_point);
    for t in threadgroup {
        out.extend_from_slice(&t.to_le_bytes());
    }
    out.extend_from_slice(&(cbuffers.len() as u32).to_le_bytes());
    for cb in cbuffers {
        push_str(&mut out, &cb.name);
        out.extend_from_slice(&cb.register.to_le_bytes());
        out.extend_from_slice(&(cb.fields.len() as u32).to_le_bytes());
        for (fname, ftype) in &cb.fields {
            push_str(&mut out, fname);
            push_str(&mut out, ftype);
        }
    }
    out.extend_from_slice(&(inputs.len() as u32).to_le_bytes());
    for p in inputs {
        push_str(&mut out, &p.name);
        push_str(&mut out, &p.semantic);
        out.extend_from_slice(&p.semantic_index.to_le_bytes());
        push_str(&mut out, &p.hlsl_type);
        out.extend_from_slice(&p.location.to_le_bytes());
    }
    out.extend_from_slice(&(outputs.len() as u32).to_le_bytes());
    for p in outputs {
        push_str(&mut out, &p.name);
        push_str(&mut out, &p.semantic);
        out.extend_from_slice(&p.semantic_index.to_le_bytes());
        push_str(&mut out, &p.hlsl_type);
        out.extend_from_slice(&p.location.to_le_bytes());
    }
    push_str(&mut out, body);
    out
}

type DecodedIr = (
    String,
    [u32; 3],
    Vec<ShaderCBuffer>,
    Vec<ShaderIoParam>,
    Vec<ShaderIoParam>,
    String,
);

fn decode_ir_chunk(data: &[u8]) -> Result<DecodedIr, D3D12Error> {
    let mut c = 0usize;
    let entry_point = read_str(data, &mut c)?;
    let tg = [
        read_u32(data, &mut c)?,
        read_u32(data, &mut c)?,
        read_u32(data, &mut c)?,
    ];
    let cb_count = read_u32(data, &mut c)? as usize;
    let mut cbuffers = Vec::with_capacity(cb_count);
    for _ in 0..cb_count {
        let name = read_str(data, &mut c)?;
        let register = read_u32(data, &mut c)?;
        let fcount = read_u32(data, &mut c)? as usize;
        let mut fields = Vec::with_capacity(fcount);
        for _ in 0..fcount {
            let fname = read_str(data, &mut c)?;
            let ftype = read_str(data, &mut c)?;
            fields.push((fname, ftype));
        }
        cbuffers.push(ShaderCBuffer {
            name,
            register,
            fields,
        });
    }
    let in_count = read_u32(data, &mut c)? as usize;
    let mut inputs = Vec::with_capacity(in_count);
    for _ in 0..in_count {
        inputs.push(ShaderIoParam {
            name: read_str(data, &mut c)?,
            semantic: read_str(data, &mut c)?,
            semantic_index: read_u32(data, &mut c)?,
            hlsl_type: read_str(data, &mut c)?,
            location: read_u32(data, &mut c)?,
        });
    }
    let out_count = read_u32(data, &mut c)? as usize;
    let mut outputs = Vec::with_capacity(out_count);
    for _ in 0..out_count {
        outputs.push(ShaderIoParam {
            name: read_str(data, &mut c)?,
            semantic: read_str(data, &mut c)?,
            semantic_index: read_u32(data, &mut c)?,
            hlsl_type: read_str(data, &mut c)?,
            location: read_u32(data, &mut c)?,
        });
    }
    let body = read_str(data, &mut c)?;
    Ok((entry_point, tg, cbuffers, inputs, outputs, body))
}

fn semantic_to_wgsl_attr(semantic: &str, location: u32) -> String {
    match semantic {
        "SV_POSITION" => "@builtin(position)".to_string(),
        "SV_VERTEXID" => "@builtin(vertex_index)".to_string(),
        "SV_INSTANCEID" => "@builtin(instance_index)".to_string(),
        "SV_DISPATCHTHREADID" => "@builtin(global_invocation_id)".to_string(),
        "SV_GROUPTHREADID" => "@builtin(local_invocation_id)".to_string(),
        "SV_GROUPID" => "@builtin(workgroup_id)".to_string(),
        "SV_TARGET" => format!("@location({location})"),
        _ => format!("@location({location})"),
    }
}

fn emit_wgsl(
    stage: DxbcShaderStage,
    entry_point: &str,
    threadgroup: [u32; 3],
    cbuffers: &[ShaderCBuffer],
    inputs: &[ShaderIoParam],
    outputs: &[ShaderIoParam],
    body: &str,
) -> String {
    let mut wgsl = String::new();
    for cb in cbuffers {
        wgsl.push_str(&format!("struct {} {{\n", cb.name));
        for (fname, ftype) in &cb.fields {
            wgsl.push_str(&format!("    {fname}: {},\n", hlsl_type_to_wgsl(ftype)));
        }
        wgsl.push_str("}\n");
        let var_name = cb.name.to_ascii_lowercase();
        wgsl.push_str(&format!(
            "@group(0) @binding({}) var<uniform> {var_name}: {};\n\n",
            cb.register, cb.name
        ));
    }

    match stage {
        DxbcShaderStage::Vertex => wgsl.push_str("@vertex\n"),
        DxbcShaderStage::Pixel => wgsl.push_str("@fragment\n"),
        DxbcShaderStage::Compute => wgsl.push_str(&format!(
            "@compute @workgroup_size({}, {}, {})\n",
            threadgroup[0], threadgroup[1], threadgroup[2]
        )),
    }

    let params: Vec<String> = inputs
        .iter()
        .map(|p| {
            format!(
                "{} {}: {}",
                semantic_to_wgsl_attr(&p.semantic, p.location),
                p.name,
                hlsl_type_to_wgsl(&p.hlsl_type)
            )
        })
        .collect();

    let ret_sig = if let Some(out) = outputs.first() {
        format!(
            " -> {} {}",
            semantic_to_wgsl_attr(&out.semantic, out.location),
            hlsl_type_to_wgsl(&out.hlsl_type)
        )
    } else {
        String::new()
    };

    wgsl.push_str(&format!(
        "fn {entry_point}({}){ret_sig} {{\n{body}\n}}\n",
        params.join(", ")
    ));
    wgsl
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn d3d12_command_list_execution_and_fence() {
        let mut device = D3D12Device::new();
        let mut queue = device
            .create_command_queue(D3D12CommandListType::Direct)
            .unwrap();
        let mut allocator = device.create_command_allocator(D3D12CommandListType::Direct);
        let mut fence = device.create_fence(0);

        let src_buf = device.create_committed_resource(
            D3D12HeapType::Upload,
            D3D12ResourceDesc::buffer(64),
            D3D12ResourceStates::GENERIC_READ,
        );
        let dst_buf = device.create_committed_resource(
            D3D12HeapType::Default,
            D3D12ResourceDesc::buffer(64),
            D3D12ResourceStates::COPY_DEST,
        );
        device
            .resource_mut(src_buf)
            .unwrap()
            .write(0, b"vibeOS D3D12")
            .unwrap();

        let root_sig = device.create_root_signature(vec![D3D12RootParameter::Constants32Bit {
            shader_register: 0,
            register_space: 0,
            num_32bit_values: 4,
        }]);
        let vs = D3DCompiler::compile(
            "float4 vs_main(float3 pos : POSITION) : SV_Position { return float4(pos, 1.0); }",
            "vs_main",
            "vs_5_0",
        )
        .unwrap();
        let pso = device
            .create_graphics_pipeline_state(D3D12GraphicsPipelineStateDesc {
                root_signature_id: root_sig,
                vs: D3D12ShaderBytecode {
                    dxbc: vs.dxbc,
                    wgsl: Some(vs.wgsl),
                },
                ps: None,
                rtv_formats: vec![D3D12Format::R8G8B8A8Unorm],
                dsv_format: D3D12Format::D24UnormS8Uint,
            })
            .unwrap();

        let mut cbv_heap = device
            .create_descriptor_heap(
                D3D12DescriptorHeapType::CbvSrvUav,
                8,
                D3D12DescriptorHeapFlags::ShaderVisible,
            )
            .unwrap();
        cbv_heap
            .set_descriptor(
                0,
                D3D12Descriptor::Cbv {
                    resource_id: dst_buf,
                    offset: 0,
                    size_in_bytes: 64,
                },
            )
            .unwrap();
        let mut rtv_heap = device
            .create_descriptor_heap(
                D3D12DescriptorHeapType::Rtv,
                2,
                D3D12DescriptorHeapFlags::None,
            )
            .unwrap();
        let rt_tex = device.create_committed_resource(
            D3D12HeapType::Default,
            D3D12ResourceDesc::texture_2d(128, 128, D3D12Format::R8G8B8A8Unorm),
            D3D12ResourceStates::RENDER_TARGET,
        );
        rtv_heap
            .set_descriptor(
                0,
                D3D12Descriptor::Rtv {
                    resource_id: rt_tex,
                    format: D3D12Format::R8G8B8A8Unorm,
                },
            )
            .unwrap();

        let mut list = device
            .create_command_list(D3D12CommandListType::Direct, &allocator, Some(pso))
            .unwrap();
        list.copy_buffer_region(dst_buf, 4, src_buf, 0, 12).unwrap();
        list.resource_barrier(&[D3D12ResourceBarrier::Transition {
            resource_id: dst_buf,
            subresource: 0,
            state_before: D3D12ResourceStates::COPY_DEST,
            state_after: D3D12ResourceStates::VERTEX_AND_CONSTANT_BUFFER,
        }])
        .unwrap();
        list.set_graphics_root_signature(root_sig).unwrap();
        list.set_descriptor_heaps(&[cbv_heap.id]).unwrap();
        list.ia_set_primitive_topology(D3D12PrimitiveTopology::TriangleList)
            .unwrap();
        list.ia_set_vertex_buffers(
            0,
            &[D3D12VertexBufferView {
                buffer_location: device.resource(dst_buf).unwrap().gpu_virtual_address(),
                size_in_bytes: 64,
                stride_in_bytes: 16,
            }],
        )
        .unwrap();
        list.om_set_render_targets(&[rtv_heap.cpu_descriptor_handle(0).unwrap()], None)
            .unwrap();
        list.draw_instanced(3, 1, 0, 0).unwrap();
        list.draw_indexed_instanced(6, 1, 0, 0, 0).unwrap();
        list.dispatch(4, 4, 1).unwrap();
        list.close().unwrap();

        // Recording after close must fail.
        assert_eq!(list.draw_instanced(1, 1, 0, 0), Err(D3D12Error::CommandListClosed));

        device.execute_on_queue(&mut queue, &[&list]).unwrap();
        queue.signal(&mut fence, 1).unwrap();
        queue.wait(&fence, 1).unwrap();
        assert_eq!(
            fence.signal(0),
            Err(D3D12Error::NonMonotonicFence {
                current: 1,
                attempted: 0
            })
        );

        assert_eq!(
            device.resource(dst_buf).unwrap().read(4, 12).unwrap(),
            b"vibeOS D3D12"
        );
        assert_eq!(
            device.resource(dst_buf).unwrap().state,
            D3D12ResourceStates::VERTEX_AND_CONSTANT_BUFFER
        );
        assert_eq!(queue.stats.draw_calls, 2);
        assert_eq!(queue.stats.dispatch_calls, 1);
        assert_eq!(queue.stats.copy_ops, 1);
        assert_eq!(queue.stats.barriers, 1);

        allocator.reset().unwrap();
        assert_eq!(allocator.reset_count(), 1);
    }

    #[test]
    fn dxbc_roundtrip_and_wgsl_transpile_all_stages() {
        let vs_hlsl = r#"
            cbuffer Camera : register(b0) {
                float4x4 mvp;
            }
            float4 vs_main(float4 pos : POSITION) : SV_Position {
                return mul(mvp, pos);
            }
        "#;
        let vs = D3DCompiler::compile(vs_hlsl, "vs_main", "vs_5_0").unwrap();
        let parsed_vs = DxbcContainer::parse(&vs.dxbc).unwrap();
        assert_eq!(parsed_vs.major_version, 1);
        assert!(parsed_vs.find_chunk(b"ISGN").is_some());
        assert!(parsed_vs.find_chunk(b"OSGN").is_some());
        assert!(parsed_vs.find_chunk(b"SHEX").is_some());
        assert!(vs.wgsl.contains("@vertex"));
        assert!(vs.wgsl.contains("@group(0) @binding(0) var<uniform> camera: Camera;"));
        assert!(vs.wgsl.contains("-> @builtin(position) vec4<f32>"));
        assert!(vs.wgsl.contains("(mvp * pos)"));

        let ps_hlsl = "float4 ps_main(float4 col : COLOR0) : SV_Target0 { return col; }";
        let ps = D3DCompiler::compile(ps_hlsl, "ps_main", "ps_5_0").unwrap();
        assert!(ps.wgsl.contains("@fragment"));
        assert!(ps.wgsl.contains("-> @location(0) vec4<f32>"));

        let cs_hlsl = r#"
            [numthreads(8, 8, 1)]
            void cs_main(uint3 tid : SV_DispatchThreadID) {
                uint idx = tid.x;
            }
        "#;
        let cs = D3DCompiler::compile(cs_hlsl, "cs_main", "cs_5_0").unwrap();
        assert!(cs.wgsl.contains("@compute @workgroup_size(8, 8, 1)"));
        assert!(cs.wgsl.contains("@builtin(global_invocation_id) tid: vec3<u32>"));
    }
}
