import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.split('?')[0].endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		return next(url, context);
	},
});

if (typeof globalThis.location === 'undefined') {
	globalThis.location = {
		href: 'http://localhost:4321/',
		origin: 'http://localhost:4321',
		protocol: 'http:',
		hostname: 'localhost',
		port: '4321',
		search: '',
		pathname: '/',
	};
}
if (typeof globalThis.window === 'undefined') {
	globalThis.window = globalThis;
}
if (typeof globalThis.localStorage === 'undefined') {
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => {
			store.set(String(k), String(v));
		},
		removeItem: (k) => {
			store.delete(String(k));
		},
	};
}

const { RustCursor, hasVisibleCursorPixels, eraUsesCursorShadow } = await import('./vibeRustCursor.ts');
const { RustGuestPointer } = await import('./vibeRustGuestPointer.ts');
const { guestDrawsSoftwareCursorByDefault } = await import('./vibeRustEngine.ts');
const { computeVibeDosCanvasCursorPolicy, hasVisibleCursorPixels: hasVisibleHostCursorPixels } = await import('./vibeDosHost.ts');
const { Win16GuestCursorState, WIN16_CURSOR_OFFSETS } = await import('./core/guestCursorState.ts');
const { Win16GuestCursorState: DosWin16GuestCursorState } = await import('../../dos/guestCursorState.ts');
const { GuestCursorSpriteTracker } = await import('../../dos/guestCursorSprite.ts');
const { ModernGuestCursorState } = await import('../../dos/guestCursorModern.ts');

function writeI16(ram, off, val) {
	const v = val & 0xffff;
	ram[off] = v & 0xff;
	ram[off + 1] = (v >> 8) & 0xff;
}

function writeI32(ram, off, val) {
	const v = val | 0;
	ram[off] = v & 0xff;
	ram[off + 1] = (v >>> 8) & 0xff;
	ram[off + 2] = (v >>> 16) & 0xff;
	ram[off + 3] = (v >>> 24) & 0xff;
}

function buildWin16UserRam(size, addr, w, h, x, y) {
	const ram = new Uint8Array(size);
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
	return ram;
}

function buildWinNt4UserRam(size, addr, w, h, x, y) {
	const ram = new Uint8Array(size);
	writeI32(ram, addr - 44, 0x52);
	writeI32(ram, addr - 40, 1000);
	writeI32(ram, addr - 36, 1000);
	writeI32(ram, addr - 32, 500);
	writeI32(ram, addr - 12, 2);
	writeI32(ram, addr - 8, 300000);
	writeI32(ram, addr, x);
	writeI32(ram, addr + 4, y);
	writeI32(ram, addr + 8, 0);
	return ram;
}

function makeFakeHierarchy() {
	const makeEl = (classes) => {
		const props = new Map();
		return {
			classes,
			parent: null,
			style: {
				setProperty(name, value, priority) {
					props.set(name, { value, priority });
				},
				getProperty(name) {
					return props.get(name);
				},
			},
			closest(selector) {
				const cls = selector.startsWith('.') ? selector.slice(1) : selector;
				let cur = this;
				while (cur) {
					if (cur.classes.includes(cls)) return cur;
					cur = cur.parent;
				}
				return null;
			},
		};
	};
	const central = makeEl(['vibebox-runtime-central']);
	const viewport = makeEl(['vibebox-viewport']);
	viewport.parent = central;
	const screen = makeEl(['vibebox-screen']);
	screen.parent = viewport;
	const canvas = makeEl(['vibebox-canvas']);
	canvas.parent = screen;
	return { central, viewport, screen, canvas };
}

function writeLdtDescriptor(ram, ldtBase, selector, segBase) {
	const off = ldtBase + ((selector | 1) & ~7);
	ram[off] = 0xff;
	ram[off + 1] = 0xff;
	ram[off + 2] = segBase & 0xff;
	ram[off + 3] = (segBase >>> 8) & 0xff;
	ram[off + 4] = (segBase >>> 16) & 0xff;
	ram[off + 5] = 0x92; // present, data rw
	ram[off + 6] = 0x00;
	ram[off + 7] = (segBase >>> 24) & 0xff;
}

// Writes a 16x16 Win16 crosshair CURSORSHAPE at shapePa (cx=16, cy=16, cbWidth=2, hot=(8,8)).
// Center horizontal and vertical lines are opaque black (AND=0, XOR=0), center pixel is white
// (AND=0, XOR=1), all other pixels are transparent (AND=1, XOR=0).
function writeWin16CrosshairShape(ram, shapePa) {
	const cx = 16;
	const cy = 16;
	const wb = 2;
	const maskLen = wb * cy;
	writeI16(ram, shapePa + 0, 8); // xHot
	writeI16(ram, shapePa + 2, 8); // yHot
	writeI16(ram, shapePa + 4, cx);
	writeI16(ram, shapePa + 6, cy);
	writeI16(ram, shapePa + 8, wb);
	ram[shapePa + 10] = 1; // planes
	ram[shapePa + 11] = 1; // bpp
	const andAt = shapePa + 12;
	const xorAt = andAt + maskLen;
	ram.fill(0xff, andAt, xorAt);
	ram.fill(0x00, xorAt, xorAt + maskLen);
	for (let x = 2; x <= 14; x++) {
		ram[andAt + 8 * wb + (x >> 3)] &= ~(1 << (7 - (x & 7)));
	}
	for (let y = 2; y <= 14; y++) {
		ram[andAt + y * wb + (8 >> 3)] &= ~(1 << (7 - (8 & 7)));
	}
	// Make center (8, 8) white: AND=0, XOR=1
	ram[xorAt + 8 * wb + (8 >> 3)] |= 1 << (7 - (8 & 7));
	return {
		andAt,
		xorAt,
		maskLen,
		originalAnd: ram.slice(andAt, xorAt),
		originalXor: ram.slice(xorAt, xorAt + maskLen),
	};
}

test('guestDrawsSoftwareCursorByDefault is true for WinCE/ReactOS and false for RAM-blanked Windows editions', () => {
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win31' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win101' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win203' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win30' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win95', presetKey: 'vibedos-win95' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win98', presetKey: 'vibedos-win98' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win98', presetKey: 'vibedos-winme' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winnt31' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winnt35' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winnt4' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-win2k' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winxp' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win7', presetKey: 'vibedos-tiny7' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win81', presetKey: 'vibedos-tiny81' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win10', presetKey: 'vibedos-tiny10' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win11', presetKey: 'vibedos-tiny11' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'dos', presetKey: 'vibedos-msdos' }), false);
	// Keep the zero-lag host DOM cursor visible outside Pointer Lock across all editions.
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince200' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince211' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince3' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince420' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince500' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince600' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince700' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-wince800' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-reactos' }), false);
});

test('Win16GuestCursorState decodes real Win 3.1 CURSORSHAPE, blanks guest RAM AND/XOR masks, caches across reads, and restores on Pointer Lock', () => {
	const win31Addr = 0x00020000;
	const ldtBase = 0x00010000;
	const shapePa = 0x00050000;
	const handle = 0x0014; // LDT selector (bit 2 set)
	const ram = buildWin16UserRam(0x100000, win31Addr, 640, 480, 320, 240);
	writeI16(ram, win31Addr + WIN16_CURSOR_OFFSETS[0], handle);
	writeLdtDescriptor(ram, ldtBase, handle, shapePa);
	const { andAt, xorAt, maskLen, originalAnd, originalXor } = writeWin16CrosshairShape(ram, shapePa);

	const cpu = {
		ldtr: { base: ldtBase },
		mmu: { cr0: 1, cr3: 0, cr4: 0 }, // 16-bit protected mode, no paging
	};
	const state = new Win16GuestCursorState();

	// 1) First read decodes the authentic crosshair AND immediately blanks guest RAM masks.
	const first = state.read(ram, cpu, win31Addr, true);
	assert.ok(first, 'Win16GuestCursorState.read should find the Win 3.1 CURSORSHAPE');
	assert.equal(first.handle, handle);
	assert.equal(first.shapePa, shapePa);
	assert.equal(first.image.width, 16);
	assert.equal(first.image.height, 16);
	assert.equal(first.image.hotX, 8);
	assert.equal(first.image.hotY, 8);
	// Center pixel (8, 8) is opaque white; arm pixel (2, 8) is opaque black; corner (0, 0) is transparent.
	const centerOff = (8 * 16 + 8) * 4;
	assert.deepEqual(Array.from(first.image.rgba.subarray(centerOff, centerOff + 4)), [255, 255, 255, 255]);
	const armOff = (8 * 16 + 2) * 4;
	assert.deepEqual(Array.from(first.image.rgba.subarray(armOff, armOff + 4)), [0, 0, 0, 255]);
	assert.equal(first.image.rgba[3], 0);

	// Guest RAM AND mask must now be 100% 0xFF (transparent) and XOR mask 100% 0x00 (no invert).
	for (let i = 0; i < maskLen; i++) {
		assert.equal(ram[andAt + i], 0xff, `AND mask byte ${i} must be blanked to 0xFF`);
		assert.equal(ram[xorAt + i], 0x00, `XOR mask byte ${i} must be blanked to 0x00`);
	}

	// 2) Second read on the already-blanked CURSORSHAPE returns the cached real image (NOT blank!).
	const second = state.read(ram, cpu, win31Addr, true);
	assert.ok(second);
	assert.deepEqual(Array.from(second.image.rgba.subarray(centerOff, centerOff + 4)), [255, 255, 255, 255]);
	assert.deepEqual(Array.from(second.image.rgba.subarray(armOff, armOff + 4)), [0, 0, 0, 255]);

	// 3) restoreWin16Cursors() restores the exact original AND/XOR bytes if Pointer Lock is entered.
	const restored = state.restoreWin16Cursors(ram);
	assert.equal(restored, 1);
	assert.deepEqual(ram.slice(andAt, xorAt), originalAnd);
	assert.deepEqual(ram.slice(xorAt, xorAt + maskLen), originalXor);
});

test('RustCursor keeps host DOM cursor visible with authentic cursor when guestDrawsCursor is true and not pointer-locked', () => {
	const { central, viewport, screen, canvas } = makeFakeHierarchy();
	const cursor = new RustCursor(() => canvas, true, false, true);
	cursor.refresh();
	assert.notEqual(cursor.describe(), 'none');
	for (const [name, el] of [
		['canvas', canvas],
		['screen', screen],
		['viewport', viewport],
		['central', central],
	]) {
		const entry = el.style.getProperty('cursor');
		assert.ok(entry, `${name} should receive a cursor value`);
		assert.notEqual(entry.value, 'none', `${name} must never hide host cursor outside Pointer Lock`);
	}

	// Scaling or null shape updates must keep the host cursor visible.
	cursor.setScale(2);
	cursor.shape('xp', null, false);
	assert.notEqual(cursor.describe(), 'none');
	assert.notEqual(canvas.style.getProperty('cursor').value, 'none');

	// Switching guestDrawsCursor off keeps visible host cursor rendering.
	cursor.setGuestDrawsCursor(false);
	assert.notEqual(cursor.describe(), 'none');
	assert.notEqual(canvas.style.getProperty('cursor').value, 'none');

	// With allowHidden disabled, host cursor stays visible even if guestDrawsCursor is true.
	const visibleCursor = new RustCursor(() => canvas, false, false, true);
	visibleCursor.refresh();
	assert.equal(visibleCursor.describe(), 'default');
	assert.equal(canvas.style.getProperty('cursor').value, 'default');
});

test('RustCursor keeps host cursor visible during unsuppressed boot when hostDomCursorActive is true', () => {
	const { canvas } = makeFakeHierarchy();
	const cursor = new RustCursor(() => canvas, false, false, false, 'xp');
	// Boot phase: allowHidden is false so page cursor is never hidden behind a laggy guest cursor.
	cursor.setGuestDrawsCursor(true);
	assert.notEqual(cursor.describe(), 'none');
	assert.notEqual(canvas.style.getProperty('cursor').value, 'none');
	// Suppression confirmed -> host takes over with the authentic Windows XP cursor.
	cursor.setGuestDrawsCursor(false);
	cursor.shape('xp', 'arrow', false);
	assert.notEqual(cursor.describe(), 'none');
	assert.notEqual(canvas.style.getProperty('cursor').value, 'none');
});

test('RustGuestPointer on Win 3.1 (win16-user) emits authentic cursorImage and blanks guest RAM instead of cursorGuestOwned', () => {
	const win31Addr = 0x00020000;
	const ldtBase = 0x00010000;
	const shapePa = 0x00050000;
	const handle = 0x0014;
	const ram = buildWin16UserRam(0x100000, win31Addr, 640, 480, 320, 240);
	writeI16(ram, win31Addr + WIN16_CURSOR_OFFSETS[0], handle);
	writeLdtDescriptor(ram, ldtBase, handle, shapePa);
	const { andAt, xorAt, maskLen, originalAnd, originalXor } = writeWin16CrosshairShape(ram, shapePa);

	const deltas = [];
	const pointer = new RustGuestPointer({
		ram: () => ram,
		screen: () => ({ width: 640, height: 480 }),
		reg: (which) => (which === 0 ? 1 : which === 4 ? ldtBase : 0),
		halted: () => false,
		wake: () => {},
		mouseDelta: (dx, dy, buttons) => deltas.push({ dx, dy, buttons }),
		wheel: () => false,
	});

	const first = pointer.cursor();
	assert.ok(first, 'RustGuestPointer.cursor() should emit cursorImage for Win 3.1');
	assert.equal(first.type, 'cursorImage');
	assert.equal(first.id, handle);
	assert.equal(first.width, 16);
	assert.equal(first.height, 16);
	assert.equal(first.hotX, 8);
	assert.equal(first.hotY, 8);
	assert.ok(first.rgba);
	// Guest RAM is blanked so DISPLAY.DRV draws zero cursor pixels.
	for (let i = 0; i < maskLen; i++) {
		assert.equal(ram[andAt + i], 0xff);
		assert.equal(ram[xorAt + i], 0x00);
	}
	// Subsequent polls deduplicate cleanly.
	assert.equal(pointer.cursor(), null);

	// Disabling host DOM cursor (Pointer Lock) restores original Win16 cursor masks.
	pointer.setHostDomCursorActive(false);
	assert.deepEqual(ram.slice(andAt, xorAt), originalAnd);
	assert.deepEqual(ram.slice(xorAt, xorAt + maskLen), originalXor);

	// Direct kernel-RAM mouse sync still positions Win 3.1 ptCursor accurately with a 1-count nudge.
	pointer.pointer(200, 150, 0);
	const x = ram[win31Addr] | (ram[win31Addr + 1] << 8);
	const y = ram[win31Addr + 2] | (ram[win31Addr + 3] << 8);
	assert.equal(x, 199);
	assert.equal(y, 150);
	assert.deepEqual(deltas, [{ dx: 1, dy: 0, buttons: 0 }]);
});

test('RustGuestPointer on NT 4.0 (winnt4-user) never emits cursorGuestOwned', () => {
	const nt4Addr = 0x00020000;
	const ram = buildWinNt4UserRam(0x100000, nt4Addr, 800, 600, 400, 300);
	const pointer = new RustGuestPointer({
		ram: () => ram,
		screen: () => ({ width: 800, height: 600 }),
		reg: () => 0,
		halted: () => false,
		wake: () => {},
		mouseDelta: () => {},
		wheel: () => false,
	});

	const report = pointer.cursor();
	assert.deepEqual(report, { type: 'cursorShape', set: 'nt4', name: null, hidden: false });
	assert.equal(pointer.cursor(), null);
});

test('RustCursor never turns invisible on XP hidden cursorShape outside Pointer Lock or all-transparent RGBA sprite', () => {
	const { canvas } = makeFakeHierarchy();
	const cursor = new RustCursor(() => canvas, true, false, false, 'xp');
	cursor.refresh();
	assert.equal(cursor.describe(), '/vibedos-boot/cursor-xp-arrow.png');

	// Outside Pointer Lock (allowHidden = false), a guest-reported hidden=true (e.g. XP
	// SPI_SETMOUSEVANISH or transient gCursorLevel < 0) must NEVER hide the host cursor.
	cursor.shape('xp', 'arrow', true);
	assert.notEqual(cursor.describe(), 'none');
	assert.notEqual(canvas.style.getProperty('cursor')?.value, 'none');

	// Passing an all-transparent 16x16 RGBA sprite must fall back to the era arrow instead of
	// installing a 100% transparent PNG cursor.
	const blankRgba = new Uint8Array(16 * 16 * 4);
	assert.equal(hasVisibleCursorPixels(blankRgba), false);
	cursor.image(42, 16, 16, 0, 0, blankRgba);
	assert.equal(cursor.describe(), '/vibedos-boot/cursor-xp-arrow.png');
	assert.notEqual(canvas.style.getProperty('cursor')?.value, 'none');

	// Opaque pixel detection returns true when at least one pixel has alpha > 0.
	const visibleRgba = new Uint8Array(16 * 16 * 4);
	visibleRgba[3] = 255;
	assert.equal(hasVisibleCursorPixels(visibleRgba), true);
	assert.equal(hasVisibleHostCursorPixels(blankRgba), false);
	assert.equal(hasVisibleHostCursorPixels(visibleRgba), true);

	// clearHidden() clears transient hidden state cleanly.
	cursor.shape('xp', 'arrow', true);
	assert.equal(cursor.isHidden(), true);
	cursor.clearHidden();
	assert.equal(cursor.isHidden(), false);
});

test('computeVibeDosCanvasCursorPolicy never sets cursor: none on XP when guest draws no software cursor or hides cursor outside Pointer Lock', () => {
	// XP on Bochs VBE with trapped pointer (guestSoftwareCursor = false) and picked = null:
	// must NOT hide the host cursor.
	const xpTrappedNoSprite = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: true,
		locked: false,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: false,
		guestHasHardwareCursor: false,
		guestCursorHidden: false,
		hasSystemCursor: false,
		hasPickedBitmap: false,
		cssCursor: null,
	});
	assert.equal(xpTrappedNoSprite.guestDrawsOwn, false);
	assert.equal(xpTrappedNoSprite.hideHostCursor, false);
	assert.equal(xpTrappedNoSprite.cursor, 'default');

	// XP reporting guestCursorHidden=true outside Pointer Lock: must keep CSS cursor visible.
	const xpHiddenOutsideLock = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: true,
		locked: false,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: false,
		guestHasHardwareCursor: false,
		guestCursorHidden: true,
		hasSystemCursor: true,
		hasPickedBitmap: true,
		cssCursor: 'url("/vibedos-boot/cursors-xp/arrow.png") 0 0, default',
	});
	assert.equal(xpHiddenOutsideLock.allowGuestHide, false);
	assert.equal(xpHiddenOutsideLock.showDom, true);
	assert.equal(xpHiddenOutsideLock.hideHostCursor, false);
	assert.ok(xpHiddenOutsideLock.cursor.includes('arrow.png'));

	// Under Pointer Lock / raw capture, hiding the host cursor IS allowed.
	const lockedGame = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: true,
		locked: true,
		guestRawCapture: true,
		hostDomCursorActive: false,
		guestMouseActive: true,
		guestSoftwareCursor: true,
		guestHasHardwareCursor: false,
		guestCursorHidden: true,
		hasSystemCursor: true,
		hasPickedBitmap: false,
		cssCursor: null,
	});
	assert.equal(lockedGame.allowGuestHide, true);
	assert.equal(lockedGame.hideHostCursor, true);
	assert.equal(lockedGame.cursor, 'none');
});

test('RustGuestPointer post-restore pointer sync forwards absolute coordinates immediately after reset', () => {
	const ram = new Uint8Array(0x10000);
	const absCalls = [];
	const pointer = new RustGuestPointer({
		ram: () => ram,
		screen: () => ({ width: 1024, height: 768 }),
		reg: () => 0,
		halted: () => false,
		wake: () => {},
		mouseDelta: () => {},
		mouseAbs: (x, y, buttons) => absCalls.push({ x, y, buttons }),
		wheel: () => false,
	});

	// Simulate snapshot restore: reset() clears cached coords, then the first pointer sync
	// moves the guest cursor away from center (512, 384) to the host pointer's real position.
	pointer.reset();
	pointer.pointer(180, 95, 0);
	assert.deepEqual(absCalls, [{ x: 180, y: 95, buttons: 0 }]);
});

test('DOS worker Win16GuestCursorState blanks Win 3.1 CURSORSHAPE without corrupting adjacent RAM and keeps real cached image', () => {
	const win31Addr = 0x00020000;
	const ldtBase = 0x00010000;
	const shapePa = 0x00050000;
	const handle = 0x0014;
	const ram = buildWin16UserRam(0x100000, win31Addr, 640, 480, 320, 240);
	writeI16(ram, win31Addr + WIN16_CURSOR_OFFSETS[0], handle);
	writeLdtDescriptor(ram, ldtBase, handle, shapePa);
	const { andAt, xorAt, maskLen, originalAnd, originalXor } = writeWin16CrosshairShape(ram, shapePa);
	// Guard bytes immediately before the header and immediately after the XOR mask
	ram[shapePa - 1] = 0x5a;
	ram[xorAt + maskLen] = 0xa5;

	const cpu = { ldtr: { base: ldtBase }, mmu: { cr0: 1, cr3: 0, cr4: 0 } };
	const state = new DosWin16GuestCursorState();

	const first = state.read(ram, cpu, win31Addr, true);
	assert.ok(first);
	assert.equal(hasVisibleHostCursorPixels(first.image.rgba), true);
	// Guard bytes untouched
	assert.equal(ram[shapePa - 1], 0x5a);
	assert.equal(ram[xorAt + maskLen], 0xa5);
	// AND = 0xFF, XOR = 0x00
	for (let i = 0; i < maskLen; i++) {
		assert.equal(ram[andAt + i], 0xff);
		assert.equal(ram[xorAt + i], 0x00);
	}
	// Second read returns the cached real image (not blanked!)
	const second = state.read(ram, cpu, win31Addr, true);
	assert.ok(second);
	assert.equal(hasVisibleHostCursorPixels(second.image.rgba), true);
	assert.deepEqual(second.image.rgba, first.image.rgba);

	// Restore brings back exact original AND/XOR masks
	assert.equal(state.restoreWin16Cursors(ram), 1);
	assert.deepEqual(ram.slice(andAt, xorAt), originalAnd);
	assert.deepEqual(ram.slice(xorAt, xorAt + maskLen), originalXor);
});

test('GuestCursorSpriteTracker with blanked Win 3.1 cursor never corrupts text pixels below cursor bitmap', () => {
	const w = 128;
	const h = 96;
	const tracker = new GuestCursorSpriteTracker();
	// Register a 16x16 Win 3.1 I-beam (inverting) + black pixels as known & blanked in RAM
	const rgba = new Uint8Array(16 * 16 * 4);
	const inverts = new Uint8Array(16 * 16);
	for (let y = 2; y < 14; y++) {
		const idx = y * 16 + 8;
		inverts[idx] = 1;
		rgba[idx * 4 + 3] = 255;
	}
	const id = tracker.addKnownSprite(16, 16, 8, 8, rgba, inverts);
	tracker.setCurrentKnown(id, true);

	// White background with black text glyphs drawn at (40..70, 40..50)
	const frame = new Uint8ClampedArray(w * h * 4);
	frame.fill(255);
	const textPixels = [
		[48, 44],
		[48, 45],
		[48, 46],
		[49, 45],
		[50, 44],
		[50, 45],
		[50, 46],
	];
	for (const [x, y] of textPixels) {
		const o = (y * w + x) * 4;
		frame[o] = 0;
		frame[o + 1] = 0;
		frame[o + 2] = 0;
		frame[o + 3] = 255;
	}
	const expected = frame.slice();

	// Move cursor across and rest directly over the black text for several frames
	const positions = [
		{ x: 20, y: 20 },
		{ x: 48, y: 45 },
		{ x: 48, y: 45 },
		{ x: 48, y: 45 },
		{ x: 48, y: 45 },
		{ x: 60, y: 45 },
	];
	for (const pos of positions) {
		const res = tracker.process(frame, w, h, 0, h, pos, true);
		// Must never emit a learned/partial sprite override
		assert.equal(res.sprite, null);
	}
	// Every single pixel of text below the cursor bitmap must be 100% intact
	assert.deepEqual(frame, expected);
});

test('Win16 cursor blanking skips a selector whose limit is smaller than the CURSORSHAPE', () => {
	const win31Addr = 0x00020000;
	const ldtBase = 0x00010000;
	const shapePa = 0x00050000;
	const handle = 0x0014;
	const ram = buildWin16UserRam(0x100000, win31Addr, 640, 480, 320, 240);
	writeI16(ram, win31Addr + WIN16_CURSOR_OFFSETS[0], handle);
	writeLdtDescriptor(ram, ldtBase, handle, shapePa);
	// Shrink the selector limit to 0x20 bytes: the shape (12 + 2*32 bytes) no longer fits.
	const desc = ldtBase + ((handle | 1) & ~7);
	ram[desc] = 0x1f;
	ram[desc + 1] = 0;
	const { andAt, xorAt, maskLen, originalAnd, originalXor } = writeWin16CrosshairShape(ram, shapePa);
	const state = new Win16GuestCursorState();
	const cpu = { mmu: { cr0: 1 }, ldtr: { base: ldtBase } };
	assert.equal(state.read(ram, cpu, win31Addr), null);
	assert.deepEqual(ram.slice(andAt, xorAt), originalAnd);
	assert.deepEqual(ram.slice(xorAt, xorAt + maskLen), originalXor);
});

test('shared-frame blit falls back to a full copy when the frame meta was torn by a publish', async () => {
	const { readFileSync } = await import('node:fs');
	const src = readFileSync(new URL('./vibeDosHost.ts', import.meta.url), 'utf8');
	const at = src.indexOf('private scheduleSharedBlit');
	const body = src.slice(at, src.indexOf('private forwardPendingGuestResize', at));
	assert.match(body, /torn/);
	assert.match(body, /const consecutive = !torn &&/);
});

test('Windows 1.01 real-mode cursor ownership blanks USER CURSORSHAPE and DISPLAY.DRV shifted mask and syncs ptCursor', () => {
	const ptCursor = 0x00026995;
	const handle = 0x003e;
	const htable = 0x00032150;
	const shapeSeg = 0x3269;
	const shapePa = shapeSeg * 16;
	const dispPa = 0x000171f8;
	const ram = buildWin16UserRam(0x100000, ptCursor, 640, 350, 123, 120);

	// USER.EXE active cursor handle at Win 1.01 offset (+49611)
	writeI16(ram, ptCursor + 49611, handle);
	// KERNEL handle table entry -> shapeSeg, and arena header back-pointer at (shapeSeg - 1)*16 + 10
	writeI16(ram, htable + handle, shapeSeg);
	writeI16(ram, (shapeSeg - 1) * 16 + 10, handle);

	// Win 1.01 32x32 monochrome CURSORSHAPE with csColor = 0x0000 (+10..+11 = 0, 0)
	writeI16(ram, shapePa, 0);
	writeI16(ram, shapePa + 2, 0);
	writeI16(ram, shapePa + 4, 32);
	writeI16(ram, shapePa + 6, 32);
	writeI16(ram, shapePa + 8, 4);
	ram[shapePa + 10] = 0;
	ram[shapePa + 11] = 0;
	const andAt = shapePa + 12;
	const xorAt = andAt + 128;
	ram.fill(0xff, andAt, xorAt);
	ram.fill(0x00, xorAt, xorAt + 128);
	// Two visible arrow rows
	ram[andAt] = 0x3f;
	ram[andAt + 4] = 0x1f;
	ram[xorAt + 4] = 0x40;
	const origAnd = ram.slice(andAt, xorAt);
	const origXor = ram.slice(xorAt, xorAt + 128);

	// DISPLAY.DRV live 5-byte/row shifted buffer at x=123 (shift = 3)
	ram.fill(0xff, dispPa, dispPa + 160);
	ram.fill(0x00, dispPa + 160, dispPa + 320);
	ram[dispPa] = 0xe7; // 0x3f >> 3 with 1-bits shifted in
	ram[dispPa + 5] = 0xe3; // 0x1f >> 3 with 1-bits shifted in
	ram[dispPa + 160 + 5] = 0x08; // 0x40 >> 3 with 0-bits shifted in
	const origDisp = ram.slice(dispPa, dispPa + 320);

	const deltas = [];
	const setPosCalls = [];
	const pointer = new RustGuestPointer({
		ram: () => ram,
		screen: () => ({ width: 640, height: 350 }),
		reg: (which) => (which === 0 ? 0x10 : 0), // real mode CR0 (PE=0)
		halted: () => false,
		wake: () => {},
		mouseDelta: (dx, dy, buttons) => deltas.push([dx, dy, buttons]),
		setPos: (x, y) => setPosCalls.push([x, y]),
		wheel: () => false,
	});

	// 1. Cursor ownership: decodes real Win 1.01 image and blanks BOTH USER CURSORSHAPE and DISPLAY.DRV buffer
	const rep = pointer.cursor();
	assert.ok(rep && rep.type === 'cursorImage');
	assert.equal(rep.id, handle);
	assert.equal(rep.width, 32);
	assert.equal(rep.height, 32);
	assert.equal(hasVisibleCursorPixels(rep.rgba), true);
	assert.equal(ram[andAt], 0xff);
	assert.equal(ram[andAt + 4], 0xff);
	assert.equal(ram[xorAt + 4], 0x00);
	assert.equal(ram[dispPa], 0xff);
	assert.equal(ram[dispPa + 5], 0xff);
	assert.equal(ram[dispPa + 160 + 5], 0x00);

	// 2. Cursor sync: absolute host move writes ptCursor directly (preX = 449, y = 200) and sends a 1-count nudge
	pointer.pointer(450, 200, 0);
	const curX = ram[ptCursor] | (ram[ptCursor + 1] << 8);
	const curY = ram[ptCursor + 2] | (ram[ptCursor + 3] << 8);
	assert.equal(curX, 449);
	assert.equal(curY, 200);
	assert.deepEqual(deltas, [[1, 0, 0]]);
	assert.deepEqual(setPosCalls, [[450, 200]]);

	// 3. Disabling host DOM cursor (Pointer Lock) restores BOTH USER CURSORSHAPE and DISPLAY.DRV buffer
	pointer.setHostDomCursorActive(false);
	assert.deepEqual(ram.slice(andAt, xorAt), origAnd);
	assert.deepEqual(ram.slice(xorAt, xorAt + 128), origXor);
	assert.deepEqual(ram.slice(dispPa, dispPa + 320), origDisp);
});

test('ModernGuestCursorState blanks demand-paged IDC_IBEAM and dynamic custom monochrome AND/XOR masks on Arrow -> IBeam transitions', () => {
	const ram = new Uint8Array(24 * 4096);
	const pdPa = 0x1000;
	const ptPa = 0x2000;
	const arrowPa = 0x3000;
	const arrowVa = 0xa0003000;
	const arrowMaskPa = 0x4000;
	const arrowMaskVa = 0xa0004000;
	const ibeamPa = 0x5000;
	const ibeamVa = 0xa0005000;
	const ibeamMaskPa = 0x6000;
	const ibeamMaskVa = 0xa0006000;
	const customPa = 0x8000;
	const customVa = 0xa0008000;
	const customMaskPa = 0x9000;
	const customMaskVa = 0xa0009000;
	const surfPa = 0xa000;
	const pairPa = 0xb000;

	writeI32(ram, pdPa + ((arrowVa >>> 22) & 0x3ff) * 4, ptPa | 1);
	writeI32(ram, ptPa + ((arrowVa >>> 12) & 0x3ff) * 4, arrowPa | 1);
	writeI32(ram, ptPa + ((arrowMaskVa >>> 12) & 0x3ff) * 4, arrowMaskPa | 1);
	writeI32(ram, ptPa + ((ibeamVa >>> 12) & 0x3ff) * 4, ibeamPa | 1);

	const hArrowMask = (5 << 16) | 0x0001;
	const hIbeamMask = (5 << 16) | 0x0002;
	const hCustomMask = (5 << 16) | 0x0003;

	writeI32(ram, arrowPa + 0x18, arrowVa);
	writeI32(ram, arrowPa + 0x20, 32512);
	writeI32(ram, arrowPa + 0x24, 0x0001c001);
	writeI32(ram, arrowPa + 0x34, hArrowMask);

	writeI32(ram, ibeamPa + 0x18, ibeamVa);
	writeI32(ram, ibeamPa + 0x20, 32513);
	writeI32(ram, ibeamPa + 0x24, 0x0001c001);
	writeI32(ram, ibeamPa + 0x34, hIbeamMask);

	ram.fill(0x33, arrowMaskPa, arrowMaskPa + 64);
	// Monochrome XOR-inverting I-beam (non-square 16x64 mask): AND=0xFF, XOR=0x18
	ram.fill(0xff, ibeamMaskPa, ibeamMaskPa + 64);
	ram.fill(0x18, ibeamMaskPa + 64, ibeamMaskPa + 128);

	writeI32(ram, surfPa, hArrowMask);
	writeI32(ram, surfPa + 20, hArrowMask);
	writeI32(ram, surfPa + 32, 16);
	writeI32(ram, surfPa + 36, 32);
	writeI32(ram, surfPa + 40, 64);
	writeI32(ram, surfPa + 44, arrowMaskVa);

	writeI32(ram, surfPa + 0x100, hIbeamMask);
	writeI32(ram, surfPa + 0x100 + 20, hIbeamMask);
	writeI32(ram, surfPa + 0x100 + 32, 16);
	writeI32(ram, surfPa + 0x100 + 36, 64);
	writeI32(ram, surfPa + 0x100 + 40, 128);
	writeI32(ram, surfPa + 0x100 + 44, ibeamMaskVa);

	writeI32(ram, pairPa, arrowVa);
	writeI32(ram, pairPa + 4, arrowVa);
	writeI32(ram, pairPa + 24, 200);
	writeI32(ram, pairPa + 28, 150);

	const st = new ModernGuestCursorState();
	st.setHostDomCursorActive(true);
	for (let i = 0; i < 6; i++) st.read(ram, { x: 200, y: 150 });
	assert.equal(st.isSuppressed(), true);
	assert.ok(ram.subarray(ibeamMaskPa + 64, ibeamMaskPa + 128).every((b) => b === 0x18));

	// Hover text box: guest maps ibeam_mask_va and switches gpcurLogCurrent -> ibeamVa.
	writeI32(ram, ptPa + ((ibeamMaskVa >>> 12) & 0x3ff) * 4, ibeamMaskPa | 1);
	writeI32(ram, pairPa, ibeamVa);
	writeI32(ram, pairPa + 4, ibeamVa);
	const shape = st.read(ram, { x: 200, y: 150 });
	assert.equal(shape?.name, 'ibeam');
	assert.ok(ram.subarray(ibeamMaskPa, ibeamMaskPa + 64).every((b) => b === 0xff));
	assert.ok(ram.subarray(ibeamMaskPa + 64, ibeamMaskPa + 128).every((b) => b === 0x00));
	assert.equal(new DataView(ram.buffer).getUint32(pairPa, true), 0);

	// Dynamic app custom monochrome I-beam created after boot:
	writeI32(ram, ptPa + ((customVa >>> 12) & 0x3ff) * 4, customPa | 1);
	writeI32(ram, ptPa + ((customMaskVa >>> 12) & 0x3ff) * 4, customMaskPa | 1);
	writeI32(ram, customPa + 0x18, customVa);
	writeI32(ram, customPa + 0x34, hCustomMask);
	ram.fill(0xff, customMaskPa, customMaskPa + 32);
	ram.fill(0x24, customMaskPa + 32, customMaskPa + 64);
	writeI32(ram, surfPa + 0x200, hCustomMask);
	writeI32(ram, surfPa + 0x200 + 20, hCustomMask);
	writeI32(ram, surfPa + 0x200 + 32, 16);
	writeI32(ram, surfPa + 0x200 + 36, 32);
	writeI32(ram, surfPa + 0x200 + 40, 64);
	writeI32(ram, surfPa + 0x200 + 44, customMaskVa);

	writeI32(ram, pairPa, customVa);
	writeI32(ram, pairPa + 4, customVa);
	for (let i = 0; i < 3; i++) st.read(ram, { x: 200, y: 150 });
	assert.ok(ram.subarray(customMaskPa, customMaskPa + 32).every((b) => b === 0xff));
	assert.ok(ram.subarray(customMaskPa + 32, customMaskPa + 64).every((b) => b === 0x00));
	assert.equal(new DataView(ram.buffer).getUint32(pairPa, true), 0);

	// Pointer Lock restore restores original AND+XOR masks.
	st.setHostDomCursorActive(false);
	st.read(ram, { x: 200, y: 150 });
	assert.ok(ram.subarray(ibeamMaskPa, ibeamMaskPa + 64).every((b) => b === 0xff));
	assert.ok(ram.subarray(ibeamMaskPa + 64, ibeamMaskPa + 128).every((b) => b === 0x18));
	assert.ok(ram.subarray(customMaskPa, customMaskPa + 32).every((b) => b === 0xff));
	assert.ok(ram.subarray(customMaskPa + 32, customMaskPa + 64).every((b) => b === 0x24));
});

test('Win16GuestCursorState blanks both Arrow and monochrome XOR-inverting IBeam on cursor transition', () => {
	const win31Addr = 0x00020000;
	const ldtBase = 0x00010000;
	const arrowShapePa = 0x00050000;
	const ibeamShapePa = 0x00051000;
	const hArrow = 0x0014;
	const hIbeam = 0x001c;
	const ram = buildWin16UserRam(0x100000, win31Addr, 640, 480, 320, 240);
	writeLdtDescriptor(ram, ldtBase, hArrow, arrowShapePa);
	writeLdtDescriptor(ram, ldtBase, hIbeam, ibeamShapePa);
	writeWin16CrosshairShape(ram, arrowShapePa);

	// Build monochrome XOR-inverting I-beam (AND=0xFF, XOR=0x01 stem down center)
	writeI16(ram, ibeamShapePa + 0, 8);
	writeI16(ram, ibeamShapePa + 2, 8);
	writeI16(ram, ibeamShapePa + 4, 16);
	writeI16(ram, ibeamShapePa + 6, 16);
	writeI16(ram, ibeamShapePa + 8, 2);
	ram[ibeamShapePa + 10] = 1;
	ram[ibeamShapePa + 11] = 1;
	ram.fill(0xff, ibeamShapePa + 12, ibeamShapePa + 12 + 32);
	ram.fill(0x00, ibeamShapePa + 12 + 32, ibeamShapePa + 12 + 64);
	for (let y = 2; y <= 13; y++) ram[ibeamShapePa + 12 + 32 + y * 2] = 0x01;
	const origIbeamXor = ram.slice(ibeamShapePa + 12 + 32, ibeamShapePa + 12 + 64);

	const cpu = { ldtr: { base: ldtBase }, mmu: { cr0: 1, cr3: 0, cr4: 0 } };
	const state = new Win16GuestCursorState();

	writeI16(ram, win31Addr + WIN16_CURSOR_OFFSETS[0], hArrow);
	const r1 = state.read(ram, cpu, win31Addr, true);
	assert.equal(r1?.handle, hArrow);

	writeI16(ram, win31Addr + WIN16_CURSOR_OFFSETS[0], hIbeam);
	const r2 = state.read(ram, cpu, win31Addr, true);
	assert.equal(r2?.handle, hIbeam);
	assert.equal(r2?.image.inverts[8 * 16 + 7], 1);
	for (let i = 0; i < 32; i++) {
		assert.equal(ram[ibeamShapePa + 12 + i], 0xff);
		assert.equal(ram[ibeamShapePa + 12 + 32 + i], 0x00);
	}

	assert.equal(state.restoreWin16Cursors(ram), 2);
	assert.deepEqual(ram.slice(ibeamShapePa + 12 + 32, ibeamShapePa + 12 + 64), origIbeamXor);
});

test('cursor drop-shadow artifacting is eliminated across vibeRustCursor.ts, vibeDosHost.ts, and vibedos-host.astro', async () => {
	for (const era of ['win31', 'win9x', 'nt4', 'win2k', 'xp', 'win7', 'win81', 'win10', 'win11', null]) {
		assert.equal(eraUsesCursorShadow(era), false, `era ${era} must not synthesize cursor drop shadows`);
	}
	const { readFileSync } = await import('node:fs');
	const hostSrc = readFileSync(new URL('./vibeDosHost.ts', import.meta.url), 'utf8');
	const rustCursorSrc = readFileSync(new URL('./vibeRustCursor.ts', import.meta.url), 'utf8');
	const hostAstroSrc = readFileSync(new URL('../../pages/vibedos-host.astro', import.meta.url), 'utf8');
	const vibeboxCssSrc = readFileSync(new URL('./vibebox.css', import.meta.url), 'utf8');

	assert.equal(hostSrc.includes('shadowBlur'), false, 'vibeDosHost.ts must not use canvas shadowBlur');
	assert.equal(hostSrc.includes('drop-shadow('), false, 'vibeDosHost.ts must not apply CSS filter drop-shadow to cursor');
	assert.equal(rustCursorSrc.includes('shadowBlur'), false, 'vibeRustCursor.ts must not use canvas shadowBlur');
	assert.match(hostAstroSrc, /user-select:\s*none/, 'vibedos-host.astro must set user-select: none');
	assert.match(vibeboxCssSrc, /\.vibebox-viewport[\s\S]*user-select:\s*none !important/, 'vibebox.css must prevent native text I-beam selection in viewport');
});

test('computeVibeDosCanvasCursorPolicy enforces strict mutual exclusion and pointerleave cleanup', () => {
	// Normal mouse-integration mode with CSS cursor: overlay MUST stay hidden.
	const normalCss = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: true,
		locked: false,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: true,
		guestHasHardwareCursor: false,
		guestCursorHidden: false,
		hasSystemCursor: true,
		hasPickedBitmap: true,
		cssCursor: 'url("/vibedos-boot/cursors-xp/ibeam.png") 16 16, default',
	});
	assert.equal(normalCss.showOverlay, false);
	assert.ok(normalCss.cursor.includes('ibeam.png'));
	assert.equal(normalCss.hideHostCursor, false);

	// Normal mouse-integration mode even if cssCursor is null: never spawn a ghost DOM overlay over the canvas.
	const normalNoCss = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: true,
		locked: false,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: true,
		guestHasHardwareCursor: false,
		guestCursorHidden: false,
		hasSystemCursor: true,
		hasPickedBitmap: true,
		cssCursor: null,
	});
	assert.equal(normalNoCss.showOverlay, false);
	assert.equal(normalNoCss.cursor, 'default');

	// Pointer leave / blur while live (over = false): overlay hidden, guest CSS cursor preserved
	// so crossing onto the bottom statusbar chin or re-entering never flashes host OS 'default'.
	const afterLeave = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: false,
		locked: false,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: true,
		guestHasHardwareCursor: false,
		guestCursorHidden: false,
		hasSystemCursor: true,
		hasPickedBitmap: true,
		cssCursor: 'url("/vibedos-boot/cursors-xp/arrow.png") 0 0, default',
	});
	assert.equal(afterLeave.showOverlay, false);
	assert.equal(afterLeave.cursor, 'url("/vibedos-boot/cursors-xp/arrow.png") 0 0, default');
	assert.equal(afterLeave.hideHostCursor, false);

	// Paused / stopped (live = false): overlay hidden and cursor resets to 'default'.
	const afterPause = computeVibeDosCanvasCursorPolicy({
		live: false,
		over: true,
		locked: false,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: true,
		guestHasHardwareCursor: false,
		guestCursorHidden: false,
		hasSystemCursor: true,
		hasPickedBitmap: true,
		cssCursor: 'url("/vibedos-boot/cursors-xp/arrow.png") 0 0, default',
	});
	assert.equal(afterPause.showOverlay, false);
	assert.equal(afterPause.cursor, 'default');
	assert.equal(afterPause.hideHostCursor, false);

	// Explicit desktop Pointer Lock (locked = true, guestRawCapture = false): overlay active and CSS cursor MUST be 'none'.
	const desktopLock = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: true,
		locked: true,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: true,
		guestHasHardwareCursor: false,
		guestCursorHidden: false,
		hasSystemCursor: true,
		hasPickedBitmap: true,
		cssCursor: 'url("/vibedos-boot/cursors-xp/arrow.png") 0 0, default',
	});
	assert.equal(desktopLock.showOverlay, true);
	assert.equal(desktopLock.cursor, 'none');
	assert.equal(desktopLock.hideHostCursor, true);
});

test('ModernGuestCursorState.suppressImmediately blanks on tick 0 in a single call and blanks new custom I-beam in 1 read()', () => {
	const ram = new Uint8Array(24 * 4096);
	const pdPa = 0x1000;
	const ptPa = 0x2000;
	const arrowPa = 0x3000;
	const arrowVa = 0xa0003000;
	const arrowMaskPa = 0x4000;
	const arrowMaskVa = 0xa0004000;
	const customPa = 0x8000;
	const customVa = 0xa0008000;
	const customMaskPa = 0x9000;
	const customMaskVa = 0xa0009000;
	const surfPa = 0xa000;
	const pairPa = 0xb000;

	writeI32(ram, pdPa + ((arrowVa >>> 22) & 0x3ff) * 4, ptPa | 1);
	writeI32(ram, ptPa + ((arrowVa >>> 12) & 0x3ff) * 4, arrowPa | 1);
	writeI32(ram, ptPa + ((arrowMaskVa >>> 12) & 0x3ff) * 4, arrowMaskPa | 1);

	const hArrowMask = (5 << 16) | 0x0001;
	const hCustomMask = (5 << 16) | 0x0003;

	writeI32(ram, arrowPa + 0x18, arrowVa);
	writeI32(ram, arrowPa + 0x20, 32512);
	writeI32(ram, arrowPa + 0x24, 0x0001c001);
	writeI32(ram, arrowPa + 0x34, hArrowMask);
	ram.fill(0x33, arrowMaskPa, arrowMaskPa + 64);

	writeI32(ram, surfPa, hArrowMask);
	writeI32(ram, surfPa + 20, hArrowMask);
	writeI32(ram, surfPa + 32, 16);
	writeI32(ram, surfPa + 36, 32);
	writeI32(ram, surfPa + 40, 64);
	writeI32(ram, surfPa + 44, arrowMaskVa);

	writeI32(ram, pairPa, arrowVa);
	writeI32(ram, pairPa + 4, arrowVa);
	writeI32(ram, pairPa + 24, 200);
	writeI32(ram, pairPa + 28, 150);

	const st = new ModernGuestCursorState();
	st.setHostDomCursorActive(true);
	// Tick 0: a single suppressImmediately() call locates and blanks Arrow immediately.
	const shape = st.suppressImmediately(ram, { x: 200, y: 150 });
	assert.equal(shape?.name, 'arrow');
	assert.equal(st.isSuppressed(), true);
	assert.ok(ram.subarray(arrowMaskPa, arrowMaskPa + 32).every((b) => b === 0xff));
	assert.ok(ram.subarray(arrowMaskPa + 32, arrowMaskPa + 64).every((b) => b === 0x00));

	// Transition to a newly created custom I-beam: blanked in ONE read() call with zero multi-tick lag.
	writeI32(ram, ptPa + ((customVa >>> 12) & 0x3ff) * 4, customPa | 1);
	writeI32(ram, ptPa + ((customMaskVa >>> 12) & 0x3ff) * 4, customMaskPa | 1);
	writeI32(ram, customPa + 0x18, customVa);
	writeI32(ram, customPa + 0x34, hCustomMask);
	ram.fill(0xff, customMaskPa, customMaskPa + 32);
	ram.fill(0x24, customMaskPa + 32, customMaskPa + 64);
	writeI32(ram, surfPa + 0x200, hCustomMask);
	writeI32(ram, surfPa + 0x200 + 20, hCustomMask);
	writeI32(ram, surfPa + 0x200 + 32, 16);
	writeI32(ram, surfPa + 0x200 + 36, 32);
	writeI32(ram, surfPa + 0x200 + 40, 64);
	writeI32(ram, surfPa + 0x200 + 44, customMaskVa);

	writeI32(ram, pairPa, customVa);
	writeI32(ram, pairPa + 4, customVa);
	st.read(ram, { x: 200, y: 150 });
	assert.ok(ram.subarray(customMaskPa, customMaskPa + 32).every((b) => b === 0xff));
	assert.ok(ram.subarray(customMaskPa + 32, customMaskPa + 64).every((b) => b === 0x00));
});

test('bottom-chin container cursor continuity keeps guest cursor and pointer activity across letterbox and statusbar chin', async () => {
	const { readFileSync } = await import('node:fs');
	const hostSrc = readFileSync(new URL('./vibeDosHost.ts', import.meta.url), 'utf8');
	const bridgeSrc = readFileSync(new URL('./vibeDosBridge.ts', import.meta.url), 'utf8');
	const runtimeSrc = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	const cssSrc = readFileSync(new URL('./vibebox.css', import.meta.url), 'utf8');

	// 1. vibeDosHost.ts: leaving canvas into #screen_container margin keeps pointerInsideContainer true
	//    and forwards clamped moves/clicks while syncing host-cursor to the parent.
	assert.match(hostSrc, /const staysInContainer =\s*event\.relatedTarget instanceof Node && this\.container\.contains\(event\.relatedTarget\);/);
	assert.match(hostSrc, /if \(!this\.isPointerLocked\(\) && !staysInContainer\)/);
	assert.match(hostSrc, /if \(!mapped\.inside && !this\.pointerInsideContainer && edge === 'move' && buttons === 0\)/);
	assert.match(hostSrc, /this\.postToParent\(\{ type: 'host-cursor', cursor: parentCursor \}\)/);

	// 2. vibeDosBridge.ts: mirrors host-cursor onto iframe, viewport, central, and .vibebox-runtime (parent of .vibebox-statusbar).
	assert.match(bridgeSrc, /'host-cursor': \(msg\) => \{/);
	assert.match(bridgeSrc, /anchor\.closest<HTMLElement>\('\.vibebox-runtime'\)/);

	// 3. runtime.ts: keeps guest cursor off mainWin.element (so menubar/popups keep host cursor)
	//    while forwarding bottom-chin pointer events to VibeDosSession.
	assert.doesNotMatch(runtimeSrc, /setImportantCursor\(mainWin\.element, cur\);/);
	assert.match(runtimeSrc, /const forwardChinPointer = \(ev: PointerEvent, edge: 'move' \| 'down' \| 'up'\): void => \{/);
	assert.match(runtimeSrc, /mainWin\.element\.addEventListener\('pointermove', onChinPointerMove\);/);

	// 4. RustCursor keeps guest cursor on screen/viewport/central and OFF .vibebox-runtime so menubar keeps host cursor.
	const { central, viewport, screen, canvas } = makeFakeHierarchy();
	const runtimeEl = {
		classes: ['vibebox-runtime'],
		parent: null,
		style: central.style,
		closest(selector) {
			const cls = selector.startsWith('.') ? selector.slice(1) : selector;
			return this.classes.includes(cls) ? this : null;
		},
	};
	central.parent = runtimeEl;
	const rc = new RustCursor(() => canvas, true, false, true);
	rc.refresh();
	assert.notEqual(central.style.getProperty('cursor')?.value, 'none');

	// 5. Top menubar keeps host default cursor while bottom statusbar chin inherits guest cursor.
	assert.match(cssSrc, /\.vibebox-runtime-menubar\.vo-gtk-menubar \{[\s\S]*?cursor:\s*var\(--vo-cursor-default, default\) !important;/);
});

test('NtGuestCursorState suppresses and restores win32k iCursorLevel without reporting hidden to host', async () => {
	const { NtGuestCursorState, XP_CURSOR_LAYOUT } = await import('./core/guestCursorState.ts');
	const ram = new Uint8Array(0x40000);
	const view = new DataView(ram.buffer);
	const cr3 = 0x10000;
	const pt = 0x11000;
	const gpqVa = 0xe1000000;
	const gpqPa = 0x20000;
	const curVa = 0xe1001000;
	const curPa = 0x21000;
	const cursorAsyncPa = 0x30000;
	const gpqCursorPa = cursorAsyncPa + XP_CURSOR_LAYOUT.hint;

	// PDE for 0xe1000000 (index 0x384) -> pt
	view.setUint32(cr3 + (gpqVa >>> 22) * 4, pt | 3, true);
	// PTEs for 0xe1000000 -> gpqPa, 0xe1001000 -> curPa
	view.setUint32(pt + ((gpqVa >>> 12) & 0x3ff) * 4, gpqPa | 3, true);
	view.setUint32(pt + ((curVa >>> 12) & 0x3ff) * 4, curPa | 3, true);

	// gpqCursor points to gpqVa; queue spcur -> curVa, iCursorLevel = 0 (visible)
	view.setUint32(gpqCursorPa, gpqVa, true);
	view.setUint32(gpqPa + XP_CURSOR_LAYOUT.spcur, curVa, true);
	view.setInt32(gpqPa + XP_CURSOR_LAYOUT.spcur + 4, 0, true);

	// CURSOR object: rt = RT_CURSOR (1), strName.Buffer = 32512 (arrow)
	view.setUint16(curPa + 0x1e, 1, true);
	view.setUint32(curPa + 0x18, 32512, true);

	const st = new NtGuestCursorState();
	st.setLayout(XP_CURSOR_LAYOUT);
	st.noteCr3(cr3);
	const initial = st.read(ram, 0, cursorAsyncPa);
	assert.equal(initial?.name, 'arrow');
	assert.equal(initial?.level, 0);

	// Suppress guest cursor: writes -1 to iCursorLevel, but read() still reports logical level 0.
	assert.equal(st.syncCursorLevelSuppression(ram, 0, true), true);
	assert.equal(view.getInt32(gpqPa + XP_CURSOR_LAYOUT.spcur + 4, true), -1);
	const whileSuppressed = st.read(ram, 0, cursorAsyncPa);
	assert.equal(whileSuppressed?.name, 'arrow');
	assert.equal(whileSuppressed?.level, 0);

	// Restore guest cursor (e.g., entering Pointer Lock).
	assert.equal(st.syncCursorLevelSuppression(ram, 0, false), false);
	assert.equal(view.getInt32(gpqPa + XP_CURSOR_LAYOUT.spcur + 4, true), 0);
});

test('XP_LOGICAL_CURSOR_LAYOUT targets XP win32k 0xbf800000..0xbfa00000 VA range', async () => {
	const { XP_LOGICAL_CURSOR_LAYOUT, NtLogicalCursorState } = await import('./core/guestCursorState.ts');
	assert.equal(XP_LOGICAL_CURSOR_LAYOUT.win32kLo, 0xbf800000);
	assert.equal(XP_LOGICAL_CURSOR_LAYOUT.win32kHi, 0xbfa00000);
	assert.equal(XP_LOGICAL_CURSOR_LAYOUT.qSpcur, 0xe4);
	const st = new NtLogicalCursorState();
	st.setLayout(XP_LOGICAL_CURSOR_LAYOUT);
	assert.ok(st);
});

test('computeVibeDosCanvasCursorPolicy keeps host cursor visible outside Pointer Lock even when guest has no host bitmap', async () => {
	const win31SoftwareNoBitmap = computeVibeDosCanvasCursorPolicy({
		live: true,
		over: true,
		locked: false,
		guestRawCapture: false,
		hostDomCursorActive: true,
		guestMouseActive: true,
		guestSoftwareCursor: true,
		guestHasHardwareCursor: false,
		guestCursorHidden: false,
		hasSystemCursor: false,
		hasPickedBitmap: false,
		cssCursor: null,
	});
	assert.equal(win31SoftwareNoBitmap.guestDrawsOwn, true);
	assert.equal(win31SoftwareNoBitmap.hideHostCursor, false);
	assert.equal(win31SoftwareNoBitmap.cursor, 'default');

	const { readFileSync } = await import('node:fs');
	const hostSrc = readFileSync(new URL('./vibeDosHost.ts', import.meta.url), 'utf8');
	assert.match(hostSrc, /case 'guest-cursor-image': \{\s*this\.stopGuestCursorAnim\(\);/);
});

test('vibeDosHost.ts uses desynchronized opaque 2D canvas and updates native size before forwarding pending resize on restore', async () => {
	const { readFileSync } = await import('node:fs');
	const hostSrc = readFileSync(new URL('./vibeDosHost.ts', import.meta.url), 'utf8');
	assert.match(hostSrc, /getContext\('2d',\s*\{\s*alpha:\s*false,\s*desynchronized:\s*true\s*\}\)/);
	assert.match(
		hostSrc,
		/case 'restore-state-result': \{[\s\S]*?this\.handleNativeResize\(msg\.width, msg\.height, true\);[\s\S]*?this\.forwardPendingGuestResize\(\);/
	);

	const bridgeSrc = readFileSync(new URL('./vibeDosBridge.ts', import.meta.url), 'utf8');
	assert.match(
		bridgeSrc,
		/'restore-state-result': \(msg\) => \{[\s\S]*?this\.nativeWidth = msg\.width;[\s\S]*?this\.flushPendingGuestResize\(false\);/
	);
});

test('vibeRustWorker shouldSkipLegacyCursorScan skips full-RAM kernel sync on WinCE and ReactOS', async () => {
	const { readFileSync } = await import('node:fs');
	const workerSrc = readFileSync(new URL('./vibeRustWorker.ts', import.meta.url), 'utf8');
	const fnMatch = workerSrc.match(/function shouldSkipLegacyCursorScan\(\): boolean \{[\s\S]*?\n\}/);
	assert.ok(fnMatch, 'shouldSkipLegacyCursorScan not found in vibeRustWorker.ts');
	assert.match(fnMatch[0], /cursorEraSet === 'wince'/);
	assert.match(fnMatch[0], /cursorEraSet === 'reactos'/);
	assert.ok(fnMatch[0].includes('win(?:dows\\s*)?ce|reactos'));
});

test('vibeRustWorker drainQueuedMouse waits for PS/2 aux queue to drain before button edges', async () => {
	const { readFileSync } = await import('node:fs');
	const workerSrc = readFileSync(new URL('./vibeRustWorker.ts', import.meta.url), 'utf8');
	const fnMatch = workerSrc.match(/function drainQueuedMouse\(\): void \{[\s\S]*?\n\}/);
	assert.ok(fnMatch, 'drainQueuedMouse not found in vibeRustWorker.ts');
	assert.match(fnMatch[0], /MAX_EDGE_WAIT_SLICES/);
	assert.match(fnMatch[0], /vibe_mouse_transport\?\.\(h\) \?\? 0\) === 5/);
	assert.match(fnMatch[0], /vibe_input_state\(h\) >>> 8\) & 0xff\) > 0/);
	assert.match(fnMatch[0], /edgeWaitSlices\+\+/);
	assert.match(fnMatch[0], /edgeWaitSlices = 0/);
});

test('vibeDosWorkerEntry reportNtLogicalCursor records CR3 while halted in ntoskrnl and blanks located cursors', async () => {
	const { readFileSync } = await import('node:fs');
	const workerSrc = readFileSync(new URL('../../dos/vibeDosWorkerEntry.ts', import.meta.url), 'utf8');
	const fnMatch = workerSrc.match(/private reportNtLogicalCursor\([\s\S]*?\n\t\}/);
	assert.ok(fnMatch, 'reportNtLogicalCursor not found in vibeDosWorkerEntry.ts');
	assert.match(fnMatch[0], /if \(\(machine\.cpu\.mmu\.cr0 & 0x80000000\) !== 0\)\s*\{\s*state\.noteCr3\(machine\.cpu\.mmu\.cr3\);/);
	assert.doesNotMatch(fnMatch[0], /eip >= 0xa0000000/);
	assert.match(fnMatch[0], /state\.isLocated\(\) && state\.blankSystemCursors\(ram, cr4\) > 0/);
	assert.doesNotMatch(fnMatch[0], /if \(shape && this\.hostDomCursorActive/);
	const nudgeMatch = workerSrc.match(/private maybeNudgeEraseBakedCursor\([\s\S]*?\n\t\}/);
	assert.ok(nudgeMatch, 'maybeNudgeEraseBakedCursor not found in vibeDosWorkerEntry.ts');
	assert.match(nudgeMatch[0], /machine\.memory\.pushPs2MousePacket\(1, 0, 0\)/);
	assert.match(nudgeMatch[0], /!machine\.isWin32kMouseActive\(\)/);
});

test('WinNt35CursorState decodes active cursor image, blanks system cursors and SimPointer surfaces, ignores icons/psoSave, re-blanks dirty SimPointer, and restores', async () => {
	const { WinNt35CursorState } = await import('./core/guestCursorState.ts');
	const ram = new Uint8Array(128 * 1024);

	const writeBm64 = (base, hsurf, hdev, andFill, xorFill) => {
		writeI32(ram, base - 0x1c, hsurf);
		writeI32(ram, base - 0x08, hdev);
		writeI32(ram, base, 32);
		writeI32(ram, base + 4, 64);
		writeI32(ram, base + 8, 256);
		writeI32(ram, base + 12, 0x00250000 + base + 0x54);
		writeI32(ram, base + 16, 0x00250000 + base + 0x54);
		writeI32(ram, base + 20, 4);
		writeI32(ram, base + 24, 2);
		writeI32(ram, base + 28, 1);
		ram.fill(andFill, base + 0x54, base + 0x54 + 128);
		ram.fill(xorFill, base + 0x54 + 128, base + 0x54 + 256);
	};
	const writeCursorObj = (base, lpname, hbmMask, hbmColor) => {
		writeI32(ram, base - 0x10, 3); // RT_CURSOR
		writeI32(ram, base - 0x0c, 1); // flags
		writeI32(ram, base - 0x08, lpname);
		writeI32(ram, base, 32);
		writeI32(ram, base + 4, 64);
		writeI16(ram, base + 0x08, 1); // hotX
		writeI16(ram, base + 0x0a, 2); // hotY
		writeI32(ram, base + 0x0c, hbmMask);
		writeI32(ram, base + 0x10, hbmColor);
	};

	const pdPa = 0x10000;
	const ptPa = 0x9000;
	const userPtPa = 0xb000;
	const curBases = [0x1040, 0x1400, 0x1800];
	const handles = [0x00bc0414, 0x00680494, 0x00630494];
	const curVaBase = 0x00403000;

	// Map user page 0x00403000 -> physical page 0x3000 (holds the 3 CURSOR objects).
	writeI32(ram, pdPa + (curVaBase >>> 22) * 4, userPtPa | 0x67);
	writeI32(ram, userPtPa + ((curVaBase >>> 12) & 0x3ff) * 4, 0x3000 | 0x67);
	// Map 0x00251000 -> physical page 0x1000 so csrssCr3 discovery resolves matched bm64 surfaces.
	writeI32(ram, pdPa + (0x00251000 >>> 22) * 4, ptPa | 0x67);
	writeI32(ram, ptPa + ((0x00251000 >>> 12) & 0x3ff) * 4, 0x1000 | 0x67);
	// Self-map PDE[0x300] so Idle CR3 lookup works even if cpuCr3 is a different directory.
	writeI32(ram, pdPa + 0xc00, pdPa | 0x63);

	for (let idx = 0; idx < curBases.length; idx++) {
		writeBm64(curBases[idx], handles[idx], 0x00254f28, 0x3f, 0x40);
		writeCursorObj(0x3028 + idx * 0x80, idx === 0 ? 32512 : 32512 + idx, handles[idx], 0);
	}
	// gpcurLogCurrent/gpcurPhysCurrent pair pointing to arrow cursor object at 0x00403000.
	const arrowCurVa = curVaBase;
	const gpcurPairPa = 0x8000;
	writeI32(ram, gpcurPairPa, arrowCurVa);
	writeI32(ram, gpcurPairPa + 4, arrowCurVa);

	// 1 color icon (hbmColor != 0): MUST NOT be blanked.
	const iconBmBase = 0x1c00;
	writeBm64(iconBmBase, 0x00750394, 0x00254f28, 0xaa, 0x55);
	writeCursorObj(0x3328, 32513, 0x00750394, 0x00760394);

	// SimPointer psoColor crossing a 4 KiB boundary into non-contiguous page 0xA000.
	const simColorBase = 0x4a50;
	const simColorVa = 0x00267aa4;
	const simColorPage1 = 0xa000;
	writeI32(ram, pdPa + (simColorVa >>> 22) * 4, ptPa | 0x67);
	const pteIdx = (simColorVa >>> 12) & 0x3ff;
	writeI32(ram, ptPa + pteIdx * 4, 0x4000 | 0x67);
	writeI32(ram, ptPa + (pteIdx + 1) * 4, simColorPage1 | 0x67);
	writeI32(ram, simColorBase - 0x1c, 0x00880094);
	writeI32(ram, simColorBase - 0x08, 0);
	writeI32(ram, simColorBase, 32);
	writeI32(ram, simColorBase + 4, 32);
	writeI32(ram, simColorBase + 8, 4096);
	writeI32(ram, simColorBase + 12, simColorVa);
	writeI32(ram, simColorBase + 16, simColorVa);
	writeI32(ram, simColorBase + 20, 128);
	writeI32(ram, simColorBase + 28, 6);
	ram.fill(0xcc, simColorBase + 0x54, 0x5000);
	ram.fill(0xdd, simColorPage1, simColorPage1 + 0xaa4);
	ram.fill(0xee, 0x5000, 0x5100); // unrelated adjacent page

	// SimPointer psoMask
	const simMaskBase = 0x6040;
	writeI32(ram, simMaskBase - 0x1c, 0x00890094);
	writeI32(ram, simMaskBase - 0x08, 0);
	writeI32(ram, simMaskBase, 32);
	writeI32(ram, simMaskBase + 4, 32);
	writeI32(ram, simMaskBase + 8, 128);
	writeI32(ram, simMaskBase + 12, 0x00268b24);
	writeI32(ram, simMaskBase + 16, 0x00268b24);
	writeI32(ram, simMaskBase + 20, 4);
	writeI32(ram, simMaskBase + 28, 1);
	ram.fill(0x1f, simMaskBase + 0x54, simMaskBase + 0x54 + 128);

	// SimPointer psoSave: MUST NOT be blanked.
	const simSaveBase = 0x7000;
	writeI32(ram, simSaveBase - 0x1c, 0x008a0094);
	writeI32(ram, simSaveBase - 0x08, 0);
	writeI32(ram, simSaveBase, 32);
	writeI32(ram, simSaveBase + 4, 32);
	writeI32(ram, simSaveBase + 8, 4096);
	writeI32(ram, simSaveBase + 12, 0x00268c24);
	writeI32(ram, simSaveBase + 16, 0x00268c24);
	writeI32(ram, simSaveBase + 20, 128);
	writeI32(ram, simSaveBase + 28, 6);
	ram.fill(0x80, simSaveBase + 0x54, simSaveBase + 0x54 + 4096);

	const st = new WinNt35CursorState();
	// Real mode (cr3 == 0) must skip immediately.
	assert.equal(st.sync(ram, 0, true), 0);
	assert.equal(st.isSuppressed(), false);

	// Paged mode blanks 3 system cursors + psoMask + psoColor = 5 surfaces.
	// Pass a non-csrss Idle CR3 (0x12000) to also test self-mapped NT PD discovery.
	const count = st.sync(ram, 0x12000, true);
	assert.equal(count, 5);
	assert.equal(st.isSuppressed(), true);
	const img = st.activeCursorImage();
	assert.ok(img, 'should decode authentic unblanked NT 3.51 cursor image');
	assert.equal(img.width, 32);
	assert.equal(img.height, 32);
	assert.equal(img.hotX, 1);
	assert.equal(img.hotY, 2);
	assert.equal(hasVisibleCursorPixels(img.rgba), true);

	for (const b of curBases) {
		assert.ok(ram.subarray(b + 0x54, b + 0x54 + 128).every((x) => x === 0xff));
		assert.ok(ram.subarray(b + 0x54 + 128, b + 0x54 + 256).every((x) => x === 0x00));
	}
	assert.ok(ram.subarray(simMaskBase + 0x54, simMaskBase + 0x54 + 128).every((x) => x === 0xff));
	assert.ok(ram.subarray(simColorBase + 0x54, 0x5000).every((x) => x === 0x00));
	assert.ok(ram.subarray(simColorPage1, simColorPage1 + 0xaa4).every((x) => x === 0x00));
	assert.ok(ram.subarray(0x5000, 0x5100).every((x) => x === 0xee));
	assert.ok(ram.subarray(iconBmBase + 0x54, iconBmBase + 0x54 + 128).every((x) => x === 0xaa));
	assert.ok(ram.subarray(simSaveBase + 0x54, simSaveBase + 0x54 + 4096).every((x) => x === 0x80));

	// Subsequent sync re-blanks dirty SimPointer surfaces if gdisrv overwrites them.
	ram[simMaskBase + 0x54] = 0x77;
	ram[simColorBase + 0x54] = 0x99;
	assert.equal(st.sync(ram, 0x12000, true), 6);
	assert.equal(ram[simMaskBase + 0x54], 0xff);
	assert.equal(ram[simColorBase + 0x54], 0x00);

	// Restore brings back all 6 saved chunks cleanly.
	assert.equal(st.sync(ram, 0x12000, false), 6);
	assert.equal(st.isSuppressed(), false);
	for (const b of curBases) {
		assert.ok(ram.subarray(b + 0x54, b + 0x54 + 128).every((x) => x === 0x3f));
		assert.ok(ram.subarray(b + 0x54 + 128, b + 0x54 + 256).every((x) => x === 0x40));
	}
	assert.ok(ram.subarray(simMaskBase + 0x54, simMaskBase + 0x54 + 128).every((x) => x === 0x1f));
	assert.ok(ram.subarray(simColorBase + 0x54, 0x5000).every((x) => x === 0xcc));
	assert.ok(ram.subarray(simColorPage1, simColorPage1 + 0xaa4).every((x) => x === 0xdd));
});

test('vibeDosWorkerEntry wires winnt35CursorState and passes machine.cpu to restoreWin16Cursors', async () => {
	const { readFileSync } = await import('node:fs');
	const workerSrc = readFileSync(new URL('../../dos/vibeDosWorkerEntry.ts', import.meta.url), 'utf8');
	const win16Fn = workerSrc.match(/private reportWin16CursorImage\([\s\S]*?\n\t\}/);
	assert.ok(win16Fn, 'reportWin16CursorImage not found');
	assert.match(win16Fn[0], /this\.win16CursorState\.restoreWin16Cursors\(ram,\s*machine\.cpu\)/);
	assert.match(workerSrc, /this\.winnt35CursorState\.sync\(/);
	assert.match(workerSrc, /this\.winnt35CursorState\.restore\(/);
	assert.match(workerSrc, /this\.postWinNt35CursorImage\(\)/);
});

test('WinNt35CursorState discovers, blanks, re-blanks, and restores page-crossed BMOBJ (OCR_APPSTARTING over VGA palette)', async () => {
	const { WinNt35CursorState } = await import('./core/guestCursorState.ts');
	const ram = new Uint8Array(128 * 1024);

	const pdPa = 0x10000;
	const ptPa = 0x09000;
	const userPtPa = 0x0b000;
	const curPagePa = 0x03000;
	const curVaBase = 0x00400000; // PDE 1 so it does not collide with 0x00257000/0x00258000 (PDE 0)
	const prevSurfPagePa = 0x05000; // VA 0x00257000 -> holds real hsurf at 0x05fec
	const appBmPagePa = 0x0e000; // VA 0x00258000 -> holds BMOBJ cx/cy at 0x0e008 (after unrelated VGA palette in 0x0d000)
	const palettePagePa = 0x0d000; // physically precedes 0x0e000, contains VGA palette colors
	const appBmVa = 0x00258008;
	const appBitsVa = appBmVa + 0x54;
	const appHandle = 0x00670494;

	// Self-mapped NT 3.51 Page Directory
	writeI32(ram, pdPa + 0xc00, pdPa | 0x63);
	writeI32(ram, pdPa + (curVaBase >>> 22) * 4, userPtPa | 0x67);
	writeI32(ram, userPtPa + ((curVaBase >>> 12) & 0x3ff) * 4, curPagePa | 0x67);
	writeI32(ram, pdPa + (0x00257000 >>> 22) * 4, ptPa | 0x67);
	writeI32(ram, ptPa + ((0x00257000 >>> 12) & 0x3ff) * 4, prevSurfPagePa | 0x67);
	writeI32(ram, ptPa + ((0x00258000 >>> 12) & 0x3ff) * 4, appBmPagePa | 0x67);
	writeI32(ram, ptPa + ((0x00251000 >>> 12) & 0x3ff) * 4, 0x01000 | 0x67);

	const writeBm64Intra = (base, hsurf, andFill, xorFill) => {
		writeI32(ram, base - 0x1c, hsurf);
		writeI32(ram, base - 0x08, 0x00254f08);
		writeI32(ram, base, 32);
		writeI32(ram, base + 4, 64);
		writeI32(ram, base + 8, 256);
		writeI32(ram, base + 12, 0x00250000 + base + 0x54);
		writeI32(ram, base + 16, 0x00250000 + base + 0x54);
		writeI32(ram, base + 20, 4);
		writeI32(ram, base + 28, 1);
		ram.fill(andFill, base + 0x54, base + 0x54 + 128);
		ram.fill(xorFill, base + 0x54 + 128, base + 0x54 + 256);
	};
	const writeCursorObj = (base, lpname, hbmMask) => {
		writeI32(ram, base - 0x10, 3);
		writeI32(ram, base - 0x0c, 1);
		writeI32(ram, base - 0x08, lpname);
		writeI32(ram, base, 32);
		writeI32(ram, base + 4, 64);
		writeI16(ram, base + 0x08, 0);
		writeI16(ram, base + 0x0a, 0);
		writeI32(ram, base + 0x0c, hbmMask);
		writeI32(ram, base + 0x10, 0);
	};

	// Two ordinary intra-page system cursors (so matchedBits >= 3 once appstarting is found).
	writeBm64Intra(0x1200, 0x00b30b94, 0x3f, 0x40);
	writeCursorObj(curPagePa + 0x128, 32512, 0x00b30b94);
	writeBm64Intra(0x1600, 0x00620494, 0x1f, 0x60);
	writeCursorObj(curPagePa + 0x228, 32514, 0x00620494);

	// Fill previous physical page tail with the exact VGA palette bytes seen in winnt35.vds.br.
	writeI32(ram, palettePagePa + 0xfe4, 0x00808000);
	writeI32(ram, palettePagePa + 0xfe8, 0x00000080);
	writeI32(ram, palettePagePa + 0xfec, 0x00000080); // phys[0x0e008 - 0x1c] == 0x80 (NOT hsurf!)
	writeI32(ram, palettePagePa + 0xff0, 0x00800080);
	writeI32(ram, palettePagePa + 0xff4, 0x00008080);
	writeI32(ram, palettePagePa + 0xff8, 0x00808080);
	writeI32(ram, palettePagePa + 0xffc, 0x00c0c0c0);
	const origPaletteTail = ram.slice(palettePagePa + 0xfe4, palettePagePa + 0x1000);

	// Place the true hsurf in the virtually contiguous preceding page (VA 0x00257fec -> PA 0x05fec).
	writeI32(ram, prevSurfPagePa + 0xfec, appHandle);
	writeI32(ram, prevSurfPagePa + 0xffc, appHandle);
	// Place BMOBJ cx=32, cy=64 at PA 0x0e008 (VA 0x00258008), crossing 4 KiB backwards for -0x1c.
	const appBase = appBmPagePa + 0x08;
	writeI32(ram, appBmPagePa + 0x00, 0x00254f08);
	writeI32(ram, appBmPagePa + 0x04, 0x00254b50);
	writeI32(ram, appBase + 0x00, 32);
	writeI32(ram, appBase + 0x04, 64);
	writeI32(ram, appBase + 0x08, 256);
	writeI32(ram, appBase + 0x0c, appBitsVa);
	writeI32(ram, appBase + 0x10, appBitsVa);
	writeI32(ram, appBase + 0x14, 4);
	writeI32(ram, appBase + 0x18, 2);
	writeI32(ram, appBase + 0x1c, 1);
	ram.fill(0x3f, appBase + 0x54, appBase + 0x54 + 128);
	ram.fill(0x40, appBase + 0x54 + 128, appBase + 0x54 + 256);
	const origAppBits = ram.slice(appBase + 0x54, appBase + 0x54 + 256);
	writeCursorObj(curPagePa + 0x328, 32650, appHandle);

	// gpcurLogCurrent/gpcurPhysCurrent points to OCR_APPSTARTING.
	const appCurVa = curVaBase + 0x300;
	writeI32(ram, 0x8000, appCurVa);
	writeI32(ram, 0x8004, appCurVa);

	const st = new WinNt35CursorState();
	const count = st.sync(ram, 0x12000, true);
	assert.equal(count, 3, 'all 3 cursors including page-crossed OCR_APPSTARTING must be blanked');
	assert.equal(st.isSuppressed(), true);
	// Authentic OCR_APPSTARTING image must be decoded and active.
	const img = st.activeCursorImage();
	assert.ok(img, 'should decode page-crossed OCR_APPSTARTING cursor image');
	assert.equal(img.handle, appCurVa);
	assert.equal(hasVisibleCursorPixels(img.rgba), true);
	// Bits blanked (AND=0xFF, XOR=0x00), VGA palette untouched.
	assert.ok(ram.subarray(appBase + 0x54, appBase + 0x54 + 128).every((x) => x === 0xff));
	assert.ok(ram.subarray(appBase + 0x54 + 128, appBase + 0x54 + 256).every((x) => x === 0x00));
	assert.deepEqual(ram.slice(palettePagePa + 0xfe4, palettePagePa + 0x1000), origPaletteTail);

	// Re-blanking if overwritten during a subsequent sync().
	ram[appBase + 0x54 + 4] = 0x1f;
	ram[appBase + 0x54 + 128 + 4] = 0x70;
	assert.equal(st.sync(ram, 0x12000, true), 3);
	assert.equal(ram[appBase + 0x54 + 4], 0xff);
	assert.equal(ram[appBase + 0x54 + 128 + 4], 0x00);

	// Full restoration on restore()/sync(..., false).
	assert.equal(st.sync(ram, 0x12000, false), 3);
	assert.equal(st.isSuppressed(), false);
	assert.deepEqual(ram.slice(appBase + 0x54, appBase + 0x54 + 256), origAppBits);
	assert.deepEqual(ram.slice(palettePagePa + 0xfe4, palettePagePa + 0x1000), origPaletteTail);
});
