// Shared PS/2 Set-1 keyboard state tracker for browser-hosted vibeBox VM sessions
// (vibeRustEngine, vibeDosHost, vibeDosBridge, and nativeSession).
// Keeps guest modifier state synchronized with host KeyboardEvent flags so chords like
// Ctrl+A, Ctrl+C/V/X/Z/S/F, Alt+F4, and Shift+Arrows always deliver exact make/break sequences
// without leaving modifiers stuck on focus loss or host shortcut passthrough.

export const VIBEDOS_MODIFIER_CODES: ReadonlySet<string> = new Set([
	'ShiftLeft',
	'ShiftRight',
	'ControlLeft',
	'ControlRight',
	'AltLeft',
	'AltRight',
]);

// DOM KeyboardEvent.code -> PC AT Set-1 make scancode.
// Values with high byte 0xE0 are extended keys and must be emitted as [0xE0, low] on make
// and [0xE0, low | 0x80] on break.
export const DOM_CODE_TO_SCANCODE: Readonly<Record<string, number>> = {
	Escape: 0x01,
	Digit1: 0x02,
	Digit2: 0x03,
	Digit3: 0x04,
	Digit4: 0x05,
	Digit5: 0x06,
	Digit6: 0x07,
	Digit7: 0x08,
	Digit8: 0x09,
	Digit9: 0x0a,
	Digit0: 0x0b,
	Minus: 0x0c,
	Equal: 0x0d,
	Backspace: 0x0e,
	Tab: 0x0f,
	KeyQ: 0x10,
	KeyW: 0x11,
	KeyE: 0x12,
	KeyR: 0x13,
	KeyT: 0x14,
	KeyY: 0x15,
	KeyU: 0x16,
	KeyI: 0x17,
	KeyO: 0x18,
	KeyP: 0x19,
	BracketLeft: 0x1a,
	BracketRight: 0x1b,
	Enter: 0x1c,
	NumpadEnter: 0xe01c,
	ControlLeft: 0x1d,
	ControlRight: 0xe01d,
	KeyA: 0x1e,
	KeyS: 0x1f,
	KeyD: 0x20,
	KeyF: 0x21,
	KeyG: 0x22,
	KeyH: 0x23,
	KeyJ: 0x24,
	KeyK: 0x25,
	KeyL: 0x26,
	Semicolon: 0x27,
	Quote: 0x28,
	Backquote: 0x29,
	ShiftLeft: 0x2a,
	Backslash: 0x2b,
	KeyZ: 0x2c,
	KeyX: 0x2d,
	KeyC: 0x2e,
	KeyV: 0x2f,
	KeyB: 0x30,
	KeyN: 0x31,
	KeyM: 0x32,
	Comma: 0x33,
	Period: 0x34,
	Slash: 0x35,
	ShiftRight: 0x36,
	NumpadMultiply: 0x37,
	AltLeft: 0x38,
	AltRight: 0xe038,
	Space: 0x39,
	CapsLock: 0x3a,
	F1: 0x3b,
	F2: 0x3c,
	F3: 0x3d,
	F4: 0x3e,
	F5: 0x3f,
	F6: 0x40,
	F7: 0x41,
	F8: 0x42,
	F9: 0x43,
	F10: 0x44,
	NumLock: 0x45,
	ScrollLock: 0x46,
	Home: 0xe047,
	ArrowUp: 0xe048,
	PageUp: 0xe049,
	NumpadSubtract: 0x4a,
	ArrowLeft: 0xe04b,
	ArrowRight: 0xe04d,
	NumpadAdd: 0x4e,
	End: 0xe04f,
	ArrowDown: 0xe050,
	PageDown: 0xe051,
	Insert: 0xe052,
	Delete: 0xe053,
	Numpad0: 0x52,
	Numpad1: 0x4f,
	Numpad2: 0x50,
	Numpad3: 0x51,
	Numpad4: 0x4b,
	Numpad5: 0x4c,
	Numpad6: 0x4d,
	Numpad7: 0x47,
	Numpad8: 0x48,
	Numpad9: 0x49,
	NumpadDecimal: 0x53,
	NumpadDivide: 0xe035,
	IntlBackslash: 0x56,
	F11: 0x57,
	F12: 0x58,
	MetaLeft: 0xe05b,
	MetaRight: 0xe05c,
	ContextMenu: 0xe05d,
};

export function domCodeToPs2Scancodes(code: string, isBreak = false): number[] | null {
	const raw = DOM_CODE_TO_SCANCODE[code];
	if (raw === undefined) return null;
	const low = (raw & 0xff) | (isBreak ? 0x80 : 0);
	if ((raw & 0xff00) === 0xe000) {
		return [0xe0, low];
	}
	return [low];
}

export interface KeyboardEventLike {
	code: string;
	key: string;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	repeat?: boolean;
	isComposing?: boolean;
	keyCode?: number;
	preventDefault?: () => void;
	stopPropagation?: () => void;
}

export interface KeyHandleResult {
	/** True if this key event belongs to the guest and should suppress browser/desktop defaults. */
	handled: boolean;
	/** Ordered PS/2 Set-1 scancode bytes to deliver to the guest. */
	codes: number[];
}

export const CTRL_ALT_DEL_MAKE_SCANCODES: readonly number[] = [0x1d, 0x38, 0xe0, 0x53];
export const CTRL_ALT_DEL_BREAK_SCANCODES: readonly number[] = [0xe0, 0xd3, 0xb8, 0x9d];
export const CTRL_ALT_DEL_HOLD_MS = 40;

export function isCtrlAltDelChord(event: KeyboardEventLike): boolean {
	return (
		event.ctrlKey &&
		event.altKey &&
		!event.metaKey &&
		!event.shiftKey &&
		(event.code === 'Delete' || event.key === 'Delete')
	);
}

/**
 * Delivers Ctrl+Alt+Del with a hold gap between make and break scancodes so PS/2 and
 * USB HID guests register the SAS chord and always see the modifier releases afterwards.
 */
export async function sendSpacedCtrlAltDel(
	sendScancodes: (codes: number[]) => Promise<void> | void,
	holdMs = CTRL_ALT_DEL_HOLD_MS
): Promise<void> {
	await sendScancodes([...CTRL_ALT_DEL_MAKE_SCANCODES]);
	try {
		await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, holdMs)));
	} finally {
		await sendScancodes([...CTRL_ALT_DEL_BREAK_SCANCODES]);
	}
}

export interface KeyHandleOptions {
	/** Host key DOM code (e.g. 'ControlRight') reserved for VirtualBox Host+<key> shortcuts. */
	hostKey?: string;
	/** Allow Ctrl+Alt+* and Meta+* to pass through to the host desktop (releasing held guest keys). */
	passthroughHostChords?: boolean;
}

export class VmKeyboardTracker {
	private readonly heldModifiers = new Set<string>();
	private readonly syntheticModifiers = new Set<string>();
	private readonly heldKeys = new Set<string>();

	clear(): void {
		this.heldModifiers.clear();
		this.syntheticModifiers.clear();
		this.heldKeys.clear();
	}

	hasHeldKeys(): boolean {
		return this.heldKeys.size > 0 || this.heldModifiers.size > 0;
	}

	releaseAll(): number[] {
		if (this.heldKeys.size === 0 && this.heldModifiers.size === 0) {
			this.syntheticModifiers.clear();
			return [];
		}
		const codes: number[] = [];
		for (const code of Array.from(this.heldKeys)) {
			const brk = domCodeToPs2Scancodes(code, true);
			if (brk) codes.push(...brk);
		}
		for (const code of Array.from(this.heldModifiers)) {
			const brk = domCodeToPs2Scancodes(code, true);
			if (brk) codes.push(...brk);
		}
		this.clear();
		return codes;
	}

	private syncModifierGroup(
		out: number[],
		active: boolean,
		leftCode: string,
		rightCode: string
	): void {
		const leftHeld = this.heldModifiers.has(leftCode);
		const rightHeld = this.heldModifiers.has(rightCode);
		if (active) {
			if (!leftHeld && !rightHeld) {
				this.heldModifiers.add(leftCode);
				this.syntheticModifiers.add(leftCode);
				const make = domCodeToPs2Scancodes(leftCode, false);
				if (make) out.push(...make);
			}
		} else {
			if (leftHeld) {
				this.heldModifiers.delete(leftCode);
				this.syntheticModifiers.delete(leftCode);
				const brk = domCodeToPs2Scancodes(leftCode, true);
				if (brk) out.push(...brk);
			}
			if (rightHeld) {
				this.heldModifiers.delete(rightCode);
				this.syntheticModifiers.delete(rightCode);
				const brk = domCodeToPs2Scancodes(rightCode, true);
				if (brk) out.push(...brk);
			}
		}
	}

	private releaseSyntheticModifiers(out: number[], event?: KeyboardEventLike): void {
		for (const code of Array.from(this.syntheticModifiers)) {
			const stillDown =
				event &&
				(((code === 'ShiftLeft' || code === 'ShiftRight') && event.shiftKey) ||
					((code === 'ControlLeft' || code === 'ControlRight') && event.ctrlKey) ||
					((code === 'AltLeft' || code === 'AltRight') && event.altKey));
			if (stillDown) continue;
			this.syntheticModifiers.delete(code);
			this.heldModifiers.delete(code);
			const brk = domCodeToPs2Scancodes(code, true);
			if (brk) out.push(...brk);
		}
	}

	handleKeyDown(event: KeyboardEventLike, options: KeyHandleOptions = {}): KeyHandleResult {
		if (event.isComposing || event.keyCode === 229) {
			return { handled: false, codes: [] };
		}
		if (options.hostKey && event.code === options.hostKey) {
			return { handled: false, codes: [] };
		}
		if (options.passthroughHostChords !== false && (event.metaKey || (event.ctrlKey && event.altKey))) {
			return { handled: false, codes: this.releaseAll() };
		}
		const scancodes = domCodeToPs2Scancodes(event.code, false);
		if (!scancodes) {
			return { handled: false, codes: [] };
		}

		if (VIBEDOS_MODIFIER_CODES.has(event.code)) {
			if (event.repeat) {
				return { handled: true, codes: [] };
			}
			this.syntheticModifiers.delete(event.code);
			this.heldModifiers.add(event.code);
			return { handled: true, codes: scancodes };
		}

		const codes: number[] = [];
		this.syncModifierGroup(codes, event.shiftKey, 'ShiftLeft', 'ShiftRight');
		this.syncModifierGroup(codes, event.ctrlKey, 'ControlLeft', 'ControlRight');
		this.syncModifierGroup(codes, event.altKey, 'AltLeft', 'AltRight');
		this.heldKeys.add(event.code);
		codes.push(...scancodes);
		return { handled: true, codes };
	}

	handleKeyUp(
		event: KeyboardEventLike,
		active: boolean,
		options: KeyHandleOptions = {}
	): KeyHandleResult {
		if (options.hostKey && event.code === options.hostKey) {
			return { handled: false, codes: [] };
		}
		const wasHeldModifier = this.heldModifiers.has(event.code);
		const wasHeldKey = this.heldKeys.has(event.code);
		const scancodes = domCodeToPs2Scancodes(event.code, true);
		const passthrough =
			options.passthroughHostChords !== false && (event.metaKey || (event.ctrlKey && event.altKey));

		// Always emit break scancodes for keys whose make was sent, even if focus or Ctrl+Alt changed mid-chord.
		if (!active || passthrough) {
			if ((wasHeldModifier || wasHeldKey) && scancodes) {
				this.heldModifiers.delete(event.code);
				this.syntheticModifiers.delete(event.code);
				this.heldKeys.delete(event.code);
				return { handled: false, codes: scancodes };
			}
			return { handled: false, codes: [] };
		}

		if (!scancodes) {
			return { handled: false, codes: [] };
		}

		if (VIBEDOS_MODIFIER_CODES.has(event.code)) {
			this.heldModifiers.delete(event.code);
			this.syntheticModifiers.delete(event.code);
			return { handled: true, codes: scancodes };
		}

		this.heldKeys.delete(event.code);
		const codes: number[] = [...scancodes];
		this.releaseSyntheticModifiers(codes, event);
		return { handled: true, codes };
	}
}

export function isEditableOrMenuTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (target.isContentEditable) return true;
	if (
		target.closest(
			'[role="menu"], .vo-gtk-menu, .vo-gtk-menubar, .vibebox-dialog, .vibebox-menu, .vibebox-menu-popup, .vibebox-popup, .vibebox-keybar, .context-menu, .app-menu, .menu-popup'
		)
	) {
		return true;
	}
	// Every vibeOS desktop window (.vo-window) carries role="dialog"; only treat non-window
	// modal dialogs (or dialogs outside a VM window) as blocking guest keyboard input.
	const dlg = target.closest('[role="dialog"]');
	if (dlg && !dlg.classList.contains('vo-window')) {
		return true;
	}
	return false;
}
