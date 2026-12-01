// BusyBox 1.37.0 libbb/read_key.c (GPL-2.0-only).
// Copyright (C) 2008 Rob Landley and Denys Vlasenko.
// Non-cursor-report path for lineedit. The source adapter owns poll/read,
// errno, and the PTY; this function must never consume more than one byte
// at a time, since pasted commands may hand stdin to a child after Enter.

export const KEYCODE = {
	up: -2, down: -3, right: -4, left: -5, home: -6, end: -7,
	insert: -8, delete: -9, pageup: -10, pagedown: -11,
	ctrlRight: -68, ctrlLeft: -69, altRight: -36, altLeft: -37,
	altBackspace: -44, altD: -45,
} as const;
const EAGAIN = 11;
const EINTR = 4;
export type ReadByte = {byte: number} | {errno: number} | {eof: true};
// A timeout >= -1 polls before the read. -2 means read without polling.
// Continuation reads use a 50 ms timeout as in read_key.c.
export type KeySource = (timeout: number) => Promise<ReadByte>;
const sequences: [string, number][] = [
	['\x7f', KEYCODE.altBackspace], ['\b', KEYCODE.altBackspace],
	['d', KEYCODE.altD], ['f', KEYCODE.altRight], ['b', KEYCODE.altLeft],
	['OA', KEYCODE.up], ['OB', KEYCODE.down], ['OC', KEYCODE.right],
	['OD', KEYCODE.left], ['OH', KEYCODE.home], ['OF', KEYCODE.end],
	['[A', KEYCODE.up], ['[B', KEYCODE.down], ['[C', KEYCODE.right],
	['[D', KEYCODE.left], ['[H', KEYCODE.home], ['[F', KEYCODE.end],
	['[1~', KEYCODE.home], ['[2~', KEYCODE.insert], ['[3~', KEYCODE.delete],
	['[4~', KEYCODE.end], ['[5~', KEYCODE.pageup], ['[6~', KEYCODE.pagedown],
	['[7~', KEYCODE.home], ['[8~', KEYCODE.end],
	['[1;5C', KEYCODE.ctrlRight], ['[1;5D', KEYCODE.ctrlLeft],
	['[1;3C', KEYCODE.altRight], ['[1;3D', KEYCODE.altLeft],
];

export class ReadKeyBuffer {
	readonly bytes: number[] = [];
	ungets(str: Uint8Array): void {
		for (const c of str.subarray(0, 15 - this.bytes.length)) this.bytes.push(c);
	}
	async readKey(read: KeySource, timeout: number): Promise<{key: number; errno: number}> {
		const result = (key: number, errno = 0) => ({key, errno});
		const continuation = async () => {
			let r: ReadByte;
			do { r = await read(50); } while ('errno' in r && r.errno === EINTR);
			return r;
		};
		for (;;) {
			if (!this.bytes.length) {
				const r = await read(timeout);
				if (!('byte' in r)) return result(-1, 'errno' in r ? r.errno : 0);
				this.bytes.push(r.byte);
			}
			const c = this.bytes.shift()!;
			if (c !== 27) return result(c);
			let timedOut = false;
			for (const [seq, key] of sequences) {
				let matched = true;
				for (let i = 0; i < seq.length; i++) {
					if (this.bytes.length <= i) {
						const r = await continuation();
						if (!('byte' in r)) {
							if ('errno' in r && r.errno === EAGAIN) { timedOut = true; break; }
							this.bytes.length = 0;
							return result(-1, 'errno' in r ? r.errno : 0);
						}
						this.bytes.push(r.byte);
					}
					if (this.bytes[i] !== seq.charCodeAt(i)) { matched = false; break; }
				}
				if (timedOut) break;
				if (matched) { this.bytes.length = 0; return result(key); }
			}
			while (!timedOut && this.bytes.length < 15) {
				const r = await continuation();
				if (!('byte' in r)) {
					if ('errno' in r && r.errno === EAGAIN) break;
					this.bytes.length = 0;
					return result(-1, 'errno' in r ? r.errno : 0);
				}
				this.bytes.push(r.byte);
			}
			if (this.bytes.length <= 1) return result(27);
			this.bytes.length = 0;
		}
	}
	async safeReadKey(read: KeySource, timeout: number): Promise<{key: number; errno: number}> {
		let r;
		do { r = await this.readKey(read, timeout); } while (r.errno === EINTR);
		return r;
	}
}

// read_key (), safe_read_key () and read_key_ungets () of read_key.c as
// blocking calls on a descriptor, with the cursor position report that
// FEATURE_VI_ASK_TERMINAL enables (vi needs both). BUFFER is the C
// char[KEYCODE_BUFFER_SIZE]: buffer[0] counts the saved bytes after it.
// The result is the C int64_t: the key in the low 32 bits, the packed
// row and column of a KEYCODE_CURSOR_POS in the high 32 bits.
import { poll as rk_poll, setErrno as rk_setErrno, errno as rk_errno, read as rk_read } from '../runtime/libc.ts';
import { EAGAIN as RK_EAGAIN, EINTR as RK_EINTR } from '../runtime/errno.ts';
import { POLLIN as RK_POLLIN } from '../runtime/syscalls.ts';
import { safe_poll as rk_safe_poll } from './safe_poll.ts';
import { safe_read as rk_safe_read } from './read.ts';
import { strtoul as rk_strtoul } from '../runtime/strtol.ts';
import { strOf as rk_strOf } from '../runtime/cstr.ts';

export const KEYCODE_CURSOR_POS = -0x100, KEYCODE_BUFFER_SIZE = 16;

// esccmds[]: each sequence, and its keycode
const rk_esccmds: [number[], number][] = sequences.map(([s, k]) => [Array.from(s, (ch) => ch.charCodeAt(0)), k]);

export function read_key(fd: number, buffer: Uint8Array, timeout: number): bigint {
	const pfd = [{ fd, events: RK_POLLIN, revents: 0 }];
	// buffer[0] is the C buffer[-1]: b(i) is the C buffer[i]
	const B = 1;
	for (;;) {
		rk_setErrno(0);
		let n = buffer[0];
		if (n === 0) {
			// TIMEOUT = -1 is useful if fd can be in non-blocking mode
			if (timeout >= -1) {
				n = rk_poll(pfd, timeout);
				if (n < 0 && rk_errno() === RK_EINTR) return BigInt(n);
				if (n === 0) {
					rk_setErrno(RK_EAGAIN);
					return -1n;
				}
			}
			// one byte only: reading more would eat pasted input meant for
			// the next reader
			n = rk_read(fd, buffer.subarray(B, B + 1), 1);
			if (n <= 0) return -1n;
		}
		{
			const c = buffer[B];
			n--;
			if (n) buffer.copyWithin(B, B + 1, B + 1 + n);
			// only ESC starts ESC sequences
			if (c !== 27) {
				buffer[0] = n;
				return BigInt(c);
			}
		}
		let got_all = false;
		// known ESC sequences, shortest first
		for (const [seq, key] of rk_esccmds) {
			let i = 0;
			let matched = false;
			for (;;) {
				if (n <= i) {
					// escape sequences come in as a unit: no more data in
					// 50 ms means nothing later in the table can match
					if (rk_safe_poll(pfd, 50) === 0) {
						got_all = true;
						break;
					}
					rk_setErrno(0);
					if (rk_safe_read(fd, buffer.subarray(B + n, B + n + 1), 1) <= 0) {
						// EAGAIN: fd is O_NONBLOCK and poll lied
						if (rk_errno() !== RK_EAGAIN) {
							buffer[0] = 0;
							return -1n;
						}
						got_all = true;
						break;
					}
					n++;
				}
				if (buffer[B + i] !== seq[i]) break;
				if (i === seq.length - 1) {
					matched = true;
					break;
				}
				i++;
			}
			if (matched) {
				buffer[0] = 0;
				return BigInt(key);
			}
			if (got_all) break;
		}
		if (!got_all) {
			// no matching sequence: read on until the input pauses
			while (n < KEYCODE_BUFFER_SIZE - 1) {
				if (rk_safe_poll(pfd, 50) === 0) break;
				rk_setErrno(0);
				if (rk_safe_read(fd, buffer.subarray(B + n, B + n + 1), 1) <= 0) {
					if (rk_errno() !== RK_EAGAIN) {
						buffer[0] = 0;
						return -1n;
					}
					break;
				}
				n++;
				// "ESC [ NNN ; NNN R"
				if (n >= 5 && buffer[B] === 0x5b && buffer[B + n - 1] === 0x52 && buffer[B + 1] - 48 >>> 0 < 10) {
					const s = rk_strOf(buffer, B, B + n);
					const r1 = rk_strtoul(s.slice(1), 10);
					let end = 1 + r1.end;
					if (s[end] !== ';' || !(s.charCodeAt(end + 1) - 48 >>> 0 < 10)) continue;
					const r2 = rk_strtoul(s.slice(end + 1), 10);
					end = end + 1 + r2.end;
					if (s[end] !== 'R') continue;
					let row = r1.value >>> 0, col = r2.value >>> 0;
					if (row < 1 || col < 1 || (row | col) >>> 0 > 0x7fff) continue;
					buffer[0] = 0;
					// "1 <row15bits> <col16bits>" in the high word
					row = (row | (0xffffffff << 15)) >>> 0;
					col = (col | (row << 16)) >>> 0;
					return (BigInt(col) << 32n) | BigInt(KEYCODE_CURSOR_POS >>> 0);
				}
			}
		}
		if (n <= 1) {
			// Alt-x comes as ESC x: report ESC, x stays for the next call
			buffer[0] = n;
			return 27n;
		}
		// an unknown sequence is dropped, not read as ESC and garbage
		buffer[0] = 0;
	}
}

export function safe_read_key(fd: number, buffer: Uint8Array, timeout: number): bigint {
	let r;
	do r = read_key(fd, buffer, timeout);
	while (rk_errno() === RK_EINTR);
	return r;
}

export function read_key_ungets(buffer: Uint8Array, str: Uint8Array, len: number): void {
	const cur_len = buffer[0];
	if (len > KEYCODE_BUFFER_SIZE - 1 - cur_len) len = KEYCODE_BUFFER_SIZE - 1 - cur_len;
	buffer.set(str.subarray(0, len), 1 + cur_len);
	buffer[0] += len;
}
