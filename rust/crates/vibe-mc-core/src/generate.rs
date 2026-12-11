//! World generators. Each chunk depends only on the seed and its coordinates, so any number of
//! threads can generate chunks at once.

use crate::types::{BEDROCK, DIRT, GRASS, LEAVES, LOG, SAND, STONE, WATER};
use crate::world::Chunk;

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
	c
}
