//! Direct-call costs of the core on a native host, the singleplayer fast path:
//!
//! ```text
//! cargo run --release -p vibe-mc-core --example bench
//! ```

use std::time::Instant;

use vibe_mc_core::{BlockPos, Game, GameConfig, Generator, LocalQueue, Output};

fn main() {
	let threads = std::thread::available_parallelism().map(|n| n.get() / 2).unwrap_or(4).clamp(1, 8);
	for gen_threads in [0, threads] {
		let t0 = Instant::now();
		let mut g = Game::new(GameConfig { generator: Generator::Hills, seed: 7, gen_threads, view_distance: 8, max_players: 8 });
		let q = LocalQueue::default();
		let id = g.join("Player".into(), 0, Vec::new(), Box::new(q.clone()));
		let mut loads = 0;
		while loads < 289 {
			g.tick();
			loads += q.drain().iter().filter(|e| matches!(e, Output::ChunkLoad(_))).count();
			if gen_threads > 0 {
				std::thread::yield_now();
			}
		}
		println!("{gen_threads} generator threads: 289 chunks (view distance 8) loaded {:.1} ms after Game::new", t0.elapsed().as_secs_f64() * 1e3);
		if gen_threads == 0 {
			let t = Instant::now();
			for x in 40..60 {
				for z in 40..60 {
					g.world.load_chunk(x, z);
				}
			}
			println!("fresh hills chunk on the calling thread: {:.3} ms each", t.elapsed().as_secs_f64() * 1e3 / 400.0);
			let top = g.world.top(0, 0);
			let n = 100_000;
			let t = Instant::now();
			for _ in 0..n {
				g.break_block(id, BlockPos::new(0, top - 1, 0));
				g.place_block(id, BlockPos::new(0, top - 2, 0), 1, false);
			}
			println!("break or place through Game: {:.3} us per call", t.elapsed().as_secs_f64() * 1e6 / (2 * n) as f64);
			let t = Instant::now();
			let mut sum = 0u64;
			for _ in 0..1000 {
				let s = g.world.get_chunk(0, 0).unwrap();
				sum += s.get(1, 1, 1) as u64;
			}
			println!("chunk snapshot fetch: {:.3} us each ({sum})", t.elapsed().as_secs_f64() * 1e6 / 1000.0);
		}
	}
}
