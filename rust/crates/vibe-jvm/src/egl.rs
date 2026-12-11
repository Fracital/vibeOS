// Surfaceless EGL context with OpenGL ES 3 (Mesa EGL_MESA_platform_surfaceless), so the LWJGL
// bridge renders for real without a window: llvmpipe on devbox, the GPU driver elsewhere.

use std::ffi::{c_char, c_void, CStr, CString};

use crate::gl_gles::{Fns, Gles};

type EglDisplay = *mut c_void;
type EglConfig = *mut c_void;
type EglContext = *mut c_void;

#[link(name = "EGL")]
unsafe extern "C" {
	fn eglGetProcAddress(name: *const c_char) -> *const c_void;
	fn eglInitialize(d: EglDisplay, major: *mut i32, minor: *mut i32) -> u32;
	fn eglBindAPI(api: u32) -> u32;
	fn eglChooseConfig(d: EglDisplay, attribs: *const i32, configs: *mut EglConfig, size: i32, n: *mut i32) -> u32;
	fn eglCreateContext(d: EglDisplay, c: EglConfig, share: EglContext, attribs: *const i32) -> EglContext;
	fn eglMakeCurrent(d: EglDisplay, draw: *mut c_void, read: *mut c_void, ctx: EglContext) -> u32;
	fn eglQueryString(d: EglDisplay, name: i32) -> *const c_char;
	fn eglGetError() -> i32;
}

const EGL_PLATFORM_SURFACELESS_MESA: u32 = 0x31dd;
const EGL_OPENGL_ES_API: u32 = 0x30a0;
const EGL_NONE: i32 = 0x3038;

fn proc(name: &str) -> *const c_void {
	let c = CString::new(name).unwrap();
	// SAFETY: eglGetProcAddress takes a NUL-terminated name
	unsafe { eglGetProcAddress(c.as_ptr()) }
}

pub struct EglInfo {
	pub vendor: String,
	pub renderer: String,
}

// Create and make current a GLES3 context; the returned backend renders into a w x h target.
pub fn create_gles(w: i32, h: i32) -> Result<(Gles, EglInfo), String> {
	// SAFETY: plain EGL calls in the documented order; pointers outlive the calls
	unsafe {
		let get_platform = proc("eglGetPlatformDisplayEXT");
		if get_platform.is_null() {
			return Err("eglGetPlatformDisplayEXT unavailable".into());
		}
		let get_platform: unsafe extern "C" fn(u32, *mut c_void, *const i32) -> EglDisplay = std::mem::transmute(get_platform);
		let d = get_platform(EGL_PLATFORM_SURFACELESS_MESA, std::ptr::null_mut(), std::ptr::null());
		if d.is_null() {
			return Err("no surfaceless EGL display".into());
		}
		let (mut ma, mut mi) = (0, 0);
		if eglInitialize(d, &mut ma, &mut mi) == 0 {
			return Err(format!("eglInitialize failed 0x{:x}", eglGetError()));
		}
		eglBindAPI(EGL_OPENGL_ES_API);
		// EGL_RENDERABLE_TYPE = EGL_OPENGL_ES3_BIT, EGL_SURFACE_TYPE = 0 (pbuffer-free)
		let attrs = [0x3040, 0x40, 0x3033, 0, EGL_NONE];
		let mut cfg: EglConfig = std::ptr::null_mut();
		let mut n = 0;
		if eglChooseConfig(d, attrs.as_ptr(), &mut cfg, 1, &mut n) == 0 || n < 1 {
			return Err(format!("no GLES3 EGL config (0x{:x})", eglGetError()));
		}
		let ctx_attrs = [0x3098, 3, EGL_NONE]; // EGL_CONTEXT_MAJOR_VERSION 3
		let ctx = eglCreateContext(d, cfg, std::ptr::null_mut(), ctx_attrs.as_ptr());
		if ctx.is_null() {
			return Err(format!("eglCreateContext failed 0x{:x}", eglGetError()));
		}
		if eglMakeCurrent(d, std::ptr::null_mut(), std::ptr::null_mut(), ctx) == 0 {
			return Err(format!("eglMakeCurrent failed 0x{:x}", eglGetError()));
		}
		let vendor = CStr::from_ptr(eglQueryString(d, 0x3053)).to_string_lossy().into_owned();
		let fns = Fns::load(proc)?;
		let get_string: unsafe extern "C" fn(u32) -> *const c_char = std::mem::transmute(proc("glGetString"));
		let r = get_string(0x1f01);
		let renderer = if r.is_null() { String::new() } else { CStr::from_ptr(r).to_string_lossy().into_owned() };
		Ok((Gles::new(fns, Some((w, h)), 0), EglInfo { vendor, renderer }))
	}
}
