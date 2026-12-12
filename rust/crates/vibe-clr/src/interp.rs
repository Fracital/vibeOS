// CIL execution engine. The thread keeps an explicit frame stack over one contiguous value
// stack: a frame's arguments are the caller's top evaluation stack slots, followed by its
// locals and its own evaluation stack, so a call moves no values. Exception handling
// follows the two-pass model of src/nt/clr/interp.ts: catch and filter clauses are searched
// first, then finally and fault blocks run innermost first as funclet frames that share the
// method's arguments and locals.

use std::rc::Rc;

use crate::compiler::{coerce, compile_method, ind, CClause, CompileFail, CompiledBody, Op, TokKind, C_I4, C_NONE};
use crate::numeric::K_I8;
use crate::metadata::eh;
use crate::numeric::{binop, bop, cmpk, compare, convert, cv, unop, NumFault, K_F, K_I4};
use crate::objects::utf16;
use crate::runtime::Runtime;
use crate::types::*;
use crate::value::*;

pub enum Flow {
	Next,
	Frame,
	Ret(Value),
	Err(Throw),
}

pub struct Frame {
	pub m: MethodId,
	pub body: Rc<CompiledBody>,
	pub pc: u32,
	pub args: u32,
	pub locals: u32,
	// start of this frame's evaluation stack
	pub sp: u32,
	// exception objects of the catch handlers entered in this method (by clause index)
	pub caught: Vec<(u16, Value)>,
	// frame that owns arguments, locals and caught objects (itself unless a funclet)
	pub owner: u32,
	// 0 normal, 1 finally/fault funclet, 2 filter funclet
	pub funclet: u8,
	pub ctor: Value,
	pub holder: bool,
	pub is_ctor: bool,
}

impl Frame {
	pub fn trace(&self, out: &mut Vec<ObjId>) {
		for (_, v) in &self.caught {
			push_value(*v, out);
		}
		push_value(self.ctor, out);
	}
}

impl Runtime {
	pub fn compile(&mut self, m: MethodId) -> Result<Rc<CompiledBody>, Throw> {
		if let Some(b) = &self.m(m).compiled {
			return Ok(b.clone());
		}
		match compile_method(self, m) {
			Ok(b) => {
				let b = Rc::new(b);
				self.mm(m).compiled = Some(b.clone());
				if let Some(hook) = self.jit_hook.clone() {
					let entry = hook(self, m);
					self.mm(m).jit = entry;
				}
				Ok(b)
			}
			Err(CompileFail::Managed(t)) => Err(t),
			Err(CompileFail::Invalid(msg)) => Err(self.exception("System.InvalidProgramException", Some(&msg))),
		}
	}

	// pushes a frame whose nargs arguments are already the top values of the stack
	fn push_frame(&mut self, m: MethodId, nargs: usize) -> Result<(), Throw> {
		if self.frames.len() >= self.max_frames {
			return Err(self.exception("System.StackOverflowException", Some("Operation caused a stack overflow.")));
		}
		let body = self.compile(m)?;
		let args = self.stack.len() - nargs;
		for i in args..self.stack.len() {
			let v = self.stack[i];
			if let Value::Obj(o) = v {
				if matches!(self.heap.get(o), HeapObj::Struct { .. }) {
					self.stack[i] = Value::Obj(self.clone_struct(o));
				}
			}
		}
		let locals = self.stack.len();
		self.stack.extend_from_slice(&body.local_template);
		for &i in &body.struct_locals {
			let t = body.local_types[i as usize];
			let s = self.new_struct(t);
			self.stack[locals + i as usize] = Value::Obj(s);
		}
		let sp = self.stack.len() as u32;
		let idx = self.frames.len() as u32;
		self.frames.push(Frame { m, body, pc: 0, args: args as u32, locals: locals as u32, sp, caught: Vec::new(), owner: idx, funclet: 0, ctor: Value::Null, holder: false, is_ctor: false });
		Ok(())
	}

	// runs a managed method to completion from Rust (nested)
	pub fn invoke(&mut self, m: MethodId, args: &[Value]) -> NResult {
		if self.is_native_target(m) {
			return self.call_native(m, args);
		}
		if self.m(m).is_abstract() {
			let n = self.method_full_name(m);
			return Err(self.exception("System.EntryPointNotFoundException", Some(&format!("abstract method {n} called"))));
		}
		let mark = self.stack.len();
		let base = self.frames.len();
		self.stack.extend_from_slice(args);
		if let Err(e) = self.push_frame(m, args.len()) {
			self.stack.truncate(mark);
			return Err(e);
		}
		self.nesting += 1;
		let r = self.run(base);
		self.nesting -= 1;
		if r.is_err() {
			self.frames.truncate(base);
			self.stack.truncate(mark);
		}
		r
	}

	pub fn method_full_name(&self, m: MethodId) -> String {
		let md = self.m(m);
		let ga = if md.method_args.is_empty() { String::new() } else { format!("[{}]", md.method_args.iter().map(|&t| self.full_name(t)).collect::<Vec<_>>().join(",")) };
		format!("{}.{}{}", self.full_name(md.decl), md.name, ga)
	}

	pub fn is_native_target(&self, m: MethodId) -> bool {
		let md = self.m(m);
		if md.native.is_some() || md.pinvoke.is_some() || md.jit.is_some() {
			return true;
		}
		let decl = self.t(md.decl);
		if md.is_runtime_impl() && decl.is_delegate {
			return true;
		}
		match decl.assembly {
			Some(a) => self.assemblies[a as usize].md.is_none(),
			None => true,
		}
	}

	pub fn call_native(&mut self, m: MethodId, args: &[Value]) -> NResult {
		let md = self.m(m);
		if let Some(f) = md.native.clone() {
			self.native_depth += 1;
			let r = f(self, args, m);
			self.native_depth -= 1;
			return r;
		}
		if let Some(j) = md.jit.clone() {
			return j(self, args);
		}
		if let Some(p) = md.pinvoke.clone() {
			return match self.host.pinvoke(&p.dll, &p.entry, args) {
				Some(v) => Ok(v),
				None => Err(self.exception("System.DllNotFoundException", Some(&format!("Unable to load DLL '{}': no Win32 host attached.", p.dll)))),
			};
		}
		let decl = md.decl;
		if self.t(decl).is_delegate {
			match &*self.m(m).name {
				".ctor" => {
					self.init_delegate(args[0], args[1], args[2]);
					return Ok(Value::Null);
				}
				"Invoke" => return self.invoke_delegate(args[0], &args[1..]),
				"BeginInvoke" | "EndInvoke" => return Err(self.exception("System.NotSupportedException", Some("Asynchronous delegate invocation is not supported."))),
				_ => {}
			}
		}
		let n = self.method_full_name(m);
		Err(self.exception("System.MissingMethodException", Some(&format!("No implementation for {n}."))))
	}

	pub fn ensure_cctor(&mut self, t: TypeId) -> Result<(), Throw> {
		if self.t(t).cctor_state != 0 {
			return Ok(());
		}
		self.tm(t).cctor_state = 1;
		self.ensure_loaded(t);
		self.init_lazy_statics(t);
		let cc = self.t(t).methods.iter().copied().find(|&m| &*self.m(m).name == ".cctor" && self.m(m).is_static());
		if let Some(cc) = cc {
			if let Err(e) = self.invoke(cc, &[]) {
				self.tm(t).cctor_state = 2;
				if let Throw::Ex(o) = e {
					let n = self.full_name(t);
					let msg = self.new_str(&format!("The type initializer for '{n}' threw an exception."));
					return Err(self.exception_v("System.TypeInitializationException", Some(msg), Value::Obj(o)));
				}
				return Err(e);
			}
		}
		self.tm(t).cctor_state = 2;
		Ok(())
	}

	fn ioor(&mut self) -> Throw {
		self.exception("System.IndexOutOfRangeException", Some("Index was outside the bounds of the array."))
	}

	fn fault(&mut self, f: NumFault) -> Throw {
		match f {
			NumFault::Div0 => self.exception("System.DivideByZeroException", Some("Attempted to divide by zero.")),
			NumFault::Overflow => self.exception("System.OverflowException", Some("Arithmetic operation resulted in an overflow.")),
			NumFault::Arith => self.exception("System.ArithmeticException", Some("Overflow or underflow in the arithmetic operation.")),
		}
	}

	pub fn stack_trace(&mut self) -> String {
		let mut lines = Vec::new();
		for i in (0..self.frames.len()).rev() {
			if self.frames[i].funclet != 0 {
				continue;
			}
			let m = self.frames[i].m;
			let ps = self.param_types(m);
			let names: Vec<String> = ps
				.iter()
				.map(|&t| {
					let n = &self.t(t).name;
					if n.is_empty() { self.full_name(t) } else { n.to_string() }
				})
				.collect();
			lines.push(format!("   at {}.{}({})", self.full_name(self.m(m).decl), self.m(m).name, names.join(", ")));
		}
		lines.join("\r\n")
	}

	// runs until the frame stack shrinks to base; returns the last return value
	pub fn run(&mut self, base: usize) -> NResult {
		loop {
			match self.exec(base) {
				Ok(v) => return Ok(v),
				Err(Throw::Exit(c)) => return Err(Throw::Exit(c)),
				Err(Throw::Ex(mut ex)) => loop {
					if self.is_plain_object(ex) && self.ex_state(ex).stack_trace.is_none() {
						let st = self.stack_trace();
						self.ex_state(ex).stack_trace = Some(st);
					}
					match self.dispatch(ex, base) {
						Ok(()) => break,
						Err(Throw::Exit(c)) => return Err(Throw::Exit(c)),
						Err(Throw::Ex(e2)) => {
							if self.frames.len() <= base {
								return Err(Throw::Ex(e2));
							}
							ex = e2;
						}
					}
				},
			}
		}
	}

	fn dispatch(&mut self, ex: ObjId, base: usize) -> Result<(), Throw> {
		self.temp_roots.push(Value::Obj(ex));
		let r = self.dispatch_inner(ex, base);
		self.temp_roots.pop();
		r
	}

	fn dispatch_inner(&mut self, ex: ObjId, base: usize) -> Result<(), Throw> {
		let exv = Value::Obj(ex);
		let mut found: Option<(usize, CClause)> = None;
		let top = self.frames.len();
		'search: for d in (base..top).rev() {
			if self.frames[d].funclet == 2 {
				break;
			}
			let pc = self.frames[d].pc.wrapping_sub(1);
			let body = self.frames[d].body.clone();
			for c in &body.clauses {
				if pc < c.try_start || pc >= c.try_end {
					continue;
				}
				if c.kind == eh::EXCEPTION {
					if let Some(ct) = c.catch_type {
						if self.is_instance(exv, ct) {
							found = Some((d, c.clone()));
							break 'search;
						}
					}
				} else if c.kind == eh::FILTER && self.run_filter(d, c, exv)? {
					found = Some((d, c.clone()));
					break 'search;
				}
			}
		}
		let stop = found.as_ref().map(|f| f.0).unwrap_or(base);
		let mut d = top;
		while d > stop {
			d -= 1;
			if d >= self.frames.len() {
				continue;
			}
			if self.frames[d].funclet == 2 {
				break;
			}
			let pc = self.frames[d].pc.wrapping_sub(1);
			let body = self.frames[d].body.clone();
			let mut pending = Vec::new();
			for c in &body.clauses {
				if let Some((fd, fc)) = &found {
					if d == *fd && c.idx == fc.idx {
						break;
					}
				}
				if (c.kind == eh::FINALLY || c.kind == eh::FAULT) && pc >= c.try_start && pc < c.try_end {
					pending.push(c.h_start);
				}
			}
			for h in pending {
				self.frames.truncate(d + 1);
				let sp = self.frames[d].sp as usize;
				self.stack.truncate(sp);
				self.frames[d].pc = h + 1;
				self.run_funclet(d, h, 1, Value::Null)?;
			}
		}
		if let Some((fd, c)) = found {
			self.frames.truncate(fd + 1);
			let sp = self.frames[fd].sp as usize;
			self.stack.truncate(sp);
			self.stack.push(exv);
			self.frames[fd].pc = c.h_start;
			let owner = self.frames[fd].owner as usize;
			let caught = &mut self.frames[owner].caught;
			match caught.iter_mut().find(|(i, _)| *i == c.idx) {
				Some(e) => e.1 = exv,
				None => caught.push((c.idx, exv)),
			}
			return Ok(());
		}
		self.frames.truncate(base);
		Err(Throw::Ex(ex))
	}

	fn run_filter(&mut self, d: usize, c: &CClause, ex: Value) -> Result<bool, Throw> {
		match self.run_funclet(d, c.filter_start as u32, 2, ex) {
			Ok(v) => Ok(v.truthy()),
			Err(Throw::Exit(c)) => Err(Throw::Exit(c)),
			Err(_) => Ok(false),
		}
	}

	fn run_funclet(&mut self, parent: usize, start: u32, kind: u8, ex: Value) -> NResult {
		let p = &self.frames[parent];
		let sp = self.stack.len() as u32;
		let f = Frame { m: p.m, body: p.body.clone(), pc: start, args: p.args, locals: p.locals, sp, caught: Vec::new(), owner: p.owner, funclet: kind, ctor: Value::Null, holder: false, is_ctor: false };
		if kind == 2 {
			self.stack.push(ex);
		}
		let base = self.frames.len();
		self.frames.push(f);
		self.nesting += 1;
		let r = self.run(base);
		self.nesting -= 1;
		if r.is_err() {
			self.frames.truncate(base);
			self.stack.truncate(sp as usize);
		}
		r
	}

	fn new_multi_dim(&mut self, t: TypeId, args: &[Value]) -> Value {
		let elem = self.t(t).elem.unwrap();
		let rank = self.t(t).rank as usize;
		if args.len() == rank {
			return self.new_multi_array(elem, args.iter().map(|v| v.i4()).collect(), None);
		}
		let mut lengths = Vec::new();
		let mut lower = Vec::new();
		for k in 0..rank {
			lower.push(args.get(k * 2).map(|v| v.i4()).unwrap_or(0));
			lengths.push(args.get(k * 2 + 1).map(|v| v.i4()).unwrap_or(0));
		}
		self.new_multi_array(elem, lengths, Some(lower))
	}

	fn ldind(&mut self, code: u8, r: Value) -> NResult {
		match r {
			Value::Ptr(p) => {
				let v = self.load(p);
				Ok(match (code, v) {
					(ind::I1, Value::I4(x)) => Value::I4(x as i8 as i32),
					(ind::U1, Value::I4(x)) => Value::I4(x & 0xff),
					(ind::I2, Value::I4(x)) => Value::I4(x as i16 as i32),
					(ind::U2, Value::I4(x)) => Value::I4(x & 0xffff),
					_ => v,
				})
			}
			Value::I4(addr) => match self.host.mem_read(addr as u32, code) {
				Some(v) => Ok(v),
				None => Err(self.nre()),
			},
			Value::Null => Err(self.nre()),
			_ => Ok(r),
		}
	}

	fn stind(&mut self, code: u8, r: Value, v: Value) -> Result<(), Throw> {
		match r {
			Value::Ptr(p) => {
				let v = if code == ind::R4 { Value::F(v.f() as f32 as f64) } else { v };
				self.store(p, v);
				Ok(())
			}
			Value::I4(addr) => {
				if self.host.mem_write(addr as u32, code, v) {
					Ok(())
				} else {
					Err(self.nre())
				}
			}
			_ => Err(self.nre()),
		}
	}

	fn handle_struct(&mut self, name: &str, h: Host) -> Value {
		let t = match self.ty(name) {
			Ok(t) => t,
			Err(_) => self.wk.value_type,
		};
		self.new_struct_with(t, h)
	}

	#[inline]
	fn pop(&mut self) -> Value {
		self.stack.pop().unwrap_or(Value::Null)
	}

	// the interpreter loop proper
	// the interpreter loop proper: hot operations run here on a cached stack pointer,
	// everything else goes through slow() with the value stack synchronized
	fn exec(&mut self, base: usize) -> NResult {
		'outer: loop {
			let fi = self.frames.len() - 1;
			let (body, mut pc, args, locals) = {
				let f = &self.frames[fi];
				(f.body.clone(), f.pc, f.args as usize, f.locals as usize)
			};
			let ops = &body.ops;
			let mut bp: *mut Value;
			let mut sp: usize;
			let mut cap: usize;
			macro_rules! reload {
				() => {{
					bp = self.stack.as_mut_ptr();
					sp = self.stack.len();
					cap = self.stack.capacity();
				}};
			}
			macro_rules! sync {
				() => {
					// SAFETY: slots below sp were written by push! within the capacity
					unsafe { self.stack.set_len(sp) }
				};
			}
			macro_rules! push {
				($v:expr) => {{
					let v = $v;
					if sp == cap {
						sync!();
								flush!();
						self.stack.reserve(256);
						reload!();
					}
					// SAFETY: sp < capacity
					unsafe { bp.add(sp).write(v) };
					sp += 1;
				}};
			}
			macro_rules! pop {
				() => {{
					if sp <= locals {
						Value::Null
					} else {
						sp -= 1;
						// SAFETY: sp < len of initialized slots
						unsafe { bp.add(sp).read() }
					}
				}};
			}
			macro_rules! peek {
				($k:expr) => {
					// SAFETY: callers check sp > locals + $k
					unsafe { *bp.add(sp - 1 - $k) }
				};
			}
			macro_rules! slot {
				($i:expr) => {
					// SAFETY: argument and local indexes are validated by the compiler
					unsafe { &mut *bp.add($i) }
				};
			}
			reload!();
			let mut icount: u64 = 0;
			macro_rules! flush {
				() => {{
					self.instructions += icount;
					icount = 0;
				}};
			}
			loop {
				icount += 1;
				let op = &ops[pc as usize];
				pc += 1;
				match op {
					Op::Nop => {}
					Op::LdArg(n) => push!(*slot!(args + *n as usize)),
					Op::LdArgA(n) => push!(Value::Ptr(Ptr::Stack((args + *n as usize) as u32))),
					Op::LdLoc(n) => push!(*slot!(locals + *n as usize)),
					Op::LdLocA(n) => push!(Value::Ptr(Ptr::Stack((locals + *n as usize) as u32))),
					Op::StArg(n, c) if sp > locals && (*c == C_NONE || (*c == C_I4 && matches!(peek!(0), Value::I4(_)))) => {
						let v = pop!();
						*slot!(args + *n as usize) = v;
					}
					Op::StLoc(n, c) if sp > locals && (*c == C_NONE || (*c == C_I4 && matches!(peek!(0), Value::I4(_)))) => {
						let v = pop!();
						*slot!(locals + *n as usize) = v;
					}
					Op::LdNull => push!(Value::Null),
					Op::LdcI4(v) => push!(Value::I4(*v)),
					Op::LdcI8(v) => push!(Value::I8(*v)),
					Op::LdcR(v) => push!(Value::F(*v)),
					Op::LdStr(o) => push!(Value::Obj(*o)),
					Op::Dup if sp > locals => {
						let v = peek!(0);
						push!(v);
					}
					Op::Pop => {
						pop!();
					}
					Op::Br(t) if *t > pc || !self.heap.want_gc => pc = *t,
					Op::BrFalse(t) => {
						if !pop!().truthy() {
							pc = *t;
						}
					}
					Op::BrTrue(t) => {
						if pop!().truthy() {
							pc = *t;
						}
					}
					Op::BCmp { target, cmp, kind } => {
						let b = pop!();
						let a = pop!();
						let hit = match (a, b) {
							(Value::I4(x), Value::I4(y)) if *kind == K_I4 => match *cmp {
								cmpk::EQ => x == y,
								cmpk::NE_UN => x != y,
								cmpk::GE => x >= y,
								cmpk::GT => x > y,
								cmpk::LE => x <= y,
								cmpk::LT => x < y,
								cmpk::GE_UN => x as u32 >= y as u32,
								cmpk::GT_UN => x as u32 > y as u32,
								cmpk::LE_UN => x as u32 <= y as u32,
								_ => (x as u32) < y as u32,
							},
							_ => compare(*cmp, *kind, a, b),
						};
						if hit {
							if *target < pc && self.heap.want_gc {
								sync!();
								flush!();
								self.frames[fi].pc = *target;
								self.maybe_collect();
								reload!();
							}
							pc = *target;
						}
					}
					Op::Cmp { cmp, kind } => {
						let b = pop!();
						let a = pop!();
						push!(Value::I4(compare(*cmp, *kind, a, b) as i32));
					}
					Op::Bin { op, kind } if sp > locals + 1 => {
						let (a, b) = (peek!(1), peek!(0));
						let r = match (a, b, *kind) {
							(Value::I4(x), Value::I4(y), K_I4) => match *op {
								bop::ADD => Some(Value::I4(x.wrapping_add(y))),
								bop::SUB => Some(Value::I4(x.wrapping_sub(y))),
								bop::MUL => Some(Value::I4(x.wrapping_mul(y))),
								bop::AND => Some(Value::I4(x & y)),
								bop::OR => Some(Value::I4(x | y)),
								bop::XOR => Some(Value::I4(x ^ y)),
								bop::SHL => Some(Value::I4(x.wrapping_shl((y & 31) as u32))),
								bop::SHR => Some(Value::I4(x >> (y & 31))),
								bop::SHR_UN => Some(Value::I4(((x as u32) >> (y & 31)) as i32)),
								bop::DIV if y != 0 && y != -1 => Some(Value::I4(x / y)),
								bop::REM if y != 0 && y != -1 => Some(Value::I4(x % y)),
								_ => None,
							},
							(Value::I8(x), Value::I8(y), K_I8) => match *op {
								bop::ADD => Some(Value::I8(x.wrapping_add(y))),
								bop::SUB => Some(Value::I8(x.wrapping_sub(y))),
								bop::MUL => Some(Value::I8(x.wrapping_mul(y))),
								bop::AND => Some(Value::I8(x & y)),
								bop::OR => Some(Value::I8(x | y)),
								bop::XOR => Some(Value::I8(x ^ y)),
								_ => None,
							},
							(Value::F(x), Value::F(y), K_F) => match *op {
								bop::ADD => Some(Value::F(x + y)),
								bop::SUB => Some(Value::F(x - y)),
								bop::MUL => Some(Value::F(x * y)),
								bop::DIV => Some(Value::F(x / y)),
								_ => None,
							},
							_ => None,
						};
						match r {
							Some(v) => {
								sp -= 2;
								push!(v);
							}
							None => {
								pc -= 1;
								self.instructions -= 1;
								sync!();
								flush!();
								match self.slow_bin(&ops[pc as usize], fi, &mut pc) {
									Flow::Next => reload!(),
									Flow::Err(e) => return Err(e),
									_ => unreachable!(),
								}
							}
						}
					}
					Op::Un { op, kind } => {
						let a = pop!();
						push!(unop(*op, *kind, a));
					}
					Op::Conv { target, src, flags } if *flags == 0 && sp > locals => {
						let fast = match (peek!(0), *target) {
							(Value::I4(x), cv::I8) if *src != K_F => Some(Value::I8(x as i64)),
							(Value::I4(x), cv::U8) if *src != K_F => Some(Value::I8(x as u32 as i64)),
							(Value::I4(x), cv::R8) if *src == K_I4 => Some(Value::F(x as f64)),
							(Value::I4(x), cv::I4 | cv::I) if *src == K_I4 => Some(Value::I4(x)),
							(Value::I4(x), cv::U1) if *src == K_I4 => Some(Value::I4(x & 0xff)),
							(Value::I4(x), cv::U2) if *src == K_I4 => Some(Value::I4(x & 0xffff)),
							(Value::I4(x), cv::I1) if *src == K_I4 => Some(Value::I4(x as i8 as i32)),
							(Value::I4(x), cv::I2) if *src == K_I4 => Some(Value::I4(x as i16 as i32)),
							(Value::I8(x), cv::I4 | cv::I) => Some(Value::I4(x as i32)),
							(Value::I8(x), cv::R8) => Some(Value::F(x as f64)),
							(Value::F(x), cv::R8) if *src == K_F => Some(Value::F(x)),
							(Value::F(x), cv::R4) if *src == K_F => Some(Value::F(x as f32 as f64)),
							_ => None,
						};
						match fast {
							Some(v) => *slot!(sp - 1) = v,
							None => {
								sync!();
								flush!();
								match self.slow(op, &body, fi, &mut pc, args, locals, base) {
									Flow::Next => reload!(),
									Flow::Err(e) => return Err(e),
									_ => unreachable!(),
								}
							}
						}
					}
					Op::LdElem if sp > locals + 1 => {
						let (a, i) = (peek!(1), peek!(0));
						let v = match (a, i) {
							(Value::Obj(o), Value::I4(i)) if i >= 0 => match self.heap.get(o) {
								HeapObj::Array(arr) if (i as usize) < arr.data.len() => Some(arr.data.get(i as usize)),
								_ => None,
							},
							_ => None,
						};
						match v {
							Some(v) => {
								sp -= 2;
								push!(v);
							}
							None => {
								sync!();
								flush!();
								match self.slow(op, &body, fi, &mut pc, args, locals, base) {
									Flow::Next => reload!(),
									Flow::Err(e) => return Err(e),
									_ => unreachable!(),
								}
							}
						}
					}
					Op::StElem(_) if sp > locals + 2 => {
						let (a, i, v) = (peek!(2), peek!(1), peek!(0));
						let done = match (a, i) {
							(Value::Obj(o), Value::I4(i)) if i >= 0 => match self.heap.get_mut(o) {
								HeapObj::Array(arr) if arr.data.is_typed() && (i as usize) < arr.data.len() => {
									arr.data.set(i as usize, v);
									true
								}
								_ => false,
							},
							_ => false,
						};
						if done {
							sp -= 3;
						} else {
							sync!();
								flush!();
							match self.slow(op, &body, fi, &mut pc, args, locals, base) {
								Flow::Next => reload!(),
								Flow::Err(e) => return Err(e),
								_ => unreachable!(),
							}
						}
					}
					_ => {
						sync!();
								flush!();
						match self.slow(op, &body, fi, &mut pc, args, locals, base) {
							Flow::Next => reload!(),
							Flow::Frame => continue 'outer,
							Flow::Ret(v) => return Ok(v),
							Flow::Err(e) => return Err(e),
						}
					}
				}
			}
		}
	}

	// the general Bin path (faults raise managed exceptions)
	fn slow_bin(&mut self, op: &Op, fi: usize, pc: &mut u32) -> Flow {
		*pc += 1;
		self.instructions += 1;
		let Op::Bin { op, kind } = op else { return Flow::Next };
		let b = self.pop();
		let a = self.pop();
		match binop(*op, *kind, a, b) {
			Ok(v) => {
				self.stack.push(v);
				Flow::Next
			}
			Err(f) => {
				let e = self.fault(f);
				self.frames[fi].pc = *pc;
				Flow::Err(e)
			}
		}
	}

	#[inline(never)]
	#[allow(clippy::too_many_arguments)]
	fn slow(&mut self, op: &Op, body: &Rc<CompiledBody>, fi: usize, pcr: &mut u32, args: usize, locals: usize, base: usize) -> Flow {
		macro_rules! ck {
			($fi:expr, $pc:expr, $e:expr) => {
				match $e {
					Ok(v) => v,
					Err(t) => {
						self.frames[$fi].pc = $pc;
						return Flow::Err(t);
					}
				}
			};
		}
		macro_rules! bail {
			($fi:expr, $pc:expr, $e:expr) => {{
				self.frames[$fi].pc = $pc;
				return Flow::Err($e);
			}};
		}
		let mut pc = *pcr;
		match op {
			Op::Nop => {}
			Op::LdArg(n) => {
				let v = self.stack[args + *n as usize];
				self.stack.push(v);
			}
			Op::LdArgA(n) => self.stack.push(Value::Ptr(Ptr::Stack((args + *n as usize) as u32))),
			Op::StArg(n, c) => {
				let v = self.pop();
				let v = coerce(self, *c, v);
				self.stack[args + *n as usize] = v;
			}
			Op::LdLoc(n) => {
				let v = self.stack[locals + *n as usize];
				self.stack.push(v);
			}
			Op::LdLocA(n) => self.stack.push(Value::Ptr(Ptr::Stack((locals + *n as usize) as u32))),
			Op::StLoc(n, c) => {
				let v = self.pop();
				let v = if *c == C_NONE || (*c == C_I4 && matches!(v, Value::I4(_))) { v } else { coerce(self, *c, v) };
				self.stack[locals + *n as usize] = v;
			}
			Op::LdNull => self.stack.push(Value::Null),
			Op::LdcI4(v) => self.stack.push(Value::I4(*v)),
			Op::LdcI8(v) => self.stack.push(Value::I8(*v)),
			Op::LdcR(v) => self.stack.push(Value::F(*v)),
			Op::LdStr(o) => self.stack.push(Value::Obj(*o)),
			Op::Dup => {
				let v = *self.stack.last().unwrap_or(&Value::Null);
				self.stack.push(v);
			}
			Op::Pop => {
				self.stack.pop();
			}
			Op::Br(t) => {
				if *t < pc && self.heap.want_gc {
					self.frames[fi].pc = *t;
					self.maybe_collect();
				}
				pc = *t;
			}
			Op::BrFalse(t) => {
				if !self.pop().truthy() {
					pc = *t;
				}
			}
			Op::BrTrue(t) => {
				if self.pop().truthy() {
					pc = *t;
				}
			}
			Op::BCmp { target, cmp, kind } => {
				let b = self.pop();
				let a = self.pop();
				let hit = match (a, b) {
					(Value::I4(x), Value::I4(y)) if *kind == K_I4 => match *cmp {
						cmpk::EQ => x == y,
						cmpk::NE_UN => x != y,
						cmpk::GE => x >= y,
						cmpk::GT => x > y,
						cmpk::LE => x <= y,
						cmpk::LT => x < y,
						cmpk::GE_UN => x as u32 >= y as u32,
						cmpk::GT_UN => x as u32 > y as u32,
						cmpk::LE_UN => x as u32 <= y as u32,
						_ => (x as u32) < y as u32,
					},
					_ => compare(*cmp, *kind, a, b),
				};
				if hit {
					if *target < pc && self.heap.want_gc {
						self.frames[fi].pc = *target;
						self.maybe_collect();
					}
					pc = *target;
				}
			}
			Op::Cmp { cmp, kind } => {
				let b = self.pop();
				let a = self.pop();
				self.stack.push(Value::I4(compare(*cmp, *kind, a, b) as i32));
			}
			Op::Switch(ts) => {
				let v = match self.pop() {
					Value::I4(x) => x as u32,
					Value::I8(x) => x as u32,
					Value::F(x) => js_to_int32(x) as u32,
					_ => u32::MAX,
				};
				if (v as usize) < ts.len() {
					pc = ts[v as usize];
				}
			}
			Op::Bin { op, kind } => {
				let b = self.pop();
				let a = self.pop();
				if let (Value::I4(x), Value::I4(y), K_I4) = (a, b, *kind) {
					let r = match *op {
						bop::ADD => Some(x.wrapping_add(y)),
						bop::SUB => Some(x.wrapping_sub(y)),
						bop::MUL => Some(x.wrapping_mul(y)),
						bop::AND => Some(x & y),
						bop::OR => Some(x | y),
						bop::XOR => Some(x ^ y),
						bop::SHL => Some(x.wrapping_shl((y & 31) as u32)),
						bop::SHR => Some(x >> (y & 31)),
						bop::DIV if y != 0 && y != -1 => Some(x / y),
						bop::REM if y != 0 && y != -1 => Some(x % y),
						_ => None,
					};
					if let Some(r) = r {
						self.stack.push(Value::I4(r));
						{ *pcr = pc; return Flow::Next; }
					}
				}
				match binop(*op, *kind, a, b) {
					Ok(v) => self.stack.push(v),
					Err(f) => {
						let e = self.fault(f);
						bail!(fi, pc, e)
					}
				}
			}
			Op::Un { op, kind } => {
				let a = self.pop();
				self.stack.push(unop(*op, *kind, a));
			}
			Op::Conv { target, src, flags } => {
				let a = self.pop();
				if *flags == 0 {
					let fast = match (a, *target) {
						(Value::I4(x), cv::I8) if *src != K_F => Some(Value::I8(x as i64)),
						(Value::I4(x), cv::U8) if *src != K_F => Some(Value::I8(x as u32 as i64)),
						(Value::I4(x), cv::R8) if *src == K_I4 => Some(Value::F(x as f64)),
						(Value::I4(x), cv::I4 | cv::I) if *src == K_I4 => Some(Value::I4(x)),
						(Value::I8(x), cv::I4 | cv::I) => Some(Value::I4(x as i32)),
						(Value::I8(x), cv::R8) => Some(Value::F(x as f64)),
						(Value::F(x), cv::R8) if *src == K_F => Some(Value::F(x)),
						(Value::F(x), cv::R4) if *src == K_F => Some(Value::F(x as f32 as f64)),
						_ => None,
					};
					if let Some(v) = fast {
						self.stack.push(v);
						{ *pcr = pc; return Flow::Next; }
					}
				}
				match convert(*target, *src, *flags, a) {
					Ok(v) => self.stack.push(v),
					Err(f) => {
						let e = self.fault(f);
						bail!(fi, pc, e)
					}
				}
			}
			Op::CkFinite => {
				let v = *self.stack.last().unwrap_or(&Value::Null);
				let fin = match v {
					Value::F(x) => x.is_finite(),
					Value::I4(_) => true,
					_ => false,
				};
				if !fin {
					let e = self.exception("System.ArithmeticException", Some("Function does not accept floating point Not-a-Number values."));
					bail!(fi, pc, e)
				}
			}
			Op::LdInd(code) => {
				let r = self.pop();
				let v = ck!(fi, pc, self.ldind(*code, r));
				self.stack.push(v);
			}
			Op::StInd(code) => {
				let v = self.pop();
				let r = self.pop();
				ck!(fi, pc, self.stind(*code, r, v));
			}
			Op::LdFld(slot) => {
				let o = self.pop();
				let o = self.deref(o);
				let v = match o {
					Value::Obj(id) => match self.heap.get(id) {
						HeapObj::Object { f, .. } | HeapObj::Struct { f, .. } => f.get(*slot as usize).copied(),
						HeapObj::Boxed { v, .. } => self.fields_of(*v).and_then(|f| f.get(*slot as usize).copied()),
						_ => None,
					},
					_ => None,
				};
				match v {
					Some(v) => self.stack.push(v),
					None => {
						let e = self.nre();
						bail!(fi, pc, e)
					}
				}
			}
			Op::LdFldA(slot) => {
				let o = self.pop();
				let o = self.deref(o);
				let cell = match o {
					Value::Obj(id) => match self.heap.get(id) {
						HeapObj::Object { .. } | HeapObj::Struct { .. } => Some(id),
						HeapObj::Boxed { v: Value::Obj(inner), .. } => Some(*inner),
						_ => None,
					},
					_ => None,
				};
				match cell {
					Some(c) => self.stack.push(Value::Ptr(Ptr::Field(c, *slot))),
					None => {
						let e = self.nre();
						bail!(fi, pc, e)
					}
				}
			}
			Op::StFld(slot, c) => {
				let v = self.pop();
				let o = self.pop();
				let o = self.deref(o);
				let cell = match o {
					Value::Obj(id) => match self.heap.get(id) {
						HeapObj::Object { .. } | HeapObj::Struct { .. } => Some(id),
						HeapObj::Boxed { v: Value::Obj(inner), .. } => Some(*inner),
						_ => None,
					},
					_ => None,
				};
				match cell {
					Some(cid) => {
						let v = coerce(self, *c, v);
						if let HeapObj::Object { f, .. } | HeapObj::Struct { f, .. } = self.heap.get_mut(cid) {
							if let Some(s) = f.get_mut(*slot as usize) {
								*s = v;
							}
						}
					}
					None => {
						let e = self.nre();
						bail!(fi, pc, e)
					}
				}
			}
			Op::LdSFld { f, pop } => {
				let (t, slot) = (self.fields[*f as usize].decl, self.fields[*f as usize].slot);
				if self.t(t).cctor_state != 2 {
					self.frames[fi].pc = pc;
					ck!(fi, pc, self.ensure_cctor(t));
				}
				if *pop {
					self.stack.pop();
				}
				let fd = &self.fields[*f as usize];
				let v = match (fd.is_literal(), fd.constant) {
					(true, Some(c)) => c,
					_ => self.t(t).statics.get(slot as usize).copied().unwrap_or(Value::Null),
				};
				self.stack.push(v);
			}
			Op::LdSFldA { f, pop } => {
				let (t, slot) = (self.fields[*f as usize].decl, self.fields[*f as usize].slot);
				if self.t(t).cctor_state != 2 {
					self.frames[fi].pc = pc;
					ck!(fi, pc, self.ensure_cctor(t));
				}
				if *pop {
					self.stack.pop();
				}
				self.stack.push(Value::Ptr(Ptr::Static(t, slot)));
			}
			Op::StSFld { f, coerce: c, pop } => {
				let (t, slot) = (self.fields[*f as usize].decl, self.fields[*f as usize].slot);
				if self.t(t).cctor_state != 2 {
					self.frames[fi].pc = pc;
					ck!(fi, pc, self.ensure_cctor(t));
				}
				let v = self.pop();
				if *pop {
					self.stack.pop();
				}
				let v = coerce(self, *c, v);
				if let Some(s) = self.tm(t).statics.get_mut(slot as usize) {
					*s = v;
				}
			}
			Op::Call { m, n, ret } | Op::CallVirt { m, n, ret, .. } => {
				self.frames[fi].pc = pc;
				if self.heap.want_gc {
					self.maybe_collect();
				}
				let mut m = *m;
				let n = *n as usize;
				let at = self.stack.len() - n;
				if let Op::CallVirt { constrained, .. } = op {
					let mut slf = self.stack[at];
					if let Some(ct) = *constrained {
						if !self.t(ct).is_value_type() {
							slf = self.deref(slf);
							self.stack[at] = slf;
						} else {
							let imp = self.resolve_virtual(ct, m);
							if self.m(imp).decl == ct {
								m = imp;
							} else {
								let v = self.deref(slf);
								slf = self.box_(v, ct);
								self.stack[at] = slf;
							}
						}
					}
					if slf.is_null() {
						let e = self.nre();
						bail!(fi, pc, e)
					}
					let decl = self.m(m).decl;
					if !matches!(slf, Value::Ptr(_)) && (self.m(m).is_virtual() || self.t(decl).is_interface()) {
						if let Some(st) = self.type_of(slf) {
							m = self.resolve_virtual(st, m);
						}
						let d2 = self.m(m).decl;
						if self.t(d2).is_value_type() && self.is_boxed(slf) {
							self.stack[at] = Value::Ptr(Ptr::Box(slf.obj().unwrap()));
						}
						if self.m(m).is_abstract() {
							let mn = self.method_full_name(m);
							let tn = self.type_of(slf).map(|t| self.full_name(t)).unwrap_or_default();
							let e = self.exception("System.EntryPointNotFoundException", Some(&format!("No implementation of {mn} on {tn}.")));
							bail!(fi, pc, e)
						}
					}
				} else {
					let decl = self.m(m).decl;
					if self.m(m).is_static() {
						if self.t(decl).cctor_state != 2 {
							ck!(fi, pc, self.ensure_cctor(decl));
						}
					} else if n > 0 && self.t(decl).is_value_type() && self.is_boxed(self.stack[at]) {
						self.stack[at] = Value::Ptr(Ptr::Box(self.stack[at].obj().unwrap()));
					}
				}
				if self.is_native_target(m) {
					let mut buf = [Value::Null; 8];
					let r = if n <= 8 {
						buf[..n].copy_from_slice(&self.stack[at..]);
						self.stack.truncate(at);
						self.call_native(m, &buf[..n])
					} else {
						let a: Vec<Value> = self.stack.split_off(at);
						self.call_native(m, &a)
					};
					let r = ck!(fi, pc, r);
					if *ret {
						self.stack.push(r);
					}
					{ *pcr = pc; return Flow::Next; }
				}
				if self.m(m).is_abstract() {
					let mn = self.method_full_name(m);
					let e = self.exception("System.EntryPointNotFoundException", Some(&format!("abstract method {mn} called")));
					bail!(fi, pc, e)
				}
				ck!(fi, pc, self.push_frame(m, n));
				{ *pcr = pc; return Flow::Frame; }
			}
			Op::NewObj { m, n } => {
				self.frames[fi].pc = pc;
				if self.heap.want_gc {
					self.maybe_collect();
				}
				let m = *m;
				let n = *n as usize;
				let t = self.m(m).decl;
				if self.t(t).cctor_state != 2 {
					ck!(fi, pc, self.ensure_cctor(t));
				}
				let at = self.stack.len() - n;
				let tk = self.t(t).kind;
				if tk == TypeKind::Array {
					let a = self.stack.split_off(at);
					let v = self.new_multi_dim(t, &a);
					self.stack.push(v);
					{ *pcr = pc; return Flow::Next; }
				}
				if t == self.wk.string {
					let mut a = vec![Value::Null];
					a.extend(self.stack.split_off(at));
					let r = ck!(fi, pc, self.call_native(m, &a));
					self.stack.push(r);
					{ *pcr = pc; return Flow::Next; }
				}
				if self.t(t).is_delegate && self.is_native_target(m) {
					let a = self.stack.split_off(at);
					let d = Value::Obj(self.new_object(t));
					self.init_delegate(d, a.first().copied().unwrap_or(Value::Null), a.get(1).copied().unwrap_or(Value::Null));
					self.stack.push(d);
					{ *pcr = pc; return Flow::Next; }
				}
				let (ctor, holder) = if self.t(t).is_value_type() {
					let dv = self.default_value(t);
					(Value::Obj(self.heap.alloc(HeapObj::Cell(dv))), true)
				} else {
					(Value::Obj(self.new_object(t)), false)
				};
				let this_arg = if holder { Value::Ptr(Ptr::Box(ctor.obj().unwrap())) } else { ctor };
				if self.is_native_target(m) {
					let mut a = Vec::with_capacity(n + 1);
					a.push(this_arg);
					a.extend_from_slice(&self.stack[at..]);
					self.stack.truncate(at);
					self.temp_roots.push(ctor);
					let r = self.call_native(m, &a);
					self.temp_roots.pop();
					ck!(fi, pc, r);
					let v = if holder { self.load(Ptr::Box(ctor.obj().unwrap())) } else { ctor };
					self.stack.push(v);
					{ *pcr = pc; return Flow::Next; }
				}
				self.stack.insert(at, this_arg);
				ck!(fi, pc, self.push_frame(m, n + 1));
				let f = self.frames.last_mut().unwrap();
				f.is_ctor = true;
				f.ctor = ctor;
				f.holder = holder;
				{ *pcr = pc; return Flow::Frame; }
			}
			Op::CallI { n, ret } => {
				self.frames[fi].pc = pc;
				let fp = self.pop();
				let at = self.stack.len() - *n as usize;
				let a = self.stack.split_off(at);
				let Value::Fn(m) = fp else {
					let e = self.exception("System.NotSupportedException", Some("calli on an unmanaged pointer is not supported."));
					bail!(fi, pc, e)
				};
				let r = ck!(fi, pc, self.invoke(m, &a));
				if *ret {
					self.stack.push(r);
				}
			}
			Op::Ret { has, coerce: c } => {
				let v = if *has {
					let v = self.pop();
					if *c == C_NONE { v } else { coerce(self, *c, v) }
				} else {
					Value::Null
				};
				let f = self.frames.pop().unwrap();
				self.stack.truncate(f.args as usize);
				let result = if f.is_ctor {
					if f.holder { self.load(Ptr::Box(f.ctor.obj().unwrap())) } else { f.ctor }
				} else {
					v
				};
				if self.frames.len() == base {
					return Flow::Ret(result);
				}
				if f.is_ctor || *has {
					self.stack.push(result);
				}
				{ *pcr = pc; return Flow::Frame; }
			}
			Op::Box(t) => {
				let v = self.pop();
				let b = self.box_(v, *t);
				self.stack.push(b);
			}
			Op::Unbox(t) => {
				let v = self.pop();
				let r = ck!(fi, pc, self.unbox_ref(v, *t));
				self.stack.push(r);
			}
			Op::UnboxAny(t) => {
				let v = self.pop();
				let r = ck!(fi, pc, self.unbox_value(v, *t));
				self.stack.push(r);
			}
			Op::CastClass(t) => {
				let v = *self.stack.last().unwrap_or(&Value::Null);
				if !v.is_null() && !self.is_instance(v, *t) {
					let e = self.invalid_cast(v, *t);
					bail!(fi, pc, e)
				}
			}
			Op::IsInst(t) => {
				let v = self.pop();
				let r = if !v.is_null() && self.is_instance(v, *t) { v } else { Value::Null };
				self.stack.push(r);
			}
			Op::NewArr(t) => {
				let n = self.pop();
				let n = match n {
					Value::I8(x) => x,
					Value::F(x) => x as i64,
					other => other.i4() as i64,
				};
				let a = ck!(fi, pc, self.new_array(*t, n));
				self.stack.push(a);
			}
			Op::LdLen => {
				let a = self.pop();
				match self.arr(a) {
					Some(arr) => {
						let n = arr.data.len() as i32;
						self.stack.push(Value::I4(n));
					}
					None => {
						let e = self.nre();
						bail!(fi, pc, e)
					}
				}
			}
			Op::LdElem | Op::LdElemA => {
				let idx = self.pop().i8();
				let a = self.pop();
				let r = match self.arr(a) {
					None => Err(true),
					Some(arr) => {
						if idx < 0 || idx as usize >= arr.data.len() {
							Err(false)
						} else if matches!(op, Op::LdElem) {
							Ok(arr.data.get(idx as usize))
						} else {
							Ok(Value::Ptr(Ptr::Elem(a.obj().unwrap(), idx as u32)))
						}
					}
				};
				match r {
					Ok(v) => self.stack.push(v),
					Err(null) => {
						let e = if null { self.nre() } else { self.ioor() };
						bail!(fi, pc, e)
					}
				}
			}
			Op::StElem(_) => {
				let v = self.pop();
				let idx = self.pop().i8();
				let a = self.pop();
				let (len, elem, typed) = match self.arr(a) {
					Some(arr) => (arr.data.len(), arr.elem, arr.data.is_typed()),
					None => {
						let e = self.nre();
						bail!(fi, pc, e)
					}
				};
				if idx < 0 || idx as usize >= len {
					let e = self.ioor();
					bail!(fi, pc, e)
				}
				let v = if !typed {
					if !v.is_null() && !self.t(elem).is_value_type() && elem != self.wk.object && !self.is_instance(v, elem) {
						let e = self.exception("System.ArrayTypeMismatchException", Some("Attempted to access an element as a type incompatible with the array."));
						bail!(fi, pc, e)
					}
					self.copy_val(v)
				} else {
					v
				};
				if let Some(arr) = self.arr_mut(a) {
					arr.data.set(idx as usize, v);
				}
			}
			Op::Throw => {
				let o = self.pop();
				let Value::Obj(oid) = o else {
					let e = self.nre();
					bail!(fi, pc, e)
				};
				self.frames[fi].pc = pc;
				if self.is_plain_object(oid) {
					let st = self.stack_trace();
					self.ex_state(oid).stack_trace = Some(st);
				}
				return Flow::Err(Throw::Ex(oid));
			}
			Op::Rethrow(idx) => {
				let owner = self.frames[fi].owner as usize;
				let o = if *idx >= 0 { self.frames[owner].caught.iter().find(|(i, _)| *i as i32 == *idx).map(|x| x.1) } else { None };
				let e = match o {
					Some(Value::Obj(o)) => Throw::Ex(o),
					_ => self.exception("System.InvalidProgramException", Some("rethrow outside of a catch handler")),
				};
				bail!(fi, pc, e)
			}
			Op::Leave { target, fin } => {
				let sp = self.frames[fi].sp as usize;
				self.stack.truncate(sp);
				for &ci in fin.iter() {
					let h = body.clauses[ci as usize].h_start;
					self.frames[fi].pc = h + 1;
					let r = self.run_funclet(fi, h, 1, Value::Null);
					if let Err(e) = r {
						return Flow::Err(e);
					}
				}
				if *target < pc && self.heap.want_gc {
					self.frames[fi].pc = *target;
					self.maybe_collect();
				}
				pc = *target;
			}
			Op::EndFinally | Op::EndFilter => {
				let v = if matches!(op, Op::EndFilter) { self.pop() } else { Value::Null };
				let f = self.frames.pop().unwrap();
				self.stack.truncate(f.sp as usize);
				if self.frames.len() == base {
					return Flow::Ret(v);
				}
				{ *pcr = pc; return Flow::Frame; }
			}
			Op::LdToken(k) => {
				let v = match *k {
					TokKind::Type(t) => self.handle_struct("System.RuntimeTypeHandle", Host::Type(t)),
					TokKind::Field(f) => self.handle_struct("System.RuntimeFieldHandle", Host::Field(f)),
					TokKind::Method(m) => self.handle_struct("System.RuntimeMethodHandle", Host::Method(m)),
				};
				self.stack.push(v);
			}
			Op::LdFtn(m) => self.stack.push(Value::Fn(*m)),
			Op::LdVirtFtn(m) => {
				let o = self.pop();
				if o.is_null() {
					let e = self.nre();
					bail!(fi, pc, e)
				}
				let r = match self.type_of(o) {
					Some(st) => self.resolve_virtual(st, *m),
					None => *m,
				};
				self.stack.push(Value::Fn(r));
			}
			Op::InitObj(t) => {
				let r = self.pop();
				if let Value::Ptr(p) = r {
					let d = self.default_value(*t);
					self.store(p, d);
				}
			}
			Op::LdObj(_) => {
				let r = self.pop();
				let v = match r {
					Value::Ptr(p) => self.load(p),
					_ => ck!(fi, pc, self.ldind(ind::I4, r)),
				};
				self.stack.push(v);
			}
			Op::StObj(_, c) => {
				let v = self.pop();
				let r = self.pop();
				match r {
					Value::Ptr(p) => {
						let v = coerce(self, *c, v);
						self.store(p, v);
					}
					Value::Null => {
						let e = self.nre();
						bail!(fi, pc, e)
					}
					_ => {}
				}
			}
			Op::CpObj => {
				let src = self.pop();
				let dst = self.pop();
				if let (Value::Ptr(s), Value::Ptr(d)) = (src, dst) {
					let v = self.load(s);
					let v = self.copy_val(v);
					self.store(d, v);
				} else {
					let e = self.nre();
					bail!(fi, pc, e)
				}
			}
			Op::SizeOf(n) => self.stack.push(Value::I4(*n)),
			Op::LocAlloc => {
				self.pop();
				let e = self.exception("System.NotSupportedException", Some("stackalloc is not supported by vibeCLR."));
				bail!(fi, pc, e)
			}
			Op::Error(e) => {
				let ex = match &e.ty {
					Some(t) => {
						let msg = self.new_string(&utf16(&e.msg));
						self.exception_v(t, Some(msg), Value::Null)
					}
					None => self.exception("System.InvalidProgramException", Some(&e.msg)),
				};
				bail!(fi, pc, ex)
			}
		}
		*pcr = pc;
		Flow::Next
	}
}
