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
	vibe_is_halted(h: number): number;
	vibe_jit_state_ptr?(h: number): number;
	vibe_jit_sync_in?(h: number): number;
	vibe_jit_sync_out?(h: number): void;
	vibe_jit_fill_tlb?(h: number, va: number, isWrite: number): number;
	vibe_jit_io_in?(h: number, port: number, width: number): number;
	vibe_jit_io_out?(h: number, port: number, val: number, width: number): number;
	vibe_jit_compile_batch?(h: number, seedsPtr: number, seedCount: number, outLenPtr: number): number;
	vibe_jit_meta_ptr?(h: number): number;
	vibe_jit_meta_len?(h: number): number;
	vibe_jit_flush_code?(h: number): void;
	vibe_jit_invalidate_page?(h: number, physPage: number): void;
}

interface CompiledBatch {
	id: number;
	run: (entryId: number, maxInsns: number) => number;
	entries: Array<{ ctxKey: number; eipKey: number }>;
	pages: number[];
	cr3: number;
	lastUsed: number;
}

interface BlockEntry {
	batch: CompiledBatch;
	blockId: number;
}

interface PendingCompile {
	ctxKey: number;
	eipKey: number;
	bytes: Uint8Array;
	entries: Array<{ eip: number; blockId: number }>;
	pages: number[];
	modeFlags: number;
	cr3: number;
	csBase: number;
	generation: number;
	cancelled: boolean;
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

const HOT_THRESHOLD = 4;
const MAX_COMPILES_PER_SLICE = 24;
const MAX_CACHED_BATCHES = 4096;
const MAX_ASYNC_IN_FLIGHT = 12;
const MAX_SYNC_COMPILES_PER_SLICE = 2;
const MAX_SYNC_COMPILE_BYTES = 16_384;
const MAX_PENDING_QUEUE = 128;
const MAX_BLACKLIST = 8192;
const MAX_HOT_COUNTS = 16384;
const MAX_MISS_COUNTS = 4096;
const TLB_MISS_COOLDOWN_THRESHOLD = 4;
const TLB_MISS_COOLDOWN_STEPS = 64;
const JIT_CHUNK_INSNS = 131_072;
const JIT_RUN_BUDGET = 65_536;
const INTERP_BAIL_INSNS = 2048;
const INTERP_WARMUP_INSNS = 512;
const INTERP_SINGLE_BAIL_INSNS = 1;
const INTERP_SYNC_REJECT_INSNS = 8_192;

export class VibeWasmJitHost {
	private readonly x: JitCoreExports;
	private readonly h: number;
	private readonly supported: boolean;
	private statePtr = 0;
	private scratchPtr = 0;
	private nextBatchId = 1;
	private blocksByCtx = new Map<number, Map<number, BlockEntry>>();
	private hotCounts = new Map<number, Map<number, number>>();
	private hotCountSize = 0;
	private missCounts = new Map<number, Map<number, number>>();
	private missCountSize = 0;
	private missCooldown = new Map<number, Map<number, number>>();
	private missCooldownSize = 0;
	private blacklist = new Map<number, Set<number>>();
	private blacklistSize = 0;
	private pageToBatches = new Map<number, Set<CompiledBatch>>();
	private batches = new Map<number, CompiledBatch>();
	private useClock = 0;
	private inFlight = new Map<number, Set<number>>();
	private inFlightJobs = new Set<PendingCompile>();
	private pendingQueue: PendingCompile[] = [];
	private generation = 0;
	private disposed = false;
	private cachedBuf: ArrayBufferLike | null = null;
	private cachedU32: Uint32Array | null = null;
	private readonly tlbMissFn: (va: number, isWrite: number) => number;
	private readonly ioInFn: (port: number, width: number) => number;
	private readonly ioOutFn: (port: number, val: number, width: number) => number;
	private enabled = true;
	private consecutiveSyncRejects = 0;
	private syncCompilesThisSlice = 0;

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
		this.stats.enabled = this.supported && this.enabled;
		if (this.supported) {
			this.statePtr = x.vibe_jit_state_ptr!(h) >>> 0;
			this.scratchPtr = x.vibe_alloc(16) >>> 0;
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
			this.x.vibe_free(this.scratchPtr, 16);
			this.scratchPtr = 0;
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
		this.blocksByCtx.clear();
		this.hotCounts.clear();
		this.hotCountSize = 0;
		this.blacklist.clear();
		this.blacklistSize = 0;
		this.pageToBatches.clear();
		this.batches.clear();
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

	// Collision-free context key covering mode bits (is32, paging, user/CPL3, PAE),
	// full 32-byte-aligned CR3 in PAE mode (bits 5..31), 4 KiB-aligned CR3 in non-PAE paging,
	// and CS paragraph base in 16-bit real mode. Fits within 31 bits (< 2^53 exact integer).
	private makeCtxKey(modeFlags: number, cr3: number, csBase: number): number {
		const is32 = (modeFlags & MODE_IS32) !== 0;
		const paging = (modeFlags & MODE_PAGING) !== 0;
		const user = (modeFlags & MODE_USER) !== 0;
		const pae = (modeFlags & MODE_PAE) !== 0;
		const flags = (is32 ? 1 : 0) | (paging ? 2 : 0) | (user ? 4 : 0) | (pae ? 8 : 0);
		if (is32) {
			if (paging) {
				const base = pae ? (cr3 >>> 5) : (cr3 >>> 12);
				return base * 16 + flags;
			}
			return flags;
		}
		return (csBase >>> 4) * 16 + flags;
	}

	private isBlacklisted(ctxKey: number, eipKey: number): boolean {
		const set = this.blacklist.get(ctxKey);
		return set !== undefined && set.has(eipKey);
	}

	private blacklistRemove(ctxKey: number, eipKey: number): void {
		const set = this.blacklist.get(ctxKey);
		if (set && set.delete(eipKey)) {
			this.blacklistSize--;
			if (set.size === 0) this.blacklist.delete(ctxKey);
		}
	}

	private isInFlight(ctxKey: number, eipKey: number): boolean {
		const set = this.inFlight.get(ctxKey);
		return set !== undefined && set.has(eipKey);
	}

	private addInFlight(ctxKey: number, eipKey: number): void {
		let set = this.inFlight.get(ctxKey);
		if (!set) {
			set = new Set();
			this.inFlight.set(ctxKey, set);
		}
		set.add(eipKey);
	}

	private deleteInFlight(ctxKey: number, eipKey: number): void {
		const set = this.inFlight.get(ctxKey);
		if (set && set.delete(eipKey) && set.size === 0) {
			this.inFlight.delete(ctxKey);
		}
	}

	private recordTlbMissExit(ctxKey: number, eipKey: number): boolean {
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

	private consumeMissCooldown(ctxKey: number, eipKey: number): boolean {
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
	private bumpHotCount(ctxKey: number, eipKey: number): boolean {
		let map = this.hotCounts.get(ctxKey);
		const prev = map ? (map.get(eipKey) ?? 0) : 0;
		const next = prev + 1;
		if (next >= HOT_THRESHOLD) {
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

	private removeBatchReferences(batch: CompiledBatch, skipPhysPage?: number): void {
		for (const ref of batch.entries) {
			const ctxMap = this.blocksByCtx.get(ref.ctxKey);
			if (!ctxMap) continue;
			const cur = ctxMap.get(ref.eipKey);
			if (cur && cur.batch === batch) {
				ctxMap.delete(ref.eipKey);
				if (ctxMap.size === 0) this.blocksByCtx.delete(ref.ctxKey);
			}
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
			for (let j = 0; j < this.pendingQueue.length; j++) {
				const job = this.pendingQueue[j];
				const pages = job.pages;
				for (let i = 0; i < pages.length; i++) {
					if (pages[i] === phys) {
						job.cancelled = true;
						break;
					}
				}
			}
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

	private readMetaSnapshot(): { entries: Array<{ eip: number; blockId: number }>; pages: number[] } | null {
		const metaPtr = this.x.vibe_jit_meta_ptr!(this.h) >>> 0;
		const metaLen = this.x.vibe_jit_meta_len!(this.h) >>> 0;
		if (!metaPtr || metaLen < 2) return null;

		const view = this.u32();
		const mBase = metaPtr >>> 2;
		const entryCount = view[mBase] >>> 0;
		const pageCount = view[mBase + 1] >>> 0;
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
		csBase: number
	): BlockEntry | null {
		const instance = new WebAssembly.Instance(mod, {
			env: {
				memory: this.x.memory,
				tlb_miss: this.tlbMissFn,
				io_in: this.ioInFn,
				io_out: this.ioOutFn,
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
		const ctxKey = this.makeCtxKey(modeFlags, cr3, csBase);
		let ctxMap = this.blocksByCtx.get(ctxKey);
		if (!ctxMap) {
			ctxMap = new Map();
			this.blocksByCtx.set(ctxKey, ctxMap);
		}
		const is32 = (modeFlags & MODE_IS32) !== 0;
		for (let i = 0; i < entries.length; i++) {
			const rawEip = entries[i].eip;
			const eipKey = is32 ? (rawEip >>> 0) : (rawEip & 0xffff);
			const entry: BlockEntry = { batch, blockId: entries[i].blockId };
			ctxMap.set(eipKey, entry);
			this.blacklistRemove(ctxKey, eipKey);
			batch.entries.push({ ctxKey, eipKey });
			if (i === 0) firstEntry = entry;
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

	private blacklistKey(ctxKey: number, eipKey: number): void {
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

	private drainPendingQueue(): void {
		while (this.inFlightJobs.size < MAX_ASYNC_IN_FLIGHT && this.pendingQueue.length > 0) {
			const job = this.pendingQueue.shift()!;
			if (job.cancelled || job.generation !== this.generation || this.disposed) {
				this.deleteInFlight(job.ctxKey, job.eipKey);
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
				this.deleteInFlight(job.ctxKey, job.eipKey);
				if (!this.disposed && !job.cancelled && job.generation === this.generation) {
					try {
						this.installBatch(mod, job.entries, job.pages, job.modeFlags, job.cr3, job.csBase);
					} catch {
						this.stats.compileErrors++;
						this.blacklistKey(job.ctxKey, job.eipKey);
					}
				}
				this.drainPendingQueue();
			},
			() => {
				this.inFlightJobs.delete(job);
				this.deleteInFlight(job.ctxKey, job.eipKey);
				if (!this.disposed && job.generation === this.generation) {
					this.stats.compileErrors++;
					this.blacklistKey(job.ctxKey, job.eipKey);
				}
				this.drainPendingQueue();
			}
		);
	}

	private compileFromSeed(
		eip: number,
		modeFlags: number,
		cr3: number,
		csBase: number,
		ctxKey: number,
		eipKey: number
	): BlockEntry | null {
		if (!this.scratchPtr) return null;
		if (this.isInFlight(ctxKey, eipKey)) return null;

		const mem32 = this.u32();
		const seedOff = this.scratchPtr >>> 2;
		const outLenOff = seedOff + 1;
		mem32[seedOff] = eip >>> 0;
		mem32[outLenOff] = 0;

		const wasmPtr = this.x.vibe_jit_compile_batch!(this.h, this.scratchPtr, 1, this.scratchPtr + 4) >>> 0;
		const wasmLen = this.u32()[outLenOff] >>> 0;
		if (!wasmPtr || !wasmLen) {
			this.blacklistKey(ctxKey, eipKey);
			return null;
		}

		const bytes = new Uint8Array(this.x.memory.buffer, wasmPtr, wasmLen).slice();
		this.x.vibe_free(wasmPtr, wasmLen);

		const meta = this.readMetaSnapshot();
		if (!meta) return null;

		const useAsync =
			typeof WebAssembly.compile === 'function' &&
			this.batches.size > 0 &&
			!(bytes.length <= MAX_SYNC_COMPILE_BYTES && this.syncCompilesThisSlice < MAX_SYNC_COMPILES_PER_SLICE);
		if (useAsync) {
			if (this.inFlightJobs.size >= MAX_ASYNC_IN_FLIGHT && this.pendingQueue.length >= MAX_PENDING_QUEUE) {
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
				generation: this.generation,
				cancelled: false,
			};
			this.addInFlight(ctxKey, eipKey);
			if (this.inFlightJobs.size < MAX_ASYNC_IN_FLIGHT) {
				this.launchAsyncCompile(job);
			} else {
				this.pendingQueue.push(job);
			}
			return null;
		}

		try {
			this.syncCompilesThisSlice++;
			const mod = new WebAssembly.Module(bytes);
			return this.installBatch(mod, meta.entries, meta.pages, modeFlags, cr3, csBase);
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
				const n = this.x.vibe_run_ms(this.h, maxInsns - total, remMs) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (this.x.vibe_is_halted(this.h)) break;
				now = performance.now();
				continue;
			}

			if (this.x.vibe_jit_sync_in!(this.h) === 0) {
				this.consecutiveSyncRejects++;
				const step = this.consecutiveSyncRejects >= 2 ? INTERP_SYNC_REJECT_INSNS : INTERP_BAIL_INSNS;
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
			let eip = view[sBase + ST_EIP_IDX] >>> 0;
			const modeFlags = view[sBase + ST_MODE_FLAGS_IDX] >>> 0;
			// Keep 16-bit real mode on the interpreter: DOS/Win16 guests share 4 KiB pages
			// across code, stack, and DMA buffers, and cached WASM blocks go stale/corrupt.
			if ((modeFlags & MODE_IS32) === 0) {
				this.consecutiveSyncRejects++;
				const step = this.consecutiveSyncRejects >= 2 ? INTERP_SYNC_REJECT_INSNS : INTERP_BAIL_INSNS;
				const n = this.x.vibe_run_ms(this.h, Math.min(maxInsns - total, step), remMs) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (n === 0) break;
				now = performance.now();
				continue;
			}
			const cr3 = view[sBase + ST_CR3_IDX] >>> 0;
			const csBase = view[sBase + ST_CS_BASE_IDX] >>> 0;

			const ctxKey = this.makeCtxKey(modeFlags, cr3, csBase);
			let ctxMap = this.blocksByCtx.get(ctxKey);
			const inMissCooldown = this.consumeMissCooldown(ctxKey, eip);
			let entry = inMissCooldown ? null : (ctxMap?.get(eip) ?? null);

			if (!entry && !inMissCooldown && compiles < MAX_COMPILES_PER_SLICE) {
				if (!this.isBlacklisted(ctxKey, eip) && this.bumpHotCount(ctxKey, eip)) {
					compiles++;
					entry = this.compileFromSeed(eip, modeFlags, cr3, csBase, ctxKey, eip);
					if (entry) ctxMap = this.blocksByCtx.get(ctxKey);
				}
			}

			if (!entry) {
				const step = !inMissCooldown && !this.isBlacklisted(ctxKey, eip) ? INTERP_WARMUP_INSNS : INTERP_BAIL_INSNS;
				const n = this.x.vibe_run_ms(this.h, Math.min(maxInsns - total, step), Math.min(remMs, 2)) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (n === 0) break;
				now = performance.now();
				continue;
			}

			// Tight JS chaining loop across compiled batches with zero sync_in/sync_out overhead.
			const entryEip = eip;
			let sliceExecuted = 0;
			let lastReason = EXIT_BUDGET;
			let tlbMissTripped = false;
			const chunkCap = Math.min(maxInsns - total, JIT_CHUNK_INSNS);
			while (entry && sliceExecuted < chunkCap) {
				entry.batch.lastUsed = ++this.useClock;
				const runBudget = Math.min(chunkCap - sliceExecuted, JIT_RUN_BUDGET);
				const ran = entry.batch.run(entry.blockId, runBudget) >>> 0;
				view = this.u32();
				const reason = view[sBase + ST_EXIT_REASON_IDX] >>> 0;
				lastReason = reason;
				eip = view[sBase + ST_EIP_IDX] >>> 0;
				sliceExecuted += ran;

				if (reason === EXIT_CHAIN) {
					const next = ctxMap?.get(eip);
					if (next) {
						this.stats.chains++;
						entry = next;
						continue;
					}
					if (compiles < MAX_COMPILES_PER_SLICE) {
						if (!this.isBlacklisted(ctxKey, eip) && this.bumpHotCount(ctxKey, eip)) {
							compiles++;
							const compiled = this.compileFromSeed(eip, modeFlags, cr3, csBase, ctxKey, eip);
							if (compiled) {
								ctxMap = this.blocksByCtx.get(ctxKey);
								this.stats.chains++;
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
					const phys = view[sBase + ST_MISS_VA_IDX] >>> 0;
					this.invalidatePhysPage(phys);
					break;
				} else if (reason === EXIT_TLB_MISS_R || reason === EXIT_TLB_MISS_W) {
					this.stats.bails++;
					// Track both the exiting EIP and the block entry EIP so tight MMIO/unmapped loops
					// cool down instead of thrashing sync_in/sync_out on every iteration.
					if (this.recordTlbMissExit(ctxKey, eip) || (entryEip !== eip && this.recordTlbMissExit(ctxKey, entryEip))) {
						tlbMissTripped = true;
					}
					break;
				} else if (reason === EXIT_BAIL) {
					this.stats.bails++;
					if (this.recordTlbMissExit(ctxKey, eip) || (entryEip !== eip && this.recordTlbMissExit(ctxKey, entryEip))) {
						tlbMissTripped = true;
					}
					break;
				} else {
					break;
				}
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
				if (remAfter <= 0 || total >= maxInsns) break;
				const bailStep = tlbMissTripped && lastReason !== EXIT_BAIL ? INTERP_BAIL_INSNS : INTERP_SINGLE_BAIL_INSNS;
				const n = this.x.vibe_run_ms(this.h, Math.min(maxInsns - total, bailStep), Math.min(remAfter, 2)) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				now = performance.now();
			} else if (sliceExecuted === 0) {
				// Safety against zero-progress loop
				const n = this.x.vibe_run_ms(this.h, Math.min(maxInsns - total, INTERP_BAIL_INSNS), Math.min(remMs, 2)) >>> 0;
				total += n;
				this.stats.interpInsns += n;
				if (n === 0) break;
				now = performance.now();
			}
		}

		return total;
	}
}
