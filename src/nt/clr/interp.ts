// CIL execution engine. Each managed thread keeps an explicit frame stack so the main
// thread can stop between instructions, hand control back to the Win32 HLE frame loop
// (window messages, console input, time slices) and resume later. Native methods may
// return a Promise (awaited) or PENDING (re-issued after yielding). Exception handling
// follows the two-pass model: catch and filter clauses are searched first, then finally
// and fault blocks run innermost first as funclet frames sharing the method's locals.

import { CompileError, O, coerce, compileMethod } from './compiler';
import type { CClause, CompiledBody, Instr } from './compiler';
import { binop, compare, convert, truthy, unop } from './numeric';
import type { NumFault } from './numeric';
import type { ClrRuntime } from './runtime';
import type { RuntimeMethod, RuntimeType } from './types';
import {
	BoxRef,
	Boxed,
	FnPtr,
	ManagedArray,
	ManagedException,
	ManagedObject,
	PENDING,
	Ref,
	SlotRef,
	StructValue,
} from './values';

export const YIELD = Symbol('clr.yield');

// Environment.Exit unwinds everything without running managed handlers
export class ClrExit extends Error {
	code: number;

	constructor(code: number) {
		super(`exit ${code}`);
		this.code = code;
	}
}

export interface Frame {
	m: RuntimeMethod;
	body: CompiledBody;
	ins: Instr[];
	pc: number;
	args: any[];
	locals: any[];
	stack: any[];
	caught: any[] | null;
	// 0 normal, 1 finally/fault funclet, 2 filter funclet
	funclet: number;
	ctorObj: any;
	ctorHolder: { v: any } | null;
	isCtor: boolean;
}

let nextThreadId = 1;

export class ClrThread {
	readonly id = nextThreadId++;
	frames: Frame[] = [];
	done = false;
	result: any = undefined;
	error: any = null;
	wakeAt = 0;
	waitReason = '';
	background = false;
	managed: ManagedObject | null = null;
	name: string | null = null;
	start: (() => void) | null = null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Interpreter {
	readonly rt: ClrRuntime;
	threads: ClrThread[] = [];
	currentThread: ClrThread;
	mainThread: ClrThread;
	private budget = 4096;
	deadline = Number.POSITIVE_INFINITY;
	nesting = 0;
	instructions = 0;
	private readonly fault: NumFault;

	constructor(rt: ClrRuntime) {
		this.rt = rt;
		this.mainThread = new ClrThread();
		this.mainThread.name = 'Main Thread';
		this.currentThread = this.mainThread;
		this.threads.push(this.mainThread);
		this.fault = (kind) => {
			if (kind === 'div0') throw rt.exception('System.DivideByZeroException', 'Attempted to divide by zero.');
			if (kind === 'overflow') throw rt.exception('System.OverflowException', 'Arithmetic operation resulted in an overflow.');
			throw rt.exception('System.ArithmeticException', 'Overflow or underflow in the arithmetic operation.');
		};
	}

	compile(m: RuntimeMethod): CompiledBody {
		if (!m.compiled) m.compiled = compileMethod(this.rt, m);
		return m.compiled;
	}

	makeFrame(m: RuntimeMethod, args: any[]): Frame {
		const body = this.compile(m);
		const locals = body.localTemplate.slice();
		for (const i of body.structLocals) locals[i] = this.rt.newStruct(body.localTypes[i]);
		for (let i = 0; i < args.length; i++) {
			const a = args[i];
			if (a instanceof StructValue) args[i] = a.clone();
		}
		return {
			m,
			body,
			ins: body.ins,
			pc: 0,
			args,
			locals,
			stack: [],
			caught: null,
			funclet: 0,
			ctorObj: null,
			ctorHolder: null,
			isCtor: false,
		};
	}

	// runs a managed method to completion from TypeScript (nested, never yields)
	async invoke(m: RuntimeMethod, args: any[]): Promise<any> {
		if (this.isNativeTarget(m)) {
			for (;;) {
				const r = await this.callNative(m, args);
				if (r !== PENDING) return r;
				await sleep(10);
			}
		}
		if (m.isAbstract) throw this.rt.exception('System.EntryPointNotFoundException', `abstract method ${m.fullName} called`);
		const th = this.currentThread;
		const base = th.frames.length;
		th.frames.push(this.makeFrame(m, args.slice()));
		this.nesting++;
		try {
			return await this.run(th, base, false);
		} finally {
			this.nesting--;
		}
	}

	isNativeTarget(m: RuntimeMethod): boolean {
		return m.native !== null || m.pinvoke !== null || (m.isRuntimeImpl && m.declType.isDelegate) || (m.declType.assembly?.md == null && !m.native);
	}

	callNative(m: RuntimeMethod, args: any[]): any {
		if (m.native) return m.native(this.rt, args, m);
		if (m.pinvoke) {
			const pinvoke = this.rt.services.pinvoke as ((m: RuntimeMethod, args: any[]) => any) | undefined;
			if (!pinvoke) throw this.rt.exception('System.DllNotFoundException', `Unable to load DLL '${m.pinvoke.dll}': no Win32 host attached.`);
			return pinvoke(m, args);
		}
		if (m.declType.isDelegate) {
			if (m.name === '.ctor') return this.rt.initDelegate(args[0], args[1], args[2]);
			if (m.name === 'Invoke') return this.rt.invokeDelegate(args[0], args.slice(1));
			if (m.name === 'BeginInvoke' || m.name === 'EndInvoke') {
				throw this.rt.exception('System.NotSupportedException', 'Asynchronous delegate invocation is not supported.');
			}
		}
		throw this.rt.exception('System.MissingMethodException', `No implementation for ${m.fullName}.`);
	}

	async ensureCctor(t: RuntimeType): Promise<void> {
		if (t.cctorState !== 0) return;
		t.cctorState = 1;
		t.ensureLoaded();
		this.rt.initLazyStatics(t);
		const cc = t.methods.find((x) => x.name === '.cctor' && x.isStatic);
		if (cc) {
			try {
				await this.invoke(cc, []);
			} catch (e) {
				t.cctorState = 2;
				if (e instanceof ManagedException) {
					throw this.rt.exception('System.TypeInitializationException', `The type initializer for '${t.fullName}' threw an exception.`, e.obj);
				}
				throw e;
			}
		}
		t.cctorState = 2;
	}

	nre(): ManagedException {
		return this.rt.exception('System.NullReferenceException', 'Object reference not set to an instance of an object.');
	}

	private ioor(): ManagedException {
		return this.rt.exception('System.IndexOutOfRangeException', 'Index was outside the bounds of the array.');
	}

	// converts JS errors raised inside the engine into managed exceptions
	toManaged(e: any): ManagedException {
		if (e instanceof ManagedException) return e;
		if (e instanceof ClrExit) throw e;
		if (e instanceof CompileError) return this.rt.exception('System.InvalidProgramException', e.message);
		if (e instanceof TypeError && /null|undefined/.test(String(e.message))) {
			const ex = this.nre();
			this.rt.host.log?.(`[clr] null dereference: ${e.message}`);
			return ex;
		}
		if (e instanceof RangeError && /Maximum call stack/.test(String(e.message))) {
			return this.rt.exception('System.StackOverflowException', 'Operation caused a stack overflow.');
		}
		const msg = e instanceof Error ? `${e.message}` : String(e);
		this.rt.host.log?.(`[clr] internal error: ${e instanceof Error ? e.stack : msg}`);
		return this.rt.exception('System.ExecutionEngineException', `vibeCLR internal error: ${msg}`);
	}

	stackTraceOf(th: ClrThread): string {
		const lines: string[] = [];
		for (let i = th.frames.length - 1; i >= 0; i--) {
			const f = th.frames[i];
			if (f.funclet) continue;
			const params = f.m.paramTypes.map((t) => t.name || t.fullName).join(', ');
			lines.push(`   at ${f.m.declType.fullName}.${f.m.name}(${params})`);
		}
		return lines.join('\r\n');
	}

	// runs th until its frame stack shrinks to base; returns the last return value, or YIELD
	async run(th: ClrThread, base: number, allowYield: boolean): Promise<any> {
		const rt = this.rt;
		for (;;) {
			try {
				return await this.loop(th, base, allowYield);
			} catch (e0) {
				if (e0 instanceof ClrExit) throw e0;
				let ex: any = e0;
				for (;;) {
					const mex = this.toManaged(ex);
					const st = rt.exState(mex.obj);
					if (!st.stackTrace) st.stackTrace = this.stackTraceOf(th);
					try {
						await this.dispatchException(th, mex, base);
						break;
					} catch (e2) {
						if (e2 instanceof ClrExit) throw e2;
						if (th.frames.length <= base) throw e2;
						ex = e2;
					}
				}
			}
		}
	}

	private async dispatchException(th: ClrThread, ex: ManagedException, base: number): Promise<void> {
		const obj = ex.obj;
		let foundDepth = -1;
		let found: CClause | null = null;
		for (let d = th.frames.length - 1; d >= base && !found; d--) {
			const fr = th.frames[d];
			if (fr.funclet === 2) break;
			const pc = fr.pc - 1;
			for (const c of fr.body.clauses) {
				if (pc < c.tryStart || pc >= c.tryEnd) continue;
				if (c.kind === 0) {
					if (c.catchType && this.rt.isInstance(obj, c.catchType)) {
						found = c;
						foundDepth = d;
						break;
					}
				} else if (c.kind === 1) {
					if (await this.runFilter(th, fr, c, obj)) {
						found = c;
						foundDepth = d;
						break;
					}
				}
			}
		}
		const stop = found ? foundDepth : base;
		for (let d = th.frames.length - 1; d >= stop; d--) {
			const fr = th.frames[d];
			if (fr.funclet === 2) break;
			const pc = fr.pc - 1;
			const pending: CClause[] = [];
			for (const c of fr.body.clauses) {
				if (found && d === foundDepth && c === found) break;
				if ((c.kind === 2 || c.kind === 4) && pc >= c.tryStart && pc < c.tryEnd) pending.push(c);
			}
			for (const c of pending) {
				th.frames.length = d + 1;
				fr.pc = c.hStart + 1;
				fr.stack.length = 0;
				await this.runFunclet(th, fr, c.hStart, 1, null);
			}
		}
		if (found) {
			th.frames.length = foundDepth + 1;
			const fr = th.frames[foundDepth];
			fr.stack.length = 0;
			fr.stack.push(obj);
			fr.pc = found.hStart;
			if (!fr.caught) fr.caught = [];
			fr.caught[found.idx] = obj;
			return;
		}
		th.frames.length = base;
		throw ex;
	}

	private async runFilter(th: ClrThread, fr: Frame, c: CClause, obj: any): Promise<boolean> {
		try {
			const r = await this.runFunclet(th, fr, c.filterStart, 2, obj);
			return truthy(r);
		} catch (e) {
			if (e instanceof ClrExit) throw e;
			return false;
		}
	}

	private async runFunclet(th: ClrThread, parent: Frame, start: number, kind: number, exObj: any): Promise<any> {
		const f: Frame = {
			m: parent.m,
			body: parent.body,
			ins: parent.ins,
			pc: start,
			args: parent.args,
			locals: parent.locals,
			stack: kind === 2 ? [exObj] : [],
			caught: parent.caught,
			funclet: kind,
			ctorObj: null,
			ctorHolder: null,
			isCtor: false,
		};
		const base = th.frames.length;
		th.frames.push(f);
		this.nesting++;
		try {
			return await this.run(th, base, false);
		} finally {
			this.nesting--;
			if (parent.caught !== f.caught) parent.caught = f.caught;
		}
	}

	private loop(th: ClrThread, base: number, allowYield: boolean): Promise<any> | any {
		return this.loopImpl(th, base, allowYield);
	}

	private async loopImpl(th: ClrThread, base: number, allowYield: boolean): Promise<any> {
		const rt = this.rt;
		const frames = th.frames;
		outer: for (;;) {
			const f = frames[frames.length - 1];
			const ins = f.ins;
			const stack = f.stack;
			for (;;) {
				if (allowYield && --this.budget <= 0) {
					this.budget = 4096;
					if (performance.now() >= this.deadline) return YIELD;
				}
				this.instructions++;
				const i = ins[f.pc++];
				switch (i.op) {
					case O.NOP:
						break;
					case O.LDARG:
						stack.push(f.args[i.a]);
						break;
					case O.LDARGA:
						stack.push(new SlotRef(f.args, i.a));
						break;
					case O.STARG:
						f.args[i.a] = coerce(i.b, stack.pop());
						break;
					case O.LDLOC:
						stack.push(f.locals[i.a]);
						break;
					case O.LDLOCA:
						stack.push(new SlotRef(f.locals, i.a));
						break;
					case O.STLOC:
						f.locals[i.a] = coerce(i.b, stack.pop());
						break;
					case O.LDNULL:
						stack.push(null);
						break;
					case O.LDC:
					case O.LDSTR:
						stack.push(i.a);
						break;
					case O.DUP:
						stack.push(stack[stack.length - 1]);
						break;
					case O.POP:
						stack.pop();
						break;
					case O.BR:
						f.pc = i.a;
						break;
					case O.BRFALSE:
						if (!truthy(stack.pop())) f.pc = i.a;
						break;
					case O.BRTRUE:
						if (truthy(stack.pop())) f.pc = i.a;
						break;
					case O.BCMP: {
						const b = stack.pop();
						const a = stack.pop();
						if (compare(i.b, i.c, a, b)) f.pc = i.a;
						break;
					}
					case O.CMP: {
						const b = stack.pop();
						const a = stack.pop();
						stack.push(compare(i.a, i.b, a, b) ? 1 : 0);
						break;
					}
					case O.SWITCH: {
						const v = Number(stack.pop()) >>> 0;
						if (v < i.a.length) f.pc = i.a[v];
						break;
					}
					case O.BIN: {
						const b = stack.pop();
						const a = stack.pop();
						stack.push(binop(i.a, i.b, a, b, this.fault));
						break;
					}
					case O.UN:
						stack.push(unop(i.a, i.b, stack.pop()));
						break;
					case O.CONV:
						stack.push(convert(i.a, i.b, i.c, stack.pop(), this.fault));
						break;
					case O.CKFINITE: {
						const v = stack[stack.length - 1];
						if (!Number.isFinite(v)) throw rt.exception('System.ArithmeticException', 'Function does not accept floating point Not-a-Number values.');
						break;
					}
					case O.LDIND:
						stack.push(this.ldind(i.a, stack.pop()));
						break;
					case O.STIND: {
						const v = stack.pop();
						this.stind(i.a, stack.pop(), v);
						break;
					}
					case O.LDFLD: {
						let o = stack.pop();
						if (o instanceof Ref) o = o.get();
						if (o === null || o === undefined) throw this.nre();
						if (o instanceof Boxed) o = o.v;
						stack.push(o.f[i.a.slot]);
						break;
					}
					case O.LDFLDA: {
						let o = stack.pop();
						if (o instanceof Ref) o = o.get();
						if (o === null || o === undefined) throw this.nre();
						if (o instanceof Boxed) o = o.v;
						stack.push(new SlotRef(o.f, i.a.slot));
						break;
					}
					case O.STFLD: {
						const v = stack.pop();
						let o = stack.pop();
						if (o instanceof Ref) o = o.get();
						if (o === null || o === undefined) throw this.nre();
						if (o instanceof Boxed) o = o.v;
						o.f[i.a.slot] = coerce(i.b, v);
						break;
					}
					case O.LDSFLD:
					case O.LDSFLDA:
					case O.STSFLD: {
						if (i.c === 1 && i.op !== O.STSFLD) stack.pop();
						const fld = i.a;
						const t = fld.declType;
						if (t.cctorState !== 2) await this.ensureCctor(t);
						if (i.op === O.LDSFLD) stack.push(fld.isLiteral && fld.constant !== undefined ? fld.constant : t.statics[fld.slot]);
						else if (i.op === O.LDSFLDA) stack.push(new SlotRef(t.statics, fld.slot));
						else {
							const v = stack.pop();
							if (i.c === 1) stack.pop();
							t.statics[fld.slot] = coerce(i.b, v);
						}
						break;
					}
					case O.CALL:
					case O.CALLVIRT:
					case O.NEWOBJ: {
						let m: RuntimeMethod = i.a;
						const n: number = i.b;
						const args = n === 0 ? [] : stack.splice(stack.length - n, n);
						let ctorObj: any = null;
						let ctorHolder: { v: any } | null = null;
						if (i.op === O.NEWOBJ) {
							const t = m.declType;
							if (t.cctorState !== 2) await this.ensureCctor(t);
							if (t.kind === 'array') {
								stack.push(this.newMultiDim(t, args));
								break;
							}
							if (t.defName === 'System.String') {
								let r = this.callNative(m, [null, ...args]);
								if (r instanceof Promise) r = await r;
								stack.push(r);
								break;
							}
							if (t.isDelegate && this.isNativeTarget(m)) {
								const d = rt.newObject(t);
								rt.initDelegate(d, args[0], args[1]);
								stack.push(d);
								break;
							}
							if (t.isValueType) {
								ctorHolder = { v: rt.defaultValue(t) };
								args.unshift(new BoxRef(ctorHolder));
							} else {
								ctorObj = rt.newObject(t);
								args.unshift(ctorObj);
							}
						} else if (i.op === O.CALLVIRT) {
							let self = args[0];
							if (i.c) {
								// constrained. prefix: self is a managed pointer to a value of type i.c
								const ct: RuntimeType = i.c;
								if (!ct.isValueType) {
									self = self instanceof Ref ? self.get() : self;
									args[0] = self;
								} else {
									const impl = rt.resolveVirtual(ct, m);
									if (impl.declType === ct || (impl.declType.genericDef && impl.declType === ct)) {
										m = impl;
									} else {
										const v = self instanceof Ref ? self.get() : self;
										self = rt.box(v, ct);
										args[0] = self;
									}
								}
							}
							if (self === null || self === undefined) throw this.nre();
							if (!(self instanceof Ref) && (m.isVirtual || m.declType.isInterface)) {
								const st = rt.typeOf(self);
								if (st) m = rt.resolveVirtual(st, m);
								if (m.declType.isValueType && self instanceof Boxed) args[0] = new BoxRef(self);
								if (m.isAbstract) throw rt.exception('System.EntryPointNotFoundException', `No implementation of ${m.fullName} on ${st?.fullName}.`);
							}
						} else if (m.isStatic) {
							const t = m.declType;
							if (t.cctorState !== 2) await this.ensureCctor(t);
						} else if (m.declType.isValueType && args[0] instanceof Boxed) {
							args[0] = new BoxRef(args[0]);
						}
						if (this.isNativeTarget(m)) {
							let r = this.callNative(m, args);
							if (r instanceof Promise) r = await r;
							if (r === PENDING) {
								if (i.op === O.NEWOBJ) args.shift();
								if (allowYield && this.nesting === 0) {
									for (const a of args) stack.push(a);
									f.pc--;
									return YIELD;
								}
								for (;;) {
									await sleep(10);
									const again = i.op === O.NEWOBJ ? [ctorObj ?? new BoxRef(ctorHolder!), ...args] : args;
									let r2 = this.callNative(m, again);
									if (r2 instanceof Promise) r2 = await r2;
									if (r2 !== PENDING) {
										r = r2;
										break;
									}
								}
							}
							if (i.op === O.NEWOBJ) stack.push(ctorHolder ? ctorHolder.v : ctorObj);
							else if (i.r) stack.push(r === undefined ? null : r);
							break;
						}
						if (m.isAbstract) throw rt.exception('System.EntryPointNotFoundException', `abstract method ${m.fullName} called`);
						const nf = this.makeFrame(m, args);
						if (i.op === O.NEWOBJ) {
							nf.isCtor = true;
							nf.ctorObj = ctorObj;
							nf.ctorHolder = ctorHolder;
						}
						frames.push(nf);
						continue outer;
					}
					case O.CALLI: {
						const fp = stack.pop();
						const args = i.a === 0 ? [] : stack.splice(stack.length - i.a, i.a);
						if (!(fp instanceof FnPtr)) throw rt.exception('System.NotSupportedException', 'calli on an unmanaged pointer is not supported.');
						const r = await this.invoke(fp.m, args);
						if (i.b) stack.push(r);
						break;
					}
					case O.RET: {
						const v = i.a ? coerce(i.b, stack.pop()) : undefined;
						frames.pop();
						const result = f.isCtor ? (f.ctorHolder ? f.ctorHolder.v : f.ctorObj) : v;
						if (frames.length === base) return result;
						if (f.isCtor || i.a) frames[frames.length - 1].stack.push(result);
						continue outer;
					}
					case O.BOX:
						stack.push(rt.box(stack.pop(), i.a));
						break;
					case O.UNBOX:
						stack.push(rt.unboxRef(stack.pop(), i.a));
						break;
					case O.UNBOX_ANY:
						stack.push(rt.unboxValue(stack.pop(), i.a));
						break;
					case O.CASTCLASS: {
						const v = stack[stack.length - 1];
						if (v !== null && v !== undefined && !rt.isInstance(v, i.a)) throw rt.invalidCast(v, i.a);
						break;
					}
					case O.ISINST: {
						const v = stack.pop();
						stack.push(v !== null && v !== undefined && rt.isInstance(v, i.a) ? v : null);
						break;
					}
					case O.NEWARR: {
						const n = Number(stack.pop());
						stack.push(rt.newArray(i.a, n));
						break;
					}
					case O.LDLEN: {
						const a = stack.pop();
						if (!a) throw this.nre();
						stack.push(a.data.length);
						break;
					}
					case O.LDELEM: {
						const idx = Number(stack.pop());
						const a: ManagedArray = stack.pop();
						if (!a) throw this.nre();
						if (idx >>> 0 >= a.data.length || idx < 0) throw this.ioor();
						stack.push(a.data[idx]);
						break;
					}
					case O.LDELEMA: {
						const idx = Number(stack.pop());
						const a: ManagedArray = stack.pop();
						if (!a) throw this.nre();
						if (idx >>> 0 >= a.data.length || idx < 0) throw this.ioor();
						stack.push(new SlotRef(a.data, idx));
						break;
					}
					case O.STELEM: {
						const v = stack.pop();
						const idx = Number(stack.pop());
						const a: ManagedArray = stack.pop();
						if (!a) throw this.nre();
						if (idx >>> 0 >= a.data.length || idx < 0) throw this.ioor();
						if (Array.isArray(a.data)) {
							if (v !== null && !a.elem.isValueType && a.elem.defName !== 'System.Object' && !rt.isInstance(v, a.elem)) {
								throw rt.exception('System.ArrayTypeMismatchException', 'Attempted to access an element as a type incompatible with the array.');
							}
							a.data[idx] = v instanceof StructValue ? v.clone() : v;
						} else {
							(a.data as any)[idx] = typeof v === 'bigint' || a.data instanceof BigInt64Array ? BigInt.asIntN(64, BigInt(v)) : v;
						}
						break;
					}
					case O.THROW: {
						const o = stack.pop();
						if (o === null || o === undefined) throw this.nre();
						const st = rt.exState(o);
						st.stackTrace = this.stackTraceOf(th);
						throw new ManagedException(o, rt.exceptionMessage(o));
					}
					case O.RETHROW: {
						const o = f.caught && i.a >= 0 ? f.caught[i.a] : null;
						if (!o) throw rt.exception('System.InvalidProgramException', 'rethrow outside of a catch handler');
						throw new ManagedException(o, rt.exceptionMessage(o));
					}
					case O.LEAVE: {
						stack.length = 0;
						const fin: CClause[] = i.b;
						for (const c of fin) {
							f.pc = c.hStart + 1;
							await this.runFunclet(th, f, c.hStart, 1, null);
						}
						f.pc = i.a;
						break;
					}
					case O.ENDFINALLY:
					case O.ENDFILTER: {
						const v = i.op === O.ENDFILTER ? stack.pop() : undefined;
						frames.pop();
						if (frames.length === base) return v;
						continue outer;
					}
					case O.LDTOKEN:
						stack.push(i.a);
						break;
					case O.LDFTN:
						stack.push(new FnPtr(i.a));
						break;
					case O.LDVIRTFTN: {
						const o = stack.pop();
						if (o === null || o === undefined) throw this.nre();
						const st = rt.typeOf(o);
						stack.push(new FnPtr(st ? rt.resolveVirtual(st, i.a) : i.a));
						break;
					}
					case O.INITOBJ: {
						const r = stack.pop();
						if (r instanceof Ref) r.set(rt.defaultValue(i.a));
						break;
					}
					case O.LDOBJ: {
						const r = stack.pop();
						stack.push(r instanceof Ref ? r.get() : this.ldind(i.a, r));
						break;
					}
					case O.STOBJ: {
						const v = stack.pop();
						const r = stack.pop();
						if (r instanceof Ref) r.set(coerce(i.b, v));
						else if (r === null) throw this.nre();
						break;
					}
					case O.CPOBJ: {
						const src = stack.pop();
						const dst = stack.pop();
						const v = src.get();
						dst.set(v instanceof StructValue ? v.clone() : v);
						break;
					}
					case O.SIZEOF:
						stack.push(i.a);
						break;
					case O.LOCALLOC: {
						stack.pop();
						throw rt.exception('System.NotSupportedException', 'stackalloc is not supported by vibeCLR.');
					}
					case O.ERROR: {
						const e = i.a;
						if (e instanceof ManagedException) throw new ManagedException(rt.exception(e.obj.type.defName, rt.exceptionMessage(e.obj)).obj, e.message);
						throw rt.exception('System.InvalidProgramException', e instanceof Error ? e.message : String(e));
					}
					default:
						throw rt.exception('System.InvalidProgramException', `bad compiled opcode ${i.op}`);
				}
			}
		}
	}

	private newMultiDim(t: RuntimeType, args: any[]): ManagedArray {
		if (args.length === t.rank) return this.rt.newMultiArray(t.elem!, args.map(Number));
		const lengths: number[] = [];
		const lower: number[] = [];
		for (let k = 0; k < t.rank; k++) {
			lower.push(Number(args[k * 2]));
			lengths.push(Number(args[k * 2 + 1]));
		}
		return this.rt.newMultiArray(t.elem!, lengths, lower);
	}

	private ldind(code: any, r: any): any {
		if (r instanceof Ref) {
			const v = r.get();
			switch (code) {
				case 'i1':
					return typeof v === 'number' ? (v << 24) >> 24 : v;
				case 'u1':
					return typeof v === 'number' ? v & 0xff : v;
				case 'i2':
					return typeof v === 'number' ? (v << 16) >> 16 : v;
				case 'u2':
					return typeof v === 'number' ? v & 0xffff : v;
				default:
					return v;
			}
		}
		if (typeof r === 'number') {
			const mem = this.rt.services.mem;
			if (!mem) throw this.nre();
			switch (code) {
				case 'i1':
					return mem.readI8(r);
				case 'u1':
					return mem.readU8(r);
				case 'i2':
					return mem.readI16(r);
				case 'u2':
					return mem.readU16(r);
				case 'i8':
					return mem.readI64(r);
				case 'r4':
					return mem.readF32(r);
				case 'r8':
					return mem.readF64(r);
				default:
					return mem.readI32(r);
			}
		}
		if (r === null || r === undefined) throw this.nre();
		return r;
	}

	private stind(code: string, r: any, v: any): void {
		if (r instanceof Ref) {
			r.set(code === 'r4' ? Math.fround(v) : v);
			return;
		}
		if (typeof r === 'number') {
			const mem = this.rt.services.mem;
			if (!mem) throw this.nre();
			switch (code) {
				case 'i1':
					mem.writeU8(r, v & 0xff);
					return;
				case 'i2':
					mem.writeU16(r, v & 0xffff);
					return;
				case 'i8':
					mem.writeU64(r, BigInt.asUintN(64, BigInt(v)));
					return;
				case 'r4':
					mem.writeF32(r, v);
					return;
				case 'r8':
					mem.writeF64(r, v);
					return;
				default:
					mem.writeU32(r, v >>> 0);
					return;
			}
		}
		throw this.nre();
	}

	// ------------------------------------------------------------ scheduling

	startThread(th: ClrThread, m: RuntimeMethod, args: any[]): void {
		th.frames.push(this.makeFrame(m, args));
		if (!this.threads.includes(th)) this.threads.push(th);
	}

	// runs runnable threads until the deadline; 'done' when the main thread and all
	// foreground threads finished, 'blocked' when every thread waits on something
	async runSlice(deadline: number): Promise<'done' | 'yield' | 'blocked'> {
		this.deadline = deadline;
		for (;;) {
			let progressed = false;
			let anyAlive = false;
			for (const th of [...this.threads]) {
				if (th.done) continue;
				anyAlive = true;
				if (th.wakeAt > Date.now()) continue;
				if (th.frames.length === 0) {
					th.done = true;
					continue;
				}
				th.wakeAt = 0;
				th.waitReason = '';
				this.currentThread = th;
				let r: any;
				try {
					r = await this.run(th, 0, true);
				} catch (e) {
					th.done = true;
					th.error = e;
					this.currentThread = this.mainThread;
					throw e;
				}
				if (r !== YIELD) {
					th.done = true;
					th.result = r;
					progressed = true;
				} else if (th.waitReason === '' && th.wakeAt === 0) {
					progressed = true;
				}
				if (performance.now() >= deadline) {
					this.currentThread = this.mainThread;
					return this.allDone() ? 'done' : 'yield';
				}
			}
			this.currentThread = this.mainThread;
			this.threads = this.threads.filter((t) => !t.done || t === this.mainThread);
			if (this.allDone()) return 'done';
			if (!anyAlive) return 'done';
			if (!progressed) return 'blocked';
		}
	}

	allDone(): boolean {
		if (!this.mainThread.done) return false;
		return this.threads.every((t) => t.done || t.background);
	}

	nextWake(): number {
		let w = Number.POSITIVE_INFINITY;
		for (const t of this.threads) if (!t.done && t.wakeAt > 0) w = Math.min(w, t.wakeAt);
		return w;
	}
}
