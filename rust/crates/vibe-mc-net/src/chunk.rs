//! Chunk Data made from vibe-mc-core snapshots, in the layout of each supported client version:
//! the 1.9 to 1.12 palette sections of 4 to 8 bits or the 13-bit global palette, and the 1.8
//! array of two bytes per block. Block and sky light, biomes. Each snapshot is encoded at most
//! once per format; the frames live in the snapshot's cache slot, so every player of one version
//! sent the same version of a chunk shares one buffer and one zlib result.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use vibe_mc_core::ChunkSnapshot;

use crate::proto::{Packet, put_varint};
use crate::remap;
use crate::version::{CHUNK_FORMATS, ChunkFormat};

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

/// What a snapshot's cache slot holds: the packets of each chunk format, made on first use.
struct Frames([OnceLock<Arc<Vec<Frame>>>; CHUNK_FORMATS]);

impl Default for Frames {
	fn default() -> Self {
		Frames(std::array::from_fn(|_| OnceLock::new()))
	}
}

/// Chunk Data with every section and the biomes in the 1.12.2 layout.
pub fn encode(c: &ChunkSnapshot) -> Vec<u8> {
	encode_as(c, ChunkFormat::V1_12)
}

/// The packets that send `c` in `fmt`: one Chunk Data, plus Update Light for 1.16.5, or a
/// Bedrock Level Chunk.
pub fn packets_as(c: &ChunkSnapshot, fmt: ChunkFormat) -> Vec<Vec<u8>> {
	match fmt {
		ChunkFormat::Modern(i) => crate::modern::chunk_packets(crate::mcdata::java(crate::mcdata::JAVA_VERSIONS[i as usize].0).expect("embedded version"), c),
		ChunkFormat::Bedrock => vec![crate::bedrock_play::level_chunk(c)],
		_ => vec![encode_as(c, fmt)],
	}
}

/// Chunk Data for a format up to 1.12. Light is full sky light and no block light: there is no
/// light engine yet, so every block renders lit.
pub fn encode_as(c: &ChunkSnapshot, fmt: ChunkFormat) -> Vec<u8> {
	let level = fmt.block_level();
	if fmt == ChunkFormat::V1_8 {
		return encode_1_8(c);
	}
	let mut mask = 0;
	let mut data = Vec::with_capacity(16 * 1024);
	for (sy, s) in c.sections.iter().enumerate() {
		let Some(s) = s else { continue };
		mask |= 1 << sy;
		if level >= 12 {
			encode_section(&mut data, &s.blocks);
		} else {
			let mut b = Box::new(s.blocks);
			for v in b.iter_mut() {
				*v = remap::block(*v, level);
			}
			encode_section(&mut data, &b);
		}
	}
	data.extend_from_slice(&c.biomes);
	let p = Packet::new(0x20).i32(c.x).i32(c.z).bool(true).varint(mask).prefixed(&data);
	// 1.9.4 added the block entity list after the data
	if fmt == ChunkFormat::V1_9 { p.build() } else { p.varint(0).build() }
}

/// The 1.8 layout: every section's blocks as little-endian shorts, then every section's block
/// light, then every section's sky light, then the biomes.
fn encode_1_8(c: &ChunkSnapshot) -> Vec<u8> {
	let present: Vec<_> = c.sections.iter().enumerate().filter_map(|(i, s)| s.as_ref().map(|s| (i, s))).collect();
	let mask: u16 = present.iter().fold(0, |m, (i, _)| m | (1 << i));
	let mut data = Vec::with_capacity(present.len() * (8192 + 4096) + 256);
	for (_, s) in &present {
		for &b in s.blocks.iter() {
			data.extend_from_slice(&remap::block(b, 8).to_le_bytes());
		}
	}
	data.extend(std::iter::repeat_n(0u8, 2048 * present.len()));
	data.extend(std::iter::repeat_n(0xFFu8, 2048 * present.len()));
	data.extend_from_slice(&c.biomes);
	Packet::new(0x21).i32(c.x).i32(c.z).bool(true).u16(mask).prefixed(&data).build()
}

/// The shared frames of a snapshot in `fmt`, encoding them on first use.
pub fn frames_as(c: &ChunkSnapshot, fmt: ChunkFormat) -> Arc<Vec<Frame>> {
	let any = c.cache.get_or_init(|| Arc::new(Frames::default()) as Arc<dyn std::any::Any + Send + Sync>);
	let frames = any.downcast_ref::<Frames>().expect("the snapshot cache slot holds protocol frames");
	frames.0[fmt.slot()].get_or_init(|| Arc::new(packets_as(c, fmt).into_iter().map(|payload| Frame { payload, compressed: OnceLock::new() }).collect())).clone()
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

#[cfg(test)]
mod tests {
	use super::*;
	use crate::proto::Reader;
	use vibe_mc_core::types::state;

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
	fn flat_chunk_packet_header() {
		let mut w = vibe_mc_core::World::new(vibe_mc_core::Generator::Flat, 0, 0);
		let p = encode(&w.load_chunk(3, -2));
		let mut r = Reader::new(&p);
		assert_eq!(r.varint().unwrap(), 0x20);
		assert_eq!((r.i32().unwrap(), r.i32().unwrap()), (3, -2));
		assert!(r.bool().unwrap());
		assert_eq!(r.varint().unwrap(), 1);
	}

	#[test]
	fn the_1_8_layout_holds_shorts_then_light_then_biomes() {
		let mut w = vibe_mc_core::World::new(vibe_mc_core::Generator::Flat, 0, 0);
		let snap = w.load_chunk(0, 0);
		let p = encode_as(&snap, ChunkFormat::V1_8);
		let mut r = Reader::new(&p);
		assert_eq!(r.varint().unwrap(), 0x21);
		assert_eq!((r.i32().unwrap(), r.i32().unwrap()), (0, 0));
		assert!(r.bool().unwrap());
		assert_eq!(r.u16().unwrap(), 1);
		let data = r.prefixed(1 << 20).unwrap();
		assert_eq!(r.remaining(), 0);
		assert_eq!(data.len(), 8192 + 2048 + 2048 + 256);
		let at = |x: usize, y: usize, z: usize| {
			let i = (y << 8 | z << 4 | x) * 2;
			u16::from_le_bytes([data[i], data[i + 1]])
		};
		assert_eq!(at(0, 0, 0), snap.get(0, 0, 0));
		assert_eq!(at(5, 3, 7), snap.get(5, 3, 7));
		assert_eq!(at(5, 4, 7), 0);
	}

	#[test]
	fn older_formats_get_older_blocks_and_their_own_cached_frame() {
		let mut w = vibe_mc_core::World::new(vibe_mc_core::Generator::Flat, 0, 0);
		w.load_chunk(0, 0);
		assert!(w.set_block(vibe_mc_core::BlockPos::new(1, 4, 1), state(251, 3)));
		let snap = w.load_chunk(0, 0);
		for fmt in [ChunkFormat::V1_9, ChunkFormat::V1_9_4, ChunkFormat::V1_10, ChunkFormat::V1_11, ChunkFormat::V1_12] {
			let p = frames_as(&snap, fmt);
			let mut r = Reader::new(&p[0].payload);
			assert_eq!(r.varint().unwrap(), 0x20);
			r.i32().unwrap();
			r.i32().unwrap();
			r.bool().unwrap();
			assert_eq!(r.varint().unwrap(), 1);
			let data = r.prefixed(1 << 20).unwrap().to_vec();
			assert_eq!(r.remaining(), if fmt == ChunkFormat::V1_9 { 0 } else { 1 });
			let blocks = decode_section(&mut Reader::new(&data));
			let want = if fmt == ChunkFormat::V1_12 { state(251, 3) } else { state(159, 3) };
			assert_eq!(blocks[(4 << 8) | (1 << 4) | 1], want, "{fmt:?}");
			assert!(Arc::ptr_eq(&p, &frames_as(&snap, fmt)));
		}
	}
}
