// Browser/V8 host driver for the shared-memory x86-to-WASM Dynamic Block JIT in vibe-core.wasm.
//
// Each compiled WebAssembly.Module holds a batch of up to 256 interconnected basic blocks importing
// vibe-core.wasm's own WebAssembly.Memory and env.tlb_miss(va, isWrite) -> i32. Hot guest x86
// executes directly in V8 TurboFan / SpiderMonkey Ion native code; unsupported ops, MMIO, page
// faults, and SMC writes bail cleanly back to vibe-cpu.

export interface JitCoreExports {
	memory: WebAssembly.Memory;
	vibe_alloc(len: number): number;
	vibe_free(ptr: number, len: number): void;
	vibe_run_ms(h: number, maxInsns: number, budgetMs: number): number;
	vibe_run_ms_aligned?(h: number, maxInsns: number, budgetMs: number): number;
	vibe_is_halted(h: number): number;
	vibe_jit_state_ptr?(h: number): number;
	vibe_jit_sync_in?(h: number): number;
	vibe_jit_sync_out?(h: number): void;
	vibe_jit_fill_tlb?(h: number, va: number, isWrite: number): number;
	vibe_jit_io_in?(h: number, port: number, width: number): number;
	vibe_jit_io_out?(h: number, port: number, val: number, width: number): number;
	vibe_jit_compile_batch?(h: number, seedsPtr: number, seedCount: number, outLenPtr: number): number;
	vibe_jit_compile_batch_dedup?(h: number, seedsPtr: number, seedCount: number, skipPtr: number, skipCount: number, outLenPtr: number): number;
	vibe_jit_meta_ptr?(h: number): number;
	vibe_jit_meta_len?(h: number): number;
	vibe_jit_last_batch_flags?(h: number): number;
	vibe_jit_flush_code?(h: number): void;
	vibe_jit_invalidate_page?(h: number, physPage: number): void;
	vibe_jit_take_dirty_pages?(h: number, outPtr: number, maxCount: number): number;
	vibe_jit_flush_tlb?(h: number): void;
	vibe_jit_take_remapped_pages?(h: number, outPtr: number, maxCount: number): number;
	vibe_jit_load_seg?(h: number, sreg: number, selector: number): number;
}

type CtxKey = number | string;

interface CompiledBatch {
	id: number;
	run: (entryId: number, maxInsns: number) => number;
	entries: Array<{ ctxKey: CtxKey; eipKey: number; blockId: number }>;
	pages: number[];
	cr3: number;
	lastUsed: number;
	unmappedPages?: Set<number>;
}

interface BlockEntry {
	batch: CompiledBatch;
	blockId: number;
	alt?: BlockEntry;
}

interface PendingCompile {
	ctxKey: CtxKey;
	eipKey: number;
	bytes: Uint8Array;
	entries: Array<{ eip: number; blockId: number }>;
	pages: number[];
	modeFlags: number;
	cr3: number;
	csBase: number;
	batchFlags: number;
	generation: number;
	cancelled: boolean;
	hits: number;
}

export interface JitStats {
	enabled: boolean;
	jitInsns: number;
	interpInsns: number;
	compiledBatches: number;
	compiledBlocks: number;
	chains: number;
	bails: number;
	smcInvalidations: number;
	compileErrors: number;
}

// Byte offsets matching `jit_emit::JitState`
const ST_EIP_IDX = 32 >> 2;
const ST_EXECUTED_IDX = 40 >> 2;
const ST_EXIT_REASON_IDX = 44 >> 2;
const ST_CR3_IDX = 72 >> 2;
const ST_CS_BASE_IDX = 76 >> 2;
const ST_MODE_FLAGS_IDX = 96 >> 2;
const ST_MISS_VA_IDX = 100 >> 2;
const ST_CODE_EPOCH_IDX = 104 >> 2;

const EXIT_BUDGET = 0;
const EXIT_CHAIN = 1;
const EXIT_BAIL = 2;
const EXIT_TLB_MISS_R = 3;
const EXIT_TLB_MISS_W = 4;
const EXIT_SMC = 5;

const MODE_IS32 = 1 << 0;
const MODE_PAGING = 1 << 1;
const MODE_USER = 1 << 2;
const MODE_PAE = 1 << 4;
const MODE_PRIV = 1 << 5;
const MODE_SSE_OK = 1 << 6;
const MODE_PM16 = 1 << 7;
const MODE_IOPL_OK = 1 << 8;
const MODE_V86 = 1 << 9;
const MODE_A20 = 1 << 10;
const BATCH_FLAG_USES_SSE = 1 << 0;

const HOT_THRESHOLD = 16;
const HOT_THRESHOLD_PM16 = 4;
// Real-mode guests (win101/win203/win30) hit short idle IRQ bursts and mix data/stack into code
// pages; require a slightly higher warmup count so cold 1-shot blocks do not burn compile time.
const HOT_THRESHOLD_REAL16 = 32;
const REAL16_LOW_YIELD_INSNS = 64;
const REAL16_LOW_YIELD_TRAP_LIMIT = 2;
const MAX_COMPILES_PER_SLICE = 4;
const MAX_CACHED_BATCHES = 4096;
const MAX_ALIASES_PER_EIP = 8;
const MAX_ASYNC_IN_FLIGHT = 24;
const MAX_SYNC_COMPILES_PER_SLICE = 0;
const MAX_SYNC_COMPILE_BYTES = 24_576;
const MAX_SYNC_PROMOTE_BYTES = 65_536;
const MAX_SYNC_PROMOTES_PER_SLICE = 1;
const PENDING_SYNC_PROMOTE_HITS = 8;
const MAX_PENDING_QUEUE = 256;
const MAX_BLACKLIST = 8192;
const MAX_HOT_COUNTS = 16384;
const MAX_MISS_COUNTS = 4096;
const TLB_MISS_COOLDOWN_THRESHOLD = 4;
const TLB_MISS_COOLDOWN_STEPS = 64;
const JIT_CHUNK_INSNS = 524_288;
const JIT_RUN_BUDGET = 262_144;
const INTERP_BAIL_INSNS = 8192;
const INTERP_THRASH_SEED_INSNS = 16;
const INTERP_WARMUP_INSNS = 1024;
const INTERP_WARMUP_PM16_INSNS = 256;
const INTERP_REAL16_THRASH_INSNS = 1024;
const INTERP_SINGLE_BAIL_INSNS = 8;
const INTERP_SYNC_REJECT_INSNS = 1024;
const INTERP_REALMODE_INSNS = 8_192;

export class VibeWasmJitHost {
	private readonly x: JitCoreExports;
	private readonly h: number;
	private readonly supported: boolean;
	private readonly hasBatchFlags: boolean;
	private readonly hasRunAligned: boolean;
	private statePtr = 0;
	private scratchPtr = 0;
	private skipPtr = 0;
	private nextBatchId = 1;
	private blocksByCtx = new Map<CtxKey, Map<number, BlockEntry>>();
	private hotCounts = new Map<CtxKey, Map<number, number>>();
	private hotCountSize = 0;
	private missCounts = new Map<CtxKey, Map<number, number>>();
	private missCountSize = 0;
	private missCooldown = new Map<CtxKey, Map<number, number>>();
	private missCooldownSize = 0;
	private fuseHotTargets = new Map<CtxKey, Map<number, number>>();
	private fuseTotalBounces = new Map<CtxKey, number>();
	private fuseLastJitInsns = new Map<CtxKey, number>();
	private fuseInFlight = new Set<CtxKey>();
	private fuseCount = new Map<CtxKey, number>();
	private fuseSeedSet = new Map<CtxKey, Set<number>>();
	private fuseSuperBatchId = new Map<CtxKey, number>();
	private blacklist = new Map<CtxKey, Set<number>>();
	private blacklistSize = 0;
	private thrashSeeds = new Map<CtxKey, Set<number>>();
	private real16TrapCounts = new Map<CtxKey, Map<number, number>>();
	private real16TrapCountSize = 0;
	private pageToBatches = new Map<number, Set<CompiledBatch>>();
	private batches = new Map<number, CompiledBatch>();
	private useClock = 0;
	private inFlight = new Map<CtxKey, Map<number, number>>();
	private inFlightJobs = new Set<PendingCompile>();
	private pendingQueue: PendingCompile[] = [];
	private pendingByCtx = new Map<CtxKey, Map<number, PendingCompile>>();
	private generation = 0;
	private disposed = false;
	private cachedBuf: ArrayBufferLike | null = null;
	private cachedU32: Uint32Array | null = null;
	private readonly tlbMissFn: (va: number, isWrite: number) => number;
	private readonly ioInFn: (port: number, width: number) => number;
	private readonly ioOutFn: (port: number, val: number, width: number) => number;
	private readonly flushTlbFn: () => void;
	private readonly loadSegFn: (sreg: number, sel: number) => number;
	private enabled = true;
	private consecutiveSyncRejects = 0;
	private syncCompilesThisSlice = 0;
	private pendingTlbFlushCr3 = -1;
	private parkedPagesByCr3 = new Map<number, Set<number>>();

	readonly stats: JitStats = {
		enabled: false,
		jitInsns: 0,
		interpInsns: 0,
		compiledBatches: 0,
		compiledBlocks: 0,
		chains: 0,
		bails: 0,
		smcInvalidations: 0,
		compileErrors: 0,
	};

	constructor(x: JitCoreExports, h: number) {
		this.x = x;
		this.h = h;
		this.supported =
			typeof x.vibe_jit_state_ptr === 'function' &&
			typeof x.vibe_jit_sync_in === 'function' &&
			typeof x.vibe_jit_sync_out === 'function' &&
			typeof x.vibe_jit_fill_tlb === 'function' &&
			typeof x.vibe_jit_compile_batch === 'function' &&
			typeof x.vibe_jit_meta_ptr === 'function' &&
			typeof x.vibe_jit_meta_len === 'function';
		this.hasBatchFlags = typeof x.vibe_jit_last_batch_flags === 'function';
		this.hasRunAligned = typeof x.vibe_run_ms_aligned === 'function';
		this.stats.enabled = this.supported && this.enabled;
		if (this.supported) {
			this.statePtr = x.vibe_jit_state_ptr!(h) >>> 0;
			this.scratchPtr = x.vibe_alloc(272) >>> 0;
			this.skipPtr = x.vibe_alloc(2048) >>> 0;
		}
		this.tlbMissFn = (va: number, isWrite: number): number => {
			return this.x.vibe_jit_fill_tlb!(this.h, va >>> 0, isWrite ? 1 : 0);
		};
		this.ioInFn = (port: number, width: number): number => {
			return this.x.vibe_jit_io_in ? (this.x.vibe_jit_io_in(this.h, port >>> 0, width >>> 0) >>> 0) : 0xffffffff;
		};
		this.ioOutFn = (port: number, val: number, width: number): number => {
			return this.x.vibe_jit_io_out ? (this.x.vibe_jit_io_out(this.h, port >>> 0, val >>> 0, width >>> 0) | 0) : 1;
		};
		this.flushTlbFn = (): void => {
			this.pendingTlbFlushCr3 = this.u32()[(this.statePtr >>> 2) + ST_CR3_IDX] >>> 0;
			this.x.vibe_jit_flush_tlb?.(this.h);
		};
		this.loadSegFn = (sreg: number, sel: number): number => {
			return this.x.vibe_jit_load_seg ? (this.x.vibe_jit_load_seg(this.h, sreg >>> 0, sel & 0xffff) | 0) : 0;
		};
	}

	isSupported(): boolean {
		return this.supported;
	}

	setEnabled(on: boolean): void {
		this.enabled = on;
		this.stats.enabled = this.supported && on;
	}

	dispose(): void {
		this.disposed = true;
		this.reset();
		if (this.scratchPtr) {
			this.x.vibe_free(this.scratchPtr, 272);
			this.scratchPtr = 0;
		}
		if (this.skipPtr) {
			this.x.vibe_free(this.skipPtr, 2048);
			this.skipPtr = 0;
		}
	}

	reset(): void {
		this.generation++;
		for (const job of this.inFlightJobs) {
			job.cancelled = true;
		}
		this.inFlightJobs.clear();
		this.inFlight.clear();
		this.pendingQueue.length = 0;
		this.pendingByCtx.clear();
		this.blocksByCtx.clear();
		this.hotCounts.clear();
		this.hotCountSize = 0;
		this.missCounts.clear();
		this.missCountSize = 0;
		this.missCooldown.clear();
		this.missCooldownSize = 0;
		this.fuseHotTargets.clear();
		this.fuseTotalBounces.clear();
		this.fuseLastJitInsns.clear();
		this.fuseInFlight.clear();
		this.fuseCount.clear();
		this.fuseSeedSet.clear();
		this.fuseSuperBatchId.clear();
		this.blacklist.clear();
		this.blacklistSize = 0;
		this.thrashSeeds.clear();
		this.real16TrapCounts.clear();
		this.real16TrapCountSize = 0;
		this.pageToBatches.clear();
		this.batches.clear();
		this.pendingTlbFlushCr3 = -1;
		this.parkedPagesByCr3.clear();
		this.consecutiveSyncRejects = 0;
		this.syncCompilesThisSlice = 0;
		this.x.vibe_jit_flush_code?.(this.h);
	}

	private u32(): Uint32Array {
		const buf = this.x.memory.buffer;
		if (buf !== this.cachedBuf || !this.cachedU32) {
			this.cachedBuf = buf;
			this.cachedU32 = new Uint32Array(buf);
		}
		return this.cachedU32;
	}

	// Collision-free context key covering mode bits (is32, paging, user/CPL3, PAE, priv/CPL0, sseOk,
	// pm16, ioplOk, v86, a20), full 32-byte-aligned CR3 in PAE mode (bits 5..31), 4 KiB-aligned CR3
	// in non-PAE paging, and CS paragraph base in 16-bit real mode. cr3 is always included so every
	// process context keeps its own page-table view. Include MODE_PRIV so Ring-1 (WinCE) never shares
	// Ring-0 CLI/STI/IN/OUT blocks, and MODE_A20 so HMA and wrapped 20-bit blocks never alias.
	private makeCtxKey(modeFlags: number, cr3: number, csBase: number, _eip = 0): CtxKey {
		const is32 = (modeFlags & MODE_IS32) !== 0;
		const paging = (modeFlags & MODE_PAGING) !== 0;
		const user = (modeFlags & MODE_USER) !== 0;
		const pae = (modeFlags & MODE_PAE) !== 0;
		const priv = (modeFlags & MODE_PRIV) !== 0;
		const sseOk = (modeFlags & MODE_SSE_OK) !== 0;
		const pm16 = (modeFlags & MODE_PM16) !== 0;
		const ioplOk = (modeFlags & MODE_IOPL_OK) !== 0;
		const v86 = (modeFlags & MODE_V86) !== 0;
		const a20 = (modeFlags & MODE_A20) !== 0;
		const flags =
			(is32 ? 1 : 0) |
			(paging ? 2 : 0) |
			(user ? 4 : 0) |
			(pae ? 8 : 0) |
			(priv ? 16 : 0) |
			(sseOk ? 32 : 0) |
			(pm16 ? 64 : 0) |
			(ioplOk ? 128 : 0) |
			(v86 ? 256 : 0) |
			(a20 ? 512 : 0);
		if (is32) {
			if (paging) {
				const base = pae ? (cr3 >>> 5) : (cr3 >>> 12);
				return base * 1024 + flags;
			}
			return flags;
		}
		if (v86 && paging) {
			// Include CR3 so two NTVDM processes with the same real-mode csBase keep distinct caches.
			const base = pae ? (cr3 >>> 5) : (cr3 >>> 12);
			return (base * 65536 + (csBase >>> 4)) * 1024 + flags;
		}
		if (pm16) {
			if (paging) {
				return `${cr3 >>> 0}:${csBase >>> 0}:${flags}`;
			}
			return (csBase >>> 0) * 1024 + flags;
		}
		return (csBase >>> 4) * 1024 + flags;
	}

	// Safe arithmetic removal of MODE_SSE_OK bit (32) without 32-bit bitwise truncation on high CR3s.
	private sseGroupKey(modeFlags: number, ctxKey: CtxKey): CtxKey {
		if (
			this.hasBatchFlags &&
			typeof ctxKey === 'number' &&
			(modeFlags & MODE_IS32) !== 0 &&
			(modeFlags & MODE_V86) === 0 &&
			(modeFlags & MODE_SSE_OK) !== 0
		) {
			return ctxKey - 32;
		}
		return ctxKey;
	}

	private ssePeerKey(modeFlags: number, ctxKey: CtxKey): CtxKey {
		if (
			this.hasBatchFlags &&
			typeof ctxKey === 'number' &&
			(modeFlags & MODE_IS32) !== 0 &&
			(modeFlags & MODE_V86) === 0
		) {
			return (modeFlags & MODE_SSE_OK) !== 0 ? ctxKey - 32 : ctxKey + 32;
		}
		return ctxKey;
	}

	private isThrashSeed(ctxKey: CtxKey, eipKey: number): boolean {
		const set = this.thrashSeeds.get(ctxKey);
		return set !== undefined && set.has(eipKey);
	}

	private recordReal16LowYieldTrap(ctxKey: CtxKey, eipKey: number): boolean {
		let map = this.real16TrapCounts.get(ctxKey);
		const prev = map ? (map.get(eipKey) ?? 0) : 0;
		const next = prev + 1;
		if (next >= REAL16_LOW_YIELD_TRAP_LIMIT) {
			if (map && map.delete(eipKey)) {
				this.real16TrapCountSize--;
				if (map.size === 0) this.real16TrapCounts.delete(ctxKey);
			}
			this.blacklistKey(ctxKey, eipKey);
			return true;
		}
		if (prev === 0) {
			if (this.real16TrapCountSize >= MAX_MISS_COUNTS) {
				this.real16TrapCounts.clear();
				this.real16TrapCountSize = 0;
				map = undefined;
			}
			if (!map) {
				map = new Map();
				this.real16TrapCounts.set(ctxKey, map);
			}
			this.real16TrapCountSize++;
		}
		map!.set(eipKey, next);
		return false;
	}

	private markThrashSeed(ctxKey: CtxKey, eipKey: number): void {
		let set = this.thrashSeeds.get(ctxKey);
		if (!set) {
			set = new Set();
			this.thrashSeeds.set(ctxKey, set);
		}
		set.add(eipKey);
	}

	private isBlacklisted(ctxKey: CtxKey, eipKey: number): boolean {
		const set = this.blacklist.get(ctxKey);
		return set !== undefined && set.has(eipKey);
	}

	private blacklistRemove(ctxKey: CtxKey, eipKey: number): void {
		const set = this.blacklist.get(ctxKey);
		if (set && set.delete(eipKey)) {
			this.blacklistSize--;
			if (set.size === 0) this.blacklist.delete(ctxKey);
		}
	}

	private isInFlight(ctxKey: CtxKey, eipKey: number): boolean {
		const map = this.inFlight.get(ctxKey);
		return map !== undefined && (map.get(eipKey) ?? 0) > 0;
	}

	private addInFlight(ctxKey: CtxKey, eipKey: number): void {
		let map = this.inFlight.get(ctxKey);
		if (!map) {
			map = new Map();
			this.inFlight.set(ctxKey, map);
		}
		map.set(eipKey, (map.get(eipKey) ?? 0) + 1);
	}

	private deleteInFlight(ctxKey: CtxKey, eipKey: number): void {
		const map = this.inFlight.get(ctxKey);
		if (!map) return;
		const next = (map.get(eipKey) ?? 0) - 1;
		if (next > 0) {
			map.set(eipKey, next);
		} else {
			map.delete(eipKey);
			if (map.size === 0) {
				this.inFlight.delete(ctxKey);
			}
		}
	}

	private addInFlightJob(job: PendingCompile): void {
		const is32 = (job.modeFlags & MODE_IS32) !== 0;
		let addedSeed = false;
		for (let i = 0; i < job.entries.length; i++) {
			const eipKey = is32 ? (job.entries[i].eip >>> 0) : (job.entries[i].eip & 0xffff);
			const ctxKey = this.makeCtxKey(job.modeFlags, job.cr3, job.csBase, eipKey);
			this.addInFlight(ctxKey, eipKey);
			if (ctxKey === job.ctxKey && eipKey === job.eipKey) addedSeed = true;
		}
		if (!addedSeed) this.addInFlight(job.ctxKey, job.eipKey);
	}

	private deleteInFlightJob(job: PendingCompile): void {
		const is32 = (job.modeFlags & MODE_IS32) !== 0;
		let deletedSeed = false;
		for (let i = 0; i < job.entries.length; i++) {
			const eipKey = is32 ? (job.entries[i].eip >>> 0) : (job.entries[i].eip & 0xffff);
			const ctxKey = this.makeCtxKey(job.modeFlags, job.cr3, job.csBase, eipKey);
			this.deleteInFlight(ctxKey, eipKey);
			if (ctxKey === job.ctxKey && eipKey === job.eipKey) deletedSeed = true;
		}
		if (!deletedSeed) this.deleteInFlight(job.ctxKey, job.eipKey);
	}

	private recordTlbMissExit(ctxKey: CtxKey, eipKey: number): boolean {
		let map = this.missCounts.get(ctxKey);
		const prev = map ? (map.get(eipKey) ?? 0) : 0;
		const next = prev + 1;
		if (next >= TLB_MISS_COOLDOWN_THRESHOLD) {
			if (map && map.delete(eipKey)) {
				this.missCountSize--;
				if (map.size === 0) this.missCounts.delete(ctxKey);
			}
			if (this.missCooldownSize >= MAX_MISS_COUNTS) {
				this.missCooldown.clear();
				this.missCooldownSize = 0;
			}
			let cdMap = this.missCooldown.get(ctxKey);
			if (!cdMap) {
				cdMap = new Map();
				this.missCooldown.set(ctxKey, cdMap);
			}
			if (!cdMap.has(eipKey)) this.missCooldownSize++;
			cdMap.set(eipKey, TLB_MISS_COOLDOWN_STEPS);
			return true;
		}
		if (prev === 0) {
			if (this.missCountSize >= MAX_MISS_COUNTS) {
				this.missCounts.clear();
				this.missCountSize = 0;
				map = undefined;
			}
			if (!map) {
				map = new Map();
				this.missCounts.set(ctxKey, map);
			}
			this.missCountSize++;
		}
		map!.set(eipKey, next);
		return false;
	}

	private consumeMissCooldown(ctxKey: CtxKey, eipKey: number): boolean {
		const cdMap = this.missCooldown.get(ctxKey);
		if (!cdMap) return false;
		const rem = cdMap.get(eipKey);
		if (rem === undefined) return false;
		if (rem <= 1) {
			cdMap.delete(eipKey);
			this.missCooldownSize--;
			if (cdMap.size === 0) this.missCooldown.delete(ctxKey);
		} else {
			cdMap.set(eipKey, rem - 1);
		}
		return true;
	}

	// Returns true when the block reached HOT_THRESHOLD and was removed from hotCounts.
	private bumpHotCount(ctxKey: CtxKey, eipKey: number, threshold = HOT_THRESHOLD): boolean {
		let map = this.hotCounts.get(ctxKey);
		const prev = map ? (map.get(eipKey) ?? 0) : 0;
		const next = prev + 1;
		if (next >= threshold) {
			if (map && map.delete(eipKey)) {
				this.hotCountSize--;
				if (map.size === 0) this.hotCounts.delete(ctxKey);
			}
			return true;
		}
		if (prev === 0) {
			if (this.hotCountSize >= MAX_HOT_COUNTS) {
				this.hotCounts.clear();
				this.hotCountSize = 0;
				map = undefined;
			}
			if (!map) {
				map = new Map();
				this.hotCounts.set(ctxKey, map);
			}
			this.hotCountSize++;
		}
		map!.set(eipKey, next);
		return false;
	}

	private resolveActiveEntry(entry: BlockEntry | undefined): BlockEntry | null {
		let cur = entry;
		while (cur) {
			if (!cur.batch.unmappedPages) return cur;
			cur = cur.alt;
		}
		return null;
	}

	private insertEntryIntoCtx(ctxMap: Map<number, BlockEntry>, eipKey: number, entry: BlockEntry): void {
		const head = ctxMap.get(eipKey);
		if (!head) {
			ctxMap.set(eipKey, entry);
			return;
		}
		// Deduplicate same batch and bound alias chain length to match MAX_ALIASES_PER_VA.
		entry.alt = undefined;
		let tail = entry;
		let count = 1;
		let cur: BlockEntry | undefined = head;
		while (cur && count < MAX_ALIASES_PER_EIP) {
			const next: BlockEntry | undefined = cur.alt;
			if (cur.batch !== entry.batch) {
				cur.alt = undefined;
				tail.alt = cur;
				tail = cur;
				count++;
			}
			cur = next;
		}
		ctxMap.set(eipKey, entry);
	}

	private removeEntryFromCtx(ctxKey: CtxKey, eipKey: number, batch: CompiledBatch): void {
		const ctxMap = this.blocksByCtx.get(ctxKey);
		if (!ctxMap) return;
		const origHead = ctxMap.get(eipKey);
		let head = origHead;
		let prev: BlockEntry | null = null;
		let cur = head;
		while (cur) {
			const next: BlockEntry | undefined = cur.alt;
			if (cur.batch === batch) {
				if (prev) {
					prev.alt = next;
				} else {
					head = next;
				}
			} else {
				prev = cur;
			}
			cur = next;
		}
		if (!head) {
			ctxMap.delete(eipKey);
			if (ctxMap.size === 0) this.blocksByCtx.delete(ctxKey);
		} else if (head !== origHead) {
			ctxMap.set(eipKey, head);
		}
	}

	private dropReal16LowYieldEntry(ctxKey: CtxKey, curBlockEip: number, batch: CompiledBatch): void {
		if (batch.entries.length <= 1) {
			this.batches.delete(batch.id);
			this.removeBatchReferences(batch);
		} else {
			this.removeEntryFromCtx(ctxKey, curBlockEip, batch);
		}
	}

	private removeBatchReferences(batch: CompiledBatch, skipPhysPage?: number): void {
		for (const ref of batch.entries) {
			this.removeEntryFromCtx(ref.ctxKey, ref.eipKey, batch);
		}
		for (const p of batch.pages) {
			if (p !== skipPhysPage) {
				const other = this.pageToBatches.get(p);
				other?.delete(batch);
				if (other && other.size === 0) {
					this.pageToBatches.delete(p);
					// Unprotect the page in Rust once no cached batch resides on it.
					this.x.vibe_jit_invalidate_page?.(this.h, p >>> 0);
				}
			}
		}
	}

	private evictOldestQuarter(): void {
		const evictCount = Math.max(1, Math.floor(this.batches.size / 4));
		const sorted = Array.from(this.batches.values()).sort((a, b) => a.lastUsed - b.lastUsed);
		for (let i = 0; i < evictCount && i < sorted.length; i++) {
			const batch = sorted[i];
			this.batches.delete(batch.id);
			this.removeBatchReferences(batch);
		}
	}

	private invalidatePhysPage(physPage: number): void {
		const phys = physPage >>> 0;
		for (const [k, s] of this.parkedPagesByCr3) {
			if (s.delete(phys) && s.size === 0) this.parkedPagesByCr3.delete(k);
		}
		if (this.inFlightJobs.size > 0) {
			for (const job of this.inFlightJobs) {
				const pages = job.pages;
				for (let i = 0; i < pages.length; i++) {
					if (pages[i] === phys) {
						job.cancelled = true;
						break;
					}
				}
			}
		}
		if (this.pendingQueue.length > 0) {
			let write = 0;
			for (let j = 0; j < this.pendingQueue.length; j++) {
				const job = this.pendingQueue[j];
				const pages = job.pages;
				let hit = false;
				for (let i = 0; i < pages.length; i++) {
					if (pages[i] === phys) {
						hit = true;
						break;
					}
				}
				if (hit) {
					job.cancelled = true;
					this.unregisterPendingJob(job);
					if (job.generation === this.generation) this.deleteInFlightJob(job);
				} else {
					this.pendingQueue[write++] = job;
				}
			}
			this.pendingQueue.length = write;
		}
		const set = this.pageToBatches.get(phys);
		if (set) {
			this.stats.smcInvalidations++;
			for (const batch of set) {
				this.batches.delete(batch.id);
				this.removeBatchReferences(batch, phys);
			}
			this.pageToBatches.delete(phys);
		}
		// Always unprotect in Rust so pages that already evicted their JS batches (e.g.
		// code+data pages like WinCE 0xdc3000) stop trapping into EXIT_SMC forever.
		this.x.vibe_jit_invalidate_page?.(this.h, phys);
	}

	// Drops cached JS blocks and pending jobs for cr3 after a guest same-CR3 MOV CR3 flush
	// so VA->PA remaps (e.g. WinCE slot switches) never execute stale compiled blocks.
	// Temporarily hides batches touching a VA page unmapped across a WinCE slot switch
	// without evicting or unprotecting the physical code page, keeping SMC guards armed.
	private parkPhysPage(cr3: number, physPage: number): void {
		const target = cr3 >>> 0;
		const phys = physPage >>> 0;
		let parked = this.parkedPagesByCr3.get(target);
		if (!parked) {
			parked = new Set();
			this.parkedPagesByCr3.set(target, parked);
		}
		parked.add(phys);
		const set = this.pageToBatches.get(phys);
		if (!set) return;
		for (const batch of set) {
			if ((batch.cr3 >>> 0) !== target) continue;
			if (!batch.unmappedPages) batch.unmappedPages = new Set();
			batch.unmappedPages.add(phys);
		}
	}

	private unparkPhysPage(cr3: number, physPage: number, dropOnly = false): void {
		const target = cr3 >>> 0;
		const phys = physPage >>> 0;
		const parked = this.parkedPagesByCr3.get(target);
		if (parked) {
			parked.delete(phys);
			if (parked.size === 0) this.parkedPagesByCr3.delete(target);
		}
		if (dropOnly) return;
		const set = this.pageToBatches.get(phys);
		if (!set) return;
		for (const batch of set) {
			if ((batch.cr3 >>> 0) !== target || !batch.unmappedPages) continue;
			batch.unmappedPages.delete(phys);
			if (batch.unmappedPages.size === 0) {
				batch.unmappedPages = undefined;
			}
		}
	}

	private drainRemappedPages(flushedCr3: number): void {
		if (this.x.vibe_jit_take_remapped_pages && this.scratchPtr) {
			const outPtr = this.scratchPtr + 16;
			const outOff = outPtr >>> 2;
			let needFull = false;
			while (true) {
				const cnt = this.x.vibe_jit_take_remapped_pages(this.h, outPtr, 64) >>> 0;
				if (cnt === 0xffff_ffff) {
					needFull = true;
					break;
				}
				if (cnt === 0) break;
				const view = this.u32();
				for (let i = 0; i < cnt; i++) {
					const raw = view[outOff + i] >>> 0;
					const phys = raw & ~0xfff;
					const tag = raw & 3;
					if (tag === 1) {
						this.parkPhysPage(flushedCr3, phys);
					} else if (tag === 2) {
						this.unparkPhysPage(flushedCr3, phys);
					} else {
						this.unparkPhysPage(flushedCr3, phys, true);
						this.invalidatePhysPage(phys);
					}
				}
				if (cnt < 64) break;
			}
			if (needFull) this.invalidateCr3(flushedCr3);
		} else {
			this.invalidateCr3(flushedCr3);
		}
	}

	private invalidateCr3(cr3: number): void {
		const target = cr3 >>> 0;
		this.parkedPagesByCr3.delete(target);
		for (const job of this.inFlightJobs) {
			if ((job.cr3 >>> 0) === target) job.cancelled = true;
		}
		if (this.pendingQueue.length > 0) {
			let write = 0;
			for (let j = 0; j < this.pendingQueue.length; j++) {
				const job = this.pendingQueue[j];
				if ((job.cr3 >>> 0) === target) {
					job.cancelled = true;
					this.unregisterPendingJob(job);
					if (job.generation === this.generation) this.deleteInFlightJob(job);
				} else {
					this.pendingQueue[write++] = job;
				}
			}
			this.pendingQueue.length = write;
		}
		for (const [id, batch] of this.batches) {
			if ((batch.cr3 >>> 0) === target) {
				this.batches.delete(id);
				this.removeBatchReferences(batch);
			}
		}
	}

	private readMetaSnapshot(): { entries: Array<{ eip: number; blockId: number }>; pages: number[] } | null {
		const metaPtr = this.x.vibe_jit_meta_ptr!(this.h) >>> 0;
		const metaLen = this.x.vibe_jit_meta_len!(this.h) >>> 0;
		if (!metaPtr || metaLen < 2) return null;

		const view = this.u32();
		const mBase = metaPtr >>> 2;
		const entryCount = view[mBase] >>> 0;
		const pageCount = view[mBase + 1] >>> 0;
		if (metaLen < 2 + entryCount * 2 + pageCount) return null;
		const entries: Array<{ eip: number; blockId: number }> = new Array(entryCount);
		for (let i = 0; i < entryCount; i++) {
			entries[i] = {
				eip: view[mBase + 2 + i * 2] >>> 0,
				blockId: view[mBase + 2 + i * 2 + 1] >>> 0,
			};
		}
		const pStart = mBase + 2 + entryCount * 2;
		const pages: number[] = new Array(pageCount);
		for (let i = 0; i < pageCount; i++) {
			pages[i] = view[pStart + i] >>> 0;
		}
		return { entries, pages };
	}

	private installBatch(
		mod: WebAssembly.Module,
		entries: Array<{ eip: number; blockId: number }>,
		pages: number[],
		modeFlags: number,
		cr3: number,
		csBase: number,
		batchFlags = BATCH_FLAG_USES_SSE
	): BlockEntry | null {
		const instance = new WebAssembly.Instance(mod, {
			env: {
				memory: this.x.memory,
				tlb_miss: this.tlbMissFn,
				io_in: this.ioInFn,
				io_out: this.ioOutFn,
				flush_tlb: this.flushTlbFn,
				load_seg: this.loadSegFn,
			},
		});
		const run = instance.exports.run as (entryId: number, maxInsns: number) => number;

		if (this.batches.size >= MAX_CACHED_BATCHES) {
			this.evictOldestQuarter();
		}

		const batch: CompiledBatch = {
			id: this.nextBatchId++,
			run,
			entries: [],
			pages,
			cr3,
			lastUsed: ++this.useClock,
		};
		this.batches.set(batch.id, batch);

		let firstEntry: BlockEntry | null = null;
		const parkedSet = this.parkedPagesByCr3.get(cr3 >>> 0);
		if (parkedSet) {
			for (let i = 0; i < pages.length; i++) {
				const p = pages[i] >>> 0;
				if (parkedSet.has(p)) {
					if (!batch.unmappedPages) batch.unmappedPages = new Set();
					batch.unmappedPages.add(p);
				}
			}
		}
		const is32 = (modeFlags & MODE_IS32) !== 0;
		// Mirror non-SSE 32-bit batches into the opposite MODE_SSE_OK bucket at install time
		// so CR0.TS toggles share compiled code with zero overhead in runMs and EXIT_CHAIN.
		const shareSse =
			this.hasBatchFlags &&
			(batchFlags & BATCH_FLAG_USES_SSE) === 0 &&
			is32 &&
			(modeFlags & MODE_V86) === 0;
		const sseDelta = (modeFlags & MODE_SSE_OK) !== 0 ? -32 : 32;
		for (let i = 0; i < entries.length; i++) {
			const rawEip = entries[i].eip;
			const eipKey = is32 ? (rawEip >>> 0) : (rawEip & 0xffff);
			const ctxKey = this.makeCtxKey(modeFlags, cr3, csBase, eipKey);
			let ctxMap = this.blocksByCtx.get(ctxKey);
			if (!ctxMap) {
				ctxMap = new Map();
				this.blocksByCtx.set(ctxKey, ctxMap);
			}
			const entry: BlockEntry = { batch, blockId: entries[i].blockId };
			this.insertEntryIntoCtx(ctxMap, eipKey, entry);
			if (!batch.unmappedPages && i === 0) {
				firstEntry = entry;
			}
			this.blacklistRemove(ctxKey, eipKey);
			batch.entries.push({ ctxKey, eipKey, blockId: entries[i].blockId });
			if (shareSse && typeof ctxKey === 'number') {
				const altCtxKey = ctxKey + sseDelta;
				let altMap = this.blocksByCtx.get(altCtxKey);
				if (!altMap) {
					altMap = new Map();
					this.blocksByCtx.set(altCtxKey, altMap);
				}
				// Never replace an active SSE-enabled block when mirroring from CR0.TS=1 to CR0.TS=0.
				if (!this.resolveActiveEntry(altMap.get(eipKey))) {
					this.insertEntryIntoCtx(altMap, eipKey, { batch, blockId: entries[i].blockId });
					this.blacklistRemove(altCtxKey, eipKey);
					batch.entries.push({ ctxKey: altCtxKey, eipKey, blockId: entries[i].blockId });
				}
			}
		}
		for (let i = 0; i < pages.length; i++) {
			const phys = pages[i];
			let set = this.pageToBatches.get(phys);
			if (!set) {
				set = new Set();
				this.pageToBatches.set(phys, set);
			}
			set.add(batch);
		}

		this.stats.compiledBatches++;
		this.stats.compiledBlocks += entries.length;
		return firstEntry;
	}

	private blacklistKey(ctxKey: CtxKey, eipKey: number): void {
		if (this.blacklistSize >= MAX_BLACKLIST) {
			this.blacklist.clear();
			this.blacklistSize = 0;
		}
		let set = this.blacklist.get(ctxKey);
		if (!set) {
			set = new Set();
			this.blacklist.set(ctxKey, set);
		}
		if (!set.has(eipKey)) {
			set.add(eipKey);
			this.blacklistSize++;
		}
	}

	private registerPendingJob(job: PendingCompile): void {
		const is32 = (job.modeFlags & MODE_IS32) !== 0;
		let regSeed = false;
		for (let i = 0; i < job.entries.length; i++) {
			const eipKey = is32 ? (job.entries[i].eip >>> 0) : (job.entries[i].eip & 0xffff);
			const ctxKey = this.makeCtxKey(job.modeFlags, job.cr3, job.csBase, eipKey);
			let map = this.pendingByCtx.get(ctxKey);
			if (!map) {
				map = new Map();
				this.pendingByCtx.set(ctxKey, map);
			}
			map.set(eipKey, job);
			if (ctxKey === job.ctxKey && eipKey === job.eipKey) regSeed = true;
		}
		if (!regSeed) {
			let map = this.pendingByCtx.get(job.ctxKey);
			if (!map) {
				map = new Map();
				this.pendingByCtx.set(job.ctxKey, map);
			}
			map.set(job.eipKey, job);
		}
	}

	private unregisterPendingJob(job: PendingCompile): void {
		const is32 = (job.modeFlags & MODE_IS32) !== 0;
		for (let i = 0; i < job.entries.length; i++) {
			const eipKey = is32 ? (job.entries[i].eip >>> 0) : (job.entries[i].eip & 0xffff);
			const ctxKey = this.makeCtxKey(job.modeFlags, job.cr3, job.csBase, eipKey);
			const map = this.pendingByCtx.get(ctxKey);
			if (map && map.get(eipKey) === job) {
				map.delete(eipKey);
				if (map.size === 0) this.pendingByCtx.delete(ctxKey);
			}
		}
		const seedMap = this.pendingByCtx.get(job.ctxKey);
		if (seedMap && seedMap.get(job.eipKey) === job) {
			seedMap.delete(job.eipKey);
			if (seedMap.size === 0) this.pendingByCtx.delete(job.ctxKey);
		}
	}

	// Tracks live hits against queued async jobs and synchronously promotes starved hot jobs
	// (at most MAX_SYNC_PROMOTES_PER_SLICE per runMs slice) so cold bursts do not stall hot loops.
	private bumpPendingHitAndMaybePromote(ctxKey: CtxKey, eipKey: number): BlockEntry | null {
		const job = this.pendingByCtx.get(ctxKey)?.get(eipKey);
		if (!job || job.cancelled || job.generation !== this.generation || this.disposed) return null;
		job.hits++;
		if (
			job.hits < PENDING_SYNC_PROMOTE_HITS ||
			this.syncCompilesThisSlice >= MAX_SYNC_PROMOTES_PER_SLICE ||
			job.bytes.length > MAX_SYNC_PROMOTE_BYTES
		) {
			return null;
		}
		const idx = this.pendingQueue.indexOf(job);
		if (idx < 0) return null;
		this.pendingQueue.splice(idx, 1);
		this.unregisterPendingJob(job);
		this.deleteInFlightJob(job);
		const existing = this.resolveActiveEntry(this.blocksByCtx.get(ctxKey)?.get(eipKey));
		if (existing) return existing;
		this.syncCompilesThisSlice++;
		try {
			const mod = new WebAssembly.Module(job.bytes as BufferSource);
			this.installBatch(mod, job.entries, job.pages, job.modeFlags, job.cr3, job.csBase, job.batchFlags);
			return this.resolveActiveEntry(this.blocksByCtx.get(ctxKey)?.get(eipKey));
		} catch {
			this.stats.compileErrors++;
			this.blacklistKey(job.ctxKey, job.eipKey);
			return null;
		}
	}

	private drainPendingQueue(): void {
		while (this.inFlightJobs.size < MAX_ASYNC_IN_FLIGHT && this.pendingQueue.length > 0) {
			// Prefer the queued job with the most live hits; break ties LIFO so recent hot loops beat stale boot jobs.
			let bestIdx = this.pendingQueue.length - 1;
			let bestHits = this.pendingQueue[bestIdx].hits;
			for (let i = this.pendingQueue.length - 2; i >= 0; i--) {
				const hits = this.pendingQueue[i].hits;
				if (hits > bestHits) {
					bestHits = hits;
					bestIdx = i;
				}
			}
			const [job] = this.pendingQueue.splice(bestIdx, 1);
			this.unregisterPendingJob(job);
			if (job.cancelled || job.generation !== this.generation || this.disposed) {
				if (job.generation === this.generation) this.deleteInFlightJob(job);
				continue;
			}
			if (this.resolveActiveEntry(this.blocksByCtx.get(job.ctxKey)?.get(job.eipKey)) !== null) {
				this.deleteInFlightJob(job);
				continue;
			}
			this.launchAsyncCompile(job);
		}
	}

	private launchAsyncCompile(job: PendingCompile): void {
		this.inFlightJobs.add(job);
		WebAssembly.compile(job.bytes as BufferSource).then(
			(mod) => {
				this.inFlightJobs.delete(job);
				if (job.generation === this.generation) this.deleteInFlightJob(job);
				if (!this.disposed && !job.cancelled && job.generation === this.generation) {
					try {
						this.installBatch(mod, job.entries, job.pages, job.modeFlags, job.cr3, job.csBase, job.batchFlags);
					} catch {
						this.stats.compileErrors++;
						this.blacklistKey(job.ctxKey, job.eipKey);
					}
				}
				this.drainPendingQueue();
			},
			() => {
				this.inFlightJobs.delete(job);
				if (job.generation === this.generation) this.deleteInFlightJob(job);
				if (!this.disposed && job.generation === this.generation) {
					this.stats.compileErrors++;
					this.blacklistKey(job.ctxKey, job.eipKey);
				}
				this.drainPendingQueue();
			}
		);
	}

	private canQueueCompile(): boolean {
		if (typeof WebAssembly.compile !== 'function' || this.batches.size === 0) {
			return true;
		}
		return (
			this.syncCompilesThisSlice < MAX_SYNC_COMPILES_PER_SLICE ||
			this.inFlightJobs.size < MAX_ASYNC_IN_FLIGHT ||
			this.pendingQueue.length < MAX_PENDING_QUEUE
		);
	}

	// Iteratively close hot cross-batch loops into one super-batch so FN_LOOKUP_BID dispatches
	// indirect transfers inside WASM without JS EXIT_CHAIN round-trips. Capped at 12 async
	// compiles and 128 seeds per context; skips targets already inside the active super-batch.
	private recordCrossBatchChain(
		ctxKey: CtxKey,
		modeFlags: number,
		cr3: number,
		csBase: number,
		dstEip: number
	): boolean {
		if (!this.scratchPtr || !this.skipPtr || !this.x.vibe_jit_compile_batch) return false;
		const fuseKey = this.sseGroupKey(modeFlags, ctxKey);
		const used = this.fuseCount.get(fuseKey) ?? 0;
		if (used >= 12 || this.fuseInFlight.has(fuseKey)) return false;
		let map = this.fuseHotTargets.get(fuseKey);
		if (!map) {
			map = new Map();
			this.fuseHotTargets.set(fuseKey, map);
		}
		if (map.has(dstEip) || map.size < 128) {
			map.set(dstEip, (map.get(dstEip) ?? 0) + 1);
		}
		const total = (this.fuseTotalBounces.get(fuseKey) ?? 0) + 1;
		const threshold = 2000 * (used + 1);
		if (total < threshold || map.size < 2) {
			this.fuseTotalBounces.set(fuseKey, total);
			return false;
		}
		this.fuseTotalBounces.set(fuseKey, 0);
		// Guard against rare timer/IRQ bounces (~1 per 10k+ JIT insns) evicting a converged
		// 128-block super-batch; require >= 1 cross-batch bounce per 1024 JIT insns.
		const curJit = this.stats.jitInsns;
		const prevJit = this.fuseLastJitInsns.get(fuseKey) ?? 0;
		this.fuseLastJitInsns.set(fuseKey, curJit);
		const superIdNow = this.fuseSuperBatchId.get(fuseKey) ?? -1;
		if (superIdNow !== -1 && (curJit - prevJit) > total * 1024) {
			map.clear();
			return false;
		}
		const minCount = Math.max(4, Math.floor(total * 0.005));
		const hot = [...map.entries()].filter(([, c]) => c >= minCount).sort((a, b) => b[1] - a[1]);
		map.clear();
		if (hot.length === 0) return false;
		let seedSet = this.fuseSeedSet.get(fuseKey);
		if (!seedSet) {
			seedSet = new Set();
			this.fuseSeedSet.set(fuseKey, seedSet);
		}
		const before = seedSet.size;
		const superId = this.fuseSuperBatchId.get(fuseKey) ?? -1;
		const ctxMap = this.blocksByCtx.get(ctxKey);
		for (const [k] of hot) {
			if (seedSet.size >= 128) break;
			if (superId !== -1 && ctxMap?.get(k)?.batch.id === superId) continue;
			seedSet.add(k >>> 0);
		}
		if (seedSet.size === before || seedSet.size < 2) return false;
		this.fuseCount.set(fuseKey, used + 1);
		const seeds = [...seedSet];
		const mem32 = this.u32();
		const sOff = this.skipPtr >>> 2;
		const outLenOff = (this.scratchPtr >>> 2) + 1;
		for (let i = 0; i < seeds.length; i++) mem32[sOff + i] = seeds[i];
		mem32[outLenOff] = 0;
		// Use pure hot-set packing (COMPILE_FLAG_NO_BFS) once seed count reaches 64.
		const wasmPtr = (seeds.length >= 64 && this.x.vibe_jit_compile_batch_dedup
			? this.x.vibe_jit_compile_batch_dedup(this.h, this.skipPtr, seeds.length, 0, 0x80000000, this.scratchPtr + 4)
			: this.x.vibe_jit_compile_batch(this.h, this.skipPtr, seeds.length, this.scratchPtr + 4)) >>> 0;
		const wasmLen = this.u32()[outLenOff] >>> 0;
		if (!wasmPtr || !wasmLen) return false;
		const bytes = new Uint8Array(this.x.memory.buffer, wasmPtr, wasmLen).slice();
		this.x.vibe_free(wasmPtr, wasmLen);
		const batchFlags = this.hasBatchFlags ? (this.x.vibe_jit_last_batch_flags!(this.h) >>> 0) : BATCH_FLAG_USES_SSE;
		const meta = this.readMetaSnapshot();
		if (!meta || meta.entries.length < 2) return false;
		if (typeof WebAssembly.compile === 'function') {
			const job: PendingCompile = {
				ctxKey,
				eipKey: dstEip >>> 0,
				bytes,
				entries: meta.entries,
				pages: meta.pages,
				modeFlags,
				cr3,
				csBase,
				batchFlags,
				generation: this.generation,
				cancelled: false,
				hits: 0,
			};
			this.inFlightJobs.add(job);
			this.fuseInFlight.add(fuseKey);
			WebAssembly.compile(bytes as BufferSource).then(
				(mod) => {
					this.inFlightJobs.delete(job);
					this.fuseInFlight.delete(fuseKey);
					if (this.disposed || job.cancelled || job.generation !== this.generation) return;
					try {
						const prevBatches = this.stats.compiledBatches;
						const first = this.installBatch(mod, job.entries, job.pages, job.modeFlags, job.cr3, job.csBase, job.batchFlags);
						if (fuseKey === ctxKey || (job.batchFlags & BATCH_FLAG_USES_SSE) === 0) {
							if (first) {
								this.fuseSuperBatchId.set(fuseKey, first.batch.id);
							} else if (this.stats.compiledBatches > prevBatches) {
								this.fuseSuperBatchId.set(fuseKey, this.nextBatchId - 1);
							}
						}
					} catch {
						this.stats.compileErrors++;
					}
				},
				() => {
					this.inFlightJobs.delete(job);
					this.fuseInFlight.delete(fuseKey);
					if (!this.disposed && job.generation === this.generation) this.stats.compileErrors++;
				}
			);
			return false;
		}
		try {
			const mod = new WebAssembly.Module(bytes);
			const prevBatches = this.stats.compiledBatches;
			const first = this.installBatch(mod, meta.entries, meta.pages, modeFlags, cr3, csBase, batchFlags);
			if (fuseKey === ctxKey || (batchFlags & BATCH_FLAG_USES_SSE) === 0) {
				if (first) {
					this.fuseSuperBatchId.set(fuseKey, first.batch.id);
				} else if (this.stats.compiledBatches > prevBatches) {
					this.fuseSuperBatchId.set(fuseKey, this.nextBatchId - 1);
				}
			}
			return !!first;
		} catch {
			this.stats.compileErrors++;
			return false;
		}
	}

	private compileFromSeed(
		eip: number,
		modeFlags: number,
		cr3: number,
		csBase: number,
		ctxKey: CtxKey,
		eipKey: number
	): BlockEntry | null {
		if (!this.scratchPtr) return null;
		const peerKey = this.ssePeerKey(modeFlags, ctxKey);
		if (this.isInFlight(ctxKey, eipKey) || (peerKey !== ctxKey && this.isInFlight(peerKey, eipKey))) return null;
		if (!this.canQueueCompile()) {
			return null;
		}

		const mem32 = this.u32();
		const seedOff = this.scratchPtr >>> 2;
		const outLenOff = seedOff + 1;
		mem32[seedOff] = eip >>> 0;
		mem32[outLenOff] = 0;

		let wasmPtr = 0;
		const ctxBlocks = this.blocksByCtx.get(ctxKey);
		// Skip cross-batch BFS dedup on single-context small loops (e.g. win95: ~900 blocks) so
		// tight loops pack into fewer modules (155 -> 290 eff MIPS). Multi-context WinCE guests
		// (e.g. wince211: 3 contexts at 166..337 live blocks each, 4,702+ compiled blocks) never
		// reach 1,024 per ctxKey, so also enable dedup once >= 2 contexts exist and total >= 1,024.
		if (this.x.vibe_jit_compile_batch_dedup && this.skipPtr && ((ctxBlocks?.size ?? 0) >= 1024 || (this.blocksByCtx.size >= 2 && this.stats.compiledBlocks >= 1024))) {
			const skipOff = this.skipPtr >>> 2;
			const seedU = eip >>> 0;
			const seedPage = seedU & ~0xfff;
			// Multi-context WinCE kernels branch across >16 KiB into shared helper stubs;
			// widen the dedup window to 128 KiB once >= 2 contexts exist and keep win95 at 16 KiB.
			const win = this.blocksByCtx.size >= 2 ? 0x20000 : 0x4000;
			const lo = seedU > win ? seedU - win : 0;
			const hi = seedU <= 0xffffffff - win ? seedU + win : 0xffffffff;
			let skipCount = 0;
			const fillFrom = (iter: Iterable<number> | undefined, samePageOnly: boolean) => {
				if (!iter || skipCount >= 512) return;
				for (const k of iter) {
					if (skipCount >= 512) break;
					if (k === seedU || k < lo || k > hi) continue;
					if (samePageOnly && (k & ~0xfff) !== seedPage) continue;
					if (!samePageOnly && (k & ~0xfff) === seedPage) continue;
					mem32[skipOff + skipCount++] = k >>> 0;
				}
			};
			const fillActive = (map: Map<number, BlockEntry> | undefined, samePageOnly: boolean) => {
				if (!map || skipCount >= 512) return;
				for (const [k, ent] of map) {
					if (skipCount >= 512) break;
					if (k === seedU || k < lo || k > hi) continue;
					if (samePageOnly && (k & ~0xfff) !== seedPage) continue;
					if (!samePageOnly && (k & ~0xfff) === seedPage) continue;
					if (!this.resolveActiveEntry(ent)) continue;
					mem32[skipOff + skipCount++] = k >>> 0;
				}
			};
			const ctxInFlight = this.inFlight.get(ctxKey);
			// Prioritize in-flight EIPs so queued async batches are not re-emitted under the 512-entry cap.
			fillFrom(ctxInFlight?.keys(), true);
			fillActive(ctxBlocks, true);
			fillFrom(ctxInFlight?.keys(), false);
			fillActive(ctxBlocks, false);
			wasmPtr = this.x.vibe_jit_compile_batch_dedup(this.h, this.scratchPtr, 1, this.skipPtr, skipCount, this.scratchPtr + 4) >>> 0;
		} else {
			wasmPtr = this.x.vibe_jit_compile_batch!(this.h, this.scratchPtr, 1, this.scratchPtr + 4) >>> 0;
		}
		const wasmLen = this.u32()[outLenOff] >>> 0;
		if (!wasmPtr || !wasmLen || wasmLen === 0xffff_ffff) {
			if (wasmLen === 0xffff_ffff) {
				this.markThrashSeed(ctxKey, eipKey);
			}
			this.blacklistKey(ctxKey, eipKey);
			return null;
		}

		const bytes = new Uint8Array(this.x.memory.buffer, wasmPtr, wasmLen).slice();
		this.x.vibe_free(wasmPtr, wasmLen);
		if (this.parkedPagesByCr3.has(cr3 >>> 0)) {
			// record_code_va_page may have just queued an unpark (pa | 2) for a live page.
			this.drainRemappedPages(cr3);
		}

		const batchFlags = this.hasBatchFlags ? (this.x.vibe_jit_last_batch_flags!(this.h) >>> 0) : BATCH_FLAG_USES_SSE;
		const meta = this.readMetaSnapshot();
		if (!meta) return null;

		const useAsync =
			typeof WebAssembly.compile === 'function' &&
			this.batches.size > 0 &&
			!(bytes.length <= MAX_SYNC_COMPILE_BYTES && this.syncCompilesThisSlice < MAX_SYNC_COMPILES_PER_SLICE);
		if (useAsync) {
			if (this.inFlightJobs.size >= MAX_ASYNC_IN_FLIGHT && this.pendingQueue.length >= MAX_PENDING_QUEUE) {
				// Consume a sync slot so oversized modules do not re-emit endlessly while the async queue is full.
				this.syncCompilesThisSlice++;
				return null;
			}
			const job: PendingCompile = {
				ctxKey,
				eipKey,
				bytes,
				entries: meta.entries,
				pages: meta.pages,
				modeFlags,
				cr3,
				csBase,
				batchFlags,
				generation: this.generation,
				cancelled: false,
				hits: 0,
			};
			this.addInFlightJob(job);
			if (this.inFlightJobs.size < MAX_ASYNC_IN_FLIGHT) {
				this.launchAsyncCompile(job);
			} else {
				this.registerPendingJob(job);
				this.pendingQueue.push(job);
			}
			return null;
		}

		try {
			this.syncCompilesThisSlice++;
			const mod = new WebAssembly.Module(bytes);
			return this.installBatch(mod, meta.entries, meta.pages, modeFlags, cr3, csBase, batchFlags);
		} catch {
			this.stats.compileErrors++;
			this.blacklistKey(ctxKey, eipKey);
			return null;
		}
	}

	/**
	 * Executes up to `maxInsns` or `budgetMs` using compiled WASM blocks with seamless fallback
	 * to `vibe_run_ms` for unsupported instructions, MMIO, page faults, and HLT states.
	 */
	runMs(maxInsns: number, budgetMs: number): number {
		if (!this.supported || !this.enabled || maxInsns <= 0 || budgetMs <= 0) {
			const n = this.x.vibe_run_ms(this.h, maxInsns, budgetMs) >>> 0;
			this.stats.interpInsns += n;
			return n;
		}

		let now = performance.now();
		const deadline = now + budgetMs;
		let total = 0;
		let compiles = 0;
		this.syncCompilesThisSlice = 0;

		while (total < maxInsns) {
			const remMs = deadline - now;
			if (remMs <= 0) break;
			if (this.x.vibe_is_halted(this.h)) {
				const n = this.x.vibe_run_ms(this.h, Math.min(maxInsns - total, 16), remMs) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (this.x.vibe_is_halted(this.h)) break;
				now = performance.now();
				continue;
			}

			const syncRc = this.x.vibe_jit_sync_in!(this.h);
			if (syncRc === 0) {
				this.consecutiveSyncRejects++;
				// Keep brief protected-mode transitions (1..3 rejects) at 1024 insns; ramp sustained
				// real-mode rejects (win101/win203/win30/DOS) to INTERP_REALMODE_INSNS (8192).
				const step = this.consecutiveSyncRejects >= 4 ? INTERP_REALMODE_INSNS : INTERP_SYNC_REJECT_INSNS;
				const n = this.x.vibe_run_ms(this.h, Math.min(maxInsns - total, step), remMs) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (n === 0) break;
				now = performance.now();
				continue;
			}
			this.consecutiveSyncRejects = 0;

			const sBase = this.statePtr >>> 2;
			let view = this.u32();
			// Drain physical code pages dirtied by vibe-cpu interpreter or DMA writes before running cached blocks.
			if (view[sBase + ST_CODE_EPOCH_IDX] !== 0 && this.x.vibe_jit_take_dirty_pages && this.scratchPtr) {
				const outPtr = this.scratchPtr + 16;
				const outOff = outPtr >>> 2;
				while (true) {
					const cnt = this.x.vibe_jit_take_dirty_pages(this.h, outPtr, 64) >>> 0;
					if (cnt === 0) break;
					view = this.u32();
					for (let i = 0; i < cnt; i++) {
						this.invalidatePhysPage(view[outOff + i] >>> 0);
					}
					if (cnt < 64) break;
				}
				view = this.u32();
			}
			let eip = view[sBase + ST_EIP_IDX] >>> 0;
			const modeFlags = view[sBase + ST_MODE_FLAGS_IDX] >>> 0;
			const cr3 = view[sBase + ST_CR3_IDX] >>> 0;
			const csBase = view[sBase + ST_CS_BASE_IDX] >>> 0;
			if (syncRc === 2) {
				this.drainRemappedPages(cr3);
				view = this.u32();
			}

			const ctxKey = this.makeCtxKey(modeFlags, cr3, csBase, eip);
			let ctxMap = this.blocksByCtx.get(ctxKey);
			const inMissCooldown = this.consumeMissCooldown(ctxKey, eip);
			let entry = inMissCooldown ? null : this.resolveActiveEntry(ctxMap?.get(eip));

			const isPm16 = (modeFlags & MODE_PM16) !== 0;
			const isReal16 = (modeFlags & (MODE_IS32 | MODE_PM16 | MODE_V86 | MODE_PAGING)) === 0;
			const hotThreshold = isPm16 ? HOT_THRESHOLD_PM16 : isReal16 ? HOT_THRESHOLD_REAL16 : HOT_THRESHOLD;
			if (!entry && !inMissCooldown) {
				if (this.isInFlight(ctxKey, eip)) {
					entry = this.bumpPendingHitAndMaybePromote(ctxKey, eip);
					if (entry) ctxMap = this.blocksByCtx.get(ctxKey);
				} else if (compiles < MAX_COMPILES_PER_SLICE && this.canQueueCompile() && !this.isBlacklisted(ctxKey, eip)) {
					const altKey = this.sseGroupKey(modeFlags, ctxKey);
					const peerKey = this.ssePeerKey(modeFlags, ctxKey);
					if ((peerKey === ctxKey || !this.isInFlight(peerKey, eip)) && this.bumpHotCount(altKey, eip, hotThreshold)) {
						compiles++;
						entry = this.compileFromSeed(eip, modeFlags, cr3, csBase, ctxKey, eip);
						if (entry) ctxMap = this.blocksByCtx.get(ctxKey);
					}
				}
			}

			if (!entry) {
				const isThrashOrBl = this.isThrashSeed(ctxKey, eip) || this.isBlacklisted(ctxKey, eip);
				const isWarmup = !isThrashOrBl && !inMissCooldown && this.canQueueCompile();
				const warmupStep = isPm16 ? INTERP_WARMUP_PM16_INSNS : INTERP_WARMUP_INSNS;
				const thrashStep = isReal16 ? INTERP_REAL16_THRASH_INSNS : INTERP_THRASH_SEED_INSNS;
				const step = isThrashOrBl
					? thrashStep
					: inMissCooldown
						? INTERP_WARMUP_PM16_INSNS
						: this.isInFlight(ctxKey, eip)
							? INTERP_THRASH_SEED_INSNS
							: warmupStep;
				const runWarmup = isWarmup && this.hasRunAligned ? this.x.vibe_run_ms_aligned! : this.x.vibe_run_ms;
				const n = runWarmup(this.h, Math.min(maxInsns - total, step), Math.min(remMs, 2)) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (n === 0) break;
				now = performance.now();
				continue;
			}

			// Tight JS chaining loop across compiled batches with zero sync_in/sync_out overhead.
			let curBlockEip = eip;
			let sliceExecuted = 0;
			let lastReason = EXIT_BUDGET;
			let tlbMissTripped = false;
			const chunkCap = Math.min(maxInsns - total, JIT_CHUNK_INSNS);
			while (entry && sliceExecuted < chunkCap) {
				if (sliceExecuted > 0 && performance.now() >= deadline) break;
				entry.batch.lastUsed = ++this.useClock;
				const runBudget = Math.min(chunkCap - sliceExecuted, JIT_RUN_BUDGET);
				const ran = entry.batch.run(entry.blockId, runBudget) >>> 0;
				view = this.u32();
				const reason = view[sBase + ST_EXIT_REASON_IDX] >>> 0;
				lastReason = reason;
				eip = view[sBase + ST_EIP_IDX] >>> 0;
				sliceExecuted += ran;

				if (reason === EXIT_CHAIN) {
					// modeFlags, cr3, and csBase are invariant inside the chain loop, so reuse ctxMap.
					const next = this.resolveActiveEntry(ctxMap?.get(eip));
					if (next) {
						this.stats.chains++;
						const fuseKey = this.sseGroupKey(modeFlags, ctxKey);
						if (entry.batch.id !== next.batch.id && (this.fuseCount.get(fuseKey) ?? 0) < 12) {
							// When a non-super batch chains into the super-batch (e.g. post-HLT 0x8022b2fa on
							// wince800), record the caller block so it fuses into the super-batch instead of bouncing.
							const fuseEip = next.batch.id === (this.fuseSuperBatchId.get(fuseKey) ?? -1) ? curBlockEip : eip;
							if (this.recordCrossBatchChain(ctxKey, modeFlags, cr3, csBase, fuseEip)) {
								ctxMap = this.blocksByCtx.get(ctxKey);
								curBlockEip = eip;
								entry = this.resolveActiveEntry(ctxMap?.get(eip)) ?? next;
								continue;
							}
						}
						curBlockEip = eip;
						entry = next;
						continue;
					}
					if (this.isInFlight(ctxKey, eip)) {
						const promoted = this.bumpPendingHitAndMaybePromote(ctxKey, eip);
						if (promoted) {
							ctxMap = this.blocksByCtx.get(ctxKey);
							this.stats.chains++;
							curBlockEip = eip;
							entry = promoted;
							continue;
						}
					} else if (compiles < MAX_COMPILES_PER_SLICE && this.canQueueCompile() && !this.isBlacklisted(ctxKey, eip)) {
						const altKey = this.sseGroupKey(modeFlags, ctxKey);
						const peerKey = this.ssePeerKey(modeFlags, ctxKey);
						if ((peerKey === ctxKey || !this.isInFlight(peerKey, eip)) && this.bumpHotCount(altKey, eip, hotThreshold)) {
							compiles++;
							const compiled = this.compileFromSeed(eip, modeFlags, cr3, csBase, ctxKey, eip);
							if (compiled) {
								ctxMap = this.blocksByCtx.get(ctxKey);
								this.stats.chains++;
								curBlockEip = eip;
								entry = compiled;
								continue;
							}
						}
					}
					break;
				} else if (reason === EXIT_BUDGET) {
					// Always sync back to vibe-cpu on EXIT_BUDGET (including state-changing io_out exits)
					// so pending IRQs and timer ticks are delivered promptly instead of chaining.
					break;
				} else if (reason === EXIT_SMC) {
					// Let the interpreter perform the write and let vibe_jit_take_dirty_pages verify
					// whether compiled code bytes actually changed before evicting mixed code+data pages.
					if (isReal16 && sliceExecuted < REAL16_LOW_YIELD_INSNS) {
						if (this.recordReal16LowYieldTrap(ctxKey, curBlockEip)) {
							this.dropReal16LowYieldEntry(ctxKey, curBlockEip, entry.batch);
						}
					}
					if (!this.x.vibe_jit_take_dirty_pages) {
						const phys = view[sBase + ST_MISS_VA_IDX] >>> 0;
						this.invalidatePhysPage(phys);
					}
					break;
				} else if (reason === EXIT_TLB_MISS_R || reason === EXIT_TLB_MISS_W) {
					this.stats.bails++;
					// Track only the exiting EIP so an MMIO/VGA-planar instruction inside a batch
					// (e.g. wince211 0x10f1b8b) does not exile hot syscall/blit entry EIPs (0x8020d28f)
					// to 64x8192-insn interpreter cooldown.
					if (this.recordTlbMissExit(ctxKey, eip)) {
						tlbMissTripped = true;
					}
					break;
				} else if (reason === EXIT_BAIL) {
					this.stats.bails++;
					if (isReal16 && sliceExecuted < REAL16_LOW_YIELD_INSNS) {
						if (this.recordReal16LowYieldTrap(ctxKey, curBlockEip)) {
							this.dropReal16LowYieldEntry(ctxKey, curBlockEip, entry.batch);
						}
					}
					// Do not poison caller entryEip or trigger 64x2048-insn interp cooldown on EXIT_BAIL:
					// hot VMM/kernel bail sites are single-instruction transitions, not MMIO loops.
					break;
				} else {
					break;
				}
			}

			if (this.pendingTlbFlushCr3 !== -1) {
				const flushedCr3 = this.pendingTlbFlushCr3;
				this.pendingTlbFlushCr3 = -1;
				this.drainRemappedPages(flushedCr3);
				view = this.u32();
			}

			// Commit exact executed instruction count back to vibe-core.wasm
			view[sBase + ST_EXECUTED_IDX] = sliceExecuted >>> 0;
			this.x.vibe_jit_sync_out!(this.h);
			total += sliceExecuted;
			this.stats.jitInsns += sliceExecuted;

			now = performance.now();
			// If we exited on a bail/miss/SMC, step in the interpreter. When a repeated TLB miss
			// trips cooldown (MMIO/unmapped page), step a full INTERP_BAIL_INSNS batch to skip thrashing.
			if (lastReason === EXIT_BAIL || lastReason === EXIT_TLB_MISS_R || lastReason === EXIT_TLB_MISS_W || lastReason === EXIT_SMC) {
				const remAfter = deadline - now;
				if (total >= maxInsns) break;
				// Always step at least 1 instruction even after budget overrun so SMC writes,
				// bail sites, board timers, and pending IRQs never starve under slow JIT chunks.
				const bailStep = tlbMissTripped && lastReason !== EXIT_BAIL ? INTERP_BAIL_INSNS : INTERP_SINGLE_BAIL_INSNS;
				const stepCap = remAfter > 0 ? Math.min(maxInsns - total, bailStep) : 1;
				const stepBudget = remAfter > 0 ? Math.min(remAfter, 2) : 0.25;
				const n = this.x.vibe_run_ms(this.h, stepCap, stepBudget) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				now = performance.now();
				if (remAfter <= 0) break;
			} else if (sliceExecuted === 0) {
				// Safety against zero-progress loop
				const n = this.x.vibe_run_ms(this.h, Math.min(maxInsns - total, INTERP_BAIL_INSNS), Math.min(remMs, 2)) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (n === 0) break;
				now = performance.now();
			} else {
				// Step 1 instruction in vibe-cpu after EXIT_BUDGET or EXIT_CHAIN exits even when
				// remAfter <= 0 so board timers (PIT/RTC/APIC) and IRQs never starve in pure-JIT loops.
				const remAfter = deadline - now;
				if (total >= maxInsns) break;
				const stepBudget = remAfter > 0 ? Math.min(remAfter, 0.5) : 0.25;
				const n = this.x.vibe_run_ms(this.h, 1, stepBudget) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				now = performance.now();
				if (remAfter <= 0) break;
			}
		}

		return total;
	}
}
