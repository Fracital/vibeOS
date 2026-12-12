// System.String, System.Text.StringBuilder, composite formatting, System.Console,
// System.Math, System.Convert and System.Environment (src/nt/clr/bcl/text.ts).

use super::collate::culture_compare;
use super::format::*;
use super::*;
use crate::objects::lossy;
use crate::types::*;
use crate::value::*;

// formats one argument of String.Format / Console.WriteLine
pub fn format_arg(rt: &mut Runtime, v: Value, format: Option<&[u16]>, declared: Option<TypeId>) -> Result<Vec<u16>, Throw> {
	if v.is_null() {
		return Ok(Vec::new());
	}
	if let Some(s) = rt.str_of(v) {
		return Ok(s.to_vec());
	}
	let mut t = None;
	let mut raw = v;
	if let Some((bt, inner)) = rt.boxed_parts(v) {
		t = Some(bt);
		raw = inner;
	} else if let Some(d) = declared {
		let td = rt.t(d);
		if td.prim.is_some() || td.kind == TypeKind::Enum || td.kind == TypeKind::ValueType {
			t = Some(d);
		}
	}
	if let Some(t) = t {
		if rt.t(t).kind == TypeKind::Enum {
			return Ok(s16(&rt.enum_to_string(t, raw)));
		}
		if let Some(p) = rt.t(t).prim {
			let f = format.map(lossy);
			return Ok(s16(&format_number(raw, p, f.as_deref())));
		}
	}
	if let Some(fmt) = format {
		if rt.is_object(v) || rt.is_boxed(v) {
			let ft = rt.type_of(v).unwrap();
			if let Some(m) = rt.find_virtual_by_name(ft, "ToString", 2) {
				if rt.m(m).native.is_none() {
					let slf = if rt.is_boxed(v) { Value::Ptr(Ptr::Box(v.obj().unwrap())) } else { v };
					let fs = rt.new_string(fmt);
					let r = rt.invoke(m, &[slf, fs, Value::Null])?;
					return Ok(rt.js_string(r));
				}
			}
		}
	}
	rt.to_str(v, declared)
}

pub fn composite_format(rt: &mut Runtime, fmt: Value, args: &[Value], declared: Option<&[TypeId]>) -> Result<Vec<u16>, Throw> {
	let Some(f) = opt_str(rt, fmt) else { return Err(arg_null(rt, "format")) };
	let Ok(parts) = parse_composite(&f) else { return Err(rt.exception("System.FormatException", Some("Input string was not in a correct format."))) };
	let mut out = Vec::new();
	for p in parts {
		match p {
			Part::Lit(l) => out.extend(l),
			Part::Hole { index, align, format } => {
				if index >= args.len() {
					return Err(rt.exception("System.FormatException", Some("Index (zero based) must be greater than or equal to zero and less than the size of the argument list.")));
				}
				let d = declared.and_then(|d| d.get(index).copied());
				let s = format_arg(rt, args[index], format.as_deref(), d)?;
				out.extend(align_text(s, align));
			}
		}
	}
	Ok(out)
}

// arguments after the format string: either a params object[] or individual objects
pub(super) fn format_args_from(rt: &Runtime, a: &[Value], from: usize, params: &[TypeId]) -> Vec<Value> {
	if a.len() == from + 1 && params.get(from).map(|&t| rt.t(t).kind == TypeKind::Array).unwrap_or(false) && rt.is_array(a[from]) {
		return rt.array_items(a[from]);
	}
	a[from.min(a.len())..].to_vec()
}

fn cmp_ord(a: &[u16], b: &[u16]) -> i32 {
	match a.cmp(b) {
		std::cmp::Ordering::Less => -1,
		std::cmp::Ordering::Greater => 1,
		_ => 0,
	}
}

fn culture_cmp(a: Option<&[u16]>, b: Option<&[u16]>, ignore_case: bool) -> i32 {
	match (a, b) {
		(Some(x), Some(y)) if x == y => 0,
		(None, None) => 0,
		(None, _) => -1,
		(_, None) => 1,
		(Some(x), Some(y)) => culture_compare(x, y, ignore_case),
	}
}

fn ignores_case(c: i32) -> bool {
	c == 1 || c == 3 || c == 5
}

// String.prototype.toUpperCase / toLowerCase, keeping unpaired surrogates
pub fn js_case(s: &[u16], upper: bool) -> Vec<u16> {
	let mut out = Vec::with_capacity(s.len());
	for r in char::decode_utf16(s.iter().copied()) {
		match r {
			Ok(c) => {
				if c.is_ascii() {
					out.push(if upper { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() } as u16);
				} else if upper {
					for u in c.to_uppercase() {
						let mut b = [0u16; 2];
						out.extend_from_slice(u.encode_utf16(&mut b));
					}
				} else {
					for u in c.to_lowercase() {
						let mut b = [0u16; 2];
						out.extend_from_slice(u.encode_utf16(&mut b));
					}
				}
			}
			Err(e) => out.push(e.unpaired_surrogate()),
		}
	}
	out
}

pub fn index_of(s: &[u16], pat: &[u16], from: i64) -> i32 {
	let n = s.len() as i64;
	let start = from.clamp(0, n) as usize;
	if pat.is_empty() {
		return start as i32;
	}
	if pat.len() > s.len() {
		return -1;
	}
	for i in start..=(s.len() - pat.len()) {
		if s[i..i + pat.len()] == *pat {
			return i as i32;
		}
	}
	-1
}

pub fn last_index_of(s: &[u16], pat: &[u16], from: i64) -> i32 {
	let n = s.len() as i64;
	let start = from.clamp(0, n);
	if pat.len() > s.len() {
		return -1;
	}
	let max = (s.len() - pat.len()) as i64;
	let mut i = start.min(max);
	while i >= 0 {
		let iu = i as usize;
		if s[iu..iu + pat.len()] == *pat {
			return i as i32;
		}
		i -= 1;
	}
	-1
}

// String.prototype.slice
pub fn js_slice(s: &[u16], a: i64, b: Option<i64>) -> Vec<u16> {
	let n = s.len() as i64;
	let norm = |x: i64| if x < 0 { (n + x).max(0) } else { x.min(n) };
	let (from, to) = (norm(a), norm(b.unwrap_or(n)));
	if from >= to { Vec::new() } else { s[from as usize..to as usize].to_vec() }
}

// String.prototype.substr
pub fn js_substr(s: &[u16], start: i64, len: Option<i64>) -> Vec<u16> {
	let n = s.len() as i64;
	let st = if start < 0 { (n + start).max(0) } else { start.min(n) };
	let l = len.unwrap_or(n - st).clamp(0, n - st);
	s[st as usize..(st + l) as usize].to_vec()
}

fn pad(s: &[u16], width: i32, ch: u16, start: bool) -> Vec<u16> {
	if width as usize <= s.len() || width < 0 {
		return s.to_vec();
	}
	let p = vec![ch; width as usize - s.len()];
	if start { [p, s.to_vec()].concat() } else { [s.to_vec(), p].concat() }
}

fn split_join(s: &[u16], pat: &[u16], rep: &[u16]) -> Vec<u16> {
	if pat.is_empty() {
		// JS split('') yields single units
		let mut out = Vec::new();
		for (i, &c) in s.iter().enumerate() {
			if i > 0 {
				out.extend_from_slice(rep);
			}
			out.push(c);
		}
		return out;
	}
	let mut out = Vec::with_capacity(s.len());
	let mut i = 0;
	while i < s.len() {
		if s.len() - i >= pat.len() && s[i..i + pat.len()] == *pat {
			out.extend_from_slice(rep);
			i += pat.len();
		} else {
			out.push(s[i]);
			i += 1;
		}
	}
	out
}

fn chars_of(rt: &Runtime, v: Value) -> Option<Vec<Vec<u16>>> {
	if v.is_null() {
		return None;
	}
	if rt.is_array(v) {
		return Some(rt.array_items(v).into_iter().map(|c| vec![c.i4() as u16]).collect());
	}
	Some(vec![vec![v.i4() as u16]])
}

fn is_trim_space(c: u16) -> bool {
	is_js_space(c as u32) || c == 0x85
}

fn trim_chars(s: &[u16], chars: Option<Vec<Vec<u16>>>, start: bool, end: bool) -> Vec<u16> {
	let mut i = 0;
	let mut j = s.len();
	match chars {
		Some(cs) if !cs.is_empty() => {
			let has = |c: u16| cs.iter().any(|x| x.len() == 1 && x[0] == c);
			if start {
				while i < j && has(s[i]) {
					i += 1;
				}
			}
			if end {
				while j > i && has(s[j - 1]) {
					j -= 1;
				}
			}
		}
		_ => {
			if start {
				while i < j && is_trim_space(s[i]) {
					i += 1;
				}
			}
			if end {
				while j > i && is_trim_space(s[j - 1]) {
					j -= 1;
				}
			}
		}
	}
	s[i..j].to_vec()
}

fn split(rt: &mut Runtime, s: &[u16], seps: Option<Vec<Vec<u16>>>, count: i64, remove_empty: bool) -> NResult {
	let seps = match seps {
		Some(v) if !v.is_empty() => v,
		_ => [" ", "\t", "\n", "\r", "\x0b", "\x0c"].iter().map(|x| s16(x)).collect(),
	};
	let mut parts: Vec<Vec<u16>> = Vec::new();
	let mut cur = Vec::new();
	let mut i = 0;
	while i < s.len() {
		let sep = seps.iter().find(|x| !x.is_empty() && s.len() - i >= x.len() && s[i..i + x.len()] == ***x);
		match sep {
			Some(sep) if (parts.len() as i64) < count - 1 => {
				if !(remove_empty && cur.is_empty()) {
					parts.push(std::mem::take(&mut cur));
				} else {
					cur.clear();
				}
				i += sep.len();
			}
			_ => {
				cur.push(s[i]);
				i += 1;
			}
		}
	}
	if !(remove_empty && cur.is_empty()) {
		parts.push(cur);
	}
	let vals: Vec<Value> = parts.into_iter().map(|p| rt.new_string_vec(p)).collect();
	let t = rt.wk.string;
	Ok(rt.array_from(t, &vals))
}

fn concat_values(rt: &mut Runtime, values: &[Value], m: MethodId) -> NResult {
	let params = rt.param_types(m);
	let mut out = Vec::new();
	for (i, &v) in values.iter().enumerate() {
		out.extend(rt.to_str(v, params.get(i).copied())?);
	}
	ret_str(rt, out)
}

fn join_values(rt: &mut Runtime, sep: Value, values: &[Value]) -> NResult {
	let sep = opt_str(rt, sep).unwrap_or_default();
	let mut out = Vec::new();
	for (i, &v) in values.iter().enumerate() {
		if i > 0 {
			out.extend_from_slice(&sep);
		}
		out.extend(rt.to_str(v, None)?);
	}
	ret_str(rt, out)
}

fn join_strs(rt: &mut Runtime, sep: Value, values: &[Value]) -> NResult {
	let sep = opt_str(rt, sep).unwrap_or_default();
	let mut out = Vec::new();
	for (i, &v) in values.iter().enumerate() {
		if i > 0 {
			out.extend_from_slice(&sep);
		}
		if let Some(s) = rt.str_of(v) {
			out.extend_from_slice(s);
		} else if !v.is_null() {
			out.extend(rt.js_string(v));
		}
	}
	ret_str(rt, out)
}

// items of an enumerable: arrays, strings, list-backed collections, else GetEnumerator
pub fn enumerate(rt: &mut Runtime, e: Value) -> Result<Vec<Value>, Throw> {
	if e.is_null() {
		return Err(rt.exception("System.ArgumentNullException", Some("Value cannot be null.\r\nParameter name: source")));
	}
	if rt.is_array(e) {
		return Ok(rt.array_items(e));
	}
	if let Some(s) = rt.str_of(e) {
		// [...s] iterates code points; charCodeAt(0) keeps the high surrogate of a pair
		let mut out = Vec::new();
		let mut i = 0;
		while i < s.len() {
			out.push(Value::I4(s[i] as i32));
			if (0xd800..0xdc00).contains(&s[i]) && i + 1 < s.len() && (0xdc00..0xe000).contains(&s[i + 1]) {
				i += 2;
			} else {
				i += 1;
			}
		}
		return Ok(out);
	}
	match rt.host(e) {
		Some(Host::List(l)) if rt.is_object(e) => return Ok(l.items.clone()),
		Some(Host::KeyColl(d, keys)) => {
			let (d, keys) = (*d, *keys);
			return Ok(super::collections::dict_items(rt, Value::Obj(d), keys));
		}
		_ => {}
	}
	let en = rt.call_virtual(e, "GetEnumerator", &[])?;
	let en = if rt.is_struct(en) {
		let t = rt.type_of(en).unwrap();
		rt.box_(en, t)
	} else {
		en
	};
	rt.temp_roots.push(en);
	let mut out = Vec::new();
	loop {
		let more = match rt.call_virtual(en, "MoveNext", &[]) {
			Ok(v) => v,
			Err(t) => {
				rt.temp_roots.pop();
				return Err(t);
			}
		};
		if !more.truthy() {
			break;
		}
		match rt.call_virtual(en, "get_Current", &[]) {
			Ok(v) => out.push(v),
			Err(t) => {
				rt.temp_roots.pop();
				return Err(t);
			}
		}
	}
	rt.temp_roots.pop();
	Ok(out)
}

fn ai(v: Value) -> i64 {
	v.i4() as i64
}

pub(super) fn string_methods(d: NativeTypeDef) -> NativeTypeDef {
	d.m(".ctor(char[])", |rt, a, _| {
		let s: Vec<u16> = rt.array_items(a[1]).iter().map(|c| c.i4() as u16).collect();
		ret_str(rt, s)
	})
	.m(".ctor(char[],int,int)", |rt, a, _| {
		let s: Vec<u16> = rt.array_items(a[1]).iter().map(|c| c.i4() as u16).collect();
		let st = ai(a[2]);
		ret_str(rt, js_slice(&s, st, Some(st + ai(a[3]))))
	})
	.m(".ctor(char,int)", |rt, a, _| ret_str(rt, vec![a[1].i4() as u16; a[2].i4().max(0) as usize]))
	.m(".ctor(char*)", |rt, a, _| {
		let s = rt.host.read_wstring(a[1].i4() as u32).unwrap_or_default();
		ret_str(rt, s)
	})
	.m(".ctor(sbyte*)", |rt, a, _| {
		let s = rt.host.read_cstring(a[1].i4() as u32).unwrap_or_default();
		ret_str(rt, s)
	})
	.m("get_Length()", |rt, a, _| {
		let v = rt.deref(a[0]);
		match rt.str_of(v) {
			Some(s) => ok_i(s.len() as i32),
			None => Err(rt.nre()),
		}
	})
	.m("get_Chars(int)", |rt, a, _| {
		let v = rt.deref(a[0]);
		let i = a[1].i4();
		match rt.str_of(v) {
			Some(s) if i >= 0 && (i as usize) < s.len() => ok_i(s[i as usize] as i32),
			Some(_) => Err(rt.exception("System.IndexOutOfRangeException", Some("Index was outside the bounds of the array."))),
			None => Err(rt.nre()),
		}
	})
	.m("virtual ToString()", |rt, a, _| {
		this_str(rt, a[0])?;
		Ok(rt.deref(a[0]))
	})
	.m("ToString(System.IFormatProvider)", |rt, a, _| {
		this_str(rt, a[0])?;
		Ok(rt.deref(a[0]))
	})
	.m("virtual GetHashCode()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_i(string_hash(&s))
	})
	.m("virtual Equals(object)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_b(rt.str_of(a[1]) == Some(&s[..]))
	})
	.m("Equals(string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_b(rt.str_of(a[1]) == Some(&s[..]))
	})
	.m("Equals(string,System.StringComparison)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let Some(o) = opt_str(rt, a[1]) else { return ok_b(false) };
		ok_b(if ignores_case(a[2].i4()) { js_case(&s, false) == js_case(&o, false) } else { s == o })
	})
	.m("static Equals(string,string)", |rt, a, _| ok_b(js_identical(rt, a[0], a[1])))
	.m("static Equals(string,string,System.StringComparison)", |rt, a, _| {
		if js_identical(rt, a[0], a[1]) {
			return ok_b(true);
		}
		match (opt_str(rt, a[0]), opt_str(rt, a[1])) {
			(Some(x), Some(y)) if ignores_case(a[2].i4()) => ok_b(js_case(&x, false) == js_case(&y, false)),
			_ => ok_b(false),
		}
	})
	.m("static op_Equality(string,string)", |rt, a, _| ok_b(js_identical(rt, a[0], a[1])))
	.m("static op_Inequality(string,string)", |rt, a, _| ok_b(!js_identical(rt, a[0], a[1])))
	.m("static IsNullOrEmpty(string)", |rt, a, _| ok_b(rt.str_of(a[0]).map(|s| s.is_empty()).unwrap_or(true)))
	.m("static IsNullOrWhiteSpace(string)", |rt, a, _| ok_b(rt.str_of(a[0]).map(|s| s.iter().all(|&c| is_js_space(c as u32))).unwrap_or(true)))
	.m("static Concat(object)", |rt, a, m| concat_values(rt, a, m))
	.m("static Concat(object,object)", |rt, a, m| concat_values(rt, a, m))
	.m("static Concat(object,object,object)", |rt, a, m| concat_values(rt, a, m))
	.m("static Concat(object,object,object,object)", |rt, a, m| concat_values(rt, a, m))
	.m("static Concat(string,string)", |rt, a, _| join_strs(rt, Value::Null, a))
	.m("static Concat(string,string,string)", |rt, a, _| join_strs(rt, Value::Null, a))
	.m("static Concat(string,string,string,string)", |rt, a, _| join_strs(rt, Value::Null, a))
	.m("static Concat(string[])", |rt, a, _| {
		not_null(rt, a[0], "values")?;
		let items = rt.array_items(a[0]);
		join_strs(rt, Value::Null, &items)
	})
	.m("static Concat(object[])", |rt, a, _| {
		not_null(rt, a[0], "args")?;
		let items = rt.array_items(a[0]);
		join_values(rt, Value::Null, &items)
	})
	.m("static Concat(System.Collections.Generic.IEnumerable`1<string>)", |rt, a, _| {
		let items = enumerate(rt, a[0])?;
		join_strs(rt, Value::Null, &items)
	})
	.m("static Concat<1>(System.Collections.Generic.IEnumerable`1<!!0>)", |rt, a, _| {
		let items = enumerate(rt, a[0])?;
		join_values(rt, Value::Null, &items)
	})
	.m("static Format(string,object)", |rt, a, m| {
		let p = rt.param_types(m);
		let args = format_args_from(rt, a, 1, &p);
		let s = composite_format(rt, a[0], &args, Some(&p[1.min(p.len())..]))?;
		ret_str(rt, s)
	})
	.m("static Format(string,object,object)", |rt, a, m| {
		let p = rt.param_types(m);
		let s = composite_format(rt, a[0], &a[1..], Some(&p[1.min(p.len())..]))?;
		ret_str(rt, s)
	})
	.m("static Format(string,object,object,object)", |rt, a, m| {
		let p = rt.param_types(m);
		let s = composite_format(rt, a[0], &a[1..], Some(&p[1.min(p.len())..]))?;
		ret_str(rt, s)
	})
	.m("static Format(string,object[])", |rt, a, _| {
		let items = rt.array_items(a[1]);
		let s = composite_format(rt, a[0], &items, None)?;
		ret_str(rt, s)
	})
	.m("static Format(System.IFormatProvider,string,object[])", |rt, a, _| {
		let items = rt.array_items(a[2]);
		let s = composite_format(rt, a[1], &items, None)?;
		ret_str(rt, s)
	})
	.m("static Format(System.IFormatProvider,string,object)", |rt, a, _| {
		let s = composite_format(rt, a[1], &[a[2]], None)?;
		ret_str(rt, s)
	})
	.m("static Join(string,string[])", |rt, a, _| {
		not_null(rt, a[1], "value")?;
		let items = rt.array_items(a[1]);
		join_strs(rt, a[0], &items)
	})
	.m("static Join(string,string[],int,int)", |rt, a, _| {
		not_null(rt, a[1], "value")?;
		let items = rt.array_items(a[1]);
		let (s, n) = (a[2].i4().max(0) as usize, a[3].i4().max(0) as usize);
		let part: Vec<Value> = items.into_iter().skip(s).take(n).collect();
		join_strs(rt, a[0], &part)
	})
	.m("static Join(string,object[])", |rt, a, _| {
		not_null(rt, a[1], "values")?;
		let items = rt.array_items(a[1]);
		join_values(rt, a[0], &items)
	})
	.m("static Join(string,System.Collections.Generic.IEnumerable`1<string>)", |rt, a, _| {
		let items = enumerate(rt, a[1])?;
		join_strs(rt, a[0], &items)
	})
	.m("static Join<1>(string,System.Collections.Generic.IEnumerable`1<!!0>)", |rt, a, _| {
		let items = enumerate(rt, a[1])?;
		join_values(rt, a[0], &items)
	})
	.m("static Copy(string)", |_, a, _| Ok(a[0]))
	.m("static Compare(string,string)", |rt, a, _| ok_i(culture_cmp(rt.str_of(a[0]), rt.str_of(a[1]), false)))
	.m("static Compare(string,string,bool)", |rt, a, _| ok_i(culture_cmp(rt.str_of(a[0]), rt.str_of(a[1]), a[2].truthy())))
	.m("static Compare(string,string,System.StringComparison)", |rt, a, _| {
		let c = a[2].i4();
		let x = opt_str(rt, a[0]);
		let y = opt_str(rt, a[1]);
		if c == 4 {
			return ok_i(cmp_ord(&x.unwrap_or_default(), &y.unwrap_or_default()));
		}
		if c == 5 {
			return ok_i(cmp_ord(&js_case(&x.unwrap_or_default(), true), &js_case(&y.unwrap_or_default(), true)));
		}
		ok_i(culture_cmp(x.as_deref(), y.as_deref(), ignores_case(c)))
	})
	.m("static CompareOrdinal(string,string)", |rt, a, _| {
		let x = opt_str(rt, a[0]).unwrap_or_default();
		let y = opt_str(rt, a[1]).unwrap_or_default();
		ok_i(cmp_ord(&x, &y))
	})
	.m("CompareTo(string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_i(culture_cmp(Some(&s), rt.str_of(a[1]), false))
	})
	.m("CompareTo(object)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_i(culture_cmp(Some(&s), rt.str_of(a[1]), false))
	})
	.m("Substring(int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let i = a[1].i4();
		if i < 0 || i as usize > s.len() {
			return Err(arg_out_of_range(rt, "startIndex", Some("startIndex cannot be larger than length of string.")));
		}
		ret_str(rt, s[i as usize..].to_vec())
	})
	.m("Substring(int,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let (i, n) = (a[1].i4(), a[2].i4());
		if i < 0 || n < 0 || i as i64 + n as i64 > s.len() as i64 {
			return Err(arg_out_of_range(rt, "length", Some("Index and length must refer to a location within the string.")));
		}
		ret_str(rt, s[i as usize..(i + n) as usize].to_vec())
	})
	.m("IndexOf(char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_i(index_of(&s, &[a[1].i4() as u16], 0))
	})
	.m("IndexOf(char,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_i(index_of(&s, &[a[1].i4() as u16], ai(a[2])))
	})
	.m("IndexOf(char,int,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let part = js_slice(&s, 0, Some(ai(a[2]) + ai(a[3])));
		ok_i(index_of(&part, &[a[1].i4() as u16], ai(a[2])))
	})
	.m("IndexOf(string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = str_arg_or_null_nre(rt, a[1])?;
		ok_i(index_of(&s, &p, 0))
	})
	.m("IndexOf(string,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = str_arg_or_null_nre(rt, a[1])?;
		ok_i(index_of(&s, &p, ai(a[2])))
	})
	.m("IndexOf(string,System.StringComparison)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = rt.js_string(a[1]);
		if ignores_case(a[2].i4()) {
			return ok_i(index_of(&js_case(&s, false), &js_case(&p, false), 0));
		}
		ok_i(index_of(&s, &p, 0))
	})
	.m("IndexOf(string,int,System.StringComparison)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = rt.js_string(a[1]);
		if ignores_case(a[3].i4()) {
			return ok_i(index_of(&js_case(&s, false), &js_case(&p, false), ai(a[2])));
		}
		ok_i(index_of(&s, &p, ai(a[2])))
	})
	.m("IndexOfAny(char[])", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let cs: Vec<u16> = rt.array_items(a[1]).iter().map(|c| c.i4() as u16).collect();
		ok_i(s.iter().position(|c| cs.contains(c)).map(|i| i as i32).unwrap_or(-1))
	})
	.m("LastIndexOf(char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_i(last_index_of(&s, &[a[1].i4() as u16], i64::MAX))
	})
	.m("LastIndexOf(string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = str_arg_or_null_nre(rt, a[1])?;
		ok_i(last_index_of(&s, &p, i64::MAX))
	})
	.m("LastIndexOf(char,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_i(last_index_of(&s, &[a[1].i4() as u16], ai(a[2])))
	})
	.m("LastIndexOfAny(char[])", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let cs: Vec<u16> = rt.array_items(a[1]).iter().map(|c| c.i4() as u16).collect();
		ok_i(s.iter().rposition(|c| cs.contains(c)).map(|i| i as i32).unwrap_or(-1))
	})
	.m("Contains(string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = str_arg_or_null_nre(rt, a[1])?;
		ok_b(index_of(&s, &p, 0) >= 0)
	})
	.m("StartsWith(string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = str_arg_or_null_nre(rt, a[1])?;
		ok_b(s.starts_with(&p))
	})
	.m("StartsWith(string,System.StringComparison)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = rt.js_string(a[1]);
		ok_b(if ignores_case(a[2].i4()) { js_case(&s, false).starts_with(&js_case(&p, false)) } else { s.starts_with(&p) })
	})
	.m("EndsWith(string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = str_arg_or_null_nre(rt, a[1])?;
		ok_b(s.ends_with(&p))
	})
	.m("EndsWith(string,System.StringComparison)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = rt.js_string(a[1]);
		ok_b(if ignores_case(a[2].i4()) { js_case(&s, false).ends_with(&js_case(&p, false)) } else { s.ends_with(&p) })
	})
	.m("EndsWith(char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_b(s.last() == Some(&(a[1].i4() as u16)))
	})
	.m("StartsWith(char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ok_b(s.first() == Some(&(a[1].i4() as u16)))
	})
	.m("Replace(string,string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let p = opt_str(rt, a[1]).unwrap_or_default();
		if p.is_empty() {
			return Err(rt.exception("System.ArgumentException", Some("String cannot be of zero length.\r\nParameter name: oldValue")));
		}
		let r = opt_str(rt, a[2]).unwrap_or_default();
		ret_str(rt, split_join(&s, &p, &r))
	})
	.m("Replace(char,char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let (f, t) = (a[1].i4() as u16, a[2].i4() as u16);
		ret_str(rt, s.iter().map(|&c| if c == f { t } else { c }).collect())
	})
	.m("ToUpper()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, js_case(&s, true))
	})
	.m("ToLower()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, js_case(&s, false))
	})
	.m("ToUpperInvariant()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, js_case(&s, true))
	})
	.m("ToLowerInvariant()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, js_case(&s, false))
	})
	.m("ToUpper(System.Globalization.CultureInfo)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, js_case(&s, true))
	})
	.m("ToLower(System.Globalization.CultureInfo)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, js_case(&s, false))
	})
	.m("Trim()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, trim_chars(&s, None, true, true))
	})
	.m("Trim(char[])", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		ret_str(rt, trim_chars(&s, c, true, true))
	})
	.m("Trim(char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		ret_str(rt, trim_chars(&s, c, true, true))
	})
	.m("TrimStart(char[])", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		ret_str(rt, trim_chars(&s, c, true, false))
	})
	.m("TrimEnd(char[])", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		ret_str(rt, trim_chars(&s, c, false, true))
	})
	.m("TrimStart()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, trim_chars(&s, None, true, false))
	})
	.m("TrimEnd()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, trim_chars(&s, None, false, true))
	})
	.m("Split(char[])", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		split(rt, &s, c, i64::MAX, false)
	})
	.m("Split(char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		split(rt, &s, c, i64::MAX, false)
	})
	.m("Split(char[],int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		split(rt, &s, c, ai(a[2]), false)
	})
	.m("Split(char[],System.StringSplitOptions)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		split(rt, &s, c, i64::MAX, a[2].i4() == 1)
	})
	.m("Split(char[],int,System.StringSplitOptions)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let c = chars_of(rt, a[1]);
		split(rt, &s, c, ai(a[2]), a[3].i4() == 1)
	})
	.m("Split(string[],System.StringSplitOptions)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let seps = if a[1].is_null() { None } else { Some(rt.array_items(a[1]).iter().filter_map(|&x| opt_str(rt, x)).collect()) };
		split(rt, &s, seps, i64::MAX, a[2].i4() == 1)
	})
	.m("Split(string[],int,System.StringSplitOptions)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let seps = if a[1].is_null() { None } else { Some(rt.array_items(a[1]).iter().filter_map(|&x| opt_str(rt, x)).collect()) };
		split(rt, &s, seps, ai(a[2]), a[3].i4() == 1)
	})
	.m("Split(string,System.StringSplitOptions)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let seps = opt_str(rt, a[1]).map(|x| vec![x]);
		split(rt, &s, seps, i64::MAX, a[2].i4() == 1)
	})
	.m("PadLeft(int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, pad(&s, a[1].i4(), 32, true))
	})
	.m("PadLeft(int,char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, pad(&s, a[1].i4(), a[2].i4() as u16, true))
	})
	.m("PadRight(int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, pad(&s, a[1].i4(), 32, false))
	})
	.m("PadRight(int,char)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, pad(&s, a[1].i4(), a[2].i4() as u16, false))
	})
	.m("Insert(int,string)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let ins = opt_str(rt, a[2]).unwrap_or_default();
		let mut out = js_slice(&s, 0, Some(ai(a[1])));
		out.extend(ins);
		out.extend(js_slice(&s, ai(a[1]), None));
		ret_str(rt, out)
	})
	.m("Remove(int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		ret_str(rt, js_slice(&s, 0, Some(ai(a[1]))))
	})
	.m("Remove(int,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let mut out = js_slice(&s, 0, Some(ai(a[1])));
		out.extend(js_slice(&s, ai(a[1]) + ai(a[2]), None));
		ret_str(rt, out)
	})
	.m("ToCharArray()", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let vals: Vec<Value> = s.iter().map(|&c| Value::I4(c as i32)).collect();
		let t = rt.wk.char_;
		Ok(rt.array_from(t, &vals))
	})
	.m("ToCharArray(int,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let part = js_substr(&s, ai(a[1]), Some(ai(a[2])));
		let vals: Vec<Value> = part.iter().map(|&c| Value::I4(c as i32)).collect();
		let t = rt.wk.char_;
		Ok(rt.array_from(t, &vals))
	})
	.m("CopyTo(int,char[],int,int)", |rt, a, _| {
		let s = this_str(rt, a[0])?;
		let (si, di, n) = (a[1].i4(), a[3].i4(), a[4].i4());
		if let Some(arr) = rt.arr_mut(a[2]) {
			for i in 0..n.max(0) {
				let (from, to) = ((si + i) as usize, (di + i) as usize);
				if to < arr.data.len() {
					arr.data.set(to, Value::I4(*s.get(from).unwrap_or(&0) as i32));
				}
			}
		}
		ok_null()
	})
	.m("GetEnumerator()", |rt, a, _| {
		let v = rt.deref(a[0]);
		this_str(rt, v)?;
		let t = rt.ty("System.CharEnumerator")?;
		Ok(rt.new_object_with(t, Host::CharEnum(v.obj().unwrap(), -1)))
	})
	.m("Clone()", |rt, a, _| {
		this_str(rt, a[0])?;
		Ok(rt.deref(a[0]))
	})
	.m("Normalize()", |rt, a, _| {
		this_str(rt, a[0])?;
		Ok(rt.deref(a[0]))
	})
	.m("static Intern(string)", |_, a, _| Ok(a[0]))
	.m("static IsInterned(string)", |_, a, _| Ok(a[0]))
}

pub use super::text2::text_types;
