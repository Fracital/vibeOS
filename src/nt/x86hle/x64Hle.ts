// User-mode x86-64 (AMD64 / PE32+) HRT CPU adapter for the Win32 HRT kernel runner.
// Bridges the full 64-bit X64Engine (16 GPRs, RIP-relative addressing, GS: TEB64, SSE2)
// onto GuestMemory and implements the Windows x64 fastcall ABI (RCX, RDX, R8, R9,
// 32-byte shadow space, caller-clean stack returns) so PE32+ binaries dispatch directly
// into Win32HleSubsystem.

import {
	CR0_PG,
	CR4_OSFXSR,
	CR4_OSXMMEXCPT,
	CR4_OSXSAVE,
	MASK64,
	REG_R8,
	REG_R9,
	REG_R10,
	REG_R11,
	REG_R12,
	REG_R13,
	REG_R14,
	REG_R15,
	REG_RAX,
	REG_RBP,
	REG_RBX,
	REG_RCX,
	REG_RDI,
	REG_RDX,
	REG_RSI,
	REG_RSP,
	VEC_BP,
	X64Engine,
	X64Fault,
	type X64PhysMemory,
} from '../../dos/x64';
import { CALLBACK_RETURN_SENTINEL, type CpuStepResult } from './cpu';
import {
	GuestMemory,
	isHleThunkAddress,
	STACK_TOP,
	TEB_ADDR,
} from './memory';
import { guestTimeline, guestTscTicks, spoofedCpuid, StableClockSpoofer } from './antiVm';
import { dispatchDirectSyscall64, tryHandleHyperionAlignmentProbe, type DirectSyscallLogEntry } from './hyperionBypass';

const STEP_OK = Object.freeze({ kind: 'ok' } as const);
const STEP_HALTED = Object.freeze({ kind: 'halted' } as const);

export interface X64AotDispatchTarget {
	enabled: boolean;
	tryDispatch(cpu: X64HleCpu, guestRip?: bigint): { readonly returnedCleanly: boolean } | null;
	tryDispatchFast?(cpu: X64HleCpu): boolean;
}

export class GuestMemoryX64Adapter implements X64PhysMemory {
	readonly mem: GuestMemory;
	readonly wasmMemory?: WebAssembly.Memory;
	readonly ramSize?: number;
	readonly metaBase?: number;

	constructor(
		mem: GuestMemory,
		inlineHost?: { wasmMemory: WebAssembly.Memory; ramSize: number; metaBase: number },
	) {
		this.mem = mem;
		if (inlineHost) {
			this.wasmMemory = inlineHost.wasmMemory;
			this.ramSize = inlineHost.ramSize;
			this.metaBase = inlineHost.metaBase;
		}
	}

	private toAddr32(paddr: bigint): number {
		return Number(paddr & 0xffff_ffffn) >>> 0;
	}

	readU8(paddr: bigint): number {
		const addr = this.toAddr32(paddr);
		if (isHleThunkAddress(addr)) return 0xcc;
		return this.mem.readU8(addr);
	}

	readU16(paddr: bigint): number {
		return this.mem.readU16(this.toAddr32(paddr));
	}

	readU32(paddr: bigint): number {
		return this.mem.readU32(this.toAddr32(paddr));
	}

	readU64(paddr: bigint): bigint {
		return this.mem.readU64(this.toAddr32(paddr));
	}

	writeU8(paddr: bigint, val: number): void {
		this.mem.writeU8(this.toAddr32(paddr), val & 0xff);
	}

	writeU16(paddr: bigint, val: number): void {
		this.mem.writeU16(this.toAddr32(paddr), val & 0xffff);
	}

	writeU32(paddr: bigint, val: number): void {
		this.mem.writeU32(this.toAddr32(paddr), val >>> 0);
	}

	writeU64(paddr: bigint, val: bigint): void {
		this.mem.writeU64(this.toAddr32(paddr), val & MASK64);
	}

	readPort8(_port: number): number {
		return 0;
	}

	readPort16(_port: number): number {
		return 0;
	}

	readPort32(_port: number): number {
		return 0;
	}

	writePort8(_port: number, _val: number): void {
		// User-mode HRT does not use port I/O.
	}

	writePort16(_port: number, _val: number): void {
		// User-mode HRT does not use port I/O.
	}

	writePort32(_port: number, _val: number): void {
		// User-mode HRT does not use port I/O.
	}
}

export class X64HleCpu {
	readonly isX64 = true;
	readonly mem: GuestMemory;
	readonly engine: X64Engine;
	readonly clockSpoofer = new StableClockSpoofer();
	readonly syscallLog: DirectSyscallLogEntry[] = [];
	jitEnabled = true;
	aotDispatcher: X64AotDispatchTarget | null = null;
	private stepBurstWarmup = 0;

	constructor(mem: GuestMemory) {
		this.mem = mem;
		// Enable direct WASM linear-memory loads/stores (inlineMem) when GuestMemory
		// is directly backed at byteOffset 0 with room for X64WasmJit's 64 KiB meta block.
		let inlineHost: { wasmMemory: WebAssembly.Memory; ramSize: number; metaBase: number } | undefined;
		if (
			mem.wasmMemory instanceof WebAssembly.Memory &&
			mem.u8.byteOffset === 0 &&
			mem.byteLength >= 4 * 1024 * 1024
		) {
			const metaBase = mem.heapAlloc(65536, true);
			if (metaBase !== 0 && metaBase + 65536 <= mem.wasmMemory.buffer.byteLength) {
				inlineHost = {
					wasmMemory: mem.wasmMemory,
					ramSize: mem.byteLength,
					metaBase,
				};
			}
		}
		this.engine = new X64Engine(new GuestMemoryX64Adapter(mem, inlineHost));
		// Flat user-mode 1:1 linear addressing over GuestMemory (no 4-level page tables).
		this.engine.cr0 &= ~CR0_PG;
		this.engine.cr4 |= CR4_OSFXSR | CR4_OSXMMEXCPT | CR4_OSXSAVE;
		this.engine.xcr0 = 7n;
		this.engine.cpl = 3;
		this.engine.msr.gsBase = BigInt(TEB_ADDR >>> 0);
		this.engine.msr.fsBase = BigInt(TEB_ADDR >>> 0);
		this.engine.setReg64(REG_RSP, BigInt(STACK_TOP >>> 0));
		this.engine.rflags = 0x202n;
		this.engine.onCpuid = spoofedCpuid;
		this.engine.jit.enabled = true;
		this.engine.jit.hotThreshold = 8;
		this.initGdtAndTss();
		this.engine.syncMmu();
	}

	/**
	 * Initializes a minimal 64-bit GDT and 104-byte TSS in GuestMemory so user-mode
	 * segment register loads (`mov ds/es/fs/gs/ss, sel`), `str`, `sgdt`, and `ltr`
	 * validate against real x86-64 descriptors instead of faulting on an empty GDT.
	 *
	 * Layout (12 entries = 96 bytes, gdtr.limit = 95):
	 *   0x00 (idx 0): Null descriptor
	 *   0x08 (idx 1): 64-bit Code (L=1, D=0, G=1, P=1, DPL=3, access=0xFA)
	 *   0x10 (idx 2): Flat Data (G=1, D/B=1, P=1, DPL=3, access=0xF2)
	 *   0x18 (idx 3): Flat Data (KGDT64_R0_DATA slot, no overlap with 0x20)
	 *   0x20 (idx 4): Windows x64 User 32-bit Compat Code (0x23 with RPL=3, D=1, L=0, DPL=3, access=0xFA)
	 *   0x28 (idx 5): Windows x64 User Data (0x2B with RPL=3, flat, DPL=3, access=0xF2)
	 *   0x30 (idx 6): Windows x64 User 64-bit Code (0x33 with RPL=3, L=1, D=0, DPL=3, access=0xFA)
	 *   0x38 (idx 7): Windows x64 User 32-bit Compat Code alias (D=1, L=0, DPL=3, access=0xFA)
	 *   0x40 (idx 8-9): 16-byte Available 64-bit TSS (Windows standard KGDT64_SYS_TSS selector)
	 *   0x50 (idx 10): Windows x64 User FS/TEB Data (0x53 with RPL=3, base=TEB_ADDR, limit=0xFFF)
	 */
	private initGdtAndTss(): void {
		const GDT_ENTRIES = 12;
		const GDT_BYTES = GDT_ENTRIES * 8;
		const TSS_LIMIT = 0x67; // 104-byte 64-bit TSS
		const gdtBase = this.mem.heapAlloc(GDT_BYTES, true);
		const tssBase = this.mem.heapAlloc(TSS_LIMIT + 1, true);
		if (gdtBase === 0 || tssBase === 0) return;

		const encodeDesc = (base: number, limit: number, access: number, flags: number): bigint => {
			const b = BigInt(base >>> 0);
			const l = BigInt(limit & 0xfffff);
			return (
				(l & 0xffffn) |
				((b & 0xffffffn) << 16n) |
				(BigInt(access & 0xff) << 40n) |
				(((l >> 16n) & 0xfn) << 48n) |
				(BigInt(flags & 0xf0) << 48n) |
				(((b >> 24n) & 0xffn) << 56n)
			);
		};
		const writeTssDesc = (idx: number): void => {
			const lo = encodeDesc(tssBase, TSS_LIMIT, 0x89, 0x00);
			this.mem.writeU64(gdtBase + idx * 8, lo);
			this.mem.writeU64(gdtBase + (idx + 1) * 8, 0n); // upper 32 bits of base = 0
		};

		this.mem.writeU64(gdtBase + 0 * 8, 0n); // 0x00: Null
		this.mem.writeU64(gdtBase + 1 * 8, encodeDesc(0, 0xfffff, 0xfa, 0xa0)); // 0x08: 64-bit Code (G=1, L=1, D=0)
		this.mem.writeU64(gdtBase + 2 * 8, encodeDesc(0, 0xfffff, 0xf2, 0xc0)); // 0x10: Flat Data (G=1, D/B=1)
		this.mem.writeU64(gdtBase + 3 * 8, encodeDesc(0, 0xfffff, 0xf2, 0xc0)); // 0x18: Flat Data (keeps 0x20 free)
		this.mem.writeU64(gdtBase + 4 * 8, encodeDesc(0, 0xfffff, 0xfa, 0xc0)); // 0x20/0x23: User 32-bit Compat Code
		this.mem.writeU64(gdtBase + 5 * 8, encodeDesc(0, 0xfffff, 0xf2, 0xc0)); // 0x28/0x2B: User Data
		this.mem.writeU64(gdtBase + 6 * 8, encodeDesc(0, 0xfffff, 0xfa, 0xa0)); // 0x30/0x33: User 64-bit Code
		this.mem.writeU64(gdtBase + 7 * 8, encodeDesc(0, 0xfffff, 0xfa, 0xc0)); // 0x38: User 32-bit Code alias
		writeTssDesc(8); // 0x40: 64-bit Available TSS (16 bytes: indices 8-9)
		this.mem.writeU64(gdtBase + 10 * 8, encodeDesc(TEB_ADDR >>> 0, 0xfff, 0xf2, 0x40)); // 0x50/0x53: TEB Data

		// Populate TSS RSP0 and IOPB offset (0x68 = no IOPB)
		this.mem.writeU64(tssBase + 4, BigInt(STACK_TOP >>> 0));
		this.mem.writeU16(tssBase + 0x66, TSS_LIMIT + 1);

		this.engine.gdtr = { base: BigInt(gdtBase >>> 0), limit: GDT_BYTES - 1 };
		this.engine.tr = { selector: 0x40, base: BigInt(tssBase >>> 0), limit: TSS_LIMIT };
		this.engine.cs = 0x33;
		this.engine.ss = 0x2b;
		this.engine.ds = 0x2b;
		this.engine.es = 0x2b;
		this.engine.fs = 0x53;
		this.engine.gs = 0x2b;
	}

	setSyscallTable(ssnToZwName: readonly string[]): void {
		this.engine.hle64 = {
			isActive: () => true,
			handleTrap: () => dispatchDirectSyscall64(this, this.mem, ssnToZwName, this.clockSpoofer, this.syscallLog),
		} as unknown as X64Engine['hle64'];
	}

	attachAotDispatcher(dispatcher: X64AotDispatchTarget | null): void {
		this.aotDispatcher = dispatcher;
	}

	runBurst(maxInstrs: number): number {
		if (this.engine.halted || maxInstrs <= 0) return 0;
		const curRip = Number(this.engine.rip & 0xffff_ffffn) >>> 0;
		if (isHleThunkAddress(curRip)) return 0;
		if (!this.mem.isAllocatedCodeAddress(curRip)) return 0;
		if (this.aotDispatcher?.enabled) {
			if (this.aotDispatcher.tryDispatchFast
				? this.aotDispatcher.tryDispatchFast(this)
				: Boolean(this.aotDispatcher.tryDispatch(this, this.engine.rip)?.returnedCleanly)) {
				return 1;
			}
		}
		if (!this.jitEnabled) return 0;
		this.engine.jit.enabled = true;
		const ran = this.engine.jit.tryExecuteBurst(maxInstrs);
		if (ran > 0) guestTimeline.advanceInstructions(ran);
		return ran;
	}

	get regs(): BigUint64Array {
		return this.engine.regs;
	}

	get xmm(): Uint8Array {
		return this.engine.xmm;
	}

	// the shared CRT handlers (atof, strtod, wcstod, _CI*) return a double with the x87
	// fpuPush of the 32-bit ABI; the x64 ABI returns it in XMM0 instead. Windows 8.1 and 11
	// Task Manager and shell call wcstod during startup and died on the missing method.
	fpuPush(val: number): void {
		new DataView(this.engine.xmm.buffer, this.engine.xmm.byteOffset, 16).setFloat64(0, val, true);
	}

	get rip(): bigint {
		return this.engine.rip;
	}
	set rip(v: bigint) {
		this.engine.rip = v & MASK64;
	}

	get rflags(): bigint {
		return this.engine.rflags;
	}
	set rflags(v: bigint) {
		this.engine.rflags = v & MASK64;
	}

	get gsBase(): bigint {
		return this.engine.msr.gsBase;
	}
	set gsBase(v: bigint) {
		this.engine.msr.gsBase = v & MASK64;
	}

	get fsBase(): number {
		return Number(this.engine.msr.fsBase & 0xffff_ffffn) >>> 0;
	}
	set fsBase(v: number) {
		this.engine.msr.fsBase = BigInt(v >>> 0);
	}

	get halted(): boolean {
		return this.engine.halted;
	}
	set halted(v: boolean) {
		this.engine.halted = v;
	}

	get instructionCount(): number {
		return Number(this.engine.instructionCount);
	}

	// 64-bit GPR accessors
	get rax(): bigint { return this.engine.getReg64(REG_RAX); }
	set rax(v: bigint) { this.engine.setReg64(REG_RAX, v); }
	get rcx(): bigint { return this.engine.getReg64(REG_RCX); }
	set rcx(v: bigint) { this.engine.setReg64(REG_RCX, v); }
	get rdx(): bigint { return this.engine.getReg64(REG_RDX); }
	set rdx(v: bigint) { this.engine.setReg64(REG_RDX, v); }
	get rbx(): bigint { return this.engine.getReg64(REG_RBX); }
	set rbx(v: bigint) { this.engine.setReg64(REG_RBX, v); }
	get rsp(): bigint { return this.engine.getReg64(REG_RSP); }
	set rsp(v: bigint) { this.engine.setReg64(REG_RSP, v); }
	get rbp(): bigint { return this.engine.getReg64(REG_RBP); }
	set rbp(v: bigint) { this.engine.setReg64(REG_RBP, v); }
	get rsi(): bigint { return this.engine.getReg64(REG_RSI); }
	set rsi(v: bigint) { this.engine.setReg64(REG_RSI, v); }
	get rdi(): bigint { return this.engine.getReg64(REG_RDI); }
	set rdi(v: bigint) { this.engine.setReg64(REG_RDI, v); }
	get r8(): bigint { return this.engine.getReg64(REG_R8); }
	set r8(v: bigint) { this.engine.setReg64(REG_R8, v); }
	get r9(): bigint { return this.engine.getReg64(REG_R9); }
	set r9(v: bigint) { this.engine.setReg64(REG_R9, v); }
	get r10(): bigint { return this.engine.getReg64(REG_R10); }
	set r10(v: bigint) { this.engine.setReg64(REG_R10, v); }
	get r11(): bigint { return this.engine.getReg64(REG_R11); }
	set r11(v: bigint) { this.engine.setReg64(REG_R11, v); }
	get r12(): bigint { return this.engine.getReg64(REG_R12); }
	set r12(v: bigint) { this.engine.setReg64(REG_R12, v); }
	get r13(): bigint { return this.engine.getReg64(REG_R13); }
	set r13(v: bigint) { this.engine.setReg64(REG_R13, v); }
	get r14(): bigint { return this.engine.getReg64(REG_R14); }
	set r14(v: bigint) { this.engine.setReg64(REG_R14, v); }
	get r15(): bigint { return this.engine.getReg64(REG_R15); }
	set r15(v: bigint) { this.engine.setReg64(REG_R15, v); }

	// X86Cpu-compatible 32-bit register shims for Win32HleSubsystem interop
	get eip(): number { return Number(this.engine.rip & 0xffff_ffffn) >>> 0; }
	set eip(v: number) { this.engine.rip = BigInt(v >>> 0); }
	get eflags(): number { return Number(this.engine.rflags & 0xffff_ffffn) >>> 0; }
	set eflags(v: number) { this.engine.rflags = BigInt(v >>> 0); }
	get eax(): number { return this.engine.getReg32(REG_RAX); }
	set eax(v: number) { this.engine.setReg32(REG_RAX, v); }
	get ecx(): number { return this.engine.getReg32(REG_RCX); }
	set ecx(v: number) { this.engine.setReg32(REG_RCX, v); }
	get edx(): number { return this.engine.getReg32(REG_RDX); }
	set edx(v: number) { this.engine.setReg32(REG_RDX, v); }
	get ebx(): number { return this.engine.getReg32(REG_RBX); }
	set ebx(v: number) { this.engine.setReg32(REG_RBX, v); }
	get esp(): number { return this.engine.getReg32(REG_RSP); }
	set esp(v: number) { this.engine.setReg32(REG_RSP, v); }
	get ebp(): number { return this.engine.getReg32(REG_RBP); }
	set ebp(v: number) { this.engine.setReg32(REG_RBP, v); }
	get esi(): number { return this.engine.getReg32(REG_RSI); }
	set esi(v: number) { this.engine.setReg32(REG_RSI, v); }
	get edi(): number { return this.engine.getReg32(REG_RDI); }
	set edi(v: number) { this.engine.setReg32(REG_RDI, v); }

	push64(val: bigint | number): void {
		const sp = (this.engine.getReg64(REG_RSP) - 8n) & MASK64;
		this.engine.setReg64(REG_RSP, sp);
		const v = typeof val === 'bigint' ? (val & MASK64) : (Number.isFinite(val) ? BigInt(val >>> 0) : 0n);
		this.mem.writeU64(Number(sp & 0xffff_ffffn) >>> 0, v);
	}

	pop64(): bigint {
		const sp = this.engine.getReg64(REG_RSP);
		const val = this.mem.readU64(Number(sp & 0xffff_ffffn) >>> 0);
		this.engine.setReg64(REG_RSP, (sp + 8n) & MASK64);
		return val;
	}

	// Windows x64 fastcall ABI:
	// arg 0..3 -> RCX, RDX, R8, R9
	// arg 4+   -> [RSP + 0x28 + (i - 4) * 8] (8-byte return addr + 32-byte shadow space)
	readArg64(index: number): bigint {
		switch (index) {
			case 0:
				return this.engine.getReg64(REG_RCX);
			case 1:
				return this.engine.getReg64(REG_RDX);
			case 2:
				return this.engine.getReg64(REG_R8);
			case 3:
				return this.engine.getReg64(REG_R9);
			default: {
				const sp = Number(this.engine.getReg64(REG_RSP) & 0xffff_ffffn) >>> 0;
				return this.mem.readU64((sp + 0x28 + (index - 4) * 8) >>> 0);
			}
		}
	}

	readArg(index: number): number {
		return Number(this.readArg64(index) & 0xffff_ffffn) >>> 0;
	}

	// Windows x64 return: RAX = val, pop 8-byte return RIP from [RSP], no callee stack pop.
	returnX64(val: bigint | number): void {
		const retAddr = this.pop64();
		const v = typeof val === 'bigint' ? (val & MASK64) : (Number.isFinite(val) ? BigInt(val >>> 0) : 0n);
		this.engine.setReg64(REG_RAX, v);
		this.engine.rip = retAddr;
	}

	step(): CpuStepResult {
		if (this.engine.halted) {
			this.stepBurstWarmup = 0;
			return STEP_HALTED;
		}
		const curRip = Number(this.engine.rip & 0xffff_ffffn) >>> 0;
		if (isHleThunkAddress(curRip)) {
			return { kind: 'hle', thunkAddr: curRip };
		}
		if (!this.mem.isAllocatedCodeAddress(curRip)) {
			throw new X64Fault(14, 0x14, this.engine.rip);
		}
		if (this.mem.readU8(curRip) === 0xcc) {
			this.engine.rip = (this.engine.rip + 1n) & MASK64;
			return { kind: 'int3', eip: curRip };
		}
		// User-mode SMSW (0F 01 /4) reads CR0. Because X64HleCpu clears CR0.PG internally
		// for flat 1:1 GuestMemory addressing, report realistic 64-bit Windows CR0
		// (0x80050033: PE|MP|ET|NE|WP|AM|PG) to guest SMSW register reads so Long Mode
		// invariants (CR0.PG == 1) hold.
		if (this.tryExecSmswReg(curRip)) {
			return STEP_OK;
		}
		if (this.tryExecRdtsc(curRip)) {
			return STEP_OK;
		}
		if (this.aotDispatcher?.enabled) {
			if (this.aotDispatcher.tryDispatchFast
				? this.aotDispatcher.tryDispatchFast(this)
				: Boolean(this.aotDispatcher.tryDispatch(this, this.engine.rip)?.returnedCleanly)) {
				if (this.engine.halted) return STEP_HALTED;
				const nextRip = Number(this.engine.rip & 0xffff_ffffn) >>> 0;
				if (isHleThunkAddress(nextRip)) {
					return { kind: 'hle', thunkAddr: nextRip };
				}
				return STEP_OK;
			}
		}
		// runner.ts runFrame() calls x64.step() in its main loop instead of runBurst().
		// Engage WASM JIT bursts after 16 consecutive steps so single-step unit tests keep
		// exact 1-instruction behavior while real PE32+ apps run at full JIT speed.
		if (this.jitEnabled) {
			if (this.stepBurstWarmup >= 16) {
				const ran = this.runBurst(50_000);
				if (ran > 0) {
					if (this.engine.halted) return STEP_HALTED;
					const nextRip = Number(this.engine.rip & 0xffff_ffffn) >>> 0;
					if (isHleThunkAddress(nextRip)) {
						return { kind: 'hle', thunkAddr: nextRip };
					}
					return STEP_OK;
				}
			} else {
				this.stepBurstWarmup++;
			}
		}
		try {
			this.engine.step();
		} catch (err) {
			if (err instanceof X64Fault) {
				if (err.vector === VEC_BP) {
					return { kind: 'int3', eip: curRip };
				}
				if (err.vector === 13 && tryHandleHyperionAlignmentProbe(this.mem, curRip)) {
					this.engine.rip = BigInt(curRip >>> 0);
					this.engine.jit.invalidateCodePageNum(curRip >>> 12);
					return STEP_OK;
				}
				// Windows x64 __fastfail (INT 0x29 / vector 41) raises a non-continuable
				// user-mode termination; halt cleanly instead of faulting on missing IDT.
				if (err.message.includes('vector 41')) {
					this.engine.halted = true;
					return STEP_HALTED;
				}
			}
			throw err;
		}
		return this.engine.halted ? STEP_HALTED : STEP_OK;
	}

	private tryExecSmswReg(curRip: number): boolean {
		if (curRip + 4 > this.mem.byteLength) return false;
		let off = 0;
		let p66 = false;
		let rex = 0;
		while (off < 4) {
			const b = this.mem.readU8(curRip + off);
			if (b === 0x66) {
				p66 = true;
				off++;
			} else if (b >= 0x40 && b <= 0x4f) {
				rex = b;
				off++;
				break;
			} else {
				break;
			}
		}
		if (this.mem.readU8(curRip + off) !== 0x0f || this.mem.readU8(curRip + off + 1) !== 0x01) {
			return false;
		}
		const modrm = this.mem.readU8(curRip + off + 2);
		// SMSW is /4 (bits 5..3 === 4); handle register form (mod === 3)
		if ((modrm & 0xf8) !== 0xe0) return false;
		const regIdx = (modrm & 7) | ((rex & 1) << 3);
		const WINDOWS_X64_CR0 = 0x8005_0033;
		if (p66 && (rex & 8) === 0) {
			const cur = this.engine.getReg64(regIdx);
			this.engine.setReg64(regIdx, (cur & ~0xffffn) | BigInt(WINDOWS_X64_CR0 & 0xffff));
		} else {
			// Both 32-bit and REX.W 64-bit register forms zero-extend CR0[31:0] into r64
			this.engine.setReg64(regIdx, BigInt(WINDOWS_X64_CR0 >>> 0));
		}
		this.engine.rip = BigInt((curRip + off + 3) >>> 0);
		this.engine.instructionCount += 1n;
		return true;
	}

	/**
	 * Intercepts user-mode RDTSC (0F 31) and RDTSCP (0F 01 F9) so the guest reads
	 * the process-wide shared GuestTimeline (TSC = QPC * 240) instead of X64Engine's
	 * per-instruction counter.
	 */
	private tryExecRdtsc(curRip: number): boolean {
		if (curRip + 2 > this.mem.byteLength) return false;
		if (this.mem.readU8(curRip) !== 0x0f) return false;
		const b1 = this.mem.readU8(curRip + 1);
		let len = 0;
		let isRdtscp = false;
		if (b1 === 0x31) {
			len = 2;
		} else if (b1 === 0x01 && curRip + 3 <= this.mem.byteLength && this.mem.readU8(curRip + 2) === 0xf9) {
			len = 3;
			isRdtscp = true;
		} else {
			return false;
		}
		guestTimeline.advanceInstructions(600);
		const tsc = guestTscTicks();
		this.engine.setReg64(REG_RAX, tsc & 0xffff_ffffn);
		this.engine.setReg64(REG_RDX, (tsc >> 32n) & 0xffff_ffffn);
		if (isRdtscp) {
			this.engine.setReg64(REG_RCX, 0n);
		}
		this.engine.rip = BigInt((curRip + len) >>> 0);
		this.engine.instructionCount += 1n;
		return true;
	}

	private callbackReturnStubBase = 0;

	getCallbackReturnSentinel(): bigint {
		if (this.callbackReturnStubBase === 0) {
			const base = this.mem.heapAlloc(0x1000, true);
			if (base !== 0) {
				// Use a mapped 4 KiB return stub (sentinel at +0x200 with INT3 0xCC) so x64 callbacks
				// inspecting [return_addr - 0x128] read valid memory and X64WasmJit exits cleanly at sentinel.
				const page = new Uint8Array(0x1000).fill(0x90);
				page[0x200] = 0xcc;
				this.mem.writeBytes(base, page);
				this.callbackReturnStubBase = base;
			}
		}
		return this.callbackReturnStubBase !== 0
			? BigInt((this.callbackReturnStubBase + 0x200) >>> 0)
			: BigInt(CALLBACK_RETURN_SENTINEL >>> 0);
	}

	async callGuestX64Async(
		addr: number,
		args: readonly (number | bigint)[],
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
		maxSteps = 5_000_000,
		onFault?: (err: X64Fault) => Promise<boolean> | boolean,
	): Promise<number> {
		const savedRip = this.engine.rip;
		const savedRsp = this.engine.getReg64(REG_RSP);
		const savedHalted = this.engine.halted;
		// a host-initiated callback can run while the guest is parked on an HRT thunk (GetMessage
		// waiting for input): the thunk re-reads its arguments from rcx, rdx, r8 and r9 when it
		// resumes, so the callee's use of the volatile registers must not leak back
		const savedRegs = new BigUint64Array(this.engine.regs);
		const savedRflags = this.engine.rflags;

		// Align stack to 16 bytes, reserve shadow space (32 bytes) + stack args.
		const stackArgs = Math.max(0, args.length - 4);
		let frameBytes = 32 + stackArgs * 8;
		if ((frameBytes & 15) !== 0) frameBytes += 8;
		const alignedSp = ((savedRsp - BigInt(frameBytes)) & ~0xfn) & MASK64;
		this.engine.setReg64(REG_RSP, alignedSp);

		const toU64 = (v: number | bigint): bigint =>
			typeof v === 'bigint' ? (v & MASK64) : (Number.isFinite(v) ? BigInt(v >>> 0) : 0n);

		this.engine.setReg64(REG_RCX, args.length > 0 ? toU64(args[0]) : 0n);
		this.engine.setReg64(REG_RDX, args.length > 1 ? toU64(args[1]) : 0n);
		this.engine.setReg64(REG_R8, args.length > 2 ? toU64(args[2]) : 0n);
		this.engine.setReg64(REG_R9, args.length > 3 ? toU64(args[3]) : 0n);
		for (let i = 4; i < args.length; i++) {
			const slot = (Number(alignedSp & 0xffff_ffffn) + 0x20 + (i - 4) * 8) >>> 0;
			this.mem.writeU64(slot, toU64(args[i]));
		}

		// Push 8-byte sentinel return address so RSP % 16 === 8 on entry.
		const sentinel64 = this.getCallbackReturnSentinel();
		this.push64(sentinel64);
		this.engine.rip = BigInt(addr >>> 0);
		this.engine.halted = false;

		let i = 0;
		while (i < maxSteps) {
			if (this.engine.rip === sentinel64) {
				break;
			}
			const curRip = Number(this.engine.rip & 0xffff_ffffn) >>> 0;
			if (isHleThunkAddress(curRip)) {
				i++;
				if (onHleThunk) {
					const pending = onHleThunk(curRip);
					if (pending !== undefined) await pending;
				} else {
					break;
				}
				continue;
			}
			if (this.jitEnabled) {
				const burst = this.runBurst(Math.min(50_000, maxSteps - i));
				if (burst > 0) {
					i += burst;
					continue;
				}
			}
			let res;
			try {
				res = this.step();
			} catch (err) {
				if (err instanceof X64Fault && onFault && (await onFault(err))) {
					i++;
					continue;
				}
				throw err;
			}
			i++;
			if (res.kind === 'hle') {
				if (onHleThunk) {
					const pending = onHleThunk(res.thunkAddr);
					if (pending !== undefined) await pending;
				} else {
					break;
				}
			} else if (res.kind === 'int3' || res.kind === 'halted') {
				break;
			}
		}

		const retVal = this.engine.getReg32(REG_RAX);
		this.engine.regs.set(savedRegs);
		this.engine.rflags = savedRflags;
		this.engine.setReg64(REG_RSP, savedRsp);
		this.engine.rip = savedRip;
		this.engine.halted = savedHalted;
		return retVal;
	}

	callGuestX64Sync(
		addr: number,
		args: readonly (number | bigint)[],
		onHleThunk?: (thunkAddr: number) => boolean,
		maxSteps = 8192,
	): number {
		const savedRip = this.engine.rip;
		const savedRsp = this.engine.getReg64(REG_RSP);
		const savedHalted = this.engine.halted;
		const savedRegs = new BigUint64Array(this.engine.regs);
		const savedRflags = this.engine.rflags;

		const stackArgs = Math.max(0, args.length - 4);
		let frameBytes = 32 + stackArgs * 8;
		if ((frameBytes & 15) !== 0) frameBytes += 8;
		const alignedSp = ((savedRsp - BigInt(frameBytes)) & ~0xfn) & MASK64;
		this.engine.setReg64(REG_RSP, alignedSp);

		const toU64 = (v: number | bigint): bigint =>
			typeof v === 'bigint' ? (v & MASK64) : (Number.isFinite(v) ? BigInt(v >>> 0) : 0n);

		this.engine.setReg64(REG_RCX, args.length > 0 ? toU64(args[0]) : 0n);
		this.engine.setReg64(REG_RDX, args.length > 1 ? toU64(args[1]) : 0n);
		this.engine.setReg64(REG_R8, args.length > 2 ? toU64(args[2]) : 0n);
		this.engine.setReg64(REG_R9, args.length > 3 ? toU64(args[3]) : 0n);
		for (let i = 4; i < args.length; i++) {
			const slot = (Number(alignedSp & 0xffff_ffffn) + 0x20 + (i - 4) * 8) >>> 0;
			this.mem.writeU64(slot, toU64(args[i]));
		}

		const sentinel64 = this.getCallbackReturnSentinel();
		this.push64(sentinel64);
		this.engine.rip = BigInt(addr >>> 0);
		this.engine.halted = false;

		let i = 0;
		while (i < maxSteps) {
			if (this.engine.rip === sentinel64) {
				break;
			}
			const curRip = Number(this.engine.rip & 0xffff_ffffn) >>> 0;
			if (isHleThunkAddress(curRip)) {
				i++;
				if (!onHleThunk || !onHleThunk(curRip)) {
					break;
				}
				continue;
			}
			const res = this.step();
			i++;
			if (res.kind === 'hle') {
				if (!onHleThunk || !onHleThunk(res.thunkAddr)) {
					break;
				}
			} else if (res.kind === 'int3' || res.kind === 'halted') {
				break;
			}
		}

		const retVal = this.engine.getReg32(REG_RAX);
		this.engine.regs.set(savedRegs);
		this.engine.rflags = savedRflags;
		this.engine.setReg64(REG_RSP, savedRsp);
		this.engine.rip = savedRip;
		this.engine.halted = savedHalted;
		return retVal;
	}

	// X86Cpu-compatible callback & FPU shims for CRT/Win32 HRT interop
	callGuestCdeclAsync(
		addr: number,
		args: readonly number[],
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
		maxSteps = 5_000_000,
	): Promise<number> {
		return this.callGuestX64Async(addr, args, onHleThunk, maxSteps);
	}

	callGuestStdcallAsync(
		addr: number,
		args: readonly number[],
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
		maxSteps = 5_000_000,
	): Promise<number> {
		return this.callGuestX64Async(addr, args, onHleThunk, maxSteps);
	}

	fpuInit(): void {
		this.engine.mxcsr = 0x1f80;
	}
}
