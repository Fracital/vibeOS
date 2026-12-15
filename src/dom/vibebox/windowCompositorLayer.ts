// DOM + Canvas per-window compositor layer for vibeBox native Windows sessions.
// Interleaves native Windows OS windows (per-window canvases clipped to HWND bounds)
// with Electron/iframe DOM windows in a single unified z-order stack, while keeping
// the desktop base canvas at z=1 and the Windows shell (taskbar, Start menu, search,
// tray flyouts, context menus) strictly on top at z=950.
import { computePaintedVideoRect, type CanvasObjectFit } from './core/mouseSync';

export const COMPOSITOR_Z_BASE = 1;
export const COMPOSITOR_Z_WINDOW_MIN = 10;
export const COMPOSITOR_Z_WINDOW_MAX = 900;
export const COMPOSITOR_Z_SHELL_OVERLAY = 950;

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export type CompositorWindowKind = 'native' | 'iframe';

export interface CompositorWindowEntry {
	kind: CompositorWindowKind;
	id: string;
	zIndex: number;
	bounds: Rect;
	visible: boolean;
	minimized: boolean;
}

export interface NativeWindowDescriptor {
	id: string;
	bounds: Rect;
	visible?: boolean;
	minimized?: boolean;
	maximized?: boolean;
	title?: string;
	app?: string;
}

export interface IframeWindowDescriptor {
	id: string;
	element: HTMLElement;
	bounds: Rect;
	visible?: boolean;
	minimized?: boolean;
}

export interface ShellOverlayState {
	taskbarHeight: number;
	startOpen?: boolean;
	searchOpen?: boolean;
	startAllPrograms?: boolean;
	contextMenuOpen?: boolean;
	trayFlyout?: string | null;
	popupRects?: readonly Rect[];
	extraRects?: readonly Rect[];
}

export interface BlitSourceRgba {
	readonly data: Uint8Array | Uint8ClampedArray;
	readonly width: number;
	readonly height: number;
}

export interface BlitRegionOptions {
	forceOpaque?: boolean;
	scratch?: Uint8ClampedArray<ArrayBuffer>;
}

export interface BlitRegionResult {
	blitted: boolean;
	clipped: Rect;
	scratch?: Uint8ClampedArray<ArrayBuffer>;
}

export interface WindowCompositorCallbacks {
	onFocusNative?: (id: string) => void;
	onFocusIframe?: (id: string) => void;
	onZOrderChange?: (zOrder: readonly CompositorWindowEntry[]) => void;
	onNativePointerEvent?: (
		type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'wheel' | 'contextmenu',
		ev: Event,
		nativeWindowId: string | null
	) => void;
}

export interface WindowCompositorOptions {
	container: HTMLElement;
	baseCanvas: HTMLCanvasElement;
	callbacks?: WindowCompositorCallbacks;
	/** Force per-window canvas compositing even when no iframe windows are open. */
	alwaysComposite?: boolean;
}

export function clipRectToBounds(rect: Rect, maxWidth: number, maxHeight: number): Rect {
	if (
		maxWidth <= 0 ||
		maxHeight <= 0 ||
		!Number.isFinite(rect.x) ||
		!Number.isFinite(rect.y) ||
		!Number.isFinite(rect.width) ||
		!Number.isFinite(rect.height) ||
		rect.width <= 0 ||
		rect.height <= 0
	) {
		return { x: 0, y: 0, width: 0, height: 0 };
	}
	const x0 = Math.max(0, Math.floor(rect.x));
	const y0 = Math.max(0, Math.floor(rect.y));
	const x1 = Math.min(Math.floor(maxWidth), Math.ceil(rect.x + rect.width));
	const y1 = Math.min(Math.floor(maxHeight), Math.ceil(rect.y + rect.height));
	return {
		x: x0,
		y: y0,
		width: Math.max(0, x1 - x0),
		height: Math.max(0, y1 - y0),
	};
}

function isCanvasSource(src: BlitSourceRgba | HTMLCanvasElement): src is HTMLCanvasElement {
	return typeof (src as BlitSourceRgba).data === 'undefined';
}

export function blitNativeWindowRegion(
	source: BlitSourceRgba | HTMLCanvasElement,
	region: Rect,
	targetCanvas: HTMLCanvasElement,
	options: BlitRegionOptions = {}
): BlitRegionResult {
	const srcW = source.width | 0;
	const srcH = source.height | 0;
	const clipped = clipRectToBounds(region, srcW, srcH);
	if (clipped.width <= 0 || clipped.height <= 0) {
		return { blitted: false, clipped, scratch: options.scratch };
	}

	if (targetCanvas.width !== clipped.width) targetCanvas.width = clipped.width;
	if (targetCanvas.height !== clipped.height) targetCanvas.height = clipped.height;

	const ctx = targetCanvas.getContext('2d', { alpha: false }) ?? targetCanvas.getContext('2d');
	if (!ctx) {
		return { blitted: false, clipped, scratch: options.scratch };
	}

	if (isCanvasSource(source)) {
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(
			source,
			clipped.x,
			clipped.y,
			clipped.width,
			clipped.height,
			0,
			0,
			clipped.width,
			clipped.height
		);
		return { blitted: true, clipped, scratch: options.scratch };
	}

	const expectedBytes = srcW * srcH * 4;
	if (source.data.length < expectedBytes) {
		return { blitted: false, clipped, scratch: options.scratch };
	}

	const neededBytes = clipped.width * clipped.height * 4;
	const scratch: Uint8ClampedArray<ArrayBuffer> =
		options.scratch && options.scratch.length === neededBytes
			? options.scratch
			: new Uint8ClampedArray(neededBytes);
	const forceOpaque = options.forceOpaque !== false;
	const srcStride = srcW * 4;
	const dstStride = clipped.width * 4;
	const srcData = source.data;

	for (let row = 0; row < clipped.height; row++) {
		const srcStart = (clipped.y + row) * srcStride + clipped.x * 4;
		const dstStart = row * dstStride;
		scratch.set(srcData.subarray(srcStart, srcStart + dstStride), dstStart);
		if (forceOpaque) {
			for (let px = dstStart + 3; px < dstStart + dstStride; px += 4) {
				scratch[px] = 255;
			}
		}
	}

	if (typeof ImageData === 'function') {
		ctx.putImageData(new ImageData(scratch, clipped.width, clipped.height), 0, 0);
	} else if (typeof ctx.createImageData === 'function') {
		const imgData = ctx.createImageData(clipped.width, clipped.height);
		imgData.data.set(scratch);
		ctx.putImageData(imgData, 0, 0);
	} else {
		ctx.putImageData({ data: scratch, width: clipped.width, height: clipped.height } as ImageData, 0, 0);
	}

	return { blitted: true, clipped, scratch };
}

interface InternalNativeWindow {
	entry: CompositorWindowEntry;
	canvas: HTMLCanvasElement | null;
	scratch: Uint8ClampedArray<ArrayBuffer> | undefined;
	cleanupFns: Array<() => void>;
}

interface InternalIframeWindow {
	entry: CompositorWindowEntry;
	element: HTMLElement;
	cleanupFns: Array<() => void>;
}

interface InternalPopupCanvas {
	canvas: HTMLCanvasElement;
	scratch: Uint8ClampedArray<ArrayBuffer> | undefined;
	cleanupFns: Array<() => void>;
}

interface ViewportTransform {
	offsetX: number;
	offsetY: number;
	scaleX: number;
	scaleY: number;
}

function sameRect(a: Rect, b: Rect): boolean {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function isShellPopupOpen(state: ShellOverlayState): boolean {
	return Boolean(
		state.startOpen ||
			state.searchOpen ||
			state.startAllPrograms ||
			state.contextMenuOpen ||
			(state.trayFlyout && state.trayFlyout !== 'none') ||
			(state.popupRects && state.popupRects.length > 0) ||
			(state.extraRects && state.extraRects.length > 0)
	);
}

export class WindowCompositorLayer {
	private readonly container: HTMLElement;
	private readonly doc: Document;
	private readonly baseCanvas: HTMLCanvasElement;
	private readonly callbacks: WindowCompositorCallbacks;
	private readonly alwaysComposite: boolean;

	private readonly nativeWindows = new Map<string, InternalNativeWindow>();
	private readonly iframeWindows = new Map<string, InternalIframeWindow>();
	private zOrder: CompositorWindowEntry[] = [];
	private nextZ = COMPOSITOR_Z_WINDOW_MIN;
	private lastNativeOrderKey = '';

	private shellCanvas: HTMLCanvasElement | null = null;
	private shellScratch: Uint8ClampedArray<ArrayBuffer> | undefined;
	private shellCleanupFns: Array<() => void> = [];
	private popupCanvases: InternalPopupCanvas[] = [];
	private shellState: ShellOverlayState = { taskbarHeight: 0 };
	private lastFbWidth = 0;
	private lastFbHeight = 0;
	private disposed = false;

	private readonly onWindowBlur: () => void;

	constructor(options: WindowCompositorOptions) {
		this.container = options.container;
		this.doc = options.container.ownerDocument ?? document;
		this.baseCanvas = options.baseCanvas;
		this.callbacks = options.callbacks ?? {};
		this.alwaysComposite = Boolean(options.alwaysComposite);

		if (this.baseCanvas.style) {
			if (!this.baseCanvas.style.position) {
				this.baseCanvas.style.position = 'relative';
			}
			this.baseCanvas.style.zIndex = String(COMPOSITOR_Z_BASE);
		}

		// Detect clicks inside embedded iframes via window blur + document.activeElement.
		this.onWindowBlur = () => {
			if (this.disposed || this.iframeWindows.size === 0) return;
			const activeEl = this.doc.activeElement;
			if (!activeEl) return;
			for (const [id, rec] of this.iframeWindows) {
				if (rec.element === activeEl || (typeof rec.element.contains === 'function' && rec.element.contains(activeEl))) {
					this.focusIframe(id);
					break;
				}
			}
		};
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('blur', this.onWindowBlur);
		}
	}

	isCompositingActive(): boolean {
		return !this.disposed && (this.alwaysComposite || this.iframeWindows.size > 0);
	}

	getZOrder(): readonly CompositorWindowEntry[] {
		return this.zOrder.map((e) => ({
			...e,
			bounds: { ...e.bounds },
		}));
	}

	getBaseZIndex(): number {
		return COMPOSITOR_Z_BASE;
	}

	getShellOverlayZIndex(): number {
		return COMPOSITOR_Z_SHELL_OVERLAY;
	}

	getNativeWindowCanvas(id: string): HTMLCanvasElement | null {
		return this.nativeWindows.get(id)?.canvas ?? null;
	}

	getShellOverlayCanvas(): HTMLCanvasElement | null {
		return this.shellCanvas;
	}

	getShellPopupCanvases(): readonly HTMLCanvasElement[] {
		return this.popupCanvases.map((p) => p.canvas);
	}

	getNativeCanvasCount(): number {
		let count = 0;
		for (const rec of this.nativeWindows.values()) {
			if (rec.canvas) count++;
		}
		return count;
	}

	registerIframe(desc: IframeWindowDescriptor): CompositorWindowEntry {
		if (this.disposed) {
			return {
				kind: 'iframe',
				id: desc.id,
				zIndex: COMPOSITOR_Z_WINDOW_MIN,
				bounds: { ...desc.bounds },
				visible: false,
				minimized: true,
			};
		}

		const existing = this.iframeWindows.get(desc.id);
		if (existing) {
			this.updateIframe(desc.id, desc);
			return { ...existing.entry, bounds: { ...existing.entry.bounds } };
		}

		// Flatten ElectronWindowsHost's .vbe-overlay-layer stacking context so iframe
		// windows and native window canvases truly interleave inside container.
		this.flattenIframeOverlayStackingContext(desc.element);

		const entry: CompositorWindowEntry = {
			kind: 'iframe',
			id: desc.id,
			zIndex: this.allocateTopZ(),
			bounds: { ...desc.bounds },
			visible: desc.visible !== false && !desc.minimized,
			minimized: Boolean(desc.minimized),
		};

		const cleanupFns: Array<() => void> = [];
		const onPointerDown = (ev: Event): void => {
			const target = ev?.target as Partial<Element> | null | undefined;
			if (typeof target?.closest === 'function' && target.closest('.vbe-cap-buttons')) {
				return;
			}
			this.focusIframe(desc.id);
		};
		if (typeof desc.element.addEventListener === 'function') {
			desc.element.addEventListener('pointerdown', onPointerDown, true);
			cleanupFns.push(() => desc.element.removeEventListener('pointerdown', onPointerDown, true));
		}

		this.iframeWindows.set(desc.id, {
			entry,
			element: desc.element,
			cleanupFns,
		});
		this.zOrder.push(entry);
		this.normalizeZOrder();
		this.applyDomLayers();
		this.emitZOrderChange();
		return { ...entry, bounds: { ...entry.bounds } };
	}

	updateIframe(
		id: string,
		patch: Partial<Pick<IframeWindowDescriptor, 'bounds' | 'visible' | 'minimized'>>
	): void {
		const rec = this.iframeWindows.get(id);
		if (!rec || this.disposed) return;
		let changed = false;
		if (patch.bounds && !sameRect(rec.entry.bounds, patch.bounds)) {
			rec.entry.bounds = { ...patch.bounds };
			changed = true;
		}
		if (typeof patch.minimized === 'boolean' && rec.entry.minimized !== patch.minimized) {
			rec.entry.minimized = patch.minimized;
			changed = true;
		}
		const nextVisible =
			typeof patch.visible === 'boolean'
				? patch.visible && !rec.entry.minimized
				: !rec.entry.minimized;
		if (rec.entry.visible !== nextVisible) {
			rec.entry.visible = nextVisible;
			changed = true;
		}
		this.flattenIframeOverlayStackingContext(rec.element);
		if (rec.element.style) {
			rec.element.style.zIndex = String(rec.entry.zIndex);
		}
		if (changed) {
			this.emitZOrderChange();
		}
	}

	unregisterIframe(id: string): boolean {
		const rec = this.iframeWindows.get(id);
		if (!rec) return false;
		for (const fn of rec.cleanupFns) fn();
		rec.cleanupFns.length = 0;
		this.iframeWindows.delete(id);
		this.zOrder = this.zOrder.filter((e) => !(e.kind === 'iframe' && e.id === id));
		this.normalizeZOrder();
		if (!this.isCompositingActive()) {
			this.teardownDynamicCanvases();
		} else {
			this.applyDomLayers();
		}
		this.emitZOrderChange();
		return true;
	}

	syncNativeWindows(windows: readonly NativeWindowDescriptor[]): void {
		if (this.disposed) return;
		const nextIds = new Set<string>();
		let changed = false;
		let newlyAddedIds: string[] = [];

		for (const desc of windows) {
			const id = String(desc.id);
			nextIds.add(id);
			const minimized = Boolean(desc.minimized);
			const visible = desc.visible !== false && !minimized;
			const existing = this.nativeWindows.get(id);

			if (!existing) {
				const entry: CompositorWindowEntry = {
					kind: 'native',
					id,
					zIndex: this.allocateTopZ(),
					bounds: { ...desc.bounds },
					visible,
					minimized,
				};
				this.nativeWindows.set(id, {
					entry,
					canvas: null,
					scratch: undefined,
					cleanupFns: [],
				});
				this.zOrder.push(entry);
				newlyAddedIds.push(id);
				changed = true;
			} else {
				if (!sameRect(existing.entry.bounds, desc.bounds)) {
					existing.entry.bounds = { ...desc.bounds };
					changed = true;
				}
				if (existing.entry.minimized !== minimized) {
					existing.entry.minimized = minimized;
					changed = true;
				}
				if (existing.entry.visible !== visible) {
					existing.entry.visible = visible;
					changed = true;
				}
			}
		}

		// Remove closed native windows and clean up their canvases immediately.
		for (const [id, rec] of [...this.nativeWindows.entries()]) {
			if (!nextIds.has(id)) {
				this.destroyNativeCanvas(rec);
				this.nativeWindows.delete(id);
				this.zOrder = this.zOrder.filter((e) => !(e.kind === 'native' && e.id === id));
				changed = true;
			}
		}

		// Detect guest-side native z-order changes (for example Alt+Tab inside guest)
		// without stealing focus from an iframe when native order did not change.
		const visibleNativeOrder = windows
			.filter((w) => !w.minimized && w.visible !== false)
			.map((w) => String(w.id));
		const orderKey = visibleNativeOrder.join(',');
		if (
			orderKey !== this.lastNativeOrderKey &&
			this.lastNativeOrderKey !== '' &&
			newlyAddedIds.length === 0 &&
			visibleNativeOrder.length > 0
		) {
			const prevList = this.lastNativeOrderKey.split(',').filter(Boolean);
			const prevTop = prevList[prevList.length - 1];
			const nextTop = visibleNativeOrder[visibleNativeOrder.length - 1];
			if (nextTop && nextTop !== prevTop && this.nativeWindows.has(nextTop)) {
				const topRec = this.nativeWindows.get(nextTop)!;
				topRec.entry.zIndex = this.allocateTopZ();
				changed = true;
			}
		}
		this.lastNativeOrderKey = orderKey;

		if (changed) {
			this.normalizeZOrder();
		}

		if (this.isCompositingActive()) {
			this.applyDomLayers();
		} else {
			this.teardownDynamicCanvases();
		}

		if (changed) {
			this.emitZOrderChange();
		}
	}

	syncShellOverlay(state: ShellOverlayState): void {
		if (this.disposed) return;
		this.shellState = {
			taskbarHeight: Math.max(0, Math.round(state.taskbarHeight || 0)),
			startOpen: Boolean(state.startOpen),
			searchOpen: Boolean(state.searchOpen),
			startAllPrograms: Boolean(state.startAllPrograms),
			contextMenuOpen: Boolean(state.contextMenuOpen),
			trayFlyout: state.trayFlyout ?? 'none',
			popupRects: state.popupRects ? state.popupRects.map((r) => ({ ...r })) : undefined,
			extraRects: state.extraRects ? state.extraRects.map((r) => ({ ...r })) : undefined,
		};
		if (this.isCompositingActive()) {
			this.syncShellLayers(this.lastFbWidth, this.lastFbHeight);
		} else {
			this.destroyShellLayers();
		}
	}

	focusNative(id: string): boolean {
		const rec = this.nativeWindows.get(id);
		if (!rec || this.disposed) return false;
		rec.entry.zIndex = this.allocateTopZ();
		this.normalizeZOrder();
		if (this.isCompositingActive()) {
			this.applyDomLayers();
		}
		this.callbacks.onFocusNative?.(id);
		this.emitZOrderChange();
		return true;
	}

	focusIframe(id: string): boolean {
		const rec = this.iframeWindows.get(id);
		if (!rec || this.disposed) return false;
		rec.entry.zIndex = this.allocateTopZ();
		this.normalizeZOrder();
		this.applyDomLayers();
		this.callbacks.onFocusIframe?.(id);
		this.emitZOrderChange();
		return true;
	}

	compositeFrame(source: BlitSourceRgba | HTMLCanvasElement): void {
		if (this.disposed) return;
		const fbW = source.width | 0;
		const fbH = source.height | 0;
		if (fbW <= 0 || fbH <= 0) return;
		this.lastFbWidth = fbW;
		this.lastFbHeight = fbH;

		if (!this.isCompositingActive()) {
			return;
		}

		const transform = this.computeViewportTransform(fbW, fbH);

		// Blit each visible, non-minimized native window into its dedicated positioned canvas.
		for (const rec of this.nativeWindows.values()) {
			if (!rec.entry.visible || rec.entry.minimized) {
				this.destroyNativeCanvas(rec);
				continue;
			}
			const clipped = clipRectToBounds(rec.entry.bounds, fbW, fbH);
			if (clipped.width <= 0 || clipped.height <= 0) {
				this.destroyNativeCanvas(rec);
				continue;
			}
			const canvas = this.ensureNativeCanvas(rec);
			this.positionCanvasElement(canvas, clipped, transform, rec.entry.zIndex);
			const res = blitNativeWindowRegion(source, clipped, canvas, {
				forceOpaque: true,
				scratch: rec.scratch,
			});
			rec.scratch = res.scratch;
		}

		// Keep iframe z-indices synchronized with the unified stack.
		for (const rec of this.iframeWindows.values()) {
			this.flattenIframeOverlayStackingContext(rec.element);
			if (rec.element.style) {
				rec.element.style.zIndex = String(rec.entry.zIndex);
			}
		}

		// Blit the always-on-top Windows taskbar strip (z = 950).
		const taskbarRect = this.computeTaskbarRect(fbW, fbH);
		if (taskbarRect) {
			const shellCanvas = this.ensureShellCanvas();
			this.positionCanvasElement(shellCanvas, taskbarRect, transform, COMPOSITOR_Z_SHELL_OVERLAY);
			const shellRes = blitNativeWindowRegion(source, taskbarRect, shellCanvas, {
				forceOpaque: true,
				scratch: this.shellScratch,
			});
			this.shellScratch = shellRes.scratch;
		} else {
			this.destroyShellCanvas();
		}

		// Blit ONLY exact shell popup rects (Start menu, search, tray flyout, context menu)
		// on dedicated z = 950 canvases so open Electron/Prism windows stay visible underneath.
		const popupRects = this.computeShellPopupRects(fbW, fbH);
		this.ensurePopupCanvasCount(popupRects.length);
		for (let i = 0; i < popupRects.length; i++) {
			const popup = this.popupCanvases[i];
			const rect = popupRects[i];
			this.positionCanvasElement(popup.canvas, rect, transform, COMPOSITOR_Z_SHELL_OVERLAY);
			const res = blitNativeWindowRegion(source, rect, popup.canvas, {
				forceOpaque: true,
				scratch: popup.scratch,
			});
			popup.scratch = res.scratch;
		}
	}

	updateLayout(): void {
		if (this.disposed || !this.isCompositingActive()) return;
		if (this.lastFbWidth <= 0 || this.lastFbHeight <= 0) return;
		const transform = this.computeViewportTransform(this.lastFbWidth, this.lastFbHeight);
		for (const rec of this.nativeWindows.values()) {
			if (!rec.canvas || !rec.entry.visible || rec.entry.minimized) continue;
			const clipped = clipRectToBounds(rec.entry.bounds, this.lastFbWidth, this.lastFbHeight);
			if (clipped.width > 0 && clipped.height > 0) {
				this.positionCanvasElement(rec.canvas, clipped, transform, rec.entry.zIndex);
			}
		}
		this.syncShellLayers(this.lastFbWidth, this.lastFbHeight);
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
			window.removeEventListener('blur', this.onWindowBlur);
		}
		for (const rec of this.nativeWindows.values()) {
			this.destroyNativeCanvas(rec);
		}
		this.nativeWindows.clear();
		for (const rec of this.iframeWindows.values()) {
			for (const fn of rec.cleanupFns) fn();
			rec.cleanupFns.length = 0;
		}
		this.iframeWindows.clear();
		this.destroyShellLayers();
		this.zOrder = [];
		this.lastNativeOrderKey = '';
	}

	private allocateTopZ(): number {
		const z = this.nextZ++;
		if (z >= COMPOSITOR_Z_WINDOW_MAX) {
			this.normalizeZOrder();
			return this.nextZ++;
		}
		return z;
	}

	private normalizeZOrder(): void {
		this.zOrder.sort((a, b) => a.zIndex - b.zIndex);
		let z = COMPOSITOR_Z_WINDOW_MIN;
		for (const entry of this.zOrder) {
			entry.zIndex = Math.min(COMPOSITOR_Z_WINDOW_MAX, z);
			z++;
		}
		this.nextZ = Math.min(COMPOSITOR_Z_WINDOW_MAX, z);
	}

	private flattenIframeOverlayStackingContext(element: HTMLElement): void {
		const parent = element.parentElement ?? (element.parentNode as HTMLElement | null);
		if (!parent || !parent.style) return;
		const isOverlay =
			parent.dataset?.electronWindowsOverlay === 'true' ||
			(typeof parent.classList?.contains === 'function' && parent.classList.contains('vbe-overlay-layer'));
		if (isOverlay && parent.style.zIndex !== 'auto') {
			parent.style.zIndex = 'auto';
		}
	}

	private applyDomLayers(): void {
		const active = this.isCompositingActive();
		if (this.baseCanvas.style) {
			this.baseCanvas.style.zIndex = String(COMPOSITOR_Z_BASE);
		}

		for (const rec of this.iframeWindows.values()) {
			this.flattenIframeOverlayStackingContext(rec.element);
			if (rec.element.style) {
				rec.element.style.zIndex = String(rec.entry.zIndex);
			}
		}

		if (!active) {
			this.teardownDynamicCanvases();
			return;
		}

		const fbW = this.lastFbWidth || this.baseCanvas.width || 1024;
		const fbH = this.lastFbHeight || this.baseCanvas.height || 768;
		const transform = this.computeViewportTransform(fbW, fbH);

		for (const rec of this.nativeWindows.values()) {
			if (!rec.entry.visible || rec.entry.minimized) {
				this.destroyNativeCanvas(rec);
				continue;
			}
			const clipped = clipRectToBounds(rec.entry.bounds, fbW, fbH);
			if (clipped.width <= 0 || clipped.height <= 0) {
				this.destroyNativeCanvas(rec);
				continue;
			}
			const canvas = this.ensureNativeCanvas(rec);
			this.positionCanvasElement(canvas, clipped, transform, rec.entry.zIndex);
		}

		this.syncShellLayers(fbW, fbH);
	}

	private teardownDynamicCanvases(): void {
		for (const rec of this.nativeWindows.values()) {
			this.destroyNativeCanvas(rec);
		}
		this.destroyShellLayers();
	}

	private ensureNativeCanvas(rec: InternalNativeWindow): HTMLCanvasElement {
		if (rec.canvas) return rec.canvas;
		const canvas = this.doc.createElement('canvas');
		// Include vibebox-guest-window so vibebox.css does not override width/height to 100%.
		canvas.className = 'vibebox-guest-window vbc-native-win-canvas';
		canvas.dataset.vbcNativeId = rec.entry.id;
		canvas.style.position = 'absolute';
		canvas.style.pointerEvents = 'auto';
		canvas.style.display = 'block';
		canvas.style.imageRendering = 'auto';
		canvas.style.zIndex = String(rec.entry.zIndex);

		const onPointerDown = (ev: Event): void => {
			this.focusNative(rec.entry.id);
			this.callbacks.onNativePointerEvent?.('pointerdown', ev, rec.entry.id);
		};
		const onPointerMove = (ev: Event): void => {
			this.callbacks.onNativePointerEvent?.('pointermove', ev, rec.entry.id);
		};
		const onPointerUp = (ev: Event): void => {
			this.callbacks.onNativePointerEvent?.('pointerup', ev, rec.entry.id);
		};
		const onPointerCancel = (ev: Event): void => {
			this.callbacks.onNativePointerEvent?.('pointercancel', ev, rec.entry.id);
		};
		const onWheel = (ev: Event): void => {
			this.callbacks.onNativePointerEvent?.('wheel', ev, rec.entry.id);
		};
		const onContext = (ev: Event): void => {
			ev.preventDefault?.();
			this.callbacks.onNativePointerEvent?.('contextmenu', ev, rec.entry.id);
		};

		if (typeof canvas.addEventListener === 'function') {
			canvas.addEventListener('pointerdown', onPointerDown);
			canvas.addEventListener('pointermove', onPointerMove);
			canvas.addEventListener('pointerup', onPointerUp);
			canvas.addEventListener('pointercancel', onPointerCancel);
			canvas.addEventListener('wheel', onWheel, { passive: false });
			canvas.addEventListener('contextmenu', onContext);
			rec.cleanupFns.push(() => {
				canvas.removeEventListener('pointerdown', onPointerDown);
				canvas.removeEventListener('pointermove', onPointerMove);
				canvas.removeEventListener('pointerup', onPointerUp);
				canvas.removeEventListener('pointercancel', onPointerCancel);
				canvas.removeEventListener('wheel', onWheel);
				canvas.removeEventListener('contextmenu', onContext);
			});
		}

		this.container.appendChild(canvas);
		rec.canvas = canvas;
		return canvas;
	}

	private destroyNativeCanvas(rec: InternalNativeWindow): void {
		if (!rec.canvas) return;
		for (const fn of rec.cleanupFns) fn();
		rec.cleanupFns.length = 0;
		rec.canvas.remove();
		rec.canvas = null;
		rec.scratch = undefined;
	}

	private createShellOverlayCanvasElement(
		className: string,
		datasetKey: 'vbcShellOverlay' | 'vbcShellPopup',
		cleanupFns: Array<() => void>
	): HTMLCanvasElement {
		const canvas = this.doc.createElement('canvas');
		canvas.className = className;
		canvas.dataset[datasetKey] = 'true';
		canvas.style.position = 'absolute';
		canvas.style.pointerEvents = 'auto';
		canvas.style.display = 'block';
		canvas.style.imageRendering = 'auto';
		canvas.style.zIndex = String(COMPOSITOR_Z_SHELL_OVERLAY);

		const forward = (
			type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'wheel' | 'contextmenu'
		) => (ev: Event): void => {
			if (type === 'contextmenu') ev.preventDefault?.();
			this.callbacks.onNativePointerEvent?.(type, ev, null);
		};
		const onDown = forward('pointerdown');
		const onMove = forward('pointermove');
		const onUp = forward('pointerup');
		const onCancel = forward('pointercancel');
		const onWheel = forward('wheel');
		const onContext = forward('contextmenu');

		if (typeof canvas.addEventListener === 'function') {
			canvas.addEventListener('pointerdown', onDown);
			canvas.addEventListener('pointermove', onMove);
			canvas.addEventListener('pointerup', onUp);
			canvas.addEventListener('pointercancel', onCancel);
			canvas.addEventListener('wheel', onWheel, { passive: false });
			canvas.addEventListener('contextmenu', onContext);
			cleanupFns.push(() => {
				canvas.removeEventListener('pointerdown', onDown);
				canvas.removeEventListener('pointermove', onMove);
				canvas.removeEventListener('pointerup', onUp);
				canvas.removeEventListener('pointercancel', onCancel);
				canvas.removeEventListener('wheel', onWheel);
				canvas.removeEventListener('contextmenu', onContext);
			});
		}

		this.container.appendChild(canvas);
		return canvas;
	}

	private ensureShellCanvas(): HTMLCanvasElement {
		if (this.shellCanvas) return this.shellCanvas;
		const canvas = this.createShellOverlayCanvasElement(
			'vibebox-guest-window vbc-shell-overlay-canvas',
			'vbcShellOverlay',
			this.shellCleanupFns
		);
		this.shellCanvas = canvas;
		return canvas;
	}

	private destroyShellCanvas(): void {
		if (!this.shellCanvas) return;
		for (const fn of this.shellCleanupFns) fn();
		this.shellCleanupFns.length = 0;
		this.shellCanvas.remove();
		this.shellCanvas = null;
		this.shellScratch = undefined;
	}

	private ensurePopupCanvasCount(count: number): void {
		while (this.popupCanvases.length > count) {
			const removed = this.popupCanvases.pop()!;
			for (const fn of removed.cleanupFns) fn();
			removed.cleanupFns.length = 0;
			removed.canvas.remove();
			removed.scratch = undefined;
		}
		while (this.popupCanvases.length < count) {
			const cleanupFns: Array<() => void> = [];
			const canvas = this.createShellOverlayCanvasElement(
				'vibebox-guest-window vbc-shell-popup-canvas',
				'vbcShellPopup',
				cleanupFns
			);
			this.popupCanvases.push({ canvas, scratch: undefined, cleanupFns });
		}
	}

	private destroyPopupCanvases(): void {
		this.ensurePopupCanvasCount(0);
	}

	private destroyShellLayers(): void {
		this.destroyShellCanvas();
		this.destroyPopupCanvases();
	}

	private computeTaskbarRect(fbW: number, fbH: number): Rect | null {
		if (fbW <= 0 || fbH <= 0) return null;
		const tbH = Math.min(fbH, Math.max(0, Math.round(this.shellState.taskbarHeight)));
		if (tbH <= 0) return null;
		return { x: 0, y: fbH - tbH, width: fbW, height: tbH };
	}

	private computeShellPopupRects(fbW: number, fbH: number): Rect[] {
		if (fbW <= 0 || fbH <= 0) return [];
		const explicit: Rect[] = [];
		const pushClipped = (r: Rect): void => {
			const c = clipRectToBounds(r, fbW, fbH);
			if (c.width > 0 && c.height > 0) explicit.push(c);
		};
		if (this.shellState.popupRects) {
			for (const r of this.shellState.popupRects) pushClipped(r);
		}
		if (this.shellState.extraRects) {
			for (const r of this.shellState.extraRects) pushClipped(r);
		}
		if (explicit.length > 0) return explicit;
		if (!isShellPopupOpen(this.shellState)) return [];

		// Tight default popup bounds when exact popupRects are not supplied, so
		// Start Menu / Search / Tray flyouts never cover open Electron/Prism windows.
		const tbH = Math.min(fbH, Math.max(0, Math.round(this.shellState.taskbarHeight)));
		const usableH = Math.max(0, fbH - tbH);
		if (usableH <= 0) return [];

		const defaults: Rect[] = [];
		if (this.shellState.startOpen || this.shellState.startAllPrograms) {
			const w = Math.min(fbW, this.shellState.startAllPrograms ? 520 : 420);
			const h = Math.min(usableH, 520);
			defaults.push({ x: 0, y: Math.max(0, usableH - h), width: w, height: h });
		}
		if (this.shellState.searchOpen) {
			const w = Math.min(fbW, 460);
			const h = Math.min(usableH, 540);
			defaults.push({ x: 0, y: Math.max(0, usableH - h), width: w, height: h });
		}
		if (this.shellState.trayFlyout && this.shellState.trayFlyout !== 'none') {
			const w = Math.min(fbW, 340);
			const h = Math.min(usableH, 360);
			defaults.push({ x: Math.max(0, fbW - w), y: Math.max(0, usableH - h), width: w, height: h });
		}
		if (this.shellState.contextMenuOpen && defaults.length === 0) {
			const w = Math.min(fbW, 240);
			const h = Math.min(usableH, 300);
			defaults.push({ x: 0, y: 0, width: w, height: h });
		}
		return defaults;
	}

	private syncShellLayers(fbW: number, fbH: number): void {
		const effW = fbW || this.baseCanvas.width || 1024;
		const effH = fbH || this.baseCanvas.height || 768;
		const transform = this.computeViewportTransform(effW, effH);

		const taskbarRect = this.computeTaskbarRect(effW, effH);
		if (taskbarRect) {
			const shellCanvas = this.ensureShellCanvas();
			this.positionCanvasElement(shellCanvas, taskbarRect, transform, COMPOSITOR_Z_SHELL_OVERLAY);
		} else {
			this.destroyShellCanvas();
		}

		const popupRects = this.computeShellPopupRects(effW, effH);
		this.ensurePopupCanvasCount(popupRects.length);
		for (let i = 0; i < popupRects.length; i++) {
			this.positionCanvasElement(
				this.popupCanvases[i].canvas,
				popupRects[i],
				transform,
				COMPOSITOR_Z_SHELL_OVERLAY
			);
		}
	}

	private computeViewportTransform(fbW: number, fbH: number): ViewportTransform {
		if (fbW <= 0 || fbH <= 0) {
			return { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };
		}
		const canvasRect =
			typeof this.baseCanvas.getBoundingClientRect === 'function'
				? this.baseCanvas.getBoundingClientRect()
				: null;
		const containerRect =
			typeof this.container.getBoundingClientRect === 'function'
				? this.container.getBoundingClientRect()
				: null;
		if (
			!canvasRect ||
			!containerRect ||
			canvasRect.width <= 0 ||
			canvasRect.height <= 0
		) {
			return { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };
		}
		const fit: CanvasObjectFit =
			typeof this.baseCanvas.closest === 'function' && this.baseCanvas.closest('.vibebox-stretch')
				? 'fill'
				: 'contain';
		const painted = computePaintedVideoRect(canvasRect, fbW, fbH, fit);
		return {
			offsetX: painted.left - containerRect.left,
			offsetY: painted.top - containerRect.top,
			scaleX: painted.width / fbW,
			scaleY: painted.height / fbH,
		};
	}

	private positionCanvasElement(
		canvas: HTMLCanvasElement,
		rect: Rect,
		transform: ViewportTransform,
		zIndex: number
	): void {
		canvas.style.left = `${transform.offsetX + rect.x * transform.scaleX}px`;
		canvas.style.top = `${transform.offsetY + rect.y * transform.scaleY}px`;
		canvas.style.width = `${rect.width * transform.scaleX}px`;
		canvas.style.height = `${rect.height * transform.scaleY}px`;
		canvas.style.zIndex = String(zIndex);
	}

	private emitZOrderChange(): void {
		if (!this.callbacks.onZOrderChange) return;
		this.callbacks.onZOrderChange(this.getZOrder());
	}
}
