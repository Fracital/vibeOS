//! Chunks and the world that holds them. Sections are reference counted and copied on write, so
//! a snapshot of a chunk is 16 pointer copies: a singleplayer client reads blocks straight out of
//! the snapshot, and the protocol layer encodes one snapshot once however many players get it.

use std::any::Any;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, OnceLock};

use crate::generate::Generator;
use crate::types::{AIR, BlockPos};

#[derive(Clone)]
pub struct Section {
	pub blocks: [u16; 4096],
	pub non_air: u16,
}

pub fn section_index(x: i32, y: i32, z: i32) -> usize {
	(((y & 15) << 8) | ((z & 15) << 4) | (x & 15)) as usize
}

/// An immutable view of a chunk at one version.
pub struct ChunkSnapshot {
	pub x: i32,
	pub z: i32,
	pub sections: [Option<Arc<Section>>; 16],
	pub biomes: [u8; 256],
	pub version: u64,
	/// a slot for whoever turns the snapshot into something else (the protocol layer keeps its
	/// encoded Chunk Data here), filled at most once
	pub cache: OnceLock<Arc<dyn Any + Send + Sync>>,
}

impl ChunkSnapshot {
	pub fn get(&self, x: i32, y: i32, z: i32) -> u16 {
		if !(0..256).contains(&y) {
			return AIR;
		}
		match &self.sections[(y >> 4) as usize] {
			Some(s) => s.blocks[section_index(x, y, z)],
			None => AIR,
		}
	}
}

pub struct Chunk {
	pub x: i32,
	pub z: i32,
	pub sections: [Option<Arc<Section>>; 16],
	pub biomes: [u8; 256],
	pub version: u64,
	snapshot: Option<Arc<ChunkSnapshot>>,
}

impl Chunk {
	pub fn empty(x: i32, z: i32, biome: u8) -> Self {
		Chunk { x, z, sections: Default::default(), biomes: [biome; 256], version: 0, snapshot: None }
	}

	pub fn get(&self, x: i32, y: i32, z: i32) -> u16 {
		if !(0..256).contains(&y) {
			return AIR;
		}
		match &self.sections[(y >> 4) as usize] {
			Some(s) => s.blocks[section_index(x, y, z)],
			None => AIR,
		}
	}

	pub fn set(&mut self, x: i32, y: i32, z: i32, st: u16) {
		if !(0..256).contains(&y) {
			return;
		}
		let slot = &mut self.sections[(y >> 4) as usize];
		let i = section_index(x, y, z);
		let old = slot.as_ref().map_or(AIR, |s| s.blocks[i]);
		if old == st {
			return;
		}
		let s = Arc::make_mut(slot.get_or_insert_with(|| Arc::new(Section { blocks: [AIR; 4096], non_air: 0 })));
		s.blocks[i] = st;
		match (old == AIR, st == AIR) {
			(true, false) => s.non_air += 1,
			(false, true) => s.non_air -= 1,
			_ => {}
		}
		if s.non_air == 0 {
			*slot = None;
		}
		self.version += 1;
		self.snapshot = None;
	}

	/// Height of the highest non-air block plus one, or 0 for an empty column.
	pub fn top(&self, x: i32, z: i32) -> i32 {
		for y in (0..256).rev() {
			if self.get(x, y, z) != AIR {
				return y + 1;
			}
		}
		0
	}

	pub fn snapshot(&mut self) -> Arc<ChunkSnapshot> {
		if let Some(s) = &self.snapshot {
			return s.clone();
		}
		let s = Arc::new(ChunkSnapshot { x: self.x, z: self.z, sections: self.sections.clone(), biomes: self.biomes, version: self.version, cache: OnceLock::new() });
		self.snapshot = Some(s.clone());
		s
	}
}

/// Where new chunks come from: a pool of generator threads on hosts with threads, or the calling
/// thread on wasm32 (the Worker that runs the game), a few chunks per poll so a tick stays short.
enum Source {
	#[cfg(not(target_arch = "wasm32"))]
	Pool { jobs: std::sync::mpsc::Sender<(i32, i32)>, done: std::sync::mpsc::Receiver<Chunk> },
	Inline { queue: VecDeque<(i32, i32)>, budget: usize },
}

impl Source {
	fn new(generator: Generator, seed: i64, threads: usize) -> Self {
		#[cfg(not(target_arch = "wasm32"))]
		if threads > 0 {
			use std::sync::{Mutex, mpsc};
			let (jtx, jrx) = mpsc::channel::<(i32, i32)>();
			let (dtx, drx) = mpsc::channel();
			let jrx = Arc::new(Mutex::new(jrx));
			for i in 0..threads {
				let jrx = jrx.clone();
				let dtx = dtx.clone();
				std::thread::Builder::new()
					.name(format!("vibe-mc-gen{i}"))
					.spawn(move || {
						loop {
							let job = jrx.lock().unwrap().recv();
							let Ok((cx, cz)) = job else { return };
							let mut c = generator.generate(seed, cx, cz);
							c.snapshot();
							if dtx.send(c).is_err() {
								return;
							}
						}
					})
					.expect("spawn generator thread");
			}
			return Source::Pool { jobs: jtx, done: drx };
		}
		// wasm32 has no threads: the arguments only matter to the pool
		let _ = (generator, seed, threads);
		Source::Inline { queue: VecDeque::new(), budget: 16 }
	}
}

pub struct World {
	pub generator: Generator,
	pub seed: i64,
	chunks: HashMap<(i32, i32), Chunk>,
	pending: HashSet<(i32, i32)>,
	source: Source,
}

impl World {
	/// `gen_threads` 0 generates on the calling thread (always the case on wasm32).
	pub fn new(generator: Generator, seed: i64, gen_threads: usize) -> Self {
		World { generator, seed, chunks: HashMap::new(), pending: HashSet::new(), source: Source::new(generator, seed, gen_threads) }
	}

	pub fn chunk_count(&self) -> usize {
		self.chunks.len()
	}

	/// The chunk if it is generated.
	pub fn get_chunk(&mut self, x: i32, z: i32) -> Option<Arc<ChunkSnapshot>> {
		self.chunks.get_mut(&(x, z)).map(Chunk::snapshot)
	}

	/// The chunk, generating it on the calling thread if needed.
	pub fn load_chunk(&mut self, x: i32, z: i32) -> Arc<ChunkSnapshot> {
		if !self.chunks.contains_key(&(x, z)) {
			let c = self.generator.generate(self.seed, x, z);
			self.pending.remove(&(x, z));
			self.chunks.insert((x, z), c);
		}
		self.chunks.get_mut(&(x, z)).unwrap().snapshot()
	}

	/// Asks for a chunk in the background; `poll` reports it once it exists.
	pub fn request(&mut self, x: i32, z: i32) {
		if self.chunks.contains_key(&(x, z)) || !self.pending.insert((x, z)) {
			return;
		}
		match &mut self.source {
			#[cfg(not(target_arch = "wasm32"))]
			Source::Pool { jobs, .. } => {
				let _ = jobs.send((x, z));
			}
			Source::Inline { queue, .. } => queue.push_back((x, z)),
		}
	}

	/// Chunks that became available since the last poll.
	pub fn poll(&mut self) -> Vec<(i32, i32)> {
		let mut ready = Vec::new();
		match &mut self.source {
			#[cfg(not(target_arch = "wasm32"))]
			Source::Pool { done, .. } => {
				while let Ok(c) = done.try_recv() {
					ready.push(c);
				}
			}
			Source::Inline { queue, budget } => {
				for _ in 0..*budget {
					let Some((x, z)) = queue.pop_front() else { break };
					let mut c = self.generator.generate(self.seed, x, z);
					c.snapshot();
					ready.push(c);
				}
			}
		}
		let mut keys = Vec::with_capacity(ready.len());
		for c in ready {
			let key = (c.x, c.z);
			// a chunk made by load_chunk in the meantime wins: it may already have edits
			if self.pending.remove(&key) && !self.chunks.contains_key(&key) {
				self.chunks.insert(key, c);
				keys.push(key);
			}
		}
		keys
	}

	pub fn get_block(&self, pos: BlockPos) -> u16 {
		match self.chunks.get(&pos.chunk()) {
			Some(c) => c.get(pos.x & 15, pos.y, pos.z & 15),
			None => AIR,
		}
	}

	/// Sets a block in a generated chunk; false when the chunk does not exist.
	pub fn set_block(&mut self, pos: BlockPos, st: u16) -> bool {
		match self.chunks.get_mut(&pos.chunk()) {
			Some(c) => {
				c.set(pos.x & 15, pos.y, pos.z & 15, st);
				true
			}
			None => false,
		}
	}

	pub fn top(&mut self, x: i32, z: i32) -> i32 {
		self.load_chunk(x >> 4, z >> 4);
		self.chunks[&(x >> 4, z >> 4)].top(x & 15, z & 15)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::types::{GRASS, STONE};

	#[test]
	fn snapshots_are_copy_on_write() {
		let mut w = World::new(Generator::Flat, 0, 0);
		let before = w.load_chunk(0, 0);
		assert_eq!(before.get(1, 3, 1), GRASS);
		assert!(w.set_block(BlockPos::new(1, 3, 1), STONE));
		let after = w.get_chunk(0, 0).unwrap();
		assert_eq!(before.get(1, 3, 1), GRASS, "an old snapshot keeps its blocks");
		assert_eq!(after.get(1, 3, 1), STONE);
		assert!(after.version > before.version);
		// untouched sections are shared, not copied
		let mut h = World::new(Generator::Hills, 1, 0);
		let a = h.load_chunk(0, 0);
		h.set_block(BlockPos::new(0, 0, 0), STONE);
		let b = h.get_chunk(0, 0).unwrap();
		assert!(!Arc::ptr_eq(a.sections[0].as_ref().unwrap(), b.sections[0].as_ref().unwrap()));
		assert!(Arc::ptr_eq(a.sections[2].as_ref().unwrap(), b.sections[2].as_ref().unwrap()));
	}

	#[test]
	fn inline_source_generates_on_poll() {
		let mut w = World::new(Generator::Hills, 3, 0);
		w.request(5, 5);
		w.request(5, 5);
		assert_eq!(w.poll(), vec![(5, 5)]);
		assert!(w.get_chunk(5, 5).is_some());
	}
}
