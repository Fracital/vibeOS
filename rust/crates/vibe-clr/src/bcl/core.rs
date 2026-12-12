// System.Object, ValueType, Enum, the primitive types, Type and the runtime handles,
// delegates, the exception hierarchy, Nullable<T> and IntPtr (src/nt/clr/bcl/core.ts).

use std::rc::Rc;

use super::format::{format_number, js_trim, parse_float_strict, parse_int_strict};
use super::*;
use crate::objects::lossy;
use crate::types::*;
use crate::value::*;

pub fn object_to_string(rt: &mut Runtime, slf: Value) -> String {
	let v = rt.deref(slf);
	if let Some((t, inner)) = rt.boxed_parts(v) {
		if let Some(p) = rt.t(t).prim {
			return format_number(inner, p, None);
		}
		if rt.t(t).kind == TypeKind::Enum {
			return rt.enum_to_string(t, inner);
		}
	}
	match rt.type_of(v) {
		Some(t) => rt.full_name(t),
		None => String::new(),
	}
}

fn object_def() -> NativeTypeDef {
	nt("System", "Object")
		.no_base()
		.m(".ctor()", |_, _, _| ok_null())
		.m("virtual ToString()", |rt, a, _| {
			let s = object_to_string(rt, a[0]);
			ret_s(rt, &s)
		})
		.m("virtual Equals(object)", |rt, a, _| {
			let x = rt.deref(a[0]);
			let y = a[1];
			if let (Some((tx, vx)), Some((ty, vy))) = (rt.boxed_parts(x), rt.boxed_parts(y)) {
				if tx != ty {
					return ok_b(false);
				}
				return ok_b(if rt.is_struct(vx) { struct_equals(rt, vx, vy) } else { js_identical(rt, vx, vy) });
			}
			if rt.is_struct(x) {
				if let Some((_, vy)) = rt.boxed_parts(y) {
					return ok_b(rt.is_struct(vy) && struct_equals(rt, x, vy));
				}
			}
			ok_b(crate::numeric::identical(x, y))
		})
		.m("virtual GetHashCode()", |rt, a, _| ok_i(hash_code_of(rt, a[0])))
		.m("GetType()", |rt, a, _| {
			let v = rt.deref(a[0]);
			let t = rt.type_of(v).unwrap_or(rt.wk.object);
			Ok(rt.type_object_of(t))
		})
		.m("virtual Finalize()", |_, _, _| ok_null())
		.m("MemberwiseClone()", |rt, a, _| {
			let v = a[0];
			if rt.is_object(v) {
				let (ty, f, h) = match rt.heap.get(v.obj().unwrap()) {
					HeapObj::Object { ty, f, h } => (*ty, f.clone(), h.clone_host()),
					_ => unreachable!(),
				};
				let mut f = f;
				for x in f.iter_mut() {
					*x = rt.copy_val(*x);
				}
				return Ok(Value::Obj(rt.heap.alloc(HeapObj::Object { ty, f, h })));
			}
			Ok(v)
		})
		.m("static ReferenceEquals(object,object)", |rt, a, _| ok_b(js_identical(rt, a[0], a[1])))
		.m("static Equals(object,object)", |rt, a, _| ok_b(managed_equals(rt, a[0], a[1])?))
}

fn value_type_def() -> NativeTypeDef {
	nt("System", "ValueType")
		.base("System.Object")
		.abstract_()
		.m("virtual Equals(object)", |rt, a, _| {
			let x = rt.val(a[0]);
			let y = rt.val(a[1]);
			if rt.is_struct(x) && rt.is_struct(y) {
				return ok_b(struct_equals(rt, x, y));
			}
			ok_b(js_identical(rt, x, y))
		})
		.m("virtual GetHashCode()", |rt, a, _| ok_i(hash_code_of(rt, a[0])))
		.m("virtual ToString()", |rt, a, _| {
			let s = object_to_string(rt, a[0]);
			ret_s(rt, &s)
		})
}

fn enum_type_of_this(rt: &Runtime, slf: Value) -> TypeId {
	if let Value::Ptr(Ptr::Box(o)) = slf {
		if let HeapObj::Boxed { ty, .. } = rt.heap.get(o) {
			return *ty;
		}
	}
	let v = rt.deref(slf);
	if let Some((t, _)) = rt.boxed_parts(v) {
		return t;
	}
	rt.wk.int32
}

fn type_arg(rt: &Runtime, v: Value) -> TypeId {
	rt.type_of_type_object(v).unwrap_or(rt.wk.object)
}

fn enum_parse(rt: &mut Runtime, type_obj: Value, s: Value, ignore_case: bool) -> NResult {
	let t = type_arg(rt, type_obj);
	let Some(s) = opt_str(rt, s) else { return Err(arg_null(rt, "value")) };
	let consts = rt.enum_consts(t);
	let mut total: i32 = 0;
	for part in lossy(&s).split(',').map(|x| js_trim(x)) {
		let p = part.strip_prefix('-').unwrap_or(&part);
		if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) {
			total |= crate::value::js_to_int32(part.parse::<f64>().unwrap_or(0.0));
			continue;
		}
		let f = consts.iter().find(|(n, _)| if ignore_case { n.to_lowercase() == part.to_lowercase() } else { **n == *part });
		match f {
			Some((_, c)) => total |= c.i4(),
			None => return Err(rt.exception("System.ArgumentException", Some(&format!("Requested value '{part}' was not found.")))),
		}
	}
	Ok(rt.box_(Value::I4(total), t))
}

fn enum_def() -> NativeTypeDef {
	nt("System", "Enum")
		.base("System.ValueType")
		.abstract_()
		.m("virtual ToString()", |rt, a, _| {
			let t = enum_type_of_this(rt, a[0]);
			let v = rt.val(a[0]);
			let s = if rt.t(t).kind == TypeKind::Enum { rt.enum_to_string(t, v) } else { lossy(&rt.js_string(v)) };
			ret_s(rt, &s)
		})
		.m("ToString(string)", |rt, a, _| {
			let t = enum_type_of_this(rt, a[0]);
			let f = opt_str(rt, a[1]).map(|s| lossy(&s)).unwrap_or_else(|| "G".into());
			let v = rt.val(a[0]);
			let s = match f.as_str() {
				"D" | "d" => lossy(&rt.js_string(v)),
				"X" | "x" => format_number(v, Prim::U4, Some("X8")),
				_ => rt.enum_to_string(t, v),
			};
			ret_s(rt, &s)
		})
		.m("HasFlag(System.Enum)", |rt, a, _| {
			let f = rt.val(a[1]);
			let v = rt.val(a[0]);
			if let Value::I8(x) = v {
				let fv = f.i8();
				return ok_b(x & fv == fv);
			}
			let (x, fv) = (v.i4(), f.i4());
			ok_b(x & fv == fv)
		})
		.m("virtual GetHashCode()", |rt, a, _| {
			let v = rt.val(a[0]);
			ok_i(v.i4())
		})
		.m("static Parse(System.Type,string)", |rt, a, _| enum_parse(rt, a[0], a[1], false))
		.m("static Parse(System.Type,string,bool)", |rt, a, _| enum_parse(rt, a[0], a[1], a[2].truthy()))
		.m("static GetName(System.Type,object)", |rt, a, _| {
			let t = type_arg(rt, a[0]);
			let v = rt.val(a[1]);
			let s = rt.enum_to_string(t, v);
			ret_s(rt, &s)
		})
		.m("static GetNames(System.Type)", |rt, a, _| {
			let t = type_arg(rt, a[0]);
			let names: Vec<String> = rt.enum_consts(t).iter().map(|(n, _)| n.to_string()).collect();
			Ok(rt.string_array(&names))
		})
		.m("static GetValues(System.Type)", |rt, a, _| {
			let t = type_arg(rt, a[0]);
			let vals: Vec<Value> = rt.enum_consts(t).iter().map(|(_, v)| *v).collect();
			Ok(rt.array_from(t, &vals))
		})
		.m("static IsDefined(System.Type,object)", |rt, a, _| {
			let t = type_arg(rt, a[0]);
			let v = rt.val(a[1]);
			let s = opt_str(rt, v).map(|s| lossy(&s));
			let consts = rt.enum_consts(t);
			ok_b(consts.iter().any(|(n, c)| match &s {
				Some(s) => **n == **s,
				None => c.f() == v.f() || c.i8() == v.i8() && matches!(v, Value::I8(_)),
			}))
		})
		.m("static ToObject(System.Type,int)", |rt, a, _| {
			let t = type_arg(rt, a[0]);
			Ok(rt.box_(a[1], t))
		})
}

fn int_range(p: Prim) -> (i128, i128) {
	match p {
		Prim::I1 => (-128, 127),
		Prim::U1 => (0, 255),
		Prim::I2 => (-32768, 32767),
		Prim::U2 | Prim::Char => (0, 65535),
		Prim::I4 | Prim::I => (-2147483648, 2147483647),
		Prim::U4 | Prim::U => (0, 4294967295),
		Prim::U8 => (0, u64::MAX as i128),
		_ => (i64::MIN as i128, i64::MAX as i128),
	}
}

fn prim_cmp(x: Value, y: Value, p: Prim) -> i32 {
	let ord = |a: f64, b: f64| -> i32 {
		if a.is_nan() {
			return if b.is_nan() { 0 } else { -1 };
		}
		if b.is_nan() {
			return 1;
		}
		if a < b {
			-1
		} else if a > b {
			1
		} else {
			0
		}
	};
	match p {
		Prim::U4 | Prim::U => (x.i4() as u32).cmp(&(y.i4() as u32)) as i32,
		Prim::U8 => (x.i8() as u64).cmp(&(y.i8() as u64)) as i32,
		Prim::I8 => x.i8().cmp(&y.i8()) as i32,
		_ => ord(x.f(), y.f()),
	}
}

fn parse_prim(rt: &mut Runtime, s: Value, p: Prim, name: &str) -> NResult {
	let Some(s) = opt_str(rt, s) else { return Err(arg_null(rt, "s")) };
	let s = lossy(&s);
	match p {
		Prim::Bool => {
			let t = js_trim(&s).to_lowercase();
			if t == "true" {
				return ok_i(1);
			}
			if t == "false" {
				return ok_i(0);
			}
			Err(rt.exception("System.FormatException", Some("String was not recognized as a valid Boolean.")))
		}
		Prim::Char => {
			let u: Vec<u16> = s.encode_utf16().collect();
			if u.len() != 1 {
				return Err(rt.exception("System.FormatException", Some("String must be exactly one character long.")));
			}
			ok_i(u[0] as i32)
		}
		Prim::R4 | Prim::R8 => match parse_float_strict(&s) {
			Some(f) => Ok(Value::F(if p == Prim::R4 { f as f32 as f64 } else { f })),
			None => Err(rt.exception("System.FormatException", Some("Input string was not in a correct format."))),
		},
		_ => {
			let Some(b) = parse_int_strict(&s) else { return Err(rt.exception("System.FormatException", Some("Input string was not in a correct format."))) };
			let (lo, hi) = int_range(p);
			if b < lo || b > hi {
				let what = if p == Prim::I4 { "an Int32".to_string() } else { format!("a {name}") };
				return Err(rt.exception("System.OverflowException", Some(&format!("Value was either too large or too small for {what}."))));
			}
			if p.is_64() {
				return Ok(Value::I8(b as i64));
			}
			ok_i(b as i64 as i32)
		}
	}
}

fn zero_of(p: Prim) -> Value {
	match p {
		Prim::I8 | Prim::U8 => Value::I8(0),
		Prim::R4 | Prim::R8 => Value::F(0.0),
		_ => Value::I4(0),
	}
}

fn same_num(a: Value, b: Value, is_float: bool) -> bool {
	crate::numeric::identical(a, b) || (is_float && a.f().is_nan() && b.f().is_nan())
}

// shared members of the integral and floating point primitives
fn primitive(name: &'static str, p: Prim, extra: Vec<(String, NativeFn)>) -> NativeTypeDef {
	let is_float = p.is_float();
	let full = format!("System.{name}");
	let fmt_arg = |rt: &Runtime, v: Value| opt_str(rt, v).map(|s| lossy(&s));
	let mut d = nt("System", name)
		.kind(TypeKind::ValueType)
		.prim(p)
		.ifaces(&["System.IComparable", "System.IFormattable", "System.IConvertible"])
		.m("virtual ToString()", move |rt, a, _| {
			let v = rt.val(a[0]);
			ret_s(rt, &format_number(v, p, None))
		})
		.m("ToString(string)", move |rt, a, _| {
			let v = rt.val(a[0]);
			let f = fmt_arg(rt, a[1]);
			ret_s(rt, &format_number(v, p, f.as_deref()))
		})
		.m("ToString(System.IFormatProvider)", move |rt, a, _| {
			let v = rt.val(a[0]);
			ret_s(rt, &format_number(v, p, None))
		})
		.m("ToString(string,System.IFormatProvider)", move |rt, a, _| {
			let v = rt.val(a[0]);
			let f = fmt_arg(rt, a[1]);
			ret_s(rt, &format_number(v, p, f.as_deref()))
		})
		.m("virtual Equals(object)", move |rt, a, _| {
			let v = rt.val(a[0]);
			match rt.boxed_parts(a[1]) {
				Some((t, ov)) => ok_b(rt.t(t).prim == Some(p) && same_num(ov, v, is_float)),
				None => ok_b(false),
			}
		})
		.m(format!("Equals({full})"), move |rt, a, _| {
			let v = rt.val(a[0]);
			ok_b(same_num(v, a[1], is_float))
		})
		.m("virtual GetHashCode()", |rt, a, _| {
			let v = rt.val(a[0]);
			ok_i(hash_code_of(rt, v))
		})
		.m(format!("CompareTo({full})"), move |rt, a, _| {
			let v = rt.val(a[0]);
			ok_i(prim_cmp(v, a[1], p))
		})
		.m("CompareTo(object)", move |rt, a, _| {
			if a[1].is_null() {
				return ok_i(1);
			}
			match rt.boxed_parts(a[1]) {
				Some((t, ov)) if rt.t(t).prim == Some(p) => {
					let v = rt.val(a[0]);
					ok_i(prim_cmp(v, ov, p))
				}
				_ => Err(rt.exception("System.ArgumentException", Some(&format!("Object must be of type {name}.")))),
			}
		})
		.m("static Parse(string)", move |rt, a, _| parse_prim(rt, a[0], p, name))
		.m("static Parse(string,System.IFormatProvider)", move |rt, a, _| parse_prim(rt, a[0], p, name))
		.m("static Parse(string,System.Globalization.NumberStyles)", move |rt, a, _| {
			if a[1].i4() & 0x200 != 0 && !is_float {
				let s = opt_str(rt, a[0]).map(|s| lossy(&s)).unwrap_or_default();
				let t = js_trim(&s);
				if t.is_empty() || !t.bytes().all(|b| b.is_ascii_hexdigit()) {
					return Err(rt.exception("System.FormatException", Some("Input string was not in a correct format.")));
				}
				let b = u128::from_str_radix(&t, 16).unwrap_or(0);
				return Ok(if p.is_64() { Value::I8(b as u64 as i64) } else { Value::I4(b as u32 as i32) });
			}
			parse_prim(rt, a[0], p, name)
		})
		.m(format!("static TryParse(string,{full}&)"), move |rt, a, _| {
			let r = parse_prim(rt, a[0], p, name);
			let Value::Ptr(ptr) = a[1] else { return ok_i(0) };
			match r {
				Ok(v) => {
					rt.store(ptr, v);
					ok_i(1)
				}
				Err(_) => {
					rt.store(ptr, zero_of(p));
					ok_i(0)
				}
			}
		})
		.m(format!("static TryParse(string,System.Globalization.NumberStyles,System.IFormatProvider,{full}&)"), move |rt, a, _| {
			let r = parse_prim(rt, a[0], p, name);
			let Value::Ptr(ptr) = a[3] else { return ok_i(0) };
			match r {
				Ok(v) => {
					rt.store(ptr, v);
					ok_i(1)
				}
				Err(_) => {
					rt.store(ptr, zero_of(p));
					ok_i(0)
				}
			}
		});
	for (k, f) in extra {
		if let Some(i) = d.methods.iter().position(|(kk, _)| *kk == k) {
			d.methods[i] = (k, f);
		} else {
			d.methods.push((k, f));
		}
	}
	d
}

fn ch(v: Value) -> Option<char> {
	char::from_u32(v.i4() as u32 & 0xffff)
}

fn is_letter(c: char) -> bool {
	c.is_alphabetic() && !matches!(c as u32, 0x2160..=0x2188 | 0x24b6..=0x24e9 | 0x0345 | 0x05b0..=0x05bd)
}

fn is_dec_digit(c: char) -> bool {
	c.is_ascii_digit() || (c.is_numeric() && !matches!(c as u32, 0xb2 | 0xb3 | 0xb9 | 0xbc..=0xbe | 0x2070..=0x2189 | 0x2460..=0x24ff | 0x2776..=0x2793 | 0x3007 | 0x3021..=0x3029))
}

fn is_punct(c: char) -> bool {
	let u = c as u32;
	if u < 128 {
		return b"!\"#%&'()*,-./:;?@[\\]_{}".contains(&(u as u8));
	}
	matches!(u, 0xa1 | 0xa7 | 0xab | 0xb6 | 0xb7 | 0xbb | 0xbf | 0x2010..=0x2027 | 0x2030..=0x205e | 0x3001..=0x3003 | 0x3008..=0x3011)
}

fn is_symbol(c: char) -> bool {
	let u = c as u32;
	if u < 128 {
		return b"$+<=>^`|~".contains(&(u as u8));
	}
	matches!(u, 0xa2..=0xa6 | 0xa8 | 0xa9 | 0xac | 0xae..=0xb1 | 0xb4 | 0xb8 | 0xd7 | 0xf7 | 0x2190..=0x21ff | 0x2200..=0x22ff | 0x20a0..=0x20bf)
}

fn is_separator(c: char) -> bool {
	matches!(c as u32, 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000)
}

fn first_unit(s: String) -> i32 {
	s.encode_utf16().next().unwrap_or(0) as i32
}

fn char_at(rt: &Runtime, s: Value, i: Value) -> Option<char> {
	let s = rt.str_of(s)?;
	let u = *s.get(i.i4() as usize)?;
	char::from_u32(u as u32)
}

fn char_extra() -> Vec<(String, NativeFn)> {
	let mut v: Vec<(String, NativeFn)> = Vec::new();
	let mut add = |k: &str, f: fn(char) -> bool| {
		v.push((format!("static {k}(char)"), Rc::new(move |_: &mut Runtime, a: &[Value], _| ok_b(ch(a[0]).map(f).unwrap_or(false)))));
	};
	add("IsDigit", is_dec_digit);
	add("IsLetter", is_letter);
	add("IsLetterOrDigit", |c| is_letter(c) || is_dec_digit(c));
	add("IsWhiteSpace", |c| super::format::is_js_space(c as u32));
	add("IsUpper", |c| c.is_uppercase());
	add("IsLower", |c| c.is_lowercase());
	add("IsPunctuation", is_punct);
	add("IsNumber", |c| c.is_numeric());
	add("IsSymbol", is_symbol);
	add("IsSeparator", is_separator);
	let mut add2 = |k: &str, f: fn(char) -> bool| {
		v.push((format!("static {k}(string,int)"), Rc::new(move |rt: &mut Runtime, a: &[Value], _| ok_b(char_at(rt, a[0], a[1]).map(f).unwrap_or(false)))));
	};
	add2("IsDigit", is_dec_digit);
	add2("IsLetter", is_letter);
	add2("IsWhiteSpace", |c| super::format::is_js_space(c as u32));
	let d = nt("", "")
		.m("static IsControl(char)", |_, a, _| {
			let c = a[0].i4();
			ok_b(c < 0x20 || (0x7f..0xa0).contains(&c))
		})
		.m("static ToUpper(char)", |_, a, _| ok_i(ch(a[0]).map(|c| first_unit(c.to_uppercase().collect())).unwrap_or(a[0].i4())))
		.m("static ToLower(char)", |_, a, _| ok_i(ch(a[0]).map(|c| first_unit(c.to_lowercase().collect())).unwrap_or(a[0].i4())))
		.m("static ToUpperInvariant(char)", |_, a, _| ok_i(ch(a[0]).map(|c| first_unit(c.to_uppercase().collect())).unwrap_or(a[0].i4())))
		.m("static ToLowerInvariant(char)", |_, a, _| ok_i(ch(a[0]).map(|c| first_unit(c.to_lowercase().collect())).unwrap_or(a[0].i4())))
		.m("static ToString(char)", |rt, a, _| ret_str(rt, vec![a[0].i4() as u16]))
		.m("static GetNumericValue(char)", |_, a, _| {
			let c = a[0].i4();
			Ok(Value::F(if (48..=57).contains(&c) { (c - 48) as f64 } else { -1.0 }))
		})
		.m("static IsSurrogate(char)", |_, a, _| ok_b((0xd800..=0xdfff).contains(&a[0].i4())))
		.m("static IsHighSurrogate(char)", |_, a, _| ok_b((0xd800..=0xdbff).contains(&a[0].i4())))
		.m("static IsLowSurrogate(char)", |_, a, _| ok_b((0xdc00..=0xdfff).contains(&a[0].i4())))
		.m("static ConvertFromUtf32(int)", |rt, a, _| {
			let s: String = char::from_u32(a[0].i4() as u32).map(|c| c.to_string()).unwrap_or_default();
			ret_s(rt, &s)
		});
	v.extend(d.methods);
	v
}

fn float_extra(single: bool) -> Vec<(String, NativeFn)> {
	let t = if single { "float" } else { "double" };
	let d = nt("", "")
		.m(format!("static IsNaN({t})"), |_, a, _| ok_b(a[0].f().is_nan()))
		.m(format!("static IsInfinity({t})"), |_, a, _| ok_b(a[0].f().is_infinite()))
		.m(format!("static IsPositiveInfinity({t})"), |_, a, _| ok_b(a[0].f() == f64::INFINITY))
		.m(format!("static IsNegativeInfinity({t})"), |_, a, _| ok_b(a[0].f() == f64::NEG_INFINITY));
	d.methods
}

fn ty_of(rt: &Runtime, v: Value) -> TypeId {
	rt.type_of_type_object(v).unwrap_or(rt.wk.object)
}

fn type_name(rt: &Runtime, t: TypeId) -> String {
	if rt.t(t).kind == TypeKind::Array {
		return format!("{}[]", type_name(rt, rt.t(t).elem.unwrap()));
	}
	rt.t(t).name.to_string()
}

pub fn assembly_object(rt: &mut Runtime, t: Option<TypeId>) -> Value {
	let asm = t.and_then(|t| rt.t(t).assembly).unwrap_or(rt.native_assembly);
	if let Some(o) = rt.assemblies[asm as usize].managed_object {
		return Value::Obj(o);
	}
	let at = rt.ty("System.Reflection.Assembly").unwrap_or(rt.wk.object);
	let o = rt.new_object_with(at, Host::Asm(asm));
	rt.assemblies[asm as usize].managed_object = o.obj();
	o
}

fn type_def() -> NativeTypeDef {
	nt("System", "Type")
		.abstract_()
		.m("static GetTypeFromHandle(System.RuntimeTypeHandle)", |rt, a, _| {
			let h = rt.val(a[0]);
			match rt.host(h) {
				Some(Host::Type(t)) => {
					let t = *t;
					Ok(rt.type_object_of(t))
				}
				_ => ok_null(),
			}
		})
		.m("static GetType(string)", |rt, a, _| {
			let s = rt.string(a[0]);
			let n = s.split(',').next().unwrap_or("").trim().to_string();
			match rt.find_type(&n) {
				Some(t) => Ok(rt.type_object_of(t)),
				None => ok_null(),
			}
		})
		.m("static GetType(string,bool)", |rt, a, _| {
			let s = rt.string(a[0]);
			let n = s.split(',').next().unwrap_or("").trim().to_string();
			match rt.find_type(&n) {
				Some(t) => Ok(rt.type_object_of(t)),
				None => {
					if a[1].truthy() {
						return Err(rt.exception("System.TypeLoadException", Some(&format!("Could not load type '{s}'."))));
					}
					ok_null()
				}
			}
		})
		.m("get_TypeHandle()", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			let ht = rt.ty("System.RuntimeTypeHandle")?;
			Ok(rt.new_struct_with(ht, Host::Type(t)))
		})
		.m("virtual get_Name()", |rt, a, _| {
			let s = type_name(rt, ty_of(rt, a[0]));
			ret_s(rt, &s)
		})
		.m("virtual get_FullName()", |rt, a, _| {
			let s = rt.full_name(ty_of(rt, a[0]));
			ret_s(rt, &s)
		})
		.m("virtual get_Namespace()", |rt, a, _| {
			let ns = rt.t(ty_of(rt, a[0])).namespace.to_string();
			if ns.is_empty() { ok_null() } else { ret_s(rt, &ns) }
		})
		.m("virtual get_AssemblyQualifiedName()", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			let an = rt.t(t).assembly.map(|x| rt.assemblies[x as usize].name.clone()).unwrap_or_else(|| "mscorlib".into());
			let s = format!("{}, {an}", rt.full_name(t));
			ret_s(rt, &s)
		})
		.m("virtual get_BaseType()", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			match rt.base_of(t) {
				Some(b) => Ok(rt.type_object_of(b)),
				None => ok_null(),
			}
		})
		.m("virtual get_IsValueType()", |rt, a, _| ok_b(rt.t(ty_of(rt, a[0])).is_value_type()))
		.m("virtual get_IsClass()", |rt, a, _| {
			let t = rt.t(ty_of(rt, a[0]));
			ok_b(!t.is_value_type() && !t.is_interface())
		})
		.m("virtual get_IsInterface()", |rt, a, _| ok_b(rt.t(ty_of(rt, a[0])).is_interface()))
		.m("virtual get_IsEnum()", |rt, a, _| ok_b(rt.t(ty_of(rt, a[0])).kind == TypeKind::Enum))
		.m("virtual get_IsArray()", |rt, a, _| ok_b(rt.t(ty_of(rt, a[0])).kind == TypeKind::Array))
		.m("virtual get_IsPrimitive()", |rt, a, _| {
			let t = rt.t(ty_of(rt, a[0]));
			ok_b(t.prim.is_some() && t.kind != TypeKind::Enum)
		})
		.m("virtual get_IsGenericType()", |rt, a, _| ok_b(rt.t(ty_of(rt, a[0])).generic_param_count > 0))
		.m("virtual get_IsAbstract()", |rt, a, _| ok_b(rt.t(ty_of(rt, a[0])).flags & 0x80 != 0))
		.m("virtual get_IsSealed()", |rt, a, _| ok_b(rt.t(ty_of(rt, a[0])).flags & 0x100 != 0))
		.m("virtual GetElementType()", |rt, a, _| match rt.t(ty_of(rt, a[0])).elem {
			Some(e) => Ok(rt.type_object_of(e)),
			None => ok_null(),
		})
		.m("virtual GetGenericArguments()", |rt, a, _| {
			let args = rt.t(ty_of(rt, a[0])).type_args.clone();
			let objs: Vec<Value> = args.iter().map(|&t| rt.type_object_of(t)).collect();
			let tt = rt.ty("System.Type")?;
			Ok(rt.array_from(tt, &objs))
		})
		.m("virtual GetGenericTypeDefinition()", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			let g = rt.t(t).generic_def.unwrap_or(t);
			Ok(rt.type_object_of(g))
		})
		.m("virtual IsAssignableFrom(System.Type)", |rt, a, _| {
			if a[1].is_null() {
				return ok_b(false);
			}
			let (to, from) = (ty_of(rt, a[0]), ty_of(rt, a[1]));
			ok_b(rt.is_assignable(from, to))
		})
		.m("virtual IsInstanceOfType(object)", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			ok_b(rt.is_instance(a[1], t))
		})
		.m("virtual IsSubclassOf(System.Type)", |rt, a, _| {
			let (t, o) = (ty_of(rt, a[0]), ty_of(rt, a[1]));
			ok_b(rt.is_subclass_of(t, o))
		})
		.m("virtual GetEnumUnderlyingType()", |rt, a, _| {
			let u = rt.t(ty_of(rt, a[0])).enum_underlying.unwrap_or(rt.wk.int32);
			Ok(rt.type_object_of(u))
		})
		.m("virtual ToString()", |rt, a, _| {
			let s = rt.full_name(ty_of(rt, a[0]));
			ret_s(rt, &s)
		})
		.m("virtual GetHashCode()", |rt, a, _| ok_i(ty_of(rt, a[0]) as i32 + 1))
		.m("virtual Equals(object)", |rt, a, _| ok_b(js_identical(rt, a[0], a[1])))
		.m("static op_Equality(System.Type,System.Type)", |rt, a, _| ok_b(js_identical(rt, a[0], a[1])))
		.m("static op_Inequality(System.Type,System.Type)", |rt, a, _| ok_b(!js_identical(rt, a[0], a[1])))
		.m("get_Assembly()", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			Ok(assembly_object(rt, Some(t)))
		})
		.m("get_Module()", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			Ok(assembly_object(rt, Some(t)))
		})
}

fn handle_def(name: &str) -> NativeTypeDef {
	nt("System", name)
		.kind(TypeKind::ValueType)
		.m("get_Value()", |rt, a, _| {
			let h = rt.val(a[0]);
			ok_i(match rt.host(h) {
				Some(Host::Type(t)) | Some(Host::Field(t)) | Some(Host::Method(t)) => *t as i32 + 1,
				_ => 0,
			})
		})
		.m("virtual Equals(object)", |rt, a, _| {
			let x = rt.val(a[0]);
			let y = rt.val(a[1]);
			let key = |h: Option<&Host>| match h {
				Some(Host::Type(t)) => Some((0, *t)),
				Some(Host::Field(t)) => Some((1, *t)),
				Some(Host::Method(t)) => Some((2, *t)),
				_ => None,
			};
			ok_b(rt.is_struct(y) && key(rt.host(x)) == key(rt.host(y)))
		})
}

fn same_entries(rt: &Runtime, x: &[(Value, MethodId)], y: &[(Value, MethodId)]) -> bool {
	x.len() == y.len() && x.iter().zip(y).all(|(e, f)| js_identical(rt, e.0, f.0) && rt.m(e.1).def == rt.m(f.1).def)
}

fn delegate_def() -> NativeTypeDef {
	nt("System", "Delegate")
		.abstract_()
		.m("static Combine(System.Delegate,System.Delegate)", |rt, a, _| Ok(rt.combine_delegates(a[0], a[1])))
		.m("static Combine(System.Delegate[])", |rt, a, _| {
			let mut r = Value::Null;
			for d in rt.array_items(a[0]) {
				r = rt.combine_delegates(r, d);
			}
			Ok(r)
		})
		.m("static Remove(System.Delegate,System.Delegate)", |rt, a, _| Ok(rt.remove_delegate(a[0], a[1])))
		.m("static RemoveAll(System.Delegate,System.Delegate)", |rt, a, _| {
			let mut cur = a[0];
			loop {
				let next = rt.remove_delegate(cur, a[1]);
				if next == cur {
					return Ok(cur);
				}
				cur = next;
			}
		})
		.m("DynamicInvoke(object[])", |rt, a, _| {
			let args = rt.array_items(a[1]);
			rt.invoke_delegate(a[0], &args)
		})
		.m("get_Target()", |rt, a, _| Ok(rt.delegate_entries(a[0]).last().map(|e| e.0).unwrap_or(Value::Null)))
		.m("get_Method()", |rt, a, _| {
			let m = rt.delegate_entries(a[0]).last().map(|e| e.1).unwrap_or(0);
			let mt = rt.ty("System.Reflection.MethodInfo")?;
			Ok(rt.new_object_with(mt, Host::Method(m)))
		})
		.m("virtual GetInvocationList()", |rt, a, _| {
			let t = rt.type_of(a[0]).unwrap_or(rt.wk.object);
			let list: Vec<Value> = rt.delegate_entries(a[0]).into_iter().map(|(tg, m)| rt.make_delegate(t, tg, m)).collect();
			let dt = rt.ty("System.Delegate")?;
			Ok(rt.array_from(dt, &list))
		})
		.m("virtual Equals(object)", |rt, a, _| {
			let x = rt.delegate_entries(a[0]);
			let y = rt.delegate_entries(a[1]);
			ok_b(same_entries(rt, &x, &y))
		})
		.m("virtual GetHashCode()", |rt, a, _| {
			let m = rt.delegate_entries(a[0]).last().map(|e| e.1).unwrap_or(0);
			ok_i(rt.method_hash(m))
		})
		.m("static op_Equality(System.Delegate,System.Delegate)", |rt, a, _| {
			if crate::numeric::identical(a[0], a[1]) {
				return ok_i(1);
			}
			if a[0].is_null() || a[1].is_null() {
				return ok_i(0);
			}
			let (x, y) = (rt.delegate_entries(a[0]), rt.delegate_entries(a[1]));
			ok_b(same_entries(rt, &x, &y))
		})
		.m("static op_Inequality(System.Delegate,System.Delegate)", |rt, a, _| {
			if crate::numeric::identical(a[0], a[1]) {
				return ok_i(0);
			}
			if a[0].is_null() || a[1].is_null() {
				return ok_i(1);
			}
			let (x, y) = (rt.delegate_entries(a[0]), rt.delegate_entries(a[1]));
			ok_b(!same_entries(rt, &x, &y))
		})
		.m("static CreateDelegate(System.Type,object,string)", |rt, a, _| {
			let t = ty_of(rt, a[0]);
			let target = a[1];
			let name = rt.string(a[2]);
			let tt = rt.type_of(target).unwrap_or(rt.wk.object);
			let m = rt.find_virtual_by_name(tt, &name, -1).or_else(|| rt.find_methods(tt, &name).first().copied());
			match m {
				Some(m) => Ok(rt.make_delegate(t, target, m)),
				None => Err(rt.exception("System.ArgumentException", Some("Error binding to target method."))),
			}
		})
}

// exception hierarchy: [name, base, default message]
const EXCEPTIONS: &[(&str, &str, Option<&str>)] = &[
	("System.SystemException", "System.Exception", Some("System error.")),
	("System.ApplicationException", "System.Exception", Some("Error in the application.")),
	("System.ArgumentException", "System.SystemException", Some("Value does not fall within the expected range.")),
	("System.ArgumentNullException", "System.ArgumentException", Some("Value cannot be null.")),
	("System.ArgumentOutOfRangeException", "System.ArgumentException", Some("Specified argument was out of the range of valid values.")),
	("System.ArithmeticException", "System.SystemException", Some("Overflow or underflow in the arithmetic operation.")),
	("System.DivideByZeroException", "System.ArithmeticException", Some("Attempted to divide by zero.")),
	("System.OverflowException", "System.ArithmeticException", Some("Arithmetic operation resulted in an overflow.")),
	("System.NotFiniteNumberException", "System.ArithmeticException", Some("Number encountered was not a finite quantity.")),
	("System.FormatException", "System.SystemException", Some("One of the identified items was in an invalid format.")),
	("System.IndexOutOfRangeException", "System.SystemException", Some("Index was outside the bounds of the array.")),
	("System.InvalidCastException", "System.SystemException", Some("Specified cast is not valid.")),
	("System.InvalidOperationException", "System.SystemException", Some("Operation is not valid due to the current state of the object.")),
	("System.ObjectDisposedException", "System.InvalidOperationException", Some("Cannot access a disposed object.")),
	("System.NotSupportedException", "System.SystemException", Some("Specified method is not supported.")),
	("System.PlatformNotSupportedException", "System.NotSupportedException", Some("Operation is not supported on this platform.")),
	("System.NotImplementedException", "System.SystemException", Some("The method or operation is not implemented.")),
	("System.NullReferenceException", "System.SystemException", Some("Object reference not set to an instance of an object.")),
	("System.OutOfMemoryException", "System.SystemException", Some("Insufficient memory to continue the execution of the program.")),
	("System.StackOverflowException", "System.SystemException", Some("Operation caused a stack overflow.")),
	("System.ArrayTypeMismatchException", "System.SystemException", Some("Attempted to access an element as a type incompatible with the array.")),
	("System.RankException", "System.SystemException", Some("Attempted to operate on an array with the incorrect number of dimensions.")),
	("System.TypeLoadException", "System.SystemException", Some("Failure has occurred while loading a type.")),
	("System.TypeInitializationException", "System.SystemException", None),
	("System.MissingMemberException", "System.MemberAccessException", Some("Attempted to access a missing member.")),
	("System.MemberAccessException", "System.SystemException", Some("Cannot access member.")),
	("System.MissingMethodException", "System.MissingMemberException", Some("Attempted to access a missing method.")),
	("System.MissingFieldException", "System.MissingMemberException", Some("Attempted to access a non-existing field.")),
	("System.EntryPointNotFoundException", "System.TypeLoadException", Some("Entry point was not found.")),
	("System.DllNotFoundException", "System.TypeLoadException", Some("Dll was not found.")),
	("System.BadImageFormatException", "System.SystemException", Some("Format of the executable (.exe) or library (.dll) is invalid.")),
	("System.InvalidProgramException", "System.SystemException", Some("Common Language Runtime detected an invalid program.")),
	("System.ExecutionEngineException", "System.SystemException", Some("Internal error in the runtime.")),
	("System.TimeoutException", "System.SystemException", Some("The operation has timed out.")),
	("System.UnauthorizedAccessException", "System.SystemException", Some("Attempted to perform an unauthorized operation.")),
	("System.OperationCanceledException", "System.SystemException", Some("The operation was canceled.")),
	("System.AccessViolationException", "System.SystemException", Some("Attempted to read or write protected memory.")),
	("System.Collections.Generic.KeyNotFoundException", "System.SystemException", Some("The given key was not present in the dictionary.")),
	("System.IO.IOException", "System.SystemException", Some("I/O error occurred.")),
	("System.IO.FileNotFoundException", "System.IO.IOException", Some("Unable to find the specified file.")),
	("System.IO.DirectoryNotFoundException", "System.IO.IOException", Some("Attempted to access a path that is not on the disk.")),
	("System.IO.EndOfStreamException", "System.IO.IOException", Some("Attempted to read past the end of the stream.")),
	("System.IO.PathTooLongException", "System.IO.IOException", Some("The specified path, file name, or both are too long.")),
	("System.Threading.ThreadAbortException", "System.SystemException", Some("Thread was being aborted.")),
	("System.Threading.ThreadInterruptedException", "System.SystemException", Some("Thread was interrupted from a waiting state.")),
	("System.Threading.SynchronizationLockException", "System.SystemException", Some("Object synchronization method was called from an unsynchronized block of code.")),
	("System.ComponentModel.Win32Exception", "System.Runtime.InteropServices.ExternalException", Some("The operation completed successfully")),
	("System.Runtime.InteropServices.ExternalException", "System.SystemException", Some("External component has thrown an exception.")),
	("System.Runtime.InteropServices.COMException", "System.Runtime.InteropServices.ExternalException", Some("Error HRESULT E_FAIL has been returned from a call to a COM component.")),
	("System.Security.SecurityException", "System.SystemException", Some("Security error.")),
	("System.AggregateException", "System.Exception", Some("One or more errors occurred.")),
];

fn obj(v: Value) -> ObjId {
	v.obj().unwrap_or(0)
}

fn exception_to_string(rt: &mut Runtime, ex: Value) -> Result<Vec<u16>, Throw> {
	let msg = rt.call_virtual(ex, "get_Message", &[])?;
	let t = rt.type_of(ex).unwrap_or(rt.wk.exception);
	let mut s = s16(&rt.full_name(t));
	if let Some(m) = rt.str_of(msg) {
		if !m.is_empty() {
			s.extend_from_slice(&s16(": "));
			s.extend_from_slice(m);
		}
	}
	let (inner, st) = {
		let e = rt.ex_state(obj(ex));
		(e.inner, e.stack_trace.clone())
	};
	if !inner.is_null() {
		let i = rt.call_virtual(inner, "ToString", &[])?;
		s.extend_from_slice(&s16(" ---> "));
		s.extend(rt.js_string(i));
		s.extend_from_slice(&s16("\r\n   --- End of inner exception stack trace ---"));
	}
	if let Some(st) = st {
		s.extend_from_slice(&s16(&format!("\r\n{st}")));
	}
	Ok(s)
}

fn exception_def() -> NativeTypeDef {
	nt("System", "Exception")
		.ifaces(&["System.Runtime.Serialization.ISerializable"])
		.m(".ctor()", |rt, a, _| {
			rt.ex_state(obj(a[0]));
			ok_null()
		})
		.m(".ctor(string)", |rt, a, _| {
			rt.ex_state(obj(a[0])).message = a[1];
			ok_null()
		})
		.m(".ctor(string,System.Exception)", |rt, a, _| {
			let h = rt.ex_state(obj(a[0]));
			h.message = a[1];
			h.inner = a[2];
			ok_null()
		})
		.m("virtual get_Message()", |rt, a, _| {
			let m = rt.exception_message(obj(a[0]));
			ret_str(rt, m)
		})
		.m("get_InnerException()", |rt, a, _| Ok(rt.ex_state(obj(a[0])).inner))
		.m("virtual get_StackTrace()", |rt, a, _| match rt.ex_state(obj(a[0])).stack_trace.clone() {
			Some(s) => ret_s(rt, &s),
			None => ok_null(),
		})
		.m("virtual get_Source()", |rt, a, _| {
			let t = rt.type_of(a[0]).unwrap_or(rt.wk.exception);
			let n = rt.t(t).assembly.map(|x| rt.assemblies[x as usize].name.clone()).unwrap_or_else(|| "mscorlib".into());
			ret_s(rt, &n)
		})
		.m("virtual set_Source(string)", |_, _, _| ok_null())
		.m("get_HResult()", |rt, a, _| ok_i(rt.ex_state(obj(a[0])).hresult))
		.m("set_HResult(int)", |rt, a, _| {
			rt.ex_state(obj(a[0])).hresult = a[1].i4();
			ok_null()
		})
		.m("virtual get_Data()", |rt, a, _| {
			let d = rt.ex_state(obj(a[0])).data;
			if !d.is_null() {
				return Ok(d);
			}
			let ht = rt.ty("System.Collections.Hashtable")?;
			let o = Value::Obj(rt.new_object(ht));
			rt.ex_state(obj(a[0])).data = o;
			Ok(o)
		})
		.m("virtual get_HelpLink()", |_, _, _| ok_null())
		.m("virtual set_HelpLink(string)", |_, _, _| ok_null())
		.m("get_TargetSite()", |_, _, _| ok_null())
		.m("virtual GetBaseException()", |rt, a, _| {
			let mut e = a[0];
			loop {
				let i = rt.ex_state(obj(e)).inner;
				if i.is_null() {
					return Ok(e);
				}
				e = i;
			}
		})
		.m("virtual ToString()", |rt, a, _| {
			let s = exception_to_string(rt, a[0])?;
			ret_str(rt, s)
		})
		.m("GetType()", |rt, a, _| {
			let t = rt.type_of(a[0]).unwrap_or(rt.wk.exception);
			Ok(rt.type_object_of(t))
		})
}

fn exception_defs() -> Vec<NativeTypeDef> {
	let mut out = vec![exception_def()];
	for &(full, base, def_msg) in EXCEPTIONS {
		let dot = full.rfind('.').unwrap();
		let mut d = nt(&full[..dot], &full[dot + 1..])
			.base(base)
			.m(".ctor()", move |rt, a, _| {
				let dm = def_msg.map(|m| rt.new_str(m));
				let h = rt.ex_state(obj(a[0]));
				if let (Some(m), true) = (dm, h.message.is_null()) {
					h.message = m;
				}
				ok_null()
			})
			.m(".ctor(string)", |rt, a, _| {
				rt.ex_state(obj(a[0])).message = a[1];
				ok_null()
			})
			.m(".ctor(string,System.Exception)", |rt, a, _| {
				let h = rt.ex_state(obj(a[0]));
				h.message = a[1];
				h.inner = a[2];
				ok_null()
			});
		let set = |d: &mut NativeTypeDef, k: &str, f: NativeFn| {
			if let Some(i) = d.methods.iter().position(|(kk, _)| kk == k) {
				d.methods[i].1 = f;
			} else {
				d.methods.push((k.to_string(), f));
			}
		};
		if matches!(full, "System.ArgumentNullException" | "System.ArgumentOutOfRangeException" | "System.ArgumentException") {
			let is_arg = full == "System.ArgumentException";
			set(
				&mut d,
				".ctor(string,string)",
				Rc::new(move |rt: &mut Runtime, a: &[Value], _| {
					let dm = def_msg.map(|m| rt.new_str(m)).unwrap_or(Value::Null);
					let h = rt.ex_state(obj(a[0]));
					if is_arg {
						h.message = a[1];
						h.param_name = a[2];
					} else {
						h.param_name = a[1];
						h.message = if a.len() > 2 { a[2] } else { dm };
					}
					ok_null()
				}),
			);
			if !is_arg {
				set(
					&mut d,
					".ctor(string)",
					Rc::new(move |rt: &mut Runtime, a: &[Value], _| {
						let dm = def_msg.map(|m| rt.new_str(m)).unwrap_or(Value::Null);
						let h = rt.ex_state(obj(a[0]));
						h.param_name = a[1];
						h.message = dm;
						ok_null()
					}),
				);
			}
			set(&mut d, "virtual get_ParamName()", Rc::new(|rt: &mut Runtime, a: &[Value], _| Ok(rt.ex_state(obj(a[0])).param_name)));
			set(
				&mut d,
				"virtual get_Message()",
				Rc::new(move |rt: &mut Runtime, a: &[Value], _| {
					let (m, p) = {
						let h = rt.ex_state(obj(a[0]));
						(h.message, h.param_name)
					};
					let mut base = match rt.str_of(m) {
						Some(s) => s.to_vec(),
						None => s16(def_msg.unwrap_or("")),
					};
					if let Some(ps) = rt.str_of(p) {
						if !ps.is_empty() {
							let ps = ps.to_vec();
							base.extend_from_slice(&s16("\r\nParameter name: "));
							base.extend(ps);
						}
					}
					ret_str(rt, base)
				}),
			);
			if full == "System.ArgumentOutOfRangeException" {
				set(
					&mut d,
					".ctor(string,object,string)",
					Rc::new(|rt: &mut Runtime, a: &[Value], _| {
						let h = rt.ex_state(obj(a[0]));
						h.param_name = a[1];
						h.message = a[3];
						ok_null()
					}),
				);
			}
		}
		if full == "System.ObjectDisposedException" {
			set(
				&mut d,
				".ctor(string)",
				Rc::new(|rt: &mut Runtime, a: &[Value], _| {
					let n = rt.js_string(a[1]);
					let m = rt.new_str(&format!("Cannot access a disposed object.\r\nObject name: '{}'.", lossy(&n)));
					rt.ex_state(obj(a[0])).message = m;
					ok_null()
				}),
			);
		}
		if full == "System.IO.FileNotFoundException" {
			set(
				&mut d,
				".ctor(string,string)",
				Rc::new(|rt: &mut Runtime, a: &[Value], _| {
					let h = rt.ex_state(obj(a[0]));
					h.message = a[1];
					h.file_name = a[2];
					ok_null()
				}),
			);
			set(&mut d, "get_FileName()", Rc::new(|rt: &mut Runtime, a: &[Value], _| Ok(rt.ex_state(obj(a[0])).file_name)));
		}
		if full == "System.ComponentModel.Win32Exception" {
			set(
				&mut d,
				".ctor(int)",
				Rc::new(|rt: &mut Runtime, a: &[Value], _| {
					let m = rt.new_str(&format!("Win32 error {}", a[1].i4()));
					let h = rt.ex_state(obj(a[0]));
					h.message = m;
					h.native_error = a[1].i4();
					ok_null()
				}),
			);
			set(&mut d, "get_NativeErrorCode()", Rc::new(|rt: &mut Runtime, a: &[Value], _| ok_i(rt.ex_state(obj(a[0])).native_error)));
		}
		out.push(d);
	}
	out
}

fn nullable_def() -> NativeTypeDef {
	nt("System", "Nullable`1")
		.kind(TypeKind::ValueType)
		.generic(1)
		.field("hasValue", "bool", false, NInit::Default)
		.field("value", "!0", false, NInit::Default)
		.m(".ctor(!0)", |rt, a, _| {
			let s = rt.val(a[0]);
			let v = rt.copy_val(a[1]);
			rt.field_set(s, 0, Value::I4(1));
			rt.field_set(s, 1, v);
			ok_null()
		})
		.m("get_HasValue()", |rt, a, _| {
			let s = rt.val(a[0]);
			Ok(rt.field_get(s, 0))
		})
		.m("get_Value()", |rt, a, _| {
			let s = rt.val(a[0]);
			if !rt.field_get(s, 0).truthy() {
				return Err(rt.exception("System.InvalidOperationException", Some("Nullable object must have a value.")));
			}
			Ok(rt.field_get(s, 1))
		})
		.m("GetValueOrDefault()", |rt, a, m| {
			let s = rt.val(a[0]);
			if rt.field_get(s, 0).truthy() {
				return Ok(rt.field_get(s, 1));
			}
			let t = rt.t(rt.m(m).decl).type_args[0];
			Ok(rt.default_value(t))
		})
		.m("GetValueOrDefault(!0)", |rt, a, _| {
			let s = rt.val(a[0]);
			Ok(if rt.field_get(s, 0).truthy() { rt.field_get(s, 1) } else { a[1] })
		})
		.m("virtual ToString()", |rt, a, m| {
			let s = rt.val(a[0]);
			if !rt.field_get(s, 0).truthy() {
				return ret_s(rt, "");
			}
			let t = rt.t(rt.m(m).decl).type_args[0];
			let v = rt.field_get(s, 1);
			let r = rt.to_str(v, Some(t))?;
			ret_str(rt, r)
		})
		.m("virtual Equals(object)", |rt, a, _| {
			let s = rt.val(a[0]);
			if !rt.field_get(s, 0).truthy() {
				return ok_b(a[1].is_null());
			}
			let st = rt.type_of(s).unwrap();
			let t = rt.t(st).type_args[0];
			let v = rt.field_get(s, 1);
			let b = rt.box_(v, t);
			ok_b(managed_equals(rt, b, a[1])?)
		})
		.m("virtual GetHashCode()", |rt, a, _| {
			let s = rt.val(a[0]);
			if !rt.field_get(s, 0).truthy() {
				return ok_i(0);
			}
			let v = rt.field_get(s, 1);
			ok_i(hash_code_of(rt, v))
		})
		.m("static op_Implicit(!0)", |rt, a, m| {
			let t = rt.m(m).decl;
			let s = Value::Obj(rt.new_struct(t));
			rt.field_set(s, 0, Value::I4(1));
			rt.field_set(s, 1, a[0]);
			Ok(s)
		})
		.m("static op_Explicit(System.Nullable`1<!0>)", |rt, a, _| {
			if !rt.field_get(a[0], 0).truthy() {
				return Err(rt.exception("System.InvalidOperationException", Some("Nullable object must have a value.")));
			}
			Ok(rt.field_get(a[0], 1))
		})
}

fn int_ptr(unsigned: bool) -> NativeTypeDef {
	let slf = if unsigned { "UIntPtr" } else { "IntPtr" };
	nt("System", slf)
		.kind(TypeKind::ValueType)
		.prim(if unsigned { Prim::U } else { Prim::I })
		.field("Zero", slf, true, NInit::I4(0))
		.m(".ctor(int)", |rt, a, _| {
			if let Value::Ptr(p) = a[0] {
				rt.store(p, Value::I4(a[1].i4()));
			}
			ok_null()
		})
		.m(".ctor(long)", |rt, a, _| {
			if let Value::Ptr(p) = a[0] {
				rt.store(p, Value::I4(a[1].i8() as i32));
			}
			ok_null()
		})
		.m("ToInt32()", |rt, a, _| ok_i(rt.val(a[0]).i4()))
		.m("ToInt64()", move |rt, a, _| {
			let v = rt.val(a[0]).i4();
			Ok(Value::I8(if unsigned { v as u32 as i64 } else { v as i64 }))
		})
		.m("ToUInt32()", |rt, a, _| ok_i(rt.val(a[0]).i4()))
		.m("ToPointer()", |rt, a, _| Ok(rt.val(a[0])))
		.m("virtual ToString()", move |rt, a, _| {
			let v = rt.val(a[0]).i4();
			ret_s(rt, &if unsigned { (v as u32).to_string() } else { v.to_string() })
		})
		.m("ToString(string)", move |rt, a, _| {
			let v = rt.val(a[0]);
			let f = opt_str(rt, a[1]).map(|s| lossy(&s));
			ret_s(rt, &format_number(v, if unsigned { Prim::U4 } else { Prim::I4 }, f.as_deref()))
		})
		.m("virtual Equals(object)", |rt, a, _| {
			let v = rt.val(a[0]);
			ok_b(matches!(rt.boxed_parts(a[1]), Some((_, x)) if crate::numeric::identical(x, v)))
		})
		.m("virtual GetHashCode()", |rt, a, _| ok_i(rt.val(a[0]).i4()))
		.m("static get_Size()", |_, _, _| ok_i(4))
		.m("static op_Explicit(int)", |_, a, _| ok_i(a[0].i4()))
		.m("static op_Explicit(long)", |_, a, _| ok_i(a[0].i8() as i32))
		.m("static op_Explicit(uint)", |_, a, _| ok_i(a[0].i4()))
		.m("static op_Explicit(ulong)", |_, a, _| ok_i(a[0].i8() as i32))
		.m("static op_Explicit(void*)", |_, a, _| Ok(a[0]))
		.m(format!("static op_Explicit(System.{slf})"), |_, a, _| Ok(a[0]))
		.m(format!("static op_Equality(System.{slf},System.{slf})"), |_, a, _| ok_b(a[0].i4() == a[1].i4()))
		.m(format!("static op_Inequality(System.{slf},System.{slf})"), |_, a, _| ok_b(a[0].i4() != a[1].i4()))
		.m(format!("static op_Addition(System.{slf},int)"), |_, a, _| ok_i(a[0].i4().wrapping_add(a[1].i4())))
		.m(format!("static op_Subtraction(System.{slf},int)"), |_, a, _| ok_i(a[0].i4().wrapping_sub(a[1].i4())))
		.m(format!("static Add(System.{slf},int)"), |_, a, _| ok_i(a[0].i4().wrapping_add(a[1].i4())))
}

fn attr(ns: &str, name: &str) -> NativeTypeDef {
	nt(ns, name).base("System.Attribute").lenient().m(".ctor()", |_, _, _| ok_null()).m(".ctor(...)", |_, _, _| ok_null())
}

fn asm_of(rt: &Runtime, v: Value) -> u32 {
	match rt.host(v) {
		Some(Host::Asm(a)) | Some(Host::AsmName(a)) => *a,
		_ => 0,
	}
}

fn asm_full_name(rt: &Runtime, a: u32) -> String {
	let ad = &rt.assemblies[a as usize];
	let v = ad.version.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(".");
	format!("{}, Version={v}, Culture=neutral, PublicKeyToken=null", ad.name)
}

fn version_obj(rt: &mut Runtime, parts: [i32; 4]) -> NResult {
	let vt = rt.ty("System.Version")?;
	Ok(rt.new_object_with(vt, Host::Version(parts)))
}

fn version_parts(rt: &Runtime, v: Value) -> [i32; 4] {
	match rt.host(v) {
		Some(Host::Version(p)) => *p,
		_ => [0, 0, -1, -1],
	}
}

pub fn version_type() -> NativeTypeDef {
	let set = |rt: &mut Runtime, v: Value, p: [i32; 4]| {
		rt.set_host(v, Host::Version(p));
		ok_null()
	};
	nt("System", "Version")
		.m(".ctor(int,int)", move |rt, a, _| set(rt, a[0], [a[1].i4(), a[2].i4(), -1, -1]))
		.m(".ctor(int,int,int)", move |rt, a, _| set(rt, a[0], [a[1].i4(), a[2].i4(), a[3].i4(), -1]))
		.m(".ctor(int,int,int,int)", move |rt, a, _| set(rt, a[0], [a[1].i4(), a[2].i4(), a[3].i4(), a[4].i4()]))
		.m(".ctor(string)", move |rt, a, _| {
			let s = rt.string(a[1]);
			let mut p = [-1i32; 4];
			for (i, x) in s.split('.').take(4).enumerate() {
				p[i] = x.trim().parse::<f64>().map(|f| f as i32).unwrap_or(0);
			}
			set(rt, a[0], p)
		})
		.m("get_Major()", |rt, a, _| ok_i(version_parts(rt, a[0])[0]))
		.m("get_Minor()", |rt, a, _| ok_i(version_parts(rt, a[0])[1]))
		.m("get_Build()", |rt, a, _| ok_i(version_parts(rt, a[0])[2]))
		.m("get_Revision()", |rt, a, _| ok_i(version_parts(rt, a[0])[3]))
		.m("virtual ToString()", |rt, a, _| {
			let p = version_parts(rt, a[0]);
			let s = p.iter().filter(|&&x| x >= 0).map(|x| x.to_string()).collect::<Vec<_>>().join(".");
			ret_s(rt, &s)
		})
}

// RuntimeHelpers.InitializeArray copies a field's RVA data into a primitive array (array
// initializers); the TypeScript BCL leaves the type as a lenient stub
fn runtime_helpers() -> NativeTypeDef {
	nt("System.Runtime.CompilerServices", "RuntimeHelpers")
		.m("static InitializeArray(System.Array,System.RuntimeFieldHandle)", |rt, a, _| {
			let h = rt.val(a[1]);
			let Some(Host::Field(f)) = rt.host(h).map(|h| h.clone_host()) else { return ok_null() };
			let (rva, decl) = (rt.f(f).rva, rt.f(f).decl);
			let Some(asm) = rt.t(decl).assembly.filter(|x| rt.assemblies[*x as usize].md.is_some()) else { return ok_null() };
			let Some(arr) = rt.arr(a[0]) else { return Err(arg_null(rt, "array")) };
			let (elem, n) = (arr.elem, arr.data.len());
			let size = match rt.elem_prim(elem) {
				Some(Prim::Bool | Prim::I1 | Prim::U1) => 1,
				Some(Prim::Char | Prim::I2 | Prim::U2) => 2,
				Some(Prim::I8 | Prim::U8 | Prim::R8) => 8,
				Some(_) => 4,
				None => return Err(rt.exception("System.ArgumentException", Some("The array must be an array of primitives."))),
			};
			let p = rt.elem_prim(elem).unwrap();
			let md = rt.md(asm);
			let bytes = md.rva_bytes(rva, n * size).to_vec();
			let arr = rt.arr_mut(a[0]).unwrap();
			for i in 0..n.min(bytes.len() / size) {
				let b = &bytes[i * size..(i + 1) * size];
				let v = match (size, p) {
					(1, Prim::I1) => Value::I4(b[0] as i8 as i32),
					(1, _) => Value::I4(b[0] as i32),
					(2, Prim::I2) => Value::I4(i16::from_le_bytes([b[0], b[1]]) as i32),
					(2, _) => Value::I4(u16::from_le_bytes([b[0], b[1]]) as i32),
					(4, Prim::R4) => Value::F(f32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64),
					(4, _) => Value::I4(i32::from_le_bytes([b[0], b[1], b[2], b[3]])),
					(_, Prim::R8) => Value::F(f64::from_le_bytes(b.try_into().unwrap())),
					_ => Value::I8(i64::from_le_bytes(b.try_into().unwrap())),
				};
				arr.data.set(i, v);
			}
			ok_null()
		})
		.m("static GetHashCode(object)", |rt, a, _| match a[0] {
			Value::Obj(o) => ok_i(rt.hash_of(o)),
			_ => ok_i(0),
		})
		.m("static EnsureSufficientExecutionStack()", |_, _, _| ok_null())
}

pub fn core_types() -> Vec<NativeTypeDef> {
	let mut v = vec![
		object_def(),
		value_type_def(),
		enum_def(),
		nt("System", "Void").kind(TypeKind::ValueType),
		primitive("Boolean", Prim::Bool, nt("", "").m("virtual ToString()", |rt, a, _| ret_s(rt, if rt.val(a[0]).truthy() { "True" } else { "False" })).methods),
		primitive("Char", Prim::Char, char_extra()),
		primitive("SByte", Prim::I1, Vec::new()),
		primitive("Byte", Prim::U1, Vec::new()),
		primitive("Int16", Prim::I2, Vec::new()),
		primitive("UInt16", Prim::U2, Vec::new()),
		primitive("Int32", Prim::I4, Vec::new()),
		primitive("UInt32", Prim::U4, Vec::new()),
		primitive("Int64", Prim::I8, Vec::new()),
		primitive("UInt64", Prim::U8, Vec::new()),
		primitive("Single", Prim::R4, float_extra(true)),
		primitive("Double", Prim::R8, float_extra(false)),
		int_ptr(false),
		int_ptr(true),
		nt("System", "TypedReference").kind(TypeKind::ValueType),
		type_def(),
		nt("System", "RuntimeType").base("System.Type"),
		nt("System.Reflection", "MemberInfo").abstract_().lenient(),
		nt("System.Reflection", "MethodBase").base("System.Reflection.MemberInfo").lenient(),
		nt("System.Reflection", "MethodInfo")
			.base("System.Reflection.MethodBase")
			.lenient()
			.m("virtual get_Name()", |rt, a, _| {
				let n = match rt.host(a[0]) {
					Some(Host::Method(m)) => rt.m(*m).name.to_string(),
					_ => String::new(),
				};
				ret_s(rt, &n)
			})
			.m("virtual ToString()", |rt, a, _| {
				let n = match rt.host(a[0]) {
					Some(Host::Method(m)) => rt.m(*m).name.to_string(),
					_ => String::new(),
				};
				ret_s(rt, &n)
			}),
		nt("System.Reflection", "Assembly")
			.lenient()
			.m("static GetExecutingAssembly()", |rt, _, _| {
				let t = rt.frames.last().map(|f| rt.m(f.m).decl);
				Ok(assembly_object(rt, t))
			})
			.m("static GetEntryAssembly()", |rt, _, _| {
				if rt.assemblies.len() < 2 {
					return ok_null();
				}
				let t = rt.type_def(1, 1);
				Ok(assembly_object(rt, Some(t)))
			})
			.m("static GetCallingAssembly()", |rt, _, _| {
				let n = rt.frames.len();
				let t = if n >= 2 { Some(rt.m(rt.frames[n - 2].m).decl) } else { None };
				Ok(assembly_object(rt, t))
			})
			.m("virtual get_Location()", |rt, a, _| {
				let x = asm_of(rt, a[0]);
				let ad = &rt.assemblies[x as usize];
				let s = if ad.location.is_empty() { format!("{}{}.exe", rt.base_directory, ad.name) } else { ad.location.clone() };
				ret_s(rt, &s)
			})
			.m("virtual get_FullName()", |rt, a, _| {
				let s = asm_full_name(rt, asm_of(rt, a[0]));
				ret_s(rt, &s)
			})
			.m("virtual GetName()", |rt, a, _| {
				let x = asm_of(rt, a[0]);
				let t = rt.ty("System.Reflection.AssemblyName")?;
				Ok(rt.new_object_with(t, Host::AsmName(x)))
			})
			.m("virtual ToString()", |rt, a, _| {
				let s = asm_full_name(rt, asm_of(rt, a[0]));
				ret_s(rt, &s)
			}),
		nt("System.Reflection", "AssemblyName")
			.lenient()
			.m("get_Name()", |rt, a, _| {
				let n = rt.assemblies[asm_of(rt, a[0]) as usize].name.clone();
				ret_s(rt, &n)
			})
			.m("get_Version()", |rt, a, _| {
				let v = rt.assemblies[asm_of(rt, a[0]) as usize].version;
				version_obj(rt, [v[0] as i32, v[1] as i32, v[2] as i32, v[3] as i32])
			}),
		version_type(),
		handle_def("RuntimeTypeHandle"),
		handle_def("RuntimeFieldHandle"),
		handle_def("RuntimeMethodHandle"),
		delegate_def(),
		nt("System", "MulticastDelegate").base("System.Delegate").abstract_(),
	];
	v.extend(exception_defs());
	v.push(runtime_helpers());
	v.push(nullable_def());
	v.push(nt("System", "Attribute").abstract_().m(".ctor()", |_, _, _| ok_null()));
	for (ns, n) in [
		("System", "FlagsAttribute"),
		("System", "SerializableAttribute"),
		("System", "STAThreadAttribute"),
		("System", "MTAThreadAttribute"),
		("System", "ObsoleteAttribute"),
		("System", "AttributeUsageAttribute"),
		("System", "ParamArrayAttribute"),
		("System", "CLSCompliantAttribute"),
		("System.Diagnostics", "DebuggerStepThroughAttribute"),
		("System.Diagnostics", "DebuggableAttribute"),
		("System.Diagnostics", "DebuggerBrowsableAttribute"),
		("System.Diagnostics", "DebuggerHiddenAttribute"),
		("System.Diagnostics", "DebuggerDisplayAttribute"),
		("System.Diagnostics", "ConditionalAttribute"),
		("System.Runtime.CompilerServices", "CompilerGeneratedAttribute"),
		("System.Runtime.CompilerServices", "CompilationRelaxationsAttribute"),
		("System.Runtime.CompilerServices", "RuntimeCompatibilityAttribute"),
		("System.Runtime.CompilerServices", "ExtensionAttribute"),
		("System.Runtime.CompilerServices", "IteratorStateMachineAttribute"),
		("System.Runtime.CompilerServices", "AsyncStateMachineAttribute"),
		("System.Runtime.InteropServices", "DllImportAttribute"),
		("System.Runtime.InteropServices", "StructLayoutAttribute"),
		("System.Runtime.InteropServices", "MarshalAsAttribute"),
		("System.Runtime.InteropServices", "ComVisibleAttribute"),
		("System.Runtime.InteropServices", "GuidAttribute"),
		("System.Runtime.Versioning", "TargetFrameworkAttribute"),
		("System.Reflection", "AssemblyTitleAttribute"),
		("System.Reflection", "AssemblyDescriptionAttribute"),
		("System.Reflection", "AssemblyConfigurationAttribute"),
		("System.Reflection", "AssemblyCompanyAttribute"),
		("System.Reflection", "AssemblyProductAttribute"),
		("System.Reflection", "AssemblyCopyrightAttribute"),
		("System.Reflection", "AssemblyTrademarkAttribute"),
		("System.Reflection", "AssemblyCultureAttribute"),
		("System.Reflection", "AssemblyVersionAttribute"),
		("System.Reflection", "AssemblyFileVersionAttribute"),
		("System.Reflection", "DefaultMemberAttribute"),
	] {
		v.push(attr(ns, n));
	}
	v.push(nt("System", "IDisposable").kind(TypeKind::Interface).m("virtual Dispose()", |_, _, _| ok_null()));
	for n in ["ICloneable", "IComparable", "IFormattable", "IConvertible", "IFormatProvider", "IServiceProvider", "IAsyncResult"] {
		v.push(nt("System", n).kind(TypeKind::Interface));
	}
	v.push(nt("System", "IComparable`1").kind(TypeKind::Interface).generic(1));
	v.push(nt("System", "IEquatable`1").kind(TypeKind::Interface).generic(1));
	v.push(nt("System.Runtime.Serialization", "ISerializable").kind(TypeKind::Interface));
	v.push(nt("System", "EventArgs").m(".ctor()", |_, _, _| ok_null()).field(
		"Empty",
		"System.EventArgs",
		true,
		NInit::Lazy(|rt| {
			let t = rt.ty("System.EventArgs").unwrap();
			Value::Obj(rt.new_object(t))
		}),
	));
	v.push(nt("System", "EventHandler").delegate());
	v.push(nt("System", "EventHandler`1").delegate().generic(1));
	v.push(nt("System", "Action").delegate());
	for n in 1..=8 {
		v.push(nt("System", &format!("Action`{n}")).delegate().generic(n));
	}
	for n in 1..=9 {
		v.push(nt("System", &format!("Func`{n}")).delegate().generic(n));
	}
	v.push(nt("System", "Predicate`1").delegate().generic(1));
	v.push(nt("System", "Comparison`1").delegate().generic(1));
	v.push(nt("System", "Converter`2").delegate().generic(2));
	v.push(nt("System", "AsyncCallback").delegate());
	v.push(nt("System", "UnhandledExceptionEventHandler").delegate());
	v.push(
		nt("System", "UnhandledExceptionEventArgs")
			.base("System.EventArgs")
			.m("get_ExceptionObject()", |rt, a, _| {
				Ok(match rt.host(a[0]) {
					Some(Host::UnhandledArgs(v)) => *v,
					_ => Value::Null,
				})
			})
			.m("get_IsTerminating()", |_, _, _| ok_i(1)),
	);
	v
}

impl Runtime {
	pub fn method_hash(&mut self, m: MethodId) -> i32 {
		self.hash_of(0x8000_0000 | m)
	}
}
