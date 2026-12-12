// Runtime: assembly loading, type resolution, generic instantiation and the state the
// interpreter and the BCL share. Member loading, binding and dispatch live in bind.rs;
// boxing, defaults, exceptions, delegates and string conversion in objects.rs.

use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::host::ClrHost;
use crate::interp::Frame;
use crate::metadata::table as tb;
use crate::metadata::{col, et, read_field_sig, read_type_sig, token_rid, token_table, BlobReader, Metadata, PeView, TypeSig};
use crate::types::*;
use crate::value::*;

#[derive(Clone)]
pub struct Ctx {
	pub ta: Rc<[TypeId]>,
	pub ma: Rc<[TypeId]>,
}

impl Ctx {
	pub fn none() -> Ctx {
		Ctx { ta: Rc::from(Vec::new()), ma: Rc::from(Vec::new()) }
	}
}

pub fn prim_name(e: u8) -> Option<&'static str> {
	Some(match e {
		et::VOID => "System.Void",
		et::BOOLEAN => "System.Boolean",
		et::CHAR => "System.Char",
		et::I1 => "System.SByte",
		et::U1 => "System.Byte",
		et::I2 => "System.Int16",
		et::U2 => "System.UInt16",
		et::I4 => "System.Int32",
		et::U4 => "System.UInt32",
		et::I8 => "System.Int64",
		et::U8 => "System.UInt64",
		et::R4 => "System.Single",
		et::R8 => "System.Double",
		et::STRING => "System.String",
		et::OBJECT => "System.Object",
		et::I => "System.IntPtr",
		et::U => "System.UIntPtr",
		et::TYPEDBYREF => "System.TypedReference",
		_ => return None,
	})
}

pub fn alias(name: &str) -> Option<&'static str> {
	Some(match name {
		"void" => "System.Void",
		"bool" => "System.Boolean",
		"char" => "System.Char",
		"sbyte" => "System.SByte",
		"byte" => "System.Byte",
		"short" => "System.Int16",
		"ushort" => "System.UInt16",
		"int" => "System.Int32",
		"uint" => "System.UInt32",
		"long" => "System.Int64",
		"ulong" => "System.UInt64",
		"float" => "System.Single",
		"double" => "System.Double",
		"string" => "System.String",
		"object" => "System.Object",
		"decimal" => "System.Decimal",
		"IntPtr" => "System.IntPtr",
		"UIntPtr" => "System.UIntPtr",
		_ => return None,
	})
}

pub fn prim_code(full: &str) -> Option<Prim> {
	Some(match full {
		"System.Boolean" => Prim::Bool,
		"System.Char" => Prim::Char,
		"System.SByte" => Prim::I1,
		"System.Byte" => Prim::U1,
		"System.Int16" => Prim::I2,
		"System.UInt16" => Prim::U2,
		"System.Int32" => Prim::I4,
		"System.UInt32" => Prim::U4,
		"System.Int64" => Prim::I8,
		"System.UInt64" => Prim::U8,
		"System.Single" => Prim::R4,
		"System.Double" => Prim::R8,
		"System.IntPtr" => Prim::I,
		"System.UIntPtr" => Prim::U,
		_ => return None,
	})
}

// assemblies whose missing types become lenient stubs instead of load failures
pub fn is_framework_assembly(name: &str) -> bool {
	let l = name.to_ascii_lowercase();
	l == "mscorlib" || l == "netstandard" || l == "system" || l.starts_with("system.") || l.starts_with("microsoft.") || l == "windowsbase" || l == "presentationcore" || l == "presentationframework" || l == "accessibility"
}

pub fn split_top_level(s: &str) -> Vec<String> {
	let mut out = Vec::new();
	let mut depth = 0i32;
	let mut cur = String::new();
	for c in s.chars() {
		if c == '<' {
			depth += 1;
		}
		if c == '>' {
			depth -= 1;
		}
		if c == ',' && depth == 0 {
			out.push(std::mem::take(&mut cur));
			continue;
		}
		cur.push(c);
	}
	if !cur.trim().is_empty() || !out.is_empty() {
		out.push(cur);
	}
	out
}

pub fn canon_type_name(name: &str) -> String {
	let mut suffix = String::new();
	let mut base = name.trim().to_string();
	loop {
		if base.ends_with("[]") {
			suffix = format!("[]{suffix}");
			base.truncate(base.len() - 2);
		} else if base.ends_with('&') || base.ends_with('*') {
			let c = base.pop().unwrap();
			suffix = format!("{c}{suffix}");
		} else {
			break;
		}
	}
	if let Some(lt) = base.find('<') {
		if lt > 0 && base.ends_with('>') {
			let head = &base[..lt];
			let args: Vec<String> = split_top_level(&base[lt + 1..base.len() - 1]).iter().map(|a| canon_type_name(a)).collect();
			return format!("{}<{}>{}", alias(head).unwrap_or(head), args.join(","), suffix);
		}
	}
	format!("{}{}", alias(&base).map(|s| s.to_string()).unwrap_or(base), suffix)
}

pub struct ParsedKey {
	pub name: String,
	pub is_static: bool,
	pub is_virtual: bool,
	pub params: Option<Vec<String>>,
	pub generic: u32,
}

pub fn parse_native_key(key: &str) -> ParsedKey {
	let mut k = key.trim();
	let mut is_static = false;
	let mut is_virtual = false;
	loop {
		if let Some(r) = k.strip_prefix("static ") {
			is_static = true;
			k = r.trim();
		} else if let Some(r) = k.strip_prefix("virtual ") {
			is_virtual = true;
			k = r.trim();
		} else {
			break;
		}
	}
	let open = k.find('(');
	let mut name = match open {
		Some(o) => k[..o].to_string(),
		None => k.to_string(),
	};
	let mut generic = 0;
	if name.ends_with('>') {
		if let Some(lt) = name.rfind('<') {
			if let Ok(n) = name[lt + 1..name.len() - 1].parse::<u32>() {
				generic = n;
				name.truncate(lt);
			}
		}
	}
	let mut params = Some(Vec::new());
	if let Some(o) = open {
		let close = k.rfind(')').unwrap_or(k.len());
		let inner = k[o + 1..close].trim();
		if inner == "..." {
			params = None;
		} else if !inner.is_empty() {
			params = Some(split_top_level(inner).iter().map(|s| canon_type_name(s)).collect());
		}
	}
	ParsedKey { name, is_static, is_virtual, params, generic }
}

#[derive(Default, Clone, Copy)]
pub struct WellKnown {
	pub object: TypeId,
	pub string: TypeId,
	pub int32: TypeId,
	pub int64: TypeId,
	pub boolean: TypeId,
	pub double: TypeId,
	pub char_: TypeId,
	pub byte: TypeId,
	pub value_type: TypeId,
	pub exception: TypeId,
	pub array: TypeId,
}

pub struct ConsoleState {
	pub pending_line: Option<Vec<u16>>,
	pub fg: i32,
	pub bg: i32,
	pub title: Vec<u16>,
}

pub struct Runtime {
	pub assemblies: Vec<AssemblyData>,
	pub asm_by_name: FxHashMap<String, u32>,
	pub native_defs: FxHashMap<String, Rc<NativeTypeDef>>,
	pub native_types: FxHashMap<String, TypeId>,
	pub native_assembly: u32,
	pub types: Vec<TypeData>,
	pub methods: Vec<MethodData>,
	pub fields: Vec<FieldData>,
	pub heap: Heap,
	pub host: Box<dyn ClrHost>,
	stub_warnings: FxHashSet<String>,
	pub hash_ids: FxHashMap<ObjId, i32>,
	next_hash: i32,
	pub exit_code: i32,
	pub command_line_args: Vec<String>,
	pub base_directory: String,
	pub assembly_resolver: Option<Box<dyn FnMut(&str) -> Option<Vec<u8>>>>,
	cached_types: FxHashMap<String, TypeId>,
	generic_params: FxHashMap<(u32, bool), TypeId>,
	pub last_win32_error: i32,
	pub wk: WellKnown,
	// interpreter state (single managed thread)
	pub stack: Vec<Value>,
	pub frames: Vec<Frame>,
	pub instructions: u64,
	pub native_depth: u32,
	pub nesting: u32,
	pub temp_roots: Vec<Value>,
	pub interned: FxHashMap<Vec<u16>, ObjId>,
	pub console: ConsoleState,
	pub env_start: f64,
	pub max_frames: usize,
	pub gc_enabled: bool,
	pub jit_hook: Option<Rc<dyn Fn(&mut Runtime, MethodId) -> Option<JitEntry>>>,
}

impl Runtime {
	pub fn new(host: Box<dyn ClrHost>) -> Runtime {
		let mut rt = Runtime {
			assemblies: Vec::new(),
			asm_by_name: FxHashMap::default(),
			native_defs: FxHashMap::default(),
			native_types: FxHashMap::default(),
			native_assembly: 0,
			types: Vec::new(),
			methods: Vec::new(),
			fields: Vec::new(),
			heap: Heap::new(),
			host,
			stub_warnings: FxHashSet::default(),
			hash_ids: FxHashMap::default(),
			next_hash: 0x2b0f,
			exit_code: 0,
			command_line_args: Vec::new(),
			base_directory: "C:\\".into(),
			assembly_resolver: None,
			cached_types: FxHashMap::default(),
			generic_params: FxHashMap::default(),
			last_win32_error: 0,
			wk: WellKnown::default(),
			stack: Vec::with_capacity(1 << 16),
			frames: Vec::with_capacity(256),
			instructions: 0,
			native_depth: 0,
			nesting: 0,
			temp_roots: Vec::new(),
			interned: FxHashMap::default(),
			console: ConsoleState { pending_line: None, fg: 7, bg: 0, title: Vec::new() },
			env_start: 0.0,
			max_frames: 200_000,
			gc_enabled: true,
			jit_hook: None,
		};
		rt.env_start = rt.host.now_ms();
		rt.assemblies.push(AssemblyData {
			name: "mscorlib".into(),
			md: None,
			version: [4, 0, 0, 0],
			location: String::new(),
			type_defs: FxHashMap::default(),
			by_name: FxHashMap::default(),
			nested_of: FxHashMap::default(),
			type_ref_cache: FxHashMap::default(),
			entry_point: 0,
			method_owners: None,
			field_owners: None,
			managed_object: None,
		});
		rt
	}

	#[inline]
	pub fn t(&self, id: TypeId) -> &TypeData {
		&self.types[id as usize]
	}

	#[inline]
	pub fn tm(&mut self, id: TypeId) -> &mut TypeData {
		&mut self.types[id as usize]
	}

	#[inline]
	pub fn m(&self, id: MethodId) -> &MethodData {
		&self.methods[id as usize]
	}

	#[inline]
	pub fn mm(&mut self, id: MethodId) -> &mut MethodData {
		&mut self.methods[id as usize]
	}

	#[inline]
	pub fn f(&self, id: FieldId) -> &FieldData {
		&self.fields[id as usize]
	}

	pub fn add_type(&mut self, t: TypeData) -> TypeId {
		self.types.push(t);
		(self.types.len() - 1) as TypeId
	}

	// a method whose def is itself unless set
	pub fn add_method(&mut self, mut m: MethodData, def: Option<MethodId>) -> MethodId {
		let id = self.methods.len() as MethodId;
		m.def = def.unwrap_or(id);
		self.methods.push(m);
		id
	}

	pub fn add_field(&mut self, f: FieldData) -> FieldId {
		self.fields.push(f);
		(self.fields.len() - 1) as FieldId
	}

	// ---------------------------------------------------------------- natives

	pub fn register_natives(&mut self, defs: Vec<NativeTypeDef>) {
		for d in defs {
			self.native_defs.insert(d.full_name(), Rc::new(d));
		}
		self.init_well_known();
	}

	fn init_well_known(&mut self) {
		let get = |rt: &mut Runtime, n: &str| rt.native_type(n).unwrap_or(u32::MAX);
		self.wk = WellKnown {
			object: get(self, "System.Object"),
			string: get(self, "System.String"),
			int32: get(self, "System.Int32"),
			int64: get(self, "System.Int64"),
			boolean: get(self, "System.Boolean"),
			double: get(self, "System.Double"),
			char_: get(self, "System.Char"),
			byte: get(self, "System.Byte"),
			value_type: get(self, "System.ValueType"),
			exception: get(self, "System.Exception"),
			array: get(self, "System.Array"),
		};
	}

	pub fn native_type(&mut self, full: &str) -> Option<TypeId> {
		if let Some(&t) = self.native_types.get(full) {
			return Some(t);
		}
		let def = self.native_defs.get(full)?.clone();
		let kind = if def.delegate { TypeKind::Class } else { def.kind };
		let plus = def.name.rfind('+');
		let short = match plus {
			Some(p) => &def.name[p + 1..],
			None => &def.name[..],
		};
		let mut td = TypeData::new(Rc::from(def.ns.as_str()), Rc::from(short), kind, Some(self.native_assembly));
		td.native = Some(def.clone());
		td.generic_param_count = def.generic;
		td.prim = def.prim.or_else(|| prim_code(full));
		td.is_delegate = def.delegate;
		td.lenient = def.lenient;
		if def.is_abstract {
			td.flags |= 0x80;
		}
		if kind == TypeKind::Interface {
			td.flags |= 0xa0;
		}
		let id = self.add_type(td);
		self.native_types.insert(full.to_string(), id);
		if let Some(p) = plus {
			let outer_name = if def.ns.is_empty() { def.name[..p].to_string() } else { format!("{}.{}", def.ns, &def.name[..p]) };
			if let Some(outer) = self.native_type(&outer_name) {
				let t = self.tm(id);
				t.declaring = Some(outer);
				t.namespace = Rc::from("");
			}
		}
		Some(id)
	}

	// System.Int32 etc. by full name: native, then loaded assemblies
	pub fn ty(&mut self, full: &str) -> Result<TypeId, Throw> {
		if let Some(&t) = self.cached_types.get(full) {
			return Ok(t);
		}
		match self.find_type(&canon_type_name(full)) {
			Some(t) => {
				self.cached_types.insert(full.to_string(), t);
				Ok(t)
			}
			None => Err(self.exception("System.TypeLoadException", Some(&format!("Could not load type '{full}'.")))),
		}
	}

	pub fn find_type(&mut self, name: &str) -> Option<TypeId> {
		if let Some(e) = name.strip_suffix("[]") {
			let e = self.find_type(e)?;
			return Some(self.array_of(e, 1));
		}
		if let Some(e) = name.strip_suffix('&') {
			let e = self.find_type(e)?;
			return Some(self.byref_of(e));
		}
		if let Some(lt) = name.find('<') {
			if lt > 0 && name.ends_with('>') {
				let def = self.find_type(&name[..lt])?;
				let mut args = Vec::new();
				for a in split_top_level(&name[lt + 1..name.len() - 1]) {
					args.push(self.find_type(a.trim())?);
				}
				return Some(self.instantiate(def, &args));
			}
		}
		if let Some(n) = self.native_type(name) {
			return Some(n);
		}
		for a in 1..self.assemblies.len() as u32 {
			if let Some(t) = self.find_type_in_assembly(a, name) {
				return Some(t);
			}
		}
		None
	}

	pub fn t_object(&self) -> TypeId {
		self.wk.object
	}

	pub fn t_string(&self) -> TypeId {
		self.wk.string
	}

	pub fn t_int32(&self) -> TypeId {
		self.wk.int32
	}

	// ------------------------------------------------------------- assemblies

	pub fn md(&self, asm: u32) -> Rc<Metadata> {
		self.assemblies[asm as usize].md.clone().expect("assembly without metadata")
	}

	pub fn load_assembly(&mut self, view: PeView, location: &str) -> Result<u32, String> {
		let md = Metadata::new(view).map_err(|e| e.0)?;
		let name = if md.count(tb::ASSEMBLY) > 0 {
			md.str(md.get(tb::ASSEMBLY, 1, col::ASSEMBLY_NAME)).to_string()
		} else {
			let n = md.str(md.get(tb::MODULE, 1, col::MODULE_NAME)).to_string();
			let l = n.to_ascii_lowercase();
			if l.ends_with(".exe") || l.ends_with(".dll") { n[..n.len() - 4].to_string() } else { n }
		};
		if let Some(&a) = self.asm_by_name.get(&name.to_ascii_lowercase()) {
			return Ok(a);
		}
		let mut version = [0u16; 4];
		if md.count(tb::ASSEMBLY) > 0 {
			for (i, v) in version.iter_mut().enumerate() {
				*v = md.get(tb::ASSEMBLY, 1, col::ASSEMBLY_MAJOR + i) as u16;
			}
		}
		let mut nested_of = FxHashMap::default();
		for r in 1..=md.count(tb::NESTED_CLASS) {
			nested_of.insert(md.get(tb::NESTED_CLASS, r, col::NESTED_NESTED), md.get(tb::NESTED_CLASS, r, col::NESTED_ENCLOSING));
		}
		let mut by_name = FxHashMap::default();
		for rid in 1..=md.count(tb::TYPE_DEF) {
			let n = type_def_name(&md, &nested_of, rid);
			by_name.entry(n).or_insert(rid);
		}
		let entry_point = md.cli.entry_point_token;
		let id = self.assemblies.len() as u32;
		self.assemblies.push(AssemblyData {
			name: name.clone(),
			md: Some(Rc::new(md)),
			version,
			location: location.to_string(),
			type_defs: FxHashMap::default(),
			by_name,
			nested_of,
			type_ref_cache: FxHashMap::default(),
			entry_point,
			method_owners: None,
			field_owners: None,
			managed_object: None,
		});
		self.asm_by_name.insert(name.to_ascii_lowercase(), id);
		Ok(id)
	}

	pub fn type_name_of(&self, asm: u32, rid: u32) -> String {
		let a = &self.assemblies[asm as usize];
		type_def_name(a.md.as_ref().unwrap(), &a.nested_of, rid)
	}

	pub fn find_type_in_assembly(&mut self, asm: u32, name: &str) -> Option<TypeId> {
		let rid = *self.assemblies[asm as usize].by_name.get(name)?;
		Some(self.type_def(asm, rid))
	}

	pub fn type_def(&mut self, asm: u32, rid: u32) -> TypeId {
		if let Some(&t) = self.assemblies[asm as usize].type_defs.get(&rid) {
			return t;
		}
		let md = self.md(asm);
		let flags = md.get(tb::TYPE_DEF, rid, col::TYPEDEF_FLAGS);
		let mut kind = if flags & 0x20 != 0 { TypeKind::Interface } else { TypeKind::Class };
		let mut td = TypeData::new(md.str(md.get(tb::TYPE_DEF, rid, col::TYPEDEF_NAMESPACE)), md.str(md.get(tb::TYPE_DEF, rid, col::TYPEDEF_NAME)), kind, Some(asm));
		td.flags = flags;
		td.rid = rid;
		td.generic_param_count = md.rows_where(tb::GENERIC_PARAM, col::GENERICPARAM_OWNER, crate::metadata::token(tb::TYPE_DEF, rid)).len() as u32;
		let id = self.add_type(td);
		self.assemblies[asm as usize].type_defs.insert(rid, id);
		let enc = self.assemblies[asm as usize].nested_of.get(&rid).copied();
		if let Some(enc) = enc {
			let d = self.type_def(asm, enc);
			self.tm(id).declaring = Some(d);
		}
		let full_name = self.type_name_of(asm, rid);
		// classify by base type without loading members
		let ext = md.get(tb::TYPE_DEF, rid, col::TYPEDEF_EXTENDS);
		if kind != TypeKind::Interface && ext != 0 && token_rid(ext) != 0 {
			let base_name = self.type_token_name(asm, ext);
			if base_name == "System.Enum" {
				kind = TypeKind::Enum;
			} else if base_name == "System.ValueType" && full_name != "System.Enum" {
				kind = TypeKind::ValueType;
			} else if base_name == "System.MulticastDelegate" || base_name == "System.Delegate" {
				self.tm(id).is_delegate = true;
			}
		}
		self.tm(id).kind = kind;
		if kind == TypeKind::Enum {
			// underlying type is the first instance field
			let (fs, fe) = md.list_range(tb::TYPE_DEF, rid, col::TYPEDEF_FIELDS, tb::FIELD);
			for f in fs..fe {
				if md.get(tb::FIELD, f, col::FIELD_FLAGS) & 0x10 == 0 {
					if let Ok(sig) = read_field_sig(md.blob(md.get(tb::FIELD, f, col::FIELD_SIG))) {
						if let Ok(u) = self.resolve_sig(&sig, asm, &Ctx::none()) {
							let p = self.t(u).prim;
							let t = self.tm(id);
							t.enum_underlying = Some(u);
							t.prim = p;
						}
					}
					break;
				}
			}
		}
		id
	}

	// full name of a TypeDef / TypeRef / TypeSpec token without loading anything
	pub fn type_token_name(&mut self, asm: u32, tok: u32) -> String {
		let md = self.md(asm);
		let table = token_table(tok);
		let rid = token_rid(tok);
		match table {
			tb::TYPE_DEF => self.type_name_of(asm, rid),
			tb::TYPE_REF => {
				let scope = md.get(tb::TYPE_REF, rid, col::TYPEREF_SCOPE);
				let name = md.str(md.get(tb::TYPE_REF, rid, col::TYPEREF_NAME));
				if token_table(scope) == tb::TYPE_REF && token_rid(scope) != 0 {
					return format!("{}+{}", self.type_token_name(asm, scope), name);
				}
				let ns = md.str(md.get(tb::TYPE_REF, rid, col::TYPEREF_NAMESPACE));
				if ns.is_empty() { name.to_string() } else { format!("{ns}.{name}") }
			}
			tb::TYPE_SPEC => {
				let blob = md.blob(md.get(tb::TYPE_SPEC, rid, col::TYPESPEC_SIG));
				match read_type_sig(&mut BlobReader::new(blob)) {
					Ok(sig) => self.sig_name(&sig, asm, None),
					Err(_) => format!("<token 0x{tok:x}>"),
				}
			}
			_ => format!("<token 0x{tok:x}>"),
		}
	}

	// canonical name of a signature type; ctx substitutes VAR / MVAR when given
	pub fn sig_name(&mut self, sig: &TypeSig, asm: u32, ctx: Option<&Ctx>) -> String {
		match sig {
			TypeSig::Prim(e) => prim_name(*e).map(|s| s.to_string()).unwrap_or_else(|| format!("et{e}")),
			TypeSig::Class(t) | TypeSig::ValueType(t) => self.type_token_name(asm, *t),
			TypeSig::Var(n) => match ctx.and_then(|c| c.ta.get(*n as usize).copied()) {
				Some(t) => self.canon_name(t),
				None => format!("!{n}"),
			},
			TypeSig::MVar(n) => match ctx.and_then(|c| c.ma.get(*n as usize).copied()) {
				Some(t) => self.canon_name(t),
				None => format!("!!{n}"),
			},
			TypeSig::SzArray(e) => format!("{}[]", self.sig_name(e, asm, ctx)),
			TypeSig::Array { elem, rank, .. } => format!("{}[{}]", self.sig_name(elem, asm, ctx), ",".repeat(rank.saturating_sub(1) as usize)),
			TypeSig::ByRef(e) => format!("{}&", self.sig_name(e, asm, ctx)),
			TypeSig::Ptr(e) => format!("{}*", self.sig_name(e, asm, ctx)),
			TypeSig::GenericInst { tok, args, .. } => {
				let head = self.type_token_name(asm, *tok);
				let a: Vec<String> = args.iter().map(|x| self.sig_name(x, asm, ctx)).collect();
				format!("{head}<{}>", a.join(","))
			}
			TypeSig::FnPtr(_) => "System.IntPtr".into(),
		}
	}

	// "Namespace.Outer+Inner`1" without type arguments
	pub fn def_name(&self, t: TypeId) -> String {
		let td = self.t(t);
		if let Some(d) = td.declaring {
			return format!("{}+{}", self.def_name(d), td.name);
		}
		if td.namespace.is_empty() { td.name.to_string() } else { format!("{}.{}", td.namespace, td.name) }
	}

	// Type.ToString() style: System.Collections.Generic.List`1[System.Int32]
	pub fn full_name(&self, t: TypeId) -> String {
		let td = self.t(t);
		match td.kind {
			TypeKind::Array => {
				let inner = if td.sz_array { String::new() } else { ",".repeat(td.rank as usize - 1) };
				return format!("{}[{}]", self.full_name(td.elem.unwrap()), inner);
			}
			TypeKind::ByRef => return format!("{}&", self.full_name(td.elem.unwrap())),
			TypeKind::Ptr => return format!("{}*", self.full_name(td.elem.unwrap())),
			TypeKind::GenericParam => return td.name.to_string(),
			_ => {}
		}
		let base = self.def_name(td.generic_def.unwrap_or(t));
		if !td.type_args.is_empty() {
			let a: Vec<String> = td.type_args.iter().map(|&x| self.full_name(x)).collect();
			return format!("{base}[{}]", a.join(","));
		}
		base
	}

	pub fn canon_name(&self, t: TypeId) -> String {
		let td = self.t(t);
		match td.kind {
			TypeKind::Array => {
				let inner = if td.sz_array { String::new() } else { ",".repeat(td.rank as usize - 1) };
				return format!("{}[{}]", self.canon_name(td.elem.unwrap()), inner);
			}
			TypeKind::ByRef => return format!("{}&", self.canon_name(td.elem.unwrap())),
			TypeKind::Ptr => return format!("{}*", self.canon_name(td.elem.unwrap())),
			TypeKind::GenericParam => return if td.gp_is_method { format!("!!{}", td.gp_index) } else { format!("!{}", td.gp_index) },
			_ => {}
		}
		if let Some(g) = td.generic_def {
			let a: Vec<String> = td.type_args.iter().map(|&x| self.canon_name(x)).collect();
			return format!("{}<{}>", self.def_name(g), a.join(","));
		}
		self.def_name(t)
	}

	// -------------------------------------------------------- type resolution

	pub fn resolve_type_token(&mut self, asm: u32, tok: u32, ctx: &Ctx, vt_hint: bool) -> Result<TypeId, Throw> {
		let table = token_table(tok);
		let rid = token_rid(tok);
		match table {
			tb::TYPE_DEF => Ok(self.type_def(asm, rid)),
			tb::TYPE_REF => {
				if let Some(&t) = self.assemblies[asm as usize].type_ref_cache.get(&tok) {
					return Ok(t);
				}
				let md = self.md(asm);
				let name = self.type_token_name(asm, tok);
				let scope = md.get(tb::TYPE_REF, rid, col::TYPEREF_SCOPE);
				let asm_name = if scope == 0 {
					"mscorlib".to_string()
				} else {
					match token_table(scope) {
						tb::ASSEMBLY_REF => md.str(md.get(tb::ASSEMBLY_REF, token_rid(scope), col::ASSEMBLYREF_NAME)).to_string(),
						tb::TYPE_REF => {
							let outer = self.resolve_type_token(asm, scope, ctx, false)?;
							match self.t(outer).assembly {
								Some(a) if self.assemblies[a as usize].md.is_some() => self.assemblies[a as usize].name.clone(),
								_ => "mscorlib".into(),
							}
						}
						tb::MODULE | tb::MODULE_REF => self.assemblies[asm as usize].name.clone(),
						_ => "mscorlib".into(),
					}
				};
				let t = self.resolve_type_by_name(&asm_name, &name, vt_hint)?;
				self.assemblies[asm as usize].type_ref_cache.insert(tok, t);
				Ok(t)
			}
			tb::TYPE_SPEC => {
				let md = self.md(asm);
				let blob = md.blob(md.get(tb::TYPE_SPEC, rid, col::TYPESPEC_SIG));
				let sig = match read_type_sig(&mut BlobReader::new(blob)) {
					Ok(s) => s,
					Err(e) => return Err(self.exception("System.BadImageFormatException", Some(&e.0))),
				};
				self.resolve_sig(&sig, asm, ctx)
			}
			_ => Err(self.exception("System.BadImageFormatException", Some(&format!("bad type token 0x{tok:x}")))),
		}
	}

	pub fn resolve_type_by_name(&mut self, asm_name: &str, name: &str, vt_hint: bool) -> Result<TypeId, Throw> {
		let asm = self.asm_by_name.get(&asm_name.to_ascii_lowercase()).copied();
		if let Some(a) = asm {
			if let Some(t) = self.find_type_in_assembly(a, name) {
				return Ok(t);
			}
		}
		if let Some(n) = self.native_type(name) {
			return Ok(n);
		}
		for a in 1..self.assemblies.len() as u32 {
			if let Some(t) = self.find_type_in_assembly(a, name) {
				return Ok(t);
			}
		}
		let framework = is_framework_assembly(asm_name);
		if asm.is_none() && !framework {
			if let Some(mut resolver) = self.assembly_resolver.take() {
				let bytes = resolver(asm_name);
				self.assembly_resolver = Some(resolver);
				if let Some(b) = bytes {
					if let Ok(view) = PeView::from_file(b) {
						if let Ok(loaded) = self.load_assembly(view, asm_name) {
							if let Some(t) = self.find_type_in_assembly(loaded, name) {
								return Ok(t);
							}
						}
					}
				}
			}
		}
		if framework {
			return Ok(self.stub_type(name, vt_hint));
		}
		Err(self.exception("System.TypeLoadException", Some(&format!("Could not load type '{name}' from assembly '{asm_name}'."))))
	}

	// lenient placeholder for a framework type the BCL does not define yet
	pub fn stub_type(&mut self, name: &str, value_type: bool) -> TypeId {
		if let Some(&t) = self.native_types.get(name) {
			return t;
		}
		let (ns, short) = match name.rfind('.') {
			Some(d) => (&name[..d], &name[d + 1..]),
			None => ("", name),
		};
		let mut def = NativeTypeDef::new(ns, short);
		def.kind = if value_type { TypeKind::ValueType } else { TypeKind::Class };
		def.lenient = true;
		let base_short = short.split('`').next().unwrap_or(short);
		if base_short.ends_with("EventHandler") || short.ends_with("Callback") || short.ends_with("Delegate") {
			def.delegate = true;
		}
		if let Some(bt) = short.rfind('`') {
			if let Ok(n) = short[bt + 1..].parse::<u32>() {
				def.generic = n;
			}
		}
		self.native_defs.insert(name.to_string(), Rc::new(def));
		self.warn_once(&format!("stub type {name}"));
		self.native_type(name).unwrap()
	}

	pub fn warn_once(&mut self, msg: &str) {
		if self.stub_warnings.insert(msg.to_string()) {
			self.host.log(&format!("[clr] {msg}"));
		}
	}

	pub fn resolve_sig(&mut self, sig: &TypeSig, asm: u32, ctx: &Ctx) -> Result<TypeId, Throw> {
		Ok(match sig {
			TypeSig::Prim(e) => {
				let n = prim_name(*e).unwrap_or("System.Object");
				self.ty(n)?
			}
			TypeSig::Class(t) => self.resolve_type_token(asm, *t, ctx, false)?,
			TypeSig::ValueType(t) => self.resolve_type_token(asm, *t, ctx, true)?,
			TypeSig::Var(n) => match ctx.ta.get(*n as usize) {
				Some(&t) => t,
				None => self.generic_param(*n, false),
			},
			TypeSig::MVar(n) => match ctx.ma.get(*n as usize) {
				Some(&t) => t,
				None => self.generic_param(*n, true),
			},
			TypeSig::SzArray(e) => {
				let e = self.resolve_sig(e, asm, ctx)?;
				self.array_of(e, 1)
			}
			TypeSig::Array { elem, rank, .. } => {
				let e = self.resolve_sig(elem, asm, ctx)?;
				self.array_of(e, *rank)
			}
			TypeSig::ByRef(e) => {
				let e = self.resolve_sig(e, asm, ctx)?;
				self.byref_of(e)
			}
			TypeSig::Ptr(e) => {
				let e = self.resolve_sig(e, asm, ctx)?;
				self.ptr_of(e)
			}
			TypeSig::GenericInst { value_type, tok, args } => {
				let def = self.resolve_type_token(asm, *tok, ctx, *value_type)?;
				let mut a = Vec::with_capacity(args.len());
				for x in args {
					a.push(self.resolve_sig(x, asm, ctx)?);
				}
				self.instantiate(def, &a)
			}
			TypeSig::FnPtr(_) => self.ty("System.IntPtr")?,
		})
	}

	pub fn generic_param(&mut self, n: u32, is_method: bool) -> TypeId {
		if let Some(&t) = self.generic_params.get(&(n, is_method)) {
			return t;
		}
		let key = if is_method { format!("!!{n}") } else { format!("!{n}") };
		let mut td = TypeData::new(Rc::from(""), Rc::from(key.as_str()), TypeKind::GenericParam, None);
		td.gp_index = n as i32;
		td.gp_is_method = is_method;
		td.loaded = true;
		let id = self.add_type(td);
		self.generic_params.insert((n, is_method), id);
		id
	}

	pub fn instantiate(&mut self, def: TypeId, args: &[TypeId]) -> TypeId {
		if args.is_empty() {
			return def;
		}
		let def = self.t(def).generic_def.unwrap_or(def);
		if let Some(&hit) = self.t(def).instances.get(args) {
			return hit;
		}
		let d = self.t(def);
		let mut td = TypeData::new(d.namespace.clone(), d.name.clone(), d.kind, d.assembly);
		td.flags = d.flags;
		td.rid = d.rid;
		td.native = d.native.clone();
		td.generic_def = Some(def);
		td.type_args = Rc::from(args.to_vec());
		td.generic_param_count = d.generic_param_count;
		td.declaring = d.declaring;
		td.is_delegate = d.is_delegate;
		td.lenient = d.lenient;
		td.prim = d.prim;
		td.enum_underlying = d.enum_underlying;
		let id = self.add_type(td);
		self.tm(def).instances.insert(args.to_vec(), id);
		id
	}

	pub fn array_of(&mut self, elem: TypeId, rank: u32) -> TypeId {
		if rank == 1 {
			if let Some(t) = self.t(elem).array_cache {
				return t;
			}
		} else if let Some(&(_, t)) = self.t(elem).rank_cache.iter().find(|(r, _)| *r == rank) {
			return t;
		}
		let asm = self.t(elem).assembly;
		let mut td = TypeData::new(Rc::from(""), Rc::from(""), TypeKind::Array, asm);
		td.elem = Some(elem);
		td.rank = rank;
		td.sz_array = rank == 1;
		let id = self.add_type(td);
		if rank == 1 {
			self.tm(elem).array_cache = Some(id);
		} else {
			self.tm(elem).rank_cache.push((rank, id));
		}
		id
	}

	pub fn byref_of(&mut self, elem: TypeId) -> TypeId {
		if let Some(t) = self.t(elem).byref_cache {
			return t;
		}
		let asm = self.t(elem).assembly;
		let mut td = TypeData::new(Rc::from(""), Rc::from(""), TypeKind::ByRef, asm);
		td.elem = Some(elem);
		td.loaded = true;
		let id = self.add_type(td);
		self.tm(elem).byref_cache = Some(id);
		id
	}

	pub fn ptr_of(&mut self, elem: TypeId) -> TypeId {
		if let Some(t) = self.t(elem).ptr_cache {
			return t;
		}
		let asm = self.t(elem).assembly;
		let mut td = TypeData::new(Rc::from(""), Rc::from(""), TypeKind::Ptr, asm);
		td.elem = Some(elem);
		td.loaded = true;
		td.prim = Some(Prim::I);
		let id = self.add_type(td);
		self.tm(elem).ptr_cache = Some(id);
		id
	}

	pub fn ctx_of(&self, t: TypeId, m: Option<MethodId>) -> Ctx {
		Ctx { ta: self.t(t).type_args.clone(), ma: m.map(|m| self.m(m).method_args.clone()).unwrap_or_else(|| Rc::from(Vec::new())) }
	}

	pub fn next_hash_code(&mut self) -> i32 {
		self.next_hash = (self.next_hash.wrapping_mul(1103515245).wrapping_add(12345)) & 0x3fffffff;
		self.next_hash
	}
}

pub fn type_def_name(md: &Metadata, nested_of: &FxHashMap<u32, u32>, rid: u32) -> String {
	let name = md.str(md.get(tb::TYPE_DEF, rid, col::TYPEDEF_NAME));
	if let Some(&enc) = nested_of.get(&rid) {
		if enc != rid {
			return format!("{}+{}", type_def_name(md, nested_of, enc), name);
		}
	}
	let ns = md.str(md.get(tb::TYPE_DEF, rid, col::TYPEDEF_NAMESPACE));
	if ns.is_empty() { name.to_string() } else { format!("{ns}.{name}") }
}
