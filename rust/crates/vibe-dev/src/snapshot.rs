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

/// Policy controlling whether `resync_wall_clock_on_restore` jumps guest wall time
/// to live host UTC or anchors the guest clock to the snapshot's own timestamp.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WallClockResyncPolicy {
	/// Preserve snapshot wall clock on NT 6.0+ (Vista, 7, 8, 8.1, 10, 11) so restoring
	/// older snapshots does not jump wall time forward and trip armed display-off/idle
	/// timers. DOS, Win9x, and NT 3.x/4.x/5.x still resync to live host UTC.
	Auto,
	/// Always jump guest wall clock to live host UTC on restore.
	ForceLive,
	/// Preserve snapshot wall clock for all guests.
	PreserveSnapshot,
}

/// Summary of what `resync_wall_clock_on_restore` updated.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WallClockResyncReport {
	pub cmos_updated: bool,
	pub kuser_patched: bool,
	pub bda_updated: bool,
	pub preserved_snapshot_clock: bool,
	pub rtc_offset_ms: i64,
	pub nt_major: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct UtcDateTime {
	year: u32,
	month: u8,
	day: u8,
	wday: u8, // 1..=7, Sunday = 1
	hour: u8,
	min: u8,
	sec: u8,
}

/// Converts Unix epoch milliseconds to UTC date/time fields using pure integer arithmetic
/// (Howard Hinnant's civil_from_days) so wasm32 builds cleanly with no std::time calls.
fn unix_millis_to_utc(unix_ms: u64) -> UtcDateTime {
	let total_secs = unix_ms / 1000;
	let days = (total_secs / 86_400) as i64;
	let secs_of_day = total_secs % 86_400;
	let hour = (secs_of_day / 3600) as u8;
	let min = ((secs_of_day % 3600) / 60) as u8;
	let sec = (secs_of_day % 60) as u8;
	// 1970-01-01 was Thursday (offset 4 with Sunday = 0); MC146818 uses 1..=7 (Sunday = 1).
	let wday = ((days + 4).rem_euclid(7) + 1) as u8;

	let z = days + 719_468;
	let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
	let doe = (z - era * 146_097) as u64;
	let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
	let y = yoe as i64 + era * 400;
	let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
	let mp = (5 * doy + 2) / 153;
	let day = (doy - (153 * mp + 2) / 5 + 1) as u8;
	let month = if mp < 10 { mp + 3 } else { mp - 9 } as u8;
	let year = (y + if month <= 2 { 1 } else { 0 }) as u32;

	UtcDateTime { year, month, day, wday, hour, min, sec }
}

/// Converts Unix epoch milliseconds to Windows FILETIME (100 ns ticks since 1601-01-01 UTC).
#[inline]
fn unix_millis_to_filetime(unix_ms: u64) -> u64 {
	const EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;
	EPOCH_DIFF_100NS.saturating_add(unix_ms.saturating_mul(10_000))
}

/// Converts Windows FILETIME (100 ns ticks since 1601-01-01 UTC) to Unix epoch milliseconds.
#[inline]
fn filetime_to_unix_millis(ft: u64) -> Option<u64> {
	const EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;
	Some(ft.checked_sub(EPOCH_DIFF_100NS)? / 10_000)
}

/// Converts UTC date/time fields to Unix epoch milliseconds (Howard Hinnant's days_from_civil).
fn utc_to_unix_millis(year: i64, month: u32, day: u32, hour: u32, min: u32, sec: u32) -> Option<u64> {
	if !(1980..=2199).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
		return None;
	}
	if hour > 23 || min > 59 || sec > 59 {
		return None;
	}
	let y = if month <= 2 { year - 1 } else { year };
	let era = y.div_euclid(400);
	let yoe = y - era * 400;
	let m = month as i64;
	let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + day as i64 - 1;
	let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
	let days = era * 146_097 + doe - 719_468;
	if days < 0 {
		return None;
	}
	let secs = (days as u64).checked_mul(86_400)?
		.checked_add(hour as u64 * 3600 + min as u64 * 60 + sec as u64)?;
	secs.checked_mul(1000)
}

#[inline]
fn from_bcd(b: u8) -> Option<u32> {
	let hi = b >> 4;
	let lo = b & 0x0F;
	if hi > 9 || lo > 9 {
		return None;
	}
	Some((hi as u32) * 10 + lo as u32)
}

/// Decodes MC146818 CMOS RTC registers back to Unix epoch milliseconds when they hold a valid date.
fn cmos_rtc_to_unix_millis(cmos: &[u8]) -> Option<u64> {
	if cmos.len() <= 0x32 {
		return None;
	}
	let reg_b = cmos[0x0B];
	let binary = (reg_b & 0x04) != 0;
	let h24 = (reg_b & 0x02) != 0;
	let dec = |b: u8| -> Option<u32> { if binary { Some(b as u32) } else { from_bcd(b) } };

	let sec = dec(cmos[0x00])?;
	let min = dec(cmos[0x02])?;
	let hour_raw = cmos[0x04];
	let hour = if h24 {
		dec(hour_raw)?
	} else {
		let pm = (hour_raw & 0x80) != 0;
		let h12 = dec(hour_raw & 0x7F)?;
		if !(1..=12).contains(&h12) {
			return None;
		}
		match (h12 == 12, pm) {
			(true, false) => 0,
			(true, true) => 12,
			(false, false) => h12,
			(false, true) => h12 + 12,
		}
	};
	let day = dec(cmos[0x07])?;
	let month = dec(cmos[0x08])?;
	let year_lo = dec(cmos[0x09])?;
	let century = dec(cmos[0x32])?;
	let year = century as i64 * 100 + year_lo as i64;
	utc_to_unix_millis(year, month, day, hour, min, sec)
}

#[inline]
fn to_bcd(n: u32) -> u8 {
	let v = n % 100;
	(((v / 10) << 4) | (v % 10)) as u8
}

/// Updates MC146818 CMOS RTC date/time registers to the given UTC timestamp,
/// respecting BCD vs binary (reg 0x0B bit 2) and 12h vs 24h (reg 0x0B bit 1).
fn resync_cmos_rtc(cmos: &mut [u8], unix_ms: u64) -> bool {
	if cmos.len() <= 0x32 {
		return false;
	}
	let dt = unix_millis_to_utc(unix_ms);
	let reg_b = cmos[0x0B];
	let binary = (reg_b & 0x04) != 0;
	let h24 = (reg_b & 0x02) != 0;
	let enc = |n: u32| if binary { n as u8 } else { to_bcd(n) };

	cmos[0x00] = enc(dt.sec as u32);
	cmos[0x02] = enc(dt.min as u32);
	cmos[0x04] = if h24 {
		enc(dt.hour as u32)
	} else {
		let pm = if dt.hour >= 12 { 0x80 } else { 0 };
		let h12 = if dt.hour % 12 == 0 { 12 } else { dt.hour % 12 };
		enc(h12 as u32) | pm
	};
	cmos[0x06] = enc(dt.wday as u32);
	cmos[0x07] = enc(dt.day as u32);
	cmos[0x08] = enc(dt.month as u32);
	cmos[0x09] = enc(dt.year % 100);
	cmos[0x32] = enc(dt.year / 100);
	true
}

#[inline]
fn read_u32_le(ram: &[u8], pa: u64) -> Option<u32> {
	let off = usize::try_from(pa).ok()?;
	let s = ram.get(off..off.checked_add(4)?)?;
	Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

#[inline]
fn read_u64_le(ram: &[u8], pa: u64) -> Option<u64> {
	let off = usize::try_from(pa).ok()?;
	let s = ram.get(off..off.checked_add(8)?)?;
	Some(u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
}

fn translate_va_x86_non_pae(ram: &[u8], cr3: u64, va: u32) -> Option<u64> {
	let pd_base = cr3 & 0xFFFF_F000;
	let pd_idx = ((va >> 22) & 0x3FF) as u64;
	let pde = read_u32_le(ram, pd_base.checked_add(pd_idx * 4)?)? as u64;
	if pde & 1 == 0 {
		return None;
	}
	if pde & 0x80 != 0 {
		let base = (pde & 0xFFC0_0000) | (((pde >> 13) & 0xFF) << 32);
		return Some(base | ((va as u64) & 0x003F_FFFF));
	}
	let pt_base = pde & 0xFFFF_F000;
	let pt_idx = ((va >> 12) & 0x3FF) as u64;
	let pte = read_u32_le(ram, pt_base.checked_add(pt_idx * 4)?)? as u64;
	if pte & 1 == 0 {
		return None;
	}
	Some((pte & 0xFFFF_F000) | ((va as u64) & 0xFFF))
}

fn translate_va_x86_pae(ram: &[u8], cr3: u64, va: u32) -> Option<u64> {
	let pdpt_base = cr3 & 0xFFFF_FFE0;
	let pdpt_idx = ((va >> 30) & 0x3) as u64;
	let pdpte = read_u64_le(ram, pdpt_base.checked_add(pdpt_idx * 8)?)?;
	if pdpte & 1 == 0 {
		return None;
	}
	let pd_base = pdpte & 0x000F_FFFF_FFFF_F000;
	let pd_idx = ((va >> 21) & 0x1FF) as u64;
	let pde = read_u64_le(ram, pd_base.checked_add(pd_idx * 8)?)?;
	if pde & 1 == 0 {
		return None;
	}
	if pde & 0x80 != 0 {
		return Some((pde & 0x000F_FFFF_FFE0_0000) | ((va as u64) & 0x001F_FFFF));
	}
	let pt_base = pde & 0x000F_FFFF_FFFF_F000;
	let pt_idx = ((va >> 12) & 0x1FF) as u64;
	let pte = read_u64_le(ram, pt_base.checked_add(pt_idx * 8)?)?;
	if pte & 1 == 0 {
		return None;
	}
	Some((pte & 0x000F_FFFF_FFFF_F000) | ((va as u64) & 0xFFF))
}

fn translate_va_x64(ram: &[u8], cr3: u64, va: u64) -> Option<u64> {
	let pml4_base = cr3 & 0x000F_FFFF_FFFF_F000;
	let pml4e = read_u64_le(ram, pml4_base.checked_add(((va >> 39) & 0x1FF) * 8)?)?;
	if pml4e & 1 == 0 {
		return None;
	}
	let pdpt_base = pml4e & 0x000F_FFFF_FFFF_F000;
	let pdpte = read_u64_le(ram, pdpt_base.checked_add(((va >> 30) & 0x1FF) * 8)?)?;
	if pdpte & 1 == 0 {
		return None;
	}
	if pdpte & 0x80 != 0 {
		return Some((pdpte & 0x000F_FFFF_C000_0000) | (va & 0x3FFF_FFFF));
	}
	let pd_base = pdpte & 0x000F_FFFF_FFFF_F000;
	let pde = read_u64_le(ram, pd_base.checked_add(((va >> 21) & 0x1FF) * 8)?)?;
	if pde & 1 == 0 {
		return None;
	}
	if pde & 0x80 != 0 {
		return Some((pde & 0x000F_FFFF_FFE0_0000) | (va & 0x001F_FFFF));
	}
	let pt_base = pde & 0x000F_FFFF_FFFF_F000;
	let pte = read_u64_le(ram, pt_base.checked_add(((va >> 12) & 0x1FF) * 8)?)?;
	if pte & 1 == 0 {
		return None;
	}
	Some((pte & 0x000F_FFFF_FFFF_F000) | (va & 0xFFF))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct KuserSharedDataInfo {
	pa: u64,
	nt_major: u32,
	system_time_ft: u64,
}

/// Translates Windows `KUSER_SHARED_DATA` through the guest CR3 page tables and validates
/// `NtMajorVersion`, `NtMinorVersion`, and `SystemTime.High1Time == High2Time`.
fn detect_kuser_shared_data(ram: &[u8], cr0: u64, cr3: u64, cr4: u64, efer: u64) -> Option<KuserSharedDataInfo> {
	if (cr0 & 0x8000_0000) == 0 || cr3 == 0 {
		return None;
	}
	const KUSER_VA_32: u32 = 0xFFDF_0000;
	const KUSER_VA_64: u64 = 0xFFFF_F780_0000_0000;
	const KUSER_SYSTEM_TIME_OFF: u64 = 0x14;
	const KUSER_NT_MAJOR_OFF: u64 = 0x26C;
	const KUSER_NT_MINOR_OFF: u64 = 0x270;

	let pa = if (efer & 0x400) != 0 {
		translate_va_x64(ram, cr3, KUSER_VA_64)
	} else if (cr4 & 0x20) != 0 {
		translate_va_x86_pae(ram, cr3, KUSER_VA_32)
	} else {
		translate_va_x86_non_pae(ram, cr3, KUSER_VA_32)
	}?;
	let (nt_major, nt_minor, low, high1, high2) = (
		read_u32_le(ram, pa + KUSER_NT_MAJOR_OFF)?,
		read_u32_le(ram, pa + KUSER_NT_MINOR_OFF)?,
		read_u32_le(ram, pa + KUSER_SYSTEM_TIME_OFF)?,
		read_u32_le(ram, pa + KUSER_SYSTEM_TIME_OFF + 4)? as i32,
		read_u32_le(ram, pa + KUSER_SYSTEM_TIME_OFF + 8)? as i32,
	);
	if !(3..=10).contains(&nt_major) || nt_minor > 3 || high1 == 0 || high1 != high2 {
		return None;
	}
	let system_time_ft = ((high1 as u32 as u64) << 32) | (low as u64);
	Some(KuserSharedDataInfo { pa, nt_major, system_time_ft })
}

/// Writes `SystemTime` (+0x14 LowPart, +0x18 High1Time, +0x1C High2Time) in `KUSER_SHARED_DATA`
/// without touching `InterruptTime` or `TickCount`.
fn write_kuser_system_time(ram: &mut [u8], kuser: KuserSharedDataInfo, unix_ms: u64) {
	const KUSER_SYSTEM_TIME_OFF: u64 = 0x14;
	let ft = unix_millis_to_filetime(unix_ms);
	let low = (ft as u32).to_le_bytes();
	let high = ((ft >> 32) as i32).to_le_bytes();
	let base = (kuser.pa + KUSER_SYSTEM_TIME_OFF) as usize;
	ram[base..base + 4].copy_from_slice(&low);
	ram[base + 4..base + 8].copy_from_slice(&high);
	ram[base + 8..base + 12].copy_from_slice(&high);
}

/// Updates the BIOS Data Area timer tick counter at 0x046C (ticks since midnight UTC at ~18.2065 Hz)
/// for real-mode / Win9x guests when BIOS IVT entries look initialized.
fn resync_bda_timer_ticks(ram: &mut [u8], unix_ms: u64) -> bool {
	if ram.len() < 0x0500 {
		return false;
	}
	let ivt_vec_valid = |off: usize| -> bool {
		let v = u32::from_le_bytes([ram[off], ram[off + 1], ram[off + 2], ram[off + 3]]);
		v != 0 && v != 0xFFFF_FFFF
	};
	if !ivt_vec_valid(0x20) && !ivt_vec_valid(0x40) && !ivt_vec_valid(0x68) {
		return false;
	}
	let ms_of_day = unix_ms % 86_400_000;
	let ticks = ((ms_of_day as f64) * 0.0182065) as u32;
	ram[0x046C..0x0470].copy_from_slice(&ticks.to_le_bytes());
	true
}

/// Resyncs (or preserves, per `policy`) guest wall clock to an explicit UTC Unix timestamp.
pub fn resync_wall_clock_on_restore_with_policy_at(
	ram: &mut [u8],
	cmos: &mut [u8],
	cr0: u64,
	cr3: u64,
	cr4: u64,
	efer: u64,
	unix_ms: u64,
	policy: WallClockResyncPolicy,
) -> WallClockResyncReport {
	let kuser = detect_kuser_shared_data(ram, cr0, cr3, cr4, efer);
	let nt_major = kuser.map(|k| k.nt_major);
	let preserve = match policy {
		WallClockResyncPolicy::ForceLive => false,
		WallClockResyncPolicy::PreserveSnapshot => true,
		WallClockResyncPolicy::Auto => nt_major.is_some_and(|m| m >= 6),
	};
	if preserve {
		// Anchor CMOS RTC reads to the snapshot's own timestamp (preferring KUSER_SHARED_DATA
		// since some snapshots like tinyvista have zeroed cmosRam) so the clock advances smoothly
		// from the saved instant without tripping armed NT 6+/10+ display-off/idle timers.
		let cmos_ts = cmos_rtc_to_unix_millis(cmos);
		let kuser_ts = kuser.and_then(|k| filetime_to_unix_millis(k.system_time_ft));
		let anchor_ms = kuser_ts.or(cmos_ts);
		let cmos_updated = if cmos_ts.is_none() {
			if let Some(anchor) = anchor_ms {
				resync_cmos_rtc(cmos, anchor)
			} else {
				false
			}
		} else {
			false
		};
		let rtc_offset_ms = anchor_ms
			.map(|a| (a as i128 - unix_ms as i128).clamp(i64::MIN as i128, i64::MAX as i128) as i64)
			.unwrap_or(0);
		return WallClockResyncReport {
			cmos_updated,
			kuser_patched: false,
			bda_updated: false,
			preserved_snapshot_clock: true,
			rtc_offset_ms,
			nt_major,
		};
	}

	let cmos_updated = resync_cmos_rtc(cmos, unix_ms);
	let kuser_patched = if let Some(k) = kuser {
		write_kuser_system_time(ram, k, unix_ms);
		true
	} else {
		false
	};
	let bda_updated = if !kuser_patched { resync_bda_timer_ticks(ram, unix_ms) } else { false };
	WallClockResyncReport {
		cmos_updated,
		kuser_patched,
		bda_updated,
		preserved_snapshot_clock: false,
		rtc_offset_ms: 0,
		nt_major,
	}
}

/// Resyncs guest wall clock (MC146818 CMOS RTC, NT `KUSER_SHARED_DATA.SystemTime`, or BIOS BDA
/// tick counter at `0x046C`) using `WallClockResyncPolicy::Auto`.
pub fn resync_wall_clock_on_restore_at(
	ram: &mut [u8],
	cmos: &mut [u8],
	cr0: u64,
	cr3: u64,
	cr4: u64,
	efer: u64,
	unix_ms: u64,
) -> WallClockResyncReport {
	resync_wall_clock_on_restore_with_policy_at(
		ram,
		cmos,
		cr0,
		cr3,
		cr4,
		efer,
		unix_ms,
		WallClockResyncPolicy::Auto,
	)
}

fn default_wall_clock_resync_policy() -> WallClockResyncPolicy {
	#[cfg(not(target_arch = "wasm32"))]
	if let Ok(val) = std::env::var("VIBE_CLOCK_RESYNC") {
		let low = val.trim().to_ascii_lowercase();
		if matches!(low.as_str(), "1" | "true" | "live" | "force") {
			return WallClockResyncPolicy::ForceLive;
		}
		if matches!(low.as_str(), "0" | "false" | "preserve" | "snapshot") {
			return WallClockResyncPolicy::PreserveSnapshot;
		}
	}
	WallClockResyncPolicy::Auto
}

/// Resyncs guest wall clock after restoring a VDS1 snapshot using `crate::clock::unix_millis()`
/// and `VIBE_CLOCK_RESYNC` (`auto` default, `1`/`live`/`force`, or `0`/`preserve`/`snapshot`).
pub fn resync_wall_clock_on_restore(
	ram: &mut [u8],
	cmos: &mut [u8],
	cr0: u64,
	cr3: u64,
	cr4: u64,
	efer: u64,
) -> WallClockResyncReport {
	resync_wall_clock_on_restore_with_policy_at(
		ram,
		cmos,
		cr0,
		cr3,
		cr4,
		efer,
		crate::clock::unix_millis(),
		default_wall_clock_resync_policy(),
	)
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

	#[test]
	fn resync_cmos_rtc_supports_bcd24_binary24_and_bcd12_pm() {
		// 2026-12-28 15:04:05 UTC (Monday = 2 in MC146818 Sun=1..Sat=7)
		// Days from 1970-01-01 to 2026-12-28:
		// 56 full years (14 leap years: 72,76,80,84,88,92,96,00,04,08,12,16,20,24) = 20454
		// 2026 is not leap; Jan..Nov = 334, + 27 = 361; total days = 20815.
		let unix_ms: u64 = (20_815u64 * 86_400 + 15 * 3600 + 4 * 60 + 5) * 1000;
		let dt = unix_millis_to_utc(unix_ms);
		assert_eq!(dt, UtcDateTime { year: 2026, month: 12, day: 28, wday: 2, hour: 15, min: 4, sec: 5 });

		// BCD 24h (reg 0x0B = 0x02)
		let mut cmos = [0u8; 128];
		cmos[0x0B] = 0x02;
		assert!(resync_cmos_rtc(&mut cmos, unix_ms));
		assert_eq!(cmos[0x00], 0x05);
		assert_eq!(cmos[0x02], 0x04);
		assert_eq!(cmos[0x04], 0x15);
		assert_eq!(cmos[0x06], 0x02);
		assert_eq!(cmos[0x07], 0x28);
		assert_eq!(cmos[0x08], 0x12);
		assert_eq!(cmos[0x09], 0x26);
		assert_eq!(cmos[0x32], 0x20);

		// Binary 24h (reg 0x0B = 0x06)
		cmos[0x0B] = 0x06;
		assert!(resync_cmos_rtc(&mut cmos, unix_ms));
		assert_eq!(cmos[0x00], 5);
		assert_eq!(cmos[0x02], 4);
		assert_eq!(cmos[0x04], 15);
		assert_eq!(cmos[0x06], 2);
		assert_eq!(cmos[0x07], 28);
		assert_eq!(cmos[0x08], 12);
		assert_eq!(cmos[0x09], 26);
		assert_eq!(cmos[0x32], 20);

		// BCD 12h PM (reg 0x0B = 0x00): 15:04 -> 0x83
		cmos[0x0B] = 0x00;
		assert!(resync_cmos_rtc(&mut cmos, unix_ms));
		assert_eq!(cmos[0x04], 0x83);
	}

	#[test]
	fn resync_patches_kuser_shared_data_x86_non_pae() {
		let mut ram = vec![0u8; 0x8000];
		let mut cmos = [0u8; 128];
		cmos[0x0B] = 0x02;

		let pd = 0x1000usize;
		let pt = 0x2000usize;
		let kuser = 0x3000usize;
		let va = 0xFFDF_0000u32;
		let pd_idx = ((va >> 22) & 0x3FF) as usize;
		let pt_idx = ((va >> 12) & 0x3FF) as usize;

		ram[pd + pd_idx * 4..pd + pd_idx * 4 + 4].copy_from_slice(&((pt as u32) | 1).to_le_bytes());
		ram[pt + pt_idx * 4..pt + pt_idx * 4 + 4].copy_from_slice(&((kuser as u32) | 1).to_le_bytes());

		// Populate valid NT 5.1 KUSER_SHARED_DATA fields.
		ram[kuser + 0x08..kuser + 0x0C].copy_from_slice(&0x1122_3344u32.to_le_bytes()); // InterruptTime Low
		ram[kuser + 0x14..kuser + 0x18].copy_from_slice(&0x0000_0001u32.to_le_bytes()); // old Low
		ram[kuser + 0x18..kuser + 0x1C].copy_from_slice(&0x01C5_0000u32.to_le_bytes()); // old High1
		ram[kuser + 0x1C..kuser + 0x20].copy_from_slice(&0x01C5_0000u32.to_le_bytes()); // old High2
		ram[kuser + 0x26C..kuser + 0x270].copy_from_slice(&5u32.to_le_bytes()); // NtMajorVersion
		ram[kuser + 0x270..kuser + 0x274].copy_from_slice(&1u32.to_le_bytes()); // NtMinorVersion

		let unix_ms: u64 = 1_798_470_245_000;
		let report = resync_wall_clock_on_restore_at(&mut ram, &mut cmos, 0x8000_0001, pd as u64, 0, 0, unix_ms);
		assert!(report.cmos_updated);
		assert!(report.kuser_patched);
		assert!(!report.bda_updated);

		let ft = unix_millis_to_filetime(unix_ms);
		assert_eq!(read_u32_le(&ram, (kuser + 0x08) as u64), Some(0x1122_3344)); // InterruptTime untouched
		assert_eq!(read_u32_le(&ram, (kuser + 0x14) as u64), Some(ft as u32));
		assert_eq!(read_u32_le(&ram, (kuser + 0x18) as u64), Some((ft >> 32) as u32));
		assert_eq!(read_u32_le(&ram, (kuser + 0x1C) as u64), Some((ft >> 32) as u32));
	}

	#[test]
	fn resync_preserves_nt10_snapshot_clock_by_default_and_supports_force_live() {
		let mut ram = vec![0u8; 0x8000];
		let mut cmos = [0u8; 128];
		cmos[0x0B] = 0x02;

		let pml4 = 0x1000usize;
		let pdpt = 0x2000usize;
		let pd = 0x3000usize;
		let pt = 0x4000usize;
		let kuser = 0x5000usize;
		let va = 0xFFFF_F780_0000_0000u64;

		let pml4_idx = ((va >> 39) & 0x1FF) as usize;
		let pdpt_idx = ((va >> 30) & 0x1FF) as usize;
		let pd_idx = ((va >> 21) & 0x1FF) as usize;
		let pt_idx = ((va >> 12) & 0x1FF) as usize;

		ram[pml4 + pml4_idx * 8..pml4 + pml4_idx * 8 + 8].copy_from_slice(&((pdpt as u64) | 1).to_le_bytes());
		ram[pdpt + pdpt_idx * 8..pdpt + pdpt_idx * 8 + 8].copy_from_slice(&((pd as u64) | 1).to_le_bytes());
		ram[pd + pd_idx * 8..pd + pd_idx * 8 + 8].copy_from_slice(&((pt as u64) | 1).to_le_bytes());
		ram[pt + pt_idx * 8..pt + pt_idx * 8 + 8].copy_from_slice(&((kuser as u64) | 1).to_le_bytes());

		// Snapshot taken 12 hours earlier.
		let snap_ms: u64 = 1_798_470_245_000;
		let live_ms: u64 = snap_ms + 12 * 3_600_000;
		let snap_ft = unix_millis_to_filetime(snap_ms);
		ram[kuser + 0x14..kuser + 0x18].copy_from_slice(&(snap_ft as u32).to_le_bytes());
		ram[kuser + 0x18..kuser + 0x1C].copy_from_slice(&((snap_ft >> 32) as u32).to_le_bytes());
		ram[kuser + 0x1C..kuser + 0x20].copy_from_slice(&((snap_ft >> 32) as u32).to_le_bytes());
		ram[kuser + 0x26C..kuser + 0x270].copy_from_slice(&10u32.to_le_bytes());
		ram[kuser + 0x270..kuser + 0x274].copy_from_slice(&0u32.to_le_bytes());

		// Auto policy preserves NT 10 snapshot clock and anchors rtc_offset_ms to -12h.
		// Also populates zeroed cmosRam from KUSER_SHARED_DATA.SystemTime (tinyvista pattern).
		let report = resync_wall_clock_on_restore_at(&mut ram, &mut cmos, 0x8000_0001, pml4 as u64, 0x20, 0x500, live_ms);
		assert!(report.preserved_snapshot_clock);
		assert!(report.cmos_updated);
		assert!(!report.kuser_patched);
		assert!(!report.bda_updated);
		assert_eq!(report.nt_major, Some(10));
		assert_eq!(report.rtc_offset_ms, -(12 * 3_600_000));
		assert_eq!(read_u32_le(&ram, (kuser + 0x14) as u64), Some(snap_ft as u32));
		assert_eq!(cmos_rtc_to_unix_millis(&cmos), Some((snap_ms / 1000) * 1000));

		// ForceLive opt-in still patches KUSER_SHARED_DATA and CMOS to live host UTC.
		let live_report = resync_wall_clock_on_restore_with_policy_at(
			&mut ram,
			&mut cmos,
			0x8000_0001,
			pml4 as u64,
			0x20,
			0x500,
			live_ms,
			WallClockResyncPolicy::ForceLive,
		);
		assert!(!live_report.preserved_snapshot_clock);
		assert!(live_report.cmos_updated);
		assert!(live_report.kuser_patched);
		assert_eq!(live_report.rtc_offset_ms, 0);
		let live_ft = unix_millis_to_filetime(live_ms);
		assert_eq!(read_u32_le(&ram, (kuser + 0x14) as u64), Some(live_ft as u32));
		assert_eq!(read_u32_le(&ram, (kuser + 0x18) as u64), Some((live_ft >> 32) as u32));
		assert_eq!(read_u32_le(&ram, (kuser + 0x1C) as u64), Some((live_ft >> 32) as u32));
	}

	#[test]
	fn resync_cmos_roundtrip_and_nt6_preservation() {
		// 2026-12-28 15:04:05 UTC across BCD 24h, binary 24h, and BCD 12h PM.
		let unix_ms: u64 = (20_815u64 * 86_400 + 15 * 3600 + 4 * 60 + 5) * 1000;
		for reg_b in [0x02u8, 0x06, 0x00] {
			let mut cmos = [0u8; 128];
			cmos[0x0B] = reg_b;
			assert!(resync_cmos_rtc(&mut cmos, unix_ms));
			assert_eq!(cmos_rtc_to_unix_millis(&cmos), Some(unix_ms), "regB={reg_b:#x}");
		}

		// NT 6.1 (Windows 7) also preserves snapshot clock under Auto policy without overwriting valid CMOS.
		let mut ram = vec![0u8; 0x8000];
		let mut cmos = [0u8; 128];
		cmos[0x0B] = 0x02;
		let pd = 0x1000usize;
		let pt = 0x2000usize;
		let kuser = 0x3000usize;
		let va = 0xFFDF_0000u32;
		ram[pd + ((va >> 22) & 0x3FF) as usize * 4..][..4].copy_from_slice(&((pt as u32) | 1).to_le_bytes());
		ram[pt + ((va >> 12) & 0x3FF) as usize * 4..][..4].copy_from_slice(&((kuser as u32) | 1).to_le_bytes());
		let snap_ms = unix_ms;
		let live_ms = unix_ms + 5 * 3_600_000;
		let ft = unix_millis_to_filetime(snap_ms);
		ram[kuser + 0x14..kuser + 0x18].copy_from_slice(&(ft as u32).to_le_bytes());
		ram[kuser + 0x18..kuser + 0x1C].copy_from_slice(&((ft >> 32) as u32).to_le_bytes());
		ram[kuser + 0x1C..kuser + 0x20].copy_from_slice(&((ft >> 32) as u32).to_le_bytes());
		ram[kuser + 0x26C..kuser + 0x270].copy_from_slice(&6u32.to_le_bytes());
		ram[kuser + 0x270..kuser + 0x274].copy_from_slice(&1u32.to_le_bytes());
		assert!(resync_cmos_rtc(&mut cmos, snap_ms));
		let report = resync_wall_clock_on_restore_at(&mut ram, &mut cmos, 0x8000_0001, pd as u64, 0, 0, live_ms);
		assert!(report.preserved_snapshot_clock);
		assert!(!report.cmos_updated);
		assert!(!report.kuser_patched);
		assert_eq!(report.nt_major, Some(6));
		assert_eq!(report.rtc_offset_ms, -(5 * 3_600_000));
	}

	#[test]
	fn resync_does_not_corrupt_non_windows_ram_or_zeroed_ivt() {
		let mut ram = vec![0u8; 0x8000];
		let mut cmos = [0u8; 128];
		cmos[0x0B] = 0x02;

		// Zeroed RAM with paging on: no false positive KUSER or BDA patch.
		let report = resync_wall_clock_on_restore_at(&mut ram, &mut cmos, 0x8000_0001, 0x1000, 0, 0, 1_798_470_245_000);
		assert!(report.cmos_updated);
		assert!(!report.kuser_patched);
		assert!(!report.bda_updated);
		assert!(ram.iter().all(|&b| b == 0));

		// Mismatched High1Time != High2Time at translated page: rejected safely.
		let pd = 0x1000usize;
		let pt = 0x2000usize;
		let kuser = 0x3000usize;
		let va = 0xFFDF_0000u32;
		let pd_idx = ((va >> 22) & 0x3FF) as usize;
		let pt_idx = ((va >> 12) & 0x3FF) as usize;
		ram[pd + pd_idx * 4..pd + pd_idx * 4 + 4].copy_from_slice(&((pt as u32) | 1).to_le_bytes());
		ram[pt + pt_idx * 4..pt + pt_idx * 4 + 4].copy_from_slice(&((kuser as u32) | 1).to_le_bytes());
		ram[kuser + 0x18..kuser + 0x1C].copy_from_slice(&0x01C5_0001u32.to_le_bytes());
		ram[kuser + 0x1C..kuser + 0x20].copy_from_slice(&0x01C5_0002u32.to_le_bytes());
		ram[kuser + 0x26C..kuser + 0x270].copy_from_slice(&5u32.to_le_bytes());
		ram[kuser + 0x270..kuser + 0x274].copy_from_slice(&1u32.to_le_bytes());
		let report2 = resync_wall_clock_on_restore_at(&mut ram, &mut cmos, 0x8000_0001, pd as u64, 0, 0, 1_798_470_245_000);
		assert!(!report2.kuser_patched);
		assert_eq!(read_u32_le(&ram, (kuser + 0x14) as u64), Some(0));

		// Valid BIOS IVT present (INT 0x10 vector): BDA 0x046C ticks updated.
		ram[0x40..0x44].copy_from_slice(&0xF000_1234u32.to_le_bytes());
		let unix_ms: u64 = (20_815u64 * 86_400 + 3600) * 1000; // 01:00:00 UTC
		let report3 = resync_wall_clock_on_restore_at(&mut ram, &mut cmos, 0, 0, 0, 0, unix_ms);
		assert!(!report3.kuser_patched);
		assert!(report3.bda_updated);
		let expected_ticks = (3_600_000.0 * 0.0182065) as u32;
		assert_eq!(read_u32_le(&ram, 0x046C), Some(expected_ticks));
	}
}
