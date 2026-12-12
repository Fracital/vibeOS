// Managed values and the object heap.
//
// Stack and storage encoding (32-bit process, as in src/nt/clr/values.ts):
//   int8..int32, uint8..uint32, bool, char, native int, unmanaged pointers: I4 holding the
//     signed 32-bit pattern (unsigned ops reinterpret it)
//   int64 / uint64: I8 holding the signed 64-bit pattern
//   float32 / float64: F (float32 values are rounded on store)
//   reference types (System.String, objects, arrays, boxes): Obj, or Null
//   value types that are not primitives: Obj pointing at a Struct cell that the slot owns;
//     every store copies the cell, like StructValue.clone() in the TS engine
//   managed pointers (&): Ptr
//   method pointers (ldftn): Fn
//
// The heap is an arena of objects addressed by u32 ids with a non-moving mark-sweep
// collector. Collection only runs at interpreter safe points while no native method is on
// the Rust stack, so every live value is reachable from the value stack, statics or the
// runtime's own tables.

use rustc_hash::FxHashMap;

pub type TypeId = u32;
pub type MethodId = u32;
pub type FieldId = u32;
pub type ObjId = u32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ptr {
	// absolute slot of the thread value stack (an argument or a local)
	Stack(u32),
	// instance field slot of an Object or Struct cell
	Field(ObjId, u32),
	Static(TypeId, u32),
	// flat element index of an array
	Elem(ObjId, u32),
	// the value held by a Boxed object or a Cell
	Box(ObjId),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Value {
	Null,
	I4(i32),
	I8(i64),
	F(f64),
	Obj(ObjId),
	Ptr(Ptr),
	Fn(MethodId),
}

impl Default for Value {
	fn default() -> Self {
		Value::Null
	}
}

impl Value {
	#[inline]
	pub fn i4(self) -> i32 {
		match self {
			Value::I4(v) => v,
			Value::I8(v) => v as i32,
			Value::F(v) => js_to_int32(v),
			_ => 0,
		}
	}

	#[inline]
	pub fn i8(self) -> i64 {
		match self {
			Value::I8(v) => v,
			Value::I4(v) => v as i64,
			Value::F(v) => {
				if v.is_finite() {
					v.trunc() as i64
				} else {
					0
				}
			}
			_ => 0,
		}
	}

	#[inline]
	pub fn f(self) -> f64 {
		match self {
			Value::F(v) => v,
			Value::I4(v) => v as f64,
			Value::I8(v) => v as f64,
			Value::Null => 0.0,
			_ => f64::NAN,
		}
	}

	#[inline]
	pub fn is_null(self) -> bool {
		matches!(self, Value::Null)
	}

	#[inline]
	pub fn obj(self) -> Option<ObjId> {
		match self {
			Value::Obj(o) => Some(o),
			_ => None,
		}
	}

	pub fn bool(b: bool) -> Value {
		Value::I4(b as i32)
	}

	// JS truthiness of the TS encoding: null, 0, 0n are false
	#[inline]
	pub fn truthy(self) -> bool {
		match self {
			Value::Null => false,
			Value::I4(v) => v != 0,
			Value::I8(v) => v != 0,
			Value::F(v) => v != 0.0,
			_ => true,
		}
	}
}

// ECMAScript ToInt32
pub fn js_to_int32(x: f64) -> i32 {
	if !x.is_finite() {
		return 0;
	}
	let t = x.trunc();
	let m = t.rem_euclid(4294967296.0);
	(m as u64 as u32) as i32
}

pub enum ArrayData {
	U8(Vec<u8>),
	I8(Vec<i8>),
	I16(Vec<i16>),
	U16(Vec<u16>),
	I32(Vec<i32>),
	F32(Vec<f32>),
	F64(Vec<f64>),
	I64(Vec<i64>),
	Ref(Vec<Value>),
}

impl ArrayData {
	pub fn len(&self) -> usize {
		match self {
			ArrayData::U8(v) => v.len(),
			ArrayData::I8(v) => v.len(),
			ArrayData::I16(v) => v.len(),
			ArrayData::U16(v) => v.len(),
			ArrayData::I32(v) => v.len(),
			ArrayData::F32(v) => v.len(),
			ArrayData::F64(v) => v.len(),
			ArrayData::I64(v) => v.len(),
			ArrayData::Ref(v) => v.len(),
		}
	}

	pub fn is_empty(&self) -> bool {
		self.len() == 0
	}

	pub fn is_typed(&self) -> bool {
		!matches!(self, ArrayData::Ref(_))
	}

	#[inline]
	pub fn get(&self, i: usize) -> Value {
		match self {
			ArrayData::U8(v) => Value::I4(v[i] as i32),
			ArrayData::I8(v) => Value::I4(v[i] as i32),
			ArrayData::I16(v) => Value::I4(v[i] as i32),
			ArrayData::U16(v) => Value::I4(v[i] as i32),
			ArrayData::I32(v) => Value::I4(v[i]),
			ArrayData::F32(v) => Value::F(v[i] as f64),
			ArrayData::F64(v) => Value::F(v[i]),
			ArrayData::I64(v) => Value::I8(v[i]),
			ArrayData::Ref(v) => v[i],
		}
	}

	// typed array store with the JS typed-array conversions (ToInt8, ToUint16, ...)
	#[inline]
	pub fn set(&mut self, i: usize, x: Value) {
		match self {
			ArrayData::U8(v) => v[i] = num_i32(x) as u8,
			ArrayData::I8(v) => v[i] = num_i32(x) as i8,
			ArrayData::I16(v) => v[i] = num_i32(x) as i16,
			ArrayData::U16(v) => v[i] = num_i32(x) as u16,
			ArrayData::I32(v) => v[i] = num_i32(x),
			ArrayData::F32(v) => v[i] = x.f() as f32,
			ArrayData::F64(v) => v[i] = x.f(),
			ArrayData::I64(v) => v[i] = x.i8(),
			ArrayData::Ref(v) => v[i] = x,
		}
	}
}

#[inline]
fn num_i32(x: Value) -> i32 {
	match x {
		Value::I4(v) => v,
		Value::I8(v) => v as i32,
		Value::F(v) => js_to_int32(v),
		_ => 0,
	}
}

pub struct ArrayObj {
	pub ty: TypeId,
	pub elem: TypeId,
	pub data: ArrayData,
	pub rank: u32,
	pub lengths: Vec<i32>,
	pub lower: Vec<i32>,
}

pub struct ExState {
	pub message: Value,
	pub inner: Value,
	pub stack_trace: Option<String>,
	pub data: Value,
	pub hresult: i32,
	pub param_name: Value,
	pub file_name: Value,
	pub native_error: i32,
}

impl Default for ExState {
	fn default() -> Self {
		ExState { message: Value::Null, inner: Value::Null, stack_trace: None, data: Value::Null, hresult: -2146233088, param_name: Value::Null, file_name: Value::Null, native_error: 0 }
	}
}

#[derive(Clone)]
pub struct DelegateState {
	pub target: Value,
	pub method: MethodId,
	pub list: Option<Vec<(Value, MethodId)>>,
}

#[derive(Default)]
pub struct ListState {
	pub items: Vec<Value>,
	pub version: u32,
	// Grouping key and OrderBy sort levels
	pub key: Value,
	pub sort_keys: Option<Vec<(Vec<Value>, bool)>>,
}

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub enum Key {
	Null,
	Str(Vec<u16>),
	Num(u64),
	Big(i64),
	Boxed(TypeId, Box<Key>),
	Struct(TypeId, Vec<Key>),
	Obj(ObjId),
	// user GetHashCode result ("o:") and comparer GetHashCode ("c:")
	Hash(i32),
	CHash(i32),
	// HashSet's stand-in for a null element
	NullItem,
}

#[derive(Default)]
pub struct MapState {
	pub map: FxHashMap<Key, Vec<u32>>,
	// entry slab; order lists live entries in insertion order
	pub slab: Vec<(Value, Value)>,
	pub free: Vec<u32>,
	pub order: Vec<u32>,
	pub count: i32,
	pub comparer: Value,
	pub version: u32,
}

#[derive(Clone, Copy, Debug)]
pub enum EnumSrc {
	// items of a ListState host (List, ArrayList, Queue, buffers)
	List(ObjId),
	// a Stack: items top first
	StackRev(ObjId),
	DictKvp(ObjId, TypeId),
	DictEntry(ObjId),
	DictKeys(ObjId),
	DictValues(ObjId),
	SetItems(ObjId),
	Array(ObjId),
}

#[derive(Clone, Copy)]
pub struct EnumState {
	pub src: EnumSrc,
	pub i: i32,
	pub ver: u32,
	pub check: bool,
}

pub enum Host {
	None,
	Ex(Box<ExState>),
	Delegate(Box<DelegateState>),
	List(Box<ListState>),
	Dict(Box<MapState>),
	Sb(Vec<u16>),
	Type(TypeId),
	Field(FieldId),
	Method(MethodId),
	Asm(u32),
	AsmName(u32),
	Enumerator(EnumState),
	CharEnum(ObjId, i32),
	KeyColl(ObjId, bool),
	Writer(u8),
	Reader(bool),
	Version([i32; 4]),
	Os,
	Encoding(u8),
	// StringComparer mode (Comparer`1.Default has none)
	Comparer(Option<i32>),
	KeyInfo(i32, i32),
	UnhandledArgs(Value),
	Bag(Box<FxHashMap<String, Value>>),
}

impl Host {
	pub fn is_none(&self) -> bool {
		matches!(self, Host::None)
	}

	// copy of the host state for a struct copy (enumerators keep their own position)
	pub fn clone_host(&self) -> Host {
		match self {
			Host::None => Host::None,
			Host::Type(t) => Host::Type(*t),
			Host::Field(t) => Host::Field(*t),
			Host::Method(t) => Host::Method(*t),
			Host::Enumerator(e) => Host::Enumerator(*e),
			Host::KeyInfo(a, b) => Host::KeyInfo(*a, *b),
			Host::Asm(a) => Host::Asm(*a),
			Host::CharEnum(a, b) => Host::CharEnum(*a, *b),
			Host::Delegate(d) => Host::Delegate(d.clone()),
			Host::Bag(b) => Host::Bag(b.clone()),
			_ => Host::None,
		}
	}

	fn trace(&self, out: &mut Vec<ObjId>) {
		let mut v = |x: &Value| {
			if let Value::Obj(o) = *x {
				out.push(o)
			} else if let Value::Ptr(p) = *x {
				ptr_objs(p, out)
			}
		};
		match self {
			Host::Ex(e) => {
				v(&e.message);
				v(&e.inner);
				v(&e.data);
				v(&e.param_name);
				v(&e.file_name);
			}
			Host::Delegate(d) => {
				v(&d.target);
				if let Some(l) = &d.list {
					for (t, _) in l {
						v(t);
					}
				}
			}
			Host::List(l) => {
				for x in &l.items {
					v(x);
				}
				v(&l.key);
				if let Some(sk) = &l.sort_keys {
					for (ks, _) in sk {
						for x in ks {
							v(x);
						}
					}
				}
			}
			Host::Dict(d) => {
				for &e in &d.order {
					let (k, val) = &d.slab[e as usize];
					v(k);
					v(val);
				}
				v(&d.comparer);
			}
			Host::Enumerator(e) => match e.src {
				EnumSrc::List(o) | EnumSrc::StackRev(o) | EnumSrc::DictKvp(o, _) | EnumSrc::DictEntry(o) | EnumSrc::DictKeys(o) | EnumSrc::DictValues(o) | EnumSrc::SetItems(o) | EnumSrc::Array(o) => out.push(o),
			},
			Host::CharEnum(o, _) => out.push(*o),
			Host::KeyColl(o, _) => out.push(*o),
			Host::UnhandledArgs(x) => v(x),
			Host::Bag(b) => {
				for x in b.values() {
					v(x);
				}
			}
			_ => {}
		}
	}
}

fn ptr_objs(p: Ptr, out: &mut Vec<ObjId>) {
	match p {
		Ptr::Field(o, _) | Ptr::Elem(o, _) | Ptr::Box(o) => out.push(o),
		_ => {}
	}
}

pub enum HeapObj {
	Free,
	Str(Box<[u16]>),
	Object { ty: TypeId, f: Box<[Value]>, h: Host },
	Struct { ty: TypeId, f: Box<[Value]>, h: Host },
	Boxed { ty: TypeId, v: Value },
	Array(Box<ArrayObj>),
	// holder for a value-type constructor target or a pointer to an unboxed value
	Cell(Value),
}

impl HeapObj {
	fn size(&self) -> usize {
		40 + match self {
			HeapObj::Str(s) => s.len() * 2,
			HeapObj::Object { f, .. } | HeapObj::Struct { f, .. } => f.len() * 16,
			HeapObj::Array(a) => a.data.len() * 8,
			_ => 0,
		}
	}
}

pub struct Heap {
	pub objs: Vec<HeapObj>,
	marks: Vec<bool>,
	free: Vec<u32>,
	pub allocated: usize,
	pub threshold: usize,
	pub min_threshold: usize,
	pub want_gc: bool,
	pub collections: u64,
	pub total_allocs: u64,
	pub freed_total: u64,
}

impl Default for Heap {
	fn default() -> Self {
		Self::new()
	}
}

impl Heap {
	pub fn new() -> Heap {
		Heap { objs: Vec::with_capacity(1024), marks: Vec::new(), free: Vec::new(), allocated: 0, threshold: 64 << 20, min_threshold: 64 << 20, want_gc: false, collections: 0, total_allocs: 0, freed_total: 0 }
	}

	#[inline]
	pub fn alloc(&mut self, o: HeapObj) -> ObjId {
		self.allocated += o.size();
		self.total_allocs += 1;
		if self.allocated > self.threshold {
			self.want_gc = true;
		}
		if let Some(id) = self.free.pop() {
			self.objs[id as usize] = o;
			id
		} else {
			self.objs.push(o);
			(self.objs.len() - 1) as u32
		}
	}

	#[inline]
	pub fn get(&self, id: ObjId) -> &HeapObj {
		&self.objs[id as usize]
	}

	#[inline]
	pub fn get_mut(&mut self, id: ObjId) -> &mut HeapObj {
		&mut self.objs[id as usize]
	}

	pub fn live(&self) -> usize {
		self.objs.len() - self.free.len()
	}

	// marks everything reachable from roots and frees the rest
	pub fn collect(&mut self, roots: &[ObjId]) -> usize {
		let n = self.objs.len();
		self.marks.clear();
		self.marks.resize(n, false);
		let mut work: Vec<ObjId> = roots.to_vec();
		let mut scratch = Vec::new();
		while let Some(id) = work.pop() {
			let i = id as usize;
			if i >= n || self.marks[i] {
				continue;
			}
			self.marks[i] = true;
			scratch.clear();
			match &self.objs[i] {
				HeapObj::Object { f, h, .. } | HeapObj::Struct { f, h, .. } => {
					for x in f.iter() {
						push_value(*x, &mut scratch);
					}
					h.trace(&mut scratch);
				}
				HeapObj::Boxed { v, .. } | HeapObj::Cell(v) => push_value(*v, &mut scratch),
				HeapObj::Array(a) => {
					if let ArrayData::Ref(v) = &a.data {
						for x in v {
							push_value(*x, &mut scratch);
						}
					}
				}
				_ => {}
			}
			work.extend_from_slice(&scratch);
		}
		let mut freed = 0;
		let mut live_bytes = 0;
		for i in 0..n {
			if self.marks[i] {
				live_bytes += self.objs[i].size();
				continue;
			}
			if !matches!(self.objs[i], HeapObj::Free) {
				self.objs[i] = HeapObj::Free;
				self.free.push(i as u32);
				freed += 1;
			}
		}
		self.allocated = live_bytes;
		self.threshold = (live_bytes * 2).max(self.min_threshold);
		self.want_gc = false;
		self.collections += 1;
		self.freed_total += freed as u64;
		freed
	}
}

#[inline]
pub fn push_value(v: Value, out: &mut Vec<ObjId>) {
	match v {
		Value::Obj(o) => out.push(o),
		Value::Ptr(p) => ptr_objs(p, out),
		_ => {}
	}
}
