// Real multi-threaded SharedArrayBuffer + Atomics support for x86-32 Win32 HRT.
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

export const CRITICAL_SECTION_SIZE = 24;
export const CONDITION_VARIABLE_LOCKMODE_SHARED = 0x0000_0001;
export const WT_EXECUTEDEFAULT = 0x0000_0000;
export const WT_EXECUTELONGFUNCTION = 0x0000_0010;
export const WT_EXECUTEPERSISTENTTHREAD = 0x0000_0080;

export const RELATION_PROCESSOR_CORE = 0;
export const RELATION_NUMA_NODE = 1;
export const RELATION_CACHE = 2;
export const RELATION_PROCESSOR_PACKAGE = 3;

export const CACHE_UNIFIED = 0;
export const CACHE_INSTRUCTION = 1;
export const CACHE_DATA = 2;
export const CACHE_TRACE = 3;

export const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE = 24;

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

export interface CooperativeCpuContext {
	regs: Uint32Array;
	eip: number;
	eflags: number;
	fsBase: number;
	xmmU32: Uint32Array;
	mxcsr: number;
	mmU32: Uint32Array;
	st: Float64Array;
	fpuTop: number;
	fpuStatusWord: number;
	fpuControlWord: number;
	fpuTagWord: number;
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
	suspendCount?: number;
	futexSlot: number;
	workerBacked: boolean;
	running?: boolean;
	// CloseHandle on a running thread's handle: the thread keeps running and is dropped from
	// the table when it exits
	handleClosed?: boolean;
	savedContext?: CooperativeCpuContext;
	contextInitialized?: boolean;
	// Wall-clock timestamp (performance.now()) until which a cooperative thread
	// that yielded on an unsignaled wait can remain parked unless woken by a signal.
	waitBlockedUntilMs?: number;
	// Optional handle(s) the cooperative thread is currently wait-blocked on.
	waitBlockedHandle?: number;
	waitBlockedHandles?: number[];
	recentlySignaled?: boolean;
}

interface ManagedEvent {
	kind: 'event';
	handle: number;
	name: string | null;
	manualReset: boolean;
	signaled: boolean;
	futexSlot: number;
}

interface ManagedMutex {
	kind: 'mutex';
	handle: number;
	name: string | null;
	ownerTid: number;
	recursionCount: number;
	futexSlot: number;
	refCount: number;
}

interface ManagedSemaphore {
	kind: 'semaphore';
	handle: number;
	name: string | null;
	count: number;
	maxCount: number;
	futexSlot: number;
}

export type ManagedSyncObject = ManagedEvent | ManagedMutex | ManagedSemaphore;

export interface WorkerLike {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate(): void;
	addEventListener?(type: string, listener: (ev: { data: unknown }) => void): void;
}

export type WorkerFactory = (url: string) => WorkerLike;

// Guest timers (waitable timers, timer queue timers, registered wait timeouts) run on the
// guest clock, which Sleep moves forward instead of blocking. The HRT registers these so a
// wait sees a due timer as signalled and an idle wait lets guest time run to the next one.
export interface GuestTimerHooks {
	// signals every timer object whose due time has passed
	poll(): void;
	// moves the guest clock to the next due time within ms (Infinity: any) and returns the
	// milliseconds moved, 0 when nothing is due in that span
	advance(ms: number): number;
}

export type CooperativeThreadRunner = (
	thread: ManagedThread,
	stopWhen?: () => boolean,
) => Promise<number> | number;

export interface Win32ThreadManagerOptions {
	pid?: number;
	mainTid?: number;
	maxSyncSlots?: number;
	workerScriptUrl?: string;
	maxPoolWorkers?: number;
	workerFactory?: WorkerFactory;
	cooperativeRunner?: CooperativeThreadRunner;
	onDiagnostic?: (line: string) => void;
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
	private readonly namedSemaphores = new Map<string, number>();
	private readonly namedMutexes = new Map<string, number>();
	private readonly eventDiagCount = new Map<number, number>();
	private readonly eventDiagLastMs = new Map<number, number>();

	private cooperativeRunner?: CooperativeThreadRunner;
	private onDiagnostic?: (line: string) => void;
	private explicitDiagnosticSink = false;
	private timerHooks: GuestTimerHooks | null = null;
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
		this.onDiagnostic = options.onDiagnostic;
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

	setTimerHooks(hooks: GuestTimerHooks | null): void {
		this.timerHooks = hooks;
	}

	getTimerHooks(): GuestTimerHooks | null {
		return this.timerHooks;
	}

	// a wait nothing in this process can satisfy: guest time runs forward to each due timer,
	// the threads its callbacks wake run, until the object signals or the timeout is spent
	private async runGuestTimers(
		timeoutMs: number,
		callerTid: number,
		signalled: () => boolean,
		acquire: () => boolean,
	): Promise<boolean> {
		const hooks = this.timerHooks;
		if (!hooks) return false;
		let left = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : timeoutMs;
		const startMs = performance.now();
		let lastYieldMs = startMs;
		const maxWallMs = timeoutMs === INFINITE ? 15_000 : Math.max(50, Math.min(timeoutMs, 15_000));
		let rounds = 0;
		let yields = 0;
		let result = false;
		try {
			// bounded so a periodic timer that never wakes the waiter cannot spin forever
			for (let round = 0; round < 10_000 && left > 0; round++) {
				rounds = round + 1;
				const now = performance.now();
				if (now - startMs >= maxWallMs) return false;
				if (now - lastYieldMs >= 16) {
					yields++;
					await new Promise<void>((resolve) => setTimeout(resolve, 0));
					lastYieldMs = performance.now();
					if (acquire()) {
						result = true;
						return true;
					}
				}
				const step = hooks.advance(left);
				if (step <= 0) return false;
				left -= step;
				hooks.poll();
				if (acquire()) {
					result = true;
					return true;
				}
				for (const t of this.getRunnableCooperativeThreads(callerTid, performance.now())) {
					await this.runThreadCooperative(t, signalled);
					if (acquire()) {
						result = true;
						return true;
					}
					if (performance.now() - lastYieldMs >= 16) {
						yields++;
						await new Promise<void>((resolve) => setTimeout(resolve, 0));
						lastYieldMs = performance.now();
						if (acquire()) {
							result = true;
							return true;
						}
					}
				}
			}
			return false;
		} finally {
			const wallMs = Math.round(performance.now() - startMs);
			if (wallMs >= 50 || yields > 0) {
				console.warn(
					`[runGuestTimers] tid=0x${(callerTid >>> 0).toString(16)} rounds=${rounds} wallMs=${wallMs} yields=${yields} acquired=${result} capMs=${maxWallMs}`,
				);
			}
		}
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

		// Match Windows PE SizeOfStackReserve default (1 MiB) and reserve a 64 KiB
		// guard region immediately below stackLimit so a stack overflow faults
		// cleanly instead of silently corrupting the preceding heap/VirtualAlloc block.
		const DEFAULT_THREAD_STACK_SIZE = 1024 * 1024;
		const STACK_GUARD_SIZE = 64 * 1024;
		const alignedStackSize = alignUp(Math.max(stackSize >>> 0, DEFAULT_THREAD_STACK_SIZE), PAGE_SIZE);
		const guardBase = this.mem.virtualAlloc(0, STACK_GUARD_SIZE + alignedStackSize);
		if (guardBase === 0) {
			throw new Error('Failed to allocate guest stack for Win32 thread');
		}
		this.mem.addGuardRange(guardBase, STACK_GUARD_SIZE);
		const stackLimit = (guardBase + STACK_GUARD_SIZE) >>> 0;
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
		const prev = thread.suspendCount ?? (thread.suspended ? 1 : 0);
		const next = prev > 0 ? prev - 1 : 0;
		thread.suspendCount = next;
		thread.suspended = next > 0;
		if (!thread.suspended && !thread.started && !thread.terminated) {
			this.spawnWorkerThread(thread);
		}
		return prev >>> 0;
	}

	suspendThread(handle: number): number {
		const h = handle >>> 0;
		const thread =
			h === 0xffff_fffe
				? this.threadsByTid.get(this.currentTid)
				: this.threadsByHandle.get(h);
		if (!thread || thread.terminated) return 0xffff_ffff;
		const prev = thread.suspendCount ?? (thread.suspended ? 1 : 0);
		if (prev >= 127) return 0xffff_ffff;
		thread.suspendCount = prev + 1;
		thread.suspended = true;
		return prev >>> 0;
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

	async runThreadCooperative(thread: ManagedThread, stopWhen?: () => boolean): Promise<number> {
		if (thread.terminated) return thread.exitCode;
		if (thread.suspended || thread.running) return STILL_ACTIVE;
		if (!this.cooperativeRunner) {
			this.exitThread(thread.tid, 0);
			return 0;
		}
		// Clear stale expired finite wait metadata before resuming so
		// hasCooperativeWaiterForHandle / wakeCooperativeThreadsForHandle never
		// see an already-expired wait target if the thread yields mid-slice.
		const nowMs = performance.now();
		if (
			thread.waitBlockedUntilMs !== undefined &&
			thread.waitBlockedUntilMs > 0 &&
			Number.isFinite(thread.waitBlockedUntilMs) &&
			thread.waitBlockedUntilMs <= nowMs
		) {
			thread.waitBlockedUntilMs = 0;
			thread.waitBlockedHandle = undefined;
			thread.waitBlockedHandles = undefined;
		}
		thread.started = true;
		thread.running = true;
		const prevTid = this.currentTid;
		this.currentTid = thread.tid;
		try {
			const retCode = await this.cooperativeRunner(thread, stopWhen);
			if (!thread.terminated && retCode !== STILL_ACTIVE) {
				this.exitThread(thread.tid, retCode >>> 0);
			}
			return thread.exitCode;
		} finally {
			thread.running = false;
			this.currentTid = prevTid;
		}
	}

	markCooperativeWaitBlocked(
		tid: number,
		delayMs: number,
		nowMs = performance.now(),
		waitTarget?: number | readonly number[],
	): void {
		const thread = this.threadsByTid.get(tid >>> 0);
		if (!thread) return;
		if (!Number.isFinite(delayMs) || (delayMs >>> 0) >= 0xffff_fffe) {
			// INFINITE / near-infinite wait: stay parked until explicitly woken by a signal,
			// never released by a 100 ms timer clamp.
			thread.waitBlockedUntilMs = Number.POSITIVE_INFINITY;
		} else {
			const finiteMs = Math.max(0, delayMs);
			thread.waitBlockedUntilMs = finiteMs > 0 ? nowMs + finiteMs : 0;
		}
		if (typeof waitTarget === 'number') {
			thread.waitBlockedHandle = waitTarget >>> 0;
			thread.waitBlockedHandles = undefined;
		} else if (Array.isArray(waitTarget)) {
			thread.waitBlockedHandle = undefined;
			thread.waitBlockedHandles = waitTarget.map((h) => h >>> 0);
		} else {
			thread.waitBlockedHandle = undefined;
			thread.waitBlockedHandles = undefined;
		}
	}

	wakeCooperativeThreads(tid?: number): void {
		if (tid !== undefined) {
			const thread = this.threadsByTid.get(tid >>> 0);
			if (thread) {
				if ((thread.waitBlockedUntilMs ?? 0) > 0) {
					thread.recentlySignaled = true;
				}
				thread.waitBlockedUntilMs = 0;
				thread.waitBlockedHandle = undefined;
				thread.waitBlockedHandles = undefined;
			}
			return;
		}
		for (const t of this.threadsByHandle.values()) {
			const hasTarget =
				t.waitBlockedHandle !== undefined ||
				(t.waitBlockedHandles !== undefined && t.waitBlockedHandles.length > 0);
			if (!hasTarget && (t.waitBlockedUntilMs ?? 0) > 0) {
				t.recentlySignaled = true;
			}
			t.waitBlockedUntilMs = 0;
			t.waitBlockedHandle = undefined;
			t.waitBlockedHandles = undefined;
		}
	}

	wakeCooperativeThreadsForHandle(handle: number): void {
		const h = handle >>> 0;
		for (const t of this.threadsByHandle.values()) {
			const hasTarget =
				t.waitBlockedHandle !== undefined ||
				(t.waitBlockedHandles !== undefined && t.waitBlockedHandles.length > 0);
			if (
				!hasTarget ||
				t.waitBlockedHandle === h ||
				(t.waitBlockedHandles !== undefined && t.waitBlockedHandles.includes(h))
			) {
				t.waitBlockedUntilMs = 0;
				t.waitBlockedHandle = undefined;
				t.waitBlockedHandles = undefined;
				t.recentlySignaled = true;
			}
		}
	}

	hasWaitBlockedCooperativeThread(excludeTid?: number, nowMs = performance.now()): boolean {
		for (const t of this.threadsByHandle.values()) {
			if (t.workerBacked || t.suspended || t.terminated || t.running || t.tid === excludeTid) {
				continue;
			}
			if ((t.waitBlockedUntilMs ?? 0) > nowMs) return true;
		}
		return false;
	}

	hasCooperativeWaiterForHandle(handle: number, excludeTid?: number, nowMs = performance.now()): boolean {
		const h = handle >>> 0;
		for (const t of this.threadsByHandle.values()) {
			if (t.workerBacked || t.suspended || t.terminated || t.running || t.tid === excludeTid) {
				continue;
			}
			if ((t.waitBlockedUntilMs ?? 0) <= nowMs) continue;
			if (t.waitBlockedHandle === h) return true;
			if (t.waitBlockedHandles && t.waitBlockedHandles.includes(h)) return true;
		}
		return false;
	}

	getSyncObjectKind(handle: number): 'event' | 'semaphore' | 'mutex' | null {
		return this.syncObjects.get(handle >>> 0)?.kind ?? null;
	}

	isCooperativeWaitExpired(thread: ManagedThread, nowMs = performance.now()): boolean {
		const until = thread.waitBlockedUntilMs;
		return until !== undefined && until > 0 && Number.isFinite(until) && until <= nowMs;
	}

	private hasRunningCooperativeThread(): boolean {
		for (const t of this.threadsByHandle.values()) {
			if (t.running) return true;
		}
		return false;
	}

	private hasLiveWorkerThread(): boolean {
		for (const t of this.threadsByHandle.values()) {
			if (t.workerBacked && !t.terminated) return true;
		}
		return false;
	}

	getRunnableCooperativeThreads(excludeTid?: number, nowMs?: number): ManagedThread[] {
		const out: ManagedThread[] = [];
		for (const t of this.threadsByHandle.values()) {
			if (
				!t.workerBacked &&
				!t.suspended &&
				!t.terminated &&
				!t.running &&
				t.tid !== excludeTid &&
				(nowMs === undefined || !t.waitBlockedUntilMs || t.waitBlockedUntilMs <= nowMs)
			) {
				out.push(t);
			}
		}
		return out;
	}

	// Returns -1 if any cooperative thread is immediately runnable, a non-negative
	// delay in ms if all cooperative threads are wait-blocked, or Infinity if none exist.
	getNextCooperativeWakeDelayMs(
		excludeTid?: number,
		ignoreThread?: ManagedThread | ReadonlySet<number> | null,
		nowMs = performance.now(),
	): number {
		let minDelay = Number.POSITIVE_INFINITY;
		for (const t of this.threadsByHandle.values()) {
			const ignored =
				ignoreThread instanceof Set
					? ignoreThread.has(t.tid)
					: ignoreThread !== null && ignoreThread !== undefined && t === ignoreThread;
			if (
				t.workerBacked ||
				t.suspended ||
				t.terminated ||
				t.running ||
				t.tid === excludeTid ||
				ignored
			) {
				continue;
			}
			const until = t.waitBlockedUntilMs ?? 0;
			if (until <= nowMs) return -1;
			// An INFINITE-parked cooperative thread is still alive (so callers checking
			// Number.isFinite(getNextCooperativeWakeDelayMs(...)) know cooperative threads
			// exist and must not return spurious WAIT_TIMEOUT), while its own
			// waitBlockedUntilMs stays Infinity so getRunnableCooperativeThreads never
			// wakes it on a timer.
			const rem = Number.isFinite(until) ? until - nowMs : 60_000;
			if (rem < minDelay) minDelay = rem;
		}
		return minDelay;
	}

	exitThread(tid: number, exitCode: number): void {
		const thread = this.threadsByTid.get(tid >>> 0);
		if (!thread) return;
		thread.exitCode = exitCode >>> 0;
		thread.terminated = true;
		// Abandon any Win32 mutexes still owned by the exiting thread so waiters
		// never deadlock on a stranded ownerTid.
		for (const obj of this.syncObjects.values()) {
			if (obj.kind === 'mutex' && obj.ownerTid === thread.tid) {
				obj.ownerTid = 0;
				obj.recursionCount = 0;
				this.futexStore(obj.futexSlot, 0);
				this.futexNotify(obj.futexSlot, 1);
				this.wakeCooperativeThreadsForHandle(obj.handle);
			}
		}
		this.futexStore(thread.futexSlot, 1);
		this.futexNotify(thread.futexSlot, 0x7fff_ffff);
		this.wakeCooperativeThreadsForHandle(thread.handle);
		if (thread.handleClosed) this.threadsByHandle.delete(thread.handle);
	}

	getExitCodeThread(handle: number): { ok: boolean; exitCode: number } {
		const thread = this.threadsByHandle.get(handle >>> 0);
		if (!thread) return { ok: false, exitCode: 0 };
		return {
			ok: true,
			exitCode: thread.terminated ? thread.exitCode : STILL_ACTIVE,
		};
	}

	setDiagnosticSink(sink: ((line: string) => void) | null): void {
		this.onDiagnostic = sink ?? undefined;
		this.explicitDiagnosticSink = sink !== null;
	}

	getParkedTidsForHandle(handle: number): number[] {
		const h = handle >>> 0;
		const out: number[] = [];
		for (const t of this.threadsByHandle.values()) {
			if (t.terminated) continue;
			if (t.waitBlockedHandle === h || (t.waitBlockedHandles && t.waitBlockedHandles.includes(h))) {
				out.push(t.tid >>> 0);
			}
		}
		return out;
	}

	private emitEventDiagnostic(
		op: 'SetEvent' | 'ResetEvent',
		obj: ManagedEvent,
		signaled: boolean,
	): void {
		const traceEvents = Boolean((globalThis as { __VIBE_TRACE_EVENTS__?: boolean }).__VIBE_TRACE_EVENTS__);
		if (!traceEvents && !this.explicitDiagnosticSink) return;
		const h = obj.handle >>> 0;
		const count = (this.eventDiagCount.get(h) ?? 0) + 1;
		this.eventDiagCount.set(h, count);
		const now = Date.now();
		if (count > 8 && now - (this.eventDiagLastMs.get(h) ?? 0) < 5000) {
			return;
		}
		this.eventDiagLastMs.set(h, now);
		const parked = obj.manualReset ? this.getParkedTidsForHandle(obj.handle) : [];
		const parkedStr = parked.map((tid) => `0x${tid.toString(16)}`).join(',');
		const line = `[win32-event] ${op} handle=0x${h.toString(16).padStart(8, '0')} kind=${obj.manualReset ? 'manual-reset' : 'auto-reset'} signaled=${signaled} parkedTids=[${parkedStr}] callerTid=0x${(this.currentTid >>> 0).toString(16)}`;
		if (traceEvents) console.warn(line);
		this.onDiagnostic?.(line + '\n');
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
			signaled: Boolean(initialState),
			futexSlot,
		};
		this.syncObjects.set(handle, ev);
		if (normName) {
			this.namedEvents.set(normName, handle);
		}
		return handle;
	}

	openEvent(name: string): number {
		const normName = name.toLowerCase();
		return this.namedEvents.get(normName) ?? 0;
	}

	setEvent(handle: number): boolean {
		const obj = this.syncObjects.get(handle >>> 0);
		if (!obj || obj.kind !== 'event') return false;
		obj.signaled = true;
		this.futexStore(obj.futexSlot, 1);
		this.emitEventDiagnostic('SetEvent', obj, true);
		this.futexNotify(obj.futexSlot, obj.manualReset ? 0x7fff_ffff : 1);
		this.wakeCooperativeThreadsForHandle(obj.handle);
		return true;
	}

	resetEvent(handle: number): boolean {
		const obj = this.syncObjects.get(handle >>> 0);
		if (!obj || obj.kind !== 'event') return false;
		obj.signaled = false;
		this.futexStore(obj.futexSlot, 0);
		this.emitEventDiagnostic('ResetEvent', obj, false);
		return true;
	}

	createSemaphore(initialCount: number, maxCount: number, name?: string | null): number {
		const normName = name && name.length > 0 ? name.toLowerCase() : null;
		if (normName && this.namedSemaphores.has(normName)) {
			return this.namedSemaphores.get(normName)!;
		}
		const handle = this.allocHandle();
		const count = Math.max(0, initialCount | 0);
		const max = Math.max(1, maxCount | 0);
		const futexSlot = this.allocFutexSlot(count > 0 ? 1 : 0);
		const sem: ManagedSemaphore = {
			kind: 'semaphore',
			handle,
			name: normName,
			count: Math.min(count, max),
			maxCount: max,
			futexSlot,
		};
		this.syncObjects.set(handle, sem);
		if (normName) {
			this.namedSemaphores.set(normName, handle);
		}
		return handle;
	}

	openSemaphore(name: string): number {
		const normName = name.toLowerCase();
		return this.namedSemaphores.get(normName) ?? 0;
	}

	releaseSemaphore(handle: number, releaseCount: number): { ok: boolean; previousCount: number } {
		const obj = this.syncObjects.get(handle >>> 0);
		if (!obj || obj.kind !== 'semaphore') {
			return { ok: false, previousCount: 0 };
		}
		const delta = releaseCount | 0;
		if (delta <= 0 || obj.count + delta > obj.maxCount) {
			return { ok: false, previousCount: 0 };
		}
		const previousCount = obj.count;
		obj.count += delta;
		this.futexStore(obj.futexSlot, 1);
		this.futexNotify(obj.futexSlot, delta);
		this.wakeCooperativeThreadsForHandle(obj.handle);
		return { ok: true, previousCount };
	}

	createMutex(initialOwner: boolean, name?: string | null, ownerTid = this.currentTid): number {
		const normName = name && name.length > 0 ? name.toLowerCase() : null;
		if (normName && this.namedMutexes.has(normName)) {
			const existingHandle = this.namedMutexes.get(normName)!;
			const existing = this.syncObjects.get(existingHandle);
			if (existing && existing.kind === 'mutex') {
				existing.refCount++;
			}
			return existingHandle;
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
			refCount: 1,
		};
		this.syncObjects.set(handle, mtx);
		if (normName) {
			this.namedMutexes.set(normName, handle);
		}
		return handle;
	}

	openMutex(name: string): number {
		const normName = name.toLowerCase();
		const h = this.namedMutexes.get(normName) ?? 0;
		if (h !== 0) {
			const obj = this.syncObjects.get(h);
			if (obj && obj.kind === 'mutex') {
				obj.refCount++;
			}
		}
		return h;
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
		this.wakeCooperativeThreadsForHandle(obj.handle);
		return true;
	}

	async waitForSingleObject(
		handle: number,
		timeoutMs: number,
		callerTid = this.currentTid,
	): Promise<number> {
		const h = handle >>> 0;
		this.timerHooks?.poll();

		const thread = this.threadsByHandle.get(h);
		if (thread) {
			if (thread.terminated) return WAIT_OBJECT_0;
			if (!thread.workerBacked && !thread.suspended && !thread.started) {
				await this.runThreadCooperative(thread);
				return thread.terminated ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
			}
			if (timeoutMs === 0) {
				return this.futexLoad(thread.futexSlot) === 1 ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
			}
			if (!thread.workerBacked && this.cooperativeRunner) {
				// a cooperative thread advances only when its waiter runs it: waiting on its futex
				// from the thread that schedules it never returned (HyperTerminal on NT 4, Microsoft
				// Chat and NetMeeting on 98, Program Manager on NT 3.x signal a worker to quit, then
				// wait for its handle)
				const done = (): boolean => thread.terminated || this.futexLoad(thread.futexSlot) === 1;
				for (let round = 0; round < 64 && !done(); round++) {
					const pending = this.getRunnableCooperativeThreads(callerTid, performance.now());
					if (pending.length === 0) break;
					for (const t of pending) {
						await this.runThreadCooperative(t, done);
						if (done()) break;
					}
				}
				if (done()) return WAIT_OBJECT_0;
				const hasWorker = this.hasLiveWorkerThread();
				if (!hasWorker) return (await this.runGuestTimers(timeoutMs, callerTid, done, done)) ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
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
					const isSet = this.futexLoad(obj.futexSlot) === 1 || obj.signaled === true;
					if (isSet && !obj.signaled) obj.signaled = true;
					return isSet;
				}
				if (this.futexCompareExchange(obj.futexSlot, 1, 0) === 1) {
					obj.signaled = false;
					return true;
				}
				return false;
			};

			if (tryAcquireEvent()) return WAIT_OBJECT_0;
			// Run cooperative threads (unstarted or previously yielded) so they can
			// process work and signal this event. Allow this even on timeoutMs === 0
			// when called from the main thread (no cooperative thread currently running)
			// so main-thread WaitForSingleObject(hEvent, 0) + PeekMessage poll loops
			// (such as Hover!'s render-thread handshake) make progress.
			if (this.cooperativeRunner) {
				if (timeoutMs > 0 || !this.hasRunningCooperativeThread()) {
					const pendingThreads = this.getRunnableCooperativeThreads(callerTid, performance.now());
					for (const t of pendingThreads) {
						await this.runThreadCooperative(t, () => this.futexLoad(obj.futexSlot) === 1);
						if (tryAcquireEvent()) return WAIT_OBJECT_0;
					}
				}
			}
			if (timeoutMs === 0) return WAIT_TIMEOUT;
			// Without a worker-backed peer thread nothing can signal this event while we block.
			if (!this.hasLiveWorkerThread()) {
				const signalled = (): boolean => this.futexLoad(obj.futexSlot) === 1;
				return (await this.runGuestTimers(timeoutMs, callerTid, signalled, tryAcquireEvent)) ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
			}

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

		if (obj.kind === 'semaphore') {
			const tryAcquireSemaphore = (): boolean => {
				if (obj.count > 0) {
					obj.count--;
					if (obj.count === 0) this.futexStore(obj.futexSlot, 0);
					return true;
				}
				return false;
			};

			if (tryAcquireSemaphore()) return WAIT_OBJECT_0;
			if (this.cooperativeRunner) {
				if (timeoutMs > 0 || !this.hasRunningCooperativeThread()) {
					const pendingThreads = this.getRunnableCooperativeThreads(callerTid, performance.now());
					for (const t of pendingThreads) {
						await this.runThreadCooperative(t, () => obj.count > 0);
						if (tryAcquireSemaphore()) return WAIT_OBJECT_0;
					}
				}
			}
			if (timeoutMs === 0) return WAIT_TIMEOUT;
			if (!this.hasLiveWorkerThread()) {
				const signalled = (): boolean => obj.count > 0;
				return (await this.runGuestTimers(timeoutMs, callerTid, signalled, tryAcquireSemaphore)) ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
			}

			const deadline = timeoutMs === INFINITE ? Date.now() + 1000 : Date.now() + timeoutMs;
			while (true) {
				if (tryAcquireSemaphore()) return WAIT_OBJECT_0;
				const remaining = deadline - Date.now();
				if (remaining <= 0) break;
				const status = await this.waitFutexSlotAsync(obj.futexSlot, 0, remaining);
				if (status === 'timed-out') break;
			}
			return tryAcquireSemaphore() ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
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
		if (this.cooperativeRunner) {
			if (timeoutMs > 0 || !this.hasRunningCooperativeThread()) {
				const pendingThreads = this.getRunnableCooperativeThreads(callerTid, performance.now());
				for (const t of pendingThreads) {
					await this.runThreadCooperative(t, () => obj.ownerTid === 0 || obj.ownerTid === callerTid);
					if (tryAcquireMutex()) return WAIT_OBJECT_0;
				}
			}
		}
		if (timeoutMs === 0) return WAIT_TIMEOUT;
		if (!this.hasLiveWorkerThread()) {
			const signalled = (): boolean => obj.ownerTid === 0 || obj.ownerTid === callerTid;
			return (await this.runGuestTimers(timeoutMs, callerTid, signalled, tryAcquireMutex)) ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
		}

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

	// Atomically checks whether all handles in `handles` are signaled and, only if
	// every handle is ready, acquires/consumes them in a second pass. Prevents
	// bWaitAll=true from consuming earlier auto-reset events or semaphores when a
	// later handle is not yet signaled.
	tryAcquireAllObjects(handles: readonly number[], callerTid = this.currentTid): 'acquired' | 'timeout' | 'failed' {
		const seen = new Set<number>();
		for (let i = 0; i < handles.length; i++) {
			const h = handles[i] >>> 0;
			if (seen.has(h)) return 'failed';
			seen.add(h);
			const thread = this.threadsByHandle.get(h);
			if (thread) {
				if (!thread.terminated && this.futexLoad(thread.futexSlot) !== 1) return 'timeout';
				continue;
			}
			const obj = this.syncObjects.get(h);
			if (!obj) return 'failed';
			if (obj.kind === 'event') {
				if (this.futexLoad(obj.futexSlot) !== 1 && !(obj.manualReset && obj.signaled)) return 'timeout';
			} else if (obj.kind === 'semaphore') {
				if (obj.count <= 0) return 'timeout';
			} else {
				const ownedByCaller = obj.ownerTid === callerTid && obj.recursionCount > 0;
				if (!ownedByCaller && this.futexLoad(obj.futexSlot) !== 0) return 'timeout';
			}
		}
		for (let i = 0; i < handles.length; i++) {
			const h = handles[i] >>> 0;
			const obj = this.syncObjects.get(h);
			if (!obj) continue;
			if (obj.kind === 'event') {
				if (!obj.manualReset) {
					obj.signaled = false;
					this.futexStore(obj.futexSlot, 0);
				}
			} else if (obj.kind === 'semaphore') {
				if (obj.count > 0) {
					obj.count--;
					if (obj.count === 0) this.futexStore(obj.futexSlot, 0);
				}
			} else {
				if (obj.ownerTid === callerTid && obj.recursionCount > 0) {
					obj.recursionCount++;
				} else {
					this.futexStore(obj.futexSlot, 1);
					obj.ownerTid = callerTid;
					obj.recursionCount = 1;
				}
			}
		}
		return 'acquired';
	}

	getSyncObjectInfo(handle: number): {
		kind: 'event' | 'mutex' | 'semaphore';
		manualReset: boolean;
		signaled: boolean;
		count: number;
		maxCount: number;
		name: string | null;
	} | null {
		const obj = this.syncObjects.get(handle >>> 0);
		if (!obj) return null;
		if (obj.kind === 'event') {
			return {
				kind: 'event',
				manualReset: obj.manualReset,
				signaled: this.futexLoad(obj.futexSlot) === 1 || (obj.manualReset && obj.signaled),
				count: 0,
				maxCount: 0,
				name: obj.name,
			};
		}
		if (obj.kind === 'semaphore') {
			return {
				kind: 'semaphore',
				manualReset: false,
				signaled: obj.count > 0,
				count: obj.count,
				maxCount: obj.maxCount,
				name: obj.name,
			};
		}
		return {
			kind: 'mutex',
			manualReset: false,
			signaled: obj.ownerTid === 0 && this.futexLoad(obj.futexSlot) === 0,
			count: 0,
			maxCount: 0,
			name: obj.name,
		};
	}

	duplicateSyncHandle(handle: number, closeSource = false): number | null {
		const h = handle >>> 0;
		const obj = this.syncObjects.get(h);
		if (!obj) return null;
		const hDup = this.allocHandle();
		this.syncObjects.set(hDup, obj);
		if (closeSource) {
			this.syncObjects.delete(h);
		}
		return hDup;
	}

	closeHandle(handle: number): boolean {
		const h = handle >>> 0;
		const thread = this.threadsByHandle.get(h);
		if (thread) {
			if (thread.tid === this.mainTid) return true;
			// closing a thread handle does not end the thread: browseui's SHOpenFolderWindow
			// closes the handle of the browser thread it just created, and dropping that thread
			// from the scheduler meant no folder window ever opened
			if (!thread.terminated) {
				thread.handleClosed = true;
				return true;
			}
			this.threadsByHandle.delete(h);
			return true;
		}
		const obj = this.syncObjects.get(h);
		if (obj) {
			if (obj.kind === 'mutex' && obj.refCount > 1) {
				obj.refCount--;
				return true;
			}
			this.syncObjects.delete(h);
			if (obj.kind === 'event' && obj.name) {
				if (this.namedEvents.get(obj.name) === h) this.namedEvents.delete(obj.name);
			} else if (obj.kind === 'semaphore' && obj.name) {
				if (this.namedSemaphores.get(obj.name) === h) this.namedSemaphores.delete(obj.name);
			} else if (obj.kind === 'mutex' && obj.name) {
				if (this.namedMutexes.get(obj.name) === h) this.namedMutexes.delete(obj.name);
			}
			return true;
		}
		return false;
	}
}

export function isCrossOriginSharedArrayBufferAvailable(): boolean {
	return (
		typeof SharedArrayBuffer !== 'undefined' &&
		typeof Atomics !== 'undefined' &&
		typeof crossOriginIsolated !== 'undefined' &&
		crossOriginIsolated === true
	);
}

export function canUseSharedWorkerMemory(): boolean {
	if (typeof crossOriginIsolated !== 'undefined') {
		return isCrossOriginSharedArrayBufferAvailable();
	}
	return isSharedArrayBufferAvailable();
}

export function defaultProcessorCount(configuredCores?: number): number {
	const globalCores = (globalThis as { __vibeDosCoreCount?: unknown }).__vibeDosCoreCount;
	const raw =
		typeof configuredCores === 'number' && Number.isFinite(configuredCores) && configuredCores > 0
			? configuredCores
			: typeof globalCores === 'number' && Number.isFinite(globalCores) && globalCores > 0
				? globalCores
				: Math.min(
						typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0
							? navigator.hardwareConcurrency
							: 4,
						8,
					);
	return Math.max(1, Math.min(32, Math.floor(raw)));
}

export interface CacheDescriptorInfo {
	level: number;
	associativity: number;
	lineSize: number;
	size: number;
	type: number;
}

export interface LogicalProcessorInfo {
	processorMask: number;
	relationship: number;
	flags?: number;
	numaNodeNumber?: number;
	cache?: CacheDescriptorInfo;
}

export interface WorkExecutionRequest {
	workId: number;
	workHandle: number;
	poolHandle: number;
	callbackAddr: number;
	context: number;
	flags: number;
	processorNumber: number;
}

export type CooperativeWorkRunner = (req: WorkExecutionRequest) => Promise<number> | number;

export interface Win32ThreadPoolOptions {
	processorCount?: number;
	workerScriptUrl?: string;
	workerFactory?: WorkerFactory;
	workRunner?: CooperativeWorkRunner;
	waitBucketCount?: number;
	waitBucketBuffer?: SharedArrayBuffer | ArrayBuffer;
	futexBuffer?: SharedArrayBuffer | ArrayBuffer;
	defaultTid?: number;
}

interface ThreadpoolObject {
	handle: number;
	minThreads: number;
	maxThreads: number;
	closed: boolean;
}

interface ThreadpoolWorkObject {
	handle: number;
	poolHandle: number;
	callbackAddr: number;
	context: number;
	callbackEnviron: number;
	pendingCount: number;
	completedCount: number;
	closed: boolean;
	waiters: Array<() => void>;
}

interface QueuedWorkItem {
	workId: number;
	workHandle: number;
	poolHandle: number;
	callbackAddr: number;
	context: number;
	flags: number;
	cancelled: boolean;
}

interface PooledWorkWorker {
	workerId: number;
	worker: WorkerLike;
	busy: boolean;
	activeWorkId: number | null;
	activeWorkHandle: number;
	mailbox: SyscallMailbox;
}

// 32-bit RTL_CRITICAL_SECTION offsets (24 bytes total)
const CS_DEBUG_INFO = 0x00;
const CS_LOCK_COUNT = 0x04;
const CS_RECURSION_COUNT = 0x08;
const CS_OWNING_THREAD = 0x0c;
const CS_LOCK_SEMAPHORE = 0x10;
const CS_SPIN_COUNT = 0x14;

// SRWLOCK 32-bit state bit layout
const SRW_EXCLUSIVE_BIT = 0x0000_0001;
const SRW_WAITERS_BIT = 0x0000_0002;
const SRW_SHARED_STEP = 0x0000_0004;

const DEFAULT_WAIT_BUCKETS = 256;
const POOL_HANDLE_BASE = 0x0009_0000;
const MAX_JS_SPIN_ITERS = 4096;

type AtomicsWithWaitAsync = typeof Atomics & {
	waitAsync?: (
		typedArray: Int32Array,
		index: number,
		value: number,
		timeout?: number,
	) => { async: boolean; value: Promise<string> | string };
};

export class Win32ThreadPool {
	readonly mem: GuestMemory;
	readonly processorCount: number;
	readonly isSharedMemory: boolean;
	readonly sharedWorkersEnabled: boolean;
	readonly waitBucketBuffer: SharedArrayBuffer | ArrayBuffer;
	readonly waitBuckets: Int32Array;
	readonly futexBuffer: SharedArrayBuffer | ArrayBuffer;
	readonly futex: Int32Array;

	private guestI32: Int32Array;
	private defaultTid: number;
	private nextHandle = POOL_HANDLE_BASE;
	private nextWorkId = 1;
	private roundRobinCore = 0;

	private readonly systemAffinityMask: number;
	private processAffinityMask: number;
	private readonly threadAffinityMasks = new Map<number, number>();
	private readonly threadProcessorMap = new Map<number, number>();

	private readonly pools = new Map<number, ThreadpoolObject>();
	private readonly works = new Map<number, ThreadpoolWorkObject>();
	private readonly workQueue: QueuedWorkItem[] = [];
	private readonly activeWorkItems = new Map<number, QueuedWorkItem>();

	private readonly workerScriptUrl?: string;
	private readonly workerFactory?: WorkerFactory;
	private workRunner?: CooperativeWorkRunner;
	private readonly workerPool: PooledWorkWorker[] = [];
	private cooperativePumpScheduled = false;

	// JS-level waiter queues for cooperative fallback when SharedArrayBuffer or waitAsync is unavailable.
	private readonly guestAddrWaiters = new Map<number, Set<() => void>>();
	private readonly bucketWaiters = new Map<number, Set<() => void>>();

	constructor(mem: GuestMemory, options: Win32ThreadPoolOptions = {}) {
		this.mem = mem;
		this.processorCount = defaultProcessorCount(options.processorCount);
		this.systemAffinityMask = this.processorCount >= 32 ? 0xffff_ffff : ((1 << this.processorCount) - 1) >>> 0;
		this.processAffinityMask = this.systemAffinityMask;
		this.defaultTid = (options.defaultTid ?? 1204) >>> 0;
		this.workerScriptUrl = options.workerScriptUrl;
		this.workerFactory = options.workerFactory;
		this.workRunner = options.workRunner;

		this.guestI32 = new Int32Array(this.mem.wasmMemory.buffer);
		this.isSharedMemory = this.mem.isShared && isSharedArrayBufferAvailable();
		this.sharedWorkersEnabled =
			this.mem.isShared &&
			canUseSharedWorkerMemory() &&
			(Boolean(this.workerFactory) || (Boolean(this.workerScriptUrl) && typeof Worker === 'function'));

		const bucketCount = Math.max(16, options.waitBucketCount ?? DEFAULT_WAIT_BUCKETS);
		const bucketBytes = bucketCount * Int32Array.BYTES_PER_ELEMENT;
		if (options.waitBucketBuffer) {
			this.waitBucketBuffer = options.waitBucketBuffer;
		} else if (this.isSharedMemory) {
			this.waitBucketBuffer = new SharedArrayBuffer(bucketBytes);
		} else {
			this.waitBucketBuffer = new ArrayBuffer(bucketBytes);
		}
		this.waitBuckets = new Int32Array(this.waitBucketBuffer);

		const futexBytes = 256 * Int32Array.BYTES_PER_ELEMENT;
		if (options.futexBuffer) {
			this.futexBuffer = options.futexBuffer;
		} else if (this.isSharedMemory) {
			this.futexBuffer = new SharedArrayBuffer(futexBytes);
		} else {
			this.futexBuffer = new ArrayBuffer(futexBytes);
		}
		this.futex = new Int32Array(this.futexBuffer);
	}

	setWorkRunner(runner: CooperativeWorkRunner | undefined): void {
		this.workRunner = runner;
	}

	setDefaultTid(tid: number): void {
		this.defaultTid = tid >>> 0;
	}

	private allocHandle(): number {
		const h = this.nextHandle >>> 0;
		this.nextHandle = (this.nextHandle + 4) >>> 0;
		return h;
	}

	private getInt32View(): Int32Array {
		const buf = this.mem.wasmMemory.buffer;
		if (this.guestI32.buffer !== buf || this.guestI32.byteLength !== buf.byteLength) {
			this.guestI32 = new Int32Array(buf);
		}
		return this.guestI32;
	}

	private canUseGuestAtomics(addr: number): boolean {
		const u = addr >>> 0;
		return this.isSharedMemory && (u & 3) === 0 && u + 4 <= this.mem.wasmMemory.buffer.byteLength;
	}

	private guestAtomicLoad(addr: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return Atomics.load(this.getInt32View(), u >>> 2);
		}
		return this.mem.readI32(u);
	}

	private guestAtomicStore(addr: number, value: number): void {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			Atomics.store(this.getInt32View(), u >>> 2, value | 0);
			return;
		}
		this.mem.writeU32(u, value >>> 0);
	}

	private guestAtomicNotify(addr: number, count: number): void {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			Atomics.notify(this.getInt32View(), u >>> 2, count);
		}
		this.notifyJsWaiters(this.guestAddrWaiters, u, count);
	}

	private notifyJsWaiters(map: Map<number, Set<() => void>>, key: number, count: number): void {
		const set = map.get(key);
		if (!set || set.size === 0) return;
		let woken = 0;
		for (const fn of [...set]) {
			if (woken >= count) break;
			set.delete(fn);
			fn();
			woken++;
		}
		if (set.size === 0) {
			map.delete(key);
		}
	}

	private waitJsQueue(map: Map<number, Set<() => void>>, key: number, timeoutMs: number): Promise<'ok' | 'timed-out'> {
		if (timeoutMs <= 0) return Promise.resolve('timed-out');
		return new Promise<'ok' | 'timed-out'>((resolve) => {
			let set = map.get(key);
			if (!set) {
				set = new Set();
				map.set(key, set);
			}
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | null = null;
			const onWake = () => {
				if (settled) return;
				settled = true;
				if (timer !== null) clearTimeout(timer);
				resolve('ok');
			};
			set.add(onWake);
			if (Number.isFinite(timeoutMs)) {
				timer = setTimeout(() => {
					if (settled) return;
					settled = true;
					set?.delete(onWake);
					if (set && set.size === 0) map.delete(key);
					resolve('timed-out');
				}, Math.max(0, timeoutMs));
			}
		});
	}

	private waitGuestWordSync(addr: number, expected: number, timeoutMs: number): 'ok' | 'not-equal' | 'timed-out' | 'not-allowed' {
		const u = addr >>> 0;
		if (!this.canUseGuestAtomics(u)) {
			return this.guestAtomicLoad(u) === (expected | 0) ? 'timed-out' : 'not-equal';
		}
		try {
			const timeoutArg = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : undefined;
			return Atomics.wait(this.getInt32View(), u >>> 2, expected | 0, timeoutArg);
		} catch {
			return 'not-allowed';
		}
	}

	private async waitGuestWordAsync(addr: number, expected: number, timeoutMs: number): Promise<'ok' | 'not-equal' | 'timed-out'> {
		const u = addr >>> 0;
		if (this.guestAtomicLoad(u) !== (expected | 0)) {
			return 'not-equal';
		}
		if (timeoutMs <= 0) return 'timed-out';

		const atomicsAsync = Atomics as AtomicsWithWaitAsync;
		if (this.canUseGuestAtomics(u) && typeof atomicsAsync.waitAsync === 'function') {
			const timeoutArg = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : undefined;
			const res = atomicsAsync.waitAsync(this.getInt32View(), u >>> 2, expected | 0, timeoutArg);
			const status = res.async ? await res.value : res.value;
			if (status === 'timed-out') return 'timed-out';
			if (status === 'not-equal') return 'not-equal';
			return 'ok';
		}
		return this.waitJsQueue(this.guestAddrWaiters, u, timeoutMs);
	}

	// =========================================================================
	// Interlocked Atomic Operations (directly on guest linear memory)
	// =========================================================================

	interlockedIncrement(addr: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return (Atomics.add(this.getInt32View(), u >>> 2, 1) + 1) | 0;
		}
		const next = (this.mem.readI32(u) + 1) | 0;
		this.mem.writeU32(u, next >>> 0);
		return next;
	}

	interlockedDecrement(addr: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return (Atomics.sub(this.getInt32View(), u >>> 2, 1) - 1) | 0;
		}
		const next = (this.mem.readI32(u) - 1) | 0;
		this.mem.writeU32(u, next >>> 0);
		return next;
	}

	interlockedExchange(addr: number, val: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return Atomics.exchange(this.getInt32View(), u >>> 2, val | 0);
		}
		const prev = this.mem.readI32(u);
		this.mem.writeU32(u, val >>> 0);
		return prev;
	}

	interlockedCompareExchange(addr: number, exchange: number, comparand: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return Atomics.compareExchange(this.getInt32View(), u >>> 2, comparand | 0, exchange | 0);
		}
		const prev = this.mem.readI32(u);
		if (prev === (comparand | 0)) {
			this.mem.writeU32(u, exchange >>> 0);
		}
		return prev;
	}

	interlockedExchangeAdd(addr: number, val: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return Atomics.add(this.getInt32View(), u >>> 2, val | 0);
		}
		const prev = this.mem.readI32(u);
		this.mem.writeU32(u, (prev + (val | 0)) >>> 0);
		return prev;
	}

	interlockedAnd(addr: number, val: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return Atomics.and(this.getInt32View(), u >>> 2, val | 0);
		}
		const prev = this.mem.readI32(u);
		this.mem.writeU32(u, (prev & (val | 0)) >>> 0);
		return prev;
	}

	interlockedOr(addr: number, val: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return Atomics.or(this.getInt32View(), u >>> 2, val | 0);
		}
		const prev = this.mem.readI32(u);
		this.mem.writeU32(u, (prev | (val | 0)) >>> 0);
		return prev;
	}

	interlockedXor(addr: number, val: number): number {
		const u = addr >>> 0;
		if (this.canUseGuestAtomics(u)) {
			return Atomics.xor(this.getInt32View(), u >>> 2, val | 0);
		}
		const prev = this.mem.readI32(u);
		this.mem.writeU32(u, (prev ^ (val | 0)) >>> 0);
		return prev;
	}

	// =========================================================================
	// CRITICAL_SECTION (24-byte guest struct, CAS + spin + Atomics.wait/notify)
	// =========================================================================

	initializeCriticalSection(csAddr: number): void {
		this.initializeCriticalSectionAndSpinCount(csAddr, 0);
	}

	initializeCriticalSectionAndSpinCount(csAddr: number, spinCount: number): boolean {
		const base = csAddr >>> 0;
		this.guestAtomicStore(base + CS_DEBUG_INFO, 0);
		this.guestAtomicStore(base + CS_LOCK_COUNT, -1);
		this.guestAtomicStore(base + CS_RECURSION_COUNT, 0);
		this.guestAtomicStore(base + CS_OWNING_THREAD, 0);
		this.guestAtomicStore(base + CS_LOCK_SEMAPHORE, 0);
		this.guestAtomicStore(base + CS_SPIN_COUNT, spinCount & 0x00ff_ffff);
		return true;
	}

	setCriticalSectionSpinCount(csAddr: number, spinCount: number): number {
		const base = csAddr >>> 0;
		return this.interlockedExchange(base + CS_SPIN_COUNT, spinCount & 0x00ff_ffff) >>> 0;
	}

	tryEnterCriticalSection(csAddr: number, tid = this.defaultTid): boolean {
		const base = csAddr >>> 0;
		const callerTid = (tid >>> 0) || 1;

		if ((this.guestAtomicLoad(base + CS_OWNING_THREAD) >>> 0) === callerTid) {
			this.interlockedIncrement(base + CS_RECURSION_COUNT);
			this.interlockedIncrement(base + CS_LOCK_COUNT);
			return true;
		}

		if (this.interlockedCompareExchange(base + CS_LOCK_SEMAPHORE, 1, 0) === 0) {
			this.guestAtomicStore(base + CS_OWNING_THREAD, callerTid | 0);
			this.guestAtomicStore(base + CS_RECURSION_COUNT, 1);
			this.guestAtomicStore(base + CS_LOCK_COUNT, 0);
			return true;
		}
		return false;
	}

	enterCriticalSection(csAddr: number, tid = this.defaultTid): void {
		const base = csAddr >>> 0;
		const callerTid = (tid >>> 0) || 1;

		if (this.tryEnterCriticalSection(base, callerTid)) {
			return;
		}

		// Spin before blocking in worker threads.
		const spinLimit = Math.min(this.guestAtomicLoad(base + CS_SPIN_COUNT) & 0x00ff_ffff, MAX_JS_SPIN_ITERS);
		for (let i = 0; i < spinLimit; i++) {
			if (this.interlockedCompareExchange(base + CS_LOCK_SEMAPHORE, 1, 0) === 0) {
				this.guestAtomicStore(base + CS_OWNING_THREAD, callerTid | 0);
				this.guestAtomicStore(base + CS_RECURSION_COUNT, 1);
				this.guestAtomicStore(base + CS_LOCK_COUNT, 0);
				return;
			}
		}

		while (true) {
			const state = this.guestAtomicLoad(base + CS_LOCK_SEMAPHORE);
			if (state === 2 || this.interlockedCompareExchange(base + CS_LOCK_SEMAPHORE, 2, 1) !== 0) {
				const waitRes = this.waitGuestWordSync(base + CS_LOCK_SEMAPHORE, 2, 50);
				if (waitRes === 'not-allowed') {
					// Browser main thread cannot run synchronous Atomics.wait.
					return;
				}
			}
			if (this.interlockedCompareExchange(base + CS_LOCK_SEMAPHORE, 2, 0) === 0) {
				this.guestAtomicStore(base + CS_OWNING_THREAD, callerTid | 0);
				this.guestAtomicStore(base + CS_RECURSION_COUNT, 1);
				this.guestAtomicStore(base + CS_LOCK_COUNT, 0);
				return;
			}
		}
	}

	async enterCriticalSectionAsync(csAddr: number, tid = this.defaultTid, timeoutMs = INFINITE): Promise<boolean> {
		const base = csAddr >>> 0;
		const callerTid = (tid >>> 0) || 1;

		if (this.tryEnterCriticalSection(base, callerTid)) {
			return true;
		}

		const deadline = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
		while (true) {
			const remaining = deadline === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : deadline - Date.now();
			if (remaining <= 0) return false;

			const state = this.guestAtomicLoad(base + CS_LOCK_SEMAPHORE);
			if (state !== 0) {
				if (state === 1) {
					this.interlockedCompareExchange(base + CS_LOCK_SEMAPHORE, 2, 1);
				}
				const waitRes = await this.waitGuestWordAsync(base + CS_LOCK_SEMAPHORE, 2, remaining);
				if (waitRes === 'timed-out' && this.guestAtomicLoad(base + CS_LOCK_SEMAPHORE) !== 0) {
					return false;
				}
			}
			if (this.interlockedCompareExchange(base + CS_LOCK_SEMAPHORE, 2, 0) === 0) {
				this.guestAtomicStore(base + CS_OWNING_THREAD, callerTid | 0);
				this.guestAtomicStore(base + CS_RECURSION_COUNT, 1);
				this.guestAtomicStore(base + CS_LOCK_COUNT, 0);
				return true;
			}
		}
	}

	leaveCriticalSection(csAddr: number, tid = this.defaultTid): void {
		const base = csAddr >>> 0;
		const callerTid = (tid >>> 0) || 1;
		const owner = this.guestAtomicLoad(base + CS_OWNING_THREAD) >>> 0;
		if (owner === 0 || (owner !== callerTid && tid !== undefined)) {
			return;
		}
		const nextRec = this.guestAtomicLoad(base + CS_RECURSION_COUNT) - 1;
		if (nextRec > 0) {
			this.guestAtomicStore(base + CS_RECURSION_COUNT, nextRec);
			this.interlockedDecrement(base + CS_LOCK_COUNT);
			return;
		}
		this.guestAtomicStore(base + CS_RECURSION_COUNT, 0);
		this.guestAtomicStore(base + CS_OWNING_THREAD, 0);
		this.guestAtomicStore(base + CS_LOCK_COUNT, -1);
		const prevState = this.interlockedExchange(base + CS_LOCK_SEMAPHORE, 0);
		if (prevState === 2) {
			this.guestAtomicNotify(base + CS_LOCK_SEMAPHORE, 1);
		}
	}

	deleteCriticalSection(csAddr: number): void {
		const base = csAddr >>> 0;
		this.guestAtomicStore(base + CS_DEBUG_INFO, 0);
		this.guestAtomicStore(base + CS_LOCK_COUNT, -1);
		this.guestAtomicStore(base + CS_RECURSION_COUNT, 0);
		this.guestAtomicStore(base + CS_OWNING_THREAD, 0);
		const prevState = this.interlockedExchange(base + CS_LOCK_SEMAPHORE, 0);
		this.guestAtomicStore(base + CS_SPIN_COUNT, 0);
		if (prevState === 2) {
			this.guestAtomicNotify(base + CS_LOCK_SEMAPHORE, 0x7fff_ffff);
		}
	}

	// =========================================================================
	// SRWLOCK (4-byte Slim Reader/Writer Lock in guest memory)
	// =========================================================================

	initializeSRWLock(srwAddr: number): void {
		this.guestAtomicStore(srwAddr >>> 0, 0);
	}

	tryAcquireSRWLockExclusive(srwAddr: number): boolean {
		const u = srwAddr >>> 0;
		while (true) {
			const cur = this.guestAtomicLoad(u);
			if ((cur & ~SRW_WAITERS_BIT) !== 0) {
				return false;
			}
			if (this.interlockedCompareExchange(u, cur | SRW_EXCLUSIVE_BIT, cur) === cur) {
				return true;
			}
		}
	}

	acquireSRWLockExclusive(srwAddr: number): void {
		const u = srwAddr >>> 0;
		while (true) {
			const cur = this.guestAtomicLoad(u);
			if ((cur & ~SRW_WAITERS_BIT) === 0) {
				if (this.interlockedCompareExchange(u, cur | SRW_EXCLUSIVE_BIT, cur) === cur) {
					return;
				}
				continue;
			}
			let expected = cur;
			if ((cur & SRW_WAITERS_BIT) === 0) {
				if (this.interlockedCompareExchange(u, cur | SRW_WAITERS_BIT, cur) !== cur) {
					continue;
				}
				expected = cur | SRW_WAITERS_BIT;
			}
			const waitRes = this.waitGuestWordSync(u, expected, 50);
			if (waitRes === 'not-allowed') {
				return;
			}
		}
	}

	async acquireSRWLockExclusiveAsync(srwAddr: number, timeoutMs = INFINITE): Promise<boolean> {
		const u = srwAddr >>> 0;
		const deadline = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
		while (true) {
			const cur = this.guestAtomicLoad(u);
			if ((cur & ~SRW_WAITERS_BIT) === 0) {
				if (this.interlockedCompareExchange(u, cur | SRW_EXCLUSIVE_BIT, cur) === cur) {
					return true;
				}
				continue;
			}
			const remaining = deadline === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : deadline - Date.now();
			if (remaining <= 0) return false;

			let expected = cur;
			if ((cur & SRW_WAITERS_BIT) === 0) {
				if (this.interlockedCompareExchange(u, cur | SRW_WAITERS_BIT, cur) !== cur) {
					continue;
				}
				expected = cur | SRW_WAITERS_BIT;
			}
			const waitRes = await this.waitGuestWordAsync(u, expected, remaining);
			if (waitRes === 'timed-out') {
				return this.tryAcquireSRWLockExclusive(u);
			}
		}
	}

	releaseSRWLockExclusive(srwAddr: number): void {
		const u = srwAddr >>> 0;
		const prev = this.interlockedAnd(u, ~(SRW_EXCLUSIVE_BIT | SRW_WAITERS_BIT));
		if ((prev & SRW_WAITERS_BIT) !== 0) {
			this.guestAtomicNotify(u, 0x7fff_ffff);
		}
	}

	tryAcquireSRWLockShared(srwAddr: number): boolean {
		const u = srwAddr >>> 0;
		while (true) {
			const cur = this.guestAtomicLoad(u);
			if ((cur & SRW_EXCLUSIVE_BIT) !== 0) {
				return false;
			}
			const next = (cur + SRW_SHARED_STEP) | 0;
			if (this.interlockedCompareExchange(u, next, cur) === cur) {
				return true;
			}
		}
	}

	acquireSRWLockShared(srwAddr: number): void {
		const u = srwAddr >>> 0;
		while (true) {
			const cur = this.guestAtomicLoad(u);
			if ((cur & SRW_EXCLUSIVE_BIT) === 0) {
				const next = (cur + SRW_SHARED_STEP) | 0;
				if (this.interlockedCompareExchange(u, next, cur) === cur) {
					return;
				}
				continue;
			}
			let expected = cur;
			if ((cur & SRW_WAITERS_BIT) === 0) {
				if (this.interlockedCompareExchange(u, cur | SRW_WAITERS_BIT, cur) !== cur) {
					continue;
				}
				expected = cur | SRW_WAITERS_BIT;
			}
			const waitRes = this.waitGuestWordSync(u, expected, 50);
			if (waitRes === 'not-allowed') {
				return;
			}
		}
	}

	async acquireSRWLockSharedAsync(srwAddr: number, timeoutMs = INFINITE): Promise<boolean> {
		const u = srwAddr >>> 0;
		const deadline = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
		while (true) {
			const cur = this.guestAtomicLoad(u);
			if ((cur & SRW_EXCLUSIVE_BIT) === 0) {
				const next = (cur + SRW_SHARED_STEP) | 0;
				if (this.interlockedCompareExchange(u, next, cur) === cur) {
					return true;
				}
				continue;
			}
			const remaining = deadline === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : deadline - Date.now();
			if (remaining <= 0) return false;

			let expected = cur;
			if ((cur & SRW_WAITERS_BIT) === 0) {
				if (this.interlockedCompareExchange(u, cur | SRW_WAITERS_BIT, cur) !== cur) {
					continue;
				}
				expected = cur | SRW_WAITERS_BIT;
			}
			const waitRes = await this.waitGuestWordAsync(u, expected, remaining);
			if (waitRes === 'timed-out') {
				return this.tryAcquireSRWLockShared(u);
			}
		}
	}

	releaseSRWLockShared(srwAddr: number): void {
		const u = srwAddr >>> 0;
		while (true) {
			const cur = this.guestAtomicLoad(u);
			const readers = cur >>> 2;
			if (readers === 0) return;
			if (readers === 1) {
				const next = cur & SRW_EXCLUSIVE_BIT;
				if (this.interlockedCompareExchange(u, next, cur) === cur) {
					if ((cur & SRW_WAITERS_BIT) !== 0) {
						this.guestAtomicNotify(u, 0x7fff_ffff);
					}
					return;
				}
			} else {
				const next = (cur - SRW_SHARED_STEP) | 0;
				if (this.interlockedCompareExchange(u, next, cur) === cur) {
					return;
				}
			}
		}
	}

	// =========================================================================
	// CONDITION_VARIABLE (4-byte monotonic sequence word in guest memory)
	// =========================================================================

	initializeConditionVariable(cvAddr: number): void {
		this.guestAtomicStore(cvAddr >>> 0, 0);
	}

	wakeConditionVariable(cvAddr: number): void {
		const u = cvAddr >>> 0;
		this.interlockedIncrement(u);
		this.guestAtomicNotify(u, 1);
	}

	wakeAllConditionVariable(cvAddr: number): void {
		const u = cvAddr >>> 0;
		this.interlockedIncrement(u);
		this.guestAtomicNotify(u, 0x7fff_ffff);
	}

	async sleepConditionVariableCS(
		cvAddr: number,
		csAddr: number,
		timeoutMs = INFINITE,
		tid = this.defaultTid,
	): Promise<boolean> {
		const cv = cvAddr >>> 0;
		const cs = csAddr >>> 0;
		const seq = this.guestAtomicLoad(cv);
		this.leaveCriticalSection(cs, tid);
		let woken = false;
		try {
			if (timeoutMs === 0) {
				woken = this.guestAtomicLoad(cv) !== seq;
			} else {
				const waitTimeout = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : timeoutMs;
				const status = await this.waitGuestWordAsync(cv, seq, waitTimeout);
				woken = status !== 'timed-out' || this.guestAtomicLoad(cv) !== seq;
			}
		} finally {
			await this.enterCriticalSectionAsync(cs, tid, INFINITE);
		}
		return woken;
	}

	sleepConditionVariableCSSync(
		cvAddr: number,
		csAddr: number,
		timeoutMs = INFINITE,
		tid = this.defaultTid,
	): boolean {
		const cv = cvAddr >>> 0;
		const cs = csAddr >>> 0;
		const seq = this.guestAtomicLoad(cv);
		this.leaveCriticalSection(cs, tid);
		let woken = false;
		try {
			if (timeoutMs === 0) {
				woken = this.guestAtomicLoad(cv) !== seq;
			} else {
				const waitTimeout = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : timeoutMs;
				const status = this.waitGuestWordSync(cv, seq, waitTimeout);
				woken = (status !== 'timed-out' && status !== 'not-allowed') || this.guestAtomicLoad(cv) !== seq;
			}
		} finally {
			this.enterCriticalSection(cs, tid);
		}
		return woken;
	}

	async sleepConditionVariableSRW(
		cvAddr: number,
		srwAddr: number,
		timeoutMs = INFINITE,
		flags = 0,
	): Promise<boolean> {
		const cv = cvAddr >>> 0;
		const srw = srwAddr >>> 0;
		const isSharedMode = (flags & CONDITION_VARIABLE_LOCKMODE_SHARED) !== 0;
		const seq = this.guestAtomicLoad(cv);
		if (isSharedMode) {
			this.releaseSRWLockShared(srw);
		} else {
			this.releaseSRWLockExclusive(srw);
		}
		let woken = false;
		try {
			if (timeoutMs === 0) {
				woken = this.guestAtomicLoad(cv) !== seq;
			} else {
				const waitTimeout = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : timeoutMs;
				const status = await this.waitGuestWordAsync(cv, seq, waitTimeout);
				woken = status !== 'timed-out' || this.guestAtomicLoad(cv) !== seq;
			}
		} finally {
			if (isSharedMode) {
				await this.acquireSRWLockSharedAsync(srw, INFINITE);
			} else {
				await this.acquireSRWLockExclusiveAsync(srw, INFINITE);
			}
		}
		return woken;
	}

	sleepConditionVariableSRWSync(
		cvAddr: number,
		srwAddr: number,
		timeoutMs = INFINITE,
		flags = 0,
	): boolean {
		const cv = cvAddr >>> 0;
		const srw = srwAddr >>> 0;
		const isSharedMode = (flags & CONDITION_VARIABLE_LOCKMODE_SHARED) !== 0;
		const seq = this.guestAtomicLoad(cv);
		if (isSharedMode) {
			this.releaseSRWLockShared(srw);
		} else {
			this.releaseSRWLockExclusive(srw);
		}
		let woken = false;
		try {
			if (timeoutMs === 0) {
				woken = this.guestAtomicLoad(cv) !== seq;
			} else {
				const waitTimeout = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : timeoutMs;
				const status = this.waitGuestWordSync(cv, seq, waitTimeout);
				woken = (status !== 'timed-out' && status !== 'not-allowed') || this.guestAtomicLoad(cv) !== seq;
			}
		} finally {
			if (isSharedMode) {
				this.acquireSRWLockShared(srw);
			} else {
				this.acquireSRWLockExclusive(srw);
			}
		}
		return woken;
	}

	// =========================================================================
	// WaitOnAddress / WakeByAddressSingle / WakeByAddressAll
	// =========================================================================

	private bucketForAddress(address: number): number {
		const hashed = Math.imul(address >>> 0, 2654435761) >>> 0;
		return hashed & (this.waitBuckets.length - 1);
	}

	private bucketLoad(bucket: number): number {
		return this.isSharedMemory ? Atomics.load(this.waitBuckets, bucket) : this.waitBuckets[bucket];
	}

	private bucketBumpAndNotify(bucket: number, count: number): void {
		if (this.isSharedMemory) {
			Atomics.add(this.waitBuckets, bucket, 1);
			Atomics.notify(this.waitBuckets, bucket, count);
		} else {
			this.waitBuckets[bucket] = (this.waitBuckets[bucket] + 1) | 0;
		}
		this.notifyJsWaiters(this.bucketWaiters, bucket, count);
	}

	private guestValuesEqual(address: number, compareAddress: number, addressSize: number): boolean {
		const a = address >>> 0;
		const b = compareAddress >>> 0;
		switch (addressSize) {
			case 1:
				return this.mem.readU8(a) === this.mem.readU8(b);
			case 2:
				return this.mem.readU16(a) === this.mem.readU16(b);
			case 4:
				return this.guestAtomicLoad(a) === this.guestAtomicLoad(b);
			case 8:
				return this.mem.readU64(a) === this.mem.readU64(b);
			default:
				return false;
		}
	}

	async waitOnAddress(
		address: number,
		compareAddress: number,
		addressSize: number,
		timeoutMs = INFINITE,
	): Promise<boolean> {
		if (addressSize !== 1 && addressSize !== 2 && addressSize !== 4 && addressSize !== 8) {
			return false;
		}
		const addr = address >>> 0;
		const cmp = compareAddress >>> 0;
		if (!this.guestValuesEqual(addr, cmp, addressSize)) {
			return true;
		}
		if (timeoutMs === 0) {
			return false;
		}

		const bucket = this.bucketForAddress(addr);
		const deadline = timeoutMs === INFINITE ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
		const atomicsAsync = Atomics as AtomicsWithWaitAsync;

		while (true) {
			const seq = this.bucketLoad(bucket);
			if (!this.guestValuesEqual(addr, cmp, addressSize)) {
				return true;
			}
			const remaining = deadline === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : deadline - Date.now();
			if (remaining <= 0) {
				return !this.guestValuesEqual(addr, cmp, addressSize);
			}

			let status: 'ok' | 'not-equal' | 'timed-out';
			if (this.isSharedMemory && typeof atomicsAsync.waitAsync === 'function') {
				const timeoutArg = Number.isFinite(remaining) ? Math.max(0, remaining) : undefined;
				const res = atomicsAsync.waitAsync(this.waitBuckets, bucket, seq, timeoutArg);
				const s = res.async ? await res.value : res.value;
				status = s === 'timed-out' ? 'timed-out' : s === 'not-equal' ? 'not-equal' : 'ok';
			} else {
				status = await this.waitJsQueue(this.bucketWaiters, bucket, remaining);
			}

			if (status === 'ok' || status === 'not-equal') {
				return true;
			}
			if (status === 'timed-out') {
				return !this.guestValuesEqual(addr, cmp, addressSize);
			}
		}
	}

	waitOnAddressSync(
		address: number,
		compareAddress: number,
		addressSize: number,
		timeoutMs = INFINITE,
	): boolean {
		if (addressSize !== 1 && addressSize !== 2 && addressSize !== 4 && addressSize !== 8) {
			return false;
		}
		const addr = address >>> 0;
		const cmp = compareAddress >>> 0;
		if (!this.guestValuesEqual(addr, cmp, addressSize)) {
			return true;
		}
		if (timeoutMs === 0) {
			return false;
		}
		const bucket = this.bucketForAddress(addr);
		const seq = this.bucketLoad(bucket);
		if (!this.guestValuesEqual(addr, cmp, addressSize)) {
			return true;
		}
		if (!this.isSharedMemory) {
			return false;
		}
		try {
			const timeoutArg = timeoutMs === INFINITE ? undefined : Math.max(0, timeoutMs);
			const res = Atomics.wait(this.waitBuckets, bucket, seq, timeoutArg);
			return res === 'ok' || res === 'not-equal' || !this.guestValuesEqual(addr, cmp, addressSize);
		} catch {
			return !this.guestValuesEqual(addr, cmp, addressSize);
		}
	}

	wakeByAddressSingle(address: number): void {
		const bucket = this.bucketForAddress(address >>> 0);
		this.bucketBumpAndNotify(bucket, 1);
	}

	wakeByAddressAll(address: number): void {
		const bucket = this.bucketForAddress(address >>> 0);
		this.bucketBumpAndNotify(bucket, 0x7fff_ffff);
	}

	// =========================================================================
	// Win32 Threadpool API (QueueUserWorkItem & Vista+ TP_WORK)
	// =========================================================================

	createThreadpool(_reserved = 0): number {
		const handle = this.allocHandle();
		this.pools.set(handle, {
			handle,
			minThreads: 1,
			maxThreads: this.processorCount,
			closed: false,
		});
		return handle;
	}

	closeThreadpool(poolHandle: number): boolean {
		const pool = this.pools.get(poolHandle >>> 0);
		if (!pool) return false;
		pool.closed = true;
		this.pools.delete(pool.handle);
		return true;
	}

	createThreadpoolWork(callbackAddr: number, context: number, callbackEnviron = 0): number {
		const handle = this.allocHandle();
		const poolHandle = callbackEnviron !== 0 && this.pools.has(callbackEnviron >>> 0) ? callbackEnviron >>> 0 : 0;
		this.works.set(handle, {
			handle,
			poolHandle,
			callbackAddr: callbackAddr >>> 0,
			context: context >>> 0,
			callbackEnviron: callbackEnviron >>> 0,
			pendingCount: 0,
			completedCount: 0,
			closed: false,
			waiters: [],
		});
		return handle;
	}

	submitThreadpoolWork(workHandle: number): boolean {
		const work = this.works.get(workHandle >>> 0);
		if (!work || work.closed) return false;
		work.pendingCount++;
		const item: QueuedWorkItem = {
			workId: this.nextWorkId++,
			workHandle: work.handle,
			poolHandle: work.poolHandle,
			callbackAddr: work.callbackAddr,
			context: work.context,
			flags: WT_EXECUTEDEFAULT,
			cancelled: false,
		};
		this.workQueue.push(item);
		this.pumpWorkQueue();
		return true;
	}

	async waitForThreadpoolWorkCallbacks(workHandle: number, cancelPending = false): Promise<void> {
		const work = this.works.get(workHandle >>> 0);
		if (!work) return;
		if (cancelPending) {
			for (let i = this.workQueue.length - 1; i >= 0; i--) {
				const item = this.workQueue[i];
				if (item.workHandle === work.handle) {
					item.cancelled = true;
					this.workQueue.splice(i, 1);
					work.pendingCount = Math.max(0, work.pendingCount - 1);
				}
			}
		}
		if (work.pendingCount <= 0) {
			return;
		}
		await new Promise<void>((resolve) => {
			work.waiters.push(resolve);
		});
	}

	closeThreadpoolWork(workHandle: number): boolean {
		const work = this.works.get(workHandle >>> 0);
		if (!work) return false;
		work.closed = true;
		for (const waiter of work.waiters.splice(0)) {
			waiter();
		}
		this.works.delete(work.handle);
		return true;
	}

	queueUserWorkItem(callbackAddr: number, context: number, flags = WT_EXECUTEDEFAULT): boolean {
		const item: QueuedWorkItem = {
			workId: this.nextWorkId++,
			workHandle: 0,
			poolHandle: 0,
			callbackAddr: callbackAddr >>> 0,
			context: context >>> 0,
			flags: flags >>> 0,
			cancelled: false,
		};
		this.workQueue.push(item);
		this.pumpWorkQueue();
		return true;
	}

	getWorkStats(workHandle: number): { pendingCount: number; completedCount: number } | null {
		const work = this.works.get(workHandle >>> 0);
		if (!work) return null;
		return { pendingCount: work.pendingCount, completedCount: work.completedCount };
	}

	get activeWorkerCount(): number {
		return this.workerPool.length;
	}

	private tryAcquireWorker(): PooledWorkWorker | null {
		if (!this.sharedWorkersEnabled) return null;
		const idle = this.workerPool.find((w) => !w.busy);
		if (idle) return idle;
		if (this.workerPool.length >= this.processorCount) return null;

		const factory: WorkerFactory | null =
			this.workerFactory ??
			(this.workerScriptUrl && typeof Worker === 'function'
				? (url: string) => new Worker(url, { type: 'module' }) as unknown as WorkerLike
				: null);
		if (!factory) return null;

		try {
			const workerId = this.workerPool.length;
			const worker = factory(this.workerScriptUrl ?? '');
			const mailbox = new SyscallMailbox();
			const pooled: PooledWorkWorker = {
				workerId,
				worker,
				busy: false,
				activeWorkId: null,
				activeWorkHandle: 0,
				mailbox,
			};
			if (worker.addEventListener) {
				worker.addEventListener('message', (ev) => {
					const data = ev.data as { type?: string; workId?: number } | null;
					if (data && data.type === 'work-done' && typeof data.workId === 'number') {
						this.finishWorkerWork(pooled, data.workId);
					}
				});
			}
			worker.postMessage({
				type: 'init',
				workerId,
				processorCount: this.processorCount,
				wasmMemory: this.mem.wasmMemory,
				futexBuffer: this.futexBuffer,
				waitBucketBuffer: this.waitBucketBuffer,
				mailboxBuffer: mailbox.buffer,
			});
			this.workerPool.push(pooled);
			return pooled;
		} catch {
			return null;
		}
	}

	private finishWorkerWork(pooled: PooledWorkWorker, workId: number): void {
		const item = this.activeWorkItems.get(workId);
		this.activeWorkItems.delete(workId);
		pooled.busy = false;
		pooled.activeWorkId = null;
		pooled.activeWorkHandle = 0;
		if (item) {
			this.markWorkItemCompleted(item.workHandle);
		}
		this.pumpWorkQueue();
	}

	private markWorkItemCompleted(workHandle: number): void {
		if (workHandle === 0) return;
		const work = this.works.get(workHandle);
		if (!work) return;
		work.completedCount++;
		work.pendingCount = Math.max(0, work.pendingCount - 1);
		if (work.pendingCount === 0 && work.waiters.length > 0) {
			for (const waiter of work.waiters.splice(0)) {
				waiter();
			}
		}
	}

	private nextProcessorForMask(mask: number): number {
		const validMask = (mask & this.processAffinityMask) >>> 0 || this.processAffinityMask;
		for (let i = 0; i < this.processorCount; i++) {
			const core = (this.roundRobinCore + i) % this.processorCount;
			if ((validMask & (1 << core)) !== 0) {
				this.roundRobinCore = (core + 1) % this.processorCount;
				return core;
			}
		}
		return 0;
	}

	private pumpWorkQueue(): void {
		// Dispatch onto pooled Web Workers when SharedArrayBuffer + Workers are active.
		while (this.workQueue.length > 0 && this.sharedWorkersEnabled) {
			const worker = this.tryAcquireWorker();
			if (!worker) break;
			const item = this.workQueue.shift()!;
			if (item.cancelled) continue;
			worker.busy = true;
			worker.activeWorkId = item.workId;
			worker.activeWorkHandle = item.workHandle;
			worker.mailbox.reset();
			this.activeWorkItems.set(item.workId, item);
			worker.worker.postMessage({
				type: 'run-work',
				workId: item.workId,
				workHandle: item.workHandle,
				poolHandle: item.poolHandle,
				callbackAddr: item.callbackAddr,
				context: item.context,
				flags: item.flags,
				processorNumber: worker.workerId,
			});
		}

		// Cooperative time-sliced fallback when Web Workers are unavailable or disabled.
		if (!this.sharedWorkersEnabled && this.workQueue.length > 0 && !this.cooperativePumpScheduled) {
			this.cooperativePumpScheduled = true;
			queueMicrotask(() => {
				void this.runCooperativeSlice();
			});
		}
	}

	private async runCooperativeSlice(): Promise<void> {
		this.cooperativePumpScheduled = false;
		const batchSize = Math.min(this.workQueue.length, this.processorCount);
		const batch: QueuedWorkItem[] = [];
		for (let i = 0; i < batchSize; i++) {
			const item = this.workQueue.shift();
			if (item && !item.cancelled) {
				batch.push(item);
			}
		}

		for (const item of batch) {
			const processorNumber = this.nextProcessorForMask(this.processAffinityMask);
			const req: WorkExecutionRequest = {
				workId: item.workId,
				workHandle: item.workHandle,
				poolHandle: item.poolHandle,
				callbackAddr: item.callbackAddr,
				context: item.context,
				flags: item.flags,
				processorNumber,
			};
			try {
				if (this.workRunner) {
					await this.workRunner(req);
				}
			} finally {
				this.markWorkItemCompleted(item.workHandle);
			}
		}

		if (this.workQueue.length > 0 && !this.cooperativePumpScheduled) {
			this.cooperativePumpScheduled = true;
			setTimeout(() => {
				void this.runCooperativeSlice();
			}, 0);
		}
	}

	getWorkerMailboxes(): SyscallMailbox[] {
		return this.workerPool.filter((w) => w.busy).map((w) => w.mailbox);
	}

	serviceWorkerSyscalls(handler: (req: SyscallRequest) => SyscallResponse): number {
		let serviced = 0;
		for (const w of this.workerPool) {
			if (w.mailbox.servicePendingSyscall(handler)) {
				serviced++;
			}
		}
		return serviced;
	}

	// =========================================================================
	// Affinity Masks & Logical Processor Information
	// =========================================================================

	setThreadAffinityMask(threadHandle: number, affinityMask: number): number {
		const mask = affinityMask >>> 0;
		if (mask === 0 || (mask & ~this.processAffinityMask) !== 0) {
			return 0;
		}
		const h = threadHandle >>> 0;
		const prev = this.threadAffinityMasks.get(h) ?? this.processAffinityMask;
		this.threadAffinityMasks.set(h, mask);
		// Pick lowest set bit as the thread's assigned processor.
		for (let core = 0; core < this.processorCount; core++) {
			if ((mask & (1 << core)) !== 0) {
				this.threadProcessorMap.set(h, core);
				break;
			}
		}
		return prev >>> 0;
	}

	getThreadAffinityMask(threadHandle: number): number {
		return (this.threadAffinityMasks.get(threadHandle >>> 0) ?? this.processAffinityMask) >>> 0;
	}

	setProcessAffinityMask(processAffinityMask: number): boolean {
		const mask = processAffinityMask >>> 0;
		if (mask === 0 || (mask & ~this.systemAffinityMask) !== 0) {
			return false;
		}
		this.processAffinityMask = mask;
		for (const [h, threadMask] of this.threadAffinityMasks.entries()) {
			const clamped = (threadMask & mask) >>> 0;
			this.threadAffinityMasks.set(h, clamped !== 0 ? clamped : mask);
		}
		return true;
	}

	getProcessAffinityMask(): { processAffinityMask: number; systemAffinityMask: number } {
		return {
			processAffinityMask: this.processAffinityMask >>> 0,
			systemAffinityMask: this.systemAffinityMask >>> 0,
		};
	}

	getCurrentProcessorNumber(threadKey = this.defaultTid): number {
		const key = threadKey >>> 0;
		const assigned = this.threadProcessorMap.get(key);
		if (assigned !== undefined && assigned < this.processorCount) {
			return assigned;
		}
		return (key >>> 2) % this.processorCount;
	}

	getLogicalProcessorInformation(): LogicalProcessorInfo[] {
		const entries: LogicalProcessorInfo[] = [];
		const allMask = this.systemAffinityMask;

		for (let core = 0; core < this.processorCount; core++) {
			const coreMask = (1 << core) >>> 0;
			entries.push({
				processorMask: coreMask,
				relationship: RELATION_PROCESSOR_CORE,
				flags: 0,
			});
			entries.push({
				processorMask: coreMask,
				relationship: RELATION_CACHE,
				cache: { level: 1, associativity: 8, lineSize: 64, size: 32 * 1024, type: CACHE_DATA },
			});
			entries.push({
				processorMask: coreMask,
				relationship: RELATION_CACHE,
				cache: { level: 1, associativity: 8, lineSize: 64, size: 32 * 1024, type: CACHE_INSTRUCTION },
			});
			entries.push({
				processorMask: coreMask,
				relationship: RELATION_CACHE,
				cache: { level: 2, associativity: 8, lineSize: 64, size: 256 * 1024, type: CACHE_UNIFIED },
			});
		}

		// Shared L3 cache, NUMA node 0, and single physical processor package.
		entries.push({
			processorMask: allMask,
			relationship: RELATION_CACHE,
			cache: {
				level: 3,
				associativity: 16,
				lineSize: 64,
				size: this.processorCount * 2 * 1024 * 1024,
				type: CACHE_UNIFIED,
			},
		});
		entries.push({
			processorMask: allMask,
			relationship: RELATION_NUMA_NODE,
			numaNodeNumber: 0,
		});
		entries.push({
			processorMask: allMask,
			relationship: RELATION_PROCESSOR_PACKAGE,
		});

		return entries;
	}

	writeLogicalProcessorInformation(
		bufAddr: number,
		bufByteLen: number,
	): { ok: boolean; requiredBytes: number; count: number } {
		const entries = this.getLogicalProcessorInformation();
		const requiredBytes = entries.length * SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE;
		if (bufAddr === 0 || (bufByteLen >>> 0) < requiredBytes) {
			return { ok: false, requiredBytes, count: entries.length };
		}
		let cursor = bufAddr >>> 0;
		for (const entry of entries) {
			this.mem.zero(cursor, SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE);
			this.mem.writeU32(cursor + 0x00, entry.processorMask >>> 0);
			this.mem.writeU32(cursor + 0x04, entry.relationship >>> 0);
			if (entry.relationship === RELATION_PROCESSOR_CORE) {
				this.mem.writeU8(cursor + 0x08, (entry.flags ?? 0) & 0xff);
			} else if (entry.relationship === RELATION_NUMA_NODE) {
				this.mem.writeU32(cursor + 0x08, (entry.numaNodeNumber ?? 0) >>> 0);
			} else if (entry.relationship === RELATION_CACHE && entry.cache) {
				this.mem.writeU8(cursor + 0x08, entry.cache.level & 0xff);
				this.mem.writeU8(cursor + 0x09, entry.cache.associativity & 0xff);
				this.mem.writeU16(cursor + 0x0a, entry.cache.lineSize & 0xffff);
				this.mem.writeU32(cursor + 0x0c, entry.cache.size >>> 0);
				this.mem.writeU32(cursor + 0x10, entry.cache.type >>> 0);
			}
			cursor = (cursor + SYSTEM_LOGICAL_PROCESSOR_INFORMATION_SIZE) >>> 0;
		}
		return { ok: true, requiredBytes, count: entries.length };
	}

	dispose(): void {
		for (const w of this.workerPool) {
			try {
				w.worker.terminate();
			} catch {
				// Ignore termination errors during pool shutdown.
			}
		}
		this.workerPool.length = 0;
		this.workQueue.length = 0;
		this.activeWorkItems.clear();
		for (const work of this.works.values()) {
			work.pendingCount = 0;
			for (const waiter of work.waiters.splice(0)) {
				waiter();
			}
		}
		this.works.clear();
		this.pools.clear();
	}
}
