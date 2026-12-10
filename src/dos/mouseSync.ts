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

// Windows Control Panel pointer speed slider (1..20) sensitivity factors (10 = 1.0x linear).
export const WINDOWS_POINTER_SPEED_FACTORS: readonly number[] = [
	0.03125, // 1
	0.0625,  // 2
	0.125,   // 3
	0.25,    // 4
	0.375,   // 5
	0.5,     // 6
	0.625,   // 7
	0.75,    // 8
	0.875,   // 9
	1.0,     // 10 (default)
	1.25,    // 11
	1.5,     // 12
	1.75,    // 13
	2.0,     // 14
	2.25,    // 15
	2.5,     // 16
	2.75,    // 17
	3.0,     // 18
	3.25,    // 19
	3.5,     // 20
];

export interface PointerAccelerationSettings {
	// Windows Control Panel pointer speed slider: 1..20 (default 10 = 1.0x).
	pointerSpeed: number;
	// Windows "Enhance Pointer Precision" ballistic curve.
	enhancePointerPrecision: boolean;
	// Windows Control Panel MouseSpeed (0 = off, 1 = threshold1 2x, 2 = threshold1 2x + threshold2 4x).
	mouseSpeed?: number;
	// Windows MouseThreshold1 in counts per report (default 6).
	threshold1?: number;
	// Windows MouseThreshold2 in counts per report (default 10).
	threshold2?: number;
}

export const DEFAULT_POINTER_ACCELERATION: Readonly<PointerAccelerationSettings> = {
	pointerSpeed: 10,
	enhancePointerPrecision: false,
	mouseSpeed: 1,
	threshold1: 6,
	threshold2: 10,
};

export function getPointerSpeedMultiplier(pointerSpeed: number): number {
	const idx = Math.max(1, Math.min(20, Math.round(pointerSpeed || 10))) - 1;
	return WINDOWS_POINTER_SPEED_FACTORS[idx];
}

// Apply Windows-style pointer speed and optional Enhance Pointer Precision ballistic acceleration
// directly on the host so the emulated guest CPU never throttles pointer responsiveness.
export function applyPointerAcceleration(
	dx: number,
	dy: number,
	settings: Partial<PointerAccelerationSettings> = DEFAULT_POINTER_ACCELERATION,
	dtMs?: number,
): MouseDeltaStep {
	if (dx === 0 && dy === 0) return { dx: 0, dy: 0 };
	const baseScale = getPointerSpeedMultiplier(settings.pointerSpeed ?? DEFAULT_POINTER_ACCELERATION.pointerSpeed);
	const epp = Boolean(settings.enhancePointerPrecision);
	const mouseSpeed = settings.mouseSpeed ?? DEFAULT_POINTER_ACCELERATION.mouseSpeed ?? 1;

	let accel = 1.0;
	if (epp && mouseSpeed > 0) {
		const rawMag = Math.hypot(dx, dy);
		// Normalize velocity to a 125 Hz (8 ms) report interval when timestamps are available.
		const mag =
			dtMs !== undefined && dtMs > 0
				? rawMag * (8 / Math.max(1, Math.min(32, dtMs)))
				: rawMag;
		const t1 = Math.max(1, settings.threshold1 ?? DEFAULT_POINTER_ACCELERATION.threshold1 ?? 6);
		const t2 = Math.max(t1 + 1, settings.threshold2 ?? DEFAULT_POINTER_ACCELERATION.threshold2 ?? 10);

		if (mag < t1) {
			// Subtle precision damping for fine pixel targeting below threshold1.
			accel = 0.75 + 0.25 * (mag / t1);
		} else if (mouseSpeed >= 2 && mag >= t2) {
			// Second ballistic tier (up to 4x) above threshold2.
			const extra = Math.min(1, (mag - t2) / Math.max(4, t2));
			accel = 2.0 + 2.0 * extra;
		} else {
			// First ballistic tier (1x..2x) between threshold1 and threshold2.
			const t = Math.min(1, (mag - t1) / Math.max(1, t2 - t1));
			accel = 1.0 + t;
		}
	}

	const gain = baseScale * accel;
	return { dx: dx * gain, dy: dy * gain };
}

// Host-side virtual cursor controller used during Pointer Lock in desktop mode
// (e.g. Mouse Integration OFF) so the host DOM renders a 120Hz zero-lag cursor with
// configurable pointer speed/acceleration while syncing exact (x, y) into the guest.
export class HostVirtualCursor {
	private x: number;
	private y: number;
	private width: number;
	private height: number;
	private settings: PointerAccelerationSettings;
	private lastTimestampMs: number | null = null;

	constructor(
		width = 720,
		height = 400,
		settings: Partial<PointerAccelerationSettings> = DEFAULT_POINTER_ACCELERATION,
	) {
		this.width = Math.max(1, Math.trunc(width));
		this.height = Math.max(1, Math.trunc(height));
		this.x = Math.floor(this.width / 2);
		this.y = Math.floor(this.height / 2);
		this.settings = {
			pointerSpeed: settings.pointerSpeed ?? DEFAULT_POINTER_ACCELERATION.pointerSpeed,
			enhancePointerPrecision:
				settings.enhancePointerPrecision ?? DEFAULT_POINTER_ACCELERATION.enhancePointerPrecision,
			mouseSpeed: settings.mouseSpeed ?? DEFAULT_POINTER_ACCELERATION.mouseSpeed,
			threshold1: settings.threshold1 ?? DEFAULT_POINTER_ACCELERATION.threshold1,
			threshold2: settings.threshold2 ?? DEFAULT_POINTER_ACCELERATION.threshold2,
		};
	}

	setBounds(width: number, height: number): void {
		this.width = Math.max(1, Math.trunc(width));
		this.height = Math.max(1, Math.trunc(height));
		this.x = Math.max(0, Math.min(this.width - 1, this.x));
		this.y = Math.max(0, Math.min(this.height - 1, this.y));
	}

	setSettings(partial: Partial<PointerAccelerationSettings>): void {
		if (typeof partial.pointerSpeed === 'number' && Number.isFinite(partial.pointerSpeed)) {
			this.settings.pointerSpeed = Math.max(1, Math.min(20, Math.round(partial.pointerSpeed)));
		}
		if (typeof partial.enhancePointerPrecision === 'boolean') {
			this.settings.enhancePointerPrecision = partial.enhancePointerPrecision;
		}
		if (typeof partial.mouseSpeed === 'number' && Number.isFinite(partial.mouseSpeed)) {
			this.settings.mouseSpeed = Math.max(0, Math.min(2, Math.trunc(partial.mouseSpeed)));
		}
		if (typeof partial.threshold1 === 'number' && Number.isFinite(partial.threshold1)) {
			this.settings.threshold1 = Math.max(1, Math.trunc(partial.threshold1));
		}
		if (typeof partial.threshold2 === 'number' && Number.isFinite(partial.threshold2)) {
			this.settings.threshold2 = Math.max(2, Math.trunc(partial.threshold2));
		}
	}

	getSettings(): PointerAccelerationSettings {
		return { ...this.settings };
	}

	setPosition(x: number, y: number): void {
		this.x = Math.max(0, Math.min(this.width - 1, x));
		this.y = Math.max(0, Math.min(this.height - 1, y));
		this.lastTimestampMs = null;
	}

	getPosition(): { x: number; y: number } {
		return {
			x: Math.max(0, Math.min(this.width - 1, Math.round(this.x))),
			y: Math.max(0, Math.min(this.height - 1, Math.round(this.y))),
		};
	}

	applyDelta(
		rawDx: number,
		rawDy: number,
		timestampMs?: number,
	): { x: number; y: number; dx: number; dy: number } {
		let dtMs: number | undefined;
		if (timestampMs !== undefined && Number.isFinite(timestampMs)) {
			if (this.lastTimestampMs !== null && timestampMs > this.lastTimestampMs) {
				dtMs = timestampMs - this.lastTimestampMs;
			}
			this.lastTimestampMs = timestampMs;
		}
		const prevIntX = Math.round(this.x);
		const prevIntY = Math.round(this.y);
		const scaled = applyPointerAcceleration(rawDx, rawDy, this.settings, dtMs);
		this.x = Math.max(0, Math.min(this.width - 1, this.x + scaled.dx));
		this.y = Math.max(0, Math.min(this.height - 1, this.y + scaled.dy));
		const nextIntX = Math.max(0, Math.min(this.width - 1, Math.round(this.x)));
		const nextIntY = Math.max(0, Math.min(this.height - 1, Math.round(this.y)));
		return {
			x: nextIntX,
			y: nextIntY,
			dx: nextIntX - prevIntX,
			dy: nextIntY - prevIntY,
		};
	}

	mapToDisplayCoords(
		rect: DisplayRect,
		objectFit: CanvasObjectFit = 'contain',
	): { left: number; top: number } {
		const painted = computePaintedVideoRect(rect, this.width, this.height, objectFit);
		const nx = this.width > 1 ? this.x / (this.width - 1) : 0;
		const ny = this.height > 1 ? this.y / (this.height - 1) : 0;
		return {
			left: painted.left + nx * painted.width,
			top: painted.top + ny * painted.height,
		};
	}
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
