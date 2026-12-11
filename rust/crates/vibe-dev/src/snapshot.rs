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

fn u32_at(b: &[u8], pos: usize) -> Result<u32, String> {
	b.get(pos..pos + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap())).ok_or_else(|| format!("truncated at {}", pos))
}

fn pages<'a>(b: &'a [u8], pos: &mut usize, what: &str) -> Result<Vec<(u32, &'a [u8])>, String> {
	let n = u32_at(b, *pos).map_err(|e| format!("{} count: {}", what, e))? as usize;
	*pos += 4;
	let mut out = Vec::with_capacity(n);
	for i in 0..n {
		let idx = u32_at(b, *pos).map_err(|_| format!("truncated {} page {}/{}", what, i, n))?;
		let data = b.get(*pos + 4..*pos + 4 + PAGE).ok_or_else(|| format!("truncated {} page {}/{}", what, i, n))?;
		out.push((idx, data));
		*pos += 4 + PAGE;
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
	let meta_bytes = b.get(12..12 + meta_len).ok_or("metadata length out of bounds")?;
	let meta: Value = serde_json::from_slice(meta_bytes).map_err(|e| format!("metadata JSON: {}", e))?;
	let mut pos = 12 + meta_len;
	let ram = pages(b, &mut pos, "RAM")?;
	let vram = pages(b, &mut pos, "SVGA VRAM")?;
	let vga_planes = pages(b, &mut pos, "VGA plane")?;
	Ok(Snapshot { meta, ram, vram, vga_planes })
}

/// Decodes a base64 field of the metadata (DAC, palette, PCI config space, NIC SRAM).
pub fn b64(v: &Value) -> Vec<u8> {
	v.as_str().and_then(|s| base64::engine::general_purpose::STANDARD.decode(s).ok()).unwrap_or_default()
}

/// Small helpers for reading the metadata JSON with defaults.
pub fn num(v: &Value, k: &str) -> u64 {
	match &v[k] {
		Value::Number(n) => n.as_u64().or_else(|| n.as_i64().map(|x| x as u64)).or_else(|| n.as_f64().map(|x| x as i64 as u64)).unwrap_or(0),
		Value::Bool(b) => *b as u64,
		_ => 0,
	}
}

pub fn flag(v: &Value, k: &str) -> bool {
	match &v[k] {
		Value::Bool(b) => *b,
		Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
		_ => false,
	}
}

pub fn bytes(v: &Value, k: &str) -> Vec<u8> {
	v[k].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect()).unwrap_or_default()
}

pub fn u32s(v: &Value, k: &str) -> Vec<u32> {
	v[k].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u32).collect()).unwrap_or_default()
}
