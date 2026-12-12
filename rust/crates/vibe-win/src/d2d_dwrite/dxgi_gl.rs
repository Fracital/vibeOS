//! `dxgi.dll` DirectX Graphics Infrastructure and `opengl32.dll` (`WGL`) Runtime.
//!
//! Provides:
//! - DXGI adapter/output enumeration (`DxgiFactory` -> `DxgiAdapter` reporting
//!   `vibeOS Virtual GPU` with 256 MiB dedicated VRAM and deterministic LUID ->
//!   `DxgiOutput` mode list) and `DxgiSwapChain` with double/triple
//!   `FLIP_DISCARD` backbuffer ring, `present(sync_interval)`, and
//!   `resize_buffers`.
//! - `OpenGl32Context` implementing WGL pixel format / context management
//!   (`wgl_choose_pixel_format`, `wgl_set_pixel_format`, `wgl_create_context`,
//!   `wgl_make_current`, `wgl_delete_context`, `wgl_swap_buffers`,
//!   `wgl_get_proc_address`), a GL 1.1 to 4.6 state machine, matrix stacks,
//!   and a command recorder.

use std::collections::{BTreeMap, BTreeSet};

// ============================================================================
// DXGI (dxgi.dll)
// ============================================================================

/// 256 MiB dedicated VRAM reported by the vibeOS Virtual GPU adapter.
pub const VIBEOS_VIRTUAL_GPU_VRAM_BYTES: u64 = 256 * 1024 * 1024;

/// Pixel format (`DXGI_FORMAT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DxgiFormat {
    R8G8B8A8Unorm,
    B8G8R8A8Unorm,
    R16G16B16A16Float,
    R10G10B10A2Unorm,
    D24UnormS8Uint,
}

impl DxgiFormat {
    pub fn bytes_per_pixel(self) -> usize {
        match self {
            Self::R8G8B8A8Unorm
            | Self::B8G8R8A8Unorm
            | Self::R10G10B10A2Unorm
            | Self::D24UnormS8Uint => 4,
            Self::R16G16B16A16Float => 8,
        }
    }
}

/// Swap chain presentation model (`DXGI_SWAP_EFFECT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DxgiSwapEffect {
    Discard,
    Sequential,
    FlipSequential,
    FlipDiscard,
}

/// Locally Unique Identifier (`LUID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DxgiLuid {
    pub low_part: u32,
    pub high_part: i32,
}

/// Display mode description (`DXGI_MODE_DESC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DxgiModeDesc {
    pub width: u32,
    pub height: u32,
    pub refresh_rate_num: u32,
    pub refresh_rate_den: u32,
    pub format: DxgiFormat,
}

/// Adapter metadata (`DXGI_ADAPTER_DESC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxgiAdapterDesc {
    pub description: String,
    pub vendor_id: u32,
    pub device_id: u32,
    pub sub_sys_id: u32,
    pub revision: u32,
    pub dedicated_video_memory: u64,
    pub dedicated_system_memory: u64,
    pub shared_system_memory: u64,
    pub adapter_luid: DxgiLuid,
}

/// Output monitor metadata (`DXGI_OUTPUT_DESC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxgiOutputDesc {
    pub device_name: String,
    pub desktop_coordinates: [i32; 4],
    pub attached_to_desktop: bool,
    pub rotation: u32,
}

/// DXGI error codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DxgiError {
    InvalidCall,
    InvalidDimensions,
    InvalidBufferCount,
    BufferIndexOutOfRange,
    DeviceRemoved,
}

/// Display output (`IDXGIOutput`).
#[derive(Debug, Clone)]
pub struct DxgiOutput {
    desc: DxgiOutputDesc,
    modes: Vec<DxgiModeDesc>,
}

impl DxgiOutput {
    pub fn default_primary() -> Self {
        let base_resolutions = [
            (640, 480),
            (800, 600),
            (1024, 768),
            (1280, 720),
            (1280, 800),
            (1366, 768),
            (1600, 900),
            (1920, 1080),
            (2560, 1440),
        ];
        let mut modes = Vec::with_capacity(base_resolutions.len() * 2);
        for &(w, h) in &base_resolutions {
            modes.push(DxgiModeDesc {
                width: w,
                height: h,
                refresh_rate_num: 60,
                refresh_rate_den: 1,
                format: DxgiFormat::R8G8B8A8Unorm,
            });
            modes.push(DxgiModeDesc {
                width: w,
                height: h,
                refresh_rate_num: 60,
                refresh_rate_den: 1,
                format: DxgiFormat::B8G8R8A8Unorm,
            });
        }
        Self {
            desc: DxgiOutputDesc {
                device_name: "\\\\.\\DISPLAY1".to_string(),
                desktop_coordinates: [0, 0, 1920, 1080],
                attached_to_desktop: true,
                rotation: 1, // DXGI_MODE_ROTATION_IDENTITY
            },
            modes,
        }
    }

    pub fn desc(&self) -> &DxgiOutputDesc {
        &self.desc
    }

    pub fn display_mode_list(&self, format: DxgiFormat) -> Vec<DxgiModeDesc> {
        self.modes
            .iter()
            .copied()
            .filter(|m| m.format == format)
            .collect()
    }

    pub fn find_closest_matching_mode(&self, target: DxgiModeDesc) -> DxgiModeDesc {
        let candidates = self.display_mode_list(target.format);
        let pool = if candidates.is_empty() {
            &self.modes[..]
        } else {
            &candidates[..]
        };
        pool.iter()
            .copied()
            .min_by_key(|m| {
                let dw = m.width.abs_diff(target.width) as u64;
                let dh = m.height.abs_diff(target.height) as u64;
                dw * dw + dh * dh
            })
            .unwrap_or(target)
    }
}

/// GPU adapter (`IDXGIAdapter`).
#[derive(Debug, Clone)]
pub struct DxgiAdapter {
    desc: DxgiAdapterDesc,
    outputs: Vec<DxgiOutput>,
}

impl DxgiAdapter {
    pub fn vibeos_virtual_gpu() -> Self {
        Self {
            desc: DxgiAdapterDesc {
                description: "vibeOS Virtual GPU".to_string(),
                vendor_id: 0x1B36,
                device_id: 0x0100,
                sub_sys_id: 0x1100_1AF4,
                revision: 1,
                dedicated_video_memory: VIBEOS_VIRTUAL_GPU_VRAM_BYTES,
                dedicated_system_memory: 0,
                shared_system_memory: 512 * 1024 * 1024,
                adapter_luid: DxgiLuid {
                    low_part: 0x0000_BEEF,
                    high_part: 0,
                },
            },
            outputs: vec![DxgiOutput::default_primary()],
        }
    }

    pub fn desc(&self) -> &DxgiAdapterDesc {
        &self.desc
    }

    pub fn enum_outputs(&self) -> &[DxgiOutput] {
        &self.outputs
    }
}

/// Swap chain creation parameters (`DXGI_SWAP_CHAIN_DESC1`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DxgiSwapChainDesc {
    pub width: u32,
    pub height: u32,
    pub format: DxgiFormat,
    pub buffer_count: u32,
    pub swap_effect: DxgiSwapEffect,
    pub windowed: bool,
}

impl Default for DxgiSwapChainDesc {
    fn default() -> Self {
        Self {
            width: 800,
            height: 600,
            format: DxgiFormat::R8G8B8A8Unorm,
            buffer_count: 2,
            swap_effect: DxgiSwapEffect::FlipDiscard,
            windowed: true,
        }
    }
}

/// A single swap-chain surface buffer.
#[derive(Debug, Clone)]
pub struct DxgiBuffer {
    pub width: u32,
    pub height: u32,
    pub format: DxgiFormat,
    pub pixels: Vec<u8>,
}

impl DxgiBuffer {
    pub fn new(width: u32, height: u32, format: DxgiFormat) -> Self {
        let len = (width as usize) * (height as usize) * format.bytes_per_pixel();
        Self {
            width,
            height,
            format,
            pixels: vec![0u8; len],
        }
    }
}

/// DXGI swap chain with double/triple `FLIP_DISCARD` backbuffer ring (`IDXGISwapChain3`).
#[derive(Debug, Clone)]
pub struct DxgiSwapChain {
    desc: DxgiSwapChainDesc,
    buffers: Vec<DxgiBuffer>,
    current_back_buffer: usize,
    front_buffer: usize,
    present_count: u64,
    last_sync_interval: u32,
}

impl DxgiSwapChain {
    pub fn new(desc: DxgiSwapChainDesc) -> Result<Self, DxgiError> {
        if desc.width == 0 || desc.height == 0 {
            return Err(DxgiError::InvalidDimensions);
        }
        if desc.buffer_count < 2 || desc.buffer_count > 16 {
            return Err(DxgiError::InvalidBufferCount);
        }
        let buffers = (0..desc.buffer_count)
            .map(|_| DxgiBuffer::new(desc.width, desc.height, desc.format))
            .collect();
        Ok(Self {
            desc,
            buffers,
            current_back_buffer: 0,
            front_buffer: (desc.buffer_count - 1) as usize,
            present_count: 0,
            last_sync_interval: 0,
        })
    }

    pub fn desc(&self) -> DxgiSwapChainDesc {
        self.desc
    }

    pub fn buffer_count(&self) -> usize {
        self.buffers.len()
    }

    pub fn get_current_back_buffer_index(&self) -> u32 {
        self.current_back_buffer as u32
    }

    pub fn get_buffer(&self, index: usize) -> Result<&DxgiBuffer, DxgiError> {
        self.buffers
            .get(index)
            .ok_or(DxgiError::BufferIndexOutOfRange)
    }

    pub fn get_buffer_mut(&mut self, index: usize) -> Result<&mut DxgiBuffer, DxgiError> {
        self.buffers
            .get_mut(index)
            .ok_or(DxgiError::BufferIndexOutOfRange)
    }

    pub fn current_back_buffer_mut(&mut self) -> &mut DxgiBuffer {
        &mut self.buffers[self.current_back_buffer]
    }

    pub fn front_buffer(&self) -> &DxgiBuffer {
        &self.buffers[self.front_buffer]
    }

    pub fn present_count(&self) -> u64 {
        self.present_count
    }

    pub fn last_sync_interval(&self) -> u32 {
        self.last_sync_interval
    }

    /// Presents the current backbuffer to the front and rotates the ring (`IDXGISwapChain::Present`).
    pub fn present(&mut self, sync_interval: u32) -> Result<(), DxgiError> {
        if sync_interval > 4 {
            return Err(DxgiError::InvalidCall);
        }
        let count = self.buffers.len();
        self.front_buffer = self.current_back_buffer;
        self.current_back_buffer = (self.current_back_buffer + 1) % count;
        self.present_count += 1;
        self.last_sync_interval = sync_interval;

        // Under FLIP_DISCARD, the newly acquired backbuffer contents are undefined;
        // zero-fill deterministically for clean software diagnostics.
        if self.desc.swap_effect == DxgiSwapEffect::FlipDiscard {
            self.buffers[self.current_back_buffer].pixels.fill(0);
        }
        Ok(())
    }

    /// Reallocates all swap-chain buffers (`IDXGISwapChain::ResizeBuffers`).
    pub fn resize_buffers(
        &mut self,
        buffer_count: u32,
        width: u32,
        height: u32,
        format: DxgiFormat,
    ) -> Result<(), DxgiError> {
        let count = if buffer_count == 0 {
            self.desc.buffer_count
        } else {
            buffer_count
        };
        if width == 0 || height == 0 {
            return Err(DxgiError::InvalidDimensions);
        }
        if !(2..=16).contains(&count) {
            return Err(DxgiError::InvalidBufferCount);
        }
        self.desc.buffer_count = count;
        self.desc.width = width;
        self.desc.height = height;
        self.desc.format = format;
        self.buffers = (0..count)
            .map(|_| DxgiBuffer::new(width, height, format))
            .collect();
        self.current_back_buffer = 0;
        self.front_buffer = (count - 1) as usize;
        Ok(())
    }
}

/// DXGI factory (`IDXGIFactory4`).
#[derive(Debug, Clone)]
pub struct DxgiFactory {
    adapters: Vec<DxgiAdapter>,
}

impl Default for DxgiFactory {
    fn default() -> Self {
        Self::new()
    }
}

impl DxgiFactory {
    pub fn new() -> Self {
        Self {
            adapters: vec![DxgiAdapter::vibeos_virtual_gpu()],
        }
    }

    pub fn enum_adapters(&self) -> &[DxgiAdapter] {
        &self.adapters
    }

    pub fn create_swap_chain(
        &self,
        desc: DxgiSwapChainDesc,
    ) -> Result<DxgiSwapChain, DxgiError> {
        DxgiSwapChain::new(desc)
    }
}

// ============================================================================
// OpenGL32 / WGL (opengl32.dll)
// ============================================================================

pub const PFD_DOUBLEBUFFER: u32 = 0x0000_0001;
pub const PFD_DRAW_TO_WINDOW: u32 = 0x0000_0004;
pub const PFD_SUPPORT_OPENGL: u32 = 0x0000_0020;
pub const PFD_TYPE_RGBA: u8 = 0;

pub const GL_COLOR_BUFFER_BIT: u32 = 0x0000_4000;
pub const GL_DEPTH_BUFFER_BIT: u32 = 0x0000_0100;
pub const GL_STENCIL_BUFFER_BIT: u32 = 0x0000_0400;

pub const GL_VENDOR: u32 = 0x1F00;
pub const GL_RENDERER: u32 = 0x1F01;
pub const GL_VERSION: u32 = 0x1F02;
pub const GL_SHADING_LANGUAGE_VERSION: u32 = 0x8B8C;

pub const GL_SRC_ALPHA: u32 = 0x0302;
pub const GL_ONE_MINUS_SRC_ALPHA: u32 = 0x0303;
pub const GL_LESS: u32 = 0x0201;
pub const GL_LEQUAL: u32 = 0x0203;
pub const GL_BACK: u32 = 0x0405;

/// Device context handle.
pub type HdcHandle = u64;
/// WGL rendering context handle (`HGLRC`).
pub type WglContextHandle = u64;

/// Win32 `PIXELFORMATDESCRIPTOR`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelFormatDescriptor {
    pub flags: u32,
    pub pixel_type: u8,
    pub color_bits: u8,
    pub red_bits: u8,
    pub green_bits: u8,
    pub blue_bits: u8,
    pub alpha_bits: u8,
    pub depth_bits: u8,
    pub stencil_bits: u8,
}

impl Default for PixelFormatDescriptor {
    fn default() -> Self {
        Self {
            flags: PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER,
            pixel_type: PFD_TYPE_RGBA,
            color_bits: 32,
            red_bits: 8,
            green_bits: 8,
            blue_bits: 8,
            alpha_bits: 8,
            depth_bits: 24,
            stencil_bits: 8,
        }
    }
}

/// OpenGL error code (`glGetError`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GlError {
    NoError,
    InvalidEnum,
    InvalidValue,
    InvalidOperation,
    StackOverflow,
    StackUnderflow,
    OutOfMemory,
}

/// Fixed-function matrix stack selector (`glMatrixMode`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GlMatrixMode {
    ModelView,
    Projection,
    Texture,
}

/// OpenGL primitive topology.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GlPrimitiveMode {
    Points,
    Lines,
    LineStrip,
    LineLoop,
    Triangles,
    TriangleStrip,
    TriangleFan,
    Quads,
}

/// Toggleable OpenGL state capability (`glEnable` / `glDisable`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum GlCapability {
    DepthTest,
    Blend,
    CullFace,
    ScissorTest,
    StencilTest,
    Texture2D,
    Lighting,
    Multisample,
}

/// Immediate-mode vertex captured between `glBegin` and `glEnd`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GlImmediateVertex {
    pub position: [f32; 3],
    pub color: [f32; 4],
    pub tex_coord: [f32; 2],
}

/// Recorded OpenGL command for headless replay or verification.
#[derive(Debug, Clone, PartialEq)]
pub enum GlCommand {
    Viewport { x: i32, y: i32, width: i32, height: i32 },
    Scissor { x: i32, y: i32, width: i32, height: i32 },
    ClearColor([f32; 4]),
    Clear(u32),
    Enable(GlCapability),
    Disable(GlCapability),
    BlendFunc { sfactor: u32, dfactor: u32 },
    DepthFunc(u32),
    BindTexture { target: u32, texture: u32 },
    BindBuffer { target: u32, buffer: u32 },
    BindVertexArray(u32),
    UseProgram(u32),
    DrawArrays { mode: GlPrimitiveMode, first: i32, count: i32 },
    DrawElements { mode: GlPrimitiveMode, count: i32, index_type: u32 },
    ImmediateDraw { mode: GlPrimitiveMode, vertices: Vec<GlImmediateVertex> },
    SwapBuffers { hdc: HdcHandle, swap_count: u64 },
}

/// Column-major 4x4 matrix used by OpenGL matrix stacks.
pub type GlMat4 = [f32; 16];

pub const GL_MAT4_IDENTITY: GlMat4 = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
];

/// Multiplies two column-major 4x4 matrices `a * b`.
pub fn gl_mat4_mul(a: GlMat4, b: GlMat4) -> GlMat4 {
    let mut out = [0.0f32; 16];
    for col in 0..4 {
        for row in 0..4 {
            out[col * 4 + row] = a[row] * b[col * 4]
                + a[4 + row] * b[col * 4 + 1]
                + a[8 + row] * b[col * 4 + 2]
                + a[12 + row] * b[col * 4 + 3];
        }
    }
    out
}

const MAX_MATRIX_STACK_DEPTH: usize = 32;

#[derive(Debug, Clone)]
struct GlContextState {
    hdc: HdcHandle,
    viewport: [i32; 4],
    scissor: [i32; 4],
    clear_color: [f32; 4],
    clear_depth: f64,
    clear_stencil: i32,
    capabilities: BTreeSet<GlCapability>,
    blend_func: (u32, u32),
    depth_func: u32,
    cull_face: u32,
    active_texture_unit: u32,
    bound_textures: BTreeMap<u32, u32>,
    bound_buffers: BTreeMap<u32, u32>,
    bound_vao: u32,
    active_program: u32,
    next_object_id: u32,
    matrix_mode: GlMatrixMode,
    modelview_stack: Vec<GlMat4>,
    projection_stack: Vec<GlMat4>,
    texture_stack: Vec<GlMat4>,
    current_color: [f32; 4],
    current_tex_coord: [f32; 2],
    immediate_mode: Option<(GlPrimitiveMode, Vec<GlImmediateVertex>)>,
    last_error: GlError,
}

impl GlContextState {
    fn new(hdc: HdcHandle) -> Self {
        Self {
            hdc,
            viewport: [0, 0, 800, 600],
            scissor: [0, 0, 800, 600],
            clear_color: [0.0, 0.0, 0.0, 0.0],
            clear_depth: 1.0,
            clear_stencil: 0,
            capabilities: BTreeSet::new(),
            blend_func: (GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA),
            depth_func: GL_LESS,
            cull_face: GL_BACK,
            active_texture_unit: 0,
            bound_textures: BTreeMap::new(),
            bound_buffers: BTreeMap::new(),
            bound_vao: 0,
            active_program: 0,
            next_object_id: 1,
            matrix_mode: GlMatrixMode::ModelView,
            modelview_stack: vec![GL_MAT4_IDENTITY],
            projection_stack: vec![GL_MAT4_IDENTITY],
            texture_stack: vec![GL_MAT4_IDENTITY],
            current_color: [1.0, 1.0, 1.0, 1.0],
            current_tex_coord: [0.0, 0.0],
            immediate_mode: None,
            last_error: GlError::NoError,
        }
    }

    fn active_stack_mut(&mut self) -> &mut Vec<GlMat4> {
        match self.matrix_mode {
            GlMatrixMode::ModelView => &mut self.modelview_stack,
            GlMatrixMode::Projection => &mut self.projection_stack,
            GlMatrixMode::Texture => &mut self.texture_stack,
        }
    }

    fn active_stack(&self) -> &[GlMat4] {
        match self.matrix_mode {
            GlMatrixMode::ModelView => &self.modelview_stack,
            GlMatrixMode::Projection => &self.projection_stack,
            GlMatrixMode::Texture => &self.texture_stack,
        }
    }
}

/// Known OpenGL 1.2 to 4.6 and WGL extension entrypoints resolved by `wglGetProcAddress`.
const WGL_PROC_TABLE: &[(&str, u64)] = &[
    ("glActiveTexture", 0x6F00_0001),
    ("glGenBuffers", 0x6F00_0002),
    ("glBindBuffer", 0x6F00_0003),
    ("glBufferData", 0x6F00_0004),
    ("glDeleteBuffers", 0x6F00_0005),
    ("glGenVertexArrays", 0x6F00_0006),
    ("glBindVertexArray", 0x6F00_0007),
    ("glDeleteVertexArrays", 0x6F00_0008),
    ("glEnableVertexAttribArray", 0x6F00_0009),
    ("glVertexAttribPointer", 0x6F00_000A),
    ("glCreateShader", 0x6F00_000B),
    ("glShaderSource", 0x6F00_000C),
    ("glCompileShader", 0x6F00_000D),
    ("glCreateProgram", 0x6F00_000E),
    ("glAttachShader", 0x6F00_000F),
    ("glLinkProgram", 0x6F00_0010),
    ("glUseProgram", 0x6F00_0011),
    ("glGetUniformLocation", 0x6F00_0012),
    ("glUniformMatrix4fv", 0x6F00_0013),
    ("glGenFramebuffers", 0x6F00_0014),
    ("glBindFramebuffer", 0x6F00_0015),
    ("glFramebufferTexture2D", 0x6F00_0016),
    ("glCheckFramebufferStatus", 0x6F00_0017),
    ("glDrawArraysInstanced", 0x6F00_0018),
    ("glDrawElementsInstanced", 0x6F00_0019),
    ("glDispatchCompute", 0x6F00_001A),
    ("glCreateBuffers", 0x6F00_001B),
    ("glNamedBufferStorage", 0x6F00_001C),
    ("wglSwapIntervalEXT", 0x6F00_0100),
    ("wglGetSwapIntervalEXT", 0x6F00_0101),
    ("wglCreateContextAttribsARB", 0x6F00_0102),
    ("wglChoosePixelFormatARB", 0x6F00_0103),
    ("wglGetExtensionsStringARB", 0x6F00_0104),
];

/// WGL + OpenGL 1.1 to 4.6 runtime context manager (`opengl32.dll`).
#[derive(Debug, Clone)]
pub struct OpenGl32Context {
    pixel_formats: BTreeMap<HdcHandle, (i32, PixelFormatDescriptor)>,
    contexts: BTreeMap<WglContextHandle, GlContextState>,
    current_hdc: Option<HdcHandle>,
    current_hglrc: Option<WglContextHandle>,
    next_hglrc: WglContextHandle,
    swap_counts: BTreeMap<HdcHandle, u64>,
    commands: Vec<GlCommand>,
}

impl Default for OpenGl32Context {
    fn default() -> Self {
        Self::new()
    }
}

impl OpenGl32Context {
    pub fn new() -> Self {
        Self {
            pixel_formats: BTreeMap::new(),
            contexts: BTreeMap::new(),
            current_hdc: None,
            current_hglrc: None,
            next_hglrc: 1,
            swap_counts: BTreeMap::new(),
            commands: Vec::new(),
        }
    }

    // ---- WGL Entrypoints ----

    /// Selects a pixel format index matching `pfd` (`ChoosePixelFormat`).
    pub fn wgl_choose_pixel_format(&self, pfd: &PixelFormatDescriptor) -> i32 {
        if (pfd.flags & PFD_SUPPORT_OPENGL) == 0 || pfd.pixel_type != PFD_TYPE_RGBA {
            return 0;
        }
        let double_buf = (pfd.flags & PFD_DOUBLEBUFFER) != 0;
        match (double_buf, pfd.depth_bits >= 24) {
            (true, true) => 1,
            (true, false) => 2,
            (false, true) => 3,
            (false, false) => 4,
        }
    }

    /// Associates a pixel format with `hdc` (`SetPixelFormat`).
    pub fn wgl_set_pixel_format(
        &mut self,
        hdc: HdcHandle,
        format: i32,
        pfd: PixelFormatDescriptor,
    ) -> Result<(), &'static str> {
        if hdc == 0 || format <= 0 {
            return Err("invalid HDC or pixel format");
        }
        self.pixel_formats.insert(hdc, (format, pfd));
        Ok(())
    }

    /// Creates a new OpenGL rendering context (`wglCreateContext`).
    pub fn wgl_create_context(&mut self, hdc: HdcHandle) -> Result<WglContextHandle, &'static str> {
        if !self.pixel_formats.contains_key(&hdc) {
            return Err("pixel format not set on HDC");
        }
        let handle = self.next_hglrc;
        self.next_hglrc += 1;
        self.contexts.insert(handle, GlContextState::new(hdc));
        Ok(handle)
    }

    /// Binds or unbinds the active rendering context (`wglMakeCurrent`).
    pub fn wgl_make_current(
        &mut self,
        hdc: Option<HdcHandle>,
        hglrc: Option<WglContextHandle>,
    ) -> Result<(), &'static str> {
        match (hdc, hglrc) {
            (None, None) => {
                self.current_hdc = None;
                self.current_hglrc = None;
                Ok(())
            }
            (Some(dc), Some(ctx)) => {
                if !self.contexts.contains_key(&ctx) {
                    return Err("unknown HGLRC");
                }
                if !self.pixel_formats.contains_key(&dc) {
                    return Err("pixel format not set on HDC");
                }
                if let Some(state) = self.contexts.get_mut(&ctx) {
                    state.hdc = dc;
                }
                self.current_hdc = Some(dc);
                self.current_hglrc = Some(ctx);
                Ok(())
            }
            _ => Err("hdc and hglrc must both be Some or both be None"),
        }
    }

    /// Destroys an OpenGL rendering context (`wglDeleteContext`).
    pub fn wgl_delete_context(&mut self, hglrc: WglContextHandle) -> Result<(), &'static str> {
        if self.contexts.remove(&hglrc).is_none() {
            return Err("unknown HGLRC");
        }
        if self.current_hglrc == Some(hglrc) {
            self.current_hglrc = None;
            self.current_hdc = None;
        }
        Ok(())
    }

    /// Swaps front and back buffers for `hdc` (`SwapBuffers` / `wglSwapLayerBuffers`).
    pub fn wgl_swap_buffers(&mut self, hdc: HdcHandle) -> Result<u64, &'static str> {
        if !self.pixel_formats.contains_key(&hdc) {
            return Err("pixel format not set on HDC");
        }
        let count = self.swap_counts.entry(hdc).or_insert(0);
        *count += 1;
        let total = *count;
        self.commands.push(GlCommand::SwapBuffers {
            hdc,
            swap_count: total,
        });
        Ok(total)
    }

    /// Resolves an OpenGL 1.2 to 4.6 or WGL extension function pointer (`wglGetProcAddress`).
    pub fn wgl_get_proc_address(&self, name: &str) -> Option<u64> {
        WGL_PROC_TABLE
            .iter()
            .find(|&&(entry, _)| entry == name)
            .map(|&(_, addr)| addr)
    }

    pub fn current_context(&self) -> Option<WglContextHandle> {
        self.current_hglrc
    }

    pub fn current_hdc(&self) -> Option<HdcHandle> {
        self.current_hdc
    }

    // ---- GL 1.1 to 4.6 State Machine ----

    fn active_mut(&mut self) -> Option<&mut GlContextState> {
        let h = self.current_hglrc?;
        self.contexts.get_mut(&h)
    }

    fn active(&self) -> Option<&GlContextState> {
        let h = self.current_hglrc?;
        self.contexts.get(&h)
    }

    pub fn gl_get_string(&self, name: u32) -> Option<&'static str> {
        self.active()?;
        match name {
            GL_VENDOR => Some("vibeOS"),
            GL_RENDERER => Some("vibeOS Virtual GPU (OpenGL 4.6)"),
            GL_VERSION => Some("4.6.0 vibeOS"),
            GL_SHADING_LANGUAGE_VERSION => Some("4.60 vibeOS"),
            _ => None,
        }
    }

    pub fn gl_get_error(&mut self) -> GlError {
        match self.active_mut() {
            Some(ctx) => {
                let err = ctx.last_error;
                ctx.last_error = GlError::NoError;
                err
            }
            None => GlError::InvalidOperation,
        }
    }

    pub fn gl_viewport(&mut self, x: i32, y: i32, width: i32, height: i32) {
        if let Some(ctx) = self.active_mut() {
            if width < 0 || height < 0 {
                ctx.last_error = GlError::InvalidValue;
                return;
            }
            ctx.viewport = [x, y, width, height];
            self.commands.push(GlCommand::Viewport { x, y, width, height });
        }
    }

    pub fn viewport(&self) -> Option<[i32; 4]> {
        self.active().map(|c| c.viewport)
    }

    pub fn gl_scissor(&mut self, x: i32, y: i32, width: i32, height: i32) {
        if let Some(ctx) = self.active_mut() {
            if width < 0 || height < 0 {
                ctx.last_error = GlError::InvalidValue;
                return;
            }
            ctx.scissor = [x, y, width, height];
            self.commands.push(GlCommand::Scissor { x, y, width, height });
        }
    }

    pub fn gl_clear_color(&mut self, r: f32, g: f32, b: f32, a: f32) {
        if let Some(ctx) = self.active_mut() {
            let color = [
                r.clamp(0.0, 1.0),
                g.clamp(0.0, 1.0),
                b.clamp(0.0, 1.0),
                a.clamp(0.0, 1.0),
            ];
            ctx.clear_color = color;
            self.commands.push(GlCommand::ClearColor(color));
        }
    }

    pub fn gl_clear_depth(&mut self, depth: f64) {
        if let Some(ctx) = self.active_mut() {
            ctx.clear_depth = depth.clamp(0.0, 1.0);
        }
    }

    pub fn gl_clear_stencil(&mut self, s: i32) {
        if let Some(ctx) = self.active_mut() {
            ctx.clear_stencil = s;
        }
    }

    pub fn gl_clear(&mut self, mask: u32) {
        if let Some(ctx) = self.active_mut() {
            let valid = GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT;
            if (mask & !valid) != 0 {
                ctx.last_error = GlError::InvalidValue;
                return;
            }
            self.commands.push(GlCommand::Clear(mask));
        }
    }

    pub fn gl_enable(&mut self, cap: GlCapability) {
        if let Some(ctx) = self.active_mut() {
            ctx.capabilities.insert(cap);
            self.commands.push(GlCommand::Enable(cap));
        }
    }

    pub fn gl_disable(&mut self, cap: GlCapability) {
        if let Some(ctx) = self.active_mut() {
            ctx.capabilities.remove(&cap);
            self.commands.push(GlCommand::Disable(cap));
        }
    }

    pub fn gl_is_enabled(&self, cap: GlCapability) -> bool {
        self.active()
            .map(|c| c.capabilities.contains(&cap))
            .unwrap_or(false)
    }

    pub fn gl_blend_func(&mut self, sfactor: u32, dfactor: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.blend_func = (sfactor, dfactor);
            self.commands.push(GlCommand::BlendFunc { sfactor, dfactor });
        }
    }

    pub fn gl_depth_func(&mut self, func: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.depth_func = func;
            self.commands.push(GlCommand::DepthFunc(func));
        }
    }

    pub fn gl_cull_face(&mut self, mode: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.cull_face = mode;
        }
    }

    pub fn cull_face(&self) -> Option<u32> {
        self.active().map(|c| c.cull_face)
    }

    pub fn gl_gen_objects(&mut self, count: usize) -> Vec<u32> {
        let mut out = Vec::with_capacity(count);
        if let Some(ctx) = self.active_mut() {
            for _ in 0..count {
                let id = ctx.next_object_id;
                ctx.next_object_id += 1;
                out.push(id);
            }
        }
        out
    }

    pub fn gl_active_texture(&mut self, unit: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.active_texture_unit = unit;
        }
    }

    pub fn gl_bind_texture(&mut self, target: u32, texture: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.bound_textures.insert(target, texture);
            self.commands.push(GlCommand::BindTexture { target, texture });
        }
    }

    pub fn gl_bind_buffer(&mut self, target: u32, buffer: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.bound_buffers.insert(target, buffer);
            self.commands.push(GlCommand::BindBuffer { target, buffer });
        }
    }

    pub fn gl_bind_vertex_array(&mut self, vao: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.bound_vao = vao;
            self.commands.push(GlCommand::BindVertexArray(vao));
        }
    }

    pub fn gl_use_program(&mut self, program: u32) {
        if let Some(ctx) = self.active_mut() {
            ctx.active_program = program;
            self.commands.push(GlCommand::UseProgram(program));
        }
    }

    // ---- Matrix Stacks ----

    pub fn gl_matrix_mode(&mut self, mode: GlMatrixMode) {
        if let Some(ctx) = self.active_mut() {
            ctx.matrix_mode = mode;
        }
    }

    pub fn gl_load_identity(&mut self) {
        if let Some(ctx) = self.active_mut() {
            if let Some(top) = ctx.active_stack_mut().last_mut() {
                *top = GL_MAT4_IDENTITY;
            }
        }
    }

    pub fn gl_load_matrix(&mut self, mat: GlMat4) {
        if let Some(ctx) = self.active_mut() {
            if let Some(top) = ctx.active_stack_mut().last_mut() {
                *top = mat;
            }
        }
    }

    pub fn gl_mult_matrix(&mut self, mat: GlMat4) {
        if let Some(ctx) = self.active_mut() {
            if let Some(top) = ctx.active_stack_mut().last_mut() {
                *top = gl_mat4_mul(*top, mat);
            }
        }
    }

    pub fn gl_push_matrix(&mut self) {
        if let Some(ctx) = self.active_mut() {
            let stack = ctx.active_stack_mut();
            if stack.len() >= MAX_MATRIX_STACK_DEPTH {
                ctx.last_error = GlError::StackOverflow;
                return;
            }
            let top = *stack.last().unwrap_or(&GL_MAT4_IDENTITY);
            stack.push(top);
        }
    }

    pub fn gl_pop_matrix(&mut self) {
        if let Some(ctx) = self.active_mut() {
            let stack = ctx.active_stack_mut();
            if stack.len() <= 1 {
                ctx.last_error = GlError::StackUnderflow;
                return;
            }
            stack.pop();
        }
    }

    pub fn gl_translate(&mut self, x: f32, y: f32, z: f32) {
        let mut m = GL_MAT4_IDENTITY;
        m[12] = x;
        m[13] = y;
        m[14] = z;
        self.gl_mult_matrix(m);
    }

    pub fn gl_scale(&mut self, sx: f32, sy: f32, sz: f32) {
        let mut m = GL_MAT4_IDENTITY;
        m[0] = sx;
        m[5] = sy;
        m[10] = sz;
        self.gl_mult_matrix(m);
    }

    pub fn gl_rotate(&mut self, angle_degrees: f32, x: f32, y: f32, z: f32) {
        let len = (x * x + y * y + z * z).sqrt();
        if len < 1e-8 {
            return;
        }
        let (nx, ny, nz) = (x / len, y / len, z / len);
        let (s, c) = angle_degrees.to_radians().sin_cos();
        let ic = 1.0 - c;
        let m: GlMat4 = [
            nx * nx * ic + c,
            ny * nx * ic + nz * s,
            nz * nx * ic - ny * s,
            0.0,
            nx * ny * ic - nz * s,
            ny * ny * ic + c,
            nz * ny * ic + nx * s,
            0.0,
            nx * nz * ic + ny * s,
            ny * nz * ic - nx * s,
            nz * nz * ic + c,
            0.0,
            0.0,
            0.0,
            0.0,
            1.0,
        ];
        self.gl_mult_matrix(m);
    }

    pub fn gl_ortho(
        &mut self,
        left: f32,
        right: f32,
        bottom: f32,
        top: f32,
        z_near: f32,
        z_far: f32,
    ) {
        let rl = right - left;
        let tb = top - bottom;
        let fn_ = z_far - z_near;
        if rl.abs() < 1e-8 || tb.abs() < 1e-8 || fn_.abs() < 1e-8 {
            if let Some(ctx) = self.active_mut() {
                ctx.last_error = GlError::InvalidValue;
            }
            return;
        }
        let m: GlMat4 = [
            2.0 / rl,
            0.0,
            0.0,
            0.0,
            0.0,
            2.0 / tb,
            0.0,
            0.0,
            0.0,
            0.0,
            -2.0 / fn_,
            0.0,
            -(right + left) / rl,
            -(top + bottom) / tb,
            -(z_far + z_near) / fn_,
            1.0,
        ];
        self.gl_mult_matrix(m);
    }

    pub fn current_matrix(&self) -> Option<GlMat4> {
        self.active().and_then(|c| c.active_stack().last().copied())
    }

    // ---- Immediate Mode & Draw Calls ----

    pub fn gl_begin(&mut self, mode: GlPrimitiveMode) {
        if let Some(ctx) = self.active_mut() {
            if ctx.immediate_mode.is_some() {
                ctx.last_error = GlError::InvalidOperation;
                return;
            }
            ctx.immediate_mode = Some((mode, Vec::new()));
        }
    }

    pub fn gl_color4f(&mut self, r: f32, g: f32, b: f32, a: f32) {
        if let Some(ctx) = self.active_mut() {
            ctx.current_color = [r, g, b, a];
        }
    }

    pub fn gl_tex_coord2f(&mut self, s: f32, t: f32) {
        if let Some(ctx) = self.active_mut() {
            ctx.current_tex_coord = [s, t];
        }
    }

    pub fn gl_vertex3f(&mut self, x: f32, y: f32, z: f32) {
        if let Some(ctx) = self.active_mut() {
            let color = ctx.current_color;
            let tex_coord = ctx.current_tex_coord;
            if let Some((_, ref mut verts)) = ctx.immediate_mode {
                verts.push(GlImmediateVertex {
                    position: [x, y, z],
                    color,
                    tex_coord,
                });
            }
        }
    }

    pub fn gl_end(&mut self) {
        if let Some(ctx) = self.active_mut() {
            if let Some((mode, vertices)) = ctx.immediate_mode.take() {
                self.commands.push(GlCommand::ImmediateDraw { mode, vertices });
            } else {
                ctx.last_error = GlError::InvalidOperation;
            }
        }
    }

    pub fn gl_draw_arrays(&mut self, mode: GlPrimitiveMode, first: i32, count: i32) {
        if let Some(ctx) = self.active_mut() {
            if count < 0 {
                ctx.last_error = GlError::InvalidValue;
                return;
            }
            self.commands.push(GlCommand::DrawArrays { mode, first, count });
        }
    }

    pub fn gl_draw_elements(&mut self, mode: GlPrimitiveMode, count: i32, index_type: u32) {
        if let Some(ctx) = self.active_mut() {
            if count < 0 {
                ctx.last_error = GlError::InvalidValue;
                return;
            }
            self.commands.push(GlCommand::DrawElements {
                mode,
                count,
                index_type,
            });
        }
    }

    /// Returns all recorded OpenGL commands.
    pub fn recorded_commands(&self) -> &[GlCommand] {
        &self.commands
    }

    /// Drains and returns recorded OpenGL commands.
    pub fn take_commands(&mut self) -> Vec<GlCommand> {
        std::mem::take(&mut self.commands)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dxgi_adapter_output_and_triple_buffer_swap_chain() {
        let factory = DxgiFactory::new();
        let adapters = factory.enum_adapters();
        assert_eq!(adapters.len(), 1);
        assert_eq!(adapters[0].desc().description, "vibeOS Virtual GPU");
        assert_eq!(
            adapters[0].desc().dedicated_video_memory,
            VIBEOS_VIRTUAL_GPU_VRAM_BYTES
        );
        assert_ne!(adapters[0].desc().adapter_luid.low_part, 0);

        let outputs = adapters[0].enum_outputs();
        assert_eq!(outputs.len(), 1);
        let modes = outputs[0].display_mode_list(DxgiFormat::R8G8B8A8Unorm);
        assert!(modes.iter().any(|m| m.width == 1920 && m.height == 1080));

        let mut sc = factory
            .create_swap_chain(DxgiSwapChainDesc {
                width: 64,
                height: 64,
                format: DxgiFormat::R8G8B8A8Unorm,
                buffer_count: 3,
                swap_effect: DxgiSwapEffect::FlipDiscard,
                windowed: true,
            })
            .unwrap();

        assert_eq!(sc.get_current_back_buffer_index(), 0);
        sc.current_back_buffer_mut().pixels[0..4].copy_from_slice(&[255, 128, 64, 255]);
        sc.present(1).unwrap();
        assert_eq!(sc.get_current_back_buffer_index(), 1);
        assert_eq!(sc.present_count(), 1);
        assert_eq!(sc.last_sync_interval(), 1);
        assert_eq!(&sc.front_buffer().pixels[0..4], &[255, 128, 64, 255]);

        sc.present(0).unwrap();
        assert_eq!(sc.get_current_back_buffer_index(), 2);
        sc.present(0).unwrap();
        assert_eq!(sc.get_current_back_buffer_index(), 0);

        sc.resize_buffers(2, 128, 96, DxgiFormat::B8G8R8A8Unorm)
            .unwrap();
        assert_eq!(sc.buffer_count(), 2);
        assert_eq!(sc.desc().width, 128);
        assert_eq!(sc.desc().height, 96);
        assert_eq!(sc.get_buffer(0).unwrap().pixels.len(), 128 * 96 * 4);
    }

    #[test]
    fn opengl32_wgl_lifecycle_matrix_stack_and_command_recorder() {
        let mut gl = OpenGl32Context::new();
        let hdc: HdcHandle = 0x1001;
        let pfd = PixelFormatDescriptor::default();
        let fmt = gl.wgl_choose_pixel_format(&pfd);
        assert_eq!(fmt, 1);
        gl.wgl_set_pixel_format(hdc, fmt, pfd).unwrap();

        let hglrc = gl.wgl_create_context(hdc).unwrap();
        gl.wgl_make_current(Some(hdc), Some(hglrc)).unwrap();

        assert_eq!(gl.gl_get_string(GL_VENDOR), Some("vibeOS"));
        assert!(gl.wgl_get_proc_address("glCreateProgram").is_some());
        assert!(gl.wgl_get_proc_address("wglSwapIntervalEXT").is_some());
        assert!(gl.wgl_get_proc_address("glNonExistentProc").is_none());

        gl.gl_viewport(0, 0, 1280, 720);
        gl.gl_enable(GlCapability::DepthTest);
        assert!(gl.gl_is_enabled(GlCapability::DepthTest));

        // Matrix stack push/translate/scale/pop
        gl.gl_matrix_mode(GlMatrixMode::ModelView);
        gl.gl_load_identity();
        gl.gl_push_matrix();
        gl.gl_translate(10.0, 20.0, 30.0);
        gl.gl_scale(2.0, 2.0, 2.0);
        let m = gl.current_matrix().unwrap();
        assert_eq!(m[12], 10.0);
        assert_eq!(m[13], 20.0);
        assert_eq!(m[0], 2.0);
        gl.gl_pop_matrix();
        assert_eq!(gl.current_matrix().unwrap(), GL_MAT4_IDENTITY);

        // Pop past root sets StackUnderflow
        gl.gl_pop_matrix();
        assert_eq!(gl.gl_get_error(), GlError::StackUnderflow);
        assert_eq!(gl.gl_get_error(), GlError::NoError);

        // Immediate triangle + modern draw call + swap
        gl.gl_clear_color(0.1, 0.2, 0.3, 1.0);
        gl.gl_clear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
        gl.gl_begin(GlPrimitiveMode::Triangles);
        gl.gl_color4f(1.0, 0.0, 0.0, 1.0);
        gl.gl_vertex3f(-0.5, -0.5, 0.0);
        gl.gl_vertex3f(0.5, -0.5, 0.0);
        gl.gl_vertex3f(0.0, 0.5, 0.0);
        gl.gl_end();

        let ids = gl.gl_gen_objects(2);
        gl.gl_bind_vertex_array(ids[0]);
        gl.gl_use_program(ids[1]);
        gl.gl_draw_arrays(GlPrimitiveMode::Triangles, 0, 3);
        let swaps = gl.wgl_swap_buffers(hdc).unwrap();
        assert_eq!(swaps, 1);

        let cmds = gl.take_commands();
        assert!(cmds.iter().any(|c| matches!(c, GlCommand::ImmediateDraw { vertices, .. } if vertices.len() == 3)));
        assert!(cmds.iter().any(|c| matches!(c, GlCommand::DrawArrays { count: 3, .. })));
        assert!(cmds.iter().any(|c| matches!(c, GlCommand::SwapBuffers { swap_count: 1, .. })));

        gl.wgl_make_current(None, None).unwrap();
        gl.wgl_delete_context(hglrc).unwrap();
    }
}
