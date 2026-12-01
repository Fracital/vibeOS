// qsort (3) of Emscripten's musl (src/stdlib/qsort.c, smoothsort) over a JS
// array, element indices in place of byte pointers. It is not stable: the
// order it leaves equal elements in is part of what fastfetch prints, so a
// call that C makes through ffListSort / qsort goes through this function.
// size_t is 32 bits on wasm32.

const ntz = (x: number): number => 31 - Math.clz32((x & -x) >>> 0);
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
const AR_LEN = 16 * 4;
const AR_MASK = AR_LEN - 1;

export function qsort<T>(a: T[], cmp: (x: T, y: T) => number): void {
	// cycle: a[ar[0]] <- a[ar[1]] <- ... <- a[ar[n-1]] <- old a[ar[0]]
	const cycle = (ar: number[], n: number): void => {
		if (n < 2) return;
		const tmp = a[ar[0]];
		for (let i = 0; i < n - 1; i++) a[ar[i]] = a[ar[i + 1]];
		a[ar[n - 1]] = tmp;
	};
	const sift = (head: number, pshift: number, lp: number[]): void => {
		const ar: number[] = [head];
		let i = 1;
		while (pshift > 1) {
			const rt = head - 1;
			const lf = head - 1 - lp[pshift - 2];
			if (cmp(a[ar[0]], a[lf]) >= 0 && cmp(a[ar[0]], a[rt]) >= 0) break;
			if (cmp(a[lf], a[rt]) >= 0) { ar[i++ & AR_MASK] = lf; head = lf; pshift -= 1; }
			else { ar[i++ & AR_MASK] = rt; head = rt; pshift -= 2; }
		}
		cycle(ar, i & AR_MASK);
	};
	const trinkle = (head: number, pp: number[], pshift: number, trusty: boolean, lp: number[]): void => {
		const p = [pp[0], pp[1]];
		const ar: number[] = [head];
		let i = 1;
		while (p[0] !== 1 || p[1] !== 0) {
			const stepson = head - lp[pshift];
			if (cmp(a[stepson], a[ar[0]]) <= 0) break;
			if (!trusty && pshift > 1) {
				const rt = head - 1;
				const lf = head - 1 - lp[pshift - 2];
				if (cmp(a[rt], a[stepson]) >= 0 || cmp(a[lf], a[stepson]) >= 0) break;
			}
			ar[i++ & AR_MASK] = stepson;
			head = stepson;
			const trail = pntz(p);
			shr(p, trail);
			pshift += trail;
			trusty = false;
		}
		if (!trusty) {
			cycle(ar, i & AR_MASK);
			sift(head, pshift, lp);
		}
	};

	const size = a.length;
	if (!size) return;
	let head = 0;
	const high = size - 1;
	const lp: number[] = [1, 1];
	for (let i = 2; (lp[i] = lp[i - 2] + lp[i - 1] + 1) < size; i++);
	const p = [1, 0];
	let pshift = 1;
	while (head < high) {
		if ((p[0] & 3) === 3) {
			sift(head, pshift, lp);
			shr(p, 2);
			pshift += 2;
		} else {
			if (lp[pshift - 1] >= high - head) trinkle(head, p, pshift, false, lp);
			else sift(head, pshift, lp);
			if (pshift === 1) { shl(p, 1); pshift = 0; }
			else { shl(p, pshift - 1); pshift = 1; }
		}
		p[0] = (p[0] | 1) >>> 0;
		head++;
	}
	trinkle(head, p, pshift, false, lp);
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
			trinkle(head - lp[pshift] - 1, p, pshift + 1, true, lp);
			shl(p, 1);
			p[0] = (p[0] | 1) >>> 0;
			trinkle(head - 1, p, pshift, true, lp);
		}
		head--;
	}
}
