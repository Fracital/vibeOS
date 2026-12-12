//! Named Binary Tag values in the three encodings the protocols use: Java's big-endian form,
//! Bedrock's little-endian form (block state hashes) and Bedrock's network form (little-endian
//! with VarInt lengths and ZigZag VarInt ints). Values also come from minecraft-data's JSON,
//! where every tag is `{"type": ..., "value": ...}`.

use crate::proto::{ProtoError, Reader, Result};

#[derive(Clone, Debug, PartialEq)]
pub enum Tag {
	Byte(i8),
	Short(i16),
	Int(i32),
	Long(i64),
	Float(f32),
	Double(f64),
	ByteArray(Vec<u8>),
	String(String),
	List(u8, Vec<Tag>),
	Compound(Vec<(String, Tag)>),
	IntArray(Vec<i32>),
	LongArray(Vec<i64>),
}

/// Which byte layout to read or write.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Flavor {
	/// Java Edition
	Big,
	/// Bedrock files and block state hashes
	Little,
	/// Bedrock packets
	Network,
}

fn err<T>(m: &str) -> Result<T> {
	Err(ProtoError(m.into()))
}

impl Tag {
	pub fn id(&self) -> u8 {
		match self {
			Tag::Byte(_) => 1,
			Tag::Short(_) => 2,
			Tag::Int(_) => 3,
			Tag::Long(_) => 4,
			Tag::Float(_) => 5,
			Tag::Double(_) => 6,
			Tag::ByteArray(_) => 7,
			Tag::String(_) => 8,
			Tag::List(..) => 9,
			Tag::Compound(_) => 10,
			Tag::IntArray(_) => 11,
			Tag::LongArray(_) => 12,
		}
	}

	pub fn compound(fields: Vec<(&str, Tag)>) -> Tag {
		Tag::Compound(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
	}

	pub fn string(s: &str) -> Tag {
		Tag::String(s.to_string())
	}

	pub fn get(&self, key: &str) -> Option<&Tag> {
		match self {
			Tag::Compound(f) => f.iter().find(|(k, _)| k == key).map(|(_, v)| v),
			_ => None,
		}
	}

	/// A root tag: type, name (absent for the nameless roots of Java 1.20.2 on), payload.
	pub fn write_root(&self, out: &mut Vec<u8>, name: Option<&str>, f: Flavor) {
		out.push(self.id());
		if let Some(n) = name {
			put_str(out, n, f);
		}
		self.write_payload(out, f);
	}

	pub fn write_payload(&self, out: &mut Vec<u8>, f: Flavor) {
		match self {
			Tag::Byte(v) => out.push(*v as u8),
			Tag::Short(v) => put16(out, *v, f),
			Tag::Int(v) => put_int(out, *v, f),
			Tag::Long(v) => put_long(out, *v, f),
			Tag::Float(v) => put32(out, v.to_bits() as i32, f),
			Tag::Double(v) => put64(out, v.to_bits() as i64, f),
			Tag::ByteArray(b) => {
				put_len(out, b.len(), f);
				out.extend_from_slice(b);
			}
			Tag::String(s) => put_str(out, s, f),
			Tag::List(t, items) => {
				out.push(if items.is_empty() { *t } else { items[0].id() });
				put_len(out, items.len(), f);
				for i in items {
					i.write_payload(out, f);
				}
			}
			Tag::Compound(fields) => {
				for (k, v) in fields {
					out.push(v.id());
					put_str(out, k, f);
					v.write_payload(out, f);
				}
				out.push(0);
			}
			Tag::IntArray(a) => {
				put_len(out, a.len(), f);
				for v in a {
					put_int(out, *v, f);
				}
			}
			Tag::LongArray(a) => {
				put_len(out, a.len(), f);
				for v in a {
					put_long(out, *v, f);
				}
			}
		}
	}

	/// Reads a root tag; `named` says whether a name follows the type. None for TAG_End.
	pub fn read_root(r: &mut Reader, named: bool, f: Flavor) -> Result<Option<Tag>> {
		let t = r.u8()?;
		if t == 0 {
			return Ok(None);
		}
		if named {
			get_str(r, f)?;
		}
		read_payload(r, t, f, 0).map(Some)
	}

	/// The tag a minecraft-data JSON value describes: `{"type": "int", "value": 3}`.
	pub fn from_json(j: &serde_json::Value) -> Option<Tag> {
		let t = j.get("type")?.as_str()?;
		value_from_json(t, j.get("value")?)
	}
}

fn value_from_json(t: &str, v: &serde_json::Value) -> Option<Tag> {
	Some(match t {
		"byte" => Tag::Byte(v.as_i64()? as i8),
		"short" => Tag::Short(v.as_i64()? as i16),
		"int" => Tag::Int(v.as_i64()? as i32),
		// prismarine-nbt keeps a long as [high, low]
		"long" => match v {
			serde_json::Value::Array(a) => Tag::Long((a.first()?.as_i64()? << 32) | (a.get(1)?.as_i64()? & 0xFFFF_FFFF)),
			_ => Tag::Long(v.as_i64()?),
		},
		"float" => Tag::Float(v.as_f64()? as f32),
		"double" => Tag::Double(v.as_f64()?),
		"string" => Tag::String(v.as_str()?.to_string()),
		"byteArray" => Tag::ByteArray(v.as_array()?.iter().map(|x| x.as_i64().unwrap_or(0) as u8).collect()),
		"intArray" => Tag::IntArray(v.as_array()?.iter().map(|x| x.as_i64().unwrap_or(0) as i32).collect()),
		"longArray" => Tag::LongArray(v.as_array()?.iter().filter_map(|x| value_from_json("long", x)).map(|t| if let Tag::Long(l) = t { l } else { 0 }).collect()),
		"compound" => {
			let mut f = Vec::new();
			for (k, x) in v.as_object()? {
				f.push((k.clone(), Tag::from_json(x)?));
			}
			Tag::Compound(f)
		}
		"list" => {
			let inner = v.get("type")?.as_str()?;
			let items = v.get("value")?.as_array()?;
			let id = match inner {
				"end" => 0,
				"byte" => 1,
				"short" => 2,
				"int" => 3,
				"long" => 4,
				"float" => 5,
				"double" => 6,
				"byteArray" => 7,
				"string" => 8,
				"list" => 9,
				"compound" => 10,
				"intArray" => 11,
				"longArray" => 12,
				_ => return None,
			};
			let mut out = Vec::new();
			for x in items {
				out.push(value_from_json(inner, x)?);
			}
			Tag::List(id, out)
		}
		_ => return None,
	})
}

fn put16(out: &mut Vec<u8>, v: i16, f: Flavor) {
	out.extend_from_slice(&if f == Flavor::Big { v.to_be_bytes() } else { v.to_le_bytes() });
}

fn put32(out: &mut Vec<u8>, v: i32, f: Flavor) {
	out.extend_from_slice(&if f == Flavor::Big { v.to_be_bytes() } else { v.to_le_bytes() });
}

fn put64(out: &mut Vec<u8>, v: i64, f: Flavor) {
	out.extend_from_slice(&if f == Flavor::Big { v.to_be_bytes() } else { v.to_le_bytes() });
}

pub fn put_uvar(out: &mut Vec<u8>, mut v: u64) {
	loop {
		if v < 0x80 {
			out.push(v as u8);
			return;
		}
		out.push((v as u8 & 0x7F) | 0x80);
		v >>= 7;
	}
}

fn put_int(out: &mut Vec<u8>, v: i32, f: Flavor) {
	match f {
		Flavor::Network => put_uvar(out, ((v << 1) ^ (v >> 31)) as u32 as u64),
		_ => put32(out, v, f),
	}
}

fn put_long(out: &mut Vec<u8>, v: i64, f: Flavor) {
	match f {
		Flavor::Network => put_uvar(out, ((v << 1) ^ (v >> 63)) as u64),
		_ => put64(out, v, f),
	}
}

fn put_len(out: &mut Vec<u8>, n: usize, f: Flavor) {
	put_int(out, n as i32, f);
}

fn put_str(out: &mut Vec<u8>, s: &str, f: Flavor) {
	match f {
		Flavor::Network => put_uvar(out, s.len() as u64),
		_ => put16(out, s.len() as i16, f),
	}
	out.extend_from_slice(s.as_bytes());
}

pub fn get_uvar(r: &mut Reader) -> Result<u64> {
	let mut v = 0u64;
	for i in 0..10 {
		let b = r.u8()?;
		v |= ((b & 0x7F) as u64) << (7 * i);
		if b & 0x80 == 0 {
			return Ok(v);
		}
	}
	err("VarInt longer than 10 bytes")
}

fn get16(r: &mut Reader, f: Flavor) -> Result<i16> {
	let b: [u8; 2] = r.take(2)?.try_into().unwrap();
	Ok(if f == Flavor::Big { i16::from_be_bytes(b) } else { i16::from_le_bytes(b) })
}

fn get32(r: &mut Reader, f: Flavor) -> Result<i32> {
	let b: [u8; 4] = r.take(4)?.try_into().unwrap();
	Ok(if f == Flavor::Big { i32::from_be_bytes(b) } else { i32::from_le_bytes(b) })
}

fn get64(r: &mut Reader, f: Flavor) -> Result<i64> {
	let b: [u8; 8] = r.take(8)?.try_into().unwrap();
	Ok(if f == Flavor::Big { i64::from_be_bytes(b) } else { i64::from_le_bytes(b) })
}

fn get_int(r: &mut Reader, f: Flavor) -> Result<i32> {
	match f {
		Flavor::Network => {
			let u = get_uvar(r)? as u32;
			Ok(((u >> 1) as i32) ^ -((u & 1) as i32))
		}
		_ => get32(r, f),
	}
}

fn get_long(r: &mut Reader, f: Flavor) -> Result<i64> {
	match f {
		Flavor::Network => {
			let u = get_uvar(r)?;
			Ok(((u >> 1) as i64) ^ -((u & 1) as i64))
		}
		_ => get64(r, f),
	}
}

fn get_len(r: &mut Reader, f: Flavor) -> Result<usize> {
	let n = get_int(r, f)?;
	if !(0..=(1 << 24)).contains(&n) {
		return err("NBT length out of range");
	}
	Ok(n as usize)
}

fn get_str(r: &mut Reader, f: Flavor) -> Result<String> {
	let n = match f {
		Flavor::Network => get_uvar(r)? as usize,
		_ => get16(r, f)? as u16 as usize,
	};
	Ok(String::from_utf8_lossy(r.take(n)?).into_owned())
}

fn read_payload(r: &mut Reader, t: u8, f: Flavor, depth: u32) -> Result<Tag> {
	if depth > 64 {
		return err("NBT nested deeper than 64");
	}
	Ok(match t {
		1 => Tag::Byte(r.i8()?),
		2 => Tag::Short(get16(r, f)?),
		3 => Tag::Int(get_int(r, f)?),
		4 => Tag::Long(get_long(r, f)?),
		5 => Tag::Float(f32::from_bits(get32(r, f)? as u32)),
		6 => Tag::Double(f64::from_bits(get64(r, f)? as u64)),
		7 => {
			let n = get_len(r, f)?;
			Tag::ByteArray(r.take(n)?.to_vec())
		}
		8 => Tag::String(get_str(r, f)?),
		9 => {
			let inner = r.u8()?;
			let n = get_len(r, f)?;
			let mut items = Vec::with_capacity(n.min(1024));
			for _ in 0..n {
				items.push(read_payload(r, inner, f, depth + 1)?);
			}
			Tag::List(inner, items)
		}
		10 => {
			let mut fields = Vec::new();
			loop {
				let ft = r.u8()?;
				if ft == 0 {
					break;
				}
				let k = get_str(r, f)?;
				fields.push((k, read_payload(r, ft, f, depth + 1)?));
			}
			Tag::Compound(fields)
		}
		11 => {
			let n = get_len(r, f)?;
			Tag::IntArray((0..n).map(|_| get_int(r, f)).collect::<Result<_>>()?)
		}
		12 => {
			let n = get_len(r, f)?;
			Tag::LongArray((0..n).map(|_| get_long(r, f)).collect::<Result<_>>()?)
		}
		_ => return err(&format!("unknown NBT tag {t}")),
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn round_trip_in_every_flavor() {
		let t = Tag::compound(vec![
			("name", Tag::string("minecraft:stone")),
			("n", Tag::Int(-300)),
			("l", Tag::Long(1 << 40)),
			("list", Tag::List(8, vec![Tag::string("a"), Tag::string("b")])),
			("arr", Tag::LongArray(vec![1, -1])),
		]);
		for f in [Flavor::Big, Flavor::Little, Flavor::Network] {
			for named in [true, false] {
				let mut b = Vec::new();
				t.write_root(&mut b, named.then_some(""), f);
				let mut r = Reader::new(&b);
				assert_eq!(Tag::read_root(&mut r, named, f).unwrap(), Some(t.clone()), "{f:?} named {named}");
				assert_eq!(r.remaining(), 0);
			}
		}
	}

	#[test]
	fn java_layout_is_big_endian_with_short_string_lengths() {
		let mut b = Vec::new();
		Tag::compound(vec![("a", Tag::Int(1))]).write_root(&mut b, Some(""), Flavor::Big);
		assert_eq!(b, [10, 0, 0, 3, 0, 1, b'a', 0, 0, 0, 1, 0]);
	}

	#[test]
	fn minecraft_data_json() {
		let j: serde_json::Value = serde_json::from_str(r#"{"type":"compound","name":"","value":{"x":{"type":"long","value":[1,2]},"l":{"type":"list","value":{"type":"compound","value":[{"k":{"type":"byte","value":1}}]}}}}"#).unwrap();
		let t = Tag::from_json(&j).unwrap();
		assert_eq!(t.get("x"), Some(&Tag::Long((1 << 32) | 2)));
		assert_eq!(t.get("l"), Some(&Tag::List(10, vec![Tag::compound(vec![("k", Tag::Byte(1))])])));
	}
}
