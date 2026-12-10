// Modern x86-64 XSAVE/XRSTOR, XGETBV/XSETBV, CMPXCHG8B/16B, FSGSBASE,
// RDRAND/RDSEED, SYSENTER/SYSEXIT, SMEP/SMAP, INVPCID, and CET ENDBR helpers.

import {
	isCanonical48,
	joinU64,
	MASK32,
	MASK64,
	splitU64,
	XCR0_AVX,
	XCR0_SSE,
	XCR0_SUPPORTED_MASK,
	XCR0_X87,
	type UnifiedMsrBank,
} from './cpuidMsr.ts';

// Architectural exception vectors
export const VEC_UD = 6;
export const VEC_NM = 7;
export const VEC_GP = 13;
export const VEC_PF = 14;
export const VEC_AC = 17;

// RFLAGS bits
export const RFLAGS_IF = 1n << 9n;
export const RFLAGS_VM = 1n << 17n;
export const RFLAGS_AC = 1n << 18n;

// XSAVE layout constants (Intel SDM Vol. 1 Ch. 13)
export const XSAVE_LEGACY_SIZE = 512;
export const XSAVE_HEADER_OFFSET = 512;
export const XSAVE_HEADER_SIZE = 64;
export const XSAVE_YMM_HI_OFFSET = 576;
export const XSAVE_YMM_HI_SIZE = 256;
export const XSAVE_TOTAL_SIZE = 832;
export const XSAVE_COMPACTED_BIT = 1n << 63n;

export const DEFAULT_X87_FCW = 0x037F;
export const DEFAULT_MXCSR = 0x1F80;
export const DEFAULT_MXCSR_MASK = 0x0000FFFF;

export class CpuFaultError extends Error {
	readonly vector: number;
	readonly errorCode: number;

	constructor(vector: number, errorCode: number, message: string) {
		super(message);
		this.name = 'CpuFaultError';
		this.vector = vector;
		this.errorCode = errorCode;
	}
}

export interface XsaveMemory {
	readU8(addr: bigint): number;
	readU16(addr: bigint): number;
	readU32(addr: bigint): number;
	readU64(addr: bigint): bigint;
	writeU8(addr: bigint, val: number): void;
	writeU16(addr: bigint, val: number): void;
	writeU32(addr: bigint, val: number): void;
	writeU64(addr: bigint, val: bigint): void;
}

export interface XsaveState {
	x87Fcw: number;
	x87Fsw: number;
	x87Ftw: number;
	x87Fop: number;
	x87Fip: bigint;
	x87Fdp: bigint;
	mxcsr: number;
	mxcsrMask: number;
	stMm: Uint8Array;
	xmm: Uint8Array;
	ymmHi: Uint8Array;
	xcr0: bigint;
}

export interface XsaveExecOptions {
	cr4Osxsave: boolean;
	cr0Ts?: boolean;
	cpl?: number;
	ia32Xss?: bigint;
}

export function createXsaveState(): XsaveState {
	return {
		x87Fcw: DEFAULT_X87_FCW,
		x87Fsw: 0,
		x87Ftw: 0,
		x87Fop: 0,
		x87Fip: 0n,
		x87Fdp: 0n,
		mxcsr: DEFAULT_MXCSR,
		mxcsrMask: DEFAULT_MXCSR_MASK,
		stMm: new Uint8Array(128),
		xmm: new Uint8Array(256),
		ymmHi: new Uint8Array(256),
		xcr0: XCR0_X87,
	};
}

function isNonZeroBytes(buf: Uint8Array): boolean {
	for (let i = 0; i < buf.length; i++) {
		if (buf[i] !== 0) return true;
	}
	return false;
}

// Compute XINUSE bitmap for x87 (bit 0), SSE (bit 1), and AVX/YMM_Hi128 (bit 2).
export function computeXinuse(state: XsaveState): bigint {
	let xinuse = 0n;

	const x87Modified =
		(state.x87Fcw & 0xFFFF) !== DEFAULT_X87_FCW ||
		(state.x87Fsw & 0xFFFF) !== 0 ||
		(state.x87Ftw & 0xFF) !== 0 ||
		(state.x87Fop & 0xFFFF) !== 0 ||
		state.x87Fip !== 0n ||
		state.x87Fdp !== 0n ||
		isNonZeroBytes(state.stMm);
	if (x87Modified) {
		xinuse |= XCR0_X87;
	}

	const sseModified = (state.mxcsr >>> 0) !== DEFAULT_MXCSR || isNonZeroBytes(state.xmm);
	if (sseModified) {
		xinuse |= XCR0_SSE;
	}

	if (isNonZeroBytes(state.ymmHi)) {
		xinuse |= XCR0_AVX;
	}

	return xinuse;
}

function writeBytes(mem: XsaveMemory, base: bigint, data: Uint8Array): void {
	const len = data.length;
	let i = 0;
	for (; i + 8 <= len; i += 8) {
		const lo =
			(data[i] |
				(data[i + 1] << 8) |
				(data[i + 2] << 16) |
				(data[i + 3] << 24)) >>>
			0;
		const hi =
			(data[i + 4] |
				(data[i + 5] << 8) |
				(data[i + 6] << 16) |
				(data[i + 7] << 24)) >>>
			0;
		mem.writeU64(base + BigInt(i), joinU64(lo, hi));
	}
	for (; i < len; i++) {
		mem.writeU8(base + BigInt(i), data[i]);
	}
}

function readBytes(mem: XsaveMemory, base: bigint, dest: Uint8Array): void {
	const len = dest.length;
	let i = 0;
	for (; i + 8 <= len; i += 8) {
		const q = mem.readU64(base + BigInt(i));
		const { lo, hi } = splitU64(q);
		dest[i] = lo & 0xFF;
		dest[i + 1] = (lo >>> 8) & 0xFF;
		dest[i + 2] = (lo >>> 16) & 0xFF;
		dest[i + 3] = (lo >>> 24) & 0xFF;
		dest[i + 4] = hi & 0xFF;
		dest[i + 5] = (hi >>> 8) & 0xFF;
		dest[i + 6] = (hi >>> 16) & 0xFF;
		dest[i + 7] = (hi >>> 24) & 0xFF;
	}
	for (; i < len; i++) {
		dest[i] = mem.readU8(base + BigInt(i)) & 0xFF;
	}
}

function checkXsaveCommon(addr: bigint, opts: XsaveExecOptions, requireCpl0: boolean): void {
	if (!opts.cr4Osxsave) {
		throw new CpuFaultError(VEC_UD, 0, 'CR4.OSXSAVE is not set');
	}
	if (opts.cr0Ts) {
		throw new CpuFaultError(VEC_NM, 0, 'CR0.TS is set');
	}
	if (requireCpl0 && (opts.cpl ?? 0) !== 0) {
		throw new CpuFaultError(VEC_GP, 0, 'Supervisor XSAVE instruction requires CPL 0');
	}
	if ((addr & 63n) !== 0n) {
		throw new CpuFaultError(VEC_GP, 0, 'XSAVE area address must be 64-byte aligned');
	}
}

function saveX87Component(state: XsaveState, mem: XsaveMemory, addr: bigint): void {
	mem.writeU16(addr + 0n, state.x87Fcw & 0xFFFF);
	mem.writeU16(addr + 2n, state.x87Fsw & 0xFFFF);
	mem.writeU8(addr + 4n, state.x87Ftw & 0xFF);
	mem.writeU8(addr + 5n, 0);
	mem.writeU16(addr + 6n, state.x87Fop & 0xFFFF);
	mem.writeU64(addr + 8n, state.x87Fip & MASK64);
	mem.writeU64(addr + 16n, state.x87Fdp & MASK64);
	writeBytes(mem, addr + 32n, state.stMm);
}

function saveSseComponent(state: XsaveState, mem: XsaveMemory, addr: bigint): void {
	mem.writeU32(addr + 24n, state.mxcsr >>> 0);
	mem.writeU32(addr + 28n, state.mxcsrMask >>> 0);
	writeBytes(mem, addr + 160n, state.xmm);
}

function saveAvxComponent(state: XsaveState, mem: XsaveMemory, addr: bigint): void {
	writeBytes(mem, addr + BigInt(XSAVE_YMM_HI_OFFSET), state.ymmHi);
}

function initX87Component(state: XsaveState): void {
	state.x87Fcw = DEFAULT_X87_FCW;
	state.x87Fsw = 0;
	state.x87Ftw = 0;
	state.x87Fop = 0;
	state.x87Fip = 0n;
	state.x87Fdp = 0n;
	state.stMm.fill(0);
}

function initSseComponent(state: XsaveState): void {
	state.mxcsr = DEFAULT_MXCSR;
	state.xmm.fill(0);
}

function initAvxComponent(state: XsaveState): void {
	state.ymmHi.fill(0);
}

function performXsave(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
	mode: 'xsave' | 'xsaveopt' | 'xsavec' | 'xsaves',
): void {
	const isSupervisor = mode === 'xsaves';
	const isCompacted = mode === 'xsavec' || mode === 'xsaves';
	const skipUnmodified = mode === 'xsaveopt' || isCompacted;

	checkXsaveCommon(addr, opts, isSupervisor);

	const mask = joinU64(eax, edx);
	const available = isSupervisor
		? (state.xcr0 | (opts.ia32Xss ?? 0n)) & XCR0_SUPPORTED_MASK
		: state.xcr0 & XCR0_SUPPORTED_MASK;
	const rfbm = available & mask;
	const xinuse = computeXinuse(state);

	if ((rfbm & XCR0_X87) !== 0n && (!skipUnmodified || (xinuse & XCR0_X87) !== 0n)) {
		saveX87Component(state, mem, addr);
	}
	if ((rfbm & XCR0_SSE) !== 0n && (!skipUnmodified || (xinuse & XCR0_SSE) !== 0n)) {
		saveSseComponent(state, mem, addr);
	}
	if ((rfbm & XCR0_AVX) !== 0n && (!skipUnmodified || (xinuse & XCR0_AVX) !== 0n)) {
		saveAvxComponent(state, mem, addr);
	}

	const headerBase = addr + BigInt(XSAVE_HEADER_OFFSET);
	if (isCompacted) {
		mem.writeU64(headerBase + 0n, xinuse & rfbm);
		mem.writeU64(headerBase + 8n, XSAVE_COMPACTED_BIT | rfbm);
		for (let off = 16n; off < 64n; off += 8n) {
			mem.writeU64(headerBase + off, 0n);
		}
	} else {
		const existingBv = mem.readU64(headerBase + 0n);
		const updatedBv = (existingBv & ~rfbm) | (xinuse & rfbm);
		mem.writeU64(headerBase + 0n, updatedBv);
	}
}

function performXrstor(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
	isSupervisor: boolean,
): void {
	checkXsaveCommon(addr, opts, isSupervisor);

	const mask = joinU64(eax, edx);
	const supported = isSupervisor
		? (state.xcr0 | (opts.ia32Xss ?? 0n)) & XCR0_SUPPORTED_MASK
		: state.xcr0 & XCR0_SUPPORTED_MASK;
	const rfbm = supported & mask;

	const headerBase = addr + BigInt(XSAVE_HEADER_OFFSET);
	const xstateBv = mem.readU64(headerBase + 0n);
	const xcompBv = mem.readU64(headerBase + 8n);

	// Reserved bytes 528..575 in the XSAVE header must be zero.
	for (let off = 16n; off < 64n; off += 8n) {
		if (mem.readU64(headerBase + off) !== 0n) {
			throw new CpuFaultError(VEC_GP, 0, 'Non-zero reserved bytes in XSAVE header');
		}
	}

	const compacted = (xcompBv & XSAVE_COMPACTED_BIT) !== 0n;
	if (compacted) {
		const compComponents = xcompBv & ~XSAVE_COMPACTED_BIT;
		if ((compComponents & ~XCR0_SUPPORTED_MASK) !== 0n) {
			throw new CpuFaultError(VEC_GP, 0, 'Unsupported feature bits in XCOMP_BV');
		}
		if ((xstateBv & ~compComponents) !== 0n) {
			throw new CpuFaultError(VEC_GP, 0, 'XSTATE_BV sets bit not present in XCOMP_BV');
		}
	} else {
		if (xcompBv !== 0n) {
			throw new CpuFaultError(VEC_GP, 0, 'Non-zero XCOMP_BV in standard XSAVE format');
		}
		if ((xstateBv & ~XCR0_SUPPORTED_MASK) !== 0n) {
			throw new CpuFaultError(VEC_GP, 0, 'Unsupported feature bits in XSTATE_BV');
		}
	}

	// Validate MXCSR before mutating state if SSE component will be restored.
	let restoredMxcsr = DEFAULT_MXCSR;
	if ((rfbm & XCR0_SSE) !== 0n && (xstateBv & XCR0_SSE) !== 0n) {
		restoredMxcsr = mem.readU32(addr + 24n) >>> 0;
		if ((restoredMxcsr & ~state.mxcsrMask) !== 0) {
			throw new CpuFaultError(VEC_GP, 0, 'Reserved bits set in MXCSR during XRSTOR');
		}
	}

	if ((rfbm & XCR0_X87) !== 0n) {
		if ((xstateBv & XCR0_X87) !== 0n) {
			state.x87Fcw = mem.readU16(addr + 0n) & 0xFFFF;
			state.x87Fsw = mem.readU16(addr + 2n) & 0xFFFF;
			state.x87Ftw = mem.readU8(addr + 4n) & 0xFF;
			state.x87Fop = mem.readU16(addr + 6n) & 0xFFFF;
			state.x87Fip = mem.readU64(addr + 8n) & MASK64;
			state.x87Fdp = mem.readU64(addr + 16n) & MASK64;
			readBytes(mem, addr + 32n, state.stMm);
		} else {
			initX87Component(state);
		}
	}

	if ((rfbm & XCR0_SSE) !== 0n) {
		if ((xstateBv & XCR0_SSE) !== 0n) {
			state.mxcsr = restoredMxcsr;
			readBytes(mem, addr + 160n, state.xmm);
		} else {
			initSseComponent(state);
		}
	}

	if ((rfbm & XCR0_AVX) !== 0n) {
		if ((xstateBv & XCR0_AVX) !== 0n) {
			readBytes(mem, addr + BigInt(XSAVE_YMM_HI_OFFSET), state.ymmHi);
		} else {
			initAvxComponent(state);
		}
	}
}

export function xsave(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
): void {
	performXsave(state, mem, addr, eax, edx, opts, 'xsave');
}

export function xsaveopt(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
): void {
	performXsave(state, mem, addr, eax, edx, opts, 'xsaveopt');
}

export function xsavec(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
): void {
	performXsave(state, mem, addr, eax, edx, opts, 'xsavec');
}

export function xsaves(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
): void {
	performXsave(state, mem, addr, eax, edx, opts, 'xsaves');
}

export function xrstor(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
): void {
	performXrstor(state, mem, addr, eax, edx, opts, false);
}

export function xrstors(
	state: XsaveState,
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	opts: XsaveExecOptions,
): void {
	performXrstor(state, mem, addr, eax, edx, opts, true);
}

// ============================================================================
// XGETBV / XSETBV
// ============================================================================

export interface XgetbvResult {
	eax: number;
	edx: number;
}

export function xgetbv(
	state: XsaveState,
	ecx: number,
	opts: { cr4Osxsave: boolean },
): XgetbvResult {
	if (!opts.cr4Osxsave) {
		throw new CpuFaultError(VEC_UD, 0, 'XGETBV requires CR4.OSXSAVE');
	}
	const idx = ecx >>> 0;
	if (idx === 0) {
		const { lo, hi } = splitU64(state.xcr0);
		return { eax: lo, edx: hi };
	}
	if (idx === 1) {
		const { lo, hi } = splitU64(state.xcr0 & computeXinuse(state));
		return { eax: lo, edx: hi };
	}
	throw new CpuFaultError(VEC_GP, 0, `Unsupported XCR index ${idx}`);
}

export function xsetbv(
	state: XsaveState,
	ecx: number,
	eax: number,
	edx: number,
	opts: { cr4Osxsave: boolean; cpl: number },
): void {
	if (!opts.cr4Osxsave) {
		throw new CpuFaultError(VEC_UD, 0, 'XSETBV requires CR4.OSXSAVE');
	}
	if (opts.cpl !== 0) {
		throw new CpuFaultError(VEC_GP, 0, 'XSETBV requires CPL 0');
	}
	if ((ecx >>> 0) !== 0) {
		throw new CpuFaultError(VEC_GP, 0, 'XSETBV only supports ECX=0 (XCR0)');
	}

	const val = joinU64(eax, edx);
	if ((val & XCR0_X87) === 0n) {
		throw new CpuFaultError(VEC_GP, 0, 'XCR0 bit 0 (x87) must be 1');
	}
	if ((val & ~XCR0_SUPPORTED_MASK) !== 0n) {
		throw new CpuFaultError(VEC_GP, 0, 'Unsupported bits set in XCR0');
	}
	if ((val & XCR0_AVX) !== 0n && (val & XCR0_SSE) === 0n) {
		throw new CpuFaultError(VEC_GP, 0, 'XCR0.AVX (bit 2) requires XCR0.SSE (bit 1)');
	}

	state.xcr0 = val;
}

// ============================================================================
// CMPXCHG8B / CMPXCHG16B
// ============================================================================

export interface Cmpxchg8bResult {
	zf: boolean;
	eax: number;
	edx: number;
}

export function cmpxchg8b(
	mem: XsaveMemory,
	addr: bigint,
	eax: number,
	edx: number,
	ebx: number,
	ecx: number,
): Cmpxchg8bResult {
	const current = mem.readU64(addr) & MASK64;
	const expected = joinU64(eax, edx);
	if (current === expected) {
		const replacement = joinU64(ebx, ecx);
		mem.writeU64(addr, replacement);
		return { zf: true, eax: eax >>> 0, edx: edx >>> 0 };
	}
	const { lo, hi } = splitU64(current);
	return { zf: false, eax: lo, edx: hi };
}

export interface Cmpxchg16bResult {
	zf: boolean;
	rax: bigint;
	rdx: bigint;
}

export function cmpxchg16b(
	mem: XsaveMemory,
	addr: bigint,
	rax: bigint,
	rdx: bigint,
	rbx: bigint,
	rcx: bigint,
): Cmpxchg16bResult {
	if ((addr & 15n) !== 0n) {
		throw new CpuFaultError(VEC_GP, 0, 'CMPXCHG16B operand must be 16-byte aligned');
	}
	const curLo = mem.readU64(addr) & MASK64;
	const curHi = mem.readU64(addr + 8n) & MASK64;
	const expLo = rax & MASK64;
	const expHi = rdx & MASK64;

	if (curLo === expLo && curHi === expHi) {
		mem.writeU64(addr, rbx & MASK64);
		mem.writeU64(addr + 8n, rcx & MASK64);
		return { zf: true, rax: expLo, rdx: expHi };
	}
	return { zf: false, rax: curLo, rdx: curHi };
}

// ============================================================================
// FSGSBASE
// ============================================================================

export interface FsgsBaseOptions {
	cr4Fsgsbase: boolean;
	operandSize?: 32 | 64;
}

export function rdfsbase(msrs: UnifiedMsrBank, opts: FsgsBaseOptions): bigint {
	if (!opts.cr4Fsgsbase) {
		throw new CpuFaultError(VEC_UD, 0, 'RDFSBASE requires CR4.FSGSBASE');
	}
	return (opts.operandSize ?? 64) === 32 ? msrs.fsBase & MASK32 : msrs.fsBase & MASK64;
}

export function rdgsbase(msrs: UnifiedMsrBank, opts: FsgsBaseOptions): bigint {
	if (!opts.cr4Fsgsbase) {
		throw new CpuFaultError(VEC_UD, 0, 'RDGSBASE requires CR4.FSGSBASE');
	}
	return (opts.operandSize ?? 64) === 32 ? msrs.gsBase & MASK32 : msrs.gsBase & MASK64;
}

export function wrfsbase(msrs: UnifiedMsrBank, value: bigint, opts: FsgsBaseOptions): void {
	if (!opts.cr4Fsgsbase) {
		throw new CpuFaultError(VEC_UD, 0, 'WRFSBASE requires CR4.FSGSBASE');
	}
	const size = opts.operandSize ?? 64;
	const next = size === 32 ? value & MASK32 : value & MASK64;
	if (size === 64 && !isCanonical48(next)) {
		throw new CpuFaultError(VEC_GP, 0, 'WRFSBASE requires a canonical 48-bit address');
	}
	msrs.fsBase = next;
}

export function wrgsbase(msrs: UnifiedMsrBank, value: bigint, opts: FsgsBaseOptions): void {
	if (!opts.cr4Fsgsbase) {
		throw new CpuFaultError(VEC_UD, 0, 'WRGSBASE requires CR4.FSGSBASE');
	}
	const size = opts.operandSize ?? 64;
	const next = size === 32 ? value & MASK32 : value & MASK64;
	if (size === 64 && !isCanonical48(next)) {
		throw new CpuFaultError(VEC_GP, 0, 'WRGSBASE requires a canonical 48-bit address');
	}
	msrs.gsBase = next;
}

// ============================================================================
// RDRAND / RDSEED
// ============================================================================

export interface RandomResult {
	value: bigint;
	cf: boolean;
}

let fallbackRngState = 0x2545F4914F6CDD1Dn ^ BigInt(Date.now());

function xorshift64Star(): bigint {
	let x = fallbackRngState & MASK64;
	if (x === 0n) x = 0x9E3779B97F4A7C15n;
	x ^= x >> 12n;
	x ^= (x << 25n) & MASK64;
	x ^= x >> 27n;
	fallbackRngState = x;
	return (x * 0x2545F4914F6CDD1Dn) & MASK64;
}

function nextRandomU64(): bigint {
	const cryptoObj = globalThis.crypto;
	if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
		const words = new Uint32Array(2);
		cryptoObj.getRandomValues(words);
		return joinU64(words[0], words[1]);
	}
	return xorshift64Star();
}

function maskRandomBits(val: bigint, bits: 16 | 32 | 64): bigint {
	if (bits === 16) return val & 0xFFFFn;
	if (bits === 32) return val & MASK32;
	return val & MASK64;
}

export function rdrand(bits: 16 | 32 | 64 = 64): RandomResult {
	return {
		value: maskRandomBits(nextRandomU64(), bits),
		cf: true,
	};
}

export function rdseed(bits: 16 | 32 | 64 = 64): RandomResult {
	return {
		value: maskRandomBits(nextRandomU64(), bits),
		cf: true,
	};
}

// ============================================================================
// SYSENTER / SYSEXIT
// ============================================================================

export interface SysenterInput {
	rflags: bigint;
	isLongMode?: boolean;
}

export interface SysenterResult {
	cpl: number;
	cs: number;
	ss: number;
	rip: bigint;
	rsp: bigint;
	rflags: bigint;
}

export function sysenter(msrs: UnifiedMsrBank, input: SysenterInput): SysenterResult {
	const baseCs = Number(msrs.sysenterCs & 0xFFFCn);
	if (baseCs === 0) {
		throw new CpuFaultError(VEC_GP, 0, 'SYSENTER with zero IA32_SYSENTER_CS');
	}
	const longMode = input.isLongMode ?? true;
	const rip = longMode ? msrs.sysenterEip & MASK64 : msrs.sysenterEip & MASK32;
	const rsp = longMode ? msrs.sysenterEsp & MASK64 : msrs.sysenterEsp & MASK32;

	return {
		cpl: 0,
		cs: baseCs,
		ss: (baseCs + 8) & 0xFFFC,
		rip,
		rsp,
		rflags: (input.rflags & ~(RFLAGS_IF | RFLAGS_VM)) & MASK64,
	};
}

export interface SysexitInput {
	cpl: number;
	rdx: bigint;
	rcx: bigint;
	is64BitOperand?: boolean;
}

export interface SysexitResult {
	cpl: number;
	cs: number;
	ss: number;
	rip: bigint;
	rsp: bigint;
}

export function sysexit(msrs: UnifiedMsrBank, input: SysexitInput): SysexitResult {
	if (input.cpl !== 0) {
		throw new CpuFaultError(VEC_GP, 0, 'SYSEXIT requires CPL 0');
	}
	const baseCs = Number(msrs.sysenterCs & 0xFFFCn);
	if (baseCs === 0) {
		throw new CpuFaultError(VEC_GP, 0, 'SYSEXIT with zero IA32_SYSENTER_CS');
	}

	const is64 = input.is64BitOperand ?? false;
	const rip = is64 ? input.rdx & MASK64 : input.rdx & MASK32;
	const rsp = is64 ? input.rcx & MASK64 : input.rcx & MASK32;

	if (is64 && (!isCanonical48(rip) || !isCanonical48(rsp))) {
		throw new CpuFaultError(VEC_GP, 0, 'SYSEXIT 64-bit target RIP/RSP must be canonical');
	}

	const csOffset = is64 ? 32 : 16;
	const ssOffset = is64 ? 40 : 24;

	return {
		cpl: 3,
		cs: ((baseCs + csOffset) & 0xFFFC) | 3,
		ss: ((baseCs + ssOffset) & 0xFFFC) | 3,
		rip,
		rsp,
	};
}

// ============================================================================
// SMEP / SMAP (STAC / CLAC), INVPCID, CET ENDBR32 / ENDBR64
// ============================================================================

export function stac(rflags: bigint, cpl: number): bigint {
	if (cpl !== 0) {
		throw new CpuFaultError(VEC_UD, 0, 'STAC requires CPL 0');
	}
	return (rflags | RFLAGS_AC) & MASK64;
}

export function clac(rflags: bigint, cpl: number): bigint {
	if (cpl !== 0) {
		throw new CpuFaultError(VEC_UD, 0, 'CLAC requires CPL 0');
	}
	return (rflags & ~RFLAGS_AC) & MASK64;
}

export function checkSmepViolation(cr4Smep: boolean, cpl: number, isUserPage: boolean): boolean {
	return cr4Smep && cpl < 3 && isUserPage;
}

export function checkSmapViolation(
	cr4Smap: boolean,
	cpl: number,
	rflags: bigint,
	isUserPage: boolean,
): boolean {
	const ac = (rflags & RFLAGS_AC) !== 0n;
	return cr4Smap && cpl < 3 && !ac && isUserPage;
}

export interface InvpcidDescriptor {
	pcidWord: bigint;
	linearAddr: bigint;
}

export interface InvpcidTlbHooks {
	invalidateAddress(pcid: number, linearAddr: bigint): void;
	invalidatePcid(pcid: number): void;
	invalidateAll(includeGlobal: boolean): void;
}

export interface InvpcidOptions {
	cpl: number;
	cr4Pcide?: boolean;
}

export function invpcid(
	type: number,
	descriptor: InvpcidDescriptor,
	tlb: InvpcidTlbHooks,
	opts: InvpcidOptions,
): void {
	if (opts.cpl !== 0) {
		throw new CpuFaultError(VEC_GP, 0, 'INVPCID requires CPL 0');
	}
	if (type < 0 || type > 3) {
		throw new CpuFaultError(VEC_GP, 0, `Invalid INVPCID type ${type}`);
	}

	const pcidWord = descriptor.pcidWord & MASK64;
	if ((pcidWord >> 12n) !== 0n) {
		throw new CpuFaultError(VEC_GP, 0, 'INVPCID descriptor has non-zero reserved PCID bits');
	}
	const pcid = Number(pcidWord & 0xFFFn);

	if ((type === 0 || type === 1) && opts.cr4Pcide === false && pcid !== 0) {
		throw new CpuFaultError(VEC_GP, 0, 'INVPCID with non-zero PCID requires CR4.PCIDE');
	}

	switch (type) {
		case 0: {
			const addr = descriptor.linearAddr & MASK64;
			if (!isCanonical48(addr)) {
				throw new CpuFaultError(VEC_GP, 0, 'INVPCID type 0 requires canonical linear address');
			}
			tlb.invalidateAddress(pcid, addr);
			return;
		}
		case 1:
			tlb.invalidatePcid(pcid);
			return;
		case 2:
			tlb.invalidateAll(true);
			return;
		case 3:
			tlb.invalidateAll(false);
			return;
	}
}

// CET Indirect Branch Tracking instructions (NOPs when CET IBT is not enabled).
export function endbr32(): void {
	return;
}

export function endbr64(): void {
	return;
}
