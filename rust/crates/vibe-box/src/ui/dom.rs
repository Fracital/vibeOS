//! The vibe-html engine (native/vibe-html) as vibeBox Native's UI renderer: the C entry points
//! (include/vibe_html.h and the DOM-ops API in src/core/html_dom.h) and a small element builder
//! over them. The UI logic in this module tree is Rust; vibe-html parses no script.

use std::ffi::{CString, c_char, c_float, c_int};

pub type HtmlElem = u32;

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct HtmlRect {
	pub x: f32,
	pub y: f32,
	pub w: f32,
	pub h: f32,
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct Timings {
	pub restyle_ms: f64,
	pub layout_ms: f64,
	pub paint_ms: f64,
	pub raster_ms: f64,
	pub dl_items: c_int,
}

unsafe extern "C" {
	fn vibe_html_open(path: *const c_char, w: c_int, h: c_int, dpr: c_float) -> c_int;
	fn vibe_html_doc_resize(fb_w: c_int, fb_h: c_int);
	fn vibe_html_close();
	fn vibe_html_set_clock(ms: f64);
	fn vibe_html_set_hide_scrollbars(hide: c_int);
	fn vibe_html_render(px: *mut u8, w: c_int, h: c_int, stride: c_int) -> c_int;
	fn vibe_html_timings(out: *mut Timings);
	fn html_dom_body() -> HtmlElem;
	#[allow(dead_code)]
	fn html_dom_by_id(id: *const c_char) -> HtmlElem;
	fn html_dom_query(root: HtmlElem, sel: *const c_char) -> HtmlElem;
	fn html_dom_create(tag: *const c_char, id: *const c_char) -> HtmlElem;
	fn html_dom_create_text(text: *const c_char) -> HtmlElem;
	fn html_dom_append(parent: HtmlElem, child: HtmlElem);
	fn html_dom_insert_html(r: HtmlElem, pos: c_int, html: *const c_char);
	#[allow(dead_code)]
	fn html_dom_remove(e: HtmlElem);
	fn html_dom_set_text(e: HtmlElem, text: *const c_char);
	fn html_dom_set_attr(e: HtmlElem, name: *const c_char, value: *const c_char);
	fn html_dom_set_class(e: HtmlElem, cls: *const c_char, on: c_int);
	fn html_dom_canvas_put(canvas: HtmlElem, rgba: *const u8, w: c_int, h: c_int);
	fn html_dom_get_rect(e: HtmlElem, out: *mut HtmlRect) -> c_int;
}

fn c(s: &str) -> CString {
	CString::new(s.replace('\0', "")).unwrap()
}

pub const BEFORE_END: c_int = 2;

/// Opens `path` as the document (its directory is the base for style.css and res/).
pub fn open(path: &str, w: u32, h: u32) -> Result<(), String> {
	open_with_dpr(path, w, h, 1.0)
}

/// Opens `path` as the document at the given device pixel ratio.
pub fn open_with_dpr(path: &str, w: u32, h: u32, dpr: f32) -> Result<(), String> {
	unsafe {
		vibe_html_set_hide_scrollbars(0);
		vibe_html_set_clock(0.0);
		if vibe_html_open(c(path).as_ptr(), w as c_int, h as c_int, dpr) == 0 {
			return Err(format!("vibe-html cannot open {path}"));
		}
	}
	Ok(())
}

#[allow(dead_code)]
pub fn resize(w: u32, h: u32) {
	unsafe { vibe_html_doc_resize(w as c_int, h as c_int) }
}

pub fn close() {
	unsafe { vibe_html_close() }
}

/// Lays out, paints and rasterizes into `px` as straight RGBA (the engine draws premultiplied
/// over the buffer, which starts opaque white like a browser page). Reuses `px`'s allocation.
pub fn render_into(px: &mut Vec<u8>, w: u32, h: u32) -> Timings {
	let len = (w as usize) * (h as usize) * 4;
	if px.len() != len {
		px.clear();
		px.resize(len, 255);
	} else {
		px.fill(255);
	}
	let mut t = Timings::default();
	unsafe {
		vibe_html_render(px.as_mut_ptr(), w as c_int, h as c_int, (w * 4) as c_int);
		vibe_html_timings(&mut t);
	}
	t
}

/// Lays out, paints and rasterizes into straight RGBA (the engine draws premultiplied over
/// the buffer, which starts opaque white like a browser page).
pub fn render(w: u32, h: u32) -> (Vec<u8>, Timings) {
	let mut px = Vec::new();
	let t = render_into(&mut px, w, h);
	(px, t)
}

pub fn body() -> El {
	El(unsafe { html_dom_body() })
}

#[allow(dead_code)]
pub fn by_id(id: &str) -> Option<El> {
	let e = unsafe { html_dom_by_id(c(id).as_ptr()) };
	(e != 0).then_some(El(e))
}

pub fn query(sel: &str) -> Option<El> {
	let e = unsafe { html_dom_query(0, c(sel).as_ptr()) };
	(e != 0).then_some(El(e))
}

/// An element handle with chainable setters, mirroring how the TypeScript UI builds its DOM
/// with document.createElement, className, setAttribute and append.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct El(pub HtmlElem);

pub fn el(tag: &str) -> El {
	El(unsafe { html_dom_create(c(tag).as_ptr(), std::ptr::null()) })
}

/// `<tag class="cls">`
pub fn div(cls: &str) -> El {
	el("div").cls(cls)
}

impl El {
	pub fn cls(self, cls: &str) -> El {
		if !cls.is_empty() {
			self.attr("class", cls)
		} else {
			self
		}
	}

	pub fn attr(self, k: &str, v: &str) -> El {
		unsafe { html_dom_set_attr(self.0, c(k).as_ptr(), c(v).as_ptr()) };
		self
	}

	pub fn style(self, s: &str) -> El {
		self.attr("style", s)
	}

	pub fn toggle(self, cls: &str, on: bool) -> El {
		unsafe { html_dom_set_class(self.0, c(cls).as_ptr(), on as c_int) };
		self
	}

	/// Appends a text node.
	pub fn text(self, t: &str) -> El {
		if !t.is_empty() {
			let n = unsafe { html_dom_create_text(c(t).as_ptr()) };
			unsafe { html_dom_append(self.0, n) };
		}
		self
	}

	/// Replaces the content with text (textContent).
	pub fn set_text(self, t: &str) -> El {
		unsafe { html_dom_set_text(self.0, c(t).as_ptr()) };
		self
	}

	pub fn child(self, ch: El) -> El {
		unsafe { html_dom_append(self.0, ch.0) };
		self
	}

	pub fn children(self, it: impl IntoIterator<Item = El>) -> El {
		for ch in it {
			self.child(ch);
		}
		self
	}

	/// insertAdjacentHTML('beforeend'): for inline SVG, which needs the parser's namespaces.
	pub fn html(self, h: &str) -> El {
		unsafe { html_dom_insert_html(self.0, BEFORE_END, c(h).as_ptr()) };
		self
	}

	#[allow(dead_code)]
	pub fn remove(self) {
		unsafe { html_dom_remove(self.0) }
	}

	pub fn canvas_put(self, rgba: &[u8], w: u32, h: u32) {
		unsafe { html_dom_canvas_put(self.0, rgba.as_ptr(), w as c_int, h as c_int) }
	}

	pub fn rect(self) -> Option<HtmlRect> {
		let mut r = HtmlRect::default();
		(unsafe { html_dom_get_rect(self.0, &mut r) } != 0).then_some(r)
	}
}
