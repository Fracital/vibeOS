// The guest's cursor as the browser's own cursor over a vibeDOS RS display. The machine Worker reports
// which cursor the guest shows (vibeRustGuestPointer.ts): a system cursor by name, drawn from the
// guest's own images in public/vibedos-boot/cursors-<set> (cursors.json has size and hot spot), or a
// Win16/9x cursor image read from guest memory. The image goes to CSS `cursor` at the display's
// scale, so the OS composites it at the hardware pointer with no page frame of lag. Until the guest's
// cursor is known a Windows guest shows its era's arrow (user32's IDC_ARROW, or aero_arrow from 7 on).

interface CursorBitmap {
	url: string;
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	name?: string;
}

interface CursorEntry {
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	file?: string;
	frames?: number;
}

// the same arrows vibeDosHost.ts falls back to (tooling/extract-windows-boot-assets.mjs writes them)
const CLASSIC_ARROW: CursorBitmap = { url: '/vibedos-boot/cursor-xp-arrow.png', width: 32, height: 32, hotX: 10, hotY: 10 };
const AERO_ARROW: CursorBitmap = { url: '/vibedos-boot/cursor-aero-arrow.png', width: 32, height: 32, hotX: 0, hotY: 0 };
// Chromium refuses cursor images above 128 CSS px
const CSS_CURSOR_MAX = 128;

// Authentic Windows cursor drop shadows (SPI_SETCURSORSHADOW, introduced in Windows 2000).
// Win 3.1 / 95 / 98 / ME / NT 4.0 ('nt4') never drew cursor shadows.
const SHADOW_ERAS = new Set(['win2k', 'xp', 'win7', 'win81', 'win10', 'win11']);

export function eraUsesCursorShadow(era: string | null): boolean {
	if (!era) return false;
	return SHADOW_ERAS.has(era.trim().toLowerCase());
}

// Real Windows XOR-inverts ibeam and cross over black CMD windows; CSS url() cannot XOR-invert,
// so composite a crisp 1px white outer halo (#FFFFFF, alpha 220/255) around opaque dark pixels.
export function cursorNeedsWhiteHalo(name: string | null | undefined): boolean {
	if (!name) return false;
	const n = name.trim().toLowerCase();
	return n === 'ibeam' || n === 'cross';
}

export function applyWhiteCursorHalo(
	rgba: Uint8ClampedArray | Uint8Array,
	width: number,
	height: number
): Uint8ClampedArray<ArrayBuffer> {
	const pixelCount = width * height;
	const out = new Uint8ClampedArray(rgba);
	if (width <= 0 || height <= 0 || rgba.length !== pixelCount * 4) return out;

	const darkMask = new Uint8Array(pixelCount);
	for (let i = 0; i < pixelCount; i++) {
		const off = i * 4;
		if (rgba[off + 3] >= 128 && rgba[off] < 96 && rgba[off + 1] < 96 && rgba[off + 2] < 96) {
			darkMask[i] = 1;
		}
	}

	const HALO_ALPHA = 220;
	const haF = HALO_ALPHA / 255;

	for (let y = 0; y < height; y++) {
		const y0 = y > 0 ? y - 1 : 0;
		const y1 = y + 1 < height ? y + 1 : height - 1;
		for (let x = 0; x < width; x++) {
			const idx = y * width + x;
			const off = idx * 4;
			const fa = rgba[off + 3];
			if (fa === 255) continue;

			const x0 = x > 0 ? x - 1 : 0;
			const x1 = x + 1 < width ? x + 1 : width - 1;
			let nearDark = false;
			for (let ny = y0; ny <= y1 && !nearDark; ny++) {
				const row = ny * width;
				for (let nx = x0; nx <= x1; nx++) {
					if (darkMask[row + nx]) {
						nearDark = true;
						break;
					}
				}
			}
			if (!nearDark) continue;

			if (fa === 0) {
				out[off] = 255;
				out[off + 1] = 255;
				out[off + 2] = 255;
				out[off + 3] = HALO_ALPHA;
			} else {
				const faF = fa / 255;
				const backW = haF * (1 - faF);
				const outA = Math.min(1, Math.max(0, faF + backW));
				if (outA > 0) {
					out[off] = Math.round((rgba[off] * faF + 255 * backW) / outA);
					out[off + 1] = Math.round((rgba[off + 1] * faF + 255 * backW) / outA);
					out[off + 2] = Math.round((rgba[off + 2] * faF + 255 * backW) / outA);
					out[off + 3] = Math.round(outA * 255);
				}
			}
		}
	}

	return out;
}

export function hasBakedCursorShadow(rgba: Uint8ClampedArray | Uint8Array): boolean {
	let softDark = 0;
	for (let i = 0; i + 3 < rgba.length; i += 4) {
		const a = rgba[i + 3];
		if (a >= 8 && a <= 200 && rgba[i] < 64 && rgba[i + 1] < 64 && rgba[i + 2] < 64) {
			softDark++;
			if (softDark >= 4) return true;
		}
	}
	return false;
}

const sets = new Map<string, Promise<Record<string, CursorEntry> | null>>();

function loadSet(set: string): Promise<Record<string, CursorEntry> | null> {
	let p = sets.get(set);
	if (!p) {
		p = fetch(`/vibedos-boot/cursors-${encodeURIComponent(set)}/cursors.json`)
			.then((r) => (r.ok ? (r.json() as Promise<Record<string, CursorEntry>>) : null))
			.catch(() => null);
		sets.set(set, p);
	}
	return p;
}

function rgbaToUrl(width: number, height: number, rgba: Uint8Array): string | null {
	if (width <= 0 || height <= 0 || rgba.byteLength !== width * height * 4) return null;
	// Reject completely transparent bitmaps (transient or uninitialized Win16 cursor reads)
	// so the pointer never disappears.
	let hasOpaque = false;
	for (let i = 3; i < rgba.byteLength; i += 4) {
		if (rgba[i] !== 0) {
			hasOpaque = true;
			break;
		}
	}
	if (!hasOpaque) return null;
	const c = document.createElement('canvas');
	c.width = width;
	c.height = height;
	const cx = c.getContext('2d');
	if (!cx) return null;
	cx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
	return c.toDataURL('image/png');
}

function hashCursorRgba(rgba: Uint8Array): number {
	let h = 2166136261;
	for (let i = 0; i < rgba.byteLength; i++) {
		h ^= rgba[i];
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

export class RustCursor {
	private current: CursorBitmap | null = null;
	private era: string | null = null;
	private hidden = false;
	private known = false;
	private guestDrawsCursor = false;
	private readonly target: () => HTMLElement | null;
	private readonly fallback: CursorBitmap | null;
	private readonly images = new Map<string, string>();
	private readonly css = new Map<string, string | null>();
	private seq = 0;
	private scale = 1;

	// `windows`: the guest is a Windows that draws an arrow (DOS keeps the browser's own pointer
	// until the guest's cursor is known); `aero`: Windows 7 or later; `guestDrawsCursor`: the
	// guest draws an unsuppressed software cursor directly into VGA/SVGA VRAM, so the host DOM
	// cursor must stay `none` to avoid double cursors.
	constructor(
		target: () => HTMLElement | null,
		windows: boolean,
		aero: boolean,
		guestDrawsCursor = false,
		era?: string | null
	) {
		this.target = target;
		this.guestDrawsCursor = Boolean(guestDrawsCursor);
		this.fallback = windows ? (aero ? AERO_ARROW : CLASSIC_ARROW) : null;
		this.era = era ? era.trim().toLowerCase() : windows ? (aero ? 'win7' : 'xp') : null;
	}

	setGuestDrawsCursor(active: boolean): void {
		const next = Boolean(active);
		if (this.guestDrawsCursor === next) return;
		this.guestDrawsCursor = next;
		this.apply();
	}

	isGuestDrawsCursor(): boolean {
		return this.guestDrawsCursor;
	}

	refresh(): void {
		this.apply();
	}

	// CSS pixels per guest pixel
	setScale(scale: number): void {
		if (!(scale > 0)) return;
		const quantized = Math.max(1 / 64, Math.round(scale * 64) / 64);
		if (Math.abs(quantized - this.scale) < 1 / 64) return;
		this.scale = quantized;
		this.apply();
	}

	shape(set: string, name: string | null, hidden: boolean): void {
		const seq = ++this.seq;
		this.era = set.trim().toLowerCase() || null;
		this.hidden = hidden;
		if (!name) {
			// an application's own cursor the host has no image for: the era arrow stays
			this.known = false;
			this.current = null;
			this.apply();
			return;
		}
		void loadSet(set).then((entries) => {
			if (seq !== this.seq) return;
			const e = entries?.[name];
			this.known = Boolean(e);
			this.current = e
				? { url: `/vibedos-boot/cursors-${set}/${e.file ?? `${name}.png`}`, width: e.width, height: e.height, hotX: e.hotX, hotY: e.hotY, name }
				: null;
			this.apply();
		});
	}

	image(id: number, width: number, height: number, hotX: number, hotY: number, rgba: Uint8Array | null): void {
		++this.seq;
		this.hidden = false;
		if (!rgba || width <= 0 || height <= 0 || rgba.byteLength !== width * height * 4) {
			this.known = false;
			this.current = null;
			this.apply();
			return;
		}
		const imgKey = `${id}|${width}x${height}|${hashCursorRgba(rgba)}`;
		let url = this.images.get(imgKey);
		if (!url) {
			url = rgbaToUrl(width, height, rgba) ?? undefined;
			if (url) {
				if (this.images.size > 64) this.images.clear();
				this.images.set(imgKey, url);
			}
		}
		this.known = Boolean(url);
		this.current = url ? { url, width, height, hotX, hotY } : null;
		this.apply();
	}

	// which cursor is on screen, for tests: 'none', 'default', or the image URL
	describe(): string {
		if (this.guestDrawsCursor) return 'none';
		if (this.hidden && this.known) return 'none';
		return (this.current ?? this.fallback)?.url ?? 'default';
	}

	hasKnownCursor(): boolean {
		return this.known && this.current !== null;
	}

	private setElementCursor(el: HTMLElement, value: string): void {
		// Use inline !important on the canvas and enclosing VM viewport containers so
		// stylesheet rules or 1px bottom letterbox gaps never revert to the host vibeOS cursor.
		el.style.setProperty('cursor', value, 'important');
		if (typeof el.closest === 'function') {
			const screen = el.closest<HTMLElement>('.vibebox-screen');
			if (screen) screen.style.setProperty('cursor', value, 'important');
			const viewport = el.closest<HTMLElement>('.vibebox-viewport');
			if (viewport) viewport.style.setProperty('cursor', value, 'important');
			const central = el.closest<HTMLElement>('.vibebox-runtime-central');
			if (central) central.style.setProperty('cursor', value, 'important');
		}
	}

	private apply(): void {
		const el = this.target();
		if (!el) return;
		if (this.guestDrawsCursor || (this.hidden && this.known)) {
			this.setElementCursor(el, 'none');
			return;
		}
		const bmp = this.current ?? this.fallback;
		if (!bmp) {
			this.setElementCursor(el, 'default');
			return;
		}
		// Never shrink the Windows cursor below 1:1 native size when the VM viewport is smaller
		// than the guest resolution (a shrunk cursor looks tiny and broken compared to real VMs).
		const minNativeScale = Math.max(1, this.scale);
		const effScale = Math.min(
			minNativeScale,
			CSS_CURSOR_MAX / Math.max(1, bmp.width),
			CSS_CURSOR_MAX / Math.max(1, bmp.height)
		);
		const w = Math.max(1, Math.min(CSS_CURSOR_MAX, Math.round(bmp.width * effScale)));
		const h = Math.max(1, Math.min(CSS_CURSOR_MAX, Math.round(bmp.height * effScale)));
		const hx = Math.max(0, Math.min(w - 1, Math.round(bmp.hotX * effScale)));
		const hy = Math.max(0, Math.min(h - 1, Math.round(bmp.hotY * effScale)));
		const wantsHalo = cursorNeedsWhiteHalo(bmp.name);
		const wantsShadow = eraUsesCursorShadow(this.era);
		const haloKey = wantsHalo ? 'halo' : '';
		const shadowKey = wantsShadow ? (this.era ?? '') : '';
		const key = `${w}x${h}|${hx},${hy}|${haloKey}|${shadowKey}|${bmp.url}`;
		const hit = this.css.get(key);
		if (hit !== undefined) {
			this.setElementCursor(el, hit ?? 'default');
			return;
		}
		// Fast synchronous path for 1:1 data URL bitmaps (e.g. Win16 decoded cursors) so cursor
		// switches never flicker waiting on an async Image decode.
		if (!wantsHalo && w === bmp.width && h === bmp.height && bmp.url.startsWith('data:')) {
			const value = `url("${bmp.url}") ${hx} ${hy}, default`;
			if (this.css.size > 64) this.css.clear();
			this.css.set(key, value);
			this.setElementCursor(el, value);
			return;
		}
		const seq = this.seq;
		const appliedScale = this.scale;
		const img = new Image();
		img.onload = () => {
			let source: CanvasImageSource = img;
			if (wantsHalo) {
				const nw = Math.max(1, bmp.width);
				const nh = Math.max(1, bmp.height);
				const hc = document.createElement('canvas');
				hc.width = nw;
				hc.height = nh;
				const hcx = hc.getContext('2d');
				if (hcx) {
					hcx.drawImage(img, 0, 0, nw, nh);
					try {
						const imgData = hcx.getImageData(0, 0, nw, nh);
						const haloed = applyWhiteCursorHalo(imgData.data, nw, nh);
						hcx.putImageData(new ImageData(haloed, nw, nh), 0, 0);
						source = hc;
					} catch {
						// Ignore pixel read errors and fall back to the original image.
					}
				}
			}
			const c = document.createElement('canvas');
			c.width = w;
			c.height = h;
			const cx = c.getContext('2d');
			let value: string | null = null;
			if (cx) {
				// Use high-quality smoothing when downscaling so 1px Win3.1 cursor outlines and
				// I-beam stems stay intact; keep square nearest-neighbor pixels when upscaling.
				cx.imageSmoothingEnabled = effScale < 1;
				if (effScale < 1 && 'imageSmoothingQuality' in cx) {
					cx.imageSmoothingQuality = 'high';
				}
				cx.drawImage(source, 0, 0, w, h);
				if (wantsShadow) {
					let alreadyShadowed = false;
					try {
						const data = cx.getImageData(0, 0, w, h).data;
						alreadyShadowed = hasBakedCursorShadow(data);
					} catch {
						alreadyShadowed = false;
					}
					if (!alreadyShadowed) {
						cx.clearRect(0, 0, w, h);
						cx.save();
						cx.shadowColor = 'rgba(0, 0, 0, 0.30)';
						cx.shadowOffsetX = 2 * effScale;
						cx.shadowOffsetY = 3 * effScale;
						cx.shadowBlur = 2 * effScale;
						cx.drawImage(source, 0, 0, w, h);
						cx.restore();
					}
				}
				value = `url("${c.toDataURL('image/png')}") ${hx} ${hy}, default`;
			}
			if (this.css.size > 64) this.css.clear();
			this.css.set(key, value);
			if (seq === this.seq && appliedScale === this.scale) this.apply();
		};
		img.onerror = () => {
			this.css.set(key, null);
			if (seq === this.seq && appliedScale === this.scale) this.apply();
		};
		img.src = bmp.url;
	}
}
