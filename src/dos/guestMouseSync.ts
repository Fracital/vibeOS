// Direct kernel-RAM mouse cursor synchronization for Windows guests in vibeDOS.
// Detects the guest kernel's authoritative cursor position in physical RAM (USER.EXE ptCursor on
// Win16/Win9x, csrss SERVERINFO ptCursor on NT 3.1, winsrv/win32k gptCursorAsync on NT 3.51,
// NT 4.0, 2000 and XP, and the SandboXP direct-RAM buffer), pre-offsets it one pixel short of the
// host target and sends a single-count relative packet, so the guest's own move handler lands on
// the exact pixel and redraws the cursor, sends WM_MOUSEMOVE and runs hover tracking with no
// corner-homing and no acceleration drift.

export const SANDBOXP_MOUSE_OFFSET = 0x02320008;
export const SANDBOXP_MOUSE_BUFFER_SIZE = 9;

// Known physical addresses from stock vibeDOS snapshots for O(1) instant detection
// before falling back to a full RAM signature scan (e.g. after cold boots or relocation).
const KNOWN_WIN16_USER_OFFSETS: readonly number[] = [
	0x00026995, // Windows 1.01
	0x0002cb8d, // Windows 2.03
	0x0003403d, // Windows 3.0 (real mode USER.EXE ptCursor, snapshot 944x532)
	0x0003437d, // Windows 3.0
	0x00045737, // Windows 3.1
	0x00426736, // Windows 98 SE (win98se-mister snapshot 2027-01-01)
	0x0044f596, // Windows 98 SE
	0x0108a0d4, // Windows 95 (snapshot 2027-01-01)
	0x011d40d4, // Windows 95
	0x011d90d4, // Windows 95 (regenerated snapshot)
	0x01e1a596, // Windows ME (legacy)
	0x01e2e596, // Windows ME (Wave 20 teal snapshot 2027-01-02)
];

const KNOWN_WINNT31_GPSI_OFFSETS: readonly number[] = [
	0x016d6a20, // Windows NT 3.1 (csrss SERVERINFO ptCursor)
];

const KNOWN_WINNT4_USER_OFFSETS: readonly number[] = [
	0x0193b660, // Windows NT 4.0 (win32k gptCursorAsync, VA 0xa0125660)
	0x02a642f0, // Windows NT 3.51 (winsrv gptCursorAsync in csrss)
];

const KNOWN_WINNT_WIN32K_OFFSETS: readonly number[] = [
	0x038cd9e8, // Windows 2000 (win2k.vds.br h=7d3b0d0c289a, VA 0xa01839e8)
	0x039c39e8, // Windows 2000 (legacy)
];

const KNOWN_WINXP_WIN32K_OFFSETS: readonly number[] = [
	0x041d3a38, // Windows XP SP3 (snapshot regenerated 2026-12-12)
	0x0383ca38, // Windows XP SP3 (snapshot regenerated 2026-12-11)
	0x0387ba38, // Windows XP SP3 (gptCursorAsync)
];

const KNOWN_WINXP_BALLISTICS_OFFSETS: readonly number[] = [
	0x0416fba8, // Windows XP SP3 (snapshot regenerated 2026-12-12)
	0x0417aba8,
	0x04289ba8,
];

// 10-byte constant header immediately preceding USER.EXE ptCursor across Win 1.01..Win ME.
const WIN16_USER_PREFIX = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] as const;

// 8-byte bitmask table at +24 bytes from win32k!gptCursorAsync in Win2K/NT win32k.sys.
const WIN32K_BITMASK_LO = 0xe0c08000 | 0; // 00 80 c0 e0
const WIN32K_BITMASK_HI = 0xfefcf8f0 | 0; // f0 f8 fc fe

// Dwords in front of gptCursorAsync that NT 3.51 (winsrv.dll) and NT 4.0 (win32k.sys) share:
// [offset, value]. Some are user settings (500 is the double click time), so detection
// accepts one mismatch.
const WINNT4_USER_SIGNATURE: readonly (readonly [number, number])[] = [
	[-44, 0x52],
	[-40, 1000],
	[-36, 1000],
	[-32, 500],
	[-12, 2],
	[-8, 300000],
];
const WINNT4_USER_MIN_HITS = 5;

// NT 3.1 keeps ptCursor inside SERVERINFO right after aiSysMet[] and argbSystem[21]:
// SM_CXSCREEN/SM_CYSCREEN sit 260 bytes in front of it.
const WINNT31_SYSMET_OFFSET = -260;
const WINNT31_COLORS_OFFSET = -84;

// Guests above this size are scanned only when the host actually needs kernel sync (apply()),
// never from passive status polling, so a USB-tablet Windows 10 never pays for a 1.5 GiB scan.
const LARGE_RAM_BYTES = 512 * 1024 * 1024;

const DEFAULT_SCAN_INTERVAL_MS = 500;
const MAX_SCAN_INTERVAL_MS = 4000;
const MAX_SCAN_INTERVAL_LARGE_MS = 16000;
const LARGE_SCAN_ATTEMPTS = 3;

export type GuestKernelMouseKind =
	| 'sandboxp'
	| 'win16-user'
	| 'winnt31-gpsi'
	| 'winnt4-user'
	| 'winnt-win32k'
	| 'winxp-win32k';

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
	// VMMouse backdoor device: while the guest has it in absolute mode, PS/2 deltas only ring its
	// doorbell, so nudges go out as VMMouse relative packets instead
	readonly vmmouse?: {
		isAbsoluteActive(): boolean;
		pushRelativePacket(dx: number, dy: number, buttons: number): void;
	};
}

// The Windows 95 VMMouse driver turns absolute coordinates into moves with its own rounding and
// lands 1 or 2 pixels off the host pointer (300, 200 lands on 299, 198 at 1024x768, and no
// absolute value reaches 430 from 429 or 431), but it applies a VMMouse relative packet as an
// exact delta to ptCursor and redraws. Once the kernel cursor is known, the pre-offset nudge
// goes through that packet.
function sendNudge(machine: GuestMouseMachineLike, dx: number, buttons: number): void {
	const vmmouse = machine.vmmouse;
	if (vmmouse && vmmouse.isAbsoluteActive()) {
		vmmouse.pushRelativePacket(dx, 0, buttons);
		machine.cpu.halted = false;
		return;
	}
	machine.moveMouseDelta(dx, 0, buttons);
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
	slack = 0,
): boolean {
	if (!matchesWin16UserPrefix(ram, addr)) return false;
	const x = readI16(ram, addr);
	const y = readI16(ram, addr + 2);
	const px = readI16(ram, addr + 4);
	const py = readI16(ram, addr + 6);
	if (x < -slack || x > w + slack || y < -slack || y > h + slack) return false;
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

function validateWinNtWin32kAt(
	ram: Uint8Array,
	addr: number,
	w: number,
	h: number,
	slack = 0,
	strictClip = true,
): boolean {
	if (addr < 16 || (addr & 3) !== 0 || addr + 32 > ram.length) return false;
	if (readI32(ram, addr + 24) !== WIN32K_BITMASK_LO) return false;
	if (readI32(ram, addr + 28) !== WIN32K_BITMASK_HI) return false;
	const clipR = readI32(ram, addr - 16);
	const clipB = readI32(ram, addr - 12);
	const clipL = readI32(ram, addr - 8);
	const clipT = readI32(ram, addr - 4);
	if (strictClip) {
		if (clipR !== w || clipB !== h || clipL !== 0 || clipT !== 0) return false;
	} else {
		if (clipL < 0 || clipT < 0 || clipR > w || clipB > h || clipR <= clipL || clipB <= clipT) return false;
	}
	const x = readI32(ram, addr);
	const y = readI32(ram, addr + 4);
	return x >= -slack && x <= w + slack && y >= -slack && y <= h + slack;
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

function validateWinXpWin32kAt(
	ram: Uint8Array,
	addr: number,
	w: number,
	h: number,
	slack = 0,
	strictClip = true,
): boolean {
	if (addr < 16 || addr + 56 > ram.length || (addr & 3) !== 0) return false;
	// Windows XP win32k!gptCursorAsync layout:
	// -16..-4: four zero dwords
	// +0: x (0 <= x < w), +4: y (0 <= y < h), +8: gtimeCursorAsync (> 0)
	// +12..+28: live flag, queue pointer, and a time stamp and point win32k writes while it
	// processes a move (seen as +20/+24 = 440, 372 and +28 = a time stamp), so not checked
	// +32..+36: two zero dwords
	// +40..+52: grcCursorClip (left, top, right, bottom); full screen (0, 0, w, h) on initial
	// detection, or any valid sub-rect during ongoing validation so ClipCursor() does not drop sync.
	const clipL = readI32(ram, addr + 40);
	const clipT = readI32(ram, addr + 44);
	const clipR = readI32(ram, addr + 48);
	const clipB = readI32(ram, addr + 52);
	if (strictClip) {
		if (clipL !== 0 || clipT !== 0 || clipR !== w || clipB !== h) return false;
	} else {
		if (clipL < 0 || clipT < 0 || clipR > w || clipB > h || clipR <= clipL || clipB <= clipT) return false;
	}
	const x = readI32(ram, addr);
	const y = readI32(ram, addr + 4);
	if (x < -slack || x >= w + slack || y < -slack || y >= h + slack) return false;
	if (readI32(ram, addr + 8) === 0) return false;
	for (let off = -16; off <= -4; off += 4) {
		if (readI32(ram, addr + off) !== 0) return false;
	}
	for (let off = 32; off <= 36; off += 4) {
		if (readI32(ram, addr + off) !== 0) return false;
	}
	return true;
}

function validateWinNt4UserAt(ram: Uint8Array, addr: number, w: number, h: number, slack = 0): boolean {
	if (addr < 64 || (addr & 3) !== 0 || addr + 12 > ram.length) return false;
	let hits = 0;
	for (let i = 0; i < WINNT4_USER_SIGNATURE.length; i++) {
		const [off, value] = WINNT4_USER_SIGNATURE[i];
		if (readI32(ram, addr + off) === value) hits++;
	}
	if (hits < WINNT4_USER_MIN_HITS) return false;
	if (readI32(ram, addr + 8) !== 0) return false;
	const x = readI32(ram, addr);
	const y = readI32(ram, addr + 4);
	return x >= -slack && x < w + slack && y >= -slack && y < h + slack;
}

function validateWinNt31GpsiAt(ram: Uint8Array, addr: number, w: number, h: number, slack = 0): boolean {
	if (addr < -WINNT31_SYSMET_OFFSET || (addr & 3) !== 0 || addr + 8 > ram.length) return false;
	if (readI32(ram, addr + WINNT31_SYSMET_OFFSET) !== w) return false;
	if (readI32(ram, addr + WINNT31_SYSMET_OFFSET + 4) !== h) return false;
	// SM_CXVSCROLL and SM_CYHSCROLL follow the screen size in aiSysMet.
	const cxv = readI32(ram, addr + WINNT31_SYSMET_OFFSET + 8);
	const cyh = readI32(ram, addr + WINNT31_SYSMET_OFFSET + 12);
	if (cxv < 4 || cxv > 64 || cyh < 4 || cyh > 64) return false;
	// aiSysMet[SM_MOUSEPRESENT (19)] is 1 and aiSysMet[SM_CMOUSEBUTTONS (43)], the last of NT 3.1's
	// 44 metrics, is 1..3. XP's SERVERINFO has the same screen-size and color shape but 90-odd
	// metrics, so these two words keep it from matching.
	if (readI32(ram, addr + WINNT31_SYSMET_OFFSET + 19 * 4) !== 1) return false;
	const buttons = readI32(ram, addr + WINNT31_SYSMET_OFFSET + 43 * 4);
	if (buttons < 1 || buttons > 3) return false;
	// argbSystem[21] COLORREFs fill the 84 bytes in front of ptCursor; a COLORREF has a zero top
	// byte, and real colors (unlike the extra metrics later NT versions keep at this offset) mostly
	// exceed 0xffff: the NT 3.1 defaults have 12 such entries.
	let bright = 0;
	for (let off = WINNT31_COLORS_OFFSET; off < 0; off += 4) {
		if (ram[addr + off + 3] !== 0) return false;
		if (readI32(ram, addr + off) > 0xffff) bright++;
	}
	if (bright < 6) return false;
	const x = readI32(ram, addr);
	const y = readI32(ram, addr + 4);
	return x >= -slack && x < w + slack && y >= -slack && y < h + slack;
}

function validateNtFamilyAt(
	ram: Uint8Array,
	kind: GuestKernelMouseKind,
	addr: number,
	w: number,
	h: number,
	slack = 0,
	strictClip = true,
): boolean {
	switch (kind) {
		case 'winnt31-gpsi':
			return validateWinNt31GpsiAt(ram, addr, w, h, slack);
		case 'winnt4-user':
			return validateWinNt4UserAt(ram, addr, w, h, slack);
		case 'winnt-win32k':
			return validateWinNtWin32kAt(ram, addr, w, h, slack, strictClip);
		case 'winxp-win32k':
			return validateWinXpWin32kAt(ram, addr, w, h, slack, strictClip);
		default:
			return false;
	}
}

// One pass over RAM as 32-bit words for every NT-family layout. Each layout has a rare trigger
// word (the bitmask table, 300000 or 1000,1000, the w,h pair) checked before the full validator,
// so a 2 GiB guest scans in about a second and a 256 MiB guest in well under 200 ms.
function scanNtFamily(ram: Uint8Array, w: number, h: number): { kind: GuestKernelMouseKind; addr: number } | null {
	if (ram.length < 512 || (ram.byteOffset & 3) !== 0) return null;
	const i32 = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
	const limit = i32.length - 16;
	for (let idx = 80; idx < limit; idx++) {
		const v = i32[idx];
		if (v === WIN32K_BITMASK_LO) {
			if (i32[idx + 1] === WIN32K_BITMASK_HI) {
				const addr = (idx - 6) << 2;
				if (validateWinNtWin32kAt(ram, addr, w, h)) return { kind: 'winnt-win32k', addr };
			}
		} else if (v === 300000) {
			const addr = (idx + 2) << 2;
			if (validateWinNt4UserAt(ram, addr, w, h)) return { kind: 'winnt4-user', addr };
		} else if (v === 1000) {
			if (i32[idx + 1] === 1000) {
				const addr = (idx + 10) << 2;
				if (validateWinNt4UserAt(ram, addr, w, h)) return { kind: 'winnt4-user', addr };
			}
		} else if (v === w && i32[idx + 1] === h) {
			const xpAddr = (idx - 12) << 2;
			if (i32[idx - 1] === 0 && i32[idx - 2] === 0 && validateWinXpWin32kAt(ram, xpAddr, w, h)) {
				return { kind: 'winxp-win32k', addr: xpAddr };
			}
			const nt31Addr = (idx << 2) - WINNT31_SYSMET_OFFSET;
			if (validateWinNt31GpsiAt(ram, nt31Addr, w, h)) return { kind: 'winnt31-gpsi', addr: nt31Addr };
		}
	}
	return null;
}

export interface DetectGuestKernelMouseOptions {
	// Scan guests above 512 MiB too (about 1 s for 2 GiB); off for passive status polling.
	allowLargeScan?: boolean;
}

export function detectGuestKernelMouse(
	ram: Uint8Array,
	screenWidth: number,
	screenHeight: number,
	options: DetectGuestKernelMouseOptions = {},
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

	const found = (kind: GuestKernelMouseKind, addr: number): GuestKernelMouseTarget => ({
		kind,
		addr,
		screenWidth: w,
		screenHeight: h,
	});

	// Fast O(1) check against known snapshot offsets before scanning full RAM.
	for (let i = 0; i < KNOWN_WIN16_USER_OFFSETS.length; i++) {
		const off = KNOWN_WIN16_USER_OFFSETS[i];
		if (validateWin16UserAt(ram, off, w, h, true)) return found('win16-user', off);
	}
	const knownNt: readonly (readonly [GuestKernelMouseKind, readonly number[]])[] = [
		['winnt31-gpsi', KNOWN_WINNT31_GPSI_OFFSETS],
		['winnt4-user', KNOWN_WINNT4_USER_OFFSETS],
		['winnt-win32k', KNOWN_WINNT_WIN32K_OFFSETS],
		['winxp-win32k', KNOWN_WINXP_WIN32K_OFFSETS],
	];
	for (let k = 0; k < knownNt.length; k++) {
		const [kind, offsets] = knownNt[k];
		for (let i = 0; i < offsets.length; i++) {
			if (validateNtFamilyAt(ram, kind, offsets[i], w, h)) return found(kind, offsets[i]);
		}
	}

	if (ram.length > LARGE_RAM_BYTES && !options.allowLargeScan) {
		return null;
	}

	const win16Addr = scanWin16User(ram, w, h);
	if (win16Addr >= 0) return found('win16-user', win16Addr);

	const nt = scanNtFamily(ram, w, h);
	return nt ? found(nt.kind, nt.addr) : null;
}

// Windows XP win32k pointer ballistics block: gMouseSpeed, gMouseThresh1, gMouseThresh2,
// gMouseSensitivityFactor, gMouseSensitivity (default 1, 6, 10, 256, 10). With gMouseSpeed 1
// ("Enhance pointer precision") a 1-count packet moves the cursor 0 or 1 pixels depending on a
// hidden remainder, so the single-pixel nudge cannot land exactly.
const XP_BALLISTICS_WORDS = 5;

// win32k CalculateMouseSensitivity: slider position 1..20 to a 8.8 fixed-point gain.
export function xpMouseSensitivityFactor(sensitivity: number): number {
	if (sensitivity <= 2) return (sensitivity * 256) / 32;
	if (sensitivity <= 10) return ((sensitivity - 2) * 256) / 8;
	return ((sensitivity - 6) * 256) / 4;
}

export function isXpBallisticsBlock(ram: Uint8Array, off: number): boolean {
	if (off < 0 || (off & 3) !== 0 || off + XP_BALLISTICS_WORDS * 4 > ram.length) return false;
	const speed = readI32(ram, off);
	const t1 = readI32(ram, off + 4);
	const t2 = readI32(ram, off + 8);
	const factor = readI32(ram, off + 12);
	const sens = readI32(ram, off + 16);
	if (speed < 0 || speed > 2) return false;
	if (t1 < 2 || t1 > 20 || t2 <= t1 || t2 > 40) return false;
	// Slider positions 1 and 2 are left out: (0|2, 3, 8, 16, 2) shaped words are common in XP RAM.
	if (sens < 3 || sens > 20) return false;
	if (factor !== xpMouseSensitivityFactor(sens)) return false;
	// speed 0 is only accepted in the shape linearizeXpBallistics leaves behind (a restored snapshot).
	return speed !== 0 || (factor === 256 && sens === 10);
}

// Every copy of the block (win32k keeps the pristine image page next to the live session page),
// found by its two rarest words: a sensitivity factor and the 1..20 sensitivity after it.
export function findXpBallisticsBlocks(ram: Uint8Array): number[] {
	const out: number[] = [];
	for (let i = 0; i < KNOWN_WINXP_BALLISTICS_OFFSETS.length; i++) {
		const off = KNOWN_WINXP_BALLISTICS_OFFSETS[i];
		if (isXpBallisticsBlock(ram, off)) {
			out.push(off);
		}
	}
	if (out.length > 0) return out;
	if ((ram.byteOffset & 3) !== 0) return out;
	const i32 = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
	for (let idx = 3; idx + 1 < i32.length; idx++) {
		const factor = i32[idx];
		if (factor < 32 || factor > 896 || (factor & 7) !== 0) continue;
		const sens = i32[idx + 1];
		if (sens < 3 || sens > 20 || factor !== xpMouseSensitivityFactor(sens)) continue;
		const off = (idx - 3) << 2;
		if (isXpBallisticsBlock(ram, off)) {
			out.push(off);
			if (out.length >= 8) break;
		}
	}
	return out;
}

// Turns XP pointer acceleration into a plain 1:1 count-to-pixel mapping in RAM only (the
// registry keeps the user's setting). Returns true when every block is linear.
export function linearizeXpBallistics(ram: Uint8Array, blocks: readonly number[]): boolean {
	let ok = blocks.length > 0;
	for (let i = 0; i < blocks.length; i++) {
		const off = blocks[i];
		if (!isXpBallisticsBlock(ram, off)) {
			ok = false;
			continue;
		}
		writeI32(ram, off, 0);
		writeI32(ram, off + 12, 256);
		writeI32(ram, off + 16, 10);
	}
	return ok;
}

// A nudge the guest has not applied yet within this wall time is treated as lost and resent.
const NUDGE_IN_FLIGHT_MS = 250;

// Shared host-DOM-cursor state updated by GuestKernelMouseSync.setHostDomCursorActive so cursor
// readers that run in the same worker (such as ModernGuestCursorState) know when to hide or
// restore the guest's own cursor without requiring extra wiring in the worker loop.
let latestHostDomCursorActive = true;

export function isHostDomCursorActive(): boolean {
	return latestHostDomCursorActive;
}

export class GuestKernelMouseSync {
	private target: GuestKernelMouseTarget | null = null;
	private lastScanMs = -Infinity;
	private lastScanWidth = 0;
	private lastScanHeight = 0;
	private failedScans = 0;
	private lastX: number | null = null;
	private lastY: number | null = null;
	private lastButtons = 0;
	private pendingNudgeX = 0;
	private pendingNudgeMs = -Infinity;
	private pendingPreX = 0;
	private pendingPreY = 0;
	private xpBallistics: number[] | null = null;
	private xpLinear = false;
	private hostDomCursorActive = true;
	private readonly scanIntervalMs: number;

	constructor(options?: { scanIntervalMs?: number; hostDomCursorActive?: boolean }) {
		this.scanIntervalMs = Math.max(0, options?.scanIntervalMs ?? DEFAULT_SCAN_INTERVAL_MS);
		this.hostDomCursorActive = options?.hostDomCursorActive ?? true;
	}

	setHostDomCursorActive(active: boolean): void {
		this.hostDomCursorActive = Boolean(active);
		latestHostDomCursorActive = this.hostDomCursorActive;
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
		this.failedScans = 0;
		this.lastX = null;
		this.lastY = null;
		this.lastButtons = 0;
		this.pendingNudgeX = 0;
		this.pendingNudgeMs = -Infinity;
		this.pendingPreX = 0;
		this.pendingPreY = 0;
		this.xpBallistics = null;
		this.xpLinear = false;
	}

	getTarget(): GuestKernelMouseTarget | null {
		return this.target ? { ...this.target } : null;
	}

	isActive(): boolean {
		return this.target !== null;
	}

	// True once XP pointer acceleration has been made linear in guest RAM, so 1-count nudges are exact.
	isXpBallisticsLinear(): boolean {
		return this.xpLinear;
	}

	private validateTarget(ram: Uint8Array, target: GuestKernelMouseTarget, w: number, h: number): boolean {
		switch (target.kind) {
			case 'sandboxp':
				return hasSandboXpMouseBuffer(ram, target.addr);
			// slack 1: a nudge in flight toward x = 0 or x = w - 1 leaves the pre-offset one pixel
			// outside the screen until the guest applies it and clips.
			case 'win16-user':
				return validateWin16UserAt(ram, target.addr, w, h, false, 1);
			default:
				return validateNtFamilyAt(ram, target.kind, target.addr, w, h, 1, false);
		}
	}

	// allowLargeScan: scan guests above 512 MiB as well. apply() passes true because it runs only
	// when no absolute pointer device is active; passive polling leaves it false.
	detect(
		ram: Uint8Array,
		screenWidth = 640,
		screenHeight = 480,
		forceScan = false,
		allowLargeScan = false,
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
			this.xpBallistics = null;
			this.xpLinear = false;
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

		const large = ram.length > LARGE_RAM_BYTES;
		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		const sizeChanged = w !== this.lastScanWidth || h !== this.lastScanHeight;
		// Each failed full scan doubles the wait (500 ms up to 4 s, 16 s above 512 MiB) so a guest
		// that never shows a known cursor layout does not lose 150 ms to 1 s of worker time every
		// 500 ms; a screen size change rescans at once.
		const cap = large ? MAX_SCAN_INTERVAL_LARGE_MS : MAX_SCAN_INTERVAL_MS;
		const interval = Math.min(cap, this.scanIntervalMs * 2 ** Math.min(this.failedScans, 8));
		if (!forceScan && !sizeChanged && now - this.lastScanMs < interval) {
			return null;
		}
		// A full scan of a 1.5 to 2 GiB guest stalls the worker for about a second, so after
		// LARGE_SCAN_ATTEMPTS misses only a screen size change (a new desktop) triggers another.
		if (large && !forceScan && !sizeChanged && this.failedScans >= LARGE_SCAN_ATTEMPTS) {
			return null;
		}
		if (large && !allowLargeScan && !forceScan) {
			// Known offsets only; the full scan waits for apply().
			this.target = detectGuestKernelMouse(ram, w, h, { allowLargeScan: false });
			return this.target;
		}

		this.lastScanMs = now;
		this.lastScanWidth = w;
		this.lastScanHeight = h;
		this.target = detectGuestKernelMouse(ram, w, h, { allowLargeScan: true });
		this.failedScans = this.target ? 0 : this.failedScans + 1;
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
			default:
				if (t.addr + 8 > ram.length) return null;
				return { x: readI32(ram, t.addr), y: readI32(ram, t.addr + 4) };
		}
	}

	private writeKernelXY(ram: Uint8Array, target: GuestKernelMouseTarget, x: number, y: number): void {
		if (target.kind === 'sandboxp') return;
		if (target.kind === 'win16-user') {
			writeI16(ram, target.addr, x);
			writeI16(ram, target.addr + 2, y);
			return;
		}
		writeI32(ram, target.addr, x);
		writeI32(ram, target.addr + 4, y);
	}

	// XP only: find the ballistics block once per target and keep it linear (Control Panel can
	// switch "Enhance pointer precision" back on at any time).
	private ensureXpLinear(ram: Uint8Array): boolean {
		if (this.xpBallistics === null) {
			this.xpBallistics = findXpBallisticsBlocks(ram);
		}
		const blocks = this.xpBallistics;
		let linear = blocks.length > 0;
		for (let i = 0; i < blocks.length && linear; i++) {
			const off = blocks[i];
			if (readI32(ram, off) !== 0 || readI32(ram, off + 12) !== 256) {
				linear = false;
			}
		}
		if (!linear && blocks.length > 0) {
			linear = linearizeXpBallistics(ram, blocks);
		}
		this.xpLinear = linear;
		return linear;
	}

	apply(machine: GuestMouseMachineLike, x: number, y: number, buttons: number): boolean {
		const screen = machine.getScreenSize();
		const w = Math.max(1, Math.trunc(screen.width));
		const h = Math.max(1, Math.trunc(screen.height));
		const ram = machine.memory.ram;

		const target = this.detect(ram, w, h, false, true);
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

		// With XP acceleration still nonlinear a 1-count nudge moves 0 or 1 pixels, so the old
		// exact-write path stays as the fallback; it is off by one pixel about half the time.
		const xpExactWrite = target.kind === 'winxp-win32k' && !this.ensureXpLinear(ram);

		const moved = tx !== this.lastX || ty !== this.lastY;
		const btnChanged = mask !== this.lastButtons;
		if (!moved && !btnChanged) {
			return true;
		}

		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		const cur = this.readCursor(ram);
		// A nudge is in flight from the moment it is queued until the guest's move handler has
		// added it to the pre-offset position. The 8042 queue empties when the ISR reads the
		// packet, well before the raw input thread applies it, so the RAM position is the only
		// reliable signal; sending a second nudge in that window overshoots by one pixel.
		const inFlight =
			this.pendingNudgeX !== 0 &&
			!xpExactWrite &&
			cur !== null &&
			cur.x === this.pendingPreX &&
			cur.y === this.pendingPreY &&
			now - this.pendingNudgeMs < NUDGE_IN_FLIGHT_MS;

		if (!moved && btnChanged) {
			if (inFlight) {
				// Leave the pre-offset alone; the queued nudge lands on (tx, ty) before this button packet.
				sendNudge(machine, 0, mask);
				this.lastButtons = mask;
				return true;
			}
			this.writeKernelXY(ram, target, tx, ty);
			sendNudge(machine, 0, mask);
			this.lastButtons = mask;
			this.pendingNudgeX = 0;
			this.pendingNudgeMs = -Infinity;
			return true;
		}

		// Pre-offset the kernel cursor by -nudgeX and send a single-count nudgeX packet: the guest's
		// own move handler then lands on (tx, ty) and redraws the cursor and sends WM_MOUSEMOVE.
		// A nudge already in flight keeps its direction so it still lands on the new target.
		const nudgeX = inFlight ? this.pendingNudgeX : tx > 0 ? 1 : -1;
		const preX = xpExactWrite ? tx : tx - nudgeX;

		this.writeKernelXY(ram, target, preX, ty);
		this.pendingPreX = preX;
		this.pendingPreY = ty;

		if (inFlight) {
			if (btnChanged) {
				sendNudge(machine, 0, mask);
			}
			machine.cpu.halted = false;
		} else {
			this.pendingNudgeX = nudgeX;
			this.pendingNudgeMs = now;
			sendNudge(machine, nudgeX, mask);
		}

		this.lastX = tx;
		this.lastY = ty;
		this.lastButtons = mask;
		return true;
	}
}
