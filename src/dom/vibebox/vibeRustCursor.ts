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
	const c = document.createElement('canvas');
	c.width = width;
	c.height = height;
	const cx = c.getContext('2d');
	if (!cx) return null;
	cx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
	return c.toDataURL('image/png');
}

export class RustCursor {
	private current: CursorBitmap | null = null;
	private hidden = false;
	private known = false;
	private readonly fallback: CursorBitmap | null;
	private readonly images = new Map<number, string>();
	private readonly css = new Map<string, string | null>();
	private seq = 0;
	private scale = 1;

	// `windows`: the guest is a Windows that draws an arrow (DOS keeps the browser's own pointer
	// until the guest's cursor is known); `aero`: Windows 7 or later
	constructor(
		private readonly target: () => HTMLElement | null,
		windows: boolean,
		aero: boolean
	) {
		this.fallback = windows ? (aero ? AERO_ARROW : CLASSIC_ARROW) : null;
	}

	// CSS pixels per guest pixel
	setScale(scale: number): void {
		if (!(scale > 0) || Math.abs(scale - this.scale) < 1 / 64) return;
		this.scale = scale;
		this.apply();
	}

	shape(set: string, name: string | null, hidden: boolean): void {
		const seq = ++this.seq;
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
			this.current = e ? { url: `/vibedos-boot/cursors-${set}/${e.file ?? `${name}.png`}`, width: e.width, height: e.height, hotX: e.hotX, hotY: e.hotY } : null;
			this.apply();
		});
	}

	image(id: number, width: number, height: number, hotX: number, hotY: number, rgba: Uint8Array | null): void {
		++this.seq;
		this.hidden = false;
		if (!rgba || width <= 0 || height <= 0) {
			this.known = false;
			this.current = null;
			this.apply();
			return;
		}
		let url = this.images.get(id);
		if (!url) {
			url = rgbaToUrl(width, height, rgba) ?? undefined;
			if (url) this.images.set(id, url);
		}
		this.known = Boolean(url);
		this.current = url ? { url, width, height, hotX, hotY } : null;
		this.apply();
	}

	// which cursor is on screen, for tests: 'none', 'default', or the image URL
	describe(): string {
		if (this.hidden && this.known) return 'none';
		return (this.current ?? this.fallback)?.url ?? 'default';
	}

	private apply(): void {
		const el = this.target();
		if (!el) return;
		if (this.hidden && this.known) {
			el.style.cursor = 'none';
			return;
		}
		const bmp = this.current ?? this.fallback;
		if (!bmp) {
			el.style.cursor = 'default';
			return;
		}
		const key = `${this.scale}|${bmp.url}`;
		const hit = this.css.get(key);
		if (hit !== undefined) {
			el.style.cursor = hit ?? 'default';
			return;
		}
		const seq = this.seq;
		const scale = this.scale;
		const w = Math.max(1, Math.round(bmp.width * scale));
		const h = Math.max(1, Math.round(bmp.height * scale));
		if (w > CSS_CURSOR_MAX || h > CSS_CURSOR_MAX) {
			this.css.set(key, null);
			el.style.cursor = 'default';
			return;
		}
		const img = new Image();
		img.onload = () => {
			const c = document.createElement('canvas');
			c.width = w;
			c.height = h;
			const cx = c.getContext('2d');
			let value: string | null = null;
			if (cx) {
				// guest pixels stay square, like the framebuffer around the cursor
				cx.imageSmoothingEnabled = false;
				cx.drawImage(img, 0, 0, w, h);
				const hx = Math.min(w - 1, Math.round(bmp.hotX * scale));
				const hy = Math.min(h - 1, Math.round(bmp.hotY * scale));
				value = `url("${c.toDataURL('image/png')}") ${hx} ${hy}, default`;
			}
			if (this.css.size > 64) this.css.clear();
			this.css.set(key, value);
			if (seq === this.seq) this.apply();
		};
		img.onerror = () => {
			this.css.set(key, null);
			if (seq === this.seq) this.apply();
		};
		img.src = bmp.url;
	}
}
