// Pure window sizing, screen clamping, and guest canvas fitting math for vibeBox.
// Shared between the VM runtime window, the isolated vibeDOS host page, and unit tests.

export interface DesktopWorkarea {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface CrtDisplaySize {
	width: number;
	height: number;
	aspectCorrected: boolean;
}

export interface ClampedWindowBoundsParams {
	guestWidth: number;
	guestHeight: number;
	chromeWidth: number;
	chromeHeight: number;
	workarea: DesktopWorkarea;
	scaleFactor?: number;
	margin?: number;
	minWidth?: number;
	minHeight?: number;
	currentLeft?: number;
	currentTop?: number;
	cascadeOffset?: number;
}

export interface ClampedWindowBounds {
	outerWidth: number;
	outerHeight: number;
	viewportWidth: number;
	viewportHeight: number;
	left: number;
	top: number;
	fitScale: number;
	clamped: boolean;
}

export interface AlignedLaunchBoundsParams extends ClampedWindowBoundsParams {
	dynamicResize: boolean;
	autoResizeLimits?: GuestAutoResizeLimits;
}

export interface AlignedLaunchBounds extends ClampedWindowBounds {
	alignedGuestWidth: number;
	alignedGuestHeight: number;
}

export interface GuestAutoResizeLimits {
	minWidth?: number;
	minHeight?: number;
	maxWidth?: number;
	maxHeight?: number;
}

export interface GuestDisplaySize {
	width: number;
	height: number;
}

export type GuestCanvasFitMode = 'fit' | 'fixed' | 'fill';

export interface GuestCanvasFit {
	cssWidth: number;
	cssHeight: number;
	scale: number;
	objectFit: 'contain' | 'fill';
	allowScroll: boolean;
	crtWidth: number;
	crtHeight: number;
}

export const AUTO_RESIZE_MIN_WIDTH = 640;
export const AUTO_RESIZE_MIN_HEIGHT = 480;
export const AUTO_RESIZE_MAX_WIDTH = 2560;
export const AUTO_RESIZE_MAX_HEIGHT = 1600;

/**
 * Aspect-corrects legacy 200-line CGA/EGA modes (640x200 / 320x200 -> 640x400)
 * and 320x240 -> 640x480 so retro desktops never squash vertically, while keeping
 * standard VGA/SVGA modes (720x400, 640x480, 800x600, 1024x768, etc.) 1:1.
 */
export function getCrtDisplaySize(nativeW: number, nativeH: number): CrtDisplaySize {
	const w = Math.max(1, Math.round(Number.isFinite(nativeW) ? nativeW : 640));
	const h = Math.max(1, Math.round(Number.isFinite(nativeH) ? nativeH : 480));
	if (w === 640 && h === 200) {
		return { width: 640, height: 400, aspectCorrected: true };
	}
	if (w === 320 && h === 200) {
		return { width: 320, height: 200, aspectCorrected: false };
	}
	if (w === 320 && h === 240) {
		return { width: 640, height: 480, aspectCorrected: false };
	}
	return { width: w, height: h, aspectCorrected: false };
}

export interface DesktopResizeBoundsInput {
	edge: 'left' | 'right' | 'top' | 'bottom' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
	left: number;
	top: number;
	width: number;
	height: number;
	dx: number;
	dy: number;
	minWidth: number;
	minHeight: number;
	workarea: { left: number; top: number; right: number; bottom: number };
	viewportWidth: number;
	viewportHeight: number;
	constrainWidth?: (desired: number, maxAllowed: number) => number;
	constrainHeight?: (desired: number, maxAllowed: number) => number;
}

export interface DesktopResizeBoundsResult {
	left: number;
	top: number;
	width: number;
	height: number;
}

/**
 * Pure 8-edge desktop window resize calculation that keeps the opposite anchor
 * edge (right = left + width for West drags, bottom = top + height for North
 * drags, left for East drags, top for South drags) pinned to the exact pixel,
 * even when hitting min-size or workarea bounds.
 */
export function computeDesktopResizeBounds(input: DesktopResizeBoundsInput): DesktopResizeBoundsResult {
	const startLeft = Math.round(input.left);
	const startTop = Math.round(input.top);
	const startWidth = Math.max(1, Math.round(input.width));
	const startHeight = Math.max(1, Math.round(input.height));
	const anchorRight = startLeft + startWidth;
	const anchorBottom = startTop + startHeight;

	const fromLeft = input.edge.includes('left');
	const fromRight = input.edge.includes('right');
	const fromTop = input.edge.includes('top');
	const fromBottom = input.edge.includes('bottom');

	const desktopWidth = Math.max(1, Math.round(input.viewportWidth - input.workarea.left - input.workarea.right));
	const desktopHeight = Math.max(1, Math.round(input.viewportHeight - input.workarea.top - input.workarea.bottom));

	const effMinW = Math.min(startWidth, Math.max(1, Math.round(input.minWidth)));
	const effMinH = Math.min(startHeight, Math.max(1, Math.round(input.minHeight)));

	let newWidth = startWidth;
	if (fromLeft || fromRight) {
		const desiredWidth = Math.round(fromLeft ? startWidth - input.dx : startWidth + input.dx);
		const edgeMaxW = fromLeft
			? anchorRight - Math.min(Math.round(input.workarea.left), startLeft)
			: Math.max(Math.round(input.viewportWidth - input.workarea.right), anchorRight) - startLeft;
		const maxW = Math.max(startWidth, Math.min(desktopWidth, edgeMaxW));
		if (input.constrainWidth) {
			newWidth = Math.round(input.constrainWidth(desiredWidth, maxW));
		} else {
			newWidth = Math.min(Math.max(effMinW, desiredWidth), maxW);
		}
		newWidth = Math.min(Math.max(effMinW, newWidth), maxW);
	}

	let newHeight = startHeight;
	if (fromTop || fromBottom) {
		const desiredHeight = Math.round(fromTop ? startHeight - input.dy : startHeight + input.dy);
		const edgeMaxH = fromTop
			? anchorBottom - Math.min(Math.round(input.workarea.top), startTop)
			: Math.max(Math.round(input.viewportHeight - input.workarea.bottom), anchorBottom) - startTop;
		const maxH = Math.max(startHeight, Math.min(desktopHeight, edgeMaxH));
		if (input.constrainHeight) {
			newHeight = Math.round(input.constrainHeight(desiredHeight, maxH));
		} else {
			newHeight = Math.min(Math.max(effMinH, desiredHeight), maxH);
		}
		newHeight = Math.min(Math.max(effMinH, newHeight), maxH);
	}

	const nextLeft = fromLeft ? anchorRight - newWidth : startLeft;
	const nextTop = fromTop ? anchorBottom - newHeight : startTop;
	return { left: nextLeft, top: nextTop, width: newWidth, height: newHeight };
}

/**
 * Computes outer window size and position for a guest display + window chrome,
 * strictly clamped inside the desktop workarea while preserving the guest's
 * exact aspect ratio when downscaling is needed.
 */
export function computeClampedWindowBounds(params: ClampedWindowBoundsParams): ClampedWindowBounds {
	const workLeft = Number.isFinite(params.workarea.left) ? Math.round(params.workarea.left) : 0;
	const workTop = Number.isFinite(params.workarea.top) ? Math.round(params.workarea.top) : 0;
	const workW = Math.max(1, Math.floor(Number.isFinite(params.workarea.width) ? params.workarea.width : 1024));
	const workH = Math.max(1, Math.floor(Number.isFinite(params.workarea.height) ? params.workarea.height : 768));

	const chromeW = Math.max(0, Math.round(Number.isFinite(params.chromeWidth) ? params.chromeWidth : 0));
	const chromeH = Math.max(0, Math.round(Number.isFinite(params.chromeHeight) ? params.chromeHeight : 0));
	const scaleFactor = Number.isFinite(params.scaleFactor) && (params.scaleFactor ?? 0) > 0 ? params.scaleFactor! : 1;
	const margin = Number.isFinite(params.margin) && (params.margin ?? -1) >= 0 ? Math.round(params.margin!) : 12;

	const crt = getCrtDisplaySize(params.guestWidth, params.guestHeight);
	const desiredGuestW = Math.max(1, Math.round(crt.width * scaleFactor));
	const desiredGuestH = Math.max(1, Math.round(crt.height * scaleFactor));

	// Leave a small breathing margin when the workarea has room, but never exceed workW x workH.
	const marginTotalW = workW > 480 ? Math.min(margin * 2, workW - 420) : 0;
	const marginTotalH = workH > 360 ? Math.min(margin * 2, workH - 320) : 0;
	const maxOuterW = Math.max(1, workW - marginTotalW);
	const maxOuterH = Math.max(1, workH - marginTotalH);

	const maxGuestW = Math.max(1, maxOuterW - chromeW);
	const maxGuestH = Math.max(1, maxOuterH - chromeH);

	const fitScale = Math.min(1, maxGuestW / desiredGuestW, maxGuestH / desiredGuestH);
	const viewportWidth = Math.max(1, Math.min(maxGuestW, Math.round(desiredGuestW * fitScale)));
	const viewportHeight = Math.max(1, Math.min(maxGuestH, Math.round(desiredGuestH * fitScale)));

	const reqMinW = Number.isFinite(params.minWidth) ? Math.max(1, Math.round(params.minWidth!)) : 320;
	const reqMinH = Number.isFinite(params.minHeight) ? Math.max(1, Math.round(params.minHeight!)) : 240;
	const effMinW = Math.min(workW, maxOuterW, reqMinW);
	const effMinH = Math.min(workH, maxOuterH, reqMinH);

	const outerWidth = Math.min(workW, maxOuterW, Math.max(effMinW, viewportWidth + chromeW));
	const outerHeight = Math.min(workH, maxOuterH, Math.max(effMinH, viewportHeight + chromeH));

	const cascade = Number.isFinite(params.cascadeOffset) ? Math.round(params.cascadeOffset!) : 0;
	const centeredLeft = workLeft + Math.round((workW - outerWidth) / 2) + cascade;
	const centeredTop = workTop + Math.round((workH - outerHeight) / 2) + cascade;

	const rawLeft =
		typeof params.currentLeft === 'number' && Number.isFinite(params.currentLeft)
			? params.currentLeft
			: centeredLeft;
	const rawTop =
		typeof params.currentTop === 'number' && Number.isFinite(params.currentTop)
			? params.currentTop
			: centeredTop;

	const maxLeft = workLeft + Math.max(0, workW - outerWidth);
	const maxTop = workTop + Math.max(0, workH - outerHeight);
	const left = Math.round(Math.min(maxLeft, Math.max(workLeft, rawLeft)));
	const top = Math.round(Math.min(maxTop, Math.max(workTop, rawTop)));

	return {
		outerWidth,
		outerHeight,
		viewportWidth,
		viewportHeight,
		left,
		top,
		fitScale,
		clamped: fitScale < 1,
	};
}

/**
 * Computes launch window bounds with exact 1:1 viewport-to-guest parity.
 * For dynamic-resize guests, floor-aligns the viewport width to a multiple of 8
 * and height to a multiple of 2 so outerWidth = alignedW + chromeWidth and
 * outerHeight = alignedH + chromeHeight fit inside the workarea with zero slack.
 */
export function computeAlignedLaunchBounds(params: AlignedLaunchBoundsParams): AlignedLaunchBounds {
	if (!params.dynamicResize) {
		const bounds = computeClampedWindowBounds(params);
		return {
			...bounds,
			alignedGuestWidth: bounds.viewportWidth,
			alignedGuestHeight: bounds.viewportHeight,
		};
	}

	const workLeft = Number.isFinite(params.workarea.left) ? Math.round(params.workarea.left) : 0;
	const workTop = Number.isFinite(params.workarea.top) ? Math.round(params.workarea.top) : 0;
	const workW = Math.max(1, Math.floor(Number.isFinite(params.workarea.width) ? params.workarea.width : 1024));
	const workH = Math.max(1, Math.floor(Number.isFinite(params.workarea.height) ? params.workarea.height : 768));

	const chromeW = Math.max(0, Math.round(Number.isFinite(params.chromeWidth) ? params.chromeWidth : 0));
	const chromeH = Math.max(0, Math.round(Number.isFinite(params.chromeHeight) ? params.chromeHeight : 0));
	const scaleFactor = Number.isFinite(params.scaleFactor) && (params.scaleFactor ?? 0) > 0 ? params.scaleFactor! : 1;
	const margin = Number.isFinite(params.margin) && (params.margin ?? -1) >= 0 ? Math.round(params.margin!) : 12;

	const crt = getCrtDisplaySize(params.guestWidth, params.guestHeight);
	const desiredGuestW = Math.max(1, Math.round(crt.width * scaleFactor));
	const desiredGuestH = Math.max(1, Math.round(crt.height * scaleFactor));

	const marginTotalW = workW > 480 ? Math.min(margin * 2, workW - 420) : 0;
	const marginTotalH = workH > 360 ? Math.min(margin * 2, workH - 320) : 0;
	const maxOuterW = Math.max(1, workW - marginTotalW);
	const maxOuterH = Math.max(1, workH - marginTotalH);

	const maxGuestW = Math.max(1, maxOuterW - chromeW);
	const maxGuestH = Math.max(1, maxOuterH - chromeH);
	const maxAlignedW = maxGuestW >= 8 ? Math.floor(maxGuestW / 8) * 8 : maxGuestW;
	const maxAlignedH = maxGuestH >= 2 ? Math.floor(maxGuestH / 2) * 2 : maxGuestH;

	const fitScale = Math.min(1, maxGuestW / desiredGuestW, maxGuestH / desiredGuestH);
	const rawVpW = Math.max(1, Math.min(maxGuestW, Math.floor(desiredGuestW * fitScale)));
	const rawVpH = Math.max(1, Math.min(maxGuestH, Math.floor(desiredGuestH * fitScale)));

	const limitMaxW = Math.min(
		maxAlignedW,
		params.autoResizeLimits?.maxWidth !== undefined
			? Math.max(8, Math.floor(params.autoResizeLimits.maxWidth / 8) * 8)
			: Math.floor(AUTO_RESIZE_MAX_WIDTH / 8) * 8
	);
	const limitMaxH = Math.min(
		maxAlignedH,
		params.autoResizeLimits?.maxHeight !== undefined
			? Math.max(2, Math.floor(params.autoResizeLimits.maxHeight / 2) * 2)
			: Math.floor(AUTO_RESIZE_MAX_HEIGHT / 2) * 2
	);
	const canFitMin =
		maxAlignedW >= (params.autoResizeLimits?.minWidth ?? AUTO_RESIZE_MIN_WIDTH) &&
		maxAlignedH >= (params.autoResizeLimits?.minHeight ?? AUTO_RESIZE_MIN_HEIGHT);

	const autoTarget = canFitMin
		? computeGuestAutoResizeTarget(rawVpW, rawVpH, {
				minWidth: params.autoResizeLimits?.minWidth ?? AUTO_RESIZE_MIN_WIDTH,
				minHeight: params.autoResizeLimits?.minHeight ?? AUTO_RESIZE_MIN_HEIGHT,
				maxWidth: limitMaxW,
				maxHeight: limitMaxH,
			})
		: null;

	let alignedGuestWidth = autoTarget ? autoTarget.width : maxGuestW >= 8 ? Math.max(8, Math.floor(rawVpW / 8) * 8) : rawVpW;
	let alignedGuestHeight = autoTarget ? autoTarget.height : maxGuestH >= 2 ? Math.max(2, Math.floor(rawVpH / 2) * 2) : rawVpH;
	alignedGuestWidth = Math.min(alignedGuestWidth, maxAlignedW);
	alignedGuestHeight = Math.min(alignedGuestHeight, maxAlignedH);

	const outerWidth = Math.min(workW, alignedGuestWidth + chromeW);
	const outerHeight = Math.min(workH, alignedGuestHeight + chromeH);

	const cascade = Number.isFinite(params.cascadeOffset) ? Math.round(params.cascadeOffset!) : 0;
	const centeredLeft = workLeft + Math.round((workW - outerWidth) / 2) + cascade;
	const centeredTop = workTop + Math.round((workH - outerHeight) / 2) + cascade;

	const rawLeft =
		typeof params.currentLeft === 'number' && Number.isFinite(params.currentLeft)
			? params.currentLeft
			: centeredLeft;
	const rawTop =
		typeof params.currentTop === 'number' && Number.isFinite(params.currentTop)
			? params.currentTop
			: centeredTop;

	const maxLeft = workLeft + Math.max(0, workW - outerWidth);
	const maxTop = workTop + Math.max(0, workH - outerHeight);
	const left = Math.round(Math.min(maxLeft, Math.max(workLeft, rawLeft)));
	const top = Math.round(Math.min(maxTop, Math.max(workTop, rawTop)));

	return {
		outerWidth,
		outerHeight,
		viewportWidth: alignedGuestWidth,
		viewportHeight: alignedGuestHeight,
		alignedGuestWidth,
		alignedGuestHeight,
		left,
		top,
		fitScale,
		clamped: alignedGuestWidth < desiredGuestW || alignedGuestHeight < desiredGuestH,
	};
}

/**
 * Computes a clean, hardware-aligned SVGA/VBE guest resolution for an inner viewport.
 * Floor-aligns width to a multiple of 8 and height to a multiple of 2 so the guest
 * never overflows the viewport, clamped to valid SVGA/VBE limits (default 640x480..2560x1600).
 */
export function computeGuestAutoResizeTarget(
	viewportWidth: number,
	viewportHeight: number,
	limits?: GuestAutoResizeLimits
): GuestDisplaySize | null {
	if (
		!Number.isFinite(viewportWidth) ||
		!Number.isFinite(viewportHeight) ||
		viewportWidth < 320 ||
		viewportHeight < 200
	) {
		return null;
	}
	const minW = Math.max(320, Math.floor((limits?.minWidth ?? AUTO_RESIZE_MIN_WIDTH) / 8) * 8);
	const minH = Math.max(200, Math.floor((limits?.minHeight ?? AUTO_RESIZE_MIN_HEIGHT) / 2) * 2);
	const maxW = Math.max(minW, Math.floor((limits?.maxWidth ?? AUTO_RESIZE_MAX_WIDTH) / 8) * 8);
	const maxH = Math.max(minH, Math.floor((limits?.maxHeight ?? AUTO_RESIZE_MAX_HEIGHT) / 2) * 2);

	const flooredW = Math.floor(viewportWidth / 8) * 8;
	const flooredH = Math.floor(viewportHeight / 2) * 2;
	const width = Math.max(minW, Math.min(maxW, flooredW));
	const height = Math.max(minH, Math.min(maxH, flooredH));
	return { width, height };
}

/**
 * Computes the CSS display box and object-fit for a guest canvas inside a viewport.
 * In 'fit' mode, scales uniformly (both downscaling and upscaling) to fit the viewport
 * while preserving the exact guest aspect ratio (never stretches, never overflows).
 */
export function computeGuestCanvasFit(
	viewportWidth: number,
	viewportHeight: number,
	nativeWidth: number,
	nativeHeight: number,
	mode: GuestCanvasFitMode,
	fixedScale = 1
): GuestCanvasFit {
	const crt = getCrtDisplaySize(nativeWidth, nativeHeight);
	const vpW = Math.max(1, Math.round(Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : crt.width));
	const vpH = Math.max(1, Math.round(Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : crt.height));

	if (mode === 'fill') {
		return {
			cssWidth: vpW,
			cssHeight: vpH,
			scale: Math.min(vpW / crt.width, vpH / crt.height),
			objectFit: 'fill',
			allowScroll: false,
			crtWidth: crt.width,
			crtHeight: crt.height,
		};
	}

	const objectFit: 'contain' | 'fill' = crt.aspectCorrected ? 'fill' : 'contain';

	if (mode === 'fit') {
		// Snap to exact 1:1 pixels when the viewport differs only by 8x2 dynamic resize alignment slack
		// so HD guests never stretch by 1-7 pixels and blur.
		if (
			crt.width <= vpW &&
			crt.height <= vpH &&
			vpW - crt.width <= 8 &&
			vpH - crt.height <= 4
		) {
			return {
				cssWidth: crt.width,
				cssHeight: crt.height,
				scale: 1,
				objectFit,
				allowScroll: false,
				crtWidth: crt.width,
				crtHeight: crt.height,
			};
		}
		const scale = Math.min(vpW / crt.width, vpH / crt.height);
		const cssWidth = Math.max(1, Math.min(vpW, Math.round(crt.width * scale)));
		const cssHeight = Math.max(1, Math.min(vpH, Math.round(crt.height * scale)));
		return {
			cssWidth,
			cssHeight,
			scale,
			objectFit,
			allowScroll: false,
			crtWidth: crt.width,
			crtHeight: crt.height,
		};
	}

	const factor = Math.max(0.5, Number.isFinite(fixedScale) && fixedScale > 0 ? fixedScale : 1);
	const allowScroll = factor > 1;
	const scale = allowScroll ? factor : Math.min(factor, vpW / crt.width, vpH / crt.height);
	const cssWidth = Math.max(1, Math.round(crt.width * scale));
	const cssHeight = Math.max(1, Math.round(crt.height * scale));
	return {
		cssWidth,
		cssHeight,
		scale,
		objectFit,
		allowScroll,
		crtWidth: crt.width,
		crtHeight: crt.height,
	};
}

/**
 * Returns true when the guest OS has a dynamic display mode-set path (VMMDev / Bochs VBE
 * Guest Additions, e.g. Win NT 4.0, XP+, Linux, or live Win3.1 SVGA256 resize) that can
 * change its own framebuffer resolution on requestGuestResize. Fixed-resolution guests (Windows
 * 1.01, Win 95/98/ME, NT 3.x, Win 2000 4bpp VGA, tinyvista, tiny7, ReactOS) stay at their
 * VGA/SVGA resolution and scale smoothly via 'fit' when the user resizes or maximizes the
 * vibeBox window.
 */
export function guestSupportsDynamicResize(osFamily: string, presetKey?: string): boolean {
	if (osFamily === 'win95' || osFamily === 'win98' || osFamily === 'reactos') {
		return false;
	}
	if (presetKey && /wince|winnt3|win2k|winxp-x64|win101|win30|win95|win98|winme|tinyvista|tiny7|reactos/i.test(presetKey)) {
		return false;
	}
	return true;
}

/**
 * Returns the deterministic initial display resolution for a vibeBox preset.
 * Modern SVGA/VBE/VBoxSVGA Windows presets target 1024x768; legacy planar VGA,
 * WinCE, and early presets keep their hardware-safe default modes.
 */
export function getDefaultPresetDisplaySize(osFamily: string, presetKey?: string): GuestDisplaySize {
	const key = presetKey ?? '';
	if (/wince100|wince10(?:$|[^0-9])/i.test(key)) return { width: 480, height: 240 };
	if (/wince200|wince20(?:$|[^0-9])/i.test(key)) return { width: 640, height: 480 };
	if (/wince2(?:11|12)|wince21(?:$|[^0-9])/i.test(key)) return { width: 320, height: 200 };
	if (/wince/i.test(key)) return { width: 800, height: 600 };
	if (/win101/i.test(key)) return { width: 640, height: 350 };
	if (/win203|winnt31|winme/i.test(key)) return { width: 640, height: 480 };
	if (/win30|tinyvista/i.test(key)) return { width: 800, height: 600 };
	if (
		/win31|win95|win98|winnt35|winnt4|win2k|winxp|reactos|tiny7|tiny81|tiny10|tiny11/i.test(key)
	) {
		return { width: 1024, height: 768 };
	}
	if (osFamily === 'win95' || osFamily === 'win98' || osFamily === 'win2k' || osFamily === 'winxp' || osFamily === 'win10') {
		return { width: 1024, height: 768 };
	}
	return guestSupportsDynamicResize(osFamily, presetKey)
		? { width: 1024, height: 768 }
		: { width: 640, height: 480 };
}

export interface GuestScaleModeInput {
	osFamily: string;
	presetKey?: string;
	scaledMode: boolean;
	seamlessMode: boolean;
	autoResizeGuest: boolean;
	overflowsViewport: boolean;
}

/**
 * Resolves the effective canvas scaling mode for a vibeBox VM viewport.
 * When Auto-resize Guest Display is enabled, both fixed-resolution guests (DOS, Win 1.x-ME,
 * NT 3/4) and dynamic guests (WinXP/7/8.1/10/11) use 'fit' so the live canvas scales
 * immediately (0 ms CSS fit) on every resize frame; dynamic guests also send a VMMDev
 * mode-set hint and snap to 1:1 native resolution once Explorer/DWM finishes resizing.
 */
export function resolveGuestCanvasScaleMode(input: GuestScaleModeInput): GuestCanvasFitMode {
	if (input.scaledMode && !input.seamlessMode) return 'fill';
	if (input.seamlessMode || input.overflowsViewport || input.autoResizeGuest) {
		return 'fit';
	}
	return 'fixed';
}

/** Clean debounce delay (ms) after window resize motion settles before sending a guest mode-set. */
export const GUEST_RESIZE_HINT_INTERVAL_MS = 80;

/** Minimum cooldown (ms) between automatic guest resize hints triggered by guest geometry changes. */
export const GUEST_RESIZE_AUTO_COOLDOWN_MS = 1500;

/** Backoff window (ms) after a guest rejects or reverts an automatic resize target. */
export const GUEST_RESIZE_TARGET_BACKOFF_MS = 15000;

/** Rolling window (ms) for detecting rapid resize ping-pong between host and guest. */
export const GUEST_RESIZE_OSCILLATION_WINDOW_MS = 10000;

/** Maximum automatic resize requests allowed within the rolling oscillation window. */
export const GUEST_RESIZE_MAX_AUTO_PER_WINDOW = 2;

export interface GuestResizeTarget {
	width: number;
	height: number;
}

/**
 * Tracks automatic host-to-guest display resize requests and guest-reported size changes
 * to prevent ping-pong loops (for example Win 3.1 toggling between 1096x618 and 1024x768).
 */
export class GuestResizeLoopGuard {
	private lastRequested: GuestResizeTarget | null = null;
	private lastRequestedAt = 0;
	private lastMatchedTarget: GuestResizeTarget | null = null;
	private blockedTargets = new Map<string, number>();
	private autoRequestTimes: number[] = [];

	private key(w: number, h: number): string {
		return `${Math.round(w)}x${Math.round(h)}`;
	}

	private prune(nowMs: number): void {
		const cutoff = nowMs - GUEST_RESIZE_OSCILLATION_WINDOW_MS;
		while (this.autoRequestTimes.length > 0 && this.autoRequestTimes[0] < cutoff) {
			this.autoRequestTimes.shift();
		}
		for (const [k, until] of this.blockedTargets) {
			if (nowMs >= until) {
				this.blockedTargets.delete(k);
			}
		}
	}

	public matchesTarget(actualW: number, actualH: number, targetW: number, targetH: number): boolean {
		const alignedTargetW = Math.floor(targetW / 8) * 8;
		const alignedTargetH = Math.floor(targetH / 2) * 2;
		const alignedActualW = Math.floor(actualW / 8) * 8;
		const alignedActualH = Math.floor(actualH / 2) * 2;
		if (actualW === targetW && actualH === targetH) return true;
		if (alignedActualW === alignedTargetW && alignedActualH === alignedTargetH) return true;
		return (
			actualW <= alignedTargetW &&
			actualH <= alignedTargetH &&
			alignedTargetW - actualW <= 8 &&
			alignedTargetH - actualH <= 4
		);
	}

	public isBlocked(targetW: number, targetH: number, nowMs: number): boolean {
		this.prune(nowMs);
		const until = this.blockedTargets.get(this.key(targetW, targetH));
		return until !== undefined && nowMs < until;
	}

	public canAutoRequest(targetW: number, targetH: number, nowMs: number): boolean {
		this.prune(nowMs);
		if (this.isBlocked(targetW, targetH, nowMs)) {
			return false;
		}
		if (
			this.lastRequested &&
			this.lastRequested.width === targetW &&
			this.lastRequested.height === targetH &&
			nowMs - this.lastRequestedAt < GUEST_RESIZE_TARGET_BACKOFF_MS
		) {
			return false;
		}
		if (this.lastRequestedAt > 0 && nowMs - this.lastRequestedAt < GUEST_RESIZE_AUTO_COOLDOWN_MS) {
			return false;
		}
		if (this.autoRequestTimes.length >= GUEST_RESIZE_MAX_AUTO_PER_WINDOW) {
			return false;
		}
		return true;
	}

	public recordRequest(targetW: number, targetH: number, nowMs: number, explicit = false): void {
		this.prune(nowMs);
		this.lastRequested = { width: Math.round(targetW), height: Math.round(targetH) };
		this.lastRequestedAt = nowMs;
		this.lastMatchedTarget = null;
		if (!explicit) {
			this.autoRequestTimes.push(nowMs);
		}
	}

	public recordFailure(targetW: number, targetH: number, nowMs: number): void {
		this.prune(nowMs);
		this.blockedTargets.set(this.key(targetW, targetH), nowMs + GUEST_RESIZE_TARGET_BACKOFF_MS);
	}

	/**
	 * Records a guest-reported display size. Returns true if the guest reverted away from
	 * the last requested target (indicating a mode rejection or snap-back loop).
	 */
	public recordGuestSize(actualW: number, actualH: number, nowMs: number): boolean {
		this.prune(nowMs);
		if (!this.lastRequested) return false;
		const matched = this.matchesTarget(actualW, actualH, this.lastRequested.width, this.lastRequested.height);
		if (matched) {
			this.lastMatchedTarget = { ...this.lastRequested };
			return false;
		}
		// Guest had previously adopted the requested target and then snapped back to another mode.
		if (
			this.lastMatchedTarget &&
			this.lastMatchedTarget.width === this.lastRequested.width &&
			this.lastMatchedTarget.height === this.lastRequested.height
		) {
			this.blockedTargets.set(
				this.key(this.lastRequested.width, this.lastRequested.height),
				nowMs + GUEST_RESIZE_TARGET_BACKOFF_MS
			);
			return true;
		}
		return false;
	}

	public reset(): void {
		this.lastRequested = null;
		this.lastRequestedAt = 0;
		this.lastMatchedTarget = null;
		this.blockedTargets.clear();
		this.autoRequestTimes = [];
	}
}

/**
 * Delay before sending a guest resize hint. Maximize, restore, drag-end, and explicit
 * Fit Guest Display go out at once (0 ms); active resize ticks wait for the debounce
 * window so the guest is never spammed on every pixel of drag.
 * The canvas itself is rescaled synchronously on every frame and never waits on this.
 */
export function computeGuestResizeHintDelay(_sinceLastMs: number, immediate: boolean): number {
	if (immediate) return 0;
	return GUEST_RESIZE_HINT_INTERVAL_MS;
}

/**
 * Returns true when an incoming guest mode-set (onScreenSize) should resize the host outer
 * window to match the guest resolution. When auto-resize is enabled for a dynamic guest
 * (such as Windows XP), the host window drives the guest resolution and must never shrink
 * to chase an intermediate or snapshot resolution emitted by the guest during launch.
 */
export function shouldSyncOuterWindowOnGuestResize(input: {
	dynamicGuestResize: boolean;
	autoResizeGuest: boolean;
	userResizedWindow: boolean;
	maximized: boolean;
	fullscreen: boolean;
	seamless: boolean;
	targetRejected?: boolean;
}): boolean {
	if (input.maximized || input.fullscreen || input.seamless || input.userResizedWindow) {
		return false;
	}
	if (input.dynamicGuestResize && input.autoResizeGuest && !input.targetRejected) {
		return false;
	}
	return true;
}

export interface DockInsetMeasurements {
	viewportWidth: number;
	viewportHeight: number;
	cssTop: number;
	cssRight: number;
	cssBottom: number;
	cssLeft: number;
	topPanelHeight?: number;
	bottomDockHeight?: number;
}

/**
 * Resolves the usable desktop workarea by combining CSS workarea variables with
 * live measured top panel and bottom dock heights so VM windows never launch,
 * snap, or maximize behind the dock (keeping guest taskbar/Start visible).
 */
export function resolveDockAwareWorkarea(
	input: DockInsetMeasurements
): DesktopWorkarea & { top: number; right: number; bottom: number; left: number } {
	const vw = Math.max(1, Math.round(Number.isFinite(input.viewportWidth) ? input.viewportWidth : 1280));
	const vh = Math.max(1, Math.round(Number.isFinite(input.viewportHeight) ? input.viewportHeight : 800));
	const maxHInset = Math.floor(vh * 0.35);
	const maxWInset = Math.floor(vw * 0.35);
	const clampEdge = (val: number | undefined, max: number): number =>
		Number.isFinite(val) && (val ?? 0) > 0 ? Math.min(max, Math.ceil(val!)) : 0;
	const top = Math.max(clampEdge(input.cssTop, maxHInset), clampEdge(input.topPanelHeight, maxHInset));
	const bottom = Math.max(clampEdge(input.cssBottom, maxHInset), clampEdge(input.bottomDockHeight, maxHInset));
	const left = clampEdge(input.cssLeft, maxWInset);
	const right = clampEdge(input.cssRight, maxWInset);
	return {
		top,
		right,
		bottom,
		left,
		width: Math.max(1, vw - left - right),
		height: Math.max(1, vh - top - bottom),
	};
}

export interface AspectLockedWindowBoundsParams {
	viewportWidth: number;
	viewportHeight: number;
	prevViewportWidth?: number;
	prevViewportHeight?: number;
	guestWidth: number;
	guestHeight: number;
	chromeWidth: number;
	chromeHeight: number;
	workarea: DesktopWorkarea;
	currentLeft: number;
	currentTop: number;
	minWidth?: number;
	minHeight?: number;
}

export interface FixedGuestWorkareaSnapInput {
	dynamicGuestResize: boolean;
	autoResizeGuest: boolean;
	scaledMode: boolean;
	seamlessMode: boolean;
	fullscreen: boolean;
	maximized: boolean;
	userResizedWindow: boolean;
	activelyResizing: boolean;
	viewportWidth: number;
	viewportHeight: number;
	guestWidth: number;
	guestHeight: number;
}

/**
 * Returns true when a fixed-resolution guest VM window (such as ReactOS, Win 95/98/ME,
 * NT 3.x, or WinCE) should snap its outer bounds back to the guest CRT aspect ratio after
 * the host desktop workarea clamps one axis (for example 962x800 -> 962x724 leaving side
 * pillarbox bars).
 */
export function shouldAutoSnapFixedGuestWindow(input: FixedGuestWorkareaSnapInput): boolean {
	if (
		input.dynamicGuestResize ||
		!input.autoResizeGuest ||
		input.scaledMode ||
		input.seamlessMode ||
		input.fullscreen ||
		input.maximized ||
		input.userResizedWindow ||
		input.activelyResizing
	) {
		return false;
	}
	if (
		!Number.isFinite(input.viewportWidth) ||
		!Number.isFinite(input.viewportHeight) ||
		input.viewportWidth <= 0 ||
		input.viewportHeight <= 0 ||
		!Number.isFinite(input.guestWidth) ||
		!Number.isFinite(input.guestHeight) ||
		input.guestWidth <= 0 ||
		input.guestHeight <= 0
	) {
		return false;
	}
	const fit = computeGuestCanvasFit(
		input.viewportWidth,
		input.viewportHeight,
		input.guestWidth,
		input.guestHeight,
		'fit'
	);
	return Math.abs(fit.cssWidth - Math.round(input.viewportWidth)) > 1 ||
		Math.abs(fit.cssHeight - Math.round(input.viewportHeight)) > 1;
}

export interface AspectLockedWindowBounds {
	outerWidth: number;
	outerHeight: number;
	viewportWidth: number;
	viewportHeight: number;
	left: number;
	top: number;
	changed: boolean;
}

/**
 * Snaps a fixed-resolution guest VM window (such as Windows CE, 95/98/ME, NT 3.x)
 * to the exact guest CRT aspect ratio after an interactive resize ends so the
 * framebuffer fills the viewport with zero black letterbox bars and 1:1 mouse mapping.
 */
export function computeAspectLockedWindowBounds(
	params: AspectLockedWindowBoundsParams
): AspectLockedWindowBounds {
	const workLeft = Number.isFinite(params.workarea.left) ? Math.round(params.workarea.left) : 0;
	const workTop = Number.isFinite(params.workarea.top) ? Math.round(params.workarea.top) : 0;
	const workW = Math.max(1, Math.floor(Number.isFinite(params.workarea.width) ? params.workarea.width : 1024));
	const workH = Math.max(1, Math.floor(Number.isFinite(params.workarea.height) ? params.workarea.height : 768));
	const chromeW = Math.max(0, Math.round(Number.isFinite(params.chromeWidth) ? params.chromeWidth : 0));
	const chromeH = Math.max(0, Math.round(Number.isFinite(params.chromeHeight) ? params.chromeHeight : 0));
	const maxGuestW = Math.max(1, workW - chromeW);
	const maxGuestH = Math.max(1, workH - chromeH);

	const crt = getCrtDisplaySize(params.guestWidth, params.guestHeight);
	const aspect = crt.width / crt.height;
	const rawVpW = Math.round(params.viewportWidth);
	const rawVpH = Math.round(params.viewportHeight);
	const curVpW = Math.max(1, Math.min(maxGuestW, rawVpW));
	const curVpH = Math.max(1, Math.min(maxGuestH, rawVpH));

	const hasPrev =
		typeof params.prevViewportWidth === 'number' &&
		Number.isFinite(params.prevViewportWidth) &&
		params.prevViewportWidth > 0 &&
		typeof params.prevViewportHeight === 'number' &&
		Number.isFinite(params.prevViewportHeight) &&
		params.prevViewportHeight > 0;
	const dw = hasPrev ? rawVpW - Math.round(params.prevViewportWidth!) : 0;
	const dh = hasPrev ? rawVpH - Math.round(params.prevViewportHeight!) : 0;

	let targetVpW: number;
	let targetVpH: number;
	if (hasPrev && Math.abs(dw) > 2 && Math.abs(dh) <= 2) {
		// Edge-only width drag: scale height proportionally instead of snapping width back down.
		targetVpW = curVpW;
		targetVpH = Math.round(targetVpW / aspect);
		if (targetVpH > maxGuestH) {
			targetVpH = maxGuestH;
			targetVpW = Math.max(1, Math.min(maxGuestW, Math.round(targetVpH * aspect)));
		}
	} else if (hasPrev && Math.abs(dh) > 2 && Math.abs(dw) <= 2) {
		// Edge-only height drag: scale width proportionally instead of snapping height back down.
		targetVpH = curVpH;
		targetVpW = Math.round(targetVpH * aspect);
		if (targetVpW > maxGuestW) {
			targetVpW = maxGuestW;
			targetVpH = Math.max(1, Math.min(maxGuestH, Math.round(targetVpW / aspect)));
		}
	} else {
		const fit = computeGuestCanvasFit(curVpW, curVpH, crt.width, crt.height, 'fit');
		targetVpW = fit.cssWidth;
		targetVpH = fit.cssHeight;
	}

	const minOuterW = Math.min(workW, Math.max(1, Math.round(params.minWidth ?? 320)));
	const minOuterH = Math.min(workH, Math.max(1, Math.round(params.minHeight ?? 240)));
	const minGuestW = Math.max(1, minOuterW - chromeW);
	const minGuestH = Math.max(1, minOuterH - chromeH);
	if (targetVpW < minGuestW || targetVpH < minGuestH) {
		const upScale = Math.min(
			maxGuestW / crt.width,
			maxGuestH / crt.height,
			Math.max(minGuestW / crt.width, minGuestH / crt.height)
		);
		const scaledW = Math.max(1, Math.min(maxGuestW, Math.round(crt.width * upScale)));
		const scaledH = Math.max(1, Math.min(maxGuestH, Math.round(crt.height * upScale)));
		const shrinkingW = hasPrev && dw < -2;
		const shrinkingH = hasPrev && dh < -2;
		// Keep the opposite axis from growing above the user's current box on a shrink drag
		// or min-size clamp (prevents fixed-ratio guests like wince211 jumping 240 -> 261).
		const capW = shrinkingW || (rawVpW >= minGuestW && scaledW > rawVpW) ? Math.max(minGuestW, rawVpW) : maxGuestW;
		const capH = shrinkingH || (rawVpH >= minGuestH && scaledH > rawVpH) ? Math.max(minGuestH, rawVpH) : maxGuestH;
		targetVpW = Math.max(minGuestW, Math.min(capW, scaledW));
		targetVpH = Math.max(minGuestH, Math.min(capH, scaledH));
	}

	const outerWidth = Math.min(workW, Math.max(minOuterW, targetVpW + chromeW));
	const outerHeight = Math.min(workH, Math.max(minOuterH, targetVpH + chromeH));
	const maxLeft = workLeft + Math.max(0, workW - outerWidth);
	const maxTop = workTop + Math.max(0, workH - outerHeight);
	const left = Math.round(Math.min(maxLeft, Math.max(workLeft, params.currentLeft)));
	const top = Math.round(Math.min(maxTop, Math.max(workTop, params.currentTop)));
	const changed = Math.abs(targetVpW - rawVpW) > 1 || Math.abs(targetVpH - rawVpH) > 1;

	return {
		outerWidth,
		outerHeight,
		viewportWidth: targetVpW,
		viewportHeight: targetVpH,
		left,
		top,
		changed,
	};
}
