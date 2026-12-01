// musl src/string/strcmp.c, strncmp.c, strverscmp.c and strchrnul.c
// (MIT) on C strings (one char per byte; the end of the JS string or the
// first NUL is the terminator). strcoll () is strcmp () in the C locale,
// which BusyBox never leaves (LOCALE_SUPPORT is off).

const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);
const isdigit = (c: number): boolean => c - 48 >>> 0 < 10;

export function strcmp(l: string, r: string): number {
	let i = 0;
	for (; at(l, i) === at(r, i) && at(l, i); i++);
	return at(l, i) - at(r, i);
}

export const strcoll = strcmp;

export function strncmp(l: string, r: string, n: number): number {
	if (!n--) return 0;
	let i = 0;
	for (; at(l, i) && at(r, i) && n && at(l, i) === at(r, i); i++, n--);
	return at(l, i) - at(r, i);
}

export function strverscmp(l: string, r: string): number {
	let i = 0, dp = 0, j;
	let z = 1;
	for (; at(l, i) === at(r, i); i++) {
		const c = at(l, i);
		if (!c) return 0;
		if (!isdigit(c)) {
			dp = i + 1;
			z = 1;
		} else if (c !== 48) z = 0;
	}
	if (at(l, dp) - 49 >>> 0 < 9 && at(r, dp) - 49 >>> 0 < 9) {
		for (j = i; isdigit(at(l, j)); j++) if (!isdigit(at(r, j))) return 1;
		if (isdigit(at(r, j))) return -1;
	} else if (z && dp < i && (isdigit(at(l, i)) || isdigit(at(r, i)))) {
		return ((at(l, i) - 48) & 0xff) - ((at(r, i) - 48) & 0xff);
	}
	return at(l, i) - at(r, i);
}

// strchrnul (): the tail from the first C, or the empty tail
export function strchrnul(s: string, c: string): string {
	const nul = s.indexOf('\0');
	if (nul >= 0) s = s.slice(0, nul);
	const i = s.indexOf(c);
	return i < 0 ? '' : s.slice(i);
}
