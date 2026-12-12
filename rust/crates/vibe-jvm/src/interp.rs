// Bytecode interpreter covering every Java 8 opcode. Operand stack and locals live in one
// VM-owned slot array; long and double take two slots, and a caller's pushed arguments become
// the callee's first locals without copying.

use std::rc::Rc;
use std::sync::Arc;

use crate::classfile::{handle_kind, parse_method_descriptor, Cp, Kind};
use crate::heap::{ArrayData, Body, LambdaData, Ref, Value};
use crate::vm::{
	default_for_kind, slot_to_value, value_to_slot, ClassId, CpCache, FieldRes, IndyKind, IndyRes, InitState, InvokeRes,
	JResult, MethodId, StaticRes, Target, Throw, Vm,
};

pub const MAX_DEPTH_DEFAULT: usize = 12_000;

#[derive(Clone, Copy)]
pub(crate) enum InvokeOp {
	Static,
	Special,
	Virtual,
}

impl Vm {
	// ---- constant pool resolution (cached per class) ----

	pub(crate) fn resolve_field(&mut self, cid: ClassId, idx: u16) -> JResult<FieldRes> {
		if let CpCache::Field(f) = &self.class(cid).cp_cache[idx as usize] {
			return Ok(f.clone());
		}
		let cf = self.class(cid).cf.clone().unwrap();
		let (owner, name, desc) = {
			let r = cf.member_ref(idx).map_err(|e| Throw::Fatal(e.0))?;
			(r.class_name.clone(), r.name.clone(), r.descriptor.clone())
		};
		let key = self.sym(&format!("{name}:{desc}"));
		let kind = Kind::from_desc(&desc);
		let oc = self.load_class(&owner);
		let mut cur = Some(oc);
		let mut res = FieldRes { slot: 0, kind, key, in_layout: false };
		while let Some(c) = cur {
			if let Some(&slot) = self.class(c).declared_fields.get(&key) {
				res.slot = slot;
				res.in_layout = true;
				break;
			}
			cur = self.class(c).super_class;
		}
		if !res.in_layout {
			res.slot = u32::MAX;
		}
		self.class_mut(cid).cp_cache[idx as usize] = CpCache::Field(res.clone());
		Ok(res)
	}

	pub(crate) fn resolve_static_field(&mut self, cid: ClassId, idx: u16) -> JResult<StaticRes> {
		if let CpCache::Static(f) = &self.class(cid).cp_cache[idx as usize] {
			return Ok(f.clone());
		}
		let cf = self.class(cid).cf.clone().unwrap();
		let (owner, name, desc) = {
			let r = cf.member_ref(idx).map_err(|e| Throw::Fatal(e.0))?;
			(r.class_name.clone(), r.name.clone(), r.descriptor.clone())
		};
		let oc = self.load_class(&owner);
		let res = self.resolve_static(oc, &name, &desc)?;
		self.class_mut(cid).cp_cache[idx as usize] = CpCache::Static(res.clone());
		Ok(res)
	}

	pub(crate) fn resolve_invoke(&mut self, cid: ClassId, idx: u16, op: InvokeOp) -> JResult<()> {
		if let CpCache::Invoke(_) = &self.class(cid).cp_cache[idx as usize] {
			return Ok(());
		}
		let cf = self.class(cid).cf.clone().unwrap();
		let (owner, name, desc) = {
			let r = cf.member_ref(idx).map_err(|e| Throw::Fatal(e.0))?;
			(r.class_name.clone(), r.name.clone(), r.descriptor.clone())
		};
		let md = Rc::new(parse_method_descriptor(&desc).map_err(|e| Throw::Fatal(e.0))?);
		let class = self.load_class(&owner);
		let key = self.method_key(&name, &desc);
		let target = match op {
			InvokeOp::Static => Some(self.resolve_static_target(class, &name, &desc, key)),
			InvokeOp::Special => Some(self.resolve_special_target(class, &name, &desc, key)),
			InvokeOp::Virtual => None,
		};
		let class_name = self.sym(&owner);
		let name_s = self.sym(&name);
		let res = InvokeRes {
			class,
			class_name,
			name: name_s,
			key,
			md,
			target,
			ic_class: ClassId(0),
			ic_target: Target::Missing,
			fallback: None,
		};
		self.class_mut(cid).cp_cache[idx as usize] = CpCache::Invoke(Box::new(res));
		Ok(())
	}

	pub(crate) fn resolve_class_ref(&mut self, cid: ClassId, idx: u16) -> JResult<crate::vm::Sym> {
		if let CpCache::Class(s) = &self.class(cid).cp_cache[idx as usize] {
			return Ok(*s);
		}
		let cf = self.class(cid).cf.clone().unwrap();
		let name = cf.class_name(idx).map_err(|e| Throw::Fatal(e.0))?.clone();
		let s = self.sym(&name);
		self.class_mut(cid).cp_cache[idx as usize] = CpCache::Class(s);
		Ok(s)
	}

	pub(crate) fn resolve_ldc(&mut self, cid: ClassId, idx: u16) -> JResult<(u64, Kind)> {
		if let CpCache::Ldc(v, k) = &self.class(cid).cp_cache[idx as usize] {
			return Ok((*v, *k));
		}
		let cf = self.class(cid).cf.clone().unwrap();
		let entry = cf.cp.get(idx as usize).cloned().unwrap_or(Cp::Empty);
		let (v, k) = match entry {
			Cp::Integer(i) => (i as u32 as u64, Kind::Int),
			Cp::Float(f) => (f.to_bits() as u64, Kind::Float),
			Cp::Long(l) => (l as u64, Kind::Long),
			Cp::Double(d) => (d.to_bits(), Kind::Double),
			Cp::String(si) => {
				let r = match cf.utf16.get(&si) {
					Some(units) => self.intern_utf16(units)?,
					None => {
						let s = cf.utf8(si).map_err(|e| Throw::Fatal(e.0))?.clone();
						self.intern_string(&s)?
					}
				};
				(Ref::slot(Some(r)), Kind::Ref)
			}
			Cp::Class(ni) => {
				let n = cf.utf8(ni).map_err(|e| Throw::Fatal(e.0))?.clone();
				let c = self.load_class(&n);
				(Ref::slot(Some(self.class_object(c)?)), Kind::Ref)
			}
			Cp::MethodType(di) => {
				let d = cf.utf8(di).map_err(|e| Throw::Fatal(e.0))?.to_string();
				let r = self.create_object("java/lang/invoke/MethodType", Some(crate::heap::NativeData::Text(d)))?;
				(Ref::slot(Some(r)), Kind::Ref)
			}
			Cp::MethodHandle { kind, reference } => {
				let (c, n, d) = {
					let m = cf.member_ref(reference).map_err(|e| Throw::Fatal(e.0))?;
					(m.class_name.to_string(), m.name.to_string(), m.descriptor.to_string())
				};
				let r = self.create_object(
					"java/lang/invoke/MethodHandle",
					Some(crate::heap::NativeData::MethodMeta { cls: c, name: n, desc: format!("{kind}:{d}") }),
				)?;
				(Ref::slot(Some(r)), Kind::Ref)
			}
			_ => return Err(Throw::Fatal(format!("Unsupported LDC constant tag {}", entry.tag()))),
		};
		self.class_mut(cid).cp_cache[idx as usize] = CpCache::Ldc(v, k);
		Ok((v, k))
	}

	pub(crate) fn resolve_indy(&mut self, cid: ClassId, idx: u16) -> JResult<Box<IndyRes>> {
		if let CpCache::Indy(r) = &self.class(cid).cp_cache[idx as usize] {
			return Ok(r.clone());
		}
		let cf = self.class(cid).cf.clone().unwrap();
		let err = |e: crate::classfile::ClassFormatError| Throw::Fatal(e.0);
		let (bsm_idx, nat) = match cf.cp.get(idx as usize) {
			Some(Cp::InvokeDynamic { bsm, nat }) => (*bsm, *nat),
			_ => return Err(Throw::Fatal(format!("Invalid InvokeDynamic constant pool entry {idx}"))),
		};
		let (name, desc) = {
			let (n, d) = cf.name_and_type(nat).map_err(err)?;
			(n.clone(), d.clone())
		};
		let md = Rc::new(parse_method_descriptor(&desc).map_err(err)?);
		let bsm = cf
			.bootstrap_methods
			.get(bsm_idx as usize)
			.cloned()
			.ok_or_else(|| Throw::Fatal("missing bootstrap method".into()))?;
		let bsm_ref = match cf.cp.get(bsm.method_ref as usize) {
			Some(Cp::MethodHandle { reference, .. }) => *reference,
			_ => return Err(Throw::Fatal("Invalid bootstrap method handle".into())),
		};
		let (bc, bn) = {
			let m = cf.member_ref(bsm_ref).map_err(err)?;
			(m.class_name.to_string(), m.name.to_string())
		};
		let kind = if bc == "java/lang/invoke/LambdaMetafactory" && (bn == "metafactory" || bn == "altMetafactory") {
			let impl_idx = *bsm.arguments.get(1).ok_or_else(|| Throw::Fatal("short bootstrap args".into()))?;
			let (impl_kind, impl_ref) = match cf.cp.get(impl_idx as usize) {
				Some(Cp::MethodHandle { kind, reference }) => (*kind, *reference),
				_ => return Err(Throw::Fatal("Invalid LambdaMetafactory implMethod handle".into())),
			};
			let (ic, inm, ide) = {
				let m = cf.member_ref(impl_ref).map_err(err)?;
				(m.class_name.to_string(), m.name.to_string(), m.descriptor.to_string())
			};
			let sam_desc = match bsm.arguments.first().and_then(|i| cf.cp.get(*i as usize)) {
				Some(Cp::MethodType(di)) => cf.utf8(*di).map_err(err)?.to_string(),
				_ => "()V".to_string(),
			};
			let iface_name = if md.ret.starts_with('L') { md.ret[1..md.ret.len() - 1].to_string() } else { "java/lang/Object".into() };
			let iface = self.load_class(&iface_name);
			IndyKind::Lambda {
				iface,
				sam_name: self.sym(&name),
				sam_desc: Rc::new(parse_method_descriptor(&sam_desc).map_err(err)?),
				impl_kind,
				impl_class: ic,
				impl_name: inm,
				impl_desc: ide,
			}
		} else if bc == "java/lang/invoke/StringConcatFactory" {
			IndyKind::StringConcat
		} else {
			return Err(Throw::Fatal(format!("Unsupported invokedynamic bootstrap: {bc}.{bn}")));
		};
		let res = Box::new(IndyRes { md, kind });
		self.class_mut(cid).cp_cache[idx as usize] = CpCache::Indy(res.clone());
		Ok(res)
	}

	pub(crate) fn find_handler(&mut self, mid: MethodId, pc: usize, t: &Throw) -> Option<usize> {
		let Throw::Java(ex) = t else { return None };
		let ex = *ex;
		let n = self.methods[mid.0 as usize].code.as_ref().map(|c| c.handlers.len()).unwrap_or(0);
		for i in 0..n {
			let h = self.methods[mid.0 as usize].code.as_ref().unwrap().handlers[i].clone();
			if pc >= h.start as usize && pc < h.end as usize {
				match h.catch {
					None => return Some(h.handler as usize),
					Some(cs) => {
						let ec = self.obj_class(ex);
						if self.is_assignable(cs, ec) {
							return Some(h.handler as usize);
						}
					}
				}
			}
		}
		None
	}

	fn array_index_error(&mut self, arr: u64, idx: i32) -> Throw {
		if arr == 0 {
			return self.throwable("java/lang/NullPointerException", None);
		}
		self.throwable("java/lang/ArrayIndexOutOfBoundsException", Some(&idx.to_string()))
	}

	// generic array element load for mismatched element types or non-array objects
	fn array_load_slow(&mut self, arr: u64, idx: i32) -> JResult<Value> {
		let Some(r) = Ref::from_slot(arr) else { return Err(self.throwable("java/lang/NullPointerException", None)) };
		match &self.heap.get(r).body {
			Body::Array(a) => {
				if idx < 0 || idx as usize >= a.len() {
					return Err(self.array_index_error(arr, idx));
				}
				Ok(a.get(idx as usize))
			}
			_ => Err(self.throwable("java/lang/NullPointerException", None)),
		}
	}

	fn array_store_slow(&mut self, arr: u64, idx: i32, v: Value) -> JResult<()> {
		let Some(r) = Ref::from_slot(arr) else { return Err(self.throwable("java/lang/NullPointerException", None)) };
		let len = match &self.heap.get(r).body {
			Body::Array(a) => a.len(),
			_ => return Err(self.throwable("java/lang/NullPointerException", None)),
		};
		if idx < 0 || idx as usize >= len {
			return Err(self.array_index_error(arr, idx));
		}
		if let Body::Array(a) = &mut self.heap.get_mut(r).body {
			a.set(idx as usize, v);
		}
		Ok(())
	}

	fn field_extra_get(&self, obj: Ref, f: &FieldRes) -> u64 {
		let o = self.heap.get(obj);
		if let Some(ex) = &o.extra {
			if let Some(v) = ex.get(&f.key) {
				return value_to_slot(*v, f.kind);
			}
		}
		// natives may have stored the field under its plain key on a class with a layout
		if let Body::Fields(fs) = &o.body {
			if let Some(&slot) = self.class(o.class).field_by_key.get(&f.key) {
				if let Some(v) = fs.get(slot as usize) {
					return *v;
				}
			}
		}
		0
	}

	fn field_extra_put(&mut self, obj: Ref, f: &FieldRes, v: u64) {
		let class = self.heap.get(obj).class;
		let slot = self.class(class).field_by_key.get(&f.key).copied();
		let o = self.heap.get_mut(obj);
		if let (Some(slot), Body::Fields(fs)) = (slot, &mut o.body) {
			if let Some(s) = fs.get_mut(slot as usize) {
				*s = v;
				return;
			}
		}
		o.extra.get_or_insert_with(Default::default).insert(f.key, slot_to_value(v, f.kind));
	}

	// the method code with 8 zero bytes of padding, so operand reads never leave the buffer
	fn padded_code(&mut self, mid: MethodId) -> Arc<[u8]> {
		if let Some(c) = self.st.padded_code.get(&mid.0) {
			return c.clone();
		}
		let m = &self.methods[mid.0 as usize];
		let cf = m.cf.as_ref().unwrap();
		let ci = m.code.as_ref().unwrap();
		let mut v = cf.bytes[ci.start..ci.start + ci.len].to_vec();
		v.extend_from_slice(&[0u8; 8]);
		let a: Arc<[u8]> = Arc::from(v);
		self.st.padded_code.insert(mid.0, a.clone());
		a
	}

	pub(crate) fn interpret(&mut self, mid: MethodId, base: usize) -> JResult<u64> {
		let (max_locals, max_stack, arg_slots) = {
			let m = &self.methods[mid.0 as usize];
			let c = m.code.as_ref().unwrap();
			(c.max_locals as usize, c.max_stack as usize, m.arg_slots)
		};
		let ops_base = base + max_locals.max(arg_slots);
		let frame_end = ops_base + max_stack + 4;
		if frame_end >= self.stack_len() || self.frames.len() > self.st.max_depth {
			return Err(self.throwable("java/lang/StackOverflowError", None));
		}
		for i in base + arg_slots..ops_base {
			self.stack_set(i, 0);
		}
		let saved_sp = self.sp;
		self.sp = frame_end;
		let r = self.interp_loop(mid, base, ops_base);
		self.sp = saved_sp;
		r
	}

	#[allow(clippy::cognitive_complexity)]
	fn interp_loop(&mut self, mid: MethodId, base: usize, ops_base: usize) -> JResult<u64> {
		let code_arc = self.padded_code(mid);
		let code_len = code_arc.len() - 8;
		let code: *const u8 = code_arc.as_ptr();
		let cid = self.methods[mid.0 as usize].class;
		let s: *mut u64 = self.stack_ptr();
		let mut sp = ops_base;
		let mut pc: usize = 0;
		let mut ic: u64 = self.stats.instructions_executed;
		let limit = self.max_instructions;

		// SAFETY (all macros below): pc < code_len is checked before every instruction and the
		// code buffer carries 8 bytes of padding, so operand reads stay in bounds; sp stays
		// within [ops_base, frame_end) for verified bytecode and frame_end < stack_len.
		macro_rules! u1 {
			($o:expr) => {
				unsafe { *code.add(pc + $o) }
			};
		}
		macro_rules! i1 {
			($o:expr) => {
				unsafe { *code.add(pc + $o) as i8 }
			};
		}
		macro_rules! u2 {
			($o:expr) => {
				unsafe { u16::from_be_bytes([*code.add(pc + $o), *code.add(pc + $o + 1)]) }
			};
		}
		macro_rules! i2 {
			($o:expr) => {
				u2!($o) as i16
			};
		}
		macro_rules! i4 {
			($o:expr) => {
				unsafe {
					i32::from_be_bytes([*code.add(pc + $o), *code.add(pc + $o + 1), *code.add(pc + $o + 2), *code.add(pc + $o + 3)])
				}
			};
		}
		macro_rules! st {
			($i:expr) => {
				unsafe { *s.add($i) }
			};
		}
		macro_rules! set {
			($i:expr, $v:expr) => {
				unsafe { *s.add($i) = $v }
			};
		}
		macro_rules! push {
			($v:expr) => {{
				let v: u64 = $v;
				set!(sp, v);
				sp += 1;
			}};
		}
		macro_rules! push_w {
			($v:expr) => {{
				let v: u64 = $v;
				set!(sp, v);
				set!(sp + 1, 0);
				sp += 2;
			}};
		}
		macro_rules! pop {
			() => {{
				sp -= 1;
				st!(sp)
			}};
		}
		macro_rules! pop_w {
			() => {{
				sp -= 2;
				st!(sp)
			}};
		}
		macro_rules! push_i {
			($v:expr) => {
				push!(($v) as i32 as u32 as u64)
			};
		}
		macro_rules! pop_i {
			() => {
				pop!() as u32 as i32
			};
		}
		macro_rules! push_l {
			($v:expr) => {
				push_w!(($v) as i64 as u64)
			};
		}
		macro_rules! pop_l {
			() => {
				pop_w!() as i64
			};
		}
		macro_rules! push_f {
			($v:expr) => {
				push!((($v) as f32).to_bits() as u64)
			};
		}
		macro_rules! pop_f {
			() => {
				f32::from_bits(pop!() as u32)
			};
		}
		macro_rules! push_d {
			($v:expr) => {
				push_w!((($v) as f64).to_bits())
			};
		}
		macro_rules! pop_d {
			() => {
				f64::from_bits(pop_w!())
			};
		}
		macro_rules! local {
			($i:expr) => {
				st!(base + ($i))
			};
		}
		macro_rules! set_local {
			($i:expr, $v:expr) => {
				set!(base + ($i), $v)
			};
		}
		macro_rules! push_kind {
			($v:expr, $k:expr) => {{
				let v: u64 = $v;
				match $k {
					Kind::Long | Kind::Double => push_w!(v),
					Kind::Void => {}
					_ => push!(v),
				}
			}};
		}
		macro_rules! sync_out {
			() => {
				self.stats.instructions_executed = ic;
			};
		}
		macro_rules! sync_in {
			() => {
				ic = self.stats.instructions_executed;
			};
		}
		let mut op_pc: usize = 0;
		macro_rules! throw {
			($t:expr) => {{
				let t: Throw = $t;
				// a callee that threw has already advanced the shared counter past ic
				ic = ic.max(self.stats.instructions_executed);
				sync_out!();
				match self.find_handler(mid, op_pc, &t) {
					Some(h) => {
						let Throw::Java(r) = t else { unreachable!() };
						sp = ops_base;
						push!(Ref::slot(Some(r)));
						pc = h;
						continue;
					}
					None => return Err(t),
				}
			}};
		}
		macro_rules! tri {
			($e:expr) => {
				match $e {
					Ok(v) => v,
					Err(t) => throw!(t),
				}
			};
		}
		// loops in a method called once never reach the invocation threshold; every 4096 taken
		// back edges count as one call, so such a method compiles on its next call
		let mut back_edges: u32 = 0;
		macro_rules! back_edge {
			() => {{
				back_edges += 1;
				if back_edges & 4095 == 0 {
					self.methods[mid.0 as usize].invocations += 1;
				}
			}};
		}
		macro_rules! branch {
			($cond:expr) => {{
				if $cond {
					let off = i2!(1);
					if off < 0 {
						back_edge!();
					}
					pc = (op_pc as isize + off as isize) as usize;
				} else {
					pc += 3;
				}
			}};
		}
		macro_rules! npe {
			() => {
				throw!(self.throwable("java/lang/NullPointerException", None))
			};
		}
		// typed array load: $variant, element to u64, pusher
		macro_rules! aload {
			($variant:ident, $conv:expr, $push:ident) => {{
				let idx = pop_i!();
				let arr = pop!();
				let hit = match self.heap.objs.get(arr as usize).map(|o| &o.body) {
					Some(Body::Array(ArrayData::$variant(a))) if arr != 0 => {
						if (idx as u32 as usize) < a.len() {
							Ok(a[idx as usize])
						} else {
							Err(1u8)
						}
					}
					_ => Err(2u8),
				};
				match hit {
					Ok(e) => $push!($conv(e)),
					Err(1) => throw!(self.array_index_error(arr, idx)),
					Err(_) => {
						let v = tri!(self.array_load_slow(arr, idx));
						let k = match v {
							Value::Long(_) => Kind::Long,
							Value::Double(_) => Kind::Double,
							Value::Float(_) => Kind::Float,
							Value::Ref(_) => Kind::Ref,
							_ => Kind::Int,
						};
						push_kind!(value_to_slot(v, k), k);
					}
				}
			}};
		}
		macro_rules! astore {
			($variant:ident, $val:expr, $conv:expr) => {{
				let val = $val;
				let idx = pop_i!();
				let arr = pop!();
				let res = match self.heap.objs.get_mut(arr as usize).map(|o| &mut o.body) {
					Some(Body::Array(ArrayData::$variant(a))) if arr != 0 => {
						if (idx as u32 as usize) < a.len() {
							a[idx as usize] = $conv(val);
							0u8
						} else {
							1u8
						}
					}
					_ => 2u8,
				};
				match res {
					0 => {}
					1 => throw!(self.array_index_error(arr, idx)),
					_ => tri!(self.array_store_slow(arr, idx, val.into_value())),
				}
			}};
		}
		macro_rules! cached_static {
			($idx:expr) => {{
				let c = if let CpCache::Static(r) = &self.classes[cid.0 as usize].cp_cache[$idx as usize] {
					Some((r.ref_class, r.decl, r.slot, r.kind))
				} else {
					None
				};
				match c {
					Some(x) => x,
					None => {
						sync_out!();
						let r = tri!(self.resolve_static_field(cid, $idx));
						sync_in!();
						(r.ref_class, r.decl, r.slot, r.kind)
					}
				}
			}};
		}
		macro_rules! cached_field {
			($idx:expr) => {{
				let c = if let CpCache::Field(f) = &self.classes[cid.0 as usize].cp_cache[$idx as usize] {
					Some((f.slot, f.kind))
				} else {
					None
				};
				match c {
					Some(x) => x,
					None => {
						sync_out!();
						let f = tri!(self.resolve_field(cid, $idx));
						sync_in!();
						(f.slot, f.kind)
					}
				}
			}};
		}

		loop {
			if pc >= code_len {
				sync_out!();
				return Ok(0);
			}
			ic += 1;
			if ic > limit {
				sync_out!();
				return Err(Throw::Fatal(format!("JVM instruction budget exceeded ({limit})")));
			}
			op_pc = pc;
			let op = u1!(0);
			match op {
				0x00 => pc += 1,
				0x01 => {
					push!(0);
					pc += 1;
				}
				0x02..=0x08 => {
					push_i!(op as i32 - 3);
					pc += 1;
				}
				0x09 | 0x0a => {
					push_l!((op - 0x09) as i64);
					pc += 1;
				}
				0x0b..=0x0d => {
					push_f!((op - 0x0b) as f32);
					pc += 1;
				}
				0x0e | 0x0f => {
					push_d!((op - 0x0e) as f64);
					pc += 1;
				}
				0x10 => {
					push_i!(i1!(1) as i32);
					pc += 2;
				}
				0x11 => {
					push_i!(i2!(1) as i32);
					pc += 3;
				}
				0x12 | 0x13 | 0x14 => {
					let idx = if op == 0x12 { u1!(1) as u16 } else { u2!(1) };
					sync_out!();
					let (v, k) = tri!(self.resolve_ldc(cid, idx));
					sync_in!();
					push_kind!(v, k);
					pc += if op == 0x12 { 2 } else { 3 };
				}
				// iload, fload, aload
				0x15 | 0x17 | 0x19 => {
					push!(local!(u1!(1) as usize));
					pc += 2;
				}
				// lload, dload
				0x16 | 0x18 => {
					push_w!(local!(u1!(1) as usize));
					pc += 2;
				}
				0x1a..=0x1d => {
					push!(local!((op - 0x1a) as usize));
					pc += 1;
				}
				0x1e..=0x21 => {
					push_w!(local!((op - 0x1e) as usize));
					pc += 1;
				}
				0x22..=0x25 => {
					push!(local!((op - 0x22) as usize));
					pc += 1;
				}
				0x26..=0x29 => {
					push_w!(local!((op - 0x26) as usize));
					pc += 1;
				}
				0x2a..=0x2d => {
					push!(local!((op - 0x2a) as usize));
					pc += 1;
				}
				0x2e => {
					aload!(Int, |e: i32| e, push_i);
					pc += 1;
				}
				0x2f => {
					aload!(Long, |e: i64| e, push_l);
					pc += 1;
				}
				0x30 => {
					aload!(Float, |e: f32| e, push_f);
					pc += 1;
				}
				0x31 => {
					aload!(Double, |e: f64| e, push_d);
					pc += 1;
				}
				0x32 => {
					aload!(Ref, |e: Option<Ref>| Ref::slot(e), push);
					pc += 1;
				}
				0x33 => {
					aload!(Byte, |e: i8| e as i32, push_i);
					pc += 1;
				}
				0x34 => {
					aload!(Char, |e: u16| e as i32, push_i);
					pc += 1;
				}
				0x35 => {
					aload!(Short, |e: i16| e as i32, push_i);
					pc += 1;
				}
				// istore, fstore, astore
				0x36 | 0x38 | 0x3a => {
					let v = pop!();
					set_local!(u1!(1) as usize, v);
					pc += 2;
				}
				0x37 | 0x39 => {
					let v = pop_w!();
					let i = u1!(1) as usize;
					set_local!(i, v);
					set_local!(i + 1, 0);
					pc += 2;
				}
				0x3b..=0x3e => {
					let v = pop!();
					set_local!((op - 0x3b) as usize, v);
					pc += 1;
				}
				0x3f..=0x42 => {
					let v = pop_w!();
					let i = (op - 0x3f) as usize;
					set_local!(i, v);
					set_local!(i + 1, 0);
					pc += 1;
				}
				0x43..=0x46 => {
					let v = pop!();
					set_local!((op - 0x43) as usize, v);
					pc += 1;
				}
				0x47..=0x4a => {
					let v = pop_w!();
					let i = (op - 0x47) as usize;
					set_local!(i, v);
					set_local!(i + 1, 0);
					pc += 1;
				}
				0x4b..=0x4e => {
					let v = pop!();
					set_local!((op - 0x4b) as usize, v);
					pc += 1;
				}
				0x4f => {
					astore!(Int, IntV(pop_i!()), |v: IntV| v.0);
					pc += 1;
				}
				0x50 => {
					astore!(Long, LongV(pop_l!()), |v: LongV| v.0);
					pc += 1;
				}
				0x51 => {
					astore!(Float, FloatV(pop_f!()), |v: FloatV| v.0);
					pc += 1;
				}
				0x52 => {
					astore!(Double, DoubleV(pop_d!()), |v: DoubleV| v.0);
					pc += 1;
				}
				0x53 => {
					astore!(Ref, RefV(Ref::from_slot(pop!())), |v: RefV| v.0);
					pc += 1;
				}
				0x54 => {
					astore!(Byte, IntV(pop_i!()), |v: IntV| v.0 as i8);
					pc += 1;
				}
				0x55 => {
					astore!(Char, IntV(pop_i!()), |v: IntV| v.0 as u16);
					pc += 1;
				}
				0x56 => {
					astore!(Short, IntV(pop_i!()), |v: IntV| v.0 as i16);
					pc += 1;
				}
				0x57 => {
					sp -= 1;
					pc += 1;
				}
				0x58 => {
					sp -= 2;
					pc += 1;
				}
				0x59 => {
					let v = st!(sp - 1);
					push!(v);
					pc += 1;
				}
				0x5a => {
					let v1 = st!(sp - 1);
					let v2 = st!(sp - 2);
					set!(sp - 2, v1);
					set!(sp - 1, v2);
					push!(v1);
					pc += 1;
				}
				0x5b => {
					let v1 = st!(sp - 1);
					let v2 = st!(sp - 2);
					let v3 = st!(sp - 3);
					set!(sp - 3, v1);
					set!(sp - 2, v3);
					set!(sp - 1, v2);
					push!(v1);
					pc += 1;
				}
				0x5c => {
					let v1 = st!(sp - 1);
					let v2 = st!(sp - 2);
					push!(v2);
					push!(v1);
					pc += 1;
				}
				0x5d => {
					// dup2_x1: ..., v3, v2, v1 -> ..., v2, v1, v3, v2, v1
					let v1 = st!(sp - 1);
					let v2 = st!(sp - 2);
					let v3 = st!(sp - 3);
					set!(sp - 3, v2);
					set!(sp - 2, v1);
					set!(sp - 1, v3);
					push!(v2);
					push!(v1);
					pc += 1;
				}
				0x5e => {
					// dup2_x2: ..., v4, v3, v2, v1 -> ..., v2, v1, v4, v3, v2, v1
					let v1 = st!(sp - 1);
					let v2 = st!(sp - 2);
					let v3 = st!(sp - 3);
					let v4 = st!(sp - 4);
					set!(sp - 4, v2);
					set!(sp - 3, v1);
					set!(sp - 2, v4);
					set!(sp - 1, v3);
					push!(v2);
					push!(v1);
					pc += 1;
				}
				0x5f => {
					let v1 = st!(sp - 1);
					let v2 = st!(sp - 2);
					set!(sp - 1, v2);
					set!(sp - 2, v1);
					pc += 1;
				}
				0x60 => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a.wrapping_add(b));
					pc += 1;
				}
				0x61 => {
					let b = pop_l!();
					let a = pop_l!();
					push_l!(a.wrapping_add(b));
					pc += 1;
				}
				0x62 => {
					let b = pop_f!();
					let a = pop_f!();
					push_f!(a + b);
					pc += 1;
				}
				0x63 => {
					let b = pop_d!();
					let a = pop_d!();
					push_d!(a + b);
					pc += 1;
				}
				0x64 => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a.wrapping_sub(b));
					pc += 1;
				}
				0x65 => {
					let b = pop_l!();
					let a = pop_l!();
					push_l!(a.wrapping_sub(b));
					pc += 1;
				}
				0x66 => {
					let b = pop_f!();
					let a = pop_f!();
					push_f!(a - b);
					pc += 1;
				}
				0x67 => {
					let b = pop_d!();
					let a = pop_d!();
					push_d!(a - b);
					pc += 1;
				}
				0x68 => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a.wrapping_mul(b));
					pc += 1;
				}
				0x69 => {
					let b = pop_l!();
					let a = pop_l!();
					push_l!(a.wrapping_mul(b));
					pc += 1;
				}
				0x6a => {
					let b = pop_f!();
					let a = pop_f!();
					push_f!(a * b);
					pc += 1;
				}
				0x6b => {
					let b = pop_d!();
					let a = pop_d!();
					push_d!(a * b);
					pc += 1;
				}
				0x6c | 0x70 => {
					let b = pop_i!();
					let a = pop_i!();
					if b == 0 {
						throw!(self.throwable("java/lang/ArithmeticException", Some("/ by zero")));
					}
					push_i!(if op == 0x6c { a.wrapping_div(b) } else { a.wrapping_rem(b) });
					pc += 1;
				}
				0x6d | 0x71 => {
					let b = pop_l!();
					let a = pop_l!();
					if b == 0 {
						throw!(self.throwable("java/lang/ArithmeticException", Some("/ by zero")));
					}
					push_l!(if op == 0x6d { a.wrapping_div(b) } else { a.wrapping_rem(b) });
					pc += 1;
				}
				0x6e => {
					let b = pop_f!();
					let a = pop_f!();
					push_f!(a / b);
					pc += 1;
				}
				0x6f => {
					let b = pop_d!();
					let a = pop_d!();
					push_d!(a / b);
					pc += 1;
				}
				0x72 => {
					let b = pop_f!();
					let a = pop_f!();
					push_f!(a % b);
					pc += 1;
				}
				0x73 => {
					let b = pop_d!();
					let a = pop_d!();
					push_d!(a % b);
					pc += 1;
				}
				0x74 => {
					let a = pop_i!();
					push_i!(a.wrapping_neg());
					pc += 1;
				}
				0x75 => {
					let a = pop_l!();
					push_l!(a.wrapping_neg());
					pc += 1;
				}
				0x76 => {
					let a = pop_f!();
					push_f!(-a);
					pc += 1;
				}
				0x77 => {
					let a = pop_d!();
					push_d!(-a);
					pc += 1;
				}
				0x78 => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a.wrapping_shl(b as u32 & 31));
					pc += 1;
				}
				0x79 => {
					let b = pop_i!();
					let a = pop_l!();
					push_l!(a.wrapping_shl(b as u32 & 63));
					pc += 1;
				}
				0x7a => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a >> (b & 31));
					pc += 1;
				}
				0x7b => {
					let b = pop_i!();
					let a = pop_l!();
					push_l!(a >> (b & 63));
					pc += 1;
				}
				0x7c => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(((a as u32) >> (b & 31)) as i32);
					pc += 1;
				}
				0x7d => {
					let b = pop_i!();
					let a = pop_l!();
					push_l!(((a as u64) >> (b & 63)) as i64);
					pc += 1;
				}
				0x7e => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a & b);
					pc += 1;
				}
				0x7f => {
					let b = pop_l!();
					let a = pop_l!();
					push_l!(a & b);
					pc += 1;
				}
				0x80 => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a | b);
					pc += 1;
				}
				0x81 => {
					let b = pop_l!();
					let a = pop_l!();
					push_l!(a | b);
					pc += 1;
				}
				0x82 => {
					let b = pop_i!();
					let a = pop_i!();
					push_i!(a ^ b);
					pc += 1;
				}
				0x83 => {
					let b = pop_l!();
					let a = pop_l!();
					push_l!(a ^ b);
					pc += 1;
				}
				0x84 => {
					let i = u1!(1) as usize;
					let c = i1!(2) as i32;
					let v = (local!(i) as u32 as i32).wrapping_add(c);
					set_local!(i, v as u32 as u64);
					pc += 3;
				}
				0x85 => {
					let a = pop_i!();
					push_l!(a as i64);
					pc += 1;
				}
				0x86 => {
					let a = pop_i!();
					push_f!(a as f32);
					pc += 1;
				}
				0x87 => {
					let a = pop_i!();
					push_d!(a as f64);
					pc += 1;
				}
				0x88 => {
					let a = pop_l!();
					push_i!(a as i32);
					pc += 1;
				}
				0x89 => {
					let a = pop_l!();
					push_f!(a as f32);
					pc += 1;
				}
				0x8a => {
					let a = pop_l!();
					push_d!(a as f64);
					pc += 1;
				}
				// Rust float-to-int casts saturate and map NaN to 0, exactly the JVM rules
				0x8b => {
					let a = pop_f!();
					push_i!(a as i32);
					pc += 1;
				}
				0x8c => {
					let a = pop_f!();
					push_l!(a as i64);
					pc += 1;
				}
				0x8d => {
					let a = pop_f!();
					push_d!(a as f64);
					pc += 1;
				}
				0x8e => {
					let a = pop_d!();
					push_i!(a as i32);
					pc += 1;
				}
				0x8f => {
					let a = pop_d!();
					push_l!(a as i64);
					pc += 1;
				}
				0x90 => {
					let a = pop_d!();
					push_f!(a as f32);
					pc += 1;
				}
				0x91 => {
					let a = pop_i!();
					push_i!(a as i8 as i32);
					pc += 1;
				}
				0x92 => {
					let a = pop_i!();
					push_i!(a as u16 as i32);
					pc += 1;
				}
				0x93 => {
					let a = pop_i!();
					push_i!(a as i16 as i32);
					pc += 1;
				}
				0x94 => {
					let b = pop_l!();
					let a = pop_l!();
					push_i!(if a > b { 1 } else if a < b { -1 } else { 0 });
					pc += 1;
				}
				0x95 | 0x96 => {
					let b = pop_f!();
					let a = pop_f!();
					let nan = if op == 0x95 { -1 } else { 1 };
					push_i!(if a.is_nan() || b.is_nan() {
						nan
					} else if a > b {
						1
					} else if a < b {
						-1
					} else {
						0
					});
					pc += 1;
				}
				0x97 | 0x98 => {
					let b = pop_d!();
					let a = pop_d!();
					let nan = if op == 0x97 { -1 } else { 1 };
					push_i!(if a.is_nan() || b.is_nan() {
						nan
					} else if a > b {
						1
					} else if a < b {
						-1
					} else {
						0
					});
					pc += 1;
				}
				0x99 => {
					let v = pop_i!();
					branch!(v == 0)
				}
				0x9a => {
					let v = pop_i!();
					branch!(v != 0)
				}
				0x9b => {
					let v = pop_i!();
					branch!(v < 0)
				}
				0x9c => {
					let v = pop_i!();
					branch!(v >= 0)
				}
				0x9d => {
					let v = pop_i!();
					branch!(v > 0)
				}
				0x9e => {
					let v = pop_i!();
					branch!(v <= 0)
				}
				0x9f => {
					let b = pop_i!();
					let a = pop_i!();
					branch!(a == b)
				}
				0xa0 => {
					let b = pop_i!();
					let a = pop_i!();
					branch!(a != b)
				}
				0xa1 => {
					let b = pop_i!();
					let a = pop_i!();
					branch!(a < b)
				}
				0xa2 => {
					let b = pop_i!();
					let a = pop_i!();
					branch!(a >= b)
				}
				0xa3 => {
					let b = pop_i!();
					let a = pop_i!();
					branch!(a > b)
				}
				0xa4 => {
					let b = pop_i!();
					let a = pop_i!();
					branch!(a <= b)
				}
				0xa5 => {
					let b = pop!() as u32;
					let a = pop!() as u32;
					branch!(a == b)
				}
				0xa6 => {
					let b = pop!() as u32;
					let a = pop!() as u32;
					branch!(a != b)
				}
				0xa7 => {
					let off = i2!(1);
					if off < 0 {
						back_edge!();
					}
					pc = (op_pc as isize + off as isize) as usize;
				}
				0xa8 => {
					push_i!((pc + 3) as i32);
					pc = (op_pc as isize + i2!(1) as isize) as usize;
				}
				0xa9 => {
					pc = local!(u1!(1) as usize) as u32 as usize;
				}
				0xaa => {
					let p = (op_pc + 1 + 3) & !3;
					let rd = |o: usize| -> i32 {
						let b = &code_arc[..code_len];
						if o + 4 <= b.len() {
							i32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
						} else {
							0
						}
					};
					let def = rd(p);
					let low = rd(p + 4);
					let high = rd(p + 8);
					let key = pop_i!();
					let off = if key >= low && key <= high { rd(p + 12 + (key as i64 - low as i64) as usize * 4) } else { def };
					pc = (op_pc as isize + off as isize) as usize;
				}
				0xab => {
					let p = (op_pc + 1 + 3) & !3;
					let rd = |o: usize| -> i32 {
						let b = &code_arc[..code_len];
						if o + 4 <= b.len() {
							i32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
						} else {
							0
						}
					};
					let def = rd(p);
					let n = rd(p + 4).max(0) as usize;
					let key = pop_i!();
					// pairs are sorted by match value (JVM spec), so binary search
					let (mut lo, mut hi) = (0usize, n);
					let mut off = def;
					while lo < hi {
						let mid_i = (lo + hi) / 2;
						let m = rd(p + 8 + mid_i * 8);
						if m == key {
							off = rd(p + 12 + mid_i * 8);
							break;
						}
						if m < key {
							lo = mid_i + 1;
						} else {
							hi = mid_i;
						}
					}
					pc = (op_pc as isize + off as isize) as usize;
				}
				0xac | 0xae | 0xb0 => {
					sync_out!();
					return Ok(st!(sp - 1));
				}
				0xad | 0xaf => {
					sync_out!();
					return Ok(st!(sp - 2));
				}
				0xb1 => {
					sync_out!();
					return Ok(0);
				}
				0xb2 => {
					let idx = u2!(1);
					let (rc, decl, slot, kind) = cached_static!(idx);
					if self.classes[rc.0 as usize].init == InitState::Uninit
						|| self.classes[decl.0 as usize].init == InitState::Uninit
					{
						sync_out!();
						tri!(self.ensure_initialized(rc));
						tri!(self.ensure_initialized(decl));
						sync_in!();
					}
					let v = self.classes[decl.0 as usize].statics[slot as usize];
					push_kind!(v, kind);
					pc += 3;
				}
				0xb3 => {
					let idx = u2!(1);
					let (rc, decl, slot, kind) = cached_static!(idx);
					let v = if kind.is_wide() { pop_w!() } else { pop!() };
					if self.classes[rc.0 as usize].init == InitState::Uninit {
						sync_out!();
						tri!(self.ensure_initialized(rc));
						sync_in!();
					}
					self.classes[decl.0 as usize].statics[slot as usize] = v;
					pc += 3;
				}
				0xb4 => {
					let idx = u2!(1);
					let f = cached_field!(idx);
					let obj = pop!();
					if obj == 0 {
						npe!();
					}
					let fast = match &self.heap.objs[obj as usize].body {
						Body::Fields(fs) => fs.get(f.0 as usize).copied(),
						_ => None,
					};
					let v = match fast {
						Some(v) => v,
						None => {
							let fr = match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
								CpCache::Field(fr) => fr.clone(),
								_ => unreachable!(),
							};
							self.field_extra_get(Ref::from_slot(obj).unwrap(), &fr)
						}
					};
					push_kind!(v, f.1);
					pc += 3;
				}
				0xb5 => {
					let idx = u2!(1);
					let f = cached_field!(idx);
					let v = if f.1.is_wide() { pop_w!() } else { pop!() };
					let obj = pop!();
					if obj == 0 {
						npe!();
					}
					let done = match &mut self.heap.objs[obj as usize].body {
						Body::Fields(fs) => match fs.get_mut(f.0 as usize) {
							Some(s) => {
								*s = v;
								true
							}
							None => false,
						},
						_ => false,
					};
					if !done {
						let fr = match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
							CpCache::Field(fr) => fr.clone(),
							_ => unreachable!(),
						};
						self.field_extra_put(Ref::from_slot(obj).unwrap(), &fr, v);
					}
					pc += 3;
				}
				0xb6 | 0xb9 => {
					let idx = u2!(1);
					pc += if op == 0xb9 { 5 } else { 3 };
					if !matches!(self.classes[cid.0 as usize].cp_cache[idx as usize], CpCache::Invoke(_)) {
						sync_out!();
						tri!(self.resolve_invoke(cid, idx, InvokeOp::Virtual));
						sync_in!();
					}
					let (key, pslots, ret, ic_class, ic_target) = match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
						CpCache::Invoke(r) => (r.key, r.md.param_slots, r.md.ret_kind, r.ic_class, r.ic_target),
						_ => unreachable!(),
					};
					let cbase = sp - pslots - 1;
					let recv = st!(cbase);
					if recv == 0 {
						npe!();
					}
					let rc = self.heap.objs[recv as usize].class;
					let target = if rc == ic_class {
						ic_target
					} else {
						if self.classes[rc.0 as usize].is_interface {
							let md = self.invoke_md(cid, idx);
							let args = self.collect_args(cbase + 1, &md, false);
							sync_out!();
							let lr = tri!(self.try_lambda(Ref::from_slot(recv).unwrap(), key, &args, ret));
							sync_in!();
							if let Some(v) = lr {
								sp = cbase;
								push_kind!(value_to_slot(v, ret), ret);
								continue;
							}
						}
						let t = self.resolve_virtual_target(rc, key);
						if let CpCache::Invoke(r) = &mut self.classes[cid.0 as usize].cp_cache[idx as usize] {
							r.ic_class = rc;
							r.ic_target = t;
						}
						t
					};
					sync_out!();
					let rv = match target {
						Target::Method(m) => {
							let r = self.invoke_at(m, cbase);
							tri!(r)
						}
						Target::Native(n) => {
							let md = self.invoke_md(cid, idx);
							let args = self.collect_args(cbase, &md, true);
							let r = self.call_native(n, &args);
				self.arg_buf = args;
							value_to_slot(tri!(r), ret)
						}
						Target::Missing => {
							let fb = self.virtual_fallback(cid, idx);
							match fb {
								Some(n) => {
									let md = self.invoke_md(cid, idx);
									let args = self.collect_args(cbase, &md, true);
									let r = self.call_native(n, &args);
				self.arg_buf = args;
									value_to_slot(tri!(r), ret)
								}
								None => value_to_slot(default_for_kind(ret), ret),
							}
						}
					};
					sync_in!();
					sp = cbase;
					push_kind!(rv, ret);
				}
				0xb7 | 0xb8 => {
					let idx = u2!(1);
					pc += 3;
					let is_static = op == 0xb8;
					if !matches!(self.classes[cid.0 as usize].cp_cache[idx as usize], CpCache::Invoke(_)) {
						sync_out!();
						tri!(self.resolve_invoke(cid, idx, if is_static { InvokeOp::Static } else { InvokeOp::Special }));
						sync_in!();
					}
					let (pslots, ret, target, class, name) = match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
						CpCache::Invoke(r) => (r.md.param_slots, r.md.ret_kind, r.target, r.class, r.name),
						_ => unreachable!(),
					};
					let cbase = sp - pslots - if is_static { 0 } else { 1 };
					sync_out!();
					if is_static {
						if self.classes[class.0 as usize].init == InitState::Uninit {
							tri!(self.ensure_initialized(class));
						}
					} else if st!(cbase) == 0 {
						npe!();
					}
					let rv = match target {
						Some(Target::Method(m)) => {
							let r = self.invoke_at(m, cbase);
							tri!(r)
						}
						Some(Target::Native(n)) => {
							let md = self.invoke_md(cid, idx);
							let args = self.collect_args(cbase, &md, !is_static);
							let r = self.call_native(n, &args);
				self.arg_buf = args;
							value_to_slot(tri!(r), ret)
						}
						_ => {
							let _ = name;
							value_to_slot(default_for_kind(ret), ret)
						}
					};
					sync_in!();
					sp = cbase;
					push_kind!(rv, ret);
				}
				0xba => {
					let idx = u2!(1);
					pc += 5;
					sync_out!();
					let indy = tri!(self.resolve_indy(cid, idx));
					let n = indy.md.param_slots;
					let cbase = sp - n;
					let args = self.collect_args(cbase, &indy.md, false);
					sp = cbase;
					let r = match &indy.kind {
						IndyKind::Lambda { iface, sam_name, impl_kind, impl_class, impl_name, impl_desc, .. } => {
							let data = LambdaData {
								sam_name: *sam_name,
								impl_kind: *impl_kind,
								impl_class: impl_class.clone(),
								impl_name: impl_name.clone(),
								impl_desc: impl_desc.clone(),
								captured: args,
							};
							tri!(self.new_lambda(*iface, data))
						}
						IndyKind::StringConcat => {
							let mut out = String::new();
							for a in &args {
								out.push_str(&self.extract_string(*a));
							}
							tri!(self.new_string(&out))
						}
					};
					sync_in!();
					if indy.md.ret_kind != Kind::Void {
						push!(Ref::slot(Some(r)));
					}
					let _ = handle_kind::INVOKE_STATIC;
				}
				0xbb => {
					// allocation sites are the collector's safepoints: every live ref is in a slot
					if self.heap.allocated_since_gc >= self.gc_threshold {
						sync_out!();
						self.gc();
					}
					let idx = u2!(1);
					sync_out!();
					let sym = tri!(self.resolve_class_ref(cid, idx));
					let name = self.sym_str(sym);
					let c = self.load_class(&name);
					let r = tri!(self.new_object(c));
					sync_in!();
					push!(Ref::slot(Some(r)));
					pc += 3;
				}
				0xbc => {
					// allocation sites are the collector's safepoints: every live ref is in a slot
					if self.heap.allocated_since_gc >= self.gc_threshold {
						sync_out!();
						self.gc();
					}
					let at = u1!(1);
					let n = pop_i!();
					sync_out!();
					let r = tri!(self.new_prim_array(at, n));
					push!(Ref::slot(Some(r)));
					pc += 2;
				}
				0xbd => {
					// allocation sites are the collector's safepoints: every live ref is in a slot
					if self.heap.allocated_since_gc >= self.gc_threshold {
						sync_out!();
						self.gc();
					}
					let idx = u2!(1);
					let n = pop_i!();
					sync_out!();
					let sym = tri!(self.resolve_class_ref(cid, idx));
					let name = self.sym_str(sym);
					let r = tri!(self.new_obj_array(&name, n));
					sync_in!();
					push!(Ref::slot(Some(r)));
					pc += 3;
				}
				0xbe => {
					let a = pop!();
					let len = match self.heap.objs.get(a as usize).map(|o| &o.body) {
						Some(Body::Array(arr)) if a != 0 => arr.len() as i32,
						_ => npe!(),
					};
					push_i!(len);
					pc += 1;
				}
				0xbf => {
					let a = pop!();
					match Ref::from_slot(a) {
						Some(r) => throw!(Throw::Java(r)),
						None => npe!(),
					}
				}
				0xc0 => {
					let idx = u2!(1);
					let r = st!(sp - 1);
					if r != 0 {
						let sym = tri!(self.resolve_class_ref(cid, idx));
						let c = self.heap.objs[r as usize].class;
						if !self.is_assignable(sym, c) {
							let msg = format!(
								"{} cannot be cast to {}",
								crate::vm::java_name(&self.class(c).name),
								crate::vm::java_name(&self.sym_str(sym))
							);
							throw!(self.throwable("java/lang/ClassCastException", Some(&msg)));
						}
					}
					pc += 3;
				}
				0xc1 => {
					let idx = u2!(1);
					let r = pop!();
					let res = if r == 0 {
						0
					} else {
						let sym = tri!(self.resolve_class_ref(cid, idx));
						let c = self.heap.objs[r as usize].class;
						self.is_assignable(sym, c) as i32
					};
					push_i!(res);
					pc += 3;
				}
				0xc2 | 0xc3 => {
					sp -= 1;
					pc += 1;
				}
				0xc4 => {
					let sub = u1!(1);
					let i = u2!(2) as usize;
					match sub {
						0x84 => {
							let c = i2!(4) as i32;
							let v = (local!(i) as u32 as i32).wrapping_add(c);
							set_local!(i, v as u32 as u64);
							pc += 6;
						}
						0x15 | 0x17 | 0x19 => {
							push!(local!(i));
							pc += 4;
						}
						0x16 | 0x18 => {
							push_w!(local!(i));
							pc += 4;
						}
						0x36 | 0x38 | 0x3a => {
							let v = pop!();
							set_local!(i, v);
							pc += 4;
						}
						0x37 | 0x39 => {
							let v = pop_w!();
							set_local!(i, v);
							set_local!(i + 1, 0);
							pc += 4;
						}
						0xa9 => {
							pc = local!(i) as u32 as usize;
						}
						_ => {
							sync_out!();
							return Err(Throw::Fatal(format!("Invalid wide sub-opcode 0x{sub:x}")));
						}
					}
				}
				0xc5 => {
					// allocation sites are the collector's safepoints: every live ref is in a slot
					if self.heap.allocated_since_gc >= self.gc_threshold {
						sync_out!();
						self.gc();
					}
					let idx = u2!(1);
					let dims = u1!(3) as usize;
					let mut lens = vec![0i32; dims];
					for i in (0..dims).rev() {
						lens[i] = pop_i!();
					}
					sync_out!();
					let sym = tri!(self.resolve_class_ref(cid, idx));
					let name = self.sym_str(sym);
					if let Some(&l) = lens.iter().find(|&&l| l < 0) {
						throw!(self.throwable("java/lang/NegativeArraySizeException", Some(&l.to_string())));
					}
					let r = tri!(self.new_multi_array(&name, &lens));
					sync_in!();
					push!(Ref::slot(Some(r)));
					pc += 4;
				}
				0xc6 => {
					let v = pop!();
					branch!(v as u32 == 0)
				}
				0xc7 => {
					let v = pop!();
					branch!(v as u32 != 0)
				}
				0xc8 => {
					pc = (op_pc as isize + i4!(1) as isize) as usize;
				}
				0xc9 => {
					push_i!((pc + 5) as i32);
					pc = (op_pc as isize + i4!(1) as isize) as usize;
				}
				_ => {
					sync_out!();
					let m = &self.methods[mid.0 as usize];
					return Err(Throw::Fatal(format!(
						"Unsupported JVM opcode 0x{op:x} at pc={op_pc} in {}.{}",
						self.class(m.class).name,
						m.name
					)));
				}
			}
		}
	}

	fn invoke_md(&self, cid: ClassId, idx: u16) -> Rc<crate::classfile::MethodDescriptor> {
		match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
			CpCache::Invoke(r) => r.md.clone(),
			_ => unreachable!(),
		}
	}

	pub(crate) fn virtual_fallback(&mut self, cid: ClassId, idx: u16) -> Option<crate::vm::NativeId> {
		let (fb, cn, name, key) = match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
			CpCache::Invoke(r) => (r.fallback, r.class_name, r.name, r.key),
			_ => return None,
		};
		if let Some(f) = fb {
			return f;
		}
		let cns = self.sym_str(cn);
		let ns = self.sym_str(name);
		let ks = self.sym_str(key);
		let desc = &ks[ns.len()..];
		let f = self.find_native(&cns, &ns, desc);
		if let CpCache::Invoke(r) = &mut self.classes[cid.0 as usize].cp_cache[idx as usize] {
			r.fallback = Some(f);
		}
		f
	}
}

// small wrappers so the astore macro can turn any popped value into a Value for the slow path
#[derive(Clone, Copy)]
struct IntV(i32);
#[derive(Clone, Copy)]
struct LongV(i64);
#[derive(Clone, Copy)]
struct FloatV(f32);
#[derive(Clone, Copy)]
struct DoubleV(f64);
#[derive(Clone, Copy)]
struct RefV(Option<Ref>);

trait IntoValue {
	fn into_value(self) -> Value;
}
impl IntoValue for IntV {
	fn into_value(self) -> Value {
		Value::Int(self.0)
	}
}
impl IntoValue for LongV {
	fn into_value(self) -> Value {
		Value::Long(self.0)
	}
}
impl IntoValue for FloatV {
	fn into_value(self) -> Value {
		Value::Float(self.0)
	}
}
impl IntoValue for DoubleV {
	fn into_value(self) -> Value {
		Value::Double(self.0)
	}
}
impl IntoValue for RefV {
	fn into_value(self) -> Value {
		Value::Ref(self.0)
	}
}
