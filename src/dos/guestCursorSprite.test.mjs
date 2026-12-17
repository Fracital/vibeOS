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

test('learns the guest arrow, confirms it after a move and erases it from frames', () => {
	const t = new GuestCursorSpriteTracker();
	// the cursor somewhere far away first, so the background around later positions is known
	let px = desktop();
	paint(px, 150, 100);
	let r = t.process(px, W, H, 0, H, { x: 150, y: 100 }, true);
	assert.equal(r.sprite, null);
	px = desktop();
	paint(px, 40, 30);
	r = t.process(px, W, H, 0, H, { x: 40, y: 30 }, true);
	assert.equal(r.sprite, null, 'a learned shape stays tentative until it shows up elsewhere');
	px = desktop();
	const clean = paint(px, 70, 50);
	r = t.process(px, W, H, 0, H, { x: 70, y: 50 }, true);
	assert.ok(r.changed && r.sprite, 'confirmed at the second position');
	assert.equal(r.sprite.width, 11);
	assert.equal(r.sprite.height, 19);
	assert.equal(r.sprite.hotX, 0);
	assert.equal(r.sprite.hotY, 0);
	assert.deepEqual(new Uint32Array(px.buffer), clean, 'the published frame has no guest cursor left');
	assert.ok(r.dirtyY0 <= 50 && r.dirtyY1 >= 69);
});

test('drops the shape when the guest paints something it does not know', () => {
	const t = new GuestCursorSpriteTracker();
	for (const [x, y] of [[150, 100], [40, 30], [70, 50]]) {
		const px = desktop();
		paint(px, x, y);
		t.process(px, W, H, 0, H, { x, y }, true);
	}
	assert.ok(t.getActive());
	// an unknown 3x3 block where the arrow should be, twice in a row
	for (let n = 0; n < 2; n++) {
		const px = desktop();
		const u = new Uint32Array(px.buffer);
		for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) u[(90 + j) * W + 100 + i] = 0xff0000ff;
		t.process(px, W, H, 0, H, { x: 100, y: 90 }, true);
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

// an arrow learned over white (its white fill matches the background there) is only the
// outline; over the desktop the whole arrow shows and must replace it, or the host shows a
// cropped cursor and the white fill stays painted in the frame
test('replaces a sprite learned with pieces missing by the whole cursor', () => {
	const t = new GuestCursorSpriteTracker();
	const whiteBox = (px) => {
		const u = new Uint32Array(px.buffer);
		for (let y = 20; y < 75; y++) for (let x = 20; x < 95; x++) u[y * W + x] = 0xffffffff;
	};
	const frame = (x, y, white) => {
		const px = desktop();
		if (white) whiteBox(px);
		const clean = paint(px, x, y);
		return { px, clean };
	};
	let f = frame(160, 120, true);
	t.process(f.px, W, H, 0, H, { x: 160, y: 120 }, true);
	// six moves over the white box, so the desktop on the right is cached as background again
	for (const [x, y] of [[30, 25], [50, 40], [35, 30], [45, 35], [40, 45], [55, 30]]) {
		f = frame(x, y, true);
		t.process(f.px, W, H, 0, H, { x, y }, true);
	}
	const outline = t.getActive();
	assert.ok(outline, 'the outline is learned over the white box');
	const outlinePixels = outline.mask.reduce((a, b) => a + b, 0);
	for (const [x, y] of [[150, 60], [170, 80], [150, 100], [165, 65]]) {
		f = frame(x, y, true);
		t.process(f.px, W, H, 0, H, { x, y }, true);
	}
	const whole = t.getActive();
	assert.ok(whole);
	assert.ok(whole.mask.reduce((a, b) => a + b, 0) > outlinePixels, 'the whole arrow replaced the outline');
	assert.deepEqual(new Uint32Array(f.px.buffer), f.clean, 'the white fill is erased too');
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

test('erases the half of an earlier cursor the guest has not cleaned up yet', () => {
	const t = new GuestCursorSpriteTracker();
	for (const [x, y] of [[150, 100], [40, 30], [70, 50]]) {
		const px = desktop();
		paint(px, x, y);
		t.process(px, W, H, 0, H, { x, y }, true);
	}
	assert.ok(t.getActive());
	// the guest has drawn the arrow at (20, 110) but only restored the bottom half at (70, 50)
	const px = desktop();
	const clean = new Uint32Array(px.buffer).slice();
	paint(px, 70, 50);
	const u = new Uint32Array(px.buffer);
	for (let y = 60; y < 70; y++) for (let x = 70; x < 82; x++) u[y * W + x] = clean[y * W + x];
	paint(px, 20, 110);
	const r = t.process(px, W, H, 0, H, { x: 20, y: 110 }, true);
	assert.ok(r.sprite);
	assert.deepEqual(new Uint32Array(px.buffer), clean, 'no cursor pixels left at either position');
});

test('does not erase the cursor with a background gone stale while it rested nearby', () => {
	const t = new GuestCursorSpriteTracker();
	for (const [x, y] of [[170, 125], [40, 30], [70, 50]]) {
		const px = desktop();
		paint(px, x, y);
		t.process(px, W, H, 0, H, { x, y }, true);
	}
	assert.ok(t.getActive());
	// the guest repaints an icon 50 pixels from the resting cursor
	const patch = (u) => {
		for (let j = 0; j < 12; j++) for (let i = 0; i < 12; i++) u[(52 + j) * W + 120 + i] = 0xff202020;
	};
	let px = desktop();
	patch(new Uint32Array(px.buffer));
	paint(px, 70, 50);
	t.process(px, W, H, 40, 80, { x: 70, y: 50 }, true);
	// the cursor wanders elsewhere for a while, repainting only rows far from the icon
	for (let n = 0; n < 8; n++) {
		px = desktop();
		patch(new Uint32Array(px.buffer));
		paint(px, 20 + n * 9, 120);
		t.process(px, W, H, 110, 145, { x: 20 + n * 9, y: 120 }, true);
	}
	// it comes back over the icon: erasing must show the icon, not the pixels from before it
	px = desktop();
	patch(new Uint32Array(px.buffer));
	const clean = paint(px, 116, 52);
	const patched = new Uint32Array(px.buffer);
	const r = t.process(px, W, H, 40, 80, { x: 116, y: 52 }, true);
	assert.ok(r.sprite);
	const bad = []; for (let i = 0; i < patched.length; i++) if (patched[i] !== clean[i]) bad.push([i % W, (i / W) | 0]);
	assert.deepEqual(bad.slice(0, 8), [], 'frame equals the guest screen without the cursor');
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
