//! VDS1 snapshot format (src/dos/snapshot.ts):
//!
//! ```text
//! "VDS1" | version u32 = 1 | metaLen u32 | meta JSON
//! RAM pages:       count u32, then (pageIdx u32, 4096 bytes) * count
//! SVGA VRAM pages: count u32, then (pageIdx u32, 4096 bytes) * count
//! VGA plane pages: count u32, then (plane << 4 | chunk u32, 4096 bytes) * count
//! ```
//!
//! Parsing borrows the page payloads from the input buffer, so restoring from an mmap or a
//! decompressed buffer copies each page once, straight into guest RAM.

use base64::Engine;
use serde_json::Value;

pub const PAGE: usize = 4096;

#[derive(Debug)]
pub struct Snapshot<'a> {
	pub meta: Value,
	pub ram: Vec<(u32, &'a [u8])>,
	pub vram: Vec<(u32, &'a [u8])>,
	pub vga_planes: Vec<(u32, &'a [u8])>,
}

#[inline]
fn u32_at(b: &[u8], pos: usize) -> Result<u32, String> {
	b.get(pos..pos + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap())).ok_or_else(|| format!("truncated at {}", pos))
}

fn pages<'a>(b: &'a [u8], pos: &mut usize, what: &str) -> Result<Vec<(u32, &'a [u8])>, String> {
	let n = u32_at(b, *pos).map_err(|e| format!("{} count: {}", what, e))? as usize;
	*pos += 4;
	const STRIDE: usize = 4 + PAGE;
	let byte_len = n.checked_mul(STRIDE).ok_or_else(|| format!("truncated {} page 0/{}", what, n))?;
	let end = pos.checked_add(byte_len).ok_or_else(|| format!("truncated {} page 0/{}", what, n))?;
	let section = b.get(*pos..end).ok_or_else(|| {
		let got = b.len().saturating_sub(*pos) / STRIDE;
		format!("truncated {} page {}/{}", what, got, n)
	})?;
	*pos = end;
	let mut out = Vec::with_capacity(n);
	for entry in section.chunks_exact(STRIDE) {
		let idx = u32::from_le_bytes([entry[0], entry[1], entry[2], entry[3]]);
		out.push((idx, &entry[4..]));
	}
	Ok(out)
}

pub fn parse(b: &[u8]) -> Result<Snapshot<'_>, String> {
	if b.len() < 24 || &b[0..4] != b"VDS1" {
		return Err("not a VDS1 snapshot (bad magic)".into());
	}
	let version = u32_at(b, 4)?;
	if version != 1 {
		return Err(format!("unsupported VDS1 version {}", version));
	}
	let meta_len = u32_at(b, 8)? as usize;
	let meta_end = 12usize.checked_add(meta_len).ok_or("metadata length out of bounds")?;
	let meta_bytes = b.get(12..meta_end).ok_or("metadata length out of bounds")?;
	let meta: Value = serde_json::from_slice(meta_bytes).map_err(|e| format!("metadata JSON: {}", e))?;
	let mut pos = meta_end;
	let ram = pages(b, &mut pos, "RAM")?;
	let vram = pages(b, &mut pos, "SVGA VRAM")?;
	let vga_planes = pages(b, &mut pos, "VGA plane")?;
	Ok(Snapshot { meta, ram, vram, vga_planes })
}

/// Decodes a base64 field of the metadata (DAC, palette, PCI config space, NIC SRAM).
#[inline]
pub fn b64(v: &Value) -> Vec<u8> {
	v.as_str().and_then(|s| base64::engine::general_purpose::STANDARD.decode(s).ok()).unwrap_or_default()
}

/// Small helpers for reading the metadata JSON with defaults.
#[inline]
pub fn num(v: &Value, k: &str) -> u64 {
	match &v[k] {
		Value::Number(n) => n.as_u64().or_else(|| n.as_i64().map(|x| x as u64)).or_else(|| n.as_f64().map(|x| x as i64 as u64)).unwrap_or(0),
		Value::Bool(b) => *b as u64,
		_ => 0,
	}
}

#[inline]
pub fn flag(v: &Value, k: &str) -> bool {
	match &v[k] {
		Value::Bool(b) => *b,
		Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
		_ => false,
	}
}

#[inline]
pub fn bytes(v: &Value, k: &str) -> Vec<u8> {
	v[k].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect()).unwrap_or_default()
}

#[inline]
pub fn u32s(v: &Value, k: &str) -> Vec<u32> {
	v[k].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u32).collect()).unwrap_or_default()
}

#[inline]
fn is_zero_page(page: &[u8]) -> bool {
	let chunks = page.chunks_exact(8);
	let rem = chunks.remainder();
	for c in chunks {
		if u64::from_ne_bytes(c.try_into().unwrap()) != 0 {
			return false;
		}
	}
	rem.iter().all(|&b| b == 0)
}

fn push_nonzero_pages(out: &mut Vec<u8>, buf: &[u8]) {
	let n_pages = buf.len() / PAGE;
	let mut non_zero = Vec::new();
	for idx in 0..n_pages {
		let page = &buf[idx * PAGE..(idx + 1) * PAGE];
		if !is_zero_page(page) {
			non_zero.push(idx as u32);
		}
	}
	out.reserve(4 + non_zero.len() * (4 + PAGE));
	out.extend_from_slice(&(non_zero.len() as u32).to_le_bytes());
	for idx in non_zero {
		out.extend_from_slice(&idx.to_le_bytes());
		let off = idx as usize * PAGE;
		out.extend_from_slice(&buf[off..off + PAGE]);
	}
}

fn push_nonzero_ram_pages(out: &mut Vec<u8>, ram: &crate::ram::Ram) {
	let flat: &[u8] = ram;
	let n_flat_pages = flat.len() / PAGE;
	let mut flat_non_zero = Vec::new();
	for idx in 0..n_flat_pages {
		let page = &flat[idx * PAGE..(idx + 1) * PAGE];
		if !is_zero_page(page) {
			flat_non_zero.push(idx as u32);
		}
	}
	let mut chunk_non_zero: Vec<(u32, &[u8])> = Vec::new();
	ram.for_each_nonzero_chunk_page(PAGE, |idx, page| {
		chunk_non_zero.push((idx, page));
	});
	let total = flat_non_zero.len() + chunk_non_zero.len();
	out.reserve(4 + total * (4 + PAGE));
	out.extend_from_slice(&(total as u32).to_le_bytes());
	for idx in flat_non_zero {
		out.extend_from_slice(&idx.to_le_bytes());
		let off = idx as usize * PAGE;
		out.extend_from_slice(&flat[off..off + PAGE]);
	}
	for (idx, page) in chunk_non_zero {
		out.extend_from_slice(&idx.to_le_bytes());
		out.extend_from_slice(page);
	}
}

/// Serializes metadata JSON, guest `Ram` (including both flat and `ChunkedRam` non-zero pages),
/// SVGA VRAM, and the 4 VGA planes into VDS1 format.
pub fn serialize_ram(meta: &Value, ram: &crate::ram::Ram, vram: &[u8], vga_planes: &[Vec<u8>; 4]) -> Result<Vec<u8>, String> {
	let meta_bytes = serde_json::to_vec(meta).map_err(|e| format!("serialize metadata JSON: {}", e))?;
	let mut out = Vec::with_capacity(12 + meta_bytes.len() + 12);
	out.extend_from_slice(b"VDS1");
	out.extend_from_slice(&1u32.to_le_bytes());
	out.extend_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
	out.extend_from_slice(&meta_bytes);
	push_nonzero_ram_pages(&mut out, ram);
	push_nonzero_pages(&mut out, vram);

	let mut vga_pages = Vec::new();
	for (plane, buf) in vga_planes.iter().enumerate() {
		let subs = buf.len() / PAGE;
		for sub in 0..subs {
			let page = &buf[sub * PAGE..(sub + 1) * PAGE];
			if !is_zero_page(page) {
				vga_pages.push(((plane as u32) << 4 | sub as u32, page));
			}
		}
	}
	out.reserve(4 + vga_pages.len() * (4 + PAGE));
	out.extend_from_slice(&(vga_pages.len() as u32).to_le_bytes());
	for (idx, page) in vga_pages {
		out.extend_from_slice(&idx.to_le_bytes());
		out.extend_from_slice(page);
	}
	Ok(out)
}

/// Serializes metadata JSON, guest RAM, SVGA VRAM, and the 4 VGA planes into VDS1 format,
/// skipping all-zero 4 KiB pages (matching src/dos/snapshot.ts).
pub fn serialize(meta: &Value, ram: &[u8], vram: &[u8], vga_planes: &[Vec<u8>; 4]) -> Result<Vec<u8>, String> {
	let meta_bytes = serde_json::to_vec(meta).map_err(|e| format!("serialize metadata JSON: {}", e))?;
	let mut out = Vec::with_capacity(12 + meta_bytes.len() + 12);
	out.extend_from_slice(b"VDS1");
	out.extend_from_slice(&1u32.to_le_bytes());
	out.extend_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
	out.extend_from_slice(&meta_bytes);
	push_nonzero_pages(&mut out, ram);
	push_nonzero_pages(&mut out, vram);

	let mut vga_pages = Vec::new();
	for (plane, buf) in vga_planes.iter().enumerate() {
		let subs = buf.len() / PAGE;
		for sub in 0..subs {
			let page = &buf[sub * PAGE..(sub + 1) * PAGE];
			if !is_zero_page(page) {
				vga_pages.push(((plane as u32) << 4 | sub as u32, page));
			}
		}
	}
	out.reserve(4 + vga_pages.len() * (4 + PAGE));
	out.extend_from_slice(&(vga_pages.len() as u32).to_le_bytes());
	for (idx, page) in vga_pages {
		out.extend_from_slice(&idx.to_le_bytes());
		out.extend_from_slice(page);
	}
	Ok(out)
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	#[test]
	fn vds1_serialize_and_parse_roundtrip() {
		let meta = json!({ "version": 1, "test": "ok" });
		let mut ram = vec![0u8; PAGE * 4];
		ram[PAGE + 7] = 0xAB;
		ram[PAGE * 3 + 4095] = 0xCD;
		let mut vram = vec![0u8; PAGE * 2];
		vram[0] = 0x55;
		let mut planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		planes[2][PAGE * 3 + 10] = 0xEF;

		let bytes = serialize(&meta, &ram, &vram, &planes).unwrap();
		let snap = parse(&bytes).unwrap();
		assert_eq!(snap.meta["test"], "ok");
		assert_eq!(snap.ram.len(), 2);
		assert_eq!(snap.ram[0].0, 1);
		assert_eq!(snap.ram[0].1[7], 0xAB);
		assert_eq!(snap.ram[1].0, 3);
		assert_eq!(snap.ram[1].1[4095], 0xCD);
		assert_eq!(snap.vram.len(), 1);
		assert_eq!(snap.vram[0].0, 0);
		assert_eq!(snap.vram[0].1[0], 0x55);
		assert_eq!(snap.vga_planes.len(), 1);
		assert_eq!(snap.vga_planes[0].0, (2 << 4) | 3);
		assert_eq!(snap.vga_planes[0].1[10], 0xEF);
	}

	#[test]
	fn vds1_parse_rejects_truncated_page_section() {
		let meta = json!({ "version": 1 });
		let mut ram = vec![0u8; PAGE * 2];
		ram[0] = 0x11;
		ram[PAGE] = 0x22;
		let bytes = serialize(&meta, &ram, &[], &[vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]]).unwrap();
		let truncated = &bytes[..bytes.len() - 17];
		let err = parse(truncated).unwrap_err();
		assert!(err.contains("truncated"), "expected truncated error, got: {err}");
	}
}
