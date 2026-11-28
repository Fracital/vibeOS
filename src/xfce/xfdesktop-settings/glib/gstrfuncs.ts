// GLib 2.86.0 glib/gstrfuncs.c g_strescape with no exceptions. Input and
// output are byte strings (one Latin-1 char per byte).
// Copyright (C) 1995-1997 Peter Mattis, Spencer Kimball and Josh MacDonald.
// SPDX-License-Identifier: LGPL-2.1-or-later.

// g_strescape
export function g_strescape(source: string): string {
	let dest = '';
	for (const c of source) {
		const p = c.charCodeAt(0);
		if (p === 0) break;
		switch (c) {
			case '\b': dest += '\\b'; break;
			case '\f': dest += '\\f'; break;
			case '\n': dest += '\\n'; break;
			case '\r': dest += '\\r'; break;
			case '\t': dest += '\\t'; break;
			case '\v': dest += '\\v'; break;
			case '\\': dest += '\\\\'; break;
			case '"': dest += '\\"'; break;
			default:
				if (p < 0x20 || p >= 0o177) dest += '\\' + ((p >> 6) & 7) + ((p >> 3) & 7) + (p & 7);
				else dest += c;
		}
	}
	return dest;
}

// Latin-1 byte strings to and from the bytes of a file.
export const bytesToLatin1 = (bytes: Uint8Array): string => {
	let text = '';
	for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return text;
};
export const latin1ToBytes = (text: string): Uint8Array => Uint8Array.from(text, c => c.charCodeAt(0) & 0xff);
// UTF-8 strings (paths from the port's tables) to byte strings and back.
export const utf8ToLatin1 = (text: string): string => bytesToLatin1(new TextEncoder().encode(text));
export const latin1ToUtf8 = (text: string): string => new TextDecoder().decode(latin1ToBytes(text));
