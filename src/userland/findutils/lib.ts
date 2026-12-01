// Shared pieces of gnulib and glibc that GNU findutils 4.10.0 links into
// find and xargs, translated for the C locale: quotearg.c
// (quotearg_buffer_restyled), error.c, closeout.c, strerror and the stdio
// buffering that decides when output reaches the file descriptor.
// Copyright (C) 1998-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import { type Bytes, type Output, errnoOf } from './system';

// glibc strerror texts for the errno names the vibeOS guest and Linux hosts
// report. An unknown name prints the name, never a guess.
const reasons: Record<string, string> = {
	EPERM: 'Operation not permitted', ENOENT: 'No such file or directory', ESRCH: 'No such process',
	EINTR: 'Interrupted system call', EIO: 'Input/output error', ENXIO: 'No such device or address',
	E2BIG: 'Argument list too long', ENOEXEC: 'Exec format error', EBADF: 'Bad file descriptor',
	ECHILD: 'No child processes', EAGAIN: 'Resource temporarily unavailable', ENOMEM: 'Cannot allocate memory',
	EACCES: 'Permission denied', EFAULT: 'Bad address', EBUSY: 'Device or resource busy', EEXIST: 'File exists',
	EXDEV: 'Invalid cross-device link', ENODEV: 'No such device', ENOTDIR: 'Not a directory',
	EISDIR: 'Is a directory', EINVAL: 'Invalid argument', ENFILE: 'Too many open files in system',
	EMFILE: 'Too many open files', ENOTTY: 'Inappropriate ioctl for device', ETXTBSY: 'Text file busy',
	EFBIG: 'File too large', ENOSPC: 'No space left on device', ESPIPE: 'Illegal seek',
	EROFS: 'Read-only file system', EMLINK: 'Too many links', EPIPE: 'Broken pipe',
	ERANGE: 'Numerical result out of range', ENAMETOOLONG: 'File name too long', ENOSYS: 'Function not implemented',
	ENOTEMPTY: 'Directory not empty', ELOOP: 'Too many levels of symbolic links',
	EOVERFLOW: 'Value too large for defined data type', ENOTSUP: 'Operation not supported',
	EOPNOTSUPP: 'Operation not supported', ESTALE: 'Stale file handle', EDQUOT: 'Disk quota exceeded',
	ENODATA: 'No data available', ENOTCONN: 'Transport endpoint is not connected', ECONNREFUSED: 'Connection refused', ETIMEDOUT: 'Connection timed out',
};
export const strerror = (code: string): string => reasons[code] ?? code;

// Byte strings and UTF-8.
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder('utf-8', { fatal: false });
export function bytesOf(s: Bytes): Uint8Array {
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
	return out;
}
export function bstr(bytes: Uint8Array): Bytes {
	let s = '';
	for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return s;
}
// A JS (UTF-16) string to its UTF-8 bytes, and back.
export const encodeUtf8 = (s: string): Bytes => bstr(utf8.encode(s));
export const decodeUtf8 = (s: Bytes): string => fromUtf8.decode(bytesOf(s));

// Raised by exit(); main catches it and runs the atexit handlers.
export class Exit extends Error {
	status: number;
	constructor(status: number) {
		super('exit ' + status);
		this.status = status;
	}
}

// stdio: a FILE in front of a file descriptor. glibc buffers a terminal by
// line and everything else in BUFSIZ blocks (st_blksize, 4096 for pipes and
// most files); stderr is unbuffered. The block boundaries decide where a
// child's output lands relative to ours, so they are kept exact.
export type BufferMode = 'none' | 'line' | 'full';
export class Stream {
	private buf = '';
	error: string | null = null;
	out: Output;
	mode: BufferMode;
	size: number;
	constructor(out: Output, mode: BufferMode, size = 4096) {
		this.out = out;
		this.mode = mode;
		this.size = size;
	}
	async put(data: Bytes): Promise<void> {
		if (!data) return;
		if (this.mode === 'none') { await this.raw(data); return; }
		if (this.mode === 'line') {
			const nl = data.lastIndexOf('\n');
			if (nl >= 0) {
				this.buf += data.slice(0, nl + 1);
				await this.flush();
				data = data.slice(nl + 1);
			}
			this.buf += data;
			if (this.buf.length >= this.size) {
				const whole = this.buf;
				this.buf = '';
				await this.raw(whole);
			}
			return;
		}
		// _IO_new_file_xsputn: fill the buffer, write it, write any further
		// whole blocks directly, keep the remainder.
		const room = this.size - this.buf.length;
		if (data.length < room) { this.buf += data; return; }
		this.buf += data.slice(0, room);
		data = data.slice(room);
		const full = this.buf;
		this.buf = '';
		await this.raw(full);
		const direct = data.length - data.length % this.size;
		if (direct) await this.raw(data.slice(0, direct));
		this.buf = data.slice(direct);
	}
	async flush(): Promise<boolean> {
		if (!this.buf) return this.error === null;
		const data = this.buf;
		this.buf = '';
		await this.raw(data);
		return this.error === null;
	}
	pending(): boolean { return this.buf.length > 0; }
	private async raw(data: Bytes): Promise<void> {
		if (this.error !== null) return;
		try { await this.out.write(data); }
		catch (e) { this.error = errnoOf(e); }
	}
}

// The process-wide program state the C code keeps in globals.
export interface Proc {
	programName: Bytes;
	stdout: Stream;
	stderr: Stream;
}

// error(3): flush stdout, print "PROGRAM: MESSAGE[: STRERROR]\n" on stderr,
// exit with STATUS when it is nonzero.
export async function error(proc: Proc, status: number, errnum: string | 0, message: Bytes): Promise<void> {
	await proc.stdout.flush();
	await proc.stderr.put(proc.programName + ': ' + message + (errnum ? ': ' + strerror(errnum) : '') + '\n');
	if (status) throw new Exit(status);
}

// closeout.c close_stdout, run at exit.
export async function closeStdout(proc: Proc): Promise<number | null> {
	const ok = await proc.stdout.flush();
	if (!ok && proc.stdout.error !== 'EPIPE') {
		await proc.stderr.put(proc.programName + ': write error: ' + strerror(proc.stdout.error!) + '\n');
		return 1;
	}
	return null;
}

// quotearg.h quoting styles.
// A plain object, not an enum: Node's type stripping runs the tests.
export const QuotingStyle = {
	literal: 0, shell: 1, shell_always: 2, shell_escape: 3, shell_escape_always: 4, c: 5, c_maybe: 6,
	escape: 7, locale: 8, clocale: 9, custom: 10,
} as const;
export type QuotingStyle = typeof QuotingStyle[keyof typeof QuotingStyle];
const isprintC = (c: number) => c >= 0x20 && c < 0x7f;

// quotearg_buffer_restyled for a unibyte (C) locale, where locale and
// clocale quote with ' and ", and every byte is one character.
export function quotearg(arg: Bytes, style: QuotingStyle, flags = 0): Bytes {
	return restyled(arg, style, flags, null);
}
export const QA_ELIDE_NULL_BYTES = 1, QA_ELIDE_OUTER_QUOTES = 2, QA_SPLIT_TRIGRAPHS = 4;

class ForceOuter extends Error {}
function restyled(arg: Bytes, quoting_style: QuotingStyle, flags: number, quote_these_too: Set<number> | null): Bytes {
	try {
		return restyledInner(arg, quoting_style, flags, quote_these_too);
	} catch (e) {
		if (!(e instanceof ForceOuter)) throw e;
		// force_outer_quoting_style
		let style = (e as ForceOuter & { style: QuotingStyle }).style;
		if (style === QuotingStyle.shell_always && (e as ForceOuter & { backslash: boolean }).backslash)
			style = QuotingStyle.shell_escape_always;
		return restyled(arg, style, flags & ~QA_ELIDE_OUTER_QUOTES, null);
	}
}
function restyledInner(arg: Bytes, quoting_style: QuotingStyle, flags: number, quote_these_too: Set<number> | null): Bytes {
	let out = '';
	let backslash_escapes = false;
	let elide_outer_quotes = (flags & QA_ELIDE_OUTER_QUOTES) !== 0;
	let encountered_single_quote = false;
	let all_c_and_shell_quote_compat = true;
	let quote_string = '';
	const force = (): never => {
		throw Object.assign(new ForceOuter(), { style: quoting_style, backslash: backslash_escapes });
	};
	const argsize = arg.length;
	for (;;) { // process_input
		out = '';
		let pending_shell_escape_end = false;
		switch (quoting_style) {
		case QuotingStyle.c_maybe:
			quoting_style = QuotingStyle.c;
			elide_outer_quotes = true;
			// fallthrough
		case QuotingStyle.c:
			if (!elide_outer_quotes) out += '"';
			backslash_escapes = true;
			quote_string = '"';
			break;
		case QuotingStyle.escape:
			backslash_escapes = true;
			elide_outer_quotes = false;
			break;
		case QuotingStyle.locale:
		case QuotingStyle.clocale:
		case QuotingStyle.custom: {
			const q = quoting_style === QuotingStyle.clocale ? '"' : "'";
			if (!elide_outer_quotes) out += q;
			backslash_escapes = true;
			quote_string = q;
			break;
		}
		case QuotingStyle.shell_escape:
			backslash_escapes = true;
			elide_outer_quotes = true;
			quoting_style = QuotingStyle.shell_always;
			if (!elide_outer_quotes) out += "'";
			quote_string = "'";
			break;
		case QuotingStyle.shell:
			elide_outer_quotes = true;
			quoting_style = QuotingStyle.shell_always;
			if (!elide_outer_quotes) out += "'";
			quote_string = "'";
			break;
		case QuotingStyle.shell_escape_always:
			if (!elide_outer_quotes) backslash_escapes = true;
			quoting_style = QuotingStyle.shell_always;
			if (!elide_outer_quotes) out += "'";
			quote_string = "'";
			break;
		case QuotingStyle.shell_always:
			if (!elide_outer_quotes) out += "'";
			quote_string = "'";
			break;
		case QuotingStyle.literal:
			elide_outer_quotes = false;
			break;
		}
		for (let i = 0; i < argsize; i++) {
			let is_right_quote = false;
			let escaping = false;
			let c_and_shell_quote_compat = false;
			const START_ESC = () => {
				if (elide_outer_quotes) force();
				escaping = true;
				if (quoting_style === QuotingStyle.shell_always && !pending_shell_escape_end) {
					out += "'$'";
					pending_shell_escape_end = true;
				}
				out += '\\';
			};
			const END_ESC = () => {
				if (pending_shell_escape_end && !escaping) {
					out += "''";
					pending_shell_escape_end = false;
				}
			};
			if (backslash_escapes && quoting_style !== QuotingStyle.shell_always && quote_string.length
				&& i + quote_string.length <= argsize && arg.startsWith(quote_string, i)) {
				if (elide_outer_quotes) force();
				is_right_quote = true;
			}
			let c = arg.charCodeAt(i);
			let esc = 0;
			let action: 'default' | 'c_escape' | 'c_and_shell_escape' | 'store_c' | 'store_escape' = 'default';
			switch (c) {
			case 0:
				if (backslash_escapes) {
					START_ESC();
					if (quoting_style !== QuotingStyle.shell_always && i + 1 < argsize
						&& arg[i + 1] >= '0' && arg[i + 1] <= '9') out += '00';
					c = 0x30;
				} else if (flags & QA_ELIDE_NULL_BYTES) continue;
				break;
			case 0x3f: // '?'
				if (quoting_style === QuotingStyle.shell_always) {
					if (elide_outer_quotes) force();
				} else if (quoting_style === QuotingStyle.c && (flags & QA_SPLIT_TRIGRAPHS)
					&& i + 2 < argsize && arg[i + 1] === '?' && "!'()-/<=>".includes(arg[i + 2])) {
					if (elide_outer_quotes) force();
					c = arg.charCodeAt(i + 2);
					i += 2;
					out += '?""?';
				}
				break;
			case 7: esc = 0x61; action = 'c_escape'; break;
			case 8: esc = 0x62; action = 'c_escape'; break;
			case 12: esc = 0x66; action = 'c_escape'; break;
			case 10: esc = 0x6e; action = 'c_and_shell_escape'; break;
			case 13: esc = 0x72; action = 'c_and_shell_escape'; break;
			case 9: esc = 0x74; action = 'c_and_shell_escape'; break;
			case 11: esc = 0x76; action = 'c_escape'; break;
			case 0x5c: // '\\'
				esc = c;
				if (quoting_style === QuotingStyle.shell_always) {
					if (elide_outer_quotes) force();
					action = 'store_c';
					break;
				}
				if (backslash_escapes && elide_outer_quotes && quote_string.length) { action = 'store_c'; break; }
				action = 'c_and_shell_escape';
				break;
			case 0x7b: case 0x7d: case 0x23: case 0x7e: case 0x20: // { } # ~ space
				// { and } are special only alone, # and ~ only first.
				if ((c === 0x7b || c === 0x7d) && argsize !== 1) break;
				if (c !== 0x20 && i !== 0) break;
				c_and_shell_quote_compat = true;
				if (quoting_style === QuotingStyle.shell_always && elide_outer_quotes) force();
				break;
			case 0x21: case 0x22: case 0x24: case 0x26: case 0x28: case 0x29: case 0x2a: case 0x3b:
			case 0x3c: case 0x3d: case 0x3e: case 0x5b: case 0x5e: case 0x60: case 0x7c:
				if (quoting_style === QuotingStyle.shell_always && elide_outer_quotes) force();
				break;
			case 0x27: // '\''
				encountered_single_quote = true;
				c_and_shell_quote_compat = true;
				if (quoting_style === QuotingStyle.shell_always) {
					if (elide_outer_quotes) force();
					out += "'\\''";
					pending_shell_escape_end = false;
				}
				break;
			default:
				if (/[%+,\-./0-9:A-Z\]_a-z]/.test(String.fromCharCode(c))) {
					c_and_shell_quote_compat = true;
					break;
				}
				{
					const printable = isprintC(c);
					c_and_shell_quote_compat = printable;
					if (backslash_escapes && !printable) {
						START_ESC();
						out += String.fromCharCode(0x30 + (c >> 6), 0x30 + ((c >> 3) & 7));
						c = 0x30 + (c & 7);
						action = 'store_c';
					}
				}
				break;
			}
			if (action === 'c_and_shell_escape') {
				if (quoting_style === QuotingStyle.shell_always && elide_outer_quotes) force();
				action = 'c_escape';
			}
			if (action === 'c_escape') {
				if (backslash_escapes) { c = esc; action = 'store_escape'; }
				else action = 'default';
			}
			if (action === 'default') {
				if (!(((backslash_escapes && quoting_style !== QuotingStyle.shell_always) || elide_outer_quotes)
					&& quote_these_too && quote_these_too.has(c)) && !is_right_quote) action = 'store_c';
				else action = 'store_escape';
			}
			if (action === 'store_escape') START_ESC();
			END_ESC();
			out += String.fromCharCode(c);
			if (!c_and_shell_quote_compat) all_c_and_shell_quote_compat = false;
		}
		if (out.length === 0 && quoting_style === QuotingStyle.shell_always && elide_outer_quotes) force();
		// A ' in shell quoting: prefer "..." when that needs no escapes.
		if (quoting_style === QuotingStyle.shell_always && !elide_outer_quotes && encountered_single_quote
			&& all_c_and_shell_quote_compat) return restyled(arg, QuotingStyle.c, flags, quote_these_too);
		if (quote_string && !elide_outer_quotes) out += quote_string;
		return out;
	}
}

// quotearg_n_style (n, locale_quoting_style, s) in the C locale.
export const quoteLocale = (s: Bytes): Bytes => quotearg(s, QuotingStyle.locale);
// quote (s): locale_quoting_style too.
export const quote = quoteLocale;
