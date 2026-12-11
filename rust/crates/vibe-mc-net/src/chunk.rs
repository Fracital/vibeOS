//! Chunk Data (0x20) in the 1.12.2 format, made from vibe-mc-core snapshots: palette sections
//! of 4 to 8 bits or the 13-bit global palette, block and sky light, biomes. Each snapshot is
//! encoded at most once; the frame lives in the snapshot's cache slot, so every player sent the
//! same version of a chunk shares one buffer and one zlib result.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use vibe_mc_core::ChunkSnapshot;

use crate::proto::{Packet, put_varint};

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

/// Chunk Data with every section and the biomes. Light is full sky light and no block light:
/// there is no light engine yet, so every block renders lit.
pub fn encode(c: &ChunkSnapshot) -> Vec<u8> {
	let mut mask = 0;
	let mut data = Vec::with_capacity(16 * 1024);
	for (sy, s) in c.sections.iter().enumerate() {
		let Some(s) = s else { continue };
		mask |= 1 << sy;
		encode_section(&mut data, &s.blocks);
	}
	data.extend_from_slice(&c.biomes);
	Packet::new(0x20).i32(c.x).i32(c.z).bool(true).varint(mask).prefixed(&data).varint(0).build()
}

/// The shared frame of a snapshot, encoding it on first use.
pub fn frame(c: &ChunkSnapshot) -> Arc<Frame> {
	let any = c.cache.get_or_init(|| Frame::new(encode(c)) as Arc<dyn std::any::Any + Send + Sync>);
	any.clone().downcast::<Frame>().expect("the snapshot cache slot holds a protocol frame")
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
}
