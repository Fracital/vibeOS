// vibeOS process runtime: kernel file descriptors, vfork () and execve ().
// Translated from wasm/xfce/session-wasm/proc/vibeos-kfd.c and
// vibeos-kpipe.c (vibeOS), function order kept, with the musl functions the
// link wraps (__real_open, __real_close, ...: musl src/fcntl/open.c,
// unistd/close.c, dup.c, dup2.c, dup3.c, fcntl.c, misc/ioctl.c,
// unistd/chdir.c as Emscripten builds them) next to their wrappers.
//
// vfork () returns twice in C; here the child's code is a function.
// vfork (child) runs it at once with the child's descriptor table, as the
// C vfork child runs on the parent's stack, and it ends with execve () or
// _exit (), which unwind to vfork () (VforkReturn); vfork () then returns
// the child's pid in the parent, as vibeos_vfork_parent () does.
// Excluded: fallocate/posix_fallocate/fsync/fdatasync wraps (no BusyBox
// applet of the configuration calls them), the cpu-live counters.

import { FS } from './emscripten-fs.js';
import { errnoState, mod, VforkReturn } from './module.ts';
import * as E from './errno.ts';
import * as S from './syscalls.ts';
import {
	K, vibeosKCall, vibeosKPost, vibeosProcSignalCount, vibeosProcActive, vibeosProcSelf, vibeosProcPgid,
	vibeosProcChildAdd, vibeosProcCatchingSignals, vibeosProcFdChanged, vibeosProcIdleWait, hooks,
	syscallGetpgid,
} from './proc.ts';
import {
	sigActions, realSigaction, SA_SIGINFO, SIG_DFL, SIG_IGN, _NSIG, pthreadSigmask, SIG_SETMASK,
	type Sigaction, type Sigset,
} from './signal.ts';
import {
	VKFS, vibeosKfdJsSetup, vibeosKfdJsId, vibeosKfdJsCreate, vibeosKfdJsCloexec, vibeosKfdJsSnapshot,
	vibeosKfdJsPath, vibeosKfdJsBlockIoctl,
} from './vkfs.ts';
import { jsOf, cOf } from './cstr.ts';

const fail = (e: number): number => {
	errnoState.errno = e;
	return -1;
};
// __syscall_ret ()
const ret = (r: number): number => (r < 0 ? fail(-r) : r);

// endpoint kinds (vibeos-kfd-internal.h)
export const KFD_PTM = 1, KFD_PTS = 2, KFD_PIPE_R = 3, KFD_PIPE_W = 4;

// ---- readiness of kernel endpoints ----

const states = new Map<number, number>();

export function vibeosKfdState(id: number, mask: number): void {
	if (mask < 0) states.delete(id);
	else states.set(id, mask);
	if (mask >= 0) mod().vibeosK?.changed(id);
}
hooks.kfdState = vibeosKfdState;

export function kfdMask(id: number): number {
	return states.get(id) ?? 0;
}

// ---- the shared file system ----

export function kfsCall(op: number, a: number, b: number, input: Uint8Array, outCap: number) {
	return vibeosKCall(K.FS, 0, op, a, b, input, outCap, false);
}

// ---- vfork () child state ----

const VF_MAX = 1024;
const VFD_CLOSED = 0, VFD_KFD = 1, VFD_FILE = 2, VFD_LOCAL = 3;

interface VFd {
	kind: number;
	cloexec: boolean;
	id: number;
	flags: number;
	realFd: number;
}

interface Vfork {
	pid: number;
	active: boolean;
	fds: VFd[];
	owned: number[];
	actions: Sigaction[];
	mask: Sigset;
	cwd: string;	// a C string
}

let vf: Vfork | null = null;

export function vibeosVforkActive(): boolean {
	return vf != null && vf.active;
}

export function vibeosVforkPid(): number {
	return vibeosVforkActive() ? vf!.pid : 0;
}

export function vibeosProcAs(): number {
	return vibeosVforkActive() ? vf!.pid : 0;
}

hooks.vforkActive = vibeosVforkActive;
hooks.vforkPid = vibeosVforkPid;
hooks.procAs = vibeosProcAs;

function vfd(fd: number): VFd | null {
	if (fd < 0 || fd >= VF_MAX || vf!.fds[fd].kind === VFD_CLOSED) return null;
	return vf!.fds[fd];
}

function vfdFree(min: number): number {
	for (let fd = min < 0 ? 0 : min; fd < VF_MAX; fd++) if (vf!.fds[fd].kind === VFD_CLOSED) return fd;
	return -E.EMFILE;
}

// ---- kfd lookup and creation ----

function kfdLookup(fd: number, info: number[]): number {
	if (vibeosVforkActive()) {
		const e = vfd(fd);
		if (e == null || e.kind !== VFD_KFD) return 0;
		info[0] = 0;
		info[1] = e.flags;
		return e.id;
	}
	if (!vibeosProcActive()) return 0;
	return vibeosKfdJsId(fd, info);
}

export function vibeosKfdNewFd(id: number, kind: number, flags: number): number {
	if (vibeosVforkActive()) {
		const fd = vfdFree(0);
		if (fd < 0) return fd;
		vf!.fds[fd] = { kind: VFD_KFD, cloexec: (flags & S.O_CLOEXEC) !== 0, id, flags: flags & ~S.O_CLOEXEC, realFd: -1 };
		return fd;
	}
	return vibeosKfdJsCreate(id, kind, flags, -1);
}

// ---- read and write (called by vkfs.ts) ----

const IO_CHUNK = 32768;

export function kfdRead(id: number, len: number, nonblock: number): { n: number; bytes: Uint8Array } {
	if (len === 0) return { n: 0, bytes: new Uint8Array(0) };
	if (len > IO_CHUNK) len = IO_CHUNK;
	for (;;) {
		const norestart = vibeosProcSignalCount(true);
		const r = vibeosKCall(K.READ, vibeosProcAs(), id, len, nonblock, null, len, !nonblock);
		if (r.value === -E.EINTR && vibeosProcSignalCount(true) === norestart) continue;
		return r.value < 0 ? { n: r.value, bytes: r.payload } : { n: r.payload.length, bytes: r.payload };
	}
}

export function kfdWrite(id: number, buf: Uint8Array, nonblock: number): number {
	let done = 0;
	const len = buf.length;
	while (done < len) {
		const norestart = vibeosProcSignalCount(true);
		const chunk = Math.min(len - done, IO_CHUNK);
		const n = vibeosKCall(K.WRITE, vibeosProcAs(), id, 0, nonblock, buf.subarray(done, done + chunk), 0, !nonblock).value;
		if (n === -E.EINTR && vibeosProcSignalCount(true) === norestart) continue;
		if (n < 0) return done > 0 ? done : n;
		done += n;
		if (nonblock && n < chunk) break;
	}
	return done;
}

export function kfdRelease(id: number): void {
	vibeosKPost(K.CLOSE, 0, id, 0, 0);
}

// rows and columns, or null
export function kfdWinsize(id: number): [number, number] | null {
	const r = vibeosKCall(K.IOCTL, vibeosProcAs(), id, S.TIOCGWINSZ, 0, null, 8, false);
	if (r.value < 0) return null;
	const b = new Uint8Array(8);
	b.set(r.payload.subarray(0, 8));
	const dv = new DataView(b.buffer);
	return [dv.getInt16(0, true), dv.getInt16(2, true)];
}

export function kfdOpenDevice(which: number, index: number, flags: number): { id: number; index: number } {
	const op = which === 0 ? K.OPENPT : which === 1 ? K.OPENPTS : K.OPENTTY;
	const r = vibeosKCall(op, vibeosProcAs(), which === 1 ? index : 0, 0, flags, null, 8, false);
	if (r.value < 0) return { id: r.value, index: 0 };
	const b = new Uint8Array(8);
	b.set(r.payload.subarray(0, 8));
	const dv = new DataView(b.buffer);
	return { id: dv.getInt32(0, true), index: dv.getInt32(4, true) };
}

// ---- setup at process start ----

export function vibeosKfdSetup(): void {
	vibeosKfdJsSetup();
	const list = mod().vibeosProc?.sigign || [];
	for (let sig = 1; sig < _NSIG; sig++) {
		if (list.indexOf(sig) >= 0) sigActions[sig] = { handler: SIG_IGN, flags: 0, mask: 0n };
	}
}
hooks.kfdSetup = vibeosKfdSetup;

// ---- sigaction: tell the kernel the disposition ----

function disposition(sa: Sigaction): number {
	if (sa.flags & SA_SIGINFO) return 2;
	if (sa.handler === SIG_DFL) return 0;
	if (sa.handler === SIG_IGN) return 1;
	return 2;
}

// returns 0, or -1 with errno
export function sigaction(sig: number, sa: Sigaction | null, old: Sigaction | null): number {
	const before = sig > 0 && sig < _NSIG ? disposition(sigActions[sig]) : -1;
	const res = realSigaction(sig, sa, old);
	if (res < 0) return fail(E.EINVAL);
	if (res === 0 && sa != null && !vibeosVforkActive() && vibeosProcActive()) {
		const after = disposition(sigActions[sig]);
		if (after === 2) vibeosProcCatchingSignals();
		if (after !== before) vibeosKPost(K.SIGDISP, 0, sig, after, 0);
	}
	return res;
}

// ---- ioctl ----

function realIoctl(fd: number, req: number, arg: Uint8Array | null): number {
	return ret(S.syscallIoctl(fd, req, arg));
}

function ioctlSizes(req: number): [number, number] | null {
	switch (req) {
		case S.TCGETS:
			return [0, S.TERMIOS_SIZE];
		case S.TCSETS:
		case S.TCSETSW:
		case S.TCSETSF:
			return [S.TERMIOS_SIZE, 0];
		case S.TIOCGWINSZ:
			return [0, 8];
		case S.TIOCSWINSZ:
			return [8, 0];
		case S.TIOCGPGRP:
		case S.TIOCGSID:
		case S.TIOCGPTN:
		case S.FIONREAD:
		case S.TIOCOUTQ:
			return [0, 4];
		case S.TIOCSPGRP:
		case S.TIOCSPTLCK:
		case S.TIOCPKT:
			return [4, 0];
		case S.TIOCSCTTY:
		case S.TIOCNOTTY:
		case S.TCFLSH:
		case S.TCXONC:
		case S.TCSBRK:
		case S.TIOCEXCL:
		case S.TIOCNXCL:
			return [0, 0];
		default:
			return null;
	}
}

// ioctl (FD, REQ, ARG): ARG is the struct's bytes for a pointer argument,
// or a number for a value argument (TIOCSCTTY, TCFLSH, ...)
export function ioctl(fd: number, req: number, arg: Uint8Array | number | null = null): number {
	const info = [0, 0];
	const id = kfdLookup(fd, info);
	const bytes = arg instanceof Uint8Array ? arg : null;
	if (id <= 0) {
		if (vibeosVforkActive()) {
			const e = vfd(fd);
			if (e == null) return fail(E.EBADF);
			return realIoctl(e.realFd, req, bytes);
		}
		const value = vibeosKfdJsBlockIoctl(fd, req, bytes);
		if (value !== -52) {
			if (value < 0) return fail(-value);
			return value;
		}
		return realIoctl(fd, req, bytes);
	}
	switch (req) {
		case S.FIONBIO: {
			const on = bytes != null && new DataView(bytes.buffer, bytes.byteOffset).getInt32(0, true) !== 0;
			if (vibeosVforkActive()) {
				const e = vfd(fd)!;
				e.flags = on ? e.flags | S.O_NONBLOCK : e.flags & ~S.O_NONBLOCK;
				return 0;
			}
			return fcntl(fd, S.F_SETFL, on ? info[1] | S.O_NONBLOCK : info[1] & ~S.O_NONBLOCK);
		}
		case S.FIOCLEX:
		case S.FIONCLEX:
			return fcntl(fd, S.F_SETFD, req === S.FIOCLEX ? S.FD_CLOEXEC : 0);
		case S.TIOCGPTPEER: {
			const flags = typeof arg === 'number' ? arg : 0;
			const r = vibeosKCall(K.OPENPTS, vibeosProcAs(), id, 1, flags, null, 8, false);
			if (r.value < 0) return fail(-r.value);
			const peer = new DataView(r.payload.slice(0, 8).buffer).getInt32(0, true);
			const value = vibeosKfdNewFd(peer, KFD_PTS, flags);
			if (value < 0) {
				vibeosKPost(K.CLOSE, vibeosProcAs(), peer, 0, 0);
				return fail(-value);
			}
			return value;
		}
		default:
			break;
	}
	const sizes = ioctlSizes(req);
	if (!sizes) return fail(E.ENOTTY);
	const [inn, out] = sizes;
	let value;
	if (inn === 0 && out === 0) {
		value = vibeosKCall(K.IOCTL, vibeosProcAs(), id, req, typeof arg === 'number' ? arg : 0, null, 0, false).value;
	} else {
		const r = vibeosKCall(K.IOCTL, vibeosProcAs(), id, req, 0, inn && bytes ? bytes.subarray(0, inn) : null,
			out, req === S.TCSETSW || req === S.TCSETSF);
		value = r.value;
		if (out && bytes) bytes.set(r.payload.subarray(0, Math.min(out, bytes.length)));
	}
	if (value < 0) return fail(-value);
	return value;
}

// ptsname_r (): 0 or an errno; NAME.value gets the path
export function ptsnameR(fd: number, name: { value: string }): number {
	const info = [0, 0];
	if (kfdLookup(fd, info) <= 0) return E.ENOTTY;
	const n = new Uint8Array(4);
	if (ioctl(fd, S.TIOCGPTN, n) < 0) return errnoState.errno;
	name.value = `/dev/pts/${new DataView(n.buffer).getInt32(0, true)}`;
	return 0;
}

// ---- fcntl, dup, close, open, chdir ----

// musl fcntl.c without F_DUPFD_CLOEXEC (the wrapper handles it), F_GETOWN
// and F_*LK: F_SETFL gets O_LARGEFILE
function realFcntl(fd: number, cmd: number, arg: number): number {
	if (cmd === S.F_SETFL) arg |= S.O_LARGEFILE;
	return ret(S.syscallFcntl64(fd, cmd, arg));
}

function realDup(fd: number): number {
	return ret(S.syscallDup(fd));
}

function realDup2(old: number, nw: number): number {
	let r;
	if (old === nw) {
		r = S.fdFdstatGet(old, { type: 0 }) === 0 ? 0 : -E.EBADF;
		if (r >= 0) return old;
	} else {
		while ((r = S.syscallDup3(old, nw, 0)) === -E.EBUSY);
	}
	return ret(r);
}

function realDup3(old: number, nw: number, flags: number): number {
	let r;
	if (old === nw) return fail(E.EINVAL);
	while ((r = S.syscallDup3(old, nw, flags)) === -E.EBUSY);
	return ret(r);
}

function realClose(fd: number): number {
	let r = S.fdClose(fd);
	if (r === E.EINTR) r = 0;
	return r ? fail(r) : 0;
}

// musl open (): O_LARGEFILE added; PATH a C string
export function realOpen(path: string, flags: number, mode: number): number {
	return ret(S.syscallOpenat(S.AT_FDCWD, jsOf(path), flags | S.O_LARGEFILE, mode));
}

function realChdir(path: string): number {
	return ret(S.syscallChdir(jsOf(path)));
}

function vfdDup(fd: number, to: number, cloexec: boolean): number {
	const e = vfd(fd);
	if (e == null || to < 0 || to >= VF_MAX) return fail(E.EBADF);
	if (to === fd) return to;
	vf!.fds[to] = { ...e, cloexec };
	return to;
}

export function fcntl(fd: number, cmd: number, arg = 0): number {
	if (vibeosVforkActive()) {
		const e = vfd(fd);
		if (e == null) return fail(E.EBADF);
		switch (cmd) {
			case S.F_GETFD:
				return e.cloexec ? S.FD_CLOEXEC : 0;
			case S.F_SETFD:
				e.cloexec = (arg & S.FD_CLOEXEC) !== 0;
				return 0;
			case S.F_DUPFD:
			case S.F_DUPFD_CLOEXEC: {
				const to = vfdFree(arg);
				if (to < 0) return fail(-to);
				return vfdDup(fd, to, cmd === S.F_DUPFD_CLOEXEC);
			}
			case S.F_GETFL:
				if (e.kind === VFD_KFD) return e.flags;
				return realFcntl(e.realFd, cmd, 0);
			case S.F_SETFL:
				if (e.kind === VFD_KFD) {
					e.flags = (e.flags & ~S.O_NONBLOCK) | (arg & S.O_NONBLOCK);
					return 0;
				}
				return realFcntl(e.realFd, cmd, arg);
			default:
				if (e.kind === VFD_KFD) return fail(E.EINVAL);
				return realFcntl(e.realFd, cmd, arg);
		}
	}
	if (vibeosProcActive()) {
		let res;
		switch (cmd) {
			case S.F_GETFD:
				res = vibeosKfdJsCloexec(fd, -1);
				if (res < 0) return fail(-res);
				return res ? S.FD_CLOEXEC : 0;
			case S.F_SETFD:
				res = vibeosKfdJsCloexec(fd, (arg & S.FD_CLOEXEC) !== 0 ? 1 : 0);
				if (res < 0) return fail(-res);
				return 0;
			case S.F_DUPFD_CLOEXEC:
				res = realFcntl(fd, S.F_DUPFD, arg);
				if (res >= 0) vibeosKfdJsCloexec(res, 1);
				return res;
			case S.F_DUPFD:
				res = realFcntl(fd, S.F_DUPFD, arg);
				if (res >= 0) vibeosKfdJsCloexec(res, 0);
				return res;
			default:
				break;
		}
	}
	return realFcntl(fd, cmd, arg);
}

export function dup(fd: number): number {
	if (vibeosVforkActive()) {
		const to = vfdFree(0);
		if (to < 0) return fail(-to);
		return vfdDup(fd, to, false);
	}
	const res = realDup(fd);
	if (res >= 0 && vibeosProcActive()) vibeosKfdJsCloexec(res, 0);
	return res;
}

export function dup3(fd: number, to: number, flags: number): number {
	if (vibeosVforkActive()) {
		if (fd === to) return fail(E.EINVAL);
		return vfdDup(fd, to, (flags & S.O_CLOEXEC) !== 0);
	}
	const res = realDup3(fd, to, flags);
	if (res >= 0 && vibeosProcActive()) vibeosKfdJsCloexec(res, (flags & S.O_CLOEXEC) !== 0 ? 1 : 0);
	return res;
}

export function dup2(fd: number, to: number): number {
	if (vibeosVforkActive()) return vfdDup(fd, to, false);
	const res = realDup2(fd, to);
	if (res >= 0 && res !== fd && vibeosProcActive()) vibeosKfdJsCloexec(res, 0);
	return res;
}

export function close(fd: number): number {
	if (vibeosVforkActive()) {
		const e = vfd(fd);
		if (e == null) return fail(E.EBADF);
		e.kind = VFD_CLOSED;
		return 0;
	}
	if (realClose(fd) !== 0) return -1;
	vibeosProcFdChanged();
	return 0;
}

// open (): PATH a C string
export function open(path: string, flags: number, mode = 0): number {
	if (!vibeosVforkActive()) return realOpen(path, flags, mode);
	if (path[0] !== '/') path = `${vf!.cwd}/${path}`;
	let which = -1, index = 0;
	if (path === '/dev/ptmx') which = 0;
	else if (path.startsWith('/dev/pts/') && /^[+-]?\d/.test(path.slice(9).trimStart())) {
		which = 1;
		index = parseInt(path.slice(9), 10);
	} else if (path === '/dev/tty') which = 2;
	if (which >= 0) {
		const r = kfdOpenDevice(which, index, flags);
		if (r.id < 0) return fail(-r.id);
		const to = vibeosKfdNewFd(r.id, which === 0 ? KFD_PTM : KFD_PTS, flags);
		if (to < 0) {
			vibeosKPost(K.CLOSE, vf!.pid, r.id, 0, 0);
			return fail(-to);
		}
		return to;
	}
	const real = realOpen(path, flags & ~S.O_CLOEXEC, mode);
	if (real < 0) return -1;
	const to = vfdFree(0);
	if (to < 0 || vf!.owned.length === 64) {
		realClose(real);
		return fail(E.EMFILE);
	}
	vf!.owned.push(real);
	vf!.fds[to] = { kind: VFD_FILE, cloexec: (flags & S.O_CLOEXEC) !== 0, id: 0, flags, realFd: real };
	return to;
}

// realpath () for the vfork child's chdir (): set by libc.ts (musl
// realpath.c needs readlink and getcwd)
export const kfdLibc = {
	realpath: (path: string): string | null => path,
	stat: (path: string): { mode: number } | null => null,
};

export function chdir(path: string): number {
	if (!vibeosVforkActive()) return realChdir(path);
	if (path[0] !== '/') path = `${vf!.cwd}/${path}`;
	const st = kfdLibc.stat(path);
	if (st == null) return -1;
	if ((st.mode & S.S_IFMT) !== S.S_IFDIR) return fail(E.ENOTDIR);
	const r = kfdLibc.realpath(path);
	if (r == null) return -1;
	vf!.cwd = r;
	return 0;
}

// ---- vfork () ----

// vfork (CHILD): the child's pid in the parent after CHILD ended with
// execve () or _exit (), or -1 with errno
export function vfork(child: () => void): number {
	if (!vibeosProcActive()) return fail(E.ENOSYS);
	if (vibeosVforkActive()) return fail(E.EAGAIN);
	const pid = vibeosKCall(K.VFORK, 0, 0, 0, 0, null, 0, false).value;
	if (pid < 0) return fail(-pid);
	vf = {
		pid, active: false, fds: Array.from({ length: VF_MAX }, () => ({ kind: VFD_CLOSED, cloexec: false, id: 0, flags: 0, realFd: -1 })),
		owned: [], actions: [], mask: 0n, cwd: '/',
	};
	for (const [fd, kind, id, flags] of vibeosKfdJsSnapshot(VF_MAX)) {
		if (fd < 0 || fd >= VF_MAX) continue;
		vf.fds[fd] = { kind, id, flags: flags & ~(1 << 30), cloexec: ((flags >> 30) & 1) === 1, realFd: fd };
	}
	vf.actions = sigActions.map((a) => ({ ...a }));
	const old = { set: 0n };
	pthreadSigmask(SIG_SETMASK, null, old);
	vf.mask = old.set;
	vf.cwd = cOf(FS.cwd());
	vibeosProcChildAdd(pid, vibeosProcPgid());
	vf.active = true;
	try {
		child();
		throw new Error('busybox-js: a vfork child returned');
	} catch (e) {
		if (!(e instanceof VforkReturn)) {
			if (vf.active) vforkReturnState();
			throw e;
		}
	}
	return pid;
}

// back to the parent: its own signal state; the descriptors the child
// opened in its table are closed
function vforkReturnState(): void {
	vf!.active = false;
	for (let i = 0; i < _NSIG; i++) sigActions[i] = vf!.actions[i];
	for (const fd of vf!.owned) realClose(fd);
	vf!.owned = [];
	pthreadSigmask(SIG_SETMASK, vf!.mask, null);
}

function vforkReturn(): never {
	const pid = vf!.pid;
	vforkReturnState();
	throw new VforkReturn(pid);
}

export function vibeosVforkExit(status: number): never {
	vibeosKPost(K.VEXIT, 0, vf!.pid, (status & 0xff) << 8, 0);
	return vforkReturn();
}
hooks.vforkExit = vibeosVforkExit;

// the process-ending _exit () (start.ts): no atexit handlers
export const exitHooks = {
	realUnderscoreExit: (status: number): never => { throw new Error('_exit ' + status); },
};

function reportImmediateExit(status: number): void {
	mod().vibeosProc?.exiting(status);
}

export function _exit(status: number): never {
	if (vibeosVforkActive()) vibeosVforkExit(status);
	reportImmediateExit(status);
	return exitHooks.realUnderscoreExit(status);
}

// ---- execve () ----

// the header of PATH: '#!...' line, or -errno
function readHeader(path: string): { line: string } | number {
	const st = kfdLibc.stat(path);
	if (st == null) return -errnoState.errno;
	if ((st.mode & S.S_IFMT) === S.S_IFDIR) return -E.EACCES;
	if (!(st.mode & 0o111)) return -E.EACCES;
	const fd = realOpen(path, S.O_RDONLY, 0);
	if (fd < 0) return -errnoState.errno;
	const buf = new Uint8Array(511);
	const num = { n: 0 };
	const r = S.fdRead(fd, [buf], num);
	realClose(fd);
	if (r) return -E.EIO;
	let line = '';
	for (let i = 0; i < num.n && buf[i] !== 0; i++) line += String.fromCharCode(buf[i]);
	const nl = line.indexOf('\n');
	if (nl >= 0) line = line.slice(0, nl);
	if (line[0] !== '#' || line[1] !== '!') return -E.ENOEXEC;
	return { line };
}

function resolve(path: string): { prog: string; interp: string; interpArg: string } | number {
	const h = readHeader(path);
	if (typeof h === 'number') return h;
	let p = h.line.slice(2).replace(/^[ \t]*/, '');
	if (p.startsWith('vibeos-wasm ')) {
		p = p.slice(12).replace(/^ */, '');
		// snprintf (prog, 256, "%s", p)
		const prog = p.slice(0, 255);
		return prog ? { prog, interp: '', interpArg: '' } : -E.ENOEXEC;
	}
	const cut = p.search(/[ \t]/);
	let interp = p, arg = '';
	if (cut >= 0) {
		interp = p.slice(0, cut);
		arg = p.slice(cut + 1).replace(/^[ \t]*/, '');
	}
	const h2 = readHeader(interp);
	if (typeof h2 === 'number') return h2 === -E.ENOEXEC ? -E.ENOEXEC : h2;
	let q = h2.line.slice(2).replace(/^ */, '');
	if (!q.startsWith('vibeos-wasm ')) return -E.ENOEXEC;
	q = q.slice(12);
	const prog = q.slice(0, 255);
	return prog ? { prog, interp, interpArg: arg } : -E.ENOEXEC;
}

// json_str () of a C string: bytes as they are, " and \ escaped, controls
// as \u00XX. The kernel parses the JSON text as UTF-8 (TextDecoder), so the
// JSON is built as bytes.
function jsonStr(s: string): string {
	let out = '"';
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c === 0) break;
		if (c === 0x22 || c === 0x5c) out += '\\' + s[i];
		else if (c < 0x20) out += '\\u' + c.toString(16).padStart(4, '0');
		else out += s[i];
	}
	return out + '"';
}

function jsonFdFile(fd: number, realFd: number): string {
	const p = vibeosKfdJsPath(realFd);
	if (p == null) return '';
	let j = `{"fd":${fd}`;
	if (p.kh > 0) j += `,"kh":${p.kh}`;
	j += `,"path":${jsonStr(cOf(p.path))}`;
	j += `,"flags":${p.flags & ~(S.O_CREAT | S.O_TRUNC | S.O_EXCL | S.O_CLOEXEC)}`;
	j += `,"pos":${Math.trunc(p.pos)}},`;
	return j;
}

export const execHooks = {
	getcwd: (): string => cOf(FS.cwd()),
};

// execve (): PATH, ARGV and ENVP C strings; returns -1 with errno on
// failure; for this process itself it does not return on success, for a
// vfork child it unwinds to vfork ()
export function execve(path: string, argv: string[], envp: string[]): number {
	const child = vibeosVforkActive();
	const pid = child ? vf!.pid : vibeosProcSelf();
	if (!vibeosProcActive()) return fail(E.ENOSYS);
	if (path[0] !== '/') {
		const base = child ? vf!.cwd : execHooks.getcwd();
		path = `${base}/${path}`;
	}
	const res = resolve(path);
	if (typeof res === 'number') return fail(-res);
	let j = `{"program":${jsonStr(res.prog)},"path":${jsonStr(path)},"argv":`;
	if (res.interp) {
		const items = [jsonStr(res.interp)];
		if (res.interpArg) items.push(jsonStr(res.interpArg));
		items.push(jsonStr(path));
		for (let i = 1; argv.length > 0 && i < argv.length; i++) items.push(jsonStr(argv[i]));
		j += `[${items.join(',')}]`;
	} else {
		j += `[${argv.map(jsonStr).join(',')}]`;
	}
	j += `,"envp":[${envp.map(jsonStr).join(',')}]`;
	j += `,"cwd":${jsonStr(child ? vf!.cwd : execHooks.getcwd() || '/')}`;
	j += ',"sigign":[';
	for (let sig = 1; sig < _NSIG; sig++) {
		const a = sigActions[sig];
		if (!(a.flags & SA_SIGINFO) && a.handler === SIG_IGN) j += `${sig},`;
	}
	j += '0],"fds":[';
	if (child) {
		for (let fd = 0; fd < VF_MAX; fd++) {
			const e = vf!.fds[fd];
			if (e.kind === VFD_CLOSED || e.cloexec) continue;
			if (e.kind === VFD_KFD) j += `{"fd":${fd},"id":${e.id},"flags":${e.flags}},`;
			else if (e.kind === VFD_FILE) j += jsonFdFile(fd, e.realFd);
		}
	} else {
		for (const [fd, kind, id, flags] of vibeosKfdJsSnapshot(VF_MAX)) {
			if ((flags >> 30) & 1) continue;
			if (kind === VFD_KFD) j += `{"fd":${fd},"id":${id},"flags":${flags & ~(1 << 30)}},`;
			else if (kind === VFD_FILE) j += jsonFdFile(fd, fd);
		}
	}
	j += 'null]}';
	const bytes = new Uint8Array(j.length);
	for (let i = 0; i < j.length; i++) bytes[i] = j.charCodeAt(i);
	const r = vibeosKCall(K.EXEC, child ? pid : 0, pid, 0, 0, bytes, 0, false).value;
	if (r < 0) return fail(-r);
	if (child) vforkReturn();
	for (;;) vibeosProcIdleWait(1000);
}

// ---- pipes (vibeos-kpipe.c) ----

function localPipe2(fds: number[], flags: number): number {
	return fail(E.ENOSYS);
}

export function pipe2(fds: number[], flags: number): number {
	if (!vibeosProcActive()) return localPipe2(fds, flags);
	const r = vibeosKCall(K.PIPE, vibeosProcAs(), 0, 0, 0, null, 8, false);
	if (r.value < 0) return fail(-r.value);
	const dv = new DataView(r.payload.slice(0, 8).buffer);
	const ids = [dv.getInt32(0, true), dv.getInt32(4, true)];
	const rd = vibeosKfdNewFd(ids[0], KFD_PIPE_R, S.O_RDONLY | (flags & (S.O_NONBLOCK | S.O_CLOEXEC)));
	if (rd < 0) {
		vibeosKPost(K.CLOSE, vibeosProcAs(), ids[0], 0, 0);
		vibeosKPost(K.CLOSE, vibeosProcAs(), ids[1], 0, 0);
		return fail(-rd);
	}
	const w = vibeosKfdNewFd(ids[1], KFD_PIPE_W, S.O_WRONLY | (flags & (S.O_NONBLOCK | S.O_CLOEXEC)));
	if (w < 0) {
		close(rd);
		vibeosKPost(K.CLOSE, vibeosProcAs(), ids[1], 0, 0);
		return fail(-w);
	}
	fds[0] = rd;
	fds[1] = w;
	return 0;
}

export function pipe(fds: number[]): number {
	return pipe2(fds, 0);
}

export { VKFS, syscallGetpgid };
