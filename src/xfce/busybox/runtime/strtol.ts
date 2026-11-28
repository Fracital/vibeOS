// musl src/stdlib/strtol.c with Emscripten's own strtox () (the
// __EMSCRIPTEN__ branch: no FILE, no lookup table, "0x" counts as a digit
// even without a hex digit after it), and atoi/atol (src/stdlib/atoi.c),
// as busybox.wasm has them (MIT). Values are BigInt for the 64-bit
// functions and numbers for the 32-bit ones (wasm32 long is 32 bits).
// END is the index of the first unparsed byte (*endptr).

import { errnoState } from './module.ts';
import { EINVAL, ERANGE } from './errno.ts';

const ULLONG_MAX = 0xffffffffffffffffn;
const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);
export const isspace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13);

function strtox(s: string, base: number, lim: bigint): { value: bigint; end: number } {
	let neg = 0n;
	let y = 0n;
	let i = 0;
	if (base > 36) {
		errnoState.errno = EINVAL;
		return { value: 0n, end: 0 };
	}
	while (at(s, i) && isspace(at(s, i))) i++;
	if (at(s, i) === 43 || at(s, i) === 45) {
		neg = at(s, i) === 45 ? ULLONG_MAX : 0n;
		i++;
	}
	let found = false;
	if ((base === 0 || base === 16) && at(s, i) === 48) {
		found = true;
		i++;
		if ((at(s, i) | 32) === 120) {
			i++;
			base = 16;
		} else if (base === 0) {
			base = 8;
		}
	} else if (base === 0) {
		base = 10;
	}
	let overflow = false;
	const b = BigInt(base);
	for (y = 0n; ; i++) {
		const c = at(s, i);
		let val;
		if (c >= 48 && c <= 57) val = c - 48;
		else if (c >= 97 && c <= 122) val = 10 + c - 97;
		else if (c >= 65 && c <= 90) val = 10 + c - 65;
		else break;
		if (val >= base) break;
		const v = BigInt(val);
		if (y > ULLONG_MAX / b || b * y > ULLONG_MAX - v) {
			overflow = true;
			continue;
		}
		found = true;
		y = y * b + v;
	}
	const end = found ? i : 0;
	if (overflow) {
		errnoState.errno = ERANGE;
		y = lim;
		if (lim & 1n) neg = 0n;
	}
	if (y >= lim) {
		if (!(lim & 1n) && !neg) {
			errnoState.errno = ERANGE;
			return { value: lim - 1n, end };
		} else if (y > lim) {
			errnoState.errno = ERANGE;
			return { value: lim, end };
		}
	}
	return { value: BigInt.asUintN(64, (y ^ neg) - neg), end };
}

export function strtoull(s: string, base: number): { value: bigint; end: number } {
	return strtox(s, base, ULLONG_MAX);
}

export function strtoll(s: string, base: number): { value: bigint; end: number } {
	const r = strtox(s, base, 0x8000000000000000n);
	return { value: BigInt.asIntN(64, r.value), end: r.end };
}

export function strtoul(s: string, base: number): { value: number; end: number } {
	const r = strtox(s, base, 0xffffffffn);
	return { value: Number(BigInt.asUintN(32, r.value)), end: r.end };
}

export function strtol(s: string, base: number): { value: number; end: number } {
	const r = strtox(s, base, 0x80000000n);
	return { value: Number(BigInt.asIntN(32, r.value)), end: r.end };
}

// musl atoi () and atol (): no errno, wrapping arithmetic
export function atoi(s: string): number {
	let i = 0, n = 0, neg = false;
	while (isspace(at(s, i))) i++;
	switch (at(s, i)) {
		case 45:
			neg = true;
		// fallthrough
		case 43:
			i++;
	}
	while (at(s, i) - 48 >>> 0 < 10) n = (10 * n - (at(s, i++) - 48)) | 0;
	return neg ? n : -n | 0;
}

export const atol = atoi;

export function atoll(s: string): bigint {
	let i = 0, n = 0n, neg = false;
	while (isspace(at(s, i))) i++;
	switch (at(s, i)) {
		case 45:
			neg = true;
		// fallthrough
		case 43:
			i++;
	}
	while (at(s, i) - 48 >>> 0 < 10) n = BigInt.asIntN(64, 10n * n - BigInt(at(s, i++) - 48));
	return neg ? n : BigInt.asIntN(64, -n);
}
