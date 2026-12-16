// Message protocol between the main thread (v86WorkerClient.ts) and the v86 Worker
// (v86Worker.ts), plus the pure helpers both sides share. No DOM access in this file.

import { V86VextBlockBuffer } from './v86Vext';

export type V86Backend = 'v86' | 'v86_64' | 'v64';

const V86_STATE_MAGIC_I32 = -2039052682; // 0x86767376
const V86_STATE_VERSION = 6;
const ZSTD_MAGIC_U32 = 0xfd2fb528;

/** Checks whether `buf` has a valid uncompressed v86 state header or zstd frame header. */
export function isValidV86StateBuffer(buf: unknown): buf is ArrayBuffer {
	if (!(buf instanceof ArrayBuffer) || buf.byteLength < 4) return false;
	const view = new DataView(buf);
	if (view.getUint32(0, true) === ZSTD_MAGIC_U32) return true;
	return buf.byteLength >= 16 && view.getInt32(0, true) === V86_STATE_MAGIC_I32 && view.getInt32(4, true) === V86_STATE_VERSION;
}

export interface V86WorkerVextDisk {
	__vext: true;
	url: string;
	size: number;
}

/** Structured-clonable form of V86Options: no DOM nodes, no class instances. */
export type V86WorkerOptions = Record<string, unknown>;

export type V86WorkerRequest =
	| { type: 'init'; id: number; libUrl: string; backend: V86Backend; options: V86WorkerOptions }
	| { type: 'call'; id: number; method: V86WorkerMethod; args: unknown[] }
	| { type: 'scancodes'; codes: number[] }
	| { type: 'bus'; event: string; data: unknown }
	| { type: 'ackFrame' };

export type V86WorkerMethod =
	| 'run'
	| 'stop'
	| 'restart'
	| 'destroy'
	| 'save_state'
	| 'restore_state'
	| 'keyboard_send_text'
	| 'keyboard_set_status'
	| 'mouse_set_status'
	| 'serial0_send'
	| 'set_volume'
	| 'destroy_network';

export type V86WorkerResponse =
	| { type: 'result'; id: number; ok: true; value?: unknown }
	| { type: 'result'; id: number; ok: false; error: string }
	| { type: 'event'; event: string; data: unknown }
	| { type: 'frame'; x: number; y: number; w: number; h: number; data: ArrayBuffer }
	| { type: 'size'; graphical: boolean; w: number; h: number; cols?: number; rows?: number }
	| { type: 'text'; cols: number; rows: number; cells: Int32Array; cursorRow: number; cursorCol: number; cursorVisible: boolean }
	| { type: 'stats'; instructions: number };

/** Events the worker forwards from the v86 bus to the main thread session. */
export const V86_FORWARDED_EVENTS = [
	'download-progress',
	'download-error',
	'emulator-loaded',
	'emulator-ready',
	'emulator-started',
	'emulator-stopped',
	'serial0-output-byte',
	'mouse-enable',
	'vmware-absolute-mouse',
	'ide-read-start',
	'ide-write-end',
	'net0-send',
	'eth-receive-end',
	'screen-set-size-graphical',
	'screen-set-size-text',
] as const;

function absolute(url: string, base?: string): string {
	try {
		return new URL(url, base ?? (typeof location !== 'undefined' ? location.href : undefined)).href;
	} catch {
		return url;
	}
}

function serializeDrive(drive: unknown, base?: string): unknown {
	if (!drive || typeof drive !== 'object') return drive;
	if (drive instanceof V86VextBlockBuffer) {
		return { __vext: true, url: absolute(drive.url, base), size: drive.byteLength } satisfies V86WorkerVextDisk;
	}
	const d = drive as { url?: string };
	if (typeof d.url === 'string') return { ...d, url: absolute(d.url, base) };
	return drive;
}

/**
 * Turn V86Options into something postMessage can clone. Relative URLs are made absolute because
 * a worker resolves them against its own script URL, and vext disks become descriptors the
 * worker rebuilds into V86VextBlockBuffer.
 */
export function serializeV86Options(options: object, base?: string): { options: V86WorkerOptions; transfer: Transferable[] } {
	const src = options as Record<string, unknown>;
	const out: V86WorkerOptions = {};
	const transfer: Transferable[] = [];
	for (const [key, value] of Object.entries(src)) {
		if (key === 'screen_container' || typeof value === 'function') continue;
		if (key === 'hda' || key === 'cdrom' || key === 'fda') {
			out[key] = serializeDrive(value, base);
		} else if (key === 'bios' || key === 'vga_bios') {
			const b = value as { url?: string };
			out[key] = typeof b?.url === 'string' ? { ...b, url: absolute(b.url, base) } : value;
		} else if (key === 'wasm_path' && typeof value === 'string') {
			out[key] = absolute(value, base);
		} else if (key === 'initial_state') {
			const st = value as { buffer?: ArrayBuffer; url?: string };
			if (st?.buffer instanceof ArrayBuffer) {
				// copied, not transferred: the page keeps its buffer for the main-thread fallback
				out[key] = { buffer: st.buffer };
			} else if (typeof st?.url === 'string') {
				out[key] = { url: absolute(st.url, base) };
			}
		} else {
			out[key] = value;
		}
	}
	// the worker has no DOM: v86 must not build keyboard or mouse adapters, the page forwards input
	out.disable_keyboard = true;
	out.disable_mouse = true;
	return { options: out, transfer };
}

/** KeyboardEvent.code to set 1 scancode. Values above 0xFF carry the 0xE0 prefix in the high byte. */
export const KEY_CODE_TO_SCANCODE: Readonly<Record<string, number>> = Object.freeze({
	Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07,
	Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e,
	Tab: 0x0f, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16,
	KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c,
	ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23,
	KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a,
	Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32,
	Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38,
	Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41,
	F8: 0x42, F9: 0x43, F10: 0x44, NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48,
	Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e,
	Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, IntlBackslash: 0x56,
	F11: 0x57, F12: 0x58,
	NumpadEnter: 0xe01c, ControlRight: 0xe01d, NumpadDivide: 0xe035, AltRight: 0xe038, Home: 0xe047,
	ArrowUp: 0xe048, PageUp: 0xe049, ArrowLeft: 0xe04b, ArrowRight: 0xe04d, End: 0xe04f,
	ArrowDown: 0xe050, PageDown: 0xe051, Insert: 0xe052, Delete: 0xe053, MetaLeft: 0xe05b,
	MetaRight: 0xe05c, ContextMenu: 0xe05d,
});

/** Scancode byte sequence for a key press or release, or null for an unmapped key. */
export function scancodesForKey(code: string, down: boolean): number[] | null {
	const sc = KEY_CODE_TO_SCANCODE[code];
	if (sc === undefined) return null;
	const low = (down ? sc : sc | 0x80) & 0xff;
	return sc > 0xff ? [0xe0, low] : [low];
}

const TEXT_BASE = "abcdefghijklmnopqrstuvwxyz1234567890-=[];'`\\,./ \t\n";
const TEXT_BASE_CODES = [
	'KeyA', 'KeyB', 'KeyC', 'KeyD', 'KeyE', 'KeyF', 'KeyG', 'KeyH', 'KeyI', 'KeyJ', 'KeyK', 'KeyL', 'KeyM',
	'KeyN', 'KeyO', 'KeyP', 'KeyQ', 'KeyR', 'KeyS', 'KeyT', 'KeyU', 'KeyV', 'KeyW', 'KeyX', 'KeyY', 'KeyZ',
	'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
	'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote', 'Backquote', 'Backslash',
	'Comma', 'Period', 'Slash', 'Space', 'Tab', 'Enter',
];

/** Scancodes that type `text` on a US layout (the worker has no keyboard adapter to do it). */
export function scancodesForText(text: string): number[] {
	const out: number[] = [];
	const press = (code: string, shift: boolean): void => {
		if (shift) out.push(...(scancodesForKey('ShiftLeft', true) ?? []));
		out.push(...(scancodesForKey(code, true) ?? []), ...(scancodesForKey(code, false) ?? []));
		if (shift) out.push(...(scancodesForKey('ShiftLeft', false) ?? []));
	};
	for (const ch of text) {
		const lower = ch.toLowerCase();
		const base = ch === '\r' ? '\n' : ch;
		let idx = TEXT_BASE.indexOf(base);
		if (idx >= 0) {
			press(TEXT_BASE_CODES[idx], false);
			continue;
		}
		if (lower !== ch && (idx = TEXT_BASE.indexOf(lower)) >= 0 && idx < 26) {
			press(TEXT_BASE_CODES[idx], true);
			continue;
		}
		const baseChar = SHIFT_PAIRS[ch];
		if (baseChar) press(TEXT_BASE_CODES[TEXT_BASE.indexOf(baseChar)], true);
	}
	return out;
}

const SHIFT_PAIRS: Readonly<Record<string, string>> = Object.freeze({
	'!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
	_: '-', '+': '=', '{': '[', '}': ']', ':': ';', '"': "'", '~': '`', '|': '\\', '<': ',', '>': '.', '?': '/',
});
