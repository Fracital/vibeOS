// Direct kernel-RAM mouse cursor synchronization for Windows guests in vibeDOS.
// Detects and writes the guest OS kernel's authoritative cursor coordinates directly
// into physical RAM (USER.EXE ptCursor on Win16/Win9x, win32k!gptCursorAsync on WinNT/2K/XP,
// and the SandboXP direct-RAM buffer on XP) and wakes the guest mouse driver with a
// single-pixel micro-nudge so cursor rendering, WM_MOUSEMOVE, WM_NCHITTEST, and hover
// animations fire at the exact host pixel with zero corner-homing or drift.

export const SANDBOXP_MOUSE_OFFSET = 0x02320008;
export const SANDBOXP_MOUSE_BUFFER_SIZE = 9;

// Known physical addresses from stock vibeDOS snapshots for O(1) instant detection
// before falling back to a full RAM signature scan (e.g. after cold boots or relocation).
const KNOWN_WIN16_USER_OFFSETS: readonly number[] = [
	0x00026995, // Windows 1.01
	0x0002cb8d, // Windows 2.03
	0x0003437d, // Windows 3.0
	0x00045737, // Windows 3.1
	0x0044f596, // Windows 98 SE
	0x011d40d4, // Windows 95
	0x011d90d4, // Windows 95 (regenerated snapshot)
	0x01e1a596, // Windows ME
];

const KNOWN_WINNT_WIN32K_OFFSETS: readonly number[] = [
	0x039c39e8, // Windows 2000
];

const KNOWN_WINXP_WIN32K_OFFSETS: readonly number[] = [
	0x0387ba38, // Windows XP SP3 (gptCursorAsync)
];

// 10-byte constant header immediately preceding USER.EXE ptCursor across Win 1.01..Win ME.
const WIN16_USER_PREFIX = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] as const;

// 8-byte bitmask table at +24 bytes from win32k!gptCursorAsync in Win2K/NT win32k.sys.
const WIN32K_BITMASK_LO = 0xe0c08000 | 0; // 00 80 c0 e0
const WIN32K_BITMASK_HI = 0xfefcf8f0 | 0; // f0 f8 fc fe

const DEFAULT_SCAN_INTERVAL_MS = 500;

export type GuestKernelMouseKind = 'sandboxp' | 'win16-user' | 'winnt-win32k' | 'winxp-win32k';

export interface GuestKernelMouseTarget {
	kind: GuestKernelMouseKind;
	addr: number;
	screenWidth: number;
	screenHeight: number;
}

export interface GuestMouseMachineLike {
	readonly memory: { readonly ram: Uint8Array };
	readonly cpu: { halted: boolean };
	getScreenSize(): { width: number; height: number };
	moveMouseDelta(dx: number, dy: number, buttons: number): void;
	hasPendingMousePacket?(): boolean;
}

function readI16(ram: Uint8Array, off: number): number {
	const v = ram[off] | (ram[off + 1] << 8);
	return v >= 0x8000 ? v - 0x10000 : v;
}

function writeI16(ram: Uint8Array, off: number, val: number): void {
	const v = val & 0xffff;
	ram[off] = v & 0xff;
	ram[off + 1] = (v >> 8) & 0xff;
}

function readI32(ram: Uint8Array, off: number): number {
	return (ram[off] | (ram[off + 1] << 8) | (ram[off + 2] << 16) | (ram[off + 3] << 24)) | 0;
}

function writeI32(ram: Uint8Array, off: number, val: number): void {
	const v = val | 0;
	ram[off] = v & 0xff;
	ram[off + 1] = (v >>> 8) & 0xff;
	ram[off + 2] = (v >>> 16) & 0xff;
	ram[off + 3] = (v >>> 24) & 0xff;
}

export function hasSandboXpMouseBuffer(
	ram: Uint8Array,
	offset = SANDBOXP_MOUSE_OFFSET,
): boolean {
	if (ram.length < offset + SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	let i = 0;
	let xDigits = 0;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		const c = ram[offset + i];
		if (c >= 0x30 && c <= 0x39) {
			xDigits++;
			i++;
		} else {
			break;
		}
	}
	if (xDigits < 1 || xDigits > 4 || i >= SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	if (ram[offset + i] !== 0x78) return false;
	i++;
	let yDigits = 0;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		const c = ram[offset + i];
		if (c >= 0x30 && c <= 0x39) {
			yDigits++;
			i++;
		} else {
			break;
		}
	}
	if (yDigits < 1 || yDigits > 4) return false;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		if (ram[offset + i] !== 0) return false;
		i++;
	}
	return true;
}

export function writeSandboXpMouseCoords(ram: Uint8Array, gx: number, gy: number): boolean {
	if (ram.length < SANDBOXP_MOUSE_OFFSET + SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	const x = Math.max(0, Math.min(9999, Math.round(gx)));
	const y = Math.max(0, Math.min(9999, Math.round(gy)));
	const str = `${x}x${y}`;
	const len = Math.min(str.length, SANDBOXP_MOUSE_BUFFER_SIZE);
	for (let i = 0; i < SANDBOXP_MOUSE_BUFFER_SIZE; i++) {
		ram[SANDBOXP_MOUSE_OFFSET + i] = i < len ? str.charCodeAt(i) & 0x7f : 0;
	}
	return true;
}

export function readSandboXpMouseCoords(
	ram: Uint8Array,
	offset = SANDBOXP_MOUSE_OFFSET,
): { x: number; y: number } | null {
	if (!hasSandboXpMouseBuffer(ram, offset)) return null;
	let str = '';
	for (let i = 0; i < SANDBOXP_MOUSE_BUFFER_SIZE; i++) {
		const c = ram[offset + i];
		if (c === 0) break;
		str += String.fromCharCode(c);
	}
	const sep = str.indexOf('x');
	if (sep <= 0) return null;
	const x = Number.parseInt(str.slice(0, sep), 10);
	const y = Number.parseInt(str.slice(sep + 1), 10);
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
	return { x, y };
}

function matchesWin16UserPrefix(ram: Uint8Array, addr: number): boolean {
	if (addr < 10 || addr + 16 > ram.length) return false;
	for (let i = 0; i < WIN16_USER_PREFIX.length; i++) {
		if (ram[addr - 10 + i] !== WIN16_USER_PREFIX[i]) return false;
	}
	return true;
}

// Strict check requires full-screen rcCursorClip = (0, 0, w, h) for initial detection;
// relaxed check permits an active ClipCursor() sub-rect during ongoing validation.
function validateWin16UserAt(
	ram: Uint8Array,
	addr: number,
	w: number,
	h: number,
	strictClip: boolean,
): boolean {
	if (!matchesWin16UserPrefix(ram, addr)) return false;
	const x = readI16(ram, addr);
	const y = readI16(ram, addr + 2);
	const px = readI16(ram, addr + 4);
	const py = readI16(ram, addr + 6);
	if (x < 0 || x > w || y < 0 || y > h) return false;
	if (px < 0 || px > w || py < 0 || py > h) return false;

	const clipL = readI16(ram, addr + 8);
	const clipT = readI16(ram, addr + 10);
	const clipR = readI16(ram, addr + 12);
	const clipB = readI16(ram, addr + 14);
	if (strictClip) {
		return clipL === 0 && clipT === 0 && clipR === w && clipB === h;
	}
	return clipL >= 0 && clipT >= 0 && clipR <= w && clipB <= h && clipR > clipL && clipB > clipT;
}

function validateWinNtWin32kAt(ram: Uint8Array, addr: number, w: number, h: number): boolean {
	if (addr < 16 || (addr & 3) !== 0 || addr + 32 > ram.length) return false;
	if (readI32(ram, addr + 24) !== WIN32K_BITMASK_LO) return false;
	if (readI32(ram, addr + 28) !== WIN32K_BITMASK_HI) return false;
	if (readI32(ram, addr - 16) !== w || readI32(ram, addr - 12) !== h) return false;
	if (readI32(ram, addr - 8) !== 0 || readI32(ram, addr - 4) !== 0) return false;
	const x = readI32(ram, addr);
	const y = readI32(ram, addr + 4);
	return x >= 0 && x <= w && y >= 0 && y <= h;
}

function scanWin16User(ram: Uint8Array, w: number, h: number): number {
	const wLo = w & 0xff;
	const wHi = (w >> 8) & 0xff;
	const hLo = h & 0xff;
	const hHi = (h >> 8) & 0xff;
	const end = Math.min(ram.length - 4, 64 * 1024 * 1024);
	// Match the (0, 0, w, h) rcCursorClip at addr + 8..+15 first since wLo/wHi is selective.
	for (let clipR = 22; clipR <= end; clipR++) {
		if (
			ram[clipR] === wLo &&
			ram[clipR + 1] === wHi &&
			ram[clipR + 2] === hLo &&
			ram[clipR + 3] === hHi &&
			ram[clipR - 4] === 0 &&
			ram[clipR - 3] === 0 &&
			ram[clipR - 2] === 0 &&
			ram[clipR - 1] === 0
		) {
			const addr = clipR - 12;
			if (validateWin16UserAt(ram, addr, w, h, true)) {
				return addr;
			}
		}
	}
	return -1;
}

function validateWinXpWin32kAt(ram: Uint8Array, addr: number, w: number, h: number): boolean {
	if (addr < 16 || addr + 56 > ram.length || (addr & 3) !== 0) return false;
	// Windows XP win32k!gptCursorAsync layout:
	// -16..-4: four zero dwords
	// +0: x (0 <= x < w), +4: y (0 <= y < h), +8: gtimeCursorAsync (> 0)
	// +12..+44: nine zero dwords (including grcCursorClip.left=0, top=0 at +40/+44)
	// +48: grcCursorClip.right === w, +52: grcCursorClip.bottom === h
	if (readI32(ram, addr + 48) !== w || readI32(ram, addr + 52) !== h) return false;
	if (readI32(ram, addr + 40) !== 0 || readI32(ram, addr + 44) !== 0) return false;
	const x = readI32(ram, addr);
	const y = readI32(ram, addr + 4);
	if (x < 0 || x >= w || y < 0 || y >= h) return false;
	if (readI32(ram, addr + 8) === 0) return false;
	for (let off = -16; off <= -4; off += 4) {
		if (readI32(ram, addr + off) !== 0) return false;
	}
	for (let off = 12; off <= 36; off += 4) {
		if (readI32(ram, addr + off) !== 0) return false;
	}
	return true;
}

function scanWinXpWin32k(ram: Uint8Array, w: number, h: number): number {
	if (ram.length < 72) return -1;
	if ((ram.byteOffset & 3) === 0) {
		const i32 = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
		const limit = i32.length - 1;
		for (let idx = 16; idx < limit; idx++) {
			if (i32[idx] === w && i32[idx + 1] === h && i32[idx - 1] === 0 && i32[idx - 2] === 0) {
				const addr = (idx - 12) << 2;
				if (validateWinXpWin32kAt(ram, addr, w, h)) {
					return addr;
				}
			}
		}
		return -1;
	}
	for (let addr = 16; addr + 56 <= ram.length; addr += 4) {
		if (validateWinXpWin32kAt(ram, addr, w, h)) {
			return addr;
		}
	}
	return -1;
}

function scanWinNtWin32k(ram: Uint8Array, w: number, h: number): number {
	if (ram.length < 48) return -1;
	// Use a 32-bit view when aligned so scanning 256 MB takes only a few milliseconds.
	if ((ram.byteOffset & 3) === 0) {
		const i32 = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
		const limit = i32.length - 1;
		for (let idx = 10; idx < limit; idx++) {
			if (i32[idx] === WIN32K_BITMASK_LO && i32[idx + 1] === WIN32K_BITMASK_HI) {
				const addr = (idx - 6) << 2;
				if (validateWinNtWin32kAt(ram, addr, w, h)) {
					return addr;
				}
			}
		}
		return -1;
	}
	for (let addr = 16; addr + 32 <= ram.length; addr += 4) {
		if (validateWinNtWin32kAt(ram, addr, w, h)) {
			return addr;
		}
	}
	return -1;
}

export function detectGuestKernelMouse(
	ram: Uint8Array,
	screenWidth: number,
	screenHeight: number,
): GuestKernelMouseTarget | null {
	const w = Math.trunc(screenWidth);
	const h = Math.trunc(screenHeight);

	if (hasSandboXpMouseBuffer(ram)) {
		return {
			kind: 'sandboxp',
			addr: SANDBOXP_MOUSE_OFFSET,
			screenWidth: w,
			screenHeight: h,
		};
	}

	if (w < 160 || h < 100 || w > 4096 || h > 4096) {
		return null;
	}

	// Modern Windows 7/8.1/10/11 VMs (>512 MiB RAM) do not use Win16/WinNT4/WinXP 32-bit
	// cursor memory signatures; skip full-RAM scans so 1.5-2 GiB guests never stall.
	if (ram.length > 512 * 1024 * 1024) {
		return null;
	}

	// Fast O(1) check against known snapshot offsets before scanning full RAM.
	for (let i = 0; i < KNOWN_WIN16_USER_OFFSETS.length; i++) {
		const off = KNOWN_WIN16_USER_OFFSETS[i];
		if (validateWin16UserAt(ram, off, w, h, true)) {
			return { kind: 'win16-user', addr: off, screenWidth: w, screenHeight: h };
		}
	}

	for (let i = 0; i < KNOWN_WINNT_WIN32K_OFFSETS.length; i++) {
		const off = KNOWN_WINNT_WIN32K_OFFSETS[i];
		if (validateWinNtWin32kAt(ram, off, w, h)) {
			return { kind: 'winnt-win32k', addr: off, screenWidth: w, screenHeight: h };
		}
	}

	for (let i = 0; i < KNOWN_WINXP_WIN32K_OFFSETS.length; i++) {
		const off = KNOWN_WINXP_WIN32K_OFFSETS[i];
		if (validateWinXpWin32kAt(ram, off, w, h)) {
			return { kind: 'winxp-win32k', addr: off, screenWidth: w, screenHeight: h };
		}
	}

	const win16Addr = scanWin16User(ram, w, h);
	if (win16Addr >= 0) {
		return { kind: 'win16-user', addr: win16Addr, screenWidth: w, screenHeight: h };
	}

	const winNtAddr = scanWinNtWin32k(ram, w, h);
	if (winNtAddr >= 0) {
		return { kind: 'winnt-win32k', addr: winNtAddr, screenWidth: w, screenHeight: h };
	}

	const winXpAddr = scanWinXpWin32k(ram, w, h);
	if (winXpAddr >= 0) {
		return { kind: 'winxp-win32k', addr: winXpAddr, screenWidth: w, screenHeight: h };
	}

	return null;
}

export class GuestKernelMouseSync {
	private target: GuestKernelMouseTarget | null = null;
	private lastScanMs = -Infinity;
	private lastScanWidth = 0;
	private lastScanHeight = 0;
	private lastX: number | null = null;
	private lastY: number | null = null;
	private lastButtons = 0;
	private pendingNudgeX = 0;
	private pendingNudgeMs = -Infinity;
	private pendingPreX = 0;
	private pendingPreY = 0;
	private hostDomCursorActive = true;
	private readonly scanIntervalMs: number;

	constructor(options?: { scanIntervalMs?: number; hostDomCursorActive?: boolean }) {
		this.scanIntervalMs = Math.max(0, options?.scanIntervalMs ?? DEFAULT_SCAN_INTERVAL_MS);
		this.hostDomCursorActive = options?.hostDomCursorActive ?? true;
	}

	setHostDomCursorActive(active: boolean): void {
		this.hostDomCursorActive = Boolean(active);
	}

	isHostDomCursorActive(): boolean {
		return this.hostDomCursorActive;
	}

	syncButtons(buttons: number): void {
		this.lastButtons = buttons & 0x07;
	}

	reset(): void {
		this.target = null;
		this.lastScanMs = -Infinity;
		this.lastScanWidth = 0;
		this.lastScanHeight = 0;
		this.lastX = null;
		this.lastY = null;
		this.lastButtons = 0;
		this.pendingNudgeX = 0;
		this.pendingNudgeMs = -Infinity;
		this.pendingPreX = 0;
		this.pendingPreY = 0;
	}

	getTarget(): GuestKernelMouseTarget | null {
		return this.target ? { ...this.target } : null;
	}

	isActive(): boolean {
		return this.target !== null;
	}

	private validateTarget(ram: Uint8Array, target: GuestKernelMouseTarget, w: number, h: number): boolean {
		switch (target.kind) {
			case 'sandboxp':
				return hasSandboXpMouseBuffer(ram, target.addr);
			case 'win16-user':
				return validateWin16UserAt(ram, target.addr, w, h, false);
			case 'winnt-win32k':
				return validateWinNtWin32kAt(ram, target.addr, w, h);
			case 'winxp-win32k':
				return validateWinXpWin32kAt(ram, target.addr, w, h);
		}
	}

	detect(
		ram: Uint8Array,
		screenWidth = 640,
		screenHeight = 480,
		forceScan = false,
	): GuestKernelMouseTarget | null {
		const w = Math.trunc(screenWidth);
		const h = Math.trunc(screenHeight);

		if (this.target) {
			if (this.validateTarget(ram, this.target, w, h)) {
				this.target.screenWidth = w;
				this.target.screenHeight = h;
				return this.target;
			}
			// Cached location no longer matches (reboot, mode change, or relocation).
			this.target = null;
			this.pendingNudgeX = 0;
			this.pendingNudgeMs = -Infinity;
		}

		// SandboXP check is O(1) so always run it immediately even between full scans.
		if (hasSandboXpMouseBuffer(ram)) {
			this.target = {
				kind: 'sandboxp',
				addr: SANDBOXP_MOUSE_OFFSET,
				screenWidth: w,
				screenHeight: h,
			};
			return this.target;
		}

		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		const sizeChanged = w !== this.lastScanWidth || h !== this.lastScanHeight;
		if (!forceScan && !sizeChanged && now - this.lastScanMs < this.scanIntervalMs) {
			return null;
		}

		this.lastScanMs = now;
		this.lastScanWidth = w;
		this.lastScanHeight = h;
		this.target = detectGuestKernelMouse(ram, w, h);
		return this.target;
	}

	readCursor(ram: Uint8Array): { x: number; y: number } | null {
		const t = this.target;
		if (!t) return null;
		switch (t.kind) {
			case 'sandboxp':
				return readSandboXpMouseCoords(ram, t.addr);
			case 'win16-user':
				if (t.addr + 4 > ram.length) return null;
				return { x: readI16(ram, t.addr), y: readI16(ram, t.addr + 2) };
			case 'winnt-win32k':
			case 'winxp-win32k':
				if (t.addr + 8 > ram.length) return null;
				return { x: readI32(ram, t.addr), y: readI32(ram, t.addr + 4) };
		}
	}

	private writeKernelXY(ram: Uint8Array, target: GuestKernelMouseTarget, x: number, y: number): void {
		if (target.kind === 'win16-user') {
			writeI16(ram, target.addr, x);
			writeI16(ram, target.addr + 2, y);
		} else if (target.kind === 'winnt-win32k' || target.kind === 'winxp-win32k') {
			writeI32(ram, target.addr, x);
			writeI32(ram, target.addr + 4, y);
		}
	}

	apply(machine: GuestMouseMachineLike, x: number, y: number, buttons: number): boolean {
		const screen = machine.getScreenSize();
		const w = Math.max(1, Math.trunc(screen.width));
		const h = Math.max(1, Math.trunc(screen.height));
		const ram = machine.memory.ram;

		const target = this.detect(ram, w, h);
		if (!target) return false;

		const tx = Math.max(0, Math.min(w - 1, Math.round(x)));
		const ty = Math.max(0, Math.min(h - 1, Math.round(y)));
		const mask = buttons & 0x07;

		if (target.kind === 'sandboxp') {
			writeSandboXpMouseCoords(ram, tx, ty);
			if (mask !== this.lastButtons) {
				machine.moveMouseDelta(0, 0, mask);
				this.lastButtons = mask;
			}
			this.lastX = tx;
			this.lastY = ty;
			return true;
		}

		const moved = tx !== this.lastX || ty !== this.lastY;
		const btnChanged = mask !== this.lastButtons;
		if (!moved && !btnChanged) {
			return true;
		}

		if (!moved && btnChanged) {
			this.writeKernelXY(ram, target, tx, ty);
			machine.moveMouseDelta(0, 0, mask);
			this.lastButtons = mask;
			this.pendingNudgeX = 0;
			this.pendingNudgeMs = -Infinity;
			return true;
		}

		// Pre-offset kernel cursor by -nudgeX and send a single-pixel nudgeX hardware delta.
		// On Windows XP (winxp-win32k), Enhance Pointer Precision scales a 1px delta to 0px while
		// still firing the cursor redraw / WM_MOUSEMOVE pipeline, so write exact (tx, ty) directly!
		const nudgeX = tx > 0 ? 1 : -1;
		const preX = target.kind === 'winxp-win32k' ? tx : tx - nudgeX;

		// Only suppress a duplicate nudge when the hardware mouse queue still holds an unread
		// packet from the previous nudge. Checking RAM coords alone permanently locks out mouse
		// movement on winxp-win32k (where preX === tx so cur never changes) and whenever an
		// earlier nudge was dropped during boot before auxReporting became true.
		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		const hasPendingHw =
			typeof machine.hasPendingMousePacket === 'function'
				? machine.hasPendingMousePacket()
				: false;
		const cur = this.readCursor(ram);
		const coordsStillPre =
			target.kind === 'winxp-win32k' ||
			(cur !== null && cur.x === this.pendingPreX && cur.y === this.pendingPreY);
		const nudgeStillPending =
			!btnChanged &&
			hasPendingHw &&
			this.pendingNudgeX === nudgeX &&
			coordsStillPre &&
			now - this.pendingNudgeMs < 100;

		this.writeKernelXY(ram, target, preX, ty);
		this.pendingPreX = preX;
		this.pendingPreY = ty;

		if (nudgeStillPending) {
			machine.cpu.halted = false;
		} else {
			this.pendingNudgeX = nudgeX;
			this.pendingNudgeMs = now;
			machine.moveMouseDelta(nudgeX, 0, mask);
		}

		this.lastX = tx;
		this.lastY = ty;
		this.lastButtons = mask;
		return true;
	}
}
