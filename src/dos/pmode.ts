// vibeDOS i386 Protected Mode descriptor tables (GDT/LDT/IDT/TSS),
// segment descriptor cache, privilege checks, and interrupt/exception dispatch.

export const EXC_DE = 0;  // Divide Error
export const EXC_DB = 1;  // Debug
export const EXC_NMI = 2; // Non-Maskable Interrupt
export const EXC_BP = 3;  // Breakpoint
export const EXC_OF = 4;  // Overflow
export const EXC_BR = 5;  // Bound Range Exceeded
export const EXC_UD = 6;  // Invalid Opcode
export const EXC_NM = 7;  // Device Not Available
export const EXC_DF = 8;  // Double Fault
export const EXC_TS = 10; // Invalid TSS
export const EXC_NP = 11; // Segment Not Present
export const EXC_SS = 12; // Stack-Segment Fault
export const EXC_GP = 13; // General Protection Fault
export const EXC_PF = 14; // Page Fault

export const EFLAG_IF = 0x00000200;
export const EFLAG_TF = 0x00000100;
export const EFLAG_IOPL_MASK = 0x00003000;
export const EFLAG_IOPL_SHIFT = 12;
export const EFLAG_NT = 0x00004000;
export const EFLAG_RF = 0x00010000;
export const EFLAG_VM = 0x00020000;

export const GATE_CALL_16 = 0x4;
export const GATE_TASK_32 = 0x5;
export const GATE_INT_16 = 0x6;
export const GATE_TRAP_16 = 0x7;
export const GATE_CALL_32 = 0xC;
export const GATE_INT_32 = 0xE;
export const GATE_TRAP_32 = 0xF;

export interface SegmentReg {
	selector: number;
	base: number;
	limit: number;
	access: number;
	granularity: number;
	avl?: boolean;
	is32: boolean;
	isLong?: boolean;
	dpl: number;
	present: boolean;
	type: number;
}

export interface DescriptorTableReg {
	base: number;
	limit: number;
}

export interface SystemSegReg {
	selector: number;
	base: number;
	limit: number;
	access: number;
	type: number;
	present: boolean;
	is32: boolean;
}

export interface IdtGate {
	offset: number;
	selector: number;
	type: number;
	dpl: number;
	present: boolean;
}

export interface CallGate {
	is32: boolean;
	targetSel: number;
	targetOff: number;
	paramCount: number;
	dpl: number;
	present: boolean;
}

export interface DescriptorMemory {
	read8(addr: number): number;
	read16(addr: number): number;
	read32(addr: number): number;
	write8?(addr: number, val: number): void;
}

export class CpuException extends Error {
	readonly vector: number;
	readonly errorCode: number | null;
	readonly cr2: number | null;

	constructor(vector: number, errorCode: number | null = null, cr2: number | null = null) {
		super(`x86 exception #${vector} (err=${errorCode ?? 'none'})`);
		this.vector = vector & 0xFF;
		this.errorCode = errorCode;
		this.cr2 = cr2;
	}
}

export function exceptionHasErrorCode(vector: number): boolean {
	return (
		vector === EXC_DF ||
		vector === EXC_TS ||
		vector === EXC_NP ||
		vector === EXC_SS ||
		vector === EXC_GP ||
		vector === EXC_PF ||
		vector === 17
	);
}

export function makeRealModeSegment(selector: number, dpl = 0): SegmentReg {
	const sel = selector & 0xFFFF;
	return {
		selector: sel,
		base: (sel << 4) >>> 0,
		limit: 0xFFFF,
		access: 0x93 | ((dpl & 3) << 5),
		granularity: 0,
		is32: false,
		isLong: false,
		dpl: dpl & 3,
		present: true,
		type: 0x3,
	};
}

export function makeNullSegment(selector = 0): SegmentReg {
	return {
		selector: selector & 0xFFFF,
		base: 0,
		limit: 0,
		access: 0,
		granularity: 0,
		is32: false,
		isLong: false,
		dpl: 0,
		present: false,
		type: 0,
	};
}

export function makeNullSystemSeg(): SystemSegReg {
	return {
		selector: 0,
		base: 0,
		limit: 0,
		access: 0,
		type: 0,
		present: false,
		is32: false,
	};
}

export function isCodeSegment(seg: SegmentReg): boolean {
	return (seg.access & 0x18) === 0x18;
}

export function isDataSegment(seg: SegmentReg): boolean {
	return (seg.access & 0x18) === 0x10;
}

export function isSystemSegment(seg: SegmentReg): boolean {
	return (seg.access & 0x10) === 0;
}

export function isConformingCode(seg: SegmentReg): boolean {
	return isCodeSegment(seg) && (seg.type & 0x04) !== 0;
}

export function isReadableSegment(seg: SegmentReg): boolean {
	if (isDataSegment(seg)) return true;
	if (isCodeSegment(seg)) return (seg.type & 0x02) !== 0;
	return false;
}

export function isWritableSegment(seg: SegmentReg): boolean {
	return isDataSegment(seg) && (seg.type & 0x02) !== 0;
}

// Parse an 8-byte x86 segment descriptor from GDT or LDT.
export function loadSegmentDescriptor(
	mem: DescriptorMemory,
	sel: number,
	gdtr: DescriptorTableReg,
	ldtr: SystemSegReg,
): SegmentReg {
	const selector = sel & 0xFFFF;
	const ti = (selector >> 2) & 1;
	const offset = selector & 0xFFF8;

	if (ti === 0 && offset === 0) {
		return makeNullSegment(selector);
	}

	let tableBase: number;
	let tableLimit: number;
	if (ti === 0) {
		tableBase = gdtr.base >>> 0;
		tableLimit = gdtr.limit & 0xFFFF;
	} else {
		if (!ldtr.present) {
			throw new CpuException(EXC_GP, selector & 0xFFFC);
		}
		tableBase = ldtr.base >>> 0;
		tableLimit = ldtr.limit >>> 0;
	}

	if (offset + 7 > tableLimit) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}

	const descAddr = (tableBase + offset) >>> 0;
	const lo = mem.read32(descAddr);
	const hi = mem.read32((descAddr + 4) >>> 0);

	const limitLow = lo & 0xFFFF;
	const limitHigh = (hi >>> 16) & 0x0F;
	const rawLimit = (limitLow | (limitHigh << 16)) >>> 0;
	const granularity = (hi >>> 23) & 1;
	const limit = granularity ? (((rawLimit << 12) | 0xFFF) >>> 0) : rawLimit;

	const base = (
		((lo >>> 16) & 0xFFFF) |
		((hi & 0xFF) << 16) |
		(hi & 0xFF000000)
	) >>> 0;

	const access = (hi >>> 8) & 0xFF;
	const type = access & 0x0F;
	const dpl = (access >>> 5) & 3;
	const present = (access & 0x80) !== 0;
	const avl = ((hi >>> 20) & 1) !== 0;
	const isLong = ((hi >>> 21) & 1) !== 0;
	const is32 = ((hi >>> 22) & 1) !== 0;

	return {
		selector,
		base,
		limit,
		access,
		granularity,
		avl,
		is32,
		isLong,
		dpl,
		present,
		type,
	};
}

// Inspect a GDT/LDT selector to check if it points to a 16-bit (0x4) or 32-bit (0xC) Call Gate.
// Returns null if the selector is null or refers to a non-call-gate descriptor.
export function tryLoadCallGate(
	mem: DescriptorMemory,
	sel: number,
	gdtr: DescriptorTableReg,
	ldtr: SystemSegReg,
): CallGate | null {
	const selector = sel & 0xFFFF;
	const ti = (selector >> 2) & 1;
	const offset = selector & 0xFFF8;

	if (ti === 0 && offset === 0) {
		return null;
	}

	let tableBase: number;
	let tableLimit: number;
	if (ti === 0) {
		tableBase = gdtr.base >>> 0;
		tableLimit = gdtr.limit & 0xFFFF;
	} else {
		if (!ldtr.present) {
			throw new CpuException(EXC_GP, selector & 0xFFFC);
		}
		tableBase = ldtr.base >>> 0;
		tableLimit = ldtr.limit >>> 0;
	}

	if (offset + 7 > tableLimit) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}

	const descAddr = (tableBase + offset) >>> 0;
	const lo = mem.read32(descAddr);
	const hi = mem.read32((descAddr + 4) >>> 0);
	const access = (hi >>> 8) & 0xFF;

	// Must be a system descriptor (S = 0) of type 0x4 (16-bit) or 0xC (32-bit).
	if ((access & 0x10) !== 0) {
		return null;
	}
	const type = access & 0x0F;
	if (type !== GATE_CALL_16 && type !== GATE_CALL_32) {
		return null;
	}

	const is32 = type === GATE_CALL_32;
	return {
		is32,
		targetSel: (lo >>> 16) & 0xFFFF,
		targetOff: is32 ? (((lo & 0xFFFF) | (hi & 0xFFFF0000)) >>> 0) : (lo & 0xFFFF),
		paramCount: hi & 0x1F,
		dpl: (access >>> 5) & 3,
		present: (access & 0x80) !== 0,
	};
}

// Load a data or stack segment register with real-mode, V86-mode, or protected-mode checks.
export function loadDataSegment(
	mem: DescriptorMemory,
	sel: number,
	cpl: number,
	isPmode: boolean,
	isV86: boolean,
	gdtr: DescriptorTableReg,
	ldtr: SystemSegReg,
	isStack: boolean,
	existing?: SegmentReg,
): SegmentReg {
	const selector = sel & 0xFFFF;
	if (!isPmode) {
		// Preserve cached limit for unreal mode while updating base to selector << 4.
		const seg = makeRealModeSegment(selector, 0);
		if (existing && existing.limit > 0xFFFF) {
			seg.limit = existing.limit;
			seg.granularity = existing.granularity;
		}
		return seg;
	}
	if (isV86) {
		return makeRealModeSegment(selector, 3);
	}

	const rpl = selector & 3;
	if (isStack) {
		if ((selector & 0xFFFC) === 0) {
			throw new CpuException(EXC_GP, 0);
		}
		const desc = loadSegmentDescriptor(mem, selector, gdtr, ldtr);
		if (rpl !== cpl || desc.dpl !== cpl) {
			throw new CpuException(EXC_GP, selector & 0xFFFC);
		}
		if (!isWritableSegment(desc)) {
			throw new CpuException(EXC_GP, selector & 0xFFFC);
		}
		if (!desc.present) {
			throw new CpuException(EXC_SS, selector & 0xFFFC);
		}
		return desc;
	}

	// DS, ES, FS, GS allow null selector in protected mode.
	if ((selector & 0xFFFC) === 0) {
		return makeNullSegment(selector);
	}

	const desc = loadSegmentDescriptor(mem, selector, gdtr, ldtr);
	if (isSystemSegment(desc) || !isReadableSegment(desc)) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}
	if (!isConformingCode(desc) && (cpl > desc.dpl || rpl > desc.dpl)) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}
	if (!desc.present) {
		throw new CpuException(EXC_NP, selector & 0xFFFC);
	}
	return desc;
}

// Load a code segment register for far JMP/CALL/RET with privilege checks.
export function loadCodeSegment(
	mem: DescriptorMemory,
	sel: number,
	cpl: number,
	isPmode: boolean,
	isV86: boolean,
	gdtr: DescriptorTableReg,
	ldtr: SystemSegReg,
	allowOuterReturn = false,
): { desc: SegmentReg; newCpl: number } {
	const selector = sel & 0xFFFF;
	if (!isPmode) {
		return { desc: makeRealModeSegment(selector, 0), newCpl: 0 };
	}
	if (isV86) {
		return { desc: makeRealModeSegment(selector, 3), newCpl: 3 };
	}

	if ((selector & 0xFFFC) === 0) {
		throw new CpuException(EXC_GP, 0);
	}

	const rpl = selector & 3;
	const desc = loadSegmentDescriptor(mem, selector, gdtr, ldtr);
	if (!isCodeSegment(desc)) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}

	let newCpl = cpl;
	if (allowOuterReturn) {
		if (rpl < cpl) {
			throw new CpuException(EXC_GP, selector & 0xFFFC);
		}
		if (isConformingCode(desc)) {
			if (desc.dpl > rpl) {
				throw new CpuException(EXC_GP, selector & 0xFFFC);
			}
		} else {
			if (desc.dpl !== rpl) {
				throw new CpuException(EXC_GP, selector & 0xFFFC);
			}
		}
		newCpl = rpl;
	} else {
		if (isConformingCode(desc)) {
			if (desc.dpl > cpl) {
				throw new CpuException(EXC_GP, selector & 0xFFFC);
			}
		} else {
			if (rpl > cpl || desc.dpl !== cpl) {
				throw new CpuException(EXC_GP, selector & 0xFFFC);
			}
		}
	}

	if (!desc.present) {
		throw new CpuException(EXC_NP, selector & 0xFFFC);
	}

	desc.selector = (selector & 0xFFFC) | (newCpl & 3);
	return { desc, newCpl };
}

export function loadLdtDescriptor(
	mem: DescriptorMemory,
	sel: number,
	gdtr: DescriptorTableReg,
): SystemSegReg {
	const selector = sel & 0xFFFF;
	if ((selector & 0xFFFC) === 0) {
		return makeNullSystemSeg();
	}
	if ((selector & 0x04) !== 0) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}
	const desc = loadSegmentDescriptor(mem, selector, gdtr, makeNullSystemSeg());
	if (!isSystemSegment(desc) || desc.type !== 0x2) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}
	if (!desc.present) {
		throw new CpuException(EXC_NP, selector & 0xFFFC);
	}
	return {
		selector,
		base: desc.base,
		limit: desc.limit,
		access: desc.access,
		type: desc.type,
		present: true,
		is32: desc.is32,
	};
}

export function loadTrDescriptor(
	mem: DescriptorMemory,
	sel: number,
	gdtr: DescriptorTableReg,
): SystemSegReg {
	const selector = sel & 0xFFFF;
	if ((selector & 0xFFFC) === 0 || (selector & 0x04) !== 0) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}
	const desc = loadSegmentDescriptor(mem, selector, gdtr, makeNullSystemSeg());
	// Type 0x1 = Available 16-bit TSS, 0x9 = Available 32-bit TSS
	if (!isSystemSegment(desc) || (desc.type !== 0x1 && desc.type !== 0x9)) {
		throw new CpuException(EXC_GP, selector & 0xFFFC);
	}
	if (!desc.present) {
		throw new CpuException(EXC_NP, selector & 0xFFFC);
	}
	// Mark TSS descriptor busy (bit 1 of type) in GDT.
	if (mem.write8) {
		const offset = selector & 0xFFF8;
		const accessAddr = (gdtr.base + offset + 5) >>> 0;
		mem.write8(accessAddr, desc.access | 0x02);
	}
	return {
		selector,
		base: desc.base,
		limit: desc.limit,
		access: desc.access | 0x02,
		type: desc.type | 0x02,
		present: true,
		is32: desc.type === 0x9,
	};
}

export function parseIdtGate(
	mem: DescriptorMemory,
	vec: number,
	idtr: DescriptorTableReg,
): IdtGate {
	const offset = (vec & 0xFF) * 8;
	if (offset + 7 > (idtr.limit & 0xFFFF)) {
		throw new CpuException(EXC_GP, offset + 2);
	}
	const addr = (idtr.base + offset) >>> 0;
	const lo = mem.read32(addr);
	const hi = mem.read32((addr + 4) >>> 0);
	return {
		offset: ((lo & 0xFFFF) | (hi & 0xFFFF0000)) >>> 0,
		selector: (lo >>> 16) & 0xFFFF,
		type: (hi >>> 8) & 0x0F,
		dpl: (hi >>> 13) & 3,
		present: ((hi >>> 15) & 1) !== 0,
	};
}

// Read inner-ring stack pointer (SS0:ESP0, SS1:ESP1, SS2:ESP2) from the active TSS.
export function readTssStack(
	mem: DescriptorMemory,
	tr: SystemSegReg,
	targetDpl: number,
): { ss: number; esp: number } {
	if (!tr.present || targetDpl < 0 || targetDpl > 2) {
		throw new CpuException(EXC_TS, tr.selector & 0xFFFC);
	}
	if (tr.is32 || tr.type === 0x9 || tr.type === 0xB) {
		const off = 4 + targetDpl * 8;
		if (off + 5 > tr.limit) {
			throw new CpuException(EXC_TS, tr.selector & 0xFFFC);
		}
		const esp = mem.read32((tr.base + off) >>> 0);
		const ss = mem.read16((tr.base + off + 4) >>> 0);
		return { ss, esp };
	}
	// 16-bit TSS
	const off = 2 + targetDpl * 4;
	if (off + 3 > tr.limit) {
		throw new CpuException(EXC_TS, tr.selector & 0xFFFC);
	}
	const sp = mem.read16((tr.base + off) >>> 0);
	const ss = mem.read16((tr.base + off + 2) >>> 0);
	return { ss, esp: sp };
}

export interface ProtectedModeCpu {
	eip: number;
	eflags: number;
	cpl: number;
	halted: boolean;
	readonly regs: Uint32Array;
	readonly sregs: Uint16Array;
	readonly segCache: SegmentReg[];
	readonly gdtr: DescriptorTableReg;
	readonly idtr: DescriptorTableReg;
	readonly ldtr: SystemSegReg;
	readonly tr: SystemSegReg;
	push16(val: number): void;
	push32(val: number): void;
	pop16(): number;
	pop32(): number;
	setSegmentCache(segIdx: number, desc: SegmentReg): void;
	getDescriptorMemory(): DescriptorMemory;
}

const SREG_ES = 0;
const SREG_CS = 1;
const SREG_SS = 2;
const SREG_DS = 3;
const SREG_FS = 4;
const SREG_GS = 5;
const REG_ESP = 4;

// Protected-mode INT / hardware IRQ / CPU exception dispatch through 8-byte IDT gates.
export function dispatchProtectedInterrupt(
	cpu: ProtectedModeCpu,
	vec: number,
	isSoftwareInt: boolean,
	errorCode: number | null,
): void {
	cpu.halted = false;
	const mem = cpu.getDescriptorMemory();
	const gate = parseIdtGate(mem, vec, cpu.idtr);

	if (isSoftwareInt && cpu.cpl > gate.dpl) {
		throw new CpuException(EXC_GP, (vec & 0xFF) * 8 + 2);
	}
	if (!gate.present) {
		throw new CpuException(EXC_NP, (vec & 0xFF) * 8 + 2);
	}

	const is32Gate = gate.type === GATE_INT_32 || gate.type === GATE_TRAP_32;
	const is16Gate = gate.type === GATE_INT_16 || gate.type === GATE_TRAP_16;
	if (!is32Gate && !is16Gate) {
		throw new CpuException(EXC_GP, (vec & 0xFF) * 8 + 2);
	}

	const targetSel = gate.selector;
	if ((targetSel & 0xFFFC) === 0) {
		throw new CpuException(EXC_GP, 0);
	}
	const csDesc = loadSegmentDescriptor(mem, targetSel, cpu.gdtr, cpu.ldtr);
	if (!isCodeSegment(csDesc)) {
		throw new CpuException(EXC_GP, targetSel & 0xFFFC);
	}
	if (!csDesc.present) {
		throw new CpuException(EXC_NP, targetSel & 0xFFFC);
	}
	if (csDesc.dpl > cpu.cpl) {
		throw new CpuException(EXC_GP, targetSel & 0xFFFC);
	}

	const oldEflags = cpu.eflags >>> 0;
	const oldCs = cpu.sregs[SREG_CS];
	const oldEip = cpu.eip >>> 0;
	const oldSs = cpu.sregs[SREG_SS];
	const oldEsp = cpu.regs[REG_ESP] >>> 0;
	const fromV86 = (oldEflags & EFLAG_VM) !== 0;

	const newCpl = isConformingCode(csDesc) ? cpu.cpl : csDesc.dpl;
	const ringChange = newCpl < cpu.cpl || fromV86;

	if (ringChange) {
		const tssStack = readTssStack(mem, cpu.tr, newCpl);
		const newSsDesc = loadDataSegment(
			mem,
			tssStack.ss,
			newCpl,
			true,
			false,
			cpu.gdtr,
			cpu.ldtr,
			true,
		);
		const oldGs = cpu.sregs[SREG_GS];
		const oldFs = cpu.sregs[SREG_FS];
		const oldDs = cpu.sregs[SREG_DS];
		const oldEs = cpu.sregs[SREG_ES];

		cpu.cpl = newCpl;
		if (fromV86) {
			// Clear VM before pushing the Ring-0 stack frame so SS:ESP uses protected-mode
			// descriptor addressing rather than V86 (SS<<4)+(ESP&0xFFFF).
			cpu.eflags = (oldEflags & ~EFLAG_VM) >>> 0;
		}
		cpu.setSegmentCache(SREG_SS, newSsDesc);
		cpu.regs[REG_ESP] = newSsDesc.is32 ? (tssStack.esp >>> 0) : ((cpu.regs[REG_ESP] & 0xFFFF0000) | (tssStack.esp & 0xFFFF));

		if (fromV86) {
			if (is32Gate) {
				cpu.push32(oldGs);
				cpu.push32(oldFs);
				cpu.push32(oldDs);
				cpu.push32(oldEs);
			} else {
				cpu.push16(oldGs);
				cpu.push16(oldFs);
				cpu.push16(oldDs);
				cpu.push16(oldEs);
			}
			cpu.setSegmentCache(SREG_ES, makeNullSegment(0));
			cpu.setSegmentCache(SREG_DS, makeNullSegment(0));
			cpu.setSegmentCache(SREG_FS, makeNullSegment(0));
			cpu.setSegmentCache(SREG_GS, makeNullSegment(0));
		}

		if (is32Gate) {
			cpu.push32(oldSs);
			cpu.push32(oldEsp);
		} else {
			cpu.push16(oldSs);
			cpu.push16(oldEsp & 0xFFFF);
		}
	}

	if (is32Gate) {
		cpu.push32(oldEflags);
		cpu.push32(oldCs);
		cpu.push32(oldEip);
		if (errorCode !== null) {
			cpu.push32(errorCode >>> 0);
		}
	} else {
		cpu.push16(oldEflags & 0xFFFF);
		cpu.push16(oldCs);
		cpu.push16(oldEip & 0xFFFF);
		if (errorCode !== null) {
			cpu.push16(errorCode & 0xFFFF);
		}
	}

	let nextFlags = oldEflags & ~(EFLAG_TF | EFLAG_NT | EFLAG_RF | EFLAG_VM);
	if (gate.type === GATE_INT_32 || gate.type === GATE_INT_16) {
		nextFlags &= ~EFLAG_IF;
	}
	cpu.eflags = nextFlags >>> 0;
	cpu.cpl = newCpl;
	csDesc.selector = (targetSel & 0xFFFC) | (newCpl & 3);
	cpu.setSegmentCache(SREG_CS, csDesc);
	cpu.eip = is32Gate ? (gate.offset >>> 0) : (gate.offset & 0xFFFF);
}

// Protected-mode IRET / IRETD including Ring 0 -> Ring 3 and Ring 0 -> V86 returns.
export function performProtectedIret(
	cpu: ProtectedModeCpu,
	op32: boolean,
	eflagsMask: number,
	flagsFixedOn: number,
): void {
	const savedEsp = cpu.regs[REG_ESP];
	try {
		const mem = cpu.getDescriptorMemory();
		const oldCpl = cpu.cpl;
		const oldIopl = (cpu.eflags & EFLAG_IOPL_MASK) >>> EFLAG_IOPL_SHIFT;

		const newEip = op32 ? cpu.pop32() : cpu.pop16();
		const newCs = (op32 ? cpu.pop32() : cpu.pop16()) & 0xFFFF;
		const rawFlags = op32 ? cpu.pop32() : ((cpu.eflags & 0xFFFF0000) | cpu.pop16());

		// Return to Virtual-8086 mode (Ring 0 + VM bit set in popped EFLAGS).
		if (op32 && oldCpl === 0 && (rawFlags & EFLAG_VM) !== 0) {
			const newEsp = cpu.pop32();
			const newSs = cpu.pop32() & 0xFFFF;
			const newEs = cpu.pop32() & 0xFFFF;
			const newDs = cpu.pop32() & 0xFFFF;
			const newFs = cpu.pop32() & 0xFFFF;
			const newGs = cpu.pop32() & 0xFFFF;

			cpu.eflags = ((rawFlags & eflagsMask) | flagsFixedOn) >>> 0;
			cpu.cpl = 3;
			cpu.setSegmentCache(SREG_CS, makeRealModeSegment(newCs, 3));
			cpu.setSegmentCache(SREG_SS, makeRealModeSegment(newSs, 3));
			cpu.setSegmentCache(SREG_ES, makeRealModeSegment(newEs, 3));
			cpu.setSegmentCache(SREG_DS, makeRealModeSegment(newDs, 3));
			cpu.setSegmentCache(SREG_FS, makeRealModeSegment(newFs, 3));
			cpu.setSegmentCache(SREG_GS, makeRealModeSegment(newGs, 3));
			cpu.regs[REG_ESP] = newEsp >>> 0;
			cpu.eip = newEip & 0xFFFF;
			return;
		}

		const { desc: csDesc, newCpl } = loadCodeSegment(
			mem,
			newCs,
			oldCpl,
			true,
			false,
			cpu.gdtr,
			cpu.ldtr,
			true,
		);

		if (newCpl > oldCpl) {
			// Outer privilege level return (e.g., Ring 0 -> Ring 3): pop ESP and SS.
			const newEsp = op32 ? cpu.pop32() : cpu.pop16();
			const newSs = (op32 ? cpu.pop32() : cpu.pop16()) & 0xFFFF;
			const ssDesc = loadDataSegment(
				mem,
				newSs,
				newCpl,
				true,
				false,
				cpu.gdtr,
				cpu.ldtr,
				true,
			);
			cpu.cpl = newCpl;
			cpu.setSegmentCache(SREG_SS, ssDesc);
			cpu.regs[REG_ESP] = ssDesc.is32
				? (newEsp >>> 0)
				: ((cpu.regs[REG_ESP] & 0xFFFF0000) | (newEsp & 0xFFFF));

			// Clear data segments whose DPL is more privileged than the new CPL.
			for (const sIdx of [SREG_ES, SREG_DS, SREG_FS, SREG_GS]) {
				const seg = cpu.segCache[sIdx];
				if ((seg.selector & 0xFFFC) !== 0 && !isConformingCode(seg) && seg.dpl < newCpl) {
					cpu.setSegmentCache(sIdx, makeNullSegment(0));
				}
			}
		}

		// Update EFLAGS respecting CPL and IOPL privilege rules.
		let allowedMask = eflagsMask & ~EFLAG_VM;
		if (oldCpl > 0) {
			allowedMask &= ~EFLAG_IOPL_MASK;
		}
		if (oldCpl > oldIopl) {
			allowedMask &= ~EFLAG_IF;
		}
		cpu.eflags = (((cpu.eflags & ~allowedMask) | (rawFlags & allowedMask) | flagsFixedOn) >>> 0);
		cpu.setSegmentCache(SREG_CS, csDesc);
		cpu.eip = op32 ? (newEip >>> 0) : (newEip & 0xFFFF);
	} catch (err) {
		cpu.regs[REG_ESP] = savedEsp;
		throw err;
	}
}
