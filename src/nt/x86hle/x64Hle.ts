// User-mode x86-64 (AMD64 / PE32+) HLE CPU adapter for the Win32 HLE kernel runner.
// Bridges the full 64-bit X64Engine (16 GPRs, RIP-relative addressing, GS: TEB64, SSE2)
// onto GuestMemory and implements the Windows x64 fastcall ABI (RCX, RDX, R8, R9,
// 32-byte shadow space, caller-clean stack returns) so PE32+ binaries dispatch directly
// into Win32HleSubsystem.

import {
	CR0_PG,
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

const STEP_OK = Object.freeze({ kind: 'ok' } as const);
const STEP_HALTED = Object.freeze({ kind: 'halted' } as const);

export class GuestMemoryX64Adapter implements X64PhysMemory {
	readonly mem: GuestMemory;

	constructor(mem: GuestMemory) {
		this.mem = mem;
	}

	private toAddr32(paddr: bigint): number {
		return Number(paddr & 0xffff_ffffn) >>> 0;
	}

	readU8(paddr: bigint): number {
		return this.mem.readU8(this.toAddr32(paddr));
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
		// User-mode HLE does not use port I/O.
	}

	writePort16(_port: number, _val: number): void {
		// User-mode HLE does not use port I/O.
	}

	writePort32(_port: number, _val: number): void {
		// User-mode HLE does not use port I/O.
	}
}

export class X64HleCpu {
	readonly isX64 = true;
	readonly mem: GuestMemory;
	readonly engine: X64Engine;
	jitEnabled = false;

	constructor(mem: GuestMemory) {
		this.mem = mem;
		this.engine = new X64Engine(new GuestMemoryX64Adapter(mem));
		// Flat user-mode 1:1 linear addressing over GuestMemory (no 4-level page tables).
		this.engine.cr0 &= ~CR0_PG;
		this.engine.cpl = 3;
		this.engine.msr.gsBase = BigInt(TEB_ADDR >>> 0);
		this.engine.msr.fsBase = BigInt(TEB_ADDR >>> 0);
		this.engine.setReg64(REG_RSP, BigInt(STACK_TOP >>> 0));
		this.engine.rflags = 0x202n;
		this.engine.syncMmu();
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
			return STEP_HALTED;
		}
		const curRip = Number(this.engine.rip & 0xffff_ffffn) >>> 0;
		if (isHleThunkAddress(curRip)) {
			return { kind: 'hle', thunkAddr: curRip };
		}
		if (this.mem.readU8(curRip) === 0xcc) {
			this.engine.rip = (this.engine.rip + 1n) & MASK64;
			return { kind: 'int3', eip: curRip };
		}
		try {
			this.engine.step();
		} catch (err) {
			if (err instanceof X64Fault) {
				if (err.vector === VEC_BP) {
					return { kind: 'int3', eip: curRip };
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

	async callGuestX64Async(
		addr: number,
		args: readonly (number | bigint)[],
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
		maxSteps = 5_000_000,
	): Promise<number> {
		const savedRip = this.engine.rip;
		const savedRsp = this.engine.getReg64(REG_RSP);
		const savedHalted = this.engine.halted;
		// a host-initiated callback can run while the guest is parked on an HLE thunk (GetMessage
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
		this.push64(BigInt(CALLBACK_RETURN_SENTINEL >>> 0));
		this.engine.rip = BigInt(addr >>> 0);
		this.engine.halted = false;

		const sentinel64 = BigInt(CALLBACK_RETURN_SENTINEL >>> 0);
		for (let i = 0; i < maxSteps; i++) {
			if (this.engine.rip === sentinel64) {
				break;
			}
			const res = this.step();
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

	// X86Cpu-compatible callback & FPU shims for CRT/Win32 HLE interop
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
