//! The app thread: one V8 isolate, one vibe-html document, the event loop and the host functions
//! (`__vn`) prelude.js builds the browser DOM on.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{CStr, CString, c_int, c_void};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use super::canvas::{self, Canvas, Mat};
use super::ffi::{self, Node};
use super::{AppEvent, AppSpec, Frame, Input, Shared, text, with_doc};

const PRELUDE: &str = include_str!("../../native/prelude.js");

static START: OnceLock<Instant> = OnceLock::new();

fn now_ms() -> f64 {
	START.get_or_init(Instant::now).elapsed().as_secs_f64() * 1e3
}

pub struct FetchResult {
	pub id: u32,
	pub status: u16,
	pub headers: String,
	pub body: Option<Vec<u8>>,
	pub error: Option<String>,
}

#[derive(Default, Clone)]
struct KeyCtx {
	key: String,
	code: String,
	repeat: bool,
}

struct Rt {
	doc: *mut ffi::VibeHtmlDoc,
	iso: *mut v8::Isolate,
	ctx: v8::Global<v8::Context>,
	js_event: RefCell<Option<v8::Global<v8::Function>>>,
	js_tick: RefCell<Option<v8::Global<v8::Function>>>,
	js_raf: RefCell<Option<v8::Global<v8::Function>>>,
	js_fetch: RefCell<Option<v8::Global<v8::Function>>>,
	js_message: RefCell<Option<v8::Global<v8::Function>>>,
	js_state: RefCell<Option<v8::Global<v8::Function>>>,
	shared: Arc<Shared>,
	root: PathBuf,
	fonts: PathBuf,
	dpr: f32,
	canvases: RefCell<HashMap<usize, Canvas>>,
	images: RefCell<HashMap<u32, Rc<canvas::Image>>>,
	next_image: Cell<u32>,
	key: RefCell<KeyCtx>,
	keydown_prevented: Cell<bool>,
	fetch_id: Cell<u32>,
	raf_wanted: Cell<bool>,
	storage_path: PathBuf,
	cursor: RefCell<String>,
	view_dirty: Cell<bool>,
	viewport: Cell<(u32, u32)>,
	screen: Cell<(u32, u32)>,
	screen_explicit: Cell<bool>,
	frame_bufs: RefCell<HashMap<String, Vec<u8>>>,
}

thread_local! {
	static RT: RefCell<Option<Rc<Rt>>> = const { RefCell::new(None) };
	static MODULES: RefCell<HashMap<i32, PathBuf>> = RefCell::new(HashMap::new());
}

fn rt() -> Rc<Rt> {
	RT.with(|r| r.borrow().clone()).expect("vibeNative runtime on this thread")
}

fn try_rt() -> Option<Rc<Rt>> {
	RT.with(|r| r.borrow().clone())
}

fn c(s: &str) -> CString {
	if s.as_bytes().contains(&0) {
		CString::new(s.replace('\0', "")).unwrap()
	} else {
		CString::new(s).unwrap()
	}
}

fn init_v8() {
	static V8: OnceLock<()> = OnceLock::new();
	V8.get_or_init(|| {
		START.get_or_init(Instant::now);
		// the legacy engine (legacy.rs) may have initialized V8 already in this process
		crate::legacy::init_v8();
	});
}

// ---- argument helpers

fn arg_num(s: &mut v8::PinScope, a: &v8::FunctionCallbackArguments, i: i32) -> f64 {
	a.get(i).number_value(s).unwrap_or(0.0)
}

fn arg_node(s: &mut v8::PinScope, a: &v8::FunctionCallbackArguments, i: i32) -> Node {
	arg_num(s, a, i) as usize as Node
}

fn arg_str(s: &mut v8::PinScope, a: &v8::FunctionCallbackArguments, i: i32) -> String {
	let v = a.get(i);
	if v.is_null_or_undefined() { String::new() } else { v.to_rust_string_lossy(s) }
}

fn arg_bytes(a: &v8::FunctionCallbackArguments, i: i32) -> Option<Vec<u8>> {
	let view = v8::Local::<v8::ArrayBufferView>::try_from(a.get(i)).ok()?;
	let mut v = vec![0u8; view.byte_length()];
	view.copy_contents(&mut v);
	Some(v)
}

fn new_u8<'s>(s: &mut v8::PinScope<'s, '_>, bytes: Vec<u8>) -> v8::Local<'s, v8::Uint8Array> {
	let len = bytes.len();
	let store = v8::ArrayBuffer::new_backing_store_from_vec(bytes).make_shared();
	let ab = v8::ArrayBuffer::with_backing_store(s, &store);
	v8::Uint8Array::new(s, ab, 0, len).unwrap()
}

fn ret_str(s: &mut v8::PinScope, rv: &mut v8::ReturnValue<v8::Value>, t: &str) {
	match v8::String::new(s, t) {
		Some(v) => rv.set(v.into()),
		None => rv.set_empty_string(),
	}
}

fn ret_node(rv: &mut v8::ReturnValue<v8::Value>, n: Node) {
	rv.set_double(n as usize as f64);
}

fn ret_nums(s: &mut v8::PinScope, rv: &mut v8::ReturnValue<v8::Value>, v: &[f64]) {
	let els: Vec<v8::Local<v8::Value>> = v.iter().map(|x| v8::Number::new(s, *x).into()).collect();
	let arr = v8::Array::new_with_elements(s, &els);
	rv.set(arr.into());
}

/// The node's DOM call with the app's document selected.
fn dom<R>(f: impl FnOnce() -> R) -> R {
	let doc = rt().doc;
	with_doc(doc, f)
}

fn take_cstr(p: *mut std::ffi::c_char, len: usize) -> String {
	if p.is_null() {
		return String::new();
	}
	let s = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p as *const u8, len) }).into_owned();
	unsafe { ffi::vhn_free(p as *mut c_void) };
	s
}

fn read_buf(f: impl Fn(*mut std::ffi::c_char, usize) -> c_int) -> Option<String> {
	let mut buf = vec![0u8; 256];
	let n = f(buf.as_mut_ptr() as *mut _, buf.len());
	if n < 0 {
		return None;
	}
	if n as usize >= buf.len() {
		buf = vec![0u8; n as usize + 1];
		f(buf.as_mut_ptr() as *mut _, buf.len());
	}
	buf.truncate(n as usize);
	Some(String::from_utf8_lossy(&buf).into_owned())
}

// ---- host functions: tree

macro_rules! host {
	($name:ident, |$s:ident, $a:ident, $rv:ident| $body:block) => {
		#[allow(unused_variables)]
		fn $name($s: &mut v8::PinScope, $a: v8::FunctionCallbackArguments, mut $rv: v8::ReturnValue<v8::Value>) {
			#[allow(unused_mut, unused_variables)]
			let $rv = &mut $rv;
			$body
		}
	};
}

host!(h_document, |s, a, rv| { ret_node(rv, dom(|| unsafe { ffi::vhn_document() })) });
host!(h_root, |s, a, rv| { ret_node(rv, dom(|| unsafe { ffi::vhn_root() })) });
host!(h_head, |s, a, rv| { ret_node(rv, dom(|| unsafe { ffi::vhn_head() })) });
host!(h_body, |s, a, rv| { ret_node(rv, dom(|| unsafe { ffi::vhn_body() })) });
host!(h_type, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	rv.set_int32(unsafe { ffi::vhn_type(n) });
});
host!(h_parent, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	ret_node(rv, unsafe { ffi::vhn_parent(n) });
});
host!(h_first, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	ret_node(rv, unsafe { ffi::vhn_first_child(n) });
});
host!(h_last, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	ret_node(rv, unsafe { ffi::vhn_last_child(n) });
});
host!(h_next, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	ret_node(rv, unsafe { ffi::vhn_next(n) });
});
host!(h_prev, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	ret_node(rv, unsafe { ffi::vhn_prev(n) });
});
host!(h_children, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let mut v = Vec::new();
	let mut c = unsafe { ffi::vhn_first_child(n) };
	while !c.is_null() {
		v.push(c as usize as f64);
		c = unsafe { ffi::vhn_next(c) };
	}
	ret_nums(s, rv, &v);
});
host!(h_tag, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (mut len, mut ns) = (0usize, 0);
	let p = unsafe { ffi::vhn_tag(n, &mut len, &mut ns) };
	let t = if p.is_null() { String::new() } else { String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p as *const u8, len) }).into_owned() };
	ret_str(s, rv, &t);
});
host!(h_ns, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (mut len, mut ns) = (0usize, 0);
	unsafe { ffi::vhn_tag(n, &mut len, &mut ns) };
	rv.set_int32(ns);
});
host!(h_create, |s, a, rv| {
	let t = c(&arg_str(s, &a, 0));
	ret_node(rv, dom(|| unsafe { ffi::vhn_create_element(t.as_ptr()) }));
});
host!(h_create_svg, |s, a, rv| {
	let t = c(&arg_str(s, &a, 0));
	ret_node(rv, dom(|| unsafe { ffi::vhn_create_svg_element(t.as_ptr()) }));
});
host!(h_create_text, |s, a, rv| {
	let t = arg_str(s, &a, 0);
	ret_node(rv, dom(|| unsafe { ffi::vhn_create_text(t.as_ptr() as *const _, t.len()) }));
});
host!(h_create_comment, |s, a, rv| {
	let t = arg_str(s, &a, 0);
	ret_node(rv, dom(|| unsafe { ffi::vhn_create_comment(t.as_ptr() as *const _, t.len()) }));
});
host!(h_create_fragment, |s, a, rv| { ret_node(rv, dom(|| unsafe { ffi::vhn_create_fragment() })) });
host!(h_insert, |s, a, rv| {
	let (p, ch, b) = (arg_node(s, &a, 0), arg_node(s, &a, 1), arg_node(s, &a, 2));
	let ok = dom(|| unsafe { ffi::vhn_insert(p, ch, b) });
	rv.set_bool(ok != 0);
});
host!(h_detach, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	dom(|| unsafe { ffi::vhn_detach(n) });
});
host!(h_text_get, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let mut len = 0;
	let t = take_cstr(dom(|| unsafe { ffi::vhn_text_get(n, &mut len) }), len);
	ret_str(s, rv, &t);
});
host!(h_text_set, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let t = arg_str(s, &a, 1);
	dom(|| unsafe { ffi::vhn_text_set(n, t.as_ptr() as *const _, t.len()) });
});
host!(h_html_get, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let outer = a.get(1).is_true() as c_int;
	let mut len = 0;
	let t = take_cstr(dom(|| unsafe { ffi::vhn_html_get(n, outer, &mut len) }), len);
	ret_str(s, rv, &t);
});
host!(h_html_set, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let t = arg_str(s, &a, 1);
	dom(|| unsafe { ffi::vhn_html_set(n, t.as_ptr() as *const _, t.len()) });
});
host!(h_parse, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let t = arg_str(s, &a, 1);
	ret_node(rv, dom(|| unsafe { ffi::vhn_parse(n, t.as_ptr() as *const _, t.len()) }));
});
host!(h_clone, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let deep = a.get(1).is_true() as c_int;
	ret_node(rv, dom(|| unsafe { ffi::vhn_clone(n, deep) }));
});
host!(h_contains, |s, a, rv| {
	let (x, y) = (arg_node(s, &a, 0), arg_node(s, &a, 1));
	rv.set_bool(unsafe { ffi::vhn_contains(x, y) } != 0);
});
host!(h_connected, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	rv.set_bool(unsafe { ffi::vhn_connected(n) } != 0);
});

// ---- attributes and style

fn elem(n: Node) -> u32 {
	unsafe { ffi::vhn_elem(n) }
}

host!(h_get_attr, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let name = c(&arg_str(s, &a, 1));
	let e = elem(n);
	match dom(|| read_buf(|b, l| unsafe { ffi::html_dom_get_attr(e, name.as_ptr(), b, l) })) {
		Some(v) => ret_str(s, rv, &v),
		None => rv.set_null(),
	}
});
host!(h_set_attr, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let name = c(&arg_str(s, &a, 1));
	let v = c(&arg_str(s, &a, 2));
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_set_attr(e, name.as_ptr(), v.as_ptr()) });
});
host!(h_rm_attr, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let name = c(&arg_str(s, &a, 1));
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_remove_attr(e, name.as_ptr()) });
});
host!(h_attrs, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let mut out: Vec<v8::Local<v8::Value>> = Vec::new();
	let mut i = 0;
	loop {
		let (mut np, mut nl, mut vp, mut vl) = (std::ptr::null(), 0usize, std::ptr::null(), 0usize);
		if unsafe { ffi::vhn_attr_at(n, i, &mut np, &mut nl, &mut vp, &mut vl) } == 0 {
			break;
		}
		let name = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(np as *const u8, nl) }).into_owned();
		let val = if vl == 0 { String::new() } else { String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(vp as *const u8, vl) }).into_owned() };
		out.push(v8::String::new(s, &name).unwrap().into());
		out.push(v8::String::new(s, &val).unwrap().into());
		i += 1;
	}
	let arr = v8::Array::new_with_elements(s, &out);
	rv.set(arr.into());
});
host!(h_style_set, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let p = c(&arg_str(s, &a, 1));
	let v = c(&arg_str(s, &a, 2));
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_set_style(e, p.as_ptr(), v.as_ptr()) });
});
host!(h_style_get, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let p = c(&arg_str(s, &a, 1));
	let e = elem(n);
	let v = dom(|| read_buf(|b, l| unsafe { ffi::html_dom_get_style(e, p.as_ptr(), b, l) })).unwrap_or_default();
	ret_str(s, rv, &v);
});
host!(h_computed, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let p = c(&arg_str(s, &a, 1));
	let e = elem(n);
	match dom(|| read_buf(|b, l| unsafe { ffi::vibe_html_computed(e, p.as_ptr(), b, l) })) {
		Some(v) => ret_str(s, rv, &v),
		None => rv.set_null(),
	}
});

// ---- queries

host!(h_query_all, |s, a, rv| {
	let root = arg_node(s, &a, 0);
	let sel = c(&arg_str(s, &a, 1));
	let first = a.get(2).is_true();
	let ids = dom(|| {
		let n = unsafe { ffi::vhn_query_all(root, sel.as_ptr(), std::ptr::null_mut(), 0) };
		if n <= 0 {
			return Vec::new();
		}
		let n = if first { n.min(1) } else { n };
		let mut v = vec![std::ptr::null_mut(); n as usize];
		let got = unsafe { ffi::vhn_query_all(root, sel.as_ptr(), v.as_mut_ptr(), n) };
		v.truncate(got.min(n) as usize);
		v
	});
	let v: Vec<f64> = ids.iter().map(|p| *p as usize as f64).collect();
	ret_nums(s, rv, &v);
});
host!(h_matches, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let sel = c(&arg_str(s, &a, 1));
	rv.set_bool(dom(|| unsafe { ffi::vhn_matches(n, sel.as_ptr()) }) != 0);
});

// ---- layout

host!(h_rect, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	let mut r = ffi::Rect::default();
	let ok = dom(|| unsafe { ffi::html_dom_get_rect(e, &mut r) });
	if ok == 0 {
		ret_nums(s, rv, &[0.0, 0.0, 0.0, 0.0, 0.0]);
	} else {
		ret_nums(s, rv, &[r.x as f64, r.y as f64, r.w as f64, r.h as f64, 1.0]);
	}
});
host!(h_scroll, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	let mut sc = ffi::Scroll::default();
	let ok = dom(|| unsafe { ffi::html_dom_get_scroll(e, &mut sc) });
	ret_nums(s, rv, &[sc.left as f64, sc.top as f64, sc.width as f64, sc.height as f64, sc.client_w as f64, sc.client_h as f64, ok as f64]);
});
host!(h_set_scroll, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (l, t) = (arg_num(s, &a, 1) as f32, arg_num(s, &a, 2) as f32);
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_set_scroll(e, l, t) });
});
host!(h_element_at, |s, a, rv| {
	let (x, y) = (arg_num(s, &a, 0) as f32, arg_num(s, &a, 1) as f32);
	ret_node(rv, dom(|| unsafe { ffi::vhn_from_elem(ffi::html_dom_element_at(x, y)) }));
});
host!(h_shown, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	rv.set_bool(dom(|| unsafe { ffi::html_dom_is_shown(e) }) != 0);
});
host!(h_viewport, |s, a, rv| {
	let r = rt();
	let (w, h) = r.viewport.get();
	let (sw, sh) = r.screen.get();
	let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(8);
	ret_nums(s, rv, &[w as f64, h as f64, r.dpr as f64, sw as f64, sh as f64, cores as f64]);
});

// ---- form state, focus

host!(h_value, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	let v = dom(|| read_buf(|b, l| unsafe { ffi::html_dom_get_value(e, b, l) })).unwrap_or_default();
	ret_str(s, rv, &v);
});
host!(h_set_value, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let v = c(&arg_str(s, &a, 1));
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_set_value(e, v.as_ptr()) });
});
host!(h_checked, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	rv.set_bool(dom(|| unsafe { ffi::html_dom_get_checked(e) }) != 0);
});
host!(h_set_checked, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let on = a.get(1).is_true() as c_int;
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_set_checked(e, on) });
});
host!(h_focus, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_focus(e) });
});
host!(h_blur, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_blur(e) });
});
host!(h_active, |s, a, rv| { ret_node(rv, dom(|| unsafe { ffi::vhn_from_elem(ffi::html_dom_active_element()) })) });
host!(h_selection, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let e = elem(n);
	let (mut st, mut en) = (0, 0);
	let ok = dom(|| unsafe { ffi::html_dom_text_selection(e, &mut st, &mut en) });
	ret_nums(s, rv, &[st as f64, en as f64, ok as f64]);
});
host!(h_set_selection, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (st, en) = (arg_num(s, &a, 1) as c_int, arg_num(s, &a, 2) as c_int);
	let e = elem(n);
	dom(|| unsafe { ffi::html_dom_text_set_selection(e, st, en) });
});

// ---- canvas 2D

fn read_surface_rgba(r: &Rt, name: &str) -> Option<(Vec<u8>, u32, u32)> {
	let surfaces = r.shared.surfaces.lock().unwrap();
	let sf = surfaces.get(name)?;
	let b = sf.lock();
	if b.w == 0 || b.h == 0 || b.rgba.len() < (b.w as usize) * (b.h as usize) * 4 {
		return None;
	}
	Some((b.rgba.clone(), b.w, b.h))
}

fn canvas_key(n: Node) -> usize {
	n as usize
}

fn with_canvas<R>(n: Node, f: impl FnOnce(&mut Canvas) -> R) -> Option<R> {
	let r = rt();
	let mut m = r.canvases.borrow_mut();
	m.get_mut(&canvas_key(n)).map(f)
}

fn arg_mat(s: &mut v8::PinScope, a: &v8::FunctionCallbackArguments, i: i32) -> Mat {
	let mut m = canvas::IDENTITY;
	if let Ok(arr) = v8::Local::<v8::Array>::try_from(a.get(i)) {
		for (k, slot) in m.iter_mut().enumerate() {
			if let Some(v) = arr.get_index(s, k as u32) {
				*slot = v.number_value(s).unwrap_or(0.0) as f32;
			}
		}
	}
	m
}

fn arg_paint(s: &mut v8::PinScope, a: &v8::FunctionCallbackArguments, i: i32, m: &Mat, alpha: f32) -> canvas::Paint {
	let v = a.get(i);
	if let Ok(arr) = v8::Local::<v8::Array>::try_from(v) {
		let kind = arr.get_index(s, 0).and_then(|x| x.number_value(s)).unwrap_or(0.0) as i32;
		let coord_count: u32 = if kind == 1 { 6 } else { 4 };
		let mut coords = [0.0f32; 6];
		for k in 0..coord_count {
			coords[k as usize] = arr.get_index(s, 1 + k).and_then(|x| x.number_value(s)).unwrap_or(0.0) as f32;
		}
		let mut stops = Vec::new();
		let mut idx = 1 + coord_count;
		let len = arr.length();
		while idx + 1 < len {
			let off = arr.get_index(s, idx).and_then(|x| x.number_value(s)).unwrap_or(0.0) as f32;
			let col_s = arr.get_index(s, idx + 1).map(|x| x.to_rust_string_lossy(s)).unwrap_or_default();
			if let Some(c) = canvas::parse_color(&col_s) {
				stops.push((off, c));
			}
			idx += 2;
		}
		return if kind == 1 {
			canvas::Paint::radial(coords[0], coords[1], coords[2], coords[3], coords[4], coords[5], m, stops, alpha)
		} else {
			canvas::Paint::linear(coords[0], coords[1], coords[2], coords[3], m, stops, alpha)
		};
	}
	let c = canvas::parse_color(&arg_str(s, a, i)).unwrap_or([0.0, 0.0, 0.0, 1.0]);
	canvas::Paint::Solid([c[0] * alpha, c[1] * alpha, c[2] * alpha, c[3] * alpha])
}

fn parse_path_cmds(a: &v8::FunctionCallbackArguments, idx: i32) -> Vec<(Vec<(f32, f32)>, bool)> {
	let mut cmds: Vec<f64> = Vec::new();
	if let Ok(arr) = v8::Local::<v8::Float64Array>::try_from(a.get(idx)) {
		cmds = vec![0.0; arr.length()];
		let bytes = unsafe { std::slice::from_raw_parts_mut(cmds.as_mut_ptr() as *mut u8, cmds.len() * 8) };
		arr.copy_contents(bytes);
	}
	let mut polys: Vec<(Vec<(f32, f32)>, bool)> = Vec::new();
	let mut cur: Vec<(f32, f32)> = Vec::new();
	let mut i = 0;
	while i < cmds.len() {
		match cmds[i] as i32 {
			0 => {
				if cur.len() > 1 {
					polys.push((std::mem::take(&mut cur), false));
				}
				cur.clear();
				cur.push((cmds.get(i + 1).copied().unwrap_or(0.0) as f32, cmds.get(i + 2).copied().unwrap_or(0.0) as f32));
				i += 3;
			}
			1 => {
				cur.push((cmds.get(i + 1).copied().unwrap_or(0.0) as f32, cmds.get(i + 2).copied().unwrap_or(0.0) as f32));
				i += 3;
			}
			_ => {
				if cur.len() > 1 {
					let start = cur[0];
					polys.push((std::mem::take(&mut cur), true));
					cur.push(start);
				}
				i += 1;
			}
		}
	}
	if cur.len() > 1 {
		polys.push((cur, false));
	}
	polys
}

host!(h_cv_size, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (w, h) = (arg_num(s, &a, 1).max(0.0) as u32, arg_num(s, &a, 2).max(0.0) as u32);
	let r = rt();
	let mut m = r.canvases.borrow_mut();
	match m.get_mut(&canvas_key(n)) {
		Some(cv) => cv.resize(w, h),
		None => {
			m.insert(canvas_key(n), Canvas::new(w, h));
		}
	}
});
host!(h_cv_save, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	with_canvas(n, |cv| cv.save());
});
host!(h_cv_restore, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	with_canvas(n, |cv| cv.restore());
});
host!(h_cv_reset_clip, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	with_canvas(n, |cv| cv.reset_clip());
});
// (canvas, Float64Array path, evenodd)
host!(h_cv_clip, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let polys: Vec<Vec<(f32, f32)>> = parse_path_cmds(&a, 1).into_iter().map(|p| p.0).collect();
	let evenodd = a.get(2).is_true();
	with_canvas(n, |cv| cv.clip_polys(&polys, evenodd));
});
// (canvas, x, y, w, h, paint, matrix, alpha, op)
host!(h_cv_fill_rect, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (x, y, w, h) = (arg_num(s, &a, 1) as f32, arg_num(s, &a, 2) as f32, arg_num(s, &a, 3) as f32, arg_num(s, &a, 4) as f32);
	let alpha = arg_num(s, &a, 7) as f32;
	let m = arg_mat(s, &a, 6);
	let paint = arg_paint(s, &a, 5, &m, alpha);
	let op = canvas::op_from(&arg_str(s, &a, 8));
	with_canvas(n, |cv| cv.fill_rect(x, y, w, h, &m, &paint, op));
});
host!(h_cv_clear_rect, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (x, y, w, h) = (arg_num(s, &a, 1) as f32, arg_num(s, &a, 2) as f32, arg_num(s, &a, 3) as f32, arg_num(s, &a, 4) as f32);
	let m = arg_mat(s, &a, 5);
	with_canvas(n, |cv| cv.clear_rect(x, y, w, h, &m));
});
// (canvas, Float64Array path, paint, fill(1)/stroke(0), evenodd, lineWidth, alpha, op, matrix, cap, join, miterLimit, dash, dashOffset)
host!(h_cv_path, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let polys = parse_path_cmds(&a, 1);
	let alpha = arg_num(s, &a, 6) as f32;
	let m = arg_mat(s, &a, 8);
	let paint = arg_paint(s, &a, 2, &m, alpha);
	let fill = a.get(3).is_true();
	let evenodd = a.get(4).is_true();
	let lw = arg_num(s, &a, 5) as f32;
	let op = canvas::op_from(&arg_str(s, &a, 7));
	let cap = canvas::cap_from(&arg_str(s, &a, 9));
	let join = canvas::join_from(&arg_str(s, &a, 10));
	let miter_limit = arg_num(s, &a, 11) as f32;
	let mut dash = Vec::new();
	if let Ok(arr) = v8::Local::<v8::Array>::try_from(a.get(12)) {
		for k in 0..arr.length() {
			if let Some(v) = arr.get_index(s, k).and_then(|x| x.number_value(s)) {
				if v >= 0.0 {
					dash.push(v as f32);
				}
			}
		}
	}
	let dash_offset = arg_num(s, &a, 13) as f32;
	with_canvas(n, |cv| {
		if fill {
			let p: Vec<Vec<(f32, f32)>> = polys.into_iter().map(|p| p.0).collect();
			cv.fill_polys(&p, &paint, evenodd, op);
		} else {
			let opts = canvas::StrokeOpts { width: lw, cap, join, miter_limit: if miter_limit > 0.0 { miter_limit } else { 10.0 }, dash: &dash, dash_offset };
			cv.stroke_polys(&polys, &opts, &paint, op);
		}
	});
});
// (canvas, srcKind 0 canvas / 1 image, srcId, sx, sy, sw, sh, dx, dy, dw, dh, matrix, alpha, smooth, op)
host!(h_cv_draw, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let kind = arg_num(s, &a, 1) as i32;
	let src_id = arg_num(s, &a, 2);
	let mut v = [0f32; 8];
	for (k, slot) in v.iter_mut().enumerate() {
		*slot = arg_num(s, &a, 3 + k as i32) as f32;
	}
	let m = arg_mat(s, &a, 11);
	let alpha = arg_num(s, &a, 12) as f32;
	let smooth = a.get(13).is_true();
	let op = canvas::op_from(&arg_str(s, &a, 14));
	let r = rt();
	let src: Option<(Vec<u8>, u32, u32)> = if kind == 1 {
		r.images.borrow().get(&(src_id as u32)).map(|im| (im.px.clone(), im.w, im.h))
	} else {
		let key = src_id as usize;
		let surf_name = r.canvases.borrow().get(&key).and_then(|c| c.surface.clone());
		if let Some(name) = surf_name {
			read_surface_rgba(&r, &name).map(|(mut px, w, h)| {
				for chunk in px.chunks_exact_mut(4) {
					let a = chunk[3];
					if a < 255 {
						let af = a as u16;
						chunk[0] = ((chunk[0] as u16 * af + 127) / 255) as u8;
						chunk[1] = ((chunk[1] as u16 * af + 127) / 255) as u8;
						chunk[2] = ((chunk[2] as u16 * af + 127) / 255) as u8;
					}
				}
				(px, w, h)
			})
		} else {
			r.canvases.borrow().get(&key).map(|c| (c.px.clone(), c.w, c.h))
		}
	};
	if let Some((px, w, h)) = src {
		with_canvas(n, |cv| cv.draw_image(&px, w, h, [v[0], v[1], v[2], v[3]], [v[4], v[5], v[6], v[7]], &m, alpha, smooth, op));
	}
});
// (canvas, Uint8ClampedArray, iw, ih, dx, dy, rx, ry, rw, rh)
host!(h_cv_put, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let Some(data) = arg_bytes(&a, 1) else { return };
	let mut v = [0i32; 8];
	for (k, slot) in v.iter_mut().enumerate() {
		*slot = arg_num(s, &a, 2 + k as i32) as i32;
	}
	with_canvas(n, |cv| cv.put_image_data(&data, v[0] as u32, v[1] as u32, v[2], v[3], v[4], v[5], v[6], v[7]));
});
host!(h_cv_get, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let (x, y, w, h) = (arg_num(s, &a, 1) as i32, arg_num(s, &a, 2) as i32, arg_num(s, &a, 3).max(0.0) as u32, arg_num(s, &a, 4).max(0.0) as u32);
	let r = rt();
	let surf_name = r.canvases.borrow().get(&canvas_key(n)).and_then(|c| c.surface.clone());
	let data = if let Some(name) = surf_name {
		let mut out = vec![0u8; (w * h * 4) as usize];
		if let Some((rgba, sw, sh)) = read_surface_rgba(&r, &name) {
			for row in 0..h as i32 {
				let sy = y + row;
				if sy < 0 || sy >= sh as i32 {
					continue;
				}
				let sx0 = x.max(0);
				let sx1 = (x + w as i32).min(sw as i32);
				if sx1 <= sx0 {
					continue;
				}
				let copy_px = (sx1 - sx0) as usize;
				let src_off = ((sy as usize) * (sw as usize) + sx0 as usize) * 4;
				let dst_off = ((row as usize) * (w as usize) + (sx0 - x) as usize) * 4;
				out[dst_off..dst_off + copy_px * 4].copy_from_slice(&rgba[src_off..src_off + copy_px * 4]);
			}
		}
		out
	} else {
		with_canvas(n, |cv| cv.get_image_data(x, y, w, h)).unwrap_or_else(|| vec![0; (w * h * 4) as usize])
	};
	let u = new_u8(s, data);
	rv.set(u.into());
});
// (canvas, text, x, y, font, paint, align, baseline, matrix, alpha, op)
host!(h_cv_text, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let t = arg_str(s, &a, 1);
	let (x, y) = (arg_num(s, &a, 2) as f32, arg_num(s, &a, 3) as f32);
	let spec = text::parse_font(&arg_str(s, &a, 4));
	let alpha = arg_num(s, &a, 9) as f32;
	let m = arg_mat(s, &a, 8);
	let paint = arg_paint(s, &a, 5, &m, alpha);
	let align = arg_str(s, &a, 6);
	let baseline = arg_str(s, &a, 7);
	let op = canvas::op_from(&arg_str(s, &a, 10));
	let (dx, dy) = canvas::apply(&m, x, y);
	let scale = (m[0] * m[3] - m[1] * m[2]).abs().sqrt();
	let r = rt();
	let mut pts: Vec<(i32, i32, u8)> = Vec::new();
	dom(|| text::raster(&r.fonts, &spec, &t, dx, dy, scale, &align, &baseline, |px, py, cov| pts.push((px, py, cov))));
	with_canvas(n, |cv| {
		for (px, py, cov) in pts {
			cv.coverage(px, py, cov, &paint, op);
		}
		cv.dirty = true;
	});
});
host!(h_cv_to_png, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let png_data = with_canvas(n, |cv| {
		if cv.w == 0 || cv.h == 0 {
			return Vec::new();
		}
		let straight = cv.straight();
		let mut out = Vec::new();
		let mut enc = png::Encoder::new(&mut out, cv.w, cv.h);
		enc.set_color(png::ColorType::Rgba);
		enc.set_depth(png::BitDepth::Eight);
		if let Ok(mut wr) = enc.write_header() {
			let _ = wr.write_image_data(&straight);
		}
		out
	})
	.unwrap_or_default();
	let u = new_u8(s, png_data);
	rv.set(u.into());
});
host!(h_clipboard_get, |s, a, rv| {
	let text = super::get_clipboard_text();
	ret_str(s, rv, &text);
});
host!(h_clipboard_set, |s, a, rv| {
	let text = arg_str(s, &a, 0);
	super::set_clipboard_cache(text.clone());
	rt().shared.emit(AppEvent::Emit { name: "clipboard".into(), json: text });
});
host!(h_measure, |s, a, rv| {
	let t = arg_str(s, &a, 0);
	let spec = text::parse_font(&arg_str(s, &a, 1));
	let r = rt();
	let (w, asc, desc) = dom(|| text::measure(&r.fonts, &spec, &t));
	ret_nums(s, rv, &[w as f64, asc as f64, desc as f64]);
});
host!(h_bind_surface, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	let name = arg_str(s, &a, 1);
	let r = rt();
	let mut m = r.canvases.borrow_mut();
	let cv = m.entry(canvas_key(n)).or_insert_with(|| Canvas::new(0, 0));
	cv.surface = if name.is_empty() { None } else { Some(name) };
	cv.surface_seq = u64::MAX;
	cv.dirty = true;
});
host!(h_cv_drop, |s, a, rv| {
	let n = arg_node(s, &a, 0);
	rt().canvases.borrow_mut().remove(&canvas_key(n));
});

// ---- images

fn resolve_local(root: &Path, url: &str) -> Option<PathBuf> {
	let u = url.split(['?', '#']).next().unwrap_or(url);
	if let Some(p) = u.strip_prefix("file://") {
		return Some(PathBuf::from(p));
	}
	if u.contains("://") || u.starts_with("data:") || u.starts_with("blob:") {
		return None;
	}
	let rel = u.trim_start_matches('/');
	let rel = percent_decode(rel);
	Some(root.join(rel))
}

fn percent_decode(s: &str) -> String {
	let b = s.as_bytes();
	let mut out = Vec::with_capacity(b.len());
	let mut i = 0;
	while i < b.len() {
		if b[i] == b'%' && i + 2 < b.len() {
			if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
				out.push(v);
				i += 3;
				continue;
			}
		}
		out.push(b[i]);
		i += 1;
	}
	String::from_utf8_lossy(&out).into_owned()
}

fn store_image(img: canvas::Image) -> (u32, u32, u32) {
	let r = rt();
	let id = r.next_image.get() + 1;
	r.next_image.set(id);
	let (w, h) = (img.w, img.h);
	r.images.borrow_mut().insert(id, Rc::new(img));
	(id, w, h)
}

// (bytes) -> [id, w, h] or null
host!(h_img_decode, |s, a, rv| {
	let Some(b) = arg_bytes(&a, 0) else {
		rv.set_null();
		return;
	};
	let img = if b.starts_with(b"<svg") || b.starts_with(b"<?xml") { rasterize_svg(&b) } else { canvas::decode(&b) };
	match img {
		Some(img) => {
			let (id, w, h) = store_image(img);
			ret_nums(s, rv, &[id as f64, w as f64, h as f64]);
		}
		None => rv.set_null(),
	}
});
host!(h_img_drop, |s, a, rv| {
	let id = arg_num(s, &a, 0) as u32;
	rt().images.borrow_mut().remove(&id);
});

unsafe extern "C" {
	fn nsvgParse(input: *mut std::ffi::c_char, units: *const std::ffi::c_char, dpi: f32) -> *mut c_void;
	fn nsvgDelete(img: *mut c_void);
	fn nsvgCreateRasterizer() -> *mut c_void;
	fn nsvgDeleteRasterizer(r: *mut c_void);
	fn nsvgRasterize(r: *mut c_void, img: *mut c_void, tx: f32, ty: f32, scale: f32, dst: *mut u8, w: c_int, h: c_int, stride: c_int);
}

fn rasterize_svg(b: &[u8]) -> Option<canvas::Image> {
	let mut src = b.to_vec();
	src.push(0);
	let units = c("px");
	unsafe {
		let img = nsvgParse(src.as_mut_ptr() as *mut _, units.as_ptr(), 96.0);
		if img.is_null() {
			return None;
		}
		// NSVGimage starts with float width, height
		let wh = img as *const f32;
		let (w, h) = ((*wh).ceil().max(1.0) as u32, (*wh.add(1)).ceil().max(1.0) as u32);
		let mut px = vec![0u8; (w * h * 4) as usize];
		let r = nsvgCreateRasterizer();
		nsvgRasterize(r, img, 0.0, 0.0, 1.0, px.as_mut_ptr(), w as c_int, h as c_int, (w * 4) as c_int);
		nsvgDeleteRasterizer(r);
		nsvgDelete(img);
		canvas::premultiply(&mut px);
		Some(canvas::Image { w, h, px })
	}
}

// ---- compression (DecompressionStream / CompressionStream)

fn crc32(b: &[u8]) -> u32 {
	let mut c = !0u32;
	for &x in b {
		c ^= x as u32;
		for _ in 0..8 {
			c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
		}
	}
	!c
}

fn gunzip(b: &[u8]) -> Option<Vec<u8>> {
	if b.len() < 18 || b[0] != 0x1f || b[1] != 0x8b {
		return None;
	}
	let flg = b[3];
	let mut i = 10;
	if flg & 4 != 0 {
		i += 2 + u16::from_le_bytes([b[i], b[i + 1]]) as usize;
	}
	for bit in [8u8, 16] {
		if flg & bit != 0 {
			while i < b.len() && b[i] != 0 {
				i += 1;
			}
			i += 1;
		}
	}
	if flg & 2 != 0 {
		i += 2;
	}
	miniz_oxide::inflate::decompress_to_vec(b.get(i..)?).ok()
}

// (bytes, format, compress) -> bytes or null
host!(h_inflate, |s, a, rv| {
	let b = arg_bytes(&a, 0).unwrap_or_default();
	let fmt = arg_str(s, &a, 1);
	let out = if a.get(2).is_true() {
		Some(match fmt.as_str() {
			"deflate" => miniz_oxide::deflate::compress_to_vec_zlib(&b, 6),
			"deflate-raw" => miniz_oxide::deflate::compress_to_vec(&b, 6),
			_ => {
				let mut o = vec![0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255];
				o.extend(miniz_oxide::deflate::compress_to_vec(&b, 6));
				o.extend(crc32(&b).to_le_bytes());
				o.extend((b.len() as u32).to_le_bytes());
				o
			}
		})
	} else {
		match fmt.as_str() {
			"deflate" => miniz_oxide::inflate::decompress_to_vec_zlib(&b).ok(),
			"deflate-raw" => miniz_oxide::inflate::decompress_to_vec(&b).ok(),
			_ => gunzip(&b),
		}
	};
	match out {
		Some(v) => {
			let u = new_u8(s, v);
			rv.set(u.into());
		}
		None => rv.set_null(),
	}
});

// ---- loop, misc

host!(h_now, |s, a, rv| { rv.set_double(now_ms()) });
host!(h_print, |s, a, rv| {
	let lvl = arg_str(s, &a, 0);
	let t = arg_str(s, &a, 1);
	let name = &rt().shared.name;
	if lvl.is_empty() { eprintln!("[{name}] {t}") } else { eprintln!("[{name}] {lvl}: {t}") }
});
host!(h_want_raf, |s, a, rv| {
	rt().raf_wanted.set(true);
});
host!(h_utf8_encode, |s, a, rv| {
	let t = arg_str(s, &a, 0);
	let u = new_u8(s, t.into_bytes());
	rv.set(u.into());
});
host!(h_utf8_decode, |s, a, rv| {
	let b = arg_bytes(&a, 0).unwrap_or_default();
	let st = v8::String::new_from_utf8(s, &b, v8::NewStringType::Normal).unwrap_or_else(|| v8::String::empty(s));
	rv.set(st.into());
});
host!(h_latin1_decode, |s, a, rv| {
	let b = arg_bytes(&a, 0).unwrap_or_default();
	let st = v8::String::new_from_one_byte(s, &b, v8::NewStringType::Normal).unwrap_or_else(|| v8::String::empty(s));
	rv.set(st.into());
});
host!(h_host, |s, a, rv| {
	let name = arg_str(s, &a, 0);
	let arg = arg_str(s, &a, 1);
	let r = rt();
	match r.shared.hosts.get(&name) {
		Some(f) => {
			let out = f(&arg);
			ret_str(s, rv, &out);
		}
		None => rv.set_undefined(),
	}
});
host!(h_emit, |s, a, rv| {
	let name = arg_str(s, &a, 0);
	let json = arg_str(s, &a, 1);
	let r = rt();
	let ev = match name.as_str() {
		"pointerlock" => AppEvent::PointerLock(json == "true"),
		"fullscreen" => AppEvent::Fullscreen(json == "true"),
		"title" => AppEvent::Title(json),
		_ => AppEvent::Emit { name, json },
	};
	r.shared.emit(ev);
});
host!(h_view, |s, a, rv| {
	// (op 0 open/move, 1 close, id, x, y, w, h)
	let op = arg_num(s, &a, 0) as i32;
	let id = arg_str(s, &a, 1);
	let (x, y, w, h) = (arg_num(s, &a, 2) as f32, arg_num(s, &a, 3) as f32, arg_num(s, &a, 4) as f32, arg_num(s, &a, 5) as f32);
	let r = rt();
	let ev = {
		let mut views = r.shared.views.lock().unwrap();
		if op == 1 {
			views.retain(|v| v.id != id);
			AppEvent::ViewClose { id }
		} else if let Some(v) = views.iter_mut().find(|v| v.id == id) {
			v.x = x;
			v.y = y;
			v.w = w;
			v.h = h;
			AppEvent::ViewMove { id, x, y, w, h }
		} else {
			views.push(super::View { id: id.clone(), x, y, w, h, frame: None });
			AppEvent::ViewOpen { id, x, y, w, h }
		}
	};
	r.view_dirty.set(true);
	r.shared.emit(ev);
});
host!(h_storage_load, |s, a, rv| {
	let t = std::fs::read_to_string(&rt().storage_path).unwrap_or_default();
	ret_str(s, rv, &t);
});
host!(h_storage_save, |s, a, rv| {
	let t = arg_str(s, &a, 0);
	let p = rt().storage_path.clone();
	if let Some(d) = p.parent() {
		let _ = std::fs::create_dir_all(d);
	}
	let tmp = p.with_extension("tmp");
	if std::fs::write(&tmp, t).is_ok() {
		let _ = std::fs::rename(&tmp, &p);
	}
});
host!(h_read_file, |s, a, rv| {
	// synchronous local read (module loaders, ?raw imports): bytes or null
	let url = arg_str(s, &a, 0);
	let r = rt();
	match resolve_local(&r.root, &url).and_then(|p| std::fs::read(p).ok()) {
		Some(b) => {
			let u = new_u8(s, b);
			rv.set(u.into());
		}
		None => rv.set_null(),
	}
});
// (url, method, headersJson, body|null) -> id; completion arrives as __vnFetchDone
host!(h_fetch, |s, a, rv| {
	let url = arg_str(s, &a, 0);
	let method = arg_str(s, &a, 1);
	let headers = arg_str(s, &a, 2);
	let body = arg_bytes(&a, 3);
	let r = rt();
	let id = r.fetch_id.get() + 1;
	r.fetch_id.set(id);
	let tx = r.shared.tx.clone();
	let root = r.root.clone();
	std::thread::spawn(move || {
		let res = do_fetch(id, &root, &url, &method, &headers, body);
		let _ = tx.send(Input::FetchDone(res));
	});
	rv.set_double(id as f64);
});

fn do_fetch(id: u32, root: &Path, url: &str, method: &str, headers: &str, body: Option<Vec<u8>>) -> FetchResult {
	let mut cache_local_path: Option<PathBuf> = None;
	let mut effective_url = url.to_string();
	if let Some(p) = resolve_local(root, url) {
		let coop_coep = "\"cross-origin-opener-policy\":\"same-origin\",\"cross-origin-embedder-policy\":\"credentialless\",\"cross-origin-resource-policy\":\"cross-origin\"";
		if let Ok(b) = std::fs::read(&p) {
			return FetchResult { id, status: 200, headers: format!("{{\"content-type\":\"{}\",{coop_coep}}}", mime(&p)), body: Some(b), error: None };
		}
		if url.starts_with('/') {
			// Standalone vibebox ships a minimal public cache; fetch missing app/asar/vab assets on demand and cache locally.
			effective_url = format!("https://vibeos.fracit.al{url}");
			cache_local_path = Some(p);
		} else {
			return FetchResult { id, status: 404, headers: format!("{{{coop_coep}}}"), body: Some(Vec::new()), error: None };
		}
	}
	if !(effective_url.starts_with("http://") || effective_url.starts_with("https://")) {
		return FetchResult { id, status: 0, headers: "{}".into(), body: None, error: Some(format!("unsupported URL {effective_url}")) };
	}
	let url = effective_url.as_str();
	let dir = std::env::temp_dir();
	let hfile = dir.join(format!("vn-fetch-{}-{id}.h", std::process::id()));
	let mut cmd = std::process::Command::new("curl");
	cmd.args(["-sS", "-L", "--max-time", "60", "-D"]).arg(&hfile).arg("-X").arg(if method.is_empty() { "GET" } else { method });
	// headers JSON is a flat {"name":"value"} object from prelude.js
	for pair in headers.trim_matches(|c| c == '{' || c == '}').split("\",\"") {
		let kv: Vec<&str> = pair.trim_matches('"').splitn(2, "\":\"").collect();
		if kv.len() == 2 && !kv[0].is_empty() {
			cmd.arg("-H").arg(format!("{}: {}", kv[0], kv[1]));
		}
	}
	let body_file = body.map(|b| {
		let f = dir.join(format!("vn-fetch-{}-{id}.b", std::process::id()));
		let _ = std::fs::write(&f, b);
		f
	});
	if let Some(f) = &body_file {
		cmd.arg("--data-binary").arg(format!("@{}", f.display()));
	}
	cmd.arg("--").arg(url);
	let out = cmd.output();
	let head = std::fs::read_to_string(&hfile).unwrap_or_default();
	let _ = std::fs::remove_file(&hfile);
	if let Some(f) = body_file {
		let _ = std::fs::remove_file(f);
	}
	match out {
		Ok(o) if o.status.success() => {
			// the last response block (after redirects)
			let block = head.split("\r\n\r\n").filter(|b| b.starts_with("HTTP/")).last().unwrap_or("");
			let mut lines = block.lines();
			let status = lines.next().and_then(|l| l.split_whitespace().nth(1)).and_then(|s| s.parse().ok()).unwrap_or(200);
			let mut hj = String::from("{");
			for l in lines {
				if let Some((k, v)) = l.split_once(':') {
					if hj.len() > 1 {
						hj.push(',');
					}
					hj.push_str(&format!("{:?}:{:?}", k.trim().to_ascii_lowercase(), v.trim()));
				}
			}
			hj.push('}');
			if status == 200 {
				if let Some(local_p) = cache_local_path {
					if let Some(parent) = local_p.parent() {
						let _ = std::fs::create_dir_all(parent);
					}
					let _ = std::fs::write(&local_p, &o.stdout);
				}
			}
			FetchResult { id, status, headers: hj, body: Some(o.stdout), error: None }
		}
		Ok(o) => FetchResult { id, status: 0, headers: "{}".into(), body: None, error: Some(String::from_utf8_lossy(&o.stderr).trim().to_string()) },
		Err(e) => FetchResult { id, status: 0, headers: "{}".into(), body: None, error: Some(e.to_string()) },
	}
}

fn mime(p: &Path) -> &'static str {
	match p.extension().and_then(|e| e.to_str()).unwrap_or("") {
		"html" | "htm" => "text/html",
		"css" => "text/css",
		"js" | "mjs" => "text/javascript",
		"json" => "application/json",
		"png" => "image/png",
		"jpg" | "jpeg" => "image/jpeg",
		"gif" => "image/gif",
		"svg" => "image/svg+xml",
		"webp" => "image/webp",
		"wasm" => "application/wasm",
		"txt" => "text/plain",
		_ => "application/octet-stream",
	}
}

fn resolve_host_bin(cmd: &str) -> Option<PathBuf> {
	let trimmed = cmd.trim();
	if trimmed.is_empty() || trimmed.contains('\0') {
		return None;
	}
	let name = Path::new(trimmed).file_name()?.to_str()?;
	if name.is_empty() || name == "." || name == ".." {
		return None;
	}
	if trimmed.starts_with('/') {
		let p = PathBuf::from(trimmed);
		if p.is_file() {
			return Some(p);
		}
	}
	let path_var = std::env::var_os("PATH").unwrap_or_else(|| std::ffi::OsString::from("/usr/local/bin:/usr/bin:/bin"));
	for dir in std::env::split_paths(&path_var) {
		let cand = dir.join(name);
		if cand.is_file() {
			return Some(cand);
		}
	}
	None
}

host!(h_has_host_app, |s, a, rv| {
	let cmd = arg_str(s, &a, 0);
	rv.set_bool(resolve_host_bin(&cmd).is_some());
});

// (cmd, argsArray?, envObject?) -> JSON string {"ok":true,"pid":N} or {"ok":false,"error":"..."}
host!(h_launch_xfce_app, |s, a, rv| {
	let cmd = arg_str(s, &a, 0);
	let Some(bin) = resolve_host_bin(&cmd) else {
		let msg = format!("host app not found: {cmd}");
		ret_str(s, rv, &format!("{{\"ok\":false,\"error\":{:?}}}", msg));
		return;
	};
	let mut proc = std::process::Command::new(&bin);
	if let Ok(arr) = v8::Local::<v8::Array>::try_from(a.get(1)) {
		for idx in 0..arr.length() {
			if let Some(v) = arr.get_index(s, idx) {
				if !v.is_null_or_undefined() {
					proc.arg(v.to_rust_string_lossy(s));
				}
			}
		}
	}
	if let Ok(obj) = v8::Local::<v8::Object>::try_from(a.get(2)) {
		if let Some(keys) = obj.get_own_property_names(s, v8::GetPropertyNamesArgs::default()) {
			for idx in 0..keys.length() {
				if let Some(k) = keys.get_index(s, idx) {
					let ks = k.to_rust_string_lossy(s);
					// Preserve host XDG_DATA_DIRS so real Linux XFCE binaries resolve host schemas and icons
					if ks.is_empty() || ks == "XDG_DATA_DIRS" {
						continue;
					}
					if let Some(v) = obj.get(s, k) {
						if !v.is_null_or_undefined() {
							proc.env(ks, v.to_rust_string_lossy(s));
						}
					}
				}
			}
		}
	}
	proc.stdin(std::process::Stdio::null())
		.stdout(std::process::Stdio::null())
		.stderr(std::process::Stdio::null());
	match proc.spawn() {
		Ok(child) => {
			let pid = child.id();
			ret_str(s, rv, &format!("{{\"ok\":true,\"pid\":{pid}}}"));
		}
		Err(e) => {
			let msg = format!("failed to launch {}: {e}", bin.display());
			ret_str(s, rv, &format!("{{\"ok\":false,\"error\":{:?}}}", msg));
		}
	}
});

macro_rules! install_hosts {
	($s:expr, $obj:expr, $($name:literal => $f:ident),* $(,)?) => {
		$({
			let func = v8::Function::new($s, $f).unwrap();
			let k = v8::String::new($s, $name).unwrap();
			$obj.set($s, k.into(), func.into());
		})*
	};
}

fn install(cs: &mut v8::PinScope, host: v8::Local<v8::Object>) {
	install_hosts!(cs, host,
		"document" => h_document,
		"root" => h_root,
		"head" => h_head,
		"body" => h_body,
		"type" => h_type,
		"parent" => h_parent,
		"first" => h_first,
		"last" => h_last,
		"next" => h_next,
		"prev" => h_prev,
		"children" => h_children,
		"tag" => h_tag,
		"ns" => h_ns,
		"create" => h_create,
		"createSvg" => h_create_svg,
		"createText" => h_create_text,
		"createComment" => h_create_comment,
		"createFragment" => h_create_fragment,
		"insert" => h_insert,
		"detach" => h_detach,
		"textGet" => h_text_get,
		"textSet" => h_text_set,
		"htmlGet" => h_html_get,
		"htmlSet" => h_html_set,
		"parse" => h_parse,
		"clone" => h_clone,
		"contains" => h_contains,
		"connected" => h_connected,
		"getAttr" => h_get_attr,
		"setAttr" => h_set_attr,
		"rmAttr" => h_rm_attr,
		"attrs" => h_attrs,
		"styleSet" => h_style_set,
		"styleGet" => h_style_get,
		"computed" => h_computed,
		"queryAll" => h_query_all,
		"matches" => h_matches,
		"rect" => h_rect,
		"scroll" => h_scroll,
		"setScroll" => h_set_scroll,
		"elementAt" => h_element_at,
		"shown" => h_shown,
		"viewport" => h_viewport,
		"value" => h_value,
		"setValue" => h_set_value,
		"checked" => h_checked,
		"setChecked" => h_set_checked,
		"focus" => h_focus,
		"blur" => h_blur,
		"active" => h_active,
		"selection" => h_selection,
		"setSelection" => h_set_selection,
		"cvSize" => h_cv_size,
		"cvSave" => h_cv_save,
		"cvRestore" => h_cv_restore,
		"cvResetClip" => h_cv_reset_clip,
		"cvClip" => h_cv_clip,
		"cvFillRect" => h_cv_fill_rect,
		"cvClearRect" => h_cv_clear_rect,
		"cvPath" => h_cv_path,
		"cvDraw" => h_cv_draw,
		"cvPut" => h_cv_put,
		"cvGet" => h_cv_get,
		"cvText" => h_cv_text,
		"cvToPng" => h_cv_to_png,
		"clipboardGet" => h_clipboard_get,
		"clipboardSet" => h_clipboard_set,
		"measure" => h_measure,
		"bindSurface" => h_bind_surface,
		"cvDrop" => h_cv_drop,
		"imgDecode" => h_img_decode,
		"imgDrop" => h_img_drop,
		"now" => h_now,
		"print" => h_print,
		"wantRaf" => h_want_raf,
		"utf8Encode" => h_utf8_encode,
		"utf8Decode" => h_utf8_decode,
		"latin1Decode" => h_latin1_decode,
		"host" => h_host,
		"emit" => h_emit,
		"view" => h_view,
		"storageLoad" => h_storage_load,
		"storageSave" => h_storage_save,
		"readFile" => h_read_file,
		"fetch" => h_fetch,
		"inflate" => h_inflate,
		"hasHostApp" => h_has_host_app,
		"launchXfceApp" => h_launch_xfce_app,
	);
}

// ---- remote images: the page origin maps to the app root, other http(s) images download in the
// background into ~/.cache/vibebox/native/img

pub const ORIGIN: &str = "http://vibenative.localhost";

unsafe extern "C" fn remote_fetch(url: *const std::ffi::c_char, path: *mut std::ffi::c_char, cap: usize) -> c_int {
	let url = unsafe { CStr::from_ptr(url) }.to_string_lossy().into_owned();
	let put = |p: &Path| -> c_int {
		let b = p.to_string_lossy();
		if b.len() + 1 > cap {
			return -1;
		}
		unsafe {
			std::ptr::copy_nonoverlapping(b.as_ptr(), path as *mut u8, b.len());
			*path.add(b.len()) = 0;
		}
		0
	};
	if let Some(rest) = url.strip_prefix(ORIGIN) {
		let Some(r) = try_rt() else { return -1 };
		let Some(p) = resolve_local(&r.root, rest) else { return -1 };
		if !p.exists() {
			return -1;
		}
		return if put(&p) == 0 { 1 } else { -1 };
	}
	let dir = super::cli::bundle_dir().join("img");
	let mut h: u64 = 0xcbf2_9ce4_8422_2325;
	for b in url.bytes() {
		h = (h ^ b as u64).wrapping_mul(0x100_0000_01b3);
	}
	let file = dir.join(format!("{h:016x}"));
	if put(&file) != 0 {
		return -1;
	}
	if file.exists() {
		return 1;
	}
	static PENDING: std::sync::Mutex<Vec<u64>> = std::sync::Mutex::new(Vec::new());
	if PENDING.lock().unwrap().contains(&h) {
		return 0;
	}
	PENDING.lock().unwrap().push(h);
	let tx = try_rt().map(|r| r.shared.tx.clone());
	std::thread::spawn(move || {
		let _ = std::fs::create_dir_all(&dir);
		let tmp = file.with_extension("part");
		let ok = std::process::Command::new("curl").args(["-fsSL", "--max-time", "60", "-o"]).arg(&tmp).arg("--").arg(&url).status().map(|s| s.success()).unwrap_or(false);
		if ok {
			let _ = std::fs::rename(&tmp, &file);
		} else {
			let _ = std::fs::write(&file, b"");
		}
		let _ = std::fs::remove_file(&tmp);
		PENDING.lock().unwrap().retain(|x| *x != h);
		let _ = with_doc(std::ptr::null_mut(), || unsafe { ffi::vibe_html_asset_arrived() });
		if let Some(tx) = tx {
			let _ = tx.send(Input::Wake);
		}
	});
	0
}

// ---- engine events -> JS

unsafe extern "C" fn event_hook(_user: *mut c_void, ev: *const c_void, target: Node, bubbles: c_int) -> c_int {
	let Some(r) = try_rt() else { return 1 };
	let ev = unsafe { &*(ev as *const ffi::HtmlEvent) };
	let ty = unsafe { CStr::from_ptr(ev.kind) }.to_string_lossy().into_owned();
	let value = if ev.value.is_null() { String::new() } else { unsafe { CStr::from_ptr(ev.value) }.to_string_lossy().into_owned() };
	let key = r.key.borrow().clone();
	let f = r.js_event.borrow().clone();
	let Some(f) = f else { return 1 };
	let res = with_js(&r, |s| {
		let f = v8::Local::new(s, &f);
		let args: Vec<v8::Local<v8::Value>> = vec![
			v8::String::new(s, &ty).unwrap().into(),
			v8::Number::new(s, target as usize as f64).into(),
			v8::Number::new(s, ev.x as f64).into(),
			v8::Number::new(s, ev.y as f64).into(),
			v8::Number::new(s, ev.button as f64).into(),
			v8::Number::new(s, ev.key as f64).into(),
			v8::Number::new(s, ev.mods as f64).into(),
			v8::String::new(s, &value).unwrap().into(),
			v8::Boolean::new(s, ev.checked != 0).into(),
			v8::Boolean::new(s, bubbles != 0).into(),
			v8::String::new(s, &key.key).unwrap().into(),
			v8::String::new(s, &key.code).unwrap().into(),
			v8::Boolean::new(s, key.repeat).into(),
		];
		let recv = v8::undefined(s).into();
		f.call(s, recv, &args).map(|v| v.boolean_value(s))
	});
	let ok = res.flatten().unwrap_or(true);
	if ty == "keydown" && !ok {
		r.keydown_prevented.set(true);
	}
	ok as c_int
}

/// Runs `f` in the app's context, reporting an uncaught exception. Safe to call from a host
/// function or an engine event (it opens a callback scope on the isolate).
fn with_js<R>(r: &Rt, f: impl for<'s, 'i> FnOnce(&mut v8::PinScope<'s, 'i>) -> R) -> Option<R> {
	let iso = unsafe { &mut *r.iso };
	v8::callback_scope!(unsafe cs, iso);
	v8::scope!(let hs, cs);
	let ctx = v8::Local::new(hs, &r.ctx);
	let cs = &mut v8::ContextScope::new(hs, ctx);
	v8::tc_scope!(let tc, cs);
	let out = f(tc);
	if tc.has_caught() {
		let msg = exception_text(tc);
		eprintln!("[{}] uncaught: {msg}", r.shared.name);
		return None;
	}
	Some(out)
}

fn exception_text(tc: &mut v8::PinnedRef<'_, v8::TryCatch<v8::HandleScope>>) -> String {
	let Some(exc) = tc.exception() else { return "unknown exception".into() };
	let mut s = exc.to_rust_string_lossy(tc);
	if let Some(stack) = tc.stack_trace() {
		let st = stack.to_rust_string_lossy(tc);
		if !st.is_empty() {
			s = st;
		}
	}
	s
}

fn microtasks(r: &Rt) {
	let iso = unsafe { &mut *r.iso };
	iso.perform_microtask_checkpoint();
}

fn call_global(r: &Rt, which: &RefCell<Option<v8::Global<v8::Function>>>, args: impl for<'s, 'i> FnOnce(&mut v8::PinScope<'s, 'i>) -> Vec<v8::Local<'s, v8::Value>>) -> Option<f64> {
	let f = which.borrow().clone()?;
	let out = with_js(r, |s| {
		let f = v8::Local::new(s, &f);
		let argv = args(s);
		let recv = v8::undefined(s).into();
		f.call(s, recv, &argv).and_then(|v| v.number_value(s))
	});
	microtasks(r);
	out.flatten()
}

enum PendingCodeCache {
	Script(PathBuf, usize, v8::Global<v8::UnboundScript>),
	Module(PathBuf, usize, v8::Global<v8::UnboundModuleScript>),
}

fn flush_code_caches(r: &Rt, pending: &mut Vec<PendingCodeCache>) -> Option<std::thread::JoinHandle<()>> {
	if pending.is_empty() {
		return None;
	}
	let items = std::mem::take(pending);
	let mut to_write: Vec<(PathBuf, usize, Vec<u8>)> = Vec::new();
	with_js(r, |s| {
		for item in items {
			match item {
				PendingCodeCache::Script(path, len, g) => {
					let ub = v8::Local::new(s, &g);
					if let Some(cd) = ub.create_code_cache() {
						to_write.push((path, len, cd.to_vec()));
					}
				}
				PendingCodeCache::Module(path, len, g) => {
					let ub = v8::Local::new(s, &g);
					if let Some(cd) = ub.create_code_cache() {
						to_write.push((path, len, cd.to_vec()));
					}
				}
			}
		}
	});
	if to_write.is_empty() {
		return None;
	}
	Some(std::thread::spawn(move || {
		for (path, len, data) in to_write {
			crate::legacy::write_code_cache(&path, len, &data);
		}
	}))
}

fn run_source(r: &Rt, name: &str, code: &str, module: bool) -> Result<(), String> {
	run_source_cached(r, name, code, module, None, None).map(|_| ())
}

fn run_source_cached(r: &Rt, name: &str, code: &str, module: bool, cache_path: Option<&Path>, preloaded_cache: Option<Vec<u8>>) -> Result<Option<PendingCodeCache>, String> {
	let mut err: Option<String> = None;
	let mut pending: Option<PendingCodeCache> = None;
	let cache_buf = match (cache_path, preloaded_cache) {
		(Some(_), Some(buf)) => Some(buf),
		(Some(p), None) => crate::legacy::read_code_cache(p, code.len()),
		(None, _) => None,
	};
	with_js(r, |s| {
		let src = v8::String::new(s, code).unwrap();
		let nm = v8::String::new(s, name).unwrap();
		if module {
			let origin = v8::ScriptOrigin::new(s, nm.into(), 0, 0, false, 0, None, false, false, true, None);
			let (m, cache_hit) = if let Some(ref buf) = cache_buf {
				let cached = v8::script_compiler::CachedData::new(&buf[crate::legacy::V8_CACHE_PAYLOAD_OFFSET..]);
				let mut source = v8::script_compiler::Source::new_with_cached_data(src, Some(&origin), cached);
				let Some(m) = v8::script_compiler::compile_module2(
					s,
					&mut source,
					v8::script_compiler::CompileOptions::ConsumeCodeCache,
					v8::script_compiler::NoCacheReason::NoReason,
				) else {
					err = Some(format!("{name}: syntax error"));
					return;
				};
				let hit = !source.get_cached_data().map(|d| d.rejected()).unwrap_or(true);
				(m, hit)
			} else {
				let mut source = v8::script_compiler::Source::new(src, Some(&origin));
				let Some(m) = v8::script_compiler::compile_module(s, &mut source) else {
					err = Some(format!("{name}: syntax error"));
					return;
				};
				(m, false)
			};
			MODULES.with(|mm| mm.borrow_mut().insert(m.get_identity_hash().get(), PathBuf::from(name)));
			if m.instantiate_module(s, resolve_module) != Some(true) {
				err = Some(format!("{name}: cannot instantiate"));
				return;
			}
			let _ = m.evaluate(s);
			if m.get_status() == v8::ModuleStatus::Errored {
				let e = m.get_exception().to_rust_string_lossy(s);
				err = Some(format!("{name}: {e}"));
			} else if let Some(path) = cache_path.filter(|_| !cache_hit) {
				let ub = m.get_unbound_module_script(s);
				pending = Some(PendingCodeCache::Module(path.to_path_buf(), code.len(), v8::Global::new(s, ub)));
			}
		} else {
			let origin = v8::ScriptOrigin::new(s, nm.into(), 0, 0, false, 0, None, false, false, false, None);
			let (sc, cache_hit) = if let Some(ref buf) = cache_buf {
				let cached = v8::script_compiler::CachedData::new(&buf[crate::legacy::V8_CACHE_PAYLOAD_OFFSET..]);
				let mut source = v8::script_compiler::Source::new_with_cached_data(src, Some(&origin), cached);
				let sc = v8::script_compiler::compile(
					s,
					&mut source,
					v8::script_compiler::CompileOptions::ConsumeCodeCache,
					v8::script_compiler::NoCacheReason::NoReason,
				);
				let hit = !source.get_cached_data().map(|d| d.rejected()).unwrap_or(true);
				(sc, hit)
			} else {
				let mut source = v8::script_compiler::Source::new(src, Some(&origin));
				let sc = v8::script_compiler::compile(
					s,
					&mut source,
					v8::script_compiler::CompileOptions::NoCompileOptions,
					v8::script_compiler::NoCacheReason::NoReason,
				);
				(sc, false)
			};
			if let Some(sc) = sc {
				sc.run(s);
				if let Some(path) = cache_path.filter(|_| !cache_hit) {
					let ub = sc.get_unbound_script(s);
					pending = Some(PendingCodeCache::Script(path.to_path_buf(), code.len(), v8::Global::new(s, ub)));
				}
			}
		}
	})
	.ok_or_else(|| format!("{name}: uncaught exception"))?;
	microtasks(r);
	match err {
		Some(e) => Err(e),
		None => Ok(pending),
	}
}

fn resolve_module<'s>(context: v8::Local<'s, v8::Context>, specifier: v8::Local<'s, v8::String>, _attrs: v8::Local<'s, v8::FixedArray>, referrer: v8::Local<'s, v8::Module>) -> Option<v8::Local<'s, v8::Module>> {
	v8::callback_scope!(unsafe scope, context);
	let spec = specifier.to_rust_string_lossy(scope);
	let base = MODULES.with(|m| m.borrow().get(&referrer.get_identity_hash().get()).cloned())?;
	let path = base.parent()?.join(&spec);
	let code = std::fs::read_to_string(&path).ok()?;
	let src = v8::String::new(scope, &code)?;
	let nm = v8::String::new(scope, &path.display().to_string())?;
	let origin = v8::ScriptOrigin::new(scope, nm.into(), 0, 0, false, 0, None, false, false, true, None);
	let mut source = v8::script_compiler::Source::new(src, Some(&origin));
	let m = v8::script_compiler::compile_module(scope, &mut source)?;
	MODULES.with(|mm| mm.borrow_mut().insert(m.get_identity_hash().get(), path));
	Some(m)
}

// ---- GLFW key codes for DOM `code` values (vibe-html's key input is GLFW-numbered)

fn glfw_key(code: &str, key: &str) -> i32 {
	if let Some(l) = code.strip_prefix("Key") {
		if l.len() == 1 {
			return l.as_bytes()[0] as i32;
		}
	}
	if let Some(d) = code.strip_prefix("Digit") {
		if d.len() == 1 {
			return d.as_bytes()[0] as i32;
		}
	}
	if let Some(f) = code.strip_prefix('F') {
		if let Ok(n) = f.parse::<i32>() {
			if (1..=25).contains(&n) {
				return 289 + n;
			}
		}
	}
	match code {
		"Space" => 32,
		"Quote" => 39,
		"Comma" => 44,
		"Minus" => 45,
		"Period" => 46,
		"Slash" => 47,
		"Semicolon" => 59,
		"Equal" => 61,
		"BracketLeft" => 91,
		"Backslash" => 92,
		"BracketRight" => 93,
		"Backquote" => 96,
		"Escape" => 256,
		"Enter" => 257,
		"Tab" => 258,
		"Backspace" => 259,
		"Insert" => 260,
		"Delete" => 261,
		"ArrowRight" => 262,
		"ArrowLeft" => 263,
		"ArrowDown" => 264,
		"ArrowUp" => 265,
		"PageUp" => 266,
		"PageDown" => 267,
		"Home" => 268,
		"End" => 269,
		"CapsLock" => 280,
		"NumpadEnter" => 335,
		"ShiftLeft" => 340,
		"ControlLeft" => 341,
		"AltLeft" => 342,
		"MetaLeft" => 343,
		"ShiftRight" => 344,
		"ControlRight" => 345,
		"AltRight" => 346,
		"MetaRight" => 347,
		_ => {
			let mut ch = key.chars();
			match (ch.next(), ch.next()) {
				(Some(c), None) => c.to_ascii_uppercase() as i32,
				_ => 0,
			}
		}
	}
}

// ---- the app thread

fn storage_dir() -> PathBuf {
	let base = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share"));
	base.join("vibebox/native")
}

fn get_fn(r: &Rt, name: &str) -> Option<v8::Global<v8::Function>> {
	with_js(r, |s| {
		let ctx = s.get_current_context();
		let g = ctx.global(s);
		let k = v8::String::new(s, name).unwrap();
		let v = g.get(s, k.into())?;
		let f = v8::Local::<v8::Function>::try_from(v).ok()?;
		Some(v8::Global::new(s, f))
	})
	.flatten()
}

/// Puts changed canvas bitmaps and bound surfaces into the document. Holds the engine lock.
fn sync_canvases(r: &Rt) {
	let surfaces = r.shared.surfaces.lock().unwrap();
	let mut m = r.canvases.borrow_mut();
	for (key, cv) in m.iter_mut() {
		let e = unsafe { ffi::vhn_elem(*key as Node) };
		if e == 0 {
			continue;
		}
		if let Some(name) = &cv.surface {
			if let Some(sf) = surfaces.get(name) {
				let b = sf.lock();
				if b.seq != cv.surface_seq && b.w > 0 && b.h > 0 {
					unsafe { ffi::html_dom_canvas_put(e, b.rgba.as_ptr(), b.w as c_int, b.h as c_int) };
					cv.surface_seq = b.seq;
				}
			}
			continue;
		}
		if cv.dirty && cv.w > 0 && cv.h > 0 {
			let px = cv.straight();
			unsafe { ffi::html_dom_canvas_put(e, px.as_ptr(), cv.w as c_int, cv.h as c_int) };
			cv.dirty = false;
		}
	}
}

/// Renders every view when the document changed. Returns true when a frame was published.
fn render(r: &Rt, force: bool) -> bool {
	let t0 = Instant::now();
	let views: Vec<(String, f32, f32, f32, f32)> = r.shared.views.lock().unwrap().iter().map(|v| (v.id.clone(), v.x, v.y, v.w, v.h)).collect();
	if views.is_empty() {
		return false;
	}
	let mut out: Vec<(String, Frame)> = Vec::new();
	let mut timings = ffi::Timings::default();
	let drew = with_doc(r.doc, || {
		sync_canvases(r);
		unsafe { ffi::vibe_html_doc_update() };
		let need = unsafe { ffi::vibe_html_doc_wants_frame() } != 0;
		if !need && !force && !r.view_dirty.get() {
			return false;
		}
		r.view_dirty.set(false);
		let dpr = r.dpr;
		let mut sum = ffi::Timings::default();
		for (id, x, y, w, h) in &views {
			let (pw, ph) = (((w * dpr).round() as u32).max(1), ((h * dpr).round() as u32).max(1));
			let need = (pw as usize).saturating_mul(ph as usize).saturating_mul(4);
			// Take the recycled per-view buffer (populated when the previous frame Arc is evicted)
			// instead of trying Arc::try_unwrap while shared.views and local views still hold refs.
			let mut px = match r.frame_bufs.borrow_mut().remove(id) {
				Some(mut v) => {
					v.clear();
					v.resize(need, 0);
					v
				}
				None => vec![0u8; need],
			};
			unsafe { ffi::vibe_html_doc_render(px.as_mut_ptr(), pw as c_int, ph as c_int, (pw * 4) as c_int, x * dpr, y * dpr) };
			let mut t = ffi::Timings::default();
			unsafe { ffi::vibe_html_timings(&mut t) };
			sum.restyle_ms += t.restyle_ms;
			sum.layout_ms += t.layout_ms;
			sum.paint_ms += t.paint_ms;
			sum.raster_ms += t.raster_ms;
			sum.dl_items = t.dl_items;
			out.push((id.clone(), Frame { w: pw, h: ph, rgba: px, seq: 0, render_ms: 0.0, timings: t }));
		}
		timings = sum;
		let cur = unsafe { CStr::from_ptr(ffi::vibe_html_doc_cursor()) }.to_string_lossy().into_owned();
		if *r.cursor.borrow() != cur {
			*r.cursor.borrow_mut() = cur.clone();
			r.shared.emit(AppEvent::Cursor(cur));
		}
		true
	});
	if !drew {
		return false;
	}
	let ms = t0.elapsed().as_secs_f64() * 1e3;
	let seq = super::next_seq(&r.shared);
	let ids: Vec<String> = {
		let mut views = r.shared.views.lock().unwrap();
		let mut spare = r.frame_bufs.borrow_mut();
		let mut ids = Vec::new();
		for (id, mut f) in out {
			f.seq = seq;
			f.render_ms = ms;
			if let Some(v) = views.iter_mut().find(|v| v.id == id) {
				if let Some(old_arc) = v.frame.replace(Arc::new(f)) {
					if let Ok(old_frame) = Arc::try_unwrap(old_arc) {
						spare.insert(id.clone(), old_frame.rgba);
					}
				}
				ids.push(id);
			}
		}
		if spare.len() > views.len() {
			spare.retain(|k, _| views.iter().any(|v| &v.id == k));
		}
		ids
	};
	{
		let mut st = r.shared.stats.lock().unwrap();
		st.frames += 1;
		st.last_render_ms = ms;
		st.avg_render_ms = if st.frames == 1 { ms } else { st.avg_render_ms * 0.9 + ms * 0.1 };
		st.max_render_ms = st.max_render_ms.max(ms);
		st.timings = timings;
	}
	for id in ids {
		r.shared.emit(AppEvent::Frame { view: id });
	}
	true
}

enum InputAction {
	Continue,
	Quit,
	Reload { bundle_path: PathBuf, css: Option<String> },
}

fn call_hmr_reload(r: &Rt, bundle_path: &Path) -> bool {
	let Some(f) = get_fn(r, "__vibeNativeHmrReload") else {
		return false;
	};
	let path_str = bundle_path.display().to_string();
	let handled = with_js(r, |s| {
		let f = v8::Local::new(s, &f);
		let arg = v8::String::new(s, &path_str).unwrap();
		let recv = v8::undefined(s).into();
		f.call(s, recv, &[arg.into()]).map(|v| v.boolean_value(s)).unwrap_or(false)
	})
	.unwrap_or(false);
	microtasks(r);
	handled
}

fn call_wasm_hot_reload(r: &Rt, filename: &str) {
	let Some(f) = get_fn(r, "__vibeNativeWasmHotReload") else {
		return;
	};
	with_js(r, |s| {
		let f = v8::Local::new(s, &f);
		let arg = v8::String::new(s, filename).unwrap();
		let recv = v8::undefined(s).into();
		let _ = f.call(s, recv, &[arg.into()]);
	});
	microtasks(r);
}

fn call_css_hot_reload(r: &Rt, paths: &[String]) {
	let Some(f) = get_fn(r, "__vibeNativeCssHotReload") else {
		return;
	};
	with_js(r, |s| {
		let f = v8::Local::new(s, &f);
		let els: Vec<v8::Local<v8::Value>> = paths.iter().filter_map(|p| v8::String::new(s, p).map(Into::into)).collect();
		let arr = v8::Array::new_with_elements(s, &els);
		let recv = v8::undefined(s).into();
		let _ = f.call(s, recv, &[arr.into()]);
	});
	microtasks(r);
}

fn replace_inline_style(html: &str, css: &str) -> String {
	let escaped = if css.contains("</style") { css.replace("</style", "<\\/style") } else { css.to_string() };
	if let (Some(start), Some(end)) = (html.find("<style>"), html.find("</style>")) {
		if end >= start + 7 {
			let mut out = String::with_capacity(html.len() + escaped.len());
			out.push_str(&html[..start + 7]);
			out.push_str(&escaped);
			out.push_str(&html[end..]);
			return out;
		}
	}
	if let Some(head_end) = html.find("</head>") {
		let mut out = String::with_capacity(html.len() + escaped.len() + 16);
		out.push_str(&html[..head_end]);
		out.push_str("<style>");
		out.push_str(&escaped);
		out.push_str("</style>");
		out.push_str(&html[head_end..]);
		return out;
	}
	html.to_string()
}

fn deliver_input(r: &Rt, i: Input, pending_input: &mut Option<Instant>) -> InputAction {
	let dpr = r.dpr as f64;
	match i {
		Input::Quit => return InputAction::Quit,
		// a surface write or a finished image download: draw on the next frame
		Input::Wake => r.view_dirty.set(true),
		Input::MouseMove { x, y } => {
			pending_input.get_or_insert_with(Instant::now);
			with_doc(r.doc, || unsafe { ffi::vibe_html_doc_mouse_move(x as f64 * dpr, y as f64 * dpr) });
		}
		Input::MouseDelta { dx, dy } => {
			pending_input.get_or_insert_with(Instant::now);
			call_global(r, &r.js_state, |s| vec![v8::String::new(s, "mousedelta").unwrap().into(), v8::Number::new(s, dx as f64).into(), v8::Number::new(s, dy as f64).into()]);
		}
		Input::MouseButton { button, down, mods } => {
			pending_input.get_or_insert_with(Instant::now);
			with_doc(r.doc, || unsafe { ffi::vibe_html_doc_mouse_button(button as c_int, down as c_int, mods.bits()) });
		}
		Input::MouseLeave => {
			with_doc(r.doc, || unsafe { ffi::vibe_html_doc_mouse_leave() });
		}
		Input::Wheel { dx, dy } => {
			pending_input.get_or_insert_with(Instant::now);
			with_doc(r.doc, || unsafe { ffi::vibe_html_doc_scroll(-(dx as f64) / 53.0, -(dy as f64) / 53.0) });
		}
		Input::Key { down, key, code, mods, repeat } => {
			pending_input.get_or_insert_with(Instant::now);
			*r.key.borrow_mut() = KeyCtx { key: key.clone(), code: code.clone(), repeat };
			r.keydown_prevented.set(false);
			let k = glfw_key(&code, &key);
			let action = if !down { 0 } else if repeat { 2 } else { 1 };
			with_doc(r.doc, || unsafe { ffi::vibe_html_doc_key(k, 0, action, mods.bits()) });
			// the character a keydown types, unless a listener cancelled the keydown
			let mut chars = key.chars();
			if down && !r.keydown_prevented.get() && !mods.ctrl && !mods.alt && !mods.meta {
				if let (Some(ch), None) = (chars.next(), chars.next()) {
					with_doc(r.doc, || unsafe { ffi::vibe_html_doc_char(ch as u32) });
				}
			}
			*r.key.borrow_mut() = KeyCtx::default();
		}
		Input::Text(t) => {
			pending_input.get_or_insert_with(Instant::now);
			for ch in t.chars() {
				with_doc(r.doc, || unsafe { ffi::vibe_html_doc_char(ch as u32) });
			}
		}
		Input::Resize { width, height } => {
			if !r.screen_explicit.get() {
				r.screen.set((width, height));
			}
			r.viewport.set((width, height));
			with_doc(r.doc, || unsafe { ffi::vibe_html_doc_resize((width as f32 * r.dpr).round() as c_int, (height as f32 * r.dpr).round() as c_int) });
			if let Some(v) = r.shared.views.lock().unwrap().iter_mut().find(|v| v.id == "main") {
				v.w = width as f32;
				v.h = height as f32;
			}
			r.view_dirty.set(true);
			call_global(r, &r.js_state, |s| vec![v8::String::new(s, "resize").unwrap().into(), v8::Number::new(s, width as f64).into(), v8::Number::new(s, height as f64).into()]);
		}
		Input::ScreenSize { width, height } => {
			r.screen_explicit.set(true);
			r.screen.set((width, height));
			call_global(r, &r.js_state, |s| vec![v8::String::new(s, "screen").unwrap().into(), v8::Number::new(s, width as f64).into(), v8::Number::new(s, height as f64).into()]);
		}
		Input::PointerLockChanged(on) => {
			call_global(r, &r.js_state, |s| vec![v8::String::new(s, "pointerlock").unwrap().into(), v8::Boolean::new(s, on).into()]);
		}
		Input::FullscreenChanged(on) => {
			call_global(r, &r.js_state, |s| vec![v8::String::new(s, "fullscreen").unwrap().into(), v8::Boolean::new(s, on).into()]);
		}
		Input::Message { name, json } => {
			call_global(r, &r.js_message, |s| vec![v8::String::new(s, &name).unwrap().into(), v8::String::new(s, &json).unwrap().into()]);
		}
		Input::Eval(code) => {
			if let Err(e) = run_source(r, "eval", &code, false) {
				eprintln!("[{}] {e}", r.shared.name);
			}
		}
		Input::HmrCss { css, paths } => {
			let c_css = c(&css);
			let ok = with_doc(r.doc, || unsafe { ffi::html_ui_backend_set_custom_css(c_css.as_ptr()) });
			r.view_dirty.set(true);
			if ok == 0 {
				eprintln!("[hmr] vibe-html CSS inject failed for {}", paths.join(", "));
			}
			call_css_hot_reload(r, &paths);
		}
		Input::HmrWasm { files } => {
			for filename in &files {
				call_wasm_hot_reload(r, filename);
			}
			r.view_dirty.set(true);
		}
		Input::HmrReload { bundle_path, css } => {
			if let Some(ref css_text) = css {
				let c_css = c(css_text);
				let _ = with_doc(r.doc, || unsafe { ffi::html_ui_backend_set_custom_css(c_css.as_ptr()) });
			}
			if call_hmr_reload(r, &bundle_path) {
				r.view_dirty.set(true);
			} else {
				return InputAction::Reload { bundle_path, css };
			}
		}
		Input::FetchDone(f) => {
			call_global(r, &r.js_fetch, |s| {
				let body: v8::Local<v8::Value> = match f.body {
					Some(b) => new_u8(s, b).into(),
					None => v8::null(s).into(),
				};
				vec![
					v8::Number::new(s, f.id as f64).into(),
					v8::Number::new(s, f.status as f64).into(),
					v8::String::new(s, &f.headers).unwrap().into(),
					body,
					match &f.error {
						Some(e) => v8::String::new(s, e).unwrap().into(),
						None => v8::null(s).into(),
					},
				]
			});
		}
	}
	InputAction::Continue
}

struct SendDoc(*mut ffi::VibeHtmlDoc);
unsafe impl Send for SendDoc {}

enum LoopExit {
	Quit,
	Reload { bundle_path: PathBuf, css: Option<String> },
}

pub(super) fn run(mut spec: AppSpec, shared: Arc<Shared>, rx: Receiver<Input>) -> Result<(), String> {
	let hmr_stop = Arc::new(AtomicBool::new(false));
	let hot_mode = spec.hmr.is_some();
	let hmr_thread = spec.hmr.take().map(|cfg| super::hmr::spawn_watcher(cfg, shared.tx.clone(), hmr_stop.clone()));
	let mut reload_count = 0u32;
	let final_result = loop {
		let t_boot = Instant::now();
		let root = std::fs::canonicalize(&spec.root).unwrap_or(spec.root.clone());
		let dir = c(&root.to_string_lossy());
		let html = c(&spec.html);
		let (doc_w, doc_h, doc_dpr) = (spec.width as c_int, spec.height as c_int, spec.dpr);
		let doc_name = spec.name.clone();
		// Parse HTML/CSS in vibe-html and pre-read JS bundles + V8 code caches in parallel with
		// V8 isolate/context initialization so cold startup overlaps all three.
		let doc_thread = std::thread::spawn(move || -> Result<SendDoc, String> {
			let d = with_doc(std::ptr::null_mut(), || {
				unsafe { ffi::vibe_html_set_event_hook(Some(event_hook), std::ptr::null_mut()) };
				unsafe { ffi::vibe_html_set_remote_fetcher(Some(remote_fetch)) };
				unsafe { ffi::vibe_html_doc_open_html(dir.as_ptr(), html.as_ptr(), doc_w, doc_h, doc_dpr) }
			});
			if d.is_null() {
				return Err(format!("vibe-html cannot open the document of {doc_name}"));
			}
			Ok(SendDoc(d))
		});
		let script_paths = spec.scripts.clone();
		let scripts_thread = std::thread::spawn(move || -> Result<Vec<(PathBuf, String, Option<Vec<u8>>)>, String> {
			let mut out = Vec::with_capacity(script_paths.len());
			for p in script_paths {
				let code = std::fs::read_to_string(&p).map_err(|e| format!("{}: {e}", p.display()))?;
				let cache = crate::legacy::read_code_cache(&p, code.len());
				out.push((p, code, cache));
			}
			Ok(out)
		});
		init_v8();
		let mut isolate = v8::Isolate::new(v8::CreateParams::default());
		isolate.set_microtasks_policy(v8::MicrotasksPolicy::Explicit);
		let context = {
			v8::scope!(let hs, &mut isolate);
			let context = v8::Context::new(hs, Default::default());
			let cs = &mut v8::ContextScope::new(hs, context);
			let global = context.global(cs);
			let host = v8::Object::new(cs);
			install(cs, host);
			let k = v8::String::new(cs, "__vn").unwrap();
			global.set(cs, k.into(), host.into());
			v8::Global::new(cs, context)
		};
		let doc = match doc_thread.join().map_err(|_| "vibe-html doc open thread panicked".to_string()).and_then(|r| r) {
			Ok(d) => d.0,
			Err(e) => break Err(e),
		};
		let setup_ms = t_boot.elapsed().as_secs_f64() * 1e3;
		let iso_ptr: *mut v8::Isolate = &mut *isolate;
		let safe_name: String = spec.name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
		let r = Rc::new(Rt {
			doc,
			iso: iso_ptr,
			ctx: context,
			js_event: RefCell::new(None),
			js_tick: RefCell::new(None),
			js_raf: RefCell::new(None),
			js_fetch: RefCell::new(None),
			js_message: RefCell::new(None),
			js_state: RefCell::new(None),
			shared: shared.clone(),
			root: root.clone(),
			fonts: {
				let repo_pub = crate::repo_root().join("public");
				if repo_pub.is_dir() { repo_pub } else { root.clone() }
			},
			dpr: spec.dpr,
			canvases: RefCell::new(HashMap::new()),
			images: RefCell::new(HashMap::new()),
			next_image: Cell::new(0),
			key: RefCell::new(KeyCtx::default()),
			keydown_prevented: Cell::new(false),
			fetch_id: Cell::new(0),
			raf_wanted: Cell::new(false),
			storage_path: spec.storage_dir.clone().unwrap_or_else(|| storage_dir().join(&safe_name)).join("localStorage.json"),
			cursor: RefCell::new(String::new()),
			view_dirty: Cell::new(true),
			viewport: Cell::new((spec.width, spec.height)),
			screen: Cell::new((spec.width, spec.height)),
			screen_explicit: Cell::new(false),
			frame_bufs: RefCell::new(HashMap::new()),
		});
		RT.with(|s| *s.borrow_mut() = Some(r.clone()));
		let loop_res = (|| -> Result<LoopExit, String> {
			let t0 = Instant::now();
			// VIBENATIVE_PRELUDE=path or --hot mode loads prelude.js from disk (edit without a rebuild)
			let prelude = std::env::var_os("VIBENATIVE_PRELUDE")
				.and_then(|p| std::fs::read_to_string(p).ok())
				.or_else(|| hot_mode.then(|| std::fs::read_to_string(crate::repo_root().join("rust/crates/vibe-box/native/prelude.js")).ok()).flatten());
			run_source(&r, "vibenative:prelude.js", prelude.as_deref().unwrap_or(PRELUDE), false)?;
			*r.js_event.borrow_mut() = get_fn(&r, "__vnEvent");
			*r.js_tick.borrow_mut() = get_fn(&r, "__vnTick");
			*r.js_raf.borrow_mut() = get_fn(&r, "__vnRaf");
			*r.js_fetch.borrow_mut() = get_fn(&r, "__vnFetchDone");
			*r.js_message.borrow_mut() = get_fn(&r, "__vnMessage");
			*r.js_state.borrow_mut() = get_fn(&r, "__vnState");
			let prelude_ms = t0.elapsed().as_secs_f64() * 1e3;
			let loaded_scripts = scripts_thread.join().map_err(|_| "script preload thread panicked".to_string())??;
			let mut pending_caches = Vec::new();
			for (p, code, cache) in loaded_scripts {
				let module = p.extension().map(|e| e == "mjs").unwrap_or(false);
				// an uncaught exception at load is reported and the app keeps running, as in a browser
				match run_source_cached(&r, &p.display().to_string(), &code, module, Some(&p), cache) {
					Ok(Some(pc)) => pending_caches.push(pc),
					Ok(None) => {}
					Err(e) => eprintln!("[{}] {e}", spec.name),
				}
			}
			let scripts_ms = t0.elapsed().as_secs_f64() * 1e3 - prelude_ms;
			let t_loaded = Instant::now();
			call_global(&r, &r.js_state, |s| vec![v8::String::new(s, "loaded").unwrap().into()]);
			let loaded_ms = t_loaded.elapsed().as_secs_f64() * 1e3;
			if reload_count > 0 {
				eprintln!("[hmr] runtime reloaded (#{reload_count}) in {:.1} ms", t_boot.elapsed().as_secs_f64() * 1e3);
			} else if std::env::var_os("VIBENATIVE_VERBOSE").is_some() {
				eprintln!("[{}] setup {setup_ms:.1} ms, prelude {prelude_ms:.1} ms, scripts {scripts_ms:.1} ms, loaded {loaded_ms:.1} ms", spec.name);
			}
			let (cache_writer, exit) = event_loop(&r, &rx, spec.refresh_hz.max(1.0), &mut pending_caches);
			pending_caches.clear();
			if let Some(h) = cache_writer {
				let _ = h.join();
			}
			Ok(exit)
		})();
		let (cur_w, cur_h) = r.viewport.get();
		// globals and the document go before the isolate
		RT.with(|s| s.borrow_mut().take());
		let canvases = std::mem::take(&mut *r.canvases.borrow_mut());
		drop(canvases);
		drop(r);
		with_doc(doc, || unsafe { ffi::vibe_html_doc_close(doc) });
		drop(isolate);
		match loop_res {
			Ok(LoopExit::Quit) => break Ok(()),
			Ok(LoopExit::Reload { bundle_path, css }) => {
				reload_count += 1;
				spec.width = cur_w;
				spec.height = cur_h;
				spec.scripts = vec![bundle_path];
				if let Some(css_text) = css {
					spec.html = replace_inline_style(&spec.html, &css_text);
				}
				continue;
			}
			Err(e) => break Err(e),
		}
	};
	hmr_stop.store(true, Ordering::Relaxed);
	if let Some(h) = hmr_thread {
		let _ = h.join();
	}
	final_result
}

fn frame_period_for_hz(hz: f64) -> Duration {
	let env_hz = std::env::var("VIBEBOX_FPS")
		.ok()
		.and_then(|v| v.parse::<f64>().ok())
		.filter(|v| v.is_finite())
		.map(|v| v.clamp(30.0, 240.0));
	if let Some(fps) = env_hz {
		return Duration::from_secs_f64(1.0 / fps);
	}
	if hz > 60.0 {
		Duration::from_secs_f64(1.0 / hz.clamp(30.0, 240.0))
	} else {
		Duration::from_micros(8333)
	}
}

fn event_loop(r: &Rt, rx: &Receiver<Input>, hz: f64, pending_caches: &mut Vec<PendingCodeCache>) -> (Option<std::thread::JoinHandle<()>>, LoopExit) {
	let period = frame_period_for_hz(hz);
	let mut next_frame = Instant::now();
	let mut pending_input: Option<Instant> = None;
	let mut lat_n = 0u64;
	let mut cache_writer: Option<std::thread::JoinHandle<()>> = None;
	let verbose = std::env::var_os("VIBENATIVE_VERBOSE").is_some();
	let mut first_turn = true;
	loop {
		// input first: everything queued since the last turn; coalesce consecutive MouseMove
		// events before any non-MouseMove event so high-polling-rate mice send only the newest
		// pointer position per batch.
		let mut pending_move: Option<(f32, f32)> = None;
		loop {
			match rx.try_recv() {
				Ok(Input::MouseMove { x, y }) => {
					pending_move = Some((x, y));
				}
				Ok(i) => {
					if let Some((mx, my)) = pending_move.take() {
						deliver_input(r, Input::MouseMove { x: mx, y: my }, &mut pending_input);
						microtasks(r);
					}
					match deliver_input(r, i, &mut pending_input) {
						InputAction::Continue => {}
						InputAction::Quit => return (cache_writer, LoopExit::Quit),
						InputAction::Reload { bundle_path, css } => return (cache_writer, LoopExit::Reload { bundle_path, css }),
					}
					microtasks(r);
				}
				Err(std::sync::mpsc::TryRecvError::Empty) => break,
				Err(_) => return (cache_writer, LoopExit::Quit),
			}
		}
		if let Some((mx, my)) = pending_move.take() {
			deliver_input(r, Input::MouseMove { x: mx, y: my }, &mut pending_input);
			microtasks(r);
		}
		// timers
		let t_tick = verbose.then(Instant::now);
		let next_timer = call_global(r, &r.js_tick, |s| vec![v8::Number::new(s, now_ms()).into()]).unwrap_or(-1.0);
		let tick_ms = t_tick.map(|t| t.elapsed().as_secs_f64() * 1e3).unwrap_or(0.0);
		let now = Instant::now();
		let mut frame_due = false;
		if now >= next_frame {
			let t_raf = verbose.then(Instant::now);
			let raf = r.raf_wanted.replace(false);
			if raf {
				call_global(r, &r.js_raf, |s| vec![v8::Number::new(s, now_ms()).into()]);
			}
			let raf_ms = t_raf.map(|t| t.elapsed().as_secs_f64() * 1e3).unwrap_or(0.0);
			let t_ren = verbose.then(Instant::now);
			let drew = render(r, false);
			if first_turn && verbose {
				let ren_ms = t_ren.map(|t| t.elapsed().as_secs_f64() * 1e3).unwrap_or(0.0);
				eprintln!("[{}] first_turn: tick {tick_ms:.1} ms, raf {raf_ms:.1} ms (ran={raf}), render {ren_ms:.1} ms (drew={drew})", r.shared.name);
				first_turn = false;
			}
			if drew {
				if !pending_caches.is_empty() {
					// Persist V8 code caches after the first frame is published so functions
					// compiled during loaded / first tick / first rAF are cached too without
					// delaying first paint.
					cache_writer = flush_code_caches(r, pending_caches);
				}
				if let Some(t) = pending_input.take() {
					let ms = t.elapsed().as_secs_f64() * 1e3;
					lat_n += 1;
					let mut st = r.shared.stats.lock().unwrap();
					st.last_input_to_frame_ms = ms;
					st.avg_input_to_frame_ms = if lat_n == 1 { ms } else { st.avg_input_to_frame_ms * 0.9 + ms * 0.1 };
				}
			} else {
				pending_input = None;
			}
			next_frame += period;
			if next_frame < now {
				next_frame = now + period;
			}
			frame_due = r.raf_wanted.get();
		}
		// sleep until input, the next timer, or the next frame when one is wanted
		let busy = frame_due || r.raf_wanted.get() || with_doc(r.doc, || unsafe { ffi::vibe_html_doc_wants_frame() } != 0) || r.view_dirty.get();
		let mut wait = Duration::from_secs(3600);
		if busy {
			wait = next_frame.saturating_duration_since(Instant::now());
		}
		if next_timer >= 0.0 {
			let dt = (next_timer - now_ms()).max(0.0);
			wait = wait.min(Duration::from_secs_f64(dt / 1e3));
		}
		if wait.is_zero() {
			continue;
		}
		match rx.recv_timeout(wait) {
			Ok(i) => {
				let mut pending_move: Option<(f32, f32)> = None;
				let mut cur = Some(i);
				while let Some(ev) = cur.take() {
					match ev {
						Input::MouseMove { x, y } => {
							pending_move = Some((x, y));
							cur = match rx.try_recv() {
								Ok(next) => Some(next),
								Err(std::sync::mpsc::TryRecvError::Empty) => None,
								Err(_) => return (cache_writer, LoopExit::Quit),
							};
						}
						other => {
							if let Some((mx, my)) = pending_move.take() {
								deliver_input(r, Input::MouseMove { x: mx, y: my }, &mut pending_input);
								microtasks(r);
							}
							match deliver_input(r, other, &mut pending_input) {
								InputAction::Continue => {}
								InputAction::Quit => return (cache_writer, LoopExit::Quit),
								InputAction::Reload { bundle_path, css } => return (cache_writer, LoopExit::Reload { bundle_path, css }),
							}
							microtasks(r);
						}
					}
				}
				if let Some((mx, my)) = pending_move.take() {
					deliver_input(r, Input::MouseMove { x: mx, y: my }, &mut pending_input);
					microtasks(r);
				}
			}
			Err(RecvTimeoutError::Timeout) => {}
			Err(RecvTimeoutError::Disconnected) => return (cache_writer, LoopExit::Quit),
		}
	}
}

#[cfg(test)]
mod scrollbar_tests {
	use std::sync::{Arc, Mutex};
	use std::time::{Duration, Instant};

	use crate::native::{AppEvent, AppSpec, Input, Mods, spawn};

	// vibe-html's C backend shares process-global active-doc/focus state, so serialize live-doc tests.
	static DOC_TEST_LOCK: Mutex<()> = Mutex::new(());

	#[test]
	fn vibe_html_scrollbar_drag_track_wheel_and_mouse_leave() {
		let _guard = DOC_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
		let html = r#"<!doctype html><html><head><style>
			html, body { margin: 0; padding: 0; width: 200px; height: 200px; overflow: hidden; }
			#box { width: 200px; height: 200px; overflow-y: auto; }
			#box::-webkit-scrollbar { width: 13px; background: #e4e4e4; }
			#box::-webkit-scrollbar-track { background: linear-gradient(90deg, #ddd, #f4f4f4); }
			#box::-webkit-scrollbar-thumb { background: linear-gradient(90deg, #a1a1a1, #777); min-height: 24px; }
			#inner { height: 2000px; }
		</style></head><body><div id="box"><div id="inner"></div></div></body></html>"#;

		let events: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
		let ev_sink = events.clone();
		let mut spec = AppSpec::new("scrollbar-test", std::env::temp_dir(), html.to_string());
		spec.width = 200;
		spec.height = 200;
		spec.on_event = Some(Arc::new(move |e| {
			if let AppEvent::Emit { name, json } = e {
				ev_sink.lock().unwrap().push((name, json));
			}
		}));
		let app = spawn(spec).expect("spawn native app");

		let wait_for = |key: &str| -> String {
			let deadline = Instant::now() + Duration::from_secs(5);
			loop {
				if let Some(val) = events.lock().unwrap().iter().rev().find(|(k, _)| k == key).map(|(_, v)| v.clone()) {
					return val;
				}
				assert!(Instant::now() < deadline, "timed out waiting for emit {key}");
				std::thread::sleep(Duration::from_millis(10));
			}
		};

		// Register scroll listener and report initial state.
		app.send(Input::Eval(
			"globalThis.__scrollEvents = 0; const b = document.getElementById('box'); b.addEventListener('scroll', () => { globalThis.__scrollEvents++; }); vibeNative.emit('ready', String(b.scrollTop));".into(),
		));
		assert_eq!(wait_for("ready"), "0");

		// 1. Wheel scroll down over the box: scrollTop increases and fires 'scroll'.
		app.send(Input::MouseMove { x: 50.0, y: 50.0 });
		app.send(Input::Wheel { dx: 0.0, dy: 53.0 });
		app.send(Input::Eval("vibeNative.emit('after-wheel', document.getElementById('box').scrollTop + ',' + globalThis.__scrollEvents);".into()));
		let after_wheel = wait_for("after-wheel");
		let parts: Vec<f64> = after_wheel.split(',').map(|s| s.parse().unwrap()).collect();
		assert!(parts[0] > 0.0, "wheel did not scroll down: {after_wheel}");
		assert!(parts[1] >= 1.0, "wheel did not fire scroll event: {after_wheel}");

		// Reset to top for thumb drag test.
		app.send(Input::Eval("(() => { const b = document.getElementById('box'); b.scrollTop = 0; globalThis.__scrollEvents = 0; vibeNative.emit('reset', String(b.scrollTop)); })();".into()));
		assert_eq!(wait_for("reset"), "0");

		// 2. Thumb drag: 200px track, 2000px content -> proportional thumb is 20px, min-height is 24px.
		// Click at y=22 (inside the 24px min-height thumb, outside a 20px un-clamped thumb) and drag down 88px.
		app.send(Input::MouseMove { x: 193.0, y: 22.0 });
		app.send(Input::MouseButton { button: 0, down: true, mods: Mods::default() });
		app.send(Input::MouseMove { x: 193.0, y: 110.0 });
		app.send(Input::Eval("vibeNative.emit('after-drag', document.getElementById('box').scrollTop + ',' + globalThis.__scrollEvents);".into()));
		let after_drag = wait_for("after-drag");
		let drag_parts: Vec<f64> = after_drag.split(',').map(|s| s.parse().unwrap()).collect();
		assert!(drag_parts[0] > 800.0 && drag_parts[0] < 1000.0, "thumb drag did not move 1:1 (expected ~900, got {after_drag})");
		assert!(drag_parts[1] >= 1.0, "thumb drag did not fire scroll event: {after_drag}");

		// 3. MouseLeave during active drag must NOT slam scrollTop to 0.
		app.send(Input::MouseLeave);
		app.send(Input::Eval("vibeNative.emit('after-leave', String(document.getElementById('box').scrollTop));".into()));
		let after_leave: f64 = wait_for("after-leave").parse().unwrap();
		assert!((after_leave - drag_parts[0]).abs() < 1.0, "MouseLeave corrupted active drag: before={} after={}", drag_parts[0], after_leave);

		// Release button and click track below thumb to page down.
		app.send(Input::MouseButton { button: 0, down: false, mods: Mods::default() });
		app.send(Input::MouseMove { x: 193.0, y: 190.0 });
		app.send(Input::MouseButton { button: 0, down: true, mods: Mods::default() });
		app.send(Input::MouseButton { button: 0, down: false, mods: Mods::default() });
		app.send(Input::Eval("vibeNative.emit('after-page', String(document.getElementById('box').scrollTop));".into()));
		let after_page: f64 = wait_for("after-page").parse().unwrap();
		assert!(after_page > after_leave + 100.0, "track click did not page down: before={after_leave} after={after_page}");

		app.quit();
	}

	#[test]
	fn vibe_html_input_ctrl_a_c_x_v_z_shortcuts() {
		let _guard = DOC_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
		let html = r#"<!doctype html><html><head><style>
			html, body { margin: 0; padding: 0; width: 300px; height: 100px; }
			#inp { width: 280px; height: 32px; }
		</style></head><body><input id="inp" type="text" value="hello world"></body></html>"#;

		let events: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
		let ev_sink = events.clone();
		let mut spec = AppSpec::new("shortcut-test", std::env::temp_dir(), html.to_string());
		spec.width = 300;
		spec.height = 100;
		spec.on_event = Some(Arc::new(move |e| {
			if let AppEvent::Emit { name, json } = e {
				ev_sink.lock().unwrap().push((name, json));
			}
		}));
		let app = spawn(spec).expect("spawn native app");

		let wait_for = |key: &str| -> String {
			let deadline = Instant::now() + Duration::from_secs(5);
			loop {
				if let Some(val) = events.lock().unwrap().iter().rev().find(|(k, _)| k == key).map(|(_, v)| v.clone()) {
					return val;
				}
				assert!(Instant::now() < deadline, "timed out waiting for emit {key}");
				std::thread::sleep(Duration::from_millis(10));
			}
		};

		app.send(Input::Eval("(() => { const i = document.getElementById('inp'); i.focus(); i.setSelectionRange(0, 0); vibeNative.emit('ready', i.value); })();".into()));
		assert_eq!(wait_for("ready"), "hello world");

		let ctrl = Mods { ctrl: true, ..Mods::default() };
		// Ctrl+A selects all text in the focused input
		app.send(Input::Key { down: true, key: "a".into(), code: "KeyA".into(), mods: ctrl, repeat: false });
		app.send(Input::Key { down: false, key: "a".into(), code: "KeyA".into(), mods: ctrl, repeat: false });
		app.send(Input::Eval("(() => { const i = document.getElementById('inp'); vibeNative.emit('after-a', i.selectionStart + ':' + i.selectionEnd); })();".into()));
		assert_eq!(wait_for("after-a"), "0:11");

		// Ctrl+C copies selection, Ctrl+X cuts selection, Ctrl+V pastes it back, Ctrl+Z undoes
		app.send(Input::Key { down: true, key: "c".into(), code: "KeyC".into(), mods: ctrl, repeat: false });
		app.send(Input::Key { down: false, key: "c".into(), code: "KeyC".into(), mods: ctrl, repeat: false });
		app.send(Input::Key { down: true, key: "x".into(), code: "KeyX".into(), mods: ctrl, repeat: false });
		app.send(Input::Key { down: false, key: "x".into(), code: "KeyX".into(), mods: ctrl, repeat: false });
		app.send(Input::Eval("vibeNative.emit('after-x', document.getElementById('inp').value);".into()));
		assert_eq!(wait_for("after-x"), "");

		app.send(Input::Key { down: true, key: "v".into(), code: "KeyV".into(), mods: ctrl, repeat: false });
		app.send(Input::Key { down: false, key: "v".into(), code: "KeyV".into(), mods: ctrl, repeat: false });
		app.send(Input::Eval("vibeNative.emit('after-v', document.getElementById('inp').value);".into()));
		assert_eq!(wait_for("after-v"), "hello world");

		app.send(Input::Key { down: true, key: "z".into(), code: "KeyZ".into(), mods: ctrl, repeat: false });
		app.send(Input::Key { down: false, key: "z".into(), code: "KeyZ".into(), mods: ctrl, repeat: false });
		app.send(Input::Eval("vibeNative.emit('after-z', document.getElementById('inp').value);".into()));
		assert_eq!(wait_for("after-z"), "");

		app.quit();
	}

	#[test]
	fn vibe_html_right_and_middle_mouse_button_dom_mapping() {
		let _guard = DOC_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
		let html = r#"<!doctype html><html><head><style>
			html, body { margin: 0; padding: 0; width: 200px; height: 200px; }
			#target { width: 200px; height: 200px; }
		</style></head><body><div id="target"></div></body></html>"#;

		let events: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
		let ev_sink = events.clone();
		let mut spec = AppSpec::new("mouse-btn-test", std::env::temp_dir(), html.to_string());
		spec.width = 200;
		spec.height = 200;
		spec.on_event = Some(Arc::new(move |e| {
			if let AppEvent::Emit { name, json } = e {
				ev_sink.lock().unwrap().push((name, json));
			}
		}));
		let app = spawn(spec).expect("spawn native app");

		let wait_for = |key: &str| -> String {
			let deadline = Instant::now() + Duration::from_secs(5);
			loop {
				if let Some(val) = events.lock().unwrap().iter().rev().find(|(k, _)| k == key).map(|(_, v)| v.clone()) {
					return val;
				}
				assert!(Instant::now() < deadline, "timed out waiting for emit {key}");
				std::thread::sleep(Duration::from_millis(10));
			}
		};

		app.send(Input::Eval(
			r#"(() => {
				const t = document.getElementById('target');
				const log = [];
				for (const ty of ['pointerdown', 'mousedown', 'contextmenu', 'pointerup', 'mouseup']) {
					t.addEventListener(ty, (e) => {
						log.push(ty + ':' + e.button + ':' + e.buttons);
						vibeNative.emit('log', log.join(','));
					});
				}
				vibeNative.emit('ready', '1');
			})();"#
				.into(),
		));
		assert_eq!(wait_for("ready"), "1");

		// GLFW button 1 = right click -> DOM button 2, buttons bit 2
		app.send(Input::MouseMove { x: 50.0, y: 50.0 });
		app.send(Input::MouseButton { button: 1, down: true, mods: Mods::default() });
		app.send(Input::MouseButton { button: 1, down: false, mods: Mods::default() });
		// GLFW button 2 = middle click -> DOM button 1, buttons bit 4
		app.send(Input::MouseButton { button: 2, down: true, mods: Mods::default() });
		app.send(Input::MouseButton { button: 2, down: false, mods: Mods::default() });
		app.send(Input::Eval("vibeNative.emit('done', '1');".into()));
		assert_eq!(wait_for("done"), "1");

		let got = wait_for("log");
		assert!(got.contains("pointerdown:2:2"), "expected right pointerdown button=2 buttons=2, got {got}");
		assert!(got.contains("mousedown:2:2"), "expected right mousedown button=2 buttons=2, got {got}");
		assert!(got.contains("contextmenu:2:"), "expected contextmenu button=2, got {got}");
		assert!(got.contains("mouseup:2:0"), "expected right mouseup button=2 buttons=0, got {got}");
		assert!(got.contains("mousedown:1:4"), "expected middle mousedown button=1 buttons=4, got {got}");
		assert!(got.contains("mouseup:1:0"), "expected middle mouseup button=1 buttons=0, got {got}");

		app.quit();
	}
}
