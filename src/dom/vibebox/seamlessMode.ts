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
} from './core/guestWindowSync';
import {
	classifyBootFrame,
	hasBottomTaskbarUi,
	type BootFrameClass,
	type WindowsBootSplashKind,
} from './osBootSplash';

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
		return 48;
	}
	if (osFamily === 'winvista' || /tinyvista|windows ?vista/.test(id)) {
		return 30;
	}
	if (osFamily === 'win7' || /tiny7|windows ?7/.test(id)) {
		return 40;
	}
	if (osFamily === 'win81' || osFamily === 'win10' || /tiny81|tiny10|windows ?(?:8\.1|10)/.test(id)) {
		return 44;
	}
	if (osFamily === 'win95' || osFamily === 'win98' || osFamily === 'win2k' || osFamily === 'reactos') {
		return 28;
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
	/** True when the visibility safety valve intervened to prevent an invisible/black void. */
	safetyFallbackApplied: boolean;
}

export interface SeamlessClippedWindow {
	hwnd: number;
	x: number;
	y: number;
	width: number;
	height: number;
	/** Original zOrder from guest (0 = frontmost). */
	zOrder: number;
	/** Synchronized 0-based front-to-back rank (0 = topmost visible window). */
	stackRank: number;
	/** Synchronized CSS-style z-index (higher = closer to front, >= 1). */
	zIndex: number;
	title: string;
	className: string;
	active: boolean;
	isTaskbar: boolean;
	/** True when completely covered by windows in front of it. */
	occluded: boolean;
	/** Number of visible pixels owned by this window after front-to-back clipping. */
	visiblePixelCount: number;
}

export interface SeamlessZOrderSyncState {
	/** Clipped windows ordered front-to-back (stackRank 0..N-1). */
	windows: readonly SeamlessClippedWindow[];
	/** Deterministic fingerprint covering geometry, hwnd, active state, and z-order. */
	fingerprint: string;
	/** Active (focused) window hwnd, or null if none is active. */
	activeHwnd: number | null;
	/** Number of non-occluded windows contributing visible pixels. */
	visibleWindowCount: number;
}

/**
 * Tightly clips guest window rectangles to the framebuffer bounds [0..width, 0..height],
 * drops invalid/degenerate/off-screen entries, deduplicates non-zero HWNDs keeping the
 * frontmost entry, and orders them deterministically front-to-back by zOrder.
 */
export function clipAndSortSeamlessWindowRects(
	rects: readonly SeamlessWindowRect[],
	width: number,
	height: number
): SeamlessWindowRect[] {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || rects.length === 0) {
		return [];
	}
	const maxW = Math.floor(width);
	const maxH = Math.floor(height);
	if (maxW <= 0 || maxH <= 0) return [];

	const staged: Array<{ rect: SeamlessWindowRect; zKey: number; origIndex: number }> = [];
	for (let i = 0; i < rects.length; i++) {
		const r = rects[i];
		if (
			!r ||
			!Number.isFinite(r.x) ||
			!Number.isFinite(r.y) ||
			!Number.isFinite(r.width) ||
			!Number.isFinite(r.height) ||
			r.width <= 0 ||
			r.height <= 0
		) {
			continue;
		}
		const x0 = Math.max(0, Math.min(maxW, Math.floor(r.x)));
		const y0 = Math.max(0, Math.min(maxH, Math.floor(r.y)));
		const x1 = Math.max(x0, Math.min(maxW, Math.ceil(r.x + r.width)));
		const y1 = Math.max(y0, Math.min(maxH, Math.ceil(r.y + r.height)));
		if (x1 <= x0 || y1 <= y0) continue;

		const zKey = Number.isFinite(r.zOrder) ? r.zOrder : Number.MAX_SAFE_INTEGER;
		staged.push({
			rect: {
				hwnd: r.hwnd,
				x: x0,
				y: y0,
				width: x1 - x0,
				height: y1 - y0,
				zOrder: zKey,
				title: r.title,
				className: r.className,
				active: Boolean(r.active),
				isTaskbar: Boolean(r.isTaskbar),
			},
			zKey,
			origIndex: i,
		});
	}

	if (staged.length === 0) return [];

	staged.sort((a, b) => {
		if (a.zKey !== b.zKey) return a.zKey - b.zKey;
		if (a.rect.active !== b.rect.active) return a.rect.active ? -1 : 1;
		return a.origIndex - b.origIndex;
	});

	const seenHwnds = new Set<number>();
	const out: SeamlessWindowRect[] = [];
	for (let i = 0; i < staged.length; i++) {
		const rect = staged[i].rect;
		if (rect.hwnd !== 0) {
			if (seenHwnds.has(rect.hwnd)) continue;
			seenHwnds.add(rect.hwnd);
		}
		out.push(rect);
	}
	return out;
}

/**
 * Builds a deterministic fingerprint for seamless window geometry and z-order state.
 * Includes hwnd, clipped bounds, zOrder, active flag, and taskbar flag so z-order or
 * focus changes trigger host sync even when window rectangles do not move.
 */
export function computeSeamlessZOrderFingerprint(
	rects: readonly Pick<SeamlessWindowRect, 'hwnd' | 'x' | 'y' | 'width' | 'height' | 'zOrder' | 'active' | 'isTaskbar'>[] | null
): string {
	if (rects === null) return 'null';
	if (rects.length === 0) return 'empty';
	let key = '';
	for (let i = 0; i < rects.length; i++) {
		const r = rects[i];
		key += `${r.hwnd}:${r.x},${r.y},${r.width},${r.height}@${r.zOrder}:${r.active ? 1 : 0}:${r.isTaskbar ? 1 : 0};`;
	}
	return key;
}

export type SeamlessBootPhase = 'inactive' | 'waiting-for-desktop' | 'active' | 'suspended-reboot';

export interface SeamlessBootGuardOptions {
	splashKind?: WindowsBootSplashKind | null;
	/** Consecutive desktop-or-ui frames required before engaging seamless compositing (default 2). */
	confirmFrames?: number;
	/** Consecutive non-desktop frames required to suspend active seamless compositing on reboot (default 2). */
	suspendFrames?: number;
}

export interface SeamlessBootGuardFrameOptions {
	isGraphical: boolean;
	bootSplashVisible?: boolean;
	screenText?: string;
}

export interface SeamlessBootGuardUpdate {
	phase: SeamlessBootPhase;
	prevPhase: SeamlessBootPhase;
	changed: boolean;
	shouldComposite: boolean;
	frameClass: BootFrameClass;
	statusHint: string | null;
}

/**
 * Coordinates Seamless Mode activation and suspension across guest boot, mode-switch,
 * BSOD, and reboot phases so seamless chroma-keying never hides a booting VM or renders
 * a black void.
 */
export class SeamlessBootGuard {
	private readonly splashKind: WindowsBootSplashKind | null;
	private readonly confirmFrames: number;
	private readonly suspendFrames: number;

	private requested = false;
	private phase: SeamlessBootPhase = 'inactive';
	private desktopStable = false;
	private desktopConfirmCount = 0;
	private nonDesktopCount = 0;
	private lastFrameClass: BootFrameClass = 'blank-or-cursor';

	constructor(options?: SeamlessBootGuardOptions) {
		this.splashKind = options?.splashKind ?? null;
		this.confirmFrames = Math.max(1, Math.floor(options?.confirmFrames ?? 2));
		this.suspendFrames = Math.max(1, Math.floor(options?.suspendFrames ?? 2));
	}

	isRequested(): boolean {
		return this.requested;
	}

	getPhase(): SeamlessBootPhase {
		return this.phase;
	}

	isCompositingActive(): boolean {
		return this.phase === 'active';
	}

	getLastFrameClass(): BootFrameClass {
		return this.lastFrameClass;
	}

	getStatusHint(): string | null {
		if (this.phase === 'waiting-for-desktop') {
			return 'Seamless mode waiting for desktop...';
		}
		if (this.phase === 'suspended-reboot') {
			return 'Seamless mode paused during guest boot...';
		}
		return null;
	}

	requestEnable(): SeamlessBootPhase {
		this.requested = true;
		this.nonDesktopCount = 0;
		this.phase = this.desktopStable ? 'active' : 'waiting-for-desktop';
		return this.phase;
	}

	requestDisable(): SeamlessBootPhase {
		this.requested = false;
		this.nonDesktopCount = 0;
		this.phase = 'inactive';
		return this.phase;
	}

	reset(): void {
		this.requested = false;
		this.phase = 'inactive';
		this.desktopStable = false;
		this.desktopConfirmCount = 0;
		this.nonDesktopCount = 0;
		this.lastFrameClass = 'blank-or-cursor';
	}

	updateFrame(
		frame: { width: number; height: number; rgba: Uint8ClampedArray } | null,
		options: SeamlessBootGuardFrameOptions
	): SeamlessBootGuardUpdate {
		const prevPhase = this.phase;
		const isValidFrame =
			frame !== null &&
			Number.isFinite(frame.width) &&
			Number.isFinite(frame.height) &&
			frame.width > 0 &&
			frame.height > 0 &&
			frame.rgba.length >= frame.width * frame.height * 4;

		const frameClass: BootFrameClass = isValidFrame
			? classifyBootFrame(frame, options.isGraphical, this.splashKind, options.screenText)
			: 'blank-or-cursor';
		this.lastFrameClass = frameClass;

		const bootSplashVisible = Boolean(options.bootSplashVisible);
		const isDesktopReady = !bootSplashVisible && options.isGraphical && frameClass === 'desktop-or-ui';

		if (isDesktopReady) {
			this.nonDesktopCount = 0;
			this.desktopConfirmCount++;
			if (this.desktopConfirmCount >= this.confirmFrames) {
				this.desktopStable = true;
				if (this.requested && this.phase !== 'active') {
					this.phase = 'active';
				}
			}
		} else {
			this.desktopConfirmCount = 0;
			// Immediately suspend on BSOD, boot splash overlay, or text-mode reboot so errors
			// and boot progress are never obscured by stale seamless masking.
			const immediateSuspend =
				frameClass === 'bsod-or-error' || bootSplashVisible || !options.isGraphical;
			this.nonDesktopCount++;
			if (immediateSuspend || this.nonDesktopCount >= this.suspendFrames) {
				this.desktopStable = false;
				if (this.requested && this.phase === 'active') {
					this.phase = 'suspended-reboot';
				}
			}
		}

		if (!this.requested) {
			this.phase = 'inactive';
		}

		return {
			phase: this.phase,
			prevPhase,
			changed: this.phase !== prevPhase,
			shouldComposite: this.phase === 'active',
			frameClass,
			statusHint: this.getStatusHint(),
		};
	}
}

export interface RectLike {
	left: number;
	top: number;
	width: number;
	height: number;
}

function fmtClipPx(value: number): string {
	const rounded = Math.round(value * 100) / 100;
	return `${rounded === 0 ? 0 : rounded}px`;
}

/**
 * Computes a CSS `clip-path` value in `target`-local pixel coordinates that subtracts
 * any overlapping `occluders` (for example native guest modal dialogs positioned above
 * a chromeless viewport). Uses a Y-band union decomposition so overlapping occluders
 * never double-punch through `evenodd` winding parity.
 *
 * Returns:
 * - `'none'` when no valid occluder overlaps `target`
 * - `'inset(100%)'` when occluders completely cover `target`
 * - `'polygon(evenodd, ...)'` otherwise
 */
export function computeOcclusionClipPath(
	target: RectLike,
	occluders: readonly RectLike[]
): string {
	if (
		!Number.isFinite(target.left) ||
		!Number.isFinite(target.top) ||
		!Number.isFinite(target.width) ||
		!Number.isFinite(target.height) ||
		target.width <= 0 ||
		target.height <= 0 ||
		occluders.length === 0
	) {
		return 'none';
	}

	const w = target.width;
	const h = target.height;
	interface Box {
		x0: number;
		y0: number;
		x1: number;
		y1: number;
	}
	const holes: Box[] = [];
	for (let i = 0; i < occluders.length; i++) {
		const o = occluders[i];
		if (
			!o ||
			!Number.isFinite(o.left) ||
			!Number.isFinite(o.top) ||
			!Number.isFinite(o.width) ||
			!Number.isFinite(o.height) ||
			o.width <= 0 ||
			o.height <= 0
		) {
			continue;
		}
		const x0 = Math.max(0, o.left - target.left);
		const y0 = Math.max(0, o.top - target.top);
		const x1 = Math.min(w, o.left + o.width - target.left);
		const y1 = Math.min(h, o.top + o.height - target.top);
		if (x1 <= x0 || y1 <= y0) continue;
		if (x0 <= 0 && y0 <= 0 && x1 >= w && y1 >= h) {
			return 'inset(100%)';
		}
		holes.push({ x0, y0, x1, y1 });
	}

	if (holes.length === 0) return 'none';

	// Decompose the union of clipped occluder rectangles into strictly disjoint
	// axis-aligned strips so overlapping occluders never invert evenodd parity.
	const ySet = new Set<number>();
	for (let i = 0; i < holes.length; i++) {
		ySet.add(holes[i].y0);
		ySet.add(holes[i].y1);
	}
	const ys = Array.from(ySet).sort((a, b) => a - b);

	const disjoint: Box[] = [];
	let coveredArea = 0;
	for (let yi = 0; yi < ys.length - 1; yi++) {
		const sy0 = ys[yi];
		const sy1 = ys[yi + 1];
		if (sy1 <= sy0) continue;

		const spans: Array<[number, number]> = [];
		for (let i = 0; i < holes.length; i++) {
			const hole = holes[i];
			if (hole.y0 <= sy0 && hole.y1 >= sy1) {
				spans.push([hole.x0, hole.x1]);
			}
		}
		if (spans.length === 0) continue;
		spans.sort((a, b) => a[0] - b[0]);

		let curX0 = spans[0][0];
		let curX1 = spans[0][1];
		for (let si = 1; si < spans.length; si++) {
			const [nx0, nx1] = spans[si];
			if (nx0 <= curX1) {
				if (nx1 > curX1) curX1 = nx1;
			} else {
				disjoint.push({ x0: curX0, y0: sy0, x1: curX1, y1: sy1 });
				coveredArea += (curX1 - curX0) * (sy1 - sy0);
				curX0 = nx0;
				curX1 = nx1;
			}
		}
		disjoint.push({ x0: curX0, y0: sy0, x1: curX1, y1: sy1 });
		coveredArea += (curX1 - curX0) * (sy1 - sy0);
	}

	if (disjoint.length === 0) return 'none';
	if (coveredArea >= w * h - 1e-6) return 'inset(100%)';

	const wPx = fmtClipPx(w);
	const hPx = fmtClipPx(h);
	const pts: string[] = [
		'0px 0px',
		`${wPx} 0px`,
		`${wPx} ${hPx}`,
		`0px ${hPx}`,
		'0px 0px',
	];
	for (let i = 0; i < disjoint.length; i++) {
		const d = disjoint[i];
		const x0 = fmtClipPx(d.x0);
		const y0 = fmtClipPx(d.y0);
		const x1 = fmtClipPx(d.x1);
		const y1 = fmtClipPx(d.y1);
		pts.push(`${x0} ${y0}`, `${x0} ${y1}`, `${x1} ${y1}`, `${x1} ${y0}`, `${x0} ${y0}`, '0px 0px');
	}
	return `polygon(evenodd, ${pts.join(', ')})`;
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
	const alignedW = Math.max(GUEST_DISPLAY_MIN_WIDTH, Math.min(capW, Math.floor(clampedW / 8) * 8));
	const alignedH = Math.max(GUEST_DISPLAY_MIN_HEIGHT, Math.min(capH, Math.floor(clampedH / 2) * 2));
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
	if (
		!Number.isFinite(clientX) ||
		!Number.isFinite(clientY) ||
		!Number.isFinite(rect.left) ||
		!Number.isFinite(rect.top) ||
		!Number.isFinite(rect.width) ||
		!Number.isFinite(rect.height) ||
		!Number.isFinite(guestWidth) ||
		!Number.isFinite(guestHeight) ||
		rect.width <= 0 ||
		rect.height <= 0 ||
		guestWidth <= 0 ||
		guestHeight <= 0
	) {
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

const NEAR_BLACK_WALLPAPER_THRESHOLD = 14;
const DARK_WALLPAPER_MAX_TOLERANCE = 12;
const SAFETY_VALVE_TRANSPARENT_RATIO = 0.98;

function isNearBlackColor(r: number, g: number, b: number): boolean {
	return (
		r <= NEAR_BLACK_WALLPAPER_THRESHOLD &&
		g <= NEAR_BLACK_WALLPAPER_THRESHOLD &&
		b <= NEAR_BLACK_WALLPAPER_THRESHOLD
	);
}

function hasVisibleTaskbarPixels(
	rgba: Uint8ClampedArray,
	width: number,
	height: number,
	taskbarTopY: number
): boolean {
	if (taskbarTopY >= height || width <= 0 || height <= 0) return false;
	if (width >= 64 && height >= 64 && hasBottomTaskbarUi({ width, height, rgba })) {
		return true;
	}
	const stepX = Math.max(1, Math.floor(width / 80));
	const stepY = Math.max(1, Math.floor((height - taskbarTopY) / 16));
	let litPixels = 0;
	for (let y = taskbarTopY; y < height; y += stepY) {
		const rowOff = y * width;
		for (let x = 0; x < width; x += stepX) {
			const off = (rowOff + x) * 4;
			if (rgba[off] > 40 || rgba[off + 1] > 40 || rgba[off + 2] > 40) {
				litPixels++;
				if (litPixels >= 8) return true;
			}
		}
	}
	return false;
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
	private windowOwnerMask = new Int32Array(0);
	private visited = new Uint8Array(0);
	private bfsQueue = new Int32Array(0);
	private lastResult: SeamlessFrameResult | null = null;
	private guestWindowRects: readonly SeamlessWindowRect[] | null = null;
	private clippedWindows: SeamlessClippedWindow[] = [];
	private zOrderFingerprint = 'null';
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
		if (rects === null) {
			this.clippedWindows = [];
			this.zOrderFingerprint = 'null';
		}
	}

	getGuestWindowRects(): readonly SeamlessWindowRect[] | null {
		return this.guestWindowRects;
	}

	getClippedWindows(): readonly SeamlessClippedWindow[] {
		return this.clippedWindows;
	}

	getZOrderSyncState(): SeamlessZOrderSyncState {
		let activeHwnd: number | null = null;
		let visibleWindowCount = 0;
		for (let i = 0; i < this.clippedWindows.length; i++) {
			const w = this.clippedWindows[i];
			if (!w.occluded) visibleWindowCount++;
			if (activeHwnd === null && w.active) activeHwnd = w.hwnd;
		}
		return {
			windows: this.clippedWindows,
			fingerprint: this.zOrderFingerprint,
			activeHwnd,
			visibleWindowCount,
		};
	}

	isUsingWindowRects(): boolean {
		return this.usingWindowRects;
	}

	private ensureBuffers(pixelCount: number): void {
		if (this.alphaMask.length !== pixelCount) {
			this.alphaMask = new Uint8Array(pixelCount);
			this.windowOwnerMask = new Int32Array(pixelCount);
			this.visited = new Uint8Array(pixelCount);
			this.bfsQueue = new Int32Array(pixelCount);
		}
	}

	private clearClippedWindowState(): void {
		this.clippedWindows = [];
		this.zOrderFingerprint = 'null';
		if (this.windowOwnerMask.length > 0) {
			this.windowOwnerMask.fill(-1);
		}
	}

	/**
	 * Alias for processFrame() for callers using compositeFrame naming.
	 */
	compositeFrame(
		rgba: Uint8ClampedArray,
		width: number,
		height: number,
		windowRects?: readonly SeamlessWindowRect[] | null
	): SeamlessFrameResult {
		return this.processFrame(rgba, width, height, windowRects);
	}

	private applyRawOpaqueFallback(
		rgba: Uint8ClampedArray,
		width: number,
		height: number,
		taskbarTopY: number,
		wallpaperColor: WallpaperColorSample,
		windowRectCount: number
	): SeamlessFrameResult {
		const pixelCount = width * height;
		this.usingWindowRects = false;
		this.clearClippedWindowState();
		this.taskbarTopY = taskbarTopY;
		this.alphaMask.fill(255);
		for (let i = 0; i < pixelCount; i++) {
			rgba[i * 4 + 3] = 255;
		}
		const fallbackResult: SeamlessFrameResult = {
			width,
			height,
			taskbarTopY,
			wallpaperColor,
			opaquePixelCount: pixelCount,
			transparentPixelCount: 0,
			mode: this.mode,
			usedWindowRects: false,
			windowRectCount,
			safetyFallbackApplied: true,
		};
		this.lastResult = fallbackResult;
		return fallbackResult;
	}

	/**
	 * Processes a guest RGBA framebuffer in-place.
	 * When guest window rectangles are available (from guestWindowSync), only those
	 * application window rectangles (plus optional taskbar) are kept opaque and all
	 * guest desktop shell / icon pixels are made transparent (alpha = 0).
	 * Otherwise falls back to edge flood-fill wallpaper masking with a bottom taskbar strip.
	 * Includes dark/black wallpaper protection (Tiny 10) and a visibility safety valve
	 * that prevents punching out >98% of the frame into an invisible/black void.
	 */
	processFrame(
		rgba: Uint8ClampedArray,
		width: number,
		height: number,
		windowRects?: readonly SeamlessWindowRect[] | null
	): SeamlessFrameResult {
		const validDims =
			Number.isFinite(width) &&
			Number.isFinite(height) &&
			width > 0 &&
			height > 0;
		const w = validDims ? Math.floor(width) : 0;
		const h = validDims ? Math.floor(height) : 0;
		const pixelCount = w * h;
		if (!validDims || pixelCount <= 0 || rgba.length < pixelCount * 4) {
			this.width = 0;
			this.height = 0;
			this.taskbarTopY = 0;
			this.usingWindowRects = false;
			this.clearClippedWindowState();
			const empty: SeamlessFrameResult = {
				width: w,
				height: h,
				taskbarTopY: 0,
				wallpaperColor: { r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 },
				opaquePixelCount: 0,
				transparentPixelCount: 0,
				mode: this.mode,
				usedWindowRects: false,
				windowRectCount: 0,
				safetyFallbackApplied: false,
			};
			this.lastResult = empty;
			return empty;
		}

		this.ensureBuffers(pixelCount);
		this.width = w;
		this.height = h;

		const taskbarH = clampTaskbarHeight(h, this.taskbarHeightPx);
		const taskbarTopY = Math.max(0, h - taskbarH);
		this.taskbarTopY = taskbarTopY;

		if (this.mode === 'full') {
			this.usingWindowRects = false;
			this.clearClippedWindowState();
			const wallpaperColor = detectWallpaperColor(rgba, w, h, taskbarH);
			this.alphaMask.fill(255);
			for (let i = 0; i < pixelCount; i++) {
				rgba[i * 4 + 3] = 255;
			}
			const fullResult: SeamlessFrameResult = {
				width: w,
				height: h,
				taskbarTopY,
				wallpaperColor,
				opaquePixelCount: pixelCount,
				transparentPixelCount: 0,
				mode: 'full',
				usedWindowRects: false,
				windowRectCount: 0,
				safetyFallbackApplied: false,
			};
			this.lastResult = fullResult;
			return fullResult;
		}

		const activeRects = windowRects !== undefined ? windowRects : this.guestWindowRects;
		if (activeRects !== null) {
			const sortedRects = clipAndSortSeamlessWindowRects(activeRects, w, h);
			this.usingWindowRects = true;
			this.taskbarTopY = h;
			const mask = this.alphaMask;
			const ownerMask = this.windowOwnerMask;
			mask.fill(0);
			ownerMask.fill(-1);

			// Paint back-to-front so frontmost windows (lowest zOrder / stackRank 0) own overlapping pixels.
			for (let rank = sortedRects.length - 1; rank >= 0; rank--) {
				const r = sortedRects[rank];
				const x0 = r.x;
				const y0 = r.y;
				const x1 = x0 + r.width;
				const y1 = y0 + r.height;
				for (let py = y0; py < y1; py++) {
					const rowStart = py * w + x0;
					const rowEnd = py * w + x1;
					mask.fill(255, rowStart, rowEnd);
					ownerMask.fill(rank, rowStart, rowEnd);
				}
			}

			const visibleCounts = new Int32Array(sortedRects.length);
			let opaquePixelCount = 0;
			for (let i = 0; i < pixelCount; i++) {
				const owner = ownerMask[i];
				if (owner >= 0) {
					opaquePixelCount++;
					visibleCounts[owner]++;
				}
			}

			// Visibility safety valve: never render an empty/invisible void when 0 guest windows
			// are reported (e.g. during boot, logon, or desktop with no open apps) or when >98%
			// of the frame would disappear.
			const transparentRatio = (pixelCount - opaquePixelCount) / pixelCount;
			if (sortedRects.length === 0 || transparentRatio > SAFETY_VALVE_TRANSPARENT_RATIO) {
				const hasTaskbar = taskbarH > 0 && hasVisibleTaskbarPixels(rgba, w, h, taskbarTopY);
				if (hasTaskbar) {
					this.usingWindowRects = false;
					this.clearClippedWindowState();
					this.taskbarTopY = taskbarTopY;
					mask.fill(255, taskbarTopY * w, pixelCount);
					opaquePixelCount = 0;
					for (let i = 0; i < pixelCount; i++) {
						const a = mask[i];
						rgba[i * 4 + 3] = a;
						if (a > 0) opaquePixelCount++;
					}
					const taskbarFallbackResult: SeamlessFrameResult = {
						width: w,
						height: h,
						taskbarTopY,
						wallpaperColor: { r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 },
						opaquePixelCount,
						transparentPixelCount: pixelCount - opaquePixelCount,
						mode: 'mask',
						usedWindowRects: false,
						windowRectCount: sortedRects.length,
						safetyFallbackApplied: true,
					};
					this.lastResult = taskbarFallbackResult;
					return taskbarFallbackResult;
				}
				return this.applyRawOpaqueFallback(
					rgba,
					w,
					h,
					taskbarTopY,
					{ r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 },
					sortedRects.length
				);
			}

			const totalWindows = sortedRects.length;
			const clipped: SeamlessClippedWindow[] = new Array(totalWindows);
			for (let rank = 0; rank < totalWindows; rank++) {
				const r = sortedRects[rank];
				const visiblePixelCount = visibleCounts[rank];
				clipped[rank] = {
					hwnd: r.hwnd,
					x: r.x,
					y: r.y,
					width: r.width,
					height: r.height,
					zOrder: r.zOrder,
					stackRank: rank,
					zIndex: totalWindows - rank,
					title: r.title,
					className: r.className,
					active: r.active,
					isTaskbar: r.isTaskbar,
					occluded: visiblePixelCount === 0,
					visiblePixelCount,
				};
			}
			this.clippedWindows = clipped;
			this.zOrderFingerprint = computeSeamlessZOrderFingerprint(sortedRects);

			for (let i = 0; i < pixelCount; i++) {
				rgba[i * 4 + 3] = mask[i];
			}
			const rectResult: SeamlessFrameResult = {
				width: w,
				height: h,
				taskbarTopY: h,
				wallpaperColor: { r: 0, g: 0, b: 0, confidence: 0, sampleCount: 0 },
				opaquePixelCount,
				transparentPixelCount: pixelCount - opaquePixelCount,
				mode: 'mask',
				usedWindowRects: true,
				windowRectCount: sortedRects.length,
				safetyFallbackApplied: false,
			};
			this.lastResult = rectResult;
			return rectResult;
		}

		this.usingWindowRects = false;
		this.clearClippedWindowState();
		const wallpaperColor = detectWallpaperColor(rgba, w, h, taskbarH);

		const wr = wallpaperColor.r;
		const wg = wallpaperColor.g;
		const wb = wallpaperColor.b;
		const nearBlackWallpaper = isNearBlackColor(wr, wg, wb);
		// On pure-black wallpapers (Tiny 10), tighten tolerance so dark-mode UI chrome and
		// dark window borders (#181818-#222222) are not eaten by wallpaper flood-fill.
		const effectiveTolerance = nearBlackWallpaper
			? Math.min(this.tolerance, DARK_WALLPAPER_MAX_TOLERANCE)
			: this.tolerance;
		const tolSq = effectiveTolerance * effectiveTolerance;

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
				if (x < 0 || x >= w || y < 0 || y >= taskbarTopY) return;
				const idx = y * w + x;
				if (visited[idx]) return;
				if (!matchesWallpaper(idx)) return;
				visited[idx] = 1;
				queue[qTail++] = idx;
			};

			// Seed from all four borders of the desktop region above the taskbar.
			if (taskbarTopY > 0) {
				const lastDesktopY = taskbarTopY - 1;
				for (let x = 0; x < w; x++) {
					trySeed(x, 0);
					trySeed(x, lastDesktopY);
				}
				for (let y = 1; y < lastDesktopY; y++) {
					trySeed(0, y);
					trySeed(w - 1, y);
				}
			}

			while (qHead < qTail) {
				const idx = queue[qHead++];
				mask[idx] = 0;
				transparentPixelCount++;

				const x = idx % w;
				const y = (idx - x) / w;

				if (x > 0) {
					const left = idx - 1;
					if (!visited[left] && matchesWallpaper(left)) {
						visited[left] = 1;
						queue[qTail++] = left;
					}
				}
				if (x + 1 < w) {
					const right = idx + 1;
					if (!visited[right] && matchesWallpaper(right)) {
						visited[right] = 1;
						queue[qTail++] = right;
					}
				}
				if (y > 0) {
					const up = idx - w;
					if (!visited[up] && matchesWallpaper(up)) {
						visited[up] = 1;
						queue[qTail++] = up;
					}
				}
				if (y + 1 < taskbarTopY) {
					const down = idx + w;
					if (!visited[down] && matchesWallpaper(down)) {
						visited[down] = 1;
						queue[qTail++] = down;
					}
				}
			}
		} else {
			const desktopPixelLimit = taskbarTopY * w;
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

		// Visibility safety valve:
		// 1) If >98% of the entire frame would be keyed out to transparent/empty, or
		// 2) On a near-black wallpaper where >98% of the desktop area is transparent AND the
		//    bottom taskbar strip has no visible lit UI (blank black boot / mode-switch frame),
		// never render an invisible/black void.
		const transparentRatio = transparentPixelCount / pixelCount;
		const desktopPixelCount = taskbarTopY * w;
		const desktopTransparentRatio =
			desktopPixelCount > 0 ? transparentPixelCount / desktopPixelCount : 1;
		const hasTaskbar = taskbarH > 0 && hasVisibleTaskbarPixels(rgba, w, h, taskbarTopY);

		if (
			transparentRatio > SAFETY_VALVE_TRANSPARENT_RATIO ||
			(nearBlackWallpaper && desktopTransparentRatio > SAFETY_VALVE_TRANSPARENT_RATIO && !hasTaskbar)
		) {
			if (hasTaskbar) {
				// Live dark-wallpaper desktop (e.g. Tiny 10) with a visible taskbar and no open windows:
				// preserve the bottom taskbar strip + any non-black desktop UI pixels.
				mask.fill(255, desktopPixelCount, pixelCount);
				let opaquePixelCount = 0;
				for (let i = 0; i < pixelCount; i++) {
					if (i < desktopPixelCount && mask[i] === 0) {
						const off = i * 4;
						if (rgba[off] > 18 || rgba[off + 1] > 18 || rgba[off + 2] > 18) {
							mask[i] = 255;
						}
					}
					const a = mask[i];
					rgba[i * 4 + 3] = a;
					if (a > 0) opaquePixelCount++;
				}
				const safeTaskbarResult: SeamlessFrameResult = {
					width: w,
					height: h,
					taskbarTopY,
					wallpaperColor,
					opaquePixelCount,
					transparentPixelCount: pixelCount - opaquePixelCount,
					mode: 'mask',
					usedWindowRects: false,
					windowRectCount: 0,
					safetyFallbackApplied: true,
				};
				this.lastResult = safeTaskbarResult;
				return safeTaskbarResult;
			}

			return this.applyRawOpaqueFallback(rgba, w, h, taskbarTopY, wallpaperColor, 0);
		}

		for (let i = 0; i < pixelCount; i++) {
			rgba[i * 4 + 3] = mask[i];
		}

		const result: SeamlessFrameResult = {
			width: w,
			height: h,
			taskbarTopY,
			wallpaperColor,
			opaquePixelCount: pixelCount - transparentPixelCount,
			transparentPixelCount,
			mode: 'mask',
			usedWindowRects: false,
			windowRectCount: 0,
			safetyFallbackApplied: false,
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
		if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
		const px = Math.floor(x);
		const py = Math.floor(y);
		if (px < 0 || py < 0 || px >= this.width || py >= this.height) return false;
		if (this.mode === 'full') return true;
		if (!this.usingWindowRects && py >= this.taskbarTopY) return true;
		return this.alphaMask[py * this.width + px] > 0;
	}

	/**
	 * Returns the frontmost clipped guest window owning guest pixel (x, y), or null when
	 * not in window-rect mode or when the pixel is transparent / outside the framebuffer.
	 */
	getWindowAt(x: number, y: number): SeamlessClippedWindow | null {
		if (!this.usingWindowRects || this.mode === 'full') return null;
		if (this.width <= 0 || this.height <= 0) return null;
		if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
		const px = Math.floor(x);
		const py = Math.floor(y);
		if (px < 0 || py < 0 || px >= this.width || py >= this.height) return null;
		const rank = this.windowOwnerMask[py * this.width + px];
		if (rank < 0 || rank >= this.clippedWindows.length) return null;
		return this.clippedWindows[rank];
	}

	/**
	 * Hit-test in normalized [0..1] display coordinates.
	 */
	isOpaqueAtNormalized(nx: number, ny: number): boolean {
		if (this.width <= 0 || this.height <= 0) return false;
		if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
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
	 * Returns the frontmost clipped guest window under a host pointer client coordinate.
	 */
	getWindowAtClientPoint(clientX: number, clientY: number, rect: RectLike): SeamlessClippedWindow | null {
		const pt = clientPointToGuestPixel(clientX, clientY, rect, this.width, this.height);
		if (!pt) return null;
		return this.getWindowAt(pt.x, pt.y);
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

// ---------------------------------------------------------------------------
// Full-bleed multi-monitor native-resolution seamless geometry & host payload
// formatting (zero chroma-key wallpaper tearing).
// ---------------------------------------------------------------------------

export const HOST_WINDOW_FLAG_VISIBLE = 1 << 0;
export const HOST_WINDOW_FLAG_MINIMIZED = 1 << 1;
export const HOST_WINDOW_FLAG_MAXIMIZED = 1 << 2;
export const HOST_WINDOW_FLAG_FOCUSED = 1 << 3;
export const HOST_WINDOW_FLAG_LINUX_HOST = 1 << 4;

export const HOST_EXEC_PREFIX = 'host-exec:';

export interface MonitorRect {
	x: number;
	y: number;
	width: number;
	height: number;
	primary?: boolean;
	name?: string;
}

export interface VirtualMonitorBounds {
	x: number;
	y: number;
	width: number;
	height: number;
	alignedWidth: number;
	alignedHeight: number;
	monitorCount: number;
	primaryIndex: number;
}

export interface FullBleedSeamlessGeometry {
	bounds: VirtualMonitorBounds;
	guestWidth: number;
	guestHeight: number;
	scale: 1;
	offsetX: number;
	offsetY: number;
	chromaKeyEnabled: false;
	wallpaperPreserved: true;
}

export interface HostWindowPayload {
	hostWid: number;
	title: string;
	x: number;
	y: number;
	w: number;
	h: number;
	flags: number;
}

export interface HostShortcutPayload {
	id: string;
	name: string;
	exec: string;
	icon: string;
}

export interface HostSeamlessPayload {
	version: 1;
	seq: number;
	enabled: boolean;
	virtualBounds: VirtualMonitorBounds;
	windows: HostWindowPayload[];
	shortcuts: HostShortcutPayload[];
}

/**
 * Computes the union bounding box spanning all active host monitors at native
 * resolution, including negative offsets for monitors arranged left/above primary.
 */
export function computeVirtualMonitorBounds(
	monitors: readonly MonitorRect[],
	fallbackWidth = 1280,
	fallbackHeight = 720
): VirtualMonitorBounds {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	let validCount = 0;
	let primaryIndex = 0;
	let sawPrimary = false;

	for (let i = 0; i < monitors.length; i++) {
		const m = monitors[i];
		if (
			!m ||
			!Number.isFinite(m.x) ||
			!Number.isFinite(m.y) ||
			!Number.isFinite(m.width) ||
			!Number.isFinite(m.height) ||
			m.width <= 0 ||
			m.height <= 0
		) {
			continue;
		}
		const mx = Math.round(m.x);
		const my = Math.round(m.y);
		const mw = Math.round(m.width);
		const mh = Math.round(m.height);
		if (mx < minX) minX = mx;
		if (my < minY) minY = my;
		if (mx + mw > maxX) maxX = mx + mw;
		if (my + mh > maxY) maxY = my + mh;
		if (!sawPrimary && m.primary) {
			primaryIndex = validCount;
			sawPrimary = true;
		}
		validCount++;
	}

	if (validCount === 0) {
		const w = Math.max(GUEST_DISPLAY_MIN_WIDTH, Math.round(Number.isFinite(fallbackWidth) ? fallbackWidth : 1280));
		const h = Math.max(GUEST_DISPLAY_MIN_HEIGHT, Math.round(Number.isFinite(fallbackHeight) ? fallbackHeight : 720));
		return {
			x: 0,
			y: 0,
			width: w,
			height: h,
			alignedWidth: Math.ceil(w / 8) * 8,
			alignedHeight: Math.ceil(h / 2) * 2,
			monitorCount: 1,
			primaryIndex: 0,
		};
	}

	const width = Math.max(1, maxX - minX);
	const height = Math.max(1, maxY - minY);
	const alignedWidth = Math.max(GUEST_DISPLAY_MIN_WIDTH, Math.ceil(width / 8) * 8);
	const alignedHeight = Math.max(GUEST_DISPLAY_MIN_HEIGHT, Math.ceil(height / 2) * 2);

	return {
		x: minX,
		y: minY,
		width,
		height,
		alignedWidth,
		alignedHeight,
		monitorCount: validCount,
		primaryIndex,
	};
}

/**
 * Returns full-bleed multi-monitor native-resolution geometry for seamless mode
 * with chroma-keying disabled so the guest wallpaper is never torn apart.
 */
export function computeFullBleedSeamlessGeometry(
	monitors: readonly MonitorRect[],
	fallbackWidth = 1280,
	fallbackHeight = 720
): FullBleedSeamlessGeometry {
	const bounds = computeVirtualMonitorBounds(monitors, fallbackWidth, fallbackHeight);
	return {
		bounds,
		guestWidth: bounds.alignedWidth,
		guestHeight: bounds.alignedHeight,
		scale: 1,
		offsetX: bounds.x,
		offsetY: bounds.y,
		chromaKeyEnabled: false,
		wallpaperPreserved: true,
	};
}

/**
 * Formats a host window record into the cross-edition SeamlessBridge payload shape.
 */
export function formatHostWindowPayload(win: {
	wid: number;
	title: string;
	x: number;
	y: number;
	w: number;
	h: number;
	visible?: boolean;
	minimized?: boolean;
	maximized?: boolean;
	focused?: boolean;
	linuxHost?: boolean;
}): HostWindowPayload {
	let flags = 0;
	if (win.visible !== false) flags |= HOST_WINDOW_FLAG_VISIBLE;
	if (win.minimized) flags |= HOST_WINDOW_FLAG_MINIMIZED;
	if (win.maximized) flags |= HOST_WINDOW_FLAG_MAXIMIZED;
	if (win.focused) flags |= HOST_WINDOW_FLAG_FOCUSED;
	if (win.linuxHost !== false) flags |= HOST_WINDOW_FLAG_LINUX_HOST;

	return {
		hostWid: Math.max(0, Math.floor(Number.isFinite(win.wid) ? win.wid : 0)),
		title: String(win.title ?? ''),
		x: Math.round(Number.isFinite(win.x) ? win.x : 0),
		y: Math.round(Number.isFinite(win.y) ? win.y : 0),
		w: Math.max(0, Math.round(Number.isFinite(win.w) ? win.w : 0)),
		h: Math.max(0, Math.round(Number.isFinite(win.h) ? win.h : 0)),
		flags,
	};
}

/**
 * Formats a host desktop shortcut into the cross-edition SeamlessBridge payload shape.
 */
export function formatHostShortcutPayload(shortcut: {
	id: string;
	name: string;
	exec: string;
	icon?: string;
}): HostShortcutPayload {
	const id = String(shortcut.id ?? '').trim();
	const name = String(shortcut.name ?? '').trim();
	const exec = String(shortcut.exec ?? '').trim();
	const icon = String(shortcut.icon ?? '').trim();
	return { id, name, exec, icon };
}

/**
 * Formats a validated shortcut ID into a `host-exec:<id>` launch target.
 */
export function formatHostExecTarget(id: string): string {
	return `${HOST_EXEC_PREFIX}${String(id ?? '').trim()}`;
}

/**
 * Extracts a safe shortcut ID from a `host-exec:<id>` launch target, or null if
 * the prefix is missing or the ID contains path traversal / unsafe characters.
 */
export function parseHostExecTarget(target: string): string | null {
	if (typeof target !== 'string' || !target.startsWith(HOST_EXEC_PREFIX)) {
		return null;
	}
	const id = target.slice(HOST_EXEC_PREFIX.length);
	if (!id || id.length > 128) return null;
	if (!/^[a-zA-Z0-9._-]+$/.test(id) || id === '.' || id === '..' || id.includes('..')) {
		return null;
	}
	return id;
}

/**
 * Builds a complete host-to-guest seamless snapshot payload combining virtual
 * monitor geometry, live host windows, and merged desktop shortcuts.
 */
export function buildHostSeamlessPayload(options: {
	seq: number;
	enabled: boolean;
	monitors: readonly MonitorRect[];
	windows: readonly HostWindowPayload[];
	shortcuts: readonly HostShortcutPayload[];
}): HostSeamlessPayload {
	return {
		version: 1,
		seq: Math.max(0, Math.floor(Number.isFinite(options.seq) ? options.seq : 0)),
		enabled: Boolean(options.enabled),
		virtualBounds: computeVirtualMonitorBounds(options.monitors),
		windows: options.windows.map((w) => ({ ...w })),
		shortcuts: options.shortcuts.map((s) => ({ ...s })),
	};
}
