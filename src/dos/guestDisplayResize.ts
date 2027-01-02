// Live guest display resize for 32-bit Windows NT guests (NT 4.0, XP, etc.) on the TS engine.
//
// Mirrors rust/crates/vibe-dev/src/display_resize.rs:
// 1. Patches in-RAM video miniport / win32k dynamic mode tables (vgapnp.sys, win32k.sys
//    "framebuf" DEVMODEW, VIDEO_MODE_INFORMATION, and BearWindows NT 4.0 vbemp.sys packed
//    255-byte VBE_MODEINFO + ModeNumbers) for dynamic VBE modes 0x0160/0x0161.
// 2. Discovers USER32.dll (via TEB->PEB->Ldr at CPL 3 or physical PE scan + page-directory
//    derivation while halted at CPL 0), temporarily traps Ring 3 message-pump entry points
//    with FE 38 C1, invokes USER32!ChangeDisplaySettingsW on the thread's own user stack
//    with a return trampoline FE 38 C2 (in .text slack or inline stack trampoline for 32-bit
//    non-NX guests), and restores all registers and patched bytes on return.

import type { Cpu16 } from './cpu16';
import { VBE_DYNAMIC_MODE_16BPP, VBE_DYNAMIC_MODE_32BPP, VBE_DYNAMIC_MODE_32BPP_ALT } from './svga';
import type { VibeDosMachine } from './vibeDos';

export const CB_DISPLAY_RESIZE = 0xC1;
export const CB_DISPLAY_RESIZE_RET = 0xC2;

const TRAP_ENTRY = new Uint8Array([0xFE, 0x38, CB_DISPLAY_RESIZE]);
const TRAP_RET = new Uint8Array([0xFE, 0x38, CB_DISPLAY_RESIZE_RET]);

const DM_BITSPERPEL = 0x0004_0000;
const DM_PELSWIDTH = 0x0008_0000;
const DM_PELSHEIGHT = 0x0010_0000;
const SPI_SETWORKAREA = 0x002F;

const DISP_CHANGE_SUCCESSFUL = 0;
const DISP_CHANGE_FAILED = -1;
const DISP_CHANGE_BADMODE = -2;
const DISP_CHANGE_BADPARAM = -5;

const WM_DISPLAYCHANGE = 0x007E;
const LVM_ARRANGE = 0x1016;

const GW_CHILD = 5;
const HWND_TOPMOST = 0xFFFF_FFFF;

const SMTO_ABORTIFHUNG = 0x0002;
const SMTO_TIMEOUT_MS = 500;

const SWP_NOZORDER = 0x0004;
const SWP_NOREDRAW = 0x0008;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
const SWP_SHOWWINDOW = 0x0040;
const SWP_NOCOPYBITS = 0x0100;
const SWP_NOSENDCHANGING = 0x0400;
const SWP_ASYNCWINDOWPOS = 0x4000;

const RDW_INVALIDATE = 0x0001;
const RDW_ERASE = 0x0004;
const RDW_ALLCHILDREN = 0x0080;
const RDW_UPDATENOW = 0x0100;
const RDW_ERASENOW = 0x0200;
const RDW_FRAME = 0x0400;

const IN_FLIGHT_TIMEOUT_INSTRS = 4_000_000_000;
const SHELL_STEP_TIMEOUT_INSTRS = 500_000_000;
const POLL_INTERVAL_DISCOVER = 1_000;
const POLL_INTERVAL_ARMED = 50_000;
const MAX_ATTEMPTS = 8;
const SHELL_PRIORITY_POLLS = 4;

const DEVMODEW_SIZE = 220;
const DEVMODEA_SIZE = 156;
const VGAPNP_MODE_SIZE = 0x3C;
const VBE_LFB_DYNAMIC_16BPP = VBE_DYNAMIC_MODE_16BPP | 0x4000;
const VBE_LFB_DYNAMIC_32BPP = VBE_DYNAMIC_MODE_32BPP | 0x4000;
const VBE_LFB_DYNAMIC_32BPP_ALT = VBE_DYNAMIC_MODE_32BPP_ALT | 0x4000;
const LFB_BASE_DEFAULT = 0xE000_0000;
const DYNAMIC_MODE_KERNEL_SCAN_CAP = 64 * 1024 * 1024;
const DYNAMIC_MODE_SCAN_CAP = 1024 * 1024 * 1024;

const FRAMEBUF_UTF16 = new Uint8Array([
	0x66, 0, 0x72, 0, 0x61, 0, 0x6D, 0, 0x65, 0, 0x62, 0, 0x75, 0, 0x66, 0, 0, 0,
]);

const NT4_MODE_NUMS = new Uint8Array([
	0x01, 0x41, 0x03, 0x41, 0x05, 0x41, 0x11, 0x41, 0x12, 0x41, 0x14, 0x41,
	0x15, 0x41, 0x17, 0x41, 0x18, 0x41, 0x40, 0x41, 0x41, 0x41, 0x42, 0x41,
]);

const HOOK_NAMES_NT = [
	'PeekMessageW',
	'GetMessageW',
	'PeekMessageA',
	'GetMessageA',
	'WaitMessage',
	'MsgWaitForMultipleObjectsEx',
	'MsgWaitForMultipleObjects',
	'DispatchMessageW',
	'TranslateMessage',
	'DispatchMessageA',
];

const HOOK_NAMES_9X = [
	'PeekMessageA',
	'GetMessageA',
	'WaitMessage',
	'MsgWaitForMultipleObjects',
	'DispatchMessageA',
];

const KNOWN_USER32_NT_BASES: ReadonlyArray<number> = [
	0x7E41_0000, // XP SP2/SP3
	0x77D4_0000, // XP SP1/2003
	0x77E7_0000, // NT 4.0
	0x77E1_0000, // Win 2000
	0x77EA_0000, // NT 3.51
	0x77E6_0000, // NT 3.51 (alt)
	0x77D1_0000,
	0x77A2_0000, // ReactOS
];
const KNOWN_USER32_9X_BASES: ReadonlyArray<number> = [0xBFF6_0000, 0xBFF5_0000, 0xBFF2_0000];

const KNOWN_NT_PAGING: ReadonlyArray<Paging32> = [
	{ cr3: 0x0368_0040, pae: true, pse: true }, // XP
	{ cr3: 0x02CC_0040, pae: true, pse: true }, // XP
	{ cr3: 0x0003_0000, pae: false, pse: true }, // Win 2000 / NT 4.0
	{ cr3: 0x136A_2000, pae: false, pse: true }, // Win 7 x86
];
const KNOWN_9X_PAGING: ReadonlyArray<Paging32> = [
	{ cr3: 0x006B_0000, pae: false, pse: false },
	{ cr3: 0x007E_8000, pae: false, pse: false },
	{ cr3: 0x005E_2000, pae: false, pse: false },
];

const FALLBACK_MODES: ReadonlyArray<readonly [number, number]> = [
	[2560, 1440],
	[1920, 1080],
	[1856, 960],
	[1840, 968],
	[1760, 990],
	[1680, 1050],
	[1600, 900],
	[1536, 864],
	[1440, 900],
	[1366, 768],
	[1360, 768],
	[1280, 1024],
	[1280, 960],
	[1280, 800],
	[1280, 720],
	[1152, 864],
	[1024, 768],
	[800, 600],
	[640, 480],
];

interface ResizeRequest {
	requestedWidth: number;
	requestedHeight: number;
	width: number;
	height: number;
	bpp: number;
	includeBpp: boolean;
	attempts: number;
	polls: number;
	isFallback: boolean;
	needsModePatch: boolean;
	fallbacks: Array<[number, number]>;
}

interface EntryHook {
	va: number;
	phys: [number, number, number];
	orig: [number, number, number];
	armed: boolean;
}

interface User32ShellApi {
	findWindowVa: number;
	findWindowExVa: number;
	getWindowVa: number;
	getWindowRectVa: number;
	setWindowPosVa: number;
	sendMsgTimeoutVa: number;
	sendNotifyMsgVa: number;
	postMsgVa: number;
	redrawWindowVa: number;
	getForegroundVa: number;
	isZoomedVa: number;
	isWindowVisibleVa: number;
	systemParamsInfoVa: number;
}

interface User32Target {
	baseVa: number;
	isWin9x: boolean;
	changeDisplayVa: number;
	retVa: number;
	retPhys: [number, number, number];
	retOrig: [number, number, number];
	retArmed: boolean;
	hooks: EntryHook[];
	shell: User32ShellApi;
	getProcAddrVa: number;
}

const enum ShellStep {
	ResolveSetWindowPos = 0,
	ResolveRedrawWindow = 1,
	ResolveSendMsgTimeout = 2,
	ResolveSendNotifyMsg = 3,
	ResolveSystemParamsInfo = 4,
	FindProgman = 5,
	PosProgman = 6,
	NotifyProgman = 7,
	GetDefView = 8,
	PosDefView = 9,
	GetListView = 10,
	PosListView = 11,
	ArrangeListView = 12,
	FindTray = 13,
	RectTray = 14,
	SetWorkArea = 15,
	PosTray = 16,
	EraseOldTray = 17,
	NotifyTray = 18,
	FindWorkerW = 19,
	CheckWorkerVisible = 20,
	PosWorkerW = 21,
	GetForeground = 22,
	CheckFgZoomed = 23,
	PosFg = 24,
	RedrawAllDesktop = 25,
	FindTrayNotify = 26,
	RedrawTrayNotify = 27,
	FindTrayClock = 28,
	RedrawTrayClock = 29,
	FindReBar = 30,
	RedrawReBar = 31,
	RedrawTray = 32,
	Done = 33,
}

interface ShellRealignState {
	actualW: number;
	actualH: number;
	actualBpp: number;
	hwndProgman: number;
	hwndDefView: number;
	hwndListView: number;
	hwndTray: number;
	hwndTrayNotify: number;
	hwndTrayClock: number;
	hwndReBar: number;
	hwndWorker: number;
	hwndFg: number;
	tbH: number;
	tbLeft: number;
	tbTop: number;
	tbRight: number;
	tbBottom: number;
	tbVisH: number;
	step: ShellStep;
}

function isXpUser32(baseVa: number): boolean {
	return baseVa === 0x7E41_0000 || baseVa === 0x77D4_0000;
}

interface SavedCall {
	eax: number;
	ecx: number;
	edx: number;
	ebx: number;
	esp: number;
	ebp: number;
	esi: number;
	edi: number;
	eip: number;
	eflags: number;
	width: number;
	height: number;
	bpp: number;
	includeBpp: boolean;
	isWin9x: boolean;
	isShell: boolean;
	useStackTrampoline: boolean;
	callEsp: number;
	retVa: number;
	frameSize: number;
	prevXres: number;
	prevYres: number;
	shellState: ShellRealignState | null;
}

interface DynamicModeCache {
	vgapnpModes: Array<[number, number]>;
	win32kDevmodes: Array<[number, number]>;
	vmiEntries: Array<[number, number, number]>;
	/** NT 4.0 vbemp.sys pair of dynamic 32bpp slots [slot9, slot10] as [miPa, mnPa]. */
	vbempNt4Pair: [[number, number], [number, number]] | null;
	/** Original mode numbers for [slot9, slot10] so the inactive slot is restored instead of aliased. */
	nt4OrigMn: [number, number];
	nt4SlotParity: number;
	nt4DmSlot: [number, number];
	/** Additional "framebuf" DEVMODEW copies matching each NT 4.0 slot beyond the first (up to 4). */
	nt4DmExtra: [number[], number[]];
	lastNt4Dim: [number, number] | null;
	/** Initial snapshot (width, height) recorded before the first NT 4.0 dynamic mode patch. */
	initialNt4Dim: [number, number] | null;
	scannedOnce: boolean;
}

function createEmptyModeCache(scannedOnce = false): DynamicModeCache {
	return {
		vgapnpModes: [],
		win32kDevmodes: [],
		vmiEntries: [],
		vbempNt4Pair: null,
		nt4OrigMn: [0, 0],
		nt4SlotParity: 0,
		nt4DmSlot: [-1, -1],
		nt4DmExtra: [[], []],
		lastNt4Dim: null,
		initialNt4Dim: null,
		scannedOnce,
	};
}

interface Paging32 {
	cr3: number;
	pae: boolean;
	pse: boolean;
}

function rd16(ram: Uint8Array, pa: number): number {
	return ram[pa] | (ram[pa + 1] << 8);
}

function rd32(ram: Uint8Array, pa: number): number {
	return (ram[pa] | (ram[pa + 1] << 8) | (ram[pa + 2] << 16) | (ram[pa + 3] << 24)) >>> 0;
}

function wr16(ram: Uint8Array, pa: number, v: number): void {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
}

function wr32(ram: Uint8Array, pa: number, v: number): void {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
	ram[pa + 2] = (v >>> 16) & 0xFF;
	ram[pa + 3] = (v >>> 24) & 0xFF;
}

function bytesAre3(ram: Uint8Array, phys: [number, number, number], expected: Uint8Array | [number, number, number]): boolean {
	return (
		phys[0] < ram.length &&
		phys[1] < ram.length &&
		phys[2] < ram.length &&
		ram[phys[0]] === expected[0] &&
		ram[phys[1]] === expected[1] &&
		ram[phys[2]] === expected[2]
	);
}

function writePhys3(ram: Uint8Array, phys: [number, number, number], bytes: Uint8Array | [number, number, number]): void {
	ram[phys[0]] = bytes[0];
	ram[phys[1]] = bytes[1];
	ram[phys[2]] = bytes[2];
}

function translateRo32(ram: Uint8Array, pg: Paging32, lin: number): number {
	const v = lin >>> 0;
	if (pg.pae) {
		const pdptBase = pg.cr3 & 0xFFFF_FFE0;
		const pdpteOff = pdptBase + (((v >>> 30) & 3) * 8);
		if (pdpteOff + 8 > ram.length) return -1;
		const pdpteLo = rd32(ram, pdpteOff);
		const pdpteHi = rd32(ram, pdpteOff + 4);
		if ((pdpteLo & 1) === 0 || (pdpteHi & 0xFFFFF) !== 0) return -1;
		const pdBase = pdpteLo & 0xFFFF_F000;
		const pdeOff = pdBase + (((v >>> 21) & 0x1FF) * 8);
		if (pdeOff + 8 > ram.length) return -1;
		const pdeLo = rd32(ram, pdeOff);
		const pdeHi = rd32(ram, pdeOff + 4);
		if ((pdeLo & 1) === 0 || (pdeHi & 0xFFFFF) !== 0) return -1;
		if ((pdeLo & 0x80) !== 0) {
			const pa = ((pdeLo & 0xFFE0_0000) | (v & 0x1F_FFFF)) >>> 0;
			return pa < ram.length ? pa : -1;
		}
		const ptBase = pdeLo & 0xFFFF_F000;
		const pteOff = ptBase + (((v >>> 12) & 0x1FF) * 8);
		if (pteOff + 8 > ram.length) return -1;
		const pteLo = rd32(ram, pteOff);
		const pteHi = rd32(ram, pteOff + 4);
		if ((pteLo & 1) === 0 || (pteHi & 0xFFFFF) !== 0) return -1;
		const pa = ((pteLo & 0xFFFF_F000) | (v & 0xFFF)) >>> 0;
		return pa < ram.length ? pa : -1;
	}

	const pdBase = pg.cr3 & 0xFFFF_F000;
	const pdeOff = pdBase + (((v >>> 22) & 0x3FF) * 4);
	if (pdeOff + 4 > ram.length) return -1;
	const pde = rd32(ram, pdeOff);
	if ((pde & 1) === 0) return -1;
	if ((pde & 0x80) !== 0 && pg.pse) {
		const pa = ((pde & 0xFFC0_0000) | (v & 0x3F_FFFF)) >>> 0;
		return pa < ram.length ? pa : -1;
	}
	const ptBase = pde & 0xFFFF_F000;
	const pteOff = ptBase + (((v >>> 12) & 0x3FF) * 4);
	if (pteOff + 4 > ram.length) return -1;
	const pte = rd32(ram, pteOff);
	if ((pte & 1) === 0) return -1;
	const pa = ((pte & 0xFFFF_F000) | (v & 0xFFF)) >>> 0;
	return pa < ram.length ? pa : -1;
}

function translate3(ram: Uint8Array, pg: Paging32, va: number): [number, number, number] | null {
	const p0 = translateRo32(ram, pg, va);
	if (p0 < 0) return null;
	const p1 = translateRo32(ram, pg, (va + 1) >>> 0);
	if (p1 < 0) return null;
	const p2 = translateRo32(ram, pg, (va + 2) >>> 0);
	if (p2 < 0) return null;
	return [p0, p1, p2];
}

function readGuestVirt(ram: Uint8Array, pg: Paging32, va: number, out: Uint8Array): boolean {
	let off = 0;
	while (off < out.length) {
		const cur = (va + off) >>> 0;
		const pa = translateRo32(ram, pg, cur);
		if (pa < 0) return false;
		const pageRem = 0x1000 - (cur & 0xFFF);
		const n = Math.min(pageRem, out.length - off);
		if (pa + n > ram.length) return false;
		out.set(ram.subarray(pa, pa + n), off);
		off += n;
	}
	return true;
}

function writeGuestVirt(ram: Uint8Array, pg: Paging32, va: number, data: Uint8Array): boolean {
	let off = 0;
	while (off < data.length) {
		const cur = (va + off) >>> 0;
		const pa = translateRo32(ram, pg, cur);
		if (pa < 0) return false;
		const pageRem = 0x1000 - (cur & 0xFFF);
		const n = Math.min(pageRem, data.length - off);
		if (pa + n > ram.length) return false;
		ram.set(data.subarray(off, off + n), pa);
		off += n;
	}
	return true;
}

function isRangeWritable(ram: Uint8Array, pg: Paging32, va: number, len: number): boolean {
	let off = 0;
	while (off < len) {
		const cur = (va + off) >>> 0;
		if (translateRo32(ram, pg, cur) < 0) return false;
		const pageRem = 0x1000 - (cur & 0xFFF);
		off += Math.min(pageRem, len - off);
	}
	return true;
}

function readU16V(ram: Uint8Array, pg: Paging32, va: number): number {
	const buf = new Uint8Array(2);
	if (!readGuestVirt(ram, pg, va, buf)) return -1;
	return buf[0] | (buf[1] << 8);
}

function readU32V(ram: Uint8Array, pg: Paging32, va: number): number {
	const buf = new Uint8Array(4);
	if (!readGuestVirt(ram, pg, va, buf)) return -1;
	return (buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24)) >>> 0;
}

function readCstrV(ram: Uint8Array, pg: Paging32, va: number, maxLen: number): string | null {
	let s = '';
	const b = new Uint8Array(1);
	for (let i = 0; i < maxLen; i++) {
		if (!readGuestVirt(ram, pg, (va + i) >>> 0, b)) return null;
		if (b[0] === 0) break;
		s += String.fromCharCode(b[0]);
	}
	return s;
}

function cpuPaging(cpu: Cpu16): Paging32 {
	return {
		cr3: cpu.mmu.cr3 >>> 0,
		pae: (cpu.mmu.cr4 & 0x20) !== 0,
		pse: (cpu.mmu.cr4 & 0x10) !== 0,
	};
}

function readProcessName(cpu: Cpu16, ram: Uint8Array, pg: Paging32): string {
	const teb = cpu.segCache[4].base >>> 0;
	if (teb < 0x10000) return '';
	const peb = readU32V(ram, pg, (teb + 0x30) >>> 0);
	if (peb < 0x10000) return '';
	const params = readU32V(ram, pg, (peb + 0x10) >>> 0);
	if (params < 0x10000) return '';
	const lenBytes = readU16V(ram, pg, (params + 0x38) >>> 0);
	const bufVa = readU32V(ram, pg, (params + 0x3C) >>> 0);
	if (lenBytes <= 0 || lenBytes > 520 || bufVa < 0x10000) return '';
	const raw = new Uint8Array(lenBytes);
	if (!readGuestVirt(ram, pg, bufVa, raw)) return '';
	let full = '';
	for (let i = 0; i + 1 < raw.length; i += 2) {
		full += String.fromCharCode(raw[i] | (raw[i + 1] << 8));
	}
	const slash = Math.max(full.lastIndexOf('\\'), full.lastIndexOf('/'));
	return slash >= 0 ? full.slice(slash + 1) : full;
}

function findPaddingInPage(ram: Uint8Array, pg: Paging32, pageStart: number): number {
	const page = new Uint8Array(0x1000);
	if (!readGuestVirt(ram, pg, pageStart, page)) return 0;
	for (let i = 0; i <= 0x1000 - 4; i++) {
		const b = page[i];
		if ((b === 0xCC || b === 0x90) && page[i + 1] === b && page[i + 2] === b && page[i + 3] === b) {
			const cand = (pageStart + i) >>> 0;
			if (translate3(ram, pg, cand)) return cand;
		}
	}
	for (let i = 0; i <= 0x1000 - 4; i++) {
		if (page[i] === 0xC3) {
			const b = page[i + 1];
			if ((b === 0xCC || b === 0x90) && page[i + 2] === b && page[i + 3] === b) {
				const cand = (pageStart + i + 1) >>> 0;
				if (translate3(ram, pg, cand)) return cand;
			}
		}
	}
	return 0;
}

function findPaddingNear(ram: Uint8Array, pg: Paging32, fnVa: number): number {
	const pageStart = (fnVa & ~0xFFF) >>> 0;
	const start = Math.max(pageStart, (fnVa - 16) >>> 0) >>> 0;
	const len = (fnVa - start) >>> 0;
	if (len >= 3 && len <= 16) {
		const buf = new Uint8Array(len);
		if (readGuestVirt(ram, pg, start, buf)) {
			for (let i = len - 3; i >= 0; i--) {
				const b = buf[i];
				if ((b === 0x90 || b === 0xCC) && buf[i + 1] === b && buf[i + 2] === b) {
					const cand = (start + i) >>> 0;
					if (translate3(ram, pg, cand)) return cand;
				}
			}
		}
	}
	return findPaddingInPage(ram, pg, pageStart);
}

function isShellExportName(fname: string, isWin9x: boolean): boolean {
	if (
		fname === 'GetWindow' ||
		fname === 'GetWindowRect' ||
		fname === 'SetWindowPos' ||
		fname === 'RedrawWindow' ||
		fname === 'GetForegroundWindow' ||
		fname === 'IsZoomed' ||
		fname === 'IsWindowVisible'
	) {
		return true;
	}
	if (isWin9x) {
		return (
			fname === 'FindWindowA' ||
			fname === 'FindWindowExA' ||
			fname === 'SendMessageTimeoutA' ||
			fname === 'SendNotifyMessageA' ||
			fname === 'PostMessageA' ||
			fname === 'SystemParametersInfoA'
		);
	}
	return (
		fname === 'FindWindowW' ||
		fname === 'FindWindowExW' ||
		fname === 'SendMessageTimeoutW' ||
		fname === 'SendNotifyMessageW' ||
		fname === 'PostMessageW' ||
		fname === 'SystemParametersInfoW'
	);
}

function recordShellExport(shell: User32ShellApi, fname: string, fnVa: number, isWin9x: boolean): void {
	switch (fname) {
		case 'FindWindowW':
			if (!isWin9x) shell.findWindowVa = fnVa;
			break;
		case 'FindWindowA':
			if (isWin9x) shell.findWindowVa = fnVa;
			break;
		case 'FindWindowExW':
			if (!isWin9x) shell.findWindowExVa = fnVa;
			break;
		case 'FindWindowExA':
			if (isWin9x) shell.findWindowExVa = fnVa;
			break;
		case 'GetWindow':
			shell.getWindowVa = fnVa;
			break;
		case 'GetWindowRect':
			shell.getWindowRectVa = fnVa;
			break;
		case 'SetWindowPos':
			shell.setWindowPosVa = fnVa;
			break;
		case 'SendMessageTimeoutW':
			if (!isWin9x) shell.sendMsgTimeoutVa = fnVa;
			break;
		case 'SendMessageTimeoutA':
			if (isWin9x) shell.sendMsgTimeoutVa = fnVa;
			break;
		case 'SendNotifyMessageW':
			if (!isWin9x) shell.sendNotifyMsgVa = fnVa;
			break;
		case 'SendNotifyMessageA':
			if (isWin9x) shell.sendNotifyMsgVa = fnVa;
			break;
		case 'PostMessageW':
			if (!isWin9x) shell.postMsgVa = fnVa;
			break;
		case 'PostMessageA':
			if (isWin9x) shell.postMsgVa = fnVa;
			break;
		case 'RedrawWindow':
			shell.redrawWindowVa = fnVa;
			break;
		case 'GetForegroundWindow':
			shell.getForegroundVa = fnVa;
			break;
		case 'IsZoomed':
			shell.isZoomedVa = fnVa;
			break;
		case 'IsWindowVisible':
			shell.isWindowVisibleVa = fnVa;
			break;
		case 'SystemParametersInfoW':
			if (!isWin9x) shell.systemParamsInfoVa = fnVa;
			break;
		case 'SystemParametersInfoA':
			if (isWin9x) shell.systemParamsInfoVa = fnVa;
			break;
	}
}

function writeClassName(ram: Uint8Array, pg: Paging32, va: number, s: string, isWin9x: boolean): boolean {
	return isWin9x ? writeAsciiZ(ram, pg, va, s) : writeUtf16Z(ram, pg, va, s);
}

function hasAnyShellApi(shell: User32ShellApi): boolean {
	return (
		shell.findWindowVa !== 0 ||
		shell.redrawWindowVa !== 0 ||
		shell.getForegroundVa !== 0 ||
		shell.systemParamsInfoVa !== 0
	);
}

function writeUtf16Z(ram: Uint8Array, pg: Paging32, va: number, s: string): boolean {
	const buf = new Uint8Array((s.length + 1) * 2);
	for (let i = 0; i < s.length; i++) {
		const code = s.charCodeAt(i);
		buf[i * 2] = code & 0xFF;
		buf[i * 2 + 1] = (code >>> 8) & 0xFF;
	}
	return writeGuestVirt(ram, pg, va, buf);
}

function writeAsciiZ(ram: Uint8Array, pg: Paging32, va: number, s: string): boolean {
	const buf = new Uint8Array(s.length + 1);
	for (let i = 0; i < s.length; i++) {
		buf[i] = s.charCodeAt(i) & 0xFF;
	}
	return writeGuestVirt(ram, pg, va, buf);
}

function refreshUser32ShellExports(ram: Uint8Array, pg: Paging32, base: number, isWin9x: boolean, shell: User32ShellApi): void {
	if (base < 0x10000 || readU16V(ram, pg, base) !== 0x5A4D) return;
	const lfanew = readU32V(ram, pg, (base + 0x3C) >>> 0);
	if (lfanew <= 0 || lfanew > 0x1000) return;
	const pe = (base + lfanew) >>> 0;
	if (readU32V(ram, pg, pe) !== 0x0000_4550) return;
	const opt = (pe + 24) >>> 0;
	if (readU16V(ram, pg, opt) !== 0x010B) return;
	const exportDirRva = readU32V(ram, pg, (opt + 96) >>> 0);
	const exportDirSize = readU32V(ram, pg, (opt + 100) >>> 0);
	if (exportDirRva <= 0) return;
	const exp = (base + exportDirRva) >>> 0;
	const rawNumNames = readU32V(ram, pg, (exp + 24) >>> 0);
	const funcsRva = readU32V(ram, pg, (exp + 28) >>> 0);
	const namesRva = readU32V(ram, pg, (exp + 32) >>> 0);
	const ordsRva = readU32V(ram, pg, (exp + 36) >>> 0);
	if (rawNumNames <= 0 || funcsRva < 0 || namesRva < 0 || ordsRva < 0) return;
	const numNames = Math.min(rawNumNames, 4096);
	for (let i = 0; i < numNames; i++) {
		const nrva = readU32V(ram, pg, (base + namesRva + i * 4) >>> 0);
		if (nrva < 0) continue;
		const fname = readCstrV(ram, pg, (base + nrva) >>> 0, 64);
		if (!fname || !isShellExportName(fname, isWin9x)) continue;
		const ord = readU16V(ram, pg, (base + ordsRva + i * 2) >>> 0);
		if (ord < 0) continue;
		const fnRva = readU32V(ram, pg, (base + funcsRva + ord * 4) >>> 0);
		if (fnRva < 0) continue;
		if (exportDirSize > 0 && fnRva >= exportDirRva && fnRva < exportDirRva + exportDirSize) continue;
		recordShellExport(shell, fname, (base + fnRva) >>> 0, isWin9x);
	}
}

function inspectKernel32Gpa(ram: Uint8Array, pg: Paging32, base: number): number {
	if (readU16V(ram, pg, base) !== 0x5A4D) return 0;
	const lfanew = readU32V(ram, pg, (base + 0x3C) >>> 0);
	if (lfanew <= 0 || lfanew > 0x1000) return 0;
	const pe = (base + lfanew) >>> 0;
	if (readU32V(ram, pg, pe) !== 0x0000_4550) return 0;
	const opt = (pe + 24) >>> 0;
	if (readU16V(ram, pg, opt) !== 0x010B) return 0;
	const exportDirRva = readU32V(ram, pg, (opt + 96) >>> 0);
	const exportDirSize = readU32V(ram, pg, (opt + 100) >>> 0);
	if (exportDirRva <= 0) return 0;
	const exp = (base + exportDirRva) >>> 0;
	const nameRva = readU32V(ram, pg, (exp + 12) >>> 0);
	if (nameRva <= 0) return 0;
	const dllName = readCstrV(ram, pg, (base + nameRva) >>> 0, 64);
	if (!dllName || dllName.toLowerCase() !== 'kernel32.dll') return 0;
	const rawNumNames = readU32V(ram, pg, (exp + 24) >>> 0);
	const funcsRva = readU32V(ram, pg, (exp + 28) >>> 0);
	const namesRva = readU32V(ram, pg, (exp + 32) >>> 0);
	const ordsRva = readU32V(ram, pg, (exp + 36) >>> 0);
	if (rawNumNames <= 0 || funcsRva < 0 || namesRva < 0 || ordsRva < 0) return 0;
	const numNames = Math.min(rawNumNames, 4096);
	for (let i = 0; i < numNames; i++) {
		const nrva = readU32V(ram, pg, (base + namesRva + i * 4) >>> 0);
		if (nrva < 0) continue;
		const fname = readCstrV(ram, pg, (base + nrva) >>> 0, 64);
		if (fname !== 'GetProcAddress') continue;
		const ord = readU16V(ram, pg, (base + ordsRva + i * 2) >>> 0);
		if (ord < 0) return 0;
		const fnRva = readU32V(ram, pg, (base + funcsRva + ord * 4) >>> 0);
		if (fnRva < 0) return 0;
		if (exportDirSize > 0 && fnRva >= exportDirRva && fnRva < exportDirRva + exportDirSize) return 0;
		return (base + fnRva) >>> 0;
	}
	return 0;
}

function discoverGetProcAddress(cpu: Cpu16, ram: Uint8Array, pg: Paging32, isWin9x: boolean): number {
	if (!isWin9x) {
		const teb = cpu.segCache[4].base >>> 0;
		if (teb >= 0x10000) {
			const peb = readU32V(ram, pg, (teb + 0x30) >>> 0);
			if (peb >= 0x10000 && peb < 0x8000_0000) {
				const ldr = readU32V(ram, pg, (peb + 0x0C) >>> 0);
				if (ldr >= 0x10000) {
					const head = (ldr + 0x0C) >>> 0;
					let cur = readU32V(ram, pg, head);
					for (let i = 0; i < 256 && cur > 0 && cur !== head; i++) {
						const base = readU32V(ram, pg, (cur + 0x18) >>> 0);
						if (base >= 0x10000) {
							const gpa = inspectKernel32Gpa(ram, pg, base);
							if (gpa !== 0) return gpa;
						}
						cur = readU32V(ram, pg, cur);
					}
				}
			}
		}
	}
	for (let addr = 0xBFF0_0000; addr < 0xC000_0000; addr = (addr + 0x10000) >>> 0) {
		const gpa = inspectKernel32Gpa(ram, pg, addr);
		if (gpa !== 0) return gpa;
	}
	return 0;
}

const USER32_NEEDLE = [0x75, 0x73, 0x65, 0x72, 0x33, 0x32, 0x2E, 0x64, 0x6C, 0x6C, 0x00]; // "user32.dll\0"

function findHeaderlessUser32ExportDir(
	ram: Uint8Array,
	pg: Paging32,
	base: number
): { numNames: number; funcsRva: number; namesRva: number; ordsRva: number } | null {
	const probe = new Uint8Array(4);
	if (!readGuestVirt(ram, pg, (base + 0x1000) >>> 0, probe)) return null;

	const pages: Array<{ rva: number; buf: Uint8Array }> = [];
	const nameRvas = new Set<number>();
	for (let rva = 0x1000; rva < 0x20000; rva += 0x1000) {
		const buf = new Uint8Array(0x1000);
		if (!readGuestVirt(ram, pg, (base + rva) >>> 0, buf)) continue;
		for (let i = 0; i <= 0x1000 - USER32_NEEDLE.length; i++) {
			let match = true;
			for (let k = 0; k < USER32_NEEDLE.length; k++) {
				let b = buf[i + k];
				if (b >= 0x41 && b <= 0x5A) b += 0x20;
				if (b !== USER32_NEEDLE[k]) {
					match = false;
					break;
				}
			}
			if (match) nameRvas.add(rva + i);
		}
		pages.push({ rva, buf });
	}
	if (nameRvas.size === 0) return null;

	for (const { buf } of pages) {
		for (let off = 0; off + 40 <= 0x1000; off += 4) {
			const chars = rd32(buf, off);
			const nameRva = rd32(buf, off + 12);
			if (chars !== 0 || !nameRvas.has(nameRva)) continue;
			const numFuncs = rd32(buf, off + 20);
			const numNames = rd32(buf, off + 24);
			const funcsRva = rd32(buf, off + 28);
			const namesRva = rd32(buf, off + 32);
			const ordsRva = rd32(buf, off + 36);
			if (
				numFuncs >= 100 && numFuncs <= 4096 &&
				numNames >= 100 && numNames <= numFuncs &&
				funcsRva >= 0x1000 && funcsRva < 0x40000 &&
				namesRva >= 0x1000 && namesRva < 0x40000 &&
				ordsRva >= 0x1000 && ordsRva < 0x40000
			) {
				return { numNames, funcsRva, namesRva, ordsRva };
			}
		}
	}
	return null;
}

function inspectUser32Pe(ram: Uint8Array, pg: Paging32, base: number, isWin9x: boolean): User32Target | null {
	let numSections = 0;
	let opt = 0;
	let optSize = 0;
	let exportDirRva = 0;
	let exportDirSize = 0;
	let numNames = 0;
	let funcsRva = 0;
	let namesRva = 0;
	let ordsRva = 0;

	if (readU16V(ram, pg, base) === 0x5A4D) {
		const lfanew = readU32V(ram, pg, (base + 0x3C) >>> 0);
		if (lfanew <= 0 || lfanew > 0x1000) return null;
		const pe = (base + lfanew) >>> 0;
		if (readU32V(ram, pg, pe) !== 0x0000_4550) return null;
		numSections = readU16V(ram, pg, (pe + 6) >>> 0);
		optSize = readU16V(ram, pg, (pe + 20) >>> 0);
		if (numSections < 0 || optSize < 0) return null;
		opt = (pe + 24) >>> 0;
		if (readU16V(ram, pg, opt) !== 0x010B) return null;
		exportDirRva = readU32V(ram, pg, (opt + 96) >>> 0);
		exportDirSize = readU32V(ram, pg, (opt + 100) >>> 0);
		if (exportDirRva <= 0) return null;

		const exp = (base + exportDirRva) >>> 0;
		const nameRva = readU32V(ram, pg, (exp + 12) >>> 0);
		if (nameRva <= 0) return null;
		const dllName = readCstrV(ram, pg, (base + nameRva) >>> 0, 64);
		if (!dllName || dllName.toLowerCase() !== 'user32.dll') return null;

		const rawNumNames = readU32V(ram, pg, (exp + 24) >>> 0);
		funcsRva = readU32V(ram, pg, (exp + 28) >>> 0);
		namesRva = readU32V(ram, pg, (exp + 32) >>> 0);
		ordsRva = readU32V(ram, pg, (exp + 36) >>> 0);
		if (rawNumNames <= 0 || funcsRva < 0 || namesRva < 0 || ordsRva < 0) return null;
		numNames = Math.min(rawNumNames, 4096);
	} else if (isWin9x) {
		const hdrless = findHeaderlessUser32ExportDir(ram, pg, base);
		if (!hdrless) return null;
		numNames = hdrless.numNames;
		funcsRva = hdrless.funcsRva;
		namesRva = hdrless.namesRva;
		ordsRva = hdrless.ordsRva;
	} else {
		return null;
	}

	const changeName = isWin9x ? 'ChangeDisplaySettingsA' : 'ChangeDisplaySettingsW';
	const hookNames = isWin9x ? HOOK_NAMES_9X : HOOK_NAMES_NT;

	let changeDisplayVa = 0;
	const hooksWithPriority: Array<{ hook: EntryHook; priority: number }> = [];
	const shell: User32ShellApi = {
		findWindowVa: 0,
		findWindowExVa: 0,
		getWindowVa: 0,
		getWindowRectVa: 0,
		setWindowPosVa: 0,
		sendMsgTimeoutVa: 0,
		sendNotifyMsgVa: 0,
		postMsgVa: 0,
		redrawWindowVa: 0,
		getForegroundVa: 0,
		isZoomedVa: 0,
		isWindowVisibleVa: 0,
		systemParamsInfoVa: 0,
	};
	const origBuf = new Uint8Array(3);

	for (let i = 0; i < numNames; i++) {
		const nrva = readU32V(ram, pg, (base + namesRva + i * 4) >>> 0);
		if (nrva < 0) continue;
		const fname = readCstrV(ram, pg, (base + nrva) >>> 0, 64);
		if (!fname) continue;
		const isChange = fname === changeName;
		const hookIdx = hookNames.indexOf(fname);
		const isShellExp = isShellExportName(fname, isWin9x);
		if (!isChange && hookIdx < 0 && !isShellExp) continue;
		const ord = readU16V(ram, pg, (base + ordsRva + i * 2) >>> 0);
		if (ord < 0) continue;
		const fnRva = readU32V(ram, pg, (base + funcsRva + ord * 4) >>> 0);
		if (fnRva < 0) continue;
		if (exportDirSize > 0 && fnRva >= exportDirRva && fnRva < exportDirRva + exportDirSize) continue;
		const fnVa = (base + fnRva) >>> 0;
		if (isChange) changeDisplayVa = fnVa;
		if (isShellExp) recordShellExport(shell, fname, fnVa, isWin9x);
		if (hookIdx >= 0) {
			const phys = translate3(ram, pg, fnVa);
			if (phys && readGuestVirt(ram, pg, fnVa, origBuf)) {
				hooksWithPriority.push({
					hook: {
						va: fnVa,
						phys,
						orig: [origBuf[0], origBuf[1], origBuf[2]],
						armed: false,
					},
					priority: hookIdx,
				});
			}
		}
	}
	hooksWithPriority.sort((a, b) => a.priority - b.priority);
	const hooks = hooksWithPriority.map((h) => h.hook);

	if (changeDisplayVa === 0 || hooks.length === 0) return null;

	let retVa = 0;
	for (const h of hooks) {
		retVa = findPaddingNear(ram, pg, h.va);
		if (retVa !== 0) break;
	}
	if (retVa === 0) {
		retVa = findPaddingNear(ram, pg, changeDisplayVa);
	}
	if (retVa === 0) {
		const secStart = (opt + optSize) >>> 0;
		const maxSec = Math.min(numSections, 32);
		for (let s = 0; s < maxSec; s++) {
			const sh = (secStart + s * 40) >>> 0;
			const chars = readU32V(ram, pg, (sh + 36) >>> 0);
			if (chars < 0 || (chars & 0x2000_0000) === 0) continue;
			const vsize = readU32V(ram, pg, (sh + 8) >>> 0);
			const vaddr = readU32V(ram, pg, (sh + 12) >>> 0);
			if (vsize < 0 || vaddr < 0) continue;
			const pageEnd = ((vaddr + vsize + 0xFFF) & ~0xFFF) >>> 0;
			const slackRva = ((vaddr + vsize + 3) & ~3) >>> 0;
			if (slackRva + 3 <= pageEnd) {
				const cand = (base + slackRva) >>> 0;
				if (translate3(ram, pg, cand)) {
					retVa = cand;
					break;
				}
			}
			const maxPages = Math.min(((vsize + 0xFFF) >>> 12), 96);
			for (let p = 0; p < maxPages; p++) {
				const pageVa = (base + (((vaddr + p * 0x1000) & ~0xFFF) >>> 0)) >>> 0;
				const cand = findPaddingInPage(ram, pg, pageVa);
				if (cand !== 0) {
					retVa = cand;
					break;
				}
			}
			if (retVa !== 0) break;
		}
	}

	let retPhys: [number, number, number] = [0, 0, 0];
	let retOrig: [number, number, number] = [0, 0, 0];
	if (retVa !== 0) {
		const rp = translate3(ram, pg, retVa);
		if (rp && readGuestVirt(ram, pg, retVa, origBuf)) {
			retPhys = rp;
			retOrig = [origBuf[0], origBuf[1], origBuf[2]];
		} else {
			retVa = 0;
		}
	}

	return {
		baseVa: base,
		isWin9x,
		changeDisplayVa,
		retVa,
		retPhys,
		retOrig,
		retArmed: false,
		hooks,
		shell,
		getProcAddrVa: 0,
	};
}

function peDllImageBase32(ram: Uint8Array, pa: number): { imageBase: number; isWin9x: boolean } | null {
	if (pa + 0x200 > ram.length || ram[pa] !== 0x4D || ram[pa + 1] !== 0x5A) return null;
	const lfanew = rd32(ram, pa + 0x3C);
	if (lfanew < 0x40 || lfanew + 0x98 > 0x1000) return null;
	const pe = pa + lfanew;
	if (rd32(ram, pe) !== 0x0000_4550) return null;
	const chars = rd16(ram, pe + 22);
	if ((chars & 0x2000) === 0) return null;
	const opt = pe + 24;
	if (rd16(ram, opt) !== 0x010B) return null;
	const imageBase = rd32(ram, opt + 28);
	const exportDirRva = rd32(ram, opt + 96);
	if (imageBase < 0x1000_0000 || exportDirRva === 0) return null;
	const isWin9x = imageBase >= 0xBF00_0000 && imageBase < 0xC000_0000;
	return { imageBase, isWin9x };
}

function derivePaging32(ram: Uint8Array, va: number, targetPa: number, pse: boolean): Paging32 | null {
	const v = va >>> 0;
	const pdeIdx = (v >>> 22) & 0x3FF;
	const pteIdx = (v >>> 12) & 0x3FF;
	const wantPte = ((targetPa & 0xFFFF_F000) | 1) >>> 0;
	const ptCandidates: number[] = [];
	const limit = Math.min(ram.length, 512 * 1024 * 1024);

	for (let pt = 0x1000; pt + 0x1000 <= limit; pt += 0x1000) {
		const pte = rd32(ram, pt + pteIdx * 4);
		if ((pte & 0xFFFF_F001) === wantPte) {
			ptCandidates.push(pt);
			if (ptCandidates.length >= 64) break;
		}
	}
	if (ptCandidates.length === 0) return null;

	const ptSet = new Set(ptCandidates);
	for (let pd = 0x1000; pd + 0x1000 <= limit; pd += 0x1000) {
		const pde = rd32(ram, pd + pdeIdx * 4);
		if ((pde & 1) === 0 || (pde & 0x80) !== 0) continue;
		const ptAddr = (pde & 0xFFFF_F000) >>> 0;
		if (!ptSet.has(ptAddr)) continue;
		// Verify kernel space (0x80000000) is mapped in this page directory.
		const kernPde = rd32(ram, pd + 0x200 * 4);
		if ((kernPde & 1) === 0) continue;
		return { cr3: pd, pae: false, pse };
	}
	return null;
}

function probeKnownUser32(cpu: Cpu16, ram: Uint8Array): User32Target | null {
	const curPg = cpuPaging(cpu);
	for (const base of KNOWN_USER32_NT_BASES) {
		const t = inspectUser32Pe(ram, curPg, base, false);
		if (t) return t;
	}
	for (const base of KNOWN_USER32_9X_BASES) {
		const t = inspectUser32Pe(ram, curPg, base, true);
		if (t) return t;
	}
	for (const pg of KNOWN_NT_PAGING) {
		for (const base of KNOWN_USER32_NT_BASES) {
			if (translateRo32(ram, pg, base) >= 0) {
				const t = inspectUser32Pe(ram, pg, base, false);
				if (t) return t;
			}
		}
	}
	for (const pg of KNOWN_9X_PAGING) {
		for (const base of KNOWN_USER32_9X_BASES) {
			if (translateRo32(ram, pg, base) >= 0 || translateRo32(ram, pg, (base + 0x1000) >>> 0) >= 0) {
				const t = inspectUser32Pe(ram, pg, base, true);
				if (t) return t;
			}
		}
	}
	return null;
}

function discoverUser32Cpl3(cpu: Cpu16, ram: Uint8Array): User32Target | null {
	const pg = cpuPaging(cpu);
	const teb = cpu.segCache[4].base >>> 0;
	if (teb >= 0x10000) {
		const peb = readU32V(ram, pg, (teb + 0x30) >>> 0);
		if (peb >= 0x10000 && peb < 0x8000_0000) {
			const ldr = readU32V(ram, pg, (peb + 0x0C) >>> 0);
			if (ldr >= 0x10000) {
				const head = (ldr + 0x0C) >>> 0;
				let cur = readU32V(ram, pg, head);
				for (let i = 0; i < 256 && cur > 0 && cur !== head; i++) {
					const base = readU32V(ram, pg, (cur + 0x18) >>> 0);
					if (base >= 0x10000) {
						const t = inspectUser32Pe(ram, pg, base, false);
						if (t) return t;
					}
					cur = readU32V(ram, pg, cur);
				}
			}
		}
	}
	// Fallback for Win95/98/Me: USER32.dll lives in the shared 0xBF000000..0xC0000000 arena.
	for (let addr = 0xBF00_0000; addr < 0xC000_0000; addr = (addr + 0x10000) >>> 0) {
		const t = inspectUser32Pe(ram, pg, addr, true);
		if (t) return t;
	}
	return null;
}

function discoverUser32Phys(cpu: Cpu16, ram: Uint8Array): User32Target | null {
	const curPg = cpuPaging(cpu);
	const scanEnd = Math.min(ram.length, 512 * 1024 * 1024);
	let derivedPg: Paging32 | null = null;
	let deriveCalls = 0;

	for (let pa = 0x10_0000; pa + 0x1000 <= scanEnd; pa += 0x1000) {
		const info = peDllImageBase32(ram, pa);
		if (!info) continue;
		const { imageBase, isWin9x } = info;
		const tCur = inspectUser32Pe(ram, curPg, imageBase, isWin9x);
		if (tCur) return tCur;
		if (translateRo32(ram, curPg, imageBase) === pa) continue;

		if (derivedPg) {
			const tDer = inspectUser32Pe(ram, derivedPg, imageBase, isWin9x);
			if (tDer) return tDer;
			if (translateRo32(ram, derivedPg, imageBase) === pa) continue;
		}
		if (!curPg.pae && deriveCalls < 64) {
			deriveCalls++;
			const pg = derivePaging32(ram, imageBase, pa, curPg.pse);
			if (pg) {
				derivedPg = pg;
				const tDer = inspectUser32Pe(ram, pg, imageBase, isWin9x);
				if (tDer) return tDer;
			}
		}
	}
	return null;
}

function isVgapnpDynamicEntry(ram: Uint8Array, pa: number, mode: number, lfbBase: number): boolean {
	if (pa < 0x10_0000 || pa + VGAPNP_MODE_SIZE > ram.length) return false;
	const expectedBpp = mode === VBE_LFB_DYNAMIC_16BPP ? 16 : mode === VBE_LFB_DYNAMIC_32BPP ? 32 : 0;
	if (expectedBpp === 0) return false;
	if (rd16(ram, pa + 0x24) !== 0x4F02 || rd16(ram, pa + 0x26) !== mode) return false;
	const lfb = rd32(ram, pa + 0x28);
	if (lfb !== lfbBase && lfb !== LFB_BASE_DEFAULT) return false;
	if (rd16(ram, pa + 0x0A) !== 1 || rd16(ram, pa + 0x0C) !== expectedBpp) return false;
	const w = rd16(ram, pa + 0x12);
	const h = rd16(ram, pa + 0x14);
	const stride = rd32(ram, pa + 0x18);
	const bitmapW = rd32(ram, pa + 0x38);
	return w >= 320 && w <= 4096 && h >= 200 && h <= 4096 && stride === w * (expectedBpp / 8) && bitmapW === w;
}

function isFramebufDevmode(ram: Uint8Array, pa: number, expectedBpp: number): boolean {
	if (pa < 0x10_0000 || pa + DEVMODEW_SIZE > ram.length) return false;
	for (let i = 0; i < FRAMEBUF_UTF16.length; i++) {
		if (ram[pa + i] !== FRAMEBUF_UTF16[i]) return false;
	}
	if (rd16(ram, pa + 68) !== DEVMODEW_SIZE) return false;
	if ((rd32(ram, pa + 72) & (DM_PELSWIDTH | DM_PELSHEIGHT)) !== (DM_PELSWIDTH | DM_PELSHEIGHT)) return false;
	const bpp = rd32(ram, pa + 168);
	if (expectedBpp > 0 ? bpp !== expectedBpp : bpp !== 16 && bpp !== 32) return false;
	const w = rd32(ram, pa + 172);
	const h = rd32(ram, pa + 176);
	return w >= 320 && w <= 4096 && h >= 200 && h <= 4096;
}

function isVmiEntry(ram: Uint8Array, pa: number, expectedLen: number, expectedBpp: number): boolean {
	if ((expectedLen !== 0x74 && expectedLen !== 0x50) || pa < 0x10_0000 || pa + expectedLen > ram.length) return false;
	if (rd32(ram, pa) !== expectedLen) return false;
	const w = rd32(ram, pa + 0x08);
	const h = rd32(ram, pa + 0x0C);
	const stride = rd32(ram, pa + 0x10);
	const planes = rd32(ram, pa + 0x14);
	const bpp = rd32(ram, pa + 0x18);
	if (planes !== 1 || w < 320 || w > 4096 || h < 200 || h > 4096) return false;
	if (expectedBpp > 0 ? bpp !== expectedBpp : bpp !== 16 && bpp !== 32) return false;
	if (stride !== w * (bpp / 8)) return false;
	const rm = rd32(ram, pa + 0x34);
	const gm = rd32(ram, pa + 0x38);
	const bm = rd32(ram, pa + 0x3C);
	if (bpp === 32) return rm === 0x00FF_0000 && gm === 0x0000_FF00 && bm === 0x0000_00FF;
	if (bpp === 16) return rm === 0x0000_F800 && gm === 0x0000_07E0 && bm === 0x0000_001F;
	return false;
}

function isVbempNt4ModeInfo(ram: Uint8Array, pa: number, lfbBase: number): boolean {
	if (pa < 0x10_0000 || pa + 0x40 > ram.length) return false;
	const lfb = rd32(ram, pa + 0x28);
	if (lfb !== lfbBase && lfb !== LFB_BASE_DEFAULT) return false;
	if (ram[pa + 0x18] !== 1 || ram[pa + 0x19] !== 32) return false;
	const pitch = rd16(ram, pa + 0x10);
	const w = rd16(ram, pa + 0x12);
	const h = rd16(ram, pa + 0x14);
	return w >= 320 && w <= 4096 && h >= 200 && h <= 4096 && pitch === w * 4;
}

function makeU32View(ram: Uint8Array): Uint32Array | null {
	return (ram.byteOffset & 3) === 0 && (ram.byteLength & 3) === 0
		? new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2)
		: null;
}

function isZeroPage(ram: Uint8Array, u32: Uint32Array | null, pageStart: number, pageEnd: number): boolean {
	if (u32 !== null && ((pageStart | pageEnd) & 3) === 0) {
		const start = pageStart >>> 2;
		const end = pageEnd >>> 2;
		for (let i = start; i < end; i++) {
			if (u32[i] !== 0) return false;
		}
		return true;
	}
	for (let i = pageStart; i < pageEnd; i++) {
		if (ram[i] !== 0) return false;
	}
	return true;
}

export function scanGuestDynamicModes(ram: Uint8Array, lfbBase: number): DynamicModeCache {
	const cache = createEmptyModeCache(true);
	const scanEnd = Math.min(ram.length, DYNAMIC_MODE_SCAN_CAP);
	if (scanEnd <= 0x10_0004) return cache;

	const sig16 = (((VBE_LFB_DYNAMIC_16BPP << 16) | 0x4F02) >>> 0);
	const sig32 = (((VBE_LFB_DYNAMIC_32BPP << 16) | 0x4F02) >>> 0);
	const FRAMEBUF_PREFIX = 0x0072_0066;
	const u32 = makeU32View(ram);

	const scanDynamicRange = (rangeStart: number, rangeEnd: number): void => {
		for (let pageStart = rangeStart; pageStart + 4 <= rangeEnd; pageStart += 0x1000) {
			const pageEnd = Math.min(pageStart + 0x1000, rangeEnd);
			if (isZeroPage(ram, u32, pageStart, pageEnd)) continue;
			for (let pa = pageStart; pa + 4 <= pageEnd; pa += 4) {
				const word = rd32(ram, pa);
				if (word === 0) continue;
				if (word === sig16 || word === sig32) {
					const mode = (word >>> 16) & 0xFFFF;
					const basePa = pa - 0x24;
					if (basePa >= 0x10_0000 && isVgapnpDynamicEntry(ram, basePa, mode, lfbBase)) {
						cache.vgapnpModes.push([basePa, mode]);
					}
				} else if (word === FRAMEBUF_PREFIX) {
					if (
						isFramebufDevmode(ram, pa, 32) &&
						rd32(ram, pa + 172) === 2560 &&
						rd32(ram, pa + 176) === 1440
					) {
						for (let step = 1; step <= 2; step++) {
							const cand = pa + step * DEVMODEW_SIZE;
							if (isFramebufDevmode(ram, cand, 0)) {
								cache.win32kDevmodes.push([cand, rd32(ram, cand + 168)]);
							}
						}
					}
				} else if (word === 0x74 || word === 0x50) {
					if (isVmiEntry(ram, pa, word, 0)) {
						const modeIdx = rd32(ram, pa + 0x04);
						const w = rd32(ram, pa + 0x08);
						const h = rd32(ram, pa + 0x0C);
						const bpp = rd32(ram, pa + 0x18);
						const lowMode = modeIdx & 0x0FFF;
						if (lowMode === VBE_DYNAMIC_MODE_16BPP || lowMode === VBE_DYNAMIC_MODE_32BPP) {
							cache.vmiEntries.push([pa, word, bpp]);
						} else if (w === 2560 && h === 1440 && bpp === 32) {
							for (let step = 1; step <= 2; step++) {
								const cand = pa + step * word;
								if (isVmiEntry(ram, cand, word, 0)) {
									cache.vmiEntries.push([cand, word, rd32(ram, cand + 0x18)]);
								}
							}
						}
					}
				}
			}
		}
	};

	// Scan the bounded kernel-space window first; only sweep up to 1 GiB if nothing matched.
	const fastEnd = Math.min(scanEnd, DYNAMIC_MODE_KERNEL_SCAN_CAP);
	scanDynamicRange(0x10_0000, fastEnd);
	if (
		fastEnd < scanEnd &&
		cache.vgapnpModes.length === 0 &&
		cache.win32kDevmodes.length === 0 &&
		cache.vmiEntries.length === 0
	) {
		scanDynamicRange(fastEnd, scanEnd);
	}

	if (cache.vgapnpModes.length === 0 && cache.win32kDevmodes.length === 0 && cache.vmiEntries.length === 0) {
		let modeNumPa = -1;
		for (let pPage = 0x10_0000; pPage + 24 <= scanEnd && modeNumPa < 0; pPage += 0x1000) {
			const pEnd = Math.min(pPage + 0x1000, scanEnd);
			if (isZeroPage(ram, u32, pPage, pEnd)) continue;
			for (let p = pPage; p < pEnd && p + 24 <= scanEnd; p += 2) {
				if (ram[p] === 0x01 && ram[p + 1] === 0x41 && ram[p + 2] === 0x03 && ram[p + 3] === 0x41) {
					let ok = true;
					for (let k = 4; k < 24; k++) {
						if (ram[p + k] !== NT4_MODE_NUMS[k]) {
							ok = false;
							break;
						}
					}
					if (ok) {
						modeNumPa = p + 18;
						break;
					}
				}
			}
		}
		if (modeNumPa >= 0) {
			const b0 = lfbBase & 0xFF;
			const b1 = (lfbBase >>> 8) & 0xFF;
			const b2 = (lfbBase >>> 16) & 0xFF;
			const b3 = (lfbBase >>> 24) & 0xFF;
			let foundPair = false;
			for (let qPage = 0x10_0000; qPage + 0x2C + 0x1FE <= scanEnd && !foundPair; qPage += 0x1000) {
				const qEnd = Math.min(qPage + 0x1000, scanEnd);
				if (isZeroPage(ram, u32, qPage, qEnd)) continue;
				// Step back 3 bytes so a cross-page LFB address (e.g. 0xE0000000 LE) still matches.
				const qStart = Math.max(0x10_0000, qPage - 3);
				for (let q = qStart; q < qEnd && q + 0x2C + 0x1FE <= scanEnd; q++) {
					if (ram[q + 0x28] === b0 && ram[q + 0x29] === b1 && ram[q + 0x2A] === b2 && ram[q + 0x2B] === b3) {
						if (
							isVbempNt4ModeInfo(ram, q, lfbBase) &&
							isVbempNt4ModeInfo(ram, q + 0xFF, lfbBase) &&
							isVbempNt4ModeInfo(ram, q + 0x1FE, lfbBase) &&
							rd16(ram, q + 0x12) === 640 &&
							rd16(ram, q + 0x14) === 480 &&
							rd16(ram, q + 0xFF + 0x12) === 800 &&
							rd16(ram, q + 0xFF + 0x14) === 600 &&
							rd16(ram, q + 0x1FE + 0x12) === 1024 &&
							rd16(ram, q + 0x1FE + 0x14) === 768
						) {
							cache.vbempNt4Pair = [
								[q, modeNumPa],
								[q + 0xFF, modeNumPa + 2],
							];
							cache.nt4OrigMn = [
								rd16(ram, modeNumPa) || 0x4140,
								rd16(ram, modeNumPa + 2) || 0x4141,
							];
							foundPair = true;
							break;
						}
					}
				}
			}
		}
	}

	return cache;
}

function findNt4CachedFramebufDevmodes(ram: Uint8Array, w: number, h: number): number[] {
	const found: number[] = [];
	const scanEnd = Math.min(ram.length, DYNAMIC_MODE_SCAN_CAP);
	const FRAMEBUF_PREFIX = 0x0072_0066;
	const u32 = makeU32View(ram);
	for (let pageStart = 0x10_0000; pageStart + DEVMODEW_SIZE <= scanEnd; pageStart += 0x1000) {
		const pageEnd = Math.min(pageStart + 0x1000, scanEnd);
		if (isZeroPage(ram, u32, pageStart, pageEnd)) continue;
		for (let pa = pageStart; pa < pageEnd && pa + DEVMODEW_SIZE <= scanEnd; pa += 4) {
			if (rd32(ram, pa) === FRAMEBUF_PREFIX) {
				if (
					isFramebufDevmode(ram, pa, 32) &&
					rd32(ram, pa + 172) === w &&
					rd32(ram, pa + 176) === h &&
					!found.includes(pa)
				) {
					found.push(pa);
				}
			}
		}
	}
	return found;
}

/**
 * Alternates NT 4.0 vbemp.sys dynamic mode slot parity and claims all win32k.sys cached
 * "framebuf" DEVMODEW copies without overwriting the currently active mode's entries.
 */
export function updateNt4DmSlots(
	ram: Uint8Array,
	cache: DynamicModeCache,
	curSvga: [number, number] | null,
): void {
	if (cache.vbempNt4Pair === null) return;
	if (cache.initialNt4Dim === null && curSvga !== null) {
		cache.initialNt4Dim = curSvga;
	}
	if (cache.lastNt4Dim === null) return;

	const [pw, ph] = cache.lastNt4Dim;
	cache.nt4SlotParity ^= 1;
	const claimSlot = (slot: number, w: number, h: number): void => {
		const other = slot ^ 1;
		const matches = findNt4CachedFramebufDevmodes(ram, w, h);
		for (const dm of matches) {
			if (cache.nt4DmSlot[other] === dm || cache.nt4DmExtra[other].includes(dm)) {
				continue;
			}
			if (cache.nt4DmSlot[slot] < 0) {
				cache.nt4DmSlot[slot] = dm;
			} else if (cache.nt4DmSlot[slot] !== dm && !cache.nt4DmExtra[slot].includes(dm)) {
				cache.nt4DmExtra[slot].push(dm);
			}
		}
	};
	const prevSlot = cache.nt4SlotParity ^ 1;
	const curSlot = cache.nt4SlotParity;
	if (cache.nt4DmSlot[prevSlot] < 0) {
		claimSlot(prevSlot, pw, ph);
	}
	if (cache.nt4DmSlot[1] < 0 && cache.initialNt4Dim !== null) {
		claimSlot(1, cache.initialNt4Dim[0], cache.initialNt4Dim[1]);
	}
	if (cache.nt4DmSlot[curSlot] < 0) {
		const [miPa] = cache.vbempNt4Pair[curSlot];
		const miW = rd16(ram, miPa + 0x12);
		const miH = rd16(ram, miPa + 0x14);
		if (curSvga === null || miW !== curSvga[0] || miH !== curSvga[1]) {
			claimSlot(curSlot, miW, miH);
		}
	}
}

function nextPowerOfTwo(v: number): number {
	let p = 1;
	while (p < v && p < 0x4000_0000) p <<= 1;
	return p;
}

export function applyDynamicModePatches(
	ram: Uint8Array,
	cache: DynamicModeCache,
	width: number,
	height: number,
	vramCap: number,
	curSvga: [number, number] | null = null,
): number {
	let count = 0;
	const cap = Math.max(vramCap, 0x20_0000);

	for (const [pa, mode] of cache.vgapnpModes) {
		const bpp = mode === VBE_LFB_DYNAMIC_16BPP ? 16 : 32;
		const stride = width * (bpp / 8);
		const rawFb = stride * height;
		const fbSize = Math.min(cap, Math.max(0x20_0000, nextPowerOfTwo(rawFb)));
		wr16(ram, pa + 0x0E, (width / 8) | 0);
		wr16(ram, pa + 0x10, (height / 16) | 0);
		wr16(ram, pa + 0x12, width);
		wr16(ram, pa + 0x14, height);
		wr32(ram, pa + 0x18, stride);
		wr32(ram, pa + 0x1C, fbSize);
		wr32(ram, pa + 0x30, fbSize);
		wr32(ram, pa + 0x34, fbSize);
		wr32(ram, pa + 0x38, width);
		count++;
	}

	for (const [pa] of cache.win32kDevmodes) {
		wr32(ram, pa + 172, width);
		wr32(ram, pa + 176, height);
		count++;
	}

	for (const [pa, , bpp] of cache.vmiEntries) {
		const oldW = rd32(ram, pa + 0x08);
		const oldH = rd32(ram, pa + 0x0C);
		const oldBmW = rd32(ram, pa + 0x44);
		const oldBmH = rd32(ram, pa + 0x48);
		wr32(ram, pa + 0x08, width);
		wr32(ram, pa + 0x0C, height);
		wr32(ram, pa + 0x10, width * (bpp / 8));
		if (oldBmW === oldW) wr32(ram, pa + 0x44, width);
		if (oldBmH === oldH) wr32(ram, pa + 0x48, height);
		count++;
	}

	if (cache.vbempNt4Pair) {
		const idx = cache.nt4SlotParity & 1;
		const other = idx ^ 1;
		const [, otherMnPa] = cache.vbempNt4Pair[other];
		const origOther = cache.nt4OrigMn[other] || (other === 0 ? 0x4140 : 0x4141);
		// Restore the inactive slot's original mode number so consecutive NT 4.0 resizes never
		// leave two slots aliased to 0x4161 (which mismatches vbemp ScreenStride vs SVGA xres).
		wr16(ram, otherMnPa, origOther);

		const [miPa, mnPa] = cache.vbempNt4Pair[idx];
		const pitch = (width * 4) & 0xFFFF;
		const dynMode = idx === 0 ? VBE_LFB_DYNAMIC_32BPP : VBE_LFB_DYNAMIC_32BPP_ALT;
		wr16(ram, mnPa, dynMode);
		wr16(ram, miPa + 0x10, pitch);
		wr16(ram, miPa + 0x12, width);
		wr16(ram, miPa + 0x14, height);
		wr16(ram, miPa + 0x32, pitch);
		count++;
		const primaryDm = cache.nt4DmSlot[idx];
		const dmMatchesCurSvga = (pa: number): boolean =>
			curSvga !== null && rd32(ram, pa + 172) === curSvga[0] && rd32(ram, pa + 176) === curSvga[1];
		if (primaryDm >= 0 && isFramebufDevmode(ram, primaryDm, 32) && !dmMatchesCurSvga(primaryDm)) {
			wr32(ram, primaryDm + 172, width);
			wr32(ram, primaryDm + 176, height);
			count++;
		}
		for (const dmPa of cache.nt4DmExtra[idx]) {
			if (dmPa >= 0 && isFramebufDevmode(ram, dmPa, 32) && !dmMatchesCurSvga(dmPa)) {
				wr32(ram, dmPa + 172, width);
				wr32(ram, dmPa + 176, height);
				count++;
			}
		}
	}

	return count;
}

function fallbackModesFor(w: number, h: number): Array<[number, number]> {
	const fitting: Array<[number, number]> = [];
	for (const [mw, mh] of FALLBACK_MODES) {
		if (mw <= w && mh <= h && !(mw === w && mh === h)) {
			fitting.push([mw, mh]);
		}
	}
	fitting.sort((a, b) => {
		const areaDiff = b[0] * b[1] - a[0] * a[1];
		if (areaDiff !== 0) return areaDiff;
		return (Math.abs(a[0] - w) + Math.abs(a[1] - h)) - (Math.abs(b[0] - w) + Math.abs(b[1] - h));
	});
	if (fitting.length === 0 && !(w === 640 && h === 480)) {
		fitting.push([640, 480]);
	}
	return fitting;
}

export class GuestDisplayResizer {
	private pending: ResizeRequest | null = null;
	private target: User32Target | null = null;
	private modeCache: DynamicModeCache = createEmptyModeCache(false);
	private inFlight: SavedCall | null = null;
	private inFlightInstrs = 0;
	private sincePoll = 0;
	private physScanAttempted = false;

	isActive(): boolean {
		return this.pending !== null || this.inFlight !== null;
	}

	isInFlight(): boolean {
		return this.inFlight !== null;
	}

	reset(machine?: VibeDosMachine): void {
		if (machine) {
			this.disarmAllHooks(machine);
			this.disarmRet(machine);
			machine.svga.setResizeHold(false);
		}
		this.pending = null;
		this.target = null;
		this.modeCache = createEmptyModeCache(false);
		this.inFlight = null;
		this.inFlightInstrs = 0;
		this.sincePoll = 0;
		this.physScanAttempted = false;
	}

	request(machine: VibeDosMachine, width: number, height: number, bpp: number): void {
		if (machine.cpu.isLongMode64()) return;
		const protectedMode = (machine.cpu.mmu.cr0 & 1) !== 0;
		const paging = (machine.cpu.mmu.cr0 & 0x8000_0000) !== 0;
		if (!protectedMode || !paging || !machine.svga.isActiveForRender()) {
			if (this.inFlight === null) machine.svga.setResizeHold(false);
			return;
		}

		const mode = machine.svga.getMode();
		if (this.inFlight === null && machine.svga.isEnabled() && mode.width === width && mode.height === height) {
			this.disarmAllHooks(machine);
			machine.svga.setResizeHold(false);
			this.pending = null;
			return;
		}
		if (
			this.pending &&
			this.pending.requestedWidth === width &&
			this.pending.requestedHeight === height &&
			this.pending.bpp === bpp
		) {
			return;
		}
		if (this.inFlight === null) {
			this.disarmAllHooks(machine);
		}

		if (this.target === null) {
			const probed = probeKnownUser32(machine.cpu, machine.memory.ram);
			if (probed) this.target = probed;
		}
		// Defer patching while a previous resize or ShellRealign call is in-flight so NT 4.0
		// never sees mutated mode tables mid-ChangeDisplaySettings / mid-PosTray.
		const needsModePatch = this.inFlight !== null;
		if (!needsModePatch) {
			this.patchGuestDynamicModes(machine, width, height);
		}
		this.pending = {
			requestedWidth: width,
			requestedHeight: height,
			width,
			height,
			bpp,
			includeBpp: bpp >= 16,
			attempts: 0,
			polls: 0,
			isFallback: false,
			needsModePatch,
			fallbacks: fallbackModesFor(width, height),
		};
		this.sincePoll = POLL_INTERVAL_DISCOVER;
	}

	private patchGuestDynamicModes(machine: VibeDosMachine, width: number, height: number): number {
		if (this.target?.isWin9x) return 0;
		const ram = machine.memory.ram;
		const lfbBase = machine.svga.lfbBase >>> 0;
		const vramCap = machine.svga.vram.length;

		const hasCache =
			this.modeCache.vgapnpModes.length > 0 ||
			this.modeCache.win32kDevmodes.length > 0 ||
			this.modeCache.vmiEntries.length > 0 ||
			this.modeCache.vbempNt4Pair !== null;

		if (hasCache) {
			const pair = this.modeCache.vbempNt4Pair;
			const valid =
				this.modeCache.vgapnpModes.every(([pa, m]) => isVgapnpDynamicEntry(ram, pa, m, lfbBase)) &&
				this.modeCache.win32kDevmodes.every(([pa, b]) => isFramebufDevmode(ram, pa, b)) &&
				this.modeCache.vmiEntries.every(([pa, l, b]) => isVmiEntry(ram, pa, l, b)) &&
				(pair === null ||
					(isVbempNt4ModeInfo(ram, pair[0][0], lfbBase) && isVbempNt4ModeInfo(ram, pair[1][0], lfbBase)));
			if (!valid) {
				this.modeCache = createEmptyModeCache(false);
			}
		}

		if (
			this.modeCache.vgapnpModes.length === 0 &&
			this.modeCache.win32kDevmodes.length === 0 &&
			this.modeCache.vmiEntries.length === 0 &&
			this.modeCache.vbempNt4Pair === null &&
			!this.modeCache.scannedOnce
		) {
			this.modeCache = scanGuestDynamicModes(ram, lfbBase);
		}

		const mode = machine.svga.isEnabled() ? machine.svga.getMode() : null;
		const curSvga: [number, number] | null =
			mode !== null && mode.width > 0 && mode.height > 0 ? [mode.width, mode.height] : null;
		updateNt4DmSlots(ram, this.modeCache, curSvga);

		return applyDynamicModePatches(ram, this.modeCache, width, height, vramCap, curSvga);
	}

	poll(machine: VibeDosMachine, executed: number): void {
		const cpu = machine.cpu;
		if (this.inFlight !== null) {
			this.inFlightInstrs += executed;
			const timeout = this.inFlight.shellState !== null ? SHELL_STEP_TIMEOUT_INSTRS : IN_FLIGHT_TIMEOUT_INSTRS;
			if (this.inFlightInstrs >= timeout) {
				this.disarmRet(machine);
				machine.svga.setResizeHold(false);
				this.inFlight = null;
				this.inFlightInstrs = 0;
			} else {
				return;
			}
		}
		if (!this.pending) return;
		this.sincePoll += executed;
		const interval = this.target === null ? POLL_INTERVAL_DISCOVER : POLL_INTERVAL_ARMED;
		if (this.sincePoll < interval && !cpu.halted) return;
		this.sincePoll = 0;

		const req = this.pending;
		if (req.needsModePatch) {
			req.needsModePatch = false;
			machine.svga.setPreferredDisplaySize(req.width, req.height);
			this.patchGuestDynamicModes(machine, req.width, req.height);
		}
		req.polls++;

		if (machine.svga.isEnabled()) {
			const mode = machine.svga.getMode();
			if (mode.width === req.width && mode.height === req.height) {
				this.disarmAllHooks(machine);
				machine.svga.setResizeHold(false);
				this.pending = null;
				return;
			}
		}

		if (cpu.isLongMode64() || (cpu.mmu.cr0 & 1) === 0 || (cpu.mmu.cr0 & 0x8000_0000) === 0 || !machine.svga.isActiveForRender()) {
			machine.svga.setResizeHold(false);
			this.pending = null;
			return;
		}

		if (this.target === null) {
			if (req.polls > 300) {
				machine.svga.setResizeHold(false);
				this.pending = null;
				return;
			}
			let found: User32Target | null = null;
			if (cpu.cpl === 3) {
				found = discoverUser32Cpl3(cpu, machine.memory.ram);
			}
			if (!found) {
				found = probeKnownUser32(cpu, machine.memory.ram);
			}
			if (!found && !this.physScanAttempted && (req.polls === 1 || req.polls % 40 === 0)) {
				this.physScanAttempted = true;
				found = discoverUser32Phys(cpu, machine.memory.ram);
			}
			if (found) {
				this.target = found;
			}
		}

		if (this.target !== null) {
			this.armHooksIfMapped(machine);
		}

		// Gently wake a halted desktop with a harmless Left Ctrl break (0x9D).
		// Never inject Shift (can trigger StickyKeys) or stray input into an active guest.
		if (cpu.halted && req.polls % 15 === 1 && machine.memory.isKeyboardControllerIdle()) {
			machine.memory.pushHardwareScancode(0x9D);
		}
	}

	onEntryTrap(cpu: Cpu16, machine: VibeDosMachine): void {
		const trapVa = (cpu.eip - 3) >>> 0;
		this.disarmAllHooks(machine);
		cpu.eip = trapVa;

		if (cpu.cpl !== 3 || this.inFlight !== null || !this.pending || !this.target) return;
		if (cpu.isLongMode64()) return;

		const req = this.pending;
		const target = this.target;
		const ram = machine.memory.ram;
		const pg = cpuPaging(cpu);

		const procLower = target.isWin9x ? '' : readProcessName(cpu, ram, pg).toLowerCase();
		if (
			!target.isWin9x &&
			(procLower.endsWith('dwm.exe') ||
				procLower.endsWith('csrss.exe') ||
				procLower.endsWith('winlogon.exe') ||
				procLower.endsWith('smss.exe') ||
				procLower.endsWith('logonui.exe'))
		) {
			this.sincePoll = POLL_INTERVAL_ARMED;
			return;
		}
		if (
			!target.isWin9x &&
			procLower.length > 0 &&
			req.polls <= SHELL_PRIORITY_POLLS &&
			!procLower.endsWith('explorer.exe') &&
			!procLower.endsWith('progman.exe')
		) {
			this.sincePoll = POLL_INTERVAL_ARMED;
			return;
		}

		const useStackTrampoline = target.retVa === 0;
		let retPhys: [number, number, number] | null = null;
		if (!useStackTrampoline) {
			retPhys = translate3(ram, pg, target.retVa);
			if (!retPhys) return;
		}

		const origEsp = cpu.esp >>> 0;
		if (origEsp < 0x10000) return;
		const callEsp = ((origEsp - 0x150) & ~0xF) >>> 0;
		const devmodeVa = (callEsp + 16) >>> 0;
		const effectiveRetVa = useStackTrampoline ? ((callEsp + 240) >>> 0) : target.retVa;
		if (!isRangeWritable(ram, pg, callEsp, 0x100)) return;

		const fields = DM_PELSWIDTH | DM_PELSHEIGHT | (req.includeBpp ? DM_BITSPERPEL : 0);
		if (target.isWin9x) {
			const dm = new Uint8Array(DEVMODEA_SIZE);
			wr16(dm, 36, DEVMODEA_SIZE);
			wr32(dm, 40, fields);
			wr32(dm, 104, req.bpp);
			wr32(dm, 108, req.width);
			wr32(dm, 112, req.height);
			if (!writeGuestVirt(ram, pg, devmodeVa, dm)) return;
		} else {
			const dm = new Uint8Array(DEVMODEW_SIZE);
			wr16(dm, 68, DEVMODEW_SIZE);
			wr32(dm, 72, fields);
			wr32(dm, 168, req.bpp);
			wr32(dm, 172, req.width);
			wr32(dm, 176, req.height);
			if (!writeGuestVirt(ram, pg, devmodeVa, dm)) return;
		}

		if (useStackTrampoline) {
			if (!writeGuestVirt(ram, pg, effectiveRetVa, TRAP_RET)) return;
		} else if (retPhys) {
			target.retPhys = retPhys;
			target.retOrig = [ram[retPhys[0]], ram[retPhys[1]], ram[retPhys[2]]];
			writePhys3(ram, retPhys, TRAP_RET);
			target.retArmed = true;
		}

		const frame = new Uint8Array(12);
		wr32(frame, 0, effectiveRetVa);
		wr32(frame, 4, devmodeVa);
		wr32(frame, 8, 0);
		if (!writeGuestVirt(ram, pg, callEsp, frame)) {
			this.disarmRet(machine);
			return;
		}

		const isShell = target.isWin9x || procLower.endsWith('explorer.exe') || procLower.endsWith('progman.exe');
		const prevMode = machine.svga.isEnabled() ? machine.svga.getMode() : null;

		this.inFlight = {
			eax: cpu.eax,
			ecx: cpu.ecx,
			edx: cpu.edx,
			ebx: cpu.ebx,
			esp: cpu.esp,
			ebp: cpu.ebp,
			esi: cpu.esi,
			edi: cpu.edi,
			eip: trapVa,
			eflags: cpu.eflags,
			width: req.width,
			height: req.height,
			bpp: req.bpp,
			includeBpp: req.includeBpp,
			isWin9x: target.isWin9x,
			isShell,
			useStackTrampoline,
			callEsp,
			retVa: effectiveRetVa,
			frameSize: 0x100,
			prevXres: prevMode ? prevMode.width : 0,
			prevYres: prevMode ? prevMode.height : 0,
			shellState: null,
		};
		this.inFlightInstrs = 0;

		// Hold committed SVGA geometry across transient DISPI disable/re-enable and legacy mode
		// transitions while ChangeDisplaySettings and ShellRealign execute.
		machine.svga.setResizeHold(true);

		cpu.esp = callEsp;
		cpu.eip = target.changeDisplayVa;
		cpu.invalidateCodeCache();
	}

	private finishInFlight(cpu: Cpu16, machine: VibeDosMachine, saved: SavedCall): void {
		this.disarmRet(machine);
		machine.svga.setResizeHold(this.pending !== null);
		this.inFlight = null;
		this.inFlightInstrs = 0;
		cpu.eax = saved.eax;
		cpu.ecx = saved.ecx;
		cpu.edx = saved.edx;
		cpu.ebx = saved.ebx;
		cpu.esp = saved.esp;
		cpu.ebp = saved.ebp;
		cpu.esi = saved.esi;
		cpu.edi = saved.edi;
		cpu.eip = saved.eip;
		cpu.eflags = saved.eflags;
	}

	private dispatchWin32Call(
		cpu: Cpu16,
		machine: VibeDosMachine,
		saved: SavedCall,
		funcVa: number,
		args: number[]
	): boolean {
		if (funcVa === 0 || args.length > 7) return false;
		const ram = machine.memory.ram;
		const pg = cpuPaging(cpu);
		if (!isRangeWritable(ram, pg, saved.callEsp, saved.frameSize)) return false;
		const frame = new Uint8Array(4 + args.length * 4);
		wr32(frame, 0, saved.retVa);
		for (let i = 0; i < args.length; i++) {
			wr32(frame, 4 + i * 4, args[i] >>> 0);
		}
		if (!writeGuestVirt(ram, pg, saved.callEsp, frame)) return false;
		if (saved.useStackTrampoline) {
			if (!writeGuestVirt(ram, pg, saved.retVa, TRAP_RET)) return false;
		}
		cpu.esp = saved.callEsp;
		cpu.eflags = saved.eflags & ~(1 << 10);
		cpu.eip = funcVa;
		return true;
	}

	private dispatchShellStep(
		cpu: Cpu16,
		machine: VibeDosMachine,
		saved: SavedCall,
		user32Base: number,
		gpaVa: number,
		shell: User32ShellApi
	): boolean {
		const st = saved.shellState;
		if (!st) return false;
		const ram = machine.memory.ram;
		const pg = cpuPaging(cpu);
		const rectVa = (saved.callEsp + 0x20) >>> 0;
		const strVa = (saved.callEsp + 0x30) >>> 0;
		// Prefer PostMessageW/A: SendNotifyMessageW runs synchronously when called on the
		// owning thread (Explorer.EXE), stalling shell realign. All callers pass integers only.
		const notifyVa = shell.postMsgVa !== 0 ? shell.postMsgVa : shell.sendNotifyMsgVa;
		// Always pass SWP_ASYNCWINDOWPOS | SWP_NOSENDCHANGING | SWP_NOREDRAW to avoid
		// cross-thread SetWindowPos or WM_WINDOWPOSCHANGING deadlocks inside Explorer.EXE.
		const swpShell =
			SWP_NOZORDER |
			SWP_NOREDRAW |
			SWP_NOACTIVATE |
			SWP_SHOWWINDOW |
			SWP_NOSENDCHANGING |
			SWP_ASYNCWINDOWPOS;
		// Omit RDW_UPDATENOW on whole-desktop invalidation so XP does not synchronously
		// erase/stall across threads and leave black wallpaper with half-painted icons.
		const rdwShell = RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_FRAME;
		const isXp = isXpUser32(user32Base);
		const lparam = (((st.actualH & 0xFFFF) << 16) | (st.actualW & 0xFFFF)) >>> 0;

		while (true) {
			switch (st.step) {
				case ShellStep.ResolveSetWindowPos:
					if (shell.setWindowPosVa !== 0 || gpaVa === 0 || user32Base === 0) {
						st.step = ShellStep.ResolveRedrawWindow;
						continue;
					}
					if (!writeAsciiZ(ram, pg, strVa, 'SetWindowPos')) return false;
					return this.dispatchWin32Call(cpu, machine, saved, gpaVa, [user32Base, strVa]);
				case ShellStep.ResolveRedrawWindow:
					if (shell.redrawWindowVa !== 0 || gpaVa === 0 || user32Base === 0) {
						st.step = ShellStep.ResolveSendMsgTimeout;
						continue;
					}
					if (!writeAsciiZ(ram, pg, strVa, 'RedrawWindow')) return false;
					return this.dispatchWin32Call(cpu, machine, saved, gpaVa, [user32Base, strVa]);
				case ShellStep.ResolveSendMsgTimeout:
					if (shell.sendMsgTimeoutVa !== 0 || gpaVa === 0 || user32Base === 0) {
						st.step = ShellStep.ResolveSendNotifyMsg;
						continue;
					}
					if (!writeAsciiZ(ram, pg, strVa, saved.isWin9x ? 'SendMessageTimeoutA' : 'SendMessageTimeoutW')) return false;
					return this.dispatchWin32Call(cpu, machine, saved, gpaVa, [user32Base, strVa]);
				case ShellStep.ResolveSendNotifyMsg:
					if (shell.sendNotifyMsgVa !== 0 || shell.sendMsgTimeoutVa !== 0 || gpaVa === 0 || user32Base === 0) {
						st.step = ShellStep.ResolveSystemParamsInfo;
						continue;
					}
					if (!writeAsciiZ(ram, pg, strVa, saved.isWin9x ? 'SendNotifyMessageA' : 'SendNotifyMessageW')) return false;
					return this.dispatchWin32Call(cpu, machine, saved, gpaVa, [user32Base, strVa]);
				case ShellStep.ResolveSystemParamsInfo:
					if (shell.systemParamsInfoVa !== 0 || gpaVa === 0 || user32Base === 0) {
						st.step = ShellStep.FindTray;
						continue;
					}
					if (!writeAsciiZ(ram, pg, strVa, saved.isWin9x ? 'SystemParametersInfoA' : 'SystemParametersInfoW')) return false;
					return this.dispatchWin32Call(cpu, machine, saved, gpaVa, [user32Base, strVa]);
				case ShellStep.FindProgman:
					if (shell.findWindowVa === 0) {
						st.step = ShellStep.FindWorkerW;
						continue;
					}
					if (!writeClassName(ram, pg, strVa, 'Progman', saved.isWin9x)) return false;
					return this.dispatchWin32Call(cpu, machine, saved, shell.findWindowVa, [strVa, 0]);
				case ShellStep.PosProgman:
					if (shell.setWindowPosVa === 0) {
						st.step = ShellStep.NotifyProgman;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.setWindowPosVa, [
						st.hwndProgman,
						0,
						0,
						0,
						st.actualW,
						st.actualH,
						swpShell,
					]);
				case ShellStep.NotifyProgman:
					if (notifyVa !== 0) {
						return this.dispatchWin32Call(cpu, machine, saved, notifyVa, [
							st.hwndProgman,
							WM_DISPLAYCHANGE,
							st.actualBpp,
							lparam,
						]);
					}
					if (shell.sendMsgTimeoutVa !== 0) {
						return this.dispatchWin32Call(cpu, machine, saved, shell.sendMsgTimeoutVa, [
							st.hwndProgman,
							WM_DISPLAYCHANGE,
							st.actualBpp,
							lparam,
							SMTO_ABORTIFHUNG,
							SMTO_TIMEOUT_MS,
							rectVa,
						]);
					}
					st.step = ShellStep.GetDefView;
					continue;
				case ShellStep.GetDefView:
					if (shell.getWindowVa === 0) {
						st.step = ShellStep.FindWorkerW;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.getWindowVa, [st.hwndProgman, GW_CHILD]);
				case ShellStep.PosDefView:
					if (shell.setWindowPosVa === 0) {
						st.step = ShellStep.GetListView;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.setWindowPosVa, [
						st.hwndDefView,
						0,
						0,
						0,
						st.actualW,
						st.actualH,
						swpShell,
					]);
				case ShellStep.GetListView:
					if (shell.getWindowVa === 0) {
						st.step = ShellStep.FindWorkerW;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.getWindowVa, [st.hwndDefView, GW_CHILD]);
				case ShellStep.PosListView: {
					if (shell.setWindowPosVa === 0) {
						st.step = ShellStep.ArrangeListView;
						continue;
					}
					const visH = Math.max(24, Math.min(64, st.tbVisH > 0 ? st.tbVisH : st.tbH));
					const workH =
						st.hwndTray !== 0
							? Math.max(0, st.actualH - visH)
							: st.actualH;
					return this.dispatchWin32Call(cpu, machine, saved, shell.setWindowPosVa, [
						st.hwndListView,
						0,
						0,
						0,
						st.actualW,
						workH,
						swpShell,
					]);
				}
				case ShellStep.ArrangeListView:
					if (st.hwndListView === 0) {
						st.step = ShellStep.FindWorkerW;
						continue;
					}
					if (notifyVa !== 0) {
						return this.dispatchWin32Call(cpu, machine, saved, notifyVa, [
							st.hwndListView,
							LVM_ARRANGE,
							0,
							0,
						]);
					}
					if (shell.sendMsgTimeoutVa !== 0) {
						return this.dispatchWin32Call(cpu, machine, saved, shell.sendMsgTimeoutVa, [
							st.hwndListView,
							LVM_ARRANGE,
							0,
							0,
							SMTO_ABORTIFHUNG,
							SMTO_TIMEOUT_MS,
							rectVa,
						]);
					}
					st.step = ShellStep.FindWorkerW;
					continue;
				case ShellStep.FindTray:
					if (shell.findWindowVa === 0) {
						st.step = ShellStep.SetWorkArea;
						continue;
					}
					if (!writeClassName(ram, pg, strVa, 'Shell_TrayWnd', saved.isWin9x)) return false;
					return this.dispatchWin32Call(cpu, machine, saved, shell.findWindowVa, [strVa, 0]);
				case ShellStep.RectTray:
					if (shell.getWindowRectVa === 0) {
						st.tbH = 30;
						st.step = ShellStep.SetWorkArea;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.getWindowRectVa, [st.hwndTray, rectVa]);
				case ShellStep.SetWorkArea: {
					if (shell.systemParamsInfoVa === 0) {
						st.step = st.hwndTray !== 0 ? ShellStep.PosTray : ShellStep.FindProgman;
						continue;
					}
					const visH = Math.max(24, Math.min(64, st.tbVisH > 0 ? st.tbVisH : st.tbH));
					const workH =
						st.hwndTray !== 0
							? Math.max(0, st.actualH - visH)
							: st.actualH;
					const rect = new Uint8Array(16);
					wr32(rect, 0, 0);
					wr32(rect, 4, 0);
					wr32(rect, 8, st.actualW);
					wr32(rect, 12, workH);
					if (!writeGuestVirt(ram, pg, rectVa, rect)) {
						st.step = st.hwndTray !== 0 ? ShellStep.PosTray : ShellStep.FindProgman;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.systemParamsInfoVa, [
						SPI_SETWORKAREA,
						0,
						rectVa,
						0,
					]);
				}
				case ShellStep.PosTray: {
					if (shell.setWindowPosVa === 0) {
						st.step = ShellStep.FindProgman;
						continue;
					}
					const tbH = Math.max(24, Math.min(64, st.tbH));
					const prevW = saved.prevXres;
					const prevH = saved.prevYres;
					// Preserve Shell_TrayWnd's off-screen WS_THICKFRAME overhang so the classic
					// sizing border never appears on screen and Start stays flush at x=0.
					const overL = st.tbLeft < 0 && st.tbLeft >= -8 ? -st.tbLeft : 0;
					const overR =
						st.actualW > 0 && st.tbRight > st.actualW && st.tbRight - st.actualW <= 8
							? st.tbRight - st.actualW
							: prevW > 0 && st.tbRight > prevW && st.tbRight - prevW <= 8
								? st.tbRight - prevW
								: 0;
					const overB =
						st.actualH > 0 && st.tbBottom > st.actualH && st.tbBottom - st.actualH <= 8
							? st.tbBottom - st.actualH
							: prevH > 0 && st.tbBottom > prevH && st.tbBottom - prevH <= 8
								? st.tbBottom - prevH
								: 0;
					const tbX = (-overL) >>> 0;
					const tbW = st.actualW + overL + overR;
					const tbY = Math.max(0, st.actualH + overB - tbH);
					// On XP, discard stale cached bits (SWP_NOCOPYBITS) and defer repaint
					// (SWP_NOREDRAW) until RedrawAllDesktop erases the old taskbar strip and
					// RedrawTray repaints Shell_TrayWnd and its children at the new position.
					const swpTray = isXp
						? SWP_NOACTIVATE | SWP_NOREDRAW | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOCOPYBITS | SWP_ASYNCWINDOWPOS
						: SWP_NOACTIVATE | SWP_NOREDRAW | SWP_SHOWWINDOW | SWP_FRAMECHANGED | SWP_ASYNCWINDOWPOS;
					return this.dispatchWin32Call(cpu, machine, saved, shell.setWindowPosVa, [
						st.hwndTray,
						HWND_TOPMOST,
						tbX,
						tbY,
						tbW,
						tbH,
						swpTray,
					]);
				}
				case ShellStep.EraseOldTray: {
					if (!isXp || st.hwndTray === 0 || shell.redrawWindowVa === 0) {
						st.step = ShellStep.NotifyTray;
						continue;
					}
					const tbH = Math.max(24, Math.min(64, st.tbH));
					const prevH = saved.prevYres;
					const overB =
						st.actualH > 0 && st.tbBottom > st.actualH && st.tbBottom - st.actualH <= 8
							? st.tbBottom - st.actualH
							: prevH > 0 && st.tbBottom > prevH && st.tbBottom - prevH <= 8
								? st.tbBottom - prevH
								: 0;
					const newTbY = Math.max(0, st.actualH + overB - tbH);
					const stripTop = Math.max(0, st.tbTop);
					const stripBottom = Math.min(newTbY, st.tbBottom);
					const stripRight = Math.max(st.actualW, st.tbRight);
					if (stripBottom <= stripTop || stripRight <= 0) {
						st.step = ShellStep.NotifyTray;
						continue;
					}
					const stripRect = new Uint8Array(16);
					wr32(stripRect, 0, 0);
					wr32(stripRect, 4, stripTop);
					wr32(stripRect, 8, stripRight);
					wr32(stripRect, 12, stripBottom);
					if (!writeGuestVirt(ram, pg, rectVa, stripRect)) {
						st.step = ShellStep.NotifyTray;
						continue;
					}
					// Erase only the vacated old taskbar strip so the stale bar never appears
					// above the repositioned Luna taskbar. Never pass RDW_UPDATENOW on hwnd=0.
					return this.dispatchWin32Call(cpu, machine, saved, shell.redrawWindowVa, [
						0,
						rectVa,
						0,
						RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_ERASENOW,
					]);
				}
				case ShellStep.NotifyTray:
					if (notifyVa !== 0) {
						return this.dispatchWin32Call(cpu, machine, saved, notifyVa, [
							st.hwndTray,
							WM_DISPLAYCHANGE,
							st.actualBpp,
							lparam,
						]);
					}
					if (shell.sendMsgTimeoutVa !== 0) {
						return this.dispatchWin32Call(cpu, machine, saved, shell.sendMsgTimeoutVa, [
							st.hwndTray,
							WM_DISPLAYCHANGE,
							st.actualBpp,
							lparam,
							SMTO_ABORTIFHUNG,
							SMTO_TIMEOUT_MS,
							rectVa,
						]);
					}
					st.step = ShellStep.FindProgman;
					continue;
				case ShellStep.FindWorkerW:
					if (shell.findWindowVa === 0) {
						st.step = ShellStep.GetForeground;
						continue;
					}
					if (!writeClassName(ram, pg, strVa, 'WorkerW', saved.isWin9x)) return false;
					return this.dispatchWin32Call(cpu, machine, saved, shell.findWindowVa, [strVa, 0]);
				case ShellStep.CheckWorkerVisible:
					if (shell.isWindowVisibleVa === 0) {
						st.step = ShellStep.PosWorkerW;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.isWindowVisibleVa, [st.hwndWorker]);
				case ShellStep.PosWorkerW:
					if (shell.setWindowPosVa === 0) {
						st.step = ShellStep.GetForeground;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.setWindowPosVa, [
						st.hwndWorker,
						0,
						0,
						0,
						st.actualW,
						st.actualH,
						SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOSENDCHANGING | SWP_ASYNCWINDOWPOS,
					]);
				case ShellStep.GetForeground:
					if (shell.getForegroundVa === 0 || shell.isZoomedVa === 0 || shell.setWindowPosVa === 0) {
						st.step = ShellStep.RedrawAllDesktop;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.getForegroundVa, []);
				case ShellStep.CheckFgZoomed:
					return this.dispatchWin32Call(cpu, machine, saved, shell.isZoomedVa, [st.hwndFg]);
				case ShellStep.PosFg: {
					const visH = Math.max(24, Math.min(64, st.tbVisH > 0 ? st.tbVisH : st.tbH));
					const workH = Math.max(0, st.actualH - visH);
					return this.dispatchWin32Call(cpu, machine, saved, shell.setWindowPosVa, [
						st.hwndFg,
						0,
						0,
						0,
						st.actualW,
						workH,
						SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOSENDCHANGING | SWP_ASYNCWINDOWPOS,
					]);
				}
				case ShellStep.RedrawAllDesktop: {
					if (shell.redrawWindowVa === 0) {
						st.step = isXp && st.hwndTray !== 0 ? ShellStep.FindTrayNotify : ShellStep.RedrawTray;
						continue;
					}
					// On XP, flush WM_ERASEBKGND synchronously (RDW_ERASENOW) so SysListView32's
					// old client rect never lingers as a black rectangle after mode switch.
					const rdwFlags = isXp ? rdwShell | RDW_ERASENOW : rdwShell;
					return this.dispatchWin32Call(cpu, machine, saved, shell.redrawWindowVa, [
						0,
						0,
						0,
						rdwFlags,
					]);
				}
				case ShellStep.FindTrayNotify:
					// Do not post synthetic WM_THEMECHANGED on XP: it causes CTray, ReBarWindow32,
					// TrayNotifyWnd, and TrayClockWClass to tear down their Luna theme handles and
					// erase to COLOR_3DFACE (#ECE9D8) beige with classic black text.
					if (!isXp || st.hwndTray === 0 || shell.findWindowExVa === 0) {
						st.step = ShellStep.RedrawTray;
						continue;
					}
					if (!writeClassName(ram, pg, strVa, 'TrayNotifyWnd', saved.isWin9x)) {
						st.step = ShellStep.RedrawTray;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.findWindowExVa, [
						st.hwndTray,
						0,
						strVa,
						0,
					]);
				case ShellStep.RedrawTrayNotify:
					if (st.hwndTrayNotify === 0 || shell.redrawWindowVa === 0) {
						st.step = ShellStep.FindTrayClock;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.redrawWindowVa, [
						st.hwndTrayNotify,
						0,
						0,
						rdwShell,
					]);
				case ShellStep.FindTrayClock:
					if (st.hwndTrayNotify === 0 || shell.findWindowExVa === 0) {
						st.step = ShellStep.FindReBar;
						continue;
					}
					if (!writeClassName(ram, pg, strVa, 'TrayClockWClass', saved.isWin9x)) {
						st.step = ShellStep.FindReBar;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.findWindowExVa, [
						st.hwndTrayNotify,
						0,
						strVa,
						0,
					]);
				case ShellStep.RedrawTrayClock:
					if (st.hwndTrayClock === 0 || shell.redrawWindowVa === 0) {
						st.step = ShellStep.FindReBar;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.redrawWindowVa, [
						st.hwndTrayClock,
						0,
						0,
						rdwShell,
					]);
				case ShellStep.FindReBar:
					if (st.hwndTray === 0 || shell.findWindowExVa === 0) {
						st.step = ShellStep.RedrawTray;
						continue;
					}
					if (!writeClassName(ram, pg, strVa, 'ReBarWindow32', saved.isWin9x)) {
						st.step = ShellStep.RedrawTray;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.findWindowExVa, [
						st.hwndTray,
						0,
						strVa,
						0,
					]);
				case ShellStep.RedrawReBar:
					if (st.hwndReBar === 0 || shell.redrawWindowVa === 0) {
						st.step = ShellStep.RedrawTray;
						continue;
					}
					return this.dispatchWin32Call(cpu, machine, saved, shell.redrawWindowVa, [
						st.hwndReBar,
						0,
						0,
						rdwShell,
					]);
				case ShellStep.RedrawTray: {
					const targetHwnd = st.hwndTray !== 0 ? st.hwndTray : st.hwndProgman;
					if (shell.redrawWindowVa === 0 || targetHwnd === 0) {
						st.step = ShellStep.Done;
						return false;
					}
					const rdwTray = isXp && st.hwndTray !== 0
						? rdwShell | RDW_ERASENOW | RDW_UPDATENOW
						: rdwShell;
					return this.dispatchWin32Call(cpu, machine, saved, shell.redrawWindowVa, [
						targetHwnd,
						0,
						0,
						rdwTray,
					]);
				}
				case ShellStep.Done:
					return false;
			}
		}
	}

	onRetTrap(cpu: Cpu16, machine: VibeDosMachine): void {
		const saved = this.inFlight;
		this.inFlight = null;
		this.inFlightInstrs = 0;
		if (!saved) {
			this.disarmRet(machine);
			return;
		}

		const retVal = cpu.eax >>> 0;
		const retBool = retVal !== 0;

		if (saved.shellState === null) {
			const rc = cpu.eax | 0;
			if (rc === DISP_CHANGE_SUCCESSFUL) {
				if (this.pending && this.pending.width === saved.width && this.pending.height === saved.height) {
					this.pending = null;
				} else if (this.pending) {
					this.sincePoll = POLL_INTERVAL_ARMED;
				}

				const curMode = machine.svga.isEnabled() ? machine.svga.getMode() : null;
				const noopUnchanged =
					curMode !== null &&
					(curMode.width !== saved.width || curMode.height !== saved.height) &&
					curMode.width === saved.prevXres &&
					curMode.height === saved.prevYres;
				if (noopUnchanged) {
					this.finishInFlight(cpu, machine, saved);
					machine.svga.setResizeHold(false);
					return;
				}

				if (
					this.modeCache.vbempNt4Pair !== null &&
					curMode !== null &&
					curMode.width === saved.width &&
					curMode.height === saved.height
				) {
					this.modeCache.lastNt4Dim = [saved.width, saved.height];
				}

				if (this.pending === null && cpu.cpl === 3 && !cpu.isLongMode64() && this.target) {
					const pg = cpuPaging(cpu);
					refreshUser32ShellExports(machine.memory.ram, pg, this.target.baseVa, this.target.isWin9x, this.target.shell);
					if (
						this.target.getProcAddrVa === 0 &&
						(this.target.shell.setWindowPosVa === 0 ||
							this.target.shell.redrawWindowVa === 0 ||
							this.target.shell.sendMsgTimeoutVa === 0 ||
							this.target.shell.systemParamsInfoVa === 0)
					) {
						this.target.getProcAddrVa = discoverGetProcAddress(cpu, machine.memory.ram, pg, this.target.isWin9x);
					}
					if (hasAnyShellApi(this.target.shell) || this.target.getProcAddrVa !== 0) {
						const mode = machine.svga.isEnabled() ? machine.svga.getMode() : null;
						saved.shellState = {
							actualW: mode && mode.width > 0 ? mode.width : saved.width,
							actualH: mode && mode.height > 0 ? mode.height : saved.height,
							actualBpp: mode && mode.bpp > 0 ? mode.bpp : saved.bpp,
							hwndProgman: 0,
							hwndDefView: 0,
							hwndListView: 0,
							hwndTray: 0,
							hwndTrayNotify: 0,
							hwndTrayClock: 0,
							hwndReBar: 0,
							hwndWorker: 0,
							hwndFg: 0,
							tbH: 0,
							tbLeft: 0,
							tbTop: 0,
							tbRight: 0,
							tbBottom: 0,
							tbVisH: 0,
							step: ShellStep.ResolveSetWindowPos,
						};
						if (
							this.dispatchShellStep(
								cpu,
								machine,
								saved,
								this.target.baseVa,
								this.target.getProcAddrVa,
								this.target.shell
							)
						) {
							this.inFlight = saved;
							return;
						}
					}
				}

				this.finishInFlight(cpu, machine, saved);
				return;
			}

			this.finishInFlight(cpu, machine, saved);

			if (this.pending && this.pending.width === saved.width && this.pending.height === saved.height) {
				const req = this.pending;
				req.attempts++;
				if (!req.isFallback && req.attempts === 1) {
					req.includeBpp = !req.includeBpp;
				} else if (rc === DISP_CHANGE_BADMODE || rc === DISP_CHANGE_FAILED || rc === DISP_CHANGE_BADPARAM) {
					const next = req.fallbacks.shift();
					if (next) {
						const mode = machine.svga.isEnabled() ? machine.svga.getMode() : null;
						if (mode && next[0] === mode.width && next[1] === mode.height) {
							machine.svga.setResizeHold(false);
							this.pending = null;
						} else {
							req.width = next[0];
							req.height = next[1];
							req.isFallback = true;
							req.includeBpp = req.bpp >= 16;
						}
					} else {
						machine.svga.setResizeHold(false);
						this.pending = null;
					}
				} else if (req.attempts >= MAX_ATTEMPTS) {
					machine.svga.setResizeHold(false);
					this.pending = null;
				}
				if (this.pending) {
					this.sincePoll = POLL_INTERVAL_ARMED;
				}
			}
			return;
		}

		const st = saved.shellState;
		const rectVa = (saved.callEsp + 0x20) >>> 0;
		let resolvedAny = false;
		switch (st.step) {
			case ShellStep.ResolveSetWindowPos:
				if (retVal !== 0 && this.target) {
					this.target.shell.setWindowPosVa = retVal;
					resolvedAny = true;
				}
				st.step = ShellStep.ResolveRedrawWindow;
				break;
			case ShellStep.ResolveRedrawWindow:
				if (retVal !== 0 && this.target) {
					this.target.shell.redrawWindowVa = retVal;
					resolvedAny = true;
				}
				st.step = ShellStep.ResolveSendMsgTimeout;
				break;
			case ShellStep.ResolveSendMsgTimeout:
				if (retVal !== 0 && this.target) {
					this.target.shell.sendMsgTimeoutVa = retVal;
					resolvedAny = true;
				}
				st.step = ShellStep.ResolveSendNotifyMsg;
				break;
			case ShellStep.ResolveSendNotifyMsg:
				if (retVal !== 0 && this.target) {
					this.target.shell.sendNotifyMsgVa = retVal;
					resolvedAny = true;
				}
				st.step = ShellStep.ResolveSystemParamsInfo;
				break;
			case ShellStep.ResolveSystemParamsInfo:
				if (retVal !== 0 && this.target) {
					this.target.shell.systemParamsInfoVa = retVal;
					resolvedAny = true;
				}
				st.step = ShellStep.FindTray;
				break;
			case ShellStep.FindProgman:
				st.hwndProgman = retVal;
				// Match Rust: on Explorer shells (hwndTray !== 0), skip PosProgman so Progman
				// is not force-resized with SWP_NOREDRAW/SWP_ASYNCWINDOWPOS.
				st.step = retVal === 0
					? ShellStep.FindWorkerW
					: st.hwndTray !== 0
						? ShellStep.NotifyProgman
						: ShellStep.PosProgman;
				break;
			case ShellStep.PosProgman:
				st.step = ShellStep.NotifyProgman;
				break;
			case ShellStep.NotifyProgman:
				// On NT 3.1 / 3.51 Progman shells (hwndTray === 0), Progman's child is MDIClient
				// and its grandchild is an MDI group window, not SHELLDLL_DefView / SysListView32.
				st.step = st.hwndTray !== 0 ? ShellStep.GetDefView : ShellStep.FindWorkerW;
				break;
			case ShellStep.GetDefView:
				st.hwndDefView = retVal;
				st.step = retVal !== 0 ? ShellStep.PosDefView : ShellStep.FindWorkerW;
				break;
			case ShellStep.PosDefView:
				st.step = ShellStep.GetListView;
				break;
			case ShellStep.GetListView:
				st.hwndListView = retVal;
				st.step = retVal !== 0 ? ShellStep.PosListView : ShellStep.FindWorkerW;
				break;
			case ShellStep.PosListView:
				st.step = ShellStep.ArrangeListView;
				break;
			case ShellStep.ArrangeListView:
				st.step = ShellStep.FindWorkerW;
				break;
			case ShellStep.FindTray:
				st.hwndTray = retVal;
				st.step = retVal !== 0 ? ShellStep.RectTray : ShellStep.SetWorkArea;
				break;
			case ShellStep.RectTray: {
				const rectBuf = new Uint8Array(16);
				const pg = cpuPaging(cpu);
				if (retBool && readGuestVirt(machine.memory.ram, pg, rectVa, rectBuf)) {
					const left = rd32(rectBuf, 0) | 0;
					const top = rd32(rectBuf, 4) | 0;
					const right = rd32(rectBuf, 8) | 0;
					const bottom = rd32(rectBuf, 12) | 0;
					const rawH = bottom - top;
					const prevH = saved.prevYres;
					const actualH = st.actualH;
					const overB =
						actualH > 0 && bottom > actualH && bottom - actualH <= 8
							? bottom - actualH
							: prevH > 0 && bottom > prevH && bottom - prevH <= 8
								? bottom - prevH
								: 0;
					st.tbLeft = left;
					st.tbTop = top;
					st.tbRight = right;
					st.tbBottom = bottom;
					st.tbH = rawH > 0 ? Math.max(24, Math.min(64, rawH)) : 30;
					st.tbVisH = rawH > 0 ? Math.max(24, Math.min(64, rawH - overB)) : st.tbH;
				} else {
					st.tbH = 30;
					st.tbVisH = 30;
				}
				st.step = ShellStep.SetWorkArea;
				break;
			}
			case ShellStep.SetWorkArea:
				// Position Shell_TrayWnd before WM_DISPLAYCHANGE so TrayNotifyWnd computes its
				// right-edge offset against the new width instead of leaving a black 95px gap.
				st.step = st.hwndTray !== 0 ? ShellStep.PosTray : ShellStep.FindProgman;
				break;
			case ShellStep.PosTray:
				st.step = ShellStep.EraseOldTray;
				break;
			case ShellStep.EraseOldTray:
				st.step = ShellStep.NotifyTray;
				break;
			case ShellStep.NotifyTray:
				st.step = ShellStep.FindProgman;
				break;
			case ShellStep.FindWorkerW:
				st.hwndWorker = retVal;
				st.step = retVal !== 0 ? ShellStep.CheckWorkerVisible : ShellStep.GetForeground;
				break;
			case ShellStep.CheckWorkerVisible:
				st.step = retBool ? ShellStep.PosWorkerW : ShellStep.GetForeground;
				break;
			case ShellStep.PosWorkerW:
				st.step = ShellStep.GetForeground;
				break;
			case ShellStep.GetForeground:
				if (
					retVal !== 0 &&
					retVal !== st.hwndProgman &&
					retVal !== st.hwndDefView &&
					retVal !== st.hwndListView &&
					retVal !== st.hwndTray &&
					retVal !== st.hwndWorker
				) {
					st.hwndFg = retVal;
					st.step = ShellStep.CheckFgZoomed;
				} else {
					st.step = ShellStep.RedrawAllDesktop;
				}
				break;
			case ShellStep.CheckFgZoomed:
				if (retBool) {
					st.step = ShellStep.PosFg;
				} else {
					st.hwndFg = 0;
					st.step = ShellStep.RedrawAllDesktop;
				}
				break;
			case ShellStep.PosFg:
				st.step = ShellStep.RedrawAllDesktop;
				break;
			case ShellStep.RedrawAllDesktop:
				st.step = ShellStep.FindTrayNotify;
				break;
			case ShellStep.FindTrayNotify:
				st.hwndTrayNotify = retVal;
				st.step = retVal !== 0 ? ShellStep.RedrawTrayNotify : ShellStep.FindReBar;
				break;
			case ShellStep.RedrawTrayNotify:
				st.step = ShellStep.FindTrayClock;
				break;
			case ShellStep.FindTrayClock:
				st.hwndTrayClock = retVal;
				st.step = retVal !== 0 ? ShellStep.RedrawTrayClock : ShellStep.FindReBar;
				break;
			case ShellStep.RedrawTrayClock:
				st.step = ShellStep.FindReBar;
				break;
			case ShellStep.FindReBar:
				st.hwndReBar = retVal;
				st.step = retVal !== 0 ? ShellStep.RedrawReBar : ShellStep.RedrawTray;
				break;
			case ShellStep.RedrawReBar:
				st.step = ShellStep.RedrawTray;
				break;
			case ShellStep.RedrawTray:
			case ShellStep.Done:
				st.step = ShellStep.Done;
				break;
		}

		if (resolvedAny && this.target) {
			refreshUser32ShellExports(machine.memory.ram, cpuPaging(cpu), this.target.baseVa, this.target.isWin9x, this.target.shell);
		}

		if (
			this.target &&
			cpu.cpl === 3 &&
			!cpu.isLongMode64() &&
			this.dispatchShellStep(cpu, machine, saved, this.target.baseVa, this.target.getProcAddrVa, this.target.shell)
		) {
			this.inFlight = saved;
			return;
		}

		this.finishInFlight(cpu, machine, saved);
	}

	private armHooksIfMapped(machine: VibeDosMachine): void {
		if (!this.target) return;
		const ram = machine.memory.ram;
		const pg = cpuPaging(machine.cpu);
		let changed = false;
		for (const h of this.target.hooks) {
			if (h.armed) {
				if (bytesAre3(ram, h.phys, TRAP_ENTRY)) continue;
				h.armed = false;
			}
			const phys = translate3(ram, pg, h.va) ?? h.phys;
			if (!bytesAre3(ram, phys, h.orig)) continue;
			h.phys = phys;
			writePhys3(ram, phys, TRAP_ENTRY);
			h.armed = true;
			changed = true;
		}
		if (changed) {
			machine.cpu.invalidateCodeCache();
		}
	}

	private disarmAllHooks(machine: VibeDosMachine): void {
		if (!this.target) return;
		const ram = machine.memory.ram;
		let changed = false;
		for (const h of this.target.hooks) {
			if (h.armed) {
				if (bytesAre3(ram, h.phys, TRAP_ENTRY)) {
					writePhys3(ram, h.phys, h.orig);
					changed = true;
				}
				h.armed = false;
			}
		}
		if (changed) {
			machine.cpu.invalidateCodeCache();
		}
	}

	private disarmRet(machine: VibeDosMachine): void {
		if (!this.target || !this.target.retArmed) return;
		const ram = machine.memory.ram;
		if (bytesAre3(ram, this.target.retPhys, TRAP_RET)) {
			writePhys3(ram, this.target.retPhys, this.target.retOrig);
			machine.cpu.invalidateCodeCache();
		}
		this.target.retArmed = false;
	}
}
