//! C entry points of native/vibe-html the runtime uses: the document API (include/vibe_html.h),
//! the element-level DOM-ops API (src/core/html_dom.h) and the node-level one (src/core/vh_node.c),
//! plus stb_image, nanosvg and FreeType for the canvas.

#![allow(dead_code)]

use std::ffi::{c_char, c_float, c_int, c_uint, c_void};

pub type Node = *mut c_void;
pub type Elem = u32;

#[repr(C)]
pub struct VibeHtmlDoc {
	_p: [u8; 0],
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
pub struct Rect {
	pub x: f32,
	pub y: f32,
	pub w: f32,
	pub h: f32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
pub struct Scroll {
	pub left: f32,
	pub top: f32,
	pub width: f32,
	pub height: f32,
	pub client_w: f32,
	pub client_h: f32,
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

/// html_dom.h HtmlEvent
#[repr(C)]
pub struct HtmlEvent {
	pub kind: *const c_char,
	pub target: Elem,
	pub value: *const c_char,
	pub checked: c_int,
	pub key: c_int,
	pub button: c_int,
	pub x: f32,
	pub y: f32,
	pub mods: c_int,
}

pub type EventHook = unsafe extern "C" fn(user: *mut c_void, ev: *const c_void, target: Node, bubbles: c_int) -> c_int;

unsafe extern "C" {
	pub fn vibe_html_doc_open(path: *const c_char, w: c_int, h: c_int, dpr: c_float) -> *mut VibeHtmlDoc;
	pub fn vibe_html_doc_open_html(dir: *const c_char, html: *const c_char, w: c_int, h: c_int, dpr: c_float) -> *mut VibeHtmlDoc;
	pub fn vibe_html_doc_select(doc: *mut VibeHtmlDoc);
	pub fn vibe_html_doc_close(doc: *mut VibeHtmlDoc);
	pub fn vibe_html_doc_resize(w: c_int, h: c_int);
	pub fn vibe_html_doc_update();
	pub fn vibe_html_doc_wants_frame() -> c_int;
	pub fn vibe_html_doc_render(px: *mut u8, w: c_int, h: c_int, stride: c_int, ox: c_float, oy: c_float) -> c_int;
	pub fn vibe_html_doc_mouse_move(x: f64, y: f64);
	pub fn vibe_html_doc_mouse_leave();
	pub fn vibe_html_doc_mouse_button(button: c_int, action: c_int, mods: c_int);
	pub fn vibe_html_doc_scroll(dx: f64, dy: f64);
	pub fn vibe_html_doc_key(key: c_int, scancode: c_int, action: c_int, mods: c_int);
	pub fn vibe_html_doc_char(cp: c_uint);
	pub fn vibe_html_doc_cursor() -> *const c_char;
	pub fn vibe_html_set_event_hook(f: Option<EventHook>, user: *mut c_void);
	pub fn vibe_html_set_remote_fetcher(f: Option<unsafe extern "C" fn(url: *const std::ffi::c_char, path: *mut std::ffi::c_char, cap: usize) -> c_int>);
	pub fn vibe_html_asset_arrived();
	pub fn vibe_html_timings(out: *mut Timings);
	pub fn vibe_html_set_clock(ms: f64);
	pub fn vibe_html_set_hide_scrollbars(hide: c_int);
	pub fn html_ui_backend_set_custom_css(css: *const c_char) -> c_int;

	pub fn vhn_free(p: *mut c_void);
	pub fn vhn_document() -> Node;
	pub fn vhn_root() -> Node;
	pub fn vhn_head() -> Node;
	pub fn vhn_body() -> Node;
	pub fn vhn_type(n: Node) -> c_int;
	pub fn vhn_parent(n: Node) -> Node;
	pub fn vhn_first_child(n: Node) -> Node;
	pub fn vhn_last_child(n: Node) -> Node;
	pub fn vhn_next(n: Node) -> Node;
	pub fn vhn_prev(n: Node) -> Node;
	pub fn vhn_elem(n: Node) -> Elem;
	pub fn vhn_from_elem(e: Elem) -> Node;
	pub fn vhn_tag(n: Node, len: *mut usize, ns: *mut c_int) -> *const c_char;
	pub fn vhn_create_element(tag: *const c_char) -> Node;
	pub fn vhn_create_svg_element(tag: *const c_char) -> Node;
	pub fn vhn_create_text(s: *const c_char, len: usize) -> Node;
	pub fn vhn_create_comment(s: *const c_char, len: usize) -> Node;
	pub fn vhn_create_fragment() -> Node;
	pub fn vhn_detach(n: Node);
	pub fn vhn_insert(parent: Node, child: Node, before: Node) -> c_int;
	pub fn vhn_text_get(n: Node, len: *mut usize) -> *mut c_char;
	pub fn vhn_text_set(n: Node, s: *const c_char, len: usize);
	pub fn vhn_html_get(n: Node, outer: c_int, len: *mut usize) -> *mut c_char;
	pub fn vhn_html_set(n: Node, s: *const c_char, len: usize);
	pub fn vhn_parse(ctx: Node, s: *const c_char, len: usize) -> Node;
	pub fn vhn_clone(n: Node, deep: c_int) -> Node;
	pub fn vhn_attr_at(n: Node, i: c_int, name: *mut *const c_char, nlen: *mut usize, value: *mut *const c_char, vlen: *mut usize) -> c_int;
	pub fn vhn_query_all(root: Node, sel: *const c_char, out: *mut Node, max: c_int) -> c_int;
	pub fn vhn_matches(n: Node, sel: *const c_char) -> c_int;
	pub fn vhn_contains(n: Node, other: Node) -> c_int;
	pub fn vhn_connected(n: Node) -> c_int;

	pub fn html_dom_set_attr(e: Elem, name: *const c_char, value: *const c_char);
	pub fn html_dom_remove_attr(e: Elem, name: *const c_char);
	pub fn html_dom_get_attr(e: Elem, name: *const c_char, buf: *mut c_char, n: usize) -> c_int;
	pub fn html_dom_set_style(e: Elem, prop: *const c_char, value: *const c_char);
	pub fn html_dom_get_style(e: Elem, prop: *const c_char, buf: *mut c_char, n: usize) -> c_int;
	pub fn html_dom_set_value(e: Elem, v: *const c_char);
	pub fn html_dom_get_value(e: Elem, buf: *mut c_char, n: usize) -> c_int;
	pub fn html_dom_set_checked(e: Elem, c: c_int);
	pub fn html_dom_get_checked(e: Elem) -> c_int;
	pub fn html_dom_focus(e: Elem);
	pub fn html_dom_blur(e: Elem);
	pub fn html_dom_get_scroll(e: Elem, out: *mut Scroll) -> c_int;
	pub fn html_dom_set_scroll(e: Elem, left: f32, top: f32);
	pub fn html_dom_text_selection(e: Elem, s: *mut c_int, end: *mut c_int) -> c_int;
	pub fn html_dom_text_set_selection(e: Elem, s: c_int, end: c_int);
	pub fn html_dom_canvas_put(e: Elem, rgba: *const u8, w: c_int, h: c_int);
	pub fn html_dom_get_rect(e: Elem, out: *mut Rect) -> c_int;
	pub fn html_dom_is_shown(e: Elem) -> c_int;
	pub fn html_dom_offset_width(e: Elem) -> f32;
	pub fn html_dom_offset_height(e: Elem) -> f32;
	pub fn html_dom_client_height(e: Elem) -> f32;
	pub fn html_dom_viewport(w: *mut f32, h: *mut f32, dpr: *mut f32);
	pub fn html_dom_element_at(x: f32, y: f32) -> Elem;
	pub fn html_dom_active_element() -> Elem;
	pub fn vibe_html_computed(e: Elem, prop: *const c_char, buf: *mut c_char, n: usize) -> c_int;

	pub fn stbi_load_from_memory(buf: *const u8, len: c_int, x: *mut c_int, y: *mut c_int, comp: *mut c_int, req: c_int) -> *mut u8;
	pub fn stbi_image_free(p: *mut c_void);
}
