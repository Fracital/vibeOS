// Work-stealing pool for host-side jobs (Brotli decode, prefetch decode, JIT compile, font raster,
// audio mixing): never guest SMP. Every core but the one running the page gets a worker. All
// state lives in two SharedArrayBuffers, so any thread can submit, including the VM's CPU worker:
//
//   control  futex words, a locked injection ring for jobs from outside the pool, one Chase-Lev
//            deque per worker for jobs a worker spawns, and the job table
//   arena    job inputs and outputs, allocated in 4 KiB pages from a bitmap under a lock
//
// A worker takes from its own deque (newest first), then the injection ring, then steals the
// oldest job of another worker; with nothing anywhere it sleeps in Atomics.wait on the work
// generation word, so an idle pool costs no CPU.

export const HOST_POOL_PAGE = 4096;

// job kinds by id; hostPoolWorker.ts registers a handler for each, in this order
export const HOST_POOL_KINDS = ['echo', 'brotli-decode', 'pe-icon-png'] as const;

const H_WORK_GEN = 0;
const H_IDLE = 1;
const H_LOCK = 2;
const H_SHUTDOWN = 3;
const H_INJ_HEAD = 4;
const H_INJ_TAIL = 5;
const H_WORKERS = 6;
const H_JOB_CAP = 7;
const H_DEQ_CAP = 8;
const H_INJ_CAP = 9;
const H_ARENA_PAGES = 10;
const H_NEXT_JOB = 11;
const HEADER_INTS = 16;

const JOB_INTS = 8;
const J_STATE = 0;
const J_KIND = 1;
const J_IN_OFF = 2;
const J_IN_LEN = 3;
const J_OUT_OFF = 4;
const J_OUT_LEN = 5;

export const JOB_FREE = 0;
export const JOB_QUEUED = 1;
export const JOB_RUNNING = 2;
export const JOB_DONE = 3;
export const JOB_FAILED = 4;

export interface HostPoolLayout {
	control: SharedArrayBuffer;
	arena: SharedArrayBuffer;
}

export type HostPoolHandler = (input: Uint8Array) => Uint8Array;

// the view every thread builds over the same two buffers
export class HostPoolCore {
	readonly ctl: Int32Array;
	readonly arena: Uint8Array;
	readonly workers: number;
	readonly jobCap: number;
	readonly deqCap: number;
	readonly injCap: number;
	readonly arenaPages: number;
	private readonly injBase: number;
	private readonly deqBase: number;
	private readonly jobBase: number;
	private readonly bitmapBase: number;

	static create(workers: number, opts: { jobCap?: number; deqCap?: number; arenaBytes?: number } = {}): HostPoolCore {
		const jobCap = opts.jobCap ?? 4096;
		const deqCap = opts.deqCap ?? 1024;
		const injCap = jobCap;
		const arenaPages = Math.ceil((opts.arenaBytes ?? 64 * 1024 * 1024) / HOST_POOL_PAGE);
		const ints = HEADER_INTS + injCap + workers * (2 + deqCap) + jobCap * JOB_INTS + Math.ceil(arenaPages / 32);
		const control = new SharedArrayBuffer(ints * 4);
		const arena = new SharedArrayBuffer(arenaPages * HOST_POOL_PAGE);
		const ctl = new Int32Array(control);
		ctl[H_WORKERS] = workers;
		ctl[H_JOB_CAP] = jobCap;
		ctl[H_DEQ_CAP] = deqCap;
		ctl[H_INJ_CAP] = injCap;
		ctl[H_ARENA_PAGES] = arenaPages;
		return new HostPoolCore({ control, arena });
	}

	constructor(readonly layout: HostPoolLayout) {
		this.ctl = new Int32Array(layout.control);
		this.arena = new Uint8Array(layout.arena);
		this.workers = this.ctl[H_WORKERS];
		this.jobCap = this.ctl[H_JOB_CAP];
		this.deqCap = this.ctl[H_DEQ_CAP];
		this.injCap = this.ctl[H_INJ_CAP];
		this.arenaPages = this.ctl[H_ARENA_PAGES];
		this.injBase = HEADER_INTS;
		this.deqBase = this.injBase + this.injCap;
		this.jobBase = this.deqBase + this.workers * (2 + this.deqCap);
		this.bitmapBase = this.jobBase + this.jobCap * JOB_INTS;
	}

	// a short critical section, so contention spins briefly and then sleeps on the lock word
	private lock(): void {
		for (let spin = 0; ; spin++) {
			if (Atomics.compareExchange(this.ctl, H_LOCK, 0, 1) === 0) return;
			if (spin > 64) Atomics.wait(this.ctl, H_LOCK, 1, 1);
		}
	}

	private unlock(): void {
		Atomics.store(this.ctl, H_LOCK, 0);
		Atomics.notify(this.ctl, H_LOCK, 1);
	}

	// the main thread may not block, so it only spins; its critical sections are a few hundred ns
	private lockNoWait(): void {
		while (Atomics.compareExchange(this.ctl, H_LOCK, 0, 1) !== 0) { /* spin */ }
	}

	private withLock<T>(canBlock: boolean, fn: () => T): T {
		if (canBlock) this.lock();
		else this.lockNoWait();
		try {
			return fn();
		} finally {
			this.unlock();
		}
	}

	alloc(bytes: number, canBlock: boolean): number {
		const pages = Math.max(1, Math.ceil(bytes / HOST_POOL_PAGE));
		return this.withLock(canBlock, () => {
			let run = 0;
			for (let p = 0; p < this.arenaPages; p++) {
				const used = (Atomics.load(this.ctl, this.bitmapBase + (p >>> 5)) >>> (p & 31)) & 1;
				run = used ? 0 : run + 1;
				if (run === pages) {
					const start = p - pages + 1;
					for (let q = start; q <= p; q++) Atomics.or(this.ctl, this.bitmapBase + (q >>> 5), 1 << (q & 31));
					return start * HOST_POOL_PAGE;
				}
			}
			return -1;
		});
	}

	free(off: number, bytes: number, canBlock: boolean): void {
		if (off < 0) return;
		const start = off / HOST_POOL_PAGE;
		const pages = Math.max(1, Math.ceil(bytes / HOST_POOL_PAGE));
		this.withLock(canBlock, () => {
			for (let q = start; q < start + pages; q++) Atomics.and(this.ctl, this.bitmapBase + (q >>> 5), ~(1 << (q & 31)));
		});
	}

	private jobWord(id: number, field: number): number {
		return this.jobBase + id * JOB_INTS + field;
	}

	jobState(id: number): number {
		return Atomics.load(this.ctl, this.jobWord(id, J_STATE));
	}

	private claimJob(): number {
		for (let tries = 0; tries < this.jobCap; tries++) {
			const id = Atomics.add(this.ctl, H_NEXT_JOB, 1) % this.jobCap;
			if (Atomics.compareExchange(this.ctl, this.jobWord(id, J_STATE), JOB_FREE, JOB_QUEUED) === JOB_FREE) return id;
		}
		return -1;
	}

	// copies INPUT into the arena and queues the job; workerIndex >= 0 means a pool worker spawned
	// it, so it goes on that worker's own deque. Returns the job id, or -1 when full.
	submit(kind: number, input: Uint8Array, canBlock: boolean, workerIndex = -1): number {
		const inOff = this.alloc(input.byteLength, canBlock);
		if (inOff < 0) return -1;
		const id = this.claimJob();
		if (id < 0) {
			this.free(inOff, input.byteLength, canBlock);
			return -1;
		}
		this.arena.set(input, inOff);
		Atomics.store(this.ctl, this.jobWord(id, J_KIND), kind);
		Atomics.store(this.ctl, this.jobWord(id, J_IN_OFF), inOff);
		Atomics.store(this.ctl, this.jobWord(id, J_IN_LEN), input.byteLength);
		Atomics.store(this.ctl, this.jobWord(id, J_OUT_OFF), -1);
		Atomics.store(this.ctl, this.jobWord(id, J_OUT_LEN), 0);
		const pushed = workerIndex >= 0 ? this.pushLocal(workerIndex, id) : this.inject(id, canBlock);
		if (!pushed) {
			this.free(inOff, input.byteLength, canBlock);
			Atomics.store(this.ctl, this.jobWord(id, J_STATE), JOB_FREE);
			return -1;
		}
		Atomics.add(this.ctl, H_WORK_GEN, 1);
		if (Atomics.load(this.ctl, H_IDLE) > 0) Atomics.notify(this.ctl, H_WORK_GEN, 1);
		return id;
	}

	private inject(id: number, canBlock: boolean): boolean {
		return this.withLock(canBlock, () => {
			const head = this.ctl[H_INJ_HEAD];
			const tail = this.ctl[H_INJ_TAIL];
			if (tail - head >= this.injCap) return false;
			this.ctl[this.injBase + (tail % this.injCap)] = id;
			Atomics.store(this.ctl, H_INJ_TAIL, tail + 1);
			return true;
		});
	}

	private takeInjected(): number {
		if (Atomics.load(this.ctl, H_INJ_HEAD) === Atomics.load(this.ctl, H_INJ_TAIL)) return -1;
		return this.withLock(true, () => {
			const head = this.ctl[H_INJ_HEAD];
			if (head === this.ctl[H_INJ_TAIL]) return -1;
			const id = this.ctl[this.injBase + (head % this.injCap)];
			Atomics.store(this.ctl, H_INJ_HEAD, head + 1);
			return id;
		});
	}

	private deq(w: number): number {
		return this.deqBase + w * (2 + this.deqCap);
	}

	// Chase-Lev: only worker w pushes and pops at the bottom; others steal at the top
	private pushLocal(w: number, id: number): boolean {
		const d = this.deq(w);
		const b = Atomics.load(this.ctl, d + 1);
		const t = Atomics.load(this.ctl, d);
		if (b - t >= this.deqCap) return false;
		Atomics.store(this.ctl, d + 2 + (b % this.deqCap), id);
		Atomics.store(this.ctl, d + 1, b + 1);
		return true;
	}

	private popLocal(w: number): number {
		const d = this.deq(w);
		const b = Atomics.load(this.ctl, d + 1) - 1;
		Atomics.store(this.ctl, d + 1, b);
		const t = Atomics.load(this.ctl, d);
		if (t > b) {
			Atomics.store(this.ctl, d + 1, b + 1);
			return -1;
		}
		const id = Atomics.load(this.ctl, d + 2 + (b % this.deqCap));
		if (t !== b) return id;
		// last element: race the thieves for it
		const won = Atomics.compareExchange(this.ctl, d, t, t + 1) === t;
		Atomics.store(this.ctl, d + 1, b + 1);
		return won ? id : -1;
	}

	private steal(victim: number): number {
		const d = this.deq(victim);
		const t = Atomics.load(this.ctl, d);
		const b = Atomics.load(this.ctl, d + 1);
		if (t >= b) return -1;
		const id = Atomics.load(this.ctl, d + 2 + (t % this.deqCap));
		return Atomics.compareExchange(this.ctl, d, t, t + 1) === t ? id : -1;
	}

	// the next job for worker w, or -1; stealing starts at a rotating victim
	findWork(w: number): number {
		let id = this.popLocal(w);
		if (id >= 0) return id;
		id = this.takeInjected();
		if (id >= 0) return id;
		for (let k = 1; k < this.workers; k++) {
			id = this.steal((w + k) % this.workers);
			if (id >= 0) return id;
		}
		return -1;
	}

	// runs one job with HANDLERS and records its output; returns false if there was no job
	runOne(w: number, handlers: readonly HostPoolHandler[]): boolean {
		const id = this.findWork(w);
		if (id < 0) return false;
		Atomics.store(this.ctl, this.jobWord(id, J_STATE), JOB_RUNNING);
		const kind = Atomics.load(this.ctl, this.jobWord(id, J_KIND));
		const inOff = Atomics.load(this.ctl, this.jobWord(id, J_IN_OFF));
		const inLen = Atomics.load(this.ctl, this.jobWord(id, J_IN_LEN));
		let state = JOB_FAILED;
		try {
			const handler = handlers[kind];
			if (handler) {
				const out = handler(this.arena.slice(inOff, inOff + inLen));
				const outOff = this.alloc(out.byteLength, true);
				if (outOff >= 0) {
					this.arena.set(out, outOff);
					Atomics.store(this.ctl, this.jobWord(id, J_OUT_OFF), outOff);
					Atomics.store(this.ctl, this.jobWord(id, J_OUT_LEN), out.byteLength);
					state = JOB_DONE;
				}
			}
		} catch {
			state = JOB_FAILED;
		}
		this.free(inOff, inLen, true);
		Atomics.store(this.ctl, this.jobWord(id, J_STATE), state);
		Atomics.notify(this.ctl, this.jobWord(id, J_STATE));
		return true;
	}

	// worker main loop: run jobs while there are any, else sleep until a submit bumps the generation
	workerLoop(w: number, handlers: readonly HostPoolHandler[], onDone?: () => void): void {
		while (Atomics.load(this.ctl, H_SHUTDOWN) === 0) {
			const gen = Atomics.load(this.ctl, H_WORK_GEN);
			if (this.runOne(w, handlers)) {
				onDone?.();
				continue;
			}
			Atomics.add(this.ctl, H_IDLE, 1);
			// recheck after announcing idle, so a submit that saw idle = 0 cannot be missed
			if (Atomics.load(this.ctl, H_WORK_GEN) === gen && Atomics.load(this.ctl, H_SHUTDOWN) === 0) {
				Atomics.wait(this.ctl, H_WORK_GEN, gen);
			}
			Atomics.sub(this.ctl, H_IDLE, 1);
		}
	}

	// takes a finished job's output and frees its slot; null while it is still queued or running
	collect(id: number, canBlock: boolean): { ok: boolean; output: Uint8Array } | null {
		const state = this.jobState(id);
		if (state !== JOB_DONE && state !== JOB_FAILED) return null;
		const outOff = Atomics.load(this.ctl, this.jobWord(id, J_OUT_OFF));
		const outLen = Atomics.load(this.ctl, this.jobWord(id, J_OUT_LEN));
		const output = state === JOB_DONE ? this.arena.slice(outOff, outOff + outLen) : new Uint8Array(0);
		if (state === JOB_DONE) this.free(outOff, outLen, canBlock);
		Atomics.store(this.ctl, this.jobWord(id, J_STATE), JOB_FREE);
		return { ok: state === JOB_DONE, output };
	}

	// for submitters on a worker thread (the VM CPU worker): block until the job finishes
	waitJob(id: number, timeoutMs = Infinity): void {
		for (;;) {
			const s = this.jobState(id);
			if (s === JOB_DONE || s === JOB_FAILED) return;
			if (Atomics.wait(this.ctl, this.jobWord(id, J_STATE), s, timeoutMs) === 'timed-out') return;
		}
	}

	shutdown(): void {
		Atomics.store(this.ctl, H_SHUTDOWN, 1);
		Atomics.add(this.ctl, H_WORK_GEN, 1);
		Atomics.notify(this.ctl, H_WORK_GEN);
	}

	idleWorkers(): number {
		return Atomics.load(this.ctl, H_IDLE);
	}
}

export interface HostPoolWorkerInit {
	type: 'host-pool-init';
	index: number;
	layout: HostPoolLayout;
}

export interface HostPoolDone {
	type: 'host-pool-done';
}

// main thread side: spawns the workers, submits jobs and resolves their promises
export class HostPool {
	readonly core: HostPoolCore;
	private readonly threads: Array<{ postMessage(m: unknown): void; terminate(): void }> = [];
	private readonly pending = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void }>();

	constructor(
		readonly kinds: readonly string[],
		spawn: (index: number) => { postMessage(m: unknown): void; terminate(): void; onmessage: ((ev: { data: unknown }) => void) | null },
		workers = HostPool.defaultWorkerCount(),
		opts: { jobCap?: number; deqCap?: number; arenaBytes?: number } = {},
	) {
		this.core = HostPoolCore.create(workers, opts);
		for (let i = 0; i < workers; i++) {
			const t = spawn(i);
			t.onmessage = () => this.reap();
			t.postMessage({ type: 'host-pool-init', index: i, layout: this.core.layout } satisfies HostPoolWorkerInit);
			this.threads.push(t);
		}
	}

	// every core but the one running this thread
	static defaultWorkerCount(): number {
		const memGb = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined;
		if (typeof memGb === 'number' && memGb <= 2) return 1;
		const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
		return Math.max(1, cores - 1);
	}

	kindId(kind: string): number {
		const id = this.kinds.indexOf(kind);
		if (id < 0) throw new Error(`host pool has no job kind ${kind}`);
		return id;
	}

	run(kind: string, input: Uint8Array): Promise<Uint8Array> {
		const id = this.core.submit(this.kindId(kind), input, false);
		if (id < 0) return Promise.reject(new Error('host pool is full'));
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.reap();
		});
	}

	private reap(): void {
		for (const [id, p] of this.pending) {
			const r = this.core.collect(id, false);
			if (!r) continue;
			this.pending.delete(id);
			if (r.ok) p.resolve(r.output);
			else p.reject(new Error('host pool job failed'));
		}
	}

	terminate(): void {
		this.core.shutdown();
		for (const t of this.threads) t.terminate();
		for (const p of this.pending.values()) p.reject(new Error('host pool terminated'));
		this.pending.clear();
	}
}

let shared: HostPool | null = null;

// the page's pool, or null where SharedArrayBuffer or module workers are missing (no cross-origin
// isolation, node); callers then do the work inline
export function getHostPool(): HostPool | null {
	if (shared) return shared;
	if (typeof SharedArrayBuffer === 'undefined' || typeof Worker === 'undefined') return null;
	if ((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false) return null;
	try {
		shared = new HostPool(HOST_POOL_KINDS, () =>
			// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
			new Worker(new URL('./hostPoolWorker.ts', import.meta.url), { type: 'module' }) as unknown as {
				postMessage(m: unknown): void;
				terminate(): void;
				onmessage: ((ev: { data: unknown }) => void) | null;
			},
		);
	} catch {
		shared = null;
	}
	return shared;
}
