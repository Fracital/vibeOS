//! A ProtoDef interpreter: reads and writes packets from the protocol descriptions in
//! minecraft-data (data/*.json.gz, made by tools/gen_mc_data.py), so one code path speaks every
//! Java version from 1.16.5 on and current Bedrock. Packets are `V` trees named by the
//! description's field names. Encoding fills a field the caller left out with its type's zero
//! (0, false, "", an empty array, an absent option), which is what lets the server write one
//! value for versions whose packets grew fields.

use std::collections::HashMap;

use serde_json::Value;

use crate::nbt::{self, Flavor, Tag};
use crate::proto::{ProtoError, Reader, Result, peek_varint, put_varint};

/// A packet field value.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum V {
	#[default]
	Null,
	Bool(bool),
	I(i64),
	F(f64),
	S(String),
	B(Vec<u8>),
	A(Vec<V>),
	O(Vec<(String, V)>),
	Nbt(Option<Tag>),
	U128(u128),
}

static EMPTY: V = V::O(Vec::new());


impl V {
	pub fn obj<const N: usize>(fields: [(&str, V); N]) -> V {
		V::O(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
	}

	pub fn get(&self, key: &str) -> Option<&V> {
		match self {
			V::O(f) => f.iter().find(|(k, _)| k == key).map(|(_, v)| v),
			_ => None,
		}
	}

	/// Follows `a/b/c` through nested objects.
	pub fn at(&self, path: &str) -> Option<&V> {
		path.split('/').try_fold(self, |v, k| v.get(k))
	}

	pub fn set(&mut self, key: &str, val: V) {
		if let V::O(f) = self {
			match f.iter_mut().find(|(k, _)| k == key) {
				Some((_, v)) => *v = val,
				None => f.push((key.to_string(), val)),
			}
		}
	}

	pub fn i(&self) -> Option<i64> {
		match self {
			V::I(v) => Some(*v),
			V::F(v) => Some(*v as i64),
			V::Bool(b) => Some(*b as i64),
			_ => None,
		}
	}

	pub fn f(&self) -> Option<f64> {
		match self {
			V::F(v) => Some(*v),
			V::I(v) => Some(*v as f64),
			_ => None,
		}
	}

	pub fn s(&self) -> Option<&str> {
		match self {
			V::S(s) => Some(s),
			_ => None,
		}
	}

	pub fn truthy(&self) -> bool {
		match self {
			V::Bool(b) => *b,
			V::I(v) => *v != 0,
			_ => false,
		}
	}

	/// The text a switch compares with its case names.
	fn key(&self) -> String {
		match self {
			V::Bool(b) => b.to_string(),
			V::I(v) => v.to_string(),
			V::F(v) => v.to_string(),
			V::S(s) => s.clone(),
			V::Null => "undefined".into(),
			_ => String::new(),
		}
	}

	/// A V from minecraft-data JSON (login templates): objects, arrays, numbers, strings, and NBT
	/// where an object carries `"type"` with `"value"` and a tag type name.
	pub fn from_json(j: &Value) -> V {
		match j {
			Value::Null => V::Null,
			Value::Bool(b) => V::Bool(*b),
			Value::Number(n) => n.as_i64().map(V::I).unwrap_or_else(|| V::F(n.as_f64().unwrap_or(0.0))),
			Value::String(s) => V::S(s.clone()),
			Value::Array(a) => V::A(a.iter().map(V::from_json).collect()),
			Value::Object(o) => {
				if o.contains_key("type") && o.contains_key("value") && o.get("type").and_then(|t| t.as_str()) == Some("compound") {
					return V::Nbt(Tag::from_json(j));
				}
				V::O(o.iter().map(|(k, v)| (k.clone(), V::from_json(v))).collect())
			}
		}
	}
}

macro_rules! from_int {
	($($t:ty),*) => {$(impl From<$t> for V { fn from(v: $t) -> V { V::I(v as i64) } })*};
}
from_int!(i8, u8, i16, u16, i32, u32, i64, usize);

impl From<f32> for V {
	fn from(v: f32) -> V {
		V::F(v as f64)
	}
}
impl From<f64> for V {
	fn from(v: f64) -> V {
		V::F(v)
	}
}
impl From<bool> for V {
	fn from(v: bool) -> V {
		V::Bool(v)
	}
}
impl From<&str> for V {
	fn from(v: &str) -> V {
		V::S(v.to_string())
	}
}
impl From<String> for V {
	fn from(v: String) -> V {
		V::S(v)
	}
}
impl From<Tag> for V {
	fn from(v: Tag) -> V {
		V::Nbt(Some(v))
	}
}

fn err<T>(m: impl Into<String>) -> Result<T> {
	Err(ProtoError(m.into()))
}

/// The packets of one state and direction (Java) or of the whole protocol (Bedrock).
pub struct Namespace {
	pub ids: HashMap<String, i32>,
	pub names: HashMap<i32, String>,
	packets: HashMap<String, Value>,
	local: HashMap<String, Value>,
}

impl Namespace {
	fn new(ids: HashMap<String, i32>, packets: HashMap<String, Value>, local: HashMap<String, Value>) -> Self {
		let names = ids.iter().map(|(k, v)| (*v, k.clone())).collect();
		Namespace { ids, names, packets, local }
	}

	pub fn has(&self, name: &str) -> bool {
		self.ids.contains_key(name)
	}
}

pub struct Protocol {
	global: HashMap<String, Value>,
	pub bedrock: bool,
	spaces: HashMap<(String, String), Namespace>,
}

fn obj_map(v: Option<&Value>) -> HashMap<String, Value> {
	v.and_then(|v| v.as_object()).map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default()
}

impl Protocol {
	/// The `proto` object of a java-N data file.
	pub fn java(j: &Value) -> Protocol {
		let mut spaces = HashMap::new();
		for (state, dirs) in j["states"].as_object().into_iter().flatten() {
			for (dir, ns) in dirs.as_object().into_iter().flatten() {
				let ids = ns["ids"].as_object().into_iter().flatten().map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0) as i32)).collect();
				spaces.insert((state.clone(), dir.clone()), Namespace::new(ids, obj_map(ns.get("packets")), obj_map(ns.get("types"))));
			}
		}
		Protocol { global: obj_map(j.get("types")), bedrock: false, spaces }
	}

	/// The `proto` object of a bedrock-N data file.
	pub fn bedrock(j: &Value) -> Protocol {
		let ids: HashMap<String, i32> = j["ids"].as_object().into_iter().flatten().map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0) as i32)).collect();
		let packets = ids.keys().map(|k| (k.clone(), Value::String(format!("packet_{k}")))).collect();
		let mut spaces = HashMap::new();
		spaces.insert(("game".to_string(), "both".to_string()), Namespace::new(ids, packets, HashMap::new()));
		Protocol { global: obj_map(j.get("types")), bedrock: true, spaces }
	}

	pub fn space(&self, state: &str, dir: &str) -> Option<&Namespace> {
		self.spaces.get(&(state.to_string(), dir.to_string()))
	}

	/// Packet id and fields of `name`. Fails when the version has no such packet.
	pub fn encode(&self, state: &str, dir: &str, name: &str, v: &V) -> Result<Vec<u8>> {
		let ns = self.space(state, dir).ok_or_else(|| ProtoError(format!("no state {state} {dir}")))?;
		let id = *ns.ids.get(name).ok_or_else(|| ProtoError(format!("no packet {name} in {state} {dir}")))?;
		let ty = &ns.packets[name];
		let mut e = Codec { g: &self.global, l: &ns.local, bedrock: self.bedrock };
		let mut out = Vec::with_capacity(64);
		put_varint(&mut out, id);
		let mut stack = Vec::new();
		e.enc(ty, Some(v), &mut stack, &mut out)?;
		Ok(out)
	}

	/// Name and fields of a packet (id and fields as on the wire).
	pub fn decode(&self, state: &str, dir: &str, p: &[u8]) -> Result<(String, V)> {
		let ns = self.space(state, dir).ok_or_else(|| ProtoError(format!("no state {state} {dir}")))?;
		let (id, n) = peek_varint(p)?.ok_or_else(|| ProtoError("empty packet".into()))?;
		// a Bedrock header carries sub-client ids above the 10-bit packet id
		let id = if self.bedrock { id & 0x3FF } else { id };
		let name = ns.names.get(&id).ok_or_else(|| ProtoError(format!("packet 0x{id:02X} not handled")))?;
		let ty = &ns.packets[name];
		let d = Codec { g: &self.global, l: &ns.local, bedrock: self.bedrock };
		let mut r = Reader::new(&p[n..]);
		let mut frames = Vec::new();
		let v = d.dec(ty, &mut r, &mut frames)?;
		Ok((name.clone(), v))
	}
}

struct Codec<'a> {
	g: &'a HashMap<String, Value>,
	l: &'a HashMap<String, Value>,
	bedrock: bool,
}

fn opt<'a>(p: &'a Value, k: &str) -> Option<&'a Value> {
	p.get(k)
}

fn parse_num(k: &str) -> Option<i64> {
	if let Some(h) = k.strip_prefix("0x") {
		return i64::from_str_radix(h, 16).ok();
	}
	k.parse().ok()
}

fn zz32(v: i64) -> u64 {
	let v = v as i32;
	((v << 1) ^ (v >> 31)) as u32 as u64
}

fn zz64(v: i64) -> u64 {
	((v << 1) ^ (v >> 63)) as u64
}

fn uuid_of(v: Option<&V>) -> u128 {
	match v {
		Some(V::U128(u)) => *u,
		Some(V::S(s)) => crate::proto::parse_uuid(s).unwrap_or(0),
		_ => 0,
	}
}

impl<'a> Codec<'a> {
	fn resolve(&self, name: &str) -> Option<&'a Value> {
		self.l.get(name).or_else(|| self.g.get(name))
	}

	/// The value at `path` (from a switch's compareTo or an array's count) seen from the
	/// innermost container on `stack`.
	fn lookup<'v>(stack: &[&'v V], path: &str) -> Option<&'v V> {
		let mut depth = stack.len().checked_sub(1)?;
		let mut cur: Option<&V> = None;
		for seg in path.split('/') {
			match seg {
				".." => depth = depth.checked_sub(1)?,
				"" | "." => {}
				name => {
					cur = Some(match cur {
						None => stack[depth].get(name)?,
						Some(c) => c.get(name)?,
					})
				}
			}
		}
		cur
	}

	fn enc<'v>(&mut self, ty: &Value, v: Option<&'v V>, stack: &mut Vec<&'v V>, out: &mut Vec<u8>) -> Result<()> {
		let v = v.filter(|x| !matches!(x, V::Null));
		match ty {
			Value::String(name) => self.enc_named(name, v, stack, out),
			Value::Array(a) if a.len() == 2 => {
				let kind = a[0].as_str().unwrap_or("");
				self.enc_param(kind, &a[1], v, stack, out)
			}
			_ => err(format!("bad type {ty}")),
		}
	}

	fn enc_named<'v>(&mut self, name: &str, v: Option<&'v V>, stack: &mut Vec<&'v V>, out: &mut Vec<u8>) -> Result<()> {
		let int = || v.and_then(V::i).unwrap_or(0);
		let float = || v.and_then(V::f).unwrap_or(0.0);
		match name {
			"void" => {}
			"bool" => out.push(v.is_some_and(V::truthy) as u8),
			"i8" | "u8" | "li8" | "lu8" => out.push(int() as u8),
			"i16" | "u16" => out.extend_from_slice(&(int() as u16).to_be_bytes()),
			"li16" | "lu16" => out.extend_from_slice(&(int() as u16).to_le_bytes()),
			"i32" | "u32" => out.extend_from_slice(&(int() as u32).to_be_bytes()),
			"li32" | "lu32" => out.extend_from_slice(&(int() as u32).to_le_bytes()),
			"i64" | "u64" => out.extend_from_slice(&int().to_be_bytes()),
			"li64" | "lu64" => out.extend_from_slice(&int().to_le_bytes()),
			"f32" => out.extend_from_slice(&(float() as f32).to_be_bytes()),
			"lf32" => out.extend_from_slice(&(float() as f32).to_le_bytes()),
			"f64" => out.extend_from_slice(&float().to_be_bytes()),
			"lf64" => out.extend_from_slice(&float().to_le_bytes()),
			"varint" => {
				if self.bedrock {
					nbt::put_uvar(out, int() as u32 as u64)
				} else {
					put_varint(out, int() as i32)
				}
			}
			"varlong" | "varint64" | "varint128" => nbt::put_uvar(out, int() as u64),
			"zigzag32" => nbt::put_uvar(out, zz32(int())),
			"zigzag64" => nbt::put_uvar(out, zz64(int())),
			"byterot" => out.push(((float() / 360.0 * 256.0) as i32 & 0xFF) as u8),
			"UUID" => out.extend_from_slice(&uuid_of(v).to_be_bytes()),
			"uuid" => {
				// two little-endian halves, most significant first
				let u = uuid_of(v);
				out.extend_from_slice(&((u >> 64) as u64).to_le_bytes());
				out.extend_from_slice(&(u as u64).to_le_bytes());
			}
			"restBuffer" => {
				if let Some(V::B(b)) = v {
					out.extend_from_slice(b);
				}
			}
			"cstring" => {
				out.extend_from_slice(v.and_then(V::s).unwrap_or("").as_bytes());
				out.push(0);
			}
			"nbt" | "anonymousNbt" | "optionalNbt" | "anonOptionalNbt" | "lnbt" => {
				let flavor = match (self.bedrock, name) {
					(true, "lnbt") => Flavor::Little,
					(true, _) => Flavor::Network,
					_ => Flavor::Big,
				};
				// Java 1.20.2 dropped the root name; Bedrock and older Java keep an empty one
				let named = self.bedrock || name == "nbt" || name == "optionalNbt";
				match v {
					Some(V::Nbt(Some(t))) => t.write_root(out, named.then_some(""), flavor),
					// an empty compound where the tag is required, TAG_End where it may be absent
					_ if name == "optionalNbt" || name == "anonOptionalNbt" => out.push(0),
					_ => Tag::Compound(Vec::new()).write_root(out, named.then_some(""), flavor),
				}
			}
			"lpVec3" => {
				// only the zero vector, one byte; the server sends no entity velocity
				out.push(0);
			}
			_ => {
				let t = self.resolve(name).ok_or_else(|| ProtoError(format!("unknown type {name}")))?;
				return self.enc(t, v, stack, out);
			}
		}
		Ok(())
	}

	fn write_count(&mut self, count_type: &Value, n: usize, out: &mut Vec<u8>) -> Result<()> {
		let mut st = Vec::new();
		let nv = V::I(n as i64);
		self.enc(count_type, Some(&nv), &mut st, out)
	}

	fn enc_param<'v>(&mut self, kind: &str, p: &Value, v: Option<&'v V>, stack: &mut Vec<&'v V>, out: &mut Vec<u8>) -> Result<()> {
		match kind {
			"container" => {
				let me = v.unwrap_or(&EMPTY);
				stack.push(me);
				for f in p.as_array().into_iter().flatten() {
					let fty = &f["type"];
					if f.get("anon").and_then(Value::as_bool) == Some(true) {
						// an anonymous field's members sit in this same object
						self.enc_anon(fty, me, stack, out)?;
					} else {
						let fname = f["name"].as_str().unwrap_or("");
						self.enc(fty, me.get(fname), stack, out)?;
					}
				}
				stack.pop();
			}
			"switch" => {
				let key = match opt(p, "compareToValue") {
					Some(c) => c.as_str().map(String::from).unwrap_or_else(|| c.to_string()),
					None => Self::lookup(stack, p["compareTo"].as_str().unwrap_or("")).map(V::key).unwrap_or_else(|| "undefined".into()),
				};
				let t = p["fields"].get(&key).or_else(|| p.get("default")).cloned().unwrap_or(Value::String("void".into()));
				self.enc(&t, v, stack, out)?;
			}
			"option" => match v {
				Some(x) => {
					out.push(1);
					self.enc(p, Some(x), stack, out)?;
				}
				None => out.push(0),
			},
			"array" => {
				// a byte array given as bytes (light arrays): no V per element
				if let (Some(V::B(b)), Some("u8" | "i8")) = (v, p["type"].as_str()) {
					if let Some(ct) = opt(p, "countType") {
						self.write_count(ct, b.len(), out)?;
					}
					out.extend_from_slice(b);
					return Ok(());
				}
				let items: &[V] = match v {
					Some(V::A(a)) => a,
					_ => &[],
				};
				if let Some(ct) = opt(p, "countType") {
					self.write_count(ct, items.len(), out)?;
				}
				for it in items {
					self.enc(&p["type"], Some(it), stack, out)?;
				}
			}
			"maybeIncompleteArray" => {
				let items: &[V] = match v {
					Some(V::A(a)) => a,
					_ => &[],
				};
				if let Some(ct) = opt(p, "countType") {
					self.write_count(ct, items.len(), out)?;
				}
				for it in items {
					self.enc(&p["type"], Some(it), stack, out)?;
				}
			}
			"mapper" => {
				let maps = p["mappings"].as_object().ok_or_else(|| ProtoError("mapper without mappings".into()))?;
				let n = match v {
					Some(V::S(s)) => maps.iter().find(|(_, val)| val.as_str() == Some(s)).and_then(|(k, _)| parse_num(k)).or_else(|| parse_num(s)).ok_or_else(|| ProtoError(format!("mapper has no {s}")))?,
					Some(x) => x.i().unwrap_or(0),
					None => {
						if maps.contains_key("0") {
							0
						} else {
							maps.keys().next().and_then(|k| parse_num(k)).unwrap_or(0)
						}
					}
				};
				let nv = V::I(n);
				let mut st = Vec::new();
				self.enc(&p["type"], Some(&nv), &mut st, out)?;
			}
			"bitfield" => {
				let mut acc: u128 = 0;
				let mut bits = 0u32;
				for f in p.as_array().into_iter().flatten() {
					let size = f["size"].as_u64().unwrap_or(0) as u32;
					let val = v.and_then(|o| o.get(f["name"].as_str().unwrap_or(""))).and_then(V::i).unwrap_or(0);
					acc = (acc << size) | (val as u128 & ((1u128 << size) - 1));
					bits += size;
				}
				let bytes = acc.to_be_bytes();
				out.extend_from_slice(&bytes[16 - (bits / 8) as usize..]);
			}
			"bitflags" => {
				let mut n: i64 = 0;
				match v {
					Some(V::I(x)) => n = *x,
					Some(o @ V::O(_)) => {
						let shift = p.get("shift").and_then(Value::as_bool).unwrap_or(false);
						match &p["flags"] {
							Value::Array(names) => {
								for (i, f) in names.iter().enumerate() {
									if o.get(f.as_str().unwrap_or("")).is_some_and(V::truthy) {
										n |= 1 << i;
									}
								}
							}
							Value::Object(m) => {
								for (f, bit) in m {
									if o.get(f).is_some_and(V::truthy) {
										let b = bit.as_i64().unwrap_or(0);
										n |= if shift { 1 << b } else { b };
									}
								}
							}
							_ => {}
						}
					}
					_ => {}
				}
				let nv = V::I(n);
				let mut st = Vec::new();
				self.enc(&p["type"], Some(&nv), &mut st, out)?;
			}
			"pstring" => {
				let s = v.and_then(V::s).unwrap_or("");
				if let Some(ct) = opt(p, "countType") {
					self.write_count(ct, s.len(), out)?;
				}
				out.extend_from_slice(s.as_bytes());
			}
			"buffer" => {
				let b: &[u8] = match v {
					Some(V::B(b)) => b,
					_ => &[],
				};
				if let Some(ct) = opt(p, "countType") {
					self.write_count(ct, b.len(), out)?;
					out.extend_from_slice(b);
				} else if let Some(n) = p.get("count").and_then(Value::as_u64) {
					// a fixed-size buffer (the 20-bit chat acknowledgement set) is padded with zeros
					let n = n as usize;
					out.extend_from_slice(&b[..b.len().min(n)]);
					out.extend(std::iter::repeat_n(0u8, n.saturating_sub(b.len())));
				} else {
					out.extend_from_slice(b);
				}
			}
			"entityMetadataLoop" => {
				if let Some(V::A(items)) = v {
					for it in items {
						self.enc(&p["type"], Some(it), stack, out)?;
					}
				}
				out.push(p["endVal"].as_u64().unwrap_or(255) as u8);
			}
			"topBitSetTerminatedArray" => {
				if let Some(V::A(items)) = v {
					for (i, it) in items.iter().enumerate() {
						let at = out.len();
						self.enc(&p["type"], Some(it), stack, out)?;
						if i + 1 < items.len() && at < out.len() {
							out[at] |= 0x80;
						}
					}
				}
			}
			"registryEntryHolder" => {
				let base = p["baseName"].as_str().unwrap_or("");
				let other = &p["otherwise"];
				match v.and_then(|x| x.get(base)) {
					Some(id) => put_varint(out, id.i().unwrap_or(0) as i32 + 1),
					None => {
						put_varint(out, 0);
						self.enc(&other["type"], v.and_then(|x| x.get(other["name"].as_str().unwrap_or(""))), stack, out)?;
					}
				}
			}
			"registryEntryHolderSet" => {
				let base = &p["base"];
				let other = &p["otherwise"];
				match v.and_then(|x| x.get(base["name"].as_str().unwrap_or(""))) {
					Some(b) => {
						put_varint(out, 0);
						self.enc(&base["type"], Some(b), stack, out)?;
					}
					None => {
						let items: &[V] = match v.and_then(|x| x.get(other["name"].as_str().unwrap_or(""))) {
							Some(V::A(a)) => a,
							_ => &[],
						};
						put_varint(out, items.len() as i32 + 1);
						for it in items {
							self.enc(&other["type"], Some(it), stack, out)?;
						}
					}
				}
			}
			"encapsulated" => {
				let mut inner = Vec::new();
				self.enc(&p["type"], v, stack, &mut inner)?;
				self.write_count(&p["lengthType"], inner.len(), out)?;
				out.extend_from_slice(&inner);
			}
			"optionalOnRemaining" => {
				if v.is_some() {
					self.enc(&p["type"], v, stack, out)?;
				}
			}
			"count" => {
				let n = Self::lookup(stack, p["countFor"].as_str().unwrap_or("")).map(|x| match x {
					V::A(a) => a.len(),
					V::B(b) => b.len(),
					V::S(s) => s.len(),
					_ => 0,
				});
				self.write_count(&p["type"], n.unwrap_or(0), out)?;
			}
			_ => return err(format!("type {kind} is not supported")),
		}
		Ok(())
	}

	/// An anonymous field: a switch or container whose fields belong to the enclosing object.
	fn enc_anon<'v>(&mut self, ty: &Value, me: &'v V, stack: &mut Vec<&'v V>, out: &mut Vec<u8>) -> Result<()> {
		match ty {
			Value::Array(a) if a.len() == 2 && a[0] == "container" => {
				for f in a[1].as_array().into_iter().flatten() {
					if f.get("anon").and_then(Value::as_bool) == Some(true) {
						self.enc_anon(&f["type"], me, stack, out)?;
					} else {
						self.enc(&f["type"], me.get(f["name"].as_str().unwrap_or("")), stack, out)?;
					}
				}
				Ok(())
			}
			Value::Array(a) if a.len() == 2 && a[0] == "switch" => {
				let p = &a[1];
				let key = match opt(p, "compareToValue") {
					Some(c) => c.as_str().map(String::from).unwrap_or_else(|| c.to_string()),
					None => Self::lookup(stack, p["compareTo"].as_str().unwrap_or("")).map(V::key).unwrap_or_else(|| "undefined".into()),
				};
				let t = p["fields"].get(&key).or_else(|| p.get("default")).cloned().unwrap_or(Value::String("void".into()));
				self.enc_anon(&t, me, stack, out)
			}
			Value::String(n) => match self.resolve(n) {
				Some(t) => self.enc_anon(t, me, stack, out),
				None => self.enc(ty, Some(me), stack, out),
			},
			_ => self.enc(ty, Some(me), stack, out),
		}
	}

	fn read_count(&self, ct: &Value, r: &mut Reader) -> Result<usize> {
		let mut f = Vec::new();
		let n = self.dec(ct, r, &mut f)?.i().unwrap_or(0);
		if !(0..=(1 << 21)).contains(&n) {
			return err(format!("count {n} out of range"));
		}
		Ok(n as usize)
	}

	fn find(frames: &[Vec<(String, V)>], path: &str) -> Option<V> {
		let mut depth = frames.len().checked_sub(1)?;
		let mut cur: Option<V> = None;
		for seg in path.split('/') {
			match seg {
				".." => depth = depth.checked_sub(1)?,
				"" | "." => {}
				name => {
					cur = Some(match cur {
						None => frames[depth].iter().rev().find(|(k, _)| k == name)?.1.clone(),
						Some(c) => c.get(name)?.clone(),
					})
				}
			}
		}
		cur
	}

	fn dec(&self, ty: &Value, r: &mut Reader, frames: &mut Vec<Vec<(String, V)>>) -> Result<V> {
		match ty {
			Value::String(name) => self.dec_named(name, r, frames),
			Value::Array(a) if a.len() == 2 => self.dec_param(a[0].as_str().unwrap_or(""), &a[1], r, frames),
			_ => err(format!("bad type {ty}")),
		}
	}

	fn uvar(r: &mut Reader) -> Result<u64> {
		nbt::get_uvar(r)
	}

	fn dec_named(&self, name: &str, r: &mut Reader, frames: &mut Vec<Vec<(String, V)>>) -> Result<V> {
		Ok(match name {
			"void" => V::Null,
			"bool" => V::Bool(r.u8()? != 0),
			"i8" | "li8" => V::I(r.i8()? as i64),
			"u8" | "lu8" => V::I(r.u8()? as i64),
			"i16" => V::I(r.i16()? as i64),
			"u16" => V::I(r.u16()? as i64),
			"li16" => V::I(i16::from_le_bytes(r.take(2)?.try_into().unwrap()) as i64),
			"lu16" => V::I(u16::from_le_bytes(r.take(2)?.try_into().unwrap()) as i64),
			"i32" => V::I(r.i32()? as i64),
			"u32" => V::I(r.i32()? as u32 as i64),
			"li32" => V::I(i32::from_le_bytes(r.take(4)?.try_into().unwrap()) as i64),
			"lu32" => V::I(u32::from_le_bytes(r.take(4)?.try_into().unwrap()) as i64),
			"i64" | "u64" => V::I(r.i64()?),
			"li64" | "lu64" => V::I(i64::from_le_bytes(r.take(8)?.try_into().unwrap())),
			"f32" => V::F(r.f32()? as f64),
			"lf32" => V::F(f32::from_le_bytes(r.take(4)?.try_into().unwrap()) as f64),
			"f64" => V::F(r.f64()?),
			"lf64" => V::F(f64::from_le_bytes(r.take(8)?.try_into().unwrap())),
			"varint" => {
				if self.bedrock {
					V::I(Self::uvar(r)? as u32 as i64)
				} else {
					V::I(r.varint()? as i64)
				}
			}
			"varlong" | "varint64" | "varint128" => V::I(Self::uvar(r)? as i64),
			"zigzag32" => {
				let u = Self::uvar(r)? as u32;
				V::I((((u >> 1) as i32) ^ -((u & 1) as i32)) as i64)
			}
			"zigzag64" => {
				let u = Self::uvar(r)?;
				V::I(((u >> 1) as i64) ^ -((u & 1) as i64))
			}
			"byterot" => V::F(r.u8()? as f64 * 360.0 / 256.0),
			"UUID" => V::U128(r.uuid()?),
			"uuid" => {
				let hi = u64::from_le_bytes(r.take(8)?.try_into().unwrap());
				let lo = u64::from_le_bytes(r.take(8)?.try_into().unwrap());
				V::U128((hi as u128) << 64 | lo as u128)
			}
			"restBuffer" => V::B(r.take(r.remaining())?.to_vec()),
			"cstring" => {
				let mut s = Vec::new();
				loop {
					let b = r.u8()?;
					if b == 0 {
						break;
					}
					s.push(b);
				}
				V::S(String::from_utf8_lossy(&s).into_owned())
			}
			"nbt" | "anonymousNbt" | "optionalNbt" | "anonOptionalNbt" | "lnbt" => {
				let flavor = match (self.bedrock, name) {
					(true, "lnbt") => Flavor::Little,
					(true, _) => Flavor::Network,
					_ => Flavor::Big,
				};
				let named = self.bedrock || name == "nbt" || name == "optionalNbt";
				V::Nbt(Tag::read_root(r, named, flavor)?)
			}
			"lpVec3" => {
				let a = r.u8()?;
				if a != 0 {
					r.take(5)?;
					if a & 4 != 0 {
						r.varint()?;
					}
				}
				V::Null
			}
			_ => {
				let t = self.resolve(name).ok_or_else(|| ProtoError(format!("unknown type {name}")))?;
				return self.dec(t, r, frames);
			}
		})
	}

	fn dec_param(&self, kind: &str, p: &Value, r: &mut Reader, frames: &mut Vec<Vec<(String, V)>>) -> Result<V> {
		Ok(match kind {
			"container" => {
				frames.push(Vec::new());
				let res = self.dec_fields(p, r, frames);
				let fields = frames.pop().unwrap();
				res?;
				V::O(fields)
			}
			"switch" => {
				let key = match opt(p, "compareToValue") {
					Some(c) => c.as_str().map(String::from).unwrap_or_else(|| c.to_string()),
					None => Self::find(frames, p["compareTo"].as_str().unwrap_or("")).map(|v| v.key()).unwrap_or_else(|| "undefined".into()),
				};
				let t = p["fields"].get(&key).or_else(|| p.get("default")).cloned().unwrap_or(Value::String("void".into()));
				self.dec(&t, r, frames)?
			}
			"option" => {
				if r.u8()? != 0 {
					self.dec(p, r, frames)?
				} else {
					V::Null
				}
			}
			"array" | "maybeIncompleteArray" => {
				let n = match (opt(p, "countType"), opt(p, "count")) {
					(Some(ct), _) => self.read_count(ct, r)?,
					(None, Some(Value::Number(n))) => n.as_u64().unwrap_or(0) as usize,
					(None, Some(Value::String(path))) => Self::find(frames, path).and_then(|v| v.i()).unwrap_or(0).max(0) as usize,
					_ => 0,
				};
				let mut items = Vec::with_capacity(n.min(1024));
				for _ in 0..n {
					if kind == "maybeIncompleteArray" && r.remaining() == 0 {
						break;
					}
					items.push(self.dec(&p["type"], r, frames)?);
				}
				V::A(items)
			}
			"mapper" => {
				let mut f = Vec::new();
				let n = self.dec(&p["type"], r, &mut f)?.i().unwrap_or(0);
				let maps = &p["mappings"];
				let name = maps.as_object().and_then(|m| m.iter().find(|(k, _)| parse_num(k) == Some(n)).and_then(|(_, v)| v.as_str()));
				match name {
					Some(s) => V::S(s.to_string()),
					None => V::I(n),
				}
			}
			"bitfield" => {
				let fields: Vec<&Value> = p.as_array().into_iter().flatten().collect();
				let bits: u32 = fields.iter().map(|f| f["size"].as_u64().unwrap_or(0) as u32).sum();
				let raw = r.take((bits / 8) as usize)?;
				let mut acc: u128 = 0;
				for b in raw {
					acc = acc << 8 | *b as u128;
				}
				let mut out = Vec::new();
				let mut left = bits;
				for f in fields {
					let size = f["size"].as_u64().unwrap_or(0) as u32;
					left -= size;
					let mut val = ((acc >> left) & ((1u128 << size) - 1)) as i64;
					if f["signed"].as_bool() == Some(true) && val >= 1 << (size - 1) {
						val -= 1 << size;
					}
					out.push((f["name"].as_str().unwrap_or("").to_string(), V::I(val)));
				}
				V::O(out)
			}
			"bitflags" => {
				let mut f = Vec::new();
				let n = self.dec(&p["type"], r, &mut f)?.i().unwrap_or(0);
				let shift = p.get("shift").and_then(Value::as_bool).unwrap_or(false);
				let mut out = vec![("_value".to_string(), V::I(n))];
				match &p["flags"] {
					Value::Array(names) => {
						for (i, f) in names.iter().enumerate() {
							out.push((f.as_str().unwrap_or("").to_string(), V::Bool(n & (1 << i) != 0)));
						}
					}
					Value::Object(m) => {
						for (f, bit) in m {
							let b = bit.as_i64().unwrap_or(0);
							let mask = if shift { 1 << b } else { b };
							out.push((f.clone(), V::Bool(n & mask != 0)));
						}
					}
					_ => {}
				}
				V::O(out)
			}
			"pstring" => {
				let n = match opt(p, "countType") {
					Some(ct) => self.read_count(ct, r)?,
					None => p["count"].as_u64().unwrap_or(0) as usize,
				};
				V::S(String::from_utf8_lossy(r.take(n)?).into_owned())
			}
			"buffer" => {
				if p.get("rest").and_then(Value::as_bool) == Some(true) {
					V::B(r.take(r.remaining())?.to_vec())
				} else {
					let n = match opt(p, "countType") {
						Some(ct) => self.read_count(ct, r)?,
						None => p["count"].as_u64().unwrap_or(0) as usize,
					};
					V::B(r.take(n)?.to_vec())
				}
			}
			"entityMetadataLoop" => {
				let end = p["endVal"].as_u64().unwrap_or(255) as u8;
				let mut items = Vec::new();
				loop {
					let mut peek = Reader::new(r.peek_rest());
					if peek.u8()? == end {
						r.u8()?;
						break;
					}
					items.push(self.dec(&p["type"], r, frames)?);
				}
				V::A(items)
			}
			"topBitSetTerminatedArray" => {
				let mut items = Vec::new();
				loop {
					let first = *r.peek_rest().first().ok_or_else(|| ProtoError("array ends early".into()))?;
					items.push(self.dec(&p["type"], r, frames)?);
					if first & 0x80 == 0 {
						break;
					}
				}
				V::A(items)
			}
			"registryEntryHolder" => {
				let id = r.varint()?;
				if id > 0 {
					V::O(vec![(p["baseName"].as_str().unwrap_or("").to_string(), V::I(id as i64 - 1))])
				} else {
					let other = &p["otherwise"];
					V::O(vec![(other["name"].as_str().unwrap_or("").to_string(), self.dec(&other["type"], r, frames)?)])
				}
			}
			"registryEntryHolderSet" => {
				let n = r.varint()?;
				if n == 0 {
					let base = &p["base"];
					V::O(vec![(base["name"].as_str().unwrap_or("").to_string(), self.dec(&base["type"], r, frames)?)])
				} else {
					let other = &p["otherwise"];
					let mut items = Vec::new();
					for _ in 0..(n - 1).min(1 << 16) {
						items.push(self.dec(&other["type"], r, frames)?);
					}
					V::O(vec![(other["name"].as_str().unwrap_or("").to_string(), V::A(items))])
				}
			}
			"encapsulated" => {
				let n = self.read_count(&p["lengthType"], r)?;
				let inner = r.take(n)?;
				let mut ir = Reader::new(inner);
				self.dec(&p["type"], &mut ir, frames)?
			}
			"optionalOnRemaining" => {
				if r.remaining() > 0 {
					self.dec(&p["type"], r, frames)?
				} else {
					V::Null
				}
			}
			"count" => self.dec(&p["type"], r, frames)?,
			_ => return err(format!("type {kind} is not supported")),
		})
	}

	fn dec_fields(&self, p: &Value, r: &mut Reader, frames: &mut Vec<Vec<(String, V)>>) -> Result<()> {
		for f in p.as_array().into_iter().flatten() {
			let fty = &f["type"];
			if f.get("anon").and_then(Value::as_bool) == Some(true) {
				self.dec_anon(fty, r, frames)?;
			} else {
				let v = self.dec(fty, r, frames)?;
				frames.last_mut().unwrap().push((f["name"].as_str().unwrap_or("").to_string(), v));
			}
		}
		Ok(())
	}

	fn dec_anon(&self, ty: &Value, r: &mut Reader, frames: &mut Vec<Vec<(String, V)>>) -> Result<()> {
		match ty {
			Value::Array(a) if a.len() == 2 && a[0] == "container" => self.dec_fields(&a[1], r, frames),
			Value::Array(a) if a.len() == 2 && a[0] == "switch" => {
				let p = &a[1];
				let key = match opt(p, "compareToValue") {
					Some(c) => c.as_str().map(String::from).unwrap_or_else(|| c.to_string()),
					None => Self::find(frames, p["compareTo"].as_str().unwrap_or("")).map(|v| v.key()).unwrap_or_else(|| "undefined".into()),
				};
				let t = p["fields"].get(&key).or_else(|| p.get("default")).cloned().unwrap_or(Value::String("void".into()));
				self.dec_anon(&t, r, frames)
			}
			Value::String(n) if self.resolve(n).is_some() => self.dec_anon(self.resolve(n).unwrap(), r, frames),
			_ => {
				let v = self.dec(ty, r, frames)?;
				if let V::O(fields) = v {
					frames.last_mut().unwrap().extend(fields);
				}
				Ok(())
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn proto(types: &str, packet: &str) -> Protocol {
		let j: Value = serde_json::from_str(&format!(r#"{{"types":{types},"states":{{"play":{{"toClient":{{"ids":{{"p":5}},"types":{{}},"packets":{{"p":{packet}}}}}}}}}}}"#)).unwrap();
		Protocol::java(&j)
	}

	#[test]
	fn containers_switches_and_defaults_round_trip() {
		let p = proto(
			r#"{"string":["pstring",{"countType":"varint"}],"position":["bitfield",[{"name":"x","size":26,"signed":true},{"name":"z","size":26,"signed":true},{"name":"y","size":12,"signed":true}]]}"#,
			r#"["container",[{"name":"kind","type":["mapper",{"type":"varint","mappings":{"0":"a","1":"b"}}]},{"name":"pos","type":"position"},{"name":"flags","type":["bitflags",{"type":"u8","flags":["x","y"]}]},{"anon":true,"type":["switch",{"compareTo":"kind","fields":{"b":["container",[{"name":"text","type":"string"}]]},"default":"void"}]},{"name":"list","type":["array",{"countType":"varint","type":["container",[{"name":"n","type":"i32"},{"name":"m","type":["switch",{"compareTo":"../flags/y","fields":{"true":"varint"},"default":"void"}]}]]}]},{"name":"o","type":["option","string"]}]]"#,
		);
		let v = V::obj([
			("kind", "b".into()),
			("pos", V::obj([("x", V::I(-5)), ("y", V::I(70)), ("z", V::I(12))])),
			("flags", V::obj([("y", true.into())])),
			("text", "hi".into()),
			("list", V::A(vec![V::obj([("n", 7.into()), ("m", 300.into())])])),
		]);
		let b = p.encode("play", "toClient", "p", &v).unwrap();
		assert_eq!(b[0], 5);
		let (name, back) = p.decode("play", "toClient", &b).unwrap();
		assert_eq!(name, "p");
		assert_eq!(back.get("kind"), Some(&V::S("b".into())));
		assert_eq!(back.at("pos/x"), Some(&V::I(-5)));
		assert_eq!(back.at("pos/y"), Some(&V::I(70)));
		assert_eq!(back.get("text"), Some(&V::S("hi".into())));
		assert_eq!(back.get("list").and_then(|l| if let V::A(a) = l { a[0].get("m").cloned() } else { None }), Some(V::I(300)));
		assert_eq!(back.get("o"), Some(&V::Null));
		// everything left out encodes as zeros: mapper 0, empty array, absent option
		let z = p.encode("play", "toClient", "p", &V::obj([])).unwrap();
		assert_eq!(z, [5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	}
}
