// Pure coordinate-mapping, sub-pixel remainder, and acceleration-safe micro-packet helpers
// for 1:1 host-to-guest mouse synchronization across DOS and Windows guests in vibeDOS.

// Maximum per-packet delta in counts/mickeys that stays strictly below Windows 1.01/3.1/95/98/ME/NT4/2K/XP
// default ballistic acceleration and Enhance Pointer Precision thresholds, keeping 1 count = 1 guest pixel.
export const MAX_UNACCEL_MOUSE_STEP = 2;

// Fast safe 8-bit signed step for corner-homing to (0, 0) where the screen edge clamps overshoot.
export const HOMING_FAST_STEP = 32;

export interface DisplayRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface PaintedVideoRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export type CanvasObjectFit = 'contain' | 'fill';

export interface MappedGuestCoords {
	x: number;
	y: number;
	inside: boolean;
}

export interface MouseDeltaStep {
	dx: number;
	dy: number;
}

// Compute the actual painted video sub-rect inside a canvas bounding box,
// accounting for letterboxing (top/bottom bars) or pillarboxing (left/right bars)
// when object-fit: contain preserves aspect ratio.
export function computePaintedVideoRect(
	rect: DisplayRect,
	nativeWidth: number,
	nativeHeight: number,
	objectFit: CanvasObjectFit = 'contain',
): PaintedVideoRect {
	const rw = Math.max(0, rect.width);
	const rh = Math.max(0, rect.height);
	if (objectFit === 'fill' || rw <= 0 || rh <= 0 || nativeWidth <= 0 || nativeHeight <= 0) {
		return { left: rect.left, top: rect.top, width: rw, height: rh };
	}

	const srcAspect = nativeWidth / nativeHeight;
	const dstAspect = rw / rh;
	let width = rw;
	let height = rh;
	let left = rect.left;
	let top = rect.top;

	if (dstAspect > srcAspect) {
		// Pillarboxed: black bars on left and right
		width = rh * srcAspect;
		left = rect.left + (rw - width) / 2;
	} else if (dstAspect < srcAspect) {
		// Letterboxed: black bars on top and bottom
		height = rw / srcAspect;
		top = rect.top + (rh - height) / 2;
	}

	return { left, top, width, height };
}

// Map host pointer clientX/clientY against the painted video sub-rect into exact
// guest framebuffer pixel coordinates [0, nativeWidth - 1] x [0, nativeHeight - 1].
export function mapClientToGuestCoords(
	clientX: number,
	clientY: number,
	rect: DisplayRect,
	nativeWidth: number,
	nativeHeight: number,
	objectFit: CanvasObjectFit = 'contain',
): MappedGuestCoords {
	const w = Math.max(1, Math.trunc(nativeWidth));
	const h = Math.max(1, Math.trunc(nativeHeight));
	const painted = computePaintedVideoRect(rect, w, h, objectFit);
	if (painted.width <= 0 || painted.height <= 0) {
		return { x: 0, y: 0, inside: false };
	}

	const rawX = (clientX - painted.left) / painted.width;
	const rawY = (clientY - painted.top) / painted.height;
	const inside = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1;

	const nx = Math.max(0, Math.min(1, rawX));
	const ny = Math.max(0, Math.min(1, rawY));
	const x = Math.max(0, Math.min(w - 1, Math.floor(nx * w)));
	const y = Math.max(0, Math.min(h - 1, Math.floor(ny * h)));

	return { x, y, inside };
}

// Preserves fractional sub-pixel remainders across scaled pointer deltas so slow or
// non-integer scaled movements never accumulate drift.
export class SubpixelDeltaAccumulator {
	remX = 0;
	remY = 0;

	add(dx: number, dy: number): MouseDeltaStep {
		this.remX += dx;
		this.remY += dy;
		const ix = Math.trunc(this.remX);
		const iy = Math.trunc(this.remY);
		this.remX -= ix;
		this.remY -= iy;
		return { dx: ix, dy: iy };
	}

	reset(): void {
		this.remX = 0;
		this.remY = 0;
	}
}

// Split an arbitrary integer delta into sequential micro-steps each bounded to [-maxStep, +maxStep]
// so the sum equals the exact target displacement without overflow or ballistic acceleration.
export function splitMouseDelta(
	dx: number,
	dy: number,
	maxStep = MAX_UNACCEL_MOUSE_STEP,
): MouseDeltaStep[] {
	const limit = Math.max(1, Math.trunc(maxStep));
	let remX = Math.trunc(dx);
	let remY = Math.trunc(dy);
	if (remX === 0 && remY === 0) return [];

	const steps: MouseDeltaStep[] = [];
	while (remX !== 0 || remY !== 0) {
		const stepX = remX > limit ? limit : remX < -limit ? -limit : remX;
		const stepY = remY > limit ? limit : remY < -limit ? -limit : remY;
		steps.push({ dx: stepX, dy: stepY });
		remX -= stepX;
		remY -= stepY;
	}
	return steps;
}

// Build a corner-homing delta sequence that pins a relative guest cursor to (0, 0)
// and then walks to exact (targetX, targetY) using acceleration-safe micro-steps.
export function buildCornerHomingSteps(
	targetX: number,
	targetY: number,
	screenWidth: number,
	screenHeight: number,
	maxUnaccelStep = MAX_UNACCEL_MOUSE_STEP,
	homingFastStep = HOMING_FAST_STEP,
): { homeSteps: MouseDeltaStep[]; targetSteps: MouseDeltaStep[] } {
	const w = Math.max(1, Math.trunc(screenWidth));
	const h = Math.max(1, Math.trunc(screenHeight));
	const tx = Math.max(0, Math.min(w - 1, Math.round(targetX)));
	const ty = Math.max(0, Math.min(h - 1, Math.round(targetY)));

	const homeSteps = splitMouseDelta(-(w + 32), -(h + 32), homingFastStep);
	const targetSteps = splitMouseDelta(tx, ty, maxUnaccelStep);
	return { homeSteps, targetSteps };
}
