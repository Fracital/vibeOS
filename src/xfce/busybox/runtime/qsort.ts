// musl src/stdlib/qsort.c and qsort_nr.c as Emscripten builds them (MIT,
// Copyright (C) 2011 by Lynn Ochs, smoothsort): not a stable sort, so
// elements that compare equal end up in musl's order, which this keeps.
// wasm32: size_t has 32 bits. BASE is sorted in place; the element width
// is one array slot.

type Cmp<T> = (a: T, b: T) => number;

const ntz = (x: number): number => 31 - Math.clz32(x & -x);

function pntz(p: number[]): number {
	if (p[0] !== 1) return ntz((p[0] - 1) >>> 0);
	if (p[1]) return 32 + ntz(p[1]);
	return 0;
}

function shl(p: number[], n: number): void {
	if (n >= 32) {
		n -= 32;
		p[1] = p[0];
		p[0] = 0;
		if (!n) return;
	}
	p[1] = ((p[1] << n) | (p[0] >>> (32 - n))) >>> 0;
	p[0] = (p[0] << n) >>> 0;
}

function shr(p: number[], n: number): void {
	if (n >= 32) {
		n -= 32;
		p[0] = p[1];
		p[1] = 0;
		if (!n) return;
	}
	p[0] = ((p[0] >>> n) | (p[1] << (32 - n))) >>> 0;
	p[1] = p[1] >>> n;
}

const AR_MASK = 63;

function sift<T>(base: T[], head: number, cmp: Cmp<T>, pshift: number, lp: number[]): void {
	const ar: number[] = [head];
	let i = 1;
	while (pshift > 1) {
		const rt = head - 1;
		const lf = head - 1 - lp[pshift - 2];
		if (cmp(base[ar[0]], base[lf]) >= 0 && cmp(base[ar[0]], base[rt]) >= 0) break;
		if (cmp(base[lf], base[rt]) >= 0) {
			ar[i++ & AR_MASK] = lf;
			head = lf;
			pshift -= 1;
		} else {
			ar[i++ & AR_MASK] = rt;
			head = rt;
			pshift -= 2;
		}
	}
	// cycle () stores the saved value through ar[n], the tmp slot
	cycleTmp(base, ar, i & AR_MASK);
}

function cycleTmp<T>(base: T[], ar: number[], n: number): void {
	if (n < 2) return;
	const tmp = base[ar[0]];
	for (let i = 0; i < n - 1; i++) base[ar[i]] = base[ar[i + 1]];
	base[ar[n - 1]] = tmp;
}

function trinkle<T>(base: T[], head: number, cmp: Cmp<T>, pp: number[], pshift: number, trusty: boolean, lp: number[]): void {
	const p = [pp[0], pp[1]];
	const ar: number[] = [head];
	let i = 1;
	while (p[0] !== 1 || p[1] !== 0) {
		const stepson = head - lp[pshift];
		if (cmp(base[stepson], base[ar[0]]) <= 0) break;
		if (!trusty && pshift > 1) {
			const rt = head - 1;
			const lf = head - 1 - lp[pshift - 2];
			if (cmp(base[rt], base[stepson]) >= 0 || cmp(base[lf], base[stepson]) >= 0) break;
		}
		ar[i++ & AR_MASK] = stepson;
		head = stepson;
		const trail = pntz(p);
		shr(p, trail);
		pshift += trail;
		trusty = false;
	}
	if (!trusty) {
		cycleTmp(base, ar, i & AR_MASK);
		sift(base, head, cmp, pshift, lp);
	}
}

export function qsort<T>(base: T[], nel: number, cmp: Cmp<T>): void {
	const size = nel;
	if (!size) return;
	let head = 0;
	const high = size - 1;
	const p = [1, 0];
	let pshift = 1;
	const lp: number[] = [1, 1];
	for (let i = 2; (lp[i] = lp[i - 2] + lp[i - 1] + 1) < size; i++);
	while (head < high) {
		if ((p[0] & 3) === 3) {
			sift(base, head, cmp, pshift, lp);
			shr(p, 2);
			pshift += 2;
		} else {
			if (lp[pshift - 1] >= high - head) trinkle(base, head, cmp, p, pshift, false, lp);
			else sift(base, head, cmp, pshift, lp);
			if (pshift === 1) {
				shl(p, 1);
				pshift = 0;
			} else {
				shl(p, pshift - 1);
				pshift = 1;
			}
		}
		p[0] = (p[0] | 1) >>> 0;
		head++;
	}
	trinkle(base, head, cmp, p, pshift, false, lp);
	while (pshift !== 1 || p[0] !== 1 || p[1] !== 0) {
		if (pshift <= 1) {
			const trail = pntz(p);
			shr(p, trail);
			pshift += trail;
		} else {
			shl(p, 2);
			pshift -= 2;
			p[0] = (p[0] ^ 7) >>> 0;
			shr(p, 1);
			trinkle(base, head - lp[pshift] - 1, cmp, p, pshift + 1, true, lp);
			shl(p, 1);
			p[0] = (p[0] | 1) >>> 0;
			trinkle(base, head - 1, cmp, p, pshift, true, lp);
		}
		head--;
	}
}
