// C strings of the port: binary strings, one char per byte (0 to 255), so
// every byte BusyBox handles passes through unchanged. At the file system
// boundary they convert the way the busybox.wasm glue converts them:
// UTF8ToString () of the bytes on the way in, stringToUTF8 () on the way
// out (emscripten-fs.js has both).

import { UTF8ArrayToString, stringToUTF8Array, lengthBytesUTF8 } from './emscripten-fs.js';

export function bytesOf(s: string): Uint8Array {
	const b = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
	return b;
}

export function strOf(b: Uint8Array, start = 0, end = b.length): string {
	let s = '';
	for (let i = start; i < end; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(end, i + 8192)) as unknown as number[]);
	return s;
}

// UTF8ToString () of a C string (up to its first NUL)
export function jsOf(s: string): string {
	const nul = s.indexOf('\0');
	return UTF8ArrayToString(bytesOf(nul < 0 ? s : s.slice(0, nul)), 0);
}

// stringToUTF8 () of a JS string, as a C string
export function cOf(js: string): string {
	const n = lengthBytesUTF8(js);
	const b = new Uint8Array(n + 1);
	const len = stringToUTF8Array(js, b, 0, n + 1);
	return strOf(b, 0, len);
}

const enc = new TextEncoder();

// a JS string (ASCII and the like, from this runtime) as a C string
export function cFromText(text: string): string {
	return strOf(enc.encode(text));
}
