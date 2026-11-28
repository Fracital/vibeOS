// musl vfscanf.c, internal/intscan.c and internal/shgetc.c as busybox.wasm
// has them (MIT), over a C string (vsscanf.c: the string up to its NUL).
// Ported: store_int, vfscanf for the integer, %n, %s, %c and %[
// conversions, __intscan, __shlim, __shgetc, shunget. Excluded: the
// floating point conversions (__floatscan; they throw), %m allocation of
// wide strings and %l[ / %lc / %ls (no applet of the configuration uses
// them). Results go to OUT in argument order: numbers (BigInt for
// %ll and %j, else a JS number in the width of the C type), C strings.

import { errnoState } from './module.ts';
import { EINVAL, ERANGE } from './errno.ts';

const SIZE_hh = -2, SIZE_h = -1, SIZE_def = 0, SIZE_l = 1, SIZE_L = 2, SIZE_ll = 3;
const ULLONG_MAX = 0xffffffffffffffffn;

class Sh {
	s: string;
	pos = 0;
	base = 0;
	lim = 0;
	constructor(s: string) {
		const nul = s.indexOf('\0');
		this.s = nul < 0 ? s : s.slice(0, nul);
	}
	shlim(lim: number): void {
		this.lim = lim;
		this.base = this.pos;
	}
	cnt(): number {
		return this.pos - this.base;
	}
	getc(): number {
		if ((this.lim > 0 && this.cnt() >= this.lim) || this.lim < 0 || this.pos >= this.s.length) {
			this.lim = -1;
			return -1;
		}
		return this.s.charCodeAt(this.pos++) & 0xff;
	}
	unget(): void {
		if (this.lim >= 0) this.pos--;
	}
}

const isspace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13);
const isdigit = (c: number): boolean => c >= 48 && c <= 57;

// table[c+1]: digit value, 255 for none
const val = (c: number): number => {
	if (c >= 48 && c <= 57) return c - 48;
	if (c >= 65 && c <= 90) return c - 55;
	if (c >= 97 && c <= 122) return c - 87;
	return 255;
};

function intscan(f: Sh, base: number, pok: boolean, lim: bigint): bigint {
	let c, neg = 0n;
	if (base > 36 || base === 1) {
		errnoState.errno = EINVAL;
		return 0n;
	}
	while (isspace((c = f.getc())));
	if (c === 43 || c === 45) {
		neg = c === 45 ? ULLONG_MAX : 0n;
		c = f.getc();
	}
	if ((base === 0 || base === 16) && c === 48) {
		c = f.getc();
		if ((c | 32) === 120) {
			c = f.getc();
			if (val(c) >= 16) {
				f.unget();
				if (pok) f.unget();
				else f.shlim(0);
				return 0n;
			}
			base = 16;
		} else if (base === 0) {
			base = 8;
		}
	} else {
		if (base === 0) base = 10;
		if (val(c) >= base) {
			f.unget();
			f.shlim(0);
			errnoState.errno = EINVAL;
			return 0n;
		}
	}
	const b = BigInt(base);
	let y = 0n;
	let over = false;
	for (; val(c) < base; c = f.getc()) {
		const v = BigInt(val(c));
		if (!over && (y > ULLONG_MAX / b || b * y > ULLONG_MAX - v)) over = true;
		if (!over) y = y * b + v;
	}
	if (over) {
		errnoState.errno = ERANGE;
		y = lim;
		if (lim & 1n) neg = 0n;
	}
	f.unget();
	if (y >= lim) {
		if (!(lim & 1n) && !neg) {
			errnoState.errno = ERANGE;
			return lim - 1n;
		} else if (y > lim) {
			errnoState.errno = ERANGE;
			return lim;
		}
	}
	return BigInt.asUintN(64, (y ^ neg) - neg);
}

function stored(size: number, i: bigint, t: number): number | bigint {
	switch (size) {
		case SIZE_hh: return t === 0x64 || t === 0x69 ? Number(BigInt.asIntN(8, i)) : Number(BigInt.asUintN(8, i));
		case SIZE_h: return t === 0x64 || t === 0x69 ? Number(BigInt.asIntN(16, i)) : Number(BigInt.asUintN(16, i));
		case SIZE_ll: return t === 0x64 || t === 0x69 ? BigInt.asIntN(64, i) : BigInt.asUintN(64, i);
		default: return t === 0x64 || t === 0x69 || t === 0x6e ? Number(BigInt.asIntN(32, i)) : Number(BigInt.asUintN(32, i));
	}
}

export type ScanValue = number | bigint | string;

// vsscanf (): the match count (-1: input failure before any match) and
// the stored values in order (%* and %n stores excluded / included as C)
export function sscanf(str: string, fmt: string): { matches: number; out: ScanValue[] } {
	const f = new Sh(str);
	const out: ScanValue[] = [];
	let matches = 0;
	let pos = 0;
	const fc = (i: number) => (i < fmt.length ? fmt.charCodeAt(i) & 0xff : 0);
	let p = 0;
	let failed: 'input' | 'match' | null = null;
	scan: for (; fc(p); p++) {
		if (isspace(fc(p))) {
			while (isspace(fc(p + 1))) p++;
			f.shlim(0);
			while (isspace(f.getc()));
			f.unget();
			pos += f.cnt();
			continue;
		}
		if (fc(p) !== 37 || fc(p + 1) === 37) {
			f.shlim(0);
			let c;
			if (fc(p) === 37) {
				p++;
				while (isspace((c = f.getc())));
			} else {
				c = f.getc();
			}
			if (c !== fc(p)) {
				f.unget();
				failed = c < 0 ? 'input' : 'match';
				break;
			}
			pos += f.cnt();
			continue;
		}
		p++;
		let dest = true;
		if (fc(p) === 42) {
			dest = false;
			p++;
		} else if (isdigit(fc(p)) && fc(p + 1) === 36) {
			throw new Error('busybox-js: positional scanf arguments are not ported');
		}
		let width = 0;
		for (; isdigit(fc(p)); p++) width = 10 * width + fc(p) - 48;
		let alloc = false;
		if (fc(p) === 109) {
			alloc = dest;
			p++;
		}
		void alloc;
		let size = SIZE_def;
		switch (String.fromCharCode(fc(p++))) {
			case 'h':
				if (fc(p) === 104) {
					p++;
					size = SIZE_hh;
				} else size = SIZE_h;
				break;
			case 'l':
				if (fc(p) === 108) {
					p++;
					size = SIZE_ll;
				} else size = SIZE_l;
				break;
			case 'j':
				size = SIZE_ll;
				break;
			case 'z':
			case 't':
				size = SIZE_l;
				break;
			case 'L':
				size = SIZE_L;
				break;
			case 'd': case 'i': case 'o': case 'u': case 'x':
			case 'a': case 'e': case 'f': case 'g':
			case 'A': case 'E': case 'F': case 'G': case 'X':
			case 's': case 'c': case '[':
			case 'S': case 'C':
			case 'p': case 'n':
				p--;
				break;
			default:
				failed = 'input';
				break scan;
		}
		let t = fc(p);
		if ((t & 0x2f) === 3) throw new Error('busybox-js: wide scanf conversions are not ported');
		switch (t) {
			case 0x63:
				if (width < 1) width = 1;
			// fallthrough
			case 0x5b:
				break;
			case 0x6e:
				if (dest) out.push(stored(size, BigInt(pos), t));
				continue;
			default:
				f.shlim(0);
				while (isspace(f.getc()));
				f.unget();
				pos += f.cnt();
		}
		f.shlim(width);
		if (f.getc() < 0) {
			failed = 'input';
			break;
		}
		f.unget();
		switch (t) {
			case 0x73:
			case 0x63:
			case 0x5b: {
				const set = new Uint8Array(257);
				if (t === 0x63 || t === 0x73) {
					set.fill(1);
					set[0] = 0;
					if (t === 0x73) for (const c of [9, 10, 11, 12, 13, 32]) set[1 + c] = 0;
				} else {
					let invert = 0;
					if (fc(++p) === 94) {
						p++;
						invert = 1;
					}
					set.fill(invert);
					set[0] = 0;
					if (fc(p) === 45) {
						p++;
						set[1 + 45] = 1 - invert;
					} else if (fc(p) === 93) {
						p++;
						set[1 + 93] = 1 - invert;
					}
					for (; fc(p) !== 93; p++) {
						if (!fc(p)) {
							failed = 'input';
							break scan;
						}
						if (fc(p) === 45 && fc(p + 1) && fc(p + 1) !== 93)
							for (let c = fc(p++ - 1); c < fc(p); c++) set[1 + c] = 1 - invert;
						set[1 + fc(p)] = 1 - invert;
					}
				}
				let s = '';
				let c;
				while (set[(c = f.getc()) + 1]) s += String.fromCharCode(c);
				f.unget();
				if (!f.cnt()) {
					failed = 'match';
					break scan;
				}
				if (t === 0x63 && f.cnt() !== width) {
					failed = 'match';
					break scan;
				}
				if (dest) out.push(s);
				break;
			}
			case 0x70:
			case 0x58:
			case 0x78:
			case 0x6f:
			case 0x64:
			case 0x75:
			case 0x69: {
				const base = t === 0x6f ? 8 : t === 0x64 || t === 0x75 ? 10 : t === 0x69 ? 0 : 16;
				const x = intscan(f, base, false, ULLONG_MAX);
				if (!f.cnt()) {
					failed = 'match';
					break scan;
				}
				if (dest) out.push(stored(t === 0x70 ? SIZE_def : size, x, t === 0x58 ? 0x78 : t));
				break;
			}
			default:
				throw new Error('busybox-js: floating point scanf conversions are not ported');
		}
		pos += f.cnt();
		if (dest) matches++;
	}
	if (failed === 'input' && !matches) matches--;
	return { matches, out };
}
