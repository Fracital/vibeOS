// Authentic VirtualBox Seamless / Immersive Mode compositor, window-rect clipping,
// wallpaper alpha-punch fallback masking, taskbar preservation, and live pointer
// click-through hit-testing.

import {
	filterSeamlessGuestWindows,
	isGuestDesktopShellWindow,
	isGuestTaskbarWindow,
	type FilterSeamlessGuestWindowsOptions,
	type GuestWindowInfo,
	type SeamlessWindowRect,
} from '../../dos/guestWindowSync';

export {
	filterSeamlessGuestWindows,
	isGuestDesktopShellWindow,
	isGuestTaskbarWindow,
	type FilterSeamlessGuestWindowsOptions,
	type GuestWindowInfo,
	type SeamlessWindowRect,
};

export const SEAMLESS_SKIP_CONFIRM_KEY = 'vibebox.seamless.skipConfirm';

export const GUEST_DISPLAY_MIN_WIDTH = 320;
export const GUEST_DISPLAY_MIN_HEIGHT = 200;
export const GUEST_DISPLAY_MAX_WIDTH = 2560;
export const GUEST_DISPLAY_MAX_HEIGHT = 1600;

/**
 * Returns the bottom taskbar strip height (in guest pixels) to preserve opaque
 * during Seamless Mode wallpaper masking for each Windows/ReactOS era.
 * Pre-taskbar shells (Windows 1.x/2.x/3.x, NT 3.1/3.51) return 0 so no phantom
 * bar is left at the bottom of the host desktop.
 */
export function getSeamlessTaskbarHeightPx(osFamily: string, vmIdentity = ''): number {
	const id = vmIdentity.toLowerCase();
	if (
		osFamily === 'win31' ||
		/win101|win203|win30|win31|winnt31|winnt35|windows ?(?:1\.0|2\.0|3\.0|3\.1|nt ?3\.)/.test(id)
	) {
		return 0;
	}
	if (osFamily === 'win11' || /tiny11|windows ?11/.test(id)) {
		return 52;
	}
	if (osFamily === 'win7' || osFamily === 'win81' || osFamily === 'win10' || /tiny7|tiny81|tiny10|windows ?(?:7|8\.1|10)/.test(id)) {
		return 44;
	}
	if (osFamily === 'win95' || osFamily === 'win98' || osFamily === 'win2k' || osFamily === 'reactos') {
		return 36;
	}
	return 0;
}

export type SeamlessOverlayMode = 'mask' | 'full';
export type SeamlessGeometryMode = 'dynamic-1to1' | 'fixed-centered';

export interface GuestDisplaySize {
	width: number;
	height: number;
}

export interface SeamlessDisplayGeometry {
	hostWidth: number;
	hostHeight: number;
	guestWidth: number;
	guestHeight: number;
	mode: SeamlessGeometryMode;
	isDynamicMatch: boolean;
	letterboxed: boolean;
	scale: number;
	renderedRect: RectLike;
}

export interface WallpaperColorSample {
	r: number;
	g: number;
	b: number;
	confidence: number;
	sampleCount: number;
}

export interface SeamlessCompositorOptions {
	/** Euclidean RGB color distance tolerance for wallpaper matching (default 30). */
	tolerance?: number;
	/** Bottom strip height in guest pixels always kept opaque for the Windows Taskbar (default 36). */
	taskbarHeightPx?: number;
	/** 'mask' punches out guest wallpaper; 'full' renders solid borderless overlay (default 'mask'). */
	mode?: SeamlessOverlayMode;
	/** When true, flood-fills from desktop edges so matching colors inside closed windows stay opaque (default true). */
	useFloodFill?: boolean;
}

export interface SeamlessFrameResult {
	width: number;
	height: number;
	taskbarTopY: number;
	wallpaperColor: WallpaperColorSample;
	opaquePixelCount: number;
	transparentPixelCount: number;
	mode: SeamlessOverlayMode;
	usedWindowRects: boolean;
	windowRectCount: number;
}

export interface RectLike {
	left: number;
	top: number;
	width: number;
	height: number;
}

type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'setItem' | 'removeItem'>;

export function isSeamlessConfirmSkipped(storage?: StorageReader | null): boolean {
	try {
		const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
		return store?.getItem(SEAMLESS_SKIP_CONFIRM_KEY) === '1';
	} catch {
		return false;
	}
}

export function setSeamlessConfirmSkipped(skip: boolean, storage?: StorageWriter | null): void {
	try {
		const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
		if (!store) return;
		if (skip) store.setItem(SEAMLESS_SKIP_CONFIRM_KEY, '1');
		else store.removeItem(SEAMLESS_SKIP_CONFIRM_KEY);
	} catch {
		// Ignore storage quota or privacy restrictions.
	}
}

/**
 * Clamps and aligns a requested guest display resolution to hardware-friendly
 * boundaries (width multiple of 8 for VGA/Bochs scanlines, height multiple of 2).
 * Returns null for invalid or non-positive inputs.
 */
export function alignGuestDisplaySize(
	width: number,
	height: number,
	maxWidth = GUEST_DISPLAY_MAX_WIDTH,
	maxHeight = GUEST_DISPLAY_MAX_HEIGHT
): GuestDisplaySize | null {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return null;
	}
	const capW = Math.max(GUEST_DISPLAY_MIN_WIDTH, Math.floor(maxWidth / 8) * 8);
	const capH = Math.max(GUEST_DISPLAY_MIN_HEIGHT, Math.floor(maxHeight / 2) * 2);
	const clampedW = Math.max(GUEST_DISPLAY_MIN_WIDTH, Math.min(capW, width));
	const clampedH = Math.max(GUEST_DISPLAY_MIN_HEIGHT, Math.min(capH, height));
	const alignedW = Math.max(GUEST_DISPLAY_MIN_WIDTH, Math.min(capW, Math.round(clampedW / 8) * 8));
	const alignedH = Math.max(GUEST_DISPLAY_MIN_HEIGHT, Math.min(capH, Math.round(clampedH / 2) * 2));
	return { width: alignedW, height: alignedH };
}

/**
 * Computes exact Seamless Mode display geometry comparing host container dimensions
 * against the live guest framebuffer dimensions.
 * - Never upscales or stretches the guest framebuffer (scale is clamped to <= 1).
 * - Dynamically resized guests (within 16px of host on both axes) render at 1:1
 *   native pixels anchored at (0, 0), downscaling only if larger than the host.
 * - Fixed-resolution guests (e.g. Windows 1.x/2.x/3.x or 640x480/800x600 before
 *   dynamic resize takes effect) stay centered at 1:1 native pixels (downscaling
 *   uniformly only when the host viewport is smaller than the guest).
 */
export function computeSeamlessDisplayGeometry(
	hostWidth: number,
	hostHeight: number,
	guestWidth: number,
	guestHeight: number
): SeamlessDisplayGeometry {
	const hw = Math.max(1, Math.round(Number.isFinite(hostWidth) ? hostWidth : 1));
	const hh = Math.max(1, Math.round(Number.isFinite(hostHeight) ? hostHeight : 1));
	const gw = Math.max(1, Math.round(Number.isFinite(guestWidth) ? guestWidth : hw));
	const gh = Math.max(1, Math.round(Number.isFinite(guestHeight) ? guestHeight : hh));

	const scale = Math.min(1, hw / gw, hh / gh);
	const fitW = Math.max(1, Math.min(hw, Math.round(gw * scale)));
	const fitH = Math.max(1, Math.min(hh, Math.round(gh * scale)));

	const isDynamicMatch = Math.abs(gw - hw) <= 16 && Math.abs(gh - hh) <= 16;
	if (isDynamicMatch) {
		return {
			hostWidth: hw,
			hostHeight: hh,
			guestWidth: gw,
			guestHeight: gh,
			mode: 'dynamic-1to1',
			isDynamicMatch: true,
			letterboxed: false,
			scale,
			renderedRect: {
				left: 0,
				top: 0,
				width: fitW,
				height: fitH,
			},
		};
	}

	const left = Math.max(0, Math.floor((hw - fitW) / 2));
	const top = Math.max(0, Math.floor((hh - fitH) / 2));
	const letterboxed = left > 0 || top > 0 || fitW < hw || fitH < hh;

	return {
		hostWidth: hw,
		hostHeight: hh,
		guestWidth: gw,
		guestHeight: gh,
		mode: 'fixed-centered',
		isDynamicMatch: false,
		letterboxed,
		scale,
		renderedRect: {
			left,
			top,
			width: fitW,
			height: fitH,
		},
	};
}

/**
 * Maps host pointer client coordinates into exact guest framebuffer pixel coordinates
 * for the unstretched rendered display rect, or returns null when outside the rect.
 */
export function clientPointToGuestPixel(
	clientX: number,
	clientY: number,
	rect: RectLike,
	guestWidth: number,
	guestHeight: number
): { x: number; y: number } | null {
	if (rect.width <= 0 || rect.height <= 0 || guestWidth <= 0 || guestHeight <= 0) {
		return null;
	}
	const rx = clientX - rect.left;
	const ry = clientY - rect.top;
	if (rx < 0 || ry < 0 || rx >= rect.width || ry >= rect.height) {
		return null;
	}
	const x = Math.min(guestWidth - 1, Math.max(0, Math.floor((rx * guestWidth) / rect.width)));
	const y = Math.min(guestHeight - 1, Math.max(0, Math.floor((ry * guestHeight) / rect.height)));
	return { x, y };
}

function clampTaskbarHeight(height: number, taskbarHeightPx: number): number {
	if (height <= 1) return 0;
	const raw = Math.max(0, Math.floor(taskbarHeightPx));
	return Math.min(height - 1, raw);
}

/**
 * Multi-point edge and interior consensus sampling to detect the guest desktop
 * wallpaper color while excluding the bottom taskbar strip.
 */
export function detectWallpaperColor(
	rgba: Uint8ClampedArray,
	width: number,
	height: number,
	taskbarHeightPx = 36
): WallpaperColorSample {
	if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
		return { r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 };
	}

	const taskbarH = clampTaskbarHeight(height, taskbarHeightPx);
	const desktopBottom = Math.max(1, height - taskbarH);
	const bucketSize = 12;

	interface Bucket {
		count: number;
		sumR: number;
		sumG: number;
		sumB: number;
	}

	const buckets = new Map<number, Bucket>();
	let sampleCount = 0;

	const addSample = (x: number, y: number, weight = 1): void => {
		const px = Math.max(0, Math.min(width - 1, x));
		const py = Math.max(0, Math.min(desktopBottom - 1, y));
		const off = (py * width + px) * 4;
		const r = rgba[off];
		const g = rgba[off + 1];
		const b = rgba[off + 2];

		const qr = Math.floor(r / bucketSize);
		const qg = Math.floor(g / bucketSize);
		const qb = Math.floor(b / bucketSize);
		const key = (qr << 12) | (qg << 6) | qb;

		let bucket = buckets.get(key);
		if (!bucket) {
			bucket = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
			buckets.set(key, bucket);
		}
		bucket.count += weight;
		bucket.sumR += r * weight;
		bucket.sumG += g * weight;
		bucket.sumB += b * weight;
		sampleCount += weight;
	};

	// Edge and corner consensus points (weighted slightly higher since wallpaper touches borders).
	const edgeStepsX = Math.min(width, 16);
	const edgeStepsY = Math.min(desktopBottom, 12);
	for (let i = 0; i < edgeStepsX; i++) {
		const x = edgeStepsX === 1 ? 0 : Math.round((i * (width - 1)) / (edgeStepsX - 1));
		addSample(x, 0, 2);
		addSample(x, desktopBottom - 1, 2);
	}
	for (let i = 1; i < edgeStepsY - 1; i++) {
		const y = Math.round((i * (desktopBottom - 1)) / (edgeStepsY - 1));
		addSample(0, y, 2);
		addSample(width - 1, y, 2);
	}

	// Sparse interior grid across the desktop area.
	const gridCols = Math.min(width, 12);
	const gridRows = Math.min(desktopBottom, 8);
	for (let gy = 0; gy < gridRows; gy++) {
		const y = Math.floor(((gy + 0.5) * desktopBottom) / gridRows);
		for (let gx = 0; gx < gridCols; gx++) {
			const x = Math.floor(((gx + 0.5) * width) / gridCols);
			addSample(x, y, 1);
		}
	}

	let best: Bucket | null = null;
	for (const bucket of buckets.values()) {
		if (!best || bucket.count > best.count) {
			best = bucket;
		}
	}

	if (!best || sampleCount === 0) {
		return { r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 };
	}

	return {
		r: Math.round(best.sumR / best.count),
		g: Math.round(best.sumG / best.count),
		b: Math.round(best.sumB / best.count),
		confidence: best.count / sampleCount,
		sampleCount,
	};
}

export class SeamlessCompositor {
	private tolerance: number;
	private taskbarHeightPx: number;
	private mode: SeamlessOverlayMode;
	private useFloodFill: boolean;

	private width = 0;
	private height = 0;
	private taskbarTopY = 0;
	private alphaMask = new Uint8Array(0);
	private visited = new Uint8Array(0);
	private bfsQueue = new Int32Array(0);
	private lastResult: SeamlessFrameResult | null = null;
	private guestWindowRects: readonly SeamlessWindowRect[] | null = null;
	private usingWindowRects = false;

	constructor(options?: SeamlessCompositorOptions) {
		this.tolerance = Math.max(0, options?.tolerance ?? 30);
		this.taskbarHeightPx = Math.max(0, Math.floor(options?.taskbarHeightPx ?? 36));
		this.mode = options?.mode ?? 'mask';
		this.useFloodFill = options?.useFloodFill ?? true;
	}

	getMode(): SeamlessOverlayMode {
		return this.mode;
	}

	setMode(mode: SeamlessOverlayMode): void {
		this.mode = mode;
	}

	getTolerance(): number {
		return this.tolerance;
	}

	setTolerance(tolerance: number): void {
		this.tolerance = Math.max(0, tolerance);
	}

	getTaskbarHeightPx(): number {
		return this.taskbarHeightPx;
	}

	setTaskbarHeightPx(px: number): void {
		this.taskbarHeightPx = Math.max(0, Math.floor(px));
	}

	getLastResult(): SeamlessFrameResult | null {
		return this.lastResult;
	}

	getAlphaMask(): Uint8Array {
		return this.alphaMask;
	}

	setGuestWindowRects(rects: readonly SeamlessWindowRect[] | null): void {
		this.guestWindowRects = rects;
	}

	getGuestWindowRects(): readonly SeamlessWindowRect[] | null {
		return this.guestWindowRects;
	}

	isUsingWindowRects(): boolean {
		return this.usingWindowRects;
	}

	private ensureBuffers(pixelCount: number): void {
		if (this.alphaMask.length !== pixelCount) {
			this.alphaMask = new Uint8Array(pixelCount);
			this.visited = new Uint8Array(pixelCount);
			this.bfsQueue = new Int32Array(pixelCount);
		}
	}

	/**
	 * Processes a guest RGBA framebuffer in-place.
	 * When guest window rectangles are available (from guestWindowSync), only those
	 * application window rectangles (plus optional taskbar) are kept opaque and all
	 * guest desktop shell / icon pixels are made transparent (alpha = 0).
	 * Otherwise falls back to edge flood-fill wallpaper masking with a bottom taskbar strip.
	 */
	processFrame(
		rgba: Uint8ClampedArray,
		width: number,
		height: number,
		windowRects?: readonly SeamlessWindowRect[] | null
	): SeamlessFrameResult {
		const pixelCount = width * height;
		if (width <= 0 || height <= 0 || rgba.length < pixelCount * 4) {
			this.usingWindowRects = false;
			const empty: SeamlessFrameResult = {
				width: Math.max(0, width),
				height: Math.max(0, height),
				taskbarTopY: 0,
				wallpaperColor: { r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 },
				opaquePixelCount: 0,
				transparentPixelCount: 0,
				mode: this.mode,
				usedWindowRects: false,
				windowRectCount: 0,
			};
			this.lastResult = empty;
			return empty;
		}

		this.ensureBuffers(pixelCount);
		this.width = width;
		this.height = height;

		const taskbarH = clampTaskbarHeight(height, this.taskbarHeightPx);
		const taskbarTopY = Math.max(0, height - taskbarH);
		this.taskbarTopY = taskbarTopY;

		if (this.mode === 'full') {
			this.usingWindowRects = false;
			const wallpaperColor = detectWallpaperColor(rgba, width, height, taskbarH);
			this.alphaMask.fill(255);
			for (let i = 0; i < pixelCount; i++) {
				rgba[i * 4 + 3] = 255;
			}
			const fullResult: SeamlessFrameResult = {
				width,
				height,
				taskbarTopY,
				wallpaperColor,
				opaquePixelCount: pixelCount,
				transparentPixelCount: 0,
				mode: 'full',
				usedWindowRects: false,
				windowRectCount: 0,
			};
			this.lastResult = fullResult;
			return fullResult;
		}

		const activeRects = windowRects !== undefined ? windowRects : this.guestWindowRects;
		if (activeRects !== null) {
			this.usingWindowRects = true;
			this.taskbarTopY = height;
			const mask = this.alphaMask;
			mask.fill(0);
			for (let rIdx = 0; rIdx < activeRects.length; rIdx++) {
				const r = activeRects[rIdx];
				const x0 = Math.max(0, Math.min(width, Math.floor(r.x)));
				const y0 = Math.max(0, Math.min(height, Math.floor(r.y)));
				const x1 = Math.max(x0, Math.min(width, Math.ceil(r.x + r.width)));
				const y1 = Math.max(y0, Math.min(height, Math.ceil(r.y + r.height)));
				if (x1 <= x0 || y1 <= y0) continue;
				for (let py = y0; py < y1; py++) {
					mask.fill(255, py * width + x0, py * width + x1);
				}
			}
			let opaquePixelCount = 0;
			for (let i = 0; i < pixelCount; i++) {
				const a = mask[i];
				rgba[i * 4 + 3] = a;
				if (a > 0) opaquePixelCount++;
			}
			const rectResult: SeamlessFrameResult = {
				width,
				height,
				taskbarTopY: height,
				wallpaperColor: { r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 },
				opaquePixelCount,
				transparentPixelCount: pixelCount - opaquePixelCount,
				mode: 'mask',
				usedWindowRects: true,
				windowRectCount: activeRects.length,
			};
			this.lastResult = rectResult;
			return rectResult;
		}

		this.usingWindowRects = false;
		const wallpaperColor = detectWallpaperColor(rgba, width, height, taskbarH);

		const wr = wallpaperColor.r;
		const wg = wallpaperColor.g;
		const wb = wallpaperColor.b;
		const tolSq = this.tolerance * this.tolerance;

		const matchesWallpaper = (idx: number): boolean => {
			const off = idx * 4;
			const dr = rgba[off] - wr;
			const dg = rgba[off + 1] - wg;
			const db = rgba[off + 2] - wb;
			return dr * dr + dg * dg + db * db <= tolSq;
		};

		const mask = this.alphaMask;
		let transparentPixelCount = 0;

		if (this.useFloodFill) {
			mask.fill(255);
			const visited = this.visited;
			visited.fill(0);
			const queue = this.bfsQueue;
			let qHead = 0;
			let qTail = 0;

			const trySeed = (x: number, y: number): void => {
				if (x < 0 || x >= width || y < 0 || y >= taskbarTopY) return;
				const idx = y * width + x;
				if (visited[idx]) return;
				if (!matchesWallpaper(idx)) return;
				visited[idx] = 1;
				queue[qTail++] = idx;
			};

			// Seed from all four borders of the desktop region above the taskbar.
			if (taskbarTopY > 0) {
				const lastDesktopY = taskbarTopY - 1;
				for (let x = 0; x < width; x++) {
					trySeed(x, 0);
					trySeed(x, lastDesktopY);
				}
				for (let y = 1; y < lastDesktopY; y++) {
					trySeed(0, y);
					trySeed(width - 1, y);
				}
			}

			while (qHead < qTail) {
				const idx = queue[qHead++];
				mask[idx] = 0;
				transparentPixelCount++;

				const x = idx % width;
				const y = (idx - x) / width;

				if (x > 0) {
					const left = idx - 1;
					if (!visited[left] && matchesWallpaper(left)) {
						visited[left] = 1;
						queue[qTail++] = left;
					}
				}
				if (x + 1 < width) {
					const right = idx + 1;
					if (!visited[right] && matchesWallpaper(right)) {
						visited[right] = 1;
						queue[qTail++] = right;
					}
				}
				if (y > 0) {
					const up = idx - width;
					if (!visited[up] && matchesWallpaper(up)) {
						visited[up] = 1;
						queue[qTail++] = up;
					}
				}
				if (y + 1 < taskbarTopY) {
					const down = idx + width;
					if (!visited[down] && matchesWallpaper(down)) {
						visited[down] = 1;
						queue[qTail++] = down;
					}
				}
			}
		} else {
			const desktopPixelLimit = taskbarTopY * width;
			for (let idx = 0; idx < desktopPixelLimit; idx++) {
				if (matchesWallpaper(idx)) {
					mask[idx] = 0;
					transparentPixelCount++;
				} else {
					mask[idx] = 255;
				}
			}
			for (let idx = desktopPixelLimit; idx < pixelCount; idx++) {
				mask[idx] = 255;
			}
		}

		for (let i = 0; i < pixelCount; i++) {
			rgba[i * 4 + 3] = mask[i];
		}

		const result: SeamlessFrameResult = {
			width,
			height,
			taskbarTopY,
			wallpaperColor,
			opaquePixelCount: pixelCount - transparentPixelCount,
			transparentPixelCount,
			mode: 'mask',
			usedWindowRects: false,
			windowRectCount: 0,
		};
		this.lastResult = result;
		return result;
	}

	/**
	 * Hit-test in guest framebuffer pixel coordinates.
	 * Returns true if the pixel belongs to an opaque guest window or the preserved taskbar.
	 */
	isOpaqueAt(x: number, y: number): boolean {
		if (this.width <= 0 || this.height <= 0) return false;
		const px = Math.floor(x);
		const py = Math.floor(y);
		if (px < 0 || py < 0 || px >= this.width || py >= this.height) return false;
		if (this.mode === 'full') return true;
		if (!this.usingWindowRects && py >= this.taskbarTopY) return true;
		return this.alphaMask[py * this.width + px] > 0;
	}

	/**
	 * Hit-test in normalized [0..1] display coordinates.
	 */
	isOpaqueAtNormalized(nx: number, ny: number): boolean {
		if (this.width <= 0 || this.height <= 0) return false;
		if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return false;
		const px = Math.min(this.width - 1, Math.max(0, Math.floor(nx * this.width)));
		const py = Math.min(this.height - 1, Math.max(0, Math.floor(ny * this.height)));
		return this.isOpaqueAt(px, py);
	}

	/**
	 * Hit-test using host pointer client coordinates against the rendered display rect.
	 */
	isOpaqueAtClientPoint(clientX: number, clientY: number, rect: RectLike): boolean {
		const pt = clientPointToGuestPixel(clientX, clientY, rect, this.width, this.height);
		if (!pt) return false;
		return this.isOpaqueAt(pt.x, pt.y);
	}

	/**
	 * Reports the exact guest vs host display geometry for the current processed frame.
	 */
	getDisplayGeometry(hostWidth: number, hostHeight: number): SeamlessDisplayGeometry {
		const gw = this.width > 0 ? this.width : hostWidth;
		const gh = this.height > 0 ? this.height : hostHeight;
		return computeSeamlessDisplayGeometry(hostWidth, hostHeight, gw, gh);
	}
}
