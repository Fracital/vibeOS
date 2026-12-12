// One canvas per guest top-level window, placed and stacked from the window list the vibeDOS
// worker reads out of guest RAM (src/dos/guestWindowSync.ts, VibeDosBridge.watchGuestWindows).
// Each canvas shows its window's rectangle of the guest framebuffer, so the page can move,
// shadow or animate guest windows as separate elements.
import type { GuestWindowInfo } from './vibeDosProtocol';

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

// Windows that get a canvas: visible, not minimized, not empty, top-level, clipped to the screen.
// The list arrives front to back, so the first window gets the highest z.
export function guestWindowRects(
	windows: readonly GuestWindowInfo[],
	screenWidth: number,
	screenHeight: number
): GuestWindowRect[] {
	const top = windows.filter((w) => w.depth === 0);
	const out: GuestWindowRect[] = [];
	top.forEach((w, i) => {
		if (!w.visible || w.minimized) return;
		const x0 = Math.max(0, w.x);
		const y0 = Math.max(0, w.y);
		const x1 = Math.min(screenWidth, w.x + w.width);
		const y1 = Math.min(screenHeight, w.y + w.height);
		if (x1 <= x0 || y1 <= y0) return;
		out.push({
			hwnd: w.hwnd,
			x: x0,
			y: y0,
			width: x1 - x0,
			height: y1 - y0,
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
}

export class GuestWindowLayer {
	private readonly entries = new Map<number, LayerEntry>();
	private readonly rects = new Map<number, GuestWindowRect>();
	private scale = 1;

	constructor(private readonly container: HTMLElement) {}

	// css pixels per guest pixel
	setScale(scale: number): void {
		if (!(scale > 0) || scale === this.scale) return;
		this.scale = scale;
		this.entries.forEach((e) => this.place(e));
	}

	// `source`: the whole guest screen (the display canvas). A window canvas that is new, moved or
	// resized is filled from it at once: tiles arrive only where pixels changed, so the parts of a
	// moved window that match what was under them before would otherwise keep stale pixels.
	update(windows: readonly GuestWindowInfo[], screenWidth: number, screenHeight: number, source?: CanvasImageSource): void {
		const next = guestWindowRects(windows, screenWidth, screenHeight);
		const plan = planGuestWindows(this.rects, next);
		plan.remove.forEach((hwnd) => {
			const e = this.entries.get(hwnd);
			if (e) e.canvas.remove();
			this.entries.delete(hwnd);
			this.rects.delete(hwnd);
		});
		plan.create.forEach((r) => {
			const canvas = document.createElement('canvas');
			canvas.className = 'vibebox-guest-window';
			canvas.style.position = 'absolute';
			canvas.style.imageRendering = 'pixelated';
			const e: LayerEntry = { rect: r, canvas, ctx: canvas.getContext('2d') };
			this.entries.set(r.hwnd, e);
			this.rects.set(r.hwnd, r);
			this.place(e);
			this.container.appendChild(canvas);
			if (source && e.ctx) e.ctx.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
		});
		plan.update.forEach((r) => {
			const e = this.entries.get(r.hwnd);
			if (!e) return;
			const moved = e.rect.x !== r.x || e.rect.y !== r.y || e.rect.width !== r.width || e.rect.height !== r.height;
			e.rect = r;
			this.rects.set(r.hwnd, r);
			this.place(e);
			if (moved && source && e.ctx) e.ctx.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
		});
	}

	// copies each window's rectangle out of the guest frame (guest pixel coordinates)
	paint(source: CanvasImageSource): void {
		this.entries.forEach((e) => {
			const r = e.rect;
			if (!e.ctx) return;
			e.ctx.drawImage(source, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
		});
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
		this.entries.forEach((e) => e.canvas.remove());
		this.entries.clear();
		this.rects.clear();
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
