// x64 exception unwinding over the images' own .pdata and UNWIND_INFO:
// RtlCaptureContext, RtlLookupFunctionEntry, RtlVirtualUnwind and RtlUnwindEx
// (exported by ntdll, with kernel32 forwarding to them). The MSVC x64 runtime
// walks the stack through these for __report_gsfailure, longjmp, _local_unwind
// and C++ unwinding, so they run for x64 callers (defBoth); on x86 only
// RtlCaptureContext exists and the others fail.

import { CoverageCall, defBoth } from './apiCoverageCore';
import type { GuestMemory } from './memory';

const DLLS = ['ntdll.dll', 'kernel32.dll', 'kernelbase.dll'];

// CONTEXT (AMD64) offsets
const CTX_FLAGS = 0x30;
const CTX_MXCSR = 0x34;
const CTX_SEGCS = 0x38;
const CTX_SEGDS = 0x3a;
const CTX_SEGES = 0x3c;
const CTX_SEGFS = 0x3e;
const CTX_SEGGS = 0x40;
const CTX_SEGSS = 0x42;
const CTX_EFLAGS = 0x44;
const CTX_RAX = 0x78;
const CTX_RSP = 0x98;
const CTX_RIP = 0xf8;
const CTX_XMM0 = 0x1a0;
const CTX_SIZE = 0x4d0;
const CONTEXT_AMD64_FULL = 0x0010_001f;
// register number n (RAX=0 ... R15=15) lives at CTX_RAX + n*8
const regOff = (n: number): number => CTX_RAX + n * 8;
const REG_RSP = 4;

const UNW_FLAG_EHANDLER = 1;
const UNW_FLAG_UHANDLER = 2;
const UNW_FLAG_CHAININFO = 4;

const UWOP_PUSH_NONVOL = 0;
const UWOP_ALLOC_LARGE = 1;
const UWOP_ALLOC_SMALL = 2;
const UWOP_SET_FPREG = 3;
const UWOP_SAVE_NONVOL = 4;
const UWOP_SAVE_NONVOL_FAR = 5;
const UWOP_EPILOG = 6;
const UWOP_SAVE_XMM128 = 8;
const UWOP_SAVE_XMM128_FAR = 9;
const UWOP_PUSH_MACHFRAME = 10;

const EH_UNWINDING = 0x2;
const EH_EXIT_UNWIND = 0x4;
const EH_TARGET_UNWIND = 0x20;
const STATUS_UNWIND = 0xc000_0027;

interface X64Regs {
	engine: { getReg64(n: number): bigint; setReg64(n: number, v: bigint): void; rflags: bigint; rip: bigint; xmm: Uint8Array; mxcsr?: number };
	rip: bigint;
	rflags: bigint;
	xmm: Uint8Array;
}

const lo32 = (v: bigint): number => Number(v & 0xffff_ffffn) >>> 0;

// ---------------------------------------------------------------------------
// image and function table lookup

export interface FunctionEntry {
	base: number;
	entry: number; // guest address of the RUNTIME_FUNCTION
	begin: number;
	end: number;
	unwind: number;
}

// the loaded PE32+ image containing pc: images start on a 64 KiB boundary, so
// walking down from pc finds the MZ header of the module the code belongs to
export function imageBaseOf(mem: GuestMemory, pc: number): number {
	let base = (pc & ~0xffff) >>> 0;
	for (let i = 0; i < 0x2000 && base >= 0x1_0000; i++, base = (base - 0x1_0000) >>> 0) {
		if (!mem.isMapped(base, 0x40) || mem.readU16(base) !== 0x5a4d) continue;
		const pe = (base + mem.readU32(base + 0x3c)) >>> 0;
		if (!mem.isMapped(pe, 0x108) || mem.readU32(pe) !== 0x4550) continue;
		if (mem.readU16(pe + 24) !== 0x20b) return 0;
		const size = mem.readU32(pe + 24 + 56);
		return pc - base < size ? base : 0;
	}
	return 0;
}

export function lookupFunctionEntry(mem: GuestMemory, pc: number): FunctionEntry | null {
	const base = imageBaseOf(mem, pc);
	if (base === 0) return null;
	const pe = (base + mem.readU32(base + 0x3c)) >>> 0;
	const dir = pe + 24 + 112 + 3 * 8;
	const rva = mem.readU32(dir);
	const size = mem.readU32(dir + 4);
	if (rva === 0 || size < 12) return null;
	const table = (base + rva) >>> 0;
	const rel = (pc - base) >>> 0;
	let lo = 0;
	let hi = Math.floor(size / 12) - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const e = (table + mid * 12) >>> 0;
		const begin = mem.readU32(e);
		const end = mem.readU32(e + 4);
		if (rel < begin) hi = mid - 1;
		else if (rel >= end) lo = mid + 1;
		else return { base, entry: e, begin, end, unwind: mem.readU32(e + 8) };
	}
	return null;
}

// ---------------------------------------------------------------------------
// virtual unwind

const opcodeSize = (op: number, info: number): number => {
	switch (op) {
		case UWOP_ALLOC_LARGE:
			return info ? 3 : 2;
		case UWOP_SAVE_NONVOL:
		case UWOP_SAVE_XMM128:
		case UWOP_EPILOG:
			return 2;
		case UWOP_SAVE_NONVOL_FAR:
		case UWOP_SAVE_XMM128_FAR:
			return 3;
		default:
			return 1;
	}
};

class Unwinder {
	constructor(
		private readonly mem: GuestMemory,
		private readonly ctx: number,
		private readonly ptrs: number
	) {}

	get(n: number): bigint {
		return this.mem.readU64(this.ctx + regOff(n));
	}

	set(n: number, v: bigint): void {
		this.mem.writeU64(this.ctx + regOff(n), v & 0xffff_ffff_ffff_ffffn);
	}

	get rsp(): bigint {
		return this.get(REG_RSP);
	}

	set rsp(v: bigint) {
		this.set(REG_RSP, v);
	}

	get rip(): bigint {
		return this.mem.readU64(this.ctx + CTX_RIP);
	}

	set rip(v: bigint) {
		this.mem.writeU64(this.ctx + CTX_RIP, v);
	}

	// restores register n from the stack slot at addr
	loadInt(n: number, addr: bigint): void {
		const a = lo32(addr);
		this.set(n, this.mem.readU64(a));
		if (this.ptrs !== 0) this.mem.writeU64(this.ptrs + 0x80 + n * 8, BigInt(a));
	}

	loadXmm(n: number, addr: bigint): void {
		const a = lo32(addr);
		for (let i = 0; i < 16; i += 4) this.mem.writeU32(this.ctx + CTX_XMM0 + n * 16 + i, this.mem.readU32(a + i));
		if (this.ptrs !== 0) this.mem.writeU64(this.ptrs + n * 8, BigInt(a));
	}

	isInsideEpilog(pc: number, fn: FunctionEntry): boolean {
		const m = this.mem;
		let p = pc;
		const b0 = m.readU8(p);
		if ((b0 & 0xf8) === 0x48) {
			const b1 = m.readU8(p + 1);
			const b2 = m.readU8(p + 2);
			if (b1 === 0x81) {
				if (b0 !== 0x48 || b2 !== 0xc4) return false;
				p += 7;
			} else if (b1 === 0x83) {
				if (b0 !== 0x48 || b2 !== 0xc4) return false;
				p += 4;
			} else if (b1 === 0x8d) {
				if (b0 & 0x06) return false;
				if (((b2 >> 3) & 7) !== 4 || (b2 & 7) === 4) return false;
				if (b2 >> 6 === 1) p += 4;
				else if (b2 >> 6 === 2) p += 7;
				else return false;
			}
		}
		for (let guard = 0; guard < 32; guard++) {
			if ((m.readU8(p) & 0xf0) === 0x40) p++;
			const op = m.readU8(p);
			if (op >= 0x58 && op <= 0x5f) {
				p++;
				continue;
			}
			if (op === 0xc2 || op === 0xc3) return true;
			if (op === 0xe9 || op === 0xeb) {
				const disp = op === 0xe9 ? m.readU32(p + 1) | 0 : (m.readU8(p + 1) << 24) >> 24;
				const target = (p + (op === 0xe9 ? 5 : 2) + disp - fn.base) >>> 0;
				return target !== 0 && (target < fn.begin || target >= fn.end);
			}
			if (op === 0xf3) return m.readU8(p + 1) === 0xc3;
			return false;
		}
		return false;
	}

	interpretEpilog(pc: number): void {
		const m = this.mem;
		let p = pc;
		for (let guard = 0; guard < 32; guard++) {
			let rex = 0;
			if ((m.readU8(p) & 0xf0) === 0x40) rex = m.readU8(p++) & 0x0f;
			const op = m.readU8(p);
			if (op >= 0x58 && op <= 0x5f) {
				this.loadInt(op - 0x58 + (rex & 1) * 8, this.rsp);
				this.rsp += 8n;
				p++;
				continue;
			}
			if (op === 0x81) {
				this.rsp += BigInt(m.readU32(p + 2) | 0);
				p += 6;
				continue;
			}
			if (op === 0x83) {
				this.rsp += BigInt((m.readU8(p + 2) << 24) >> 24);
				p += 3;
				continue;
			}
			if (op === 0x8d) {
				const modrm = m.readU8(p + 1);
				const reg = (modrm & 7) + (rex & 1) * 8;
				if (modrm >> 6 === 1) {
					this.rsp = this.get(reg) + BigInt((m.readU8(p + 2) << 24) >> 24);
					p += 3;
				} else {
					this.rsp = this.get(reg) + BigInt(m.readU32(p + 2) | 0);
					p += 6;
				}
				continue;
			}
			if (op === 0xc2) {
				this.rip = m.readU64(lo32(this.rsp));
				this.rsp += 8n + BigInt(m.readU16(p + 1));
				return;
			}
			// ret, rep ret, and the jmp of a tail call all leave the return address on the stack
			this.rip = m.readU64(lo32(this.rsp));
			this.rsp += 8n;
			return;
		}
	}

	// RtlVirtualUnwind: returns the handler address (0 for none) and the frame
	unwind(type: number, fn: FunctionEntry, pc: number): { handler: number; handlerData: number; frame: bigint } {
		const m = this.mem;
		const base = fn.base;
		let frame = this.rsp;
		let frameRet = frame;
		let func = fn;
		let info = 0;
		let flags = 0;
		let count = 0;
		let prologOffset = -1;
		let machFrame = false;
		for (let chain = 0; chain < 32; chain++) {
			info = (base + func.unwind) >>> 0;
			const vf = m.readU8(info);
			const version = vf & 7;
			flags = vf >> 3;
			const prolog = m.readU8(info + 1);
			count = m.readU8(info + 2);
			const fr = m.readU8(info + 3);
			if (version !== 1 && version !== 2) return { handler: 0, handlerData: 0, frame: frameRet };
			if (fr & 0x0f) frame = this.get(fr & 0x0f) - BigInt((fr >> 4) * 16);
			const begin = (base + func.begin) >>> 0;
			if (pc >= begin && pc < begin + prolog) {
				prologOffset = pc - begin;
			} else {
				prologOffset = -1;
				if (version < 2 && this.isInsideEpilog(pc, func)) {
					this.interpretEpilog(pc);
					return { handler: 0, handlerData: 0, frame };
				}
			}
			const codes = info + 4;
			for (let i = 0; i < count; ) {
				const offset = m.readU8(codes + i * 2);
				const b = m.readU8(codes + i * 2 + 1);
				const op = b & 0x0f;
				const opInfo = b >> 4;
				const size = opcodeSize(op, opInfo);
				if (prologOffset >= 0 && prologOffset < offset) {
					i += size;
					continue;
				}
				const u16 = (k: number): number => m.readU16(codes + (i + k) * 2);
				const u32 = (k: number): number => m.readU32(codes + (i + k) * 2);
				switch (op) {
					case UWOP_PUSH_NONVOL:
						this.loadInt(opInfo, this.rsp);
						this.rsp += 8n;
						break;
					case UWOP_ALLOC_LARGE:
						this.rsp += BigInt(opInfo ? u32(1) : u16(1) * 8);
						break;
					case UWOP_ALLOC_SMALL:
						this.rsp += BigInt((opInfo + 1) * 8);
						break;
					case UWOP_SET_FPREG:
						this.rsp = frame;
						frameRet = frame;
						break;
					case UWOP_SAVE_NONVOL:
						this.loadInt(opInfo, frame + BigInt(u16(1) * 8));
						break;
					case UWOP_SAVE_NONVOL_FAR:
						this.loadInt(opInfo, frame + BigInt(u32(1)));
						break;
					case UWOP_SAVE_XMM128:
						this.loadXmm(opInfo, frame + BigInt(u16(1) * 16));
						break;
					case UWOP_SAVE_XMM128_FAR:
						this.loadXmm(opInfo, frame + BigInt(u32(1)));
						break;
					case UWOP_PUSH_MACHFRAME:
						if (opInfo) this.rsp += 8n;
						this.rip = m.readU64(lo32(this.rsp));
						this.rsp = m.readU64(lo32(this.rsp + 24n));
						machFrame = true;
						break;
					default:
						break;
				}
				i += size;
			}
			if (!(flags & UNW_FLAG_CHAININFO)) break;
			const chained = (codes + ((count + 1) & ~1) * 2) >>> 0;
			func = { base, entry: chained, begin: m.readU32(chained), end: m.readU32(chained + 4), unwind: m.readU32(chained + 8) };
		}
		// the establisher frame is RSP on entry, or the frame register once the
		// prolog has set it up
		const establisher = frameRet;
		if (!machFrame) {
			this.rip = m.readU64(lo32(this.rsp));
			this.rsp += 8n;
		}
		if (!(flags & type) || prologOffset >= 0) return { handler: 0, handlerData: 0, frame: establisher };
		const hd = (info + 4 + ((count + 1) & ~1) * 2) >>> 0;
		return { handler: (base + m.readU32(hd)) >>> 0, handlerData: (hd + 4) >>> 0, frame: establisher };
	}
}

export interface VirtualUnwindResult {
	fn: FunctionEntry | null;
	frame: bigint;
	handler: number;
	handlerData: number;
}

/**
 * Unwinds one AMD64 stack frame from the CONTEXT record at `ctx` using the
 * loaded image's `.pdata` / `UNWIND_INFO` table (or a leaf frame pop when no
 * RUNTIME_FUNCTION covers `pc`). Used by `Win32HleSubsystem.dispatchException64`
 * to dispatch x64 SEH handlers.
 */
export function virtualUnwindFrameX64(
	mem: GuestMemory,
	ctx: number,
	pc: number,
	handlerType = UNW_FLAG_EHANDLER,
): VirtualUnwindResult {
	const fn = lookupFunctionEntry(mem, pc);
	const u = new Unwinder(mem, ctx, 0);
	const sp = lo32(u.rsp);
	if (fn) {
		const r = u.unwind(handlerType, fn, pc);
		return { fn, frame: r.frame, handler: r.handler, handlerData: r.handlerData };
	}
	if (!mem.isMapped(sp, 8)) {
		return { fn: null, frame: 0n, handler: 0, handlerData: 0 };
	}
	const frame = u.rsp;
	u.rip = mem.readU64(sp);
	u.rsp += 8n;
	return { fn: null, frame, handler: 0, handlerData: 0 };
}

// ---------------------------------------------------------------------------
// exports

const cpu64 = (c: CoverageCall): X64Regs => c.cpu as unknown as X64Regs;

// the caller's state as of its call instruction returning: RIP is the return
// address and RSP points above it
function captureX64(c: CoverageCall, ctx: number): void {
	const m = c.mem;
	const x = cpu64(c);
	const e = x.engine;
	for (let i = 0; i < CTX_SIZE; i += 4) m.writeU32(ctx + i, 0);
	m.writeU32(ctx + CTX_FLAGS, CONTEXT_AMD64_FULL);
	m.writeU32(ctx + CTX_MXCSR, e.mxcsr ?? 0x1f80);
	m.writeU16(ctx + CTX_SEGCS, 0x33);
	m.writeU16(ctx + CTX_SEGDS, 0x2b);
	m.writeU16(ctx + CTX_SEGES, 0x2b);
	m.writeU16(ctx + CTX_SEGFS, 0x53);
	m.writeU16(ctx + CTX_SEGGS, 0x2b);
	m.writeU16(ctx + CTX_SEGSS, 0x2b);
	m.writeU32(ctx + CTX_EFLAGS, lo32(x.rflags));
	for (let n = 0; n < 16; n++) m.writeU64(ctx + regOff(n), e.getReg64(n));
	const rsp = e.getReg64(REG_RSP);
	m.writeU64(ctx + CTX_RIP, m.readU64(lo32(rsp)));
	m.writeU64(ctx + regOff(REG_RSP), rsp + 8n);
	// XMM_SAVE_AREA32 keeps MxCsr at +0x18 as well
	m.writeU32(ctx + 0x100 + 0x18, e.mxcsr ?? 0x1f80);
	for (let i = 0; i < 256; i++) m.writeU8(ctx + CTX_XMM0 + i, x.xmm[i] ?? 0);
}

function restoreX64(c: CoverageCall, ctx: number): void {
	const m = c.mem;
	const x = cpu64(c);
	const e = x.engine;
	for (let n = 0; n < 16; n++) e.setReg64(n, m.readU64(ctx + regOff(n)));
	for (let i = 0; i < 256; i++) x.xmm[i] = m.readU8(ctx + CTX_XMM0 + i);
	x.rflags = BigInt(m.readU32(ctx + CTX_EFLAGS) | 0x2);
	x.rip = m.readU64(ctx + CTX_RIP);
	c.returned = true;
}

// x86 CONTEXT for the 32-bit RtlCaptureContext
function captureX86(c: CoverageCall, ctx: number): void {
	const m = c.mem;
	const cpu = c.cpu;
	for (let i = 0; i < 0x2cc; i += 4) m.writeU32(ctx + i, 0);
	m.writeU32(ctx, 0x0001_0007); // CONTEXT_i386 | CONTROL | INTEGER | SEGMENTS
	m.writeU32(ctx + 0x8c, 0x2b);
	m.writeU32(ctx + 0x90, 0x53);
	m.writeU32(ctx + 0x94, 0x2b);
	m.writeU32(ctx + 0x98, 0x2b);
	m.writeU32(ctx + 0x9c, cpu.edi);
	m.writeU32(ctx + 0xa0, cpu.esi);
	m.writeU32(ctx + 0xa4, cpu.ebx);
	m.writeU32(ctx + 0xa8, cpu.edx);
	m.writeU32(ctx + 0xac, cpu.ecx);
	m.writeU32(ctx + 0xb0, cpu.eax);
	m.writeU32(ctx + 0xb4, cpu.ebp);
	m.writeU32(ctx + 0xb8, m.readU32(cpu.esp));
	m.writeU32(ctx + 0xbc, 0x23);
	m.writeU32(ctx + 0xc0, (cpu as unknown as { eflags?: number }).eflags ?? 0x202);
	m.writeU32(ctx + 0xc4, (cpu.esp + 8) >>> 0);
	m.writeU32(ctx + 0xc8, 0x2b);
}

defBoth(DLLS, 'RtlCaptureContext', 1, (c) => {
	const ctx = c.arg(0);
	if (ctx === 0) return c.ret(0);
	if (c.x64) captureX64(c, ctx);
	else captureX86(c, ctx);
	c.ret(c.cpu.eax);
});

// RtlLookupFunctionEntry(ControlPc, *ImageBase, HistoryTable)
defBoth(DLLS, 'RtlLookupFunctionEntry', 3, (c) => {
	if (!c.x64) return c.ret(0);
	const pc = lo32(c.arg64(0));
	const pBase = c.arg(1);
	const fn = lookupFunctionEntry(c.mem, pc);
	if (pBase !== 0) c.mem.writeU64(pBase, BigInt(fn ? fn.base : imageBaseOf(c.mem, pc)));
	c.ret(fn ? fn.entry : 0);
});

// RtlVirtualUnwind(HandlerType, ImageBase, ControlPc, FunctionEntry, ContextRecord,
//                  *HandlerData, *EstablisherFrame, ContextPointers)
defBoth(DLLS, 'RtlVirtualUnwind', 8, (c) => {
	if (!c.x64) return c.ret(0);
	const type = c.arg(0);
	const base = lo32(c.arg64(1));
	const pc = lo32(c.arg64(2));
	const entry = c.arg(3);
	const ctx = c.arg(4);
	const pData = c.arg(5);
	const pFrame = c.arg(6);
	const ptrs = c.arg(7);
	const u = new Unwinder(c.mem, ctx, ptrs);
	if (entry === 0) {
		// leaf function: the return address is on top of the stack
		if (pFrame !== 0) c.mem.writeU64(pFrame, u.rsp);
		u.rip = c.mem.readU64(lo32(u.rsp));
		u.rsp += 8n;
		if (pData !== 0) c.mem.writeU64(pData, 0n);
		return c.ret(0);
	}
	const fn: FunctionEntry = {
		base,
		entry,
		begin: c.mem.readU32(entry),
		end: c.mem.readU32(entry + 4),
		unwind: c.mem.readU32(entry + 8),
	};
	const r = u.unwind(type, fn, pc);
	if (pFrame !== 0) c.mem.writeU64(pFrame, r.frame);
	if (pData !== 0) c.mem.writeU64(pData, BigInt(r.handlerData));
	c.ret(r.handler);
});

// DISPATCHER_CONTEXT (AMD64)
const DC_CONTROLPC = 0x00;
const DC_IMAGEBASE = 0x08;
const DC_FUNCTIONENTRY = 0x10;
const DC_ESTABLISHER = 0x18;
const DC_TARGETIP = 0x20;
const DC_CONTEXT = 0x28;
const DC_HANDLER = 0x30;
const DC_HANDLERDATA = 0x38;
const DC_HISTORY = 0x40;
const DC_SCOPEINDEX = 0x48;
const DC_SIZE = 0x50;
const EXCEPTION_RECORD64_SIZE = 0x98;
const ExceptionContinueSearch = 1;
const ExceptionCollidedUnwind = 3;

// RtlUnwindEx(TargetFrame, TargetIp, ExceptionRecord, ReturnValue, ContextRecord, HistoryTable)
defBoth(DLLS, 'RtlUnwindEx', 6, async (c) => {
	if (!c.x64) return c.ret(0);
	const m = c.mem;
	const endFrame = c.arg64(0);
	const targetIp = c.arg64(1);
	let rec = c.arg(2);
	const retval = c.arg64(3);
	const ctxArg = c.arg(4);
	const table = c.arg(5);
	const ctx = ctxArg !== 0 ? ctxArg : c.scratch(CTX_SIZE);
	const next = c.scratch(CTX_SIZE);
	const disp = c.scratch(DC_SIZE);
	captureX64(c, ctx);
	if (rec === 0) {
		rec = c.scratch(EXCEPTION_RECORD64_SIZE);
		m.writeU32(rec, STATUS_UNWIND);
		m.writeU64(rec + 0x10, m.readU64(ctx + CTX_RIP));
	}
	m.writeU32(rec + 4, m.readU32(rec + 4) | EH_UNWINDING | (endFrame === 0n ? EH_EXIT_UNWIND : 0));
	m.writeU64(disp + DC_TARGETIP, targetIp);
	m.writeU64(disp + DC_CONTEXT, BigInt(ctx));
	m.writeU64(disp + DC_HISTORY, BigInt(table));
	// the TEB64 keeps StackBase at +8 and StackLimit at +0x10
	const gs = lo32((c.cpu as unknown as { gsBase?: bigint }).gsBase ?? 0n);
	const stackHigh = gs !== 0 ? m.readU64(gs + 8) : 0xffff_ffffn;
	const stackLow = gs !== 0 ? m.readU64(gs + 0x10) : 0n;
	const copy = (dst: number, src: number): void => {
		for (let i = 0; i < CTX_SIZE; i += 4) m.writeU32(dst + i, m.readU32(src + i));
	};
	copy(next, ctx);
	let ok = false;
	for (let depth = 0; depth < 4096; depth++) {
		// one frame up from the state in `next`
		const pc = lo32(m.readU64(next + CTX_RIP));
		const fn = lookupFunctionEntry(m, pc);
		const u = new Unwinder(m, next, 0);
		let frame: bigint;
		let handler = 0;
		let handlerData = 0;
		if (fn) {
			const r = u.unwind(UNW_FLAG_UHANDLER, fn, pc);
			frame = r.frame;
			handler = r.handler;
			handlerData = r.handlerData;
		} else {
			frame = u.rsp;
			u.rip = m.readU64(lo32(u.rsp));
			u.rsp += 8n;
		}
		m.writeU64(disp + DC_CONTROLPC, BigInt(pc));
		m.writeU64(disp + DC_IMAGEBASE, BigInt(fn ? fn.base : 0));
		m.writeU64(disp + DC_FUNCTIONENTRY, BigInt(fn ? fn.entry : 0));
		m.writeU64(disp + DC_ESTABLISHER, frame);
		m.writeU64(disp + DC_HANDLER, BigInt(handler));
		m.writeU64(disp + DC_HANDLERDATA, BigInt(handlerData));
		m.writeU32(disp + DC_SCOPEINDEX, 0);
		if (frame === 0n) break;
		if ((frame & 7n) !== 0n || frame < stackLow || frame > stackHigh) break;
		if (endFrame !== 0n && frame > endFrame) break;
		if (frame === endFrame) m.writeU32(rec + 4, m.readU32(rec + 4) | EH_TARGET_UNWIND);
		if (handler !== 0) {
			const res = await c.callGuest(handler, [rec, lo32(frame), ctx, disp]);
			if (res !== ExceptionContinueSearch && res !== ExceptionCollidedUnwind) break;
		}
		if (frame === endFrame) {
			ok = true;
			break;
		}
		copy(ctx, next);
	}
	if (!ok && endFrame !== 0n) {
		// the target frame was not on the stack: return to the caller unchanged
		m.heapFree(next);
		m.heapFree(disp);
		return c.ret(0);
	}
	m.heapFree(next);
	m.heapFree(disp);
	m.writeU64(ctx + CTX_RAX, retval);
	m.writeU64(ctx + CTX_RIP, targetIp);
	restoreX64(c, ctx);
});
