//! Zero-import C-ABI WASM exports wrapping the 1:1 Rust DWM & Explorer subsystems in `vibe-win`:
//! - `vibe_win::dwm_exact`: O(1)-per-pixel 3-pass separable box blur (`box_blur_3pass_dirty`)
//!   and 1:1 Aero 7 / Acrylic 10 / Mica 11 / Classic frame rendering (`render_window_frame`).
//! - `vibe_win::dwm_api`: `CDesktopManager`, `DwmIsCompositionEnabled`, `DwmEnableComposition`,
//!   `DwmExtendFrameIntoClientArea`, `DwmGetWindowAttribute`, `DwmSetWindowAttribute`,
//!   and `DwmDefWindowProc`.
//! - `vibe_win::explorer_hot` & `vibe_win::explorer_classic`: O(1) taskbar hit-testing,
//!   `Shell_NotifyIcon` (`WM_COPYDATA` with `NIF_INFO` balloon suppression), `SHAppBarMessage`,
//!   and instant zero-animation Start menu toggling.

use std::cell::RefCell;

use vibe_win::dwm_api::{
	CDesktopManager, DwmAttrValue, DwmDefWindowProc, DwmEnableComposition,
	DwmExtendFrameIntoClientArea, DwmGetWindowAttribute, DwmIsCompositionEnabled, DwmRect,
	DwmSetWindowAttribute, E_INVALIDARG, LPARAM, LRESULT, MARGINS, WPARAM, WindowsEdition,
};
use vibe_win::dwm_exact::aero_blur::{BlurScratch, Rect as BlurRect, Surface, box_blur_3pass_dirty};
use vibe_win::dwm_exact::udwm_frame::{
	ButtonState, CaptionButtonStates, DwmStyle, WindowFrameSpec, render_window_frame,
};
use vibe_win::explorer_classic::{
	ABE_BOTTOM, AppBarData, AppBarManager, ClassicExplorerEdition, ClassicExplorerHost,
	NotifyIconDataW,
};
use vibe_win::explorer_hot::{
	ExplorerEdition, ExplorerHotShell, ShellTrayData, StartVisibility, TrayHitTarget,
};

thread_local! {
	static BLUR_SCRATCH: RefCell<BlurScratch> = RefCell::new(BlurScratch::new());
	static DEFAULT_DWM: RefCell<CDesktopManager> = RefCell::new(CDesktopManager::new(
		WindowsEdition::Windows7,
		DwmRect::new(0, 0, 1920, 1080),
	));
	static DEFAULT_EXPLORER: RefCell<HotExplorerSession> =
		RefCell::new(HotExplorerSession::new(9, 1920, 1080, 96));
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

fn parse_dwm_style(style: u32) -> Option<DwmStyle> {
	match style {
		0 => Some(DwmStyle::AeroGlass7),
		1 => Some(DwmStyle::Acrylic10),
		2 => Some(DwmStyle::Mica11),
		3 => Some(DwmStyle::Classic),
		_ => None,
	}
}

fn parse_button_state(code: u32) -> ButtonState {
	match code & 3 {
		0 => ButtonState::Normal,
		1 => ButtonState::Hover,
		2 => ButtonState::Pressed,
		_ => ButtonState::Disabled,
	}
}

fn parse_dwm_edition(code: u32) -> WindowsEdition {
	match code {
		0 => WindowsEdition::Vista,
		1 => WindowsEdition::Windows7,
		2 => WindowsEdition::Windows81,
		3 => WindowsEdition::Windows10,
		4 => WindowsEdition::Windows11,
		_ => WindowsEdition::Windows7,
	}
}

// ---------------------------------------------------------------------------
// 1. dwm_exact exports: 3-pass dirty-rect blur & 1:1 uDWM frame rendering
// ---------------------------------------------------------------------------

/// Runs the O(1)-per-pixel 3-pass sliding-window separable box blur
/// (`vibe_win::dwm_exact::aero_blur::box_blur_3pass_dirty`) over `dirty` in `src_ptr`,
/// writing blurred RGBA32 pixels into `dst_ptr`. Pixels outside `dirty` in `dst_ptr`
/// are preserved.
///
/// Returns `0` on success or `-1` on invalid arguments.
///
/// # Safety
/// `src_ptr` and `dst_ptr` must each be valid for `width * height * 4` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_blur_3pass_dirty(
	src_ptr: *const u8,
	dst_ptr: *mut u8,
	width: u32,
	height: u32,
	dirty_x: i32,
	dirty_y: i32,
	dirty_w: i32,
	dirty_h: i32,
	sigma: f32,
) -> i32 {
	if width == 0 || height == 0 || !sigma.is_finite() || sigma < 0.0 {
		return -1;
	}
	let Some(byte_len) = (width as usize)
		.checked_mul(height as usize)
		.and_then(|n| n.checked_mul(4))
	else {
		return -1;
	};
	let Ok(src_bytes) = (unsafe { slice_from_raw(src_ptr, byte_len) }) else {
		return -1;
	};
	let Ok(dst_bytes) = (unsafe { slice_from_raw_mut(dst_ptr, byte_len) }) else {
		return -1;
	};

	let dirty = BlurRect::new(dirty_x, dirty_y, dirty_w, dirty_h);
	if dirty.is_empty() {
		return 0;
	}

	let Some(src_surface) = Surface::from_pixels(width, height, src_bytes.to_vec()) else {
		return -1;
	};
	let Some(mut dst_surface) = Surface::from_pixels(width, height, dst_bytes.to_vec()) else {
		return -1;
	};

	BLUR_SCRATCH.with(|scratch| {
		let mut s = scratch.borrow_mut();
		box_blur_3pass_dirty(&src_surface, &mut dst_surface, dirty, sigma, &mut s);
	});

	dst_bytes.copy_from_slice(&dst_surface.pixels);
	0
}

/// Renders a 1:1 Aero 7 / Acrylic 10 / Mica 11 / Classic window frame via
/// `vibe_win::dwm_exact::udwm_frame::render_window_frame`.
///
/// - `style`: `0` = AeroGlass7, `1` = Acrylic10, `2` = Mica11, `3` = Classic.
/// - `flags`: bit 0 = active, bit 1 = maximized, bit 2 = dark_mode,
///   bit 3 = has_minimize, bit 4 = has_maximize.
/// - `btn_states`: bits 0..1 = minimize, 2..3 = maximize, 4..5 = close
///   (`0` = Normal, `1` = Hover, `2` = Pressed, `3` = Disabled).
/// - `dirty_w <= 0 || dirty_h <= 0` renders the full window (`dirty = None`).
/// - `out_metrics_ptr` (optional, nullable): writes 22 `i32` values:
///   `[corner_top, corner_bottom, border_l, border_r, border_b, titlebar_h,
///     client(x,y,w,h), min_btn(x,y,w,h), max_btn(x,y,w,h), close_btn(x,y,w,h)]`.
///
/// Returns `0` on success or `-1` on invalid arguments.
///
/// # Safety
/// `backdrop_ptr` and `out_ptr` must be valid for `surface_w * surface_h * 4` bytes.
/// If `out_metrics_ptr` is non-null, it must be valid for 22 writable `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_render_frame(
	style: u32,
	backdrop_ptr: *const u8,
	out_ptr: *mut u8,
	surface_w: u32,
	surface_h: u32,
	win_x: i32,
	win_y: i32,
	win_w: i32,
	win_h: i32,
	flags: u32,
	btn_states: u32,
	title_width: u32,
	dirty_x: i32,
	dirty_y: i32,
	dirty_w: i32,
	dirty_h: i32,
	out_metrics_ptr: *mut i32,
) -> i32 {
	let Some(dwm_style) = parse_dwm_style(style) else {
		return -1;
	};
	if surface_w == 0 || surface_h == 0 || win_w <= 0 || win_h <= 0 {
		return -1;
	}
	let Some(byte_len) = (surface_w as usize)
		.checked_mul(surface_h as usize)
		.and_then(|n| n.checked_mul(4))
	else {
		return -1;
	};
	let Ok(bg_bytes) = (unsafe { slice_from_raw(backdrop_ptr, byte_len) }) else {
		return -1;
	};
	let Ok(out_bytes) = (unsafe { slice_from_raw_mut(out_ptr, byte_len) }) else {
		return -1;
	};

	let active = (flags & (1 << 0)) != 0;
	let maximized = (flags & (1 << 1)) != 0;
	let dark_mode = (flags & (1 << 2)) != 0;
	let has_minimize = (flags & (1 << 3)) != 0;
	let has_maximize = (flags & (1 << 4)) != 0;

	let bounds = BlurRect::new(win_x, win_y, win_w, win_h);
	let mut spec = match dwm_style {
		DwmStyle::AeroGlass7 | DwmStyle::Classic => WindowFrameSpec::win7_default(bounds, active),
		DwmStyle::Acrylic10 => WindowFrameSpec::win10_acrylic(bounds, active, dark_mode),
		DwmStyle::Mica11 => WindowFrameSpec::win11_mica(bounds, active, dark_mode),
	};
	spec.maximized = maximized;
	spec.has_minimize = has_minimize;
	spec.has_maximize = has_maximize;
	spec.title_width = title_width;
	spec.buttons = CaptionButtonStates {
		minimize: parse_button_state(btn_states),
		maximize: parse_button_state(btn_states >> 2),
		close: parse_button_state(btn_states >> 4),
	};

	let dirty = if dirty_w > 0 && dirty_h > 0 {
		Some(BlurRect::new(dirty_x, dirty_y, dirty_w, dirty_h))
	} else {
		None
	};

	let Some(bg_surface) = Surface::from_pixels(surface_w, surface_h, bg_bytes.to_vec()) else {
		return -1;
	};
	let Some(mut out_surface) = Surface::from_pixels(surface_w, surface_h, out_bytes.to_vec()) else {
		return -1;
	};

	let metrics = BLUR_SCRATCH.with(|scratch| {
		let mut s = scratch.borrow_mut();
		render_window_frame(dwm_style, &bg_surface, &mut out_surface, &spec, dirty, &mut s)
	});

	out_bytes.copy_from_slice(&out_surface.pixels);

	if !out_metrics_ptr.is_null() {
		let out_m = unsafe { std::slice::from_raw_parts_mut(out_metrics_ptr, 22) };
		out_m[0] = metrics.corner_radius_top as i32;
		out_m[1] = metrics.corner_radius_bottom as i32;
		out_m[2] = metrics.border_left as i32;
		out_m[3] = metrics.border_right as i32;
		out_m[4] = metrics.border_bottom as i32;
		out_m[5] = metrics.titlebar_height as i32;
		out_m[6] = metrics.client_rect.x;
		out_m[7] = metrics.client_rect.y;
		out_m[8] = metrics.client_rect.w;
		out_m[9] = metrics.client_rect.h;
		out_m[10] = metrics.min_btn.x;
		out_m[11] = metrics.min_btn.y;
		out_m[12] = metrics.min_btn.w;
		out_m[13] = metrics.min_btn.h;
		out_m[14] = metrics.max_btn.x;
		out_m[15] = metrics.max_btn.y;
		out_m[16] = metrics.max_btn.w;
		out_m[17] = metrics.max_btn.h;
		out_m[18] = metrics.close_btn.x;
		out_m[19] = metrics.close_btn.y;
		out_m[20] = metrics.close_btn.w;
		out_m[21] = metrics.close_btn.h;
	}
	0
}

// ---------------------------------------------------------------------------
// 2. dwm_api exports: CDesktopManager, attributes, composition, extend, DefWindowProc
// ---------------------------------------------------------------------------

/// Creates a `CDesktopManager` for the given `edition` (`0`=Vista, `1`=Win7, `2`=Win81,
/// `3`=Win10, `4`=Win11) and desktop viewport `(width, height)`.
#[unsafe(no_mangle)]
pub extern "C" fn hot_dwm_api_create(edition: u32, width: i32, height: i32) -> *mut CDesktopManager {
	let dm = CDesktopManager::new(
		parse_dwm_edition(edition),
		DwmRect::new(0, 0, width.max(1), height.max(1)),
	);
	Box::into_raw(Box::new(dm))
}

/// Frees a `CDesktopManager` previously created by `hot_dwm_api_create`.
///
/// # Safety
/// `handle` must come from `hot_dwm_api_create` and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_api_destroy(handle: *mut CDesktopManager) {
	if !handle.is_null() {
		unsafe { drop(Box::from_raw(handle)) };
	}
}

fn with_dwm_mut<R>(handle: *mut CDesktopManager, f: impl FnOnce(&mut CDesktopManager) -> R) -> R {
	if handle.is_null() {
		DEFAULT_DWM.with(|cell| f(&mut cell.borrow_mut()))
	} else {
		f(unsafe { &mut *handle })
	}
}

fn with_dwm_ref<R>(handle: *const CDesktopManager, f: impl FnOnce(&CDesktopManager) -> R) -> R {
	if handle.is_null() {
		DEFAULT_DWM.with(|cell| f(&cell.borrow()))
	} else {
		f(unsafe { &*handle })
	}
}

/// Registers (or updates) a top-level window in `CDesktopManager`.
/// Passing `handle == null` operates on the default singleton `CDesktopManager`.
/// Returns `0` (`S_OK`) on success or `-1` if `hwnd == 0`.
///
/// # Safety
/// `handle` must be null or a valid `CDesktopManager` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_api_register_window(
	handle: *mut CDesktopManager,
	hwnd: u64,
	x: i32,
	y: i32,
	w: i32,
	h: i32,
	z_order: i32,
) -> i32 {
	if hwnd == 0 {
		return -1;
	}
	with_dwm_mut(handle, |dm| {
		dm.register_window(hwnd, DwmRect::new(x, y, w.max(0), h.max(0)), z_order);
	});
	0
}

/// Calls `dwmapi!DwmEnableComposition(action)` (`0` = disable, `1` = enable) and returns `HRESULT`.
///
/// # Safety
/// `handle` must be null or a valid `CDesktopManager` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_api_enable_composition(
	handle: *mut CDesktopManager,
	action: u32,
) -> i32 {
	with_dwm_mut(handle, |dm| DwmEnableComposition(dm, action))
}

/// Calls `dwmapi!DwmIsCompositionEnabled`.
/// Returns `1` if composition is enabled, `0` if disabled.
///
/// # Safety
/// `handle` must be null or a valid `CDesktopManager` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_is_composition_enabled(handle: *const CDesktopManager) -> i32 {
	with_dwm_ref(handle, |dm| {
		let mut enabled = false;
		let hr = DwmIsCompositionEnabled(dm, &mut enabled);
		if hr < 0 {
			-1
		} else if enabled {
			1
		} else {
			0
		}
	})
}

/// Calls `dwmapi!DwmExtendFrameIntoClientArea` with `(left, right, top, bottom)` margins
/// (`-1, -1, -1, -1` enables sheet-of-glass). Returns Win32 `HRESULT`.
///
/// # Safety
/// `handle` must be null or a valid `CDesktopManager` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_extend_frame(
	handle: *mut CDesktopManager,
	hwnd: u64,
	left: i32,
	right: i32,
	top: i32,
	bottom: i32,
) -> i32 {
	let margins = MARGINS::new(left, right, top, bottom);
	with_dwm_mut(handle, |dm| DwmExtendFrameIntoClientArea(dm, hwnd, &margins))
}

/// Calls `dwmapi!DwmSetWindowAttribute` for `(hwnd, attr)`.
/// `val_kind`: `0` = Bool (`val_u32 != 0`), `1` = U32, `2` = Color (`COLORREF`).
/// Returns Win32 `HRESULT` (`0` = `S_OK`, negative on error).
///
/// # Safety
/// `handle` must be null or a valid `CDesktopManager` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_set_attr(
	handle: *mut CDesktopManager,
	hwnd: u64,
	attr: u32,
	val_kind: u32,
	val_u32: u32,
) -> i32 {
	let val = match val_kind {
		0 => DwmAttrValue::Bool(val_u32 != 0),
		1 => DwmAttrValue::U32(val_u32),
		2 => DwmAttrValue::Color(val_u32),
		_ => return E_INVALIDARG,
	};
	with_dwm_mut(handle, |dm| DwmSetWindowAttribute(dm, hwnd, attr, val))
}

/// Calls `dwmapi!DwmGetWindowAttribute` for `(hwnd, attr)`.
///
/// On `S_OK` (`0`), writes 5 `i32`s to `out_buf`: `[kind, v0, v1, v2, v3]`:
/// - `kind = 0` (Bool): `v0 = 0 | 1`
/// - `kind = 1` (U32): `v0 = value as i32`
/// - `kind = 2` (Rect): `v0 = left, v1 = top, v2 = right, v3 = bottom`
/// - `kind = 3` (Color): `v0 = colorref as i32`
///
/// Returns Win32 `HRESULT` (`0` = `S_OK`, negative on error).
///
/// # Safety
/// `handle` must be null or a valid `CDesktopManager` pointer.
/// `out_buf` must be non-null and valid for 5 writable `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_get_attr(
	handle: *const CDesktopManager,
	hwnd: u64,
	attr: u32,
	out_buf: *mut i32,
) -> i32 {
	if out_buf.is_null() {
		return E_INVALIDARG;
	}
	let res = with_dwm_ref(handle, |dm| DwmGetWindowAttribute(dm, hwnd, attr));
	match res {
		Ok(val) => {
			let out = unsafe { std::slice::from_raw_parts_mut(out_buf, 5) };
			out.fill(0);
			match val {
				DwmAttrValue::Bool(b) => {
					out[0] = 0;
					out[1] = i32::from(b);
				}
				DwmAttrValue::U32(u) => {
					out[0] = 1;
					out[1] = u as i32;
				}
				DwmAttrValue::Rect(r) => {
					out[0] = 2;
					out[1] = r.left;
					out[2] = r.top;
					out[3] = r.right;
					out[4] = r.bottom;
				}
				DwmAttrValue::Color(c) => {
					out[0] = 3;
					out[1] = c as i32;
				}
			}
			0
		}
		Err(hr) => hr,
	}
}

/// Calls `dwmapi!DwmDefWindowProc(hwnd, msg, wparam, lparam, &mut lresult)`.
/// Writes `lresult as i32` to `out_lresult` (if non-null).
/// Returns `1` if DWM handled the message, `0` otherwise.
///
/// # Safety
/// `handle` must be null or a valid `CDesktopManager` pointer.
/// If `out_lresult` is non-null, it must be valid for 1 writable `i32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dwm_def_window_proc(
	handle: *mut CDesktopManager,
	hwnd: u64,
	msg: u32,
	wparam: u32,
	lparam: i32,
	out_lresult: *mut i32,
) -> i32 {
	let mut lres: LRESULT = 0;
	let handled = with_dwm_mut(handle, |dm| {
		DwmDefWindowProc(dm, hwnd, msg, wparam as WPARAM, lparam as LPARAM, &mut lres)
	});
	if !out_lresult.is_null() {
		unsafe { *out_lresult = lres as i32 };
	}
	i32::from(handled)
}

// ---------------------------------------------------------------------------
// 3. explorer_hot & explorer_classic exports
// ---------------------------------------------------------------------------

/// Combined Explorer shell session backed by `vibe_win::explorer_hot::ExplorerHotShell`
/// (Win7/8.1/10/11) and `vibe_win::explorer_classic::ClassicExplorerHost`
/// (Win3.1/95/98/ME/NT4/2000/XP + `SHAppBarMessage`).
pub struct HotExplorerSession {
	pub is_classic: bool,
	pub hot: ExplorerHotShell,
	pub classic: ClassicExplorerHost,
}

impl HotExplorerSession {
	pub fn new(edition_code: u32, screen_w: i32, screen_h: i32, dpi: u32) -> Self {
		let w = screen_w.max(320);
		let h = screen_h.max(240);
		let d = dpi.max(96);
		match edition_code {
			0..=6 => {
				let classic_ed = match edition_code {
					0 => ClassicExplorerEdition::Win31Progman,
					1 => ClassicExplorerEdition::Win95,
					2 => ClassicExplorerEdition::Win98,
					3 => ClassicExplorerEdition::WinMe,
					4 => ClassicExplorerEdition::WinNt4,
					5 => ClassicExplorerEdition::Win2000,
					_ => ClassicExplorerEdition::WinXpLuna,
				};
				let classic = ClassicExplorerHost::new(classic_ed, w, h);
				let hot = ExplorerHotShell::new(ExplorerEdition::Win7, w, h, d);
				Self {
					is_classic: true,
					hot,
					classic,
				}
			}
			_ => {
				let hot_ed = match edition_code {
					7 => ExplorerEdition::Win7,
					8 => ExplorerEdition::Win81,
					10 => ExplorerEdition::Win11,
					_ => ExplorerEdition::Win10,
				};
				let hot = ExplorerHotShell::new(hot_ed, w, h, d);
				let mut classic = ClassicExplorerHost::new(ClassicExplorerEdition::WinXpLuna, w, h);
				let tray_hwnd = hot.tray.nodes.first().map(|n| n.hwnd).unwrap_or(0x0001_0010);
				classic.appbars =
					AppBarManager::new(w, h, tray_hwnd, ABE_BOTTOM, hot.tray.taskbar_height());
				Self {
					is_classic: false,
					hot,
					classic,
				}
			}
		}
	}
}

fn with_explorer_mut<R>(
	handle: *mut HotExplorerSession,
	f: impl FnOnce(&mut HotExplorerSession) -> R,
) -> R {
	if handle.is_null() {
		DEFAULT_EXPLORER.with(|cell| f(&mut cell.borrow_mut()))
	} else {
		f(unsafe { &mut *handle })
	}
}

/// Creates a `HotExplorerSession` for `edition`:
/// `0`=Win31Progman, `1`=Win95, `2`=Win98, `3`=WinMe, `4`=WinNt4, `5`=Win2000,
/// `6`=WinXpLuna, `7`=Win7, `8`=Win81, `9`=Win10, `10`=Win11.
#[unsafe(no_mangle)]
pub extern "C" fn hot_explorer_create(
	edition: u32,
	screen_w: i32,
	screen_h: i32,
	dpi: u32,
) -> *mut HotExplorerSession {
	Box::into_raw(Box::new(HotExplorerSession::new(
		edition, screen_w, screen_h, dpi,
	)))
}

/// Frees a `HotExplorerSession` previously created by `hot_explorer_create`.
///
/// # Safety
/// `handle` must come from `hot_explorer_create` and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_explorer_destroy(handle: *mut HotExplorerSession) {
	if !handle.is_null() {
		unsafe { drop(Box::from_raw(handle)) };
	}
}

/// Dispatches a `SHELLHOOK` event (`HSHELL_WINDOWCREATED`, `HSHELL_WINDOWACTIVATED`,
/// `HSHELL_WINDOWDESTROYED`, `HSHELL_FLASH`, etc.) to `ShellTrayHost::handle_shellhook`.
/// Returns `1` if a dirty rect was added, `0` if handled with no redraw, or `-1` on error.
///
/// # Safety
/// `handle` must be null or a valid `HotExplorerSession` pointer.
/// `title_ptr` must be valid for `title_len` UTF-8 bytes when `title_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_explorer_shellhook(
	handle: *mut HotExplorerSession,
	event: u32,
	hwnd: u64,
	title_ptr: *const u8,
	title_len: usize,
) -> i32 {
	let title = if title_len == 0 {
		None
	} else {
		match unsafe { str_from_raw(title_ptr, title_len) } {
			Ok(s) => Some(s),
			Err(()) => return -1,
		}
	};
	with_explorer_mut(handle, |sess| {
		let res = sess.hot.tray.handle_shellhook(event, hwnd, title);
		if !res.handled {
			0
		} else if res.dirty_rect_added {
			1
		} else {
			0
		}
	})
}

/// Performs O(1) taskbar hit-testing at screen coordinates `(x, y)` via
/// `vibe_win::explorer_hot::ShellTrayHost::hit_test`.
///
/// If `out_buf` is non-null, writes 4 `i32`s: `[target_kind, hwnd_lo, hwnd_hi, uid]`.
/// Returns `target_kind`:
/// - `0` = None
/// - `1` = StartButton
/// - `2` = TaskButton (`hwnd` in `hwnd_lo/hwnd_hi`)
/// - `3` = NotifyIcon (`owner_hwnd` in `hwnd_lo/hwnd_hi`, `uid` in `uid`)
/// - `4` = Clock
/// - `5` = ShowDesktop
/// - `6` = TrayBackground
///
/// # Safety
/// `handle` must be null or a valid `HotExplorerSession` pointer.
/// If `out_buf` is non-null, it must be valid for 4 writable `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_explorer_taskbar_hittest(
	handle: *mut HotExplorerSession,
	x: i32,
	y: i32,
	out_buf: *mut i32,
) -> i32 {
	let hit = with_explorer_mut(handle, |sess| sess.hot.tray.hit_test(x, y));
	let (kind, hwnd, uid): (i32, u64, u32) = match hit {
		TrayHitTarget::None => (0, 0, 0),
		TrayHitTarget::StartButton => (1, 0, 0),
		TrayHitTarget::TaskButton(h) => (2, h, 0),
		TrayHitTarget::NotifyIcon { owner_hwnd, uid } => (3, owner_hwnd, uid),
		TrayHitTarget::Clock => (4, 0, 0),
		TrayHitTarget::ShowDesktop => (5, 0, 0),
		TrayHitTarget::TrayBackground => (6, 0, 0),
	};
	if !out_buf.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_buf, 4) };
		out[0] = kind;
		out[1] = (hwnd & 0xFFFF_FFFF) as i32;
		out[2] = ((hwnd >> 32) & 0xFFFF_FFFF) as i32;
		out[3] = uid as i32;
	}
	kind
}

/// Dispatches `Shell_NotifyIcon` (`NIM_ADD`/`NIM_MODIFY`/`NIM_DELETE`/`NIM_SETFOCUS`/`NIM_SETVERSION`)
/// through `vibe_win::explorer_hot::ShellTrayHost::handle_copydata` (and `ClassicExplorerHost`
/// when in classic mode). Balloon-only `NIF_INFO` updates are suppressed with zero dirty rects.
///
/// If `out_buf` is non-null, writes 4 `i32`s:
/// `[handled, dirty_rect_added, icon_count, suppressed_balloons]`.
/// Returns `1` if handled, `0` if unhandled, `-1` on invalid UTF-8/pointers.
///
/// # Safety
/// `handle` must be null or a valid `HotExplorerSession` pointer.
/// All string pointers must be valid for their respective UTF-8 byte lengths when non-zero.
/// If `out_buf` is non-null, it must be valid for 4 writable `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_explorer_notify_icon(
	handle: *mut HotExplorerSession,
	message: u32,
	owner_hwnd: u64,
	uid: u32,
	flags: u32,
	callback_msg: u32,
	icon_handle: u64,
	tip_ptr: *const u8,
	tip_len: usize,
	info_title_ptr: *const u8,
	info_title_len: usize,
	info_text_ptr: *const u8,
	info_text_len: usize,
	out_buf: *mut i32,
) -> i32 {
	let Ok(tip) = (unsafe { str_from_raw(tip_ptr, tip_len) }) else {
		return -1;
	};
	let Ok(info_title) = (unsafe { str_from_raw(info_title_ptr, info_title_len) }) else {
		return -1;
	};
	let Ok(info_text) = (unsafe { str_from_raw(info_text_ptr, info_text_len) }) else {
		return -1;
	};

	let (handled, dirty, count, suppressed) = with_explorer_mut(handle, |sess| {
		if sess.is_classic {
			let before_suppressed = sess.classic.notify_icons.suppressed_balloon_count;
			let nid = NotifyIconDataW {
				hwnd: owner_hwnd,
				id: uid,
				flags,
				callback_message: callback_msg,
				icon: icon_handle,
				tip: tip.to_owned(),
				info_title: info_title.to_owned(),
				info: info_text.to_owned(),
				..NotifyIconDataW::default()
			};
			let ok = sess.classic.shell_notify_icon_w(message, &nid) != 0;
			let suppressed_now = sess.classic.notify_icons.suppressed_balloon_count;
			let balloon_only = (flags & vibe_win::explorer_hot::NIF_INFO) != 0
				&& (flags & !vibe_win::explorer_hot::NIF_INFO) == 0;
			let dirty_added = ok && !(balloon_only && suppressed_now > before_suppressed);
			(
				ok,
				dirty_added,
				sess.classic.notify_icons.icons.len() as i32,
				suppressed_now as i32,
			)
		} else {
			let mut data = ShellTrayData::notify_icon(message, owner_hwnd, uid, flags);
			data.callback_message = callback_msg;
			data.icon_handle = icon_handle;
			data.tip = tip.to_owned();
			data.info_title = info_title.to_owned();
			data.info_text = info_text.to_owned();
			let res = sess.hot.tray.handle_copydata(&data);
			(
				res.handled,
				res.dirty_rect_added,
				sess.hot.tray.notify_icons.len() as i32,
				sess.hot.tray.metrics.suppressed_balloons as i32,
			)
		}
	});

	if !out_buf.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_buf, 4) };
		out[0] = i32::from(handled);
		out[1] = i32::from(dirty);
		out[2] = count;
		out[3] = suppressed;
	}
	i32::from(handled)
}

/// Dispatches Win32 `SHAppBarMessage` (`ABM_*`) via `vibe_win::explorer_classic::AppBarManager`.
///
/// - `rect_inout` (optional, 4 `i32`s: `[left, top, right, bottom]`): input `rc`, updated in place
///   with the returned `AppBarData.rc`.
/// - `work_area_out` (optional, 4 `i32`s: `[left, top, right, bottom]`): receives the updated
///   desktop workarea.
///
/// Returns the `SHAppBarMessage` `UINT_PTR` return value as `i32`.
///
/// # Safety
/// `handle` must be null or a valid `HotExplorerSession` pointer.
/// If `rect_inout` or `work_area_out` is non-null, each must be valid for 4 `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_explorer_appbar_msg(
	handle: *mut HotExplorerSession,
	message: u32,
	hwnd: u64,
	callback_msg: u32,
	edge: u32,
	lparam: i32,
	rect_inout: *mut i32,
	work_area_out: *mut i32,
) -> i32 {
	let mut data = AppBarData {
		cb_size: AppBarData::STRUCT_SIZE,
		hwnd,
		callback_message: callback_msg,
		edge,
		rc: if !rect_inout.is_null() {
			let r = unsafe { std::slice::from_raw_parts(rect_inout, 4) };
			vibe_win::explorer_classic::Rect::new(r[0], r[1], r[2], r[3])
		} else {
			vibe_win::explorer_classic::Rect::default()
		},
		lparam: lparam as isize,
	};

	let (ret, work) = with_explorer_mut(handle, |sess| {
		let r = sess.classic.sh_app_bar_message(message, &mut data);
		(r as i32, sess.classic.work_area())
	});

	if !rect_inout.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(rect_inout, 4) };
		out[0] = data.rc.left;
		out[1] = data.rc.top;
		out[2] = data.rc.right;
		out[3] = data.rc.bottom;
	}
	if !work_area_out.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(work_area_out, 4) };
		out[0] = work.left;
		out[1] = work.top;
		out[2] = work.right;
		out[3] = work.bottom;
	}
	ret
}

/// Toggles the Start menu instantaneously with zero animation loops via
/// `StartHotController::toggle` (or `ClassicExplorerHost::toggle_start_menu` for classic editions).
///
/// If `out_buf` is non-null, writes 6 `i32`s:
/// `[is_open, popup_left, popup_top, popup_right, popup_bottom, animation_frames_elided]`.
/// Returns `1` if the Start menu is now open, `0` if closed.
///
/// # Safety
/// `handle` must be null or a valid `HotExplorerSession` pointer.
/// If `out_buf` is non-null, it must be valid for 6 writable `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_explorer_start_toggle(
	handle: *mut HotExplorerSession,
	out_buf: *mut i32,
) -> i32 {
	let (is_open, popup, elided) = with_explorer_mut(handle, |sess| {
		if sess.is_classic {
			let open = sess.classic.toggle_start_menu();
			let rc = sess.hot.start.popup_rect;
			(open, rc, 0i32)
		} else {
			sess.hot.start.toggle();
			let open = sess.hot.start.visibility != StartVisibility::Closed;
			(
				open,
				sess.hot.start.popup_rect,
				sess.hot.start.metrics.animation_frames_elided as i32,
			)
		}
	});
	if !out_buf.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_buf, 6) };
		out[0] = i32::from(is_open);
		out[1] = popup.left;
		out[2] = popup.top;
		out[3] = popup.right;
		out[4] = popup.bottom;
		out[5] = elided;
	}
	i32::from(is_open)
}

#[cfg(test)]
mod tests {
	use super::*;
	use vibe_win::dwm_api::{
		DWM_EC_DISABLECOMPOSITION, DWM_EC_ENABLECOMPOSITION, DWM_SYSTEMBACKDROP_TYPE,
		DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE,
		HTCLOSE, WM_NCHITTEST, make_lparam,
	};
	use vibe_win::dwm_exact::aero_blur::Rgba8;
	use vibe_win::explorer_classic::{ABE_RIGHT, ABM_GETTASKBARPOS, ABM_NEW, ABM_SETPOS};
	use vibe_win::explorer_hot::{
		HSHELL_WINDOWCREATED, NIF_ICON, NIF_INFO, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY,
	};

	#[test]
	fn blur_3pass_dirty_matches_full_surface() {
		let src = Surface::win7_harmony_wallpaper(64, 48);
		let mut full = vec![0u8; src.pixels.len()];
		let mut tiled = vec![0u8; src.pixels.len()];

		unsafe {
			assert_eq!(
				hot_dwm_blur_3pass_dirty(
					src.pixels.as_ptr(),
					full.as_mut_ptr(),
					64,
					48,
					0,
					0,
					64,
					48,
					5.0
				),
				0
			);
			for (dx, dy) in [(0, 0), (32, 0), (0, 24), (32, 24)] {
				assert_eq!(
					hot_dwm_blur_3pass_dirty(
						src.pixels.as_ptr(),
						tiled.as_mut_ptr(),
						64,
						48,
						dx,
						dy,
						32,
						24,
						5.0
					),
					0
				);
			}
		}
		assert_eq!(full, tiled);
	}

	#[test]
	fn render_frame_win7_aero_and_win11_mica() {
		let bg = Surface::new(320, 220, Rgba8::new(32, 80, 140, 255));
		let mut out = bg.pixels.clone();
		let mut metrics = [0i32; 22];

		unsafe {
			// Win7 Aero active with Close hovered (btn_states: close=1 << 4 = 16).
			assert_eq!(
				hot_dwm_render_frame(
					0,
					bg.pixels.as_ptr(),
					out.as_mut_ptr(),
					320,
					220,
					20,
					20,
					260,
					160,
					0b11001, // active | has_min | has_max
					1 << 4,  // close hover
					120,
					0,
					0,
					0,
					0,
					metrics.as_mut_ptr(),
				),
				0
			);
		}
		assert_eq!(metrics[0], 7); // corner_radius_top
		assert_eq!(metrics[20], 49); // close_btn.w
		assert_eq!(metrics[21], 20); // close_btn.h

		// Win11 Mica dark mode with Close hovered.
		let mut out_mica = bg.pixels.clone();
		unsafe {
			assert_eq!(
				hot_dwm_render_frame(
					2,
					bg.pixels.as_ptr(),
					out_mica.as_mut_ptr(),
					320,
					220,
					20,
					20,
					260,
					160,
					0b11101, // active | dark_mode | has_min | has_max
					1 << 4,  // close hover
					120,
					0,
					0,
					0,
					0,
					metrics.as_mut_ptr(),
				),
				0
			);
		}
		assert_eq!(metrics[0], 8);
		assert_eq!(metrics[20], 46);
		assert_eq!(metrics[21], 32);
	}

	#[test]
	fn dwm_api_attrs_composition_extend_and_def_window_proc() {
		let dm = hot_dwm_api_create(1, 1920, 1080); // Win7
		assert!(!dm.is_null());
		unsafe {
			assert_eq!(hot_dwm_is_composition_enabled(dm), 1);
			assert_eq!(hot_dwm_api_register_window(dm, 0x1001, 100, 80, 640, 480, 10), 0);
			assert_eq!(hot_dwm_extend_frame(dm, 0x1001, -1, -1, -1, -1), 0);

			// Set/get dark mode and backdrop type.
			assert_eq!(
				hot_dwm_set_attr(dm, 0x1001, DWMWA_USE_IMMERSIVE_DARK_MODE, 0, 1),
				0
			);
			assert_eq!(
				hot_dwm_set_attr(
					dm,
					0x1001,
					DWMWA_SYSTEMBACKDROP_TYPE,
					1,
					DWM_SYSTEMBACKDROP_TYPE::DWMSBT_MAINWINDOW as u32
				),
				0
			);

			let mut out = [0i32; 5];
			assert_eq!(
				hot_dwm_get_attr(dm, 0x1001, DWMWA_USE_IMMERSIVE_DARK_MODE, out.as_mut_ptr()),
				0
			);
			assert_eq!(out[0], 0); // Bool
			assert_eq!(out[1], 1);

			assert_eq!(
				hot_dwm_get_attr(dm, 0x1001, DWMWA_SYSTEMBACKDROP_TYPE, out.as_mut_ptr()),
				0
			);
			assert_eq!(out[0], 1); // U32
			assert_eq!(out[1], 2);

			assert_eq!(
				hot_dwm_get_attr(dm, 0x1001, DWMWA_EXTENDED_FRAME_BOUNDS, out.as_mut_ptr()),
				0
			);
			assert_eq!(out[0], 2); // Rect
			assert_eq!(&out[1..5], &[100, 80, 740, 560]);

			// Hit-test Win7 Close button via DwmDefWindowProc.
			// Bounds x=100..740, y=80..560, right_inset=7, close_w=49 => close x in 684..733, y in 81..101.
			let lp = make_lparam(700, 90) as i32;
			let mut lres = 0i32;
			assert_eq!(
				hot_dwm_def_window_proc(dm, 0x1001, WM_NCHITTEST, 0, lp, &mut lres),
				1
			);
			assert_eq!(lres, HTCLOSE as i32);

			// Toggle composition off and back on.
			assert_eq!(hot_dwm_api_enable_composition(dm, DWM_EC_DISABLECOMPOSITION), 0);
			assert_eq!(hot_dwm_is_composition_enabled(dm), 0);
			assert_eq!(hot_dwm_api_enable_composition(dm, DWM_EC_ENABLECOMPOSITION), 0);
			assert_eq!(hot_dwm_is_composition_enabled(dm), 1);

			hot_dwm_api_destroy(dm);
		}
	}

	#[test]
	fn explorer_hittest_notify_icon_appbar_and_start_toggle() {
		let sess = hot_explorer_create(9, 1920, 1080, 96); // Win10
		assert!(!sess.is_null());
		unsafe {
			// Register a taskbar window via SHELLHOOK.
			let title = b"Notepad";
			assert_eq!(
				hot_explorer_shellhook(sess, HSHELL_WINDOWCREATED, 0x2001, title.as_ptr(), title.len()),
				1
			);

			// Hit-test Start button at (10, 1060).
			let mut hit = [0i32; 4];
			assert_eq!(hot_explorer_taskbar_hittest(sess, 10, 1060, hit.as_mut_ptr()), 1);
			assert_eq!(hit[0], 1);

			// Hit-test Show Desktop sliver at far right (1918, 1060).
			assert_eq!(hot_explorer_taskbar_hittest(sess, 1918, 1060, hit.as_mut_ptr()), 5);

			// NotifyIcon ADD, NIF_INFO balloon suppression, DELETE.
			let tip = b"Network";
			let mut nout = [0i32; 4];
			assert_eq!(
				hot_explorer_notify_icon(
					sess,
					NIM_ADD,
					0x3001,
					1,
					NIF_ICON | NIF_TIP,
					0,
					0xAA,
					tip.as_ptr(),
					tip.len(),
					std::ptr::null(),
					0,
					std::ptr::null(),
					0,
					nout.as_mut_ptr(),
				),
				1
			);
			assert_eq!(nout, [1, 1, 1, 0]);

			let btitle = b"Update";
			let btext = b"Noisy balloon";
			assert_eq!(
				hot_explorer_notify_icon(
					sess,
					NIM_MODIFY,
					0x3001,
					1,
					NIF_INFO,
					0,
					0,
					std::ptr::null(),
					0,
					btitle.as_ptr(),
					btitle.len(),
					btext.as_ptr(),
					btext.len(),
					nout.as_mut_ptr(),
				),
				1
			);
			assert_eq!(nout[0], 1); // handled
			assert_eq!(nout[1], 0); // zero dirty rects
			assert_eq!(nout[3], 1); // suppressed_balloons == 1

			assert_eq!(
				hot_explorer_notify_icon(
					sess,
					NIM_DELETE,
					0x3001,
					1,
					0,
					0,
					0,
					std::ptr::null(),
					0,
					std::ptr::null(),
					0,
					std::ptr::null(),
					0,
					nout.as_mut_ptr(),
				),
				1
			);
			assert_eq!(nout[2], 0);

			// SHAppBarMessage: ABM_GETTASKBARPOS and docking a right AppBar.
			let mut rc = [0i32; 4];
			let mut work = [0i32; 4];
			assert_eq!(
				hot_explorer_appbar_msg(
					sess,
					ABM_GETTASKBARPOS,
					0,
					0,
					0,
					0,
					rc.as_mut_ptr(),
					work.as_mut_ptr(),
				),
				1
			);
			assert_eq!(rc, [0, 1040, 1920, 1080]);
			assert_eq!(work, [0, 0, 1920, 1040]);

			let mut bar_rc = [1856, 0, 1920, 1080];
			assert_eq!(
				hot_explorer_appbar_msg(
					sess,
					ABM_NEW,
					0x5001,
					0x401,
					ABE_RIGHT,
					0,
					bar_rc.as_mut_ptr(),
					work.as_mut_ptr(),
				),
				1
			);
			assert_eq!(
				hot_explorer_appbar_msg(
					sess,
					ABM_SETPOS,
					0x5001,
					0x401,
					ABE_RIGHT,
					0,
					bar_rc.as_mut_ptr(),
					work.as_mut_ptr(),
				),
				1
			);
			assert_eq!(work, [0, 0, 1856, 1040]);

			// Instant Start menu toggle.
			let mut sout = [0i32; 6];
			assert_eq!(hot_explorer_start_toggle(sess, sout.as_mut_ptr()), 1);
			assert_eq!(sout[0], 1);
			assert!(sout[5] > 0); // animation frames elided
			assert_eq!(hot_explorer_start_toggle(sess, sout.as_mut_ptr()), 0);
			assert_eq!(sout[0], 0);

			hot_explorer_destroy(sess);
		}
	}
}
