// BusyBox 1.37.0, libbb/bb_strtonum.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// wasm32 sizes: ULONG_MAX != ULLONG_MAX, so bb_strtoul and bb_strtol are
// their own functions, and UINT_MAX == ULONG_MAX, so include/xatonum.h
// makes bb_strtou and bb_strtoi the long ones. bb_strtod (FLOAT_STRTOD
// users only) is not ported. END is the index of the first unparsed byte
// (*endp). The 64-bit values are BigInt, the 32-bit ones numbers.
import { errnoState } from '../runtime/module.ts';
import { EINVAL, ERANGE } from '../runtime/errno.ts';
import { strtoull, strtoll, strtoul, strtol } from '../runtime/strtol.ts';

const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);

// include/libbb.h bb_ascii_isalnum (): ASCII only, whatever the locale
export function bb_ascii_isalnum(a: number): boolean {
	if (((a - 48) & 0xff) <= 9) return true;
	return (((a | 0x20) - 97) & 0xff) <= 122 - 97;
}

const ULLONG_MAX = 0xffffffffffffffffn;

function ret_ERANGE(): bigint {
	errnoState.errno = ERANGE;
	return ULLONG_MAX;
}

function handle_errors(v: bigint, arg: string, end: number): bigint {
	const next_ch = at(arg, end);
	// errno is already ERANGE when strtoXXX overflowed
	if (next_ch) {
		// "1234abcg" or out of range
		if (bb_ascii_isalnum(next_ch) || errnoState.errno) return ret_ERANGE();
		// a good number with a suspicious terminator
		errnoState.errno = EINVAL;
	}
	return v;
}

export function bb_strtoull(arg: string, base: number): { value: bigint; end: number } {
	// strtoul ("  -4200000000") returns 94967296 with errno 0
	if (!bb_ascii_isalnum(at(arg, 0))) return { value: ret_ERANGE(), end: 0 };
	errnoState.errno = 0;
	const r = strtoull(arg, base);
	return { value: BigInt.asUintN(64, handle_errors(r.value, arg, r.end)), end: r.end };
}

export function bb_strtoll(arg: string, base: number): { value: bigint; end: number } {
	// "-" alone converts to 0 with errno 0 in strto[u]l[l]
	const first = at(arg, 0) !== 45 ? at(arg, 0) : at(arg, 1);
	if (!bb_ascii_isalnum(first)) return { value: BigInt.asIntN(64, ret_ERANGE()), end: 0 };
	errnoState.errno = 0;
	const r = strtoll(arg, base);
	return { value: BigInt.asIntN(64, handle_errors(BigInt.asUintN(64, r.value), arg, r.end)), end: r.end };
}

export function bb_strtoul(arg: string, base: number): { value: number; end: number } {
	if (!bb_ascii_isalnum(at(arg, 0))) return { value: Number(BigInt.asUintN(32, ret_ERANGE())), end: 0 };
	errnoState.errno = 0;
	const r = strtoul(arg, base);
	return { value: Number(BigInt.asUintN(32, handle_errors(BigInt(r.value), arg, r.end))), end: r.end };
}

export function bb_strtol(arg: string, base: number): { value: number; end: number } {
	const first = at(arg, 0) !== 45 ? at(arg, 0) : at(arg, 1);
	if (!bb_ascii_isalnum(first)) return { value: Number(BigInt.asIntN(32, ret_ERANGE())), end: 0 };
	errnoState.errno = 0;
	const r = strtol(arg, base);
	return { value: Number(BigInt.asIntN(32, handle_errors(BigInt.asUintN(64, BigInt(r.value)), arg, r.end))), end: r.end };
}

export const bb_strtou = bb_strtoul;
export const bb_strtoi = bb_strtol;
