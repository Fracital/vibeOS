// System.Array, List<T> / ArrayList, comparing, enumerators and the shared collection
// storage of src/nt/clr/bcl/collections.ts. Dictionaries, sets, queues, comparers and LINQ
// are in collections2.rs.

use std::rc::Rc;

use super::collate::culture_compare;
use super::text::enumerate;
use super::*;
use crate::types::*;
use crate::value::*;

// --------------------------------------------------------------- comparing

pub fn string_compare(a: Option<&[u16]>, b: Option<&[u16]>, mode: i32) -> i32 {
	match (a, b) {
		(Some(x), Some(y)) if x == y => 0,
		(None, None) => 0,
		(None, _) => -1,
		(_, None) => 1,
		(Some(x), Some(y)) => {
			let ord = |x: &[u16], y: &[u16]| match x.cmp(y) {
				std::cmp::Ordering::Less => -1,
				std::cmp::Ordering::Greater => 1,
				_ => 0,
			};
			match mode {
				4 => ord(x, y),
				5 => ord(&super::text::js_case(x, true), &super::text::js_case(y, true)),
				_ => culture_compare(x, y, mode == 1 || mode == 3),
			}
		}
	}
}

pub fn string_mode(rt: &Runtime, comparer: Value) -> Option<i32> {
	match rt.host(comparer) {
		Some(Host::Comparer(m)) => *m,
		_ => None,
	}
}

fn num_cmp(x: Value, y: Value) -> i32 {
	if let (Value::I8(a), Value::I8(b)) = (x, y) {
		return a.cmp(&b) as i32;
	}
	let f = |v: Value| match v {
		Value::I8(i) => i as f64,
		o => o.f(),
	};
	let (a, b) = (f(x), f(y));
	if a < b {
		-1
	} else if a > b {
		1
	} else {
		0
	}
}

pub fn compare_values(rt: &mut Runtime, a: Value, b: Value, comparer: Value) -> Result<i32, Throw> {
	if !comparer.is_null() {
		if matches!(rt.host(comparer), Some(Host::Delegate(_))) {
			return Ok(rt.invoke_delegate(comparer, &[a, b])?.i4());
		}
		if let Some(m) = string_mode(rt, comparer) {
			return Ok(string_compare(rt.str_of(a), rt.str_of(b), m));
		}
		return Ok(rt.call_virtual(comparer, "Compare", &[a, b])?.i4());
	}
	if js_identical(rt, a, b) {
		return Ok(0);
	}
	if a.is_null() {
		return Ok(-1);
	}
	if b.is_null() {
		return Ok(1);
	}
	let (ta, x) = match rt.boxed_parts(a) {
		Some((t, v)) => (Some(t), v),
		None => (None, a),
	};
	let y = rt.boxed_parts(b).map(|p| p.1).unwrap_or(b);
	if rt.is_string(x) && rt.is_string(y) {
		return Ok(string_compare(rt.str_of(x), rt.str_of(y), 0));
	}
	let isnum = |v: Value| matches!(v, Value::I4(_) | Value::I8(_) | Value::F(_));
	if isnum(x) && isnum(y) {
		if ta.and_then(|t| rt.t(t).prim) == Some(Prim::U4) {
			return Ok((x.i4() as u32).cmp(&(y.i4() as u32)) as i32);
		}
		return Ok(num_cmp(x, y));
	}
	let target = if rt.is_struct(a) {
		let t = rt.type_of(a).unwrap();
		rt.box_(a, t)
	} else {
		a
	};
	let arg = if rt.is_struct(b) {
		let t = rt.type_of(b).unwrap();
		rt.box_(b, t)
	} else {
		b
	};
	Ok(rt.call_virtual(target, "CompareTo", &[arg])?.i4())
}

// stable bottom-up merge sort (comparisons may call managed code)
pub fn merge_sort(rt: &mut Runtime, list: Vec<Value>, cmp: &mut dyn FnMut(&mut Runtime, Value, Value) -> Result<i32, Throw>) -> Result<Vec<Value>, Throw> {
	if list.len() < 2 {
		return Ok(list);
	}
	let n = list.len();
	rt.temp_roots.extend_from_slice(&list);
	let mut src = list;
	let mut dst = vec![Value::Null; n];
	let mut width = 1;
	let res = (|| {
		while width < n {
			let mut lo = 0;
			while lo < n {
				let mid = (lo + width).min(n);
				let hi = (lo + 2 * width).min(n);
				let (mut i, mut j, mut k) = (lo, mid, lo);
				while i < mid && j < hi {
					let c = cmp(rt, src[j], src[i])?;
					if c < 0 {
						dst[k] = src[j];
						j += 1;
					} else {
						dst[k] = src[i];
						i += 1;
					}
					k += 1;
				}
				while i < mid {
					dst[k] = src[i];
					i += 1;
					k += 1;
				}
				while j < hi {
					dst[k] = src[j];
					j += 1;
					k += 1;
				}
				lo += 2 * width;
			}
			std::mem::swap(&mut src, &mut dst);
			width *= 2;
		}
		Ok(())
	})();
	let keep = rt.temp_roots.len() - n;
	rt.temp_roots.truncate(keep);
	res.map(|_| src)
}

// ----------------------------------------------------------------- storage

pub fn list_mut(rt: &mut Runtime, v: Value) -> &mut ListState {
	if !matches!(rt.host(v), Some(Host::List(_))) {
		rt.set_host(v, Host::List(Box::default()));
	}
	match rt.host_mut(v) {
		Some(Host::List(l)) => l,
		_ => panic!("list host on a non-object"),
	}
}

pub fn list_items(rt: &mut Runtime, v: Value) -> Vec<Value> {
	list_mut(rt, v).items.clone()
}

pub fn set_items(rt: &mut Runtime, v: Value, items: Vec<Value>) {
	list_mut(rt, v).items = items;
}

pub fn store_item(rt: &mut Runtime, v: Value) -> Value {
	rt.copy_val(v)
}

pub fn index_of_item(rt: &mut Runtime, xs: &[Value], v: Value, start: usize, count: usize) -> Result<i32, Throw> {
	let end = (start + count).min(xs.len());
	for (i, &x) in xs.iter().enumerate().take(end).skip(start) {
		if managed_equals(rt, x, v)? {
			return Ok(i as i32);
		}
	}
	Ok(-1)
}

pub fn dict_mut(rt: &mut Runtime, v: Value) -> &mut MapState {
	if !matches!(rt.host(v), Some(Host::Dict(_))) {
		rt.set_host(v, Host::Dict(Box::default()));
	}
	match rt.host_mut(v) {
		Some(Host::Dict(d)) => d,
		_ => panic!("dictionary host on a non-object"),
	}
}

pub fn dict_entries(rt: &mut Runtime, v: Value) -> Vec<(Value, Value)> {
	let d = dict_mut(rt, v);
	d.order.iter().map(|&e| d.slab[e as usize]).collect()
}

pub fn dict_items(rt: &mut Runtime, d: Value, keys: bool) -> Vec<Value> {
	dict_entries(rt, d).into_iter().map(|(k, v)| if keys { k } else { v }).collect()
}

fn key_of(rt: &mut Runtime, k: Value, comparer: Value) -> Result<Key, Throw> {
	if let Some(m) = string_mode(rt, comparer) {
		if let (Some(s), true) = (rt.str_of(k), m == 1 || m == 3 || m == 5) {
			return Ok(Key::Str(super::text::js_case(s, true)));
		}
		return Ok(hash_key(rt, k));
	}
	if !comparer.is_null() {
		return Ok(Key::CHash(rt.call_virtual(comparer, "GetHashCode", &[k])?.i4()));
	}
	if rt.is_object(k) {
		let t = rt.type_of(k).unwrap();
		if let Some(gh) = rt.find_virtual_by_name(t, "GetHashCode", 0) {
			if rt.m(gh).native.is_none() {
				return Ok(Key::Hash(rt.invoke(gh, &[k])?.i4()));
			}
		}
	}
	Ok(hash_key(rt, k))
}

fn keys_equal(rt: &mut Runtime, a: Value, b: Value, comparer: Value) -> Result<bool, Throw> {
	if string_mode(rt, comparer).is_some() {
		return Ok(true);
	}
	if !comparer.is_null() {
		return Ok(rt.call_virtual(comparer, "Equals", &[a, b])?.truthy());
	}
	if rt.is_object(a) {
		return managed_equals(rt, a, b);
	}
	Ok(true)
}

fn bucket(rt: &mut Runtime, d: Value, key: &Key) -> Vec<u32> {
	dict_mut(rt, d).map.get(key).cloned().unwrap_or_default()
}

// entry id of key k
pub fn map_find(rt: &mut Runtime, d: Value, k: Value) -> Result<Option<u32>, Throw> {
	let cmp = dict_mut(rt, d).comparer;
	let key = key_of(rt, k, cmp)?;
	for e in bucket(rt, d, &key) {
		let ek = dict_mut(rt, d).slab[e as usize].0;
		if keys_equal(rt, ek, k, cmp)? {
			return Ok(Some(e));
		}
	}
	Ok(None)
}

pub fn map_get(rt: &mut Runtime, d: Value, e: u32) -> (Value, Value) {
	dict_mut(rt, d).slab[e as usize]
}

pub fn map_set(rt: &mut Runtime, d: Value, k: Value, v: Value, throw_dup: bool) -> Result<(), Throw> {
	if k.is_null() {
		return Err(arg_null(rt, "key"));
	}
	let cmp = dict_mut(rt, d).comparer;
	let key = key_of(rt, k, cmp)?;
	for e in bucket(rt, d, &key) {
		let ek = dict_mut(rt, d).slab[e as usize].0;
		if keys_equal(rt, ek, k, cmp)? {
			if throw_dup {
				return Err(rt.exception("System.ArgumentException", Some("An item with the same key has already been added.")));
			}
			let st = dict_mut(rt, d);
			st.slab[e as usize].1 = v;
			st.version += 1;
			return Ok(());
		}
	}
	let st = dict_mut(rt, d);
	let id = match st.free.pop() {
		Some(i) => {
			st.slab[i as usize] = (k, v);
			i
		}
		None => {
			st.slab.push((k, v));
			(st.slab.len() - 1) as u32
		}
	};
	st.map.entry(key).or_default().push(id);
	st.order.push(id);
	st.count += 1;
	st.version += 1;
	Ok(())
}

pub fn map_remove(rt: &mut Runtime, d: Value, k: Value) -> Result<bool, Throw> {
	let cmp = dict_mut(rt, d).comparer;
	let key = key_of(rt, k, cmp)?;
	for e in bucket(rt, d, &key) {
		let ek = dict_mut(rt, d).slab[e as usize].0;
		if keys_equal(rt, ek, k, cmp)? {
			let st = dict_mut(rt, d);
			if let Some(b) = st.map.get_mut(&key) {
				b.retain(|&x| x != e);
				if b.is_empty() {
					st.map.remove(&key);
				}
			}
			st.order.retain(|&x| x != e);
			st.slab[e as usize] = (Value::Null, Value::Null);
			st.free.push(e);
			st.count -= 1;
			st.version += 1;
			return Ok(true);
		}
	}
	Ok(false)
}

pub fn map_clear(rt: &mut Runtime, d: Value, bump: bool) {
	let st = dict_mut(rt, d);
	st.map.clear();
	st.order.clear();
	st.slab.clear();
	st.free.clear();
	st.count = 0;
	if bump {
		st.version += 1;
	}
}

pub fn kvp(rt: &mut Runtime, owner: TypeId, k: Value, v: Value) -> Result<Value, Throw> {
	let args = rt.t(owner).type_args.clone();
	let o = rt.wk.object;
	let def = rt.ty("System.Collections.Generic.KeyValuePair`2")?;
	let t = rt.instantiate(def, &[args.first().copied().unwrap_or(o), args.get(1).copied().unwrap_or(o)]);
	let s = Value::Obj(rt.new_struct(t));
	rt.field_set(s, 0, k);
	rt.field_set(s, 1, v);
	Ok(s)
}

// ------------------------------------------------------------- enumerators

pub fn make_enumerator(rt: &mut Runtime, type_name: &str, type_args: &[TypeId], src: EnumSrc, check: bool, value_type: bool) -> NResult {
	let def = rt.ty(type_name)?;
	let t = if !type_args.is_empty() && rt.t(def).generic_param_count > 0 { rt.instantiate(def, type_args) } else { def };
	let ver = if check { src_version(rt, src) } else { 0 };
	let h = Host::Enumerator(EnumState { src, i: -1, ver, check });
	Ok(if value_type { rt.new_struct_with(t, h) } else { rt.new_object_with(t, h) })
}

fn src_version(rt: &mut Runtime, src: EnumSrc) -> u32 {
	match src {
		EnumSrc::List(o) | EnumSrc::StackRev(o) => list_mut(rt, Value::Obj(o)).version,
		EnumSrc::DictKvp(o, _) | EnumSrc::DictEntry(o) | EnumSrc::DictKeys(o) | EnumSrc::DictValues(o) | EnumSrc::SetItems(o) => dict_mut(rt, Value::Obj(o)).version,
		EnumSrc::Array(_) => 0,
	}
}

fn src_len(rt: &mut Runtime, src: EnumSrc) -> usize {
	match src {
		EnumSrc::List(o) | EnumSrc::StackRev(o) => list_mut(rt, Value::Obj(o)).items.len(),
		EnumSrc::DictKvp(o, _) | EnumSrc::DictEntry(o) | EnumSrc::DictKeys(o) | EnumSrc::DictValues(o) | EnumSrc::SetItems(o) => dict_mut(rt, Value::Obj(o)).order.len(),
		EnumSrc::Array(a) => rt.arr(Value::Obj(a)).map(|x| x.data.len()).unwrap_or(0),
	}
}

fn src_get(rt: &mut Runtime, src: EnumSrc, i: usize) -> NResult {
	let n = src_len(rt, src);
	if i >= n {
		return Ok(Value::Null);
	}
	Ok(match src {
		EnumSrc::List(o) => list_mut(rt, Value::Obj(o)).items[i],
		EnumSrc::StackRev(o) => {
			let l = list_mut(rt, Value::Obj(o));
			l.items[l.items.len() - 1 - i]
		}
		EnumSrc::DictKvp(o, owner) => {
			let d = dict_mut(rt, Value::Obj(o));
			let (k, v) = d.slab[d.order[i] as usize];
			kvp(rt, owner, k, v)?
		}
		EnumSrc::DictEntry(o) => {
			let d = dict_mut(rt, Value::Obj(o));
			let (k, v) = d.slab[d.order[i] as usize];
			let t = rt.ty("System.Collections.DictionaryEntry")?;
			let s = Value::Obj(rt.new_struct(t));
			rt.field_set(s, 0, k);
			rt.field_set(s, 1, v);
			s
		}
		EnumSrc::DictKeys(o) => {
			let d = dict_mut(rt, Value::Obj(o));
			d.slab[d.order[i] as usize].0
		}
		EnumSrc::DictValues(o) | EnumSrc::SetItems(o) => {
			let d = dict_mut(rt, Value::Obj(o));
			d.slab[d.order[i] as usize].1
		}
		EnumSrc::Array(a) => rt.arr(Value::Obj(a)).unwrap().data.get(i),
	})
}

// the object or struct cell holding an enumerator's state
fn enum_cell(rt: &Runtime, slf: Value) -> Value {
	let v = rt.deref(slf);
	match rt.boxed_parts(v) {
		Some((_, inner)) => inner,
		None => v,
	}
}

fn enum_state(rt: &Runtime, cell: Value) -> Option<EnumState> {
	match rt.host(cell) {
		Some(Host::Enumerator(e)) => Some(*e),
		_ => None,
	}
}

fn enumerator_methods(d: NativeTypeDef) -> NativeTypeDef {
	d.m("MoveNext()", |rt, a, _| {
		let cell = enum_cell(rt, a[0]);
		let Some(mut st) = enum_state(rt, cell) else { return ok_b(false) };
		if st.check && src_version(rt, st.src) != st.ver {
			return Err(rt.exception("System.InvalidOperationException", Some("Collection was modified; enumeration operation may not execute.")));
		}
		st.i += 1;
		rt.set_host(cell, Host::Enumerator(st));
		let n = src_len(rt, st.src);
		ok_b((st.i as usize) < n && st.i >= 0)
	})
	.m("get_Current()", |rt, a, _| {
		let cell = enum_cell(rt, a[0]);
		let Some(st) = enum_state(rt, cell) else { return ok_null() };
		if st.i < 0 {
			return ok_null();
		}
		src_get(rt, st.src, st.i as usize)
	})
	.m("System.Collections.IEnumerator.get_Current()", |rt, a, _| {
		let cell = enum_cell(rt, a[0]);
		let Some(st) = enum_state(rt, cell) else { return ok_null() };
		let v = if st.i < 0 { Value::Null } else { src_get(rt, st.src, st.i as usize)? };
		let t = rt.type_of(cell).unwrap();
		match rt.t(t).type_args.first().copied() {
			Some(ta) => Ok(rt.box_(v, ta)),
			None => Ok(v),
		}
	})
	.m("Reset()", |rt, a, _| {
		let cell = enum_cell(rt, a[0]);
		if let Some(mut st) = enum_state(rt, cell) {
			st.i = -1;
			rt.set_host(cell, Host::Enumerator(st));
		}
		ok_null()
	})
	.m("Dispose()", |_, _, _| ok_null())
}

pub fn enumerator_type(ns: &str, name: &str, generic: u32, value_type: bool, itf: &str) -> NativeTypeDef {
	enumerator_methods(nt(ns, name).kind(if value_type { TypeKind::ValueType } else { TypeKind::Class }).generic(generic).ifaces(&[itf, "System.Collections.IEnumerator", "System.IDisposable"]))
}

// ------------------------------------------------------------------- Array

fn arr_arg(rt: &mut Runtime, v: Value, param: &str) -> Result<Value, Throw> {
	if v.is_null() || !rt.is_array(v) {
		return Err(arg_null(rt, param));
	}
	Ok(v)
}

fn arr_len(rt: &Runtime, v: Value) -> usize {
	rt.arr(v).map(|a| a.data.len()).unwrap_or(0)
}

fn arr_elem(rt: &Runtime, v: Value) -> TypeId {
	rt.arr(v).map(|a| a.elem).unwrap_or(rt.wk.object)
}

pub fn copy_array(rt: &mut Runtime, src: Value, si: i64, dst: Value, di: i64, n: i64) -> Result<(), Throw> {
	let (sl, dl) = (arr_len(rt, src) as i64, arr_len(rt, dst) as i64);
	if n < 0 || si < 0 || di < 0 || si + n > sl || di + n > dl {
		return Err(arg_out_of_range(rt, "length", Some("Source array was not long enough. Check srcIndex and length, and the array's lower bounds.")));
	}
	let items = rt.array_items(src);
	let tmp: Vec<Value> = items[si as usize..(si + n) as usize].to_vec();
	let src_typed = rt.arr(src).unwrap().data.is_typed();
	let dst_typed = rt.arr(dst).unwrap().data.is_typed();
	let dst_obj = arr_elem(rt, dst) == rt.wk.object;
	let se = arr_elem(rt, src);
	for (i, mut v) in tmp.into_iter().enumerate() {
		if !dst_typed && src_typed && dst_obj {
			v = rt.box_(v, se);
		}
		let v = rt.copy_val(v);
		if let Some(a) = rt.arr_mut(dst) {
			a.data.set(di as usize + i, v);
		}
	}
	Ok(())
}

pub fn sort_array(rt: &mut Runtime, a: Value, start: usize, count: usize, comparer: Value, keys: Option<Value>) -> Result<(), Throw> {
	let xs = rt.array_items(a);
	let count = count.min(xs.len().saturating_sub(start));
	if let Some(keys) = keys {
		let ks = rt.array_items(keys);
		let idx: Vec<Value> = (0..count).map(|i| Value::I4((start + i) as i32)).collect();
		let sorted = merge_sort(rt, idx, &mut |rt, x, y| compare_values(rt, ks[x.i4() as usize], ks[y.i4() as usize], comparer))?;
		for (i, s) in sorted.iter().enumerate() {
			let j = s.i4() as usize;
			let (k, v) = (ks[j], xs[j]);
			rt.arr_mut(keys).unwrap().data.set(start + i, k);
			rt.arr_mut(a).unwrap().data.set(start + i, v);
		}
		return Ok(());
	}
	let slice: Vec<Value> = xs[start..start + count].to_vec();
	let elem = arr_elem(rt, a);
	let prim = rt.t(elem).prim;
	let sorted = if comparer.is_null() && (prim.is_some() || elem == rt.wk.string) {
		let mut s = slice;
		let rtr: &Runtime = rt;
		s.sort_by(|&x, &y| {
			let c = if prim == Some(Prim::U4) {
				(x.i4() as u32).cmp(&(y.i4() as u32)) as i32
			} else if rtr.is_string(x) || x.is_null() || y.is_null() {
				string_compare(rtr.str_of(x), rtr.str_of(y), 0)
			} else {
				num_cmp(x, y)
			};
			c.cmp(&0)
		});
		s
	} else {
		merge_sort(rt, slice, &mut |rt, x, y| compare_values(rt, x, y, comparer))?
	};
	for (i, v) in sorted.into_iter().enumerate() {
		rt.arr_mut(a).unwrap().data.set(start + i, v);
	}
	Ok(())
}

fn md_index(rt: &mut Runtime, a: &[Value]) -> Result<(Value, usize), Throw> {
	let x = arr_arg(rt, a[0], "array")?;
	let (rank, lengths, lower) = {
		let ar = rt.arr(x).unwrap();
		(ar.rank as usize, ar.lengths.clone(), ar.lower.clone())
	};
	let mut idx = 0usize;
	for d in 0..rank {
		let i = a.get(1 + d).map(|v| v.i4()).unwrap_or(0) - lower[d];
		if i < 0 || i >= lengths[d] {
			return Err(rt.exception("System.IndexOutOfRangeException", Some("Index was outside the bounds of the array.")));
		}
		idx = idx * lengths[d] as usize + i as usize;
	}
	Ok((x, idx))
}

fn pred(rt: &mut Runtime, d: Value, v: Value) -> Result<bool, Throw> {
	Ok(rt.invoke_delegate(d, &[v])?.truthy())
}

fn margs(rt: &Runtime, m: MethodId) -> Rc<[TypeId]> {
	rt.m(m).method_args.clone()
}

pub fn array_methods(d: NativeTypeDef) -> NativeTypeDef {
	d.m("get_Length()", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		ok_i(arr_len(rt, x) as i32)
	})
	.m("get_LongLength()", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		Ok(Value::I8(arr_len(rt, x) as i64))
	})
	.m("get_Rank()", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		ok_i(rt.arr(x).unwrap().rank as i32)
	})
	.m("GetLength(int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		ok_i(rt.arr(x).unwrap().lengths.get(a[1].i4() as usize).copied().unwrap_or(0))
	})
	.m("GetUpperBound(int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let ar = rt.arr(x).unwrap();
		let d = a[1].i4() as usize;
		ok_i(ar.lengths.get(d).copied().unwrap_or(0) + ar.lower.get(d).copied().unwrap_or(0) - 1)
	})
	.m("GetLowerBound(int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		ok_i(rt.arr(x).unwrap().lower.get(a[1].i4() as usize).copied().unwrap_or(0))
	})
	.m("GetValue(int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let i = a[1].i4() as usize;
		let (v, e) = {
			let ar = rt.arr(x).unwrap();
			(if i < ar.data.len() { ar.data.get(i) } else { Value::Null }, ar.elem)
		};
		Ok(rt.box_(v, e))
	})
	.m("SetValue(object,int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let e = arr_elem(rt, x);
		let v = if rt.t(e).is_value_type() { rt.unbox_value(a[1], e)? } else { a[1] };
		let i = a[2].i4() as usize;
		if let Some(ar) = rt.arr_mut(x) {
			if i < ar.data.len() {
				ar.data.set(i, v);
			}
		}
		ok_null()
	})
	.m("virtual Clone()", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let items = rt.array_items(x);
		let (ty, elem, rank, lengths, lower) = {
			let ar = rt.arr(x).unwrap();
			(ar.ty, ar.elem, ar.rank, ar.lengths.clone(), ar.lower.clone())
		};
		let mut data = rt.array_store(elem, 0);
		data = match data {
			ArrayData::Ref(_) => ArrayData::Ref(items.iter().map(|&v| rt.copy_val(v)).collect()),
			_ => {
				let mut d = rt.array_store(elem, items.len());
				for (i, &v) in items.iter().enumerate() {
					d.set(i, v);
				}
				d
			}
		};
		Ok(Value::Obj(rt.heap.alloc(HeapObj::Array(Box::new(ArrayObj { ty, elem, data, rank, lengths, lower })))))
	})
	.m("CopyTo(System.Array,int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let dst = arr_arg(rt, a[1], "array")?;
		let n = arr_len(rt, x) as i64;
		copy_array(rt, x, 0, dst, a[2].i4() as i64, n)?;
		ok_null()
	})
	.m("virtual GetEnumerator()", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let e = arr_elem(rt, x);
		make_enumerator(rt, "System.SZArrayEnumerator`1", &[e], EnumSrc::Array(x.obj().unwrap()), false, false)
	})
	.m("get_Count()", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		ok_i(arr_len(rt, x) as i32)
	})
	.m("get_IsReadOnly()", |_, _, _| ok_i(0))
	.m("get_IsFixedSize()", |_, _, _| ok_i(1))
	.m("get_SyncRoot()", |_, a, _| Ok(a[0]))
	.m("get_Item(int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let i = a[1].i4();
		if i < 0 || i as usize >= arr_len(rt, x) {
			return Err(arg_out_of_range(rt, "index", None));
		}
		Ok(rt.arr(x).unwrap().data.get(i as usize))
	})
	.m("set_Item(int,!0)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let v = rt.copy_val(a[2]);
		let i = a[1].i4() as usize;
		if let Some(ar) = rt.arr_mut(x) {
			if i < ar.data.len() {
				ar.data.set(i, v);
			}
		}
		ok_null()
	})
	.m("Contains(!0)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let xs = rt.array_items(x);
		ok_b(index_of_item(rt, &xs, a[1], 0, usize::MAX)? >= 0)
	})
	.m("IndexOf(!0)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let xs = rt.array_items(x);
		ok_i(index_of_item(rt, &xs, a[1], 0, usize::MAX)?)
	})
	.m("Add(!0)", |rt, _, _| Err(rt.exception("System.NotSupportedException", Some("Collection was of a fixed size."))))
	.m("Initialize()", |_, _, _| ok_null())
	.m("static Copy(System.Array,System.Array,int)", |rt, a, _| {
		let s = arr_arg(rt, a[0], "sourceArray")?;
		let d = arr_arg(rt, a[1], "destinationArray")?;
		copy_array(rt, s, 0, d, 0, a[2].i4() as i64)?;
		ok_null()
	})
	.m("static Copy(System.Array,int,System.Array,int,int)", |rt, a, _| {
		let s = arr_arg(rt, a[0], "sourceArray")?;
		let d = arr_arg(rt, a[2], "destinationArray")?;
		copy_array(rt, s, a[1].i4() as i64, d, a[3].i4() as i64, a[4].i4() as i64)?;
		ok_null()
	})
	.m("static Copy(System.Array,System.Array,long)", |rt, a, _| {
		let s = arr_arg(rt, a[0], "array")?;
		let d = arr_arg(rt, a[1], "array")?;
		copy_array(rt, s, 0, d, 0, a[2].i8())?;
		ok_null()
	})
	.m("static ConstrainedCopy(System.Array,int,System.Array,int,int)", |rt, a, _| {
		let s = arr_arg(rt, a[0], "array")?;
		let d = arr_arg(rt, a[2], "array")?;
		copy_array(rt, s, a[1].i4() as i64, d, a[3].i4() as i64, a[4].i4() as i64)?;
		ok_null()
	})
	.m("static Clear(System.Array,int,int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let e = arr_elem(rt, x);
		let n = arr_len(rt, x) as i32;
		for i in a[1].i4()..(a[1].i4() + a[2].i4()).min(n) {
			let dv = rt.default_value(e);
			rt.arr_mut(x).unwrap().data.set(i as usize, dv);
		}
		ok_null()
	})
	.m("static Sort(System.Array)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let n = arr_len(rt, x);
		sort_array(rt, x, 0, n, Value::Null, None)?;
		ok_null()
	})
	.m("static Sort(System.Array,System.Collections.IComparer)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let n = arr_len(rt, x);
		sort_array(rt, x, 0, n, a[1], None)?;
		ok_null()
	})
	.m("static Sort(System.Array,System.Array)", |rt, a, _| {
		let k = arr_arg(rt, a[0], "array")?;
		let x = arr_arg(rt, a[1], "array")?;
		let n = arr_len(rt, k);
		sort_array(rt, x, 0, n, Value::Null, Some(k))?;
		ok_null()
	})
	.m("static Sort(System.Array,int,int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		sort_array(rt, x, a[1].i4().max(0) as usize, a[2].i4().max(0) as usize, Value::Null, None)?;
		ok_null()
	})
	.m("static Sort<1>(!!0[])", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let n = arr_len(rt, x);
		sort_array(rt, x, 0, n, Value::Null, None)?;
		ok_null()
	})
	.m("static Sort<1>(!!0[],System.Comparison`1<!!0>)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let c = not_null(rt, a[1], "comparison")?;
		let n = arr_len(rt, x);
		sort_array(rt, x, 0, n, c, None)?;
		ok_null()
	})
	.m("static Sort<1>(!!0[],System.Collections.Generic.IComparer`1<!!0>)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let n = arr_len(rt, x);
		sort_array(rt, x, 0, n, a[1], None)?;
		ok_null()
	})
	.m("static Sort<1>(!!0[],int,int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		sort_array(rt, x, a[1].i4().max(0) as usize, a[2].i4().max(0) as usize, Value::Null, None)?;
		ok_null()
	})
	.m("static Sort<2>(!!0[],!!1[])", |rt, a, _| {
		let k = arr_arg(rt, a[0], "array")?;
		let x = arr_arg(rt, a[1], "array")?;
		let n = arr_len(rt, k);
		sort_array(rt, x, 0, n, Value::Null, Some(k))?;
		ok_null()
	})
	.m("static Reverse(System.Array)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let mut xs = rt.array_items(x);
		xs.reverse();
		for (i, v) in xs.into_iter().enumerate() {
			rt.arr_mut(x).unwrap().data.set(i, v);
		}
		ok_null()
	})
	.m("static Reverse(System.Array,int,int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let xs = rt.array_items(x);
		let (s, n) = (a[1].i4().max(0) as usize, a[2].i4().max(0) as usize);
		let mut part: Vec<Value> = xs.iter().skip(s).take(n).copied().collect();
		part.reverse();
		for (i, v) in part.into_iter().enumerate() {
			rt.arr_mut(x).unwrap().data.set(s + i, v);
		}
		ok_null()
	})
	.m("static IndexOf(System.Array,object)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let e = arr_elem(rt, x);
		let xs: Vec<Value> = rt.array_items(x).into_iter().map(|v| rt.box_(v, e)).collect();
		ok_i(index_of_item(rt, &xs, a[1], 0, usize::MAX)?)
	})
	.m("static IndexOf<1>(!!0[],!!0)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let xs = rt.array_items(x);
		ok_i(index_of_item(rt, &xs, a[1], 0, usize::MAX)?)
	})
	.m("static IndexOf<1>(!!0[],!!0,int)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let xs = rt.array_items(x);
		ok_i(index_of_item(rt, &xs, a[1], a[2].i4().max(0) as usize, usize::MAX)?)
	})
	.m("static LastIndexOf<1>(!!0[],!!0)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let xs = rt.array_items(x);
		for i in (0..xs.len()).rev() {
			if managed_equals(rt, xs[i], a[1])? {
				return ok_i(i as i32);
			}
		}
		ok_i(-1)
	})
	.m("static BinarySearch<1>(!!0[],!!0)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		let xs = rt.array_items(x);
		binary_search(rt, &xs, a[1])
	})
	.m("static Resize<1>(!!0[]&,int)", |rt, a, m| {
		let Value::Ptr(p) = a[0] else { return ok_null() };
		let old = rt.load(p);
		let o = rt.wk.object;
		let elem = margs(rt, m).first().copied().or_else(|| rt.arr(old).map(|x| x.elem)).unwrap_or(o);
		let n = rt.new_array(elem, a[1].i4() as i64)?;
		if rt.is_array(old) {
			let len = (arr_len(rt, old) as i64).min(a[1].i4() as i64);
			copy_array(rt, old, 0, n, 0, len)?;
		}
		rt.store(p, n);
		ok_null()
	})
	.m("static Empty<1>()", |rt, _, m| {
		let e = margs(rt, m).first().copied().unwrap_or(rt.wk.object);
		rt.new_array(e, 0)
	})
	.m("static Exists<1>(!!0[],System.Predicate`1<!!0>)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		for v in rt.array_items(x) {
			if pred(rt, a[1], v)? {
				return ok_i(1);
			}
		}
		ok_i(0)
	})
	.m("static Find<1>(!!0[],System.Predicate`1<!!0>)", |rt, a, m| {
		let x = arr_arg(rt, a[0], "array")?;
		for v in rt.array_items(x) {
			if pred(rt, a[1], v)? {
				return Ok(v);
			}
		}
		let t = margs(rt, m)[0];
		Ok(rt.default_value(t))
	})
	.m("static FindIndex<1>(!!0[],System.Predicate`1<!!0>)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		for (i, v) in rt.array_items(x).into_iter().enumerate() {
			if pred(rt, a[1], v)? {
				return ok_i(i as i32);
			}
		}
		ok_i(-1)
	})
	.m("static FindAll<1>(!!0[],System.Predicate`1<!!0>)", |rt, a, m| {
		let x = arr_arg(rt, a[0], "array")?;
		let mut out = Vec::new();
		for v in rt.array_items(x) {
			if pred(rt, a[1], v)? {
				out.push(v);
			}
		}
		let t = margs(rt, m)[0];
		Ok(rt.array_from(t, &out))
	})
	.m("static ForEach<1>(!!0[],System.Action`1<!!0>)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		for v in rt.array_items(x) {
			rt.invoke_delegate(a[1], &[v])?;
		}
		ok_null()
	})
	.m("static TrueForAll<1>(!!0[],System.Predicate`1<!!0>)", |rt, a, _| {
		let x = arr_arg(rt, a[0], "array")?;
		for v in rt.array_items(x) {
			if !pred(rt, a[1], v)? {
				return ok_i(0);
			}
		}
		ok_i(1)
	})
	.m("static ConvertAll<2>(!!0[],System.Converter`2<!!0,!!1>)", |rt, a, m| {
		let x = arr_arg(rt, a[0], "array")?;
		let mut out = Vec::new();
		for v in rt.array_items(x) {
			out.push(rt.invoke_delegate(a[1], &[v])?);
		}
		let t = margs(rt, m)[1];
		Ok(rt.array_from(t, &out))
	})
	.m("static CreateInstance(System.Type,int)", |rt, a, _| {
		let t = rt.type_of_type_object(a[0]).unwrap_or(rt.wk.object);
		rt.new_array(t, a[1].i4() as i64)
	})
	.m("static CreateInstance(System.Type,int,int)", |rt, a, _| {
		let t = rt.type_of_type_object(a[0]).unwrap_or(rt.wk.object);
		Ok(rt.new_multi_array(t, vec![a[1].i4(), a[2].i4()], None))
	})
	.m("static AsReadOnly<1>(!!0[])", |rt, a, m| {
		let x = arr_arg(rt, a[0], "array")?;
		let def = rt.ty("System.Collections.Generic.List`1")?;
		let t = rt.instantiate(def, &[margs(rt, m)[0]]);
		let l = Value::Obj(rt.new_object(t));
		let items = rt.array_items(x);
		set_items(rt, l, items);
		Ok(l)
	})
	// multi-dimensional accessors bound by name from array type member references
	.m("Get(...)", |rt, a, _| {
		let (x, i) = md_index(rt, a)?;
		Ok(rt.arr(x).unwrap().data.get(i))
	})
	.m("Set(...)", |rt, a, _| {
		let (x, i) = md_index(rt, a)?;
		let rank = rt.arr(x).unwrap().rank as usize;
		let v = rt.copy_val(a.get(1 + rank).copied().unwrap_or(Value::Null));
		rt.arr_mut(x).unwrap().data.set(i, v);
		ok_null()
	})
	.m("Address(...)", |rt, a, _| {
		let (x, i) = md_index(rt, a)?;
		Ok(Value::Ptr(Ptr::Elem(x.obj().unwrap(), i as u32)))
	})
}

pub fn binary_search(rt: &mut Runtime, xs: &[Value], v: Value) -> NResult {
	let (mut lo, mut hi) = (0i32, xs.len() as i32 - 1);
	while lo <= hi {
		let mid = (lo + hi) >> 1;
		let c = compare_values(rt, xs[mid as usize], v, Value::Null)?;
		if c == 0 {
			return ok_i(mid);
		}
		if c < 0 {
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	ok_i(!lo)
}

// ---------------------------------------------------------------- List<T>

fn bump(rt: &mut Runtime, v: Value) {
	list_mut(rt, v).version += 1;
}

pub fn list_ops(generic: bool) -> Vec<(String, NativeFn)> {
	let t = if generic { "!0" } else { "object" };
	let coll = if generic { "System.Collections.Generic.IEnumerable`1<!0>" } else { "System.Collections.ICollection" };
	let mut d = nt("", "")
		.m(".ctor()", |rt, a, _| {
			list_mut(rt, a[0]);
			ok_null()
		})
		.m(".ctor(int)", |rt, a, _| {
			if a[1].i4() < 0 {
				return Err(arg_out_of_range(rt, "capacity", Some("Non-negative number required.")));
			}
			list_mut(rt, a[0]);
			ok_null()
		})
		.m(format!(".ctor({coll})"), |rt, a, _| {
			let src = not_null(rt, a[1], "collection")?;
			let items: Vec<Value> = enumerate(rt, src)?.into_iter().map(|v| rt.copy_val(v)).collect();
			set_items(rt, a[0], items);
			ok_null()
		})
		.m("get_Count()", |rt, a, _| ok_i(list_mut(rt, a[0]).items.len() as i32))
		.m("get_Capacity()", |rt, a, _| ok_i((list_mut(rt, a[0]).items.len() as i32).max(4)))
		.m("set_Capacity(int)", |_, _, _| ok_null())
		.m("get_IsReadOnly()", |_, _, _| ok_i(0))
		.m("get_IsFixedSize()", |_, _, _| ok_i(0))
		.m("get_IsSynchronized()", |_, _, _| ok_i(0))
		.m("get_SyncRoot()", |_, a, _| Ok(a[0]))
		.m("get_Item(int)", |rt, a, _| {
			let i = a[1].i4();
			let l = list_mut(rt, a[0]);
			if i < 0 || i as usize >= l.items.len() {
				return Err(arg_out_of_range(rt, "index", None));
			}
			Ok(l.items[i as usize])
		})
		.m(format!("set_Item(int,{t})"), |rt, a, _| {
			let i = a[1].i4();
			let v = rt.copy_val(a[2]);
			let l = list_mut(rt, a[0]);
			if i < 0 || i as usize >= l.items.len() {
				return Err(arg_out_of_range(rt, "index", None));
			}
			l.items[i as usize] = v;
			l.version += 1;
			ok_null()
		})
		.m(format!("Add({t})"), move |rt, a, _| {
			let v = rt.copy_val(a[1]);
			let l = list_mut(rt, a[0]);
			l.items.push(v);
			l.version += 1;
			if generic { ok_null() } else { ok_i(l.items.len() as i32 - 1) }
		})
		.m(format!("AddRange({coll})"), |rt, a, _| {
			let src = not_null(rt, a[1], "collection")?;
			let items: Vec<Value> = enumerate(rt, src)?.into_iter().map(|v| rt.copy_val(v)).collect();
			let l = list_mut(rt, a[0]);
			l.items.extend(items);
			l.version += 1;
			ok_null()
		})
		.m(format!("Insert(int,{t})"), |rt, a, _| {
			let i = a[1].i4();
			let v = rt.copy_val(a[2]);
			let l = list_mut(rt, a[0]);
			if i < 0 || i as usize > l.items.len() {
				return Err(arg_out_of_range(rt, "index", None));
			}
			l.items.insert(i as usize, v);
			l.version += 1;
			ok_null()
		})
		.m(format!("InsertRange(int,{coll})"), |rt, a, _| {
			let items: Vec<Value> = enumerate(rt, a[2])?.into_iter().map(|v| rt.copy_val(v)).collect();
			let l = list_mut(rt, a[0]);
			let at = (a[1].i4().max(0) as usize).min(l.items.len());
			let tail = l.items.split_off(at);
			l.items.extend(items);
			l.items.extend(tail);
			l.version += 1;
			ok_null()
		})
		.m(format!("Remove({t})"), move |rt, a, _| {
			let xs = list_items(rt, a[0]);
			let i = index_of_item(rt, &xs, a[1], 0, usize::MAX)?;
			if i < 0 {
				return if generic { ok_i(0) } else { ok_null() };
			}
			let l = list_mut(rt, a[0]);
			l.items.remove(i as usize);
			l.version += 1;
			if generic { ok_i(1) } else { ok_null() }
		})
		.m("RemoveAt(int)", |rt, a, _| {
			let i = a[1].i4();
			let l = list_mut(rt, a[0]);
			if i < 0 || i as usize >= l.items.len() {
				return Err(arg_out_of_range(rt, "index", None));
			}
			l.items.remove(i as usize);
			l.version += 1;
			ok_null()
		})
		.m("RemoveRange(int,int)", |rt, a, _| {
			let l = list_mut(rt, a[0]);
			let s = (a[1].i4().max(0) as usize).min(l.items.len());
			let e = (s + a[2].i4().max(0) as usize).min(l.items.len());
			l.items.drain(s..e);
			l.version += 1;
			ok_null()
		})
		.m("Clear()", |rt, a, _| {
			let l = list_mut(rt, a[0]);
			l.items.clear();
			l.version += 1;
			ok_null()
		})
		.m(format!("Contains({t})"), |rt, a, _| {
			let xs = list_items(rt, a[0]);
			ok_b(index_of_item(rt, &xs, a[1], 0, usize::MAX)? >= 0)
		})
		.m(format!("IndexOf({t})"), |rt, a, _| {
			let xs = list_items(rt, a[0]);
			ok_i(index_of_item(rt, &xs, a[1], 0, usize::MAX)?)
		})
		.m(format!("IndexOf({t},int)"), |rt, a, _| {
			let xs = list_items(rt, a[0]);
			ok_i(index_of_item(rt, &xs, a[1], a[2].i4().max(0) as usize, usize::MAX)?)
		})
		.m(format!("LastIndexOf({t})"), |rt, a, _| {
			let xs = list_items(rt, a[0]);
			for i in (0..xs.len()).rev() {
				if managed_equals(rt, xs[i], a[1])? {
					return ok_i(i as i32);
				}
			}
			ok_i(-1)
		})
		.m("Reverse()", |rt, a, _| {
			let l = list_mut(rt, a[0]);
			l.items.reverse();
			l.version += 1;
			ok_null()
		})
		.m("Reverse(int,int)", |rt, a, _| {
			let l = list_mut(rt, a[0]);
			let s = (a[1].i4().max(0) as usize).min(l.items.len());
			let e = (s + a[2].i4().max(0) as usize).min(l.items.len());
			l.items[s..e].reverse();
			l.version += 1;
			ok_null()
		})
		.m("Sort()", |rt, a, _| {
			let xs = list_items(rt, a[0]);
			let s = merge_sort(rt, xs, &mut |rt, x, y| compare_values(rt, x, y, Value::Null))?;
			set_items(rt, a[0], s);
			bump(rt, a[0]);
			ok_null()
		})
		.m(if generic { "Sort(System.Comparison`1<!0>)" } else { "Sort(System.Collections.IComparer)" }, |rt, a, _| {
			let xs = list_items(rt, a[0]);
			let c = a[1];
			let s = merge_sort(rt, xs, &mut |rt, x, y| compare_values(rt, x, y, c))?;
			set_items(rt, a[0], s);
			bump(rt, a[0]);
			ok_null()
		})
		.m("ToArray()", move |rt, a, _| {
			let e = if generic { rt.t(rt.type_of(a[0]).unwrap()).type_args[0] } else { rt.wk.object };
			let xs: Vec<Value> = list_items(rt, a[0]).into_iter().map(|v| rt.copy_val(v)).collect();
			Ok(rt.array_from(e, &xs))
		})
		.m(if generic { "CopyTo(!0[])" } else { "CopyTo(System.Array)" }, |rt, a, _| {
			let xs = list_items(rt, a[0]);
			let dst = arr_arg(rt, a[1], "array")?;
			for (i, v) in xs.into_iter().enumerate() {
				let v = rt.copy_val(v);
				if let Some(ar) = rt.arr_mut(dst) {
					if i < ar.data.len() {
						ar.data.set(i, v);
					}
				}
			}
			ok_null()
		})
		.m(if generic { "CopyTo(!0[],int)" } else { "CopyTo(System.Array,int)" }, |rt, a, _| {
			let xs = list_items(rt, a[0]);
			let dst = arr_arg(rt, a[1], "array")?;
			let off = a[2].i4().max(0) as usize;
			for (i, v) in xs.into_iter().enumerate() {
				let v = rt.copy_val(v);
				if let Some(ar) = rt.arr_mut(dst) {
					if off + i < ar.data.len() {
						ar.data.set(off + i, v);
					}
				}
			}
			ok_null()
		})
		.m("GetRange(int,int)", |rt, a, _| {
			let t = rt.type_of(a[0]).unwrap();
			let l = Value::Obj(rt.new_object(t));
			let xs = list_items(rt, a[0]);
			let s = (a[1].i4().max(0) as usize).min(xs.len());
			let e = (s + a[2].i4().max(0) as usize).min(xs.len());
			let part: Vec<Value> = xs[s..e].iter().map(|&v| rt.copy_val(v)).collect();
			set_items(rt, l, part);
			Ok(l)
		})
		.m("TrimExcess()", |_, _, _| ok_null())
		.m("virtual GetEnumerator()", move |rt, a, _| {
			let o = a[0].obj().unwrap();
			if generic {
				let ta = rt.t(rt.type_of(a[0]).unwrap()).type_args.clone();
				make_enumerator(rt, "System.Collections.Generic.List`1+Enumerator", &ta, EnumSrc::List(o), true, true)
			} else {
				let ob = rt.wk.object;
				make_enumerator(rt, "System.SZArrayEnumerator`1", &[ob], EnumSrc::List(o), true, false)
			}
		})
		.m("System.Collections.Generic.IEnumerable`1.GetEnumerator()", |rt, a, _| {
			let o = a[0].obj().unwrap();
			let ta = rt.t(rt.type_of(a[0]).unwrap()).type_args.clone();
			let args: Vec<TypeId> = if ta.is_empty() { vec![rt.wk.object] } else { ta.to_vec() };
			make_enumerator(rt, "System.SZArrayEnumerator`1", &args, EnumSrc::List(o), true, false)
		});
	if generic {
		d = d
			.m("Sort(System.Collections.Generic.IComparer`1<!0>)", |rt, a, _| {
				let xs = list_items(rt, a[0]);
				let c = a[1];
				let s = merge_sort(rt, xs, &mut |rt, x, y| compare_values(rt, x, y, c))?;
				set_items(rt, a[0], s);
				bump(rt, a[0]);
				ok_null()
			})
			.m("Find(System.Predicate`1<!0>)", |rt, a, _| {
				for v in list_items(rt, a[0]) {
					if pred(rt, a[1], v)? {
						return Ok(v);
					}
				}
				let t = rt.t(rt.type_of(a[0]).unwrap()).type_args[0];
				Ok(rt.default_value(t))
			})
			.m("FindLast(System.Predicate`1<!0>)", |rt, a, _| {
				let xs = list_items(rt, a[0]);
				for &v in xs.iter().rev() {
					if pred(rt, a[1], v)? {
						return Ok(v);
					}
				}
				let t = rt.t(rt.type_of(a[0]).unwrap()).type_args[0];
				Ok(rt.default_value(t))
			})
			.m("FindIndex(System.Predicate`1<!0>)", |rt, a, _| {
				for (i, v) in list_items(rt, a[0]).into_iter().enumerate() {
					if pred(rt, a[1], v)? {
						return ok_i(i as i32);
					}
				}
				ok_i(-1)
			})
			.m("FindAll(System.Predicate`1<!0>)", |rt, a, _| {
				let t = rt.type_of(a[0]).unwrap();
				let l = Value::Obj(rt.new_object(t));
				let mut out = Vec::new();
				for v in list_items(rt, a[0]) {
					if pred(rt, a[1], v)? {
						out.push(v);
					}
				}
				set_items(rt, l, out);
				Ok(l)
			})
			.m("Exists(System.Predicate`1<!0>)", |rt, a, _| {
				for v in list_items(rt, a[0]) {
					if pred(rt, a[1], v)? {
						return ok_i(1);
					}
				}
				ok_i(0)
			})
			.m("TrueForAll(System.Predicate`1<!0>)", |rt, a, _| {
				for v in list_items(rt, a[0]) {
					if !pred(rt, a[1], v)? {
						return ok_i(0);
					}
				}
				ok_i(1)
			})
			.m("RemoveAll(System.Predicate`1<!0>)", |rt, a, _| {
				let xs = list_items(rt, a[0]);
				let mut keep = Vec::new();
				for &v in &xs {
					if !pred(rt, a[1], v)? {
						keep.push(v);
					}
				}
				let removed = xs.len() - keep.len();
				set_items(rt, a[0], keep);
				bump(rt, a[0]);
				ok_i(removed as i32)
			})
			.m("ForEach(System.Action`1<!0>)", |rt, a, _| {
				for v in list_items(rt, a[0]) {
					rt.invoke_delegate(a[1], &[v])?;
				}
				ok_null()
			})
			.m("ConvertAll<1>(System.Converter`2<!0,!!0>)", |rt, a, m| {
				let def = rt.ty("System.Collections.Generic.List`1")?;
				let t = rt.instantiate(def, &[margs(rt, m)[0]]);
				let l = Value::Obj(rt.new_object(t));
				let mut out = Vec::new();
				for v in list_items(rt, a[0]) {
					out.push(rt.invoke_delegate(a[1], &[v])?);
				}
				set_items(rt, l, out);
				Ok(l)
			})
			.m("AsReadOnly()", |_, a, _| Ok(a[0]))
			.m("BinarySearch(!0)", |rt, a, _| {
				let xs = list_items(rt, a[0]);
				binary_search(rt, &xs, a[1])
			});
	}
	d.methods
}

pub use super::collections2::collection_types;
