//! DirectDraw 7, OpenGL 1.x / GLU / WGL, DirectComposition, DirectInput 8,
//! and XInput 1.4 / 9.1.0 runtimes.
//!
//! Covers `ddraw.dll`, `opengl32.dll`, `glu32.dll`, `dcomp.dll`,
//! `dinput.dll`, `dinput8.dll`, `xinput1_4.dll`, and `xinput9_1_0.dll`.

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// DirectDraw 7 (`ddraw.dll`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DDrawRect {
    pub left: u32,
    pub top: u32,
    pub right: u32,
    pub bottom: u32,
}

impl DDrawRect {
    pub const fn new(left: u32, top: u32, right: u32, bottom: u32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub fn width(self) -> u32 {
        self.right.saturating_sub(self.left)
    }

    pub fn height(self) -> u32 {
        self.bottom.saturating_sub(self.top)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DDrawSurfaceDesc {
    pub width: u32,
    pub height: u32,
    pub bpp: u32,
    pub has_back_buffer: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DDrawError {
    InvalidArgument(&'static str),
    SurfaceNotFound(u32),
    SurfaceBusy,
    SurfaceNotLocked,
    NoBackBuffer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SurfaceHandle(pub u32);

/// `IDirectDrawSurface7` software surface with optional double-buffered flip chain.
#[derive(Debug, Clone)]
pub struct DirectDrawSurface7 {
    pub width: u32,
    pub height: u32,
    pub pitch: u32,
    pub bpp: u32,
    locked: bool,
    front: Vec<u8>,
    back: Option<Vec<u8>>,
    flip_count: u64,
}

impl DirectDrawSurface7 {
    pub fn new(desc: DDrawSurfaceDesc) -> Result<Self, DDrawError> {
        if desc.width == 0 || desc.height == 0 {
            return Err(DDrawError::InvalidArgument(
                "surface width and height must be > 0",
            ));
        }
        let bytes_per_pixel = match desc.bpp {
            16 => 2,
            32 => 4,
            _ => {
                return Err(DDrawError::InvalidArgument(
                    "surface bpp must be 16 or 32",
                ));
            }
        };
        let pitch = desc.width * bytes_per_pixel;
        let total = (pitch as usize) * (desc.height as usize);
        let front = vec![0u8; total];
        let back = if desc.has_back_buffer {
            Some(vec![0u8; total])
        } else {
            None
        };
        Ok(Self {
            width: desc.width,
            height: desc.height,
            pitch,
            bpp: desc.bpp,
            locked: false,
            front,
            back,
            flip_count: 0,
        })
    }

    pub fn is_locked(&self) -> bool {
        self.locked
    }

    pub fn flip_count(&self) -> u64 {
        self.flip_count
    }

    /// `IDirectDrawSurface7::Lock`
    pub fn lock(&mut self) -> Result<&mut [u8], DDrawError> {
        if self.locked {
            return Err(DDrawError::SurfaceBusy);
        }
        self.locked = true;
        Ok(&mut self.front)
    }

    /// `IDirectDrawSurface7::Unlock`
    pub fn unlock(&mut self) -> Result<(), DDrawError> {
        if !self.locked {
            return Err(DDrawError::SurfaceNotLocked);
        }
        self.locked = false;
        Ok(())
    }

    /// Accesses the back buffer directly when double-buffered.
    pub fn back_buffer_mut(&mut self) -> Result<&mut [u8], DDrawError> {
        self.back.as_mut().map(Vec::as_mut_slice).ok_or(DDrawError::NoBackBuffer)
    }

    pub fn front_buffer(&self) -> &[u8] {
        &self.front
    }

    /// `IDirectDrawSurface7::Flip`
    pub fn flip(&mut self) -> Result<u64, DDrawError> {
        if self.locked {
            return Err(DDrawError::SurfaceBusy);
        }
        let back = self.back.as_mut().ok_or(DDrawError::NoBackBuffer)?;
        std::mem::swap(&mut self.front, back);
        self.flip_count += 1;
        Ok(self.flip_count)
    }

    /// `IDirectDrawSurface7::Blt` color fill (`DDBLT_COLORFILL`).
    pub fn blt_color_fill(&mut self, dst_rect: Option<DDrawRect>, fill_pixel: u32) -> Result<(), DDrawError> {
        if self.locked {
            return Err(DDrawError::SurfaceBusy);
        }
        let rect = dst_rect.unwrap_or(DDrawRect::new(0, 0, self.width, self.height));
        let x0 = rect.left.min(self.width);
        let x1 = rect.right.min(self.width);
        let y0 = rect.top.min(self.height);
        let y1 = rect.bottom.min(self.height);
        let bpp_bytes = (self.bpp / 8) as usize;
        let px_bytes = fill_pixel.to_le_bytes();

        for y in y0..y1 {
            let row_off = (y as usize) * (self.pitch as usize);
            for x in x0..x1 {
                let off = row_off + (x as usize) * bpp_bytes;
                self.front[off..off + bpp_bytes].copy_from_slice(&px_bytes[..bpp_bytes]);
            }
        }
        Ok(())
    }

    /// `IDirectDrawSurface7::Blt` rectangular copy from another surface.
    pub fn blt_from(
        &mut self,
        dst_rect: Option<DDrawRect>,
        src: &DirectDrawSurface7,
        src_rect: Option<DDrawRect>,
    ) -> Result<(), DDrawError> {
        if self.locked || src.locked {
            return Err(DDrawError::SurfaceBusy);
        }
        if self.bpp != src.bpp {
            return Err(DDrawError::InvalidArgument("surface bpp mismatch in Blt"));
        }
        let drect = dst_rect.unwrap_or(DDrawRect::new(0, 0, self.width, self.height));
        let srect = src_rect.unwrap_or(DDrawRect::new(0, 0, src.width, src.height));
        let copy_w = drect
            .width()
            .min(srect.width())
            .min(self.width.saturating_sub(drect.left))
            .min(src.width.saturating_sub(srect.left));
        let copy_h = drect
            .height()
            .min(srect.height())
            .min(self.height.saturating_sub(drect.top))
            .min(src.height.saturating_sub(srect.top));
        let bpp_bytes = (self.bpp / 8) as usize;
        let row_bytes = (copy_w as usize) * bpp_bytes;

        for row in 0..copy_h {
            let sy = (srect.top + row) as usize;
            let dy = (drect.top + row) as usize;
            let src_off = sy * (src.pitch as usize) + (srect.left as usize) * bpp_bytes;
            let dst_off = dy * (self.pitch as usize) + (drect.left as usize) * bpp_bytes;
            self.front[dst_off..dst_off + row_bytes]
                .copy_from_slice(&src.front[src_off..src_off + row_bytes]);
        }
        Ok(())
    }

    pub fn read_pixel_u32(&self, x: u32, y: u32) -> Option<u32> {
        if x >= self.width || y >= self.height || self.bpp != 32 {
            return None;
        }
        let off = (y as usize) * (self.pitch as usize) + (x as usize) * 4;
        Some(u32::from_le_bytes([
            self.front[off],
            self.front[off + 1],
            self.front[off + 2],
            self.front[off + 3],
        ]))
    }
}

/// `IDirectDraw7` host (`DirectDrawCreateEx`).
#[derive(Debug, Clone)]
pub struct DirectDraw7 {
    cooperative_hwnd: u64,
    cooperative_flags: u32,
    display_mode: (u32, u32, u32),
    next_surface_id: u32,
    surfaces: BTreeMap<SurfaceHandle, DirectDrawSurface7>,
}

impl DirectDraw7 {
    /// `DirectDrawCreateEx`
    pub fn direct_draw_create_ex() -> Self {
        Self {
            cooperative_hwnd: 0,
            cooperative_flags: 0,
            display_mode: (640, 480, 32),
            next_surface_id: 1,
            surfaces: BTreeMap::new(),
        }
    }

    pub fn set_cooperative_level(&mut self, hwnd: u64, flags: u32) {
        self.cooperative_hwnd = hwnd;
        self.cooperative_flags = flags;
    }

    pub fn set_display_mode(&mut self, width: u32, height: u32, bpp: u32) {
        self.display_mode = (width, height, bpp);
    }

    pub fn display_mode(&self) -> (u32, u32, u32) {
        self.display_mode
    }

    pub fn create_surface(&mut self, desc: DDrawSurfaceDesc) -> Result<SurfaceHandle, DDrawError> {
        let surface = DirectDrawSurface7::new(desc)?;
        let handle = SurfaceHandle(self.next_surface_id);
        self.next_surface_id += 1;
        self.surfaces.insert(handle, surface);
        Ok(handle)
    }

    pub fn surface(&self, handle: SurfaceHandle) -> Option<&DirectDrawSurface7> {
        self.surfaces.get(&handle)
    }

    pub fn surface_mut(&mut self, handle: SurfaceHandle) -> Option<&mut DirectDrawSurface7> {
        self.surfaces.get_mut(&handle)
    }

    /// Performs a surface-to-surface `Blt` managed by the `DirectDraw7` object.
    pub fn blt_surfaces(
        &mut self,
        dst: SurfaceHandle,
        dst_rect: Option<DDrawRect>,
        src: SurfaceHandle,
        src_rect: Option<DDrawRect>,
    ) -> Result<(), DDrawError> {
        if dst == src {
            return Err(DDrawError::InvalidArgument("src and dst surface handles match"));
        }
        let src_clone = self
            .surfaces
            .get(&src)
            .ok_or(DDrawError::SurfaceNotFound(src.0))?
            .clone();
        let dst_surf = self
            .surfaces
            .get_mut(&dst)
            .ok_or(DDrawError::SurfaceNotFound(dst.0))?;
        dst_surf.blt_from(dst_rect, &src_clone, src_rect)
    }
}

// ---------------------------------------------------------------------------
// OpenGL 1.x / GLU / WGL (`opengl32.dll`, `glu32.dll`)
// ---------------------------------------------------------------------------

pub const GL_NO_ERROR: u32 = 0;
pub const GL_INVALID_ENUM: u32 = 0x0500;
pub const GL_INVALID_VALUE: u32 = 0x0501;
pub const GL_STACK_OVERFLOW: u32 = 0x0503;
pub const GL_STACK_UNDERFLOW: u32 = 0x0504;
pub const GL_COLOR_BUFFER_BIT: u32 = 0x0000_4000;
pub const GL_DEPTH_BUFFER_BIT: u32 = 0x0000_0100;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GlMatrixMode {
    ModelView = 0x1700,
    Projection = 0x1701,
    Texture = 0x1702,
}

/// Column-major 4x4 OpenGL matrix (`[f32; 16]`).
pub type GlMat4 = [f32; 16];

pub fn gl_mat4_identity() -> GlMat4 {
    [
        1.0, 0.0, 0.0, 0.0, // col 0
        0.0, 1.0, 0.0, 0.0, // col 1
        0.0, 0.0, 1.0, 0.0, // col 2
        0.0, 0.0, 0.0, 1.0, // col 3
    ]
}

pub fn gl_mat4_mul(a: &GlMat4, b: &GlMat4) -> GlMat4 {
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

/// Software WGL / OpenGL / GLU context (`opengl32.dll`, `glu32.dll`).
#[derive(Debug, Clone)]
pub struct WglContext {
    pub context_id: u32,
    pub hdc: u64,
    pub is_current: bool,
    matrix_mode: GlMatrixMode,
    modelview_stack: Vec<GlMat4>,
    projection_stack: Vec<GlMat4>,
    texture_stack: Vec<GlMat4>,
    viewport: (i32, i32, u32, u32),
    clear_color: [f32; 4],
    fb_width: u32,
    fb_height: u32,
    color_buffer: Vec<u8>,
    depth_buffer: Vec<f32>,
    last_error: u32,
    swap_count: u64,
}

impl WglContext {
    const MAX_STACK_DEPTH: usize = 32;

    /// `wglCreateContext`
    pub fn wgl_create_context(context_id: u32, hdc: u64, width: u32, height: u32) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        Self {
            context_id,
            hdc,
            is_current: false,
            matrix_mode: GlMatrixMode::ModelView,
            modelview_stack: vec![gl_mat4_identity()],
            projection_stack: vec![gl_mat4_identity()],
            texture_stack: vec![gl_mat4_identity()],
            viewport: (0, 0, w, h),
            clear_color: [0.0, 0.0, 0.0, 1.0],
            fb_width: w,
            fb_height: h,
            color_buffer: vec![0u8; (w as usize) * (h as usize) * 4],
            depth_buffer: vec![1.0f32; (w as usize) * (h as usize)],
            last_error: GL_NO_ERROR,
            swap_count: 0,
        }
    }

    /// `wglMakeCurrent`
    pub fn wgl_make_current(&mut self, hdc: u64) {
        self.hdc = hdc;
        self.is_current = hdc != 0;
    }

    /// `wglSwapBuffers`
    pub fn wgl_swap_buffers(&mut self) -> u64 {
        self.swap_count += 1;
        self.swap_count
    }

    /// `glGetError`
    pub fn gl_get_error(&mut self) -> u32 {
        let err = self.last_error;
        self.last_error = GL_NO_ERROR;
        err
    }

    fn current_stack(&self) -> &Vec<GlMat4> {
        match self.matrix_mode {
            GlMatrixMode::ModelView => &self.modelview_stack,
            GlMatrixMode::Projection => &self.projection_stack,
            GlMatrixMode::Texture => &self.texture_stack,
        }
    }

    fn current_stack_mut(&mut self) -> &mut Vec<GlMat4> {
        match self.matrix_mode {
            GlMatrixMode::ModelView => &mut self.modelview_stack,
            GlMatrixMode::Projection => &mut self.projection_stack,
            GlMatrixMode::Texture => &mut self.texture_stack,
        }
    }

    pub fn current_matrix(&self) -> GlMat4 {
        *self.current_stack().last().unwrap_or(&gl_mat4_identity())
    }

    pub fn matrix_mode(&self) -> GlMatrixMode {
        self.matrix_mode
    }

    /// `glMatrixMode`
    pub fn gl_matrix_mode(&mut self, mode: GlMatrixMode) {
        self.matrix_mode = mode;
    }

    /// `glLoadIdentity`
    pub fn gl_load_identity(&mut self) {
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = gl_mat4_identity();
        }
    }

    /// `glLoadMatrixf`
    pub fn gl_load_matrixf(&mut self, m: GlMat4) {
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = m;
        }
    }

    /// `glMultMatrixf`
    pub fn gl_mult_matrixf(&mut self, m: &GlMat4) {
        if let Some(top) = self.current_stack_mut().last_mut() {
            *top = gl_mat4_mul(top, m);
        }
    }

    /// `glPushMatrix`
    pub fn gl_push_matrix(&mut self) {
        let stack = self.current_stack_mut();
        if stack.len() >= Self::MAX_STACK_DEPTH {
            self.last_error = GL_STACK_OVERFLOW;
            return;
        }
        let top = *stack.last().unwrap_or(&gl_mat4_identity());
        stack.push(top);
    }

    /// `glPopMatrix`
    pub fn gl_pop_matrix(&mut self) {
        let stack = self.current_stack_mut();
        if stack.len() <= 1 {
            self.last_error = GL_STACK_UNDERFLOW;
            return;
        }
        stack.pop();
    }

    /// `glTranslatef`
    pub fn gl_translatef(&mut self, x: f32, y: f32, z: f32) {
        let mut t = gl_mat4_identity();
        t[12] = x;
        t[13] = y;
        t[14] = z;
        self.gl_mult_matrixf(&t);
    }

    /// `glScalef`
    pub fn gl_scalef(&mut self, sx: f32, sy: f32, sz: f32) {
        let mut s = gl_mat4_identity();
        s[0] = sx;
        s[5] = sy;
        s[10] = sz;
        self.gl_mult_matrixf(&s);
    }

    /// `glOrtho`
    pub fn gl_ortho(
        &mut self,
        left: f64,
        right: f64,
        bottom: f64,
        top: f64,
        near_val: f64,
        far_val: f64,
    ) {
        if (right - left).abs() < 1e-12
            || (top - bottom).abs() < 1e-12
            || (far_val - near_val).abs() < 1e-12
        {
            self.last_error = GL_INVALID_VALUE;
            return;
        }
        let tx = -(right + left) / (right - left);
        let ty = -(top + bottom) / (top - bottom);
        let tz = -(far_val + near_val) / (far_val - near_val);
        let m: GlMat4 = [
            (2.0 / (right - left)) as f32,
            0.0,
            0.0,
            0.0,
            0.0,
            (2.0 / (top - bottom)) as f32,
            0.0,
            0.0,
            0.0,
            0.0,
            (-2.0 / (far_val - near_val)) as f32,
            0.0,
            tx as f32,
            ty as f32,
            tz as f32,
            1.0,
        ];
        self.gl_mult_matrixf(&m);
    }

    /// `gluPerspective` (`glu32.dll`)
    pub fn glu_perspective(&mut self, fovy_deg: f64, aspect: f64, z_near: f64, z_far: f64) {
        if fovy_deg <= 0.0 || aspect <= 0.0 || z_near <= 0.0 || z_far <= z_near {
            self.last_error = GL_INVALID_VALUE;
            return;
        }
        let f = 1.0 / (fovy_deg.to_radians() * 0.5).tan();
        let m: GlMat4 = [
            (f / aspect) as f32,
            0.0,
            0.0,
            0.0,
            0.0,
            f as f32,
            0.0,
            0.0,
            0.0,
            0.0,
            ((z_far + z_near) / (z_near - z_far)) as f32,
            -1.0,
            0.0,
            0.0,
            ((2.0 * z_far * z_near) / (z_near - z_far)) as f32,
            0.0,
        ];
        self.gl_mult_matrixf(&m);
    }

    /// `glViewport`
    pub fn gl_viewport(&mut self, x: i32, y: i32, width: u32, height: u32) {
        self.viewport = (x, y, width, height);
    }

    pub fn viewport(&self) -> (i32, i32, u32, u32) {
        self.viewport
    }

    /// `glClearColor`
    pub fn gl_clear_color(&mut self, r: f32, g: f32, b: f32, a: f32) {
        self.clear_color = [r, g, b, a];
    }

    /// `glClear`
    pub fn gl_clear(&mut self, mask: u32) {
        if (mask & GL_COLOR_BUFFER_BIT) != 0 {
            let px = [
                (self.clear_color[0].clamp(0.0, 1.0) * 255.0).round() as u8,
                (self.clear_color[1].clamp(0.0, 1.0) * 255.0).round() as u8,
                (self.clear_color[2].clamp(0.0, 1.0) * 255.0).round() as u8,
                (self.clear_color[3].clamp(0.0, 1.0) * 255.0).round() as u8,
            ];
            for chunk in self.color_buffer.chunks_exact_mut(4) {
                chunk.copy_from_slice(&px);
            }
        }
        if (mask & GL_DEPTH_BUFFER_BIT) != 0 {
            self.depth_buffer.fill(1.0);
        }
    }

    pub fn sample_color_pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        if x >= self.fb_width || y >= self.fb_height {
            return None;
        }
        let off = ((y as usize) * (self.fb_width as usize) + (x as usize)) * 4;
        Some([
            self.color_buffer[off],
            self.color_buffer[off + 1],
            self.color_buffer[off + 2],
            self.color_buffer[off + 3],
        ])
    }
}

// ---------------------------------------------------------------------------
// DirectComposition (`dcomp.dll`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct DCompVisual {
    pub id: u32,
    pub offset_x: f32,
    pub offset_y: f32,
    pub surface_id: Option<u32>,
    pub children: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DCompTarget {
    pub id: u32,
    pub hwnd: u64,
    pub topmost: bool,
    pub root_visual: Option<u32>,
}

/// `IDCompositionDevice` (`dcomp.dll`, `DCompositionCreateDevice`).
#[derive(Debug, Clone, Default)]
pub struct DCompDevice {
    next_id: u32,
    targets: BTreeMap<u32, DCompTarget>,
    visuals: BTreeMap<u32, DCompVisual>,
    commit_generation: u64,
}

impl DCompDevice {
    /// `DCompositionCreateDevice`
    pub fn dcomposition_create_device() -> Self {
        Self {
            next_id: 1,
            targets: BTreeMap::new(),
            visuals: BTreeMap::new(),
            commit_generation: 0,
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn create_target_for_hwnd(&mut self, hwnd: u64, topmost: bool) -> u32 {
        let id = self.alloc_id();
        self.targets.insert(
            id,
            DCompTarget {
                id,
                hwnd,
                topmost,
                root_visual: None,
            },
        );
        id
    }

    pub fn create_visual(&mut self) -> u32 {
        let id = self.alloc_id();
        self.visuals.insert(
            id,
            DCompVisual {
                id,
                offset_x: 0.0,
                offset_y: 0.0,
                surface_id: None,
                children: Vec::new(),
            },
        );
        id
    }

    pub fn target_set_root(&mut self, target_id: u32, visual_id: u32) -> bool {
        if !self.visuals.contains_key(&visual_id) {
            return false;
        }
        if let Some(t) = self.targets.get_mut(&target_id) {
            t.root_visual = Some(visual_id);
            true
        } else {
            false
        }
    }

    pub fn visual_set_offset(&mut self, visual_id: u32, x: f32, y: f32) -> bool {
        if let Some(v) = self.visuals.get_mut(&visual_id) {
            v.offset_x = x;
            v.offset_y = y;
            true
        } else {
            false
        }
    }

    pub fn visual_set_content(&mut self, visual_id: u32, surface_id: u32) -> bool {
        if let Some(v) = self.visuals.get_mut(&visual_id) {
            v.surface_id = Some(surface_id);
            true
        } else {
            false
        }
    }

    pub fn visual_add_child(&mut self, parent_id: u32, child_id: u32) -> bool {
        if !self.visuals.contains_key(&child_id) {
            return false;
        }
        if let Some(v) = self.visuals.get_mut(&parent_id) {
            v.children.push(child_id);
            true
        } else {
            false
        }
    }

    pub fn commit(&mut self) -> u64 {
        self.commit_generation += 1;
        self.commit_generation
    }

    pub fn commit_generation(&self) -> u64 {
        self.commit_generation
    }

    pub fn visual(&self, id: u32) -> Option<&DCompVisual> {
        self.visuals.get(&id)
    }

    pub fn target(&self, id: u32) -> Option<&DCompTarget> {
        self.targets.get(&id)
    }
}

/// Combined DirectDraw, OpenGL/GLU/WGL, and DirectComposition runtime container.
#[derive(Debug, Clone)]
pub struct DDrawOpenGl {
    pub ddraw: DirectDraw7,
    pub dcomp: DCompDevice,
    next_gl_context_id: u32,
    gl_contexts: BTreeMap<u32, WglContext>,
    current_gl_context: Option<u32>,
}

impl Default for DDrawOpenGl {
    fn default() -> Self {
        Self::new()
    }
}

impl DDrawOpenGl {
    pub fn new() -> Self {
        Self {
            ddraw: DirectDraw7::direct_draw_create_ex(),
            dcomp: DCompDevice::dcomposition_create_device(),
            next_gl_context_id: 1,
            gl_contexts: BTreeMap::new(),
            current_gl_context: None,
        }
    }

    pub fn wgl_create_context(&mut self, hdc: u64, width: u32, height: u32) -> u32 {
        let id = self.next_gl_context_id;
        self.next_gl_context_id += 1;
        let ctx = WglContext::wgl_create_context(id, hdc, width, height);
        self.gl_contexts.insert(id, ctx);
        id
    }

    pub fn wgl_make_current(&mut self, hdc: u64, context_id: Option<u32>) -> bool {
        if let Some(prev) = self.current_gl_context {
            if let Some(ctx) = self.gl_contexts.get_mut(&prev) {
                ctx.wgl_make_current(0);
            }
        }
        match context_id {
            Some(id) => {
                if let Some(ctx) = self.gl_contexts.get_mut(&id) {
                    ctx.wgl_make_current(hdc);
                    self.current_gl_context = Some(id);
                    true
                } else {
                    false
                }
            }
            None => {
                self.current_gl_context = None;
                true
            }
        }
    }

    pub fn gl_context(&self, id: u32) -> Option<&WglContext> {
        self.gl_contexts.get(&id)
    }

    pub fn gl_context_mut(&mut self, id: u32) -> Option<&mut WglContext> {
        self.gl_contexts.get_mut(&id)
    }
}

// ---------------------------------------------------------------------------
// DirectInput (`dinput.dll`, `dinput8.dll`) & XInput (`xinput1_4.dll`, `xinput9_1_0.dll`)
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_DEVICE_NOT_CONNECTED: u32 = 1167;
pub const XUSER_MAX_COUNT: usize = 4;

pub mod xinput_buttons {
    pub const DPAD_UP: u16 = 0x0001;
    pub const DPAD_DOWN: u16 = 0x0002;
    pub const DPAD_LEFT: u16 = 0x0004;
    pub const DPAD_RIGHT: u16 = 0x0008;
    pub const START: u16 = 0x0010;
    pub const BACK: u16 = 0x0020;
    pub const LEFT_THUMB: u16 = 0x0040;
    pub const RIGHT_THUMB: u16 = 0x0080;
    pub const LEFT_SHOULDER: u16 = 0x0100;
    pub const RIGHT_SHOULDER: u16 = 0x0200;
    pub const A: u16 = 0x1000;
    pub const B: u16 = 0x2000;
    pub const X: u16 = 0x4000;
    pub const Y: u16 = 0x8000;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiMouseState2 {
    pub l_x: i32,
    pub l_y: i32,
    pub l_z: i32,
    pub rgb_buttons: [u8; 8],
}

impl Default for DiMouseState2 {
    fn default() -> Self {
        Self {
            l_x: 0,
            l_y: 0,
            l_z: 0,
            rgb_buttons: [0; 8],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiJoyState2 {
    pub l_x: i32,
    pub l_y: i32,
    pub l_z: i32,
    pub l_rx: i32,
    pub l_ry: i32,
    pub l_rz: i32,
    pub rgl_slider: [i32; 2],
    pub rgdw_pov: [u32; 4],
    pub rgb_buttons: [u8; 128],
}

impl Default for DiJoyState2 {
    fn default() -> Self {
        Self {
            l_x: 0,
            l_y: 0,
            l_z: 0,
            l_rx: 0,
            l_ry: 0,
            l_rz: 0,
            rgl_slider: [0; 2],
            rgdw_pov: [0xFFFF_FFFF; 4],
            rgb_buttons: [0; 128],
        }
    }
}

#[derive(Debug, Clone)]
pub struct DirectInput8 {
    pub version: u32,
    keyboard_acquired: bool,
    mouse_acquired: bool,
    joystick_acquired: bool,
    keyboard_state: [u8; 256],
    mouse_state: DiMouseState2,
    joystick_state: DiJoyState2,
}

impl DirectInput8 {
    /// `DirectInput8Create` (also backs `dinput.dll`).
    pub fn direct_input8_create(version: u32) -> Self {
        Self {
            version,
            keyboard_acquired: false,
            mouse_acquired: false,
            joystick_acquired: false,
            keyboard_state: [0u8; 256],
            mouse_state: DiMouseState2::default(),
            joystick_state: DiJoyState2::default(),
        }
    }

    pub fn acquire_keyboard(&mut self) {
        self.keyboard_acquired = true;
    }

    pub fn unacquire_keyboard(&mut self) {
        self.keyboard_acquired = false;
    }

    pub fn set_key_down(&mut self, dik_scancode: u8, down: bool) {
        self.keyboard_state[dik_scancode as usize] = if down { 0x80 } else { 0x00 };
    }

    pub fn get_keyboard_state(&self) -> Result<[u8; 256], u32> {
        if !self.keyboard_acquired {
            return Err(0x8007_001E); // DIERR_NOTACQUIRED
        }
        Ok(self.keyboard_state)
    }

    pub fn acquire_mouse(&mut self) {
        self.mouse_acquired = true;
    }

    pub fn set_mouse_delta(&mut self, dx: i32, dy: i32, wheel: i32) {
        self.mouse_state.l_x = dx;
        self.mouse_state.l_y = dy;
        self.mouse_state.l_z = wheel;
    }

    pub fn set_mouse_button(&mut self, button_idx: usize, down: bool) {
        if button_idx < self.mouse_state.rgb_buttons.len() {
            self.mouse_state.rgb_buttons[button_idx] = if down { 0x80 } else { 0x00 };
        }
    }

    pub fn get_mouse_state(&self) -> Result<DiMouseState2, u32> {
        if !self.mouse_acquired {
            return Err(0x8007_001E);
        }
        Ok(self.mouse_state)
    }

    pub fn acquire_joystick(&mut self) {
        self.joystick_acquired = true;
    }

    pub fn set_joystick_axes(&mut self, x: i32, y: i32, z: i32) {
        self.joystick_state.l_x = x;
        self.joystick_state.l_y = y;
        self.joystick_state.l_z = z;
    }

    pub fn set_joystick_button(&mut self, button_idx: usize, down: bool) {
        if button_idx < self.joystick_state.rgb_buttons.len() {
            self.joystick_state.rgb_buttons[button_idx] = if down { 0x80 } else { 0x00 };
        }
    }

    pub fn get_joystick_state(&self) -> Result<DiJoyState2, u32> {
        if !self.joystick_acquired {
            return Err(0x8007_001E);
        }
        Ok(self.joystick_state)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct XInputGamepad {
    pub buttons: u16,
    pub left_trigger: u8,
    pub right_trigger: u8,
    pub thumb_lx: i16,
    pub thumb_ly: i16,
    pub thumb_rx: i16,
    pub thumb_ry: i16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct XInputState {
    pub packet_number: u32,
    pub gamepad: XInputGamepad,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct XInputVibration {
    pub left_motor_speed: u16,
    pub right_motor_speed: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XInputCapabilities {
    pub dev_type: u8,
    pub sub_type: u8,
    pub flags: u16,
    pub gamepad: XInputGamepad,
    pub vibration: XInputVibration,
}

#[derive(Debug, Clone, Default)]
struct XInputSlot {
    connected: bool,
    state: XInputState,
    vibration: XInputVibration,
}

/// Combined DirectInput (`dinput.dll`, `dinput8.dll`) and XInput
/// (`xinput1_4.dll`, `xinput9_1_0.dll`) input host.
#[derive(Debug, Clone)]
pub struct DirectXInput {
    pub dinput: DirectInput8,
    xinput_enabled: bool,
    xinput_slots: [XInputSlot; XUSER_MAX_COUNT],
}

impl Default for DirectXInput {
    fn default() -> Self {
        Self::new()
    }
}

impl DirectXInput {
    pub fn new() -> Self {
        Self {
            dinput: DirectInput8::direct_input8_create(0x0800),
            xinput_enabled: true,
            xinput_slots: [
                XInputSlot::default(),
                XInputSlot::default(),
                XInputSlot::default(),
                XInputSlot::default(),
            ],
        }
    }

    pub fn connect_xinput_controller(&mut self, user_index: usize) -> bool {
        if user_index >= XUSER_MAX_COUNT {
            return false;
        }
        self.xinput_slots[user_index].connected = true;
        true
    }

    pub fn disconnect_xinput_controller(&mut self, user_index: usize) -> bool {
        if user_index >= XUSER_MAX_COUNT {
            return false;
        }
        self.xinput_slots[user_index].connected = false;
        self.xinput_slots[user_index].vibration = XInputVibration::default();
        true
    }

    pub fn update_xinput_gamepad(&mut self, user_index: usize, gamepad: XInputGamepad) -> bool {
        if user_index >= XUSER_MAX_COUNT || !self.xinput_slots[user_index].connected {
            return false;
        }
        let slot = &mut self.xinput_slots[user_index];
        slot.state.packet_number = slot.state.packet_number.wrapping_add(1);
        slot.state.gamepad = gamepad;
        true
    }

    /// `XInputEnable` (`xinput1_4.dll`)
    pub fn xinput_enable(&mut self, enable: bool) {
        self.xinput_enabled = enable;
        if !enable {
            for slot in &mut self.xinput_slots {
                slot.vibration = XInputVibration::default();
            }
        }
    }

    /// `XInputGetState` (`xinput1_4.dll`, `xinput9_1_0.dll`)
    pub fn xinput_get_state(&self, user_index: u32) -> Result<XInputState, u32> {
        let idx = user_index as usize;
        if idx >= XUSER_MAX_COUNT || !self.xinput_slots[idx].connected {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        }
        if !self.xinput_enabled {
            return Ok(XInputState {
                packet_number: self.xinput_slots[idx].state.packet_number,
                gamepad: XInputGamepad::default(),
            });
        }
        Ok(self.xinput_slots[idx].state)
    }

    /// `XInputSetState` (`xinput1_4.dll`, `xinput9_1_0.dll`)
    pub fn xinput_set_state(
        &mut self,
        user_index: u32,
        vibration: XInputVibration,
    ) -> Result<u32, u32> {
        let idx = user_index as usize;
        if idx >= XUSER_MAX_COUNT || !self.xinput_slots[idx].connected {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        }
        if self.xinput_enabled {
            self.xinput_slots[idx].vibration = vibration;
        }
        Ok(ERROR_SUCCESS)
    }

    pub fn xinput_vibration(&self, user_index: u32) -> Option<XInputVibration> {
        let idx = user_index as usize;
        if idx < XUSER_MAX_COUNT && self.xinput_slots[idx].connected {
            Some(self.xinput_slots[idx].vibration)
        } else {
            None
        }
    }

    /// `XInputGetCapabilities` (`xinput1_4.dll`, `xinput9_1_0.dll`)
    pub fn xinput_get_capabilities(
        &self,
        user_index: u32,
        _flags: u32,
    ) -> Result<XInputCapabilities, u32> {
        let idx = user_index as usize;
        if idx >= XUSER_MAX_COUNT || !self.xinput_slots[idx].connected {
            return Err(ERROR_DEVICE_NOT_CONNECTED);
        }
        Ok(XInputCapabilities {
            dev_type: 0x01,  // XINPUT_DEVTYPE_GAMEPAD
            sub_type: 0x01,  // XINPUT_DEVSUBTYPE_GAMEPAD
            flags: 0x0004,   // XINPUT_CAPS_FFB_SUPPORTED
            gamepad: XInputGamepad {
                buttons: 0xF3FF,
                left_trigger: 0xFF,
                right_trigger: 0xFF,
                thumb_lx: -64,
                thumb_ly: -64,
                thumb_rx: -64,
                thumb_ry: -64,
            },
            vibration: XInputVibration {
                left_motor_speed: 0xFF,
                right_motor_speed: 0xFF,
            },
        })
    }
}
