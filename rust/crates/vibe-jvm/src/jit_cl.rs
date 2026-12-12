// Cranelift method compiler. A hot method whose bytecode the compiler covers becomes one native
// function: locals and operand-stack slots are SSA variables (long/double keep the interpreter's
// two-slot layout), arithmetic, compares, branches and switches are inline, and heap, static,
// allocation and call operations go through helpers. Before every helper call all slots are
// spilled to the VM slot stack, so the conservative collector and the callee see the same frame
// the interpreter would have built. Methods with exception handlers are left to the
// interpreter, which makes a throw from compiled code exact: no handler of this frame can
// catch it, so the helper's status just propagates.

use std::collections::{BTreeSet, HashMap};
use std::rc::Rc;

use cranelift_codegen::ir::condcodes::{FloatCC, IntCC};
use cranelift_codegen::ir::types::{F32, F64, I32, I64, I8};
use cranelift_codegen::ir::{AbiParam, Block, InstBuilder, JumpTableData, MemFlagsData, Signature, Value as CV};
use cranelift_codegen::isa::{CallConv, OwnedTargetIsa};
use cranelift_codegen::settings::{self, Configurable};
use cranelift_frontend::{FunctionBuilder, FunctionBuilderContext, Variable};
use cranelift_jit::{JITBuilder, JITModule};
use cranelift_module::{Linkage, Module};

use crate::classfile::{parse_method_descriptor, Cp, Kind};
use crate::heap::{ArrayData, Body, Ref, Value};
use crate::interp::InvokeOp;
use crate::vm::{default_for_kind, slot_to_value, value_to_slot, ClassId, CpCache, JResult, MethodId, Target, Throw, Vm};

type CompiledFn = unsafe extern "C" fn(*mut Vm, *mut u64) -> i32;

#[derive(Clone)]
pub struct JitCode(pub Rc<CompiledFn>);

pub struct Jit {
	isa: OwnedTargetIsa,
	module: JITModule,
	ctx: cranelift_codegen::Context,
	fctx: FunctionBuilderContext,
	pub compiled: u64,
	pub rejected: u64,
}

impl Jit {
	pub fn new() -> Option<Jit> {
		let mut flags = settings::builder();
		flags.set("opt_level", "speed").ok()?;
		flags.set("enable_verifier", if cfg!(debug_assertions) { "true" } else { "false" }).ok()?;
		flags.set("use_colocated_libcalls", "false").ok()?;
		flags.set("is_pic", "false").ok()?;
		let isa = cranelift_native::builder().ok()?.finish(settings::Flags::new(flags)).ok()?;
		let module = JITModule::new(JITBuilder::with_isa(isa.clone(), cranelift_module::default_libcall_names()));
		Some(Jit { isa, module, ctx: cranelift_codegen::Context::new(), fctx: FunctionBuilderContext::new(), compiled: 0, rejected: 0 })
	}
}

// ---- helpers called from compiled code: 0 = ok (value in vm.jit_ret), 1 = Java throw pending ----

fn finish(vm: &mut Vm, r: JResult<u64>) -> i32 {
	match r {
		Ok(v) => {
			vm.jit_ret = v;
			0
		}
		Err(t) => {
			vm.jit_throw = Some(t);
			1
		}
	}
}

unsafe extern "C" fn h_invoke(vm: *mut Vm, cid: u32, idx: u32, op: u32, cbase: u64) -> i32 {
	// SAFETY: compiled code passes the live VM it was called with
	let vm = unsafe { &mut *vm };
	let r = vm.jit_invoke(ClassId(cid), idx as u16, op, cbase as usize);
	finish(vm, r)
}

// a static or special call whose target is a bytecode method resolved at compile time; its class
// is initialized, so only the receiver null check remains
unsafe extern "C" fn h_call_direct(vm: *mut Vm, mid: u32, cbase: u64, recv: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	let cb = cbase as usize;
	if recv != 0 && vm.stack_get(cb) == 0 {
		let t = vm.throwable("java/lang/NullPointerException", None);
		vm.jit_throw = Some(t);
		return 1;
	}
	let r = vm.invoke_at(MethodId(mid), cb);
	finish(vm, r)
}

unsafe extern "C" fn h_getfield(vm: *mut Vm, cid: u32, idx: u32, obj: u64) -> i32 {
	let vm = unsafe { &mut *vm };
	let r = (|| {
		let f = vm.resolve_field(ClassId(cid), idx as u16)?;
		let Some(o) = Ref::from_slot(obj) else { return Err(vm.throwable("java/lang/NullPointerException", None)) };
		if let Body::Fields(fs) = &vm.heap.get(o).body {
			if let Some(v) = fs.get(f.slot as usize) {
				return Ok(*v);
			}
		}
		Ok(value_to_slot(vm.get_field_sym(o, f.key, f.kind), f.kind))
	})();
	finish(vm, r)
}

unsafe extern "C" fn h_putfield(vm: *mut Vm, cid: u32, idx: u32, obj: u64, val: u64) -> i32 {
	let vm = unsafe { &mut *vm };
	let r = (|| {
		let f = vm.resolve_field(ClassId(cid), idx as u16)?;
		let Some(o) = Ref::from_slot(obj) else { return Err(vm.throwable("java/lang/NullPointerException", None)) };
		if let Body::Fields(fs) = &mut vm.heap.get_mut(o).body {
			if let Some(s) = fs.get_mut(f.slot as usize) {
				*s = val;
				return Ok(0);
			}
		}
		vm.set_field_sym(o, f.key, f.kind, slot_to_value(val, f.kind));
		Ok(0)
	})();
	finish(vm, r)
}

unsafe extern "C" fn h_getstatic(vm: *mut Vm, cid: u32, idx: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	let r = (|| {
		let s = vm.resolve_static_field(ClassId(cid), idx as u16)?;
		vm.ensure_initialized(s.ref_class)?;
		vm.ensure_initialized(s.decl)?;
		Ok(vm.class(s.decl).statics[s.slot as usize])
	})();
	finish(vm, r)
}

unsafe extern "C" fn h_putstatic(vm: *mut Vm, cid: u32, idx: u32, val: u64) -> i32 {
	let vm = unsafe { &mut *vm };
	let r = (|| {
		let s = vm.resolve_static_field(ClassId(cid), idx as u16)?;
		vm.ensure_initialized(s.ref_class)?;
		vm.class_mut(s.decl).statics[s.slot as usize] = val;
		Ok(0)
	})();
	finish(vm, r)
}

fn array_err(vm: &mut Vm, arr: u64, idx: i32) -> Throw {
	if arr == 0 {
		return vm.throwable("java/lang/NullPointerException", None);
	}
	vm.throwable("java/lang/ArrayIndexOutOfBoundsException", Some(&idx.to_string()))
}

unsafe extern "C" fn h_aload(vm: *mut Vm, arr: u64, idx: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	let i = idx as i32;
	let hit = Ref::from_slot(arr).and_then(|r| match &vm.heap.get(r).body {
		Body::Array(a) if (i as u32 as usize) < a.len() => Some(a.get(i as usize)),
		_ => None,
	});
	match hit {
		Some(v) => {
			let k = match v {
				Value::Long(_) => Kind::Long,
				Value::Double(_) => Kind::Double,
				Value::Float(_) => Kind::Float,
				Value::Ref(_) => Kind::Ref,
				_ => Kind::Int,
			};
			vm.jit_ret = value_to_slot(v, k);
			0
		}
		None => {
			let t = if Ref::from_slot(arr).is_some_and(|r| !matches!(vm.heap.get(r).body, Body::Array(_))) {
				vm.throwable("java/lang/NullPointerException", None)
			} else {
				array_err(vm, arr, i)
			};
			vm.jit_throw = Some(t);
			1
		}
	}
}

unsafe extern "C" fn h_astore(vm: *mut Vm, arr: u64, idx: u32, val: u64) -> i32 {
	let vm = unsafe { &mut *vm };
	let i = idx as i32;
	let ok = match Ref::from_slot(arr).map(|r| &mut vm.heap.get_mut(r).body) {
		Some(Body::Array(a)) if (i as u32 as usize) < a.len() => {
			let i = i as usize;
			match a {
				ArrayData::Byte(x) => x[i] = val as i8,
				ArrayData::Char(x) => x[i] = val as u16,
				ArrayData::Short(x) => x[i] = val as i16,
				ArrayData::Int(x) => x[i] = val as i32,
				ArrayData::Long(x) => x[i] = val as i64,
				ArrayData::Float(x) => x[i] = f32::from_bits(val as u32),
				ArrayData::Double(x) => x[i] = f64::from_bits(val),
				ArrayData::Ref(x) => x[i] = Ref::from_slot(val),
			}
			true
		}
		_ => false,
	};
	if ok {
		return 0;
	}
	let t = array_err(vm, arr, i);
	vm.jit_throw = Some(t);
	1
}

unsafe extern "C" fn h_alen(vm: *mut Vm, arr: u64) -> i32 {
	let vm = unsafe { &mut *vm };
	let r = match Ref::from_slot(arr).map(|r| &vm.heap.get(r).body) {
		Some(Body::Array(a)) => Ok(a.len() as u64),
		_ => Err(vm.throwable("java/lang/NullPointerException", None)),
	};
	finish(vm, r)
}

unsafe extern "C" fn h_new(vm: *mut Vm, cid: u32, idx: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	if vm.heap.allocated_since_gc >= vm.gc_threshold {
		vm.gc();
	}
	let r = (|| {
		let s = vm.resolve_class_ref(ClassId(cid), idx as u16)?;
		let n = vm.sym_str(s);
		let c = vm.load_class(&n);
		Ok(Ref::slot(Some(vm.new_object(c)?)))
	})();
	finish(vm, r)
}

unsafe extern "C" fn h_newarray(vm: *mut Vm, atype: u32, len: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	if vm.heap.allocated_since_gc >= vm.gc_threshold {
		vm.gc();
	}
	let r = vm.new_prim_array(atype as u8, len as i32).map(|r| Ref::slot(Some(r)));
	finish(vm, r)
}

unsafe extern "C" fn h_anewarray(vm: *mut Vm, cid: u32, idx: u32, len: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	if vm.heap.allocated_since_gc >= vm.gc_threshold {
		vm.gc();
	}
	let r = (|| {
		let s = vm.resolve_class_ref(ClassId(cid), idx as u16)?;
		let n = vm.sym_str(s);
		Ok(Ref::slot(Some(vm.new_obj_array(&n, len as i32)?)))
	})();
	finish(vm, r)
}

unsafe extern "C" fn h_typecheck(vm: *mut Vm, cid: u32, idx: u32, obj: u64, cast: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	let r = (|| {
		let Some(o) = Ref::from_slot(obj) else { return Ok(0) };
		let s = vm.resolve_class_ref(ClassId(cid), idx as u16)?;
		let c = vm.obj_class(o);
		let ok = vm.is_assignable(s, c);
		if cast != 0 && !ok {
			let msg = format!("{} cannot be cast to {}", crate::vm::java_name(&vm.class(c).name), crate::vm::java_name(&vm.sym_str(s)));
			return Err(vm.throwable("java/lang/ClassCastException", Some(&msg)));
		}
		Ok(ok as u64)
	})();
	finish(vm, r)
}

unsafe extern "C" fn h_throw(vm: *mut Vm, obj: u64, kind: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	let t = match (kind, Ref::from_slot(obj)) {
		(0, Some(r)) => Throw::Java(r),
		(0, None) => vm.throwable("java/lang/NullPointerException", None),
		_ => vm.throwable("java/lang/ArithmeticException", Some("/ by zero")),
	};
	vm.jit_throw = Some(t);
	1
}

// a throw reported by a helper at pc: the handler pc that catches it (exception ref in jit_ret),
// or -1 with the throw left pending
unsafe extern "C" fn h_catch(vm: *mut Vm, mid: u32, pc: u32) -> i32 {
	let vm = unsafe { &mut *vm };
	let Some(t) = vm.jit_throw.take() else { return -1 };
	match vm.find_handler(MethodId(mid), pc as usize, &t) {
		Some(h) => {
			if let Throw::Java(r) = t {
				vm.jit_ret = Ref::slot(Some(r));
			}
			h as i32
		}
		None => {
			vm.jit_throw = Some(t);
			-1
		}
	}
}

// Java's float remainder is C fmod, which Cranelift has no instruction for
extern "C" fn h_frem(a: f32, b: f32) -> f32 {
	a % b
}

extern "C" fn h_drem(a: f64, b: f64) -> f64 {
	a % b
}

impl Vm {
	// the interpreter's invoke paths, for compiled code (args already at stack[cbase..])
	pub(crate) fn jit_invoke(&mut self, cid: ClassId, idx: u16, op: u32, cbase: usize) -> JResult<u64> {
		let iop = match op {
			0 => InvokeOp::Static,
			1 => InvokeOp::Special,
			_ => InvokeOp::Virtual,
		};
		self.resolve_invoke(cid, idx, iop)?;
		let (key, md, target, class) = match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
			CpCache::Invoke(r) => (r.key, r.md.clone(), r.target, r.class),
			_ => unreachable!(),
		};
		let ret = md.ret_kind;
		let has_recv = op != 0;
		if op == 0 {
			if self.class(class).init == crate::vm::InitState::Uninit {
				self.ensure_initialized(class)?;
			}
		} else if self.stack_get(cbase) == 0 {
			return Err(self.throwable("java/lang/NullPointerException", None));
		}
		let t = if op == 2 {
			let recv = Ref::from_slot(self.stack_get(cbase)).unwrap();
			let rc = self.obj_class(recv);
			if self.class(rc).is_interface {
				let args = self.collect_args(cbase + 1, &md, false);
				if let Some(v) = self.try_lambda(recv, key, &args, ret)? {
					return Ok(self.jit_store_ret(cbase, value_to_slot(v, ret), ret));
				}
			}
			let (icc, ict) = match &self.classes[cid.0 as usize].cp_cache[idx as usize] {
				CpCache::Invoke(r) => (r.ic_class, r.ic_target),
				_ => unreachable!(),
			};
			if icc == rc {
				ict
			} else {
				let t = self.resolve_virtual_target(rc, key);
				if let CpCache::Invoke(r) = &mut self.classes[cid.0 as usize].cp_cache[idx as usize] {
					r.ic_class = rc;
					r.ic_target = t;
				}
				t
			}
		} else {
			target.unwrap_or(Target::Missing)
		};
		let v = match t {
			Target::Method(m) => self.invoke_at(m, cbase)?,
			Target::Native(n) => {
				let args = self.collect_args(cbase, &md, has_recv);
				let r = self.call_native(n, &args);
				self.arg_buf = args;
				value_to_slot(r?, ret)
			}
			Target::Missing => {
				let fb = if op == 2 { self.virtual_fallback(cid, idx) } else { None };
				match fb {
					Some(n) => {
						let args = self.collect_args(cbase, &md, true);
						let r = self.call_native(n, &args);
						self.arg_buf = args;
						value_to_slot(r?, ret)
					}
					None => value_to_slot(default_for_kind(ret), ret),
				}
			}
		};
		Ok(self.jit_store_ret(cbase, v, ret))
	}

	fn jit_store_ret(&mut self, cbase: usize, v: u64, k: Kind) -> u64 {
		if k != Kind::Void {
			self.stack_set(cbase, v);
		}
		v
	}
}

// ---- compilation ----

#[derive(Clone, Copy)]
struct Fx {
	pops: usize,
	pushes: usize,
}

fn rd_u2(c: &[u8], p: usize) -> u16 {
	u16::from_be_bytes([c[p], c[p + 1]])
}
fn rd_i2(c: &[u8], p: usize) -> i16 {
	rd_u2(c, p) as i16
}
fn rd_i4(c: &[u8], p: usize) -> i32 {
	i32::from_be_bytes([c[p], c[p + 1], c[p + 2], c[p + 3]])
}

struct MethodInfo {
	cid: ClassId,
	code: Vec<u8>,
	max_locals: usize,
	ops_base: usize,
	arg_slots: usize,
}

// slot effect of one instruction, None when the compiler does not handle it
fn effect(vm: &mut Vm, mi: &MethodInfo, pc: usize) -> Option<Fx> {
	let c = &mi.code;
	let op = c[pc];
	let fx = |pops, pushes| Some(Fx { pops, pushes });
	match op {
		0x00 => fx(0, 0),
		0x01..=0x08 | 0x0b..=0x0d | 0x10 | 0x11 => fx(0, 1),
		0x09 | 0x0a | 0x0e | 0x0f => fx(0, 2),
		0x12 | 0x13 => fx(0, 1),
		0x14 => fx(0, 2),
		0x15 | 0x17 | 0x19 | 0x1a..=0x1d | 0x22..=0x25 | 0x2a..=0x2d => fx(0, 1),
		0x16 | 0x18 | 0x1e..=0x21 | 0x26..=0x29 => fx(0, 2),
		0x2e | 0x30 | 0x32..=0x35 => fx(2, 1),
		0x2f | 0x31 => fx(2, 2),
		0x36 | 0x38 | 0x3a | 0x3b..=0x3e | 0x43..=0x46 | 0x4b..=0x4e => fx(1, 0),
		0x37 | 0x39 | 0x3f..=0x42 | 0x47..=0x4a => fx(2, 0),
		0x4f | 0x51 | 0x53..=0x56 => fx(3, 0),
		0x50 | 0x52 => fx(4, 0),
		0x57 => fx(1, 0),
		0x58 => fx(2, 0),
		0x59 => fx(1, 2),
		0x5a => fx(2, 3),
		0x5b => fx(3, 4),
		0x5c => fx(2, 4),
		0x5d => fx(3, 5),
		0x5e => fx(4, 6),
		0x5f => fx(2, 2),
		// int / float binary
		0x60 | 0x62 | 0x64 | 0x66 | 0x68 | 0x6a | 0x6c | 0x6e | 0x70 | 0x72 | 0x78 | 0x7a | 0x7c | 0x7e | 0x80 | 0x82 => fx(2, 1),
		// long / double binary
		0x61 | 0x63 | 0x65 | 0x67 | 0x69 | 0x6b | 0x6d | 0x6f | 0x71 | 0x73 | 0x7f | 0x81 | 0x83 => fx(4, 2),
		// long shifts: long, int
		0x79 | 0x7b | 0x7d => fx(3, 2),
		0x74 | 0x76 => fx(1, 1),
		0x75 | 0x77 => fx(2, 2),
		0x84 => fx(0, 0),
		0x85 | 0x87 | 0x8c | 0x8d => fx(1, 2),
		0x86 | 0x8b | 0x91..=0x93 => fx(1, 1),
		0x88 | 0x89 | 0x8e | 0x90 => fx(2, 1),
		0x8a | 0x8f => fx(2, 2),
		0x94 | 0x97 | 0x98 => fx(4, 1),
		0x95 | 0x96 => fx(2, 1),
		0x99..=0x9e | 0xc6 | 0xc7 => fx(1, 0),
		0x9f..=0xa6 => fx(2, 0),
		0xa7 | 0xc8 => fx(0, 0),
		0xaa | 0xab => fx(1, 0),
		0xac | 0xae | 0xb0 => fx(1, 0),
		0xad | 0xaf => fx(2, 0),
		0xb1 => fx(0, 0),
		0xb2..=0xb5 => {
			let cf = vm.class(mi.cid).cf.clone()?;
			let r = cf.member_ref(rd_u2(c, pc + 1)).ok()?;
			let k = Kind::from_desc(r.descriptor).slots();
			match op {
				0xb2 => fx(0, k),
				0xb3 => fx(k, 0),
				0xb4 => fx(1, k),
				_ => fx(1 + k, 0),
			}
		}
		0xb6..=0xb9 => {
			let cf = vm.class(mi.cid).cf.clone()?;
			let r = cf.member_ref(rd_u2(c, pc + 1)).ok()?;
			let md = parse_method_descriptor(r.descriptor).ok()?;
			fx(md.param_slots + (op != 0xb8) as usize, md.ret_kind.slots())
		}
		0xbb => fx(0, 1),
		0xbc | 0xbd | 0xbe => fx(1, 1),
		0xbf => fx(1, 0),
		0xc0 | 0xc1 => fx(1, 1),
		0xc2 | 0xc3 => fx(1, 0),
		_ => None,
	}
}

fn branch_targets(c: &[u8], pc: usize) -> Vec<usize> {
	let op = c[pc];
	match op {
		0x99..=0xa7 | 0xc6 | 0xc7 => vec![(pc as isize + rd_i2(c, pc + 1) as isize) as usize],
		0xc8 => vec![(pc as isize + rd_i4(c, pc + 1) as isize) as usize],
		0xaa => {
			let p = (pc + 4) & !3;
			let (lo, hi) = (rd_i4(c, p + 4), rd_i4(c, p + 8));
			let mut v = vec![(pc as isize + rd_i4(c, p) as isize) as usize];
			for k in 0..(hi as i64 - lo as i64 + 1).max(0) as usize {
				v.push((pc as isize + rd_i4(c, p + 12 + k * 4) as isize) as usize);
			}
			v
		}
		0xab => {
			let p = (pc + 4) & !3;
			let n = rd_i4(c, p + 4).max(0) as usize;
			let mut v = vec![(pc as isize + rd_i4(c, p) as isize) as usize];
			for k in 0..n {
				v.push((pc as isize + rd_i4(c, p + 12 + k * 8) as isize) as usize);
			}
			v
		}
		_ => Vec::new(),
	}
}

fn ends_block(op: u8) -> bool {
	matches!(op, 0xa7 | 0xc8 | 0xaa | 0xab | 0xac..=0xb1 | 0xbf)
}

pub fn try_compile(vm: &mut Vm, mid: MethodId) {
	match compile(vm, mid) {
		Some(f) => {
			vm.methods[mid.0 as usize].jit = Some(JitCode(Rc::new(f)));
			vm.stats.compiled_methods += 1;
			if let Some(j) = vm.jit.as_mut() {
				j.compiled += 1;
			}
		}
		None => {
			vm.methods[mid.0 as usize].jit_failed = true;
			if let Some(j) = vm.jit.as_mut() {
				j.rejected += 1;
			}
		}
	}
}

fn compile(vm: &mut Vm, mid: MethodId) -> Option<CompiledFn> {
	let (cid, code, max_locals, max_stack, arg_slots, handlers) = {
		let m = &vm.methods[mid.0 as usize];
		let ci = m.code.as_ref()?;
		let cf = m.cf.as_ref()?;
		let hs: Vec<(usize, usize, usize)> = ci.handlers.iter().map(|h| (h.start as usize, h.end as usize, h.handler as usize)).collect();
		(m.class, cf.bytes[ci.start..ci.start + ci.len].to_vec(), ci.max_locals as usize, ci.max_stack as usize, m.arg_slots, hs)
	};
	if code.is_empty() || code.len() > 8000 {
		return None;
	}
	let nloc = max_locals.max(arg_slots);
	let mi = MethodInfo { cid, code, max_locals: nloc, ops_base: nloc, arg_slots };
	let c = &mi.code;
	// stack depth at each reachable pc
	let mut depth: HashMap<usize, usize> = HashMap::new();
	let mut leaders: BTreeSet<usize> = BTreeSet::new();
	leaders.insert(0);
	let mut work = vec![(0usize, 0usize)];
	// a handler starts with only the exception on the stack
	for &(_, _, h) in &handlers {
		leaders.insert(h);
		work.push((h, 1));
	}
	while let Some((pc, d)) = work.pop() {
		if pc >= c.len() {
			return None;
		}
		if let Some(&old) = depth.get(&pc) {
			if old != d {
				return None;
			}
			continue;
		}
		depth.insert(pc, d);
		let fx = effect(vm, &mi, pc)?;
		if d < fx.pops || d - fx.pops + fx.pushes > max_stack + 4 {
			return None;
		}
		let nd = d - fx.pops + fx.pushes;
		let op = c[pc];
		for t in branch_targets(c, pc) {
			leaders.insert(t);
			work.push((t, nd));
		}
		let next = pc + crate::classfile::insn_length(c, pc);
		if !ends_block(op) {
			if !branch_targets(c, pc).is_empty() {
				leaders.insert(next);
			}
			work.push((next, nd));
		} else if next < c.len() {
			leaders.insert(next);
		}
	}
	// field widths and invoke shapes, decoded once
	let mut field_wide: HashMap<usize, bool> = HashMap::new();
	let mut invokes: HashMap<usize, (usize, usize)> = HashMap::new();
	{
		let cf = vm.class(cid).cf.clone()?;
		for (&pc, _) in depth.iter() {
			let op = c[pc];
			if (0xb2..=0xb9).contains(&op) {
				let r = cf.member_ref(rd_u2(c, pc + 1)).ok()?;
				if op <= 0xb5 {
					field_wide.insert(pc, Kind::from_desc(r.descriptor).is_wide());
				} else {
					let md = parse_method_descriptor(r.descriptor).ok()?;
					invokes.insert(pc, (md.param_slots, md.ret_kind.slots()));
				}
			}
		}
	}
	// calls the compiler expands inline: Object.<init> does nothing, and Math and the float bit
	// conversions are single instructions with the same results as their natives
	let mut intrinsics: HashMap<usize, &'static str> = HashMap::new();
	{
		let cf = vm.class(cid).cf.clone()?;
		for (&pc, _) in depth.iter() {
			let op = c[pc];
			if op != 0xb7 && op != 0xb8 {
				continue;
			}
			let Ok(r) = cf.member_ref(rd_u2(c, pc + 1)) else { continue };
			let key = format!("{}.{}{}", r.class_name, r.name, r.descriptor);
			let k = match key.as_str() {
				"java/lang/Object.<init>()V" if op == 0xb7 => "init",
				"java/lang/Math.min(II)I" | "java/lang/StrictMath.min(II)I" => "imin",
				"java/lang/Math.max(II)I" | "java/lang/StrictMath.max(II)I" => "imax",
				"java/lang/Math.min(DD)D" | "java/lang/StrictMath.min(DD)D" => "dmin",
				"java/lang/Math.max(DD)D" | "java/lang/StrictMath.max(DD)D" => "dmax",
				"java/lang/Math.min(FF)F" | "java/lang/StrictMath.min(FF)F" => "fmin",
				"java/lang/Math.max(FF)F" | "java/lang/StrictMath.max(FF)F" => "fmax",
				"java/lang/Math.abs(I)I" | "java/lang/StrictMath.abs(I)I" => "iabs",
				"java/lang/Math.abs(F)F" | "java/lang/StrictMath.abs(F)F" => "fabs",
				"java/lang/Math.abs(D)D" | "java/lang/StrictMath.abs(D)D" => "dabs",
				"java/lang/Math.sqrt(D)D" | "java/lang/StrictMath.sqrt(D)D" => "dsqrt",
				"java/lang/Float.floatToRawIntBits(F)I" | "java/lang/Float.intBitsToFloat(I)F" => "same32",
				"java/lang/Double.doubleToRawLongBits(D)J" | "java/lang/Double.longBitsToDouble(J)D" => "same64",
				_ => continue,
			};
			intrinsics.insert(pc, k);
		}
	}
	// static/special sites whose target is a bytecode method in an initialized class
	let mut direct: HashMap<usize, u32> = HashMap::new();
	for (&pc, _) in depth.iter() {
		let op = c[pc];
		if op != 0xb7 && op != 0xb8 {
			continue;
		}
		let idx = rd_u2(c, pc + 1);
		let iop = if op == 0xb8 { InvokeOp::Static } else { InvokeOp::Special };
		if vm.resolve_invoke(cid, idx, iop).is_err() {
			continue;
		}
		let (target, class) = match &vm.classes[cid.0 as usize].cp_cache[idx as usize] {
			CpCache::Invoke(r) => (r.target, r.class),
			_ => continue,
		};
		if let Some(Target::Method(m)) = target {
			let mm = &vm.methods[m.0 as usize];
			let inited = vm.class(class).init == crate::vm::InitState::Done;
			if mm.code.is_some() && mm.access & crate::classfile::ACC_NATIVE == 0 && (op == 0xb7 || inited) {
				direct.insert(pc, m.0);
			}
		}
	}
	// instance field slots for inline getfield/putfield (None: the value lives outside the layout)
	let mut fslots: HashMap<usize, Option<u32>> = HashMap::new();
	for (&pc, _) in depth.iter() {
		if matches!(c[pc], 0xb4 | 0xb5) {
			let f = vm.resolve_field(cid, rd_u2(c, pc + 1)).ok()?;
			fslots.insert(pc, if f.in_layout { Some(f.slot) } else { None });
		}
	}
	// constants that ldc needs, resolved now (interned strings and class objects are GC roots)
	let mut ldcs: HashMap<usize, (u64, Kind)> = HashMap::new();
	for (&pc, _) in depth.iter() {
		let op = c[pc];
		if matches!(op, 0x12..=0x14) {
			let idx = if op == 0x12 { c[pc + 1] as u16 } else { rd_u2(c, pc + 1) };
			let cf = vm.class(cid).cf.clone()?;
			if matches!(cf.cp.get(idx as usize), Some(Cp::MethodHandle { .. } | Cp::MethodType(_))) {
				return None;
			}
			ldcs.insert(pc, vm.resolve_ldc(cid, idx).ok()?);
		}
	}

	let jit = vm.jit.as_mut()?;
	let ptr = jit.isa.pointer_type();
	let mut sig = Signature::new(CallConv::SystemV);
	sig.params.push(AbiParam::new(ptr));
	sig.params.push(AbiParam::new(ptr));
	sig.returns.push(AbiParam::new(I32));
	let fid = jit.module.declare_anonymous_function(&sig).ok()?;
	jit.ctx.clear();
	jit.ctx.func.signature = sig;
	let ret_off = std::mem::offset_of!(Vm, jit_ret) as i32;
	let fe = jit.isa.frontend_config();
	let ok = {
		let mut b = FunctionBuilder::new(&mut jit.ctx.func, &mut jit.fctx);
		let entry = b.create_block();
		b.append_block_params_for_function_params(entry);
		let blocks: HashMap<usize, Block> = leaders.iter().filter(|p| depth.contains_key(p)).map(|&p| (p, b.create_block())).collect();
		let nslots = nloc + max_stack + 4;
		let vars: Vec<Variable> = (0..nslots).map(|_| b.declare_var(I64)).collect();
		b.switch_to_block(entry);
		let vmp = b.block_params(entry)[0];
		let basep = b.block_params(entry)[1];
		let zero = b.ins().iconst(I64, 0);
		for (i, v) in vars.iter().enumerate() {
			if i < arg_slots {
				let x = b.ins().load(I64, MemFlagsData::trusted(), basep, (i * 8) as i32);
				b.def_var(*v, x);
			} else {
				b.def_var(*v, zero);
			}
		}
		b.ins().jump(blocks[&0], &[]);

		let mut g = Gen { b, vars, vmp, basep, ptr, ret_off, mi: &mi, cid, blocks: &blocks, nloc, mi_field_wide: &field_wide, mi_invoke: &invokes, fslots: &fslots, handlers: &handlers, mid, cur_pc: 0, direct: &direct, intrinsics: &intrinsics };
		let mut ok = true;
		let mut pcs: Vec<usize> = depth.keys().copied().collect();
		pcs.sort();
		let mut terminated = true;
		for &pc in &pcs {
			if let Some(&blk) = blocks.get(&pc) {
				if !terminated {
					g.b.ins().jump(blk, &[]);
				}
				g.b.switch_to_block(blk);
				terminated = false;
			} else if terminated {
				continue;
			}
			let d = depth[&pc];
			match g.insn(pc, d, &ldcs) {
				Some(t) => terminated = t,
				None => {
					ok = false;
					break;
				}
			}
		}
		if ok && !terminated {
			// falling off the end of the code returns void, like the interpreter
			let z = g.b.ins().iconst(I32, 0);
			g.b.ins().return_(&[z]);
		}
		g.b.seal_all_blocks();
		g.b.finalize(fe);
		ok
	};
	if !ok {
		jit.ctx.clear();
		return None;
	}
	if jit.module.define_function(fid, &mut jit.ctx).is_err() {
		jit.module.clear_context(&mut jit.ctx);
		return None;
	}
	jit.module.clear_context(&mut jit.ctx);
	jit.module.finalize_definitions().ok()?;
	let p = jit.module.get_finalized_function(fid);
	// SAFETY: the function was built with exactly this signature
	Some(unsafe { std::mem::transmute::<*const u8, CompiledFn>(p) })
}

struct Gen<'a, 'b> {
	b: FunctionBuilder<'b>,
	vars: Vec<Variable>,
	vmp: CV,
	basep: CV,
	ptr: cranelift_codegen::ir::Type,
	ret_off: i32,
	mi: &'a MethodInfo,
	cid: ClassId,
	blocks: &'a HashMap<usize, Block>,
	nloc: usize,
	mi_field_wide: &'a HashMap<usize, bool>,
	mi_invoke: &'a HashMap<usize, (usize, usize)>,
	fslots: &'a HashMap<usize, Option<u32>>,
	handlers: &'a [(usize, usize, usize)],
	mid: MethodId,
	cur_pc: usize,
	direct: &'a HashMap<usize, u32>,
	intrinsics: &'a HashMap<usize, &'static str>,
}

impl Gen<'_, '_> {
	fn sv(&self, d: usize) -> Variable {
		self.vars[self.nloc + d]
	}
	fn get(&mut self, d: usize) -> CV {
		let v = self.sv(d);
		self.b.use_var(v)
	}
	fn set(&mut self, d: usize, x: CV) {
		let v = self.sv(d);
		self.b.def_var(v, x);
	}
	fn loc(&mut self, i: usize) -> CV {
		let v = self.vars[i];
		self.b.use_var(v)
	}
	fn set_loc(&mut self, i: usize, x: CV) {
		let v = self.vars[i];
		self.b.def_var(v, x);
	}
	fn geti(&mut self, d: usize) -> CV {
		let x = self.get(d);
		self.b.ins().ireduce(I32, x)
	}
	fn seti(&mut self, d: usize, x: CV) {
		let w = self.b.ins().uextend(I64, x);
		self.set(d, w);
	}
	fn getf(&mut self, d: usize) -> CV {
		let x = self.geti(d);
		self.b.ins().bitcast(F32, MemFlagsData::new(), x)
	}
	fn setf(&mut self, d: usize, x: CV) {
		let i = self.b.ins().bitcast(I32, MemFlagsData::new(), x);
		self.seti(d, i);
	}
	fn getd(&mut self, d: usize) -> CV {
		let x = self.get(d);
		self.b.ins().bitcast(F64, MemFlagsData::new(), x)
	}
	fn setd(&mut self, d: usize, x: CV) {
		let i = self.b.ins().bitcast(I64, MemFlagsData::new(), x);
		self.set(d, i);
	}
	fn setw(&mut self, d: usize, x: CV) {
		self.set(d, x);
		let z = self.b.ins().iconst(I64, 0);
		self.set(d + 1, z);
	}
	fn target(&self, pc: usize, off: isize) -> Block {
		self.blocks[&((pc as isize + off) as usize)]
	}

	// store every live slot to the VM stack so helpers, callees and the collector see the frame
	fn spill(&mut self, depth: usize) {
		for i in 0..self.nloc {
			let x = self.loc(i);
			self.b.ins().store(MemFlagsData::trusted(), x, self.basep, (i * 8) as i32);
		}
		for d in 0..depth {
			let x = self.get(d);
			self.b.ins().store(MemFlagsData::trusted(), x, self.basep, ((self.mi.ops_base + d) * 8) as i32);
		}
	}

	// call a helper returning a status; on 1 return 1 from the compiled function
	fn helper(&mut self, f: *const u8, args: &[CV], depth: usize) {
		self.spill(depth);
		let mut sig = Signature::new(CallConv::SystemV);
		sig.params.push(AbiParam::new(self.ptr));
		for a in args {
			let t = self.b.func.dfg.value_type(*a);
			sig.params.push(AbiParam::new(t));
		}
		sig.returns.push(AbiParam::new(I32));
		let sref = self.b.import_signature(sig);
		let fp = self.b.ins().iconst(self.ptr, f as i64);
		let mut all = vec![self.vmp];
		all.extend_from_slice(args);
		let call = self.b.ins().call_indirect(sref, fp, &all);
		let st = self.b.inst_results(call)[0];
		let cont = self.b.create_block();
		let bail = self.b.create_block();
		self.b.ins().brif(st, bail, &[], cont, &[]);
		self.b.switch_to_block(bail);
		self.dispatch_throw();
		self.b.switch_to_block(cont);
	}

	// a throw is pending: jump to the handler of this frame that catches it, else return 1
	fn dispatch_throw(&mut self) {
		let pc = self.cur_pc;
		let mut targets: Vec<usize> = self.handlers.iter().filter(|h| h.0 <= pc && pc < h.1).map(|h| h.2).collect();
		targets.dedup();
		if targets.is_empty() {
			let one = self.b.ins().iconst(I32, 1);
			self.b.ins().return_(&[one]);
			return;
		}
		let mut sig = Signature::new(CallConv::SystemV);
		sig.params.push(AbiParam::new(self.ptr));
		sig.params.push(AbiParam::new(I32));
		sig.params.push(AbiParam::new(I32));
		sig.returns.push(AbiParam::new(I32));
		let sref = self.b.import_signature(sig);
		let fp = self.b.ins().iconst(self.ptr, h_catch as *const u8 as i64);
		let m = self.b.ins().iconst(I32, self.mid.0 as i64);
		let p = self.b.ins().iconst(I32, pc as i64);
		let call = self.b.ins().call_indirect(sref, fp, &[self.vmp, m, p]);
		let hp = self.b.inst_results(call)[0];
		for t in targets {
			let take = self.b.create_block();
			let next = self.b.create_block();
			let hit = self.b.ins().icmp_imm(IntCC::Equal, hp, t as i64);
			self.b.ins().brif(hit, take, &[], next, &[]);
			self.b.switch_to_block(take);
			let ex = self.ret_val();
			self.set(0, ex);
			let blk = self.blocks[&t];
			self.b.ins().jump(blk, &[]);
			self.b.switch_to_block(next);
		}
		let one = self.b.ins().iconst(I32, 1);
		self.b.ins().return_(&[one]);
	}

	fn float_call(&mut self, f: *const u8, a: CV, bv: CV, ty: cranelift_codegen::ir::Type) -> CV {
		let mut sig = Signature::new(CallConv::SystemV);
		sig.params.push(AbiParam::new(ty));
		sig.params.push(AbiParam::new(ty));
		sig.returns.push(AbiParam::new(ty));
		let sref = self.b.import_signature(sig);
		let fp = self.b.ins().iconst(self.ptr, f as i64);
		let call = self.b.ins().call_indirect(sref, fp, &[a, bv]);
		self.b.inst_results(call)[0]
	}

	// (data, len, kind) of the object behind handle h; caller has checked h != 0
	fn obj_view(&mut self, h: CV) -> (CV, CV, CV) {
		let objs_off = (std::mem::offset_of!(Vm, heap) + std::mem::offset_of!(crate::heap::Heap, objs_ptr)) as i32;
		let objs = self.b.ins().load(self.ptr, MemFlagsData::trusted(), self.vmp, objs_off);
		let off = self.b.ins().imul_imm(h, std::mem::size_of::<crate::heap::Obj>() as i64);
		let p = self.b.ins().iadd(objs, off);
		let data = self.b.ins().load(self.ptr, MemFlagsData::trusted(), p, std::mem::offset_of!(crate::heap::Obj, data) as i32);
		let len = self.b.ins().load(I32, MemFlagsData::trusted(), p, std::mem::offset_of!(crate::heap::Obj, len) as i32);
		let kind = self.b.ins().uload8(I32, MemFlagsData::trusted(), p, std::mem::offset_of!(crate::heap::Obj, kind) as i32);
		(data, len, kind)
	}

	// branch to a fresh fast block when h is non-null, kind matches and idx < len; else to slow
	fn guard(&mut self, h: CV, kind: u8, idx: CV, slow: Block) -> CV {
		let chk = self.b.create_block();
		let fast = self.b.create_block();
		self.b.ins().brif(h, chk, &[], slow, &[]);
		self.b.switch_to_block(chk);
		let (data, len, k) = self.obj_view(h);
		let kok = self.b.ins().icmp_imm(IntCC::Equal, k, kind as i64);
		let iok = self.b.ins().icmp(IntCC::UnsignedLessThan, idx, len);
		let ok = self.b.ins().band(kok, iok);
		self.b.ins().brif(ok, fast, &[], slow, &[]);
		self.b.switch_to_block(fast);
		data
	}

	fn ret_val(&mut self) -> CV {
		self.b.ins().load(I64, MemFlagsData::trusted(), self.vmp, self.ret_off)
	}

	fn c32(&mut self, v: i64) -> CV {
		self.b.ins().iconst(I32, v)
	}

	fn c64(&mut self, v: i64) -> CV {
		self.b.ins().iconst(I64, v)
	}

	fn ret(&mut self, v: Option<CV>) {
		if let Some(v) = v {
			self.b.ins().store(MemFlagsData::trusted(), v, self.vmp, self.ret_off);
		}
		let z = self.c32(0);
		self.b.ins().return_(&[z]);
	}

	fn cond_branch(&mut self, cond: CV, pc: usize, off: isize, next: usize) {
		let t = self.target(pc, off);
		let f = self.blocks[&next];
		self.b.ins().brif(cond, t, &[], f, &[]);
	}

	// int division/remainder with the zero check and the MIN / -1 case
	fn idivrem(&mut self, d: usize, rem: bool, wide: bool, depth: usize) {
		let (a, bv) = if wide {
			let a = self.get(d - 4);
			let bv = self.get(d - 2);
			(a, bv)
		} else {
			let a = self.geti(d - 2);
			let bv = self.geti(d - 1);
			(a, bv)
		};
		let ty = if wide { I64 } else { I32 };
		let zero = self.b.ins().iconst(ty, 0);
		let isz = self.b.ins().icmp(IntCC::Equal, bv, zero);
		let thr = self.b.create_block();
		let go = self.b.create_block();
		self.b.ins().brif(isz, thr, &[], go, &[]);
		self.b.switch_to_block(thr);
		let k = self.c32(1);
		let z64 = self.c64(0);
		self.helper(h_throw as *const u8, &[z64, k], depth);
		// unreachable: the helper always reports a throw
		let one = self.c32(1);
		self.b.ins().return_(&[one]);
		self.b.switch_to_block(go);
		let m1 = self.b.ins().iconst(ty, -1);
		let isneg1 = self.b.ins().icmp(IntCC::Equal, bv, m1);
		// divisor -1: a * -1 wraps exactly like Java (MIN / -1 == MIN, MIN % -1 == 0)
		let one_v = self.b.ins().iconst(ty, 1);
		let safe_b = self.b.ins().select(isneg1, one_v, bv);
		let q = if rem { self.b.ins().srem(a, safe_b) } else { self.b.ins().sdiv(a, safe_b) };
		let neg = self.b.ins().ineg(a);
		let alt = if rem { zero } else { neg };
		let r = self.b.ins().select(isneg1, alt, q);
		if wide {
			self.setw(d - 4, r);
		} else {
			self.seti(d - 2, r);
		}
	}

	fn fcmp(&mut self, a: CV, bv: CV, nan_val: i64) -> CV {
		let gt = self.b.ins().fcmp(FloatCC::GreaterThan, a, bv);
		let lt = self.b.ins().fcmp(FloatCC::LessThan, a, bv);
		let uno = self.b.ins().fcmp(FloatCC::Unordered, a, bv);
		let one = self.c32(1);
		let m1 = self.c32(-1);
		let zero = self.c32(0);
		let nan = self.c32(nan_val);
		let r = self.b.ins().select(lt, m1, zero);
		let r = self.b.ins().select(gt, one, r);
		self.b.ins().select(uno, nan, r)
	}

	// returns Some(true) when the instruction ends the block, None when unsupported
	fn insn(&mut self, pc: usize, d: usize, ldcs: &HashMap<usize, (u64, Kind)>) -> Option<bool> {
		self.cur_pc = pc;
		let c = &self.mi.code;
		let op = c[pc];
		let next = pc + crate::classfile::insn_length(c, pc);
		let cid = self.cid.0 as i64;
		match op {
			0x00 => {}
			0x01 => {
				let z = self.c64(0);
				self.set(d, z);
			}
			0x02..=0x08 => {
				let v = self.c32(op as i64 - 3);
				self.seti(d, v);
			}
			0x09 | 0x0a => {
				let v = self.c64((op - 0x09) as i64);
				self.setw(d, v);
			}
			0x0b..=0x0d => {
				let v = self.b.ins().f32const((op - 0x0b) as f32);
				self.setf(d, v);
			}
			0x0e | 0x0f => {
				let v = self.b.ins().f64const((op - 0x0e) as f64);
				self.setd(d, v);
			}
			0x10 => {
				let v = self.c32(c[pc + 1] as i8 as i64);
				self.seti(d, v);
			}
			0x11 => {
				let v = self.c32(rd_i2(c, pc + 1) as i64);
				self.seti(d, v);
			}
			0x12..=0x14 => {
				let (v, k) = ldcs[&pc];
				let x = self.c64(v as i64);
				if k.is_wide() {
					self.setw(d, x);
				} else {
					self.set(d, x);
				}
			}
			0x15..=0x19 => {
				let i = c[pc + 1] as usize;
				let x = self.loc(i);
				self.set(d, x);
				if op == 0x16 || op == 0x18 {
					let z = self.c64(0);
					self.set(d + 1, z);
				}
			}
			0x1a..=0x2d => {
				let (base, wide) = match op {
					0x1a..=0x1d => (0x1a, false),
					0x1e..=0x21 => (0x1e, true),
					0x22..=0x25 => (0x22, false),
					0x26..=0x29 => (0x26, true),
					_ => (0x2a, false),
				};
				let x = self.loc((op - base) as usize);
				self.set(d, x);
				if wide {
					let z = self.c64(0);
					self.set(d + 1, z);
				}
			}
			0x2e..=0x35 => {
				use crate::heap::*;
				let arr = self.get(d - 2);
				let idx = self.geti(d - 1);
				let (kind, size, ty, ext): (u8, i64, cranelift_codegen::ir::Type, u8) = match op {
					0x2e => (BODY_INT, 4, I32, 0),
					0x2f => (BODY_LONG, 8, I64, 0),
					0x30 => (BODY_FLOAT, 4, I32, 0),
					0x31 => (BODY_DOUBLE, 8, I64, 0),
					0x32 => (BODY_REF, 4, I32, 0),
					0x33 => (BODY_BYTE, 1, I32, 1),
					0x34 => (BODY_CHAR, 2, I32, 2),
					_ => (BODY_SHORT, 2, I32, 3),
				};
				let join = self.b.create_block();
				self.b.append_block_param(join, I64);
				let slow = self.b.create_block();
				let data = self.guard(arr, kind, idx, slow);
				let i64x = self.b.ins().uextend(I64, idx);
				let off = self.b.ins().imul_imm(i64x, size);
				let p = self.b.ins().iadd(data, off);
				let raw = match ext {
					1 => self.b.ins().sload8(I32, MemFlagsData::trusted(), p, 0),
					2 => self.b.ins().uload16(I32, MemFlagsData::trusted(), p, 0),
					3 => self.b.ins().sload16(I32, MemFlagsData::trusted(), p, 0),
					_ => self.b.ins().load(ty, MemFlagsData::trusted(), p, 0),
				};
				let v = if ty == I32 { self.b.ins().uextend(I64, raw) } else { raw };
				self.b.ins().jump(join, &[v.into()]);
				self.b.switch_to_block(slow);
				self.helper(h_aload as *const u8, &[arr, idx], d);
				let v = self.ret_val();
				self.b.ins().jump(join, &[v.into()]);
				self.b.switch_to_block(join);
				let v = self.b.block_params(join)[0];
				if op == 0x2f || op == 0x31 {
					self.setw(d - 2, v);
				} else {
					self.set(d - 2, v);
				}
			}
			0x36..=0x3a => {
				let i = c[pc + 1] as usize;
				let wide = op == 0x37 || op == 0x39;
				let x = self.get(d - if wide { 2 } else { 1 });
				self.set_loc(i, x);
				if wide {
					let z = self.c64(0);
					self.set_loc(i + 1, z);
				}
			}
			0x3b..=0x4e => {
				let (base, wide) = match op {
					0x3b..=0x3e => (0x3b, false),
					0x3f..=0x42 => (0x3f, true),
					0x43..=0x46 => (0x43, false),
					0x47..=0x4a => (0x47, true),
					_ => (0x4b, false),
				};
				let i = (op - base) as usize;
				let x = self.get(d - if wide { 2 } else { 1 });
				self.set_loc(i, x);
				if wide {
					let z = self.c64(0);
					self.set_loc(i + 1, z);
				}
			}
			0x4f..=0x56 => {
				use crate::heap::*;
				let wide = op == 0x50 || op == 0x52;
				let n = if wide { 4 } else { 3 };
				let arr = self.get(d - n);
				let idx = self.geti(d - n + 1);
				let val = self.get(d - n + 2);
				let (kind, size, sty): (u8, i64, u8) = match op {
					0x4f => (BODY_INT, 4, 4),
					0x50 => (BODY_LONG, 8, 8),
					0x51 => (BODY_FLOAT, 4, 4),
					0x52 => (BODY_DOUBLE, 8, 8),
					0x53 => (BODY_REF, 4, 4),
					0x54 => (BODY_BYTE, 1, 1),
					0x55 => (BODY_CHAR, 2, 2),
					_ => (BODY_SHORT, 2, 2),
				};
				let join = self.b.create_block();
				let slow = self.b.create_block();
				let data = self.guard(arr, kind, idx, slow);
				let i64x = self.b.ins().uextend(I64, idx);
				let off = self.b.ins().imul_imm(i64x, size);
				let p = self.b.ins().iadd(data, off);
				match sty {
					1 => {
						self.b.ins().istore8(MemFlagsData::trusted(), val, p, 0);
					}
					2 => {
						self.b.ins().istore16(MemFlagsData::trusted(), val, p, 0);
					}
					4 => {
						self.b.ins().istore32(MemFlagsData::trusted(), val, p, 0);
					}
					_ => {
						self.b.ins().store(MemFlagsData::trusted(), val, p, 0);
					}
				}
				self.b.ins().jump(join, &[]);
				self.b.switch_to_block(slow);
				self.helper(h_astore as *const u8, &[arr, idx, val], d);
				self.b.ins().jump(join, &[]);
				self.b.switch_to_block(join);
			}
			0x57 | 0x58 => {}
			0x59 => {
				let x = self.get(d - 1);
				self.set(d, x);
			}
			0x5a => {
				let (v1, v2) = (self.get(d - 1), self.get(d - 2));
				self.set(d - 2, v1);
				self.set(d - 1, v2);
				self.set(d, v1);
			}
			0x5b => {
				let (v1, v2, v3) = (self.get(d - 1), self.get(d - 2), self.get(d - 3));
				self.set(d - 3, v1);
				self.set(d - 2, v3);
				self.set(d - 1, v2);
				self.set(d, v1);
			}
			0x5c => {
				let (v1, v2) = (self.get(d - 1), self.get(d - 2));
				self.set(d, v2);
				self.set(d + 1, v1);
			}
			0x5d => {
				let (v1, v2, v3) = (self.get(d - 1), self.get(d - 2), self.get(d - 3));
				self.set(d - 3, v2);
				self.set(d - 2, v1);
				self.set(d - 1, v3);
				self.set(d, v2);
				self.set(d + 1, v1);
			}
			0x5e => {
				let (v1, v2, v3, v4) = (self.get(d - 1), self.get(d - 2), self.get(d - 3), self.get(d - 4));
				self.set(d - 4, v2);
				self.set(d - 3, v1);
				self.set(d - 2, v4);
				self.set(d - 1, v3);
				self.set(d, v2);
				self.set(d + 1, v1);
			}
			0x5f => {
				let (v1, v2) = (self.get(d - 1), self.get(d - 2));
				self.set(d - 1, v2);
				self.set(d - 2, v1);
			}
			0x60 | 0x64 | 0x68 | 0x7e | 0x80 | 0x82 | 0x78 | 0x7a | 0x7c => {
				let a = self.geti(d - 2);
				let bv = self.geti(d - 1);
				let r = match op {
					0x60 => self.b.ins().iadd(a, bv),
					0x64 => self.b.ins().isub(a, bv),
					0x68 => self.b.ins().imul(a, bv),
					0x7e => self.b.ins().band(a, bv),
					0x80 => self.b.ins().bor(a, bv),
					0x82 => self.b.ins().bxor(a, bv),
					// Cranelift masks shift amounts by the type width, as Java does
					0x78 => self.b.ins().ishl(a, bv),
					0x7a => self.b.ins().sshr(a, bv),
					_ => self.b.ins().ushr(a, bv),
				};
				self.seti(d - 2, r);
			}
			0x61 | 0x65 | 0x69 | 0x7f | 0x81 | 0x83 => {
				let a = self.get(d - 4);
				let bv = self.get(d - 2);
				let r = match op {
					0x61 => self.b.ins().iadd(a, bv),
					0x65 => self.b.ins().isub(a, bv),
					0x69 => self.b.ins().imul(a, bv),
					0x7f => self.b.ins().band(a, bv),
					0x81 => self.b.ins().bor(a, bv),
					_ => self.b.ins().bxor(a, bv),
				};
				self.setw(d - 4, r);
			}
			0x79 | 0x7b | 0x7d => {
				let a = self.get(d - 3);
				let s32 = self.geti(d - 1);
				let s = self.b.ins().uextend(I64, s32);
				let r = match op {
					0x79 => self.b.ins().ishl(a, s),
					0x7b => self.b.ins().sshr(a, s),
					_ => self.b.ins().ushr(a, s),
				};
				self.setw(d - 3, r);
			}
			0x6c | 0x70 => self.idivrem(d, op == 0x70, false, d),
			0x6d | 0x71 => self.idivrem(d, op == 0x71, true, d),
			0x62 | 0x66 | 0x6a | 0x6e => {
				let a = self.getf(d - 2);
				let bv = self.getf(d - 1);
				let r = match op {
					0x62 => self.b.ins().fadd(a, bv),
					0x66 => self.b.ins().fsub(a, bv),
					0x6a => self.b.ins().fmul(a, bv),
					_ => self.b.ins().fdiv(a, bv),
				};
				self.setf(d - 2, r);
			}
			0x63 | 0x67 | 0x6b | 0x6f => {
				let a = self.getd(d - 4);
				let bv = self.getd(d - 2);
				let r = match op {
					0x63 => self.b.ins().fadd(a, bv),
					0x67 => self.b.ins().fsub(a, bv),
					0x6b => self.b.ins().fmul(a, bv),
					_ => self.b.ins().fdiv(a, bv),
				};
				self.setd(d - 4, r);
				let z = self.c64(0);
				self.set(d - 3, z);
			}
			0x72 => {
				let a = self.getf(d - 2);
				let bv = self.getf(d - 1);
				let r = self.float_call(h_frem as *const u8, a, bv, F32);
				self.setf(d - 2, r);
			}
			0x73 => {
				let a = self.getd(d - 4);
				let bv = self.getd(d - 2);
				let r = self.float_call(h_drem as *const u8, a, bv, F64);
				self.setd(d - 4, r);
				let z = self.c64(0);
				self.set(d - 3, z);
			}
			0x74 => {
				let a = self.geti(d - 1);
				let r = self.b.ins().ineg(a);
				self.seti(d - 1, r);
			}
			0x75 => {
				let a = self.get(d - 2);
				let r = self.b.ins().ineg(a);
				self.setw(d - 2, r);
			}
			0x76 => {
				let a = self.getf(d - 1);
				let r = self.b.ins().fneg(a);
				self.setf(d - 1, r);
			}
			0x77 => {
				let a = self.getd(d - 2);
				let r = self.b.ins().fneg(a);
				self.setd(d - 2, r);
			}
			0x84 => {
				let i = c[pc + 1] as usize;
				let k = c[pc + 2] as i8 as i64;
				let x = self.loc(i);
				let x32 = self.b.ins().ireduce(I32, x);
				let y = self.b.ins().iadd_imm(x32, k);
				let w = self.b.ins().uextend(I64, y);
				self.set_loc(i, w);
			}
			0x85 => {
				let a = self.geti(d - 1);
				let r = self.b.ins().sextend(I64, a);
				self.setw(d - 1, r);
			}
			0x86 => {
				let a = self.geti(d - 1);
				let r = self.b.ins().fcvt_from_sint(F32, a);
				self.setf(d - 1, r);
			}
			0x87 => {
				let a = self.geti(d - 1);
				let r = self.b.ins().fcvt_from_sint(F64, a);
				self.setd(d - 1, r);
				let z = self.c64(0);
				self.set(d, z);
			}
			0x88 => {
				let a = self.get(d - 2);
				let r = self.b.ins().ireduce(I32, a);
				self.seti(d - 2, r);
			}
			0x89 => {
				let a = self.get(d - 2);
				let r = self.b.ins().fcvt_from_sint(F32, a);
				self.setf(d - 2, r);
			}
			0x8a => {
				let a = self.get(d - 2);
				let r = self.b.ins().fcvt_from_sint(F64, a);
				self.setd(d - 2, r);
			}
			// fcvt_to_sint_sat saturates and maps NaN to 0, exactly the JVM conversion rules
			0x8b => {
				let a = self.getf(d - 1);
				let r = self.b.ins().fcvt_to_sint_sat(I32, a);
				self.seti(d - 1, r);
			}
			0x8c => {
				let a = self.getf(d - 1);
				let r = self.b.ins().fcvt_to_sint_sat(I64, a);
				self.setw(d - 1, r);
			}
			0x8d => {
				let a = self.getf(d - 1);
				let r = self.b.ins().fpromote(F64, a);
				self.setd(d - 1, r);
				let z = self.c64(0);
				self.set(d, z);
			}
			0x8e => {
				let a = self.getd(d - 2);
				let r = self.b.ins().fcvt_to_sint_sat(I32, a);
				self.seti(d - 2, r);
			}
			0x8f => {
				let a = self.getd(d - 2);
				let r = self.b.ins().fcvt_to_sint_sat(I64, a);
				self.setw(d - 2, r);
			}
			0x90 => {
				let a = self.getd(d - 2);
				let r = self.b.ins().fdemote(F32, a);
				self.setf(d - 2, r);
			}
			0x91 => {
				let a = self.geti(d - 1);
				let n = self.b.ins().ireduce(I8, a);
				let r = self.b.ins().sextend(I32, n);
				self.seti(d - 1, r);
			}
			0x92 => {
				let a = self.geti(d - 1);
				let r = self.b.ins().band_imm(a, 0xffff);
				self.seti(d - 1, r);
			}
			0x93 => {
				let a = self.geti(d - 1);
				let n = self.b.ins().ireduce(cranelift_codegen::ir::types::I16, a);
				let r = self.b.ins().sextend(I32, n);
				self.seti(d - 1, r);
			}
			0x94 => {
				let a = self.get(d - 4);
				let bv = self.get(d - 2);
				let gt = self.b.ins().icmp(IntCC::SignedGreaterThan, a, bv);
				let lt = self.b.ins().icmp(IntCC::SignedLessThan, a, bv);
				let one = self.c32(1);
				let m1 = self.c32(-1);
				let zero = self.c32(0);
				let r = self.b.ins().select(lt, m1, zero);
				let r = self.b.ins().select(gt, one, r);
				self.seti(d - 4, r);
			}
			0x95 | 0x96 => {
				let a = self.getf(d - 2);
				let bv = self.getf(d - 1);
				let r = self.fcmp(a, bv, if op == 0x95 { -1 } else { 1 });
				self.seti(d - 2, r);
			}
			0x97 | 0x98 => {
				let a = self.getd(d - 4);
				let bv = self.getd(d - 2);
				let r = self.fcmp(a, bv, if op == 0x97 { -1 } else { 1 });
				self.seti(d - 4, r);
			}
			0x99..=0x9e => {
				let a = self.geti(d - 1);
				let cc = [IntCC::Equal, IntCC::NotEqual, IntCC::SignedLessThan, IntCC::SignedGreaterThanOrEqual, IntCC::SignedGreaterThan, IntCC::SignedLessThanOrEqual][(op - 0x99) as usize];
				let cond = self.b.ins().icmp_imm(cc, a, 0);
				self.cond_branch(cond, pc, rd_i2(c, pc + 1) as isize, next);
				return Some(true);
			}
			0x9f..=0xa4 => {
				let a = self.geti(d - 2);
				let bv = self.geti(d - 1);
				let cc = [IntCC::Equal, IntCC::NotEqual, IntCC::SignedLessThan, IntCC::SignedGreaterThanOrEqual, IntCC::SignedGreaterThan, IntCC::SignedLessThanOrEqual][(op - 0x9f) as usize];
				let cond = self.b.ins().icmp(cc, a, bv);
				self.cond_branch(cond, pc, rd_i2(c, pc + 1) as isize, next);
				return Some(true);
			}
			0xa5 | 0xa6 => {
				let a = self.geti(d - 2);
				let bv = self.geti(d - 1);
				let cond = self.b.ins().icmp(if op == 0xa5 { IntCC::Equal } else { IntCC::NotEqual }, a, bv);
				self.cond_branch(cond, pc, rd_i2(c, pc + 1) as isize, next);
				return Some(true);
			}
			0xc6 | 0xc7 => {
				let a = self.geti(d - 1);
				let cond = self.b.ins().icmp_imm(if op == 0xc6 { IntCC::Equal } else { IntCC::NotEqual }, a, 0);
				self.cond_branch(cond, pc, rd_i2(c, pc + 1) as isize, next);
				return Some(true);
			}
			0xa7 => {
				let t = self.target(pc, rd_i2(c, pc + 1) as isize);
				self.b.ins().jump(t, &[]);
				return Some(true);
			}
			0xc8 => {
				let t = self.target(pc, rd_i4(c, pc + 1) as isize);
				self.b.ins().jump(t, &[]);
				return Some(true);
			}
			0xaa => {
				let p = (pc + 4) & !3;
				let (lo, hi) = (rd_i4(c, p + 4), rd_i4(c, p + 8));
				let def = self.target(pc, rd_i4(c, p) as isize);
				let key = self.geti(d - 1);
				let idx = self.b.ins().iadd_imm(key, -(lo as i64));
				let n = (hi as i64 - lo as i64 + 1).max(0) as usize;
				let mut table = Vec::with_capacity(n);
				for k in 0..n {
					let t = self.target(pc, rd_i4(c, p + 12 + k * 4) as isize);
					table.push(self.b.func.dfg.block_call(t, &[]));
				}
				let defc = self.b.func.dfg.block_call(def, &[]);
				let jt = self.b.create_jump_table(JumpTableData::new(defc, &table));
				self.b.ins().br_table(idx, jt);
				return Some(true);
			}
			0xab => {
				let p = (pc + 4) & !3;
				let n = rd_i4(c, p + 4).max(0) as usize;
				let def = self.target(pc, rd_i4(c, p) as isize);
				let key = self.geti(d - 1);
				for k in 0..n {
					let m = rd_i4(c, p + 8 + k * 8);
					let t = self.target(pc, rd_i4(c, p + 12 + k * 8) as isize);
					let cond = self.b.ins().icmp_imm(IntCC::Equal, key, m as i64);
					let nb = self.b.create_block();
					self.b.ins().brif(cond, t, &[], nb, &[]);
					self.b.switch_to_block(nb);
				}
				self.b.ins().jump(def, &[]);
				return Some(true);
			}
			0xac | 0xae | 0xb0 => {
				let v = self.get(d - 1);
				self.ret(Some(v));
				return Some(true);
			}
			0xad | 0xaf => {
				let v = self.get(d - 2);
				self.ret(Some(v));
				return Some(true);
			}
			0xb1 => {
				let z = self.c64(0);
				self.ret(Some(z));
				return Some(true);
			}
			0xb2 => {
				let ci = self.c32(cid);
				let ii = self.c32(rd_u2(c, pc + 1) as i64);
				self.helper(h_getstatic as *const u8, &[ci, ii], d);
				let v = self.ret_val();
				self.set(d, v);
				let wide = self.field_wide(pc);
				if wide {
					let z = self.c64(0);
					self.set(d + 1, z);
				}
			}
			0xb3 => {
				let wide = self.field_wide(pc);
				let v = self.get(d - if wide { 2 } else { 1 });
				let ci = self.c32(cid);
				let ii = self.c32(rd_u2(c, pc + 1) as i64);
				self.helper(h_putstatic as *const u8, &[ci, ii, v], d);
			}
			0xb4 => {
				let obj = self.get(d - 1);
				let wide = self.field_wide(pc);
				let join = self.b.create_block();
				self.b.append_block_param(join, I64);
				let slow = self.b.create_block();
				if let Some(Some(slot)) = self.fslots.get(&pc).copied() {
					let sl = self.c32(slot as i64);
					let data = self.guard(obj, crate::heap::BODY_FIELDS, sl, slow);
					let v = self.b.ins().load(I64, MemFlagsData::trusted(), data, (slot as i32) * 8);
					self.b.ins().jump(join, &[v.into()]);
				} else {
					self.b.ins().jump(slow, &[]);
				}
				self.b.switch_to_block(slow);
				let ci = self.c32(cid);
				let ii = self.c32(rd_u2(c, pc + 1) as i64);
				self.helper(h_getfield as *const u8, &[ci, ii, obj], d);
				let v = self.ret_val();
				self.b.ins().jump(join, &[v.into()]);
				self.b.switch_to_block(join);
				let v = self.b.block_params(join)[0];
				self.set(d - 1, v);
				if wide {
					let z = self.c64(0);
					self.set(d, z);
				}
			}
			0xb5 => {
				let wide = self.field_wide(pc);
				let n = if wide { 3 } else { 2 };
				let obj = self.get(d - n);
				let v = self.get(d - n + 1);
				let join = self.b.create_block();
				let slow = self.b.create_block();
				if let Some(Some(slot)) = self.fslots.get(&pc).copied() {
					let sl = self.c32(slot as i64);
					let data = self.guard(obj, crate::heap::BODY_FIELDS, sl, slow);
					self.b.ins().store(MemFlagsData::trusted(), v, data, (slot as i32) * 8);
					self.b.ins().jump(join, &[]);
				} else {
					self.b.ins().jump(slow, &[]);
				}
				self.b.switch_to_block(slow);
				let ci = self.c32(cid);
				let ii = self.c32(rd_u2(c, pc + 1) as i64);
				self.helper(h_putfield as *const u8, &[ci, ii, obj, v], d);
				self.b.ins().jump(join, &[]);
				self.b.switch_to_block(join);
			}
			0xb6..=0xb9 => {
				let (pslots, rslots) = self.invoke_shape(pc)?;
				let has_recv = op != 0xb8;
				let nargs = pslots + has_recv as usize;
				let cbase_slot = self.mi.ops_base + d - nargs;
				// absolute slot index of cbase = (base pointer offset) / 8 + cbase_slot, computed at run time
				let base_idx = self.slot_index_of_base();
				let cb = self.b.ins().iadd_imm(base_idx, cbase_slot as i64);
				if let Some(&k) = self.intrinsics.get(&pc) {
					// stack slots: the arguments start at d - nargs; results go there
					let at = d - nargs;
					match k {
						"init" => {
							// the receiver is non-null here (invokespecial on a fresh object or this)
						}
						"imin" | "imax" => {
							let a = self.geti(at);
							let bv = self.geti(at + 1);
							let r = if k == "imin" { self.b.ins().smin(a, bv) } else { self.b.ins().smax(a, bv) };
							self.seti(at, r);
						}
						"dmin" | "dmax" => {
							let a = self.getd(at);
							let bv = self.getd(at + 2);
							// fmin/fmax return NaN for a NaN operand and order -0 below +0, as Java does
							let r = if k == "dmin" { self.b.ins().fmin(a, bv) } else { self.b.ins().fmax(a, bv) };
							self.setd(at, r);
							let z = self.c64(0);
							self.set(at + 1, z);
						}
						"fmin" | "fmax" => {
							let a = self.getf(at);
							let bv = self.getf(at + 1);
							let r = if k == "fmin" { self.b.ins().fmin(a, bv) } else { self.b.ins().fmax(a, bv) };
							self.setf(at, r);
						}
						"iabs" => {
							let a = self.geti(at);
							let r = self.b.ins().iabs(a);
							self.seti(at, r);
						}
						"fabs" => {
							let a = self.getf(at);
							let r = self.b.ins().fabs(a);
							self.setf(at, r);
						}
						"dabs" | "dsqrt" => {
							let a = self.getd(at);
							let r = if k == "dabs" { self.b.ins().fabs(a) } else { self.b.ins().sqrt(a) };
							self.setd(at, r);
						}
						// raw bit reinterpretation: the slot already holds the bits
						_ => {}
					}
					return Some(false);
				}
				if let Some(&m) = self.direct.get(&pc) {
					let mi = self.c32(m as i64);
					let rv = self.c32(has_recv as i64);
					self.helper(h_call_direct as *const u8, &[mi, cb, rv], d);
				} else {
					let ci = self.c32(cid);
					let ii = self.c32(rd_u2(c, pc + 1) as i64);
					let opk = self.c32(match op {
						0xb8 => 0,
						0xb7 => 1,
						_ => 2,
					});
					self.helper(h_invoke as *const u8, &[ci, ii, opk, cb], d);
				}
				if rslots > 0 {
					let v = self.ret_val();
					if rslots == 2 {
						self.setw(d - nargs, v);
					} else {
						self.set(d - nargs, v);
					}
				}
			}
			0xbb => {
				let ci = self.c32(cid);
				let ii = self.c32(rd_u2(c, pc + 1) as i64);
				self.helper(h_new as *const u8, &[ci, ii], d);
				let v = self.ret_val();
				self.set(d, v);
			}
			0xbc => {
				let n = self.geti(d - 1);
				let at = self.c32(c[pc + 1] as i64);
				self.helper(h_newarray as *const u8, &[at, n], d);
				let v = self.ret_val();
				self.set(d - 1, v);
			}
			0xbd => {
				let n = self.geti(d - 1);
				let ci = self.c32(cid);
				let ii = self.c32(rd_u2(c, pc + 1) as i64);
				self.helper(h_anewarray as *const u8, &[ci, ii, n], d);
				let v = self.ret_val();
				self.set(d - 1, v);
			}
			0xbe => {
				let a = self.get(d - 1);
				let join = self.b.create_block();
				self.b.append_block_param(join, I64);
				let slow = self.b.create_block();
				let chk = self.b.create_block();
				let fast = self.b.create_block();
				self.b.ins().brif(a, chk, &[], slow, &[]);
				self.b.switch_to_block(chk);
				let (_, len, k) = self.obj_view(a);
				// array kinds are 1..=8; fields 0 and free 255 take the slow path
				let km = self.b.ins().iadd_imm(k, -1);
				let isarr = self.b.ins().icmp_imm(IntCC::UnsignedLessThan, km, 8);
				self.b.ins().brif(isarr, fast, &[], slow, &[]);
				self.b.switch_to_block(fast);
				let l64 = self.b.ins().uextend(I64, len);
				self.b.ins().jump(join, &[l64.into()]);
				self.b.switch_to_block(slow);
				self.helper(h_alen as *const u8, &[a], d);
				let v = self.ret_val();
				self.b.ins().jump(join, &[v.into()]);
				self.b.switch_to_block(join);
				let v = self.b.block_params(join)[0];
				self.set(d - 1, v);
			}
			0xbf => {
				let a = self.get(d - 1);
				let k = self.c32(0);
				self.helper(h_throw as *const u8, &[a, k], d);
				let one = self.c32(1);
				self.b.ins().return_(&[one]);
				return Some(true);
			}
			0xc0 | 0xc1 => {
				let a = self.get(d - 1);
				let ci = self.c32(cid);
				let ii = self.c32(rd_u2(c, pc + 1) as i64);
				let cast = self.c32((op == 0xc0) as i64);
				self.helper(h_typecheck as *const u8, &[ci, ii, a, cast], d);
				if op == 0xc1 {
					let v = self.ret_val();
					self.set(d - 1, v);
				}
			}
			0xc2 | 0xc3 => {}
			_ => return None,
		}
		Some(false)
	}

	// the slot stack index that basep points at: (basep - stack start) / 8, stored by run() in jit_base
	fn slot_index_of_base(&mut self) -> CV {
		let off = std::mem::offset_of!(Vm, jit_base) as i32;
		self.b.ins().load(I64, MemFlagsData::trusted(), self.vmp, off)
	}

	fn field_wide(&self, pc: usize) -> bool {
		self.mi_field_wide.get(&pc).copied().unwrap_or(false)
	}

	fn invoke_shape(&self, pc: usize) -> Option<(usize, usize)> {
		self.mi_invoke.get(&pc).copied()
	}
}

pub fn run(vm: &mut Vm, mid: MethodId, code: &JitCode, base: usize) -> JResult<u64> {
	let (max_locals, max_stack, arg_slots) = {
		let m = &vm.methods[mid.0 as usize];
		let c = m.code.as_ref().unwrap();
		(c.max_locals as usize, c.max_stack as usize, m.arg_slots)
	};
	let ops_base = base + max_locals.max(arg_slots);
	let frame_end = ops_base + max_stack + 4;
	if frame_end >= vm.stack_len() || vm.frames.len() > vm.st.max_depth {
		return Err(vm.throwable("java/lang/StackOverflowError", None));
	}
	let saved_sp = vm.sp;
	let saved_base = vm.jit_base;
	vm.sp = frame_end;
	vm.jit_base = base as u64;
	// SAFETY: base + frame size is inside the slot stack (checked above)
	let basep = unsafe { vm.stack_ptr().add(base) };
	let f = *code.0;
	// SAFETY: f was compiled for this method with the (vm, locals) signature
	let st = unsafe { f(vm as *mut Vm, basep) };
	vm.sp = saved_sp;
	vm.jit_base = saved_base;
	if st == 0 {
		Ok(vm.jit_ret)
	} else {
		Err(vm.jit_throw.take().unwrap_or_else(|| Throw::Fatal("JIT helper reported a throw without one".into())))
	}
}
