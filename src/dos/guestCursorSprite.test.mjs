import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestCursorSpriteTracker } = await import('./guestCursorSprite.ts');

const W = 200;
const H = 150;
const BG = 0xff_a0_60_30;
// the 1-bit Windows arrow outline, hotspot at the tip (0, 0)
const ARROW = [
	'#...........',
	'##..........',
	'#W#.........',
	'#WW#........',
	'#WWW#.......',
	'#WWWW#......',
	'#WWWWW#.....',
	'#WWWWWW#....',
	'#WWWWWWW#...',
	'#WWWWWWWW#..',
	'#WWWWW#####.',
	'#WW#WW#.....',
	'#W#.#WW#....',
	'##..#WW#....',
	'#....#WW#...',
	'.....#WW#...',
	'......#WW#..',
	'......#WW#..',
	'.......##...',
];

// a desktop with a gradient so a stale background patch would show
const desktop = () => {
	const px = new Uint8Array(W * H * 4);
	const u = new Uint32Array(px.buffer);
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) u[y * W + x] = (BG + ((x * 3 + y) & 0x3f)) >>> 0;
	return px;
};

// paints the arrow the way a Windows software cursor would, and returns the clean pixels
const paint = (px, kx, ky) => {
	const u = new Uint32Array(px.buffer);
	const clean = new Uint32Array(u);
	ARROW.forEach((row, j) => {
		for (let i = 0; i < row.length; i++) {
			const idx = (ky + j) * W + (kx + i);
			if (row[i] === '#') u[idx] = 0xff000000;
			if (row[i] === 'W') u[idx] = 0xffffffff;
		}
	});
	return clean;
};

test('never learns sprites or mutates framebuffer pixels on repeated moves', () => {
	const t = new GuestCursorSpriteTracker();
	let px = desktop();
	paint(px, 150, 100);
	let expected = new Uint8Array(px);
	let r = t.process(px, W, H, 0, H, { x: 150, y: 100 }, true);
	assert.equal(r.sprite, null);
	assert.equal(r.changed, false);
	assert.deepEqual(px, expected);

	px = desktop();
	paint(px, 40, 30);
	expected = new Uint8Array(px);
	r = t.process(px, W, H, 0, H, { x: 40, y: 30 }, true);
	assert.equal(r.sprite, null);
	assert.equal(r.changed, false);
	assert.deepEqual(px, expected);

	px = desktop();
	paint(px, 70, 50);
	expected = new Uint8Array(px);
	r = t.process(px, W, H, 0, H, { x: 70, y: 50 }, true);
	assert.equal(r.sprite, null);
	assert.equal(r.changed, false);
	assert.equal(t.getActive(), null);
	assert.deepEqual(px, expected);
});

test('keeps getActive null even after arbitrary pixels appear at cursor position', () => {
	const t = new GuestCursorSpriteTracker();
	for (const [x, y] of [[150, 100], [40, 30], [70, 50]]) {
		const px = desktop();
		paint(px, x, y);
		t.process(px, W, H, 0, H, { x, y }, true);
	}
	assert.equal(t.getActive(), null);
});

test('leaves frames alone without a kernel cursor position', () => {
	const t = new GuestCursorSpriteTracker();
	const px = desktop();
	const before = new Uint8Array(px);
	paint(px, 20, 20);
	const painted = new Uint8Array(px);
	const r = t.process(px, W, H, 0, H, null, true);
	assert.equal(r.sprite, null);
	assert.deepEqual(px, painted);
	assert.notDeepEqual(px, before);
});

test('never replaces background pixels or learns outline sprites over white boxes', () => {
	const t = new GuestCursorSpriteTracker();
	const whiteBox = (px) => {
		const u = new Uint32Array(px.buffer);
		for (let y = 20; y < 75; y++) for (let x = 20; x < 95; x++) u[y * W + x] = 0xffffffff;
	};
	const frame = (x, y, white) => {
		const px = desktop();
		if (white) whiteBox(px);
		paint(px, x, y);
		return { px, expected: new Uint8Array(px) };
	};
	let f = frame(160, 120, true);
	t.process(f.px, W, H, 0, H, { x: 160, y: 120 }, true);
	assert.deepEqual(f.px, f.expected);
	for (const [x, y] of [[30, 25], [50, 40], [35, 30], [45, 35], [40, 45], [55, 30]]) {
		f = frame(x, y, true);
		const r = t.process(f.px, W, H, 0, H, { x, y }, true);
		assert.equal(r.sprite, null);
		assert.deepEqual(f.px, f.expected);
	}
	assert.equal(t.getActive(), null);
});

test('never learns a cursor cut off by the screen edge', () => {
	const t = new GuestCursorSpriteTracker();
	for (const [x, y] of [[150, 100], [W - 6, 40], [W - 6, 60], [W - 6, 80]]) {
		const px = desktop();
		paint(px, x, y);
		t.process(px, W, H, 0, H, { x, y }, true);
	}
	assert.equal(t.getActive(), null, 'only 6 of 11 columns were ever on screen');
});

test('never erases pixels at earlier cursor positions', () => {
	const t = new GuestCursorSpriteTracker();
	for (const [x, y] of [[150, 100], [40, 30], [70, 50]]) {
		const px = desktop();
		paint(px, x, y);
		t.process(px, W, H, 0, H, { x, y }, true);
	}
	assert.equal(t.getActive(), null);
	const px = desktop();
	const clean = new Uint32Array(px.buffer).slice();
	paint(px, 70, 50);
	const u = new Uint32Array(px.buffer);
	for (let y = 60; y < 70; y++) for (let x = 70; x < 82; x++) u[y * W + x] = clean[y * W + x];
	paint(px, 20, 110);
	const expected = new Uint8Array(px);
	const r = t.process(px, W, H, 0, H, { x: 20, y: 110 }, true);
	assert.equal(r.sprite, null);
	assert.equal(r.changed, false);
	assert.deepEqual(px, expected);
});

test('leaves repainted regions untouched when cursor returns near an icon', () => {
	const t = new GuestCursorSpriteTracker();
	for (const [x, y] of [[170, 125], [40, 30], [70, 50]]) {
		const px = desktop();
		paint(px, x, y);
		t.process(px, W, H, 0, H, { x, y }, true);
	}
	const patch = (u) => {
		for (let j = 0; j < 12; j++) for (let i = 0; i < 12; i++) u[(52 + j) * W + 120 + i] = 0xff202020;
	};
	let px = desktop();
	patch(new Uint32Array(px.buffer));
	paint(px, 70, 50);
	t.process(px, W, H, 40, 80, { x: 70, y: 50 }, true);
	for (let n = 0; n < 8; n++) {
		px = desktop();
		patch(new Uint32Array(px.buffer));
		paint(px, 20 + n * 9, 120);
		t.process(px, W, H, 110, 145, { x: 20 + n * 9, y: 120 }, true);
	}
	px = desktop();
	patch(new Uint32Array(px.buffer));
	paint(px, 116, 52);
	const expected = new Uint8Array(px);
	const r = t.process(px, W, H, 40, 80, { x: 116, y: 52 }, true);
	assert.equal(r.sprite, null);
	assert.equal(r.changed, false);
	assert.deepEqual(px, expected);
});

test('never matches, learns, or overwrites pixels when cursor is suppressed or blanked in RAM', () => {
	const t = new GuestCursorSpriteTracker();
	// Seed library with an arrow sprite and mark it blanked in RAM.
	const rgba = new Uint8Array(11 * 19 * 4);
	const inverts = new Uint8Array(11 * 19);
	ARROW.forEach((row, j) => {
		for (let i = 0; i < row.length; i++) {
			const off = (j * 11 + i) * 4;
			if (row[i] === '#') {
				rgba[off + 3] = 255;
			} else if (row[i] === 'W') {
				rgba[off] = 255;
				rgba[off + 1] = 255;
				rgba[off + 2] = 255;
				rgba[off + 3] = 255;
			}
		}
	});
	const id = t.addKnownSprite(11, 19, 0, 0, rgba, inverts);
	t.setCurrentKnown(id, true);
	t.setSuppressedInRam(true);

	// Even if live UI pixels under the pointer happen to match the arrow sprite exactly,
	// the tracker must leave the framebuffer 100% untouched.
	const px = desktop();
	paint(px, 60, 40);
	const expected = new Uint8Array(px);
	const r = t.process(px, W, H, 0, H, { x: 60, y: 40 }, true);
	assert.equal(r.sprite, null);
	assert.deepEqual(px, expected);
});
