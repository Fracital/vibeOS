//! The plain C ABI the wasm32 module exports to src/nt/vibePe.ts. No wasm-bindgen: the
//! boundary is five functions over linear memory, so the module needs no JS glue.
//!
//!   vibe_pe_alloc(len) -> ptr          buffer for the caller to copy file bytes into
//!   vibe_pe_free(ptr, len)
//!   vibe_pe_detect(ptr, len) -> u32    0 unknown, 1 mz, 2 ne, 3 le, 4 lx, 5 pe
//!   vibe_pe_parse(ptr, len, flags) -> u32
//!   vibe_pe_decode_resource(ptr, len, type_id, name_id, ne) -> u32
//!   vibe_pe_result_ptr() -> ptr        the JSON text of the last parse or decode
//!
//! parse and decode return the byte length of the UTF-8 (pure ASCII) JSON result, which
//! stays valid until the next call. Parse flags select directories (see [`flags`]).

use crate::json::{self, JsonOptions, Writer};
use crate::pe::ParseOptions;
use crate::resource::{self, Layout};
use crate::Format;

pub mod flags {
	pub const IMPORTS: u32 = 1 << 0;
	pub const EXPORTS: u32 = 1 << 1;
	pub const RELOCATIONS: u32 = 1 << 2;
	pub const TLS: u32 = 1 << 3;
	pub const LOAD_CONFIG: u32 = 1 << 4;
	pub const EXCEPTIONS: u32 = 1 << 5;
	pub const UNWIND: u32 = 1 << 6;
	pub const DEBUG: u32 = 1 << 7;
	pub const CLR: u32 = 1 << 8;
	pub const RESOURCES: u32 = 1 << 9;
	pub const SECURITY: u32 = 1 << 10;
	pub const RICH: u32 = 1 << 11;
	/// Embed the typed decoding of every resource leaf.
	pub const DECODE_RESOURCES: u32 = 1 << 16;
	/// Emit NE segment relocation records.
	pub const NE_RELOCATIONS: u32 = 1 << 17;
}

pub fn options_from_flags(f: u32) -> JsonOptions {
	let on = |bit: u32| f & bit != 0;
	JsonOptions {
		pe: ParseOptions {
			imports: on(flags::IMPORTS),
			exports: on(flags::EXPORTS),
			relocations: on(flags::RELOCATIONS),
			tls: on(flags::TLS),
			load_config: on(flags::LOAD_CONFIG),
			exceptions: on(flags::EXCEPTIONS),
			unwind: on(flags::UNWIND),
			debug: on(flags::DEBUG),
			clr: on(flags::CLR),
			resources: on(flags::RESOURCES),
			security: on(flags::SECURITY),
			rich: on(flags::RICH),
		},
		decode_resources: on(flags::DECODE_RESOURCES),
		ne_relocations: on(flags::NE_RELOCATIONS),
	}
}

pub fn format_code(f: Format) -> u32 {
	match f {
		Format::Unknown => 0,
		Format::Mz => 1,
		Format::Ne => 2,
		Format::Le => 3,
		Format::Lx => 4,
		Format::Pe => 5,
	}
}

/// JSON for one resource leaf's bytes, or `null` when the type has no decoder.
pub fn decode_resource_json(data: &[u8], type_id: u32, name_id: Option<u32>, layout: Layout) -> String {
	match resource::decode(type_id, name_id, data, layout) {
		Some(d) => {
			let mut w = Writer::new();
			json::decoded_json(&mut w, &d);
			w.finish()
		}
		None => "null".to_string(),
	}
}

#[cfg(target_arch = "wasm32")]
mod abi {
	use super::*;
	use std::cell::RefCell;

	thread_local! {
		static RESULT: RefCell<String> = const { RefCell::new(String::new()) };
	}

	fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
		if ptr.is_null() || len == 0 {
			return &[];
		}
		// SAFETY: the caller passes a buffer it got from vibe_pe_alloc and filled
		unsafe { core::slice::from_raw_parts(ptr, len) }
	}

	fn store(s: String) -> u32 {
		let n = s.len() as u32;
		RESULT.with(|r| *r.borrow_mut() = s);
		n
	}

	#[unsafe(no_mangle)]
	pub extern "C" fn vibe_pe_alloc(len: usize) -> *mut u8 {
		let mut v = vec![0u8; len.max(1)];
		let p = v.as_mut_ptr();
		core::mem::forget(v);
		p
	}

	#[unsafe(no_mangle)]
	pub extern "C" fn vibe_pe_free(ptr: *mut u8, len: usize) {
		if ptr.is_null() {
			return;
		}
		// SAFETY: ptr and len come from vibe_pe_alloc, whose Vec had capacity len.max(1)
		unsafe { drop(Vec::from_raw_parts(ptr, len.max(1), len.max(1))) }
	}

	#[unsafe(no_mangle)]
	pub extern "C" fn vibe_pe_detect(ptr: *const u8, len: usize) -> u32 {
		format_code(crate::detect(input(ptr, len)))
	}

	#[unsafe(no_mangle)]
	pub extern "C" fn vibe_pe_parse(ptr: *const u8, len: usize, f: u32) -> u32 {
		store(json::image_to_json(input(ptr, len), &options_from_flags(f)))
	}

	#[unsafe(no_mangle)]
	pub extern "C" fn vibe_pe_decode_resource(ptr: *const u8, len: usize, type_id: u32, name_id: u32, ne: u32) -> u32 {
		let layout = if ne != 0 { Layout::Ne } else { Layout::Win32 };
		let name = if name_id == u32::MAX { None } else { Some(name_id) };
		store(decode_resource_json(input(ptr, len), type_id, name, layout))
	}

	#[unsafe(no_mangle)]
	pub extern "C" fn vibe_pe_result_ptr() -> *const u8 {
		RESULT.with(|r| r.borrow().as_ptr())
	}
}
