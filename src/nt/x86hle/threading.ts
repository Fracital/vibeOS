// Real multi-threaded SharedArrayBuffer + Atomics support for x86-32 Win32 HLE.
// Provides SharedGuestMemory (shared WebAssembly.Memory with non-shared fallback),
// SyscallMailbox (Atomics.wait/notify RPC across worker threads), and Win32ThreadManager
// (per-thread TEBs, futex-backed Events/Mutexes/Threads, and a reusable Web Worker
// pool with cooperative single-threaded fallback).

import {
	GuestMemory,
	PAGE_SIZE,
	PEB_ADDR,
	STACK_LIMIT,
	STACK_TOP,
	TEB_ADDR,
	alignUp,
} from './memory';

export const WAIT_OBJECT_0 = 0x0000_0000;
export const WAIT_TIMEOUT = 0x0000_0102;
export const WAIT_FAILED = 0xffff_ffff;
export const INFINITE = 0xffff_ffff;
export const STILL_ACTIVE = 259;
export const CREATE_SUSPENDED = 0x0000_0004;

export const MAILBOX_SLOT = {
	STATE: 0,
	THUNK_ID: 1,
	ESP: 2,
	TID: 3,
	RESULT_EAX: 4,
	RESULT_ESP: 5,
	ERROR_CODE: 6,
	RESERVED: 7,
} as const;

export const MAILBOX_STATE = {
	IDLE: 0,
	PENDING: 1,
	DONE: 2,
	ERROR: 3,
} as const;

export const MAILBOX_BYTE_LENGTH = 8 * Int32Array.BYTES_PER_ELEMENT;

export function isSharedArrayBufferAvailable(): boolean {
	return typeof SharedArrayBuffer !== 'undefined' && typeof Atomics !== 'undefined';
}

export class SharedGuestMemory extends GuestMemory {
	constructor(initialMb = 16, maxMb = 512, existingWasmMemory?: WebAssembly.Memory) {
		super(initialMb, maxMb, {
			shared: true,
			wasmMemory: existingWasmMemory,
		});
	}
}

export function createSharedGuestMemory(initialMb = 16, maxMb = 512): SharedGuestMemory {
	return new SharedGuestMemory(initialMb, maxMb);
}

export interface SyscallRequest {
	thunkId: number;
	esp: number;
	tid: number;
}

export interface SyscallResponse {
	eax: number;
	esp: number;
	errorCode?: number;
	ok?: boolean;
}

export interface SyscallResult {
	eax: number;
	esp: number;
	errorCode: number;
	ok: boolean;
}

export class SyscallMailbox {
	readonly buffer: SharedArrayBuffer | ArrayBuffer;
	readonly byteOffset: number;
	readonly slots: Int32Array;
	readonly isShared: boolean;

	constructor(buffer?: SharedArrayBuffer | ArrayBuffer, byteOffset = 0) {
		if (buffer) {
			this.buffer = buffer;
			this.byteOffset = byteOffset;
		} else if (isSharedArrayBufferAvailable()) {
			this.buffer = new SharedArrayBuffer(MAILBOX_BYTE_LENGTH);
			this.byteOffset = 0;
		} else {
			this.buffer = new ArrayBuffer(MAILBOX_BYTE_LENGTH);
			this.byteOffset = 0;
		}
		this.isShared = typeof SharedArrayBuffer !== 'undefined' && this.buffer instanceof SharedArrayBuffer;
		this.slots = new Int32Array(this.buffer, this.byteOffset, 8);
	}

	reset(): void {
		for (let i = 0; i < 8; i++) {
			this.storeSlot(i, 0);
		}
	}

	private loadSlot(index: number): number {
		if (this.isShared) {
			return Atomics.load(this.slots, index);
		}
		return this.slots[index];
	}

	private storeSlot(index: number, value: number): void {
		if (this.isShared) {
			Atomics.store(this.slots, index, value | 0);
		} else {
			this.slots[index] = value | 0;
		}
	}

	private notifyState(count = 1): void {
		if (this.isShared) {
			Atomics.notify(this.slots, MAILBOX_SLOT.STATE, count);
		}
	}

	postSyscallRequest(thunkId: number, esp: number, tid: number): void {
		this.storeSlot(MAILBOX_SLOT.THUNK_ID, thunkId | 0);
		this.storeSlot(MAILBOX_SLOT.ESP, esp | 0);
		this.storeSlot(MAILBOX_SLOT.TID, tid | 0);
		this.storeSlot(MAILBOX_SLOT.RESULT_EAX, 0);
		this.storeSlot(MAILBOX_SLOT.RESULT_ESP, esp | 0);
		this.storeSlot(MAILBOX_SLOT.ERROR_CODE, 0);
		this.storeSlot(MAILBOX_SLOT.STATE, MAILBOX_STATE.PENDING);
		this.notifyState(1);
	}

	readCompletedResult(): SyscallResult | null {
		const state = this.loadSlot(MAILBOX_SLOT.STATE);
		if (state !== MAILBOX_STATE.DONE && state !== MAILBOX_STATE.ERROR) {
			return null;
		}
		const eax = this.loadSlot(MAILBOX_SLOT.RESULT_EAX) >>> 0;
		const esp = this.loadSlot(MAILBOX_SLOT.RESULT_ESP) >>> 0;
		const errorCode = this.loadSlot(MAILBOX_SLOT.ERROR_CODE) >>> 0;
		const ok = state === MAILBOX_STATE.DONE;
		this.storeSlot(MAILBOX_SLOT.STATE, MAILBOX_STATE.IDLE);
		return { eax, esp, errorCode, ok };
	}

	// Blocking worker-side RPC: posts the syscall request, notifies the host,
	// and waits on Atomics.wait until the host writes DONE or ERROR.
	requestSyscall(thunkId: number, esp: number, tid: number, timeoutMs = 5000): SyscallResult {
		this.postSyscallRequest(thunkId, esp, tid);

		const deadline = Date.now() + timeoutMs;
		while (true) {
			const state = this.loadSlot(MAILBOX_SLOT.STATE);
			if (state === MAILBOX_STATE.DONE || state === MAILBOX_STATE.ERROR) {
				const res = this.readCompletedResult();
				if (res) return res;
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				this.storeSlot(MAILBOX_SLOT.STATE, MAILBOX_STATE.IDLE);
				return { eax: 0, esp: esp >>> 0, errorCode: WAIT_TIMEOUT, ok: false };
			}
			if (this.isShared) {
				try {
					const waitRes = Atomics.wait(this.slots, MAILBOX_SLOT.STATE, MAILBOX_STATE.PENDING, remaining);
					if (waitRes === 'timed-out') {
						const after = this.loadSlot(MAILBOX_SLOT.STATE);
						if (after === MAILBOX_STATE.PENDING) {
							this.storeSlot(MAILBOX_SLOT.STATE, MAILBOX_STATE.IDLE);
							return { eax: 0, esp: esp >>> 0, errorCode: WAIT_TIMEOUT, ok: false };
						}
					}
				} catch {
					// Atomics.wait is disallowed on the browser main thread; bail out cleanly.
					return { eax: 0, esp: esp >>> 0, errorCode: WAIT_TIMEOUT, ok: false };
				}
			} else {
				return { eax: 0, esp: esp >>> 0, errorCode: WAIT_TIMEOUT, ok: false };
			}
		}
	}

	// Non-blocking Promise-based RPC safe on the browser main thread via Atomics.waitAsync.
	async requestSyscallAsync(thunkId: number, esp: number, tid: number, timeoutMs = 5000): Promise<SyscallResult> {
		this.postSyscallRequest(thunkId, esp, tid);

		const doneNow = this.readCompletedResult();
		if (doneNow) return doneNow;

		const atomicsWithAsync = Atomics as typeof Atomics & {
			waitAsync?: (
				typedArray: Int32Array,
				index: number,
				value: number,
				timeout?: number,
			) => { async: boolean; value: Promise<string> | string };
		};

		if (this.isShared && typeof atomicsWithAsync.waitAsync === 'function') {
			const res = atomicsWithAsync.waitAsync(this.slots, MAILBOX_SLOT.STATE, MAILBOX_STATE.PENDING, timeoutMs);
			if (res.async) {
				await res.value;
			}
			const completed = this.readCompletedResult();
			if (completed) return completed;
			this.storeSlot(MAILBOX_SLOT.STATE, MAILBOX_STATE.IDLE);
			return { eax: 0, esp: esp >>> 0, errorCode: WAIT_TIMEOUT, ok: false };
		}

		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const completed = this.readCompletedResult();
			if (completed) return completed;
			await new Promise<void>((resolve) => setTimeout(resolve, 1));
		}
		this.storeSlot(MAILBOX_SLOT.STATE, MAILBOX_STATE.IDLE);
		return { eax: 0, esp: esp >>> 0, errorCode: WAIT_TIMEOUT, ok: false };
	}

	pollPendingSyscall(): SyscallRequest | null {
		if (this.loadSlot(MAILBOX_SLOT.STATE) !== MAILBOX_STATE.PENDING) {
			return null;
		}
		return {
			thunkId: this.loadSlot(MAILBOX_SLOT.THUNK_ID) >>> 0,
			esp: this.loadSlot(MAILBOX_SLOT.ESP) >>> 0,
			tid: this.loadSlot(MAILBOX_SLOT.TID) >>> 0,
		};
	}

	completeSyscall(res: SyscallResponse): void {
		const ok = res.ok ?? true;
		this.storeSlot(MAILBOX_SLOT.RESULT_EAX, res.eax | 0);
		this.storeSlot(MAILBOX_SLOT.RESULT_ESP, res.esp | 0);
		this.storeSlot(MAILBOX_SLOT.ERROR_CODE, (res.errorCode ?? 0) | 0);
		this.storeSlot(MAILBOX_SLOT.STATE, ok ? MAILBOX_STATE.DONE : MAILBOX_STATE.ERROR);
		this.notifyState(1);
	}

	// Host-side synchronous service of a pending syscall.
	servicePendingSyscall(handler: (req: SyscallRequest) => SyscallResponse): boolean {
		const req = this.pollPendingSyscall();
		if (!req) return false;
		try {
			const res = handler(req);
			this.completeSyscall(res);
		} catch {
			this.completeSyscall({ eax: 0, esp: req.esp, errorCode: 1, ok: false });
		}
		return true;
	}

	// Host-side async service of a pending syscall.
	async servicePendingSyscallAsync(
		handler: (req: SyscallRequest) => Promise<SyscallResponse> | SyscallResponse,
	): Promise<boolean> {
		const req = this.pollPendingSyscall();
		if (!req) return false;
		try {
			const res = await handler(req);
			this.completeSyscall(res);
		} catch {
			this.completeSyscall({ eax: 0, esp: req.esp, errorCode: 1, ok: false });
		}
		return true;
	}
}

export interface ManagedThread {
	handle: number;
	tid: number;
	tebAddr: number;
	stackBase: number;
	stackLimit: number;
	startAddr: number;
	param: number;
	lastError: number;
	tls: Map<number, number>;
	exitCode: number;
	terminated: boolean;
	started: boolean;
	suspended: boolean;
	futexSlot: number;
	workerBacked: boolean;
}

interface ManagedEvent {
	kind: 'event';
	handle: number;
	name: string | null;
	manualReset: boolean;
	futexSlot: number;
}

interface ManagedMutex {
	kind: 'mutex';
	handle: number;
	name: string | null;
	ownerTid: number;
	recursionCount: number;
	futexSlot: number;
}

type ManagedSyncObject = ManagedEvent | ManagedMutex;

export interface WorkerLike {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate(): void;
	addEventListener?(type: string, listener: (ev: { data: unknown }) => void): void;
}

export type WorkerFactory = (url: string) => WorkerLike;

export type CooperativeThreadRunner = (thread: ManagedThread) => Promise<number> | number;

export interface Win32ThreadManagerOptions {
	pid?: number;
	mainTid?: number;
	maxSyncSlots?: number;
	workerScriptUrl?: string;
	maxPoolWorkers?: number;
	workerFactory?: WorkerFactory;
	cooperativeRunner?: CooperativeThreadRunner;
}

interface PooledWorker {
	worker: WorkerLike;
	busy: boolean;
	assignedTid: number | null;
	mailbox: SyscallMailbox;
}

export class Win32ThreadManager {
	readonly mem: GuestMemory;
	readonly pid: number;
	readonly mainTid: number;
	readonly futexBuffer: SharedArrayBuffer | ArrayBuffer;
	readonly futex: Int32Array;
	readonly isShared: boolean;

	private currentTid: number;
	private nextTid: number;
	private nextHandle = 0x0007_0004;
	private nextFutexSlot = 0;
	private readonly maxSyncSlots: number;

	private readonly threadsByHandle = new Map<number, ManagedThread>();
	private readonly threadsByTid = new Map<number, ManagedThread>();
	private readonly syncObjects = new Map<number, ManagedSyncObject>();
	private readonly namedEvents = new Map<string, number>();
	private readonly namedMutexes = new Map<string, number>();

	private cooperativeRunner?: CooperativeThreadRunner;
	private readonly workerScriptUrl?: string;
	private readonly maxPoolWorkers: number;
	private readonly workerFactory?: WorkerFactory;
	private readonly workerPool: PooledWorker[] = [];

	constructor(mem: GuestMemory, options: Win32ThreadManagerOptions = {}) {
		this.mem = mem;
		this.pid = options.pid ?? 1200;
		this.mainTid = options.mainTid ?? 1204;
		this.currentTid = this.mainTid;
		this.nextTid = this.mainTid + 4;
		this.maxSyncSlots = options.maxSyncSlots ?? 1024;
		this.cooperativeRunner = options.cooperativeRunner;
		this.workerScriptUrl = options.workerScriptUrl;
		this.maxPoolWorkers = options.maxPoolWorkers ?? 4;
		this.workerFactory = options.workerFactory;

		const byteLen = this.maxSyncSlots * Int32Array.BYTES_PER_ELEMENT;
		if (isSharedArrayBufferAvailable()) {
			this.futexBuffer = new SharedArrayBuffer(byteLen);
			this.isShared = true;
		} else {
			this.futexBuffer = new ArrayBuffer(byteLen);
			this.isShared = false;
		}
		this.futex = new Int32Array(this.futexBuffer);

		// Register the main thread backed by the primary TEB_ADDR.
		const mainSlot = this.allocFutexSlot(0);
		const mainThread: ManagedThread = {
			handle: 0x0007_0000,
			tid: this.mainTid,
			tebAddr: TEB_ADDR,
			stackBase: STACK_TOP,
			stackLimit: STACK_LIMIT,
			startAddr: 0,
			param: 0,
			lastError: 0,
			tls: new Map(),
			exitCode: STILL_ACTIVE,
			terminated: false,
			started: true,
			suspended: false,
			futexSlot: mainSlot,
			workerBacked: false,
		};
		this.threadsByHandle.set(mainThread.handle, mainThread);
		this.threadsByTid.set(mainThread.tid, mainThread);
	}

	setCooperativeRunner(runner: CooperativeThreadRunner | undefined): void {
		this.cooperativeRunner = runner;
	}

	private allocHandle(): number {
		const h = this.nextHandle >>> 0;
		this.nextHandle = (this.nextHandle + 4) >>> 0;
		return h;
	}

	private allocFutexSlot(initialValue: number): number {
		const slot = this.nextFutexSlot;
		if (slot >= this.maxSyncSlots) {
			throw new Error('Win32ThreadManager futex slot table exhausted');
		}
		this.nextFutexSlot++;
		this.futexStore(slot, initialValue);
		return slot;
	}

	private futexLoad(slot: number): number {
		return this.isShared ? Atomics.load(this.futex, slot) : this.futex[slot];
	}

	private futexStore(slot: number, value: number): void {
		if (this.isShared) {
			Atomics.store(this.futex, slot, value | 0);
		} else {
			this.futex[slot] = value | 0;
		}
	}

	private futexCompareExchange(slot: number, expected: number, replacement: number): number {
		if (this.isShared) {
			return Atomics.compareExchange(this.futex, slot, expected | 0, replacement | 0);
		}
		const cur = this.futex[slot];
		if (cur === (expected | 0)) {
			this.futex[slot] = replacement | 0;
		}
		return cur;
	}

	private futexNotify(slot: number, count = 1): void {
		if (this.isShared) {
			Atomics.notify(this.futex, slot, count);
		}
	}

	private async waitFutexSlotAsync(
		slot: number,
		expectedValue: number,
		remainingMs: number,
	): Promise<'ok' | 'not-equal' | 'timed-out'> {
		if (remainingMs <= 0) return 'timed-out';
		const atomicsWithAsync = Atomics as typeof Atomics & {
			waitAsync?: (
				typedArray: Int32Array,
				index: number,
				value: number,
				timeout?: number,
			) => { async: boolean; value: Promise<string> | string };
		};
		if (this.isShared && typeof atomicsWithAsync.waitAsync === 'function') {
			const timeoutArg = Number.isFinite(remainingMs) ? remainingMs : undefined;
			const res = atomicsWithAsync.waitAsync(this.futex, slot, expectedValue | 0, timeoutArg);
			const status = res.async ? await res.value : res.value;
			if (status === 'timed-out') return 'timed-out';
			if (status === 'not-equal') return 'not-equal';
			return 'ok';
		}
		await new Promise<void>((resolve) => setTimeout(resolve, 1));
		return 'ok';
	}

	getCurrentTid(): number {
		return this.currentTid;
	}

	setCurrentTid(tid: number): void {
		if (this.threadsByTid.has(tid)) {
			this.currentTid = tid;
		}
	}

	getCurrentThread(): ManagedThread {
		return this.threadsByTid.get(this.currentTid) ?? this.threadsByTid.get(this.mainTid)!;
	}

	getThreadByTid(tid: number): ManagedThread | null {
		return this.threadsByTid.get(tid >>> 0) ?? null;
	}

	getThreadByHandle(handle: number): ManagedThread | null {
		return this.threadsByHandle.get(handle >>> 0) ?? null;
	}

	listThreads(): ManagedThread[] {
		return [...this.threadsByTid.values()];
	}

	hasHandle(handle: number): boolean {
		const h = handle >>> 0;
		return this.threadsByHandle.has(h) || this.syncObjects.has(h);
	}

	setThreadLastError(tid: number, err: number): void {
		const t = this.threadsByTid.get(tid >>> 0);
		if (!t) return;
		t.lastError = err >>> 0;
		this.mem.writeU32(t.tebAddr + 0x34, t.lastError);
	}

	getThreadLastError(tid: number): number {
		const t = this.threadsByTid.get(tid >>> 0);
		if (!t) return 0;
		return this.mem.readU32(t.tebAddr + 0x34);
	}

	createThread(startAddr: number, param: number, stackSize = 0, creationFlags = 0): ManagedThread {
		const tid = this.nextTid;
		this.nextTid += 4;
		const handle = this.allocHandle();

		const alignedStackSize = alignUp(Math.max(stackSize >>> 0, 64 * 1024), PAGE_SIZE);
		const stackLimit = this.mem.virtualAlloc(0, alignedStackSize);
		if (stackLimit === 0) {
			throw new Error('Failed to allocate guest stack for Win32 thread');
		}
		const stackBase = (stackLimit + alignedStackSize - 0x100) >>> 0;

		const tebAddr = this.mem.virtualAlloc(0, PAGE_SIZE);
		if (tebAddr === 0) {
			throw new Error('Failed to allocate guest TEB for Win32 thread');
		}

		// Initialize 32-bit NT_TIB + TEB for the new thread.
		this.mem.writeU32(tebAddr + 0x00, 0xffff_ffff); // ExceptionList
		this.mem.writeU32(tebAddr + 0x04, stackBase); // StackBase
		this.mem.writeU32(tebAddr + 0x08, stackLimit); // StackLimit
		this.mem.writeU32(tebAddr + 0x18, tebAddr); // Self pointer (FS:[0x18])
		this.mem.writeU32(tebAddr + 0x20, this.pid); // UniqueProcess
		this.mem.writeU32(tebAddr + 0x24, tid); // UniqueThread
		this.mem.writeU32(tebAddr + 0x30, PEB_ADDR); // PEB
		this.mem.writeU32(tebAddr + 0x34, 0); // LastErrorValue

		const futexSlot = this.allocFutexSlot(0);
		const suspended = (creationFlags & CREATE_SUSPENDED) !== 0;

		const thread: ManagedThread = {
			handle,
			tid,
			tebAddr,
			stackBase,
			stackLimit,
			startAddr: startAddr >>> 0,
			param: param >>> 0,
			lastError: 0,
			tls: new Map(),
			exitCode: STILL_ACTIVE,
			terminated: false,
			started: false,
			suspended,
			futexSlot,
			workerBacked: false,
		};

		this.threadsByHandle.set(handle, thread);
		this.threadsByTid.set(tid, thread);

		if (!suspended) {
			this.spawnWorkerThread(thread);
		}

		return thread;
	}

	resumeThread(handle: number): number {
		const thread = this.threadsByHandle.get(handle >>> 0);
		if (!thread) return 0xffff_ffff;
		const prev = thread.suspended ? 1 : 0;
		thread.suspended = false;
		if (!thread.started && !thread.terminated) {
			this.spawnWorkerThread(thread);
		}
		return prev;
	}

	// Attempt to dispatch a guest thread onto a pooled Web Worker backed by
	// SharedGuestMemory + SyscallMailbox. Returns false when Web Workers or
	// SharedArrayBuffer are unavailable, allowing clean cooperative fallback.
	spawnWorkerThread(thread: ManagedThread): boolean {
		if (!this.mem.isShared || !this.isShared || !this.workerScriptUrl) {
			return false;
		}
		const createWorker: WorkerFactory | null =
			this.workerFactory ??
			(typeof Worker === 'function'
				? (url: string) => new Worker(url, { type: 'module' }) as unknown as WorkerLike
				: null);
		if (!createWorker) {
			return false;
		}

		let slot = this.workerPool.find((w) => !w.busy);
		if (!slot && this.workerPool.length < this.maxPoolWorkers) {
			try {
				const worker = createWorker(this.workerScriptUrl);
				const mailbox = new SyscallMailbox();
				slot = { worker, busy: false, assignedTid: null, mailbox };
				if (worker.addEventListener) {
					worker.addEventListener('message', (ev) => {
						const data = ev.data as { type?: string; tid?: number; exitCode?: number } | null;
						if (data && data.type === 'thread-exit' && typeof data.tid === 'number') {
							this.exitThread(data.tid, (data.exitCode ?? 0) >>> 0);
							if (slot) {
								slot.busy = false;
								slot.assignedTid = null;
							}
						}
					});
				}
				this.workerPool.push(slot);
			} catch {
				return false;
			}
		}

		if (!slot) {
			return false;
		}

		slot.busy = true;
		slot.assignedTid = thread.tid;
		slot.mailbox.reset();
		thread.started = true;
		thread.workerBacked = true;

		slot.worker.postMessage({
			type: 'run-thread',
			wasmMemory: this.mem.wasmMemory,
			futexBuffer: this.futexBuffer,
			mailboxBuffer: slot.mailbox.buffer,
			tid: thread.tid,
			tebAddr: thread.tebAddr,
			stackBase: thread.stackBase,
			startAddr: thread.startAddr,
			param: thread.param,
		});
		return true;
	}

	getWorkerMailboxes(): SyscallMailbox[] {
		return this.workerPool.filter((w) => w.busy).map((w) => w.mailbox);
	}

	disposeWorkers(): void {
		for (const w of this.workerPool) {
			try {
				w.worker.terminate();
			} catch {
				// Ignore termination errors during cleanup.
			}
		}
		this.workerPool.length = 0;
	}

	async runThreadCooperative(thread: ManagedThread): Promise<number> {
		if (thread.terminated) return thread.exitCode;
		if (thread.suspended) return STILL_ACTIVE;
		if (!this.cooperativeRunner) {
			this.exitThread(thread.tid, 0);
			return 0;
		}
		thread.started = true;
		const prevTid = this.currentTid;
		this.currentTid = thread.tid;
		try {
			const retCode = await this.cooperativeRunner(thread);
			if (!thread.terminated && retCode !== STILL_ACTIVE) {
				this.exitThread(thread.tid, retCode >>> 0);
			}
			return thread.exitCode;
		} finally {
			this.currentTid = prevTid;
		}
	}

	exitThread(tid: number, exitCode: number): void {
		const thread = this.threadsByTid.get(tid >>> 0);
		if (!thread) return;
		thread.exitCode = exitCode >>> 0;
		thread.terminated = true;
		this.futexStore(thread.futexSlot, 1);
		this.futexNotify(thread.futexSlot, 0x7fff_ffff);
	}

	getExitCodeThread(handle: number): { ok: boolean; exitCode: number } {
		const thread = this.threadsByHandle.get(handle >>> 0);
		if (!thread) return { ok: false, exitCode: 0 };
		return {
			ok: true,
			exitCode: thread.terminated ? thread.exitCode : STILL_ACTIVE,
		};
	}

	createEvent(manualReset: boolean, initialState: boolean, name?: string | null): number {
		const normName = name && name.length > 0 ? name.toLowerCase() : null;
		if (normName && this.namedEvents.has(normName)) {
			return this.namedEvents.get(normName)!;
		}
		const handle = this.allocHandle();
		const futexSlot = this.allocFutexSlot(initialState ? 1 : 0);
		const ev: ManagedEvent = {
			kind: 'event',
			handle,
			name: normName,
			manualReset,
			futexSlot,
		};
		this.syncObjects.set(handle, ev);
		if (normName) {
			this.namedEvents.set(normName, handle);
		}
		return handle;
	}

	setEvent(handle: number): boolean {
		const obj = this.syncObjects.get(handle >>> 0);
		if (!obj || obj.kind !== 'event') return false;
		this.futexStore(obj.futexSlot, 1);
		this.futexNotify(obj.futexSlot, obj.manualReset ? 0x7fff_ffff : 1);
		return true;
	}

	resetEvent(handle: number): boolean {
		const obj = this.syncObjects.get(handle >>> 0);
		if (!obj || obj.kind !== 'event') return false;
		this.futexStore(obj.futexSlot, 0);
		return true;
	}

	createMutex(initialOwner: boolean, name?: string | null, ownerTid = this.currentTid): number {
		const normName = name && name.length > 0 ? name.toLowerCase() : null;
		if (normName && this.namedMutexes.has(normName)) {
			return this.namedMutexes.get(normName)!;
		}
		const handle = this.allocHandle();
		const futexSlot = this.allocFutexSlot(initialOwner ? 1 : 0);
		const mtx: ManagedMutex = {
			kind: 'mutex',
			handle,
			name: normName,
			ownerTid: initialOwner ? ownerTid : 0,
			recursionCount: initialOwner ? 1 : 0,
			futexSlot,
		};
		this.syncObjects.set(handle, mtx);
		if (normName) {
			this.namedMutexes.set(normName, handle);
		}
		return handle;
	}

	releaseMutex(handle: number, callerTid = this.currentTid): boolean {
		const obj = this.syncObjects.get(handle >>> 0);
		if (!obj || obj.kind !== 'mutex') return false;
		if (obj.ownerTid !== 0 && obj.ownerTid !== callerTid) {
			return false;
		}
		if (obj.recursionCount > 1) {
			obj.recursionCount--;
			return true;
		}
		obj.recursionCount = 0;
		obj.ownerTid = 0;
		this.futexStore(obj.futexSlot, 0);
		this.futexNotify(obj.futexSlot, 1);
		return true;
	}

	async waitForSingleObject(
		handle: number,
		timeoutMs: number,
		callerTid = this.currentTid,
	): Promise<number> {
		const h = handle >>> 0;

		const thread = this.threadsByHandle.get(h);
		if (thread) {
			if (thread.terminated) return WAIT_OBJECT_0;
			if (!thread.workerBacked && !thread.suspended) {
				await this.runThreadCooperative(thread);
				return thread.terminated ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
			}
			if (timeoutMs === 0) {
				return this.futexLoad(thread.futexSlot) === 1 ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
			}
			const deadline = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
			while (true) {
				if (this.futexLoad(thread.futexSlot) === 1 || thread.terminated) {
					return WAIT_OBJECT_0;
				}
				const remaining = deadline === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : deadline - Date.now();
				if (remaining <= 0) break;
				const status = await this.waitFutexSlotAsync(thread.futexSlot, 0, remaining);
				if (status === 'timed-out') break;
			}
			return this.futexLoad(thread.futexSlot) === 1 || thread.terminated ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
		}

		const obj = this.syncObjects.get(h);
		if (!obj) {
			return WAIT_FAILED;
		}

		if (obj.kind === 'event') {
			const tryAcquireEvent = (): boolean => {
				if (obj.manualReset) {
					return this.futexLoad(obj.futexSlot) === 1;
				}
				return this.futexCompareExchange(obj.futexSlot, 1, 0) === 1;
			};

			if (tryAcquireEvent()) return WAIT_OBJECT_0;
			if (timeoutMs === 0) return WAIT_TIMEOUT;
			// Without a worker-backed peer thread nothing can signal this event while we block.
			const hasWorker = [...this.threadsByHandle.values()].some((t) => t.workerBacked && !t.terminated);
			if (!hasWorker) return WAIT_TIMEOUT;

			const deadline = timeoutMs === INFINITE ? Date.now() + 1000 : Date.now() + timeoutMs;
			while (true) {
				if (tryAcquireEvent()) return WAIT_OBJECT_0;
				const remaining = deadline - Date.now();
				if (remaining <= 0) break;
				const status = await this.waitFutexSlotAsync(obj.futexSlot, 0, remaining);
				if (status === 'timed-out') break;
			}
			return tryAcquireEvent() ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
		}

		// Mutex
		const tryAcquireMutex = (): boolean => {
			if (obj.ownerTid === callerTid && obj.recursionCount > 0) {
				obj.recursionCount++;
				return true;
			}
			if (this.futexCompareExchange(obj.futexSlot, 0, 1) === 0) {
				obj.ownerTid = callerTid;
				obj.recursionCount = 1;
				return true;
			}
			return false;
		};

		if (tryAcquireMutex()) return WAIT_OBJECT_0;
		if (timeoutMs === 0) return WAIT_TIMEOUT;
		const hasWorker = [...this.threadsByHandle.values()].some((t) => t.workerBacked && !t.terminated);
		if (!hasWorker) return WAIT_TIMEOUT;

		const deadline = timeoutMs === INFINITE ? Date.now() + 1000 : Date.now() + timeoutMs;
		while (true) {
			if (tryAcquireMutex()) return WAIT_OBJECT_0;
			const remaining = deadline - Date.now();
			if (remaining <= 0) break;
			const status = await this.waitFutexSlotAsync(obj.futexSlot, 1, remaining);
			if (status === 'timed-out') break;
		}
		return tryAcquireMutex() ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
	}

	closeHandle(handle: number): boolean {
		const h = handle >>> 0;
		const thread = this.threadsByHandle.get(h);
		if (thread) {
			if (thread.tid === this.mainTid) return true;
			this.threadsByHandle.delete(h);
			return true;
		}
		const obj = this.syncObjects.get(h);
		if (obj) {
			this.syncObjects.delete(h);
			if (obj.kind === 'event' && obj.name) {
				if (this.namedEvents.get(obj.name) === h) this.namedEvents.delete(obj.name);
			} else if (obj.kind === 'mutex' && obj.name) {
				if (this.namedMutexes.get(obj.name) === h) this.namedMutexes.delete(obj.name);
			}
			return true;
		}
		return false;
	}
}
