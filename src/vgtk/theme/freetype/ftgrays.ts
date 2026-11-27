// FreeType 2.13.3 src/smooth/ftgrays.c (FT_INT64 branch).
// Keep the 8-bit internal pixel grid, reciprocal division, signed area and
// DDA curve stepping. JS maps replace the C arena's sorted cell lists;
// the C raster's band-splitting and allocator overflow recovery are not used.
import {ftOutlineDecompose, type FtOutlinePath, type FtVector} from './ftoutln.js';
import type {FtPoint} from './ttgload.js';

const ONE_PIXEL = 256;
const trunc = (v: number): number => v >> 8;
const fract = (v: number): number => v & 255;
const upscale = (v: number): number => v * 4;
type Cell = {cover: number; area: number};

// FT_UDIVPREP / FT_UDIV macros in ftgrays.c. C truncates signed division,
// then multiplies modulo 2^64 and shifts the unsigned result.
const reciprocal = (b: number): bigint => 0xffffffffn / BigInt(b);
const udiv = (a: number, r: bigint): number => Number(BigInt.asUintN(64, BigInt(a) * r) >> 32n);

class GrayWorker implements FtOutlinePath {
	private x = 0;
	private y = 0;
	private cell: Cell = {cover: 0, area: 0};
	private readonly rows: Map<number, Cell>[];

	constructor(private readonly width: number, private readonly height: number) {
		this.rows = Array.from({length: height}, () => new Map());
	}

	// gray_set_cell
	private setCell(ex: number, ey: number): void {
		if (ey < 0 || ey >= this.height || ex >= this.width) {
			this.cell = {cover: 0, area: 0};
			return;
		}
		ex = Math.max(ex, -1);
		const row = this.rows[ey];
		let cell = row.get(ex);
		if (!cell) { cell = {cover: 0, area: 0}; row.set(ex, cell); }
		this.cell = cell;
	}

	// FT_INTEGRATE
	private integrate(a: number, b: number): void {
		this.cell.cover = (this.cell.cover + a) | 0;
		this.cell.area = (this.cell.area + a * b) | 0;
	}

	// gray_render_line, FT_INT64 branch.
	private renderLine(toX: number, toY: number): void {
		let ey1 = trunc(this.y);
		const ey2 = trunc(toY);
		if ((ey1 >= this.height && ey2 >= this.height) || (ey1 < 0 && ey2 < 0)) {
			this.x = toX; this.y = toY;
			return;
		}
		let ex1 = trunc(this.x);
		const ex2 = trunc(toX);
		let fx1 = fract(this.x), fy1 = fract(this.y);
		let fx2: number, fy2: number;
		const dx = toX - this.x, dy = toY - this.y;
		if (ex1 === ex2 && ey1 === ey2) {
			// same cell
		} else if (dy === 0) {
			this.setCell(ex2, ey2);
			this.x = toX; this.y = toY;
			return;
		} else if (dx === 0) {
			if (dy > 0) do {
				this.integrate(ONE_PIXEL - fy1, fx1 * 2);
				fy1 = 0;
				this.setCell(ex1, ++ey1);
			} while (ey1 !== ey2);
			else do {
				this.integrate(-fy1, fx1 * 2);
				fy1 = ONE_PIXEL;
				this.setCell(ex1, --ey1);
			} while (ey1 !== ey2);
		} else {
			let prod = dx * fy1 - dy * fx1;
			const dxr = ex1 !== ex2 ? reciprocal(dx) : 0n;
			const dyr = ey1 !== ey2 ? reciprocal(dy) : 0n;
			do {
				if (prod - dx * ONE_PIXEL > 0 && prod <= 0) {
					fx2 = 0; fy2 = udiv(prod, dxr);
					prod -= dy * ONE_PIXEL;
					this.integrate(fy2 - fy1, fx1 + fx2);
					fx1 = ONE_PIXEL; fy1 = fy2; ex1--;
				} else if (prod - dx * ONE_PIXEL + dy * ONE_PIXEL > 0 && prod - dx * ONE_PIXEL <= 0) {
					prod -= dx * ONE_PIXEL;
					fx2 = udiv(-prod, dyr); fy2 = ONE_PIXEL;
					this.integrate(fy2 - fy1, fx1 + fx2);
					fx1 = fx2; fy1 = 0; ey1++;
				} else if (prod + dy * ONE_PIXEL >= 0 && prod - dx * ONE_PIXEL + dy * ONE_PIXEL <= 0) {
					prod += dy * ONE_PIXEL;
					fx2 = ONE_PIXEL; fy2 = udiv(prod, dxr);
					this.integrate(fy2 - fy1, fx1 + fx2);
					fx1 = 0; fy1 = fy2; ex1++;
				} else {
					fx2 = udiv(-prod, dyr); fy2 = 0;
					prod += dx * ONE_PIXEL;
					this.integrate(fy2 - fy1, fx1 + fx2);
					fx1 = fx2; fy1 = ONE_PIXEL; ey1--;
				}
				this.setCell(ex1, ey1);
			} while (ex1 !== ex2 || ey1 !== ey2);
		}
		fx2 = fract(toX); fy2 = fract(toY);
		this.integrate(fy2 - fy1, fx1 + fx2);
		this.x = toX; this.y = toY;
	}

	// gray_render_conic: 32 fractional bits, adaptive DDA subdivision count.
	conicTo(control: FtVector, to: FtVector): void {
		const p0x = this.x, p0y = this.y;
		const p1x = upscale(control.x), p1y = upscale(control.y);
		const p2x = upscale(to.x), p2y = upscale(to.y);
		if (this.outside([p0y, p1y, p2y])) { this.x = p2x; this.y = p2y; return; }
		const bx = p1x - p0x, by = p1y - p0y;
		const ax = p2x - p1x - bx, ay = p2y - p1y - by;
		let dx = Math.max(Math.abs(ax), Math.abs(ay));
		if (dx <= ONE_PIXEL / 4) { this.renderLine(p2x, p2y); return; }
		let shift = 16;
		do { dx >>= 2; shift--; } while (dx > ONE_PIXEL / 4);
		let count = 0x10000 >>> shift;
		let rx = BigInt(ax) << BigInt(shift * 2), ry = BigInt(ay) << BigInt(shift * 2);
		let qx = (BigInt(bx) << BigInt(shift + 17)) + rx;
		let qy = (BigInt(by) << BigInt(shift + 17)) + ry;
		rx *= 2n; ry *= 2n;
		let px = BigInt(p0x) << 32n, py = BigInt(p0y) << 32n;
		do {
			px += qx; py += qy; qx += rx; qy += ry;
			this.renderLine(Number(px >> 32n), Number(py >> 32n));
		} while (--count);
	}

	private outside(ys: readonly number[]): boolean {
		return ys.every(y => trunc(y) >= this.height) || ys.every(y => trunc(y) < 0);
	}

	// gray_split_cubic / gray_render_cubic: same reverse-point stack,
	// with recursion in place of the C array pointer.
	cubicTo(control1: FtVector, control2: FtVector, to: FtVector): void {
		const p0 = {x: this.x, y: this.y};
		const p1 = {x: upscale(control1.x), y: upscale(control1.y)};
		const p2 = {x: upscale(control2.x), y: upscale(control2.y)};
		const p3 = {x: upscale(to.x), y: upscale(to.y)};
		if (this.outside([p0.y, p1.y, p2.y, p3.y])) { this.x = p3.x; this.y = p3.y; return; }
		const split = (a: FtVector, b: FtVector, c: FtVector, d: FtVector, depth: number): void => {
			if (Math.abs(2 * d.x - 3 * c.x + a.x) <= 128 && Math.abs(2 * d.y - 3 * c.y + a.y) <= 128 &&
				Math.abs(d.x - 3 * b.x + 2 * a.x) <= 128 && Math.abs(d.y - 3 * b.y + 2 * a.y) <= 128) {
				this.renderLine(d.x, d.y);
				return;
			}
			if (depth >= 16) throw Error('Cubic subdivision overflow');
			const coord = (k: 'x' | 'y') => {
				const ab = a[k] + b[k], bc = b[k] + c[k], cd = c[k] + d[k];
				return [ab >> 1, (ab + bc) >> 2, (ab + 2 * bc + cd) >> 3, (bc + cd) >> 2, cd >> 1];
			};
			const xs = coord('x'), ys = coord('y');
			const p = xs.map((x, i) => ({x, y: ys[i]}));
			split(a, p[0], p[1], p[2], depth + 1);
			split(p[2], p[3], p[4], d, depth + 1);
		};
		split(p0, p1, p2, p3, 0);
	}

	moveTo(to: FtVector): void {
		this.x = upscale(to.x); this.y = upscale(to.y);
		this.setCell(trunc(this.x), trunc(this.y));
	}
	lineTo(to: FtVector): void { this.renderLine(upscale(to.x), upscale(to.y)); }

	// FT_FILL_RULE and gray_sweep, top-down output with positive pitch.
	sweep(evenOdd: boolean): Uint8Array {
		const out = new Uint8Array(this.width * this.height);
		const fill = evenOdd ? 0x100 : -0x80000000;
		const coverage = (area: number): number => {
			let c = area >> 9;
			if (c & fill) c = ~c;
			if (!evenOdd && c > 255) c = 255;
			return c & 255;
		};
		for (let y = 0; y < this.height; y++) {
			const offset = (this.height - y - 1) * this.width;
			let x = 0, cover = 0;
			for (const [cx, cell] of [...this.rows[y]].sort((a, b) => a[0] - b[0])) {
				if (cover && cx > x) out.fill(coverage(cover), offset + x, offset + cx);
				cover = (cover + cell.cover * 512) | 0;
				const area = (cover - cell.area) | 0;
				if (area && cx >= 0) out[offset + cx] = coverage(area);
				x = cx + 1;
			}
			if (cover) out.fill(coverage(cover), offset + x, offset + this.width);
		}
		return out;
	}
}

export function grayRaster(points: readonly FtPoint[], contours: readonly number[], width: number,
	height: number, evenOdd = false): Uint8Array {
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
		width < 0 || height < 0 || width > 32767 || height > 32767 || width * height > 0x1000000)
		throw Error('Gray raster dimensions out of range');
	// Bounds keep TPos and its intermediate line products exact.
	for (const p of points) if (!Number.isInteger(p.x) || !Number.isInteger(p.y) ||
		Math.abs(p.x) > 0x1fffff || Math.abs(p.y) > 0x1fffff) throw Error('Gray raster point out of range');
	if (!width || !height) return new Uint8Array();
	const worker = new GrayWorker(width, height);
	ftOutlineDecompose(points, contours, worker);
	return worker.sweep(evenOdd);
}
