// LWJGL 2 bridge for Minecraft 1.12.2: Display, the GL11-GL30 fixed-function and shader
// entry points, Keyboard, Mouse, Sys and OpenAL, ported from src/nt/java/lwjglBridge.ts.
// Fixed-function state (matrix stacks, immediate mode, display lists, client arrays) lives
// here; a GlBackend executes the resulting WebGL2/GLES3-level calls.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use crate::buffers::{self, BufKind};
use crate::gl::{FfDraw, GlBackend, Handle, NullGl};
use crate::heap::{NativeData, Ref, Value, NULL};
use crate::vm::{JResult, Vm};

pub const GL_QUADS: u32 = 0x0007;
pub const GL_TRIANGLES: u32 = 0x0004;
pub const GL_MODELVIEW: u32 = 0x1700;
pub const GL_PROJECTION: u32 = 0x1701;
pub const GL_TEXTURE: u32 = 0x1702;
pub const GL_MODELVIEW_MATRIX: u32 = 0x0ba6;
pub const GL_PROJECTION_MATRIX: u32 = 0x0ba7;
pub const GL_TEXTURE_2D: u32 = 0x0de1;
pub const GL_DEPTH_TEST: u32 = 0x0b71;
pub const GL_ALPHA_TEST: u32 = 0x0bc0;
pub const GL_BLEND: u32 = 0x0be2;
pub const GL_CULL_FACE: u32 = 0x0b44;
pub const GL_SCISSOR_TEST: u32 = 0x0c11;
pub const GL_FOG: u32 = 0x0b60;
const TEXTURE1: u32 = 0x84c1;
const STRIDE: usize = 11;

type Mat = [f32; 16];

const IDENT: Mat = [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];

fn mul(a: &Mat, b: &Mat) -> Mat {
	let mut r = [0f32; 16];
	for c in 0..4 {
		let (b0, b1, b2, b3) = (b[c * 4], b[c * 4 + 1], b[c * 4 + 2], b[c * 4 + 3]);
		for row in 0..4 {
			r[c * 4 + row] = a[row] * b0 + a[4 + row] * b1 + a[8 + row] * b2 + a[12 + row] * b3;
		}
	}
	r
}

pub const DOM_CODE_TO_LWJGL_KEY: &[(&str, u8)] = &[
	("Escape", 1), ("Digit1", 2), ("Digit2", 3), ("Digit3", 4), ("Digit4", 5), ("Digit5", 6), ("Digit6", 7),
	("Digit7", 8), ("Digit8", 9), ("Digit9", 10), ("Digit0", 11), ("Minus", 12), ("Equal", 13), ("Backspace", 14),
	("Tab", 15), ("KeyQ", 16), ("KeyW", 17), ("KeyE", 18), ("KeyR", 19), ("KeyT", 20), ("KeyY", 21), ("KeyU", 22),
	("KeyI", 23), ("KeyO", 24), ("KeyP", 25), ("BracketLeft", 26), ("BracketRight", 27), ("Enter", 28),
	("ControlLeft", 29), ("KeyA", 30), ("KeyS", 31), ("KeyD", 32), ("KeyF", 33), ("KeyG", 34), ("KeyH", 35),
	("KeyJ", 36), ("KeyK", 37), ("KeyL", 38), ("Semicolon", 39), ("Quote", 40), ("Backquote", 41), ("ShiftLeft", 42),
	("Backslash", 43), ("KeyZ", 44), ("KeyX", 45), ("KeyC", 46), ("KeyV", 47), ("KeyB", 48), ("KeyN", 49), ("KeyM", 50),
	("Comma", 51), ("Period", 52), ("Slash", 53), ("ShiftRight", 54), ("AltLeft", 56), ("Space", 57), ("CapsLock", 58),
	("F1", 59), ("F2", 60), ("F3", 61), ("F4", 62), ("F5", 63), ("F6", 64), ("F7", 65), ("F8", 66), ("F9", 67),
	("F10", 68), ("F11", 87), ("F12", 88), ("ArrowUp", 200), ("ArrowLeft", 203), ("ArrowRight", 205),
	("ArrowDown", 208), ("Delete", 211),
];

const KEY_NAMES: &[(i32, &str)] = &[
	(0, "NONE"), (1, "ESCAPE"), (2, "1"), (3, "2"), (4, "3"), (5, "4"), (6, "5"), (7, "6"), (8, "7"), (9, "8"),
	(10, "9"), (11, "0"), (12, "MINUS"), (13, "EQUALS"), (14, "BACK"), (15, "TAB"), (16, "Q"), (17, "W"), (18, "E"),
	(19, "R"), (20, "T"), (21, "Y"), (22, "U"), (23, "I"), (24, "O"), (25, "P"), (26, "LBRACKET"), (27, "RBRACKET"),
	(28, "RETURN"), (29, "LCONTROL"), (30, "A"), (31, "S"), (32, "D"), (33, "F"), (34, "G"), (35, "H"), (36, "J"),
	(37, "K"), (38, "L"), (39, "SEMICOLON"), (40, "APOSTROPHE"), (41, "GRAVE"), (42, "LSHIFT"), (43, "BACKSLASH"),
	(44, "Z"), (45, "X"), (46, "C"), (47, "V"), (48, "B"), (49, "N"), (50, "M"), (51, "COMMA"), (52, "PERIOD"),
	(53, "SLASH"), (54, "RSHIFT"), (56, "LMENU"), (57, "SPACE"), (58, "CAPITAL"), (59, "F1"), (60, "F2"), (61, "F3"),
	(62, "F4"), (63, "F5"), (64, "F6"), (65, "F7"), (66, "F8"), (67, "F9"), (68, "F10"), (87, "F11"), (88, "F12"),
	(157, "RCONTROL"), (184, "RMENU"), (200, "UP"), (203, "LEFT"), (205, "RIGHT"), (208, "DOWN"), (211, "DELETE"),
];

pub fn dom_code_to_key(code: &str) -> u8 {
	DOM_CODE_TO_LWJGL_KEY.iter().find(|(c, _)| *c == code).map(|(_, k)| *k).unwrap_or(0)
}

#[derive(Clone, Copy, Debug)]
pub struct KeyEvent {
	pub key: i32,
	pub state: bool,
	pub ch: i32,
	pub nanos: i64,
}

#[derive(Clone, Copy, Debug)]
pub struct MouseEvent {
	pub button: i32,
	pub state: bool,
	pub x: i32,
	pub y: i32,
	pub dx: i32,
	pub dy: i32,
	pub dwheel: i32,
	pub nanos: i64,
}

// where a client array lives; resolved at draw time so no pointer call copies guest memory
#[derive(Clone, Copy)]
enum PtrSrc {
	Vbo(i32, usize),
	Buffer(buffers::BufLoc),
}

#[derive(Clone, Copy)]
struct ClientPtr {
	size: i32,
	ty: u32,
	stride: i32,
	src: PtrSrc,
}

fn ptr_bytes<'a>(b: &'a Bridge, vm: &'a Vm, p: &ClientPtr) -> &'a [u8] {
	match p.src {
		PtrSrc::Vbo(id, off) => b.buffer_bytes.get(&id).map(|v| &v[off.min(v.len())..]).unwrap_or(&[]),
		PtrSrc::Buffer(l) => buffers::loc_bytes(vm, l).unwrap_or(&[]),
	}
}

struct DisplayMode {
	width: i32,
	height: i32,
}

pub struct Bridge {
	pub gl: Box<dyn GlBackend>,
	pub created: bool,
	pub close_requested: bool,
	pub active: bool,
	pub width: i32,
	pub height: i32,
	pub resized: bool,
	pub title: String,
	pub vsync: bool,
	pub resizable: bool,
	pub fullscreen: bool,
	pub frame_count: u64,
	pub draw_calls: u64,
	pub vertices_submitted: u64,
	matrix_mode: u32,
	modelview: Vec<Mat>,
	projection: Vec<Mat>,
	texture0: Vec<Mat>,
	texture1: Vec<Mat>,
	pub caps: HashMap<u32, bool>,
	alpha_ref: f32,
	fog_start: f32,
	fog_end: f32,
	fog_color: [f32; 4],
	bound_textures: [i32; 2],
	proxy_tex: (i32, i32),
	unpack_row_length: i32,
	unpack_skip_pixels: i32,
	unpack_skip_rows: i32,
	active_texture: u32,
	client_active_texture: u32,
	tex2d_enabled: [bool; 2],
	bound_buffer: i32,
	bound_program: i32,
	client_states: HashSet<u32>,
	client_tex1: bool,
	vertex_ptr: Option<ClientPtr>,
	tex_ptr: Option<ClientPtr>,
	tex_ptr1: Option<ClientPtr>,
	color_ptr: Option<ClientPtr>,
	imm_mode: i64,
	imm: Vec<f32>,
	cur_uv: [f32; 2],
	cur_uv1: [f32; 2],
	cur_color: [f32; 4],
	recording_list: i32,
	recording_exec: bool,
	display_lists: HashMap<i32, Vec<(u32, Vec<f32>)>>,
	next_id: i32,
	textures: HashMap<i32, Option<Handle>>,
	gl_buffers: HashMap<i32, Option<Handle>>,
	buffer_bytes: HashMap<i32, Vec<u8>>,
	shaders: HashMap<i32, Option<Handle>>,
	programs: HashMap<i32, Option<Handle>>,
	framebuffers: HashMap<i32, Option<Handle>>,
	renderbuffers: HashMap<i32, Option<Handle>>,
	uniforms: HashMap<i32, Handle>,
	scratch: Vec<f32>,
	pub keys_down: [u8; 256],
	pub key_events: VecDeque<KeyEvent>,
	current_key: Option<KeyEvent>,
	pub mouse_buttons: [u8; 8],
	pub mouse_events: VecDeque<MouseEvent>,
	current_mouse: Option<MouseEvent>,
	pub mouse_x: i32,
	pub mouse_y: i32,
	mouse_dx: i32,
	mouse_dy: i32,
	mouse_dwheel: i32,
	pub mouse_grabbed: bool,
	pub al_created: bool,
	next_al_id: i32,
	al_buffers: HashMap<i32, (i32, Vec<u8>, i32)>,
	al_sources: HashMap<i32, (i32, f32, f32, bool)>,
	caps_obj: Option<Ref>,
	pub on_frame: Option<Box<dyn FnMut(&mut Bridge)>>,
	// stop the VM (a Fatal throw out of Display.update) after this many frames; 0 = never
	pub frame_limit: u64,
	// log every bridged call made while rendering this frame (1-based); 0 = off
	pub trace_frame: u64,
	// clock::nanos() at the first Display.update
	pub first_frame_at: Option<u64>,
	start: u64,
}

impl Bridge {
	pub fn new(gl: Box<dyn GlBackend>) -> Bridge {
		Bridge {
			gl,
			created: false,
			close_requested: false,
			active: true,
			width: 854,
			height: 480,
			resized: false,
			title: "Minecraft 1.12.2".into(),
			vsync: true,
			resizable: true,
			fullscreen: false,
			frame_count: 0,
			draw_calls: 0,
			vertices_submitted: 0,
			matrix_mode: GL_MODELVIEW,
			modelview: vec![IDENT],
			projection: vec![IDENT],
			texture0: vec![IDENT],
			texture1: vec![IDENT],
			caps: HashMap::new(),
			alpha_ref: 0.1,
			fog_start: 0.0,
			fog_end: 128.0,
			fog_color: [0.7, 0.8, 1.0, 1.0],
			bound_textures: [0, 0],
			proxy_tex: (0, 0),
			unpack_row_length: 0,
			unpack_skip_pixels: 0,
			unpack_skip_rows: 0,
			active_texture: 0x84c0,
			client_active_texture: 0x84c0,
			tex2d_enabled: [false, false],
			bound_buffer: 0,
			bound_program: 0,
			client_states: HashSet::new(),
			client_tex1: false,
			vertex_ptr: None,
			tex_ptr: None,
			tex_ptr1: None,
			color_ptr: None,
			imm_mode: -1,
			imm: Vec::new(),
			cur_uv: [0.0, 0.0],
			cur_uv1: [240.0, 240.0],
			cur_color: [1.0; 4],
			recording_list: 0,
			recording_exec: false,
			display_lists: HashMap::new(),
			next_id: 1,
			textures: HashMap::new(),
			gl_buffers: HashMap::new(),
			buffer_bytes: HashMap::new(),
			shaders: HashMap::new(),
			programs: HashMap::new(),
			framebuffers: HashMap::new(),
			renderbuffers: HashMap::new(),
			uniforms: HashMap::new(),
			scratch: Vec::new(),
			keys_down: [0; 256],
			key_events: VecDeque::new(),
			current_key: None,
			mouse_buttons: [0; 8],
			mouse_events: VecDeque::new(),
			current_mouse: None,
			mouse_x: 0,
			mouse_y: 0,
			mouse_dx: 0,
			mouse_dy: 0,
			mouse_dwheel: 0,
			mouse_grabbed: false,
			al_created: false,
			next_al_id: 1,
			al_buffers: HashMap::new(),
			al_sources: HashMap::new(),
			caps_obj: None,
			on_frame: None,
			frame_limit: 0,
			trace_frame: 0,
			first_frame_at: None,
			start: crate::clock::nanos(),
		}
	}

	fn nanos(&self) -> i64 {
		(crate::clock::nanos() - self.start) as i64
	}

	fn unit(&self) -> usize {
		(self.active_texture == TEXTURE1) as usize
	}

	fn stack(&mut self) -> &mut Vec<Mat> {
		match self.matrix_mode {
			GL_PROJECTION => &mut self.projection,
			GL_TEXTURE => {
				if self.active_texture == TEXTURE1 {
					&mut self.texture1
				} else {
					&mut self.texture0
				}
			}
			_ => &mut self.modelview,
		}
	}

	fn top(&mut self) -> &mut Mat {
		self.stack().last_mut().unwrap()
	}

	pub fn matrix(&self, which: u32) -> Mat {
		match which {
			GL_PROJECTION => *self.projection.last().unwrap(),
			_ => *self.modelview.last().unwrap(),
		}
	}

	fn mult(&mut self, m: &Mat) {
		let t = self.top();
		*t = mul(t, m);
	}

	pub fn translate(&mut self, x: f32, y: f32, z: f32) {
		let m = self.top();
		for r in 0..4 {
			m[12 + r] += m[r] * x + m[4 + r] * y + m[8 + r] * z;
		}
	}

	pub fn scale(&mut self, x: f32, y: f32, z: f32) {
		let m = self.top();
		for r in 0..4 {
			m[r] *= x;
			m[4 + r] *= y;
			m[8 + r] *= z;
		}
	}

	pub fn rotate(&mut self, deg: f32, x: f32, y: f32, z: f32) {
		let len = (x * x + y * y + z * z).sqrt();
		if len == 0.0 {
			return;
		}
		let (nx, ny, nz) = (x / len, y / len, z / len);
		let rad = deg as f64 * std::f64::consts::PI / 180.0;
		let (c, s) = (rad.cos() as f32, rad.sin() as f32);
		let t = 1.0 - c;
		let mut r = IDENT;
		r[0] = nx * nx * t + c;
		r[1] = ny * nx * t + nz * s;
		r[2] = nz * nx * t - ny * s;
		r[4] = nx * ny * t - nz * s;
		r[5] = ny * ny * t + c;
		r[6] = nz * ny * t + nx * s;
		r[8] = nx * nz * t + ny * s;
		r[9] = ny * nz * t - nx * s;
		r[10] = nz * nz * t + c;
		self.mult(&r);
	}

	fn ortho(&mut self, l: f64, r: f64, b: f64, t: f64, n: f64, f: f64) {
		let rl = if r - l != 0.0 { r - l } else { 1.0 };
		let tb = if t - b != 0.0 { t - b } else { 1.0 };
		let fnn = if f - n != 0.0 { f - n } else { 1.0 };
		let mut m = IDENT;
		m[0] = (2.0 / rl) as f32;
		m[5] = (2.0 / tb) as f32;
		m[10] = (-2.0 / fnn) as f32;
		m[12] = (-(r + l) / rl) as f32;
		m[13] = (-(t + b) / tb) as f32;
		m[14] = (-(f + n) / fnn) as f32;
		self.mult(&m);
	}

	fn frustum(&mut self, l: f64, r: f64, b: f64, t: f64, n: f64, f: f64) {
		let rl = if r - l != 0.0 { r - l } else { 1.0 };
		let tb = if t - b != 0.0 { t - b } else { 1.0 };
		let fnn = if f - n != 0.0 { f - n } else { 1.0 };
		let mut m = [0f32; 16];
		m[0] = (2.0 * n / rl) as f32;
		m[5] = (2.0 * n / tb) as f32;
		m[8] = ((r + l) / rl) as f32;
		m[9] = ((t + b) / tb) as f32;
		m[10] = (-(f + n) / fnn) as f32;
		m[11] = -1.0;
		m[14] = (-2.0 * f * n / fnn) as f32;
		self.mult(&m);
	}

	fn submit(&mut self, mode: u32, data: &[f32]) {
		if self.recording_list != 0 {
			if !data.is_empty() {
				let id = self.recording_list;
				if let Some(l) = self.display_lists.get_mut(&id) {
					l.push((mode, data.to_vec()));
				}
			}
			if !self.recording_exec {
				return;
			}
		}
		let verts = data.len() / STRIDE;
		self.draw_calls += 1;
		self.vertices_submitted += verts as u64;
		if verts == 0 || !self.gl.is_real() {
			return;
		}
		let mvp = mul(self.projection.last().unwrap(), self.modelview.last().unwrap());
		let program = if self.bound_program > 0 { self.programs.get(&self.bound_program).copied().flatten() } else { None };
		let d = FfDraw {
			mode,
			verts: data,
			mvp: &mvp,
			tex_mat0: self.texture0.last().unwrap(),
			tex_mat1: self.texture1.last().unwrap(),
			use_tex: self.tex2d_enabled[0] && self.bound_textures[0] > 0,
			use_tex1: self.tex2d_enabled[1] && self.bound_textures[1] > 0,
			alpha_test: self.caps.get(&GL_ALPHA_TEST).copied().unwrap_or(false),
			alpha_ref: self.alpha_ref,
			fog: self.caps.get(&GL_FOG).copied().unwrap_or(false),
			fog_color: self.fog_color,
			fog_start: self.fog_start,
			fog_end: self.fog_end,
			program,
		};
		self.gl.draw_ff(&d);
	}

	fn end(&mut self) {
		if self.imm_mode < 0 || self.imm.is_empty() {
			self.imm_mode = -1;
			return;
		}
		let mut data = std::mem::take(&mut self.imm);
		let mut mode = self.imm_mode as u32;
		if mode == GL_QUADS {
			data = triangulate_quads(&data);
			mode = GL_TRIANGLES;
		}
		self.submit(mode, &data);
		data.clear();
		self.imm = data;
		self.imm_mode = -1;
	}

	pub fn enable(&mut self, cap: u32, on: bool) {
		self.caps.insert(cap, on);
		if cap == GL_TEXTURE_2D {
			let u = self.unit();
			self.tex2d_enabled[u] = on;
		}
		if matches!(cap, GL_DEPTH_TEST | GL_BLEND | GL_CULL_FACE | GL_SCISSOR_TEST) {
			if on {
				self.gl.enable(cap);
			} else {
				self.gl.disable(cap);
			}
		}
	}

	fn new_texture(&mut self) -> Option<Handle> {
		let t = self.gl.create_texture()?;
		let unit = self.unit();
		let prev = self.bound_textures[unit];
		self.gl.bind_texture(GL_TEXTURE_2D, Some(t));
		self.gl.tex_parameter_i(GL_TEXTURE_2D, 0x2801, 0x2600);
		self.gl.tex_parameter_i(GL_TEXTURE_2D, 0x2800, 0x2600);
		let p = if prev == 0 { None } else { self.textures.get(&prev).copied().flatten() };
		self.gl.bind_texture(GL_TEXTURE_2D, p);
		Some(t)
	}

	pub fn push_key(&mut self, code: &str, state: bool, ch: Option<char>) {
		let k = dom_code_to_key(code);
		if k > 0 {
			self.keys_down[k as usize] = state as u8;
		}
		let nanos = self.nanos();
		self.key_events.push_back(KeyEvent { key: k as i32, state, ch: ch.map(|c| c as i32).unwrap_or(0), nanos });
	}

	pub fn push_mouse_move(&mut self, x: i32, y: i32, dx: i32, dy: i32) {
		self.mouse_x = x;
		self.mouse_y = self.height - y;
		self.mouse_dx += dx;
		self.mouse_dy -= dy;
		let nanos = self.nanos();
		self.mouse_events.push_back(MouseEvent { button: -1, state: false, x: self.mouse_x, y: self.mouse_y, dx, dy: -dy, dwheel: 0, nanos });
	}

	pub fn push_mouse_button(&mut self, button: i32, state: bool) {
		if (0..8).contains(&button) {
			self.mouse_buttons[button as usize] = state as u8;
		}
		let nanos = self.nanos();
		self.mouse_events.push_back(MouseEvent { button, state, x: self.mouse_x, y: self.mouse_y, dx: 0, dy: 0, dwheel: 0, nanos });
	}

	pub fn push_mouse_wheel(&mut self, delta: i32) {
		self.mouse_dwheel += delta;
		let nanos = self.nanos();
		self.mouse_events.push_back(MouseEvent { button: -1, state: false, x: self.mouse_x, y: self.mouse_y, dx: 0, dy: 0, dwheel: delta, nanos });
	}

	pub fn resize(&mut self, w: i32, h: i32) {
		if w <= 0 || h <= 0 {
			return;
		}
		self.width = w;
		self.height = h;
		self.resized = true;
		self.gl.resize(w, h);
		self.gl.viewport(0, 0, w, h);
	}

	// RGBA pixels from the client buffer, honoring unpack row length/skips and BGRA/RGB sources
	fn rgba_pixels(&self, raw: &[u8], src_format: u32, w: i32, h: i32) -> Vec<u8> {
		let (w, h) = (w.max(0) as usize, h.max(0) as usize);
		let mut out = vec![0u8; w * h * 4];
		let row_px = if self.unpack_row_length > 0 { self.unpack_row_length as usize } else { w };
		let skip_px = self.unpack_skip_pixels.max(0) as usize;
		let skip_rows = self.unpack_skip_rows.max(0) as usize;
		let bpp = if src_format == 0x1907 { 3 } else { 4 };
		if skip_px == 0 && skip_rows == 0 && row_px == w && bpp == 4 {
			let n = raw.len().min(out.len());
			if src_format == 0x80e1 {
				let mut i = 0;
				while i + 3 < n {
					out[i] = raw[i + 2];
					out[i + 1] = raw[i + 1];
					out[i + 2] = raw[i];
					out[i + 3] = raw[i + 3];
					i += 4;
				}
			} else {
				out[..n].copy_from_slice(&raw[..n]);
			}
			return out;
		}
		for row in 0..h {
			let src_row = ((skip_rows + row) * row_px + skip_px) * bpp;
			for col in 0..w {
				let si = src_row + col * bpp;
				let di = (row * w + col) * 4;
				if si + bpp > raw.len() {
					break;
				}
				if src_format == 0x80e1 {
					out[di] = raw[si + 2];
					out[di + 1] = raw[si + 1];
					out[di + 2] = raw[si];
					out[di + 3] = raw[si + 3];
				} else if bpp == 3 {
					out[di..di + 3].copy_from_slice(&raw[si..si + 3]);
					out[di + 3] = 255;
				} else {
					out[di..di + 4].copy_from_slice(&raw[si..si + 4]);
				}
			}
		}
		out
	}
}

fn triangulate_quads(data: &[f32]) -> Vec<f32> {
	let quads = data.len() / STRIDE / 4;
	let mut out = Vec::with_capacity(quads * 6 * STRIDE);
	for q in 0..quads {
		let base = q * 4 * STRIDE;
		for o in [0usize, 1, 2, 0, 2, 3] {
			out.extend_from_slice(&data[base + o * STRIDE..base + (o + 1) * STRIDE]);
		}
	}
	out
}

fn type_size(t: u32) -> usize {
	match t {
		0x1400 | 0x1401 => 1,
		0x1402 | 0x1403 => 2,
		_ => 4,
	}
}

fn read_comp(d: &[u8], off: usize, t: u32, norm: bool) -> f32 {
	let get = |n: usize| -> Option<&[u8]> { d.get(off..off + n) };
	match t {
		0x1406 => get(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0.0),
		0x1401 => get(1).map(|b| if norm { b[0] as f32 / 255.0 } else { b[0] as f32 }).unwrap_or(0.0),
		0x1400 => get(1).map(|b| if norm { (b[0] as i8 as f32 / 127.0).max(-1.0) } else { b[0] as i8 as f32 }).unwrap_or(0.0),
		0x1402 => get(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32).unwrap_or(0.0),
		0x1403 => get(2).map(|b| u16::from_le_bytes([b[0], b[1]]) as f32).unwrap_or(0.0),
		0x1404 => get(4).map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f32).unwrap_or(0.0),
		0x1405 => get(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f32).unwrap_or(0.0),
		_ => get(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0.0),
	}
}

fn av(args: &[Value], i: usize) -> Value {
	args.get(i).copied().unwrap_or(NULL)
}
fn ai(args: &[Value], i: usize) -> i32 {
	av(args, i).i()
}
fn af(args: &[Value], i: usize) -> f32 {
	av(args, i).f()
}
fn ad(args: &[Value], i: usize) -> f64 {
	av(args, i).d()
}

pub type Shared = Rc<RefCell<Bridge>>;

pub fn attach(vm: &mut Vm, bridge: Shared) {
	vm.lwjgl = Some(bridge.clone());
	register(vm, bridge);
}

pub fn attach_headless(vm: &mut Vm) -> Shared {
	let b = Rc::new(RefCell::new(Bridge::new(Box::new(NullGl))));
	attach(vm, b.clone());
	b
}

fn register(vm: &mut Vm, br: Shared) {
	macro_rules! reg {
		($cls:expr, $name:expr, |$b:ident, $vm:ident, $a:ident| $body:expr) => {{
			let brc = br.clone();
			vm.register_native($cls, $name, "*", move |$vm: &mut Vm, $a: &[Value]| -> JResult<Value> {
				#[allow(unused_mut)]
				let mut $b = brc.borrow_mut();
				if $b.trace_frame != 0 && $b.frame_count + 1 == $b.trace_frame {
					eprintln!("[gl] {} {:?}", $name, $a);
				}
				let _ = &$vm;
				let _ = &$b;
				let _ = &$a;
				$body
			});
		}};
	}
	let void = Value::Void;

	let disp = "org/lwjgl/opengl/Display";
	reg!(disp, "create", |b, vm, a| {
		b.created = true;
		Ok(Value::Void)
	});
	reg!(disp, "destroy", |b, vm, a| {
		b.created = false;
		Ok(Value::Void)
	});
	{
		let brc = br.clone();
		vm.register_native(disp, "update", "*", move |vm, _| {
			{
				let mut b = brc.borrow_mut();
				let (w, h) = (b.width, b.height);
				b.gl.present(w, h);
				b.frame_count += 1;
				if b.first_frame_at.is_none() {
					b.first_frame_at = Some(crate::clock::nanos());
				}
				if b.frame_limit > 0 && b.frame_count >= b.frame_limit {
					return Err(crate::vm::Throw::Fatal(format!("frame limit {} reached", b.frame_limit)));
				}
				if let Some(mut f) = b.on_frame.take() {
					f(&mut *b);
					b.on_frame = Some(f);
				}
			}
			// the frame tick pumps the cooperative threads (integrated server, chunk workers)
			vm.pump_coop_threads();
			Ok(Value::Void)
		});
	}
	reg!(disp, "sync", |b, vm, a| Ok(void));
	reg!(disp, "isCreated", |b, vm, a| Ok(Value::Int(b.created as i32)));
	reg!(disp, "isCloseRequested", |b, vm, a| Ok(Value::Int(b.close_requested as i32)));
	reg!(disp, "isActive", |b, vm, a| Ok(Value::Int(b.active as i32)));
	reg!(disp, "getWidth", |b, vm, a| Ok(Value::Int(b.width)));
	reg!(disp, "getHeight", |b, vm, a| Ok(Value::Int(b.height)));
	reg!(disp, "wasResized", |b, vm, a| {
		let r = b.resized;
		b.resized = false;
		Ok(Value::Int(r as i32))
	});
	reg!(disp, "setTitle", |b, vm, a| {
		b.title = vm.extract_string(av(a, 0));
		Ok(void)
	});
	reg!(disp, "setDisplayMode", |b, vm, a| {
		if let Some(dm) = av(a, 0).r().and_then(|r| vm.native_any::<DisplayMode>(r)) {
			let (w, h) = (dm.width, dm.height);
			b.resize(w, h);
		}
		Ok(void)
	});
	for n in ["getDesktopDisplayMode", "getDisplayMode"] {
		reg!(disp, n, |b, vm, a| {
			let (w, h) = (b.width, b.height);
			drop(b);
			Ok(vm.create_object("org/lwjgl/opengl/DisplayMode", Some(NativeData::Any(Box::new(DisplayMode { width: w, height: h }))))?.into())
		});
	}
	reg!(disp, "getAvailableDisplayModes", |b, vm, a| {
		let (w, h) = (b.width, b.height);
		drop(b);
		let dm = vm.create_object("org/lwjgl/opengl/DisplayMode", Some(NativeData::Any(Box::new(DisplayMode { width: w, height: h }))))?;
		Ok(vm.new_ref_array_from("org/lwjgl/opengl/DisplayMode", &[Some(dm)])?.into())
	});
	reg!(disp, "setIcon", |b, vm, a| Ok(Value::Int(1)));
	reg!(disp, "setVSyncEnabled", |b, vm, a| {
		b.vsync = ai(a, 0) != 0;
		Ok(void)
	});
	reg!(disp, "setResizable", |b, vm, a| {
		b.resizable = ai(a, 0) != 0;
		Ok(void)
	});
	reg!(disp, "setFullscreen", |b, vm, a| {
		b.fullscreen = ai(a, 0) != 0;
		Ok(void)
	});
	reg!(disp, "processMessages", |b, vm, a| Ok(void));

	let dm = "org/lwjgl/opengl/DisplayMode";
	reg!(dm, "<init>", |b, vm, a| {
		let w = if a.len() > 1 { ai(a, 1) } else { 854 };
		let h = if a.len() > 2 { ai(a, 2) } else { 480 };
		vm.set_native(a[0].r().unwrap(), NativeData::Any(Box::new(DisplayMode { width: w, height: h })));
		Ok(void)
	});
	reg!(dm, "getWidth", |b, vm, a| Ok(Value::Int(av(a, 0).r().and_then(|r| vm.native_any::<DisplayMode>(r)).map(|d| d.width).unwrap_or(b.width))));
	reg!(dm, "getHeight", |b, vm, a| Ok(Value::Int(av(a, 0).r().and_then(|r| vm.native_any::<DisplayMode>(r)).map(|d| d.height).unwrap_or(b.height))));
	reg!(dm, "getBitsPerPixel", |b, vm, a| Ok(Value::Int(32)));
	reg!(dm, "getFrequency", |b, vm, a| Ok(Value::Int(60)));

	reg!("org/lwjgl/opengl/GLContext", "getCapabilities", |b, vm, a| {
		if let Some(c) = b.caps_obj {
			return Ok(c.into());
		}
		drop(b);
		let c = vm.create_object("org/lwjgl/opengl/ContextCapabilities", None)?;
		for f in [
			"OpenGL11", "OpenGL12", "OpenGL13", "OpenGL14", "OpenGL15", "OpenGL20", "OpenGL21", "OpenGL30",
			"GL_ARB_multitexture", "GL_ARB_vertex_buffer_object", "GL_ARB_framebuffer_object", "GL_EXT_framebuffer_object",
			"GL_ARB_shader_objects", "GL_ARB_vertex_shader", "GL_ARB_fragment_shader", "GL_EXT_blend_func_separate",
			"GL_ARB_texture_non_power_of_two",
		] {
			vm.set_field(c, f, "Z", Value::Int(1));
		}
		vm.pinned.push(c);
		brc_caps(vm, c);
		Ok(c.into())
	});
	reg!("org/lwjgl/BufferChecks", "checkFunctionAddress", |b, vm, a| Ok(void));

	register_gl11(vm, &br);
	register_gl_ext(vm, &br);
	register_input_sys_al(vm, &br);
}

// remember the ContextCapabilities object on the bridge without holding the borrow across
// object creation
fn brc_caps(vm: &mut Vm, c: Ref) {
	if let Some(b) = vm.lwjgl.clone() {
		b.borrow_mut().caps_obj = Some(c);
	}
}

fn register_gl11(vm: &mut Vm, br: &Shared) {
	macro_rules! reg {
		($cls:expr, $name:expr, |$b:ident, $vm:ident, $a:ident| $body:expr) => {{
			let brc = br.clone();
			vm.register_native($cls, $name, "*", move |$vm: &mut Vm, $a: &[Value]| -> JResult<Value> {
				#[allow(unused_mut)]
				let mut $b = brc.borrow_mut();
				if $b.trace_frame != 0 && $b.frame_count + 1 == $b.trace_frame {
					eprintln!("[gl] {} {:?}", $name, $a);
				}
				let _ = &$vm;
				let _ = &$b;
				let _ = &$a;
				$body
			});
		}};
	}
	let v = Value::Void;
	let g = "org/lwjgl/opengl/GL11";
	reg!(g, "glMatrixMode", |b, vm, a| {
		b.matrix_mode = ai(a, 0) as u32;
		Ok(v)
	});
	reg!(g, "glLoadIdentity", |b, vm, a| {
		*b.top() = IDENT;
		Ok(v)
	});
	reg!(g, "glPushMatrix", |b, vm, a| {
		let t = *b.top();
		b.stack().push(t);
		Ok(v)
	});
	reg!(g, "glPopMatrix", |b, vm, a| {
		let s = b.stack();
		if s.len() > 1 {
			s.pop();
		}
		Ok(v)
	});
	for n in ["glTranslatef", "glTranslated"] {
		reg!(g, n, |b, vm, a| {
			b.translate(af(a, 0), af(a, 1), af(a, 2));
			Ok(v)
		});
	}
	for n in ["glRotatef", "glRotated"] {
		reg!(g, n, |b, vm, a| {
			b.rotate(af(a, 0), af(a, 1), af(a, 2), af(a, 3));
			Ok(v)
		});
	}
	for n in ["glScalef", "glScaled"] {
		reg!(g, n, |b, vm, a| {
			b.scale(af(a, 0), af(a, 1), af(a, 2));
			Ok(v)
		});
	}
	reg!(g, "glOrtho", |b, vm, a| {
		b.ortho(ad(a, 0), ad(a, 1), ad(a, 2), ad(a, 3), ad(a, 4), ad(a, 5));
		Ok(v)
	});
	reg!(g, "glFrustum", |b, vm, a| {
		b.frustum(ad(a, 0), ad(a, 1), ad(a, 2), ad(a, 3), ad(a, 4), ad(a, 5));
		Ok(v)
	});
	reg!(g, "glLoadMatrix", |b, vm, a| {
		if let Some(f) = buffers::read_f32s(vm, av(a, 0).r(), 16) {
			if f.len() >= 16 {
				b.top().copy_from_slice(&f[..16]);
			}
		}
		Ok(v)
	});
	reg!(g, "glMultMatrix", |b, vm, a| {
		if let Some(f) = buffers::read_f32s(vm, av(a, 0).r(), 16) {
			if f.len() >= 16 {
				let m: Mat = f[..16].try_into().unwrap();
				b.mult(&m);
			}
		}
		Ok(v)
	});
	reg!(g, "glGetFloat", |b, vm, a| {
		let p = ai(a, 0) as u32;
		let m = match p {
			GL_MODELVIEW_MATRIX => Some(b.matrix(GL_MODELVIEW)),
			GL_PROJECTION_MATRIX => Some(b.matrix(GL_PROJECTION)),
			_ => None,
		};
		drop(b);
		if let Some(m) = m {
			buffers::write_f32s(vm, av(a, 1).r(), &m);
		}
		Ok(v)
	});
	reg!(g, "glBegin", |b, vm, a| {
		b.imm_mode = ai(a, 0) as i64;
		b.imm.clear();
		Ok(v)
	});
	reg!(g, "glEnd", |b, vm, a| {
		b.end();
		Ok(v)
	});
	fn vertex(b: &mut Bridge, x: f32, y: f32, z: f32) {
		let [u, vv] = b.cur_uv;
		let [r, g, bl, al] = b.cur_color;
		let [u1, v1] = b.cur_uv1;
		b.imm.extend_from_slice(&[x, y, z, u, vv, r, g, bl, al, u1, v1]);
	}
	for n in ["glVertex2f", "glVertex2d"] {
		reg!(g, n, |b, vm, a| {
			vertex(&mut b, af(a, 0), af(a, 1), 0.0);
			Ok(v)
		});
	}
	for n in ["glVertex3f", "glVertex3d"] {
		reg!(g, n, |b, vm, a| {
			vertex(&mut b, af(a, 0), af(a, 1), af(a, 2));
			Ok(v)
		});
	}
	for n in ["glTexCoord2f", "glTexCoord2d"] {
		reg!(g, n, |b, vm, a| {
			b.cur_uv = [af(a, 0), af(a, 1)];
			Ok(v)
		});
	}
	reg!(g, "glColor3f", |b, vm, a| {
		b.cur_color = [af(a, 0), af(a, 1), af(a, 2), 1.0];
		Ok(v)
	});
	reg!(g, "glColor4f", |b, vm, a| {
		b.cur_color = [af(a, 0), af(a, 1), af(a, 2), af(a, 3)];
		Ok(v)
	});
	reg!(g, "glColor4ub", |b, vm, a| {
		let c = |i| (ai(a, i) & 0xff) as f32 / 255.0;
		b.cur_color = [c(0), c(1), c(2), c(3)];
		Ok(v)
	});
	for n in [
		"glNormal3f", "glFogi", "glShadeModel", "glHint", "glTexEnvi", "glTexEnvf", "glTexEnv", "glTexGeni", "glTexGen",
		"glLight", "glLightModel", "glLightModelf", "glColorMaterial", "glPolygonMode", "glLogicOp", "glPushAttrib",
		"glPopAttrib", "glReadPixels", "glGetTexImage", "glNormalPointer",
	] {
		reg!(g, n, |b, vm, a| Ok(v));
	}
	reg!(g, "glEnable", |b, vm, a| {
		b.enable(ai(a, 0) as u32, true);
		Ok(v)
	});
	reg!(g, "glDisable", |b, vm, a| {
		b.enable(ai(a, 0) as u32, false);
		Ok(v)
	});
	reg!(g, "glClearColor", |b, vm, a| {
		b.gl.clear_color(af(a, 0), af(a, 1), af(a, 2), af(a, 3));
		Ok(v)
	});
	reg!(g, "glClearDepth", |b, vm, a| {
		b.gl.clear_depth(af(a, 0));
		Ok(v)
	});
	reg!(g, "glClear", |b, vm, a| {
		let m = ai(a, 0) as u32 & (0x4000 | 0x0100 | 0x0400);
		if m != 0 {
			b.gl.clear(m);
		}
		Ok(v)
	});
	reg!(g, "glViewport", |b, vm, a| {
		b.gl.viewport(ai(a, 0), ai(a, 1), ai(a, 2), ai(a, 3));
		Ok(v)
	});
	reg!(g, "glScissor", |b, vm, a| {
		b.gl.scissor(ai(a, 0), ai(a, 1), ai(a, 2), ai(a, 3));
		Ok(v)
	});
	reg!(g, "glBlendFunc", |b, vm, a| {
		let (s, d) = (ai(a, 0) as u32, ai(a, 1) as u32);
		b.gl.blend_func_separate(s, d, s, d);
		Ok(v)
	});
	reg!(g, "glDepthFunc", |b, vm, a| {
		b.gl.depth_func(ai(a, 0) as u32);
		Ok(v)
	});
	reg!(g, "glDepthMask", |b, vm, a| {
		b.gl.depth_mask(ai(a, 0) != 0);
		Ok(v)
	});
	reg!(g, "glColorMask", |b, vm, a| {
		b.gl.color_mask(ai(a, 0) != 0, ai(a, 1) != 0, ai(a, 2) != 0, ai(a, 3) != 0);
		Ok(v)
	});
	reg!(g, "glCullFace", |b, vm, a| {
		b.gl.cull_face(ai(a, 0) as u32);
		Ok(v)
	});
	reg!(g, "glAlphaFunc", |b, vm, a| {
		b.alpha_ref = af(a, 1);
		Ok(v)
	});
	reg!(g, "glFogf", |b, vm, a| {
		match ai(a, 0) {
			0x0b63 => b.fog_start = af(a, 1),
			0x0b64 => b.fog_end = af(a, 1),
			_ => {}
		}
		Ok(v)
	});
	reg!(g, "glFog", |b, vm, a| {
		if let Some(f) = buffers::read_f32s(vm, av(a, 1).r(), 4) {
			if f.len() >= 4 {
				b.fog_color.copy_from_slice(&f[..4]);
			}
		}
		Ok(v)
	});
	reg!(g, "glPolygonOffset", |b, vm, a| {
		b.gl.polygon_offset(af(a, 0), af(a, 1));
		Ok(v)
	});
	reg!(g, "glLineWidth", |b, vm, a| {
		b.gl.line_width(af(a, 0));
		Ok(v)
	});
	reg!(g, "glGetError", |b, vm, a| Ok(Value::Int(b.gl.get_error() as i32)));
	reg!(g, "glGetInteger", |b, vm, a| {
		let p = ai(a, 0);
		let val = if p == 0x0d33 { b.gl.max_texture_size() } else { 0 };
		let (w, h) = (b.width, b.height);
		drop(b);
		if a.len() >= 2 {
			if p == 0x0ba2 && buffers::int_count(vm, av(a, 1).r()) >= 4 {
				buffers::write_i32s(vm, av(a, 1).r(), &[0, 0, w, h]);
			} else {
				buffers::write_i32s(vm, av(a, 1).r(), &[val]);
			}
			return Ok(Value::Void);
		}
		Ok(Value::Int(val))
	});
	reg!(g, "glGetString", |b, vm, a| {
		let s = match ai(a, 0) {
			0x1f00 => "vibeDOS WebGL2",
			0x1f01 => "vibeDOS LWJGL2 -> WebGL2 Pipeline",
			0x1f02 => "2.1 vibeDOS WebGL2",
			0x1f03 => "GL_ARB_vertex_buffer_object GL_EXT_framebuffer_object",
			_ => "",
		};
		drop(b);
		Ok(vm.new_string(s)?.into())
	});
	reg!(g, "glGenTextures", |b, vm, a| {
		if a.is_empty() {
			let id = b.next_id;
			b.next_id += 1;
			let t = b.new_texture();
			b.textures.insert(id, t);
			return Ok(Value::Int(id));
		}
		let n = buffers::int_count(vm, av(a, 0).r());
		let mut ids = Vec::with_capacity(n);
		for _ in 0..n {
			let id = b.next_id;
			b.next_id += 1;
			let t = b.new_texture();
			b.textures.insert(id, t);
			ids.push(id);
		}
		drop(b);
		buffers::write_i32s(vm, av(a, 0).r(), &ids);
		Ok(Value::Void)
	});
	reg!(g, "glBindTexture", |b, vm, a| {
		let (target, id) = (ai(a, 0) as u32, ai(a, 1));
		let unit = b.unit();
		b.bound_textures[unit] = id;
		let mut tex = None;
		if id > 0 {
			tex = b.textures.get(&id).copied().flatten();
			// glBindTexture on a deleted id recreates the texture, as desktop GL does
			// (TextureUtil.allocateTextureImpl deletes then binds the same id)
			if tex.is_none() && b.gl.is_real() {
				tex = b.new_texture();
				b.textures.insert(id, tex);
			}
		}
		b.gl.bind_texture(target, tex);
		Ok(v)
	});
	reg!(g, "glDeleteTextures", |b, vm, a| {
		let ids = if matches!(av(a, 0), Value::Ref(Some(_))) { buffers::read_i32s(vm, av(a, 0).r()) } else { vec![ai(a, 0)] };
		for id in ids {
			if let Some(Some(t)) = b.textures.remove(&id) {
				b.gl.delete_texture(t);
			}
		}
		Ok(v)
	});
	const TEX_PNAMES: [i32; 10] = [0x2800, 0x2801, 0x2802, 0x2803, 0x813a, 0x813b, 0x813c, 0x813d, 0x884c, 0x884d];
	reg!(g, "glTexParameteri", |b, vm, a| {
		let p = ai(a, 1);
		if TEX_PNAMES.contains(&p) {
			let mut val = ai(a, 2);
			if (p == 0x2802 || p == 0x2803) && val == 0x2900 {
				val = 0x812f;
			}
			b.gl.tex_parameter_i(ai(a, 0) as u32, p as u32, val);
		}
		Ok(v)
	});
	reg!(g, "glTexParameterf", |b, vm, a| {
		let p = ai(a, 1);
		if TEX_PNAMES.contains(&p) {
			let mut val = af(a, 2);
			if (p == 0x2802 || p == 0x2803) && val as i32 == 0x2900 {
				val = 0x812f as f32;
			}
			b.gl.tex_parameter_f(ai(a, 0) as u32, p as u32, val);
		}
		Ok(v)
	});
	reg!(g, "glTexImage2D", |b, vm, a| {
		let (target, level, w, h, border, fmt) = (ai(a, 0) as u32, ai(a, 1), ai(a, 3), ai(a, 4), ai(a, 5), ai(a, 6) as u32);
		if target == 0x8064 {
			let max = b.gl.max_texture_size();
			b.proxy_tex = if w > 0 && h > 0 && w <= max && h <= max { (w, h) } else { (0, 0) };
			return Ok(v);
		}
		if !b.gl.is_real() || w <= 0 || h <= 0 {
			return Ok(v);
		}
		let px = av(a, 8).r().and_then(|r| {
			let raw = buffers::buffer_bytes(vm, Some(r), BufKind::Byte).or_else(|| buffers::buffer_bytes(vm, Some(r), BufKind::Int))?;
			Some(b.rgba_pixels(raw, fmt, w, h))
		});
		b.gl.tex_image_2d(target, level, w, h, border, px.as_deref());
		Ok(v)
	});
	reg!(g, "glTexSubImage2D", |b, vm, a| {
		let (target, level, x, y, w, h, fmt) = (ai(a, 0) as u32, ai(a, 1), ai(a, 2), ai(a, 3), ai(a, 4), ai(a, 5), ai(a, 6) as u32);
		if w <= 0 || h <= 0 || !b.gl.is_real() {
			return Ok(v);
		}
		let px = av(a, 8).r().and_then(|r| {
			let raw = buffers::buffer_bytes(vm, Some(r), BufKind::Byte).or_else(|| buffers::buffer_bytes(vm, Some(r), BufKind::Int))?;
			Some(b.rgba_pixels(raw, fmt, w, h))
		});
		if let Some(px) = px {
			b.gl.tex_sub_image_2d(target, level, x, y, w, h, &px);
		}
		Ok(v)
	});
	reg!(g, "glPixelStorei", |b, vm, a| {
		let p = ai(a, 1).max(0);
		match ai(a, 0) {
			0x0cf2 => b.unpack_row_length = p,
			0x0cf3 => b.unpack_skip_rows = p,
			0x0cf4 => b.unpack_skip_pixels = p,
			_ => {}
		}
		Ok(v)
	});
	reg!(g, "glGenLists", |b, vm, a| {
		let base = b.next_id;
		b.next_id += ai(a, 0).max(1);
		Ok(Value::Int(base))
	});
	reg!(g, "glNewList", |b, vm, a| {
		let id = ai(a, 0);
		b.recording_list = id;
		b.recording_exec = ai(a, 1) == 0x1301;
		b.display_lists.insert(id, Vec::new());
		Ok(v)
	});
	reg!(g, "glEndList", |b, vm, a| {
		b.recording_list = 0;
		b.recording_exec = false;
		Ok(v)
	});
	reg!(g, "glCallList", |b, vm, a| {
		let Some(list) = b.display_lists.get(&ai(a, 0)).cloned() else { return Ok(v) };
		for (mode, data) in list {
			b.submit(mode, &data);
		}
		Ok(v)
	});
	reg!(g, "glDeleteLists", |b, vm, a| {
		let base = ai(a, 0);
		for i in 0..ai(a, 1).max(1) {
			b.display_lists.remove(&(base + i));
		}
		Ok(v)
	});
	reg!(g, "glFlush", |b, vm, a| {
		b.gl.flush();
		Ok(v)
	});
	reg!(g, "glFinish", |b, vm, a| {
		b.gl.finish();
		Ok(v)
	});
	reg!(g, "glCopyTexSubImage2D", |b, vm, a| {
		let args = [ai(a, 0), ai(a, 1), ai(a, 2), ai(a, 3), ai(a, 4), ai(a, 5), ai(a, 6), ai(a, 7)];
		b.gl.copy_tex_sub_image_2d(args);
		Ok(v)
	});
	reg!(g, "glGetTexLevelParameteri", |b, vm, a| {
		Ok(Value::Int(match ai(a, 2) {
			0x1000 => b.proxy_tex.0,
			0x1001 => b.proxy_tex.1,
			_ => 0,
		}))
	});
	reg!(g, "glIsEnabled", |b, vm, a| Ok(Value::Int(b.caps.get(&(ai(a, 0) as u32)).copied().unwrap_or(false) as i32)));
	reg!(g, "glStencilFunc", |b, vm, a| {
		b.gl.stencil_func(ai(a, 0) as u32, ai(a, 1), ai(a, 2) as u32);
		Ok(v)
	});
	reg!(g, "glStencilOp", |b, vm, a| {
		b.gl.stencil_op(ai(a, 0) as u32, ai(a, 1) as u32, ai(a, 2) as u32);
		Ok(v)
	});
	reg!(g, "glStencilMask", |b, vm, a| {
		b.gl.stencil_mask(ai(a, 0) as u32);
		Ok(v)
	});
	reg!(g, "glClearStencil", |b, vm, a| {
		b.gl.clear_stencil(ai(a, 0));
		Ok(v)
	});
	reg!(g, "glDrawArrays", |b, vm, a| {
		draw_arrays(&mut b, vm, ai(a, 0) as u32, ai(a, 1), ai(a, 2));
		Ok(v)
	});
	fn client_ptr(b: &Bridge, vm: &Vm, arg: Value) -> Option<PtrSrc> {
		if b.bound_buffer != 0 {
			if let Value::Long(_) | Value::Int(_) = arg {
				b.buffer_bytes.get(&b.bound_buffer)?;
				return Some(PtrSrc::Vbo(b.bound_buffer, arg.j().max(0) as usize));
			}
		}
		let r = arg.r()?;
		if let Some(l) = buffers::buffer_loc(vm, Some(r), BufKind::Byte) {
			return Some(PtrSrc::Buffer(l));
		}
		buffers::buffer_bytes(vm, Some(r), BufKind::Byte)?;
		None
	}
	fn ptr_args(a: &[Value], def_type: u32) -> (i32, u32, i32, Value) {
		if a.len() >= 4 {
			(ai(a, 0), ai(a, 1) as u32, ai(a, 2), a[3])
		} else {
			(ai(a, 0), def_type, ai(a, 1), av(a, 2))
		}
	}
	reg!(g, "glEnableClientState", |b, vm, a| {
		let cap = ai(a, 0) as u32;
		if cap == 0x8078 && b.client_active_texture == TEXTURE1 {
			b.client_tex1 = true;
		} else {
			b.client_states.insert(cap);
		}
		Ok(v)
	});
	reg!(g, "glDisableClientState", |b, vm, a| {
		let cap = ai(a, 0) as u32;
		if cap == 0x8078 && b.client_active_texture == TEXTURE1 {
			b.client_tex1 = false;
		} else {
			b.client_states.remove(&cap);
		}
		Ok(v)
	});
	reg!(g, "glVertexPointer", |b, vm, a| {
		let (size, ty, stride, data) = ptr_args(a, 0x1406);
		if let Some(d) = client_ptr(&b, vm, data) {
			b.vertex_ptr = Some(ClientPtr { size, ty, stride, src: d });
		}
		Ok(v)
	});
	reg!(g, "glTexCoordPointer", |b, vm, a| {
		let (size, ty, stride, data) = ptr_args(a, 0x1406);
		if let Some(d) = client_ptr(&b, vm, data) {
			let p = Some(ClientPtr { size, ty, stride, src: d });
			if b.client_active_texture == TEXTURE1 {
				b.tex_ptr1 = p;
			} else {
				b.tex_ptr = p;
			}
		}
		Ok(v)
	});
	reg!(g, "glColorPointer", |b, vm, a| {
		let (size, ty, stride, data) = ptr_args(a, 0x1401);
		if let Some(d) = client_ptr(&b, vm, data) {
			b.color_ptr = Some(ClientPtr { size, ty, stride, src: d });
		}
		Ok(v)
	});
}

fn draw_arrays(b: &mut Bridge, vm: &Vm, mode: u32, first: i32, count: i32) {
	if count <= 0 {
		return;
	}
	let Some(vp) = b.vertex_ptr.filter(|_| b.client_states.contains(&0x8074)) else {
		b.draw_calls += 1;
		b.vertices_submitted += count as u64;
		b.gl.draw_arrays(mode, first, count);
		return;
	};
	let tp = if b.client_states.contains(&0x8078) { b.tex_ptr } else { None };
	let tp1 = if b.client_tex1 { b.tex_ptr1 } else { None };
	let cp = if b.client_states.contains(&0x8076) { b.color_ptr } else { None };
	let out_verts0 = if mode == GL_QUADS { (count / 4) as usize * 6 } else { count as usize };
	// the headless backend only needs the counts the TS bridge reports
	if !b.gl.is_real() && b.recording_list == 0 {
		b.draw_calls += 1;
		b.vertices_submitted += out_verts0 as u64;
		return;
	}
	// copy only the bytes the referenced vertices span
	let last = (first.max(0) + count) as usize;
	let take = |p: &ClientPtr| -> Vec<u8> {
		let st = if p.stride > 0 { p.stride as usize } else { p.size as usize * type_size(p.ty) };
		let all = ptr_bytes(b, vm, p);
		all[..(last * st + 16).min(all.len())].to_vec()
	};
	let vdata = take(&vp);
	let tdata = tp.map(|p| take(&p));
	let t1data = tp1.map(|p| take(&p));
	let cdata = cp.map(|p| take(&p));
	let stride_of = |p: &ClientPtr| if p.stride > 0 { p.stride as usize } else { p.size as usize * type_size(p.ty) };
	let vs = stride_of(&vp);
	let vcb = type_size(vp.ty);
	let quads = mode == GL_QUADS;
	let draw_mode = if quads { GL_TRIANGLES } else { mode };
	let out_verts = if quads { (count / 4) as usize * 6 } else { count as usize };
	if out_verts == 0 {
		return;
	}
	let mut out = std::mem::take(&mut b.scratch);
	out.clear();
	out.reserve(out_verts * STRIDE);
	let (du, dv) = (b.cur_uv[0], b.cur_uv[1]);
	let (du1, dv1) = (b.cur_uv1[0], b.cur_uv1[1]);
	let dc = b.cur_color;
	let mut write = |i: usize, out: &mut Vec<f32>| {
		let vo = i * vs;
		out.push(read_comp(&vdata, vo, vp.ty, false));
		out.push(if vp.size > 1 { read_comp(&vdata, vo + vcb, vp.ty, false) } else { 0.0 });
		out.push(if vp.size > 2 { read_comp(&vdata, vo + vcb * 2, vp.ty, false) } else { 0.0 });
		match (&tp, &tdata) {
			(Some(t), Some(d)) => {
				let o = i * stride_of(t);
				let cb = type_size(t.ty);
				out.push(read_comp(d, o, t.ty, false));
				out.push(if t.size > 1 { read_comp(d, o + cb, t.ty, false) } else { 0.0 });
			}
			_ => out.extend_from_slice(&[du, dv]),
		}
		match (&cp, &cdata) {
			(Some(c), Some(d)) => {
				let o = i * stride_of(c);
				let cb = type_size(c.ty);
				let norm = c.ty != 0x1406;
				out.push(read_comp(d, o, c.ty, norm));
				for k in 1..4 {
					out.push(if c.size > k { read_comp(d, o + cb * k as usize, c.ty, norm) } else { 1.0 });
				}
			}
			_ => out.extend_from_slice(&dc),
		}
		match (&tp1, &t1data) {
			(Some(t), Some(d)) => {
				let o = i * stride_of(t);
				let cb = type_size(t.ty);
				out.push(read_comp(d, o, t.ty, false));
				out.push(if t.size > 1 { read_comp(d, o + cb, t.ty, false) } else { 0.0 });
			}
			_ => out.extend_from_slice(&[du1, dv1]),
		}
	};
	let first = first.max(0) as usize;
	if quads {
		for q in 0..(count / 4) as usize {
			let base = first + q * 4;
			for o in [0usize, 1, 2, 0, 2, 3] {
				write(base + o, &mut out);
			}
		}
	} else {
		for i in first..first + count as usize {
			write(i, &mut out);
		}
	}
	b.submit(draw_mode, &out);
	b.scratch = out;
}

fn register_gl_ext(vm: &mut Vm, br: &Shared) {
	macro_rules! reg {
		($cls:expr, $name:expr, |$b:ident, $vm:ident, $a:ident| $body:expr) => {{
			let brc = br.clone();
			vm.register_native($cls, $name, "*", move |$vm: &mut Vm, $a: &[Value]| -> JResult<Value> {
				#[allow(unused_mut)]
				let mut $b = brc.borrow_mut();
				if $b.trace_frame != 0 && $b.frame_count + 1 == $b.trace_frame {
					eprintln!("[gl] {} {:?}", $name, $a);
				}
				let _ = &$vm;
				let _ = &$b;
				let _ = &$a;
				$body
			});
		}};
	}
	let v = Value::Void;
	for (cls, sfx) in [("org/lwjgl/opengl/GL13", ""), ("org/lwjgl/opengl/ARBMultitexture", "ARB")] {
		reg!(cls, &format!("glActiveTexture{sfx}"), |b, vm, a| {
			b.active_texture = ai(a, 0) as u32;
			let u = b.active_texture;
			b.gl.active_texture(u);
			Ok(v)
		});
		reg!(cls, &format!("glClientActiveTexture{sfx}"), |b, vm, a| {
			b.client_active_texture = ai(a, 0) as u32;
			Ok(v)
		});
		reg!(cls, &format!("glMultiTexCoord2f{sfx}"), |b, vm, a| {
			if ai(a, 0) as u32 == TEXTURE1 {
				b.cur_uv1 = [af(a, 1), af(a, 2)];
			} else {
				b.cur_uv = [af(a, 1), af(a, 2)];
			}
			Ok(v)
		});
	}
	for (cls, n) in [("org/lwjgl/opengl/GL14", "glBlendFuncSeparate"), ("org/lwjgl/opengl/EXTBlendFuncSeparate", "glBlendFuncSeparateEXT")] {
		reg!(cls, n, |b, vm, a| {
			b.gl.blend_func_separate(ai(a, 0) as u32, ai(a, 1) as u32, ai(a, 2) as u32, ai(a, 3) as u32);
			Ok(v)
		});
	}
	for (cls, sfx) in [("org/lwjgl/opengl/GL15", ""), ("org/lwjgl/opengl/ARBVertexBufferObject", "ARB")] {
		reg!(cls, &format!("glGenBuffers{sfx}"), |b, vm, a| {
			let id = b.next_id;
			b.next_id += 1;
			let h = b.gl.create_buffer();
			b.gl_buffers.insert(id, h);
			Ok(Value::Int(id))
		});
		reg!(cls, &format!("glBindBuffer{sfx}"), |b, vm, a| {
			b.bound_buffer = ai(a, 1);
			let h = if b.bound_buffer == 0 { None } else { b.gl_buffers.get(&b.bound_buffer).copied().flatten() };
			b.gl.bind_buffer(ai(a, 0) as u32, h);
			Ok(v)
		});
		reg!(cls, &format!("glBufferData{sfx}"), |b, vm, a| {
			if let Some(d) = buffers::buffer_bytes(vm, av(a, 1).r(), BufKind::Byte) {
				let d = d.to_vec();
				if b.bound_buffer != 0 {
					let id = b.bound_buffer;
					b.buffer_bytes.insert(id, d.clone());
				}
				b.gl.buffer_data(ai(a, 0) as u32, &d, ai(a, 2) as u32);
			}
			Ok(v)
		});
		reg!(cls, &format!("glDeleteBuffers{sfx}"), |b, vm, a| {
			let id = ai(a, 0);
			if let Some(Some(h)) = b.gl_buffers.remove(&id) {
				b.gl.delete_buffer(h);
			}
			b.buffer_bytes.remove(&id);
			Ok(v)
		});
	}
	let g20 = "org/lwjgl/opengl/GL20";
	reg!(g20, "glCreateShader", |b, vm, a| {
		let id = b.next_id;
		b.next_id += 1;
		let h = b.gl.create_shader(ai(a, 0) as u32);
		b.shaders.insert(id, h);
		Ok(Value::Int(id))
	});
	reg!(g20, "glShaderSource", |b, vm, a| {
		if let Some(Some(s)) = b.shaders.get(&ai(a, 0)).copied() {
			let src = vm.extract_string(av(a, 1));
			b.gl.shader_source(s, &src);
		}
		Ok(v)
	});
	reg!(g20, "glCompileShader", |b, vm, a| {
		if let Some(Some(s)) = b.shaders.get(&ai(a, 0)).copied() {
			b.gl.compile_shader(s);
		}
		Ok(v)
	});
	reg!(g20, "glCreateProgram", |b, vm, a| {
		let id = b.next_id;
		b.next_id += 1;
		let h = b.gl.create_program();
		b.programs.insert(id, h);
		Ok(Value::Int(id))
	});
	reg!(g20, "glAttachShader", |b, vm, a| {
		if let (Some(Some(p)), Some(Some(s))) = (b.programs.get(&ai(a, 0)).copied(), b.shaders.get(&ai(a, 1)).copied()) {
			b.gl.attach_shader(p, s);
		}
		Ok(v)
	});
	reg!(g20, "glLinkProgram", |b, vm, a| {
		if let Some(Some(p)) = b.programs.get(&ai(a, 0)).copied() {
			b.gl.link_program(p);
		}
		Ok(v)
	});
	reg!(g20, "glUseProgram", |b, vm, a| {
		b.bound_program = ai(a, 0);
		let p = if b.bound_program == 0 { None } else { b.programs.get(&b.bound_program).copied().flatten() };
		b.gl.use_program(p);
		Ok(v)
	});
	reg!(g20, "glGetUniformLocation", |b, vm, a| {
		let Some(Some(p)) = b.programs.get(&ai(a, 0)).copied() else { return Ok(Value::Int(-1)) };
		let name = vm.extract_string(av(a, 1));
		let Some(loc) = b.gl.uniform_location(p, &name) else { return Ok(Value::Int(-1)) };
		let id = b.next_id;
		b.next_id += 1;
		b.uniforms.insert(id, loc);
		Ok(Value::Int(id))
	});
	reg!(g20, "glUniform1i", |b, vm, a| {
		if let Some(&l) = b.uniforms.get(&ai(a, 0)) {
			b.gl.uniform_1i(l, ai(a, 1));
		}
		Ok(v)
	});
	reg!(g20, "glUniform1f", |b, vm, a| {
		if let Some(&l) = b.uniforms.get(&ai(a, 0)) {
			b.gl.uniform_1f(l, af(a, 1));
		}
		Ok(v)
	});
	for (cls, sfx) in [("org/lwjgl/opengl/GL30", ""), ("org/lwjgl/opengl/EXTFramebufferObject", "EXT"), ("org/lwjgl/opengl/ARBFramebufferObject", "")] {
		reg!(cls, &format!("glGenFramebuffers{sfx}"), |b, vm, a| {
			let id = b.next_id;
			b.next_id += 1;
			let h = b.gl.create_framebuffer();
			b.framebuffers.insert(id, h);
			Ok(Value::Int(id))
		});
		reg!(cls, &format!("glBindFramebuffer{sfx}"), |b, vm, a| {
			let id = ai(a, 1);
			let h = if id == 0 { None } else { b.framebuffers.get(&id).copied().flatten() };
			b.gl.bind_framebuffer(ai(a, 0) as u32, h);
			Ok(v)
		});
		reg!(cls, &format!("glFramebufferTexture2D{sfx}"), |b, vm, a| {
			let t = b.textures.get(&ai(a, 3)).copied().flatten();
			b.gl.framebuffer_texture_2d(ai(a, 0) as u32, ai(a, 1) as u32, ai(a, 2) as u32, t, ai(a, 4));
			Ok(v)
		});
		reg!(cls, &format!("glCheckFramebufferStatus{sfx}"), |b, vm, a| Ok(Value::Int(b.gl.check_framebuffer_status(ai(a, 0) as u32) as i32)));
		reg!(cls, &format!("glGenRenderbuffers{sfx}"), |b, vm, a| {
			let id = b.next_id;
			b.next_id += 1;
			let h = b.gl.create_renderbuffer();
			b.renderbuffers.insert(id, h);
			Ok(Value::Int(id))
		});
		reg!(cls, &format!("glBindRenderbuffer{sfx}"), |b, vm, a| {
			let id = ai(a, 1);
			let h = if id == 0 { None } else { b.renderbuffers.get(&id).copied().flatten() };
			b.gl.bind_renderbuffer(ai(a, 0) as u32, h);
			Ok(v)
		});
		reg!(cls, &format!("glRenderbufferStorage{sfx}"), |b, vm, a| {
			let fmt = match ai(a, 1) as u32 {
				0x1902 => 0x81a6,
				0x84f9 => 0x88f0,
				f => f,
			};
			b.gl.renderbuffer_storage(ai(a, 0) as u32, fmt, ai(a, 2), ai(a, 3));
			Ok(v)
		});
		reg!(cls, &format!("glFramebufferRenderbuffer{sfx}"), |b, vm, a| {
			let r = b.renderbuffers.get(&ai(a, 3)).copied().flatten();
			b.gl.framebuffer_renderbuffer(ai(a, 0) as u32, ai(a, 1) as u32, ai(a, 2) as u32, r);
			Ok(v)
		});
		reg!(cls, &format!("glDeleteFramebuffers{sfx}"), |b, vm, a| {
			if let Some(Some(h)) = b.framebuffers.remove(&ai(a, 0)) {
				b.gl.delete_framebuffer(h);
			}
			Ok(v)
		});
		reg!(cls, &format!("glDeleteRenderbuffers{sfx}"), |b, vm, a| {
			if let Some(Some(h)) = b.renderbuffers.remove(&ai(a, 0)) {
				b.gl.delete_renderbuffer(h);
			}
			Ok(v)
		});
		reg!(cls, &format!("glGenerateMipmap{sfx}"), |b, vm, a| {
			b.gl.generate_mipmap(ai(a, 0) as u32);
			Ok(v)
		});
	}
}

fn register_input_sys_al(vm: &mut Vm, br: &Shared) {
	macro_rules! reg {
		($cls:expr, $name:expr, |$b:ident, $vm:ident, $a:ident| $body:expr) => {{
			let brc = br.clone();
			vm.register_native($cls, $name, "*", move |$vm: &mut Vm, $a: &[Value]| -> JResult<Value> {
				#[allow(unused_mut)]
				let mut $b = brc.borrow_mut();
				if $b.trace_frame != 0 && $b.frame_count + 1 == $b.trace_frame {
					eprintln!("[gl] {} {:?}", $name, $a);
				}
				let _ = &$vm;
				let _ = &$b;
				let _ = &$a;
				$body
			});
		}};
	}
	let v = Value::Void;
	let kb = "org/lwjgl/input/Keyboard";
	for n in ["create", "destroy", "enableRepeatEvents"] {
		reg!(kb, n, |b, vm, a| Ok(v));
	}
	reg!(kb, "isCreated", |b, vm, a| Ok(Value::Int(1)));
	reg!(kb, "next", |b, vm, a| {
		b.current_key = b.key_events.pop_front();
		Ok(Value::Int(b.current_key.is_some() as i32))
	});
	reg!(kb, "getEventKey", |b, vm, a| Ok(Value::Int(b.current_key.map(|e| e.key).unwrap_or(0))));
	reg!(kb, "getEventKeyState", |b, vm, a| Ok(Value::Int(b.current_key.map(|e| e.state as i32).unwrap_or(0))));
	reg!(kb, "getEventCharacter", |b, vm, a| Ok(Value::Int(b.current_key.map(|e| e.ch).unwrap_or(0))));
	reg!(kb, "getEventNanoseconds", |b, vm, a| Ok(Value::Long(b.current_key.map(|e| e.nanos).unwrap_or(0))));
	reg!(kb, "isRepeatEvent", |b, vm, a| Ok(Value::Int(0)));
	reg!(kb, "isKeyDown", |b, vm, a| Ok(Value::Int(b.keys_down[(ai(a, 0) & 0xff) as usize] as i32)));
	reg!(kb, "getKeyName", |b, vm, a| {
		let c = ai(a, 0);
		let name = KEY_NAMES.iter().find(|(k, _)| *k == c).map(|(_, n)| n.to_string()).unwrap_or_else(|| format!("KEY_{c}"));
		drop(b);
		Ok(vm.new_string(&name)?.into())
	});
	reg!(kb, "getKeyIndex", |b, vm, a| {
		let n = vm.extract_string(av(a, 0)).to_uppercase();
		Ok(Value::Int(KEY_NAMES.iter().find(|(_, nm)| *nm == n).map(|(k, _)| *k).unwrap_or(0)))
	});
	reg!(kb, "getKeyCount", |b, vm, a| Ok(Value::Int(256)));

	let m = "org/lwjgl/input/Mouse";
	for n in ["create", "destroy"] {
		reg!(m, n, |b, vm, a| Ok(v));
	}
	reg!(m, "isCreated", |b, vm, a| Ok(Value::Int(1)));
	reg!(m, "next", |b, vm, a| {
		b.current_mouse = b.mouse_events.pop_front();
		Ok(Value::Int(b.current_mouse.is_some() as i32))
	});
	reg!(m, "getEventButton", |b, vm, a| Ok(Value::Int(b.current_mouse.map(|e| e.button).unwrap_or(-1))));
	reg!(m, "getEventButtonState", |b, vm, a| Ok(Value::Int(b.current_mouse.map(|e| e.state as i32).unwrap_or(0))));
	reg!(m, "getEventX", |b, vm, a| Ok(Value::Int(b.current_mouse.map(|e| e.x).unwrap_or(b.mouse_x))));
	reg!(m, "getEventY", |b, vm, a| Ok(Value::Int(b.current_mouse.map(|e| e.y).unwrap_or(b.mouse_y))));
	reg!(m, "getEventDX", |b, vm, a| Ok(Value::Int(b.current_mouse.map(|e| e.dx).unwrap_or(0))));
	reg!(m, "getEventDY", |b, vm, a| Ok(Value::Int(b.current_mouse.map(|e| e.dy).unwrap_or(0))));
	reg!(m, "getEventDWheel", |b, vm, a| Ok(Value::Int(b.current_mouse.map(|e| e.dwheel).unwrap_or(0))));
	reg!(m, "getEventNanoseconds", |b, vm, a| Ok(Value::Long(b.current_mouse.map(|e| e.nanos).unwrap_or(0))));
	reg!(m, "getButtonName", |b, vm, a| {
		drop(b);
		Ok(vm.new_string(&format!("BUTTON{}", ai(a, 0)))?.into())
	});
	reg!(m, "getButtonCount", |b, vm, a| Ok(Value::Int(3)));
	reg!(m, "getX", |b, vm, a| Ok(Value::Int(b.mouse_x)));
	reg!(m, "getY", |b, vm, a| Ok(Value::Int(b.mouse_y)));
	reg!(m, "getDX", |b, vm, a| Ok(Value::Int(std::mem::take(&mut b.mouse_dx))));
	reg!(m, "getDY", |b, vm, a| Ok(Value::Int(std::mem::take(&mut b.mouse_dy))));
	reg!(m, "getDWheel", |b, vm, a| Ok(Value::Int(std::mem::take(&mut b.mouse_dwheel))));
	reg!(m, "isButtonDown", |b, vm, a| Ok(Value::Int(b.mouse_buttons[(ai(a, 0) & 7) as usize] as i32)));
	reg!(m, "setGrabbed", |b, vm, a| {
		b.mouse_grabbed = ai(a, 0) != 0;
		Ok(v)
	});
	reg!(m, "isGrabbed", |b, vm, a| Ok(Value::Int(b.mouse_grabbed as i32)));
	reg!(m, "setCursorPosition", |b, vm, a| {
		b.mouse_x = ai(a, 0);
		b.mouse_y = ai(a, 1);
		Ok(v)
	});

	let sys = "org/lwjgl/Sys";
	reg!(sys, "getTimerResolution", |b, vm, a| Ok(Value::Long(1000)));
	reg!(sys, "getTime", |b, vm, a| Ok(Value::Long(((crate::clock::nanos() - b.start) / 1_000_000) as i64)));
	reg!(sys, "getVersion", |b, vm, a| {
		drop(b);
		Ok(vm.new_string("2.9.4-vibeDOS")?.into())
	});
	reg!(sys, "getClipboard", |b, vm, a| {
		drop(b);
		Ok(vm.new_string("")?.into())
	});
	reg!(sys, "openURL", |b, vm, a| Ok(Value::Int(1)));
	for imp in ["org/lwjgl/DefaultSysImplementation", "org/lwjgl/WindowsSysImplementation", "org/lwjgl/LinuxSysImplementation"] {
		reg!(imp, "getJNIVersion", |b, vm, a| Ok(Value::Int(24)));
		reg!(imp, "getPointerSize", |b, vm, a| Ok(Value::Int(8)));
		reg!(imp, "getTimerResolution", |b, vm, a| Ok(Value::Long(1000)));
		reg!(imp, "getTime", |b, vm, a| Ok(Value::Long(((crate::clock::nanos() - b.start) / 1_000_000) as i64)));
		reg!(imp, "setDebug", |b, vm, a| Ok(v));
	}

	reg!("org/lwjgl/openal/AL", "create", |b, vm, a| {
		b.al_created = true;
		Ok(v)
	});
	reg!("org/lwjgl/openal/AL", "destroy", |b, vm, a| {
		b.al_created = false;
		Ok(v)
	});
	reg!("org/lwjgl/openal/AL", "isCreated", |b, vm, a| Ok(Value::Int(b.al_created as i32)));
	let al = "org/lwjgl/openal/AL10";
	reg!(al, "alGenBuffers", |b, vm, a| {
		let id = b.next_al_id;
		b.next_al_id += 1;
		b.al_buffers.insert(id, (0, Vec::new(), 44100));
		Ok(Value::Int(id))
	});
	reg!(al, "alBufferData", |b, vm, a| {
		let d = buffers::buffer_bytes(vm, av(a, 2).r(), BufKind::Byte).map(|s| s.to_vec()).unwrap_or_default();
		b.al_buffers.insert(ai(a, 0), (ai(a, 1), d, ai(a, 3)));
		Ok(v)
	});
	reg!(al, "alGenSources", |b, vm, a| {
		let id = b.next_al_id;
		b.next_al_id += 1;
		b.al_sources.insert(id, (0, 1.0, 1.0, false));
		Ok(Value::Int(id))
	});
	reg!(al, "alSourcei", |b, vm, a| {
		if let Some(s) = b.al_sources.get_mut(&ai(a, 0)) {
			if ai(a, 1) == 0x1009 {
				s.0 = ai(a, 2);
			}
		}
		Ok(v)
	});
	reg!(al, "alSourcef", |b, vm, a| {
		if let Some(s) = b.al_sources.get_mut(&ai(a, 0)) {
			match ai(a, 1) {
				0x100a => s.1 = af(a, 2),
				0x1003 => s.2 = af(a, 2),
				_ => {}
			}
		}
		Ok(v)
	});
	reg!(al, "alSource3f", |b, vm, a| Ok(v));
	reg!(al, "alSourcePlay", |b, vm, a| {
		if let Some(s) = b.al_sources.get_mut(&ai(a, 0)) {
			s.3 = true;
		}
		Ok(v)
	});
	reg!(al, "alSourceStop", |b, vm, a| {
		if let Some(s) = b.al_sources.get_mut(&ai(a, 0)) {
			s.3 = false;
		}
		Ok(v)
	});
	reg!(al, "alDeleteSources", |b, vm, a| {
		b.al_sources.remove(&ai(a, 0));
		Ok(v)
	});
	reg!(al, "alDeleteBuffers", |b, vm, a| {
		b.al_buffers.remove(&ai(a, 0));
		Ok(v)
	});
	reg!(al, "alGetError", |b, vm, a| Ok(Value::Int(0)));
	reg!("org/lwjgl/openal/AL11", "alSpeedOfSound", |b, vm, a| Ok(v));
	reg!("org/lwjgl/openal/ALC10", "alcGetError", |b, vm, a| Ok(Value::Int(0)));
}
