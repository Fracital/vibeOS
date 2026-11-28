// GLib glib/gunicollate.c (2.86.0, the GLib of the wasm build), g_utf8_collate.
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// The guest runs musl under LANG=C.UTF-8. Both branches GLib can take there
// (wcscoll on UCS-4 or strcoll on UTF-8) compare the NFKC forms of the two
// strings, and musl's wcscoll and strcoll are wcscmp and strcmp, so the
// result is code point order of the normalized strings. A plain JS string
// comparison orders UTF-16 code units, which differs above U+FFFF.

function compareCodePoints(a: string, b: string): number {
	const left = [...a], right = [...b];
	const length = Math.min(left.length, right.length);
	for (let i = 0; i < length; i++) {
		const d = left[i].codePointAt(0)! - right[i].codePointAt(0)!;
		if (d) return d < 0 ? -1 : 1;
	}
	return left.length === right.length ? 0 : left.length < right.length ? -1 : 1;
}

// gunicollate.c g_utf8_collate
export function gUtf8Collate(str1: string, str2: string): number {
	return compareCodePoints(str1.normalize('NFKC'), str2.normalize('NFKC'));
}
