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

export interface X64AotStudio64Options {
	wasm: WebAssembly.Module | ArrayBuffer | Uint8Array;
	manifest?: Studio64Manifest | RawStudio64Manifest | string;
	memory?: WebAssembly.Memory;
	guestMemory?: GuestMemory;
	cpuPtr?: number;
	scratchStackTop?: number;
	scratchStackBytes?: number;
	callbacks?: X64AotCallbacks;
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

	private readonly vibeDispatch64: (target: bigint, cpuPtr: number, memPtr: number) => void;
	private readonly vibeExec64: (cpuPtr: number, memPtr: number) => void;
	private readonly vibeGetEntryVa64: () => bigint;
	private readonly stackPointerGlobal: WebAssembly.Global | null;
	private readonly callbacks: X64AotCallbacks;

	private activeHleCalls: X64AotHleEvent[] = [];
	private activeFallbacks: X64AotFallbackEvent[] = [];
	private activeCallbackCount = 0;
	private cachedBuffer: ArrayBufferLike | null = null;
	private cachedView: DataView | null = null;
	private cachedU8: Uint8Array | null = null;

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
		this.entryVa = BigInt.asUintN(64, BigInt(this.vibeGetEntryVa64()));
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

	private syncMemoryViews(): { dv: DataView; u8: Uint8Array } {
		const buf = this.memory.buffer;
		if (this.cachedBuffer !== buf || !this.cachedView || !this.cachedU8) {
			this.cachedBuffer = buf;
			this.cachedView = new DataView(buf);
			this.cachedU8 = new Uint8Array(buf);
		}
		return { dv: this.cachedView, u8: this.cachedU8 };
	}

	private writeX64HleCpuFast(cpu: X64HleCpu, targetVa: bigint, memSize: bigint): void {
		const { dv, u8 } = this.syncMemoryViews();
		const base = this.cpuPtr;
		const eng = cpu.engine;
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
		u8.set(eng.xmm.subarray(0, VIBE_CPU64_XMM_BYTES), base + VIBE_CPU64_OFFSETS.XMM);
	}

	private applyVibeCpu64ToX64HleFast(cpu: X64HleCpu): number {
		const { dv, u8 } = this.syncMemoryViews();
		const base = this.cpuPtr;
		const eng = cpu.engine;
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
		const memSize = memSizeOverride ?? (this.guestMemory
			? BigInt(this.guestMemory.byteLength)
			: BigInt(this.memory.buffer.byteLength));
		this.writeX64HleCpuFast(cpu, targetVa, memSize);

		this.activeHleCalls = [];
		this.activeFallbacks = [];
		this.activeCallbackCount = 0;
		this.stats.calls += 1;

		let savedSp: number | null = null;
		if (this.stackPointerGlobal && this.scratchStackTop !== null) {
			try {
				savedSp = Number(this.stackPointerGlobal.value);
				this.stackPointerGlobal.value = this.scratchStackTop;
			} catch {
				savedSp = null;
			}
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
		} finally {
			if (this.stackPointerGlobal && savedSp !== null) {
				try {
					this.stackPointerGlobal.value = savedSp;
				} catch {
					// Ignore immutable global errors.
				}
			}
		}

		const { dv } = this.syncMemoryViews();
		const halted = dv.getUint32(this.cpuPtr + VIBE_CPU64_OFFSETS.HALTED, true);
		const returnedCleanly = abortedBy === 'none' && halted === VIBE_HALTED_OK;
		if (returnedCleanly) {
			this.stats.cleanReturns += 1;
			this.applyVibeCpu64ToX64HleFast(cpu);
		}
		return {
			returnedCleanly,
			abortedBy,
			halted,
			error: errorText,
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
		const memPtr = options.memPtr ?? 0;
		const defaultMemSize = this.guestMemory
			? BigInt(this.guestMemory.byteLength)
			: BigInt(Math.max(0, this.memory.buffer.byteLength - memPtr));
		const memSize = options.memSize ?? defaultMemSize;

		const state = createZeroVibeCpu64State(targetVa, memSize);
		if (options.cpu) {
			Object.assign(state, options.cpu);
			state.rip = BigInt.asUintN(64, options.cpu.rip ?? targetVa);
			state.memSize = BigInt.asUintN(64, options.cpu.memSize ?? memSize);
		}
		state.halted = VIBE_HALTED_OK;

		// Write optional return sentinel at [rsp] so clean returns land on a known RIP.
		if (options.returnSentinel !== undefined) {
			const rspNum = Number(state.rsp & 0xffff_ffffn);
			if (rspNum >= 0 && BigInt(rspNum) + 8n <= state.memSize && memPtr + rspNum + 8 <= this.memory.buffer.byteLength) {
				const dv = new DataView(this.memory.buffer);
				dv.setBigUint64(memPtr + rspNum, options.returnSentinel & MASK64, true);
			}
		}

		writeVibeCpu64(this.memory, this.cpuPtr, state);

		this.activeHleCalls = [];
		this.activeFallbacks = [];
		this.activeCallbackCount = 0;
		this.stats.calls += 1;

		let savedSp: number | null = null;
		if (this.stackPointerGlobal && this.scratchStackTop !== null) {
			try {
				savedSp = Number(this.stackPointerGlobal.value);
				this.stackPointerGlobal.value = this.scratchStackTop;
			} catch {
				savedSp = null;
			}
		}

		let abortedBy: X64AotCallResult['abortedBy'] = 'none';
		let errorText: string | undefined;
		const t0 = nowMs();

		try {
			if (useExecEntry) {
				this.vibeExec64(this.cpuPtr, memPtr);
			} else {
				this.vibeDispatch64(BigInt.asUintN(64, targetVa), this.cpuPtr, memPtr);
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
		} finally {
			if (this.stackPointerGlobal && savedSp !== null) {
				try {
					this.stackPointerGlobal.value = savedSp;
				} catch {
					// Ignore immutable global errors.
				}
			}
		}

		const durationMs = nowMs() - t0;
		const outCpu = readVibeCpu64(this.memory, this.cpuPtr);
		const returnedCleanly = abortedBy === 'none' && outCpu.halted === VIBE_HALTED_OK;
		if (returnedCleanly) {
			this.stats.cleanReturns += 1;
		}

		return {
			targetVa: BigInt.asUintN(64, targetVa),
			targetVaHex: formatHex64(targetVa),
			returnedCleanly,
			abortedBy,
			halted: outCpu.halted,
			cpu: outCpu,
			hleCalls: this.activeHleCalls,
			fallbacks: this.activeFallbacks,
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
// 0x140811a40: strlen-to-span initializer (exact GPR/RFLAGS/XMM parity with X64WasmJit).
export const STUDIO64_VERIFIED_CLEAN_FUNCS: readonly bigint[] = Object.freeze([
	0x140811a40n,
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
			const src = options.allowedFuncs ?? STUDIO64_VERIFIED_CLEAN_FUNCS;
			this.allowedFuncs = new Set<bigint>();
			for (const va of src) {
				this.allowedFuncs.add(BigInt.asUintN(64, va));
			}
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
	}

	disallowFunction(va: bigint): void {
		const norm = BigInt.asUintN(64, va);
		if (this.allowedFuncs !== null) {
			this.allowedFuncs.delete(norm);
		} else {
			this.rejectedFuncs.add(norm);
		}
	}

	isRejected(va: bigint): boolean {
		return this.rejectedFuncs.has(BigInt.asUintN(64, va));
	}

	resetRejected(): void {
		this.rejectedFuncs.clear();
	}

	translateGuestRip(guestRip: bigint): bigint | null {
		const rip = BigInt.asUintN(64, guestRip);
		if (rip < this.guestImageBase) return null;
		const rva = rip - this.guestImageBase;
		if (this.imageSize > 0n && rva >= this.imageSize) return null;
		return BigInt.asUintN(64, this.manifestImageBase + rva);
	}

	tryDispatch(cpu: X64HleCpu, guestRip: bigint = cpu.engine.rip): X64AotDispatchResult | null {
		if (!this.enabled) {
			this.skippedDisabled += 1;
			return null;
		}
		const aotVa = this.translateGuestRip(guestRip);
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

		this.attempts += 1;
		const res = this.bridge.callFromX64HleCpuFast(cpu, aotVa);
		if (res.returnedCleanly) {
			this.hits += 1;
		} else {
			this.aborts += 1;
			this.rejectedFuncs.add(aotVa);
			this.onAbort?.(aotVa, BigInt.asUintN(64, guestRip), res.abortedBy, res.error);
		}
		return {
			dispatched: true,
			returnedCleanly: res.returnedCleanly,
			aotVa,
			guestRip: BigInt.asUintN(64, guestRip),
			abortedBy: res.abortedBy,
			halted: res.halted,
			error: res.error,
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
