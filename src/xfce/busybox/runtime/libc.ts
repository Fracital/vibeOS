// The libc entry points BusyBox calls, as busybox.wasm links them: musl
// (Emscripten's copy, MIT) over the glue's system calls (syscalls.ts),
// with the vibeOS wraps of vibeos-kfd.c, vibeos-proc.c, vibeos-proc-write.c,
// vibeos-proc-poll.c, vibeos-user.c and vibeos-uname.c where the link has
// them (kfd.ts, proc.ts). Each function keeps musl's name and errno
// behaviour: -1 (or null) with errnoState.errno set.
// Sources: musl src/unistd/{read,write,lseek,getcwd,isatty,sleep,usleep,
// access,unlink,rmdir,link,symlink,readlink,chown,lchown,fchown,truncate,
// ftruncate,getpid...}.c, src/stat/*.c, src/dirent/*.c, src/env/*.c,
// src/misc/realpath.c, src/termios/tc{get,set}attr.c, src/passwd/
// getpwent_a.c, getpw_a.c, getgrent_a.c, getgr_a.c, src/time/
// clock_nanosleep.c (__EMSCRIPTEN__: emscripten_thread_sleep),
// src/exit/{exit,atexit}.c.
// Excluded: the nscd lookup after a miss in /etc/passwd (__nscd_query;
// Emscripten has no AF_UNIX sockets, so it ends in "not found" there too).

import { FS } from './emscripten-fs.js';
import { errnoState, mod, ExitStatus } from './module.ts';
import * as E from './errno.ts';
import * as S from './syscalls.ts';
import * as K from './kfd.ts';
import * as P from './proc.ts';
import * as SIG from './signal.ts';
import { jsOf, cOf, bytesOf, strOf } from './cstr.ts';
import { fopen, fclose, getline, ferror, stdioExit, fflush } from './stdio.ts';

export { strerror } from './errno.ts';
export const errno = (): number => errnoState.errno;
export const setErrno = (e: number): void => {
	errnoState.errno = e;
};

const fail = (e: number): number => {
	errnoState.errno = e;
	return -1;
};
const ret = (r: number): number => (r < 0 ? fail(-r) : r);
const wasi = (r: number): number => (r ? fail(r) : 0);

// ---- descriptors ----

export const open = K.open;
export const close = K.close;
export const dup = K.dup;
export const dup2 = K.dup2;
export const dup3 = K.dup3;
export const fcntl = K.fcntl;
export const ioctl = K.ioctl;
export const pipe = K.pipe;
export const pipe2 = K.pipe2;
export const chdir = K.chdir;
export const vfork = K.vfork;
export const execve = K.execve;
export const _exit = K._exit;

// read (): into BUF (all of it is the room)
export function read(fd: number, buf: Uint8Array, count = buf.length): number {
	const num = { n: 0 };
	if (wasi(S.fdRead(fd, [buf.subarray(0, count)], num))) return -1;
	return num.n;
}

// write (): vibeos-proc-write.c notifies a waiting poll ()
export function write(fd: number, buf: Uint8Array, count = buf.length): number {
	const num = { n: 0 };
	if (wasi(S.fdWrite(fd, [buf.subarray(0, count)], num))) return -1;
	if (num.n > 0) P.vibeosProcFdChanged();
	return num.n;
}

export function writev(fd: number, iov: Uint8Array[]): number {
	const num = { n: 0 };
	if (wasi(S.fdWrite(fd, iov, num))) return -1;
	if (num.n > 0) P.vibeosProcFdChanged();
	return num.n;
}

export function lseek(fd: number, offset: number, whence: number): number {
	const out = { pos: 0 };
	if (wasi(S.fdSeek(fd, offset, whence, out))) return -1;
	return out.pos;
}

export function isatty(fd: number): number {
	const st = { type: 0 };
	const err = S.fdFdstatGet(fd, st);
	if (err) {
		errnoState.errno = err;
		return 0;
	}
	if (st.type !== S.WASI_FILETYPE_CHARACTER_DEVICE) {
		errnoState.errno = E.ENOTTY;
		return 0;
	}
	return 1;
}

// ---- file system (paths are C strings) ----

export type Stat = S.Stat;

export function stat(path: string): Stat | null {
	const out = { st: null as Stat | null };
	return ret(S.syscallStat64(jsOf(path), out)) < 0 ? null : out.st;
}

export function lstat(path: string): Stat | null {
	const out = { st: null as Stat | null };
	return ret(S.syscallLstat64(jsOf(path), out)) < 0 ? null : out.st;
}

export function fstat(fd: number): Stat | null {
	const out = { st: null as Stat | null };
	return ret(S.syscallFstat64(fd, out)) < 0 ? null : out.st;
}

export function fstatat(dirfd: number, path: string, flags: number): Stat | null {
	const out = { st: null as Stat | null };
	return ret(S.syscallNewfstatat(dirfd, jsOf(path), out, flags)) < 0 ? null : out.st;
}

export const access = (path: string, amode: number): number => ret(S.syscallFaccessat(S.AT_FDCWD, jsOf(path), amode, 0));
export const mkdir = (path: string, mode: number): number => ret(S.syscallMkdirat(S.AT_FDCWD, jsOf(path), mode));
export const rmdir = (path: string): number => ret(S.syscallRmdir(jsOf(path)));
export const unlink = (path: string): number => ret(S.syscallUnlinkat(S.AT_FDCWD, jsOf(path), 0));
export const unlinkat = (fd: number, path: string, flags: number): number => ret(S.syscallUnlinkat(fd, jsOf(path), flags));
export const rename = (a: string, b: string): number => ret(S.syscallRenameat(S.AT_FDCWD, jsOf(a), S.AT_FDCWD, jsOf(b)));
export const link = (a: string, b: string): number => ret(S.syscallLinkat(S.AT_FDCWD, jsOf(a), S.AT_FDCWD, jsOf(b), 0));
export const symlink = (target: string, path: string): number => ret(S.syscallSymlinkat(jsOf(target), S.AT_FDCWD, jsOf(path)));
export const chmod = (path: string, mode: number): number => ret(S.syscallChmod(jsOf(path), mode));
export const fchmod = (fd: number, mode: number): number => ret(S.syscallFchmod(fd, mode));
export const chown = (path: string, u: number, g: number): number => ret(S.syscallFchownat(S.AT_FDCWD, jsOf(path), u, g, 0));
export const lchown = (path: string, u: number, g: number): number => ret(S.syscallFchownat(S.AT_FDCWD, jsOf(path), u, g, S.AT_SYMLINK_NOFOLLOW));
export const fchown = (fd: number, u: number, g: number): number => ret(S.syscallFchown32(fd, u, g));
export const umask = (mask: number): number => S.syscallUmask(mask & 0o777);
export const mknod = (path: string, mode: number, dev: number): number => ret(S.syscallMknodat(S.AT_FDCWD, jsOf(path), mode, dev));
export const ftruncate = (fd: number, len: number): number => ret(S.syscallFtruncate64(fd, len));

// truncate (): musl opens nothing; Emscripten's __syscall_truncate64 is
// not imported by busybox.wasm, so no applet of the build calls it
export const utimensat = (fd: number, path: string, times: [S.Timespec, S.Timespec] | null, flags: number): number =>
	ret(S.syscallUtimensat(fd, jsOf(path), times, flags));

// readlink (): the target as a C string (at most BUFSIZE bytes), or null
export function readlink(path: string, bufsize = 4096): string | null {
	const r = S.syscallReadlinkat(S.AT_FDCWD, jsOf(path), bufsize);
	if (r.value < 0) {
		fail(-r.value);
		return null;
	}
	return strOf(r.bytes);
}

// getcwd (): the C string, or null
export function getcwd(size = 4096): string | null {
	if (!size) {
		fail(E.EINVAL);
		return null;
	}
	const r = S.syscallGetcwd(size);
	if (r.value < 0) {
		fail(-r.value);
		return null;
	}
	if (r.value === 0) {
		fail(E.ENOENT);
		return null;
	}
	return cOf(r.cwd);
}

const PATH_MAX = 4096, SYMLOOP_MAX = 40;

// realpath (): musl misc/realpath.c on C strings
export function realpath(filename: string | null): string | null {
	if (filename == null) {
		fail(E.EINVAL);
		return null;
	}
	const nul = filename.indexOf('\0');
	if (nul >= 0) filename = filename.slice(0, nul);
	let l = filename.length;
	if (!l) {
		fail(E.ENOENT);
		return null;
	}
	if (l >= PATH_MAX) {
		fail(E.ENAMETOOLONG);
		return null;
	}
	// STACK holds the remaining components at its end (index p)
	let stack = filename;
	let output = '';
	let cnt = 0, nup = 0;
	let checkDir = false;
	const slashLen = (s: string, at: number) => {
		let i = at;
		while (s[i] === '/') i++;
		return i - at;
	};
	let p = 0;
	restart: for (;;) {
		for (; ; p += slashLen(stack, p)) {
			if (stack[p] === '/') {
				checkDir = false;
				nup = 0;
				output = '/';
				p++;
				if (stack[p] === '/' && stack[p + 1] !== '/') output += '/';
				continue;
			}
			let zi = stack.indexOf('/', p);
			if (zi < 0) zi = stack.length;
			let l0 = zi - p;
			l = l0;
			if (!l && !checkDir) break;
			if (l === 1 && stack[p] === '.') {
				p += l;
				continue;
			}
			let comp = stack.slice(p, p + l);
			if (output.length && output[output.length - 1] !== '/') comp = '/' + comp;
			if (output.length + comp.length >= PATH_MAX) {
				fail(E.ENAMETOOLONG);
				return null;
			}
			const candidate = output + comp;
			p += l0;
			let up = false;
			const skip = () => {
				checkDir = false;
				if (up) {
					let q = output.length;
					while (q && output[q - 1] !== '/') q--;
					if (q > 1 && (q > 2 || output[0] !== '/')) q--;
					output = output.slice(0, q);
					return;
				}
				if (l0) output = candidate;
				checkDir = stack[p] != null && stack[p] !== '\0';
			};
			if (l0 === 2 && comp.endsWith('..')) {
				up = true;
				if (output.length <= 3 * nup) {
					nup++;
					output = candidate;
					continue;
				}
				if (!checkDir) {
					skip();
					continue;
				}
			}
			const k = readlink(candidate, PATH_MAX);
			if (k != null && k.length === 0) {
				fail(E.ENOENT);
				return null;
			}
			if (k == null) {
				if (errnoState.errno !== E.EINVAL) return null;
				skip();
				continue;
			}
			if (++cnt === SYMLOOP_MAX) {
				fail(E.ELOOP);
				return null;
			}
			let rest = stack.slice(p);
			if (k[k.length - 1] === '/') rest = rest.replace(/^\/+/, '');
			stack = k + rest;
			p = 0;
			continue restart;
		}
		break;
	}
	if (output[0] !== '/') {
		const cwd = getcwd(PATH_MAX + 1);
		if (cwd == null) return null;
		let base = cwd;
		let q = 0;
		let n = nup;
		while (n--) {
			let bl = base.length;
			while (bl > 1 && base[bl - 1] !== '/') bl--;
			if (bl > 1) bl--;
			base = base.slice(0, bl);
			q += 2;
			if (q < output.length) q++;
		}
		let tail = output.slice(q);
		if (tail.length && base[base.length - 1] !== '/') base += '/';
		if (base.length + tail.length + 1 >= PATH_MAX) {
			fail(E.ENAMETOOLONG);
			return null;
		}
		output = base + tail;
	}
	return output;
}

K.kfdLibc.realpath = realpath;
K.kfdLibc.stat = (path: string) => stat(path);
K.execHooks.getcwd = () => getcwd() ?? '';

// ---- directories ----

export interface DIR {
	fd: number;
	entries: S.Dirent[];
	at: number;
	tell: number;
}

export interface Dirent {
	d_ino: number;
	d_off: number;
	d_reclen: number;
	d_type: number;
	d_name: string;	// a C string
}

export function fdopendir(fd: number): DIR | null {
	const st = fstat(fd);
	if (st == null) return null;
	if (K.fcntl(fd, S.F_GETFL) & S.O_PATH) {
		fail(E.EBADF);
		return null;
	}
	if ((st.mode & S.S_IFMT) !== S.S_IFDIR) {
		fail(E.ENOTDIR);
		return null;
	}
	K.fcntl(fd, S.F_SETFD, S.FD_CLOEXEC);
	return { fd, entries: [], at: 0, tell: 0 };
}

// opendir (): open () with O_DIRECTORY|O_CLOEXEC, a 2048-byte buffer
export function opendir(name: string): DIR | null {
	const fd = K.open(name, S.O_RDONLY | S.O_DIRECTORY | S.O_CLOEXEC);
	if (fd < 0) return null;
	return { fd, entries: [], at: 0, tell: 0 };
}

export function readdir(dir: DIR): Dirent | null {
	if (dir.at >= dir.entries.length) {
		dir.entries = [];
		dir.at = 0;
		const len = S.syscallGetdents64(dir.fd, 2048, dir.entries);
		if (len <= 0) {
			if (len < 0 && len !== -E.ENOENT) errnoState.errno = -len;
			return null;
		}
	}
	const e = dir.entries[dir.at++];
	dir.tell = e.off;
	return { d_ino: e.ino, d_off: e.off, d_reclen: e.reclen, d_type: e.type, d_name: cOf(e.name) };
}

export function closedir(dir: DIR): number {
	return K.close(dir.fd);
}

export function rewinddir(dir: DIR): void {
	lseek(dir.fd, 0, S.SEEK_SET);
	dir.entries = [];
	dir.at = 0;
	dir.tell = 0;
}

export const dirfd = (dir: DIR): number => dir.fd;

// ---- terminals (termios is the C struct's 60 bytes) ----

export function tcgetattr(fd: number, tio: Uint8Array): number {
	if (K.ioctl(fd, S.TCGETS, tio)) return -1;
	return 0;
}

export function tcsetattr(fd: number, act: number, tio: Uint8Array): number {
	if (act < 0 || act > 2) return fail(E.EINVAL);
	return K.ioctl(fd, S.TCSETS + act, tio);
}

export function tcgetpgrp(fd: number): number {
	const b = new Uint8Array(4);
	if (K.ioctl(fd, S.TIOCGPGRP, b) < 0) return -1;
	return new DataView(b.buffer).getInt32(0, true);
}

export function tcsetpgrp(fd: number, pgrp: number): number {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setInt32(0, pgrp, true);
	return K.ioctl(fd, S.TIOCSPGRP, b);
}

// ---- the environment (C strings NAME=value) ----

export const environ: string[] = [];

// getEnvStrings () of the glue: Emscripten's defaults, overridden and
// removed by ENV (proc-worker.js sets the defaults to undefined and adds
// the parent's environment)
export function initEnviron(ENV: Record<string, string | undefined>, thisProgram: string): void {
	const env: Record<string, string> = {
		USER: 'web_user', LOGNAME: 'web_user', PATH: '/', PWD: '/', HOME: '/home/web_user',
		LANG: ((globalThis as any).navigator?.language ?? 'C').replace('-', '_') + '.UTF-8', _: thisProgram,
	};
	for (const x in ENV) {
		if (ENV[x] === undefined) delete env[x];
		else env[x] = ENV[x]!;
	}
	environ.length = 0;
	for (const x in env) environ.push(cOf(`${x}=${env[x]}`));
}

const nameLen = (name: string) => {
	const i = name.indexOf('=');
	return i < 0 ? name.length : i;
};

export function getenv(name: string): string | null {
	const l = nameLen(name);
	if (l && l === name.length) {
		for (const e of environ) if (e.startsWith(name) && e[l] === '=') return e.slice(l + 1);
	}
	return null;
}

function putenvAt(s: string, l: number): number {
	for (let i = 0; i < environ.length; i++) {
		if (environ[i].slice(0, l + 1) === s.slice(0, l + 1)) {
			environ[i] = s;
			return 0;
		}
	}
	environ.push(s);
	return 0;
}

export function setenv(name: string, value: string, overwrite: number): number {
	const l1 = nameLen(name);
	if (!l1 || l1 !== name.length) return fail(E.EINVAL);
	if (!overwrite && getenv(name) != null) return 0;
	return putenvAt(`${name}=${value}`, l1);
}

export function unsetenv(name: string): number {
	const l = nameLen(name);
	if (!l || l !== name.length) return fail(E.EINVAL);
	for (let i = 0; i < environ.length;) {
		const e = environ[i];
		if (e.startsWith(name) && e[l] === '=') environ.splice(i, 1);
		else i++;
	}
	return 0;
}

export function putenv(s: string): number {
	const l = nameLen(s);
	if (!l || l === s.length) return unsetenv(s);
	return putenvAt(s, l);
}

export function clearenv(): number {
	environ.length = 0;
	return 0;
}

// ---- exit ----

const atexitFns: (() => void)[] = [];

export function atexit(fn: () => void): number {
	atexitFns.push(fn);
	return 0;
}

// musl __funcs_on_exit (): the handlers in reverse order, each once
export function funcsOnExit(): void {
	while (atexitFns.length) atexitFns.pop()!();
}

// exit (): __wrap_exit (), then musl's exit: handlers, stdio, _Exit
export function exit(status: number): never {
	return P.wrapExit(status);
}

P.hooks.funcsOnExit = funcsOnExit;
P.hooks.realExit = (status: number): never => {
	funcsOnExit();
	stdioExit();
	return procExit(status);
};
K.exitHooks.realUnderscoreExit = (status: number): never => procExit(status);
SIG.actions.exit = (status: number): never => K._exit(status);
SIG.actions.abort = (): never => {
	mod().onAbort?.('abort');
	throw new ExitStatus(134);
};

// _proc_exit (): the end of this process
function procExit(status: number): never {
	mod().onExit?.(status);
	throw new ExitStatus(status);
}

// ---- identity (vibeos-user.c, vibeos-uname.c) ----

export const getuid = (): number => 1000;
export const geteuid = (): number => 1000;
export const getgid = (): number => 1000;
export const getegid = (): number => 1000;
export function getgroups(count: number, list: number[]): number {
	if (count === 0) return 1;
	if (count < 0) return fail(E.EINVAL);
	list[0] = 1000;
	return 1;
}

export const getpid = P.getpid;
export const getppid = P.getppid;
export const kill = (pid: number, sig: number): number => ret(P.kill(pid, sig));
export const setsid = (): number => ret(P.syscallSetsid());
export const setpgid = (pid: number, pgid: number): number => ret(P.syscallSetpgid(pid, pgid));
export const getpgid = (pid: number): number => ret(P.syscallGetpgid(pid));
export const getpgrp = (): number => P.syscallGetpgid(0);
export const getsid = (pid: number): number => ret(P.syscallGetsid(pid));

export function waitpid(pid: number, status: { value: number } | null, options: number): number {
	return ret(P.syscallWait4(pid, status, options));
}
export const wait = (status: { value: number } | null): number => waitpid(-1, status, 0);

export interface Utsname {
	sysname: string;
	nodename: string;
	release: string;
	version: string;
	machine: string;
	domainname: string;
}

// uname (): the kernel's fields (VIBEOS_K_UNAME), each cut to 64 bytes
export function uname(): Utsname | null {
	const r = P.vibeosKCall(P.K.UNAME, 0, 0, 0, 0, null, 390, false);
	if (r.value < 0) {
		fail(-r.value);
		return null;
	}
	const fields: string[] = [];
	let at = 0;
	const b = r.payload;
	for (let i = 0; i < 5 && at < b.length; i++) {
		let n = 0;
		while (at + n < b.length && b[at + n]) n++;
		fields.push(strOf(b, at, at + Math.min(n, 64)));
		at += n + 1;
	}
	while (fields.length < 5) fields.push('');
	return { sysname: fields[0], nodename: fields[1], release: fields[2], version: fields[3], machine: fields[4], domainname: '(none)' };
}

// ---- signals ----

export const sigaction = K.sigaction;

// musl signal (): SA_RESTART, the old handler or SIG_ERR (-1)
export function signal(sig: number, handler: SIG.Handler): SIG.Handler | -1 {
	const old: SIG.Sigaction = { handler: 0, flags: 0, mask: 0n };
	if (K.sigaction(sig, { handler, flags: SIG.SA_RESTART, mask: 0n }, old) < 0) return -1;
	return old.handler;
}

export function sigprocmask(how: number, set: SIG.Sigset | null, old: { set: SIG.Sigset } | null): number {
	const r = SIG.pthreadSigmask(how, set, old);
	return r ? fail(r) : 0;
}

export function sigsuspend(mask: SIG.Sigset): number {
	const old = { set: 0n };
	SIG.pthreadSigmask(SIG.SIG_SETMASK, mask, old);
	P.sigsuspendWait();
	SIG.pthreadSigmask(SIG.SIG_SETMASK, old.set, null);
	return fail(E.EINTR);
}

export const raise = SIG.raise;

// ---- poll (vibeos-proc-poll.c) ----

export interface Pollfd {
	fd: number;
	events: number;
	revents: number;
}

function probe(fds: Pollfd[]): number {
	let count = 0;
	for (const p of fds) {
		p.revents = 0;
		if (p.fd < 0) continue;
		p.revents = S.pollOne(p.fd, p.events);
		if (p.revents) count++;
	}
	return count;
}

export function poll(fds: Pollfd[], timeout: number): number {
	const deadline = timeout < 0 ? Infinity : performance.now() + timeout;
	const signals = P.vibeosProcSignalCount(false);
	let res;
	for (;;) {
		P.pump();
		res = probe(fds);
		if (res !== 0 || timeout === 0) break;
		const left = deadline - performance.now();
		if (left <= 0) break;
		if (P.vibeosProcSignalCount(false) !== signals) return fail(E.EINTR);
		P.vibeosProcIdleWait(left);
	}
	return res;
}

// ---- time ----

export const CLOCK_REALTIME = 0, CLOCK_MONOTONIC = 1;

// clock_gettime (): Emscripten's _clock_time_get (ms resolution for the
// real time clock, performance.now () for the others)
export function clockGettime(clk: number): S.Timespec {
	let ns;
	if (clk === CLOCK_REALTIME) ns = BigInt(Date.now()) * 1000000n;
	else ns = BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6));
	return { sec: Number(ns / 1000000000n), nsec: Number(ns % 1000000000n) };
}

export const time = (): number => clockGettime(CLOCK_REALTIME).sec;

// nanosleep (): emscripten_thread_sleep () never ends early; the inbox
// is drained meanwhile, as the pump thread drains it
export function nanosleep(req: S.Timespec): number {
	if (req.nsec < 0 || req.nsec > 999999999 || req.sec < 0) return fail(E.EINVAL);
	const ms = req.sec * 1000 + req.nsec / 1e6;
	const target = performance.now() + ms;
	for (let left = ms; left > 0; left = target - performance.now()) P.vibeosProcIdleWait(left);
	return 0;
}

export function sleep(seconds: number): number {
	nanosleep({ sec: seconds, nsec: 0 });
	return 0;
}

export function usleep(useconds: number): number {
	return nanosleep({ sec: Math.floor(useconds / 1000000), nsec: (useconds % 1000000) * 1000 });
}

// ---- users and groups (musl, reading /etc/passwd and /etc/group) ----

export interface Passwd {
	pw_name: string;
	pw_passwd: string;
	pw_uid: number;
	pw_gid: number;
	pw_gecos: string;
	pw_dir: string;
	pw_shell: string;
}

export interface Group {
	gr_name: string;
	gr_passwd: string;
	gr_gid: number;
	gr_mem: string[];
}

function atou(s: string, at: { i: number }): number {
	let x = 0;
	while (at.i < s.length && s.charCodeAt(at.i) - 48 >>> 0 < 10) x = (10 * x + (s.charCodeAt(at.i++) - 48)) >>> 0;
	return x;
}

function pwent(line: string): Passwd | null {
	const s = line;
	const at = { i: 1 };
	let c = s.indexOf(':', at.i);
	if (c < 0) return null;
	const name = s.slice(0, c);
	at.i = c + 1;
	c = s.indexOf(':', at.i);
	if (c < 0) return null;
	const passwd = s.slice(at.i, c);
	at.i = c + 1;
	const uid = atou(s, at);
	if (s[at.i] !== ':') return null;
	at.i++;
	const gid = atou(s, at);
	if (s[at.i] !== ':') return null;
	at.i++;
	c = s.indexOf(':', at.i);
	if (c < 0) return null;
	const gecos = s.slice(at.i, c);
	at.i = c + 1;
	c = s.indexOf(':', at.i);
	if (c < 0) return null;
	const dir = s.slice(at.i, c);
	const shell = s.slice(c + 1);
	return { pw_name: name, pw_passwd: passwd, pw_uid: uid, pw_gid: gid, pw_gecos: gecos, pw_dir: dir, pw_shell: shell };
}

function grent(line: string): Group | null {
	const s = line;
	const at = { i: 1 };
	let c = s.indexOf(':', at.i);
	if (c < 0) return null;
	const name = s.slice(0, c);
	at.i = c + 1;
	c = s.indexOf(':', at.i);
	if (c < 0) return null;
	const passwd = s.slice(at.i, c);
	at.i = c + 1;
	const gid = atou(s, at);
	if (s[at.i] !== ':') return null;
	const mems = s.slice(at.i + 1);
	return { gr_name: name, gr_passwd: passwd, gr_gid: gid, gr_mem: mems ? mems.split(',') : [] };
}

function scan<T>(file: string, parse: (line: string) => T | null, match: (e: T) => boolean): T | null {
	const f = fopen(file, 'rbe');
	if (!f) return null;
	let found: T | null = null;
	let rv = 0;
	for (;;) {
		const line = getline(f);
		if (line == null) {
			rv = ferror(f) ? errnoState.errno : 0;
			break;
		}
		// line[l-1] = 0: the last byte goes, newline or not
		const e = parse(line.slice(0, -1));
		if (e && match(e)) {
			found = e;
			break;
		}
	}
	fclose(f);
	if (rv) errnoState.errno = rv;
	return found;
}

export const getpwuid = (uid: number): Passwd | null => scan('/etc/passwd', pwent, (e) => e.pw_uid === uid >>> 0);
export const getpwnam = (name: string): Passwd | null => scan('/etc/passwd', pwent, (e) => e.pw_name === name);
export const getgrgid = (gid: number): Group | null => scan('/etc/group', grent, (e) => e.gr_gid === gid >>> 0);
export const getgrnam = (name: string): Group | null => scan('/etc/group', grent, (e) => e.gr_name === name);

// musl src/passwd/getgrouplist.c (MIT), without nscd (unavailable in WASM).
export function getgrouplist(user: string, gid: number, groups: number[], ngroups: { value: number }): number {
	const nlim = ngroups.value;
	let n = 1;
	if (nlim >= 1) groups[0] = gid;
	const f = fopen('/etc/group', 'rbe');
	if (!f && errno() !== E.ENOENT && errno() !== E.ENOTDIR) return -1;
	if (f) {
		for (;;) {
			const line = getline(f);
			if (line === null) break;
			const gr = grent(line.slice(0, -1));
			if (gr?.gr_mem.includes(user) && ++n <= nlim) groups[n - 1] = gr.gr_gid;
		}
		const error = ferror(f) ? errno() : 0;
		fclose(f);
		if (error) return fail(error);
	}
	ngroups.value = n;
	return n > nlim ? -1 : n;
}

export { fflush, bytesOf, strOf, FS };

// musl src/temp/__randname.c and mkostemps.c (MIT), for mkstemp (): the
// six trailing X of TEMPLATE.s become letters from the realtime clock and
// the thread id, retried up to 100 times while open () fails with EEXIST.
export function mkstemp(template: { s: string }): number {
	const l = template.s.length;
	if (l < 6 || template.s.slice(l - 6) !== 'XXXXXX') {
		setErrno(E.EINVAL);
		return -1;
	}
	let retries = 100;
	let fd;
	do {
		const ts = clockGettime(CLOCK_REALTIME);
		let r = (ts.sec + ts.nsec + Math.imul(getpid(), 65537)) >>> 0;
		let name = '';
		for (let i = 0; i < 6; i++, r >>>= 5) name += String.fromCharCode(65 + (r & 15) + (r & 16) * 2);
		template.s = template.s.slice(0, l - 6) + name;
		if ((fd = open(template.s, S.O_RDWR | S.O_CREAT | S.O_EXCL, 0o600)) >= 0) return fd;
	} while (--retries && errno() === E.EEXIST);
	template.s = template.s.slice(0, l - 6) + 'XXXXXX';
	return -1;
}
