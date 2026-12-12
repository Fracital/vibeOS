// The base class library subset of src/nt/clr/bcl, implemented in Rust. Types are
// registered as NativeTypeDef tables whose method keys are the same
// "[static ][virtual ]Name(paramType,...)" strings the TypeScript BCL uses, so member
// binding behaves identically.

pub mod collate;
pub mod collections;
pub mod collections2;
pub mod core;
pub mod format;
pub mod jsnum;
pub mod text;
pub mod text2;

use crate::objects::utf16;
use crate::runtime::Runtime;
use crate::types::*;
use crate::value::*;

pub fn ok_i(x: i32) -> NResult {
	Ok(Value::I4(x))
}

pub fn ok_b(b: bool) -> NResult {
	Ok(Value::I4(b as i32))
}

pub fn ok_null() -> NResult {
	Ok(Value::Null)
}

pub fn arg_null(rt: &mut Runtime, param: &str) -> Throw {
	rt.exception("System.ArgumentNullException", Some(&format!("Value cannot be null.\r\nParameter name: {param}")))
}

pub fn arg_out_of_range(rt: &mut Runtime, param: &str, msg: Option<&str>) -> Throw {
	let msg = msg.unwrap_or("Index was out of range. Must be non-negative and less than the size of the collection.");
	rt.exception("System.ArgumentOutOfRangeException", Some(&format!("{msg}\r\nParameter name: {param}")))
}

// `this` of a string method (NullReferenceException when null)
pub fn this_str(rt: &mut Runtime, v: Value) -> Result<Vec<u16>, Throw> {
	let v = rt.deref(v);
	match rt.str_of(v) {
		Some(s) => Ok(s.to_vec()),
		None => Err(rt.nre()),
	}
}

pub fn opt_str(rt: &Runtime, v: Value) -> Option<Vec<u16>> {
	rt.str_of(v).map(|s| s.to_vec())
}

pub fn str_arg_or_null_nre(rt: &mut Runtime, v: Value) -> Result<Vec<u16>, Throw> {
	match rt.str_of(v) {
		Some(s) => Ok(s.to_vec()),
		None => Err(arg_null(rt, "value")),
	}
}

pub fn ret_str(rt: &mut Runtime, s: Vec<u16>) -> NResult {
	Ok(rt.new_string_vec(s))
}

pub fn ret_s(rt: &mut Runtime, s: &str) -> NResult {
	Ok(rt.new_str(s))
}

pub fn not_null(rt: &mut Runtime, v: Value, param: &str) -> Result<Value, Throw> {
	if v.is_null() {
		return Err(arg_null(rt, param));
	}
	Ok(v)
}

pub fn struct_equals(rt: &Runtime, a: Value, b: Value) -> bool {
	let (Some(ta), Some(tb)) = (rt.type_of(a), rt.type_of(b)) else { return false };
	if ta != tb {
		return false;
	}
	let (Some(fa), Some(fb)) = (rt.fields_of(a), rt.fields_of(b)) else { return false };
	if fa.len() != fb.len() {
		return false;
	}
	for i in 0..fa.len() {
		let (x, y) = (fa[i], fb[i]);
		if rt.is_struct(x) && rt.is_struct(y) {
			if !struct_equals(rt, x, y) {
				return false;
			}
		} else if !js_identical(rt, x, y) {
			return false;
		}
	}
	true
}

// === of the TS encoding: strings compare by content
pub fn js_identical(rt: &Runtime, a: Value, b: Value) -> bool {
	if let (Some(x), Some(y)) = (rt.str_of(a), rt.str_of(b)) {
		return x == y;
	}
	crate::numeric::identical(a, b)
}

// equality used by collections: Equals(object) for objects, value equality for primitives and structs
pub fn managed_equals(rt: &mut Runtime, a: Value, b: Value) -> Result<bool, Throw> {
	if js_identical(rt, a, b) {
		return Ok(true);
	}
	if a.is_null() || b.is_null() {
		return Ok(false);
	}
	if rt.is_string(a) || rt.is_string(b) {
		return Ok(false);
	}
	if matches!(a, Value::I4(_) | Value::I8(_) | Value::F(_)) {
		return Ok(false);
	}
	if rt.is_struct(a) && rt.is_struct(b) {
		return Ok(struct_equals(rt, a, b));
	}
	if let (Some((ta, va)), Some((tb, vb))) = (rt.boxed_parts(a), rt.boxed_parts(b)) {
		if ta != tb {
			return Ok(false);
		}
		if rt.is_struct(va) {
			return Ok(struct_equals(rt, va, vb));
		}
		return Ok(js_identical(rt, va, vb));
	}
	if let Some(t) = rt.type_of(a) {
		if let Some(m) = rt.find_virtual_by_name(t, "Equals", 1) {
			if rt.m(m).native.is_none() {
				return Ok(rt.invoke(m, &[a, b])?.truthy());
			}
		}
	}
	Ok(false)
}

pub fn string_hash(s: &[u16]) -> i32 {
	let mut h1: i32 = (5381i32 << 16).wrapping_add(5381);
	let mut h2 = h1;
	let mut i = 0;
	while i < s.len() {
		h1 = ((h1 << 5).wrapping_add(h1)) ^ s[i] as i32;
		if i + 1 < s.len() {
			h2 = ((h2 << 5).wrapping_add(h2)) ^ s[i + 1] as i32;
		}
		i += 2;
	}
	h1.wrapping_add(h2.wrapping_mul(1566083941))
}

pub fn hash_code_of(rt: &mut Runtime, v: Value) -> i32 {
	let v = rt.deref(v);
	match v {
		Value::Null => 0,
		Value::I4(x) => x,
		Value::F(x) => js_to_int32(x),
		Value::I8(x) => (x ^ (x >> 32)) as i32,
		Value::Obj(o) => {
			if let Some(s) = rt.str_of(v) {
				return string_hash(s);
			}
			if let Some((_, inner)) = rt.boxed_parts(v) {
				return hash_code_of(rt, inner);
			}
			if rt.is_struct(v) {
				let f = rt.fields_of(v).unwrap().to_vec();
				let mut h: i32 = 17;
				for x in f {
					h = h.wrapping_mul(31).wrapping_add(hash_code_of(rt, x));
				}
				return h;
			}
			rt.hash_of(o)
		}
		_ => 0,
	}
}

fn num_key(x: f64) -> Key {
	if x.is_nan() {
		return Key::Num(f64::NAN.to_bits());
	}
	Key::Num(if x == 0.0 { 0.0f64.to_bits() } else { x.to_bits() })
}

// synchronous key used by Dictionary / HashSet for primitives, strings, boxes and structs
pub fn hash_key(rt: &Runtime, v: Value) -> Key {
	match v {
		Value::Null => Key::Null,
		Value::I4(x) => num_key(x as f64),
		Value::F(x) => num_key(x),
		Value::I8(x) => Key::Big(x),
		Value::Obj(o) => {
			if let Some(s) = rt.str_of(v) {
				return Key::Str(s.to_vec());
			}
			if let Some((t, inner)) = rt.boxed_parts(v) {
				if rt.is_struct(inner) {
					return Key::Boxed(t, Box::new(hash_key(rt, inner)));
				}
				return Key::Boxed(t, Box::new(hash_key(rt, inner)));
			}
			if rt.is_struct(v) {
				let t = rt.type_of(v).unwrap();
				let f = rt.fields_of(v).unwrap();
				return Key::Struct(t, f.iter().map(|&x| hash_key(rt, x)).collect());
			}
			Key::Obj(o)
		}
		_ => Key::Hash(0),
	}
}

pub fn s16(s: &str) -> Vec<u16> {
	utf16(s)
}

pub fn nt(ns: &str, name: &str) -> NativeTypeDef {
	NativeTypeDef::new(ns, name)
}
