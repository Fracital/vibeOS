// Guest software cursor sprite tracker for the host-drawn vibeDOS cursor.
// Windows 1.x to XP without a hardware-cursor driver paint their pointer straight into the
// framebuffer, and the emulated CPU cannot redraw it at the host pointer rate, so the host
// draws the cursor as a DOM element instead. This tracker runs in the CPU worker on every
// published frame: it learns the exact sprite the guest paints at its kernel cursor position
// (so the host shows the guest's own arrow, I-beam, sizing or busy shape for every era), and
// erases the guest's copy from the published frame so the host cursor is the only one on screen.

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
// every Windows cursor up to Aero fits in 64x64 with its hotspot inside
const MAX_SPRITE = 64;
// Pixels this far from a recent kernel position are kept out of the cached background. A
// bigger box leaves the background stale wherever the guest repaints inside it while the
// cursor rests (an icon highlight, a window opening), and erasing the cursor later over that
// spot paints the old pixels back as corruption. 32 covers every standard cursor; larger
// learned or known sprites widen it (see backgroundReach).
const MIN_BOX = 32;
const RECENT_POSITIONS = 6;
const MAX_LIBRARY = 48;
// a learned sprite is trusted only after it reappears this far from where it was learned,
// so a hover highlight that changed beside a resting cursor is never taken for its shape
const CONFIRM_DISTANCE = 4;
// pixels around a matched sprite that differ from the background before the tracker takes the
// guest's cursor to be bigger than the sprite it matched and learns it again
const SPILL_PIXELS = 3;

export class GuestCursorSpriteTracker {
	private width = 0;
	private height = 0;
	private bg: Uint32Array | null = null;
	private bgValid: Uint8Array | null = null;
	private recent: Array<{ x: number; y: number }> = [];
	private lastK: { x: number; y: number } | null = null;
	// frames in a row the kernel cursor stayed at lastK
	private kStill = 0;
	// the shape the guest's own cursor data says it shows (setCurrentKnown), if any
	private known: GuestCursorSprite | null = null;
	private knownFrames = 0;
	private knownBlankedInRam = false;
	private suppressedInRam = false;
	private readonly library: GuestCursorSprite[] = [];
	private tentative: { sprite: GuestCursorSprite; x: number; y: number } | null = null;
	private active: GuestCursorSprite | null = null;
	private misses = 0;
	private nextId = 1;
	private erased: { sprite: GuestCursorSprite; ox: number; oy: number } | null = null;

	reset(): void {
		this.width = 0;
		this.height = 0;
		this.bg = null;
		this.bgValid = null;
		this.recent = [];
		this.lastK = null;
		this.tentative = null;
		this.active = null;
		this.misses = 0;
		this.erased = null;
		this.kStill = 0;
		this.known = null;
		this.knownFrames = 0;
		this.knownBlankedInRam = false;
		this.suppressedInRam = false;
	}

	// A shape read from the guest's own cursor data (Win16 and 9x CURSORSHAPE): it goes into the
	// library as confirmed, so the guest's copy is erased from the first frame it shows instead
	// of after the shape was learned from two positions. rgba: alpha 0 transparent, black or
	// white opaque; inverts: 1 where the guest inverts the screen (AND 1, XOR 1).
	addKnownSprite(width: number, height: number, hotX: number, hotY: number, rgba: Uint8Array, inverts: Uint8Array): number {
		const n = width * height;
		const mask = new Uint8Array(n);
		const colors = new Uint32Array(n);
		const xors = new Uint32Array(n);
		for (let i = 0; i < n; i++) {
			if (inverts[i]) {
				mask[i] = 1;
				// a color the framebuffer never holds: only the inverted background matches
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

	// the guest shows this known sprite now (its id from addKnownSprite), or none (0).
	// When blankedInRam is true, the guest's CURSORSHAPE mask has already been blanked in RAM,
	// so the tracker never runs blind eraseKnownAt / learnAt / sweepLeftovers that could corrupt
	// text underneath a cursor that DISPLAY.DRV did not paint.
	setCurrentKnown(id: number, blankedInRam = false): void {
		const next = id ? (this.library.find((s) => s.id === id) ?? null) : null;
		if (next !== this.known) this.knownFrames = 0;
		this.known = next;
		this.knownBlankedInRam = next !== null && blankedInRam;
	}

	// Marks the guest cursor as blanked/suppressed directly in guest RAM (Win16/9x, NT4/2k,
	// or Win7-11), disabling all framebuffer matching, learning, and background-restore erasures
	// so stale cached pixels can never overwrite live UI under the pointer.
	setSuppressedInRam(suppressed: boolean): void {
		this.suppressedInRam = Boolean(suppressed);
		if (this.suppressedInRam) {
			this.erased = null;
			this.tentative = null;
			this.misses = 0;
		}
	}

	isSuppressedInRam(): boolean {
		return this.knownBlankedInRam || this.suppressedInRam;
	}

	// opaque pixels back to the cached background where it is known, inverted pixels inverted
	// back where it is not
	private eraseKnownAt(fb: Uint32Array, s: GuestCursorSprite, ox: number, oy: number): void {
		const bg = this.bg;
		const valid = this.bgValid;
		if (!bg || !valid) return;
		const w = this.width;
		const h = this.height;
		for (let j = 0; j < s.height; j++) {
			const y = oy + j;
			if (y < 0 || y >= h) continue;
			for (let i = 0; i < s.width; i++) {
				const si = j * s.width + i;
				if (!s.mask[si]) continue;
				const x = ox + i;
				if (x < 0 || x >= w) continue;
				const idx = y * w + x;
				if (valid[idx]) fb[idx] = bg[idx];
				else if (s.xors[si] === RGB) fb[idx] = (fb[idx] & ~RGB) | ((fb[idx] ^ RGB) & RGB);
			}
		}
	}

	getActive(): GuestCursorSprite | null {
		return this.active;
	}

	// forget the current shape without dropping learned sprites (pointer left, host cursor off)
	release(): boolean {
		this.erased = null;
		this.misses = 0;
		if (!this.active) return false;
		this.active = null;
		return true;
	}

	process(
		pixels: Uint8Array | Uint8ClampedArray,
		width: number,
		height: number,
		dirtyY0: number,
		dirtyY1: number,
		k: { x: number; y: number } | null,
		erase: boolean
	): GuestCursorFrameResult {
		const result: GuestCursorFrameResult = { dirtyY0, dirtyY1, changed: false, sprite: this.active };
		if (width <= 0 || height <= 0 || pixels.byteLength < width * height * 4 || (pixels.byteOffset & 3) !== 0) {
			return result;
		}
		if (width !== this.width || height !== this.height || !this.bg || !this.bgValid) {
			this.width = width;
			this.height = height;
			this.bg = new Uint32Array(width * height);
			this.bgValid = new Uint8Array(width * height);
			this.erased = null;
			this.tentative = null;
			this.recent = [];
			this.lastK = null;
		}
		const fb = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
		if (!k) {
			this.erased = null;
			this.setActive(null, result);
			return result;
		}
		// When the guest cursor is already blanked in guest RAM, the guest paints zero cursor
		// pixels into the framebuffer: never match, learn, or overwrite pixels with stale bg.
		if (this.knownBlankedInRam || this.suppressedInRam) {
			this.erased = null;
			this.tentative = null;
			this.misses = 0;
			this.setActive(null, result);
			return result;
		}
		const kx = Math.max(0, Math.min(width - 1, Math.round(k.x)));
		const ky = Math.max(0, Math.min(height - 1, Math.round(k.y)));
		if (this.lastK && this.lastK.x === kx && this.lastK.y === ky) this.kStill++;
		else this.kStill = 0;
		if (this.known) this.knownFrames++;
		if (!this.lastK || this.lastK.x !== kx || this.lastK.y !== ky) {
			this.lastK = { x: kx, y: ky };
			this.recent.unshift({ x: kx, y: ky });
			if (this.recent.length > RECENT_POSITIONS) this.recent.length = RECENT_POSITIONS;
		}
		const y0 = Math.max(0, Math.min(height, dirtyY0));
		const y1 = Math.max(y0, Math.min(height, dirtyY1));
		this.updateBackground(fb, y0, y1);

		const knownInverts = !this.knownBlankedInRam && this.known !== null && this.known.xors.some((x) => x === RGB);
		const match = knownInverts && this.kStill >= 2 && this.knownFrames >= 2 ? null : this.findMatch(fb, y0, y1);
		// A cursor that only inverts the screen (the I-beam) cannot be matched or erased from the
		// cached background where none was cached: a window drawn under a resting cursor never
		// shows its pixels there. The guest's own cursor data names the shape and the kernel
		// position is exact, so once both held for two frames the inverted pixels are inverted
		// back. Never run this blind erase when the cursor is already blanked in guest RAM,
		// otherwise it corrupts text underneath the cursor position.
		if (!match && erase && this.known && !this.knownBlankedInRam && this.kStill >= 2 && this.knownFrames >= 2) {
			const s = this.known;
			const ox = kx - s.hotX;
			const oy = ky - s.hotY;
			this.misses = 0;
			this.setActive(s, result);
			this.eraseKnownAt(fb, s, ox, oy);
			this.erased = null;
			result.dirtyY0 = Math.min(result.dirtyY0, Math.max(0, oy));
			result.dirtyY1 = Math.max(result.dirtyY1, Math.min(height, oy + s.height));
			return result;
		}
		if (match) {
			this.misses = 0;
			// a sprite learned with part of the cursor missing (pixels the same color as the
			// background under it) matches the whole cursor too and would stay the host's shape
			// for good, with the rest left in the frame: learn again when the cursor spills out,
			// unless an authoritative guest CURSORSHAPE (this.known) is already active.
			if (!this.known && this.spillsOut(fb, match.sprite, match.ox, match.oy)) this.learnAt(fb, kx, ky);
			this.setActive(match.sprite, result);
			if (erase) {
				this.eraseAt(fb, match.sprite, match.ox, match.oy);
				this.erased = match;
				result.dirtyY0 = Math.min(result.dirtyY0, Math.max(0, match.oy));
				result.dirtyY1 = Math.max(result.dirtyY1, Math.min(height, match.oy + match.sprite.height));
				if (!this.knownBlankedInRam) {
					this.sweepLeftovers(fb, match.sprite, match.ox, match.oy, result);
				}
			} else {
				this.erased = null;
			}
			return result;
		}
		this.erased = null;
		this.misses++;
		if (this.misses >= 2) this.setActive(null, result);
		// learn on every unmatched frame when no authoritative guest CURSORSHAPE is known: a frame
		// taken mid-redraw yields a sprite that never matches anywhere else, and the confirmation
		// step drops it
		if (!this.known) {
			this.learnAt(fb, kx, ky);
		}
		if (erase && this.active && !this.knownBlankedInRam) {
			this.sweepLeftovers(fb, this.active, NaN, NaN, result);
		}
		return result;
	}

	// A guest that redraws its cursor while it moves leaves parts of it at earlier positions
	// for a frame or two (a half-drawn cursor, or one a window drag painted over), which
	// never match as a whole sprite and stayed on screen beside the host cursor. Every pixel
	// at a recent kernel position that still shows this sprite's color (or its XOR with the
	// background) goes back to the cached background, whether or not the rest of the sprite is
	// there. (skipX, skipY) is the position eraseAt already handled.
	private sweepLeftovers(
		fb: Uint32Array,
		s: GuestCursorSprite,
		skipX: number,
		skipY: number,
		result: GuestCursorFrameResult
	): void {
		const bg = this.bg;
		const valid = this.bgValid;
		if (!bg || !valid) return;
		const w = this.width;
		const h = this.height;
		for (const p of this.recent) {
			const ox = p.x - s.hotX;
			const oy = p.y - s.hotY;
			if (ox === skipX && oy === skipY) continue;
			// Require a real cluster of at least 4 matching non-background sprite pixels before
			// restoring cached background so isolated black/white text pixels are never wiped out.
			let matchCount = 0;
			for (let j = 0; j < s.height && matchCount < 4; j++) {
				const y = oy + j;
				if (y < 0 || y >= h) continue;
				for (let i = 0; i < s.width && matchCount < 4; i++) {
					const si = j * s.width + i;
					if (!s.mask[si]) continue;
					const x = ox + i;
					if (x < 0 || x >= w) continue;
					const idx = y * w + x;
					if (!valid[idx]) continue;
					const v = fb[idx] & RGB;
					const b = bg[idx] & RGB;
					if (v === b) continue;
					if (v === s.colors[si] || v === ((b ^ s.xors[si]) & RGB)) matchCount++;
				}
			}
			if (matchCount < 4) continue;
			let touched = false;
			for (let j = 0; j < s.height; j++) {
				const y = oy + j;
				if (y < 0 || y >= h) continue;
				for (let i = 0; i < s.width; i++) {
					const si = j * s.width + i;
					if (!s.mask[si]) continue;
					const x = ox + i;
					if (x < 0 || x >= w) continue;
					const idx = y * w + x;
					if (!valid[idx]) continue;
					const v = fb[idx] & RGB;
					const b = bg[idx] & RGB;
					if (v === b) continue;
					if (v !== s.colors[si] && v !== ((b ^ s.xors[si]) & RGB)) continue;
					fb[idx] = bg[idx];
					touched = true;
				}
			}
			if (touched) {
				result.dirtyY0 = Math.min(result.dirtyY0, Math.max(0, oy));
				result.dirtyY1 = Math.max(result.dirtyY1, Math.min(h, oy + s.height));
			}
		}
	}

	private setActive(sprite: GuestCursorSprite | null, result: GuestCursorFrameResult): void {
		if (this.active === sprite) return;
		this.active = sprite;
		result.changed = true;
		result.sprite = sprite;
	}

	// how far from a kernel position any sprite we know of can reach, never below MIN_BOX
	private backgroundReach(): number {
		let reach = MIN_BOX;
		const consider = (s: GuestCursorSprite | null): void => {
			if (!s) return;
			const r =
				Math.max(s.hotX, s.width - s.hotX, s.hotY, s.height - s.hotY) + 4;
			if (r > reach) reach = r;
		};
		consider(this.active);
		consider(this.known);
		consider(this.tentative ? this.tentative.sprite : null);
		for (const s of this.library) consider(s);
		return Math.min(reach, MAX_SPRITE);
	}

	// keep the last known pixels behind the cursor: copy dirty rows, skipping the boxes the
	// sprite may cover around the recent kernel positions (the guest draws with some lag)
	private updateBackground(fb: Uint32Array, y0: number, y1: number): void {
		const bg = this.bg;
		const valid = this.bgValid;
		if (!bg || !valid) return;
		const w = this.width;
		const cuts: Array<[number, number]> = [];
		const BOX = this.backgroundReach();
		for (let y = y0; y < y1; y++) {
			cuts.length = 0;
			for (const p of this.recent) {
				if (y >= p.y - BOX && y <= p.y + BOX) cuts.push([Math.max(0, p.x - BOX), Math.min(w, p.x + BOX + 1)]);
			}
			const row = y * w;
			if (cuts.length === 0) {
				bg.set(fb.subarray(row, row + w), row);
				valid.fill(1, row, row + w);
				continue;
			}
			cuts.sort((a, b) => a[0] - b[0]);
			let x = 0;
			for (const [c0, c1] of cuts) {
				if (c0 > x) {
					bg.set(fb.subarray(row + x, row + c0), row + x);
					valid.fill(1, row + x, row + c0);
				}
				if (c1 > x) x = c1;
			}
			if (x < w) {
				bg.set(fb.subarray(row + x, row + w), row + x);
				valid.fill(1, row + x, row + w);
			}
		}
	}

	private findMatch(
		fb: Uint32Array,
		y0: number,
		y1: number
	): { sprite: GuestCursorSprite; ox: number; oy: number } | null {
		// an erased cursor whose rows the guest did not repaint is still in place
		const prev = this.erased;
		if (prev && this.lastK) {
			const { sprite, ox, oy } = prev;
			if (ox + sprite.hotX === this.lastK.x && oy + sprite.hotY === this.lastK.y) {
				if (oy + sprite.height <= y0 || oy >= y1) return prev;
				if (this.matches(fb, sprite, ox, oy, y0, y1)) return prev;
			}
		}
		const order: GuestCursorSprite[] = [];
		if (this.active) order.push(this.active);
		for (const s of this.library) if (s !== this.active) order.push(s);
		// of every sprite that matches at a position, the one covering the most pixels: a
		// smaller one that matches is a piece of it, and showing it crops the cursor. A
		// tentative sprite (learned, not yet seen elsewhere) competes too once the cursor has
		// moved CONFIRM_DISTANCE from where it was learned, and is confirmed when it wins.
		const t = this.tentative;
		for (const p of this.recent) {
			let best: { sprite: GuestCursorSprite; ox: number; oy: number } | null = null;
			let bestPixels = 0;
			for (const s of order) {
				const ox = p.x - s.hotX;
				const oy = p.y - s.hotY;
				if (!this.matches(fb, s, ox, oy, 0, this.height)) continue;
				const pixels = maskPixels(s);
				if (pixels > bestPixels) {
					best = { sprite: s, ox, oy };
					bestPixels = pixels;
				}
			}
			if (t && Math.max(Math.abs(p.x - t.x), Math.abs(p.y - t.y)) >= CONFIRM_DISTANCE) {
				const ox = p.x - t.sprite.hotX;
				const oy = p.y - t.sprite.hotY;
				if (maskPixels(t.sprite) > bestPixels && this.matches(fb, t.sprite, ox, oy, 0, this.height)) {
					this.tentative = null;
					// the pieces of this shape learned before it are dropped
					for (let i = this.library.length - 1; i >= 0; i--) {
						if (isPieceOf(this.library[i], t.sprite)) this.library.splice(i, 1);
					}
					this.library.unshift(t.sprite);
					if (this.library.length > MAX_LIBRARY) this.library.length = MAX_LIBRARY;
					return { sprite: t.sprite, ox, oy };
				}
			}
			if (best) return best;
		}
		return null;
	}

	private matches(
		fb: Uint32Array,
		s: GuestCursorSprite,
		ox: number,
		oy: number,
		rowMin: number,
		rowMax: number
	): boolean {
		const w = this.width;
		const h = this.height;
		const bg = this.bg;
		const valid = this.bgValid;
		let total = 0;
		for (let i = 0; i < s.mask.length; i++) total += s.mask[i];
		let tested = 0;
		let bad = 0;
		for (let j = 0; j < s.height; j++) {
			const y = oy + j;
			if (y < 0 || y >= h || y < rowMin || y >= rowMax) continue;
			for (let i = 0; i < s.width; i++) {
				const si = j * s.width + i;
				if (!s.mask[si]) continue;
				const x = ox + i;
				if (x < 0 || x >= w) continue;
				tested++;
				const idx = y * w + x;
				const v = fb[idx] & RGB;
				if (v === s.colors[si]) continue;
				if (bg && valid && valid[idx] && v === ((bg[idx] ^ s.xors[si]) & RGB)) continue;
				bad++;
				if (bad * 32 > total) return false;
			}
		}
		// a cursor pushed against the screen edge still counts when most of it shows
		const partialRows = rowMin > 0 || rowMax < h;
		return tested >= (partialRows ? 1 : 4) && (partialRows || tested * 5 >= total * 3);
	}

	// pixels outside the sprite's mask, in its box or a 2 pixel ring around it, that differ from
	// the cached background
	private spillsOut(fb: Uint32Array, s: GuestCursorSprite, ox: number, oy: number): boolean {
		const bg = this.bg;
		const valid = this.bgValid;
		if (!bg || !valid) return false;
		const w = this.width;
		const h = this.height;
		let n = 0;
		for (let y = Math.max(0, oy - 2); y < Math.min(h, oy + s.height + 2); y++) {
			const inRows = y >= oy && y < oy + s.height;
			for (let x = Math.max(0, ox - 2); x < Math.min(w, ox + s.width + 2); x++) {
				if (inRows && x >= ox && x < ox + s.width && s.mask[(y - oy) * s.width + (x - ox)]) continue;
				const idx = y * w + x;
				if (!valid[idx] || (fb[idx] & RGB) === (bg[idx] & RGB)) continue;
				if (++n >= SPILL_PIXELS) return true;
			}
		}
		return false;
	}

	private eraseAt(fb: Uint32Array, s: GuestCursorSprite, ox: number, oy: number): void {
		const bg = this.bg;
		const valid = this.bgValid;
		if (!bg || !valid) return;
		const w = this.width;
		const h = this.height;
		for (let j = 0; j < s.height; j++) {
			const y = oy + j;
			if (y < 0 || y >= h) continue;
			for (let i = 0; i < s.width; i++) {
				if (!s.mask[j * s.width + i]) continue;
				const x = ox + i;
				if (x < 0 || x >= w) continue;
				const idx = y * w + x;
				if (valid[idx]) fb[idx] = bg[idx];
			}
		}
	}

	// the cursor rested for a few frames on a shape nothing matches: take the pixels that
	// differ from the cached background around the kernel position as a tentative sprite
	private learnAt(fb: Uint32Array, kx: number, ky: number): void {
		const bg = this.bg;
		const valid = this.bgValid;
		if (!bg || !valid) return;
		const w = this.width;
		const h = this.height;
		const bx0 = Math.max(0, kx - MAX_SPRITE);
		const by0 = Math.max(0, ky - MAX_SPRITE);
		const bx1 = Math.min(w, kx + MAX_SPRITE + 1);
		const by1 = Math.min(h, ky + MAX_SPRITE + 1);
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -1;
		let maxY = -1;
		let count = 0;
		for (let y = by0; y < by1; y++) {
			for (let x = bx0; x < bx1; x++) {
				const idx = y * w + x;
				if (!valid[idx]) continue;
				if ((fb[idx] & RGB) === (bg[idx] & RGB)) continue;
				count++;
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
			}
		}
		if (count < 4) return;
		// a cursor against the screen edge shows only part of itself; learning it there gives
		// a cropped shape
		if (minX <= 0 || minY <= 0 || maxX >= w - 1 || maxY >= h - 1) return;
		const sw = maxX - minX + 1;
		const sh = maxY - minY + 1;
		if (sw > MAX_SPRITE || sh > MAX_SPRITE) return;
		if (kx < minX - 2 || kx > maxX + 2 || ky < minY - 2 || ky > maxY + 2) return;
		// a background never seen around the sprite would cut it short: wait for a better frame
		for (let y = Math.max(0, minY - 1); y <= Math.min(h - 1, maxY + 1); y++) {
			for (let x = Math.max(0, minX - 1); x <= Math.min(w - 1, maxX + 1); x++) {
				if (!valid[y * w + x]) return;
			}
		}
		const mask = new Uint8Array(sw * sh);
		const colors = new Uint32Array(sw * sh);
		const xors = new Uint32Array(sw * sh);
		const rgba = new Uint8Array(sw * sh * 4);
		for (let j = 0; j < sh; j++) {
			for (let i = 0; i < sw; i++) {
				const idx = (minY + j) * w + (minX + i);
				const v = fb[idx] & RGB;
				const b = bg[idx] & RGB;
				if (v === b) continue;
				const si = j * sw + i;
				mask[si] = 1;
				colors[si] = v;
				xors[si] = v ^ b;
				// the framebuffer is RGBA bytes, so a little-endian u32 holds R in its low byte
				rgba[si * 4] = v & 0xff;
				rgba[si * 4 + 1] = (v >>> 8) & 0xff;
				rgba[si * 4 + 2] = (v >>> 16) & 0xff;
				rgba[si * 4 + 3] = 255;
			}
		}
		const sprite: GuestCursorSprite = {
			id: 0,
			width: sw,
			height: sh,
			hotX: kx - minX,
			hotY: ky - minY,
			rgba,
			mask,
			colors,
			xors,
		};
		for (const known of this.library) {
			if (sameSprite(known, sprite)) return;
		}
		if (this.tentative && sameSprite(this.tentative.sprite, sprite)) return;
		sprite.id = this.nextId++;
		this.tentative = { sprite, x: kx, y: ky };
	}
}

function maskPixels(s: GuestCursorSprite): number {
	let n = 0;
	for (let i = 0; i < s.mask.length; i++) n += s.mask[i];
	return n;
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
