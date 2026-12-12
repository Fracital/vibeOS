// Object heap: handles are u32 indexes into one arena, so an operand stack slot holds a
// reference as a plain integer and the collector can mark the stack conservatively.

use std::any::Any;
use std::num::NonZeroU32;

use rustc_hash::FxHashMap;

use crate::vm::{ClassId, MethodId, Sym};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct Ref(pub NonZeroU32);

impl Ref {
	#[inline]
	pub fn idx(self) -> usize {
		self.0.get() as usize
	}
	#[inline]
	pub fn from_slot(v: u64) -> Option<Ref> {
		NonZeroU32::new(v as u32).map(Ref)
	}
	#[inline]
	pub fn slot(r: Option<Ref>) -> u64 {
		match r {
			Some(r) => r.0.get() as u64,
			None => 0,
		}
	}
}

// A Java value at the API and native boundary. Inside the interpreter values are untagged u64
// slots and long/double take two slots, as in the JVM specification.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub enum Value {
	#[default]
	Void,
	Int(i32),
	Long(i64),
	Float(f32),
	Double(f64),
	Ref(Option<Ref>),
}

pub const NULL: Value = Value::Ref(None);

impl Value {
	// lenient conversions, matching Number(x) / BigInt(x) coercions the TS natives rely on
	#[inline]
	pub fn i(&self) -> i32 {
		match *self {
			Value::Int(v) => v,
			Value::Long(v) => v as i32,
			Value::Float(v) => v as i32,
			Value::Double(v) => v as i32,
			Value::Ref(r) => r.map(|r| r.0.get() as i32).unwrap_or(0),
			Value::Void => 0,
		}
	}
	#[inline]
	pub fn j(&self) -> i64 {
		match *self {
			Value::Int(v) => v as i64,
			Value::Long(v) => v,
			Value::Float(v) => v as i64,
			Value::Double(v) => v as i64,
			_ => 0,
		}
	}
	#[inline]
	pub fn f(&self) -> f32 {
		match *self {
			Value::Int(v) => v as f32,
			Value::Long(v) => v as f32,
			Value::Float(v) => v,
			Value::Double(v) => v as f32,
			_ => 0.0,
		}
	}
	#[inline]
	pub fn d(&self) -> f64 {
		match *self {
			Value::Int(v) => v as f64,
			Value::Long(v) => v as f64,
			Value::Float(v) => v as f64,
			Value::Double(v) => v,
			_ => 0.0,
		}
	}
	#[inline]
	pub fn r(&self) -> Option<Ref> {
		match *self {
			Value::Ref(r) => r,
			_ => None,
		}
	}
	pub fn is_null(&self) -> bool {
		matches!(self, Value::Ref(None) | Value::Void)
	}
	pub fn bool(&self) -> bool {
		self.i() != 0
	}
}

impl From<Option<Ref>> for Value {
	fn from(r: Option<Ref>) -> Value {
		Value::Ref(r)
	}
}

impl From<Ref> for Value {
	fn from(r: Ref) -> Value {
		Value::Ref(Some(r))
	}
}

#[derive(Debug)]
pub enum ArrayData {
	// boolean[] and byte[] both use i8 storage, like the TS Int8Array
	Byte(Box<[i8]>),
	Char(Box<[u16]>),
	Short(Box<[i16]>),
	Int(Box<[i32]>),
	Long(Box<[i64]>),
	Float(Box<[f32]>),
	Double(Box<[f64]>),
	Ref(Box<[Option<Ref>]>),
}

impl ArrayData {
	pub fn len(&self) -> usize {
		match self {
			ArrayData::Byte(a) => a.len(),
			ArrayData::Char(a) => a.len(),
			ArrayData::Short(a) => a.len(),
			ArrayData::Int(a) => a.len(),
			ArrayData::Long(a) => a.len(),
			ArrayData::Float(a) => a.len(),
			ArrayData::Double(a) => a.len(),
			ArrayData::Ref(a) => a.len(),
		}
	}
	pub fn is_empty(&self) -> bool {
		self.len() == 0
	}
	pub fn get(&self, i: usize) -> Value {
		match self {
			ArrayData::Byte(a) => Value::Int(a[i] as i32),
			ArrayData::Char(a) => Value::Int(a[i] as i32),
			ArrayData::Short(a) => Value::Int(a[i] as i32),
			ArrayData::Int(a) => Value::Int(a[i]),
			ArrayData::Long(a) => Value::Long(a[i]),
			ArrayData::Float(a) => Value::Float(a[i]),
			ArrayData::Double(a) => Value::Double(a[i]),
			ArrayData::Ref(a) => Value::Ref(a[i]),
		}
	}
	pub fn set(&mut self, i: usize, v: Value) {
		match self {
			ArrayData::Byte(a) => a[i] = v.i() as i8,
			ArrayData::Char(a) => a[i] = v.i() as u16,
			ArrayData::Short(a) => a[i] = v.i() as i16,
			ArrayData::Int(a) => a[i] = v.i(),
			ArrayData::Long(a) => a[i] = v.j(),
			ArrayData::Float(a) => a[i] = v.f(),
			ArrayData::Double(a) => a[i] = v.d(),
			ArrayData::Ref(a) => a[i] = v.r(),
		}
	}
	// raw little-endian view of a primitive array (the TS natives use typed-array buffers)
	pub fn as_bytes(&self) -> Option<&[u8]> {
		// SAFETY: every primitive element type is plain old data with no padding
		unsafe {
			Some(match self {
				ArrayData::Byte(a) => std::slice::from_raw_parts(a.as_ptr() as *const u8, a.len()),
				ArrayData::Char(a) => std::slice::from_raw_parts(a.as_ptr() as *const u8, a.len() * 2),
				ArrayData::Short(a) => std::slice::from_raw_parts(a.as_ptr() as *const u8, a.len() * 2),
				ArrayData::Int(a) => std::slice::from_raw_parts(a.as_ptr() as *const u8, a.len() * 4),
				ArrayData::Long(a) => std::slice::from_raw_parts(a.as_ptr() as *const u8, a.len() * 8),
				ArrayData::Float(a) => std::slice::from_raw_parts(a.as_ptr() as *const u8, a.len() * 4),
				ArrayData::Double(a) => std::slice::from_raw_parts(a.as_ptr() as *const u8, a.len() * 8),
				ArrayData::Ref(_) => return None,
			})
		}
	}
	pub fn as_bytes_mut(&mut self) -> Option<&mut [u8]> {
		// SAFETY: as above; any bit pattern is a valid element value
		unsafe {
			Some(match self {
				ArrayData::Byte(a) => std::slice::from_raw_parts_mut(a.as_mut_ptr() as *mut u8, a.len()),
				ArrayData::Char(a) => std::slice::from_raw_parts_mut(a.as_mut_ptr() as *mut u8, a.len() * 2),
				ArrayData::Short(a) => std::slice::from_raw_parts_mut(a.as_mut_ptr() as *mut u8, a.len() * 2),
				ArrayData::Int(a) => std::slice::from_raw_parts_mut(a.as_mut_ptr() as *mut u8, a.len() * 4),
				ArrayData::Long(a) => std::slice::from_raw_parts_mut(a.as_mut_ptr() as *mut u8, a.len() * 8),
				ArrayData::Float(a) => std::slice::from_raw_parts_mut(a.as_mut_ptr() as *mut u8, a.len() * 4),
				ArrayData::Double(a) => std::slice::from_raw_parts_mut(a.as_mut_ptr() as *mut u8, a.len() * 8),
				ArrayData::Ref(_) => return None,
			})
		}
	}
	pub fn elem_size(&self) -> usize {
		match self {
			ArrayData::Byte(_) => 1,
			ArrayData::Char(_) | ArrayData::Short(_) => 2,
			ArrayData::Int(_) | ArrayData::Float(_) => 4,
			ArrayData::Long(_) | ArrayData::Double(_) => 8,
			ArrayData::Ref(_) => 4,
		}
	}
	pub fn same_kind(&self, o: &ArrayData) -> bool {
		std::mem::discriminant(self) == std::mem::discriminant(o)
	}
	pub fn clone_data(&self) -> ArrayData {
		match self {
			ArrayData::Byte(a) => ArrayData::Byte(a.clone()),
			ArrayData::Char(a) => ArrayData::Char(a.clone()),
			ArrayData::Short(a) => ArrayData::Short(a.clone()),
			ArrayData::Int(a) => ArrayData::Int(a.clone()),
			ArrayData::Long(a) => ArrayData::Long(a.clone()),
			ArrayData::Float(a) => ArrayData::Float(a.clone()),
			ArrayData::Double(a) => ArrayData::Double(a.clone()),
			ArrayData::Ref(a) => ArrayData::Ref(a.clone()),
		}
	}
}

// Host-side state attached to an object (the TS JObject.nativeData).
pub enum NativeData {
	Class(ClassId),
	Value(Value),
	Text(String),
	PrintStream { err: bool },
	Bytes { bytes: std::sync::Arc<[u8]>, pos: usize },
	Lambda(Box<LambdaData>),
	Thread { name: String },
	FieldMeta { cls: String, field: String, name: String, desc: String, is_static: bool },
	MethodMeta { cls: String, name: String, desc: String },
	// call frames captured by createThrowable / fillInStackTrace, innermost first
	Frames(Vec<MethodId>),
	Any(Box<dyn Any>),
}

impl std::fmt::Debug for NativeData {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		match self {
			NativeData::Class(c) => write!(f, "Class({})", c.0),
			NativeData::Value(v) => write!(f, "Value({v:?})"),
			NativeData::Text(s) => write!(f, "Text({s:?})"),
			NativeData::PrintStream { err } => write!(f, "PrintStream(err={err})"),
			NativeData::Bytes { bytes, pos } => write!(f, "Bytes({}@{pos})", bytes.len()),
			NativeData::Lambda(l) => write!(f, "Lambda({}.{})", l.impl_class, l.impl_name),
			NativeData::Thread { name } => write!(f, "Thread({name})"),
			NativeData::FieldMeta { cls, field, .. } => write!(f, "Field({cls}.{field})"),
			NativeData::MethodMeta { cls, name, desc } => write!(f, "Method({cls}.{name}{desc})"),
			NativeData::Frames(v) => write!(f, "Frames({})", v.len()),
			NativeData::Any(_) => write!(f, "Any"),
		}
	}
}

#[derive(Debug)]
pub struct LambdaData {
	pub sam_name: Sym,
	pub impl_kind: u8,
	pub impl_class: String,
	pub impl_name: String,
	pub impl_desc: String,
	pub captured: Vec<Value>,
}

#[derive(Debug)]
pub enum Body {
	Fields(Box<[u64]>),
	Array(ArrayData),
	Free,
}

pub struct Obj {
	// raw view of the body for compiled code: element or field data, count, and BODY_* kind
	pub data: *mut u8,
	pub len: u32,
	pub kind: u8,
	pub class: ClassId,
	// creation counter, used for identityHashCode like the TS object id
	pub id: u32,
	pub mark: bool,
	pub body: Body,
	// fields that are not in the class layout (stub classes, natives setting ad hoc keys)
	pub extra: Option<Box<FxHashMap<Sym, Value>>>,
	pub native: Option<Box<NativeData>>,
}

pub struct Heap {
	pub objs: Vec<Obj>,
	pub free: Vec<u32>,
	pub live: usize,
	pub allocated_since_gc: usize,
	pub next_id: u32,
	// objects allocated by the native call currently running (collector roots until it returns)
	pub temps: Vec<Ref>,
	pub track: bool,
	// objs.as_mut_ptr(), refreshed on every allocation, for compiled code
	pub objs_ptr: *mut Obj,
}

impl Default for Heap {
	fn default() -> Self {
		Self::new()
	}
}

pub const BODY_FIELDS: u8 = 0;
pub const BODY_BYTE: u8 = 1;
pub const BODY_CHAR: u8 = 2;
pub const BODY_SHORT: u8 = 3;
pub const BODY_INT: u8 = 4;
pub const BODY_LONG: u8 = 5;
pub const BODY_FLOAT: u8 = 6;
pub const BODY_DOUBLE: u8 = 7;
pub const BODY_REF: u8 = 8;
pub const BODY_FREE: u8 = 255;

pub fn body_view(b: &Body) -> (*mut u8, u32, u8) {
	match b {
		Body::Fields(f) => (f.as_ptr() as *mut u8, f.len() as u32, BODY_FIELDS),
		Body::Array(a) => match a {
			ArrayData::Byte(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_BYTE),
			ArrayData::Char(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_CHAR),
			ArrayData::Short(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_SHORT),
			ArrayData::Int(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_INT),
			ArrayData::Long(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_LONG),
			ArrayData::Float(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_FLOAT),
			ArrayData::Double(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_DOUBLE),
			ArrayData::Ref(x) => (x.as_ptr() as *mut u8, x.len() as u32, BODY_REF),
		},
		Body::Free => (std::ptr::null_mut(), 0, BODY_FREE),
	}
}

impl Heap {
	pub fn new() -> Heap {
		let mut objs = Vec::with_capacity(1 << 16);
		// handle 0 is null
		objs.push(Obj { data: std::ptr::null_mut(), len: 0, kind: BODY_FREE, class: ClassId(0), id: 0, mark: false, body: Body::Free, extra: None, native: None });
		Heap { objs, free: Vec::new(), live: 0, allocated_since_gc: 0, next_id: 1, temps: Vec::new(), track: false, objs_ptr: std::ptr::null_mut() }
	}

	pub fn alloc(&mut self, class: ClassId, body: Body, native: Option<Box<NativeData>>) -> Ref {
		let id = self.next_id;
		self.next_id = self.next_id.wrapping_add(1);
		let (data, len, kind) = body_view(&body);
		let o = Obj { data, len, kind, class, id, mark: false, body, extra: None, native };
		self.live += 1;
		self.allocated_since_gc += 1;
		let r = if let Some(i) = self.free.pop() {
			self.objs[i as usize] = o;
			Ref(NonZeroU32::new(i).unwrap())
		} else {
			let i = self.objs.len() as u32;
			self.objs.push(o);
			Ref(NonZeroU32::new(i).unwrap())
		};
		if self.track {
			self.temps.push(r);
		}
		self.objs_ptr = self.objs.as_mut_ptr();
		r
	}

	#[inline]
	pub fn get(&self, r: Ref) -> &Obj {
		&self.objs[r.idx()]
	}

	#[inline]
	pub fn get_mut(&mut self, r: Ref) -> &mut Obj {
		&mut self.objs[r.idx()]
	}

	pub fn is_live_handle(&self, v: u64) -> bool {
		v != 0 && v < self.objs.len() as u64 && !matches!(self.objs[v as usize].body, Body::Free)
	}
}
