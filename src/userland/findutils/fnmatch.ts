// glibc 2.41 posix/fnmatch_loop.c (the same code as gnulib fnmatch_loop.c in
// findutils-4.10.0), single-byte C locale, as GNU find calls it: flags 0 or
// FNM_CASEFOLD, no FNM_PERIOD, FNM_FILE_NAME, FNM_NOESCAPE or FNM_EXTMATCH.
// Copyright (C) 1991-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later (LGPL-2.1-or-later upstream); see COPYING in this directory.
import type { Bytes } from './system';

export const FNM_NOESCAPE = 1 << 1, FNM_CASEFOLD = 1 << 4;
export const FNM_NOMATCH = 1;

const lower = (c: number) => (c >= 0x41 && c <= 0x5a ? c + 32 : c);

// <ctype.h> classes of the C locale, by name, for [[:name:]].
const classes: Record<string, (c: number) => boolean> = {
	alnum: c => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a),
	alpha: c => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a),
	blank: c => c === 0x20 || c === 0x09,
	cntrl: c => c < 0x20 || c === 0x7f,
	digit: c => c >= 0x30 && c <= 0x39,
	graph: c => c > 0x20 && c < 0x7f,
	lower: c => c >= 0x61 && c <= 0x7a,
	print: c => c >= 0x20 && c < 0x7f,
	punct: c => c > 0x20 && c < 0x7f && !((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)),
	space: c => c === 0x20 || (c >= 0x09 && c <= 0x0d),
	upper: c => c >= 0x41 && c <= 0x5a,
	xdigit: c => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66),
};
// CHARCLASS_NAME_MAX from glibc's <bits/posix2_lim.h>.
const CHAR_CLASS_MAX_LENGTH = 2048;

// fnmatch(PATTERN, STRING, FLAGS): 0 on a match, FNM_NOMATCH otherwise.
// posixlyCorrect is getenv ("POSIXLY_CORRECT") != NULL: it turns off [^...].
export function fnmatch(pattern: Bytes, string: Bytes, flags: number, posixlyCorrect = false): number {
	return fct(pattern, 0, string, 0, flags, posixlyCorrect);
}

// FCT with the `ends' optimisation folded into plain recursion: each `*'
// tries every candidate position in turn, which accepts the same strings.
function fct(pat: Bytes, pi: number, str: Bytes, ni: number, flags: number, posix: boolean): number {
	const P = (i: number) => (i < pat.length ? pat.charCodeAt(i) : 0);
	const end = str.length;
	const FOLD = (c: number) => ((flags & FNM_CASEFOLD) ? lower(c) : c);
	let p = pi, n = ni;
	let c: number;
	while ((c = P(p++)) !== 0) {
		c = FOLD(c);
		switch (c) {
		case 0x3f: // '?'
			if (n === end) return FNM_NOMATCH;
			break;
		case 0x5c: // '\\'
			if (!(flags & FNM_NOESCAPE)) {
				c = P(p++);
				// Trailing \ loses.
				if (c === 0) return FNM_NOMATCH;
				c = FOLD(c);
			}
			if (n === end || FOLD(str.charCodeAt(n)) !== c) return FNM_NOMATCH;
			break;
		case 0x2a: { // '*'
			for (c = P(p++); c === 0x3f || c === 0x2a; c = P(p++)) {
				if (c === 0x3f) {
					// A ? needs to match one character.
					if (n === end) return FNM_NOMATCH;
					++n;
				}
			}
			// The wildcard(s) is/are the last element of the pattern.
			if (c === 0) return 0;
			// Find a position where the rest of the pattern matches.
			--p;
			if (c === 0x5b) { // '['
				for (; n < end; ++n)
					if (fct(pat, p, str, n, flags, posix) === 0) return 0;
			} else {
				let want = c;
				if (c === 0x5c && !(flags & FNM_NOESCAPE)) want = P(p + 1);
				want = FOLD(want);
				for (; n < end; ++n)
					if (FOLD(str.charCodeAt(n)) === want && fct(pat, p, str, n, flags, posix) === 0) return 0;
			}
			// If we come here no match is possible with the wildcard.
			return FNM_NOMATCH;
		}
		case 0x5b: { // '['
			const p_init = p;
			if (n === end) return FNM_NOMATCH;
			const not = P(p) === 0x21 || (!posix && P(p) === 0x5e);
			if (not) ++p;
			const fn = FOLD(str.charCodeAt(n));
			const sn = str.charCodeAt(n);
			c = P(p++);
			let matched = false;
			let literal = false;
			for (;;) {
				let cold: number;
				let normal = false;
				if (!(flags & FNM_NOESCAPE) && c === 0x5c) {
					if (P(p) === 0) return FNM_NOMATCH;
					c = FOLD(P(p));
					++p;
					normal = true;
				} else if (c === 0x5b && P(p) === 0x3a) { // [:
					let c1 = 0;
					const startp = p;
					let name = '';
					let isClass = true;
					for (;;) {
						if (c1 === CHAR_CLASS_MAX_LENGTH) return FNM_NOMATCH;
						c = P(++p);
						if (c === 0x3a && P(p + 1) === 0x5d) { p += 2; break; }
						if (c < 0x61 || c >= 0x7a) {
							// This cannot possibly be a character class name.
							p = startp;
							c = 0x5b;
							isClass = false;
							break;
						}
						name += String.fromCharCode(c);
						c1++;
					}
					if (isClass) {
						const test = Object.hasOwn(classes, name) ? classes[name] : null;
						// Invalid character class name.
						if (!test) return FNM_NOMATCH;
						if (test(sn)) { matched = true; break; }
						c = P(p++);
						if (c === 0x5d) break;
						continue;
					}
					normal = true;
				} else if (c === 0x5b && P(p) === 0x3d) { // [=
					const startp = p;
					c = P(++p);
					if (c === 0) {
						p = startp; c = 0x5b; normal = true;
					} else {
						const s = c;
						c = P(++p);
						if (c !== 0x3d || P(p + 1) !== 0x5d) {
							p = startp; c = 0x5b; normal = true;
						} else {
							p += 2;
							if (sn === s) { matched = true; break; }
							c = P(p++);
							if (c === 0x5d) break;
							continue;
						}
					}
				} else if (c === 0) {
					// [ unterminated, treat as normal character.
					literal = true;
					break;
				}
				let is_range = false;
				if (!normal && c === 0x5b && P(p) === 0x2e) { // [.
					const startp = p;
					let c1 = 0;
					for (;;) {
						c = P(++p);
						if (c === 0x2e && P(p + 1) === 0x5d) { p += 2; break; }
						if (c === 0) return FNM_NOMATCH;
						++c1;
					}
					is_range = P(p) === 0x2d && P(p + 1) !== 0;
					// The C locale names no collating elements: only the
					// character itself is a valid name.
					if (c1 !== 1) return FNM_NOMATCH;
					if (!is_range && sn === P(startp + 1)) { matched = true; break; }
					cold = P(startp + 1);
					c = P(p++);
				} else {
					if (!normal) c = FOLD(c);
					// normal_bracket:
					is_range = P(p) === 0x2d && P(p + 1) !== 0 && P(p + 1) !== 0x5d;
					if (!is_range && c === fn) { matched = true; break; }
					cold = c;
					c = P(p++);
				}
				if (c === 0x2d && P(p) !== 0x5d) {
					// A range: the C locale's collation sequence is the byte value.
					let cend = P(p++);
					if (cend === 0x5b && P(p) === 0x2e) {
						const startp = p;
						let c1 = 0;
						for (;;) {
							c = P(++p);
							if (c === 0x2e && P(p + 1) === 0x5d) { p += 2; break; }
							if (c === 0) return FNM_NOMATCH;
							++c1;
						}
						if (c1 !== 1) return FNM_NOMATCH;
						cend = P(startp + 1);
					} else {
						if (!(flags & FNM_NOESCAPE) && cend === 0x5c) cend = P(p++);
						if (cend === 0) return FNM_NOMATCH;
						cend = FOLD(cend);
					}
					if (cold <= fn && cold <= cend && fn <= cend) { matched = true; break; }
					c = P(p++);
				}
				if (c === 0x5d) break;
			}
			if (literal) {
				p = p_init;
				if (n === end || 0x5b !== FOLD(str.charCodeAt(n))) return FNM_NOMATCH;
				break;
			}
			if (!matched) {
				if (!not) return FNM_NOMATCH;
				break;
			}
			// matched: skip the rest of the [...] that already matched.
			while ((c = P(p++)) !== 0x5d) {
				// [... (unterminated) loses.
				if (c === 0) return FNM_NOMATCH;
				if (!(flags & FNM_NOESCAPE) && c === 0x5c) {
					if (P(p) === 0) return FNM_NOMATCH;
					++p;
				} else if (c === 0x5b && P(p) === 0x3a) {
					let c1 = 0;
					const startp = p;
					for (;;) {
						c = P(++p);
						if (++c1 === CHAR_CLASS_MAX_LENGTH) return FNM_NOMATCH;
						if (P(p) === 0x3a && P(p + 1) === 0x5d) break;
						if (c < 0x61 || c >= 0x7a) { p = startp - 2; break; }
					}
					p += 2;
				} else if (c === 0x5b && P(p) === 0x3d) {
					c = P(++p);
					if (c === 0) return FNM_NOMATCH;
					c = P(++p);
					if (c !== 0x3d || P(p + 1) !== 0x5d) return FNM_NOMATCH;
					p += 2;
				} else if (c === 0x5b && P(p) === 0x2e) {
					for (;;) {
						c = P(++p);
						if (c === 0) return FNM_NOMATCH;
						if (c === 0x2e && P(p + 1) === 0x5d) break;
					}
					p += 2;
				}
			}
			if (not) return FNM_NOMATCH;
			break;
		}
		default:
			if (n === end || c !== FOLD(str.charCodeAt(n))) return FNM_NOMATCH;
		}
		++n;
	}
	return n === end ? 0 : FNM_NOMATCH;
}
