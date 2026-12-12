// Class loading, object model, method resolution and the invocation API of the Java VM.
// Semantics follow src/nt/java/jvm.ts: missing classes become stubs, unresolved methods
// return the default value of their return type, and natives registered by
// class.name+descriptor (or class.name* as a wildcard) win over bytecode.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::classfile::{
	self, parse_method_descriptor, ClassFile, Cp, Kind, MethodDescriptor, ACC_INTERFACE, ACC_NATIVE, ACC_STATIC,
};
use crate::heap::{ArrayData, Body, Heap, LambdaData, NativeData, Ref, Value, NULL};
use crate::jar::ClassPath;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default, PartialOrd, Ord)]
pub struct ClassId(pub u32);

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub struct MethodId(pub u32);

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub struct Sym(pub u32);

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct NativeId(pub u32);

pub enum Throw {
	// a Java exception object, catchable by exception tables
	Java(Ref),
	// a host error (budget exhausted, System.exit, bad bytecode); never caught by Java code
	Fatal(String),
}

impl std::fmt::Debug for Throw {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		match self {
			Throw::Java(r) => write!(f, "Java({})", r.0),
			Throw::Fatal(s) => write!(f, "Fatal({s})"),
		}
	}
}

pub type JResult<T> = Result<T, Throw>;

pub type NativeFn = Rc<dyn Fn(&mut Vm, &[Value]) -> JResult<Value>>;

#[derive(Default)]
pub struct Interner {
	map: FxHashMap<Arc<str>, Sym>,
	strs: Vec<Arc<str>>,
}

impl Interner {
	pub fn intern(&mut self, s: &str) -> Sym {
		if let Some(&v) = self.map.get(s) {
			return v;
		}
		let a: Arc<str> = Arc::from(s);
		let id = Sym(self.strs.len() as u32);
		self.strs.push(a.clone());
		self.map.insert(a, id);
		id
	}
	pub fn lookup(&self, s: &str) -> Option<Sym> {
		self.map.get(s).copied()
	}
	pub fn get(&self, s: Sym) -> &Arc<str> {
		&self.strs[s.0 as usize]
	}
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum InitState {
	Uninit,
	Initializing,
	Done,
}

#[derive(Clone, Copy, Debug)]
pub enum Target {
	Method(MethodId),
	Native(NativeId),
	Missing,
}

#[derive(Clone, Debug)]
pub struct Handler {
	pub start: u16,
	pub end: u16,
	pub handler: u16,
	pub catch: Option<Sym>,
}

#[derive(Clone, Debug)]
pub struct CodeInfo {
	pub start: usize,
	pub len: usize,
	pub max_stack: u16,
	pub max_locals: u16,
	pub handlers: Vec<Handler>,
}

pub struct Method {
	pub class: ClassId,
	pub name: Arc<str>,
	pub desc: Arc<str>,
	pub key: Sym,
	pub access: u16,
	pub md: Rc<MethodDescriptor>,
	// argument slots including the receiver
	pub arg_slots: usize,
	pub cf: Option<Arc<ClassFile>>,
	pub code: Option<CodeInfo>,
	pub invocations: u32,
	pub jit: Option<crate::jit::JitCode>,
	pub jit_failed: bool,
}

impl Method {
	pub fn is_static(&self) -> bool {
		self.access & ACC_STATIC != 0
	}
}

#[derive(Clone, Copy, Debug)]
pub struct FieldSlot {
	pub key: Sym,
	pub kind: Kind,
}

#[derive(Clone, Debug)]
pub struct FieldRes {
	pub slot: u32,
	pub kind: Kind,
	pub key: Sym,
	// false when no class in the owner chain declares the field: the value lives in the
	// per-object extra map under `key`
	pub in_layout: bool,
}

#[derive(Clone, Debug)]
pub struct StaticRes {
	pub ref_class: ClassId,
	pub decl: ClassId,
	pub slot: u32,
	pub kind: Kind,
}

#[derive(Clone, Debug)]
pub struct InvokeRes {
	pub class: ClassId,
	pub class_name: Sym,
	pub name: Sym,
	pub key: Sym,
	pub md: Rc<MethodDescriptor>,
	// static/special target, resolved once
	pub target: Option<Target>,
	// monomorphic inline cache for virtual/interface calls
	pub ic_class: ClassId,
	pub ic_target: Target,
	// native registered on the declared class, used when virtual dispatch finds nothing
	pub fallback: Option<Option<NativeId>>,
}

#[derive(Clone, Debug)]
pub struct IndyRes {
	pub md: Rc<MethodDescriptor>,
	pub kind: IndyKind,
}

#[derive(Clone, Debug)]
pub enum IndyKind {
	Lambda {
		iface: ClassId,
		sam_name: Sym,
		sam_desc: Rc<MethodDescriptor>,
		impl_kind: u8,
		impl_class: String,
		impl_name: String,
		impl_desc: String,
	},
	StringConcat,
}

#[derive(Clone, Debug)]
pub enum CpCache {
	None,
	Field(FieldRes),
	Static(StaticRes),
	Invoke(Box<InvokeRes>),
	Class(Sym),
	Ldc(u64, Kind),
	Indy(Box<IndyRes>),
}

pub struct Class {
	pub id: ClassId,
	pub name: Arc<str>,
	pub name_sym: Sym,
	pub super_class: Option<ClassId>,
	pub interfaces: Vec<ClassId>,
	pub cf: Option<Arc<ClassFile>>,
	pub access_flags: u16,
	pub is_array: bool,
	pub is_primitive: bool,
	pub is_interface: bool,
	pub component: Option<Arc<str>>,
	// instance layout including superclass slots (a prefix shared with the superclass)
	pub inst_slots: Vec<FieldSlot>,
	// instance fields declared by this class: key -> slot
	pub declared_fields: FxHashMap<Sym, u32>,
	// key -> slot of the topmost declaration, for natives addressing fields by name:desc
	pub field_by_key: FxHashMap<Sym, u32>,
	pub statics: Vec<u64>,
	pub static_kinds: Vec<Kind>,
	pub static_map: FxHashMap<Sym, u32>,
	pub methods: FxHashMap<Sym, MethodId>,
	pub method_list: Vec<MethodId>,
	pub vtable: FxHashMap<Sym, Target>,
	pub static_cache: FxHashMap<Sym, Target>,
	pub special_cache: FxHashMap<Sym, Target>,
	pub assignable: FxHashMap<Sym, bool>,
	pub cp_cache: Vec<CpCache>,
	pub init: InitState,
	pub class_object: Option<Ref>,
}

#[derive(Default, Clone, Debug)]
pub struct Stats {
	pub classes_loaded: u64,
	pub compiled_methods: u64,
	pub jit_invocations: u64,
	pub interpreter_invocations: u64,
	pub instructions_executed: u64,
	pub server_ticks: u64,
}

pub struct VmOptions {
	pub jit_threshold: u32,
	pub max_instructions: u64,
	pub system_properties: Vec<(String, String)>,
	pub stack_slots: usize,
	pub jit: bool,
}

impl Default for VmOptions {
	fn default() -> Self {
		VmOptions {
			jit_threshold: 16,
			max_instructions: u64::MAX,
			system_properties: Vec::new(),
			stack_slots: 4 << 20,
			jit: cfg!(all(feature = "jit", not(target_arch = "wasm32"))),
		}
	}
}

pub struct CoopThread {
	pub thread_obj: Ref,
	pub name: String,
	pub alive: bool,
	pub step: Option<Box<dyn FnMut(&mut Vm) -> JResult<bool>>>,
	// refs the step closure holds, so the collector keeps them alive
	pub roots: Vec<Ref>,
}

pub type Output = Box<dyn FnMut(&str)>;

pub static PROF_TICK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Default)]
pub struct Prof {
	pub natives: FxHashMap<u32, (u64, u64)>,
	pub samples: FxHashMap<String, u64>,
}

pub type CoopStep = Box<dyn FnMut(&mut Vm) -> JResult<bool>>;
pub type ThreadStartHook = dyn Fn(&mut Vm, Ref, Ref) -> Option<CoopStep>;

pub struct Vm {
	pub classpath: ClassPath,
	pub syms: Interner,
	pub classes: Vec<Class>,
	pub class_by_name: FxHashMap<Sym, ClassId>,
	pub methods: Vec<Method>,
	pub natives: Vec<NativeFn>,
	pub native_by_key: FxHashMap<Sym, NativeId>,
	pub heap: Heap,
	pub interned: FxHashMap<Vec<u16>, Ref>,
	pub sysprop_keys: Vec<String>,
	pub sysprops: FxHashMap<String, String>,
	pub stats: Stats,
	pub jit_threshold: u32,
	pub max_instructions: u64,
	pub jit_enabled: bool,
	pub stdout: Output,
	pub stderr: Output,
	pub frames: Vec<MethodId>,
	pub coop_threads: Vec<Rc<RefCell<CoopThread>>>,
	pub current_thread: Option<Ref>,
	// refs held by host code (natives state, LWJGL objects): collector roots
	pub pinned: Vec<Ref>,
	pub native_depth: u32,
	pub on_thread_start: Option<Box<dyn FnMut(&str, &str)>>,
	// Netty executors drain their task queue in the thread step; an NIO event loop also needs
	// socket readiness processed after each drain (javaNet.ts does this through the same hook)
	pub executor_step_hook: Option<Rc<dyn Fn(&mut Vm, Ref) -> JResult<()>>>,
	// threads with no built-in pump stay parked unless this supplies a cooperative step
	pub thread_start_hook: Option<Rc<ThreadStartHook>>,
	pub lwjgl: Option<crate::lwjgl::Shared>,
	pub audio: Option<crate::al::SharedAudio>,
	pub prof: Option<Box<Prof>>,
	// fetches the bytes of a lazily registered guest file (st.vfs_lazy) by guest path
	pub file_provider: Option<Box<dyn FnMut(&str) -> Option<Vec<u8>>>>,
	pub gc_threshold: usize,
	// compiled-code scratch: helper results, a pending throw, and the slot index of the frame base
	pub jit_ret: u64,
	pub arg_buf: Vec<Value>,
	pub jit_throw: Option<Throw>,
	pub jit_base: u64,
	pub gc_min_threshold: usize,
	pub gc_stats: crate::gc::GcStats,
	pub st: crate::natives::NativeState,
	pub jit: Option<Box<crate::jit::Jit>>,
	stack: *mut u64,
	stack_len: usize,
	pub sp: usize,
	// well-known symbols
	pub sym_string_value: Sym,
	pub sym_detail_message: Sym,
	pub sym_init: Sym,
	pub sym_clinit_key: Sym,
	pub string_class: Option<ClassId>,
	pub char_array_class: Option<ClassId>,
}

impl Drop for Vm {
	fn drop(&mut self) {
		// SAFETY: allocated in Vm::new from a Vec of exactly stack_len slots
		unsafe {
			drop(Vec::from_raw_parts(self.stack, self.stack_len, self.stack_len));
		}
	}
}

pub fn default_for_kind(k: Kind) -> Value {
	match k {
		Kind::Long => Value::Long(0),
		Kind::Float => Value::Float(0.0),
		Kind::Double => Value::Double(0.0),
		Kind::Ref => NULL,
		Kind::Void => Value::Void,
		_ => Value::Int(0),
	}
}

#[inline]
pub fn value_to_slot(v: Value, k: Kind) -> u64 {
	match k {
		Kind::Long => v.j() as u64,
		Kind::Float => v.f().to_bits() as u64,
		Kind::Double => v.d().to_bits(),
		Kind::Ref => match v {
			Value::Ref(r) => Ref::slot(r),
			_ => 0,
		},
		Kind::Void => 0,
		Kind::Boolean | Kind::Byte | Kind::Char | Kind::Short | Kind::Int => v.i() as u32 as u64,
	}
}

#[inline]
pub fn slot_to_value(s: u64, k: Kind) -> Value {
	match k {
		Kind::Long => Value::Long(s as i64),
		Kind::Float => Value::Float(f32::from_bits(s as u32)),
		Kind::Double => Value::Double(f64::from_bits(s)),
		Kind::Ref => Value::Ref(Ref::from_slot(s)),
		Kind::Void => Value::Void,
		_ => Value::Int(s as u32 as i32),
	}
}

pub fn java_name(internal: &str) -> String {
	internal.replace('/', ".")
}

impl Vm {
	pub fn new(classpath: ClassPath, opts: VmOptions) -> Vm {
		let mut stack_vec = vec![0u64; opts.stack_slots];
		let stack = stack_vec.as_mut_ptr();
		let stack_len = stack_vec.len();
		std::mem::forget(stack_vec);
		let mut syms = Interner::default();
		let sym_string_value = syms.intern("value:[C");
		let sym_detail_message = syms.intern("detailMessage:Ljava/lang/String;");
		let sym_init = syms.intern("<init>");
		let sym_clinit_key = syms.intern("<clinit>()V");
		let mut vm = Vm {
			classpath,
			syms,
			classes: Vec::new(),
			class_by_name: FxHashMap::default(),
			methods: Vec::new(),
			natives: Vec::new(),
			native_by_key: FxHashMap::default(),
			heap: Heap::new(),
			interned: FxHashMap::default(),
			sysprop_keys: Vec::new(),
			sysprops: FxHashMap::default(),
			stats: Stats::default(),
			jit_threshold: opts.jit_threshold.max(1),
			max_instructions: opts.max_instructions,
			jit_enabled: opts.jit,
			stdout: Box::new(|t| println!("{t}")),
			stderr: Box::new(|t| eprintln!("{t}")),
			frames: Vec::with_capacity(1024),
			coop_threads: Vec::new(),
			current_thread: None,
			pinned: Vec::new(),
			native_depth: 0,
			on_thread_start: None,
			executor_step_hook: None,
			thread_start_hook: None,
			lwjgl: None,
			audio: None,
			prof: None,
			file_provider: None,
			gc_threshold: 1 << 20,
			jit_ret: 0,
			arg_buf: Vec::with_capacity(16),
			jit_throw: None,
			jit_base: 0,
			gc_min_threshold: 1 << 20,
			gc_stats: Default::default(),
			st: crate::natives::NativeState::default(),
			jit: None,
			stack,
			stack_len,
			sp: 0,
			sym_string_value,
			sym_detail_message,
			sym_init,
			sym_clinit_key,
			string_class: None,
			char_array_class: None,
		};
		// class id 0 is reserved so a zeroed ClassId never names a real class
		let placeholder = vm.make_class("<none>", None, Vec::new(), None, 0);
		vm.classes.push(placeholder);
		let defaults: [(&str, &str); 37] = [
			("java.version", "1.8.0_472-vibeDOS"),
			("java.vendor", "vibeDOS Temurin 8"),
			("java.home", "C:\\jre"),
			("java.specification.version", "1.8"),
			("java.vm.version", "25.472-b01"),
			("java.vm.name", "vibeDOS HotSpot(TM) 64-Bit Server VM"),
			("java.class.version", "52.0"),
			("os.name", "Windows 10"),
			("os.arch", "amd64"),
			("os.version", "10.0"),
			("file.separator", "\\"),
			("path.separator", ";"),
			("line.separator", "\r\n"),
			("file.encoding", "UTF-8"),
			("sun.jnu.encoding", "UTF-8"),
			("sun.stdout.encoding", "UTF-8"),
			("sun.stderr.encoding", "UTF-8"),
			("sun.io.unicode.encoding", "UnicodeLittle"),
			("sun.cpu.endian", "little"),
			("sun.arch.data.model", "64"),
			("user.name", "Player"),
			("user.home", "C:\\Users\\Player"),
			("user.dir", "C:\\Users\\Player\\.minecraft"),
			("user.language", "en"),
			("user.country", "US"),
			("user.timezone", "UTC"),
			("java.io.tmpdir", "C:\\Temp"),
			("java.specification.name", "Java Platform API Specification"),
			("java.specification.vendor", "Oracle Corporation"),
			("java.vm.specification.version", "1.8"),
			("java.vm.vendor", "vibeDOS"),
			("java.runtime.name", "vibeDOS Runtime Environment"),
			("java.runtime.version", "1.8.0_472-vibeDOS-b01"),
			("java.class.path", ""),
			("java.library.path", ""),
			("java.ext.dirs", ""),
			("sun.boot.class.path", ""),
		];
		// the first 27 entries are the TS defaults in order; the rest fill gaps rt.jar code reads
		for (k, v) in defaults.iter().take(27) {
			vm.set_sysprop(k, v);
		}
		// Method.invoke would switch to generated accessor classes after 15 calls; this VM cannot
		// define classes at runtime, so keep the native accessor (paulscode reflects per buffer)
		vm.set_sysprop("sun.reflect.inflationThreshold", "2147483647");
		for (k, v) in opts.system_properties {
			vm.set_sysprop(&k, &v);
		}
		if vm.jit_enabled {
			vm.jit = crate::jit::Jit::new().map(Box::new);
			if vm.jit.is_none() {
				vm.jit_enabled = false;
			}
		}
		crate::natives::register_core(&mut vm);
		vm
	}

	pub fn set_sysprop(&mut self, k: &str, v: &str) -> Option<String> {
		let prev = self.sysprops.insert(k.to_string(), v.to_string());
		if prev.is_none() {
			self.sysprop_keys.push(k.to_string());
		}
		prev
	}

	pub fn set_stdout(&mut self, f: impl FnMut(&str) + 'static) {
		self.stdout = Box::new(f);
	}

	pub fn set_stderr(&mut self, f: impl FnMut(&str) + 'static) {
		self.stderr = Box::new(f);
	}

	pub fn out(&mut self, s: &str) {
		(self.stdout)(s);
	}

	pub fn err(&mut self, s: &str) {
		(self.stderr)(s);
	}

	// ---- symbols ----

	#[inline]
	pub fn sym(&mut self, s: &str) -> Sym {
		self.syms.intern(s)
	}

	#[inline]
	pub fn sym_str(&self, s: Sym) -> Arc<str> {
		self.syms.get(s).clone()
	}

	// ---- natives ----

	pub fn register_native(
		&mut self,
		class: &str,
		name: &str,
		desc: &str,
		f: impl Fn(&mut Vm, &[Value]) -> JResult<Value> + 'static,
	) {
		let norm = class.replace('.', "/");
		let key = self.sym(&format!("{norm}.{name}{desc}"));
		let id = NativeId(self.natives.len() as u32);
		self.natives.push(Rc::new(f));
		self.native_by_key.insert(key, id);
		if !self.classes.is_empty() {
			self.flush_dispatch_caches();
		}
	}

	pub fn flush_dispatch_caches(&mut self) {
		for c in &mut self.classes {
			c.vtable.clear();
			c.static_cache.clear();
			c.special_cache.clear();
			for e in &mut c.cp_cache {
				if matches!(e, CpCache::Invoke(_)) {
					*e = CpCache::None;
				}
			}
		}
	}

	pub fn find_native(&mut self, class: &str, name: &str, desc: &str) -> Option<NativeId> {
		let k = format!("{class}.{name}{desc}");
		if let Some(s) = self.syms.lookup(&k) {
			if let Some(&id) = self.native_by_key.get(&s) {
				return Some(id);
			}
		}
		let w = format!("{class}.{name}*");
		let s = self.syms.lookup(&w)?;
		self.native_by_key.get(&s).copied()
	}

	// ---- class loading ----

	fn make_class(
		&mut self,
		name: &str,
		super_class: Option<ClassId>,
		interfaces: Vec<ClassId>,
		cf: Option<Arc<ClassFile>>,
		access_flags: u16,
	) -> Class {
		let name_sym = self.sym(name);
		Class {
			id: ClassId(self.classes.len() as u32),
			name: Arc::from(name),
			name_sym,
			super_class,
			interfaces,
			cf,
			access_flags,
			is_array: false,
			is_primitive: false,
			is_interface: access_flags & ACC_INTERFACE != 0,
			component: None,
			inst_slots: Vec::new(),
			declared_fields: FxHashMap::default(),
			field_by_key: FxHashMap::default(),
			statics: Vec::new(),
			static_kinds: Vec::new(),
			static_map: FxHashMap::default(),
			methods: FxHashMap::default(),
			method_list: Vec::new(),
			vtable: FxHashMap::default(),
			static_cache: FxHashMap::default(),
			special_cache: FxHashMap::default(),
			assignable: FxHashMap::default(),
			cp_cache: Vec::new(),
			init: InitState::Uninit,
			class_object: None,
		}
	}

	#[inline]
	pub fn class(&self, id: ClassId) -> &Class {
		&self.classes[id.0 as usize]
	}

	#[inline]
	pub fn class_mut(&mut self, id: ClassId) -> &mut Class {
		&mut self.classes[id.0 as usize]
	}

	pub fn find_loaded(&self, name: &str) -> Option<ClassId> {
		let s = self.syms.lookup(name)?;
		self.class_by_name.get(&s).copied()
	}

	pub fn load_class(&mut self, name: &str) -> ClassId {
		if let Some(id) = self.find_loaded(name) {
			return id;
		}
		if name.contains('.') {
			let norm = name.replace('.', "/");
			return self.load_class(&norm);
		}
		let name_sym = self.sym(name);
		let b = name.as_bytes();
		if b.len() == 1 && b"BCDFIJSZV".contains(&b[0]) {
			let mut c = self.make_class(name, None, Vec::new(), None, 0x0411);
			c.is_primitive = true;
			c.init = InitState::Done;
			let id = c.id;
			self.classes.push(c);
			self.class_by_name.insert(name_sym, id);
			return id;
		}
		if b.first() == Some(&b'[') {
			let obj = self.load_class("java/lang/Object");
			let mut c = self.make_class(name, Some(obj), Vec::new(), None, 0x0411);
			c.is_array = true;
			c.component = Some(Arc::from(&name[1..]));
			c.init = InitState::Done;
			let id = c.id;
			self.classes.push(c);
			self.class_by_name.insert(name_sym, id);
			self.stats.classes_loaded += 1;
			if name == "[C" {
				self.char_array_class = Some(id);
			}
			return id;
		}
		let Some(cf) = self.classpath.load_class(name) else {
			// stub for JDK classes that natives provide, or optional libraries
			let sup = if name == "java/lang/Object" { None } else { Some(self.load_class("java/lang/Object")) };
			let c = self.make_class(name, sup, Vec::new(), None, 0x0001);
			let id = c.id;
			self.classes.push(c);
			self.class_by_name.insert(name_sym, id);
			self.stats.classes_loaded += 1;
			if name == "java/lang/String" {
				self.string_class = Some(id);
			}
			crate::natives::init_stub_statics(self, id);
			self.class_mut(id).init = InitState::Done;
			return id;
		};
		let sup = cf.super_class.clone().map(|s| self.load_class(&s));
		let ifaces: Vec<ClassId> = cf.interfaces.clone().iter().map(|i| self.load_class(i)).collect();
		// a super class load can re-enter and load this class through a cycle
		if let Some(id) = self.class_by_name.get(&name_sym) {
			return *id;
		}
		let mut c = self.make_class(name, sup, ifaces, Some(cf.clone()), cf.access_flags);
		c.cp_cache = vec![CpCache::None; cf.cp.len()];
		let id = c.id;
		if let Some(s) = sup {
			c.inst_slots = self.class(s).inst_slots.clone();
			c.field_by_key = self.class(s).field_by_key.clone();
		}
		self.classes.push(c);
		self.class_by_name.insert(name_sym, id);
		self.stats.classes_loaded += 1;
		if name == "java/lang/String" {
			self.string_class = Some(id);
		}

		for f in &cf.fields {
			let key = self.sym(&format!("{}:{}", f.name, f.descriptor));
			let kind = Kind::from_desc(&f.descriptor);
			if f.access_flags & ACC_STATIC != 0 {
				let mut v = value_to_slot(default_for_kind(kind), kind);
				if f.constant_value_index > 0 {
					match cf.cp.get(f.constant_value_index as usize) {
						Some(Cp::Integer(i)) => v = value_to_slot(Value::Int(*i), kind),
						Some(Cp::Float(x)) => v = value_to_slot(Value::Float(*x), kind),
						Some(Cp::Long(x)) => v = value_to_slot(Value::Long(*x), kind),
						Some(Cp::Double(x)) => v = value_to_slot(Value::Double(*x), kind),
						Some(Cp::String(si)) => {
							let s = cf.utf8(*si).map(|s| s.to_string()).unwrap_or_default();
							if let Ok(r) = self.new_string(&s) {
								v = Ref::slot(Some(r));
							}
						}
						_ => {}
					}
				}
				let c = self.class_mut(id);
				let slot = c.statics.len() as u32;
				c.statics.push(v);
				c.static_kinds.push(kind);
				c.static_map.insert(key, slot);
			} else {
				let c = self.class_mut(id);
				let slot = c.inst_slots.len() as u32;
				c.inst_slots.push(FieldSlot { key, kind });
				c.declared_fields.insert(key, slot);
				c.field_by_key.entry(key).or_insert(slot);
			}
		}
		for m in &cf.methods {
			let key = self.sym(&format!("{}{}", m.name, m.descriptor));
			let md = Rc::new(parse_method_descriptor(&m.descriptor).unwrap_or(MethodDescriptor {
				params: Vec::new(),
				kinds: Vec::new(),
				ret: Arc::from("V"),
				ret_kind: Kind::Void,
				param_slots: 0,
			}));
			let code = m.code.as_ref().map(|c| CodeInfo {
				start: c.code.start,
				len: c.code.len(),
				max_stack: c.max_stack,
				max_locals: c.max_locals,
				handlers: c
					.exception_table
					.iter()
					.map(|e| Handler {
						start: e.start_pc,
						end: e.end_pc,
						handler: e.handler_pc,
						catch: e.catch_type.as_ref().map(|n| self.syms.intern(n)),
					})
					.collect(),
			});
			let is_static = m.access_flags & ACC_STATIC != 0;
			let mid = MethodId(self.methods.len() as u32);
			self.methods.push(Method {
				class: id,
				name: m.name.clone(),
				desc: m.descriptor.clone(),
				key,
				access: m.access_flags,
				arg_slots: md.param_slots + if is_static { 0 } else { 1 },
				md,
				cf: Some(cf.clone()),
				code,
				invocations: 0,
				jit: None,
				jit_failed: false,
			});
			let c = self.class_mut(id);
			c.methods.insert(key, mid);
			c.method_list.push(mid);
		}
		id
	}

	// a class with no bytecode implementing the given interfaces; its methods are natives
	pub fn define_synthetic_class(&mut self, name: &str, interfaces: Vec<ClassId>) -> ClassId {
		self.define_synthetic_subclass(name, "java/lang/Object", interfaces)
	}

	pub fn define_synthetic_subclass(&mut self, name: &str, sup: &str, interfaces: Vec<ClassId>) -> ClassId {
		if let Some(id) = self.find_loaded(name) {
			return id;
		}
		let obj = self.load_class(sup);
		let mut c = self.make_class(name, Some(obj), interfaces, None, 0x0011);
		c.init = InitState::Done;
		let id = c.id;
		let s = c.name_sym;
		self.classes.push(c);
		self.class_by_name.insert(s, id);
		id
	}

	pub fn ensure_initialized(&mut self, id: ClassId) -> JResult<()> {
		let c = self.class(id);
		if c.init != InitState::Uninit {
			return Ok(());
		}
		let sup = c.super_class;
		self.class_mut(id).init = InitState::Initializing;
		if let Some(s) = sup {
			if self.class(s).init != InitState::Done {
				self.ensure_initialized(s)?;
			}
		}
		let clinit = self.class(id).methods.get(&self.sym_clinit_key).copied();
		if let Some(m) = clinit {
			self.execute_method(m, &[])?;
		}
		self.class_mut(id).init = InitState::Done;
		crate::natives::after_class_init(self, id)?;
		Ok(())
	}

	// ---- objects ----

	pub fn new_object(&mut self, id: ClassId) -> JResult<Ref> {
		if self.class(id).init == InitState::Uninit {
			self.ensure_initialized(id)?;
		}
		let n = self.class(id).inst_slots.len();
		let body = Body::Fields(vec![0u64; n].into_boxed_slice());
		Ok(self.heap.alloc(id, body, None))
	}

	pub fn create_object(&mut self, class: &str, native: Option<NativeData>) -> JResult<Ref> {
		let id = self.load_class(class);
		let r = self.new_object(id)?;
		if let Some(n) = native {
			self.heap.get_mut(r).native = Some(Box::new(n));
		}
		Ok(r)
	}

	pub fn set_native(&mut self, r: Ref, n: NativeData) {
		self.heap.get_mut(r).native = Some(Box::new(n));
	}

	pub fn native(&self, r: Ref) -> Option<&NativeData> {
		self.heap.get(r).native.as_deref()
	}

	pub fn native_mut(&mut self, r: Ref) -> Option<&mut NativeData> {
		self.heap.get_mut(r).native.as_deref_mut()
	}

	pub fn native_any<T: 'static>(&self, r: Ref) -> Option<&T> {
		match self.native(r) {
			Some(NativeData::Any(b)) => b.downcast_ref::<T>(),
			_ => None,
		}
	}

	pub fn native_any_mut<T: 'static>(&mut self, r: Ref) -> Option<&mut T> {
		match self.native_mut(r) {
			Some(NativeData::Any(b)) => b.downcast_mut::<T>(),
			_ => None,
		}
	}

	pub fn obj_class(&self, r: Ref) -> ClassId {
		self.heap.get(r).class
	}

	pub fn class_name_of(&self, r: Ref) -> Arc<str> {
		self.class(self.obj_class(r)).name.clone()
	}

	pub fn class_of_class_object(&self, r: Option<Ref>) -> Option<ClassId> {
		match self.native(r?) {
			Some(NativeData::Class(c)) => Some(*c),
			_ => None,
		}
	}

	// field by "name:desc" key, topmost declaration first, then the extra map
	pub fn get_field_sym(&self, r: Ref, key: Sym, kind: Kind) -> Value {
		let o = self.heap.get(r);
		if let Body::Fields(f) = &o.body {
			if let Some(&slot) = self.class(o.class).field_by_key.get(&key) {
				if let Some(v) = f.get(slot as usize) {
					return slot_to_value(*v, kind);
				}
			}
		}
		if let Some(ex) = &o.extra {
			if let Some(v) = ex.get(&key) {
				return *v;
			}
		}
		default_for_kind(kind)
	}

	pub fn get_field(&mut self, r: Ref, name: &str, desc: &str) -> Value {
		let key = self.sym(&format!("{name}:{desc}"));
		self.get_field_sym(r, key, Kind::from_desc(desc))
	}

	pub fn has_field_value(&mut self, r: Ref, name: &str, desc: &str) -> bool {
		let key = self.sym(&format!("{name}:{desc}"));
		let o = self.heap.get(r);
		if let Body::Fields(f) = &o.body {
			if let Some(&slot) = self.class(o.class).field_by_key.get(&key) {
				return (slot as usize) < f.len();
			}
		}
		o.extra.as_ref().is_some_and(|e| e.contains_key(&key))
	}

	pub fn set_field_sym(&mut self, r: Ref, key: Sym, kind: Kind, v: Value) {
		let class = self.heap.get(r).class;
		let slot = self.class(class).field_by_key.get(&key).copied();
		let o = self.heap.get_mut(r);
		if let (Some(slot), Body::Fields(f)) = (slot, &mut o.body) {
			if let Some(s) = f.get_mut(slot as usize) {
				*s = value_to_slot(v, kind);
				return;
			}
		}
		o.extra.get_or_insert_with(Default::default).insert(key, v);
	}

	pub fn set_field(&mut self, r: Ref, name: &str, desc: &str, v: Value) {
		let key = self.sym(&format!("{name}:{desc}"));
		self.set_field_sym(r, key, Kind::from_desc(desc), v);
	}

	pub fn field_ref(&mut self, r: Ref, name: &str, desc: &str) -> Option<Ref> {
		self.get_field(r, name, desc).r()
	}

	// ---- statics ----

	fn find_static(&mut self, id: ClassId, key: Sym) -> JResult<Option<(ClassId, u32)>> {
		let mut cur = Some(id);
		while let Some(c) = cur {
			if let Some(&slot) = self.class(c).static_map.get(&key) {
				return Ok(Some((c, slot)));
			}
			let ifaces = self.class(c).interfaces.clone();
			for i in ifaces {
				if let Some(hit) = self.find_iface_static(i, key)? {
					return Ok(Some(hit));
				}
			}
			cur = self.class(c).super_class;
		}
		Ok(None)
	}

	fn find_iface_static(&mut self, id: ClassId, key: Sym) -> JResult<Option<(ClassId, u32)>> {
		if self.class(id).init == InitState::Uninit {
			self.ensure_initialized(id)?;
		}
		if let Some(&slot) = self.class(id).static_map.get(&key) {
			return Ok(Some((id, slot)));
		}
		let ifaces = self.class(id).interfaces.clone();
		for i in ifaces {
			if let Some(hit) = self.find_iface_static(i, key)? {
				return Ok(Some(hit));
			}
		}
		Ok(None)
	}

	pub fn add_static_slot(&mut self, id: ClassId, key: Sym, kind: Kind) -> u32 {
		let c = self.class_mut(id);
		let slot = c.statics.len() as u32;
		c.statics.push(value_to_slot(default_for_kind(kind), kind));
		c.static_kinds.push(kind);
		c.static_map.insert(key, slot);
		slot
	}

	pub fn resolve_static(&mut self, id: ClassId, name: &str, desc: &str) -> JResult<StaticRes> {
		if self.class(id).init == InitState::Uninit {
			self.ensure_initialized(id)?;
		}
		let key = self.sym(&format!("{name}:{desc}"));
		let kind = Kind::from_desc(desc);
		let (decl, slot) = match self.find_static(id, key)? {
			Some(hit) => hit,
			None => (id, self.add_static_slot(id, key, kind)),
		};
		Ok(StaticRes { ref_class: id, decl, slot, kind })
	}

	pub fn get_static(&mut self, class: &str, name: &str, desc: &str) -> JResult<Value> {
		let id = self.load_class(class);
		let r = self.resolve_static(id, name, desc)?;
		Ok(slot_to_value(self.class(r.decl).statics[r.slot as usize], r.kind))
	}

	pub fn put_static(&mut self, class: &str, name: &str, desc: &str, v: Value) -> JResult<()> {
		let id = self.load_class(class);
		if self.class(id).init == InitState::Uninit {
			self.ensure_initialized(id)?;
		}
		// TS putStaticField writes the referenced class map directly
		let key = self.sym(&format!("{name}:{desc}"));
		let kind = Kind::from_desc(desc);
		let slot = match self.class(id).static_map.get(&key) {
			Some(&s) => s,
			None => self.add_static_slot(id, key, kind),
		};
		self.class_mut(id).statics[slot as usize] = value_to_slot(v, kind);
		Ok(())
	}

	// set a static on a class without running its initializer (TS initStubStatics / natives)
	pub fn set_static_raw(&mut self, id: ClassId, name: &str, desc: &str, v: Value) {
		let key = self.sym(&format!("{name}:{desc}"));
		let kind = Kind::from_desc(desc);
		let slot = match self.class(id).static_map.get(&key) {
			Some(&s) => s,
			None => self.add_static_slot(id, key, kind),
		};
		self.class_mut(id).statics[slot as usize] = value_to_slot(v, kind);
	}

	pub fn get_static_raw(&mut self, id: ClassId, name: &str, desc: &str) -> Value {
		let key = self.sym(&format!("{name}:{desc}"));
		let kind = Kind::from_desc(desc);
		match self.class(id).static_map.get(&key) {
			Some(&s) => slot_to_value(self.class(id).statics[s as usize], kind),
			None => default_for_kind(kind),
		}
	}

	// ---- arrays ----

	pub fn new_array(&mut self, desc: &str, data: ArrayData) -> Ref {
		let id = self.load_class(desc);
		self.heap.alloc(id, Body::Array(data), None)
	}

	pub fn new_prim_array(&mut self, atype: u8, len: i32) -> JResult<Ref> {
		if len < 0 {
			return Err(self.throwable("java/lang/NegativeArraySizeException", Some(&len.to_string())));
		}
		let n = len as usize;
		let (desc, data) = match atype {
			4 => ("[Z", ArrayData::Byte(vec![0; n].into())),
			5 => ("[C", ArrayData::Char(vec![0; n].into())),
			6 => ("[F", ArrayData::Float(vec![0.0; n].into())),
			7 => ("[D", ArrayData::Double(vec![0.0; n].into())),
			8 => ("[B", ArrayData::Byte(vec![0; n].into())),
			9 => ("[S", ArrayData::Short(vec![0; n].into())),
			10 => ("[I", ArrayData::Int(vec![0; n].into())),
			11 => ("[J", ArrayData::Long(vec![0; n].into())),
			_ => return Err(Throw::Fatal(format!("Invalid primitive array type {atype}"))),
		};
		Ok(self.new_array(desc, data))
	}

	pub fn new_obj_array(&mut self, elem: &str, len: i32) -> JResult<Ref> {
		if len < 0 {
			return Err(self.throwable("java/lang/NegativeArraySizeException", Some(&len.to_string())));
		}
		let desc = if elem.starts_with('[') { format!("[{elem}") } else { format!("[L{elem};") };
		Ok(self.new_array(&desc, ArrayData::Ref(vec![None; len as usize].into())))
	}

	pub fn new_multi_array(&mut self, desc: &str, dims: &[i32]) -> JResult<Ref> {
		let len = dims[0];
		let elem = &desc[1..];
		if dims.len() == 1 {
			let atype = match elem {
				"Z" => 4,
				"C" => 5,
				"F" => 6,
				"D" => 7,
				"B" => 8,
				"S" => 9,
				"I" => 10,
				"J" => 11,
				_ => 0,
			};
			if atype != 0 {
				return self.new_prim_array(atype, len);
			}
			let cn = if elem.starts_with('L') && elem.ends_with(';') { &elem[1..elem.len() - 1] } else { elem };
			return self.new_obj_array(cn, len);
		}
		let arr = self.new_obj_array(elem, len)?;
		for i in 0..len.max(0) as usize {
			let sub = self.new_multi_array(elem, &dims[1..])?;
			if let Body::Array(ArrayData::Ref(a)) = &mut self.heap.get_mut(arr).body {
				a[i] = Some(sub);
			}
		}
		Ok(arr)
	}

	pub fn array(&self, r: Ref) -> Option<&ArrayData> {
		match &self.heap.get(r).body {
			Body::Array(a) => Some(a),
			_ => None,
		}
	}

	pub fn array_mut(&mut self, r: Ref) -> Option<&mut ArrayData> {
		match &mut self.heap.get_mut(r).body {
			Body::Array(a) => Some(a),
			_ => None,
		}
	}

	pub fn array_len(&mut self, v: Option<Ref>) -> JResult<i32> {
		match v.and_then(|r| self.array(r)) {
			Some(a) => Ok(a.len() as i32),
			None => Err(self.throwable("java/lang/NullPointerException", Some("arraylength"))),
		}
	}

	pub fn new_byte_array(&mut self, bytes: &[u8]) -> Ref {
		let data: Box<[i8]> = bytes.iter().map(|&b| b as i8).collect();
		self.new_array("[B", ArrayData::Byte(data))
	}

	pub fn byte_array(&self, r: Option<Ref>) -> Option<&[i8]> {
		match self.array(r?)? {
			ArrayData::Byte(a) => Some(a),
			_ => None,
		}
	}

	pub fn byte_array_mut(&mut self, r: Option<Ref>) -> Option<&mut [i8]> {
		match self.array_mut(r?)? {
			ArrayData::Byte(a) => Some(a),
			_ => None,
		}
	}

	pub fn ref_array(&self, r: Option<Ref>) -> Option<&[Option<Ref>]> {
		match self.array(r?)? {
			ArrayData::Ref(a) => Some(a),
			_ => None,
		}
	}

	pub fn new_ref_array_from(&mut self, elem: &str, items: &[Option<Ref>]) -> JResult<Ref> {
		let r = self.new_obj_array(elem, items.len() as i32)?;
		if let Some(ArrayData::Ref(a)) = self.array_mut(r) {
			a.copy_from_slice(items);
		}
		Ok(r)
	}

	// ---- strings ----

	pub fn new_string(&mut self, s: &str) -> JResult<Ref> {
		let units: Vec<u16> = s.encode_utf16().collect();
		self.new_string_utf16(&units)
	}

	pub fn new_string_utf16(&mut self, units: &[u16]) -> JResult<Ref> {
		let sc = match self.string_class {
			Some(c) => c,
			None => self.load_class("java/lang/String"),
		};
		let obj = self.new_object(sc)?;
		let chars = self.new_array("[C", ArrayData::Char(units.into()));
		let key = self.sym_string_value;
		self.set_field_sym(obj, key, Kind::Ref, Value::Ref(Some(chars)));
		Ok(obj)
	}

	pub fn intern_utf16(&mut self, units: &[u16]) -> JResult<Ref> {
		if let Some(&r) = self.interned.get(units) {
			return Ok(r);
		}
		let r = self.new_string_utf16(units)?;
		self.interned.insert(units.to_vec(), r);
		Ok(r)
	}

	pub fn intern_string(&mut self, s: &str) -> JResult<Ref> {
		let units: Vec<u16> = s.encode_utf16().collect();
		self.intern_utf16(&units)
	}

	pub fn string_units(&self, r: Ref) -> Option<Vec<u16>> {
		let key = self.sym_string_value;
		let v = self.get_field_sym(r, key, Kind::Ref).r()?;
		match self.array(v)? {
			ArrayData::Char(c) => Some(c.to_vec()),
			_ => None,
		}
	}

	pub fn is_string(&self, r: Ref) -> bool {
		Some(self.obj_class(r)) == self.string_class
	}

	// TS extractString: null -> "null", numbers -> decimal text, String -> its chars,
	// other objects -> name@id
	pub fn extract_string(&self, v: Value) -> String {
		match v {
			Value::Ref(None) | Value::Void => "null".into(),
			Value::Int(i) => i.to_string(),
			Value::Long(l) => l.to_string(),
			Value::Float(f) => crate::natives::js_number_string(f as f64),
			Value::Double(d) => crate::natives::js_number_string(d),
			Value::Ref(Some(r)) => {
				if let Some(NativeData::Text(s)) = self.native(r) {
					return s.clone();
				}
				if let Some(u) = self.string_units(r) {
					return String::from_utf16_lossy(&u);
				}
				format!("{}@{}", self.class_name_of(r), self.heap.get(r).id)
			}
		}
	}

	pub fn str_of(&self, r: Option<Ref>) -> String {
		self.extract_string(Value::Ref(r))
	}

	// ---- class objects and throwables ----

	pub fn class_object(&mut self, id: ClassId) -> JResult<Ref> {
		if let Some(r) = self.class(id).class_object {
			return Ok(r);
		}
		let r = self.create_object("java/lang/Class", Some(NativeData::Class(id)))?;
		self.class_mut(id).class_object = Some(r);
		Ok(r)
	}

	pub fn throwable(&mut self, class: &str, msg: Option<&str>) -> Throw {
		match self.try_throwable(class, msg) {
			Ok(r) => Throw::Java(r),
			Err(e) => e,
		}
	}

	fn try_throwable(&mut self, class: &str, msg: Option<&str>) -> JResult<Ref> {
		let frames: Vec<MethodId> = self.frames.iter().rev().copied().collect();
		let r = self.create_object(class, Some(NativeData::Frames(frames)))?;
		if let Some(m) = msg {
			let s = self.new_string(m)?;
			let k = self.sym_detail_message;
			self.set_field_sym(r, k, Kind::Ref, Value::Ref(Some(s)));
		}
		Ok(r)
	}

	pub fn npe(&mut self, what: &str) -> Throw {
		self.throwable("java/lang/NullPointerException", Some(what))
	}

	// Describe a throw for host-side logs: "class: message" plus up to 12 frames.
	pub fn describe_throw(&mut self, t: &Throw) -> String {
		match t {
			Throw::Fatal(s) => s.clone(),
			Throw::Java(r) => {
				let r = *r;
				let name = java_name(&self.class_name_of(r));
				let k = self.sym_detail_message;
				let msg = self.get_field_sym(r, k, Kind::Ref);
				let mut out = if msg.is_null() { name } else { format!("{name}: {}", self.extract_string(msg)) };
				if let Some(NativeData::Frames(f)) = self.native(r) {
					for m in f.iter().take(12) {
						let mm = &self.methods[m.0 as usize];
						out.push_str(&format!("\n    at {}.{}{}", self.class(mm.class).name, mm.name, mm.desc));
					}
				}
				out
			}
		}
	}

	// ---- type checks ----

	pub fn is_assignable_name(&mut self, target: &str, src: ClassId) -> bool {
		let t = self.sym(target);
		self.is_assignable(t, src)
	}

	pub fn is_assignable(&mut self, target: Sym, src: ClassId) -> bool {
		let c = self.class(src);
		if c.name_sym == target {
			return true;
		}
		if let Some(&v) = c.assignable.get(&target) {
			return v;
		}
		let tname = self.sym_str(target);
		if &*tname == "java/lang/Object" {
			return true;
		}
		let mut result = false;
		if c.is_array {
			let scomp = c.component.clone().unwrap_or_else(|| Arc::from(""));
			if let Some(tcomp) = tname.strip_prefix('[') {
				if *tcomp == *scomp {
					result = true;
				} else if tcomp.starts_with('L') && (scomp.starts_with('L') || scomp.starts_with('[')) {
					let tc = &tcomp[1..tcomp.len() - 1];
					let sc_name = if scomp.starts_with('L') { scomp[1..scomp.len() - 1].to_string() } else { scomp.to_string() };
					let sc = self.load_class(&sc_name);
					result = self.is_assignable_name(tc, sc);
				} else if tcomp.starts_with('[') && scomp.starts_with('[') {
					let sc = self.load_class(&scomp);
					result = self.is_assignable_name(tcomp, sc);
				}
			} else if &*tname == "java/lang/Cloneable" || &*tname == "java/io/Serializable" {
				result = true;
			}
		}
		if !result {
			let mut cur = Some(src);
			'outer: while let Some(cc) = cur {
				if self.class(cc).name_sym == target {
					result = true;
					break;
				}
				let ifaces = self.class(cc).interfaces.clone();
				for i in ifaces {
					if self.is_assignable(target, i) {
						result = true;
						break 'outer;
					}
				}
				cur = self.class(cc).super_class;
			}
		}
		self.class_mut(src).assignable.insert(target, result);
		result
	}

	pub fn instance_of(&mut self, v: Option<Ref>, target: &str) -> bool {
		match v {
			None => false,
			Some(r) => {
				let c = self.obj_class(r);
				self.is_assignable_name(target, c)
			}
		}
	}

	// ---- method resolution ----

	pub fn resolve_method(&mut self, id: ClassId, key: Sym) -> Option<MethodId> {
		let mut cur = Some(id);
		while let Some(c) = cur {
			if let Some(&m) = self.class(c).methods.get(&key) {
				return Some(m);
			}
			cur = self.class(c).super_class;
		}
		self.resolve_default_method(id, key)
	}

	// Java 8 default methods: interfaces of the class and of every superclass, breadth first
	fn resolve_default_method(&mut self, id: ClassId, key: Sym) -> Option<MethodId> {
		let mut queue: std::collections::VecDeque<ClassId> = std::collections::VecDeque::new();
		let mut cur = Some(id);
		while let Some(c) = cur {
			queue.extend(self.class(c).interfaces.iter().copied());
			cur = self.class(c).super_class;
		}
		let mut seen = rustc_hash::FxHashSet::default();
		let mut abstract_hit = None;
		while let Some(i) = queue.pop_front() {
			if !seen.insert(i) {
				continue;
			}
			if let Some(&m) = self.class(i).methods.get(&key) {
				if self.methods[m.0 as usize].code.is_some() {
					return Some(m);
				}
				abstract_hit.get_or_insert(m);
			}
			queue.extend(self.class(i).interfaces.iter().copied());
		}
		abstract_hit
	}

	pub fn method_key(&mut self, name: &str, desc: &str) -> Sym {
		self.sym(&format!("{name}{desc}"))
	}

	pub fn resolve_static_target(&mut self, id: ClassId, name: &str, desc: &str, key: Sym) -> Target {
		if let Some(t) = self.class(id).static_cache.get(&key) {
			return *t;
		}
		let cname = self.class(id).name.clone();
		let t = if let Some(n) = self.find_native(&cname, name, desc) {
			Target::Native(n)
		} else if let Some(m) = self.resolve_method(id, key) {
			Target::Method(m)
		} else {
			Target::Missing
		};
		self.class_mut(id).static_cache.insert(key, t);
		t
	}

	pub fn resolve_special_target(&mut self, id: ClassId, name: &str, desc: &str, key: Sym) -> Target {
		if let Some(t) = self.class(id).special_cache.get(&key) {
			return *t;
		}
		let cname = self.class(id).name.clone();
		let t = if let Some(n) = self.find_native(&cname, name, desc) {
			Target::Native(n)
		} else if let Some(m) = self.resolve_method(id, key) {
			Target::Method(m)
		} else {
			Target::Missing
		};
		self.class_mut(id).special_cache.insert(key, t);
		t
	}

	// virtual dispatch on the receiver class: per class, a native registered on that class
	// wins over its bytecode method; then interface default methods
	pub fn resolve_virtual_target(&mut self, recv: ClassId, key: Sym) -> Target {
		if let Some(t) = self.class(recv).vtable.get(&key) {
			return *t;
		}
		let ks = self.sym_str(key);
		let split = ks.find('(').unwrap_or(ks.len());
		let (name, desc) = ks.split_at(split);
		let mut cur = Some(recv);
		let mut found = Target::Missing;
		while let Some(c) = cur {
			let cname = self.class(c).name.clone();
			if let Some(n) = self.find_native(&cname, name, desc) {
				found = Target::Native(n);
				break;
			}
			if let Some(&m) = self.class(c).methods.get(&key) {
				// an abstract declaration keeps looking for a default method
				if self.methods[m.0 as usize].code.is_some() || self.methods[m.0 as usize].access & ACC_NATIVE != 0 {
					found = Target::Method(m);
					break;
				}
				if let Some(d) = self.resolve_default_method(recv, key) {
					found = Target::Method(d);
				} else {
					found = Target::Method(m);
				}
				break;
			}
			cur = self.class(c).super_class;
		}
		if matches!(found, Target::Missing) {
			if let Some(m) = self.resolve_default_method(recv, key) {
				found = Target::Method(m);
			}
		}
		self.class_mut(recv).vtable.insert(key, found);
		found
	}

	// ---- invocation API (Value based) ----

	pub fn invoke_static(&mut self, class: &str, name: &str, desc: &str, args: &[Value]) -> JResult<Value> {
		let id = self.load_class(class);
		if self.class(id).init == InitState::Uninit {
			self.ensure_initialized(id)?;
		}
		let key = self.method_key(name, desc);
		match self.resolve_static_target(id, name, desc, key) {
			Target::Native(n) => self.call_native(n, args),
			Target::Method(m) => self.execute_method(m, args),
			Target::Missing => Ok(default_for_kind(desc_ret_kind(desc))),
		}
	}

	pub fn invoke_special(&mut self, class: &str, name: &str, desc: &str, args: &[Value]) -> JResult<Value> {
		if args.first().is_none_or(|a| a.r().is_none()) {
			return Err(self.npe(&format!("invokespecial {class}.{name}")));
		}
		let id = self.load_class(class);
		let key = self.method_key(name, desc);
		match self.resolve_special_target(id, name, desc, key) {
			Target::Native(n) => self.call_native(n, args),
			Target::Method(m) => self.execute_method(m, args),
			Target::Missing => Ok(if name == "<init>" { Value::Void } else { default_for_kind(desc_ret_kind(desc)) }),
		}
	}

	pub fn invoke_virtual(&mut self, class: &str, name: &str, desc: &str, args: &[Value]) -> JResult<Value> {
		let Some(recv) = args.first().and_then(|a| a.r()) else {
			return Err(self.npe(&format!("invokevirtual {class}.{name}")));
		};
		let key = self.method_key(name, desc);
		if let Some(v) = self.try_lambda(recv, key, &args[1..], desc_ret_kind(desc))? {
			return Ok(v);
		}
		let rc = self.obj_class(recv);
		match self.resolve_virtual_target(rc, key) {
			Target::Native(n) => self.call_native(n, args),
			Target::Method(m) => self.execute_method(m, args),
			Target::Missing => {
				if let Some(n) = self.find_native(class, name, desc) {
					return self.call_native(n, args);
				}
				Ok(default_for_kind(desc_ret_kind(desc)))
			}
		}
	}

	pub fn call_native(&mut self, n: NativeId, args: &[Value]) -> JResult<Value> {
		let f = self.natives[n.0 as usize].clone();
		self.native_depth += 1;
		let saved_track = std::mem::replace(&mut self.heap.track, true);
		let temps_len = self.heap.temps.len();
		let r = self.call_native_inner(n, &f, args);
		self.heap.temps.truncate(temps_len);
		self.heap.track = saved_track;
		self.native_depth -= 1;
		r
	}

	fn call_native_inner(&mut self, n: NativeId, f: &NativeFn, args: &[Value]) -> JResult<Value> {
		if self.prof.is_some() {
			let t = crate::clock::nanos();
			let r = f(self, args);
			let dt = crate::clock::nanos() - t;
			if let Some(p) = self.prof.as_mut() {
				let e = p.natives.entry(n.0).or_default();
				e.0 += 1;
				e.1 += dt;
			}
			return r;
		}
		f(self, args)
	}

	pub fn enable_profiler(&mut self) {
		self.prof = Some(Box::default());
		#[cfg(not(target_arch = "wasm32"))]
		std::thread::spawn(|| loop {
			std::thread::sleep(std::time::Duration::from_micros(500));
			PROF_TICK.store(true, std::sync::atomic::Ordering::Relaxed);
		});
	}

	#[cold]
	fn prof_sample(&mut self) {
		let n = self.frames.len();
		let mut key = String::new();
		for (i, m) in self.frames[n.saturating_sub(4)..].iter().rev().enumerate() {
			let mm = &self.methods[m.0 as usize];
			if i > 0 {
				key.push_str(" < ");
			}
			key.push_str(&format!("{}.{}", self.class(mm.class).name, mm.name));
		}
		if let Some(p) = self.prof.as_mut() {
			*p.samples.entry(key).or_default() += 1;
		}
	}

	pub fn profile_report(&self) -> String {
		let Some(p) = &self.prof else { return String::new() };
		let mut out = String::new();
		let mut nat: Vec<_> = p.natives.iter().collect();
		nat.sort_by_key(|(_, v)| std::cmp::Reverse(v.1));
		out.push_str("natives by time (calls, ms):\n");
		for (id, (calls, ns)) in nat.iter().take(25) {
			let key = self.native_by_key.iter().find(|(_, v)| v.0 == **id).map(|(k, _)| self.syms.get(*k).to_string()).unwrap_or_default();
			out.push_str(&format!("  {:>10} {:>10.1} {key}\n", calls, *ns as f64 / 1e6));
		}
		let mut s: Vec<_> = p.samples.iter().collect();
		s.sort_by_key(|(_, v)| std::cmp::Reverse(**v));
		let total: u64 = p.samples.values().sum();
		out.push_str(&format!("java stacks at method entry ({total} samples):\n"));
		for (k, v) in s.iter().take(40) {
			out.push_str(&format!("  {:>6} {k}\n", v));
		}
		out
	}

	// run a method with Value arguments, placing them on the VM stack
	pub fn execute_method(&mut self, mid: MethodId, args: &[Value]) -> JResult<Value> {
		let m = &self.methods[mid.0 as usize];
		let md = m.md.clone();
		let is_static = m.is_static();
		let base = self.sp;
		let need = m.arg_slots + 2;
		if base + need >= self.stack_len {
			return Err(self.throwable("java/lang/StackOverflowError", None));
		}
		let mut p = base;
		let mut ai = 0;
		if !is_static {
			self.stack_set(p, value_to_slot(args.first().copied().unwrap_or(NULL), Kind::Ref));
			p += 1;
			ai = 1;
		}
		for k in md.kinds.iter() {
			let v = args.get(ai).copied().unwrap_or_else(|| default_for_kind(*k));
			ai += 1;
			self.stack_set(p, value_to_slot(v, *k));
			if k.is_wide() {
				self.stack_set(p + 1, 0);
			}
			p += k.slots();
		}
		let saved_sp = self.sp;
		self.sp = p;
		let r = self.invoke_at(mid, base);
		self.sp = saved_sp;
		Ok(slot_to_value(r?, md.ret_kind))
	}

	#[inline]
	pub(crate) fn stack_set(&mut self, i: usize, v: u64) {
		debug_assert!(i < self.stack_len);
		// SAFETY: callers keep i below stack_len (checked at frame entry)
		unsafe { *self.stack.add(i) = v }
	}

	#[inline]
	pub(crate) fn stack_get(&self, i: usize) -> u64 {
		debug_assert!(i < self.stack_len);
		// SAFETY: as above
		unsafe { *self.stack.add(i) }
	}

	#[inline]
	pub(crate) fn stack_ptr(&self) -> *mut u64 {
		self.stack
	}

	#[inline]
	pub(crate) fn stack_len(&self) -> usize {
		self.stack_len
	}

	// invoke a method whose arguments already sit at stack[base..]
	pub(crate) fn invoke_at(&mut self, mid: MethodId, base: usize) -> JResult<u64> {
		let m = &mut self.methods[mid.0 as usize];
		if m.access & ACC_NATIVE != 0 || m.code.is_none() {
			let is_native = m.access & ACC_NATIVE != 0;
			let md = m.md.clone();
			let is_static = m.is_static();
			if is_native {
				let cname = self.class(self.methods[mid.0 as usize].class).name.clone();
				let (name, desc) = {
					let m = &self.methods[mid.0 as usize];
					(m.name.clone(), m.desc.clone())
				};
				if let Some(n) = self.find_native(&cname, &name, &desc) {
					let args = self.collect_args(base, &md, !is_static);
					let saved = self.sp;
					self.sp = self.sp.max(base + md.param_slots + 1);
					let r = self.call_native(n, &args);
				self.arg_buf = args;
					self.sp = saved;
					return Ok(value_to_slot(r?, md.ret_kind));
				}
			}
			return Ok(value_to_slot(default_for_kind(md.ret_kind), md.ret_kind));
		}
		m.invocations += 1;
		if m.jit.is_none() && !m.jit_failed && m.invocations >= self.jit_threshold && self.jit_enabled {
			crate::jit::try_compile(self, mid);
		}
		self.frames.push(mid);
		let saved_track = std::mem::replace(&mut self.heap.track, false);
		if PROF_TICK.load(std::sync::atomic::Ordering::Relaxed) && self.prof.is_some() {
			PROF_TICK.store(false, std::sync::atomic::Ordering::Relaxed);
			self.prof_sample();
		}
		let r = if let Some(code) = self.methods[mid.0 as usize].jit.clone() {
			self.stats.jit_invocations += 1;
			crate::jit::run(self, mid, &code, base)
		} else {
			self.stats.interpreter_invocations += 1;
			self.interpret(mid, base)
		};
		self.frames.pop();
		self.heap.track = saved_track;
		r
	}

	pub(crate) fn collect_args(&mut self, base: usize, md: &MethodDescriptor, receiver: bool) -> Vec<Value> {
		// natives are called millions of times a second; reuse one buffer (a nested call that finds
		// it taken allocates its own)
		let mut out = std::mem::take(&mut self.arg_buf);
		out.clear();
		let mut p = base;
		if receiver {
			out.push(Value::Ref(Ref::from_slot(self.stack_get(p))));
			p += 1;
		}
		for k in &md.kinds {
			out.push(slot_to_value(self.stack_get(p), *k));
			p += k.slots();
		}
		out
	}

	pub fn run_main(&mut self, class: &str, args: &[&str]) -> JResult<()> {
		let norm = class.replace('.', "/");
		let arr = self.new_obj_array("java/lang/String", args.len() as i32)?;
		for (i, a) in args.iter().enumerate() {
			let s = self.new_string(a)?;
			if let Some(ArrayData::Ref(v)) = self.array_mut(arr) {
				v[i] = Some(s);
			}
		}
		self.invoke_static(&norm, "main", "([Ljava/lang/String;)V", &[Value::Ref(Some(arr))])?;
		Ok(())
	}

	// ---- lambdas (invokedynamic LambdaMetafactory) ----

	pub fn try_lambda(&mut self, recv: Ref, key: Sym, args: &[Value], ret: Kind) -> JResult<Option<Value>> {
		if !self.class(self.obj_class(recv)).is_interface {
			return Ok(None);
		}
		let (impl_kind, impl_class, impl_name, impl_desc, captured) = match self.native(recv) {
			Some(NativeData::Lambda(l)) => {
				let ks = self.syms.get(key);
				let sam = self.syms.get(l.sam_name);
				if !ks.starts_with(&**sam) || ks.as_bytes().get(sam.len()) != Some(&b'(') {
					return Ok(None);
				}
				(l.impl_kind, l.impl_class.clone(), l.impl_name.clone(), l.impl_desc.clone(), l.captured.clone())
			}
			_ => return Ok(None),
		};
		let mut full = captured;
		full.extend_from_slice(args);
		let v = self.invoke_handle(impl_kind, &impl_class, &impl_name, &impl_desc, full)?;
		Ok(Some(self.adapt_value(v, ret)?))
	}

	// call a method handle target with values adapted (boxed or unboxed) to its descriptor
	pub fn invoke_handle(&mut self, kind: u8, class: &str, name: &str, desc: &str, args: Vec<Value>) -> JResult<Value> {
		use classfile::handle_kind as hk;
		let md = parse_method_descriptor(desc).map_err(|e| Throw::Fatal(e.0))?;
		let has_recv = matches!(kind, hk::INVOKE_VIRTUAL | hk::INVOKE_INTERFACE | hk::INVOKE_SPECIAL);
		let mut adapted = Vec::with_capacity(args.len());
		let mut it = args.into_iter();
		if has_recv {
			adapted.push(it.next().unwrap_or(NULL));
		}
		for k in md.kinds.iter() {
			let v = it.next().unwrap_or_else(|| default_for_kind(*k));
			adapted.push(self.adapt_value(v, *k)?);
		}
		match kind {
			hk::INVOKE_STATIC => self.invoke_static(class, name, desc, &adapted),
			hk::INVOKE_VIRTUAL | hk::INVOKE_INTERFACE => self.invoke_virtual(class, name, desc, &adapted),
			hk::INVOKE_SPECIAL => self.invoke_special(class, name, desc, &adapted),
			hk::NEW_INVOKE_SPECIAL => {
				let inst = self.create_object(class, None)?;
				let mut a = vec![Value::Ref(Some(inst))];
				a.extend(adapted);
				self.invoke_special(class, "<init>", desc, &a)?;
				Ok(Value::Ref(Some(inst)))
			}
			_ => Err(Throw::Fatal(format!("Unsupported lambda MethodHandle kind {kind}"))),
		}
	}

	// box a primitive for a reference slot, unbox a wrapper for a primitive slot
	pub fn adapt_value(&mut self, v: Value, k: Kind) -> JResult<Value> {
		Ok(match (k, v) {
			(Kind::Void, _) => Value::Void,
			(Kind::Ref, Value::Int(i)) => self.box_value(Value::Int(i), "I")?,
			(Kind::Ref, Value::Long(_)) => self.box_value(v, "J")?,
			(Kind::Ref, Value::Float(_)) => self.box_value(v, "F")?,
			(Kind::Ref, Value::Double(_)) => self.box_value(v, "D")?,
			(Kind::Ref, Value::Void) => NULL,
			(Kind::Ref, _) => v,
			(_, Value::Ref(Some(r))) => crate::natives::unbox(self, r, k),
			(_, Value::Ref(None)) | (_, Value::Void) => default_for_kind(k),
			(Kind::Boolean, _) => Value::Int(if v.i() != 0 { 1 } else { 0 }),
			(Kind::Long, _) => Value::Long(v.j()),
			(Kind::Float, _) => Value::Float(v.f()),
			(Kind::Double, _) => Value::Double(v.d()),
			_ => Value::Int(v.i()),
		})
	}

	pub fn box_value(&mut self, v: Value, desc: &str) -> JResult<Value> {
		let (cls, d) = match desc {
			"Z" => ("java/lang/Boolean", "(Z)Ljava/lang/Boolean;"),
			"B" => ("java/lang/Byte", "(B)Ljava/lang/Byte;"),
			"C" => ("java/lang/Character", "(C)Ljava/lang/Character;"),
			"S" => ("java/lang/Short", "(S)Ljava/lang/Short;"),
			"I" => ("java/lang/Integer", "(I)Ljava/lang/Integer;"),
			"J" => ("java/lang/Long", "(J)Ljava/lang/Long;"),
			"F" => ("java/lang/Float", "(F)Ljava/lang/Float;"),
			"D" => ("java/lang/Double", "(D)Ljava/lang/Double;"),
			"V" => return Ok(NULL),
			_ => return Ok(v),
		};
		self.invoke_static(cls, "valueOf", d, &[v])
	}

	pub fn new_lambda(&mut self, iface: ClassId, data: LambdaData) -> JResult<Ref> {
		let r = self.new_object(iface)?;
		self.set_native(r, NativeData::Lambda(Box::new(data)));
		Ok(r)
	}

	// ---- cooperative threads ----

	pub fn pump_coop_threads(&mut self) {
		if let Some(a) = self.audio.clone() {
			a.borrow_mut().pump(false);
			crate::jsound::fire_line_ends(self);
		}
		if self.coop_threads.is_empty() {
			return;
		}
		let prev = self.current_thread;
		let snapshot = self.coop_threads.clone();
		for ct in snapshot {
			let (alive, step, obj, name) = {
				let mut t = ct.borrow_mut();
				(t.alive, t.step.take(), t.thread_obj, t.name.clone())
			};
			// a missing step means the thread is already being pumped further up the host stack
			let Some(mut step) = step else { continue };
			if !alive {
				ct.borrow_mut().step = Some(step);
				continue;
			}
			self.current_thread = Some(obj);
			let res = step(self);
			let keep = match res {
				Ok(k) => k,
				Err(e) => {
					let d = self.describe_throw(&e);
					self.err(&format!("[JVM Thread \"{name}\"] Uncaught exception: {d}"));
					false
				}
			};
			let mut t = ct.borrow_mut();
			t.step = Some(step);
			if !keep {
				t.alive = false;
				drop(t);
				self.set_field(obj, "threadStatus", "I", Value::Int(2));
			}
		}
		let busy = self.coop_threads.iter().any(|t| t.borrow().step.is_none());
		if !busy {
			self.coop_threads.retain(|t| t.borrow().alive);
		}
		self.current_thread = prev;
	}

	pub fn add_coop_thread(
		&mut self,
		thread_obj: Ref,
		name: String,
		roots: Vec<Ref>,
		step: impl FnMut(&mut Vm) -> JResult<bool> + 'static,
	) {
		self.coop_threads.push(Rc::new(RefCell::new(CoopThread {
			thread_obj,
			name,
			alive: true,
			step: Some(Box::new(step)),
			roots,
		})));
	}
}

pub fn desc_ret_kind(desc: &str) -> Kind {
	match desc.rfind(')') {
		Some(i) => Kind::from_desc(&desc[i + 1..]),
		None => Kind::from_desc(desc),
	}
}
