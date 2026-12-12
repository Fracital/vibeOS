//! OpenGL 1.1 through 4.6 call frontend (`GlContext`).
//!
//! Lowers fixed-function immediate mode, matrix stacks, display lists, lighting,
//! fog, and alpha test into batched vertex buffers, structured uniform blocks,
//! and synthesized pipeline keys alongside modern programmable GL calls.

use std::collections::BTreeMap;

use crate::ir::{
    BlendFactor, BlendOp, BlendState, BlitFilter, CLEAR_COLOR_BIT, CLEAR_DEPTH_BIT,
    CLEAR_STENCIL_BIT, CompareFunc, DepthStencilState, FixedUniformBlock, IndexFormat,
    MAT4_IDENTITY, Mat4, Topology, VibeGpuOp, VibeGpuStream, mat4_mul,
};
use crate::shader::FixedFunctionKey;

// Primitive topologies
pub const GL_POINTS: u32 = 0x0000;
pub const GL_LINES: u32 = 0x0001;
pub const GL_LINE_STRIP: u32 = 0x0003;
pub const GL_TRIANGLES: u32 = 0x0004;
pub const GL_TRIANGLE_STRIP: u32 = 0x0005;
pub const GL_TRIANGLE_FAN: u32 = 0x0006;
pub const GL_QUADS: u32 = 0x0007;
pub const GL_QUAD_STRIP: u32 = 0x0008;
pub const GL_POLYGON: u32 = 0x0009;

// Matrix modes
pub const GL_MODELVIEW: u32 = 0x1700;
pub const GL_PROJECTION: u32 = 0x1701;
pub const GL_TEXTURE: u32 = 0x1702;

// Capabilities
pub const GL_LIGHTING: u32 = 0x0B50;
pub const GL_FOG: u32 = 0x0B60;
pub const GL_DEPTH_TEST: u32 = 0x0B71;
pub const GL_ALPHA_TEST: u32 = 0x0BC0;
pub const GL_BLEND: u32 = 0x0BE2;
pub const GL_SCISSOR_TEST: u32 = 0x0C11;
pub const GL_TEXTURE_2D: u32 = 0x0DE1;

// Shade model
pub const GL_FLAT: u32 = 0x1D00;
pub const GL_SMOOTH: u32 = 0x1D01;

// Fog parameters
pub const GL_FOG_START: u32 = 0x0B63;
pub const GL_FOG_END: u32 = 0x0B64;
pub const GL_FOG_COLOR: u32 = 0x0B66;

// Light parameters
pub const GL_LIGHT0: u32 = 0x4000;
pub const GL_DIFFUSE: u32 = 0x1201;
pub const GL_POSITION: u32 = 0x1203;

// Comparison functions
pub const GL_NEVER: u32 = 0x0200;
pub const GL_LESS: u32 = 0x0201;
pub const GL_EQUAL: u32 = 0x0202;
pub const GL_LEQUAL: u32 = 0x0203;
pub const GL_GREATER: u32 = 0x0204;
pub const GL_NOTEQUAL: u32 = 0x0205;
pub const GL_GEQUAL: u32 = 0x0206;
pub const GL_ALWAYS: u32 = 0x0207;

// Blend factors
pub const GL_ZERO: u32 = 0;
pub const GL_ONE: u32 = 1;
pub const GL_SRC_COLOR: u32 = 0x0300;
pub const GL_ONE_MINUS_SRC_COLOR: u32 = 0x0301;
pub const GL_SRC_ALPHA: u32 = 0x0302;
pub const GL_ONE_MINUS_SRC_ALPHA: u32 = 0x0303;
pub const GL_DST_ALPHA: u32 = 0x0304;
pub const GL_ONE_MINUS_DST_ALPHA: u32 = 0x0305;
pub const GL_DST_COLOR: u32 = 0x0306;
pub const GL_ONE_MINUS_DST_COLOR: u32 = 0x0307;

// Buffer targets
pub const GL_ARRAY_BUFFER: u32 = 0x8892;
pub const GL_ELEMENT_ARRAY_BUFFER: u32 = 0x8893;

// Index element types
pub const GL_UNSIGNED_SHORT: u32 = 0x1403;
pub const GL_UNSIGNED_INT: u32 = 0x1405;

// Clear / blit bits
pub const GL_DEPTH_BUFFER_BIT: u32 = 0x0000_0100;
pub const GL_STENCIL_BUFFER_BIT: u32 = 0x0000_0400;
pub const GL_COLOR_BUFFER_BIT: u32 = 0x0000_4000;

// Blit filters
pub const GL_NEAREST: u32 = 0x2600;
pub const GL_LINEAR: u32 = 0x2601;

// Display list modes
pub const GL_COMPILE: u32 = 0x1300;
pub const GL_COMPILE_AND_EXECUTE: u32 = 0x1301;

// Texture units
pub const GL_TEXTURE0: u32 = 0x84C0;

/// Reserved vertex buffer ID for lowered immediate-mode geometry.
pub const IMMEDIATE_VB_ID: u32 = 0xFFFF_0001;

/// Interleaved vertex layout produced by fixed-function immediate mode lowering.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FixedVertex {
    pub pos: [f32; 3],
    pub normal: [f32; 3],
    pub uv: [f32; 2],
    pub color: [f32; 4],
}

impl FixedVertex {
    pub const STRIDE: u16 = 48;
}

/// Vertex attribute binding recorded via `glVertexAttribPointer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VertexAttribDesc {
    pub enabled: bool,
    pub buffer_id: u32,
    pub size: u8,
    pub stride: u16,
    pub offset: u32,
}

#[derive(Debug, Clone)]
enum DisplayListCmd {
    Begin(u32),
    Vertex([f32; 3]),
    Normal([f32; 3]),
    TexCoord([f32; 2]),
    Color([f32; 4]),
    End,
    MatrixMode(u32),
    LoadIdentity,
    LoadMatrix(Mat4),
    MultMatrix(Mat4),
    PushMatrix,
    PopMatrix,
    Translate(f32, f32, f32),
    Rotate(f32, f32, f32, f32),
    Scale(f32, f32, f32),
    Enable(u32),
    Disable(u32),
    BindTexture(u32, u32),
}

struct MatrixStack {
    stack: Vec<Mat4>,
}

impl MatrixStack {
    fn new() -> Self {
        Self {
            stack: vec![MAT4_IDENTITY],
        }
    }

    fn top(&self) -> Mat4 {
        *self.stack.last().unwrap_or(&MAT4_IDENTITY)
    }

    fn top_mut(&mut self) -> &mut Mat4 {
        if self.stack.is_empty() {
            self.stack.push(MAT4_IDENTITY);
        }
        self.stack.last_mut().unwrap()
    }

    fn push(&mut self) {
        let m = self.top();
        self.stack.push(m);
    }

    fn pop(&mut self) {
        if self.stack.len() > 1 {
            self.stack.pop();
        }
    }

    fn load_identity(&mut self) {
        *self.top_mut() = MAT4_IDENTITY;
    }

    fn load(&mut self, m: Mat4) {
        *self.top_mut() = m;
    }

    fn mult(&mut self, rhs: &Mat4) {
        let cur = self.top();
        *self.top_mut() = mat4_mul(&cur, rhs);
    }
}

/// Stateful OpenGL 1.1 through 4.6 frontend that emits `VibeGpuStream` commands.
pub struct GlContext {
    stream: VibeGpuStream,

    // Matrix stacks
    matrix_mode: u32,
    modelview: MatrixStack,
    projection: MatrixStack,
    texture: MatrixStack,

    // Fixed-function state
    ff_key: FixedFunctionKey,
    ff_uniforms: FixedUniformBlock,
    blend: BlendState,
    depth_stencil: DepthStencilState,
    clear_color: [f32; 4],
    clear_depth: f32,
    clear_stencil: u8,
    scissor_enabled: bool,
    scissor_rect: [i32; 4],

    // Immediate-mode state
    in_begin: Option<u32>,
    cur_normal: [f32; 3],
    cur_uv: [f32; 2],
    cur_color: [f32; 4],
    staging_verts: Vec<FixedVertex>,
    immediate_vertices: Vec<FixedVertex>,

    // Display lists
    next_list_id: u32,
    display_lists: BTreeMap<u32, Vec<DisplayListCmd>>,
    recording_list: Option<(u32, u32, Vec<DisplayListCmd>)>,

    // Modern GL objects
    next_buffer_id: u32,
    buffers: BTreeMap<u32, Vec<u8>>,
    bound_array_buffer: u32,
    bound_element_buffer: u32,
    vertex_attribs: BTreeMap<u8, VertexAttribDesc>,

    active_program: u32,
    program_uniforms: BTreeMap<u8, Vec<u8>>,

    next_texture_id: u32,
    active_texture_unit: u8,
    bound_textures: [u32; 16],

    next_fb_id: u32,
    bound_framebuffer: u32,

    // Synthesized fixed-function pipelines
    synthesized_pipelines: BTreeMap<u64, FixedFunctionKey>,
}

impl Default for GlContext {
    fn default() -> Self {
        Self::new()
    }
}

impl GlContext {
    pub fn new() -> Self {
        Self {
            stream: VibeGpuStream::new(),
            matrix_mode: GL_MODELVIEW,
            modelview: MatrixStack::new(),
            projection: MatrixStack::new(),
            texture: MatrixStack::new(),
            ff_key: FixedFunctionKey::default(),
            ff_uniforms: FixedUniformBlock::default(),
            blend: BlendState::default(),
            depth_stencil: DepthStencilState::default(),
            clear_color: [0.0, 0.0, 0.0, 1.0],
            clear_depth: 1.0,
            clear_stencil: 0,
            scissor_enabled: false,
            scissor_rect: [0, 0, 0, 0],
            in_begin: None,
            cur_normal: [0.0, 0.0, 1.0],
            cur_uv: [0.0, 0.0],
            cur_color: [1.0, 1.0, 1.0, 1.0],
            staging_verts: Vec::new(),
            immediate_vertices: Vec::new(),
            next_list_id: 1,
            display_lists: BTreeMap::new(),
            recording_list: None,
            next_buffer_id: 1,
            buffers: BTreeMap::new(),
            bound_array_buffer: 0,
            bound_element_buffer: 0,
            vertex_attribs: BTreeMap::new(),
            active_program: 0,
            program_uniforms: BTreeMap::new(),
            next_texture_id: 1,
            active_texture_unit: 0,
            bound_textures: [0; 16],
            next_fb_id: 1,
            bound_framebuffer: 0,
            synthesized_pipelines: BTreeMap::new(),
        }
    }

    /// Takes the accumulated command stream, leaving an empty stream for the next frame.
    pub fn take_stream(&mut self) -> VibeGpuStream {
        core::mem::take(&mut self.stream)
    }

    /// Borrows the accumulated command stream.
    pub fn stream(&self) -> &VibeGpuStream {
        &self.stream
    }

    /// Returns the batched immediate-mode vertices generated during lowering.
    pub fn immediate_vertices(&self) -> &[FixedVertex] {
        &self.immediate_vertices
    }

    /// Clears the immediate-mode vertex buffer (typically at frame start).
    pub fn reset_immediate_vertices(&mut self) {
        self.immediate_vertices.clear();
    }

    /// Returns all synthesized fixed-function pipeline keys indexed by pipeline ID.
    pub fn synthesized_pipelines(&self) -> &BTreeMap<u64, FixedFunctionKey> {
        &self.synthesized_pipelines
    }

    /// Returns the current top matrix of the selected stack (`GL_MODELVIEW`, `GL_PROJECTION`, `GL_TEXTURE`).
    pub fn current_matrix(&self, mode: u32) -> Mat4 {
        match mode {
            GL_PROJECTION => self.projection.top(),
            GL_TEXTURE => self.texture.top(),
            _ => self.modelview.top(),
        }
    }

    /// Returns the currently bound framebuffer ID (0 = default backbuffer).
    pub fn bound_framebuffer(&self) -> u32 {
        self.bound_framebuffer
    }

    /// Returns the raw byte data stored in a GL buffer object.
    pub fn buffer_bytes(&self, id: u32) -> Option<&[u8]> {
        self.buffers.get(&id).map(Vec::as_slice)
    }

    fn active_stack_mut(&mut self) -> &mut MatrixStack {
        match self.matrix_mode {
            GL_PROJECTION => &mut self.projection,
            GL_TEXTURE => &mut self.texture,
            _ => &mut self.modelview,
        }
    }

    fn record_if_compiling(&mut self, cmd: DisplayListCmd) -> bool {
        if let Some((_, mode, ref mut list)) = self.recording_list {
            list.push(cmd);
            return mode == GL_COMPILE;
        }
        false
    }

    // -------------------------------------------------------------------------
    // Viewport, scissor, clear, state
    // -------------------------------------------------------------------------

    pub fn gl_viewport(&mut self, x: i32, y: i32, width: u32, height: u32) {
        self.stream.push(VibeGpuOp::SetViewport {
            x,
            y,
            width,
            height,
            min_depth: 0.0,
            max_depth: 1.0,
        });
    }

    pub fn gl_scissor(&mut self, x: i32, y: i32, width: u32, height: u32) {
        self.scissor_rect = [x, y, width as i32, height as i32];
        self.stream.push(VibeGpuOp::SetScissor {
            enabled: self.scissor_enabled,
            x,
            y,
            width,
            height,
        });
    }

    pub fn gl_clear_color(&mut self, r: f32, g: f32, b: f32, a: f32) {
        self.clear_color = [r, g, b, a];
    }

    pub fn gl_clear_depth(&mut self, depth: f32) {
        self.clear_depth = depth;
    }

    pub fn gl_clear(&mut self, gl_mask: u32) {
        let mut mask = 0u8;
        if gl_mask & GL_COLOR_BUFFER_BIT != 0 {
            mask |= CLEAR_COLOR_BIT;
        }
        if gl_mask & GL_DEPTH_BUFFER_BIT != 0 {
            mask |= CLEAR_DEPTH_BIT;
        }
        if gl_mask & GL_STENCIL_BUFFER_BIT != 0 {
            mask |= CLEAR_STENCIL_BIT;
        }
        self.stream.push(VibeGpuOp::Clear {
            mask,
            color: self.clear_color,
            depth: self.clear_depth,
            stencil: self.clear_stencil,
        });
    }

    pub fn gl_enable(&mut self, cap: u32) {
        if self.record_if_compiling(DisplayListCmd::Enable(cap)) {
            return;
        }
        self.set_cap(cap, true);
    }

    pub fn gl_disable(&mut self, cap: u32) {
        if self.record_if_compiling(DisplayListCmd::Disable(cap)) {
            return;
        }
        self.set_cap(cap, false);
    }

    fn set_cap(&mut self, cap: u32, enabled: bool) {
        match cap {
            GL_DEPTH_TEST => {
                self.depth_stencil.depth_test = enabled;
                self.stream
                    .push(VibeGpuOp::SetDepthStencil(self.depth_stencil));
            }
            GL_BLEND => {
                self.blend.enabled = enabled;
                self.stream.push(VibeGpuOp::SetBlend(self.blend));
            }
            GL_SCISSOR_TEST => {
                self.scissor_enabled = enabled;
                self.stream.push(VibeGpuOp::SetScissor {
                    enabled,
                    x: self.scissor_rect[0],
                    y: self.scissor_rect[1],
                    width: self.scissor_rect[2].max(0) as u32,
                    height: self.scissor_rect[3].max(0) as u32,
                });
            }
            GL_TEXTURE_2D => {
                self.ff_key.textured = enabled;
            }
            GL_LIGHTING => {
                self.ff_key.lighting = enabled;
            }
            GL_FOG => {
                self.ff_key.fog = enabled;
            }
            GL_ALPHA_TEST => {
                self.ff_key.alpha_test = enabled;
            }
            _ => {}
        }
    }

    pub fn gl_blend_func(&mut self, sfactor: u32, dfactor: u32) {
        let src = map_blend_factor(sfactor);
        let dst = map_blend_factor(dfactor);
        self.blend.src_rgb = src;
        self.blend.dst_rgb = dst;
        self.blend.src_alpha = src;
        self.blend.dst_alpha = dst;
        self.blend.op_rgb = BlendOp::Add;
        self.blend.op_alpha = BlendOp::Add;
        self.stream.push(VibeGpuOp::SetBlend(self.blend));
    }

    pub fn gl_depth_func(&mut self, func: u32) {
        self.depth_stencil.depth_func = map_compare_func(func);
        self.stream
            .push(VibeGpuOp::SetDepthStencil(self.depth_stencil));
    }

    pub fn gl_depth_mask(&mut self, write: bool) {
        self.depth_stencil.depth_write = write;
        self.stream
            .push(VibeGpuOp::SetDepthStencil(self.depth_stencil));
    }

    pub fn gl_alpha_func(&mut self, func: u32, reference: f32) {
        self.ff_key.alpha_func = map_compare_func(func);
        self.ff_uniforms.alpha_ref = reference;
    }

    pub fn gl_shade_model(&mut self, mode: u32) {
        self.ff_key.flat_shading = mode == GL_FLAT;
    }

    pub fn gl_fogf(&mut self, pname: u32, param: f32) {
        match pname {
            GL_FOG_START => self.ff_uniforms.fog_start = param,
            GL_FOG_END => self.ff_uniforms.fog_end = param,
            _ => {}
        }
    }

    pub fn gl_fogfv(&mut self, pname: u32, params: [f32; 4]) {
        if pname == GL_FOG_COLOR {
            self.ff_uniforms.fog_color = params;
        }
    }

    pub fn gl_lightfv(&mut self, light: u32, pname: u32, params: [f32; 4]) {
        if light == GL_LIGHT0 {
            match pname {
                GL_POSITION => self.ff_uniforms.light_dir = params,
                GL_DIFFUSE => self.ff_uniforms.light_color = params,
                _ => {}
            }
        }
    }

    // -------------------------------------------------------------------------
    // Matrix stacks
    // -------------------------------------------------------------------------

    pub fn gl_matrix_mode(&mut self, mode: u32) {
        if self.record_if_compiling(DisplayListCmd::MatrixMode(mode)) {
            return;
        }
        self.matrix_mode = mode;
    }

    pub fn gl_load_identity(&mut self) {
        if self.record_if_compiling(DisplayListCmd::LoadIdentity) {
            return;
        }
        self.active_stack_mut().load_identity();
    }

    pub fn gl_load_matrixf(&mut self, m: Mat4) {
        if self.record_if_compiling(DisplayListCmd::LoadMatrix(m)) {
            return;
        }
        self.active_stack_mut().load(m);
    }

    pub fn gl_mult_matrixf(&mut self, m: Mat4) {
        if self.record_if_compiling(DisplayListCmd::MultMatrix(m)) {
            return;
        }
        self.active_stack_mut().mult(&m);
    }

    pub fn gl_push_matrix(&mut self) {
        if self.record_if_compiling(DisplayListCmd::PushMatrix) {
            return;
        }
        self.active_stack_mut().push();
    }

    pub fn gl_pop_matrix(&mut self) {
        if self.record_if_compiling(DisplayListCmd::PopMatrix) {
            return;
        }
        self.active_stack_mut().pop();
    }

    pub fn gl_translatef(&mut self, x: f32, y: f32, z: f32) {
        if self.record_if_compiling(DisplayListCmd::Translate(x, y, z)) {
            return;
        }
        let t: Mat4 = [
            1.0, 0.0, 0.0, 0.0,
            0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            x, y, z, 1.0,
        ];
        self.active_stack_mut().mult(&t);
    }

    pub fn gl_scalef(&mut self, x: f32, y: f32, z: f32) {
        if self.record_if_compiling(DisplayListCmd::Scale(x, y, z)) {
            return;
        }
        let s: Mat4 = [
            x, 0.0, 0.0, 0.0,
            0.0, y, 0.0, 0.0,
            0.0, 0.0, z, 0.0,
            0.0, 0.0, 0.0, 1.0,
        ];
        self.active_stack_mut().mult(&s);
    }

    pub fn gl_rotatef(&mut self, angle_deg: f32, x: f32, y: f32, z: f32) {
        if self.record_if_compiling(DisplayListCmd::Rotate(angle_deg, x, y, z)) {
            return;
        }
        let len = (x * x + y * y + z * z).sqrt();
        if len == 0.0 {
            return;
        }
        let (nx, ny, nz) = (x / len, y / len, z / len);
        let rad = angle_deg.to_radians();
        let (s, c) = rad.sin_cos();
        let t = 1.0 - c;
        let r: Mat4 = [
            nx * nx * t + c,      ny * nx * t + nz * s, nz * nx * t - ny * s, 0.0,
            nx * ny * t - nz * s, ny * ny * t + c,      nz * ny * t + nx * s, 0.0,
            nx * nz * t + ny * s, ny * nz * t - nx * s, nz * nz * t + c,      0.0,
            0.0,                  0.0,                  0.0,                  1.0,
        ];
        self.active_stack_mut().mult(&r);
    }

    pub fn gl_ortho(
        &mut self,
        left: f32,
        right: f32,
        bottom: f32,
        top: f32,
        near: f32,
        far: f32,
    ) {
        let rl = right - left;
        let tb = top - bottom;
        let fn_ = far - near;
        if rl == 0.0 || tb == 0.0 || fn_ == 0.0 {
            return;
        }
        let m: Mat4 = [
            2.0 / rl, 0.0, 0.0, 0.0,
            0.0, 2.0 / tb, 0.0, 0.0,
            0.0, 0.0, -2.0 / fn_, 0.0,
            -(right + left) / rl, -(top + bottom) / tb, -(far + near) / fn_, 1.0,
        ];
        self.gl_mult_matrixf(m);
    }

    pub fn gl_frustum(
        &mut self,
        left: f32,
        right: f32,
        bottom: f32,
        top: f32,
        near: f32,
        far: f32,
    ) {
        let rl = right - left;
        let tb = top - bottom;
        let fn_ = far - near;
        if rl == 0.0 || tb == 0.0 || fn_ == 0.0 {
            return;
        }
        let m: Mat4 = [
            2.0 * near / rl, 0.0, 0.0, 0.0,
            0.0, 2.0 * near / tb, 0.0, 0.0,
            (right + left) / rl, (top + bottom) / tb, -(far + near) / fn_, -1.0,
            0.0, 0.0, -2.0 * far * near / fn_, 0.0,
        ];
        self.gl_mult_matrixf(m);
    }

    // -------------------------------------------------------------------------
    // Immediate mode (GL 1.1) -> batched VB + uniform block + synthesized pipeline
    // -------------------------------------------------------------------------

    pub fn gl_begin(&mut self, mode: u32) {
        if self.record_if_compiling(DisplayListCmd::Begin(mode)) {
            return;
        }
        self.in_begin = Some(mode);
        self.staging_verts.clear();
    }

    pub fn gl_normal3f(&mut self, x: f32, y: f32, z: f32) {
        if self.record_if_compiling(DisplayListCmd::Normal([x, y, z])) {
            return;
        }
        self.cur_normal = [x, y, z];
    }

    pub fn gl_tex_coord2f(&mut self, u: f32, v: f32) {
        if self.record_if_compiling(DisplayListCmd::TexCoord([u, v])) {
            return;
        }
        self.cur_uv = [u, v];
    }

    pub fn gl_color3f(&mut self, r: f32, g: f32, b: f32) {
        self.gl_color4f(r, g, b, 1.0);
    }

    pub fn gl_color4f(&mut self, r: f32, g: f32, b: f32, a: f32) {
        if self.record_if_compiling(DisplayListCmd::Color([r, g, b, a])) {
            return;
        }
        self.cur_color = [r, g, b, a];
    }

    pub fn gl_vertex2f(&mut self, x: f32, y: f32) {
        self.gl_vertex3f(x, y, 0.0);
    }

    pub fn gl_vertex3f(&mut self, x: f32, y: f32, z: f32) {
        if self.record_if_compiling(DisplayListCmd::Vertex([x, y, z])) {
            return;
        }
        if self.in_begin.is_some() {
            self.staging_verts.push(FixedVertex {
                pos: [x, y, z],
                normal: self.cur_normal,
                uv: self.cur_uv,
                color: self.cur_color,
            });
        }
    }

    pub fn gl_vertex4f(&mut self, x: f32, y: f32, z: f32, w: f32) {
        let inv_w = if w != 0.0 { 1.0 / w } else { 1.0 };
        self.gl_vertex3f(x * inv_w, y * inv_w, z * inv_w);
    }

    pub fn gl_end(&mut self) {
        if self.record_if_compiling(DisplayListCmd::End) {
            return;
        }
        let Some(mode) = self.in_begin.take() else {
            return;
        };
        if self.staging_verts.is_empty() {
            return;
        }

        let first_vertex = self.immediate_vertices.len() as u32;
        let topology = match mode {
            GL_POINTS => {
                self.immediate_vertices.extend_from_slice(&self.staging_verts);
                Topology::Points
            }
            GL_LINES => {
                self.immediate_vertices.extend_from_slice(&self.staging_verts);
                Topology::Lines
            }
            GL_LINE_STRIP => {
                self.immediate_vertices.extend_from_slice(&self.staging_verts);
                Topology::LineStrip
            }
            GL_TRIANGLES => {
                self.immediate_vertices.extend_from_slice(&self.staging_verts);
                Topology::Triangles
            }
            GL_TRIANGLE_STRIP => {
                self.immediate_vertices.extend_from_slice(&self.staging_verts);
                Topology::TriangleStrip
            }
            GL_TRIANGLE_FAN | GL_POLYGON => {
                // Triangulate fan/polygon into triangle list for coalescing.
                if self.staging_verts.len() >= 3 {
                    let v0 = self.staging_verts[0];
                    for i in 1..self.staging_verts.len() - 1 {
                        self.immediate_vertices.push(v0);
                        self.immediate_vertices.push(self.staging_verts[i]);
                        self.immediate_vertices.push(self.staging_verts[i + 1]);
                    }
                }
                Topology::Triangles
            }
            GL_QUADS => {
                // Lower each quad (v0, v1, v2, v3) into two triangles (0,1,2) and (0,2,3).
                for quad in self.staging_verts.chunks_exact(4) {
                    self.immediate_vertices.push(quad[0]);
                    self.immediate_vertices.push(quad[1]);
                    self.immediate_vertices.push(quad[2]);
                    self.immediate_vertices.push(quad[0]);
                    self.immediate_vertices.push(quad[2]);
                    self.immediate_vertices.push(quad[3]);
                }
                Topology::Triangles
            }
            GL_QUAD_STRIP => {
                if self.staging_verts.len() >= 4 {
                    let pairs = self.staging_verts.len() / 2;
                    for i in 0..pairs - 1 {
                        let a = self.staging_verts[i * 2];
                        let b = self.staging_verts[i * 2 + 1];
                        let c = self.staging_verts[(i + 1) * 2];
                        let d = self.staging_verts[(i + 1) * 2 + 1];
                        self.immediate_vertices.push(a);
                        self.immediate_vertices.push(b);
                        self.immediate_vertices.push(d);
                        self.immediate_vertices.push(a);
                        self.immediate_vertices.push(d);
                        self.immediate_vertices.push(c);
                    }
                }
                Topology::Triangles
            }
            _ => {
                self.immediate_vertices.extend_from_slice(&self.staging_verts);
                Topology::Triangles
            }
        };

        let vertex_count = (self.immediate_vertices.len() as u32) - first_vertex;
        self.staging_verts.clear();
        if vertex_count == 0 {
            return;
        }

        // Synthesize pipeline key + uniform block (MVP left unfolded for optimizer Pass 4).
        let pipeline_id = self.ff_key.pipeline_id();
        self.synthesized_pipelines.insert(pipeline_id, self.ff_key);

        let mut ubo = self.ff_uniforms.clone();
        ubo.mvp_folded = false;
        ubo.projection = self.projection.top();
        ubo.modelview = self.modelview.top();
        ubo.texture_matrix = self.texture.top();
        ubo.mvp = MAT4_IDENTITY;

        self.stream.push(VibeGpuOp::SetPipeline { pipeline_id });
        self.stream.push(VibeGpuOp::SetUniformBlock {
            slot: 0,
            data: ubo.encode(),
        });
        if self.ff_key.textured {
            self.stream.push(VibeGpuOp::BindTexture {
                unit: 0,
                texture_id: self.bound_textures[0],
                sampler_id: 0,
            });
        }
        self.stream.push(VibeGpuOp::BindVertexBuffer {
            slot: 0,
            buffer_id: IMMEDIATE_VB_ID,
            offset: 0,
            stride: FixedVertex::STRIDE,
        });
        self.stream.push(VibeGpuOp::Draw {
            topology,
            first_vertex,
            vertex_count,
        });
    }

    // -------------------------------------------------------------------------
    // Display lists
    // -------------------------------------------------------------------------

    pub fn gl_gen_lists(&mut self, range: u32) -> u32 {
        let base = self.next_list_id;
        self.next_list_id = self.next_list_id.saturating_add(range.max(1));
        base
    }

    pub fn gl_new_list(&mut self, list: u32, mode: u32) {
        self.recording_list = Some((list, mode, Vec::new()));
    }

    pub fn gl_end_list(&mut self) {
        if let Some((id, _, cmds)) = self.recording_list.take() {
            self.display_lists.insert(id, cmds);
        }
    }

    pub fn gl_call_list(&mut self, list: u32) {
        let Some(cmds) = self.display_lists.get(&list).cloned() else {
            return;
        };
        for cmd in cmds {
            match cmd {
                DisplayListCmd::Begin(m) => self.gl_begin(m),
                DisplayListCmd::Vertex([x, y, z]) => self.gl_vertex3f(x, y, z),
                DisplayListCmd::Normal([x, y, z]) => self.gl_normal3f(x, y, z),
                DisplayListCmd::TexCoord([u, v]) => self.gl_tex_coord2f(u, v),
                DisplayListCmd::Color([r, g, b, a]) => self.gl_color4f(r, g, b, a),
                DisplayListCmd::End => self.gl_end(),
                DisplayListCmd::MatrixMode(m) => self.gl_matrix_mode(m),
                DisplayListCmd::LoadIdentity => self.gl_load_identity(),
                DisplayListCmd::LoadMatrix(m) => self.gl_load_matrixf(m),
                DisplayListCmd::MultMatrix(m) => self.gl_mult_matrixf(m),
                DisplayListCmd::PushMatrix => self.gl_push_matrix(),
                DisplayListCmd::PopMatrix => self.gl_pop_matrix(),
                DisplayListCmd::Translate(x, y, z) => self.gl_translatef(x, y, z),
                DisplayListCmd::Rotate(a, x, y, z) => self.gl_rotatef(a, x, y, z),
                DisplayListCmd::Scale(x, y, z) => self.gl_scalef(x, y, z),
                DisplayListCmd::Enable(c) => self.gl_enable(c),
                DisplayListCmd::Disable(c) => self.gl_disable(c),
                DisplayListCmd::BindTexture(t, id) => self.gl_bind_texture(t, id),
            }
        }
    }

    pub fn gl_delete_lists(&mut self, list: u32, range: u32) {
        for id in list..list.saturating_add(range) {
            self.display_lists.remove(&id);
        }
    }

    // -------------------------------------------------------------------------
    // Modern GL (2.0 - 4.6)
    // -------------------------------------------------------------------------

    pub fn gl_gen_buffers(&mut self, count: usize) -> Vec<u32> {
        let mut ids = Vec::with_capacity(count);
        for _ in 0..count {
            let id = self.next_buffer_id;
            self.next_buffer_id += 1;
            self.buffers.insert(id, Vec::new());
            ids.push(id);
        }
        ids
    }

    pub fn gl_bind_buffer(&mut self, target: u32, buffer: u32) {
        match target {
            GL_ARRAY_BUFFER => self.bound_array_buffer = buffer,
            GL_ELEMENT_ARRAY_BUFFER => self.bound_element_buffer = buffer,
            _ => {}
        }
    }

    pub fn gl_buffer_data(&mut self, target: u32, data: &[u8]) {
        let id = match target {
            GL_ARRAY_BUFFER => self.bound_array_buffer,
            GL_ELEMENT_ARRAY_BUFFER => self.bound_element_buffer,
            _ => 0,
        };
        if id != 0 {
            self.buffers.insert(id, data.to_vec());
        }
    }

    pub fn gl_delete_buffers(&mut self, ids: &[u32]) {
        for &id in ids {
            self.buffers.remove(&id);
            if self.bound_array_buffer == id {
                self.bound_array_buffer = 0;
            }
            if self.bound_element_buffer == id {
                self.bound_element_buffer = 0;
            }
        }
    }

    pub fn gl_vertex_attrib_pointer(
        &mut self,
        index: u8,
        size: u8,
        stride: u16,
        offset: u32,
    ) {
        let entry = self
            .vertex_attribs
            .entry(index)
            .or_insert(VertexAttribDesc {
                enabled: false,
                buffer_id: 0,
                size,
                stride,
                offset,
            });
        entry.buffer_id = self.bound_array_buffer;
        entry.size = size;
        entry.stride = stride;
        entry.offset = offset;
    }

    pub fn gl_enable_vertex_attrib_array(&mut self, index: u8) {
        let entry = self
            .vertex_attribs
            .entry(index)
            .or_insert(VertexAttribDesc {
                enabled: true,
                buffer_id: self.bound_array_buffer,
                size: 4,
                stride: 0,
                offset: 0,
            });
        entry.enabled = true;
    }

    pub fn gl_disable_vertex_attrib_array(&mut self, index: u8) {
        if let Some(entry) = self.vertex_attribs.get_mut(&index) {
            entry.enabled = false;
        }
    }

    pub fn gl_use_program(&mut self, program: u32) {
        self.active_program = program;
        self.stream.push(VibeGpuOp::SetPipeline {
            pipeline_id: program as u64,
        });
    }

    pub fn gl_uniform_matrix4fv(&mut self, slot: u8, mat: &Mat4) {
        let mut data = Vec::with_capacity(64);
        for &v in mat {
            data.extend_from_slice(&v.to_le_bytes());
        }
        self.program_uniforms.insert(slot, data.clone());
        self.stream.push(VibeGpuOp::SetUniformBlock { slot, data });
    }

    pub fn gl_uniform4fv(&mut self, slot: u8, v: [f32; 4]) {
        let mut data = Vec::with_capacity(16);
        for c in v {
            data.extend_from_slice(&c.to_le_bytes());
        }
        self.program_uniforms.insert(slot, data.clone());
        self.stream.push(VibeGpuOp::SetUniformBlock { slot, data });
    }

    pub fn gl_uniform1f(&mut self, slot: u8, v: f32) {
        let data = v.to_le_bytes().to_vec();
        self.program_uniforms.insert(slot, data.clone());
        self.stream.push(VibeGpuOp::SetUniformBlock { slot, data });
    }

    pub fn gl_gen_textures(&mut self, count: usize) -> Vec<u32> {
        let mut ids = Vec::with_capacity(count);
        for _ in 0..count {
            let id = self.next_texture_id;
            self.next_texture_id += 1;
            ids.push(id);
        }
        ids
    }

    pub fn gl_active_texture(&mut self, texture_unit: u32) {
        let unit = texture_unit.saturating_sub(GL_TEXTURE0) as u8;
        self.active_texture_unit = unit.min(15);
    }

    pub fn gl_bind_texture(&mut self, target: u32, texture: u32) {
        if self.record_if_compiling(DisplayListCmd::BindTexture(target, texture)) {
            return;
        }
        let unit = self.active_texture_unit;
        self.bound_textures[unit as usize] = texture;
        self.stream.push(VibeGpuOp::BindTexture {
            unit,
            texture_id: texture,
            sampler_id: 0,
        });
    }

    pub fn gl_gen_framebuffers(&mut self, count: usize) -> Vec<u32> {
        let mut ids = Vec::with_capacity(count);
        for _ in 0..count {
            let id = self.next_fb_id;
            self.next_fb_id += 1;
            ids.push(id);
        }
        ids
    }

    pub fn gl_bind_framebuffer(&mut self, framebuffer: u32) {
        self.bound_framebuffer = framebuffer;
    }

    pub fn gl_blit_framebuffer(
        &mut self,
        src_fb: u32,
        dst_fb: u32,
        src_rect: [i32; 4],
        dst_rect: [i32; 4],
        gl_mask: u32,
        filter: u32,
    ) {
        let mut mask = 0u8;
        if gl_mask & GL_COLOR_BUFFER_BIT != 0 {
            mask |= CLEAR_COLOR_BIT;
        }
        if gl_mask & GL_DEPTH_BUFFER_BIT != 0 {
            mask |= CLEAR_DEPTH_BIT;
        }
        if gl_mask & GL_STENCIL_BUFFER_BIT != 0 {
            mask |= CLEAR_STENCIL_BIT;
        }
        let blit_filter = if filter == GL_LINEAR {
            BlitFilter::Linear
        } else {
            BlitFilter::Nearest
        };
        self.stream.push(VibeGpuOp::Blit {
            src_fb,
            dst_fb,
            src_rect,
            dst_rect,
            mask,
            filter: blit_filter,
        });
    }

    fn emit_enabled_vertex_buffers(&mut self) {
        let mut bound = Vec::new();
        for (&slot, desc) in &self.vertex_attribs {
            if desc.enabled && desc.buffer_id != 0 {
                bound.push((slot, desc.buffer_id, desc.offset, desc.stride));
            }
        }
        for (slot, buffer_id, offset, stride) in bound {
            self.stream.push(VibeGpuOp::BindVertexBuffer {
                slot,
                buffer_id,
                offset,
                stride,
            });
        }
    }

    pub fn gl_draw_arrays(&mut self, mode: u32, first: u32, count: u32) {
        self.emit_enabled_vertex_buffers();
        self.stream.push(VibeGpuOp::Draw {
            topology: map_topology(mode),
            first_vertex: first,
            vertex_count: count,
        });
    }

    pub fn gl_draw_elements(
        &mut self,
        mode: u32,
        count: u32,
        index_type: u32,
        offset_bytes: u32,
    ) {
        self.emit_enabled_vertex_buffers();
        let format = if index_type == GL_UNSIGNED_INT {
            IndexFormat::Uint32
        } else {
            IndexFormat::Uint16
        };
        self.stream.push(VibeGpuOp::BindIndexBuffer {
            buffer_id: self.bound_element_buffer,
            offset: offset_bytes,
            format,
        });
        self.stream.push(VibeGpuOp::DrawIndexed {
            topology: map_topology(mode),
            index_count: count,
            first_index: 0,
            base_vertex: 0,
        });
    }

    pub fn gl_draw_arrays_instanced(
        &mut self,
        mode: u32,
        first: u32,
        count: u32,
        instance_count: u32,
    ) {
        self.emit_enabled_vertex_buffers();
        self.stream.push(VibeGpuOp::DrawInstanced {
            topology: map_topology(mode),
            first_vertex: first,
            vertex_count: count,
            instance_count,
            first_instance: 0,
        });
    }

    pub fn gl_memory_barrier(&mut self, flags: u32) {
        self.stream.push(VibeGpuOp::Barrier { flags });
    }
}

fn map_topology(mode: u32) -> Topology {
    match mode {
        GL_POINTS => Topology::Points,
        GL_LINES => Topology::Lines,
        GL_LINE_STRIP => Topology::LineStrip,
        GL_TRIANGLE_STRIP => Topology::TriangleStrip,
        GL_TRIANGLE_FAN => Topology::TriangleFan,
        _ => Topology::Triangles,
    }
}

fn map_compare_func(func: u32) -> CompareFunc {
    match func {
        GL_NEVER => CompareFunc::Never,
        GL_LESS => CompareFunc::Less,
        GL_EQUAL => CompareFunc::Equal,
        GL_LEQUAL => CompareFunc::LessEqual,
        GL_GREATER => CompareFunc::Greater,
        GL_NOTEQUAL => CompareFunc::NotEqual,
        GL_GEQUAL => CompareFunc::GreaterEqual,
        _ => CompareFunc::Always,
    }
}

fn map_blend_factor(f: u32) -> BlendFactor {
    match f {
        GL_ZERO => BlendFactor::Zero,
        GL_SRC_COLOR => BlendFactor::SrcColor,
        GL_ONE_MINUS_SRC_COLOR => BlendFactor::OneMinusSrcColor,
        GL_DST_COLOR => BlendFactor::DstColor,
        GL_ONE_MINUS_DST_COLOR => BlendFactor::OneMinusDstColor,
        GL_SRC_ALPHA => BlendFactor::SrcAlpha,
        GL_ONE_MINUS_SRC_ALPHA => BlendFactor::OneMinusSrcAlpha,
        GL_DST_ALPHA => BlendFactor::DstAlpha,
        GL_ONE_MINUS_DST_ALPHA => BlendFactor::OneMinusDstAlpha,
        _ => BlendFactor::One,
    }
}
