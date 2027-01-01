import type { ClientPaintHost } from '../xfwmClientPaint';
import type { DesktopAPI, DesktopWindow, WindowSpec } from '../types';
import { computePaintedVideoRect } from './core/mouseSync';
import { propagateDarkmatterSyncToEdition } from './darkmatterSyncBridge';
import { computeOcclusionClipPath, type GuestWindowInfo, type RectLike } from './seamlessMode';
import { cursorEraForPreset } from './vibeRustCursor';
import type { GuestHwndSyncEvent } from './vibeRustProtocol';

export type InVmAppLauncherDelegate = (
	rawAppId: string,
	hostApi: DesktopAPI,
	presetKey: string,
) => Promise<void>;

export type InVmBrowserLauncherDelegate = (
	hostApi: DesktopAPI,
	url?: string,
) => void;

let inVmAppLauncherDelegate: InVmAppLauncherDelegate | null = null;
let inVmBrowserLauncherDelegate: InVmBrowserLauncherDelegate | null = null;

/**
 * Registers host app and browser launcher delegates from `src/dom/apps.ts` so
 * `inVmAppHost` stays acyclic with the apps, win32Runner, and browser chunks.
 */
export function registerInVmAppLauncherDelegate(
	fn: InVmAppLauncherDelegate,
	openBrowserFn?: InVmBrowserLauncherDelegate,
): void {
	inVmAppLauncherDelegate = fn;
	if (openBrowserFn) {
		inVmBrowserLauncherDelegate = openBrowserFn;
	}
}

export interface InVmAppHost {
	launch(rawAppId: string): void;
	syncGuestHwnd(ev: GuestHwndSyncEvent): void;
	syncGuestWindows(windows: readonly GuestWindowInfo[]): void;
	reconcileAliveHwnds(aliveHwnds: ReadonlySet<number>): void;
	applyOcclusionForGuestWindows(guestWindows: readonly GuestWindowInfo[]): void;
	setHostFocused(focused: boolean): void;
	closeAll(): void;
	dispose(): void;
}

interface OverlayWindowRecord {
	readonly id: string;
	readonly key: string;
	readonly root: HTMLElement;
	readonly close: (force?: boolean) => void;
	readonly focus: () => void;
	readonly reclampToHost: () => void;
	readonly getBoundHwnd: () => number | null;
	readonly bindToHwnd: (hwnd: number) => void;
	readonly applyHwndSync: (ev: GuestHwndSyncEvent) => void;
}

const OVERLAY_STYLE_ID = 'vibebox-invm-overlay-styles';

function ensureOverlayStyles(): void {
	if (typeof document === 'undefined' || document.getElementById(OVERLAY_STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = OVERLAY_STYLE_ID;
	style.textContent = `
.vibebox-invm-overlay {
	position: absolute;
	inset: 0;
	z-index: 18;
	pointer-events: none;
	overflow: hidden;
}
.vibebox-invm-window {
	position: absolute;
	display: flex;
	flex-direction: column;
	background: transparent;
	border: 0;
	box-shadow: none;
	padding: 0;
	min-width: 0;
	min-height: 0;
	pointer-events: auto;
	cursor: default;
}
.vibebox-invm-window button,
.vibebox-invm-window a,
.vibebox-invm-window [role="button"] {
	cursor: pointer !important;
}
.vibebox-invm-window input,
.vibebox-invm-window textarea,
.vibebox-invm-window [contenteditable="true"] {
	cursor: text !important;
	user-select: text !important;
	-webkit-user-select: text !important;
}
.vibebox-invm-body {
	position: relative;
	flex: 1 1 auto;
	min-height: 0;
	margin: 0;
	border: 0;
	overflow: auto;
	background: transparent;
}
.vibebox-invm-pointer-shield {
	display: none;
	position: absolute;
	inset: 0;
	z-index: 9999;
	background: transparent;
	cursor: default !important;
	pointer-events: auto;
}
.vibebox-invm-window[data-interacting="true"] .vibebox-invm-pointer-shield {
	display: block;
}
.vibebox-invm-window[data-interacting="true"] iframe {
	pointer-events: none !important;
}
`;
	document.head.appendChild(style);
}

function clamp(value: number, min: number, max: number): number {
	if (max < min) return min;
	return Math.max(min, Math.min(max, value));
}

function stopGuestEventBleed(el: HTMLElement): void {
	const blockContextMenu = (ev: Event): void => {
		ev.preventDefault();
		ev.stopPropagation();
	};
	const stopClickBleed = (ev: Event): void => {
		ev.stopPropagation();
	};
	// Always preventDefault() on contextmenu so the native browser menu never leaks on overlay
	// app surfaces. Do NOT stopPropagation on keydown, keyup, pointermove, pointerup,
	// mousemove, or mouseup because hosted apps (such as DOOM) attach input handlers on window/document.
	el.addEventListener('contextmenu', blockContextMenu);
	for (const evt of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel']) {
		el.addEventListener(evt, stopClickBleed);
	}
}

export function parseHwndCorrelation(rawAppId: string): {
	readonly appId: string;
	readonly expectedHwnd: number | null;
} {
	const trimmed = rawAppId.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
	const m = trimmed.match(/^(.*?)#(?:0x)?([0-9a-f]{1,8})$/i);
	if (!m) {
		return { appId: trimmed, expectedHwnd: null };
	}
	const appId = m[1].trim();
	const parsed = parseInt(m[2], 16) >>> 0;
	if (!appId || parsed === 0) {
		return { appId: trimmed, expectedHwnd: null };
	}
	return { appId, expectedHwnd: parsed };
}

export function matchElectronAppIdFromTitle(title: string): string | null {
	const lower = title.trim().toLowerCase();
	if (!lower) return null;
	if (lower.includes('visual studio code') || /\bvs\s*code\b/.test(lower)) return 'vscode';
	if (lower.includes('darkmatter') || lower.includes('cantseegravity')) return 'darkmatter';
	if (lower.includes('antigravity')) return 'antigravity';
	if (lower.includes('opencode')) return 'opencode';
	if (lower.includes('vesktop')) return 'vesktop';
	if (lower.includes('cursor')) return 'cursor';
	if (lower.includes('claude')) return 'claude';
	return null;
}

export function createInVmAppHost(
	parentApi: DesktopAPI,
	screenEl: HTMLElement,
	presetKey: string,
	onHostFocusRequest?: () => void,
): InVmAppHost {
	ensureOverlayStyles();

	const overlayRoot = document.createElement('div');
	overlayRoot.className = 'vibebox-invm-overlay';
	overlayRoot.dataset.preset = presetKey;
	const hostEra = cursorEraForPreset(presetKey);
	if (hostEra) overlayRoot.dataset.era = hostEra;
	overlayRoot.addEventListener('contextmenu', (ev) => {
		ev.preventDefault();
		ev.stopPropagation();
	});
	screenEl.appendChild(overlayRoot);

	const windows = new Map<string, OverlayWindowRecord>();
	const appKeyToWindowId = new Map<string, string>();
	const hwndToWindowId = new Map<number, string>();
	const launchingHwnds = new Set<number>();
	const pendingAppHwnd = new Map<string, number>();
	const pendingHwndSyncs = new Map<number, GuestHwndSyncEvent>();
	const pendingHwndMeta = new Map<number, { appIdChunks: string[] }>();
	let nextWindowSeq = 1;
	let topZ = 20;
	let hostFocused = true;
	let lastFocusedWinId: string | null = null;
	let disposed = false;

	type PaintedFramebufferRect = {
		left: number;
		top: number;
		width: number;
		height: number;
		guestWidth: number;
		guestHeight: number;
	};
	let cachedFbRect: PaintedFramebufferRect | null = null;
	let cachedFbRectValid = false;
	let fbRectInvalidateRaf = 0;

	const invalidateFbRectCache = (): void => {
		cachedFbRectValid = false;
		cachedFbRect = null;
		if (fbRectInvalidateRaf) {
			cancelAnimationFrame(fbRectInvalidateRaf);
			fbRectInvalidateRaf = 0;
		}
	};

	const getPaintedFramebufferRect = (): PaintedFramebufferRect | null => {
		if (cachedFbRectValid) return cachedFbRect;
		const canvas = screenEl.querySelector<HTMLCanvasElement>('canvas.vibebox-canvas, canvas');
		if (!canvas) {
			cachedFbRect = null;
		} else {
			const canvasRect = canvas.getBoundingClientRect();
			if (canvasRect.width <= 0 || canvasRect.height <= 0) {
				cachedFbRect = null;
			} else {
				const overlayRect = overlayRoot.getBoundingClientRect();
				const computed = typeof getComputedStyle === 'function' ? getComputedStyle(canvas) : null;
				const objectFit = computed?.objectFit === 'fill' ? 'fill' : 'contain';
				const guestWidth = canvas.width > 0 ? canvas.width : canvasRect.width;
				const guestHeight = canvas.height > 0 ? canvas.height : canvasRect.height;
				const painted = computePaintedVideoRect(canvasRect, guestWidth, guestHeight, objectFit);
				if (painted.width <= 0 || painted.height <= 0) {
					cachedFbRect = null;
				} else {
					cachedFbRect = {
						left: painted.left - overlayRect.left,
						top: painted.top - overlayRect.top,
						width: painted.width,
						height: painted.height,
						guestWidth,
						guestHeight,
					};
				}
			}
		}
		cachedFbRectValid = true;
		if (!fbRectInvalidateRaf && typeof requestAnimationFrame === 'function') {
			fbRectInvalidateRaf = requestAnimationFrame(() => {
				fbRectInvalidateRaf = 0;
				cachedFbRectValid = false;
				cachedFbRect = null;
			});
		}
		return cachedFbRect;
	};

	const getHostSize = (): { w: number; h: number } => ({
		w: Math.max(1, Math.floor(screenEl.clientWidth || 640)),
		h: Math.max(1, Math.floor(screenEl.clientHeight || 480)),
	});

	const clampBounds = (
		x: number,
		y: number,
		w: number,
		h: number,
		minW = 240,
		minH = 160,
	) => {
		const { w: hostW, h: hostH } = getHostSize();
		const availW = Math.max(1, hostW - 8);
		const availH = Math.max(1, hostH - 8);
		const effMinW = Math.min(minW, availW);
		const effMinH = Math.min(minH, availH);
		const width = clamp(w, effMinW, availW);
		const height = clamp(h, effMinH, availH);
		const padX = Math.min(4, Math.max(0, Math.floor((hostW - width) / 2)));
		const padY = Math.min(4, Math.max(0, Math.floor((hostH - height) / 2)));
		const left = clamp(x, padX, Math.max(padX, hostW - width - padX));
		const top = clamp(y, padY, Math.max(padY, hostH - height - padY));
		return { left, top, width, height };
	};

	let screenResizeObserver: ResizeObserver | null = null;
	if (typeof ResizeObserver === 'function') {
		screenResizeObserver = new ResizeObserver(() => {
			if (disposed) return;
			invalidateFbRectCache();
			for (const rec of windows.values()) {
				rec.reclampToHost();
			}
		});
		screenResizeObserver.observe(screenEl);
	}

	type LaunchCorrelation = {
		key: string;
		getExpectedHwnd: () => number | null;
		consumeExpectedHwnd: (hwnd: number) => void;
	};

	const createOverlayWindow = (spec: WindowSpec, corr?: LaunchCorrelation): DesktopWindow => {
		const winId = `vibebox-invm-win-${nextWindowSeq++}`;
		const key = (corr?.key || spec.appId || winId).toLowerCase();

		const root = document.createElement('div');
		root.className = 'vibebox-invm-window';
		root.dataset.active = 'true';
		root.dataset.frameless = 'true';
		if (hostEra) root.dataset.era = hostEra;
		root.tabIndex = -1;
		stopGuestEventBleed(root);

		const minWidth = spec.minWidth ?? 240;
		const minHeight = spec.minHeight ?? 160;
		const { w: screenW, h: screenH } = getHostSize();
		const cascade = ((nextWindowSeq - 1) % 6) * 20;
		const initW = spec.width ?? Math.min(720, Math.max(240, screenW - 48));
		const initH = spec.height ?? Math.min(480, Math.max(180, screenH - 48));
		const initX =
			spec.x ?? Math.max(12, Math.floor((screenW - initW) / 2) + (spec.position === 'center' ? 0 : cascade));
		const initY =
			spec.y ?? Math.max(12, Math.floor((screenH - initH) / 2) + (spec.position === 'center' ? 0 : cascade));
		let bounds = clampBounds(initX, initY, initW, initH, minWidth, minHeight);
		let savedRestoreBounds = { ...bounds };
		let maximized = false;
		let fullscreen = false;
		let minimized = false;
		let focused = true;
		let keepAbove = false;
		let closed = false;
		let boundHwnd: number | null = null;
		let lastHwndSync: GuestHwndSyncEvent | null = null;
		let renderCleanup: (() => void) | undefined;
		let activeInteractionCleanup: (() => void) | null = null;
		const stopActiveInteraction = (): void => {
			if (activeInteractionCleanup) {
				const cleanup = activeInteractionCleanup;
				activeInteractionCleanup = null;
				cleanup();
			}
		};
		const stateListeners = new Set<(state: { maximized: boolean; focused: boolean }) => void>();

		const notifyState = (): void => {
			for (const listener of stateListeners) {
				listener({ maximized, focused });
			}
		};

		const applyBounds = (): void => {
			if (minimized) {
				root.dataset.active = 'false';
				focused = false;
				root.style.display = 'none';
				return;
			}
			root.style.display = 'flex';
			if (maximized || fullscreen) {
				const { w: hostW, h: hostH } = getHostSize();
				root.style.left = '0px';
				root.style.top = '0px';
				root.style.width = `${hostW}px`;
				root.style.height = `${hostH}px`;
			} else {
				root.style.left = `${bounds.left}px`;
				root.style.top = `${bounds.top}px`;
				root.style.width = `${bounds.width}px`;
				root.style.height = `${bounds.height}px`;
			}
		};

		// Detached placeholder satisfies DesktopWindow.controls without rendering fabricated chrome.
		const controlsEl = document.createElement('div');

		const contentEl = document.createElement('div');
		contentEl.className = 'vibebox-invm-body';

		root.append(contentEl);
		overlayRoot.appendChild(root);

		const focusAppSurface = (): boolean => {
			const surface = contentEl.querySelector<HTMLElement>(
				'canvas[tabindex], iframe, input, textarea, select, [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
			);
			if (surface) {
				surface.focus({ preventScroll: true });
				return true;
			}
			return false;
		};

		const closeWindow = (force = false): void => {
			if (closed) return;
			if (!force && spec.beforeClose && spec.beforeClose() === false) return;
			closed = true;
			stopActiveInteraction();
			stateListeners.clear();
			try {
				renderCleanup?.();
			} catch (err) {
				console.warn('[inVmAppHost] cleanup failed:', err);
			}
			root.remove();
			windows.delete(winId);
			if (lastFocusedWinId === winId) {
				lastFocusedWinId = null;
			}
			if (appKeyToWindowId.get(key) === winId) {
				appKeyToWindowId.delete(key);
			}
			if (boundHwnd !== null && hwndToWindowId.get(boundHwnd) === winId) {
				hwndToWindowId.delete(boundHwnd);
			}
		};

		const bindToHwnd = (hwnd: number): void => {
			const normalized = hwnd >>> 0;
			if (normalized === 0 || closed) return;
			if (boundHwnd !== null && hwndToWindowId.get(boundHwnd) === winId) {
				hwndToWindowId.delete(boundHwnd);
			}
			boundHwnd = normalized;
			hwndToWindowId.set(normalized, winId);
			root.dataset.frameless = 'true';
			root.dataset.hwnd = String(normalized);
			root.style.border = '0';
			root.style.boxShadow = 'none';
			root.style.minWidth = '0';
			root.style.minHeight = '0';
			root.style.pointerEvents = 'auto';
			contentEl.style.margin = '0';
			contentEl.style.border = '0';
		};

		const applyHwndGeometry = (ev: GuestHwndSyncEvent): void => {
			const fb = getPaintedFramebufferRect();
			if (!fb) return;
			const scaleX = fb.width / fb.guestWidth;
			const scaleY = fb.height / fb.guestHeight;
			// One-way guest-to-host geometry authority: never echo SetWindowPos back.
			root.style.left = `${fb.left + ev.clientX * scaleX}px`;
			root.style.top = `${fb.top + ev.clientY * scaleY}px`;
			root.style.width = `${ev.clientW * scaleX}px`;
			root.style.height = `${ev.clientH * scaleY}px`;
		};

		const applyHwndSync = (ev: GuestHwndSyncEvent): void => {
			if (closed || boundHwnd === null || ev.opcode !== 1) return;
			lastHwndSync = ev;
			const visible = (ev.flags & 0x01) !== 0;
			const isFocused = (ev.flags & 0x02) !== 0;
			const isMinimized = (ev.flags & 0x04) !== 0;
			const isMaximized = (ev.flags & 0x08) !== 0;

			if (!visible || isMinimized || ev.clientW <= 0 || ev.clientH <= 0) {
				minimized = isMinimized;
				root.dataset.active = 'false';
				focused = false;
				root.style.display = 'none';
				notifyState();
				return;
			}

			minimized = false;
			maximized = isMaximized;
			root.style.display = 'flex';
			contentEl.style.display = '';
			root.dataset.active = isFocused ? 'true' : 'false';

			applyHwndGeometry(ev);

			if (isFocused) {
				for (const rec of windows.values()) {
					const isTarget = rec.id === winId;
					rec.root.dataset.active = isTarget ? 'true' : 'false';
					if (isTarget) {
						topZ += 1;
						rec.root.style.zIndex = String(topZ);
					}
				}
				focused = true;
			} else {
				focused = false;
			}
			notifyState();
		};

		const focusWindow = (focusSurface = true): void => {
			if (closed) return;
			if (minimized) {
				minimized = false;
				contentEl.style.display = '';
				applyBounds();
			}
			lastFocusedWinId = winId;
			for (const rec of windows.values()) {
				const isTarget = rec.id === winId;
				rec.root.dataset.active = isTarget && hostFocused ? 'true' : 'false';
				if (isTarget) {
					topZ += 1;
					rec.root.style.zIndex = String(topZ);
				}
			}
			focused = hostFocused;
			if (focusSurface) {
				if (!focusAppSurface()) {
					root.focus({ preventScroll: true });
				}
			}
			notifyState();
		};

		const toggleMaximize = (): void => {
			if (closed || boundHwnd !== null) return;
			if (!maximized) {
				savedRestoreBounds = { ...bounds };
				maximized = true;
				minimized = false;
				contentEl.style.display = '';
			} else {
				maximized = false;
				bounds = clampBounds(
					savedRestoreBounds.left,
					savedRestoreBounds.top,
					savedRestoreBounds.width,
					savedRestoreBounds.height,
					minWidth,
					minHeight,
				);
			}
			applyBounds();
			notifyState();
		};

		const bindDrag = (handle: HTMLElement): (() => void) => {
			const onDown = (ev: PointerEvent): void => {
				const target = ev.target as HTMLElement | null;
				if (ev.button !== 0 || target?.closest('button, [data-no-window-drag="true"]')) return;
				focusWindow();
				if (maximized || fullscreen || closed || boundHwnd !== null) return;
				ev.preventDefault();
				stopActiveInteraction();
				const startX = ev.clientX;
				const startY = ev.clientY;
				const origLeft = bounds.left;
				const origTop = bounds.top;
				let rafId: number | null = null;
				let pendingX = startX;
				let pendingY = startY;
				const flushMove = (): void => {
					rafId = null;
					if (closed || maximized || fullscreen) return;
					bounds = clampBounds(
						origLeft + (pendingX - startX),
						origTop + (pendingY - startY),
						bounds.width,
						bounds.height,
						minWidth,
						minHeight,
					);
					applyBounds();
				};
				const onMove = (moveEv: PointerEvent): void => {
					pendingX = moveEv.clientX;
					pendingY = moveEv.clientY;
					if (rafId === null) {
						rafId = requestAnimationFrame(flushMove);
					}
				};
				const cleanup = (): void => {
					if (rafId !== null) {
						cancelAnimationFrame(rafId);
						rafId = null;
					}
					delete root.dataset.interacting;
					window.removeEventListener('pointermove', onMove, true);
					window.removeEventListener('pointerup', onUp, true);
					window.removeEventListener('pointercancel', onUp, true);
					if (activeInteractionCleanup === cleanup) {
						activeInteractionCleanup = null;
					}
				};
				const onUp = (): void => {
					if (rafId !== null) {
						flushMove();
					}
					cleanup();
				};
				root.dataset.interacting = 'true';
				activeInteractionCleanup = cleanup;
				window.addEventListener('pointermove', onMove, true);
				window.addEventListener('pointerup', onUp, true);
				window.addEventListener('pointercancel', onUp, true);
			};
			handle.addEventListener('pointerdown', onDown);
			return () => handle.removeEventListener('pointerdown', onDown);
		};

		root.addEventListener('pointerdown', (ev) => {
			const insideContent = contentEl.contains(ev.target as Node | null);
			// Raise the owning VM window when interacting with an overlay inside a background VM,
			// because stopGuestEventBleed stops pointerdown propagation before desktop.ts sees it.
			hostFocused = true;
			onHostFocusRequest?.();
			// Do not steal focus onto wrapper root when clicking inside contentEl (preserves app canvas/input focus).
			focusWindow(!insideContent);
		});

		applyBounds();
		const desktopWin: DesktopWindow = {
			element: root,
			content: contentEl,
			controls: controlsEl,
			setTitle() {
				// Overlay windows are strictly chromeless; guest OS owns window titles.
			},
			setIcon() {
				// Overlay windows are strictly chromeless; guest OS owns window icons.
			},
			setAppId() {
				// Window stays scoped to the VM overlay
			},
			setSize(width: number, height: number) {
				if (boundHwnd !== null) return;
				bounds = clampBounds(bounds.left, bounds.top, width, height, minWidth, minHeight);
				applyBounds();
			},
			setGeometryHints() {
				// Bounded by viewport dimensions
			},
			attachClientPaint(): ClientPaintHost {
				return {
					beginFrame: () => undefined,
					presentComplete: () => false,
					invalidate: () => {},
					dispose: () => {},
				};
			},
			focus: focusWindow,
			minimize() {
				if (closed || minimized) return;
				minimized = true;
				maximized = false;
				contentEl.style.display = 'none';
				applyBounds();
				notifyState();
			},
			toggleMaximize,
			isMaximized: () => maximized,
			isFocused: () => focused,
			onStateChange(listener) {
				stateListeners.add(listener);
				return () => {
					stateListeners.delete(listener);
				};
			},
			toggleFullscreen() {
				fullscreen = !fullscreen;
				applyBounds();
			},
			isFullscreen: () => fullscreen,
			bindDrag,
			beginMoveResize() {
				// Pointer drag and corner handle handle interactive move/resize
			},
			setKeepAbove(above: boolean) {
				keepAbove = above;
				if (above) {
					topZ += 1;
					root.style.zIndex = String(topZ + 10);
				}
			},
			isKeepAbove: () => keepAbove,
			bindTitlebar: bindDrag,
			close: () => closeWindow(false),
			setBounds(left: number, top: number, width: number, height: number) {
				if (maximized || boundHwnd !== null) return;
				bounds = clampBounds(left, top, width, height, minWidth, minHeight);
				applyBounds();
			},
			moveBy(dx: number, dy: number) {
				if (maximized || boundHwnd !== null) return;
				bounds = clampBounds(bounds.left + dx, bounds.top + dy, bounds.width, bounds.height, minWidth, minHeight);
				applyBounds();
			},
			setTransientFor() {
				// Overlay windows remain self-contained inside screenEl
			},
			setModal() {
				focusWindow();
			},
		};

		windows.set(winId, {
			id: winId,
			key,
			root,
			close: closeWindow,
			focus: focusWindow,
			reclampToHost: () => {
				if (closed) return;
				if (boundHwnd !== null) {
					if (lastHwndSync && (lastHwndSync.flags & 0x01) !== 0 && (lastHwndSync.flags & 0x04) === 0 && lastHwndSync.clientW > 0 && lastHwndSync.clientH > 0) {
						applyHwndGeometry(lastHwndSync);
					}
					return;
				}
				if (!maximized && !fullscreen) {
					bounds = clampBounds(bounds.left, bounds.top, bounds.width, bounds.height, minWidth, minHeight);
				}
				applyBounds();
			},
			getBoundHwnd: () => boundHwnd,
			bindToHwnd,
			applyHwndSync,
		});
		appKeyToWindowId.set(key, winId);
		const correlateHwnd = corr?.getExpectedHwnd() ?? pendingAppHwnd.get(key) ?? null;
		if (correlateHwnd !== null) {
			corr?.consumeExpectedHwnd(correlateHwnd);
			pendingAppHwnd.delete(key);
			launchingHwnds.delete(correlateHwnd);
			bindToHwnd(correlateHwnd);
			const buffered = pendingHwndSyncs.get(correlateHwnd);
			if (buffered) {
				pendingHwndSyncs.delete(correlateHwnd);
				if (buffered.opcode === 2) {
					closeWindow(true);
					return desktopWin;
				}
				applyHwndSync(buffered);
			}
		}
		focusWindow();

		try {
			const cleanup = spec.render(desktopWin);
			if (typeof cleanup === 'function') {
				renderCleanup = cleanup;
			}
			// Re-focus app interactive surface once render() mounts canvas/iframe/inputs.
			focusAppSurface();
		} catch (err) {
			const pre = document.createElement('pre');
			pre.style.margin = '8px';
			pre.style.fontFamily = 'monospace';
			pre.style.whiteSpace = 'pre-wrap';
			pre.textContent = err instanceof Error ? err.message : String(err);
			contentEl.appendChild(pre);
		}

		return desktopWin;
	};

	const createScopedHostApi = (scopedKey: string, scopedExpectedHwnd: number | null): DesktopAPI => {
		let remainingExpectedHwnd = scopedExpectedHwnd;
		const corr: LaunchCorrelation = {
			key: scopedKey,
			getExpectedHwnd: () => remainingExpectedHwnd,
			consumeExpectedHwnd: (hwnd: number) => {
				if (remainingExpectedHwnd === hwnd) remainingExpectedHwnd = null;
			},
		};
		const scopedApi: DesktopAPI = new Proxy(parentApi, {
			get(target, prop, receiver) {
				switch (prop) {
					case 'openWindow':
						return (spec: WindowSpec) => createOverlayWindow(spec, corr);
					case 'openWebApp':
						return (title: string, url: string, icon?: string, width?: number, height?: number) => {
							const fallbackKey = scopedKey || matchElectronAppIdFromTitle(title) || title.trim().toLowerCase();
							const correlateHwnd = remainingExpectedHwnd ?? (fallbackKey ? pendingAppHwnd.get(fallbackKey) ?? null : null);
							if (correlateHwnd === null) {
								return parentApi.openWebApp(title, url, icon, width, height);
							}
							// Mount HWND-correlated web apps (e.g. Darkmatter launched from Win1.01) inside
							// the bound guest client rect instead of escaping to the outer vibeOS desktop.
							const safeUrl = /^(https?:|\/)/i.test(url) ? url : 'about:blank';
							return createOverlayWindow({
								title,
								appId: fallbackKey || undefined,
								icon,
								width,
								height,
								render: (win) => {
									const iframe = document.createElement('iframe');
									iframe.title = title;
									iframe.referrerPolicy = 'no-referrer';
									iframe.allow = 'pointer-lock; autoplay; gamepad; fullscreen; clipboard-read; clipboard-write; accelerometer; gyroscope; xr-spatial-tracking; microphone; camera; display-capture; screen-wake-lock; encrypted-media; midi; usb; hid; serial; web-share';
									iframe.allowFullscreen = true;
									iframe.style.width = '100%';
									iframe.style.height = '100%';
									iframe.style.border = '0';
									iframe.style.display = 'block';
									iframe.src = safeUrl;
									win.content.appendChild(iframe);
									return () => {
										iframe.src = 'about:blank';
										iframe.remove();
									};
								},
							}, corr);
						};
					case 'openBrowser':
						return (url?: string) => {
							if (disposed) return;
							if (inVmBrowserLauncherDelegate) {
								inVmBrowserLauncherDelegate(scopedApi, url);
								return;
							}
							parentApi.openBrowser(url);
						};
					case 'openApp':
						return (appId: string) => {
							void launchAsync(appId);
							return true;
						};
					default: {
						const value = Reflect.get(target, prop, receiver);
						return typeof value === 'function' ? value.bind(target) : value;
					}
				}
			},
		});
		return scopedApi;
	};

	const launchAsync = async (rawAppId: string): Promise<void> => {
		const { appId: trimmed, expectedHwnd } = parseHwndCorrelation(rawAppId);
		if (!trimmed || disposed) return;
		const normalizedKey = trimmed.toLowerCase();
		const existingId = appKeyToWindowId.get(normalizedKey);
		if (existingId) {
			const existing = windows.get(existingId);
			if (existing) {
				if (expectedHwnd !== null && existing.getBoundHwnd() === null) {
					existing.bindToHwnd(expectedHwnd);
					const buffered = pendingHwndSyncs.get(expectedHwnd);
					if (buffered) {
						pendingHwndSyncs.delete(expectedHwnd);
						existing.applyHwndSync(buffered);
					}
				}
				if (expectedHwnd !== null) launchingHwnds.delete(expectedHwnd);
				existing.focus();
				return;
			}
			appKeyToWindowId.delete(normalizedKey);
		}

		// Per-launch scoped hostApi prevents concurrent async imports from clobbering correlation.
		const scopedHostApi = createScopedHostApi(normalizedKey, expectedHwnd);
		if (expectedHwnd !== null) {
			// Retain correlation across async dynamic imports inside host app launchers
			// (e.g. claude/antigravity via matched.launch) so openWindow binds the right HWND
			// and syncGuestWindows does not re-launch on subsequent frames.
			pendingAppHwnd.set(normalizedKey, expectedHwnd);
		}
		try {
			if (!inVmAppLauncherDelegate || disposed) {
				if (expectedHwnd !== null) {
					pendingAppHwnd.delete(normalizedKey);
					launchingHwnds.delete(expectedHwnd);
				}
				return;
			}
			if (normalizedKey === 'darkmatter' || normalizedKey === 'cantseegravity' || normalizedKey === 'csg') {
				propagateDarkmatterSyncToEdition(presetKey);
			}
			await inVmAppLauncherDelegate(trimmed, scopedHostApi, presetKey);
		} catch (err) {
			if (expectedHwnd !== null) {
				if (pendingAppHwnd.get(normalizedKey) === expectedHwnd) {
					pendingAppHwnd.delete(normalizedKey);
				}
				launchingHwnds.delete(expectedHwnd);
			}
			const msg = err instanceof Error ? err.message : String(err);
			console.error(`[inVmAppHost] failed to launch "${trimmed}":`, err);
			if (!disposed) {
				parentApi.openWindow({
					title: `Failed to launch ${trimmed}`,
					width: 420,
					height: 180,
					render: (win) => {
						const body = document.createElement('div');
						body.style.display = 'block';
						body.style.width = '100%';
						body.style.boxSizing = 'border-box';
						body.style.margin = '0';
						body.style.padding = '14px 16px';
						body.style.fontFamily = 'sans-serif';
						body.style.fontSize = '13px';
						body.style.lineHeight = '20px';
						body.style.whiteSpace = 'normal';
						body.style.overflowWrap = 'break-word';
						body.style.wordBreak = 'normal';
						body.style.color = '#111';
						body.textContent = msg;
						win.content.replaceChildren(body);
					},
				});
			}
		}
	};

	return {
		launch(rawAppId: string) {
			void launchAsync(rawAppId);
		},
		syncGuestHwnd(ev: GuestHwndSyncEvent) {
			if (disposed || !ev) return;
			const hwnd = ev.hwnd >>> 0;
			if (hwnd === 0) return;
			if (ev.opcode === 2) {
				pendingHwndSyncs.delete(hwnd);
				pendingHwndMeta.delete(hwnd);
				launchingHwnds.delete(hwnd);
				for (const [appKey, pendingHwnd] of [...pendingAppHwnd.entries()]) {
					if (pendingHwnd === hwnd) {
						pendingAppHwnd.delete(appKey);
					}
				}
				const existingId = hwndToWindowId.get(hwnd);
				if (existingId) {
					hwndToWindowId.delete(hwnd);
					windows.get(existingId)?.close(true);
				}
				return;
			}
			if (ev.opcode === 3) {
				const seq = ev.flags & 0x0f;
				const kind = (ev.flags >> 4) & 1;
				const isFinal = (ev.flags & 0x20) !== 0;
				if (kind !== 0 || seq >= 8 || !ev.metaChunk) return;
				const entry = pendingHwndMeta.get(hwnd) ?? { appIdChunks: [] };
				if (seq === 0) entry.appIdChunks.length = 0;
				let end = ev.metaChunk.length;
				for (let i = 0; i < end; i++) {
					if (ev.metaChunk[i] === 0) { end = i; break; }
				}
				entry.appIdChunks[seq] = new TextDecoder().decode(ev.metaChunk.subarray(0, end));
				pendingHwndMeta.set(hwnd, entry);
				if (isFinal) {
					const appId = entry.appIdChunks.join('').trim().toLowerCase();
					pendingHwndMeta.delete(hwnd);
					if (/^[a-z0-9._-]+$/.test(appId) && !hwndToWindowId.has(hwnd) && !launchingHwnds.has(hwnd)) {
						launchingHwnds.add(hwnd);
						void launchAsync(`${appId}#0x${hwnd.toString(16)}`);
					}
				}
				return;
			}
			if (ev.opcode !== 1) return;
			const existingId = hwndToWindowId.get(hwnd);
			if (existingId) {
				const existing = windows.get(existingId);
				if (existing) {
					existing.applyHwndSync(ev);
					return;
				}
				hwndToWindowId.delete(hwnd);
			}
			// Buffer uncorrelated events so explicit #hwnd correlation binds cleanly on arrival.
			pendingHwndSyncs.set(hwnd, ev);
			if (pendingHwndSyncs.size > 64) {
				const oldest = pendingHwndSyncs.keys().next().value;
				if (oldest !== undefined) pendingHwndSyncs.delete(oldest);
			}
		},
		syncGuestWindows(guestWindows: readonly GuestWindowInfo[]) {
			if (disposed) return;
			const alive = new Set<number>();
			for (const w of guestWindows) {
				if (!w) continue;
				alive.add(w.hwnd >>> 0);
			}
			this.reconcileAliveHwnds(alive);
			for (const w of guestWindows) {
				if (!w || w.depth !== 0) continue;
				const hwnd = w.hwnd >>> 0;
				if (hwnd === 0) continue;
				const appId = matchElectronAppIdFromTitle(w.title || '');
				if (!appId) continue;
				const isVisible = Boolean(w.visible && !w.minimized && w.clientWidth > 0 && w.clientHeight > 0);
				const flags =
					(isVisible ? 0x01 : 0) |
					(w.active ? 0x02 : 0) |
					(w.minimized ? 0x04 : 0) |
					(w.maximized ? 0x08 : 0);
				this.syncGuestHwnd({
					opcode: 1,
					flags,
					hwnd,
					clientX: w.clientX,
					clientY: w.clientY,
					clientW: w.clientWidth,
					clientH: w.clientHeight,
				});
				if (isVisible && !hwndToWindowId.has(hwnd) && !launchingHwnds.has(hwnd)) {
					launchingHwnds.add(hwnd);
					void launchAsync(`${appId}#${hwnd.toString(16)}`);
				}
			}
			this.applyOcclusionForGuestWindows(guestWindows);
		},
		reconcileAliveHwnds(aliveHwnds: ReadonlySet<number>) {
			if (disposed) return;
			for (const hwnd of [...launchingHwnds]) {
				if (!aliveHwnds.has(hwnd) && !aliveHwnds.has(hwnd | 0)) {
					launchingHwnds.delete(hwnd);
				}
			}
			for (const [appKey, hwnd] of [...pendingAppHwnd.entries()]) {
				if (!aliveHwnds.has(hwnd) && !aliveHwnds.has(hwnd | 0)) {
					pendingAppHwnd.delete(appKey);
				}
			}
			for (const [hwnd, winId] of [...hwndToWindowId.entries()]) {
				if (!aliveHwnds.has(hwnd) && !aliveHwnds.has(hwnd | 0)) {
					hwndToWindowId.delete(hwnd);
					windows.get(winId)?.close(true);
				}
			}
		},
		applyOcclusionForGuestWindows(guestWindows: readonly GuestWindowInfo[]) {
			if (disposed || hwndToWindowId.size === 0) return;
			const fb = getPaintedFramebufferRect();
			if (!fb || fb.guestWidth <= 0 || fb.guestHeight <= 0) return;
			const scaleX = fb.width / fb.guestWidth;
			const scaleY = fb.height / fb.guestHeight;
			const indexByHwnd = new Map<number, number>();
			for (let i = 0; i < guestWindows.length; i++) {
				const w = guestWindows[i];
				if (w) indexByHwnd.set(w.hwnd >>> 0, i);
			}
			for (const [hwnd, winId] of hwndToWindowId.entries()) {
				const rec = windows.get(winId);
				if (!rec) continue;
				const selfIdx = indexByHwnd.get(hwnd);
				if (selfIdx === undefined) {
					rec.root.style.clipPath = '';
					continue;
				}
				const selfWin = guestWindows[selfIdx];
				const styleLeft = parseFloat(rec.root.style.left);
				const styleTop = parseFloat(rec.root.style.top);
				const styleW = parseFloat(rec.root.style.width);
				const styleH = parseFloat(rec.root.style.height);
				const target: RectLike =
					Number.isFinite(styleLeft) &&
					Number.isFinite(styleTop) &&
					Number.isFinite(styleW) &&
					Number.isFinite(styleH) &&
					styleW > 0 &&
					styleH > 0
						? { left: styleLeft, top: styleTop, width: styleW, height: styleH }
						: {
								left: fb.left + selfWin.clientX * scaleX,
								top: fb.top + selfWin.clientY * scaleY,
								width: selfWin.clientWidth * scaleX,
								height: selfWin.clientHeight * scaleY,
							};
				const occluders: RectLike[] = [];
				for (let i = 0; i < selfIdx; i++) {
					const g = guestWindows[i];
					if (!g || g.depth !== 0 || !g.visible || g.minimized) continue;
					if (g.width <= 0 || g.height <= 0) continue;
					if ((g.hwnd >>> 0) === hwnd) continue;
					occluders.push({
						left: fb.left + g.x * scaleX,
						top: fb.top + g.y * scaleY,
						width: g.width * scaleX,
						height: g.height * scaleY,
					});
				}
				const clip = computeOcclusionClipPath(target, occluders);
				rec.root.style.clipPath = clip === 'none' ? '' : clip;
			}
		},
		setHostFocused(nextFocused: boolean) {
			if (disposed || hostFocused === nextFocused) return;
			hostFocused = nextFocused;
			if (!nextFocused) {
				for (const rec of windows.values()) {
					rec.root.dataset.active = 'false';
				}
				return;
			}
			const restoreId =
				(lastFocusedWinId && windows.has(lastFocusedWinId) ? lastFocusedWinId : null) ??
				([...windows.keys()].at(-1) ?? null);
			if (restoreId) {
				for (const rec of windows.values()) {
					rec.root.dataset.active = rec.id === restoreId ? 'true' : 'false';
				}
			}
		},
		closeAll() {
			for (const rec of [...windows.values()]) {
				rec.close(true);
			}
			windows.clear();
			appKeyToWindowId.clear();
			hwndToWindowId.clear();
			launchingHwnds.clear();
			pendingAppHwnd.clear();
		},
		dispose() {
			disposed = true;
			screenResizeObserver?.disconnect();
			screenResizeObserver = null;
			invalidateFbRectCache();
			for (const rec of [...windows.values()]) {
				rec.close(true);
			}
			windows.clear();
			appKeyToWindowId.clear();
			hwndToWindowId.clear();
			launchingHwnds.clear();
			pendingAppHwnd.clear();
			overlayRoot.remove();
		},
	};
}
