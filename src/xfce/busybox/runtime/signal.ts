// Signal dispositions, masks and raise () as busybox.wasm has them:
// Emscripten's system/lib/libc/sigaction.c, raise.c and pthread_sigmask.c
// (MIT/NCSA, Copyright 2021 The Emscripten Authors), musl's signal.c,
// sigset functions and the generic Linux signal numbers. The kernel side
// (which dispositions the kernel learns, the signal delivery thread) is
// vibeos-kfd.c and vibeos-proc.c, in kfd.ts and proc.ts.
//
// Masks are per thread in busybox.wasm (thread_local __sig_mask). Signals
// from the kernel run on vibeos-proc.c's signal thread, whose mask is
// always empty, so they are never held by the main thread's mask: the inbox
// pump here delivers them with raiseUnmasked ().

export const SIGHUP = 1, SIGINT = 2, SIGQUIT = 3, SIGILL = 4, SIGTRAP = 5, SIGABRT = 6, SIGBUS = 7, SIGFPE = 8,
	SIGKILL = 9, SIGUSR1 = 10, SIGSEGV = 11, SIGUSR2 = 12, SIGPIPE = 13, SIGALRM = 14, SIGTERM = 15, SIGSTKFLT = 16,
	SIGCHLD = 17, SIGCONT = 18, SIGSTOP = 19, SIGTSTP = 20, SIGTTIN = 21, SIGTTOU = 22, SIGURG = 23, SIGXCPU = 24,
	SIGXFSZ = 25, SIGVTALRM = 26, SIGPROF = 27, SIGWINCH = 28, SIGPOLL = 29, SIGPWR = 30, SIGSYS = 31;
export const _NSIG = 65;
export const SA_NOCLDSTOP = 1, SA_NOCLDWAIT = 2, SA_SIGINFO = 4, SA_ONSTACK = 0x08000000, SA_RESTART = 0x10000000,
	SA_NODEFER = 0x40000000, SA_RESETHAND = 0x80000000;
export const SIG_BLOCK = 0, SIG_UNBLOCK = 1, SIG_SETMASK = 2;

export type Handler = ((sig: number) => void) | 0 | 1;
export const SIG_DFL = 0, SIG_IGN = 1;

export interface Sigaction {
	handler: Handler;
	flags: number;
	mask: bigint;
}

// sigset_t: bit sig-1 of a 64-bit set (musl's layout)
export type Sigset = bigint;
export const sigemptyset = (): Sigset => 0n;
export const sigfillset = (): Sigset => 0xffffffffffffffffn;
export const sigaddset = (s: Sigset, sig: number): Sigset => s | (1n << BigInt(sig - 1));
export const sigdelset = (s: Sigset, sig: number): Sigset => s & ~(1n << BigInt(sig - 1));
export const sigismember = (s: Sigset, sig: number): boolean => (s & (1n << BigInt(sig - 1))) !== 0n;

const empty = (): Sigaction => ({ handler: SIG_DFL, flags: 0, mask: 0n });

// struct sigaction __sig_actions[_NSIG]
export const sigActions: Sigaction[] = Array.from({ length: _NSIG }, empty);

const st: { mask: Sigset; pending: Sigset } = { mask: 0n, pending: 0n };

// sigaction.c __sigaction (): returns 0, or -1 with EINVAL
export function realSigaction(sig: number, sa: Sigaction | null, old: Sigaction | null): number {
	if (sig < 0 || sig >= _NSIG) return -1;
	if (old) Object.assign(old, sigActions[sig]);
	if (sa) sigActions[sig] = { ...sa };
	return 0;
}

// raise.c default_actions: stop and continue are ignored
const ABORT = 1, TERMINATE = 2;
const defaultActions: number[] = [];
[SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGQUIT, SIGSEGV, SIGSYS, SIGTRAP, SIGXCPU, SIGXFSZ].forEach((s) => { defaultActions[s] = ABORT; });
[SIGALRM, SIGHUP, SIGINT, SIGKILL, SIGPIPE, SIGTERM, SIGUSR1, SIGUSR2, SIGPOLL, SIGPROF, SIGVTALRM].forEach((s) => { defaultActions[s] = TERMINATE; });

// the process-ending actions: set by start.ts (abort (), _Exit ())
export const actions = {
	abort: (): never => { throw new Error('abort'); },
	exit: (status: number): never => { throw new Error('_Exit ' + status); },
};

function runAction(sig: number): void {
	const a = sigActions[sig];
	const handler = a.handler;
	if (handler === SIG_DFL) {
		const d = defaultActions[sig];
		if (d === ABORT) actions.abort();
		if (d === TERMINATE) actions.exit(128 + sig);
		return;
	}
	if (handler !== SIG_IGN) handler(sig);
}

// raise.c
export function raise(sig: number): number {
	if (sigismember(st.mask, sig)) {
		st.pending = sigaddset(st.pending, sig);
		return 0;
	}
	runAction(sig);
	return 0;
}

// raise () on the signal thread of vibeos-proc.c (an empty mask)
export function raiseUnmasked(sig: number): void {
	runAction(sig);
}

function raisePendingSignals(): void {
	for (let sig = 1; sig < _NSIG; sig++) {
		if (sigismember(st.pending, sig) && !sigismember(st.mask, sig)) {
			st.pending = sigdelset(st.pending, sig);
			raise(sig);
		}
	}
}

// pthread_sigmask.c (sigprocmask () calls it): returns 0 or EINVAL
export function pthreadSigmask(how: number, set: Sigset | null, old: { set: Sigset } | null): number {
	if (old) old.set = st.mask;
	// pthread_sigmask.c dereferences SET unconditionally; a NULL set reads
	// wasm address 0, which holds zeros (the data starts at 1024), so
	// SIG_SETMASK with NULL empties the mask. vibeos-kfd.c's vfork () does
	// exactly that to save the mask.
	set ??= 0n;
	{
		switch (how) {
			case SIG_SETMASK:
				st.mask = set;
				break;
			case SIG_BLOCK:
				st.mask = st.mask | set;
				break;
			case SIG_UNBLOCK:
				st.mask = st.mask & ~set;
				break;
			default:
				return 28;
		}
	}
	st.mask = sigdelset(sigdelset(st.mask, SIGKILL), SIGSTOP);
	raisePendingSignals();
	return 0;
}

export function sigpending(): Sigset {
	return st.pending;
}

export function currentMask(): Sigset {
	return st.mask;
}
