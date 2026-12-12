// WebGL2 backend for the wasm32 build. Every GlBackend call goes to a JS object (VibeGl in
// src/nt/java/rustGl.ts) that owns the WebGL2RenderingContext of the worker's OffscreenCanvas
// and maps integer handles to WebGL objects. Slices pass as views into wasm memory, so a draw
// copies its vertices once, into the GPU buffer.

use wasm_bindgen::prelude::*;

use crate::gl::{FfDraw, GlBackend, Handle};

#[wasm_bindgen]
extern "C" {
	pub type VibeGl;

	#[wasm_bindgen(method, js_name = createTexture)]
	fn create_texture(this: &VibeGl) -> u32;
	#[wasm_bindgen(method, js_name = deleteTexture)]
	fn delete_texture(this: &VibeGl, t: u32);
	#[wasm_bindgen(method, js_name = activeTexture)]
	fn active_texture(this: &VibeGl, unit: u32);
	#[wasm_bindgen(method, js_name = bindTexture)]
	fn bind_texture(this: &VibeGl, target: u32, t: u32);
	#[wasm_bindgen(method, js_name = texParameteri)]
	fn tex_parameter_i(this: &VibeGl, target: u32, pname: u32, v: i32);
	#[wasm_bindgen(method, js_name = texParameterf)]
	fn tex_parameter_f(this: &VibeGl, target: u32, pname: u32, v: f32);
	#[wasm_bindgen(method, js_name = texImage2D)]
	fn tex_image_2d(this: &VibeGl, target: u32, level: i32, w: i32, h: i32, border: i32, rgba: Option<Vec<u8>>);
	#[wasm_bindgen(method, js_name = texImage2DView)]
	fn tex_image_2d_view(this: &VibeGl, target: u32, level: i32, w: i32, h: i32, border: i32, rgba: &[u8]);
	#[wasm_bindgen(method, js_name = texSubImage2D)]
	fn tex_sub_image_2d(this: &VibeGl, target: u32, level: i32, x: i32, y: i32, w: i32, h: i32, rgba: &[u8]);
	#[wasm_bindgen(method, js_name = copyTexSubImage2D)]
	fn copy_tex_sub_image_2d(this: &VibeGl, a: &[i32]);
	#[wasm_bindgen(method, js_name = generateMipmap)]
	fn generate_mipmap(this: &VibeGl, target: u32);
	#[wasm_bindgen(method)]
	fn enable(this: &VibeGl, cap: u32);
	#[wasm_bindgen(method)]
	fn disable(this: &VibeGl, cap: u32);
	#[wasm_bindgen(method, js_name = clearColor)]
	fn clear_color(this: &VibeGl, r: f32, g: f32, b: f32, a: f32);
	#[wasm_bindgen(method, js_name = clearDepth)]
	fn clear_depth(this: &VibeGl, d: f32);
	#[wasm_bindgen(method)]
	fn clear(this: &VibeGl, mask: u32);
	#[wasm_bindgen(method)]
	fn viewport(this: &VibeGl, x: i32, y: i32, w: i32, h: i32);
	#[wasm_bindgen(method)]
	fn scissor(this: &VibeGl, x: i32, y: i32, w: i32, h: i32);
	#[wasm_bindgen(method, js_name = blendFuncSeparate)]
	fn blend_func_separate(this: &VibeGl, s0: u32, d0: u32, s1: u32, d1: u32);
	#[wasm_bindgen(method, js_name = depthFunc)]
	fn depth_func(this: &VibeGl, f: u32);
	#[wasm_bindgen(method, js_name = depthMask)]
	fn depth_mask(this: &VibeGl, m: bool);
	#[wasm_bindgen(method, js_name = colorMask)]
	fn color_mask(this: &VibeGl, r: bool, g: bool, b: bool, a: bool);
	#[wasm_bindgen(method, js_name = cullFace)]
	fn cull_face(this: &VibeGl, f: u32);
	#[wasm_bindgen(method, js_name = polygonOffset)]
	fn polygon_offset(this: &VibeGl, f: f32, u: f32);
	#[wasm_bindgen(method, js_name = lineWidth)]
	fn line_width(this: &VibeGl, w: f32);
	#[wasm_bindgen(method, js_name = stencilFunc)]
	fn stencil_func(this: &VibeGl, f: u32, r: i32, m: u32);
	#[wasm_bindgen(method, js_name = stencilOp)]
	fn stencil_op(this: &VibeGl, a: u32, b: u32, c: u32);
	#[wasm_bindgen(method, js_name = stencilMask)]
	fn stencil_mask(this: &VibeGl, m: u32);
	#[wasm_bindgen(method, js_name = clearStencil)]
	fn clear_stencil(this: &VibeGl, s: i32);
	#[wasm_bindgen(method, js_name = getError)]
	fn get_error(this: &VibeGl) -> u32;
	#[wasm_bindgen(method, js_name = maxTextureSize)]
	fn max_texture_size(this: &VibeGl) -> i32;
	#[wasm_bindgen(method)]
	fn flush(this: &VibeGl);
	#[wasm_bindgen(method)]
	fn finish(this: &VibeGl);
	// verts: 11 floats per vertex; mats: mvp, tex0, tex1 (48 floats); flags bit 0 use_tex,
	// 1 use_tex1, 2 alpha_test, 3 fog; params: alpha_ref, fog r g b a, fog_start, fog_end
	#[wasm_bindgen(method, js_name = drawFf)]
	fn draw_ff(this: &VibeGl, mode: u32, verts: &[f32], mats: &[f32], flags: u32, params: &[f32], program: u32);
	#[wasm_bindgen(method, js_name = drawArrays)]
	fn draw_arrays(this: &VibeGl, mode: u32, first: i32, count: i32);
	#[wasm_bindgen(method, js_name = createBuffer)]
	fn create_buffer(this: &VibeGl) -> u32;
	#[wasm_bindgen(method, js_name = deleteBuffer)]
	fn delete_buffer(this: &VibeGl, b: u32);
	#[wasm_bindgen(method, js_name = bindBuffer)]
	fn bind_buffer(this: &VibeGl, target: u32, b: u32);
	#[wasm_bindgen(method, js_name = bufferData)]
	fn buffer_data(this: &VibeGl, target: u32, data: &[u8], usage: u32);
	#[wasm_bindgen(method, js_name = createShader)]
	fn create_shader(this: &VibeGl, kind: u32) -> u32;
	#[wasm_bindgen(method, js_name = shaderSource)]
	fn shader_source(this: &VibeGl, s: u32, src: &str);
	#[wasm_bindgen(method, js_name = compileShader)]
	fn compile_shader(this: &VibeGl, s: u32);
	#[wasm_bindgen(method, js_name = createProgram)]
	fn create_program(this: &VibeGl) -> u32;
	#[wasm_bindgen(method, js_name = attachShader)]
	fn attach_shader(this: &VibeGl, p: u32, s: u32);
	#[wasm_bindgen(method, js_name = linkProgram)]
	fn link_program(this: &VibeGl, p: u32);
	#[wasm_bindgen(method, js_name = useProgram)]
	fn use_program(this: &VibeGl, p: u32);
	#[wasm_bindgen(method, js_name = uniformLocation)]
	fn uniform_location(this: &VibeGl, p: u32, name: &str) -> u32;
	#[wasm_bindgen(method, js_name = uniform1i)]
	fn uniform_1i(this: &VibeGl, loc: u32, v: i32);
	#[wasm_bindgen(method, js_name = uniform1f)]
	fn uniform_1f(this: &VibeGl, loc: u32, v: f32);
	#[wasm_bindgen(method, js_name = createFramebuffer)]
	fn create_framebuffer(this: &VibeGl) -> u32;
	#[wasm_bindgen(method, js_name = deleteFramebuffer)]
	fn delete_framebuffer(this: &VibeGl, f: u32);
	#[wasm_bindgen(method, js_name = bindFramebuffer)]
	fn bind_framebuffer(this: &VibeGl, target: u32, f: u32);
	#[wasm_bindgen(method, js_name = framebufferTexture2D)]
	fn framebuffer_texture_2d(this: &VibeGl, target: u32, att: u32, textarget: u32, t: u32, level: i32);
	#[wasm_bindgen(method, js_name = checkFramebufferStatus)]
	fn check_framebuffer_status(this: &VibeGl, target: u32) -> u32;
	#[wasm_bindgen(method, js_name = createRenderbuffer)]
	fn create_renderbuffer(this: &VibeGl) -> u32;
	#[wasm_bindgen(method, js_name = deleteRenderbuffer)]
	fn delete_renderbuffer(this: &VibeGl, r: u32);
	#[wasm_bindgen(method, js_name = bindRenderbuffer)]
	fn bind_renderbuffer(this: &VibeGl, target: u32, r: u32);
	#[wasm_bindgen(method, js_name = renderbufferStorage)]
	fn renderbuffer_storage(this: &VibeGl, target: u32, fmt: u32, w: i32, h: i32);
	#[wasm_bindgen(method, js_name = framebufferRenderbuffer)]
	fn framebuffer_renderbuffer(this: &VibeGl, target: u32, att: u32, rbtarget: u32, r: u32);
	#[wasm_bindgen(method)]
	fn present(this: &VibeGl, w: i32, h: i32);
	#[wasm_bindgen(method)]
	fn resize(this: &VibeGl, w: i32, h: i32);
}

// handle 0 means "none" on both sides
fn h(v: u32) -> Option<Handle> {
	if v == 0 { None } else { Some(v) }
}

pub struct WebGl {
	js: VibeGl,
	mats: [f32; 48],
}

impl WebGl {
	pub fn new(js: VibeGl) -> WebGl {
		WebGl { js, mats: [0.0; 48] }
	}
}

impl GlBackend for WebGl {
	fn is_real(&self) -> bool {
		true
	}
	fn create_texture(&mut self) -> Option<Handle> {
		h(self.js.create_texture())
	}
	fn delete_texture(&mut self, t: Handle) {
		self.js.delete_texture(t)
	}
	fn active_texture(&mut self, unit: u32) {
		self.js.active_texture(unit)
	}
	fn bind_texture(&mut self, target: u32, t: Option<Handle>) {
		self.js.bind_texture(target, t.unwrap_or(0))
	}
	fn tex_parameter_i(&mut self, target: u32, pname: u32, v: i32) {
		self.js.tex_parameter_i(target, pname, v)
	}
	fn tex_parameter_f(&mut self, target: u32, pname: u32, v: f32) {
		self.js.tex_parameter_f(target, pname, v)
	}
	fn tex_image_2d(&mut self, target: u32, level: i32, w: i32, h: i32, border: i32, rgba: Option<&[u8]>) {
		match rgba {
			Some(d) => self.js.tex_image_2d_view(target, level, w, h, border, d),
			None => self.js.tex_image_2d(target, level, w, h, border, None),
		}
	}
	fn tex_sub_image_2d(&mut self, target: u32, level: i32, x: i32, y: i32, w: i32, h: i32, rgba: &[u8]) {
		self.js.tex_sub_image_2d(target, level, x, y, w, h, rgba)
	}
	fn copy_tex_sub_image_2d(&mut self, a: [i32; 8]) {
		self.js.copy_tex_sub_image_2d(&a)
	}
	fn generate_mipmap(&mut self, target: u32) {
		self.js.generate_mipmap(target)
	}
	fn enable(&mut self, cap: u32) {
		self.js.enable(cap)
	}
	fn disable(&mut self, cap: u32) {
		self.js.disable(cap)
	}
	fn clear_color(&mut self, r: f32, g: f32, b: f32, a: f32) {
		self.js.clear_color(r, g, b, a)
	}
	fn clear_depth(&mut self, d: f32) {
		self.js.clear_depth(d)
	}
	fn clear(&mut self, mask: u32) {
		self.js.clear(mask)
	}
	fn viewport(&mut self, x: i32, y: i32, w: i32, h: i32) {
		self.js.viewport(x, y, w, h)
	}
	fn scissor(&mut self, x: i32, y: i32, w: i32, h: i32) {
		self.js.scissor(x, y, w, h)
	}
	fn blend_func_separate(&mut self, s0: u32, d0: u32, s1: u32, d1: u32) {
		self.js.blend_func_separate(s0, d0, s1, d1)
	}
	fn depth_func(&mut self, f: u32) {
		self.js.depth_func(f)
	}
	fn depth_mask(&mut self, m: bool) {
		self.js.depth_mask(m)
	}
	fn color_mask(&mut self, r: bool, g: bool, b: bool, a: bool) {
		self.js.color_mask(r, g, b, a)
	}
	fn cull_face(&mut self, f: u32) {
		self.js.cull_face(f)
	}
	fn polygon_offset(&mut self, f: f32, u: f32) {
		self.js.polygon_offset(f, u)
	}
	fn line_width(&mut self, w: f32) {
		self.js.line_width(w)
	}
	fn stencil_func(&mut self, f: u32, r: i32, m: u32) {
		self.js.stencil_func(f, r, m)
	}
	fn stencil_op(&mut self, a: u32, b: u32, c: u32) {
		self.js.stencil_op(a, b, c)
	}
	fn stencil_mask(&mut self, m: u32) {
		self.js.stencil_mask(m)
	}
	fn clear_stencil(&mut self, s: i32) {
		self.js.clear_stencil(s)
	}
	fn get_error(&mut self) -> u32 {
		self.js.get_error()
	}
	fn max_texture_size(&mut self) -> i32 {
		self.js.max_texture_size()
	}
	fn flush(&mut self) {
		self.js.flush()
	}
	fn finish(&mut self) {
		self.js.finish()
	}
	fn draw_ff(&mut self, d: &FfDraw) {
		self.mats[..16].copy_from_slice(d.mvp);
		self.mats[16..32].copy_from_slice(d.tex_mat0);
		self.mats[32..].copy_from_slice(d.tex_mat1);
		let flags = d.use_tex as u32 | (d.use_tex1 as u32) << 1 | (d.alpha_test as u32) << 2 | (d.fog as u32) << 3;
		let p = [d.alpha_ref, d.fog_color[0], d.fog_color[1], d.fog_color[2], d.fog_color[3], d.fog_start, d.fog_end];
		self.js.draw_ff(d.mode, d.verts, &self.mats, flags, &p, d.program.unwrap_or(0));
	}
	fn draw_arrays(&mut self, mode: u32, first: i32, count: i32) {
		self.js.draw_arrays(mode, first, count)
	}
	fn create_buffer(&mut self) -> Option<Handle> {
		h(self.js.create_buffer())
	}
	fn delete_buffer(&mut self, b: Handle) {
		self.js.delete_buffer(b)
	}
	fn bind_buffer(&mut self, target: u32, b: Option<Handle>) {
		self.js.bind_buffer(target, b.unwrap_or(0))
	}
	fn buffer_data(&mut self, target: u32, data: &[u8], usage: u32) {
		self.js.buffer_data(target, data, usage)
	}
	fn create_shader(&mut self, kind: u32) -> Option<Handle> {
		h(self.js.create_shader(kind))
	}
	fn shader_source(&mut self, s: Handle, src: &str) {
		self.js.shader_source(s, src)
	}
	fn compile_shader(&mut self, s: Handle) {
		self.js.compile_shader(s)
	}
	fn create_program(&mut self) -> Option<Handle> {
		h(self.js.create_program())
	}
	fn attach_shader(&mut self, p: Handle, s: Handle) {
		self.js.attach_shader(p, s)
	}
	fn link_program(&mut self, p: Handle) {
		self.js.link_program(p)
	}
	fn use_program(&mut self, p: Option<Handle>) {
		self.js.use_program(p.unwrap_or(0))
	}
	fn uniform_location(&mut self, p: Handle, name: &str) -> Option<Handle> {
		h(self.js.uniform_location(p, name))
	}
	fn uniform_1i(&mut self, loc: Handle, v: i32) {
		self.js.uniform_1i(loc, v)
	}
	fn uniform_1f(&mut self, loc: Handle, v: f32) {
		self.js.uniform_1f(loc, v)
	}
	fn create_framebuffer(&mut self) -> Option<Handle> {
		h(self.js.create_framebuffer())
	}
	fn delete_framebuffer(&mut self, f: Handle) {
		self.js.delete_framebuffer(f)
	}
	fn bind_framebuffer(&mut self, target: u32, f: Option<Handle>) {
		self.js.bind_framebuffer(target, f.unwrap_or(0))
	}
	fn framebuffer_texture_2d(&mut self, target: u32, att: u32, textarget: u32, t: Option<Handle>, level: i32) {
		self.js.framebuffer_texture_2d(target, att, textarget, t.unwrap_or(0), level)
	}
	fn check_framebuffer_status(&mut self, target: u32) -> u32 {
		self.js.check_framebuffer_status(target)
	}
	fn create_renderbuffer(&mut self) -> Option<Handle> {
		h(self.js.create_renderbuffer())
	}
	fn delete_renderbuffer(&mut self, r: Handle) {
		self.js.delete_renderbuffer(r)
	}
	fn bind_renderbuffer(&mut self, target: u32, r: Option<Handle>) {
		self.js.bind_renderbuffer(target, r.unwrap_or(0))
	}
	fn renderbuffer_storage(&mut self, target: u32, fmt: u32, w: i32, h: i32) {
		self.js.renderbuffer_storage(target, fmt, w, h)
	}
	fn framebuffer_renderbuffer(&mut self, target: u32, att: u32, rbtarget: u32, r: Option<Handle>) {
		self.js.framebuffer_renderbuffer(target, att, rbtarget, r.unwrap_or(0))
	}
	fn present(&mut self, w: i32, h: i32) {
		self.js.present(w, h)
	}
	fn resize(&mut self, w: i32, h: i32) {
		self.js.resize(w, h)
	}
}
