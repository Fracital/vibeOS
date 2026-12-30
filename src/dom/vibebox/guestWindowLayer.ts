// One canvas per guest top-level window, placed and stacked from the window list the vibeDOS
// worker reads out of guest RAM (src/dos/guestWindowSync.ts, VibeDosBridge.watchGuestWindows).
// Each canvas shows its window's rectangle of the guest framebuffer, so the page can move,
// shadow or animate guest windows as separate elements.
import type { GuestWindowInfo } from './vibeDosProtocol';

export type GuestShellRole = 'taskbar' | 'desktop' | 'explorer' | 'program';

export interface GuestWindowResizeContext {
	prevScreenWidth: number;
	prevScreenHeight: number;
	prevRects?: ReadonlyMap<number, GuestWindowRect>;
	prevMaximized?: ReadonlyMap<number, boolean>;
}

export interface GuestWindowRect {
	hwnd: number;
	x: number;
	y: number;
	width: number;
	height: number;
	// higher is nearer the front, as CSS z-index
	z: number;
	title: string;
	className: string;
	active: boolean;
}

export interface GuestWindowPlan {
	create: GuestWindowRect[];
	update: GuestWindowRect[];
	remove: number[];
}

export function classifyGuestWindow(w: Pick<GuestWindowInfo, 'className' | 'title'>): GuestShellRole {
	const cls = (w.className || '').trim().toLowerCase();
	const title = (w.title || '').trim().toLowerCase();
	if (cls === 'shell_traywnd' || cls === 'shell_secondarytraywnd') {
		return 'taskbar';
	}
	if (cls === 'progman' || cls === 'workerw' || cls === 'program manager' || (cls === '' && title === 'program manager')) {
		return 'desktop';
	}
	if (cls === 'explorewclass' || cls === 'cabinetwclass') {
		return 'explorer';
	}
	return 'program';
}

function resolveTaskbarHeightForResize(
	top: readonly GuestWindowInfo[],
	maxH: number,
	prevH: number,
	prevRects?: ReadonlyMap<number, GuestWindowRect>
): number {
	for (const w of top) {
		if (!w.visible || w.minimized) continue;
		if (classifyGuestWindow(w) !== 'taskbar') continue;
		const prev = prevRects?.get(w.hwnd);
		if (prev && prev.height > 0 && prev.height <= prevH) {
			return Math.min(maxH, prev.height);
		}
		if (Number.isFinite(w.y) && Number.isFinite(w.height) && w.height > 0) {
			const y0 = Math.max(0, Math.floor(w.y));
			const y1 = Math.floor(w.y + w.height);
			if (y0 < prevH && y1 >= prevH - 2) {
				const clipped = Math.min(prevH, y1) - y0;
				if (clipped > 0) return Math.min(maxH, clipped);
			}
			return Math.min(maxH, Math.max(1, Math.floor(w.height)));
		}
	}
	return 0;
}

function rectMatchesBounds(
	x: number,
	y: number,
	width: number,
	height: number,
	targetW: number,
	targetH: number
): boolean {
	if (targetW <= 0 || targetH <= 0) return false;
	return x <= 4 && y <= 4 && x + width >= targetW - 8 && y + height >= targetH - 8;
}

function isMaximizedOnResize(
	w: GuestWindowInfo,
	prevW: number,
	prevH: number,
	prevWorkH: number,
	prevRects?: ReadonlyMap<number, GuestWindowRect>,
	prevMaximized?: ReadonlyMap<number, boolean>
): boolean {
	if (w.maximized || prevMaximized?.get(w.hwnd)) return true;
	const prev = prevRects?.get(w.hwnd);
	if (
		prev &&
		(rectMatchesBounds(prev.x, prev.y, prev.width, prev.height, prevW, prevWorkH) ||
			rectMatchesBounds(prev.x, prev.y, prev.width, prev.height, prevW, prevH))
	) {
		return true;
	}
	return (
		rectMatchesBounds(w.x, w.y, w.width, w.height, prevW, prevWorkH) ||
		rectMatchesBounds(w.x, w.y, w.width, w.height, prevW, prevH)
	);
}

// Windows that get a canvas: visible, not minimized, not empty, top-level, clipped to the screen.
// The list arrives front to back, so the first window gets the highest z.
// When `resizeCtx` signals a display resolution change, shell windows (Shell_TrayWnd, Progman,
// WorkerW, Program Manager) and maximized program/Explorer windows snap immediately to the new
// screen/work-area geometry so stale pre-resize slices never appear.
export function guestWindowRects(
	windows: readonly GuestWindowInfo[],
	screenWidth: number,
	screenHeight: number,
	resizeCtx?: GuestWindowResizeContext
): GuestWindowRect[] {
	if (screenWidth <= 0 || screenHeight <= 0 || windows.length === 0) return [];
	const maxW = Math.floor(screenWidth);
	const maxH = Math.floor(screenHeight);
	if (maxW <= 0 || maxH <= 0) return [];
	const top = windows.filter((w) => w.depth === 0);
	const prevW = resizeCtx ? Math.floor(resizeCtx.prevScreenWidth) : 0;
	const prevH = resizeCtx ? Math.floor(resizeCtx.prevScreenHeight) : 0;
	const screenResized = prevW > 0 && prevH > 0 && (maxW !== prevW || maxH !== prevH);
	const tbH = screenResized ? resolveTaskbarHeightForResize(top, maxH, prevH, resizeCtx?.prevRects) : 0;
	const workH = Math.max(1, maxH - tbH);
	const prevWorkH = Math.max(1, prevH - tbH);

	const out: GuestWindowRect[] = [];
	const seen = new Set<number>();
	top.forEach((w, i) => {
		if (!w.visible || w.minimized || seen.has(w.hwnd)) return;
		if (!Number.isFinite(w.x) || !Number.isFinite(w.y) || !Number.isFinite(w.width) || !Number.isFinite(w.height)) return;
		if (w.width <= 0 || w.height <= 0) return;

		let x0: number;
		let y0: number;
		let width: number;
		let height: number;

		if (screenResized) {
			const role = classifyGuestWindow(w);
			if (role === 'taskbar') {
				const snappedH = tbH > 0 ? tbH : Math.min(maxH, Math.max(1, Math.floor(w.height)));
				x0 = 0;
				y0 = Math.max(0, maxH - snappedH);
				width = maxW;
				height = snappedH;
			} else if (role === 'desktop') {
				x0 = 0;
				y0 = 0;
				width = maxW;
				height = maxH;
			} else if (isMaximizedOnResize(w, prevW, prevH, prevWorkH, resizeCtx?.prevRects, resizeCtx?.prevMaximized)) {
				x0 = 0;
				y0 = 0;
				width = maxW;
				height = workH;
			} else {
				const rawW = Math.max(1, Math.min(maxW, Math.floor(w.width)));
				const rawH = Math.max(1, Math.min(workH, Math.floor(w.height)));
				x0 = Math.max(0, Math.min(Math.floor(w.x), Math.max(0, maxW - rawW)));
				y0 = Math.max(0, Math.min(Math.floor(w.y), Math.max(0, workH - rawH)));
				width = rawW;
				height = rawH;
			}
		} else {
			x0 = Math.max(0, Math.floor(w.x));
			y0 = Math.max(0, Math.floor(w.y));
			const x1 = Math.min(maxW, Math.floor(w.x + w.width));
			const y1 = Math.min(maxH, Math.floor(w.y + w.height));
			if (x1 <= x0 || y1 <= y0) return;
			width = x1 - x0;
			height = y1 - y0;
		}

		if (width <= 0 || height <= 0) return;
		seen.add(w.hwnd);
		out.push({
			hwnd: w.hwnd,
			x: x0,
			y: y0,
			width,
			height,
			z: top.length - i,
			title: w.title,
			className: w.className,
			active: w.active,
		});
	});
	return out;
}

function sameRect(a: GuestWindowRect, b: GuestWindowRect): boolean {
	return (
		a.x === b.x &&
		a.y === b.y &&
		a.width === b.width &&
		a.height === b.height &&
		a.z === b.z &&
		a.title === b.title &&
		a.className === b.className &&
		a.active === b.active
	);
}

export function planGuestWindows(
	prev: ReadonlyMap<number, GuestWindowRect>,
	next: readonly GuestWindowRect[]
): GuestWindowPlan {
	const plan: GuestWindowPlan = { create: [], update: [], remove: [] };
	const seen = new Set<number>();
	next.forEach((r) => {
		if (seen.has(r.hwnd)) return;
		seen.add(r.hwnd);
		const old = prev.get(r.hwnd);
		if (!old) plan.create.push(r);
		else if (!sameRect(old, r)) plan.update.push(r);
	});
	prev.forEach((_r, hwnd) => {
		if (!seen.has(hwnd)) plan.remove.push(hwnd);
	});
	return plan;
}

interface LayerEntry {
	rect: GuestWindowRect;
	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D | null;
	maximized: boolean;
}

function disposeCanvas(canvas: HTMLCanvasElement): void {
	canvas.width = 0;
	canvas.height = 0;
	canvas.remove();
}

function sourceDimensions(source: CanvasImageSource): { width: number; height: number } | null {
	const candidate = source as { width?: unknown; height?: unknown };
	const w = typeof candidate.width === 'number' ? Math.floor(candidate.width) : 0;
	const h = typeof candidate.height === 'number' ? Math.floor(candidate.height) : 0;
	if (w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) {
		return { width: w, height: h };
	}
	return null;
}

export class GuestWindowLayer {
	private readonly entries = new Map<number, LayerEntry>();
	private readonly rects = new Map<number, GuestWindowRect>();
	private readonly maximizedFlags = new Map<number, boolean>();
	private scale = 1;
	private lastScreenWidth = 0;
	private lastScreenHeight = 0;
	private lastTaskbarHeight = 0;

	private readonly container: HTMLElement;

	constructor(container: HTMLElement) {
		this.container = container;
	}

	// css pixels per guest pixel
	setScale(scale: number): void {
		if (!(scale > 0) || scale === this.scale) return;
		this.scale = scale;
		this.entries.forEach((e) => this.place(e));
	}

	getRect(hwnd: number): GuestWindowRect | undefined {
		return this.rects.get(hwnd);
	}

	getCanvas(hwnd: number): HTMLCanvasElement | undefined {
		return this.entries.get(hwnd)?.canvas;
	}

	// `source`: the whole guest screen (the display canvas). A window canvas that is new, moved or
	// resized is filled from it at once: tiles arrive only where pixels changed, so the parts of a
	// moved window that match what was under them before would otherwise keep stale pixels.
	update(windows: readonly GuestWindowInfo[], screenWidth: number, screenHeight: number, source?: CanvasImageSource): void {
		if (screenWidth <= 0 || screenHeight <= 0 || windows.length === 0) {
			this.clear();
			return;
		}
		const prevW = this.lastScreenWidth;
		const prevH = this.lastScreenHeight;
		const screenResized = prevW > 0 && prevH > 0 && (screenWidth !== prevW || screenHeight !== prevH);
		const next = guestWindowRects(
			windows,
			screenWidth,
			screenHeight,
			screenResized
				? {
						prevScreenWidth: prevW,
						prevScreenHeight: prevH,
						prevRects: this.rects,
						prevMaximized: this.maximizedFlags,
					}
				: undefined
		);
		if (next.length === 0) {
			this.clear();
			return;
		}
		const nextW = Math.floor(screenWidth);
		const nextH = Math.floor(screenHeight);
		const winByHwnd = new Map<number, GuestWindowInfo>();
		for (const w of windows) {
			if (w.depth === 0 && !winByHwnd.has(w.hwnd)) {
				winByHwnd.set(w.hwnd, w);
			}
		}

		let detectedTbH = 0;
		for (const r of next) {
			if (classifyGuestWindow(r) === 'taskbar') {
				detectedTbH = r.height;
				break;
			}
		}
		const nextWorkH = Math.max(1, nextH - detectedTbH);
		const prevWorkH = prevH > 0 ? Math.max(1, prevH - (detectedTbH || this.lastTaskbarHeight)) : nextWorkH;

		this.lastScreenWidth = nextW;
		this.lastScreenHeight = nextH;
		this.lastTaskbarHeight = detectedTbH;

		const plan = planGuestWindows(this.rects, next);
		const repainted = new Set<number>();
		const ownerDoc = this.container.ownerDocument ?? document;

		const computeMaximized = (r: GuestWindowRect): boolean => {
			const role = classifyGuestWindow(r);
			if (role === 'taskbar' || role === 'desktop') return false;
			const srcWin = winByHwnd.get(r.hwnd);
			if (srcWin?.maximized) return true;
			if (
				screenResized &&
				srcWin &&
				isMaximizedOnResize(srcWin, prevW, prevH, prevWorkH, this.rects, this.maximizedFlags)
			) {
				return true;
			}
			return rectMatchesBounds(r.x, r.y, r.width, r.height, nextW, nextWorkH);
		};

		plan.remove.forEach((hwnd) => {
			const e = this.entries.get(hwnd);
			if (e) disposeCanvas(e.canvas);
			this.entries.delete(hwnd);
			this.rects.delete(hwnd);
			this.maximizedFlags.delete(hwnd);
		});
		plan.create.forEach((r) => {
			const existing = this.entries.get(r.hwnd);
			if (existing) disposeCanvas(existing.canvas);
			const canvas = ownerDoc.createElement('canvas');
			canvas.className = 'vibebox-guest-window';
			canvas.style.position = 'absolute';
			canvas.style.pointerEvents = 'none';
			canvas.style.imageRendering = 'pixelated';
			const maximized = computeMaximized(r);
			const e: LayerEntry = { rect: r, canvas, ctx: canvas.getContext('2d'), maximized };
			this.entries.set(r.hwnd, e);
			this.rects.set(r.hwnd, r);
			this.maximizedFlags.set(r.hwnd, maximized);
			this.place(e);
			this.container.appendChild(canvas);
			if (source && e.ctx) e.ctx.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
			repainted.add(r.hwnd);
		});
		plan.update.forEach((r) => {
			const e = this.entries.get(r.hwnd);
			if (!e) return;
			const sizeChanged = e.rect.width !== r.width || e.rect.height !== r.height;
			const posChanged = e.rect.x !== r.x || e.rect.y !== r.y;
			const zChanged = e.rect.z !== r.z;
			const classChanged = e.rect.className !== r.className;
			e.rect = r;
			e.maximized = computeMaximized(r);
			this.rects.set(r.hwnd, r);
			this.maximizedFlags.set(r.hwnd, e.maximized);
			this.place(e);
			if (posChanged || sizeChanged || zChanged || classChanged || screenResized) {
				if (e.ctx) {
					if (!sizeChanged && typeof e.ctx.clearRect === 'function') {
						e.ctx.clearRect(0, 0, r.width, r.height);
					}
					if (source) e.ctx.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
				}
				repainted.add(r.hwnd);
			}
		});
		if (screenResized) {
			this.entries.forEach((e, hwnd) => {
				if (repainted.has(hwnd) || !e.ctx) return;
				const r = e.rect;
				if (typeof e.ctx.clearRect === 'function') e.ctx.clearRect(0, 0, r.width, r.height);
				if (source) e.ctx.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
			});
		}
		this.pruneOrphans();
	}

	// Instantly realigns existing shell (Shell_TrayWnd, Progman, WorkerW, Program Manager) and
	// maximized program canvases when display resolution changes before the next guest window poll,
	// then immediately re-blits every canvas from `source` so no stale slices remain.
	resizeScreen(screenWidth: number, screenHeight: number, source?: CanvasImageSource): void {
		const nextW = Math.floor(screenWidth);
		const nextH = Math.floor(screenHeight);
		if (nextW <= 0 || nextH <= 0) return;
		const prevW = this.lastScreenWidth;
		const prevH = this.lastScreenHeight;
		if (nextW === prevW && nextH === prevH) {
			if (source) this.paintUnchecked(source);
			return;
		}
		let tbH = this.lastTaskbarHeight;
		if (tbH <= 0) {
			this.entries.forEach((e) => {
				if (classifyGuestWindow(e.rect) === 'taskbar' && e.rect.height > 0) {
					tbH = e.rect.height;
				}
			});
		}
		tbH = tbH > 0 ? Math.min(nextH, tbH) : 0;
		const workH = Math.max(1, nextH - tbH);
		const prevWorkH = prevH > 0 ? Math.max(1, prevH - tbH) : workH;

		this.entries.forEach((e, hwnd) => {
			const old = e.rect;
			const role = classifyGuestWindow(old);
			let nextRect: GuestWindowRect;
			if (role === 'taskbar') {
				const h = tbH > 0 ? tbH : Math.min(nextH, Math.max(1, old.height));
				nextRect = { ...old, x: 0, y: Math.max(0, nextH - h), width: nextW, height: h };
			} else if (role === 'desktop') {
				nextRect = { ...old, x: 0, y: 0, width: nextW, height: nextH };
			} else if (
				e.maximized ||
				(prevW > 0 &&
					prevH > 0 &&
					(rectMatchesBounds(old.x, old.y, old.width, old.height, prevW, prevWorkH) ||
						rectMatchesBounds(old.x, old.y, old.width, old.height, prevW, prevH)))
			) {
				e.maximized = true;
				nextRect = { ...old, x: 0, y: 0, width: nextW, height: workH };
			} else {
				const w = Math.max(1, Math.min(nextW, old.width));
				const h = Math.max(1, Math.min(workH, old.height));
				const x = Math.max(0, Math.min(old.x, Math.max(0, nextW - w)));
				const y = Math.max(0, Math.min(old.y, Math.max(0, workH - h)));
				nextRect = { ...old, x, y, width: w, height: h };
			}
			const sizeChanged = old.width !== nextRect.width || old.height !== nextRect.height;
			e.rect = nextRect;
			this.rects.set(hwnd, nextRect);
			this.maximizedFlags.set(hwnd, e.maximized);
			this.place(e);
			if (e.ctx) {
				if (!sizeChanged && typeof e.ctx.clearRect === 'function') {
					e.ctx.clearRect(0, 0, nextRect.width, nextRect.height);
				}
				if (source) {
					e.ctx.drawImage(
						source,
						nextRect.x,
						nextRect.y,
						nextRect.width,
						nextRect.height,
						0,
						0,
						nextRect.width,
						nextRect.height
					);
				}
			}
		});

		this.lastScreenWidth = nextW;
		this.lastScreenHeight = nextH;
		this.lastTaskbarHeight = tbH;
	}

	// copies each window's rectangle out of the guest frame (guest pixel coordinates)
	paint(source: CanvasImageSource): void {
		const dims = sourceDimensions(source);
		if (
			dims &&
			this.lastScreenWidth > 0 &&
			this.lastScreenHeight > 0 &&
			(dims.width !== this.lastScreenWidth || dims.height !== this.lastScreenHeight)
		) {
			this.resizeScreen(dims.width, dims.height, source);
			return;
		}
		this.paintUnchecked(source);
	}

	private paintUnchecked(source: CanvasImageSource): void {
		this.entries.forEach((e) => {
			const r = e.rect;
			if (!e.ctx) return;
			e.ctx.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
		});
	}

	// returns true if a tile rectangle overlaps at least one live window canvas with a 2D context
	hasOverlap(x: number, y: number, width: number, height: number): boolean {
		if (width <= 0 || height <= 0 || this.entries.size === 0) return false;
		const x1 = x + width;
		const y1 = y + height;
		for (const e of this.entries.values()) {
			const r = e.rect;
			if (e.ctx && x < r.x + r.width && y < r.y + r.height && x1 > r.x && y1 > r.y) {
				return true;
			}
		}
		return false;
	}

	// puts one changed tile (guest pixel coordinates) on every window canvas it overlaps; the canvas
	// clips what falls outside, so a window is painted only from the tiles inside its rectangle
	paintTile(img: ImageData, x: number, y: number): void {
		this.entries.forEach((e) => {
			const r = e.rect;
			if (!e.ctx || x >= r.x + r.width || y >= r.y + r.height || x + img.width <= r.x || y + img.height <= r.y) return;
			e.ctx.putImageData(img, x - r.x, y - r.y);
		});
	}

	get size(): number {
		return this.entries.size;
	}

	clear(): void {
		this.entries.forEach((e) => disposeCanvas(e.canvas));
		this.entries.clear();
		this.rects.clear();
		this.maximizedFlags.clear();
		this.lastScreenWidth = 0;
		this.lastScreenHeight = 0;
		this.lastTaskbarHeight = 0;
		this.pruneOrphans();
	}

	private pruneOrphans(): void {
		const live = new Set<Node>();
		this.entries.forEach((e) => live.add(e.canvas));
		let child = this.container.firstChild;
		while (child) {
			const next = child.nextSibling;
			if (!live.has(child)) {
				if (typeof HTMLCanvasElement !== 'undefined' && child instanceof HTMLCanvasElement) {
					disposeCanvas(child);
				} else if (child.parentNode) {
					child.parentNode.removeChild(child);
				}
			}
			child = next;
		}
	}

	private place(e: LayerEntry): void {
		const r = e.rect;
		if (e.canvas.width !== r.width) e.canvas.width = r.width;
		if (e.canvas.height !== r.height) e.canvas.height = r.height;
		e.canvas.style.left = `${r.x * this.scale}px`;
		e.canvas.style.top = `${r.y * this.scale}px`;
		e.canvas.style.width = `${r.width * this.scale}px`;
		e.canvas.style.height = `${r.height * this.scale}px`;
		e.canvas.style.zIndex = String(r.z);
		e.canvas.title = r.title;
		e.canvas.dataset.hwnd = r.hwnd.toString(16);
		e.canvas.dataset.guestClass = r.className;
		e.canvas.classList.toggle('active', r.active);
	}
}
