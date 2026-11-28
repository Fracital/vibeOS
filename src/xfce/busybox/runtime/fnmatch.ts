// musl src/regex/fnmatch.c ("Sea of Stars", Rich Felker, April 2012; MIT)
// as busybox.wasm has it. All functions ported in order: str_next,
// pat_next, casefold, match_bracket, fnmatch_internal, fnmatch. BusyBox
// never calls setlocale (), so mbtowc () runs in musl's C locale: a byte
// >= 0x80 is one character, CODEUNIT (0xdf00 | byte), and towupper,
// towlower and iswctype () see the ASCII classes only. Pointers are
// indices into C strings; past the end reads as NUL.

export const FNM_PATHNAME = 0x1, FNM_NOESCAPE = 0x2, FNM_PERIOD = 0x4, FNM_LEADING_DIR = 0x8, FNM_CASEFOLD = 0x10;
export const FNM_NOMATCH = 1;

const END = 0, UNMATCHABLE = -2, BRACKET = -3, QUESTION = -4, STAR = -5;
const at = (s: string, i: number): number => (i >= 0 && i < s.length ? s.charCodeAt(i) & 0xff : 0);
const unit = (b: number): number => (b < 0x80 ? b : 0xdf00 | b);

function str_next(s: string, i: number, n: number, step: { v: number }): number {
	if (!n) {
		step.v = 0;
		return 0;
	}
	step.v = 1;
	return unit(at(s, i));
}

function pat_next(pat: string, i: number, m: number, step: { v: number }, flags: number): number {
	let esc = 0;
	if (!m || !at(pat, i)) {
		step.v = 0;
		return END;
	}
	step.v = 1;
	if (at(pat, i) === 92 && at(pat, i + 1) && !(flags & FNM_NOESCAPE)) {
		step.v = 2;
		i++;
		esc = 1;
	} else if (at(pat, i) === 91) {
		let k = 1;
		if (k < m) if (at(pat, i + k) === 94 || at(pat, i + k) === 33) k++;
		if (k < m) if (at(pat, i + k) === 93) k++;
		for (; k < m && at(pat, i + k) && at(pat, i + k) !== 93; k++) {
			if (k + 1 < m && at(pat, i + k + 1) && at(pat, i + k) === 91 &&
				(at(pat, i + k + 1) === 58 || at(pat, i + k + 1) === 46 || at(pat, i + k + 1) === 61)) {
				const z = at(pat, i + k + 1);
				k += 2;
				if (k < m && at(pat, i + k)) k++;
				while (k < m && at(pat, i + k) && (at(pat, i + k - 1) !== z || at(pat, i + k) !== 93)) k++;
				if (k === m || !at(pat, i + k)) break;
			}
		}
		if (k === m || !at(pat, i + k)) {
			step.v = 1;
			return 91;
		}
		step.v = k + 1;
		return BRACKET;
	} else if (at(pat, i) === 42) {
		return STAR;
	} else if (at(pat, i) === 63) {
		return QUESTION;
	}
	if (at(pat, i) >= 128) {
		step.v = 1 + esc;
		return unit(at(pat, i));
	}
	return at(pat, i);
}

const isupper = (c: number) => c >= 65 && c <= 90;
const islower = (c: number) => c >= 97 && c <= 122;

function casefold(k: number): number {
	const c = islower(k) ? k - 32 : k;
	return c === k ? (isupper(k) ? k + 32 : k) : c;
}

// iswctype (k, wctype (name)) in the C locale
function classMatch(name: string, c: number): boolean {
	const digit = c >= 48 && c <= 57, upper = isupper(c), lower = islower(c);
	const alpha = upper || lower;
	switch (name) {
		case 'alnum': return alpha || digit;
		case 'alpha': return alpha;
		case 'blank': return c === 32 || c === 9;
		case 'cntrl': return c < 32 || c === 127;
		case 'digit': return digit;
		case 'graph': return c > 32 && c < 127;
		case 'lower': return lower;
		case 'print': return c >= 32 && c < 127;
		case 'punct': return c > 32 && c < 127 && !alpha && !digit;
		case 'space': return c === 32 || (c >= 9 && c <= 13);
		case 'upper': return upper;
		case 'xdigit': return digit || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
		default: return false;
	}
}

function match_bracket(s: string, p: number, k: number, kfold: number): boolean {
	let inv = false;
	p++;
	if (at(s, p) === 94 || at(s, p) === 33) {
		inv = true;
		p++;
	}
	if (at(s, p) === 93) {
		if (k === 93) return !inv;
		p++;
	} else if (at(s, p) === 45) {
		if (k === 45) return !inv;
		p++;
	}
	let wc = at(s, p - 1);
	for (; at(s, p) !== 93; p++) {
		if (at(s, p) === 45 && at(s, p + 1) !== 93) {
			const wc2 = unit(at(s, p + 1));
			if (wc <= wc2)
				if ((k - wc) >>> 0 <= wc2 - wc || (kfold - wc) >>> 0 <= wc2 - wc) return !inv;
			continue;
		}
		if (at(s, p) === 91 && (at(s, p + 1) === 58 || at(s, p + 1) === 46 || at(s, p + 1) === 61)) {
			const p0 = p + 2;
			const z = at(s, p + 1);
			p += 3;
			while (at(s, p - 1) !== z || at(s, p) !== 93) p++;
			if (z === 58 && p - 1 - p0 < 16) {
				const name = s.slice(p0, p - 1);
				if (classMatch(name, k) || classMatch(name, kfold)) return !inv;
			}
			continue;
		}
		wc = unit(at(s, p));
		if (wc === k || wc === kfold) return !inv;
	}
	return inv;
}

// M and N: -1 for "up to the NUL"
function fnmatch_internal(pat: string, pi: number, m: number, str: string, si: number, n: number, flags: number): number {
	const step = { v: 0 }, sstep = { v: 0 };
	let c, k, kfold;
	let tailcnt = 0;
	if (m < 0) m = Infinity;
	if (n < 0) n = Infinity;
	if (flags & FNM_PERIOD) {
		if (at(str, si) === 46 && at(pat, pi) !== 46) return FNM_NOMATCH;
	}
	for (;;) {
		switch ((c = pat_next(pat, pi, m, step, flags))) {
			case UNMATCHABLE:
				return FNM_NOMATCH;
			case STAR:
				pi++;
				m--;
				break;
			default:
				k = str_next(str, si, n === Infinity ? (at(str, si) ? 1 : 0) : (n && at(str, si) ? n : 0), sstep);
				if (k <= 0) return c === END ? 0 : FNM_NOMATCH;
				si += sstep.v;
				n -= sstep.v;
				kfold = flags & FNM_CASEFOLD ? casefold(k) : k;
				if (c === BRACKET) {
					if (!match_bracket(pat, pi, k, kfold)) return FNM_NOMATCH;
				} else if (c !== QUESTION && k !== c && kfold !== c) {
					return FNM_NOMATCH;
				}
				pi += step.v;
				m -= step.v;
				continue;
		}
		break;
	}
	// strnlen (pat, m)
	let plen = 0;
	while (plen < m && at(pat, pi + plen)) plen++;
	m = plen;
	const endpat0 = pi + m;
	let ptail = pi;
	for (let p = pi; p < endpat0; p += step.v) {
		switch (pat_next(pat, p, endpat0 - p, step, flags)) {
			case UNMATCHABLE:
				return FNM_NOMATCH;
			case STAR:
				tailcnt = 0;
				ptail = p + 1;
				break;
			default:
				tailcnt++;
				break;
		}
	}
	let slen = 0;
	while (slen < n && at(str, si + slen)) slen++;
	n = slen;
	let endstr = si + n;
	if (n < tailcnt) return FNM_NOMATCH;
	let s;
	for (s = endstr; s > si && tailcnt; tailcnt--) s--;
	if (tailcnt) return FNM_NOMATCH;
	const stail = s;
	let p = ptail;
	let endpat = endpat0;
	for (;;) {
		c = pat_next(pat, p, endpat - p, step, flags);
		p += step.v;
		if ((k = str_next(str, s, endstr - s, sstep)) <= 0) {
			if (c !== END) return FNM_NOMATCH;
			break;
		}
		s += sstep.v;
		kfold = flags & FNM_CASEFOLD ? casefold(k) : k;
		if (c === BRACKET) {
			if (!match_bracket(pat, p - step.v, k, kfold)) return FNM_NOMATCH;
		} else if (c !== QUESTION && k !== c && kfold !== c) {
			return FNM_NOMATCH;
		}
	}
	endstr = stail;
	endpat = ptail;
	while (pi < endpat) {
		p = pi;
		s = si;
		for (;;) {
			c = pat_next(pat, p, endpat - p, step, flags);
			p += step.v;
			if (c === STAR) {
				pi = p;
				si = s;
				break;
			}
			k = str_next(str, s, endstr - s, sstep);
			if (!k) return FNM_NOMATCH;
			kfold = flags & FNM_CASEFOLD ? casefold(k) : k;
			if (c === BRACKET) {
				if (!match_bracket(pat, p - step.v, k, kfold)) break;
			} else if (c !== QUESTION && k !== c && kfold !== c) {
				break;
			}
			s += sstep.v;
		}
		if (c === STAR) continue;
		k = str_next(str, si, endstr - si, sstep);
		if (k > 0) si += sstep.v;
		else si++;
	}
	return 0;
}

export function fnmatch(pat: string, str: string, flags: number): number {
	let s, p;
	const inc = { v: 0 };
	let c;
	let pi = 0, si = 0;
	if (flags & FNM_PATHNAME) {
		for (;;) {
			for (s = si; at(str, s) && at(str, s) !== 47; s++);
			for (p = pi; (c = pat_next(pat, p, -1 >>> 0, inc, flags)) !== END && c !== 47; p += inc.v);
			if (c !== at(str, s) && (!at(str, s) || !(flags & FNM_LEADING_DIR))) return FNM_NOMATCH;
			if (fnmatch_internal(pat, pi, p - pi, str, si, s - si, flags)) return FNM_NOMATCH;
			if (!c) return 0;
			si = s + 1;
			pi = p + inc.v;
		}
	} else if (flags & FNM_LEADING_DIR) {
		for (s = si; at(str, s); s++) {
			if (at(str, s) !== 47) continue;
			if (!fnmatch_internal(pat, pi, -1, str, si, s - si, flags)) return 0;
		}
	}
	return fnmatch_internal(pat, pi, -1, str, si, -1, flags);
}
