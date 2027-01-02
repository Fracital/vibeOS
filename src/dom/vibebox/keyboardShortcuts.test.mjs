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

globalThis.window ??= globalThis;
globalThis.document ??= { createElement: () => ({}), addEventListener: () => {}, removeEventListener: () => {} };

import {
	CTRL_ALT_DEL_BREAK_SCANCODES,
	CTRL_ALT_DEL_MAKE_SCANCODES,
	VmKeyboardTracker,
	isCtrlAltDelChord,
	isEditableOrMenuTarget,
	sendSpacedCtrlAltDel,
} from './keyboardShortcuts.ts';
const { UsbHidTablet } = await import('../../dos/usbTablet.ts');
const { VibeDosSession } = await import('./vibeDosBridge.ts');
const {
	winMetaShortcutScancode,
	altSpaceShortcutScancode,
	ctrlShiftEscShortcutScancode,
	printScreenShortcutScancode,
} = await import('./vibeRustEngine.ts');

function makeKeyEvent(overrides) {
	let prevented = false;
	let stopped = false;
	const ev = {
		code: 'KeyA',
		key: 'a',
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
		metaKey: false,
		repeat: false,
		preventDefault() {
			prevented = true;
		},
		stopPropagation() {
			stopped = true;
		},
		...overrides,
	};
	return {
		ev,
		get prevented() {
			return prevented;
		},
		get stopped() {
			return stopped;
		},
	};
}

function dispatchKeyDown(tracker, ev, options) {
	const res = tracker.handleKeyDown(ev, options);
	if (res.handled) {
		ev.preventDefault();
		ev.stopPropagation();
	}
	return res;
}

function dispatchKeyUp(tracker, ev, active = true, options) {
	const res = tracker.handleKeyUp(ev, active, options);
	if (res.handled) {
		ev.preventDefault();
		ev.stopPropagation();
	}
	return res;
}

test('Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+X, Ctrl+Z, Ctrl+S, Ctrl+F, Ctrl+W, Ctrl+O, Ctrl+N, Ctrl+P emit LCtrl (0x1D) + exact make/break and preventDefault', () => {
	const tracker = new VmKeyboardTracker();

	const ctrlDown = makeKeyEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true });
	const rCtrl = dispatchKeyDown(tracker, ctrlDown.ev);
	assert.equal(rCtrl.handled, true);
	assert.deepEqual(rCtrl.codes, [0x1d]);
	assert.equal(ctrlDown.prevented, true);
	assert.equal(ctrlDown.stopped, true);

	// Repeated LCtrl keydown while held must not spam 0x1D
	const ctrlRepeat = makeKeyEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true, repeat: true });
	const rRepeat = dispatchKeyDown(tracker, ctrlRepeat.ev);
	assert.equal(rRepeat.handled, true);
	assert.deepEqual(rRepeat.codes, []);
	assert.equal(ctrlRepeat.prevented, true);

	const combos = [
		['KeyA', 'a', 0x1e],
		['KeyC', 'c', 0x2e],
		['KeyV', 'v', 0x2f],
		['KeyX', 'x', 0x2d],
		['KeyZ', 'z', 0x2c],
		['KeyY', 'y', 0x15],
		['KeyS', 's', 0x1f],
		['KeyF', 'f', 0x21],
		['KeyH', 'h', 0x23],
		['KeyW', 'w', 0x11],
		['KeyO', 'o', 0x18],
		['KeyN', 'n', 0x31],
		['KeyP', 'p', 0x19],
	];

	for (const [code, key, scancode] of combos) {
		const down = makeKeyEvent({ code, key, ctrlKey: true });
		const rDown = dispatchKeyDown(tracker, down.ev);
		assert.equal(rDown.handled, true, `${code} keydown should be handled`);
		assert.deepEqual(rDown.codes, [scancode], `${code} make scancode`);
		assert.equal(down.prevented, true, `${code} keydown must call preventDefault`);
		assert.equal(down.stopped, true, `${code} keydown must call stopPropagation`);

		const up = makeKeyEvent({ code, key, ctrlKey: true });
		const rUp = dispatchKeyUp(tracker, up.ev, true);
		assert.equal(rUp.handled, true, `${code} keyup should be handled`);
		assert.deepEqual(rUp.codes, [scancode | 0x80], `${code} break scancode`);
		assert.equal(up.prevented, true, `${code} keyup must call preventDefault`);
	}

	const ctrlUp = makeKeyEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: false });
	const rCtrlUp = dispatchKeyUp(tracker, ctrlUp.ev, true);
	assert.equal(rCtrlUp.handled, true);
	assert.deepEqual(rCtrlUp.codes, [0x9d]);
	assert.equal(tracker.hasHeldKeys(), false);
});

test('Ctrl+A synthesizes LCtrl (0x1D) if ControlLeft keydown occurred before focus', () => {
	const tracker = new VmKeyboardTracker();
	const down = makeKeyEvent({ code: 'KeyA', key: 'a', ctrlKey: true });
	const rDown = dispatchKeyDown(tracker, down.ev);
	assert.equal(rDown.handled, true);
	assert.deepEqual(rDown.codes, [0x1d, 0x1e]);
	assert.equal(down.prevented, true);

	// Release A after Ctrl is also released -> breaks both A and synthetic LCtrl
	const up = makeKeyEvent({ code: 'KeyA', key: 'a', ctrlKey: false });
	const rUp = dispatchKeyUp(tracker, up.ev, true);
	assert.equal(rUp.handled, true);
	assert.deepEqual(rUp.codes, [0x9e, 0x9d]);
	assert.equal(tracker.hasHeldKeys(), false);
});

test('Alt+F4 and Shift+Arrows emit exact PS/2 Set-1 make/break sequences and release on blur', () => {
	const tracker = new VmKeyboardTracker();

	// Alt+F4
	const altDown = makeKeyEvent({ code: 'AltLeft', key: 'Alt', altKey: true });
	assert.deepEqual(dispatchKeyDown(tracker, altDown.ev).codes, [0x38]);
	assert.equal(altDown.prevented, true);

	const f4Down = makeKeyEvent({ code: 'F4', key: 'F4', altKey: true });
	assert.deepEqual(dispatchKeyDown(tracker, f4Down.ev).codes, [0x3e]);
	assert.equal(f4Down.prevented, true);

	const f4Up = makeKeyEvent({ code: 'F4', key: 'F4', altKey: true });
	assert.deepEqual(dispatchKeyUp(tracker, f4Up.ev, true).codes, [0xbe]);

	const altUp = makeKeyEvent({ code: 'AltLeft', key: 'Alt', altKey: false });
	assert.deepEqual(dispatchKeyUp(tracker, altUp.ev, true).codes, [0xb8]);

	// Shift+ArrowLeft, Shift+ArrowRight, Shift+ArrowUp, Shift+ArrowDown
	const shiftDown = makeKeyEvent({ code: 'ShiftLeft', key: 'Shift', shiftKey: true });
	assert.deepEqual(dispatchKeyDown(tracker, shiftDown.ev).codes, [0x2a]);

	const arrows = [
		['ArrowLeft', 0x4b],
		['ArrowRight', 0x4d],
		['ArrowUp', 0x48],
		['ArrowDown', 0x50],
	];
	for (const [code, sc] of arrows) {
		const d = makeKeyEvent({ code, key: code, shiftKey: true });
		assert.deepEqual(dispatchKeyDown(tracker, d.ev).codes, [0xe0, sc]);
		assert.equal(d.prevented, true);
		const u = makeKeyEvent({ code, key: code, shiftKey: true });
		assert.deepEqual(dispatchKeyUp(tracker, u.ev, true).codes, [0xe0, sc | 0x80]);
	}

	// Blur / focus loss releases still-held ShiftLeft
	assert.deepEqual(tracker.releaseAll(), [0xaa]);
	assert.deepEqual(tracker.releaseAll(), []);
});

test('Host key and Ctrl+Alt passthrough do not leave guest modifiers stuck', () => {
	const tracker = new VmKeyboardTracker();
	// Configured Host Key (ControlRight) is ignored so runtime.ts handles Host+<key>
	const hostDown = makeKeyEvent({ code: 'ControlRight', key: 'Control', ctrlKey: true });
	const rHost = dispatchKeyDown(tracker, hostDown.ev, { hostKey: 'ControlRight' });
	assert.equal(rHost.handled, false);
	assert.deepEqual(rHost.codes, []);
	assert.equal(hostDown.prevented, false);

	// Pressing ControlLeft then AltLeft (Ctrl+Alt chord) releases held ControlLeft
	assert.deepEqual(
		dispatchKeyDown(tracker, makeKeyEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true }).ev).codes,
		[0x1d]
	);
	const ctrlAlt = makeKeyEvent({ code: 'AltLeft', key: 'Alt', ctrlKey: true, altKey: true });
	const rCtrlAlt = dispatchKeyDown(tracker, ctrlAlt.ev);
	assert.equal(rCtrlAlt.handled, false);
	assert.deepEqual(rCtrlAlt.codes, [0x9d]);
	assert.equal(tracker.hasHeldKeys(), false);
});

test('isEditableOrMenuTarget ignores .vo-window[role="dialog"] so VM windows receive keys', () => {
	class FakeHTMLElement {
		constructor(tagName, classes = [], role = null, parent = null) {
			this.tagName = tagName;
			this.isContentEditable = false;
			this.classList = { contains: (c) => classes.includes(c) };
			this.role = role;
			this.parent = parent;
		}
		closest(selector) {
			const parts = selector.split(',').map((s) => s.trim());
			let cur = this;
			while (cur) {
				for (const p of parts) {
					if (p === '[role="dialog"]' && cur.role === 'dialog') return cur;
					if (p === '[role="menu"]' && cur.role === 'menu') return cur;
					if (p.startsWith('.') && cur.classList.contains(p.slice(1))) return cur;
				}
				cur = cur.parent;
			}
			return null;
		}
	}
	globalThis.HTMLElement = FakeHTMLElement;
	const voWindow = new FakeHTMLElement('SECTION', ['vo-window', 'vo-active'], 'dialog');
	const vmScreen = new FakeHTMLElement('DIV', ['vibebox-screen'], null, voWindow);
	assert.equal(isEditableOrMenuTarget(vmScreen), false);

	const modalDialog = new FakeHTMLElement('DIV', ['vibebox-dialog'], 'dialog', voWindow);
	const btnInDialog = new FakeHTMLElement('BUTTON', [], null, modalDialog);
	assert.equal(isEditableOrMenuTarget(btnInDialog), true);

	const inputEl = new FakeHTMLElement('INPUT', [], null, voWindow);
	assert.equal(isEditableOrMenuTarget(inputEl), true);
});

test('Alt+Space, Alt+Tab, F2, and F5 emit clean PS/2 Set-1 scancodes with preventDefault', () => {
	const tracker = new VmKeyboardTracker();

	// Alt+Space (0x38 + 0x39)
	const altSpaceDown = makeKeyEvent({ code: 'Space', key: ' ', altKey: true });
	assert.deepEqual(dispatchKeyDown(tracker, altSpaceDown.ev).codes, [0x38, 0x39]);
	assert.equal(altSpaceDown.prevented, true);
	const altSpaceUp = makeKeyEvent({ code: 'Space', key: ' ', altKey: false });
	assert.deepEqual(dispatchKeyUp(tracker, altSpaceUp.ev, true).codes, [0xb9, 0xb8]);
	assert.equal(tracker.hasHeldKeys(), false);

	// Alt+Tab (0x38 + 0x0F)
	const altTabDown = makeKeyEvent({ code: 'Tab', key: 'Tab', altKey: true });
	assert.deepEqual(dispatchKeyDown(tracker, altTabDown.ev).codes, [0x38, 0x0f]);
	assert.equal(altTabDown.prevented, true);
	const altTabUp = makeKeyEvent({ code: 'Tab', key: 'Tab', altKey: false });
	assert.deepEqual(dispatchKeyUp(tracker, altTabUp.ev, true).codes, [0x8f, 0xb8]);
	assert.equal(tracker.hasHeldKeys(), false);

	// F2 (0x3C) and F5 (0x3F)
	for (const [code, sc] of [
		['F2', 0x3c],
		['F5', 0x3f],
	]) {
		const down = makeKeyEvent({ code, key: code });
		assert.deepEqual(dispatchKeyDown(tracker, down.ev).codes, [sc]);
		assert.equal(down.prevented, true);
		const up = makeKeyEvent({ code, key: code });
		assert.deepEqual(dispatchKeyUp(tracker, up.ev, true).codes, [sc | 0x80]);
		assert.equal(up.prevented, true);
	}
	assert.equal(tracker.hasHeldKeys(), false);
});

test('winMetaShortcutScancode forwards Win+Tab, Win+D, Win+L, Win+M, Win+X, Win+I, Win+Z, Win+V, Win+., and Win+Arrow PS/2 Set-1 sequences', () => {
	const expected = [
		['Tab', 'Tab', [0xe0, 0x5b, 0x0f, 0x8f, 0xe0, 0xdb]],
		['KeyD', 'd', [0xe0, 0x5b, 0x20, 0xa0, 0xe0, 0xdb]],
		['KeyL', 'l', [0xe0, 0x5b, 0x26, 0xa6, 0xe0, 0xdb]],
		['KeyM', 'm', [0xe0, 0x5b, 0x32, 0xb2, 0xe0, 0xdb]],
		['KeyX', 'x', [0xe0, 0x5b, 0x2d, 0xad, 0xe0, 0xdb]],
		['KeyI', 'i', [0xe0, 0x5b, 0x17, 0x97, 0xe0, 0xdb]],
		['KeyZ', 'z', [0xe0, 0x5b, 0x2c, 0xac, 0xe0, 0xdb]],
		['KeyV', 'v', [0xe0, 0x5b, 0x2f, 0xaf, 0xe0, 0xdb]],
		['Period', '.', [0xe0, 0x5b, 0x34, 0xb4, 0xe0, 0xdb]],
		['Digit1', '1', [0xe0, 0x5b, 0x02, 0x82, 0xe0, 0xdb]],
		['Digit2', '2', [0xe0, 0x5b, 0x03, 0x83, 0xe0, 0xdb]],
		['Digit3', '3', [0xe0, 0x5b, 0x04, 0x84, 0xe0, 0xdb]],
		['Digit4', '4', [0xe0, 0x5b, 0x05, 0x85, 0xe0, 0xdb]],
		['Digit5', '5', [0xe0, 0x5b, 0x06, 0x86, 0xe0, 0xdb]],
		['Digit6', '6', [0xe0, 0x5b, 0x07, 0x87, 0xe0, 0xdb]],
		['Digit7', '7', [0xe0, 0x5b, 0x08, 0x88, 0xe0, 0xdb]],
		['Digit8', '8', [0xe0, 0x5b, 0x09, 0x89, 0xe0, 0xdb]],
		['Digit9', '9', [0xe0, 0x5b, 0x0a, 0x8a, 0xe0, 0xdb]],
		['ArrowLeft', 'ArrowLeft', [0xe0, 0x5b, 0xe0, 0x4b, 0xe0, 0xcb, 0xe0, 0xdb]],
		['ArrowRight', 'ArrowRight', [0xe0, 0x5b, 0xe0, 0x4d, 0xe0, 0xcd, 0xe0, 0xdb]],
		['ArrowUp', 'ArrowUp', [0xe0, 0x5b, 0xe0, 0x48, 0xe0, 0xc8, 0xe0, 0xdb]],
		['ArrowDown', 'ArrowDown', [0xe0, 0x5b, 0xe0, 0x50, 0xe0, 0xd0, 0xe0, 0xdb]],
	];

	for (const [code, key, bytes] of expected) {
		const { ev } = makeKeyEvent({ code, key, metaKey: true });
		assert.deepEqual(winMetaShortcutScancode(ev), bytes, `Win+${code} scancodes`);

		// Must not match without Meta or when Ctrl/Alt/Shift are also held.
		assert.equal(winMetaShortcutScancode(makeKeyEvent({ code, key, metaKey: false }).ev), null);
		assert.equal(winMetaShortcutScancode(makeKeyEvent({ code, key, metaKey: true, ctrlKey: true }).ev), null);
		assert.equal(winMetaShortcutScancode(makeKeyEvent({ code, key, metaKey: true, altKey: true }).ev), null);
		assert.equal(winMetaShortcutScancode(makeKeyEvent({ code, key, metaKey: true, shiftKey: true }).ev), null);
	}

	assert.equal(winMetaShortcutScancode(makeKeyEvent({ code: 'KeyQ', key: 'q', metaKey: true }).ev), null);

	// Win+Shift+S (Screen Snip) emits LWin + LShift + S make/break; other Win+Shift+<key> return null.
	assert.deepEqual(
		winMetaShortcutScancode(makeKeyEvent({ code: 'KeyS', key: 'S', metaKey: true, shiftKey: true }).ev),
		[0xe0, 0x5b, 0x2a, 0x1f, 0x9f, 0xaa, 0xe0, 0xdb]
	);
	assert.equal(
		winMetaShortcutScancode(makeKeyEvent({ code: 'KeyS', key: 'S', metaKey: true, shiftKey: true, ctrlKey: true }).ev),
		null
	);
	assert.equal(
		winMetaShortcutScancode(makeKeyEvent({ code: 'KeyS', key: 'S', metaKey: true, shiftKey: true, altKey: true }).ev),
		null
	);
	assert.equal(
		winMetaShortcutScancode(makeKeyEvent({ code: 'KeyD', key: 'D', metaKey: true, shiftKey: true }).ev),
		null
	);
});

test('printScreenShortcutScancode forwards PrintScreen, Alt+PrintScreen, and Win+PrintScreen PS/2 Set-1 sequences', () => {
	assert.deepEqual(
		printScreenShortcutScancode(makeKeyEvent({ code: 'PrintScreen', key: 'PrintScreen' }).ev),
		[0xe0, 0x37, 0xe0, 0xb7]
	);
	assert.deepEqual(
		printScreenShortcutScancode(makeKeyEvent({ code: 'PrintScreen', key: 'PrintScreen', altKey: true }).ev),
		[0x38, 0xe0, 0x37, 0xe0, 0xb7, 0xb8]
	);
	assert.deepEqual(
		printScreenShortcutScancode(makeKeyEvent({ code: 'PrintScreen', key: 'PrintScreen', metaKey: true }).ev),
		[0xe0, 0x5b, 0xe0, 0x37, 0xe0, 0xb7, 0xe0, 0xdb]
	);

	assert.equal(
		printScreenShortcutScancode(makeKeyEvent({ code: 'PrintScreen', key: 'PrintScreen', ctrlKey: true }).ev),
		null
	);
	assert.equal(
		printScreenShortcutScancode(makeKeyEvent({ code: 'PrintScreen', key: 'PrintScreen', shiftKey: true }).ev),
		null
	);
	assert.equal(
		printScreenShortcutScancode(
			makeKeyEvent({ code: 'PrintScreen', key: 'PrintScreen', altKey: true, metaKey: true }).ev
		),
		null
	);
	assert.equal(printScreenShortcutScancode(makeKeyEvent({ code: 'KeyP', key: 'p' }).ev), null);
});

test('ctrlShiftEscShortcutScancode forwards Ctrl+Shift+Escape PS/2 Set-1 sequence only for exact modifier combination', () => {
	const match = makeKeyEvent({ code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true });
	assert.deepEqual(ctrlShiftEscShortcutScancode(match.ev), [0x1d, 0x2a, 0x01, 0x81, 0xaa, 0x9d]);

	assert.equal(ctrlShiftEscShortcutScancode(makeKeyEvent({ code: 'Escape', key: 'Escape', ctrlKey: true }).ev), null);
	assert.equal(ctrlShiftEscShortcutScancode(makeKeyEvent({ code: 'Escape', key: 'Escape', shiftKey: true }).ev), null);
	assert.equal(
		ctrlShiftEscShortcutScancode(makeKeyEvent({ code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true, altKey: true }).ev),
		null
	);
	assert.equal(
		ctrlShiftEscShortcutScancode(makeKeyEvent({ code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true, metaKey: true }).ev),
		null
	);
	assert.equal(ctrlShiftEscShortcutScancode(makeKeyEvent({ code: 'KeyE', key: 'E', ctrlKey: true, shiftKey: true }).ev), null);
});

test('altSpaceShortcutScancode forwards Alt+Space PS/2 Set-1 sequence only for exact modifier combination', () => {
	const match = makeKeyEvent({ code: 'Space', key: ' ', altKey: true });
	assert.deepEqual(altSpaceShortcutScancode(match.ev), [0x38, 0x39, 0xb9, 0xb8]);

	assert.equal(altSpaceShortcutScancode(makeKeyEvent({ code: 'Space', key: ' ' }).ev), null);
	assert.equal(altSpaceShortcutScancode(makeKeyEvent({ code: 'Space', key: ' ', altKey: true, ctrlKey: true }).ev), null);
	assert.equal(altSpaceShortcutScancode(makeKeyEvent({ code: 'Space', key: ' ', altKey: true, metaKey: true }).ev), null);
	assert.equal(altSpaceShortcutScancode(makeKeyEvent({ code: 'Space', key: ' ', altKey: true, shiftKey: true }).ev), null);
	assert.equal(altSpaceShortcutScancode(makeKeyEvent({ code: 'KeyA', key: 'a', altKey: true }).ev), null);
});

test('isCtrlAltDelChord and sendSpacedCtrlAltDel emit spaced PS/2 Set-1 make/hold/break without stuck modifiers', async () => {
	assert.equal(isCtrlAltDelChord(makeKeyEvent({ code: 'Delete', key: 'Delete', ctrlKey: true, altKey: true }).ev), true);
	assert.equal(isCtrlAltDelChord(makeKeyEvent({ code: 'Delete', key: 'Delete', ctrlKey: true, altKey: true, shiftKey: true }).ev), false);
	assert.equal(isCtrlAltDelChord(makeKeyEvent({ code: 'Delete', key: 'Delete', ctrlKey: true, altKey: true, metaKey: true }).ev), false);
	assert.equal(isCtrlAltDelChord(makeKeyEvent({ code: 'Delete', key: 'Delete', ctrlKey: true }).ev), false);
	assert.equal(isCtrlAltDelChord(makeKeyEvent({ code: 'Backspace', key: 'Backspace', ctrlKey: true, altKey: true }).ev), false);

	const batches = [];
	await sendSpacedCtrlAltDel((codes) => {
		batches.push({ codes, at: performance.now() });
	}, 15);
	assert.equal(batches.length, 2);
	assert.deepEqual(batches[0].codes, [...CTRL_ALT_DEL_MAKE_SCANCODES]);
	assert.deepEqual(batches[1].codes, [...CTRL_ALT_DEL_BREAK_SCANCODES]);
	assert.ok(batches[1].at - batches[0].at >= 10);
});

test('UsbHidTablet leaves kbModifiers === 0 after Ctrl+Alt+Del make/break so subsequent typing is unmodified', () => {
	const usb = new UsbHidTablet();
	for (const sc of CTRL_ALT_DEL_MAKE_SCANCODES) {
		usb.injectUsbKeyScancode(sc);
	}
	assert.deepEqual(Array.from(usb.getKeyboardReportBytes()), [0x05, 0x00, 0x4c, 0x00, 0x00, 0x00, 0x00, 0x00]);

	for (const sc of CTRL_ALT_DEL_BREAK_SCANCODES) {
		usb.injectUsbKeyScancode(sc);
	}
	assert.deepEqual(Array.from(usb.getKeyboardReportBytes()), [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
	assert.equal(usb.exportState().kbModifiers, 0);
	assert.deepEqual(usb.exportState().kbPressedKeys, []);

	// Typing 'A' after Ctrl+Alt+Del must have zero leftover Ctrl/Alt modifier bits.
	usb.injectUsbKeyScancode(0x1e);
	assert.deepEqual(Array.from(usb.getKeyboardReportBytes()), [0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00]);
	usb.injectUsbKeyScancode(0x9e);
	assert.deepEqual(Array.from(usb.getKeyboardReportBytes()), [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
});

test('VibeDosSession.focus and sendCtrlAltDel re-enable keyboardEnabled and restore focus away from keybar/menu', async () => {
	const posted = [];
	let iframeFocused = false;
	const fakeSession = Object.create(VibeDosSession.prototype);
	fakeSession.destroyed = false;
	fakeSession.port = {
		postMessage(msg) {
			posted.push(msg);
		},
	};
	fakeSession.iframe = {
		focus() {
			iframeFocused = true;
		},
	};
	fakeSession.focused = false;
	fakeSession.keyboardEnabled = false;
	fakeSession.pendingBareMeta = null;
	fakeSession.parentKeyTracker = new VmKeyboardTracker();
	// Simulate a held ControlLeft in parent tracker before Ctrl+Alt+Del.
	fakeSession.parentKeyTracker.handleKeyDown(makeKeyEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true }).ev);

	await fakeSession.sendCtrlAltDel();

	assert.equal(fakeSession.keyboardEnabled, true);
	assert.equal(fakeSession.focused, true);
	assert.equal(iframeFocused, true);
	assert.equal(fakeSession.parentKeyTracker.hasHeldKeys(), false);
	assert.deepEqual(
		posted.filter((m) => m.type === 'scancodes' || m.type === 'send-scancodes'),
		[
			{ type: 'scancodes', codes: [0x9d] },
			{ type: 'send-scancodes', codes: [...CTRL_ALT_DEL_MAKE_SCANCODES] },
			{ type: 'send-scancodes', codes: [...CTRL_ALT_DEL_BREAK_SCANCODES] },
		]
	);
	assert.ok(
		posted.some((m) => m.type === 'set-input' && m.focused === true && m.keyboard === true),
		'focus() must re-enable keyboard input in vibeDosHost'
	);
});

test('isEditableOrMenuTarget treats GTK menubar/popup and soft keybar as menu/UI targets', () => {
	class FakeTarget {
		constructor(classes = [], role = null, parent = null) {
			this.tagName = 'DIV';
			this.isContentEditable = false;
			this.classList = { contains: (c) => classes.includes(c) };
			this.role = role;
			this.parent = parent;
		}
		closest(selector) {
			const parts = selector.split(',').map((s) => s.trim());
			let cur = this;
			while (cur) {
				for (const p of parts) {
					if (p === '[role="menu"]' && cur.role === 'menu') return cur;
					if (p.startsWith('.') && cur.classList.contains(p.slice(1))) return cur;
				}
				cur = cur.parent;
			}
			return null;
		}
	}
	const prevHtmlElem = globalThis.HTMLElement;
	globalThis.HTMLElement = FakeTarget;
	try {
		const gtkMenu = new FakeTarget(['vo-gtk-menu'], 'menu');
		const gtkMenuItem = new FakeTarget(['vo-gtk-menuitem'], null, gtkMenu);
		const keybar = new FakeTarget(['vibebox-keybar']);
		const keyCadBtn = new FakeTarget(['vqt-pushbutton'], null, keybar);
		assert.equal(isEditableOrMenuTarget(gtkMenuItem), true);
		assert.equal(isEditableOrMenuTarget(keyCadBtn), true);
	} finally {
		globalThis.HTMLElement = prevHtmlElem;
	}
});

test('Alt+F4 synthesizes LAlt make/break cleanly when Alt was held before focus', () => {
	const tracker = new VmKeyboardTracker();
	const f4Down = makeKeyEvent({ code: 'F4', key: 'F4', altKey: true });
	const rDown = dispatchKeyDown(tracker, f4Down.ev);
	assert.equal(rDown.handled, true);
	assert.deepEqual(rDown.codes, [0x38, 0x3e]);
	assert.equal(f4Down.prevented, true);
	assert.equal(f4Down.stopped, true);

	const f4Up = makeKeyEvent({ code: 'F4', key: 'F4', altKey: false });
	const rUp = dispatchKeyUp(tracker, f4Up.ev, true);
	assert.equal(rUp.handled, true);
	assert.deepEqual(rUp.codes, [0xbe, 0xb8]);
	assert.equal(tracker.hasHeldKeys(), false);
});
