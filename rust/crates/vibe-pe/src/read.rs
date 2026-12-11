//! Bounds-checked little-endian reads over a byte slice. Every accessor returns `None`
//! instead of panicking when the read would leave the slice, so malformed input can only
//! make a parse shorter, never crash it.

#[inline]
pub fn slice(data: &[u8], off: usize, len: usize) -> Option<&[u8]> {
	let end = off.checked_add(len)?;
	data.get(off..end)
}

#[inline]
pub fn u8_at(data: &[u8], off: usize) -> Option<u8> {
	data.get(off).copied()
}

#[inline]
pub fn u16_at(data: &[u8], off: usize) -> Option<u16> {
	let b = slice(data, off, 2)?;
	Some(u16::from_le_bytes([b[0], b[1]]))
}

#[inline]
pub fn i16_at(data: &[u8], off: usize) -> Option<i16> {
	u16_at(data, off).map(|v| v as i16)
}

#[inline]
pub fn u32_at(data: &[u8], off: usize) -> Option<u32> {
	let b = slice(data, off, 4)?;
	Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

#[inline]
pub fn i32_at(data: &[u8], off: usize) -> Option<i32> {
	u32_at(data, off).map(|v| v as i32)
}

#[inline]
pub fn u64_at(data: &[u8], off: usize) -> Option<u64> {
	let b = slice(data, off, 8)?;
	let mut a = [0u8; 8];
	a.copy_from_slice(b);
	Some(u64::from_le_bytes(a))
}

#[inline]
pub fn u32_be_at(data: &[u8], off: usize) -> Option<u32> {
	let b = slice(data, off, 4)?;
	Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

/// Bytes from `off` up to the first NUL, the end of the data, or `max` bytes, whichever
/// comes first. `None` only when `off` is outside the data.
pub fn cstr(data: &[u8], off: usize, max: usize) -> Option<&[u8]> {
	if off >= data.len() {
		return None;
	}
	let end = off.saturating_add(max).min(data.len());
	let s = &data[off..end];
	let n = s.iter().position(|&b| b == 0).unwrap_or(s.len());
	Some(&s[..n])
}

/// One byte per character (ISO-8859-1), the decoding JavaScript's String.fromCharCode gives
/// a byte, so names compare equal to the TypeScript parsers and no byte is lost.
pub fn latin1(bytes: &[u8]) -> String {
	bytes.iter().map(|&b| b as char).collect()
}

/// UTF-16LE code units from `off` up to a NUL unit or the end of the data. Returns the
/// units and the offset just past the terminator (or the end when unterminated).
pub fn utf16z(data: &[u8], off: usize) -> (Vec<u16>, usize) {
	let mut out = Vec::new();
	let mut pos = off;
	while let Some(ch) = u16_at(data, pos) {
		pos += 2;
		if ch == 0 {
			break;
		}
		out.push(ch);
	}
	(out, pos)
}

/// `count` UTF-16LE code units at `off`, or `None` if they do not fit.
pub fn utf16n(data: &[u8], off: usize, count: usize) -> Option<Vec<u16>> {
	let b = slice(data, off, count.checked_mul(2)?)?;
	Some(b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect())
}

#[inline]
pub fn align4(v: usize) -> usize {
	v.saturating_add(3) & !3
}

#[inline]
pub fn align_up(v: u64, a: u64) -> u64 {
	if a <= 1 {
		return v;
	}
	v.div_ceil(a).saturating_mul(a)
}
