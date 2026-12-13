//! Direct3D 11/10/WARP software rasterizer, DXCore, DXVA2, D3DCompiler DXBC,
//! and D3DX9 math runtime.
//!
//! Covers `d3d11.dll`, `d3d10_1.dll`, `d3d10core.dll`, `d3d10warp.dll`,
//! `d3dcompiler_47.dll`, `dxcore.dll`, `dxva2.dll`, and `d3dx9_43.dll`.

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Direct3D 11 / 10 / WARP software rasterizer
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3DDriverType {
    Unknown = 0,
    Hardware = 1,
    Reference = 2,
    Null = 3,
    Software = 4,
    Warp = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum D3DFeatureLevel {
    Level9_1 = 0x9100,
    Level9_2 = 0x9200,
    Level9_3 = 0x9300,
    Level10_0 = 0xa000,
    Level10_1 = 0xa100,
    Level11_0 = 0xb000,
    Level11_1 = 0xb100,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DxgiFormat {
    Unknown = 0,
    R32G32B32A32Float = 2,
    R32G32B32Float = 6,
    R8G8B8A8Unorm = 28,
    R32Uint = 42,
    D24UnormS8Uint = 45,
    R16Uint = 57,
    B8G8R8A8Unorm = 87,
    Nv12 = 103,
}

impl DxgiFormat {
    pub fn bytes_per_element(self) -> usize {
        match self {
            DxgiFormat::Unknown => 0,
            DxgiFormat::R32G32B32A32Float => 16,
            DxgiFormat::R32G32B32Float => 12,
            DxgiFormat::R8G8B8A8Unorm
            | DxgiFormat::B8G8R8A8Unorm
            | DxgiFormat::R32Uint
            | DxgiFormat::D24UnormS8Uint => 4,
            DxgiFormat::R16Uint => 2,
            DxgiFormat::Nv12 => 1,
        }
    }
}

pub mod d3d11_bind_flags {
    pub const VERTEX_BUFFER: u32 = 0x0001;
    pub const INDEX_BUFFER: u32 = 0x0002;
    pub const CONSTANT_BUFFER: u32 = 0x0004;
    pub const SHADER_RESOURCE: u32 = 0x0008;
    pub const STREAM_OUTPUT: u32 = 0x0010;
    pub const RENDER_TARGET: u32 = 0x0020;
    pub const DEPTH_STENCIL: u32 = 0x0040;
    pub const UNORDERED_ACCESS: u32 = 0x0080;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum D3D11PrimitiveTopology {
    Undefined = 0,
    PointList = 1,
    LineList = 2,
    LineStrip = 3,
    TriangleList = 4,
    TriangleStrip = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BufferHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Texture2DHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RenderTargetViewHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D11BufferDesc {
    pub byte_width: u32,
    pub bind_flags: u32,
    pub cpu_access_flags: u32,
    pub misc_flags: u32,
    pub structure_byte_stride: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct D3D11Texture2DDesc {
    pub width: u32,
    pub height: u32,
    pub mip_levels: u32,
    pub array_size: u32,
    pub format: DxgiFormat,
    pub bind_flags: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3D11Viewport {
    pub top_left_x: f32,
    pub top_left_y: f32,
    pub width: f32,
    pub height: f32,
    pub min_depth: f32,
    pub max_depth: f32,
}

impl D3D11Viewport {
    pub fn new(width: f32, height: f32) -> Self {
        Self {
            top_left_x: 0.0,
            top_left_y: 0.0,
            width,
            height,
            min_depth: 0.0,
            max_depth: 1.0,
        }
    }
}

/// Standard vertex layout consumed by the software WARP rasterizer.
///
/// Serialized as 8 little-endian `f32` values (32 bytes):
/// `position[0..4]` (clip/NDC x, y, z, w) followed by `color[0..4]` (r, g, b, a).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WarpVertex {
    pub position: [f32; 4],
    pub color: [f32; 4],
}

impl WarpVertex {
    pub const STRIDE: u32 = 32;

    pub fn new(x: f32, y: f32, z: f32, color: [f32; 4]) -> Self {
        Self {
            position: [x, y, z, 1.0],
            color,
        }
    }

    pub fn to_le_bytes(self) -> [u8; 32] {
        let mut out = [0u8; 32];
        let vals = [
            self.position[0],
            self.position[1],
            self.position[2],
            self.position[3],
            self.color[0],
            self.color[1],
            self.color[2],
            self.color[3],
        ];
        for (i, v) in vals.iter().enumerate() {
            out[i * 4..(i + 1) * 4].copy_from_slice(&v.to_le_bytes());
        }
        out
    }

    pub fn from_le_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 32 {
            return None;
        }
        let read_f32 = |idx: usize| -> f32 {
            let mut arr = [0u8; 4];
            arr.copy_from_slice(&bytes[idx * 4..(idx + 1) * 4]);
            f32::from_le_bytes(arr)
        };
        Some(Self {
            position: [read_f32(0), read_f32(1), read_f32(2), read_f32(3)],
            color: [read_f32(4), read_f32(5), read_f32(6), read_f32(7)],
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum D3D11Error {
    InvalidArgument(&'static str),
    ResourceNotFound(u32),
    UnsupportedFormat(DxgiFormat),
    MissingRenderTarget,
    MissingVertexBuffer,
    MissingIndexBuffer,
    UnsupportedTopology(D3D11PrimitiveTopology),
}

#[derive(Debug, Clone)]
pub struct D3D11Buffer {
    pub desc: D3D11BufferDesc,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct D3D11Texture2D {
    pub desc: D3D11Texture2DDesc,
    pub pixels: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
pub struct D3D11RenderTargetView {
    pub texture: Texture2DHandle,
    pub format: DxgiFormat,
}

#[derive(Debug, Clone, Copy)]
struct BoundVertexBuffer {
    handle: BufferHandle,
    stride: u32,
    offset: u32,
}

#[derive(Debug, Clone, Copy)]
struct BoundIndexBuffer {
    handle: BufferHandle,
    format: DxgiFormat,
    offset: u32,
}

/// Software D3D11 / D3D10.1 / D3D10Core / WARP device and immediate context.
#[derive(Debug, Clone)]
pub struct D3D11Device {
    driver_type: D3DDriverType,
    feature_level: D3DFeatureLevel,
    creation_flags: u32,
    next_id: u32,
    buffers: BTreeMap<BufferHandle, D3D11Buffer>,
    textures: BTreeMap<Texture2DHandle, D3D11Texture2D>,
    rtvs: BTreeMap<RenderTargetViewHandle, D3D11RenderTargetView>,
    bound_rtvs: Vec<RenderTargetViewHandle>,
    viewports: Vec<D3D11Viewport>,
    topology: D3D11PrimitiveTopology,
    vertex_buffers: Vec<Option<BoundVertexBuffer>>,
    index_buffer: Option<BoundIndexBuffer>,
    draw_call_count: u64,
}

impl D3D11Device {
    /// `D3D11CreateDevice` (also backs `d3d10_1.dll`, `d3d10core.dll`, `d3d10warp.dll`).
    pub fn d3d11_create_device(
        driver_type: D3DDriverType,
        flags: u32,
        feature_levels: &[D3DFeatureLevel],
    ) -> Result<Self, D3D11Error> {
        let negotiated = if feature_levels.is_empty() {
            D3DFeatureLevel::Level11_0
        } else {
            let max_supported = match driver_type {
                D3DDriverType::Warp | D3DDriverType::Hardware | D3DDriverType::Reference => {
                    D3DFeatureLevel::Level11_1
                }
                D3DDriverType::Software | D3DDriverType::Null => D3DFeatureLevel::Level10_1,
                D3DDriverType::Unknown => {
                    return Err(D3D11Error::InvalidArgument("driver_type cannot be Unknown"));
                }
            };
            feature_levels
                .iter()
                .copied()
                .find(|&lvl| lvl <= max_supported)
                .ok_or(D3D11Error::InvalidArgument(
                    "no requested feature level supported",
                ))?
        };

        Ok(Self {
            driver_type,
            feature_level: negotiated,
            creation_flags: flags,
            next_id: 1,
            buffers: BTreeMap::new(),
            textures: BTreeMap::new(),
            rtvs: BTreeMap::new(),
            bound_rtvs: Vec::new(),
            viewports: Vec::new(),
            topology: D3D11PrimitiveTopology::TriangleList,
            vertex_buffers: Vec::new(),
            index_buffer: None,
            draw_call_count: 0,
        })
    }

    /// `D3D10CreateDevice1` entry point for `d3d10_1.dll` and `d3d10core.dll`.
    pub fn d3d10_create_device1(
        driver_type: D3DDriverType,
        flags: u32,
        feature_level: D3DFeatureLevel,
    ) -> Result<Self, D3D11Error> {
        if feature_level > D3DFeatureLevel::Level10_1 {
            return Err(D3D11Error::InvalidArgument(
                "d3d10_1 supports up to feature level 10.1",
            ));
        }
        Self::d3d11_create_device(driver_type, flags, &[feature_level])
    }

    pub fn driver_type(&self) -> D3DDriverType {
        self.driver_type
    }

    pub fn feature_level(&self) -> D3DFeatureLevel {
        self.feature_level
    }

    pub fn creation_flags(&self) -> u32 {
        self.creation_flags
    }

    pub fn draw_call_count(&self) -> u64 {
        self.draw_call_count
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    /// `ID3D11Device::CreateBuffer`
    pub fn create_buffer(
        &mut self,
        desc: D3D11BufferDesc,
        initial_data: Option<&[u8]>,
    ) -> Result<BufferHandle, D3D11Error> {
        if desc.byte_width == 0 {
            return Err(D3D11Error::InvalidArgument("buffer byte_width must be > 0"));
        }
        let width = desc.byte_width as usize;
        let mut data = vec![0u8; width];
        if let Some(src) = initial_data {
            let copy_len = src.len().min(width);
            data[..copy_len].copy_from_slice(&src[..copy_len]);
        }
        let handle = BufferHandle(self.alloc_id());
        self.buffers.insert(handle, D3D11Buffer { desc, data });
        Ok(handle)
    }

    /// Convenience helper to create a vertex buffer from `WarpVertex` slices.
    pub fn create_vertex_buffer(&mut self, vertices: &[WarpVertex]) -> Result<BufferHandle, D3D11Error> {
        let mut bytes = Vec::with_capacity(vertices.len() * WarpVertex::STRIDE as usize);
        for v in vertices {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        let desc = D3D11BufferDesc {
            byte_width: bytes.len() as u32,
            bind_flags: d3d11_bind_flags::VERTEX_BUFFER,
            cpu_access_flags: 0,
            misc_flags: 0,
            structure_byte_stride: WarpVertex::STRIDE,
        };
        self.create_buffer(desc, Some(&bytes))
    }

    /// Convenience helper to create a 16-bit index buffer.
    pub fn create_index_buffer_u16(&mut self, indices: &[u16]) -> Result<BufferHandle, D3D11Error> {
        let mut bytes = Vec::with_capacity(indices.len() * 2);
        for &idx in indices {
            bytes.extend_from_slice(&idx.to_le_bytes());
        }
        let desc = D3D11BufferDesc {
            byte_width: bytes.len() as u32,
            bind_flags: d3d11_bind_flags::INDEX_BUFFER,
            cpu_access_flags: 0,
            misc_flags: 0,
            structure_byte_stride: 2,
        };
        self.create_buffer(desc, Some(&bytes))
    }

    /// Convenience helper to create a 32-bit index buffer.
    pub fn create_index_buffer_u32(&mut self, indices: &[u32]) -> Result<BufferHandle, D3D11Error> {
        let mut bytes = Vec::with_capacity(indices.len() * 4);
        for &idx in indices {
            bytes.extend_from_slice(&idx.to_le_bytes());
        }
        let desc = D3D11BufferDesc {
            byte_width: bytes.len() as u32,
            bind_flags: d3d11_bind_flags::INDEX_BUFFER,
            cpu_access_flags: 0,
            misc_flags: 0,
            structure_byte_stride: 4,
        };
        self.create_buffer(desc, Some(&bytes))
    }

    /// `ID3D11Device::CreateTexture2D`
    pub fn create_texture_2d(
        &mut self,
        desc: D3D11Texture2DDesc,
        initial_data: Option<&[u8]>,
    ) -> Result<Texture2DHandle, D3D11Error> {
        if desc.width == 0 || desc.height == 0 {
            return Err(D3D11Error::InvalidArgument(
                "texture width and height must be > 0",
            ));
        }
        let bpp = desc.format.bytes_per_element();
        if bpp == 0 {
            return Err(D3D11Error::UnsupportedFormat(desc.format));
        }
        let total = (desc.width as usize)
            .checked_mul(desc.height as usize)
            .and_then(|n| n.checked_mul(bpp))
            .ok_or(D3D11Error::InvalidArgument("texture byte size overflow"))?;
        let mut pixels = vec![0u8; total];
        if let Some(src) = initial_data {
            let copy_len = src.len().min(total);
            pixels[..copy_len].copy_from_slice(&src[..copy_len]);
        }
        let handle = Texture2DHandle(self.alloc_id());
        self.textures
            .insert(handle, D3D11Texture2D { desc, pixels });
        Ok(handle)
    }

    /// `ID3D11Device::CreateRenderTargetView`
    pub fn create_render_target_view(
        &mut self,
        texture: Texture2DHandle,
    ) -> Result<RenderTargetViewHandle, D3D11Error> {
        let tex = self
            .textures
            .get(&texture)
            .ok_or(D3D11Error::ResourceNotFound(texture.0))?;
        if tex.desc.format != DxgiFormat::R8G8B8A8Unorm
            && tex.desc.format != DxgiFormat::B8G8R8A8Unorm
        {
            return Err(D3D11Error::UnsupportedFormat(tex.desc.format));
        }
        let format = tex.desc.format;
        let handle = RenderTargetViewHandle(self.alloc_id());
        self.rtvs
            .insert(handle, D3D11RenderTargetView { texture, format });
        Ok(handle)
    }

    /// `ID3D11DeviceContext::OMSetRenderTargets`
    pub fn om_set_render_targets(
        &mut self,
        rtvs: &[RenderTargetViewHandle],
    ) -> Result<(), D3D11Error> {
        for &rtv in rtvs {
            if !self.rtvs.contains_key(&rtv) {
                return Err(D3D11Error::ResourceNotFound(rtv.0));
            }
        }
        self.bound_rtvs = rtvs.to_vec();
        Ok(())
    }

    /// `ID3D11DeviceContext::ClearRenderTargetView`
    pub fn clear_render_target_view(
        &mut self,
        rtv: RenderTargetViewHandle,
        color_rgba: [f32; 4],
    ) -> Result<(), D3D11Error> {
        let view = *self
            .rtvs
            .get(&rtv)
            .ok_or(D3D11Error::ResourceNotFound(rtv.0))?;
        let tex = self
            .textures
            .get_mut(&view.texture)
            .ok_or(D3D11Error::ResourceNotFound(view.texture.0))?;
        let pixel = encode_pixel(view.format, color_rgba);
        for chunk in tex.pixels.chunks_exact_mut(4) {
            chunk.copy_from_slice(&pixel);
        }
        Ok(())
    }

    /// `ID3D11DeviceContext::RSSetViewports`
    pub fn rs_set_viewports(&mut self, viewports: &[D3D11Viewport]) {
        self.viewports = viewports.to_vec();
    }

    /// `ID3D11DeviceContext::IASetPrimitiveTopology`
    pub fn ia_set_primitive_topology(&mut self, topology: D3D11PrimitiveTopology) {
        self.topology = topology;
    }

    /// `ID3D11DeviceContext::IASetVertexBuffers`
    pub fn ia_set_vertex_buffers(
        &mut self,
        start_slot: u32,
        buffers: &[BufferHandle],
        strides: &[u32],
        offsets: &[u32],
    ) -> Result<(), D3D11Error> {
        if buffers.len() != strides.len() || buffers.len() != offsets.len() {
            return Err(D3D11Error::InvalidArgument(
                "buffers, strides, and offsets length mismatch",
            ));
        }
        let needed = start_slot as usize + buffers.len();
        if self.vertex_buffers.len() < needed {
            self.vertex_buffers.resize(needed, None);
        }
        for i in 0..buffers.len() {
            let handle = buffers[i];
            if !self.buffers.contains_key(&handle) {
                return Err(D3D11Error::ResourceNotFound(handle.0));
            }
            self.vertex_buffers[start_slot as usize + i] = Some(BoundVertexBuffer {
                handle,
                stride: strides[i],
                offset: offsets[i],
            });
        }
        Ok(())
    }

    /// `ID3D11DeviceContext::IASetIndexBuffer`
    pub fn ia_set_index_buffer(
        &mut self,
        buffer: BufferHandle,
        format: DxgiFormat,
        offset: u32,
    ) -> Result<(), D3D11Error> {
        if !self.buffers.contains_key(&buffer) {
            return Err(D3D11Error::ResourceNotFound(buffer.0));
        }
        if format != DxgiFormat::R16Uint && format != DxgiFormat::R32Uint {
            return Err(D3D11Error::UnsupportedFormat(format));
        }
        self.index_buffer = Some(BoundIndexBuffer {
            handle: buffer,
            format,
            offset,
        });
        Ok(())
    }

    /// `ID3D11DeviceContext::Draw` (software WARP rasterizer)
    pub fn draw(
        &mut self,
        vertex_count: u32,
        start_vertex_location: u32,
    ) -> Result<u32, D3D11Error> {
        let vertices = self.fetch_vertices_sequential(vertex_count, start_vertex_location)?;
        self.rasterize_primitives(&vertices)
    }

    /// `ID3D11DeviceContext::DrawIndexed` (software WARP rasterizer)
    pub fn draw_indexed(
        &mut self,
        index_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
    ) -> Result<u32, D3D11Error> {
        let vertices =
            self.fetch_vertices_indexed(index_count, start_index_location, base_vertex_location)?;
        self.rasterize_primitives(&vertices)
    }

    pub fn texture(&self, handle: Texture2DHandle) -> Option<&D3D11Texture2D> {
        self.textures.get(&handle)
    }

    pub fn buffer(&self, handle: BufferHandle) -> Option<&D3D11Buffer> {
        self.buffers.get(&handle)
    }

    pub fn sample_pixel(&self, handle: Texture2DHandle, x: u32, y: u32) -> Option<[u8; 4]> {
        let tex = self.textures.get(&handle)?;
        if x >= tex.desc.width || y >= tex.desc.height {
            return None;
        }
        let idx = ((y as usize) * (tex.desc.width as usize) + (x as usize)) * 4;
        if idx + 4 > tex.pixels.len() {
            return None;
        }
        Some([
            tex.pixels[idx],
            tex.pixels[idx + 1],
            tex.pixels[idx + 2],
            tex.pixels[idx + 3],
        ])
    }

    fn read_vertex(&self, vb: BoundVertexBuffer, index: u32) -> Option<WarpVertex> {
        let buf = self.buffers.get(&vb.handle)?;
        let stride = vb.stride.max(WarpVertex::STRIDE) as usize;
        let start = (vb.offset as usize).checked_add((index as usize).checked_mul(stride)?)?;
        let end = start.checked_add(WarpVertex::STRIDE as usize)?;
        if end > buf.data.len() {
            return None;
        }
        WarpVertex::from_le_bytes(&buf.data[start..end])
    }

    fn fetch_vertices_sequential(
        &self,
        vertex_count: u32,
        start_vertex_location: u32,
    ) -> Result<Vec<WarpVertex>, D3D11Error> {
        let vb = self
            .vertex_buffers
            .first()
            .and_then(|slot| *slot)
            .ok_or(D3D11Error::MissingVertexBuffer)?;
        let mut out = Vec::with_capacity(vertex_count as usize);
        for i in 0..vertex_count {
            let idx = start_vertex_location.saturating_add(i);
            if let Some(v) = self.read_vertex(vb, idx) {
                out.push(v);
            }
        }
        Ok(out)
    }

    fn fetch_vertices_indexed(
        &self,
        index_count: u32,
        start_index_location: u32,
        base_vertex_location: i32,
    ) -> Result<Vec<WarpVertex>, D3D11Error> {
        let vb = self
            .vertex_buffers
            .first()
            .and_then(|slot| *slot)
            .ok_or(D3D11Error::MissingVertexBuffer)?;
        let ib = self.index_buffer.ok_or(D3D11Error::MissingIndexBuffer)?;
        let ibuf = self
            .buffers
            .get(&ib.handle)
            .ok_or(D3D11Error::ResourceNotFound(ib.handle.0))?;
        let elem_size = ib.format.bytes_per_element();
        let mut out = Vec::with_capacity(index_count as usize);
        for i in 0..index_count {
            let byte_off = (ib.offset as usize)
                + ((start_index_location as usize) + (i as usize)) * elem_size;
            if byte_off + elem_size > ibuf.data.len() {
                break;
            }
            let raw_idx: i64 = match ib.format {
                DxgiFormat::R16Uint => {
                    u16::from_le_bytes([ibuf.data[byte_off], ibuf.data[byte_off + 1]]) as i64
                }
                DxgiFormat::R32Uint => u32::from_le_bytes([
                    ibuf.data[byte_off],
                    ibuf.data[byte_off + 1],
                    ibuf.data[byte_off + 2],
                    ibuf.data[byte_off + 3],
                ]) as i64,
                _ => return Err(D3D11Error::UnsupportedFormat(ib.format)),
            };
            let v_idx = raw_idx + base_vertex_location as i64;
            if v_idx >= 0 {
                if let Some(v) = self.read_vertex(vb, v_idx as u32) {
                    out.push(v);
                }
            }
        }
        Ok(out)
    }

    fn rasterize_primitives(&mut self, vertices: &[WarpVertex]) -> Result<u32, D3D11Error> {
        let rtv_handle = *self
            .bound_rtvs
            .first()
            .ok_or(D3D11Error::MissingRenderTarget)?;
        let view = *self
            .rtvs
            .get(&rtv_handle)
            .ok_or(D3D11Error::ResourceNotFound(rtv_handle.0))?;
        let tex = self
            .textures
            .get_mut(&view.texture)
            .ok_or(D3D11Error::ResourceNotFound(view.texture.0))?;

        let viewport = self.viewports.first().copied().unwrap_or_else(|| {
            D3D11Viewport::new(tex.desc.width as f32, tex.desc.height as f32)
        });

        let mut pixels_written: u32 = 0;
        match self.topology {
            D3D11PrimitiveTopology::TriangleList => {
                for tri in vertices.chunks_exact(3) {
                    pixels_written += rasterize_triangle(tex, view.format, viewport, tri[0], tri[1], tri[2]);
                }
            }
            D3D11PrimitiveTopology::TriangleStrip => {
                if vertices.len() >= 3 {
                    for i in 0..(vertices.len() - 2) {
                        let (a, b, c) = if i % 2 == 0 {
                            (vertices[i], vertices[i + 1], vertices[i + 2])
                        } else {
                            (vertices[i + 1], vertices[i], vertices[i + 2])
                        };
                        pixels_written += rasterize_triangle(tex, view.format, viewport, a, b, c);
                    }
                }
            }
            D3D11PrimitiveTopology::PointList => {
                for &v in vertices {
                    let (sx, sy) = ndc_to_screen(v.position, viewport);
                    let px = sx.floor() as i32;
                    let py = sy.floor() as i32;
                    if write_pixel(tex, view.format, px, py, v.color) {
                        pixels_written += 1;
                    }
                }
            }
            D3D11PrimitiveTopology::LineList => {
                for seg in vertices.chunks_exact(2) {
                    pixels_written += rasterize_line(tex, view.format, viewport, seg[0], seg[1]);
                }
            }
            other => return Err(D3D11Error::UnsupportedTopology(other)),
        }

        self.draw_call_count += 1;
        Ok(pixels_written)
    }
}

fn clamp_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn encode_pixel(format: DxgiFormat, rgba: [f32; 4]) -> [u8; 4] {
    let r = clamp_u8(rgba[0]);
    let g = clamp_u8(rgba[1]);
    let b = clamp_u8(rgba[2]);
    let a = clamp_u8(rgba[3]);
    match format {
        DxgiFormat::B8G8R8A8Unorm => [b, g, r, a],
        _ => [r, g, b, a],
    }
}

fn ndc_to_screen(pos: [f32; 4], vp: D3D11Viewport) -> (f32, f32) {
    let inv_w = if pos[3].abs() > 1e-6 { 1.0 / pos[3] } else { 1.0 };
    let ndc_x = pos[0] * inv_w;
    let ndc_y = pos[1] * inv_w;
    let sx = vp.top_left_x + (ndc_x * 0.5 + 0.5) * vp.width;
    let sy = vp.top_left_y + (0.5 - ndc_y * 0.5) * vp.height;
    (sx, sy)
}

fn edge_fn(ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32) -> f32 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

fn write_pixel(
    tex: &mut D3D11Texture2D,
    format: DxgiFormat,
    x: i32,
    y: i32,
    color: [f32; 4],
) -> bool {
    if x < 0 || y < 0 || x >= tex.desc.width as i32 || y >= tex.desc.height as i32 {
        return false;
    }
    let idx = ((y as usize) * (tex.desc.width as usize) + (x as usize)) * 4;
    if idx + 4 > tex.pixels.len() {
        return false;
    }
    let encoded = encode_pixel(format, color);
    tex.pixels[idx..idx + 4].copy_from_slice(&encoded);
    true
}

fn rasterize_triangle(
    tex: &mut D3D11Texture2D,
    format: DxgiFormat,
    vp: D3D11Viewport,
    v0: WarpVertex,
    v1: WarpVertex,
    v2: WarpVertex,
) -> u32 {
    let (x0, y0) = ndc_to_screen(v0.position, vp);
    let (x1, y1) = ndc_to_screen(v1.position, vp);
    let (x2, y2) = ndc_to_screen(v2.position, vp);

    let area = edge_fn(x0, y0, x1, y1, x2, y2);
    if area.abs() < 1e-6 {
        return 0;
    }

    let vp_min_x = vp.top_left_x.floor().max(0.0) as i32;
    let vp_min_y = vp.top_left_y.floor().max(0.0) as i32;
    let vp_max_x = ((vp.top_left_x + vp.width).ceil() as i32 - 1).min(tex.desc.width as i32 - 1);
    let vp_max_y = ((vp.top_left_y + vp.height).ceil() as i32 - 1).min(tex.desc.height as i32 - 1);

    let min_x = x0.min(x1).min(x2).floor() as i32;
    let max_x = x0.max(x1).max(x2).ceil() as i32;
    let min_y = y0.min(y1).min(y2).floor() as i32;
    let max_y = y0.max(y1).max(y2).ceil() as i32;

    let min_x = min_x.max(vp_min_x);
    let max_x = max_x.min(vp_max_x);
    let min_y = min_y.max(vp_min_y);
    let max_y = max_y.min(vp_max_y);

    if min_x > max_x || min_y > max_y {
        return 0;
    }

    let inv_area = 1.0 / area;
    let mut written = 0u32;

    for py in min_y..=max_y {
        for px in min_x..=max_x {
            let cx = px as f32 + 0.5;
            let cy = py as f32 + 0.5;
            let w0 = edge_fn(x1, y1, x2, y2, cx, cy) * inv_area;
            let w1 = edge_fn(x2, y2, x0, y0, cx, cy) * inv_area;
            let w2 = edge_fn(x0, y0, x1, y1, cx, cy) * inv_area;

            if w0 >= -1e-5 && w1 >= -1e-5 && w2 >= -1e-5 {
                let color = [
                    w0 * v0.color[0] + w1 * v1.color[0] + w2 * v2.color[0],
                    w0 * v0.color[1] + w1 * v1.color[1] + w2 * v2.color[1],
                    w0 * v0.color[2] + w1 * v1.color[2] + w2 * v2.color[2],
                    w0 * v0.color[3] + w1 * v1.color[3] + w2 * v2.color[3],
                ];
                if write_pixel(tex, format, px, py, color) {
                    written += 1;
                }
            }
        }
    }
    written
}

fn rasterize_line(
    tex: &mut D3D11Texture2D,
    format: DxgiFormat,
    vp: D3D11Viewport,
    v0: WarpVertex,
    v1: WarpVertex,
) -> u32 {
    let (x0, y0) = ndc_to_screen(v0.position, vp);
    let (x1, y1) = ndc_to_screen(v1.position, vp);
    let dx = x1 - x0;
    let dy = y1 - y0;
    let steps = dx.abs().max(dy.abs()).ceil().max(1.0) as u32;
    let mut written = 0u32;
    for s in 0..=steps {
        let t = s as f32 / steps as f32;
        let px = (x0 + dx * t).round() as i32;
        let py = (y0 + dy * t).round() as i32;
        let color = [
            v0.color[0] + (v1.color[0] - v0.color[0]) * t,
            v0.color[1] + (v1.color[1] - v0.color[1]) * t,
            v0.color[2] + (v1.color[2] - v0.color[2]) * t,
            v0.color[3] + (v1.color[3] - v0.color[3]) * t,
        ];
        if write_pixel(tex, format, px, py, color) {
            written += 1;
        }
    }
    written
}

// ---------------------------------------------------------------------------
// DXCore (`dxcore.dll`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxCoreAdapter {
    pub luid: u64,
    pub description: String,
    pub is_hardware: bool,
    pub is_integrated: bool,
    pub dedicated_video_memory: u64,
    pub shared_system_memory: u64,
    pub driver_version: u64,
}

#[derive(Debug, Clone)]
pub struct DxCoreAdapterFactory {
    adapters: Vec<DxCoreAdapter>,
}

impl DxCoreAdapterFactory {
    /// `DXCoreCreateAdapterFactory`
    pub fn dxcore_create_adapter_factory() -> Self {
        Self {
            adapters: vec![DxCoreAdapter {
                luid: 0x0000_0001_0000_5741,
                description: "Microsoft Basic Render Driver (vibeOS WARP)".to_string(),
                is_hardware: false,
                is_integrated: true,
                dedicated_video_memory: 0,
                shared_system_memory: 256 * 1024 * 1024,
                driver_version: 0x000A_0000_4A65_0001,
            }],
        }
    }

    pub fn register_adapter(&mut self, adapter: DxCoreAdapter) {
        self.adapters.push(adapter);
    }

    pub fn create_adapter_list(&self, hardware_only: bool) -> Vec<DxCoreAdapter> {
        self.adapters
            .iter()
            .filter(|a| !hardware_only || a.is_hardware)
            .cloned()
            .collect()
    }

    pub fn get_adapter_by_luid(&self, luid: u64) -> Option<&DxCoreAdapter> {
        self.adapters.iter().find(|a| a.luid == luid)
    }
}

// ---------------------------------------------------------------------------
// DXVA2 (`dxva2.dll`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dxva2Codec {
    Mpeg2Vld,
    H264VldNoFgt,
    HevcVldMain,
    Vp9VldProfile0,
}

#[derive(Debug, Clone)]
pub struct Dxva2Decoder {
    pub id: u32,
    pub codec: Dxva2Codec,
    pub width: u32,
    pub height: u32,
    pub format: DxgiFormat,
    pub active_frame: Option<u32>,
    pub frames_decoded: u64,
}

#[derive(Debug, Clone, Default)]
pub struct Dxva2DeviceManager {
    reset_token: u32,
    next_decoder_id: u32,
    decoders: BTreeMap<u32, Dxva2Decoder>,
}

impl Dxva2DeviceManager {
    /// `DXVA2CreateDirect3DDeviceManager9`
    pub fn dxva2_create_direct3d_device_manager9(reset_token: u32) -> Self {
        Self {
            reset_token,
            next_decoder_id: 1,
            decoders: BTreeMap::new(),
        }
    }

    pub fn reset_token(&self) -> u32 {
        self.reset_token
    }

    pub fn create_video_decoder(
        &mut self,
        codec: Dxva2Codec,
        width: u32,
        height: u32,
    ) -> Result<u32, D3D11Error> {
        if width == 0 || height == 0 {
            return Err(D3D11Error::InvalidArgument("decoder dimensions must be > 0"));
        }
        let id = self.next_decoder_id;
        self.next_decoder_id += 1;
        self.decoders.insert(
            id,
            Dxva2Decoder {
                id,
                codec,
                width,
                height,
                format: DxgiFormat::Nv12,
                active_frame: None,
                frames_decoded: 0,
            },
        );
        Ok(id)
    }

    pub fn begin_frame(&mut self, decoder_id: u32, render_target_id: u32) -> Result<(), D3D11Error> {
        let dec = self
            .decoders
            .get_mut(&decoder_id)
            .ok_or(D3D11Error::ResourceNotFound(decoder_id))?;
        dec.active_frame = Some(render_target_id);
        Ok(())
    }

    pub fn end_frame(&mut self, decoder_id: u32) -> Result<u64, D3D11Error> {
        let dec = self
            .decoders
            .get_mut(&decoder_id)
            .ok_or(D3D11Error::ResourceNotFound(decoder_id))?;
        if dec.active_frame.is_none() {
            return Err(D3D11Error::InvalidArgument("begin_frame not called"));
        }
        dec.active_frame = None;
        dec.frames_decoded += 1;
        Ok(dec.frames_decoded)
    }

    pub fn decoder(&self, decoder_id: u32) -> Option<&Dxva2Decoder> {
        self.decoders.get(&decoder_id)
    }
}

// ---------------------------------------------------------------------------
// D3DCompiler DXBC (`d3dcompiler_47.dll`)
// ---------------------------------------------------------------------------

pub const DXBC_MAGIC: [u8; 4] = *b"DXBC";
pub const FOURCC_SHDR: [u8; 4] = *b"SHDR";
pub const FOURCC_SHEX: [u8; 4] = *b"SHEX";
pub const FOURCC_ISGN: [u8; 4] = *b"ISGN";
pub const FOURCC_OSGN: [u8; 4] = *b"OSGN";
pub const FOURCC_RDEF: [u8; 4] = *b"RDEF";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DxbcError {
    TooShort,
    InvalidMagic,
    SizeMismatch { declared: u32, actual: usize },
    DigestMismatch,
    ChunkOutOfBounds(usize),
    InvalidTargetProfile(String),
    MissingShaderChunk,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxbcChunk {
    pub fourcc: [u8; 4],
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxbcContainer {
    pub version: u32,
    pub digest: [u8; 16],
    pub chunks: Vec<DxbcChunk>,
}

/// Computes a deterministic 16-byte digest over the DXBC payload (`bytes[20..]`).
fn compute_dxbc_digest(payload: &[u8]) -> [u8; 16] {
    let mut h0: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h1: u64 = 0x8422_2325_cbf2_9ce4;
    for (i, &b) in payload.iter().enumerate() {
        h0 ^= b as u64;
        h0 = h0.wrapping_mul(0x0000_0100_0000_01b3);
        h1 ^= (b as u64).wrapping_add((i as u64).wrapping_mul(31));
        h1 = h1.rotate_left(7).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }
    let mut out = [0u8; 16];
    out[..8].copy_from_slice(&h0.to_le_bytes());
    out[8..16].copy_from_slice(&h1.to_le_bytes());
    out
}

impl DxbcContainer {
    pub fn build(chunks: &[DxbcChunk]) -> Vec<u8> {
        let header_size = 32usize;
        let offset_table_size = chunks.len() * 4;
        let mut chunk_offsets = Vec::with_capacity(chunks.len());
        let mut cursor = header_size + offset_table_size;
        for chunk in chunks {
            chunk_offsets.push(cursor as u32);
            cursor += 8 + chunk.data.len();
        }
        let total_size = cursor as u32;

        let mut out = Vec::with_capacity(cursor);
        out.extend_from_slice(&DXBC_MAGIC);
        out.extend_from_slice(&[0u8; 16]); // digest placeholder
        out.extend_from_slice(&1u32.to_le_bytes()); // version = 1
        out.extend_from_slice(&total_size.to_le_bytes());
        out.extend_from_slice(&(chunks.len() as u32).to_le_bytes());
        for off in chunk_offsets {
            out.extend_from_slice(&off.to_le_bytes());
        }
        for chunk in chunks {
            out.extend_from_slice(&chunk.fourcc);
            out.extend_from_slice(&(chunk.data.len() as u32).to_le_bytes());
            out.extend_from_slice(&chunk.data);
        }

        let digest = compute_dxbc_digest(&out[20..]);
        out[4..20].copy_from_slice(&digest);
        out
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, DxbcError> {
        if bytes.len() < 32 {
            return Err(DxbcError::TooShort);
        }
        if bytes[0..4] != DXBC_MAGIC {
            return Err(DxbcError::InvalidMagic);
        }
        let mut digest = [0u8; 16];
        digest.copy_from_slice(&bytes[4..20]);
        let version = u32::from_le_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        let total_size = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
        let chunk_count = u32::from_le_bytes([bytes[28], bytes[29], bytes[30], bytes[31]]) as usize;

        if total_size as usize != bytes.len() {
            return Err(DxbcError::SizeMismatch {
                declared: total_size,
                actual: bytes.len(),
            });
        }
        let expected_digest = compute_dxbc_digest(&bytes[20..]);
        if digest != expected_digest {
            return Err(DxbcError::DigestMismatch);
        }

        let table_end = 32usize
            .checked_add(chunk_count.checked_mul(4).ok_or(DxbcError::TooShort)?)
            .ok_or(DxbcError::TooShort)?;
        if table_end > bytes.len() {
            return Err(DxbcError::TooShort);
        }

        let mut chunks = Vec::with_capacity(chunk_count);
        for i in 0..chunk_count {
            let off_pos = 32 + i * 4;
            let off = u32::from_le_bytes([
                bytes[off_pos],
                bytes[off_pos + 1],
                bytes[off_pos + 2],
                bytes[off_pos + 3],
            ]) as usize;
            if off + 8 > bytes.len() {
                return Err(DxbcError::ChunkOutOfBounds(i));
            }
            let fourcc = [bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]];
            let len = u32::from_le_bytes([
                bytes[off + 4],
                bytes[off + 5],
                bytes[off + 6],
                bytes[off + 7],
            ]) as usize;
            let payload_end = off
                .checked_add(8)
                .and_then(|v| v.checked_add(len))
                .ok_or(DxbcError::ChunkOutOfBounds(i))?;
            if payload_end > bytes.len() {
                return Err(DxbcError::ChunkOutOfBounds(i));
            }
            chunks.push(DxbcChunk {
                fourcc,
                data: bytes[off + 8..payload_end].to_vec(),
            });
        }

        Ok(Self {
            version,
            digest,
            chunks,
        })
    }

    pub fn find_chunk(&self, fourcc: [u8; 4]) -> Option<&DxbcChunk> {
        self.chunks.iter().find(|c| c.fourcc == fourcc)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShaderProgramType {
    Pixel = 0,
    Vertex = 1,
    Geometry = 2,
    Hull = 3,
    Domain = 4,
    Compute = 5,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignatureParameterDesc {
    pub semantic_name: String,
    pub semantic_index: u32,
    pub register: u32,
    pub mask: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConstantBufferDesc {
    pub name: String,
    pub slot: u32,
    pub size_bytes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct D3D11ShaderReflection {
    pub program_type: ShaderProgramType,
    pub major_version: u8,
    pub minor_version: u8,
    pub instruction_count: u32,
    pub input_parameters: Vec<SignatureParameterDesc>,
    pub output_parameters: Vec<SignatureParameterDesc>,
    pub constant_buffers: Vec<ConstantBufferDesc>,
}

/// `d3dcompiler_47.dll` shader compiler and reflector.
#[derive(Debug, Clone, Default)]
pub struct D3DCompilerDxbc;

impl D3DCompilerDxbc {
    pub fn new() -> Self {
        Self
    }

    /// `D3DCompile`: compiles HLSL source into a `DXBC` container containing
    /// `RDEF`, `ISGN`, `OSGN`, and `SHDR` (SM 4.x) or `SHEX` (SM 5.x).
    pub fn d3d_compile(
        &self,
        hlsl_source: &str,
        entry_point: &str,
        target: &str,
    ) -> Result<Vec<u8>, DxbcError> {
        let (prog_type, major, minor) = parse_target_profile(target)?;

        let mut inputs = Vec::new();
        let mut outputs = Vec::new();
        let mut cbuffers = Vec::new();

        for semantic in ["POSITION", "NORMAL", "TEXCOORD", "COLOR"] {
            if hlsl_source.contains(semantic) {
                inputs.push(SignatureParameterDesc {
                    semantic_name: semantic.to_string(),
                    semantic_index: 0,
                    register: inputs.len() as u32,
                    mask: 0x0F,
                });
            }
        }
        if inputs.is_empty() {
            inputs.push(SignatureParameterDesc {
                semantic_name: "POSITION".to_string(),
                semantic_index: 0,
                register: 0,
                mask: 0x0F,
            });
        }

        for semantic in ["SV_Position", "SV_POSITION", "SV_Target", "SV_TARGET", "COLOR"] {
            if hlsl_source.contains(semantic) {
                let norm = semantic.to_ascii_uppercase();
                if !outputs.iter().any(|o: &SignatureParameterDesc| o.semantic_name == norm) {
                    outputs.push(SignatureParameterDesc {
                        semantic_name: norm,
                        semantic_index: 0,
                        register: outputs.len() as u32,
                        mask: 0x0F,
                    });
                }
            }
        }
        if outputs.is_empty() {
            let default_out = match prog_type {
                ShaderProgramType::Pixel => "SV_TARGET",
                _ => "SV_POSITION",
            };
            outputs.push(SignatureParameterDesc {
                semantic_name: default_out.to_string(),
                semantic_index: 0,
                register: 0,
                mask: 0x0F,
            });
        }

        for line in hlsl_source.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("cbuffer ") {
                let name = rest
                    .split(|c: char| c.is_whitespace() || c == ':' || c == '{')
                    .next()
                    .unwrap_or("GlobalCB")
                    .to_string();
                cbuffers.push(ConstantBufferDesc {
                    name,
                    slot: cbuffers.len() as u32,
                    size_bytes: 64,
                });
            }
        }

        let rdef_bytes = encode_rdef_chunk(prog_type, major, minor, entry_point, &cbuffers);
        let isgn_bytes = encode_signature_chunk(&inputs);
        let osgn_bytes = encode_signature_chunk(&outputs);

        let stmt_count = hlsl_source
            .lines()
            .filter(|l| {
                let t = l.trim();
                !t.is_empty() && !t.starts_with("//") && t.contains(';')
            })
            .count()
            .max(1) as u32;
        let shader_bytes = encode_shader_chunk(prog_type, major, minor, stmt_count);
        let shader_fourcc = if major >= 5 { FOURCC_SHEX } else { FOURCC_SHDR };

        let chunks = [
            DxbcChunk {
                fourcc: FOURCC_RDEF,
                data: rdef_bytes,
            },
            DxbcChunk {
                fourcc: FOURCC_ISGN,
                data: isgn_bytes,
            },
            DxbcChunk {
                fourcc: FOURCC_OSGN,
                data: osgn_bytes,
            },
            DxbcChunk {
                fourcc: shader_fourcc,
                data: shader_bytes,
            },
        ];

        Ok(DxbcContainer::build(&chunks))
    }

    /// `D3DReflect`: reflects metadata from a compiled `DXBC` container.
    pub fn d3d_reflect(&self, dxbc_bytes: &[u8]) -> Result<D3D11ShaderReflection, DxbcError> {
        let container = DxbcContainer::parse(dxbc_bytes)?;
        let shader_chunk = container
            .find_chunk(FOURCC_SHEX)
            .or_else(|| container.find_chunk(FOURCC_SHDR))
            .ok_or(DxbcError::MissingShaderChunk)?;

        if shader_chunk.data.len() < 8 {
            return Err(DxbcError::TooShort);
        }
        let version_token = u32::from_le_bytes([
            shader_chunk.data[0],
            shader_chunk.data[1],
            shader_chunk.data[2],
            shader_chunk.data[3],
        ]);
        let dword_count = u32::from_le_bytes([
            shader_chunk.data[4],
            shader_chunk.data[5],
            shader_chunk.data[6],
            shader_chunk.data[7],
        ]);

        let program_type = match (version_token >> 16) & 0xFFFF {
            0 => ShaderProgramType::Pixel,
            1 => ShaderProgramType::Vertex,
            2 => ShaderProgramType::Geometry,
            3 => ShaderProgramType::Hull,
            4 => ShaderProgramType::Domain,
            _ => ShaderProgramType::Compute,
        };
        let major_version = ((version_token >> 4) & 0x0F) as u8;
        let minor_version = (version_token & 0x0F) as u8;
        let instruction_count = dword_count.saturating_sub(2);

        let input_parameters = container
            .find_chunk(FOURCC_ISGN)
            .map(|c| decode_signature_chunk(&c.data))
            .unwrap_or_default();
        let output_parameters = container
            .find_chunk(FOURCC_OSGN)
            .map(|c| decode_signature_chunk(&c.data))
            .unwrap_or_default();
        let constant_buffers = container
            .find_chunk(FOURCC_RDEF)
            .map(|c| decode_rdef_chunk(&c.data))
            .unwrap_or_default();

        Ok(D3D11ShaderReflection {
            program_type,
            major_version,
            minor_version,
            instruction_count,
            input_parameters,
            output_parameters,
            constant_buffers,
        })
    }
}

fn parse_target_profile(target: &str) -> Result<(ShaderProgramType, u8, u8), DxbcError> {
    let parts: Vec<&str> = target.split('_').collect();
    if parts.len() != 3 {
        return Err(DxbcError::InvalidTargetProfile(target.to_string()));
    }
    let prog = match parts[0] {
        "ps" => ShaderProgramType::Pixel,
        "vs" => ShaderProgramType::Vertex,
        "gs" => ShaderProgramType::Geometry,
        "hs" => ShaderProgramType::Hull,
        "ds" => ShaderProgramType::Domain,
        "cs" => ShaderProgramType::Compute,
        _ => return Err(DxbcError::InvalidTargetProfile(target.to_string())),
    };
    let major: u8 = parts[1]
        .parse()
        .map_err(|_| DxbcError::InvalidTargetProfile(target.to_string()))?;
    let minor: u8 = parts[2]
        .parse()
        .map_err(|_| DxbcError::InvalidTargetProfile(target.to_string()))?;
    Ok((prog, major, minor))
}

fn encode_shader_chunk(
    prog_type: ShaderProgramType,
    major: u8,
    minor: u8,
    instruction_count: u32,
) -> Vec<u8> {
    let version_token: u32 =
        ((prog_type as u32) << 16) | (((major as u32) & 0x0F) << 4) | ((minor as u32) & 0x0F);
    let total_dwords = 2 + instruction_count;
    let mut out = Vec::with_capacity(total_dwords as usize * 4);
    out.extend_from_slice(&version_token.to_le_bytes());
    out.extend_from_slice(&total_dwords.to_le_bytes());
    // Emit NOP/RET-style opcode tokens matching SM4/SM5 dword stream.
    for i in 0..instruction_count {
        let opcode: u32 = if i + 1 == instruction_count {
            0x0100_003E // ret (len=1, opcode=0x3E)
        } else {
            0x0100_003A // nop (len=1, opcode=0x3A)
        };
        out.extend_from_slice(&opcode.to_le_bytes());
    }
    out
}

fn encode_signature_chunk(params: &[SignatureParameterDesc]) -> Vec<u8> {
    let header_len = 8 + params.len() * 24;
    let mut names_blob = Vec::new();
    let mut name_offsets = Vec::with_capacity(params.len());
    for p in params {
        name_offsets.push((header_len + names_blob.len()) as u32);
        names_blob.extend_from_slice(p.semantic_name.as_bytes());
        names_blob.push(0);
    }

    let mut out = Vec::with_capacity(header_len + names_blob.len());
    out.extend_from_slice(&(params.len() as u32).to_le_bytes());
    out.extend_from_slice(&8u32.to_le_bytes());
    for (p, name_off) in params.iter().zip(name_offsets) {
        out.extend_from_slice(&name_off.to_le_bytes());
        out.extend_from_slice(&p.semantic_index.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // system value type
        out.extend_from_slice(&3u32.to_le_bytes()); // component type = float32
        out.extend_from_slice(&p.register.to_le_bytes());
        out.push(p.mask);
        out.push(p.mask); // rw_mask
        out.extend_from_slice(&0u16.to_le_bytes());
    }
    out.extend_from_slice(&names_blob);
    out
}

fn decode_signature_chunk(data: &[u8]) -> Vec<SignatureParameterDesc> {
    if data.len() < 8 {
        return Vec::new();
    }
    let count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let base = 8 + i * 24;
        if base + 24 > data.len() {
            break;
        }
        let name_off =
            u32::from_le_bytes([data[base], data[base + 1], data[base + 2], data[base + 3]])
                as usize;
        let semantic_index = u32::from_le_bytes([
            data[base + 4],
            data[base + 5],
            data[base + 6],
            data[base + 7],
        ]);
        let register = u32::from_le_bytes([
            data[base + 16],
            data[base + 17],
            data[base + 18],
            data[base + 19],
        ]);
        let mask = data[base + 20];
        let semantic_name = read_cstr(data, name_off);
        out.push(SignatureParameterDesc {
            semantic_name,
            semantic_index,
            register,
            mask,
        });
    }
    out
}

fn encode_rdef_chunk(
    prog_type: ShaderProgramType,
    major: u8,
    minor: u8,
    creator: &str,
    cbuffers: &[ConstantBufferDesc],
) -> Vec<u8> {
    // Compact RDEF header (28 bytes) + cbuffer entries (12 bytes each) + string table.
    let cb_table_off = 28u32;
    let string_base = 28 + cbuffers.len() * 12;
    let mut strings = Vec::new();
    let creator_off = (string_base + strings.len()) as u32;
    strings.extend_from_slice(creator.as_bytes());
    strings.push(0);

    let mut cb_name_offs = Vec::with_capacity(cbuffers.len());
    for cb in cbuffers {
        cb_name_offs.push((string_base + strings.len()) as u32);
        strings.extend_from_slice(cb.name.as_bytes());
        strings.push(0);
    }

    let target_word: u32 =
        ((prog_type as u32) << 16) | ((major as u32) << 8) | (minor as u32);

    let mut out = Vec::with_capacity(string_base + strings.len());
    out.extend_from_slice(&(cbuffers.len() as u32).to_le_bytes());
    out.extend_from_slice(&cb_table_off.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // bound resources count
    out.extend_from_slice(&0u32.to_le_bytes()); // bound resources offset
    out.extend_from_slice(&target_word.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // flags
    out.extend_from_slice(&creator_off.to_le_bytes());
    for (cb, name_off) in cbuffers.iter().zip(cb_name_offs) {
        out.extend_from_slice(&name_off.to_le_bytes());
        out.extend_from_slice(&cb.slot.to_le_bytes());
        out.extend_from_slice(&cb.size_bytes.to_le_bytes());
    }
    out.extend_from_slice(&strings);
    out
}

fn decode_rdef_chunk(data: &[u8]) -> Vec<ConstantBufferDesc> {
    if data.len() < 28 {
        return Vec::new();
    }
    let cb_count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    let cb_off = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let mut out = Vec::with_capacity(cb_count);
    for i in 0..cb_count {
        let base = cb_off + i * 12;
        if base + 12 > data.len() {
            break;
        }
        let name_off =
            u32::from_le_bytes([data[base], data[base + 1], data[base + 2], data[base + 3]])
                as usize;
        let slot = u32::from_le_bytes([
            data[base + 4],
            data[base + 5],
            data[base + 6],
            data[base + 7],
        ]);
        let size_bytes = u32::from_le_bytes([
            data[base + 8],
            data[base + 9],
            data[base + 10],
            data[base + 11],
        ]);
        out.push(ConstantBufferDesc {
            name: read_cstr(data, name_off),
            slot,
            size_bytes,
        });
    }
    out
}

fn read_cstr(data: &[u8], offset: usize) -> String {
    if offset >= data.len() {
        return String::new();
    }
    let end = data[offset..]
        .iter()
        .position(|&b| b == 0)
        .map(|p| offset + p)
        .unwrap_or(data.len());
    String::from_utf8_lossy(&data[offset..end]).into_owned()
}

// ---------------------------------------------------------------------------
// D3DX9 Math (`d3dx9_43.dll`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3DXVector3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl D3DXVector3 {
    pub const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct D3DXMatrix {
    pub m: [[f32; 4]; 4],
}

/// `d3dx9_43.dll` vector and matrix math routines.
pub struct D3dxMath;

impl D3dxMath {
    /// `D3DXMatrixIdentity`
    pub fn d3dx_matrix_identity() -> D3DXMatrix {
        D3DXMatrix {
            m: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// `D3DXMatrixMultiply`
    pub fn d3dx_matrix_multiply(a: &D3DXMatrix, b: &D3DXMatrix) -> D3DXMatrix {
        let mut out = [[0.0f32; 4]; 4];
        for r in 0..4 {
            for c in 0..4 {
                out[r][c] = a.m[r][0] * b.m[0][c]
                    + a.m[r][1] * b.m[1][c]
                    + a.m[r][2] * b.m[2][c]
                    + a.m[r][3] * b.m[3][c];
            }
        }
        D3DXMatrix { m: out }
    }

    /// `D3DXMatrixPerspectiveFovLH`
    pub fn d3dx_matrix_perspective_fov_lh(
        fovy: f32,
        aspect: f32,
        zn: f32,
        zf: f32,
    ) -> D3DXMatrix {
        let y_scale = 1.0 / (fovy * 0.5).tan();
        let x_scale = y_scale / aspect;
        let q = zf / (zf - zn);
        D3DXMatrix {
            m: [
                [x_scale, 0.0, 0.0, 0.0],
                [0.0, y_scale, 0.0, 0.0],
                [0.0, 0.0, q, 1.0],
                [0.0, 0.0, -zn * q, 0.0],
            ],
        }
    }

    /// `D3DXMatrixLookAtLH`
    pub fn d3dx_matrix_look_at_lh(
        eye: D3DXVector3,
        at: D3DXVector3,
        up: D3DXVector3,
    ) -> D3DXMatrix {
        let zaxis = Self::d3dx_vec3_normalize(D3DXVector3::new(
            at.x - eye.x,
            at.y - eye.y,
            at.z - eye.z,
        ));
        let xaxis = Self::d3dx_vec3_normalize(Self::d3dx_vec3_cross(up, zaxis));
        let yaxis = Self::d3dx_vec3_cross(zaxis, xaxis);

        D3DXMatrix {
            m: [
                [xaxis.x, yaxis.x, zaxis.x, 0.0],
                [xaxis.y, yaxis.y, zaxis.y, 0.0],
                [xaxis.z, yaxis.z, zaxis.z, 0.0],
                [
                    -Self::d3dx_vec3_dot(xaxis, eye),
                    -Self::d3dx_vec3_dot(yaxis, eye),
                    -Self::d3dx_vec3_dot(zaxis, eye),
                    1.0,
                ],
            ],
        }
    }

    /// `D3DXMatrixTranslation`
    pub fn d3dx_matrix_translation(x: f32, y: f32, z: f32) -> D3DXMatrix {
        let mut mat = Self::d3dx_matrix_identity();
        mat.m[3][0] = x;
        mat.m[3][1] = y;
        mat.m[3][2] = z;
        mat
    }

    /// `D3DXMatrixRotationY`
    pub fn d3dx_matrix_rotation_y(angle: f32) -> D3DXMatrix {
        let (s, c) = angle.sin_cos();
        D3DXMatrix {
            m: [
                [c, 0.0, -s, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [s, 0.0, c, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// `D3DXMatrixScaling`
    pub fn d3dx_matrix_scaling(sx: f32, sy: f32, sz: f32) -> D3DXMatrix {
        D3DXMatrix {
            m: [
                [sx, 0.0, 0.0, 0.0],
                [0.0, sy, 0.0, 0.0],
                [0.0, 0.0, sz, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
        }
    }

    /// `D3DXVec3Dot`
    pub fn d3dx_vec3_dot(a: D3DXVector3, b: D3DXVector3) -> f32 {
        a.x * b.x + a.y * b.y + a.z * b.z
    }

    /// `D3DXVec3Cross`
    pub fn d3dx_vec3_cross(a: D3DXVector3, b: D3DXVector3) -> D3DXVector3 {
        D3DXVector3 {
            x: a.y * b.z - a.z * b.y,
            y: a.z * b.x - a.x * b.z,
            z: a.x * b.y - a.y * b.x,
        }
    }

    /// `D3DXVec3Normalize`
    pub fn d3dx_vec3_normalize(v: D3DXVector3) -> D3DXVector3 {
        let len = (v.x * v.x + v.y * v.y + v.z * v.z).sqrt();
        if len <= 1e-8 {
            return D3DXVector3::new(0.0, 0.0, 0.0);
        }
        D3DXVector3::new(v.x / len, v.y / len, v.z / len)
    }

    /// `D3DXVec3TransformCoord`
    pub fn d3dx_vec3_transform_coord(v: D3DXVector3, m: &D3DXMatrix) -> D3DXVector3 {
        let x = v.x * m.m[0][0] + v.y * m.m[1][0] + v.z * m.m[2][0] + m.m[3][0];
        let y = v.x * m.m[0][1] + v.y * m.m[1][1] + v.z * m.m[2][1] + m.m[3][1];
        let z = v.x * m.m[0][2] + v.y * m.m[1][2] + v.z * m.m[2][2] + m.m[3][2];
        let w = v.x * m.m[0][3] + v.y * m.m[1][3] + v.z * m.m[2][3] + m.m[3][3];
        if w.abs() > 1e-8 {
            D3DXVector3::new(x / w, y / w, z / w)
        } else {
            D3DXVector3::new(x, y, z)
        }
    }
}
