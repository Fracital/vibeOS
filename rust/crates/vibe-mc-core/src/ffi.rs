//! C ABI over `Game` for clients that are not Rust: the Web Worker that loads the wasm32 build
//! (no wasm-bindgen: plain exports and linear memory) and native hosts. One game per handle; a
//! handle is used from one thread at a time.
//!
//! Chunk blocks are copied out as 65,536 little-endian u16 block states, index
//! `y << 8 | z << 4 | x`, the layout a renderer uploads as it is.

use crate::game::{Game, GameConfig, LocalQueue, Output};
use crate::generate::Generator;
use crate::types::BlockPos;

pub struct Handle {
	game: Game,
	local: Option<(i32, LocalQueue)>,
}

/// Allocates `len` bytes in the module's memory for the host to fill or read.
#[unsafe(no_mangle)]
pub extern "C" fn vmc_alloc(len: usize) -> *mut u8 {
	let mut v = Vec::<u8>::with_capacity(len.max(1));
	let p = v.as_mut_ptr();
	std::mem::forget(v);
	p
}

/// # Safety
/// `ptr` and `len` must come from one `vmc_alloc` call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vmc_free(ptr: *mut u8, len: usize) {
	drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
}

/// `generator` 0 is flat, 1 is hills. Chunks generate on the calling thread.
#[unsafe(no_mangle)]
pub extern "C" fn vmc_new(generator: u32, seed: i64, view_distance: i32) -> *mut Handle {
	let generator = if generator == 1 { Generator::Hills } else { Generator::Flat };
	let game = Game::new(GameConfig { generator, seed, gen_threads: 0, view_distance, max_players: 8 });
	Box::into_raw(Box::new(Handle { game, local: None }))
}

/// # Safety
/// `h` must come from `vmc_new` and not be used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vmc_destroy(h: *mut Handle) {
	drop(unsafe { Box::from_raw(h) });
}

fn handle<'a>(h: *mut Handle) -> &'a mut Handle {
	// the exports below are called with handles from vmc_new only
	unsafe { &mut *h }
}

/// Joins the local player and returns its entity id.
#[unsafe(no_mangle)]
pub extern "C" fn vmc_join_local(h: *mut Handle) -> i32 {
	let h = handle(h);
	let q = LocalQueue::default();
	let id = h.game.join("Player".into(), 0, Vec::new(), Box::new(q.clone()));
	h.local = Some((id, q));
	id
}

#[unsafe(no_mangle)]
pub extern "C" fn vmc_tick(h: *mut Handle) {
	handle(h).game.tick();
}

/// Copies the blocks of chunk (x, z) into `out` (65,536 u16), generating it if needed.
///
/// # Safety
/// `out` must point to 131,072 writable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vmc_chunk_blocks(h: *mut Handle, x: i32, z: i32, out: *mut u16) {
	let snap = handle(h).game.world.load_chunk(x, z);
	let out = unsafe { std::slice::from_raw_parts_mut(out, 65536) };
	for (sy, s) in snap.sections.iter().enumerate() {
		let dst = &mut out[sy * 4096..(sy + 1) * 4096];
		match s {
			Some(s) => dst.copy_from_slice(&s.blocks),
			None => dst.fill(0),
		}
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn vmc_get_block(h: *mut Handle, x: i32, y: i32, z: i32) -> u32 {
	handle(h).game.world.get_block(BlockPos::new(x, y, z)) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn vmc_break_block(h: *mut Handle, x: i32, y: i32, z: i32) {
	let h = handle(h);
	if let Some((id, _)) = h.local {
		h.game.break_block(id, BlockPos::new(x, y, z));
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn vmc_place_block(h: *mut Handle, x: i32, y: i32, z: i32, face: i32) {
	let h = handle(h);
	if let Some((id, _)) = h.local {
		h.game.place_block(id, BlockPos::new(x, y, z), face, false);
	}
}

/// Height of the highest block in column (x, z) plus one.
#[unsafe(no_mangle)]
pub extern "C" fn vmc_top(h: *mut Handle, x: i32, z: i32) -> i32 {
	handle(h).game.world.top(x, z)
}

/// Drains the local player's events and returns how many chunks they loaded, so a host that
/// renders from `vmc_chunk_blocks` knows when new terrain is in.
#[unsafe(no_mangle)]
pub extern "C" fn vmc_drain_chunk_loads(h: *mut Handle) -> u32 {
	let h = handle(h);
	match &h.local {
		Some((_, q)) => q.drain().iter().filter(|e| matches!(e, Output::ChunkLoad(_))).count() as u32,
		None => 0,
	}
}
