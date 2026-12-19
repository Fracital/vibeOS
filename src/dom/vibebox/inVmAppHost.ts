import type { ClientPaintHost } from '../xfwmClientPaint';
import type { DesktopAPI, DesktopWindow, WindowSpec } from '../types';
import { computePaintedVideoRect } from './core/mouseSync';
import { computeOcclusionClipPath, type GuestWindowInfo, type RectLike } from './seamlessMode';
import type { GuestHwndSyncEvent } from './vibeRustProtocol';
import {
	OVERLAY_ERA_CHROME_CSS,
	getOverlayChromeSpec,
	mountOverlaySystemMenu,
	resolveOverlayEra,
} from './inVmOverlayChrome';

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
	reconcileAliveHwnds(aliveHwnds: ReadonlySet<number>): void;
	applyOcclusionForGuestWindows(guestWindows: readonly GuestWindowInfo[]): void;
	closeAll(): void;
	dispose(): void;
}

interface OverlayWindowRecord {
	readonly id: string;
	readonly key: string;
	readonly root: HTMLElement;
	readonly close: (force?: boolean) => void;
	readonly focus: () => void;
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
	background: #c0c0c0;
	border: 2px solid #000000;
	box-shadow: 2px 2px 0 rgba(0, 0, 0, 0.35), inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	color: #000000;
	font-family: "MS Sans Serif", Tahoma, "Segoe UI", sans-serif;
	font-size: 11px;
	pointer-events: auto;
	cursor: default !important;
	min-width: 240px;
	min-height: 160px;
}
.vibebox-invm-window * {
	cursor: default !important;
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
.vibebox-invm-titlebar {
	height: 22px;
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	gap: 5px;
	padding: 0 4px;
	background: #000080;
	color: #ffffff;
	font-weight: 700;
	font-size: 11px;
	line-height: 22px;
	user-select: none;
	border-bottom: 1px solid #000000;
}
.vibebox-invm-window[data-active="false"] .vibebox-invm-titlebar {
	background: #808080;
	color: #d4d0c8;
}
.vibebox-invm-titlebar-icon {
	width: 14px;
	height: 14px;
	flex: 0 0 auto;
	image-rendering: pixelated;
}
.vibebox-invm-titlebar-text {
	flex: 1 1 auto;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.vibebox-invm-titlebar-controls {
	display: flex;
	align-items: center;
	gap: 2px;
	flex: 0 0 auto;
}
.vibebox-invm-ctrl-btn {
	width: 16px;
	height: 16px;
	padding: 0;
	border: 1px solid #000000;
	background: #c0c0c0;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	color: #000000;
	font-size: 11px;
	font-weight: 700;
	line-height: 13px;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.vibebox-invm-ctrl-btn:active {
	box-shadow: inset -1px -1px 0 #ffffff, inset 1px 1px 0 #808080;
}
.vibebox-invm-body {
	position: relative;
	flex: 1 1 auto;
	min-height: 0;
	overflow: auto;
	background: #ffffff;
	margin: 2px;
	border: 1px solid #808080;
}
.vibebox-invm-resize-handle {
	position: absolute;
	right: 0;
	bottom: 0;
	width: 12px;
	height: 12px;
	cursor: nwse-resize !important;
	background: linear-gradient(135deg, transparent 50%, #808080 50%, #808080 65%, transparent 65%, transparent 78%, #404040 78%);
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
.vibebox-invm-window[data-frameless="true"] {
	background: transparent;
	border: 0 !important;
	box-shadow: none !important;
	padding: 0 !important;
	min-width: 0 !important;
	min-height: 0 !important;
}
.vibebox-invm-window[data-frameless="true"] > .vibebox-invm-titlebar,
.vibebox-invm-window[data-frameless="true"] > .vibebox-invm-resize-handle {
	display: none !important;
}
.vibebox-invm-window[data-frameless="true"] > .vibebox-invm-body {
	margin: 0 !important;
	border: 0 !important;
	background: transparent;
}
.vibebox-invm-window[data-interacting="true"] iframe {
	pointer-events: none !important;
}
${OVERLAY_ERA_CHROME_CSS}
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
	// chrome or app surfaces. Do NOT stopPropagation on keydown, keyup, pointermove, pointerup,
	// mousemove, or mouseup because hosted apps (such as DOOM) attach input handlers on window/document.
	el.addEventListener('contextmenu', blockContextMenu);
	for (const evt of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel']) {
		el.addEventListener(evt, stopClickBleed);
	}
}

export function createInVmAppHost(
	parentApi: DesktopAPI,
	screenEl: HTMLElement,
	presetKey: string,
): InVmAppHost {
	ensureOverlayStyles();

	const era = resolveOverlayEra(presetKey);
	const chromeSpec = getOverlayChromeSpec(era);

	const overlayRoot = document.createElement('div');
	overlayRoot.className = 'vibebox-invm-overlay';
	overlayRoot.dataset.preset = presetKey;
	overlayRoot.dataset.era = era;
	overlayRoot.addEventListener('contextmenu', (ev) => {
		ev.preventDefault();
		ev.stopPropagation();
	});
	screenEl.appendChild(overlayRoot);

	const windows = new Map<string, OverlayWindowRecord>();
	const appKeyToWindowId = new Map<string, string>();
	const hwndToWindowId = new Map<number, string>();
	let nextWindowSeq = 1;
	let topZ = 20;
	let activeKey = '';
	let disposed = false;

	const getPaintedFramebufferRect = (): {
		left: number;
		top: number;
		width: number;
		height: number;
		guestWidth: number;
		guestHeight: number;
	} | null => {
		const canvas = screenEl.querySelector<HTMLCanvasElement>('canvas.vibebox-canvas, canvas');
		if (!canvas) return null;
		const canvasRect = canvas.getBoundingClientRect();
		if (canvasRect.width <= 0 || canvasRect.height <= 0) return null;
		const overlayRect = overlayRoot.getBoundingClientRect();
		const computed = typeof getComputedStyle === 'function' ? getComputedStyle(canvas) : null;
		const objectFit = computed?.objectFit === 'fill' ? 'fill' : 'contain';
		const guestWidth = canvas.width > 0 ? canvas.width : canvasRect.width;
		const guestHeight = canvas.height > 0 ? canvas.height : canvasRect.height;
		const painted = computePaintedVideoRect(canvasRect, guestWidth, guestHeight, objectFit);
		if (painted.width <= 0 || painted.height <= 0) return null;
		return {
			left: painted.left - overlayRect.left,
			top: painted.top - overlayRect.top,
			width: painted.width,
			height: painted.height,
			guestWidth,
			guestHeight,
		};
	};

	const clampBounds = (
		x: number,
		y: number,
		w: number,
		h: number,
		minW = 240,
		minH = 160,
	) => {
		const maxW = Math.max(minW + 16, screenEl.clientWidth || 640);
		const maxH = Math.max(minH + 16, screenEl.clientHeight || 480);
		const width = clamp(w, minW, maxW - 8);
		const height = clamp(h, minH, maxH - 8);
		const left = clamp(x, 4, maxW - width - 4);
		const top = clamp(y, 4, maxH - height - 4);
		return { left, top, width, height };
	};

	const createOverlayWindow = (spec: WindowSpec): DesktopWindow => {
		const winId = `vibebox-invm-win-${nextWindowSeq++}`;
		const key = activeKey || spec.appId || winId;

		const root = document.createElement('div');
		root.className = 'vibebox-invm-window';
		root.dataset.active = 'true';
		root.dataset.era = era;
		root.tabIndex = -1;
		stopGuestEventBleed(root);

		const minWidth = spec.minWidth ?? 240;
		const minHeight = spec.minHeight ?? 160;
		const screenW = screenEl.clientWidth || 640;
		const screenH = screenEl.clientHeight || 480;
		const cascade = ((nextWindowSeq - 1) % 6) * 20;
		const initW = spec.width ?? Math.min(720, Math.max(320, screenW - 48));
		const initH = spec.height ?? Math.min(480, Math.max(220, screenH - 48));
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
			if (maximized || fullscreen) {
				const maxW = Math.max(minWidth + 16, screenEl.clientWidth || 640);
				const maxH = Math.max(minHeight + 16, screenEl.clientHeight || 480);
				root.style.left = '0px';
				root.style.top = '0px';
				root.style.width = `${maxW}px`;
				root.style.height = `${maxH}px`;
			} else {
				root.style.left = `${bounds.left}px`;
				root.style.top = `${bounds.top}px`;
				root.style.width = `${bounds.width}px`;
				root.style.height = minimized ? '26px' : `${bounds.height}px`;
			}
		};

		const titleBar = document.createElement('div');
		titleBar.className = 'vibebox-invm-titlebar';
		const isFramelessOverlay = spec.chrome === false || Boolean(spec.frameless);
		if (isFramelessOverlay) {
			root.dataset.frameless = 'true';
			titleBar.style.display = 'none';
		}

		const setBtnGlyph = (btn: HTMLButtonElement, src: string): HTMLImageElement => {
			const img = document.createElement('img');
			img.className = 'vibebox-invm-ctrl-glyph';
			img.src = src;
			img.alt = '';
			btn.textContent = '';
			btn.appendChild(img);
			return img;
		};

		let iconEl: HTMLImageElement | null = null;
		let sysMenuBtn: HTMLButtonElement | null = null;
		if (chromeSpec.hasSystemMenuBox) {
			sysMenuBtn = document.createElement('button');
			sysMenuBtn.type = 'button';
			sysMenuBtn.className = 'vibebox-invm-sysmenu-btn';
			sysMenuBtn.title = 'System Menu';
			setBtnGlyph(sysMenuBtn, chromeSpec.systemMenuGlyph);
			titleBar.appendChild(sysMenuBtn);
		} else if (chromeSpec.hasAppIcon && spec.icon) {
			iconEl = document.createElement('img');
			iconEl.className = 'vibebox-invm-titlebar-icon';
			iconEl.src = spec.icon;
			iconEl.alt = '';
			titleBar.appendChild(iconEl);
		}

		const titleTextEl = document.createElement('span');
		titleTextEl.className = 'vibebox-invm-titlebar-text';
		titleTextEl.textContent = spec.title || 'Application';

		const controlsEl = document.createElement('div');
		controlsEl.className = 'vibebox-invm-titlebar-controls';

		const minBtn = document.createElement('button');
		minBtn.type = 'button';
		minBtn.className = 'vibebox-invm-ctrl-btn vibebox-invm-ctrl-min';
		minBtn.title = 'Minimize';
		setBtnGlyph(minBtn, chromeSpec.minGlyph);

		const maxBtn = document.createElement('button');
		maxBtn.type = 'button';
		maxBtn.className = 'vibebox-invm-ctrl-btn vibebox-invm-ctrl-max';
		maxBtn.title = 'Maximize';
		const maxGlyphImg = setBtnGlyph(maxBtn, chromeSpec.maxGlyph);

		controlsEl.append(minBtn, maxBtn);

		let closeBtn: HTMLButtonElement | null = null;
		if (chromeSpec.hasCloseButton) {
			closeBtn = document.createElement('button');
			closeBtn.type = 'button';
			closeBtn.className = 'vibebox-invm-ctrl-btn vibebox-invm-ctrl-close';
			closeBtn.title = 'Close';
			setBtnGlyph(closeBtn, chromeSpec.closeGlyph);
			controlsEl.appendChild(closeBtn);
		}

		titleBar.append(titleTextEl, controlsEl);

		const contentEl = document.createElement('div');
		contentEl.className = 'vibebox-invm-body';

		const resizeHandle = document.createElement('div');
		resizeHandle.className = 'vibebox-invm-resize-handle';
		if (spec.resizable === false || isFramelessOverlay) {
			resizeHandle.style.display = 'none';
		}

		root.append(titleBar, contentEl, resizeHandle);
		overlayRoot.appendChild(root);

		let sysMenuHandle: ReturnType<typeof mountOverlaySystemMenu> | null = null;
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
			sysMenuHandle?.dispose();
			sysMenuHandle = null;
			stateListeners.clear();
			try {
				renderCleanup?.();
			} catch (err) {
				console.warn('[inVmAppHost] cleanup failed:', err);
			}
			root.remove();
			windows.delete(winId);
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
			titleBar.style.display = 'none';
			resizeHandle.style.display = 'none';
			contentEl.style.margin = '0';
			contentEl.style.border = '0';
		};

		const applyHwndSync = (ev: GuestHwndSyncEvent): void => {
			if (closed || boundHwnd === null || ev.opcode !== 1) return;
			const visible = (ev.flags & 0x01) !== 0;
			const isFocused = (ev.flags & 0x02) !== 0;
			const isMinimized = (ev.flags & 0x04) !== 0;
			const isMaximized = (ev.flags & 0x08) !== 0;

			if (!visible || isMinimized || ev.clientW <= 0 || ev.clientH <= 0) {
				minimized = isMinimized;
				root.style.display = 'none';
				return;
			}

			minimized = false;
			maximized = isMaximized;
			root.style.display = 'flex';
			contentEl.style.display = '';
			root.dataset.active = isFocused ? 'true' : 'false';

			const fb = getPaintedFramebufferRect();
			if (fb) {
				const scaleX = fb.width / fb.guestWidth;
				const scaleY = fb.height / fb.guestHeight;
				// One-way guest-to-host geometry authority: never echo SetWindowPos back.
				root.style.left = `${fb.left + ev.clientX * scaleX}px`;
				root.style.top = `${fb.top + ev.clientY * scaleY}px`;
				root.style.width = `${ev.clientW * scaleX}px`;
				root.style.height = `${ev.clientH * scaleY}px`;
			}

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
			for (const rec of windows.values()) {
				const isTarget = rec.id === winId;
				rec.root.dataset.active = isTarget ? 'true' : 'false';
				if (isTarget) {
					topZ += 1;
					rec.root.style.zIndex = String(topZ);
				}
			}
			focused = true;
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
			maxGlyphImg.src = maximized ? chromeSpec.restoreGlyph : chromeSpec.maxGlyph;
			applyBounds();
			notifyState();
		};

		const bindDrag = (handle: HTMLElement): (() => void) => {
			const onDown = (ev: PointerEvent): void => {
				if (ev.button !== 0 || (ev.target as HTMLElement)?.closest('button')) return;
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

		const sysMenuCallbacks = {
			onRestore: () => {
				if (maximized) toggleMaximize();
				else if (minimized) focusWindow();
			},
			onMinimize: () => {
				if (!minimized) {
					minimized = true;
					maximized = false;
					contentEl.style.display = 'none';
					applyBounds();
					notifyState();
				}
			},
			onMaximize: () => {
				if (!maximized) toggleMaximize();
			},
			onClose: () => closeWindow(false),
		};

		sysMenuHandle = mountOverlaySystemMenu({
			era,
			windowEl: root,
			anchorEl: sysMenuBtn ?? titleBar,
			isMaximized: () => maximized,
			isMinimized: () => minimized,
			isResizable: spec.resizable !== false,
			callbacks: sysMenuCallbacks,
		});

		titleBar.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			focusWindow(false);
			sysMenuHandle?.open();
		});

		bindDrag(titleBar);

		root.addEventListener('pointerdown', (ev) => {
			const insideContent = contentEl.contains(ev.target as Node | null);
			// Do not steal focus onto wrapper root when clicking inside contentEl (preserves app canvas/input focus).
			focusWindow(!insideContent);
		});

		minBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			minimized = !minimized;
			if (minimized) maximized = false;
			contentEl.style.display = minimized ? 'none' : '';
			applyBounds();
			notifyState();
		});
		maxBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			toggleMaximize();
		});
		closeBtn?.addEventListener('click', (ev) => {
			ev.stopPropagation();
			closeWindow(false);
		});

		resizeHandle.addEventListener('pointerdown', (ev) => {
			if (ev.button !== 0 || maximized || fullscreen || closed || spec.resizable === false || boundHwnd !== null) return;
			ev.stopPropagation();
			ev.preventDefault();
			stopActiveInteraction();
			const startX = ev.clientX;
			const startY = ev.clientY;
			const origW = bounds.width;
			const origH = bounds.height;
			let rafId: number | null = null;
			let pendingX = startX;
			let pendingY = startY;
			const flushResize = (): void => {
				rafId = null;
				if (closed || maximized || fullscreen) return;
				bounds = clampBounds(
					bounds.left,
					bounds.top,
					origW + (pendingX - startX),
					origH + (pendingY - startY),
					minWidth,
					minHeight,
				);
				applyBounds();
			};
			const onMove = (moveEv: PointerEvent): void => {
				pendingX = moveEv.clientX;
				pendingY = moveEv.clientY;
				if (rafId === null) {
					rafId = requestAnimationFrame(flushResize);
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
				cleanup();
			};
			root.dataset.interacting = 'true';
			activeInteractionCleanup = cleanup;
			window.addEventListener('pointermove', onMove, true);
			window.addEventListener('pointerup', onUp, true);
			window.addEventListener('pointercancel', onUp, true);
		});

		applyBounds();
		const desktopWin: DesktopWindow = {
			element: root,
			content: contentEl,
			controls: controlsEl,
			setTitle(title: string) {
				titleTextEl.textContent = title;
			},
			setIcon(icon: string) {
				if (!chromeSpec.hasAppIcon) return;
				if (!iconEl) {
					iconEl = document.createElement('img');
					iconEl.className = 'vibebox-invm-titlebar-icon';
					iconEl.alt = '';
					titleBar.insertBefore(iconEl, titleTextEl);
				}
				iconEl.src = icon;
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
			getBoundHwnd: () => boundHwnd,
			bindToHwnd,
			applyHwndSync,
		});
		appKeyToWindowId.set(key, winId);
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

	const hostApi: DesktopAPI = new Proxy(parentApi, {
		get(target, prop, receiver) {
			switch (prop) {
				case 'openWindow':
					return (spec: WindowSpec) => createOverlayWindow(spec);
				case 'openWebApp':
					return (title: string, url: string, icon?: string, width?: number, height?: number) => {
						return createOverlayWindow({
							title,
							icon,
							width: width ?? 680,
							height: height ?? 440,
							render: (win) => {
								win.content.style.overflow = 'hidden';
								const iframe = document.createElement('iframe');
								iframe.src = url;
								iframe.allow = 'pointer-lock; autoplay; gamepad; fullscreen';
								iframe.style.width = '100%';
								iframe.style.height = '100%';
								iframe.style.border = '0';
								iframe.style.display = 'block';
								const pointerShield = document.createElement('div');
								pointerShield.className = 'vibebox-invm-pointer-shield';
								const syncPointerShield = () => {
									const locked = document.pointerLockElement;
									const inside = locked !== null && (locked === iframe || win.content.contains(locked));
									pointerShield.style.pointerEvents = inside ? 'none' : '';
								};
								document.addEventListener('pointerlockchange', syncPointerShield);
								const observer = new MutationObserver(() => {
									if (!iframe.isConnected) {
										document.removeEventListener('pointerlockchange', syncPointerShield);
										observer.disconnect();
									}
								});
								win.content.append(iframe, pointerShield);
								if (win.content.parentElement) {
									observer.observe(win.content.parentElement, { childList: true });
								}
							},
						});
					};
				case 'openBrowser':
					return (url?: string) => {
						if (disposed) return;
						if (inVmBrowserLauncherDelegate) {
							inVmBrowserLauncherDelegate(hostApi, url);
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

	const launchAsync = async (rawAppId: string): Promise<void> => {
		const trimmed = rawAppId.trim();
		if (!trimmed || disposed) return;
		const normalizedKey = trimmed.toLowerCase();
		const existingId = appKeyToWindowId.get(normalizedKey);
		if (existingId) {
			const existing = windows.get(existingId);
			if (existing) {
				existing.focus();
				return;
			}
			appKeyToWindowId.delete(normalizedKey);
		}

		activeKey = normalizedKey;
		try {
			if (!inVmAppLauncherDelegate || disposed) return;
			await inVmAppLauncherDelegate(trimmed, hostApi, presetKey);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			console.error(`[inVmAppHost] failed to launch "${trimmed}":`, err);
			if (!disposed) {
				createOverlayWindow({
					title: `Failed to launch ${trimmed}`,
					width: 420,
					height: 180,
					render: (win) => {
						const body = document.createElement('div');
						body.style.padding = '12px';
						body.style.fontFamily = 'sans-serif';
						body.style.fontSize = '13px';
						body.style.lineHeight = '1.45';
						body.style.whiteSpace = 'normal';
						body.style.wordBreak = 'break-word';
						body.style.color = '#111';
						body.textContent = msg;
						win.content.appendChild(body);
					},
				});
			}
		} finally {
			if (activeKey === normalizedKey) {
				activeKey = '';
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
				const existingId = hwndToWindowId.get(hwnd);
				if (existingId) {
					hwndToWindowId.delete(hwnd);
					windows.get(existingId)?.close(true);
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
			// Bind the most recently opened unbound overlay window to this real guest HWND.
			let candidate: OverlayWindowRecord | null = null;
			for (const rec of windows.values()) {
				if (rec.getBoundHwnd() === null) {
					candidate = rec;
				}
			}
			if (!candidate) return;
			candidate.bindToHwnd(hwnd);
			candidate.applyHwndSync(ev);
		},
		reconcileAliveHwnds(aliveHwnds: ReadonlySet<number>) {
			if (disposed) return;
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
		closeAll() {
			for (const rec of [...windows.values()]) {
				rec.close(true);
			}
			windows.clear();
			appKeyToWindowId.clear();
			hwndToWindowId.clear();
		},
		dispose() {
			disposed = true;
			for (const rec of [...windows.values()]) {
				rec.close(true);
			}
			windows.clear();
			appKeyToWindowId.clear();
			hwndToWindowId.clear();
			overlayRoot.remove();
		},
	};
}
