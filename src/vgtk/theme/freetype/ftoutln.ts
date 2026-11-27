// FreeType 2.13.3 src/base/ftoutln.c: FT_Outline_Decompose,
// FT_Outline_Get_CBox. Input points in 26.6 (or unscaled font units).
import type {FtPoint} from './ttgload.js';

export interface FtVector { x: number; y: number }
export interface FtOutlinePath {
	moveTo(to: FtVector): void;
	lineTo(to: FtVector): void;
	conicTo(control: FtVector, to: FtVector): void;
	cubicTo(control1: FtVector, control2: FtVector, to: FtVector): void;
}

const middle = (a: FtVector, b: FtVector): FtVector => ({
	x: Math.trunc((a.x + b.x) / 2), y: Math.trunc((a.y + b.y) / 2),
});

export function ftOutlineDecompose(points: readonly FtPoint[], contours: readonly number[], path: FtOutlinePath): void {
	let last = -1;
	for (const end of contours) {
		const first = last + 1;
		last = end;
		if (last < first || last >= points.length) throw Error('Invalid outline contour');
		let limit = last, point = first;
		let start: FtVector = points[first], control: FtVector = start;
		const lastPoint = points[last], tag = points[first].tag & 3;
		if (tag === 2) throw Error('Invalid cubic contour start');
		if (tag === 0) {
			if ((lastPoint.tag & 3) === 1) { start = lastPoint; limit--; }
			else start = middle(start, lastPoint);
			point--;
		}
		path.moveTo(start);
		let closed = false;
		while (point < limit) {
			const current = points[++point];
			switch (current.tag & 3) {
			case 1:
				path.lineTo(current);
				break;
			case 0:
				control = current;
				for (;;) {
					if (point >= limit) {
						path.conicTo(control, start);
						closed = true;
						break;
					}
					const next = points[++point];
					if ((next.tag & 3) === 1) {
						path.conicTo(control, next);
						break;
					}
					if ((next.tag & 3) !== 0) throw Error('Invalid conic outline');
					path.conicTo(control, middle(control, next));
					control = next;
				}
				break;
			case 2: {
				const second = points[++point];
				if (!second || point > limit || (second.tag & 3) !== 2) throw Error('Invalid cubic outline');
				if (++point <= limit) path.cubicTo(current, second, points[point]);
				else { path.cubicTo(current, second, start); closed = true; }
				break;
			}
			default: throw Error('Invalid curve tag');
			}
			if (closed) break;
		}
		if (!closed) path.lineTo(start);
	}
	if (last !== points.length - 1) throw Error('Unreferenced outline points');
}

export function ftOutlineGetCBox(points: readonly FtVector[]): {xMin: number; yMin: number; xMax: number; yMax: number} {
	if (!points.length) return {xMin: 0, yMin: 0, xMax: 0, yMax: 0};
	let {x: xMin, y: yMin} = points[0], xMax = xMin, yMax = yMin;
	for (const {x, y} of points) {
		if (x < xMin) xMin = x;
		if (x > xMax) xMax = x;
		if (y < yMin) yMin = y;
		if (y > yMax) yMax = y;
	}
	return {xMin, yMin, xMax, yMax};
}
