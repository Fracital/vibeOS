// Adapter bridging pre-lifted x86-64 AOT WASM modules (such as
// public/vibedos-wasm/apps/roblox-studio64/RobloxStudioBeta.wasm, produced by
// rust/crates/vibe-exe2c with -DVIBE_CHECKED_MEM) onto GuestMemory and X64HleCpu.
//
// Exact ABI matches rust/crates/vibe-exe2c/src/lift.rs (emit_vibe_cpu64_header):
//   - Imports: env.{memory, vibe_fallback64(u64 ripOrAddr, i32 cpuPtr), vibe_hle_call64(u32 thunkId, i32 cpuPtr)}
//   - Exports: {__stack_pointer (mutable i32 global), vibe_dispatch64(u64 target, i32 cpuPtr, i32 memPtr),
//               vibe_get_entry_va64() -> u64, vibe_exec64(i32 cpuPtr, i32 memPtr)}
//   - VibeCpu64 struct is 432 bytes (16 GPRs, rip, rflags, fs_base, gs_base, mem_size, halted, reserved, xmm[16]).
//
// Memory model note:
//   RobloxStudioBeta.wasm was compiled with -DVIBE_CHECKED_MEM against flat VA:
//   each load/store checks (addr <= cpu->mem_size && width <= cpu->mem_size - addr)
//   and traps via cpu->halted = 4; vibe_fallback64(addr, cpu) when out of bounds.
//   In GuestMemory's 32-bit flat linear space (memPtr = 0), stack/heap/low-RAM accesses
//   execute natively inside WASM, while unmapped high-VA accesses (such as 0x140000000+)
//   trap accurately through vibe_fallback64 with reason = 'mem_trap'.

import type { GuestMemory } from './memory';
import type { X64HleCpu } from './x64Hle';
import {
	REG_RAX,
	REG_RCX,
	REG_RDX,
	REG_RBX,
	REG_RSP,
	REG_RBP,
	REG_RSI,
	REG_RDI,
	REG_R8,
	REG_R9,
	REG_R10,
	REG_R11,
	REG_R12,
	REG_R13,
	REG_R14,
	REG_R15,
} from '../../dos/x64';

export const VIBE_CPU64_SIZE = 432;
export const VIBE_CPU64_XMM_BYTES = 256;
export const VIBE_AOT_DEFAULT_SCRATCH_STACK_BYTES = 64 * 1024;
export const VIBE_AOT_DEFAULT_CALLBACK_LIMIT = 1024;

export const VIBE_CPU64_OFFSETS = {
	RAX: 0,
	RCX: 8,
	RDX: 16,
	RBX: 24,
	RSP: 32,
	RBP: 40,
	RSI: 48,
	RDI: 56,
	R8: 64,
	R9: 72,
	R10: 80,
	R11: 88,
	R12: 96,
	R13: 104,
	R14: 112,
	R15: 120,
	RIP: 128,
	RFLAGS: 136,
	FS_BASE: 144,
	GS_BASE: 152,
	MEM_SIZE: 160,
	HALTED: 168,
	RESERVED: 172,
	XMM: 176,
} as const;

// Halted codes written by vibe-exe2c lift.rs into cpu->halted (offset 168).
export const VIBE_HALTED_OK = 0;
export const VIBE_HALTED_EXIT = 1;
export const VIBE_HALTED_UNLIFTED_DISPATCH = 2;
export const VIBE_HALTED_FALLBACK_INSN = 3;
export const VIBE_HALTED_MEM_TRAP = 4;

export type X64AotFallbackReason =
	| 'mem_trap'
	| 'unlifted_dispatch'
	| 'fallback_insn'
	| 'unknown';

export interface Studio64ThunkInfo {
	readonly thunkId: number;
	readonly dll: string;
	readonly name: string;
	readonly iatVa: bigint;
	readonly delayLoad: boolean;
}

export interface RawStudio64Manifest {
	blocks?: number;
	insns?: number;
	lifted_insns?: number;
	fallback_insns?: number;
	fallback_mnemonics?: Record<string, number>;
	entry_va?: string;
	image_base?: string;
	lifted_funcs?: string[];
	thunks?: Array<{
		thunk_id: number;
		dll: string;
		name: string;
		iat_va: string;
		delay_load?: boolean;
	}>;
}

export interface Studio64Manifest {
	readonly entryVa: bigint;
	readonly imageBase: bigint;
	readonly blocks: number;
	readonly insns: number;
	readonly liftedInsns: number;
	readonly fallbackInsns: number;
	readonly fallbackMnemonics: Record<string, number>;
	readonly liftedFuncs: Set<bigint>;
	readonly liftedFuncList: readonly bigint[];
	readonly thunksById: Map<number, Studio64ThunkInfo>;
	readonly thunksByIatVa: Map<bigint, Studio64ThunkInfo>;
}

export interface VibeCpu64State {
	rax: bigint;
	rcx: bigint;
	rdx: bigint;
	rbx: bigint;
	rsp: bigint;
	rbp: bigint;
	rsi: bigint;
	rdi: bigint;
	r8: bigint;
	r9: bigint;
	r10: bigint;
	r11: bigint;
	r12: bigint;
	r13: bigint;
	r14: bigint;
	r15: bigint;
	rip: bigint;
	rflags: bigint;
	fsBase: bigint;
	gsBase: bigint;
	memSize: bigint;
	halted: number;
	reserved: number;
	xmm: Uint8Array;
}

export interface X64AotFallbackEvent {
	readonly reason: X64AotFallbackReason;
	readonly ripOrAddr: bigint;
	readonly ripOrAddrHex: string;
	readonly halted: number;
	readonly cpu: VibeCpu64State;
}

export interface X64AotHleEvent {
	readonly thunkId: number;
	readonly thunk: Studio64ThunkInfo | null;
	readonly callerRip: bigint;
	readonly callerRipHex: string;
	readonly cpu: VibeCpu64State;
}

export type X64AotFallbackAction = 'abort' | 'continue';

export interface X64AotCallbacks {
	/**
	 * Called when lifted code invokes an IAT thunk via vibe_hle_call64(thunk_id, cpu).
	 * Return true if the thunk was handled (execution continues), or false/undefined
	 * to record it as unhandled (caller may choose to abort via abortOnUnhandledHle).
	 */
	onHleCall?: (event: X64AotHleEvent, cpuPtr: number, view: DataView) => boolean | void;
	/**
	 * Called when lifted code hits a memory bounds trap (halted=4), unlifted dispatch
	 * target (halted=2), or unlifted instruction fallback (halted=3).
	 * Return 'abort' to unwind the current call cleanly, or 'continue' to let WASM return.
	 */
	onFallback?: (event: X64AotFallbackEvent, cpuPtr: number, view: DataView) => X64AotFallbackAction | void;
	/**
	 * Abort cleanly when an unhandled HLE thunk is encountered. Default: true.
	 */
	abortOnUnhandledHle?: boolean;
	/**
	 * Abort cleanly on vibe_fallback64 unless onFallback explicitly returns 'continue'. Default: true.
	 */
	abortOnFallback?: boolean;
	/**
	 * Safety cap on callbacks per single WASM call to prevent infinite loops. Default: 1024.
	 */
	callbackLimit?: number;
}

export interface X64AotCallOptions {
	cpu?: Partial<VibeCpu64State>;
	memPtr?: number;
	memSize?: bigint;
	returnSentinel?: bigint;
}

export interface X64AotCallResult {
	readonly targetVa: bigint;
	readonly targetVaHex: string;
	readonly returnedCleanly: boolean;
	readonly abortedBy: 'none' | 'fallback' | 'unhandled_hle' | 'callback_limit' | 'trap';
	readonly halted: number;
	readonly cpu: VibeCpu64State;
	readonly hleCalls: readonly X64AotHleEvent[];
	readonly fallbacks: readonly X64AotFallbackEvent[];
	readonly durationMs: number;
	readonly error?: string;
}

export interface X64AotBridgeStats {
	calls: number;
	cleanReturns: number;
	abortedCalls: number;
	hleCalls: number;
	hleHandled: number;
	hleUnhandled: number;
	fallbacks: number;
	memTraps: number;
	unliftedDispatches: number;
	fallbackInsns: number;
	traps: number;
}

export interface X64AotImageVaMapping {
	/** Unrebased PE64 image base baked into lifted RIP-relative globals (default: manifest.imageBase or 0x140000000n). */
	imageBase?: bigint;
	/** SizeOfImage upper bound covering mapped sections (default: 0x0f700000n for RobloxStudioBeta.exe). */
	imageSize?: bigint;
}

export interface Studio64PeSectionRange {
	readonly name: string;
	readonly virtualAddress: number;
	readonly virtualSize: number;
	readonly rawSize: number;
	readonly rawPtr: number;
}

export interface MappedPeSectionsResult {
	readonly imageBase: bigint;
	readonly low32Base: number;
	readonly imageSize: number;
	readonly memSizeLimit: bigint;
	readonly sections: readonly Studio64PeSectionRange[];
}

export const STUDIO64_IMAGE_BASE = 0x140000000n;
export const STUDIO64_IMAGE_SIZE = 0x0f700000n;
export const STUDIO64_IMAGE_VA_LOW32_BASE = 0x40000000;
export const STUDIO64_IMAGE_VA_REQUIRED_BYTES = 0x4f700000;
export const STUDIO64_SECURITY_COOKIE_RVA = 0x0e104338;
export const STUDIO64_DEFAULT_MIRROR_SECTIONS: readonly string[] = Object.freeze([
	'.rodata',
	'.rdata',
	'.data',
	'.pdata',
]);

/**
 * Parse PE64 section headers from raw image bytes and copy selected sections
 * directly into linear memory at `(imageBase + virtualAddress) & 0xffffffff`.
 * Because WASM32 truncates 64-bit guest addresses to u32 linear offsets,
 * `0x140000000..0x14f66c000` lands at `0x40000000..0x4f66c000`, disjoint from
 * low RAM, stack, TEB/PEB, and the lower GuestMemory heap.
 */
export function mapPeSectionsIntoImageVa(
	memory: WebAssembly.Memory,
	peBytes: Uint8Array,
	imageBaseOverride?: bigint,
	sectionNames: readonly string[] = STUDIO64_DEFAULT_MIRROR_SECTIONS,
): MappedPeSectionsResult {
	if (peBytes.byteLength < 0x40) {
		throw new Error('mapPeSectionsIntoImageVa: PE buffer too small for DOS header');
	}
	const dv = new DataView(peBytes.buffer, peBytes.byteOffset, peBytes.byteLength);
	const peOff = dv.getUint32(0x3c, true);
	if (peOff + 24 > peBytes.byteLength || dv.getUint32(peOff, true) !== 0x00004550) {
		throw new Error('mapPeSectionsIntoImageVa: invalid PE signature');
	}
	const numSections = dv.getUint16(peOff + 6, true);
	const optSize = dv.getUint16(peOff + 20, true);
	const optOff = peOff + 24;
	if (optOff + optSize > peBytes.byteLength || optSize < 64) {
		throw new Error('mapPeSectionsIntoImageVa: truncated PE optional header');
	}
	const imageBase = BigInt.asUintN(64, imageBaseOverride ?? dv.getBigUint64(optOff + 24, true));
	const imageSize = dv.getUint32(optOff + 56, true);
	const low32Base = Number(imageBase & 0xffff_ffffn) >>> 0;
	const low32End = low32Base + imageSize;
	if (low32End > memory.buffer.byteLength) {
		throw new Error(
			`mapPeSectionsIntoImageVa: linear memory (${memory.buffer.byteLength} bytes) too small for 0x${low32Base.toString(16)}..0x${low32End.toString(16)}`,
		);
	}
	const wanted = new Set(sectionNames);
	const secTableOff = optOff + optSize;
	const u8 = new Uint8Array(memory.buffer);
	const mapped: Studio64PeSectionRange[] = [];
	const td = new TextDecoder('ascii');
	for (let i = 0; i < numSections; i++) {
		const off = secTableOff + i * 40;
		if (off + 40 > peBytes.byteLength) break;
		const rawName = peBytes.subarray(off, off + 8);
		let nameEnd = 0;
		while (nameEnd < 8 && rawName[nameEnd] !== 0) nameEnd++;
		const name = td.decode(rawName.subarray(0, nameEnd));
		if (!wanted.has(name)) continue;
		const virtualSize = dv.getUint32(off + 8, true);
		const virtualAddress = dv.getUint32(off + 12, true);
		const rawSize = dv.getUint32(off + 16, true);
		const rawPtr = dv.getUint32(off + 20, true);
		if (rawPtr + rawSize > peBytes.byteLength) {
			throw new Error(`mapPeSectionsIntoImageVa: section ${name} exceeds PE buffer`);
		}
		const dst = low32Base + virtualAddress;
		if (dst + Math.max(virtualSize, rawSize) > memory.buffer.byteLength) {
			throw new Error(`mapPeSectionsIntoImageVa: section ${name} exceeds linear memory`);
		}
		u8.set(peBytes.subarray(rawPtr, rawPtr + rawSize), dst);
		if (virtualSize > rawSize) {
			u8.fill(0, dst + rawSize, dst + virtualSize);
		}
		mapped.push({ name, virtualAddress, virtualSize, rawSize, rawPtr });
	}
	return {
		imageBase,
		low32Base,
		imageSize,
		memSizeLimit: BigInt.asUintN(64, imageBase + BigInt(imageSize)),
		sections: mapped,
	};
}

export interface X64AotStudio64Options {
	wasm: WebAssembly.Module | ArrayBuffer | Uint8Array;
	manifest?: Studio64Manifest | RawStudio64Manifest | string;
	memory?: WebAssembly.Memory;
	guestMemory?: GuestMemory;
	cpuPtr?: number;
	scratchStackTop?: number;
	scratchStackBytes?: number;
	callbacks?: X64AotCallbacks;
	/**
	 * Opt-in flat image-VA mirror configuration. When enabled and the backing
	 * WebAssembly.Memory covers `(imageBase + imageSize) & 0xffffffff`, lifted
	 * code passes `imageBase + imageSize` as `cpu->mem_size`, allowing direct
	 * zero-overhead RIP-relative loads/stores into `.rdata`/`.data` globals
	 * (such as __security_cookie at 0x14e104338).
	 */
	imageVaMapping?: X64AotImageVaMapping | boolean;
}

const GPR_INDICES = [
	REG_RAX,
	REG_RCX,
	REG_RDX,
	REG_RBX,
	REG_RSP,
	REG_RBP,
	REG_RSI,
	REG_RDI,
	REG_R8,
	REG_R9,
	REG_R10,
	REG_R11,
	REG_R12,
	REG_R13,
	REG_R14,
	REG_R15,
] as const;

const MASK64 = 0xffff_ffff_ffff_ffffn;

class AotAbortSignal extends Error {
	readonly reason: 'fallback' | 'unhandled_hle' | 'callback_limit';
	constructor(reason: 'fallback' | 'unhandled_hle' | 'callback_limit') {
		super(`x64AotBridge abort: ${reason}`);
		this.reason = reason;
	}
}

function nowMs(): number {
	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();
}

const EMPTY_HLE_CALLS: readonly X64AotHleEvent[] = Object.freeze([]);
const EMPTY_FALLBACKS: readonly X64AotFallbackEvent[] = Object.freeze([]);

function formatHex64(va: bigint): string {
	return '0x' + BigInt.asUintN(64, va).toString(16).padStart(16, '0');
}

function classifyHalted(halted: number): X64AotFallbackReason {
	switch (halted) {
		case VIBE_HALTED_MEM_TRAP:
			return 'mem_trap';
		case VIBE_HALTED_UNLIFTED_DISPATCH:
			return 'unlifted_dispatch';
		case VIBE_HALTED_FALLBACK_INSN:
			return 'fallback_insn';
		default:
			return 'unknown';
	}
}

export function createZeroVibeCpu64State(rip = 0n, memSize = 0n): VibeCpu64State {
	return {
		rax: 0n,
		rcx: 0n,
		rdx: 0n,
		rbx: 0n,
		rsp: 0n,
		rbp: 0n,
		rsi: 0n,
		rdi: 0n,
		r8: 0n,
		r9: 0n,
		r10: 0n,
		r11: 0n,
		r12: 0n,
		r13: 0n,
		r14: 0n,
		r15: 0n,
		rip: BigInt.asUintN(64, rip),
		rflags: 0x202n,
		fsBase: 0n,
		gsBase: 0n,
		memSize: BigInt.asUintN(64, memSize),
		halted: VIBE_HALTED_OK,
		reserved: 0,
		xmm: new Uint8Array(VIBE_CPU64_XMM_BYTES),
	};
}

export function parseStudio64Manifest(rawOrJson: Studio64Manifest | RawStudio64Manifest | string): Studio64Manifest {
	if (typeof rawOrJson === 'object' && rawOrJson !== null && 'liftedFuncs' in rawOrJson) {
		return rawOrJson;
	}
	const raw: RawStudio64Manifest = typeof rawOrJson === 'string'
		? (JSON.parse(rawOrJson) as RawStudio64Manifest)
		: rawOrJson;

	const entryVa = raw.entry_va ? BigInt.asUintN(64, BigInt(raw.entry_va)) : 0n;
	const imageBase = raw.image_base ? BigInt.asUintN(64, BigInt(raw.image_base)) : 0n;
	const liftedFuncs = new Set<bigint>();
	const liftedFuncList: bigint[] = [];
	if (Array.isArray(raw.lifted_funcs)) {
		for (const vaStr of raw.lifted_funcs) {
			const va = BigInt.asUintN(64, BigInt(vaStr));
			if (!liftedFuncs.has(va)) {
				liftedFuncs.add(va);
				liftedFuncList.push(va);
			}
		}
	}

	const thunksById = new Map<number, Studio64ThunkInfo>();
	const thunksByIatVa = new Map<bigint, Studio64ThunkInfo>();
	if (Array.isArray(raw.thunks)) {
		for (const t of raw.thunks) {
			const info: Studio64ThunkInfo = {
				thunkId: t.thunk_id >>> 0,
				dll: String(t.dll ?? ''),
				name: String(t.name ?? ''),
				iatVa: t.iat_va ? BigInt.asUintN(64, BigInt(t.iat_va)) : 0n,
				delayLoad: Boolean(t.delay_load),
			};
			thunksById.set(info.thunkId, info);
			if (info.iatVa !== 0n) {
				thunksByIatVa.set(info.iatVa, info);
			}
		}
	}

	return {
		entryVa,
		imageBase,
		blocks: raw.blocks ?? 0,
		insns: raw.insns ?? 0,
		liftedInsns: raw.lifted_insns ?? 0,
		fallbackInsns: raw.fallback_insns ?? 0,
		fallbackMnemonics: raw.fallback_mnemonics ? { ...raw.fallback_mnemonics } : {},
		liftedFuncs,
		liftedFuncList,
		thunksById,
		thunksByIatVa,
	};
}

export function writeVibeCpu64(memory: WebAssembly.Memory, cpuPtr: number, state: VibeCpu64State): void {
	const dv = new DataView(memory.buffer);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RAX, state.rax & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RCX, state.rcx & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RDX, state.rdx & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RBX, state.rbx & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RSP, state.rsp & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RBP, state.rbp & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RSI, state.rsi & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RDI, state.rdi & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R8, state.r8 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R9, state.r9 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R10, state.r10 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R11, state.r11 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R12, state.r12 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R13, state.r13 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R14, state.r14 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R15, state.r15 & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RIP, state.rip & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RFLAGS, state.rflags & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.FS_BASE, state.fsBase & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.GS_BASE, state.gsBase & MASK64, true);
	dv.setBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.MEM_SIZE, state.memSize & MASK64, true);
	dv.setUint32(cpuPtr + VIBE_CPU64_OFFSETS.HALTED, state.halted >>> 0, true);
	dv.setUint32(cpuPtr + VIBE_CPU64_OFFSETS.RESERVED, state.reserved >>> 0, true);
	const u8 = new Uint8Array(memory.buffer);
	if (state.xmm.byteLength === VIBE_CPU64_XMM_BYTES) {
		u8.set(state.xmm, cpuPtr + VIBE_CPU64_OFFSETS.XMM);
	} else {
		u8.fill(0, cpuPtr + VIBE_CPU64_OFFSETS.XMM, cpuPtr + VIBE_CPU64_SIZE);
		const copyLen = Math.min(state.xmm.byteLength, VIBE_CPU64_XMM_BYTES);
		if (copyLen > 0) u8.set(state.xmm.subarray(0, copyLen), cpuPtr + VIBE_CPU64_OFFSETS.XMM);
	}
}

export function readVibeCpu64(memory: WebAssembly.Memory, cpuPtr: number): VibeCpu64State {
	const dv = new DataView(memory.buffer);
	const u8 = new Uint8Array(memory.buffer);
	const xmm = new Uint8Array(VIBE_CPU64_XMM_BYTES);
	xmm.set(u8.subarray(cpuPtr + VIBE_CPU64_OFFSETS.XMM, cpuPtr + VIBE_CPU64_SIZE));
	return {
		rax: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RAX, true),
		rcx: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RCX, true),
		rdx: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RDX, true),
		rbx: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RBX, true),
		rsp: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RSP, true),
		rbp: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RBP, true),
		rsi: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RSI, true),
		rdi: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RDI, true),
		r8: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R8, true),
		r9: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R9, true),
		r10: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R10, true),
		r11: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R11, true),
		r12: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R12, true),
		r13: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R13, true),
		r14: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R14, true),
		r15: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.R15, true),
		rip: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RIP, true),
		rflags: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.RFLAGS, true),
		fsBase: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.FS_BASE, true),
		gsBase: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.GS_BASE, true),
		memSize: dv.getBigUint64(cpuPtr + VIBE_CPU64_OFFSETS.MEM_SIZE, true),
		halted: dv.getUint32(cpuPtr + VIBE_CPU64_OFFSETS.HALTED, true),
		reserved: dv.getUint32(cpuPtr + VIBE_CPU64_OFFSETS.RESERVED, true),
		xmm,
	};
}

export function snapshotFromX64HleCpu(cpu: X64HleCpu, memSizeOverride?: bigint): VibeCpu64State {
	const eng = cpu.engine;
	const memSize = memSizeOverride ?? BigInt(cpu.mem.byteLength);
	const xmm = new Uint8Array(VIBE_CPU64_XMM_BYTES);
	xmm.set(eng.xmm.subarray(0, VIBE_CPU64_XMM_BYTES));
	return {
		rax: eng.getReg64(REG_RAX),
		rcx: eng.getReg64(REG_RCX),
		rdx: eng.getReg64(REG_RDX),
		rbx: eng.getReg64(REG_RBX),
		rsp: eng.getReg64(REG_RSP),
		rbp: eng.getReg64(REG_RBP),
		rsi: eng.getReg64(REG_RSI),
		rdi: eng.getReg64(REG_RDI),
		r8: eng.getReg64(REG_R8),
		r9: eng.getReg64(REG_R9),
		r10: eng.getReg64(REG_R10),
		r11: eng.getReg64(REG_R11),
		r12: eng.getReg64(REG_R12),
		r13: eng.getReg64(REG_R13),
		r14: eng.getReg64(REG_R14),
		r15: eng.getReg64(REG_R15),
		rip: eng.rip & MASK64,
		rflags: eng.rflags & MASK64,
		fsBase: eng.msr.fsBase & MASK64,
		gsBase: eng.msr.gsBase & MASK64,
		memSize: memSize & MASK64,
		halted: VIBE_HALTED_OK,
		reserved: 0,
		xmm,
	};
}

export function applyStateToX64HleCpu(cpu: X64HleCpu, state: VibeCpu64State): void {
	const eng = cpu.engine;
	const regs = [
		state.rax, state.rcx, state.rdx, state.rbx,
		state.rsp, state.rbp, state.rsi, state.rdi,
		state.r8, state.r9, state.r10, state.r11,
		state.r12, state.r13, state.r14, state.r15,
	];
	for (let i = 0; i < GPR_INDICES.length; i++) {
		eng.setReg64(GPR_INDICES[i], regs[i] & MASK64);
	}
	eng.rip = state.rip & MASK64;
	eng.rflags = state.rflags & MASK64;
	eng.msr.fsBase = state.fsBase & MASK64;
	eng.msr.gsBase = state.gsBase & MASK64;
	if (state.xmm.byteLength >= VIBE_CPU64_XMM_BYTES) {
		eng.xmm.set(state.xmm.subarray(0, VIBE_CPU64_XMM_BYTES), 0);
	}
}

export class X64AotStudio64 {
	readonly module: WebAssembly.Module;
	readonly instance: WebAssembly.Instance;
	readonly memory: WebAssembly.Memory;
	readonly guestMemory: GuestMemory | null;
	readonly manifest: Studio64Manifest | null;
	readonly entryVa: bigint;
	readonly cpuPtr: number;
	readonly scratchStackTop: number | null;
	readonly compileMs: number;
	readonly instantiateMs: number;
	readonly imageVaMapped: boolean;
	readonly imageVaBase: bigint | null;
	readonly imageVaLimit: bigint | null;
	readonly imageVaLow32Base: number | null;

	private readonly vibeDispatch64: (target: bigint, cpuPtr: number, memPtr: number) => void;
	private readonly vibeExec64: (cpuPtr: number, memPtr: number) => void;
	private readonly vibeGetEntryVa64: () => bigint;
	private readonly stackPointerGlobal: WebAssembly.Global | null;
	private readonly canUseFastStackPointer: boolean;
	private readonly callbacks: X64AotCallbacks;
	private readonly cpuPtrAligned8: boolean;
	private readonly cpuBase32: number;
	private readonly cpuBase64: number;

	private activeHleCalls: X64AotHleEvent[] = [];
	private activeFallbacks: X64AotFallbackEvent[] = [];
	private activeCallbackCount = 0;
	private cachedBuffer: ArrayBufferLike | null = null;
	private cachedView: DataView | null = null;
	private cachedU8: Uint8Array | null = null;
	private cachedU32: Uint32Array | null = null;
	private cachedU64: BigUint64Array | null = null;
	private cachedCpuRegsU32: Uint32Array | null = null;
	private cachedCpuXmmU8: Uint8Array | null = null;
	private cachedMemSize: bigint = 0n;
	private lastFastAbortedBy: X64AotCallResult['abortedBy'] = 'none';
	private lastFastHalted = VIBE_HALTED_OK;
	private lastFastError: string | undefined;

	private readonly stats: X64AotBridgeStats = {
		calls: 0,
		cleanReturns: 0,
		abortedCalls: 0,
		hleCalls: 0,
		hleHandled: 0,
		hleUnhandled: 0,
		fallbacks: 0,
		memTraps: 0,
		unliftedDispatches: 0,
		fallbackInsns: 0,
		traps: 0,
	};

	constructor(options: X64AotStudio64Options) {
		this.manifest = options.manifest ? parseStudio64Manifest(options.manifest) : null;
		this.callbacks = options.callbacks ?? {};
		this.guestMemory = options.guestMemory ?? null;

		const memory = options.memory
			?? (this.guestMemory?.wasmMemory instanceof WebAssembly.Memory && this.guestMemory.u8.byteOffset === 0
				? this.guestMemory.wasmMemory
				: null);
		if (!memory) {
			throw new Error('X64AotStudio64 requires a WebAssembly.Memory or a GuestMemory backed at byteOffset 0');
		}
		this.memory = memory;

		const tCompile0 = nowMs();
		if (options.wasm instanceof WebAssembly.Module) {
			this.module = options.wasm;
		} else {
			const bytes = options.wasm instanceof Uint8Array ? options.wasm : new Uint8Array(options.wasm);
			this.module = new WebAssembly.Module(bytes as BufferSource);
		}
		this.compileMs = nowMs() - tCompile0;

		// Allocate dedicated CPU state and C scratch stack inside GuestMemory when available
		// so low fixed addresses (CPU_STATE_ADDR, TEB_ADDR, PEB_ADDR, KERNEL_STRINGS_BASE) are untouched.
		if (options.cpuPtr !== undefined) {
			this.cpuPtr = options.cpuPtr;
		} else if (this.guestMemory) {
			const alloc = this.guestMemory.heapAlloc(VIBE_CPU64_SIZE, true);
			if (alloc === 0 || alloc + VIBE_CPU64_SIZE > this.memory.buffer.byteLength) {
				throw new Error('X64AotStudio64 failed to allocate VibeCpu64 slot in GuestMemory');
			}
			this.cpuPtr = alloc;
		} else {
			this.cpuPtr = 0x10000;
		}

		const scratchBytes = options.scratchStackBytes ?? VIBE_AOT_DEFAULT_SCRATCH_STACK_BYTES;
		if (options.scratchStackTop !== undefined) {
			this.scratchStackTop = options.scratchStackTop;
		} else if (this.guestMemory && scratchBytes > 0) {
			const stackBase = this.guestMemory.heapAlloc(scratchBytes, true);
			if (stackBase !== 0 && stackBase + scratchBytes <= this.memory.buffer.byteLength) {
				this.scratchStackTop = (stackBase + scratchBytes) & ~15;
			} else {
				this.scratchStackTop = null;
			}
		} else {
			this.scratchStackTop = null;
		}

		const tInst0 = nowMs();
		const imports: WebAssembly.Imports = {
			env: {
				memory: this.memory,
				vibe_fallback64: (ripOrAddr: bigint, cpuPtr: number) => this.handleFallback64(ripOrAddr, cpuPtr),
				vibe_hle_call64: (thunkId: number, cpuPtr: number) => this.handleHleCall64(thunkId, cpuPtr),
			},
		};
		this.instance = new WebAssembly.Instance(this.module, imports);
		this.instantiateMs = nowMs() - tInst0;

		const exp = this.instance.exports;
		if (typeof exp.vibe_dispatch64 !== 'function' || typeof exp.vibe_exec64 !== 'function' || typeof exp.vibe_get_entry_va64 !== 'function') {
			throw new Error('X64AotStudio64: WASM module missing required exports (vibe_dispatch64, vibe_exec64, vibe_get_entry_va64)');
		}
		this.vibeDispatch64 = exp.vibe_dispatch64 as (target: bigint, cpuPtr: number, memPtr: number) => void;
		this.vibeExec64 = exp.vibe_exec64 as (cpuPtr: number, memPtr: number) => void;
		this.vibeGetEntryVa64 = exp.vibe_get_entry_va64 as () => bigint;
		this.stackPointerGlobal = exp.__stack_pointer instanceof WebAssembly.Global ? exp.__stack_pointer : null;
		this.cpuPtrAligned8 = (this.cpuPtr & 7) === 0;
		this.cpuBase32 = this.cpuPtr >>> 2;
		this.cpuBase64 = this.cpuPtr >>> 3;
		let fastSp = false;
		if (this.stackPointerGlobal && this.scratchStackTop !== null) {
			try {
				const cur = this.stackPointerGlobal.value;
				this.stackPointerGlobal.value = cur;
				fastSp = true;
			} catch {
				fastSp = false;
			}
		}
		this.canUseFastStackPointer = fastSp;
		this.entryVa = BigInt.asUintN(64, BigInt(this.vibeGetEntryVa64()));

		if (options.imageVaMapping) {
			const cfg = typeof options.imageVaMapping === 'object' ? options.imageVaMapping : {};
			const imgBase = BigInt.asUintN(64, cfg.imageBase ?? this.manifest?.imageBase ?? STUDIO64_IMAGE_BASE);
			const imgSize = BigInt.asUintN(64, cfg.imageSize ?? STUDIO64_IMAGE_SIZE);
			const low32Base = Number(imgBase & 0xffff_ffffn) >>> 0;
			const low32End = low32Base + Number(imgSize);
			if (this.memory.buffer.byteLength < low32End) {
				throw new Error(
					`X64AotStudio64: imageVaMapping requires >= ${low32End} bytes of linear memory, got ${this.memory.buffer.byteLength}`,
				);
			}
			this.imageVaMapped = true;
			this.imageVaBase = imgBase;
			this.imageVaLimit = BigInt.asUintN(64, imgBase + imgSize);
			this.imageVaLow32Base = low32Base;
		} else {
			this.imageVaMapped = false;
			this.imageVaBase = null;
			this.imageVaLimit = null;
			this.imageVaLow32Base = null;
		}
	}

	/**
	 * Copy the live guest's 64-bit __security_cookie (or any image-relative qword)
	 * from `guestImageBase + rva` into the mapped high-VA window at `imageVaLow32Base + rva`.
	 */
	syncImageQwordFromGuest(guestImageBase: bigint, rva: number): boolean {
		if (!this.imageVaMapped || this.imageVaLow32Base === null || !this.guestMemory) {
			return false;
		}
		const srcAddr = Number(BigInt.asUintN(64, guestImageBase) + BigInt(rva >>> 0)) >>> 0;
		const dstAddr = (this.imageVaLow32Base + (rva >>> 0)) >>> 0;
		if (srcAddr + 8 > this.guestMemory.byteLength || dstAddr + 8 > this.memory.buffer.byteLength) {
			return false;
		}
		const { dv } = this.syncMemoryViews();
		dv.setBigUint64(dstAddr, this.guestMemory.readU64(srcAddr), true);
		return true;
	}

	/**
	 * Copy a byte range from `guestImageBase + rva` in GuestMemory into the
	 * mapped high-VA window at `imageVaLow32Base + rva`.
	 */
	syncImageRangeFromGuest(guestImageBase: bigint, rva: number, byteLength: number): boolean {
		if (!this.imageVaMapped || this.imageVaLow32Base === null || !this.guestMemory) {
			return false;
		}
		const srcAddr = Number(BigInt.asUintN(64, guestImageBase) + BigInt(rva >>> 0)) >>> 0;
		const dstAddr = (this.imageVaLow32Base + (rva >>> 0)) >>> 0;
		if (byteLength <= 0 || srcAddr + byteLength > this.guestMemory.byteLength || dstAddr + byteLength > this.memory.buffer.byteLength) {
			return false;
		}
		const { u8 } = this.syncMemoryViews();
		u8.copyWithin(dstAddr, srcAddr, srcAddr + byteLength);
		return true;
	}

	private handleHleCall64(rawThunkId: number, cpuPtr: number): void {
		const thunkId = rawThunkId >>> 0;
		const limit = this.callbacks.callbackLimit ?? VIBE_AOT_DEFAULT_CALLBACK_LIMIT;
		this.activeCallbackCount += 1;
		if (this.activeCallbackCount > limit) {
			throw new AotAbortSignal('callback_limit');
		}

		const cpu = readVibeCpu64(this.memory, cpuPtr);
		const thunk = this.manifest?.thunksById.get(thunkId) ?? null;
		const event: X64AotHleEvent = {
			thunkId,
			thunk,
			callerRip: cpu.rip,
			callerRipHex: formatHex64(cpu.rip),
			cpu,
		};
		this.activeHleCalls.push(event);
		this.stats.hleCalls += 1;

		const dv = new DataView(this.memory.buffer);
		const handled = this.callbacks.onHleCall ? Boolean(this.callbacks.onHleCall(event, cpuPtr, dv)) : false;
		if (handled) {
			this.stats.hleHandled += 1;
			return;
		}
		this.stats.hleUnhandled += 1;
		if (this.callbacks.abortOnUnhandledHle ?? true) {
			throw new AotAbortSignal('unhandled_hle');
		}
	}

	private handleFallback64(rawRipOrAddr: bigint, cpuPtr: number): void {
		const limit = this.callbacks.callbackLimit ?? VIBE_AOT_DEFAULT_CALLBACK_LIMIT;
		this.activeCallbackCount += 1;
		if (this.activeCallbackCount > limit) {
			throw new AotAbortSignal('callback_limit');
		}

		const ripOrAddr = BigInt.asUintN(64, BigInt(rawRipOrAddr));
		const cpu = readVibeCpu64(this.memory, cpuPtr);
		const reason = classifyHalted(cpu.halted);
		const event: X64AotFallbackEvent = {
			reason,
			ripOrAddr,
			ripOrAddrHex: formatHex64(ripOrAddr),
			halted: cpu.halted,
			cpu,
		};
		this.activeFallbacks.push(event);
		this.stats.fallbacks += 1;
		if (reason === 'mem_trap') this.stats.memTraps += 1;
		else if (reason === 'unlifted_dispatch') this.stats.unliftedDispatches += 1;
		else if (reason === 'fallback_insn') this.stats.fallbackInsns += 1;

		const dv = new DataView(this.memory.buffer);
		const action = this.callbacks.onFallback ? this.callbacks.onFallback(event, cpuPtr, dv) : undefined;
		if (action === 'continue') return;
		if (action === 'abort' || (this.callbacks.abortOnFallback ?? true)) {
			throw new AotAbortSignal('fallback');
		}
	}

	get abortOnUnhandledHle(): boolean {
		return this.callbacks.abortOnUnhandledHle ?? true;
	}

	private syncMemoryViews(): { dv: DataView; u8: Uint8Array; u32: Uint32Array; u64: BigUint64Array } {
		const buf = this.memory.buffer;
		if (this.cachedBuffer !== buf || !this.cachedView || !this.cachedU8 || !this.cachedU32 || !this.cachedU64) {
			this.cachedBuffer = buf;
			this.cachedView = new DataView(buf);
			this.cachedU8 = new Uint8Array(buf);
			this.cachedU32 = new Uint32Array(buf);
			this.cachedU64 = new BigUint64Array(buf);
			if (this.cpuPtrAligned8 && this.cpuPtr + VIBE_CPU64_SIZE <= buf.byteLength) {
				this.cachedCpuRegsU32 = new Uint32Array(buf, this.cpuPtr, 32);
				this.cachedCpuXmmU8 = new Uint8Array(buf, this.cpuPtr + VIBE_CPU64_OFFSETS.XMM, VIBE_CPU64_XMM_BYTES);
			} else {
				this.cachedCpuRegsU32 = null;
				this.cachedCpuXmmU8 = null;
			}
			this.cachedMemSize = this.imageVaLimit ?? (this.guestMemory
				? BigInt(this.guestMemory.byteLength)
				: BigInt(buf.byteLength));
		}
		return { dv: this.cachedView, u8: this.cachedU8, u32: this.cachedU32, u64: this.cachedU64 };
	}

	private writeX64HleCpuFast(cpu: X64HleCpu, targetVa: bigint, memSize: bigint): void {
		const { dv, u8, u32, u64 } = this.syncMemoryViews();
		const eng = cpu.engine;
		const cpuRegsU32 = this.cachedCpuRegsU32;
		const cpuXmmU8 = this.cachedCpuXmmU8;
		if (cpuRegsU32 && cpuXmmU8) {
			cpuRegsU32.set(eng.regsU32);
			const b64 = this.cpuBase64;
			u64[b64 + 16] = targetVa;
			u64[b64 + 17] = eng.rflags;
			u64[b64 + 18] = eng.msr.fsBase;
			u64[b64 + 19] = eng.msr.gsBase;
			u64[b64 + 20] = memSize;
			const b32 = this.cpuBase32;
			u32[b32 + 42] = VIBE_HALTED_OK;
			u32[b32 + 43] = 0;
			const xmm = eng.xmm;
			cpuXmmU8.set(xmm.byteLength === VIBE_CPU64_XMM_BYTES ? xmm : xmm.subarray(0, VIBE_CPU64_XMM_BYTES));
			return;
		}
		const base = this.cpuPtr;
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RAX, eng.getReg64(REG_RAX) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RCX, eng.getReg64(REG_RCX) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RDX, eng.getReg64(REG_RDX) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RBX, eng.getReg64(REG_RBX) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RSP, eng.getReg64(REG_RSP) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RBP, eng.getReg64(REG_RBP) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RSI, eng.getReg64(REG_RSI) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RDI, eng.getReg64(REG_RDI) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R8, eng.getReg64(REG_R8) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R9, eng.getReg64(REG_R9) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R10, eng.getReg64(REG_R10) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R11, eng.getReg64(REG_R11) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R12, eng.getReg64(REG_R12) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R13, eng.getReg64(REG_R13) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R14, eng.getReg64(REG_R14) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.R15, eng.getReg64(REG_R15) & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RIP, targetVa & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.RFLAGS, eng.rflags & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.FS_BASE, eng.msr.fsBase & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.GS_BASE, eng.msr.gsBase & MASK64, true);
		dv.setBigUint64(base + VIBE_CPU64_OFFSETS.MEM_SIZE, memSize & MASK64, true);
		dv.setUint32(base + VIBE_CPU64_OFFSETS.HALTED, VIBE_HALTED_OK, true);
		dv.setUint32(base + VIBE_CPU64_OFFSETS.RESERVED, 0, true);
		const xmm = eng.xmm;
		u8.set(xmm.byteLength === VIBE_CPU64_XMM_BYTES ? xmm : xmm.subarray(0, VIBE_CPU64_XMM_BYTES), base + VIBE_CPU64_OFFSETS.XMM);
	}

	private applyVibeCpu64ToX64HleFast(cpu: X64HleCpu): number {
		const { dv, u8, u32, u64 } = this.syncMemoryViews();
		const eng = cpu.engine;
		const cpuRegsU32 = this.cachedCpuRegsU32;
		const cpuXmmU8 = this.cachedCpuXmmU8;
		if (cpuRegsU32 && cpuXmmU8) {
			eng.regsU32.set(cpuRegsU32);
			const b64 = this.cpuBase64;
			eng.rip = u64[b64 + 16];
			eng.rflags = u64[b64 + 17];
			eng.msr.fsBase = u64[b64 + 18];
			eng.msr.gsBase = u64[b64 + 19];
			eng.xmm.set(cpuXmmU8, 0);
			return u32[this.cpuBase32 + 42];
		}
		const base = this.cpuPtr;
		eng.setReg64(REG_RAX, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RAX, true));
		eng.setReg64(REG_RCX, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RCX, true));
		eng.setReg64(REG_RDX, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RDX, true));
		eng.setReg64(REG_RBX, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RBX, true));
		eng.setReg64(REG_RSP, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RSP, true));
		eng.setReg64(REG_RBP, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RBP, true));
		eng.setReg64(REG_RSI, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RSI, true));
		eng.setReg64(REG_RDI, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RDI, true));
		eng.setReg64(REG_R8, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R8, true));
		eng.setReg64(REG_R9, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R9, true));
		eng.setReg64(REG_R10, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R10, true));
		eng.setReg64(REG_R11, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R11, true));
		eng.setReg64(REG_R12, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R12, true));
		eng.setReg64(REG_R13, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R13, true));
		eng.setReg64(REG_R14, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R14, true));
		eng.setReg64(REG_R15, dv.getBigUint64(base + VIBE_CPU64_OFFSETS.R15, true));
		eng.rip = dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RIP, true);
		eng.rflags = dv.getBigUint64(base + VIBE_CPU64_OFFSETS.RFLAGS, true);
		eng.msr.fsBase = dv.getBigUint64(base + VIBE_CPU64_OFFSETS.FS_BASE, true);
		eng.msr.gsBase = dv.getBigUint64(base + VIBE_CPU64_OFFSETS.GS_BASE, true);
		eng.xmm.set(u8.subarray(base + VIBE_CPU64_OFFSETS.XMM, base + VIBE_CPU64_SIZE), 0);
		return dv.getUint32(base + VIBE_CPU64_OFFSETS.HALTED, true);
	}

	getLastFastCallResult(): {
		readonly abortedBy: X64AotCallResult['abortedBy'];
		readonly halted: number;
		readonly error?: string;
	} {
		return {
			abortedBy: this.lastFastAbortedBy,
			halted: this.lastFastHalted,
			error: this.lastFastError,
		};
	}

	/**
	 * Allocation-free fast dispatch from a live X64HleCpu onto a normalized
	 * lifted function VA. Returns true on clean return (mutating CPU state),
	 * or false on abort (leaving CPU state untouched and populating lastFast* fields).
	 */
	callFromX64HleCpuFastBool(
		cpu: X64HleCpu,
		targetVa: bigint,
		memSizeOverride?: bigint,
	): boolean {
		const buf = this.memory.buffer;
		if (this.cachedBuffer !== buf) {
			this.syncMemoryViews();
		}
		const eng = cpu.engine;
		const cpuRegsU32 = this.cachedCpuRegsU32;
		const cpuXmmU8 = this.cachedCpuXmmU8;
		const u32 = this.cachedU32!;
		const u64 = this.cachedU64!;
		const b32 = this.cpuBase32;
		const b64 = this.cpuBase64;
		const memSize = memSizeOverride ?? this.cachedMemSize;

		if (cpuRegsU32 && cpuXmmU8) {
			cpuRegsU32.set(eng.regsU32);
			u64[b64 + 16] = targetVa;
			u64[b64 + 17] = eng.rflags;
			u64[b64 + 18] = eng.msr.fsBase;
			u64[b64 + 19] = eng.msr.gsBase;
			u64[b64 + 20] = memSize;
			u32[b32 + 42] = VIBE_HALTED_OK;
			u32[b32 + 43] = 0;
			const xmm = eng.xmm;
			cpuXmmU8.set(xmm.byteLength === VIBE_CPU64_XMM_BYTES ? xmm : xmm.subarray(0, VIBE_CPU64_XMM_BYTES));
		} else {
			this.writeX64HleCpuFast(cpu, targetVa, memSize);
		}

		if (this.activeHleCalls.length > 0) this.activeHleCalls.length = 0;
		if (this.activeFallbacks.length > 0) this.activeFallbacks.length = 0;
		this.activeCallbackCount = 0;
		this.stats.calls += 1;

		let savedSp = 0;
		const useSp = this.canUseFastStackPointer;
		if (useSp) {
			savedSp = this.stackPointerGlobal!.value as number;
			this.stackPointerGlobal!.value = this.scratchStackTop;
		}

		let abortedBy: X64AotCallResult['abortedBy'] = 'none';
		let errorText: string | undefined;
		try {
			this.vibeDispatch64(targetVa, this.cpuPtr, 0);
		} catch (err) {
			if (err instanceof AotAbortSignal) {
				abortedBy = err.reason;
				this.stats.abortedCalls += 1;
			} else {
				abortedBy = 'trap';
				this.stats.traps += 1;
				errorText = err instanceof Error ? err.message : String(err);
			}
		}
		if (useSp) {
			this.stackPointerGlobal!.value = savedSp;
		}

		const halted = this.memory.buffer === buf
			? u32[b32 + 42]
			: this.syncMemoryViews().u32[b32 + 42];
		this.lastFastAbortedBy = abortedBy;
		this.lastFastHalted = halted;
		this.lastFastError = errorText;

		if (abortedBy === 'none' && halted === VIBE_HALTED_OK) {
			this.stats.cleanReturns += 1;
			if (this.memory.buffer === buf && cpuRegsU32 && cpuXmmU8) {
				eng.regsU32.set(cpuRegsU32);
				eng.rip = u64[b64 + 16];
				eng.rflags = u64[b64 + 17];
				eng.msr.fsBase = u64[b64 + 18];
				eng.msr.gsBase = u64[b64 + 19];
				eng.xmm.set(cpuXmmU8, 0);
			} else {
				this.applyVibeCpu64ToX64HleFast(cpu);
			}
			return true;
		}
		return false;
	}

	/**
	 * Low-overhead dispatch from a live X64HleCpu onto a lifted function VA.
	 * Preserves [rsp] untouched so `ret` pops the guest's real return address.
	 * Mutates X64HleCpu registers/RFLAGS/FS/GS/XMM only when the call returns cleanly.
	 */
	callFromX64HleCpuFast(
		cpu: X64HleCpu,
		va: bigint,
		memSizeOverride?: bigint,
	): {
		readonly returnedCleanly: boolean;
		readonly abortedBy: X64AotCallResult['abortedBy'];
		readonly halted: number;
		readonly error?: string;
	} {
		const targetVa = BigInt.asUintN(64, va);
		const returnedCleanly = this.callFromX64HleCpuFastBool(cpu, targetVa, memSizeOverride);
		return {
			returnedCleanly,
			abortedBy: this.lastFastAbortedBy,
			halted: this.lastFastHalted,
			error: this.lastFastError,
		};
	}

	hasLiftedFunction(va: bigint): boolean {
		if (!this.manifest) return false;
		return this.manifest.liftedFuncs.has(BigInt.asUintN(64, va));
	}

	lookupThunk(thunkId: number): Studio64ThunkInfo | null {
		return this.manifest?.thunksById.get(thunkId >>> 0) ?? null;
	}

	getStats(): X64AotBridgeStats {
		return { ...this.stats };
	}

	resetStats(): void {
		this.stats.calls = 0;
		this.stats.cleanReturns = 0;
		this.stats.abortedCalls = 0;
		this.stats.hleCalls = 0;
		this.stats.hleHandled = 0;
		this.stats.hleUnhandled = 0;
		this.stats.fallbacks = 0;
		this.stats.memTraps = 0;
		this.stats.unliftedDispatches = 0;
		this.stats.fallbackInsns = 0;
		this.stats.traps = 0;
	}

	private runWithStack(
		targetVa: bigint,
		useExecEntry: boolean,
		options: X64AotCallOptions = {},
	): X64AotCallResult {
		const normTarget = BigInt.asUintN(64, targetVa);
		const memPtr = options.memPtr ?? 0;
		const buf0 = this.memory.buffer;
		if (this.cachedBuffer !== buf0) {
			this.syncMemoryViews();
		}
		const defaultMemSize = memPtr === 0 ? this.cachedMemSize : (this.imageVaLimit ?? (this.guestMemory
			? BigInt(this.guestMemory.byteLength)
			: BigInt(Math.max(0, buf0.byteLength - memPtr))));
		const memSize = options.memSize !== undefined ? BigInt.asUintN(64, options.memSize) : defaultMemSize;

		const cpuOpt = options.cpu;
		const ripVal = cpuOpt?.rip !== undefined ? BigInt.asUintN(64, cpuOpt.rip) : normTarget;
		const rspVal = cpuOpt?.rsp !== undefined ? BigInt.asUintN(64, cpuOpt.rsp) : 0n;
		const rflagsVal = cpuOpt?.rflags !== undefined ? BigInt.asUintN(64, cpuOpt.rflags) : 0x202n;

		const u32 = this.cachedU32!;
		const u64 = this.cachedU64!;
		const b32 = this.cpuBase32;
		const b64 = this.cpuBase64;
		const cpuRegsU32 = this.cachedCpuRegsU32;
		const cpuXmmU8 = this.cachedCpuXmmU8;

		if (cpuRegsU32 && cpuXmmU8) {
			u64[b64 + 0] = cpuOpt?.rax !== undefined ? cpuOpt.rax & MASK64 : 0n;
			u64[b64 + 1] = cpuOpt?.rcx !== undefined ? cpuOpt.rcx & MASK64 : 0n;
			u64[b64 + 2] = cpuOpt?.rdx !== undefined ? cpuOpt.rdx & MASK64 : 0n;
			u64[b64 + 3] = cpuOpt?.rbx !== undefined ? cpuOpt.rbx & MASK64 : 0n;
			u64[b64 + 4] = rspVal;
			u64[b64 + 5] = cpuOpt?.rbp !== undefined ? cpuOpt.rbp & MASK64 : 0n;
			u64[b64 + 6] = cpuOpt?.rsi !== undefined ? cpuOpt.rsi & MASK64 : 0n;
			u64[b64 + 7] = cpuOpt?.rdi !== undefined ? cpuOpt.rdi & MASK64 : 0n;
			u64[b64 + 8] = cpuOpt?.r8 !== undefined ? cpuOpt.r8 & MASK64 : 0n;
			u64[b64 + 9] = cpuOpt?.r9 !== undefined ? cpuOpt.r9 & MASK64 : 0n;
			u64[b64 + 10] = cpuOpt?.r10 !== undefined ? cpuOpt.r10 & MASK64 : 0n;
			u64[b64 + 11] = cpuOpt?.r11 !== undefined ? cpuOpt.r11 & MASK64 : 0n;
			u64[b64 + 12] = cpuOpt?.r12 !== undefined ? cpuOpt.r12 & MASK64 : 0n;
			u64[b64 + 13] = cpuOpt?.r13 !== undefined ? cpuOpt.r13 & MASK64 : 0n;
			u64[b64 + 14] = cpuOpt?.r14 !== undefined ? cpuOpt.r14 & MASK64 : 0n;
			u64[b64 + 15] = cpuOpt?.r15 !== undefined ? cpuOpt.r15 & MASK64 : 0n;
			u64[b64 + 16] = ripVal;
			u64[b64 + 17] = rflagsVal;
			u64[b64 + 18] = cpuOpt?.fsBase !== undefined ? cpuOpt.fsBase & MASK64 : 0n;
			u64[b64 + 19] = cpuOpt?.gsBase !== undefined ? cpuOpt.gsBase & MASK64 : 0n;
			u64[b64 + 20] = cpuOpt?.memSize !== undefined ? BigInt.asUintN(64, cpuOpt.memSize) : memSize;
			u32[b32 + 42] = VIBE_HALTED_OK;
			u32[b32 + 43] = cpuOpt?.reserved !== undefined ? cpuOpt.reserved >>> 0 : 0;
			if (cpuOpt?.xmm) {
				const xmm = cpuOpt.xmm;
				if (xmm.byteLength === VIBE_CPU64_XMM_BYTES) {
					cpuXmmU8.set(xmm);
				} else {
					cpuXmmU8.fill(0);
					const copyLen = Math.min(xmm.byteLength, VIBE_CPU64_XMM_BYTES);
					if (copyLen > 0) cpuXmmU8.set(xmm.subarray(0, copyLen));
				}
			} else {
				cpuXmmU8.fill(0);
			}
		} else {
			const state = createZeroVibeCpu64State(normTarget, memSize);
			if (cpuOpt) {
				Object.assign(state, cpuOpt);
				state.rip = ripVal;
				state.memSize = BigInt.asUintN(64, cpuOpt.memSize ?? memSize);
			}
			state.halted = VIBE_HALTED_OK;
			writeVibeCpu64(this.memory, this.cpuPtr, state);
		}

		// Write optional return sentinel at [rsp] so clean returns land on a known RIP.
		if (options.returnSentinel !== undefined) {
			const effMemSize = cpuRegsU32 ? u64[b64 + 20] : memSize;
			const rspNum = Number(rspVal & 0xffff_ffffn);
			if (rspNum >= 0 && BigInt(rspNum) + 8n <= effMemSize && memPtr + rspNum + 8 <= buf0.byteLength) {
				const addr = memPtr + rspNum;
				if ((addr & 7) === 0) {
					u64[addr >>> 3] = options.returnSentinel & MASK64;
				} else {
					this.cachedView!.setBigUint64(addr, options.returnSentinel & MASK64, true);
				}
			}
		}

		if (this.activeHleCalls.length > 0) this.activeHleCalls.length = 0;
		if (this.activeFallbacks.length > 0) this.activeFallbacks.length = 0;
		this.activeCallbackCount = 0;
		this.stats.calls += 1;

		let savedSp = 0;
		const useSp = this.canUseFastStackPointer;
		if (useSp) {
			savedSp = this.stackPointerGlobal!.value as number;
			this.stackPointerGlobal!.value = this.scratchStackTop;
		}

		let abortedBy: X64AotCallResult['abortedBy'] = 'none';
		let errorText: string | undefined;
		const t0 = nowMs();

		try {
			if (useExecEntry) {
				this.vibeExec64(this.cpuPtr, memPtr);
			} else {
				this.vibeDispatch64(normTarget, this.cpuPtr, memPtr);
			}
		} catch (err) {
			if (err instanceof AotAbortSignal) {
				abortedBy = err.reason;
				this.stats.abortedCalls += 1;
			} else {
				abortedBy = 'trap';
				this.stats.traps += 1;
				errorText = err instanceof Error ? err.message : String(err);
			}
		}
		if (useSp) {
			this.stackPointerGlobal!.value = savedSp;
		}

		const durationMs = nowMs() - t0;
		let outCpu: VibeCpu64State;
		if (this.memory.buffer === buf0 && cpuRegsU32 && cpuXmmU8) {
			const xmmOut = new Uint8Array(VIBE_CPU64_XMM_BYTES);
			xmmOut.set(cpuXmmU8);
			outCpu = {
				rax: u64[b64 + 0],
				rcx: u64[b64 + 1],
				rdx: u64[b64 + 2],
				rbx: u64[b64 + 3],
				rsp: u64[b64 + 4],
				rbp: u64[b64 + 5],
				rsi: u64[b64 + 6],
				rdi: u64[b64 + 7],
				r8: u64[b64 + 8],
				r9: u64[b64 + 9],
				r10: u64[b64 + 10],
				r11: u64[b64 + 11],
				r12: u64[b64 + 12],
				r13: u64[b64 + 13],
				r14: u64[b64 + 14],
				r15: u64[b64 + 15],
				rip: u64[b64 + 16],
				rflags: u64[b64 + 17],
				fsBase: u64[b64 + 18],
				gsBase: u64[b64 + 19],
				memSize: u64[b64 + 20],
				halted: u32[b32 + 42],
				reserved: u32[b32 + 43],
				xmm: xmmOut,
			};
		} else {
			outCpu = readVibeCpu64(this.memory, this.cpuPtr);
		}
		const returnedCleanly = abortedBy === 'none' && outCpu.halted === VIBE_HALTED_OK;
		if (returnedCleanly) {
			this.stats.cleanReturns += 1;
		}

		return {
			targetVa: normTarget,
			targetVaHex: formatHex64(normTarget),
			returnedCleanly,
			abortedBy,
			halted: outCpu.halted,
			cpu: outCpu,
			hleCalls: this.activeHleCalls.length > 0 ? this.activeHleCalls.slice() : EMPTY_HLE_CALLS,
			fallbacks: this.activeFallbacks.length > 0 ? this.activeFallbacks.slice() : EMPTY_FALLBACKS,
			durationMs,
			error: errorText,
		};
	}

	/**
	 * Dispatch a specific lifted function VA inside RobloxStudioBeta.wasm.
	 */
	callFunction(va: bigint, options: X64AotCallOptions = {}): X64AotCallResult {
		return this.runWithStack(va, false, options);
	}

	/**
	 * Execute the module's real entry point via vibe_exec64.
	 */
	execEntry(options: X64AotCallOptions = {}): X64AotCallResult {
		return this.runWithStack(this.entryVa, true, options);
	}

	/**
	 * Execute a lifted function using live register/XMM state synced from X64HleCpu,
	 * and write the resulting state back onto X64HleCpu.
	 */
	callFromX64HleCpu(
		cpu: X64HleCpu,
		va: bigint,
		options: Omit<X64AotCallOptions, 'cpu'> = {},
	): X64AotCallResult {
		const initial = snapshotFromX64HleCpu(cpu, options.memSize);
		const result = this.callFunction(va, { ...options, cpu: initial });
		applyStateToX64HleCpu(cpu, result.cpu);
		return result;
	}
}

// Verified clean-returning real lifted functions from RobloxStudioBeta.wasm.
// Swept all 5,242 lifted funcs (1,450 clean candidates) and verified 307 functions
// for bit-for-bit parity against X64WasmJit (16 GPRs, RIP, RFLAGS, FS/GS, 256-byte
// XMM state, stack window, and scratch buffers) on real RobloxStudioBeta.exe bytes.
export const STUDIO64_VERIFIED_CLEAN_FUNCS: readonly bigint[] = Object.freeze([
	0x14000b550n, 0x14000e070n, 0x140811a40n, 0x140815240n,
	0x1408157c0n, 0x140816b30n, 0x140817200n, 0x140817220n,
	0x140817d20n, 0x140817da0n, 0x140817ea0n, 0x1408192d0n,
	0x14081caf0n, 0x14081cb00n, 0x140820c70n, 0x140820cc0n,
	0x140823c60n, 0x140825260n, 0x140826ca0n, 0x140826f60n,
	0x140828cc0n, 0x140828d50n, 0x14082f550n, 0x140832410n,
	0x140849910n, 0x14084f5b0n, 0x140855760n, 0x140855770n,
	0x140855900n, 0x140856c10n, 0x140857040n, 0x140860380n,
	0x1408603f0n, 0x140863240n, 0x140865bd0n, 0x140869d30n,
	0x140870590n, 0x1408791e0n, 0x1408839b0n, 0x140884300n,
	0x14088bcb0n, 0x14089ab20n, 0x14089ba30n, 0x14089f9d0n,
	0x1408d0cf0n, 0x140910760n, 0x140910aa0n, 0x140910b40n,
	0x140910f20n, 0x140914310n, 0x14097c4a0n, 0x1409a3810n,
	0x1409ad570n, 0x1409ada90n, 0x1409aed80n, 0x1409b0090n,
	0x1409c6020n, 0x1409d6ac0n, 0x1409e90b0n, 0x1409e90c0n,
	0x140a28210n, 0x140a57010n, 0x140a594f0n, 0x140a6dfa0n,
	0x140a77ff0n, 0x140a888c0n, 0x140a95880n, 0x140adec30n,
	0x140adf790n, 0x140ae4080n, 0x140b98fc0n, 0x140b9af50n,
	0x140bb1c30n, 0x140bb5c50n, 0x140bbd530n, 0x140bbd9d0n,
	0x140bd9aa0n, 0x140c18650n, 0x140c1bd20n, 0x140cea180n,
	0x140d0d630n, 0x140d1aa10n, 0x140d7d990n, 0x140dcc0a0n,
	0x140ea5310n, 0x140f24fa0n, 0x1410fc540n, 0x1410fc740n,
	0x14113d6b0n, 0x141260ab0n, 0x1412c80a0n, 0x1412c88a0n,
	0x1412cadd0n, 0x1412f6a00n, 0x1430492d0n, 0x14325fc10n,
	0x1432600f0n, 0x143260120n, 0x143261590n, 0x143261e10n,
	0x143264e80n, 0x1432662c0n, 0x143268ef0n, 0x14326c060n,
	0x14326e560n, 0x143275350n, 0x1432753f0n, 0x1432daa90n,
	0x1433d73a0n, 0x1433d8f50n, 0x1433d9900n, 0x1433d9f80n,
	0x1433da150n, 0x1433db430n, 0x1433db4d0n, 0x1433dee90n,
	0x1433e0060n, 0x1433e53c0n, 0x1433e5930n, 0x1433e5ac0n,
	0x1433e6be0n, 0x1433e8050n, 0x1433e8130n, 0x143410770n,
	0x143410bb0n, 0x143412c70n, 0x143415190n, 0x143415900n,
	0x143419840n, 0x143419860n, 0x14341c7c0n, 0x14341c860n,
	0x14341d9f0n, 0x143421d40n, 0x143424a50n, 0x143433730n,
	0x143438dc0n, 0x143438dd0n, 0x143438de0n, 0x14343ea20n,
	0x14343eae0n, 0x14343ebc0n, 0x143461220n, 0x1434612a0n,
	0x143492620n, 0x14349baa0n, 0x1434a47e0n, 0x1434ad6d0n,
	0x1434ad720n, 0x1434ca8e0n, 0x1434cb630n, 0x1434cd000n,
	0x1434d37e0n, 0x1434e3940n, 0x1434efde0n, 0x1434fb550n,
	0x14350e080n, 0x14351c020n, 0x14351eb40n, 0x143522ed0n,
	0x143540b60n, 0x143540bf0n, 0x143540c70n, 0x143580320n,
	0x143580330n, 0x143584ac0n, 0x143585100n, 0x14359e130n,
	0x14359e3b0n, 0x14359eb20n, 0x1435a4120n, 0x1435c3b20n,
	0x1435c3bf0n, 0x1436733e0n, 0x143674830n, 0x143674d50n,
	0x143674f10n, 0x1436c6580n, 0x1436c6bf0n, 0x1436d0a30n,
	0x1436fe9c0n, 0x143701970n, 0x1437024f0n, 0x1437062b0n,
	0x14370c270n, 0x14370f470n, 0x14371b030n, 0x14371ba00n,
	0x143726cb0n, 0x143727d00n, 0x143736d90n, 0x14373fc50n,
	0x143752170n, 0x14375c400n, 0x14375d8e0n, 0x14375e260n,
	0x14375f900n, 0x14375fab0n, 0x14375fe00n, 0x1437614d0n,
	0x143771aa0n, 0x1437720f0n, 0x143777e90n, 0x143781a70n,
	0x1437861a0n, 0x143786c10n, 0x143786c90n, 0x143787690n,
	0x143793f80n, 0x143795570n, 0x143796400n, 0x1437a1f40n,
	0x1437a4c50n, 0x1437b4570n, 0x1437b90a0n, 0x1437b90b0n,
	0x143ac5780n, 0x143ac5ab0n, 0x143ac69f0n, 0x143ac6cf0n,
	0x143aca000n, 0x143acc230n, 0x143accb90n, 0x143accc40n,
	0x143accff0n, 0x143acd4a0n, 0x143acefb0n, 0x143ad2620n,
	0x143ad5b00n, 0x143ad66e0n, 0x143ad69a0n, 0x143adc8a0n,
	0x143adc900n, 0x143dbcb20n, 0x14408ce80n, 0x14408cfa0n,
	0x14408d890n, 0x1440993d0n, 0x14409f7a0n, 0x14409f830n,
	0x1440a1060n, 0x1442bc6a0n, 0x1442c2ea0n, 0x1442c7640n,
	0x1442c7d20n, 0x1442cfdf0n, 0x1442d0590n, 0x1442d93a0n,
	0x1442e1960n, 0x1442e6060n, 0x1442e60e0n, 0x1442e6910n,
	0x1442ea5a0n, 0x1442fd4b0n, 0x144321130n, 0x144321430n,
	0x1443792b0n, 0x14437f010n, 0x1443db590n, 0x1443dd7b0n,
	0x144546550n, 0x14455e170n, 0x144567760n, 0x144567780n,
	0x1445c29e0n, 0x1445ed290n, 0x1445f29c0n, 0x1445f2cd0n,
	0x1446d18f0n, 0x1446d20f0n, 0x1446dc700n, 0x1446ed920n,
	0x1446eeef0n, 0x1446eef70n, 0x1446f3a00n, 0x1446f6590n,
	0x14478f2d0n, 0x144790220n, 0x144b43330n, 0x144b48c30n,
	0x144b515c0n, 0x144d1f4c0n, 0x1450d2b90n, 0x1450d3630n,
	0x1450d39e0n, 0x14666b940n, 0x146d2e140n, 0x146e022f0n,
	0x147535270n, 0x147535300n, 0x147535390n, 0x147535420n,
	0x1475354b0n, 0x1475387e0n, 0x147538800n, 0x147538850n,
	0x1475388e0n, 0x147538970n, 0x147538a90n, 0x1478d4040n,
	0x147993430n, 0x147998d80n, 0x147fcd5d0n, 0x148520e10n,
	0x14889b7d0n, 0x148b27400n, 0x148bed590n,
]);

// Additional read-only lifted Studio64 functions unlocked when real PE sections
// (.rodata, .rdata, .data, .pdata) are mapped at 0x40000000 + rva with
// `imageVaMapping` enabled on X64AotStudio64. All 149 entries passed bit-for-bit
// parity vs X64WasmJit across 16 GPRs, RIP, RFLAGS, FS/GS, 256-byte XMM,
// 8.4 KiB stack window, 16 KiB scratch buffers, and zero .data writes.
export const STUDIO64_IMAGE_VA_VERIFIED_FUNCS: readonly bigint[] = Object.freeze([
	0x140001270n, 0x1408f1810n, 0x14090bf70n, 0x140938410n,
	0x140938480n, 0x14093b160n, 0x14095bf70n, 0x14096d720n,
	0x140981f70n, 0x140993000n, 0x1409d05c0n, 0x140a3cb60n,
	0x140a97610n, 0x140b8c490n, 0x141270a50n, 0x141270d40n,
	0x141798c60n, 0x141d79f80n, 0x142a500c0n, 0x1432d7be0n,
	0x1432d7c90n, 0x1432d9f30n, 0x1432db6f0n, 0x1432dbbe0n,
	0x1432e1670n, 0x1433e5530n, 0x14340b540n, 0x143419a00n,
	0x1434202c0n, 0x143425110n, 0x143432e50n, 0x143432f90n,
	0x143433030n, 0x143455730n, 0x143455760n, 0x1434557a0n,
	0x1434557d0n, 0x143462fc0n, 0x14348d0b0n, 0x1434926e0n,
	0x1434a5060n, 0x1434a6420n, 0x1434a6580n, 0x1434a6630n,
	0x1434a66e0n, 0x1434a69a0n, 0x1434a6d10n, 0x1434a6dc0n,
	0x1434aa970n, 0x1434e2b80n, 0x1434e7e90n, 0x1434f5340n,
	0x1434f5360n, 0x1434f53a0n, 0x1434f53c0n, 0x1434f7a10n,
	0x1434f7f30n, 0x14350d8a0n, 0x14350d8b0n, 0x14350da50n,
	0x143512400n, 0x143519550n, 0x1435369c0n, 0x143538c60n,
	0x143539bc0n, 0x143552f50n, 0x14357fe10n, 0x143580bc0n,
	0x143584e10n, 0x143584e20n, 0x143584ff0n, 0x1435850f0n,
	0x143586220n, 0x143586380n, 0x143586d60n, 0x143586f90n,
	0x143587010n, 0x1435875a0n, 0x14359a5e0n, 0x14359eca0n,
	0x1435a4810n, 0x1435b6f20n, 0x1435b8360n, 0x1435b8370n,
	0x1435c4b40n, 0x1435d6ac0n, 0x14364e670n, 0x14366c330n,
	0x14368a450n, 0x14368a460n, 0x14368a470n, 0x14368a480n,
	0x14368a4a0n, 0x14368a4b0n, 0x14368a4c0n, 0x1436af770n,
	0x1436cb530n, 0x1437168e0n, 0x14371e680n, 0x14372c8e0n,
	0x143756b60n, 0x14375c660n, 0x1437939d0n, 0x1437b9830n,
	0x1437b9840n, 0x143b3f8c0n, 0x1440a0b40n, 0x1440a1a60n,
	0x1442ba870n, 0x1442bae10n, 0x1442baf60n, 0x1442bb230n,
	0x1442bbb00n, 0x1442bbb50n, 0x1442bbe40n, 0x1442bc380n,
	0x1442c0d00n, 0x1442da6e0n, 0x1442fd430n, 0x1442fd580n,
	0x1442fec70n, 0x144768370n, 0x1448a3140n, 0x1448dadd0n,
	0x144b304b0n, 0x144d099c0n, 0x144dc4810n, 0x1450cc0c0n,
	0x14595e750n, 0x14595e800n, 0x14595ec20n, 0x14595ed80n,
	0x14752f9c0n, 0x14766e3d0n, 0x147792830n, 0x1477c2740n,
	0x1485d2880n, 0x1485d73c0n, 0x14888beb0n, 0x1488ab1d0n,
	0x148b271b0n, 0x148b27908n, 0x148b27aa0n, 0x148b27d2cn,
	0x148be09d0n, 0x148be8c80n, 0x148bed600n, 0x148bed670n,
	0x148bedec0n,
]);

export const STUDIO64_ALL_VERIFIED_CLEAN_FUNCS: readonly bigint[] = Object.freeze([
	...STUDIO64_VERIFIED_CLEAN_FUNCS,
	...STUDIO64_IMAGE_VA_VERIFIED_FUNCS,
]);

export interface X64AotDispatchResult {
	readonly dispatched: true;
	readonly returnedCleanly: boolean;
	readonly aotVa: bigint;
	readonly guestRip: bigint;
	readonly abortedBy: X64AotCallResult['abortedBy'];
	readonly halted: number;
	readonly error?: string;
}

export interface X64AotDispatcherStats {
	attempts: number;
	hits: number;
	aborts: number;
	skippedDisabled: number;
	skippedOutOfRange: number;
	skippedUnlisted: number;
	skippedRejected: number;
	rejectedCount: number;
	allowedCount: number | null;
}

export interface X64AotDispatcherOptions {
	bridge: X64AotStudio64;
	/** Rebased PE load base in GuestMemory (e.g. 0x0040_0000n). */
	guestImageBase: bigint;
	/** Optional SizeOfImage upper bound for fast RIP range filtering. */
	imageSize?: bigint;
	/**
	 * Unrebased AOT function VAs allowed for direct dispatch.
	 * Defaults to STUDIO64_VERIFIED_CLEAN_FUNCS. Pass `null` to allow any VA in
	 * `bridge.manifest.liftedFuncs` (with automatic quarantine on abort).
	 */
	allowedFuncs?: Iterable<bigint> | null;
	/** Whether dispatch is active on creation. Default: true. */
	enabled?: boolean;
	/** Optional notification when an AOT call aborts and falls back to X64WasmJit. */
	onAbort?: (aotVa: bigint, guestRip: bigint, abortedBy: X64AotCallResult['abortedBy'], error?: string) => void;
}

/**
 * Opt-in dispatcher connecting X64HleCpu execution at rebased PE32+ RIPs to
 * pre-lifted functions in X64AotStudio64 (RobloxStudioBeta.wasm).
 *
 * Preserves abortOnUnhandledHle semantics on the underlying bridge: on any
 * unhandled HLE call, fallback, callback limit, or trap, X64HleCpu registers
 * remain untouched, the function VA is quarantined, and execution falls back
 * transparently to X64WasmJit.
 */
export class X64AotDispatcher {
	readonly bridge: X64AotStudio64;
	readonly guestImageBase: bigint;
	readonly imageSize: bigint;
	readonly manifestImageBase: bigint;
	enabled: boolean;

	private readonly allowedFuncs: Set<bigint> | null;
	private readonly rejectedFuncs = new Set<bigint>();
	private readonly onAbort?: X64AotDispatcherOptions['onAbort'];

	// Fast O(1) open-addressed RVA lookup table (load factor <= 0.25) to avoid
	// per-call BigInt arithmetic and Set<bigint> hashing on the dispatch hot path.
	private readonly guestImageBaseNum: number;
	private readonly imageSizeNum: number;
	private readonly manifestImageBaseNum: number;
	private readonly canUseFastRva: boolean;
	private rvaTableMask = 0;
	private rvaTableKeys: Int32Array = new Int32Array(0);
	private rvaTableStates: Uint8Array = new Uint8Array(0); // 0=empty, 1=allowed+lifted, 2=rejected
	private rvaTableVas: bigint[] = [];
	private lastRva = -1;
	private lastAotVa = 0n;

	private attempts = 0;
	private hits = 0;
	private aborts = 0;
	private skippedDisabled = 0;
	private skippedOutOfRange = 0;
	private skippedUnlisted = 0;
	private skippedRejected = 0;

	constructor(options: X64AotDispatcherOptions) {
		this.bridge = options.bridge;
		this.guestImageBase = BigInt.asUintN(64, options.guestImageBase);
		this.imageSize = options.imageSize !== undefined ? BigInt.asUintN(64, options.imageSize) : 0n;
		this.manifestImageBase = options.bridge.manifest?.imageBase ?? 0x140000000n;
		this.enabled = options.enabled ?? true;
		this.onAbort = options.onAbort;

		if (options.allowedFuncs === null) {
			this.allowedFuncs = null;
		} else {
			const src = options.allowedFuncs
				?? (this.bridge.imageVaMapped ? STUDIO64_ALL_VERIFIED_CLEAN_FUNCS : STUDIO64_VERIFIED_CLEAN_FUNCS);
			this.allowedFuncs = new Set<bigint>();
			for (const va of src) {
				this.allowedFuncs.add(BigInt.asUintN(64, va));
			}
		}

		const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
		this.guestImageBaseNum = Number(this.guestImageBase);
		this.imageSizeNum = Number(this.imageSize);
		this.manifestImageBaseNum = Number(this.manifestImageBase);
		this.canUseFastRva = this.guestImageBase <= maxSafe
			&& this.manifestImageBase <= maxSafe
			&& this.imageSize <= 0x7fff_ffffn;
		this.rebuildRvaTable();
	}

	private rebuildRvaTable(): void {
		if (!this.canUseFastRva) return;
		const manifestFuncs = this.bridge.manifest?.liftedFuncs ?? null;
		const source = this.allowedFuncs ?? manifestFuncs;
		if (!source) {
			this.rvaTableMask = 0;
			this.rvaTableKeys = new Int32Array(0);
			this.rvaTableStates = new Uint8Array(0);
			this.rvaTableVas = [];
			this.lastRva = -1;
			return;
		}
		let cap = 1024;
		const needed = Math.max(16, source.size * 4);
		while (cap < needed) cap <<= 1;
		this.rvaTableMask = cap - 1;
		this.rvaTableKeys = new Int32Array(cap);
		this.rvaTableKeys.fill(-1);
		this.rvaTableStates = new Uint8Array(cap);
		this.rvaTableVas = new Array<bigint>(cap);
		this.lastRva = -1;
		for (const va of source) {
			if (manifestFuncs && !manifestFuncs.has(va)) continue;
			const state = this.rejectedFuncs.has(va) ? 2 : 1;
			this.insertRvaEntry(va, state);
		}
	}

	private insertRvaEntry(va: bigint, state: number): void {
		if (!this.canUseFastRva || this.rvaTableKeys.length === 0) return;
		const rvaBig = va - this.manifestImageBase;
		if (rvaBig < 0n || rvaBig > 0x7fff_ffffn) return;
		if (this.imageSize > 0n && rvaBig >= this.imageSize) return;
		const rva = Number(rvaBig) | 0;
		const mask = this.rvaTableMask;
		const keys = this.rvaTableKeys;
		const states = this.rvaTableStates;
		const vas = this.rvaTableVas;
		let idx = ((Math.imul(rva, 0x9e3779b1) >>> 0) & mask);
		while (true) {
			const existing = keys[idx];
			if (existing === -1 || existing === rva) {
				keys[idx] = rva;
				states[idx] = state;
				vas[idx] = va;
				return;
			}
			idx = (idx + 1) & mask;
		}
	}

	private updateRvaState(va: bigint, state: number): void {
		if (!this.canUseFastRva || this.rvaTableKeys.length === 0) return;
		const rvaBig = va - this.manifestImageBase;
		if (rvaBig < 0n || rvaBig > 0x7fff_ffffn) return;
		const rva = Number(rvaBig) | 0;
		if (state !== 1 && this.lastRva === rva) this.lastRva = -1;
		const mask = this.rvaTableMask;
		const keys = this.rvaTableKeys;
		const states = this.rvaTableStates;
		let idx = ((Math.imul(rva, 0x9e3779b1) >>> 0) & mask);
		while (true) {
			const existing = keys[idx];
			if (existing === rva) {
				states[idx] = state;
				return;
			}
			if (existing === -1) {
				if (state === 1) {
					this.rebuildRvaTable();
				}
				return;
			}
			idx = (idx + 1) & mask;
		}
	}

	get abortOnUnhandledHle(): boolean {
		return this.bridge.abortOnUnhandledHle;
	}

	allowFunction(va: bigint): void {
		const norm = BigInt.asUintN(64, va);
		this.rejectedFuncs.delete(norm);
		if (this.allowedFuncs !== null) {
			this.allowedFuncs.add(norm);
		}
		if (!this.bridge.manifest || this.bridge.manifest.liftedFuncs.has(norm)) {
			this.updateRvaState(norm, 1);
		}
	}

	disallowFunction(va: bigint): void {
		const norm = BigInt.asUintN(64, va);
		if (this.allowedFuncs !== null) {
			this.allowedFuncs.delete(norm);
			this.updateRvaState(norm, 0);
		} else {
			this.rejectedFuncs.add(norm);
			this.updateRvaState(norm, 2);
		}
	}

	isRejected(va: bigint): boolean {
		return this.rejectedFuncs.has(BigInt.asUintN(64, va));
	}

	resetRejected(): void {
		this.rejectedFuncs.clear();
		this.rebuildRvaTable();
	}

	translateGuestRip(guestRip: bigint): bigint | null {
		const rip = BigInt.asUintN(64, guestRip);
		if (rip < this.guestImageBase) return null;
		const rva = rip - this.guestImageBase;
		if (this.imageSize > 0n && rva >= this.imageSize) return null;
		return BigInt.asUintN(64, this.manifestImageBase + rva);
	}

	private lookupFastRva(guestRip: bigint): bigint | null | undefined {
		// Returns: bigint (ready to dispatch), null (definitively skipped), undefined (use slow path).
		if (!this.canUseFastRva || this.rvaTableKeys.length === 0) return undefined;
		const rva = Number(guestRip) - this.guestImageBaseNum;
		if (rva < 0 || rva > 0x7fff_ffff || (this.imageSizeNum > 0 && rva >= this.imageSizeNum)) {
			this.skippedOutOfRange += 1;
			return null;
		}
		if (rva === this.lastRva) {
			return this.lastAotVa;
		}
		const rvaI32 = rva | 0;
		const mask = this.rvaTableMask;
		const keys = this.rvaTableKeys;
		const states = this.rvaTableStates;
		let idx = ((Math.imul(rvaI32, 0x9e3779b1) >>> 0) & mask);
		while (true) {
			const existing = keys[idx];
			if (existing === rvaI32) {
				const st = states[idx];
				if (st === 1) {
					const va = this.rvaTableVas[idx];
					this.lastRva = rvaI32;
					this.lastAotVa = va;
					return va;
				}
				if (st === 2) {
					this.skippedRejected += 1;
					return null;
				}
				this.skippedUnlisted += 1;
				return null;
			}
			if (existing === -1) {
				this.skippedUnlisted += 1;
				return null;
			}
			idx = (idx + 1) & mask;
		}
	}

	/**
	 * Allocation-free fast path used by X64HleCpu.runBurst() and X64HleCpu.step().
	 * Returns true if a lifted AOT function executed and returned cleanly.
	 */
	tryDispatchFast(cpu: X64HleCpu): boolean {
		if (!this.enabled) {
			this.skippedDisabled += 1;
			return false;
		}
		const guestRip = cpu.engine.rip;
		let aotVa: bigint | null | undefined;
		if (this.canUseFastRva && this.rvaTableKeys.length > 0) {
			const rva = Number(guestRip) - this.guestImageBaseNum;
			if (rva < 0 || rva > 0x7fff_ffff || (this.imageSizeNum > 0 && rva >= this.imageSizeNum)) {
				this.skippedOutOfRange += 1;
				return false;
			}
			if (rva === this.lastRva) {
				aotVa = this.lastAotVa;
			} else {
				aotVa = this.lookupFastRva(guestRip);
				if (!aotVa) return false;
			}
		} else {
			aotVa = this.translateGuestRip(guestRip);
			if (aotVa === null) {
				this.skippedOutOfRange += 1;
				return false;
			}
			if (this.allowedFuncs !== null && !this.allowedFuncs.has(aotVa)) {
				this.skippedUnlisted += 1;
				return false;
			}
			if (this.rejectedFuncs.has(aotVa)) {
				this.skippedRejected += 1;
				return false;
			}
			if (this.bridge.manifest && !this.bridge.manifest.liftedFuncs.has(aotVa)) {
				this.skippedUnlisted += 1;
				return false;
			}
		}

		this.attempts += 1;
		if (this.bridge.callFromX64HleCpuFastBool(cpu, aotVa)) {
			this.hits += 1;
			return true;
		}
		this.aborts += 1;
		this.rejectedFuncs.add(aotVa);
		this.updateRvaState(aotVa, 2);
		if (this.onAbort) {
			const res = this.bridge.getLastFastCallResult();
			this.onAbort(aotVa, BigInt.asUintN(64, guestRip), res.abortedBy, res.error);
		}
		return false;
	}

	tryDispatch(cpu: X64HleCpu, guestRip: bigint = cpu.engine.rip): X64AotDispatchResult | null {
		if (!this.enabled) {
			this.skippedDisabled += 1;
			return null;
		}
		let aotVa = this.lookupFastRva(guestRip);
		if (aotVa === null) return null;
		if (aotVa === undefined) {
			aotVa = this.translateGuestRip(guestRip);
			if (aotVa === null) {
				this.skippedOutOfRange += 1;
				return null;
			}
			if (this.allowedFuncs !== null && !this.allowedFuncs.has(aotVa)) {
				this.skippedUnlisted += 1;
				return null;
			}
			if (this.rejectedFuncs.has(aotVa)) {
				this.skippedRejected += 1;
				return null;
			}
			if (this.bridge.manifest && !this.bridge.manifest.liftedFuncs.has(aotVa)) {
				this.skippedUnlisted += 1;
				return null;
			}
		}

		this.attempts += 1;
		const returnedCleanly = this.bridge.callFromX64HleCpuFastBool(cpu, aotVa);
		const last = this.bridge.getLastFastCallResult();
		if (returnedCleanly) {
			this.hits += 1;
		} else {
			this.aborts += 1;
			this.rejectedFuncs.add(aotVa);
			this.updateRvaState(aotVa, 2);
			this.onAbort?.(aotVa, BigInt.asUintN(64, guestRip), last.abortedBy, last.error);
		}
		return {
			dispatched: true,
			returnedCleanly,
			aotVa,
			guestRip: BigInt.asUintN(64, guestRip),
			abortedBy: last.abortedBy,
			halted: last.halted,
			error: last.error,
		};
	}

	attachToCpu(cpu: X64HleCpu): void {
		cpu.attachAotDispatcher(this);
	}

	detachFromCpu(cpu: X64HleCpu): void {
		if (cpu.aotDispatcher === this) {
			cpu.attachAotDispatcher(null);
		}
	}

	getStats(): X64AotDispatcherStats {
		return {
			attempts: this.attempts,
			hits: this.hits,
			aborts: this.aborts,
			skippedDisabled: this.skippedDisabled,
			skippedOutOfRange: this.skippedOutOfRange,
			skippedUnlisted: this.skippedUnlisted,
			skippedRejected: this.skippedRejected,
			rejectedCount: this.rejectedFuncs.size,
			allowedCount: this.allowedFuncs ? this.allowedFuncs.size : null,
		};
	}

	resetStats(): void {
		this.attempts = 0;
		this.hits = 0;
		this.aborts = 0;
		this.skippedDisabled = 0;
		this.skippedOutOfRange = 0;
		this.skippedUnlisted = 0;
		this.skippedRejected = 0;
	}
}
