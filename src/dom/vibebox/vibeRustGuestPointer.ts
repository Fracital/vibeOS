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
	Win16GuestCursorState,
	XP_CURSOR_LAYOUT,
	XP_LOGICAL_CURSOR_LAYOUT,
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
const REG_CR0 = 0;
const REG_CR3 = 1;
const REG_CR4 = 2;
const REG_EIP = 3;
const REG_LDTR_BASE = 4;

export class RustGuestPointer {
	private readonly sync = new GuestKernelMouseSync();
	private readonly xpCursor = new NtGuestCursorState();
	private readonly ntCursor = new NtLogicalCursorState();
	private readonly win16Cursor = new Win16GuestCursorState();
	private lastX: number | null = null;
	private lastY: number | null = null;
	private lastButtons = 0;
	private lastShapeKey = '';
	private hostDomCursorActive = true;
	private rustManagesDisplayDrv = false;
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
		this.win16Cursor.reset();
		this.lastX = null;
		this.lastY = null;
		this.lastButtons = 0;
		this.lastShapeKey = '';
	}

	setRustManagesDisplayDrv(active: boolean): void {
		this.rustManagesDisplayDrv = Boolean(active);
	}

	setHostDomCursorActive(active: boolean): void {
		const next = Boolean(active);
		if (this.hostDomCursorActive === next) return;
		this.hostDomCursorActive = next;
		if (!next) {
			const ram = this.core.ram();
			if (this.ntCursor.isLocated()) {
				this.ntCursor.restoreSystemCursors(ram, this.core.reg(REG_CR4));
			}
			if (!this.rustManagesDisplayDrv) {
				this.win16Cursor.restoreWin16Cursors(ram);
			}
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

	syncButtons(buttons: number): void {
		const mask = buttons & 7;
		this.lastButtons = mask;
		this.sync.syncButtons(mask);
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
		// Win 1.x/2.x/3.x/9x/ME: read the active CURSORSHAPE, decode and cache its real AND/XOR
		// bitmap for the instant host DOM cursor, and blank the guest RAM AND/XOR mask so
		// DISPLAY.DRV paints zero cursor pixels into VGA VRAM.
		if (target.kind === 'win16-user') {
			if (!this.hostDomCursorActive) {
				this.win16Cursor.restoreWin16Cursors(ram);
				return null;
			}
			const cpu = {
				ldtr: { base: this.core.reg(REG_LDTR_BASE) >>> 0 },
				mmu: {
					cr0: this.core.reg(REG_CR0) >>> 0,
					cr3: this.core.reg(REG_CR3) >>> 0,
					cr4: cr4 >>> 0,
				},
			};
			const hit = this.win16Cursor.read(ram, cpu, target.addr, true, this.rustManagesDisplayDrv);
			if (!hit) return null;
			const { image } = hit;
			const key = `win16|${hit.handle}|${hit.shapePa}|${image.width}x${image.height}|${image.hotX},${image.hotY}`;
			if (key === this.lastShapeKey) return null;
			this.lastShapeKey = key;
			return {
				type: 'cursorImage',
				id: hit.handle,
				width: image.width,
				height: image.height,
				hotX: image.hotX,
				hotY: image.hotY,
				rgba: image.rgba.slice(),
			};
		}
		if (target.kind === 'winnt31-gpsi') {
			const key = 'nt4|arrow|false';
			if (key === this.lastShapeKey) return null;
			this.lastShapeKey = key;
			return { type: 'cursorShape', set: 'nt4', name: 'arrow', hidden: false };
		}
		let set = 'xp';
		let shape;
		if (target.kind === 'winxp-win32k') {
			this.xpCursor.setLayout(XP_CURSOR_LAYOUT);
			// Record CR3 even while halted in ntoskrnl idle loop so session lookups work on tick 0.
			this.xpCursor.noteCr3(this.core.reg(REG_CR3));
			shape = this.xpCursor.read(ram, cr4, target.addr);
			// Blank XP win32k system cursor bitmaps (0xbf800000 range) and custom cursors so
			// win32k cannot paint a duplicate software cursor into the framebuffer.
			this.ntCursor.setLayout(XP_LOGICAL_CURSOR_LAYOUT);
			this.ntCursor.noteCr3(this.core.reg(REG_CR3));
			this.ntCursor.read(ram, cr4, target.addr);
			if (this.hostDomCursorActive) {
				this.ntCursor.blankSystemCursors(ram, cr4);
				if (shape && shape.name === null && shape.level >= 0) {
					const custom = this.ntCursor.blankActiveCustomCursor(ram, cr4);
					if (custom) {
						const key = `ntcustom|xp|${custom.handle}|${custom.width}x${custom.height}|${custom.hotX},${custom.hotY}`;
						if (key === this.lastShapeKey) return null;
						this.lastShapeKey = key;
						return {
							type: 'cursorImage',
							id: custom.handle,
							width: custom.width,
							height: custom.height,
							hotX: custom.hotX,
							hotY: custom.hotY,
							rgba: custom.rgba.slice(),
						};
					}
				}
			} else {
				this.ntCursor.restoreSystemCursors(ram, cr4);
			}
			// Match vibeDosWorkerEntry.ts and rust/crates/vibe-dev/src/mouse.rs: keep
			// iCursorLevel >= 0 when gasyscur bitmaps are blanked so win32k calls GreSetPointer.
			this.xpCursor.syncCursorLevelSuppression(
				ram,
				cr4,
				this.hostDomCursorActive && !this.ntCursor.hasBlankedCursors()
			);
		} else if (target.kind === 'winnt4-user' || target.kind === 'winnt-win32k') {
			set = target.kind === 'winnt4-user' ? 'nt4' : 'win2k';
			this.ntCursor.setLayout(target.kind === 'winnt4-user' ? NT4_LOGICAL_CURSOR_LAYOUT : WIN2K_LOGICAL_CURSOR_LAYOUT);
			this.ntCursor.noteCr3(this.core.reg(REG_CR3));
			if (!this.hostDomCursorActive) {
				this.ntCursor.restoreSystemCursors(ram, cr4);
				return null;
			}
			shape = this.ntCursor.read(ram, cr4, target.addr);
			// NT 4.0 and 2000 paint their pointer into the framebuffer: blank all system cursor
			// images in guest RAM while the host draws the cursor.
			if (shape) {
				this.ntCursor.blankSystemCursors(ram, cr4);
				// When an application displays a custom non-system cursor, decode and cache its
				// bitmap for the host DOM cursor, then blank its AND/XOR mask in guest RAM.
				if (shape.name === null && shape.level >= 0) {
					const custom = this.ntCursor.blankActiveCustomCursor(ram, cr4);
					if (custom) {
						const key = `ntcustom|${set}|${custom.handle}|${custom.width}x${custom.height}|${custom.hotX},${custom.hotY}`;
						if (key === this.lastShapeKey) return null;
						this.lastShapeKey = key;
						return {
							type: 'cursorImage',
							id: custom.handle,
							width: custom.width,
							height: custom.height,
							hotX: custom.hotX,
							hotY: custom.hotY,
							rgba: custom.rgba.slice(),
						};
					}
				}
			}
		} else {
			return null;
		}
		const name = shape?.name ?? null;
		const hidden = shape != null && shape.level < 0;
		const key = `${set}|${name}|${hidden}`;
		if (key === this.lastShapeKey) return null;
		this.lastShapeKey = key;
		return { type: 'cursorShape', set, name, hidden };
	}
}
