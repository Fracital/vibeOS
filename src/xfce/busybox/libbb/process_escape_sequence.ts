// BusyBox 1.37.0, libbb/process_escape_sequence.c (GPL-2.0-or-later).
// Copyright (C) Manuel Novoa III <mjn3@codepoet.org>
// and Vladimir Oleynik <dzo@simtreas.ru>.
// Both functions ported (WANT_HEX_ESCAPES 1). C strings with an index for
// the pointer; past the end reads as NUL.

const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);

const charmap = [97, 98, 101, 102, 110, 114, 116, 118, 92, 0, 7, 8, 27, 12, 10, 13, 9, 11, 92, 92];

// the byte and the index after the sequence (*ptr)
export function bb_process_escape_sequence(s: string, ptr: number): { c: number; ptr: number } {
	let num_digits = 0, n = 0, base = 8;
	let q = ptr;
	if (at(s, q) === 120) {
		++q;
		base = 16;
		++num_digits;
	}
	do {
		let d = (at(s, q) - 48) >>> 0;
		if (d >= 10) {
			d = ((at(s, q) | 0x20) - 97) >>> 0;
			if ((d | 0) >= 0) d += 10;
		}
		if (d >= base) {
			if (base === 16) {
				--num_digits;
				if (num_digits === 0) return { c: 92, ptr };
			}
			break;
		}
		const r = n * base + d;
		if (r > 255) break;
		n = r;
		++q;
	} while (++num_digits < 3);
	if (num_digits === 0) {
		let p = 0;
		do {
			if (charmap[p] === at(s, q)) {
				q++;
				break;
			}
		} while (charmap[++p] !== 0);
		n = charmap[p + 10];
	}
	return { c: n & 0xff, ptr: q };
}

export function strcpy_and_process_escape_sequences(src: string): string {
	let dst = '';
	let i = 0;
	for (;;) {
		let c1 = at(src, i++);
		const c = c1;
		if (c1 === 92) {
			const r = bb_process_escape_sequence(src, i);
			c1 = r.c;
			i = r.ptr;
		}
		if (c === 0) return dst;
		dst += String.fromCharCode(c1);
	}
}
