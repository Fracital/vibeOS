// Guest software cursor sprite tracker compatibility shim.
// Framebuffer cursor learning (learnAt), stale background restoration (eraseAt, eraseKnownAt,
// sweepLeftovers), and source: 'sprite' extraction are disabled so stale cached background pixels
// can never corrupt live framebuffer content or render wallpaper chunks as a CSS cursor.

export interface GuestCursorSprite {
	id: number;
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	// straight RGBA for the host, alpha 0 where the sprite is transparent
	rgba: Uint8Array;
	mask: Uint8Array;
	colors: Uint32Array;
	// guest color XOR background color at learn time: matches inverted (XOR) cursor pixels
	xors: Uint32Array;
}

export interface GuestCursorFrameResult {
	dirtyY0: number;
	dirtyY1: number;
	// set when the shape the guest shows changed: a sprite, or null when it is not known
	changed: boolean;
	sprite: GuestCursorSprite | null;
}

const RGB = 0x00ffffff;
const MAX_LIBRARY = 48;

export class GuestCursorSpriteTracker {
	private known: GuestCursorSprite | null = null;
	private knownBlankedInRam = false;
	private suppressedInRam = false;
	private readonly library: GuestCursorSprite[] = [];
	private active: GuestCursorSprite | null = null;
	private nextId = 1;

	reset(): void {
		this.active = null;
		this.known = null;
		this.knownBlankedInRam = false;
		this.suppressedInRam = false;
	}

	// Retains API compatibility for callers that register known guest cursor shapes.
	addKnownSprite(width: number, height: number, hotX: number, hotY: number, rgba: Uint8Array, inverts: Uint8Array): number {
		const n = width * height;
		const mask = new Uint8Array(n);
		const colors = new Uint32Array(n);
		const xors = new Uint32Array(n);
		for (let i = 0; i < n; i++) {
			if (inverts[i]) {
				mask[i] = 1;
				colors[i] = 0xff000000;
				xors[i] = RGB;
			} else if (rgba[i * 4 + 3]) {
				mask[i] = 1;
				colors[i] = (rgba[i * 4] | (rgba[i * 4 + 1] << 8) | (rgba[i * 4 + 2] << 16)) >>> 0;
				xors[i] = 0;
			}
		}
		const sprite: GuestCursorSprite = { id: 0, width, height, hotX, hotY, rgba, mask, colors, xors };
		for (const known of this.library) if (sameSprite(known, sprite)) return known.id;
		sprite.id = this.nextId++;
		for (let i = this.library.length - 1; i >= 0; i--) {
			if (isPieceOf(this.library[i], sprite)) this.library.splice(i, 1);
		}
		this.library.unshift(sprite);
		if (this.library.length > MAX_LIBRARY) this.library.length = MAX_LIBRARY;
		return sprite.id;
	}

	setCurrentKnown(id: number, blankedInRam = false): void {
		const next = id ? (this.library.find((s) => s.id === id) ?? null) : null;
		this.known = next;
		this.knownBlankedInRam = next !== null && blankedInRam;
	}

	setSuppressedInRam(suppressed: boolean): void {
		this.suppressedInRam = Boolean(suppressed);
	}

	isSuppressedInRam(): boolean {
		return this.knownBlankedInRam || this.suppressedInRam;
	}

	getActive(): GuestCursorSprite | null {
		return this.active;
	}

	release(): boolean {
		if (!this.active) return false;
		this.active = null;
		return true;
	}

	// Disabled by design: never reads/caches background pixels, never learns sprites from the
	// framebuffer, and never writes stale background pixels back into `pixels`.
	process(
		_pixels: Uint8Array | Uint8ClampedArray,
		_width: number,
		_height: number,
		dirtyY0: number,
		dirtyY1: number,
		_k: { x: number; y: number } | null,
		_erase: boolean
	): GuestCursorFrameResult {
		const result: GuestCursorFrameResult = { dirtyY0, dirtyY1, changed: false, sprite: null };
		if (this.active !== null) {
			this.active = null;
			result.changed = true;
		}
		return result;
	}
}

// every pixel of A is a pixel of B with the same color, both placed by their hot spots
function isPieceOf(a: GuestCursorSprite, b: GuestCursorSprite): boolean {
	if (a === b) return false;
	for (let j = 0; j < a.height; j++) {
		for (let i = 0; i < a.width; i++) {
			const ai = j * a.width + i;
			if (!a.mask[ai]) continue;
			const bx = i - a.hotX + b.hotX;
			const by = j - a.hotY + b.hotY;
			if (bx < 0 || by < 0 || bx >= b.width || by >= b.height) return false;
			const bi = by * b.width + bx;
			if (!b.mask[bi] || b.colors[bi] !== a.colors[ai]) return false;
		}
	}
	return true;
}

function sameSprite(a: GuestCursorSprite, b: GuestCursorSprite): boolean {
	if (a.width !== b.width || a.height !== b.height || a.hotX !== b.hotX || a.hotY !== b.hotY) return false;
	for (let i = 0; i < a.mask.length; i++) {
		if (a.mask[i] !== b.mask[i]) return false;
		if (a.mask[i] && a.colors[i] !== b.colors[i]) return false;
	}
	return true;
}
