// Dictionary / Hashtable, the key and value collections, HashSet, Queue and Stack, the
// comparers, KeyValuePair / DictionaryEntry and the LINQ-to-objects subset of
// src/nt/clr/bcl/collections.ts.

use std::rc::Rc;

use super::collections::*;
use super::text::enumerate;
use super::*;
use crate::types::*;
use crate::value::*;

fn owner_args(rt: &Runtime, v: Value) -> Rc<[TypeId]> {
	rt.t(rt.type_of(v).unwrap_or(rt.wk.object)).type_args.clone()
}

fn dict_ops(generic: bool) -> Vec<(String, NativeFn)> {
	let k = if generic { "!0" } else { "object" };
	let v = if generic { "!1" } else { "object" };
	let get_item: NativeFn = Rc::new(move |rt: &mut Runtime, a: &[Value], _| {
		let key = not_null(rt, a[1], "key")?;
		match map_find(rt, a[0], key)? {
			Some(e) => Ok(map_get(rt, a[0], e).1),
			None => {
				if !generic {
					return ok_null();
				}
				Err(rt.exception("System.Collections.Generic.KeyNotFoundException", Some("The given key was not present in the dictionary.")))
			}
		}
	});
	let mut d = nt("", "")
		.m(".ctor()", |rt, a, _| {
			dict_mut(rt, a[0]);
			ok_null()
		})
		.m(".ctor(int)", |rt, a, _| {
			dict_mut(rt, a[0]);
			ok_null()
		})
		.m(if generic { ".ctor(System.Collections.Generic.IEqualityComparer`1<!0>)" } else { ".ctor(System.Collections.IEqualityComparer)" }, |rt, a, _| {
			dict_mut(rt, a[0]).comparer = a[1];
			ok_null()
		})
		.m(if generic { ".ctor(int,System.Collections.Generic.IEqualityComparer`1<!0>)" } else { ".ctor(int,System.Collections.IEqualityComparer)" }, |rt, a, _| {
			dict_mut(rt, a[0]).comparer = a[2];
			ok_null()
		})
		.m(if generic { ".ctor(System.Collections.Generic.IDictionary`2<!0,!1>)" } else { ".ctor(System.Collections.IDictionary)" }, |rt, a, _| {
			let src = dict_entries(rt, a[1]);
			dict_mut(rt, a[0]);
			for (kk, vv) in src {
				map_set(rt, a[0], kk, vv, true)?;
			}
			ok_null()
		})
		.m("get_Count()", |rt, a, _| ok_i(dict_mut(rt, a[0]).count))
		.m(format!("set_Item({k},{v})"), |rt, a, _| {
			let val = rt.copy_val(a[2]);
			map_set(rt, a[0], a[1], val, false)?;
			ok_null()
		})
		.m(format!("Add({k},{v})"), |rt, a, _| {
			let val = rt.copy_val(a[2]);
			map_set(rt, a[0], a[1], val, true)?;
			ok_null()
		})
		.m(format!("ContainsKey({k})"), |rt, a, _| {
			let key = not_null(rt, a[1], "key")?;
			ok_b(map_find(rt, a[0], key)?.is_some())
		})
		.m(format!("ContainsValue({v})"), |rt, a, _| {
			for (_, val) in dict_entries(rt, a[0]) {
				if managed_equals(rt, val, a[1])? {
					return ok_i(1);
				}
			}
			ok_i(0)
		})
		.m(format!("Remove({k})"), move |rt, a, _| {
			let key = not_null(rt, a[1], "key")?;
			let r = map_remove(rt, a[0], key)?;
			if generic { ok_b(r) } else { ok_null() }
		})
		.m(format!("TryGetValue({k},{v}&)"), |rt, a, _| {
			let key = not_null(rt, a[1], "key")?;
			let e = map_find(rt, a[0], key)?;
			let val = match e {
				Some(e) => map_get(rt, a[0], e).1,
				None => {
					let args = owner_args(rt, a[0]);
					let t = args.get(1).copied().unwrap_or(rt.wk.object);
					rt.default_value(t)
				}
			};
			if let Value::Ptr(p) = a[2] {
				rt.store(p, val);
			}
			ok_b(e.is_some())
		})
		.m("Clear()", |rt, a, _| {
			map_clear(rt, a[0], true);
			ok_null()
		})
		.m("get_Keys()", |rt, a, _| key_value_collection(rt, a[0], true))
		.m("get_Values()", |rt, a, _| key_value_collection(rt, a[0], false))
		.m("get_Comparer()", |rt, a, _| Ok(dict_mut(rt, a[0]).comparer))
		.m("get_IsReadOnly()", |_, _, _| ok_i(0))
		.m("get_IsFixedSize()", |_, _, _| ok_i(0))
		.m("get_IsSynchronized()", |_, _, _| ok_i(0))
		.m("get_SyncRoot()", |_, a, _| Ok(a[0]))
		.m("virtual GetEnumerator()", move |rt, a, _| {
			let o = a[0].obj().unwrap();
			if !generic {
				return make_enumerator(rt, "System.Collections.HashtableEnumerator", &[], EnumSrc::DictEntry(o), true, false);
			}
			let owner = rt.type_of(a[0]).unwrap();
			let args = owner_args(rt, a[0]);
			make_enumerator(rt, "System.Collections.Generic.Dictionary`2+Enumerator", &args, EnumSrc::DictKvp(o, owner), true, true)
		});
	d.methods.push((format!("get_Item({k})"), get_item));
	if !generic {
		d = d.m("Contains(object)", |rt, a, _| ok_b(map_find(rt, a[0], a[1])?.is_some()));
	}
	d.methods
}

fn key_value_collection(rt: &mut Runtime, owner: Value, keys: bool) -> NResult {
	let args = owner_args(rt, owner);
	let generic = args.len() == 2;
	let t = if generic {
		let def = rt.ty(if keys { "System.Collections.Generic.Dictionary`2+KeyCollection" } else { "System.Collections.Generic.Dictionary`2+ValueCollection" })?;
		rt.instantiate(def, &args)
	} else {
		let def = rt.ty("System.Collections.Generic.List`1")?;
		let o = rt.wk.object;
		rt.instantiate(def, &[o])
	};
	if generic {
		return Ok(rt.new_object_with(t, Host::KeyColl(owner.obj().unwrap(), keys)));
	}
	// non-generic: a List snapshot (the TS getter list is only read through enumeration)
	let items = dict_items(rt, owner, keys);
	let l = Value::Obj(rt.new_object(t));
	set_items(rt, l, items);
	Ok(l)
}

fn kv_parts(rt: &Runtime, v: Value) -> (Value, bool) {
	match rt.host(v) {
		Some(Host::KeyColl(d, k)) => (Value::Obj(*d), *k),
		_ => (Value::Null, true),
	}
}

fn kv_collection_methods(keys: bool) -> Vec<(String, NativeFn)> {
	nt("", "")
		.m("get_Count()", |rt, a, _| {
			let (d, _) = kv_parts(rt, a[0]);
			ok_i(dict_mut(rt, d).count)
		})
		.m("virtual GetEnumerator()", move |rt, a, _| {
			let (d, k) = kv_parts(rt, a[0]);
			let args = owner_args(rt, a[0]);
			let elem = args[if keys { 0 } else { 1 }];
			let src = if k { EnumSrc::DictKeys(d.obj().unwrap()) } else { EnumSrc::DictValues(d.obj().unwrap()) };
			make_enumerator(rt, "System.SZArrayEnumerator`1", &[elem], src, false, false)
		})
		.m(format!("CopyTo(!{}[],int)", if keys { 0 } else { 1 }), |rt, a, _| {
			let (d, k) = kv_parts(rt, a[0]);
			let xs = dict_items(rt, d, k);
			let off = a[2].i4().max(0) as usize;
			for (i, v) in xs.into_iter().enumerate() {
				if let Some(ar) = rt.arr_mut(a[1]) {
					if off + i < ar.data.len() {
						ar.data.set(off + i, v);
					}
				}
			}
			ok_null()
		})
		.m("Contains(...)", |rt, a, _| {
			let (d, k) = kv_parts(rt, a[0]);
			let xs = dict_items(rt, d, k);
			ok_b(index_of_item(rt, &xs, a[1], 0, usize::MAX)? >= 0)
		})
		.methods
}

fn null_item(rt: &mut Runtime, v: Value) -> Value {
	if v.is_null() { Value::Obj(rt.intern(&s16("\u{0}null"))) } else { v }
}

fn hash_set_ops() -> Vec<(String, NativeFn)> {
	nt("", "")
		.m(".ctor()", |rt, a, _| {
			dict_mut(rt, a[0]);
			ok_null()
		})
		.m(".ctor(System.Collections.Generic.IEnumerable`1<!0>)", |rt, a, _| {
			dict_mut(rt, a[0]);
			for v in enumerate(rt, a[1])? {
				map_set(rt, a[0], v, v, false)?;
			}
			ok_null()
		})
		.m(".ctor(System.Collections.Generic.IEqualityComparer`1<!0>)", |rt, a, _| {
			dict_mut(rt, a[0]).comparer = a[1];
			ok_null()
		})
		.m("Add(!0)", |rt, a, _| {
			if map_find(rt, a[0], a[1])?.is_some() {
				return ok_i(0);
			}
			let k = null_item(rt, a[1]);
			map_set(rt, a[0], k, a[1], false)?;
			ok_i(1)
		})
		.m("Contains(!0)", |rt, a, _| {
			let k = null_item(rt, a[1]);
			ok_b(map_find(rt, a[0], k)?.is_some())
		})
		.m("Remove(!0)", |rt, a, _| {
			let k = null_item(rt, a[1]);
			ok_b(map_remove(rt, a[0], k)?)
		})
		.m("get_Count()", |rt, a, _| ok_i(dict_mut(rt, a[0]).count))
		.m("Clear()", |rt, a, _| {
			map_clear(rt, a[0], false);
			ok_null()
		})
		.m("UnionWith(System.Collections.Generic.IEnumerable`1<!0>)", |rt, a, _| {
			for v in enumerate(rt, a[1])? {
				if map_find(rt, a[0], v)?.is_none() {
					map_set(rt, a[0], v, v, false)?;
				}
			}
			ok_null()
		})
		.m("IntersectWith(System.Collections.Generic.IEnumerable`1<!0>)", |rt, a, _| {
			let other = enumerate(rt, a[1])?;
			for (k, v) in dict_entries(rt, a[0]) {
				if index_of_item(rt, &other, v, 0, usize::MAX)? < 0 {
					map_remove(rt, a[0], k)?;
				}
			}
			ok_null()
		})
		.m("ExceptWith(System.Collections.Generic.IEnumerable`1<!0>)", |rt, a, _| {
			for v in enumerate(rt, a[1])? {
				map_remove(rt, a[0], v)?;
			}
			ok_null()
		})
		.m("virtual GetEnumerator()", |rt, a, _| {
			let args = owner_args(rt, a[0]);
			make_enumerator(rt, "System.Collections.Generic.HashSet`1+Enumerator", &args, EnumSrc::SetItems(a[0].obj().unwrap()), true, true)
		})
		.m("CopyTo(!0[])", |rt, a, _| {
			for (i, (_, v)) in dict_entries(rt, a[0]).into_iter().enumerate() {
				if let Some(ar) = rt.arr_mut(a[1]) {
					if i < ar.data.len() {
						ar.data.set(i, v);
					}
				}
			}
			ok_null()
		})
		.methods
}

fn queue_ops(generic: bool, stack: bool) -> Vec<(String, NativeFn)> {
	let t = if generic { "!0" } else { "object" };
	let enum_name: &'static str = if !generic {
		"System.SZArrayEnumerator`1"
	} else if stack {
		"System.Collections.Generic.Stack`1+Enumerator"
	} else {
		"System.Collections.Generic.Queue`1+Enumerator"
	};
	let empty = move |rt: &mut Runtime| rt.exception("System.InvalidOperationException", Some(if stack { "Stack empty." } else { "Queue empty." }));
	nt("", "")
		.m(".ctor()", |rt, a, _| {
			list_mut(rt, a[0]);
			ok_null()
		})
		.m(".ctor(int)", |rt, a, _| {
			list_mut(rt, a[0]);
			ok_null()
		})
		.m(if generic { ".ctor(System.Collections.Generic.IEnumerable`1<!0>)" } else { ".ctor(System.Collections.ICollection)" }, |rt, a, _| {
			let items = enumerate(rt, a[1])?;
			set_items(rt, a[0], items);
			ok_null()
		})
		.m("get_Count()", |rt, a, _| ok_i(list_mut(rt, a[0]).items.len() as i32))
		.m(if stack { format!("Push({t})") } else { format!("Enqueue({t})") }, |rt, a, _| {
			let v = rt.copy_val(a[1]);
			let l = list_mut(rt, a[0]);
			l.items.push(v);
			l.version += 1;
			ok_null()
		})
		.m(if stack { "Pop()" } else { "Dequeue()" }, move |rt, a, _| {
			if list_mut(rt, a[0]).items.is_empty() {
				return Err(empty(rt));
			}
			let l = list_mut(rt, a[0]);
			l.version += 1;
			Ok(if stack { l.items.pop().unwrap() } else { l.items.remove(0) })
		})
		.m("Peek()", move |rt, a, _| {
			if list_mut(rt, a[0]).items.is_empty() {
				return Err(empty(rt));
			}
			let l = list_mut(rt, a[0]);
			Ok(if stack { *l.items.last().unwrap() } else { l.items[0] })
		})
		.m("Clear()", |rt, a, _| {
			list_mut(rt, a[0]).items.clear();
			ok_null()
		})
		.m(format!("Contains({t})"), |rt, a, _| {
			let xs = list_items(rt, a[0]);
			ok_b(index_of_item(rt, &xs, a[1], 0, usize::MAX)? >= 0)
		})
		.m("ToArray()", move |rt, a, _| {
			let mut xs = list_items(rt, a[0]);
			if stack {
				xs.reverse();
			}
			let e = if generic { owner_args(rt, a[0])[0] } else { rt.wk.object };
			Ok(rt.array_from(e, &xs))
		})
		.m("virtual GetEnumerator()", move |rt, a, _| {
			let o = a[0].obj().unwrap();
			let args: Vec<TypeId> = if generic { owner_args(rt, a[0]).to_vec() } else { vec![rt.wk.object] };
			let src = if stack { EnumSrc::StackRev(o) } else { EnumSrc::List(o) };
			make_enumerator(rt, enum_name, &args, src, true, generic)
		})
		.methods
}

fn comparer_object(rt: &mut Runtime, type_name: &str, args: &[TypeId], h: Host) -> NResult {
	let def = rt.ty(type_name)?;
	let t = if args.is_empty() { def } else { rt.instantiate(def, args) };
	Ok(rt.new_object_with(t, h))
}

fn comparer_methods(d: NativeTypeDef) -> NativeTypeDef {
	d.m("virtual Compare(!0,!0)", |rt, a, _| {
		let c = if string_mode(rt, a[0]).is_some() { a[0] } else { Value::Null };
		ok_i(compare_values(rt, a[1], a[2], c)?)
	})
	.m("virtual Compare(object,object)", |rt, a, _| {
		let c = if string_mode(rt, a[0]).is_some() { a[0] } else { Value::Null };
		ok_i(compare_values(rt, a[1], a[2], c)?)
	})
	.m("virtual Equals(!0,!0)", |rt, a, _| {
		if let Some(m) = string_mode(rt, a[0]) {
			return ok_b(string_compare(rt.str_of(a[1]), rt.str_of(a[2]), m) == 0);
		}
		ok_b(managed_equals(rt, a[1], a[2])?)
	})
	.m("virtual GetHashCode(!0)", |rt, a, _| {
		let v = a[1];
		if let (Some(s), Some(m)) = (rt.str_of(v), string_mode(rt, a[0])) {
			if m == 1 || m == 3 || m == 5 {
				let up = super::text::js_case(s, true);
				let u = rt.new_string_vec(up);
				return ok_i(rt.call_virtual(u, "GetHashCode", &[])?.i4());
			}
		}
		if v.is_null() {
			return ok_i(0);
		}
		let target = if rt.is_struct(v) {
			let t = rt.type_of(v).unwrap();
			rt.box_(v, t)
		} else if let Value::I4(_) = v {
			let t = rt.wk.int32;
			rt.box_(v, t)
		} else {
			v
		};
		ok_i(rt.call_virtual(target, "GetHashCode", &[])?.i4())
	})
}

// ------------------------------------------------------------------- LINQ

fn enumerable_of(rt: &mut Runtime, elem: TypeId, xs: Vec<Value>) -> NResult {
	let def = rt.ty("System.Linq.Enumerable+Buffer`1")?;
	let t = rt.instantiate(def, &[elem]);
	let l = Value::Obj(rt.new_object(t));
	set_items(rt, l, xs);
	Ok(l)
}

fn src(rt: &mut Runtime, v: Value) -> Result<Vec<Value>, Throw> {
	let v = not_null(rt, v, "source")?;
	enumerate(rt, v)
}

fn call(rt: &mut Runtime, d: Value, args: &[Value]) -> NResult {
	rt.invoke_delegate(d, args)
}

fn no_elements(rt: &mut Runtime) -> Throw {
	rt.exception("System.InvalidOperationException", Some("Sequence contains no elements"))
}

fn t0(rt: &Runtime, m: MethodId) -> TypeId {
	rt.m(m).method_args.first().copied().unwrap_or(rt.wk.object)
}

fn t1(rt: &Runtime, m: MethodId) -> TypeId {
	let ma = &rt.m(m).method_args;
	ma.get(1).or(ma.first()).copied().unwrap_or(rt.wk.object)
}

const IE: &str = "System.Collections.Generic.IEnumerable`1<!!0>";

fn order_by(rt: &mut Runtime, source: Value, key_sel: Value, desc: bool, elem: TypeId, then_by: bool) -> NResult {
	let xs = enumerate(rt, source)?;
	let prior: Vec<(Vec<Value>, bool)> = if then_by {
		match rt.host(source) {
			Some(Host::List(l)) if rt.is_object(source) => l.sort_keys.clone().unwrap_or_default(),
			_ => Vec::new(),
		}
	} else {
		Vec::new()
	};
	let mut keys = Vec::with_capacity(xs.len());
	for &v in &xs {
		keys.push(call(rt, key_sel, &[v])?);
	}
	let mut levels = prior;
	levels.push((keys, desc));
	for (ks, _) in &levels {
		rt.temp_roots.extend_from_slice(ks);
	}
	let pushed: usize = levels.iter().map(|l| l.0.len()).sum();
	let idx: Vec<Value> = (0..xs.len()).map(|i| Value::I4(i as i32)).collect();
	let lv = levels.clone();
	let sorted = merge_sort(rt, idx, &mut |rt, i, j| {
		for (ks, d) in &lv {
			let c = compare_values(rt, ks[i.i4() as usize], ks[j.i4() as usize], Value::Null)?;
			if c != 0 {
				return Ok(if *d { -c } else { c });
			}
		}
		Ok(0)
	});
	let keep = rt.temp_roots.len() - pushed;
	rt.temp_roots.truncate(keep);
	let sorted = sorted?;
	let out: Vec<Value> = sorted.iter().map(|i| xs[i.i4() as usize]).collect();
	let r = enumerable_of(rt, elem, out)?;
	let new_levels: Vec<(Vec<Value>, bool)> = levels.iter().map(|(ks, d)| (sorted.iter().map(|i| ks[i.i4() as usize]).collect(), *d)).collect();
	list_mut(rt, r).sort_keys = Some(new_levels);
	Ok(r)
}

fn linq() -> Vec<(String, NativeFn)> {
	nt("", "")
		.m(format!("static Where<1>({IE},System.Func`2<!!0,bool>)"), |rt, a, m| {
			let mut r = Vec::new();
			for v in src(rt, a[0])? {
				if call(rt, a[1], &[v])?.truthy() {
					r.push(v);
				}
			}
			let e = t0(rt, m);
			enumerable_of(rt, e, r)
		})
		.m(format!("static Select<2>({IE},System.Func`2<!!0,!!1>)"), |rt, a, m| {
			let mut r = Vec::new();
			for v in src(rt, a[0])? {
				r.push(call(rt, a[1], &[v])?);
			}
			let e = t1(rt, m);
			enumerable_of(rt, e, r)
		})
		.m(format!("static Select<2>({IE},System.Func`3<!!0,int,!!1>)"), |rt, a, m| {
			let mut r = Vec::new();
			for (i, v) in src(rt, a[0])?.into_iter().enumerate() {
				r.push(call(rt, a[1], &[v, Value::I4(i as i32)])?);
			}
			let e = t1(rt, m);
			enumerable_of(rt, e, r)
		})
		.m(format!("static SelectMany<2>({IE},System.Func`2<!!0,System.Collections.Generic.IEnumerable`1<!!1>>)"), |rt, a, m| {
			let mut r = Vec::new();
			for v in src(rt, a[0])? {
				let inner = call(rt, a[1], &[v])?;
				r.extend(enumerate(rt, inner)?);
			}
			let e = t1(rt, m);
			enumerable_of(rt, e, r)
		})
		.m(format!("static ToList<1>({IE})"), |rt, a, m| {
			let def = rt.ty("System.Collections.Generic.List`1")?;
			let t = rt.instantiate(def, &[t0(rt, m)]);
			let l = Value::Obj(rt.new_object(t));
			let items: Vec<Value> = src(rt, a[0])?.into_iter().map(|v| rt.copy_val(v)).collect();
			set_items(rt, l, items);
			Ok(l)
		})
		.m(format!("static ToArray<1>({IE})"), |rt, a, m| {
			let items: Vec<Value> = src(rt, a[0])?.into_iter().map(|v| rt.copy_val(v)).collect();
			let e = t0(rt, m);
			Ok(rt.array_from(e, &items))
		})
		.m(format!("static Count<1>({IE})"), |rt, a, _| ok_i(src(rt, a[0])?.len() as i32))
		.m(format!("static Count<1>({IE},System.Func`2<!!0,bool>)"), |rt, a, _| {
			let mut n = 0;
			for v in src(rt, a[0])? {
				if call(rt, a[1], &[v])?.truthy() {
					n += 1;
				}
			}
			ok_i(n)
		})
		.m(format!("static Any<1>({IE})"), |rt, a, _| ok_b(!src(rt, a[0])?.is_empty()))
		.m(format!("static Any<1>({IE},System.Func`2<!!0,bool>)"), |rt, a, _| {
			for v in src(rt, a[0])? {
				if call(rt, a[1], &[v])?.truthy() {
					return ok_i(1);
				}
			}
			ok_i(0)
		})
		.m(format!("static All<1>({IE},System.Func`2<!!0,bool>)"), |rt, a, _| {
			for v in src(rt, a[0])? {
				if !call(rt, a[1], &[v])?.truthy() {
					return ok_i(0);
				}
			}
			ok_i(1)
		})
		.m(format!("static First<1>({IE})"), |rt, a, _| {
			let xs = src(rt, a[0])?;
			match xs.first() {
				Some(&v) => Ok(v),
				None => Err(no_elements(rt)),
			}
		})
		.m(format!("static First<1>({IE},System.Func`2<!!0,bool>)"), |rt, a, _| {
			for v in src(rt, a[0])? {
				if call(rt, a[1], &[v])?.truthy() {
					return Ok(v);
				}
			}
			Err(rt.exception("System.InvalidOperationException", Some("Sequence contains no matching element")))
		})
		.m(format!("static FirstOrDefault<1>({IE})"), |rt, a, m| {
			let xs = src(rt, a[0])?;
			match xs.first() {
				Some(&v) => Ok(v),
				None => {
					let t = t0(rt, m);
					Ok(rt.default_value(t))
				}
			}
		})
		.m(format!("static FirstOrDefault<1>({IE},System.Func`2<!!0,bool>)"), |rt, a, m| {
			for v in src(rt, a[0])? {
				if call(rt, a[1], &[v])?.truthy() {
					return Ok(v);
				}
			}
			let t = t0(rt, m);
			Ok(rt.default_value(t))
		})
		.m(format!("static Last<1>({IE})"), |rt, a, _| {
			let xs = src(rt, a[0])?;
			match xs.last() {
				Some(&v) => Ok(v),
				None => Err(no_elements(rt)),
			}
		})
		.m(format!("static LastOrDefault<1>({IE})"), |rt, a, m| {
			let xs = src(rt, a[0])?;
			match xs.last() {
				Some(&v) => Ok(v),
				None => {
					let t = t0(rt, m);
					Ok(rt.default_value(t))
				}
			}
		})
		.m(format!("static Single<1>({IE})"), |rt, a, _| {
			let xs = src(rt, a[0])?;
			if xs.len() != 1 {
				let msg = if xs.is_empty() { "Sequence contains no elements" } else { "Sequence contains more than one element" };
				return Err(rt.exception("System.InvalidOperationException", Some(msg)));
			}
			Ok(xs[0])
		})
		.m(format!("static ElementAt<1>({IE},int)"), |rt, a, _| {
			let xs = src(rt, a[0])?;
			let i = a[1].i4();
			if i < 0 || i as usize >= xs.len() {
				return Err(arg_out_of_range(rt, "index", None));
			}
			Ok(xs[i as usize])
		})
		.m(format!("static Contains<1>({IE},!!0)"), |rt, a, _| {
			let xs = src(rt, a[0])?;
			ok_b(index_of_item(rt, &xs, a[1], 0, usize::MAX)? >= 0)
		})
		.m(format!("static Distinct<1>({IE})"), |rt, a, m| {
			let mut r: Vec<Value> = Vec::new();
			for v in src(rt, a[0])? {
				if index_of_item(rt, &r, v, 0, usize::MAX)? < 0 {
					r.push(v);
				}
			}
			let e = t0(rt, m);
			enumerable_of(rt, e, r)
		})
		.m(format!("static Reverse<1>({IE})"), |rt, a, m| {
			let mut xs = src(rt, a[0])?;
			xs.reverse();
			let e = t0(rt, m);
			enumerable_of(rt, e, xs)
		})
		.m(format!("static Skip<1>({IE},int)"), |rt, a, m| {
			let xs = src(rt, a[0])?;
			let n = (a[1].i4().max(0) as usize).min(xs.len());
			let e = t0(rt, m);
			enumerable_of(rt, e, xs[n..].to_vec())
		})
		.m(format!("static Take<1>({IE},int)"), |rt, a, m| {
			let xs = src(rt, a[0])?;
			let n = (a[1].i4().max(0) as usize).min(xs.len());
			let e = t0(rt, m);
			enumerable_of(rt, e, xs[..n].to_vec())
		})
		.m(format!("static Concat<1>({IE},{IE})"), |rt, a, m| {
			let mut xs = src(rt, a[0])?;
			xs.extend(src(rt, a[1])?);
			let e = t0(rt, m);
			enumerable_of(rt, e, xs)
		})
		.m(format!("static OrderBy<2>({IE},System.Func`2<!!0,!!1>)"), |rt, a, m| {
			let e = t0(rt, m);
			order_by(rt, a[0], a[1], false, e, false)
		})
		.m(format!("static OrderByDescending<2>({IE},System.Func`2<!!0,!!1>)"), |rt, a, m| {
			let e = t0(rt, m);
			order_by(rt, a[0], a[1], true, e, false)
		})
		.m("static ThenBy<2>(System.Linq.IOrderedEnumerable`1<!!0>,System.Func`2<!!0,!!1>)", |rt, a, m| {
			let e = t0(rt, m);
			order_by(rt, a[0], a[1], false, e, true)
		})
		.m("static ThenByDescending<2>(System.Linq.IOrderedEnumerable`1<!!0>,System.Func`2<!!0,!!1>)", |rt, a, m| {
			let e = t0(rt, m);
			order_by(rt, a[0], a[1], true, e, true)
		})
		.m("static Sum(System.Collections.Generic.IEnumerable`1<int>)", |rt, a, _| ok_i(src(rt, a[0])?.iter().fold(0i32, |s, v| s.wrapping_add(v.i4()))))
		.m("static Sum(System.Collections.Generic.IEnumerable`1<double>)", |rt, a, _| Ok(Value::F(src(rt, a[0])?.iter().fold(0.0, |s, v| s + v.f()))))
		.m("static Sum(System.Collections.Generic.IEnumerable`1<long>)", |rt, a, _| Ok(Value::I8(src(rt, a[0])?.iter().fold(0i64, |s, v| s.wrapping_add(v.i8())))))
		.m(format!("static Sum<1>({IE},System.Func`2<!!0,int>)"), |rt, a, _| {
			let mut s = 0i32;
			for v in src(rt, a[0])? {
				s = s.wrapping_add(call(rt, a[1], &[v])?.i4());
			}
			ok_i(s)
		})
		.m(format!("static Sum<1>({IE},System.Func`2<!!0,double>)"), |rt, a, _| {
			let mut s = 0.0;
			for v in src(rt, a[0])? {
				s += call(rt, a[1], &[v])?.f();
			}
			Ok(Value::F(s))
		})
		.m("static Max(System.Collections.Generic.IEnumerable`1<int>)", |rt, a, _| {
			let xs = src(rt, a[0])?;
			match xs.iter().map(|v| v.i4()).max() {
				Some(m) => ok_i(m),
				None => Err(no_elements(rt)),
			}
		})
		.m("static Min(System.Collections.Generic.IEnumerable`1<int>)", |rt, a, _| {
			let xs = src(rt, a[0])?;
			match xs.iter().map(|v| v.i4()).min() {
				Some(m) => ok_i(m),
				None => Err(no_elements(rt)),
			}
		})
		.m("static Max(System.Collections.Generic.IEnumerable`1<double>)", |rt, a, _| {
			let xs = src(rt, a[0])?;
			Ok(Value::F(xs.iter().fold(f64::NEG_INFINITY, |m, v| if m.is_nan() || v.f().is_nan() { f64::NAN } else { m.max(v.f()) })))
		})
		.m("static Min(System.Collections.Generic.IEnumerable`1<double>)", |rt, a, _| {
			let xs = src(rt, a[0])?;
			Ok(Value::F(xs.iter().fold(f64::INFINITY, |m, v| if m.is_nan() || v.f().is_nan() { f64::NAN } else { m.min(v.f()) })))
		})
		.m("static Average(System.Collections.Generic.IEnumerable`1<int>)", |rt, a, _| {
			let xs = src(rt, a[0])?;
			if xs.is_empty() {
				return Err(no_elements(rt));
			}
			Ok(Value::F(xs.iter().map(|v| v.i4() as f64).sum::<f64>() / xs.len() as f64))
		})
		.m("static Average(System.Collections.Generic.IEnumerable`1<double>)", |rt, a, _| {
			let xs = src(rt, a[0])?;
			if xs.is_empty() {
				return Err(no_elements(rt));
			}
			Ok(Value::F(xs.iter().fold(0.0, |s, v| s + v.f()) / xs.len() as f64))
		})
		.m("static Range(int,int)", |rt, a, _| {
			let xs: Vec<Value> = (0..a[1].i4().max(0)).map(|i| Value::I4(a[0].i4().wrapping_add(i))).collect();
			let t = rt.wk.int32;
			enumerable_of(rt, t, xs)
		})
		.m("static Repeat<1>(!!0,int)", |rt, a, m| {
			let xs = vec![a[0]; a[1].i4().max(0) as usize];
			let e = t0(rt, m);
			enumerable_of(rt, e, xs)
		})
		.m("static Empty<1>()", |rt, _, m| {
			let e = t0(rt, m);
			enumerable_of(rt, e, Vec::new())
		})
		.m("static Cast<1>(System.Collections.IEnumerable)", |rt, a, m| {
			let e = t0(rt, m);
			let mut r = Vec::new();
			for v in src(rt, a[0])? {
				r.push(if rt.t(e).is_value_type() { rt.unbox_value(v, e)? } else { v });
			}
			enumerable_of(rt, e, r)
		})
		.m("static OfType<1>(System.Collections.IEnumerable)", |rt, a, m| {
			let e = t0(rt, m);
			let mut r = Vec::new();
			for v in src(rt, a[0])? {
				if rt.is_instance(v, e) {
					r.push(if rt.t(e).is_value_type() { rt.unbox_value(v, e)? } else { v });
				}
			}
			enumerable_of(rt, e, r)
		})
		.m(format!("static Aggregate<1>({IE},System.Func`3<!!0,!!0,!!0>)"), |rt, a, _| {
			let xs = src(rt, a[0])?;
			if xs.is_empty() {
				return Err(no_elements(rt));
			}
			let mut acc = xs[0];
			for &v in &xs[1..] {
				acc = call(rt, a[1], &[acc, v])?;
			}
			Ok(acc)
		})
		.m(format!("static Aggregate<2>({IE},!!1,System.Func`3<!!1,!!0,!!1>)"), |rt, a, _| {
			let mut acc = a[1];
			for v in src(rt, a[0])? {
				acc = call(rt, a[2], &[acc, v])?;
			}
			Ok(acc)
		})
		.m(format!("static SequenceEqual<1>({IE},{IE})"), |rt, a, _| {
			let x = src(rt, a[0])?;
			let y = src(rt, a[1])?;
			if x.len() != y.len() {
				return ok_i(0);
			}
			for i in 0..x.len() {
				if !managed_equals(rt, x[i], y[i])? {
					return ok_i(0);
				}
			}
			ok_i(1)
		})
		.m(format!("static ToDictionary<2>({IE},System.Func`2<!!0,!!1>)"), |rt, a, m| {
			let ma = rt.m(m).method_args.clone();
			let def = rt.ty("System.Collections.Generic.Dictionary`2")?;
			let t = rt.instantiate(def, &[ma[1], ma[0]]);
			let d = Value::Obj(rt.new_object(t));
			rt.temp_roots.push(d);
			let r = (|| {
				for v in src(rt, a[0])? {
					let k = call(rt, a[1], &[v])?;
					map_set(rt, d, k, v, true)?;
				}
				Ok(d)
			})();
			rt.temp_roots.pop();
			r
		})
		.m(format!("static GroupBy<2>({IE},System.Func`2<!!0,!!1>)"), |rt, a, m| {
			let mut groups: Vec<(Value, Vec<Value>)> = Vec::new();
			for v in src(rt, a[0])? {
				let k = call(rt, a[1], &[v])?;
				let mut gi = None;
				for (i, g) in groups.iter().enumerate() {
					if managed_equals(rt, g.0, k)? {
						gi = Some(i);
					}
				}
				match gi {
					Some(i) => groups[i].1.push(v),
					None => groups.push((k, vec![v])),
				}
			}
			let ma = rt.m(m).method_args.clone();
			let def = rt.ty("System.Linq.Grouping`2")?;
			let gt = rt.instantiate(def, &[ma[1], ma[0]]);
			let mut objs = Vec::new();
			for (k, items) in groups {
				let o = Value::Obj(rt.new_object(gt));
				let l = list_mut(rt, o);
				l.items = items;
				l.key = k;
				objs.push(o);
			}
			enumerable_of(rt, gt, objs)
		})
		.methods
}

pub fn collection_types() -> Vec<NativeTypeDef> {
	let ie_t = "System.Collections.Generic.IEnumerable`1<!0>";
	let gen_enum = "System.Collections.Generic.IEnumerator`1<!0>";
	vec![
		array_methods(nt("System", "Array").abstract_().ifaces(&["System.ICloneable", "System.Collections.IList", "System.Collections.ICollection", "System.Collections.IEnumerable"])),
		enumerator_type("System", "SZArrayEnumerator`1", 1, false, gen_enum),
		nt("System.Collections", "IEnumerable").kind(TypeKind::Interface).m("virtual GetEnumerator()", |_, _, _| ok_null()),
		nt("System.Collections", "IEnumerator").kind(TypeKind::Interface).m("virtual MoveNext()", |_, _, _| ok_i(0)).m("virtual get_Current()", |_, _, _| ok_null()).m("virtual Reset()", |_, _, _| ok_null()),
		nt("System.Collections", "ICollection").kind(TypeKind::Interface).ifaces(&["System.Collections.IEnumerable"]),
		nt("System.Collections", "IList").kind(TypeKind::Interface).ifaces(&["System.Collections.ICollection"]),
		nt("System.Collections", "IDictionary").kind(TypeKind::Interface).ifaces(&["System.Collections.ICollection"]),
		nt("System.Collections", "IComparer").kind(TypeKind::Interface),
		nt("System.Collections", "IEqualityComparer").kind(TypeKind::Interface),
		nt("System.Collections", "IDictionaryEnumerator").kind(TypeKind::Interface).ifaces(&["System.Collections.IEnumerator"]),
		nt("System.Collections.Generic", "IEnumerable`1").kind(TypeKind::Interface).generic(1).ifaces(&["System.Collections.IEnumerable"]).m("virtual GetEnumerator()", |_, _, _| ok_null()),
		nt("System.Collections.Generic", "IEnumerator`1").kind(TypeKind::Interface).generic(1).ifaces(&["System.Collections.IEnumerator", "System.IDisposable"]).m("virtual get_Current()", |_, _, _| ok_null()),
		nt("System.Collections.Generic", "ICollection`1").kind(TypeKind::Interface).generic(1).ifaces(&[ie_t]),
		nt("System.Collections.Generic", "IList`1").kind(TypeKind::Interface).generic(1).ifaces(&["System.Collections.Generic.ICollection`1<!0>"]),
		nt("System.Collections.Generic", "IReadOnlyCollection`1").kind(TypeKind::Interface).generic(1).ifaces(&[ie_t]),
		nt("System.Collections.Generic", "IReadOnlyList`1").kind(TypeKind::Interface).generic(1).ifaces(&["System.Collections.Generic.IReadOnlyCollection`1<!0>"]),
		nt("System.Collections.Generic", "IDictionary`2").kind(TypeKind::Interface).generic(2).ifaces(&["System.Collections.Generic.ICollection`1<System.Collections.Generic.KeyValuePair`2<!0,!1>>"]),
		nt("System.Collections.Generic", "IReadOnlyDictionary`2").kind(TypeKind::Interface).generic(2),
		nt("System.Collections.Generic", "ISet`1").kind(TypeKind::Interface).generic(1).ifaces(&["System.Collections.Generic.ICollection`1<!0>"]),
		nt("System.Collections.Generic", "IComparer`1").kind(TypeKind::Interface).generic(1),
		nt("System.Collections.Generic", "IEqualityComparer`1").kind(TypeKind::Interface).generic(1),
		nt("System.Linq", "IOrderedEnumerable`1").kind(TypeKind::Interface).generic(1).ifaces(&[ie_t]),
		nt("System.Linq", "IGrouping`2").kind(TypeKind::Interface).generic(2).ifaces(&["System.Collections.Generic.IEnumerable`1<!1>"]),
		nt("System.Collections.Generic", "List`1").generic(1).ifaces(&["System.Collections.Generic.IList`1<!0>", "System.Collections.Generic.IReadOnlyList`1<!0>", "System.Collections.IList"]).methods(list_ops(true)),
		enumerator_type("System.Collections.Generic", "List`1+Enumerator", 1, true, gen_enum),
		nt("System.Collections.ObjectModel", "Collection`1").generic(1).base("System.Collections.Generic.List`1<!0>").ifaces(&["System.Collections.Generic.IList`1<!0>"]),
		nt("System.Collections.ObjectModel", "ReadOnlyCollection`1").generic(1).base("System.Collections.Generic.List`1<!0>").ifaces(&["System.Collections.Generic.IList`1<!0>"]),
		nt("System.Collections.Generic", "Dictionary`2")
			.generic(2)
			.ifaces(&["System.Collections.Generic.IDictionary`2<!0,!1>", "System.Collections.IDictionary", "System.Collections.Generic.IEnumerable`1<System.Collections.Generic.KeyValuePair`2<!0,!1>>"])
			.methods(dict_ops(true)),
		enumerator_type("System.Collections.Generic", "Dictionary`2+Enumerator", 2, true, "System.Collections.Generic.IEnumerator`1<System.Collections.Generic.KeyValuePair`2<!0,!1>>"),
		nt("System.Collections.Generic", "Dictionary`2+KeyCollection").generic(2).ifaces(&["System.Collections.Generic.ICollection`1<!0>"]).methods(kv_collection_methods(true)),
		nt("System.Collections.Generic", "Dictionary`2+ValueCollection").generic(2).ifaces(&["System.Collections.Generic.ICollection`1<!1>"]).methods(kv_collection_methods(false)),
		nt("System.Collections.Generic", "SortedDictionary`2").generic(2).base("System.Collections.Generic.Dictionary`2<!0,!1>"),
		nt("System.Collections.Generic", "KeyValuePair`2")
			.kind(TypeKind::ValueType)
			.generic(2)
			.field("key", "!0", false, NInit::Default)
			.field("value", "!1", false, NInit::Default)
			.m(".ctor(!0,!1)", |rt, a, _| {
				let s = rt.val(a[0]);
				rt.field_set(s, 0, a[1]);
				rt.field_set(s, 1, a[2]);
				ok_null()
			})
			.m("get_Key()", |rt, a, _| {
				let s = rt.val(a[0]);
				Ok(rt.field_get(s, 0))
			})
			.m("get_Value()", |rt, a, _| {
				let s = rt.val(a[0]);
				Ok(rt.field_get(s, 1))
			})
			.m("virtual ToString()", |rt, a, _| {
				let s = rt.val(a[0]);
				let ta = rt.t(rt.type_of(s).unwrap()).type_args.clone();
				let (k, v) = (rt.field_get(s, 0), rt.field_get(s, 1));
				let mut out = s16("[");
				out.extend(rt.to_str(k, ta.first().copied())?);
				out.extend(s16(", "));
				out.extend(rt.to_str(v, ta.get(1).copied())?);
				out.extend(s16("]"));
				ret_str(rt, out)
			}),
		nt("System.Collections.Generic", "HashSet`1").generic(1).ifaces(&["System.Collections.Generic.ISet`1<!0>"]).methods(hash_set_ops()),
		enumerator_type("System.Collections.Generic", "HashSet`1+Enumerator", 1, true, gen_enum),
		nt("System.Collections.Generic", "Queue`1").generic(1).ifaces(&[ie_t, "System.Collections.ICollection"]).methods(queue_ops(true, false)),
		enumerator_type("System.Collections.Generic", "Queue`1+Enumerator", 1, true, gen_enum),
		nt("System.Collections.Generic", "Stack`1").generic(1).ifaces(&[ie_t, "System.Collections.ICollection"]).methods(queue_ops(true, true)),
		enumerator_type("System.Collections.Generic", "Stack`1+Enumerator", 1, true, gen_enum),
		nt("System.Collections.Generic", "LinkedList`1").generic(1).base("System.Collections.Generic.List`1<!0>").lenient(),
		nt("System.Collections", "ArrayList").ifaces(&["System.Collections.IList", "System.ICloneable"]).methods(list_ops(false)),
		nt("System.Collections", "Queue").ifaces(&["System.Collections.ICollection"]).methods(queue_ops(false, false)),
		nt("System.Collections", "Stack").ifaces(&["System.Collections.ICollection"]).methods(queue_ops(false, true)),
		nt("System.Collections", "Hashtable").ifaces(&["System.Collections.IDictionary", "System.ICloneable"]).methods(dict_ops(false)),
		enumerator_type("System.Collections", "HashtableEnumerator", 0, false, "System.Collections.IDictionaryEnumerator"),
		nt("System.Collections", "DictionaryEntry")
			.kind(TypeKind::ValueType)
			.field("_key", "object", false, NInit::Default)
			.field("_value", "object", false, NInit::Default)
			.m(".ctor(object,object)", |rt, a, _| {
				let s = rt.val(a[0]);
				rt.field_set(s, 0, a[1]);
				rt.field_set(s, 1, a[2]);
				ok_null()
			})
			.m("get_Key()", |rt, a, _| {
				let s = rt.val(a[0]);
				Ok(rt.field_get(s, 0))
			})
			.m("get_Value()", |rt, a, _| {
				let s = rt.val(a[0]);
				Ok(rt.field_get(s, 1))
			}),
		comparer_methods(nt("System.Collections.Generic", "Comparer`1").generic(1).ifaces(&["System.Collections.Generic.IComparer`1<!0>", "System.Collections.IComparer"]))
			.m(".ctor()", |_, _, _| ok_null())
			.m("static get_Default()", |rt, _, m| {
				let args = rt.t(rt.m(m).decl).type_args.clone();
				comparer_object(rt, "System.Collections.Generic.Comparer`1", &args, Host::None)
			}),
		comparer_methods(nt("System.Collections.Generic", "EqualityComparer`1").generic(1).ifaces(&["System.Collections.Generic.IEqualityComparer`1<!0>", "System.Collections.IEqualityComparer"]))
			.m(".ctor()", |_, _, _| ok_null())
			.m("static get_Default()", |rt, _, m| {
				let args = rt.t(rt.m(m).decl).type_args.clone();
				comparer_object(rt, "System.Collections.Generic.EqualityComparer`1", &args, Host::None)
			}),
		comparer_methods(nt("System", "StringComparer").ifaces(&["System.Collections.Generic.IComparer`1<string>", "System.Collections.Generic.IEqualityComparer`1<string>", "System.Collections.IComparer", "System.Collections.IEqualityComparer"]))
			.m("virtual Compare(string,string)", |rt, a, _| {
				let m = string_mode(rt, a[0]).unwrap_or(0);
				ok_i(string_compare(rt.str_of(a[1]), rt.str_of(a[2]), m))
			})
			.m("virtual Equals(string,string)", |rt, a, _| {
				let m = string_mode(rt, a[0]).unwrap_or(0);
				ok_b(string_compare(rt.str_of(a[1]), rt.str_of(a[2]), m) == 0)
			})
			.m("static get_Ordinal()", |rt, _, _| comparer_object(rt, "System.StringComparer", &[], Host::Comparer(Some(4))))
			.m("static get_OrdinalIgnoreCase()", |rt, _, _| comparer_object(rt, "System.StringComparer", &[], Host::Comparer(Some(5))))
			.m("static get_CurrentCulture()", |rt, _, _| comparer_object(rt, "System.StringComparer", &[], Host::Comparer(Some(0))))
			.m("static get_CurrentCultureIgnoreCase()", |rt, _, _| comparer_object(rt, "System.StringComparer", &[], Host::Comparer(Some(1))))
			.m("static get_InvariantCulture()", |rt, _, _| comparer_object(rt, "System.StringComparer", &[], Host::Comparer(Some(2))))
			.m("static get_InvariantCultureIgnoreCase()", |rt, _, _| comparer_object(rt, "System.StringComparer", &[], Host::Comparer(Some(3)))),
		nt("System.Linq", "Enumerable").methods(linq()),
		nt("System.Linq", "Enumerable+Buffer`1").generic(1).base("System.Collections.Generic.List`1<!0>").ifaces(&["System.Linq.IOrderedEnumerable`1<!0>"]),
		nt("System.Linq", "Grouping`2").generic(2).base("System.Collections.Generic.List`1<!1>").ifaces(&["System.Linq.IGrouping`2<!0,!1>"]).m("get_Key()", |rt, a, _| Ok(list_mut(rt, a[0]).key)),
	]
}
