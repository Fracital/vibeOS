// Runtime type system objects: types, fields and methods, whether they come from assembly
// metadata or from the Rust BCL. Closed generic instantiations are separate TypeData /
// MethodData entries that share the definition's metadata row.

use std::rc::Rc;

use rustc_hash::FxHashMap;

use crate::compiler::CompiledBody;
use crate::metadata::{Metadata, MethodSig, TypeSig};
use crate::runtime::Runtime;
use crate::value::{FieldId, MethodId, ObjId, TypeId, Value};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TypeKind {
	Class,
	ValueType,
	Interface,
	Enum,
	Array,
	ByRef,
	Ptr,
	GenericParam,
}

// primitive storage codes, used to normalise stores and pick array backing stores
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Prim {
	Bool,
	Char,
	I1,
	U1,
	I2,
	U2,
	I4,
	U4,
	I8,
	U8,
	R4,
	R8,
	I,
	U,
}

impl Prim {
	pub fn is_float(self) -> bool {
		matches!(self, Prim::R4 | Prim::R8)
	}

	pub fn is_64(self) -> bool {
		matches!(self, Prim::I8 | Prim::U8)
	}
}

pub type NResult = Result<Value, Throw>;
pub type NativeFn = Rc<dyn Fn(&mut Runtime, &[Value], MethodId) -> NResult>;

// how a managed operation ends abnormally
#[derive(Clone, Copy, Debug)]
pub enum Throw {
	// a managed exception object
	Ex(ObjId),
	// Environment.Exit: unwinds without running handlers
	Exit(i32),
}

pub enum NInit {
	Default,
	I4(i32),
	F(f64),
	Str(&'static str),
	Null,
	// computed on first use of the type
	Lazy(fn(&mut Runtime) -> Value),
}

pub struct NField {
	pub name: String,
	pub ty: String,
	pub is_static: bool,
	pub init: NInit,
}

pub type InitFn = fn(&mut Runtime, ObjId);

pub struct NativeTypeDef {
	pub ns: String,
	pub name: String,
	pub kind: TypeKind,
	// None: the default base for the kind; Some(None): no base type
	pub base: Option<Option<String>>,
	pub interfaces: Vec<String>,
	pub generic: u32,
	pub is_abstract: bool,
	pub sealed: bool,
	pub fields: Vec<NField>,
	// key: "[static ][virtual ]Name(paramType,...)" with types as C# keywords or full names
	pub methods: Vec<(String, NativeFn)>,
	pub enum_values: Vec<(String, i64)>,
	pub flags_enum: bool,
	pub prim: Option<Prim>,
	// members missing from the definition become property bags instead of errors
	pub lenient: bool,
	// delegate type: .ctor and Invoke are generated
	pub delegate: bool,
	pub init: Option<InitFn>,
}

impl NativeTypeDef {
	pub fn new(ns: &str, name: &str) -> NativeTypeDef {
		NativeTypeDef {
			ns: ns.to_string(),
			name: name.to_string(),
			kind: TypeKind::Class,
			base: None,
			interfaces: Vec::new(),
			generic: 0,
			is_abstract: false,
			sealed: false,
			fields: Vec::new(),
			methods: Vec::new(),
			enum_values: Vec::new(),
			flags_enum: false,
			prim: None,
			lenient: false,
			delegate: false,
			init: None,
		}
	}

	pub fn full_name(&self) -> String {
		if self.ns.is_empty() { self.name.clone() } else { format!("{}.{}", self.ns, self.name) }
	}

	pub fn kind(mut self, k: TypeKind) -> Self {
		self.kind = k;
		self
	}

	pub fn base(mut self, b: &str) -> Self {
		self.base = Some(Some(b.to_string()));
		self
	}

	pub fn no_base(mut self) -> Self {
		self.base = Some(None);
		self
	}

	pub fn ifaces(mut self, list: &[&str]) -> Self {
		self.interfaces = list.iter().map(|s| s.to_string()).collect();
		self
	}

	pub fn generic(mut self, n: u32) -> Self {
		self.generic = n;
		self
	}

	pub fn abstract_(mut self) -> Self {
		self.is_abstract = true;
		self
	}

	pub fn sealed(mut self) -> Self {
		self.sealed = true;
		self
	}

	pub fn lenient(mut self) -> Self {
		self.lenient = true;
		self
	}

	pub fn delegate(mut self) -> Self {
		self.delegate = true;
		self
	}

	pub fn prim(mut self, p: Prim) -> Self {
		self.prim = Some(p);
		self
	}

	pub fn flags_enum(mut self) -> Self {
		self.flags_enum = true;
		self
	}

	pub fn field(mut self, name: &str, ty: &str, is_static: bool, init: NInit) -> Self {
		self.fields.push(NField { name: name.to_string(), ty: ty.to_string(), is_static, init });
		self
	}

	pub fn enum_values(mut self, vals: &[(&str, i64)]) -> Self {
		self.kind = TypeKind::Enum;
		self.enum_values = vals.iter().map(|(n, v)| (n.to_string(), *v)).collect();
		self
	}

	pub fn m(mut self, key: impl Into<String>, f: impl Fn(&mut Runtime, &[Value], MethodId) -> NResult + 'static) -> Self {
		self.methods.push((key.into(), Rc::new(f)));
		self
	}

	pub fn methods(mut self, list: Vec<(String, NativeFn)>) -> Self {
		self.methods.extend(list);
		self
	}
}

pub struct AssemblyData {
	pub name: String,
	pub md: Option<Rc<Metadata>>,
	pub version: [u16; 4],
	pub location: String,
	// TypeDef rid -> type
	pub type_defs: FxHashMap<u32, TypeId>,
	// full name (nested types as Outer+Inner) -> TypeDef rid
	pub by_name: FxHashMap<String, u32>,
	pub nested_of: FxHashMap<u32, u32>,
	pub type_ref_cache: FxHashMap<u32, TypeId>,
	pub entry_point: u32,
	pub method_owners: Option<Rc<Vec<u32>>>,
	pub field_owners: Option<Rc<Vec<u32>>>,
	pub managed_object: Option<ObjId>,
}

pub struct TypeData {
	pub name: Rc<str>,
	pub namespace: Rc<str>,
	pub kind: TypeKind,
	pub flags: u32,
	pub assembly: Option<u32>,
	pub declaring: Option<TypeId>,
	// metadata TypeDef row when the type comes from an assembly
	pub rid: u32,
	pub native: Option<Rc<NativeTypeDef>>,
	pub generic_def: Option<TypeId>,
	pub type_args: Rc<[TypeId]>,
	pub generic_param_count: u32,
	pub elem: Option<TypeId>,
	pub rank: u32,
	pub sz_array: bool,
	pub gp_index: i32,
	pub gp_is_method: bool,
	pub prim: Option<Prim>,
	pub enum_underlying: Option<TypeId>,
	pub is_delegate: bool,
	pub base: Option<TypeId>,
	pub interfaces: Vec<TypeId>,
	pub fields: Vec<FieldId>,
	pub methods: Vec<MethodId>,
	pub instance_slots: u32,
	pub statics: Vec<Value>,
	pub cctor_state: u8,
	pub loaded: bool,
	pub lenient: bool,
	pub instances: FxHashMap<Vec<TypeId>, TypeId>,
	pub array_cache: Option<TypeId>,
	pub rank_cache: Vec<(u32, TypeId)>,
	pub byref_cache: Option<TypeId>,
	pub ptr_cache: Option<TypeId>,
	pub vcache: FxHashMap<MethodId, MethodId>,
	pub methods_by_name: FxHashMap<Rc<str>, Vec<MethodId>>,
	pub type_object: Option<ObjId>,
	pub method_impl_rows: Vec<(u32, u32)>,
	pub method_impl_pairs: Option<Rc<Vec<(MethodId, MethodId)>>>,
	pub all_interfaces: Option<Rc<Vec<TypeId>>>,
	// default field values for new objects / structs, and the slots holding nested structs
	pub obj_template: Option<Rc<(Vec<Value>, Vec<(u32, TypeId)>)>>,
	pub lenient_methods: FxHashMap<String, MethodId>,
	pub static_bag: FxHashMap<String, Value>,
	// static fields whose initial value is computed on first use
	pub lazy_statics: Vec<(u32, fn(&mut Runtime) -> Value)>,
}

impl TypeData {
	pub fn new(ns: Rc<str>, name: Rc<str>, kind: TypeKind, assembly: Option<u32>) -> TypeData {
		TypeData {
			name,
			namespace: ns,
			kind,
			flags: 0,
			assembly,
			declaring: None,
			rid: 0,
			native: None,
			generic_def: None,
			type_args: Rc::from(Vec::new()),
			generic_param_count: 0,
			elem: None,
			rank: 0,
			sz_array: true,
			gp_index: -1,
			gp_is_method: false,
			prim: None,
			enum_underlying: None,
			is_delegate: false,
			base: None,
			interfaces: Vec::new(),
			fields: Vec::new(),
			methods: Vec::new(),
			instance_slots: 0,
			statics: Vec::new(),
			cctor_state: 0,
			loaded: false,
			lenient: false,
			instances: FxHashMap::default(),
			array_cache: None,
			rank_cache: Vec::new(),
			byref_cache: None,
			ptr_cache: None,
			vcache: FxHashMap::default(),
			methods_by_name: FxHashMap::default(),
			type_object: None,
			method_impl_rows: Vec::new(),
			method_impl_pairs: None,
			all_interfaces: None,
			obj_template: None,
			lenient_methods: FxHashMap::default(),
			static_bag: FxHashMap::default(),
			lazy_statics: Vec::new(),
		}
	}

	pub fn is_value_type(&self) -> bool {
		matches!(self.kind, TypeKind::ValueType | TypeKind::Enum)
	}

	pub fn is_interface(&self) -> bool {
		self.kind == TypeKind::Interface
	}

	pub fn is_generic_definition(&self) -> bool {
		self.generic_param_count > 0 && self.generic_def.is_none()
	}
}

pub struct FieldData {
	pub decl: TypeId,
	pub name: Rc<str>,
	pub flags: u16,
	pub rid: u32,
	pub sig: Option<TypeSig>,
	pub native_type_name: Option<String>,
	pub slot: u32,
	pub resolved: Option<TypeId>,
	pub constant: Option<Value>,
	pub rva: u32,
}

impl FieldData {
	pub fn is_static(&self) -> bool {
		self.flags & 0x10 != 0
	}

	pub fn is_literal(&self) -> bool {
		self.flags & 0x40 != 0
	}
}

#[derive(Clone)]
pub struct PInvokeInfo {
	pub dll: String,
	pub entry: String,
	pub flags: u16,
}

#[derive(Clone)]
pub struct MethodData {
	pub decl: TypeId,
	pub name: Rc<str>,
	pub flags: u16,
	pub impl_flags: u16,
	pub rid: u32,
	pub sig: Option<Rc<MethodSig>>,
	// generic method definition this instantiation came from (itself when not instantiated)
	pub def: MethodId,
	pub method_args: Rc<[TypeId]>,
	pub generic_param_count: u32,
	pub native: Option<NativeFn>,
	pub native_key: Rc<str>,
	// canonical parameter list used to match overrides and member references
	pub sig_key: Rc<str>,
	// parameter list with generic parameters left as !n / !!n, used to bind member references
	pub raw_key: Rc<str>,
	pub param_count: i32,
	pub has_this: bool,
	pub pinvoke: Option<Rc<PInvokeInfo>>,
	pub compiled: Option<Rc<CompiledBody>>,
	pub params: Option<Rc<[TypeId]>>,
	pub ret: Option<TypeId>,
	// call-site signature when a member reference bound by name only to a native method
	pub site_params: Option<Rc<[TypeId]>>,
	pub site_ret: Option<TypeId>,
	pub native_params: Option<Rc<[String]>>,
	pub inst_cache: FxHashMap<String, MethodId>,
	// hook for a later method compiler: when set the interpreter calls it instead of the IL
	pub jit: Option<JitEntry>,
	pub call_count: u32,
}

// a compiled method body: receives the arguments and returns the result
pub type JitEntry = Rc<dyn Fn(&mut Runtime, &[Value]) -> NResult>;

impl MethodData {
	pub fn new(decl: TypeId, name: Rc<str>, flags: u16, impl_flags: u16, rid: u32, sig: Option<Rc<MethodSig>>) -> MethodData {
		let (has_this, param_count, gpc) = match &sig {
			Some(s) => (s.has_this, s.params.len() as i32, s.generic_param_count),
			None => (flags & 0x10 == 0, 0, 0),
		};
		MethodData {
			decl,
			name,
			flags,
			impl_flags,
			rid,
			sig,
			def: 0,
			method_args: Rc::from(Vec::new()),
			generic_param_count: gpc,
			native: None,
			native_key: Rc::from(""),
			sig_key: Rc::from(""),
			raw_key: Rc::from(""),
			param_count,
			has_this,
			pinvoke: None,
			compiled: None,
			params: None,
			ret: None,
			site_params: None,
			site_ret: None,
			native_params: None,
			inst_cache: FxHashMap::default(),
			jit: None,
			call_count: 0,
		}
	}

	pub fn is_static(&self) -> bool {
		self.flags & 0x10 != 0
	}

	pub fn is_virtual(&self) -> bool {
		self.flags & 0x40 != 0
	}

	pub fn is_abstract(&self) -> bool {
		self.flags & 0x400 != 0
	}

	// runtime-implemented (delegate Invoke / ctor)
	pub fn is_runtime_impl(&self) -> bool {
		self.impl_flags & 0x3 == 0x3
	}
}
