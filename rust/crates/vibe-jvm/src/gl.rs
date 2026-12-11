// The GPU side of the LWJGL bridge. The calls are the WebGL2 / OpenGL ES 3.0 subset that
// src/nt/java/lwjglBridge.ts issues, so one bridge drives every backend: NullGl (headless,
// state only), the EGL/GLES3 backend on native hosts (gl_egl.rs) and WebGL2 through host
// imports on wasm32.

pub type Handle = u32;

// one fixed-function draw: 11 floats per vertex (x y z, u v, r g b a, u1 v1)
pub struct FfDraw<'a> {
	pub mode: u32,
	pub verts: &'a [f32],
	pub mvp: &'a [f32; 16],
	pub tex_mat0: &'a [f32; 16],
	pub tex_mat1: &'a [f32; 16],
	pub use_tex: bool,
	pub use_tex1: bool,
	pub alpha_test: bool,
	pub alpha_ref: f32,
	pub fog: bool,
	pub fog_color: [f32; 4],
	pub fog_start: f32,
	pub fog_end: f32,
	// a user program bound with glUseProgram, drawn with the same attribute layout
	pub program: Option<Handle>,
}

#[allow(unused_variables)]
pub trait GlBackend {
	fn create_texture(&mut self) -> Option<Handle> {
		None
	}
	fn delete_texture(&mut self, t: Handle) {}
	fn active_texture(&mut self, unit: u32) {}
	fn bind_texture(&mut self, target: u32, t: Option<Handle>) {}
	fn tex_parameter_i(&mut self, target: u32, pname: u32, v: i32) {}
	fn tex_parameter_f(&mut self, target: u32, pname: u32, v: f32) {}
	fn tex_image_2d(&mut self, target: u32, level: i32, w: i32, h: i32, border: i32, rgba: Option<&[u8]>) {}
	fn tex_sub_image_2d(&mut self, target: u32, level: i32, x: i32, y: i32, w: i32, h: i32, rgba: &[u8]) {}
	fn copy_tex_sub_image_2d(&mut self, a: [i32; 8]) {}
	fn generate_mipmap(&mut self, target: u32) {}
	fn enable(&mut self, cap: u32) {}
	fn disable(&mut self, cap: u32) {}
	fn clear_color(&mut self, r: f32, g: f32, b: f32, a: f32) {}
	fn clear_depth(&mut self, d: f32) {}
	fn clear(&mut self, mask: u32) {}
	fn viewport(&mut self, x: i32, y: i32, w: i32, h: i32) {}
	fn scissor(&mut self, x: i32, y: i32, w: i32, h: i32) {}
	fn blend_func_separate(&mut self, s0: u32, d0: u32, s1: u32, d1: u32) {}
	fn depth_func(&mut self, f: u32) {}
	fn depth_mask(&mut self, m: bool) {}
	fn color_mask(&mut self, r: bool, g: bool, b: bool, a: bool) {}
	fn cull_face(&mut self, f: u32) {}
	fn polygon_offset(&mut self, f: f32, u: f32) {}
	fn line_width(&mut self, w: f32) {}
	fn stencil_func(&mut self, f: u32, r: i32, m: u32) {}
	fn stencil_op(&mut self, a: u32, b: u32, c: u32) {}
	fn stencil_mask(&mut self, m: u32) {}
	fn clear_stencil(&mut self, s: i32) {}
	fn get_error(&mut self) -> u32 {
		0
	}
	fn max_texture_size(&mut self) -> i32 {
		4096
	}
	fn flush(&mut self) {}
	fn finish(&mut self) {}
	fn draw_ff(&mut self, d: &FfDraw) {}
	// glDrawArrays with no client arrays enabled (draws whatever the guest bound itself)
	fn draw_arrays(&mut self, mode: u32, first: i32, count: i32) {}
	fn create_buffer(&mut self) -> Option<Handle> {
		None
	}
	fn delete_buffer(&mut self, b: Handle) {}
	fn bind_buffer(&mut self, target: u32, b: Option<Handle>) {}
	fn buffer_data(&mut self, target: u32, data: &[u8], usage: u32) {}
	fn create_shader(&mut self, kind: u32) -> Option<Handle> {
		None
	}
	fn shader_source(&mut self, s: Handle, src: &str) {}
	fn compile_shader(&mut self, s: Handle) {}
	fn create_program(&mut self) -> Option<Handle> {
		None
	}
	fn attach_shader(&mut self, p: Handle, s: Handle) {}
	fn link_program(&mut self, p: Handle) {}
	fn use_program(&mut self, p: Option<Handle>) {}
	fn uniform_location(&mut self, p: Handle, name: &str) -> Option<Handle> {
		None
	}
	fn uniform_1i(&mut self, loc: Handle, v: i32) {}
	fn uniform_1f(&mut self, loc: Handle, v: f32) {}
	fn create_framebuffer(&mut self) -> Option<Handle> {
		None
	}
	fn delete_framebuffer(&mut self, f: Handle) {}
	fn bind_framebuffer(&mut self, target: u32, f: Option<Handle>) {}
	fn framebuffer_texture_2d(&mut self, target: u32, att: u32, textarget: u32, t: Option<Handle>, level: i32) {}
	fn check_framebuffer_status(&mut self, target: u32) -> u32 {
		0x8cd5
	}
	fn create_renderbuffer(&mut self) -> Option<Handle> {
		None
	}
	fn delete_renderbuffer(&mut self, r: Handle) {}
	fn bind_renderbuffer(&mut self, target: u32, r: Option<Handle>) {}
	fn renderbuffer_storage(&mut self, target: u32, fmt: u32, w: i32, h: i32) {}
	fn framebuffer_renderbuffer(&mut self, target: u32, att: u32, rbtarget: u32, r: Option<Handle>) {}
	// Display.update: make the back buffer opaque and present the frame
	fn present(&mut self, width: i32, height: i32) {}
	fn resize(&mut self, width: i32, height: i32) {}
	// RGBA rows of the presented frame, bottom row first (tests and frame dumps)
	fn read_frame(&mut self, width: i32, height: i32) -> Option<Vec<u8>> {
		None
	}
	fn is_real(&self) -> bool {
		false
	}
}

// Headless backend: keeps no GPU state; the bridge still tracks every draw it would make.
pub struct NullGl;

impl GlBackend for NullGl {}

// RGBA frame (bottom row first, as glReadPixels returns it) to a PNG file image
pub fn encode_png(w: u32, h: u32, rgba_bottom_up: &[u8]) -> Vec<u8> {
	fn crc(data: &[u8]) -> u32 {
		let mut c = !0u32;
		for &b in data {
			c ^= b as u32;
			for _ in 0..8 {
				c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
			}
		}
		!c
	}
	let mut raw = Vec::with_capacity((w * 4 + 1) as usize * h as usize);
	for y in (0..h as usize).rev() {
		raw.push(0);
		raw.extend_from_slice(&rgba_bottom_up[y * w as usize * 4..(y + 1) * w as usize * 4]);
	}
	let z = miniz_oxide::deflate::compress_to_vec_zlib(&raw, 6);
	let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
	let mut chunk = |t: &[u8], d: &[u8]| {
		out.extend_from_slice(&(d.len() as u32).to_be_bytes());
		let mut td = t.to_vec();
		td.extend_from_slice(d);
		out.extend_from_slice(&td);
		out.extend_from_slice(&crc(&td).to_be_bytes());
	};
	let mut ihdr = Vec::new();
	ihdr.extend_from_slice(&w.to_be_bytes());
	ihdr.extend_from_slice(&h.to_be_bytes());
	ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
	chunk(b"IHDR", &ihdr);
	chunk(b"IDAT", &z);
	chunk(b"IEND", &[]);
	out
}
