// vibeOS process runtime: inbox, kernel requests, spawn, wait, signals,
// process groups and sessions. Translated from
// wasm/xfce/session-wasm/proc/vibeos-proc.c (vibeOS), function order kept.
//
// busybox.wasm drains the inbox ring on a pump pthread and runs signal
// handlers on a signal pthread. This process has one thread: every blocking
// call waits on the ring's seq word with Atomics.wait and drains the ring
// itself (pump ()), so replies, child statuses and signals arrive while it
// waits, and checkpoints () lets a busy loop see them. Handlers run inside
// pump (), as on the signal thread they run between the main thread's
// instructions. Excluded: the CPU counters (vibeos-cpu.c; the kernel's
// cpuPtr points at a zero word), setpriority/getpriority wraps (BusyBox in
// this configuration has no nice or renice), vibeos_proc_available ().

import { mod } from './module.ts';
import { ECHILD, EINTR, ENOSYS, EAGAIN } from './errno.ts';
import { sigActions, SA_SIGINFO, SA_RESTART, SIG_IGN, raiseUnmasked, _NSIG } from './signal.ts';

// request codes (vibeos-proc.h)
export const K = {
	READ: 1, WRITE: 2, IOCTL: 3, OPENPT: 4, OPENPTS: 5, PIPE: 6, SETSID: 7, SETPGID: 8, GETPGID: 9, GETSID: 10,
	VFORK: 11, EXEC: 12, CLOSE: 13, VEXIT: 14, KILL: 15, SIGDISP: 16, OPENTTY: 17, FS: 18, UNAME: 19,
	PICK_WINDOW: 20, PROC_AVAILABLE: 21, SETPRIORITY: 22, GETPRIORITY: 23, WAITED: 24,
};

// frame types
const FRAME_DATA = 1, FRAME_CLOSE = 2, FRAME_SIGNAL = 3, FRAME_CHILD = 4, FRAME_REPLY = 5, FRAME_KSTATE = 6, FRAME_PGID = 7;

const INBOX_CAP = 1 << 20;
const RING_HEADER = 32;
const MAX_CHILDREN = 256;

interface Child {
	pid: number;
	pgid: number;
	state: number;	// 0 free, 1 running, 2 exited, not yet waited
	status: number;
}

interface Reply {
	done: boolean;
	value: number;
	payload: Uint8Array | null;
}

// the ring header words: seq, head, tail, closed, cap, 3 reserved
let header: Int32Array | null = null;
let ringData: Uint8Array | null = null;
const children: Child[] = Array.from({ length: MAX_CHILDREN }, () => ({ pid: 0, pgid: 0, state: 0, status: 0 }));
const replies = new Map<number, Reply>();
let changeWord = 0;
let nextToken = 1;
let caughtSignals = 0;
let caughtNorestart = 0;
let selfPid = -1;
let parentPid = 1;
let selfPgid = -1;
let selfSid = -1;
let pumping = false;

// set by kfd.ts and syscalls.ts (vibeos-kfd.c's weak symbols here)
export const hooks = {
	vforkActive: (): boolean => false,
	vforkPid: (): number => 0,
	procAs: (): number => 0,
	vforkExit: (status: number): never => { throw new Error('vfork exit ' + status); },
	kfdSetup: (): void => {},
	kfdState: (id: number, mask: number): void => {},
	// write all of BYTES to FD, or close it (the pump's fd tasks)
	fdWrite: (fd: number, bytes: Uint8Array): void => {},
	fdClose: (fd: number): void => {},
	getpgidSyscall: (pid: number): number => -ENOSYS,
	funcsOnExit: (): void => {},
	realExit: (status: number): never => { throw new Error('exit ' + status); },
};

function notifyChange(): void {
	changeWord = (changeWord + 1) >>> 0;
}

// Waits up to MS milliseconds for inbox activity, draining what arrived.
// The seq word is read before the drain, so a frame written meanwhile ends
// the wait at once.
function waitInbox(ms: number): void {
	if (header == null) {
		const sab = new Int32Array(new SharedArrayBuffer(4));
		Atomics.wait(sab, 0, 0, Math.min(ms, 50));
		return;
	}
	const seq = Atomics.load(header, 0);
	const before = changeWord;
	pump();
	if (changeWord !== before) return;
	Atomics.wait(header, 0, seq, ms === Infinity ? undefined : ms);
	pump();
}

export function vibeosProcIdleWait(ms: number): void {
	waitInbox(ms);
}

export function vibeosProcSignalCount(restartable: boolean): number {
	return restartable ? caughtNorestart : caughtSignals;
}

export function vibeosProcChangeWord(): number {
	return changeWord;
}

export function vibeosProcFdChanged(): void {
	notifyChange();
}

export function vibeosProcChangeWait(word: number, ms: number): void {
	if (changeWord !== word) return;
	waitInbox(ms);
}

export function vibeosProcSelf(): number {
	return selfPid;
}

export function vibeosProcActive(): boolean {
	return selfPid > 0;
}

function childExited(pid: number, status: number): void {
	for (const c of children) {
		if (c.state === 1 && c.pid === pid) {
			c.state = 2;
			c.status = status;
			break;
		}
	}
	notifyChange();
}

function childPgid(pid: number, pgid: number): void {
	for (const c of children) if (c.state !== 0 && c.pid === pid) c.pgid = pgid;
}

function replyArrived(token: number, value: number, payload: Uint8Array): void {
	const r = replies.get(token);
	if (r) {
		r.value = value;
		r.payload = payload.length > 0 ? payload.slice() : null;
		r.done = true;
	}
	notifyChange();
}

// run_signal (): a signal the kernel delivers because this process
// catches it. Blocking calls see the count change and return EINTR (or
// restart, with SA_RESTART).
function runSignal(sig: number): void {
	let restart = false;
	if (sig > 0 && sig < _NSIG) {
		const sa = sigActions[sig];
		restart = (sa.flags & SA_RESTART) !== 0;
		if (!(sa.flags & SA_SIGINFO) && sa.handler === SIG_IGN) return;
	}
	raiseUnmasked(sig);
	caughtSignals++;
	if (!restart) caughtNorestart++;
	notifyChange();
}

// A handler that makes a syscall (vi's SIGWINCH handler redraws the
// screen) waits for the kernel's reply in this inbox, so pump () must run
// again inside it; with pumping still set that wait never ended. A signal
// that arrives during a handler waits for it to return, as on
// vibeos-proc.c's signal thread, which runs one handler at a time.
let inHandler = false;
const heldSignals: number[] = [];
function runSignalPumping(sig: number): void {
	if (inHandler) {
		heldSignals.push(sig);
		return;
	}
	inHandler = true;
	pumping = false;
	try {
		runSignal(sig);
		while (heldSignals.length) runSignal(heldSignals.shift()!);
	} finally {
		inHandler = false;
		pumping = true;
	}
}

// vibeos_proc_catching_signals (): the signal thread. Handlers run in
// pump () here; nothing to start.
export function vibeosProcCatchingSignals(): void {}

// pump_main (): one pass over what the ring holds
export function pump(): void {
	if (header == null || ringData == null || pumping) return;
	pumping = true;
	try {
		const cap = ringData.length;
		const view = new DataView(ringData.buffer, ringData.byteOffset, cap);
		let head = Atomics.load(header, 1) >>> 0;
		let tail = Atomics.load(header, 2) >>> 0;
		const word = (at: number) => {
			const p = at % cap;
			if (p + 4 <= cap) return view.getUint32(p, true);
			let v = 0;
			for (let i = 0; i < 4; i++) v |= ringData![(p + i) % cap] << (8 * i);
			return v >>> 0;
		};
		const bytes = (at: number, n: number) => {
			const out = new Uint8Array(n);
			for (let i = 0, p = at % cap; i < n;) {
				const k = Math.min(n - i, cap - p);
				out.set(ringData!.subarray(p, p + k), i);
				i += k;
				p = 0;
			}
			return out;
		};
		// frames are handled after the tail moves past them, as in
		// pump_main (), and a handler may itself drain more of them
		while (tail !== head) {
			const type = word(tail), a = word(tail + 4), b = word(tail + 8), len = word(tail + 12);
			const padded = (len + 3) & ~3;
			const payload = bytes(tail + 16, len);
			tail = (tail + 16 + padded) >>> 0;
			Atomics.store(header, 2, tail | 0);
			switch (type) {
				case FRAME_DATA:
					hooks.fdWrite(a | 0, payload);
					break;
				case FRAME_CLOSE:
					hooks.fdClose(a | 0);
					break;
				case FRAME_SIGNAL:
					runSignalPumping(a | 0);
					// the handler's own pumps may have moved the tail
					tail = Atomics.load(header, 2) >>> 0;
					break;
				case FRAME_CHILD:
					childExited(a | 0, b | 0);
					break;
				case FRAME_REPLY:
					replyArrived(a | 0, b | 0, payload);
					break;
				case FRAME_KSTATE:
					hooks.kfdState(a | 0, b | 0);
					notifyChange();
					break;
				case FRAME_PGID:
					childPgid(a | 0, b | 0);
					break;
				default:
					mod().printErr?.(`vibeos-proc: unknown inbox frame ${type}`);
					break;
			}
			head = Atomics.load(header, 1) >>> 0;
		}
	} finally {
		pumping = false;
	}
}

// Lets a loop that makes no blocking call see signals and child exits
// (busybox.wasm's pump thread delivers them concurrently).
export function checkpoint(): void {
	if (header != null && Atomics.load(header, 1) !== Atomics.load(header, 2)) pump();
}

// __wrap_exit (): atexit handlers, the worker's exit report, the end
export function wrapExit(status: number): never {
	if (hooks.vforkActive()) hooks.vforkExit(status);
	hooks.funcsOnExit();
	mod().vibeosProc?.exiting(status);
	return hooks.realExit(status);
}

// vibeos_proc_init (): the inbox, the identity, the inherited descriptors
export function vibeosProcInit(): void {
	const proc = mod().vibeosProc;
	if (!proc) {
		selfPid = 42;
		return;
	}
	// the ring, then the 8-byte CPU time word the kernel reads (kept 0)
	const buffer = new SharedArrayBuffer(RING_HEADER + INBOX_CAP + 8);
	header = new Int32Array(buffer, 0, RING_HEADER / 4);
	ringData = new Uint8Array(buffer, RING_HEADER, INBOX_CAP);
	header[4] = INBOX_CAP;
	// emscripten_get_heap_max (): 2 GiB, -sALLOW_MEMORY_GROWTH's maximum
	proc.inbox(0, INBOX_CAP, { buffer }, 2147483648, RING_HEADER + INBOX_CAP);
	selfPid = proc.pid;
	parentPid = proc.ppid;
	selfPgid = proc.pgid || proc.pid;
	selfSid = proc.sid || proc.pid;
	hooks.kfdSetup();
}

// reply_wait (): with INTERRUPTIBLE, a caught signal makes it ask the
// kernel to cancel the request (the kernel answers once, with the result
// or -EINTR)
function replyWait(token: number, interruptible: boolean): Reply {
	const signals = vibeosProcSignalCount(false);
	let cancelled = false;
	for (;;) {
		const r = replies.get(token)!;
		if (r.done) {
			replies.delete(token);
			return r;
		}
		if (interruptible && !cancelled && vibeosProcSignalCount(false) !== signals) {
			cancelled = true;
			mod().vibeosProc!.k({ op: 'cancel', token });
		}
		waitInbox(1000);
	}
}

export interface KResult {
	value: number;
	payload: Uint8Array;
}

const none = new Uint8Array(0);

// vibeos_k_call (): request OP as process AS (0: this process); the reply
// value (>= 0) or -errno and the reply payload, at most OUT_CAP bytes
export function vibeosKCall(op: number, as: number, a: number, b: number, c: number, input: Uint8Array | null,
	outCap: number, interruptible: boolean): KResult {
	if (selfPid < 0) return { value: -ENOSYS, payload: none };
	const token = nextToken++;
	replies.set(token, { done: false, value: 0, payload: null });
	// the kernel takes the bytes' buffer (a transfer): always a copy of
	// its own
	mod().vibeosProc!.k({ op, token, as, a, b, c, bytes: input && input.length > 0 ? input.slice() : null });
	const r = replyWait(token, interruptible);
	let payload = r.payload ?? none;
	if (payload.length > outCap) payload = payload.subarray(0, outCap);
	return { value: r.value, payload };
}

// vibeos_k_post (): a request without a reply
export function vibeosKPost(op: number, as: number, a: number, b: number, c: number): void {
	if (selfPid < 0) return;
	mod().vibeosProc!.k({ op, token: 0, as, a, b, c, bytes: null });
}

export function vibeosProcChildAdd(pid: number, pgid: number): number {
	for (let i = 0; i < MAX_CHILDREN; i++) {
		const c = children[i];
		if (c.state === 0) {
			c.state = 1;
			c.pid = pid;
			c.pgid = pgid;
			return i;
		}
	}
	mod().printErr?.(`vibeos-proc: child table full, pid ${pid} cannot be waited for`);
	return -1;
}

// vibeos_proc_spawn (): BusyBox starts programs with vfork () and
// execve () only; kept for the runtime's completeness
export function vibeosProcSpawn(path: string, argv: string[], envp: string[], cwd: string, detached: boolean,
	inheritable: () => unknown[], ignored: () => number[]): number {
	if (selfPid < 0) return -ENOSYS;
	const token = nextToken++;
	replies.set(token, { done: false, value: 0, payload: null });
	mod().vibeosProc!.spawn({
		token, path, argv, envp, cwd: cwd || '/', detached, stdoutFd: -1, stderrFd: -1,
		fds: inheritable(), sigign: ignored(),
	});
	const r = replyWait(token, false);
	if (r.value <= 0) return r.value < 0 ? r.value : -EAGAIN;
	const pgid = r.payload && r.payload.length >= 4 ? new DataView(r.payload.buffer, r.payload.byteOffset).getInt32(0, true) : selfPgid;
	if (!detached) vibeosProcChildAdd(r.value, pgid);
	return r.value;
}

// __syscall_wait4 (): PID > 0 one child, -1 any, 0 this process group,
// < -1 group -PID. No stopped children: WUNTRACED and WCONTINUED add
// nothing. Returns the pid (STATUS.value: the wait status), 0 or -errno.
export const WNOHANG = 1, WUNTRACED = 2;
export function syscallWait4(pid: number, status: { value: number } | null, options: number): number {
	const signals = vibeosProcSignalCount(true);
	const group = pid === 0 ? vibeosProcPgid() : pid < -1 ? -pid : 0;
	for (;;) {
		pump();
		let haveChild = false;
		for (const c of children) {
			if (c.state === 0) continue;
			if (pid > 0 && c.pid !== pid) continue;
			if (group > 0 && c.pgid !== group) continue;
			haveChild = true;
			if (c.state === 2) {
				const found = c.pid;
				if (status) status.value = c.status;
				c.state = 0;
				vibeosKPost(K.WAITED, hooks.procAs(), found, 0, 0);
				return found;
			}
		}
		if (!haveChild) return -ECHILD;
		if (options & WNOHANG) return 0;
		// a caught signal without SA_RESTART interrupts waitpid ()
		if (vibeosProcSignalCount(true) !== signals) return -EINTR;
		waitInbox(1000);
	}
}

// kill (): returns 0 or -errno (the libc layer sets errno)
export function kill(pid: number, sig: number): number {
	if (selfPid < 0) return -63;
	if (pid === 0) pid = -vibeosProcPgid();
	const r = vibeosKCall(K.KILL, hooks.procAs(), pid, sig, 0, null, 0, false);
	return r.value < 0 ? r.value : 0;
}

export function getpid(): number {
	if (hooks.vforkActive()) return hooks.vforkPid();
	return selfPid > 0 ? selfPid : 42;
}

export function getppid(): number {
	if (hooks.vforkActive()) return selfPid;
	return parentPid;
}

export function vibeosProcPgid(): number {
	if (hooks.vforkActive()) return hooks.getpgidSyscall(0);
	return selfPgid;
}

// sigsuspend (): waits with MASK until a caught signal was delivered, then
// EINTR. The mask does not hold the kernel's signals (see signal.ts).
export function sigsuspendWait(): void {
	const before = vibeosProcSignalCount(false);
	while (vibeosProcSignalCount(false) === before) waitInbox(1000);
}

export function syscallSetsid(): number {
	if (selfPid < 0) return -ENOSYS;
	const value = vibeosKCall(K.SETSID, hooks.procAs(), 0, 0, 0, null, 0, false).value;
	if (value > 0 && !hooks.vforkActive()) selfSid = selfPgid = value;
	return value;
}

export function syscallSetpgid(pid: number, pgid: number): number {
	const as = hooks.procAs();
	if (selfPid < 0) return -ENOSYS;
	if (pid === 0) pid = as ? as : selfPid;
	if (pgid === 0) pgid = pid;
	const value = vibeosKCall(K.SETPGID, as, pid, pgid, 0, null, 0, false).value;
	if (value < 0) return value;
	if (pid === selfPid && !hooks.vforkActive()) selfPgid = pgid;
	childPgid(pid, pgid);
	return 0;
}

export function syscallGetpgid(pid: number): number {
	if (selfPid < 0) return -ENOSYS;
	if (pid === 0 && !hooks.vforkActive()) return selfPgid;
	return vibeosKCall(K.GETPGID, hooks.procAs(), pid, 0, 0, null, 0, false).value;
}
hooks.getpgidSyscall = syscallGetpgid;

export function syscallGetsid(pid: number): number {
	if (selfPid < 0) return -ENOSYS;
	if (pid === 0 && !hooks.vforkActive()) return selfSid;
	return vibeosKCall(K.GETSID, hooks.procAs(), pid, 0, 0, null, 0, false).value;
}
