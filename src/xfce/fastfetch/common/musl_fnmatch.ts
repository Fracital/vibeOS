// fnmatch (3) of Emscripten's musl (src/regex/fnmatch.c) for FLAGS 0, the
// only flags fastfetch passes. fastfetch sets only LC_TIME, so LC_CTYPE is
// the C locale: MB_CUR_MAX is 1 and mbtowc turns a byte >= 0x80 into the
// code unit 0xdf80 + (byte - 0x80) (CODEUNIT), one character per byte.
import { cstr } from './libc';

const END = 0, UNMATCHABLE = -2, BRACKET = -3, QUESTION = -4, STAR = -5;
export const FNM_NOMATCH = 1;

const unit = (c: string): number => {
	const b = c.charCodeAt(0);
	return b < 0x80 ? b : 0xdf80 + (b - 0x80);
};
// [value, step]
function str_next(str: string, i: number, n: number): [number, number] {
	if (n <= 0 || i >= str.length) return [0, 0];
	return [unit(str[i]), 1];
}
function pat_next(pat: string, i: number, m: number): [number, number] {
	if (m <= 0 || i >= pat.length) return [END, 0];
	const at = (k: number): string | undefined => (i + k < pat.length ? pat[i + k] : undefined);
	if (at(0) === '\\' && at(1) !== undefined) return [unit(at(1)!), 2];
	if (at(0) === '[') {
		let k = 1;
		if (k < m) if (at(k) === '^' || at(k) === '!') k++;
		if (k < m) if (at(k) === ']') k++;
		for (; k < m && at(k) !== undefined && at(k) !== ']'; k++) {
			if (k + 1 < m && at(k + 1) !== undefined && at(k) === '[' && (at(k + 1) === ':' || at(k + 1) === '.' || at(k + 1) === '=')) {
				const z = at(k + 1);
				k += 2;
				if (k < m && at(k) !== undefined) k++;
				while (k < m && at(k) !== undefined && (at(k - 1) !== z || at(k) !== ']')) k++;
				if (k === m || at(k) === undefined) break;
			}
		}
		if (k === m || at(k) === undefined) return ['['.charCodeAt(0), 1];
		return [BRACKET, k + 1];
	}
	if (at(0) === '*') return [STAR, 1];
	if (at(0) === '?') return [QUESTION, 1];
	return [unit(at(0)!), 1];
}

// iswctype (k, wctype (name)) for the C locale classes; code units >= 0xdf80 are in none
function iswctype(k: number, name: string): boolean {
	if (k >= 0x80) return false;
	const c = String.fromCharCode(k);
	switch (name) {
		case 'alnum': return /[0-9A-Za-z]/.test(c);
		case 'alpha': return /[A-Za-z]/.test(c);
		case 'blank': return c === ' ' || c === '\t';
		case 'cntrl': return k < 0x20 || k === 0x7f;
		case 'digit': return /[0-9]/.test(c);
		case 'graph': return k > 0x20 && k < 0x7f;
		case 'lower': return /[a-z]/.test(c);
		case 'print': return k >= 0x20 && k < 0x7f;
		case 'punct': return k > 0x20 && k < 0x7f && !/[0-9A-Za-z]/.test(c);
		case 'space': return /[ \t\n\v\f\r]/.test(c);
		case 'upper': return /[A-Z]/.test(c);
		case 'xdigit': return /[0-9A-Fa-f]/.test(c);
		default: return false;
	}
}

function match_bracket(pat: string, i: number, k: number): boolean {
	const at = (j: number): string => pat[j] ?? '\0';
	let p = i + 1;
	let inv = false;
	if (at(p) === '^' || at(p) === '!') { inv = true; p++; }
	if (at(p) === ']') {
		if (k === 0x5d) return !inv;
		p++;
	} else if (at(p) === '-') {
		if (k === 0x2d) return !inv;
		p++;
	}
	let wc = unit(at(p - 1));
	for (; at(p) !== ']'; p++) {
		if (at(p) === '-' && at(p + 1) !== ']') {
			const wc2 = unit(at(p + 1));
			if (wc <= wc2) if (((k - wc) >>> 0) <= wc2 - wc) return !inv;
			continue;
		}
		if (at(p) === '[' && (at(p + 1) === ':' || at(p + 1) === '.' || at(p + 1) === '=')) {
			const p0 = p + 2;
			const z = at(p + 1);
			p += 3;
			while (at(p - 1) !== z || at(p) !== ']') p++;
			if (z === ':' && p - 1 - p0 < 16) {
				if (iswctype(k, pat.slice(p0, p - 1))) return !inv;
			}
			continue;
		}
		wc = unit(at(p));
		if (wc === k) return !inv;
	}
	return inv;
}

function fnmatch_internal(pat: string, str: string): number {
	let pi = 0, si = 0;
	let m = pat.length, n = str.length;
	let c: number, pinc: number, k: number, sinc: number;
	for (;;) {
		[c, pinc] = pat_next(pat, pi, m);
		if (c === UNMATCHABLE) return FNM_NOMATCH;
		if (c === STAR) { pi++; m--; break; }
		[k, sinc] = str_next(str, si, n);
		if (k <= 0) return c === END ? 0 : FNM_NOMATCH;
		si += sinc; n -= sinc;
		if (c === BRACKET) { if (!match_bracket(pat, pi, k)) return FNM_NOMATCH; }
		else if (c !== QUESTION && k !== c) return FNM_NOMATCH;
		pi += pinc; m -= pinc;
	}
	const endpat = pat.length;
	let ptail = pi, tailcnt = 0;
	for (let p = pi; p < endpat; p += pinc) {
		[c, pinc] = pat_next(pat, p, endpat - p);
		if (c === UNMATCHABLE) return FNM_NOMATCH;
		if (c === STAR) { tailcnt = 0; ptail = p + 1; }
		else tailcnt++;
	}
	let endstr = str.length;
	if (endstr - si < tailcnt) return FNM_NOMATCH;
	let s = endstr - tailcnt;
	const stail = s;
	let p = ptail;
	for (;;) {
		[c, pinc] = pat_next(pat, p, endpat - p);
		p += pinc;
		[k, sinc] = str_next(str, s, endstr - s);
		if (k <= 0) {
			if (c !== END) return FNM_NOMATCH;
			break;
		}
		s += sinc;
		if (c === BRACKET) { if (!match_bracket(pat, p - pinc, k)) return FNM_NOMATCH; }
		else if (c !== QUESTION && k !== c) return FNM_NOMATCH;
	}
	endstr = stail;
	const endpat2 = ptail;
	while (pi < endpat2) {
		p = pi;
		s = si;
		for (;;) {
			[c, pinc] = pat_next(pat, p, endpat2 - p);
			p += pinc;
			if (c === STAR) { pi = p; si = s; break; }
			[k, sinc] = str_next(str, s, endstr - s);
			if (!k) return FNM_NOMATCH;
			if (c === BRACKET) { if (!match_bracket(pat, p - pinc, k)) break; }
			else if (c !== QUESTION && k !== c) break;
			s += sinc;
		}
		if (c === STAR) continue;
		[k, sinc] = str_next(str, si, endstr - si);
		if (k > 0) si += sinc;
		else si++;
	}
	return 0;
}

// 0 on a match, FNM_NOMATCH otherwise
export function fnmatch(pattern: string, string: string, _flags: 0): number {
	return fnmatch_internal(cstr(pattern), cstr(string));
}
