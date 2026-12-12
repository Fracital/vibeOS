// Value helpers the interpreter and the BCL share: strings, managed pointers, struct copies,
// defaults and allocation, boxing, exceptions, delegates and string conversion.

use std::rc::Rc;

use crate::bcl::jsnum::js_num_to_string;
use crate::metadata::table as tb;
use crate::metadata::{col, token};
use crate::runtime::*;
use crate::types::*;
use crate::value::*;

pub fn utf16(s: &str) -> Vec<u16> {
	s.encode_utf16().collect()
}

pub fn lossy(s: &[u16]) -> String {
	String::from_utf16_lossy(s)
}

impl Runtime {
	// ---------------------------------------------------------------- strings

	pub fn new_string(&mut self, s: &[u16]) -> Value {
		Value::Obj(self.heap.alloc(HeapObj::Str(s.into())))
	}

	pub fn new_str(&mut self, s: &str) -> Value {
		let v = utf16(s);
		self.new_string(&v)
	}

	pub fn new_string_vec(&mut self, s: Vec<u16>) -> Value {
		Value::Obj(self.heap.alloc(HeapObj::Str(s.into_boxed_slice())))
	}

	// interned literal (ldstr): the same object for equal contents
	pub fn intern(&mut self, s: &[u16]) -> ObjId {
		if let Some(&o) = self.interned.get(s) {
			return o;
		}
		let o = self.heap.alloc(HeapObj::Str(s.into()));
		self.interned.insert(s.to_vec(), o);
		o
	}

	#[inline]
	pub fn str_of(&self, v: Value) -> Option<&[u16]> {
		match v {
			Value::Obj(o) => match self.heap.get(o) {
				HeapObj::Str(s) => Some(s),
				_ => None,
			},
			_ => None,
		}
	}

	pub fn is_string(&self, v: Value) -> bool {
		self.str_of(v).is_some()
	}

	pub fn string(&self, v: Value) -> String {
		self.str_of(v).map(lossy).unwrap_or_default()
	}

	pub fn is_struct(&self, v: Value) -> bool {
		matches!(v, Value::Obj(o) if matches!(self.heap.get(o), HeapObj::Struct { .. }))
	}

	pub fn is_boxed(&self, v: Value) -> bool {
		matches!(v, Value::Obj(o) if matches!(self.heap.get(o), HeapObj::Boxed { .. }))
	}

	pub fn is_object(&self, v: Value) -> bool {
		matches!(v, Value::Obj(o) if matches!(self.heap.get(o), HeapObj::Object { .. }))
	}

	pub fn is_array(&self, v: Value) -> bool {
		matches!(v, Value::Obj(o) if matches!(self.heap.get(o), HeapObj::Array(_)))
	}

	pub fn boxed_parts(&self, v: Value) -> Option<(TypeId, Value)> {
		match v {
			Value::Obj(o) => match self.heap.get(o) {
				HeapObj::Boxed { ty, v } => Some((*ty, *v)),
				_ => None,
			},
			_ => None,
		}
	}

	// --------------------------------------------------------------- pointers

	#[inline]
	pub fn load(&self, p: Ptr) -> Value {
		match p {
			Ptr::Stack(i) => self.stack.get(i as usize).copied().unwrap_or(Value::Null),
			Ptr::Field(o, s) => match self.heap.get(o) {
				HeapObj::Object { f, .. } | HeapObj::Struct { f, .. } => f.get(s as usize).copied().unwrap_or(Value::Null),
				_ => Value::Null,
			},
			Ptr::Static(t, s) => self.t(t).statics.get(s as usize).copied().unwrap_or(Value::Null),
			Ptr::Elem(a, i) => match self.heap.get(a) {
				HeapObj::Array(a) if (i as usize) < a.data.len() => a.data.get(i as usize),
				_ => Value::Null,
			},
			Ptr::Box(o) => match self.heap.get(o) {
				HeapObj::Boxed { v, .. } | HeapObj::Cell(v) => *v,
				_ => Value::Null,
			},
		}
	}

	#[inline]
	pub fn store(&mut self, p: Ptr, v: Value) {
		match p {
			Ptr::Stack(i) => {
				if let Some(s) = self.stack.get_mut(i as usize) {
					*s = v;
				}
			}
			Ptr::Field(o, s) => {
				if let HeapObj::Object { f, .. } | HeapObj::Struct { f, .. } = self.heap.get_mut(o) {
					if let Some(x) = f.get_mut(s as usize) {
						*x = v;
					}
				}
			}
			Ptr::Static(t, s) => {
				if let Some(x) = self.tm(t).statics.get_mut(s as usize) {
					*x = v;
				}
			}
			Ptr::Elem(a, i) => {
				if let HeapObj::Array(a) = self.heap.get_mut(a) {
					if (i as usize) < a.data.len() {
						a.data.set(i as usize, v);
					}
				}
			}
			Ptr::Box(o) => {
				if let HeapObj::Boxed { v: x, .. } | HeapObj::Cell(x) = self.heap.get_mut(o) {
					*x = v;
				}
			}
		}
	}

	// dereferences a managed pointer or box to the underlying value (value-type `this`)
	pub fn val(&self, v: Value) -> Value {
		let v = match v {
			Value::Ptr(p) => self.load(p),
			x => x,
		};
		match self.boxed_parts(v) {
			Some((_, inner)) => inner,
			None => v,
		}
	}

	pub fn deref(&self, v: Value) -> Value {
		match v {
			Value::Ptr(p) => self.load(p),
			x => x,
		}
	}

	pub fn fields_of(&self, v: Value) -> Option<&[Value]> {
		match v {
			Value::Obj(o) => match self.heap.get(o) {
				HeapObj::Object { f, .. } | HeapObj::Struct { f, .. } => Some(f),
				_ => None,
			},
			_ => None,
		}
	}

	pub fn field_get(&self, v: Value, i: usize) -> Value {
		self.fields_of(v).and_then(|f| f.get(i).copied()).unwrap_or(Value::Null)
	}

	pub fn field_set(&mut self, v: Value, i: usize, x: Value) {
		if let Value::Obj(o) = v {
			if let HeapObj::Object { f, .. } | HeapObj::Struct { f, .. } = self.heap.get_mut(o) {
				if let Some(s) = f.get_mut(i) {
					*s = x;
				}
			}
		}
	}

	pub fn host(&self, v: Value) -> Option<&Host> {
		match v {
			Value::Obj(o) => match self.heap.get(o) {
				HeapObj::Object { h, .. } | HeapObj::Struct { h, .. } => Some(h),
				_ => None,
			},
			_ => None,
		}
	}

	pub fn host_mut(&mut self, v: Value) -> Option<&mut Host> {
		match v {
			Value::Obj(o) => match self.heap.get_mut(o) {
				HeapObj::Object { h, .. } | HeapObj::Struct { h, .. } => Some(h),
				_ => None,
			},
			_ => None,
		}
	}

	pub fn set_host(&mut self, v: Value, nh: Host) {
		if let Some(h) = self.host_mut(v) {
			*h = nh;
		}
	}

	// deep copy of a struct cell (nested struct fields are copied too)
	pub fn clone_struct(&mut self, id: ObjId) -> ObjId {
		let (ty, f, h) = match self.heap.get(id) {
			HeapObj::Struct { ty, f, h } => (*ty, f.clone(), h.clone_host()),
			_ => return id,
		};
		let mut f = f;
		for x in f.iter_mut() {
			if let Value::Obj(o) = *x {
				if matches!(self.heap.get(o), HeapObj::Struct { .. }) {
					*x = Value::Obj(self.clone_struct(o));
				}
			}
		}
		self.heap.alloc(HeapObj::Struct { ty, f, h })
	}

	// value copy on store: struct cells are copied, everything else is shared
	#[inline]
	pub fn copy_val(&mut self, v: Value) -> Value {
		if let Value::Obj(o) = v {
			if matches!(self.heap.get(o), HeapObj::Struct { .. }) {
				return Value::Obj(self.clone_struct(o));
			}
		}
		v
	}

	// ------------------------------------------------------------ type tests

	pub fn type_of(&self, v: Value) -> Option<TypeId> {
		match v {
			Value::Null => None,
			Value::Obj(o) => Some(match self.heap.get(o) {
				HeapObj::Str(_) => self.wk.string,
				HeapObj::Object { ty, .. } | HeapObj::Struct { ty, .. } | HeapObj::Boxed { ty, .. } => *ty,
				HeapObj::Array(a) => a.ty,
				_ => self.wk.object,
			}),
			Value::I4(_) | Value::F(_) => Some(self.wk.int32),
			Value::I8(_) => Some(self.wk.int64),
			_ => Some(self.wk.object),
		}
	}

	// --------------------------------------------------------------- values

	pub fn default_value(&mut self, t: TypeId) -> Value {
		let td = self.t(t);
		if let Some(p) = td.prim {
			return match p {
				Prim::I8 | Prim::U8 => Value::I8(0),
				Prim::R4 | Prim::R8 => Value::F(0.0),
				_ => Value::I4(0),
			};
		}
		match td.kind {
			TypeKind::Enum => {
				let u = td.enum_underlying.and_then(|u| self.t(u).prim);
				if matches!(u, Some(Prim::I8 | Prim::U8)) { Value::I8(0) } else { Value::I4(0) }
			}
			TypeKind::ValueType => Value::Obj(self.new_struct(t)),
			_ => Value::Null,
		}
	}

	fn template(&mut self, t: TypeId) -> Rc<(Vec<Value>, Vec<(u32, TypeId)>)> {
		if let Some(tp) = &self.t(t).obj_template {
			return tp.clone();
		}
		self.ensure_loaded(t);
		let n = self.t(t).instance_slots as usize;
		let mut vals = vec![Value::Null; n];
		let mut nested = Vec::new();
		let mut cur = Some(t);
		while let Some(b) = cur {
			self.ensure_loaded(b);
			for f in self.t(b).fields.clone() {
				if self.f(f).is_static() {
					continue;
				}
				let slot = self.f(f).slot;
				let ft = self.field_type(f);
				if (slot as usize) >= n {
					continue;
				}
				if ft == t {
					continue;
				}
				if self.t(ft).kind == TypeKind::ValueType && self.t(ft).prim.is_none() {
					nested.push((slot, ft));
				} else {
					vals[slot as usize] = self.default_value(ft);
				}
			}
			cur = self.t(b).base;
		}
		let tp = Rc::new((vals, nested));
		self.tm(t).obj_template = Some(tp.clone());
		tp
	}

	pub fn new_struct(&mut self, t: TypeId) -> ObjId {
		let tp = self.template(t);
		let mut f = tp.0.clone().into_boxed_slice();
		for &(slot, ft) in &tp.1 {
			f[slot as usize] = Value::Obj(self.new_struct(ft));
		}
		self.heap.alloc(HeapObj::Struct { ty: t, f, h: Host::None })
	}

	pub fn new_object(&mut self, t: TypeId) -> ObjId {
		let tp = self.template(t);
		let mut f = tp.0.clone().into_boxed_slice();
		for &(slot, ft) in &tp.1 {
			f[slot as usize] = Value::Obj(self.new_struct(ft));
		}
		self.heap.alloc(HeapObj::Object { ty: t, f, h: Host::None })
	}

	pub fn new_object_with(&mut self, t: TypeId, h: Host) -> Value {
		let o = self.new_object(t);
		if let HeapObj::Object { h: hh, .. } = self.heap.get_mut(o) {
			*hh = h;
		}
		Value::Obj(o)
	}

	pub fn new_struct_with(&mut self, t: TypeId, h: Host) -> Value {
		let o = self.new_struct(t);
		if let HeapObj::Struct { h: hh, .. } = self.heap.get_mut(o) {
			*hh = h;
		}
		Value::Obj(o)
	}

	pub fn elem_prim(&self, elem: TypeId) -> Option<Prim> {
		let e = self.t(elem);
		e.prim.or_else(|| if e.kind == TypeKind::Enum { e.enum_underlying.and_then(|u| self.t(u).prim) } else { None })
	}

	pub fn array_store(&mut self, elem: TypeId, n: usize) -> ArrayData {
		match self.elem_prim(elem) {
			Some(Prim::Bool | Prim::U1) => ArrayData::U8(vec![0; n]),
			Some(Prim::I1) => ArrayData::I8(vec![0; n]),
			Some(Prim::I2) => ArrayData::I16(vec![0; n]),
			Some(Prim::U2 | Prim::Char) => ArrayData::U16(vec![0; n]),
			Some(Prim::I4 | Prim::U4 | Prim::I | Prim::U) => ArrayData::I32(vec![0; n]),
			Some(Prim::R4) => ArrayData::F32(vec![0.0; n]),
			Some(Prim::R8) => ArrayData::F64(vec![0.0; n]),
			Some(Prim::I8 | Prim::U8) => ArrayData::I64(vec![0; n]),
			None => {
				let mut v = vec![Value::Null; n];
				if self.t(elem).kind == TypeKind::ValueType {
					for x in v.iter_mut() {
						*x = Value::Obj(self.new_struct(elem));
					}
				}
				ArrayData::Ref(v)
			}
		}
	}

	pub fn new_array(&mut self, elem: TypeId, n: i64) -> Result<Value, Throw> {
		if n < 0 {
			return Err(self.exception("System.OverflowException", Some("Arithmetic operation resulted in an overflow.")));
		}
		let ty = self.array_of(elem, 1);
		let data = self.array_store(elem, n as usize);
		Ok(Value::Obj(self.heap.alloc(HeapObj::Array(Box::new(ArrayObj { ty, elem, data, rank: 1, lengths: vec![n as i32], lower: vec![0] })))))
	}

	pub fn new_multi_array(&mut self, elem: TypeId, lengths: Vec<i32>, lower: Option<Vec<i32>>) -> Value {
		let total: i64 = lengths.iter().map(|&x| x.max(0) as i64).product();
		let rank = lengths.len() as u32;
		let ty = self.array_of(elem, rank);
		let data = self.array_store(elem, total as usize);
		let lower = lower.unwrap_or_else(|| vec![0; rank as usize]);
		Value::Obj(self.heap.alloc(HeapObj::Array(Box::new(ArrayObj { ty, elem, data, rank, lengths, lower }))))
	}

	pub fn array_from(&mut self, elem: TypeId, items: &[Value]) -> Value {
		let a = self.new_array(elem, items.len() as i64).unwrap_or(Value::Null);
		if let Value::Obj(o) = a {
			if let HeapObj::Array(arr) = self.heap.get_mut(o) {
				for (i, &x) in items.iter().enumerate() {
					arr.data.set(i, x);
				}
			}
		}
		a
	}

	pub fn string_array(&mut self, items: &[String]) -> Value {
		let vals: Vec<Value> = items.iter().map(|s| self.new_str(s)).collect();
		let t = self.wk.string;
		self.array_from(t, &vals)
	}

	pub fn arr(&self, v: Value) -> Option<&ArrayObj> {
		match v {
			Value::Obj(o) => match self.heap.get(o) {
				HeapObj::Array(a) => Some(a),
				_ => None,
			},
			_ => None,
		}
	}

	pub fn arr_mut(&mut self, v: Value) -> Option<&mut ArrayObj> {
		match v {
			Value::Obj(o) => match self.heap.get_mut(o) {
				HeapObj::Array(a) => Some(a),
				_ => None,
			},
			_ => None,
		}
	}

	pub fn array_items(&self, v: Value) -> Vec<Value> {
		match self.arr(v) {
			Some(a) => (0..a.data.len()).map(|i| a.data.get(i)).collect(),
			None => Vec::new(),
		}
	}

	pub fn box_(&mut self, v: Value, t: TypeId) -> Value {
		if !self.t(t).is_value_type() {
			return v;
		}
		if self.is_nullable(t) {
			let has = self.field_get(v, 0);
			if v.is_null() || !has.truthy() {
				return Value::Null;
			}
			let inner = self.field_get(v, 1);
			let a = self.t(t).type_args[0];
			return self.box_(inner, a);
		}
		let inner = self.copy_val(v);
		Value::Obj(self.heap.alloc(HeapObj::Boxed { ty: t, v: inner }))
	}

	fn same_underlying(&self, a: TypeId, b: TypeId) -> bool {
		let pa = self.elem_prim(a);
		let pb = self.elem_prim(b);
		pa.is_some() && pa == pb
	}

	pub fn unbox_value(&mut self, v: Value, t: TypeId) -> Result<Value, Throw> {
		if self.is_nullable(t) {
			let s = self.new_struct(t);
			if !v.is_null() {
				let inner = match self.boxed_parts(v) {
					Some((_, x)) => self.copy_val(x),
					None => v,
				};
				self.field_set(Value::Obj(s), 0, Value::I4(1));
				self.field_set(Value::Obj(s), 1, inner);
			}
			return Ok(Value::Obj(s));
		}
		if !self.t(t).is_value_type() {
			if !v.is_null() && !self.is_instance(v, t) {
				return Err(self.invalid_cast(v, t));
			}
			return Ok(v);
		}
		if v.is_null() {
			return Err(self.nre());
		}
		if let Some((bt, inner)) = self.boxed_parts(v) {
			if bt != t && !self.same_underlying(bt, t) {
				return Err(self.invalid_cast(v, t));
			}
			return Ok(self.copy_val(inner));
		}
		// unbox.any of a reference that is not a box (a string, an object, an array) is an
		// invalid cast (ECMA-335 III.4.33); raw numbers produced by natives pass through
		if let Value::Obj(o) = v {
			if matches!(self.heap.get(o), HeapObj::Str(_) | HeapObj::Object { .. } | HeapObj::Array(_)) {
				return Err(self.invalid_cast(v, t));
			}
		}
		Ok(self.copy_val(v))
	}

	pub fn unbox_ref(&mut self, v: Value, t: TypeId) -> Result<Value, Throw> {
		if v.is_null() {
			return Err(self.nre());
		}
		if let Some((bt, _)) = self.boxed_parts(v) {
			if bt != t && !self.same_underlying(bt, t) && !self.is_nullable(t) {
				return Err(self.invalid_cast(v, t));
			}
			return Ok(Value::Ptr(Ptr::Box(v.obj().unwrap())));
		}
		Ok(Value::Ptr(Ptr::Box(self.heap.alloc(HeapObj::Cell(v)))))
	}

	pub fn invalid_cast(&mut self, v: Value, t: TypeId) -> Throw {
		let from = self.type_of(v).map(|x| self.full_name(x)).unwrap_or_else(|| "null".into());
		let to = self.full_name(t);
		self.exception("System.InvalidCastException", Some(&format!("Unable to cast object of type '{from}' to type '{to}'.")))
	}

	pub fn nre(&mut self) -> Throw {
		self.exception("System.NullReferenceException", Some("Object reference not set to an instance of an object."))
	}

	pub fn hash_of(&mut self, o: ObjId) -> i32 {
		if let Some(&h) = self.hash_ids.get(&o) {
			return h;
		}
		let h = self.next_hash_code();
		self.hash_ids.insert(o, h);
		h
	}

	// ------------------------------------------------------------ exceptions

	pub fn exception(&mut self, type_name: &str, message: Option<&str>) -> Throw {
		let msg = message.map(|m| self.new_str(m));
		self.exception_v(type_name, msg, Value::Null)
	}

	pub fn exception_v(&mut self, type_name: &str, message: Option<Value>, inner: Value) -> Throw {
		let t = match self.native_type(type_name) {
			Some(t) => t,
			None => match self.find_type(type_name) {
				Some(t) => t,
				None => self.wk.exception,
			},
		};
		let o = self.new_object(t);
		let st = self.ex_state(o);
		if let Some(m) = message {
			st.message = m;
		}
		st.inner = inner;
		Throw::Ex(o)
	}

	pub fn ex_state(&mut self, o: ObjId) -> &mut ExState {
		let h = match self.heap.get_mut(o) {
			HeapObj::Object { h, .. } | HeapObj::Struct { h, .. } => h,
			_ => panic!("exception state on a non-object"),
		};
		if !matches!(h, Host::Ex(_)) {
			*h = Host::Ex(Box::default());
		}
		match h {
			Host::Ex(e) => e,
			_ => unreachable!(),
		}
	}

	pub fn is_plain_object(&self, o: ObjId) -> bool {
		matches!(self.heap.get(o), HeapObj::Object { .. } | HeapObj::Struct { .. })
	}

	pub fn exception_message(&mut self, o: ObjId) -> Vec<u16> {
		if self.is_plain_object(o) {
			let m = self.ex_state(o).message;
			if let Some(s) = self.str_of(m) {
				return s.to_vec();
			}
		}
		let t = self.type_of(Value::Obj(o)).unwrap_or(self.wk.object);
		utf16(&format!("Exception of type '{}' was thrown.", self.full_name(t)))
	}

	// ------------------------------------------------------------- delegates

	pub fn init_delegate(&mut self, d: Value, target: Value, f: Value) {
		let method = match f {
			Value::Fn(m) => m,
			_ => return,
		};
		self.set_host(d, Host::Delegate(Box::new(DelegateState { target, method, list: None })));
	}

	pub fn make_delegate(&mut self, t: TypeId, target: Value, m: MethodId) -> Value {
		self.new_object_with(t, Host::Delegate(Box::new(DelegateState { target, method: m, list: None })))
	}

	// a delegate whose body is Rust (for BCL callbacks such as Comparison<T>)
	pub fn make_native_delegate(&mut self, t: TypeId, f: NativeFn) -> Value {
		let mut m = MethodData::new(t, Rc::from("Invoke"), 0x16, 0, 0, None);
		m.native = Some(f);
		m.has_this = false;
		let id = self.add_method(m, None);
		self.make_delegate(t, Value::Null, id)
	}

	pub fn delegate_entries(&self, d: Value) -> Vec<(Value, MethodId)> {
		match self.host(d) {
			Some(Host::Delegate(st)) => match &st.list {
				Some(l) => l.clone(),
				None => vec![(st.target, st.method)],
			},
			_ => Vec::new(),
		}
	}

	pub fn combine_delegates(&mut self, a: Value, b: Value) -> Value {
		if a.is_null() {
			return b;
		}
		if b.is_null() {
			return a;
		}
		let t = self.type_of(a).unwrap();
		let mut list = self.delegate_entries(a);
		list.extend(self.delegate_entries(b));
		let (target, method) = *list.last().unwrap();
		self.new_object_with(t, Host::Delegate(Box::new(DelegateState { target, method, list: Some(list) })))
	}

	pub fn remove_delegate(&mut self, a: Value, b: Value) -> Value {
		if a.is_null() || b.is_null() {
			return a;
		}
		let la = self.delegate_entries(a);
		let lb = self.delegate_entries(b);
		if lb.len() > la.len() {
			return a;
		}
		let mut i = la.len() as isize - lb.len() as isize;
		while i >= 0 {
			let iu = i as usize;
			let matched = (0..lb.len()).all(|j| la[iu + j].0 == lb[j].0 && self.m(la[iu + j].1).def == self.m(lb[j].1).def);
			if matched {
				let mut rest: Vec<(Value, MethodId)> = la[..iu].to_vec();
				rest.extend_from_slice(&la[iu + lb.len()..]);
				if rest.is_empty() {
					return Value::Null;
				}
				let t = self.type_of(a).unwrap();
				let (target, method) = *rest.last().unwrap();
				let list = if rest.len() > 1 { Some(rest) } else { None };
				return self.new_object_with(t, Host::Delegate(Box::new(DelegateState { target, method, list })));
			}
			i -= 1;
		}
		a
	}

	// receiver for an instance call on a delegate target: value types get a pointer to the box
	pub fn delegate_target(&mut self, m: MethodId, target: Value) -> (MethodId, Value) {
		let mut m = m;
		let mut target = target;
		if self.m(m).is_virtual() && !target.is_null() {
			if let Some(tt) = self.type_of(target) {
				m = self.resolve_virtual(tt, m);
			}
		}
		let decl = self.m(m).decl;
		if self.t(decl).is_value_type() && !matches!(target, Value::Ptr(_)) {
			target = if self.is_boxed(target) { Value::Ptr(Ptr::Box(target.obj().unwrap())) } else { Value::Ptr(Ptr::Box(self.heap.alloc(HeapObj::Cell(target)))) };
		}
		(m, target)
	}

	pub fn invoke_delegate(&mut self, d: Value, args: &[Value]) -> NResult {
		if d.is_null() {
			return Err(self.nre());
		}
		let mut result = Value::Null;
		for (target, m) in self.delegate_entries(d) {
			if self.m(m).is_static() || !self.m(m).has_this {
				result = self.invoke(m, args)?;
			} else {
				let (m2, t2) = self.delegate_target(m, target);
				let mut all = Vec::with_capacity(args.len() + 1);
				all.push(t2);
				all.extend_from_slice(args);
				result = self.invoke(m2, &all)?;
			}
		}
		Ok(result)
	}

	// ----------------------------------------------------------- execution

	pub fn call_virtual(&mut self, obj: Value, name: &str, args: &[Value]) -> NResult {
		let Some(t) = self.type_of(obj) else { return Err(self.nre()) };
		let Some(m) = self.find_virtual_by_name(t, name, args.len() as i32) else {
			let n = self.full_name(t);
			return Err(self.exception("System.MissingMethodException", Some(&format!("{n}.{name}"))));
		};
		let mut slf = obj;
		let decl = self.m(m).decl;
		if self.t(decl).is_value_type() && self.is_boxed(obj) {
			slf = Value::Ptr(Ptr::Box(obj.obj().unwrap()));
		}
		let mut all = Vec::with_capacity(args.len() + 1);
		all.push(slf);
		all.extend_from_slice(args);
		self.invoke(m, &all)
	}

	pub fn find_virtual_by_name(&mut self, t: TypeId, name: &str, argc: i32) -> Option<MethodId> {
		let mut cur = Some(t);
		while let Some(b) = cur {
			for m in self.find_methods(b, name) {
				let md = self.m(m);
				if !md.is_static() && (md.param_count == argc || md.param_count == -1) {
					return Some(m);
				}
			}
			cur = self.base_of(b);
		}
		// explicit interface implementations (C# iterators, IEnumerable<T>.GetEnumerator) are
		// named after the interface; find them through the MethodImpl table
		let mut cur = Some(t);
		while let Some(b) = cur {
			for &(body, decl) in self.method_impls_of(b).iter() {
				let d = self.m(decl);
				if &*d.name == name && (d.param_count == argc || argc == -1) {
					return Some(body);
				}
			}
			cur = self.base_of(b);
		}
		None
	}

	pub fn is_native_decl(&self, m: MethodId) -> bool {
		self.t(self.m(m).decl).native.is_some()
	}

	// JS String(v) of a value returned to TypeScript code
	pub fn js_string(&self, v: Value) -> Vec<u16> {
		match v {
			Value::Null => utf16("null"),
			Value::I4(x) => utf16(&x.to_string()),
			Value::I8(x) => utf16(&x.to_string()),
			Value::F(x) => utf16(&js_num_to_string(x)),
			_ => match self.str_of(v) {
				Some(s) => s.to_vec(),
				None => utf16("[object Object]"),
			},
		}
	}

	// String conversion used by Console.WriteLine(object), String.Concat(object) and friends
	pub fn to_str(&mut self, v: Value, declared: Option<TypeId>) -> Result<Vec<u16>, Throw> {
		if v.is_null() {
			return Ok(Vec::new());
		}
		if let Some(s) = self.str_of(v) {
			return Ok(s.to_vec());
		}
		let boxed = self.is_boxed(v);
		if let Some(d) = declared {
			if !boxed {
				if let Some(p) = self.t(d).prim {
					return Ok(self.prim_to_string(v, p));
				}
				if self.t(d).kind == TypeKind::Enum {
					return Ok(utf16(&self.enum_to_string(d, v)));
				}
			}
		}
		match v {
			Value::I4(_) | Value::F(_) | Value::I8(_) => return Ok(self.js_string(v)),
			_ => {}
		}
		if let Some((t, inner)) = self.boxed_parts(v) {
			let ov = self.find_virtual_by_name(t, "ToString", 0);
			if let Some(ov) = ov {
				if !self.is_native_decl(ov) {
					let r = self.invoke(ov, &[Value::Ptr(Ptr::Box(v.obj().unwrap()))])?;
					return Ok(self.js_string(r));
				}
			}
			// enums first: their prim is the underlying type, and printing the number for a
			// boxed enum (as the TS engine does) differs from Enum.ToString
			if self.t(t).kind == TypeKind::Enum {
				return Ok(utf16(&self.enum_to_string(t, inner)));
			}
			if let Some(p) = self.t(t).prim {
				return Ok(self.prim_to_string(inner, p));
			}
		}
		let is_struct = self.is_struct(v);
		if let Some(d) = declared {
			if self.t(d).kind == TypeKind::ValueType && is_struct {
				let st = self.type_of(v).unwrap();
				if let Some(ov) = self.find_virtual_by_name(st, "ToString", 0) {
					let cell = self.heap.alloc(HeapObj::Cell(v));
					let r = self.invoke(ov, &[Value::Ptr(Ptr::Box(cell))])?;
					return Ok(self.js_string(r));
				}
			}
		}
		let target = if is_struct {
			let t = self.type_of(v).unwrap();
			self.box_(v, t)
		} else {
			v
		};
		let r = self.call_virtual(target, "ToString", &[])?;
		if r.is_null() {
			return Ok(Vec::new());
		}
		Ok(self.js_string(r))
	}

	pub fn prim_to_string(&self, v: Value, p: Prim) -> Vec<u16> {
		match p {
			Prim::Bool => utf16(if v.truthy() { "True" } else { "False" }),
			Prim::Char => vec![v.i4() as u16],
			Prim::U4 | Prim::U => utf16(&(v.i4() as u32).to_string()),
			Prim::U8 => utf16(&(v.i8() as u64).to_string()),
			_ => self.js_string(v),
		}
	}

	pub fn enum_consts(&mut self, t: TypeId) -> Vec<(Rc<str>, Value)> {
		self.ensure_loaded(t);
		let native = self.t(t).native.is_some();
		let mut out = Vec::new();
		for &f in &self.t(t).fields {
			let fd = self.f(f);
			if let Some(c) = fd.constant {
				if fd.is_literal() || (fd.is_static() && native) {
					out.push((fd.name.clone(), c));
				}
			}
		}
		out
	}

	pub fn enum_to_string(&mut self, t: TypeId, v: Value) -> String {
		let consts = self.enum_consts(t);
		let is_big = matches!(v, Value::I8(_));
		let num = |x: Value| -> f64 {
			match x {
				Value::I8(i) => i as f64,
				other => other.f(),
			}
		};
		for (n, c) in &consts {
			if num(*c) == num(v) {
				return n.to_string();
			}
		}
		let flags = match &self.t(t).native {
			Some(d) => d.flags_enum,
			None => self.has_flags_attribute(t),
		};
		if flags && !is_big && v.i4() != 0 {
			let mut names: Vec<Rc<str>> = Vec::new();
			let mut rest = v.i4();
			let mut sorted = consts.clone();
			sorted.sort_by(|a, b| num(b.1).partial_cmp(&num(a.1)).unwrap_or(std::cmp::Ordering::Equal));
			for (n, c) in sorted {
				let c = c.i4();
				if c != 0 && rest & c == c {
					names.insert(0, n);
					rest &= !c;
				}
			}
			if rest == 0 && !names.is_empty() {
				return names.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(", ");
			}
		}
		let u = self.t(t).enum_underlying.and_then(|u| self.t(u).prim);
		match v {
			Value::I8(x) => x.to_string(),
			_ if u == Some(Prim::U4) => (v.i4() as u32).to_string(),
			_ => lossy(&self.js_string(v)),
		}
	}

	pub fn has_flags_attribute(&mut self, t: TypeId) -> bool {
		let Some(asm) = self.t(t).assembly else { return false };
		let Some(md) = self.assemblies[asm as usize].md.clone() else { return false };
		let rid = self.t(t).rid;
		for r in md.rows_where(tb::CUSTOM_ATTRIBUTE, col::CA_PARENT, token(tb::TYPE_DEF, rid)) {
			let ty = md.get(tb::CUSTOM_ATTRIBUTE, r, col::CA_TYPE);
			if let Ok(ctor) = self.resolve_method_token(asm, ty, &Ctx::none()) {
				let d = self.m(ctor).decl;
				if self.def_name(d) == "System.FlagsAttribute" {
					return true;
				}
			}
		}
		false
	}

	// System.Type object for a runtime type
	pub fn type_object_of(&mut self, t: TypeId) -> Value {
		if let Some(o) = self.t(t).type_object {
			return Value::Obj(o);
		}
		let rtt = self.ty("System.RuntimeType").unwrap_or(self.wk.object);
		let o = self.new_object_with(rtt, Host::Type(t));
		self.tm(t).type_object = o.obj();
		o
	}

	pub fn type_of_type_object(&self, v: Value) -> Option<TypeId> {
		match self.host(v) {
			Some(Host::Type(t)) => Some(*t),
			_ => None,
		}
	}

	// ------------------------------------------------------------ lenient members

	pub fn lenient_call(&mut self, parent: TypeId, name: &str, args: &[Value], ret: TypeId, has_this: bool) -> NResult {
		if name == ".ctor" {
			return Ok(Value::Null);
		}
		let slf = if has_this { args.first().copied().unwrap_or(Value::Null) } else { Value::Null };
		let holder = self.deref(slf);
		let prop = ["get_", "set_", "add_", "remove_"].iter().find_map(|p| name.strip_prefix(p)).unwrap_or(name).to_string();
		let ret_lenient_class = self.t(ret).kind == TypeKind::Class && self.t(ret).lenient && !self.t(ret).is_delegate;
		if name.starts_with("set_") {
			let v = args.last().copied().unwrap_or(Value::Null);
			self.bag_set(holder, parent, &prop, v);
			return Ok(Value::Null);
		}
		if name.starts_with("get_") {
			if let Some(v) = self.bag_get(holder, parent, &prop) {
				return Ok(v);
			}
			if ret_lenient_class {
				let o = Value::Obj(self.new_object(ret));
				self.bag_set(holder, parent, &prop, o);
				return Ok(o);
			}
			return Ok(self.default_value(ret));
		}
		if name.starts_with("add_") || name.starts_with("remove_") {
			let cur = self.bag_get(holder, parent, &prop).unwrap_or(Value::Null);
			let d = args.last().copied().unwrap_or(Value::Null);
			let nv = if name.starts_with("add_") { self.combine_delegates(cur, d) } else { self.remove_delegate(cur, d) };
			self.bag_set(holder, parent, &prop, nv);
			return Ok(Value::Null);
		}
		if ret_lenient_class && self.def_name(ret) != "System.Void" {
			return Ok(Value::Obj(self.new_object(ret)));
		}
		Ok(self.default_value(ret))
	}

	fn bag_get(&self, holder: Value, parent: TypeId, prop: &str) -> Option<Value> {
		if holder.is_null() {
			return self.t(parent).static_bag.get(prop).copied();
		}
		match self.host(holder) {
			Some(Host::Bag(b)) => b.get(prop).copied(),
			_ => None,
		}
	}

	fn bag_set(&mut self, holder: Value, parent: TypeId, prop: &str, v: Value) {
		if holder.is_null() {
			self.tm(parent).static_bag.insert(prop.to_string(), v);
			return;
		}
		if let Some(h) = self.host_mut(holder) {
			if h.is_none() {
				*h = Host::Bag(Box::default());
			}
			if let Host::Bag(b) = h {
				b.insert(prop.to_string(), v);
			}
		}
	}

	// ---------------------------------------------------------------- GC

	pub fn maybe_collect(&mut self) {
		if self.heap.want_gc && self.native_depth == 0 && self.gc_enabled {
			self.collect_garbage();
		}
	}

	pub fn collect_garbage(&mut self) {
		let mut roots: Vec<ObjId> = Vec::with_capacity(4096);
		for &v in &self.stack {
			push_value(v, &mut roots);
		}
		for &v in &self.temp_roots {
			push_value(v, &mut roots);
		}
		for f in &self.frames {
			f.trace(&mut roots);
		}
		for t in &self.types {
			for &v in &t.statics {
				push_value(v, &mut roots);
			}
			if let Some(o) = t.type_object {
				roots.push(o);
			}
			for &v in t.static_bag.values() {
				push_value(v, &mut roots);
			}
		}
		for f in &self.fields {
			if let Some(c) = f.constant {
				push_value(c, &mut roots);
			}
		}
		for a in &self.assemblies {
			if let Some(o) = a.managed_object {
				roots.push(o);
			}
		}
		roots.extend(self.interned.values().copied());
		self.heap.collect(&roots);
		let heap = &self.heap;
		self.hash_ids.retain(|&id, _| id >= 0x8000_0000 || !matches!(heap.get(id), HeapObj::Free));
	}
}
