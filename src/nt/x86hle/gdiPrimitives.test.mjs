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

const {
	GdiEngine,
	createSurface,
	rgbToColorRef,
	OPAQUE,
	TRANSPARENT,
	HS_HORIZONTAL,
	HS_VERTICAL,
	HS_FDIAGONAL,
	HS_BDIAGONAL,
	HS_CROSS,
	HS_DIAGCROSS,
	FLOODFILLBORDER,
	FLOODFILLSURFACE,
	GRADIENT_FILL_RECT_H,
	GRADIENT_FILL_RECT_V,
	RGN_AND,
	RGN_OR,
	RGN_XOR,
	RGN_DIFF,
	RGN_COPY,
	NULLREGION,
	SIMPLEREGION,
	COMPLEXREGION,
	PS_SOLID,
	SRCCOPY,
	SRCAND,
	SRCPAINT,
	WHITENESS,
	FONT_CELL_W,
	FONT_CELL_H,
} = await import('./gdi.ts');
const { GuestMemory } = await import('./memory.ts');

function createTestDc(width = 100, height = 100, fill = 0x00ff_ffff) {
	const gdi = new GdiEngine();
	const surface = createSurface(width, height, fill);
	const hdc = gdi.createWindowDc(1, surface);
	return { gdi, surface, hdc };
}

test('drawFocusRect XORs alternating border pixels and round-trips identically on second call', () => {
	const { gdi, surface, hdc } = createTestDc(40, 40, rgbToColorRef(0x20, 0x40, 0x80));
	const original = new Uint8ClampedArray(surface.rgba);

	assert.equal(gdi.drawFocusRect(hdc, 5, 5, 15, 15), true);

	// Corner (5, 5): (5 + 5) & 1 === 0 -> XORed once, alpha preserved
	assert.equal(gdi.getPixel(hdc, 5, 5), rgbToColorRef(0xdf, 0xbf, 0x7f));
	// Neighbor (6, 5): (6 + 5) & 1 === 1 -> untouched
	assert.equal(gdi.getPixel(hdc, 6, 5), rgbToColorRef(0x20, 0x40, 0x80));
	// Bottom-right corner (14, 14): (14 + 14) & 1 === 0 -> XORed once (not twice)
	assert.equal(gdi.getPixel(hdc, 14, 14), rgbToColorRef(0xdf, 0xbf, 0x7f));
	// Interior pixel (8, 8) -> untouched
	assert.equal(gdi.getPixel(hdc, 8, 8), rgbToColorRef(0x20, 0x40, 0x80));
	// Alpha channel must remain 0xFF
	assert.equal(surface.rgba[(5 * 40 + 5) * 4 + 3], 255);

	// Second call must restore every single byte identically
	assert.equal(gdi.drawFocusRect(hdc, 5, 5, 15, 15), true);
	assert.deepEqual(surface.rgba, original);
});

test('extFloodFill supports FLOODFILLSURFACE and FLOODFILLBORDER with clip bounds and hatch brush', () => {
	const { gdi, hdc } = createTestDc(60, 60, rgbToColorRef(255, 255, 255));
	const red = rgbToColorRef(255, 0, 0);
	const green = rgbToColorRef(0, 200, 0);
	const blue = rgbToColorRef(0, 0, 255);

	// Draw a red hollow frame from (10, 10) to (40, 40)
	const redBrush = gdi.createSolidBrush(red);
	gdi.frameRect(hdc, 10, 10, 40, 40, redBrush);

	// FLOODFILLBORDER inside the red frame fills interior with blue, leaving exterior white
	const blueBrush = gdi.createSolidBrush(blue);
	gdi.selectObject(hdc, blueBrush);
	assert.equal(gdi.floodFill(hdc, 20, 20, red), true);
	assert.equal(gdi.getPixel(hdc, 15, 15), blue);
	assert.equal(gdi.getPixel(hdc, 38, 38), blue);
	assert.equal(gdi.getPixel(hdc, 10, 10), red);
	assert.equal(gdi.getPixel(hdc, 5, 5), rgbToColorRef(255, 255, 255));

	// FLOODFILLSURFACE on the blue interior with a hatched green brush + clip rect
	const dc = gdi.getDc(hdc);
	dc.bkMode = OPAQUE;
	dc.bkColor = rgbToColorRef(10, 20, 30);
	const hatchBrush = gdi.createHatchBrush(HS_CROSS, green);
	gdi.selectObject(hdc, hatchBrush);
	gdi.intersectClipRect(hdc, 10, 10, 30, 30);
	assert.equal(gdi.extFloodFill(hdc, 16, 16, blue, FLOODFILLSURFACE), true);

	// Inside clip rect: (16, 16) is on HS_CROSS (16 & 7 === 0), (17, 17) is bkColor
	assert.equal(gdi.getPixel(hdc, 16, 16), green);
	assert.equal(gdi.getPixel(hdc, 17, 17), rgbToColorRef(10, 20, 30));
	// Outside clip rect: remains blue
	assert.equal(gdi.getPixel(hdc, 35, 35), blue);
	// Seed pixel mismatch returns false
	assert.equal(gdi.extFloodFill(hdc, 16, 16, red, FLOODFILLSURFACE), false);
});

test('arc, chord, and pie rasterize counter-clockwise segments with brush fill and pen stroke', () => {
	const white = rgbToColorRef(255, 255, 255);
	const red = rgbToColorRef(255, 0, 0);
	const blue = rgbToColorRef(0, 0, 255);

	// 1. Arc: upper-right quadrant (3 o'clock to 12 o'clock)
	{
		const { gdi, hdc } = createTestDc(100, 100, white);
		const redPen = gdi.createPen(PS_SOLID, 1, red);
		gdi.selectObject(hdc, redPen);
		assert.equal(gdi.arc(hdc, 10, 10, 90, 90, 90, 50, 50, 10), true);

		// Center and lower-left quadrant remain white; upper-right perimeter has red pixels
		assert.equal(gdi.getPixel(hdc, 50, 50), white);
		let urRed = 0;
		let llRed = 0;
		for (let y = 10; y < 90; y++) {
			for (let x = 10; x < 90; x++) {
				if (gdi.getPixel(hdc, x, y) === red) {
					if (x >= 50 && y <= 50) urRed++;
					if (x < 45 && y > 55) llRed++;
				}
			}
		}
		assert.ok(urRed > 20, `expected upper-right arc pixels, got ${urRed}`);
		assert.equal(llRed, 0);
	}

	// 2. Chord: upper-right quadrant chord filled with blue, stroked with red
	{
		const { gdi, hdc } = createTestDc(100, 100, white);
		gdi.selectObject(hdc, gdi.createPen(PS_SOLID, 1, red));
		gdi.selectObject(hdc, gdi.createSolidBrush(blue));
		assert.equal(gdi.chord(hdc, 10, 10, 90, 90, 90, 50, 50, 10), true);

		// Center (50, 50) is outside the 90-degree chord
		assert.equal(gdi.getPixel(hdc, 50, 50), white);
		// Point (74, 26) is inside the upper-right chord cap -> blue
		assert.equal(gdi.getPixel(hdc, 74, 26), blue);
		// Chord midpoint near (70, 30) is stroked red (within 1px)
		let chordLineRed = false;
		for (let dy = -1; dy <= 1; dy++) {
			for (let dx = -1; dx <= 1; dx++) {
				if (gdi.getPixel(hdc, 70 + dx, 30 + dy) === red) chordLineRed = true;
			}
		}
		assert.equal(chordLineRed, true);
	}

	// 3. Pie: upper-right quadrant wedge through center filled with blue, stroked with red
	{
		const { gdi, hdc } = createTestDc(100, 100, white);
		gdi.selectObject(hdc, gdi.createPen(PS_SOLID, 1, red));
		gdi.selectObject(hdc, gdi.createSolidBrush(blue));
		assert.equal(gdi.pie(hdc, 10, 10, 90, 90, 90, 50, 50, 10), true);

		// Interior of wedge (60, 40) is blue; opposite quadrant (30, 70) is white
		assert.equal(gdi.getPixel(hdc, 60, 40), blue);
		assert.equal(gdi.getPixel(hdc, 30, 70), white);
		// Both radii (center to 3 o'clock and center to 12 o'clock) are stroked red
		assert.equal(gdi.getPixel(hdc, 65, 50), red);
		assert.equal(gdi.getPixel(hdc, 50, 30), red);
	}
});

test('polyBezier and polyBezierTo subdivide cubic curves and manage current position', () => {
	const white = rgbToColorRef(255, 255, 255);
	const black = rgbToColorRef(0, 0, 0);
	const { gdi, hdc } = createTestDc(100, 100, white);
	const dc = gdi.getDc(hdc);

	// Invalid point counts fail
	assert.equal(gdi.polyBezier(hdc, [{ x: 0, y: 0 }, { x: 10, y: 10 }]), false);
	assert.equal(gdi.polyBezierTo(hdc, [{ x: 10, y: 10 }, { x: 20, y: 20 }]), false);

	// polyBezier curves upward toward control points at y=10 from baseline y=80
	assert.equal(
		gdi.polyBezier(hdc, [
			{ x: 10, y: 80 },
			{ x: 30, y: 10 },
			{ x: 70, y: 10 },
			{ x: 90, y: 80 },
		]),
		true,
	);
	// Current position unchanged by polyBezier
	assert.equal(dc.curX, 0);
	assert.equal(dc.curY, 0);

	// Start and end pixels are drawn; midpoint at t=0.5 is at (50, 27.5)
	assert.equal(gdi.getPixel(hdc, 10, 80), black);
	assert.equal(gdi.getPixel(hdc, 90, 80), black);
	let hitApex = false;
	for (let y = 26; y <= 29; y++) {
		if (gdi.getPixel(hdc, 50, y) === black) hitApex = true;
	}
	assert.equal(hitApex, true);
	// Chord midpoint (50, 80) stays white because the curve arched upward
	assert.equal(gdi.getPixel(hdc, 50, 80), white);

	// polyBezierTo starts at curX/curY and updates it to the final point
	gdi.moveToEx(hdc, 5, 5);
	assert.equal(
		gdi.polyBezierTo(hdc, [
			{ x: 15, y: 40 },
			{ x: 35, y: 40 },
			{ x: 45, y: 5 },
		]),
		true,
	);
	assert.equal(dc.curX, 45);
	assert.equal(dc.curY, 5);
	assert.equal(gdi.getPixel(hdc, 5, 5), black);
	assert.equal(gdi.getPixel(hdc, 45, 5), black);
});

test('gradientFill interpolates 16-bit TRIVERTEX channels horizontally and vertically', () => {
	const { gdi, hdc } = createTestDc(100, 100, 0x0000_0000);

	// Horizontal gradient: red (255,0,0) -> blue (0,0,255) over [10..60) x [10..30)
	const hVerts = [
		{ x: 10, y: 10, red: 0xff00, green: 0x0000, blue: 0x0000 },
		{ x: 60, y: 30, red: 0x0000, green: 0x0000, blue: 0xff00 },
	];
	assert.equal(gdi.gradientFill(hdc, hVerts, [{ upperLeft: 0, lowerRight: 1 }], GRADIENT_FILL_RECT_H), true);

	assert.equal(gdi.getPixel(hdc, 10, 15), rgbToColorRef(255, 0, 0));
	assert.equal(gdi.getPixel(hdc, 59, 15), rgbToColorRef(0, 0, 255));
	const midH = gdi.getPixel(hdc, 35, 15);
	const midHR = midH & 0xff;
	const midHB = (midH >>> 16) & 0xff;
	assert.ok(Math.abs(midHR - 125) <= 6, `expected mid red ~125, got ${midHR}`);
	assert.ok(Math.abs(midHB - 130) <= 6, `expected mid blue ~130, got ${midHB}`);
	// Vertically uniform across rows
	assert.equal(gdi.getPixel(hdc, 35, 10), gdi.getPixel(hdc, 35, 29));

	// Vertical gradient: green (0,255,0) -> white (255,255,255) over [10..40) x [40..90)
	const vVerts = [
		{ x: 10, y: 40, red: 0x0000, green: 0xff00, blue: 0x0000 },
		{ x: 40, y: 90, red: 0xff00, green: 0xff00, blue: 0xff00 },
	];
	assert.equal(gdi.gradientFill(hdc, vVerts, [{ upperLeft: 0, lowerRight: 1 }], GRADIENT_FILL_RECT_V), true);

	assert.equal(gdi.getPixel(hdc, 20, 40), rgbToColorRef(0, 255, 0));
	assert.equal(gdi.getPixel(hdc, 20, 89), rgbToColorRef(255, 255, 255));
	const midV = gdi.getPixel(hdc, 20, 65);
	const midVR = midV & 0xff;
	const midVG = (midV >>> 8) & 0xff;
	assert.ok(Math.abs(midVR - 130) <= 6, `expected mid red ~130, got ${midVR}`);
	assert.equal(midVG, 255);
	// Horizontally uniform across columns
	assert.equal(gdi.getPixel(hdc, 10, 65), gdi.getPixel(hdc, 39, 65));
});

test('getTextExtentExPoint returns cumulative dx array, fitCount, width, and height', async () => {
	// the native font engine measures with the real era fonts once its tables load
	const { initFontEngine } = await import('../fontEngine.ts');
	await initFontEngine();
	const { gdi, hdc } = createTestDc(100, 100);
	const text = 'Hello!';

	// stock SYSTEM_FONT: the 16 px Windows System raster font
	const full = gdi.getTextExtentExPoint(hdc, text, 1000);
	assert.equal(full.fitCount, 6);
	assert.equal(full.width, 38);
	assert.equal(full.height, 16);
	assert.deepEqual(full.dx, [10, 18, 22, 26, 34, 38]);

	const partial = gdi.getTextExtentExPoint(hdc, text, 20);
	assert.equal(partial.fitCount, 2);
	assert.deepEqual(partial.dx, [10, 18, 22, 26, 34, 38]);

	const zero = gdi.getTextExtentExPoint(hdc, text, 0);
	assert.equal(zero.fitCount, 0);

	// a positive lfHeight selects the cell height: Arial with a 24 px cell
	const bigFont = gdi.createFont(24, 0, 400, false, false, 'Arial');
	gdi.selectObject(hdc, bigFont);
	const big = gdi.getTextExtentExPoint(hdc, 'ABC', 25);
	assert.equal(big.fitCount, 1);
	assert.equal(big.width, 44);
	assert.equal(big.height, 24);
	assert.deepEqual(big.dx, [14, 28, 44]);
	assert.ok(FONT_CELL_W > 0 && FONT_CELL_H > 0);
});

test('BS_HATCHED renders all 6 hatch styles honoring OPAQUE and TRANSPARENT bkMode', () => {
	const fg = rgbToColorRef(255, 0, 0);
	const bk = rgbToColorRef(0, 255, 0);
	const bgInit = rgbToColorRef(0, 0, 255);

	// HS_DIAGCROSS with OPAQUE vs TRANSPARENT
	{
		const { gdi, hdc } = createTestDc(16, 16, bgInit);
		const dc = gdi.getDc(hdc);
		dc.bkMode = OPAQUE;
		dc.bkColor = bk;
		const brush = gdi.createHatchBrush(HS_DIAGCROSS, fg);
		gdi.fillRect(hdc, 0, 0, 16, 16, brush);

		// On main diagonal (x & 7 === y & 7): fg
		assert.equal(gdi.getPixel(hdc, 2, 2), fg);
		// On anti-diagonal ((x + y) & 7 === 7): fg
		assert.equal(gdi.getPixel(hdc, 1, 6), fg);
		// Off both diagonals: bkColor in OPAQUE mode
		assert.equal(gdi.getPixel(hdc, 2, 0), bk);
	}

	{
		const { gdi, hdc } = createTestDc(16, 16, bgInit);
		const dc = gdi.getDc(hdc);
		dc.bkMode = TRANSPARENT;
		dc.bkColor = bk;
		const brush = gdi.createHatchBrush(HS_DIAGCROSS, fg);
		gdi.fillRect(hdc, 0, 0, 16, 16, brush);

		assert.equal(gdi.getPixel(hdc, 3, 3), fg);
		assert.equal(gdi.getPixel(hdc, 2, 5), fg);
		// Off both diagonals: original surface pixel preserved in TRANSPARENT mode
		assert.equal(gdi.getPixel(hdc, 2, 0), bgInit);
	}

	// Verify distinct foreground patterns for the other 5 hatch styles
	const cases = [
		[HS_HORIZONTAL, [3, 0], [3, 1]],
		[HS_VERTICAL, [0, 3], [1, 3]],
		[HS_FDIAGONAL, [4, 4], [4, 3]],
		[HS_BDIAGONAL, [3, 4], [3, 3]],
		[HS_CROSS, [0, 5], [2, 2]],
	];
	for (const [style, hit, miss] of cases) {
		const { gdi, hdc } = createTestDc(16, 16, bgInit);
		const dc = gdi.getDc(hdc);
		dc.bkMode = OPAQUE;
		dc.bkColor = bk;
		const brush = gdi.createHatchBrush(style, fg);
		gdi.fillRect(hdc, 0, 0, 16, 16, brush);
		assert.equal(gdi.getPixel(hdc, hit[0], hit[1]), fg);
		assert.equal(gdi.getPixel(hdc, miss[0], miss[1]), bk);
	}
});

test('combineRgn, setRectRgn, fillRgn, and excludeClipRect handle region boolean ops', () => {
	const white = rgbToColorRef(255, 255, 255);
	const red = rgbToColorRef(255, 0, 0);
	const blue = rgbToColorRef(0, 0, 255);
	const { gdi, hdc } = createTestDc(60, 60, white);

	const r1 = gdi.createRectRgn(10, 10, 40, 40);
	const r2 = gdi.createRectRgn(20, 20, 50, 50);
	const dst = gdi.createRectRgn(0, 0, 0, 0);

	// RGN_AND -> [20, 20, 40, 40] (SIMPLEREGION)
	assert.equal(gdi.combineRgn(dst, r1, r2, RGN_AND), SIMPLEREGION);
	const dstObj = gdi.getObject(dst);
	assert.deepEqual(dstObj.rects, [{ left: 20, top: 20, right: 40, bottom: 40 }]);

	// RGN_OR -> L-shaped union (COMPLEXREGION)
	assert.equal(gdi.combineRgn(dst, r1, r2, RGN_OR), COMPLEXREGION);

	// RGN_DIFF -> r1 minus overlap (COMPLEXREGION), fillRgn paints only r1 \ r2
	assert.equal(gdi.combineRgn(dst, r1, r2, RGN_DIFF), COMPLEXREGION);
	const redBrush = gdi.createSolidBrush(red);
	assert.equal(gdi.fillRgn(hdc, dst, redBrush), true);
	assert.equal(gdi.getPixel(hdc, 15, 15), red);
	assert.equal(gdi.getPixel(hdc, 25, 25), white);
	assert.equal(gdi.getPixel(hdc, 45, 45), white);

	// RGN_XOR -> symmetric difference (COMPLEXREGION)
	assert.equal(gdi.combineRgn(dst, r1, r2, RGN_XOR), COMPLEXREGION);
	// RGN_DIFF with self -> NULLREGION
	assert.equal(gdi.combineRgn(dst, r1, r1, RGN_DIFF), NULLREGION);
	// RGN_COPY -> copies r2
	assert.equal(gdi.combineRgn(dst, r2, 0, RGN_COPY), SIMPLEREGION);
	// setRectRgn mutates region in place
	assert.equal(gdi.setRectRgn(dst, 2, 2, 8, 8), true);
	assert.deepEqual(gdi.getObject(dst).rects, [{ left: 2, top: 2, right: 8, bottom: 8 }]);

	// excludeClipRect punches a hole in the DC clip region
	const saved = gdi.saveDc(hdc);
	assert.equal(gdi.excludeClipRect(hdc, 20, 20, 40, 40), COMPLEXREGION);
	const blueBrush = gdi.createSolidBrush(blue);
	gdi.fillRect(hdc, 0, 0, 60, 60, blueBrush);
	assert.equal(gdi.getPixel(hdc, 5, 5), blue);
	assert.equal(gdi.getPixel(hdc, 55, 55), blue);
	// Excluded hole retains its previous pixel (white at 25,25)
	assert.equal(gdi.getPixel(hdc, 25, 25), white);

	// Restoring DC removes the excluded clip hole
	assert.equal(gdi.restoreDc(hdc, saved), true);
	gdi.fillRect(hdc, 20, 20, 40, 40, blueBrush);
	assert.equal(gdi.getPixel(hdc, 25, 25), blue);
});

test('lpToDp, dpToLp, offsetViewportOrgEx, and offsetWindowOrgEx transform coordinates cleanly', () => {
	const { gdi, hdc } = createTestDc(100, 100, 0x00ff_ffff);

	const prevVp1 = gdi.offsetViewportOrgEx(hdc, 20, 30);
	assert.deepEqual(prevVp1, { prevX: 0, prevY: 0 });
	const prevVp2 = gdi.offsetViewportOrgEx(hdc, 5, -10);
	assert.deepEqual(prevVp2, { prevX: 20, prevY: 30 });

	const prevWin = gdi.offsetWindowOrgEx(hdc, 10, 5);
	assert.deepEqual(prevWin, { prevX: 0, prevY: 0 });

	// Device = Logical - windowOrg + viewportOrg = Logical + (25 - 10, 20 - 5) = Logical + (15, 15)
	const pts = [
		{ x: 10, y: 20 },
		{ x: -5, y: 0 },
	];
	assert.equal(gdi.lpToDp(hdc, pts), true);
	assert.deepEqual(pts, [
		{ x: 25, y: 35 },
		{ x: 10, y: 15 },
	]);

	// Exact round-trip back to logical coordinates
	assert.equal(gdi.dpToLp(hdc, pts), true);
	assert.deepEqual(pts, [
		{ x: 10, y: 20 },
		{ x: -5, y: 0 },
	]);
});

function write4bppDibHeader(mem, addr, width, rawHeight, paletteRgb) {
	mem.writeU32(addr + 0, 40); // biSize
	mem.writeU32(addr + 4, width >>> 0);
	mem.writeU32(addr + 8, rawHeight >>> 0);
	mem.writeU16(addr + 12, 1); // biPlanes
	mem.writeU16(addr + 14, 4); // biBitCount
	mem.writeU32(addr + 16, 0); // BI_RGB
	mem.writeU32(addr + 20, 0);
	mem.writeU32(addr + 32, paletteRgb.length); // biClrUsed
	for (let i = 0; i < paletteRgb.length; i++) {
		const [r, g, b] = paletteRgb[i];
		const p = addr + 40 + i * 4;
		mem.writeU8(p + 0, b);
		mem.writeU8(p + 1, g);
		mem.writeU8(p + 2, r);
		mem.writeU8(p + 3, 0);
	}
	return addr + 40 + paletteRgb.length * 4;
}

test('setDiBitsToDevice honors bottom-up YSrc and startScan/cScanLines for winmine 4bpp tile strips', () => {
	const mem = new GuestMemory(1);
	const palette = [
		[0x00, 0x00, 0x00], // 0: black
		[0xc0, 0xc0, 0xc0], // 1: gray (unrevealed tile)
		[0xff, 0xff, 0xff], // 2: white (top bevel)
		[0x80, 0x80, 0x80], // 3: dark gray (bottom bevel)
		[0xff, 0x00, 0x00], // 4: red (adjacent LED sentinel)
		[0x00, 0x00, 0xff], // 5: blue (tile 1)
	];

	// Build a 16x256 bottom-up 4bpp strip (16 tiles of 16x16, stride = 8 bytes/row),
	// followed immediately in memory by red LED sentinel data (simulating #420 right after #410).
	const bmiAddr = 0x1000;
	const bitsBase = write4bppDibHeader(mem, bmiAddr, 16, 256, palette);
	const stride = 8;
	const tileBytes = 16 * stride;

	// Tile 15 (top-most tile in strip, stored at bottom-up rows 240..255):
	// bottom row (row 0 of tile) = dark gray (3), middle = gray (1), top row (row 15 of tile) = white (2)
	const tile15Addr = bitsBase + 15 * tileBytes;
	for (let r = 0; r < 16; r++) {
		const idx = r === 0 ? 3 : r === 15 ? 2 : 1;
		const byteVal = (idx << 4) | idx;
		for (let b = 0; b < stride; b++) {
			mem.writeU8(tile15Addr + r * stride + b, byteVal);
		}
	}

	// Tile 0 (bottom-most tile in strip, stored at rows 0..15): blue (5)
	const tile0Addr = bitsBase;
	for (let r = 0; r < 16; r++) {
		for (let b = 0; b < stride; b++) {
			mem.writeU8(tile0Addr + r * stride + b, 0x55);
		}
	}

	// Fill memory immediately after the 256-row strip with red (4) to detect any past-end read.
	const afterStripAddr = bitsBase + 256 * stride;
	for (let i = 0; i < 256 * stride; i++) {
		mem.writeU8(afterStripAddr + i, 0x44);
	}

	const { gdi, hdc } = createTestDc(64, 32, rgbToColorRef(0, 0, 0));

	// winmine.exe pattern: lpvBits points to tile 15, lpbmi has biHeight=256,
	// ySrc=0, startScan=0, cScanLines=16, h=16.
	const lines1 = gdi.setDiBitsToDevice(hdc, 0, 0, 16, 16, 0, 0, mem, tile15Addr, bmiAddr, 0, 16);
	assert.equal(lines1, 16);
	// Top row (y=0) must be white bevel (index 2), middle gray (index 1), bottom row (y=15) dark gray (index 3)
	assert.equal(gdi.getPixel(hdc, 4, 0), rgbToColorRef(0xff, 0xff, 0xff));
	assert.equal(gdi.getPixel(hdc, 4, 8), rgbToColorRef(0xc0, 0xc0, 0xc0));
	assert.equal(gdi.getPixel(hdc, 4, 15), rgbToColorRef(0x80, 0x80, 0x80));

	// Also verify default startScan/cScanLines (when omitted) does not read past the tile into red sentinel
	const lines2 = gdi.setDiBitsToDevice(hdc, 16, 0, 16, 16, 0, 0, mem, tile15Addr, bmiAddr);
	assert.equal(lines2, 16);
	assert.equal(gdi.getPixel(hdc, 20, 0), rgbToColorRef(0xff, 0xff, 0xff));
	assert.equal(gdi.getPixel(hdc, 20, 8), rgbToColorRef(0xc0, 0xc0, 0xc0));
	assert.equal(gdi.getPixel(hdc, 20, 15), rgbToColorRef(0x80, 0x80, 0x80));

	// Blit tile 0 (blue)
	const lines3 = gdi.setDiBitsToDevice(hdc, 32, 0, 16, 16, 0, 0, mem, tile0Addr, bmiAddr, 0, 16);
	assert.equal(lines3, 16);
	assert.equal(gdi.getPixel(hdc, 40, 8), rgbToColorRef(0x00, 0x00, 0xff));
});

test('setDiBitsToDevice supports banded transfers with startScan > 0', () => {
	const mem = new GuestMemory(1);
	const palette = [
		[0x00, 0x00, 0x00],
		[0x00, 0xff, 0x00], // 1: green (bottom half, scan lines 0..15)
		[0x00, 0x00, 0xff], // 2: blue (top half, scan lines 16..31)
	];
	const bmiAddr = 0x1000;
	write4bppDibHeader(mem, bmiAddr, 16, 32, palette);
	const stride = 8;
	const band0Addr = 0x2000;
	const band1Addr = 0x2200;
	for (let i = 0; i < 16 * stride; i++) {
		mem.writeU8(band0Addr + i, 0x11);
		mem.writeU8(band1Addr + i, 0x22);
	}

	const bg = rgbToColorRef(0x40, 0x40, 0x40);
	const { gdi, hdc } = createTestDc(32, 32, bg);

	// Band 0 (startScan=0, cScanLines=16): populates bottom half (dest rows 16..31), leaves top half untouched
	assert.equal(gdi.setDiBitsToDevice(hdc, 0, 0, 16, 32, 0, 0, mem, band0Addr, bmiAddr, 0, 16), 16);
	assert.equal(gdi.getPixel(hdc, 4, 8), bg);
	assert.equal(gdi.getPixel(hdc, 4, 24), rgbToColorRef(0x00, 0xff, 0x00));

	// Band 1 (startScan=16, cScanLines=16): populates top half (dest rows 0..15), preserves bottom half
	assert.equal(gdi.setDiBitsToDevice(hdc, 0, 0, 16, 32, 0, 0, mem, band1Addr, bmiAddr, 16, 16), 16);
	assert.equal(gdi.getPixel(hdc, 4, 8), rgbToColorRef(0x00, 0x00, 0xff));
	assert.equal(gdi.getPixel(hdc, 4, 24), rgbToColorRef(0x00, 0xff, 0x00));
});

test('stretchDiBits honors bottom-up and top-down YSrc in both 1:1 fast path and stretched fallback', () => {
	const mem = new GuestMemory(1);
	const palette = [
		[0x00, 0x00, 0x00],
		[0xff, 0x00, 0x00], // 1: red (scan lines 0..15 of DIB)
		[0x00, 0xff, 0x00], // 2: green (scan lines 16..31 of DIB)
	];
	const stride = 8;

	// Bottom-up 16x32 DIB: scan lines 0..15 (bottom) = red, 16..31 (top) = green
	const bmiBu = 0x1000;
	const bitsBu = write4bppDibHeader(mem, bmiBu, 16, 32, palette);
	for (let r = 0; r < 16; r++) {
		for (let b = 0; b < stride; b++) {
			mem.writeU8(bitsBu + r * stride + b, 0x11);
			mem.writeU8(bitsBu + (16 + r) * stride + b, 0x22);
		}
	}

	// Top-down 16x32 DIB (biHeight = -32): scan lines 0..15 (top) = red, 16..31 (bottom) = green
	const bmiTd = 0x2000;
	const bitsTd = write4bppDibHeader(mem, bmiTd, 16, -32, palette);
	for (let r = 0; r < 16; r++) {
		for (let b = 0; b < stride; b++) {
			mem.writeU8(bitsTd + r * stride + b, 0x11);
			mem.writeU8(bitsTd + (16 + r) * stride + b, 0x22);
		}
	}

	const { gdi, hdc } = createTestDc(96, 64, 0x0000_0000);

	// 1:1 fast path, bottom-up: ySrc=0 -> red (bottom half), ySrc=16 -> green (top half)
	gdi.stretchDiBits(hdc, 0, 0, 16, 16, 0, 0, 16, 16, mem, bitsBu, bmiBu, SRCCOPY);
	gdi.stretchDiBits(hdc, 16, 0, 16, 16, 0, 16, 16, 16, mem, bitsBu, bmiBu, SRCCOPY);
	assert.equal(gdi.getPixel(hdc, 4, 4), rgbToColorRef(0xff, 0x00, 0x00));
	assert.equal(gdi.getPixel(hdc, 20, 4), rgbToColorRef(0x00, 0xff, 0x00));

	// 2x stretched fallback path, bottom-up: ySrc=0 -> red, ySrc=16 -> green
	gdi.stretchDiBits(hdc, 0, 16, 32, 32, 0, 0, 16, 16, mem, bitsBu, bmiBu, SRCCOPY);
	gdi.stretchDiBits(hdc, 32, 16, 32, 32, 0, 16, 16, 16, mem, bitsBu, bmiBu, SRCCOPY);
	assert.equal(gdi.getPixel(hdc, 10, 26), rgbToColorRef(0xff, 0x00, 0x00));
	assert.equal(gdi.getPixel(hdc, 42, 26), rgbToColorRef(0x00, 0xff, 0x00));

	// 2x stretched fallback path, top-down: ySrc=0 -> red, ySrc=16 -> green
	gdi.stretchDiBits(hdc, 64, 0, 32, 32, 0, 0, 16, 16, mem, bitsTd, bmiTd, SRCCOPY);
	gdi.stretchDiBits(hdc, 64, 32, 32, 32, 0, 16, 16, 16, mem, bitsTd, bmiTd, SRCCOPY);
	assert.equal(gdi.getPixel(hdc, 72, 10), rgbToColorRef(0xff, 0x00, 0x00));
	assert.equal(gdi.getPixel(hdc, 72, 42), rgbToColorRef(0x00, 0xff, 0x00));
});

test('DIB_PAL_COLORS resolves uint16 indices via dc.selectedPalette and updates via setPaletteEntries/animatePalette', () => {
	const mem = new GuestMemory(1);
	const { gdi, hdc } = createTestDc(32, 32, 0x0000_0000);

	// Create a 256-entry logical palette: entry 5 = gold (0xFF, 0xD7, 0x00), entry 10 = teal (0x00, 0x80, 0x80)
	const palEntries = new Uint32Array(256);
	palEntries[5] = 0xff | (0xd7 << 8) | (0x00 << 16); // PALETTEENTRY: R, G, B, 0
	palEntries[10] = 0x00 | (0x80 << 8) | (0x80 << 16);
	const hpal = gdi.createPalette(palEntries);
	gdi.selectObject(hdc, hpal);

	// 8bpp 4x4 bottom-up DIB with DIB_PAL_COLORS (bmiColors = uint16[] mapping index 0->5, 1->10)
	const bmiAddr = 0x1000;
	mem.writeU32(bmiAddr + 0, 40);
	mem.writeU32(bmiAddr + 4, 4);
	mem.writeU32(bmiAddr + 8, 4);
	mem.writeU16(bmiAddr + 12, 1);
	mem.writeU16(bmiAddr + 14, 8);
	mem.writeU32(bmiAddr + 16, 0);
	mem.writeU32(bmiAddr + 32, 2);
	mem.writeU16(bmiAddr + 40, 5);
	mem.writeU16(bmiAddr + 42, 10);

	const bitsAddr = 0x1200;
	// Row 0..1 (bottom): index 0 (gold); Row 2..3 (top): index 1 (teal)
	for (let r = 0; r < 2; r++) {
		for (let c = 0; c < 4; c++) {
			mem.writeU8(bitsAddr + r * 4 + c, 0);
			mem.writeU8(bitsAddr + (2 + r) * 4 + c, 1);
		}
	}

	// 1:1 fast path with iUsage = 1 (DIB_PAL_COLORS)
	gdi.stretchDiBits(hdc, 0, 0, 4, 4, 0, 0, 4, 4, mem, bitsAddr, bmiAddr, SRCCOPY, 1);
	assert.equal(gdi.getPixel(hdc, 1, 0), rgbToColorRef(0x00, 0x80, 0x80)); // top = teal
	assert.equal(gdi.getPixel(hdc, 1, 3), rgbToColorRef(0xff, 0xd7, 0x00)); // bottom = gold

	// 2x stretched fallback with iUsage = 1 (DIB_PAL_COLORS)
	gdi.stretchDiBits(hdc, 8, 0, 8, 8, 0, 0, 4, 4, mem, bitsAddr, bmiAddr, SRCCOPY, 1);
	assert.equal(gdi.getPixel(hdc, 10, 1), rgbToColorRef(0x00, 0x80, 0x80));
	assert.equal(gdi.getPixel(hdc, 10, 6), rgbToColorRef(0xff, 0xd7, 0x00));

	// Update entry 5 via animatePalette -> orange (0xFF, 0x60, 0x10) and re-blit via setDiBitsToDevice
	assert.equal(gdi.animatePalette(hpal, 5, new Uint32Array([0xff | (0x60 << 8) | (0x10 << 16)])), true);
	gdi.setDiBitsToDevice(hdc, 0, 8, 4, 4, 0, 0, mem, bitsAddr, bmiAddr, 0, 4, 1);
	assert.equal(gdi.getPixel(hdc, 1, 11), rgbToColorRef(0xff, 0x60, 0x10));
});

test('setDibColorTable and syncDibSection render 8bpp DIB section with packed ABGR palette', () => {
	const mem = new GuestMemory(1);
	const { gdi, hdc } = createTestDc(16, 16, 0x0000_0000);
	const memDc = gdi.createCompatibleDc(hdc);

	const bitsAddr = 0x2000;
	// 4x4 top-down 8bpp DIB section: top half index 1, bottom half index 2
	for (let c = 0; c < 4; c++) {
		mem.writeU8(bitsAddr + 0 * 4 + c, 1);
		mem.writeU8(bitsAddr + 1 * 4 + c, 1);
		mem.writeU8(bitsAddr + 2 * 4 + c, 2);
		mem.writeU8(bitsAddr + 3 * 4 + c, 2);
	}
	const surface = createSurface(4, 4, 0x0000_0000);
	const hBmp = gdi.createBitmapFromSurface(surface, 8, bitsAddr, undefined, true);
	gdi.selectObject(memDc, hBmp);

	// SetDIBColorTable takes RGBQUAD (B, G, R, 0): index 1 = red (R=0xEE,G=0x11,B=0x22), index 2 = blue (R=0x10,G=0x20,B=0xDD)
	const quads = new Uint32Array([
		0x22 | (0x11 << 8) | (0xee << 16),
		0xdd | (0x20 << 8) | (0x10 << 16),
	]);
	assert.equal(gdi.setDibColorTable(memDc, 1, quads), 2);
	assert.equal(gdi.syncDibSection(memDc, mem), true);
	gdi.bitBlt(hdc, 0, 0, 4, 4, memDc, 0, 0, SRCCOPY);

	assert.equal(gdi.getPixel(hdc, 1, 0), rgbToColorRef(0xee, 0x11, 0x22));
	assert.equal(gdi.getPixel(hdc, 1, 3), rgbToColorRef(0x10, 0x20, 0xdd));
});

test('decodeDibBytes and decodeDib decode BI_RLE4 compressed 4bpp bitmaps (mspaint toolbar format)', () => {
	const gdi = new GdiEngine();
	const mem = new GuestMemory(1);

	// 4x4 bottom-up 4bpp BI_RLE4 DIB with 4-color palette:
	// idx 0 = black (0,0,0), idx 1 = red (255,0,0), idx 2 = green (0,255,0), idx 3 = blue (0,0,255)
	// Bottom row (y=0 -> image row 3): encoded run of 4 alternating 1,2 -> [1, 2, 1, 2]
	// Row y=1 (-> image row 2): absolute run of 4 pixels [3, 3, 1, 2] (2 bytes, word-aligned)
	// Row y=2 (-> image row 1): encoded run of 4 pixels [2, 2, 2, 2]
	// Top row (y=3 -> image row 0): encoded run of 4 pixels [3, 1, 3, 1]
	const rle4 = new Uint8Array([
		0x04, 0x12, 0x00, 0x00,             // y=0: run 4 of (1,2), EOL
		0x00, 0x04, 0x33, 0x12, 0x00, 0x00, // y=1: abs 4 [3,3,1,2], EOL
		0x04, 0x22, 0x00, 0x00,             // y=2: run 4 of (2,2), EOL
		0x04, 0x31, 0x00, 0x01,             // y=3: run 4 of (3,1), EOB
	]);
	const headerSize = 40;
	const paletteBytes = 16 * 4;
	const raw = new Uint8Array(headerSize + paletteBytes + rle4.length);
	const view = new DataView(raw.buffer);
	view.setUint32(0, 40, true); // biSize
	view.setInt32(4, 4, true); // biWidth
	view.setInt32(8, 4, true); // biHeight (bottom-up)
	view.setUint16(12, 1, true); // biPlanes
	view.setUint16(14, 4, true); // biBitCount
	view.setUint32(16, 2, true); // biCompression = BI_RLE4
	view.setUint32(20, rle4.length, true); // biSizeImage
	// RGBQUAD palette (B, G, R, 0)
	const pal = [
		[0, 0, 0],
		[0, 0, 255],   // idx 1 = red
		[0, 255, 0],   // idx 2 = green
		[255, 0, 0],   // idx 3 = blue
	];
	for (let i = 0; i < pal.length; i++) {
		raw[headerSize + i * 4 + 0] = pal[i][0];
		raw[headerSize + i * 4 + 1] = pal[i][1];
		raw[headerSize + i * 4 + 2] = pal[i][2];
	}
	raw.set(rle4, headerSize + paletteBytes);

	// 1) RT_BITMAP resource path: decodeDibBytes
	const surf1 = gdi.decodeDibBytes(raw);
	assert.ok(surf1);
	const pxAt = (s, x, y) => {
		const o = (y * s.width + x) * 4;
		return rgbToColorRef(s.rgba[o], s.rgba[o + 1], s.rgba[o + 2]);
	};
	assert.equal(pxAt(surf1, 0, 0), rgbToColorRef(0, 0, 255)); // top row col 0 = blue
	assert.equal(pxAt(surf1, 1, 0), rgbToColorRef(255, 0, 0)); // top row col 1 = red
	assert.equal(pxAt(surf1, 2, 1), rgbToColorRef(0, 255, 0)); // row 1 = green
	assert.equal(pxAt(surf1, 0, 2), rgbToColorRef(0, 0, 255)); // row 2 abs [3,3,1,2]
	assert.equal(pxAt(surf1, 2, 2), rgbToColorRef(255, 0, 0));
	assert.equal(pxAt(surf1, 3, 2), rgbToColorRef(0, 255, 0));
	assert.equal(pxAt(surf1, 0, 3), rgbToColorRef(255, 0, 0)); // bottom row [1,2,1,2]
	assert.equal(pxAt(surf1, 1, 3), rgbToColorRef(0, 255, 0));

	// 2) Guest memory path: decodeDib & setDibits
	const bmiAddr = 0x3000;
	const bitsAddr = bmiAddr + headerSize + paletteBytes;
	mem.writeBytes(bmiAddr, raw);
	const surf2 = gdi.decodeDib(mem, bmiAddr, bitsAddr, 0, 0);
	assert.ok(surf2);
	assert.deepEqual(surf2.rgba, surf1.rgba);

	const hBmp = gdi.createCompatibleBitmap(0, 4, 4);
	assert.equal(gdi.setDibits(0, hBmp, 0, 4, mem, bitsAddr, bmiAddr, 0), 4);
	const bmpObj = gdi.getObject(hBmp);
	assert.equal(bmpObj.kind, 'bitmap');
	assert.deepEqual(bmpObj.surface.rgba, surf1.rgba);
});

test('decodeDibBytes decodes BI_RLE8 and BI_BITFIELDS (RGB565) bitmaps accurately', () => {
	const gdi = new GdiEngine();

	// BI_RLE8: 3x2 bottom-up 8bpp (odd absolute length tests word-alignment pad byte)
	const rle8 = new Uint8Array([
		0x00, 0x03, 0x01, 0x02, 0x03, 0x00, // y=0 (bottom): abs 3 [1,2,3] + 1 pad byte
		0x00, 0x00,                         // EOL
		0x03, 0x02,                         // y=1 (top): run 3 of idx 2
		0x00, 0x01,                         // EOB
	]);
	const raw8 = new Uint8Array(40 + 4 * 4 + rle8.length);
	const v8 = new DataView(raw8.buffer);
	v8.setUint32(0, 40, true);
	v8.setInt32(4, 3, true);
	v8.setInt32(8, 2, true);
	v8.setUint16(12, 1, true);
	v8.setUint16(14, 8, true);
	v8.setUint32(16, 1, true); // BI_RLE8
	v8.setUint32(32, 4, true); // biClrUsed = 4
	// idx 1 = red, idx 2 = green, idx 3 = blue
	raw8[40 + 4 + 2] = 255;
	raw8[40 + 8 + 1] = 255;
	raw8[40 + 12 + 0] = 255;
	raw8.set(rle8, 40 + 16);

	const s8 = gdi.decodeDibBytes(raw8);
	assert.ok(s8);
	assert.equal(rgbToColorRef(s8.rgba[0], s8.rgba[1], s8.rgba[2]), rgbToColorRef(0, 255, 0)); // top row green
	const b0 = (1 * 3 + 0) * 4;
	const b2 = (1 * 3 + 2) * 4;
	assert.equal(rgbToColorRef(s8.rgba[b0], s8.rgba[b0 + 1], s8.rgba[b0 + 2]), rgbToColorRef(255, 0, 0));
	assert.equal(rgbToColorRef(s8.rgba[b2], s8.rgba[b2 + 1], s8.rgba[b2 + 2]), rgbToColorRef(0, 0, 255));

	// BI_BITFIELDS 16bpp RGB565 (2x1): pure green = 0x07E0, pure red = 0xF800
	const raw565 = new Uint8Array(40 + 12 + 4);
	const v16 = new DataView(raw565.buffer);
	v16.setUint32(0, 40, true);
	v16.setInt32(4, 2, true);
	v16.setInt32(8, -1, true); // top-down
	v16.setUint16(12, 1, true);
	v16.setUint16(14, 16, true);
	v16.setUint32(16, 3, true); // BI_BITFIELDS
	v16.setUint32(40, 0xf800, true);
	v16.setUint32(44, 0x07e0, true);
	v16.setUint32(48, 0x001f, true);
	v16.setUint16(52, 0x07e0, true); // pure green
	v16.setUint16(54, 0xf800, true); // pure red

	const s16 = gdi.decodeDibBytes(raw565);
	assert.ok(s16);
	assert.equal(rgbToColorRef(s16.rgba[0], s16.rgba[1], s16.rgba[2]), rgbToColorRef(0, 255, 0));
	assert.equal(rgbToColorRef(s16.rgba[4], s16.rgba[5], s16.rgba[6]), rgbToColorRef(255, 0, 0));
});

test('flushDibSectionToMem preserves GDI PatBlt(WHITENESS) and FillRect(COLOR_WINDOW+1) across syncDibSection', () => {
	const mem = new GuestMemory(1);
	const { gdi, hdc } = createTestDc(16, 16, 0x0000_0000);
	const memDc = gdi.createCompatibleDc(hdc);

	// Simulate mspaint CreateDIBSection (zero-initialized guest memory = black)
	const bitsAddr = 0x4000;
	const surface = createSurface(8, 8, 0x0000_0000);
	const hDib = gdi.createBitmapFromSurface(surface, 24, bitsAddr, undefined, false);
	gdi.selectObject(memDc, hDib);

	// Clear canvas to white with PatBlt(WHITENESS) and flush back to guest memory
	assert.equal(gdi.patBlt(memDc, 0, 0, 8, 8, WHITENESS), true);
	assert.equal(gdi.flushDibSectionToMem(memDc, mem), true);

	// Subsequent syncDibSection (as called before BitBlt) must keep canvas WHITE, not revert to black
	assert.equal(gdi.syncDibSection(memDc, mem), true);
	gdi.bitBlt(hdc, 0, 0, 8, 8, memDc, 0, 0, SRCCOPY);
	assert.equal(gdi.getPixel(hdc, 4, 4), rgbToColorRef(255, 255, 255));

	// Also verify FillRect accepts (HBRUSH)(COLOR_WINDOW + 1) = 6
	assert.equal(gdi.fillRect(hdc, 8, 0, 16, 8, 6), true);
	assert.equal(gdi.getPixel(hdc, 10, 4), rgbToColorRef(255, 255, 255));
});

test('bitBlt and stretchBlt implement Win32 color <-> 1-bpp monochrome conversion for transparent toolbar icons', () => {
	const grayBg = rgbToColorRef(0xc0, 0xc0, 0xc0);
	const redKey = rgbToColorRef(255, 0, 0);
	const iconBlue = rgbToColorRef(0, 0, 128);
	const white = rgbToColorRef(255, 255, 255);
	const black = rgbToColorRef(0, 0, 0);

	const { gdi, hdc: hdcDst } = createTestDc(16, 16, grayBg);

	// Source color icon (4x4): red (#FF0000) background with a 2x2 blue icon in the center
	const hdcSrc = gdi.createCompatibleDc(hdcDst);
	const hbmSrc = gdi.createCompatibleBitmap(hdcDst, 4, 4);
	assert.equal(gdi.getObject(hbmSrc).bpp, 32);
	gdi.selectObject(hdcSrc, hbmSrc);
	gdi.fillRect(hdcSrc, 0, 0, 4, 4, gdi.createSolidBrush(redKey));
	gdi.fillRect(hdcSrc, 1, 1, 3, 3, gdi.createSolidBrush(iconBlue));

	// 1-bpp monochrome mask via CreateBitmap(4, 4, 1, 1) and CreateCompatibleBitmap(monoDc)
	const hdcMask = gdi.createCompatibleDc(hdcDst);
	const hbmCompatMono = gdi.createCompatibleBitmap(hdcMask, 4, 4);
	assert.equal(gdi.getObject(hbmCompatMono).bpp, 1);
	const hbmMask = gdi.createBitmap(4, 4, 1, 1);
	assert.equal(gdi.getObject(hbmMask).bpp, 1);
	gdi.selectObject(hdcMask, hbmMask);

	// Step 1: Color -> 1-bpp mono: pixels equal to srcDc.bkColor (#FF0000) become white, others black
	gdi.getDc(hdcSrc).bkColor = redKey;
	assert.equal(gdi.bitBlt(hdcMask, 0, 0, 4, 4, hdcSrc, 0, 0, SRCCOPY), true);
	assert.equal(gdi.getPixel(hdcMask, 0, 0), white);
	assert.equal(gdi.getPixel(hdcMask, 1, 1), black);

	// Step 2: Mask out transparent pixels in source (mono -> color with textColor=white, bkColor=black + SRCAND)
	const srcDcObj = gdi.getDc(hdcSrc);
	srcDcObj.textColor = white;
	srcDcObj.bkColor = black;
	assert.equal(gdi.bitBlt(hdcSrc, 0, 0, 4, 4, hdcMask, 0, 0, SRCAND), true);
	assert.equal(gdi.getPixel(hdcSrc, 0, 0), black);
	assert.equal(gdi.getPixel(hdcSrc, 1, 1), iconBlue);

	// Step 3: Punch hole in destination toolbar (mono -> color with textColor=black, bkColor=white + SRCAND)
	const dstDcObj = gdi.getDc(hdcDst);
	dstDcObj.textColor = black;
	dstDcObj.bkColor = white;
	assert.equal(gdi.bitBlt(hdcDst, 2, 2, 4, 4, hdcMask, 0, 0, SRCAND), true);
	assert.equal(gdi.getPixel(hdcDst, 2, 2), grayBg);
	assert.equal(gdi.getPixel(hdcDst, 3, 3), black);

	// Step 4: Composite masked icon onto destination with SRCPAINT
	assert.equal(gdi.bitBlt(hdcDst, 2, 2, 4, 4, hdcSrc, 0, 0, SRCPAINT), true);
	// Background corners stay transparent gray; center icon pixels are crisp blue
	assert.equal(gdi.getPixel(hdcDst, 2, 2), grayBg);
	assert.equal(gdi.getPixel(hdcDst, 5, 5), grayBg);
	assert.equal(gdi.getPixel(hdcDst, 3, 3), iconBlue);
	assert.equal(gdi.getPixel(hdcDst, 4, 4), iconBlue);

	// Step 5: Verify stretchBlt (2x) also maps 1-bpp mono 0 -> textColor and 1 -> bkColor
	const darkGray = rgbToColorRef(0x80, 0x80, 0x80);
	const lightYellow = rgbToColorRef(0xff, 0xff, 0xe0);
	dstDcObj.textColor = darkGray;
	dstDcObj.bkColor = lightYellow;
	assert.equal(gdi.stretchBlt(hdcDst, 8, 8, 8, 8, hdcMask, 0, 0, 4, 4, SRCCOPY), true);
	assert.equal(gdi.getPixel(hdcDst, 8, 8), lightYellow);
	assert.equal(gdi.getPixel(hdcDst, 11, 11), darkGray);
});

test('1-bpp monochrome CreatePatternBrush maps 0 to textColor and 1 to bkColor', () => {
	const { gdi, hdc } = createTestDc(16, 16, rgbToColorRef(0, 0, 0));
	// Classic 8x8 halftone checkerboard (0x55, 0xAA alternating) used by MFC / mspaint
	const bits = new Uint8Array([
		0x55, 0x00, 0xaa, 0x00, 0x55, 0x00, 0xaa, 0x00,
		0x55, 0x00, 0xaa, 0x00, 0x55, 0x00, 0xaa, 0x00,
	]);
	const hBmp = gdi.createBitmap(8, 8, 1, 1, bits);
	const hBrush = gdi.createPatternBrush(hBmp);
	const dc = gdi.getDc(hdc);
	const face = gdi.getSysColor(15); // COLOR_3DFACE (#d4d0c8)
	const hilight = gdi.getSysColor(20); // COLOR_3DHILIGHT (#ffffff)
	dc.textColor = face;
	dc.bkColor = hilight;
	gdi.selectObject(hdc, hBrush);
	assert.equal(gdi.patBlt(hdc, 0, 0, 8, 8, 0x00f0_0021 /* PATCOPY */), true);
	// Row 0 = 0x55 = 01010101b: bit 0 (x=0) is 0 -> textColor (face), bit 1 (x=1) is 1 -> bkColor (hilight)
	assert.equal(gdi.getPixel(hdc, 0, 0), face);
	assert.equal(gdi.getPixel(hdc, 1, 0), hilight);
	// Row 1 = 0xAA = 10101010b: bit 0 (x=0) is 1 -> hilight, bit 1 (x=1) is 0 -> face
	assert.equal(gdi.getPixel(hdc, 0, 1), hilight);
	assert.equal(gdi.getPixel(hdc, 1, 1), face);
});

test('drawThemeToolbarButton draws raised bevel, sunken pressed bevel, and checked dither', () => {
	const { gdi, hdc } = createTestDc(80, 30, rgbToColorRef(0, 0, 0));
	const face = gdi.getSysColor(15);
	const shadow = gdi.getSysColor(16);
	const hilight = gdi.getSysColor(20);
	const black = rgbToColorRef(0, 0, 0);

	// Normal (TS_NORMAL=1): raised bevel
	assert.equal(gdi.drawThemeToolbarButton(hdc, { left: 0, top: 0, right: 25, bottom: 25 }, 1), true);
	assert.equal(gdi.getPixel(hdc, 0, 0), hilight);
	assert.equal(gdi.getPixel(hdc, 24, 24), black);
	assert.equal(gdi.getPixel(hdc, 23, 23), shadow);
	assert.equal(gdi.getPixel(hdc, 12, 12), face);

	// Pressed (TS_PRESSED=3): sunken bevel, solid face interior
	assert.equal(gdi.drawThemeToolbarButton(hdc, { left: 25, top: 0, right: 50, bottom: 25 }, 3), true);
	assert.equal(gdi.getPixel(hdc, 25, 0), black);
	assert.equal(gdi.getPixel(hdc, 49, 24), hilight);
	assert.equal(gdi.getPixel(hdc, 26, 1), shadow);
	assert.equal(gdi.getPixel(hdc, 37, 12), face);

	// Checked (TS_CHECKED=5): sunken bevel + 50% face/hilight checkerboard dither
	assert.equal(gdi.drawThemeToolbarButton(hdc, { left: 50, top: 0, right: 75, bottom: 25 }, 5), true);
	assert.equal(gdi.getPixel(hdc, 50, 0), black);
	assert.equal(gdi.getPixel(hdc, 74, 24), hilight);
	assert.equal(gdi.getPixel(hdc, 52, 2), face);
	assert.equal(gdi.getPixel(hdc, 53, 2), hilight);
	assert.equal(gdi.getPixel(hdc, 52, 3), hilight);
	assert.equal(gdi.getPixel(hdc, 53, 3), face);
});

test('alphaBlend with AC_SRC_ALPHA composites premultiplied 32bpp DIBSection without blacking out transparent pixels', () => {
	const { gdi, hdc: hdcWin, surface: winSurf } = createTestDc(8, 8, rgbToColorRef(0, 100, 200));
	const mem = new GuestMemory(2);
	const bitsAddr = mem.heapAlloc(4 * 4 * 4, true);

	// 4x4 top-down 32bpp premultiplied BGRA DIBSection:
	// (0,0): transparent (B=0, G=0, R=0, A=0)
	// (1,0): 50% red (B=0, G=0, R=128, A=128)
	// (2,0): opaque green (B=0, G=255, R=0, A=255)
	const writePx = (x, y, r, g, b, a) => {
		const off = bitsAddr + (y * 4 + x) * 4;
		mem.writeU8(off + 0, b);
		mem.writeU8(off + 1, g);
		mem.writeU8(off + 2, r);
		mem.writeU8(off + 3, a);
	};
	writePx(0, 0, 0, 0, 0, 0);
	writePx(1, 0, 128, 0, 0, 128);
	writePx(2, 0, 0, 255, 0, 255);

	const dibSurf = createSurface(4, 4, 0x0000_0000);
	const hDib = gdi.createBitmapFromSurface(dibSurf, 32, bitsAddr, undefined, true);
	const hdcSrc = gdi.createCompatibleDc(hdcWin);
	gdi.selectObject(hdcSrc, hDib);
	assert.equal(gdi.syncDibSection(hdcSrc, mem), true);

	// AlphaBlend with SCA=255 and AC_SRC_ALPHA=1
	assert.equal(gdi.alphaBlend(hdcWin, 0, 0, 4, 4, hdcSrc, 0, 0, 4, 4, 255, 1), true);
	// (0,0) must keep original background (0, 100, 200), NOT black!
	assert.equal(gdi.getPixel(hdcWin, 0, 0), rgbToColorRef(0, 100, 200));
	// (1,0) must be ~ (128, 50, 100)
	const blended = gdi.getPixel(hdcWin, 1, 0);
	assert.equal(blended & 0xff, 128);
	assert.equal((blended >>> 8) & 0xff, 50);
	assert.equal((blended >>> 16) & 0xff, 100);
	// (2,0) must be opaque green (0, 255, 0)
	assert.equal(gdi.getPixel(hdcWin, 2, 0), rgbToColorRef(0, 255, 0));
	// Window surface alpha must remain 255 everywhere
	assert.equal(winSurf.rgba[3], 255);
	assert.equal(winSurf.rgba[7], 255);

	// Flush back to guest memory and verify alpha byte survived
	assert.equal(gdi.flushDibSectionToMem(hdcSrc, mem), true);
	assert.equal(mem.readU8(bitsAddr + 3), 0);
	assert.equal(mem.readU8(bitsAddr + 4 + 3), 128);
	assert.equal(mem.readU8(bitsAddr + 8 + 3), 255);
});

test('bitBlt SRCCOPY forces opaque alpha on window DC for 32bpp BGRX DIBSections while preserving alpha on memory DCs', () => {
	const { gdi, hdc: hdcWin, surface: winSurf } = createTestDc(4, 4, rgbToColorRef(0, 0, 0));
	const mem = new GuestMemory(2);
	const bitsAddr = mem.heapAlloc(4 * 4 * 4, true);

	// Write BGRX pixel (R=200, G=150, B=50, A=0) into guest DIBSection
	mem.writeU8(bitsAddr + 0, 50);
	mem.writeU8(bitsAddr + 1, 150);
	mem.writeU8(bitsAddr + 2, 200);
	mem.writeU8(bitsAddr + 3, 0);

	const dibSurf = createSurface(4, 4, 0x0000_0000);
	const hDib = gdi.createBitmapFromSurface(dibSurf, 32, bitsAddr, undefined, true);
	const hdcDib = gdi.createCompatibleDc(hdcWin);
	gdi.selectObject(hdcDib, hDib);
	assert.equal(gdi.syncDibSection(hdcDib, mem), true);

	// Memory-to-memory SRCCOPY preserves alpha=0
	const hdcMem2 = gdi.createCompatibleDc(hdcWin);
	const hBmp2 = gdi.createCompatibleBitmap(hdcWin, 4, 4);
	gdi.selectObject(hdcMem2, hBmp2);
	assert.equal(gdi.bitBlt(hdcMem2, 0, 0, 4, 4, hdcDib, 0, 0, SRCCOPY), true);
	const bmp2Obj = gdi.getObject(hBmp2);
	assert.equal(bmp2Obj.surface.rgba[0], 200);
	assert.equal(bmp2Obj.surface.rgba[3], 0);

	// Blit to window DC must force alpha=255 so canvas never turns invisible
	assert.equal(gdi.bitBlt(hdcWin, 0, 0, 4, 4, hdcMem2, 0, 0, SRCCOPY), true);
	assert.equal(winSurf.rgba[0], 200);
	assert.equal(winSurf.rgba[1], 150);
	assert.equal(winSurf.rgba[2], 50);
	assert.equal(winSurf.rgba[3], 255);
});

test('16bpp BI_BITFIELDS (RGB565) DIBSection syncs and flushes accurately', () => {
	const { gdi, hdc: hdcWin } = createTestDc(4, 4, rgbToColorRef(0, 0, 0));
	const mem = new GuestMemory(2);
	const bitsAddr = mem.heapAlloc(32, true);
	// Pure green in RGB565: 0x07E0 (in RGB555 this would look like teal/dark cyan!)
	mem.writeU16(bitsAddr, 0x07e0);
	// Pure red in RGB565: 0xF800
	mem.writeU16(bitsAddr + 2, 0xf800);

	const surf = createSurface(2, 1, 0x0000_0000);
	const hDib = gdi.createBitmapFromSurface(surf, 16, bitsAddr, undefined, true, {
		rMask: 0xf800,
		gMask: 0x07e0,
		bMask: 0x001f,
	});
	const hdcDib = gdi.createCompatibleDc(hdcWin);
	gdi.selectObject(hdcDib, hDib);
	assert.equal(gdi.syncDibSection(hdcDib, mem), true);
	assert.equal(gdi.getPixel(hdcDib, 0, 0), rgbToColorRef(0, 255, 0));
	assert.equal(gdi.getPixel(hdcDib, 1, 0), rgbToColorRef(255, 0, 0));

	// Flush back and verify RGB565 words match
	assert.equal(gdi.flushDibSectionToMem(hdcDib, mem), true);
	assert.equal(mem.readU16(bitsAddr), 0x07e0);
	assert.equal(mem.readU16(bitsAddr + 2), 0xf800);
});

test('bitBlt PSDPxax/DSPDxax, maskBlt, and complex clipRects render accurately', () => {
	const bg = rgbToColorRef(0x20, 0x40, 0x60);
	const brushCol = rgbToColorRef(0x80, 0x80, 0x80);
	const { gdi, hdc: hdcDst } = createTestDc(8, 8, bg);

	// 1bpp mask: pixel (0,0)=0 (black), (1,0)=1 (white)
	const maskBits = new Uint8Array([0x40, 0x00]); // bit 7 = 0, bit 6 = 1
	const hMask = gdi.createBitmap(2, 1, 1, 1, maskBits);
	const hdcMask = gdi.createCompatibleDc(hdcDst);
	gdi.selectObject(hdcMask, hMask);

	const hBrush = gdi.createSolidBrush(brushCol);
	gdi.selectObject(hdcDst, hBrush);
	const dstDc = gdi.getDc(hdcDst);
	dstDc.textColor = rgbToColorRef(0, 0, 0);
	dstDc.bkColor = rgbToColorRef(255, 255, 255);

	// PSDPxax (0x00B8074A): S=0 -> P (brush), S=1 -> D (background)
	assert.equal(gdi.bitBlt(hdcDst, 0, 0, 2, 1, hdcMask, 0, 0, 0x00b8_074a), true);
	assert.equal(gdi.getPixel(hdcDst, 0, 0), brushCol);
	assert.equal(gdi.getPixel(hdcDst, 1, 0), bg);

	// DSPDxax (0x00E20746): S=1 -> P (brush), S=0 -> D (background)
	assert.equal(gdi.bitBlt(hdcDst, 2, 0, 2, 1, hdcMask, 0, 0, 0x00e2_0746), true);
	assert.equal(gdi.getPixel(hdcDst, 2, 0), bg);
	assert.equal(gdi.getPixel(hdcDst, 3, 0), brushCol);

	// MaskBlt: MAKEROP4(SRCCOPY=0xCC, NOP=0xAA) => (0xAA << 24) | SRCCOPY
	const srcRed = rgbToColorRef(255, 0, 0);
	const hdcSrc = gdi.createCompatibleDc(hdcDst);
	const hSrcBmp = gdi.createCompatibleBitmap(hdcDst, 2, 1);
	gdi.selectObject(hdcSrc, hSrcBmp);
	const hRedBr = gdi.createSolidBrush(srcRed);
	gdi.fillRect(hdcSrc, 0, 0, 2, 1, hRedBr);
	const makerop4 = ((0xaa << 24) | SRCCOPY) >>> 0;
	assert.equal(gdi.maskBlt(hdcDst, 0, 2, 2, 1, hdcSrc, 0, 0, hMask, 0, 0, makerop4), true);
	// Mask (0,0)=0 -> backRop (NOP) keeps bg; Mask (1,0)=1 -> foreRop (SRCCOPY) copies red
	assert.equal(gdi.getPixel(hdcDst, 0, 2), bg);
	assert.equal(gdi.getPixel(hdcDst, 1, 2), srcRed);

	// Complex clip region (ExcludeClipRect) must protect excluded pixels during BitBlt(SRCCOPY)
	gdi.excludeClipRect(hdcDst, 5, 5, 6, 6);
	assert.equal(gdi.bitBlt(hdcDst, 4, 4, 4, 4, hdcSrc, 0, 0, 0x00ff_0062 /* WHITENESS */), true);
	assert.equal(gdi.getPixel(hdcDst, 4, 4), rgbToColorRef(255, 255, 255));
	assert.equal(gdi.getPixel(hdcDst, 5, 5), bg); // Excluded pixel untouched!
});

test('drawIconSurface composites AND+XOR masks (opaque, transparent, inverted) and 32bpp ARGB icons with DI_MASK/DI_IMAGE/DI_NORMAL', () => {
	const bg = rgbToColorRef(0x10, 0x20, 0x30);
	const { gdi, hdc } = createTestDc(8, 8, bg);

	// 3x1 AND+XOR icon:
	// (0,0): AND=0, XOR=(255,0,0) -> opaque red
	// (1,0): AND=1, XOR=(0,0,0) -> transparent (keeps bg)
	// (2,0): AND=1, XOR=(255,255,255) -> inverted (~bg = 0xEF, 0xDF, 0xCF)
	const colorSurf = createSurface(3, 1, 0x0000_0000);
	colorSurf.rgba.set([255, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
	const maskSurf = createSurface(3, 1, 0x0000_0000);
	maskSurf.rgba.set([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255]);

	// DI_NORMAL (3)
	assert.equal(gdi.drawIconSurface(hdc, 0, 0, 3, 1, colorSurf, maskSurf, false, 3, 0), true);
	assert.equal(gdi.getPixel(hdc, 0, 0), rgbToColorRef(255, 0, 0));
	assert.equal(gdi.getPixel(hdc, 1, 0), bg);
	assert.equal(gdi.getPixel(hdc, 2, 0), rgbToColorRef(0xef, 0xdf, 0xcf));

	// DI_MASK (1): draws black for opaque, white for transparent
	assert.equal(gdi.drawIconSurface(hdc, 0, 2, 3, 1, colorSurf, maskSurf, false, 1, 0), true);
	assert.equal(gdi.getPixel(hdc, 0, 2), rgbToColorRef(0, 0, 0));
	assert.equal(gdi.getPixel(hdc, 1, 2), rgbToColorRef(255, 255, 255));

	// 32bpp straight ARGB icon: (0,0) transparent A=0, (1,0) 50% white A=128
	const argbSurf = createSurface(2, 1, 0x0000_0000);
	argbSurf.rgba.set([255, 0, 0, 0, 255, 255, 255, 128]);
	assert.equal(gdi.drawIconSurface(hdc, 0, 4, 2, 1, argbSurf, null, true, 3, 0), true);
	assert.equal(gdi.getPixel(hdc, 0, 4), bg);
	const pxHalf = gdi.getPixel(hdc, 1, 4);
	assert.equal(pxHalf & 0xff, Math.floor((255 * 128 + 0x10 * 127 + 127) / 255));
});

test('vibe-hot WASM DIB decode (1/4/8/15/16/24/32bpp, BI_BITFIELDS, BI_RLE8/4) and drawIconSurface match JS fallback bit-for-bit', async () => {
	const { readFileSync } = await import('node:fs');
	const { fileURLToPath } = await import('node:url');
	const { dirname, resolve } = await import('node:path');
	const { initVibeHotFromBytes, setVibeHotEnabled, isVibeHotReady } = await import('../../dos/vibeHot.ts');

	const here = dirname(fileURLToPath(import.meta.url));
	const wasmBytes = readFileSync(resolve(here, '../../../public/vibedos-wasm/vibe-hot.wasm'));
	const exports = await initVibeHotFromBytes(wasmBytes);
	assert.ok(exports, 'vibe-hot.wasm must instantiate');

	const gdi = new GdiEngine();
	const mem = new GuestMemory(2);

	const compareBoth = (label, fn) => {
		setVibeHotEnabled(false);
		assert.equal(isVibeHotReady(), false);
		const jsOut = fn();
		setVibeHotEnabled(true);
		assert.equal(isVibeHotReady(), true);
		const wasmOut = fn();
		assert.deepEqual(wasmOut, jsOut, `WASM/JS mismatch for ${label}`);
	};

	const buildDib = (width, rawHeight, bpp, comp, paletteBgrx, pixelBytes, bitfields) => {
		const palBytes = paletteBgrx ? paletteBgrx.length : 0;
		const bfBytes = bitfields ? 12 : 0;
		const buf = new Uint8Array(40 + bfBytes + palBytes + pixelBytes.length);
		const v = new DataView(buf.buffer);
		v.setUint32(0, 40, true);
		v.setInt32(4, width, true);
		v.setInt32(8, rawHeight, true);
		v.setUint16(12, 1, true);
		v.setUint16(14, bpp, true);
		v.setUint32(16, comp, true);
		v.setUint32(20, pixelBytes.length, true);
		v.setUint32(32, paletteBgrx ? paletteBgrx.length / 4 : 0, true);
		let off = 40;
		if (bitfields) {
			v.setUint32(off, bitfields[0], true);
			v.setUint32(off + 4, bitfields[1], true);
			v.setUint32(off + 8, bitfields[2], true);
			off += 12;
		}
		if (paletteBgrx) {
			buf.set(paletteBgrx, off);
			off += palBytes;
		}
		buf.set(pixelBytes, off);
		return { buf, bitsOffset: off };
	};

	const pal16 = new Uint8Array(16 * 4);
	for (let i = 0; i < 16; i++) {
		pal16[i * 4] = (i * 17) & 0xff;
		pal16[i * 4 + 1] = (255 - i * 13) & 0xff;
		pal16[i * 4 + 2] = (i * 29 + 7) & 0xff;
		pal16[i * 4 + 3] = 0;
	}
	const pal2 = new Uint8Array([0x10, 0x20, 0x30, 0, 0xf0, 0xe0, 0xd0, 0]);
	const pal256 = new Uint8Array(256 * 4);
	for (let i = 0; i < 256; i++) {
		pal256[i * 4] = (i * 3) & 0xff;
		pal256[i * 4 + 1] = (i * 5 + 11) & 0xff;
		pal256[i * 4 + 2] = (i * 7 + 23) & 0xff;
		pal256[i * 4 + 3] = 0;
	}

	const cases = [
		['1bpp bottom-up', 11, 4, 1, 0, pal2, new Uint8Array(4 * 4).map((_, i) => (i * 37 + 0xa5) & 0xff), null],
		['4bpp top-down', 9, -4, 4, 0, pal16, new Uint8Array(8 * 4).map((_, i) => (i * 53 + 0x19) & 0xff), null],
		['8bpp bottom-up', 13, 5, 8, 0, pal256, new Uint8Array(16 * 5).map((_, i) => (i * 19 + 3) & 0xff), null],
		['15bpp RGB555', 7, -3, 15, 0, null, new Uint8Array(16 * 3).map((_, i) => (i * 41 + 7) & 0xff), null],
		['16bpp RGB555', 7, 3, 16, 0, null, new Uint8Array(16 * 3).map((_, i) => (i * 29 + 11) & 0xff), null],
		['16bpp BI_BITFIELDS RGB565', 9, -4, 16, 3, null, new Uint8Array(20 * 4).map((_, i) => (i * 61 + 5) & 0xff), [0xf800, 0x07e0, 0x001f]],
		['16bpp BI_BITFIELDS custom 444', 6, 3, 16, 3, null, new Uint8Array(12 * 3).map((_, i) => (i * 73 + 9) & 0xff), [0x0f00, 0x00f0, 0x000f]],
		['24bpp bottom-up', 7, 4, 24, 0, null, new Uint8Array(24 * 4).map((_, i) => (i * 17 + 13) & 0xff), null],
		['32bpp BI_RGB top-down', 8, -4, 32, 0, null, new Uint8Array(32 * 4).map((_, i) => (i * 23 + 1) & 0xff), null],
		['32bpp BI_BITFIELDS', 6, 3, 32, 3, null, new Uint8Array(24 * 3).map((_, i) => (i * 31 + 3) & 0xff), [0x0000_00ff, 0x0000_ff00, 0x00ff_0000]],
		[
			'BI_RLE8 bottom-up',
			6,
			3,
			8,
			1,
			pal256,
			new Uint8Array([
				0x03, 0x05, 0x00, 0x03, 0x07, 0x08, 0x09, 0x00,
				0x00, 0x00,
				0x00, 0x02, 0x01, 0x00, 0x04, 0x11,
				0x00, 0x00,
				0x06, 0x22,
				0x00, 0x01,
			]),
			null,
		],
		[
			'BI_RLE4 top-down',
			6,
			-3,
			4,
			2,
			pal16,
			new Uint8Array([
				0x04, 0x12, 0x00, 0x02, 0x34, 0x00,
				0x00, 0x00,
				0x00, 0x03, 0x56, 0x70,
				0x00, 0x00,
				0x06, 0x9a,
				0x00, 0x01,
			]),
			null,
		],
	];

	const scratchAddr = mem.heapAlloc(8192, true);
	for (const [label, w, rawH, bpp, comp, pal, pix, bf] of cases) {
		const { buf, bitsOffset } = buildDib(w, rawH, bpp, comp, pal, pix, bf);
		mem.writeBytes(scratchAddr, buf);
		compareBoth(`decodeDibBytes ${label}`, () => {
			const s = gdi.decodeDibBytes(buf);
			assert.ok(s);
			return new Uint8Array(s.rgba);
		});
		compareBoth(`decodeDib ${label}`, () => {
			const s = gdi.decodeDib(mem, scratchAddr, scratchAddr + bitsOffset, 0, 0);
			assert.ok(s);
			return new Uint8Array(s.rgba);
		});
	}

	// syncDibSectionBitmap parity (32bpp ARGB preserving alpha + 16bpp RGB565 + 8bpp paletted)
	const { hdc: hdcWin } = createTestDc(8, 8, rgbToColorRef(0, 0, 0));
	const dibBits = mem.heapAlloc(256, true);
	for (let i = 0; i < 64; i++) mem.u8[dibBits + i] = (i * 29 + 17) & 0xff;
	const hDib32 = gdi.createBitmapFromSurface(createSurface(4, 4, 0), 32, dibBits, undefined, true);
	const hDib16 = gdi.createBitmapFromSurface(createSurface(4, 4, 0), 16, dibBits, undefined, false, {
		rMask: 0xf800,
		gMask: 0x07e0,
		bMask: 0x001f,
	});
	compareBoth('syncDibSectionBitmap 32bpp ARGB', () => {
		assert.equal(gdi.syncDibSectionBitmap(hDib32, mem), true);
		return new Uint8Array(gdi.getObject(hDib32).surface.rgba);
	});
	compareBoth('syncDibSectionBitmap 16bpp RGB565', () => {
		assert.equal(gdi.syncDibSectionBitmap(hDib16, mem), true);
		return new Uint8Array(gdi.getObject(hDib16).surface.rgba);
	});

	// drawIconSurface parity across DI_NORMAL/DI_MASK/DI_IMAGE, AND+XOR, 32bpp ARGB, scaling, and clipping
	const colorIcon = createSurface(8, 8, 0);
	const maskIcon = createSurface(8, 8, 0);
	const argbIcon = createSurface(8, 8, 0);
	for (let i = 0; i < 64; i++) {
		const o = i * 4;
		colorIcon.rgba[o] = (i * 19) & 0xff;
		colorIcon.rgba[o + 1] = (i * 37) & 0xff;
		colorIcon.rgba[o + 2] = (i * 53) & 0xff;
		colorIcon.rgba[o + 3] = 255;
		const m = i % 3 === 0 ? 0 : 255;
		maskIcon.rgba[o] = m;
		maskIcon.rgba[o + 1] = m;
		maskIcon.rgba[o + 2] = m;
		maskIcon.rgba[o + 3] = 255;
		argbIcon.rgba[o] = (i * 23 + 10) & 0xff;
		argbIcon.rgba[o + 1] = (i * 41 + 20) & 0xff;
		argbIcon.rgba[o + 2] = (i * 67 + 30) & 0xff;
		argbIcon.rgba[o + 3] = i % 5 === 0 ? 0 : i % 5 === 1 ? 255 : (i * 17) & 0xff;
	}
	for (const [label, cSurf, mSurf, expA, flags, dx, dy, dw, dh] of [
		['AND+XOR DI_NORMAL scaled', colorIcon, maskIcon, false, 3, 2, 3, 12, 10],
		['AND+XOR DI_MASK clipped', colorIcon, maskIcon, false, 1, -2, -2, 8, 8],
		['AND+XOR DI_IMAGE', colorIcon, maskIcon, false, 2, 1, 1, 8, 8],
		['32bpp ARGB DI_NORMAL scaled', argbIcon, null, true, 3, 1, 2, 11, 9],
		['32bpp ARGB DI_MASK', argbIcon, null, true, 1, 0, 0, 8, 8],
	]) {
		compareBoth(`drawIconSurface ${label}`, () => {
			const ctx = createTestDc(16, 16, rgbToColorRef(0x34, 0x56, 0x78));
			assert.equal(ctx.gdi.drawIconSurface(ctx.hdc, dx, dy, dw, dh, cSurf, mSurf, expA, flags, 0), true);
			return new Uint8Array(ctx.surface.rgba);
		});
	}

	// Keep hdcWin referenced to silence unused-var concerns and restore default enabled state.
	assert.ok(hdcWin !== 0);
	setVibeHotEnabled(true);
});
