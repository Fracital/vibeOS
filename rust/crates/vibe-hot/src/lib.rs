//! Hot TypeScript paths moved to Rust, built as one small wasm32-unknown-unknown module
//! (public/vibedos-wasm/vibe-hot.wasm) with no imports and a plain C ABI over its linear
//! memory. src/dos/vibeHot.ts loads it; every caller keeps its TypeScript code as the fallback
//! when the module is missing, still loading, or switched off.
//!
//! Byte buffers cross the boundary through hot_alloc and hot_free. docs/HOT_TS_PROFILE.md has
//! the profiles that picked these functions.

use std::cell::RefCell;

pub mod audio;
pub mod brotli;
pub mod dib;
pub mod gdi;
pub mod gl;
pub mod io;
pub mod mip;
pub mod nt_exec;
pub mod shell_dwm;
pub mod ui_shell_fast;
pub mod win;

thread_local! {
	static RESULT_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

pub(crate) fn set_result(bytes: Vec<u8>) -> i32 {
	let len = bytes.len();
	if len > i32::MAX as usize {
		return -1;
	}
	RESULT_BUF.with(|buf| {
		*buf.borrow_mut() = bytes;
	});
	len as i32
}

/// Pointer to the byte buffer populated by the most recent hot_* call that returns a length.
#[unsafe(no_mangle)]
pub extern "C" fn hot_result_ptr() -> *const u8 {
	RESULT_BUF.with(|buf| buf.borrow().as_ptr())
}

/// Byte length of the buffer populated by the most recent hot_* call.
#[unsafe(no_mangle)]
pub extern "C" fn hot_result_len() -> usize {
	RESULT_BUF.with(|buf| buf.borrow().len())
}

/// A buffer of LEN bytes in linear memory for the caller to fill; release it with hot_free.
#[unsafe(no_mangle)]
pub extern "C" fn hot_alloc(len: usize) -> *mut u8 {
	let mut v = Vec::<u8>::with_capacity(len.max(1));
	let p = v.as_mut_ptr();
	std::mem::forget(v);
	p
}

/// Frees a buffer from hot_alloc. LEN must be the length it was allocated with.
///
/// # Safety
/// PTR must come from hot_alloc(LEN) and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_free(ptr: *mut u8, len: usize) {
	if ptr.is_null() {
		return;
	}
	unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) };
}

/// A 4-byte aligned buffer of LEN u32 pixels in linear memory; release with hot_free_u32.
#[unsafe(no_mangle)]
pub extern "C" fn hot_alloc_u32(len: usize) -> *mut u32 {
	let mut v = Vec::<u32>::with_capacity(len.max(1));
	let p = v.as_mut_ptr();
	std::mem::forget(v);
	p
}

/// Frees a u32 buffer from hot_alloc_u32. LEN must match the allocation length.
///
/// # Safety
/// PTR must come from hot_alloc_u32(LEN) and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_free_u32(ptr: *mut u32, len: usize) {
	if ptr.is_null() {
		return;
	}
	unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) };
}

/// A 4-byte aligned buffer of LEN f32 samples in linear memory; release with hot_free_f32.
#[unsafe(no_mangle)]
pub extern "C" fn hot_alloc_f32(len: usize) -> *mut f32 {
	let mut v = Vec::<f32>::with_capacity(len.max(1));
	let p = v.as_mut_ptr();
	std::mem::forget(v);
	p
}

/// Frees an f32 buffer from hot_alloc_f32. LEN must match the allocation length.
///
/// # Safety
/// PTR must come from hot_alloc_f32(LEN) and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_free_f32(ptr: *mut f32, len: usize) {
	if ptr.is_null() {
		return;
	}
	unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) };
}
