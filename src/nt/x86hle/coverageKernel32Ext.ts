// kernel32 and ntdll exports that no other handler takes: timer queues, waitable timers,
// wait registration, thread context, resource enumeration and update, backup streams,
// calendars, NLS and console reads.
//
// Timers run on the guest clock (real time plus what Sleep has skipped). A waitable
// timer is an event in the thread manager that signals itself at its due time; timer
// queue timers, registered waits and thread pool callbacks each run on a cooperative
// guest thread whose start address is the PoolWorker thunk below: it fires the guest
// callback when due and otherwise yields the thread, so the scheduler polls it once a
// slice. A wait that nothing else can satisfy moves the guest clock to the next due
// time (GuestTimerHooks in threading.ts). Waitable timer completion routines are not
// queued: the HLE has no APC delivery (QueueUserAPC succeeds without queueing), so a
// timer set with one still signals but its routine never runs.

import { CoverageCall, def, defBoth, type CoverageHost } from './apiCoverageCore';
import { guestTimeline } from './antiVm';
import { type Win32ThreadManager, type ManagedThread } from './threading';
import { getWin32FallbackBehavior, lookupWin32StdcallArgCount } from './win32ApiCatalog';
import { localeByLcid, localeByName } from './coverageKernel32';
import { PEB_ADDR } from './memory';
import { HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, regClose, regOpen, regWriteSz } from './coveragePowrprof';

const K32 = ['kernel32.dll', 'kernelbase.dll'];
const NT = 'ntdll.dll';
const VK = 'vibe-k32.dll';

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_INVALID_HANDLE = 6;
const ERROR_NOT_ENOUGH_MEMORY = 8;
const ERROR_INVALID_DATA = 13;
const ERROR_NOT_SUPPORTED = 50;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_PROC_NOT_FOUND = 127;
const ERROR_SEEK = 25;
const ERROR_BAD_EXE_FORMAT = 193;
const ERROR_ALREADY_EXISTS = 183;
const ERROR_IO_PENDING = 997;
const ERROR_RESOURCE_DATA_NOT_FOUND = 1812;
const ERROR_RESOURCE_TYPE_NOT_FOUND = 1813;
const ERROR_RESOURCE_NAME_NOT_FOUND = 1814;
const INFINITE = 0xffff_ffff;
const INVALID_HANDLE_VALUE = 0xffff_ffff;
const WT_EXECUTEONLYONCE = 0x8;
const WAIT_OBJECT_0 = 0;
const WAIT_TIMEOUT = 0x102;
const WAIT_FAILED = 0xffff_ffff;

const STATUS_SUCCESS = 0;
const STATUS_TIMEOUT = 0x102;
const STATUS_NO_MORE_ENTRIES = 0x8000_001a;
const STATUS_INFO_LENGTH_MISMATCH = 0xc000_0004;
const STATUS_INVALID_HANDLE = 0xc000_0008;
const STATUS_INVALID_PARAMETER = 0xc000_000d;
const STATUS_BUFFER_TOO_SMALL = 0xc000_0023;
const STATUS_OBJECT_TYPE_MISMATCH = 0xc000_0024;
const STATUS_OBJECT_NAME_NOT_FOUND = 0xc000_0034;
const STATUS_OBJECT_PATH_NOT_FOUND = 0xc000_003a;
const STATUS_INVALID_IMAGE_FORMAT = 0xc000_007b;
const STATUS_RESOURCE_DATA_NOT_FOUND = 0xc000_0089;
const STATUS_RESOURCE_TYPE_NOT_FOUND = 0xc000_008a;
const STATUS_RESOURCE_NAME_NOT_FOUND = 0xc000_008b;
const STATUS_RESOURCE_LANG_NOT_FOUND = 0xc000_0204;
const STATUS_NOT_FOUND = 0xc000_0225;
const STATUS_INVALID_SIGNING_LEVEL = 0xc000_0428;

// ---------------------------------------------------------------------------
// host internals the timers and thread calls need

interface HostInternals {
	threads: Win32ThreadManager;
	virtualTimeOffsetMs?: number;
	audio?: { advanceVirtualTime?: (ms: number) => void };
	yieldCooperativeThread: boolean;
	yieldMainThread?: boolean;
	inCooperativeThread: boolean;
	callbackDepth?: number;
	exited: boolean;
	exitCode: number;
	conhost?: { width: number; bufferRows: number; chars: Uint16Array; attrs: Uint16Array };
	isConsoleOutputHandle?: (h: number) => boolean;
}
const hostOf = (c: CoverageCall): HostInternals => c.host as unknown as HostInternals;
const threadsOf = (c: CoverageCall): Win32ThreadManager => hostOf(c).threads;

// guest clock in ms: reads guestTimeline.millis() (same monotonic clock as GetTickCount) with
// zero wall-clock drift, syncing any virtualTimeOffsetMs added outside advanceClock (e.g. Sleep).
const lastSyncedOffsets = new WeakMap<CoverageHost, number>();
const syncGuestClock = (host: CoverageHost): void => {
	const h = host as unknown as HostInternals;
	const offset = h.virtualTimeOffsetMs ?? 0;
	const last = lastSyncedOffsets.get(host) ?? 0;
	if (offset > last) {
		guestTimeline.advanceMillis(offset - last);
		lastSyncedOffsets.set(host, offset);
	}
};
const guestNow = (host: CoverageHost): number => {
	syncGuestClock(host);
	return Number(guestTimeline.millis());
};
const advanceClock = (host: CoverageHost, ms: number): void => {
	const h = host as unknown as HostInternals;
	const next = (h.virtualTimeOffsetMs ?? 0) + ms;
	h.virtualTimeOffsetMs = next;
	lastSyncedOffsets.set(host, next);
	h.audio?.advanceVirtualTime?.(ms);
	guestTimeline.advanceMillis(ms);
};

interface SyncView {
	kind: 'event' | 'mutex';
	manualReset?: boolean;
	futexSlot: number;
}
const syncObject = (tm: Win32ThreadManager, h: number): SyncView | undefined =>
	(tm as unknown as { syncObjects: Map<number, SyncView> }).syncObjects.get(h >>> 0);
const futexValue = (tm: Win32ThreadManager, slot: number): number => tm.futex[slot] | 0;

// ---------------------------------------------------------------------------
// timer state per thread manager

interface WaitableTimer {
	due: number | null;
	period: number;
}
interface Job {
	id: number;
	kind: 'timer' | 'wait' | 'once';
	callback: number;
	param: number;
	flags: number;
	queue: number;
	// timer: next due time; wait: deadline of the timeout (null for INFINITE)
	due: number | null;
	period: number;
	waitHandle: number;
	timeout: number;
	deleted: boolean;
	running: boolean;
	worker: boolean;
	completionEvent: number;
	unregistered?: boolean;
}
interface TimerState {
	host: CoverageHost;
	timers: Map<number, WaitableTimer>;
	jobs: Map<number, Job>;
	queues: Set<number>;
	completedWaits: Set<number>;
	nextId: number;
}
const states = new WeakMap<Win32ThreadManager, TimerState>();

export interface SerializedTimerPoolState {
	nextId: number;
	queues: number[];
	completedWaits: number[];
	timers: Array<[number, WaitableTimer]>;
	jobs: Array<[number, Job]>;
}

export function serializeTimerPoolState(tm: Win32ThreadManager): SerializedTimerPoolState | null {
	const s = states.get(tm);
	if (!s) return null;
	return {
		nextId: s.nextId >>> 0,
		queues: [...s.queues],
		completedWaits: [...s.completedWaits],
		timers: [...s.timers.entries()].map(([h, t]) => [h >>> 0, { due: t.due, period: t.period }]),
		jobs: [...s.jobs.entries()].map(([id, j]) => [id >>> 0, { ...j }]),
	};
}

export function restoreTimerPoolState(
	tm: Win32ThreadManager,
	host: CoverageHost,
	src: SerializedTimerPoolState | null | undefined,
): void {
	if (!src) return;
	const s: TimerState = {
		host,
		timers: new Map(src.timers.map(([h, t]) => [h >>> 0, { due: t.due, period: t.period }])),
		jobs: new Map(src.jobs.map(([id, j]) => [id >>> 0, { ...j, id: id >>> 0 }])),
		queues: new Set(src.queues.map((q) => q >>> 0)),
		completedWaits: new Set(src.completedWaits.map((w) => w >>> 0)),
		nextId: src.nextId >>> 0,
	};
	states.set(tm, s);
	if (typeof tm.setTimerHooks === 'function') {
		tm.setTimerHooks({
			poll: () => pollTimers(tm, s),
			advance: (ms: number) => {
				const now = guestNow(s.host);
				let next = Number.POSITIVE_INFINITY;
				for (const t of s.timers.values()) if (t.due !== null) next = Math.min(next, t.due);
				for (const j of s.jobs.values()) if (!j.deleted && !j.running && j.worker && j.due !== null) next = Math.min(next, j.due);
				if (next === Number.POSITIVE_INFINITY) return 0;
				const step = Math.max(1, Math.ceil(next - now));
				if (step > ms) return 0;
				advanceClock(s.host, step);
				return step;
			},
		});
	}
}

function timerState(c: CoverageCall): TimerState {
	const tm = threadsOf(c);
	let st = states.get(tm);
	if (st) return st;
	const s: TimerState = {
		host: c.host,
		timers: new Map(),
		jobs: new Map(),
		queues: new Set(),
		completedWaits: new Set(),
		nextId: 0x7e20_0004,
	};
	st = s;
	states.set(tm, s);
	if (typeof tm.setTimerHooks === 'function') {
		tm.setTimerHooks({
			poll: () => pollTimers(tm, s),
			advance: (ms: number) => {
				const now = guestNow(s.host);
				let next = Number.POSITIVE_INFINITY;
				for (const t of s.timers.values()) if (t.due !== null) next = Math.min(next, t.due);
				for (const j of s.jobs.values()) if (!j.deleted && !j.running && j.worker && j.due !== null) next = Math.min(next, j.due);
				if (next === Number.POSITIVE_INFINITY) return 0;
				// something already due still needs its thread run: a token step lets the waiter do that
				const step = Math.max(1, Math.ceil(next - now));
				if (step > ms) return 0;
				advanceClock(s.host, step);
				return step;
			},
		});
	}
	return s;
}

// due waitable timers signal; a periodic one moves to its next due time past now
function pollTimers(tm: Win32ThreadManager, s: TimerState): void {
	if (s.timers.size === 0) return;
	const now = guestNow(s.host);
	for (const [h, t] of s.timers) {
		if (!tm.hasHandle(h)) {
			s.timers.delete(h);
			continue;
		}
		if (t.due === null || now < t.due) continue;
		tm.setEvent(h);
		t.due = t.period > 0 ? t.due + t.period * (Math.floor((now - t.due) / t.period) + 1) : null;
	}
}

const newId = (s: TimerState): number => {
	const id = s.nextId;
	s.nextId += 4;
	return id;
};

async function startWorker(c: CoverageCall, job: Job): Promise<boolean> {
	if (job.worker) return true;
	const thunk = c.host.imports.register(VK, 'PoolWorker').thunkAddr;
	const h = await c.callHle('kernel32.dll', 'CreateThread', [0, 0, thunk, job.id, 0, 0]);
	if (h === 0) return false;
	job.worker = true;
	// the thread keeps running after its handle closes
	await c.callHle('kernel32.dll', 'CloseHandle', [h]);
	return true;
}

// leaves EIP on the thunk with the frame untouched: the scheduler resumes the thread here
const yieldThread = (c: CoverageCall): void => {
	hostOf(c).yieldCooperativeThread = true;
	c.returned = true;
};

async function runCallback(c: CoverageCall, s: TimerState, job: Job, args: number[]): Promise<void> {
	job.running = true;
	try {
		await c.callGuest(job.callback, args);
	} finally {
		job.running = false;
	}
	if (job.deleted && job.completionEvent !== 0) {
		await c.callHle('kernel32.dll', 'SetEvent', [job.completionEvent]);
		job.completionEvent = 0;
	}
	if (job.deleted) {
		s.jobs.delete(job.id);
		if (job.kind === 'wait' && !job.unregistered) s.completedWaits.add(job.id);
	}
}

// PoolWorker(job id): the start routine of every pool thread
def(VK, 'PoolWorker', 1, async (c) => {
	const s = timerState(c);
	const job = s.jobs.get(c.arg(0));
	const exit = (): void => {
		if (job) job.worker = false;
		c.ret(0);
	};
	if (!job || job.deleted) return exit();
	const now = guestNow(c.host);
	if (job.kind === 'once') {
		job.deleted = true;
		const instance = c.scratch(16);
		try {
			await runCallback(c, s, job, [instance, job.param]);
		} finally {
			c.mem.heapFree(instance);
		}
		return exit();
	}
	if (job.kind === 'timer') {
		if (job.due === null) return exit();
		if (now < job.due) return yieldThread(c);
		const fired = job.due;
		job.due = job.period > 0 && !(job.flags & WT_EXECUTEONLYONCE) ? fired + job.period * (Math.floor((now - fired) / job.period) + 1) : null;
		await runCallback(c, s, job, [job.param, 1]);
		if (job.deleted || job.due === null) return exit();
		return yieldThread(c);
	}
	// registered wait: the object, else the timeout
	const r = await threadsOf(c).waitForSingleObject(job.waitHandle, 0, threadsOf(c).getCurrentTid());
	if (r === WAIT_FAILED) {
		job.deleted = true;
		s.jobs.delete(job.id);
		if (!job.unregistered) s.completedWaits.add(job.id);
		return exit();
	}
	let timedOut = false;
	if (r !== WAIT_OBJECT_0) {
		if (job.due === null || now < job.due) return yieldThread(c);
		timedOut = true;
	}
	const once = (job.flags & WT_EXECUTEONLYONCE) !== 0;
	if (once) job.deleted = true;
	await runCallback(c, s, job, [job.param, timedOut ? 1 : 0]);
	if (once || job.deleted) return exit();
	job.due = job.timeout === INFINITE ? null : guestNow(c.host) + job.timeout;
	yieldThread(c);
});

// ---------------------------------------------------------------------------
// timer queues

def(K32, 'CreateTimerQueue', 0, (c) => {
	const s = timerState(c);
	const q = newId(s);
	s.queues.add(q);
	c.ret(q);
});

// CreateTimerQueueTimer(PHANDLE, queue, callback, param, DueTime ms, Period ms, flags)
def(K32, 'CreateTimerQueueTimer', 7, async (c) => {
	const [ph, queue, cb, param, due, period, flags] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (ph === 0 || cb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(ph, 0);
	const s = timerState(c);
	if (queue !== 0 && !s.queues.has(queue)) return c.fail(ERROR_INVALID_HANDLE);
	const job: Job = {
		id: newId(s),
		kind: 'timer',
		callback: cb,
		param,
		flags,
		queue,
		due: due === INFINITE ? null : guestNow(c.host) + due,
		period,
		waitHandle: 0,
		timeout: 0,
		deleted: false,
		running: false,
		worker: false,
		completionEvent: 0,
	};
	s.jobs.set(job.id, job);
	if (job.due !== null && !(await startWorker(c, job))) {
		s.jobs.delete(job.id);
		return c.fail(ERROR_NOT_ENOUGH_MEMORY);
	}
	c.mem.writeU32(ph, job.id);
	c.ok();
});

def(K32, 'ChangeTimerQueueTimer', 4, async (c) => {
	const s = timerState(c);
	const job = s.jobs.get(c.arg(1));
	if (!job || job.kind !== 'timer' || job.deleted) return c.fail(ERROR_INVALID_PARAMETER);
	job.due = c.arg(2) === INFINITE ? null : guestNow(c.host) + c.arg(2);
	job.period = c.arg(3);
	if (job.due !== null) await startWorker(c, job);
	c.ok();
});

// deletes one timer job; a callback still running finishes first (STATUS_PENDING for a
// non-blocking delete, which kernel32 reports as ERROR_IO_PENDING)
async function deleteJob(c: CoverageCall, s: TimerState, job: Job, completion: number): Promise<boolean> {
	job.deleted = true;
	job.unregistered = true;
	job.due = null;
	if (job.running) {
		if (completion !== 0 && completion !== INVALID_HANDLE_VALUE) job.completionEvent = completion;
		return completion === INVALID_HANDLE_VALUE;
	}
	s.jobs.delete(job.id);
	if (completion !== 0 && completion !== INVALID_HANDLE_VALUE) await c.callHle('kernel32.dll', 'SetEvent', [completion]);
	return true;
}

def(K32, 'DeleteTimerQueueTimer', 3, async (c) => {
	const s = timerState(c);
	const job = s.jobs.get(c.arg(1));
	if (!job || job.kind !== 'timer' || job.deleted) return c.fail(ERROR_INVALID_PARAMETER);
	if (!(await deleteJob(c, s, job, c.arg(2)))) return c.fail(ERROR_IO_PENDING);
	c.ok();
});
def(K32, 'CancelTimerQueueTimer', 2, async (c) => {
	const s = timerState(c);
	const job = s.jobs.get(c.arg(1));
	if (!job || job.kind !== 'timer' || job.deleted) return c.fail(ERROR_INVALID_PARAMETER);
	if (!(await deleteJob(c, s, job, 0))) return c.fail(ERROR_IO_PENDING);
	c.ok();
});

async function deleteQueue(c: CoverageCall, queue: number, completion: number): Promise<void> {
	const s = timerState(c);
	if (queue === 0 || !s.queues.has(queue)) return c.fail(ERROR_INVALID_HANDLE);
	s.queues.delete(queue);
	let pending = false;
	for (const job of [...s.jobs.values()]) {
		if (job.queue !== queue || job.deleted) continue;
		if (!(await deleteJob(c, s, job, completion === INVALID_HANDLE_VALUE ? INVALID_HANDLE_VALUE : 0))) pending = true;
	}
	if (completion !== 0 && completion !== INVALID_HANDLE_VALUE) await c.callHle('kernel32.dll', 'SetEvent', [completion]);
	if (pending) return c.fail(ERROR_IO_PENDING);
	c.ok();
}
def(K32, 'DeleteTimerQueueEx', 2, (c) => deleteQueue(c, c.arg(0), c.arg(1)));
def(K32, 'DeleteTimerQueue', 1, (c) => deleteQueue(c, c.arg(0), 0));

// ---------------------------------------------------------------------------
// waitable timers

// CreateWaitableTimer(attributes, bManualReset, name): an event of the thread manager
def(K32, ['CreateWaitableTimerA', 'CreateWaitableTimerW'], 3, (c) => {
	const tm = threadsOf(c);
	const s = timerState(c);
	const name = c.arg(2) !== 0 ? c.argStr(2) : '';
	const key = name ? `waitabletimer\\${name}` : null;
	const before = new Set(s.timers.keys());
	const h = tm.createEvent(c.arg(1) !== 0, false, key);
	if (before.has(h)) {
		c.mem.setLastError(ERROR_ALREADY_EXISTS);
		return c.ret(h);
	}
	s.timers.set(h, { due: null, period: 0 });
	c.mem.setLastError(0);
	c.ret(h);
});

// SetWaitableTimer(h, LARGE_INTEGER* due, period ms, completion routine, arg, fResume):
// negative due is relative in 100 ns units, positive an absolute UTC FILETIME
def(K32, 'SetWaitableTimer', 6, (c) => {
	const s = timerState(c);
	const h = c.arg(0);
	const t = s.timers.get(h);
	if (!t || !threadsOf(c).hasHandle(h)) return c.fail(ERROR_INVALID_HANDLE);
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const due = c.mem.readI64(c.arg(1));
	const now = guestNow(c.host);
	if (due < 0n) t.due = now + Number(-due / 10000n);
	else {
		const absMs = Number((due - 116444736000000000n) / 10000n);
		t.due = now + Math.max(0, absMs - Date.now());
	}
	t.period = c.argI(2) > 0 ? c.argI(2) : 0;
	// setting a timer clears its signal
	threadsOf(c).resetEvent(h);
	pollTimers(threadsOf(c), s);
	// no wake-from-suspend support: the timer is set and the caller told so
	c.mem.setLastError(c.arg(5) !== 0 ? ERROR_NOT_SUPPORTED : 0);
	c.ret(1);
});

def(K32, 'CancelWaitableTimer', 1, (c) => {
	const t = timerState(c).timers.get(c.arg(0));
	if (!t || !threadsOf(c).hasHandle(c.arg(0))) return c.fail(ERROR_INVALID_HANDLE);
	t.due = null;
	c.ok();
});

// ---------------------------------------------------------------------------
// registered waits and pool callbacks

// RegisterWaitForSingleObject(PHANDLE, hObject, callback, context, ms, flags)
def(K32, 'RegisterWaitForSingleObject', 6, async (c) => {
	const [ph, obj, cb, ctx, ms, flags] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (ph === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(ph, 0);
	if (!threadsOf(c).hasHandle(obj)) return c.fail(ERROR_INVALID_HANDLE);
	if (cb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = timerState(c);
	const job: Job = {
		id: newId(s),
		kind: 'wait',
		callback: cb,
		param: ctx,
		flags,
		queue: 0,
		due: ms === INFINITE ? null : guestNow(c.host) + ms,
		period: 0,
		waitHandle: obj,
		timeout: ms,
		deleted: false,
		running: false,
		worker: false,
		completionEvent: 0,
	};
	s.jobs.set(job.id, job);
	if (!(await startWorker(c, job))) {
		s.jobs.delete(job.id);
		return c.fail(ERROR_NOT_ENOUGH_MEMORY);
	}
	c.mem.writeU32(ph, job.id);
	c.ok();
});

async function unregisterWait(c: CoverageCall, h: number, completion: number, exStyle: boolean): Promise<void> {
	const s = timerState(c);
	if (h === 0) return c.fail(ERROR_INVALID_HANDLE);
	const job = s.jobs.get(h);
	if (!job || job.kind !== 'wait') {
		if (s.completedWaits.has(h)) {
			s.completedWaits.delete(h);
			if (completion !== 0 && completion !== INVALID_HANDLE_VALUE) {
				await c.callHle('kernel32.dll', 'SetEvent', [completion]);
			}
			return c.ok();
		}
		return c.fail(ERROR_INVALID_HANDLE);
	}
	const done = await deleteJob(c, s, job, completion);
	// UnregisterWait reports a running callback as pending; UnregisterWaitEx only when it does not block
	if (!done || (!exStyle && job.running)) return c.fail(ERROR_IO_PENDING);
	c.ok();
}
def(K32, 'UnregisterWait', 1, (c) => unregisterWait(c, c.arg(0), 0, false));
def(K32, 'UnregisterWaitEx', 2, (c) => unregisterWait(c, c.arg(0), c.arg(1), true));

// TrySubmitThreadpoolCallback(PTP_SIMPLE_CALLBACK, context, environment)
def(K32, 'TrySubmitThreadpoolCallback', 3, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const s = timerState(c);
	const job: Job = {
		id: newId(s),
		kind: 'once',
		callback: c.arg(0),
		param: c.arg(1),
		flags: 0,
		queue: 0,
		due: null,
		period: 0,
		waitHandle: 0,
		timeout: 0,
		deleted: false,
		running: false,
		worker: false,
		completionEvent: 0,
	};
	s.jobs.set(job.id, job);
	if (!(await startWorker(c, job))) {
		s.jobs.delete(job.id);
		return c.fail(ERROR_NOT_ENOUGH_MEMORY);
	}
	c.ok();
});

// BindIoCompletionCallback(file, routine, flags): the binding is recorded, but ReadFile and
// WriteFile complete every request before they return and report it directly, so no
// completion packet is ever queued to the pool
const ioBindings = new WeakMap<CoverageHost, Map<number, number>>();
def(K32, 'BindIoCompletionCallback', 3, (c) => {
	const [h, fn, flags] = [c.arg(0), c.arg(1), c.arg(2)];
	if (flags !== 0 || fn === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (!c.host.fileHandles.has(h)) return c.fail(ERROR_INVALID_HANDLE);
	let m = ioBindings.get(c.host);
	if (!m) ioBindings.set(c.host, (m = new Map()));
	if (m.has(h)) return c.fail(ERROR_INVALID_PARAMETER);
	m.set(h, fn);
	c.ok();
});

// ---------------------------------------------------------------------------
// thread context (x86 CONTEXT, 0x2cc bytes) and termination

const CONTEXT_i386 = 0x1_0000;
const CONTEXT_CONTROL = 0x1;
const CONTEXT_INTEGER = 0x2;
const CONTEXT_SEGMENTS = 0x4;
const CONTEXT_FLOATING_POINT = 0x8;
const CONTEXT_DEBUG_REGISTERS = 0x10;
const CONTEXT_EXTENDED_REGISTERS = 0x20;
const CURRENT_THREAD = 0xffff_fffe;
// REG order of X86Cpu.regs: eax ecx edx ebx esp ebp esi edi; CONTEXT offsets of each
const REG_OFFSETS = [0xb0, 0xac, 0xa8, 0xa4, 0xc4, 0xb4, 0xa0, 0x9c];

interface ThreadRegs {
	regs: Uint32Array;
	eip: number;
	eflags: number;
	fsBase: number;
}

// an x87 register as the 80-bit extended value FNSAVE stores
function toExtended(v: number, out: Uint8Array, o: number): void {
	out.fill(0, o, o + 10);
	if (v === 0) {
		if (Object.is(v, -0)) out[o + 9] = 0x80;
		return;
	}
	const sign = v < 0 || Object.is(v, -0) ? 0x8000 : 0;
	if (!Number.isFinite(v)) {
		out[o + 7] = Number.isNaN(v) ? 0xc0 : 0x80;
		const e = sign | 0x7fff;
		out[o + 8] = e & 0xff;
		out[o + 9] = e >> 8;
		return;
	}
	const dv = new DataView(new ArrayBuffer(8));
	dv.setFloat64(0, Math.abs(v));
	const bits = dv.getBigUint64(0);
	let exp = Number((bits >> 52n) & 0x7ffn);
	let mant = bits & 0xf_ffff_ffff_ffffn;
	if (exp === 0) {
		// subnormal double: normalise into the wider exponent
		let shift = 0;
		while ((mant & (1n << 52n)) === 0n) {
			mant <<= 1n;
			shift++;
		}
		exp = 1 - shift;
	} else mant |= 1n << 52n;
	const m64 = mant << 11n;
	const e = sign | (exp - 1023 + 16383);
	for (let i = 0; i < 8; i++) out[o + i] = Number((m64 >> BigInt(i * 8)) & 0xffn);
	out[o + 8] = e & 0xff;
	out[o + 9] = (e >> 8) & 0xff;
}

// the target thread, or null with the error already set
function targetThread(c: CoverageCall, h: number): ManagedThread | null {
	const tm = threadsOf(c);
	const t = h === CURRENT_THREAD ? tm.getCurrentThread() : tm.getThreadByHandle(h);
	if (!t) c.mem.setLastError(ERROR_INVALID_HANDLE);
	return t;
}

// the registers of a thread: live for the caller, saved for a yielded one, the start
// state for one that has not run (EIP at the start routine, ESP at its frame)
function threadRegs(c: CoverageCall, t: ManagedThread): ThreadRegs | null {
	const tm = threadsOf(c);
	if (t.tid === tm.getCurrentTid()) {
		// the context is the one the caller resumes with once GetThreadContext returns
		const regs = new Uint32Array(c.cpu.regs);
		regs[4] = (c.cpu.esp + 12) >>> 0;
		return { regs, eip: c.mem.readU32(c.cpu.esp), eflags: c.cpu.eflags >>> 0, fsBase: c.cpu.fsBase };
	}
	if (t.savedContext) return { regs: new Uint32Array(t.savedContext.regs), eip: t.savedContext.eip, eflags: t.savedContext.eflags, fsBase: t.savedContext.fsBase };
	if (!t.started) {
		const regs = new Uint32Array(8);
		regs[0] = t.startAddr;
		regs[3] = t.param;
		regs[4] = (t.stackBase - 8) >>> 0;
		return { regs, eip: t.startAddr, eflags: 0x202, fsBase: t.tebAddr };
	}
	// a thread that is running further up this call chain (the main thread while a
	// pool thread runs) keeps its registers in the scheduler, out of reach
	return null;
}

def(K32, 'GetThreadContext', 2, (c) => {
	const p = c.arg(1);
	const t = targetThread(c, c.arg(0));
	if (!t) return c.ret(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (t.terminated) return c.fail(ERROR_INVALID_HANDLE);
	const r = threadRegs(c, t);
	if (!r) return c.fail(5); // ERROR_ACCESS_DENIED
	const m = c.mem;
	const flags = m.readU32(p);
	const want = flags & CONTEXT_i386 ? flags : flags | CONTEXT_i386;
	if (want & CONTEXT_DEBUG_REGISTERS & 0xff) for (let o = 4; o <= 0x18; o += 4) m.writeU32(p + o, 0);
	if (want & CONTEXT_FLOATING_POINT & 0xff) {
		const live = t.tid === threadsOf(c).getCurrentTid();
		const cpu = c.cpu as unknown as { st: Float64Array; fpuTop: number; fpuStatusWord: number; fpuControlWord: number; fpuTagWord: number };
		const fs = new Uint8Array(112);
		const dv = new DataView(fs.buffer);
		dv.setUint32(0, live ? cpu.fpuControlWord : 0x27f, true);
		dv.setUint32(4, live ? (cpu.fpuStatusWord & ~0x3800) | ((cpu.fpuTop & 7) << 11) : 0, true);
		dv.setUint32(8, live ? cpu.fpuTagWord : 0xffff, true);
		if (live) for (let i = 0; i < 8; i++) toExtended(cpu.st[(cpu.fpuTop + i) & 7], fs, 28 + i * 10);
		m.writeBytes(p + 0x1c, fs);
	}
	if (want & CONTEXT_SEGMENTS & 0xff) {
		m.writeU32(p + 0x8c, 0);
		m.writeU32(p + 0x90, 0x3b);
		m.writeU32(p + 0x94, 0x23);
		m.writeU32(p + 0x98, 0x23);
	}
	if (want & CONTEXT_INTEGER & 0xff) for (const i of [0, 1, 2, 3, 6, 7]) m.writeU32(p + REG_OFFSETS[i], r.regs[i]);
	if (want & CONTEXT_CONTROL & 0xff) {
		m.writeU32(p + 0xb4, r.regs[5]);
		m.writeU32(p + 0xb8, r.eip);
		m.writeU32(p + 0xbc, 0x1b);
		m.writeU32(p + 0xc0, r.eflags);
		m.writeU32(p + 0xc4, r.regs[4]);
		m.writeU32(p + 0xc8, 0x23);
	}
	if (want & CONTEXT_EXTENDED_REGISTERS & 0xff) m.zero(p + 0xcc, 512);
	c.ok();
});

// the caller's own control registers stay: it has to return from this call
def(K32, 'SetThreadContext', 2, (c) => {
	const p = c.arg(1);
	const t = targetThread(c, c.arg(0));
	if (!t) return c.ret(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (t.terminated) return c.fail(ERROR_INVALID_HANDLE);
	const m = c.mem;
	const flags = m.readU32(p);
	const live = t.tid === threadsOf(c).getCurrentTid();
	if (live) {
		// EAX carries this call's return value, so only the other integer registers take effect
		if (flags & CONTEXT_INTEGER & 0xff) for (const i of [1, 2, 3, 6, 7]) c.cpu.regs[i] = m.readU32(p + REG_OFFSETS[i]);
		return c.ok();
	}
	const r = threadRegs(c, t);
	if (!r) return c.fail(5);
	if (flags & CONTEXT_INTEGER & 0xff) for (const i of [0, 1, 2, 3, 6, 7]) r.regs[i] = m.readU32(p + REG_OFFSETS[i]);
	if (flags & CONTEXT_CONTROL & 0xff) {
		r.regs[5] = m.readU32(p + 0xb4);
		r.eip = m.readU32(p + 0xb8);
		r.eflags = m.readU32(p + 0xc0);
		r.regs[4] = m.readU32(p + 0xc4);
	}
	// a thread that has not run starts from this context instead of its start routine
	const prev = t.savedContext;
	t.savedContext = {
		regs: r.regs,
		eip: r.eip,
		eflags: r.eflags,
		fsBase: r.fsBase,
		xmmU32: prev?.xmmU32 ?? new Uint32Array(32),
		mxcsr: prev?.mxcsr ?? 0x1f80,
		mmU32: prev?.mmU32 ?? new Uint32Array(16),
		st: prev?.st ?? new Float64Array(8),
		fpuTop: prev?.fpuTop ?? 0,
		fpuStatusWord: prev?.fpuStatusWord ?? 0,
		fpuControlWord: prev?.fpuControlWord ?? 0x037f,
		fpuTagWord: prev?.fpuTagWord ?? 0xffff,
	};
	c.ok();
});

// TerminateThread(h, exit code): the thread ends where it is, its handle signals
def(K32, 'TerminateThread', 2, async (c) => {
	const t = targetThread(c, c.arg(0));
	if (!t) return c.ret(0);
	const code = c.arg(1);
	const tm = threadsOf(c);
	if (t.terminated) return c.ok();
	if (t.tid === tm.getCurrentTid()) {
		// the same end ExitThread gives: the thread stops on this call
		await c.callHle('kernel32.dll', 'ExitThread', [code]);
		c.returned = true;
		return;
	}
	t.savedContext = undefined;
	tm.exitThread(t.tid, code);
	if (t.tid === tm.mainTid) {
		hostOf(c).exitCode = code;
		hostOf(c).exited = true;
	}
	c.ok();
});

// ---------------------------------------------------------------------------
// PE resources

type ResKey = number | string;
interface ResLang {
	lang: number;
	dataRva: number;
	size: number;
	codePage: number;
	entryOffset?: number;
}
interface ResName {
	key: ResKey;
	langs: ResLang[];
	dirOffset?: number;
}
interface ResType {
	key: ResKey;
	names: ResName[];
	dirOffset?: number;
}

// reads 8/16/32-bit values at an offset of the resource section
interface ResReader {
	u16(o: number): number;
	u32(o: number): number;
}

// the three-level directory in stored order (named entries first, as the linker sorts them)
function readResourceTree(r: ResReader, size: number): ResType[] {
	const str = (o: number): string => {
		const n = r.u16(o);
		let s = '';
		for (let i = 0; i < n && o + 2 + i * 2 < size; i++) s += String.fromCharCode(r.u16(o + 2 + i * 2));
		return s;
	};
	const dir = (o: number): Array<{ key: ResKey; target: number; sub: boolean }> => {
		if (o + 16 > size) return [];
		const n = Math.min(r.u16(o + 12) + r.u16(o + 14), 4096);
		const out: Array<{ key: ResKey; target: number; sub: boolean }> = [];
		for (let i = 0; i < n && o + 16 + i * 8 + 8 <= size; i++) {
			const name = r.u32(o + 16 + i * 8);
			const off = r.u32(o + 20 + i * 8);
			out.push({ key: name & 0x8000_0000 ? str(name & 0x7fff_ffff) : name & 0xffff, target: off & 0x7fff_ffff, sub: (off & 0x8000_0000) !== 0 });
		}
		return out;
	};
	return dir(0)
		.filter((t) => t.sub)
		.map((t) => ({
			key: t.key,
			dirOffset: t.target,
			names: dir(t.target)
				.filter((n) => n.sub)
				.map((n) => ({
					key: n.key,
					dirOffset: n.target,
					langs: dir(n.target)
						.filter((l) => !l.sub && l.target + 16 <= size)
						.map((l) => ({
							lang: Number(l.key),
							dataRva: r.u32(l.target),
							size: r.u32(l.target + 4),
							codePage: r.u32(l.target + 8),
							entryOffset: l.target,
						})),
				})),
		}));
}

// IMAGE_DIRECTORY_ENTRY_RESOURCE of an image mapped in guest memory
function imageResources(c: CoverageCall, base: number): { tree: ResType[]; base: number; resVa: number } | null {
	const m = c.mem;
	if (base === 0 || !m.isMapped(base, 0x40) || m.readU16(base) !== 0x5a4d) return null;
	const pe = base + m.readU32(base + 0x3c);
	if (!m.isMapped(pe, 0x100) || m.readU32(pe) !== 0x4550) return null;
	const opt = pe + 24;
	const dirs = opt + (m.readU16(opt) === 0x20b ? 112 : 96);
	const rva = m.readU32(dirs + 16);
	const size = m.readU32(dirs + 20);
	if (rva === 0 || size < 16 || !m.isMapped(base + rva, size)) return { tree: [], base, resVa: 0 };
	const at = (base + rva) >>> 0;
	return { tree: readResourceTree({ u16: (o) => m.readU16(at + o), u32: (o) => m.readU32(at + o) }, size), base, resVa: at };
}

// HMODULE to image base: NULL is the main image, the low bits mark a data-file mapping
async function moduleBase(c: CoverageCall, h: number): Promise<number> {
	if (h === 0) return c.callHle('kernel32.dll', 'GetModuleHandleW', [0]);
	return (h & ~3) >>> 0;
}

// a resource type or name argument: an integer id, "#123", or a string matched without case
function resKeyArg(c: CoverageCall, p: number, wide: boolean): ResKey {
	if (p >>> 16 === 0) return p & 0xffff;
	const s = c.str(p, wide);
	return /^#\d+$/.test(s) ? parseInt(s.slice(1), 10) & 0xffff : s.toUpperCase();
}
const keyMatch = (a: ResKey, b: ResKey): boolean => (typeof a === 'number' ? a === b : typeof b === 'string' && a.toUpperCase() === b.toUpperCase());

// passes a key to a callback: ids as MAKEINTRESOURCE, strings in a temporary buffer
async function withKey<T>(c: CoverageCall, key: ResKey, wide: boolean, fn: (p: number) => Promise<T>): Promise<T> {
	if (typeof key === 'number') return fn(key);
	const p = c.allocStr(key, wide);
	try {
		return await fn(p);
	} finally {
		c.mem.heapFree(p);
	}
}

def(K32, ['EnumResourceTypesA', 'EnumResourceTypesW'], 3, async (c) => {
	const [hMod, fn, lParam] = [c.arg(0), c.arg(1), c.arg(2)];
	const img = imageResources(c, await moduleBase(c, hMod));
	if (!img || img.tree.length === 0) return c.fail(ERROR_RESOURCE_DATA_NOT_FOUND);
	for (const t of img.tree) {
		if (!(await withKey(c, t.key, c.wide, (p) => c.callGuest(fn, [hMod, p, lParam])))) return c.ret(0);
	}
	c.ok();
});

def(K32, ['EnumResourceNamesA', 'EnumResourceNamesW'], 4, async (c) => {
	const [hMod, pType, fn, lParam] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const img = imageResources(c, await moduleBase(c, hMod));
	if (!img || img.tree.length === 0) return c.fail(ERROR_RESOURCE_DATA_NOT_FOUND);
	const type = resKeyArg(c, pType, c.wide);
	const t = img.tree.find((x) => keyMatch(x.key, type));
	if (!t) return c.fail(ERROR_RESOURCE_TYPE_NOT_FOUND);
	for (const n of t.names) {
		if (!(await withKey(c, n.key, c.wide, (p) => c.callGuest(fn, [hMod, pType, p, lParam])))) return c.ret(0);
	}
	c.ok();
});

def(K32, ['EnumResourceLanguagesA', 'EnumResourceLanguagesW'], 5, async (c) => {
	const [hMod, pType, pName, fn, lParam] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const img = imageResources(c, await moduleBase(c, hMod));
	if (!img || img.tree.length === 0) return c.fail(ERROR_RESOURCE_DATA_NOT_FOUND);
	const t = img.tree.find((x) => keyMatch(x.key, resKeyArg(c, pType, c.wide)));
	if (!t) return c.fail(ERROR_RESOURCE_TYPE_NOT_FOUND);
	const n = t.names.find((x) => keyMatch(x.key, resKeyArg(c, pName, c.wide)));
	if (!n) return c.fail(ERROR_RESOURCE_NAME_NOT_FOUND);
	for (const l of n.langs) {
		if (!(await c.callGuest(fn, [hMod, pType, pName, l.lang, lParam]))) return c.ret(0);
	}
	c.ok();
});

// LdrResSearchResource(DllHandle, PULONG_PTR IdPath, PathLength, Flags, PVOID *Resource,
// PULONG_PTR Size, Reserved, Reserved): the path is type, name, language (ids or WCHAR*)
def(NT, 'LdrResSearchResource', 8, async (c) => {
	const [hMod, path, len, , pRes, pSize] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (path === 0 || len < 1 || len > 3 || pRes === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const img = imageResources(c, await moduleBase(c, hMod));
	if (!img || img.tree.length === 0) return c.ret(STATUS_RESOURCE_DATA_NOT_FOUND);
	const ids = [0, 1, 2].map((i) => (i < len ? c.mem.readU32(path + i * 4) : 0));
	const t = img.tree.find((x) => keyMatch(x.key, resKeyArg(c, ids[0], true)));
	if (!t) return c.ret(STATUS_RESOURCE_TYPE_NOT_FOUND);
	if (len < 2) return c.ret(STATUS_INVALID_PARAMETER);
	const n = t.names.find((x) => keyMatch(x.key, resKeyArg(c, ids[1], true)));
	if (!n) return c.ret(STATUS_RESOURCE_NAME_NOT_FOUND);
	// language: the one asked for, else neutral, the user default, then the first stored
	const want = len > 2 ? ids[2] & 0xffff : 0;
	const l =
		(want !== 0 ? n.langs.find((x) => x.lang === want) : undefined) ??
		(len > 2 && want !== 0 ? undefined : (n.langs.find((x) => x.lang === 0) ?? n.langs.find((x) => x.lang === 0x0409) ?? n.langs[0]));
	if (!l) return c.ret(STATUS_RESOURCE_LANG_NOT_FOUND);
	c.mem.writeU32(pRes, (img.base + l.dataRva) >>> 0);
	if (pSize !== 0) c.mem.writeU32(pSize, l.size);
	c.ret(STATUS_SUCCESS);
});

const readPtrVal = (c: CoverageCall, addr: number): number => {
	if (c.x64) {
		const v = c.mem.readU64(addr);
		return v <= 0xffff_ffffn ? Number(v) >>> 0 : -1;
	}
	return c.mem.readU32(addr) >>> 0;
};

const writePtrVal = (c: CoverageCall, addr: number, value: number): void => {
	if (c.x64) c.mem.writeU64(addr, BigInt(value >>> 0));
	else c.mem.writeU32(addr, value >>> 0);
};

async function ldrModuleBase(c: CoverageCall, h: number): Promise<number> {
	const base = (h & ~3) >>> 0;
	if (base !== 0) return base;
	if (c.x64) {
		const v = c.mem.readU64(PEB_ADDR + 0x10);
		return v <= 0xffff_ffffn ? Number(v) >>> 0 : 0;
	}
	return moduleBase(c, 0);
}

// Shared implementation for LdrFindResource_U, LdrFindResourceEx_U, and LdrFindResourceDirectory_U
async function ldrFindResource(
	c: CoverageCall,
	hMod: number,
	path: number,
	len: number,
	pOut: number,
	wantDir: boolean
): Promise<void> {
	const ptrSize = c.x64 ? 8 : 4;
	if (pOut === 0 || !c.mem.isMapped(pOut, ptrSize)) return c.ret(STATUS_INVALID_PARAMETER);
	if (len > 3 || (len > 0 && (path === 0 || !c.mem.isMapped(path, len * ptrSize)))) {
		return c.ret(STATUS_INVALID_PARAMETER);
	}
	if (!wantDir && len < 2) return c.ret(STATUS_INVALID_PARAMETER);
	const base = await ldrModuleBase(c, hMod);
	const img = imageResources(c, base);
	if (!img || img.resVa === 0 || img.tree.length === 0) return c.ret(STATUS_RESOURCE_DATA_NOT_FOUND);
	if (len === 0) {
		writePtrVal(c, pOut, img.resVa);
		return c.ret(STATUS_SUCCESS);
	}
	const ids: number[] = [];
	for (let i = 0; i < len; i++) {
		const v = readPtrVal(c, path + i * ptrSize);
		if (v < 0) return c.ret(STATUS_INVALID_PARAMETER);
		ids.push(v);
	}
	const t = img.tree.find((x) => keyMatch(x.key, resKeyArg(c, ids[0], true)));
	if (!t) return c.ret(STATUS_RESOURCE_TYPE_NOT_FOUND);
	if (wantDir && len === 1) {
		writePtrVal(c, pOut, (img.resVa + (t.dirOffset ?? 0)) >>> 0);
		return c.ret(STATUS_SUCCESS);
	}
	const n = t.names.find((x) => keyMatch(x.key, resKeyArg(c, ids[1], true)));
	if (!n) return c.ret(STATUS_RESOURCE_NAME_NOT_FOUND);
	if (wantDir && len === 2) {
		writePtrVal(c, pOut, (img.resVa + (n.dirOffset ?? 0)) >>> 0);
		return c.ret(STATUS_SUCCESS);
	}
	if (wantDir) return c.ret(STATUS_INVALID_PARAMETER);
	const want = len > 2 ? ids[2] & 0xffff : 0;
	const l =
		(want !== 0 ? n.langs.find((x) => x.lang === want) : undefined) ??
		(len > 2 && want !== 0 ? undefined : (n.langs.find((x) => x.lang === 0) ?? n.langs.find((x) => x.lang === 0x0409) ?? n.langs[0]));
	if (!l || l.entryOffset === undefined) return c.ret(STATUS_RESOURCE_LANG_NOT_FOUND);
	writePtrVal(c, pOut, (img.resVa + l.entryOffset) >>> 0);
	c.ret(STATUS_SUCCESS);
}

// LdrAccessResource(DllHandle, ResourceDataEntry, ResourceBuffer, Size)
defBoth(NT, 'LdrAccessResource', 4, async (c) => {
	const [hMod, pEntry, pBuf, pSize] = [0, 1, 2, 3].map((i) => c.arg(i));
	const m = c.mem;
	if (pEntry === 0) return c.ret(STATUS_INVALID_PARAMETER);
	if (!m.isMapped(pEntry, 16)) return c.ret(STATUS_RESOURCE_DATA_NOT_FOUND);
	const base = await ldrModuleBase(c, hMod);
	if (base === 0) return c.ret(STATUS_INVALID_IMAGE_FORMAT);
	const offsetToData = m.readU32(pEntry) >>> 0;
	const size = m.readU32(pEntry + 4) >>> 0;
	const va = (base + offsetToData) >>> 0;
	if (base + offsetToData > 0xffff_ffff || !m.isMapped(va, size > 0 ? size : 1)) {
		return c.ret(STATUS_INVALID_IMAGE_FORMAT);
	}
	const ptrSize = c.x64 ? 8 : 4;
	if (pBuf !== 0) {
		if (!m.isMapped(pBuf, ptrSize)) return c.ret(STATUS_INVALID_PARAMETER);
		writePtrVal(c, pBuf, va);
	}
	if (pSize !== 0) {
		if (!m.isMapped(pSize, 4)) return c.ret(STATUS_INVALID_PARAMETER);
		m.writeU32(pSize, size);
	}
	c.ret(STATUS_SUCCESS);
});

// LdrFindResource_U(DllHandle, ResourceIdPath, ResourceIdPathLength, ResourceDataEntry)
defBoth(NT, 'LdrFindResource_U', 4, async (c) => {
	await ldrFindResource(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3), false);
});

// LdrFindResourceEx_U(Flags, DllHandle, ResourceIdPath, ResourceIdPathLength, ResourceDataEntry)
defBoth(NT, 'LdrFindResourceEx_U', 5, async (c) => {
	await ldrFindResource(c, c.arg(1), c.arg(2), c.arg(3), c.arg(4), false);
});

// LdrFindResourceDirectory_U(DllHandle, ResourceIdPath, ResourceIdPathLength, ResourceDirectory)
defBoth(NT, 'LdrFindResourceDirectory_U', 4, async (c) => {
	await ldrFindResource(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3), true);
});

// RtlPcToFileHeader(PC, PVOID *Base): images map at 64 KB granularity, so the image holding
// an address is the nearest MZ/PE header at or below it whose SizeOfImage covers it
defBoth(K32, 'RtlPcToFileHeader', 2, (c) => {
	const [pc, pBase] = [c.arg(0), c.arg(1)];
	const m = c.mem;
	let found = 0;
	for (let base = (pc & 0xffff_0000) >>> 0, i = 0; i < 4096 && base > 0; base = (base - 0x1_0000) >>> 0, i++) {
		if (!m.isMapped(base, 0x40) || m.readU16(base) !== 0x5a4d) continue;
		const pe = base + m.readU32(base + 0x3c);
		if (!m.isMapped(pe, 0x60) || m.readU32(pe) !== 0x4550) continue;
		if (pc < base + m.readU32(pe + 24 + 56)) found = base;
		break;
	}
	if (pBase !== 0) {
		if (c.x64) m.writeU64(pBase, BigInt(found));
		else m.writeU32(pBase, found);
	}
	c.ret(found);
});

// ---------------------------------------------------------------------------
// BeginUpdateResource / UpdateResource / EndUpdateResource: the resource tree of a PE file
// on the VFS is edited in memory and written back as a rebuilt .rsrc section

interface PeLayout {
	pe: number;
	opt: number;
	pe32plus: boolean;
	dirs: number;
	nSections: number;
	secTable: number;
	sectionAlign: number;
	fileAlign: number;
	sizeOfHeaders: number;
}
const rd16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);
const rd32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const wr16 = (b: Uint8Array, o: number, v: number): void => {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
};
const wr32 = (b: Uint8Array, o: number, v: number): void => {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
	b[o + 2] = (v >>> 16) & 0xff;
	b[o + 3] = (v >>> 24) & 0xff;
};
const alignUp = (v: number, a: number): number => (a > 0 ? Math.ceil(v / a) * a : v);

function peLayout(b: Uint8Array): PeLayout | null {
	if (b.length < 0x40 || rd16(b, 0) !== 0x5a4d) return null;
	const pe = rd32(b, 0x3c);
	if (pe + 24 > b.length || rd32(b, pe) !== 0x4550) return null;
	const opt = pe + 24;
	const pe32plus = rd16(b, opt) === 0x20b;
	const secTable = opt + rd16(b, pe + 20);
	return {
		pe,
		opt,
		pe32plus,
		dirs: opt + (pe32plus ? 112 : 96),
		nSections: rd16(b, pe + 6),
		secTable,
		sectionAlign: rd32(b, opt + 32),
		fileAlign: rd32(b, opt + 36),
		sizeOfHeaders: rd32(b, opt + 60),
	};
}

const rvaToOffset = (b: Uint8Array, L: PeLayout, rva: number): number => {
	for (let i = 0; i < L.nSections; i++) {
		const s = L.secTable + i * 40;
		const va = rd32(b, s + 12);
		const vs = Math.max(rd32(b, s + 8), rd32(b, s + 16));
		if (rva >= va && rva < va + vs) return rd32(b, s + 20) + (rva - va);
	}
	return rva < L.sizeOfHeaders ? rva : -1;
};

type ResData = Map<string, { type: ResKey; name: ResKey; lang: number; data: Uint8Array; codePage: number }>;
const resId = (type: ResKey, name: ResKey, lang: number): string => `${typeof type}:${type}|${typeof name}:${name}|${lang}`;

interface UpdateState {
	posix: string;
	file: Uint8Array;
	res: ResData;
}
const updates = new Map<number, UpdateState>();
let nextUpdate = 0x5e50_0004;

def(K32, ['BeginUpdateResourceA', 'BeginUpdateResourceW'], 2, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const posix = c.winToPosix(c.fullPath(c.argStr(0)));
	let file: Uint8Array;
	try {
		file = new Uint8Array(await c.host.kernel.fs.readFileBytes(posix));
	} catch {
		return c.fail(ERROR_FILE_NOT_FOUND);
	}
	const L = peLayout(file);
	if (!L) return c.fail(ERROR_BAD_EXE_FORMAT);
	const res: ResData = new Map();
	if (c.arg(1) === 0) {
		const rva = rd32(file, L.dirs + 16);
		const size = rd32(file, L.dirs + 20);
		const off = rva ? rvaToOffset(file, L, rva) : -1;
		if (off >= 0 && size >= 16 && off + size <= file.length) {
			const tree = readResourceTree({ u16: (o) => rd16(file, off + o), u32: (o) => rd32(file, off + o) }, size);
			for (const t of tree)
				for (const n of t.names)
					for (const l of n.langs) {
						const d = rvaToOffset(file, L, l.dataRva);
						if (d < 0 || d + l.size > file.length) continue;
						res.set(resId(t.key, n.key, l.lang), { type: t.key, name: n.key, lang: l.lang, data: file.slice(d, d + l.size), codePage: l.codePage });
					}
		}
	}
	const h = nextUpdate;
	nextUpdate += 4;
	updates.set(h, { posix, file, res });
	c.ret(h);
});

// UpdateResource(hUpdate, type, name, wLanguage, data, cb): NULL data and 0 bytes delete
def(K32, ['UpdateResourceA', 'UpdateResourceW'], 6, (c) => {
	const u = updates.get(c.arg(0));
	if (!u) return c.fail(ERROR_INVALID_HANDLE);
	const type = resKeyArg(c, c.arg(1), c.wide);
	const name = resKeyArg(c, c.arg(2), c.wide);
	const lang = c.arg(3) & 0xffff;
	const [p, cb] = [c.arg(4), c.arg(5)];
	const id = resId(type, name, lang);
	if (p === 0 && cb === 0) {
		if (!u.res.delete(id)) return c.fail(ERROR_INVALID_PARAMETER);
		return c.ok();
	}
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	u.res.set(id, { type, name, lang, data: c.mem.readBytes(p, cb).slice(), codePage: 0 });
	c.ok();
});

// named entries first, by name; then ids ascending
const keyOrder = (a: ResKey, b: ResKey): number => {
	if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
	if (typeof a === 'string') return -1;
	if (typeof b === 'string') return 1;
	return a - b;
};

// lays out a .rsrc section at sectionRva: directories, data entries, name strings, data
function buildResources(res: ResData, sectionRva: number): Uint8Array {
	const types = new Map<ResKey, Map<ResKey, Map<number, { data: Uint8Array; codePage: number }>>>();
	for (const e of res.values()) {
		let names = [...types.entries()].find(([k]) => k === e.type)?.[1];
		if (!names) types.set(e.type, (names = new Map()));
		let langs = names.get(e.name);
		if (!langs) names.set(e.name, (langs = new Map()));
		langs.set(e.lang, { data: e.data, codePage: e.codePage });
	}
	const typeKeys = [...types.keys()].sort(keyOrder);
	let dirSize = 16 + typeKeys.length * 8;
	let leaves = 0;
	const strings = new Set<string>();
	for (const t of typeKeys) {
		if (typeof t === 'string') strings.add(t);
		const names = types.get(t)!;
		dirSize += 16 + names.size * 8;
		for (const [n, langs] of names) {
			if (typeof n === 'string') strings.add(n);
			dirSize += 16 + langs.size * 8;
			leaves += langs.size;
		}
	}
	const entriesOff = dirSize;
	let strOff = entriesOff + leaves * 16;
	const strPos = new Map<string, number>();
	for (const s of strings) {
		strPos.set(s, strOff);
		strOff += 2 + s.length * 2;
	}
	let dataOff = alignUp(strOff, 8);
	let total = dataOff;
	for (const e of res.values()) total = alignUp(total + e.data.length, 8);
	const out = new Uint8Array(total);
	for (const [s, o] of strPos) {
		wr16(out, o, s.length);
		for (let i = 0; i < s.length; i++) wr16(out, o + 2 + i * 2, s.charCodeAt(i));
	}
	let dirPos = 0;
	let leafPos = entriesOff;
	const writeDir = (keys: ResKey[]): number => {
		const at = dirPos;
		wr16(out, at + 12, keys.filter((k) => typeof k === 'string').length);
		wr16(out, at + 14, keys.filter((k) => typeof k === 'number').length);
		dirPos += 16 + keys.length * 8;
		keys.forEach((k, i) => wr32(out, at + 16 + i * 8, typeof k === 'string' ? (strPos.get(k)! | 0x8000_0000) >>> 0 : k));
		return at;
	};
	const root = writeDir(typeKeys);
	typeKeys.forEach((t, ti) => {
		const names = types.get(t)!;
		const nameKeys = [...names.keys()].sort(keyOrder);
		const td = writeDir(nameKeys);
		wr32(out, root + 20 + ti * 8, (td | 0x8000_0000) >>> 0);
		nameKeys.forEach((n, ni) => {
			const langs = names.get(n)!;
			const langKeys = [...langs.keys()].sort((a, b) => a - b);
			const ld = writeDir(langKeys);
			wr32(out, td + 20 + ni * 8, (ld | 0x8000_0000) >>> 0);
			langKeys.forEach((l, li) => {
				const e = langs.get(l)!;
				wr32(out, ld + 20 + li * 8, leafPos);
				wr32(out, leafPos, sectionRva + dataOff);
				wr32(out, leafPos + 4, e.data.length);
				wr32(out, leafPos + 8, e.codePage);
				out.set(e.data, dataOff);
				dataOff = alignUp(dataOff + e.data.length, 8);
				leafPos += 16;
			});
		});
	});
	return out;
}

// the image checksum CheckSumMappedFile computes
function peChecksum(b: Uint8Array, checksumOff: number): number {
	let sum = 0;
	for (let i = 0; i < b.length; i += 2) {
		if (i === checksumOff || i === checksumOff + 2) continue;
		sum += b[i] | ((i + 1 < b.length ? b[i + 1] : 0) << 8);
		sum = (sum & 0xffff) + (sum >>> 16);
	}
	sum = (sum & 0xffff) + (sum >>> 16);
	return (sum + b.length) >>> 0;
}

function writeResources(file: Uint8Array, res: ResData): Uint8Array | null {
	const L = peLayout(file);
	if (!L) return null;
	const oldRva = rd32(file, L.dirs + 16);
	let idx = -1;
	let last = -1;
	let lastEnd = 0;
	for (let i = 0; i < L.nSections; i++) {
		const s = L.secTable + i * 40;
		const va = rd32(file, s + 12);
		if (oldRva !== 0 && oldRva >= va && oldRva < va + Math.max(rd32(file, s + 8), rd32(file, s + 16))) idx = i;
		const end = rd32(file, s + 20) + rd32(file, s + 16);
		if (last < 0 || va > rd32(file, L.secTable + last * 40 + 12)) last = i;
		lastEnd = Math.max(lastEnd, end);
	}
	// rebuilt in place when the resource section is the image's last; otherwise a new one
	// goes after the last section and the old bytes stay unreferenced
	const inPlace = idx >= 0 && idx === last;
	let sec: number;
	if (inPlace) sec = L.secTable + idx * 40;
	else {
		sec = L.secTable + L.nSections * 40;
		if (sec + 40 > L.sizeOfHeaders) return null;
	}
	const lastSec = L.secTable + last * 40;
	const va = inPlace ? rd32(file, sec + 12) : alignUp(rd32(file, lastSec + 12) + Math.max(rd32(file, lastSec + 8), 1), L.sectionAlign);
	const raw = inPlace ? rd32(file, sec + 20) : alignUp(lastEnd, L.fileAlign);
	const oldRawEnd = inPlace ? raw + rd32(file, sec + 16) : lastEnd;
	const body = buildResources(res, va);
	const rawSize = alignUp(body.length, L.fileAlign);
	// data appended past the sections (installer payloads, the certificate table) moves along
	const overlay = file.slice(Math.min(file.length, oldRawEnd));
	const out = new Uint8Array(raw + rawSize + overlay.length);
	out.set(file.subarray(0, Math.min(raw, file.length)));
	out.set(body, raw);
	out.set(overlay, raw + rawSize);
	if (!inPlace) {
		out.set([0x2e, 0x72, 0x73, 0x72, 0x63, 0, 0, 0], sec);
		wr32(out, sec + 36, 0x4000_0040); // initialized data, readable
		wr16(out, L.pe + 6, L.nSections + 1);
	}
	wr32(out, sec + 8, body.length);
	wr32(out, sec + 12, va);
	wr32(out, sec + 16, rawSize);
	wr32(out, sec + 20, raw);
	wr32(out, L.dirs + 16, body.length ? va : 0);
	wr32(out, L.dirs + 20, body.length);
	wr32(out, L.opt + 56, alignUp(va + Math.max(body.length, 1), L.sectionAlign));
	const security = L.dirs + 4 * 8;
	const secOff = rd32(out, security);
	if (secOff >= oldRawEnd) wr32(out, security, secOff - oldRawEnd + raw + rawSize);
	if (rd32(file, L.opt + 64) !== 0) wr32(out, L.opt + 64, peChecksum(out, L.opt + 64));
	return out;
}

def(K32, ['EndUpdateResourceA', 'EndUpdateResourceW'], 2, async (c) => {
	const u = updates.get(c.arg(0));
	if (!u) return c.fail(ERROR_INVALID_HANDLE);
	updates.delete(c.arg(0));
	if (c.arg(1) !== 0) return c.ok();
	const out = writeResources(u.file, u.res);
	if (!out) return c.fail(ERROR_INVALID_DATA);
	try {
		await c.host.kernel.fs.writeFileBytes(u.posix, out);
	} catch {
		return c.fail(5); // ERROR_ACCESS_DENIED
	}
	c.ok();
});

// ---------------------------------------------------------------------------
// BackupRead / BackupSeek: the WIN32_STREAM_ID stream of a file. The VFS keeps no security
// descriptors, alternate streams, EAs or object ids, so a file is one BACKUP_DATA stream
// (none for an empty file or a directory), read through the file handle

interface BackupCtx {
	started: boolean;
	header: Uint8Array;
	headerPos: number;
	remaining: number;
	done: boolean;
}
const backups = new Map<number, BackupCtx>();

async function fileSize(c: CoverageCall, h: number): Promise<number> {
	const rec = c.host.fileHandles.get(h);
	if (!rec) return -1;
	try {
		const st = await c.host.kernel.fs.stat(rec.posixPath);
		return st.isDirectory ? 0 : st.size;
	} catch {
		return 0;
	}
}

// BackupRead(h, buf, n, *read, bAbort, bProcessSecurity, LPVOID *context)
def(K32, 'BackupRead', 7, async (c) => {
	const [h, buf, n, pRead, abort, , pCtx] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (pCtx === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const key = c.mem.readU32(pCtx);
	if (abort) {
		if (key !== 0) {
			backups.delete(key);
			c.mem.heapFree(key);
			c.mem.writeU32(pCtx, 0);
		}
		return c.ok();
	}
	if (pRead !== 0) c.mem.writeU32(pRead, 0);
	if (key === INVALID_HANDLE_VALUE || n === 0) return c.ok();
	let ctx = key !== 0 ? backups.get(key) : undefined;
	let k = key;
	if (!ctx) {
		const size = await fileSize(c, h);
		if (size < 0) return c.fail(ERROR_INVALID_HANDLE);
		const header = new Uint8Array(20);
		wr32(header, 0, 1); // BACKUP_DATA
		wr32(header, 8, size >>> 0);
		wr32(header, 12, Math.floor(size / 0x1_0000_0000));
		ctx = { started: false, header, headerPos: 0, remaining: size, done: size === 0 };
		k = c.mem.heapAlloc(16, true);
		backups.set(k, ctx);
		c.mem.writeU32(pCtx, k);
	}
	let got = 0;
	if (!ctx.done && !ctx.started) {
		ctx.started = true;
		const pHigh = c.scratch(4);
		await c.callHle('kernel32.dll', 'SetFilePointer', [h, 0, pHigh, 0]);
		c.mem.heapFree(pHigh);
	}
	if (!ctx.done && ctx.headerPos < 20) {
		const take = Math.min(20 - ctx.headerPos, n);
		c.mem.writeBytes(buf, ctx.header.subarray(ctx.headerPos, ctx.headerPos + take));
		ctx.headerPos += take;
		got += take;
	}
	if (!ctx.done && ctx.headerPos >= 20 && got < n && ctx.remaining > 0) {
		const pr = c.scratch(4);
		const ok = await c.callHle('kernel32.dll', 'ReadFile', [h, buf + got, Math.min(n - got, ctx.remaining), pr, 0]);
		const r = c.mem.readU32(pr);
		c.mem.heapFree(pr);
		if (!ok) return c.ret(0);
		got += r;
		ctx.remaining -= r;
		if (r === 0) ctx.remaining = 0;
	}
	if (ctx.headerPos >= 20 && ctx.remaining === 0) ctx.done = true;
	if (pRead !== 0) c.mem.writeU32(pRead, got);
	// a read that returns nothing is the end: the context goes
	if (got === 0) {
		backups.delete(k);
		c.mem.heapFree(k);
		c.mem.writeU32(pCtx, 0);
	}
	c.ok();
});

// BackupSeek(h, low, high, *lowSeeked, *highSeeked, context): forward within the current stream only
def(K32, 'BackupSeek', 6, async (c) => {
	const [h, lo, hi, pLo, pHi, pCtx] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (pLo !== 0) c.mem.writeU32(pLo, 0);
	if (pHi !== 0) c.mem.writeU32(pHi, 0);
	const key = pCtx !== 0 ? c.mem.readU32(pCtx) : 0;
	const ctx = backups.get(key);
	if (!ctx || !ctx.started || ctx.headerPos < 20) return c.ret(0);
	const want = (hi & 0x7fff_ffff) * 0x1_0000_0000 + lo;
	const step = Math.min(want, ctx.remaining);
	if (step > 0) await c.callHle('kernel32.dll', 'SetFilePointer', [h, step >>> 0, 0, 1]);
	ctx.remaining -= step;
	if (pLo !== 0) c.mem.writeU32(pLo, step >>> 0);
	if (pHi !== 0) c.mem.writeU32(pHi, Math.floor(step / 0x1_0000_0000));
	if (step !== want) return c.fail(ERROR_SEEK);
	c.ok();
});

// ---------------------------------------------------------------------------
// calendars: CALDATETIME { CalId, Era, Year, Month, Day, DayOfWeek, Hour, Minute, Second, Tick }
// for the Gregorian calendars and the ones that offset its year (Japanese eras, Taiwan,
// Korea, Thai). The lunar calendars (Hijri, Hebrew, Um Al Qura) are refused.

const JAPANESE_ERAS: ReadonlyArray<[number, number, number]> = [
	[1868, 9, 8],
	[1912, 7, 30],
	[1926, 12, 25],
	[1989, 1, 8],
	[2019, 5, 1],
];
const GREGORIAN_IDS = new Set([1, 2, 9, 10, 11, 12]);
const calSupported = (id: number): boolean => GREGORIAN_IDS.has(id) || id === 3 || id === 4 || id === 5 || id === 7;
const daysIn = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

// Gregorian year of a calendar year, or null when the era or year is out of range
function gregorianYear(cal: number, era: number, year: number): number | null {
	if (GREGORIAN_IDS.has(cal)) return era === 1 ? year : null;
	if (cal === 3) return era >= 1 && era <= JAPANESE_ERAS.length && year >= 1 ? JAPANESE_ERAS[era - 1][0] + year - 1 : null;
	if (era !== 1) return null;
	if (cal === 4) return year + 1911;
	if (cal === 5) return year - 2333;
	if (cal === 7) return year - 543;
	return null;
}

function calendarFields(cal: number, y: number, m: number, d: number): { era: number; year: number } {
	if (cal === 3) {
		let e = 0;
		for (let i = 0; i < JAPANESE_ERAS.length; i++) {
			const [ey, em, ed] = JAPANESE_ERAS[i];
			if (y > ey || (y === ey && (m > em || (m === em && d >= ed)))) e = i;
		}
		return { era: e + 1, year: y - JAPANESE_ERAS[e][0] + 1 };
	}
	if (cal === 4) return { era: 1, year: y - 1911 };
	if (cal === 5) return { era: 1, year: y + 2333 };
	if (cal === 7) return { era: 1, year: y + 543 };
	return { era: 1, year: y };
}

interface CalDate {
	cal: number;
	era: number;
	year: number;
	month: number;
	day: number;
	dow: number;
	hour: number;
	minute: number;
	second: number;
	tick: number;
}
const readCal = (c: CoverageCall, p: number): CalDate => {
	const v = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => c.mem.readU32(p + i * 4));
	return { cal: v[0], era: v[1], year: v[2], month: v[3], day: v[4], dow: v[5], hour: v[6], minute: v[7], second: v[8], tick: v[9] };
};
// Gregorian date of a valid CALDATETIME
function calToGregorian(d: CalDate): { y: number; m: number; day: number } | null {
	if (!calSupported(d.cal)) return null;
	const y = gregorianYear(d.cal, d.era, d.year);
	if (y === null || y < 1601 || y > 30827 || d.month < 1 || d.month > 12 || d.day < 1 || d.day > daysIn(y, d.month)) return null;
	if (d.hour > 23 || d.minute > 59 || d.second > 59 || d.tick > 9_999_999) return null;
	return { y, m: d.month, day: d.day };
}

def(K32, 'ConvertCalDateTimeToSystemTime', 2, (c) => {
	const [pCal, pSys] = [c.arg(0), c.arg(1)];
	if (pCal === 0 || pSys === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const d = readCal(c, pCal);
	const g = calToGregorian(d);
	if (!g) return c.fail(ERROR_INVALID_PARAMETER);
	const vals = [g.y, g.m, new Date(Date.UTC(g.y, g.m - 1, g.day)).getUTCDay(), g.day, d.hour, d.minute, d.second, Math.floor(d.tick / 10000)];
	vals.forEach((v, i) => c.mem.writeU16(pSys + i * 2, v));
	c.ok();
});

def(K32, 'ConvertSystemTimeToCalDateTime', 3, (c) => {
	const [pSys, cal, pCal] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pSys === 0 || pCal === 0 || !calSupported(cal)) return c.fail(ERROR_INVALID_PARAMETER);
	const s = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => c.mem.readU16(pSys + i * 2));
	const [y, m, , d] = s;
	if (m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return c.fail(ERROR_INVALID_PARAMETER);
	const f = calendarFields(cal, y, m, d);
	const vals = [cal, f.era, f.year, m, d, new Date(Date.UTC(y, m - 1, d)).getUTCDay(), s[4], s[5], s[6], s[7] * 10000];
	vals.forEach((v, i) => c.mem.writeU32(pCal + i * 4, v >>> 0));
	c.ok();
});

def(K32, 'UpdateCalendarDayOfWeek', 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const g = calToGregorian(readCal(c, p));
	if (!g) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(p + 20, new Date(Date.UTC(g.y, g.m - 1, g.day)).getUTCDay());
	c.ok();
});

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ERA_NAMES: Record<number, string[]> = { 3: ['Meiji', 'Taisho', 'Showa', 'Heisei', 'Reiwa'], 4: ['Republic of China'], 5: ['Dangi'], 7: ['B.E.'] };

// date pictures d dd ddd dddd M MM MMM MMMM y yy yyyy g gg and 'quoted' text
function formatCalDate(d: CalDate, g: { y: number; m: number; day: number }, pic: string): string {
	let out = '';
	const dow = new Date(Date.UTC(g.y, g.m - 1, g.day)).getUTCDay();
	for (let i = 0; i < pic.length; ) {
		const ch = pic[i];
		if (ch === "'") {
			const end = pic.indexOf("'", i + 1);
			out += end < 0 ? pic.slice(i + 1) : pic.slice(i + 1, end) || "'";
			i = end < 0 ? pic.length : end + 1;
			continue;
		}
		let n = 1;
		while (pic[i + n] === ch) n++;
		if (ch === 'd') out += n === 1 ? `${d.day}` : n === 2 ? `${d.day}`.padStart(2, '0') : n === 3 ? DAY_NAMES[dow].slice(0, 3) : DAY_NAMES[dow];
		else if (ch === 'M') out += n === 1 ? `${d.month}` : n === 2 ? `${d.month}`.padStart(2, '0') : n === 3 ? MONTH_NAMES[d.month - 1].slice(0, 3) : MONTH_NAMES[d.month - 1];
		else if (ch === 'y') out += n <= 2 ? `${n === 1 ? d.year % 100 : `${d.year % 100}`.padStart(2, '0')}` : `${d.year}`;
		else if (ch === 'g') out += ERA_NAMES[d.cal]?.[d.era - 1] ?? 'A.D.';
		else out += ch.repeat(n);
		i += n;
	}
	return out;
}

// GetCalendarDateFormat(locale, flags, CALDATETIME*, format, buffer, cch): DATE_SHORTDATE (1)
// and DATE_LONGDATE (2) pick the en-US pictures when no format is given
def(K32, 'GetCalendarDateFormat', 6, (c) => {
	const [, flags, pCal, pFmt, buf, cch] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (pCal === 0 || (cch !== 0 && buf === 0) || (pFmt !== 0 && flags & 3)) return c.fail(ERROR_INVALID_PARAMETER);
	const d = readCal(c, pCal);
	const g = calToGregorian(d);
	if (!g) return c.fail(ERROR_INVALID_PARAMETER);
	const pic = pFmt !== 0 ? c.str(pFmt, true) : flags & 2 ? 'dddd, MMMM d, yyyy' : 'M/d/yyyy';
	const text = formatCalDate(d, g, pic);
	if (cch === 0) return c.ret(text.length + 1);
	if (cch <= text.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.putStr(buf, text, cch, true);
	c.ret(text.length + 1);
});

// ---------------------------------------------------------------------------
// processors, languages, NLS

// MUI: en-US is the one installed, full and licensed UI language; any other known language
// is not installed and falls back to it
const MUI_LANGUAGE_ID = 0x4;
const MUI_LANGUAGE_NAME = 0x8;
interface UiInfo {
	error: 'param' | 'buffer' | null;
	fallback: string[];
	attributes: number;
	cch: number;
}
function uiLanguageInfo(c: CoverageCall, flags: number, pLangs: number, pFallback: number, pcch: number): UiInfo {
	const bad = (): UiInfo => ({ error: 'param', fallback: [], attributes: 0, cch: 0 });
	if (pLangs === 0 || pcch === 0 || !(flags & (MUI_LANGUAGE_ID | MUI_LANGUAGE_NAME)) || (flags & MUI_LANGUAGE_ID && flags & MUI_LANGUAGE_NAME)) return bad();
	const langs: string[] = [];
	for (let p = pLangs, i = 0; i < 64; i++) {
		const s = c.mem.readWString(p, 85);
		if (s === '') break;
		langs.push(s);
		p += (s.length + 1) * 2;
	}
	if (langs.length === 0) return bad();
	const lcids: number[] = [];
	for (const s of langs) {
		const l = flags & MUI_LANGUAGE_ID ? (/^[0-9a-f]{4}$/i.test(s) ? localeByLcid(parseInt(s, 16)) : undefined) : localeByName(s);
		if (!l) return bad();
		lcids.push(l[0]);
	}
	const installed = lcids[0] === 0x0409;
	const fallback = installed ? [] : [flags & MUI_LANGUAGE_ID ? '0409' : 'en-US'];
	const cch = fallback.reduce((s, f) => s + f.length + 1, 0) + 1;
	const have = c.mem.readU32(pcch);
	c.mem.writeU32(pcch, cch);
	if (pFallback === 0 || have < cch) return { error: 'buffer', fallback, attributes: 0, cch };
	let o = pFallback;
	for (const f of fallback) {
		c.mem.writeWString(o, f, f.length + 1);
		o += (f.length + 1) * 2;
	}
	c.mem.writeU16(o, 0);
	// MUI_FULL_LANGUAGE | MUI_LANGUAGE_INSTALLED | MUI_LANGUAGE_LICENSED
	return { error: null, fallback, attributes: installed ? 0x61 : 0, cch };
}

def(K32, 'GetUILanguageInfo', 5, (c) => {
	const r = uiLanguageInfo(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3));
	if (r.error === 'param') return c.fail(ERROR_INVALID_PARAMETER);
	if (r.error === 'buffer') return c.fail(ERROR_INSUFFICIENT_BUFFER);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), r.attributes);
	c.ok();
});
def(NT, 'RtlGetUILanguageInfo', 5, (c) => {
	const r = uiLanguageInfo(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3));
	if (r.error === 'param') return c.ret(STATUS_INVALID_PARAMETER);
	if (r.error === 'buffer') return c.ret(STATUS_BUFFER_TOO_SMALL);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), r.attributes);
	c.ret(STATUS_SUCCESS);
});

// RtlGetThreadLangIdByIndex(Flags, Index, LANGID*, ULONG *Count) over the thread's preferred
// UI languages, which are en-US alone
def(NT, 'RtlGetThreadLangIdByIndex', 4, (c) => {
	const [, index, pLang, pCount] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pCount !== 0) c.mem.writeU32(pCount, 1);
	if (index >= 1) return c.ret(STATUS_NO_MORE_ENTRIES);
	if (pLang === 0) return c.ret(STATUS_INVALID_PARAMETER);
	c.mem.writeU16(pLang, 0x0409);
	c.ret(STATUS_SUCCESS);
});

// locale argument of the Nls* calls: a name, or an LCID in the low word
const localeArg = (c: CoverageCall, v: number): [number, string, string] | undefined =>
	v >>> 16 === 0 ? localeByLcid(v) : localeByName(c.str(v, true));

// NlsUpdateLocale(locale, flags): the user locale intl.cpl applies, in HKCU\Control Panel\International
def(K32, 'NlsUpdateLocale', 2, async (c) => {
	const l = localeArg(c, c.arg(0));
	if (!l) return c.fail(ERROR_INVALID_PARAMETER);
	const h = await regOpen(c, HKEY_CURRENT_USER, 'Control Panel\\International', true);
	if (h === 0) return c.fail(5);
	await regWriteSz(c, h, 'Locale', l[0].toString(16).toUpperCase().padStart(8, '0'));
	await regWriteSz(c, h, 'LocaleName', l[1]);
	await regClose(c, h);
	c.ok();
});

// NlsUpdateSystemLocale(locale, flags): the system locale, HKLM ...\Control\Nls
def(K32, 'NlsUpdateSystemLocale', 2, async (c) => {
	const l = localeArg(c, c.arg(0));
	if (!l) return c.fail(ERROR_INVALID_PARAMETER);
	const id = l[0].toString(16).padStart(4, '0');
	const lang = await regOpen(c, HKEY_LOCAL_MACHINE, 'SYSTEM\\CurrentControlSet\\Control\\Nls\\Language', true);
	if (lang !== 0) await regWriteSz(c, lang, 'Default', id);
	await regClose(c, lang);
	const loc = await regOpen(c, HKEY_LOCAL_MACHINE, 'SYSTEM\\CurrentControlSet\\Control\\Nls\\Locale', true);
	if (loc !== 0) await regWriteSz(c, loc, '', id.padStart(8, '0'));
	await regClose(c, loc);
	c.ok();
});

// no group policy restricts locale choices here
def(K32, 'NlsCheckPolicy', 2, (c) => c.ok());

// EVENT_DATA_DESCRIPTOR { ULONGLONG Ptr; ULONG Size; ULONG Reserved }
def(K32, 'NlsEventDataDescCreate', 4, (c) => {
	const p = c.arg(0);
	if (p !== 0) {
		c.mem.writeU32(p, c.arg(1));
		c.mem.writeU32(p + 4, 0);
		c.mem.writeU32(p + 8, c.arg(2));
		c.mem.writeU32(p + 12, 0);
	}
	c.ret(0);
});

// no ETW session listens for NLS events
def(K32, 'NlsWriteEtwEvent', 5, (c) => c.ret(0));

// NotifyUILanguageChange(flags, new, previous, reserved, *status): MUI only records the switch
def(K32, 'NotifyUILanguageChange', 5, (c) => {
	if (c.arg(1) !== 0 && !localeByName(c.argStr(1, true))) return c.fail(ERROR_INVALID_PARAMETER);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), 0);
	c.ok();
});

// ---------------------------------------------------------------------------
// misc

// CheckElevation(app, *flags, child token, *runLevel, *reason): without UAC every process
// already has the user's full token, so nothing needs elevating (run level 0, as invoker)
def(K32, 'CheckElevation', 5, async (c) => {
	if (c.arg(0) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	if (!(await c.exists(c.fullPath(c.argStr(0, true))))) return c.ret(ERROR_FILE_NOT_FOUND);
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), 0);
	c.ret(0);
});

// DefineDosDeviceW(flags, device, target): drive letters map onto the VFS like subst; each
// letter keeps a stack of definitions that removal pops
const DDD_RAW_TARGET_PATH = 1;
const DDD_REMOVE_DEFINITION = 2;
const DDD_EXACT_MATCH_ON_REMOVE = 4;
const dosDevices = new WeakMap<object, Map<string, { original: string | undefined; stack: string[] }>>();
def(K32, 'DefineDosDeviceW', 3, (c) => {
	const [flags, pDev, pTarget] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pDev === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const dev = c.str(pDev, true).toUpperCase().replace(/\\$/, '');
	const target = pTarget !== 0 ? c.str(pTarget, true) : '';
	const om = c.host.kernel.objectManager;
	let all = dosDevices.get(om);
	if (!all) dosDevices.set(om, (all = new Map()));
	let rec = all.get(dev);
	const drive = /^[A-Z]:$/.test(dev) ? dev[0] : null;
	if (flags & DDD_REMOVE_DEFINITION) {
		if (!rec || rec.stack.length === 0) return c.fail(ERROR_FILE_NOT_FOUND);
		let i = rec.stack.length - 1;
		if (target !== '') {
			const t = target.toLowerCase();
			for (i = rec.stack.length - 1; i >= 0; i--) {
				const s = rec.stack[i].toLowerCase();
				if (flags & DDD_EXACT_MATCH_ON_REMOVE ? s === t : s.startsWith(t)) break;
			}
			if (i < 0) return c.fail(ERROR_FILE_NOT_FOUND);
		}
		rec.stack.splice(i, 1);
		if (drive) {
			const top = rec.stack[rec.stack.length - 1];
			const drives = (om as unknown as { drives: Map<string, string> }).drives;
			if (top !== undefined) om.setDrive(drive, om.windowsToPosix(top));
			else if (rec.original !== undefined) drives.set(drive, rec.original);
			else drives.delete(drive);
		}
		return c.ok();
	}
	if (target === '') return c.fail(ERROR_INVALID_PARAMETER);
	if (!rec) all.set(dev, (rec = { original: drive ? om.getDrive(drive) : undefined, stack: [] }));
	rec.stack.push(target);
	// a raw target is an NT path (\??\C:\dir, \Device\HarddiskVolume1\dir); both forms resolve the same way
	if (drive) om.setDrive(drive, om.windowsToPosix(flags & DDD_RAW_TARGET_PATH ? target : c.fullPath(target)));
	c.ok();
});

// DelayLoadFailureHook(dll, proc): a stub that fails the way the export's documented
// failure looks (the catalog's fallback value), with ERROR_PROC_NOT_FOUND; NULL when the
// export's stack frame is unknown, which leaves the delay-load helper to raise
def(K32, 'DelayLoadFailureHook', 2, (c) => {
	const [pDll, pProc] = [c.arg(0), c.arg(1)];
	if (pDll === 0 || pProc >>> 16 === 0) return c.ret(0);
	const dll = c.str(pDll, false).toLowerCase();
	const proc = c.str(pProc, false);
	const argc = lookupWin32StdcallArgCount(dll, proc);
	if (argc === undefined) return c.ret(0);
	const value = getWin32FallbackBehavior(dll, proc)?.returnValue ?? 0;
	const stub = `${dll}!${proc}`;
	def('vibe-dload.dll', stub, argc, (s) => s.fail(ERROR_PROC_NOT_FOUND, value));
	c.ret(c.host.imports.register('vibe-dload.dll', stub).thunkAddr);
});

// SetCriticalSectionSpinCount(cs, count): returns the old count; one processor spins never
def(K32, 'SetCriticalSectionSpinCount', 2, (c) => {
	const p = c.arg(0);
	const old = c.mem.readU32(p + 20);
	const cpus = c.mem.readU32(PEB_ADDR + 0x64) || 1;
	c.mem.writeU32(p + 20, cpus > 1 ? c.arg(1) & 0x00ff_ffff : 0);
	c.ret(old);
});

// Windows Error Reporting is not running, so there is no report to attach strings to
def(K32, 'WerpNotifyUseStringResource', 1, (c) => c.ret(0));

// console screen buffer reads: CHAR_INFO { WCHAR/CHAR, WORD Attributes }
const consoleOf = (c: CoverageCall, h: number): HostInternals['conhost'] | null => {
	const host = hostOf(c);
	if (!host.conhost || !host.isConsoleOutputHandle) return null;
	return host.isConsoleOutputHandle.call(host, h >>> 0) ? host.conhost : null;
};
const narrow = (ch: number): number => (ch <= 0xff ? ch : 0x3f);

// ReadConsoleOutput(h, CHAR_INFO*, COORD size, COORD at, SMALL_RECT *region)
def(K32, ['ReadConsoleOutputA', 'ReadConsoleOutputW'], 5, (c) => {
	const con = consoleOf(c, c.arg(0));
	if (!con) return c.fail(ERROR_INVALID_HANDLE);
	const [buf, size, at, pRect] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (buf === 0 || pRect === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const bw = size & 0xffff;
	const bh = size >>> 16;
	const bx = at & 0xffff;
	const by = at >>> 16;
	const m = c.mem;
	let left = m.readI16(pRect);
	let top = m.readI16(pRect + 2);
	let right = m.readI16(pRect + 4);
	let bottom = m.readI16(pRect + 6);
	left = Math.max(0, left);
	top = Math.max(0, top);
	right = Math.min(right, con.width - 1, left + (bw - bx) - 1);
	bottom = Math.min(bottom, con.bufferRows - 1, top + (bh - by) - 1);
	for (let y = top; y <= bottom; y++)
		for (let x = left; x <= right; x++) {
			const o = buf + ((by + y - top) * bw + (bx + x - left)) * 4;
			const ch = con.chars[y * con.width + x];
			m.writeU16(o, c.wide ? ch : narrow(ch));
			m.writeU16(o + 2, con.attrs[y * con.width + x]);
		}
	m.writeU16(pRect, left & 0xffff);
	m.writeU16(pRect + 2, top & 0xffff);
	m.writeU16(pRect + 4, right & 0xffff);
	m.writeU16(pRect + 6, bottom & 0xffff);
	c.ok();
});

// ReadConsoleOutputAttribute / Character(h, out, n, COORD at, *read): cells in reading order
// from at, wrapping lines, up to the end of the buffer
const readCells = (pick: 'attr' | 'char') => (c: CoverageCall) => {
	const con = consoleOf(c, c.arg(0));
	if (!con) return c.fail(ERROR_INVALID_HANDLE);
	const [out, n, at, pRead] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const x = at & 0xffff;
	const y = at >>> 16;
	if (x >= con.width || y >= con.bufferRows) {
		if (pRead !== 0) c.mem.writeU32(pRead, 0);
		return c.fail(ERROR_INVALID_PARAMETER);
	}
	const start = y * con.width + x;
	const count = Math.min(n, con.width * con.bufferRows - start);
	for (let i = 0; i < count; i++) {
		if (pick === 'attr') c.mem.writeU16(out + i * 2, con.attrs[start + i]);
		else if (c.wide) c.mem.writeU16(out + i * 2, con.chars[start + i]);
		else c.mem.writeU8(out + i, narrow(con.chars[start + i]));
	}
	if (pRead !== 0) c.mem.writeU32(pRead, count);
	c.ok();
};
def(K32, 'ReadConsoleOutputAttribute', 5, readCells('attr'));
def(K32, ['ReadConsoleOutputCharacterA', 'ReadConsoleOutputCharacterW'], 5, readCells('char'));

// ---------------------------------------------------------------------------
// ntdll

// raises an exception from a stub with no frame of its own to keep: the call's frame is
// rewritten into RaiseException(code, flags, 0, NULL) below the caller's stack pointer, so
// the exception address is the return address and continuing returns to the caller with
// the stack the stub's own return would leave
async function raiseFromStub(c: CoverageCall, argc: number, code: number, flags: number): Promise<void> {
	const ret = c.mem.readU32(c.cpu.esp);
	const esp = (c.cpu.esp + (argc - 4) * 4) >>> 0;
	c.cpu.esp = esp;
	c.mem.writeU32(esp, ret);
	c.mem.writeU32(esp + 4, code >>> 0);
	c.mem.writeU32(esp + 8, flags);
	c.mem.writeU32(esp + 12, 0);
	c.mem.writeU32(esp + 16, 0);
	await c.tailCall('kernel32.dll', 'RaiseException');
}

// DbgBreakPoint: EXCEPTION_BREAKPOINT through the process's handlers, as its int 3 raises it
def(NT, 'DbgBreakPoint', 0, (c) => raiseFromStub(c, 0, 0x8000_0003, 0));
// ShipAssert(?, ?): a failed assertion, STATUS_ASSERTION_FAILURE, not continuable
def(NT, 'ShipAssert', 2, (c) => raiseFromStub(c, 2, 0xc000_0420, 1));

// cached signing levels live in a file's kernel EA, which the VFS cannot hold; the levels
// set here are kept per file for the life of the machine
const signingLevels = new WeakMap<object, Map<string, number>>();
const levelsOf = (c: CoverageCall): Map<string, number> => {
	let m = signingLevels.get(c.host.kernel);
	if (!m) signingLevels.set(c.host.kernel, (m = new Map()));
	return m;
};

// SE_SIGNING_LEVEL order: the first level must be at least the second
def(NT, ['NtCompareSigningLevels', 'ZwCompareSigningLevels'], 2, (c) => {
	const [a, b] = [c.arg(0) & 0xff, c.arg(1) & 0xff];
	if (a > 14 || b > 14) return c.ret(STATUS_INVALID_PARAMETER);
	c.ret(a >= b ? STATUS_SUCCESS : STATUS_INVALID_SIGNING_LEVEL);
});

// NtGetCachedSigningLevel(File, *Flags, *SigningLevel, Thumbprint, *ThumbprintSize, *Algorithm)
def(NT, ['NtGetCachedSigningLevel', 'ZwGetCachedSigningLevel'], 6, (c) => {
	const rec = c.host.fileHandles.get(c.arg(0));
	if (!rec) return c.ret(STATUS_INVALID_HANDLE);
	const lvl = levelsOf(c).get(rec.posixPath);
	if (lvl === undefined) return c.ret(STATUS_NOT_FOUND);
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
	if (c.arg(2) !== 0) c.mem.writeU8(c.arg(2), lvl);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), 0);
	if (c.arg(5) !== 0) c.mem.writeU32(c.arg(5), 0);
	c.ret(STATUS_SUCCESS);
});

// NtSetCachedSigningLevel(Flags, InputSigningLevel, SourceFiles, SourceFileCount, TargetFile)
def(NT, ['NtSetCachedSigningLevel', 'ZwSetCachedSigningLevel'], 5, (c) => {
	const level = c.arg(1) & 0xff;
	if (level > 14) return c.ret(STATUS_INVALID_PARAMETER);
	const target = c.arg(4) !== 0 ? c.arg(4) : c.arg(3) > 0 && c.arg(2) !== 0 ? c.mem.readU32(c.arg(2)) : 0;
	const rec = c.host.fileHandles.get(target);
	if (!rec) return c.ret(STATUS_INVALID_HANDLE);
	levelsOf(c).set(rec.posixPath, level);
	c.ret(STATUS_SUCCESS);
});

interface BridgeView {
	tryDispatch(fn: string, args: readonly number[]): Promise<{ returnValue: number } | null>;
}
// the ported syscall bridge owns its own handle table; it answers first
async function viaBridge(c: CoverageCall, fn: string, argc: number): Promise<number | null> {
	let b: BridgeView | undefined;
	try {
		b = (c.host as unknown as { ntdllBridge?: BridgeView }).ntdllBridge;
	} catch {
		return null;
	}
	if (!b) return null;
	const args: number[] = [];
	for (let i = 0; i < 7; i++) args.push(i < argc ? c.arg(i) : 0);
	const r = await b.tryDispatch(fn, args);
	return r ? r.returnValue >>> 0 : null;
}

// NtQueryAttributesFile(OBJECT_ATTRIBUTES*, FILE_BASIC_INFORMATION*)
def(NT, ['NtQueryAttributesFile', 'ZwQueryAttributesFile'], 2, async (c) => {
	const [oa, out] = [c.arg(0), c.arg(1)];
	if (oa === 0 || out === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const br = await viaBridge(c, 'NtQueryAttributesFile', 2);
	if (br !== null) return c.ret(br);
	const us = c.mem.readU32(oa + 8);
	if (us === 0) return c.ret(STATUS_OBJECT_NAME_NOT_FOUND);
	let name = c.mem.readWString(c.mem.readU32(us + 4), c.mem.readU16(us) / 2);
	const root = c.mem.readU32(oa + 4);
	let posix: string;
	if (root !== 0) {
		const rec = c.host.fileHandles.get(root);
		if (!rec) return c.ret(STATUS_INVALID_HANDLE);
		posix = `${rec.posixPath.replace(/\/$/, '')}/${name.replace(/\\/g, '/')}`;
	} else {
		if (name.startsWith('\\??\\')) name = name.slice(4);
		posix = c.winToPosix(name);
	}
	const fs = c.host.kernel.fs;
	let st: { isDirectory: boolean; size: number; mtimeMs?: number };
	try {
		st = await fs.stat(posix);
	} catch {
		const parent = posix.slice(0, Math.max(1, posix.lastIndexOf('/')));
		return c.ret((await fs.exists(parent)) ? STATUS_OBJECT_NAME_NOT_FOUND : STATUS_OBJECT_PATH_NOT_FOUND);
	}
	const t = BigInt(Math.floor(st.mtimeMs ?? Date.now())) * 10000n + 116444736000000000n;
	for (let i = 0; i < 4; i++) c.mem.writeU64(out + i * 8, t);
	c.mem.writeU32(out + 32, st.isDirectory ? 0x10 : 0x20);
	c.mem.writeU32(out + 36, 0);
	c.ret(STATUS_SUCCESS);
});

// NtQueryEvent(h, EventBasicInformation (0), EVENT_BASIC_INFORMATION*, length, *returned)
def(NT, ['NtQueryEvent', 'ZwQueryEvent'], 5, async (c) => {
	const br = await viaBridge(c, 'NtQueryEvent', 5);
	if (br !== null) return c.ret(br);
	const [h, cls, buf, len, pRet] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	const tm = threadsOf(c);
	const obj = syncObject(tm, h);
	if (!obj) return c.ret(tm.getThreadByHandle(h) ? STATUS_OBJECT_TYPE_MISMATCH : STATUS_INVALID_HANDLE);
	if (obj.kind !== 'event') return c.ret(STATUS_OBJECT_TYPE_MISMATCH);
	if (cls !== 0) return c.ret(0xc000_0003); // STATUS_INVALID_INFO_CLASS
	if (len !== 8) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
	pollTimers(tm, timerState(c));
	// NotificationEvent (0) for manual reset, SynchronizationEvent (1) for auto reset
	c.mem.writeU32(buf, obj.manualReset ? 0 : 1);
	c.mem.writeU32(buf + 4, futexValue(tm, obj.futexSlot) === 1 ? 1 : 0);
	if (pRet !== 0) c.mem.writeU32(pRet, 8);
	c.ret(STATUS_SUCCESS);
});

// NtWaitForSingleObject(h, Alertable, LARGE_INTEGER *Timeout): the wait WaitForSingleObject
// does, in NTSTATUS terms (WAIT_OBJECT_0, WAIT_ABANDONED and WAIT_TIMEOUT share their values).
// A pool thread that has to wait yields and comes back to this call until the object
// signals or its timeout passes on the guest clock.
const waitDeadlines = new Map<string, number>();
def(NT, ['NtWaitForSingleObject', 'ZwWaitForSingleObject'], 3, async (c) => {
	const br = await viaBridge(c, 'NtWaitForSingleObject', 3);
	if (br !== null) return c.ret(br);
	const [h, , pTimeout] = [c.arg(0), c.arg(1), c.arg(2)];
	let ms = INFINITE;
	if (pTimeout !== 0) {
		const t = c.mem.readI64(pTimeout);
		ms = t < 0n ? Number(-t / 10000n) : Math.max(0, Number((t - 116444736000000000n) / 10000n) - Date.now());
		ms = Math.min(ms, INFINITE - 1);
	}
	const tm = threadsOf(c);
	const tid = tm.getCurrentTid();
	const key = `${tid}:${c.cpu.esp >>> 0}`;
	const first = await tm.waitForSingleObject(h, 0, tid);
	if (first === WAIT_FAILED) {
		waitDeadlines.delete(key);
		return c.ret(STATUS_INVALID_HANDLE);
	}
	if (first !== WAIT_TIMEOUT || ms === 0) {
		waitDeadlines.delete(key);
		return c.ret(first === WAIT_TIMEOUT ? STATUS_TIMEOUT : first);
	}
	if (hostOf(c).inCooperativeThread) {
		const now = guestNow(c.host);
		const deadline = waitDeadlines.get(key) ?? (ms === INFINITE ? Number.POSITIVE_INFINITY : now + ms);
		if (now >= deadline) {
			waitDeadlines.delete(key);
			return c.ret(STATUS_TIMEOUT);
		}
		waitDeadlines.set(key, deadline);
		return yieldThread(c);
	}
	const r = await tm.waitForSingleObject(h, ms, tid);
	c.ret(r === WAIT_FAILED ? STATUS_INVALID_HANDLE : r === WAIT_TIMEOUT ? STATUS_TIMEOUT : r);
});

// ---------------------------------------------------------------------------
// kernel32 K32* PSAPI wrappers and runtime helpers (Windows 7+)

def(K32, 'K32EnumProcessModules', 4, async (c) => {
	c.ret(await c.callHle('psapi.dll', 'EnumProcessModules', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]));
});

def(K32, 'K32GetProcessMemoryInfo', 3, async (c) => {
	c.ret(await c.callHle('psapi.dll', 'GetProcessMemoryInfo', [c.arg(0), c.arg(1), c.arg(2)]));
});

def(K32, ['K32GetProcessImageFileNameA', 'K32GetProcessImageFileNameW'], 3, async (c) => {
	const [, outPtr, nSize] = [c.arg(0), c.arg(1), c.arg(2)];
	if (outPtr === 0 || nSize === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const charBytes = c.wide ? 2 : 1;
	const tmpChars = 512;
	const tmp = c.scratch(tmpChars * charBytes);
	let dosPath = 'C:\\app.exe';
	try {
		const fn = c.wide ? 'GetModuleFileNameW' : 'GetModuleFileNameA';
		const got = await c.callHle('kernel32.dll', fn, [0, tmp, tmpChars]);
		if (got > 0) {
			const read = c.str(tmp, c.wide);
			if (read.length > 0) dosPath = read;
		}
	} finally {
		c.mem.heapFree(tmp);
	}
	const ntPath = /^[A-Za-z]:[\\/]/.test(dosPath)
		? `\\Device\\HarddiskVolume1\\${dosPath.slice(3)}`
		: dosPath;
	if (ntPath.length >= nSize) {
		c.mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
		return c.ret(0);
	}
	const written = c.wide
		? c.mem.writeWString(outPtr, ntPath, nSize)
		: c.mem.writeCString(outPtr, ntPath, nSize);
	c.mem.setLastError(0);
	c.ret(written);
});

def(K32, 'CheckRemoteDebuggerPresent', 2, (c) => {
	const pbPresent = c.arg(1);
	if (pbPresent === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(pbPresent, 0);
	c.ok();
});

def(K32, 'AttachConsole', 1, (c) => {
	c.fail(ERROR_INVALID_HANDLE);
});

def(K32, 'CreateFiber', 3, (c) => {
	const [stackSize, startAddr, param] = [c.arg(0), c.arg(1), c.arg(2)];
	if (startAddr === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const fiberPtr = c.mem.heapAlloc(64, true);
	if (fiberPtr === 0) return c.fail(ERROR_NOT_ENOUGH_MEMORY);
	// Match ConvertThreadToFiber layout: [0]=param, [4]=startAddr, [8]=stackSize
	c.mem.writeU32(fiberPtr + 0, param);
	c.mem.writeU32(fiberPtr + 4, startAddr);
	c.mem.writeU32(fiberPtr + 8, stackSize);
	c.mem.setLastError(0);
	c.ret(fiberPtr);
});

def(K32, 'DeleteFiber', 1, (c) => {
	const fiberPtr = c.arg(0);
	if (fiberPtr !== 0) c.mem.heapFree(fiberPtr);
	c.ret(0);
});

def(K32, 'ConvertFiberToThread', 0, (c) => {
	c.ok();
});

def(K32, 'SwitchToFiber', 1, (c) => {
	c.ret(0);
});

// ---------------------------------------------------------------------------
// Async file I/O completion routines (ReadFileEx / WriteFileEx) and condition
// variable waits (SleepConditionVariableCS)

const ERROR_TIMEOUT = 1460;

async function fileIoEx(c: CoverageCall, isWrite: boolean): Promise<void> {
	const [hFile, buf, len, ov, completion] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (ov === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const xferPtr = c.scratch(4);
	c.mem.writeU32(xferPtr, 0);
	const ok = await c.callHle('kernel32.dll', isWrite ? 'WriteFile' : 'ReadFile', [hFile, buf, len, xferPtr, ov]);
	const xfer = c.mem.readU32(xferPtr);
	c.mem.heapFree(xferPtr);
	const err = ok !== 0 ? 0 : c.mem.getLastError();
	c.mem.writeU32(ov + 0, err === 0 ? 0 : err);
	c.mem.writeU32(ov + 4, xfer);
	if (completion !== 0 && ok !== 0) {
		await c.callGuest(completion, [err, xfer, ov]);
	}
	c.ret(ok !== 0 ? 1 : 0);
}

def(K32, 'ReadFileEx', 5, (c) => fileIoEx(c, false));
def(K32, 'WriteFileEx', 5, (c) => fileIoEx(c, true));

// Condition variables and SRW locks (PE32 and PE64 via defBoth).
// SleepConditionVariableCS and SleepConditionVariableSRW park and yield
// cooperatively until WakeConditionVariable / WakeAllConditionVariable bumps
// the CV sequence word or dwMilliseconds expires.
interface ParkedCvWait {
	cv: number;
	seq: number;
	deadlineMs: number;
}
const parkedCvWaits = new WeakMap<CoverageHost, Map<number, ParkedCvWait>>();
const getParkedCvMap = (host: CoverageHost): Map<number, ParkedCvWait> => {
	let m = parkedCvWaits.get(host);
	if (!m) {
		m = new Map();
		parkedCvWaits.set(host, m);
	}
	return m;
};

defBoth(K32, ['InitializeSRWLock', 'InitializeConditionVariable'], 1, (c) => {
	const ptr = c.arg(0) >>> 0;
	if (ptr !== 0) {
		c.mem.writeU32(ptr, 0);
		if (c.x64) c.mem.writeU32((ptr + 4) >>> 0, 0);
	}
	c.ret(0);
});

defBoth(
	K32,
	['AcquireSRWLockExclusive', 'AcquireSRWLockShared', 'ReleaseSRWLockExclusive', 'ReleaseSRWLockShared'],
	1,
	(c) => {
		c.ret(0);
	}
);

defBoth(K32, ['TryAcquireSRWLockExclusive', 'TryAcquireSRWLockShared'], 1, (c) => {
	c.ret(1);
});

defBoth(K32, ['WakeConditionVariable', 'WakeAllConditionVariable'], 1, (c) => {
	const cv = c.arg(0) >>> 0;
	if (cv !== 0) {
		c.mem.writeU32(cv, (c.mem.readU32(cv) + 1) >>> 0);
	}
	const h = hostOf(c);
	const tm = h.threads;
	const hadBlocked =
		!h.inCooperativeThread && tm.hasWaitBlockedCooperativeThread(tm.getCurrentTid());
	tm.wakeCooperativeThreads();
	if (hadBlocked) {
		h.yieldMainThread = true;
	}
	c.ret(0);
});

async function sleepConditionVariable(
	c: CoverageCall,
	cv: number,
	lock: number,
	ms: number
): Promise<void> {
	if (cv === 0 || lock === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (ms === 0) {
		return c.fail(ERROR_TIMEOUT);
	}
	const h = hostOf(c);
	const tm = h.threads;
	const curTid = tm.getCurrentTid();
	if (h.inCooperativeThread) {
		const waits = getParkedCvMap(c.host);
		const existing = waits.get(curTid);
		const curSeq = c.mem.readU32(cv) >>> 0;
		const nowClock = Date.now() + (h.virtualTimeOffsetMs ?? 0);
		if (existing && existing.cv === cv) {
			if (curSeq !== existing.seq) {
				waits.delete(curTid);
				c.ok();
				return;
			}
			if (ms < 0xffff_fffe && nowClock >= existing.deadlineMs) {
				waits.delete(curTid);
				return c.fail(ERROR_TIMEOUT);
			}
			tm.markCooperativeWaitBlocked(curTid, Math.min(ms, 100));
			yieldThread(c);
			return;
		}
		waits.set(curTid, {
			cv,
			seq: curSeq,
			deadlineMs: ms < 0xffff_fffe ? nowClock + ms : Number.POSITIVE_INFINITY,
		});
		tm.markCooperativeWaitBlocked(curTid, Math.min(ms, 100));
		yieldThread(c);
		return;
	}
	const seqBefore = c.mem.readU32(cv) >>> 0;
	const maxRounds = ms >= 0xffff_fffe && (h.callbackDepth ?? 0) > 0 ? 64 : 1;
	for (let round = 0; round < maxRounds && !h.exited; round++) {
		const coop = tm.getRunnableCooperativeThreads(curTid, performance.now());
		if (coop.length === 0) break;
		for (const ct of coop) {
			await tm.runThreadCooperative(ct, () => (c.mem.readU32(cv) >>> 0) !== seqBefore);
			if ((c.mem.readU32(cv) >>> 0) !== seqBefore) break;
		}
		if ((c.mem.readU32(cv) >>> 0) !== seqBefore) break;
	}
	if ((c.mem.readU32(cv) >>> 0) !== seqBefore) {
		c.ok();
		return;
	}
	const adv = Math.min(ms, 16);
	advanceClock(c.host, adv);
	h.yieldMainThread = true;
	c.ok();
}

// SleepConditionVariableCS(ConditionVariable, CriticalSection, dwMilliseconds)
defBoth(K32, 'SleepConditionVariableCS', 3, async (c) => {
	await sleepConditionVariable(c, c.arg(0) >>> 0, c.arg(1) >>> 0, c.arg(2) >>> 0);
});

// SleepConditionVariableSRW(ConditionVariable, SRWLock, dwMilliseconds, Flags)
defBoth(K32, 'SleepConditionVariableSRW', 4, async (c) => {
	await sleepConditionVariable(c, c.arg(0) >>> 0, c.arg(1) >>> 0, c.arg(2) >>> 0);
});

// ---------------------------------------------------------------------------
// Address-based synchronization (WaitOnAddress / WakeByAddressSingle / WakeByAddressAll)
// PE32 and PE64 via defBoth. Cooperative threads park and yield until the value at
// Address changes, WakeByAddress* marks them woken, or dwMilliseconds expires.

interface ParkedAddrWait {
	addr: number;
	size: number;
	woken: boolean;
	deadlineMs: number;
}
const parkedAddrWaits = new WeakMap<CoverageHost, Map<number, ParkedAddrWait>>();
const getParkedAddrMap = (host: CoverageHost): Map<number, ParkedAddrWait> => {
	let m = parkedAddrWaits.get(host);
	if (!m) {
		m = new Map();
		parkedAddrWaits.set(host, m);
	}
	return m;
};

function addrValuesEqual(c: CoverageCall, addr: number, cmp: number, size: number): boolean {
	switch (size) {
		case 1:
			return c.mem.readU8(addr) === c.mem.readU8(cmp);
		case 2:
			return c.mem.readU16(addr) === c.mem.readU16(cmp);
		case 4:
			return (c.mem.readU32(addr) >>> 0) === (c.mem.readU32(cmp) >>> 0);
		case 8:
			return c.mem.readU64(addr) === c.mem.readU64(cmp);
		default:
			return false;
	}
}

function wakeByAddress(c: CoverageCall, wakeAll: boolean): void {
	const addr = c.arg(0) >>> 0;
	const waits = getParkedAddrMap(c.host);
	let wokeAny = false;
	if (addr !== 0) {
		for (const w of waits.values()) {
			if (w.addr === addr && !w.woken) {
				w.woken = true;
				wokeAny = true;
				if (!wakeAll) break;
			}
		}
	}
	const h = hostOf(c);
	const tm = h.threads;
	const hadBlocked =
		!h.inCooperativeThread && tm.hasWaitBlockedCooperativeThread(tm.getCurrentTid());
	if (wokeAny || addr !== 0) {
		tm.wakeCooperativeThreads();
	}
	if (hadBlocked && wokeAny) {
		h.yieldMainThread = true;
	}
	c.ret(0);
}

defBoth(K32, 'WakeByAddressSingle', 1, (c) => wakeByAddress(c, false));
defBoth(K32, 'WakeByAddressAll', 1, (c) => wakeByAddress(c, true));

// WaitOnAddress(Address, CompareAddress, AddressSize, dwMilliseconds)
defBoth(K32, 'WaitOnAddress', 4, async (c) => {
	const addr = c.arg(0) >>> 0;
	const cmp = c.arg(1) >>> 0;
	const size = c.arg(2) >>> 0;
	const ms = c.arg(3) >>> 0;
	if (addr === 0 || cmp === 0 || (size !== 1 && size !== 2 && size !== 4 && size !== 8)) {
		return c.fail(ERROR_INVALID_PARAMETER);
	}
	if (!addrValuesEqual(c, addr, cmp, size)) {
		c.ok();
		return;
	}
	if (ms === 0) {
		return c.fail(ERROR_TIMEOUT);
	}
	const h = hostOf(c);
	const tm = h.threads;
	const curTid = tm.getCurrentTid();
	if (h.inCooperativeThread) {
		const waits = getParkedAddrMap(c.host);
		const existing = waits.get(curTid);
		const nowClock = Date.now() + (h.virtualTimeOffsetMs ?? 0);
		if (existing && existing.addr === addr && existing.size === size) {
			if (existing.woken || !addrValuesEqual(c, addr, cmp, size)) {
				waits.delete(curTid);
				c.ok();
				return;
			}
			if (ms < 0xffff_fffe && nowClock >= existing.deadlineMs) {
				waits.delete(curTid);
				return c.fail(ERROR_TIMEOUT);
			}
			tm.markCooperativeWaitBlocked(curTid, Math.min(ms, 100));
			yieldThread(c);
			return;
		}
		waits.set(curTid, {
			addr,
			size,
			woken: false,
			deadlineMs: ms < 0xffff_fffe ? nowClock + ms : Number.POSITIVE_INFINITY,
		});
		tm.markCooperativeWaitBlocked(curTid, Math.min(ms, 100));
		yieldThread(c);
		return;
	}
	const maxRounds = ms >= 0xffff_fffe && (h.callbackDepth ?? 0) > 0 ? 64 : 1;
	for (let round = 0; round < maxRounds && !h.exited; round++) {
		const coop = tm.getRunnableCooperativeThreads(curTid, performance.now());
		if (coop.length === 0) break;
		for (const ct of coop) {
			await tm.runThreadCooperative(ct, () => !addrValuesEqual(c, addr, cmp, size));
			if (!addrValuesEqual(c, addr, cmp, size)) break;
		}
		if (!addrValuesEqual(c, addr, cmp, size)) break;
	}
	if (!addrValuesEqual(c, addr, cmp, size)) {
		c.ok();
		return;
	}
	const adv = Math.min(ms, 16);
	advanceClock(c.host, adv);
	h.yieldMainThread = true;
	c.ok();
});

// FreeLibraryAndExitThread(hLibModule, dwExitCode)
// PE32 and PE64 via defBoth. FreeLibrary is a no-op returning 1 in win32Hle;
// dispatch ExitThread(dwExitCode) directly without returning.
defBoth(K32, 'FreeLibraryAndExitThread', 2, async (c) => {
	const hModule = c.arg(0);
	const exitCode = c.arg(1);
	if (c.x64) {
		const x = c.cpu as unknown as { rcx: bigint; rax: bigint };
		x.rcx = BigInt(exitCode >>> 0);
		c.returned = true;
		await c.host.dispatch(c.cpu, c.host.imports.register('kernel32.dll', 'ExitThread').thunkAddr);
		x.rax = BigInt(exitCode >>> 0);
		return;
	}
	await c.callHle('kernel32.dll', 'FreeLibrary', [hModule]);
	// ExitThread(code) does not return: drop hModule so the frame reads [ret][code]
	const retAddr = c.mem.readU32(c.cpu.esp);
	c.cpu.esp = (c.cpu.esp + 4) >>> 0;
	c.mem.writeU32(c.cpu.esp, retAddr);
	c.returned = true;
	await c.host.dispatch(c.cpu, c.host.imports.register('kernel32.dll', 'ExitThread').thunkAddr);
});
