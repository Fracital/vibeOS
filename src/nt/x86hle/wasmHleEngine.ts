// TypeScript host bridge for public/vibedos-wasm/vibe-hle.wasm (rust/crates/vibe-hle-wasm).
//
// Owns guest linear RAM and the 16-byte aligned RGBA8888 composed framebuffer inside
// WASM linear memory, drives x86-32 execution through Rust `vibe-cpu::Cpu` compiled to
// wasm32-unknown-unknown, serves high-volume Win32/CRT HRT calls directly in WASM, and
// exposes zero-copy `Uint8ClampedArray` framebuffer views to the host.

import type { X86Cpu } from './cpu';
import type { GuestMemory, WasmGuestRamBackend } from './memory';
import type { HleImportRegistry } from './peLoader';
import type { X86HleFrameResult, X86HleKernel } from './runner';

export const VIBE_HLE_WASM_URL = '/vibedos-wasm/vibe-hle.wasm';

export const HLE_EXIT_BUDGET = 0;
export const HLE_EXIT_HLE_THUNK = 1;
export const HLE_EXIT_INT3 = 2;
export const HLE_EXIT_HALTED = 3;
export const HLE_EXIT_FAULT = 4;
export const HLE_EXIT_CALLBACK_RET = 5;

export const FAST_OP = {
	NONE: 0,
	MEMCPY: 1,
	MEMMOVE: 2,
	MEMSET: 3,
	MEMCMP: 4,
	STRLEN: 5,
	WCSLEN: 6,
	GET_CURRENT_THREAD_ID: 7,
	GET_CURRENT_PROCESS_ID: 8,
	GET_LAST_ERROR: 9,
	SET_LAST_ERROR: 10,
	TLS_GET_VALUE: 11,
	TLS_SET_VALUE: 12,
	INTERLOCKED_INC: 13,
	INTERLOCKED_DEC: 14,
	INTERLOCKED_XCHG: 15,
	INTERLOCKED_CMPXCHG: 16,
	INTERLOCKED_XCHG_ADD: 17,
	GET_TICK_COUNT: 18,
	CRT_DCLASS: 19,
	CRT_FDCLASS: 20,
	ENTER_CS: 21,
	LEAVE_CS: 22,
	TRY_ENTER_CS: 23,
	MTX_LOCK: 24,
	MTX_UNLOCK: 25,
} as const;

// Map of lowercase Win32/CRT export names -> in-WASM fast op IDs.
// Stateless memory/math/atomic/CS primitives are always registered. Single-threaded
// TEB/tick ops are registered only when attached without active cooperative threads.
const FAST_THUNK_BY_NAME: Record<string, number> = {
	memcpy: FAST_OP.MEMCPY,
	memmove: FAST_OP.MEMMOVE,
	memset: FAST_OP.MEMSET,
	memcmp: FAST_OP.MEMCMP,
	strlen: FAST_OP.STRLEN,
	wcslen: FAST_OP.WCSLEN,
	interlockedincrement: FAST_OP.INTERLOCKED_INC,
	interlockeddecrement: FAST_OP.INTERLOCKED_DEC,
	interlockedexchange: FAST_OP.INTERLOCKED_XCHG,
	interlockedcompareexchange: FAST_OP.INTERLOCKED_CMPXCHG,
	interlockedexchangeadd: FAST_OP.INTERLOCKED_XCHG_ADD,
	_dclass: FAST_OP.CRT_DCLASS,
	_fdclass: FAST_OP.CRT_FDCLASS,
	entercriticalsection: FAST_OP.ENTER_CS,
	leavecriticalsection: FAST_OP.LEAVE_CS,
	tryentercriticalsection: FAST_OP.TRY_ENTER_CS,
	// Do not shadow _Mtx_lock/_Mtx_unlock in WASM: modernWin32Dlls.ts tracks per-thread
	// mutex ownership for _Mtx_current_owns and _Cnd_timedwait across cooperative threads.
};

const FAST_TEB_TICK_THUNK_BY_NAME: Record<string, number> = {
	getlasterror: FAST_OP.GET_LAST_ERROR,
	setlasterror: FAST_OP.SET_LAST_ERROR,
	getcurrentthreadid: FAST_OP.GET_CURRENT_THREAD_ID,
	getcurrentprocessid: FAST_OP.GET_CURRENT_PROCESS_ID,
	gettickcount: FAST_OP.GET_TICK_COUNT,
	tlsgetvalue: FAST_OP.TLS_GET_VALUE,
	tlssetvalue: FAST_OP.TLS_SET_VALUE,
};

// State struct offset 71 (replaces _pad2 so HleCpuState stays 72 u32s = 288 bytes).
const STATE_OFF_FPU_DIRTY = 71;
const FPU_DIRTY_XMM = 1;
const FPU_DIRTY_X87 = 2;

export interface VibeHleWasmExports {
	memory: WebAssembly.Memory;
	hle_alloc(len: number): number;
	hle_free(ptr: number, len: number): void;
	hle_create(initialMb: number, maxMb: number): number;
	hle_destroy(h: number): void;
	hle_ram_ptr(h: number): number;
	hle_ram_len(h: number): number;
	hle_ensure_ram(h: number, minBytes: number): number;
	hle_add_high_mapping(h: number, vaStart: number, vaEnd: number, physBase: number): void;
	hle_clear_high_mappings(h: number): void;
	hle_invalidate_code(h: number): void;
	hle_state_ptr(h: number): number;
	hle_sync_in(h: number): void;
	hle_sync_out(h: number): void;
	hle_register_fast_thunk(h: number, thunkAddr: number, opId: number): void;
	hle_set_tick_count(h: number, tickMs: number): void;
	hle_run_burst(h: number, maxInsns: number, stopSentinel: number): number;
	hle_fb_resize(h: number, width: number, height: number): number;
	hle_fb_ptr(h: number): number;
	hle_fb_byte_len(h: number): number;
	hle_fb_width(h: number): number;
	hle_fb_height(h: number): number;
	hle_fb_dirty_l(h: number): number;
	hle_fb_dirty_t(h: number): number;
	hle_fb_dirty_r(h: number): number;
	hle_fb_dirty_b(h: number): number;
	hle_fb_clear_dirty(h: number): void;
	hle_fb_blit_dib32(
		h: number,
		dibGuestAddr: number,
		srcW: number,
		srcH: number,
		srcX: number,
		srcY: number,
		dstX: number,
		dstY: number,
		spanW: number,
		spanH: number,
		topDown: number,
		forceOpaque: number,
	): number;
	hle_fb_copy_rgba(h: number, srcPtr: number, width: number, height: number): number;
}

export interface WasmBurstResult {
	exitReason: number;
	exitParam: number;
	insnsExecuted: number;
	fastHleHits: number;
}

export interface WasmFramebufferSnapshot {
	width: number;
	height: number;
	ptr: number;
	byteLen: number;
	dirty: { l: number; t: number; r: number; b: number };
	rgba: Uint8ClampedArray;
}

export async function instantiateVibeHleWasmFromBytes(
	bytes: Uint8Array | ArrayBuffer,
): Promise<VibeHleWasmExports> {
	const buf =
		bytes instanceof Uint8Array
			? bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
				? bytes.buffer
				: bytes.slice().buffer
			: bytes;
	const { instance } = await WebAssembly.instantiate(buf as ArrayBuffer, {});
	return instance.exports as unknown as VibeHleWasmExports;
}

export async function loadVibeHleWasm(url = VIBE_HLE_WASM_URL): Promise<VibeHleWasmExports> {
	const res = await fetch(url);
	if (!res.ok) {
		throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
	}
	if (typeof WebAssembly.instantiateStreaming === 'function') {
		try {
			const { instance } = await WebAssembly.instantiateStreaming(res.clone(), {});
			return instance.exports as unknown as VibeHleWasmExports;
		} catch {
			// Fall back to arrayBuffer() when MIME type or host environment rejects streaming.
		}
	}
	const buf = await res.arrayBuffer();
	return instantiateVibeHleWasmFromBytes(buf);
}

export class WasmHleEngine {
	readonly exports: VibeHleWasmExports;
	readonly handle: number;
	private stateView: Uint32Array;
	private stateXmmView: Uint32Array;
	private stateStView: Uint32Array;
	private stateBuf: ArrayBufferLike;
	private registeredThunks = new Set<number>();
	private scratchPtr = 0;
	private scratchCap = 0;
	private scratchBuf: ArrayBufferLike | null = null;
	private scratchView: Uint8Array | null = null;
	private lastCpuStBuf: ArrayBufferLike | null = null;
	private lastCpuStOffset = -1;
	private lastCpuStBits: Uint32Array | null = null;
	private readonly burstResult: WasmBurstResult = {
		exitReason: 0,
		exitParam: 0,
		insnsExecuted: 0,
		fastHleHits: 0,
	};

	totalBursts = 0;
	totalFastHleHits = 0;
	totalJsHleExits = 0;
	totalFaultExits = 0;
	totalWasmInsns = 0;
	totalFbUpdates = 0;
	totalBulkFillCalls = 0;
	totalBulkFillPixels = 0;
	private primaryFbHwnd = 0;
	private primaryFbArea = 0;
	private attachedMem: GuestMemory | null = null;
	private tebTickThunksEnabled = false;
	private lastSyncedXmm = new Uint32Array(32);
	private lastSyncedSt = new Uint32Array(16);
	private lastSyncedFpuTop = -1;
	private lastSyncedFpuTag = -1;
	private lastSyncedMxcsr = -1;
	private hasSyncedFpuOnce = false;

	private syncAttachedMemory(): void {
		if (this.attachedMem && this.attachedMem.u8.buffer !== this.exports.memory.buffer) {
			this.attachedMem.refreshViews();
		}
	}

	constructor(exports: VibeHleWasmExports, initialMb = 256, maxMb = 1024) {
		this.exports = exports;
		this.handle = exports.hle_create(initialMb, maxMb) >>> 0;
		if (this.handle === 0) {
			throw new Error(`hle_create(${initialMb}, ${maxMb}) returned null`);
		}
		this.stateBuf = exports.memory.buffer;
		const ptr = exports.hle_state_ptr(this.handle) >>> 0;
		this.stateView = new Uint32Array(this.stateBuf, ptr, 72);
		this.stateXmmView = this.stateView.subarray(22, 54);
		this.stateStView = this.stateView.subarray(54, 70);
	}

	private getState(): Uint32Array {
		if (this.stateBuf !== this.exports.memory.buffer) {
			this.stateBuf = this.exports.memory.buffer;
			const ptr = this.exports.hle_state_ptr(this.handle) >>> 0;
			this.stateView = new Uint32Array(this.stateBuf, ptr, 72);
			this.stateXmmView = this.stateView.subarray(22, 54);
			this.stateStView = this.stateView.subarray(54, 70);
			this.syncAttachedMemory();
		}
		return this.stateView;
	}

	private getCpuStBits(cpu: X86Cpu): Uint32Array {
		const st = cpu.st;
		if (
			this.lastCpuStBits === null ||
			this.lastCpuStBuf !== st.buffer ||
			this.lastCpuStOffset !== st.byteOffset
		) {
			this.lastCpuStBuf = st.buffer;
			this.lastCpuStOffset = st.byteOffset;
			this.lastCpuStBits = new Uint32Array(st.buffer, st.byteOffset, 16);
		}
		return this.lastCpuStBits;
	}

	destroy(): void {
		if (this.scratchPtr !== 0) {
			this.exports.hle_free(this.scratchPtr, this.scratchCap);
			this.scratchPtr = 0;
			this.scratchCap = 0;
			this.scratchBuf = null;
			this.scratchView = null;
		}
		this.exports.hle_destroy(this.handle);
	}

	createRamBackend(): WasmGuestRamBackend {
		const ex = this.exports;
		const h = this.handle;
		return {
			wasmMemory: ex.memory,
			getRamPtr: () => ex.hle_ram_ptr(h) >>> 0,
			getRamLen: () => ex.hle_ram_len(h) >>> 0,
			ensureCapacity: (minBytes: number) => ex.hle_ensure_ram(h, minBytes >>> 0) !== 0,
			onHighMappingAdded: (vaStart: number, vaEnd: number, physBase: number) => {
				ex.hle_add_high_mapping(h, vaStart >>> 0, vaEnd >>> 0, physBase >>> 0);
			},
		};
	}

	invalidateCode(): void {
		this.exports.hle_invalidate_code(this.handle);
	}

	setTickCount(tickMs: number): void {
		this.exports.hle_set_tick_count(this.handle, tickMs >>> 0);
	}

	registerFastThunksFromRegistry(
		imports: HleImportRegistry,
		options: { includeTebTickOps?: boolean } = {},
	): number {
		const includeTebTick = options.includeTebTickOps ?? this.tebTickThunksEnabled;
		let count = 0;
		const all = imports.list();
		for (const entry of all) {
			if (this.registeredThunks.has(entry.thunkAddr)) continue;
			const lower = entry.funcName.toLowerCase();
			let op = FAST_THUNK_BY_NAME[lower];
			if ((op === undefined || op === FAST_OP.NONE) && includeTebTick) {
				op = FAST_TEB_TICK_THUNK_BY_NAME[lower];
			}
			if (op !== undefined && op !== FAST_OP.NONE) {
				this.exports.hle_register_fast_thunk(this.handle, entry.thunkAddr >>> 0, op);
				this.registeredThunks.add(entry.thunkAddr);
				count++;
			}
		}
		if (count > 0) this.syncAttachedMemory();
		return count;
	}

	registerFastThunk(thunkAddr: number, opId: number): void {
		this.exports.hle_register_fast_thunk(this.handle, thunkAddr >>> 0, opId >>> 0);
		this.registeredThunks.add(thunkAddr >>> 0);
		this.syncAttachedMemory();
	}

	private runBurstInto(cpu: X86Cpu, maxInsns: number, stopSentinel = 0): WasmBurstResult {
		const st = this.getState();
		for (let i = 0; i < 8; i++) {
			st[i] = cpu.regs[i] >>> 0;
		}
		st[8] = cpu.eip >>> 0;
		st[9] = cpu.eflags >>> 0;
		st[10] = cpu.fsBase >>> 0;

		const fpuTop = cpu.fpuTop & 7;
		const fpuTag = cpu.fpuTagWord & 0xffff;
		const mxcsr = (cpu as unknown as { mxcsr?: number }).mxcsr ?? 0x1f80;
		const stBits = this.getCpuStBits(cpu);

		let fpuDirty = 0;
		if (!this.hasSyncedFpuOnce) {
			fpuDirty = FPU_DIRTY_XMM | FPU_DIRTY_X87;
		} else {
			if (mxcsr !== this.lastSyncedMxcsr) {
				fpuDirty |= FPU_DIRTY_XMM;
			} else {
				const xmm = cpu.xmmU32;
				const lastXmm = this.lastSyncedXmm;
				for (let i = 0; i < 32; i++) {
					if (xmm[i] !== lastXmm[i]) {
						fpuDirty |= FPU_DIRTY_XMM;
						break;
					}
				}
			}
			if (fpuTop !== this.lastSyncedFpuTop || fpuTag !== this.lastSyncedFpuTag) {
				fpuDirty |= FPU_DIRTY_X87;
			} else {
				const lastSt = this.lastSyncedSt;
				for (let i = 0; i < 16; i++) {
					if (stBits[i] !== lastSt[i]) {
						fpuDirty |= FPU_DIRTY_X87;
						break;
					}
				}
			}
		}

		st[STATE_OFF_FPU_DIRTY] = fpuDirty;
		if (fpuDirty & FPU_DIRTY_XMM) {
			st[20] = mxcsr >>> 0;
			st.set(cpu.xmmU32, 22);
		}
		if (fpuDirty & FPU_DIRTY_X87) {
			st[18] = fpuTop;
			st[19] = fpuTag;
			st.set(stBits, 54);
		}
		this.exports.hle_sync_in(this.handle);

		const exitReason = this.exports.hle_run_burst(
			this.handle,
			maxInsns >>> 0,
			stopSentinel >>> 0,
		) >>> 0;

		const out = this.getState();
		for (let i = 0; i < 8; i++) {
			cpu.regs[i] = out[i] >>> 0;
		}
		cpu.eip = out[8] >>> 0;
		cpu.eflags = out[9] >>> 0;
		cpu.fpuTop = out[18] & 7;
		cpu.fpuTagWord = out[19] & 0xffff;
		const outMxcsr = out[20] >>> 0;
		if ('mxcsr' in cpu) {
			(cpu as unknown as { mxcsr: number }).mxcsr = outMxcsr;
		}
		cpu.xmmU32.set(this.stateXmmView);
		stBits.set(this.stateStView);
		this.lastSyncedXmm.set(this.stateXmmView);
		this.lastSyncedSt.set(this.stateStView);
		this.lastSyncedFpuTop = cpu.fpuTop;
		this.lastSyncedFpuTag = cpu.fpuTagWord;
		this.lastSyncedMxcsr = outMxcsr;
		this.hasSyncedFpuOnce = true;

		const insnsExecuted = out[13] >>> 0;
		const fastHleHits = out[14] >>> 0;
		const exitParam = out[12] >>> 0;
		this.totalBulkFillCalls = out[21] >>> 0;
		this.totalBulkFillPixels = out[70] >>> 0;

		cpu.instructionCount += insnsExecuted;
		this.totalBursts++;
		this.totalWasmInsns += insnsExecuted;
		this.totalFastHleHits += fastHleHits;
		if (exitReason === HLE_EXIT_HLE_THUNK) this.totalJsHleExits++;
		if (exitReason === HLE_EXIT_FAULT) this.totalFaultExits++;

		const res = this.burstResult;
		res.exitReason = exitReason;
		res.exitParam = exitParam;
		res.insnsExecuted = insnsExecuted;
		res.fastHleHits = fastHleHits;
		return res;
	}

	runBurstForCpu(cpu: X86Cpu, maxInsns: number, stopSentinel = 0): WasmBurstResult {
		const res = this.runBurstInto(cpu, maxInsns, stopSentinel);
		return {
			exitReason: res.exitReason,
			exitParam: res.exitParam,
			insnsExecuted: res.insnsExecuted,
			fastHleHits: res.fastHleHits,
		};
	}

	/**
	 * Blits a guest 32-bit DIBSection (BGRX/BGRA) directly from WASM-owned guest RAM into
	 * the WASM-owned RGBA8888 composed framebuffer with zero JS pixel loops.
	 */
	blitGuestDib32ToFramebuffer(
		dibGuestAddr: number,
		srcW: number,
		srcH: number,
		srcX: number,
		srcY: number,
		dstX: number,
		dstY: number,
		spanW: number,
		spanH: number,
		topDown: boolean,
		forceOpaque: boolean,
	): boolean {
		const ex = this.exports;
		if (ex.hle_fb_width(this.handle) !== srcW || ex.hle_fb_height(this.handle) !== srcH) {
			if (ex.hle_fb_resize(this.handle, srcW >>> 0, srcH >>> 0) === 0) {
				return false;
			}
		}
		const ok =
			ex.hle_fb_blit_dib32(
				this.handle,
				dibGuestAddr >>> 0,
				srcW >>> 0,
				srcH >>> 0,
				srcX | 0,
				srcY | 0,
				dstX | 0,
				dstY | 0,
				spanW >>> 0,
				spanH >>> 0,
				topDown ? 1 : 0,
				forceOpaque ? 1 : 0,
			) !== 0;
		this.syncAttachedMemory();
		if (ok) this.totalFbUpdates++;
		return ok;
	}

	/**
	 * Uploads an existing RGBA8888 surface into WASM-owned framebuffer memory so the host
	 * always reads a zero-copy `Uint8ClampedArray` view over WASM linear memory.
	 */
	uploadRgbaToFramebuffer(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): boolean {
		const len = width * height * 4;
		if (len <= 0 || rgba.byteLength < len) return false;
		if (len > this.scratchCap) {
			if (this.scratchPtr !== 0) {
				this.exports.hle_free(this.scratchPtr, this.scratchCap);
			}
			const nextCap = Math.max(len, 1024 * 1024);
			const p = this.exports.hle_alloc(nextCap) >>> 0;
			if (p === 0) {
				this.scratchPtr = 0;
				this.scratchCap = 0;
				return false;
			}
			this.scratchPtr = p;
			this.scratchCap = nextCap;
			this.scratchBuf = null;
			this.scratchView = null;
		}
		if (this.scratchView === null || this.scratchBuf !== this.exports.memory.buffer) {
			this.scratchBuf = this.exports.memory.buffer;
			this.scratchView = new Uint8Array(this.scratchBuf, this.scratchPtr, this.scratchCap);
		}
		this.scratchView.set(
			rgba.byteLength === len ? rgba : rgba.subarray(0, len),
		);
		const ok =
			this.exports.hle_fb_copy_rgba(this.handle, this.scratchPtr, width >>> 0, height >>> 0) !== 0;
		this.syncAttachedMemory();
		if (ok) this.totalFbUpdates++;
		return ok;
	}

	/**
	 * Returns a zero-copy `Uint8ClampedArray` view directly over WASM linear memory
	 * for the composed RGBA8888 framebuffer (Option 1 contract).
	 */
	getFramebufferView(): WasmFramebufferSnapshot {
		const ex = this.exports;
		const h = this.handle;
		const width = ex.hle_fb_width(h) >>> 0;
		const height = ex.hle_fb_height(h) >>> 0;
		const ptr = ex.hle_fb_ptr(h) >>> 0;
		const byteLen = ex.hle_fb_byte_len(h) >>> 0;
		return {
			width,
			height,
			ptr,
			byteLen,
			dirty: {
				l: ex.hle_fb_dirty_l(h) | 0,
				t: ex.hle_fb_dirty_t(h) | 0,
				r: ex.hle_fb_dirty_r(h) | 0,
				b: ex.hle_fb_dirty_b(h) | 0,
			},
			rgba: new Uint8ClampedArray(ex.memory.buffer, ptr, byteLen),
		};
	}

	clearFramebufferDirty(): void {
		this.exports.hle_fb_clear_dirty(this.handle);
	}

	/**
	 * Binds this WASM engine to an `X86HleKernel` instance without modifying `runner.ts`:
	 * 1. Rebinds `kernel.mem` zero-copy onto `vibe-hle.wasm` linear memory.
	 * 2. Replaces `kernel.runFrame` with a WASM-driven execution loop (`hle_run_burst`)
	 *    using `vibe-cpu::Cpu` + in-WASM fast Win32/CRT HRT, falling back to `kernel.win32`
	 *    only on complex Win32 HRT thunks or guest faults.
	 * 3. Mirrors primary window framebuffer updates into the WASM-owned RGBA8888 framebuffer
	 *    and delivers zero-copy `Uint8ClampedArray` views over WASM linear memory.
	 */
	attachToKernel(kernel: X86HleKernel, options: { registerFastHle?: boolean; includeTebTickOps?: boolean } = {}): void {
		const useFastHle = options.registerFastHle ?? true;
		const hasActiveCoopThreads =
			typeof kernel.threads?.getRunnableCooperativeThreads === 'function' &&
			kernel.threads.getRunnableCooperativeThreads(kernel.threads.getCurrentTid(), performance.now()).length > 0;
		this.tebTickThunksEnabled = options.includeTebTickOps ?? (useFastHle && !hasActiveCoopThreads);
		this.attachedMem = kernel.mem;
		kernel.mem.attachWasmBackend(this.createRamBackend());
		kernel.cpu.jitEnabled = false;
		if (useFastHle) {
			this.registerFastThunksFromRegistry(kernel.imports, {
				includeTebTickOps: this.tebTickThunksEnabled,
			});
		}

		const origOnFb = (kernel as unknown as {
			callbacks: {
				onFramebufferUpdate?: (hwnd: number, w: number, h: number, rgba: Uint8ClampedArray) => void;
			};
		}).callbacks.onFramebufferUpdate;

		const self = this;
		const CALLBACK_RETURN_SENTINEL = 0xf0ff_fffc;

		// Route guest synchronous and asynchronous WndProc/timer callbacks through vibe-hle.wasm
		// so resizePrimaryWindow -> resizeWindowFromHost -> invokeWndProc also runs inside WASM.
		const runCallbackWasmSync = (
			addr: number,
			args: number[],
			callerClean: boolean,
			onHleThunk?: (thunkAddr: number) => void,
			maxSteps = 5_000_000,
		): number => {
			if (useFastHle) self.registerFastThunksFromRegistry(kernel.imports);
			const cpu = kernel.cpu;
			const savedEip = cpu.eip;
			const savedHalted = cpu.halted;
			for (let i = args.length - 1; i >= 0; i--) {
				cpu.push32(args[i] >>> 0);
			}
			cpu.push32(CALLBACK_RETURN_SENTINEL);
			cpu.eip = addr >>> 0;
			cpu.halted = false;

			let returnedNormally = false;
			for (let i = 0; i < maxSteps; ) {
				if ((cpu.eip >>> 0) === CALLBACK_RETURN_SENTINEL) {
					returnedNormally = true;
					break;
				}
				const burst = self.runBurstInto(cpu, Math.min(maxSteps - i, 100_000), CALLBACK_RETURN_SENTINEL);
				i += burst.insnsExecuted;
				if (burst.exitReason === HLE_EXIT_CALLBACK_RET) {
					returnedNormally = true;
					break;
				}
				if (burst.exitReason === HLE_EXIT_HLE_THUNK) {
					i++;
					if (onHleThunk) {
						onHleThunk(burst.exitParam);
					} else if (!kernel.win32.tryDispatchSync(cpu, burst.exitParam)) {
						break;
					}
				} else if (burst.exitReason === HLE_EXIT_FAULT) {
					i++;
					const res = cpu.step();
					if (res.kind === 'hle' && onHleThunk) onHleThunk(res.thunkAddr);
					else if (res.kind === 'int3' || res.kind === 'halted') break;
				} else if (burst.exitReason === HLE_EXIT_INT3 || burst.exitReason === HLE_EXIT_HALTED) {
					break;
				}
			}
			if (returnedNormally && callerClean && args.length > 0) {
				cpu.regs[4] = (cpu.regs[4] + args.length * 4) >>> 0;
			}
			const retVal = cpu.regs[0] >>> 0;
			cpu.eip = savedEip;
			if (!cpu.halted) cpu.halted = savedHalted;
			return retVal;
		};

		const runCallbackWasmAsync = async (
			addr: number,
			args: number[],
			callerClean: boolean,
			onHleThunk?: (thunkAddr: number) => Promise<void> | void,
			maxSteps = 5_000_000,
		): Promise<number> => {
			if (useFastHle) self.registerFastThunksFromRegistry(kernel.imports);
			const cpu = kernel.cpu;
			const savedEip = cpu.eip;
			const savedHalted = cpu.halted;
			for (let i = args.length - 1; i >= 0; i--) {
				cpu.push32(args[i] >>> 0);
			}
			cpu.push32(CALLBACK_RETURN_SENTINEL);
			cpu.eip = addr >>> 0;
			cpu.halted = false;

			let returnedNormally = false;
			for (let i = 0; i < maxSteps; ) {
				if ((cpu.eip >>> 0) === CALLBACK_RETURN_SENTINEL) {
					returnedNormally = true;
					break;
				}
				const burst = self.runBurstInto(cpu, Math.min(maxSteps - i, 100_000), CALLBACK_RETURN_SENTINEL);
				i += burst.insnsExecuted;
				if (burst.exitReason === HLE_EXIT_CALLBACK_RET) {
					returnedNormally = true;
					break;
				}
				if (burst.exitReason === HLE_EXIT_HLE_THUNK) {
					i++;
					if (onHleThunk) {
						const p = onHleThunk(burst.exitParam);
						if (p !== undefined) await p;
					} else if (!kernel.win32.tryDispatchSync(cpu, burst.exitParam)) {
						const p = kernel.win32.dispatch(cpu, burst.exitParam);
						if (p !== undefined) await p;
					}
				} else if (burst.exitReason === HLE_EXIT_FAULT) {
					i++;
					const res = cpu.step();
					if (res.kind === 'hle' && onHleThunk) {
						const p = onHleThunk(res.thunkAddr);
						if (p !== undefined) await p;
					} else if (res.kind === 'int3' || res.kind === 'halted') {
						break;
					}
				} else if (burst.exitReason === HLE_EXIT_INT3 || burst.exitReason === HLE_EXIT_HALTED) {
					break;
				}
			}
			if (returnedNormally && callerClean && args.length > 0) {
				cpu.regs[4] = (cpu.regs[4] + args.length * 4) >>> 0;
			}
			const retVal = cpu.regs[0] >>> 0;
			cpu.eip = savedEip;
			if (!cpu.halted) cpu.halted = savedHalted;
			return retVal;
		};

		kernel.cpu.callGuestStdcall = (addr, args = [], onHleThunk, maxSteps = 5_000_000) =>
			runCallbackWasmSync(addr, args, false, onHleThunk, maxSteps);
		kernel.cpu.callGuestCdecl = (addr, args = [], onHleThunk, maxSteps = 5_000_000) =>
			runCallbackWasmSync(addr, args, true, onHleThunk, maxSteps);
		kernel.cpu.callGuestStdcallAsync = (addr, args = [], onHleThunk, maxSteps = 5_000_000) =>
			runCallbackWasmAsync(addr, args, false, onHleThunk, maxSteps);
		kernel.cpu.callGuestCdeclAsync = (addr, args = [], onHleThunk, maxSteps = 5_000_000) =>
			runCallbackWasmAsync(addr, args, true, onHleThunk, maxSteps);

		// Also route kernel's internal invokeGuestStdcall / invokeGuestStdcallSync (used by
		// Win32HleSubsystem WndProc dispatch on WM_SIZE, WM_LBUTTONDOWN, WM_MOUSEMOVE, etc.)
		// through vibe-hle.wasm while preserving full captureCpuContext/restoreCpuContext
		// and win32.callbackDepth nesting invariants from runner.ts.
		const kAny = kernel as unknown as {
			enqueueCpuTask: <T>(fn: () => Promise<T>) => Promise<T>;
			captureCpuContext?: () => unknown;
			restoreCpuContext?: (ctx: unknown) => void;
			tickTimers?: (nowMs?: number) => number;
			suspendedGuiThreads?: Map<number, { thread: unknown }>;
			pumpSuspendedGuiThread?: (maxInstructions: number, deadline: number) => Promise<void>;
			lastRenderedTreeVersion?: number;
			invokeGuestStdcall?: (fnAddr: number, args: number[], maxGuard?: number) => Promise<number>;
			invokeGuestStdcallSync?: (fnAddr: number, args: number[], maxGuard?: number) => number;
		};
		if (typeof kAny.invokeGuestStdcall === 'function') {
			kAny.invokeGuestStdcall = async (fnAddr: number, args: number[], maxGuard = 10_000_000) => {
				const savedCtx = kAny.captureCpuContext?.();
				kernel.win32.callbackDepth++;
				try {
					return await runCallbackWasmAsync(
						fnAddr,
						args,
						false,
						async (thunkAddr) => {
							if (!kernel.win32.tryDispatchSync(kernel.cpu, thunkAddr)) {
								const p = kernel.win32.dispatch(kernel.cpu, thunkAddr);
								if (p !== undefined) await p;
							}
						},
						maxGuard,
					);
				} finally {
					kernel.win32.callbackDepth--;
					if (savedCtx !== undefined) {
						kAny.restoreCpuContext?.(savedCtx);
					}
				}
			};
		}
		if (typeof kAny.invokeGuestStdcallSync === 'function') {
			kAny.invokeGuestStdcallSync = (fnAddr: number, args: number[], maxGuard = 10_000_000) => {
				const savedCtx = kAny.captureCpuContext?.();
				kernel.win32.callbackDepth++;
				try {
					return runCallbackWasmSync(
						fnAddr,
						args,
						false,
						(thunkAddr) => {
							kernel.win32.tryDispatchSync(kernel.cpu, thunkAddr);
						},
						maxGuard,
					);
				} finally {
					kernel.win32.callbackDepth--;
					if (savedCtx !== undefined) {
						kAny.restoreCpuContext?.(savedCtx);
					}
				}
			};
		}

		const runWasmFrameInternal = async (
			maxInstructions = 50_000,
			maxWallMs = 10,
		): Promise<X86HleFrameResult> => {
			if (useFastHle) {
				self.registerFastThunksFromRegistry(kernel.imports, {
					includeTebTickOps: self.tebTickThunksEnabled,
				});
			}
			const now = Date.now();
			self.setTickCount(Math.floor(performance.now()) >>> 0);

			kernel.win32.interactiveMode = true;
			kernel.win32.waitingForMessage = false;
			kernel.win32.waitingForConsoleInput = false;
			kernel.win32.sleepUntilMs = 0;
			kernel.win32.waitHandleCount = 0;
			kAny.tickTimers?.(now);

			const deadline = maxWallMs > 0 ? performance.now() + maxWallMs : Number.POSITIVE_INFINITY;
			const startInsns = kernel.cpu.instructionCount;
			let steps = 0;

			kernel.win32.beginWindowTreeBatch();
			try {
				if (kernel.win32.activeModalDialog) {
					const ended = await kernel.win32.pumpModalDialogMessages();
					if (!ended) {
						kernel.win32.waitingForMessage = true;
					}
				}
				if (!kernel.win32.exited && !kernel.win32.inCooperativeThread) {
					const coopThreads = kernel.threads.getRunnableCooperativeThreads(
						kernel.threads.getCurrentTid(),
						performance.now(),
					);
					for (const ct of coopThreads) {
						if (kernel.win32.exited || performance.now() >= deadline) break;
						if (kAny.suspendedGuiThreads?.has(ct.tid)) continue;
						ct.recentlySignaled = false;
						await kernel.threads.runThreadCooperative(ct);
					}
				}
				kernel.win32.yieldMainThread = false;
				while (
					!kernel.cpu.halted &&
					!kernel.win32.exited &&
					!kernel.win32.waitingForMessage &&
					!kernel.win32.waitingForConsoleInput &&
					!kernel.win32.yieldMainThread &&
					steps < maxInstructions &&
					kernel.cpu.instructionCount - startInsns < maxInstructions
				) {
					if (steps > 0 && performance.now() >= deadline) {
						break;
					}
					const remaining = Math.min(
						maxInstructions - steps,
						maxInstructions - (kernel.cpu.instructionCount - startInsns),
						50_000,
					);
					if (remaining <= 0) break;

					const burst = self.runBurstInto(kernel.cpu, remaining, 0);
					steps += burst.insnsExecuted;

					if (burst.exitReason === HLE_EXIT_HLE_THUNK) {
						const thunk = burst.exitParam;
						steps++;
						if (!kernel.win32.tryDispatchSync(kernel.cpu, thunk)) {
							const pending: Promise<void> | void = kernel.win32.dispatch(kernel.cpu, thunk);
							if (pending !== undefined) await pending;
						}
					} else if (burst.exitReason === HLE_EXIT_FAULT) {
						// Fall back for a single instruction to X86Cpu so JS SEH / special opcodes handle it cleanly.
						steps++;
						const res = kernel.cpu.step();
						if (res.kind === 'hle') {
							if (!kernel.win32.tryDispatchSync(kernel.cpu, res.thunkAddr)) {
								const pending: Promise<void> | void = kernel.win32.dispatch(kernel.cpu, res.thunkAddr);
								if (pending !== undefined) await pending;
							}
						} else if (res.kind === 'int3' || res.kind === 'halted') {
							break;
						}
					} else if (burst.exitReason === HLE_EXIT_INT3 || burst.exitReason === HLE_EXIT_HALTED) {
						break;
					}
				}
				if (
					kernel.win32.waitingForMessage &&
					!kernel.win32.exited &&
					!kernel.win32.inCooperativeThread &&
					(kAny.suspendedGuiThreads?.size ?? 0) > 0 &&
					performance.now() < deadline
				) {
					await kAny.pumpSuspendedGuiThread?.(maxInstructions, deadline);
				}
			} finally {
				kernel.win32.endWindowTreeBatch();
			}

			const dirtyWindows: number[] = [];
			for (const win of kernel.win32.getAllWindows()) {
				if (win.dirty || win.surface.dirty) {
					if (win.parentHwnd !== 0 && win.wndProc !== 0 && win.needsPaint && !win.surface.dirty) {
						continue;
					}
					win.dirty = false;
					win.surface.dirty = false;
					dirtyWindows.push(win.hwnd);
					const area = win.width * win.height;
					const isPrimaryOrLarger =
						win.width > 0 &&
						win.height > 0 &&
						(win.hwnd === self.primaryFbHwnd ||
							(win.parentHwnd === 0 && area >= self.primaryFbArea) ||
							area > self.primaryFbArea);
					if (isPrimaryOrLarger && win.framebuffer.byteLength >= area * 4) {
						self.primaryFbHwnd = win.hwnd;
						self.primaryFbArea = area;
						const dibMeta = win as unknown as {
							dibGuestAddr?: number;
							dibTopDown?: boolean;
							dibBpp?: number;
						};
						let blittedDirect = false;
						if (
							dibMeta.dibBpp === 32 &&
							typeof dibMeta.dibGuestAddr === 'number' &&
							dibMeta.dibGuestAddr !== 0 &&
							kernel.mem.wasmBackend !== null
						) {
							blittedDirect = self.blitGuestDib32ToFramebuffer(
								dibMeta.dibGuestAddr,
								win.width,
								win.height,
								0,
								0,
								0,
								0,
								win.width,
								win.height,
								Boolean(dibMeta.dibTopDown),
								true,
							);
						}
						if (!blittedDirect) {
							self.uploadRgbaToFramebuffer(win.framebuffer, win.width, win.height);
						}
						if (origOnFb) {
							const view = self.getFramebufferView();
							origOnFb(win.hwnd, view.width, view.height, view.rgba);
						}
					} else if (origOnFb) {
						origOnFb(win.hwnd, win.width, win.height, win.framebuffer);
					}
				}
			}

			kAny.lastRenderedTreeVersion = kernel.win32.windowTreeVersion;

			return {
				steps,
				instructions: kernel.cpu.instructionCount,
				exited: kernel.win32.exited,
				exitCode: kernel.win32.exitCode,
				halted: kernel.cpu.halted,
				dirtyWindows,
			};
		};

		kernel.runFrame = async function runWasmFrame(
			maxInstructions = 50_000,
			maxWallMs = 10,
		): Promise<X86HleFrameResult> {
			if (typeof kAny.enqueueCpuTask === 'function') {
				return kAny.enqueueCpuTask(() => runWasmFrameInternal(maxInstructions, maxWallMs));
			}
			return runWasmFrameInternal(maxInstructions, maxWallMs);
		};
	}
}
