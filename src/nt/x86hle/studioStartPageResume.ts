// Host-side Start Page resume driver for RobloxStudioBeta.exe (PE32 i386, ImageBase 0x00400000).
//
// Why this exists:
// During login, RobloxMainWindow::showNativeStartPageWidgets (0x00ee5ba0) calls
// StartPageQmlController::showStartPage() (0x02e75700) on the static singleton
// StartPageQmlController (0x05f66528). When that first transition fires before
// StartPageMain.qml finishes initializing startPage or before /v1/gametemplates
// populates the template model, StartPageLogin stays on screen even after the
// guest is authenticated and idle at MsgWaitForMultipleObjectsEx (0xf10003e0).
//
// Calling StartPageQmlController::showStartPage() (0x02e75700, __thiscall,
// ECX = 0x05f66528) once the GUI thread is idle and the template model is ready
// re-runs the real guest controller refreshes (0x8ce3f0, 0x8c3130->0x8c3270,
// 0x8cd3b0, 0x8c2910->0x8c29d0) and emits showStartPageRequested() (0x31fe610).

export const ROBLOX_SHOW_NATIVE_START_PAGE_WIDGETS_VA = 0x00ee5ba0;
export const ROBLOX_SHOW_START_PAGE_VA = 0x02e75700;
export const ROBLOX_SHOW_START_PAGE_REQUESTED_VA = 0x031fe610;
export const ROBLOX_START_PAGE_QML_CONTROLLER_THIS = 0x05f66528;
export const ROBLOX_TEMPLATE_CTRL_INSTANCE_VA = 0x008c3130;
export const ROBLOX_TEMPLATE_CTRL_REFRESH_VA = 0x008c3270;
export const ROBLOX_GUI_IDLE_EIP = 0xf10003e0;
export const ROBLOX_GUI_DEFAULT_MAIN_TID = 0x4b4;
// Software-backend snapshots allocate the Start Page QQuickView child at 0x10074,
// while ANGLE/EGL boots allocate an extra pre-QQuick window and place it at 0x10078.
export const ROBLOX_START_PAGE_HWND = 0x10074;
export const ROBLOX_START_PAGE_ALT_HWND = 0x10078;
export const ROBLOX_START_PAGE_CANDIDATE_HWNDS = [
	ROBLOX_START_PAGE_ALT_HWND,
	ROBLOX_START_PAGE_HWND,
] as const;

export interface StudioWindowTreeEntryLike {
	hwnd: number;
	parentHwnd?: number;
	visible?: boolean;
	width?: number;
	height?: number;
	className?: string;
	text?: string;
}

/**
 * Locate the top-level visible Roblox Studio OAuth login modal dialog.
 * Never matches a WS_CHILD QQuickView (such as 0x10078 in ANGLE/EGL boots)
 * because child windows have parentHwnd !== 0 and fill the stage.
 */
export function findStudioLoginModalWindow<T extends StudioWindowTreeEntryLike>(
	windows: readonly T[],
): T | undefined {
	for (const w of windows) {
		if (!w.visible) continue;
		if ((w.parentHwnd ?? 0) !== 0) continue;
		const width = w.width ?? 0;
		const height = w.height ?? 0;
		const title = w.text ?? '';
		if (
			width >= 420 &&
			width <= 560 &&
			height >= 140 &&
			height <= 240 &&
			/roblox\s*studio/i.test(title)
		) {
			return w;
		}
	}
	for (const w of windows) {
		if (!w.visible) continue;
		if ((w.parentHwnd ?? 0) !== 0) continue;
		const width = w.width ?? 0;
		const height = w.height ?? 0;
		if (
			(w.hwnd === 0x10078 || w.hwnd === 0x1007c || w.hwnd === 0x10080) &&
			(width === 0 || width < 700) &&
			(height === 0 || height < 400)
		) {
			return w;
		}
	}
	return undefined;
}

export interface StartPageRegionRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface StartPageRegionMetrics {
	rect: StartPageRegionRect;
	distinctColors: number;
	nonWhite: number;
	c303030: number;
	c30a0e0: number;
	c00a2ff: number;
	cb0b0b0: number;
}

export interface StartPageSurfaceMetrics {
	hwnd: number;
	width: number;
	height: number;
	lowerNw: number;
	cardRegion: StartPageRegionMetrics;
	cardGridRegion: StartPageRegionMetrics;
	spinnerPresent: boolean;
}

export interface StartPageResumeState {
	status:
		| 'waiting'
		| 'refreshing-model'
		| 'triggering'
		| 'triggered'
		| 'skipped-already-painted'
		| 'error';
	prebakedAuthenticated: boolean;
	firstTransitionObserved: boolean;
	guiIdleObserved: boolean;
	modelPopulatedObserved: boolean;
	modelRefreshAttempted: boolean;
	triggered: boolean;
	isStartPageShown: boolean;
	inFlight: boolean;
	idleReachedMs: number | null;
	modelPopulatedMs: number | null;
	triggeredAtMs: number | null;
	callDurationMs: number | null;
	callInstructions: number | null;
	callRetVal: number | null;
	callReturnedNormally: boolean | null;
	callEspDelta: number | null;
	utf16BaseplateBefore: number;
	utf16ClassicBaseplateBefore: number;
	utf16BaseplateAfter: number;
	utf16ClassicBaseplateAfter: number;
	utf8BaseplateBefore: number;
	utf8ClassicBaseplateBefore: number;
	utf8BaseplateAfter: number;
	utf8ClassicBaseplateAfter: number;
	fbUpdatesBefore: number;
	fbUpdatesAfter: number;
	guiEipBefore: number;
	guiEipAfter: number;
	surfaceBefore: StartPageSurfaceMetrics | null;
	surfaceAfter: StartPageSurfaceMetrics | null;
	error: string | null;
}

export interface StartPageResumeWindowLike {
	hwnd?: number;
	parentHwnd?: number;
	ownerTid?: number;
	visible?: boolean;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	className?: string;
	lastFramebufferSource?: 'gdi' | 'present';
	needsPaint?: boolean;
	hasUpdateRegion?: boolean;
	dirty?: boolean;
}

export interface StartPageResumeThreadsLike {
	readonly mainTid?: number;
	getCurrentTid?(): number;
}

export interface StartPageResumeKernelLike {
	cpu: { eip: number; instructionCount: number };
	mem: {
		u8?: Uint8Array;
		byteLength?: number;
		readU32(addr: number): number;
		readU8?(addr: number): number;
		writeU8?(addr: number, val: number): void;
	};
	threads?: StartPageResumeThreadsLike;
	win32: {
		exited: boolean;
		waitingForMessage: boolean;
		messageQueue: unknown[];
		windows?: Map<number, StartPageResumeWindowLike>;
		threads?: StartPageResumeThreadsLike;
	};
	getWindowFramebuffer(
		hwnd: number,
	): { width: number; height: number; rgba: Uint8ClampedArray } | null;
	invokeGuestThiscall(
		entryAddr: number,
		thisPtr: number,
		args?: number[],
		maxSteps?: number,
	): Promise<{
		retVal: number;
		returnedNormally: boolean;
		instructions: number;
		espDelta: number;
	}>;
}

/**
 * Resolve the live Start Page QQuickView child HWND across both software-backend
 * snapshots (0x10074) and ANGLE/EGL boots (0x10078 or later child QWindow).
 */
export function resolveStartPageHwnd(kernel: StartPageResumeKernelLike): number {
	const windows = kernel.win32.windows;
	if (windows && windows.size > 0) {
		// 1. Prefer a live child window that has already received an EGL/GL present.
		let bestPresentedHwnd = 0;
		for (const [hwnd, win] of windows) {
			if ((win.parentHwnd ?? 0) === 0) continue;
			if (win.visible === false) continue;
			if (win.lastFramebufferSource !== 'present') continue;
			const w = win.width ?? 0;
			const h = win.height ?? 0;
			if ((w === 0 || w >= 400) && (h === 0 || h >= 300) && hwnd > bestPresentedHwnd) {
				bestPresentedHwnd = hwnd;
			}
		}
		if (bestPresentedHwnd !== 0) return bestPresentedHwnd;

		// 2. Check known QQuickView candidate HWNDs (0x10078 first, then 0x10074),
		// requiring a child window so a top-level login dialog at 0x10078 is never chosen.
		for (const candidate of ROBLOX_START_PAGE_CANDIDATE_HWNDS) {
			const win = windows.get(candidate);
			if (!win) continue;
			if ((win.parentHwnd ?? 0) === 0) continue;
			if (win.visible !== false && kernel.getWindowFramebuffer(candidate)) {
				return candidate;
			}
		}
		for (const candidate of ROBLOX_START_PAGE_CANDIDATE_HWNDS) {
			const win = windows.get(candidate);
			if (!win) continue;
			if ((win.parentHwnd ?? 0) === 0) continue;
			return candidate;
		}

		// 3. Fallback: highest-HWND visible large Qt child QWindow.
		let bestChildHwnd = 0;
		for (const [hwnd, win] of windows) {
			if ((win.parentHwnd ?? 0) === 0) continue;
			if (win.visible === false) continue;
			const w = win.width ?? 0;
			const h = win.height ?? 0;
			if (w < 400 || h < 300) continue;
			if (win.className && !/qt.*qwindow/i.test(win.className)) continue;
			if (hwnd > bestChildHwnd) bestChildHwnd = hwnd;
		}
		if (bestChildHwnd !== 0) return bestChildHwnd;
	}

	// Minimal mock kernel fallback without win32.windows: probe candidate framebuffers
	// and pick the larger surface (QQuickView fills the stage; login modal is ~480x172).
	const fb78 = kernel.getWindowFramebuffer(ROBLOX_START_PAGE_ALT_HWND);
	const fb74 = kernel.getWindowFramebuffer(ROBLOX_START_PAGE_HWND);
	if (fb78 && !fb74) return ROBLOX_START_PAGE_ALT_HWND;
	if (fb74 && !fb78) return ROBLOX_START_PAGE_HWND;
	if (fb78 && fb74) {
		const area78 = fb78.width * fb78.height;
		const area74 = fb74.width * fb74.height;
		return area78 > area74 ? ROBLOX_START_PAGE_ALT_HWND : ROBLOX_START_PAGE_HWND;
	}
	return ROBLOX_START_PAGE_HWND;
}

export interface StartPageResumeOptions {
	kernel: StartPageResumeKernelLike;
	prebakedAuthenticated: boolean;
	getFramebufferUpdates: () => number;
	pollIntervalMs?: number;
	modelPollTimeoutMs?: number;
	stagnantQueueThresholdTicks?: number;
	boundedFallbackTicks?: number;
	maxRetryAttempts?: number;
	retryCooldownMs?: number;
	maxCallSteps?: number;
	onStateChange?: (state: StartPageResumeState) => void;
	log?: (msg: string) => void;
}

export interface StudioStartPageResumeController {
	start(): void;
	stop(): void;
	onGuestLog(line: string): void;
	getState(): StartPageResumeState;
	triggerNow(force?: boolean): Promise<StartPageResumeState>;
	refreshTemplateModel(force?: boolean): Promise<void>;
}

/**
 * Count occurrences of an ASCII string encoded as UTF-16LE in guest RAM.
 * Uses a fast first-two-byte prefilter over the backing Uint8Array.
 */
export function countUtf16LeInMemory(
	mem: { u8?: Uint8Array; byteLength?: number },
	needle: string,
): number {
	const u8 = mem.u8;
	if (!u8 || needle.length === 0) return 0;
	const byteLen = Math.min(u8.byteLength, mem.byteLength ?? u8.byteLength);
	const patLen = needle.length * 2;
	if (byteLen < patLen) return 0;

	const pat = new Uint8Array(patLen);
	for (let i = 0; i < needle.length; i++) {
		const code = needle.charCodeAt(i);
		pat[i * 2] = code & 0xff;
		pat[i * 2 + 1] = (code >> 8) & 0xff;
	}

	const p0 = pat[0]!;
	const p1 = pat[1]!;
	const end = byteLen - patLen;
	let hits = 0;
	let i = 0;
	// Use Uint8Array.prototype.indexOf (native memchr) instead of a JS byte loop
	// so scanning ~1.2 GiB HLE2 guest RAM does not stall the worker event loop.
	while (i <= end) {
		const idx = u8.indexOf(p0, i);
		if (idx < 0 || idx > end) break;
		if (u8[idx + 1] === p1) {
			let match = true;
			for (let j = 2; j < patLen; j++) {
				if (u8[idx + j] !== pat[j]) {
					match = false;
					break;
				}
			}
			if (match) {
				hits++;
				i = idx + 2;
				continue;
			}
		}
		i = idx + 1;
	}
	return hits;
}

/**
 * Count occurrences of a string encoded as UTF-8 in guest RAM.
 * Uses a fast first-byte prefilter over the backing Uint8Array.
 */
export function countUtf8InMemory(
	mem: { u8?: Uint8Array; byteLength?: number },
	needle: string,
): number {
	const u8 = mem.u8;
	if (!u8 || needle.length === 0) return 0;
	const byteLen = Math.min(u8.byteLength, mem.byteLength ?? u8.byteLength);
	const pat = new TextEncoder().encode(needle);
	const patLen = pat.byteLength;
	if (patLen === 0 || byteLen < patLen) return 0;

	const p0 = pat[0]!;
	const end = byteLen - patLen;
	let hits = 0;
	let i = 0;
	while (i <= end) {
		const idx = u8.indexOf(p0, i);
		if (idx < 0 || idx > end) break;
		let match = true;
		for (let j = 1; j < patLen; j++) {
			if (u8[idx + j] !== pat[j]) {
				match = false;
				break;
			}
		}
		if (match) {
			hits++;
			i = idx + (patLen > 1 ? patLen : 1);
		} else {
			i = idx + 1;
		}
	}
	return hits;
}

const ROBLOX_MAIN_WINDOW_PROBE_HWNDS = [0x10020, 0x10058] as const;

/**
 * Format live QQuickView window rect and framebuffer size alongside MainWindow
 * (0x10020 / 0x10058 and ancestor chain if different) to diagnose width mismatches.
 */
export function formatStartPageWindowGeometry(
	kernel: StartPageResumeKernelLike,
	activeHwnd: number,
): string {
	const windows = kernel.win32.windows;
	if (!windows || windows.size === 0) return 'rects[unavailable]';

	const formatWin = (label: string, hwnd: number, win: StartPageResumeWindowLike): string => {
		const x = win.x ?? 0;
		const y = win.y ?? 0;
		const w = win.width ?? 0;
		const h = win.height ?? 0;
		const fb = kernel.getWindowFramebuffer(hwnd);
		const fbPart = fb ? ` fb=${fb.width}x${fb.height}` : '';
		return `${label}(0x${hwnd.toString(16)})=${x},${y} ${w}x${h}${fbPart}`;
	};

	const parts: string[] = [];
	const seen = new Set<number>();

	const qvWin = windows.get(activeHwnd);
	if (qvWin) {
		parts.push(formatWin('qv', activeHwnd, qvWin));
		seen.add(activeHwnd);
	} else {
		const fb = kernel.getWindowFramebuffer(activeHwnd);
		const fbPart = fb ? ` fb=${fb.width}x${fb.height}` : '';
		parts.push(`qv(0x${activeHwnd.toString(16)})=missing${fbPart}`);
	}

	let refMainWidth = 0;
	for (const candidate of ROBLOX_MAIN_WINDOW_PROBE_HWNDS) {
		if (seen.has(candidate)) continue;
		const win = windows.get(candidate);
		if (!win) continue;
		parts.push(formatWin('mw', candidate, win));
		seen.add(candidate);
		if (refMainWidth === 0 && (win.width ?? 0) > 0) {
			refMainWidth = win.width ?? 0;
		}
	}

	// Walk ancestor chain from activeHwnd so ANGLE/EGL boots (e.g. 0x1005c -> 0x10024)
	// are also reported when MainWindow is not at 0x10020/0x10058.
	let cur = qvWin?.parentHwnd ?? 0;
	let depth = 0;
	while (cur !== 0 && depth < 6) {
		if (seen.has(cur)) break;
		const pWin = windows.get(cur);
		if (!pWin) break;
		const nextParent = pWin.parentHwnd ?? 0;
		parts.push(formatWin(nextParent === 0 ? 'top' : 'parent', cur, pWin));
		seen.add(cur);
		if (nextParent === 0 && (pWin.width ?? 0) > 0) {
			refMainWidth = pWin.width ?? 0;
		}
		cur = nextParent;
		depth++;
	}

	const qvFb = kernel.getWindowFramebuffer(activeHwnd);
	const qvWidth = (qvWin?.width ?? 0) || (qvFb?.width ?? 0);
	if (qvWidth > 0 && refMainWidth > 0) {
		parts.push(`qvW/mwW=${((qvWidth / refMainWidth) * 100).toFixed(1)}%`);
	}
	return `rects[${parts.join('; ')}]`;
}

function measureRegion(
	width: number,
	height: number,
	rgba: Uint8ClampedArray,
	rect: StartPageRegionRect,
): StartPageRegionMetrics {
	const x0 = Math.max(0, Math.min(width, rect.x));
	const y0 = Math.max(0, Math.min(height, rect.y));
	const x1 = Math.max(x0, Math.min(width, rect.x + rect.w));
	const y1 = Math.max(y0, Math.min(height, rect.y + rect.h));
	const colors = new Set<number>();
	let nonWhite = 0;
	let c303030 = 0;
	let c30a0e0 = 0;
	let c00a2ff = 0;
	let cb0b0b0 = 0;
	for (let y = y0; y < y1; y++) {
		const row = y * width * 4;
		for (let x = x0; x < x1; x++) {
			const i = row + x * 4;
			const r = rgba[i]!;
			const g = rgba[i + 1]!;
			const b = rgba[i + 2]!;
			const a = rgba[i + 3]!;
			const rgb = (r << 16) | (g << 8) | b;
			colors.add(rgb);
			if (a > 0 && (r < 245 || g < 245 || b < 245)) nonWhite++;
			if (rgb === 0x303030) c303030++;
			if (rgb === 0x30a0e0) c30a0e0++;
			if (rgb === 0x00a2ff) c00a2ff++;
			if (rgb === 0xb0b0b0) cb0b0b0++;
		}
	}
	return {
		rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
		distinctColors: colors.size,
		nonWhite,
		c303030,
		c30a0e0,
		c00a2ff,
		cb0b0b0,
	};
}

export function measureStartPageSurface(
	fb: { width: number; height: number; rgba: Uint8ClampedArray } | null,
	hwnd = ROBLOX_START_PAGE_HWND,
): StartPageSurfaceMetrics | null {
	if (!fb || fb.width <= 0 || fb.height <= 0 || !fb.rgba) return null;
	const { width, height, rgba } = fb;
	let lowerNw = 0;
	const startY = Math.min(height, 260);
	for (let y = startY; y < height; y++) {
		const row = y * width * 4;
		for (let x = 0; x < width; x++) {
			const i = row + x * 4;
			if (rgba[i + 3]! > 0 && (rgba[i]! < 245 || rgba[i + 1]! < 245 || rgba[i + 2]! < 245)) {
				lowerNw++;
			}
		}
	}
	const cardRegion = measureRegion(width, height, rgba, {
		x: 252,
		y: 230,
		w: Math.max(0, width - 252),
		h: Math.max(0, height - 230),
	});
	const cardGridRegion = measureRegion(width, height, rgba, {
		x: 252,
		y: 280,
		w: Math.max(0, width - 252),
		h: Math.max(0, height - 280),
	});
	const spinnerPresent =
		cardRegion.c00a2ff > 0 ||
		cardRegion.c30a0e0 > 0 ||
		(lowerNw > 0 && lowerNw <= 4000);
	return {
		hwnd,
		width,
		height,
		lowerNw,
		cardRegion,
		cardGridRegion,
		spinnerPresent,
	};
}

export const START_PAGE_MIN_SIDEBAR_BLUE_PIXELS = 2000;

/**
 * Returns true when the left navigation sidebar strip (x: 10..70, y: 120..400)
 * shows the Start Page blue sidebar background, indicating the Start Page
 * shell is already active even before template cards finish painting.
 */
export function isStartPageSidebarVisible(
	fb: { width: number; height: number; rgba: Uint8ClampedArray } | null,
): boolean {
	if (!fb || fb.width < 70 || fb.height < 400 || !fb.rgba) return false;
	const { width, height, rgba } = fb;
	const y0 = Math.max(0, Math.min(height, 120));
	const y1 = Math.max(y0, Math.min(height, 400));
	const x0 = Math.max(0, Math.min(width, 10));
	const x1 = Math.max(x0, Math.min(width, 70));
	let bluePixels = 0;
	for (let y = y0; y < y1; y++) {
		const row = y * width * 4;
		for (let x = x0; x < x1; x++) {
			const i = row + x * 4;
			const r = rgba[i]!;
			const g = rgba[i + 1]!;
			const b = rgba[i + 2]!;
			const a = rgba[i + 3]!;
			if (a > 0 && b > 120 && b > r + 40 && g > 50) {
				bluePixels++;
				if (bluePixels >= START_PAGE_MIN_SIDEBAR_BLUE_PIXELS) return true;
			}
		}
	}
	return false;
}

export const START_PAGE_MIN_PAINTED_DISTINCT_COLORS = 8;

/**
 * Returns true only when the Start Page surface contains real multi-color
 * template card content rather than a flat single-color blank (such as
 * COLOR_BTNFACE #f0f0f0 or unpainted #000000) or the loading spinner.
 */
export function isStartPageSurfacePainted(
	surf: StartPageSurfaceMetrics | null,
): boolean {
	if (!surf) return false;
	if (surf.spinnerPresent) return false;
	if (surf.lowerNw <= 15_000) return false;
	return (
		surf.cardRegion.distinctColors >= START_PAGE_MIN_PAINTED_DISTINCT_COLORS &&
		surf.cardGridRegion.distinctColors >= START_PAGE_MIN_PAINTED_DISTINCT_COLORS
	);
}

/**
 * Mark the active Start Page QQuickView child HWND for a real WM_PAINT cycle and
 * wake the GUI step loop via win32.onWake() so a GUI thread parked in
 * MsgWaitForMultipleObjectsEx re-enters pollMsgWait(), sees hasPendingPaint(),
 * delivers WM_PAINT -> QWindowSystemInterface::handleExposeEvent ->
 * QQuickWindow::exposeEvent, and schedules QSGRenderThread for the next swap.
 */
export function requestStartPageExpose(
	kernel: StartPageResumeKernelLike,
	hwnd?: number,
): number {
	const activeHwnd = hwnd ?? resolveStartPageHwnd(kernel);
	const qvWin = kernel.win32.windows?.get(activeHwnd);
	if (qvWin) {
		qvWin.needsPaint = true;
		qvWin.hasUpdateRegion = true;
		qvWin.dirty = true;
		const win32WithWake = kernel.win32 as StartPageResumeKernelLike['win32'] & {
			onWake?: (() => void) | null;
		};
		win32WithWake.onWake?.();
	}
	return activeHwnd;
}

/**
 * Resolve the main Win32 GUI thread ID (0x4b4 by default in Win32ThreadManager).
 */
export function resolveGuiMainTid(kernel: StartPageResumeKernelLike): number {
	const tid =
		kernel.win32.threads?.mainTid ??
		kernel.threads?.mainTid ??
		kernel.win32.threads?.getCurrentTid?.() ??
		kernel.threads?.getCurrentTid?.() ??
		ROBLOX_GUI_DEFAULT_MAIN_TID;
	return (tid >>> 0) || ROBLOX_GUI_DEFAULT_MAIN_TID;
}

/**
 * Count queued Win32 messages that belong to the main GUI thread, matching
 * Win32Hle.messageBelongsToThread (src/nt/x86hle/win32Hle.ts:7235-7246):
 * (targetTid === 0 || targetTid === mainTid) && (ownerTid === 0 || ownerTid === mainTid).
 * Messages targeting non-GUI worker threads cannot be dequeued by the GUI thread
 * and must not inflate the GUI idle check.
 */
export function countGuiThreadQueuedMessages(
	kernel: StartPageResumeKernelLike,
	mainTid?: number,
): number {
	const queue = kernel.win32.messageQueue;
	if (!Array.isArray(queue) || queue.length === 0) return 0;
	const guiTid = (mainTid ?? resolveGuiMainTid(kernel)) >>> 0;
	const windows = kernel.win32.windows;
	let count = 0;
	for (let i = 0; i < queue.length; i++) {
		const raw = queue[i];
		if (!raw || typeof raw !== 'object') {
			count++;
			continue;
		}
		const msg = raw as { hwnd?: number; targetTid?: number };
		const targetTid = (msg.targetTid ?? 0) >>> 0;
		if (targetTid !== 0 && targetTid !== guiTid) continue;
		const hwnd = (msg.hwnd ?? 0) >>> 0;
		if (hwnd !== 0 && windows) {
			const win = windows.get(hwnd);
			const ownerTid = (win?.ownerTid ?? 0) >>> 0;
			if (ownerTid !== 0 && ownerTid !== guiTid) continue;
		}
		count++;
	}
	return count;
}

/**
 * Best-effort memory sanity check on the static StartPageQmlController QObject
 * at 0x05f66528. When guest RAM covers 0x05f66528..0x05f66530, verifies that
 * vptr (+0) lies in RobloxStudioBeta.exe's image range and is 4-byte aligned,
 * and QObject::d_ptr (+4) is non-null. This cannot prove that QML child views
 * are initialized, so the guest's own showNativeStartPageWidgets signal remains
 * the mandatory trigger gate.
 */
export function isStartPageControllerLive(
	mem: { byteLength?: number; readU32(addr: number): number },
): boolean {
	const neededEnd = ROBLOX_START_PAGE_QML_CONTROLLER_THIS + 8;
	if (typeof mem.byteLength === 'number' && mem.byteLength < neededEnd) {
		// Small unit-test memory stub that does not map the 0x05f66528 singleton VA.
		return true;
	}
	const vptr = mem.readU32(ROBLOX_START_PAGE_QML_CONTROLLER_THIS) >>> 0;
	const dPtr = mem.readU32(ROBLOX_START_PAGE_QML_CONTROLLER_THIS + 4) >>> 0;
	if (vptr < 0x0040_0000 || vptr >= 0x0600_0000 || (vptr & 3) !== 0) {
		return false;
	}
	return dPtr >= 0x0001_0000;
}

export function isGuiThreadParkedAtMsgWait(kernel: StartPageResumeKernelLike): boolean {
	if (kernel.win32.exited) return false;
	const eip = kernel.cpu.eip >>> 0;
	return eip === ROBLOX_GUI_IDLE_EIP && Boolean(kernel.win32.waitingForMessage);
}

export function isGuiThreadIdleAtMsgWait(kernel: StartPageResumeKernelLike): boolean {
	if (!isGuiThreadParkedAtMsgWait(kernel)) return false;
	return countGuiThreadQueuedMessages(kernel) === 0;
}

export const START_PAGE_DEFAULT_BOUNDED_FALLBACK_TICKS = 8;
export const START_PAGE_DEFAULT_MAX_RETRY_ATTEMPTS = 3;
export const START_PAGE_DEFAULT_RETRY_COOLDOWN_MS = 6000;

export function createStudioStartPageResumeController(
	opts: StartPageResumeOptions,
): StudioStartPageResumeController {
	const {
		kernel,
		prebakedAuthenticated,
		getFramebufferUpdates,
		pollIntervalMs = 1500,
		modelPollTimeoutMs = 45_000,
		boundedFallbackTicks = START_PAGE_DEFAULT_BOUNDED_FALLBACK_TICKS,
		maxRetryAttempts = START_PAGE_DEFAULT_MAX_RETRY_ATTEMPTS,
		retryCooldownMs = START_PAGE_DEFAULT_RETRY_COOLDOWN_MS,
		maxCallSteps = 450_000_000,
		onStateChange,
		log,
	} = opts;

	const tStart = Date.now();
	let timer: ReturnType<typeof setInterval> | null = null;
	let postTriggerTimer: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;
	let nonIdleTicks = 0;
	let idleEipTicks = 0;
	let preTriggerExposeCount = 0;
	let triggerAttempts = 0;
	let lastTriggerAtMs = 0;
	let qmlNotInitializedObserved = false;

	const state: StartPageResumeState = {
		status: 'waiting',
		prebakedAuthenticated,
		firstTransitionObserved: prebakedAuthenticated,
		guiIdleObserved: false,
		modelPopulatedObserved: false,
		modelRefreshAttempted: false,
		triggered: false,
		isStartPageShown: false,
		inFlight: false,
		idleReachedMs: null,
		modelPopulatedMs: null,
		triggeredAtMs: null,
		callDurationMs: null,
		callInstructions: null,
		callRetVal: null,
		callReturnedNormally: null,
		callEspDelta: null,
		utf16BaseplateBefore: 0,
		utf16ClassicBaseplateBefore: 0,
		utf16BaseplateAfter: 0,
		utf16ClassicBaseplateAfter: 0,
		utf8BaseplateBefore: 0,
		utf8ClassicBaseplateBefore: 0,
		utf8BaseplateAfter: 0,
		utf8ClassicBaseplateAfter: 0,
		fbUpdatesBefore: 0,
		fbUpdatesAfter: 0,
		guiEipBefore: 0,
		guiEipAfter: 0,
		surfaceBefore: null,
		surfaceAfter: null,
		error: null,
	};

	const emit = () => {
		onStateChange?.({ ...state });
	};

	const refreshModelOnce = async (force = false): Promise<void> => {
		if ((!force && state.modelRefreshAttempted) || state.inFlight || disposed) return;
		const prevStatus = state.status;
		state.modelRefreshAttempted = true;
		state.inFlight = true;
		state.status = 'refreshing-model';
		emit();
		try {
			const inst = await kernel.invokeGuestThiscall(
				ROBLOX_TEMPLATE_CTRL_INSTANCE_VA,
				0,
				[],
				1_000_000,
			);
			if (inst.returnedNormally && inst.retVal > 0x10000) {
				if (
					prebakedAuthenticated &&
					typeof kernel.mem.readU8 === 'function' &&
					typeof kernel.mem.writeU8 === 'function'
				) {
					const modelPtr = kernel.mem.readU32((inst.retVal + 0x0c) >>> 0);
					if (modelPtr > 0x10000) {
						const isFetching = kernel.mem.readU8((modelPtr + 0x14) >>> 0);
						const vecPtr = kernel.mem.readU32((modelPtr + 0x10) >>> 0);
						const vecLen = vecPtr > 0x10000 ? kernel.mem.readU32((vecPtr + 4) >>> 0) : 0;
						if (isFetching === 1 && (force || vecLen === 0)) {
							kernel.mem.writeU8((modelPtr + 0x14) >>> 0, 0);
							log?.(
								`[startpage-resume] cleared stale TemplatePageModel.isFetching=1 (model=0x${modelPtr.toString(16)}, vecLen=${vecLen}, force=${force}) before refresh`,
							);
						}
					}
				}
				const ref = await kernel.invokeGuestThiscall(
					ROBLOX_TEMPLATE_CTRL_REFRESH_VA,
					inst.retVal,
					[],
					2_000_000,
				);
				log?.(
					`[startpage-resume] TemplatePageController::refresh(0x${inst.retVal.toString(16)}) ret=0x${ref.retVal.toString(16)} insns=${ref.instructions} espDelta=${ref.espDelta}`,
				);
			}
		} catch (err) {
			log?.(
				`[startpage-resume] TemplatePageController::refresh error: ${err instanceof Error ? err.message : String(err)}`,
			);
		} finally {
			state.inFlight = false;
			if (state.status === 'refreshing-model') {
				state.status = state.triggered
					? 'triggered'
					: prevStatus === 'refreshing-model'
						? 'waiting'
						: prevStatus;
			}
			emit();
		}
	};

	const triggerNow = async (force = false): Promise<StartPageResumeState> => {
		if (disposed || kernel.win32.exited) return { ...state };
		if (state.inFlight) return { ...state };
		// Never invoke StartPageQmlController::showStartPage() before the guest has
		// signalled its own RobloxMainWindow::showNativeStartPageWidgets transition.
		if (!state.firstTransitionObserved) return { ...state };
		// Never hijack tid 0x4b4 mid-execution; only enter showStartPage() when the
		// GUI thread is parked at MsgWaitForMultipleObjectsEx (0xf10003e0) with
		// waitingForMessage=true (unless explicitly forced by caller).
		if (
			!force &&
			!isGuiThreadParkedAtMsgWait(kernel) &&
			!(
				prebakedAuthenticated &&
				idleEipTicks >= 2 &&
				(kernel.cpu.eip >>> 0) === ROBLOX_GUI_IDLE_EIP &&
				countGuiThreadQueuedMessages(kernel) === 0
			)
		) {
			return { ...state };
		}
		// Never invoke showStartPage() more than once; if the surface is still unpainted
		// after a prior call, only request a WM_PAINT expose without re-entering guest code.
		if (state.isStartPageShown) {
			const activeHwnd = resolveStartPageHwnd(kernel);
			const surf = measureStartPageSurface(kernel.getWindowFramebuffer(activeHwnd), activeHwnd);
			if (!isStartPageSurfacePainted(surf)) {
				requestStartPageExpose(kernel, activeHwnd);
			}
			return { ...state };
		}
		if (state.triggered && !force) return { ...state };

		const startPageHwnd = resolveStartPageHwnd(kernel);
		const startPageFb = kernel.getWindowFramebuffer(startPageHwnd);
		const surfBefore = measureStartPageSurface(startPageFb, startPageHwnd);
		if (!force && isStartPageSurfacePainted(surfBefore)) {
			state.triggered = true;
			state.status = 'skipped-already-painted';
			state.surfaceBefore = surfBefore;
			state.surfaceAfter = surfBefore;
			emit();
			stop();
			return { ...state };
		}
		if (!force && prebakedAuthenticated && isStartPageSidebarVisible(startPageFb)) {
			const bpHits = countUtf16LeInMemory(kernel.mem, 'Baseplate');
			const cbpHits = countUtf16LeInMemory(kernel.mem, 'Classic Baseplate');
			if (bpHits > 0 && cbpHits > 0) {
				requestStartPageExpose(kernel, startPageHwnd);
				state.triggered = true;
				state.isStartPageShown = true;
				state.status = 'skipped-already-painted';
				state.utf16BaseplateBefore = bpHits;
				state.utf16ClassicBaseplateBefore = cbpHits;
				state.utf16BaseplateAfter = bpHits;
				state.utf16ClassicBaseplateAfter = cbpHits;
				state.surfaceBefore = surfBefore;
				state.surfaceAfter = surfBefore;
				log?.(
					`[startpage-resume] Start Page sidebar visible and template model populated (BP=${bpHits}, CBP=${cbpHits}); skipping showStartPage() to avoid wiping model and requesting expose`,
				);
				emit();
				stop();
				return { ...state };
			}
		}

		if (!isStartPageControllerLive(kernel.mem)) {
			log?.(
				`[startpage-resume] StartPageQmlController at 0x${ROBLOX_START_PAGE_QML_CONTROLLER_THIS.toString(16)} is not live yet; deferring showStartPage()`,
			);
			return { ...state };
		}

		state.inFlight = true;
		state.isStartPageShown = true;
		triggerAttempts++;
		lastTriggerAtMs = Date.now();
		qmlNotInitializedObserved = false;
		state.status = 'triggering';
		state.surfaceBefore = surfBefore;
		state.fbUpdatesBefore = getFramebufferUpdates();
		state.guiEipBefore = kernel.cpu.eip >>> 0;
		state.utf16BaseplateBefore = countUtf16LeInMemory(kernel.mem, 'Baseplate');
		state.utf16ClassicBaseplateBefore = countUtf16LeInMemory(kernel.mem, 'Classic Baseplate');
		state.utf8BaseplateBefore = countUtf8InMemory(kernel.mem, 'Baseplate');
		state.utf8ClassicBaseplateBefore = countUtf8InMemory(kernel.mem, 'Classic Baseplate');
		emit();

		const tCall0 = Date.now();
		try {
			const res = await kernel.invokeGuestThiscall(
				ROBLOX_SHOW_START_PAGE_VA,
				ROBLOX_START_PAGE_QML_CONTROLLER_THIS,
				[],
				maxCallSteps,
			);
			state.triggered = true;
			state.triggeredAtMs = Date.now() - tStart;
			state.callDurationMs = Date.now() - tCall0;
			state.callInstructions = res.instructions;
			state.callRetVal = res.retVal;
			state.callReturnedNormally = res.returnedNormally;
			state.callEspDelta = res.espDelta;
			// Flush the active QQuickView Start Page window via a real WM_PAINT expose cycle.
			const activeHwnd = requestStartPageExpose(kernel);
			state.fbUpdatesAfter = getFramebufferUpdates();
			state.guiEipAfter = kernel.cpu.eip >>> 0;
			state.utf16BaseplateAfter = countUtf16LeInMemory(kernel.mem, 'Baseplate');
			state.utf16ClassicBaseplateAfter = countUtf16LeInMemory(kernel.mem, 'Classic Baseplate');
			state.utf8BaseplateAfter = countUtf8InMemory(kernel.mem, 'Baseplate');
			state.utf8ClassicBaseplateAfter = countUtf8InMemory(kernel.mem, 'Classic Baseplate');
			state.surfaceAfter = measureStartPageSurface(
				kernel.getWindowFramebuffer(activeHwnd),
				activeHwnd,
			);
			state.status = 'triggered';
			const rectsSummary = formatStartPageWindowGeometry(kernel, activeHwnd);
			log?.(
				`[startpage-resume] showStartPage(0x${ROBLOX_START_PAGE_QML_CONTROLLER_THIS.toString(16)}) hwnd=0x${activeHwnd.toString(16)} done in ${state.callDurationMs}ms insns=${res.instructions} ret=0x${res.retVal.toString(16)} normal=${res.returnedNormally} fb=${state.fbUpdatesBefore}->${state.fbUpdatesAfter} utf16(BP=${state.utf16BaseplateBefore}->${state.utf16BaseplateAfter}, CBP=${state.utf16ClassicBaseplateBefore}->${state.utf16ClassicBaseplateAfter}) utf8(BP=${state.utf8BaseplateBefore}->${state.utf8BaseplateAfter}, CBP=${state.utf8ClassicBaseplateBefore}->${state.utf8ClassicBaseplateAfter}) ${rectsSummary}`,
			);
		} catch (err) {
			state.status = 'error';
			state.error = err instanceof Error ? err.message : String(err);
			log?.(`[startpage-resume] showStartPage() failed: ${state.error}`);
		} finally {
			state.inFlight = false;
			emit();
		}

		// Keep polling briefly after trigger so diag captures post-paint surface and RAM updates,
		// and re-request a WM_PAINT expose if QML finished its StackView swap after the first paint.
		// If QML bailed out with "Cannot show start page. It isn't initialized." or the template
		// model arrived only after an early trigger, release the one-shot latch and re-arm polling
		// (bounded by maxRetryAttempts).
		if (postTriggerTimer !== null) {
			clearTimeout(postTriggerTimer);
			postTriggerTimer = null;
		}
		postTriggerTimer = setTimeout(() => {
			postTriggerTimer = null;
			if (disposed || kernel.win32.exited) return;
			const activeHwnd = resolveStartPageHwnd(kernel);
			state.fbUpdatesAfter = getFramebufferUpdates();
			state.guiEipAfter = kernel.cpu.eip >>> 0;
			state.utf16BaseplateAfter = countUtf16LeInMemory(kernel.mem, 'Baseplate');
			state.utf16ClassicBaseplateAfter = countUtf16LeInMemory(kernel.mem, 'Classic Baseplate');
			state.utf8BaseplateAfter = countUtf8InMemory(kernel.mem, 'Baseplate');
			state.utf8ClassicBaseplateAfter = countUtf8InMemory(kernel.mem, 'Classic Baseplate');
			state.surfaceAfter = measureStartPageSurface(
				kernel.getWindowFramebuffer(activeHwnd),
				activeHwnd,
			);
			const unpainted = !isStartPageSurfacePainted(state.surfaceAfter);
			if (unpainted) {
				requestStartPageExpose(kernel, activeHwnd);
				const modelArrivedAfterTrigger =
					state.utf16BaseplateBefore === 0 &&
					state.utf16BaseplateAfter > 0 &&
					state.utf16ClassicBaseplateAfter > 0;
				if (
					state.isStartPageShown &&
					state.status !== 'error' &&
					triggerAttempts < maxRetryAttempts &&
					(qmlNotInitializedObserved || modelArrivedAfterTrigger)
				) {
					state.isStartPageShown = false;
					state.triggered = false;
					state.status = 'waiting';
					nonIdleTicks = 0;
					log?.(
						`[startpage-resume] releasing latch for retry ${triggerAttempts + 1}/${maxRetryAttempts} (qmlNotInit=${qmlNotInitializedObserved}, modelArrived=${modelArrivedAfterTrigger})`,
					);
					start();
				}
			}
			emit();
		}, 4000);
		if (typeof postTriggerTimer === 'object' && postTriggerTimer !== null && 'unref' in postTriggerTimer) {
			(postTriggerTimer as { unref(): void }).unref();
		}

		stop();
		return { ...state };
	};

	const pollTick = () => {
		if (disposed || state.triggered || state.inFlight || kernel.win32.exited) return;

		// Condition C: first transition already fired (either observed in guest logs or prebaked auth snapshot).
		if (!state.firstTransitionObserved) return;

		// Enforce cooldown between retry attempts so we never spam showStartPage().
		if (lastTriggerAtMs > 0 && Date.now() - lastTriggerAtMs < retryCooldownMs) return;

		// Condition A: GUI thread parked at MsgWaitForMultipleObjectsEx (0xf10003e0)
		// with waitingForMessage === true. Never invoke showStartPage() while tid 0x4b4
		// is actively executing guest code, because hijacking its live stack mid-dispatch
		// deadlocks Qt locks on 0x70218/0x7021c.
		const parkedAtMsgWait = isGuiThreadParkedAtMsgWait(kernel);
		if (!parkedAtMsgWait) {
			if (
				prebakedAuthenticated &&
				(kernel.cpu.eip >>> 0) === ROBLOX_GUI_IDLE_EIP
			) {
				idleEipTicks++;
			} else {
				idleEipTicks = 0;
				nonIdleTicks = 0;
				return;
			}
			if (idleEipTicks < 2) return;
		} else {
			idleEipTicks = 0;
		}
		// Prefer zero pending messages belonging to mainTid (0x4b4). Global
		// win32.messageQueue entries targeting other threads are excluded by
		// countGuiThreadQueuedMessages(). If the GUI thread stays parked with a
		// stuck GUI message for boundedFallbackTicks, proceed anyway.
		if (countGuiThreadQueuedMessages(kernel) > 0) {
			nonIdleTicks++;
			if (preTriggerExposeCount < 3) {
				const activeHwnd = resolveStartPageHwnd(kernel);
				const surf = measureStartPageSurface(kernel.getWindowFramebuffer(activeHwnd), activeHwnd);
				if (!isStartPageSurfacePainted(surf)) {
					requestStartPageExpose(kernel, activeHwnd);
					preTriggerExposeCount++;
				}
			}
			if (nonIdleTicks < boundedFallbackTicks) return;
			const guiQLen = countGuiThreadQueuedMessages(kernel);
			const globalQLen = Array.isArray(kernel.win32.messageQueue)
				? kernel.win32.messageQueue.length
				: 0;
			log?.(
				`[startpage-resume] bounded fallback reached after ${nonIdleTicks} parked ticks with queued GUI msgs (guiQ=${guiQLen}, globalQ=${globalQLen}, eip=0x${(kernel.cpu.eip >>> 0).toString(16)}, waiting=${Boolean(kernel.win32.waitingForMessage)}); proceeding`,
			);
		} else {
			nonIdleTicks = 0;
		}
		if (!state.guiIdleObserved) {
			state.guiIdleObserved = true;
			state.idleReachedMs = Date.now() - tStart;
			emit();
		}

		// Condition B: template model populated in guest UTF-16LE QString memory.
		const bpHits = countUtf16LeInMemory(kernel.mem, 'Baseplate');
		const cbpHits = countUtf16LeInMemory(kernel.mem, 'Classic Baseplate');
		state.utf16BaseplateBefore = bpHits;
		state.utf16ClassicBaseplateBefore = cbpHits;

		if (bpHits > 0 && cbpHits > 0) {
			if (!state.modelPopulatedObserved) {
				state.modelPopulatedObserved = true;
				state.modelPopulatedMs = Date.now() - tStart;
				emit();
			}
			void triggerNow(false);
			return;
		}

		// If resuming a prebaked auth snapshot whose template RAM is empty (baked before
		// /v1/gametemplates returned items), poke TemplatePageController::refresh once so
		// the real guest fetches /v1/gametemplates and populates the model.
		if (prebakedAuthenticated && !state.modelRefreshAttempted) {
			void refreshModelOnce();
			return;
		}

		// Fallback timeout so we never hang indefinitely if a specific template string is absent.
		if (state.idleReachedMs !== null && Date.now() - tStart - state.idleReachedMs >= modelPollTimeoutMs) {
			log?.(
				`[startpage-resume] template model poll timed out after ${modelPollTimeoutMs}ms (BP=${bpHits}, CBP=${cbpHits}); invoking showStartPage()`,
			);
			void triggerNow(false);
		}
	};

	const start = () => {
		if (disposed || timer !== null) return;
		timer = setInterval(pollTick, pollIntervalMs);
	};

	const stop = () => {
		if (timer !== null) {
			clearInterval(timer);
			timer = null;
		}
	};

	return {
		start,
		stop,
		onGuestLog(line: string) {
			if (
				!state.firstTransitionObserved &&
				line.includes('RobloxMainWindow::showNativeStartPageWidgets')
			) {
				state.firstTransitionObserved = true;
				requestStartPageExpose(kernel);
				emit();
			}
			if (line.includes('Cannot show start page')) {
				qmlNotInitializedObserved = true;
				if (
					!disposed &&
					!kernel.win32.exited &&
					!state.inFlight &&
					state.isStartPageShown &&
					triggerAttempts < maxRetryAttempts
				) {
					state.isStartPageShown = false;
					state.triggered = false;
					state.status = 'waiting';
					nonIdleTicks = 0;
					log?.(
						`[startpage-resume] observed QML not-initialized bailout; releasing latch for retry ${triggerAttempts + 1}/${maxRetryAttempts}`,
					);
					start();
					emit();
				}
			}
		},
		getState: () => ({ ...state }),
		triggerNow,
		refreshTemplateModel: (force = true) => refreshModelOnce(force),
	};
}
