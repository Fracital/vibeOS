//! Wire types of the Java Edition protocol as 1.12.2 (protocol 340) uses them: VarInt, length
//! prefixed UTF-8 strings, big-endian numbers, the packed block position of 1.8 to 1.13 and the
//! 1.12 item slot (short id, byte count, short damage, NBT).

use std::fmt;

pub const PROTOCOL_VERSION: i32 = 340;
pub const VERSION_NAME: &str = "1.12.2";

#[derive(Debug)]
pub struct ProtoError(pub String);

impl fmt::Display for ProtoError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.write_str(&self.0)
	}
}

impl std::error::Error for ProtoError {}

pub type Result<T> = std::result::Result<T, ProtoError>;

fn err<T>(msg: impl Into<String>) -> Result<T> {
	Err(ProtoError(msg.into()))
}

pub fn put_varint(buf: &mut Vec<u8>, v: i32) {
	let mut u = v as u32;
	loop {
		if u & !0x7F == 0 {
			buf.push(u as u8);
			return;
		}
		buf.push((u as u8 & 0x7F) | 0x80);
		u >>= 7;
	}
}

pub fn varint_len(v: i32) -> usize {
	let u = v as u32;
	match u {
		0..=0x7F => 1,
		0x80..=0x3FFF => 2,
		0x4000..=0x1F_FFFF => 3,
		0x20_0000..=0xFFF_FFFF => 4,
		_ => 5,
	}
}

/// Reads a VarInt from the start of `b`. `Ok(None)` means more bytes are needed.
pub fn peek_varint(b: &[u8]) -> Result<Option<(i32, usize)>> {
	let mut v: u32 = 0;
	for i in 0..5 {
		let Some(&byte) = b.get(i) else { return Ok(None) };
		v |= ((byte & 0x7F) as u32) << (7 * i);
		if byte & 0x80 == 0 {
			return Ok(Some((v as i32, i + 1)));
		}
	}
	err("VarInt longer than 5 bytes")
}

/// Block position packed into a long: x 26 bits, y 12 bits, z 26 bits (1.8 to 1.13 layout).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct BlockPos {
	pub x: i32,
	pub y: i32,
	pub z: i32,
}

impl BlockPos {
	pub fn new(x: i32, y: i32, z: i32) -> Self {
		BlockPos { x, y, z }
	}

	pub fn pack(self) -> i64 {
		((self.x as i64 & 0x3FF_FFFF) << 38) | ((self.y as i64 & 0xFFF) << 26) | (self.z as i64 & 0x3FF_FFFF)
	}

	pub fn unpack(v: i64) -> Self {
		let x = (v >> 38) as i32;
		let y = ((v >> 26) & 0xFFF) as i32;
		let z = ((v << 38) >> 38) as i32;
		BlockPos { x, y: if y >= 0x800 { y - 0x1000 } else { y }, z }
	}

	/// The neighbour on `face` (0 down, 1 up, 2 north, 3 south, 4 west, 5 east).
	pub fn offset(self, face: i32) -> Option<Self> {
		let (dx, dy, dz) = match face {
			0 => (0, -1, 0),
			1 => (0, 1, 0),
			2 => (0, 0, -1),
			3 => (0, 0, 1),
			4 => (-1, 0, 0),
			5 => (1, 0, 0),
			_ => return None,
		};
		Some(BlockPos::new(self.x + dx, self.y + dy, self.z + dz))
	}
}

/// An inventory slot in the 1.12 encoding. `id` -1 is an empty slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Slot {
	pub id: i16,
	pub count: i8,
	pub damage: i16,
}

impl Slot {
	pub const EMPTY: Slot = Slot { id: -1, count: 0, damage: 0 };

	pub fn new(id: i16, count: i8, damage: i16) -> Self {
		Slot { id, count, damage }
	}

	pub fn is_empty(&self) -> bool {
		self.id < 0 || self.count <= 0
	}

	pub fn same_item(&self, o: &Slot) -> bool {
		self.id == o.id && self.damage == o.damage
	}
}

/// An outgoing packet: VarInt id followed by its fields. Framing, compression and encryption
/// happen in the connection writer.
pub struct Packet {
	pub buf: Vec<u8>,
}

impl Packet {
	pub fn new(id: i32) -> Self {
		let mut buf = Vec::with_capacity(64);
		put_varint(&mut buf, id);
		Packet { buf }
	}

	pub fn varint(mut self, v: i32) -> Self {
		put_varint(&mut self.buf, v);
		self
	}

	pub fn string(mut self, s: &str) -> Self {
		put_varint(&mut self.buf, s.len() as i32);
		self.buf.extend_from_slice(s.as_bytes());
		self
	}

	pub fn bytes(mut self, b: &[u8]) -> Self {
		self.buf.extend_from_slice(b);
		self
	}

	pub fn prefixed(mut self, b: &[u8]) -> Self {
		put_varint(&mut self.buf, b.len() as i32);
		self.buf.extend_from_slice(b);
		self
	}

	pub fn u8(mut self, v: u8) -> Self {
		self.buf.push(v);
		self
	}

	pub fn i8(self, v: i8) -> Self {
		self.u8(v as u8)
	}

	pub fn bool(self, v: bool) -> Self {
		self.u8(v as u8)
	}

	pub fn i16(mut self, v: i16) -> Self {
		self.buf.extend_from_slice(&v.to_be_bytes());
		self
	}

	pub fn u16(mut self, v: u16) -> Self {
		self.buf.extend_from_slice(&v.to_be_bytes());
		self
	}

	pub fn i32(mut self, v: i32) -> Self {
		self.buf.extend_from_slice(&v.to_be_bytes());
		self
	}

	pub fn i64(mut self, v: i64) -> Self {
		self.buf.extend_from_slice(&v.to_be_bytes());
		self
	}

	pub fn f32(mut self, v: f32) -> Self {
		self.buf.extend_from_slice(&v.to_be_bytes());
		self
	}

	pub fn f64(mut self, v: f64) -> Self {
		self.buf.extend_from_slice(&v.to_be_bytes());
		self
	}

	pub fn pos(self, p: BlockPos) -> Self {
		self.i64(p.pack())
	}

	pub fn uuid(mut self, u: u128) -> Self {
		self.buf.extend_from_slice(&u.to_be_bytes());
		self
	}

	/// Rotation in 1/256 of a turn.
	pub fn angle(self, degrees: f32) -> Self {
		self.u8(((degrees / 360.0 * 256.0) as i32 & 0xFF) as u8)
	}

	pub fn slot(self, s: Slot) -> Self {
		if s.is_empty() {
			return self.i16(-1);
		}
		// TAG_End: no item NBT
		self.i16(s.id).i8(s.count).i16(s.damage).u8(0)
	}

	pub fn chat(self, json: &serde_json::Value) -> Self {
		self.string(&json.to_string())
	}

	pub fn build(self) -> Vec<u8> {
		self.buf
	}
}

/// Reads the fields of one incoming packet.
pub struct Reader<'a> {
	b: &'a [u8],
	p: usize,
}

impl<'a> Reader<'a> {
	pub fn new(b: &'a [u8]) -> Self {
		Reader { b, p: 0 }
	}

	pub fn remaining(&self) -> usize {
		self.b.len() - self.p
	}

	pub fn take(&mut self, n: usize) -> Result<&'a [u8]> {
		if self.remaining() < n {
			return err(format!("packet ends {} bytes early", n - self.remaining()));
		}
		let s = &self.b[self.p..self.p + n];
		self.p += n;
		Ok(s)
	}

	pub fn varint(&mut self) -> Result<i32> {
		match peek_varint(&self.b[self.p..])? {
			Some((v, n)) => {
				self.p += n;
				Ok(v)
			}
			None => err("packet ends inside a VarInt"),
		}
	}

	pub fn string(&mut self, max_chars: usize) -> Result<String> {
		let n = self.varint()?;
		if n < 0 || n as usize > max_chars * 4 {
			return err(format!("string of {n} bytes over the limit of {max_chars} characters"));
		}
		let s = std::str::from_utf8(self.take(n as usize)?).map_err(|_| ProtoError("string is not UTF-8".into()))?;
		if s.chars().count() > max_chars {
			return err(format!("string over {max_chars} characters"));
		}
		Ok(s.to_string())
	}

	pub fn prefixed(&mut self, max: usize) -> Result<&'a [u8]> {
		let n = self.varint()?;
		if n < 0 || n as usize > max {
			return err(format!("byte array of {n} over the limit of {max}"));
		}
		self.take(n as usize)
	}

	pub fn u8(&mut self) -> Result<u8> {
		Ok(self.take(1)?[0])
	}

	pub fn i8(&mut self) -> Result<i8> {
		Ok(self.u8()? as i8)
	}

	pub fn bool(&mut self) -> Result<bool> {
		Ok(self.u8()? != 0)
	}

	pub fn i16(&mut self) -> Result<i16> {
		Ok(i16::from_be_bytes(self.take(2)?.try_into().unwrap()))
	}

	pub fn u16(&mut self) -> Result<u16> {
		Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()))
	}

	pub fn i32(&mut self) -> Result<i32> {
		Ok(i32::from_be_bytes(self.take(4)?.try_into().unwrap()))
	}

	pub fn i64(&mut self) -> Result<i64> {
		Ok(i64::from_be_bytes(self.take(8)?.try_into().unwrap()))
	}

	pub fn f32(&mut self) -> Result<f32> {
		Ok(f32::from_be_bytes(self.take(4)?.try_into().unwrap()))
	}

	pub fn f64(&mut self) -> Result<f64> {
		Ok(f64::from_be_bytes(self.take(8)?.try_into().unwrap()))
	}

	pub fn pos(&mut self) -> Result<BlockPos> {
		Ok(BlockPos::unpack(self.i64()?))
	}

	pub fn uuid(&mut self) -> Result<u128> {
		Ok(u128::from_be_bytes(self.take(16)?.try_into().unwrap()))
	}

	/// A 1.12 slot. Item NBT is skipped: the server keeps id, count and damage only.
	pub fn slot(&mut self) -> Result<Slot> {
		let id = self.i16()?;
		if id < 0 {
			return Ok(Slot::EMPTY);
		}
		let count = self.i8()?;
		let damage = self.i16()?;
		skip_nbt_root(self)?;
		Ok(Slot { id, count, damage })
	}
}

fn skip_nbt_root(r: &mut Reader) -> Result<()> {
	let tag = r.u8()?;
	if tag == 0 {
		return Ok(());
	}
	let n = r.u16()? as usize;
	r.take(n)?;
	skip_nbt_payload(r, tag, 0)
}

fn skip_nbt_payload(r: &mut Reader, tag: u8, depth: u32) -> Result<()> {
	if depth > 64 {
		return err("NBT nested deeper than 64");
	}
	let len = |r: &mut Reader| -> Result<usize> {
		let n = r.i32()?;
		if n < 0 {
			return err("negative NBT length");
		}
		Ok(n as usize)
	};
	match tag {
		1 => drop(r.take(1)?),
		2 => drop(r.take(2)?),
		3 | 5 => drop(r.take(4)?),
		4 | 6 => drop(r.take(8)?),
		7 => {
			let n = len(r)?;
			r.take(n)?;
		}
		8 => {
			let n = r.u16()? as usize;
			r.take(n)?;
		}
		9 => {
			let inner = r.u8()?;
			let n = len(r)?;
			for _ in 0..n {
				skip_nbt_payload(r, inner, depth + 1)?;
			}
		}
		10 => loop {
			let t = r.u8()?;
			if t == 0 {
				break;
			}
			let n = r.u16()? as usize;
			r.take(n)?;
			skip_nbt_payload(r, t, depth + 1)?;
		},
		11 => {
			let n = len(r)?;
			r.take(n * 4)?;
		}
		12 => {
			let n = len(r)?;
			r.take(n * 8)?;
		}
		_ => return err(format!("unknown NBT tag {tag}")),
	}
	Ok(())
}

/// Hyphenated form of a UUID, as Login Success carries it.
pub fn uuid_string(u: u128) -> String {
	let h = format!("{u:032x}");
	format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

pub fn parse_uuid(s: &str) -> Option<u128> {
	let hex: String = s.chars().filter(|c| *c != '-').collect();
	if hex.len() != 32 {
		return None;
	}
	u128::from_str_radix(&hex, 16).ok()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn varint_round_trip() {
		for v in [0, 1, 127, 128, 255, 25565, 2097151, 2147483647, -1, -2147483648] {
			let mut b = Vec::new();
			put_varint(&mut b, v);
			assert_eq!(b.len(), varint_len(v));
			assert_eq!(peek_varint(&b).unwrap(), Some((v, b.len())));
		}
		let mut b = Vec::new();
		put_varint(&mut b, -1);
		assert_eq!(b, [0xFF, 0xFF, 0xFF, 0xFF, 0x0F]);
	}

	#[test]
	fn position_round_trip() {
		for p in [BlockPos::new(0, 0, 0), BlockPos::new(-1, 255, -1), BlockPos::new(18357644, 831, -20882616), BlockPos::new(-33554432, -2048, 33554431)] {
			assert_eq!(BlockPos::unpack(p.pack()), p);
		}
	}

	#[test]
	fn slot_with_nbt_is_skipped() {
		// diamond sword, count 1, damage 0, {ench:[{id:16s,lvl:1s}]}
		let mut b = Packet::new(0).i16(276).i8(1).i16(0).build();
		b.remove(0);
		b.extend_from_slice(&[10, 0, 0, 9, 0, 4, b'e', b'n', b'c', b'h', 10, 0, 0, 0, 1, 2, 0, 2, b'i', b'd', 0, 16, 2, 0, 3, b'l', b'v', b'l', 0, 1, 0, 0]);
		b.push(0x42);
		let mut r = Reader::new(&b);
		assert_eq!(r.slot().unwrap(), Slot::new(276, 1, 0));
		assert_eq!(r.u8().unwrap(), 0x42);
	}
}
