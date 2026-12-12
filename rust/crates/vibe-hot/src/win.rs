//! C-ABI WASM exports wrapping `vibe-win`: DWM dirty-rect compositor, WinINet URL engine,
//! SetupAPI INF parser, CHM/WinHelp header and Zeck decompression, and MSVCRT codepage transcoding.

use vibe_win::controls::msvcrt::{multi_byte_to_wide_char, wide_char_to_multi_byte};
use vibe_win::help::chm::ItsfHeader;
use vibe_win::help::winhelp::{WinHelpHeader, zeck_decompress};
use vibe_win::setup::inf::InfFile;
use vibe_win::win32k::dwm::{DwmCompositor, DwmStyleProfile, DwmSurface};
use vibe_win::win32k::Rect;
use vibe_win::wininet::InternetScheme;
use vibe_win::wininet::url::{
	internet_canonicalize_url, internet_combine_url, internet_crack_url,
};

fn scheme_id_to_i32(s: &InternetScheme) -> i32 {
	match s {
		InternetScheme::Unknown => -1,
		InternetScheme::Ftp => 1,
		InternetScheme::Gopher => 2,
		InternetScheme::Http => 3,
		InternetScheme::Https => 4,
		InternetScheme::File => 5,
		InternetScheme::News => 6,
		InternetScheme::Mailto => 7,
		InternetScheme::Socks => 8,
		InternetScheme::Custom(_) => 0,
	}
}

use crate::set_result;

fn parse_dwm_profile(code: u32) -> DwmStyleProfile {
	match code {
		0 => DwmStyleProfile::Win31,
		1 => DwmStyleProfile::Classic95,
		2 => DwmStyleProfile::Classic98,
		3 => DwmStyleProfile::Classic2k,
		4 => DwmStyleProfile::LunaBlue,
		5 => DwmStyleProfile::LunaOlive,
		6 => DwmStyleProfile::LunaSilver,
		7 => DwmStyleProfile::AeroGlass,
		8 => DwmStyleProfile::Metro81,
		9 => DwmStyleProfile::Fluent10,
		_ => DwmStyleProfile::Mica11,
	}
}

fn push_len_prefixed_str(out: &mut Vec<u8>, s: &str) {
	let b = s.as_bytes();
	out.extend_from_slice(&(b.len() as u32).to_le_bytes());
	out.extend_from_slice(b);
}

// ---------------------------------------------------------------------------
// DWM Compositor (handle-based, direct linear-memory framebuffer access)
// ---------------------------------------------------------------------------

/// Allocates a new `DwmCompositor` with the given dimensions and style profile (`0..=10`).
#[unsafe(no_mangle)]
pub extern "C" fn hot_dwm_create(width: u32, height: u32, profile: u32) -> *mut DwmCompositor {
	let comp = DwmCompositor::new(width, height, parse_dwm_profile(profile));
	Box::into_raw(Box::new(comp))
}

/// Frees a `DwmCompositor` previously returned by `hot_dwm_create`.
///
/// # Safety
/// `handle` must come from `hot_dwm_create` and not be destroyed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_destroy(handle: *mut DwmCompositor) {
	if !handle.is_null() {
		unsafe { drop(Box::from_raw(handle)) };
	}
}

/// Inserts or updates a window surface on the compositor and marks its old/new rects dirty.
///
/// `flags`: bit 0 = visible, bit 1 = active, bit 2 = decorated, bit 3 = blur_behind,
/// bit 4 = dark_mode, bit 5 = minimized, bit 6 = maximized, bit 7 = cloaked.
///
/// # Safety
/// `handle` must be a valid `DwmCompositor` pointer. If `pixels_ptr` is non-null and
/// `pixels_len > 0`, it must be valid for `pixels_len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_upsert_surface(
	handle: *mut DwmCompositor,
	hwnd: u32,
	left: i32,
	top: i32,
	right: i32,
	bottom: i32,
	z_order: i32,
	opacity: u8,
	flags: u32,
	pixels_ptr: *const u8,
	pixels_len: usize,
	client_w: u32,
	client_h: u32,
) -> i32 {
	if handle.is_null() {
		return -1;
	}
	let comp = unsafe { &mut *handle };
	let rect = Rect::new(left, top, right, bottom);
	let mut surf = DwmSurface::new(hwnd, rect, z_order);
	surf.visible = (flags & (1 << 0)) != 0;
	surf.active = (flags & (1 << 1)) != 0;
	surf.decorated = (flags & (1 << 2)) != 0;
	surf.blur_behind = (flags & (1 << 3)) != 0;
	surf.dark_mode = (flags & (1 << 4)) != 0;
	surf.minimized = (flags & (1 << 5)) != 0;
	surf.maximized = (flags & (1 << 6)) != 0;
	surf.cloaked = (flags & (1 << 7)) != 0;
	surf.opacity = opacity;
	surf.client_width = client_w;
	surf.client_height = client_h;
	let expected = (client_w as usize).saturating_mul(client_h as usize).saturating_mul(4);
	if !pixels_ptr.is_null() && pixels_len >= expected && expected > 0 {
		let src = unsafe { std::slice::from_raw_parts(pixels_ptr, expected) };
		surf.pixels = src.to_vec();
	} else {
		surf.pixels = vec![0u8; expected];
	}
	comp.upsert_surface(surf);
	0
}

/// Removes a window surface by HWND and marks its rect dirty. Returns `1` if removed, `0` if absent, `-1` on null handle.
///
/// # Safety
/// `handle` must be a valid `DwmCompositor` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_remove_surface(handle: *mut DwmCompositor, hwnd: u32) -> i32 {
	if handle.is_null() {
		return -1;
	}
	let comp = unsafe { &mut *handle };
	if comp.remove_surface(hwnd) { 1 } else { 0 }
}

/// Marks a rectangle dirty on the compositor.
///
/// # Safety
/// `handle` must be a valid `DwmCompositor` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_mark_dirty(
	handle: *mut DwmCompositor,
	left: i32,
	top: i32,
	right: i32,
	bottom: i32,
) {
	if handle.is_null() {
		return;
	}
	let comp = unsafe { &mut *handle };
	comp.mark_dirty(Rect::new(left, top, right, bottom));
}

/// Composites all dirty rectangles into the compositor's RGBA32 framebuffer and returns its byte length.
///
/// # Safety
/// `handle` must be a valid `DwmCompositor` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_compose(handle: *mut DwmCompositor) -> usize {
	if handle.is_null() {
		return 0;
	}
	let comp = unsafe { &mut *handle };
	comp.compose().len()
}

/// Returns a direct pointer to the compositor's RGBA32 framebuffer in WASM linear memory.
///
/// # Safety
/// `handle` must be a valid `DwmCompositor` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_fb_ptr(handle: *const DwmCompositor) -> *const u8 {
	if handle.is_null() {
		return std::ptr::null();
	}
	let comp = unsafe { &*handle };
	comp.framebuffer().as_ptr()
}

// ---------------------------------------------------------------------------
// WinINet URL engine
// ---------------------------------------------------------------------------

/// Cracks a URL using `vibe_win::wininet::url::internet_crack_url`.
///
/// Writes a compact binary record to the shared result buffer:
/// `[scheme_id: i32 LE, port: u16 LE, explicit_port: u8, pad: u8]` followed by 7 length-prefixed
/// (`u32 LE` + UTF-8 bytes) strings: `scheme, host, user, password, path, query, fragment`.
///
/// Returns byte length (`>= 0`) or `-1` on error.
///
/// # Safety
/// `url_ptr` must be valid for `url_len` readable bytes when `url_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_wininet_crack_url(
	url_ptr: *const u8,
	url_len: usize,
	flags: u32,
) -> i32 {
	if url_ptr.is_null() || url_len == 0 {
		return -1;
	}
	let bytes = unsafe { std::slice::from_raw_parts(url_ptr, url_len) };
	let Ok(url) = std::str::from_utf8(bytes) else {
		return -1;
	};
	let Ok(parts) = internet_crack_url(url, flags) else {
		return -1;
	};
	let mut out = Vec::with_capacity(64 + url_len);
	out.extend_from_slice(&scheme_id_to_i32(&parts.scheme_id).to_le_bytes());
	out.extend_from_slice(&parts.port.to_le_bytes());
	out.push(if parts.explicit_port { 1 } else { 0 });
	out.push(0);
	push_len_prefixed_str(&mut out, &parts.scheme);
	push_len_prefixed_str(&mut out, &parts.host);
	push_len_prefixed_str(&mut out, &parts.user);
	push_len_prefixed_str(&mut out, &parts.password);
	push_len_prefixed_str(&mut out, &parts.path);
	push_len_prefixed_str(&mut out, &parts.query);
	push_len_prefixed_str(&mut out, &parts.fragment);
	set_result(out)
}

/// Canonicalizes a URL using `vibe_win::wininet::url::internet_canonicalize_url`.
///
/// # Safety
/// `url_ptr` must be valid for `url_len` readable bytes when `url_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_wininet_canonicalize_url(
	url_ptr: *const u8,
	url_len: usize,
	flags: u32,
) -> i32 {
	if url_ptr.is_null() || url_len == 0 {
		return -1;
	}
	let bytes = unsafe { std::slice::from_raw_parts(url_ptr, url_len) };
	let Ok(url) = std::str::from_utf8(bytes) else {
		return -1;
	};
	let Ok(canon) = internet_canonicalize_url(url, flags) else {
		return -1;
	};
	set_result(canon.into_bytes())
}

/// Combines a base URL and relative URL using `vibe_win::wininet::url::internet_combine_url`.
///
/// # Safety
/// `base_ptr` and `rel_ptr` must be valid for their respective lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_wininet_combine_url(
	base_ptr: *const u8,
	base_len: usize,
	rel_ptr: *const u8,
	rel_len: usize,
	flags: u32,
) -> i32 {
	if base_ptr.is_null() || base_len == 0 {
		return -1;
	}
	let base_bytes = unsafe { std::slice::from_raw_parts(base_ptr, base_len) };
	let rel_bytes = if rel_ptr.is_null() || rel_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(rel_ptr, rel_len) }
	};
	let (Ok(base), Ok(rel)) = (std::str::from_utf8(base_bytes), std::str::from_utf8(rel_bytes)) else {
		return -1;
	};
	let Ok(combined) = internet_combine_url(base, rel, flags) else {
		return -1;
	};
	set_result(combined.into_bytes())
}

// ---------------------------------------------------------------------------
// SetupAPI INF parser
// ---------------------------------------------------------------------------

/// Parses raw INF bytes (UTF-16LE BOM, UTF-8 BOM, or CP1252) via `vibe_win::setup::inf::InfFile`.
///
/// Binary output in the shared result buffer:
/// `[num_sections: u32 LE]` followed by each section:
/// `[name_len: u32 LE, name_utf8, num_lines: u32 LE]` and for each line:
/// `[has_key: u8, (if has_key == 1: key_len: u32 LE, key_utf8), num_fields: u32 LE, (field_len: u32 LE, field_utf8)*]`.
///
/// # Safety
/// `bytes_ptr` must be valid for `bytes_len` readable bytes when `bytes_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_setup_parse_inf(bytes_ptr: *const u8, bytes_len: usize) -> i32 {
	let slice = if bytes_ptr.is_null() || bytes_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(bytes_ptr, bytes_len) }
	};
	let inf = InfFile::parse_bytes("", slice);
	let mut out = Vec::with_capacity(bytes_len.saturating_add(64));
	out.extend_from_slice(&(inf.sections.len() as u32).to_le_bytes());
	for sec in &inf.sections {
		push_len_prefixed_str(&mut out, &sec.name);
		out.extend_from_slice(&(sec.lines.len() as u32).to_le_bytes());
		for line in &sec.lines {
			if let Some(ref k) = line.key {
				out.push(1);
				push_len_prefixed_str(&mut out, k);
			} else {
				out.push(0);
			}
			out.extend_from_slice(&(line.fields.len() as u32).to_le_bytes());
			for f in &line.fields {
				push_len_prefixed_str(&mut out, f);
			}
		}
	}
	set_result(out)
}

// ---------------------------------------------------------------------------
// Help (CHM ITSF / WinHelp HLP header parsing + Zeck decompression)
// ---------------------------------------------------------------------------

/// Parses a CHM ITSF header. If `out_fields` is non-null, writes 8 `u64`s:
/// `[version, header_len, timestamp, lang_id, sec0_offset, sec0_len, dir_offset, data_offset]`.
/// Returns `0` on success, `-1` on error.
///
/// # Safety
/// `data_ptr` must be valid for `data_len` bytes; `out_fields` if non-null must fit 8 `u64`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_help_parse_chm_header(
	data_ptr: *const u8,
	data_len: usize,
	out_fields: *mut u64,
) -> i32 {
	if data_ptr.is_null() || data_len < 88 {
		return -1;
	}
	let slice = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
	let Ok(hdr) = ItsfHeader::parse(slice) else {
		return -1;
	};
	if !out_fields.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_fields, 8) };
		out[0] = hdr.version as u64;
		out[1] = hdr.header_len as u64;
		out[2] = hdr.timestamp as u64;
		out[3] = hdr.lang_id as u64;
		out[4] = hdr.sec0_offset;
		out[5] = hdr.sec0_len;
		out[6] = hdr.dir_offset;
		out[7] = hdr.data_offset;
	}
	0
}

/// Parses a WinHelp 3.1/4.0 `.HLP` 16-byte file header. If `out_fields` is non-null, writes 4 `u32`s:
/// `[magic, directory_start, first_free_block as u32, entire_file_size]`.
/// Returns `0` on success, `-1` on error.
///
/// # Safety
/// `data_ptr` must be valid for `data_len` bytes; `out_fields` if non-null must fit 4 `u32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_help_parse_hlp_header(
	data_ptr: *const u8,
	data_len: usize,
	out_fields: *mut u32,
) -> i32 {
	if data_ptr.is_null() || data_len < 16 {
		return -1;
	}
	let slice = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
	let Ok(hdr) = WinHelpHeader::parse(slice) else {
		return -1;
	};
	if !out_fields.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_fields, 4) };
		out[0] = hdr.magic;
		out[1] = hdr.directory_start;
		out[2] = hdr.first_free_block as u32;
		out[3] = hdr.entire_file_size;
	}
	0
}

/// Decompresses a WinHelp LZ77 Zeck stream into the shared result buffer.
/// Returns output byte length (`>= 0`) or `-1` on error.
///
/// # Safety
/// `data_ptr` must be valid for `data_len` readable bytes when `data_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_help_zeck_decompress(data_ptr: *const u8, data_len: usize) -> i32 {
	let slice = if data_ptr.is_null() || data_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(data_ptr, data_len) }
	};
	let Ok(out) = zeck_decompress(slice) else {
		return -1;
	};
	set_result(out)
}

// ---------------------------------------------------------------------------
// MSVCRT Codepage Transcoding (CP1252 / CP437 / CP28591 / UTF-8 <-> UTF-16LE)
// ---------------------------------------------------------------------------

/// Transcodes multibyte bytes in `code_page` (0=ACP/1252, 1=OEMCP/437, 437, 1252, 28591, 65001)
/// into UTF-16LE bytes stored in the shared result buffer.
/// Returns byte length (`>= 0`) or `-1` on error.
///
/// # Safety
/// `in_ptr` must be valid for `in_len` readable bytes when `in_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_msvcrt_mb_to_wc(
	code_page: u32,
	flags: u32,
	in_ptr: *const u8,
	in_len: usize,
) -> i32 {
	let slice = if in_ptr.is_null() || in_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(in_ptr, in_len) }
	};
	let Ok(units) = multi_byte_to_wide_char(code_page, flags, slice) else {
		return -1;
	};
	let mut out = Vec::with_capacity(units.len() * 2);
	for u in units {
		out.extend_from_slice(&u.to_le_bytes());
	}
	set_result(out)
}

/// Transcodes UTF-16LE bytes (`in_len` must be even) into multibyte bytes in `code_page`.
/// `default_char < 0` uses default `'?'`, otherwise uses `(default_char as u8)`.
/// If `used_default_out` is non-null, writes `1` if any default char was substituted, else `0`.
/// Returns byte length (`>= 0`) or `-1` on error.
///
/// # Safety
/// `in_ptr` must be valid for `in_len` readable bytes when `in_len > 0`.
/// `used_default_out` if non-null must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_msvcrt_wc_to_mb(
	code_page: u32,
	flags: u32,
	in_ptr: *const u8,
	in_len: usize,
	default_char: i32,
	used_default_out: *mut u32,
) -> i32 {
	if (in_len & 1) != 0 {
		return -1;
	}
	let slice = if in_ptr.is_null() || in_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(in_ptr, in_len) }
	};
	let mut units = Vec::with_capacity(slice.len() / 2);
	for pair in slice.chunks_exact(2) {
		units.push(u16::from_le_bytes([pair[0], pair[1]]));
	}
	let fallback = if default_char < 0 {
		None
	} else {
		Some(default_char as u8)
	};
	let Ok((bytes, used_default)) = wide_char_to_multi_byte(code_page, flags, &units, fallback) else {
		return -1;
	};
	if !used_default_out.is_null() {
		unsafe { *used_default_out = if used_default { 1 } else { 0 } };
	}
	set_result(bytes)
}
