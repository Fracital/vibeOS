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
