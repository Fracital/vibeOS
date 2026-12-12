//! Zero-import C-ABI WASM exports wrapping the 5 new 1:1 Rust Windows UI/Shell
//! hot engines in `vibe-win`:
//! - `vibe_win::uxtheme_exact`: 9-slice era `.msstyles` background rendering
//!   (`hot_uxtheme_draw_bg`).
//! - `vibe_win::gdi32_hot::blitter`: overlap-safe ROP3 `BitBlt`, Porter-Duff
//!   `AlphaBlend`, and horizontal/vertical/triangle `GradientFill`
//!   (`hot_gdi_bitblt`, `hot_gdi32_alpha_blend`, `hot_gdi_gradient_fill`).
//! - `vibe_win::shell32_hot::pidl_paths`: `StrCmpLogicalW`, `PathMatchSpecW`,
//!   and `StrFormatByteSizeW` (`hot_shell_str_cmp_logical`,
//!   `hot_shell_path_match_spec`, `hot_shell_format_byte_size`).
//! - `vibe_win::user32_hot`: DPI-scaled `GetSystemMetricsForDpi`
//!   (`hot_user32_system_metrics_dpi`).
//! - `vibe_win::comctl32_exact`: O(1) virtual `SysListView32` hit-testing
//!   (`hot_comctl_listview_hittest`).

use std::cell::RefCell;
use std::cmp::Ordering;

use vibe_win::comctl32_exact::{
	LV_VIEW_DETAILS, LV_VIEW_ICON, LV_VIEW_LIST, LV_VIEW_SMALLICON, LV_VIEW_TILE,
	LVS_NOCOLUMNHEADER, LVS_OWNERDATA, LVS_REPORT, LvColumn, Point as ComCtlPoint, SysListView32,
};
use vibe_win::gdi32_hot::blitter::{
	BlendFunction, DibSurface, GRADIENT_FILL_RECT_H, GRADIENT_FILL_RECT_V,
	GRADIENT_FILL_TRIANGLE, GradientMesh, GradientRect, GradientTriangle, PixelFormat,
	SurfaceOrientation, TriVertex, alpha_blend, alpha_blend_self, bit_blt, bit_blt_self,
	gradient_fill,
};
use vibe_win::shell32_hot::pidl_paths::{PathMatchSpecW, StrCmpLogicalW, StrFormatByteSizeW};
use vibe_win::user32_hot::WindowTree;
use vibe_win::uxtheme_exact::{
	Rect as ThemeRect, Rgba32, Surface32, ThemeClass, ThemeEra, render_nine_slice,
	synthesize_part_sprite,
};

thread_local! {
	static DEFAULT_WINDOW_TREE: RefCell<WindowTree> = RefCell::new(WindowTree::new());
}

unsafe fn slice_from_raw<'a>(ptr: *const u8, len: usize) -> Result<&'a [u8], ()> {
	if len == 0 {
		return Ok(&[]);
	}
	if ptr.is_null() {
		return Err(());
	}
	Ok(unsafe { std::slice::from_raw_parts(ptr, len) })
}

unsafe fn slice_from_raw_mut<'a>(ptr: *mut u8, len: usize) -> Result<&'a mut [u8], ()> {
	if len == 0 {
		return Ok(&mut []);
	}
	if ptr.is_null() {
		return Err(());
	}
	Ok(unsafe { std::slice::from_raw_parts_mut(ptr, len) })
}

unsafe fn str_from_raw<'a>(ptr: *const u8, len: usize) -> Result<&'a str, ()> {
	let bytes = unsafe { slice_from_raw(ptr, len)? };
	std::str::from_utf8(bytes).map_err(|_| ())
}

fn parse_theme_era(era_code: u32) -> Option<ThemeEra> {
	match era_code {
		0 => Some(ThemeEra::XpLunaBlue),
		1 => Some(ThemeEra::XpLunaOlive),
		2 => Some(ThemeEra::XpLunaSilver),
		3 => Some(ThemeEra::VistaAero),
		4 => Some(ThemeEra::Win7Aero),
		5 => Some(ThemeEra::Win81),
		6 => Some(ThemeEra::Win10Fluent),
		7 => Some(ThemeEra::Win11MicaLight),
		8 => Some(ThemeEra::Win11MicaDark),
		_ => None,
	}
}

fn unpack_rgba_u32(rgba: u32) -> [u8; 4] {
	[
		(rgba & 0xFF) as u8,
		((rgba >> 8) & 0xFF) as u8,
		((rgba >> 16) & 0xFF) as u8,
		((rgba >> 24) & 0xFF) as u8,
	]
}

// ---------------------------------------------------------------------------
// 1. uxtheme_exact export: 9-slice era .msstyles background rendering
// ---------------------------------------------------------------------------

/// Renders a 9-slice era `.msstyles` part/state into an RGBA32 pixel buffer via
/// `vibe_win::uxtheme_exact::synthesize_part_sprite` and `render_nine_slice`.
///
/// - `era_code`: `0`=XpLunaBlue, `1`=XpLunaOlive, `2`=XpLunaSilver,
///   `3`=VistaAero, `4`=Win7Aero, `5`=Win81, `6`=Win10Fluent,
///   `7`=Win11MicaLight, `8`=Win11MicaDark.
/// - `class_ptr`/`class_len`: UTF-8 Win32 visual style class list (e.g. `"BUTTON"`,
///   `"WINDOW"`, `"DarkMode_Explorer::ScrollBar;ScrollBar"`).
/// - `clip_w <= 0 || clip_h <= 0` disables clipping (`None`).
///
/// Returns `0` (`S_OK`) on success or `-1` on invalid arguments / unknown class.
///
/// # Safety
/// `class_ptr` must be valid for `class_len` UTF-8 bytes when `class_len > 0`.
/// `out_ptr` must be valid for `surface_w * surface_h * 4` writable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_uxtheme_draw_bg(
	era_code: u32,
	class_ptr: *const u8,
	class_len: usize,
	part_id: i32,
	state_id: i32,
	out_ptr: *mut u8,
	surface_w: u32,
	surface_h: u32,
	dst_x: i32,
	dst_y: i32,
	dst_w: i32,
	dst_h: i32,
	clip_x: i32,
	clip_y: i32,
	clip_w: i32,
	clip_h: i32,
) -> i32 {
	let Some(mut era) = parse_theme_era(era_code) else {
		return -1;
	};
	if surface_w == 0 || surface_h == 0 || dst_w <= 0 || dst_h <= 0 {
		return -1;
	}
	let Ok(class_list) = (unsafe { str_from_raw(class_ptr, class_len) }) else {
		return -1;
	};
	let Some((class, prefix_dark)) = ThemeClass::parse_class_list(class_list) else {
		return -1;
	};
	if prefix_dark && !era.is_dark() {
		era = ThemeEra::Win11MicaDark;
	}

	let Some(pixel_count) = (surface_w as usize).checked_mul(surface_h as usize) else {
		return -1;
	};
	let Some(byte_len) = pixel_count.checked_mul(4) else {
		return -1;
	};
	let Ok(out_bytes) = (unsafe { slice_from_raw_mut(out_ptr, byte_len) }) else {
		return -1;
	};

	let mut pixels = Vec::with_capacity(pixel_count);
	for chunk in out_bytes.chunks_exact(4) {
		pixels.push(Rgba32::rgba(chunk[0], chunk[1], chunk[2], chunk[3]));
	}
	let mut surface = Surface32 {
		width: surface_w,
		height: surface_h,
		pixels,
	};

	let sprite = synthesize_part_sprite(era, class, part_id, state_id);
	let dest_rect = ThemeRect::from_xywh(dst_x, dst_y, dst_w, dst_h);
	let clip_rect = if clip_w > 0 && clip_h > 0 {
		Some(ThemeRect::from_xywh(clip_x, clip_y, clip_w, clip_h))
	} else {
		None
	};
	render_nine_slice(&mut surface, &sprite, dest_rect, clip_rect);

	for (dst_px, src_px) in out_bytes.chunks_exact_mut(4).zip(surface.pixels.iter()) {
		dst_px[0] = src_px.r;
		dst_px[1] = src_px.g;
		dst_px[2] = src_px.b;
		dst_px[3] = src_px.a;
	}
	0
}

// ---------------------------------------------------------------------------
// 2. gdi32_hot::blitter exports: BitBlt, AlphaBlend, GradientFill
// ---------------------------------------------------------------------------

/// Runs `vibe_win::gdi32_hot::blitter::bit_blt` (or overlap-safe `bit_blt_self`
/// when `src_ptr == dst_ptr`) on top-down RGBA32 buffers.
///
/// - Pass `src_ptr = null` for pattern-only ROP3 codes (`PATCOPY`, `BLACKNESS`,
///   `WHITENESS`, `DSTINVERT`).
/// - `pattern_rgba`: packed little-endian RGBA (`r | (g << 8) | (b << 16) | (a << 24)`).
///
/// Returns `1` on success, `0` if `bit_blt` returned false, or `-1` on invalid arguments.
///
/// # Safety
/// `dst_ptr` must be valid for `dst_w * dst_h * 4` writable bytes.
/// If `src_ptr` is non-null, it must be valid for `src_w * src_h * 4` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_gdi_bitblt(
	dst_ptr: *mut u8,
	dst_w: u32,
	dst_h: u32,
	dst_x: i32,
	dst_y: i32,
	width: i32,
	height: i32,
	src_ptr: *const u8,
	src_w: u32,
	src_h: u32,
	src_x: i32,
	src_y: i32,
	rop: u32,
	pattern_rgba: u32,
) -> i32 {
	if dst_w == 0 || dst_h == 0 {
		return -1;
	}
	let Some(dst_stride) = (dst_w as usize).checked_mul(4) else {
		return -1;
	};
	let Some(dst_len) = dst_stride.checked_mul(dst_h as usize) else {
		return -1;
	};
	let Ok(dst_bytes) = (unsafe { slice_from_raw_mut(dst_ptr, dst_len) }) else {
		return -1;
	};
	let Some(mut dst_surface) = DibSurface::from_pixels(
		dst_w,
		dst_h,
		dst_stride,
		PixelFormat::Rgba32,
		SurfaceOrientation::TopDown,
		dst_bytes.to_vec(),
	) else {
		return -1;
	};
	let pat = unpack_rgba_u32(pattern_rgba);

	let ok = if src_ptr.is_null() {
		bit_blt(
			&mut dst_surface,
			dst_x,
			dst_y,
			width,
			height,
			None,
			src_x,
			src_y,
			rop,
			pat,
			None,
		)
	} else if src_ptr == dst_ptr as *const u8 && src_w == dst_w && src_h == dst_h {
		bit_blt_self(
			&mut dst_surface,
			dst_x,
			dst_y,
			width,
			height,
			src_x,
			src_y,
			rop,
			pat,
			None,
		)
	} else {
		if src_w == 0 || src_h == 0 {
			return -1;
		}
		let Some(src_stride) = (src_w as usize).checked_mul(4) else {
			return -1;
		};
		let Some(src_len) = src_stride.checked_mul(src_h as usize) else {
			return -1;
		};
		let Ok(src_bytes) = (unsafe { slice_from_raw(src_ptr, src_len) }) else {
			return -1;
		};
		let Some(src_surface) = DibSurface::from_pixels(
			src_w,
			src_h,
			src_stride,
			PixelFormat::Rgba32,
			SurfaceOrientation::TopDown,
			src_bytes.to_vec(),
		) else {
			return -1;
		};
		bit_blt(
			&mut dst_surface,
			dst_x,
			dst_y,
			width,
			height,
			Some(&src_surface),
			src_x,
			src_y,
			rop,
			pat,
			None,
		)
	};

	if ok {
		dst_bytes.copy_from_slice(dst_surface.pixels());
		1
	} else {
		0
	}
}

/// Runs `vibe_win::gdi32_hot::blitter::alpha_blend` (or `alpha_blend_self` when
/// `src_ptr == dst_ptr`) on top-down RGBA32 buffers with exact integer Porter-Duff
/// math and bilinear scaling.
///
/// Named `hot_gdi32_alpha_blend` so the existing legacy bulk kernel
/// `gdi::hot_gdi_alpha_blend` in `vibe-hot` remains untouched.
///
/// Returns `1` on success, `0` if `alpha_blend` returned false, or `-1` on invalid arguments.
///
/// # Safety
/// `dst_ptr` must be valid for `dst_w * dst_h * 4` writable bytes.
/// `src_ptr` must be valid for `src_w * src_h * 4` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_gdi32_alpha_blend(
	dst_ptr: *mut u8,
	dst_w: u32,
	dst_h: u32,
	dst_x: i32,
	dst_y: i32,
	dst_rect_w: i32,
	dst_rect_h: i32,
	src_ptr: *const u8,
	src_w: u32,
	src_h: u32,
	src_x: i32,
	src_y: i32,
	src_rect_w: i32,
	src_rect_h: i32,
	source_constant_alpha: u32,
	use_src_alpha: u32,
) -> i32 {
	if dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0 {
		return -1;
	}
	let Some(dst_stride) = (dst_w as usize).checked_mul(4) else {
		return -1;
	};
	let Some(dst_len) = dst_stride.checked_mul(dst_h as usize) else {
		return -1;
	};
	let Ok(dst_bytes) = (unsafe { slice_from_raw_mut(dst_ptr, dst_len) }) else {
		return -1;
	};
	let Some(mut dst_surface) = DibSurface::from_pixels(
		dst_w,
		dst_h,
		dst_stride,
		PixelFormat::Rgba32,
		SurfaceOrientation::TopDown,
		dst_bytes.to_vec(),
	) else {
		return -1;
	};

	let blend = BlendFunction::src_over((source_constant_alpha & 0xFF) as u8, use_src_alpha != 0);

	let ok = if src_ptr == dst_ptr as *const u8 && src_w == dst_w && src_h == dst_h {
		alpha_blend_self(
			&mut dst_surface,
			dst_x,
			dst_y,
			dst_rect_w,
			dst_rect_h,
			src_x,
			src_y,
			src_rect_w,
			src_rect_h,
			blend,
			None,
		)
	} else {
		let Some(src_stride) = (src_w as usize).checked_mul(4) else {
			return -1;
		};
		let Some(src_len) = src_stride.checked_mul(src_h as usize) else {
			return -1;
		};
		let Ok(src_bytes) = (unsafe { slice_from_raw(src_ptr, src_len) }) else {
			return -1;
		};
		let Some(src_surface) = DibSurface::from_pixels(
			src_w,
			src_h,
			src_stride,
			PixelFormat::Rgba32,
			SurfaceOrientation::TopDown,
			src_bytes.to_vec(),
		) else {
			return -1;
		};
		alpha_blend(
			&mut dst_surface,
			dst_x,
			dst_y,
			dst_rect_w,
			dst_rect_h,
			&src_surface,
			src_x,
			src_y,
			src_rect_w,
			src_rect_h,
			blend,
			None,
		)
	};

	if ok {
		dst_bytes.copy_from_slice(dst_surface.pixels());
		1
	} else {
		0
	}
}

/// Runs `vibe_win::gdi32_hot::blitter::gradient_fill` (horizontal rect, vertical rect,
/// or barycentric triangle shading) on a top-down RGBA32 buffer.
///
/// - `vertices_ptr`: `vertex_count * 6` `i32`s: `[x, y, red_u16, green_u16, blue_u16, alpha_u16]`.
/// - `mesh_ptr`: for `GRADIENT_FILL_RECT_H (0)` / `GRADIENT_FILL_RECT_V (1)`,
///   `mesh_count * 2` `u32`s (`[upper_left, lower_right]`); for
///   `GRADIENT_FILL_TRIANGLE (2)`, `mesh_count * 3` `u32`s (`[v1, v2, v3]`).
///
/// Returns `1` on success, `0` if `gradient_fill` returned false, or `-1` on invalid arguments.
///
/// # Safety
/// `dst_ptr` must be valid for `dst_w * dst_h * 4` writable bytes.
/// `vertices_ptr` must be valid for `vertex_count * 6` readable `i32`s.
/// `mesh_ptr` must be valid for `mesh_count * 2` (rect) or `mesh_count * 3` (triangle) `u32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_gdi_gradient_fill(
	dst_ptr: *mut u8,
	dst_w: u32,
	dst_h: u32,
	vertices_ptr: *const i32,
	vertex_count: usize,
	mesh_ptr: *const u32,
	mesh_count: usize,
	mode: u32,
) -> i32 {
	if dst_w == 0 || dst_h == 0 || vertex_count == 0 || mesh_count == 0 {
		return -1;
	}
	if vertices_ptr.is_null() || mesh_ptr.is_null() {
		return -1;
	}
	let Some(dst_stride) = (dst_w as usize).checked_mul(4) else {
		return -1;
	};
	let Some(dst_len) = dst_stride.checked_mul(dst_h as usize) else {
		return -1;
	};
	let Ok(dst_bytes) = (unsafe { slice_from_raw_mut(dst_ptr, dst_len) }) else {
		return -1;
	};
	let Some(mut dst_surface) = DibSurface::from_pixels(
		dst_w,
		dst_h,
		dst_stride,
		PixelFormat::Rgba32,
		SurfaceOrientation::TopDown,
		dst_bytes.to_vec(),
	) else {
		return -1;
	};

	let Some(v_ints) = vertex_count.checked_mul(6) else {
		return -1;
	};
	let v_raw = unsafe { std::slice::from_raw_parts(vertices_ptr, v_ints) };
	let mut vertices = Vec::with_capacity(vertex_count);
	for chunk in v_raw.chunks_exact(6) {
		vertices.push(TriVertex {
			x: chunk[0],
			y: chunk[1],
			red: (chunk[2] as u32 & 0xFFFF) as u16,
			green: (chunk[3] as u32 & 0xFFFF) as u16,
			blue: (chunk[4] as u32 & 0xFFFF) as u16,
			alpha: (chunk[5] as u32 & 0xFFFF) as u16,
		});
	}

	let ok = match mode {
		GRADIENT_FILL_RECT_H | GRADIENT_FILL_RECT_V => {
			let Some(m_ints) = mesh_count.checked_mul(2) else {
				return -1;
			};
			let m_raw = unsafe { std::slice::from_raw_parts(mesh_ptr, m_ints) };
			let mut rects = Vec::with_capacity(mesh_count);
			for chunk in m_raw.chunks_exact(2) {
				rects.push(GradientRect {
					upper_left: chunk[0],
					lower_right: chunk[1],
				});
			}
			gradient_fill(
				&mut dst_surface,
				&vertices,
				GradientMesh::Rects(&rects),
				mode,
				None,
			)
		}
		GRADIENT_FILL_TRIANGLE => {
			let Some(m_ints) = mesh_count.checked_mul(3) else {
				return -1;
			};
			let m_raw = unsafe { std::slice::from_raw_parts(mesh_ptr, m_ints) };
			let mut tris = Vec::with_capacity(mesh_count);
			for chunk in m_raw.chunks_exact(3) {
				tris.push(GradientTriangle {
					vertex1: chunk[0],
					vertex2: chunk[1],
					vertex3: chunk[2],
				});
			}
			gradient_fill(
				&mut dst_surface,
				&vertices,
				GradientMesh::Triangles(&tris),
				mode,
				None,
			)
		}
		_ => return -1,
	};

	if ok {
		dst_bytes.copy_from_slice(dst_surface.pixels());
		1
	} else {
		0
	}
}

// ---------------------------------------------------------------------------
// 3. shell32_hot::pidl_paths exports: StrCmpLogicalW, PathMatchSpecW, StrFormatByteSizeW
// ---------------------------------------------------------------------------

/// Natural numeric string comparison (`shlwapi!StrCmpLogicalW`) via
/// `vibe_win::shell32_hot::pidl_paths::StrCmpLogicalW`.
///
/// Returns `-1` (a < b), `0` (a == b), `1` (a > b), or `i32::MIN` on invalid UTF-8/pointers.
///
/// # Safety
/// `a_ptr` and `b_ptr` must be valid for `a_len` and `b_len` UTF-8 bytes respectively.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_shell_str_cmp_logical(
	a_ptr: *const u8,
	a_len: usize,
	b_ptr: *const u8,
	b_len: usize,
) -> i32 {
	let Ok(a) = (unsafe { str_from_raw(a_ptr, a_len) }) else {
		return i32::MIN;
	};
	let Ok(b) = (unsafe { str_from_raw(b_ptr, b_len) }) else {
		return i32::MIN;
	};
	match StrCmpLogicalW(a, b) {
		Ordering::Less => -1,
		Ordering::Equal => 0,
		Ordering::Greater => 1,
	}
}

/// Semicolon-delimited wildcard path matching (`shlwapi!PathMatchSpecW`) via
/// `vibe_win::shell32_hot::pidl_paths::PathMatchSpecW`.
///
/// Returns `1` if `file` matches `spec`, `0` if not, or `-1` on invalid UTF-8/pointers.
///
/// # Safety
/// `file_ptr` and `spec_ptr` must be valid for `file_len` and `spec_len` UTF-8 bytes respectively.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_shell_path_match_spec(
	file_ptr: *const u8,
	file_len: usize,
	spec_ptr: *const u8,
	spec_len: usize,
) -> i32 {
	let Ok(file) = (unsafe { str_from_raw(file_ptr, file_len) }) else {
		return -1;
	};
	let Ok(spec) = (unsafe { str_from_raw(spec_ptr, spec_len) }) else {
		return -1;
	};
	i32::from(PathMatchSpecW(file, spec))
}

/// Human-readable byte size formatting (`shlwapi!StrFormatByteSizeW`) via
/// `vibe_win::shell32_hot::pidl_paths::StrFormatByteSizeW`.
///
/// Writes UTF-8 output into the shared result buffer (`hot_result_ptr`) and
/// returns its byte length.
#[unsafe(no_mangle)]
pub extern "C" fn hot_shell_format_byte_size(bytes: u64) -> i32 {
	let formatted = StrFormatByteSizeW(bytes);
	crate::set_result(formatted.into_bytes())
}

// ---------------------------------------------------------------------------
// 4. user32_hot export: GetSystemMetricsForDpi
// ---------------------------------------------------------------------------

/// DPI-scaled `user32!GetSystemMetricsForDpi` via `vibe_win::user32_hot::WindowTree`.
#[unsafe(no_mangle)]
pub extern "C" fn hot_user32_system_metrics_dpi(index: i32, dpi: u32) -> i32 {
	DEFAULT_WINDOW_TREE.with(|cell| cell.borrow().get_system_metrics_for_dpi(index, dpi))
}

// ---------------------------------------------------------------------------
// 5. comctl32_exact export: O(1) virtual SysListView32 hit-testing
// ---------------------------------------------------------------------------

/// Performs O(1) arithmetic virtual `SysListView32` hit-testing across all 5 views
/// (`LV_VIEW_ICON=0`, `LV_VIEW_DETAILS=1`, `LV_VIEW_SMALLICON=2`, `LV_VIEW_LIST=3`,
/// `LV_VIEW_TILE=4`) via `vibe_win::comctl32_exact::SysListView32::hit_test`.
///
/// - `header_height`: `> 0` sets the Details header height, `0` sets `LVS_NOCOLUMNHEADER`,
///   `< 0` keeps the default 22px header height.
/// - `row_height`: `> 0` sets the row height (clamped to `>= 12`), `<= 0` keeps default 20px.
/// - `col_widths_ptr`/`col_count`: optional column widths for `LV_VIEW_DETAILS` sub-item
///   resolution.
/// - `out_buf` (optional, nullable): writes 3 `i32`s: `[item, sub_item, flags]`.
///
/// Returns `hit.item` (`>= 0` on hit, `-1` on miss) or `-2` on invalid arguments.
///
/// # Safety
/// If `col_count > 0`, `col_widths_ptr` must be valid for `col_count` readable `i32`s.
/// If `out_buf` is non-null, it must be valid for 3 writable `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_comctl_listview_hittest(
	view: u32,
	client_w: i32,
	client_h: i32,
	item_count: u32,
	row_height: i32,
	header_height: i32,
	scroll_x: i32,
	scroll_y: i32,
	col_widths_ptr: *const i32,
	col_count: usize,
	pt_x: i32,
	pt_y: i32,
	out_buf: *mut i32,
) -> i32 {
	if !matches!(
		view,
		LV_VIEW_ICON | LV_VIEW_DETAILS | LV_VIEW_SMALLICON | LV_VIEW_LIST | LV_VIEW_TILE
	) {
		return -2;
	}
	if client_w <= 0 || client_h <= 0 {
		return -2;
	}
	if col_count > 0 && col_widths_ptr.is_null() {
		return -2;
	}

	let mut style = LVS_OWNERDATA | LVS_REPORT;
	if header_height == 0 {
		style |= LVS_NOCOLUMNHEADER;
	}
	let mut lv = SysListView32::new(style, client_w, client_h);
	if !lv.set_view(view) {
		return -2;
	}
	if row_height > 0 {
		lv.set_row_height(row_height);
	}
	if header_height > 0 {
		lv.header.height = header_height;
	}
	if col_count > 0 {
		let widths = unsafe { std::slice::from_raw_parts(col_widths_ptr, col_count) };
		for (i, &w) in widths.iter().enumerate() {
			lv.insert_column(i, LvColumn::new("", w.max(1), i as i32));
		}
	}
	lv.set_item_count(item_count as usize);
	lv.set_scroll(scroll_x, scroll_y);

	let hit = lv.hit_test(ComCtlPoint::new(pt_x, pt_y));
	if !out_buf.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_buf, 3) };
		out[0] = hit.item;
		out[1] = hit.sub_item;
		out[2] = hit.flags as i32;
	}
	hit.item
}

#[cfg(test)]
mod tests {
	use super::*;
	use vibe_win::comctl32_exact::{LVHT_ONITEMICON, LVHT_ONITEMLABEL};
	use vibe_win::gdi32_hot::blitter::{PATCOPY, SRCCOPY};
	use vibe_win::user32_hot::{SM_CXSCREEN, SM_CYCAPTION, SM_CXVSCROLL};
	use vibe_win::uxtheme_exact::{BP_PUSHBUTTON, PBS_NORMAL};

	#[test]
	fn uxtheme_draw_bg_renders_distinct_eras_and_respects_clip() {
		let w = 64u32;
		let h = 28u32;
		let mut luna = vec![0x80u8; (w * h * 4) as usize];
		let mut win11 = vec![0x80u8; (w * h * 4) as usize];
		let cls = b"BUTTON";

		let rc1 = unsafe {
			hot_uxtheme_draw_bg(
				0, // XpLunaBlue
				cls.as_ptr(),
				cls.len(),
				BP_PUSHBUTTON,
				PBS_NORMAL,
				luna.as_mut_ptr(),
				w,
				h,
				2,
				2,
				60,
				24,
				0,
				0,
				0,
				0,
			)
		};
		assert_eq!(rc1, 0);

		let rc2 = unsafe {
			hot_uxtheme_draw_bg(
				8, // Win11MicaDark
				cls.as_ptr(),
				cls.len(),
				BP_PUSHBUTTON,
				PBS_NORMAL,
				win11.as_mut_ptr(),
				w,
				h,
				2,
				2,
				60,
				24,
				0,
				0,
				0,
				0,
			)
		};
		assert_eq!(rc2, 0);
		assert_ne!(luna, win11);
		// Outside destination rect at (0, 0) remains untouched.
		assert_eq!(&luna[0..4], &[0x80, 0x80, 0x80, 0x80]);
	}

	#[test]
	fn gdi32_bitblt_alpha_blend_and_gradient_fill_work() {
		let mut dst = vec![0u8; 8 * 8 * 4];
		let pat = 0xFF_11_22_33u32; // R=0x33, G=0x22, B=0x11, A=0xFF
		assert_eq!(
			unsafe {
				hot_gdi_bitblt(
					dst.as_mut_ptr(),
					8,
					8,
					1,
					1,
					4,
					4,
					std::ptr::null(),
					0,
					0,
					0,
					0,
					PATCOPY,
					pat,
				)
			},
			1
		);
		let off = (2 * 8 + 2) * 4;
		assert_eq!(&dst[off..off + 4], &[0x33, 0x22, 0x11, 0xFF]);

		// SRCCOPY from src buffer
		let src = vec![0xAAu8; 4 * 4 * 4];
		assert_eq!(
			unsafe {
				hot_gdi_bitblt(
					dst.as_mut_ptr(),
					8,
					8,
					0,
					0,
					2,
					2,
					src.as_ptr(),
					4,
					4,
					0,
					0,
					SRCCOPY,
					0,
				)
			},
			1
		);
		assert_eq!(&dst[0..4], &[0xAA, 0xAA, 0xAA, 0xAA]);

		// AlphaBlend 50% constant alpha white over black
		let mut ab_dst = vec![0u8; 4 * 4 * 4];
		let ab_src = vec![255u8; 4 * 4 * 4];
		assert_eq!(
			unsafe {
				hot_gdi32_alpha_blend(
					ab_dst.as_mut_ptr(),
					4,
					4,
					0,
					0,
					4,
					4,
					ab_src.as_ptr(),
					4,
					4,
					0,
					0,
					4,
					4,
					128,
					0,
				)
			},
			1
		);
		assert_eq!(ab_dst[0], 128);

		// Horizontal GradientFill from black (0,0) to white (4,4)
		let mut grad = vec![0u8; 4 * 4 * 4];
		let verts: [i32; 12] = [
			0, 0, 0x0000, 0x0000, 0x0000, 0xFF00, // v0
			4, 4, 0xFF00, 0xFF00, 0xFF00, 0xFF00, // v1
		];
		let mesh: [u32; 2] = [0, 1];
		assert_eq!(
			unsafe {
				hot_gdi_gradient_fill(
					grad.as_mut_ptr(),
					4,
					4,
					verts.as_ptr(),
					2,
					mesh.as_ptr(),
					1,
					GRADIENT_FILL_RECT_H,
				)
			},
			1
		);
		assert_eq!(grad[0], 0);
		assert_eq!(grad[3 * 4], 255);
	}

	#[test]
	fn shell32_logical_cmp_glob_and_byte_size() {
		let a = b"file2.txt";
		let b = b"file10.txt";
		assert_eq!(
			unsafe { hot_shell_str_cmp_logical(a.as_ptr(), a.len(), b.as_ptr(), b.len()) },
			-1
		);
		assert_eq!(
			unsafe { hot_shell_str_cmp_logical(b.as_ptr(), b.len(), a.as_ptr(), a.len()) },
			1
		);

		let file = b"report.DOCX";
		let spec = b"*.txt;*.docx";
		assert_eq!(
			unsafe { hot_shell_path_match_spec(file.as_ptr(), file.len(), spec.as_ptr(), spec.len()) },
			1
		);

		let len = hot_shell_format_byte_size(1_572_864);
		assert!(len > 0);
		let formatted = unsafe {
			let ptr = crate::hot_result_ptr();
			std::str::from_utf8(std::slice::from_raw_parts(ptr, len as usize)).unwrap()
		};
		assert_eq!(formatted, "1.50 MB");
	}

	#[test]
	fn user32_system_metrics_dpi_and_comctl_listview_hittest() {
		assert_eq!(hot_user32_system_metrics_dpi(SM_CXSCREEN, 96), 1920);
		assert_eq!(hot_user32_system_metrics_dpi(SM_CYCAPTION, 96), 23);
		assert_eq!(hot_user32_system_metrics_dpi(SM_CYCAPTION, 192), 46);
		assert_eq!(hot_user32_system_metrics_dpi(SM_CXVSCROLL, 144), 26);

		let col_widths = [240i32, 100, 160];
		let mut out = [0i32; 3];
		// Details view with 50,000 virtual rows, scrolled to row 42,120 (scroll_y = 42120 * 20).
		let item = unsafe {
			hot_comctl_listview_hittest(
				LV_VIEW_DETAILS,
				600,
				422,
				50_000,
				20,
				22,
				0,
				42_120 * 20,
				col_widths.as_ptr(),
				col_widths.len(),
				8,
				22 + 3 * 20 + 5,
				out.as_mut_ptr(),
			)
		};
		assert_eq!(item, 42_123);
		assert_eq!(out[0], 42_123);
		assert_eq!(out[1], 0);
		assert_eq!(out[2], LVHT_ONITEMICON as i32);

		let item_col1 = unsafe {
			hot_comctl_listview_hittest(
				LV_VIEW_DETAILS,
				600,
				422,
				50_000,
				20,
				22,
				0,
				42_120 * 20,
				col_widths.as_ptr(),
				col_widths.len(),
				260,
				22 + 3 * 20 + 5,
				out.as_mut_ptr(),
			)
		};
		assert_eq!(item_col1, 42_123);
		assert_eq!(out[1], 1);
		assert_eq!(out[2], LVHT_ONITEMLABEL as i32);
	}
}
