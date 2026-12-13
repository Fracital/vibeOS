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

const { RustCursor } = await import('./vibeRustCursor.ts');
const { RustGuestPointer } = await import('./vibeRustGuestPointer.ts');
const { guestDrawsSoftwareCursorByDefault } = await import('./vibeRustEngine.ts');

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

test('guestDrawsSoftwareCursorByDefault identifies Win 1.x/2.x/3.x/9x and NT 3.1/3.51 only', () => {
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win31' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win101' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win203' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win31', presetKey: 'vibedos-win30' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win95', presetKey: 'vibedos-win95' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win98', presetKey: 'vibedos-win98' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win98', presetKey: 'vibedos-winme' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winnt31' }), true);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winnt35' }), true);

	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winnt4' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win2k', presetKey: 'vibedos-win2k' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'winxp', presetKey: 'vibedos-winxp' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win7', presetKey: 'vibedos-tiny7' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'win10', presetKey: 'vibedos-tiny10' }), false);
	assert.equal(guestDrawsSoftwareCursorByDefault({ osFamily: 'dos', presetKey: 'vibedos-msdos' }), false);
});

test('RustCursor hides host DOM cursor with cursor: none !important when guestDrawsCursor is true', () => {
	const { central, viewport, screen, canvas } = makeFakeHierarchy();
	const cursor = new RustCursor(() => canvas, false, false, true);
	cursor.refresh();
	assert.equal(cursor.describe(), 'none');
	for (const [name, el] of [
		['canvas', canvas],
		['screen', screen],
		['viewport', viewport],
		['central', central],
	]) {
		const entry = el.style.getProperty('cursor');
		assert.ok(entry, `${name} should receive cursor: none`);
		assert.equal(entry.value, 'none', `${name} must hide host cursor while guest draws its own`);
		assert.equal(entry.priority, 'important');
	}

	// Scaling or null shape updates must never re-introduce a fallback host cursor while guestDrawsCursor is true.
	cursor.setScale(2);
	cursor.shape('xp', null, false);
	assert.equal(cursor.describe(), 'none');
	assert.equal(canvas.style.getProperty('cursor').value, 'none');

	// Switching guestDrawsCursor off restores host cursor rendering.
	cursor.setGuestDrawsCursor(false);
	assert.equal(cursor.describe(), 'default');
	assert.equal(canvas.style.getProperty('cursor').value, 'default');
});

test('RustGuestPointer reports cursorGuestOwned on Win 3.1 (win16-user) instead of cursorImage, preventing double cursors', () => {
	const win31Addr = 0x00045737;
	const ram = buildWin16UserRam(0x100000, win31Addr, 640, 480, 320, 240);
	const deltas = [];
	const pointer = new RustGuestPointer({
		ram: () => ram,
		screen: () => ({ width: 640, height: 480 }),
		reg: () => 0,
		halted: () => false,
		wake: () => {},
		mouseDelta: (dx, dy, buttons) => deltas.push({ dx, dy, buttons }),
		wheel: () => false,
	});

	const first = pointer.cursor();
	assert.deepEqual(first, { type: 'cursorGuestOwned', active: true });
	// Subsequent polls deduplicate without emitting cursorImage or cursorShape.
	assert.equal(pointer.cursor(), null);

	// Direct kernel-RAM mouse sync still positions Win 3.1 ptCursor accurately with a 1-count nudge.
	pointer.pointer(200, 150, 0);
	const x = ram[win31Addr] | (ram[win31Addr + 1] << 8);
	const y = ram[win31Addr + 2] | (ram[win31Addr + 3] << 8);
	assert.equal(x, 199);
	assert.equal(y, 150);
	assert.deepEqual(deltas, [{ dx: 1, dy: 0, buttons: 0 }]);
});

test('RustGuestPointer reports cursorGuestOwned on unblanked NT 3.51/NT 4.0 (winnt4-user) so no double cursor appears', () => {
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
	assert.deepEqual(report, { type: 'cursorGuestOwned', active: true });
	assert.equal(pointer.cursor(), null);
});
