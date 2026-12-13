//! Unified Direct3D 9/11/12 + DXGI (`DirectXDevice`) and OpenGL32 (`OpenGlContext`)
//! state machines backed by the software `RenderTarget` and 3D rasterizer.

use super::alloc::collections::BTreeMap;
use super::alloc::vec;
use super::alloc::vec::Vec;

use super::raster3d::{
    BlendFactor, BlendMode, CullMode, DepthFunc, PipelineState, Texture2D, Vertex,
    draw_indexed_triangles, draw_triangle, draw_triangles,
};
use super::{Mat4, PI, RenderTarget, ScissorRect, Vec2, Vec3, Vec4, Viewport, vec4_to_rgba};

// ---------------------------------------------------------------------------
// DirectXDevice (D3D9 / D3D11 / D3D12 + DXGI SwapChain)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimitiveTopology {
    TriangleList,
    TriangleStrip,
    TriangleFan,
}

#[derive(Debug, Clone)]
pub struct DirectXDevice {
    backbuffer: RenderTarget,
    frontbuffer: RenderTarget,
    vertex_buffers: BTreeMap<u32, Vec<Vertex>>,
    index_buffer: Vec<u32>,
    textures: BTreeMap<u32, Texture2D>,
    pipeline: PipelineState,
    topology: PrimitiveTopology,
    active_vb_slot: u32,
    active_tex_slot: u32,
    present_count: u64,
}

impl DirectXDevice {
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            backbuffer: RenderTarget::new(width, height),
            frontbuffer: RenderTarget::new(width, height),
            vertex_buffers: BTreeMap::new(),
            index_buffer: Vec::new(),
            textures: BTreeMap::new(),
            pipeline: PipelineState::default(),
            topology: PrimitiveTopology::TriangleList,
            active_vb_slot: 0,
            active_tex_slot: 0,
            present_count: 0,
        }
    }

    pub fn backbuffer(&self) -> &RenderTarget {
        &self.backbuffer
    }

    pub fn backbuffer_mut(&mut self) -> &mut RenderTarget {
        &mut self.backbuffer
    }

    pub fn frontbuffer(&self) -> &RenderTarget {
        &self.frontbuffer
    }

    pub fn present_count(&self) -> u64 {
        self.present_count
    }

    pub fn set_topology(&mut self, topology: PrimitiveTopology) {
        self.topology = topology;
    }

    pub fn set_pipeline_state(&mut self, state: PipelineState) {
        self.pipeline = state;
    }

    pub fn pipeline_state(&self) -> &PipelineState {
        &self.pipeline
    }

    pub fn pipeline_state_mut(&mut self) -> &mut PipelineState {
        &mut self.pipeline
    }

    pub fn set_viewport(&mut self, vp: Viewport) {
        self.backbuffer.set_viewport(vp);
    }

    pub fn set_scissor_rect(&mut self, rect: Option<ScissorRect>) {
        self.backbuffer.set_scissor(rect);
    }

    pub fn clear_render_target(&mut self, color: [f32; 4]) {
        let rgba = vec4_to_rgba(Vec4::new(color[0], color[1], color[2], color[3]));
        self.backbuffer.clear_color(rgba);
    }

    pub fn clear_depth(&mut self, depth: f32) {
        self.backbuffer.clear_depth(depth);
    }

    pub fn set_vertex_buffer(&mut self, slot: u32, vertices: Vec<Vertex>) {
        self.active_vb_slot = slot;
        self.vertex_buffers.insert(slot, vertices);
    }

    pub fn set_index_buffer(&mut self, indices: Vec<u32>) {
        self.index_buffer = indices;
    }

    pub fn set_texture(&mut self, slot: u32, texture: Texture2D) {
        self.active_tex_slot = slot;
        self.textures.insert(slot, texture);
        self.pipeline.use_texture = true;
    }

    pub fn clear_texture(&mut self, slot: u32) {
        self.textures.remove(&slot);
        if self.active_tex_slot == slot {
            self.pipeline.use_texture = false;
        }
    }

    pub fn draw(&mut self, vertex_count: u32, start_vertex: u32) {
        let Some(vb) = self.vertex_buffers.get(&self.active_vb_slot) else {
            return;
        };
        let start = start_vertex as usize;
        let end = start.saturating_add(vertex_count as usize).min(vb.len());
        if end <= start {
            return;
        }
        let slice = &vb[start..end];
        let tex = self.textures.get(&self.active_tex_slot);

        match self.topology {
            PrimitiveTopology::TriangleList => {
                draw_triangles(&mut self.backbuffer, &self.pipeline, tex, slice);
            }
            PrimitiveTopology::TriangleStrip => {
                for i in 0..slice.len().saturating_sub(2) {
                    let tri = if i % 2 == 0 {
                        [slice[i], slice[i + 1], slice[i + 2]]
                    } else {
                        [slice[i + 1], slice[i], slice[i + 2]]
                    };
                    draw_triangle(&mut self.backbuffer, &self.pipeline, tex, &tri);
                }
            }
            PrimitiveTopology::TriangleFan => {
                for i in 1..slice.len().saturating_sub(1) {
                    let tri = [slice[0], slice[i], slice[i + 1]];
                    draw_triangle(&mut self.backbuffer, &self.pipeline, tex, &tri);
                }
            }
        }
    }

    pub fn draw_indexed(&mut self, index_count: u32, start_index: u32, base_vertex: i32) {
        let Some(vb) = self.vertex_buffers.get(&self.active_vb_slot) else {
            return;
        };
        let start = start_index as usize;
        let end = start.saturating_add(index_count as usize).min(self.index_buffer.len());
        if end <= start {
            return;
        }
        let indices = &self.index_buffer[start..end];
        let tex = self.textures.get(&self.active_tex_slot);

        match self.topology {
            PrimitiveTopology::TriangleList => {
                draw_indexed_triangles(
                    &mut self.backbuffer,
                    &self.pipeline,
                    tex,
                    vb,
                    indices,
                    base_vertex,
                );
            }
            PrimitiveTopology::TriangleStrip => {
                for i in 0..indices.len().saturating_sub(2) {
                    let i0 = (indices[i] as i32).wrapping_add(base_vertex) as usize;
                    let i1 = (indices[i + 1] as i32).wrapping_add(base_vertex) as usize;
                    let i2 = (indices[i + 2] as i32).wrapping_add(base_vertex) as usize;
                    if i0 < vb.len() && i1 < vb.len() && i2 < vb.len() {
                        let tri = if i % 2 == 0 {
                            [vb[i0], vb[i1], vb[i2]]
                        } else {
                            [vb[i1], vb[i0], vb[i2]]
                        };
                        draw_triangle(&mut self.backbuffer, &self.pipeline, tex, &tri);
                    }
                }
            }
            PrimitiveTopology::TriangleFan => {
                if indices.len() < 3 {
                    return;
                }
                let i0 = (indices[0] as i32).wrapping_add(base_vertex) as usize;
                if i0 >= vb.len() {
                    return;
                }
                for i in 1..indices.len().saturating_sub(1) {
                    let i1 = (indices[i] as i32).wrapping_add(base_vertex) as usize;
                    let i2 = (indices[i + 1] as i32).wrapping_add(base_vertex) as usize;
                    if i1 < vb.len() && i2 < vb.len() {
                        draw_triangle(&mut self.backbuffer, &self.pipeline, tex, &[vb[i0], vb[i1], vb[i2]]);
                    }
                }
            }
        }
    }

    /// DXGI `Present`: copies the backbuffer into the frontbuffer and returns the
    /// presented RGBA32 pixel slice.
    pub fn present(&mut self) -> &[u32] {
        if self.frontbuffer.width != self.backbuffer.width
            || self.frontbuffer.height != self.backbuffer.height
        {
            self.frontbuffer.resize(self.backbuffer.width, self.backbuffer.height);
        }
        self.frontbuffer.color.copy_from_slice(&self.backbuffer.color);
        self.present_count += 1;
        &self.frontbuffer.color
    }

    // Direct3D/DXGI PascalCase method aliases for direct API parity.
    #[allow(non_snake_case)]
    pub fn SetVertexBuffer(&mut self, slot: u32, vertices: Vec<Vertex>) {
        self.set_vertex_buffer(slot, vertices);
    }

    #[allow(non_snake_case)]
    pub fn SetIndexBuffer(&mut self, indices: Vec<u32>) {
        self.set_index_buffer(indices);
    }

    #[allow(non_snake_case)]
    pub fn SetTexture(&mut self, slot: u32, texture: Texture2D) {
        self.set_texture(slot, texture);
    }

    #[allow(non_snake_case)]
    pub fn Draw(&mut self, vertex_count: u32, start_vertex: u32) {
        self.draw(vertex_count, start_vertex);
    }

    #[allow(non_snake_case)]
    pub fn DrawIndexed(&mut self, index_count: u32, start_index: u32, base_vertex: i32) {
        self.draw_indexed(index_count, start_index, base_vertex);
    }

    #[allow(non_snake_case)]
    pub fn Present(&mut self) -> &[u32] {
        self.present()
    }
}

// ---------------------------------------------------------------------------
// OpenGlContext (OpenGL32 immediate-mode & matrix stack state machine)
// ---------------------------------------------------------------------------

pub const GL_POINTS: u32 = 0x0000;
pub const GL_LINES: u32 = 0x0001;
pub const GL_TRIANGLES: u32 = 0x0004;
pub const GL_TRIANGLE_STRIP: u32 = 0x0005;
pub const GL_TRIANGLE_FAN: u32 = 0x0006;
pub const GL_QUADS: u32 = 0x0007;

pub const GL_NEVER: u32 = 0x0200;
pub const GL_LESS: u32 = 0x0201;
pub const GL_EQUAL: u32 = 0x0202;
pub const GL_LEQUAL: u32 = 0x0203;
pub const GL_GREATER: u32 = 0x0204;
pub const GL_NOTEQUAL: u32 = 0x0205;
pub const GL_GEQUAL: u32 = 0x0206;
pub const GL_ALWAYS: u32 = 0x0207;

pub const GL_ZERO: u32 = 0;
pub const GL_ONE: u32 = 1;
pub const GL_SRC_ALPHA: u32 = 0x0302;
pub const GL_ONE_MINUS_SRC_ALPHA: u32 = 0x0303;
pub const GL_DST_ALPHA: u32 = 0x0304;
pub const GL_ONE_MINUS_DST_ALPHA: u32 = 0x0305;

pub const GL_CULL_FACE: u32 = 0x0B44;
pub const GL_LIGHTING: u32 = 0x0B50;
pub const GL_DEPTH_TEST: u32 = 0x0B71;
pub const GL_BLEND: u32 = 0x0BE2;
pub const GL_TEXTURE_2D: u32 = 0x0DE1;

pub const GL_MODELVIEW: u32 = 0x1700;
pub const GL_PROJECTION: u32 = 0x1701;
pub const GL_TEXTURE: u32 = 0x1702;

pub const GL_DEPTH_BUFFER_BIT: u32 = 0x0000_0100;
pub const GL_COLOR_BUFFER_BIT: u32 = 0x0000_4000;

#[derive(Debug, Clone)]
pub struct OpenGlContext {
    framebuffer: RenderTarget,
    frontbuffer: RenderTarget,
    pipeline: PipelineState,
    clear_color: [u8; 4],
    clear_depth: f32,
    matrix_mode: u32,
    modelview_stack: Vec<Mat4>,
    projection_stack: Vec<Mat4>,
    texture_stack: Vec<Mat4>,
    textures: BTreeMap<u32, Texture2D>,
    bound_texture: u32,
    in_begin: Option<u32>,
    current_color: Vec4,
    current_normal: Vec3,
    current_uv: Vec2,
    immediate_vertices: Vec<Vertex>,
    blend_src: BlendFactor,
    blend_dst: BlendFactor,
    blend_enabled: bool,
}

impl OpenGlContext {
    pub fn new(width: u32, height: u32) -> Self {
        let mut pipeline = PipelineState::default();
        pipeline.depth_test = false;
        pipeline.cull_mode = CullMode::None;
        Self {
            framebuffer: RenderTarget::new(width, height),
            frontbuffer: RenderTarget::new(width, height),
            pipeline,
            clear_color: [0, 0, 0, 255],
            clear_depth: 1.0,
            matrix_mode: GL_MODELVIEW,
            modelview_stack: vec![Mat4::identity()],
            projection_stack: vec![Mat4::identity()],
            texture_stack: vec![Mat4::identity()],
            textures: BTreeMap::new(),
            bound_texture: 0,
            in_begin: None,
            current_color: Vec4::ONE,
            current_normal: Vec3::new(0.0, 0.0, 1.0),
            current_uv: Vec2::new(0.0, 0.0),
            immediate_vertices: Vec::new(),
            blend_src: BlendFactor::One,
            blend_dst: BlendFactor::Zero,
            blend_enabled: false,
        }
    }

    pub fn framebuffer(&self) -> &RenderTarget {
        &self.framebuffer
    }

    pub fn frontbuffer(&self) -> &RenderTarget {
        &self.frontbuffer
    }

    fn current_stack_mut(&mut self) -> &mut Vec<Mat4> {
        match self.matrix_mode {
            GL_PROJECTION => &mut self.projection_stack,
            GL_TEXTURE => &mut self.texture_stack,
            _ => &mut self.modelview_stack,
        }
    }

    fn sync_matrices(&mut self) {
        self.pipeline.model = *self.modelview_stack.last().unwrap_or(&Mat4::identity());
        self.pipeline.view = Mat4::identity();
        self.pipeline.projection = *self.projection_stack.last().unwrap_or(&Mat4::identity());
    }

    fn map_blend_factor(gl_factor: u32) -> BlendFactor {
        match gl_factor {
            GL_ZERO => BlendFactor::Zero,
            GL_ONE => BlendFactor::One,
            GL_SRC_ALPHA => BlendFactor::SrcAlpha,
            GL_ONE_MINUS_SRC_ALPHA => BlendFactor::InvSrcAlpha,
            GL_DST_ALPHA => BlendFactor::DstAlpha,
            GL_ONE_MINUS_DST_ALPHA => BlendFactor::InvDstAlpha,
            _ => BlendFactor::One,
        }
    }

    #[allow(non_snake_case)]
    pub fn glViewport(&mut self, x: i32, y: i32, width: u32, height: u32) {
        self.framebuffer.set_viewport(Viewport {
            x: x as f32,
            y: y as f32,
            width: width as f32,
            height: height as f32,
            min_depth: 0.0,
            max_depth: 1.0,
        });
    }

    #[allow(non_snake_case)]
    pub fn glScissor(&mut self, x: i32, y: i32, width: u32, height: u32) {
        self.framebuffer.set_scissor(Some(ScissorRect::new(x, y, width, height)));
    }

    #[allow(non_snake_case)]
    pub fn glClearColor(&mut self, r: f32, g: f32, b: f32, a: f32) {
        self.clear_color = vec4_to_rgba(Vec4::new(r, g, b, a));
    }

    #[allow(non_snake_case)]
    pub fn glClearDepth(&mut self, depth: f32) {
        self.clear_depth = depth;
    }

    #[allow(non_snake_case)]
    pub fn glClear(&mut self, mask: u32) {
        if (mask & GL_COLOR_BUFFER_BIT) != 0 {
            self.framebuffer.clear_color(self.clear_color);
        }
        if (mask & GL_DEPTH_BUFFER_BIT) != 0 {
            self.framebuffer.clear_depth(self.clear_depth);
        }
    }

    #[allow(non_snake_case)]
    pub fn glEnable(&mut self, cap: u32) {
        match cap {
            GL_DEPTH_TEST => self.pipeline.depth_test = true,
            GL_CULL_FACE => self.pipeline.cull_mode = CullMode::Back,
            GL_LIGHTING => {
                self.pipeline.use_lighting = true;
                self.pipeline.light.enabled = true;
            }
            GL_TEXTURE_2D => self.pipeline.use_texture = true,
            GL_BLEND => {
                self.blend_enabled = true;
                self.pipeline.blend_mode = BlendMode::Custom {
                    src: self.blend_src,
                    dst: self.blend_dst,
                };
            }
            _ => {}
        }
    }

    #[allow(non_snake_case)]
    pub fn glDisable(&mut self, cap: u32) {
        match cap {
            GL_DEPTH_TEST => self.pipeline.depth_test = false,
            GL_CULL_FACE => self.pipeline.cull_mode = CullMode::None,
            GL_LIGHTING => {
                self.pipeline.use_lighting = false;
                self.pipeline.light.enabled = false;
            }
            GL_TEXTURE_2D => self.pipeline.use_texture = false,
            GL_BLEND => {
                self.blend_enabled = false;
                self.pipeline.blend_mode = BlendMode::Opaque;
            }
            _ => {}
        }
    }

    #[allow(non_snake_case)]
    pub fn glDepthFunc(&mut self, func: u32) {
        self.pipeline.depth_func = match func {
            GL_NEVER => DepthFunc::Never,
            GL_LESS => DepthFunc::Less,
            GL_EQUAL => DepthFunc::Equal,
            GL_LEQUAL => DepthFunc::LessEqual,
            GL_GREATER => DepthFunc::Greater,
            GL_NOTEQUAL => DepthFunc::NotEqual,
            GL_GEQUAL => DepthFunc::GreaterEqual,
            GL_ALWAYS => DepthFunc::Always,
            _ => DepthFunc::Less,
        };
    }

    #[allow(non_snake_case)]
    pub fn glBlendFunc(&mut self, sfactor: u32, dfactor: u32) {
        self.blend_src = Self::map_blend_factor(sfactor);
        self.blend_dst = Self::map_blend_factor(dfactor);
        if self.blend_enabled {
            self.pipeline.blend_mode = BlendMode::Custom {
                src: self.blend_src,
                dst: self.blend_dst,
            };
        }
    }

    #[allow(non_snake_case)]
    pub fn glMatrixMode(&mut self, mode: u32) {
        self.matrix_mode = mode;
    }

    #[allow(non_snake_case)]
    pub fn glLoadIdentity(&mut self) {
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = Mat4::identity();
        }
    }

    #[allow(non_snake_case)]
    pub fn glLoadMatrixf(&mut self, m: &[f32; 16]) {
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = Mat4::from_col_major_array(m);
        }
    }

    #[allow(non_snake_case)]
    pub fn glMultMatrixf(&mut self, m: &[f32; 16]) {
        let rhs = Mat4::from_col_major_array(m);
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = top.mul(&rhs);
        }
    }

    #[allow(non_snake_case)]
    pub fn glPushMatrix(&mut self) {
        let stack = self.current_stack_mut();
        let top = *stack.last().unwrap_or(&Mat4::identity());
        stack.push(top);
    }

    #[allow(non_snake_case)]
    pub fn glPopMatrix(&mut self) {
        let stack = self.current_stack_mut();
        if stack.len() > 1 {
            stack.pop();
        }
    }

    #[allow(non_snake_case)]
    pub fn glTranslatef(&mut self, x: f32, y: f32, z: f32) {
        let t = Mat4::translation(x, y, z);
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = top.mul(&t);
        }
    }

    #[allow(non_snake_case)]
    pub fn glRotatef(&mut self, angle_deg: f32, x: f32, y: f32, z: f32) {
        let r = Mat4::rotation_axis(Vec3::new(x, y, z), angle_deg * (PI / 180.0));
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = top.mul(&r);
        }
    }

    #[allow(non_snake_case)]
    pub fn glScalef(&mut self, x: f32, y: f32, z: f32) {
        let s = Mat4::scale(x, y, z);
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = top.mul(&s);
        }
    }

    #[allow(non_snake_case)]
    pub fn glOrtho(&mut self, left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) {
        let m = Mat4::ortho_rh(left, right, bottom, top, near, far);
        if let Some(cur) = self.current_stack_mut().last_mut() {
            *cur = cur.mul(&m);
        }
    }

    #[allow(non_snake_case)]
    pub fn glFrustum(&mut self, left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) {
        let m = Mat4::frustum(left, right, bottom, top, near, far);
        if let Some(cur) = self.current_stack_mut().last_mut() {
            *cur = cur.mul(&m);
        }
    }

    #[allow(non_snake_case)]
    pub fn glBindTexture(&mut self, _target: u32, tex_id: u32) {
        self.bound_texture = tex_id;
    }

    #[allow(non_snake_case)]
    pub fn glTexImage2D(&mut self, width: u32, height: u32, rgba_bytes: &[u8]) {
        let tex = Texture2D::from_rgba_bytes(width, height, rgba_bytes);
        self.textures.insert(self.bound_texture, tex);
    }

    #[allow(non_snake_case)]
    pub fn glBegin(&mut self, mode: u32) {
        self.in_begin = Some(mode);
        self.immediate_vertices.clear();
    }

    #[allow(non_snake_case)]
    pub fn glColor3f(&mut self, r: f32, g: f32, b: f32) {
        self.current_color = Vec4::new(r, g, b, 1.0);
    }

    #[allow(non_snake_case)]
    pub fn glColor4f(&mut self, r: f32, g: f32, b: f32, a: f32) {
        self.current_color = Vec4::new(r, g, b, a);
    }

    #[allow(non_snake_case)]
    pub fn glNormal3f(&mut self, nx: f32, ny: f32, nz: f32) {
        self.current_normal = Vec3::new(nx, ny, nz);
    }

    #[allow(non_snake_case)]
    pub fn glTexCoord2f(&mut self, u: f32, v: f32) {
        self.current_uv = Vec2::new(u, v);
    }

    #[allow(non_snake_case)]
    pub fn glVertex2f(&mut self, x: f32, y: f32) {
        self.glVertex3f(x, y, 0.0);
    }

    #[allow(non_snake_case)]
    pub fn glVertex3f(&mut self, x: f32, y: f32, z: f32) {
        if self.in_begin.is_some() {
            self.immediate_vertices.push(Vertex::new(
                Vec3::new(x, y, z),
                self.current_normal,
                self.current_color,
                self.current_uv,
            ));
        }
    }

    #[allow(non_snake_case)]
    pub fn glEnd(&mut self) {
        let Some(mode) = self.in_begin.take() else {
            return;
        };
        self.sync_matrices();
        let verts = core::mem::take(&mut self.immediate_vertices);
        let tex = self.textures.get(&self.bound_texture);

        match mode {
            GL_TRIANGLES => {
                draw_triangles(&mut self.framebuffer, &self.pipeline, tex, &verts);
            }
            GL_TRIANGLE_STRIP => {
                for i in 0..verts.len().saturating_sub(2) {
                    let tri = if i % 2 == 0 {
                        [verts[i], verts[i + 1], verts[i + 2]]
                    } else {
                        [verts[i + 1], verts[i], verts[i + 2]]
                    };
                    draw_triangle(&mut self.framebuffer, &self.pipeline, tex, &tri);
                }
            }
            GL_TRIANGLE_FAN => {
                for i in 1..verts.len().saturating_sub(1) {
                    draw_triangle(
                        &mut self.framebuffer,
                        &self.pipeline,
                        tex,
                        &[verts[0], verts[i], verts[i + 1]],
                    );
                }
            }
            GL_QUADS => {
                let mut i = 0;
                while i + 3 < verts.len() {
                    draw_triangle(
                        &mut self.framebuffer,
                        &self.pipeline,
                        tex,
                        &[verts[i], verts[i + 1], verts[i + 2]],
                    );
                    draw_triangle(
                        &mut self.framebuffer,
                        &self.pipeline,
                        tex,
                        &[verts[i], verts[i + 2], verts[i + 3]],
                    );
                    i += 4;
                }
            }
            _ => {}
        }
    }

    #[allow(non_snake_case)]
    pub fn wglSwapBuffers(&mut self) -> &[u32] {
        if self.frontbuffer.width != self.framebuffer.width
            || self.frontbuffer.height != self.framebuffer.height
        {
            self.frontbuffer.resize(self.framebuffer.width, self.framebuffer.height);
        }
        self.frontbuffer.color.copy_from_slice(&self.framebuffer.color);
        &self.frontbuffer.color
    }
}
