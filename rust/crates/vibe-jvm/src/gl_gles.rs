// OpenGL ES 3.0 backend for the LWJGL bridge. Entry points come from a loader (eglGetProcAddress
// natively, a GTK GLArea or any other context), so the same code runs under EGL surfaceless
// contexts, windowed hosts and llvmpipe. The fixed-function shaders are the WebGL2 ones from
// src/nt/java/lwjglBridge.ts.

use std::ffi::{c_char, c_void, CString};

use crate::gl::{FfDraw, GlBackend, Handle};

type E = u32;

const FF_VERT: &str = "#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUv;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec2 aUv1;
uniform mat4 uMvp;
uniform mat4 uTexMat0;
uniform mat4 uTexMat1;
out vec2 vUv;
out vec2 vUv1;
out vec4 vColor;
out float vDepth;
void main() {
	vec4 pos = uMvp * vec4(aPos, 1.0);
	gl_Position = pos;
	vUv = (uTexMat0 * vec4(aUv, 0.0, 1.0)).xy;
	vUv1 = (uTexMat1 * vec4(aUv1, 0.0, 1.0)).xy;
	vColor = aColor;
	vDepth = abs(pos.w);
}";

const FF_FRAG: &str = "#version 300 es
precision highp float;
in vec2 vUv;
in vec2 vUv1;
in vec4 vColor;
in float vDepth;
uniform sampler2D uTex;
uniform int uUseTex;
uniform sampler2D uTex1;
uniform int uUseTex1;
uniform int uAlphaTest;
uniform float uAlphaRef;
uniform int uFogEnabled;
uniform vec4 uFogColor;
uniform float uFogStart;
uniform float uFogEnd;
out vec4 fragColor;
void main() {
	vec4 col = vColor;
	if (uUseTex != 0) {
		col *= texture(uTex, vUv);
	}
	if (uUseTex1 != 0) {
		col.rgb *= texture(uTex1, clamp(vUv1, 0.0, 1.0)).rgb;
	}
	if (uAlphaTest != 0 && col.a <= uAlphaRef) {
		discard;
	}
	if (uFogEnabled != 0) {
		float f = clamp((uFogEnd - vDepth) / max(0.0001, uFogEnd - uFogStart), 0.0, 1.0);
		col.rgb = mix(uFogColor.rgb, col.rgb, f);
	}
	fragColor = col;
}";

macro_rules! gl_fns {
	($($name:ident : fn($($arg:ty),*) $(-> $ret:ty)?;)*) => {
		#[allow(non_snake_case)]
		pub struct Fns {
			$(pub $name: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)*
		}
		impl Fns {
			pub fn load(mut get: impl FnMut(&str) -> *const c_void) -> Result<Fns, String> {
				Ok(Fns {
					$($name: {
						let p = get(stringify!($name));
						if p.is_null() {
							return Err(format!("missing GL entry point {}", stringify!($name)));
						}
						// SAFETY: the loader returned the address of this GL entry point
						unsafe { std::mem::transmute::<*const c_void, unsafe extern "C" fn($($arg),*) $(-> $ret)?>(p) }
					},)*
				})
			}
		}
	};
}

gl_fns! {
	glGenTextures: fn(i32, *mut u32);
	glDeleteTextures: fn(i32, *const u32);
	glActiveTexture: fn(E);
	glBindTexture: fn(E, u32);
	glTexParameteri: fn(E, E, i32);
	glTexParameterf: fn(E, E, f32);
	glTexImage2D: fn(E, i32, i32, i32, i32, i32, E, E, *const c_void);
	glTexSubImage2D: fn(E, i32, i32, i32, i32, i32, E, E, *const c_void);
	glCopyTexSubImage2D: fn(E, i32, i32, i32, i32, i32, i32, i32);
	glGenerateMipmap: fn(E);
	glEnable: fn(E);
	glDisable: fn(E);
	glClearColor: fn(f32, f32, f32, f32);
	glClearDepthf: fn(f32);
	glClear: fn(u32);
	glViewport: fn(i32, i32, i32, i32);
	glScissor: fn(i32, i32, i32, i32);
	glBlendFuncSeparate: fn(E, E, E, E);
	glDepthFunc: fn(E);
	glDepthMask: fn(u8);
	glColorMask: fn(u8, u8, u8, u8);
	glCullFace: fn(E);
	glPolygonOffset: fn(f32, f32);
	glLineWidth: fn(f32);
	glStencilFunc: fn(E, i32, u32);
	glStencilOp: fn(E, E, E);
	glStencilMask: fn(u32);
	glClearStencil: fn(i32);
	glGetError: fn() -> E;
	glGetIntegerv: fn(E, *mut i32);
	glFlush: fn();
	glFinish: fn();
	glDrawArrays: fn(E, i32, i32);
	glGenBuffers: fn(i32, *mut u32);
	glDeleteBuffers: fn(i32, *const u32);
	glBindBuffer: fn(E, u32);
	glBufferData: fn(E, isize, *const c_void, E);
	glBufferSubData: fn(E, isize, isize, *const c_void);
	glCreateShader: fn(E) -> u32;
	glShaderSource: fn(u32, i32, *const *const c_char, *const i32);
	glCompileShader: fn(u32);
	glCreateProgram: fn() -> u32;
	glAttachShader: fn(u32, u32);
	glLinkProgram: fn(u32);
	glUseProgram: fn(u32);
	glGetUniformLocation: fn(u32, *const c_char) -> i32;
	glUniform1i: fn(i32, i32);
	glUniform1f: fn(i32, f32);
	glUniform4fv: fn(i32, i32, *const f32);
	glUniformMatrix4fv: fn(i32, i32, u8, *const f32);
	glGenVertexArrays: fn(i32, *mut u32);
	glBindVertexArray: fn(u32);
	glEnableVertexAttribArray: fn(u32);
	glVertexAttribPointer: fn(u32, i32, E, u8, i32, *const c_void);
	glGenFramebuffers: fn(i32, *mut u32);
	glDeleteFramebuffers: fn(i32, *const u32);
	glBindFramebuffer: fn(E, u32);
	glFramebufferTexture2D: fn(E, E, E, u32, i32);
	glCheckFramebufferStatus: fn(E) -> E;
	glGenRenderbuffers: fn(i32, *mut u32);
	glDeleteRenderbuffers: fn(i32, *const u32);
	glBindRenderbuffer: fn(E, u32);
	glRenderbufferStorage: fn(E, E, i32, i32);
	glFramebufferRenderbuffer: fn(E, E, E, u32);
	glReadPixels: fn(i32, i32, i32, i32, E, E, *mut c_void);
	glPixelStorei: fn(E, i32);
}

const ARRAY_BUFFER: E = 0x8892;
const FRAMEBUFFER: E = 0x8d40;
const RENDERBUFFER: E = 0x8d41;
const TEXTURE_2D: E = 0x0de1;
const RGBA: E = 0x1908;
const UNSIGNED_BYTE: E = 0x1401;
const FLOAT: E = 0x1406;

struct FfUniforms {
	mvp: i32,
	tex_mat0: i32,
	tex_mat1: i32,
	use_tex: i32,
	use_tex1: i32,
	alpha_test: i32,
	alpha_ref: i32,
	fog_enabled: i32,
	fog_color: i32,
	fog_start: i32,
	fog_end: i32,
}

pub struct Gles {
	f: Fns,
	ff_program: u32,
	ff_vao: u32,
	ff_vbo: u32,
	ff_cap: usize,
	u: FfUniforms,
	last_program: u32,
	// framebuffer the guest sees as 0: an offscreen target, or the host window's FBO
	default_fbo: u32,
	own_target: Option<(u32, u32, i32, i32)>,
	bound_fbo: u32,
	scissor_on: bool,
	color_mask: [bool; 4],
	clear_color: [f32; 4],
	pub frames_presented: u64,
	// VIBE_JVM_GL_CHECK: report GL errors and incomplete framebuffers after each draw
	check: bool,
}

impl Gles {
	// `offscreen` creates an RGBA8 + depth24/stencil8 render target of that size to stand in for
	// the window; pass None when the context already has a visible default framebuffer.
	pub fn new(f: Fns, offscreen: Option<(i32, i32)>, host_fbo: u32) -> Gles {
		let mut g = Gles {
			f,
			ff_program: 0,
			ff_vao: 0,
			ff_vbo: 0,
			ff_cap: 0,
			u: FfUniforms { mvp: -1, tex_mat0: -1, tex_mat1: -1, use_tex: -1, use_tex1: -1, alpha_test: -1, alpha_ref: -1, fog_enabled: -1, fog_color: -1, fog_start: -1, fog_end: -1 },
			last_program: 0,
			default_fbo: host_fbo,
			own_target: None,
			bound_fbo: 0,
			scissor_on: false,
			color_mask: [true; 4],
			clear_color: [0.0, 0.0, 0.0, 1.0],
			frames_presented: 0,
			check: std::env::var_os("VIBE_JVM_GL_CHECK").is_some(),
		};
		// SAFETY: every call below uses entry points from a current context
		unsafe {
			(g.f.glPixelStorei)(0x0cf5, 1);
			if let Some((w, h)) = offscreen {
				g.make_target(w, h);
			}
			g.init_ff();
			g.bound_fbo = g.default_fbo;
			(g.f.glBindFramebuffer)(FRAMEBUFFER, g.default_fbo);
			(g.f.glViewport)(0, 0, offscreen.map(|o| o.0).unwrap_or(854), offscreen.map(|o| o.1).unwrap_or(480));
		}
		g
	}

	unsafe fn make_target(&mut self, w: i32, h: i32) {
		let f = &self.f;
		unsafe {
			if let Some((fbo, rb, _, _)) = self.own_target.take() {
				(f.glDeleteFramebuffers)(1, &fbo);
				let rbs = [rb, rb + 1];
				(f.glDeleteRenderbuffers)(2, rbs.as_ptr());
			}
			let mut fbo = 0;
			(f.glGenFramebuffers)(1, &mut fbo);
			let mut rbs = [0u32; 2];
			(f.glGenRenderbuffers)(2, rbs.as_mut_ptr());
			(f.glBindRenderbuffer)(RENDERBUFFER, rbs[0]);
			(f.glRenderbufferStorage)(RENDERBUFFER, 0x8058, w, h); // GL_RGBA8
			(f.glBindRenderbuffer)(RENDERBUFFER, rbs[1]);
			(f.glRenderbufferStorage)(RENDERBUFFER, 0x88f0, w, h); // GL_DEPTH24_STENCIL8
			(f.glBindFramebuffer)(FRAMEBUFFER, fbo);
			(f.glFramebufferRenderbuffer)(FRAMEBUFFER, 0x8ce0, RENDERBUFFER, rbs[0]);
			(f.glFramebufferRenderbuffer)(FRAMEBUFFER, 0x821a, RENDERBUFFER, rbs[1]); // DEPTH_STENCIL
			self.default_fbo = fbo;
			self.own_target = Some((fbo, rbs[0], w, h));
		}
	}

	unsafe fn compile(&self, kind: E, src: &str) -> u32 {
		let f = &self.f;
		let c = CString::new(src).unwrap();
		unsafe {
			let s = (f.glCreateShader)(kind);
			let p = c.as_ptr();
			(f.glShaderSource)(s, 1, &p, std::ptr::null());
			(f.glCompileShader)(s);
			s
		}
	}

	unsafe fn init_ff(&mut self) {
		unsafe {
			let vs = self.compile(0x8b31, FF_VERT);
			let fs = self.compile(0x8b30, FF_FRAG);
			let f = &self.f;
			let p = (f.glCreateProgram)();
			(f.glAttachShader)(p, vs);
			(f.glAttachShader)(p, fs);
			(f.glLinkProgram)(p);
			let loc = |n: &str| {
				let c = CString::new(n).unwrap();
				(f.glGetUniformLocation)(p, c.as_ptr())
			};
			self.u = FfUniforms {
				mvp: loc("uMvp"),
				tex_mat0: loc("uTexMat0"),
				tex_mat1: loc("uTexMat1"),
				use_tex: loc("uUseTex"),
				use_tex1: loc("uUseTex1"),
				alpha_test: loc("uAlphaTest"),
				alpha_ref: loc("uAlphaRef"),
				fog_enabled: loc("uFogEnabled"),
				fog_color: loc("uFogColor"),
				fog_start: loc("uFogStart"),
				fog_end: loc("uFogEnd"),
			};
			(f.glUseProgram)(p);
			(f.glUniform1i)(loc("uTex"), 0);
			(f.glUniform1i)(loc("uTex1"), 1);
			self.ff_program = p;
			self.last_program = p;
			let mut vao = 0;
			(f.glGenVertexArrays)(1, &mut vao);
			let mut vbo = 0;
			(f.glGenBuffers)(1, &mut vbo);
			(f.glBindVertexArray)(vao);
			(f.glBindBuffer)(ARRAY_BUFFER, vbo);
			let stride = 11 * 4;
			for (i, (n, off)) in [(3, 0), (2, 3), (4, 5), (2, 9)].iter().enumerate() {
				(f.glEnableVertexAttribArray)(i as u32);
				(f.glVertexAttribPointer)(i as u32, *n, FLOAT, 0, stride, (*off * 4) as *const c_void);
			}
			(f.glBindVertexArray)(0);
			self.ff_vao = vao;
			self.ff_vbo = vbo;
		}
	}

	fn fbo(&self, f: Option<Handle>) -> u32 {
		f.unwrap_or(self.default_fbo)
	}
}

fn b(v: bool) -> u8 {
	v as u8
}

impl GlBackend for Gles {
	fn is_real(&self) -> bool {
		true
	}
	fn create_texture(&mut self) -> Option<Handle> {
		let mut t = 0;
		unsafe { (self.f.glGenTextures)(1, &mut t) };
		Some(t)
	}
	fn delete_texture(&mut self, t: Handle) {
		unsafe { (self.f.glDeleteTextures)(1, &t) }
	}
	fn active_texture(&mut self, unit: u32) {
		unsafe { (self.f.glActiveTexture)(unit) }
	}
	fn bind_texture(&mut self, target: u32, t: Option<Handle>) {
		unsafe { (self.f.glBindTexture)(target, t.unwrap_or(0)) }
	}
	fn tex_parameter_i(&mut self, target: u32, pname: u32, v: i32) {
		unsafe { (self.f.glTexParameteri)(target, pname, v) }
	}
	fn tex_parameter_f(&mut self, target: u32, pname: u32, v: f32) {
		unsafe { (self.f.glTexParameterf)(target, pname, v) }
	}
	fn tex_image_2d(&mut self, target: u32, level: i32, w: i32, h: i32, border: i32, rgba: Option<&[u8]>) {
		let p = rgba.map(|d| d.as_ptr() as *const c_void).unwrap_or(std::ptr::null());
		if let Some(d) = rgba {
			if d.len() < (w * h * 4) as usize {
				return;
			}
		}
		unsafe { (self.f.glTexImage2D)(target, level, RGBA as i32, w, h, border, RGBA, UNSIGNED_BYTE, p) }
	}
	fn tex_sub_image_2d(&mut self, target: u32, level: i32, x: i32, y: i32, w: i32, h: i32, rgba: &[u8]) {
		if rgba.len() < (w * h * 4) as usize {
			return;
		}
		unsafe { (self.f.glTexSubImage2D)(target, level, x, y, w, h, RGBA, UNSIGNED_BYTE, rgba.as_ptr() as *const c_void) }
	}
	fn copy_tex_sub_image_2d(&mut self, a: [i32; 8]) {
		unsafe { (self.f.glCopyTexSubImage2D)(a[0] as u32, a[1], a[2], a[3], a[4], a[5], a[6], a[7]) }
	}
	fn generate_mipmap(&mut self, target: u32) {
		unsafe { (self.f.glGenerateMipmap)(target) }
	}
	fn enable(&mut self, cap: u32) {
		if cap == 0x0c11 {
			self.scissor_on = true;
		}
		unsafe { (self.f.glEnable)(cap) }
	}
	fn disable(&mut self, cap: u32) {
		if cap == 0x0c11 {
			self.scissor_on = false;
		}
		unsafe { (self.f.glDisable)(cap) }
	}
	fn clear_color(&mut self, r: f32, g: f32, bl: f32, a: f32) {
		self.clear_color = [r, g, bl, a];
		unsafe { (self.f.glClearColor)(r, g, bl, a) }
	}
	fn clear_depth(&mut self, d: f32) {
		unsafe { (self.f.glClearDepthf)(d) }
	}
	fn clear(&mut self, mask: u32) {
		unsafe { (self.f.glClear)(mask) }
	}
	fn viewport(&mut self, x: i32, y: i32, w: i32, h: i32) {
		unsafe { (self.f.glViewport)(x, y, w, h) }
	}
	fn scissor(&mut self, x: i32, y: i32, w: i32, h: i32) {
		unsafe { (self.f.glScissor)(x, y, w, h) }
	}
	fn blend_func_separate(&mut self, s0: u32, d0: u32, s1: u32, d1: u32) {
		unsafe { (self.f.glBlendFuncSeparate)(s0, d0, s1, d1) }
	}
	fn depth_func(&mut self, f: u32) {
		unsafe { (self.f.glDepthFunc)(f) }
	}
	fn depth_mask(&mut self, m: bool) {
		unsafe { (self.f.glDepthMask)(b(m)) }
	}
	fn color_mask(&mut self, r: bool, g: bool, bl: bool, a: bool) {
		self.color_mask = [r, g, bl, a];
		unsafe { (self.f.glColorMask)(b(r), b(g), b(bl), b(a)) }
	}
	fn cull_face(&mut self, f: u32) {
		unsafe { (self.f.glCullFace)(f) }
	}
	fn polygon_offset(&mut self, f: f32, u: f32) {
		unsafe { (self.f.glPolygonOffset)(f, u) }
	}
	fn line_width(&mut self, w: f32) {
		unsafe { (self.f.glLineWidth)(w) }
	}
	fn stencil_func(&mut self, f: u32, r: i32, m: u32) {
		unsafe { (self.f.glStencilFunc)(f, r, m) }
	}
	fn stencil_op(&mut self, a: u32, bb: u32, c: u32) {
		unsafe { (self.f.glStencilOp)(a, bb, c) }
	}
	fn stencil_mask(&mut self, m: u32) {
		unsafe { (self.f.glStencilMask)(m) }
	}
	fn clear_stencil(&mut self, s: i32) {
		unsafe { (self.f.glClearStencil)(s) }
	}
	fn get_error(&mut self) -> u32 {
		unsafe { (self.f.glGetError)() }
	}
	fn max_texture_size(&mut self) -> i32 {
		let mut v = 0;
		unsafe { (self.f.glGetIntegerv)(0x0d33, &mut v) };
		if v > 0 { v } else { 4096 }
	}
	fn flush(&mut self) {
		unsafe { (self.f.glFlush)() }
	}
	fn finish(&mut self) {
		unsafe { (self.f.glFinish)() }
	}
	fn draw_ff(&mut self, d: &FfDraw) {
		let f = &self.f;
		let prog = d.program.unwrap_or(self.ff_program);
		unsafe {
			if prog != self.last_program {
				(f.glUseProgram)(prog);
				self.last_program = prog;
			}
			(f.glUniformMatrix4fv)(self.u.mvp, 1, 0, d.mvp.as_ptr());
			if prog == self.ff_program {
				(f.glUniform1i)(self.u.use_tex, d.use_tex as i32);
				if d.use_tex {
					(f.glUniformMatrix4fv)(self.u.tex_mat0, 1, 0, d.tex_mat0.as_ptr());
				}
				(f.glUniform1i)(self.u.use_tex1, d.use_tex1 as i32);
				if d.use_tex1 {
					(f.glUniformMatrix4fv)(self.u.tex_mat1, 1, 0, d.tex_mat1.as_ptr());
				}
				(f.glUniform1i)(self.u.alpha_test, d.alpha_test as i32);
				(f.glUniform1f)(self.u.alpha_ref, d.alpha_ref);
				(f.glUniform1i)(self.u.fog_enabled, d.fog as i32);
				(f.glUniform4fv)(self.u.fog_color, 1, d.fog_color.as_ptr());
				(f.glUniform1f)(self.u.fog_start, d.fog_start);
				(f.glUniform1f)(self.u.fog_end, d.fog_end);
			}
			let bytes = d.verts.len() * 4;
			(f.glBindVertexArray)(self.ff_vao);
			(f.glBindBuffer)(ARRAY_BUFFER, self.ff_vbo);
			if bytes > self.ff_cap {
				let cap = bytes.max(self.ff_cap * 2).max(65536);
				(f.glBufferData)(ARRAY_BUFFER, cap as isize, std::ptr::null(), 0x88e8); // DYNAMIC_DRAW
				self.ff_cap = cap;
			}
			(f.glBufferSubData)(ARRAY_BUFFER, 0, bytes as isize, d.verts.as_ptr() as *const c_void);
			(f.glDrawArrays)(d.mode, 0, (d.verts.len() / 11) as i32);
			(f.glBindVertexArray)(0);
			if self.check {
				let e = (f.glGetError)();
				let st = (f.glCheckFramebufferStatus)(FRAMEBUFFER);
				if self.frames_presented == 150 {
					let mut vp = [0i32; 4];
					(f.glGetIntegerv)(0x0ba2, vp.as_mut_ptr());
					let mut tex = 0;
					(f.glGetIntegerv)(0x8069, &mut tex);
					let v0 = &d.verts[..11.min(d.verts.len())];
					eprintln!("[gles150] fbo={} vp={vp:?} tex={tex} use_tex={} n={} mode={} v0={v0:?} mvp0={:?}", self.bound_fbo, d.use_tex, d.verts.len() / 11, d.mode, &d.mvp[..4]);
				}
				if e != 0 || st != 0x8cd5 {
					eprintln!("[gles] draw mode={} verts={} err=0x{e:x} fbo={} status=0x{st:x} prog={prog}", d.mode, d.verts.len() / 11, self.bound_fbo);
				}
			}
		}
	}
	fn draw_arrays(&mut self, mode: u32, first: i32, count: i32) {
		unsafe { (self.f.glDrawArrays)(mode, first, count) }
	}
	fn create_buffer(&mut self) -> Option<Handle> {
		let mut v = 0;
		unsafe { (self.f.glGenBuffers)(1, &mut v) };
		Some(v)
	}
	fn delete_buffer(&mut self, bb: Handle) {
		unsafe { (self.f.glDeleteBuffers)(1, &bb) }
	}
	fn bind_buffer(&mut self, target: u32, bb: Option<Handle>) {
		unsafe { (self.f.glBindBuffer)(target, bb.unwrap_or(0)) }
	}
	fn buffer_data(&mut self, target: u32, data: &[u8], usage: u32) {
		unsafe { (self.f.glBufferData)(target, data.len() as isize, data.as_ptr() as *const c_void, usage) }
	}
	fn create_shader(&mut self, kind: u32) -> Option<Handle> {
		Some(unsafe { (self.f.glCreateShader)(kind) })
	}
	fn shader_source(&mut self, s: Handle, src: &str) {
		let c = CString::new(src.replace('\0', "")).unwrap();
		let p = c.as_ptr();
		unsafe { (self.f.glShaderSource)(s, 1, &p, std::ptr::null()) }
	}
	fn compile_shader(&mut self, s: Handle) {
		unsafe { (self.f.glCompileShader)(s) }
	}
	fn create_program(&mut self) -> Option<Handle> {
		Some(unsafe { (self.f.glCreateProgram)() })
	}
	fn attach_shader(&mut self, p: Handle, s: Handle) {
		unsafe { (self.f.glAttachShader)(p, s) }
	}
	fn link_program(&mut self, p: Handle) {
		unsafe { (self.f.glLinkProgram)(p) }
	}
	fn use_program(&mut self, p: Option<Handle>) {
		let p = p.unwrap_or(0);
		self.last_program = p;
		unsafe { (self.f.glUseProgram)(p) }
	}
	fn uniform_location(&mut self, p: Handle, name: &str) -> Option<Handle> {
		let c = CString::new(name).ok()?;
		let l = unsafe { (self.f.glGetUniformLocation)(p, c.as_ptr()) };
		if l < 0 { None } else { Some(l as u32) }
	}
	fn uniform_1i(&mut self, loc: Handle, v: i32) {
		unsafe { (self.f.glUniform1i)(loc as i32, v) }
	}
	fn uniform_1f(&mut self, loc: Handle, v: f32) {
		unsafe { (self.f.glUniform1f)(loc as i32, v) }
	}
	fn create_framebuffer(&mut self) -> Option<Handle> {
		let mut v = 0;
		unsafe { (self.f.glGenFramebuffers)(1, &mut v) };
		Some(v)
	}
	fn delete_framebuffer(&mut self, fb: Handle) {
		unsafe { (self.f.glDeleteFramebuffers)(1, &fb) }
	}
	fn bind_framebuffer(&mut self, target: u32, fb: Option<Handle>) {
		let id = self.fbo(fb);
		self.bound_fbo = id;
		unsafe { (self.f.glBindFramebuffer)(target, id) }
	}
	fn framebuffer_texture_2d(&mut self, target: u32, att: u32, textarget: u32, t: Option<Handle>, level: i32) {
		unsafe { (self.f.glFramebufferTexture2D)(target, att, textarget, t.unwrap_or(0), level) }
	}
	fn check_framebuffer_status(&mut self, target: u32) -> u32 {
		unsafe { (self.f.glCheckFramebufferStatus)(target) }
	}
	fn create_renderbuffer(&mut self) -> Option<Handle> {
		let mut v = 0;
		unsafe { (self.f.glGenRenderbuffers)(1, &mut v) };
		Some(v)
	}
	fn delete_renderbuffer(&mut self, r: Handle) {
		unsafe { (self.f.glDeleteRenderbuffers)(1, &r) }
	}
	fn bind_renderbuffer(&mut self, target: u32, r: Option<Handle>) {
		unsafe { (self.f.glBindRenderbuffer)(target, r.unwrap_or(0)) }
	}
	fn renderbuffer_storage(&mut self, target: u32, fmt: u32, w: i32, h: i32) {
		unsafe { (self.f.glRenderbufferStorage)(target, fmt, w, h) }
	}
	fn framebuffer_renderbuffer(&mut self, target: u32, att: u32, rbtarget: u32, r: Option<Handle>) {
		unsafe { (self.f.glFramebufferRenderbuffer)(target, att, rbtarget, r.unwrap_or(0)) }
	}
	// TS forceOpaqueBackbufferAlpha: alpha 1 everywhere so the page compositor shows no holes
	fn present(&mut self, _w: i32, _h: i32) {
		let f = &self.f;
		unsafe {
			if self.bound_fbo != self.default_fbo {
				(f.glBindFramebuffer)(FRAMEBUFFER, self.default_fbo);
			}
			if self.scissor_on {
				(f.glDisable)(0x0c11);
			}
			(f.glColorMask)(0, 0, 0, 1);
			(f.glClearColor)(0.0, 0.0, 0.0, 1.0);
			(f.glClear)(0x4000);
			let m = self.color_mask;
			(f.glColorMask)(b(m[0]), b(m[1]), b(m[2]), b(m[3]));
			let c = self.clear_color;
			(f.glClearColor)(c[0], c[1], c[2], c[3]);
			if self.scissor_on {
				(f.glEnable)(0x0c11);
			}
			if self.bound_fbo != self.default_fbo {
				(f.glBindFramebuffer)(FRAMEBUFFER, self.bound_fbo);
			}
		}
		self.frames_presented += 1;
	}
	fn resize(&mut self, w: i32, h: i32) {
		if self.own_target.is_some() {
			let prev = self.bound_fbo;
			unsafe {
				self.make_target(w, h);
				(self.f.glBindFramebuffer)(FRAMEBUFFER, if prev == 0 { self.default_fbo } else { prev });
			}
		}
	}
	fn read_frame(&mut self, w: i32, h: i32) -> Option<Vec<u8>> {
		let mut px = vec![0u8; (w * h * 4) as usize];
		let f = &self.f;
		unsafe {
			(f.glBindFramebuffer)(FRAMEBUFFER, self.default_fbo);
			(f.glReadPixels)(0, 0, w, h, RGBA, UNSIGNED_BYTE, px.as_mut_ptr() as *mut c_void);
			(f.glBindFramebuffer)(FRAMEBUFFER, self.bound_fbo);
		}
		Some(px)
	}
}

pub const _TEXTURE_2D: E = TEXTURE_2D;
