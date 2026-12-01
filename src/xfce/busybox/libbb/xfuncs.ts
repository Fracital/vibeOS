// BusyBox 1.37.0, libbb/xfuncs.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>,
// (C) 2006 Rob Landley, (C) 2006 Denys Vlasenko.
// Ported in order: ndelay_on, ndelay_off, close_on_exec_on, utoa_to_buf,
// itoa_to_buf, utoa, itoa, bin2hex, hex2bin, bb_putchar_stderr,
// full_write1_str, full_write2_str, wh_helper, get_terminal_width_height,
// get_terminal_width, is_TERM_dumb, tcsetattr_stdin_TCSANOW,
// get_termios_and_make_raw, set_termios_to_raw, safe_waitpid,
// wait_any_nohang, wait4pid, exit_SUCCESS, _exit_SUCCESS, exit_FAILURE,
// _exit_FAILURE. Excluded: strncpy_IFNAMSIZ (networking), fdlength
// (#ifdef UNUSED). Strings are C strings; *_to_buf return the digits.

import * as L from '../runtime/libc.ts';
import * as S from '../runtime/syscalls.ts';
import * as T from '../runtime/termios.ts';
import { EINTR, EINVAL, ERANGE } from '../runtime/errno.ts';
import { full_write } from './full_write.ts';
import { bb_hexdigits_upcase } from './messages.ts';
import { WNOHANG } from '../runtime/proc.ts';

export function ndelay_on(fd: number): number {
	const flags = L.fcntl(fd, S.F_GETFL);
	if (flags & S.O_NONBLOCK) return flags;
	L.fcntl(fd, S.F_SETFL, flags | S.O_NONBLOCK);
	return flags;
}

export function ndelay_off(fd: number): number {
	const flags = L.fcntl(fd, S.F_GETFL);
	if (!(flags & S.O_NONBLOCK)) return flags;
	L.fcntl(fd, S.F_SETFL, flags & ~S.O_NONBLOCK);
	return flags;
}

export function close_on_exec_on(fd: number): void {
	L.fcntl(fd, S.F_SETFD, S.FD_CLOEXEC);
}

// at most BUFLEN-1 digits, as the C buffer holds them
export function utoa_to_buf(n: number, buflen: number): string {
	let s = '';
	if (buflen) {
		let out = 0;
		n = n >>> 0;
		for (let i = 1000000000; i; i = Math.floor(i / 10)) {
			const res = Math.floor(n / i);
			n = n % i;
			if (res || out || i === 1) {
				if (--buflen === 0) break;
				out++;
				s += String.fromCharCode(48 + res);
			}
		}
	}
	return s;
}

export function itoa_to_buf(n: number, buflen: number): string {
	if (!buflen) return '';
	n |= 0;
	let s = '';
	if (n < 0) {
		n = -n;
		s = '-';
		buflen--;
	}
	return s + utoa_to_buf(n >>> 0, buflen);
}

export function utoa(n: number): string {
	return utoa_to_buf(n, 12 - 1);
}

export function itoa(n: number): string {
	return itoa_to_buf(n, 12 - 1);
}

export function bin2hex(cp: Uint8Array | string, count: number): string {
	let p = '';
	for (let i = 0; i < count; i++) {
		const c = typeof cp === 'string' ? cp.charCodeAt(i) & 0xff : cp[i];
		p += String.fromCharCode(0x20 | bb_hexdigits_upcase.charCodeAt(c >> 4));
		p += String.fromCharCode(0x20 | bb_hexdigits_upcase.charCodeAt(c & 0xf));
	}
	return p;
}

// the bytes, or null (errno EINVAL); errno ERANGE when STR has more
export function hex2bin(str: string, count: number): string | null {
	L.setErrno(EINVAL);
	let dst = '';
	let s = 0;
	const isdigit = (c: number) => c >= 48 && c <= 57;
	while (s < str.length && str[s] !== '\0' && count) {
		let val;
		let c = str.charCodeAt(s++);
		if (isdigit(c)) val = c - 48;
		else if ((c | 0x20) >= 97 && (c | 0x20) <= 102) val = (c | 0x20) - (97 - 10);
		else return null;
		val = (val << 4) & 0xff;
		c = s < str.length ? str.charCodeAt(s) : 0;
		if (isdigit(c)) val |= c - 48;
		else if ((c | 0x20) >= 97 && (c | 0x20) <= 102) val |= (c | 0x20) - (97 - 10);
		else if (c === 58 || c === 0) val >>= 4;
		else return null;
		dst += String.fromCharCode(val);
		if (c !== 0) s++;
		if (str[s] === ':') s++;
		count--;
	}
	L.setErrno(s < str.length && str[s] !== '\0' ? ERANGE : 0);
	return dst;
}

export function bb_putchar_stderr(ch: number): number {
	return L.write(2, Uint8Array.of(ch & 0xff), 1);
}

export function full_write1_str(str: string): number {
	return full_write(1, str);
}

export function full_write2_str(str: string): number {
	return full_write(2, str);
}

// musl atoi ()
function atoi(s: string): number {
	let i = 0, n = 0, neg = false;
	while (s[i] === ' ' || (s.charCodeAt(i) >= 9 && s.charCodeAt(i) <= 13)) i++;
	if (s[i] === '-') {
		neg = true;
		i++;
	} else if (s[i] === '+') i++;
	// i < s.length: past the end charCodeAt () is NaN, and NaN >>> 0 is 0
	while (i < s.length && s.charCodeAt(i) - 48 >>> 0 < 10) n = (10 * n - (s.charCodeAt(i++) - 48)) | 0;
	return neg ? n : -n | 0;
}

function wh_helper(value: number, def_val: number, env_name: string, err: { v: number }): number {
	const s = L.getenv(env_name);
	if (s != null) {
		value = atoi(s);
		err.v = 0;
	}
	if (value <= 1 || value >= 30000) value = def_val;
	return value;
}

export function get_terminal_width_height(fd: number, size: { width: number; height: number }): number {
	let close_me = -1;
	if (fd === -1) {
		if (L.isatty(1)) fd = 1;
		else if (L.isatty(2)) fd = 2;
		else if (L.isatty(0)) fd = 0;
		else close_me = fd = L.open('/dev/tty', S.O_RDONLY);
	}
	const win = new Uint8Array(8);
	const fail = L.ioctl(fd, S.TIOCGWINSZ, win) !== 0;
	const dv = new DataView(win.buffer);
	const row = dv.getUint16(0, true), col = dv.getUint16(2, true);
	const err = { v: fail || row === 0 ? 1 : 0 };
	size.height = wh_helper(row, 24, 'LINES', err);
	size.width = wh_helper(col, 80, 'COLUMNS', err);
	if (close_me >= 0) L.close(close_me);
	return err.v;
}

export function get_terminal_width(fd: number): number {
	const size = { width: 0, height: 0 };
	get_terminal_width_height(fd, size);
	return size.width;
}

export function is_TERM_dumb(): boolean {
	const term = L.getenv('TERM');
	return term != null && term === 'dumb';
}

export function tcsetattr_stdin_TCSANOW(tp: T.Termios): number {
	return L.tcsetattr(0, T.TCSANOW, tp.b);
}

export const TERMIOS_CLEAR_ISIG = 1 << 0, TERMIOS_RAW_CRNL_INPUT = 1 << 1, TERMIOS_RAW_CRNL_OUTPUT = 1 << 2,
	TERMIOS_RAW_CRNL = TERMIOS_RAW_CRNL_INPUT | TERMIOS_RAW_CRNL_OUTPUT, TERMIOS_RAW_INPUT = 1 << 3;

export function get_termios_and_make_raw(fd: number, newterm: T.Termios, oldterm: T.Termios, flags: number): number {
	oldterm.b.fill(0);
	const r = L.tcgetattr(fd, oldterm.b);
	newterm.assign(oldterm);
	newterm.c_lflag &= ~(T.ICANON | T.ECHO | T.ECHONL);
	if (flags & TERMIOS_CLEAR_ISIG) newterm.c_lflag &= ~T.ISIG;
	newterm.setCc(T.VMIN, 1);
	newterm.setCc(T.VTIME, 0);
	if (flags & TERMIOS_RAW_CRNL_INPUT) newterm.c_iflag &= ~(T.IXON | T.ICRNL);
	if (flags & TERMIOS_RAW_CRNL_OUTPUT) newterm.c_oflag &= ~T.ONLCR;
	if (flags & TERMIOS_RAW_INPUT)
		newterm.c_iflag &= ~(T.IXOFF | T.IXON | T.IXANY | T.BRKINT | T.INLCR | T.ICRNL | T.IUCLC | T.IMAXBEL);
	return r;
}

export function set_termios_to_raw(fd: number, oldterm: T.Termios, flags: number): number {
	const newterm = new T.Termios();
	get_termios_and_make_raw(fd, newterm, oldterm, flags);
	return L.tcsetattr(fd, T.TCSANOW, newterm.b);
}

export function safe_waitpid(pid: number, wstat: { value: number } | null, options: number): number {
	let r;
	do r = L.waitpid(pid, wstat, options);
	while (r === -1 && L.errno() === EINTR);
	return r;
}

export function wait_any_nohang(wstat: { value: number } | null): number {
	return safe_waitpid(-1, wstat, WNOHANG);
}

export const WIFEXITED = (s: number): boolean => (s & 0x7f) === 0;
export const WEXITSTATUS = (s: number): number => (s >> 8) & 0xff;
export const WTERMSIG = (s: number): number => s & 0x7f;
export const WIFSIGNALED = (s: number): boolean => ((s & 0xffff) - 1 >>> 0) < 0xff;

export function wait4pid(pid: number): number {
	if (pid <= 0) return -1;
	const status = { value: 0 };
	if (safe_waitpid(pid, status, 0) === -1) return -1;
	if (WIFEXITED(status.value)) return WEXITSTATUS(status.value);
	if (WIFSIGNALED(status.value)) return WTERMSIG(status.value) + 0x180;
	return 0;
}

export const exit_SUCCESS = (): never => L.exit(0);
export const _exit_SUCCESS = (): never => L._exit(0);
export const exit_FAILURE = (): never => L.exit(1);
export const _exit_FAILURE = (): never => L._exit(1);
