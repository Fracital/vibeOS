// Mouse input and cursor shape for a vibeDOS RS machine, in its machine Worker (vibeRustWorker.ts).
// Guest RAM lives in vibe-core's linear memory, so the TypeScript engine's readers and writers of
// guest kernel state run unchanged on a Uint8Array view of it: GuestKernelMouseSync writes the host
// pointer into the guest's own cursor position (USER.EXE ptCursor, win32k gptCursorAsync) and sends
// a one-count PS/2 nudge so USER or win32k moves, redraws and sends WM_MOUSEMOVE; the cursor states
// read which cursor the guest shows (system cursor name per era, or a Win16/9x CURSORSHAPE image).
import { GuestKernelMouseSync, type GuestMouseMachineLike } from './core/guestMouseSync';
import {
	NT4_LOGICAL_CURSOR_LAYOUT,
	NtGuestCursorState,
	NtLogicalCursorState,
	WIN2K_LOGICAL_CURSOR_LAYOUT,
	XP_CURSOR_LAYOUT,
} from './core/guestCursorState';

export interface RustPointerCore {
	ram(): Uint8Array;
	screen(): { width: number; height: number };
	reg(which: number): number;
	halted(): boolean;
	wake(): void;
	mouseDelta(dx: number, dy: number, buttons: number): void;
	mouseAbs?(x: number, y: number, buttons: number): void;
	setPos?(x: number, y: number): void;
	wheel(notches: number, buttons: number): boolean;
}

export type RustCursorReport =
	| { type: 'cursorShape'; set: string; name: string | null; hidden: boolean }
	| { type: 'cursorImage'; id: number; width: number; height: number; hotX: number; hotY: number; rgba: Uint8Array | null }
	| { type: 'cursorGuestOwned'; active: boolean };

// vibe_cpu_reg indices
const REG_CR3 = 1;
const REG_CR4 = 2;
const REG_EIP = 3;

export class RustGuestPointer {
	private readonly sync = new GuestKernelMouseSync();
	private readonly xpCursor = new NtGuestCursorState();
	private readonly ntCursor = new NtLogicalCursorState();
	private lastX: number | null = null;
	private lastY: number | null = null;
	private lastButtons = 0;
	private lastShapeKey = '';
	private lastGuestOwned: boolean | null = null;
	private hostDomCursorActive = true;
	private readonly machine: GuestMouseMachineLike;

	constructor(private readonly core: RustPointerCore) {
		const c = core;
		this.machine = {
			get memory() {
				return { ram: c.ram() };
			},
			cpu: {
				get halted() {
					return c.halted();
				},
				set halted(v: boolean) {
					if (!v) c.wake();
				},
			},
			getScreenSize: () => c.screen(),
			moveMouseDelta: (dx, dy, buttons) => c.mouseDelta(dx, dy, buttons),
		};
	}

	reset(): void {
		this.sync.reset();
		this.xpCursor.reset();
		this.ntCursor.reset();
		this.lastX = null;
		this.lastY = null;
		this.lastButtons = 0;
		this.lastShapeKey = '';
		this.lastGuestOwned = null;
	}

	setHostDomCursorActive(active: boolean): void {
		const next = Boolean(active);
		if (this.hostDomCursorActive === next) return;
		this.hostDomCursorActive = next;
		if (!next && this.ntCursor.isLocated()) {
			this.ntCursor.restoreSystemCursors(this.core.ram(), this.core.reg(REG_CR4));
		}
	}

	// the host pointer at guest pixel (x, y) with PS/2 button bits
	pointer(x: number, y: number, buttons: number): void {
		const { width, height } = this.core.screen();
		if (width <= 0 || height <= 0) return;
		const tx = Math.max(0, Math.min(width - 1, Math.round(x)));
		const ty = Math.max(0, Math.min(height - 1, Math.round(y)));
		const mask = buttons & 7;
		if (this.sync.apply(this.machine, tx, ty, mask)) {
			// Keep Rust's router position aligned to the exact target after the 1-count nudge.
			this.core.setPos?.(tx, ty);
			this.lastX = tx;
			this.lastY = ty;
			this.lastButtons = mask;
			return;
		}
		// No guest kernel cursor known yet (DOS programs, boot screens, or an OS without kernel sync):
		// delegate to Rust's MouseRouter::move_abs so corner-homing and unaccelerated micro-steps apply.
		if (this.core.mouseAbs) {
			this.core.mouseAbs(tx, ty, mask);
			this.lastX = tx;
			this.lastY = ty;
			this.lastButtons = mask;
			return;
		}
		if (this.lastX === null || this.lastY === null) {
			this.core.mouseDelta(-(width + 32), -(height + 32), 0);
			this.lastX = 0;
			this.lastY = 0;
		}
		const dx = tx - this.lastX;
		const dy = ty - this.lastY;
		if (dx || dy || mask !== this.lastButtons) this.core.mouseDelta(dx, dy, mask);
		this.lastX = tx;
		this.lastY = ty;
		this.lastButtons = mask;
	}

	// wheel notches, positive scrolling down (toward the user) as DOM deltaY
	// false when the guest never enabled the IntelliMouse wheel protocol
	wheel(notches: number): boolean {
		const n = Math.max(-127, Math.min(127, Math.trunc(notches)));
		return n !== 0 && this.core.wheel(n, this.lastButtons);
	}

	// the guest kernel cursor the pointer is written to, null while none is known
	kernelTarget(): string | null {
		return this.sync.getTarget()?.kind ?? null;
	}

	// the cursor the guest shows now, when it changed since the last call
	cursor(): RustCursorReport | null {
		const ram = this.core.ram();
		const { width, height } = this.core.screen();
		const target = this.sync.getTarget() ?? (width > 0 ? this.sync.detect(ram, width, height) : null);
		if (!target) return null;
		const cr4 = this.core.reg(REG_CR4);
		const eip = this.core.reg(REG_EIP);
		// session space (win32k: 0xa0000000 on NT 4.0 and 2000, 0xbf800000 on XP) or user mode
		const inSession = (eip >= 0xa0000000 && eip < 0xc0000000) || eip < 0x80000000;
		// Win 1.x/2.x/3.x/9x (DISPLAY.DRV) and NT 3.1 paint their software cursor directly into
		// VGA/SVGA VRAM and the Rust tile renderer does not erase it from VRAM. Hide the host DOM
		// cursor so only the guest's authentic cursor is rendered (preventing double cursors and
		// shape mismatches such as Paintbrush hourglass + crosshair overlap).
		if (target.kind === 'win16-user' || target.kind === 'winnt31-gpsi') {
			if (this.lastGuestOwned === true) return null;
			this.lastGuestOwned = true;
			this.lastShapeKey = '';
			return { type: 'cursorGuestOwned', active: true };
		}
		let set = 'xp';
		let shape;
		if (target.kind === 'winxp-win32k') {
			this.xpCursor.setLayout(XP_CURSOR_LAYOUT);
			if (inSession) this.xpCursor.noteCr3(this.core.reg(REG_CR3));
			shape = this.xpCursor.read(ram, cr4, target.addr);
		} else if (target.kind === 'winnt4-user' || target.kind === 'winnt-win32k') {
			set = target.kind === 'winnt4-user' ? 'nt4' : 'win2k';
			this.ntCursor.setLayout(target.kind === 'winnt4-user' ? NT4_LOGICAL_CURSOR_LAYOUT : WIN2K_LOGICAL_CURSOR_LAYOUT);
			if (inSession) this.ntCursor.noteCr3(this.core.reg(REG_CR3));
			if (!this.hostDomCursorActive) {
				this.ntCursor.restoreSystemCursors(ram, cr4);
				return null;
			}
			shape = this.ntCursor.read(ram, cr4, target.addr);
			// NT 4.0 and 2000 paint their pointer into the framebuffer: blank the system cursor
			// images in guest RAM while the host draws the cursor, as the TS engine does.
			const blanked = shape ? this.ntCursor.blankSystemCursors(ram, cr4) : 0;
			// Before system cursors are blanked (e.g. NT 3.51 or pre-locate), or when an app
			// displays a custom non-system cursor on NT 4.0 (which blankSystemCursors does not
			// blank and guest_windows::hide_cursor cannot suppress), hide the host DOM cursor so
			// only the guest's software cursor is visible.
			const guestDrawsCustom = target.kind === 'winnt4-user' && shape != null && shape.name === null && shape.level >= 0;
			if (blanked === 0 || guestDrawsCustom) {
				if (this.lastGuestOwned === true) return null;
				this.lastGuestOwned = true;
				this.lastShapeKey = '';
				return { type: 'cursorGuestOwned', active: true };
			}
		} else {
			return null;
		}
		const name = shape?.name ?? null;
		const hidden = shape != null && shape.level < 0;
		const key = `${set}|${name}|${hidden}`;
		if (this.lastGuestOwned !== false) {
			this.lastGuestOwned = false;
			this.lastShapeKey = '';
		}
		if (key === this.lastShapeKey) return null;
		this.lastShapeKey = key;
		return { type: 'cursorShape', set, name, hidden };
	}
}
