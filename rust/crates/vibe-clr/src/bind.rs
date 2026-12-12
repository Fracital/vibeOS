// Member loading (metadata and native types), member reference binding, token resolution,
// virtual and interface dispatch, and type compatibility tests.

use std::rc::Rc;

use crate::metadata::table as tb;
use crate::metadata::{col, et, read_field_sig, read_method_sig, read_method_spec_sig, token, token_rid, token_table, BlobReader, MethodSig, TypeSig};
use crate::runtime::*;
use crate::types::*;
use crate::value::*;

impl Runtime {
	pub fn ensure_loaded(&mut self, t: TypeId) {
		if !self.t(t).loaded {
			self.load_type_members(t);
		}
	}

	pub fn base_of(&mut self, t: TypeId) -> Option<TypeId> {
		self.ensure_loaded(t);
		self.t(t).base
	}

	pub fn find_methods(&mut self, t: TypeId, name: &str) -> Vec<MethodId> {
		self.ensure_loaded(t);
		self.t(t).methods_by_name.get(name).cloned().unwrap_or_default()
	}

	pub fn find_field(&mut self, t: TypeId, name: &str) -> Option<FieldId> {
		let mut cur = Some(t);
		while let Some(c) = cur {
			self.ensure_loaded(c);
			for &f in &self.t(c).fields {
				if &*self.f(f).name == name {
					return Some(f);
				}
			}
			cur = self.t(c).base;
		}
		None
	}

	pub fn is_subclass_of(&mut self, t: TypeId, other: TypeId) -> bool {
		let mut cur = self.base_of(t);
		while let Some(c) = cur {
			if c == other {
				return true;
			}
			cur = self.base_of(c);
		}
		false
	}

	fn load_type_members(&mut self, t: TypeId) {
		self.tm(t).loaded = true;
		if self.t(t).kind == TypeKind::Array {
			let a = self.wk.array;
			let td = self.tm(t);
			td.base = Some(a);
			td.instance_slots = 0;
			return;
		}
		if self.t(t).native.is_some() {
			self.load_native_members(t);
		} else if self.t(t).assembly.map(|a| self.assemblies[a as usize].md.is_some()).unwrap_or(false) {
			self.load_metadata_members(t);
		}
		let ms = self.t(t).methods.clone();
		for m in ms {
			let name = self.m(m).name.clone();
			self.tm(t).methods_by_name.entry(name).or_default().push(m);
		}
	}

	fn load_native_members(&mut self, t: TypeId) {
		let def = self.t(t).native.clone().unwrap();
		let full = def.full_name();
		let kind = self.t(t).kind;
		let base_name: Option<String> = match &def.base {
			Some(b) => b.clone(),
			None => {
				if full == "System.Object" || kind == TypeKind::Interface {
					None
				} else if def.delegate {
					Some("System.MulticastDelegate".into())
				} else if kind == TypeKind::Enum {
					Some("System.Enum".into())
				} else if kind == TypeKind::ValueType {
					Some("System.ValueType".into())
				} else {
					Some("System.Object".into())
				}
			}
		};
		let ctx = self.ctx_of(t, None);
		let base = base_name.map(|b| self.type_from_native_name(&b, &ctx));
		self.tm(t).base = base;
		if let Some(b) = base {
			self.ensure_loaded(b);
		}
		let ifaces: Vec<TypeId> = def.interfaces.iter().map(|n| self.type_from_native_name(n, &ctx)).collect();
		self.tm(t).interfaces = ifaces;
		if kind == TypeKind::Enum && self.t(t).enum_underlying.is_none() {
			let i4 = self.wk.int32;
			let td = self.tm(t);
			td.enum_underlying = Some(i4);
			td.prim = Some(Prim::I4);
		}
		let mut slot = base.map(|b| self.t(b).instance_slots).unwrap_or(0);
		let mut static_slot = 0u32;
		let mut statics: Vec<(FieldId, Option<&NInit>)> = Vec::new();
		for nf in &def.fields {
			let fid = self.add_field(FieldData {
				decl: t,
				name: Rc::from(nf.name.as_str()),
				flags: 0x6 | if nf.is_static { 0x10 } else { 0 },
				rid: 0,
				sig: None,
				native_type_name: Some(nf.ty.clone()),
				slot: 0,
				resolved: None,
				constant: None,
				rva: 0,
			});
			if nf.is_static {
				self.fields[fid as usize].slot = static_slot;
				static_slot += 1;
				statics.push((fid, Some(&nf.init)));
			} else {
				self.fields[fid as usize].slot = slot;
				slot += 1;
			}
			self.tm(t).fields.push(fid);
		}
		let mut enum_consts = Vec::new();
		if kind == TypeKind::Enum {
			for (name, v) in &def.enum_values {
				let fid = self.add_field(FieldData {
					decl: t,
					name: Rc::from(name.as_str()),
					flags: 0x6 | 0x10 | 0x40,
					rid: 0,
					sig: None,
					native_type_name: Some(full.clone()),
					slot: static_slot,
					resolved: None,
					constant: Some(Value::I4(*v as i32)),
					rva: 0,
				});
				static_slot += 1;
				enum_consts.push((fid, Value::I4(*v as i32)));
				self.tm(t).fields.push(fid);
			}
		}
		self.tm(t).instance_slots = slot;
		self.tm(t).statics = vec![Value::Null; static_slot as usize];
		for (fid, init) in statics {
			let s = self.f(fid).slot;
			let v = match init {
				Some(NInit::Lazy(f)) => {
					self.tm(t).lazy_statics.push((s, *f));
					Value::Null
				}
				Some(NInit::I4(x)) => Value::I4(*x),
				Some(NInit::F(x)) => Value::F(*x),
				Some(NInit::Str(x)) => self.new_str(x),
				Some(NInit::Null) => Value::Null,
				_ => {
					let ft = self.field_type(fid);
					self.default_value(ft)
				}
			};
			self.tm(t).statics[s as usize] = v;
		}
		for (fid, v) in enum_consts {
			let s = self.f(fid).slot;
			self.tm(t).statics[s as usize] = v;
		}
		let mut has_ctor = false;
		let mut has_invoke = false;
		for (key, imp) in &def.methods {
			let m = self.make_native_method(t, key, imp.clone());
			has_ctor |= &*self.m(m).name == ".ctor";
			has_invoke |= &*self.m(m).name == "Invoke";
			self.tm(t).methods.push(m);
		}
		if def.delegate {
			if !has_ctor {
				let m = self.make_native_method(t, ".ctor(object,IntPtr)", Rc::new(|rt: &mut Runtime, a: &[Value], _| {
					rt.init_delegate(a[0], a[1], a[2]);
					Ok(Value::Null)
				}));
				self.tm(t).methods.push(m);
			}
			if !has_invoke {
				let m = self.make_native_method(t, "virtual Invoke(...)", Rc::new(|rt: &mut Runtime, a: &[Value], _| rt.invoke_delegate(a[0], &a[1..])));
				self.tm(t).methods.push(m);
			}
		}
	}

	// static native fields whose initial value is computed on first use
	pub fn init_lazy_statics(&mut self, t: TypeId) {
		let lazy = std::mem::take(&mut self.tm(t).lazy_statics);
		for (slot, f) in lazy {
			let v = f(self);
			self.tm(t).statics[slot as usize] = v;
		}
	}

	pub fn make_native_method(&mut self, t: TypeId, key: &str, imp: NativeFn) -> MethodId {
		let p = parse_native_key(key);
		let mut flags: u16 = 0x6 | 0x80;
		if p.is_static {
			flags |= 0x10;
		}
		if p.is_virtual {
			flags |= 0x40;
		}
		if p.name == ".ctor" || p.name == ".cctor" {
			flags |= 0x1800;
		}
		let mut m = MethodData::new(t, Rc::from(p.name.as_str()), flags, 0, 0, None);
		m.native = Some(imp);
		m.native_key = Rc::from(key);
		m.has_this = !p.is_static;
		m.generic_param_count = p.generic;
		match &p.params {
			Some(ps) => {
				m.param_count = ps.len() as i32;
				let g = if p.generic > 0 { format!("<{}>", p.generic) } else { String::new() };
				m.raw_key = Rc::from(format!("{g}({})", ps.join(",")).as_str());
				let args = self.t(t).type_args.clone();
				let subst: Vec<String> = ps.iter().map(|n| self.substitute_name(n, &args)).collect();
				m.sig_key = Rc::from(format!("({})", subst.join(",")).as_str());
				m.native_params = Some(Rc::from(ps.clone()));
			}
			None => {
				m.param_count = -1;
				m.raw_key = Rc::from("(...)");
				m.sig_key = Rc::from("(...)");
			}
		}
		self.add_method(m, None)
	}

	// replaces !n (not !!n) with the canonical names of the type arguments
	fn substitute_name(&self, name: &str, args: &[TypeId]) -> String {
		if args.is_empty() {
			return name.to_string();
		}
		let b = name.as_bytes();
		let mut out = String::new();
		let mut i = 0;
		while i < b.len() {
			if b[i] == b'!' && (i == 0 || b[i - 1] != b'!') && i + 1 < b.len() && b[i + 1].is_ascii_digit() {
				let mut j = i + 1;
				while j < b.len() && b[j].is_ascii_digit() {
					j += 1;
				}
				let n: usize = name[i + 1..j].parse().unwrap_or(0);
				match args.get(n) {
					Some(&a) => out.push_str(&self.canon_name(a)),
					None => out.push_str(&name[i..j]),
				}
				i = j;
				continue;
			}
			out.push(b[i] as char);
			i += 1;
		}
		out
	}

	// parses "System.Collections.Generic.IEnumerable`1<!0>" style names used by native defs
	pub fn type_from_native_name(&mut self, name: &str, ctx: &Ctx) -> TypeId {
		let c = canon_type_name(name);
		if let Some(rest) = c.strip_prefix('!') {
			let (is_method, rest) = match rest.strip_prefix('!') {
				Some(r) => (true, r),
				None => (false, rest),
			};
			let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
			if !digits.is_empty() {
				let n: u32 = digits.parse().unwrap_or(0);
				let src = if is_method { &ctx.ma } else { &ctx.ta };
				let mut t = match src.get(n as usize) {
					Some(&t) => t,
					None => self.generic_param(n, is_method),
				};
				let mut rest = &rest[digits.len()..];
				loop {
					if let Some(r) = rest.strip_prefix("[]") {
						t = self.array_of(t, 1);
						rest = r;
					} else if let Some(r) = rest.strip_prefix('&') {
						t = self.byref_of(t);
						rest = r;
					} else {
						break;
					}
				}
				return t;
			}
		}
		if let Some(e) = c.strip_suffix("[]") {
			let e = self.type_from_native_name(e, ctx);
			return self.array_of(e, 1);
		}
		if let Some(e) = c.strip_suffix('&') {
			let e = self.type_from_native_name(e, ctx);
			return self.byref_of(e);
		}
		if let Some(lt) = c.find('<') {
			if lt > 0 && c.ends_with('>') {
				let def = self.type_from_native_name(&c[..lt], ctx);
				let args: Vec<TypeId> = split_top_level(&c[lt + 1..c.len() - 1]).iter().map(|a| self.type_from_native_name(a, ctx)).collect();
				return self.instantiate(def, &args);
			}
		}
		if let Some(t) = self.find_type(&c) {
			return t;
		}
		self.stub_type(&c, false)
	}

	fn load_metadata_members(&mut self, t: TypeId) {
		let asm = self.t(t).assembly.unwrap();
		let md = self.md(asm);
		let rid = self.t(t).rid;
		let ctx = self.ctx_of(t, None);
		let ext = md.get(tb::TYPE_DEF, rid, col::TYPEDEF_EXTENDS);
		if ext != 0 && token_rid(ext) != 0 {
			match self.resolve_type_token(asm, ext, &ctx, false) {
				Ok(b) => {
					self.tm(t).base = Some(b);
					self.ensure_loaded(b);
				}
				Err(_) => {
					let n = self.full_name(t);
					self.warn_once(&format!("base type of {n} failed to load"));
				}
			}
		} else if self.t(t).kind != TypeKind::Interface && self.def_name(t) != "System.Object" {
			let b = if self.def_name(t) == "<Module>" { None } else { Some(self.wk.object) };
			self.tm(t).base = b;
		}
		let mut ifaces = Vec::new();
		for r in md.rows_where(tb::INTERFACE_IMPL, col::IFACE_CLASS, rid) {
			if let Ok(i) = self.resolve_type_token(asm, md.get(tb::INTERFACE_IMPL, r, col::IFACE_IFACE), &ctx, false) {
				ifaces.push(i);
			}
		}
		self.tm(t).interfaces = ifaces;
		let mut slot = self.t(t).base.map(|b| self.t(b).instance_slots).unwrap_or(0);
		let mut static_slot = 0u32;
		let (fs, fe) = md.list_range(tb::TYPE_DEF, rid, col::TYPEDEF_FIELDS, tb::FIELD);
		for fr in fs..fe {
			let flags = md.get(tb::FIELD, fr, col::FIELD_FLAGS) as u16;
			let sig = read_field_sig(md.blob(md.get(tb::FIELD, fr, col::FIELD_SIG))).ok();
			let mut fd = FieldData { decl: t, name: md.str(md.get(tb::FIELD, fr, col::FIELD_NAME)), flags, rid: fr, sig, native_type_name: None, slot: 0, resolved: None, constant: None, rva: 0 };
			if fd.is_literal() {
				fd.constant = self.read_constant(asm, token(tb::FIELD, fr));
				fd.slot = static_slot;
				static_slot += 1;
			} else if fd.is_static() {
				fd.slot = static_slot;
				static_slot += 1;
			} else {
				fd.slot = slot;
				slot += 1;
			}
			let rva_rows = md.rows_where(tb::FIELD_RVA, col::FIELDRVA_FIELD, fr);
			if let Some(&r) = rva_rows.first() {
				fd.rva = md.get(tb::FIELD_RVA, r, col::FIELDRVA_RVA);
			}
			let fid = self.add_field(fd);
			self.tm(t).fields.push(fid);
		}
		self.tm(t).instance_slots = slot;
		self.tm(t).statics = vec![Value::Null; static_slot as usize];
		if !self.t(t).is_generic_definition() {
			let fl = self.t(t).fields.clone();
			for f in fl {
				if self.f(f).is_static() {
					let v = if self.f(f).is_literal() {
						self.f(f).constant.unwrap_or(Value::Null)
					} else {
						let ft = self.field_type(f);
						self.default_value(ft)
					};
					let s = self.f(f).slot;
					self.tm(t).statics[s as usize] = v;
				}
			}
		}
		let (ms, me) = md.list_range(tb::TYPE_DEF, rid, col::TYPEDEF_METHODS, tb::METHOD_DEF);
		for mr in ms..me {
			let Ok(sig) = read_method_sig(md.blob(md.get(tb::METHOD_DEF, mr, col::METHOD_SIG))) else { continue };
			let flags = md.get(tb::METHOD_DEF, mr, col::METHOD_FLAGS) as u16;
			let impl_flags = md.get(tb::METHOD_DEF, mr, col::METHOD_IMPLFLAGS) as u16;
			let raw = self.sig_key_of(&sig, asm, None);
			let sk = self.sig_key_of(&sig, asm, Some(&ctx));
			let mut m = MethodData::new(t, md.str(md.get(tb::METHOD_DEF, mr, col::METHOD_NAME)), flags, impl_flags, mr, Some(Rc::new(sig)));
			m.raw_key = Rc::from(raw.as_str());
			m.sig_key = Rc::from(sk.as_str());
			if flags & 0x2000 != 0 {
				if let Some(&im) = md.rows_where(tb::IMPL_MAP, col::IMPLMAP_MEMBER, token(tb::METHOD_DEF, mr)).first() {
					let scope = md.get(tb::IMPL_MAP, im, col::IMPLMAP_SCOPE);
					let entry = md.str(md.get(tb::IMPL_MAP, im, col::IMPLMAP_NAME));
					m.pinvoke = Some(Rc::new(PInvokeInfo {
						dll: md.str(md.get(tb::MODULE_REF, scope, col::MODULEREF_NAME)).to_string(),
						entry: if entry.is_empty() { m.name.to_string() } else { entry.to_string() },
						flags: md.get(tb::IMPL_MAP, im, col::IMPLMAP_FLAGS) as u16,
					}));
				}
			}
			let id = self.add_method(m, None);
			self.tm(t).methods.push(id);
		}
		let rows: Vec<(u32, u32)> = md.rows_where(tb::METHOD_IMPL, col::METHODIMPL_CLASS, rid).into_iter().map(|r| (md.get(tb::METHOD_IMPL, r, col::METHODIMPL_BODY), md.get(tb::METHOD_IMPL, r, col::METHODIMPL_DECL))).collect();
		self.tm(t).method_impl_rows = rows;
	}

	pub fn sig_key_of(&mut self, sig: &MethodSig, asm: u32, ctx: Option<&Ctx>) -> String {
		let g = if sig.generic_param_count > 0 { format!("<{}>", sig.generic_param_count) } else { String::new() };
		let c2 = ctx.map(|c| Ctx { ta: c.ta.clone(), ma: Rc::from(Vec::new()) });
		let ps: Vec<String> = sig.params.iter().map(|p| self.sig_name(p, asm, c2.as_ref())).collect();
		format!("{g}({})", ps.join(","))
	}

	pub fn read_constant(&mut self, asm: u32, parent: u32) -> Option<Value> {
		let md = self.md(asm);
		let rows = md.rows_where(tb::CONSTANT, col::CONSTANT_PARENT, parent);
		let &r = rows.first()?;
		let ty = md.get(tb::CONSTANT, r, col::CONSTANT_TYPE) as u8;
		let b = md.blob(md.get(tb::CONSTANT, r, col::CONSTANT_VALUE)).to_vec();
		let mut rd = BlobReader::new(&b);
		Some(match ty {
			et::BOOLEAN => Value::I4((b.first().copied().unwrap_or(0) != 0) as i32),
			et::CHAR | et::U2 => Value::I4(rd.u16() as i32),
			et::I1 => Value::I4(b.first().copied().unwrap_or(0) as i8 as i32),
			et::U1 => Value::I4(b.first().copied().unwrap_or(0) as i32),
			et::I2 => Value::I4(rd.u16() as i16 as i32),
			et::I4 | et::U4 => Value::I4(rd.u32() as i32),
			et::I8 | et::U8 => Value::I8(rd.u64() as i64),
			et::R4 => Value::F(rd.f32() as f64),
			et::R8 => Value::F(rd.f64()),
			et::STRING => {
				let s: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
				self.new_string(&s)
			}
			_ => Value::Null,
		})
	}

	pub fn field_type(&mut self, f: FieldId) -> TypeId {
		if let Some(t) = self.f(f).resolved {
			return t;
		}
		let decl = self.f(f).decl;
		let ctx = self.ctx_of(decl, None);
		let t = if let Some(n) = self.f(f).native_type_name.clone() {
			self.type_from_native_name(&n, &ctx)
		} else {
			let sig = self.f(f).sig.clone();
			let asm = self.t(decl).assembly.unwrap_or(0);
			match sig {
				Some(s) => self.resolve_sig(&s, asm, &ctx).unwrap_or(self.wk.object),
				None => self.wk.object,
			}
		};
		self.fields[f as usize].resolved = Some(t);
		t
	}

	pub fn param_types(&mut self, m: MethodId) -> Rc<[TypeId]> {
		if let Some(p) = &self.m(m).site_params {
			return p.clone();
		}
		if let Some(p) = &self.m(m).params {
			return p.clone();
		}
		let r = self.method_param_types(m).unwrap_or_else(|_| Rc::from(Vec::new()));
		self.mm(m).params = Some(r.clone());
		r
	}

	pub fn method_param_types(&mut self, m: MethodId) -> Result<Rc<[TypeId]>, Throw> {
		let decl = self.m(m).decl;
		let ctx = self.ctx_of(decl, Some(m));
		if self.m(m).native.is_some() || self.m(m).sig.is_none() {
			let Some(np) = self.m(m).native_params.clone() else { return Ok(Rc::from(Vec::new())) };
			let v: Vec<TypeId> = np.iter().map(|n| self.type_from_native_name(n, &ctx)).collect();
			return Ok(Rc::from(v));
		}
		let sig = self.m(m).sig.clone().unwrap();
		let asm = self.t(decl).assembly.unwrap_or(0);
		let mut v = Vec::with_capacity(sig.params.len());
		for p in &sig.params {
			v.push(self.resolve_sig(p, asm, &ctx)?);
		}
		Ok(Rc::from(v))
	}

	pub fn ret_type(&mut self, m: MethodId) -> TypeId {
		if let Some(r) = self.m(m).site_ret {
			return r;
		}
		if let Some(r) = self.m(m).ret {
			return r;
		}
		let r = if self.m(m).native.is_some() || self.m(m).sig.is_none() {
			self.wk.object
		} else {
			let decl = self.m(m).decl;
			let ctx = self.ctx_of(decl, Some(m));
			let sig = self.m(m).sig.clone().unwrap();
			let asm = self.t(decl).assembly.unwrap_or(0);
			self.resolve_sig(&sig.ret, asm, &ctx).unwrap_or(self.wk.object)
		};
		self.mm(m).ret = Some(r);
		r
	}

	pub fn instantiate_method(&mut self, m: MethodId, args: &[TypeId]) -> MethodId {
		if args.is_empty() {
			return m;
		}
		let def = self.m(m).def;
		let key: String = args.iter().map(|a| a.to_string()).collect::<Vec<_>>().join(",");
		if let Some(&hit) = self.m(def).inst_cache.get(&key) {
			return hit;
		}
		let src = self.m(m);
		let mut im = MethodData::new(src.decl, src.name.clone(), src.flags, src.impl_flags, src.rid, src.sig.clone());
		im.method_args = Rc::from(args.to_vec());
		im.native = src.native.clone();
		im.native_key = src.native_key.clone();
		im.raw_key = src.raw_key.clone();
		im.sig_key = src.sig_key.clone();
		im.param_count = src.param_count;
		im.has_this = src.has_this;
		im.pinvoke = src.pinvoke.clone();
		im.native_params = src.native_params.clone();
		im.generic_param_count = src.generic_param_count;
		let id = self.add_method(im, Some(def));
		self.mm(def).inst_cache.insert(key, id);
		id
	}

	// ----------------------------------------------------- token resolution

	pub fn resolve_method_token(&mut self, asm: u32, tok: u32, ctx: &Ctx) -> Result<MethodId, Throw> {
		let table = token_table(tok);
		let rid = token_rid(tok);
		let md = self.md(asm);
		match table {
			tb::METHOD_DEF => {
				let owner = self.method_def_owner(asm, rid);
				self.ensure_loaded(owner);
				let found = self.t(owner).methods.iter().copied().find(|&m| self.m(m).rid == rid);
				match found {
					Some(m) => Ok(m),
					None => Err(self.exception("System.MissingMethodException", Some(&format!("method 0x{tok:x}")))),
				}
			}
			tb::MEMBER_REF => {
				let parent = md.get(tb::MEMBER_REF, rid, col::MEMBERREF_PARENT);
				let name = md.str(md.get(tb::MEMBER_REF, rid, col::MEMBERREF_NAME));
				let sig = match read_method_sig(md.blob(md.get(tb::MEMBER_REF, rid, col::MEMBERREF_SIG))) {
					Ok(s) => s,
					Err(e) => return Err(self.exception("System.BadImageFormatException", Some(&e.0))),
				};
				let pt = token_table(parent);
				if pt == tb::METHOD_DEF {
					return self.resolve_method_token(asm, parent, ctx);
				}
				let p = if pt == tb::MODULE_REF { self.type_def(asm, 1) } else { self.resolve_type_token(asm, parent, ctx, false)? };
				self.bind_method(p, &name, &sig, asm)
			}
			tb::METHOD_SPEC => {
				let gm = self.resolve_method_token(asm, md.get(tb::METHOD_SPEC, rid, col::METHODSPEC_METHOD), ctx)?;
				let sigs = match read_method_spec_sig(md.blob(md.get(tb::METHOD_SPEC, rid, col::METHODSPEC_INST))) {
					Ok(s) => s,
					Err(e) => return Err(self.exception("System.BadImageFormatException", Some(&e.0))),
				};
				let mut args = Vec::new();
				for s in &sigs {
					args.push(self.resolve_sig(s, asm, ctx)?);
				}
				Ok(self.instantiate_method(gm, &args))
			}
			_ => Err(self.exception("System.BadImageFormatException", Some(&format!("bad method token 0x{tok:x}")))),
		}
	}

	pub fn method_def_owner(&mut self, asm: u32, rid: u32) -> TypeId {
		let owners = match &self.assemblies[asm as usize].method_owners {
			Some(o) => o.clone(),
			None => {
				let md = self.md(asm);
				let mut o = vec![0u32; md.count(tb::METHOD_DEF) as usize + 2];
				for t in 1..=md.count(tb::TYPE_DEF) {
					let (s, e) = md.list_range(tb::TYPE_DEF, t, col::TYPEDEF_METHODS, tb::METHOD_DEF);
					for m in s..e {
						if (m as usize) < o.len() {
							o[m as usize] = t;
						}
					}
				}
				let o = Rc::new(o);
				self.assemblies[asm as usize].method_owners = Some(o.clone());
				o
			}
		};
		let t = owners.get(rid as usize).copied().unwrap_or(1).max(1);
		self.type_def(asm, t)
	}

	pub fn field_def_owner(&mut self, asm: u32, rid: u32) -> TypeId {
		let owners = match &self.assemblies[asm as usize].field_owners {
			Some(o) => o.clone(),
			None => {
				let md = self.md(asm);
				let mut o = vec![0u32; md.count(tb::FIELD) as usize + 2];
				for t in 1..=md.count(tb::TYPE_DEF) {
					let (s, e) = md.list_range(tb::TYPE_DEF, t, col::TYPEDEF_FIELDS, tb::FIELD);
					for f in s..e {
						if (f as usize) < o.len() {
							o[f as usize] = t;
						}
					}
				}
				let o = Rc::new(o);
				self.assemblies[asm as usize].field_owners = Some(o.clone());
				o
			}
		};
		let t = owners.get(rid as usize).copied().unwrap_or(1).max(1);
		self.type_def(asm, t)
	}

	// binds a call-site signature (member reference) to a method of parent or its bases
	pub fn bind_method(&mut self, parent: TypeId, name: &str, sig: &MethodSig, site_asm: u32) -> Result<MethodId, Throw> {
		let raw_key = self.sig_key_of(sig, site_asm, None);
		let count = sig.params.len() as i32;
		if self.t(parent).kind == TypeKind::Array && name == ".ctor" {
			// array constructors are runtime-provided (ECMA-335 II.14.2); newobj builds the
			// array itself, so the method only carries the signature
			let key = format!("arrayctor:{raw_key}");
			if let Some(&m) = self.t(parent).lenient_methods.get(&key) {
				return Ok(m);
			}
			let mut m = MethodData::new(parent, Rc::from(".ctor"), 0x1886, 0x3, 0, Some(Rc::new(sig.clone())));
			m.raw_key = Rc::from(raw_key.as_str());
			m.sig_key = m.raw_key.clone();
			m.native = Some(Rc::new(|rt: &mut Runtime, _: &[Value], _| Err(rt.exception("System.InvalidProgramException", Some("array constructor called directly")))));
			let id = self.add_method(m, None);
			self.tm(parent).lenient_methods.insert(key, id);
			return Ok(id);
		}
		let mut cur = Some(parent);
		while let Some(t) = cur {
			let list = self.find_methods(t, name);
			for &m in &list {
				if *self.m(m).raw_key == *raw_key && self.m(m).has_this == sig.has_this {
					return Ok(m);
				}
			}
			if self.t(t).native.is_some() {
				let loose: Vec<MethodId> = list.iter().copied().filter(|&m| self.m(m).has_this == sig.has_this && (self.m(m).param_count == count || self.m(m).param_count == -1)).collect();
				let exact: Vec<MethodId> = loose.iter().copied().filter(|&m| self.m(m).param_count == count).collect();
				let pick = if !exact.is_empty() { exact } else { loose };
				if !pick.is_empty() {
					// several natives with the same arity: choose by parameter names, else the first
					let best = pick.iter().copied().find(|&m| *self.m(m).raw_key == *raw_key).or_else(|| self.closest_overload(&pick, sig, site_asm)).unwrap_or(pick[0]);
					return Ok(self.site_bound(best, sig, site_asm, parent));
				}
			}
			if self.t(t).native.is_some() && self.t(t).lenient {
				break;
			}
			cur = self.base_of(t);
		}
		if self.t(parent).is_interface() && self.t(parent).native.is_some() && sig.has_this {
			// a member of a framework interface the BCL declares without methods
			// (IComparable`1.CompareTo, IEquatable`1.Equals): bind an abstract slot so
			// callvirt reaches the implementation on the object's type
			let key = format!("iface:{name}{raw_key}");
			if let Some(&m) = self.t(parent).lenient_methods.get(&key) {
				return Ok(m);
			}
			let ctx = self.ctx_of(parent, None);
			let sk = self.sig_key_of(sig, site_asm, Some(&ctx));
			let mut m = MethodData::new(parent, Rc::from(name), 0x5c6, 0, 0, Some(Rc::new(sig.clone())));
			m.raw_key = Rc::from(raw_key.as_str());
			m.sig_key = Rc::from(sk.as_str());
			let mut ps = Vec::new();
			for p in &sig.params {
				ps.push(self.resolve_sig(p, site_asm, &ctx).unwrap_or(self.wk.object));
			}
			m.site_params = Some(Rc::from(ps));
			m.site_ret = Some(self.resolve_sig(&sig.ret, site_asm, &ctx).unwrap_or(self.wk.object));
			let id = self.add_method(m, None);
			self.tm(parent).lenient_methods.insert(key, id);
			return Ok(id);
		}
		let lenient_name = name.starts_with("get_") || name.starts_with("set_") || name.starts_with("add_") || name.starts_with("remove_");
		if self.t(parent).lenient || (self.t(parent).native.is_some() && lenient_name) {
			return Ok(self.lenient_method(parent, name, sig, site_asm));
		}
		let mut cur = Some(parent);
		while let Some(t) = cur {
			if self.t(t).lenient {
				return Ok(self.lenient_method(parent, name, sig, site_asm));
			}
			cur = self.base_of(t);
		}
		let pn = self.full_name(parent);
		Err(self.exception("System.MissingMethodException", Some(&format!("Method not found: '{pn}.{name}{raw_key}'."))))
	}

	fn closest_overload(&mut self, cands: &[MethodId], sig: &MethodSig, asm: u32) -> Option<MethodId> {
		let want: Vec<String> = sig.params.iter().map(|p| self.sig_name(p, asm, None)).collect();
		let mut best = None;
		let mut best_score = -1;
		for &m in cands {
			let Some(np) = self.m(m).native_params.clone() else { continue };
			let mut score = 0;
			for i in 0..want.len().min(np.len()) {
				if np[i] == want[i] {
					score += 3;
				} else if np[i] == "System.Object" {
					score += 1;
				}
			}
			if score > best_score {
				best_score = score;
				best = Some(m);
			}
		}
		best
	}

	// a native method bound by arity keeps the call site's parameter types so it can format arguments
	fn site_bound(&mut self, m: MethodId, sig: &MethodSig, asm: u32, parent: TypeId) -> MethodId {
		let raw_key = self.sig_key_of(sig, asm, None);
		if *self.m(m).raw_key == *raw_key {
			return m;
		}
		let key = format!("site:{raw_key}");
		if let Some(&hit) = self.m(m).inst_cache.get(&key) {
			return hit;
		}
		let src = self.m(m);
		let mut b = MethodData::new(src.decl, src.name.clone(), src.flags, src.impl_flags, 0, None);
		b.native = src.native.clone();
		b.native_key = src.native_key.clone();
		b.raw_key = Rc::from(raw_key.as_str());
		b.sig_key = src.sig_key.clone();
		b.has_this = src.has_this;
		b.param_count = sig.params.len() as i32;
		b.generic_param_count = sig.generic_param_count;
		b.native_params = src.native_params.clone();
		let def = src.def;
		let ctx = self.ctx_of(parent, None);
		let mut ps = Vec::new();
		for p in &sig.params {
			ps.push(self.resolve_sig(p, asm, &ctx).unwrap_or(self.wk.object));
		}
		b.site_params = Some(Rc::from(ps));
		b.site_ret = Some(self.resolve_sig(&sig.ret, asm, &ctx).unwrap_or(self.wk.object));
		let id = self.add_method(b, Some(def));
		self.mm(m).inst_cache.insert(key, id);
		id
	}

	// property bag behaviour for framework members the BCL does not implement yet
	pub fn lenient_method(&mut self, parent: TypeId, name: &str, sig: &MethodSig, asm: u32) -> MethodId {
		let raw_key = self.sig_key_of(sig, asm, None);
		let cache_key = format!("lenient:{name}{raw_key}:{}", sig.has_this);
		if let Some(&hit) = self.t(parent).lenient_methods.get(&cache_key) {
			return hit;
		}
		let ctx = self.ctx_of(parent, None);
		let mut params = Vec::new();
		for p in &sig.params {
			params.push(self.resolve_sig(p, asm, &ctx).unwrap_or(self.wk.object));
		}
		let ret = self.resolve_sig(&sig.ret, asm, &ctx).unwrap_or(self.wk.object);
		let mut flags: u16 = 0x6;
		if !sig.has_this {
			flags |= 0x10;
		} else if name != ".ctor" {
			// instance members dispatch virtually, so a lenient base type (MemberInfo) still
			// reaches the implementation on the object's real type (Type.get_Name)
			flags |= 0x40;
		}
		if name == ".ctor" {
			flags |= 0x1800;
		}
		let mut m = MethodData::new(parent, Rc::from(name), flags, 0, 0, Some(Rc::new(sig.clone())));
		m.raw_key = Rc::from(raw_key.as_str());
		m.sig_key = Rc::from(raw_key.as_str());
		m.site_params = Some(Rc::from(params));
		m.site_ret = Some(ret);
		let nm = name.to_string();
		let has_this = sig.has_this;
		m.native = Some(Rc::new(move |rt: &mut Runtime, a: &[Value], _| rt.lenient_call(parent, &nm, a, ret, has_this)));
		let pn = self.full_name(parent);
		self.warn_once(&format!("lenient member {pn}.{name}{raw_key}"));
		let id = self.add_method(m, None);
		self.tm(parent).lenient_methods.insert(cache_key, id);
		id
	}

	pub fn resolve_field_token(&mut self, asm: u32, tok: u32, ctx: &Ctx) -> Result<FieldId, Throw> {
		let table = token_table(tok);
		let rid = token_rid(tok);
		let md = self.md(asm);
		match table {
			tb::FIELD => {
				let owner = self.field_def_owner(asm, rid);
				self.ensure_loaded(owner);
				let f = self.t(owner).fields.iter().copied().find(|&f| self.f(f).rid == rid);
				match f {
					Some(f) => Ok(f),
					None => Err(self.exception("System.MissingFieldException", Some(&format!("field 0x{tok:x}")))),
				}
			}
			tb::MEMBER_REF => {
				let parent = self.resolve_type_token(asm, md.get(tb::MEMBER_REF, rid, col::MEMBERREF_PARENT), ctx, false)?;
				let name = md.str(md.get(tb::MEMBER_REF, rid, col::MEMBERREF_NAME));
				if let Some(f) = self.find_field(parent, &name) {
					return Ok(f);
				}
				if self.t(parent).native.is_some() {
					// native types expose their constants and statics lazily; synthesize a slot
					self.ensure_loaded(parent);
					let sig = read_field_sig(md.blob(md.get(tb::MEMBER_REF, rid, col::MEMBERREF_SIG))).unwrap_or(TypeSig::Prim(et::OBJECT));
					let tn = self.sig_name(&sig, asm, None);
					let slot = self.t(parent).statics.len() as u32;
					let fid = self.add_field(FieldData { decl: parent, name: name.clone(), flags: 0x16, rid: 0, sig: Some(sig), native_type_name: Some(tn), slot, resolved: None, constant: None, rva: 0 });
					let ft = self.field_type(fid);
					let dv = self.default_value(ft);
					self.tm(parent).statics.push(dv);
					self.tm(parent).fields.push(fid);
					let pn = self.full_name(parent);
					self.warn_once(&format!("lenient field {pn}.{name}"));
					return Ok(fid);
				}
				let pn = self.full_name(parent);
				Err(self.exception("System.MissingFieldException", Some(&format!("Field not found: '{pn}.{name}'."))))
			}
			_ => Err(self.exception("System.BadImageFormatException", Some(&format!("bad field token 0x{tok:x}")))),
		}
	}

	// ----------------------------------------------------------- dispatching

	pub fn resolve_virtual(&mut self, obj_type: TypeId, m: MethodId) -> MethodId {
		let decl = self.m(m).decl;
		let is_iface = self.t(decl).is_interface();
		if !self.m(m).is_virtual() && !is_iface {
			return m;
		}
		if let Some(&c) = self.t(obj_type).vcache.get(&m) {
			return c;
		}
		let found = if is_iface { self.find_interface_impl(obj_type, m) } else { self.find_override(obj_type, m) };
		let mut imp = found.unwrap_or(m);
		if !self.m(m).method_args.is_empty() && self.m(imp).method_args.is_empty() && self.m(imp).generic_param_count > 0 {
			let args = self.m(m).method_args.clone();
			imp = self.instantiate_method(imp, &args);
		}
		self.tm(obj_type).vcache.insert(m, imp);
		imp
	}

	// Walks from just below the declaring type down to the object's type; a matching
	// virtual replaces the current implementation unless it is marked newslot, which starts
	// a new slot and hides the rest of the chain from this method (ECMA-335 II.10.3).
	fn find_override(&mut self, obj_type: TypeId, m: MethodId) -> Option<MethodId> {
		let decl = self.m(m).decl;
		let mut chain = Vec::new();
		let mut cur = Some(obj_type);
		while let Some(t) = cur {
			if t == decl {
				break;
			}
			chain.push(t);
			cur = self.base_of(t);
		}
		if cur.is_none() {
			// the object's type does not derive from the declaring type (interface-typed natives)
			chain.clear();
			let mut c = Some(obj_type);
			while let Some(t) = c {
				chain.push(t);
				c = self.base_of(t);
			}
		}
		let name = self.m(m).name.clone();
		let mut current = m;
		for &t in chain.iter().rev() {
			let impls = self.method_impls_of(t);
			if let Some(&(body, _)) = impls.iter().find(|(_, d)| *d == m || self.m(*d).def == self.m(m).def) {
				current = body;
				continue;
			}
			let mut newslot_hit = false;
			for c in self.find_methods(t, &name) {
				let cm = self.m(c);
				if !cm.is_virtual() || cm.is_static() {
					continue;
				}
				let mm = self.m(m);
				let sig_ok = cm.sig_key == mm.sig_key || ((cm.native.is_some() || mm.native.is_some()) && (cm.param_count == mm.param_count || cm.param_count == -1));
				if !sig_ok {
					continue;
				}
				if cm.flags & 0x100 != 0 && cm.native.is_none() {
					newslot_hit = true;
					break;
				}
				if cm.is_abstract() && t != obj_type {
					continue;
				}
				current = c;
				break;
			}
			if newslot_hit {
				break;
			}
		}
		Some(current)
	}

	pub fn method_impls_of(&mut self, t: TypeId) -> Rc<Vec<(MethodId, MethodId)>> {
		if let Some(p) = &self.t(t).method_impl_pairs {
			return p.clone();
		}
		self.ensure_loaded(t);
		let rows = self.t(t).method_impl_rows.clone();
		let mut pairs = Vec::new();
		if let Some(asm) = self.t(t).assembly {
			if self.assemblies[asm as usize].md.is_some() {
				let ctx = self.ctx_of(t, None);
				for (b, d) in rows {
					let (Ok(body), Ok(decl)) = (self.resolve_method_token(asm, b, &ctx), self.resolve_method_token(asm, d, &ctx)) else { continue };
					let brid = self.m(body).rid;
					let here = self.t(t).methods.iter().copied().find(|&x| self.m(x).rid == brid).unwrap_or(body);
					pairs.push((here, decl));
				}
			}
		}
		let p = Rc::new(pairs);
		self.tm(t).method_impl_pairs = Some(p.clone());
		p
	}

	pub fn find_interface_impl(&mut self, obj_type: TypeId, im: MethodId) -> Option<MethodId> {
		let im_name = self.m(im).name.clone();
		let im_decl = self.m(im).decl;
		let im_def = self.t(im_decl).generic_def.unwrap_or(im_decl);
		let im_raw = self.m(im).raw_key.clone();
		let im_sig = self.m(im).sig_key.clone();
		let im_pc = self.m(im).param_count;
		let same_decl = |rt: &Runtime, d: MethodId| -> bool {
			if d == im {
				return true;
			}
			let dm = rt.m(d);
			dm.name == im_name && (dm.decl == im_decl || rt.t(dm.decl).generic_def.unwrap_or(dm.decl) == im_def) && dm.raw_key == im_raw
		};
		let mut cur = Some(obj_type);
		while let Some(t) = cur {
			let impls = self.method_impls_of(t);
			for &(body, decl) in impls.iter() {
				if same_decl(self, decl) {
					return Some(body);
				}
			}
			cur = self.base_of(t);
		}
		let mut cur = Some(obj_type);
		while let Some(t) = cur {
			let cands = self.find_methods(t, &im_name);
			for &c in &cands {
				let cm = self.m(c);
				if cm.is_static() {
					continue;
				}
				if cm.sig_key == im_sig || cm.raw_key == im_raw {
					return Some(c);
				}
			}
			let lenient = self.t(t).lenient;
			for &c in &cands {
				let cm = self.m(c);
				if cm.is_static() {
					continue;
				}
				if (cm.native.is_some() || lenient) && (cm.param_count == im_pc || cm.param_count == -1) {
					return Some(c);
				}
			}
			cur = self.base_of(t);
		}
		// explicit implementations in natives are registered under "Interface.Method" names
		let qualified = format!("{}.{}", self.def_name(im_def), im_name);
		let mut cur = Some(obj_type);
		while let Some(t) = cur {
			let list = self.find_methods(t, &qualified);
			if let Some(&f) = list.first() {
				return Some(f);
			}
			cur = self.base_of(t);
		}
		let mut cur = Some(obj_type);
		while let Some(t) = cur {
			if self.t(t).lenient {
				let sig = self.m(im).sig.as_deref().cloned().unwrap_or(MethodSig { has_this: true, explicit_this: false, call_conv: 0, generic_param_count: 0, ret: TypeSig::Prim(et::VOID), params: Vec::new(), vararg_start: -1 });
				let asm = self.t(obj_type).assembly.unwrap_or(self.native_assembly);
				let asm = if self.assemblies[asm as usize].md.is_some() { asm } else { self.t(im_decl).assembly.filter(|a| self.assemblies[*a as usize].md.is_some()).unwrap_or(0) };
				if self.assemblies[asm as usize].md.is_none() && !sig.params.is_empty() {
					return None;
				}
				return Some(self.lenient_method(obj_type, &im_name, &sig, asm));
			}
			cur = self.base_of(t);
		}
		None
	}

	// ------------------------------------------------------------ type tests

	pub fn interfaces_of(&mut self, t: TypeId) -> Rc<Vec<TypeId>> {
		if let Some(a) = &self.t(t).all_interfaces {
			return a.clone();
		}
		let mut out: Vec<TypeId> = Vec::new();
		let mut stack: Vec<TypeId> = Vec::new();
		let mut b = Some(t);
		while let Some(x) = b {
			stack.push(x);
			b = self.base_of(x);
		}
		fn visit(rt: &mut Runtime, x: TypeId, out: &mut Vec<TypeId>) {
			rt.ensure_loaded(x);
			let is = rt.t(x).interfaces.clone();
			for i in is {
				if !out.contains(&i) {
					out.push(i);
					visit(rt, i, out);
				}
			}
		}
		for x in stack {
			visit(self, x, &mut out);
		}
		let r = Rc::new(out);
		self.tm(t).all_interfaces = Some(r.clone());
		r
	}

	pub fn is_assignable(&mut self, from: TypeId, to: TypeId) -> bool {
		if from == to {
			return true;
		}
		let tt = self.t(to);
		if tt.type_args.is_empty() && to == self.wk.object {
			let k = self.t(from).kind;
			return k != TypeKind::ByRef && k != TypeKind::Ptr;
		}
		let fk = self.t(from).kind;
		if fk == TypeKind::Array {
			if self.t(to).kind == TypeKind::Array {
				if self.t(from).rank != self.t(to).rank {
					return false;
				}
				let fe = self.t(from).elem.unwrap();
				let te = self.t(to).elem.unwrap();
				if fe == te {
					return true;
				}
				let (fv, tv) = (self.t(fe).is_value_type(), self.t(te).is_value_type());
				if fv || tv {
					let (a, b) = (self.t(fe), self.t(te));
					return fv && tv && a.prim.is_some() && a.prim == b.prim && (a.kind == TypeKind::Enum) != (b.kind == TypeKind::Enum);
				}
				return self.is_assignable(fe, te);
			}
			if self.t(to).is_interface() {
				let base = self.def_name(self.t(to).generic_def.unwrap_or(to));
				if matches!(base.as_str(), "System.Collections.IList" | "System.Collections.ICollection" | "System.Collections.IEnumerable" | "System.Collections.IStructuralEquatable" | "System.Collections.IStructuralComparable") {
					return true;
				}
				if matches!(base.as_str(), "System.Collections.Generic.IList`1" | "System.Collections.Generic.ICollection`1" | "System.Collections.Generic.IEnumerable`1" | "System.Collections.Generic.IReadOnlyList`1" | "System.Collections.Generic.IReadOnlyCollection`1") {
					let te = self.t(to).type_args[0];
					let fe = self.t(from).elem.unwrap();
					return te == fe || (!self.t(fe).is_value_type() && !self.t(te).is_value_type() && self.is_assignable(fe, te));
				}
				return false;
			}
			let dn = self.def_name(to);
			return dn == "System.Array" || dn == "System.ICloneable";
		}
		if self.t(to).is_interface() {
			let all = self.interfaces_of(from);
			let tg = self.t(to).generic_def;
			for &i in all.iter() {
				if i == to {
					return true;
				}
				if self.t(i).generic_def.is_some() && self.t(i).generic_def == tg && self.variant_compatible(i, to) {
					return true;
				}
			}
			return self.t(from).lenient;
		}
		let mut cur = self.base_of(from);
		while let Some(c) = cur {
			if c == to {
				return true;
			}
			cur = self.base_of(c);
		}
		if self.t(from).is_delegate && self.t(to).is_delegate && self.t(from).generic_def.is_some() && self.t(from).generic_def == self.t(to).generic_def {
			return self.variant_compatible(from, to);
		}
		false
	}

	fn variant_compatible(&mut self, a: TypeId, b: TypeId) -> bool {
		let (xa, ya) = (self.t(a).type_args.clone(), self.t(b).type_args.clone());
		for i in 0..xa.len() {
			let (x, y) = (xa[i], ya.get(i).copied().unwrap_or(x_or(xa[i])));
			if x == y {
				continue;
			}
			if self.t(x).is_value_type() || self.t(y).is_value_type() {
				return false;
			}
			if !self.is_assignable(x, y) && !self.is_assignable(y, x) {
				return false;
			}
		}
		true
	}

	pub fn is_instance(&mut self, v: Value, t: TypeId) -> bool {
		let Some(vt) = self.type_of(v) else { return false };
		if let Some(g) = self.t(t).generic_def {
			if self.def_name(g) == "System.Nullable`1" {
				return vt == self.t(t).type_args[0];
			}
		}
		self.is_assignable(vt, t)
	}

	pub fn is_nullable(&self, t: TypeId) -> bool {
		match self.t(t).generic_def {
			Some(g) => {
				let d = self.t(g);
				&*d.name == "Nullable`1" && &*d.namespace == "System"
			}
			None => false,
		}
	}
}

fn x_or(x: TypeId) -> TypeId {
	x
}
