// Turns a method's CIL into typed instructions for the interpreter. A single forward pass
// infers the evaluation stack kinds at every instruction (ECMA-335 III.1.7.5 guarantees this
// works), which picks int32, int64 or float variants of arithmetic, comparisons and
// conversions up front and resolves every token in the closed generic context of the
// method. One instruction per IL instruction, as in src/nt/clr/compiler.ts, so the
// instruction counters of both engines agree.

use rustc_hash::FxHashMap;

use crate::metadata::table as tb;
use crate::metadata::{col, eh, read_locals_sig, read_method_sig, token_rid, token_table, MethodSig, TypeSig};
use crate::numeric::*;
use crate::opcodes::{decode_il, Decoded, Imm};
use crate::runtime::{Ctx, Runtime};
use crate::types::*;
use crate::value::*;

// store coercions
pub const C_NONE: u8 = 0;
pub const C_I1: u8 = 1;
pub const C_U1: u8 = 2;
pub const C_I2: u8 = 3;
pub const C_U2: u8 = 4;
pub const C_I4: u8 = 5;
pub const C_R4: u8 = 6;
pub const C_VT: u8 = 7;

// ldind / stind element codes
pub mod ind {
	pub const I1: u8 = 0;
	pub const U1: u8 = 1;
	pub const I2: u8 = 2;
	pub const U2: u8 = 3;
	pub const I4: u8 = 4;
	pub const U4: u8 = 5;
	pub const I8: u8 = 6;
	pub const I: u8 = 7;
	pub const R4: u8 = 8;
	pub const R8: u8 = 9;
	pub const REF: u8 = 10;
}

#[derive(Clone, Debug)]
pub struct CompileErr {
	// type name when the failure was a managed exception (TypeLoadException, ...)
	pub ty: Option<String>,
	pub msg: String,
}

#[derive(Clone, Copy, Debug)]
pub enum TokKind {
	Type(TypeId),
	Field(FieldId),
	Method(MethodId),
}

#[derive(Clone, Debug)]
pub enum Op {
	Nop,
	LdArg(u16),
	LdArgA(u16),
	StArg(u16, u8),
	LdLoc(u16),
	LdLocA(u16),
	StLoc(u16, u8),
	LdNull,
	LdcI4(i32),
	LdcI8(i64),
	LdcR(f64),
	LdStr(ObjId),
	Dup,
	Pop,
	Call { m: MethodId, n: u16, ret: bool },
	CallVirt { m: MethodId, n: u16, ret: bool, constrained: Option<TypeId> },
	NewObj { m: MethodId, n: u16 },
	CallI { n: u16, ret: bool },
	Ret { has: bool, coerce: u8 },
	Br(u32),
	BrFalse(u32),
	BrTrue(u32),
	BCmp { target: u32, cmp: u8, kind: u8 },
	Switch(Box<[u32]>),
	LdInd(u8),
	StInd(u8),
	Bin { op: u8, kind: u8 },
	Un { op: u8, kind: u8 },
	Conv { target: u8, src: u8, flags: u8 },
	Cmp { cmp: u8, kind: u8 },
	LdFld(u32),
	LdFldA(u32),
	StFld(u32, u8),
	LdSFld { f: FieldId, pop: bool },
	LdSFldA { f: FieldId, pop: bool },
	StSFld { f: FieldId, coerce: u8, pop: bool },
	Box(TypeId),
	Unbox(TypeId),
	UnboxAny(TypeId),
	CastClass(TypeId),
	IsInst(TypeId),
	NewArr(TypeId),
	LdLen,
	LdElem,
	LdElemA,
	StElem(u8),
	Throw,
	Rethrow(i32),
	Leave { target: u32, fin: Box<[u16]> },
	EndFinally,
	EndFilter,
	LdToken(TokKind),
	LdFtn(MethodId),
	LdVirtFtn(MethodId),
	InitObj(TypeId),
	LdObj(TypeId),
	StObj(TypeId, u8),
	CpObj,
	SizeOf(i32),
	CkFinite,
	LocAlloc,
	Error(Box<CompileErr>),
}

#[derive(Clone, Debug)]
pub struct CClause {
	pub kind: u32,
	pub try_start: u32,
	pub try_end: u32,
	pub h_start: u32,
	pub h_end: u32,
	pub filter_start: i32,
	pub catch_type: Option<TypeId>,
	pub idx: u16,
}

pub struct CompiledBody {
	pub ops: Vec<Op>,
	pub il: Vec<u32>,
	pub clauses: Vec<CClause>,
	pub local_types: Vec<TypeId>,
	pub local_template: Vec<Value>,
	pub struct_locals: Vec<u16>,
	pub arg_coerce: Vec<u8>,
	pub nargs: u16,
}

pub fn kind_of(rt: &Runtime, t: TypeId) -> u8 {
	let td = rt.t(t);
	let p = td.prim.or_else(|| if td.kind == TypeKind::Enum { Some(td.enum_underlying.and_then(|u| rt.t(u).prim).unwrap_or(Prim::I4)) } else { None });
	if let Some(p) = p {
		return match p {
			Prim::I8 | Prim::U8 => K_I8,
			Prim::R4 | Prim::R8 => K_F,
			_ => K_I4,
		};
	}
	match td.kind {
		TypeKind::ByRef => K_REF,
		TypeKind::Ptr => K_I4,
		TypeKind::ValueType => K_VT,
		_ => K_O,
	}
}

pub fn coerce_code(rt: &Runtime, t: TypeId) -> u8 {
	let td = rt.t(t);
	let p = td.prim.or_else(|| if td.kind == TypeKind::Enum { Some(td.enum_underlying.and_then(|u| rt.t(u).prim).unwrap_or(Prim::I4)) } else { None });
	match p {
		Some(Prim::I1) => C_I1,
		Some(Prim::U1 | Prim::Bool) => C_U1,
		Some(Prim::I2) => C_I2,
		Some(Prim::U2 | Prim::Char) => C_U2,
		Some(Prim::I4 | Prim::U4 | Prim::I | Prim::U) => C_I4,
		Some(Prim::R4) => C_R4,
		// 64-bit and double primitives need no store conversion (the TS engine marks them as
		// value types and clones nothing; the result is the same)
		Some(_) => C_NONE,
		_ => {
			if td.kind == TypeKind::ValueType {
				C_VT
			} else {
				C_NONE
			}
		}
	}
}

#[inline(always)]
pub fn coerce(rt: &mut Runtime, c: u8, v: Value) -> Value {
	match c {
		C_NONE => v,
		C_VT => rt.copy_val(v),
		_ => match v {
			Value::I4(x) => match c {
				C_I1 => Value::I4(x as i8 as i32),
				C_U1 => Value::I4(x & 0xff),
				C_I2 => Value::I4(x as i16 as i32),
				C_U2 => Value::I4(x & 0xffff),
				C_I4 => v,
				_ => Value::F(x as f32 as f64),
			},
			Value::F(x) => match c {
				C_R4 => Value::F(x as f32 as f64),
				_ => coerce(rt, c, Value::I4(js_to_int32(x))),
			},
			_ => v,
		},
	}
}

fn branch_cmp(name: &str) -> Option<u8> {
	let k = name.strip_suffix(".s").unwrap_or(name);
	Some(match k {
		"beq" => cmpk::EQ,
		"bge" => cmpk::GE,
		"bgt" => cmpk::GT,
		"ble" => cmpk::LE,
		"blt" => cmpk::LT,
		"bne.un" => cmpk::NE_UN,
		"bge.un" => cmpk::GE_UN,
		"bgt.un" => cmpk::GT_UN,
		"ble.un" => cmpk::LE_UN,
		"blt.un" => cmpk::LT_UN,
		_ => return None,
	})
}

fn bin_op(name: &str) -> Option<u8> {
	use bop::*;
	Some(match name {
		"add" => ADD,
		"sub" => SUB,
		"mul" => MUL,
		"div" => DIV,
		"div.un" => DIV_UN,
		"rem" => REM,
		"rem.un" => REM_UN,
		"and" => AND,
		"or" => OR,
		"xor" => XOR,
		"shl" => SHL,
		"shr" => SHR,
		"shr.un" => SHR_UN,
		"add.ovf" => ADD_OVF,
		"add.ovf.un" => ADD_OVF_UN,
		"mul.ovf" => MUL_OVF,
		"mul.ovf.un" => MUL_OVF_UN,
		"sub.ovf" => SUB_OVF,
		"sub.ovf.un" => SUB_OVF_UN,
		_ => return None,
	})
}

// name: (target, flags: 1 = overflow check, 2 = source unsigned)
fn conv_op(name: &str) -> Option<(u8, u8)> {
	use cv::*;
	Some(match name {
		"conv.i1" => (I1, 0),
		"conv.u1" => (U1, 0),
		"conv.i2" => (I2, 0),
		"conv.u2" => (U2, 0),
		"conv.i4" => (I4, 0),
		"conv.u4" => (U4, 0),
		"conv.i8" => (I8, 0),
		"conv.u8" => (U8, 0),
		"conv.r4" => (R4, 0),
		"conv.r8" => (R8, 0),
		"conv.i" => (I, 0),
		"conv.u" => (U, 0),
		"conv.r.un" => (R_UN, 2),
		"conv.ovf.i1" => (I1, 1),
		"conv.ovf.u1" => (U1, 1),
		"conv.ovf.i2" => (I2, 1),
		"conv.ovf.u2" => (U2, 1),
		"conv.ovf.i4" => (I4, 1),
		"conv.ovf.u4" => (U4, 1),
		"conv.ovf.i8" => (I8, 1),
		"conv.ovf.u8" => (U8, 1),
		"conv.ovf.i" => (I, 1),
		"conv.ovf.u" => (U, 1),
		"conv.ovf.i1.un" => (I1, 3),
		"conv.ovf.u1.un" => (U1, 3),
		"conv.ovf.i2.un" => (I2, 3),
		"conv.ovf.u2.un" => (U2, 3),
		"conv.ovf.i4.un" => (I4, 3),
		"conv.ovf.u4.un" => (U4, 3),
		"conv.ovf.i8.un" => (I8, 3),
		"conv.ovf.u8.un" => (U8, 3),
		"conv.ovf.i.un" => (I, 3),
		"conv.ovf.u.un" => (U, 3),
		_ => return None,
	})
}

fn conv_kind(target: u8) -> u8 {
	match target {
		cv::I8 | cv::U8 => K_I8,
		cv::R4 | cv::R8 | cv::R_UN => K_F,
		_ => K_I4,
	}
}

fn ldind(name: &str) -> Option<(u8, u8)> {
	Some(match name {
		"ldind.i1" => (ind::I1, K_I4),
		"ldind.u1" => (ind::U1, K_I4),
		"ldind.i2" => (ind::I2, K_I4),
		"ldind.u2" => (ind::U2, K_I4),
		"ldind.i4" => (ind::I4, K_I4),
		"ldind.u4" => (ind::U4, K_I4),
		"ldind.i8" => (ind::I8, K_I8),
		"ldind.i" => (ind::I, K_I4),
		"ldind.r4" => (ind::R4, K_F),
		"ldind.r8" => (ind::R8, K_F),
		"ldind.ref" => (ind::REF, K_O),
		_ => return None,
	})
}

fn stind(name: &str) -> Option<u8> {
	Some(match name {
		"stind.ref" => ind::REF,
		"stind.i1" => ind::I1,
		"stind.i2" => ind::I2,
		"stind.i4" => ind::I4,
		"stind.i8" => ind::I8,
		"stind.r4" => ind::R4,
		"stind.r8" => ind::R8,
		"stind.i" => ind::I,
		_ => return None,
	})
}

fn ldelem_kind(name: &str) -> Option<u8> {
	Some(match name {
		"ldelem.i1" | "ldelem.u1" | "ldelem.i2" | "ldelem.u2" | "ldelem.i4" | "ldelem.u4" | "ldelem.i" => K_I4,
		"ldelem.i8" => K_I8,
		"ldelem.r4" | "ldelem.r8" => K_F,
		"ldelem.ref" => K_O,
		_ => return None,
	})
}

fn stelem_coerce(name: &str) -> Option<u8> {
	Some(match name {
		"stelem.i" | "stelem.i4" => C_I4,
		"stelem.i1" => C_I1,
		"stelem.i2" => C_I2,
		"stelem.i8" | "stelem.r8" | "stelem.ref" => C_NONE,
		"stelem.r4" => C_R4,
		_ => return None,
	})
}

fn token_method_sig(rt: &Runtime, asm: u32, tok: u32) -> Option<MethodSig> {
	let md = rt.assemblies[asm as usize].md.as_ref()?;
	let rid = token_rid(tok);
	match token_table(tok) {
		tb::METHOD_DEF => read_method_sig(md.blob(md.get(tb::METHOD_DEF, rid, col::METHOD_SIG))).ok(),
		tb::MEMBER_REF => read_method_sig(md.blob(md.get(tb::MEMBER_REF, rid, col::MEMBERREF_SIG))).ok(),
		tb::METHOD_SPEC => token_method_sig(rt, asm, md.get(tb::METHOD_SPEC, rid, col::METHODSPEC_METHOD)),
		tb::STAND_ALONE_SIG => read_method_sig(md.blob(md.get(tb::STAND_ALONE_SIG, rid, col::STANDALONE_SIG))).ok(),
		_ => None,
	}
}

fn is_void(rt: &Runtime, t: TypeId) -> bool {
	rt.def_name(t) == "System.Void"
}

pub enum CompileFail {
	// becomes InvalidProgramException
	Invalid(String),
	Managed(Throw),
}

fn throw_err(rt: &mut Runtime, e: Throw) -> CompileErr {
	match e {
		Throw::Ex(o) => {
			let t = rt.type_of(Value::Obj(o)).unwrap_or(rt.wk.exception);
			let ty = rt.def_name(t);
			let msg = crate::objects::lossy(&rt.exception_message(o));
			CompileErr { ty: Some(ty), msg }
		}
		Throw::Exit(c) => CompileErr { ty: None, msg: format!("exit {c}") },
	}
}

struct Cx<'a> {
	m: MethodId,
	asm: u32,
	ctx: Ctx,
	arg_types: &'a [TypeId],
	local_types: &'a [TypeId],
	clauses: &'a [CClause],
	index_of: &'a [i32],
	entry: &'a mut FxHashMap<u32, Vec<u8>>,
}

impl Cx<'_> {
	fn idx(&self, off: u32) -> Result<u32, CompileErr> {
		match self.index_of.get(off as usize) {
			Some(&i) if i >= 0 => Ok(i as u32),
			_ => Err(CompileErr { ty: None, msg: format!("branch into the middle of an instruction at IL_{off:x}") }),
		}
	}

	fn record(&mut self, target: u32, st: &[u8]) {
		self.entry.entry(target).or_insert_with(|| st.to_vec());
	}
}

pub fn compile_method(rt: &mut Runtime, m: MethodId) -> Result<CompiledBody, CompileFail> {
	let decl = rt.m(m).decl;
	let fname = format!("{}.{}", rt.full_name(decl), rt.m(m).name);
	let Some(asm) = rt.t(decl).assembly.filter(|a| rt.assemblies[*a as usize].md.is_some()) else { return Err(CompileFail::Invalid(format!("{fname} has no IL body"))) };
	let md = rt.md(asm);
	let rva = md.get(tb::METHOD_DEF, rt.m(m).rid, col::METHOD_RVA);
	if rva == 0 {
		return Err(CompileFail::Invalid(format!("{fname} has no IL body")));
	}
	let body = md.method_body(rva).map_err(|e| CompileFail::Invalid(e.0))?;
	let ctx = rt.ctx_of(decl, Some(m));
	let decoded = decode_il(body.code).map_err(CompileFail::Invalid)?;
	let mut index_of = vec![-1i32; body.code.len() + 1];
	for (i, d) in decoded.iter().enumerate() {
		index_of[d.offset as usize] = i as i32;
	}
	index_of[body.code.len()] = decoded.len() as i32;
	let mut local_types = Vec::new();
	if body.local_var_sig_tok != 0 {
		let blob = md.blob(md.get(tb::STAND_ALONE_SIG, token_rid(body.local_var_sig_tok), col::STANDALONE_SIG));
		let sigs = read_locals_sig(blob).map_err(|e| CompileFail::Invalid(e.0))?;
		for s in &sigs {
			local_types.push(rt.resolve_sig(s, asm, &ctx).map_err(CompileFail::Managed)?);
		}
	}
	let mut arg_types = Vec::new();
	if rt.m(m).has_this {
		let tv = if rt.t(decl).is_value_type() { rt.byref_of(decl) } else { decl };
		arg_types.push(tv);
	}
	arg_types.extend(rt.method_param_types(m).map_err(CompileFail::Managed)?.iter().copied());
	let idx = |off: u32| -> Result<u32, CompileFail> {
		match index_of.get(off as usize) {
			Some(&i) if i >= 0 => Ok(i as u32),
			_ => Err(CompileFail::Invalid(format!("branch into the middle of an instruction at IL_{off:x} in {fname}"))),
		}
	};
	let mut clauses = Vec::new();
	for (i, c) in body.clauses.iter().enumerate() {
		let mut catch_type = None;
		if c.flags == eh::EXCEPTION && c.class_token != 0 {
			catch_type = Some(match rt.resolve_type_token(asm, c.class_token, &ctx, false) {
				Ok(t) => t,
				Err(_) => rt.wk.exception,
			});
		}
		clauses.push(CClause {
			kind: c.flags & 7,
			try_start: idx(c.try_offset)?,
			try_end: idx(c.try_offset + c.try_length)?,
			h_start: idx(c.handler_offset)?,
			h_end: idx(c.handler_offset + c.handler_length)?,
			filter_start: if c.flags == eh::FILTER { idx(c.filter_offset)? as i32 } else { -1 },
			catch_type,
			idx: i as u16,
		});
	}
	let mut entry: FxHashMap<u32, Vec<u8>> = FxHashMap::default();
	for c in &clauses {
		entry.insert(c.h_start, if c.kind == eh::EXCEPTION || c.kind == eh::FILTER { vec![K_O] } else { Vec::new() });
		if c.filter_start >= 0 {
			entry.insert(c.filter_start as u32, vec![K_O]);
		}
		entry.entry(c.try_start).or_default();
	}
	let mut ops = Vec::with_capacity(decoded.len());
	let mut il = Vec::with_capacity(decoded.len());
	let mut stack: Option<Vec<u8>> = Some(Vec::new());
	let mut constrained: Option<TypeId> = None;
	let mut cx = Cx { m, asm, ctx, arg_types: &arg_types, local_types: &local_types, clauses: &clauses, index_of: &index_of, entry: &mut entry };
	for (i, d) in decoded.iter().enumerate() {
		let mut st = match stack.take() {
			Some(s) => s,
			None => cx.entry.get(&(i as u32)).cloned().unwrap_or_default(),
		};
		let op = match compile_one(rt, &mut cx, d, i as u32, &mut st) {
			Ok(op) => op,
			Err(e) => {
				// unresolvable tokens become runtime errors so unreached code never blocks a method
				let sig = if d.info.operand == crate::opcodes::Operand::Tok { token_method_sig(rt, asm, d.tok()) } else { None };
				fixup_error_stack(d, sig.as_ref(), &mut st);
				Op::Error(Box::new(e))
			}
		};
		let name = d.info.name;
		let op = if name == "constrained." {
			constrained = rt.resolve_type_token(asm, d.tok(), &cx.ctx, false).ok();
			op
		} else if !matches!(name, "volatile." | "unaligned." | "tail." | "readonly." | "no.") {
			let op = match op {
				Op::CallVirt { m, n, ret, .. } if constrained.is_some() => Op::CallVirt { m, n, ret, constrained },
				o => o,
			};
			constrained = None;
			op
		} else {
			op
		};
		ops.push(op);
		il.push(d.offset);
		if !matches!(name, "br" | "br.s" | "ret" | "throw" | "rethrow" | "leave" | "leave.s" | "endfinally" | "endfilter" | "jmp") {
			stack = Some(st);
		}
	}
	let mut local_template = Vec::with_capacity(local_types.len());
	let mut struct_locals = Vec::new();
	for (i, &t) in local_types.iter().enumerate() {
		if rt.t(t).kind == TypeKind::ValueType && rt.t(t).prim.is_none() {
			local_template.push(Value::Null);
			struct_locals.push(i as u16);
		} else {
			local_template.push(rt.default_value(t));
		}
	}
	let arg_coerce = arg_types.iter().map(|&t| coerce_code(rt, t)).collect();
	Ok(CompiledBody { ops, il, clauses, local_types, local_template, struct_locals, arg_coerce, nargs: arg_types.len() as u16 })
}

fn fixup_error_stack(d: &Decoded, sig: Option<&MethodSig>, st: &mut Vec<u8>) {
	let name = d.info.name;
	if let (Some(sig), true) = (sig, matches!(name, "call" | "callvirt" | "newobj")) {
		let pop = sig.params.len() + if sig.has_this && name != "newobj" { 1 } else { 0 };
		st.truncate(st.len().saturating_sub(pop));
		if name == "newobj" || sig.ret != TypeSig::Prim(crate::metadata::et::VOID) {
			st.push(K_O);
		}
		return;
	}
	let pops = match name {
		"ldfld" | "ldflda" | "stsfld" | "box" | "unbox" | "unbox.any" | "castclass" | "isinst" | "newarr" | "initobj" | "ldobj" | "ldvirtftn" | "mkrefany" | "refanyval" => 1,
		"stfld" | "ldelema" | "ldelem" | "stobj" | "cpobj" => 2,
		"stelem" => 3,
		_ => 0,
	};
	let pushes = matches!(name, "ldfld" | "ldflda" | "ldsfld" | "ldsflda" | "box" | "unbox" | "unbox.any" | "castclass" | "isinst" | "newarr" | "ldelema" | "ldelem" | "ldtoken" | "ldftn" | "ldvirtftn" | "ldobj" | "sizeof" | "ldstr" | "mkrefany" | "refanyval");
	st.truncate(st.len().saturating_sub(pops));
	if pushes {
		st.push(K_O);
	}
}

fn cerr(msg: String) -> CompileErr {
	CompileErr { ty: None, msg }
}

fn compile_one(rt: &mut Runtime, cx: &mut Cx, d: &Decoded, i: u32, st: &mut Vec<u8>) -> Result<Op, CompileErr> {
	let name = d.info.name;
	macro_rules! pop {
		() => {
			st.pop().unwrap_or(K_O)
		};
	}
	macro_rules! tryr {
		($e:expr) => {
			match $e {
				Ok(v) => v,
				Err(t) => return Err(throw_err(rt, t)),
			}
		};
	}
	let fname = || format!("{}.{}", rt.full_name(rt.m(cx.m).decl), rt.m(cx.m).name);

	// ldarg / ldloc families
	let var = match name {
		"ldarg.0" | "ldarg.1" | "ldarg.2" | "ldarg.3" => Some(("ldarg", (name.as_bytes()[6] - b'0') as u32)),
		"ldloc.0" | "ldloc.1" | "ldloc.2" | "ldloc.3" => Some(("ldloc", (name.as_bytes()[6] - b'0') as u32)),
		"stloc.0" | "stloc.1" | "stloc.2" | "stloc.3" => Some(("stloc", (name.as_bytes()[6] - b'0') as u32)),
		"ldarg.s" | "ldarg" => Some(("ldarg", d.int() as u32)),
		"ldarga.s" | "ldarga" => Some(("ldarga", d.int() as u32)),
		"starg.s" | "starg" => Some(("starg", d.int() as u32)),
		"ldloc.s" | "ldloc" => Some(("ldloc", d.int() as u32)),
		"ldloca.s" | "ldloca" => Some(("ldloca", d.int() as u32)),
		"stloc.s" | "stloc" => Some(("stloc", d.int() as u32)),
		_ => None,
	};
	if let Some((base, n)) = var {
		let is_arg = base.starts_with("ldarg") || base == "starg";
		let t = if is_arg { cx.arg_types.get(n as usize).copied() } else { cx.local_types.get(n as usize).copied() };
		let Some(t) = t else { return Err(cerr(format!("{} {n} out of range in {}", if is_arg { "argument" } else { "local" }, fname()))) };
		let n = n as u16;
		return Ok(match base {
			"ldarg" => {
				st.push(kind_of(rt, t));
				Op::LdArg(n)
			}
			"ldarga" => {
				st.push(K_REF);
				Op::LdArgA(n)
			}
			"starg" => {
				pop!();
				Op::StArg(n, coerce_code(rt, t))
			}
			"ldloc" => {
				st.push(kind_of(rt, t));
				Op::LdLoc(n)
			}
			"ldloca" => {
				st.push(K_REF);
				Op::LdLocA(n)
			}
			_ => {
				pop!();
				Op::StLoc(n, coerce_code(rt, t))
			}
		});
	}
	if let Some(rest) = name.strip_prefix("ldc.i4") {
		let v = match rest {
			".m1" => -1,
			"" | ".s" => d.int() as i32,
			_ => rest[1..].parse().unwrap_or(0),
		};
		st.push(K_I4);
		return Ok(Op::LdcI4(v));
	}
	if let Some(cmp) = branch_cmp(name) {
		let b = pop!();
		let a = pop!();
		let target = cx.idx(d.target())?;
		cx.record(target, st);
		return Ok(Op::BCmp { target, cmp, kind: combine(a, b) });
	}
	if let Some(op) = bin_op(name) {
		let b = pop!();
		let a = pop!();
		let kind = if matches!(op, bop::SHL | bop::SHR | bop::SHR_UN) { a } else { combine(a, b) };
		st.push(if kind == K_O { K_I4 } else { kind });
		return Ok(Op::Bin { op, kind });
	}
	if let Some((target, flags)) = conv_op(name) {
		let src = pop!();
		st.push(if src == K_REF && (target == cv::I || target == cv::U) { K_REF } else { conv_kind(target) });
		return Ok(Op::Conv { target, src, flags });
	}
	if let Some((code, k)) = ldind(name) {
		pop!();
		st.push(k);
		return Ok(Op::LdInd(code));
	}
	if let Some(code) = stind(name) {
		pop!();
		pop!();
		return Ok(Op::StInd(code));
	}
	if let Some(k) = ldelem_kind(name) {
		pop!();
		pop!();
		st.push(k);
		return Ok(Op::LdElem);
	}
	if let Some(c) = stelem_coerce(name) {
		pop!();
		pop!();
		pop!();
		return Ok(Op::StElem(c));
	}
	let asm = cx.asm;
	let ctx = cx.ctx.clone();
	Ok(match name {
		"nop" | "break" | "volatile." | "unaligned." | "tail." | "readonly." | "no." | "constrained." => Op::Nop,
		"ldnull" => {
			st.push(K_O);
			Op::LdNull
		}
		"ldc.i8" => {
			st.push(K_I8);
			Op::LdcI8(d.int())
		}
		"ldc.r4" | "ldc.r8" => {
			st.push(K_F);
			Op::LdcR(match d.imm {
				Imm::R(r) => r,
				_ => 0.0,
			})
		}
		"dup" => {
			let k = pop!();
			st.push(k);
			st.push(k);
			Op::Dup
		}
		"pop" => {
			pop!();
			Op::Pop
		}
		"call" | "callvirt" | "newobj" => {
			let tok = d.tok();
			let target = tryr!(rt.resolve_method_token(asm, tok, &ctx));
			let is_new = name == "newobj";
			let sig = token_method_sig(rt, asm, tok);
			let n_params = sig.as_ref().map(|s| s.params.len() as i32).unwrap_or(rt.m(target).param_count.max(0));
			let has_this = sig.as_ref().map(|s| s.has_this).unwrap_or(rt.m(target).has_this);
			let nargs = n_params + if has_this && !is_new { 1 } else { 0 };
			for _ in 0..nargs {
				pop!();
			}
			if is_new {
				let decl = rt.m(target).decl;
				st.push(kind_of(rt, decl));
				return Ok(Op::NewObj { m: target, n: nargs as u16 });
			}
			let ret = match &sig {
				Some(s) => tryr!(rt.resolve_sig(&s.ret, asm, &ctx)),
				None => rt.ret_type(target),
			};
			let r = !is_void(rt, ret);
			if r {
				st.push(kind_of(rt, ret));
			}
			if name == "call" {
				Op::Call { m: target, n: nargs as u16, ret: r }
			} else {
				Op::CallVirt { m: target, n: nargs as u16, ret: r, constrained: None }
			}
		}
		"calli" => {
			let Some(sig) = token_method_sig(rt, asm, d.tok()) else { return Err(cerr("bad calli signature".into())) };
			pop!();
			let nargs = sig.params.len() + if sig.has_this { 1 } else { 0 };
			for _ in 0..nargs {
				pop!();
			}
			let ret = tryr!(rt.resolve_sig(&sig.ret, asm, &ctx));
			let r = !is_void(rt, ret);
			if r {
				st.push(kind_of(rt, ret));
			}
			Op::CallI { n: nargs as u16, ret: r }
		}
		"ret" => {
			let r0 = rt.ret_type(cx.m);
			let has = !is_void(rt, r0);
			let mut c = C_NONE;
			if has {
				pop!();
				c = coerce_code(rt, r0);
			}
			Op::Ret { has, coerce: c }
		}
		"br" | "br.s" => {
			let t = cx.idx(d.target())?;
			cx.record(t, st);
			Op::Br(t)
		}
		"brfalse" | "brfalse.s" | "brtrue" | "brtrue.s" => {
			pop!();
			let t = cx.idx(d.target())?;
			cx.record(t, st);
			if name.starts_with("brfalse") { Op::BrFalse(t) } else { Op::BrTrue(t) }
		}
		"switch" => {
			pop!();
			let Imm::Switch(ts) = &d.imm else { return Err(cerr("bad switch".into())) };
			let mut out = Vec::with_capacity(ts.len());
			for &t in ts {
				let i2 = cx.idx(t)?;
				cx.record(i2, st);
				out.push(i2);
			}
			Op::Switch(out.into_boxed_slice())
		}
		"neg" | "not" => {
			let k = pop!();
			st.push(k);
			Op::Un { op: if name == "neg" { 0 } else { 1 }, kind: k }
		}
		"ceq" | "cgt" | "cgt.un" | "clt" | "clt.un" => {
			let b = pop!();
			let a = pop!();
			st.push(K_I4);
			let cmp = match name {
				"ceq" => cmpk::EQ,
				"cgt" => cmpk::GT,
				"cgt.un" => cmpk::GT_UN,
				"clt" => cmpk::LT,
				_ => cmpk::LT_UN,
			};
			Op::Cmp { cmp, kind: combine(a, b) }
		}
		"ldstr" => {
			let md = rt.md(asm);
			let s = md.user_string(d.tok() & 0xffffff);
			st.push(K_O);
			Op::LdStr(rt.intern(&s))
		}
		"ldfld" | "ldflda" | "stfld" | "ldsfld" | "ldsflda" | "stsfld" => {
			let f = tryr!(rt.resolve_field_token(asm, d.tok(), &ctx));
			let ft = rt.field_type(f);
			let is_static = rt.f(f).is_static();
			let slot = rt.f(f).slot;
			match name {
				"ldfld" => {
					pop!();
					st.push(kind_of(rt, ft));
					if is_static { Op::LdSFld { f, pop: true } } else { Op::LdFld(slot) }
				}
				"ldflda" => {
					pop!();
					st.push(K_REF);
					if is_static { Op::LdSFldA { f, pop: true } } else { Op::LdFldA(slot) }
				}
				"stfld" => {
					pop!();
					pop!();
					let c = coerce_code(rt, ft);
					if is_static { Op::StSFld { f, coerce: c, pop: true } } else { Op::StFld(slot, c) }
				}
				"ldsfld" => {
					st.push(kind_of(rt, ft));
					Op::LdSFld { f, pop: false }
				}
				"ldsflda" => {
					st.push(K_REF);
					Op::LdSFldA { f, pop: false }
				}
				_ => {
					pop!();
					Op::StSFld { f, coerce: coerce_code(rt, ft), pop: false }
				}
			}
		}
		"box" | "unbox" | "unbox.any" | "castclass" | "isinst" | "newarr" | "initobj" | "ldobj" | "stobj" | "cpobj" | "sizeof" | "ldelema" | "ldelem" | "stelem" => {
			let t = tryr!(rt.resolve_type_token(asm, d.tok(), &ctx, false));
			match name {
				"box" => {
					pop!();
					st.push(K_O);
					Op::Box(t)
				}
				"unbox" => {
					pop!();
					st.push(K_REF);
					Op::Unbox(t)
				}
				"unbox.any" => {
					pop!();
					st.push(kind_of(rt, t));
					Op::UnboxAny(t)
				}
				"castclass" => {
					pop!();
					st.push(K_O);
					Op::CastClass(t)
				}
				"isinst" => {
					pop!();
					st.push(K_O);
					Op::IsInst(t)
				}
				"newarr" => {
					pop!();
					st.push(K_O);
					Op::NewArr(t)
				}
				"initobj" => {
					pop!();
					Op::InitObj(t)
				}
				"ldobj" => {
					pop!();
					st.push(kind_of(rt, t));
					Op::LdObj(t)
				}
				"stobj" => {
					pop!();
					pop!();
					Op::StObj(t, coerce_code(rt, t))
				}
				"cpobj" => {
					pop!();
					pop!();
					Op::CpObj
				}
				"sizeof" => {
					st.push(K_I4);
					Op::SizeOf(size_of_type(rt, t))
				}
				"ldelema" => {
					pop!();
					pop!();
					st.push(K_REF);
					Op::LdElemA
				}
				"ldelem" => {
					pop!();
					pop!();
					st.push(kind_of(rt, t));
					Op::LdElem
				}
				_ => {
					pop!();
					pop!();
					pop!();
					Op::StElem(coerce_code(rt, t))
				}
			}
		}
		"ldlen" => {
			pop!();
			st.push(K_I4);
			Op::LdLen
		}
		"throw" => {
			pop!();
			Op::Throw
		}
		"rethrow" => {
			let mut best: Option<&CClause> = None;
			for c in cx.clauses {
				if (c.kind == eh::EXCEPTION || c.kind == eh::FILTER) && i >= c.h_start && i < c.h_end && best.map(|b| c.h_end - c.h_start < b.h_end - b.h_start).unwrap_or(true) {
					best = Some(c);
				}
			}
			Op::Rethrow(best.map(|b| b.idx as i32).unwrap_or(-1))
		}
		"leave" | "leave.s" => {
			st.clear();
			let target = cx.idx(d.target())?;
			let fin: Vec<u16> = cx.clauses.iter().filter(|c| c.kind == eh::FINALLY && i >= c.try_start && i < c.try_end && !(target >= c.try_start && target < c.try_end)).map(|c| c.idx).collect();
			cx.record(target, &[]);
			Op::Leave { target, fin: fin.into_boxed_slice() }
		}
		"endfinally" => {
			st.clear();
			Op::EndFinally
		}
		"endfilter" => {
			pop!();
			Op::EndFilter
		}
		"ldtoken" => {
			let tok = d.tok();
			let table = token_table(tok);
			let is_field = table == tb::FIELD || (table == tb::MEMBER_REF && {
				let md = rt.md(asm);
				let blob = md.blob(md.get(tb::MEMBER_REF, token_rid(tok), col::MEMBERREF_SIG));
				!blob.is_empty() && blob[0] & 0x0f == 0x06
			});
			let k = if is_field {
				TokKind::Field(tryr!(rt.resolve_field_token(asm, tok, &ctx)))
			} else if matches!(table, tb::METHOD_DEF | tb::MEMBER_REF | tb::METHOD_SPEC) {
				TokKind::Method(tryr!(rt.resolve_method_token(asm, tok, &ctx)))
			} else {
				TokKind::Type(tryr!(rt.resolve_type_token(asm, tok, &ctx, false)))
			};
			st.push(K_VT);
			Op::LdToken(k)
		}
		"ldftn" => {
			let m = tryr!(rt.resolve_method_token(asm, d.tok(), &ctx));
			st.push(K_I4);
			Op::LdFtn(m)
		}
		"ldvirtftn" => {
			pop!();
			let m = tryr!(rt.resolve_method_token(asm, d.tok(), &ctx));
			st.push(K_I4);
			Op::LdVirtFtn(m)
		}
		"ckfinite" => Op::CkFinite,
		"localloc" => {
			pop!();
			st.push(K_REF);
			Op::LocAlloc
		}
		"cpblk" | "initblk" => {
			pop!();
			pop!();
			pop!();
			Op::Error(Box::new(cerr(format!("{name} is not supported"))))
		}
		"arglist" | "mkrefany" | "refanyval" | "refanytype" | "jmp" => {
			if matches!(name, "mkrefany" | "refanyval" | "refanytype") {
				pop!();
			}
			if name != "jmp" {
				st.push(K_O);
			}
			Op::Error(Box::new(cerr(format!("{name} is not supported"))))
		}
		_ => return Err(cerr(format!("unhandled opcode {name}"))),
	})
}

pub fn size_of_type(rt: &mut Runtime, t: TypeId) -> i32 {
	match rt.elem_prim(t) {
		Some(Prim::Bool | Prim::I1 | Prim::U1) => return 1,
		Some(Prim::Char | Prim::I2 | Prim::U2) => return 2,
		Some(Prim::I8 | Prim::U8 | Prim::R8) => return 8,
		Some(_) => return 4,
		None => {}
	}
	if rt.t(t).kind != TypeKind::ValueType {
		return 4;
	}
	rt.ensure_loaded(t);
	let mut size = 0i32;
	let mut align = 1i32;
	for f in rt.t(t).fields.clone() {
		if rt.f(f).is_static() {
			continue;
		}
		let ft = rt.field_type(f);
		let s = size_of_type(rt, ft);
		let a = 4.min(if s >= 8 { 4 } else { s }).max(1);
		size = (size + a - 1) / a * a + s;
		align = align.max(a);
	}
	((size + align - 1) / align * align).max(1)
}
