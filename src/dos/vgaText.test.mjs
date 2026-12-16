import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { DosMemory } = await import('./memory.ts');
const { VgaController } = await import('./vga.ts');

function getPixel(frame, x, y) {
	const off = (y * frame.width + x) * 4;
	return [frame.rgba[off], frame.rgba[off + 1], frame.rgba[off + 2], frame.rgba[off + 3]];
}

function writeCell(mem, col, row, cols, ch, attr) {
	const addr = 0xB8000 + (row * cols + col) * 2;
	mem.ram[addr] = ch & 0xFF;
	mem.ram[addr + 1] = attr & 0xFF;
}

test('Mode 3 renders 720x400 (9x16), respects 8-dot clock and 80x50 640x400 (8x8)', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const vga = new VgaController(mem);
	mem.video = vga;

	vga.setMode(0x03);
	const frame9 = vga.renderRgba(undefined, 0);
	assert.equal(frame9.width, 720);
	assert.equal(frame9.height, 400);
	assert.equal(vga.textCols, 80);
	assert.equal(vga.textRows, 25);

	// Switch Sequencer Clocking Mode (3C4h/01h) bit 0 = 1 -> 8-dot width (640x400)
	mem.out8(0x3C4, 0x01);
	mem.out8(0x3C5, 0x01);
	const frame8 = vga.renderRgba(undefined, 0);
	assert.equal(frame8.width, 640);
	assert.equal(frame8.height, 400);

	// Restore 9-dot clock, then switch CRTC Max Scan Line (3D4h/09h) to 8x8 -> 80x50 (640x400)
	mem.out8(0x3C4, 0x01);
	mem.out8(0x3C5, 0x00);
	mem.out8(0x3D4, 0x09);
	mem.out8(0x3D5, 0x47);
	const frame50 = vga.renderRgba(undefined, 0);
	assert.equal(frame50.width, 640);
	assert.equal(frame50.height, 400);
	assert.equal(vga.textCols, 80);
	assert.equal(vga.textRows, 50);
});

test('CP437 0xC4 horizontal line has 9th-column continuity (zero gaps) and authentic Windows Setup palette', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const vga = new VgaController(mem);
	mem.video = vga;
	vga.setMode(0x03);

	// Hide cursor so it does not overlap test cells
	mem.out8(0x3D4, 0x0A);
	mem.out8(0x3D5, 0x20);

	// Two adjacent 0xC4 horizontal lines in bright white (15) on Windows Setup blue (1)
	writeCell(mem, 0, 0, 80, 0xC4, 0x1F);
	writeCell(mem, 1, 0, 80, 0xC4, 0x1F);
	// Bottom bar cell: black (0) on light gray (7)
	writeCell(mem, 0, 24, 80, 0x20, 0x70);

	const frame = vga.renderRgba(undefined, 0);
	assert.equal(frame.width, 720);
	assert.equal(frame.height, 400);

	// Verify authentic Windows Setup blue (#0000AA) background on scanline 0
	assert.deepEqual(getPixel(frame, 0, 0), [0x00, 0x00, 0xAA, 0xFF]);
	// Verify authentic Windows Setup light gray (#AAAAAA) bottom bar
	assert.deepEqual(getPixel(frame, 0, 24 * 16), [0xAA, 0xAA, 0xAA, 0xFF]);

	// Verify all 18 pixels across the two adjacent 0xC4 cells on scanline 7 are bright white (#FFFFFF)
	for (let x = 0; x < 18; x++) {
		assert.deepEqual(
			getPixel(frame, x, 7),
			[0xFF, 0xFF, 0xFF, 0xFF],
			`Expected zero hairline gap at x=${x} for 0xC4 with LGE enabled`,
		);
	}

	// Disable Attribute Mode Control bit 2 (LGE = 0): 9th column (x=8) must revert to blue background
	mem.in8(0x3DA);
	mem.out8(0x3C0, 0x30); // index 0x10 with PAS bit set
	mem.out8(0x3C0, 0x08); // LGE bit 2 cleared
	const frameNoLge = vga.renderRgba(undefined, 0);
	assert.deepEqual(getPixel(frameNoLge, 7, 7), [0xFF, 0xFF, 0xFF, 0xFF]);
	assert.deepEqual(getPixel(frameNoLge, 8, 7), [0x00, 0x00, 0xAA, 0xFF]);
});

test('Dirty-cell diffing skips unchanged VRAM and redraws only modified cells', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const vga = new VgaController(mem);
	mem.video = vga;
	vga.setMode(0x03);

	const target = new Uint8ClampedArray(720 * 400 * 4);
	vga.renderRgba(target, 0);
	assert.equal(vga.lastTextRedrawnCells, 2000);

	// Unchanged VRAM within same blink phase -> 0 cells redrawn
	vga.renderRgba(target, 100);
	assert.equal(vga.lastTextRedrawnCells, 0);

	// Modify a single cell -> only 1 cell redrawn
	writeCell(mem, 10, 5, 80, 0x41, 0x1E); // 'A', yellow on blue
	const frame = vga.renderRgba(target, 200);
	assert.equal(vga.lastTextRedrawnCells, 1);
	assert.equal(vga.lastTextDirtyY0, 5 * 16);
	assert.equal(vga.lastTextDirtyY1, 6 * 16);
	assert.deepEqual(getPixel(frame, 10 * 9, 5 * 16), [0x00, 0x00, 0xAA, 0xFF]);
});

test('Hardware CRTC cursor renders accurately and toggles at ~533 ms blink cadence', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const vga = new VgaController(mem);
	mem.video = vga;
	vga.setMode(0x03);

	// Place space with white-on-blue at (col=5, row=2), cell index = 165
	const cellIdx = 2 * 80 + 5;
	writeCell(mem, 5, 2, 80, 0x20, 0x1F);
	mem.out8(0x3D4, 0x0A);
	mem.out8(0x3D5, 0x0D); // start scanline 13, visible
	mem.out8(0x3D4, 0x0B);
	mem.out8(0x3D5, 0x0E); // end scanline 14
	mem.out8(0x3D4, 0x0E);
	mem.out8(0x3D5, (cellIdx >> 8) & 0xFF);
	mem.out8(0x3D4, 0x0F);
	mem.out8(0x3D5, cellIdx & 0xFF);

	const target = new Uint8ClampedArray(720 * 400 * 4);
	const pxX = 5 * 9;
	const pxY = 2 * 16;

	// t = 0 ms -> blink ON: scanlines 13..14 lit across all 9 columns
	const fOn = vga.renderRgba(target, 0);
	for (let dx = 0; dx < 9; dx++) {
		assert.deepEqual(getPixel(fOn, pxX + dx, pxY + 13), [0xFF, 0xFF, 0xFF, 0xFF]);
		assert.deepEqual(getPixel(fOn, pxX + dx, pxY + 14), [0xFF, 0xFF, 0xFF, 0xFF]);
	}
	assert.deepEqual(getPixel(fOn, pxX, pxY + 12), [0x00, 0x00, 0xAA, 0xFF]);

	// t = 533 ms -> blink OFF: only 1 cell redrawn, cursor scanlines revert to blue
	const fOff = vga.renderRgba(target, 533);
	assert.equal(vga.lastTextRedrawnCells, 1);
	assert.deepEqual(getPixel(fOff, pxX, pxY + 13), [0x00, 0x00, 0xAA, 0xFF]);
	assert.deepEqual(getPixel(fOff, pxX + 8, pxY + 14), [0x00, 0x00, 0xAA, 0xFF]);

	// t = 1066 ms -> blink ON again: only 1 cell redrawn
	const fOn2 = vga.renderRgba(target, 1066);
	assert.equal(vga.lastTextRedrawnCells, 1);
	assert.deepEqual(getPixel(fOn2, pxX, pxY + 13), [0xFF, 0xFF, 0xFF, 0xFF]);

	// CRTC 0x0A bit 5 disables cursor even during blink ON phase
	mem.out8(0x3D4, 0x0A);
	mem.out8(0x3D5, 0x2D);
	const fHidden = vga.renderRgba(target, 1100);
	assert.equal(vga.lastTextRedrawnCells, 1);
	assert.deepEqual(getPixel(fHidden, pxX, pxY + 13), [0x00, 0x00, 0xAA, 0xFF]);
});

test('Planar mode 0x12: Write Mode 3 applies ALU op and incremental dirty-scanline blit tracks exact rows', () => {
	const mem = new DosMemory({ memoryMb: 2 });
	const vga = new VgaController(mem);
	mem.video = vga;
	vga.setMode(0x12);
	assert.equal(vga.width, 640);
	assert.equal(vga.height, 480);

	// Fill byte 0 with color 15 (white: all 4 planes 0xFF) via Write Mode 0
	mem.out8(0x3C4, 0x02); mem.out8(0x3C5, 0x0F); // Map Mask: all planes
	mem.out8(0x3CE, 0x05); mem.out8(0x3CF, 0x00); // Write Mode 0
	mem.out8(0x3CE, 0x03); mem.out8(0x3CF, 0x00); // ALU = None, Rotate = 0
	mem.out8(0x3CE, 0x01); mem.out8(0x3CF, 0x00); // Enable Set/Reset = 0
	mem.out8(0x3CE, 0x08); mem.out8(0x3CF, 0xFF); // Bit Mask = 0xFF
	vga.writeMem(0xA0000, 0xFF);

	// Latch byte 0 (all planes 0xFF), set ALU=XOR (0x18), switch to Write Mode 3 with Set/Reset=4 (Red)
	// VGA hardware applies ALU between Set/Reset and latches before masking: 0x04 XOR 0x0F = 0x0B on top 4 pixels
	vga.readMem(0xA0000);
	mem.out8(0x3CE, 0x03); mem.out8(0x3CF, 0x18); // ALU = XOR
	mem.out8(0x3CE, 0x00); mem.out8(0x3CF, 0x04); // Set/Reset = 4 (plane 2 only)
	mem.out8(0x3CE, 0x05); mem.out8(0x3CF, 0x03); // Write Mode 3
	vga.writeMem(0xA0000, 0xF0);

	assert.equal(vga.planes[0][0], 0xFF);
	assert.equal(vga.planes[1][0], 0xFF);
	assert.equal(vga.planes[2][0], 0x0F);
	assert.equal(vga.planes[3][0], 0xFF);

	// Reset byte 0 to white (0xFF), re-latch, then use Write Mode 3 with ALU = None (0x00)
	mem.out8(0x3CE, 0x05); mem.out8(0x3CF, 0x00);
	mem.out8(0x3CE, 0x03); mem.out8(0x3CF, 0x00);
	vga.writeMem(0xA0000, 0xFF);
	vga.readMem(0xA0000);
	mem.out8(0x3CE, 0x00); mem.out8(0x3CF, 0x04); // Set/Reset = 4 (Red)
	mem.out8(0x3CE, 0x05); mem.out8(0x3CF, 0x03); // Write Mode 3
	vga.writeMem(0xA0000, 0xF0); // Top 4 pixels -> red (4), bottom 4 pixels -> preserved latch white (15)

	assert.equal(vga.planes[0][0], 0x0F);
	assert.equal(vga.planes[1][0], 0x0F);
	assert.equal(vga.planes[2][0], 0xFF);
	assert.equal(vga.planes[3][0], 0x0F);

	const target = new Uint8ClampedArray(640 * 480 * 4);
	const f0 = vga.renderRgba(target);
	assert.deepEqual(getPixel(f0, 0, 0), [0xAA, 0x00, 0x00, 0xFF]); // Red
	assert.deepEqual(getPixel(f0, 4, 0), [0xFF, 0xFF, 0xFF, 0xFF]); // White

	// Incremental write to scanlines 100..103 only redraws those scanlines
	mem.out8(0x3CE, 0x05); mem.out8(0x3CF, 0x00);
	mem.out8(0x3CE, 0x03); mem.out8(0x3CF, 0x00);
	mem.out8(0x3C4, 0x02); mem.out8(0x3C5, 0x02); // Plane 1 (Green)
	for (let y = 100; y < 104; y++) {
		vga.writeMem(0xA0000 + y * 80, 0xFF);
	}
	const f1 = vga.renderRgba(target);
	assert.equal(vga.lastPlanarDirtyY0, 100);
	assert.equal(vga.lastPlanarDirtyY1, 104);
	assert.deepEqual(getPixel(f1, 0, 100), [0x00, 0xAA, 0x00, 0xFF]);
	assert.deepEqual(getPixel(f1, 0, 0), [0xAA, 0x00, 0x00, 0xFF]); // Earlier pixel untouched
});
