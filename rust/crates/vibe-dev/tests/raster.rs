//! Band-parallel frame conversion (src/raster.rs): every VGA and SVGA mode renders the same
//! bytes on one thread as on the whole pool, and the per-frame cost on both is printed for
//! the record (cargo test --release --test raster -- --nocapture).

use std::time::Instant;

use vibe_dev::svga::{DISPI_DATA_PORT, DISPI_INDEX_PORT, Svga};
use vibe_dev::vga::Vga;

fn fill(buf: &mut [u8], mul: u32, add: u32) {
	for (i, b) in buf.iter_mut().enumerate() {
		*b = ((i as u32).wrapping_mul(mul).wrapping_add(add) >> 3) as u8;
	}
}

fn svga(w: u32, h: u32, bpp: u32) -> Svga {
	let mut s = Svga::new(16 << 20);
	for (i, v) in [(4u32, 0u32), (1, w), (2, h), (3, bpp), (4, 0x41)] {
		s.io_write(DISPI_INDEX_PORT, 2, i);
		s.io_write(DISPI_DATA_PORT, 2, v);
	}
	fill(&mut s.vram, 2_654_435_761, 7);
	for i in 0..=255u8 {
		s.set_palette_entry(i, i, i.wrapping_mul(3), i ^ 0x5A);
	}
	s
}

fn vga(mode: u8) -> (Vga, Vec<u8>) {
	let mut ram = vec![0u8; 2 << 20];
	let mut v = Vga::new();
	v.set_mode(&mut ram, mode);
	fill(&mut ram[0xA0000..0xC0000], 40_503, 11);
	for (p, plane) in v.planes.iter_mut().enumerate() {
		fill(plane, 2_246_822_519 + p as u32, p as u32 * 17);
	}
	(v, ram)
}

fn pool(n: usize) -> rayon::ThreadPool {
	rayon::ThreadPoolBuilder::new().num_threads(n).build().unwrap()
}

/// Runs `f` on a 1-thread pool and on the default pool, checks equal frames, prints timings.
fn check(name: &str, mut f: impl FnMut(&mut Vec<u32>) -> (u32, u32) + Send) {
	let one = pool(1);
	let many = pool(std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(16));
	let (mut a, mut b) = (Vec::new(), Vec::new());
	let ra = one.install(|| f(&mut a));
	let rb = many.install(|| f(&mut b));
	assert_eq!(ra, rb, "{}: frame size", name);
	assert!(a == b, "{}: frames differ between 1 and {} threads", name, many.current_num_threads());
	let time = |p: &rayon::ThreadPool, out: &mut Vec<u32>, f: &mut (dyn FnMut(&mut Vec<u32>) -> (u32, u32) + Send)| {
		let iters = 20;
		let t = Instant::now();
		p.install(|| {
			for _ in 0..iters {
				f(out);
			}
		});
		t.elapsed().as_secs_f64() * 1e6 / iters as f64
	};
	let t1 = time(&one, &mut a, &mut f);
	let tn = time(&many, &mut b, &mut f);
	eprintln!("{:<28} {:>4}x{:<4} 1 thread {:>8.0} us   {} threads {:>8.0} us", name, ra.0, ra.1, t1, many.current_num_threads(), tn);
}

#[test]
fn svga_modes_match_across_thread_counts() {
	for (w, h, bpp) in [(1920, 1080, 32), (1024, 768, 32), (1024, 768, 24), (1024, 768, 16), (1024, 768, 15), (1024, 768, 8), (640, 480, 8), (320, 200, 8)] {
		let mut s = svga(w, h, bpp);
		check(&format!("svga {} bpp", bpp), |out| s.render(out));
	}
}

#[test]
fn vga_modes_match_across_thread_counts() {
	for (mode, name) in [(0x12u8, "vga 12h planar"), (0x10, "vga 10h planar"), (0x0D, "vga 0Dh planar"), (0x13, "vga 13h chained"), (0x04, "cga 04h"), (0x06, "cga 06h"), (0x03, "vga 03h text")] {
		let (mut v, ram) = vga(mode);
		check(name, |out| v.render(&ram, 0.0, out));
	}
	// mode X: 13h with chain-4 off (sequencer memory mode bit 3) and 240 lines
	let (mut v, mut ram) = vga(0x13);
	v.out8_ram(&ram, 0x3C4, 0x04);
	v.out8_ram(&ram, 0x3C5, 0x06);
	ram[0x449] = 0x13;
	check("vga mode X", |out| v.render(&ram, 0.0, out));
}

/// What the tile display pays at 1920x1080x32: hashing every tile of a fully dirty frame
/// from VRAM, and converting one 64x64 tile into the scratch buffer.
#[test]
fn svga_tile_costs() {
	let s = svga(1920, 1080, 32);
	let (tx, ty) = (1920u32.div_ceil(64), 1080u32.div_ceil(64));
	let t = Instant::now();
	let mut acc = 0u64;
	for y in 0..ty {
		for x in 0..tx {
			acc ^= s.rect_hash(x * 64, y * 64, 64.min(1920 - x * 64), 64.min(1080 - y * 64));
		}
	}
	let hash_us = t.elapsed().as_secs_f64() * 1e6;
	let mut px = vec![0u32; 64 * 64];
	let iters = 2000;
	let t = Instant::now();
	for i in 0..iters {
		s.convert_rect((i % tx) * 64, (i / tx % 16) * 64, 64, 64, &mut px);
	}
	let tile_us = t.elapsed().as_secs_f64() * 1e6 / iters as f64;
	eprintln!("1920x1080x32: hash all {} tiles {:.0} us, convert one 64x64 tile {:.2} us ({})", tx * ty, hash_us, tile_us, acc & 1);
}
