//! Chunks, the world generators and the 1.12.2 Chunk Data encoding (palette sections, block and
//! sky light, biomes). Block states are the 1.12 global ids: block id << 4 | metadata.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use crate::proto::{Packet, put_varint};

pub const AIR: u16 = 0;
pub const STONE: u16 = 1 << 4;
pub const GRASS: u16 = 2 << 4;
pub const DIRT: u16 = 3 << 4;
pub const BEDROCK: u16 = 7 << 4;
pub const WATER: u16 = 9 << 4;
pub const SAND: u16 = 12 << 4;
pub const LOG: u16 = 17 << 4;
pub const LEAVES: u16 = 18 << 4;

pub const fn state(id: u16, meta: u16) -> u16 {
	(id << 4) | (meta & 15)
}

pub fn block_id(state: u16) -> u16 {
	state >> 4
}

/// An encoded packet shared by every connection that sends it. The zlib form is made once,
/// by whichever connection writer needs it first.
pub struct Frame {
	pub payload: Vec<u8>,
	pub compressed: OnceLock<Vec<u8>>,
}

impl Frame {
	pub fn new(payload: Vec<u8>) -> Arc<Self> {
		Arc::new(Frame { payload, compressed: OnceLock::new() })
	}
}

pub struct Section {
	pub blocks: Box<[u16; 4096]>,
	pub non_air: u16,
}

pub struct Chunk {
	pub x: i32,
	pub z: i32,
	pub sections: [Option<Section>; 16],
	pub biomes: [u8; 256],
	pub encoded: Option<Arc<Frame>>,
}

fn section_index(x: i32, y: i32, z: i32) -> usize {
	(((y & 15) << 8) | ((z & 15) << 4) | (x & 15)) as usize
}

impl Chunk {
	pub fn empty(x: i32, z: i32, biome: u8) -> Self {
		Chunk { x, z, sections: Default::default(), biomes: [biome; 256], encoded: None }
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
		if slot.is_none() {
			if st == AIR {
				return;
			}
			*slot = Some(Section { blocks: Box::new([AIR; 4096]), non_air: 0 });
		}
		let s = slot.as_mut().unwrap();
		let i = section_index(x, y, z);
		let old = s.blocks[i];
		if old == st {
			return;
		}
		s.blocks[i] = st;
		match (old == AIR, st == AIR) {
			(true, false) => s.non_air += 1,
			(false, true) => s.non_air -= 1,
			_ => {}
		}
		if s.non_air == 0 {
			*slot = None;
		}
		self.encoded = None;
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

	/// Chunk Data (0x20) with every section and the biomes. Light is full sky light and no block
	/// light: there is no light engine yet, so every block renders lit.
	pub fn encode(&self) -> Vec<u8> {
		let mut mask = 0;
		let mut data = Vec::with_capacity(16 * 1024);
		for (sy, s) in self.sections.iter().enumerate() {
			let Some(s) = s else { continue };
			mask |= 1 << sy;
			encode_section(&mut data, &s.blocks);
		}
		data.extend_from_slice(&self.biomes);
		Packet::new(0x20).i32(self.x).i32(self.z).bool(true).varint(mask).prefixed(&data).varint(0).build()
	}

	pub fn frame(&mut self) -> Arc<Frame> {
		if let Some(f) = &self.encoded {
			return f.clone();
		}
		let f = Frame::new(self.encode());
		self.encoded = Some(f.clone());
		f
	}
}

fn encode_section(out: &mut Vec<u8>, blocks: &[u16; 4096]) {
	let mut palette: Vec<u16> = Vec::new();
	let mut lookup: HashMap<u16, u16> = HashMap::new();
	for &b in blocks.iter() {
		if !lookup.contains_key(&b) {
			lookup.insert(b, palette.len() as u16);
			palette.push(b);
		}
	}
	// indirect palettes take 4 to 8 bits; past 256 states the section uses the 13-bit global ids
	let bits = match palette.len() {
		0..=16 => 4,
		n if n <= 256 => (usize::BITS - (n - 1).leading_zeros()).max(4) as usize,
		_ => 13,
	};
	out.push(bits as u8);
	if bits <= 8 {
		put_varint(out, palette.len() as i32);
		for &p in &palette {
			put_varint(out, p as i32);
		}
	} else {
		// 1.9 to 1.12 still send a palette length with the global palette, always 0
		put_varint(out, 0);
	}
	let longs = 4096 * bits / 64;
	let mut packed = vec![0u64; longs];
	let mask = (1u64 << bits) - 1;
	for (i, &b) in blocks.iter().enumerate() {
		let v = if bits <= 8 { lookup[&b] as u64 } else { b as u64 } & mask;
		let bit = i * bits;
		let (li, off) = (bit / 64, bit % 64);
		packed[li] |= v << off;
		// 1.12 lets an entry straddle two longs
		if off + bits > 64 {
			packed[li + 1] |= v >> (64 - off);
		}
	}
	put_varint(out, longs as i32);
	for l in packed {
		out.extend_from_slice(&l.to_be_bytes());
	}
	out.extend(std::iter::repeat_n(0u8, 2048));
	out.extend(std::iter::repeat_n(0xFFu8, 2048));
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Generator {
	/// the classic superflat preset: bedrock, two dirt, grass; spawn at y 4
	Flat,
	/// rolling hills of grass over dirt and stone with sand beaches, water at y 62 and trees
	Hills,
}

impl Generator {
	pub fn parse(s: &str) -> Option<Self> {
		match s {
			"flat" => Some(Generator::Flat),
			"hills" | "default" => Some(Generator::Hills),
			_ => None,
		}
	}

	pub fn level_type(self) -> &'static str {
		match self {
			Generator::Flat => "flat",
			Generator::Hills => "default",
		}
	}

	pub fn generate(self, seed: i64, cx: i32, cz: i32) -> Chunk {
		match self {
			Generator::Flat => {
				// biome 1 is plains
				let mut c = Chunk::empty(cx, cz, 1);
				for x in 0..16 {
					for z in 0..16 {
						c.set(x, 0, z, BEDROCK);
						c.set(x, 1, z, DIRT);
						c.set(x, 2, z, DIRT);
						c.set(x, 3, z, GRASS);
					}
				}
				c.encoded = None;
				c
			}
			Generator::Hills => hills(seed, cx, cz),
		}
	}
}

fn hash2(seed: i64, x: i32, z: i32) -> u64 {
	let mut h = seed as u64 ^ (x as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (z as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F);
	h ^= h >> 33;
	h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
	h ^= h >> 33;
	h = h.wrapping_mul(0xC4CE_B9FE_1A85_EC53);
	h ^ (h >> 33)
}

fn lattice(seed: i64, x: i32, z: i32) -> f64 {
	(hash2(seed, x, z) >> 11) as f64 / (1u64 << 53) as f64
}

/// Value noise with smoothstep interpolation on a grid of `cell` blocks.
fn value_noise(seed: i64, x: i32, z: i32, cell: i32) -> f64 {
	let (gx, gz) = (x.div_euclid(cell), z.div_euclid(cell));
	let (fx, fz) = (x.rem_euclid(cell) as f64 / cell as f64, z.rem_euclid(cell) as f64 / cell as f64);
	let s = |t: f64| t * t * (3.0 - 2.0 * t);
	let (sx, sz) = (s(fx), s(fz));
	let a = lattice(seed, gx, gz);
	let b = lattice(seed, gx + 1, gz);
	let c = lattice(seed, gx, gz + 1);
	let d = lattice(seed, gx + 1, gz + 1);
	let top = a + (b - a) * sx;
	let bottom = c + (d - c) * sx;
	top + (bottom - top) * sz
}

fn terrain_height(seed: i64, x: i32, z: i32) -> i32 {
	let n = value_noise(seed, x, z, 64) * 0.6 + value_noise(seed ^ 0x51, x, z, 24) * 0.3 + value_noise(seed ^ 0xA3, x, z, 8) * 0.1;
	(52.0 + n * 32.0) as i32
}

const SEA_LEVEL: i32 = 62;

fn hills(seed: i64, cx: i32, cz: i32) -> Chunk {
	let mut c = Chunk::empty(cx, cz, 1);
	for lx in 0..16 {
		for lz in 0..16 {
			let (x, z) = (cx * 16 + lx, cz * 16 + lz);
			let h = terrain_height(seed, x, z);
			c.set(lx, 0, lz, BEDROCK);
			for y in 1..h {
				let st = if y < h - 4 {
					STONE
				} else if h <= SEA_LEVEL + 1 {
					SAND
				} else if y == h - 1 {
					GRASS
				} else {
					DIRT
				};
				c.set(lx, y, lz, st);
			}
			for y in h..=SEA_LEVEL {
				c.set(lx, y, lz, WATER);
			}
			if h <= SEA_LEVEL + 1 {
				// biome 16 is beach
				c.biomes[(lz * 16 + lx) as usize] = 16;
			}
		}
	}
	// trees stay two blocks inside the chunk so their leaves never cross into a neighbour
	for lx in 2..14 {
		for lz in 2..14 {
			let (x, z) = (cx * 16 + lx, cz * 16 + lz);
			if hash2(seed ^ 0x7EE, x, z) % 97 != 0 {
				continue;
			}
			let base = c.top(lx, lz);
			if c.get(lx, base - 1, lz) != GRASS {
				continue;
			}
			let trunk = 4 + (hash2(seed, x, z) % 3) as i32;
			for dy in -2..=1i32 {
				let r: i32 = if dy >= 0 { 1 } else { 2 };
				for dx in -r..=r {
					for dz in -r..=r {
						if dx.abs() == r && dz.abs() == r && dy == 1 {
							continue;
						}
						c.set(lx + dx, base + trunk + dy, lz + dz, LEAVES);
					}
				}
			}
			for dy in 0..trunk {
				c.set(lx, base + dy, lz, LOG);
			}
			c.set(lx, base - 1, lz, DIRT);
		}
	}
	c.encoded = None;
	c
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::proto::Reader;

	fn decode_section(r: &mut Reader) -> Vec<u16> {
		let bits = r.u8().unwrap() as usize;
		let plen = r.varint().unwrap();
		let palette: Vec<u16> = (0..plen).map(|_| r.varint().unwrap() as u16).collect();
		let longs = r.varint().unwrap() as usize;
		let packed: Vec<u64> = (0..longs).map(|_| r.i64().unwrap() as u64).collect();
		let mask = (1u64 << bits) - 1;
		let out = (0..4096)
			.map(|i| {
				let bit = i * bits;
				let (li, off) = (bit / 64, bit % 64);
				let mut v = packed[li] >> off;
				if off + bits > 64 {
					v |= packed[li + 1] << (64 - off);
				}
				let v = (v & mask) as u16;
				if bits <= 8 { palette[v as usize] } else { v }
			})
			.collect();
		r.take(4096).unwrap();
		out
	}

	#[test]
	fn section_round_trips_at_every_width() {
		for distinct in [1usize, 2, 16, 17, 33, 200, 256, 257, 600] {
			let mut blocks = Box::new([0u16; 4096]);
			for (i, b) in blocks.iter_mut().enumerate() {
				// distinct states that stay inside the 13-bit global palette
				let k = (i % distinct) as u16;
				*b = state(k / 16 + 1, k % 16);
			}
			let mut out = Vec::new();
			encode_section(&mut out, &blocks);
			let mut r = Reader::new(&out);
			assert_eq!(decode_section(&mut r), blocks.to_vec(), "{distinct} states");
			assert_eq!(r.remaining(), 0);
		}
	}

	#[test]
	fn flat_chunk_layout() {
		let c = Generator::Flat.generate(0, 3, -2);
		assert_eq!(c.get(5, 0, 5), BEDROCK);
		assert_eq!(c.get(5, 3, 5), GRASS);
		assert_eq!(c.top(0, 0), 4);
		let p = c.encode();
		let mut r = Reader::new(&p);
		assert_eq!(r.varint().unwrap(), 0x20);
		assert_eq!((r.i32().unwrap(), r.i32().unwrap()), (3, -2));
		assert!(r.bool().unwrap());
		assert_eq!(r.varint().unwrap(), 1);
	}
}
