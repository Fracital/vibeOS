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

#[derive(Debug)]
pub enum SectorPayload {
	Fixed([u8; 512]),
	Bytes(Vec<u8>),
}

impl SectorPayload {
	#[inline]
	pub fn as_slice(&self) -> &[u8] {
		match self {
			SectorPayload::Fixed(a) => a,
			SectorPayload::Bytes(v) => v,
		}
	}

	pub fn into_vec(self) -> Vec<u8> {
		match self {
			SectorPayload::Fixed(a) => a.to_vec(),
			SectorPayload::Bytes(v) => v,
		}
	}
}

#[derive(Debug)]
pub struct ParsedSector {
	pub lba: u64,
	pub data: SectorPayload,
}

#[derive(Debug, Default)]
pub struct ParsedIdeDrive {
	pub cow: Vec<ParsedSector>,
	pub device_dirty: Vec<ParsedSector>,
}

#[derive(Debug)]
pub struct RestoreSnapshot<'a> {
	pub meta: Value,
	pub ide_drives: Option<Vec<ParsedIdeDrive>>,
	pub ahci_cow: Option<Vec<ParsedSector>>,
	pub ram_size: u64,
	pub ram: Vec<(u32, &'a [u8])>,
	pub vram: Vec<(u32, &'a [u8])>,
	pub vga_planes: Vec<(u32, &'a [u8])>,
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

/// Validates the page section header and length without touching page payloads,
/// avoiding page faults on a memory-mapped VDS1 file when guest RAM comes from `.ram`.
fn skip_pages(b: &[u8], pos: &mut usize, what: &str) -> Result<(), String> {
	let n = u32_at(b, *pos).map_err(|e| format!("{} count: {}", what, e))? as usize;
	*pos += 4;
	const STRIDE: usize = 4 + PAGE;
	let byte_len = n.checked_mul(STRIDE).ok_or_else(|| format!("truncated {} page 0/{}", what, n))?;
	let end = pos.checked_add(byte_len).ok_or_else(|| format!("truncated {} page 0/{}", what, n))?;
	if end > b.len() {
		let got = b.len().saturating_sub(*pos) / STRIDE;
		return Err(format!("truncated {} page {}/{}", what, got, n));
	}
	*pos = end;
	Ok(())
}

#[inline]
fn skip_ws(b: &[u8], i: &mut usize) {
	while *i < b.len() && matches!(b[*i], b' ' | b'\t' | b'\n' | b'\r') {
		*i += 1;
	}
}

/// Advances `*i` past a JSON string starting at `*i` (`b[*i] == b'"'`).
/// Returns `(content_start, content_end, has_escape)`.
#[inline]
fn scan_json_string(b: &[u8], i: &mut usize) -> Result<(usize, usize, bool), String> {
	if *i >= b.len() || b[*i] != b'"' {
		return Err("expected JSON string".into());
	}
	*i += 1;
	let start = *i;
	let mut has_escape = false;
	while *i < b.len() {
		let c = b[*i];
		if c == b'"' {
			let end = *i;
			*i += 1;
			return Ok((start, end, has_escape));
		}
		if c == b'\\' {
			has_escape = true;
			*i += 2;
			continue;
		}
		*i += 1;
	}
	Err("unterminated JSON string".into())
}

/// Advances `*i` past one JSON value (string, object, array, or primitive).
fn skip_json_value(b: &[u8], i: &mut usize) -> Result<usize, String> {
	skip_ws(b, i);
	if *i >= b.len() {
		return Err("unexpected end of JSON".into());
	}
	match b[*i] {
		b'"' => {
			scan_json_string(b, i)?;
			Ok(*i)
		}
		b'{' | b'[' => {
			let mut depth = 0usize;
			while *i < b.len() {
				match b[*i] {
					b'"' => {
						scan_json_string(b, i)?;
					}
					b'{' | b'[' => {
						depth += 1;
						*i += 1;
					}
					b'}' | b']' => {
						depth -= 1;
						*i += 1;
						if depth == 0 {
							return Ok(*i);
						}
					}
					_ => *i += 1,
				}
			}
			Err("unterminated JSON container".into())
		}
		_ => {
			while *i < b.len() && !matches!(b[*i], b' ' | b'\t' | b'\n' | b'\r' | b',' | b'}' | b']') {
				*i += 1;
			}
			Ok(*i)
		}
	}
}

#[inline]
fn parse_ascii_u64(s: &[u8]) -> Option<u64> {
	if s.is_empty() {
		return None;
	}
	let mut v = 0u64;
	for &c in s {
		if !c.is_ascii_digit() {
			return None;
		}
		v = v.checked_mul(10)?.checked_add((c - b'0') as u64)?;
	}
	Some(v)
}

#[inline]
fn decode_b64_payload(raw: &[u8]) -> Option<SectorPayload> {
	if raw.len() == 684 {
		let mut fixed = [0u8; 512];
		let n = base64::engine::general_purpose::STANDARD.decode_slice(raw, &mut fixed).ok()?;
		if n == 512 {
			return Some(SectorPayload::Fixed(fixed));
		}
		return Some(SectorPayload::Bytes(fixed[..n].to_vec()));
	}
	if raw.len() <= 688 {
		let mut tmp = [0u8; 516];
		let n = base64::engine::general_purpose::STANDARD.decode_slice(raw, &mut tmp).ok()?;
		if n == 512 {
			let mut fixed = [0u8; 512];
			fixed.copy_from_slice(&tmp[..512]);
			return Some(SectorPayload::Fixed(fixed));
		}
		return Some(SectorPayload::Bytes(tmp[..n].to_vec()));
	}
	let v = base64::engine::general_purpose::STANDARD.decode(raw).ok()?;
	Some(SectorPayload::Bytes(v))
}

fn parse_sector_object_fallback(obj_bytes: &[u8]) -> Result<ParsedSector, String> {
	let e: Value = serde_json::from_slice(obj_bytes).map_err(|err| format!("sector JSON: {err}"))?;
	let lba = num(&e, "lba");
	let data = if e["data"].is_null() {
		b64(&e["dataB64"])
	} else {
		match &e["data"] {
			Value::String(_) => b64(&e["data"]),
			Value::Array(a) => a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect(),
			_ => Vec::new(),
		}
	};
	if data.len() == 512 {
		let mut fixed = [0u8; 512];
		fixed.copy_from_slice(&data);
		Ok(ParsedSector { lba, data: SectorPayload::Fixed(fixed) })
	} else {
		Ok(ParsedSector { lba, data: SectorPayload::Bytes(data) })
	}
}

/// Parses a contiguous slice of flat `{"lba": u64, "dataB64": "..."}` objects separated by commas.
/// Returns `Some((sectors, close_bracket_end))` if valid. `close_bracket_end` is `Some(offset)`
/// (relative to `slice`) when a closing `]` of the enclosing array is encountered.
/// Returns `None` if any object needs the full JSON fallback parser.
fn parse_sector_chunk_fast(slice: &[u8], allow_close: bool) -> Option<(Vec<ParsedSector>, Option<usize>)> {
	let mut i = 0usize;
	let mut out = Vec::with_capacity(slice.len() / 700 + 4);
	loop {
		skip_ws(slice, &mut i);
		if i >= slice.len() {
			return Some((out, None));
		}
		if allow_close && slice[i] == b']' {
			return Some((out, Some(i + 1)));
		}
		if slice[i] != b'{' {
			return None;
		}
		i += 1;
		let mut lba: Option<u64> = None;
		let mut b64_range: Option<(usize, usize)> = None;
		loop {
			skip_ws(slice, &mut i);
			if slice.get(i) == Some(&b'}') {
				i += 1;
				break;
			}
			let (ks, ke, kesc) = scan_json_string(slice, &mut i).ok()?;
			if kesc {
				return None;
			}
			skip_ws(slice, &mut i);
			if slice.get(i) != Some(&b':') {
				return None;
			}
			i += 1;
			skip_ws(slice, &mut i);
			let key = &slice[ks..ke];
			if key == b"lba" {
				let vs = i;
				while i < slice.len() && slice[i].is_ascii_digit() {
					i += 1;
				}
				lba = Some(parse_ascii_u64(&slice[vs..i])?);
			} else if (key == b"dataB64" || key == b"data") && slice.get(i) == Some(&b'"') {
				let (vs, ve, vesc) = scan_json_string(slice, &mut i).ok()?;
				if vesc {
					return None;
				}
				b64_range = Some((vs, ve));
			} else {
				return None;
			}
			skip_ws(slice, &mut i);
			match slice.get(i) {
				Some(&b',') => i += 1,
				Some(&b'}') => {
					i += 1;
					break;
				}
				_ => return None,
			}
		}
		let lba_val = lba?;
		let (vs, ve) = b64_range?;
		let payload = decode_b64_payload(&slice[vs..ve])?;
		out.push(ParsedSector { lba: lba_val, data: payload });
		skip_ws(slice, &mut i);
		if i >= slice.len() {
			return Some((out, None));
		}
		if allow_close && slice[i] == b']' {
			return Some((out, Some(i + 1)));
		}
		if slice[i] == b',' {
			i += 1;
		} else {
			return None;
		}
	}
}

/// Finds a candidate `}` `,` `{` object boundary starting at or after `from` inside `inner`.
/// Stops and returns `None` if it encounters `]` before a boundary.
fn find_sector_boundary(inner: &[u8], from: usize) -> Option<usize> {
	let mut pos = from;
	while pos < inner.len() {
		let c = inner[pos];
		if c == b']' {
			return None;
		}
		if c == b'}' {
			let mut p = pos + 1;
			skip_ws(inner, &mut p);
			if inner.get(p) == Some(&b',') {
				p += 1;
				skip_ws(inner, &mut p);
				if inner.get(p) == Some(&b'{') {
					return Some(p);
				}
			}
		}
		pos += 1;
	}
	None
}

/// Parses a JSON array of `{"lba": u64, "dataB64": "..."}` objects directly into `out`,
/// bypassing `serde_json::Value` DOM allocations while falling back per-object for unusual forms.
fn parse_sector_array(b: &[u8], i: &mut usize, out: Option<&mut Vec<ParsedSector>>) -> Result<(), String> {
	skip_ws(b, i);
	if b.get(*i) != Some(&b'[') {
		skip_json_value(b, i)?;
		return Ok(());
	}
	let Some(out) = out else {
		skip_json_value(b, i)?;
		return Ok(());
	};
	let arr_start = *i;
	let inner = &b[arr_start + 1..];
	// Single-pass parallel path for large sector arrays (>= 256 KiB): no full pre-scan!
	if inner.len() >= 256 * 1024 {
		let n_threads = rayon::current_num_threads().clamp(1, 16);
		if n_threads > 1 {
			let target_chunks = (inner.len() / (256 * 1024)).clamp(2, n_threads * 2);
			let step = inner.len() / target_chunks;
			let mut cuts = Vec::with_capacity(target_chunks + 1);
			cuts.push(0usize);
			for c in 1..target_chunks {
				let hint = c * step;
				let prev = *cuts.last().unwrap();
				if hint > prev {
					if let Some(boundary) = find_sector_boundary(inner, hint) {
						if boundary > prev && boundary < inner.len() {
							cuts.push(boundary);
						}
					} else {
						break;
					}
				}
			}
			cuts.push(inner.len());
			if cuts.len() > 2 {
				let last_idx = cuts.len() - 2;
				let slices: Vec<(usize, &[u8], bool)> = cuts
					.windows(2)
					.enumerate()
					.map(|(idx, w)| {
						let is_last = idx == last_idx;
						let s = &inner[w[0]..w[1]];
						if is_last {
							return (w[0], s, true);
						}
						// Trim trailing whitespace and comma separating from next chunk.
						let mut e = s.len();
						while e > 0 && matches!(s[e - 1], b' ' | b'\t' | b'\n' | b'\r') {
							e -= 1;
						}
						if e > 0 && s[e - 1] == b',' {
							e -= 1;
						}
						(w[0], &s[..e], false)
					})
					.collect();
				use rayon::prelude::*;
				let parsed: Vec<Option<(Vec<ParsedSector>, Option<usize>)>> = slices
					.par_iter()
					.map(|(_, s, is_last)| parse_sector_chunk_fast(s, *is_last))
					.collect();
				if parsed.iter().all(Option::is_some) {
					if let Some(Some((_, Some(rel_end)))) = parsed.last() {
						let end_off = arr_start + 1 + slices[last_idx].0 + *rel_end;
						let total: usize = parsed
							.iter()
							.filter_map(|p| p.as_ref().map(|(v, _)| v.len()))
							.sum();
						out.reserve(total);
						for (chunk, _) in parsed.into_iter().flatten() {
							out.extend(chunk);
						}
						*i = end_off;
						return Ok(());
					}
				}
			}
		}
	}
	*i += 1;
	skip_ws(b, i);
	if b.get(*i) == Some(&b']') {
		*i += 1;
		return Ok(());
	}
	let rem = b.len().saturating_sub(*i);
	if rem >= 700 {
		out.reserve((rem / 720).min(1024));
	}
	loop {
		skip_ws(b, i);
		let obj_start = *i;
		if b.get(*i) != Some(&b'{') {
			return Err("expected sector object in array".into());
		}
		*i += 1;
		let mut lba: Option<u64> = None;
		let mut b64_range: Option<(usize, usize)> = None;
		let mut need_fallback = false;
		loop {
			skip_ws(b, i);
			if b.get(*i) == Some(&b'}') {
				*i += 1;
				break;
			}
			if b.get(*i) != Some(&b'"') {
				need_fallback = true;
				break;
			}
			let (ks, ke, kesc) = scan_json_string(b, i)?;
			skip_ws(b, i);
			if b.get(*i) != Some(&b':') {
				need_fallback = true;
				break;
			}
			*i += 1;
			skip_ws(b, i);
			let key = if kesc { &b""[..] } else { &b[ks..ke] };
			if key == b"lba" {
				let vs = *i;
				while *i < b.len() && b[*i].is_ascii_digit() {
					*i += 1;
				}
				if let Some(v) = parse_ascii_u64(&b[vs..*i]) {
					lba = Some(v);
				} else {
					need_fallback = true;
					break;
				}
			} else if (key == b"dataB64" || key == b"data") && b.get(*i) == Some(&b'"') {
				let (vs, ve, vesc) = scan_json_string(b, i)?;
				if vesc {
					need_fallback = true;
					break;
				}
				b64_range = Some((vs, ve));
			} else {
				need_fallback = true;
				break;
			}
			skip_ws(b, i);
			match b.get(*i) {
				Some(&b',') => *i += 1,
				Some(&b'}') => {
					*i += 1;
					break;
				}
				_ => {
					need_fallback = true;
					break;
				}
			}
		}

		if !need_fallback {
			if let (Some(lba_val), Some((vs, ve))) = (lba, b64_range) {
				if let Some(payload) = decode_b64_payload(&b[vs..ve]) {
					out.push(ParsedSector { lba: lba_val, data: payload });
				} else {
					need_fallback = true;
				}
			} else {
				need_fallback = true;
			}
		}
		if need_fallback {
			*i = obj_start;
			let obj_end = skip_json_value(b, i)?;
			out.push(parse_sector_object_fallback(&b[obj_start..obj_end])?);
		}

		skip_ws(b, i);
		match b.get(*i) {
			Some(&b',') => *i += 1,
			Some(&b']') => {
				*i += 1;
				return Ok(());
			}
			_ => return Err("expected ',' or ']' in sector array".into()),
		}
	}
}

fn parse_drive_object(b: &[u8], i: &mut usize, small: &mut Vec<u8>, decode: bool) -> Result<ParsedIdeDrive, String> {
	let mut drive = ParsedIdeDrive::default();
	skip_ws(b, i);
	if b.get(*i) != Some(&b'{') {
		let start = *i;
		let end = skip_json_value(b, i)?;
		small.extend_from_slice(&b[start..end]);
		return Ok(drive);
	}
	*i += 1;
	small.push(b'{');
	let mut first = true;
	loop {
		skip_ws(b, i);
		if b.get(*i) == Some(&b'}') {
			*i += 1;
			small.push(b'}');
			return Ok(drive);
		}
		if !first {
			small.push(b',');
		}
		first = false;
		let key_start = *i;
		let (ks, ke, kesc) = scan_json_string(b, i)?;
		skip_ws(b, i);
		if b.get(*i) != Some(&b':') {
			return Err("expected ':' in drive object".into());
		}
		*i += 1;
		let key = if kesc { &b""[..] } else { &b[ks..ke] };
		if key == b"cowSectors" {
			small.extend_from_slice(b"\"cowSectors\":[]");
			parse_sector_array(b, i, decode.then_some(&mut drive.cow))?;
		} else if key == b"deviceDirtySectors" {
			small.extend_from_slice(b"\"deviceDirtySectors\":[]");
			parse_sector_array(b, i, decode.then_some(&mut drive.device_dirty))?;
		} else {
			let end = skip_json_value(b, i)?;
			small.extend_from_slice(&b[key_start..end]);
		}
		skip_ws(b, i);
		match b.get(*i) {
			Some(&b',') => *i += 1,
			Some(&b'}') => {
				*i += 1;
				small.push(b'}');
				return Ok(drive);
			}
			_ => return Err("expected ',' or '}' in drive object".into()),
		}
	}
}

fn parse_ide_object(b: &[u8], i: &mut usize, small: &mut Vec<u8>, decode: bool) -> Result<Vec<ParsedIdeDrive>, String> {
	let mut drives = Vec::new();
	skip_ws(b, i);
	if b.get(*i) != Some(&b'{') {
		let start = *i;
		let end = skip_json_value(b, i)?;
		small.extend_from_slice(&b[start..end]);
		return Ok(drives);
	}
	*i += 1;
	small.push(b'{');
	let mut first = true;
	loop {
		skip_ws(b, i);
		if b.get(*i) == Some(&b'}') {
			*i += 1;
			small.push(b'}');
			return Ok(drives);
		}
		if !first {
			small.push(b',');
		}
		first = false;
		let key_start = *i;
		let (ks, ke, kesc) = scan_json_string(b, i)?;
		skip_ws(b, i);
		if b.get(*i) != Some(&b':') {
			return Err("expected ':' in ide object".into());
		}
		*i += 1;
		let key = if kesc { &b""[..] } else { &b[ks..ke] };
		if key == b"drives" {
			small.extend_from_slice(b"\"drives\":");
			skip_ws(b, i);
			if b.get(*i) == Some(&b'[') {
				*i += 1;
				small.push(b'[');
				let mut dfirst = true;
				loop {
					skip_ws(b, i);
					if b.get(*i) == Some(&b']') {
						*i += 1;
						small.push(b']');
						break;
					}
					if !dfirst {
						small.push(b',');
					}
					dfirst = false;
					let d = parse_drive_object(b, i, small, decode)?;
					drives.push(d);
					skip_ws(b, i);
					match b.get(*i) {
						Some(&b',') => *i += 1,
						Some(&b']') => {
							*i += 1;
							small.push(b']');
							break;
						}
						_ => return Err("expected ',' or ']' in ide.drives".into()),
					}
				}
			} else {
				let start = *i;
				let end = skip_json_value(b, i)?;
				small.extend_from_slice(&b[start..end]);
			}
		} else {
			let end = skip_json_value(b, i)?;
			small.extend_from_slice(&b[key_start..end]);
		}
		skip_ws(b, i);
		match b.get(*i) {
			Some(&b',') => *i += 1,
			Some(&b'}') => {
				*i += 1;
				small.push(b'}');
				return Ok(drives);
			}
			_ => return Err("expected ',' or '}' in ide object".into()),
		}
	}
}

fn parse_ahci_object(b: &[u8], i: &mut usize, small: &mut Vec<u8>, decode: bool) -> Result<Vec<ParsedSector>, String> {
	let mut cow = Vec::new();
	skip_ws(b, i);
	if b.get(*i) != Some(&b'{') {
		let start = *i;
		let end = skip_json_value(b, i)?;
		small.extend_from_slice(&b[start..end]);
		return Ok(cow);
	}
	*i += 1;
	small.push(b'{');
	let mut first = true;
	loop {
		skip_ws(b, i);
		if b.get(*i) == Some(&b'}') {
			*i += 1;
			small.push(b'}');
			return Ok(cow);
		}
		if !first {
			small.push(b',');
		}
		first = false;
		let key_start = *i;
		let (ks, ke, kesc) = scan_json_string(b, i)?;
		skip_ws(b, i);
		if b.get(*i) != Some(&b':') {
			return Err("expected ':' in ahci object".into());
		}
		*i += 1;
		let key = if kesc { &b""[..] } else { &b[ks..ke] };
		if key == b"cowSectors" {
			small.extend_from_slice(b"\"cowSectors\":[]");
			parse_sector_array(b, i, decode.then_some(&mut cow))?;
		} else {
			let end = skip_json_value(b, i)?;
			small.extend_from_slice(&b[key_start..end]);
		}
		skip_ws(b, i);
		match b.get(*i) {
			Some(&b',') => *i += 1,
			Some(&b'}') => {
				*i += 1;
				small.push(b'}');
				return Ok(cow);
			}
			_ => return Err("expected ',' or '}' in ahci object".into()),
		}
	}
}

/// Parses snapshot JSON metadata while streaming large `ide.drives[*].cowSectors`,
/// `ide.drives[*].deviceDirtySectors`, and `ahci.cowSectors` arrays directly into `ParsedSector`
/// vectors instead of `serde_json::Value`.
fn parse_meta_fast(
	meta_bytes: &[u8],
	decode_sectors: bool,
) -> Result<(Value, Option<Vec<ParsedIdeDrive>>, Option<Vec<ParsedSector>>), String> {
	if meta_bytes.len() < 64 * 1024 {
		let meta: Value = serde_json::from_slice(meta_bytes).map_err(|e| format!("metadata JSON: {}", e))?;
		return Ok((meta, None, None));
	}
	let mut i = 0usize;
	skip_ws(meta_bytes, &mut i);
	if meta_bytes.get(i) != Some(&b'{') {
		let meta: Value = serde_json::from_slice(meta_bytes).map_err(|e| format!("metadata JSON: {}", e))?;
		return Ok((meta, None, None));
	}
	i += 1;
	let mut small = Vec::with_capacity(128 * 1024);
	small.push(b'{');
	let mut drives: Option<Vec<ParsedIdeDrive>> = None;
	let mut ahci_cow: Option<Vec<ParsedSector>> = None;
	let mut first = true;
	loop {
		skip_ws(meta_bytes, &mut i);
		if meta_bytes.get(i) == Some(&b'}') {
			small.push(b'}');
			break;
		}
		if !first {
			small.push(b',');
		}
		first = false;
		let key_start = i;
		let (ks, ke, kesc) = scan_json_string(meta_bytes, &mut i)?;
		skip_ws(meta_bytes, &mut i);
		if meta_bytes.get(i) != Some(&b':') {
			return Err("metadata JSON: expected ':'".into());
		}
		i += 1;
		let key = if kesc { &b""[..] } else { &meta_bytes[ks..ke] };
		if key == b"ide" {
			small.extend_from_slice(b"\"ide\":");
			drives = Some(parse_ide_object(meta_bytes, &mut i, &mut small, decode_sectors)?);
		} else if key == b"ahci" {
			small.extend_from_slice(b"\"ahci\":");
			ahci_cow = Some(parse_ahci_object(meta_bytes, &mut i, &mut small, decode_sectors)?);
		} else {
			let end = skip_json_value(meta_bytes, &mut i)?;
			small.extend_from_slice(&meta_bytes[key_start..end]);
		}
		skip_ws(meta_bytes, &mut i);
		match meta_bytes.get(i) {
			Some(&b',') => i += 1,
			Some(&b'}') => {
				small.push(b'}');
				break;
			}
			_ => return Err("metadata JSON: expected ',' or '}'".into()),
		}
	}
	let meta: Value = serde_json::from_slice(&small).map_err(|e| format!("metadata JSON: {}", e))?;
	Ok((meta, drives, ahci_cow))
}

/// Parses a VDS1 snapshot for `Machine::restore_inner`.
///
/// When `should_skip_ram(snap_ram_size)` returns true (because guest RAM will be mapped from a
/// pre-built `.ram` file), the RAM page section is validated by length and skipped without
/// touching its payloads in the VDS1 mapping.
pub fn parse_for_restore<'a, F>(b: &'a [u8], should_skip_ram: F) -> Result<RestoreSnapshot<'a>, String>
where
	F: FnOnce(u64) -> bool,
{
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
	let (meta, ide_drives, ahci_cow) = parse_meta_fast(meta_bytes, true)?;
	let ram_size = num(&meta["memory"], "ramSize");
	let mut pos = meta_end;
	let ram = if should_skip_ram(ram_size) {
		skip_pages(b, &mut pos, "RAM")?;
		Vec::new()
	} else {
		pages(b, &mut pos, "RAM")?
	};
	let vram = pages(b, &mut pos, "SVGA VRAM")?;
	let vga_planes = pages(b, &mut pos, "VGA plane")?;
	Ok(RestoreSnapshot { meta, ide_drives, ahci_cow, ram_size, ram, vram, vga_planes })
}

/// Parses only `ramSize` and the RAM pages of a VDS1 snapshot (skipping IDE dirty sector
/// decoding), for building a flat `.ram` cache image in `snapcache::write_ram`.
pub fn parse_ram_image(b: &[u8]) -> Result<(u64, Vec<(u32, &[u8])>), String> {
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
	let (meta, _, _) = parse_meta_fast(meta_bytes, false)?;
	let ram_size = num(&meta["memory"], "ramSize");
	let mut pos = meta_end;
	let ram = pages(b, &mut pos, "RAM")?;
	Ok((ram_size, ram))
}

#[inline]
pub fn is_zero_slice(page: &[u8]) -> bool {
	is_zero_page(page)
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

	#[test]
	fn parse_for_restore_skips_ram_and_streams_large_ide_dirty_sectors() {
		let sector0 = vec![0xA5u8; 512];
		let sector1 = vec![0x5Au8; 512];
		let b64_0 = base64::engine::general_purpose::STANDARD.encode(&sector0);
		let b64_1 = base64::engine::general_purpose::STANDARD.encode(&sector1);
		let mut dirty: Vec<Value> = Vec::new();
		for idx in 0..120u64 {
			dirty.push(json!({ "lba": idx * 7, "dataB64": if idx % 2 == 0 { &b64_0 } else { &b64_1 } }));
		}
		// Add a fallback object with reversed keys and byte-array "data".
		dirty.push(json!({ "data": [1, 2, 3, 4], "lba": 9999 }));

		let meta = json!({
			"version": 1,
			"memory": { "ramSize": 16 * 1024 * 1024 },
			"ide": {
				"errorReg": 3,
				"drives": [
					{
						"currentCylinders": 100,
						"cowSectors": [{ "dataB64": b64_0, "lba": 42 }],
						"deviceDirtySectors": dirty
					},
					null
				]
			}
		});
		let mut ram = vec![0u8; PAGE * 3];
		ram[0] = 0x11;
		ram[PAGE * 2] = 0x22;
		let mut vram = vec![0u8; PAGE];
		vram[5] = 0x77;
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let bytes = serialize(&meta, &ram, &vram, &planes).unwrap();

		let snap = parse_for_restore(&bytes, |sz| sz == 16 * 1024 * 1024).unwrap();
		assert_eq!(snap.ram_size, 16 * 1024 * 1024);
		assert!(snap.ram.is_empty(), "RAM section should be skipped when backing matches");
		assert_eq!(snap.vram.len(), 1);
		assert_eq!(snap.vram[0].1[5], 0x77);
		assert_eq!(snap.meta["ide"]["errorReg"], 3);
		assert_eq!(snap.meta["ide"]["drives"][0]["currentCylinders"], 100);
		assert!(snap.meta["ide"]["drives"][1].is_null());

		let drives = snap.ide_drives.expect("metadata >= 64 KiB should stream IDE drives");
		assert_eq!(drives.len(), 2);
		assert_eq!(drives[0].cow.len(), 1);
		assert_eq!(drives[0].cow[0].lba, 42);
		assert_eq!(drives[0].cow[0].data.as_slice(), &sector0[..]);
		assert_eq!(drives[0].device_dirty.len(), 121);
		assert_eq!(drives[0].device_dirty[0].lba, 0);
		assert_eq!(drives[0].device_dirty[0].data.as_slice(), &sector0[..]);
		assert_eq!(drives[0].device_dirty[1].lba, 7);
		assert_eq!(drives[0].device_dirty[1].data.as_slice(), &sector1[..]);
		assert_eq!(drives[0].device_dirty[120].lba, 9999);
		assert_eq!(drives[0].device_dirty[120].data.as_slice(), &[1, 2, 3, 4]);

		let (ram_sz, ram_pages) = parse_ram_image(&bytes).unwrap();
		assert_eq!(ram_sz, 16 * 1024 * 1024);
		assert_eq!(ram_pages.len(), 2);
		assert_eq!(ram_pages[0].0, 0);
		assert_eq!(ram_pages[1].0, 2);
	}

	#[test]
	fn parse_for_restore_streams_large_ahci_cow_sectors() {
		let sector0 = vec![0x3Cu8; 512];
		let sector1 = vec![0xC3u8; 512];
		let b64_0 = base64::engine::general_purpose::STANDARD.encode(&sector0);
		let b64_1 = base64::engine::general_purpose::STANDARD.encode(&sector1);
		let mut cow: Vec<Value> = Vec::new();
		for idx in 0..120u64 {
			if idx % 2 == 0 {
				cow.push(json!({ "lba": idx * 5, "data": &b64_0 }));
			} else {
				cow.push(json!({ "lba": idx * 5, "dataB64": &b64_1 }));
			}
		}
		cow.push(json!({ "data": [9, 8, 7, 6], "lba": 12345 }));

		let meta = json!({
			"version": 1,
			"memory": { "ramSize": 16 * 1024 * 1024 },
			"ahci": {
				"ghc": 0x8000_0000u32,
				"pxCi": 3,
				"cowSectors": cow
			}
		});
		let ram = vec![0u8; PAGE];
		let vram = vec![0u8; PAGE];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let bytes = serialize(&meta, &ram, &vram, &planes).unwrap();

		let snap = parse_for_restore(&bytes, |_| false).unwrap();
		assert_eq!(snap.meta["ahci"]["ghc"], 0x8000_0000u32);
		assert_eq!(snap.meta["ahci"]["pxCi"], 3);
		assert_eq!(snap.meta["ahci"]["cowSectors"], json!([]));

		let ahci_cow = snap.ahci_cow.expect("metadata >= 64 KiB should stream ahci.cowSectors");
		assert_eq!(ahci_cow.len(), 121);
		assert_eq!(ahci_cow[0].lba, 0);
		assert_eq!(ahci_cow[0].data.as_slice(), &sector0[..]);
		assert_eq!(ahci_cow[1].lba, 5);
		assert_eq!(ahci_cow[1].data.as_slice(), &sector1[..]);
		assert_eq!(ahci_cow[120].lba, 12345);
		assert_eq!(ahci_cow[120].data.as_slice(), &[9, 8, 7, 6]);
	}
}
