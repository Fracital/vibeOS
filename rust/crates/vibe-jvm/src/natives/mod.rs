// JDK 8 native intrinsics and bootstrap classes, ported from registerCoreNatives in
// src/nt/java/jvm.ts. Natives registered with `stub` apply only when rt.jar does not provide
// the class, exactly like the TS regStub.

mod io;
mod lang;
mod misc;
mod unsafe_mem;

use std::collections::BTreeMap;
use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::classfile::Kind;
use crate::heap::{NativeData, Ref, Value, NULL};
use crate::vm::{ClassId, JResult, Vm};

pub use io::{decode_png_to_argb, DecodedImage};
#[allow(unused_imports)]
pub(crate) use lang::{desc_to_class, main_thread, make_bais};
#[allow(unused_imports)]
pub(crate) use unsafe_mem::{unsafe_slice, unsafe_slice_mut};

pub fn now_millis_pub() -> i64 {
	lang::now_millis()
}

pub fn thread_name_pub(vm: &mut Vm, t: Ref) -> String {
	lang::thread_name(vm, t)
}

#[derive(Default)]
pub struct NativeState {
	pub max_depth: usize,
	pub padded_code: FxHashMap<u32, Arc<[u8]>>,
	pub default_class_loader: Option<Ref>,
	pub main_thread: Option<Ref>,
	pub main_thread_group: Option<Ref>,
	pub sys_props_obj: Option<Ref>,
	pub runtime_obj: Option<Ref>,
	pub unsafe_obj: Option<Ref>,
	pub utc_zone: Option<Ref>,
	pub java_lang_access_init: bool,
	// sun.misc.Unsafe off-heap blocks by base address
	pub unsafe_heap: BTreeMap<u64, Vec<u8>>,
	pub next_unsafe_addr: u64,
	pub field_offsets: FxHashMap<String, i64>,
	pub field_offset_meta: FxHashMap<i64, FieldOffsetMeta>,
	// offset -> (field key symbol, kind, static): the CAS-heavy paths read fields without strings
	pub field_offset_fast: FxHashMap<i64, (crate::vm::Sym, Kind, bool)>,
	pub next_field_offset: i64,
	// the in-memory C:\ the guest sees
	pub vfs_files: BTreeMap<String, Vec<u8>>,
	pub vfs_dirs: std::collections::BTreeSet<String>,
	// files known by size whose bytes vm.file_provider fetches on first read
	pub vfs_lazy: BTreeMap<String, usize>,
	pub zstreams: FxHashMap<i64, io::ZStream>,
	pub next_zstream: i64,
	pub start_nanos: u64,
	pub rng_state: u64,
	// inside a SimpleThread step: how many snooze() calls this step made
	pub snooze_step: Option<u32>,
}

#[derive(Clone, Debug)]
pub struct FieldOffsetMeta {
	pub cls: String,
	pub field: String,
	pub is_static: bool,
}

pub(crate) fn reg(vm: &mut Vm, cls: &str, name: &str, desc: &str, f: impl Fn(&mut Vm, &[Value]) -> JResult<Value> + 'static) {
	vm.register_native(cls, name, desc, f);
}

pub(crate) fn stub(vm: &mut Vm, cls: &str, name: &str, desc: &str, f: impl Fn(&mut Vm, &[Value]) -> JResult<Value> + 'static) {
	if !vm.classpath.has_class(cls) {
		vm.register_native(cls, name, desc, f);
	}
}

#[inline]
pub(crate) fn arg(a: &[Value], i: usize) -> Value {
	a.get(i).copied().unwrap_or(NULL)
}

pub(crate) fn jstr(vm: &mut Vm, s: &str) -> JResult<Value> {
	Ok(Value::Ref(Some(vm.new_string(s)?)))
}

pub(crate) fn int(b: bool) -> Value {
	Value::Int(b as i32)
}

pub(crate) fn class_arg(vm: &Vm, v: Value) -> Option<ClassId> {
	vm.class_of_class_object(v.r())
}

pub fn register_core(vm: &mut Vm) {
	vm.st.max_depth = crate::interp::MAX_DEPTH_DEFAULT;
	vm.st.next_unsafe_addr = 0x10000;
	vm.st.next_field_offset = 16;
	vm.st.next_zstream = 1;
	vm.st.start_nanos = crate::clock::nanos();
	vm.st.rng_state = 0x9e37_79b9_7f4a_7c15;
	lang::register(vm);
	unsafe_mem::register(vm);
	io::register(vm);
	crate::threads::register(vm);
	let audio = std::rc::Rc::new(std::cell::RefCell::new(crate::audio::JavaAudio::new()));
	vm.audio = Some(audio.clone());
	crate::al::register(vm, audio.clone());
	crate::jsound::register(vm, audio);
}

// TS initStubStatics: statics of classes that rt.jar does not provide
pub fn init_stub_statics(vm: &mut Vm, id: ClassId) {
	let name = vm.class(id).name.clone();
	let mk = |vm: &mut Vm, cls: &str, nd: NativeData| -> Value { vm.create_object(cls, Some(nd)).map(Value::from).unwrap_or(NULL) };
	match &*name {
		"java/lang/System" => {
			let o = mk(vm, "java/io/PrintStream", NativeData::PrintStream { err: false });
			vm.set_static_raw(id, "out", "Ljava/io/PrintStream;", o);
			let e = mk(vm, "java/io/PrintStream", NativeData::PrintStream { err: true });
			vm.set_static_raw(id, "err", "Ljava/io/PrintStream;", e);
			let i = vm.create_object("java/io/InputStream", None).map(Value::from).unwrap_or(NULL);
			vm.set_static_raw(id, "in", "Ljava/io/InputStream;", i);
		}
		"java/nio/ByteOrder" => {
			let b = mk(vm, "java/nio/ByteOrder", NativeData::Text("BIG".into()));
			vm.set_static_raw(id, "BIG_ENDIAN", "Ljava/nio/ByteOrder;", b);
			let l = mk(vm, "java/nio/ByteOrder", NativeData::Text("LITTLE".into()));
			vm.set_static_raw(id, "LITTLE_ENDIAN", "Ljava/nio/ByteOrder;", l);
		}
		"java/net/Proxy" => {
			let p = mk(vm, "java/net/Proxy", NativeData::Text("DIRECT".into()));
			vm.set_static_raw(id, "NO_PROXY", "Ljava/net/Proxy;", p);
		}
		"java/lang/Boolean" => {
			let t = mk(vm, "java/lang/Boolean", NativeData::Value(Value::Int(1)));
			vm.set_static_raw(id, "TRUE", "Ljava/lang/Boolean;", t);
			let f = mk(vm, "java/lang/Boolean", NativeData::Value(Value::Int(0)));
			vm.set_static_raw(id, "FALSE", "Ljava/lang/Boolean;", f);
		}
		_ => {}
	}
}

// TS ensureInitialized post-step: System.out/err/in exist even though System.<clinit> nulls them
pub fn after_class_init(vm: &mut Vm, id: ClassId) -> JResult<()> {
	if &*vm.class(id).name != "java/lang/System" {
		return Ok(());
	}
	lang::fix_system_streams(vm, id)
}

// TS unboxArg: wrapper value field, else nativeData, else the default
pub fn unbox(vm: &mut Vm, r: Ref, k: Kind) -> Value {
	let (field, desc) = match k {
		Kind::Boolean => ("value", "Z"),
		Kind::Byte => ("value", "B"),
		Kind::Char => ("value", "C"),
		Kind::Short => ("value", "S"),
		Kind::Int => ("value", "I"),
		Kind::Long => ("value", "J"),
		Kind::Float => ("value", "F"),
		Kind::Double => ("value", "D"),
		_ => return Value::Ref(Some(r)),
	};
	let v = if vm.has_field_value(r, field, desc) {
		vm.get_field(r, field, desc)
	} else if let Some(NativeData::Value(v)) = vm.native(r) {
		*v
	} else {
		Value::Int(0)
	};
	match k {
		Kind::Boolean => Value::Int((v.i() != 0) as i32),
		Kind::Byte => Value::Int(v.i() as i8 as i32),
		Kind::Char => Value::Int(v.i() as u16 as i32),
		Kind::Short => Value::Int(v.i() as i16 as i32),
		Kind::Int => Value::Int(v.i()),
		Kind::Long => Value::Long(v.j()),
		Kind::Float => Value::Float(v.f()),
		Kind::Double => Value::Double(v.d()),
		_ => v,
	}
}

// JavaScript Number.prototype.toString(): what the TS natives print for float and double values
pub fn js_number_string(v: f64) -> String {
	if v.is_nan() {
		return "NaN".into();
	}
	if v.is_infinite() {
		return if v > 0.0 { "Infinity".into() } else { "-Infinity".into() };
	}
	if v == 0.0 {
		return "0".into();
	}
	let neg = v < 0.0;
	let e = format!("{:e}", v.abs());
	let (mant, exp) = e.split_once('e').unwrap();
	let exp: i32 = exp.parse().unwrap();
	let digits: String = mant.chars().filter(|c| *c != '.').collect();
	let k = digits.len() as i32;
	let n = exp + 1;
	let body = if k <= n && n <= 21 {
		format!("{digits}{}", "0".repeat((n - k) as usize))
	} else if 0 < n && n <= 21 {
		format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
	} else if -6 < n && n <= 0 {
		format!("0.{}{digits}", "0".repeat((-n) as usize))
	} else {
		let sign = if n - 1 >= 0 { "+" } else { "-" };
		if k == 1 {
			format!("{digits}e{sign}{}", (n - 1).abs())
		} else {
			format!("{}.{}e{sign}{}", &digits[..1], &digits[1..], (n - 1).abs())
		}
	};
	if neg { format!("-{body}") } else { body }
}

#[cfg(test)]
mod tests {
	use super::js_number_string as j;
	#[test]
	fn js_numbers() {
		assert_eq!(j(1.0), "1");
		assert_eq!(j(0.1 + 0.2), "0.30000000000000004");
		assert_eq!(j(1e21), "1e+21");
		assert_eq!(j(1.5e-7), "1.5e-7");
		assert_eq!(j(123.456), "123.456");
		assert_eq!(j(-0.000001), "-0.000001");
		assert_eq!(j(0.1f32 as f64), "0.10000000149011612");
	}
}
