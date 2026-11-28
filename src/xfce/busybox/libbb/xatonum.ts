// BusyBox 1.37.0, libbb/xatonum.c and libbb/xatonum_template.c
// (GPL-2.0-or-later), Copyright (C) 2006 Denys Vlasenko.
// On wasm32 long and int are 32 bits (ULONG_MAX != ULLONG_MAX,
// UINT_MAX == ULONG_MAX): the template is instantiated for long long and
// long, and include/xatonum.h maps the int functions onto the long ones.
// Ported: xstrtou_range_sfx, xstrto_range_sfx and their wrappers for both
// widths, xatoi_positive, xatou16, bkm_suffixes, cwbkMG_suffixes,
// kmg_i_suffixes. Values: numbers for the 32-bit functions, BigInt for
// the 64-bit ones.

import { strtoul, strtoull, isspace } from '../runtime/strtol.ts';
import { errnoState } from '../runtime/module.ts';
import { bb_error_msg_and_die } from './verror_msg.ts';

export interface SuffixMult {
	suffix: string;
	mult: number;
}

const sfx = (list: [string, number][]): SuffixMult[] => list.map(([suffix, mult]) => ({ suffix, mult }));
export const bkm_suffixes = sfx([['b', 512], ['k', 1024], ['m', 1024 * 1024]]);
export const cwbkMG_suffixes = sfx([['c', 1], ['w', 2], ['b', 512], ['kB', 1000], ['kD', 1000], ['k', 1024], ['KB', 1000],
	['KD', 1000], ['K', 1024], ['MB', 1000000], ['MD', 1000000], ['M', 1024 * 1024], ['GB', 1000000000],
	['GD', 1000000000], ['G', 1024 * 1024 * 1024]]);
export const kmg_i_suffixes = sfx([['KiB', 1024], ['kiB', 1024], ['K', 1024], ['k', 1024], ['MiB', 1048576],
	['miB', 1048576], ['M', 1048576], ['m', 1048576], ['GiB', 1073741824], ['giB', 1073741824], ['G', 1073741824],
	['g', 1073741824], ['KB', 1000], ['MB', 1000000], ['GB', 1000000000]]);

const cstr = (s: string): string => {
	const n = s.indexOf('\0');
	return n < 0 ? s : s.slice(0, n);
};

// the template for an unsigned type of BITS bits
function xstrtouGeneric(numstr: string, base: number, lower: bigint, upper: bigint, suffixes: SuffixMult[] | null, bits: 32 | 64): bigint {
	const max = bits === 32 ? 0xffffffffn : 0xffffffffffffffffn;
	const c0 = numstr.length ? numstr.charCodeAt(0) & 0xff : 0;
	inval: {
		if (c0 === 45 || c0 === 43 || isspace(c0)) break inval;
		const old_errno = errnoState.errno;
		errnoState.errno = 0;
		let r: bigint, e: number;
		if (bits === 32) {
			const x = strtoul(numstr, base);
			r = BigInt(x.value);
			e = x.end;
		} else {
			const x = strtoull(numstr, base);
			r = x.value;
			e = x.end;
		}
		if (errnoState.errno || e === 0) break inval;
		errnoState.errno = old_errno;
		const rest = cstr(numstr.slice(e));
		range: {
			chk: {
				if (suffixes) {
					for (const s of suffixes) {
						if (s.suffix === rest) {
							if (max / BigInt(s.mult) < r) break range;
							r *= BigInt(s.mult);
							break chk;
						}
					}
				}
				if (rest.length) break inval;
			}
			if (r >= lower && r <= upper) return r;
		}
		return bb_error_msg_and_die('number %s is not in %llu..%llu range', numstr, lower, upper);
	}
	return bb_error_msg_and_die("invalid number '%s'", numstr);
}

function xstrtoGeneric(numstr: string, base: number, lower: bigint, upper: bigint, suffixes: SuffixMult[] | null, bits: 32 | 64): bigint {
	let u = bits === 32 ? 0x7fffffffn : 0x7fffffffffffffffn;
	let p = numstr;
	if (p[0] === '+' || p[0] === '-') {
		p = p.slice(1);
		if (numstr[0] === '-') ++u;
	}
	let r = xstrtouGeneric(p, base, 0n, u, suffixes, bits);
	if (numstr[0] === '-') r = -r;
	if (r < lower || r > upper) bb_error_msg_and_die('number %s is not in %lld..%lld range', numstr, lower, upper);
	return r;
}

// unsigned long (32 bits) and unsigned int
export const xstrtoul_range_sfx = (s: string, b: number, l: number, u: number, x: SuffixMult[] | null): number =>
	Number(xstrtouGeneric(s, b, BigInt(l), BigInt(u), x, 32));
export const xstrtoul_range = (s: string, b: number, l: number, u: number): number => xstrtoul_range_sfx(s, b, l, u, null);
export const xstrtoul_sfx = (s: string, b: number, x: SuffixMult[] | null): number => xstrtoul_range_sfx(s, b, 0, 0xffffffff, x);
export const xstrtoul = (s: string, b: number): number => xstrtoul_range_sfx(s, b, 0, 0xffffffff, null);
export const xatoul_range_sfx = (s: string, l: number, u: number, x: SuffixMult[] | null): number => xstrtoul_range_sfx(s, 10, l, u, x);
export const xatoul_range = (s: string, l: number, u: number): number => xstrtoul_range_sfx(s, 10, l, u, null);
export const xatoul_sfx = (s: string, x: SuffixMult[] | null): number => xstrtoul_range_sfx(s, 10, 0, 0xffffffff, x);
export const xatoul = (s: string): number => xatoul_sfx(s, null);
export const xstrtou_range_sfx = xstrtoul_range_sfx;
export const xstrtou_range = xstrtoul_range;
export const xstrtou = xstrtoul;
export const xatou_range_sfx = xatoul_range_sfx;
export const xatou_range = xatoul_range;
export const xatou_sfx = xatoul_sfx;
export const xatou = xatoul;

// long (32 bits) and int
export const xstrtol_range_sfx = (s: string, b: number, l: number, u: number, x: SuffixMult[] | null): number =>
	Number(xstrtoGeneric(s, b, BigInt(l), BigInt(u), x, 32));
export const xstrtol_range = (s: string, b: number, l: number, u: number): number => xstrtol_range_sfx(s, b, l, u, null);
export const xstrtol = (s: string, b: number): number => xstrtol_range_sfx(s, b, -0x80000000, 0x7fffffff, null);
export const xatol_range_sfx = (s: string, l: number, u: number, x: SuffixMult[] | null): number => xstrtol_range_sfx(s, 10, l, u, x);
export const xatol_range = (s: string, l: number, u: number): number => xstrtol_range_sfx(s, 10, l, u, null);
export const xatol_sfx = (s: string, x: SuffixMult[] | null): number => xstrtol_range_sfx(s, 10, -0x80000000, 0x7fffffff, x);
export const xatol = (s: string): number => xatol_sfx(s, null);
export const xatoi_range = xatol_range;
export const xatoi_sfx = xatol_sfx;
export const xatoi = xatol;
export const xstrtoi_range = xstrtol_range;

// unsigned long long and long long
export const xstrtoull_range_sfx = (s: string, b: number, l: bigint, u: bigint, x: SuffixMult[] | null): bigint => xstrtouGeneric(s, b, l, u, x, 64);
export const xstrtoull = (s: string, b: number): bigint => xstrtouGeneric(s, b, 0n, 0xffffffffffffffffn, null, 64);
export const xatoull_range_sfx = (s: string, l: bigint, u: bigint, x: SuffixMult[] | null): bigint => xstrtouGeneric(s, 10, l, u, x, 64);
export const xatoull_sfx = (s: string, x: SuffixMult[] | null): bigint => xstrtouGeneric(s, 10, 0n, 0xffffffffffffffffn, x, 64);
export const xatoull = (s: string): bigint => xatoull_sfx(s, null);
export const xstrtoll_range_sfx = (s: string, b: number, l: bigint, u: bigint, x: SuffixMult[] | null): bigint => xstrtoGeneric(s, b, l, u, x, 64);
export const xatoll_range_sfx = (s: string, l: bigint, u: bigint, x: SuffixMult[] | null): bigint => xstrtoGeneric(s, 10, l, u, x, 64);
export const xatoll_sfx = (s: string, x: SuffixMult[] | null): bigint => xstrtoGeneric(s, 10, -0x8000000000000000n, 0x7fffffffffffffffn, x, 64);
export const xatoll = (s: string): bigint => xatoll_sfx(s, null);

export function xatoi_positive(numstr: string): number {
	return xatou_range(numstr, 0, 0x7fffffff);
}

export function xatou16(numstr: string): number {
	return xatou_range(numstr, 0, 0xffff);
}
