// Threaded wasm32 check for vibe_dev::pool: rayon's pool on node worker_threads over one
// shared memory, rendering 1920x1080x32 SVGA frames through vibe_dev::raster.
use std::alloc::{Layout, alloc};
use vibe_dev::svga::{DISPI_DATA_PORT, DISPI_INDEX_PORT, Svga};

#[link(wasm_import_module = "env")]
unsafe extern "C" {
	fn vibe_spawn_worker(handle: u32);
}

extern "C" fn spawn(h: u32) {
	unsafe { vibe_spawn_worker(h) }
}

#[unsafe(no_mangle)]
pub extern "C" fn vd_alloc(size: u32, align: u32) -> u32 {
	unsafe { alloc(Layout::from_size_align(size as usize, align.max(1) as usize).unwrap()) as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn vd_pool_init(threads: u32) -> i32 {
	match vibe_dev::pool::init_wasm(threads as usize, spawn) {
		Ok(()) => 0,
		Err(_) => -1,
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn vd_worker(handle: u32) {
	unsafe { vibe_dev::pool::worker_entry(handle) }
}

#[unsafe(no_mangle)]
pub extern "C" fn vd_threads() -> u32 {
	vibe_dev::pool::threads() as u32
}

static mut SVGA: Option<Svga> = None;
static mut FRAME: Vec<u32> = Vec::new();

#[unsafe(no_mangle)]
pub extern "C" fn vd_setup() {
	let mut s = Svga::new(16 << 20);
	for (i, v) in [(4u32, 0u32), (1, 1920), (2, 1080), (3, 32), (4, 0x41)] {
		s.io_write(DISPI_INDEX_PORT, 2, i);
		s.io_write(DISPI_DATA_PORT, 2, v);
	}
	for (i, b) in s.vram.iter_mut().enumerate() {
		*b = ((i as u32).wrapping_mul(2_654_435_761) >> 7) as u8;
	}
	unsafe { SVGA = Some(s) };
}

/// Renders `n` full frames and returns an FNV hash of the last one.
#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn vd_render(n: u32) -> u32 {
	unsafe {
		let s = SVGA.as_mut().unwrap();
		for _ in 0..n {
			s.render(&mut FRAME);
		}
		let mut h = 0x811C_9DC5u32;
		for p in FRAME.iter() {
			h = (h ^ *p).wrapping_mul(0x0100_0193);
		}
		h
	}
}
