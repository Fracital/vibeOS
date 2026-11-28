// musl stdio as busybox.wasm has it (Emscripten's copy of musl, MIT,
// Copyright 2005-2020 Rich Felker et al.): src/stdio/__stdio_write.c,
// fwrite.c (__fwritex), __overflow.c, __towrite.c, fflush.c, fputs.c,
// puts.c, __stdio_read.c, __uflow.c, __toread.c, stdout.c (the
// __EMSCRIPTEN__ variant: always line buffered, seek and close do nothing),
// stderr.c, stdin.c, __stdio_exit.c, setvbuf.c, __fdopen.c, fopen.c,
// __fmodeflags.c, fclose.c, ungetc.c, fgets.c, getdelim.c, fread.c,
// fseek.c, ftell.c, fileno.c, feof.c, ferror.c, clearerr.c, freopen.c.
//
// A FILE's pointers are indices into its MEM array; 0 is NULL, MEM[1..8]
// is the UNGET area and the buffer starts at 9, so every pointer musl
// compares has the same order here. Locking is gone (one thread).
// Data is bytes (Uint8Array) or C strings (binary strings).

import { errnoState } from './module.ts';
import * as E from './errno.ts';
import * as S from './syscalls.ts';
import { realOpen } from './kfd.ts';
import { bytesOf, strOf } from './cstr.ts';

export const EOF = -1;
export const UNGET = 8;
export const BUFSIZ = 1024;
export const F_PERM = 1, F_NORD = 4, F_NOWR = 8, F_EOF = 16, F_ERR = 32, F_SVB = 64, F_APP = 128;
export const _IOFBF = 0, _IOLBF = 1, _IONBF = 2;

export interface FILE {
	flags: number;
	rpos: number;
	rend: number;
	wend: number;
	wpos: number;
	wbase: number;
	buf: number;
	bufSize: number;
	mem: Uint8Array;
	fd: number;
	lbf: number;
	mode: number;
	read: (f: FILE, buf: Uint8Array, len: number) => number;
	write: (f: FILE, buf: Uint8Array, len: number) => number;
	seek: (f: FILE, off: number, whence: number) => number;
	close: (f: FILE) => number;
	cookie?: any;
	prev: FILE | null;
	next: FILE | null;
}

const BASE = 1 + UNGET;

// __stdio_write ()
export function stdioWrite(f: FILE, buf: Uint8Array, len: number): number {
	let iov0 = f.mem.subarray(f.wbase, f.wpos);
	let iov1 = buf.subarray(0, len);
	let rem = iov0.length + iov1.length;
	let iovs = iov0.length ? [iov0, iov1] : [iov1];
	for (;;) {
		const num = { n: 0 };
		let cnt;
		const err = S.fdWrite(f.fd, iovs, num);
		if (err) {
			errnoState.errno = err;
			cnt = -1;
		} else {
			cnt = num.n;
		}
		if (cnt === rem) {
			f.wend = f.buf + f.bufSize;
			f.wpos = f.wbase = f.buf;
			return len;
		}
		if (cnt < 0) {
			f.wpos = f.wbase = f.wend = 0;
			f.flags |= F_ERR;
			return iovs.length === 2 ? 0 : len - iov0.length;
		}
		rem -= cnt;
		if (cnt > iovs[0].length) {
			cnt -= iovs[0].length;
			iovs = iovs.slice(1);
		}
		iovs[0] = iovs[0].subarray(cnt);
		if (iovs.length === 2) iov0 = iovs[0];
		else iov0 = new Uint8Array(0);
	}
}

// __stdio_read ()
export function stdioRead(f: FILE, buf: Uint8Array, len: number): number {
	const iov0 = buf.subarray(0, len - (f.bufSize ? 1 : 0));
	const iov1 = f.mem.subarray(f.buf, f.buf + f.bufSize);
	const num = { n: 0 };
	const err = S.fdRead(f.fd, [iov0, iov1], num);
	let cnt = err ? -1 : num.n;
	if (err) errnoState.errno = err;
	if (cnt <= 0) {
		f.flags |= cnt ? F_ERR : F_EOF;
		return 0;
	}
	if (cnt <= iov0.length) return cnt;
	cnt -= iov0.length;
	f.rpos = f.buf;
	f.rend = f.buf + cnt;
	if (f.bufSize) buf[len - 1] = f.mem[f.rpos++];
	return len;
}

// __stdio_seek (): __lseek ()
export function stdioSeek(f: FILE, off: number, whence: number): number {
	const out = { pos: 0 };
	const r = S.fdSeek(f.fd, off, whence, out);
	if (r) {
		errnoState.errno = r;
		return -1;
	}
	return out.pos;
}

export function stdioClose(f: FILE): number {
	const r = S.fdClose(f.fd);
	if (r) {
		errnoState.errno = r;
		return -1;
	}
	return 0;
}

function newFile(fd: number, flags: number, bufSize: number, lbf: number): FILE {
	return {
		flags, rpos: 0, rend: 0, wend: 0, wpos: 0, wbase: 0, buf: BASE, bufSize, mem: new Uint8Array(BASE + Math.max(bufSize, 0)),
		fd, lbf, mode: 0, read: stdioRead, write: stdioWrite, seek: stdioSeek, close: stdioClose, prev: null, next: null,
	};
}

export const stdout: FILE = newFile(1, F_PERM | F_NORD, BUFSIZ, 10);
stdout.seek = () => 0;
stdout.close = () => 0;
export const stderr: FILE = newFile(2, F_PERM | F_NORD, 0, -1);
export const stdin: FILE = newFile(0, F_PERM | F_NOWR, BUFSIZ, 0);
stdin.lbf = 0;

let ofl: FILE | null = null;

function oflAdd(f: FILE): FILE {
	f.next = ofl;
	if (ofl) ofl.prev = f;
	ofl = f;
	return f;
}

// __towrite ()
export function towrite(f: FILE): number {
	f.mode |= f.mode - 1;
	if (f.flags & F_NOWR) {
		f.flags |= F_ERR;
		return EOF;
	}
	f.rpos = f.rend = 0;
	f.wpos = f.wbase = f.buf;
	f.wend = f.buf + f.bufSize;
	return 0;
}

// __toread ()
export function toread(f: FILE): number {
	f.mode |= f.mode - 1;
	if (f.wpos !== f.wbase) f.write(f, new Uint8Array(0), 0);
	f.wpos = f.wbase = f.wend = 0;
	if (f.flags & F_NORD) {
		f.flags |= F_ERR;
		return EOF;
	}
	f.rpos = f.rend = f.buf + f.bufSize;
	return (f.flags & F_EOF) ? EOF : 0;
}

// __fwritex ()
export function fwritex(s: Uint8Array, l: number, f: FILE): number {
	let i = 0;
	if (!f.wend && towrite(f)) return 0;
	if (l > f.wend - f.wpos) return f.write(f, s, l);
	let off = 0;
	if (f.lbf >= 0) {
		for (i = l; i && s[i - 1] !== 10; i--);
		if (i) {
			const n = f.write(f, s, i);
			if (n < i) return n;
			off = i;
			l -= i;
		}
	}
	f.mem.set(s.subarray(off, off + l), f.wpos);
	f.wpos += l;
	return l + i;
}

export function fwrite(src: Uint8Array, size: number, nmemb: number, f: FILE): number {
	const l = size * nmemb;
	if (!size) nmemb = 0;
	const k = fwritex(src, l, f);
	return k === l ? nmemb : Math.floor(k / size);
}

// __overflow ()
export function overflow(f: FILE, c: number): number {
	c &= 0xff;
	if (!f.wend && towrite(f)) return EOF;
	if (f.wpos !== f.wend && c !== f.lbf) return (f.mem[f.wpos++] = c);
	if (f.write(f, Uint8Array.of(c), 1) !== 1) return EOF;
	return c;
}

// putc_unlocked () (stdio.h macro), putc (), fputc (), putchar ()
export function putc(c: number, f: FILE): number {
	c &= 0xff;
	if (c !== f.lbf && f.wpos !== f.wend) return (f.mem[f.wpos++] = c);
	return overflow(f, c);
}
export const fputc = putc;
export const putchar = (c: number): number => putc(c, stdout);

// fputs (): S a C string
export function fputs(s: string, f: FILE): number {
	const b = bytesOf(s);
	return (fwrite(b, 1, b.length, f) === b.length ? 1 : 0) - 1;
}

export function fputsBytes(b: Uint8Array, f: FILE): number {
	return (fwrite(b, 1, b.length, f) === b.length ? 1 : 0) - 1;
}

export function puts(s: string): number {
	return -(fputs(s, stdout) < 0 || putc(10, stdout) < 0 ? 1 : 0);
}

// fflush (NULL: every stream)
export function fflush(f: FILE | null): number {
	if (!f) {
		let r = 0;
		r |= fflush(stdout);
		r |= fflush(stderr);
		for (let g = ofl; g; g = g.next) if (g.wpos !== g.wbase) r |= fflush(g);
		return r;
	}
	if (f.wpos !== f.wbase) {
		f.write(f, new Uint8Array(0), 0);
		if (!f.wpos) return EOF;
	}
	if (f.rpos !== f.rend) f.seek(f, f.rpos - f.rend, S.SEEK_CUR);
	f.wpos = f.wbase = f.wend = 0;
	f.rpos = f.rend = 0;
	return 0;
}

// __uflow ()
export function uflow(f: FILE): number {
	const c = new Uint8Array(1);
	if (!toread(f) && f.read(f, c, 1) === 1) return c[0];
	return EOF;
}

// getc_unlocked (), getc (), fgetc (), getchar ()
export function getc(f: FILE): number {
	return f.rpos !== f.rend ? f.mem[f.rpos++] : uflow(f);
}
export const fgetc = getc;
export const getchar = (): number => getc(stdin);

export function ungetc(c: number, f: FILE): number {
	if (c === EOF) return c;
	if (!f.rpos) toread(f);
	if (!f.rpos || f.rpos <= f.buf - UNGET) return EOF;
	f.mem[--f.rpos] = c & 0xff;
	f.flags &= ~F_EOF;
	return c & 0xff;
}

export function feof(f: FILE): number {
	return f.flags & F_EOF ? 1 : 0;
}

export function ferror(f: FILE): number {
	return f.flags & F_ERR ? 1 : 0;
}

export function clearerr(f: FILE): void {
	f.flags &= ~(F_EOF | F_ERR);
}

export function fileno(f: FILE): number {
	if (f.fd < 0) {
		errnoState.errno = E.EBADF;
		return -1;
	}
	return f.fd;
}

// fgets (): at most N-1 bytes; the C string, or null
export function fgets(n: number, f: FILE): string | null {
	if (n <= 1) {
		f.mode |= f.mode - 1;
		if (n < 1) return null;
		return '';
	}
	n--;
	let p = '';
	let ok = true;
	while (n) {
		if (f.rpos !== f.rend) {
			let z = -1;
			for (let i = f.rpos; i < f.rend; i++) if (f.mem[i] === 10) { z = i; break; }
			let k = z >= 0 ? z - f.rpos + 1 : f.rend - f.rpos;
			k = Math.min(k, n);
			p += strOf(f.mem, f.rpos, f.rpos + k);
			f.rpos += k;
			n -= k;
			if (z >= 0 || !n) break;
		}
		const c = getc(f);
		if (c < 0) {
			if (p === '' || !feof(f)) ok = false;
			break;
		}
		n--;
		p += String.fromCharCode(c);
		if (c === 10) break;
	}
	return ok ? p : null;
}

// getdelim (): the line with its delimiter, or null (EOF or error)
export function getdelim(delim: number, f: FILE): string | null {
	let s = '';
	for (;;) {
		let z = -1, k = 0;
		if (f.rpos !== f.rend) {
			for (let i = f.rpos; i < f.rend; i++) if (f.mem[i] === delim) { z = i; break; }
			k = z >= 0 ? z - f.rpos + 1 : f.rend - f.rpos;
		}
		if (k) {
			s += strOf(f.mem, f.rpos, f.rpos + k);
			f.rpos += k;
		}
		if (z >= 0) break;
		const c = getc(f);
		if (c === EOF) {
			if (!s.length || !feof(f)) return null;
			break;
		}
		s += String.fromCharCode(c);
		if (c === delim) break;
	}
	return s;
}

export const getline = (f: FILE): string | null => getdelim(10, f);

// fread (): bytes read into DEST
export function fread(dest: Uint8Array, size: number, nmemb: number, f: FILE): number {
	let len = size * nmemb, l = len, at = 0;
	if (!size) nmemb = 0;
	f.mode |= f.mode - 1;
	if (f.rpos !== f.rend) {
		const k = Math.min(f.rend - f.rpos, l);
		dest.set(f.mem.subarray(f.rpos, f.rpos + k), 0);
		f.rpos += k;
		at += k;
		l -= k;
	}
	for (; l; l -= 0) {
		const k = toread(f) ? 0 : f.read(f, dest.subarray(at), l);
		if (!k) return Math.floor((len - l) / size);
		at += k;
		l -= k;
	}
	return nmemb;
}

// __fmodeflags ()
export function fmodeflags(mode: string): number {
	let flags;
	if (mode.includes('+')) flags = S.O_RDWR;
	else if (mode[0] === 'r') flags = S.O_RDONLY;
	else flags = S.O_WRONLY;
	if (mode.includes('x')) flags |= S.O_EXCL;
	if (mode.includes('e')) flags |= S.O_CLOEXEC;
	if (mode[0] !== 'r') flags |= S.O_CREAT;
	if (mode[0] === 'w') flags |= S.O_TRUNC;
	if (mode[0] === 'a') flags |= S.O_APPEND;
	return flags;
}

// __fdopen ()
export function fdopen(fd: number, mode: string): FILE | null {
	if (!'rwa'.includes(mode[0] || '\0')) {
		errnoState.errno = E.EINVAL;
		return null;
	}
	const f = newFile(fd, 0, BUFSIZ, EOF);
	if (!mode.includes('+')) f.flags = mode[0] === 'r' ? F_NOWR : F_NORD;
	if (mode[0] === 'a') {
		const flags = S.syscallFcntl64(fd, S.F_GETFL, 0);
		if (!(flags & S.O_APPEND)) S.syscallFcntl64(fd, S.F_SETFL, flags | S.O_APPEND);
		f.flags |= F_APP;
	}
	f.lbf = EOF;
	if (!(f.flags & F_NOWR) && !S.syscallIoctl(fd, S.TIOCGWINSZ, new Uint8Array(8))) f.lbf = 10;
	return oflAdd(f);
}

// fopen (): FILENAME a C string. sys_open is a direct syscall, not the
// wrapped open (), as in musl
export function fopen(filename: string, mode: string): FILE | null {
	if (!'rwa'.includes(mode[0] || '\0')) {
		errnoState.errno = E.EINVAL;
		return null;
	}
	const flags = fmodeflags(mode);
	const fd = sysOpen(filename, flags, 0o666);
	if (fd < 0) return null;
	const f = fdopen(fd, mode);
	if (f) return f;
	S.fdClose(fd);
	return null;
}

// sys_open (): openat (AT_FDCWD, ...) | O_LARGEFILE, -1 and errno
function sysOpen(path: string, flags: number, mode: number): number {
	return realOpen(path, flags, mode);
}

export function fclose(f: FILE): number {
	let r = fflush(f);
	r |= f.close(f);
	if (f.flags & F_PERM) return r;
	if (f.prev) f.prev.next = f.next;
	if (f.next) f.next.prev = f.prev;
	if (ofl === f) ofl = f.next;
	return r;
}

export function setvbuf(f: FILE, buf: Uint8Array | null, type: number, size: number): number {
	f.lbf = EOF;
	if (type === _IONBF) {
		f.bufSize = 0;
	} else if (type === _IOLBF || type === _IOFBF) {
		if (buf && size >= UNGET) {
			const mem = new Uint8Array(BASE + size - UNGET);
			f.mem = mem;
			f.bufSize = size - UNGET;
		}
		if (type === _IOLBF && f.bufSize) f.lbf = 10;
	} else {
		return -1;
	}
	f.flags |= F_SVB;
	return 0;
}

export function fseeko(f: FILE, off: number, whence: number): number {
	if (whence !== S.SEEK_CUR && whence !== S.SEEK_SET && whence !== S.SEEK_END) {
		errnoState.errno = E.EINVAL;
		return -1;
	}
	if (whence === S.SEEK_CUR && f.rend) off -= f.rend - f.rpos;
	if (f.wpos !== f.wbase) {
		f.write(f, new Uint8Array(0), 0);
		if (!f.wpos) return -1;
	}
	f.wpos = f.wbase = f.wend = 0;
	if (f.seek(f, off, whence) < 0) return -1;
	f.rpos = f.rend = 0;
	f.flags &= ~F_EOF;
	return 0;
}
export const fseek = fseeko;

export function ftello(f: FILE): number {
	let pos = f.seek(f, 0, (f.flags & F_APP) && f.wpos !== f.wbase ? S.SEEK_END : S.SEEK_CUR);
	if (pos < 0) return pos;
	if (f.rend) pos += f.rpos - f.rend;
	else if (f.wbase) pos += f.wpos - f.wbase;
	return pos;
}
export const ftell = ftello;

// freopen (): FILENAME a C string or null
export function freopen(filename: string | null, mode: string, f: FILE): FILE | null {
	let fl = fmodeflags(mode);
	fflush(f);
	if (filename == null) {
		fl &= ~(S.O_CREAT | S.O_EXCL | S.O_CLOEXEC);
		if (S.syscallFcntl64(f.fd, S.F_SETFL, fl) < 0) {
			fclose(f);
			return null;
		}
	} else {
		const f2 = fopen(filename, mode);
		if (!f2) {
			fclose(f);
			return null;
		}
		if (f2.fd === f.fd) f2.fd = -1;
		else if (S.syscallDup3(f2.fd, f.fd, fl & S.O_CLOEXEC) < 0) {
			fclose(f2);
			fclose(f);
			return null;
		}
		f.flags = (f.flags & F_PERM) | f2.flags;
		f.read = f2.read;
		f.write = f2.write;
		f.seek = f2.seek;
		f.close = f2.close;
		fclose(f2);
	}
	f.mode = 0;
	return f;
}

// __stdio_exit ()
function closeFile(f: FILE | null): void {
	if (!f) return;
	if (f.wpos !== f.wbase) f.write(f, new Uint8Array(0), 0);
	if (f.rpos !== f.rend) f.seek(f, f.rpos - f.rend, S.SEEK_CUR);
}

export function stdioExit(): void {
	for (let f = ofl; f; f = f.next) closeFile(f);
	closeFile(stdin);
	closeFile(stdout);
	closeFile(stderr);
}

// a FILE that collects what is written (vsnprintf ()'s sn_write with an
// unbounded cookie); TEXT holds the C string
export function stringFile(): FILE & { cookie: { text: string } } {
	// buf_size 0, as vsnprintf.c's FILE: vfprintf () then formats into its
	// own 80-byte buffer and flushes it at the end
	const f = newFile(-1, 0, 0, EOF) as FILE & { cookie: { text: string } };
	f.cookie = { text: '' };
	f.write = (g: FILE, s: Uint8Array, l: number) => {
		const c = g.cookie;
		if (g.wpos - g.wbase) c.text += strOf(g.mem, g.wbase, g.wpos);
		if (l) c.text += strOf(s, 0, l);
		g.wpos = g.wbase = g.buf;
		return l;
	};
	return f;
}
