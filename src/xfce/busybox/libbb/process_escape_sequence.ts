// BusyBox 1.37.0, libbb/process_escape_sequence.c (GPL-2.0-or-later).
// Copyright (C) Manuel Novoa III <mjn3@codepoet.org>
// and Vladimir Oleynik <dzo@simtreas.ru>.
// Both functions ported, including the C pointer advancement on invalid
// escape sequences and octal/hex overflow.

export function bbProcessEscapeSequence(src: Uint8Array, ptr: number): { value: number; ptr: number } {
	let q = ptr;
	let numDigits = 0;
	let n = 0;
	let base = 8;

	if (src[q] === 120) {
		q++;
		base = 16;
		numDigits++;
	}

	do {
		let d = ((src[q] ?? 0) - 48) >>> 0;
		if (d >= 10) {
			d = (((src[q] ?? 0) | 0x20) - 97) >>> 0;
			if ((d | 0) >= 0) d += 10;
		}
		if (d >= base) {
			if (base === 16) {
				numDigits--;
				if (numDigits === 0) return { value: 92, ptr };
			}
			break;
		}

		const r = n * base + d;
		if (r > 255) break;
		n = r;
		q++;
	} while (++numDigits < 3);

	if (numDigits === 0) {
		const charmap = [97, 98, 101, 102, 110, 114, 116, 118, 92, 0,
			7, 8, 27, 12, 10, 13, 9, 11, 92, 92];
		let p = 0;
		do {
			if (charmap[p] === (src[q] ?? 0)) {
				q++;
				break;
			}
		} while (charmap[++p] !== 0);
		n = charmap[p + charmap.length / 2];
	}

	return { value: n, ptr: q };
}

export function strcpyAndProcessEscapeSequences(src: Uint8Array): Uint8Array {
	const dst = new Uint8Array(src.length + 1);
	let from = 0;
	let to = 0;
	while (true) {
		const c = src[from++] ?? 0;
		let c1 = c;
		if (c1 === 92) {
			const result = bbProcessEscapeSequence(src, from);
			c1 = result.value;
			from = result.ptr;
		}
		dst[to] = c1;
		if (c === 0) return dst.subarray(0, to + 1);
		to++;
	}
}
