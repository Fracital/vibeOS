import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
});

const { RustGuestPointer } = await import('./vibeRustGuestPointer.ts');
const { isWin16CursorShapeBlanked, planWin16SetCursorTrampoline, Win16GuestCursorState } = await import('./core/guestCursorState.ts');

function writeU16(ram, off, val) {
	ram[off] = val & 0xff;
	ram[off + 1] = (val >>> 8) & 0xff;
}

function writeI16(ram, off, val) {
	writeU16(ram, off, val & 0xffff);
}

function writeU32(ram, off, val) {
	ram[off] = val & 0xff;
	ram[off + 1] = (val >>> 8) & 0xff;
	ram[off + 2] = (val >>> 16) & 0xff;
	ram[off + 3] = (val >>> 24) & 0xff;
}

function createCore(ram, opts = {}) {
	const width = opts.width ?? 640;
	const height = opts.height ?? 480;
	const regs = [
		opts.cr0 ?? 0,
		opts.cr3 ?? 0,
		opts.cr4 ?? 0,
		opts.eip ?? 0,
		opts.ldtrBase ?? 0,
	];
	const events = {
		deltas: [],
		abs: [],
		setPos: [],
		wheels: [],
	};
	const core = {
		ram: () => ram,
		screen: () => ({ width, height }),
		reg: (which) => regs[which] ?? 0,
		halted: () => false,
		wake: () => {},
		mouseDelta: (dx, dy, buttons) => events.deltas.push({ dx, dy, buttons }),
		wheel: (notches, buttons) => {
			events.wheels.push({ notches, buttons });
			return true;
		},
	};
	if (opts.withMouseAbs !== false) {
		core.mouseAbs = (x, y, buttons) => events.abs.push({ x, y, buttons });
	}
	if (opts.withSetPos !== false) {
		core.setPos = (x, y) => events.setPos.push({ x, y });
	}
	return { core, regs, events };
}

function seedWin16User(ram, addr, w, h, x = 100, y = 100) {
	const prefix = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
	for (let i = 0; i < prefix.length; i++) ram[addr - 10 + i] = prefix[i];
	writeI16(ram, addr, x);
	writeI16(ram, addr + 2, y);
	writeI16(ram, addr + 4, x);
	writeI16(ram, addr + 6, y);
	writeI16(ram, addr + 8, 0);
	writeI16(ram, addr + 10, 0);
	writeI16(ram, addr + 12, w);
	writeI16(ram, addr + 14, h);
}

function seedCursorShape(ram, shapePa, { hotX = 1, hotY = 2, w = 16, h = 16, planes = 1, bpp = 1 } = {}) {
	const wb = Math.ceil(w / 8);
	writeU16(ram, shapePa, hotX);
	writeU16(ram, shapePa + 2, hotY);
	writeU16(ram, shapePa + 4, w);
	writeU16(ram, shapePa + 6, h);
	writeU16(ram, shapePa + 8, wb);
	ram[shapePa + 10] = planes;
	ram[shapePa + 11] = bpp;
	const maskLen = wb * h;
	const andAt = shapePa + 12;
	const xorAt = andAt + maskLen;
	// Checkerboard cursor pixels (not blanked)
	ram.fill(0xff, andAt, xorAt);
	ram.fill(0x00, xorAt, xorAt + maskLen);
	ram[andAt] = 0x7f;
	ram[xorAt] = 0x80;
	ram[andAt + wb] = 0x3f;
	ram[xorAt + wb] = 0x40;
	return { andAt, xorAt, maskLen, original: ram.slice(andAt, xorAt + maskLen) };
}

function seedWinNt31Gpsi(ram, addr, w, h, x = 50, y = 60) {
	writeU32(ram, addr - 260, w);
	writeU32(ram, addr - 256, h);
	writeU32(ram, addr - 252, 16); // SM_CXVSCROLL
	writeU32(ram, addr - 248, 16); // SM_CYHSCROLL
	writeU32(ram, addr - 260 + 19 * 4, 1); // SM_MOUSEPRESENT
	writeU32(ram, addr - 260 + 43 * 4, 2); // SM_CMOUSEBUTTONS
	for (let i = 0; i < 21; i++) {
		writeU32(ram, addr - 84 + i * 4, 0x00808080); // valid COLORREF (top byte 0)
	}
	writeU32(ram, addr, x);
	writeU32(ram, addr + 4, y);
}

function seedWinNt4User(ram, addr, w, h, x = 120, y = 90) {
	writeU32(ram, addr - 44, 0x52);
	writeU32(ram, addr - 40, 1000);
	writeU32(ram, addr - 36, 1000);
	writeU32(ram, addr - 32, 500);
	writeU32(ram, addr - 12, 2);
	writeU32(ram, addr - 8, 300000);
	writeU32(ram, addr, x);
	writeU32(ram, addr + 4, y);
	writeU32(ram, addr + 8, 0);
}

function seedWin2kWin32k(ram, addr, w, h, x = 140, y = 110) {
	writeU32(ram, addr - 16, w); // clipR
	writeU32(ram, addr - 12, h); // clipB
	writeU32(ram, addr - 8, 0);  // clipL
	writeU32(ram, addr - 4, 0);  // clipT
	writeU32(ram, addr, x);
	writeU32(ram, addr + 4, y);
	writeU32(ram, addr + 24, 0xe0c08000);
	writeU32(ram, addr + 28, 0xfefcf8f0);
}

function seedWinXpWin32k(ram, addr, w, h, x = 200, y = 150) {
	writeU32(ram, addr - 16, 0);
	writeU32(ram, addr - 12, 0);
	writeU32(ram, addr - 8, 0);
	writeU32(ram, addr - 4, 0);
	writeU32(ram, addr, x);
	writeU32(ram, addr + 4, y);
	writeU32(ram, addr + 8, 1234); // gtimeCursorAsync
	writeU32(ram, addr + 32, 0);
	writeU32(ram, addr + 36, 0);
	writeU32(ram, addr + 40, 0);
	writeU32(ram, addr + 44, 0);
	writeU32(ram, addr + 48, w);
	writeU32(ram, addr + 52, h);
}

test('DOS (dos330/dos60) and touch/HID eras (wince30..80, win7..11) use mouseAbs without emitting duplicate host cursors', () => {
	const ram = new Uint8Array(64 * 1024);
	const { core, events } = createCore(ram, { width: 640, height: 480 });
	const pointer = new RustGuestPointer(core);

	assert.equal(pointer.kernelTarget(), null);
	assert.equal(pointer.cursor(), null);

	pointer.pointer(-50, 9999, 0x09);
	assert.deepEqual(events.abs, [{ x: 0, y: 479, buttons: 0x01 }]);

	// Non-finite coords and wheel notches are safely ignored
	pointer.pointer(Number.NaN, 100, 0);
	pointer.pointer(100, Number.POSITIVE_INFINITY, 0);
	assert.equal(events.abs.length, 1);
	assert.equal(pointer.wheel(Number.NaN), false);
	assert.equal(pointer.wheel(Number.POSITIVE_INFINITY), false);
	assert.equal(events.wheels.length, 0);

	assert.equal(pointer.wheel(3), true);
	assert.deepEqual(events.wheels, [{ notches: 3, buttons: 0x01 }]);
});

test('DOS fallback without mouseAbs homes to corner once and tracks relative deltas', () => {
	const ram = new Uint8Array(64 * 1024);
	const { core, events } = createCore(ram, { width: 320, height: 200, withMouseAbs: false });
	const pointer = new RustGuestPointer(core);

	pointer.pointer(40, 30, 0);
	assert.deepEqual(events.deltas, [
		{ dx: -352, dy: -232, buttons: 0 },
		{ dx: 40, dy: 30, buttons: 0 },
	]);
	pointer.pointer(55, 25, 1);
	assert.deepEqual(events.deltas[2], { dx: 15, dy: -5, buttons: 1 });
});

test('Win16 real mode (win101/win203/win30) decodes CURSORSHAPE, blanks RAM, dedups, and restores on Pointer Lock', () => {
	const ram = new Uint8Array(1024 * 1024);
	const ptCursor = 0x0003437d; // win30 known offset
	const shapeSeg = 0x0800;
	const shapePa = shapeSeg * 16;
	seedWin16User(ram, ptCursor, 640, 480);
	const shape = seedCursorShape(ram, shapePa, { hotX: 3, hotY: 4, w: 16, h: 16, planes: 1, bpp: 1 });
	// WIN16_REAL_MODE_CURSOR_OFFSETS[0] = 13687
	writeU16(ram, ptCursor + 13687, shapeSeg);

	const { core } = createCore(ram, { cr0: 0 });
	const pointer = new RustGuestPointer(core);

	const first = pointer.cursor();
	assert.ok(first && first.type === 'cursorImage');
	assert.equal(first.width, 16);
	assert.equal(first.height, 16);
	assert.equal(first.hotX, 3);
	assert.equal(first.hotY, 4);
	assert.equal(isWin16CursorShapeBlanked(ram, shapePa), true, 'Win16 guest RAM cursor must be blanked');

	// Duplicate poll returns null
	assert.equal(pointer.cursor(), null);

	// Disabling host DOM cursor restores exact original AND/XOR mask bytes
	pointer.setHostDomCursorActive(false);
	assert.equal(isWin16CursorShapeBlanked(ram, shapePa), false);
	assert.deepEqual(ram.slice(shape.andAt, shape.xorAt + shape.maskLen), shape.original);
	assert.equal(pointer.cursor(), null);

	// Re-enabling host DOM cursor re-emits cursorImage and re-blanks RAM
	pointer.setHostDomCursorActive(true);
	const reemitted = pointer.cursor();
	assert.ok(reemitted && reemitted.type === 'cursorImage');
	assert.equal(isWin16CursorShapeBlanked(ram, shapePa), true);
});

test('Win16/Win9x protected mode (win31/win95/win98/winme) respects rustManagesDisplayDrv without double-blanking', () => {
	const ram = new Uint8Array(1024 * 1024);
	const ptCursor = 0x00045737; // win31 known offset
	const ldtrBase = 0x00010000;
	const handle = 0x0014; // LDT selector (bit 2 = 1)
	const shapeBase = 0x00020000;
	seedWin16User(ram, ptCursor, 640, 480);
	writeU16(ram, ptCursor + 63069, handle);
	const descPa = ldtrBase + ((handle | 1) & ~7);
	writeU16(ram, descPa, 0x00ff); // limit = 255
	writeU16(ram, descPa + 2, shapeBase & 0xffff);
	ram[descPa + 4] = (shapeBase >>> 16) & 0xff;
	ram[descPa + 5] = 0x92; // present, data segment
	ram[descPa + 6] = 0x00;
	ram[descPa + 7] = (shapeBase >>> 24) & 0xff;
	seedCursorShape(ram, shapeBase, { hotX: 2, hotY: 1, w: 16, h: 16 });

	const { core } = createCore(ram, { cr0: 1, ldtrBase });
	const pointer = new RustGuestPointer(core);
	pointer.setRustManagesDisplayDrv(true);

	const img = pointer.cursor();
	assert.ok(img && img.type === 'cursorImage');
	assert.equal(isWin16CursorShapeBlanked(ram, shapeBase), false, 'JS must not double-blank when Rust manages DISPLAY.DRV');

	pointer.setHostDomCursorActive(false);
	assert.equal(pointer.cursor(), null);
});

test('NT 3.1 (winnt31-gpsi) suppresses emission when hostDomCursorActive is false and re-emits on re-enable', () => {
	const ram = new Uint8Array(512 * 1024);
	const addr = 0x00020000;
	seedWinNt31Gpsi(ram, addr, 640, 480);
	const { core } = createCore(ram, { width: 640, height: 480 });
	const pointer = new RustGuestPointer(core);

	assert.deepEqual(pointer.cursor(), { type: 'cursorShape', set: 'nt4', name: 'arrow', hidden: false });
	assert.equal(pointer.cursor(), null);

	pointer.setHostDomCursorActive(false);
	assert.equal(pointer.cursor(), null);

	pointer.setHostDomCursorActive(true);
	assert.deepEqual(pointer.cursor(), { type: 'cursorShape', set: 'nt4', name: 'arrow', hidden: false });
});

test('NT 4.0 (winnt4-user) and Windows 2000 (winnt-win32k) resolve era sets and suppress when host DOM cursor is disabled', () => {
	// NT 4.0
	{
		const ram = new Uint8Array(512 * 1024);
		seedWinNt4User(ram, 0x00020000, 640, 480);
		const { core } = createCore(ram);
		const pointer = new RustGuestPointer(core);

		assert.deepEqual(pointer.cursor(), { type: 'cursorShape', set: 'nt4', name: null, hidden: false });
		assert.equal(pointer.cursor(), null);

		pointer.setHostDomCursorActive(false);
		assert.equal(pointer.cursor(), null);
		pointer.setHostDomCursorActive(true);
		assert.deepEqual(pointer.cursor(), { type: 'cursorShape', set: 'nt4', name: null, hidden: false });
	}

	// Windows 2000
	{
		const ram = new Uint8Array(512 * 1024);
		seedWin2kWin32k(ram, 0x00020000, 640, 480);
		const { core } = createCore(ram);
		const pointer = new RustGuestPointer(core);

		assert.deepEqual(pointer.cursor(), { type: 'cursorShape', set: 'win2k', name: null, hidden: false });
		pointer.setHostDomCursorActive(false);
		assert.equal(pointer.cursor(), null);
	}
});

test('Windows XP (winxp-win32k) suppresses iCursorLevel when unblanked, returns null on Pointer Lock, and restores iCursorLevel', () => {
	const ram = new Uint8Array(512 * 1024);
	// Minimal identity-like paging (CR4=0, classic 32-bit 2-level paging):
	const cr3 = 0x00001000;
	const pt = 0x00002000;
	const gpqVa = 0xe1000000;
	const qPa = 0x00030000;
	const curVa = 0xe1001000;
	const curPa = 0x00031000;
	const asyncPa = 0x00020000;
	const gpqPtrPa = asyncPa + 1024; // XP_CURSOR_LAYOUT.hint

	// PDE for 0xe1000000 (index 0xe1000000 >>> 22 = 900)
	writeU32(ram, cr3 + (gpqVa >>> 22) * 4, pt | 3);
	writeU32(ram, pt + ((gpqVa >>> 12) & 0x3ff) * 4, qPa | 3);
	writeU32(ram, pt + ((curVa >>> 12) & 0x3ff) * 4, curPa | 3);

	seedWinXpWin32k(ram, asyncPa, 640, 480);
	writeU32(ram, gpqPtrPa, gpqVa);
	// Queue: spcurCurrent at +0xe4, iCursorLevel at +0xe8
	writeU32(ram, qPa + 0xe4, curVa);
	writeU32(ram, qPa + 0xe8, 0);
	// CURSOR: strName.Buffer at +0x18 (OCR_NORMAL=32512), rt at +0x1e (RT_CURSOR=1)
	writeU32(ram, curPa + 0x18, 32512);
	writeU16(ram, curPa + 0x1e, 1);

	const { core } = createCore(ram, { cr3, cr4: 0 });
	const pointer = new RustGuestPointer(core);

	const first = pointer.cursor();
	assert.deepEqual(first, { type: 'cursorShape', set: 'xp', name: 'arrow', hidden: false });
	// Because gasyscur is not blanked, XP iCursorLevel must be suppressed to -1
	assert.equal(ram[qPa + 0xe8], 0xff);
	assert.equal(ram[qPa + 0xe9], 0xff);
	assert.equal(ram[qPa + 0xea], 0xff);
	assert.equal(ram[qPa + 0xeb], 0xff);

	// On Pointer Lock (hostDomCursorActive=false), iCursorLevel is restored to 0 and cursor() returns null
	pointer.setHostDomCursorActive(false);
	assert.equal(ram[qPa + 0xe8], 0);
	assert.equal(ram[qPa + 0xe9], 0);
	assert.equal(ram[qPa + 0xea], 0);
	assert.equal(ram[qPa + 0xeb], 0);
	assert.equal(pointer.cursor(), null);

	// Re-enabling hostDomCursorActive re-emits and re-suppresses
	pointer.setHostDomCursorActive(true);
	assert.deepEqual(pointer.cursor(), { type: 'cursorShape', set: 'xp', name: 'arrow', hidden: false });
	assert.equal(ram[qPa + 0xe8], 0xff);
});

test('hotspot clamping prevents out-of-bounds hotX/hotY in cursorImage reports', () => {
	const ram = new Uint8Array(64 * 1024);
	const { core } = createCore(ram);
	const pointer = new RustGuestPointer(core);
	// Exercise internal buildCursorImage clamping directly
	const clamped = pointer['buildCursorImage'](42, {
		width: 16,
		height: 24,
		hotX: 99,
		hotY: -5,
		rgba: new Uint8Array(16 * 24 * 4),
	});
	assert.ok(clamped);
	assert.equal(clamped.hotX, 15);
	assert.equal(clamped.hotY, 0);
	assert.equal(pointer['buildCursorImage'](42, { width: 0, height: 16, hotX: 0, hotY: 0, rgba: null }), null);
});

test('WinME (0x01e2e596) and relocated Win9x ptCursor sync land on exact Start button pixel via 1-count nudge', () => {
	// Known Wave 20 WinME offset (0x01e2e596, initial ptCursor 254,426)
	const winmeAddr = 0x01e2e596;
	const ram = new Uint8Array(winmeAddr + 64);
	seedWin16User(ram, winmeAddr, 640, 480, 254, 426);
	const { core, events } = createCore(ram, { width: 640, height: 480 });
	const pointer = new RustGuestPointer(core);

	pointer.pointer(28, 466, 1);
	assert.equal(pointer.kernelTarget(), 'win16-user');
	assert.equal(events.abs.length, 0, 'must use kernel-RAM sync instead of relative PS/2 fallback');
	assert.deepEqual(events.deltas, [{ dx: 1, dy: 0, buttons: 1 }]);
	assert.deepEqual(events.setPos, [{ x: 28, y: 466 }]);
	const dv = new DataView(ram.buffer);
	assert.equal(dv.getInt16(winmeAddr, true), 27);
	assert.equal(dv.getInt16(winmeAddr + 2, true), 466);

	// Relocated Win9x ptCursor (not in KNOWN_WIN16_USER_OFFSETS) falls back to full scan
	const relocatedAddr = 0x00021234;
	const relRam = new Uint8Array(256 * 1024);
	seedWin16User(relRam, relocatedAddr, 640, 480, 254, 426);
	const rel = createCore(relRam, { width: 640, height: 480 });
	const relPointer = new RustGuestPointer(rel.core);

	relPointer.pointer(28, 466, 1);
	assert.equal(relPointer.kernelTarget(), 'win16-user');
	assert.equal(rel.events.abs.length, 0);
	assert.deepEqual(rel.events.deltas, [{ dx: 1, dy: 0, buttons: 1 }]);
	assert.deepEqual(rel.events.setPos, [{ x: 28, y: 466 }]);
	const relDv = new DataView(relRam.buffer);
	assert.equal(relDv.getInt16(relocatedAddr, true), 27);
	assert.equal(relDv.getInt16(relocatedAddr + 2, true), 466);
});

test('vibeRustWorker keeps GuestKernelMouseSync enabled for win9x (excluding WinCE)', async () => {
	const { readFileSync } = await import('node:fs');
	const workerSrc = readFileSync(new URL('./vibeRustWorker.ts', import.meta.url), 'utf8');
	const applyMatch = workerSrc.match(/function applyPointer[\s\S]*?\n\}/);
	assert.ok(applyMatch, 'applyPointer not found in vibeRustWorker.ts');
	assert.doesNotMatch(applyMatch[0], /cursorEraSet === 'win9x'/);
	assert.match(applyMatch[0], /const skipKernelSync = isAbsoluteTransport \|\| isWinCeGuest\(\) \|\| shouldSkipLegacyCursorScan\(\);/);
	const nudgeMatch = workerSrc.match(/function maybeNudgeEraseBakedCursor[\s\S]*?\n\}/);
	assert.ok(nudgeMatch, 'maybeNudgeEraseBakedCursor not found in vibeRustWorker.ts');
	assert.match(nudgeMatch[0], /tr === 5 && cursorEraSet === 'win9x' && !isWinCeGuest\(\)/);
});

test('vibeRustWorker honors vibe_sync_win16_display_cursor return value and gates PS/2 button edges behind pending aux bytes', async () => {
	const { readFileSync } = await import('node:fs');
	const workerSrc = readFileSync(new URL('./vibeRustWorker.ts', import.meta.url), 'utf8');

	const syncMatch = workerSrc.match(/function syncWin16DisplayCursor[\s\S]*?\n\}/);
	assert.ok(syncMatch, 'syncWin16DisplayCursor not found in vibeRustWorker.ts');
	assert.match(syncMatch[0], /pointer\.setRustManagesDisplayDrv\(x\.vibe_sync_win16_display_cursor!\(h\) !== 0\)/);
	assert.match(syncMatch[0], /pointer\.setRustManagesDisplayDrv\(false\)/);

	const auxMatch = workerSrc.match(/function ps2AuxQueuePending[\s\S]*?\n\}/);
	assert.ok(auxMatch, 'ps2AuxQueuePending not found in vibeRustWorker.ts');
	assert.match(auxMatch[0], /vibe_mouse_transport\?\.\(h\) \?\? 0\) === 5/);
	assert.match(auxMatch[0], /\(x\.vibe_input_state\(h\) >>> 8\) & 0xff\) > 0/);

	const queueMatch = workerSrc.match(/function queueMouseIfNeeded[\s\S]*?\n\}/);
	assert.ok(queueMatch, 'queueMouseIfNeeded not found in vibeRustWorker.ts');
	assert.match(queueMatch[0], /const waitForAux = q\.edge && ps2AuxQueuePending\(\);/);
	assert.match(queueMatch[0], /lastEdgeRunSeq !== guestRunSeq && !waitForAux/);

	const pointerCase = workerSrc.match(/case 'pointer':[\s\S]*?break;/);
	assert.ok(pointerCase, "case 'pointer' not found in vibeRustWorker.ts");
	const flushIdx = pointerCase[0].indexOf('flushPendingMouse();');
	const queueIdx = pointerCase[0].indexOf('queueMouseIfNeeded(');
	assert.ok(flushIdx > 0 && queueIdx > flushIdx, 'pending hover move must flush before button-edge queueing');
});

test('Windows 2000 shifted gptCursorAsync (0x038cd9e8) is detected O(1) and split gpentHmgr pages blank arrow handle', async () => {
	const { detectGuestKernelMouse } = await import('../../dos/guestMouseSync.ts');
	const { NtLogicalCursorState, WIN2K_LOGICAL_CURSOR_LAYOUT } = await import('./core/guestCursorState.ts');

	// Verify live win2k.vds.br offset 0x038cd9e8 matches known-offset O(1) detection even with allowLargeScan=false.
	const win2kRam = new Uint8Array(0x038d0000);
	const win2kAddr = 0x038cd9e8;
	seedWin2kWin32k(win2kRam, win2kAddr, 640, 480, 478, 381);
	const detected = detectGuestKernelMouse(win2kRam, 640, 480, { allowLargeScan: false });
	assert.deepEqual(detected, {
		kind: 'winnt-win32k',
		addr: win2kAddr,
		screenWidth: 640,
		screenHeight: 480,
	});

	// Verify NtLogicalCursorState resolves split gpentHmgr pages (page 0 at 0x5000, page 1 holding
	// OCR_NORMAL arrow handle 0x0a050113 at 0x7000) via VA 0xa01b0000.
	const ram = new Uint8Array(0x10000);
	const pdPa = 0x1000;
	const ptTablePa = 0x2000;
	const ptSurfPa = 0x3000;
	const page0Pa = 0x5000;
	const page1Pa = 0x7000;
	const surf0Pa = 0x8000;
	const surf1Pa = 0x9000;
	const bitsPa = 0xa000;
	const tableVa = 0xa01b0000;
	const surf0Va = 0xe1900000;
	const surf1Va = 0xe1901000;
	const bitsVa = 0xe1902000;

	writeU32(ram, pdPa + (tableVa >>> 22) * 4, ptTablePa | 3);
	writeU32(ram, ptTablePa + ((tableVa >>> 12) & 0x3ff) * 4, page0Pa | 3);
	writeU32(ram, ptTablePa + (((tableVa + 0x1000) >>> 12) & 0x3ff) * 4, page1Pa | 3);
	writeU32(ram, pdPa + (surf0Va >>> 22) * 4, ptSurfPa | 3);
	writeU32(ram, ptSurfPa + ((surf0Va >>> 12) & 0x3ff) * 4, surf0Pa | 3);
	writeU32(ram, ptSurfPa + ((surf1Va >>> 12) & 0x3ff) * 4, surf1Pa | 3);
	writeU32(ram, ptSurfPa + ((bitsVa >>> 12) & 0x3ff) * 4, bitsPa | 3);

	const hP0a = 0x4d0500d8;
	const hP0b = 0x090500e6;
	const hArrow = 0x0a050113;

	writeU32(ram, page0Pa + 0xd8 * 16, surf0Va);
	writeU32(ram, page0Pa + 0xd8 * 16 + 8, 0x00054d05);
	writeU32(ram, surf0Pa, hP0a);

	writeU32(ram, page0Pa + 0xe6 * 16, surf0Va + 0x100);
	writeU32(ram, page0Pa + 0xe6 * 16 + 8, 0x00050905);
	writeU32(ram, surf0Pa + 0x100, hP0b);

	writeU32(ram, page1Pa + 0x13 * 16, surf1Va);
	writeU32(ram, page1Pa + 0x13 * 16 + 8, 0x00050a05);
	writeU32(ram, surf1Pa, hArrow);
	// Minimal monochrome 32x64 SURFOBJ (delta=4, cj=256)
	writeU32(ram, surf1Pa + 0x1c, bitsVa);
	writeU32(ram, surf1Pa + 0x20, 32);
	writeU32(ram, surf1Pa + 0x24, 64);
	writeU32(ram, surf1Pa + 0x28, 256);
	writeU32(ram, surf1Pa + 0x2c, bitsVa);
	writeU32(ram, surf1Pa + 0x30, bitsVa);
	writeU32(ram, surf1Pa + 0x34, 4);

	const state = new NtLogicalCursorState();
	state.setLayout(WIN2K_LOGICAL_CURSOR_LAYOUT);
	state.noteCr3(pdPa);
	// Initialize internal cr3 and exercise findGdiTable + gdiEntryPa + bitmapOf on split pages.
	state.cr3 = pdPa;
	const basePa = state.findGdiTable(ram, 0, [hArrow, hP0a, hP0b]);
	assert.equal(basePa, page0Pa);
	assert.equal(state.gdiTableVa, tableVa);
	assert.equal(state.gdiEntryPa(ram, 0, hArrow), page1Pa + 0x13 * 16);
	const bm = state.bitmapOf(ram, 0, hArrow);
	assert.deepEqual(bm, { scan0: bitsVa, delta: 4, width: 32, height: 64 });
});

test('planWin16SetCursorTrampoline builds TRAMP_NULL_ARGS trampoline, adopts prebaked, and rejects unsafe layouts', () => {
	const ram = new Uint8Array(0x10000);
	const segBase = 0x2000;
	const segLimit = 0x2dbf;
	const neSegLen = 0x2da2;
	const setOff = 0x1988;
	const moveOff = 0x1a62;
	const checkOff = 0x1a0f;
	const setPa = segBase + setOff;

	// Win 3.1 SVGA256.DRV prologue: mov ax, 0x0497; inc bp; push bp; mov bp, sp
	ram.set([0xb8, 0x97, 0x04, 0x45, 0x55, 0x8b, 0xec], setPa);
	const endInstrPa = segBase + 0x2d9e;
	ram.set([0xca, 0x06, 0x00], endInstrPa);

	const makeEa = (off, limit = segLimit) => ({
		seg: 0x0457,
		off,
		pa: segBase + off,
		segBase,
		segLimit: limit,
		neSegLen,
	});
	const cpu = { ldtr: { base: 0 }, mmu: { cr0: 0x11, cr3: 0, cr4: 0 } };
	const setEa = makeEa(setOff);
	const moveEa = makeEa(moveOff);
	const checkEa = makeEa(checkOff);

	const plan = planWin16SetCursorTrampoline(ram, cpu, setEa, moveEa, checkEa);
	assert.ok(plan, 'should build trampoline in 30-byte CS trailing slack');
	assert.deepEqual(Array.from(plan.setOrig), [0xb8, 0x97, 0x04, 0x45, 0x55, 0x8b, 0xec]);
	assert.equal(plan.trampolinePa, segBase + neSegLen);
	assert.equal(plan.trampolineBytes.length, 21);
	assert.deepEqual(Array.from(plan.setJmp.subarray(0, 3)), [0xb8, 0x97, 0x04]);
	assert.equal(plan.setJmp[3], 0xe9);
	assert.equal(plan.setJmp[6], 0x90);
	const relFwd = new DataView(plan.setJmp.buffer, plan.setJmp.byteOffset).getInt16(4, true);
	assert.equal(setOff + 6 + relFwd, neSegLen);
	assert.deepEqual(
		Array.from(plan.trampolineBytes.subarray(0, 14)),
		[0x55, 0x89, 0xe5, 0x50, 0x31, 0xc0, 0x89, 0x46, 0x06, 0x89, 0x46, 0x08, 0x58, 0x5d]
	);
	assert.deepEqual(Array.from(plan.trampolineBytes.subarray(14, 18)), [0x45, 0x55, 0x8b, 0xec]);
	assert.equal(plan.trampolineBytes[18], 0xe9);
	const relBack = new DataView(plan.trampolineBytes.buffer, plan.trampolineBytes.byteOffset).getInt16(19, true);
	assert.equal(neSegLen + 21 + relBack, setOff + 7);
	assert.ok(endInstrPa + 3 < plan.trampolinePa);

	// Adopt an already-installed TRAMP_NULL_ARGS trampoline (snapshot resume).
	ram.set(plan.trampolineBytes, plan.trampolinePa);
	ram.set(plan.setJmp, setPa);
	const adopted = planWin16SetCursorTrampoline(ram, cpu, setEa, moveEa, checkEa);
	assert.ok(adopted, 'should adopt prebaked trampoline');
	assert.deepEqual(Array.from(adopted.setOrig), Array.from(plan.setOrig));
	assert.deepEqual(Array.from(adopted.setJmp), Array.from(plan.setJmp));
	assert.deepEqual(Array.from(adopted.trampolineBytes), Array.from(plan.trampolineBytes));
	ram.fill(0, plan.trampolinePa, plan.trampolinePa + plan.trampolineBytes.length);
	ram.set(plan.setOrig, setPa);

	// Reject insufficient slack.
	assert.equal(planWin16SetCursorTrampoline(ram, cpu, makeEa(setOff, neSegLen - 1), moveEa, checkEa), null);

	// Reject dirty slack containing non-zero/non-NOP bytes.
	ram[segBase + neSegLen + 5] = 0xcc;
	assert.equal(planWin16SetCursorTrampoline(ram, cpu, setEa, moveEa, checkEa), null);
	ram[segBase + neSegLen + 5] = 0x00;

	// Reject relative jump at SetCursor entry.
	ram.set([0xe9, 0x20, 0x00], setPa);
	assert.equal(planWin16SetCursorTrampoline(ram, cpu, setEa, moveEa, checkEa), null);
	ram.set([0xb8, 0x97, 0x04], setPa);

	// Reject export overlapping slack.
	assert.equal(planWin16SetCursorTrampoline(ram, cpu, setEa, makeEa(neSegLen + 4), checkEa), null);
});

test('Win16GuestCursorState syncDisplayDrv applies SetCursor TRAMP_NULL_ARGS trampoline, re-patches drift, restores cleanly, and falls back to JZ->JMP', () => {
	function buildProtectedDisplayRam(neSegLen, segLimit, setOrig, moveOrig, checkOrig) {
		const ram = new Uint8Array(0x20000);
		const ldtrBase = 0x8000;
		const csSel = 0x000d; // LDT slot 1
		const csBase = 0x10000;
		const desc = ldtrBase + ((csSel | 1) & ~7);
		writeU16(ram, desc, segLimit);
		writeU16(ram, desc + 2, csBase & 0xffff);
		ram[desc + 4] = (csBase >>> 16) & 0xff;
		ram[desc + 5] = 0xfb; // present, code, DPL3
		ram[desc + 6] = 0x00; // byte granularity, 16-bit
		ram[desc + 7] = (csBase >>> 24) & 0xff;

		const ne = 0x2000;
		const entOff = 0x40;
		const segOff = 0x60;
		const resNameOff = 0x80;
		ram[ne] = 0x4e; // 'N'
		ram[ne + 1] = 0x45; // 'E'
		writeU16(ram, ne + 0x04, entOff);
		writeU16(ram, ne + 0x1c, 1);
		writeU16(ram, ne + 0x22, segOff);
		writeU16(ram, ne + 0x26, resNameOff);
		const modName = [0x07, 0x44, 0x49, 0x53, 0x50, 0x4c, 0x41, 0x59]; // "\x07DISPLAY"
		ram.set(modName, ne + resNameOff);

		const segEnt = ne + segOff;
		writeU16(ram, segEnt + 2, neSegLen);
		writeU16(ram, segEnt + 6, neSegLen);
		writeU16(ram, segEnt + 8, csSel);

		const setOff = 0x20;
		const moveOff = 0x60;
		const checkOff = 0x90;
		const head = ne + entOff;
		writeU16(ram, head + 4, entOff + 6);
		const b = head + 6;
		writeU16(ram, b, 101);
		writeU16(ram, b + 2, 104);
		writeU16(ram, b + 4, 0);
		for (const [i, off] of [setOff, moveOff, checkOff].entries()) {
			const e = b + 6 + i * 5;
			ram[e + 2] = 1;
			writeU16(ram, e + 3, off);
		}

		const setPa = csBase + setOff;
		const movePa = csBase + moveOff;
		const checkPa = csBase + checkOff;
		const trampPa = csBase + neSegLen;
		ram.set(setOrig, setPa);
		ram.set(moveOrig, movePa);
		ram[checkPa] = checkOrig;

		return { ram, ldtrBase, setPa, movePa, checkPa, trampPa };
	}

	// 1. Trampoline apply, drift recovery, and Pointer Lock restore.
	{
		const setOrig = new Uint8Array([0xb8, 0x97, 0x04, 0x45, 0x55, 0x8b, 0xec]);
		const moveOrig = new Uint8Array(15).fill(0x11);
		const checkOrig = 0x55;
		const { ram, ldtrBase, setPa, movePa, checkPa, trampPa } = buildProtectedDisplayRam(
			0x200,
			0x21f,
			setOrig,
			moveOrig,
			checkOrig
		);
		let invalidations = 0;
		const cpu = {
			ldtr: { base: ldtrBase },
			mmu: { cr0: 0x11, cr3: 0, cr4: 0 },
			invalidateCodeCache: () => { invalidations++; },
		};
		const state = new Win16GuestCursorState();

		// read() calls syncDisplayDrv(ram, cpu, ptCursorPa, true) even when no CURSORSHAPE is found yet.
		state.read(ram, cpu, 0, true, false);
		assert.equal(state.isDisplayPatched(), true);
		assert.equal(state.isSetCursorTrampolineLocked(), true);
		assert.equal(ram[checkPa], 0xcb);
		assert.deepEqual(Array.from(ram.subarray(setPa, setPa + 3)), [0xb8, 0x97, 0x04]);
		assert.equal(ram[setPa + 3], 0xe9);
		assert.equal(ram[setPa + 6], 0x90);
		assert.deepEqual(Array.from(ram.subarray(trampPa + 14, trampPa + 18)), Array.from(setOrig.subarray(3, 7)));
		assert.ok(invalidations >= 1);

		// Simulate driver drift: revert SetCursor and zero trampoline, verify next sync re-patches.
		ram.set(setOrig, setPa);
		ram.fill(0x00, trampPa, trampPa + 21);
		const prevInv = invalidations;
		state.read(ram, cpu, 0, true, false);
		assert.equal(state.isSetCursorTrampolineLocked(), true);
		assert.deepEqual(Array.from(ram.subarray(setPa, setPa + 3)), [0xb8, 0x97, 0x04]);
		assert.equal(ram[setPa + 3], 0xe9);
		assert.deepEqual(Array.from(ram.subarray(trampPa + 14, trampPa + 18)), Array.from(setOrig.subarray(3, 7)));
		assert.ok(invalidations > prevInv);

		// Restore puts back original bytes for all three entries and zeros trampoline.
		assert.equal(state.restoreWin16Cursors(ram, cpu), 1);
		assert.equal(state.isDisplayPatched(), false);
		assert.equal(state.isSetCursorTrampolineLocked(), false);
		assert.deepEqual(Array.from(ram.subarray(setPa, setPa + setOrig.length)), Array.from(setOrig));
		assert.deepEqual(Array.from(ram.subarray(movePa, movePa + moveOrig.length)), Array.from(moveOrig));
		assert.equal(ram[checkPa], checkOrig);
		assert.ok(ram.subarray(trampPa, trampPa + 21).every((b) => b === 0x00));
	}

	// 2. Zero-slack driver fallback: inline JZ (0x74) -> JMP SHORT (0xEB) and restore.
	{
		const setOrig = new Uint8Array([0xc5, 0x76, 0x06, 0x8c, 0xd8, 0x0b, 0xc6, 0x74, 0x10]);
		const moveOrig = new Uint8Array(15).fill(0x22);
		const checkOrig = 0x55;
		const { ram, ldtrBase, setPa, movePa, checkPa } = buildProtectedDisplayRam(
			0x200,
			0x1ff, // zero slack
			setOrig,
			moveOrig,
			checkOrig
		);
		const cpu = { ldtr: { base: ldtrBase }, mmu: { cr0: 0x11, cr3: 0, cr4: 0 } };
		const state = new Win16GuestCursorState();

		state.read(ram, cpu, 0, true, false);
		assert.equal(state.isDisplayPatched(), true);
		assert.equal(state.isSetCursorTrampolineLocked(), false);
		assert.equal(ram[setPa + 7], 0xeb);
		assert.equal(ram[checkPa], 0xcb);

		assert.equal(state.restoreWin16Cursors(ram, cpu), 1);
		assert.equal(ram[setPa + 7], 0x74);
		assert.deepEqual(Array.from(ram.subarray(movePa, movePa + moveOrig.length)), Array.from(moveOrig));
		assert.equal(ram[checkPa], checkOrig);
	}
});
