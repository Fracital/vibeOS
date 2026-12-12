// Win32 High-Level Emulation (HLE) DLL implementations wired directly to NtKernel.
// Covers kernel32.dll, user32.dll, gdi32.dll, msimg32.dll, winmm.dll, dsound.dll,
// msvcrt.dll, advapi32.dll, shell32.dll, comctl32.dll, ddraw.dll, cards.dll,
// hhctrl.ocx, and ntdll.dll.
// Delegates 32-bit RGBA software rendering to GdiEngine (gdi.ts) and multimedia
// audio playback to Win32AudioEngine (audio.ts).

import type { NtKernel } from '../ntoskrnl';
import {
	NtAccessMask,
	NtFileDisposition,
	ntSuccess,
	RegValueType,
	type NtFileDispositionValue,
	type NtFsStat,
	type RegValue,
} from '../types';
import { GuestMemory, PEB_ADDR, TEB_ADDR } from './memory';
import { HleImportRegistry } from './peLoader';
import { X86Cpu } from './cpu';
import {
	BLACK_PEN,
	BF_RECT,
	DT_CENTER,
	DT_SINGLELINE,
	DT_VCENTER,
	EDGE_RAISED,
	GdiEngine,
	SRCCOPY,
	TRANSPARENT,
	WHITE_BRUSH,
	createSurface,
	type GdiBitfields,
	type GdiRect,
	type GdiSurface,
} from './gdi';
import {
	encodeEnumLogFontEx,
	encodeKerningPairs,
	encodeLogFont,
	encodeNewTextMetricEx,
	encodeTextMetric,
	fontEngineReady,
} from '../fontEngine';
import { Win32AudioEngine, type OnAudioPlayCallback } from './audio';
import {
	KEY_EVENT,
	WINDOW_BUFFER_SIZE_EVENT,
	Win32Conhost,
	type ConhostInputRecord,
	type ConhostSnapshot,
} from './conhost';
import { addRefExplorerThreadRef, tryDispatchExplorerDll } from './explorerDlls';
import { UwpRuntimeHost, tryDispatchUwpDll } from '../uwp/uwpDlls';
import { NtdllRtlRuntime, tryDispatchRtl } from '../ntdll/rtl';
import { NtdllHleBridge, isNtdllBridgeName } from '../ntdll/hleBridge';
import { Win32ThreadManager } from './threading';
import { Win32NetEngine, type WinNetTransport } from './winNet';
import { Win32GraphicsEngine } from './winGraphics';
import { DirectDrawRuntime } from './directDraw';
import { LiberNtDllPack, type LiberNtSystemProvider, type LiveWin32ProcessInfo } from './liberntDlls';
import { ModernWin32DllPack, resolveApiSetDll } from './modernWin32Dlls';
import { GuestFileReadCache } from './fileReadCache';
import { DirectVfs, type DirectFile, type DirectVfsEntry, ERROR_ALREADY_EXISTS } from './directVfs';
import { StartupApiPack, resolveHleExportAlias } from './startupApis';
import { WinSecurityDllPack } from './winSecurityDlls';
import { getWin32FallbackBehavior, type Win32FallbackBehavior, Win32FallbackWarningTracker } from './win32ApiCatalog';
import { tryDispatchBulkApiCompat } from './bulkApiCompat';
import { lookupCoverage, runCoverage, type CoverageHost } from './apiCoverage';
import { InprocServerActivator } from '../com/inprocServer';
import { Win32PipeManager, resolveWinDevicePath } from './winPipes';
import { MsvcrtStdio } from './msvcrtStdio';
import { UnifiedWindowsCrt, isCrtDll } from '../crt/index';
import { decodeDibToRgba, parseDialogTemplate, type ParsedDialogTemplate } from './resources';
import { WebView2Engine, type WebView2HostAdapter } from './webview2';
import {
	WindowStationManager,
	UOI_FLAGS,
	UOI_NAME,
	UOI_TYPE,
	UOI_USER_SID,
	UOI_HEAPSIZE,
	UOI_IO,
	WTS_ACTIVE,
	WTS_DISCONNECTED,
} from './winlogon';
import {
	ScmAccess,
	ServiceAccess,
	ServiceControlManager,
	ServiceType,
	type ServiceControlCode,
	type ServiceStatusProcess,
} from '../services';
import { SvchostManager } from '../svchost';

// Standard Win32 handles
const STD_INPUT_HANDLE = 0xffff_fff6; // (DWORD)-10
const STD_OUTPUT_HANDLE = 0xffff_fff5; // (DWORD)-11
const STD_ERROR_HANDLE = 0xffff_fff4; // (DWORD)-12

const HANDLE_STDIN = 0x10;
const HANDLE_STDOUT = 0x11;
const HANDLE_STDERR = 0x12;
const INVALID_HANDLE_U32 = 0xffff_ffff;

// Predefined Win32 registry root keys
const HKEY_CLASSES_ROOT = 0x8000_0000;
const HKEY_CURRENT_USER = 0x8000_0001;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const HKEY_USERS = 0x8000_0003;
const HKEY_CURRENT_CONFIG = 0x8000_0005;
const HKEY_DYN_DATA = 0x8000_0006;

// SystemParametersInfo GET actions whose pvParam is a structure or buffer the caller reads
// back; an unmodelled one fails instead of reporting success over uninitialised memory
const SPI_GET_ACTIONS_WITH_OUT_STRUCT = new Set([
	0x0032, 0x0034, 0x0036, 0x003a, 0x003c, 0x003e, 0x0040, // FILTERKEYS, TOGGLEKEYS, MOUSEKEYS, STICKYKEYS, ACCESSTIMEOUT, SERIALKEYS, SOUNDSENTRY
]);

// bounding box of a GDI region's rect list; an empty region reports all zeros like GetRgnBox
function regionBounds(rects: ReadonlyArray<{ left: number; top: number; right: number; bottom: number }>): { left: number; top: number; right: number; bottom: number } {
	if (rects.length === 0) return { left: 0, top: 0, right: 0, bottom: 0 };
	let { left, top, right, bottom } = rects[0];
	for (const r of rects) {
		left = Math.min(left, r.left);
		top = Math.min(top, r.top);
		right = Math.max(right, r.right);
		bottom = Math.max(bottom, r.bottom);
	}
	return { left, top, right, bottom };
}

// CreateFile dwCreationDisposition
const CREATE_NEW = 1;
const CREATE_ALWAYS = 2;
const OPEN_EXISTING = 3;
const OPEN_ALWAYS = 4;
const TRUNCATE_EXISTING = 5;

// Window styles
export const WS_POPUP = 0x8000_0000;
const WS_VISIBLE = 0x1000_0000;
const WS_DISABLED = 0x0800_0000;
export const WS_CHILD = 0x4000_0000;
const WS_MINIMIZE = 0x2000_0000;
const WS_MAXIMIZE = 0x0100_0000;
const WS_CAPTION = 0x00c0_0000;
const WS_BORDER = 0x0080_0000;
const WS_DLGFRAME = 0x0040_0000;
export const WS_THICKFRAME = 0x0004_0000;

// Window messages
export const WM_NULL = 0x0000;
export const WM_CREATE = 0x0001;
export const WM_DESTROY = 0x0002;
export const WM_MOVE = 0x0003;
export const WM_SIZE = 0x0005;
export const WM_ACTIVATE = 0x0006;
export const WM_SETFOCUS = 0x0007;
export const WM_KILLFOCUS = 0x0008;
export const WM_SETTEXT = 0x000c;
export const WM_GETTEXT = 0x000d;
export const WM_GETTEXTLENGTH = 0x000e;
export const WM_PAINT = 0x000f;
export const WM_CLOSE = 0x0010;
export const WM_QUIT = 0x0012;
export const WM_ERASEBKGND = 0x0014;
export const WM_GETMINMAXINFO = 0x0024;
export const WM_WINDOWPOSCHANGING = 0x0046;
export const WM_WINDOWPOSCHANGED = 0x0047;
export const WM_KEYDOWN = 0x0100;
export const WM_KEYUP = 0x0101;
export const WM_CHAR = 0x0102;
export const WM_INITDIALOG = 0x0110;
export const WM_COMMAND = 0x0111;
export const WM_SYSCOMMAND = 0x0112;
export const WM_TIMER = 0x0113;
export const WM_MOUSEMOVE = 0x0200;
export const WM_LBUTTONDOWN = 0x0201;
export const WM_LBUTTONUP = 0x0202;
export const WM_LBUTTONDBLCLK = 0x0203;
export const WM_RBUTTONDOWN = 0x0204;
export const WM_RBUTTONUP = 0x0205;
export const WM_RBUTTONDBLCLK = 0x0206;
export const WM_MBUTTONDOWN = 0x0207;
export const WM_MBUTTONUP = 0x0208;
export const BM_GETCHECK = 0x00f0;
export const BM_SETCHECK = 0x00f1;

// Resource types
const RT_BITMAP = 2;
const RT_ICON = 3;
const RT_GROUP_ICON = 14;

// US-QWERTY PS/2 Set 1 scancode <-> VK <-> character/name mapping tables.
interface UsKeyEntry {
	scan: number;
	vk: number;
	unshifted?: string;
	shifted?: string;
	name: string;
}

const US_QWERTY_KEYS: readonly UsKeyEntry[] = [
	{ scan: 0x01, vk: 0x1b, unshifted: '\x1b', shifted: '\x1b', name: 'Esc' },
	{ scan: 0x02, vk: 0x31, unshifted: '1', shifted: '!', name: '1' },
	{ scan: 0x03, vk: 0x32, unshifted: '2', shifted: '@', name: '2' },
	{ scan: 0x04, vk: 0x33, unshifted: '3', shifted: '#', name: '3' },
	{ scan: 0x05, vk: 0x34, unshifted: '4', shifted: '$', name: '4' },
	{ scan: 0x06, vk: 0x35, unshifted: '5', shifted: '%', name: '5' },
	{ scan: 0x07, vk: 0x36, unshifted: '6', shifted: '^', name: '6' },
	{ scan: 0x08, vk: 0x37, unshifted: '7', shifted: '&', name: '7' },
	{ scan: 0x09, vk: 0x38, unshifted: '8', shifted: '*', name: '8' },
	{ scan: 0x0a, vk: 0x39, unshifted: '9', shifted: '(', name: '9' },
	{ scan: 0x0b, vk: 0x30, unshifted: '0', shifted: ')', name: '0' },
	{ scan: 0x0c, vk: 0xbd, unshifted: '-', shifted: '_', name: '-' },
	{ scan: 0x0d, vk: 0xbb, unshifted: '=', shifted: '+', name: '=' },
	{ scan: 0x0e, vk: 0x08, unshifted: '\b', shifted: '\b', name: 'Backspace' },
	{ scan: 0x0f, vk: 0x09, unshifted: '\t', shifted: '\t', name: 'Tab' },
	{ scan: 0x10, vk: 0x51, unshifted: 'q', shifted: 'Q', name: 'Q' },
	{ scan: 0x11, vk: 0x57, unshifted: 'w', shifted: 'W', name: 'W' },
	{ scan: 0x12, vk: 0x45, unshifted: 'e', shifted: 'E', name: 'E' },
	{ scan: 0x13, vk: 0x52, unshifted: 'r', shifted: 'R', name: 'R' },
	{ scan: 0x14, vk: 0x54, unshifted: 't', shifted: 'T', name: 'T' },
	{ scan: 0x15, vk: 0x59, unshifted: 'y', shifted: 'Y', name: 'Y' },
	{ scan: 0x16, vk: 0x55, unshifted: 'u', shifted: 'U', name: 'U' },
	{ scan: 0x17, vk: 0x49, unshifted: 'i', shifted: 'I', name: 'I' },
	{ scan: 0x18, vk: 0x4f, unshifted: 'o', shifted: 'O', name: 'O' },
	{ scan: 0x19, vk: 0x50, unshifted: 'p', shifted: 'P', name: 'P' },
	{ scan: 0x1a, vk: 0xdb, unshifted: '[', shifted: '{', name: '[' },
	{ scan: 0x1b, vk: 0xdd, unshifted: ']', shifted: '}', name: ']' },
	{ scan: 0x1c, vk: 0x0d, unshifted: '\r', shifted: '\r', name: 'Enter' },
	{ scan: 0x1d, vk: 0x11, name: 'Ctrl' },
	{ scan: 0x1e, vk: 0x41, unshifted: 'a', shifted: 'A', name: 'A' },
	{ scan: 0x1f, vk: 0x53, unshifted: 's', shifted: 'S', name: 'S' },
	{ scan: 0x20, vk: 0x44, unshifted: 'd', shifted: 'D', name: 'D' },
	{ scan: 0x21, vk: 0x46, unshifted: 'f', shifted: 'F', name: 'F' },
	{ scan: 0x22, vk: 0x47, unshifted: 'g', shifted: 'G', name: 'G' },
	{ scan: 0x23, vk: 0x48, unshifted: 'h', shifted: 'H', name: 'H' },
	{ scan: 0x24, vk: 0x4a, unshifted: 'j', shifted: 'J', name: 'J' },
	{ scan: 0x25, vk: 0x4b, unshifted: 'k', shifted: 'K', name: 'K' },
	{ scan: 0x26, vk: 0x4c, unshifted: 'l', shifted: 'L', name: 'L' },
	{ scan: 0x27, vk: 0xba, unshifted: ';', shifted: ':', name: ';' },
	{ scan: 0x28, vk: 0xde, unshifted: "'", shifted: '"', name: "'" },
	{ scan: 0x29, vk: 0xc0, unshifted: '`', shifted: '~', name: '`' },
	{ scan: 0x2a, vk: 0x10, name: 'Shift' },
	{ scan: 0x2b, vk: 0xdc, unshifted: '\\', shifted: '|', name: '\\' },
	{ scan: 0x2c, vk: 0x5a, unshifted: 'z', shifted: 'Z', name: 'Z' },
	{ scan: 0x2d, vk: 0x58, unshifted: 'x', shifted: 'X', name: 'X' },
	{ scan: 0x2e, vk: 0x43, unshifted: 'c', shifted: 'C', name: 'C' },
	{ scan: 0x2f, vk: 0x56, unshifted: 'v', shifted: 'V', name: 'V' },
	{ scan: 0x30, vk: 0x42, unshifted: 'b', shifted: 'B', name: 'B' },
	{ scan: 0x31, vk: 0x4e, unshifted: 'n', shifted: 'N', name: 'N' },
	{ scan: 0x32, vk: 0x4d, unshifted: 'm', shifted: 'M', name: 'M' },
	{ scan: 0x33, vk: 0xbc, unshifted: ',', shifted: '<', name: ',' },
	{ scan: 0x34, vk: 0xbe, unshifted: '.', shifted: '>', name: '.' },
	{ scan: 0x35, vk: 0xbf, unshifted: '/', shifted: '?', name: '/' },
	{ scan: 0x36, vk: 0xa1, name: 'Right Shift' },
	{ scan: 0x37, vk: 0x6a, unshifted: '*', shifted: '*', name: 'Num *' },
	{ scan: 0x38, vk: 0x12, name: 'Alt' },
	{ scan: 0x39, vk: 0x20, unshifted: ' ', shifted: ' ', name: 'Space' },
	{ scan: 0x3a, vk: 0x14, name: 'Caps Lock' },
	{ scan: 0x3b, vk: 0x70, name: 'F1' },
	{ scan: 0x3c, vk: 0x71, name: 'F2' },
	{ scan: 0x3d, vk: 0x72, name: 'F3' },
	{ scan: 0x3e, vk: 0x73, name: 'F4' },
	{ scan: 0x3f, vk: 0x74, name: 'F5' },
	{ scan: 0x40, vk: 0x75, name: 'F6' },
	{ scan: 0x41, vk: 0x76, name: 'F7' },
	{ scan: 0x42, vk: 0x77, name: 'F8' },
	{ scan: 0x43, vk: 0x78, name: 'F9' },
	{ scan: 0x44, vk: 0x79, name: 'F10' },
	{ scan: 0x45, vk: 0x90, name: 'Num Lock' },
	{ scan: 0x46, vk: 0x91, name: 'Scroll Lock' },
	{ scan: 0x47, vk: 0x67, unshifted: '7', shifted: '7', name: 'Num 7' },
	{ scan: 0x48, vk: 0x68, unshifted: '8', shifted: '8', name: 'Num 8' },
	{ scan: 0x49, vk: 0x69, unshifted: '9', shifted: '9', name: 'Num 9' },
	{ scan: 0x4a, vk: 0x6d, unshifted: '-', shifted: '-', name: 'Num -' },
	{ scan: 0x4b, vk: 0x64, unshifted: '4', shifted: '4', name: 'Num 4' },
	{ scan: 0x4c, vk: 0x65, unshifted: '5', shifted: '5', name: 'Num 5' },
	{ scan: 0x4d, vk: 0x66, unshifted: '6', shifted: '6', name: 'Num 6' },
	{ scan: 0x4e, vk: 0x6b, unshifted: '+', shifted: '+', name: 'Num +' },
	{ scan: 0x4f, vk: 0x61, unshifted: '1', shifted: '1', name: 'Num 1' },
	{ scan: 0x50, vk: 0x62, unshifted: '2', shifted: '2', name: 'Num 2' },
	{ scan: 0x51, vk: 0x63, unshifted: '3', shifted: '3', name: 'Num 3' },
	{ scan: 0x52, vk: 0x60, unshifted: '0', shifted: '0', name: 'Num 0' },
	{ scan: 0x53, vk: 0x6e, unshifted: '.', shifted: '.', name: 'Num Del' },
	{ scan: 0x56, vk: 0xe2, unshifted: '\\', shifted: '|', name: '\\' },
	{ scan: 0x57, vk: 0x7a, name: 'F11' },
	{ scan: 0x58, vk: 0x7b, name: 'F12' },
];

const US_KEY_BY_SCAN = new Map<number, UsKeyEntry>();
const US_KEY_BY_VK = new Map<number, UsKeyEntry>();
for (const entry of US_QWERTY_KEYS) {
	US_KEY_BY_SCAN.set(entry.scan, entry);
	if (!US_KEY_BY_VK.has(entry.vk)) {
		US_KEY_BY_VK.set(entry.vk, entry);
	}
}
const US_EXTENDED_SCAN_NAMES: Readonly<Record<number, string>> = {
	0x1c: 'Num Enter',
	0x1d: 'Right Ctrl',
	0x35: 'Num /',
	0x37: 'Prnt Scrn',
	0x38: 'Right Alt',
	0x47: 'Home',
	0x48: 'Up',
	0x49: 'Page Up',
	0x4b: 'Left',
	0x4d: 'Right',
	0x4f: 'End',
	0x50: 'Down',
	0x51: 'Page Down',
	0x52: 'Insert',
	0x53: 'Delete',
	0x5b: 'Left Windows',
	0x5c: 'Right Windows',
	0x5d: 'Application',
};

function mapVirtualKeyUs(uCode: number, uMapType: number): number {
	const code = uCode & 0xffff;
	switch (uMapType) {
		case 0: // MAPVK_VK_TO_VSC
		case 4: { // MAPVK_VK_TO_VSC_EX
			if (code === 0xa0) return 0x2a; // VK_LSHIFT
			if (code === 0xa1) return 0x36; // VK_RSHIFT
			if (code === 0xa2) return 0x1d; // VK_LCONTROL
			if (code === 0xa3) return uMapType === 4 ? 0xe01d : 0x1d; // VK_RCONTROL
			if (code === 0xa4) return 0x38; // VK_LMENU
			if (code === 0xa5) return uMapType === 4 ? 0xe038 : 0x38; // VK_RMENU
			if (code === 0x6f) return uMapType === 4 ? 0xe035 : 0x35; // VK_DIVIDE
			return US_KEY_BY_VK.get(code)?.scan ?? 0;
		}
		case 1: // MAPVK_VSC_TO_VK
		case 3: { // MAPVK_VSC_TO_VK_EX
			const scan = code & 0xff;
			const isExt = (code & 0xff00) === 0xe000;
			if (isExt) {
				if (scan === 0x1d) return uMapType === 3 ? 0xa3 : 0x11;
				if (scan === 0x38) return uMapType === 3 ? 0xa5 : 0x12;
				if (scan === 0x35) return 0x6f; // VK_DIVIDE
				if (scan === 0x1c) return 0x0d; // VK_RETURN
				if (scan === 0x47) return 0x24; // VK_HOME
				if (scan === 0x48) return 0x26; // VK_UP
				if (scan === 0x49) return 0x21; // VK_PRIOR
				if (scan === 0x4b) return 0x25; // VK_LEFT
				if (scan === 0x4d) return 0x27; // VK_RIGHT
				if (scan === 0x4f) return 0x23; // VK_END
				if (scan === 0x50) return 0x28; // VK_DOWN
				if (scan === 0x51) return 0x22; // VK_NEXT
				if (scan === 0x52) return 0x2d; // VK_INSERT
				if (scan === 0x53) return 0x2e; // VK_DELETE
				if (scan === 0x5b) return 0x5b; // VK_LWIN
				if (scan === 0x5c) return 0x5c; // VK_RWIN
				if (scan === 0x5d) return 0x5d; // VK_APPS
				return 0;
			}
			if (uMapType === 3) {
				if (scan === 0x2a) return 0xa0; // VK_LSHIFT
				if (scan === 0x36) return 0xa1; // VK_RSHIFT
				if (scan === 0x1d) return 0xa2; // VK_LCONTROL
				if (scan === 0x38) return 0xa4; // VK_LMENU
			} else if (scan === 0x36) {
				return 0x10; // VK_SHIFT
			}
			return US_KEY_BY_SCAN.get(scan)?.vk ?? 0;
		}
		case 2: { // MAPVK_VK_TO_CHAR
			const entry = US_KEY_BY_VK.get(code);
			if (entry?.unshifted) {
				const ch = entry.unshifted;
				return (ch >= 'a' && ch <= 'z' ? ch.toUpperCase() : ch).charCodeAt(0);
			}
			if (code === 0x6f) return '/'.charCodeAt(0); // VK_DIVIDE
			return 0;
		}
		default:
			return 0;
	}
}

function translateVkToUsChar(vk: number, shiftDown: boolean, capsOn: boolean): string | null {
	if (vk === 0x6f) return '/'; // VK_DIVIDE
	const entry = US_KEY_BY_VK.get(vk);
	if (!entry || entry.unshifted === undefined) return null;
	const isAlpha = vk >= 0x41 && vk <= 0x5a;
	const useShift = isAlpha ? shiftDown !== capsOn : shiftDown;
	return useShift ? (entry.shifted ?? entry.unshifted) : entry.unshifted;
}

function bytesToBase64(bytes: Uint8Array): string {
	let bin = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(bin);
}

const PNG_CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? (0xedb8_8320 ^ (c >>> 1)) >>> 0 : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function pngCrc32(buf: Uint8Array, start: number, len: number): number {
	let c = 0xffff_ffff;
	for (let i = 0; i < len; i++) {
		c = PNG_CRC32_TABLE[(c ^ buf[start + i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffff_ffff) >>> 0;
}

function pngAdler32(buf: Uint8Array): number {
	let s1 = 1;
	let s2 = 0;
	for (let i = 0; i < buf.length; i++) {
		s1 = (s1 + buf[i]) % 65521;
		s2 = (s2 + s1) % 65521;
	}
	return ((s2 << 16) | s1) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, data.length >>> 0, false);
	out[4] = type.charCodeAt(0);
	out[5] = type.charCodeAt(1);
	out[6] = type.charCodeAt(2);
	out[7] = type.charCodeAt(3);
	out.set(data, 8);
	dv.setUint32(8 + data.length, pngCrc32(out, 4, 4 + data.length), false);
	return out;
}

// Pure-JS uncompressed RGBA PNG encoder so toolbar/dialog bitmap slices work in both browser and Node tests.
function rgbaSliceToPngDataUrl(
	rgba: Uint8ClampedArray,
	srcW: number,
	srcH: number,
	sx: number,
	sy: number,
	sw: number,
	sh: number,
	maskColor: number | null,
	mapBtnFaceTransparent: boolean,
	btnFaceColorRef: number,
): string {
	const w = Math.max(1, Math.min(sw, srcW - sx));
	const h = Math.max(1, Math.min(sh, srcH - sy));
	const raw = new Uint8Array(h * (1 + w * 4));
	const btnFaceRgb = btnFaceColorRef & 0x00ff_ffff;
	const maskRgb = maskColor !== null ? maskColor & 0x00ff_ffff : -1;
	for (let y = 0; y < h; y++) {
		const rowOut = y * (1 + w * 4);
		raw[rowOut] = 0; // filter type None
		const rowSrc = (sy + y) * srcW + sx;
		for (let x = 0; x < w; x++) {
			const si = (rowSrc + x) * 4;
			const r = rgba[si] ?? 0;
			const g = rgba[si + 1] ?? 0;
			const b = rgba[si + 2] ?? 0;
			let a = rgba[si + 3] ?? 255;
			const colorRef = (r | (g << 8) | (b << 16)) & 0x00ff_ffff;
			if (maskRgb >= 0 && colorRef === maskRgb) {
				a = 0;
			} else if (mapBtnFaceTransparent && (colorRef === 0x00c0_c0c0 || colorRef === btnFaceRgb)) {
				a = 0;
			}
			const di = rowOut + 1 + x * 4;
			raw[di] = r;
			raw[di + 1] = g;
			raw[di + 2] = b;
			raw[di + 3] = a;
		}
	}
	const numBlocks = Math.max(1, Math.ceil(raw.length / 65535));
	const zlib = new Uint8Array(2 + raw.length + numBlocks * 5 + 4);
	zlib[0] = 0x78;
	zlib[1] = 0x01;
	let zp = 2;
	let rp = 0;
	for (let bIdx = 0; bIdx < numBlocks; bIdx++) {
		const chunkLen = Math.min(65535, raw.length - rp);
		const isFinal = bIdx === numBlocks - 1 ? 1 : 0;
		zlib[zp++] = isFinal;
		zlib[zp++] = chunkLen & 0xff;
		zlib[zp++] = (chunkLen >>> 8) & 0xff;
		const nlen = (~chunkLen) & 0xffff;
		zlib[zp++] = nlen & 0xff;
		zlib[zp++] = (nlen >>> 8) & 0xff;
		zlib.set(raw.subarray(rp, rp + chunkLen), zp);
		zp += chunkLen;
		rp += chunkLen;
	}
	const adler = pngAdler32(raw);
	zlib[zp++] = (adler >>> 24) & 0xff;
	zlib[zp++] = (adler >>> 16) & 0xff;
	zlib[zp++] = (adler >>> 8) & 0xff;
	zlib[zp++] = adler & 0xff;

	const ihdrData = new Uint8Array(13);
	const ihdrDv = new DataView(ihdrData.buffer);
	ihdrDv.setUint32(0, w >>> 0, false);
	ihdrDv.setUint32(4, h >>> 0, false);
	ihdrData[8] = 8; // bit depth
	ihdrData[9] = 6; // RGBA
	ihdrData[10] = 0;
	ihdrData[11] = 0;
	ihdrData[12] = 0;

	const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = makePngChunk('IHDR', ihdrData);
	const idat = makePngChunk('IDAT', zlib);
	const iend = makePngChunk('IEND', new Uint8Array(0));
	const png = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
	let off = 0;
	png.set(sig, off); off += sig.length;
	png.set(ihdr, off); off += ihdr.length;
	png.set(idat, off); off += idat.length;
	png.set(iend, off);
	return `data:image/png;base64,${bytesToBase64(png)}`;
}
const RT_MENU = 4;
const RT_DIALOG = 5;
const RT_STRING = 6;
const RT_ACCELERATOR = 9;

// system controls whose procedure handles both forms: CreateWindowExA makes them ANSI windows
const ANSI_CREATOR_CLASSES = new Set(['button', 'combobox', 'combolbox', '#32770', 'edit', 'listbox', 'mdiclient', 'ime', 'static']);

const STANDARD_WIN32_CONTROL_CLASSES = new Set([
	'button',
	'edit',
	'static',
	'listbox',
	'combobox',
	'scrollbar',
	'msctls_statusbar32',
	'msctls_progress32',
	'msctls_updown32',
	'msctls_trackbar32',
	'toolbarwindow32',
	'systabcontrol32',
	'syslistview32',
	'systreeview32',
	'sysheader32',
	'tooltips_class32',
	'rebarwindow32',
	'#32770',
]);

export interface Win32Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface Win32MenuItemSnapshot {
	id: number;
	text: string;
	flags: number;
	subMenu?: number;
	subItems?: Win32MenuItemSnapshot[];
}

export interface Win32MenuSnapshot {
	hmenu: number;
	items: Win32MenuItemSnapshot[];
}

export interface Win32TabControlSnapshot {
	items: string[];
	selectedIndex: number;
	itemParams?: number[];
	itemImages?: number[];
}

export interface Win32ListViewColumnSnapshot {
	text: string;
	width: number;
}

export interface Win32ListViewSnapshot {
	columns: Win32ListViewColumnSnapshot[];
	rows: string[][];
	selectedIndex: number;
}

export interface Win32TreeNodeSnapshot {
	hItem: number;
	parentHItem: number;
	text: string;
	expanded: boolean;
	hasChildren: boolean;
	lParam: number;
}

export interface Win32TreeViewSnapshot {
	nodes: Win32TreeNodeSnapshot[];
	selectedHItem: number;
}

export interface Win32TrackbarSnapshot {
	min: number;
	max: number;
	pos: number;
}

export interface Win32ToolbarButtonSnapshot {
	id: number;
	text: string;
	bitmapIndex: number;
	style: number;
	state: number;
	iconUrl?: string;
}

export interface Win32ContextMenuSnapshot {
	id: number;
	hwnd: number;
	ownerHwnd: number;
	x: number;
	y: number;
	menu: Win32MenuSnapshot;
}

export interface Win32ScrollBarState {
	min: number;
	max: number;
	page: number;
	pos: number;
	trackPos: number;
	visible: boolean;
	enabled: boolean;
}

export interface Win32ScrollInfo {
	horz: Win32ScrollBarState;
	vert: Win32ScrollBarState;
	ctl: Win32ScrollBarState;
}

export interface Win32ProgressSnapshot {
	min: number;
	max: number;
	pos: number;
	step: number;
}

export interface Win32UpDownSnapshot {
	min: number;
	max: number;
	pos: number;
	buddyHwnd: number;
}

export interface Win32HeaderItemSnapshot {
	text: string;
	width: number;
	fmt: number;
	lParam: number;
}

export interface Win32FontSnapshot {
	faceName: string;
	heightPx: number;
	weight: number;
	italic: boolean;
	underline: boolean;
	strikeOut: boolean;
}

export interface Win32WindowSnapshot {
	hwnd: number;
	parentHwnd: number;
	className: string;
	isStandardControl: boolean;
	text: string;
	rect: Win32Rect;
	clientRect: Win32Rect;
	style: number;
	exStyle: number;
	controlId: number;
	visible: boolean;
	enabled: boolean;
	menu: Win32MenuSnapshot | null;
	children: Win32WindowSnapshot[];
	tabs?: Win32TabControlSnapshot;
	listView?: Win32ListViewSnapshot;
	treeView?: Win32TreeViewSnapshot;
	statusParts?: string[];
	listItems?: string[];
	selectedIndex?: number;
	trackbar?: Win32TrackbarSnapshot;
	toolbarButtons?: Win32ToolbarButtonSnapshot[];
	toolbarBitmapWidth?: number;
	toolbarBitmapHeight?: number;
	toolbarButtonWidth?: number;
	toolbarButtonHeight?: number;
	scrollInfo?: Win32ScrollInfo;
	progress?: Win32ProgressSnapshot;
	updown?: Win32UpDownSnapshot;
	headerItems?: Win32HeaderItemSnapshot[];
	keyMenu?: { seq: number; ch: number };
	minWidth?: number;
	minHeight?: number;
	hasExplicitSize?: boolean;
	selStart?: number;
	selEnd?: number;
	editTextVersion?: number;
	iconUrl?: string;
	bgColor?: string;
	textColor?: string;
	font?: Win32FontSnapshot;
}

const HELPER_WIN32_NAMES = new Set([
	'calcmsgpumpwnd',
	'default ime',
	'msctfime ui',
	'cicmarshalwnd',
	'tooltips_class32',
	'gdi+ hook window',
	'gdi+ hook window class',
	'olemainthreadwndclass',
	'olemainthreadwndname',
	'ddemlevent',
	'ddemlmom',
]);

export function isHelperWin32Window(w: Win32WindowSnapshot): boolean {
	const titleLower = w.text.trim().toLowerCase();
	const classLower = w.className.trim().toLowerCase();
	if (HELPER_WIN32_NAMES.has(titleLower) || HELPER_WIN32_NAMES.has(classLower)) {
		return true;
	}
	return false;
}

export function isCleanWin32Title(title: string): boolean {
	const trimmed = title.trim();
	if (trimmed.length === 0) return false;
	const lower = trimmed.toLowerCase();
	if (lower === 'dialog' || HELPER_WIN32_NAMES.has(lower)) return false;
	// Reject garbled uninitialized/Mojibake UTF-16LE memory reads (e.g. 0x0210 / 0xCCCC / control chars).
	let suspicious = 0;
	for (let i = 0; i < trimmed.length; i++) {
		const c = trimmed.charCodeAt(i);
		if (c < 0x20 || c === 0x7f || c === 0xfffd || (c >= 0x0180 && c <= 0x02ff) || c >= 0x3400) {
			suspicious++;
		}
	}
	if (suspicious > 0 && suspicious * 2 >= trimmed.length) return false;
	return true;
}

export function isTopLevelOwnedWin32Dialog(w: Pick<Win32WindowSnapshot, 'style' | 'isStandardControl' | 'className'>): boolean {
	if ((w.style & WS_CHILD) !== 0 || w.isStandardControl) return false;
	return (w.style & WS_POPUP) !== 0 || w.className === '#32770' || w.className === 'ShellAboutDialog';
}

export function isSecondaryTopLevelWin32Window(
	w: Win32WindowSnapshot,
	primaryHwnd: number,
): boolean {
	if (!w.visible) return false;
	if (w.hwnd === primaryHwnd) return false;
	if (isHelperWin32Window(w)) return false;
	if ((w.style & WS_CHILD) !== 0 || w.isStandardControl) return false;
	const width = w.clientRect.right - w.clientRect.left;
	const height = w.clientRect.bottom - w.clientRect.top;
	if (width <= 0 || height <= 0) return false;
	return w.parentHwnd === 0 || isTopLevelOwnedWin32Dialog(w);
}

export function selectPrimaryWin32Window(
	windows: readonly Win32WindowSnapshot[],
): Win32WindowSnapshot | null {
	const candidates = windows.filter((w) => {
		if (!w.visible) return false;
		if (w.parentHwnd !== 0) return false;
		const width = w.rect.right - w.rect.left;
		const height = w.rect.bottom - w.rect.top;
		if (width <= 0 || height <= 0) return false;
		if (isHelperWin32Window(w)) return false;
		return true;
	});
	if (candidates.length === 0) return null;
	if (candidates.length === 1) return candidates[0];

	const score = (w: Win32WindowSnapshot): number => {
		let s = 0;
		if (!w.isStandardControl) s += 100;
		if ((w.style & 0x00c0_0000) === 0x00c0_0000) s += 30; // WS_CAPTION
		if (w.menu && w.menu.items.length > 0) s += 25;
		if (w.children.length > 0) s += 20;
		if (isCleanWin32Title(w.text)) s += 15;
		return s;
	};

	let best = candidates[0];
	let bestScore = score(best);
	for (let i = 1; i < candidates.length; i++) {
		const cand = candidates[i];
		const candScore = score(cand);
		if (candScore > bestScore) {
			best = cand;
			bestScore = candScore;
		}
	}
	return best;
}

export interface Win32WindowTreeSnapshot {
	windows: Win32WindowSnapshot[];
	contextMenu?: Win32ContextMenuSnapshot | null;
}

export interface Win32MessageBoxEvent {
	hwnd: number;
	text: string;
	caption: string;
	type: number;
}

export interface Win32QueuedMessage {
	hwnd: number;
	message: number;
	wParam: number;
	lParam: number;
	time: number;
	ptX: number;
	ptY: number;
}

export interface Win32ResourceLookupResult {
	data: Uint8Array;
	guestAddr?: number;
}

export interface Win32ModuleLookup {
	findModule?(name: string): number | null;
	loadModule?(name: string): Promise<number | null> | number | null;
	getProcAddress?(hModule: number, nameOrOrdinal: string | number): number | null;
	getModuleFileName?(hModule: number): string | null;
	findResource?(hModule: number, type: number | string, name: number | string): Win32ResourceLookupResult | null;
	loadString?(hModule: number, id: number): string | null;
	loadMessage?(hModule: number, messageId: number): string | null;
}

interface GuestWindowClass {
	className: string;
	wndProc: number;
	style: number;
	hBrush: number;
	hIcon: number;
	hCursor: number;
	menuName: string | number;
	cbClsExtra: number;
	cbWndExtra: number;
	isStandardControl: boolean;
	// registered by RegisterClass(Ex)A: its windows get ANSI messages (IsWindowUnicode)
	ansi?: boolean;
}

export interface GuestWindow {
	hwnd: number;
	parentHwnd: number;
	className: string;
	isStandardControl: boolean;
	// the window procedure takes ANSI messages (IsWindowUnicode is FALSE)
	ansiProc?: boolean;
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
	style: number;
	exStyle: number;
	controlId: number;
	visible: boolean;
	enabled: boolean;
	wndProc: number;
	hMenu: number;
	framebuffer: Uint8ClampedArray;
	surface: GdiSurface;
	dirty: boolean;
	needsPaint?: boolean;
	needsErase?: boolean;
	hasExplicitSize?: boolean;
	userData: number;
	checkedState: number;
	extraBytes: Map<number, number>;
	tabs?: Win32TabControlSnapshot;
	listView?: Win32ListViewSnapshot;
	treeView?: Win32TreeViewSnapshot & { nextItemHandle: number };
	statusParts?: string[];
	listItems?: string[];
	listItemData?: number[];
	selectedIndex?: number;
	trackbar?: Win32TrackbarSnapshot;
	toolbarButtons?: Win32ToolbarButtonSnapshot[];
	toolbarIcons?: string[];
	toolbarStrings?: string[];
	toolbarImageList?: number;
	toolbarBitmapWidth?: number;
	toolbarBitmapHeight?: number;
	toolbarButtonWidth?: number;
	toolbarButtonHeight?: number;
	toolbarButtonStructSize?: number;
	minTrackWidth?: number;
	minTrackHeight?: number;
	editTextHandle?: number;
	editTextHandleWide?: boolean;
	editModified?: boolean;
	selStart?: number;
	selEnd?: number;
	editUndoText?: string;
	editTextVersion?: number;
	editLimit?: number;
	editEventMask?: number;
	editBkgndColor?: number;
	iconHandle?: number;
	iconUrl?: string;
	bgColor?: string;
	textColor?: string;
	fontHandle?: number;
	font?: Win32FontSnapshot;
	ctlColorDirty?: boolean;
	charFormat?: {
		dwMask: number;
		dwEffects: number;
		yHeight: number;
		yOffset: number;
		crTextColor: number;
		bCharSet: number;
		bPitchAndFamily: number;
		faceName: string;
	};
	paraFormat?: {
		dwMask: number;
		wNumbering: number;
		dxStartIndent: number;
		dxRightIndent: number;
		dxOffset: number;
		wAlignment: number;
	};
	listViewRowParams?: number[];
	listViewRowStates?: number[];
	listViewUsesCallback?: boolean;
	listViewWide?: boolean;
	statusSimple?: boolean;
	statusSimpleText?: string;
	scrollInfo?: Win32ScrollInfo;
	progress?: Win32ProgressSnapshot;
	updown?: Win32UpDownSnapshot;
	headerItems?: Win32HeaderItemSnapshot[];
	// last SC_KEYMENU request (Alt, F10 or Alt+mnemonic); the renderer runs the menu loop
	keyMenu?: { seq: number; ch: number };
	tooltipState?: {
		active: boolean;
		tools: Array<{ hwnd: number; id: number; text: string; rect: Win32Rect }>;
	};
}

interface GuestMenu {
	hmenu: number;
	items: Win32MenuItemSnapshot[];
}

interface GuestTimer {
	hwnd: number;
	idEvent: number;
	elapseMs: number;
	timerProc: number;
	nextFireMs: number;
}

interface GuestResourceHandle {
	handle: number;
	data: Uint8Array;
	guestAddr: number;
}

export interface Win32HelpRequest {
	helpFile: string;
	command: number;
}

export interface Win32FileDialogFilter {
	name: string;
	patterns: string[];
}

export interface Win32FileDialogRequest {
	mode: 'open' | 'save';
	title: string;
	filters: Win32FileDialogFilter[];
	defaultFile: string;
	defaultExt: string;
	initialDir: string;
}

export interface Win32ShellExecuteRequest {
	verb: string;
	file: string;
	parameters: string;
	directory: string;
	showCmd: number;
}

export interface Win32RunFileDialogRequest {
	title: string;
	prompt: string;
	workingDir: string;
	flags: number;
}

export interface Win32BrowseFolderRequest {
	title: string;
	initialDir: string;
}

export interface Win32FontDialogRequest {
	faceName: string;
	pointSize: number;
	weight: number;
	italic: boolean;
	underline: boolean;
	strikeOut: boolean;
	rgbColors: number;
	flags: number;
	availableFonts?: string[];
}

export interface Win32FontDialogResult {
	faceName: string;
	pointSize: number;
	weight: number;
	italic: boolean;
	underline: boolean;
	strikeOut: boolean;
	rgbColors?: number;
}

export interface Win32ColorDialogRequest {
	rgbColor: number;
	customColors?: number[];
	flags: number;
}

export interface Win32HleCallbacks {
	onStdout?: (text: string) => void;
	onStderr?: (text: string) => void;
	onFramebufferUpdate?: (hwnd: number, width: number, height: number, rgba: Uint8ClampedArray) => void;
	onWindowTreeUpdate?: (tree: Win32WindowTreeSnapshot) => void;
	onMessageBox?: (event: Win32MessageBoxEvent) => Promise<number> | number | void;
	onOpenHelp?: (req: Win32HelpRequest) => void;
	onFileDialog?: (req: Win32FileDialogRequest) => Promise<string | null> | string | null;
	onFontDialog?: (req: Win32FontDialogRequest) => Promise<Win32FontDialogResult | null> | Win32FontDialogResult | null;
	onColorDialog?: (req: Win32ColorDialogRequest) => Promise<number | null> | number | null;
	onShellExecute?: (req: Win32ShellExecuteRequest) => Promise<boolean> | boolean | void;
	onRunFileDialog?: (req: Win32RunFileDialogRequest) => Promise<string | null> | string | null | void;
	onBrowseFolder?: (req: Win32BrowseFolderRequest) => Promise<string | null> | string | null;
	onInvokeWndProc?: (wndProc: number, hwnd: number, msg: number, wParam: number, lParam: number) => Promise<number>;
	onInvokeStdcall?: (fnAddr: number, args: readonly number[]) => Promise<number>;
	onAudioPlay?: OnAudioPlayCallback;
	onConsoleUpdate?: (snapshot: ConhostSnapshot) => void;
	onConsoleTitleChange?: (title: string) => void;
	onExit?: (exitCode: number, reason: 'exit-process' | 'post-quit') => void;
	onShutdown?: (flags: number) => void;
	onLockWorkStation?: () => void;
}

export type Win32CompatProfile =
	| 'win95'
	| 'win98'
	| 'winme'
	| 'winnt4'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

// Default non-client metrics of each era at 96 DPI (the NONCLIENTMETRICS a fresh profile
// gets): the classic "Windows Standard" scheme on 95 to 2000, Luna on XP, Aero on 7 and the
// default theme on 8.1 to 11. GetSystemMetrics derives from them as user32 does:
// SM_CYCAPTION = iCaptionHeight + 1, SM_CYMENU = iMenuHeight + 1, SM_CXFRAME =
// iBorderWidth + SM_CXDLGFRAME, SM_CYSMCAPTION = iSmCaptionHeight + 1.
export interface Win32NonClientMetrics {
	borderWidth: number;
	scrollWidth: number;
	captionWidth: number;
	captionHeight: number;
	smCaptionWidth: number;
	smCaptionHeight: number;
	menuWidth: number;
	menuHeight: number;
	dlgFrame: number;
}

const CLASSIC_NC_METRICS: Win32NonClientMetrics = {
	borderWidth: 1,
	scrollWidth: 16,
	captionWidth: 18,
	captionHeight: 18,
	smCaptionWidth: 15,
	smCaptionHeight: 15,
	menuWidth: 18,
	menuHeight: 18,
	dlgFrame: 3,
};

export const WIN32_NC_METRICS: Readonly<Record<Win32CompatProfile, Win32NonClientMetrics>> = {
	win95: CLASSIC_NC_METRICS,
	win98: CLASSIC_NC_METRICS,
	winme: CLASSIC_NC_METRICS,
	winnt4: CLASSIC_NC_METRICS,
	win2k: CLASSIC_NC_METRICS,
	winxp: { borderWidth: 1, scrollWidth: 17, captionWidth: 25, captionHeight: 25, smCaptionWidth: 17, smCaptionHeight: 17, menuWidth: 19, menuHeight: 19, dlgFrame: 3 },
	win7: { borderWidth: 1, scrollWidth: 17, captionWidth: 21, captionHeight: 21, smCaptionWidth: 17, smCaptionHeight: 17, menuWidth: 19, menuHeight: 19, dlgFrame: 3 },
	win81: { borderWidth: 1, scrollWidth: 17, captionWidth: 22, captionHeight: 22, smCaptionWidth: 17, smCaptionHeight: 17, menuWidth: 19, menuHeight: 19, dlgFrame: 3 },
	win10: { borderWidth: 1, scrollWidth: 17, captionWidth: 22, captionHeight: 22, smCaptionWidth: 17, smCaptionHeight: 17, menuWidth: 19, menuHeight: 19, dlgFrame: 3 },
	win11: { borderWidth: 1, scrollWidth: 17, captionWidth: 22, captionHeight: 22, smCaptionWidth: 17, smCaptionHeight: 17, menuWidth: 19, menuHeight: 19, dlgFrame: 3 },
};

export interface Win32CompatVersionInfo {
	profile: Win32CompatProfile;
	majorVersion: number;
	minorVersion: number;
	buildNumber: number;
	platformId: number; // 1 = VER_PLATFORM_WIN32_WINDOWS, 2 = VER_PLATFORM_WIN32_NT
	csdVersion: string;
	servicePackMajor: number;
	servicePackMinor: number;
	suiteMask: number;
	productType: number; // 1 = VER_NT_WORKSTATION
	totalPhysMb: number;
}

export const WIN32_COMPAT_PROFILES: Readonly<Record<Win32CompatProfile, Win32CompatVersionInfo>> = {
	win95: {
		profile: 'win95',
		majorVersion: 4,
		minorVersion: 0,
		buildNumber: 950,
		platformId: 1,
		csdVersion: ' ',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0,
		productType: 1,
		totalPhysMb: 128,
	},
	win98: {
		profile: 'win98',
		majorVersion: 4,
		minorVersion: 10,
		buildNumber: 2222,
		platformId: 1,
		csdVersion: ' A ',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0,
		productType: 1,
		totalPhysMb: 256,
	},
	winme: {
		profile: 'winme',
		majorVersion: 4,
		minorVersion: 90,
		buildNumber: 3000,
		platformId: 1,
		csdVersion: ' ',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0,
		productType: 1,
		totalPhysMb: 256,
	},
	winnt4: {
		profile: 'winnt4',
		majorVersion: 4,
		minorVersion: 0,
		buildNumber: 1381,
		platformId: 2,
		csdVersion: 'Service Pack 6',
		servicePackMajor: 6,
		servicePackMinor: 0,
		suiteMask: 0,
		productType: 1,
		totalPhysMb: 256,
	},
	win2k: {
		profile: 'win2k',
		majorVersion: 5,
		minorVersion: 0,
		buildNumber: 2195,
		platformId: 2,
		csdVersion: 'Service Pack 4',
		servicePackMajor: 4,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 512,
	},
	winxp: {
		profile: 'winxp',
		majorVersion: 5,
		minorVersion: 1,
		buildNumber: 2600,
		platformId: 2,
		csdVersion: 'Service Pack 3',
		servicePackMajor: 3,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 1024,
	},
	win7: {
		profile: 'win7',
		majorVersion: 6,
		minorVersion: 1,
		buildNumber: 7601,
		platformId: 2,
		csdVersion: 'Service Pack 1',
		servicePackMajor: 1,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 4096,
	},
	win81: {
		profile: 'win81',
		majorVersion: 6,
		minorVersion: 3,
		buildNumber: 9600,
		platformId: 2,
		csdVersion: '',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 4096,
	},
	win10: {
		profile: 'win10',
		majorVersion: 10,
		minorVersion: 0,
		buildNumber: 19045,
		platformId: 2,
		csdVersion: '',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 8192,
	},
	win11: {
		profile: 'win11',
		majorVersion: 10,
		minorVersion: 0,
		buildNumber: 22621,
		platformId: 2,
		csdVersion: '',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 16384,
	},
};

function defaultHostCpuCount(): number {
	if (
		typeof navigator !== 'undefined' &&
		typeof navigator.hardwareConcurrency === 'number' &&
		Number.isFinite(navigator.hardwareConcurrency) &&
		navigator.hardwareConcurrency >= 1
	) {
		return Math.min(32, Math.floor(navigator.hardwareConcurrency));
	}
	return 4;
}

function compareVersionCondition(actual: number, expected: number, cond: number): boolean {
	switch (cond) {
		case 1: return actual === expected; // VER_EQUAL
		case 2: return actual > expected;   // VER_GREATER
		case 3: return actual >= expected;  // VER_GREATER_EQUAL
		case 4: return actual < expected;   // VER_LESS
		case 5: return actual <= expected;  // VER_LESS_EQUAL
		case 6: return (actual & expected) === expected; // VER_AND
		case 7: return (actual & expected) !== 0;        // VER_OR
		default: return actual >= expected;
	}
}

export interface Win32HleOptions {
	commandLine?: string;
	imageBase?: number;
	env?: Record<string, string>;
	stdin?: string | Uint8Array;
	callbacks?: Win32HleCallbacks;
	moduleLookup?: Win32ModuleLookup;
	threadManager?: Win32ThreadManager;
	netTransport?: WinNetTransport;
	systemProvider?: LiberNtSystemProvider;
	pid?: number;
	compatProfile?: Win32CompatProfile;
	cpuCount?: number;
	screenWidth?: number;
	screenHeight?: number;
	webView2HostAdapter?: WebView2HostAdapter;
	windowStationManager?: WindowStationManager;
	serviceControlManager?: ServiceControlManager;
}

function mapCreateFileDisposition(dwCreationDisposition: number): NtFileDispositionValue {
	switch (dwCreationDisposition) {
		case CREATE_NEW:
			return NtFileDisposition.FILE_CREATE;
		case CREATE_ALWAYS:
			return NtFileDisposition.FILE_OVERWRITE_IF;
		case OPEN_EXISTING:
			return NtFileDisposition.FILE_OPEN;
		case OPEN_ALWAYS:
			return NtFileDisposition.FILE_OPEN_IF;
		case TRUNCATE_EXISTING:
			return NtFileDisposition.FILE_OVERWRITE;
		default:
			return NtFileDisposition.FILE_OPEN;
	}
}

export const WINXP_ICON_BASE_URL = '/icons/windows-xp';

const USER32_IDI_ICON_MAP: Readonly<Record<number, string>> = {
	32512: `${WINXP_ICON_BASE_URL}/application-x-executable.png`, // IDI_APPLICATION
	32513: `${WINXP_ICON_BASE_URL}/dialog-error.png`, // IDI_HAND / IDI_ERROR
	32514: `${WINXP_ICON_BASE_URL}/dialog-question.png`, // IDI_QUESTION
	32515: `${WINXP_ICON_BASE_URL}/dialog-warning.png`, // IDI_EXCLAMATION / IDI_WARNING
	32516: `${WINXP_ICON_BASE_URL}/dialog-information.png`, // IDI_ASTERISK / IDI_INFORMATION
	32517: `${WINXP_ICON_BASE_URL}/start-here.png`, // IDI_WINLOGO
	32518: `${WINXP_ICON_BASE_URL}/dialog-warning.png`, // IDI_SHIELD
};

const SHELL32_INDEX_ICON_MAP: Readonly<Record<number, string>> = {
	0: `${WINXP_ICON_BASE_URL}/text-x-generic.png`,
	1: `${WINXP_ICON_BASE_URL}/text-x-generic.png`,
	2: `${WINXP_ICON_BASE_URL}/application-x-executable.png`,
	3: `${WINXP_ICON_BASE_URL}/folder.png`,
	4: `${WINXP_ICON_BASE_URL}/folder.png`,
	8: `${WINXP_ICON_BASE_URL}/drive-harddisk.png`,
	9: `${WINXP_ICON_BASE_URL}/drive-harddisk.png`,
	15: `${WINXP_ICON_BASE_URL}/computer.png`,
	31: `${WINXP_ICON_BASE_URL}/user-trash.png`,
	32: `${WINXP_ICON_BASE_URL}/user-trash.png`,
	70: `${WINXP_ICON_BASE_URL}/text-x-generic.png`,
	221: `${WINXP_ICON_BASE_URL}/dialog-information.png`,
	235: `${WINXP_ICON_BASE_URL}/dialog-warning.png`,
	238: `${WINXP_ICON_BASE_URL}/dialog-error.png`,
	239: `${WINXP_ICON_BASE_URL}/dialog-question.png`,
};

const COMCTL32_STD_TOOLBAR_ICONS: readonly string[] = [
	`${WINXP_ICON_BASE_URL}/edit-cut.png`, // 0 STD_CUT
	`${WINXP_ICON_BASE_URL}/edit-copy.png`, // 1 STD_COPY
	`${WINXP_ICON_BASE_URL}/edit-paste.png`, // 2 STD_PASTE
	`${WINXP_ICON_BASE_URL}/edit-undo.png`, // 3 STD_UNDO
	`${WINXP_ICON_BASE_URL}/edit-redo.png`, // 4 STD_REDOW
	`${WINXP_ICON_BASE_URL}/edit-delete.png`, // 5 STD_DELETE
	`${WINXP_ICON_BASE_URL}/document-new.png`, // 6 STD_FILENEW
	`${WINXP_ICON_BASE_URL}/document-open.png`, // 7 STD_FILEOPEN
	`${WINXP_ICON_BASE_URL}/document-save.png`, // 8 STD_FILESAVE
	`${WINXP_ICON_BASE_URL}/document-print.png`, // 9 STD_PRINTPRE
	`${WINXP_ICON_BASE_URL}/document-properties.png`, // 10 STD_PROPERTIES
	`${WINXP_ICON_BASE_URL}/help-browser.png`, // 11 STD_HELP
	`${WINXP_ICON_BASE_URL}/edit-find.png`, // 12 STD_FIND
	`${WINXP_ICON_BASE_URL}/edit-find-replace.png`, // 13 STD_REPLACE
	`${WINXP_ICON_BASE_URL}/document-print.png`, // 14 STD_PRINT
];

const COMCTL32_VIEW_TOOLBAR_ICONS: readonly string[] = [
	`${WINXP_ICON_BASE_URL}/folder.png`, // 0 VIEW_LARGEICONS
	`${WINXP_ICON_BASE_URL}/folder.png`, // 1 VIEW_SMALLICONS
	`${WINXP_ICON_BASE_URL}/text-x-generic.png`, // 2 VIEW_LIST
	`${WINXP_ICON_BASE_URL}/text-x-generic.png`, // 3 VIEW_DETAILS
	`${WINXP_ICON_BASE_URL}/go-down.png`, // 4 VIEW_SORTNAME
	`${WINXP_ICON_BASE_URL}/go-down.png`, // 5 VIEW_SORTSIZE
	`${WINXP_ICON_BASE_URL}/go-down.png`, // 6 VIEW_SORTDATE
	`${WINXP_ICON_BASE_URL}/go-down.png`, // 7 VIEW_SORTTYPE
	`${WINXP_ICON_BASE_URL}/go-up.png`, // 8 VIEW_PARENTFOLDER
	`${WINXP_ICON_BASE_URL}/network-wired.png`, // 9 VIEW_NETCONNECT
	`${WINXP_ICON_BASE_URL}/network-wired.png`, // 10 VIEW_NETDISCONNECT
	`${WINXP_ICON_BASE_URL}/folder-new.png`, // 11 VIEW_NEWFOLDER
	`${WINXP_ICON_BASE_URL}/preferences-system-windows.png`, // 12 VIEW_VIEWMENU
];

const COMCTL32_HIST_TOOLBAR_ICONS: readonly string[] = [
	`${WINXP_ICON_BASE_URL}/go-previous.png`, // 0 HIST_BACK
	`${WINXP_ICON_BASE_URL}/go-next.png`, // 1 HIST_FORWARD
	`${WINXP_ICON_BASE_URL}/user-bookmarks.png`, // 2 HIST_FAVORITES
	`${WINXP_ICON_BASE_URL}/list-add.png`, // 3 HIST_ADDTOFAVORITES
	`${WINXP_ICON_BASE_URL}/folder-open.png`, // 4 HIST_VIEWTREE
];

export function resolveWinXpUserIconUrl(idi: number): string {
	return USER32_IDI_ICON_MAP[idi & 0xffff] ?? `${WINXP_ICON_BASE_URL}/application-x-executable.png`;
}

export function resolveWinXpShellIconUrl(fileName: string, iconIndex: number): string {
	const lower = fileName.toLowerCase();
	if (lower.includes('shell32')) {
		return SHELL32_INDEX_ICON_MAP[iconIndex] ?? `${WINXP_ICON_BASE_URL}/application-x-executable.png`;
	}
	if (lower.endsWith('.txt') || lower.endsWith('.ini') || lower.endsWith('.log')) {
		return `${WINXP_ICON_BASE_URL}/text-x-generic.png`;
	}
	if (lower.endsWith('.rtf') || lower.endsWith('.doc')) {
		return `${WINXP_ICON_BASE_URL}/application-rtf.png`;
	}
	if (lower.endsWith('.pdf')) {
		return `${WINXP_ICON_BASE_URL}/application-pdf.png`;
	}
	if (lower.endsWith('.dll') || lower.endsWith('.ocx')) {
		return `${WINXP_ICON_BASE_URL}/application-x-sharedlib.png`;
	}
	if (lower.endsWith('\\') || lower.endsWith('/') || /^[a-z]:\\?$/.test(lower)) {
		return /^[a-z]:\\?$/.test(lower)
			? `${WINXP_ICON_BASE_URL}/drive-harddisk.png`
			: `${WINXP_ICON_BASE_URL}/folder.png`;
	}
	return SHELL32_INDEX_ICON_MAP[iconIndex] ?? `${WINXP_ICON_BASE_URL}/application-x-executable.png`;
}

export class Win32HleSubsystem {
	readonly kernel: NtKernel;
	readonly mem: GuestMemory;
	readonly imports: HleImportRegistry;
	private uwpHost: UwpRuntimeHost | null = null;
	private chromeElfInstallDetailsPtr = 0;
	private threadDescriptions = new Map<number, string>();
	private nextClassAtom = 0xc002;
	private classAtoms = new Map<number, string>();
	private classNameToAtom = new Map<string, number>();
	readonly callbacks: Win32HleCallbacks;
	readonly gdi: GdiEngine;
	readonly audio: Win32AudioEngine;
	readonly threads: Win32ThreadManager;
	readonly net: Win32NetEngine;
	readonly graphics: Win32GraphicsEngine;
	readonly libernt: LiberNtDllPack;
	readonly ntdllRtl: NtdllRtlRuntime;
	private ntdllBridgeImpl: NtdllHleBridge | null = null;
	readonly modernDlls: ModernWin32DllPack;
	readonly securityDlls: WinSecurityDllPack;
	readonly webview2: WebView2Engine;
	readonly scm: ServiceControlManager;
	private readonly svchost: SvchostManager;
	private nextToolhelpHandle = 0x0000_7001;
	private readonly toolhelpSnapshots = new Map<
		number,
		{
			flags: number;
			targetPid: number;
			processes: LiveWin32ProcessInfo[];
			processIndex: number;
		}
	>();
	readonly fallbackWarnings = new Win32FallbackWarningTracker();
	readonly pipes: Win32PipeManager;
	readonly conhost: Win32Conhost;
	readonly msvcrt: MsvcrtStdio;
	readonly crt: UnifiedWindowsCrt;
	compatProfile: Win32CompatProfile;
	cpuCount: number;
	screenWidth: number;
	screenHeight: number;

	// Pre-bound helper callbacks allocated once instead of per-dispatch closures.
	private readonly boundReadArg: (cpu: X86Cpu, index: number) => number;
	private readonly boundReturnStdcall: (cpu: X86Cpu, retVal: number, argCount: number) => void;
	private readonly boundReturnCdecl: (cpu: X86Cpu, retVal: number) => void;
	private lastDispatchHandled = true;

	private moduleLookup?: Win32ModuleLookup;
	private readonly enc = new TextEncoder();
	private readonly dec = new TextDecoder();

	readonly env = new Map<string, string>();
	readonly loadedModules = new Map<string, number>();
	readonly moduleNamesByHandle = new Map<number, string>();
	readonly messageBoxes: Win32MessageBoxEvent[] = [];
	windowTreeVersion = 0;

	private stdoutParts: string[] = [];
	private stderrParts: string[] = [];
	private stdinBuffer: Uint8Array = new Uint8Array(0);
	private stdinPos = 0;

	private cmdLineAAddr = 0;
	private cmdLineWAddr = 0;
	private commandLineStr = 'C:\\app.exe';
	private mainModuleBase = 0x0040_0000;
	private mainModulePath = 'C:\\app.exe';
	private currentDir = 'C:\\';
	private nextModuleHandle = 0x1000_0000;
	private readonly startTimeMs = Date.now();
	private virtualTimeOffsetMs = 0;
	private readonly pid: number;
	private readonly tid = 1204;
	private readonly openProcessHandles = new Map<number, number>();
	private readonly pidlPaths = new Map<number, string>();

	// Standard handles (mutable via SetStdHandle)
	private stdInHandle = HANDLE_STDIN;
	private stdOutHandle = HANDLE_STDOUT;
	private stdErrHandle = HANDLE_STDERR;

	// File handles: guest Win32 handle -> { ntHandle, posixPath, position }
	private nextGuestFileHandle = 0x100;
	// direct: the VFS file object of a handle opened through the direct path (ntHandle 0)
	private readonly fileHandles = new Map<number, { ntHandle: number; posixPath: string; position: number; direct?: DirectFile }>();
	private fileReadCacheImpl: GuestFileReadCache | null = null;
	private directVfsImpl: DirectVfs | null = null;
	private startupApisImpl: StartupApiPack | null = null;

	private get startupApis(): StartupApiPack {
		if (!this.startupApisImpl) {
			this.startupApisImpl = new StartupApiPack({
				mem: this.mem,
				readArg: this.boundReadArg,
				returnStdcall: this.boundReturnStdcall,
				returnCdecl: this.boundReturnCdecl,
				crtDataExport: (name) => this.msvcrt.getDataExportAddress(name),
				ansiCodePage: () => 1252,
				isX64: (cpu) => this.isX64Cpu(cpu),
				setLastError: (code) => this.mem.setLastError(code),
				currentTid: () => this.threads.getCurrentTid(),
				threadHandleForTid: (tid) => this.threads.getThreadByTid(tid)?.handle ?? 0,
				screenSize: () => ({ width: this.screenWidth, height: this.screenHeight }),
			});
		}
		return this.startupApisImpl;
	}

	private get fileReadCache(): GuestFileReadCache {
		if (!this.fileReadCacheImpl) this.fileReadCacheImpl = new GuestFileReadCache(this.kernel.fs);
		return this.fileReadCacheImpl;
	}

	private get directVfs(): DirectVfs {
		if (!this.directVfsImpl) this.directVfsImpl = new DirectVfs(this.kernel.fs);
		return this.directVfsImpl;
	}

	// WIN32_FIND_DATA (A: 320 bytes, W: 592) for one directory entry
	private writeFindData(lpData: number, entry: DirectVfsEntry, isWide: boolean): void {
		if (lpData === 0) return;
		this.mem.zero(lpData, isWide ? 592 : 320);
		this.mem.writeU32(lpData + 0, entry.isDirectory ? 0x10 : 0x80);
		const ms = entry.mtimeMs > 0 ? entry.mtimeMs : Date.now();
		const ft = (BigInt(Math.floor(ms)) + 11644473600000n) * 10000n;
		this.mem.writeU64(lpData + 4, ft); // ftCreationTime
		this.mem.writeU64(lpData + 12, ft); // ftLastAccessTime
		this.mem.writeU64(lpData + 20, ft); // ftLastWriteTime
		this.mem.writeU32(lpData + 28, Math.floor(entry.size / 0x1_0000_0000) >>> 0);
		this.mem.writeU32(lpData + 32, entry.size >>> 0);
		this.writeStr(lpData + 44, entry.name, isWide, 260);
	}

	// WIN32_FILE_ATTRIBUTE_DATA (36 bytes)
	private writeFileAttributeData(lpInfo: number, st: NtFsStat): void {
		if (lpInfo === 0) return;
		this.mem.zero(lpInfo, 36);
		this.mem.writeU32(lpInfo + 0, st.isDirectory ? 0x10 : 0x80);
		const ft = BigInt(Math.floor(st.mtimeMs || Date.now())) * 10000n + 116444736000000000n;
		const lo = Number(ft & 0xffff_ffffn) >>> 0;
		const hi = Number((ft >> 32n) & 0xffff_ffffn) >>> 0;
		for (const off of [4, 12, 20]) {
			this.mem.writeU32(lpInfo + off, lo);
			this.mem.writeU32(lpInfo + off + 4, hi);
		}
		const sz = st.size ?? 0;
		this.mem.writeU32(lpInfo + 28, Math.floor(sz / 0x1_0000_0000) >>> 0);
		this.mem.writeU32(lpInfo + 32, sz >>> 0);
	}

	// relative names resolve against the process current directory, as in every Win32 file
	// API; the object manager's own default base is the profile directory
	private winToPosix(winPath: string): string {
		return this.kernel.objectManager.windowsToPosix(winPath, this.kernel.objectManager.windowsToPosix(this.currentDir));
	}

	// an empty name is no path: Windows fails it with ERROR_PATH_NOT_FOUND instead of
	// treating it as the current directory (WinRAR probes "" with FindFirstFile at startup
	// and opens whatever name comes back as an archive)
	private failEmptyPath(cpu: X86Cpu, result: number, argCount: number): true {
		this.mem.setLastError(3);
		this.returnStdcall(cpu, result >>> 0, argCount);
		return true;
	}

	// FindFirstFile pattern split into the directory and a matcher for its entries
	private findPattern(winPath: string): { dirPosix: string; match: (name: string) => boolean } | null {
		const normWin = winPath.replace(/\//g, '\\');
		if (!normWin.includes('*') && !normWin.includes('?')) return null;
		const lastSlash = normWin.lastIndexOf('\\');
		const dirWin = lastSlash >= 0 ? normWin.slice(0, lastSlash + 1) : this.currentDir.endsWith('\\') ? this.currentDir : `${this.currentDir}\\`;
		const pattern = lastSlash >= 0 ? normWin.slice(lastSlash + 1) : normWin;
		if (pattern === '*' || pattern === '*.*') return { dirPosix: this.winToPosix(dirWin), match: () => true };
		const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
		return { dirPosix: this.winToPosix(dirWin), match: (name) => re.test(name) };
	}

	// FindFirstFile answered from the direct VFS caches; null when a cache misses
	private findFirstCached(winPath: string): DirectVfsEntry[] | null {
		const pat = this.findPattern(winPath);
		if (pat) {
			const entries = this.directVfs.listSync(pat.dirPosix);
			if (entries === undefined) return null;
			return (entries ?? []).filter((e) => pat.match(e.name));
		}
		const normWin = winPath.replace(/\//g, '\\');
		const st = this.directVfs.statSync(this.winToPosix(normWin));
		// a miss may still match another spelling, which only the async resolve finds
		if (!st) return null;
		const name = normWin.split('\\').filter(Boolean).pop() ?? normWin;
		return [{ name, isDirectory: st.isDirectory, size: st.size, mtimeMs: st.mtimeMs ?? 0 }];
	}

	private async findFirstEntries(winPath: string): Promise<DirectVfsEntry[]> {
		const pat = this.findPattern(winPath);
		if (pat) return ((await this.directVfs.list(pat.dirPosix)) ?? []).filter((e) => pat.match(e.name));
		const normWin = winPath.replace(/\//g, '\\');
		const found = await this.directVfs.resolve(this.winToPosix(normWin));
		if (!found) return [];
		const name = found.posixPath.slice(found.posixPath.lastIndexOf('/') + 1) || normWin;
		return [{ name, isDirectory: found.stat.isDirectory, size: found.stat.size, mtimeMs: found.stat.mtimeMs ?? 0 }];
	}

	private finishFindFirst(cpu: X86Cpu, entries: DirectVfsEntry[], lpData: number, isWide: boolean): void {
		if (entries.length === 0) {
			this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
			this.returnStdcall(cpu, INVALID_HANDLE_U32, 2);
			return;
		}
		this.writeFindData(lpData, entries[0], isWide);
		const handle = this.nextFindHandle;
		this.nextFindHandle += 4;
		this.findHandles.set(handle, { entries, index: 1 });
		this.mem.setLastError(0);
		this.returnStdcall(cpu, handle, 2);
	}

	// size of a disk file handle, from the direct file object when it has one
	private async fileHandleSize(rec: { posixPath: string; direct?: DirectFile }): Promise<number> {
		if (rec.direct) return rec.direct.size;
		return (await this.directVfs.stat(rec.posixPath))?.size ?? 0;
	}

	// ReadFile on a disk file whose bytes are already cached, without a Promise;
	// false leaves the call to the async handler (console, pipes, cold files)
	private tryReadFileSync(cpu: X86Cpu): boolean {
		const hFile = this.readArg(cpu, 0);
		const rec = this.fileHandles.get(hFile);
		if (!rec || this.isConsoleInputHandle(hFile) || this.pipes.isPipeOrDeviceHandle(hFile)) return false;
		const lpOverlapped = this.readArg(cpu, 4);
		if (lpOverlapped !== 0) return false;
		const directData = rec.direct ? this.directVfs.readSync(rec.direct, rec.position, this.readArg(cpu, 2)) : null;
		const res = rec.direct
			? directData && { data: directData, bytesRead: directData.byteLength }
			: this.fileReadCache.tryReadSync(rec.posixPath, rec.position, this.readArg(cpu, 2));
		if (!res) return false;
		const lpRead = this.readArg(cpu, 3);
		if (res.bytesRead > 0) {
			this.mem.writeBytes(this.readArg(cpu, 1), res.data);
			rec.position += res.bytesRead;
		}
		if (lpRead !== 0) this.mem.writeU32(lpRead, res.bytesRead);
		this.returnStdcall(cpu, 1, 5);
		return true;
	}

	// Registry handles: guest HKEY -> { ntHandle, keyPath }
	private nextGuestRegHandle = 0x2000;
	private readonly regHandles = new Map<number, { ntHandle: number; keyPath: string }>();

	// Heap / Global / Local / TLS / Sync / INI / Resource state
	private nextHeapHandle = 0x0002_0000;
	private readonly customHeaps = new Set<number>();
	private readonly tlsSlots = new Map<number, number>();
	private nextTlsIndex = 0;
	private readonly iniStore = new Map<string, Map<string, Map<string, string>>>();
	private readonly resources = new Map<number, GuestResourceHandle>();
	private nextResourceHandle = 0x0005_0010;
	private nextSyncHandle = 0x0006_0010;
	private unhandledExceptionFilter = 0;
	private cxxCatchReturnThunk = 0;
	private lastCxxExceptionObj = 0;
	private lastCxxThrowInfo = 0;
	private readonly cxxCatchStack: Array<{
		frameEbp: number;
		savedEsp: number;
		node: number;
		nextState: number;
	}> = [];

	// Windowing, input, timers, dialogs, clipboard
	private readonly windowClasses = new Map<string, GuestWindowClass>();
	private readonly windows = new Map<number, GuestWindow>();
	private readonly windowProps = new Map<number, Map<string, number>>();
	private readonly menus = new Map<number, GuestMenu>();
	private readonly timers = new Map<string, GuestTimer>();
	private readonly messageQueue: Win32QueuedMessage[] = [];
	private readonly keyState = new Uint8Array(256);
	// VK_MENU or VK_F10 while it is the only key pressed since it went down
	private altTapVk = 0;
	private readonly clipboard = new Map<number, number>();
	private clipboardOpen = false;
	private captureHwnd = 0;
	private focusHwnd = 0;
	private activeHwnd = 0;
	private cursorX = 0;
	private cursorY = 0;
	private currentCursor = 0x0001_0001;
	private cursorShowCount = 0;
	private nextHwnd = 0x0001_0010;
	private nextMenu = 0x0002_0010;
	private nextAccel = 0x0008_0010;
	private readonly accelTables = new Map<number, Array<{ fVirt: number; key: number; cmd: number }>>();
	private activeContextMenu: { id: number; hwnd: number; screenX: number; screenY: number; menu: Win32MenuSnapshot } | null = null;
	private nextContextMenuId = 1;
	private activeDialogResult: number | null = null;
	private activeDialogHwnd = 0;
	interactiveMode = false;
	waitingForMessage = false;
	waitingForConsoleInput = false;
	private readonly osfFdTable = new Map<number, number>([
		[0, HANDLE_STDIN],
		[1, HANDLE_STDOUT],
		[2, HANDLE_STDERR],
	]);
	private nextOsfFd = 3;
	inCooperativeThread = false;
	yieldCooperativeThread = false;
	hasSuspendedGuiThread = false;
	callbackDepth = 0;
	activeModalDialog: { hwnd: number; dlgProc: number; argCount: number } | null = null;
	private readonly registeredMessages = new Map<string, number>();
	private nextRegisteredMessage = 0xc000;
	private readonly clipboardFormats = new Map<string, number>();
	private nextClipboardFormat = 0xc000;
	private processDefaultLayout = 0;
	private errorMode = 0;
	private readonly cbtHooks: Array<{ handle: number; proc: number }> = [];
	private nextHookHandle = 0x6000_0010;
	private readonly atomTable = new Map<number, string>();
	private readonly atomByName = new Map<string, number>();
	private nextAtom = 0xc001;
	private wcstokCursor = 0;
	private richEditOleObjAddr = 0;
	private readonly iconUrls = new Map<number, string>();
	private readonly resourceIconUrlCache = new Map<string, string | null>();
	private nextIconHandle = 0x0001_2000;
	private windowTreeBatchDepth = 0;
	private windowTreeDirty = false;
	private readonly findReplaceDialogs = new Map<
		number,
		{
			lpfr: number;
			isWide: boolean;
			ownerHwnd: number;
			isReplace: boolean;
			msgId: number;
			findEditHwnd: number;
			replaceEditHwnd: number;
			matchCaseHwnd: number;
			wholeWordHwnd: number;
		}
	>();

	getIconUrl(hIcon: number): string | undefined {
		return this.iconUrls.get(hIcon >>> 0);
	}

	private allocateIconHandle(url: string): number {
		const hIcon = this.nextIconHandle;
		this.nextIconHandle += 4;
		this.iconUrls.set(hIcon, url);
		return hIcon;
	}
	private readonly systemMenus = new Map<number, number>();
	private readonly fileMappings = new Map<
		number,
		{ fileHandle: number; size: number; sharedAddr?: number }
	>();
	private readonly mappedViewSizes = new Map<number, number>();
	private nextFileMapping = 0x0007_0010;
	private readonly iocpPorts = new Map<number, Array<{ bytes: number; key: number; overlapped: number }>>();
	private nextIocpHandle = 0x0008_0010;
	private readonly findHandles = new Map<
		number,
		{ entries: Array<{ name: string; isDirectory: boolean; size: number; mtimeMs: number }>; index: number }
	>();
	private nextFindHandle = 0x0007_8010;
	private readonly imageLists = new Map<
		number,
		{
			cx: number;
			cy: number;
			bkColor: number;
			icons: number[];
			images: Array<{ hBitmap: number; srcX: number; maskColor: number; hIcon: number }>;
		}
	>();
	private readonly iconBitmaps = new Map<number, number>();
	private readonly iconImages = new Map<
		number,
		{ colorBmp: number; maskBmp: number; hasAlpha: boolean; width: number; height: number }
	>();
	private readonly brushOrgs = new Map<number, { x: number; y: number }>();
	private readonly trackedMouseWindows = new Map<
		number,
		{ flags: number; hoverTime: number; lastMoveTime: number; hoverSent: boolean }
	>();
	private readonly dragAcceptHwnds = new Set<number>();
	private readonly dropHandles = new Map<number, string[]>();
	private nextDropHandle = 0x7100_0010;
	private nextImageList = 0x0009_0010;

	// DirectDraw COM state
	private shMallocObjAddr = 0;

	// MSVCRT state
	private randSeed = 1;
	private fmodeAddr = 0;
	private commodeAddr = 0;
	private errnoAddr = 0;

	// Window Station, Desktop, Session, UserEnv, and WTS state
	readonly windowStations: WindowStationManager;
	private readonly shutdownBlockReasons = new Map<number, string>();
	private readonly wtsNotificationWindows = new Map<number, number>();
	private readonly loadedUserProfiles = new Map<number, { token: number; username: string; hProfile: number }>();
	private nextLogonTokenHandle = 0x000e_0001;

	exited = false;
	exitCode = 0;
	quitPosted = false;
	private exitNotified = false;

	private notifyProcessExit(code: number, reason: 'exit-process' | 'post-quit'): void {
		if (this.exitNotified) return;
		this.exitNotified = true;
		this.callbacks.onExit?.(code | 0, reason);
	}

	private getDefaultTaskbarHeight(): number {
		switch (this.compatProfile) {
			case 'win11':
				return 48;
			case 'win7':
			case 'win81':
			case 'win10':
				return 40;
			case 'winxp':
				return 30;
			default:
				return 28;
		}
	}

	setScreenSize(width: number, height: number): void {
		const w = Math.max(320, Math.round(width));
		const h = Math.max(240, Math.round(height));
		if (w === this.screenWidth && h === this.screenHeight) return;
		this.screenWidth = w;
		this.screenHeight = h;
		// Notify top-level shell windows via WM_DISPLAYCHANGE (0x007E).
		const lParam = (((h & 0xffff) << 16) | (w & 0xffff)) >>> 0;
		for (const win of this.windows.values()) {
			if (win.parentHwnd === 0) {
				this.postMessage({
					hwnd: win.hwnd,
					message: 0x007e,
					wParam: 32,
					lParam,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				});
			}
		}
	}

	constructor(
		kernel: NtKernel,
		mem: GuestMemory,
		imports: HleImportRegistry,
		options: Win32HleOptions = {},
	) {
		this.kernel = kernel;
		this.mem = mem;
		this.imports = imports;
		this.callbacks = options.callbacks ?? {};
		this.moduleLookup = options.moduleLookup;
		this.mainModuleBase = (options.imageBase ?? 0x0040_0000) >>> 0;
		this.compatProfile = options.compatProfile ?? 'winxp';
		this.screenWidth = Math.max(320, Math.round(options.screenWidth ?? 1024));
		this.screenHeight = Math.max(240, Math.round(options.screenHeight ?? 768));
		this.cpuCount = Math.max(
			1,
			Math.min(
				options.cpuCount !== undefined && Number.isFinite(options.cpuCount) ? 32 : 2,
				Math.floor(
					options.cpuCount !== undefined && Number.isFinite(options.cpuCount)
						? options.cpuCount
						: defaultHostCpuCount(),
				),
			),
		);

		this.pid = options.pid ?? 1200;
		this.boundReadArg = (c, i) => this.readArg(c, i);
		this.boundReturnStdcall = (c, r, n) => this.returnStdcall(c, r, n);
		this.boundReturnCdecl = (c, r) => this.returnCdecl(c, r);
		this.gdi = new GdiEngine();
		this.gdi.setCompatProfile(this.compatProfile);
		this.windowStations =
			options.windowStationManager ??
			new WindowStationManager({
				initialDesktop: 'Default',
			});
		const scmEra =
			this.compatProfile === 'win81'
				? 'win8'
				: this.compatProfile === 'winnt4'
					? 'win2k'
					: this.compatProfile === 'winme'
						? 'win98'
						: this.compatProfile;
		this.svchost = new SvchostManager({
			systemRoot:
				this.compatProfile === 'win2k' || this.compatProfile === 'winnt4'
					? 'C:\\WINNT'
					: 'C:\\Windows',
			scmPid: 488,
		});
		if (options.serviceControlManager) {
			this.scm = options.serviceControlManager;
		} else {
			this.scm = new ServiceControlManager({
				era: scmEra,
				scmPid: 488,
				lsassPid: 504,
			});
			this.svchost.attachToScm(this.scm);
			this.scm.bootAutoStartServices();
		}
		this.audio = new Win32AudioEngine(mem, imports, {
			onAudioPlay: this.callbacks.onAudioPlay,
			startTimeMs: this.startTimeMs,
		});
		this.threads = options.threadManager ?? new Win32ThreadManager(mem, {
			pid: this.pid,
			mainTid: this.tid,
		});
		this.net = new Win32NetEngine(options.netTransport);
		this.graphics = new Win32GraphicsEngine(imports, {
			onPresent: (frame) => {
				const dc = this.gdi.getDc(frame.hwnd);
				if (dc && dc.hwnd && !this.windows.has(frame.hwnd)) {
					// SwapBuffers(hdc) called by a GDI app (e.g. doom.exe): mark its window dirty
					// instead of emitting an empty GL buffer under the raw HDC handle.
					this.markDcDirty(frame.hwnd);
					return;
				}
				if (this.callbacks.onFramebufferUpdate) {
					const clamped = new Uint8ClampedArray(
						frame.rgba.buffer,
						frame.rgba.byteOffset,
						frame.rgba.byteLength,
					);
					this.callbacks.onFramebufferUpdate(frame.hwnd, frame.width, frame.height, clamped);
				}
			},
			getWindowSize: (hwnd) => {
				const win = this.windows.get(hwnd);
				return win ? { width: win.width, height: win.height } : null;
			},
		});
		this.ntdllRtl = new NtdllRtlRuntime(this.mem);
		this.libernt = new LiberNtDllPack(this.imports, options.systemProvider, {
			onPresent: (frame) => {
				if (this.callbacks.onFramebufferUpdate) {
					const clamped = new Uint8ClampedArray(
						frame.rgba.buffer,
						frame.rgba.byteOffset,
						frame.rgba.byteLength,
					);
					this.callbacks.onFramebufferUpdate(frame.hwnd, frame.width, frame.height, clamped);
				}
			},
			getWindowSize: (hwnd) => {
				const win = this.windows.get(hwnd);
				return win ? { width: win.width, height: win.height } : null;
			},
		});
		this.libernt.setDrawThemeBackgroundCallback((classList, hdc, partId, stateId, rect, clipRect) => {
			this.syncDibDc(hdc);
			const cls = classList.toLowerCase();
			let ok = false;
			if (cls.includes('toolbar') && partId >= 1 && partId <= 4) {
				ok = this.gdi.drawThemeToolbarButton(hdc, rect, stateId, clipRect);
			} else if (cls.includes('button') && partId === 1) {
				const pushed = stateId === 3 ? 0x0200 : 0; // DFCS_PUSHED
				ok = this.gdi.drawFrameControl(hdc, { ...rect }, 4 /* DFC_BUTTON */, 0x0010 /* DFCS_BUTTONPUSH */ | pushed);
			} else if (cls.includes('start')) {
				const color =
					this.compatProfile === 'winxp'
						? 0x0035_9b3d // XP Luna green
						: this.compatProfile === 'win7'
							? 0x008c_4e1f // Win7 Aero blue
							: this.compatProfile === 'win81' || this.compatProfile === 'win10' || this.compatProfile === 'win11'
								? 0x0024_2424 // Dark modern start
								: this.gdi.getSysColor(15);
				const br = this.gdi.createSolidBrush(color);
				ok = this.gdi.fillRect(hdc, rect.left, rect.top, rect.right, rect.bottom, br);
				this.gdi.deleteObject(br);
			} else if (cls.includes('taskbar') || cls.includes('traynotify') || cls.includes('taskband') || cls.includes('clock')) {
				const color =
					this.compatProfile === 'winxp'
						? 0x00db_5e24 // XP Luna blue
						: this.compatProfile === 'win7'
							? 0x007e_461b // Win7 Aero glass blue
							: this.compatProfile === 'win81' || this.compatProfile === 'win10'
								? 0x001a_1a1a // Win8.1/10 dark taskbar
								: this.compatProfile === 'win11'
									? 0x0020_2020 // Win11 dark mica
									: this.gdi.getSysColor(15);
				const br = this.gdi.createSolidBrush(color);
				ok = this.gdi.fillRect(hdc, rect.left, rect.top, rect.right, rect.bottom, br);
				this.gdi.deleteObject(br);
			}
			if (ok) this.markDcDirty(hdc);
		});
		this.libernt.setInvokeStdcallCallback((fnAddr, args) => {
			if (this.callbacks.onInvokeStdcall) {
				return this.callbacks.onInvokeStdcall(fnAddr, args);
			}
			return Promise.resolve(0);
		});
		this.libernt.setInprocServerActivator(
			new InprocServerActivator({
				mem: this.mem,
				queryString: (path, name) => {
					const v = this.kernel.registry.queryValue(path, name);
					return v && typeof v.data === 'string' ? v.data : null;
				},
				expandEnv: (text) => text.replace(/%([^%]+)%/g, (whole, name: string) => this.env.get(name.toUpperCase()) ?? this.env.get(name) ?? whole),
				loadLibrary: (path) => this.loadLibraryHandle(path.toLowerCase()),
				realProcAddress: (hModule, name) => this.moduleLookup?.getProcAddress?.(hModule, name) ?? 0,
				invokeStdcall: (fnAddr, args) => (this.callbacks.onInvokeStdcall ? this.callbacks.onInvokeStdcall(fnAddr, args) : Promise.resolve(0)),
				// once per CLSID (results are cached), so the console shows which servers an app pulls in
				onActivate: (clsid, server, hr) => console.info(`[com-inproc] ${clsid} ${server || '(not registered)'} hr=0x${(hr >>> 0).toString(16)}`),
			}),
		);
		this.pipes = new Win32PipeManager({
			onConsoleRead: (maxBytes) => {
				const avail = Math.max(0, this.stdinBuffer.length - this.stdinPos);
				const take = Math.min(avail, maxBytes);
				if (take <= 0) return new Uint8Array(0);
				const chunk = this.stdinBuffer.slice(this.stdinPos, this.stdinPos + take);
				this.stdinPos += take;
				return chunk;
			},
			onConsoleWrite: (data) => {
				this.writeStdout(this.dec.decode(data));
			},
		});
		this.conhost = new Win32Conhost(80, 25, 300, {
			onUpdate: (snap) => this.callbacks.onConsoleUpdate?.(snap),
			onTitleChange: (title) => this.callbacks.onConsoleTitleChange?.(title),
		});

		const cmdLine = options.commandLine ?? 'C:\\app.exe';
		this.commandLineStr = cmdLine;
		this.mainModulePath = cmdLine.split(/\s+/)[0]?.replace(/^"|"$/g, '') || 'C:\\app.exe';
		this.cmdLineAAddr = mem.allocStaticStringA(cmdLine);
		this.cmdLineWAddr = mem.allocStaticStringW(cmdLine);

		// Default Windows environment
		this.env.set('OS', 'Windows_NT');
		this.env.set('SYSTEMROOT', 'C:\\Windows');
		this.env.set('WINDIR', 'C:\\Windows');
		this.env.set('COMSPEC', 'C:\\Windows\\System32\\cmd.exe');
		this.env.set('TEMP', 'C:\\Users\\user\\Temp');
		this.env.set('TMP', 'C:\\Users\\user\\Temp');
		this.env.set('USERNAME', 'user');
		this.env.set('COMPUTERNAME', 'VIBEOS');
		if (options.env) {
			for (const [k, v] of Object.entries(options.env)) {
				this.env.set(k.toUpperCase(), v);
			}
		}

		const userName = this.env.get('USERNAME') ?? 'user';
		const computerName = this.env.get('COMPUTERNAME') ?? 'VIBEOS';
		this.modernDlls = new ModernWin32DllPack({
			imports: this.imports,
			userName,
			computerName,
			hardwareConcurrency: this.cpuCount,
			setLastError: (err) => this.mem.setLastError(err),
			getCurrentProcessId: () => this.pid,
			getCurrentThreadId: () => this.threads.getCurrentTid(),
		});
		this.securityDlls = new WinSecurityDllPack({
			userName,
			computerName,
			setLastError: (err) => this.mem.setLastError(err),
		});
		this.webview2 = new WebView2Engine(this.imports, {
			hostAdapter: options.webView2HostAdapter,
			getWindowBounds: (hwnd) => {
				const win = this.windows.get(hwnd >>> 0);
				return win ? { left: 0, top: 0, right: win.width, bottom: win.height } : null;
			},
		});

		this.msvcrt = new MsvcrtStdio({
			kernel,
			mem,
			env: this.env,
			getCwdPosix: () => this.kernel.objectManager.windowsToPosix(this.currentDir),
			getMainModulePath: () => this.mainModulePath,
			getCommandLine: () => this.env.get('VIBEOS_CMDLINE') ?? this.commandLineStr,
			onStdout: (text) => this.writeStdout(text),
			onStderr: (text) => this.writeStderr(text),
			onExit: (code) => {
				this.exitCode = code;
				this.exited = true;
				this.notifyProcessExit(code, 'exit-process');
			},
		});

		this.crt = new UnifiedWindowsCrt({
			mem,
			env: this.env,
			onStderr: (text) => this.writeStderr(text),
			onExit: (code) => {
				this.exitCode = code;
				this.exited = true;
				this.notifyProcessExit(code, 'exit-process');
			},
		});

		if (options.stdin !== undefined) {
			this.stdinBuffer = typeof options.stdin === 'string' ? this.enc.encode(options.stdin) : options.stdin;
		}

		// Pre-register built-in standard Win32 control classes
		const whiteBgControls = new Set(['edit', 'listbox', 'combobox', 'syslistview32', 'systreeview32']);
		for (const cls of STANDARD_WIN32_CONTROL_CLASSES) {
			this.windowClasses.set(cls, {
				className: cls.toUpperCase(),
				wndProc: 0,
				style: 0,
				hBrush: whiteBgControls.has(cls) ? ((0x8000_0000 | WHITE_BRUSH) >>> 0) : this.gdi.getSysColorBrush(15),
				hIcon: 0,
				hCursor: 0x0001_0001,
				menuName: 0,
				cbClsExtra: 0,
				cbWndExtra: 0,
				isStandardControl: true,
			});
		}
	}

	setModuleLookup(lookup: Win32ModuleLookup | undefined): void {
		this.moduleLookup = lookup;
	}

	setImageBase(base: number): void {
		this.mainModuleBase = base >>> 0;
	}

	get stdout(): string {
		return this.stdoutParts.join('');
	}

	get stderr(): string {
		return this.stderrParts.join('');
	}

	getWindow(hwnd: number): GuestWindow | undefined {
		return this.windows.get(hwnd >>> 0);
	}

	getAllWindows(): GuestWindow[] {
		return [...this.windows.values()];
	}

	postMessage(msg: Win32QueuedMessage): void {
		const targetWin = this.windows.get(msg.hwnd);
		if (msg.message === WM_COMMAND && this.handleShellMenuCommand(msg.wParam & 0xffff)) {
			return;
		}
		if (targetWin && msg.message === WM_RBUTTONUP) {
			const cls = targetWin.className.toLowerCase();
			const parentWin = targetWin.parentHwnd !== 0 ? this.windows.get(targetWin.parentHwnd) : undefined;
			const parentCls = parentWin?.className.toLowerCase() ?? '';
			const isDesktop =
				cls === 'progman' ||
				cls === 'shelldll_defview' ||
				(cls === 'syslistview32' && (parentCls === 'shelldll_defview' || parentCls === 'progman'));
			const isTaskbar =
				cls === 'shell_traywnd' ||
				cls === 'traynotifywnd' ||
				cls === 'trayclockwclass' ||
				cls === 'mstaskswwclass' ||
				cls === 'mstasklistwclass' ||
				parentCls === 'shell_traywnd';
			if (isDesktop || isTaskbar) {
				const screenPt = this.clientToScreenPoint(targetWin, msg.ptX, msg.ptY);
				this.openShellContextMenu(isDesktop ? 'desktop' : 'taskbar', targetWin.hwnd, screenPt.x, screenPt.y);
			}
		}
		if (targetWin && (msg.message === WM_LBUTTONUP || (msg.message === WM_COMMAND && ((msg.wParam >>> 16) & 0xffff) === 0))) {
			const cls = targetWin.className.toLowerCase();
			const parentWin = targetWin.parentHwnd !== 0 ? this.windows.get(targetWin.parentHwnd) : undefined;
			const parentCls = parentWin?.className.toLowerCase() ?? '';
			const isStartBtn =
				cls === 'start' ||
				(cls === 'button' && parentCls === 'shell_traywnd' && targetWin.x < 120);
			if (isStartBtn) {
				const trayH = this.getDefaultTaskbarHeight();
				this.openShellContextMenu('start', targetWin.hwnd, 2, Math.max(8, this.screenHeight - trayH - 180));
				return;
			}
		}
		if (
			targetWin &&
			targetWin.wndProc === 0 &&
			targetWin.className === 'ShellAboutDialog' &&
			(msg.message === WM_CLOSE ||
				(msg.message === WM_COMMAND && ((msg.wParam & 0xffff) === 1 || (msg.wParam & 0xffff) === 2)) ||
				(msg.message === WM_KEYDOWN && ((msg.wParam & 0xff) === 0x0d || (msg.wParam & 0xff) === 0x1b)))
		) {
			this.destroyWindowTree(msg.hwnd);
			return;
		}
		if (
			msg.message === WM_KEYDOWN ||
			msg.message === WM_KEYUP ||
			msg.message === 0x0104 /* WM_SYSKEYDOWN */ ||
			msg.message === 0x0105 /* WM_SYSKEYUP */
		) {
			const vk = msg.wParam & 0xff;
			const state = msg.message === WM_KEYDOWN || msg.message === 0x0104 ? 0x81 : 0x00;
			// a lone Alt (or F10) press and release enters the menu bar; any key in between cancels it
			if (state !== 0) this.altTapVk = vk === 0x12 || vk === 0x79 ? vk : 0;
			this.keyState[vk] = state;
			// Mirror generic modifier VKs to left/right variants for games polling VK_LCONTROL/VK_LSHIFT/VK_LMENU.
			if (vk === 0x10) {
				this.keyState[0xa0] = state;
				this.keyState[0xa1] = state;
			} else if (vk === 0x11) {
				this.keyState[0xa2] = state;
				this.keyState[0xa3] = state;
			} else if (vk === 0x12) {
				this.keyState[0xa4] = state;
				this.keyState[0xa5] = state;
			}
		} else if (
			msg.message === WM_MOUSEMOVE ||
			msg.message === WM_LBUTTONDOWN ||
			msg.message === WM_LBUTTONUP ||
			msg.message === WM_RBUTTONDOWN ||
			msg.message === WM_RBUTTONUP ||
			msg.message === WM_MBUTTONDOWN ||
			msg.message === WM_MBUTTONUP ||
			msg.message === 0x0203 /* WM_LBUTTONDBLCLK */ ||
			msg.message === 0x0206 /* WM_RBUTTONDBLCLK */ ||
			msg.message === 0x0209 /* WM_MBUTTONDBLCLK */
		) {
			const clientX = (msg.lParam << 16) >> 16;
			const clientY = msg.lParam >> 16;
			let screenX = msg.ptX;
			let screenY = msg.ptY;
			if (targetWin) {
				const origin = this.getClientScreenOrigin(targetWin);
				screenX = origin.x + clientX;
				screenY = origin.y + clientY;
			}
			this.cursorX = screenX;
			this.cursorY = screenY;
			msg.ptX = screenX;
			msg.ptY = screenY;

			if (this.captureHwnd !== 0) {
				const capWin = this.windows.get(this.captureHwnd);
				if (capWin) {
					const capOrigin = this.getClientScreenOrigin(capWin);
					const capLocalX = screenX - capOrigin.x;
					const capLocalY = screenY - capOrigin.y;
					msg = {
						...msg,
						hwnd: this.captureHwnd,
						lParam: (((capLocalY & 0xffff) << 16) | (capLocalX & 0xffff)) >>> 0,
						ptX: screenX,
						ptY: screenY,
					};
				} else {
					this.captureHwnd = 0;
				}
			}

			if (msg.message === WM_LBUTTONDOWN) this.keyState[0x01] = 0x81;
			if (msg.message === WM_LBUTTONUP) this.keyState[0x01] = 0x00;
			if (msg.message === WM_RBUTTONDOWN) this.keyState[0x02] = 0x81;
			if (msg.message === WM_RBUTTONUP) this.keyState[0x02] = 0x00;
			if (msg.message === WM_MBUTTONDOWN) this.keyState[0x04] = 0x81;
			if (msg.message === WM_MBUTTONUP) this.keyState[0x04] = 0x00;

			if (msg.message === WM_MOUSEMOVE && this.trackedMouseWindows.size > 0) {
				const now = Date.now();
				const effWin = this.windows.get(msg.hwnd);
				const effX = (msg.lParam << 16) >> 16;
				const effY = msg.lParam >> 16;
				for (const [trackedHwnd, entry] of [...this.trackedMouseWindows.entries()]) {
					const isLeft =
						trackedHwnd !== msg.hwnd ||
						(effWin !== undefined && (effX < 0 || effY < 0 || effX >= effWin.width || effY >= effWin.height));
					if (isLeft && (entry.flags & 0x02 /* TME_LEAVE */) !== 0) {
						this.messageQueue.push({
							hwnd: trackedHwnd,
							message: 0x02a3, // WM_MOUSELEAVE
							wParam: 0,
							lParam: 0,
							time: (now - this.startTimeMs) >>> 0,
							ptX: screenX,
							ptY: screenY,
						});
						entry.flags &= ~0x02;
						if (entry.flags === 0) this.trackedMouseWindows.delete(trackedHwnd);
					} else if (trackedHwnd === msg.hwnd) {
						entry.lastMoveTime = now;
						entry.hoverSent = false;
					}
				}
			}
		}
		this.waitingForMessage = false;
		this.messageQueue.push(msg);
	}

	async pumpModalDialogMessages(): Promise<boolean> {
		const modal = this.activeModalDialog;
		if (!modal) return false;
		this.pumpExpiredTimers();
		while (this.messageQueue.length > 0 && this.activeDialogResult === null) {
			const msg = this.messageQueue.shift()!;
			if (msg.message === WM_QUIT) {
				this.activeDialogResult = msg.wParam;
				break;
			}
			const targetWin = this.windows.get(msg.hwnd) ?? this.windows.get(modal.hwnd);
			if (msg.message === WM_CLOSE && (!targetWin || targetWin.hwnd === modal.hwnd)) {
				if (modal.dlgProc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(modal.dlgProc, modal.hwnd, WM_CLOSE, 0, 0);
				}
				if (this.activeDialogResult === null) {
					this.activeDialogResult = 2; // IDCANCEL
				}
				break;
			}
			if (modal.dlgProc === 0 && msg.message === WM_COMMAND) {
				const cmdId = msg.wParam & 0xffff;
				if (cmdId === 1 || cmdId === 2) {
					this.activeDialogResult = cmdId;
					break;
				}
			}
			const proc = targetWin && targetWin.wndProc !== 0 ? targetWin.wndProc : modal.dlgProc;
			const targetHwnd = targetWin ? targetWin.hwnd : modal.hwnd;
			if (proc !== 0 && this.callbacks.onInvokeWndProc) {
				await this.callbacks.onInvokeWndProc(proc, targetHwnd, msg.message, msg.wParam, msg.lParam);
			}
		}
		// Synthesize WM_PAINT for visible dirty windows (including the owner window and its
		// child controls behind the modal dialog, such as osk.exe's 117 keys) just like the
		// real Win32 modal dialog message loop.
		if (this.activeDialogResult === null && this.callbacks.onInvokeWndProc) {
			await this.queryPendingControlColors();
			let painted = 0;
			for (const w of this.windows.values()) {
				if (this.activeDialogResult !== null || painted >= 128) break;
				if (w.visible && w.needsPaint && w.wndProc !== 0) {
					w.needsPaint = false;
					painted++;
					await this.callbacks.onInvokeWndProc(w.wndProc, w.hwnd, WM_PAINT, 0, 0);
				}
			}
		}
		if (this.activeDialogResult !== null) {
			this.deleteWindowAndChildren(modal.hwnd);
			this.activeModalDialog = null;
			this.activeDialogHwnd = 0;
			this.emitWindowTree();
			return true;
		}
		return false;
	}

	async selectTabControlItem(tabHwnd: number, index: number): Promise<void> {
		const tabWin = this.windows.get(tabHwnd);
		if (!tabWin || !tabWin.tabs) return;
		if (index < 0 || index >= tabWin.tabs.items.length) return;
		const parent = this.windows.get(tabWin.parentHwnd);
		const parentDlgProc = parent ? (parent.extraBytes.get(4) ?? 0) : 0;
		const proc = parent ? (parentDlgProc || parent.wndProc) : 0;
		if (parent && proc !== 0 && this.callbacks.onInvokeWndProc) {
			// Allocate NMHDR { hwndFrom, idFrom, code }
			const nmhdr = this.mem.heapAlloc(12, true);
			this.mem.writeU32(nmhdr + 0, tabWin.hwnd);
			this.mem.writeU32(nmhdr + 4, tabWin.controlId);
			// 1. Send TCN_SELCHANGING (-552 = 0xFFFFFDD8) before changing selectedIndex
			// so apps like dxdiag.exe can hide the currently active tab page cleanly.
			this.mem.writeU32(nmhdr + 8, 0xffff_fdd8); // TCN_SELCHANGING
			const veto = await this.callbacks.onInvokeWndProc(proc, parent.hwnd, 0x004e /* WM_NOTIFY */, tabWin.controlId, nmhdr);
			if (veto !== 0 && !parentDlgProc) {
				this.mem.heapFree(nmhdr);
				return;
			}
			// 2. Update selected tab index and send TCN_SELCHANGE (-551 = 0xFFFFFDD9)
			tabWin.tabs.selectedIndex = index;
			this.mem.writeU32(nmhdr + 8, 0xffff_fdd9); // TCN_SELCHANGE
			await this.callbacks.onInvokeWndProc(proc, parent.hwnd, 0x004e /* WM_NOTIFY */, tabWin.controlId, nmhdr);
			this.mem.heapFree(nmhdr);
		} else {
			tabWin.tabs.selectedIndex = index;
		}
		this.emitWindowTree();
	}

	async handleMenuOpen(hwnd: number, hmenu: number, subMenu: number, index: number): Promise<void> {
		const win = this.windows.get(hwnd);
		if (win && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
			await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, 0x0116 /* WM_INITMENU */, hmenu >>> 0, 0);
			if (subMenu !== 0) {
				await this.callbacks.onInvokeWndProc(
					win.wndProc,
					win.hwnd,
					0x0117 /* WM_INITMENUPOPUP */,
					subMenu >>> 0,
					index & 0xffff,
				);
			}
		}
		this.emitWindowTree();
	}

	async handleListViewAction(
		lvHwnd: number,
		action: 'click' | 'dblclick' | 'rclick',
		rowIndex: number,
	): Promise<void> {
		const lvWin = this.windows.get(lvHwnd);
		if (!lvWin || !lvWin.listView) return;
		const lv = lvWin.listView;
		if (rowIndex < 0 || rowIndex >= lv.rows.length) return;
		if (!lvWin.listViewRowStates) lvWin.listViewRowStates = new Array<number>(lv.rows.length).fill(0);
		if (!lvWin.listViewRowParams) lvWin.listViewRowParams = new Array<number>(lv.rows.length).fill(0);
		while (lvWin.listViewRowStates.length < lv.rows.length) lvWin.listViewRowStates.push(0);
		while (lvWin.listViewRowParams.length < lv.rows.length) lvWin.listViewRowParams.push(0);

		const prevIndex = lv.selectedIndex;
		const oldState = lvWin.listViewRowStates[rowIndex] ?? 0;
		for (let i = 0; i < lvWin.listViewRowStates.length; i++) {
			lvWin.listViewRowStates[i] &= ~0x0003; // clear LVIS_FOCUSED | LVIS_SELECTED
		}
		lvWin.listViewRowStates[rowIndex] |= 0x0003;
		lv.selectedIndex = rowIndex;

		const parent = this.windows.get(lvWin.parentHwnd);
		if (parent && parent.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
			if (prevIndex !== rowIndex) {
				// NMLISTVIEW (44 bytes): NMHDR(12) + iItem(4) + iSubItem(4) + uNewState(4) + uOldState(4) + uChanged(4) + ptAction(8) + lParam(4)
				const nmlv = this.mem.heapAlloc(44, true);
				if (nmlv !== 0) {
					this.mem.writeU32(nmlv + 0, lvWin.hwnd);
					this.mem.writeU32(nmlv + 4, lvWin.controlId);
					this.mem.writeU32(nmlv + 8, 0xffff_ff9b); // LVN_ITEMCHANGED (-101)
					this.mem.writeU32(nmlv + 12, rowIndex >>> 0);
					this.mem.writeU32(nmlv + 16, 0);
					this.mem.writeU32(nmlv + 20, 0x0003); // LVIS_FOCUSED | LVIS_SELECTED
					this.mem.writeU32(nmlv + 24, oldState >>> 0);
					this.mem.writeU32(nmlv + 28, 0x0008); // LVIF_STATE
					this.mem.writeU32(nmlv + 40, (lvWin.listViewRowParams[rowIndex] ?? 0) >>> 0);
					await this.callbacks.onInvokeWndProc(parent.wndProc, parent.hwnd, 0x004e /* WM_NOTIFY */, lvWin.controlId, nmlv);
					this.mem.heapFree(nmlv);
				}
			}
			// NMITEMACTIVATE (48 bytes): NMHDR(12) + iItem(4) + iSubItem(4) + uNewState(4) + uOldState(4) + uChanged(4) + ptAction(8) + lParam(4) + uKeyFlags(4)
			const sendNmItemActivate = async (code: number) => {
				const nmia = this.mem.heapAlloc(48, true);
				if (nmia === 0) return;
				this.mem.writeU32(nmia + 0, lvWin.hwnd);
				this.mem.writeU32(nmia + 4, lvWin.controlId);
				this.mem.writeU32(nmia + 8, code >>> 0);
				this.mem.writeU32(nmia + 12, rowIndex >>> 0);
				this.mem.writeU32(nmia + 16, 0);
				this.mem.writeU32(nmia + 20, 0x0003);
				this.mem.writeU32(nmia + 24, oldState >>> 0);
				this.mem.writeU32(nmia + 40, (lvWin.listViewRowParams![rowIndex] ?? 0) >>> 0);
				await this.callbacks.onInvokeWndProc!(parent.wndProc, parent.hwnd, 0x004e /* WM_NOTIFY */, lvWin.controlId, nmia);
				this.mem.heapFree(nmia);
			};
			const code = action === 'dblclick' ? 0xffff_fffd /* NM_DBLCLK */ : action === 'rclick' ? 0xffff_fffb /* NM_RCLICK */ : 0xffff_fffe /* NM_CLICK */;
			await sendNmItemActivate(code);
			if (action === 'dblclick') {
				// ComCtl32 also sends LVN_ITEMACTIVATE (-114) on double-click activation.
				await sendNmItemActivate(0xffff_ff8e /* LVN_ITEMACTIVATE (-114) */);
			}
		}
		this.emitWindowTree();
	}

	async handleTreeViewAction(
		tvHwnd: number,
		action: 'select' | 'toggle' | 'dblclick' | 'rclick',
		hItem: number,
	): Promise<void> {
		const tvWin = this.windows.get(tvHwnd);
		if (!tvWin || !tvWin.treeView) return;
		const tv = tvWin.treeView;
		const node = tv.nodes.find((n) => n.hItem === (hItem >>> 0));
		if (!node) return;
		const parent = this.windows.get(tvWin.parentHwnd);

		const writeTvItem = (addr: number, item: Win32TreeNodeSnapshot | undefined, selected: boolean) => {
			if (!item) return;
			const st = (selected ? 0x0002 : 0) | (item.expanded ? 0x0020 : 0);
			this.mem.writeU32(addr + 0, 0x001c); // TVIF_HANDLE | TVIF_STATE | TVIF_PARAM
			this.mem.writeU32(addr + 4, item.hItem >>> 0);
			this.mem.writeU32(addr + 8, st >>> 0);
			this.mem.writeU32(addr + 12, 0x0022);
			this.mem.writeU32(addr + 32, item.hasChildren ? 1 : 0);
			this.mem.writeU32(addr + 36, item.lParam >>> 0);
		};

		const sendTvNotify = async (code: number, tvAction: number, oldNode: Win32TreeNodeSnapshot | undefined, newNode: Win32TreeNodeSnapshot | undefined): Promise<number> => {
			if (!parent || parent.wndProc === 0 || !this.callbacks.onInvokeWndProc) return 0;
			// NMTREEVIEW (104 bytes): NMHDR(12) + action(4) + itemOld(40) + itemNew(40) + ptDrag(8)
			const nmtv = this.mem.heapAlloc(104, true);
			if (nmtv === 0) return 0;
			this.mem.writeU32(nmtv + 0, tvWin.hwnd);
			this.mem.writeU32(nmtv + 4, tvWin.controlId);
			this.mem.writeU32(nmtv + 8, code >>> 0);
			this.mem.writeU32(nmtv + 12, tvAction >>> 0);
			writeTvItem(nmtv + 16, oldNode, oldNode?.hItem === tv.selectedHItem);
			writeTvItem(nmtv + 56, newNode, newNode?.hItem === tv.selectedHItem);
			const res = await this.callbacks.onInvokeWndProc(parent.wndProc, parent.hwnd, 0x004e /* WM_NOTIFY */, tvWin.controlId, nmtv);
			this.mem.heapFree(nmtv);
			return res;
		};

		const toggleNodeExpand = async () => {
			const tvAction = node.expanded ? 1 /* TVE_COLLAPSE */ : 2 /* TVE_EXPAND */;
			const cancelW = await sendTvNotify(0xffff_fe3a /* TVN_ITEMEXPANDINGW (-454) */, tvAction, undefined, node);
			const cancelA = cancelW === 0 ? await sendTvNotify(0xffff_fe6b /* TVN_ITEMEXPANDINGA (-405) */, tvAction, undefined, node) : cancelW;
			if (cancelA === 0) {
				node.expanded = !node.expanded;
				await sendTvNotify(0xffff_fe39 /* TVN_ITEMEXPANDEDW (-455) */, tvAction, undefined, node);
				await sendTvNotify(0xffff_fe6a /* TVN_ITEMEXPANDEDA (-406) */, tvAction, undefined, node);
			}
		};

		const selectNode = async () => {
			const oldNode = tv.nodes.find((n) => n.hItem === tv.selectedHItem);
			if (tv.selectedHItem !== node.hItem) {
				const cancelW = await sendTvNotify(0xffff_fe3e /* TVN_SELCHANGINGW (-450) */, 1 /* TVC_BYMOUSE */, oldNode, node);
				const cancelA = cancelW === 0 ? await sendTvNotify(0xffff_fe6f /* TVN_SELCHANGINGA (-401) */, 1, oldNode, node) : cancelW;
				if (cancelA === 0) {
					tv.selectedHItem = node.hItem;
					await sendTvNotify(0xffff_fe3d /* TVN_SELCHANGEDW (-451) */, 1, oldNode, node);
					await sendTvNotify(0xffff_fe6e /* TVN_SELCHANGEDA (-402) */, 1, oldNode, node);
				}
			}
		};

		if (action === 'toggle') {
			await toggleNodeExpand();
		} else if (action === 'select') {
			await selectNode();
			if (parent && parent.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
				const nmhdr = this.mem.heapAlloc(12, true);
				if (nmhdr !== 0) {
					this.mem.writeU32(nmhdr + 0, tvWin.hwnd);
					this.mem.writeU32(nmhdr + 4, tvWin.controlId);
					this.mem.writeU32(nmhdr + 8, 0xffff_fffe); // NM_CLICK
					await this.callbacks.onInvokeWndProc(parent.wndProc, parent.hwnd, 0x004e /* WM_NOTIFY */, tvWin.controlId, nmhdr);
					this.mem.heapFree(nmhdr);
				}
			}
		} else if (action === 'dblclick') {
			await selectNode();
			let dblRes = 0;
			if (parent && parent.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
				const nmhdr = this.mem.heapAlloc(12, true);
				if (nmhdr !== 0) {
					this.mem.writeU32(nmhdr + 0, tvWin.hwnd);
					this.mem.writeU32(nmhdr + 4, tvWin.controlId);
					this.mem.writeU32(nmhdr + 8, 0xffff_fffd /* NM_DBLCLK */);
					dblRes = await this.callbacks.onInvokeWndProc(parent.wndProc, parent.hwnd, 0x004e /* WM_NOTIFY */, tvWin.controlId, nmhdr);
					this.mem.heapFree(nmhdr);
				}
			}
			// Default SysTreeView32 double-click toggles expand/collapse unless NM_DBLCLK returned non-zero.
			const hasKids = node.hasChildren || tv.nodes.some((n) => n.parentHItem === node.hItem);
			if (dblRes === 0 && hasKids) {
				await toggleNodeExpand();
			}
		} else if (action === 'rclick') {
			if (parent && parent.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
				const nmhdr = this.mem.heapAlloc(12, true);
				if (nmhdr !== 0) {
					this.mem.writeU32(nmhdr + 0, tvWin.hwnd);
					this.mem.writeU32(nmhdr + 4, tvWin.controlId);
					this.mem.writeU32(nmhdr + 8, 0xffff_fffb /* NM_RCLICK */);
					await this.callbacks.onInvokeWndProc(parent.wndProc, parent.hwnd, 0x004e /* WM_NOTIFY */, tvWin.controlId, nmhdr);
					this.mem.heapFree(nmhdr);
				}
			}
		}
		this.emitWindowTree();
	}

	private ensureScrollInfo(win: GuestWindow): Win32ScrollInfo {
		if (!win.scrollInfo) {
			win.scrollInfo = {
				horz: {
					min: 0,
					max: 100,
					page: 0,
					pos: 0,
					trackPos: 0,
					visible: (win.style & 0x0010_0000 /* WS_HSCROLL */) !== 0,
					enabled: true,
				},
				vert: {
					min: 0,
					max: 100,
					page: 0,
					pos: 0,
					trackPos: 0,
					visible: (win.style & 0x0020_0000 /* WS_VSCROLL */) !== 0,
					enabled: true,
				},
				ctl: {
					min: 0,
					max: 100,
					page: 0,
					pos: 0,
					trackPos: 0,
					visible: true,
					enabled: true,
				},
			};
		}
		return win.scrollInfo;
	}

	private getScrollBarState(win: GuestWindow, nBar: number): Win32ScrollBarState {
		const si = this.ensureScrollInfo(win);
		if (nBar === 0 /* SB_HORZ */) return si.horz;
		if (nBar === 1 /* SB_VERT */) return si.vert;
		return si.ctl;
	}

	private clampScrollPos(sb: Win32ScrollBarState, pos: number): number {
		const maxThumb = sb.page > 0 ? Math.max(sb.min, sb.max - sb.page + 1) : sb.max;
		return Math.max(sb.min, Math.min(maxThumb, pos | 0));
	}

	private scrollSurfaceRect(
		win: GuestWindow,
		dx: number,
		dy: number,
		rcScroll?: { left: number; top: number; right: number; bottom: number },
		rcClip?: { left: number; top: number; right: number; bottom: number },
	): { left: number; top: number; right: number; bottom: number } {
		const w = win.surface.width;
		const h = win.surface.height;
		const sr = rcScroll ?? { left: 0, top: 0, right: w, bottom: h };
		const cr = rcClip ?? { left: 0, top: 0, right: w, bottom: h };
		const left = Math.max(0, sr.left, cr.left);
		const top = Math.max(0, sr.top, cr.top);
		const right = Math.min(w, sr.right, cr.right);
		const bottom = Math.min(h, sr.bottom, cr.bottom);
		if (left >= right || top >= bottom || (dx === 0 && dy === 0)) {
			return { left: 0, top: 0, right: 0, bottom: 0 };
		}
		const pixels = win.surface.rgba;
		const copy = new Uint8ClampedArray(pixels);
		for (let y = top; y < bottom; y++) {
			const srcY = y - dy;
			for (let x = left; x < right; x++) {
				const srcX = x - dx;
				const dstOff = (y * w + x) * 4;
				if (srcX >= left && srcX < right && srcY >= top && srcY < bottom) {
					const srcOff = (srcY * w + srcX) * 4;
					pixels[dstOff] = copy[srcOff];
					pixels[dstOff + 1] = copy[srcOff + 1];
					pixels[dstOff + 2] = copy[srcOff + 2];
					pixels[dstOff + 3] = copy[srcOff + 3];
				}
			}
		}
		win.surface.dirty = true;
		win.dirty = true;
		win.needsPaint = true;
		this.emitFramebuffer(win);
		return { left, top, right, bottom };
	}

	handleScrollBarAction(
		hwnd: number,
		isVertical: boolean,
		scrollCode: number,
		pos: number,
		isControl: boolean,
	): void {
		const win = this.windows.get(hwnd);
		if (!win) return;
		const sb = this.getScrollBarState(win, isControl ? 2 : isVertical ? 1 : 0);
		// Only the thumb codes carry a position (HIWORD, and SIF_TRACKPOS while dragging).
		// The scrollbar never moves its own position: the owner answers with SetScrollPos
		// or SetScrollInfo, and a thumb the owner ignores snaps back on release.
		const isThumbCode = scrollCode === 4 /* SB_THUMBPOSITION */ || scrollCode === 5 /* SB_THUMBTRACK */;
		if (isThumbCode) {
			sb.trackPos = this.clampScrollPos(sb, pos);
		}
		const targetHwnd = isControl && win.parentHwnd !== 0 ? win.parentHwnd : hwnd;
		const msgId = isVertical ? 0x0115 /* WM_VSCROLL */ : 0x0114 /* WM_HSCROLL */;
		const wParam = ((isThumbCode ? (sb.trackPos & 0xffff) << 16 : 0) | (scrollCode & 0xffff)) >>> 0;
		const lParam = isControl ? hwnd >>> 0 : 0;
		this.postMessage({
			hwnd: targetHwnd,
			message: msgId,
			wParam,
			lParam,
			time: (Date.now() - this.startTimeMs) >>> 0,
			ptX: this.cursorX,
			ptY: this.cursorY,
		});
		this.emitWindowTree();
	}

	handleUpDownStep(hwnd: number, delta: number): void {
		const win = this.windows.get(hwnd);
		if (!win) return;
		if (!win.updown) win.updown = { min: 0, max: 100, pos: 0, buddyHwnd: 0 };
		const lo = Math.min(win.updown.min, win.updown.max);
		const hi = Math.max(win.updown.min, win.updown.max);
		const next = Math.max(lo, Math.min(hi, win.updown.pos + (delta | 0)));
		win.updown.pos = next;
		if (win.updown.buddyHwnd !== 0) {
			const buddy = this.windows.get(win.updown.buddyHwnd);
			if (buddy) {
				buddy.text = String(next);
				buddy.editTextVersion = (buddy.editTextVersion ?? 0) + 1;
			}
		}
		if (win.parentHwnd !== 0) {
			const wParam = (((next & 0xffff) << 16) | 4 /* SB_THUMBPOSITION */) >>> 0;
			this.postMessage({
				hwnd: win.parentHwnd,
				message: 0x0115, // WM_VSCROLL
				wParam,
				lParam: win.hwnd >>> 0,
				time: (Date.now() - this.startTimeMs) >>> 0,
				ptX: this.cursorX,
				ptY: this.cursorY,
			});
		}
		this.emitWindowTree();
	}

	createDropHandle(files: string[]): number {
		const hDrop = this.nextDropHandle;
		this.nextDropHandle += 4;
		this.dropHandles.set(hDrop, [...files]);
		return hDrop;
	}

	private decodeIconResourceData(
		data: Uint8Array,
	): { colorBmp: number; maskBmp: number; hasAlpha: boolean; width: number; height: number } | null {
		if (data.byteLength < 12) return null;
		const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
		const biSize = view.getUint32(0, true);
		if (biSize < 12 || biSize > data.byteLength) return null;

		const isCore = biSize === 12;
		const rawHeight = isCore ? view.getUint16(6, true) : view.getInt32(8, true);
		const bitCount = isCore ? view.getUint16(10, true) : view.getUint16(14, true);
		const compression = isCore ? 0 : view.getUint32(16, true);
		const clrUsed = isCore || biSize < 36 ? 0 : view.getUint32(32, true);

		const decoded = decodeDibToRgba(data, true);
		if (!decoded) return null;
		const { width, height, rgba } = decoded;
		const topDown = rawHeight < 0;

		let hasAlpha = false;
		if (bitCount === 32) {
			for (let i = 3; i < rgba.length; i += 4) {
				if (rgba[i] !== 255) {
					hasAlpha = true;
					break;
				}
			}
		}

		const colorSurf = createSurface(width, height, 0x0000_0000);
		colorSurf.rgba.set(rgba);
		const colorBmp = this.gdi.createBitmapFromSurface(colorSurf, 32);

		let maskBmp = 0;
		const paletteEntrySize = isCore ? 3 : 4;
		let paletteEntries = 0;
		if (bitCount <= 8) {
			paletteEntries = clrUsed > 0 ? clrUsed : 1 << bitCount;
		} else if (clrUsed > 0) {
			paletteEntries = clrUsed;
		}
		const extraMasks = !isCore && biSize === 40 && compression === 3 ? 12 : 0;
		const pixelOffset = biSize + extraMasks + paletteEntries * paletteEntrySize;
		const xorStride = (((width * bitCount + 31) >>> 5) << 2);
		const andBase = pixelOffset + xorStride * height;
		const andStride = (((width + 31) >>> 5) << 2);

		if (andBase + andStride * height <= data.byteLength) {
			const maskSurf = createSurface(width, height, 0x0000_0000);
			for (let y = 0; y < height; y++) {
				const rowOff = andBase + y * andStride;
				const outY = topDown ? y : height - 1 - y;
				for (let x = 0; x < width; x++) {
					const bit = (data[rowOff + (x >>> 3)] >>> (7 - (x & 7))) & 1;
					const v = bit ? 255 : 0;
					const off = (outY * width + x) * 4;
					maskSurf.rgba[off] = v;
					maskSurf.rgba[off + 1] = v;
					maskSurf.rgba[off + 2] = v;
					maskSurf.rgba[off + 3] = 255;
				}
			}
			maskBmp = this.gdi.createBitmapFromSurface(maskSurf, 1);
		}

		return { colorBmp, maskBmp, hasAlpha, width, height };
	}

	private attachResourceIconImage(
		hIcon: number,
		hInstance: number,
		nameOrId: string | number,
		desiredW = 32,
		desiredH = 32,
	): void {
		const mod = hInstance || this.mainModuleBase;
		const findRes = this.moduleLookup?.findResource;
		if (!findRes) return;
		const lookupKey =
			typeof nameOrId === 'string' && nameOrId.startsWith('#')
				? Number.parseInt(nameOrId.slice(1), 10) || nameOrId
				: nameOrId;
		const grp = findRes(mod, RT_GROUP_ICON, lookupKey);
		if (!grp || grp.data.byteLength < 6) return;
		const view = new DataView(grp.data.buffer, grp.data.byteOffset, grp.data.byteLength);
		const count = view.getUint16(4, true);
		if (count === 0) return;

		const targetW = desiredW > 0 ? desiredW : 32;
		const targetH = desiredH > 0 ? desiredH : 32;
		let bestId = 0;
		let bestScore = -Infinity;
		for (let i = 0; i < count; i++) {
			const off = 6 + i * 14;
			if (off + 14 > grp.data.byteLength) break;
			const rawW = grp.data[off];
			const rawH = grp.data[off + 1];
			const bitCount = view.getUint16(off + 6, true);
			const iconId = view.getUint16(off + 12, true);
			const w = rawW === 0 ? 256 : rawW;
			const h = rawH === 0 ? 256 : rawH;
			const sizePenalty = Math.abs(w - targetW) * 8 + Math.abs(h - targetH) * 8;
			const score = (w === targetW && h === targetH ? 1000 : 0) - sizePenalty + bitCount * 4;
			if (score > bestScore) {
				bestScore = score;
				bestId = iconId;
			}
		}
		if (bestId === 0) return;
		const iconRes = findRes(mod, RT_ICON, bestId);
		if (!iconRes || iconRes.data.byteLength < 12) return;
		const decoded = this.decodeIconResourceData(iconRes.data);
		if (!decoded) return;
		this.iconImages.set(hIcon >>> 0, decoded);
		this.iconBitmaps.set(hIcon >>> 0, decoded.colorBmp);
	}

	private drawIconToDc(
		hdc: number,
		x: number,
		y: number,
		hIcon: number,
		cxWidth: number,
		cyHeight: number,
		diFlags = 3,
		hbrFlickerFreeDraw = 0,
	): boolean {
		const dc = this.gdi.getDc(hdc);
		if (!dc) return false;
		const iconImg = this.iconImages.get(hIcon >>> 0);
		if (iconImg) {
			const colorObj = this.gdi.getObject(iconImg.colorBmp);
			if (colorObj && colorObj.kind === 'bitmap') {
				const maskObj = iconImg.maskBmp !== 0 ? this.gdi.getObject(iconImg.maskBmp) : undefined;
				const maskSurf = maskObj && maskObj.kind === 'bitmap' ? maskObj.surface : null;
				const dw = cxWidth > 0 ? cxWidth : iconImg.width;
				const dh = cyHeight > 0 ? cyHeight : iconImg.height;
				this.gdi.drawIconSurface(
					hdc,
					x,
					y,
					dw,
					dh,
					colorObj.surface,
					maskSurf,
					iconImg.hasAlpha,
					diFlags,
					hbrFlickerFreeDraw,
				);
				this.markDcDirty(hdc);
				return true;
			}
		}
		const hBmp = this.iconBitmaps.get(hIcon >>> 0);
		if (hBmp !== undefined) {
			const obj = this.gdi.getObject(hBmp);
			if (obj && obj.kind === 'bitmap') {
				const sw = obj.surface.width;
				const sh = obj.surface.height;
				const dw = cxWidth > 0 ? cxWidth : sw;
				const dh = cyHeight > 0 ? cyHeight : sh;
				let hasAlpha = false;
				const rgba = obj.surface.rgba;
				for (let i = 3; i < rgba.length; i += 4) {
					if (rgba[i] !== 255) {
						hasAlpha = true;
						break;
					}
				}
				this.gdi.drawIconSurface(hdc, x, y, dw, dh, obj.surface, null, hasAlpha, diFlags, hbrFlickerFreeDraw);
				this.markDcDirty(hdc);
				return true;
			}
		}
		const dw = cxWidth > 0 ? cxWidth : 16;
		const dh = cyHeight > 0 ? cyHeight : 16;
		const brush = this.gdi.createSolidBrush(0x00c0_c0c0);
		this.gdi.fillRect(hdc, x, y, x + dw, y + dh, brush);
		this.gdi.deleteObject(brush);
		this.markDcDirty(hdc);
		return true;
	}

	private drawImageListItem(
		himl: number,
		index: number,
		hdcDst: number,
		x: number,
		y: number,
		dx: number,
		dy: number,
		rgbBk: number,
		_fStyle: number,
	): boolean {
		const list = this.imageLists.get(himl >>> 0);
		if (!list || index < 0 || index >= list.images.length) return false;
		const item = list.images[index];
		const dw = dx > 0 ? dx : list.cx;
		const dh = dy > 0 ? dy : list.cy;
		if (rgbBk !== 0xffff_ffff /* CLR_NONE */ && rgbBk !== 0xff00_0000 /* CLR_DEFAULT */) {
			const br = this.gdi.createSolidBrush(rgbBk);
			this.gdi.fillRect(hdcDst, x, y, x + dw, y + dh, br);
			this.gdi.deleteObject(br);
		}
		if (item.hIcon !== 0) {
			return this.drawIconToDc(hdcDst, x, y, item.hIcon, dw, dh);
		}
		if (item.hBitmap !== 0) {
			const tmpDc = this.gdi.createCompatibleDc(hdcDst);
			const prev = this.gdi.selectObject(tmpDc, item.hBitmap);
			if (item.maskColor !== 0xffff_ffff) {
				this.gdi.transparentBlt(hdcDst, x, y, dw, dh, tmpDc, item.srcX, 0, list.cx, list.cy, item.maskColor);
			} else if (dw === list.cx && dh === list.cy) {
				this.gdi.bitBlt(hdcDst, x, y, dw, dh, tmpDc, item.srcX, 0, 0x00cc_0020 /* SRCCOPY */);
			} else {
				this.gdi.stretchBlt(hdcDst, x, y, dw, dh, tmpDc, item.srcX, 0, list.cx, list.cy, 0x00cc_0020 /* SRCCOPY */);
			}
			this.gdi.selectObject(tmpDc, prev);
			this.gdi.deleteDc(tmpDc);
			this.markDcDirty(hdcDst);
			return true;
		}
		return true;
	}

	async handleTrackbarScroll(tbHwnd: number, pos: number, endTrack = false): Promise<void> {
		const tbWin = this.windows.get(tbHwnd);
		if (!tbWin) return;
		if (!tbWin.trackbar) tbWin.trackbar = { min: 0, max: 100, pos };
		else tbWin.trackbar.pos = Math.max(tbWin.trackbar.min, Math.min(tbWin.trackbar.max, pos));
		const parent = this.windows.get(tbWin.parentHwnd);
		if (parent && parent.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
			const isVert = (tbWin.style & 0x0002) !== 0; // TBS_VERT
			const scrollMsg = isVert ? 0x0115 /* WM_VSCROLL */ : 0x0114 /* WM_HSCROLL */;
			const code = endTrack ? 8 /* TB_ENDTRACK */ : 5 /* TB_THUMBTRACK */;
			const wParam = (((tbWin.trackbar.pos & 0xffff) << 16) | (code & 0xffff)) >>> 0;
			await this.callbacks.onInvokeWndProc(parent.wndProc, parent.hwnd, scrollMsg, wParam, tbWin.hwnd);
		}
	}

	private isEditControlClass(cls: string): boolean {
		return (
			cls === 'edit' ||
			cls === 'richedit' ||
			cls === 'richedit20a' ||
			cls === 'richedit20w' ||
			cls === 'richedit50w'
		);
	}

	private setClipboardText(text: string): void {
		const ansiPtr = this.mem.heapAlloc(Math.max(1, text.length + 1), true);
		if (ansiPtr !== 0) {
			this.writeStr(ansiPtr, text, false);
			this.clipboard.set(1, ansiPtr); // CF_TEXT
		}
		const widePtr = this.mem.heapAlloc(Math.max(2, (text.length + 1) * 2), true);
		if (widePtr !== 0) {
			this.writeStr(widePtr, text, true);
			this.clipboard.set(13, widePtr); // CF_UNICODETEXT
		}
	}

	private getClipboardText(): string | null {
		const widePtr = this.clipboard.get(13);
		if (widePtr) return this.readStr(widePtr, true, 0x10_0000);
		const ansiPtr = this.clipboard.get(1);
		if (ansiPtr) return this.readStr(ansiPtr, false, 0x10_0000);
		return null;
	}

	private getEditLines(text: string): Array<{ start: number; end: number; text: string }> {
		const lines: Array<{ start: number; end: number; text: string }> = [];
		let lineStart = 0;
		for (let i = 0; i < text.length; i++) {
			const ch = text.charCodeAt(i);
			if (ch === 13) {
				lines.push({ start: lineStart, end: i, text: text.slice(lineStart, i) });
				if (i + 1 < text.length && text.charCodeAt(i + 1) === 10) i++;
				lineStart = i + 1;
			} else if (ch === 10) {
				lines.push({ start: lineStart, end: i, text: text.slice(lineStart, i) });
				lineStart = i + 1;
			}
		}
		lines.push({ start: lineStart, end: text.length, text: text.slice(lineStart) });
		return lines;
	}

	private async handleFindReplaceCommand(hwnd: number, msg: number, wParam: number): Promise<boolean> {
		const fr = this.findReplaceDialogs.get(hwnd);
		if (!fr) return false;
		const cmdId = wParam & 0xffff;
		let actionFlag = 0;
		if (msg === WM_CLOSE || (msg === WM_COMMAND && cmdId === 2)) {
			actionFlag = 0x0000_0040; // FR_DIALOGTERM
		} else if (msg === WM_COMMAND && cmdId === 1) {
			actionFlag = 0x0000_0008; // FR_FINDNEXT
		} else if (msg === WM_COMMAND && cmdId === 1024) {
			actionFlag = 0x0000_0010; // FR_REPLACE
		} else if (msg === WM_COMMAND && cmdId === 1025) {
			actionFlag = 0x0000_0020; // FR_REPLACEALL
		} else {
			return false;
		}
		const findEdit = this.windows.get(fr.findEditHwnd);
		const replaceEdit = fr.replaceEditHwnd ? this.windows.get(fr.replaceEditHwnd) : undefined;
		const matchCase = this.windows.get(fr.matchCaseHwnd);
		const wholeWord = this.windows.get(fr.wholeWordHwnd);

		const lpstrFindWhat = this.mem.readU32(fr.lpfr + 16);
		const wFindWhatLen = this.mem.readU16(fr.lpfr + 24);
		if (findEdit && lpstrFindWhat !== 0 && wFindWhatLen > 0) {
			this.writeStr(lpstrFindWhat, findEdit.text, fr.isWide, wFindWhatLen);
		}
		if (fr.isReplace && replaceEdit) {
			const lpstrReplaceWith = this.mem.readU32(fr.lpfr + 20);
			const wReplaceWithLen = this.mem.readU16(fr.lpfr + 26);
			if (lpstrReplaceWith !== 0 && wReplaceWithLen > 0) {
				this.writeStr(lpstrReplaceWith, replaceEdit.text, fr.isWide, wReplaceWithLen);
			}
		}

		let flags = this.mem.readU32(fr.lpfr + 12);
		flags &= ~(0x0000_0002 | 0x0000_0004 | 0x0000_0008 | 0x0000_0010 | 0x0000_0020 | 0x0000_0040);
		flags |= 0x0000_0001; // FR_DOWN
		if (wholeWord && wholeWord.checkedState === 1) flags |= 0x0000_0002; // FR_WHOLEWORD
		if (matchCase && matchCase.checkedState === 1) flags |= 0x0000_0004; // FR_MATCHCASE
		flags |= actionFlag;
		this.mem.writeU32(fr.lpfr + 12, flags >>> 0);

		const owner = this.windows.get(fr.ownerHwnd);
		if (owner && owner.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
			await this.callbacks.onInvokeWndProc(owner.wndProc, owner.hwnd, fr.msgId, 0, fr.lpfr);
		} else if (fr.ownerHwnd !== 0) {
			this.postMessage({
				hwnd: fr.ownerHwnd,
				message: fr.msgId,
				wParam: 0,
				lParam: fr.lpfr,
				time: Date.now() >>> 0,
				ptX: 0,
				ptY: 0,
			});
		}

		if (actionFlag === 0x0000_0040) {
			this.findReplaceDialogs.delete(hwnd);
			this.destroyWindowTree(hwnd);
		}
		return true;
	}

	private queryingControlColors = false;

	private async queryPendingControlColors(): Promise<void> {
		if (this.queryingControlColors || !this.callbacks.onInvokeWndProc) return;
		this.queryingControlColors = true;
		let changed = false;
		try {
			for (const w of this.windows.values()) {
				if (!w.visible || w.parentHwnd === 0 || w.ctlColorDirty === false) continue;
				const cls = w.className.toLowerCase();
				const isEdit = cls === 'edit' || cls === 'richedit20w' || cls === 'richedit20a' || cls === 'richedit50w';
				const isStatic = cls === 'static';
				if (!isEdit && !isStatic) {
					w.ctlColorDirty = false;
					continue;
				}
				w.ctlColorDirty = false;
				const parent = this.windows.get(w.parentHwnd);
				if (!parent) continue;
				const parentDlgProc = parent.extraBytes.get(4) ?? 0;
				const proc = parentDlgProc !== 0 ? parentDlgProc : parent.wndProc;
				if (proc === 0) continue;
				// Read-only or disabled EDIT controls and STATIC controls send WM_CTLCOLORSTATIC (0x0138);
				// editable enabled EDIT controls send WM_CTLCOLOREDIT (0x0133).
				const isReadOnlyOrDisabled = (w.style & 0x0800 /* ES_READONLY */) !== 0 || !w.enabled;
				const ctlMsg = isStatic || isReadOnlyOrDisabled ? 0x0138 : 0x0133;
				const hdc = this.gdi.createWindowDc(w.hwnd, w.surface);
				const defaultTextColor = this.gdi.getDc(hdc)?.textColor ?? 0x0000_0000;
				const hBrush = (await this.callbacks.onInvokeWndProc(proc, parent.hwnd, ctlMsg, hdc, w.hwnd)) >>> 0;
				const dcAfter = this.gdi.getDc(hdc);
				const nextTextColorRef = dcAfter ? dcAfter.textColor : defaultTextColor;
				this.gdi.deleteDc(hdc);
				const brushObj = hBrush !== 0 ? this.gdi.getObject(hBrush) : undefined;
				let nextBg: string | undefined;
				let nextFg: string | undefined;
				if (brushObj && brushObj.kind === 'brush' && brushObj.colorRef >= 0) {
					const c = brushObj.colorRef;
					const r = c & 0xff;
					const g = (c >>> 8) & 0xff;
					const b = (c >>> 16) & 0xff;
					nextBg = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
					if (nextTextColorRef !== defaultTextColor) {
						const tr = nextTextColorRef & 0xff;
						const tg = (nextTextColorRef >>> 8) & 0xff;
						const tb = (nextTextColorRef >>> 16) & 0xff;
						nextFg = `#${tr.toString(16).padStart(2, '0')}${tg.toString(16).padStart(2, '0')}${tb.toString(16).padStart(2, '0')}`;
					}
				}
				if (w.bgColor !== nextBg || w.textColor !== nextFg) {
					w.bgColor = nextBg;
					w.textColor = nextFg;
					changed = true;
				}
			}
		} finally {
			this.queryingControlColors = false;
		}
		if (changed) {
			this.windowTreeVersion++;
			this.emitWindowTree();
		}
		await this.paintPendingOwnerDrawControls();
	}

	private isOwnerDrawControl(w: GuestWindow): boolean {
		if (w.parentHwnd === 0) return false;
		const cls = w.className.toLowerCase();
		if (cls === 'button' && (w.style & 0x0f) === 0x0b /* BS_OWNERDRAW */) return true;
		if (cls === 'static' && (w.style & 0x1f) === 0x0d /* SS_OWNERDRAW */) return true;
		return false;
	}

	private isWindowChainVisible(w: GuestWindow): boolean {
		let cur: GuestWindow | undefined = w;
		let guard = 0;
		while (cur && guard++ < 32) {
			if (!cur.visible) return false;
			if (cur.parentHwnd === 0) return true;
			cur = this.windows.get(cur.parentHwnd);
		}
		return false;
	}

	private async paintOwnerDrawControl(w: GuestWindow): Promise<void> {
		if (!this.callbacks.onInvokeWndProc) return;
		const parent = this.windows.get(w.parentHwnd);
		if (!parent) return;
		const parentDlgProc = parent.extraBytes.get(4) ?? 0;
		const proc = parentDlgProc !== 0 ? parentDlgProc : parent.wndProc;
		if (proc === 0) return;
		w.needsPaint = false;
		const sw = Math.max(1, w.width);
		const sh = Math.max(1, w.height);
		if (w.surface.width !== sw || w.surface.height !== sh) {
			this.resizeWindowSurface(w, w.x, w.y, sw, sh);
			w.needsPaint = false;
		}
		const hdc = this.gdi.createWindowDc(w.hwnd, w.surface);
		const disPtr = this.mem.heapAlloc(48, true);
		if (disPtr !== 0) {
			const cls = w.className.toLowerCase();
			// DRAWITEMSTRUCT (x86-32, 48 bytes)
			this.mem.writeU32(disPtr + 0, cls === 'static' ? 5 /* ODT_STATIC */ : 4 /* ODT_BUTTON */);
			this.mem.writeU32(disPtr + 4, w.controlId >>> 0);
			this.mem.writeU32(disPtr + 8, 0);
			this.mem.writeU32(disPtr + 12, 1 /* ODA_DRAWENTIRE */);
			this.mem.writeU32(disPtr + 16, w.enabled ? 0 : 4 /* ODS_DISABLED */);
			this.mem.writeU32(disPtr + 20, w.hwnd >>> 0);
			this.mem.writeU32(disPtr + 24, hdc >>> 0);
			this.mem.writeU32(disPtr + 28, 0);
			this.mem.writeU32(disPtr + 32, 0);
			this.mem.writeU32(disPtr + 36, sw >>> 0);
			this.mem.writeU32(disPtr + 40, sh >>> 0);
			this.mem.writeU32(disPtr + 44, 0);
			await this.callbacks.onInvokeWndProc(proc, parent.hwnd, 0x002b /* WM_DRAWITEM */, w.controlId >>> 0, disPtr);
			this.mem.heapFree(disPtr);
		}
		this.syncDibDc(hdc);
		this.gdi.deleteDc(hdc);
		w.dirty = true;
		this.emitFramebuffer(w);
	}

	private async paintPendingOwnerDrawControls(): Promise<void> {
		if (!this.callbacks.onInvokeWndProc) return;
		for (const w of this.windows.values()) {
			if (!w.needsPaint) continue;
			if (!this.isOwnerDrawControl(w)) continue;
			if (!this.isWindowChainVisible(w)) continue;
			await this.paintOwnerDrawControl(w);
		}
	}

	async resizeWindowFromHost(hwnd: number, width: number, height: number): Promise<void> {
		const win = this.windows.get(hwnd);
		if (!win) return;
		let nw = Math.max(1, Math.round(width));
		let nh = Math.max(1, Math.round(height));

		if (win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
			// Dispatch WM_GETMINMAXINFO so the guest can report min/max tracking sizes.
			const mmiPtr = this.mem.heapAlloc(40, true);
			if (mmiPtr !== 0) {
				// ptMaxSize (offset 8)
				this.mem.writeU32(mmiPtr + 8, 1920);
				this.mem.writeU32(mmiPtr + 12, 1080);
				// ptMinTrackSize (offset 24)
				this.mem.writeU32(mmiPtr + 24, 120);
				this.mem.writeU32(mmiPtr + 28, 48);
				// ptMaxTrackSize (offset 32)
				this.mem.writeU32(mmiPtr + 32, 4096);
				this.mem.writeU32(mmiPtr + 36, 4096);
				await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, WM_GETMINMAXINFO, 0, mmiPtr);
				const minX = this.mem.readI32(mmiPtr + 24);
				const minY = this.mem.readI32(mmiPtr + 28);
				const maxX = this.mem.readI32(mmiPtr + 32);
				const maxY = this.mem.readI32(mmiPtr + 36);
				this.mem.heapFree(mmiPtr);
				const nc = this.getWindowNonClientInsets(win);
				const ncW = win.parentHwnd === 0 ? nc.left + nc.right : 0;
				const ncH = win.parentHwnd === 0 ? nc.top + nc.bottom : 0;
				if (minX > 0 && minX < 2048) {
					const clientMinW = Math.max(1, minX > ncW ? minX - ncW : minX);
					if (win.minTrackWidth !== clientMinW) this.windowTreeVersion++;
					win.minTrackWidth = clientMinW;
					nw = Math.max(nw, clientMinW);
				}
				if (minY > 0 && minY < 2048) {
					const clientMinH = Math.max(1, minY > ncH ? minY - ncH : minY);
					if (win.minTrackHeight !== clientMinH) this.windowTreeVersion++;
					win.minTrackHeight = clientMinH;
					nh = Math.max(nh, clientMinH);
				}
				if (maxX > 0 && maxX <= 8192) {
					const clientMaxW = Math.max(1, maxX > ncW ? maxX - ncW : maxX);
					nw = Math.min(nw, clientMaxW);
				}
				if (maxY > 0 && maxY <= 8192) {
					const clientMaxH = Math.max(1, maxY > ncH ? maxY - ncH : maxY);
					nh = Math.min(nh, clientMaxH);
				}
			}
		}

		if (win.width === nw && win.height === nh) return;
		this.resizeWindowSurface(win, win.x, win.y, nw, nh);

		if (win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
			// Dispatch WM_WINDOWPOSCHANGED (WINDOWPOS: 7 * 4 = 28 bytes).
			const wpPtr = this.mem.heapAlloc(28, true);
			if (wpPtr !== 0) {
				this.mem.writeU32(wpPtr + 0, win.hwnd >>> 0);
				this.mem.writeU32(wpPtr + 4, 0);
				this.mem.writeU32(wpPtr + 8, win.x >>> 0);
				this.mem.writeU32(wpPtr + 12, win.y >>> 0);
				this.mem.writeU32(wpPtr + 16, nw >>> 0);
				this.mem.writeU32(wpPtr + 20, nh >>> 0);
				this.mem.writeU32(wpPtr + 24, 0x0014); // SWP_NOZORDER | SWP_NOACTIVATE
				await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, WM_WINDOWPOSCHANGED, 0, wpPtr);
				this.mem.heapFree(wpPtr);
			}
			const lParam = ((nh & 0xffff) << 16) | (nw & 0xffff);
			await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, WM_SIZE, 0, lParam >>> 0);
		}
		this.emitWindowTree();
	}

	private snapshotMenu(hmenu: number, depth = 0): Win32MenuSnapshot | null {
		if (!hmenu || depth > 8) return null;
		const menu = this.menus.get(hmenu);
		if (!menu) return null;
		return {
			hmenu: menu.hmenu,
			items: menu.items.map((it) => {
				const isSep = (it.flags & 0x0800) !== 0 || (!it.subMenu && it.id === 0 && it.text.length === 0);
				const flags = isSep ? (it.flags | 0x0800) : it.flags;
				const subSnap = it.subMenu ? this.snapshotMenu(it.subMenu, depth + 1) : null;
				return {
					id: it.id,
					text: it.text,
					flags,
					...(it.subMenu !== undefined ? { subMenu: it.subMenu } : {}),
					...(subSnap ? { subItems: subSnap.items } : {}),
				};
			}),
		};
	}

	private findMenuItem(
		hmenu: number,
		idOrPos: number,
		byPosition: boolean,
		depth = 0,
	): Win32MenuItemSnapshot | undefined {
		if (!hmenu || depth > 8) return undefined;
		const menu = this.menus.get(hmenu);
		if (!menu) return undefined;
		if (byPosition) {
			return menu.items[idOrPos];
		}
		for (const item of menu.items) {
			if (item.id === idOrPos) return item;
			if (item.subMenu) {
				const nested = this.findMenuItem(item.subMenu, idOrPos, false, depth + 1);
				if (nested) return nested;
			}
		}
		return undefined;
	}

	getWindowTreeSnapshot(): Win32WindowTreeSnapshot {
		const byHwnd = new Map<number, Win32WindowSnapshot>();
		for (const w of this.windows.values()) {
			const menu = w.hMenu ? this.snapshotMenu(w.hMenu) : null;
			byHwnd.set(w.hwnd, {
				hwnd: w.hwnd,
				parentHwnd: w.parentHwnd,
				className: w.className,
				isStandardControl: w.isStandardControl,
				text: w.text,
				rect: { left: w.x, top: w.y, right: w.x + w.width, bottom: w.y + w.height },
				clientRect: { left: 0, top: 0, right: w.width, bottom: w.height },
				style: w.style,
				exStyle: w.exStyle,
				controlId: w.controlId,
				visible: w.visible,
				enabled: w.enabled,
				menu,
				children: [],
				...(w.tabs ? { tabs: { items: [...w.tabs.items], selectedIndex: w.tabs.selectedIndex } } : {}),
				...(w.listView
					? {
							listView: {
								columns: w.listView.columns.map((c) => ({ ...c })),
								rows: w.listView.rows.map((r) => [...r]),
								selectedIndex: w.listView.selectedIndex,
							},
						}
					: {}),
				...(w.treeView
					? {
							treeView: {
								nodes: w.treeView.nodes.map((n) => ({ ...n })),
								selectedHItem: w.treeView.selectedHItem,
							},
						}
					: {}),
				...(w.statusParts ? { statusParts: [...w.statusParts] } : {}),
				...(w.listItems ? { listItems: [...w.listItems] } : {}),
				...(w.selectedIndex !== undefined ? { selectedIndex: w.selectedIndex } : {}),
				...(w.trackbar ? { trackbar: { ...w.trackbar } } : {}),
				...(w.toolbarButtons
					? {
							toolbarButtons: w.toolbarButtons.map((b) => {
								const iconUrl =
									b.iconUrl ??
									(b.bitmapIndex >= 0 && w.toolbarIcons ? w.toolbarIcons[b.bitmapIndex] : undefined);
								return iconUrl ? { ...b, iconUrl } : { ...b };
							}),
							...(w.toolbarBitmapWidth !== undefined ? { toolbarBitmapWidth: w.toolbarBitmapWidth } : {}),
							...(w.toolbarBitmapHeight !== undefined ? { toolbarBitmapHeight: w.toolbarBitmapHeight } : {}),
							...(w.toolbarButtonWidth !== undefined ? { toolbarButtonWidth: w.toolbarButtonWidth } : {}),
							...(w.toolbarButtonHeight !== undefined ? { toolbarButtonHeight: w.toolbarButtonHeight } : {}),
						}
					: {}),
				...(w.scrollInfo
					? {
							scrollInfo: {
								horz: { ...w.scrollInfo.horz },
								vert: { ...w.scrollInfo.vert },
								ctl: { ...w.scrollInfo.ctl },
							},
						}
					: {}),
				...(w.progress ? { progress: { ...w.progress } } : {}),
				...(w.updown ? { updown: { ...w.updown } } : {}),
				...(w.keyMenu ? { keyMenu: { ...w.keyMenu } } : {}),
				...(w.headerItems ? { headerItems: w.headerItems.map((h) => ({ ...h })) } : {}),
				...(w.minTrackWidth !== undefined ? { minWidth: w.minTrackWidth } : {}),
				...(w.minTrackHeight !== undefined ? { minHeight: w.minTrackHeight } : {}),
				...(w.hasExplicitSize ? { hasExplicitSize: true } : {}),
				...(w.selStart !== undefined ? { selStart: w.selStart } : {}),
				...(w.selEnd !== undefined ? { selEnd: w.selEnd } : {}),
				...(w.editTextVersion !== undefined ? { editTextVersion: w.editTextVersion } : {}),
				...(w.iconUrl !== undefined ? { iconUrl: w.iconUrl } : {}),
				...(w.bgColor !== undefined ? { bgColor: w.bgColor } : {}),
				...(w.textColor !== undefined ? { textColor: w.textColor } : {}),
				...(w.font ? { font: { ...w.font } } : {}),
			});
		}
		const roots: Win32WindowSnapshot[] = [];
		for (const snap of byHwnd.values()) {
			if (snap.parentHwnd !== 0 && !isTopLevelOwnedWin32Dialog(snap) && byHwnd.has(snap.parentHwnd)) {
				byHwnd.get(snap.parentHwnd)!.children.push(snap);
			} else {
				roots.push(snap);
			}
		}
		let contextMenu: Win32ContextMenuSnapshot | null = null;
		if (this.activeContextMenu) {
			const cm = this.activeContextMenu;
			let owner = this.windows.get(cm.hwnd);
			let guard = 0;
			while (owner && owner.parentHwnd !== 0 && !isTopLevelOwnedWin32Dialog(byHwnd.get(owner.hwnd)!) && guard < 16) {
				const p = this.windows.get(owner.parentHwnd);
				if (!p) break;
				owner = p;
				guard++;
			}
			const origin = owner ? this.getClientScreenOrigin(owner) : { x: 0, y: 0 };
			contextMenu = {
				id: cm.id,
				hwnd: cm.hwnd,
				ownerHwnd: owner ? owner.hwnd : cm.hwnd,
				x: Math.max(0, cm.screenX - origin.x),
				y: Math.max(0, cm.screenY - origin.y),
				menu: cm.menu,
			};
		}
		return contextMenu ? { windows: roots, contextMenu } : { windows: roots };
	}

	private openHelpTopicsDialog(helpFile: string, uCommand: number): number {
		if (this.callbacks.onOpenHelp) {
			this.callbacks.onOpenHelp({ helpFile, command: uCommand });
			return uCommand === 0x0012 || uCommand === 0x0002 ? 0 : 1;
		}
		// HH_CLOSE_ALL (0x0012) or HELP_QUIT (0x0002) closes existing help dialogs.
		if (uCommand === 0x0012 || uCommand === 0x0002) {
			for (const [h, w] of this.windows) {
				if (w.className === '#32770' && w.text.endsWith(' Help')) {
					this.destroyWindowTree(h);
				}
			}
			return 0;
		}
		const base = (helpFile.split(/[\\/]/).pop() || 'Windows').replace(/\.(chm|hlp).*$/i, '').toLowerCase();
		const topics: Record<string, { title: string; body: string }> = {
			calc: {
				title: 'Calculator Help',
				body: [
					'Calculator Overview',
					'',
					'Use Calculator to perform standard arithmetic or scientific calculations.',
					'',
					'Standard vs. Scientific View:',
					'  - Click View -> Standard for basic calculations.',
					'  - Click View -> Scientific for trigonometry, logarithms, statistics, and Hex/Dec/Oct/Bin conversions.',
					'',
					'Keyboard Shortcuts:',
					'  - Digits 0-9, +, -, *, /, Enter (=), Backspace, Esc (Clear), Del (CE)',
					'  - F5: Hex, F6: Decimal, F7: Octal, F8: Binary',
					'  - F2: Degrees, F3: Radians, F4: Grads',
					'  - Ctrl+C: Copy result, Ctrl+V: Paste number',
				].join('\r\n'),
			},
			notepad: {
				title: 'Notepad Help',
				body: [
					'Notepad Overview',
					'',
					'Notepad is a basic text editor for plain text documents.',
					'',
					'Shortcuts:',
					'  - Ctrl+N: New, Ctrl+O: Open, Ctrl+S: Save',
					'  - Ctrl+Z: Undo, Ctrl+X: Cut, Ctrl+C: Copy, Ctrl+V: Paste',
					'  - Ctrl+F: Find, F3: Find Next, Ctrl+H: Replace, F5: Insert Time/Date',
				].join('\r\n'),
			},
			winmine: {
				title: 'Minesweeper Help',
				body: [
					'Minesweeper Overview',
					'',
					'Uncover all squares that do not contain mines without detonating one.',
					'  - Left-click a square to reveal it.',
					'  - Right-click to flag a suspected mine.',
					'  - Numbers indicate how many mines touch the 8 neighboring squares.',
				].join('\r\n'),
			},
			sol: {
				title: 'Solitaire Help',
				body: [
					'Solitaire Overview',
					'',
					'Build four foundation piles in ascending order from Ace to King by suit.',
					'Click the deck to draw cards and drag cards in alternating colors on the tableau.',
				].join('\r\n'),
			},
		};
		const entry = topics[base] ?? {
			title: `${base ? base[0].toUpperCase() + base.slice(1) : 'Windows'} Help`,
			body: [
				`${base ? base[0].toUpperCase() + base.slice(1) : 'Windows'} Help Topics`,
				'',
				`Help file: ${helpFile || '(default)'}`,
				'',
				'Use the application menu bar and keyboard shortcuts to operate this Win32 program in vibeOS.',
			].join('\r\n'),
		};

		// Reuse existing help dialog if already open
		for (const [h, w] of this.windows) {
			if (w.className === '#32770' && w.text === entry.title) {
				this.activeHwnd = h;
				this.emitWindowTree();
				return h;
			}
		}

		const dlgW = 430;
		const dlgH = 310;
		const dlgHwnd = this.nextHwnd;
		this.nextHwnd += 4;
		const surface = createSurface(dlgW, dlgH, this.gdi.getSysColor(15));
		this.windows.set(dlgHwnd, {
			hwnd: dlgHwnd,
			parentHwnd: 0,
			className: '#32770',
			isStandardControl: false,
			text: entry.title,
			x: 36,
			y: 28,
			width: dlgW,
			height: dlgH,
			style: WS_VISIBLE,
			exStyle: 0,
			controlId: 0,
			visible: true,
			enabled: true,
			wndProc: 0,
			hMenu: 0,
			framebuffer: surface.rgba,
			surface,
			dirty: true,
			userData: 0,
			checkedState: 0,
			extraBytes: new Map(),
		});

		const editHwnd = this.nextHwnd;
		this.nextHwnd += 4;
		const editSurf = createSurface(dlgW - 24, dlgH - 64, 0xffffff);
		this.windows.set(editHwnd, {
			hwnd: editHwnd,
			parentHwnd: dlgHwnd,
			className: 'EDIT',
			isStandardControl: true,
			text: entry.body,
			x: 12,
			y: 12,
			width: dlgW - 24,
			height: dlgH - 64,
			style: WS_VISIBLE | 0x40000000 | 0x0004 | 0x0800 | 0x00200000, // WS_CHILD | ES_MULTILINE | ES_READONLY | WS_VSCROLL
			exStyle: 0x00000200, // WS_EX_CLIENTEDGE
			controlId: 100,
			visible: true,
			enabled: true,
			wndProc: 0,
			hMenu: 0,
			framebuffer: editSurf.rgba,
			surface: editSurf,
			dirty: false,
			userData: 0,
			checkedState: 0,
			extraBytes: new Map(),
		});

		const btnHwnd = this.nextHwnd;
		this.nextHwnd += 4;
		const btnSurf = createSurface(75, 24, this.gdi.getSysColor(15));
		this.windows.set(btnHwnd, {
			hwnd: btnHwnd,
			parentHwnd: dlgHwnd,
			className: 'BUTTON',
			isStandardControl: true,
			text: 'Close',
			x: dlgW - 87,
			y: dlgH - 36,
			width: 75,
			height: 24,
			style: WS_VISIBLE | 0x40000000 | 0x00000001, // WS_CHILD | BS_DEFPUSHBUTTON
			exStyle: 0,
			controlId: 1, // IDOK -> closes dialog via destroyWindowTree
			visible: true,
			enabled: true,
			wndProc: 0,
			hMenu: 0,
			framebuffer: btnSurf.rgba,
			surface: btnSurf,
			dirty: false,
			userData: 0,
			checkedState: 0,
			extraBytes: new Map(),
		});

		this.activeHwnd = dlgHwnd;
		this.emitWindowTree();
		return dlgHwnd;
	}

	private destroyWindowTree(hwnd: number): boolean {
		if (!this.windows.has(hwnd)) return false;
		const toDelete = new Set<number>([hwnd]);
		let added = true;
		while (added) {
			added = false;
			for (const [childHwnd, child] of this.windows) {
				if (!toDelete.has(childHwnd) && toDelete.has(child.parentHwnd)) {
					toDelete.add(childHwnd);
					added = true;
				}
			}
		}
		for (const h of toDelete) {
			this.windows.delete(h);
			if (this.captureHwnd === h) this.captureHwnd = 0;
			if (this.focusHwnd === h) this.focusHwnd = 0;
			if (this.activeHwnd === h) this.activeHwnd = 0;
		}
		this.emitWindowTree();
		return true;
	}

	private resolveClassBackgroundBrush(hBrush: number): number {
		// Windows XP osk.exe registers OSKMainClass with hbrBackground = 30 (COLOR_MENUBAR
		// without +1), which would otherwise alias to COLOR_MENUHILIGHT (#000080 navy).
		if ((hBrush >>> 0) === 30) {
			return this.gdi.getSysColorBrush(15); // COLOR_BTNFACE (#d4d0c8)
		}
		return hBrush;
	}

	private resolveResourceIconUrl(hInstance: number, nameOrId: string | number): string | null {
		if (typeof nameOrId === 'number') {
			const id = nameOrId & 0xffff;
			if (id >= 32512 && id <= 32518) {
				return resolveWinXpUserIconUrl(id);
			}
		} else {
			const trimmed = nameOrId.trim();
			if (trimmed.startsWith('#')) {
				const parsed = Number.parseInt(trimmed.slice(1), 10);
				if (Number.isFinite(parsed) && parsed >= 32512 && parsed <= 32518) {
					return resolveWinXpUserIconUrl(parsed);
				}
			}
		}

		const mod = hInstance || this.mainModuleBase;
		const lookupKey = typeof nameOrId === 'string' && nameOrId.startsWith('#')
			? (Number.parseInt(nameOrId.slice(1), 10) || nameOrId)
			: nameOrId;
		const cacheKey = `${mod >>> 0}:${typeof lookupKey === 'string' ? lookupKey.toUpperCase() : lookupKey}`;
		if (this.resourceIconUrlCache.has(cacheKey)) {
			return this.resourceIconUrlCache.get(cacheKey) ?? null;
		}

		const findRes = this.moduleLookup?.findResource;
		if (!findRes) {
			this.resourceIconUrlCache.set(cacheKey, null);
			return null;
		}
		const grp = findRes(mod, RT_GROUP_ICON, lookupKey);
		if (!grp || grp.data.byteLength < 6) {
			this.resourceIconUrlCache.set(cacheKey, null);
			return null;
		}
		const view = new DataView(grp.data.buffer, grp.data.byteOffset, grp.data.byteLength);
		const type = view.getUint16(2, true);
		const count = view.getUint16(4, true);
		if (type !== 1 || count === 0) {
			this.resourceIconUrlCache.set(cacheKey, null);
			return null;
		}

		// Pick best 32x32 (or closest) icon entry from GRPICONDIR.
		let bestIdx = -1;
		let bestScore = -Infinity;
		let bestId = 0;
		let bestW = 32;
		let bestH = 32;
		let bestColors = 0;
		let bestPlanes = 1;
		let bestBits = 32;
		for (let i = 0; i < count; i++) {
			const off = 6 + i * 14;
			if (off + 14 > grp.data.byteLength) break;
			const rawW = grp.data[off];
			const rawH = grp.data[off + 1];
			const colorCount = grp.data[off + 2];
			const planes = view.getUint16(off + 4, true);
			const bitCount = view.getUint16(off + 6, true);
			const iconId = view.getUint16(off + 12, true);
			const w = rawW === 0 ? 256 : rawW;
			const h = rawH === 0 ? 256 : rawH;
			const sizePenalty = Math.abs(w - 32) * 8 + Math.abs(h - 32) * 8;
			const score = (w === 32 && h === 32 ? 1000 : 0) - sizePenalty + bitCount * 4;
			if (score > bestScore) {
				bestScore = score;
				bestIdx = i;
				bestId = iconId;
				bestW = rawW;
				bestH = rawH;
				bestColors = colorCount;
				bestPlanes = planes;
				bestBits = bitCount;
			}
		}
		if (bestIdx < 0) {
			this.resourceIconUrlCache.set(cacheKey, null);
			return null;
		}
		const iconRes = findRes(mod, RT_ICON, bestId);
		if (!iconRes || iconRes.data.byteLength === 0) {
			this.resourceIconUrlCache.set(cacheKey, null);
			return null;
		}
		// Wrap the single RT_ICON payload in a standard 22-byte .ico container.
		const ico = new Uint8Array(22 + iconRes.data.byteLength);
		const iv = new DataView(ico.buffer);
		iv.setUint16(0, 0, true); // reserved
		iv.setUint16(2, 1, true); // ICON
		iv.setUint16(4, 1, true); // 1 image
		ico[6] = bestW & 0xff;
		ico[7] = bestH & 0xff;
		ico[8] = bestColors & 0xff;
		ico[9] = 0;
		iv.setUint16(10, bestPlanes, true);
		iv.setUint16(12, bestBits, true);
		iv.setUint32(14, iconRes.data.byteLength >>> 0, true);
		iv.setUint32(18, 22, true);
		ico.set(iconRes.data, 22);
		const url = `data:image/x-icon;base64,${bytesToBase64(ico)}`;
		this.resourceIconUrlCache.set(cacheKey, url);
		return url;
	}

	beginWindowTreeBatch(): void {
		this.windowTreeBatchDepth++;
	}

	endWindowTreeBatch(): void {
		if (this.windowTreeBatchDepth > 0) {
			this.windowTreeBatchDepth--;
		}
		if (this.windowTreeBatchDepth === 0 && this.windowTreeDirty) {
			this.flushWindowTree();
		}
	}

	flushWindowTree(): void {
		if (!this.windowTreeDirty) return;
		this.windowTreeDirty = false;
		if (this.callbacks.onWindowTreeUpdate) {
			this.callbacks.onWindowTreeUpdate(this.getWindowTreeSnapshot());
		}
	}

	private emitWindowTree(): void {
		this.windowTreeVersion++;
		if (this.windowTreeBatchDepth > 0) {
			this.windowTreeDirty = true;
			return;
		}
		this.windowTreeDirty = false;
		if (this.callbacks.onWindowTreeUpdate) {
			this.callbacks.onWindowTreeUpdate(this.getWindowTreeSnapshot());
		}
	}

	private emitFramebuffer(win: GuestWindow): void {
		win.dirty = false;
		win.surface.dirty = false;
		if (this.callbacks.onFramebufferUpdate) {
			this.callbacks.onFramebufferUpdate(win.hwnd, win.width, win.height, win.framebuffer);
		}
	}

	private isX64Cpu(cpu: X86Cpu): boolean {
		return Boolean((cpu as unknown as { isX64?: boolean }).isX64);
	}

	private ptrSize(cpu: X86Cpu): number {
		return this.isX64Cpu(cpu) ? 8 : 4;
	}

	private readPtr(cpu: X86Cpu, addr: number): number {
		if (this.isX64Cpu(cpu)) {
			return Number(this.mem.readU64(addr) & 0xffff_ffffn) >>> 0;
		}
		return this.mem.readU32(addr);
	}

	private writePtr(cpu: X86Cpu, addr: number, val: number): void {
		if (this.isX64Cpu(cpu)) {
			this.mem.writeU64(addr, BigInt(val >>> 0));
			return;
		}
		this.mem.writeU32(addr, val >>> 0);
	}

	private readArg(cpu: X86Cpu, index: number): number {
		const x64 = cpu as unknown as { isX64?: boolean; readArg?: (i: number) => number };
		if (x64.isX64 && x64.readArg) {
			return x64.readArg(index);
		}
		return this.mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
	}

	private readArg64(cpu: X86Cpu, index: number): bigint {
		const x64 = cpu as unknown as { isX64?: boolean; readArg64?: (i: number) => bigint };
		if (x64.isX64 && x64.readArg64) {
			return x64.readArg64(index);
		}
		return BigInt(this.readArg(cpu, index) >>> 0);
	}

	private returnStdcall(cpu: X86Cpu, retVal: number, argCount: number): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number | bigint) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(retVal);
			return;
		}
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4 + argCount * 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private returnU64(cpu: X86Cpu, retVal: bigint, x86ArgCount: number): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number | bigint) => void };
		const v = retVal & 0xffff_ffff_ffff_ffffn;
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(v);
			return;
		}
		cpu.edx = Number((v >> 32n) & 0xffff_ffffn) >>> 0;
		this.returnStdcall(cpu, Number(v & 0xffff_ffffn) >>> 0, x86ArgCount);
	}

	private returnCdecl(cpu: X86Cpu, retVal: number): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number | bigint) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(retVal);
			return;
		}
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private writeStdout(text: string): void {
		this.stdoutParts.push(text);
		if (this.conhost.allocated) {
			this.conhost.writeText(text);
		}
		if (this.callbacks.onStdout) this.callbacks.onStdout(text);
	}

	private writeStderr(text: string): void {
		this.stderrParts.push(text);
		if (this.conhost.allocated) {
			this.conhost.writeText(text);
		}
		if (this.callbacks.onStderr) this.callbacks.onStderr(text);
	}

	private isConsoleInputHandle(h: number): boolean {
		const u = h >>> 0;
		return u === HANDLE_STDIN || u === this.stdInHandle;
	}

	private isConsoleOutputHandle(h: number): boolean {
		const u = h >>> 0;
		return u === HANDLE_STDOUT || u === HANDLE_STDERR || u === this.stdOutHandle || u === this.stdErrHandle;
	}

	private writeConsoleInputRecord(addr: number, rec: ConhostInputRecord, isWide: boolean): void {
		this.mem.zero(addr, 20);
		this.mem.writeU16(addr + 0, rec.type);
		if (rec.type === KEY_EVENT) {
			this.mem.writeU32(addr + 4, rec.keyDown ? 1 : 0);
			this.mem.writeU16(addr + 8, rec.repeatCount);
			this.mem.writeU16(addr + 10, rec.virtualKeyCode);
			this.mem.writeU16(addr + 12, rec.virtualScanCode);
			if (isWide) {
				this.mem.writeU16(addr + 14, rec.charCode & 0xffff);
			} else {
				this.mem.writeU8(addr + 14, rec.charCode & 0xff);
			}
			this.mem.writeU32(addr + 16, rec.controlKeyState >>> 0);
		} else if (rec.type === WINDOW_BUFFER_SIZE_EVENT) {
			this.mem.writeU16(addr + 4, rec.cols & 0xffff);
			this.mem.writeU16(addr + 6, rec.rows & 0xffff);
		}
	}

	private readStr(addr: number, isWide: boolean, maxLen = 4096): string {
		if (addr === 0) return '';
		return isWide ? this.mem.readWString(addr, maxLen) : this.mem.readCString(addr, maxLen);
	}

	// SystemParametersInfo GET actions with the values a fresh install of the era reports.
	// Returns false when the action is not one of them; the caller decides between TRUE
	// (SET actions and plain flags) and failure (SPI_GET_ACTIONS_WITH_OUT_STRUCT).
	private writeSpiGetValue(uiAction: number, pv: number, isWide: boolean): boolean {
		const era9x = this.compatProfile === 'win95' || this.compatProfile === 'win98' || this.compatProfile === 'winme';
		const modern = this.compatProfile === 'win7' || this.compatProfile === 'win81' || this.compatProfile === 'win10' || this.compatProfile === 'win11';
		const iconFace = this.compatProfile === 'win95' || this.compatProfile === 'win98' || this.compatProfile === 'winnt4'
			? 'MS Sans Serif'
			: modern
				? 'Segoe UI'
				: 'Tahoma';
		const lfSize = isWide ? 92 : 60;
		const iconTitleFont = (base: number): void => {
			for (let i = 0; i < lfSize; i += 4) this.mem.writeU32(base + i, 0);
			this.mem.writeU32(base, (modern ? -12 : -11) >>> 0); // lfHeight, 8 pt (9 pt Segoe UI) at 96 dpi
			this.mem.writeU32(base + 16, 400); // lfWeight FW_NORMAL
			this.mem.writeU8(base + 23, 0); // ANSI_CHARSET
			this.writeStr(base + 28, iconFace, isWide, 32);
		};
		const dword = (v: number): boolean => {
			this.mem.writeU32(pv, v >>> 0);
			return true;
		};
		switch (uiAction) {
			case 0x0001: return dword(1); // SPI_GETBEEP
			case 0x0003: // SPI_GETMOUSE: threshold1, threshold2, acceleration
				this.mem.writeU32(pv, 6);
				this.mem.writeU32(pv + 4, 10);
				this.mem.writeU32(pv + 8, 1);
				return true;
			case 0x0005: return dword(1); // SPI_GETBORDER
			case 0x000a: return dword(31); // SPI_GETKEYBOARDSPEED
			case 0x000d: return dword(75); // SPI_ICONHORIZONTALSPACING (pvParam set: query)
			case 0x000e: return dword(900); // SPI_GETSCREENSAVETIMEOUT
			case 0x0010: return dword(0); // SPI_GETSCREENSAVEACTIVE
			case 0x0012: return dword(0); // SPI_GETGRIDGRANULARITY
			case 0x0016: return dword(1); // SPI_GETKEYBOARDDELAY
			case 0x0018: return dword(75); // SPI_ICONVERTICALSPACING
			case 0x0019: return dword(1); // SPI_GETICONTITLEWRAP
			case 0x001b: return dword(0); // SPI_GETMENUDROPALIGNMENT
			case 0x001f: // SPI_GETICONTITLELOGFONT
				iconTitleFont(pv);
				return true;
			case 0x0023: return dword(1); // SPI_GETFASTTASKSWITCH
			case 0x0026: return dword(era9x || this.compatProfile === 'winnt4' ? 0 : 1); // SPI_GETDRAGFULLWINDOWS
			case 0x002b: // SPI_GETMINIMIZEDMETRICS: cbSize, iWidth, iHorzGap, iVertGap, iArrange
				this.mem.writeU32(pv + 4, 154);
				this.mem.writeU32(pv + 8, 0);
				this.mem.writeU32(pv + 12, 0);
				this.mem.writeU32(pv + 16, 8); // ARW_HIDE
				return true;
			case 0x002d: // SPI_GETICONMETRICS: cbSize, iHorzSpacing, iVertSpacing, iTitleWrap, lfFont
				this.mem.writeU32(pv + 4, 75);
				this.mem.writeU32(pv + 8, 75);
				this.mem.writeU32(pv + 12, 1);
				iconTitleFont(pv + 16);
				return true;
			case 0x0038: return dword(0); // SPI_GETSHOWSOUNDS
			case 0x0042: // SPI_GETHIGHCONTRAST: cbSize, dwFlags, lpszDefaultScheme
				this.mem.writeU32(pv + 4, 0);
				this.mem.writeU32(pv + 8, 0);
				return true;
			case 0x0044: return dword(0); // SPI_GETKEYBOARDPREF
			case 0x0046: return dword(0); // SPI_GETSCREENREADER
			case 0x0048: // SPI_GETANIMATION: cbSize, iMinAnimate
				this.mem.writeU32(pv + 4, 0);
				return true;
			case 0x004a: return dword(era9x ? 0 : 1); // SPI_GETFONTSMOOTHING
			case 0x004f: case 0x0050: return dword(0); // SPI_GETLOWPOWERTIMEOUT, SPI_GETPOWEROFFTIMEOUT
			case 0x0053: case 0x0054: return dword(0); // SPI_GETLOWPOWERACTIVE, SPI_GETPOWEROFFACTIVE
			case 0x0059: return dword(0x0409_0409); // SPI_GETDEFAULTINPUTLANG, en-US keyboard layout
			case 0x005e: return dword(0); // SPI_GETMOUSETRAILS
			case 0x005f: return dword(0); // SPI_GETSNAPTODEFBUTTON
			case 0x0062: case 0x0064: return dword(4); // SPI_GETMOUSEHOVERWIDTH / HEIGHT
			case 0x0066: return dword(400); // SPI_GETMOUSEHOVERTIME
			case 0x0068: return dword(3); // SPI_GETWHEELSCROLLLINES
			case 0x006a: return dword(400); // SPI_GETMENUSHOWDELAY
			case 0x006c: return dword(3); // SPI_GETWHEELSCROLLCHARS
			case 0x006e: return dword(1); // SPI_GETSHOWIMEUI
			case 0x0070: return dword(10); // SPI_GETMOUSESPEED
			case 0x0072: return dword(0); // SPI_GETSCREENSAVERRUNNING
			case 0x0073: // SPI_GETDESKWALLPAPER: no wallpaper is an empty path
				if (isWide) this.mem.writeU16(pv, 0);
				else this.mem.writeU8(pv, 0);
				return true;
			case 0x1000: case 0x100c: return dword(0); // SPI_GETACTIVEWINDOWTRACKING, SPI_GETACTIVEWNDTRKZORDER
			case 0x1002: case 0x1004: case 0x1006: return dword(era9x ? 0 : 1); // menu, combo box and list box animation
			case 0x1008: return dword(this.compatProfile === 'win95' || this.compatProfile === 'winnt4' ? 0 : 1); // SPI_GETGRADIENTCAPTIONS
			case 0x100a: return dword(0); // SPI_GETKEYBOARDCUES: underlines only after Alt
			case 0x100e: return dword(1); // SPI_GETHOTTRACKING
			case 0x1012: case 0x1014: case 0x1016: case 0x1018: return dword(era9x ? 0 : 1); // menu, selection and tooltip fades
			case 0x101a: return dword(era9x ? 0 : 1); // SPI_GETCURSORSHADOW
			case 0x101c: case 0x101e: case 0x1020: return dword(0); // mouse sonar, click lock, vanish
			case 0x1022: return dword(this.compatProfile === 'winxp' || modern ? 1 : 0); // SPI_GETFLATMENU
			case 0x1024: return dword(this.compatProfile === 'winxp' || modern ? 1 : 0); // SPI_GETDROPSHADOW
			case 0x103e: return dword(1); // SPI_GETUIEFFECTS
			case 0x2000: return dword(200_000); // SPI_GETFOREGROUNDLOCKTIMEOUT
			case 0x2002: return dword(0); // SPI_GETACTIVEWNDTRKTIMEOUT
			case 0x2004: return dword(3); // SPI_GETFOREGROUNDFLASHCOUNT
			case 0x2006: return dword(1); // SPI_GETCARETWIDTH
			case 0x2008: return dword(1200); // SPI_GETMOUSECLICKLOCKTIME
			case 0x200a: return dword(this.compatProfile === 'winxp' ? 1 : modern ? 2 : 1); // SPI_GETFONTSMOOTHINGTYPE: standard, ClearType on 7+
			case 0x200c: return dword(1200); // SPI_GETFONTSMOOTHINGCONTRAST
			case 0x200e: case 0x2010: return dword(1); // SPI_GETFOCUSBORDERWIDTH / HEIGHT
			default:
				return false;
		}
	}

	private writeStr(addr: number, text: string, isWide: boolean, maxChars?: number): number {
		if (addr === 0) return 0;
		return isWide ? this.mem.writeWString(addr, text, maxChars) : this.mem.writeCString(addr, text, maxChars);
	}

	private scmHandleFromWin32(handle: number): number {
		const u = handle >>> 0;
		return u >= 0x7000_0000 ? (u - 0x7000_0000) >>> 0 : u;
	}

	private scmHandleToWin32(handle: number): number {
		return (0x7000_0000 + (handle >>> 0)) >>> 0;
	}

	private normalizeScmAccess(desiredAccess: number): number {
		const raw = desiredAccess >>> 0;
		if (
			raw === 0 ||
			(raw & 0x1000_0000) !== 0 || // GENERIC_ALL
			(raw & 0x0200_0000) !== 0 // MAXIMUM_ALLOWED
		) {
			return ScmAccess.SC_MANAGER_ALL_ACCESS;
		}
		let mapped = raw;
		if ((raw & 0x8000_0000) !== 0) {
			// GENERIC_READ
			mapped |= ScmAccess.SC_MANAGER_CONNECT | ScmAccess.SC_MANAGER_ENUMERATE_SERVICE | ScmAccess.SC_MANAGER_QUERY_LOCK_STATUS;
		}
		if ((raw & 0x4000_0000) !== 0) {
			// GENERIC_WRITE
			mapped |= ScmAccess.SC_MANAGER_CREATE_SERVICE;
		}
		if ((raw & 0x2000_0000) !== 0) {
			// GENERIC_EXECUTE
			mapped |= ScmAccess.SC_MANAGER_CONNECT | ScmAccess.SC_MANAGER_LOCK;
		}
		return mapped;
	}

	private normalizeServiceAccess(desiredAccess: number): number {
		const raw = desiredAccess >>> 0;
		if (
			raw === 0 ||
			(raw & 0x1000_0000) !== 0 || // GENERIC_ALL
			(raw & 0x0200_0000) !== 0 // MAXIMUM_ALLOWED
		) {
			return ServiceAccess.SERVICE_ALL_ACCESS;
		}
		let mapped = raw;
		if ((raw & 0x8000_0000) !== 0) {
			// GENERIC_READ
			mapped |=
				ServiceAccess.SERVICE_QUERY_CONFIG |
				ServiceAccess.SERVICE_QUERY_STATUS |
				ServiceAccess.SERVICE_INTERROGATE |
				ServiceAccess.SERVICE_ENUMERATE_DEPENDENTS;
		}
		if ((raw & 0x4000_0000) !== 0) {
			// GENERIC_WRITE
			mapped |= ServiceAccess.SERVICE_CHANGE_CONFIG;
		}
		if ((raw & 0x2000_0000) !== 0) {
			// GENERIC_EXECUTE
			mapped |=
				ServiceAccess.SERVICE_START |
				ServiceAccess.SERVICE_STOP |
				ServiceAccess.SERVICE_PAUSE_CONTINUE |
				ServiceAccess.SERVICE_USER_DEFINED_CONTROL;
		}
		return mapped;
	}

	private writeServiceStatus(addr: number, status: ServiceStatusProcess, extended: boolean): void {
		if (addr === 0) return;
		this.mem.writeU32(addr + 0, status.serviceType >>> 0);
		this.mem.writeU32(addr + 4, status.currentState >>> 0);
		this.mem.writeU32(addr + 8, status.controlsAccepted >>> 0);
		this.mem.writeU32(addr + 12, status.win32ExitCode >>> 0);
		this.mem.writeU32(addr + 16, status.serviceSpecificExitCode >>> 0);
		this.mem.writeU32(addr + 20, status.checkPoint >>> 0);
		this.mem.writeU32(addr + 24, status.waitHint >>> 0);
		if (extended) {
			this.mem.writeU32(addr + 28, status.processId >>> 0);
			this.mem.writeU32(addr + 32, status.serviceFlags >>> 0);
		}
	}

	private writeProcessEntry32(lppe: number, proc: LiveWin32ProcessInfo, isWide: boolean): boolean {
		const dwSize = this.mem.readU32(lppe);
		const minSize = isWide ? 556 : 296;
		if (dwSize !== 0 && dwSize < 36) return false;
		const writeLen = dwSize > 0 ? Math.min(dwSize, minSize) : minSize;
		if (writeLen > 4) {
			this.mem.zero(lppe + 4, writeLen - 4);
		}
		this.mem.writeU32(lppe + 4, 0); // cntUsage
		this.mem.writeU32(lppe + 8, proc.pid >>> 0); // th32ProcessID
		this.mem.writeU32(lppe + 12, 0); // th32DefaultHeapID
		this.mem.writeU32(lppe + 16, 0); // th32ModuleID
		this.mem.writeU32(lppe + 20, (proc.threadCount ?? 1) >>> 0); // cntThreads
		this.mem.writeU32(lppe + 24, proc.parentPid >>> 0); // th32ParentProcessID
		this.mem.writeU32(lppe + 28, (proc.basePriority ?? 8) >>> 0); // pcPriClassBase
		this.mem.writeU32(lppe + 32, 0); // dwFlags
		const maxChars = Math.min(
			260,
			Math.max(1, Math.floor((writeLen - 36) / (isWide ? 2 : 1))),
		);
		this.writeStr(lppe + 36, proc.imageName, isWide, maxChars);
		return true;
	}

	getSystemProcessList(): LiveWin32ProcessInfo[] {
		const now = this.startTimeMs;
		const provider = this.libernt.getSystemProvider();
		const providerProcs = provider ? provider.listProcesses() : [];
		const hasAuthenticDaemons = providerProcs.some((p) => p.imageName.toLowerCase() === 'smss.exe');

		const out: LiveWin32ProcessInfo[] = [];
		const seenPids = new Set<number>();
		const pushUnique = (info: LiveWin32ProcessInfo): void => {
			if (seenPids.has(info.pid)) return;
			seenPids.add(info.pid);
			out.push(info);
		};

		const usesWininit =
			this.compatProfile === 'win7' ||
			this.compatProfile === 'win81' ||
			this.compatProfile === 'win10' ||
			this.compatProfile === 'win11';

		if (!hasAuthenticDaemons) {
			const smssPid = 260;
			const csrss0Pid = 340;
			const wininitPid = 384;
			const csrss1Pid = 412;
			const scmPid = this.scm.scmPid;
			const lsassPid = this.scm.lsassPid;
			const winlogonPid = 560;
			const explorerPid = 960;

			pushUnique({
				pid: 0,
				parentPid: 0,
				sessionId: 0,
				imageName: 'System Idle Process',
				windowTitle: '',
				workingSetBytes: 24 * 1024,
				cpuMs: 1000,
				startedAt: now,
				handleCount: 0,
				threadCount: this.cpuCount,
				basePriority: 0,
			});
			pushUnique({
				pid: 4,
				parentPid: 0,
				sessionId: 0,
				imageName: 'System',
				windowTitle: '',
				workingSetBytes: 240 * 1024,
				cpuMs: 120,
				startedAt: now,
				handleCount: 420,
				threadCount: 64,
				basePriority: 8,
			});
			pushUnique({
				pid: smssPid,
				parentPid: 4,
				sessionId: 0,
				imageName: 'smss.exe',
				windowTitle: '',
				workingSetBytes: 1024 * 1024,
				cpuMs: 12,
				startedAt: now,
				handleCount: 48,
				threadCount: 2,
				basePriority: 11,
			});
			pushUnique({
				pid: csrss0Pid,
				parentPid: smssPid,
				sessionId: 0,
				imageName: 'csrss.exe',
				windowTitle: '',
				workingSetBytes: 4096 * 1024,
				cpuMs: 24,
				startedAt: now,
				handleCount: 240,
				threadCount: 10,
				basePriority: 13,
			});
			if (usesWininit) {
				pushUnique({
					pid: wininitPid,
					parentPid: smssPid,
					sessionId: 0,
					imageName: 'wininit.exe',
					windowTitle: '',
					workingSetBytes: 4352 * 1024,
					cpuMs: 10,
					startedAt: now,
					handleCount: 72,
					threadCount: 3,
					basePriority: 13,
				});
				pushUnique({
					pid: csrss1Pid,
					parentPid: smssPid,
					sessionId: 1,
					imageName: 'csrss.exe',
					windowTitle: '',
					workingSetBytes: 4608 * 1024,
					cpuMs: 28,
					startedAt: now,
					handleCount: 260,
					threadCount: 11,
					basePriority: 13,
				});
			}
			const servicesParent = usesWininit ? wininitPid : winlogonPid;
			pushUnique({
				pid: scmPid,
				parentPid: servicesParent,
				sessionId: 0,
				imageName: 'services.exe',
				windowTitle: '',
				workingSetBytes: 8192 * 1024,
				cpuMs: 36,
				startedAt: now,
				handleCount: 190,
				threadCount: 8,
				basePriority: 9,
			});
			pushUnique({
				pid: lsassPid,
				parentPid: servicesParent,
				sessionId: 0,
				imageName: 'lsass.exe',
				windowTitle: '',
				workingSetBytes: 10240 * 1024,
				cpuMs: 42,
				startedAt: now,
				handleCount: 310,
				threadCount: 9,
				basePriority: 9,
			});
			for (const host of this.svchost.getTaskManagerProcesses()) {
				pushUnique({
					pid: host.pid,
					parentPid: host.parentPid,
					sessionId: host.sessionId,
					imageName: host.imageName,
					windowTitle: '',
					workingSetBytes: host.memUsageKb * 1024,
					cpuMs: 18,
					startedAt: host.startedAt,
					handleCount: 180,
					threadCount: 12,
					basePriority: 8,
				});
			}
			pushUnique({
				pid: winlogonPid,
				parentPid: smssPid,
				sessionId: usesWininit ? 1 : 0,
				imageName: 'winlogon.exe',
				windowTitle: '',
				workingSetBytes: 6144 * 1024,
				cpuMs: 16,
				startedAt: now,
				handleCount: 110,
				threadCount: 4,
				basePriority: 13,
			});
			pushUnique({
				pid: explorerPid,
				parentPid: winlogonPid,
				sessionId: usesWininit ? 1 : 0,
				imageName: 'explorer.exe',
				windowTitle: 'Program Manager',
				workingSetBytes: 28672 * 1024,
				cpuMs: 84,
				startedAt: now,
				handleCount: 420,
				threadCount: 18,
				basePriority: 8,
			});
		}

		for (const p of providerProcs) {
			pushUnique(p);
		}

		for (const kp of this.kernel.listProcesses()) {
			pushUnique({
				pid: kp.pid,
				parentPid: kp.parentPid,
				sessionId: kp.sessionId,
				imageName: kp.imageName,
				windowTitle: kp.imageName,
				workingSetBytes: Math.max(4096, (kp.memUsageKb ?? 4096) * 1024),
				cpuMs: 40,
				startedAt: kp.startedAt ?? now,
				handleCount: 48,
				threadCount: 1,
				basePriority: 8,
			});
		}

		const exeName = this.mainModulePath.split(/[\\/]/).pop() || 'app.exe';
		pushUnique({
			pid: this.pid,
			parentPid: 960,
			sessionId: usesWininit ? 1 : 0,
			imageName: exeName,
			windowTitle: exeName,
			workingSetBytes: 8 * 1024 * 1024,
			cpuMs: Math.max(1, Date.now() - this.startTimeMs),
			startedAt: this.startTimeMs,
			handleCount: 64,
			threadCount: 1,
			basePriority: 8,
		});

		return out;
	}

	private readResIdOrName(ptr: number, isWide: boolean): number | string {
		const u = ptr >>> 0;
		if (u < 0x10000) return u;
		return this.readStr(u, isWide);
	}

	private tryCatalogFallback(cpu: X86Cpu, dll: string, fn: string): boolean {
		if (this.startupApis.dispatch(cpu, dll.toLowerCase(), fn)) return true;
		if (tryDispatchBulkApiCompat(cpu, this.mem, dll, fn)) {
			return true;
		}
		const fb = getWin32FallbackBehavior(dll, fn);
		if (!fb) return false;
		const warning = this.fallbackWarnings.recordOnce(dll, fn, fb);
		if (warning !== null) {
			console.warn(warning);
		}
		if (fb.lastError !== undefined) {
			this.mem.setLastError(fb.lastError);
		}
		this.returnStdcall(cpu, fb.returnValue, fb.argCount);
		return true;
	}

	// last stop for an import no handler took. It used to throw "Unimplemented dll!fn", which killed
	// the whole process on the first call (mspaint died on imm32!CtfImmIsCiceroEnabled) where real
	// Windows would have run the export. The catalog fallback gives the documented failure value when
	// win32ApiCatalog knows the arity. Otherwise the call fails like a missing feature: EAX 0 and
	// ERROR_CALL_NOT_IMPLEMENTED, popping nothing, which EBP-framed 32-bit callers and every x64 or
	// cdecl caller survive.
	private unresolvedImport(cpu: X86Cpu, dll: string, fn: string, cdecl = false): void {
		if (!cdecl && this.tryCatalogFallback(cpu, dll, fn)) return;
		const behavior: Win32FallbackBehavior = { argCount: 0, returnValue: 0, lastError: 120, category: cdecl ? 'cdecl-unknown' : 'arity-unknown' };
		const warning = this.fallbackWarnings.recordOnce(dll, fn, behavior);
		if (warning !== null) console.warn(warning);
		this.mem.setLastError(120); // ERROR_CALL_NOT_IMPLEMENTED
		if (cdecl) this.returnCdecl(cpu, 0);
		else this.returnStdcall(cpu, 0, 0);
	}

	private dispatchChromeElf(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			case 'SignalChromeElf':
			case 'SignalInitializeCrashReporting':
			case 'DumpProcessWithoutCrash':
			case 'DumpHungProcessWithPtype_ExportThunk':
			case 'InjectDumpForHungInput_ExportThunk':
			case 'RequestSingleCrashUploadImpl':
			case 'RequestSingleCrashUpload_ExportThunk':
			case 'ClearReportsBetween_ExportThunk':
			case 'SetUploadConsent_ExportThunk':
				this.returnCdecl(cpu, 0);
				return true;
			case 'GetCrashReports_ExportThunk':
				this.returnCdecl(cpu, 0);
				return true;
			case 'GetCrashpadDatabasePath_ExportThunk': {
				const path = 'C:\\Users\\user\\AppData\\Local\\Supermium\\User Data\\Crashpad';
				const ptr = this.mem.heapAlloc((path.length + 1) * 2, true);
				if (ptr !== 0) {
					this.mem.writeWString(ptr, path, path.length + 1);
				}
				this.returnCdecl(cpu, ptr);
				return true;
			}
			case 'GetInstallDetailsPayload': {
				if (this.chromeElfInstallDetailsPtr === 0) {
					const allocA = (str: string): number => {
						const p = this.mem.heapAlloc(str.length + 1, true);
						if (p !== 0) this.mem.writeCString(p, str, str.length + 1);
						return p;
					};
					const allocW = (str: string): number => {
						const p = this.mem.heapAlloc((str.length + 1) * 2, true);
						if (p !== 0) this.mem.writeWString(p, str, str.length + 1);
						return p;
					};
					const emptyA = allocA('');
					const emptyW = allocW('');
					const supermiumW = allocW('Supermium');
					const progIdW = allocW('SupermiumHTM');
					const progDescW = allocW('Supermium HTML Document');
					const versionA = allocA('150.0.7871.289');
					// install_static::InstallConstants (32-bit x86 layout)
					const modePtr = this.mem.heapAlloc(0x90, true);
					if (modePtr !== 0) {
						this.mem.writeU32(modePtr + 0x00, 0x80); // size
						this.mem.writeU32(modePtr + 0x04, 0); // index (STABLE_INDEX)
						this.mem.writeU32(modePtr + 0x08, emptyA); // install_switch
						this.mem.writeU32(modePtr + 0x0c, emptyW); // install_suffix
						this.mem.writeU32(modePtr + 0x10, emptyW); // logo_suffix
						this.mem.writeU32(modePtr + 0x14, emptyW); // app_guid
						this.mem.writeU32(modePtr + 0x18, supermiumW); // base_app_name
						this.mem.writeU32(modePtr + 0x1c, supermiumW); // base_app_id
						this.mem.writeU32(modePtr + 0x20, progIdW); // prog_id_prefix
						this.mem.writeU32(modePtr + 0x24, progDescW); // prog_id_description
						this.mem.writeU32(modePtr + 0x28, emptyW); // active_setup_guid
						this.mem.writeU32(modePtr + 0x2c, emptyW); // legacy_command_execute_clsid
						// +0x30..+0x5f: toast_activator_clsid, elevator_clsid, elevator_iid (zeroed)
						this.mem.writeU32(modePtr + 0x60, emptyW); // default_channel_name
						this.mem.writeU32(modePtr + 0x64, 0); // channel_strategy
						this.mem.writeU8(modePtr + 0x68, 1); // supports_system_level
						this.mem.writeU8(modePtr + 0x69, 1); // supports_set_as_default_browser
						this.mem.writeU8(modePtr + 0x6a, 0); // supports_retention_experiments
						this.mem.writeU32(modePtr + 0x70, 101); // app_icon_resource_id
						this.mem.writeU32(modePtr + 0x78, emptyW); // sandbox_sid_prefix
					}
					// install_static::InstallDetails::Payload (32-bit x86 layout)
					const payloadPtr = this.mem.heapAlloc(0x28, true);
					if (payloadPtr !== 0) {
						this.mem.writeU32(payloadPtr + 0x00, 0x24); // size
						this.mem.writeU32(payloadPtr + 0x04, versionA); // product_version
						this.mem.writeU32(payloadPtr + 0x08, modePtr); // mode
						this.mem.writeU32(payloadPtr + 0x0c, emptyW); // channel
						this.mem.writeU32(payloadPtr + 0x10, 0); // channel_length
						this.mem.writeU32(payloadPtr + 0x14, 0); // channel_origin
						this.mem.writeU32(payloadPtr + 0x18, emptyW); // channel_override
						this.mem.writeU32(payloadPtr + 0x1c, 0); // channel_override_length
						this.mem.writeU8(payloadPtr + 0x20, 0); // system_level
						this.chromeElfInstallDetailsPtr = payloadPtr;
					}
				}
				this.returnCdecl(cpu, this.chromeElfInstallDetailsPtr);
				return true;
			}
			case 'CrashForException_ExportThunk':
			case 'GetHandleVerifier':
			case 'IsExtensionPointDisableSet':
			case 'IsTemporaryUserDataDirectoryCreatedForHeadless':
			case 'IsThirdPartyInitialized':
			case 'SetMetricsClientId':
			case 'GetApplyHookResult':
				this.returnCdecl(cpu, 0);
				return true;
			case 'IsBrowserProcess':
				this.returnCdecl(cpu, 1);
				return true;
			case 'DrainLog': {
				const logRemainingPtr = this.readArg(cpu, 2);
				if (logRemainingPtr !== 0) {
					this.mem.writeU32(logRemainingPtr, 0);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case 'GetUserDataDirectoryThunk': {
				const userDataDir = this.readArg(cpu, 0);
				const userDataDirLen = this.readArg(cpu, 1) >>> 0;
				const invalidDir = this.readArg(cpu, 2);
				const invalidDirLen = this.readArg(cpu, 3) >>> 0;
				if (userDataDir !== 0 && userDataDirLen > 0) {
					this.mem.writeWString(
						userDataDir,
						'C:\\Users\\user\\AppData\\Local\\Supermium\\User Data',
						userDataDirLen,
					);
				}
				if (invalidDir !== 0 && invalidDirLen > 0) {
					this.mem.writeWString(invalidDir, '', invalidDirLen);
				}
				this.returnCdecl(cpu, 1);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchD3dCompiler(cpu: X86Cpu, fn: string): boolean {
		const E_NOTIMPL = 0x8000_4001;
		switch (fn) {
			case 'D3DCompile': {
				const ppCode = this.readArg(cpu, 9);
				const ppErrorMsgs = this.readArg(cpu, 10);
				if (ppCode !== 0) this.mem.writeU32(ppCode, 0);
				if (ppErrorMsgs !== 0) this.mem.writeU32(ppErrorMsgs, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 11);
				return true;
			}
			case 'D3DCompile2': {
				const ppCode = this.readArg(cpu, 12);
				const ppErrorMsgs = this.readArg(cpu, 13);
				if (ppCode !== 0) this.mem.writeU32(ppCode, 0);
				if (ppErrorMsgs !== 0) this.mem.writeU32(ppErrorMsgs, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 14);
				return true;
			}
			case 'D3DReflect': {
				const ppReflector = this.readArg(cpu, 3);
				if (ppReflector !== 0) this.mem.writeU32(ppReflector, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 4);
				return true;
			}
			case 'D3DCreateBlob': {
				const ppBlob = this.readArg(cpu, 1);
				if (ppBlob !== 0) this.mem.writeU32(ppBlob, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 2);
				return true;
			}
			case 'D3DDisassemble': {
				const ppDisassembly = this.readArg(cpu, 4);
				if (ppDisassembly !== 0) this.mem.writeU32(ppDisassembly, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 5);
				return true;
			}
			case 'D3DStripShader': {
				const ppStrippedBlob = this.readArg(cpu, 3);
				if (ppStrippedBlob !== 0) this.mem.writeU32(ppStrippedBlob, 0);
				this.returnStdcall(cpu, E_NOTIMPL, 4);
				return true;
			}
			default:
				return false;
		}
	}

	private async dispatchProgwrp(cpu: X86Cpu, fn: string): Promise<boolean> {
		this.lastDispatchHandled = true;
		await this.dispatchKernel32(cpu, fn, true);
		if (this.lastDispatchHandled) return true;

		this.lastDispatchHandled = true;
		await this.dispatchNtdll(cpu, fn, true);
		if (this.lastDispatchHandled) return true;

		this.lastDispatchHandled = true;
		await this.dispatchUser32(cpu, fn, true);
		if (this.lastDispatchHandled) return true;

		if (this.securityDlls.dispatch(cpu, 'bcrypt.dll', fn)) return true;
		if (
			this.libernt.win3d.dispatch(
				'shcore.dll',
				fn,
				cpu,
				this.mem,
				this.boundReadArg,
				this.boundReturnStdcall,
				this.boundReturnCdecl,
			)
		) {
			return true;
		}
		if (this.tryCatalogFallback(cpu, 'kernel32.dll', fn)) return true;
		if (this.tryCatalogFallback(cpu, 'ntdll.dll', fn)) return true;
		if (this.tryCatalogFallback(cpu, 'user32.dll', fn)) return true;
		if (this.tryCatalogFallback(cpu, 'bcrypt.dll', fn)) return true;
		if (this.tryCatalogFallback(cpu, 'shcore.dll', fn)) return true;
		return false;
	}

	// every HLE call normalized its DLL name (regex strip, api-set lookup, lowercase)
	// twice, once for the sync fast path and once for dispatch(); a V8 profile of
	// Pinball's startup had 180 ms in that alone, so memoize it per import name
	private readonly normalizedDllNames = new Map<string, string>();

	private normalizedImportDll(dllName: string): string {
		let norm = this.normalizedDllNames.get(dllName);
		if (norm === undefined) {
			norm = resolveApiSetDll(dllName.replace(/^.*[/\\]/, '')).toLowerCase();
			this.normalizedDllNames.set(dllName, norm);
		}
		return norm;
	}

	// Zero-Promise synchronous fast-path for pure synchronous DLL packs and hot Win32 leaf APIs.
	// Returns true when handled synchronously; returns false without mutating CPU state otherwise.
	tryDispatchSync(cpu: X86Cpu, thunkAddr: number): boolean {
		const entry = this.imports.resolve(thunkAddr) ?? ((thunkAddr & 3) !== 0 ? this.imports.resolve((thunkAddr & ~3) >>> 0) : undefined);
		if (!entry) return false;

		const exportAlias = resolveHleExportAlias(this.normalizedImportDll(entry.dllName), entry.funcName);
		const dll = exportAlias?.dll ?? this.normalizedImportDll(entry.dllName);
		const fn = exportAlias?.fn ?? entry.funcName;

		if (dll === 'kernel32.dll' || dll === 'kernelbase.dll') {
			return this.tryDispatchSyncKernel32(cpu, fn);
		}
		if (dll === 'ntdll.dll') {
			return this.tryDispatchSyncNtdll(cpu, fn);
		}
		if (dll === 'user32.dll') {
			return this.tryDispatchSyncUser32(cpu, fn);
		}
		if (
			dll === 'rpcrt4.dll' ||
			dll === 'secur32.dll' ||
			dll === 'sspicli.dll' ||
			dll === 'ncrypt.dll' ||
			dll === 'userenv.dll' ||
			dll === 'cfgmgr32.dll' ||
			dll === 'propsys.dll' ||
			dll === 'urlmon.dll' ||
			dll === 'oleacc.dll' ||
			dll === 'uiautomationcore.dll' ||
			dll === 'hid.dll' ||
			dll === 'vcruntime140.dll' ||
			dll === 'vcruntime140_1.dll' ||
			dll === 'msvcp140.dll'
		) {
			if (this.modernDlls.dispatch(cpu, dll, fn)) return true;
			if (dll === 'userenv.dll') {
				return this.tryDispatchUserEnv(cpu, fn);
			}
			return false;
		}
		if (
			dll === 'dpapi.dll' ||
			dll === 'credui.dll' ||
			dll === 'vaultcli.dll' ||
			dll === 'wintrust.dll' ||
			dll === 'cryptnet.dll' ||
			dll === 'netapi32.dll' ||
			dll === 'bcrypt.dll'
		) {
			return this.securityDlls.dispatch(cpu, dll, fn);
		}
		if (dll === 'crypt32.dll') {
			if (this.securityDlls.dispatch(cpu, dll, fn)) return true;
			return this.modernDlls.dispatch(cpu, dll, fn);
		}
		if (
			dll === 'libegl.dll' ||
			dll === 'libglesv2.dll' ||
			dll === 'd2d1.dll' ||
			dll === 'dwrite.dll' ||
			dll === 'dwmapi.dll' ||
			dll === 'shcore.dll' ||
			dll === 'vulkan-1.dll' ||
			dll === 'vk_swiftshader.dll'
		) {
			const targetDll = dll === 'vk_swiftshader.dll' ? 'vulkan-1.dll' : dll;
			return this.libernt.win3d.dispatch(
				targetDll,
				fn,
				cpu,
				this.mem,
				this.boundReadArg,
				this.boundReturnStdcall,
				this.boundReturnCdecl,
			);
		}
		if (dll === 'dxgi.dll') {
			if (
				this.graphics.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return true;
			}
			return this.libernt.win3d.dispatch(
				dll,
				fn,
				cpu,
				this.mem,
				this.boundReadArg,
				this.boundReturnStdcall,
				this.boundReturnCdecl,
			);
		}
		if (
			dll === 'opengl32.dll' ||
			dll === 'glu32.dll' ||
			dll === 'd3d9.dll' ||
			dll === 'd3d8.dll' ||
			dll === 'd3d11.dll' ||
			dll === 'dinput8.dll' ||
			dll === 'xinput1_3.dll' ||
			dll === 'xinput1_4.dll' ||
			dll === 'xinput9_1_0.dll'
		) {
			return this.graphics.dispatch(
				dll,
				fn,
				cpu,
				this.mem,
				this.boundReadArg,
				this.boundReturnStdcall,
				this.boundReturnCdecl,
			);
		}
		if (dll === 'avrt.dll') {
			return this.audio.dispatchAvrt(cpu, fn);
		}
		if (dll === 'mmdevapi.dll') {
			return this.audio.dispatchMmdevapi(cpu, fn);
		}
		if (dll === 'dsound.dll') {
			return this.audio.dispatchDsound(cpu, fn);
		}
		if (dll === 'chrome_elf.dll') {
			return this.dispatchChromeElf(cpu, fn);
		}
		if (dll === 'bcryptprimitives.dll') {
			if (fn === 'ProcessPrng') {
				const pbData = this.readArg(cpu, 0);
				const cbData = this.readArg(cpu, 1) >>> 0;
				if (pbData !== 0 && cbData > 0) {
					const bytes = new Uint8Array(Math.min(cbData, 65536));
					if (typeof globalThis.crypto?.getRandomValues === 'function') {
						globalThis.crypto.getRandomValues(bytes);
					} else {
						for (let i = 0; i < bytes.length; i++) bytes[i] = (Math.random() * 256) | 0;
					}
					this.mem.writeBytes(pbData, bytes);
				}
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			return false;
		}
		if (dll === 'd3dcompiler_47.dll') {
			return this.dispatchD3dCompiler(cpu, fn);
		}
		if (dll === 'webview2loader.dll' || dll === 'embeddedbrowserwebview.dll') {
			return this.webview2.dispatch(
				dll,
				fn,
				cpu,
				this.mem,
				this.boundReadArg,
				this.boundReturnStdcall,
				this.boundReturnCdecl,
			);
		}
		return false;
	}

	private tryDispatchSyncKernel32(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			case 'ReadFile':
				return this.tryReadFileSync(cpu);
			case 'GetFileAttributesA':
			case 'GetFileAttributesW': {
				const winPath = this.readStr(this.readArg(cpu, 0), fn === 'GetFileAttributesW');
				if (winPath === '') return this.failEmptyPath(cpu, INVALID_HANDLE_U32, 1);
				const st = this.directVfs.statSync(this.winToPosix(winPath));
				if (!st) return false;
				this.returnStdcall(cpu, st.isDirectory ? 0x10 : 0x80, 1);
				return true;
			}
			case 'GetFileAttributesExA':
			case 'GetFileAttributesExW': {
				const winPath = this.readStr(this.readArg(cpu, 0), fn === 'GetFileAttributesExW');
				if (winPath === '') return this.failEmptyPath(cpu, 0, 3);
				const st = this.directVfs.statSync(this.winToPosix(winPath));
				if (!st) return false;
				this.writeFileAttributeData(this.readArg(cpu, 2), st);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'FindFirstFileA':
			case 'FindFirstFileW': {
				const winPath = this.readStr(this.readArg(cpu, 0), fn === 'FindFirstFileW');
				if (winPath === '') return this.failEmptyPath(cpu, INVALID_HANDLE_U32, 2);
				const entries = this.findFirstCached(winPath);
				if (!entries) return false;
				this.finishFindFirst(cpu, entries, this.readArg(cpu, 1), fn === 'FindFirstFileW');
				return true;
			}
			case 'FindNextFileA':
			case 'FindNextFileW': {
				const rec = this.findHandles.get(this.readArg(cpu, 0) >>> 0);
				if (!rec || rec.index >= rec.entries.length) {
					this.mem.setLastError(18); // ERROR_NO_MORE_FILES
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				this.writeFindData(this.readArg(cpu, 1), rec.entries[rec.index++], fn === 'FindNextFileW');
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'FindClose':
				this.findHandles.delete(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 1, 1);
				return true;
			case 'GetFileSize': {
				const rec = this.fileHandles.get(this.readArg(cpu, 0));
				if (!rec?.direct) return false;
				const lpHigh = this.readArg(cpu, 1);
				if (lpHigh !== 0) this.mem.writeU32(lpHigh, Math.floor(rec.direct.size / 0x1_0000_0000) >>> 0);
				this.returnStdcall(cpu, rec.direct.size >>> 0, 2);
				return true;
			}
			case 'SetFilePointer': {
				const rec = this.fileHandles.get(this.readArg(cpu, 0));
				if (!rec?.direct) return false;
				const dist = this.readArg(cpu, 1) | 0;
				const lpHigh = this.readArg(cpu, 2);
				const method = this.readArg(cpu, 3);
				const high = lpHigh !== 0 ? this.mem.readU32(lpHigh) | 0 : dist < 0 ? -1 : 0;
				const move = high * 0x1_0000_0000 + (dist >>> 0);
				const origin = method === 1 ? rec.position : method === 2 ? rec.direct.size : 0;
				rec.position = Math.max(0, origin + (lpHigh !== 0 ? move : dist));
				if (lpHigh !== 0) this.mem.writeU32(lpHigh, Math.floor(rec.position / 0x1_0000_0000) >>> 0);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, rec.position >>> 0, 4);
				return true;
			}
			case 'GetLastError':
				this.returnStdcall(cpu, this.mem.getLastError(), 0);
				return true;
			case 'SetLastError':
				this.mem.setLastError(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 0, 1);
				return true;
			case 'GetCurrentThreadId':
				this.returnStdcall(cpu, this.threads.getCurrentTid(), 0);
				return true;
			case 'GetCurrentProcessId':
				this.returnStdcall(cpu, this.pid, 0);
				return true;
			case 'GetCurrentProcess':
				this.returnStdcall(cpu, 0xffff_ffff, 0);
				return true;
			case 'GetCurrentThread':
				this.returnStdcall(cpu, 0xffff_fffe, 0);
				return true;
			case 'GetTickCount':
				this.returnStdcall(cpu, (Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) >>> 0, 0);
				return true;
			case 'GetTickCount64': {
				const ms = BigInt(Math.max(0, Math.floor(Date.now() - this.startTimeMs + this.virtualTimeOffsetMs)));
				this.returnU64(cpu, ms, 0);
				return true;
			}
			case 'QueryPerformanceCounter': {
				const lpPerf = this.readArg(cpu, 0);
				if (lpPerf !== 0) {
					const us = BigInt(Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) * 1000n;
					this.mem.writeU32(lpPerf + 0, Number(us & 0xffff_ffffn));
					this.mem.writeU32(lpPerf + 4, Number((us >> 32n) & 0xffff_ffffn));
				}
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'QueryPerformanceFrequency': {
				const lpFreq = this.readArg(cpu, 0);
				if (lpFreq !== 0) {
					this.mem.writeU32(lpFreq + 0, 1_000_000);
					this.mem.writeU32(lpFreq + 4, 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'TlsGetValue':
			case 'FlsGetValue':
			case 'FlsGetValue2': {
				const idx = this.readArg(cpu, 0);
				const curThread = this.threads.getCurrentThread();
				this.mem.setLastError(0);
				this.threads.setThreadLastError(curThread.tid, 0);
				const val = curThread.tls.has(idx) ? (curThread.tls.get(idx) ?? 0) : (this.tlsSlots.get(idx) ?? 0);
				this.returnStdcall(cpu, val, 1);
				return true;
			}
			case 'TlsSetValue':
			case 'FlsSetValue': {
				const idx = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1);
				const curThread = this.threads.getCurrentThread();
				curThread.tls.set(idx, val);
				if (curThread.tid === this.threads.mainTid) {
					this.tlsSlots.set(idx, val);
				}
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'FlsAlloc': {
				const idx = this.nextTlsIndex++;
				this.tlsSlots.set(idx, 0);
				this.returnStdcall(cpu, idx, 1);
				return true;
			}
			case 'FlsFree': {
				const idx = this.readArg(cpu, 0);
				this.tlsSlots.delete(idx);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'EnterCriticalSection':
			case 'LeaveCriticalSection':
			case 'InitializeCriticalSection':
			case 'DeleteCriticalSection':
			case 'AcquireSRWLockExclusive':
			case 'AcquireSRWLockShared':
			case 'ReleaseSRWLockExclusive':
			case 'ReleaseSRWLockShared':
			case 'InitializeSRWLock':
				this.returnStdcall(cpu, 0, 1);
				return true;
			case 'TryEnterCriticalSection':
			case 'TryAcquireSRWLockExclusive':
			case 'TryAcquireSRWLockShared':
				this.returnStdcall(cpu, 1, 1);
				return true;
			case 'InitializeCriticalSectionAndSpinCount':
				this.returnStdcall(cpu, 1, 2);
				return true;
			case 'InitializeCriticalSectionEx':
				this.returnStdcall(cpu, 1, 3);
				return true;
			case 'InterlockedIncrement': {
				const ptr = this.readArg(cpu, 0);
				const next = ((this.mem.readI32(ptr) + 1) | 0) >>> 0;
				this.mem.writeU32(ptr, next);
				this.returnStdcall(cpu, next, 1);
				return true;
			}
			case 'InterlockedDecrement': {
				const ptr = this.readArg(cpu, 0);
				const next = ((this.mem.readI32(ptr) - 1) | 0) >>> 0;
				this.mem.writeU32(ptr, next);
				this.returnStdcall(cpu, next, 1);
				return true;
			}
			case 'InterlockedExchange': {
				const ptr = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1);
				const prev = this.mem.readU32(ptr);
				this.mem.writeU32(ptr, val);
				this.returnStdcall(cpu, prev, 2);
				return true;
			}
			case 'InterlockedCompareExchange': {
				const ptr = this.readArg(cpu, 0);
				const exch = this.readArg(cpu, 1);
				const comp = this.readArg(cpu, 2);
				const prev = this.mem.readU32(ptr);
				if (prev === comp) this.mem.writeU32(ptr, exch);
				this.returnStdcall(cpu, prev, 3);
				return true;
			}
			case 'InterlockedExchangeAdd': {
				const ptr = this.readArg(cpu, 0);
				const add = this.readArg(cpu, 1) | 0;
				const prev = this.mem.readI32(ptr);
				this.mem.writeU32(ptr, ((prev + add) | 0) >>> 0);
				this.returnStdcall(cpu, prev >>> 0, 2);
				return true;
			}
			case 'GetProcessHeap':
				this.returnStdcall(cpu, this.mem.defaultHeapHandle, 0);
				return true;
			case 'HeapAlloc': {
				const dwFlags = this.readArg(cpu, 1);
				const dwBytes = this.readArg(cpu, 2);
				const zeroInit = (dwFlags & 0x0000_0008) !== 0;
				const addr = this.mem.heapAlloc(dwBytes, zeroInit);
				this.returnStdcall(cpu, addr, 3);
				return true;
			}
			case 'HeapReAlloc': {
				const dwFlags = this.readArg(cpu, 1);
				const lpMem = this.readArg(cpu, 2);
				const dwBytes = this.readArg(cpu, 3);
				const zeroInit = (dwFlags & 0x0000_0008) !== 0;
				const oldSize = lpMem !== 0 ? this.mem.heapSize(lpMem) : 0;
				const newAddr = this.mem.heapAlloc(dwBytes, zeroInit);
				if (newAddr !== 0 && lpMem !== 0 && oldSize > 0) {
					const copyLen = Math.min(oldSize, dwBytes);
					this.mem.writeBytes(newAddr, this.mem.readBytes(lpMem, copyLen));
					this.mem.heapFree(lpMem);
				}
				this.returnStdcall(cpu, newAddr, 4);
				return true;
			}
			case 'HeapFree': {
				const lpMem = this.readArg(cpu, 2);
				const ok = this.mem.heapFree(lpMem);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return true;
			}
			case 'HeapSize': {
				const lpMem = this.readArg(cpu, 2);
				this.returnStdcall(cpu, this.mem.heapSize(lpMem), 3);
				return true;
			}
			case 'RtlZeroMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				if (dst !== 0 && len > 0) this.mem.zero(dst, len);
				this.returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'RtlMoveMemory':
			case 'RtlCopyMemory': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
				this.returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'RtlFillMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				const fill = this.readArg(cpu, 2) & 0xff;
				if (dst !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					buf.fill(fill);
					this.mem.writeBytes(dst, buf);
				}
				this.returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'EncodePointer':
			case 'DecodePointer':
			case 'EncodeSystemPointer':
			case 'DecodeSystemPointer': {
				const ptr = this.readArg(cpu, 0);
				this.returnStdcall(cpu, (ptr ^ 0x5a5a_a5a5) >>> 0, 1);
				return true;
			}
			default:
				return false;
		}
	}

	private tryDispatchSyncNtdll(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			case 'RtlZeroMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				if (dst !== 0 && len > 0) this.mem.zero(dst, len);
				this.returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'RtlMoveMemory':
			case 'RtlCopyMemory': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
				this.returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'RtlFillMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				const fill = this.readArg(cpu, 2) & 0xff;
				if (dst !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					buf.fill(fill);
					this.mem.writeBytes(dst, buf);
				}
				this.returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'RtlEnterCriticalSection':
			case 'RtlLeaveCriticalSection':
			case 'RtlInitializeCriticalSection':
			case 'RtlDeleteCriticalSection':
				this.returnStdcall(cpu, 0, 1);
				return true;
			case 'RtlTryEnterCriticalSection':
				this.returnStdcall(cpu, 1, 1);
				return true;
			case 'RtlAllocateHeap': {
				const flags = this.readArg(cpu, 1);
				const size = this.readArg(cpu, 2);
				const zeroInit = (flags & 0x0000_0008) !== 0;
				const addr = this.mem.heapAlloc(size, zeroInit);
				this.returnStdcall(cpu, addr, 3);
				return true;
			}
			case 'RtlFreeHeap': {
				const ptr = this.readArg(cpu, 2);
				const ok = this.mem.heapFree(ptr);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return true;
			}
			case 'RtlReAllocateHeap': {
				const flags = this.readArg(cpu, 1);
				const ptr = this.readArg(cpu, 2);
				const size = this.readArg(cpu, 3);
				const zeroInit = (flags & 0x0000_0008) !== 0;
				const oldSize = ptr !== 0 ? this.mem.heapSize(ptr) : 0;
				const newAddr = this.mem.heapAlloc(size, zeroInit);
				if (newAddr !== 0 && ptr !== 0 && oldSize > 0) {
					this.mem.writeBytes(newAddr, this.mem.readBytes(ptr, Math.min(oldSize, size)));
					this.mem.heapFree(ptr);
				}
				this.returnStdcall(cpu, newAddr, 4);
				return true;
			}
			case 'RtlSizeHeap': {
				const ptr = this.readArg(cpu, 2);
				this.returnStdcall(cpu, this.mem.heapSize(ptr), 3);
				return true;
			}
			case 'RtlGetLastWin32Error':
				this.returnStdcall(cpu, this.mem.getLastError(), 0);
				return true;
			case 'RtlSetLastWin32Error':
				this.mem.setLastError(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 0, 1);
				return true;
			default:
				return false;
		}
	}

	// PeekMessage polling with nothing to deliver is the inner loop of most games
	// (Pinball: 196k calls before its table appears, 4.6 us each through the async
	// dispatcher); answer FALSE here when the async handler would also find no
	// queued message, no control colors to query and no window to paint
	private tryPeekMessageEmptySync(cpu: X86Cpu): boolean {
		this.pumpExpiredTimers();
		if (this.messageQueue.length !== 0) return false;
		const hWndFilter = this.readArg(cpu, 1) >>> 0;
		const wMsgFilterMin = this.readArg(cpu, 2) >>> 0;
		const wMsgFilterMax = this.readArg(cpu, 3) >>> 0;
		const allowPaint =
			(wMsgFilterMin === 0 && wMsgFilterMax === 0) || (WM_PAINT >= wMsgFilterMin && WM_PAINT <= wMsgFilterMax);
		const colorsPossible = !this.queryingControlColors && this.callbacks.onInvokeWndProc !== undefined;
		for (const w of this.windows.values()) {
			if (!w.visible) continue;
			if (colorsPossible && w.parentHwnd !== 0 && w.ctlColorDirty !== false) return false;
			if (allowPaint && w.needsPaint && w.wndProc !== 0 && (hWndFilter === 0 || w.hwnd === hWndFilter)) return false;
		}
		this.returnStdcall(cpu, 0, 5);
		return true;
	}

	private tryDispatchSyncUser32(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			case 'PeekMessageA':
			case 'PeekMessageW':
				return this.tryPeekMessageEmptySync(cpu);
			case 'IsWindow': {
				const hwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, this.windows.has(hwnd) ? 1 : 0, 1);
				return true;
			}
			case 'IsWindowVisible': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win && win.visible ? 1 : 0, 1);
				return true;
			}
			case 'IsWindowEnabled': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win && (win.style & WS_DISABLED) === 0 ? 1 : 0, 1);
				return true;
			}
			case 'GetParent': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.parentHwnd : 0, 1);
				return true;
			}
			case 'GetDlgCtrlID': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.controlId : 0, 1);
				return true;
			}
			case 'GetKeyState':
			case 'GetAsyncKeyState': {
				const vk = this.readArg(cpu, 0) & 0xff;
				const down = (this.keyState[vk] & 0x80) !== 0;
				this.returnStdcall(cpu, down ? 0x8000 : 0, 1);
				return true;
			}
			case 'GetCursorPos': {
				const lpPoint = this.readArg(cpu, 0);
				if (lpPoint !== 0) {
					this.mem.writeU32(lpPoint + 0, this.cursorX | 0);
					this.mem.writeU32(lpPoint + 4, this.cursorY | 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'PtInRect': {
				const lprc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				if (lprc === 0) {
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const left = this.mem.readI32(lprc + 0);
				const top = this.mem.readI32(lprc + 4);
				const right = this.mem.readI32(lprc + 8);
				const bottom = this.mem.readI32(lprc + 12);
				this.returnStdcall(cpu, x >= left && x < right && y >= top && y < bottom ? 1 : 0, 3);
				return true;
			}
			case 'SetRect': {
				const lprc = this.readArg(cpu, 0);
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, this.readArg(cpu, 1));
					this.mem.writeU32(lprc + 4, this.readArg(cpu, 2));
					this.mem.writeU32(lprc + 8, this.readArg(cpu, 3));
					this.mem.writeU32(lprc + 12, this.readArg(cpu, 4));
				}
				this.returnStdcall(cpu, 1, 5);
				return true;
			}
			default:
				return false;
		}
	}

	async dispatch(cpu: X86Cpu, thunkAddr: number): Promise<void> {
		const entry = this.imports.resolve(thunkAddr) ?? ((thunkAddr & 3) !== 0 ? this.imports.resolve((thunkAddr & ~3) >>> 0) : undefined);
		if (!entry) {
			throw new Error(`Unknown HLE thunk address 0x${(thunkAddr >>> 0).toString(16).padStart(8, '0')}`);
		}

		const exportAlias = resolveHleExportAlias(this.normalizedImportDll(entry.dllName), entry.funcName);
		const dll = exportAlias?.dll ?? this.normalizedImportDll(entry.dllName);
		const fn = exportAlias?.fn ?? entry.funcName;

		// exports no handler below takes (apiCoverage.ts); one map probe per call
		const coverage = lookupCoverage(dll, fn);
		if (coverage !== undefined) {
			await runCoverage(coverage, this as unknown as CoverageHost, cpu, dll, fn);
			return;
		}

		if (dll === 'kernel32.dll' || dll === 'kernelbase.dll') {
			await this.dispatchKernel32(cpu, fn);
			return;
		}
		if (dll === 'user32.dll') {
			await this.dispatchUser32(cpu, fn);
			return;
		}
		if (dll === 'gdi32.dll' || dll === 'msimg32.dll') {
			await this.dispatchGdi32(cpu, fn);
			return;
		}
		if (dll === 'winmm.dll') {
			const handled = await this.audio.dispatchWinmm(cpu, fn, {
				findWaveResource: (hmod, name) => {
					const mod = hmod === 0 ? this.mainModuleBase : hmod;
					const res = this.moduleLookup?.findResource?.(mod, 'WAVE', name)
						?? this.moduleLookup?.findResource?.(mod, 10, name); // RT_RCDATA
					return res ? res.data : null;
				},
				readWaveFile: async (path) => {
					try {
						const posix = this.kernel.objectManager.windowsToPosix(path);
						if (await this.kernel.fs.exists(posix)) {
							return await this.kernel.fs.readFileBytes(posix);
						}
					} catch {
						// Ignore missing sound files
					}
					return null;
				},
			});
			if (handled) return;
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, 'winmm.dll', fn);
		}
		if (dll === 'dsound.dll') {
			if (this.audio.dispatchDsound(cpu, fn)) return;
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, 'dsound.dll', fn);
		}
		if (dll === 'avrt.dll') {
			if (this.audio.dispatchAvrt(cpu, fn)) return;
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, 'avrt.dll', fn);
		}
		if (dll === 'mmdevapi.dll') {
			if (this.audio.dispatchMmdevapi(cpu, fn)) return;
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, 'mmdevapi.dll', fn);
		}
		if (dll === '__vibeos_cxx_eh__.dll' && fn === '__CxxCatchReturn') {
			const frame = this.cxxCatchStack.pop();
			if (frame) {
				this.mem.writeU32((frame.node + 8) >>> 0, frame.nextState >>> 0);
				cpu.ebp = frame.frameEbp >>> 0;
				cpu.esp = frame.savedEsp >>> 0;
				cpu.eip = cpu.eax >>> 0;
				return;
			}
			cpu.halted = true;
			return;
		}
		if (
			dll === 'msvcrt.dll' ||
			dll === 'crtdll.dll' ||
			dll === 'pncrt.dll' ||
			dll.startsWith('ucrtbase') ||
			dll.startsWith('msvcr') ||
			dll.startsWith('api-ms-win-crt-')
		) {
			const crtFn = fn.startsWith('_o_') ? fn.slice(3) : fn;
			const thunkCb = async (addr: number) => {
				await this.dispatch(cpu, addr);
			};
			this.msvcrt.setHleThunkCallback(thunkCb);
			this.crt.setHleThunkCallback(thunkCb);
			if (crtFn === '_get_osfhandle') {
				const fd = this.readArg(cpu, 0) | 0;
				const realHandle = this.osfFdTable.get(fd);
				if (realHandle !== undefined) {
					this.returnCdecl(cpu, realHandle >>> 0);
					return;
				}
			}
			const osfHandleArg = crtFn === '_open_osfhandle' ? (this.readArg(cpu, 0) >>> 0) : 0;
			const closeFdArg = (crtFn === '_close' || crtFn === 'close') ? (this.readArg(cpu, 0) | 0) : -1;
			if (await this.msvcrt.dispatch(cpu, crtFn)) {
				if (crtFn === '_open_osfhandle') {
					const fd = cpu.eax | 0;
					if (fd >= 0) {
						this.osfFdTable.set(fd, osfHandleArg);
						const rec = this.fileHandles.get(osfHandleArg);
						const stream = this.getMsvcrtStreamsByFd()?.get(fd);
						if (rec && stream && !stream.posixPath) {
							stream.posixPath = rec.posixPath;
						}
					}
				} else if (crtFn === '_close' || crtFn === 'close') {
					this.osfFdTable.delete(closeFdArg);
				}
				return;
			}
			if (await this.crt.dispatch(cpu, dll, fn)) {
				return;
			}
			await this.dispatchMsvcrt(cpu, crtFn);
			return;
		}
		if (dll === 'atlthunk.dll') {
			if (fn === 'AtlThunk_AllocateData') {
				// 24 bytes hold the x64 thunk below; the x86 one uses 13
				const ptr = this.mem.heapAlloc(32, true);
				this.returnStdcall(cpu, ptr, 0);
				return;
			}
			if (fn === 'AtlThunk_InitData') {
				const thunk = this.readArg(cpu, 0) >>> 0;
				const proc = this.readArg(cpu, 1) >>> 0;
				const firstContext = this.readArg(cpu, 2) >>> 0;
				if (this.isX64Cpu(cpu) && thunk >= 0x1000 && thunk + 24 <= this.mem.byteLength) {
					// x64 window procedures take hwnd in rcx, so the thunk replaces rcx instead of
					// the first stack slot: mov rcx, firstContext ; mov rax, proc ; jmp rax
					this.mem.writeU8(thunk + 0, 0x48);
					this.mem.writeU8(thunk + 1, 0xb9);
					this.mem.writeU64(thunk + 2, BigInt(firstContext));
					this.mem.writeU8(thunk + 10, 0x48);
					this.mem.writeU8(thunk + 11, 0xb8);
					this.mem.writeU64(thunk + 12, BigInt(proc));
					this.mem.writeU8(thunk + 20, 0xff);
					this.mem.writeU8(thunk + 21, 0xe0);
				} else if (thunk >= 0x1000 && thunk + 16 <= this.mem.byteLength) {
					// mov dword ptr [esp+4], firstContext ; jmp rel32 proc
					this.mem.writeU8(thunk + 0, 0xc7);
					this.mem.writeU8(thunk + 1, 0x44);
					this.mem.writeU8(thunk + 2, 0x24);
					this.mem.writeU8(thunk + 3, 0x04);
					this.mem.writeU32(thunk + 4, firstContext);
					this.mem.writeU8(thunk + 8, 0xe9);
					const rel = (proc - (thunk + 13)) | 0;
					this.mem.writeU32(thunk + 9, rel >>> 0);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}
			if (fn === 'AtlThunk_DataToCode') {
				const thunk = this.readArg(cpu, 0) >>> 0;
				this.returnStdcall(cpu, thunk, 1);
				return;
			}
			if (fn === 'AtlThunk_FreeData') {
				const thunk = this.readArg(cpu, 0) >>> 0;
				if (thunk !== 0) this.mem.heapFree(thunk);
				this.returnStdcall(cpu, 0, 1);
				return;
			}
		}
		if (dll === 'mingwm10.dll') {
			if (fn === '__mingwthr_key_dtor' || fn === '__mingwthr_remove_key_dtor') {
				this.returnCdecl(cpu, 0);
				return;
			}
			this.returnCdecl(cpu, 0);
			return;
		}
		if (dll === 'msvfw32.dll') {
			if (fn === 'DrawDibOpen') {
				this.returnStdcall(cpu, 0x000d_d001, 0);
				return;
			}
			if (fn === 'DrawDibClose') {
				this.returnStdcall(cpu, 1, 1);
				return;
			}
			if (fn === 'DrawDibBegin') {
				this.returnStdcall(cpu, 1, 8);
				return;
			}
			if (fn === 'DrawDibDraw') {
				this.returnStdcall(cpu, 1, 13);
				return;
			}
			if (fn === 'DrawDibEnd' || fn === 'DrawDibStart' || fn === 'DrawDibStop') {
				this.returnStdcall(cpu, 1, fn === 'DrawDibStart' ? 2 : 1);
				return;
			}
			if (fn === 'DrawDibRealize') {
				this.returnStdcall(cpu, 0, 3);
				return;
			}
			if (fn === 'DrawDibSetPalette') {
				this.returnStdcall(cpu, 1, 2);
				return;
			}
			if (fn === 'DrawDibProfileDisplay') {
				this.returnStdcall(cpu, 0, 1);
				return;
			}
		}
		if (
			dll === 'rpcrt4.dll' ||
			dll === 'secur32.dll' ||
			dll === 'sspicli.dll' ||
			dll === 'ncrypt.dll' ||
			dll === 'userenv.dll' ||
			dll === 'cfgmgr32.dll' ||
			dll === 'propsys.dll' ||
			dll === 'urlmon.dll' ||
			dll === 'oleacc.dll' ||
			dll === 'uiautomationcore.dll' ||
			dll === 'hid.dll' ||
			dll === 'vcruntime140.dll' ||
			dll === 'vcruntime140_1.dll' ||
			dll === 'msvcp140.dll' ||
			isCrtDll(dll)
		) {
			if (this.modernDlls.dispatch(cpu, dll, fn)) return;
			if (dll === 'userenv.dll' && this.tryDispatchUserEnv(cpu, fn)) return;
			if (isCrtDll(dll)) {
				this.crt.setHleThunkCallback(async (addr) => {
					await this.dispatch(cpu, addr);
				});
				if (await this.crt.dispatch(cpu, dll, fn)) return;
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (
			dll === 'dpapi.dll' ||
			dll === 'credui.dll' ||
			dll === 'vaultcli.dll' ||
			dll === 'wintrust.dll' ||
			dll === 'cryptnet.dll'
		) {
			if (this.securityDlls.dispatch(cpu, dll, fn)) return;
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (dll === 'bcrypt.dll') {
			if (this.securityDlls.dispatch(cpu, dll, fn)) return;
			if (
				await this.libernt.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.kernel,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (dll === 'crypt32.dll') {
			if (this.securityDlls.dispatch(cpu, dll, fn)) return;
			if (this.modernDlls.dispatch(cpu, dll, fn)) return;
			if (
				await this.libernt.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.kernel,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (
			dll === 'winhttp.dll' ||
			dll === 'wininet.dll' ||
			dll === 'ws2_32.dll' ||
			dll === 'wsock32.dll' ||
			dll === 'dnsapi.dll' ||
			dll === 'libcurl.dll' ||
			dll === 'libcurl-4.dll' ||
			dll === 'libcurl-x86.dll'
		) {
			if (
				await this.net.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
					(addr) => {
						void this.dispatch(cpu, addr);
					},
				)
			) {
				return;
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (
			(dll === 'shlwapi.dll' || dll === 'api-ms-win-core-shlwapi-legacy-l1-1-0.dll') &&
			(fn === 'QISearch' || (dll === 'shlwapi.dll' && fn === 'Ordinal#219'))
		) {
			// HRESULT QISearch(void *that, LPCQITAB pqit, REFIID riid, void **ppv)
			const that = this.readArg(cpu, 0) >>> 0;
			const pqit = this.readArg(cpu, 1) >>> 0;
			const riid = this.readArg(cpu, 2) >>> 0;
			const ppv = this.readArg(cpu, 3) >>> 0;
			if (ppv === 0) {
				this.returnStdcall(cpu, 0x8007_0057, 4); // E_INVALIDARG
				return;
			}
			this.mem.writeU32(ppv, 0);
			if (that === 0 || pqit === 0 || riid === 0) {
				this.returnStdcall(cpu, 0x8000_4002, 4); // E_NOINTERFACE
				return;
			}
			// Check IID_IUnknown ({00000000-0000-0000-C000-000000000046}) -> first QITAB entry
			const isIUnknown =
				(this.mem.readU32(riid) >>> 0) === 0 &&
				(this.mem.readU32((riid + 4) >>> 0) >>> 0) === 0 &&
				(this.mem.readU32((riid + 8) >>> 0) >>> 0) === 0x0000_00c0 &&
				(this.mem.readU32((riid + 12) >>> 0) >>> 0) === 0x4600_0000;
			let matchedPtr = 0;
			if (isIUnknown) {
				const firstPiid = this.mem.readU32(pqit) >>> 0;
				if (firstPiid !== 0) {
					const dwOffset = this.mem.readU32((pqit + 4) >>> 0) >>> 0;
					matchedPtr = (that + dwOffset) >>> 0;
				}
			} else {
				for (let i = 0; i < 64; i++) {
					const entry = (pqit + i * 8) >>> 0;
					const piid = this.mem.readU32(entry) >>> 0;
					const dwOffset = this.mem.readU32((entry + 4) >>> 0) >>> 0;
					if (piid === 0) break;
					if (
						(this.mem.readU32(piid) >>> 0) === (this.mem.readU32(riid) >>> 0) &&
						(this.mem.readU32((piid + 4) >>> 0) >>> 0) === (this.mem.readU32((riid + 4) >>> 0) >>> 0) &&
						(this.mem.readU32((piid + 8) >>> 0) >>> 0) === (this.mem.readU32((riid + 8) >>> 0) >>> 0) &&
						(this.mem.readU32((piid + 12) >>> 0) >>> 0) === (this.mem.readU32((riid + 12) >>> 0) >>> 0)
					) {
						matchedPtr = (that + dwOffset) >>> 0;
						break;
					}
				}
			}
			if (matchedPtr !== 0) {
				this.mem.writeU32(ppv, matchedPtr);
				if (this.callbacks.onInvokeStdcall) {
					const vtable = this.mem.readU32(matchedPtr) >>> 0;
					const addRef = vtable !== 0 ? (this.mem.readU32((vtable + 4) >>> 0) >>> 0) : 0;
					if (addRef !== 0) {
						await this.callbacks.onInvokeStdcall(addRef, [matchedPtr]);
					}
				}
				this.returnStdcall(cpu, 0, 4); // S_OK
				return;
			}
			this.returnStdcall(cpu, 0x8000_4002, 4); // E_NOINTERFACE
			return;
		}
		if (
			(dll === 'shlwapi.dll' || dll === 'shcore.dll' || dll === 'api-ms-win-shcore-comhelpers-l1-1-0.dll') &&
			(fn === 'IUnknown_Set' || (dll === 'shlwapi.dll' && fn === 'Ordinal#199'))
		) {
			const ppunk = this.readArg(cpu, 0) >>> 0;
			const punk = this.readArg(cpu, 1) >>> 0;
			if (ppunk !== 0) {
				const old = this.mem.readU32(ppunk) >>> 0;
				if (punk !== 0 && this.callbacks.onInvokeStdcall) {
					const vt = this.mem.readU32(punk) >>> 0;
					const addRef = vt !== 0 ? (this.mem.readU32((vt + 4) >>> 0) >>> 0) : 0;
					if (addRef !== 0) {
						await this.callbacks.onInvokeStdcall(addRef, [punk]);
					}
				}
				this.mem.writeU32(ppunk, punk >>> 0);
				if (old !== 0 && this.callbacks.onInvokeStdcall) {
					const vt = this.mem.readU32(old) >>> 0;
					const rel = vt !== 0 ? (this.mem.readU32((vt + 8) >>> 0) >>> 0) : 0;
					if (rel !== 0) {
						await this.callbacks.onInvokeStdcall(rel, [old]);
					}
				}
			}
			this.returnStdcall(cpu, 0, 2);
			return;
		}
		if (
			(dll === 'shlwapi.dll' || dll === 'shcore.dll' || dll === 'api-ms-win-shcore-comhelpers-l1-1-0.dll') &&
			(fn === 'IUnknown_GetWindow' || (dll === 'shlwapi.dll' && fn === 'Ordinal#172')) &&
			this.callbacks.onInvokeStdcall
		) {
			// HRESULT IUnknown_GetWindow(IUnknown *punk, HWND *phwnd): IOleWindow::GetWindow
			// of the object. The task band asks its site for the rebar this way; a made-up
			// handle parented MSTaskSwWClass to no window, a stray strip outside the tray.
			const punk = this.readArg(cpu, 0) >>> 0;
			const phwnd = this.readArg(cpu, 1) >>> 0;
			if (phwnd !== 0) this.mem.writeU32(phwnd, 0);
			let hr = 0x8000_4005; // E_FAIL
			const vt = punk !== 0 ? (this.mem.readU32(punk) >>> 0) : 0;
			const qi = vt !== 0 ? (this.mem.readU32(vt) >>> 0) : 0;
			if (qi !== 0 && phwnd !== 0) {
				const buf = this.mem.heapAlloc(24, true);
				try {
					// IID_IOleWindow = {00000114-0000-0000-C000-000000000046}
					this.mem.writeU32(buf, 0x0000_0114);
					this.mem.writeU32(buf + 4, 0);
					this.mem.writeU32(buf + 8, 0x0000_00c0);
					this.mem.writeU32(buf + 12, 0x4600_0000);
					this.mem.writeU32(buf + 16, 0);
					const qhr = (await this.callbacks.onInvokeStdcall(qi, [punk, buf, buf + 16])) >>> 0;
					const pow = this.mem.readU32(buf + 16) >>> 0;
					if ((qhr & 0x8000_0000) === 0 && pow !== 0) {
						const owVt = this.mem.readU32(pow) >>> 0;
						const getWindow = this.mem.readU32(owVt + 12) >>> 0;
						const release = this.mem.readU32(owVt + 8) >>> 0;
						if (getWindow !== 0) hr = (await this.callbacks.onInvokeStdcall(getWindow, [pow, phwnd])) >>> 0;
						if (release !== 0) await this.callbacks.onInvokeStdcall(release, [pow]);
					}
				} finally {
					this.mem.heapFree(buf);
				}
			}
			this.returnStdcall(cpu, hr >>> 0, 2);
			return;
		}
		if (
			(dll === 'shlwapi.dll' || dll === 'shcore.dll' || dll === 'api-ms-win-shcore-comhelpers-l1-1-0.dll') &&
			(fn === 'IUnknown_SetSite' || (dll === 'shlwapi.dll' && fn === 'Ordinal#174'))
		) {
			const punk = this.readArg(cpu, 0) >>> 0;
			const punkSite = this.readArg(cpu, 1) >>> 0;
			let hr = 0x8000_4005; // E_FAIL
			if (punk !== 0 && this.callbacks.onInvokeStdcall) {
				const vt = this.mem.readU32(punk) >>> 0;
				const qi = vt !== 0 ? (this.mem.readU32(vt) >>> 0) : 0;
				if (qi !== 0) {
					// Allocate temporary IID_IObjectWithSite ({FC4801A3-2BA9-11CF-A229-00AA003D7352}) + outPtr
					const buf = this.mem.heapAlloc(24, true);
					this.mem.writeU32(buf + 0, 0xfc48_01a3);
					this.mem.writeU16(buf + 4, 0x2ba9);
					this.mem.writeU16(buf + 6, 0x11cf);
					this.mem.writeU8(buf + 8, 0xa2);
					this.mem.writeU8(buf + 9, 0x29);
					this.mem.writeU8(buf + 10, 0x00);
					this.mem.writeU8(buf + 11, 0xaa);
					this.mem.writeU8(buf + 12, 0x00);
					this.mem.writeU8(buf + 13, 0x3d);
					this.mem.writeU8(buf + 14, 0x73);
					this.mem.writeU8(buf + 15, 0x52);
					const outPtr = buf + 16;
					hr = (await this.callbacks.onInvokeStdcall(qi, [punk, buf, outPtr])) >>> 0;
					const pows = this.mem.readU32(outPtr) >>> 0;
					this.mem.heapFree(buf);
					if ((hr & 0x8000_0000) === 0 && pows !== 0) {
						const owsVt = this.mem.readU32(pows) >>> 0;
						const setSite = owsVt !== 0 ? (this.mem.readU32((owsVt + 12) >>> 0) >>> 0) : 0;
						const release = owsVt !== 0 ? (this.mem.readU32((owsVt + 8) >>> 0) >>> 0) : 0;
						if (setSite !== 0) {
							hr = (await this.callbacks.onInvokeStdcall(setSite, [pows, punkSite])) >>> 0;
						}
						if (release !== 0) {
							await this.callbacks.onInvokeStdcall(release, [pows]);
						}
					}
				}
			}
			this.returnStdcall(cpu, hr >>> 0, 2);
			return;
		}
		if (
			(dll === 'shlwapi.dll' || dll === 'shcore.dll' || dll === 'api-ms-win-shcore-thread-l1-1-0.dll') &&
			(fn === 'SHCreateThread' || fn === 'SHCreateThreadWithHandle' || (dll === 'shlwapi.dll' && fn === 'Ordinal#16'))
		) {
			// BOOL SHCreateThread(pfnThreadProc, pData, dwFlags, pfnCallback[, phThread])
			const isWithHandle = fn === 'SHCreateThreadWithHandle';
			const pfnThreadProc = this.readArg(cpu, 0) >>> 0;
			const pData = this.readArg(cpu, 1) >>> 0;
			const dwFlags = this.readArg(cpu, 2) >>> 0;
			const pfnCallback = this.readArg(cpu, 3) >>> 0;
			const phThread = isWithHandle ? this.readArg(cpu, 4) >>> 0 : 0;
			if ((dwFlags & 0x0000_0008) !== 0) {
				// CTF_THREAD_REF: hold a reference on the caller's thread ref so WinMain stays alive
				addRefExplorerThreadRef(this.mem);
			}
			if (pfnCallback !== 0 && this.callbacks.onInvokeStdcall) {
				await this.callbacks.onInvokeStdcall(pfnCallback, [pData]);
			}
			let hThread = 0;
			if (pfnThreadProc !== 0) {
				const created = this.threads.createThread(pfnThreadProc, pData, 0, 0);
				hThread = created.handle;
				await this.threads.runThreadCooperative(created);
			} else if (pfnCallback !== 0 && !this.callbacks.onInvokeStdcall) {
				const created = this.threads.createThread(pfnCallback, pData, 0, 0);
				hThread = created.handle;
			}
			if (phThread !== 0) {
				this.mem.writeU32(phThread, hThread);
			}
			this.returnStdcall(cpu, 1, isWithHandle ? 5 : 4);
			return;
		}
		if (dll === 'dcomp.dll' || (dll === 'combase.dll' && fn === 'RoGetActivationFactory')) {
			if (
				await this.libernt.dispatch(
					dll === 'combase.dll' ? 'ole32.dll' : dll,
					fn,
					cpu,
					this.mem,
					this.kernel,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
		}
		if (dll === 'dxgi.dll') {
			if (
				this.graphics.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (
				await this.libernt.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.kernel,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (
			dll === 'libegl.dll' ||
			dll === 'libglesv2.dll' ||
			dll === 'd2d1.dll' ||
			dll === 'dwrite.dll' ||
			dll === 'dwmapi.dll' ||
			dll === 'shcore.dll' ||
			dll === 'vulkan-1.dll' ||
			dll === 'vk_swiftshader.dll'
		) {
			const targetDll = dll === 'vk_swiftshader.dll' ? 'vulkan-1.dll' : dll;
			if (
				await this.libernt.dispatch(
					targetDll,
					fn,
					cpu,
					this.mem,
					this.kernel,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (
				tryDispatchExplorerDll(
					targetDll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, targetDll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (dll === 'dxcore.dll') {
			if (fn === 'DXCoreCreateAdapterFactory') {
				const ppv = this.readArg(cpu, 1);
				if (ppv !== 0) this.mem.writeU32(ppv, 0);
				this.returnStdcall(cpu, 0x8000_4001 /* E_NOTIMPL */, 2);
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (dll === 'mdmregistration.dll') {
			if (fn === 'IsDeviceRegisteredWithManagement') {
				const pfRegistered = this.readArg(cpu, 0);
				if (pfRegistered !== 0) this.mem.writeU32(pfRegistered, 0);
				this.returnStdcall(cpu, 0 /* S_OK */, 3);
				return;
			}
			if (fn === 'GetDeviceRegistrationInfo') {
				const ppInfo = this.readArg(cpu, 1);
				if (ppInfo !== 0) this.mem.writeU32(ppInfo, 0);
				this.returnStdcall(cpu, 0x8007_0490 /* ERROR_NOT_FOUND */, 2);
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (
			dll === 'opengl32.dll' ||
			dll === 'glu32.dll' ||
			dll === 'd3d9.dll' ||
			dll === 'd3d8.dll' ||
			dll === 'd3d11.dll' ||
			dll === 'dinput8.dll' ||
			dll === 'xinput1_3.dll' ||
			dll === 'xinput1_4.dll' ||
			dll === 'xinput9_1_0.dll'
		) {
			if (
				this.graphics.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}

		if (dll === '__vibeos_com__') {
			if (fn === 'IOpenControlPanel::QueryInterface') {
				const thisPtr = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				if (ppv !== 0) this.writePtr(cpu, ppv, thisPtr);
				this.returnStdcall(cpu, 0, 3);
				return;
			}
			if (fn === 'IOpenControlPanel::AddRef') {
				this.returnStdcall(cpu, 1, 1);
				return;
			}
			if (fn === 'IOpenControlPanel::Release') {
				this.returnStdcall(cpu, 0, 1);
				return;
			}
			if (fn === 'IOpenControlPanel::Open') {
				const pszName = this.readArg(cpu, 1);
				const itemName = pszName !== 0 ? this.mem.readWString(pszName).trim() : '';
				const params = itemName
					? `::{21EC2020-3AEA-1069-A2DD-08002B30309D} ${itemName}`
					: '::{21EC2020-3AEA-1069-A2DD-08002B30309D}';
				this.callbacks.onShellExecute?.({
					verb: 'open',
					file: 'explorer.exe',
					parameters: params,
					directory: '',
					showCmd: 1,
				});
				this.returnStdcall(cpu, 0, 4);
				return;
			}
			if (fn === 'IOpenControlPanel::GetPath') {
				const pszPath = this.readArg(cpu, 2);
				const cchPath = this.readArg(cpu, 3) | 0;
				if (pszPath !== 0 && cchPath > 0) {
					this.writeStr(pszPath, 'Control Panel', true, cchPath);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}
			if (fn === 'IOpenControlPanel::GetCurrentView') {
				const pView = this.readArg(cpu, 1);
				if (pView !== 0) this.mem.writeU32(pView, 0); // CPVIEW_CATEGORY
				this.returnStdcall(cpu, 0, 2);
				return;
			}
			if (fn === 'IAutoComplete2::Init') {
				this.returnStdcall(cpu, 0, 5);
				return;
			}
			if (fn === 'IAutoComplete2::Enable' || fn === 'IAutoComplete2::SetOptions') {
				this.returnStdcall(cpu, 0, 2);
				return;
			}
			if (fn === 'IAutoComplete2::GetOptions') {
				const pdwFlag = this.readArg(cpu, 1);
				if (pdwFlag !== 0) this.mem.writeU32(pdwFlag, 0);
				this.returnStdcall(cpu, 0, 2);
				return;
			}
			this.returnStdcall(cpu, 0, 1);
			return;
		}

		if (dll === 'ole32.dll' && fn === 'CoCreateInstance') {
			const rclsid = this.readArg(cpu, 0);
			const ppv = this.readArg(cpu, 4);
			if (
				rclsid !== 0 &&
				this.mem.readU32(rclsid + 0) === 0x06622d85 &&
				this.mem.readU16(rclsid + 4) === 0x6856 &&
				this.mem.readU16(rclsid + 6) === 0x4460
			) {
				// CLSID_OpenControlPanel ({06622d85-6856-4460-8de1-a81921b41c4b})
				const ps = this.ptrSize(cpu);
				const vtable = this.mem.heapAlloc(6 * ps, true);
				const methods = [
					'IOpenControlPanel::QueryInterface',
					'IOpenControlPanel::AddRef',
					'IOpenControlPanel::Release',
					'IOpenControlPanel::Open',
					'IOpenControlPanel::GetPath',
					'IOpenControlPanel::GetCurrentView',
				];
				for (let i = 0; i < methods.length; i++) {
					const thunk = this.imports.register('__vibeos_com__', methods[i]);
					this.writePtr(cpu, vtable + i * ps, thunk.thunkAddr);
				}
				const obj = this.mem.heapAlloc(ps, true);
				this.writePtr(cpu, obj, vtable);
				if (ppv !== 0) this.writePtr(cpu, ppv, obj);
				this.returnStdcall(cpu, 0, 5);
				return;
			}
			if (
				rclsid !== 0 &&
				this.mem.readU32(rclsid + 0) === 0x00bb2763 &&
				this.mem.readU16(rclsid + 4) === 0x6a77 &&
				this.mem.readU16(rclsid + 6) === 0x11d0
			) {
				// CLSID_AutoComplete ({00bb2763-6a77-11d0-a535-00c04fd7d062}) -> IAutoComplete2
				const ps = this.ptrSize(cpu);
				const vtable = this.mem.heapAlloc(7 * ps, true);
				const methods = [
					'IOpenControlPanel::QueryInterface',
					'IOpenControlPanel::AddRef',
					'IOpenControlPanel::Release',
					'IAutoComplete2::Init',
					'IAutoComplete2::Enable',
					'IAutoComplete2::SetOptions',
					'IAutoComplete2::GetOptions',
				];
				for (let i = 0; i < methods.length; i++) {
					const thunk = this.imports.register('__vibeos_com__', methods[i]);
					this.writePtr(cpu, vtable + i * ps, thunk.thunkAddr);
				}
				const obj = this.mem.heapAlloc(ps, true);
				this.writePtr(cpu, obj, vtable);
				if (ppv !== 0) this.writePtr(cpu, ppv, obj);
				this.returnStdcall(cpu, 0, 5);
				return;
			}
		}

		if (dll === 'shlwapi.dll' && fn === 'Ordinal#276') {
			// WhichPlatform() -> PLATFORM_INTEGRATED (1)
			this.returnStdcall(cpu, 1, 0);
			return;
		}

		if (
			dll === 'ole32.dll' ||
			dll === 'oleaut32.dll' ||
			dll === 'olepro32.dll' ||
			dll === 'shlwapi.dll' ||
			dll === 'version.dll' ||
			dll === 'uxtheme.dll' ||
			dll === 'imm32.dll' ||
			dll === 'psapi.dll' ||
			dll === 'dbghelp.dll' ||
			dll === 'iphlpapi.dll' ||
			dll === 'powrprof.dll' ||
			dll === 'setupapi.dll' ||
			dll === 'wtsapi32.dll'
		) {
			if (dll === 'wtsapi32.dll' && this.tryDispatchWtsApi32(cpu, fn)) {
				return;
			}
			if (
				await this.libernt.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.kernel,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (dll === 'iphlpapi.dll') {
				if (
					await this.net.dispatch(
						dll,
						fn,
						cpu,
						this.mem,
						this.boundReadArg,
						this.boundReturnStdcall,
					)
				) {
					return;
				}
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (dll === 'progwrp.dll') {
			if (await this.dispatchProgwrp(cpu, fn)) return;
			return this.unresolvedImport(cpu, 'progwrp.dll', fn);
		}
		if (dll === 'chrome_elf.dll') {
			if (this.dispatchChromeElf(cpu, fn)) return;
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, 'chrome_elf.dll', fn);
		}
		if (dll === 'bcryptprimitives.dll') {
			if (this.tryDispatchSync(cpu, thunkAddr)) return;
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (dll === 'd3dcompiler_47.dll') {
			if (this.dispatchD3dCompiler(cpu, fn)) return;
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, 'd3dcompiler_47.dll', fn);
		}
		if (dll === 'webview2loader.dll' || dll === 'embeddedbrowserwebview.dll') {
			if (
				this.webview2.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				)
			) {
				return;
			}
			if (
				tryDispatchExplorerDll(
					dll,
					fn,
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
				)
			) {
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, dll, fn);
		}
		if (dll === 'advapi32.dll') {
			await this.dispatchAdvapi32(cpu, fn);
			return;
		}
		if (dll === 'shell32.dll' || dll === 'shfolder.dll') {
			await this.dispatchShell32(cpu, fn);
			return;
		}
		if (dll === 'comctl32.dll') {
			this.dispatchComctl32(cpu, fn);
			return;
		}
		if (dll === 'ddraw.dll') {
			const pending = this.getDirectDraw().dispatch(cpu, fn);
			if (pending) await pending;
			return;
		}
		if (dll === 'cards.dll') {
			this.dispatchCardsDll(cpu, fn);
			return;
		}
		if (dll === 'gdiplus.dll') {
			this.dispatchGdiplus(cpu, fn);
			return;
		}
		if (dll === 'msswch.dll') {
			this.dispatchMsswch(cpu, fn);
			return;
		}
		if (dll === 'riched20.dll') {
			this.dispatchRiched20(cpu, fn);
			return;
		}
		if (dll === 'hhctrl.ocx') {
			// Ordinal#14 = HtmlHelpA, Ordinal#15 = HtmlHelpW (4 stdcall args)
			if (fn === 'HtmlHelpA' || fn === 'HtmlHelpW' || fn === 'Ordinal#14' || fn === 'Ordinal#15') {
				const isWide = fn === 'HtmlHelpW' || fn === 'Ordinal#15';
				const filePtr = this.readArg(cpu, 1);
				const uCommand = this.readArg(cpu, 2);
				const helpFile = filePtr !== 0 ? this.readStr(filePtr, isWide) : '';
				const dlgHwnd = this.openHelpTopicsDialog(helpFile, uCommand);
				this.returnStdcall(cpu, dlgHwnd, 4);
				return;
			}
		}
		if (dll === 'ntdll.dll') {
			await this.dispatchNtdll(cpu, fn);
			return;
		}
		if (dll === 'comdlg32.dll') {
			await this.dispatchComdlg32(cpu, fn);
			return;
		}
		if (dll === 'winspool.drv') {
			this.dispatchWinspool(cpu, fn);
			return;
		}
		if (dll === 'vdmdbg.dll') {
			this.dispatchVdmdbg(cpu, fn);
			return;
		}
		if (dll === 'winsta.dll') {
			this.dispatchWinsta(cpu, fn);
			return;
		}
		if (dll === 'mscoree.dll') {
			if (fn === '_CorExeMain') {
				// the image is a .NET assembly: run it on the TypeScript CLR, then exit the process
				const base = this.mainModuleBase;
				const sizeOfImage = this.mem.readU32(base + this.mem.readU32(base + 0x3C) + 0x50);
				const image = this.mem.readBytes(base, sizeOfImage);
				const { runManagedProcess, splitCommandLine } = await import('../clr/host');
				const argv = splitCommandLine(this.commandLineStr);
				const path = this.moduleLookup?.getModuleFileName?.(base) ?? this.mainModulePath;
				const res = await runManagedProcess(image, {
					path,
					args: argv.slice(1),
					write: (_stream, text) => this.writeStdout(text),
					readAssembly: async (name, dir) => {
						for (const ext of ['.dll', '.exe']) {
							try {
								const posix = this.kernel.objectManager.windowsToPosix(`${dir}${name}${ext}`);
								if (await this.kernel.fs.exists(posix)) return await this.kernel.fs.readFileBytes(posix);
							} catch {
								// unreadable candidates fall through to the next extension
							}
						}
						return null;
					},
				});
				this.exitCode = res.exitCode;
				this.exited = true;
				cpu.halted = true;
				this.notifyProcessExit(res.exitCode, 'exit-process');
				return;
			}
			if (fn === '_CorDllMain') {
				// managed DLLs are loaded by the CLR host from their files; DllMain only has to succeed
				this.returnStdcall(cpu, 1, 3);
				return;
			}
			if (fn === 'CorExitProcess') {
				const code = this.readArg(cpu, 0) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				this.notifyProcessExit(code, 'exit-process');
				return;
			}
		}
		if (dll === 'netapi32.dll') {
			if (this.securityDlls.dispatch(cpu, dll, fn)) return;
			if (fn === 'NetGetJoinInformation') {
				const nameBuf = this.readArg(cpu, 1);
				const bufType = this.readArg(cpu, 2);
				if (nameBuf !== 0) {
					const sPtr = this.mem.heapAlloc(32, true);
					this.mem.writeWString(sPtr, 'WORKGROUP', 16);
					this.mem.writeU32(nameBuf, sPtr);
				}
				if (bufType !== 0) this.mem.writeU32(bufType, 2); // NetSetupWorkgroupName
				this.returnStdcall(cpu, 0, 3); // NERR_Success
				return;
			}
			if (fn === 'NetApiBufferFree') {
				const buf = this.readArg(cpu, 0);
				if (buf !== 0) this.mem.heapFree(buf);
				this.returnStdcall(cpu, 0, 1);
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			return this.unresolvedImport(cpu, 'netapi32.dll', fn);
		}

		if (dll === 'svrapi.dll') {
			if (fn === 'NetSecurityGetInfo') {
				const pcbTotalAvail = this.readArg(cpu, 4);
				if (pcbTotalAvail !== 0) this.mem.writeU16(pcbTotalAvail, 0);
				this.returnStdcall(cpu, 50, 5); // ERROR_NOT_SUPPORTED
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			this.returnStdcall(cpu, 50, 0);
			return;
		}

		if (dll === 'wab32.dll') {
			if (fn === 'Ordinal#7' || fn === 'WABOpen') {
				// HRESULT WABOpen(LPADRBOOK *lppAdrBook, LPWABOBJECT *lppWABObject, LPWAB_PARAM lpWABParam, DWORD Reserved2)
				const lppAdrBook = this.readArg(cpu, 0);
				const lppWABObject = this.readArg(cpu, 1);
				if (lppAdrBook !== 0) this.writePtr(cpu, lppAdrBook, 0);
				if (lppWABObject !== 0) this.writePtr(cpu, lppWABObject, 0);
				this.returnStdcall(cpu, 0x8004_0605, 4); // MAPI_E_NOT_INITIALIZED
				return;
			}
			if (this.tryCatalogFallback(cpu, dll, fn)) return;
			this.returnStdcall(cpu, 0x8000_4001, 0);
			return;
		}

		if (/^mfc(30|40|42|70|71|80|90|100|110|120|140)u?d?\.dll$/.test(dll)) {
			this.dispatchMfc(cpu, dll, fn);
			return;
		}

		if (dll === 'nddeapi.dll') {
			// Network DDE API (used by XP clipbrd.exe): return NDDE_NO_ERROR (0) / 0 entries.
			const nddeArgc: Record<string, number> = {
				'Ordinal#500': 5, // NDdeShareAddA
				'Ordinal#501': 3, // NDdeShareDelA
				'Ordinal#503': 6, // NDdeShareEnumA
				'Ordinal#504': 7, // NDdeShareGetInfoA
				'Ordinal#505': 6, // NDdeShareSetInfoA
				'Ordinal#506': 3, // NDdeGetErrorStringA
				'Ordinal#509': 1, // NDdeIsValidShareNameA
				'Ordinal#511': 6, // NDdeGetShareSecurityA
				'Ordinal#512': 4, // NDdeSetShareSecurityA
				'Ordinal#609': 6, // NDdeTrustedShareEnumA
				'Ordinal#610': 3, // NDdeGetTrustedShareA
				'Ordinal#611': 4, // NDdeSetTrustedShareA
				'Ordinal#612': 5,
				'NDdeGetWindow': 0,
				'NDdeShareAddA': 5,
				'NDdeShareAddW': 5,
				'NDdeShareDelA': 3,
				'NDdeShareDelW': 3,
				'NDdeShareGetInfoA': 7,
				'NDdeShareGetInfoW': 7,
				'NDdeShareSetInfoA': 6,
				'NDdeShareSetInfoW': 6,
				'NDdeSetTrustedShareA': 3,
				'NDdeSetTrustedShareW': 3,
				'NDdeGetErrorStringA': 3,
				'NDdeGetErrorStringW': 3,
			};
			if (fn in nddeArgc) {
				this.returnStdcall(cpu, 0, nddeArgc[fn]);
				return;
			}
		}

		if (
			tryDispatchUwpDll(
				dll,
				fn,
				cpu,
				this.mem,
				this.boundReadArg,
				this.boundReturnStdcall,
				this.getUwpHost(),
			)
		) {
			return;
		}
		if (dll === 'shdocvw.dll' && (fn === 'Ordinal#119' || fn === 'SHCreateDesktop')) {
			this.ensureShellDesktopAndTaskbar();
			this.returnStdcall(cpu, 0x5000_0001, 1);
			return;
		}
		if (dll === 'shdocvw.dll' && (fn === 'Ordinal#120' || fn === 'SHDesktopMessageLoop')) {
			await this.pumpDesktopMessageLoop(cpu);
			return;
		}
		if (
			tryDispatchExplorerDll(
				dll,
				fn,
				cpu,
				this.mem,
				this.boundReadArg,
				this.boundReturnStdcall,
			)
		) {
			return;
		}
		if (this.tryCatalogFallback(cpu, dll, fn)) return;
		return this.unresolvedImport(cpu, dll, fn);
	}

	private getUwpHost(): UwpRuntimeHost {
		if (!this.uwpHost) {
			this.uwpHost = new UwpRuntimeHost({
				kernel: this.kernel,
				imports: this.imports,
			});
		}
		return this.uwpHost;
	}

	// =========================================================================
	// kernel32.dll
	// =========================================================================
	private async dispatchKernel32(cpu: X86Cpu, fn: string, allowUnhandled = false): Promise<void> {
		switch (fn) {
			case 'ExitProcess': {
				const code = this.readArg(cpu, 0) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				this.notifyProcessExit(code, 'exit-process');
				return;
			}

			case '__ProcessReturn': {
				const code = cpu.eax | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				this.notifyProcessExit(code, 'exit-process');
				return;
			}

			case 'EnumSystemCodePagesA':
			case 'EnumSystemCodePagesW': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'FreeResource': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'OpenFile': {
				// HFILE OpenFile(LPCSTR lpFileName, LPOFSTRUCT lpReOpenBuff, UINT uStyle)
				const lpFileName = this.readArg(cpu, 0);
				const lpReOpenBuff = this.readArg(cpu, 1);
				const uStyle = this.readArg(cpu, 2) >>> 0;
				const rawPath = lpFileName !== 0 ? this.mem.readCString(lpFileName) : '';
				const OF_CREATE = 0x1000;
				const OF_EXIST = 0x4000;
				const OF_DELETE = 0x0200;
				const disp = (uStyle & OF_CREATE) !== 0 ? 2 /* FILE_CREATE/OVERWRITE_IF */ : 1 /* FILE_OPEN */;
				const access = (uStyle & 3) === 0 ? NtAccessMask.GENERIC_READ : NtAccessMask.GENERIC_READ | NtAccessMask.GENERIC_WRITE;

				let targetPath = rawPath;
				let res = await this.kernel.NtCreateFile(targetPath, access, disp, false);
				if (!ntSuccess(res.status)) {
					// Case-insensitive lookup in parent directory for lowercase extracted bundle files
					const posix = this.kernel.objectManager.windowsToPosix(rawPath);
					const slash = posix.lastIndexOf('/');
					const dir = slash > 0 ? posix.slice(0, slash) : '/';
					const baseLower = posix.slice(slash + 1).toLowerCase();
					try {
						const entries = await this.kernel.fs.readdir(dir);
						const match = entries.find((e) => e.toLowerCase() === baseLower);
						if (match) {
							const winSlash = Math.max(rawPath.lastIndexOf('\\'), rawPath.lastIndexOf('/'));
							targetPath = winSlash >= 0 ? rawPath.slice(0, winSlash + 1) + match : match;
							res = await this.kernel.NtCreateFile(targetPath, access, disp, false);
						}
					} catch {
						// Ignore missing parent directory
					}
				}
				if (!ntSuccess(res.status)) {
					this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
					this.returnStdcall(cpu, 0xffff_ffff, 3); // HFILE_ERROR
					return;
				}
				if (lpReOpenBuff !== 0) {
					this.mem.zero(lpReOpenBuff, 136);
					this.mem.writeU8(lpReOpenBuff + 0, 136); // cBytes
					this.mem.writeU8(lpReOpenBuff + 1, 1); // fFixedDisk
					this.mem.writeCString(lpReOpenBuff + 8, targetPath, 128);
				}
				if ((uStyle & (OF_EXIST | OF_DELETE)) !== 0) {
					this.kernel.NtClose(res.handle);
					this.returnStdcall(cpu, 1, 3);
					return;
				}
				const guestHandle = this.nextGuestFileHandle;
				this.nextGuestFileHandle += 4;
				const posixPath = this.kernel.objectManager.windowsToPosix(targetPath);
				this.fileHandles.set(guestHandle, { ntHandle: res.handle, posixPath, position: 0 });
				this.mem.setLastError(0);
				this.returnStdcall(cpu, guestHandle, 3);
				return;
			}

			case '_lopen':
			case '_lcreat': {
				const lpPathName = this.readArg(cpu, 0);
				const mode = this.readArg(cpu, 1) >>> 0;
				const rawPath = lpPathName !== 0 ? this.mem.readCString(lpPathName) : '';
				const disp = fn === '_lcreat' ? 5 /* FILE_OVERWRITE_IF */ : 1 /* FILE_OPEN */;
				const access = fn === '_lcreat' || (mode & 3) !== 0
					? NtAccessMask.GENERIC_READ | NtAccessMask.GENERIC_WRITE
					: NtAccessMask.GENERIC_READ;
				let targetPath = rawPath;
				let res = await this.kernel.NtCreateFile(targetPath, access, disp, false);
				if (!ntSuccess(res.status) && fn === '_lopen') {
					const posix = this.kernel.objectManager.windowsToPosix(rawPath);
					const slash = posix.lastIndexOf('/');
					const dir = slash > 0 ? posix.slice(0, slash) : '/';
					const baseLower = posix.slice(slash + 1).toLowerCase();
					try {
						const entries = await this.kernel.fs.readdir(dir);
						const match = entries.find((e) => e.toLowerCase() === baseLower);
						if (match) {
							const winSlash = Math.max(rawPath.lastIndexOf('\\'), rawPath.lastIndexOf('/'));
							targetPath = winSlash >= 0 ? rawPath.slice(0, winSlash + 1) + match : match;
							res = await this.kernel.NtCreateFile(targetPath, access, disp, false);
						}
					} catch {
						// Ignore
					}
				}
				if (!ntSuccess(res.status)) {
					this.mem.setLastError(2);
					this.returnStdcall(cpu, 0xffff_ffff, 2);
					return;
				}
				const guestHandle = this.nextGuestFileHandle;
				this.nextGuestFileHandle += 4;
				const posixPath = this.kernel.objectManager.windowsToPosix(targetPath);
				this.fileHandles.set(guestHandle, { ntHandle: res.handle, posixPath, position: 0 });
				this.mem.setLastError(0);
				this.returnStdcall(cpu, guestHandle, 2);
				return;
			}

			case '_lread':
			case '_hread': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const uBytes = this.readArg(cpu, 2) >>> 0;
				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				const directData = rec.direct ? await this.directVfs.read(rec.direct, rec.position, uBytes) : null;
				const res = directData
					? { data: directData, bytesRead: directData.byteLength }
					: await this.fileReadCache.read(rec.posixPath, rec.position, uBytes);
				if (!res) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				if (res.bytesRead > 0 && lpBuffer !== 0) {
					this.mem.writeBytes(lpBuffer, res.data);
					rec.position += res.bytesRead;
				}
				this.returnStdcall(cpu, res.bytesRead >>> 0, 3);
				return;
			}

			case '_lwrite':
			case '_hwrite': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const uBytes = this.readArg(cpu, 2) >>> 0;
				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				try {
					const chunk = uBytes > 0 ? this.mem.readBytes(lpBuffer, uBytes) : new Uint8Array(0);
					if (rec.direct) {
						// a zero-byte _lwrite truncates the file at the current position
						if (uBytes === 0) await this.directVfs.truncate(rec.direct, rec.position);
						else rec.position += await this.directVfs.write(rec.direct, rec.position, chunk);
						this.returnStdcall(cpu, chunk.byteLength >>> 0, 3);
						return;
					}
					let existing: Uint8Array;
					try {
						existing = await this.kernel.fs.readFileBytes(rec.posixPath);
					} catch {
						existing = new Uint8Array(0);
					}
					const outLen = Math.max(existing.byteLength, rec.position + chunk.byteLength);
					const merged = new Uint8Array(outLen);
					merged.set(existing, 0);
					merged.set(chunk, rec.position);
					await this.kernel.fs.writeFileBytes(rec.posixPath, merged);
					rec.position += chunk.byteLength;
					this.returnStdcall(cpu, chunk.byteLength >>> 0, 3);
				} catch {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
				}
				return;
			}

			case '_llseek': {
				const hFile = this.readArg(cpu, 0);
				const offset = this.readArg(cpu, 1) | 0;
				const origin = this.readArg(cpu, 2) >>> 0;
				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				const size = await this.fileHandleSize(rec);
				let next = rec.position;
				if (origin === 0) next = offset;
				else if (origin === 1) next = rec.position + offset;
				else if (origin === 2) next = size + offset;
				rec.position = Math.max(0, next);
				this.returnStdcall(cpu, rec.position >>> 0, 3);
				return;
			}

			case '_lclose': {
				const hFile = this.readArg(cpu, 0);
				const rec = this.fileHandles.get(hFile);
				if (rec) {
					if (rec.direct) this.directVfs.release(rec.direct);
					else this.kernel.NtClose(rec.ntHandle);
					this.fileHandles.delete(hFile);
					this.returnStdcall(cpu, 0, 1);
				} else {
					this.returnStdcall(cpu, 0xffff_ffff, 1);
				}
				return;
			}

			case 'GlobalAddAtomA':
			case 'GlobalAddAtomW':
			case 'AddAtomA':
			case 'AddAtomW': {
				const isWide = fn.endsWith('W');
				const lpStr = this.readArg(cpu, 0);
				if (lpStr === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				if ((lpStr >>> 16) === 0) {
					this.returnStdcall(cpu, lpStr & 0xffff, 1);
					return;
				}
				const name = this.readStr(lpStr, isWide);
				const key = name.toLowerCase();
				let atom = this.atomByName.get(key);
				if (atom === undefined) {
					atom = this.nextAtom++;
					this.atomByName.set(key, atom);
					this.atomTable.set(atom, name);
				}
				this.returnStdcall(cpu, atom, 1);
				return;
			}

			case 'GlobalFindAtomA':
			case 'GlobalFindAtomW':
			case 'FindAtomA':
			case 'FindAtomW': {
				const isWide = fn.endsWith('W');
				const lpStr = this.readArg(cpu, 0);
				if (lpStr === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				if ((lpStr >>> 16) === 0) {
					this.returnStdcall(cpu, lpStr & 0xffff, 1);
					return;
				}
				const name = this.readStr(lpStr, isWide);
				const atom = this.atomByName.get(name.toLowerCase()) ?? 0;
				this.returnStdcall(cpu, atom, 1);
				return;
			}

			case 'GlobalDeleteAtom':
			case 'DeleteAtom': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GlobalGetAtomNameA':
			case 'GlobalGetAtomNameW':
			case 'GetAtomNameA':
			case 'GetAtomNameW': {
				const isWide = fn.endsWith('W');
				const atom = this.readArg(cpu, 0) & 0xffff;
				const buf = this.readArg(cpu, 1);
				const nSize = this.readArg(cpu, 2) | 0;
				const name = this.atomTable.get(atom) ?? '';
				if (buf !== 0 && nSize > 0) {
					const written = this.writeStr(buf, name, isWide, nSize);
					this.returnStdcall(cpu, written, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'TerminateProcess': {
				const hProcess = this.readArg(cpu, 0) >>> 0;
				const code = this.readArg(cpu, 1) | 0;
				const targetPid =
					hProcess === 0xffff_ffff
						? this.pid
						: (this.openProcessHandles.get(hProcess) ??
							((hProcess & 0xffff_0000) === 0x0009_0000 ? (hProcess & 0xffff) : this.pid));
				if (targetPid !== this.pid) {
					const provider = this.libernt.getSystemProvider();
					if (provider?.terminateProcess) {
						const ok = provider.terminateProcess(targetPid);
						if (!ok) {
							this.mem.setLastError(5); // ERROR_ACCESS_DENIED
							this.returnStdcall(cpu, 0, 2);
							return;
						}
						this.returnStdcall(cpu, 1, 2);
						return;
					}
				}
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetStdHandle': {
				const nStdHandle = this.readArg(cpu, 0) >>> 0;
				let h = INVALID_HANDLE_U32;
				if (nStdHandle === STD_INPUT_HANDLE) h = this.stdInHandle;
				else if (nStdHandle === STD_OUTPUT_HANDLE) h = this.stdOutHandle;
				else if (nStdHandle === STD_ERROR_HANDLE) h = this.stdErrHandle;
				this.returnStdcall(cpu, h, 1);
				return;
			}

			case 'SetStdHandle': {
				const nStdHandle = this.readArg(cpu, 0) >>> 0;
				const h = this.readArg(cpu, 1) >>> 0;
				if (nStdHandle === STD_INPUT_HANDLE) this.stdInHandle = h;
				else if (nStdHandle === STD_OUTPUT_HANDLE) this.stdOutHandle = h;
				else if (nStdHandle === STD_ERROR_HANDLE) this.stdErrHandle = h;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'WriteFile': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nBytes = this.readArg(cpu, 2);
				const lpWritten = this.readArg(cpu, 3);
				const data = this.mem.readBytes(lpBuffer, nBytes);

				if (hFile === HANDLE_STDOUT) {
					this.writeStdout(this.dec.decode(data));
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, data.length);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (hFile === HANDLE_STDERR) {
					this.writeStderr(this.dec.decode(data));
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, data.length);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (this.pipes.isPipeOrDeviceHandle(hFile)) {
					const res = this.pipes.writeHandle(hFile, data);
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, res.bytesWritten);
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, res.ok ? 1 : 0, 5);
					return;
				}

				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					const crtStream = hFile >= 0x1000 && hFile < 0x2000
						? this.getMsvcrtStreamsByFd()?.get(hFile - 0x1000)
						: undefined;
					if (crtStream) {
						if (!crtStream.writable) {
							this.mem.setLastError(5); // ERROR_ACCESS_DENIED
							if (lpWritten !== 0) this.mem.writeU32(lpWritten, 0);
							this.returnStdcall(cpu, 0, 5);
							return;
						}
						if (data.length > 0) {
							const endPos = crtStream.pos + data.length;
							if (endPos > crtStream.data.length) {
								const next = new Uint8Array(Math.max(endPos, crtStream.data.length * 2 || 256));
								next.set(crtStream.data.subarray(0, crtStream.size), 0);
								crtStream.data = next;
							}
							crtStream.data.set(data, crtStream.pos);
							crtStream.pos = endPos;
							if (endPos > crtStream.size) crtStream.size = endPos;
							crtStream.dirty = true;
						}
						if (lpWritten !== 0) this.mem.writeU32(lpWritten, data.length);
						this.returnStdcall(cpu, 1, 5);
						return;
					}
					this.mem.setLastError(6); // ERROR_INVALID_HANDLE
					this.returnStdcall(cpu, 0, 5);
					return;
				}

				if (rec.direct) {
					const written = await this.directVfs.write(rec.direct, rec.position, data);
					rec.position += written;
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, written);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				const res = await this.kernel.NtWriteFile(rec.ntHandle, data, rec.position);
				if (!ntSuccess(res.status)) {
					this.mem.setLastError(5); // ERROR_ACCESS_DENIED
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, 0);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				rec.position += res.bytesWritten;
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, res.bytesWritten);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'ReadFile': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nBytes = this.readArg(cpu, 2);
				const lpRead = this.readArg(cpu, 3);

				if (this.isConsoleInputHandle(hFile)) {
					const avail = Math.max(0, this.stdinBuffer.length - this.stdinPos);
					if (avail > 0) {
						const take = Math.min(avail, nBytes);
						this.mem.writeBytes(lpBuffer, this.stdinBuffer.subarray(this.stdinPos, this.stdinPos + take));
						this.stdinPos += take;
						if (lpRead !== 0) this.mem.writeU32(lpRead, take);
						this.returnStdcall(cpu, 1, 5);
						return;
					}
					if (this.conhost.allocated) {
						if (this.conhost.consumeCtrlC()) {
							if (lpRead !== 0) this.mem.writeU32(lpRead, 0);
							this.mem.setLastError(995); // ERROR_OPERATION_ABORTED
							this.returnStdcall(cpu, 0, 5);
							return;
						}
						const str = this.conhost.readChars(Math.max(1, nBytes));
						if (str === null) {
							this.waitingForConsoleInput = true;
							return;
						}
						const encoded = this.enc.encode(str);
						const take = Math.min(encoded.length, nBytes);
						if (take > 0) {
							this.mem.writeBytes(lpBuffer, encoded.subarray(0, take));
						}
						if (lpRead !== 0) this.mem.writeU32(lpRead, take);
						this.returnStdcall(cpu, 1, 5);
						return;
					}
					if (lpRead !== 0) this.mem.writeU32(lpRead, 0);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (this.pipes.isPipeOrDeviceHandle(hFile)) {
					const res = this.pipes.readHandle(hFile, nBytes);
					if (res.data.length > 0) {
						this.mem.writeBytes(lpBuffer, res.data);
					}
					if (lpRead !== 0) this.mem.writeU32(lpRead, res.data.length);
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, res.ok ? 1 : 0, 5);
					return;
				}

				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					const crtStream = hFile >= 0x1000 && hFile < 0x2000
						? this.getMsvcrtStreamsByFd()?.get(hFile - 0x1000)
						: undefined;
					if (crtStream) {
						if (!crtStream.readable) {
							this.mem.setLastError(5); // ERROR_ACCESS_DENIED
							if (lpRead !== 0) this.mem.writeU32(lpRead, 0);
							this.returnStdcall(cpu, 0, 5);
							return;
						}
						const avail = Math.max(0, crtStream.size - crtStream.pos);
						const take = Math.min(avail, nBytes);
						if (take > 0) {
							this.mem.writeBytes(lpBuffer, crtStream.data.subarray(crtStream.pos, crtStream.pos + take));
							crtStream.pos += take;
						}
						if (lpRead !== 0) this.mem.writeU32(lpRead, take);
						this.returnStdcall(cpu, 1, 5);
						return;
					}
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}

				const directData = rec.direct ? await this.directVfs.read(rec.direct, rec.position, nBytes) : null;
				const res = directData
					? { data: directData, bytesRead: directData.byteLength }
					: (await this.fileReadCache.read(rec.posixPath, rec.position, nBytes)) ??
						(await this.kernel.NtReadFile(rec.ntHandle, nBytes, rec.position));
				if (res.bytesRead > 0) {
					this.mem.writeBytes(lpBuffer, res.data);
					rec.position += res.bytesRead;
				}
				if (lpRead !== 0) this.mem.writeU32(lpRead, res.bytesRead);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'CreateFileA':
			case 'CreateFileW': {
				const lpFileName = this.readArg(cpu, 0);
				const dwDesiredAccess = this.readArg(cpu, 1);
				const dwCreationDisposition = this.readArg(cpu, 4);
				const dwFlagsAndAttributes = this.readArg(cpu, 5) >>> 0;

				const rawPath = this.readStr(lpFileName, fn === 'CreateFileW');
				const deviceHandle = this.pipes.openDevice(rawPath);
				if (deviceHandle !== null) {
					this.mem.setLastError(deviceHandle === INVALID_HANDLE_U32 ? this.pipes.lastError : 0);
					this.returnStdcall(cpu, deviceHandle, 7);
					return;
				}
				const resolvedPath = resolveWinDevicePath(rawPath);
				const path =
					resolvedPath.kind === 'extended-file' || resolvedPath.kind === 'unc' || resolvedPath.kind === 'file'
						? resolvedPath.normalizedPath
						: rawPath;
				const cwdPosix = this.kernel.objectManager.windowsToPosix(this.currentDir);
				// the path resolves once to a VFS file object that ReadFile and WriteFile use
				// directly; directories open only for reading unless FILE_FLAG_BACKUP_SEMANTICS
				const wantsWrite = (dwDesiredAccess & (0x4000_0000 | 0x1000_0000 | 0x2 | 0x4)) !== 0;
				const backupSemantics = (dwFlagsAndAttributes & 0x0200_0000) !== 0;
				const opened = await this.directVfs.open(
					this.kernel.objectManager.windowsToPosix(path, cwdPosix),
					wantsWrite && !backupSemantics,
					dwCreationDisposition >>> 0,
				);
				if ('error' in opened) {
					this.mem.setLastError(opened.error);
					this.returnStdcall(cpu, INVALID_HANDLE_U32, 7);
					return;
				}
				const guestHandle = this.nextGuestFileHandle;
				this.nextGuestFileHandle += 4;
				// opened.posixPath is the stored spelling (Cave Story opens data\stage\ for data/Stage/)
				this.fileHandles.set(guestHandle, { ntHandle: 0, posixPath: opened.posixPath, position: 0, direct: opened.file });
				const disp = dwCreationDisposition >>> 0;
				this.mem.setLastError(opened.existed && (disp === OPEN_ALWAYS || disp === CREATE_ALWAYS) ? ERROR_ALREADY_EXISTS : 0);
				this.returnStdcall(cpu, guestHandle, 7);
				return;
			}

			case 'CloseHandle': {
				const hObject = this.readArg(cpu, 0);
				const rec = this.fileHandles.get(hObject);
				if (rec) {
					if (rec.direct) this.directVfs.release(rec.direct);
					else this.kernel.NtClose(rec.ntHandle);
					this.fileHandles.delete(hObject);
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (hObject === HANDLE_STDIN || hObject === HANDLE_STDOUT || hObject === HANDLE_STDERR) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (this.pipes.isPipeOrDeviceHandle(hObject)) {
					const ok = this.pipes.closeHandle(hObject);
					this.mem.setLastError(ok ? 0 : this.pipes.lastError);
					this.returnStdcall(cpu, ok ? 1 : 0, 1);
					return;
				}
				if (this.threads.closeHandle(hObject)) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (hObject >= 0x0006_0000 && hObject < this.nextSyncHandle) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (this.fileMappings.has(hObject)) {
					this.fileMappings.delete(hObject);
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (this.toolhelpSnapshots.delete(hObject)) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (
					(hObject >= 0x0007_0000 && hObject <= 0x000b_ffff) ||
					hObject === 0xffff_ffff ||
					hObject === 0xffff_fffe
				) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				this.mem.setLastError(6);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'IsThreadAFiber': {
				// Return TRUE so Chromium/Supermium wWinMain skips the fiber stack-switch trampoline.
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'ConvertThreadToFiber': {
				const param = this.readArg(cpu, 0);
				const fiberPtr = this.mem.heapAlloc(64);
				if (fiberPtr !== 0) this.mem.writeU32(fiberPtr, param);
				this.returnStdcall(cpu, fiberPtr, 1);
				return;
			}

			case 'ConvertThreadToFiberEx': {
				const param = this.readArg(cpu, 0);
				const fiberPtr = this.mem.heapAlloc(64);
				if (fiberPtr !== 0) this.mem.writeU32(fiberPtr, param);
				this.returnStdcall(cpu, fiberPtr, 2);
				return;
			}

			case 'GetFileType': {
				const hFile = this.readArg(cpu, 0);
				if (hFile === HANDLE_STDIN || hFile === HANDLE_STDOUT || hFile === HANDLE_STDERR) {
					this.returnStdcall(cpu, 2, 1); // FILE_TYPE_CHAR
					return;
				}
				if (this.pipes.isPipeOrDeviceHandle(hFile)) {
					this.returnStdcall(cpu, this.pipes.getFileType(hFile), 1);
					return;
				}
				if (this.fileHandles.has(hFile)) {
					this.returnStdcall(cpu, 1, 1); // FILE_TYPE_DISK
					return;
				}
				if (hFile >= 0x1000 && hFile < 0x2000) {
					const crtStream = this.getMsvcrtStreamsByFd()?.get(hFile - 0x1000);
					if (crtStream) {
						this.returnStdcall(cpu, crtStream.kind === 'file' ? 1 : 2, 1);
						return;
					}
				}
				this.returnStdcall(cpu, 0, 1); // FILE_TYPE_UNKNOWN
				return;
			}

			case 'SetFilePointer': {
				const hFile = this.readArg(cpu, 0);
				const lDistanceToMove = this.readArg(cpu, 1) | 0;
				const lpDistanceToMoveHigh = this.readArg(cpu, 2);
				const dwMoveMethod = this.readArg(cpu, 3);
				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, INVALID_HANDLE_U32, 4);
					return;
				}
				const fileSize = await this.fileHandleSize(rec);
				let newPos = rec.position;
				if (dwMoveMethod === 0) newPos = lDistanceToMove; // FILE_BEGIN
				else if (dwMoveMethod === 1) newPos = rec.position + lDistanceToMove; // FILE_CURRENT
				else if (dwMoveMethod === 2) newPos = fileSize + lDistanceToMove; // FILE_END
				rec.position = Math.max(0, newPos);
				if (lpDistanceToMoveHigh !== 0) this.mem.writeU32(lpDistanceToMoveHigh, 0);
				this.returnStdcall(cpu, rec.position >>> 0, 4);
				return;
			}

			case 'GetFileSize': {
				const hFile = this.readArg(cpu, 0);
				const lpFileSizeHigh = this.readArg(cpu, 1);
				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, INVALID_HANDLE_U32, 2);
					return;
				}
				const size = await this.fileHandleSize(rec);
				if (lpFileSizeHigh !== 0) this.mem.writeU32(lpFileSizeHigh, Math.floor(size / 0x1_0000_0000) >>> 0);
				this.returnStdcall(cpu, size >>> 0, 2);
				return;
			}

			case 'GetFileSizeEx': {
				const hFile = this.readArg(cpu, 0);
				const lpFileSize = this.readArg(cpu, 1);
				const rec = this.fileHandles.get(hFile);
				if (!rec || lpFileSize === 0) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const size = await this.fileHandleSize(rec);
				this.mem.writeU32(lpFileSize, size >>> 0);
				this.mem.writeU32(lpFileSize + 4, Math.floor(size / 0x1_0000_0000) >>> 0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetFileAttributesA':
			case 'GetFileAttributesW': {
				const lpFileName = this.readArg(cpu, 0);
				const path = this.readStr(lpFileName, fn === 'GetFileAttributesW');
				if (path === '') {
					this.failEmptyPath(cpu, INVALID_HANDLE_U32, 1);
					return;
				}
				const found = await this.directVfs.resolve(this.winToPosix(path));
				if (found) {
					this.returnStdcall(cpu, found.stat.isDirectory ? 0x10 : 0x80, 1);
					return;
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, INVALID_HANDLE_U32, 1);
				return;
			}

			case 'GetFileAttributesExA':
			case 'GetFileAttributesExW': {
				const isWide = fn === 'GetFileAttributesExW';
				const lpFileName = this.readArg(cpu, 0);
				const lpFileInfo = this.readArg(cpu, 2);
				const path = this.readStr(lpFileName, isWide);
				if (path === '') {
					this.failEmptyPath(cpu, 0, 3);
					return;
				}
				const found = await this.directVfs.resolve(this.winToPosix(path));
				if (found) {
					this.writeFileAttributeData(lpFileInfo, found.stat);
					this.returnStdcall(cpu, 1, 3);
					return;
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'CopyFileA':
			case 'CopyFileW': {
				const isWide = fn === 'CopyFileW';
				const srcPath = this.readStr(this.readArg(cpu, 0), isWide);
				const dstPath = this.readStr(this.readArg(cpu, 1), isWide);
				const failIfExists = this.readArg(cpu, 2) !== 0;
				const srcPosix = this.winToPosix(srcPath);
				const dstPosix = this.winToPosix(dstPath);
				try {
					if (failIfExists && (await this.kernel.fs.exists(dstPosix))) {
						this.mem.setLastError(80); // ERROR_FILE_EXISTS
						this.returnStdcall(cpu, 0, 3);
						return;
					}
					if (await this.kernel.fs.exists(srcPosix)) {
						const bytes = await this.kernel.fs.readFileBytes(srcPosix);
						await this.kernel.fs.writeFileBytes(dstPosix, bytes);
						this.returnStdcall(cpu, 1, 3);
						return;
					}
				} catch {
					// Fall through
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'MoveFileA':
			case 'MoveFileW':
			case 'MoveFileExA':
			case 'MoveFileExW': {
				const isWide = fn === 'MoveFileW' || fn === 'MoveFileExW';
				const argCount = fn.endsWith('ExA') || fn.endsWith('ExW') ? 3 : 2;
				const srcPath = this.readStr(this.readArg(cpu, 0), isWide);
				const dstPath = this.readStr(this.readArg(cpu, 1), isWide);
				const srcPosix = this.winToPosix(srcPath);
				const dstPosix = this.winToPosix(dstPath);
				try {
					if (await this.kernel.fs.exists(srcPosix)) {
						const bytes = await this.kernel.fs.readFileBytes(srcPosix);
						await this.kernel.fs.writeFileBytes(dstPosix, bytes);
						if (srcPosix !== dstPosix) {
							await this.kernel.fs.rm(srcPosix);
						}
						this.returnStdcall(cpu, 1, argCount);
						return;
					}
				} catch {
					// Fall through to error
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, argCount);
				return;
			}

			case 'ReplaceFileA':
			case 'ReplaceFileW': {
				const isWide = fn === 'ReplaceFileW';
				const dstPath = this.readStr(this.readArg(cpu, 0), isWide);
				const srcPath = this.readStr(this.readArg(cpu, 1), isWide);
				const dstPosix = this.winToPosix(dstPath);
				const srcPosix = this.winToPosix(srcPath);
				try {
					if (await this.kernel.fs.exists(srcPosix)) {
						const bytes = await this.kernel.fs.readFileBytes(srcPosix);
						await this.kernel.fs.writeFileBytes(dstPosix, bytes);
						if (srcPosix !== dstPosix) {
							await this.kernel.fs.rm(srcPosix);
						}
						this.returnStdcall(cpu, 1, 6);
						return;
					}
				} catch {
					// Fall through to error
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'SetFileInformationByHandle': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetLongPathNameA':
			case 'GetLongPathNameW': {
				const isWide = fn === 'GetLongPathNameW';
				const srcPtr = this.readArg(cpu, 0);
				const dstPtr = this.readArg(cpu, 1);
				const cchBuf = this.readArg(cpu, 2) >>> 0;
				const src = srcPtr !== 0 ? this.readStr(srcPtr, isWide) : '';
				if (!src) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (dstPtr === 0 || cchBuf < src.length + 1) {
					this.returnStdcall(cpu, src.length + 1, 3);
					return;
				}
				this.writeStr(dstPtr, src, isWide, cchBuf);
				this.returnStdcall(cpu, src.length, 3);
				return;
			}

			case 'GetThreadPreferredUILanguages':
			case 'GetUserPreferredUILanguages':
			case 'GetSystemPreferredUILanguages': {
				const pNumLangs = this.readArg(cpu, 1);
				const pBuf = this.readArg(cpu, 2);
				const pBufLen = this.readArg(cpu, 3);
				const lang = 'en-US';
				const needed = lang.length + 2; // double-NUL terminated
				if (pNumLangs !== 0) this.mem.writeU32(pNumLangs, 1);
				const avail = pBufLen !== 0 ? this.mem.readU32(pBufLen) >>> 0 : 0;
				if (pBufLen !== 0) this.mem.writeU32(pBufLen, needed);
				if (pBuf === 0) {
					this.returnStdcall(cpu, 1, 4);
					return;
				}
				if (avail < needed) {
					this.mem.setLastError(122); // ERROR_INSUFFICIENT_BUFFER
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				for (let i = 0; i < lang.length; i++) {
					this.mem.writeU16(pBuf + i * 2, lang.charCodeAt(i));
				}
				this.mem.writeU16(pBuf + lang.length * 2, 0);
				this.mem.writeU16(pBuf + (lang.length + 1) * 2, 0);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'DeleteFileA':
			case 'DeleteFileW': {
				const lpFileName = this.readArg(cpu, 0);
				const path = this.readStr(lpFileName, fn === 'DeleteFileW');
				const posix = this.winToPosix(path);
				try {
					if (await this.kernel.fs.exists(posix)) {
						await this.kernel.fs.rm(posix);
						this.returnStdcall(cpu, 1, 1);
						return;
					}
				} catch {
					// Ignore
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'CreateDirectoryA':
			case 'CreateDirectoryW': {
				const lpPathName = this.readArg(cpu, 0);
				if (lpPathName === 0) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const path = this.readStr(lpPathName, fn === 'CreateDirectoryW');
				const posix = this.winToPosix(path);
				try {
					if (await this.kernel.fs.exists(posix)) {
						this.mem.setLastError(183); // ERROR_ALREADY_EXISTS
						this.returnStdcall(cpu, 0, 2);
						return;
					}
					await this.kernel.fs.mkdir(posix, { recursive: true });
					this.returnStdcall(cpu, 1, 2);
					return;
				} catch {
					this.mem.setLastError(3); // ERROR_PATH_NOT_FOUND
					this.returnStdcall(cpu, 0, 2);
					return;
				}
			}

			case 'RemoveDirectoryA':
			case 'RemoveDirectoryW': {
				const lpPathName = this.readArg(cpu, 0);
				if (lpPathName === 0) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const path = this.readStr(lpPathName, fn === 'RemoveDirectoryW');
				const posix = this.winToPosix(path);
				try {
					if (await this.kernel.fs.exists(posix)) {
						await this.kernel.fs.rm(posix);
						this.returnStdcall(cpu, 1, 1);
						return;
					}
				} catch {
					// Ignore
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'FlushFileBuffers': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetHandleCount': {
				const uNumber = this.readArg(cpu, 0);
				this.returnStdcall(cpu, uNumber, 1);
				return;
			}

			case 'GetCommandLineA':
				this.returnStdcall(cpu, this.cmdLineAAddr, 0);
				return;

			case 'GetCommandLineW':
				this.returnStdcall(cpu, this.cmdLineWAddr, 0);
				return;

			case 'GetStartupInfoA':
			case 'GetStartupInfoW': {
				const lpInfo = this.readArg(cpu, 0);
				if (lpInfo !== 0) {
					if (this.isX64Cpu(cpu)) {
						this.mem.zero(lpInfo, 104);
						this.mem.writeU32(lpInfo + 0, 104); // cb
						this.mem.writeU32(lpInfo + 60, 0x0000_0001); // STARTF_USESHOWWINDOW
						this.mem.writeU16(lpInfo + 64, 1); // SW_SHOWNORMAL
						this.mem.writeU64(lpInfo + 80, BigInt(this.stdInHandle >>> 0));
						this.mem.writeU64(lpInfo + 88, BigInt(this.stdOutHandle >>> 0));
						this.mem.writeU64(lpInfo + 96, BigInt(this.stdErrHandle >>> 0));
					} else {
						this.mem.zero(lpInfo, 68);
						this.mem.writeU32(lpInfo + 0, 68); // cb
						this.mem.writeU32(lpInfo + 44, 0x0000_0001); // STARTF_USESHOWWINDOW
						this.mem.writeU16(lpInfo + 48, 1); // SW_SHOWNORMAL
						this.mem.writeU32(lpInfo + 56, this.stdInHandle);
						this.mem.writeU32(lpInfo + 60, this.stdOutHandle);
						this.mem.writeU32(lpInfo + 64, this.stdErrHandle);
					}
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetEnvironmentStrings':
			case 'GetEnvironmentStringsA': {
				let block = '';
				for (const [k, v] of this.env.entries()) {
					block += `${k}=${v}\0`;
				}
				block += '\0';
				const addr = this.mem.heapAlloc(block.length, true);
				for (let i = 0; i < block.length; i++) {
					this.mem.writeU8(addr + i, block.charCodeAt(i) & 0xff);
				}
				this.returnStdcall(cpu, addr, 0);
				return;
			}

			case 'GetEnvironmentStringsW': {
				let block = '';
				for (const [k, v] of this.env.entries()) {
					block += `${k}=${v}\0`;
				}
				block += '\0';
				const addr = this.mem.heapAlloc(block.length * 2, true);
				for (let i = 0; i < block.length; i++) {
					this.mem.writeU16(addr + i * 2, block.charCodeAt(i) & 0xffff);
				}
				this.returnStdcall(cpu, addr, 0);
				return;
			}

			case 'FreeEnvironmentStringsA':
			case 'FreeEnvironmentStringsW': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.heapFree(ptr);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetEnvironmentVariableA':
			case 'GetEnvironmentVariableW': {
				const isWide = fn === 'GetEnvironmentVariableW';
				const lpName = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nSize = this.readArg(cpu, 2);
				const name = this.readStr(lpName, isWide).toUpperCase();
				const val = this.env.get(name);
				if (val === undefined) {
					this.mem.setLastError(203); // ERROR_ENVVAR_NOT_FOUND
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpBuffer !== 0 && nSize > val.length) {
					this.writeStr(lpBuffer, val, isWide, nSize);
					this.returnStdcall(cpu, val.length, 3);
				} else {
					this.returnStdcall(cpu, val.length + 1, 3);
				}
				return;
			}

			case 'SetEnvironmentVariableA':
			case 'SetEnvironmentVariableW': {
				const isWide = fn === 'SetEnvironmentVariableW';
				const lpName = this.readArg(cpu, 0);
				const lpValue = this.readArg(cpu, 1);
				const name = this.readStr(lpName, isWide).toUpperCase();
				if (lpValue === 0) {
					this.env.delete(name);
				} else {
					this.env.set(name, this.readStr(lpValue, isWide));
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetModuleHandleA':
			case 'GetModuleHandleW': {
				const lpName = this.readArg(cpu, 0);
				if (lpName === 0) {
					this.returnStdcall(cpu, this.mainModuleBase, 1);
					return;
				}
				const name = this.readStr(lpName, fn === 'GetModuleHandleW').toLowerCase();
				const handle = this.moduleHandleForName(name);
				if (handle === 0) this.mem.setLastError(126); // ERROR_MOD_NOT_FOUND
				this.returnStdcall(cpu, handle, 1);
				return;
			}

			case 'GetModuleHandleExA':
			case 'GetModuleHandleExW': {
				const dwFlags = this.readArg(cpu, 0) >>> 0;
				const lpName = this.readArg(cpu, 1);
				const phModule = this.readArg(cpu, 2);
				let handle = this.mainModuleBase;
				if ((dwFlags & 0x0000_0004) !== 0) {
					// GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS
					handle = this.mainModuleBase;
				} else if (lpName !== 0) {
					const name = this.readStr(lpName, fn === 'GetModuleHandleExW').toLowerCase();
					const found = this.moduleLookup?.findModule?.(name);
					if (found) {
						handle = found;
					} else {
						const baseName = name.slice(Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/')) + 1);
						const mainBaseName = this.mainModulePath
							.slice(Math.max(this.mainModulePath.lastIndexOf('\\'), this.mainModulePath.lastIndexOf('/')) + 1)
							.toLowerCase();
						if (baseName === mainBaseName) {
							handle = this.mainModuleBase;
						} else {
							if (phModule !== 0) this.mem.writeU32(phModule, 0);
							this.mem.setLastError(126); // ERROR_MOD_NOT_FOUND
							this.returnStdcall(cpu, 0, 3);
							return;
						}
					}
				}
				if (phModule !== 0) {
					this.mem.writeU32(phModule, handle);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'OpenProcessToken':
			case 'OpenThreadToken':
			case 'SetThreadToken': {
				this.dispatchAdvapi32(cpu, fn);
				return;
			}

			case 'WilFailureNotifyWatchers': {
				// void WINAPI WilFailureNotifyWatchers(UINT32 reserved, const FailureInfo*, FailureStatus*)
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'LogStagedFeatureUsage': {
				// void WINAPI LogStagedFeatureUsage(UINT32 featureId, UINT32 stage, UINT8 flags)
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RecordFeatureUsage': {
				// void WINAPI RecordFeatureUsage(UINT32 featureId, UINT32 kind, UINT32 addend, const char* originName)
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'RecordFeatureError': {
				// void WINAPI RecordFeatureError(UINT32 featureId, const FEATURE_ERROR* error)
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'TestCreate': {
				// Windows 11 TIP (Test-In-Production) API in kernelbase.dll (6 stdcall args)
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'TestOpen':
			case 'TestQueryData': {
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'TestUnlockData': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'TestClose':
			case 'TestReport': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'CreateThreadpoolTimer': {
				// PTP_TIMER CreateThreadpoolTimer(PTP_TIMER_CALLBACK pfnti, PVOID pv, PTP_CALLBACK_ENVIRON pcbe)
				const handle = this.mem.heapAlloc(16, true);
				this.returnStdcall(cpu, handle, 3);
				return;
			}

			case 'SetThreadpoolTimer': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'SetThreadpoolTimerEx': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'WaitForThreadpoolTimerCallbacks': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'CloseThreadpoolTimer': {
				const pti = this.readArg(cpu, 0);
				if (pti !== 0) this.mem.heapFree(pti);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'IsThreadpoolTimerSet': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'CreateThreadpoolWork': {
				// PTP_WORK CreateThreadpoolWork(PTP_WORK_CALLBACK pfnwk, PVOID pv, PTP_CALLBACK_ENVIRON pcbe)
				const handle = this.mem.heapAlloc(16, true);
				this.returnStdcall(cpu, handle, 3);
				return;
			}

			case 'SubmitThreadpoolWork': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'WaitForThreadpoolWorkCallbacks': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'CloseThreadpoolWork': {
				const pwk = this.readArg(cpu, 0);
				if (pwk !== 0) this.mem.heapFree(pwk);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'CreateThreadpoolWait': {
				// PTP_WAIT CreateThreadpoolWait(PTP_WAIT_CALLBACK pfnwa, PVOID pv, PTP_CALLBACK_ENVIRON pcbe)
				const handle = this.mem.heapAlloc(16, true);
				this.returnStdcall(cpu, handle, 3);
				return;
			}

			case 'SetThreadpoolWait': {
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'WaitForThreadpoolWaitCallbacks': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'CloseThreadpoolWait': {
				const pwa = this.readArg(cpu, 0);
				if (pwa !== 0) this.mem.heapFree(pwa);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'DuplicateHandle': {
				// BOOL DuplicateHandle(hSrcProc, hSrc, hDstProc, lpTargetHandle, dwDesiredAccess, bInherit, dwOptions)
				const hSource = this.readArg(cpu, 1) >>> 0;
				const lpTarget = this.readArg(cpu, 3);
				const dwOptions = this.readArg(cpu, 6) >>> 0;
				let hDup = hSource;
				const mapRec = this.fileMappings.get(hSource);
				if (mapRec) {
					hDup = this.nextFileMapping;
					this.nextFileMapping += 4;
					this.fileMappings.set(hDup, mapRec);
					if ((dwOptions & 1) !== 0 /* DUPLICATE_CLOSE_SOURCE */) {
						this.fileMappings.delete(hSource);
					}
				}
				if (lpTarget !== 0) {
					this.mem.writeU32(lpTarget, hDup);
				}
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			case 'CompareStringOrdinal': {
				const p1 = this.readArg(cpu, 0);
				const c1 = this.readArg(cpu, 1) | 0;
				const p2 = this.readArg(cpu, 2);
				const c2 = this.readArg(cpu, 3) | 0;
				const ignoreCase = this.readArg(cpu, 4) !== 0;
				let s1 = p1 !== 0 ? (c1 < 0 ? this.mem.readWString(p1) : this.mem.readWString(p1, c1)) : '';
				let s2 = p2 !== 0 ? (c2 < 0 ? this.mem.readWString(p2) : this.mem.readWString(p2, c2)) : '';
				if (ignoreCase) {
					s1 = s1.toUpperCase();
					s2 = s2.toUpperCase();
				}
				const cmp = s1 < s2 ? 1 : s1 > s2 ? 3 : 2; // CSTR_LESS_THAN=1, CSTR_EQUAL=2, CSTR_GREATER_THAN=3
				this.returnStdcall(cpu, cmp, 5);
				return;
			}

			case 'PowerCreateRequest': {
				this.returnStdcall(cpu, 0x0000_f101, 1);
				return;
			}

			case 'PowerSetRequest':
			case 'PowerClearRequest': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'PolicyManager_GetPolicy': {
				const ppOut = this.readArg(cpu, 3);
				if (ppOut !== 0) this.mem.writeU32(ppOut, 0);
				this.returnStdcall(cpu, 0x8007_0002, 4); // HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)
				return;
			}

			case 'PolicyManager_GetPolicyInt': {
				const pVal = this.readArg(cpu, 2);
				if (pVal !== 0) this.mem.writeU32(pVal, 0);
				this.returnStdcall(cpu, 0x8007_0002, 3);
				return;
			}

			case 'PolicyManager_FreeGetPolicyData': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetModuleFileNameA':
			case 'GetModuleFileNameW': {
				const isWide = fn === 'GetModuleFileNameW';
				const hModule = this.readArg(cpu, 0);
				const lpFilename = this.readArg(cpu, 1);
				const nSize = this.readArg(cpu, 2);
				let path = this.moduleLookup?.getModuleFileName?.(this.mainModuleBase) ?? this.mainModulePath;
				if (hModule !== 0 && hModule !== this.mainModuleBase) {
					path = this.moduleLookup?.getModuleFileName?.(hModule)
						?? (this.moduleNamesByHandle.has(hModule)
							? `C:\\Windows\\System32\\${this.moduleNamesByHandle.get(hModule)}`
							: path);
				}
				const written = lpFilename !== 0 && nSize > 0 ? this.writeStr(lpFilename, path, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 3);
				return;
			}

			case 'Ordinal#99': {
				// Win9x/ME kernel32 private ordinal (1 stdcall arg) -> 1
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'LoadStringA':
			case 'LoadStringW': {
				await this.dispatchUser32(cpu, fn, allowUnhandled);
				return;
			}

			case 'LoadLibraryA':
			case 'LoadLibraryW':
			case 'LoadLibraryExA':
			case 'LoadLibraryExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 3 : 1;
				const lpName = this.readArg(cpu, 0);
				const name = this.readStr(lpName, isWide).toLowerCase();
				const handle = await this.loadLibraryHandle(name);
				if (handle === 0) this.mem.setLastError(126); // ERROR_MOD_NOT_FOUND
				this.returnStdcall(cpu, handle, argc);
				return;
			}

			case 'FreeLibrary': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'ResolveDelayLoadedAPI':
			case 'LdrResolveDelayLoadedAPI': {
				// (ParentModuleBase, DelayloadDescriptor, FailureDllHook, FailureSystemHook, ThunkAddress, Flags)
				const parentBase = this.readArg(cpu, 0) >>> 0;
				const descAddr = this.readArg(cpu, 1) >>> 0;
				const thunkAddr = this.readArg(cpu, 4) >>> 0;
				if (descAddr === 0 || thunkAddr === 0) {
					this.returnStdcall(cpu, 0, 6);
					return;
				}
				const attrs = this.mem.readU32(descAddr);
				const rvaBased = (attrs & 1) !== 0;
				const toVa = (v: number): number => (rvaBased ? (parentBase + v) >>> 0 : v >>> 0);
				const dllNameAddr = toVa(this.mem.readU32(descAddr + 4));
				const modHandleAddr = toVa(this.mem.readU32(descAddr + 8));
				const iatBase = toVa(this.mem.readU32(descAddr + 12));
				const intBase = toVa(this.mem.readU32(descAddr + 16));
				const dllName = dllNameAddr !== 0 ? this.mem.readCString(dllNameAddr) : 'kernel32.dll';
				const idx = ((thunkAddr - iatBase) >>> 0) >>> 2;
				const nameEntry = this.mem.readU32((intBase + idx * 4) >>> 0);
				const isOrd = (nameEntry & 0x8000_0000) !== 0;
				const ord = isOrd ? (nameEntry & 0xffff) : null;
				const funcName = isOrd ? `Ordinal#${ord}` : this.mem.readCString((toVa(nameEntry) + 2) >>> 0);
				const entry = this.imports.register(dllName, funcName, ord);
				if (modHandleAddr !== 0 && this.mem.readU32(modHandleAddr) === 0) {
					const hMod = this.ensureModuleHandle(dllName.toLowerCase());
					this.mem.writeU32(modHandleAddr, hMod);
				}
				this.mem.writeU32(thunkAddr, entry.thunkAddr);
				this.returnStdcall(cpu, entry.thunkAddr, 6);
				return;
			}

			case 'GetProcAddress': {
				const hModule = this.readArg(cpu, 0);
				const lpProcName = this.readArg(cpu, 1);
				if (hModule === 0 || lpProcName === 0) {
					this.mem.setLastError(127); // ERROR_PROC_NOT_FOUND
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const isOrd = (lpProcName >>> 0) < 0x10000;
				const nameOrOrd = isOrd ? (lpProcName & 0xffff) : this.mem.readCString(lpProcName);
				const addr = this.procAddressFor(hModule, nameOrOrd);
				if (addr === 0) this.mem.setLastError(127); // ERROR_PROC_NOT_FOUND
				this.returnStdcall(cpu, addr, 2);
				return;
			}

			case 'VirtualAlloc': {
				const lpAddress = this.readArg(cpu, 0);
				const dwSize = this.readArg(cpu, 1);
				const flAllocationType = this.readArg(cpu, 2);
				const flProtect = this.readArg(cpu, 3);
				const addr = this.mem.virtualAlloc(lpAddress, dwSize, flAllocationType, flProtect);
				this.returnStdcall(cpu, addr, 4);
				return;
			}

			case 'VirtualFree': {
				const lpAddress = this.readArg(cpu, 0);
				const dwSize = this.readArg(cpu, 1);
				const dwFreeType = this.readArg(cpu, 2);
				const ok = this.mem.virtualFree(lpAddress, dwSize, dwFreeType);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'VirtualProtect': {
				// (lpAddress, dwSize, flNewProtect, lpflOldProtect)
				const lpflOldProtect = this.readArg(cpu, 3);
				if (lpflOldProtect !== 0) this.mem.writeU32(lpflOldProtect, 0x04); // PAGE_READWRITE
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'VirtualQuery': {
				const lpAddress = this.readArg(cpu, 0) >>> 0;
				const lpBuffer = this.readArg(cpu, 1);
				const dwLength = this.readArg(cpu, 2);
				const isX64 = this.isX64Cpu(cpu);
				const structSize = isX64 ? 48 : 28;
				if (lpBuffer !== 0 && dwLength >= structSize) {
					const base = lpAddress & ~0xfff;
					let allocBase = base;
					let regionSize = 0x10000;
					const exactSize = this.mappedViewSizes.get(base);
					if (exactSize !== undefined) {
						regionSize = exactSize;
					} else {
						for (const [vBase, vSize] of this.mappedViewSizes) {
							if (lpAddress >= vBase && lpAddress < vBase + vSize) {
								allocBase = vBase;
								regionSize = (vBase + vSize - base) >>> 0;
								break;
							}
						}
					}
					if (isX64) {
						this.mem.zero(lpBuffer, 48);
						this.mem.writeU64(lpBuffer + 0, BigInt(base >>> 0)); // BaseAddress
						this.mem.writeU64(lpBuffer + 8, BigInt(allocBase >>> 0)); // AllocationBase
						this.mem.writeU32(lpBuffer + 16, 0x04); // PAGE_READWRITE
						this.mem.writeU64(lpBuffer + 24, BigInt(regionSize >>> 0)); // RegionSize
						this.mem.writeU32(lpBuffer + 32, 0x1000); // MEM_COMMIT
						this.mem.writeU32(lpBuffer + 36, 0x04); // Protect
						this.mem.writeU32(lpBuffer + 40, 0x20000); // MEM_PRIVATE
					} else {
						this.mem.writeU32(lpBuffer + 0, base); // BaseAddress
						this.mem.writeU32(lpBuffer + 4, allocBase); // AllocationBase
						this.mem.writeU32(lpBuffer + 8, 0x04); // PAGE_READWRITE
						this.mem.writeU32(lpBuffer + 12, regionSize >>> 0); // RegionSize
						this.mem.writeU32(lpBuffer + 16, 0x1000); // MEM_COMMIT
						this.mem.writeU32(lpBuffer + 20, 0x04); // Protect
						this.mem.writeU32(lpBuffer + 24, 0x20000); // MEM_PRIVATE
					}
					this.returnStdcall(cpu, structSize, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'GetProcessHeap':
				this.returnStdcall(cpu, this.mem.defaultHeapHandle, 0);
				return;

			case 'HeapCreate': {
				const h = this.nextHeapHandle;
				this.nextHeapHandle += 0x1000;
				this.customHeaps.add(h);
				this.returnStdcall(cpu, h, 3);
				return;
			}

			case 'HeapDestroy': {
				const hHeap = this.readArg(cpu, 0);
				this.customHeaps.delete(hHeap);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'HeapAlloc': {
				const dwFlags = this.readArg(cpu, 1);
				const dwBytes = this.readArg(cpu, 2);
				const zeroInit = (dwFlags & 0x0000_0008) !== 0; // HEAP_ZERO_MEMORY
				const addr = this.mem.heapAlloc(dwBytes, zeroInit);
				this.returnStdcall(cpu, addr, 3);
				return;
			}

			case 'HeapReAlloc': {
				const dwFlags = this.readArg(cpu, 1);
				const lpMem = this.readArg(cpu, 2);
				const dwBytes = this.readArg(cpu, 3);
				const zeroInit = (dwFlags & 0x0000_0008) !== 0;
				const oldSize = lpMem !== 0 ? this.mem.heapSize(lpMem) : 0;
				const newAddr = this.mem.heapAlloc(dwBytes, zeroInit);
				if (newAddr !== 0 && lpMem !== 0 && oldSize > 0) {
					const copyLen = Math.min(oldSize, dwBytes);
					this.mem.writeBytes(newAddr, this.mem.readBytes(lpMem, copyLen));
					this.mem.heapFree(lpMem);
				}
				this.returnStdcall(cpu, newAddr, 4);
				return;
			}

			case 'HeapFree': {
				const lpMem = this.readArg(cpu, 2);
				const ok = this.mem.heapFree(lpMem);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'HeapSize': {
				const lpMem = this.readArg(cpu, 2);
				this.returnStdcall(cpu, this.mem.heapSize(lpMem), 3);
				return;
			}

			case 'GlobalAlloc':
			case 'LocalAlloc': {
				const uFlags = this.readArg(cpu, 0);
				const dwBytes = this.readArg(cpu, 1);
				const zeroInit = (uFlags & 0x0040) !== 0; // GMEM_ZEROINIT / LMEM_ZEROINIT
				const addr = this.mem.heapAlloc(Math.max(1, dwBytes), zeroInit);
				this.returnStdcall(cpu, addr, 2);
				return;
			}

			case 'GlobalReAlloc':
			case 'LocalReAlloc': {
				const hMem = this.readArg(cpu, 0);
				const dwBytes = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const zeroInit = (uFlags & 0x0040) !== 0;
				const oldSize = hMem !== 0 ? this.mem.heapSize(hMem) : 0;
				const newAddr = this.mem.heapAlloc(Math.max(1, dwBytes), zeroInit);
				if (newAddr !== 0 && hMem !== 0 && oldSize > 0) {
					this.mem.writeBytes(newAddr, this.mem.readBytes(hMem, Math.min(oldSize, dwBytes)));
					this.mem.heapFree(hMem);
				}
				this.returnStdcall(cpu, newAddr, 3);
				return;
			}

			case 'GlobalLock':
			case 'LocalLock':
			case 'GlobalHandle': {
				const hMem = this.readArg(cpu, 0);
				this.returnStdcall(cpu, hMem, 1);
				return;
			}

			case 'GlobalUnlock':
			case 'LocalUnlock': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GlobalFree':
			case 'LocalFree': {
				const hMem = this.readArg(cpu, 0);
				if (hMem !== 0) this.mem.heapFree(hMem);
				this.returnStdcall(cpu, 0, 1); // NULL on success
				return;
			}

			case 'GlobalSize':
			case 'LocalSize': {
				const hMem = this.readArg(cpu, 0);
				this.returnStdcall(cpu, this.mem.heapSize(hMem), 1);
				return;
			}

			case 'GlobalFlags': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetLastError':
				this.returnStdcall(cpu, this.mem.getLastError(), 0);
				return;

			case 'SetLastError': {
				this.mem.setLastError(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetTickCount': {
				this.returnStdcall(cpu, (Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) >>> 0, 0);
				return;
			}

			case 'QueryPerformanceCounter': {
				const lpPerf = this.readArg(cpu, 0);
				if (lpPerf !== 0) {
					const us = BigInt(Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) * 1000n;
					this.mem.writeU32(lpPerf + 0, Number(us & 0xffff_ffffn));
					this.mem.writeU32(lpPerf + 4, Number((us >> 32n) & 0xffff_ffffn));
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'QueryPerformanceFrequency': {
				const lpFreq = this.readArg(cpu, 0);
				if (lpFreq !== 0) {
					this.mem.writeU32(lpFreq + 0, 1_000_000);
					this.mem.writeU32(lpFreq + 4, 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetSystemTime':
			case 'GetLocalTime': {
				const lpSysTime = this.readArg(cpu, 0);
				if (lpSysTime !== 0) {
					const d = new Date();
					const utc = fn === 'GetSystemTime';
					this.mem.writeU16(lpSysTime + 0, utc ? d.getUTCFullYear() : d.getFullYear());
					this.mem.writeU16(lpSysTime + 2, (utc ? d.getUTCMonth() : d.getMonth()) + 1);
					this.mem.writeU16(lpSysTime + 4, utc ? d.getUTCDay() : d.getDay());
					this.mem.writeU16(lpSysTime + 6, utc ? d.getUTCDate() : d.getDate());
					this.mem.writeU16(lpSysTime + 8, utc ? d.getUTCHours() : d.getHours());
					this.mem.writeU16(lpSysTime + 10, utc ? d.getUTCMinutes() : d.getMinutes());
					this.mem.writeU16(lpSysTime + 12, utc ? d.getUTCSeconds() : d.getSeconds());
					this.mem.writeU16(lpSysTime + 14, utc ? d.getUTCMilliseconds() : d.getMilliseconds());
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetSystemTimeAsFileTime':
			case 'GetSystemTimePreciseAsFileTime': {
				const lpFt = this.readArg(cpu, 0);
				if (lpFt !== 0) {
					// 100-ns intervals since 1601-01-01
					const ft = (BigInt(Date.now()) + 11644473600000n) * 10000n;
					this.mem.writeU32(lpFt + 0, Number(ft & 0xffff_ffffn));
					this.mem.writeU32(lpFt + 4, Number((ft >> 32n) & 0xffff_ffffn));
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetTimeZoneInformation': {
				const lpTzi = this.readArg(cpu, 0);
				if (lpTzi !== 0) {
					this.mem.zero(lpTzi, 172);
					this.mem.writeU32(lpTzi, new Date().getTimezoneOffset() >>> 0);
				}
				this.returnStdcall(cpu, 0, 1); // TIME_ZONE_ID_UNKNOWN
				return;
			}

			case 'GetVersion': {
				const v = WIN32_COMPAT_PROFILES[this.compatProfile];
				const loWord = ((v.minorVersion & 0xff) << 8) | (v.majorVersion & 0xff);
				const hiWord =
					v.platformId === 1
						? (0x8000 | (v.buildNumber & 0x7fff))
						: (v.buildNumber & 0x7fff);
				const ver = ((hiWord << 16) | loWord) >>> 0;
				this.returnStdcall(cpu, ver, 0);
				return;
			}

			case 'GetVersionExA':
			case 'GetVersionExW': {
				const isWide = fn === 'GetVersionExW';
				const lpInfo = this.readArg(cpu, 0);
				const v = WIN32_COMPAT_PROFILES[this.compatProfile];
				if (lpInfo !== 0) {
					const cbSize = this.mem.readU32(lpInfo);
					if (cbSize >= 20) {
						this.mem.writeU32(lpInfo + 4, v.majorVersion);
						this.mem.writeU32(lpInfo + 8, v.minorVersion);
						this.mem.writeU32(lpInfo + 12, v.buildNumber);
						this.mem.writeU32(lpInfo + 16, v.platformId);
						if (isWide && cbSize >= 276) {
							this.mem.zero(lpInfo + 20, 256);
							this.mem.writeWString(lpInfo + 20, v.csdVersion, 128);
							if (cbSize >= 284) {
								this.mem.writeU16(lpInfo + 276, v.servicePackMajor);
								this.mem.writeU16(lpInfo + 278, v.servicePackMinor);
								this.mem.writeU16(lpInfo + 280, v.suiteMask);
								this.mem.writeU8(lpInfo + 282, v.productType);
								this.mem.writeU8(lpInfo + 283, 0);
							}
						} else if (!isWide && cbSize >= 148) {
							this.mem.zero(lpInfo + 20, 128);
							this.mem.writeCString(lpInfo + 20, v.csdVersion, 128);
							if (cbSize >= 156) {
								this.mem.writeU16(lpInfo + 148, v.servicePackMajor);
								this.mem.writeU16(lpInfo + 150, v.servicePackMinor);
								this.mem.writeU16(lpInfo + 152, v.suiteMask);
								this.mem.writeU8(lpInfo + 154, v.productType);
								this.mem.writeU8(lpInfo + 155, 0);
							}
						}
					}
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetSystemInfo':
			case 'GetNativeSystemInfo': {
				const lpSysInfo = this.readArg(cpu, 0);
				if (lpSysInfo !== 0) {
					const cpus = Math.max(1, Math.min(32, this.cpuCount));
					const activeMask = cpus >= 32 ? 0xffff_ffff : ((1 << cpus) - 1) >>> 0;
					if (this.isX64Cpu(cpu)) {
						this.mem.zero(lpSysInfo, 48);
						this.mem.writeU16(lpSysInfo + 0, 9); // PROCESSOR_ARCHITECTURE_AMD64
						this.mem.writeU16(lpSysInfo + 2, 0); // wReserved
						this.mem.writeU32(lpSysInfo + 4, 4096); // dwPageSize
						this.mem.writeU64(lpSysInfo + 8, 0x0001_0000n); // lpMinimumApplicationAddress
						this.mem.writeU64(lpSysInfo + 16, 0x7ffe_ffffn); // lpMaximumApplicationAddress
						this.mem.writeU64(lpSysInfo + 24, BigInt(activeMask >>> 0)); // dwActiveProcessorMask
						this.mem.writeU32(lpSysInfo + 32, cpus); // dwNumberOfProcessors
						this.mem.writeU32(lpSysInfo + 36, 8664); // PROCESSOR_AMD_X8664
						this.mem.writeU32(lpSysInfo + 40, 65536); // dwAllocationGranularity
						this.mem.writeU16(lpSysInfo + 44, 6); // wProcessorLevel
						this.mem.writeU16(lpSysInfo + 46, 0x0101); // wProcessorRevision
					} else {
						this.mem.zero(lpSysInfo, 36);
						this.mem.writeU16(lpSysInfo + 0, 0); // PROCESSOR_ARCHITECTURE_INTEL
						this.mem.writeU16(lpSysInfo + 2, 0); // wReserved
						this.mem.writeU32(lpSysInfo + 4, 4096); // dwPageSize
						this.mem.writeU32(lpSysInfo + 8, 0x0001_0000); // lpMinimumApplicationAddress
						this.mem.writeU32(lpSysInfo + 12, 0x7ffe_ffff); // lpMaximumApplicationAddress
						this.mem.writeU32(lpSysInfo + 16, activeMask); // dwActiveProcessorMask
						this.mem.writeU32(lpSysInfo + 20, cpus); // dwNumberOfProcessors
						this.mem.writeU32(lpSysInfo + 24, 586); // PROCESSOR_INTEL_PENTIUM
						this.mem.writeU32(lpSysInfo + 28, 65536); // dwAllocationGranularity
						this.mem.writeU16(lpSysInfo + 32, 6); // wProcessorLevel
						this.mem.writeU16(lpSysInfo + 34, 0x0101); // wProcessorRevision
					}
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GlobalMemoryStatus': {
				const lpBuf = this.readArg(cpu, 0);
				if (lpBuf !== 0) {
					const v = WIN32_COMPAT_PROFILES[this.compatProfile];
					const totalPhys = Math.min(0xffff_ffff, v.totalPhysMb * 1024 * 1024) >>> 0;
					const availPhys = Math.floor(totalPhys * 0.75) >>> 0;
					const totalPage = Math.min(0xffff_ffff, totalPhys * 2) >>> 0;
					const availPage = Math.floor(totalPage * 0.75) >>> 0;
					this.mem.writeU32(lpBuf + 0, 32); // dwLength
					this.mem.writeU32(lpBuf + 4, 25); // dwMemoryLoad
					this.mem.writeU32(lpBuf + 8, totalPhys);
					this.mem.writeU32(lpBuf + 12, availPhys);
					this.mem.writeU32(lpBuf + 16, totalPage);
					this.mem.writeU32(lpBuf + 20, availPage);
					this.mem.writeU32(lpBuf + 24, 0x7ffe_0000); // dwTotalVirtual
					this.mem.writeU32(lpBuf + 28, 0x6ffe_0000); // dwAvailVirtual
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GlobalMemoryStatusEx': {
				const lpBuf = this.readArg(cpu, 0);
				if (lpBuf === 0 || this.mem.readU32(lpBuf) < 64) {
					this.mem.setLastError(87); // ERROR_INVALID_PARAMETER
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const v = WIN32_COMPAT_PROFILES[this.compatProfile];
				const totalPhys = BigInt(v.totalPhysMb) * 1024n * 1024n;
				const availPhys = (totalPhys * 3n) / 4n;
				const totalPage = totalPhys * 2n;
				const availPage = (totalPage * 3n) / 4n;
				this.mem.writeU32(lpBuf + 0, 64); // dwLength
				this.mem.writeU32(lpBuf + 4, 25); // dwMemoryLoad
				this.mem.writeU64(lpBuf + 8, totalPhys);
				this.mem.writeU64(lpBuf + 16, availPhys);
				this.mem.writeU64(lpBuf + 24, totalPage);
				this.mem.writeU64(lpBuf + 32, availPage);
				this.mem.writeU64(lpBuf + 40, 0x7ffe_0000n); // ullTotalVirtual
				this.mem.writeU64(lpBuf + 48, 0x6ffe_0000n); // ullAvailVirtual
				this.mem.writeU64(lpBuf + 56, 0n); // ullAvailExtendedVirtual
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetACP':
				this.returnStdcall(cpu, 1252, 0);
				return;

			case 'GetOEMCP':
				this.returnStdcall(cpu, 437, 0);
				return;

			case 'IsValidCodePage':
				this.returnStdcall(cpu, 1, 1);
				return;

			case 'IsValidLocale':
				this.returnStdcall(cpu, 1, 2);
				return;

			case 'ConvertDefaultLocale': {
				const lcid = this.readArg(cpu, 0);
				this.returnStdcall(cpu, lcid === 0 || lcid === 0x0400 || lcid === 0x0800 ? 0x0409 : lcid, 1);
				return;
			}

			case 'GetSystemDefaultUILanguage':
				this.returnStdcall(cpu, 0x0409, 0);
				return;

			case 'GetSystemTimeAdjustment': {
				const lpAdj = this.readArg(cpu, 0);
				const lpInc = this.readArg(cpu, 1);
				const lpDis = this.readArg(cpu, 2);
				if (lpAdj !== 0) this.mem.writeU32(lpAdj, 156250);
				if (lpInc !== 0) this.mem.writeU32(lpInc, 156250);
				if (lpDis !== 0) this.mem.writeU32(lpDis, 1);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'SetThreadAffinityMask':
				this.returnStdcall(cpu, 1, 2);
				return;

			case 'GetSystemWow64DirectoryA':
			case 'GetSystemWow64DirectoryW':
				this.mem.setLastError(120); // ERROR_CALL_NOT_IMPLEMENTED on 32-bit Windows
				this.returnStdcall(cpu, 0, 2);
				return;

			case 'OpenMutexA':
			case 'OpenMutexW': {
				this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'CreateToolhelp32Snapshot': {
				const dwFlags = this.readArg(cpu, 0) >>> 0;
				const th32ProcessID = this.readArg(cpu, 1) >>> 0;
				const handle = this.nextToolhelpHandle++;
				const processes = (dwFlags & 0x0000_0002) !== 0 ? this.getSystemProcessList() : [];
				this.toolhelpSnapshots.set(handle, {
					flags: dwFlags,
					targetPid: th32ProcessID,
					processes,
					processIndex: 0,
				});
				this.mem.setLastError(0);
				this.returnStdcall(cpu, handle, 2);
				return;
			}

			case 'Process32First':
			case 'Process32FirstW': {
				const isWide = fn === 'Process32FirstW';
				const hSnap = this.readArg(cpu, 0) >>> 0;
				const lppe = this.readArg(cpu, 1);
				let snap = this.toolhelpSnapshots.get(hSnap);
				if (!snap) {
					snap = {
						flags: 0x0000_0002,
						targetPid: 0,
						processes: this.getSystemProcessList(),
						processIndex: 0,
					};
					this.toolhelpSnapshots.set(hSnap, snap);
				} else if (snap.processes.length === 0) {
					snap.processes = this.getSystemProcessList();
				}
				snap.processIndex = 0;
				if (snap.processes.length === 0 || lppe === 0) {
					this.mem.setLastError(18); // ERROR_NO_MORE_FILES
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const ok = this.writeProcessEntry32(lppe, snap.processes[0], isWide);
				if (!ok) {
					this.mem.setLastError(24); // ERROR_BAD_LENGTH
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				snap.processIndex = 1;
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'Process32Next':
			case 'Process32NextW': {
				const isWide = fn === 'Process32NextW';
				const hSnap = this.readArg(cpu, 0) >>> 0;
				const lppe = this.readArg(cpu, 1);
				const snap = this.toolhelpSnapshots.get(hSnap);
				if (!snap || snap.processIndex >= snap.processes.length || lppe === 0) {
					this.mem.setLastError(18); // ERROR_NO_MORE_FILES
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const ok = this.writeProcessEntry32(lppe, snap.processes[snap.processIndex], isWide);
				if (!ok) {
					this.mem.setLastError(24); // ERROR_BAD_LENGTH
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				snap.processIndex += 1;
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'Module32First':
			case 'Module32FirstW': {
				const isWide = fn === 'Module32FirstW';
				const lpme = this.readArg(cpu, 1);
				if (lpme !== 0) {
					const dwSize = this.mem.readU32(lpme);
					if (dwSize >= 36) {
						this.mem.zero(lpme + 4, Math.min(dwSize - 4, isWide ? 1080 : 548));
						this.mem.writeU32(lpme + 4, 1); // th32ModuleID
						this.mem.writeU32(lpme + 8, 1000); // th32ProcessID
						this.mem.writeU32(lpme + 12, 0xffff); // GlblcntUsage
						this.mem.writeU32(lpme + 16, 0xffff); // ProccntUsage
						this.mem.writeU32(lpme + 20, this.mainModuleBase >>> 0); // modBaseAddr
						this.mem.writeU32(lpme + 24, 0x0010_0000); // modBaseSize
						this.mem.writeU32(lpme + 28, this.mainModuleBase >>> 0); // hModule
						const exeBase = this.mainModulePath.split('\\').pop() || 'app.exe';
						this.writeStr(lpme + 32, exeBase, isWide, 256);
						const exePathOff = isWide ? 32 + 256 * 2 : 32 + 256;
						if (dwSize >= exePathOff + (isWide ? 520 : 260)) {
							this.writeStr(lpme + exePathOff, this.mainModulePath, isWide, 260);
						}
					}
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'Module32Next':
			case 'Module32NextW':
				this.mem.setLastError(18); // ERROR_NO_MORE_FILES
				this.returnStdcall(cpu, 0, 2);
				return;

			case 'GetCPInfo': {
				const lpCPInfo = this.readArg(cpu, 1);
				if (lpCPInfo !== 0) {
					this.mem.zero(lpCPInfo, 20);
					this.mem.writeU32(lpCPInfo + 0, 1); // MaxCharSize = 1
					this.mem.writeU8(lpCPInfo + 4, 0x3f); // DefaultChar = '?'
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetCPInfoExA':
			case 'GetCPInfoExW': {
				const isWide = fn === 'GetCPInfoExW';
				const cp = this.readArg(cpu, 0) || 1252;
				const lpCPInfoEx = this.readArg(cpu, 2);
				if (lpCPInfoEx !== 0) {
					this.mem.zero(lpCPInfoEx, isWide ? 544 : 284);
					this.mem.writeU32(lpCPInfoEx + 0, 1); // MaxCharSize
					this.mem.writeU8(lpCPInfoEx + 4, 0x3f); // DefaultChar
					this.mem.writeU16(lpCPInfoEx + 18, 0x3f); // UnicodeDefaultChar
					this.mem.writeU32(lpCPInfoEx + 20, cp); // CodePage
					this.writeStr(lpCPInfoEx + 24, `${cp} (ANSI - Latin I)`, isWide, 260);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'MultiByteToWideChar': {
				// (CodePage, dwFlags, lpMultiByteStr, cbMultiByte, lpWideCharStr, cchWideChar)
				const lpMb = this.readArg(cpu, 2);
				const cbMb = this.readArg(cpu, 3) | 0;
				const lpWc = this.readArg(cpu, 4);
				const cchWc = this.readArg(cpu, 5) | 0;
				if (lpMb === 0) {
					this.returnStdcall(cpu, 0, 6);
					return;
				}
				let s: string;
				let includeNull = false;
				if (cbMb < 0) {
					s = this.mem.readCString(lpMb);
					includeNull = true;
				} else {
					const bytes = this.mem.readBytes(lpMb, cbMb);
					s = '';
					for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
				}
				const needed = s.length + (includeNull ? 1 : 0);
				if (cchWc === 0 || lpWc === 0) {
					this.returnStdcall(cpu, needed, 6);
					return;
				}
				const writeLen = Math.min(s.length, cchWc);
				for (let i = 0; i < writeLen; i++) {
					this.mem.writeU16(lpWc + i * 2, s.charCodeAt(i) & 0xffff);
				}
				if (includeNull && writeLen < cchWc) {
					this.mem.writeU16(lpWc + writeLen * 2, 0);
					this.returnStdcall(cpu, writeLen + 1, 6);
				} else {
					this.returnStdcall(cpu, writeLen, 6);
				}
				return;
			}

			case 'WideCharToMultiByte': {
				// (CodePage, dwFlags, lpWideCharStr, cchWideChar, lpMultiByteStr, cbMultiByte, lpDefaultChar, lpUsedDefaultChar)
				const lpWc = this.readArg(cpu, 2);
				const cchWc = this.readArg(cpu, 3) | 0;
				const lpMb = this.readArg(cpu, 4);
				const cbMb = this.readArg(cpu, 5) | 0;
				const lpUsedDef = this.readArg(cpu, 7);
				if (lpUsedDef !== 0) this.mem.writeU32(lpUsedDef, 0);
				if (lpWc === 0) {
					this.returnStdcall(cpu, 0, 8);
					return;
				}
				let s: string;
				let includeNull = false;
				if (cchWc < 0) {
					s = this.mem.readWString(lpWc);
					includeNull = true;
				} else {
					s = '';
					for (let i = 0; i < cchWc; i++) {
						s += String.fromCharCode(this.mem.readU16(lpWc + i * 2));
					}
				}
				const needed = s.length + (includeNull ? 1 : 0);
				if (cbMb === 0 || lpMb === 0) {
					this.returnStdcall(cpu, needed, 8);
					return;
				}
				const writeLen = Math.min(s.length, cbMb);
				for (let i = 0; i < writeLen; i++) {
					const ch = s.charCodeAt(i);
					this.mem.writeU8(lpMb + i, ch < 256 ? ch : 0x3f);
				}
				if (includeNull && writeLen < cbMb) {
					this.mem.writeU8(lpMb + writeLen, 0);
					this.returnStdcall(cpu, writeLen + 1, 8);
				} else {
					this.returnStdcall(cpu, writeLen, 8);
				}
				return;
			}

			case 'LCMapStringA':
			case 'LCMapStringW': {
				// (Locale, dwMapFlags, lpSrcStr, cchSrc, lpDestStr, cchDest)
				const isWide = fn === 'LCMapStringW';
				const dwMapFlags = this.readArg(cpu, 1);
				const lpSrc = this.readArg(cpu, 2);
				const cchSrc = this.readArg(cpu, 3) | 0;
				const lpDst = this.readArg(cpu, 4);
				const cchDst = this.readArg(cpu, 5) | 0;
				let s = cchSrc < 0
					? this.readStr(lpSrc, isWide)
					: this.readStr(lpSrc, isWide, cchSrc).slice(0, cchSrc);
				if (dwMapFlags & 0x0100) s = s.toLowerCase(); // LCMAP_LOWERCASE
				if (dwMapFlags & 0x0200) s = s.toUpperCase(); // LCMAP_UPPERCASE
				const needed = s.length + (cchSrc < 0 ? 1 : 0);
				if (cchDst === 0 || lpDst === 0) {
					this.returnStdcall(cpu, needed, 6);
					return;
				}
				this.writeStr(lpDst, s, isWide, cchDst);
				this.returnStdcall(cpu, Math.min(needed, cchDst), 6);
				return;
			}

			case 'GetStringTypeA':
			case 'GetStringTypeW':
			case 'GetStringTypeExA':
			case 'GetStringTypeExW': {
				const isWide = fn.endsWith('W');
				const isA = fn === 'GetStringTypeA';
				const isEx = fn.includes('Ex');
				// GetStringTypeW(dwInfoType, lpSrcStr, cchSrc, lpCharType) -> 4 args
				// GetStringTypeA / ExA / ExW(Locale, dwInfoType, lpSrcStr, cchSrc, lpCharType) -> 5 args
				const argc = (isA || isEx) ? 5 : 4;
				const base = argc === 5 ? 1 : 0;
				const dwInfoType = this.readArg(cpu, base + 0);
				const lpSrc = this.readArg(cpu, base + 1);
				const cchSrc = this.readArg(cpu, base + 2) | 0;
				const lpCharType = this.readArg(cpu, base + 3);
				let count = 0;
				if (lpSrc !== 0) {
					if (cchSrc < 0) {
						count = this.readStr(lpSrc, isWide).length + 1;
					} else {
						count = Math.min(65536, cchSrc);
					}
				}
				if (lpCharType !== 0 && lpSrc !== 0 && count > 0) {
					for (let i = 0; i < count; i++) {
						const ch = isWide
							? this.mem.readU16((lpSrc + i * 2) >>> 0)
							: this.mem.readU8((lpSrc + i) >>> 0);
						let mask = 0;
						if (dwInfoType === 1 /* CT_CTYPE1 */) {
							if (ch < 0x20 || ch === 0x7f || (ch >= 0x80 && ch <= 0x9f)) {
								mask |= 0x0020 | 0x0200; // C1_CNTRL | C1_DEFINED
								if (ch === 0x09 || ch === 0x0a || ch === 0x0b || ch === 0x0c || ch === 0x0d) {
									mask |= 0x0008; // C1_SPACE
								}
								if (ch === 0x09) mask |= 0x0040; // C1_BLANK
							} else if (ch === 0x20 || ch === 0x00a0) {
								mask |= 0x0008 | 0x0040 | 0x0200; // C1_SPACE | C1_BLANK | C1_DEFINED
							} else if (ch >= 0x30 && ch <= 0x39) {
								mask |= 0x0004 | 0x0080 | 0x0200; // C1_DIGIT | C1_XDIGIT | C1_DEFINED
							} else if (ch >= 0x41 && ch <= 0x5a) {
								mask |= 0x0001 | 0x0100 | 0x0200; // C1_UPPER | C1_ALPHA | C1_DEFINED
								if (ch <= 0x46) mask |= 0x0080; // C1_XDIGIT
							} else if (ch >= 0x61 && ch <= 0x7a) {
								mask |= 0x0002 | 0x0100 | 0x0200; // C1_LOWER | C1_ALPHA | C1_DEFINED
								if (ch <= 0x66) mask |= 0x0080; // C1_XDIGIT
							} else if (
								(ch >= 0x21 && ch <= 0x2f) ||
								(ch >= 0x3a && ch <= 0x40) ||
								(ch >= 0x5b && ch <= 0x60) ||
								(ch >= 0x7b && ch <= 0x7e) ||
								(ch >= 0x00a1 && ch <= 0x00bf) ||
								ch === 0x00d7 ||
								ch === 0x00f7 ||
								(ch >= 0x2000 && ch <= 0x27ff)
							) {
								mask |= 0x0010 | 0x0200; // C1_PUNCT | C1_DEFINED
							} else if (
								(ch >= 0x00c0 && ch <= 0x00d6) ||
								(ch >= 0x00d8 && ch <= 0x00de) ||
								(ch >= 0x0391 && ch <= 0x03a9) ||
								(ch >= 0x0410 && ch <= 0x042f)
							) {
								mask |= 0x0001 | 0x0100 | 0x0200; // C1_UPPER | C1_ALPHA | C1_DEFINED
							} else if (
								(ch >= 0x00df && ch <= 0x00f6) ||
								(ch >= 0x00f8 && ch <= 0x00ff) ||
								(ch >= 0x03b1 && ch <= 0x03c9) ||
								(ch >= 0x0430 && ch <= 0x044f)
							) {
								mask |= 0x0002 | 0x0100 | 0x0200; // C1_LOWER | C1_ALPHA | C1_DEFINED
							} else if (ch >= 0x0100 && ch <= 0x017f) {
								mask |= ((ch & 1) === 0 ? 0x0001 : 0x0002) | 0x0100 | 0x0200;
							} else if (ch >= 0x0020 && ch <= 0xfffd) {
								mask |= 0x0200; // C1_DEFINED
							}
						} else if (dwInfoType === 2 /* CT_CTYPE2 */) {
							mask = 0x0001; // C2_LEFTTORIGHT
						} else if (dwInfoType === 4 /* CT_CTYPE3 */) {
							if ((ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a) || (ch >= 0x00c0 && ch <= 0x044f)) {
								mask = 0x8000; // C3_ALPHA
							} else if (ch >= 0x2010 && ch <= 0x26ff) {
								mask = 0x0008; // C3_SYMBOL
							}
						}
						this.mem.writeU16((lpCharType + i * 2) >>> 0, mask);
					}
				}
				this.returnStdcall(cpu, 1, argc);
				return;
			}

			case 'GetLocaleInfoA':
			case 'GetLocaleInfoW': {
				const isWide = fn === 'GetLocaleInfoW';
				const rawLcType = this.readArg(cpu, 1) >>> 0;
				const returnNumber = (rawLcType & 0x2000_0000) !== 0; // LOCALE_RETURN_NUMBER
				const lcType = rawLcType & 0xffff;
				const lpLCData = this.readArg(cpu, 2);
				const cchData = this.readArg(cpu, 3) | 0;
				const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
				const abbrDayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
				const monthNames = [
					'January', 'February', 'March', 'April', 'May', 'June',
					'July', 'August', 'September', 'October', 'November', 'December',
				];
				const abbrMonthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
				let val = '';
				if (lcType === 0x0001) val = '0409'; // LOCALE_ILANGUAGE
				else if (lcType === 0x0002) val = 'English (United States)'; // LOCALE_SLANGUAGE
				else if (lcType === 0x000b) val = '437'; // LOCALE_IDEFAULTCODEPAGE
				else if (lcType === 0x000c) val = ','; // LOCALE_SLIST
				else if (lcType === 0x000d) val = '1'; // LOCALE_IMEASURE
				else if (lcType === 0x000e) val = '.'; // LOCALE_SDECIMAL
				else if (lcType === 0x000f) val = ','; // LOCALE_STHOUSAND
				else if (lcType === 0x0010) val = '3;0'; // LOCALE_SGROUPING
				else if (lcType === 0x0011) val = '2'; // LOCALE_IDIGITS
				else if (lcType === 0x0012) val = '1'; // LOCALE_ILZERO
				else if (lcType === 0x0014) val = '$'; // LOCALE_SCURRENCY
				else if (lcType === 0x001d) val = '/'; // LOCALE_SDATE
				else if (lcType === 0x001e) val = ':'; // LOCALE_STIME
				else if (lcType === 0x001f) val = 'M/d/yyyy'; // LOCALE_SSHORTDATE
				else if (lcType === 0x0020) val = 'dddd, MMMM dd, yyyy'; // LOCALE_SLONGDATE
				else if (lcType === 0x0021) val = '0'; // LOCALE_IDATE
				else if (lcType === 0x0022) val = '0'; // LOCALE_ILDATE
				else if (lcType === 0x0023) val = '0'; // LOCALE_ITIME
				else if (lcType === 0x0028) val = 'AM'; // LOCALE_S1159
				else if (lcType === 0x0029) val = 'PM'; // LOCALE_S2359
				else if (lcType >= 0x002a && lcType <= 0x0030) val = dayNames[lcType - 0x002a];
				else if (lcType >= 0x0031 && lcType <= 0x0037) val = abbrDayNames[lcType - 0x0031];
				else if (lcType >= 0x0038 && lcType <= 0x0043) val = monthNames[lcType - 0x0038];
				else if (lcType >= 0x0044 && lcType <= 0x004f) val = abbrMonthNames[lcType - 0x0044];
				else if (lcType === 0x0051) val = '-'; // LOCALE_SNEGATIVESIGN
				else if (lcType === 0x0059) val = 'en'; // LOCALE_SISO639LANGNAME
				else if (lcType === 0x005a) val = 'US'; // LOCALE_SISO3166CTRYNAME
				else if (lcType === 0x1003) val = 'h:mm:ss tt'; // LOCALE_STIMEFORMAT
				else if (lcType === 0x1004) val = '1252'; // LOCALE_IDEFAULTANSICODEPAGE
				else val = 'en-US';
				if (returnNumber) {
					const numNeeded = isWide ? 2 : 4;
					if (cchData === 0 || lpLCData === 0) {
						this.returnStdcall(cpu, numNeeded, 4);
						return;
					}
					const parsed = parseInt(val, 10);
					this.mem.writeU32(lpLCData, (Number.isNaN(parsed) ? 0 : parsed) >>> 0);
					this.returnStdcall(cpu, numNeeded, 4);
					return;
				}
				if (cchData === 0 || lpLCData === 0) {
					this.returnStdcall(cpu, val.length + 1, 4);
					return;
				}
				const written = this.writeStr(lpLCData, val, isWide, cchData);
				this.returnStdcall(cpu, written + 1, 4);
				return;
			}

			case 'GetThreadLocale':
			case 'GetUserDefaultLCID':
			case 'GetSystemDefaultLCID': {
				this.returnStdcall(cpu, 0x0409, 0); // en-US
				return;
			}

			case 'InitializeCriticalSection':
			case 'EnterCriticalSection':
			case 'LeaveCriticalSection':
			case 'DeleteCriticalSection': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'InitializeCriticalSectionAndSpinCount': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'TryEnterCriticalSection': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'TlsAlloc': {
				const idx = this.nextTlsIndex++;
				this.tlsSlots.set(idx, 0);
				this.returnStdcall(cpu, idx, 0);
				return;
			}

			case 'FlsAlloc': {
				const idx = this.nextTlsIndex++;
				this.tlsSlots.set(idx, 0);
				this.returnStdcall(cpu, idx, 1);
				return;
			}

			case 'TlsGetValue':
			case 'FlsGetValue':
			case 'FlsGetValue2': {
				const idx = this.readArg(cpu, 0);
				const curThread = this.threads.getCurrentThread();
				this.mem.setLastError(0);
				this.threads.setThreadLastError(curThread.tid, 0);
				const val = curThread.tls.has(idx) ? (curThread.tls.get(idx) ?? 0) : (this.tlsSlots.get(idx) ?? 0);
				this.returnStdcall(cpu, val, 1);
				return;
			}

			case 'TlsSetValue':
			case 'FlsSetValue': {
				const idx = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1);
				const curThread = this.threads.getCurrentThread();
				curThread.tls.set(idx, val);
				if (curThread.tid === this.threads.mainTid) {
					this.tlsSlots.set(idx, val);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'TlsFree':
			case 'FlsFree': {
				const idx = this.readArg(cpu, 0);
				this.tlsSlots.delete(idx);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'InterlockedIncrement': {
				const ptr = this.readArg(cpu, 0);
				const next = ((this.mem.readI32(ptr) + 1) | 0) >>> 0;
				this.mem.writeU32(ptr, next);
				this.returnStdcall(cpu, next, 1);
				return;
			}

			case 'InterlockedDecrement': {
				const ptr = this.readArg(cpu, 0);
				const next = ((this.mem.readI32(ptr) - 1) | 0) >>> 0;
				this.mem.writeU32(ptr, next);
				this.returnStdcall(cpu, next, 1);
				return;
			}

			case 'InterlockedExchange': {
				const ptr = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1);
				const prev = this.mem.readU32(ptr);
				this.mem.writeU32(ptr, val);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'InterlockedCompareExchange': {
				const ptr = this.readArg(cpu, 0);
				const exch = this.readArg(cpu, 1);
				const comp = this.readArg(cpu, 2);
				const prev = this.mem.readU32(ptr);
				if (prev === comp) this.mem.writeU32(ptr, exch);
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'GetCurrentThreadId':
				this.returnStdcall(cpu, this.threads.getCurrentTid(), 0);
				return;

			case 'GetCurrentProcessId':
				this.returnStdcall(cpu, this.pid, 0);
				return;

			case 'GetCurrentProcess':
				this.returnStdcall(cpu, 0xffff_ffff, 0);
				return;

			case 'GetCurrentThread':
				this.returnStdcall(cpu, 0xffff_fffe, 0);
				return;

			case 'GetPrivateProfileIntA':
			case 'GetPrivateProfileIntW': {
				const isWide = fn === 'GetPrivateProfileIntW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const nDefault = this.readArg(cpu, 2) | 0;
				const file = this.readStr(this.readArg(cpu, 3), isWide).toLowerCase() || 'win.ini';
				const raw = this.iniStore.get(file)?.get(sec)?.get(key);
				const val = raw !== undefined ? (parseInt(raw, 10) || 0) : nDefault;
				this.returnStdcall(cpu, val >>> 0, 4);
				return;
			}

			case 'GetPrivateProfileStringA':
			case 'GetPrivateProfileStringW': {
				const isWide = fn === 'GetPrivateProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const defVal = this.readStr(this.readArg(cpu, 2), isWide);
				const lpRet = this.readArg(cpu, 3);
				const nSize = this.readArg(cpu, 4);
				const file = this.readStr(this.readArg(cpu, 5), isWide).toLowerCase() || 'win.ini';
				const val = this.iniStore.get(file)?.get(sec)?.get(key) ?? defVal;
				const written = lpRet !== 0 && nSize > 0 ? this.writeStr(lpRet, val, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 6);
				return;
			}

			case 'WritePrivateProfileStringA':
			case 'WritePrivateProfileStringW': {
				const isWide = fn === 'WritePrivateProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const lpVal = this.readArg(cpu, 2);
				const file = this.readStr(this.readArg(cpu, 3), isWide).toLowerCase() || 'win.ini';
				let fMap = this.iniStore.get(file);
				if (!fMap) {
					fMap = new Map();
					this.iniStore.set(file, fMap);
				}
				let sMap = fMap.get(sec);
				if (!sMap) {
					sMap = new Map();
					fMap.set(sec, sMap);
				}
				if (lpVal === 0) sMap.delete(key);
				else sMap.set(key, this.readStr(lpVal, isWide));
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetPrivateProfileSectionNamesA':
			case 'GetPrivateProfileSectionNamesW': {
				const isWide = fn === 'GetPrivateProfileSectionNamesW';
				const lpRet = this.readArg(cpu, 0);
				const nSize = this.readArg(cpu, 1);
				const file = this.readStr(this.readArg(cpu, 2), isWide).toLowerCase() || 'win.ini';
				const fMap = this.iniStore.get(file);
				if (!fMap || lpRet === 0 || nSize < 2) {
					if (lpRet !== 0 && nSize >= 1) {
						if (isWide) this.mem.writeU16(lpRet, 0);
						else this.mem.writeU8(lpRet, 0);
					}
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				let pos = 0;
				const unit = isWide ? 2 : 1;
				for (const secName of fMap.keys()) {
					if (pos + secName.length + 2 > nSize) break;
					this.writeStr(lpRet + pos * unit, secName, isWide, nSize - pos - 1);
					pos += secName.length + 1;
				}
				if (isWide) this.mem.writeU16(lpRet + pos * 2, 0);
				else this.mem.writeU8(lpRet + pos, 0);
				this.returnStdcall(cpu, pos, 3);
				return;
			}

			case 'GetPrivateProfileSectionA':
			case 'GetPrivateProfileSectionW': {
				const isWide = fn === 'GetPrivateProfileSectionW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const lpRet = this.readArg(cpu, 1);
				const nSize = this.readArg(cpu, 2);
				const file = this.readStr(this.readArg(cpu, 3), isWide).toLowerCase() || 'win.ini';
				const sMap = this.iniStore.get(file)?.get(sec);
				if (!sMap || lpRet === 0 || nSize < 2) {
					if (lpRet !== 0 && nSize >= 1) {
						if (isWide) this.mem.writeU16(lpRet, 0);
						else this.mem.writeU8(lpRet, 0);
					}
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				let pos = 0;
				const unit = isWide ? 2 : 1;
				for (const [k, v] of sMap.entries()) {
					const entry = `${k}=${v}`;
					if (pos + entry.length + 2 > nSize) break;
					this.writeStr(lpRet + pos * unit, entry, isWide, nSize - pos - 1);
					pos += entry.length + 1;
				}
				if (isWide) this.mem.writeU16(lpRet + pos * 2, 0);
				else this.mem.writeU8(lpRet + pos, 0);
				this.returnStdcall(cpu, pos, 4);
				return;
			}

			case 'GetPrivateProfileStructA':
			case 'GetPrivateProfileStructW':
				this.returnStdcall(cpu, 0, 5);
				return;

			case 'GetProfileIntA':
			case 'GetProfileIntW': {
				const isWide = fn === 'GetProfileIntW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const nDefault = this.readArg(cpu, 2) | 0;
				const raw = this.iniStore.get('win.ini')?.get(sec)?.get(key);
				const val = raw !== undefined ? (parseInt(raw, 10) || 0) : nDefault;
				this.returnStdcall(cpu, val >>> 0, 3);
				return;
			}

			case 'GetProfileStringA':
			case 'GetProfileStringW': {
				const isWide = fn === 'GetProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const defVal = this.readStr(this.readArg(cpu, 2), isWide);
				const lpRet = this.readArg(cpu, 3);
				const nSize = this.readArg(cpu, 4);
				const val = this.iniStore.get('win.ini')?.get(sec)?.get(key) ?? defVal;
				const written = lpRet !== 0 && nSize > 0 ? this.writeStr(lpRet, val, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 5);
				return;
			}

			case 'WriteProfileStringA':
			case 'WriteProfileStringW': {
				const isWide = fn === 'WriteProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const lpVal = this.readArg(cpu, 2);
				let fMap = this.iniStore.get('win.ini');
				if (!fMap) {
					fMap = new Map();
					this.iniStore.set('win.ini', fMap);
				}
				let sMap = fMap.get(sec);
				if (!sMap) {
					sMap = new Map();
					fMap.set(sec, sMap);
				}
				if (lpVal === 0) sMap.delete(key);
				else sMap.set(key, this.readStr(lpVal, isWide));
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'lstrlenA':
			case 'lstrlenW': {
				const lpStr = this.readArg(cpu, 0);
				const len = lpStr === 0 ? 0 : this.readStr(lpStr, fn === 'lstrlenW').length;
				this.returnStdcall(cpu, len, 1);
				return;
			}

			case 'lstrcpyA':
			case 'lstrcpyW': {
				const isWide = fn === 'lstrcpyW';
				const lpDst = this.readArg(cpu, 0);
				const lpSrc = this.readArg(cpu, 1);
				this.writeStr(lpDst, this.readStr(lpSrc, isWide), isWide);
				this.returnStdcall(cpu, lpDst, 2);
				return;
			}

			case 'lstrcpynA':
			case 'lstrcpynW': {
				const isWide = fn === 'lstrcpynW';
				const lpDst = this.readArg(cpu, 0);
				const lpSrc = this.readArg(cpu, 1);
				const maxChars = this.readArg(cpu, 2);
				if (lpDst !== 0 && maxChars > 0) {
					this.writeStr(lpDst, this.readStr(lpSrc, isWide), isWide, maxChars);
				}
				this.returnStdcall(cpu, lpDst, 3);
				return;
			}

			case 'lstrcatA':
			case 'lstrcatW': {
				const isWide = fn === 'lstrcatW';
				const lpDst = this.readArg(cpu, 0);
				const lpSrc = this.readArg(cpu, 1);
				const combined = this.readStr(lpDst, isWide) + this.readStr(lpSrc, isWide);
				this.writeStr(lpDst, combined, isWide);
				this.returnStdcall(cpu, lpDst, 2);
				return;
			}

			case 'lstrcmpA':
			case 'lstrcmpW':
			case 'lstrcmpiA':
			case 'lstrcmpiW': {
				const isWide = fn.endsWith('W');
				const ci = fn.includes('i');
				let a = this.readStr(this.readArg(cpu, 0), isWide);
				let b = this.readStr(this.readArg(cpu, 1), isWide);
				if (ci) {
					a = a.toLowerCase();
					b = b.toLowerCase();
				}
				const cmp = a < b ? -1 : a > b ? 1 : 0;
				this.returnStdcall(cpu, cmp >>> 0, 2);
				return;
			}

			case 'FindResourceA':
			case 'FindResourceW':
			case 'FindResourceExA':
			case 'FindResourceExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 4 : 3;
				const hModule = this.readArg(cpu, 0) || this.mainModuleBase;
				const nameArg = isEx ? this.readArg(cpu, 2) : this.readArg(cpu, 1);
				const typeArg = isEx ? this.readArg(cpu, 1) : this.readArg(cpu, 2);
				const name = this.readResIdOrName(nameArg, isWide);
				const type = this.readResIdOrName(typeArg, isWide);
				const found = this.moduleLookup?.findResource?.(hModule, type, name);
				if (!found) {
					if (type === 6 && typeof name === 'number' && name > 0) {
						// MUI-split binaries (Win10/11 explorer.exe) keep RT_STRING tables in .mui.
						// Synthesize a valid 16-entry RT_STRING block (16 single-space UTF-16LE strings).
						const synth = new Uint8Array(64);
						for (let i = 0; i < 16; i++) {
							synth[i * 4] = 1;
							synth[i * 4 + 1] = 0;
							synth[i * 4 + 2] = 0x20;
							synth[i * 4 + 3] = 0;
						}
						const handle = this.nextResourceHandle;
						this.nextResourceHandle += 4;
						this.resources.set(handle, {
							handle,
							data: synth,
							guestAddr: 0,
						});
						this.returnStdcall(cpu, handle, argc);
						return;
					}
					this.mem.setLastError(1813); // ERROR_RESOURCE_TYPE_NOT_FOUND
					this.returnStdcall(cpu, 0, argc);
					return;
				}
				const handle = this.nextResourceHandle;
				this.nextResourceHandle += 4;
				this.resources.set(handle, {
					handle,
					data: found.data,
					guestAddr: found.guestAddr ?? 0,
				});
				this.returnStdcall(cpu, handle, argc);
				return;
			}

			case 'LoadResource': {
				const hResInfo = this.readArg(cpu, 1);
				this.returnStdcall(cpu, this.resources.has(hResInfo) ? hResInfo : 0, 2);
				return;
			}

			case 'LockResource': {
				const hResData = this.readArg(cpu, 0);
				const rec = this.resources.get(hResData);
				if (!rec) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				if (rec.guestAddr === 0 && rec.data.length > 0) {
					rec.guestAddr = this.mem.heapAlloc(rec.data.length, false);
					this.mem.writeBytes(rec.guestAddr, rec.data);
				}
				this.returnStdcall(cpu, rec.guestAddr, 1);
				return;
			}

			case 'SizeofResource': {
				const hResInfo = this.readArg(cpu, 1);
				const rec = this.resources.get(hResInfo);
				this.returnStdcall(cpu, rec ? rec.data.length : 0, 2);
				return;
			}

			case 'SetUnhandledExceptionFilter': {
				const prev = this.unhandledExceptionFilter;
				this.unhandledExceptionFilter = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'UnhandledExceptionFilter': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'RaiseException': {
				await this.handleRaiseException(cpu);
				return;
			}

			case 'RtlUnwind': {
				await this.handleRtlUnwind(cpu);
				return;
			}

			case 'IsProcessorFeaturePresent': {
				const feat = this.readArg(cpu, 0);
				// PF_FLOATING_POINT_PRECISION_ERRATA(0)=0, PF_MMX(3)=1, PF_XMMI(6)=1, PF_RDTSC(8)=1
				const supported = feat === 3 || feat === 6 || feat === 8 || feat === 10;
				this.returnStdcall(cpu, supported ? 1 : 0, 1);
				return;
			}

			case 'SleepEx': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'IsDebuggerPresent':
				this.returnStdcall(cpu, 0, 0);
				return;

			case 'OutputDebugStringA':
			case 'OutputDebugStringW': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Sleep': {
				const dwMs = this.readArg(cpu, 0) >>> 0;
				const adv = dwMs === 0 ? 1 : Math.min(dwMs, 1000);
				this.virtualTimeOffsetMs += adv;
				this.audio.advanceVirtualTime(adv);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Beep': {
				const freq = this.readArg(cpu, 0);
				const dur = this.readArg(cpu, 1);
				this.audio.playTone(freq || 750, dur || 100);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'MulDiv': {
				const nNumber = this.readArg(cpu, 0) | 0;
				const nNumerator = this.readArg(cpu, 1) | 0;
				const nDenominator = this.readArg(cpu, 2) | 0;
				if (nDenominator === 0) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				const res = Math.round((nNumber * nNumerator) / nDenominator) | 0;
				this.returnStdcall(cpu, res >>> 0, 3);
				return;
			}

			case 'GetCurrentDirectoryA':
			case 'GetCurrentDirectoryW': {
				const isWide = fn === 'GetCurrentDirectoryW';
				const nBufLen = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				if (lpBuf !== 0 && nBufLen > this.currentDir.length) {
					this.writeStr(lpBuf, this.currentDir, isWide, nBufLen);
					this.returnStdcall(cpu, this.currentDir.length, 2);
				} else {
					this.returnStdcall(cpu, this.currentDir.length + 1, 2);
				}
				return;
			}

			case 'SetCurrentDirectoryA':
			case 'SetCurrentDirectoryW': {
				this.currentDir = this.readStr(this.readArg(cpu, 0), fn === 'SetCurrentDirectoryW') || 'C:\\';
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetWindowsDirectoryA':
			case 'GetWindowsDirectoryW': {
				const isWide = fn === 'GetWindowsDirectoryW';
				const lpBuf = this.readArg(cpu, 0);
				const uSize = this.readArg(cpu, 1);
				const val = 'C:\\Windows';
				const written = lpBuf !== 0 && uSize > 0 ? this.writeStr(lpBuf, val, isWide, uSize) : val.length + 1;
				this.returnStdcall(cpu, written, 2);
				return;
			}

			case 'GetSystemDirectoryA':
			case 'GetSystemDirectoryW': {
				const isWide = fn === 'GetSystemDirectoryW';
				const lpBuf = this.readArg(cpu, 0);
				const uSize = this.readArg(cpu, 1);
				const val = 'C:\\Windows\\System32';
				const written = lpBuf !== 0 && uSize > 0 ? this.writeStr(lpBuf, val, isWide, uSize) : val.length + 1;
				this.returnStdcall(cpu, written, 2);
				return;
			}

			case 'GetTempPathA':
			case 'GetTempPathW': {
				const isWide = fn === 'GetTempPathW';
				const nBufLen = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				const val = 'C:\\Users\\user\\Temp\\';
				const written = lpBuf !== 0 && nBufLen > 0 ? this.writeStr(lpBuf, val, isWide, nBufLen) : val.length + 1;
				this.returnStdcall(cpu, written, 2);
				return;
			}

			case 'GetLogicalDrives': {
				let mask = (1 << 2) | (1 << 25); // C: and Z: (vibeOS root)
				for (const drv of this.kernel.objectManager.listDrives()) {
					const code = drv.letter.toUpperCase().charCodeAt(0) - 65;
					if (code >= 0 && code < 26) {
						mask |= 1 << code;
					}
				}
				this.returnStdcall(cpu, mask >>> 0, 0);
				return;
			}

			case 'GetLogicalDriveStringsA':
			case 'GetLogicalDriveStringsW': {
				const isWide = fn === 'GetLogicalDriveStringsW';
				const nBufferLength = this.readArg(cpu, 0) >>> 0;
				const lpBuffer = this.readArg(cpu, 1);
				const letters = new Set<string>(['C', 'Z']);
				for (const drv of this.kernel.objectManager.listDrives()) {
					const ch = drv.letter.trim().toUpperCase()[0];
					if (ch && ch >= 'A' && ch <= 'Z') letters.add(ch);
				}
				const roots = [...letters].sort().map((l) => `${l}:\\`);
				// Double-null-terminated multi-string: each root is 4 chars ("C:\\\0"), plus final '\0'.
				const totalCharsNoFinalNull = roots.length * 4;
				const requiredChars = totalCharsNoFinalNull + 1;
				if (lpBuffer === 0 || nBufferLength < requiredChars) {
					this.returnStdcall(cpu, requiredChars, 2);
					return;
				}
				let charPos = 0;
				const stride = isWide ? 2 : 1;
				for (const root of roots) {
					for (let i = 0; i < root.length; i++) {
						const code = root.charCodeAt(i);
						if (isWide) this.mem.writeU16(lpBuffer + charPos * stride, code);
						else this.mem.writeU8(lpBuffer + charPos * stride, code & 0xff);
						charPos++;
					}
					if (isWide) this.mem.writeU16(lpBuffer + charPos * stride, 0);
					else this.mem.writeU8(lpBuffer + charPos * stride, 0);
					charPos++;
				}
				if (isWide) this.mem.writeU16(lpBuffer + charPos * stride, 0);
				else this.mem.writeU8(lpBuffer + charPos * stride, 0);
				this.returnStdcall(cpu, totalCharsNoFinalNull, 2);
				return;
			}

			case 'GetDriveTypeA':
			case 'GetDriveTypeW': {
				const isWide = fn === 'GetDriveTypeW';
				const lpRootPathName = this.readArg(cpu, 0);
				const rawRoot = lpRootPathName !== 0 ? this.readStr(lpRootPathName, isWide).trim() : '';
				const letter = rawRoot
					? rawRoot[0]?.toUpperCase()
					: (this.currentDir[0]?.toUpperCase() ?? 'C');
				const known =
					letter === 'C' ||
					letter === 'Z' ||
					(letter ? this.kernel.objectManager.getDrive(letter) !== undefined : false);
				// DRIVE_FIXED = 3, DRIVE_NO_ROOT_DIR = 1
				this.returnStdcall(cpu, known ? 3 : 1, 1);
				return;
			}

			case 'FormatMessageA':
			case 'FormatMessageW': {
				const isWide = fn === 'FormatMessageW';
				const dwFlags = this.readArg(cpu, 0);
				const lpSource = this.readArg(cpu, 1);
				const dwMessageId = this.readArg(cpu, 2) >>> 0;
				const lpBuffer = this.readArg(cpu, 4);
				const nSize = this.readArg(cpu, 5);
				const argsPtr = this.readArg(cpu, 6);

				let msg: string | null = null;
				if ((dwFlags & 0x0400) !== 0 && lpSource !== 0) {
					// FORMAT_MESSAGE_FROM_STRING
					msg = this.readStr(lpSource, isWide);
				} else if ((dwFlags & 0x0800) !== 0) {
					// FORMAT_MESSAGE_FROM_HMODULE: try RT_MESSAGETABLE first, then RT_STRING
					msg =
						this.moduleLookup?.loadMessage?.(lpSource, dwMessageId) ??
						this.moduleLookup?.loadString?.(lpSource, dwMessageId) ??
						null;
				}
				if (msg === null && (dwFlags & 0x1000) !== 0) {
					// FORMAT_MESSAGE_FROM_SYSTEM
					const sysMessages: Record<number, string> = {
						0: 'The operation completed successfully.\r\n',
						2: 'The system cannot find the file specified.\r\n',
						3: 'The system cannot find the path specified.\r\n',
						5: 'Access is denied.\r\n',
						6: 'The handle is invalid.\r\n',
						15: 'The system cannot find the drive specified.\r\n',
						18: 'There are no more files.\r\n',
						87: 'The parameter is incorrect.\r\n',
						123: 'The filename, directory name, or volume label syntax is incorrect.\r\n',
						183: 'Cannot create a file when that file already exists.\r\n',
						267: 'The directory name is invalid.\r\n',
					};
					msg = sysMessages[dwMessageId] ?? `System error ${dwMessageId}.\r\n`;
				}
				if (msg === null) {
					this.mem.setLastError(317); // ERROR_MR_MID_NOT_FOUND
					this.returnStdcall(cpu, 0, 7);
					return;
				}
				if ((dwFlags & 0x0200) === 0) {
					// Process FormatMessage escape sequences and %1..%99 inserts
					let stopTrailingNewline = false;
					msg = msg.replace(/%([1-9][0-9]?)(?:!([^!]+)!)?|%(%|0|n|r|t|\.|!| )/g, (full, numStr, fmtSpec, esc) => {
						if (numStr) {
							if (argsPtr === 0) return '';
							const idx = Number(numStr) - 1;
							// Without FORMAT_MESSAGE_ARGUMENT_ARRAY (0x2000), Arguments is a va_list* (pointer to va_list).
							const isArgArray = (dwFlags & 0x2000) !== 0;
							const argBase = isArgArray ? argsPtr : this.mem.readU32(argsPtr);
							const val = argBase !== 0 ? this.mem.readU32(argBase + idx * 4) : 0;
							const spec = (fmtSpec ?? 's').trim();
							if (spec.endsWith('d') || spec.endsWith('i')) {
								return String(val | 0);
							}
							if (spec.endsWith('u')) {
								return String(val >>> 0);
							}
							if (spec.endsWith('x')) {
								return (val >>> 0).toString(16);
							}
							if (spec.endsWith('X')) {
								return (val >>> 0).toString(16).toUpperCase();
							}
							if (spec.endsWith('c')) {
								return String.fromCharCode(val & 0xffff);
							}
							if (spec.endsWith('S') && isWide) {
								return val !== 0 ? this.mem.readCString(val) : '';
							}
							return val !== 0 ? this.readStr(val, isWide) : '';
						}
						if (esc === '0') {
							stopTrailingNewline = true;
							return '';
						}
						if (esc === '%') return '%';
						if (esc === 'n') return '\r\n';
						if (esc === 'r') return '\r';
						if (esc === 't') return '\t';
						if (esc === '.' || esc === '!' || esc === ' ') return esc;
						return full;
					});
					if (stopTrailingNewline && msg.endsWith('\r\n')) {
						msg = msg.slice(0, -2);
					}
				} else {
					const termIdx = msg.indexOf('%0');
					if (termIdx !== -1) {
						msg = msg.slice(0, termIdx);
					}
				}
				if ((dwFlags & 0x0100) !== 0) {
					// FORMAT_MESSAGE_ALLOCATE_BUFFER
					const allocChars = Math.max(nSize, msg.length + 1);
					const allocBytes = allocChars * (isWide ? 2 : 1);
					const bufPtr = this.mem.heapAlloc(allocBytes, true);
					const written = this.writeStr(bufPtr, msg, isWide, allocChars);
					if (lpBuffer !== 0) this.mem.writeU32(lpBuffer, bufPtr);
					this.returnStdcall(cpu, written, 7);
					return;
				}
				const written = lpBuffer !== 0 && nSize > 0 ? this.writeStr(lpBuffer, msg, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 7);
				return;
			}

			case 'RtlZeroMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				if (dst !== 0 && len > 0) this.mem.zero(dst, len);
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RtlMoveMemory': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlFillMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				const fill = this.readArg(cpu, 2) & 0xff;
				if (dst !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					buf.fill(fill);
					this.mem.writeBytes(dst, buf);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'CreateThread': {
				const dwStackSize = this.readArg(cpu, 1);
				const lpStartAddress = this.readArg(cpu, 2);
				const lpParameter = this.readArg(cpu, 3);
				const dwCreationFlags = this.readArg(cpu, 4);
				const lpThreadId = this.readArg(cpu, 5);
				const thread = this.threads.createThread(lpStartAddress, lpParameter, dwStackSize, dwCreationFlags);
				if (lpThreadId !== 0) {
					this.mem.writeU32(lpThreadId, thread.tid);
				}
				this.returnStdcall(cpu, thread.handle, 6);
				return;
			}

			case 'ExitThread': {
				const dwExitCode = this.readArg(cpu, 0);
				const curTid = this.threads.getCurrentTid();
				this.threads.exitThread(curTid, dwExitCode);
				if (curTid === this.threads.mainTid) {
					this.exitCode = dwExitCode >>> 0;
					this.exited = true;
				}
				cpu.eax = dwExitCode >>> 0;
				cpu.halted = true;
				return;
			}

			case 'GetExitCodeThread': {
				const hThread = this.readArg(cpu, 0);
				const lpExitCode = this.readArg(cpu, 1);
				const res = this.threads.getExitCodeThread(hThread);
				if (res.ok && lpExitCode !== 0) {
					this.mem.writeU32(lpExitCode, res.exitCode);
				}
				this.returnStdcall(cpu, res.ok ? 1 : 0, 2);
				return;
			}

			case 'SuspendThread': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'SetThreadDescription': {
				const hThread = this.readArg(cpu, 0) >>> 0;
				const descPtr = this.readArg(cpu, 1) >>> 0;
				const key = hThread === 0xffff_fffe ? this.threads.getCurrentTid() : hThread;
				const desc = descPtr !== 0 ? this.mem.readWString(descPtr) : '';
				this.threadDescriptions.set(key, desc);
				this.returnStdcall(cpu, 0, 2); // S_OK
				return;
			}

			case 'GetThreadDescription': {
				const hThread = this.readArg(cpu, 0) >>> 0;
				const outPtr = this.readArg(cpu, 1) >>> 0;
				const key = hThread === 0xffff_fffe ? this.threads.getCurrentTid() : hThread;
				const desc = this.threadDescriptions.get(key) ?? '';
				if (outPtr !== 0) {
					const buf = this.mem.heapAlloc((desc.length + 1) * 2, true);
					if (buf !== 0) {
						this.mem.writeWString(buf, desc, desc.length + 1);
					}
					this.mem.writeU32(outPtr, buf);
				}
				this.returnStdcall(cpu, 0, 2); // S_OK
				return;
			}

			case 'SetThreadPriority': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetThreadPriority': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'ResumeThread': {
				const hThread = this.readArg(cpu, 0);
				const prev = this.threads.resumeThread(hThread);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'OpenEventA':
			case 'OpenEventW': {
				this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'CreateEventA':
			case 'CreateEventW': {
				const bManualReset = this.readArg(cpu, 1) !== 0;
				const bInitialState = this.readArg(cpu, 2) !== 0;
				const lpName = this.readArg(cpu, 3);
				const name = lpName !== 0 ? this.readStr(lpName, fn === 'CreateEventW') : null;
				const h = this.threads.createEvent(bManualReset, bInitialState, name);
				this.returnStdcall(cpu, h, 4);
				return;
			}

			case 'CreateMutexA':
			case 'CreateMutexW': {
				const bInitialOwner = this.readArg(cpu, 1) !== 0;
				const lpName = this.readArg(cpu, 2);
				const name = lpName !== 0 ? this.readStr(lpName, fn === 'CreateMutexW') : null;
				const h = this.threads.createMutex(bInitialOwner, name, this.threads.getCurrentTid());
				this.returnStdcall(cpu, h, 3);
				return;
			}

			case 'CreateMutexExA':
			case 'CreateMutexExW': {
				const lpName = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 2) >>> 0;
				const bInitialOwner = (dwFlags & 0x0000_0001) !== 0;
				const name = lpName !== 0 ? this.readStr(lpName, fn === 'CreateMutexExW') : null;
				const h = this.threads.createMutex(bInitialOwner, name, this.threads.getCurrentTid());
				this.returnStdcall(cpu, h, 4);
				return;
			}

			case 'QueueUserAPC': {
				// DWORD QueueUserAPC(PAPCFUNC pfnAPC, HANDLE hThread, ULONG_PTR dwData)
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'OpenSemaphoreA':
			case 'OpenSemaphoreW': {
				// HANDLE OpenSemaphoreW(DWORD dwDesiredAccess, BOOL bInheritHandle, LPCWSTR lpName)
				this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'CreateSemaphoreA':
			case 'CreateSemaphoreW':
			case 'CreateSemaphoreExA':
			case 'CreateSemaphoreExW': {
				const isEx = fn === 'CreateSemaphoreExA' || fn === 'CreateSemaphoreExW';
				const isWide = fn === 'CreateSemaphoreW' || fn === 'CreateSemaphoreExW';
				const initialCount = this.readArg(cpu, 1) | 0;
				const lpName = this.readArg(cpu, 3);
				const name = lpName !== 0 ? this.readStr(lpName, isWide) : null;
				const h = this.threads.createEvent(true, initialCount > 0, name);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, h, isEx ? 6 : 4);
				return;
			}

			case 'ReleaseSemaphore': {
				// BOOL ReleaseSemaphore(HANDLE hSemaphore, LONG lReleaseCount, LPLONG lpPreviousCount)
				const lpPrev = this.readArg(cpu, 2);
				if (lpPrev !== 0) this.mem.writeU32(lpPrev, 1);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'CreateEventExA':
			case 'CreateEventExW': {
				const lpName = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 2) >>> 0;
				const bManualReset = (dwFlags & 0x0000_0001) !== 0;
				const bInitialState = (dwFlags & 0x0000_0002) !== 0;
				const name = lpName !== 0 ? this.readStr(lpName, fn === 'CreateEventExW') : null;
				const h = this.threads.createEvent(bManualReset, bInitialState, name);
				this.returnStdcall(cpu, h, 4);
				return;
			}

			case 'InitOnceInitialize': {
				const lpInitOnce = this.readArg(cpu, 0);
				if (lpInitOnce !== 0) this.mem.writeU32(lpInitOnce, 0);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'InitOnceBeginInitialize': {
				const lpInitOnce = this.readArg(cpu, 0);
				const dwFlags = this.readArg(cpu, 1) >>> 0;
				const fPending = this.readArg(cpu, 2);
				const lpContext = this.readArg(cpu, 3);
				const cur = lpInitOnce !== 0 ? this.mem.readU32(lpInitOnce) : 0;
				if ((cur & 0x3) === 0x2) {
					if (fPending !== 0) this.mem.writeU32(fPending, 0);
					if (lpContext !== 0) this.mem.writeU32(lpContext, (cur & ~0x3) >>> 0);
					this.returnStdcall(cpu, 1, 4);
					return;
				}
				if ((dwFlags & 0x0000_0001) !== 0 /* INIT_ONCE_CHECK_ONLY */) {
					if (fPending !== 0) this.mem.writeU32(fPending, 0);
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				if (fPending !== 0) this.mem.writeU32(fPending, 1);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'InitOnceComplete': {
				const lpInitOnce = this.readArg(cpu, 0);
				const dwFlags = this.readArg(cpu, 1) >>> 0;
				const lpContext = this.readArg(cpu, 2) >>> 0;
				if (lpInitOnce !== 0) {
					if ((dwFlags & 0x0000_0004) !== 0 /* INIT_ONCE_INIT_FAILED */) {
						this.mem.writeU32(lpInitOnce, 0);
					} else {
						this.mem.writeU32(lpInitOnce, ((lpContext & ~0x3) | 0x2) >>> 0);
					}
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'InitOnceExecuteOnce': {
				const lpInitOnce = this.readArg(cpu, 0);
				const initFn = this.readArg(cpu, 1) >>> 0;
				const param = this.readArg(cpu, 2) >>> 0;
				const contextPtr = this.readArg(cpu, 3);
				const cur = lpInitOnce !== 0 ? this.mem.readU32(lpInitOnce) : 0;
				if ((cur & 0x3) === 0x2) {
					if (contextPtr !== 0) this.mem.writeU32(contextPtr, (cur & ~0x3) >>> 0);
					this.returnStdcall(cpu, 1, 4);
					return;
				}
				let ok = 1;
				if (initFn !== 0 && this.callbacks.onInvokeStdcall) {
					ok = await this.callbacks.onInvokeStdcall(initFn, [lpInitOnce, param, contextPtr]);
				}
				if (ok !== 0 && lpInitOnce !== 0) {
					const ctxVal = contextPtr !== 0 ? this.mem.readU32(contextPtr) : 0;
					this.mem.writeU32(lpInitOnce, ((ctxVal & ~0x3) | 0x2) >>> 0);
				}
				this.returnStdcall(cpu, ok !== 0 ? 1 : 0, 4);
				return;
			}

			case 'InitializeCriticalSectionEx': {
				const lpCs = this.readArg(cpu, 0);
				if (lpCs !== 0) {
					this.mem.fillBlock(lpCs, 0, 24);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'InitializeSRWLock':
			case 'InitializeConditionVariable': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.writeU32(ptr, 0);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'WakeConditionVariable':
			case 'WakeAllConditionVariable': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'InitializeSListHead': {
				const head = this.readArg(cpu, 0);
				if (head !== 0) {
					this.mem.writeU32(head, 0);
					this.mem.writeU32(head + 4, 0);
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'AreFileApisANSI': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'HeapSetInformation': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetUserDefaultUILanguage': {
				this.returnStdcall(cpu, 0x0409, 0);
				return;
			}

			case 'GetProductInfo': {
				const pdwProductType = this.readArg(cpu, 4);
				if (pdwProductType !== 0) this.mem.writeU32(pdwProductType, 0x0000_0030); // PRODUCT_PROFESSIONAL
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'IsWow64Process2': {
				const pProcessMachine = this.readArg(cpu, 1);
				const pNativeMachine = this.readArg(cpu, 2);
				if (pProcessMachine !== 0) this.mem.writeU16(pProcessMachine, 0); // IMAGE_FILE_MACHINE_UNKNOWN
				if (pNativeMachine !== 0) this.mem.writeU16(pNativeMachine, 0x014c); // IMAGE_FILE_MACHINE_I386
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'LCMapStringEx': {
				// (lpLocaleName, dwMapFlags, lpSrcStr, cchSrc, lpDestStr, cchDest, lpVersionInfo, lpReserved, sortHandle)
				const dwMapFlags = this.readArg(cpu, 1) >>> 0;
				const lpSrcStr = this.readArg(cpu, 2);
				const cchSrc = this.readArg(cpu, 3) | 0;
				const lpDestStr = this.readArg(cpu, 4);
				const cchDest = this.readArg(cpu, 5) | 0;
				if (lpSrcStr === 0) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 9);
					return;
				}
				const includeNul = cchSrc < 0;
				let src = includeNul ? this.mem.readWString(lpSrcStr) : this.mem.readWString(lpSrcStr, cchSrc);
				if ((dwMapFlags & 0x0000_0100) !== 0 /* LCMAP_LOWERCASE */) src = src.toLowerCase();
				else if ((dwMapFlags & 0x0000_0200) !== 0 /* LCMAP_UPPERCASE */) src = src.toUpperCase();
				const reqLen = src.length + (includeNul ? 1 : 0);
				if (cchDest === 0 || lpDestStr === 0) {
					this.returnStdcall(cpu, reqLen, 9);
					return;
				}
				if (cchDest < reqLen) {
					this.mem.setLastError(122); // ERROR_INSUFFICIENT_BUFFER
					this.returnStdcall(cpu, 0, 9);
					return;
				}
				for (let i = 0; i < src.length; i++) {
					this.mem.writeU16((lpDestStr + i * 2) >>> 0, src.charCodeAt(i));
				}
				if (includeNul) {
					this.mem.writeU16((lpDestStr + src.length * 2) >>> 0, 0);
				}
				this.returnStdcall(cpu, reqLen, 9);
				return;
			}

			case 'RtlCaptureStackBackTrace': {
				const hashPtr = this.readArg(cpu, 3);
				if (hashPtr !== 0) this.mem.writeU32(hashPtr, 0);
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'SetEvent': {
				const hEvent = this.readArg(cpu, 0);
				const ok = this.threads.setEvent(hEvent);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'ResetEvent': {
				const hEvent = this.readArg(cpu, 0);
				const ok = this.threads.resetEvent(hEvent);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'ReleaseMutex': {
				const hMutex = this.readArg(cpu, 0);
				const ok = this.threads.releaseMutex(hMutex, this.threads.getCurrentTid());
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'WaitForSingleObject':
			case 'WaitForSingleObjectEx': {
				const argCount = fn === 'WaitForSingleObjectEx' ? 3 : 2;
				const hHandle = this.readArg(cpu, 0);
				const dwMilliseconds = this.readArg(cpu, 1) >>> 0;
				if (this.inCooperativeThread && dwMilliseconds > 0) {
					const pollRes = await this.threads.waitForSingleObject(
						hHandle,
						0,
						this.threads.getCurrentTid(),
					);
					if (pollRes === 0x0000_0102 /* WAIT_TIMEOUT */) {
						// Yield cooperative thread back to caller with EIP still at WaitForSingleObject
						// so the main thread can signal the event and resume us later.
						this.yieldCooperativeThread = true;
						return;
					}
					this.returnStdcall(cpu, pollRes, argCount);
					return;
				}
				if (
					dwMilliseconds > 0 &&
					this.interactiveMode &&
					this.callbackDepth === 0 &&
					!this.inCooperativeThread &&
					this.hasSuspendedGuiThread
				) {
					// Poll non-blockingly first; if still unsignaled (e.g. waiting for a live
					// cooperative GUI thread to exit or signal an event), yield this frame with
					// EIP still at WaitForSingleObject so the GUI thread can keep pumping.
					const pollRes = await this.threads.waitForSingleObject(
						hHandle,
						0,
						this.threads.getCurrentTid(),
					);
					if (pollRes === 0x0000_0102 /* WAIT_TIMEOUT */) {
						this.waitingForMessage = true;
						return;
					}
					this.returnStdcall(cpu, pollRes, argCount);
					return;
				}
				const waitRes = await this.threads.waitForSingleObject(
					hHandle,
					dwMilliseconds,
					this.threads.getCurrentTid(),
				);
				this.returnStdcall(cpu, waitRes, argCount);
				return;
			}

			case 'WaitForMultipleObjects':
			case 'WaitForMultipleObjectsEx': {
				const argCount = fn === 'WaitForMultipleObjectsEx' ? 5 : 4;
				const nCount = Math.min(64, this.readArg(cpu, 0) >>> 0);
				const lpHandles = this.readArg(cpu, 1);
				const bWaitAll = this.readArg(cpu, 2) !== 0;
				const dwMilliseconds = this.readArg(cpu, 3) >>> 0;
				const handles: number[] = [];
				for (let i = 0; i < nCount; i++) {
					handles.push(this.mem.readU32(lpHandles + i * 4));
				}
				const tid = this.threads.getCurrentTid();
				const pollHandles = async (): Promise<number> => {
					if (nCount === 0) return 0xffff_ffff; // WAIT_FAILED
					if (bWaitAll) {
						let allSignaled = true;
						for (let i = 0; i < handles.length; i++) {
							const r = await this.threads.waitForSingleObject(handles[i], 0, tid);
							if (r !== 0) {
								allSignaled = false;
								break;
							}
						}
						return allSignaled ? 0 : 0x0000_0102;
					}
					for (let i = 0; i < handles.length; i++) {
						const r = await this.threads.waitForSingleObject(handles[i], 0, tid);
						if (r === 0) return i; // WAIT_OBJECT_0 + i
					}
					return 0x0000_0102; // WAIT_TIMEOUT
				};
				const res = await pollHandles();
				if (res === 0x0000_0102 && this.inCooperativeThread && dwMilliseconds > 0) {
					this.yieldCooperativeThread = true;
					return;
				}
				this.returnStdcall(cpu, res, argCount);
				return;
			}

			case 'AllocConsole': {
				this.conhost.allocated = true;
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'FreeConsole': {
				this.conhost.allocated = false;
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetConsoleWindow': {
				if (this.conhost.consoleHwnd === 0 && this.conhost.allocated) {
					this.conhost.consoleHwnd = 0x000c_0001;
				}
				this.returnStdcall(cpu, this.conhost.allocated ? this.conhost.consoleHwnd : 0, 0);
				return;
			}

			case 'GetConsoleMode': {
				const hConsole = this.readArg(cpu, 0) >>> 0;
				const lpMode = this.readArg(cpu, 1);
				if (this.isConsoleInputHandle(hConsole)) {
					if (lpMode !== 0) this.mem.writeU32(lpMode, this.conhost.inputMode >>> 0);
					this.returnStdcall(cpu, 1, 2);
					return;
				}
				if (this.isConsoleOutputHandle(hConsole)) {
					if (lpMode !== 0) this.mem.writeU32(lpMode, this.conhost.outputMode >>> 0);
					this.returnStdcall(cpu, 1, 2);
					return;
				}
				this.mem.setLastError(6); // ERROR_INVALID_HANDLE
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'SetConsoleMode': {
				const hConsole = this.readArg(cpu, 0) >>> 0;
				const dwMode = this.readArg(cpu, 1) >>> 0;
				if (this.isConsoleInputHandle(hConsole)) {
					this.conhost.inputMode = dwMode;
					this.returnStdcall(cpu, 1, 2);
					return;
				}
				if (this.isConsoleOutputHandle(hConsole)) {
					this.conhost.outputMode = dwMode;
					this.returnStdcall(cpu, 1, 2);
					return;
				}
				this.mem.setLastError(6);
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'GetConsoleCP': {
				this.returnStdcall(cpu, this.conhost.inputCP >>> 0, 0);
				return;
			}

			case 'GetConsoleOutputCP': {
				this.returnStdcall(cpu, this.conhost.outputCP >>> 0, 0);
				return;
			}

			case 'SetConsoleCP': {
				this.conhost.inputCP = this.readArg(cpu, 0) >>> 0;
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetConsoleOutputCP': {
				this.conhost.outputCP = this.readArg(cpu, 0) >>> 0;
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetConsoleScreenBufferInfo': {
				const hConsole = this.readArg(cpu, 0) >>> 0;
				const lpInfo = this.readArg(cpu, 1);
				if (!this.isConsoleOutputHandle(hConsole) || lpInfo === 0) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const info = this.conhost.getScreenBufferInfo();
				this.mem.writeU16(lpInfo + 0, info.width & 0xffff);
				this.mem.writeU16(lpInfo + 2, info.height & 0xffff);
				this.mem.writeU16(lpInfo + 4, info.cursorX & 0xffff);
				this.mem.writeU16(lpInfo + 6, info.cursorY & 0xffff);
				this.mem.writeU16(lpInfo + 8, info.attributes & 0xffff);
				this.mem.writeU16(lpInfo + 10, info.window.left & 0xffff);
				this.mem.writeU16(lpInfo + 12, info.window.top & 0xffff);
				this.mem.writeU16(lpInfo + 14, info.window.right & 0xffff);
				this.mem.writeU16(lpInfo + 16, info.window.bottom & 0xffff);
				this.mem.writeU16(lpInfo + 18, info.maxWindowWidth & 0xffff);
				this.mem.writeU16(lpInfo + 20, info.maxWindowHeight & 0xffff);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetConsoleCursorPosition': {
				const hConsole = this.readArg(cpu, 0) >>> 0;
				const dwCoord = this.readArg(cpu, 1) >>> 0;
				if (!this.isConsoleOutputHandle(hConsole)) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const x = (dwCoord & 0xffff) << 16 >> 16;
				const y = ((dwCoord >>> 16) & 0xffff) << 16 >> 16;
				const ok = this.conhost.setCursorPosition(x, y);
				this.returnStdcall(cpu, ok ? 1 : 0, 2);
				return;
			}

			case 'GetConsoleCursorInfo': {
				const lpInfo = this.readArg(cpu, 1);
				if (lpInfo !== 0) {
					this.mem.writeU32(lpInfo + 0, this.conhost.cursorSize >>> 0);
					this.mem.writeU32(lpInfo + 4, this.conhost.cursorVisible ? 1 : 0);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetConsoleCursorInfo': {
				const lpInfo = this.readArg(cpu, 1);
				if (lpInfo !== 0) {
					this.conhost.cursorSize = Math.max(1, Math.min(100, this.mem.readU32(lpInfo + 0)));
					this.conhost.cursorVisible = this.mem.readU32(lpInfo + 4) !== 0;
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetConsoleTextAttribute': {
				const hConsole = this.readArg(cpu, 0) >>> 0;
				const wAttrs = this.readArg(cpu, 1) & 0xffff;
				if (!this.isConsoleOutputHandle(hConsole)) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				this.conhost.setTextAttribute(wAttrs);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'WriteConsoleA':
			case 'WriteConsoleW': {
				const isWide = fn === 'WriteConsoleW';
				const hConsole = this.readArg(cpu, 0) >>> 0;
				const lpBuf = this.readArg(cpu, 1);
				const nChars = this.readArg(cpu, 2) >>> 0;
				const lpWritten = this.readArg(cpu, 3);
				if (!this.isConsoleOutputHandle(hConsole)) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				let s = '';
				if (lpBuf !== 0 && nChars > 0) {
					if (isWide) {
						const parts: string[] = [];
						for (let i = 0; i < nChars; i++) {
							parts.push(String.fromCharCode(this.mem.readU16(lpBuf + i * 2)));
						}
						s = parts.join('');
					} else {
						s = this.dec.decode(this.mem.readBytes(lpBuf, nChars));
					}
				}
				this.writeStdout(s);
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, nChars);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'WriteConsoleOutputA':
			case 'WriteConsoleOutputW': {
				const isWide = fn === 'WriteConsoleOutputW';
				const lpBuffer = this.readArg(cpu, 1);
				const dwBufferSize = this.readArg(cpu, 2) >>> 0;
				const dwBufferCoord = this.readArg(cpu, 3) >>> 0;
				const lpWriteRegion = this.readArg(cpu, 4);
				const bufW = dwBufferSize & 0xffff;
				const bufH = (dwBufferSize >>> 16) & 0xffff;
				const srcX = dwBufferCoord & 0xffff;
				const srcY = (dwBufferCoord >>> 16) & 0xffff;
				if (lpBuffer !== 0 && lpWriteRegion !== 0 && bufW > 0 && bufH > 0) {
					const region = {
						left: this.mem.readI16(lpWriteRegion + 0),
						top: this.mem.readI16(lpWriteRegion + 2),
						right: this.mem.readI16(lpWriteRegion + 4),
						bottom: this.mem.readI16(lpWriteRegion + 6),
					};
					const cells: Array<{ charCode: number; attr: number }> = [];
					const count = bufW * bufH;
					for (let i = 0; i < count; i++) {
						const base = lpBuffer + i * 4;
						const charCode = isWide ? this.mem.readU16(base) : this.mem.readU8(base);
						const attr = this.mem.readU16(base + 2);
						cells.push({ charCode, attr });
					}
					const actual = this.conhost.writeOutput(cells, bufW, bufH, srcX, srcY, region);
					this.mem.writeU16(lpWriteRegion + 0, actual.left & 0xffff);
					this.mem.writeU16(lpWriteRegion + 2, actual.top & 0xffff);
					this.mem.writeU16(lpWriteRegion + 4, actual.right & 0xffff);
					this.mem.writeU16(lpWriteRegion + 6, actual.bottom & 0xffff);
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'WriteConsoleOutputCharacterA':
			case 'WriteConsoleOutputCharacterW': {
				const isWide = fn === 'WriteConsoleOutputCharacterW';
				const lpChars = this.readArg(cpu, 1);
				const nLength = this.readArg(cpu, 2) >>> 0;
				const dwCoord = this.readArg(cpu, 3) >>> 0;
				const lpWritten = this.readArg(cpu, 4);
				const x = dwCoord & 0xffff;
				const y = (dwCoord >>> 16) & 0xffff;
				let text = '';
				if (lpChars !== 0 && nLength > 0) {
					if (isWide) {
						for (let i = 0; i < nLength; i++) {
							text += String.fromCharCode(this.mem.readU16(lpChars + i * 2));
						}
					} else {
						text = this.dec.decode(this.mem.readBytes(lpChars, nLength));
					}
				}
				const written = this.conhost.writeOutputCharacter(text, x, y);
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, written >>> 0);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'WriteConsoleOutputAttribute': {
				const lpAttr = this.readArg(cpu, 1);
				const nLength = this.readArg(cpu, 2) >>> 0;
				const dwCoord = this.readArg(cpu, 3) >>> 0;
				const lpWritten = this.readArg(cpu, 4);
				const x = dwCoord & 0xffff;
				const y = (dwCoord >>> 16) & 0xffff;
				const arr = new Uint16Array(nLength);
				if (lpAttr !== 0) {
					for (let i = 0; i < nLength; i++) {
						arr[i] = this.mem.readU16(lpAttr + i * 2);
					}
				}
				const written = this.conhost.writeOutputAttribute(arr, x, y);
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, written >>> 0);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'FillConsoleOutputCharacterA':
			case 'FillConsoleOutputCharacterW': {
				const isWide = fn === 'FillConsoleOutputCharacterW';
				const cChar = this.readArg(cpu, 1) & (isWide ? 0xffff : 0xff);
				const nLength = this.readArg(cpu, 2) >>> 0;
				const dwCoord = this.readArg(cpu, 3) >>> 0;
				const lpWritten = this.readArg(cpu, 4);
				const x = dwCoord & 0xffff;
				const y = (dwCoord >>> 16) & 0xffff;
				const written = this.conhost.fillOutputCharacter(cChar, nLength, x, y);
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, written >>> 0);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'FillConsoleOutputAttribute': {
				const wAttr = this.readArg(cpu, 1) & 0xffff;
				const nLength = this.readArg(cpu, 2) >>> 0;
				const dwCoord = this.readArg(cpu, 3) >>> 0;
				const lpWritten = this.readArg(cpu, 4);
				const x = dwCoord & 0xffff;
				const y = (dwCoord >>> 16) & 0xffff;
				const written = this.conhost.fillOutputAttribute(wAttr, nLength, x, y);
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, written >>> 0);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'ScrollConsoleScreenBufferA':
			case 'ScrollConsoleScreenBufferW': {
				const isWide = fn === 'ScrollConsoleScreenBufferW';
				const lpScrollRect = this.readArg(cpu, 1);
				const lpClipRect = this.readArg(cpu, 2);
				const dwDestOrigin = this.readArg(cpu, 3) >>> 0;
				const lpFill = this.readArg(cpu, 4);
				if (lpScrollRect !== 0) {
					const scrollRect = {
						left: this.mem.readI16(lpScrollRect + 0),
						top: this.mem.readI16(lpScrollRect + 2),
						right: this.mem.readI16(lpScrollRect + 4),
						bottom: this.mem.readI16(lpScrollRect + 6),
					};
					const clipRect =
						lpClipRect !== 0
							? {
									left: this.mem.readI16(lpClipRect + 0),
									top: this.mem.readI16(lpClipRect + 2),
									right: this.mem.readI16(lpClipRect + 4),
									bottom: this.mem.readI16(lpClipRect + 6),
								}
							: null;
					const destX = (dwDestOrigin & 0xffff) << 16 >> 16;
					const destY = ((dwDestOrigin >>> 16) & 0xffff) << 16 >> 16;
					const fillChar = lpFill !== 0 ? (isWide ? this.mem.readU16(lpFill) : this.mem.readU8(lpFill)) : 0x20;
					const fillAttr = lpFill !== 0 ? this.mem.readU16(lpFill + 2) : this.conhost.attributes;
					this.conhost.scrollScreenBuffer(scrollRect, clipRect, destX, destY, fillChar, fillAttr);
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'ReadConsoleA':
			case 'ReadConsoleW': {
				const isWide = fn === 'ReadConsoleW';
				const hConsole = this.readArg(cpu, 0) >>> 0;
				const lpBuffer = this.readArg(cpu, 1);
				const nCharsToRead = this.readArg(cpu, 2) >>> 0;
				const lpCharsRead = this.readArg(cpu, 3);
				if (!this.isConsoleInputHandle(hConsole)) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				if (this.conhost.consumeCtrlC()) {
					if (lpCharsRead !== 0) this.mem.writeU32(lpCharsRead, 0);
					this.mem.setLastError(995); // ERROR_OPERATION_ABORTED
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const str = this.conhost.readChars(Math.max(1, nCharsToRead));
				if (str === null) {
					this.waitingForConsoleInput = true;
					return;
				}
				const count = Math.min(str.length, nCharsToRead);
				if (lpBuffer !== 0 && count > 0) {
					if (isWide) {
						for (let i = 0; i < count; i++) {
							this.mem.writeU16(lpBuffer + i * 2, str.charCodeAt(i));
						}
					} else {
						for (let i = 0; i < count; i++) {
							this.mem.writeU8(lpBuffer + i, str.charCodeAt(i) & 0xff);
						}
					}
				}
				if (lpCharsRead !== 0) this.mem.writeU32(lpCharsRead, count >>> 0);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'ReadConsoleInputA':
			case 'ReadConsoleInputW':
			case 'PeekConsoleInputA':
			case 'PeekConsoleInputW': {
				const isWide = fn.endsWith('W');
				const isPeek = fn.startsWith('Peek');
				const lpBuffer = this.readArg(cpu, 1);
				const nLength = this.readArg(cpu, 2) >>> 0;
				const lpEventsRead = this.readArg(cpu, 3);
				const events = this.conhost.readInputRecords(nLength, isPeek);
				if (!isPeek && events.length === 0) {
					this.waitingForConsoleInput = true;
					return;
				}
				if (lpBuffer !== 0) {
					for (let i = 0; i < events.length; i++) {
						this.writeConsoleInputRecord(lpBuffer + i * 20, events[i], isWide);
					}
				}
				if (lpEventsRead !== 0) this.mem.writeU32(lpEventsRead, events.length >>> 0);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetNumberOfConsoleInputEvents': {
				const lpCount = this.readArg(cpu, 1);
				if (lpCount !== 0) this.mem.writeU32(lpCount, this.conhost.inputEvents.length >>> 0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'FlushConsoleInputBuffer': {
				this.conhost.flushInputBuffer();
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetConsoleCtrlHandler': {
				const handlerPtr = this.readArg(cpu, 0) >>> 0;
				const add = this.readArg(cpu, 1) !== 0;
				this.conhost.setCtrlHandler(handlerPtr, add);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetConsoleTitleA':
			case 'SetConsoleTitleW': {
				const isWide = fn === 'SetConsoleTitleW';
				const lpTitle = this.readArg(cpu, 0);
				const title = lpTitle !== 0 ? this.readStr(lpTitle, isWide) : '';
				this.conhost.setTitle(title);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetConsoleTitleA':
			case 'GetConsoleTitleW': {
				const isWide = fn === 'GetConsoleTitleW';
				const lpTitle = this.readArg(cpu, 0);
				const nSize = this.readArg(cpu, 1) >>> 0;
				const written = lpTitle !== 0 && nSize > 0 ? this.writeStr(lpTitle, this.conhost.title, isWide, nSize) : 0;
				this.returnStdcall(cpu, written >>> 0, 2);
				return;
			}

			case 'GetFullPathNameA':
			case 'GetFullPathNameW': {
				const isWide = fn === 'GetFullPathNameW';
				const lpFileName = this.readArg(cpu, 0);
				const nBufferLength = this.readArg(cpu, 1) >>> 0;
				const lpBuffer = this.readArg(cpu, 2);
				const lpFilePart = this.readArg(cpu, 3);
				const raw = lpFileName !== 0 ? this.readStr(lpFileName, isWide) : '';
				if (!raw) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const rawNorm = raw.replace(/\//g, '\\');
				let resolved: string;
				if (/^[A-Za-z]:\\/.test(rawNorm)) {
					resolved = rawNorm;
				} else if (/^[A-Za-z]:/.test(rawNorm)) {
					const drv = rawNorm.slice(0, 2).toUpperCase();
					const tail = rawNorm.slice(2);
					if (this.currentDir.slice(0, 2).toUpperCase() === drv) {
						const base = this.currentDir.endsWith('\\') ? this.currentDir : `${this.currentDir}\\`;
						resolved = base + tail;
					} else {
						resolved = `${drv}\\${tail}`;
					}
				} else if (rawNorm.startsWith('\\')) {
					resolved = this.currentDir.slice(0, 2).toUpperCase() + rawNorm;
				} else {
					const base = this.currentDir.endsWith('\\') ? this.currentDir : `${this.currentDir}\\`;
					resolved = base + rawNorm;
				}
				// Normalize . and .. components while keeping drive prefix (e.g. C:\)
				let prefix = '';
				let rest = resolved;
				const driveMatch = rest.match(/^([A-Za-z]:\\?)(.*)$/);
				if (driveMatch) {
					prefix = driveMatch[1].slice(0, 2).toUpperCase() + '\\';
					rest = driveMatch[2];
				} else if (rest.startsWith('\\')) {
					prefix = this.currentDir.slice(0, 2).toUpperCase() + '\\';
					rest = rest.replace(/^\\+/, '');
				}
				const segs: string[] = [];
				for (const part of rest.split('\\')) {
					if (!part || part === '.') continue;
					if (part === '..') {
						if (segs.length > 0) segs.pop();
					} else {
						segs.push(part);
					}
				}
				const fullPath = prefix + segs.join('\\');
				if (lpBuffer === 0 || nBufferLength <= fullPath.length) {
					this.returnStdcall(cpu, fullPath.length + 1, 4);
					return;
				}
				const written = this.writeStr(lpBuffer, fullPath, isWide, nBufferLength);
				if (lpFilePart !== 0) {
					if (fullPath.endsWith('\\') || segs.length === 0) {
						this.mem.writeU32(lpFilePart, 0);
					} else {
						const lastSlash = fullPath.lastIndexOf('\\');
						const fileOff = lastSlash >= 0 ? lastSlash + 1 : 0;
						this.mem.writeU32(lpFilePart, (lpBuffer + fileOff * (isWide ? 2 : 1)) >>> 0);
					}
				}
				this.returnStdcall(cpu, written >>> 0, 4);
				return;
			}

			case 'SetConsoleInputExeNameA':
			case 'SetConsoleInputExeNameW': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetVolumeInformationA':
			case 'GetVolumeInformationW': {
				const isWide = fn === 'GetVolumeInformationW';
				const lpVolumeNameBuffer = this.readArg(cpu, 1);
				const nVolumeNameSize = this.readArg(cpu, 2) >>> 0;
				const lpVolumeSerialNumber = this.readArg(cpu, 3);
				const lpMaximumComponentLength = this.readArg(cpu, 4);
				const lpFileSystemFlags = this.readArg(cpu, 5);
				const lpFileSystemNameBuffer = this.readArg(cpu, 6);
				const nFileSystemNameSize = this.readArg(cpu, 7) >>> 0;
				if (lpVolumeNameBuffer !== 0 && nVolumeNameSize > 0) {
					this.writeStr(lpVolumeNameBuffer, 'VIBEOS', isWide, nVolumeNameSize);
				}
				if (lpVolumeSerialNumber !== 0) {
					this.mem.writeU32(lpVolumeSerialNumber, 0x2026_1210);
				}
				if (lpMaximumComponentLength !== 0) {
					this.mem.writeU32(lpMaximumComponentLength, 255);
				}
				if (lpFileSystemFlags !== 0) {
					this.mem.writeU32(lpFileSystemFlags, 0x0000_0007); // CASE_PRESERVED | UNICODE_ON_DISK
				}
				if (lpFileSystemNameBuffer !== 0 && nFileSystemNameSize > 0) {
					this.writeStr(lpFileSystemNameBuffer, 'NTFS', isWide, nFileSystemNameSize);
				}
				this.returnStdcall(cpu, 1, 8);
				return;
			}

			case 'GetDiskFreeSpaceExA':
			case 'GetDiskFreeSpaceExW': {
				const lpFreeBytesAvailable = this.readArg(cpu, 1);
				const lpTotalNumberOfBytes = this.readArg(cpu, 2);
				const lpTotalNumberOfFreeBytes = this.readArg(cpu, 3);
				const totalBytes = 40n * 1024n * 1024n * 1024n; // 40 GiB
				const freeBytes = 32n * 1024n * 1024n * 1024n; // 32 GiB
				if (lpFreeBytesAvailable !== 0) this.mem.writeU64(lpFreeBytesAvailable, freeBytes);
				if (lpTotalNumberOfBytes !== 0) this.mem.writeU64(lpTotalNumberOfBytes, totalBytes);
				if (lpTotalNumberOfFreeBytes !== 0) this.mem.writeU64(lpTotalNumberOfFreeBytes, freeBytes);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'FileTimeToLocalFileTime': {
				const lpFileTime = this.readArg(cpu, 0);
				const lpLocalFileTime = this.readArg(cpu, 1);
				if (lpFileTime !== 0 && lpLocalFileTime !== 0) {
					const ft = this.mem.readU64(lpFileTime);
					const offsetMin = new Date().getTimezoneOffset();
					const localFt = ft - BigInt(offsetMin) * 60n * 10_000_000n;
					this.mem.writeU64(lpLocalFileTime, localFt > 0n ? localFt : ft);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'FileTimeToSystemTime': {
				const lpFileTime = this.readArg(cpu, 0);
				const lpSystemTime = this.readArg(cpu, 1);
				if (lpFileTime !== 0 && lpSystemTime !== 0) {
					const ft = this.mem.readU64(lpFileTime);
					const unixMs = Number(ft / 10_000n - 11644473600000n);
					const d = Number.isFinite(unixMs) ? new Date(unixMs) : new Date();
					this.mem.writeU16(lpSystemTime + 0, d.getUTCFullYear());
					this.mem.writeU16(lpSystemTime + 2, d.getUTCMonth() + 1);
					this.mem.writeU16(lpSystemTime + 4, d.getUTCDay());
					this.mem.writeU16(lpSystemTime + 6, d.getUTCDate());
					this.mem.writeU16(lpSystemTime + 8, d.getUTCHours());
					this.mem.writeU16(lpSystemTime + 10, d.getUTCMinutes());
					this.mem.writeU16(lpSystemTime + 12, d.getUTCSeconds());
					this.mem.writeU16(lpSystemTime + 14, d.getUTCMilliseconds());
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SystemTimeToFileTime': {
				const lpSystemTime = this.readArg(cpu, 0);
				const lpFileTime = this.readArg(cpu, 1);
				if (lpSystemTime !== 0 && lpFileTime !== 0) {
					const y = this.mem.readU16(lpSystemTime + 0);
					const mo = this.mem.readU16(lpSystemTime + 2);
					const day = this.mem.readU16(lpSystemTime + 6);
					const h = this.mem.readU16(lpSystemTime + 8);
					const mi = this.mem.readU16(lpSystemTime + 10);
					const s = this.mem.readU16(lpSystemTime + 12);
					const ms = this.mem.readU16(lpSystemTime + 14);
					const unixMs = Date.UTC(y, Math.max(0, mo - 1), Math.max(1, day), h, mi, s, ms);
					const ft = (BigInt(Math.floor(unixMs)) + 11644473600000n) * 10_000n;
					this.mem.writeU64(lpFileTime, ft > 0n ? ft : 0n);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'CmdBatNotification': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetVDMCurrentDirectories': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'SetThreadLocale': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetThreadUILanguage': {
				const lang = this.readArg(cpu, 0) & 0xffff;
				this.returnStdcall(cpu, lang || 0x0409, 1);
				return;
			}

			case 'RegisterPenApp': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'GlobalCompact': {
				this.returnStdcall(cpu, 0x0100_0000, 1);
				return;
			}

			case 'GetUserDefaultLangID': {
				this.returnStdcall(cpu, 0x0409, 0);
				return;
			}

			case 'IsDBCSLeadByte': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'IsDBCSLeadByteEx': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'ProcessIdToSessionId': {
				const pid = this.readArg(cpu, 0) >>> 0;
				const pSessionId = this.readArg(cpu, 1);
				if (pSessionId !== 0) {
					this.mem.writeU32(pSessionId, pid === 0 || pid === 4 ? 0 : 1);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'WTSGetActiveConsoleSessionId': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetProcessTimes': {
				const lpCreation = this.readArg(cpu, 1);
				const lpExit = this.readArg(cpu, 2);
				const lpKernel = this.readArg(cpu, 3);
				const lpUser = this.readArg(cpu, 4);
				const elapsed100ns = Math.max(1, (Date.now() - this.startTimeMs) * 10000);
				if (lpCreation !== 0) this.mem.zero(lpCreation, 8);
				if (lpExit !== 0) this.mem.zero(lpExit, 8);
				if (lpKernel !== 0) {
					this.mem.writeU32(lpKernel, (elapsed100ns / 4) >>> 0);
					this.mem.writeU32(lpKernel + 4, 0);
				}
				if (lpUser !== 0) {
					this.mem.writeU32(lpUser, (elapsed100ns / 2) >>> 0);
					this.mem.writeU32(lpUser + 4, 0);
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'GetSystemTimes': {
				const lpIdle = this.readArg(cpu, 0);
				const lpKernel = this.readArg(cpu, 1);
				const lpUser = this.readArg(cpu, 2);
				const elapsed100ns = Math.max(1, (Date.now() - this.startTimeMs) * 10000);
				if (lpIdle !== 0) {
					this.mem.writeU32(lpIdle, (elapsed100ns * 0.8) >>> 0);
					this.mem.writeU32(lpIdle + 4, 0);
				}
				if (lpKernel !== 0) {
					this.mem.writeU32(lpKernel, (elapsed100ns * 0.9) >>> 0);
					this.mem.writeU32(lpKernel + 4, 0);
				}
				if (lpUser !== 0) {
					this.mem.writeU32(lpUser, (elapsed100ns * 0.1) >>> 0);
					this.mem.writeU32(lpUser + 4, 0);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetProcessIoCounters': {
				const lpIo = this.readArg(cpu, 1);
				if (lpIo !== 0) this.mem.zero(lpIo, 48);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetProcessHandleCount': {
				const pdwCount = this.readArg(cpu, 1);
				if (pdwCount !== 0) this.mem.writeU32(pdwCount, 16);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetProcessId':
			case 'GetProcessIdOfThread': {
				this.returnStdcall(cpu, 0x0100, 1);
				return;
			}

			case 'GetThreadId': {
				this.returnStdcall(cpu, this.threads.getCurrentThread().tid >>> 0, 1);
				return;
			}

			case 'IsWow64Process': {
				const pWow64 = this.readArg(cpu, 1);
				if (pWow64 !== 0) this.mem.writeU32(pWow64, 0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'EncodePointer':
			case 'DecodePointer': {
				const ptr = this.readArg(cpu, 0) >>> 0;
				this.returnStdcall(cpu, (ptr ^ 0x5a5a_a5a5) >>> 0, 1);
				return;
			}

			case 'GetTickCount64': {
				const ms = BigInt(Math.max(0, Math.floor(Date.now() - this.startTimeMs)));
				this.returnU64(cpu, ms, 0);
				return;
			}

			case 'CompareStringA':
			case 'CompareStringW': {
				const isWide = fn === 'CompareStringW';
				const dwCmpFlags = this.readArg(cpu, 1);
				const lpS1 = this.readArg(cpu, 2);
				const cch1 = this.readArg(cpu, 3) | 0;
				const lpS2 = this.readArg(cpu, 4);
				const cch2 = this.readArg(cpu, 5) | 0;
				let s1 = lpS1 !== 0 ? this.readStr(lpS1, isWide, cch1 >= 0 ? cch1 : undefined) : '';
				let s2 = lpS2 !== 0 ? this.readStr(lpS2, isWide, cch2 >= 0 ? cch2 : undefined) : '';
				if (cch1 >= 0) s1 = s1.slice(0, cch1);
				if (cch2 >= 0) s2 = s2.slice(0, cch2);
				if ((dwCmpFlags & 1) !== 0) {
					// NORM_IGNORECASE
					s1 = s1.toLowerCase();
					s2 = s2.toLowerCase();
				}
				const cmp = s1 < s2 ? 1 : s1 > s2 ? 3 : 2; // CSTR_LESS_THAN=1, CSTR_EQUAL=2, CSTR_GREATER_THAN=3
				this.returnStdcall(cpu, cmp, 6);
				return;
			}

			case 'FoldStringA':
			case 'FoldStringW': {
				const isWide = fn === 'FoldStringW';
				const lpSrc = this.readArg(cpu, 1);
				const cchSrc = this.readArg(cpu, 2) | 0;
				const lpDst = this.readArg(cpu, 3);
				const cchDst = this.readArg(cpu, 4) | 0;
				let s = lpSrc !== 0 ? this.readStr(lpSrc, isWide, cchSrc >= 0 ? cchSrc : undefined) : '';
				if (cchSrc >= 0) s = s.slice(0, cchSrc);
				const needed = s.length + (cchSrc < 0 ? 1 : 0);
				if (cchDst === 0 || lpDst === 0) {
					this.returnStdcall(cpu, needed, 5);
					return;
				}
				this.writeStr(lpDst, s, isWide, cchDst);
				this.returnStdcall(cpu, Math.min(needed, cchDst), 5);
				return;
			}

			case 'GetDateFormatA':
			case 'GetDateFormatW':
			case 'GetDateFormatEx': {
				const isWide = fn !== 'GetDateFormatA';
				const argc = fn === 'GetDateFormatEx' ? 7 : 6;
				const dwFlags = this.readArg(cpu, 1);
				const lpDate = this.readArg(cpu, 2);
				const lpFormat = this.readArg(cpu, 3);
				const lpOut = this.readArg(cpu, 4);
				const cchOut = this.readArg(cpu, 5) | 0;
				let y = 2000;
				let m = 1;
				let d = 1;
				let dow = 6;
				if (lpDate !== 0) {
					y = this.mem.readU16(lpDate);
					m = Math.max(1, Math.min(12, this.mem.readU16(lpDate + 2) || 1));
					d = Math.max(1, Math.min(31, this.mem.readU16(lpDate + 6) || 1));
					dow = new Date(y, m - 1, d).getDay();
				} else {
					const now = new Date();
					y = now.getFullYear();
					m = now.getMonth() + 1;
					d = now.getDate();
					dow = now.getDay();
				}
				const fmt =
					lpFormat !== 0
						? this.readStr(lpFormat, isWide, 256)
						: (dwFlags & 0x0002) !== 0 /* DATE_LONGDATE */
							? 'dddd, MMMM dd, yyyy'
							: 'M/d/yyyy';
				const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
				const abbrDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
				const monthNames = [
					'January', 'February', 'March', 'April', 'May', 'June',
					'July', 'August', 'September', 'October', 'November', 'December',
				];
				const abbrMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
				let text = '';
				for (let i = 0; i < fmt.length; ) {
					const ch = fmt[i];
					if (ch === "'") {
						i++;
						while (i < fmt.length) {
							if (fmt[i] === "'") {
								if (fmt[i + 1] === "'") {
									text += "'";
									i += 2;
								} else {
									i++;
									break;
								}
							} else {
								text += fmt[i++];
							}
						}
						continue;
					}
					if (ch === 'y' || ch === 'M' || ch === 'd') {
						let j = i;
						while (j < fmt.length && fmt[j] === ch) j++;
						const count = j - i;
						if (ch === 'y') {
							text += count >= 4 ? String(y).padStart(4, '0') : count === 2 ? String(y % 100).padStart(2, '0') : String(y % 100);
						} else if (ch === 'M') {
							if (count >= 4) text += monthNames[m - 1];
							else if (count === 3) text += abbrMonths[m - 1];
							else if (count === 2) text += String(m).padStart(2, '0');
							else text += String(m);
						} else if (ch === 'd') {
							if (count >= 4) text += dayNames[dow];
							else if (count === 3) text += abbrDays[dow];
							else if (count === 2) text += String(d).padStart(2, '0');
							else text += String(d);
						}
						i = j;
						continue;
					}
					text += ch;
					i++;
				}
				if (cchOut === 0 || lpOut === 0) {
					this.returnStdcall(cpu, text.length + 1, argc);
					return;
				}
				this.writeStr(lpOut, text, isWide, cchOut);
				this.returnStdcall(cpu, Math.min(text.length + 1, cchOut), argc);
				return;
			}

			case 'GetTimeFormatA':
			case 'GetTimeFormatW':
			case 'GetTimeFormatEx': {
				const isWide = fn !== 'GetTimeFormatA';
				const dwFlags = this.readArg(cpu, 1);
				const lpTime = this.readArg(cpu, 2);
				const lpFormat = this.readArg(cpu, 3);
				const lpOut = this.readArg(cpu, 4);
				const cchOut = this.readArg(cpu, 5) | 0;
				let hh = 12;
				let mm = 0;
				let ss = 0;
				if (lpTime !== 0) {
					hh = this.mem.readU16(lpTime + 8) % 24;
					mm = this.mem.readU16(lpTime + 10) % 60;
					ss = this.mem.readU16(lpTime + 12) % 60;
				} else {
					const now = new Date();
					hh = now.getHours();
					mm = now.getMinutes();
					ss = now.getSeconds();
				}
				const force24 = (dwFlags & 0x0008) !== 0; // TIME_FORCE24HOURFORMAT
				const noSeconds = (dwFlags & 0x0002) !== 0; // TIME_NOSECONDS
				const noMarker = (dwFlags & 0x0004) !== 0; // TIME_NOTIMEMARKER
				const fmt =
					lpFormat !== 0
						? this.readStr(lpFormat, isWide, 256)
						: force24
							? (noSeconds ? 'HH:mm' : 'HH:mm:ss')
							: (noSeconds ? (noMarker ? 'h:mm' : 'h:mm tt') : (noMarker ? 'h:mm:ss' : 'h:mm:ss tt'));
				const h12 = hh % 12 || 12;
				const ampm = hh >= 12 ? 'PM' : 'AM';
				let text = '';
				for (let i = 0; i < fmt.length; ) {
					const ch = fmt[i];
					if (ch === "'") {
						i++;
						while (i < fmt.length) {
							if (fmt[i] === "'") {
								if (fmt[i + 1] === "'") {
									text += "'";
									i += 2;
								} else {
									i++;
									break;
								}
							} else {
								text += fmt[i++];
							}
						}
						continue;
					}
					if (ch === 'H' || ch === 'h' || ch === 'm' || ch === 's' || ch === 't') {
						let j = i;
						while (j < fmt.length && fmt[j] === ch) j++;
						const count = j - i;
						if (ch === 'H') text += count >= 2 ? String(hh).padStart(2, '0') : String(hh);
						else if (ch === 'h') text += count >= 2 ? String(force24 ? hh : h12).padStart(2, '0') : String(force24 ? hh : h12);
						else if (ch === 'm') text += count >= 2 ? String(mm).padStart(2, '0') : String(mm);
						else if (ch === 's') text += count >= 2 ? String(ss).padStart(2, '0') : String(ss);
						else if (ch === 't') text += count >= 2 ? ampm : ampm[0];
						i = j;
						continue;
					}
					text += ch;
					i++;
				}
				if (cchOut === 0 || lpOut === 0) {
					this.returnStdcall(cpu, text.length + 1, 6);
					return;
				}
				this.writeStr(lpOut, text, isWide, cchOut);
				this.returnStdcall(cpu, Math.min(text.length + 1, cchOut), 6);
				return;
			}

			case 'EnumDateFormatsA':
			case 'EnumDateFormatsW': {
				const isWide = fn === 'EnumDateFormatsW';
				const lpProc = this.readArg(cpu, 0);
				const dwFlags = this.readArg(cpu, 2);
				const formats =
					(dwFlags & 0x0002) !== 0
						? ['dddd, MMMM dd, yyyy', 'MMMM dd, yyyy']
						: ['M/d/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd'];
				if (lpProc !== 0 && this.callbacks.onInvokeWndProc) {
					const buf = this.mem.heapAlloc(128, true);
					if (buf !== 0) {
						for (const f of formats) {
							this.writeStr(buf, f, isWide, 64);
							const cont = await this.callbacks.onInvokeWndProc(lpProc, buf, 0, 0, 0);
							if (cont === 0) break;
						}
						this.mem.heapFree(buf);
					}
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'EnumTimeFormatsA':
			case 'EnumTimeFormatsW': {
				const isWide = fn === 'EnumTimeFormatsW';
				const lpProc = this.readArg(cpu, 0);
				const formats = ['h:mm:ss tt', 'hh:mm:ss tt', 'H:mm:ss', 'HH:mm:ss'];
				if (lpProc !== 0 && this.callbacks.onInvokeWndProc) {
					const buf = this.mem.heapAlloc(128, true);
					if (buf !== 0) {
						for (const f of formats) {
							this.writeStr(buf, f, isWide, 64);
							const cont = await this.callbacks.onInvokeWndProc(lpProc, buf, 0, 0, 0);
							if (cont === 0) break;
						}
						this.mem.heapFree(buf);
					}
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetNumberFormatA':
			case 'GetNumberFormatW': {
				const isWide = fn === 'GetNumberFormatW';
				const lpVal = this.readArg(cpu, 2);
				const lpOut = this.readArg(cpu, 4);
				const cchOut = this.readArg(cpu, 5) | 0;
				const raw = lpVal !== 0 ? this.readStr(lpVal, isWide) : '0';
				const num = Number(raw);
				const text = Number.isFinite(num) ? Math.trunc(num).toLocaleString('en-US') : raw;
				if (cchOut === 0 || lpOut === 0) {
					this.returnStdcall(cpu, text.length + 1, 6);
					return;
				}
				this.writeStr(lpOut, text, isWide, cchOut);
				this.returnStdcall(cpu, Math.min(text.length + 1, cchOut), 6);
				return;
			}

			case 'CreateIoCompletionPort': {
				const existingPort = this.readArg(cpu, 1) >>> 0;
				if (existingPort !== 0 && this.iocpPorts.has(existingPort)) {
					this.returnStdcall(cpu, existingPort, 4);
					return;
				}
				const handle = this.nextIocpHandle;
				this.nextIocpHandle += 4;
				this.iocpPorts.set(handle, []);
				this.returnStdcall(cpu, handle, 4);
				return;
			}

			case 'PostQueuedCompletionStatus': {
				const hPort = this.readArg(cpu, 0) >>> 0;
				const bytes = this.readArg(cpu, 1) >>> 0;
				const key = this.readArg(cpu, 2) >>> 0;
				const overlapped = this.readArg(cpu, 3) >>> 0;
				const q = this.iocpPorts.get(hPort);
				if (!q) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				q.push({ bytes, key, overlapped });
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetQueuedCompletionStatus': {
				const hPort = this.readArg(cpu, 0) >>> 0;
				const lpBytes = this.readArg(cpu, 1);
				const lpKey = this.readArg(cpu, 2);
				const lpOverlapped = this.readArg(cpu, 3);
				const q = this.iocpPorts.get(hPort);
				if (!q) {
					if (lpOverlapped !== 0) this.mem.writeU32(lpOverlapped, 0);
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const item = q.shift();
				if (!item) {
					if (lpOverlapped !== 0) this.mem.writeU32(lpOverlapped, 0);
					this.mem.setLastError(258); // WAIT_TIMEOUT
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				if (lpBytes !== 0) this.mem.writeU32(lpBytes, item.bytes);
				if (lpKey !== 0) this.mem.writeU32(lpKey, item.key);
				if (lpOverlapped !== 0) this.mem.writeU32(lpOverlapped, item.overlapped);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'GetQueuedCompletionStatusEx': {
				const hPort = this.readArg(cpu, 0) >>> 0;
				const entriesPtr = this.readArg(cpu, 1);
				const ulCount = this.readArg(cpu, 2) >>> 0;
				const lpRemoved = this.readArg(cpu, 3);
				const q = this.iocpPorts.get(hPort);
				if (!q) {
					if (lpRemoved !== 0) this.mem.writeU32(lpRemoved, 0);
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 6);
					return;
				}
				let removed = 0;
				while (removed < ulCount && q.length > 0) {
					const item = q.shift()!;
					if (entriesPtr !== 0) {
						const off = (entriesPtr + removed * 16) >>> 0;
						this.mem.writeU32(off + 0, item.key);
						this.mem.writeU32(off + 4, item.overlapped);
						this.mem.writeU32(off + 8, 0);
						this.mem.writeU32(off + 12, item.bytes);
					}
					removed++;
				}
				if (lpRemoved !== 0) this.mem.writeU32(lpRemoved, removed);
				if (removed === 0) {
					this.mem.setLastError(258); // WAIT_TIMEOUT
					this.returnStdcall(cpu, 0, 6);
					return;
				}
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'CreateFileMappingA':
			case 'CreateFileMappingW': {
				const hFile = this.readArg(cpu, 0);
				const maxLow = this.readArg(cpu, 4);
				const handle = this.nextFileMapping;
				this.nextFileMapping += 4;
				this.fileMappings.set(handle, { fileHandle: hFile, size: maxLow });
				this.returnStdcall(cpu, handle, 6);
				return;
			}

			case 'OpenFileMappingA':
			case 'OpenFileMappingW': {
				this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'CreateActCtxA':
			case 'CreateActCtxW': {
				this.returnStdcall(cpu, 0x00ac_0001, 1);
				return;
			}

			case 'ActivateActCtx': {
				const lpCookie = this.readArg(cpu, 1);
				if (lpCookie !== 0) this.writePtr(cpu, lpCookie, 1);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'DeactivateActCtx': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'ReleaseActCtx': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'QueryFullProcessImageNameA':
			case 'QueryFullProcessImageNameW': {
				const isWide = fn === 'QueryFullProcessImageNameW';
				const lpExeName = this.readArg(cpu, 2);
				const lpdwSize = this.readArg(cpu, 3);
				const raw = this.commandLineStr.trim();
				const exePath = raw.startsWith('"')
					? raw.slice(1, raw.indexOf('"', 1) > 0 ? raw.indexOf('"', 1) : raw.length)
					: (raw.split(/\s+/)[0] || 'C:\\Windows\\System32\\app.exe');
				const cap = lpdwSize !== 0 ? this.mem.readU32(lpdwSize) >>> 0 : 0;
				if (lpExeName !== 0 && cap > 0) {
					const written = this.writeStr(lpExeName, exePath, isWide, cap);
					if (lpdwSize !== 0) this.mem.writeU32(lpdwSize, written >>> 0);
					this.returnStdcall(cpu, 1, 4);
					return;
				}
				this.mem.setLastError(122); // ERROR_INSUFFICIENT_BUFFER
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'SetProcessInformation': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'MapViewOfFile': {
				const hMap = this.readArg(cpu, 0) >>> 0;
				const offsetLow = this.readArg(cpu, 3) >>> 0;
				const nBytes = this.readArg(cpu, 4) >>> 0;
				const rec = this.fileMappings.get(hMap);
				if (!rec) {
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const fRec = this.fileHandles.get(rec.fileHandle);
				if (fRec) {
					try {
						const data = await this.kernel.fs.readFileBytes(fRec.posixPath);
						const len =
							nBytes > 0
								? Math.min(nBytes, Math.max(0, data.length - offsetLow))
								: Math.max(0, data.length - offsetLow);
						const allocSize = Math.max(4096, (len + 0xfff) & ~0xfff);
						const ptr = this.mem.virtualAlloc(0, allocSize);
						if (ptr !== 0) {
							if (len > 0) this.mem.writeBytes(ptr, data.subarray(offsetLow, offsetLow + len));
							this.mappedViewSizes.set(ptr, allocSize);
						}
						this.returnStdcall(cpu, ptr, 5);
						return;
					} catch {
						// Fall through to zeroed view
					}
				}
				const reqSize = Math.max(4096, nBytes || rec.size || 4096);
				const allocSize = (reqSize + 0xfff) & ~0xfff;
				if (rec.sharedAddr !== undefined && offsetLow === 0) {
					this.returnStdcall(cpu, rec.sharedAddr, 5);
					return;
				}
				const ptr = this.mem.virtualAlloc(0, allocSize);
				if (ptr !== 0) {
					this.mappedViewSizes.set(ptr, allocSize);
					if (offsetLow === 0) rec.sharedAddr = ptr;
				}
				this.returnStdcall(cpu, ptr, 5);
				return;
			}

			case 'UnmapViewOfFile': {
				const base = this.readArg(cpu, 0) >>> 0;
				if (base !== 0 && !this.mappedViewSizes.has(base)) {
					this.mem.heapFree(base);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetFileInformationByHandle': {
				const hFile = this.readArg(cpu, 0);
				const lpInfo = this.readArg(cpu, 1);
				const rec = this.fileHandles.get(hFile);
				if (!rec || lpInfo === 0) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const size = await this.fileHandleSize(rec);
				this.mem.zero(lpInfo, 52);
				this.mem.writeU32(lpInfo + 0, rec.direct?.isDirectory ? 0x10 : 0x80);
				this.mem.writeU32(lpInfo + 32, Math.floor(size / 0x1_0000_0000) >>> 0); // nFileSizeHigh
				this.mem.writeU32(lpInfo + 36, size >>> 0); // nFileSizeLow
				this.mem.writeU32(lpInfo + 40, 1); // nNumberOfLinks
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetEndOfFile': {
				const rec = this.fileHandles.get(this.readArg(cpu, 0));
				if (rec?.direct) await this.directVfs.truncate(rec.direct, rec.position);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'FindFirstFileA':
			case 'FindFirstFileW': {
				// one directory listing through the direct VFS; FindNextFile walks the copy
				const isWide = fn === 'FindFirstFileW';
				const winPath = this.readStr(this.readArg(cpu, 0), isWide);
				if (winPath === '') {
					this.failEmptyPath(cpu, INVALID_HANDLE_U32, 2);
					return;
				}
				let entries: DirectVfsEntry[] = [];
				try {
					entries = await this.findFirstEntries(winPath);
				} catch {
					// unreadable directory: reported as not found
				}
				this.finishFindFirst(cpu, entries, this.readArg(cpu, 1), isWide);
				return;
			}

			case 'FindNextFileA':
			case 'FindNextFileW': {
				const isWide = fn === 'FindNextFileW';
				const rec = this.findHandles.get(this.readArg(cpu, 0) >>> 0);
				if (!rec || rec.index >= rec.entries.length) {
					this.mem.setLastError(18); // ERROR_NO_MORE_FILES
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				this.writeFindData(this.readArg(cpu, 1), rec.entries[rec.index++], isWide);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'FindClose': {
				this.findHandles.delete(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetComputerNameA':
			case 'GetComputerNameW': {
				const isWide = fn === 'GetComputerNameW';
				const lpBuf = this.readArg(cpu, 0);
				const lpSize = this.readArg(cpu, 1);
				const name = this.env.get('COMPUTERNAME') ?? 'VIBEOS';
				const cap = lpSize !== 0 ? this.mem.readU32(lpSize) : 0;
				if (lpBuf !== 0 && cap > name.length) {
					this.writeStr(lpBuf, name, isWide, cap);
					if (lpSize !== 0) this.mem.writeU32(lpSize, name.length);
					this.returnStdcall(cpu, 1, 2);
				} else {
					if (lpSize !== 0) this.mem.writeU32(lpSize, name.length + 1);
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'SearchPathA':
			case 'SearchPathW': {
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'SetPriorityClass': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetPriorityClass': {
				this.returnStdcall(cpu, 0x0000_0020, 1); // NORMAL_PRIORITY_CLASS
				return;
			}

			case 'SetProcessShutdownParameters': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetProcessAffinityMask': {
				const lpProc = this.readArg(cpu, 1);
				const lpSys = this.readArg(cpu, 2);
				if (lpProc !== 0) this.mem.writeU32(lpProc, 1);
				if (lpSys !== 0) this.mem.writeU32(lpSys, 1);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'SetProcessAffinityMask': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetThreadTimes': {
				for (let i = 1; i <= 4; i++) {
					const ptr = this.readArg(cpu, i);
					if (ptr !== 0) this.mem.zero(ptr, 8);
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'OpenProcess': {
				const pid = this.readArg(cpu, 2) >>> 0;
				const handle = (0x0009_0000 | (pid & 0xffff)) >>> 0;
				this.openProcessHandles.set(handle, pid);
				this.returnStdcall(cpu, handle, 3);
				return;
			}

			case 'CreateProcessA':
			case 'CreateProcessW': {
				const isWide = fn === 'CreateProcessW';
				const lpApp = this.readArg(cpu, 0);
				const lpCmd = this.readArg(cpu, 1);
				const lpCwd = this.readArg(cpu, 7);
				const lpProcInfo = this.readArg(cpu, 9);
				const appStr = lpApp !== 0 ? (isWide ? this.mem.readWString(lpApp) : this.mem.readCString(lpApp)).trim() : '';
				const cmdStr = lpCmd !== 0 ? (isWide ? this.mem.readWString(lpCmd) : this.mem.readCString(lpCmd)).trim() : '';
				const cwdStr = lpCwd !== 0 ? (isWide ? this.mem.readWString(lpCwd) : this.mem.readCString(lpCwd)).trim() : '';
				let file = appStr;
				let parameters = '';
				if (!file && cmdStr) {
					const m = cmdStr.match(/^"([^"]+)"\s*(.*)$/) ?? cmdStr.match(/^(\S+)\s*(.*)$/);
					if (m) {
						file = m[1];
						parameters = m[2] ?? '';
					}
				} else if (file && cmdStr) {
					parameters = cmdStr;
				}
				if (file && this.callbacks.onShellExecute?.({ verb: 'open', file, parameters, directory: cwdStr, showCmd: 1 })) {
					if (lpProcInfo !== 0) {
						this.mem.writeU32(lpProcInfo + 0, 0x5000); // hProcess
						this.mem.writeU32(lpProcInfo + 4, 0x5004); // hThread
						this.mem.writeU32(lpProcInfo + 8, 4200); // dwProcessId
						this.mem.writeU32(lpProcInfo + 12, 4204); // dwThreadId
					}
					this.returnStdcall(cpu, 1, 10);
					return;
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 10);
				return;
			}

			case 'VerifyVersionInfoA':
			case 'VerifyVersionInfoW': {
				// BOOL VerifyVersionInfo(LPOSVERSIONINFOEX lpVersionInfo, DWORD dwTypeMask, DWORDLONG dwlConditionMask)
				const isWide = fn === 'VerifyVersionInfoW';
				const lpInfo = this.readArg(cpu, 0);
				const typeMask = this.readArg(cpu, 1) >>> 0;
				const condMask = this.isX64Cpu(cpu)
					? this.readArg64(cpu, 2)
					: ((BigInt(this.readArg(cpu, 3) >>> 0) << 32n) | BigInt(this.readArg(cpu, 2) >>> 0));
				const v = WIN32_COMPAT_PROFILES[this.compatProfile];
				let ok = true;
				if (lpInfo !== 0 && typeMask !== 0) {
					const condFor = (bitIndex: number): number =>
						Number((condMask >> BigInt(bitIndex * 3)) & 0x7n);
					const expMajor = this.mem.readU32(lpInfo + 4);
					const expMinor = this.mem.readU32(lpInfo + 8);
					const expBuild = this.mem.readU32(lpInfo + 12);
					const expPlatform = this.mem.readU32(lpInfo + 16);
					const spOff = isWide ? 276 : 148;
					const expSpMajor = this.mem.readU16(lpInfo + spOff);
					const expSpMinor = this.mem.readU16(lpInfo + spOff + 2);
					const expSuite = this.mem.readU16(lpInfo + spOff + 4);
					const expProd = this.mem.readU8(lpInfo + spOff + 6);

					if ((typeMask & 0x02) !== 0 && !compareVersionCondition(v.majorVersion, expMajor, condFor(1))) {
						ok = false;
					}
					if (ok && (typeMask & 0x01) !== 0) {
						const majorCond = (typeMask & 0x02) !== 0 ? condFor(1) : 0;
						const skipMinor =
							(majorCond === 3 || majorCond === 2) && v.majorVersion > expMajor;
						if (!skipMinor && !compareVersionCondition(v.minorVersion, expMinor, condFor(0))) {
							ok = false;
						}
					}
					if (ok && (typeMask & 0x04) !== 0 && !compareVersionCondition(v.buildNumber, expBuild, condFor(2))) {
						ok = false;
					}
					if (ok && (typeMask & 0x08) !== 0 && !compareVersionCondition(v.platformId, expPlatform, condFor(3))) {
						ok = false;
					}
					if (ok && (typeMask & 0x20) !== 0 && !compareVersionCondition(v.servicePackMajor, expSpMajor, condFor(5))) {
						ok = false;
					}
					if (ok && (typeMask & 0x10) !== 0 && !compareVersionCondition(v.servicePackMinor, expSpMinor, condFor(4))) {
						ok = false;
					}
					if (ok && (typeMask & 0x40) !== 0 && !compareVersionCondition(v.suiteMask, expSuite, condFor(6))) {
						ok = false;
					}
					if (ok && (typeMask & 0x80) !== 0 && !compareVersionCondition(v.productType, expProd, condFor(7))) {
						ok = false;
					}
				}
				if (!ok) {
					this.mem.setLastError(1150); // ERROR_OLD_WIN_VERSION
				}
				this.returnStdcall(cpu, ok ? 1 : 0, 4);
				return;
			}

			case 'CreatePipe':
			case 'CreateNamedPipeA':
			case 'CreateNamedPipeW':
			case 'ConnectNamedPipe':
			case 'DisconnectNamedPipe':
			case 'WaitNamedPipeA':
			case 'WaitNamedPipeW':
			case 'CallNamedPipeA':
			case 'CallNamedPipeW':
			case 'PeekNamedPipe':
			case 'SetNamedPipeHandleState':
			case 'GetNamedPipeHandleStateA':
			case 'GetNamedPipeHandleStateW':
			case 'GetNamedPipeInfo':
			case 'TransactNamedPipe':
			case 'CreateMailslotA':
			case 'CreateMailslotW':
			case 'GetMailslotInfo':
			case 'SetMailslotInfo': {
				if (
					this.pipes.dispatch(
						fn,
						cpu,
						this.mem,
						this.boundReadArg,
						this.boundReturnStdcall,
					)
				) {
					return;
				}
				if (fn.startsWith('Rtl')) {
					const rtlArgs = [
						this.readArg(cpu, 0),
						this.readArg(cpu, 1),
						this.readArg(cpu, 2),
						this.readArg(cpu, 3),
						this.readArg(cpu, 4),
						this.readArg(cpu, 5),
						this.readArg(cpu, 6),
						this.readArg(cpu, 7),
					];
					const rtlRes = tryDispatchRtl(fn, rtlArgs, this.ntdllRtl);
					if (rtlRes) {
						this.returnStdcall(cpu, rtlRes.returnValue, rtlRes.stackBytes >>> 2);
						return;
					}
				}
				if (allowUnhandled) {
					this.lastDispatchHandled = false;
					return;
				}
				if (this.tryCatalogFallback(cpu, 'kernel32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'kernel32.dll', fn);
			}

			case 'WinExec': {
				this.returnStdcall(cpu, 33, 2); // > 31 indicates success
				return;
			}

			case 'GetProcessVersion': {
				const v = WIN32_COMPAT_PROFILES[this.compatProfile];
				this.returnStdcall(cpu, ((v.majorVersion << 16) | (v.minorVersion & 0xffff)) >>> 0, 1);
				return;
			}

			case 'SetErrorMode': {
				const mode = this.readArg(cpu, 0) >>> 0;
				const prev = this.errorMode;
				this.errorMode = mode;
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'GetErrorMode': {
				this.returnStdcall(cpu, this.errorMode, 0);
				return;
			}

			case 'SetThreadErrorMode': {
				const mode = this.readArg(cpu, 0) >>> 0;
				const oldPtr = this.readArg(cpu, 1);
				if (oldPtr !== 0) this.mem.writeU32(oldPtr, this.errorMode);
				this.errorMode = mode;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			default:
				if (
					tryDispatchExplorerDll(
						'kernel32.dll',
						fn,
						cpu,
						this.mem,
						this.boundReadArg,
						this.boundReturnStdcall,
					)
				) {
					return;
				}
				if (fn.startsWith('Rtl')) {
					const rtlArgs = [
						this.readArg(cpu, 0),
						this.readArg(cpu, 1),
						this.readArg(cpu, 2),
						this.readArg(cpu, 3),
						this.readArg(cpu, 4),
						this.readArg(cpu, 5),
						this.readArg(cpu, 6),
						this.readArg(cpu, 7),
					];
					const rtlRes = tryDispatchRtl(fn, rtlArgs, this.ntdllRtl);
					if (rtlRes) {
						this.returnStdcall(cpu, rtlRes.returnValue, rtlRes.stackBytes >>> 2);
						return;
					}
				}
				if (allowUnhandled) {
					this.lastDispatchHandled = false;
					return;
				}
				if (this.tryCatalogFallback(cpu, 'kernel32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'kernel32.dll', fn);
		}
	}

	private ensureModuleHandle(dllLower: string): number {
		let h = this.loadedModules.get(dllLower);
		if (h === undefined) {
			h = this.nextModuleHandle;
			this.nextModuleHandle += 0x0010_0000;
			this.loadedModules.set(dllLower, h);
			this.moduleNamesByHandle.set(h, dllLower);
		}
		return h;
	}

	// GetModuleHandle resolution shared with ntdll!LdrGetDllHandle; 0 means not found
	private moduleHandleForName(nameLower: string): number {
		const found = this.moduleLookup?.findModule?.(nameLower);
		if (found) return found;
		const norm = nameLower.endsWith('.dll') || nameLower.endsWith('.exe') ? nameLower : `${nameLower}.dll`;
		const baseName = norm.slice(Math.max(norm.lastIndexOf('\\'), norm.lastIndexOf('/')) + 1);
		if (baseName.startsWith('libgcc_s')) return 0;
		return this.ensureModuleHandle(norm);
	}

	// LoadLibrary resolution shared with ntdll!LdrLoadDll; 0 means not found
	private async loadLibraryHandle(nameLower: string): Promise<number> {
		if (this.moduleLookup?.loadModule) {
			const loaded = await this.moduleLookup.loadModule(nameLower);
			if (loaded) return loaded;
		}
		const norm = nameLower.endsWith('.dll') || nameLower.endsWith('.ocx') ? nameLower : `${nameLower}.dll`;
		const baseName = norm.slice(Math.max(norm.lastIndexOf('\\'), norm.lastIndexOf('/')) + 1);
		if (
			baseName.startsWith('libgcc_s') ||
			nameLower.endsWith('.qts') ||
			nameLower.endsWith('.fmt') ||
			nameLower.endsWith('.plg') ||
			nameLower.endsWith('.flt') ||
			nameLower.endsWith('.asi')
		) {
			return 0;
		}
		return this.ensureModuleHandle(norm);
	}

	// GetProcAddress resolution shared with ntdll!LdrGetProcedureAddress; 0 means not found
	private procAddressFor(hModule: number, nameOrOrd: string | number): number {
		const isOrd = typeof nameOrOrd === 'number';
		if (this.moduleLookup?.getProcAddress) {
			const resolved = this.moduleLookup.getProcAddress(hModule, nameOrOrd);
			if (resolved !== null && resolved !== undefined) return resolved;
		}
		const dllName = this.moduleNamesByHandle.get(hModule) ?? 'kernel32.dll';
		const funcName = isOrd ? `Ordinal#${nameOrOrd & 0xffff}` : nameOrOrd;
		// On real Windows, advapi32.dll does not export Netapi32 Net* functions.
		// Apps like Foxit Reader probe advapi32!NetUserGetLocalGroups expecting NULL
		// to skip a broken legacy code path.
		if (
			!isOrd &&
			dllName.toLowerCase() === 'advapi32.dll' &&
			(funcName.startsWith('NetUser') ||
				funcName.startsWith('NetLocalGroup') ||
				funcName.startsWith('NetApiBuffer') ||
				funcName.startsWith('NetGroup') ||
				funcName.startsWith('NetShare') ||
				funcName.startsWith('NetServer'))
		) {
			return 0;
		}
		return this.imports.register(dllName, funcName, isOrd ? nameOrOrd & 0xffff : null).thunkAddr;
	}

	private moduleNameForHandle(hModule: number): string | null {
		const h = hModule >>> 0;
		const pseudo = this.moduleNamesByHandle.get(h);
		if (pseudo) return pseudo;
		const path = h === this.mainModuleBase ? this.mainModulePath : this.moduleLookup?.getModuleFileName?.(h);
		if (!path) return null;
		return path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1).toLowerCase();
	}

	// ported ntdll layers (syscalls.ts, ldrCrt.ts) fill gaps behind the hand-written
	// handlers; built on first use so processes that never reach them pay nothing
	private get ntdllBridge(): NtdllHleBridge {
		if (this.ntdllBridgeImpl) return this.ntdllBridgeImpl;
		const moduleOf = (base: number) => (base ? { base, size: 0x0001_0000 } : null);
		this.ntdllBridgeImpl = new NtdllHleBridge(this.mem, {
			syscallOptions: () => ({
				objectManager: this.kernel.objectManager,
				registry: this.kernel.registry,
				fs: this.kernel.fs,
				pid: this.mem.readU32(TEB_ADDR + 0x20) || 1200,
				tid: this.mem.readU32(TEB_ADDR + 0x24) || 1204,
				imageName: this.mainModulePath.slice(this.mainModulePath.lastIndexOf('\\') + 1),
				commandLine: this.mainModulePath,
			}),
			pebAddress: PEB_ADDR,
			tebAddress: TEB_ADDR,
			cwdPosix: () => this.kernel.objectManager.windowsToPosix(this.currentDir),
			loadModule: async (name) => moduleOf(await this.loadLibraryHandle(name.toLowerCase())),
			findModule: (name) => moduleOf(this.moduleHandleForName(name.toLowerCase())),
			moduleName: (base) => this.moduleNameForHandle(base),
			getProcAddress: (base, nameOrOrd) => this.procAddressFor(base, nameOrOrd),
		});
		return this.ntdllBridgeImpl;
	}

	// =========================================================================
	// user32.dll
	// =========================================================================
	private async dispatchUser32(cpu: X86Cpu, fn: string, allowUnhandled = false): Promise<void> {
		switch (fn) {
			case 'SetWindowsHookA':
			case 'SetWindowsHookW': {
				this.returnStdcall(cpu, 0x6000_0001, 2);
				return;
			}

			case 'UnhookWindowsHook': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetWindowsHookExA':
			case 'SetWindowsHookExW': {
				const idHook = this.readArg(cpu, 0) | 0;
				const lpfn = this.readArg(cpu, 1) >>> 0;
				const hHook = this.nextHookHandle++;
				if (idHook === 5 && lpfn !== 0) {
					this.cbtHooks.push({ handle: hHook, proc: lpfn });
				}
				this.returnStdcall(cpu, hHook, 4);
				return;
			}

			case 'UnhookWindowsHookEx': {
				const hHook = this.readArg(cpu, 0) >>> 0;
				const idx = this.cbtHooks.findIndex((h) => h.handle === hHook);
				if (idx >= 0) this.cbtHooks.splice(idx, 1);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'CallNextHookEx': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'SetWinEventHook': {
				this.returnStdcall(cpu, 0x6000_0002, 7);
				return;
			}

			case 'UnhookWinEvent': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'RegisterDeviceNotificationA':
			case 'RegisterDeviceNotificationW': {
				this.returnStdcall(cpu, 0x6000_0004, 3);
				return;
			}

			case 'UnregisterDeviceNotification': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetClipboardViewer': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'ChangeClipboardChain': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'MapDialogRect': {
				const lpRect = this.readArg(cpu, 1);
				if (lpRect !== 0) {
					const l = this.mem.readI32(lpRect);
					const t = this.mem.readI32(lpRect + 4);
					const r = this.mem.readI32(lpRect + 8);
					const b = this.mem.readI32(lpRect + 12);
					this.mem.writeU32(lpRect, Math.round((l * 6) / 4) | 0);
					this.mem.writeU32(lpRect + 4, Math.round((t * 13) / 8) | 0);
					this.mem.writeU32(lpRect + 8, Math.round((r * 6) / 4) | 0);
					this.mem.writeU32(lpRect + 12, Math.round((b * 13) / 8) | 0);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'EnumChildWindows': {
				// (hWndParent, lpEnumFunc, lParam)
				const hWndParent = this.readArg(cpu, 0);
				const lpEnumFunc = this.readArg(cpu, 1);
				const lParam = this.readArg(cpu, 2);
				if (lpEnumFunc !== 0) {
					const descendants: number[] = [];
					const queue: number[] = [hWndParent];
					const visited = new Set<number>([hWndParent]);
					while (queue.length > 0) {
						const cur = queue.shift()!;
						for (const w of this.windows.values()) {
							if (w.parentHwnd === cur && !visited.has(w.hwnd)) {
								visited.add(w.hwnd);
								descendants.push(w.hwnd);
								queue.push(w.hwnd);
							}
						}
					}
					for (const childHwnd of descendants) {
						const cont = await cpu.callGuestStdcallAsync(
							lpEnumFunc,
							[childHwnd, lParam],
							async (addr) => {
								await this.dispatch(cpu, addr);
							},
							200_000,
						);
						if (cont === 0) break;
					}
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetKeyNameTextA':
			case 'GetKeyNameTextW': {
				const lParam = this.readArg(cpu, 0) >>> 0;
				const lpString = this.readArg(cpu, 1);
				const cchSize = this.readArg(cpu, 2) | 0;
				const isWide = fn === 'GetKeyNameTextW';
				const scan = (lParam >>> 16) & 0xff;
				const isExt = ((lParam >>> 24) & 1) !== 0;
				const name = (isExt ? US_EXTENDED_SCAN_NAMES[scan] : undefined)
					?? US_KEY_BY_SCAN.get(scan)?.name
					?? '';
				if (lpString !== 0 && cchSize > 0 && name.length > 0) {
					const written = this.writeStr(lpString, name, isWide, cchSize);
					this.returnStdcall(cpu, written, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'DdeInitializeA':
			case 'DdeInitializeW': {
				const pidInst = this.readArg(cpu, 0);
				if (pidInst !== 0 && this.mem.readU32(pidInst) === 0) {
					this.mem.writeU32(pidInst, 0x0001_dde1);
				}
				this.returnStdcall(cpu, 0, 4); // DMLERR_NO_ERROR
				return;
			}

			case 'DdeUninitialize':
				this.returnStdcall(cpu, 1, 1);
				return;

			case 'DdeCreateStringHandleA':
			case 'DdeCreateStringHandleW':
				this.returnStdcall(cpu, 0x0002_dde1, 3);
				return;

			case 'DdeFreeStringHandle':
			case 'DdeKeepStringHandle':
			case 'DdeCmpStringHandles':
				this.returnStdcall(cpu, fn === 'DdeCmpStringHandles' ? 0 : 1, 2);
				return;

			case 'DdeNameService':
			case 'DdeConnect':
				this.returnStdcall(cpu, 1, 4);
				return;

			case 'DdePostAdvise':
				this.returnStdcall(cpu, 1, 3);
				return;

			case 'DdeDisconnect':
				this.returnStdcall(cpu, 1, 1);
				return;

			case 'DdeGetLastError':
				this.returnStdcall(cpu, 0, 1);
				return;

			case 'DdeQueryStringA':
			case 'DdeQueryStringW': {
				const psz = this.readArg(cpu, 2);
				const cchMax = this.readArg(cpu, 3) | 0;
				if (psz !== 0 && cchMax > 0) {
					this.writeStr(psz, '', fn === 'DdeQueryStringW', cchMax);
				}
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'DdeClientTransaction':
				this.returnStdcall(cpu, 0x0003_dde1, 8);
				return;
			case 'RegisterClassA':
			case 'RegisterClassW': {
				const isWide = fn === 'RegisterClassW';
				const isX64 = this.isX64Cpu(cpu);
				const lpWndClass = this.readArg(cpu, 0);
				const style = this.mem.readU32(lpWndClass + 0);
				const wndProc = isX64 ? this.readPtr(cpu, lpWndClass + 8) : this.mem.readU32(lpWndClass + 4);
				const cbClsExtra = this.mem.readI32(lpWndClass + (isX64 ? 16 : 8));
				const cbWndExtra = this.mem.readI32(lpWndClass + (isX64 ? 20 : 12));
				const hIcon = isX64 ? this.readPtr(cpu, lpWndClass + 32) : this.mem.readU32(lpWndClass + 20);
				const hCursor = isX64 ? this.readPtr(cpu, lpWndClass + 40) : this.mem.readU32(lpWndClass + 24);
				const hBrush = isX64 ? this.readPtr(cpu, lpWndClass + 48) : this.mem.readU32(lpWndClass + 28);
				const lpszMenuName = isX64 ? this.readPtr(cpu, lpWndClass + 56) : this.mem.readU32(lpWndClass + 32);
				const lpszClassName = isX64 ? this.readPtr(cpu, lpWndClass + 64) : this.mem.readU32(lpWndClass + 36);
				const className = this.readStr(lpszClassName, isWide);
				const key = className.toLowerCase();
				this.windowClasses.set(key, {
					className,
					wndProc,
					style,
					hBrush,
					hIcon,
					hCursor,
					menuName: lpszMenuName ? this.readResIdOrName(lpszMenuName, isWide) : 0,
					cbClsExtra,
					cbWndExtra,
					isStandardControl: STANDARD_WIN32_CONTROL_CLASSES.has(key),
					ansi: !isWide,
				});
				let atom = this.classNameToAtom.get(key);
				if (atom === undefined) {
					atom = this.nextClassAtom++;
					this.classNameToAtom.set(key, atom);
					this.classAtoms.set(atom, key);
				}
				this.returnStdcall(cpu, atom, 1);
				return;
			}

			case 'RegisterClassExA':
			case 'RegisterClassExW': {
				const isWide = fn === 'RegisterClassExW';
				const isX64 = this.isX64Cpu(cpu);
				const lpWndClassEx = this.readArg(cpu, 0);
				const style = this.mem.readU32(lpWndClassEx + 4);
				const wndProc = isX64 ? this.readPtr(cpu, lpWndClassEx + 8) : this.mem.readU32(lpWndClassEx + 8);
				const cbClsExtra = this.mem.readI32(lpWndClassEx + (isX64 ? 16 : 12));
				const cbWndExtra = this.mem.readI32(lpWndClassEx + (isX64 ? 20 : 16));
				const hIcon = isX64 ? this.readPtr(cpu, lpWndClassEx + 32) : this.mem.readU32(lpWndClassEx + 24);
				const hCursor = isX64 ? this.readPtr(cpu, lpWndClassEx + 40) : this.mem.readU32(lpWndClassEx + 28);
				const hBrush = isX64 ? this.readPtr(cpu, lpWndClassEx + 48) : this.mem.readU32(lpWndClassEx + 32);
				const lpszMenuName = isX64 ? this.readPtr(cpu, lpWndClassEx + 56) : this.mem.readU32(lpWndClassEx + 36);
				const lpszClassName = isX64 ? this.readPtr(cpu, lpWndClassEx + 64) : this.mem.readU32(lpWndClassEx + 40);
				const className = this.readStr(lpszClassName, isWide);
				const key = className.toLowerCase();
				this.windowClasses.set(key, {
					className,
					wndProc,
					style,
					hBrush,
					hIcon,
					hCursor,
					menuName: lpszMenuName ? this.readResIdOrName(lpszMenuName, isWide) : 0,
					cbClsExtra,
					cbWndExtra,
					isStandardControl: STANDARD_WIN32_CONTROL_CLASSES.has(key),
					ansi: !isWide,
				});
				let atom = this.classNameToAtom.get(key);
				if (atom === undefined) {
					atom = this.nextClassAtom++;
					this.classNameToAtom.set(key, atom);
					this.classAtoms.set(atom, key);
				}
				this.returnStdcall(cpu, atom, 1);
				return;
			}

			case 'UnregisterClassA':
			case 'UnregisterClassW': {
				const lpClass = this.readArg(cpu, 0) >>> 0;
				const name =
					lpClass !== 0 && lpClass <= 0xffff
						? (this.classAtoms.get(lpClass) ?? '')
						: this.readStr(lpClass, fn === 'UnregisterClassW').toLowerCase();
				if (name) {
					this.windowClasses.delete(name);
					const atom = this.classNameToAtom.get(name);
					if (atom !== undefined) {
						this.classAtoms.delete(atom);
						this.classNameToAtom.delete(name);
					}
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'CreateWindowExA':
			case 'CreateWindowExW':
			case 'CreateWindowInBand':
			case 'CreateWindowInBandEx': {
				const isWide = fn !== 'CreateWindowExA';
				const cwArgCount = fn === 'CreateWindowInBandEx' ? 14 : fn === 'CreateWindowInBand' ? 13 : 12;
				const exStyle = this.readArg(cpu, 0);
				const lpClassName = this.readArg(cpu, 1) >>> 0;
				const lpWindowName = this.readArg(cpu, 2);
				const rawStyle = this.readArg(cpu, 3);
				// an overlapped window (neither WS_POPUP nor WS_CHILD) always gets a caption and a
				// border; Atomic FTP Server passes WS_VISIBLE | WS_SYSMENU alone
				const style = (rawStyle & (WS_POPUP | WS_CHILD)) === 0 ? (rawStyle | WS_CAPTION) >>> 0 : rawStyle;
				const rawX = this.readArg(cpu, 4) | 0;
				const rawY = this.readArg(cpu, 5) | 0;
				const rawW = this.readArg(cpu, 6) | 0;
				const rawH = this.readArg(cpu, 7) | 0;
				const hWndParent = this.readArg(cpu, 8);
				const hMenuOrId = this.readArg(cpu, 9);

				const className =
					lpClassName === 0
						? 'Window'
						: lpClassName <= 0xffff
							? (this.classAtoms.get(lpClassName) ?? 'Window')
							: this.readStr(lpClassName, isWide);
				const text = lpWindowName !== 0 ? this.readStr(lpWindowName, isWide) : '';
				const cls = this.windowClasses.get(className.toLowerCase());

				const CW_USEDEFAULT = -2147483648;
				const isChild = (style & WS_CHILD) !== 0;
				// for a top-level window, x = CW_USEDEFAULT makes y the show command rather than a
				// coordinate, and cx = CW_USEDEFAULT has the system pick cy as well: Notepad on
				// Windows 9x and NT 4 passes y = 0 and cy = 0 with both
				const x = rawX === CW_USEDEFAULT ? 64 : rawX;
				const y = rawY === CW_USEDEFAULT || (rawX === CW_USEDEFAULT && !isChild) ? 64 : rawY;
				const defaultCy = rawW === CW_USEDEFAULT && !isChild;
				const hasExplicitSize =
					rawW !== CW_USEDEFAULT && rawW >= 0 && rawW <= 4096 && rawH !== CW_USEDEFAULT && rawH >= 0 && rawH <= 4096;
				const hMenu = isChild
					? 0
					: (hMenuOrId !== 0
						? hMenuOrId
						: (cls && cls.menuName !== 0 ? this.loadMenuFromResource(this.mainModuleBase, cls.menuName) : 0));

				const defaultW = !isChild && hWndParent === 0 ? 540 : 0;
				const defaultH = !isChild && hWndParent === 0 ? 380 : 0;
				const askedW = rawW === CW_USEDEFAULT || rawW < 0 || rawW > 4096 ? defaultW : rawW;
				const askedH = defaultCy || rawH === CW_USEDEFAULT || rawH < 0 || rawH > 4096 ? defaultH : rawH;
				// overlapped and sizable top-level windows are held to the minimum tracking size
				// (SM_CXMINTRACK by SM_CYMINTRACK), so a requested height of 0 still leaves the caption
				const minTrack = !isChild && hWndParent === 0 && ((style & WS_POPUP) === 0 || (style & WS_THICKFRAME) !== 0);
				const trackNcm = WIN32_NC_METRICS[this.compatProfile];
				const outerW = minTrack ? Math.max(askedW, 112) : askedW;
				const outerH = minTrack ? Math.max(askedH, trackNcm.captionHeight + 1 + 2 * (trackNcm.borderWidth + trackNcm.dlgFrame)) : askedH;
				const nc = this.computeNonClientInsets(style, hMenu !== 0, isChild || hWndParent !== 0);
				const ncW = nc.left + nc.right;
				const ncH = nc.top + nc.bottom;
				const width =
					outerW === 0
						? 0
						: Math.max(1, hasExplicitSize && !isChild && hWndParent === 0 && outerW > ncW ? outerW - ncW : outerW);
				const height =
					outerH === 0
						? 0
						: Math.max(1, hasExplicitSize && !isChild && hWndParent === 0 && outerH > ncH ? outerH - ncH : outerH);

				const hwnd = this.nextHwnd;
				this.nextHwnd += 4;

				let bgColor = isChild ? this.gdi.getSysColor(15) : 0x00ff_ffff;
				if (cls && cls.hBrush) {
					const brushObj = this.gdi.getObject(this.resolveClassBackgroundBrush(cls.hBrush));
					if (brushObj && brushObj.kind === 'brush' && brushObj.colorRef >= 0) {
						bgColor = brushObj.colorRef;
					}
				}
				const surface = createSurface(Math.max(1, width), Math.max(1, height), bgColor);

				const win: GuestWindow = {
					hwnd,
					parentHwnd: hWndParent,
					className: cls?.className ?? className,
					isStandardControl: cls?.isStandardControl ?? STANDARD_WIN32_CONTROL_CLASSES.has(className.toLowerCase()),
					text,
					x,
					y,
					width,
					height,
					style,
					exStyle,
					controlId: isChild ? hMenuOrId : 0,
					visible: (style & WS_VISIBLE) !== 0,
					enabled: (style & WS_DISABLED) === 0,
					wndProc: cls?.wndProc ?? 0,
					// an A-registered class, or a dual-mode system control made by CreateWindowExA
					ansiProc: cls?.ansi ?? (!isWide && ANSI_CREATOR_CLASSES.has(className.toLowerCase())),
					hMenu,
					framebuffer: surface.rgba,
					surface,
					dirty: true,
					needsPaint: true,
					hasExplicitSize,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
				};

				this.windows.set(hwnd, win);
				if (!isChild) {
					this.activeHwnd = hwnd;
					this.focusHwnd = hwnd;
				}
				if (this.cbtHooks.length > 0 || (win.wndProc !== 0 && this.callbacks.onInvokeWndProc)) {
					// Allocate CREATESTRUCT (80 bytes on x64, 48 bytes on x86) on guest heap for WH_CBT and WM_CREATE
					const isX64 = this.isX64Cpu(cpu);
					const lpParam = this.readArg(cpu, 11);
					const csAddr = this.mem.heapAlloc(isX64 ? 80 : 48, true);
					if (isX64) {
						this.mem.writeU64(csAddr + 0, BigInt(lpParam >>> 0));
						this.mem.writeU64(csAddr + 8, BigInt(this.mainModuleBase >>> 0));
						this.mem.writeU64(csAddr + 16, BigInt(hMenuOrId >>> 0));
						this.mem.writeU64(csAddr + 24, BigInt(hWndParent >>> 0));
						this.mem.writeU32(csAddr + 32, outerH >>> 0);
						this.mem.writeU32(csAddr + 36, outerW >>> 0);
						this.mem.writeU32(csAddr + 40, y >>> 0);
						this.mem.writeU32(csAddr + 44, x >>> 0);
						this.mem.writeU32(csAddr + 48, style >>> 0);
						this.mem.writeU64(csAddr + 56, BigInt(lpWindowName >>> 0));
						this.mem.writeU64(csAddr + 64, BigInt(lpClassName >>> 0));
						this.mem.writeU32(csAddr + 72, exStyle >>> 0);
					} else {
						this.mem.writeU32(csAddr + 0, lpParam >>> 0);
						this.mem.writeU32(csAddr + 4, this.mainModuleBase >>> 0);
						this.mem.writeU32(csAddr + 8, hMenuOrId >>> 0);
						this.mem.writeU32(csAddr + 12, hWndParent >>> 0);
						this.mem.writeU32(csAddr + 16, outerH >>> 0);
						this.mem.writeU32(csAddr + 20, outerW >>> 0);
						this.mem.writeU32(csAddr + 24, y >>> 0);
						this.mem.writeU32(csAddr + 28, x >>> 0);
						this.mem.writeU32(csAddr + 32, style >>> 0);
						this.mem.writeU32(csAddr + 36, lpWindowName >>> 0);
						this.mem.writeU32(csAddr + 40, lpClassName >>> 0);
						this.mem.writeU32(csAddr + 44, exStyle >>> 0);
					}
					if (this.cbtHooks.length > 0) {
						const cbtAddr = this.mem.heapAlloc(isX64 ? 16 : 8, true);
						this.writePtr(cpu, cbtAddr + 0, csAddr);
						this.writePtr(cpu, cbtAddr + (isX64 ? 8 : 4), 0);
						const hook = this.cbtHooks[this.cbtHooks.length - 1];
						await cpu.callGuestStdcallAsync(
							hook.proc,
							[3 /* HCBT_CREATEWND */, hwnd, cbtAddr],
							async (addr) => {
								await this.dispatch(cpu, addr);
							},
							200_000,
						);
						this.mem.heapFree(cbtAddr);
					}
					let createRes = 0;
					if (win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						const ncRes = await this.callbacks.onInvokeWndProc(
							win.wndProc,
							hwnd,
							0x0081 /* WM_NCCREATE */,
							0,
							csAddr,
						);
						if (ncRes === 0) {
							createRes = -1;
						} else {
							createRes = await this.callbacks.onInvokeWndProc(
								win.wndProc,
								hwnd,
								WM_CREATE,
								0,
								csAddr,
							);
						}
					}
					this.mem.heapFree(csAddr);
					if ((createRes | 0) === -1) {
						const toDelete = new Set<number>([hwnd]);
						let grew = true;
						while (grew) {
							grew = false;
							for (const [childHwnd, childWin] of this.windows) {
								if (!toDelete.has(childHwnd) && toDelete.has(childWin.parentHwnd)) {
									toDelete.add(childHwnd);
									grew = true;
								}
							}
						}
						for (const id of toDelete) {
							this.windows.delete(id);
							this.windowProps.delete(id);
						}
						this.returnStdcall(cpu, 0, cwArgCount);
						return;
					}
				}
				this.mem.setLastError(0);
				this.emitWindowTree();
				if (!isChild && win.visible) await this.sendTopLevelActivation(hwnd);
				this.returnStdcall(cpu, hwnd, cwArgCount);
				return;
			}

			case 'DestroyWindow': {
				const hwnd = this.readArg(cpu, 0);
				const existed = this.destroyWindowTree(hwnd);
				this.returnStdcall(cpu, existed ? 1 : 0, 1);
				return;
			}

			case 'ShowWindow': {
				const hwnd = this.readArg(cpu, 0);
				const nCmdShow = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					const wasVisible = win.visible;
					win.visible = nCmdShow !== 0;
					if (win.visible) win.style |= WS_VISIBLE;
					else win.style &= ~WS_VISIBLE;
					if (nCmdShow === 6 || nCmdShow === 2) win.style |= WS_MINIMIZE;
					else win.style &= ~WS_MINIMIZE;
					if (nCmdShow === 3) win.style |= WS_MAXIMIZE;
					else win.style &= ~WS_MAXIMIZE;
					if (win.visible !== wasVisible && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, 0x0018 /* WM_SHOWWINDOW */, win.visible ? 1 : 0, 0);
					}
					if (win.visible && !wasVisible) {
						win.needsPaint = true;
						win.dirty = true;
						for (const ch of this.windows.values()) {
							if (ch.parentHwnd === hwnd && this.isOwnerDrawControl(ch)) {
								ch.needsPaint = true;
							}
						}
						if (win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
							const lParam = ((win.height & 0xffff) << 16) | (win.width & 0xffff);
							await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, WM_SIZE, 0, lParam >>> 0);
						}
					}
					this.emitWindowTree();
					// SW_SHOWNORMAL, SW_SHOWMINIMIZED, SW_SHOWMAXIMIZED, SW_SHOW, SW_RESTORE and
					// SW_SHOWDEFAULT activate; SW_SHOWNOACTIVATE, SW_MINIMIZE, SW_SHOWMINNOACTIVE
					// and SW_SHOWNA do not
					if (win.visible && [1, 2, 3, 5, 9, 10].includes(nCmdShow)) await this.sendTopLevelActivation(hwnd);
					this.returnStdcall(cpu, wasVisible ? 1 : 0, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'UpdateWindow': {
				const hwnd = this.readArg(cpu, 0);
				const win = this.windows.get(hwnd);
				if (win) {
					if (this.isOwnerDrawControl(win) && this.isWindowChainVisible(win)) {
						await this.paintOwnerDrawControl(win);
					} else {
						if (win.visible && win.needsPaint && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
							win.needsPaint = false;
							await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, WM_PAINT, 0, 0);
						}
						this.emitFramebuffer(win);
					}
				}
				this.returnStdcall(cpu, win ? 1 : 0, 1);
				return;
			}

			case 'IsWindow': {
				this.returnStdcall(cpu, this.windows.has(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'IsWindowVisible': {
				let cur = this.windows.get(this.readArg(cpu, 0));
				let vis = Boolean(cur?.visible);
				let guard = 0;
				while (vis && cur && cur.parentHwnd !== 0 && guard++ < 32) {
					cur = this.windows.get(cur.parentHwnd);
					if (!cur || !cur.visible) {
						vis = false;
						break;
					}
				}
				this.returnStdcall(cpu, vis ? 1 : 0, 1);
				return;
			}

			case 'IsWindowEnabled': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win?.enabled ? 1 : 0, 1);
				return;
			}

			case 'IsIconic': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win && (win.style & WS_MINIMIZE) !== 0 ? 1 : 0, 1);
				return;
			}

			case 'IsZoomed': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win && (win.style & WS_MAXIMIZE) !== 0 ? 1 : 0, 1);
				return;
			}

			case 'SetWindowTextA':
			case 'SetWindowTextW': {
				const hwnd = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					win.text = this.readStr(lpText, fn === 'SetWindowTextW', 0x10_0000);
					win.editModified = false;
					win.selStart = 0;
					win.selEnd = 0;
					win.editTextVersion = (win.editTextVersion ?? 0) + 1;
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'GetWindowTextA':
			case 'GetWindowTextW': {
				const hwnd = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				const maxCount = this.readArg(cpu, 2);
				const win = this.windows.get(hwnd);
				if (win && lpBuf !== 0 && maxCount > 0) {
					const written = this.writeStr(lpBuf, win.text, fn === 'GetWindowTextW', maxCount);
					this.returnStdcall(cpu, written, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'GetWindowTextLengthA':
			case 'GetWindowTextLengthW': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.text.length : 0, 1);
				return;
			}

			case 'EnableWindow': {
				const hwnd = this.readArg(cpu, 0);
				const bEnable = this.readArg(cpu, 1) !== 0;
				const win = this.windows.get(hwnd);
				if (win) {
					const wasDisabled = !win.enabled;
					win.enabled = bEnable;
					if (bEnable) win.style &= ~0x0800_0000;
					else win.style |= 0x0800_0000;
					this.emitWindowTree();
					this.returnStdcall(cpu, wasDisabled ? 1 : 0, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'SetFocus': {
				const prev = this.focusHwnd;
				this.focusHwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'GetFocus': {
				this.returnStdcall(cpu, this.focusHwnd, 0);
				return;
			}

			case 'GetActiveWindow':
			case 'GetForegroundWindow': {
				this.returnStdcall(cpu, this.activeHwnd, 0);
				return;
			}

			case 'SetActiveWindow': {
				const prev = this.activeHwnd;
				this.activeHwnd = this.readArg(cpu, 0);
				if (this.windows.get(this.activeHwnd)?.visible) await this.sendTopLevelActivation(this.activeHwnd);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'SetForegroundWindow':
			case 'BringWindowToTop': {
				this.activeHwnd = this.readArg(cpu, 0);
				if (this.windows.get(this.activeHwnd)?.visible) await this.sendTopLevelActivation(this.activeHwnd);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetParent': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.parentHwnd : 0, 1);
				return;
			}

			case 'GetDesktopWindow': {
				this.returnStdcall(cpu, 0x0001_0000, 0);
				return;
			}

			case 'SetWindowLongA':
			case 'SetWindowLongW': {
				const hwnd = this.readArg(cpu, 0);
				const nIndex = this.readArg(cpu, 1) | 0;
				const dwNewLong = this.readArg(cpu, 2);
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				let prev = 0;
				if (nIndex === -4) { // GWL_WNDPROC
					prev =
						win.wndProc !== 0
							? win.wndProc
							: this.imports.register(
									'user32.dll',
									fn.endsWith('W') ? 'DefWindowProcW' : 'DefWindowProcA',
								).thunkAddr;
					win.wndProc = dwNewLong;
					win.ansiProc = !fn.endsWith('W');
				} else if (nIndex === -16) { // GWL_STYLE
					prev = win.style;
					win.style = dwNewLong;
					win.visible = (dwNewLong & WS_VISIBLE) !== 0;
					win.enabled = (dwNewLong & 0x0800_0000) === 0;
					if (prev !== dwNewLong) this.emitWindowTree();
				} else if (nIndex === -20) { // GWL_EXSTYLE
					prev = win.exStyle;
					win.exStyle = dwNewLong;
					if (prev !== dwNewLong) this.windowTreeVersion++;
				} else if (nIndex === -21) { // GWL_USERDATA
					prev = win.userData;
					win.userData = dwNewLong;
				} else if (nIndex === -12) { // GWL_ID
					prev = win.controlId;
					win.controlId = dwNewLong;
					if (prev !== dwNewLong) this.windowTreeVersion++;
				} else {
					prev = win.extraBytes.get(nIndex) ?? 0;
					win.extraBytes.set(nIndex, dwNewLong);
				}
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'GetWindowLongA':
			case 'GetWindowLongW': {
				const hwnd = this.readArg(cpu, 0);
				const nIndex = this.readArg(cpu, 1) | 0;
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				let val = 0;
				if (nIndex === -4) {
					val =
						win.wndProc !== 0
							? win.wndProc
							: this.imports.register(
									'user32.dll',
									fn.endsWith('W') ? 'DefWindowProcW' : 'DefWindowProcA',
								).thunkAddr;
				} else if (nIndex === -16) val = win.style;
				else if (nIndex === -20) val = win.exStyle;
				else if (nIndex === -21) val = win.userData;
				else if (nIndex === -12) val = win.controlId;
				// GWL_HINSTANCE and GWL_HWNDPARENT; GetWindowWord(GWW_HINSTANCE) of Windows 3.x era
				// code (NT 3.1 sndrec32, sndvol32) lands here through the alias in startupApis.ts
				else if (nIndex === -6) val = this.mainModuleBase;
				else if (nIndex === -8) val = win.parentHwnd;
				else val = win.extraBytes.get(nIndex) ?? 0;
				this.returnStdcall(cpu, val, 2);
				return;
			}

			case 'GetClassLongA':
			case 'GetClassLongW': {
				const hwnd = this.readArg(cpu, 0);
				const nIndex = this.readArg(cpu, 1) | 0;
				const win = this.windows.get(hwnd);
				const cls = win ? this.windowClasses.get(win.className.toLowerCase()) : undefined;
				let val = 0;
				if (cls) {
					if (nIndex === -10) val = cls.hBrush; // GCL_HBRBACKGROUND
					else if (nIndex === -12) val = cls.hCursor; // GCL_HCURSOR
					else if (nIndex === -14) val = cls.hIcon; // GCL_HICON
					else if (nIndex === -26) val = cls.style; // GCL_STYLE
					else if (nIndex === -24) val = cls.wndProc; // GCL_WNDPROC
					else if (nIndex === -20) val = cls.cbClsExtra; // GCL_CBCLSEXTRA
					else if (nIndex === -18) val = cls.cbWndExtra; // GCL_CBWNDEXTRA
					else if (nIndex === -16) val = this.mainModuleBase; // GCL_HMODULE
					else if (nIndex === -8) val = typeof cls.menuName === 'number' ? cls.menuName : 0; // GCL_MENUNAME
					// GCW_ATOM: the Windows 7 calculator and explorer read it through GetClassWord
					else if (nIndex === -32) val = this.classNameToAtom.get(cls.className.toLowerCase()) ?? 0;
				}
				this.returnStdcall(cpu, val, 2);
				return;
			}

			case 'SetClassLongA':
			case 'SetClassLongW': {
				const hwnd = this.readArg(cpu, 0);
				const nIndex = this.readArg(cpu, 1) | 0;
				const dwNewLong = this.readArg(cpu, 2) >>> 0;
				const win = this.windows.get(hwnd);
				const cls = win ? this.windowClasses.get(win.className.toLowerCase()) : undefined;
				let prev = 0;
				if (cls) {
					if (nIndex === -10) { // GCL_HBRBACKGROUND
						prev = cls.hBrush;
						cls.hBrush = dwNewLong;
					} else if (nIndex === -12) { // GCL_HCURSOR
						prev = cls.hCursor;
						cls.hCursor = dwNewLong;
					} else if (nIndex === -14) { // GCL_HICON
						prev = cls.hIcon;
						cls.hIcon = dwNewLong;
					} else if (nIndex === -26) { // GCL_STYLE
						prev = cls.style;
						cls.style = dwNewLong;
					}
				}
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			// Menus
			case 'CreateMenu':
			case 'CreatePopupMenu': {
				const hmenu = this.nextMenu;
				this.nextMenu += 4;
				this.menus.set(hmenu, { hmenu, items: [] });
				this.returnStdcall(cpu, hmenu, 0);
				return;
			}

			case 'DestroyMenu': {
				const ok = this.menus.delete(this.readArg(cpu, 0));
				if (ok) this.windowTreeVersion++;
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'LoadMenuA':
			case 'LoadMenuW': {
				const hInst = this.readArg(cpu, 0);
				const lpMenuName = this.readArg(cpu, 1);
				const nameOrId = this.readResIdOrName(lpMenuName, fn === 'LoadMenuW');
				const hmenu = this.loadMenuFromResource(hInst, nameOrId);
				this.returnStdcall(cpu, hmenu, 2);
				return;
			}

			case 'AppendMenuA':
			case 'AppendMenuW': {
				const hmenu = this.readArg(cpu, 0);
				const uFlags = this.readArg(cpu, 1);
				const uIdNewItem = this.readArg(cpu, 2);
				const lpNewItem = this.readArg(cpu, 3);
				const menu = this.menus.get(hmenu);
				if (menu) {
					menu.items.push({
						id: uIdNewItem,
						text: lpNewItem !== 0 ? this.readStr(lpNewItem, fn === 'AppendMenuW') : '',
						flags: uFlags,
						subMenu: (uFlags & 0x0010) !== 0 ? uIdNewItem : undefined, // MF_POPUP
					});
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'InsertMenuA':
			case 'InsertMenuW':
			case 'ModifyMenuA':
			case 'ModifyMenuW': {
				const hmenu = this.readArg(cpu, 0);
				const uPosition = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const uIdNewItem = this.readArg(cpu, 3);
				const lpNewItem = this.readArg(cpu, 4);
				const menu = this.menus.get(hmenu);
				if (menu) {
					const text = lpNewItem !== 0 ? this.readStr(lpNewItem, fn.endsWith('W')) : '';
					const byPos = (uFlags & 0x0400) !== 0;
					const subMenu = (uFlags & 0x0010) !== 0 ? uIdNewItem : undefined;
					if (fn.startsWith('Modify')) {
						const item = this.findMenuItem(hmenu, uPosition, byPos);
						if (item) {
							item.id = uIdNewItem;
							item.text = text;
							item.flags = uFlags;
							if (subMenu !== undefined) item.subMenu = subMenu;
						}
					} else {
						const idx = byPos
							? Math.min(uPosition, menu.items.length)
							: Math.max(0, menu.items.findIndex((it) => it.id === uPosition));
						menu.items.splice(idx, 0, { id: uIdNewItem, text, flags: uFlags, subMenu });
					}
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 5);
				} else {
					this.returnStdcall(cpu, 0, 5);
				}
				return;
			}

			case 'DeleteMenu':
			case 'RemoveMenu': {
				const hmenu = this.readArg(cpu, 0);
				const uPosition = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const byPos = (uFlags & 0x0400) !== 0;
				const removeFromMenu = (hm: number, depth = 0): boolean => {
					if (!hm || depth > 8) return false;
					const m = this.menus.get(hm);
					if (!m) return false;
					if (byPos) {
						if (uPosition >= 0 && uPosition < m.items.length) {
							m.items.splice(uPosition, 1);
							return true;
						}
						return false;
					}
					const idx = m.items.findIndex((it) => it.id === uPosition);
					if (idx >= 0) {
						m.items.splice(idx, 1);
						return true;
					}
					for (const it of m.items) {
						if (it.subMenu && removeFromMenu(it.subMenu, depth + 1)) {
							return true;
						}
					}
					return false;
				};
				if (removeFromMenu(hmenu)) {
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'SetMenu': {
				const hwnd = this.readArg(cpu, 0);
				const hmenu = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					win.hMenu = hmenu;
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'GetMenu': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.hMenu : 0, 1);
				return;
			}

			case 'GetSubMenu': {
				const hmenu = this.readArg(cpu, 0);
				const nPos = this.readArg(cpu, 1);
				const menu = this.menus.get(hmenu);
				const item = menu?.items[nPos];
				if (item && item.subMenu) {
					this.returnStdcall(cpu, item.subMenu, 2);
					return;
				}
				// Create a sub-menu placeholder so apps can manipulate menu items safely
				const sub = this.nextMenu;
				this.nextMenu += 4;
				this.menus.set(sub, { hmenu: sub, items: [] });
				this.returnStdcall(cpu, sub, 2);
				return;
			}

			case 'CheckMenuItem': {
				const hmenu = this.readArg(cpu, 0);
				const uId = this.readArg(cpu, 1);
				const uCheck = this.readArg(cpu, 2);
				const item = this.findMenuItem(hmenu, uId, (uCheck & 0x0400) !== 0);
				let prev = 0;
				if (item) {
					prev = item.flags & 0x0008; // MF_CHECKED
					if (uCheck & 0x0008) item.flags |= 0x0008;
					else item.flags &= ~0x0008;
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'CheckMenuRadioItem': {
				const hmenu = this.readArg(cpu, 0);
				const first = this.readArg(cpu, 1);
				const last = this.readArg(cpu, 2);
				const check = this.readArg(cpu, 3);
				const uFlags = this.readArg(cpu, 4);
				const byPos = (uFlags & 0x0400) !== 0;
				const applyRadio = (hm: number, depth = 0): void => {
					if (!hm || depth > 8) return;
					const m = this.menus.get(hm);
					if (!m) return;
					for (let i = 0; i < m.items.length; i++) {
						const item = m.items[i];
						const key = byPos ? i : item.id;
						if (key >= first && key <= last) {
							if (key === check) item.flags |= 0x0008;
							else item.flags &= ~0x0008;
						}
						if (!byPos && item.subMenu) {
							applyRadio(item.subMenu, depth + 1);
						}
					}
				};
				applyRadio(hmenu);
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'EnableMenuItem': {
				const hmenu = this.readArg(cpu, 0);
				const uId = this.readArg(cpu, 1);
				const uEnable = this.readArg(cpu, 2);
				const item = this.findMenuItem(hmenu, uId, (uEnable & 0x0400) !== 0);
				let prev = 0;
				if (item) {
					prev = item.flags & 0x0003; // MF_GRAYED | MF_DISABLED
					item.flags = (item.flags & ~0x0003) | (uEnable & 0x0003);
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'GetMenuState': {
				const hmenu = this.readArg(cpu, 0);
				const uId = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const item = this.findMenuItem(hmenu, uId, (uFlags & 0x0400) !== 0);
				this.returnStdcall(cpu, item ? item.flags : 0xffff_ffff, 3);
				return;
			}

			case 'GetMenuItemCount': {
				const menu = this.menus.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, menu ? menu.items.length : 0xffff_ffff, 1);
				return;
			}

			case 'DrawMenuBar': {
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'TrackPopupMenu': {
				// (hMenu, uFlags, x, y, nReserved, hWnd, prcRect)
				const hMenu = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 2) | 0;
				const y = this.readArg(cpu, 3) | 0;
				const hWnd = this.readArg(cpu, 5);
				const ownerHwnd = hWnd || this.activeHwnd;
				const ownerWin = this.windows.get(ownerHwnd);
				if (ownerWin && ownerWin.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(ownerWin.wndProc, ownerWin.hwnd, 0x0117 /* WM_INITMENUPOPUP */, hMenu >>> 0, 0);
				}
				const snap = this.snapshotMenu(hMenu);
				if (snap && snap.items.length > 0) {
					this.activeContextMenu = {
						id: this.nextContextMenuId++,
						hwnd: ownerHwnd,
						screenX: x,
						screenY: y,
						menu: snap,
					};
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			case 'TrackPopupMenuEx': {
				// (hMenu, uFlags, x, y, hWnd, lptpm)
				const hMenu = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 2) | 0;
				const y = this.readArg(cpu, 3) | 0;
				const hWnd = this.readArg(cpu, 4);
				const ownerHwnd = hWnd || this.activeHwnd;
				const ownerWin = this.windows.get(ownerHwnd);
				if (ownerWin && ownerWin.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(ownerWin.wndProc, ownerWin.hwnd, 0x0117 /* WM_INITMENUPOPUP */, hMenu >>> 0, 0);
				}
				const snap = this.snapshotMenu(hMenu);
				if (snap && snap.items.length > 0) {
					this.activeContextMenu = {
						id: this.nextContextMenuId++,
						hwnd: ownerHwnd,
						screenX: x,
						screenY: y,
						menu: snap,
					};
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			// Message loop & dispatch
			case 'DefWindowProcA':
			case 'DefWindowProcW': {
				const isWide = fn === 'DefWindowProcW';
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const win = this.windows.get(hwnd);
				let ret: number | null = null;
				if (win) {
					ret = await this.handleStandardControlMessage(win, msg, wParam, lParam, isWide);
				}
				if (ret === null) {
					ret = this.defaultWindowProc(hwnd, msg, wParam, lParam, isWide);
				}
				this.returnStdcall(cpu, ret, 4);
				return;
			}

			case 'DefFrameProcA':
			case 'DefFrameProcW': {
				const hwnd = this.readArg(cpu, 0);
				// arg 1 is hWndMDIClient
				const msg = this.readArg(cpu, 2);
				const wParam = this.readArg(cpu, 3);
				const lParam = this.readArg(cpu, 4);
				const ret = this.defaultWindowProc(hwnd, msg, wParam, lParam, fn === 'DefFrameProcW');
				this.returnStdcall(cpu, ret, 5);
				return;
			}

			case 'DefMDIChildProcA':
			case 'DefMDIChildProcW': {
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const ret = this.defaultWindowProc(hwnd, msg, wParam, lParam, fn === 'DefMDIChildProcW');
				this.returnStdcall(cpu, ret, 4);
				return;
			}

			case 'TranslateMDISysAccel': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'CallWindowProcA':
			case 'CallWindowProcW': {
				const isWide = fn === 'CallWindowProcW';
				const prevProc = this.readArg(cpu, 0);
				const hwnd = this.readArg(cpu, 1);
				const msg = this.readArg(cpu, 2);
				const wParam = this.readArg(cpu, 3);
				const lParam = this.readArg(cpu, 4);
				let res = 0;
				if (prevProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(prevProc, hwnd, msg, wParam, lParam);
				} else {
					const win = this.windows.get(hwnd);
					let handled: number | null = null;
					if (win) {
						handled = await this.handleStandardControlMessage(win, msg, wParam, lParam, isWide);
					}
					res = handled !== null ? handled : this.defaultWindowProc(hwnd, msg, wParam, lParam, isWide);
				}
				this.returnStdcall(cpu, res, 5);
				return;
			}

			case 'SendMessageA':
			case 'SendMessageW': {
				const isWide = fn === 'SendMessageW';
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const win = this.windows.get(hwnd);
				let res = 0;
				if (win) {
					const handled = await this.handleStandardControlMessage(win, msg, wParam, lParam, isWide);
					if (handled !== null) {
						res = handled;
					} else if (win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						res = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, msg, wParam, lParam);
					}
				}
				this.returnStdcall(cpu, res, 4);
				return;
			}

			case 'PostMessageA':
			case 'PostMessageW': {
				const hwnd = this.readArg(cpu, 0);
				const message = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				this.messageQueue.push({
					hwnd,
					message,
					wParam,
					lParam,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				});
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'PostQuitMessage': {
				const code = this.readArg(cpu, 0) | 0;
				this.quitPosted = true;
				this.exitCode = code;
				this.messageQueue.push({
					hwnd: 0,
					message: WM_QUIT,
					wParam: code >>> 0,
					lParam: 0,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: 0,
					ptY: 0,
				});
				this.notifyProcessExit(code, 'post-quit');
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetMessageA':
			case 'GetMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				this.pumpExpiredTimers();
				if (this.messageQueue.length === 0) {
					await this.queryPendingControlColors();
					for (const w of this.windows.values()) {
						if (w.visible && w.needsPaint && w.wndProc !== 0) {
							w.needsPaint = false;
							const paintMsg = {
								hwnd: w.hwnd,
								message: WM_PAINT,
								wParam: 0,
								lParam: 0,
								time: (Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) >>> 0,
								ptX: this.cursorX,
								ptY: this.cursorY,
							};
							this.writeMsgStruct(lpMsg, paintMsg, this.isX64Cpu(cpu));
							this.returnStdcall(cpu, 1, 4);
							return;
						}
					}
				}
				if (this.messageQueue.length === 0 && this.interactiveMode && this.callbackDepth === 0) {
					const hasTopLevel = [...this.windows.values()].some((w) => w.parentHwnd === 0);
					if (hasTopLevel) {
						// Yield this frame and re-enter GetMessage on the next message/timer.
						this.waitingForMessage = true;
						return;
					}
				}
				const msg = this.messageQueue.shift() ?? {
					hwnd: 0,
					message: WM_QUIT,
					wParam: 0,
					lParam: 0,
					time: (Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				};
				this.writeMsgStruct(lpMsg, msg, this.isX64Cpu(cpu));
				this.returnStdcall(cpu, msg.message === WM_QUIT ? 0 : 1, 4);
				return;
			}

			case 'PeekMessageA':
			case 'PeekMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				const hWndFilter = this.readArg(cpu, 1) >>> 0;
				const wMsgFilterMin = this.readArg(cpu, 2) >>> 0;
				const wMsgFilterMax = this.readArg(cpu, 3) >>> 0;
				const wRemoveMsg = this.readArg(cpu, 4) >>> 0;
				this.pumpExpiredTimers();
				if (this.messageQueue.length === 0) {
					await this.queryPendingControlColors();
					const allowPaint =
						(wMsgFilterMin === 0 && wMsgFilterMax === 0) ||
						(WM_PAINT >= wMsgFilterMin && WM_PAINT <= wMsgFilterMax);
					if (allowPaint) {
						for (const w of this.windows.values()) {
							if (hWndFilter !== 0 && w.hwnd !== hWndFilter) continue;
							if (w.visible && w.needsPaint && w.wndProc !== 0) {
								if ((wRemoveMsg & 1) !== 0) {
									w.needsPaint = false;
								}
								const paintMsg = {
									hwnd: w.hwnd,
									message: WM_PAINT,
									wParam: 0,
									lParam: 0,
									time: (Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) >>> 0,
									ptX: this.cursorX,
									ptY: this.cursorY,
								};
								this.writeMsgStruct(lpMsg, paintMsg, this.isX64Cpu(cpu));
								this.returnStdcall(cpu, 1, 5);
								return;
							}
						}
					}
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const msg = (wRemoveMsg & 1) !== 0 ? this.messageQueue.shift()! : this.messageQueue[0];
				this.writeMsgStruct(lpMsg, msg, this.isX64Cpu(cpu));
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'TranslateMessage': {
				const lpMsg = this.readArg(cpu, 0);
				if (lpMsg !== 0) {
					const isX64 = this.isX64Cpu(cpu);
					const message = this.mem.readU32(lpMsg + (isX64 ? 8 : 4));
					if (message === WM_KEYDOWN) {
						const hwnd = this.readPtr(cpu, lpMsg + 0);
						const vk = isX64 ? this.readPtr(cpu, lpMsg + 16) : this.mem.readU32(lpMsg + 8);
						if ((vk >= 0x20 && vk <= 0x7e) || vk === 0x08 || vk === 0x0d || vk === 0x1b) {
							this.messageQueue.unshift({
								hwnd,
								message: WM_CHAR,
								wParam: vk,
								lParam: isX64 ? this.readPtr(cpu, lpMsg + 24) : this.mem.readU32(lpMsg + 12),
								time: (Date.now() - this.startTimeMs) >>> 0,
								ptX: this.cursorX,
								ptY: this.cursorY,
							});
							this.returnStdcall(cpu, 1, 1);
							return;
						}
					}
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'DispatchMessageA':
			case 'DispatchMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				const isX64 = this.isX64Cpu(cpu);
				const hwnd = this.readPtr(cpu, lpMsg + 0);
				const message = this.mem.readU32(lpMsg + (isX64 ? 8 : 4));
				const wParam = isX64 ? this.readPtr(cpu, lpMsg + 16) : this.mem.readU32(lpMsg + 8);
				const lParam = isX64 ? this.readPtr(cpu, lpMsg + 24) : this.mem.readU32(lpMsg + 12);
				const win = this.windows.get(hwnd);
				if (win && message === WM_PAINT && this.isOwnerDrawControl(win) && this.isWindowChainVisible(win)) {
					await this.paintOwnerDrawControl(win);
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				if (this.callbackDepth === 0 && !isX64) {
					// Tail-call WndProc/TimerProc directly onto the guest stack so modal
					// dialogs (DialogBoxParam) opened from WM_COMMAND run at callbackDepth === 0
					// and yield cleanly to the interactive frame loop.
					if (message === WM_TIMER && lParam !== 0) {
						const retAddr = this.mem.readU32(cpu.esp);
						cpu.esp = (cpu.esp + 8) >>> 0;
						cpu.push32((Date.now() - this.startTimeMs) >>> 0);
						cpu.push32(wParam);
						cpu.push32(message);
						cpu.push32(hwnd);
						cpu.push32(retAddr);
						cpu.eip = lParam >>> 0;
						return;
					}
					if (win && win.wndProc !== 0) {
						const retAddr = this.mem.readU32(cpu.esp);
						cpu.esp = (cpu.esp + 8) >>> 0;
						cpu.push32(lParam);
						cpu.push32(wParam);
						cpu.push32(message);
						cpu.push32(hwnd);
						cpu.push32(retAddr);
						cpu.eip = win.wndProc >>> 0;
						return;
					}
				}
				let res = 0;
				if (message === WM_TIMER && lParam !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(lParam, hwnd, message, wParam, (Date.now() - this.startTimeMs) >>> 0);
				} else if (win && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, message, wParam, lParam);
				} else if (win && win.wndProc === 0 && this.findReplaceDialogs.has(hwnd)) {
					await this.handleFindReplaceCommand(hwnd, message, wParam);
				} else if (
					win &&
					win.wndProc === 0 &&
					(win.className === '#32770' || win.className === 'ShellAboutDialog') &&
					(message === WM_CLOSE ||
						(message === WM_COMMAND && ((wParam & 0xffff) === 1 || (wParam & 0xffff) === 2)))
				) {
					this.destroyWindowTree(hwnd);
				} else if (win && win.wndProc === 0) {
					res = this.defaultWindowProc(hwnd, message, wParam, lParam, fn === 'DispatchMessageW');
				}
				this.returnStdcall(cpu, res, 1);
				return;
			}

			case 'WaitMessage': {
				this.pumpExpiredTimers();
				// a cooperative thread runs at callbackDepth 1: the 9x to 7 explorer tray and
				// desktop threads wait here, and returning at once spun them 2M instructions a tick
				if (
					this.messageQueue.length === 0 &&
					this.interactiveMode &&
					(this.callbackDepth === 0 || (this.inCooperativeThread && this.callbackDepth === 1))
				) {
					const hasPendingPaint = [...this.windows.values()].some((w) => w.visible && w.needsPaint && w.wndProc !== 0);
					if (!hasPendingPaint) {
						this.ensureShellDesktopAndTaskbar();
						this.waitingForMessage = true;
						return;
					}
				}
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			// Painting & DCs
			case 'BeginPaint': {
				const hwnd = this.readArg(cpu, 0);
				const lpPaint = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				win.needsPaint = false;
				const hdc = this.gdi.createWindowDc(hwnd, win.surface);
				let fErase = 1;
				if (win.needsErase !== false && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					win.needsErase = false;
					const erased = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, WM_ERASEBKGND, hdc, 0);
					fErase = erased !== 0 ? 0 : 1;
				}
				if (lpPaint !== 0) {
					if (this.isX64Cpu(cpu)) {
						this.mem.zero(lpPaint, 72);
						this.mem.writeU64(lpPaint + 0, BigInt(hdc >>> 0));
						this.mem.writeU32(lpPaint + 8, fErase);
						this.mem.writeU32(lpPaint + 12, 0);
						this.mem.writeU32(lpPaint + 16, 0);
						this.mem.writeU32(lpPaint + 20, win.width);
						this.mem.writeU32(lpPaint + 24, win.height);
					} else {
						this.mem.writeU32(lpPaint + 0, hdc);
						this.mem.writeU32(lpPaint + 4, fErase);
						this.mem.writeU32(lpPaint + 8, 0);
						this.mem.writeU32(lpPaint + 12, 0);
						this.mem.writeU32(lpPaint + 16, win.width);
						this.mem.writeU32(lpPaint + 20, win.height);
					}
				}
				this.returnStdcall(cpu, hdc, 2);
				return;
			}

			case 'EndPaint': {
				const hwnd = this.readArg(cpu, 0);
				const lpPaint = this.readArg(cpu, 1);
				if (lpPaint !== 0) {
					const hdc = this.readPtr(cpu, lpPaint);
					this.gdi.deleteDc(hdc);
				}
				const win = this.windows.get(hwnd);
				if (win) this.emitFramebuffer(win);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetDC':
			case 'GetWindowDC': {
				const hwnd = this.readArg(cpu, 0);
				const win = hwnd !== 0 ? this.windows.get(hwnd) : this.windows.values().next().value;
				if (!win) {
					// Return a synthetic screen memory DC
					const hdc = this.gdi.createCompatibleDc(0);
					this.returnStdcall(cpu, hdc, 1);
					return;
				}
				const hdc = this.gdi.createWindowDc(win.hwnd, win.surface);
				this.returnStdcall(cpu, hdc, 1);
				return;
			}

			case 'ReleaseDC': {
				const hwnd = this.readArg(cpu, 0);
				const hdc = this.readArg(cpu, 1);
				const deleted = this.gdi.deleteDc(hdc);
				const win = this.windows.get(hwnd);
				if (win && win.surface.dirty) {
					this.emitFramebuffer(win);
				}
				this.returnStdcall(cpu, deleted ? 1 : 0, 2);
				return;
			}

			case 'InvalidateRect': {
				const hwnd = this.readArg(cpu, 0);
				const bErase = this.readArg(cpu, 2) !== 0;
				const win = this.windows.get(hwnd);
				if (win) {
					win.dirty = true;
					win.needsPaint = true;
					if (bErase) win.needsErase = true;
					win.ctlColorDirty = true;
					this.messageQueue.push({
						hwnd,
						message: WM_PAINT,
						wParam: 0,
						lParam: 0,
						time: (Date.now() - this.startTimeMs) >>> 0,
						ptX: this.cursorX,
						ptY: this.cursorY,
					});
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'InvalidateRgn': {
				const hwnd = this.readArg(cpu, 0);
				const win = this.windows.get(hwnd);
				if (win) {
					win.dirty = true;
					win.needsPaint = true;
					win.ctlColorDirty = true;
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'ValidateRect': {
				const win = this.windows.get(this.readArg(cpu, 0));
				if (win) {
					win.dirty = false;
					win.needsPaint = false;
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'RedrawWindow': {
				const hwnd = this.readArg(cpu, 0);
				const flags = this.readArg(cpu, 3);
				const win = this.windows.get(hwnd);
				if (win) {
					win.needsPaint = true;
					win.dirty = true;
					if ((flags & 0x0100 /* RDW_UPDATENOW */) !== 0 && this.isOwnerDrawControl(win) && this.isWindowChainVisible(win)) {
						await this.paintOwnerDrawControl(win);
					} else {
						this.emitFramebuffer(win);
					}
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			// User32 GDI drawing wrappers
			case 'FillRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const hBrush = this.readArg(cpu, 2);
				if (lpRect !== 0) {
					this.syncDibDc(hdc);
					const ok = this.gdi.fillRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						hBrush,
					);
					if (ok) this.markDcDirty(hdc);
					this.returnStdcall(cpu, ok ? 1 : 0, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'FrameRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const hBrush = this.readArg(cpu, 2);
				if (lpRect !== 0) {
					this.syncDibDc(hdc);
					const ok = this.gdi.frameRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						hBrush,
					);
					if (ok) this.markDcDirty(hdc);
					this.returnStdcall(cpu, ok ? 1 : 0, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'InvertRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				if (lpRect !== 0) {
					this.syncDibDc(hdc);
					const ok = this.gdi.invertRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
					);
					if (ok) this.markDcDirty(hdc);
					this.returnStdcall(cpu, ok ? 1 : 0, 2);
					return;
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'DrawEdge': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const edge = this.readArg(cpu, 2);
				const grfFlags = this.readArg(cpu, 3);
				if (lpRect !== 0) {
					this.syncDibDc(hdc);
					const r: GdiRect = {
						left: this.mem.readI32(lpRect + 0),
						top: this.mem.readI32(lpRect + 4),
						right: this.mem.readI32(lpRect + 8),
						bottom: this.mem.readI32(lpRect + 12),
					};
					const ok = this.gdi.drawEdge(hdc, r, edge, grfFlags);
					if (ok) this.markDcDirty(hdc);
					this.mem.writeU32(lpRect + 0, r.left >>> 0);
					this.mem.writeU32(lpRect + 4, r.top >>> 0);
					this.mem.writeU32(lpRect + 8, r.right >>> 0);
					this.mem.writeU32(lpRect + 12, r.bottom >>> 0);
					this.returnStdcall(cpu, ok ? 1 : 0, 4);
					return;
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'DrawFrameControl': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const uType = this.readArg(cpu, 2);
				const uState = this.readArg(cpu, 3);
				if (lpRect !== 0) {
					const r: GdiRect = {
						left: this.mem.readI32(lpRect + 0),
						top: this.mem.readI32(lpRect + 4),
						right: this.mem.readI32(lpRect + 8),
						bottom: this.mem.readI32(lpRect + 12),
					};
					const ok = this.gdi.drawFrameControl(hdc, r, uType, uState);
					this.returnStdcall(cpu, ok ? 1 : 0, 4);
					return;
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'DrawTextA':
			case 'DrawTextW':
			case 'DrawTextExA':
			case 'DrawTextExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 6 : 5;
				const hdc = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const cch = this.readArg(cpu, 2) | 0;
				const lpRect = this.readArg(cpu, 3);
				const format = this.readArg(cpu, 4);
				if (lpText === 0 || lpRect === 0) {
					this.returnStdcall(cpu, 0, argc);
					return;
				}
				const text = cch < 0 ? this.readStr(lpText, isWide) : this.readStr(lpText, isWide, cch).slice(0, cch);
				const r: GdiRect = {
					left: this.mem.readI32(lpRect + 0),
					top: this.mem.readI32(lpRect + 4),
					right: this.mem.readI32(lpRect + 8),
					bottom: this.mem.readI32(lpRect + 12),
				};
				const calcOnly = (format & 0x0000_0400) !== 0; // DT_CALCRECT
				if (!calcOnly) this.syncDibDc(hdc);
				const h = this.gdi.drawText(hdc, text, r, format);
				if (!calcOnly && h > 0) this.markDcDirty(hdc);
				this.mem.writeU32(lpRect + 0, r.left >>> 0);
				this.mem.writeU32(lpRect + 4, r.top >>> 0);
				this.mem.writeU32(lpRect + 8, r.right >>> 0);
				this.mem.writeU32(lpRect + 12, r.bottom >>> 0);
				this.returnStdcall(cpu, h, argc);
				return;
			}

			case 'DrawFocusRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				let ok = false;
				if (lpRect !== 0) {
					ok = this.gdi.drawFocusRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
					);
					if (ok) this.markDcDirty(hdc);
				}
				this.returnStdcall(cpu, ok ? 1 : 0, 2);
				return;
			}

			case 'DrawIcon': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const hIcon = this.readArg(cpu, 3);
				const ok = this.drawIconToDc(hdc, x, y, hIcon, 32, 32, 3, 0);
				this.returnStdcall(cpu, ok ? 1 : 0, 4);
				return;
			}

			case 'DrawIconEx': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const hIcon = this.readArg(cpu, 3);
				const cx = this.readArg(cpu, 4) | 0;
				const cy = this.readArg(cpu, 5) | 0;
				const hbrFlickerFreeDraw = this.readArg(cpu, 7);
				const diFlags = this.readArg(cpu, 8) >>> 0;
				const ok = this.drawIconToDc(hdc, x, y, hIcon, cx, cy, diFlags || 3, hbrFlickerFreeDraw);
				this.returnStdcall(cpu, ok ? 1 : 0, 9);
				return;
			}

			case 'TrackMouseEvent': {
				const lpEventTrack = this.readArg(cpu, 0);
				if (lpEventTrack === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const dwFlags = this.mem.readU32(lpEventTrack + 4);
				const hwndTrack = this.mem.readU32(lpEventTrack + 8);
				const dwHoverTime = this.mem.readU32(lpEventTrack + 12);
				if ((dwFlags & 0x4000_0000 /* TME_QUERY */) !== 0) {
					const existing = this.trackedMouseWindows.get(hwndTrack);
					this.mem.writeU32(lpEventTrack + 4, existing ? existing.flags >>> 0 : 0);
					this.mem.writeU32(lpEventTrack + 12, existing ? existing.hoverTime >>> 0 : 400);
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if ((dwFlags & 0x8000_0000 /* TME_CANCEL */) !== 0) {
					const existing = this.trackedMouseWindows.get(hwndTrack);
					if (existing) {
						existing.flags &= ~(dwFlags & 0x0000_ffff);
						if (existing.flags === 0) this.trackedMouseWindows.delete(hwndTrack);
					}
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				const hoverMs = dwHoverTime === 0 || dwHoverTime === 0xffff_ffff ? 400 : dwHoverTime;
				const existing = this.trackedMouseWindows.get(hwndTrack);
				this.trackedMouseWindows.set(hwndTrack, {
					flags: ((existing?.flags ?? 0) | (dwFlags & 0x0000_ffff)) >>> 0,
					hoverTime: hoverMs,
					lastMoveTime: Date.now(),
					hoverSent: false,
				});
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			// Geometry & coordinates
			case 'GetClientRect': {
				const hwnd = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && lpRect !== 0) {
					this.mem.writeU32(lpRect + 0, 0);
					this.mem.writeU32(lpRect + 4, 0);
					this.mem.writeU32(lpRect + 8, win.width);
					this.mem.writeU32(lpRect + 12, win.height);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'GetWindowRect': {
				const hwnd = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				if (hwnd === 0x0001_0000 && lpRect !== 0) {
					this.mem.writeU32(lpRect + 0, 0);
					this.mem.writeU32(lpRect + 4, 0);
					this.mem.writeU32(lpRect + 8, this.screenWidth >>> 0);
					this.mem.writeU32(lpRect + 12, this.screenHeight >>> 0);
					this.returnStdcall(cpu, 1, 2);
					return;
				}
				const win = this.windows.get(hwnd);
				if (win && lpRect !== 0) {
					const origin = this.getWindowScreenOrigin(win);
					const nc = this.getWindowNonClientInsets(win);
					this.mem.writeU32(lpRect + 0, origin.x >>> 0);
					this.mem.writeU32(lpRect + 4, origin.y >>> 0);
					this.mem.writeU32(lpRect + 8, (origin.x + nc.left + win.width + nc.right) >>> 0);
					this.mem.writeU32(lpRect + 12, (origin.y + nc.top + win.height + nc.bottom) >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'AdjustWindowRect':
			case 'AdjustWindowRectEx': {
				const isEx = fn === 'AdjustWindowRectEx';
				const argc = isEx ? 4 : 3;
				const lpRect = this.readArg(cpu, 0);
				const style = this.readArg(cpu, 1);
				const bMenu = this.readArg(cpu, 2) !== 0;
				if (lpRect !== 0) {
					let left = this.mem.readI32(lpRect + 0);
					let top = this.mem.readI32(lpRect + 4);
					let right = this.mem.readI32(lpRect + 8);
					let bottom = this.mem.readI32(lpRect + 12);
					const nc = this.computeNonClientInsets(style, bMenu, (style & WS_CHILD) !== 0);
					left -= nc.left;
					top -= nc.top;
					right += nc.right;
					bottom += nc.bottom;
					this.mem.writeU32(lpRect + 0, left >>> 0);
					this.mem.writeU32(lpRect + 4, top >>> 0);
					this.mem.writeU32(lpRect + 8, right >>> 0);
					this.mem.writeU32(lpRect + 12, bottom >>> 0);
					this.returnStdcall(cpu, 1, argc);
					return;
				}
				this.returnStdcall(cpu, 0, argc);
				return;
			}

			case 'MoveWindow': {
				const hwnd = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const rawW = Math.max(1, this.readArg(cpu, 3) | 0);
				const rawH = Math.max(1, this.readArg(cpu, 4) | 0);
				const win = this.windows.get(hwnd);
				if (win) {
					const nc = this.getWindowNonClientInsets(win);
					const ncW = nc.left + nc.right;
					const ncH = nc.top + nc.bottom;
					const w = win.parentHwnd === 0 && rawW > ncW ? rawW - ncW : rawW;
					const h = win.parentHwnd === 0 && rawH > ncH ? rawH - ncH : rawH;
					const sizeChanged = w !== win.width || h !== win.height;
					win.hasExplicitSize = true;
					this.resizeWindowSurface(win, x, y, w, h);
					if (sizeChanged && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						const lParam = ((h & 0xffff) << 16) | (w & 0xffff);
						await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, WM_SIZE, 0, lParam >>> 0);
					}
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 6);
				} else {
					this.returnStdcall(cpu, 0, 6);
				}
				return;
			}

			case 'SetWindowPos': {
				const hwnd = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 2) | 0;
				const y = this.readArg(cpu, 3) | 0;
				const cx = this.readArg(cpu, 4) | 0;
				const cy = this.readArg(cpu, 5) | 0;
				const uFlags = this.readArg(cpu, 6);
				const win = this.windows.get(hwnd);
				if (win) {
					const nx = (uFlags & 0x0002) !== 0 ? win.x : x; // SWP_NOMOVE
					const ny = (uFlags & 0x0002) !== 0 ? win.y : y;
					const nc = this.getWindowNonClientInsets(win);
					const ncW = nc.left + nc.right;
					const ncH = nc.top + nc.bottom;
					let nw = (uFlags & 0x0001) !== 0
						? win.width
						: Math.max(1, win.parentHwnd === 0 && cx > ncW ? cx - ncW : cx); // SWP_NOSIZE
					let nh = (uFlags & 0x0001) !== 0
						? win.height
						: Math.max(1, win.parentHwnd === 0 && cy > ncH ? cy - ncH : cy);
					// Prevent top-level captioned dialogs from collapsing to 1x1 when reading uninitialized saved placement.
					// Never clamp borderless shell windows (Shell_TrayWnd, Progman, tooltips, popups).
					if (
						win.parentHwnd === 0 &&
						(win.style & 0x00c0_0000) === 0x00c0_0000 &&
						(uFlags & 0x0001) === 0 &&
						(cx <= 16 || cy <= 16)
					) {
						nw = Math.max(win.width, 320);
						nh = Math.max(win.height, 240);
					}
					const sizeChanged = nw !== win.width || nh !== win.height;
					const wasVisible = win.visible;
					if ((uFlags & 0x0001) === 0) win.hasExplicitSize = true;
					if (uFlags & 0x0040) { // SWP_SHOWWINDOW
						win.visible = true;
						win.style |= WS_VISIBLE;
					}
					if (uFlags & 0x0080) { // SWP_HIDEWINDOW
						win.visible = false;
						win.style &= ~WS_VISIBLE;
					}
					this.resizeWindowSurface(win, nx, ny, nw, nh);
					if (win.visible !== wasVisible && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, 0x0018 /* WM_SHOWWINDOW */, win.visible ? 1 : 0, 0);
					}
					if ((sizeChanged || (win.visible && !wasVisible)) && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						if (win.visible && !wasVisible) {
							win.needsPaint = true;
							win.dirty = true;
						}
						const lParam = ((nh & 0xffff) << 16) | (nw & 0xffff);
						await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, WM_SIZE, 0, lParam >>> 0);
					}
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 7);
				} else {
					this.returnStdcall(cpu, 0, 7);
				}
				return;
			}

			// Timers, capture, cursor, keyboard
			case 'SetTimer': {
				const hwnd = this.readArg(cpu, 0);
				const nIDEvent = this.readArg(cpu, 1) || 1;
				const uElapse = Math.max(10, this.readArg(cpu, 2));
				const lpTimerFunc = this.readArg(cpu, 3);
				const key = `${hwnd}:${nIDEvent}`;
				this.timers.set(key, {
					hwnd,
					idEvent: nIDEvent,
					elapseMs: uElapse,
					timerProc: lpTimerFunc,
					nextFireMs: Date.now() + uElapse,
				});
				this.returnStdcall(cpu, nIDEvent, 4);
				return;
			}

			case 'KillTimer': {
				const hwnd = this.readArg(cpu, 0);
				const uIDEvent = this.readArg(cpu, 1);
				const deleted = this.timers.delete(`${hwnd}:${uIDEvent}`);
				this.returnStdcall(cpu, deleted ? 1 : 0, 2);
				return;
			}

			case 'SetCapture': {
				const prev = this.captureHwnd;
				this.captureHwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'ReleaseCapture': {
				this.captureHwnd = 0;
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetCapture': {
				this.returnStdcall(cpu, this.captureHwnd, 0);
				return;
			}

			case 'GetCursorPos': {
				const lpPoint = this.readArg(cpu, 0);
				if (lpPoint !== 0) {
					this.mem.writeU32(lpPoint + 0, this.cursorX >>> 0);
					this.mem.writeU32(lpPoint + 4, this.cursorY >>> 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetCursorPos': {
				this.cursorX = this.readArg(cpu, 0) | 0;
				this.cursorY = this.readArg(cpu, 1) | 0;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'ScreenToClient': {
				const hwnd = this.readArg(cpu, 0);
				const lpPoint = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && lpPoint !== 0) {
					const clientOrigin = this.getClientScreenOrigin(win);
					const x = this.mem.readI32(lpPoint + 0) - clientOrigin.x;
					const y = this.mem.readI32(lpPoint + 4) - clientOrigin.y;
					this.mem.writeU32(lpPoint + 0, x >>> 0);
					this.mem.writeU32(lpPoint + 4, y >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'ClientToScreen': {
				const hwnd = this.readArg(cpu, 0);
				const lpPoint = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && lpPoint !== 0) {
					const clientOrigin = this.getClientScreenOrigin(win);
					const x = this.mem.readI32(lpPoint + 0) + clientOrigin.x;
					const y = this.mem.readI32(lpPoint + 4) + clientOrigin.y;
					this.mem.writeU32(lpPoint + 0, x >>> 0);
					this.mem.writeU32(lpPoint + 4, y >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'GetKeyState':
			case 'GetAsyncKeyState': {
				const vk = this.readArg(cpu, 0) & 0xff;
				const down = (this.keyState[vk] & 0x80) !== 0;
				this.returnStdcall(cpu, down ? 0x8001 : 0, 1);
				return;
			}

			case 'GetKeyboardState': {
				const lpState = this.readArg(cpu, 0);
				if (lpState !== 0) this.mem.writeBytes(lpState, this.keyState);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'MapVirtualKeyA':
			case 'MapVirtualKeyW':
			case 'MapVirtualKeyExA':
			case 'MapVirtualKeyExW': {
				const argCount = fn.includes('Ex') ? 3 : 2;
				const uCode = this.readArg(cpu, 0);
				const uMapType = this.readArg(cpu, 1);
				this.returnStdcall(cpu, mapVirtualKeyUs(uCode, uMapType), argCount);
				return;
			}

			// Resources: LoadString, LoadBitmap, LoadIcon, LoadCursor, LoadImage, Accelerators
			case 'Ordinal#99': {
				// Win9x/ME kernel32 private ordinal (1 stdcall arg) -> 1
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'LoadStringA':
			case 'LoadStringW': {
				const isWide = fn === 'LoadStringW';
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const uID = this.readArg(cpu, 1) >>> 0;
				const lpBuffer = this.readArg(cpu, 2);
				const cchMax = this.readArg(cpu, 3) | 0;
				let str = this.moduleLookup?.loadString?.(hInstance, uID) ?? null;
				if (str === null && this.moduleLookup?.findResource) {
					// Decode from RT_STRING block (16 strings per block, blockId = (uID >> 4) + 1)
					const blockId = (uID >>> 4) + 1;
					const res = this.moduleLookup.findResource(hInstance, RT_STRING, blockId);
					if (res) {
						str = this.extractStringFromResourceBlock(res.data, uID & 0x0f);
					}
				}
				if (str === null && this.moduleLookup?.findResource?.(hInstance, 'MUI', 1)) {
					// Modern Windows Vista/7/10/11 binaries split RT_STRING into sidecar .mui files.
					// Synthesize a clean fallback string so MUI-split inbox apps (regedit, calc, etc.)
					// do not abort initialization when the .mui sidecar is absent.
					const exeLower = this.commandLineStr.toLowerCase();
					if (exeLower.includes('regedit')) {
						const regeditStrings: Record<number, string> = {
							16: 'Registry Editor',
							17: 'Computer',
							18: 'Name',
							19: 'Type',
							20: 'Data',
							21: '(Default)',
							22: '(value not set)',
							23: '(zero-length binary value)',
							24: '(invalid DWORD (32-bit) value)',
							25: '(invalid QWORD (64-bit) value)',
							32: 'New Key #%d',
							33: 'New Value #%d',
						};
						str = regeditStrings[uID] ?? `Registry Editor (${uID})`;
					} else {
						const baseTitle = this.commandLineStr.split(/[\\/]/).pop()?.replace(/\.exe.*$/i, '') || 'Windows';
						str = `${baseTitle} (${uID})`;
					}
				}
				if (str === null) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				if (cchMax === 0) {
					if (lpBuffer !== 0) {
						const byteLen = isWide ? (str.length + 1) * 2 : str.length + 1;
						const ptr = this.mem.heapAlloc(byteLen, true);
						this.writeStr(ptr, str, isWide, str.length + 1);
						this.writePtr(cpu, lpBuffer, ptr);
					}
					this.returnStdcall(cpu, str.length, 4);
					return;
				}
				const written = lpBuffer !== 0 && cchMax > 0 ? this.writeStr(lpBuffer, str, isWide, cchMax) : 0;
				this.returnStdcall(cpu, written, 4);
				return;
			}

			case 'LoadBitmapA':
			case 'LoadBitmapW': {
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpName = this.readArg(cpu, 1);
				const name = this.readResIdOrName(lpName, fn === 'LoadBitmapW');
				const res = this.moduleLookup?.findResource?.(hInstance, RT_BITMAP, name);
				if (res) {
					const surface = this.gdi.decodeDibBytes(res.data);
					if (surface) {
						const hBmp = this.gdi.createBitmapFromSurface(surface, 32);
						this.returnStdcall(cpu, hBmp, 2);
						return;
					}
				}
				// Fallback placeholder bitmap so apps don't crash on missing resources
				const hBmp = this.gdi.createCompatibleBitmap(0, 16, 16);
				this.returnStdcall(cpu, hBmp, 2);
				return;
			}

			case 'LoadImageA':
			case 'LoadImageW': {
				const hInst = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpszName = this.readArg(cpu, 1);
				const uType = this.readArg(cpu, 2); // 0=IMAGE_BITMAP, 1=IMAGE_ICON, 2=IMAGE_CURSOR
				const fuLoad = this.readArg(cpu, 5) >>> 0;
				if (uType === 0 && (fuLoad & 0x0010) !== 0 /* LR_LOADFROMFILE */ && lpszName >>> 16 !== 0) {
					// a .bmp on disk (Cave Story keeps its sprite sheets as data\*.pbm): skip the
					// 14-byte BITMAPFILEHEADER and decode the DIB behind it
					const path = this.readStr(lpszName, fn === 'LoadImageW');
					let surface: GdiSurface | null = null;
					try {
						// NtCreateFile resolves the name case-insensitively, as Windows does
						const cwdPosix = this.kernel.objectManager.windowsToPosix(this.currentDir);
						const res = await this.kernel.NtCreateFile(path, NtAccessMask.GENERIC_READ, mapCreateFileDisposition(3), false, cwdPosix);
						if (ntSuccess(res.status)) {
							const posix = this.kernel.objectManager.handles.get<{ posixPath?: string }>(res.handle)?.object.posixPath;
							this.kernel.NtClose(res.handle);
							const bytes = posix ? await this.kernel.fs.readFileBytes(posix) : new Uint8Array(0);
							if (bytes.length > 54 && bytes[0] === 0x42 && bytes[1] === 0x4d) surface = this.gdi.decodeDibBytes(bytes.subarray(14));
						}
					} catch {
						surface = null;
					}
					if (!surface) {
						this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
						this.returnStdcall(cpu, 0, 6);
						return;
					}
					this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 6);
					return;
				}
				if (uType === 0) {
					const name = this.readResIdOrName(lpszName, fn === 'LoadImageW');
					const res = this.moduleLookup?.findResource?.(hInst, RT_BITMAP, name);
					if (res) {
						const surface = this.gdi.decodeDibBytes(res.data);
						if (surface) {
							const map3d = (fuLoad & 0x1000) !== 0; // LR_LOADMAP3DCOLORS
							const transparent = (fuLoad & 0x0020) !== 0; // LR_LOADTRANSPARENT
							if (map3d || transparent) {
								const u32 = new Uint32Array(surface.rgba.buffer, surface.rgba.byteOffset, surface.width * surface.height);
								const transparentKey = transparent && u32.length > 0 ? u32[0] & 0x00ff_ffff : -1;
								const transparentRepl = ((this.gdi.getSysColor(map3d ? 15 : 5) & 0x00ff_ffff) | 0xff00_0000) >>> 0;
								const cShadow = ((this.gdi.getSysColor(16) & 0x00ff_ffff) | 0xff00_0000) >>> 0;
								const cFace = ((this.gdi.getSysColor(15) & 0x00ff_ffff) | 0xff00_0000) >>> 0;
								const cLight = ((this.gdi.getSysColor(22) & 0x00ff_ffff) | 0xff00_0000) >>> 0;
								for (let i = 0; i < u32.length; i++) {
									const rgb = u32[i] & 0x00ff_ffff;
									if (transparentKey >= 0 && rgb === transparentKey) {
										u32[i] = transparentRepl;
									} else if (map3d) {
										if (rgb === 0x0080_8080) u32[i] = cShadow;
										else if (rgb === 0x00c0_c0c0) u32[i] = cFace;
										else if (rgb === 0x00df_dfdf) u32[i] = cLight;
									}
								}
							}
							this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 6);
							return;
						}
					}
					this.returnStdcall(cpu, this.gdi.createCompatibleBitmap(0, 16, 16), 6);
					return;
				}
				if (uType === 1 || uType === 2) {
					const cxDesired = this.readArg(cpu, 3) | 0;
					const cyDesired = this.readArg(cpu, 4) | 0;
					const nameOrId = this.readResIdOrName(lpszName, fn === 'LoadImageW');
					const url =
						(hInst !== 0 ? this.resolveResourceIconUrl(hInst, nameOrId) : null) ??
						((lpszName >>> 16) === 0 ? resolveWinXpUserIconUrl(lpszName) : `${WINXP_ICON_BASE_URL}/application-x-executable.png`);
					const hIcon = this.allocateIconHandle(url);
					if (hInst !== 0) {
						this.attachResourceIconImage(hIcon, hInst, nameOrId, cxDesired || 32, cyDesired || 32);
					}
					this.returnStdcall(cpu, hIcon, 6);
					return;
				}
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'LoadCursorA':
			case 'LoadCursorW':
				this.returnStdcall(cpu, 0x0001_0001, 2);
				return;

			case 'LoadIconA':
			case 'LoadIconW': {
				const hInstance = this.readArg(cpu, 0);
				const lpIconName = this.readArg(cpu, 1);
				let url: string | null = null;
				let nameOrId: string | number = lpIconName;
				if (hInstance === 0) {
					url = resolveWinXpUserIconUrl(lpIconName);
				} else {
					nameOrId = this.readResIdOrName(lpIconName, fn === 'LoadIconW');
					url = this.resolveResourceIconUrl(hInstance, nameOrId)
						?? ((lpIconName >>> 16) === 0 ? resolveWinXpUserIconUrl(lpIconName) : `${WINXP_ICON_BASE_URL}/application-x-executable.png`);
				}
				const hIcon = this.allocateIconHandle(url);
				if (hInstance !== 0) {
					this.attachResourceIconImage(hIcon, hInstance, nameOrId, 32, 32);
				}
				this.returnStdcall(cpu, hIcon, 2);
				return;
			}

			case 'CreateIconFromResource':
			case 'CreateIconFromResourceEx': {
				const argc = fn === 'CreateIconFromResourceEx' ? 7 : 4;
				const presbits = this.readArg(cpu, 0);
				const dwResSize = this.readArg(cpu, 1) >>> 0;
				const hIcon = this.allocateIconHandle(`${WINXP_ICON_BASE_URL}/application-x-executable.png`);
				if (presbits !== 0 && dwResSize >= 12 && dwResSize <= 4 * 1024 * 1024) {
					const bytes = this.mem.readBytes(presbits, dwResSize);
					const decoded = this.decodeIconResourceData(bytes);
					if (decoded) {
						this.iconImages.set(hIcon >>> 0, decoded);
						this.iconBitmaps.set(hIcon >>> 0, decoded.colorBmp);
					}
				}
				this.returnStdcall(cpu, hIcon, argc);
				return;
			}

			// ICONINFO hands the caller its own copies of the mask and color bitmaps, which it later
			// deletes; wxWidgets (Audacity) reads them to size its frame and toolbar icons
			case 'GetIconInfo': {
				const hIcon = this.readArg(cpu, 0) >>> 0;
				const piconinfo = this.readArg(cpu, 1);
				const img = this.iconImages.get(hIcon);
				if (piconinfo === 0 || (!img && !this.iconUrls.has(hIcon))) {
					this.mem.setLastError(1402); // ERROR_INVALID_CURSOR_HANDLE
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const copyBmp = (h: number): number => {
					const obj = h !== 0 ? this.gdi.getObject(h) : undefined;
					if (!obj || obj.kind !== 'bitmap') return 0;
					const surf = createSurface(obj.surface.width, obj.surface.height, 0);
					surf.rgba.set(obj.surface.rgba);
					return this.gdi.createBitmapFromSurface(surf, obj.bpp);
				};
				let hbmMask = 0;
				let hbmColor = 0;
				if (img) {
					hbmMask = copyBmp(img.maskBmp);
					hbmColor = copyBmp(img.colorBmp);
				}
				if (hbmMask === 0) {
					// an icon known only by its URL has no pixels here yet: a fully transparent
					// SM_CXICON square (AND mask all ones) keeps the caller's size math right
					const w = img?.width ?? 32;
					const h = img?.height ?? 32;
					hbmMask = this.gdi.createBitmapFromSurface(createSurface(w, h, 0xffff_ffff), 1);
					if (hbmColor === 0) hbmColor = this.gdi.createBitmapFromSurface(createSurface(w, h, 0), 32);
				}
				// icon and cursor handles share one pool here, so every handle reports as an icon
				// with the centred hotspot user32 gives icons
				this.mem.writeU32(piconinfo, 1); // fIcon
				this.mem.writeU32(piconinfo + 4, (img?.width ?? 32) >>> 1); // xHotspot
				this.mem.writeU32(piconinfo + 8, (img?.height ?? 32) >>> 1); // yHotspot
				this.mem.writeU32(piconinfo + 12, hbmMask);
				this.mem.writeU32(piconinfo + 16, hbmColor);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'CreateIconIndirect': {
				const piconinfo = this.readArg(cpu, 0);
				if (piconinfo === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const hbmMask = this.mem.readU32(piconinfo + 12);
				const hbmColor = this.mem.readU32(piconinfo + 16);
				const hIcon = this.allocateIconHandle(`${WINXP_ICON_BASE_URL}/application-x-executable.png`);
				const maskObj = hbmMask !== 0 ? this.gdi.getObject(hbmMask) : undefined;
				const colorObj = hbmColor !== 0 ? this.gdi.getObject(hbmColor) : undefined;
				if (colorObj && colorObj.kind === 'bitmap') {
					const srcSurf = colorObj.surface;
					const copyColor = createSurface(srcSurf.width, srcSurf.height, 0x0000_0000);
					copyColor.rgba.set(srcSurf.rgba);
					let hasAlpha = false;
					if (colorObj.bpp === 32) {
						let anyNonZero = false;
						let anyNon255 = false;
						for (let i = 3; i < copyColor.rgba.length; i += 4) {
							const a = copyColor.rgba[i];
							if (a !== 0) anyNonZero = true;
							if (a !== 255) anyNon255 = true;
						}
						hasAlpha = anyNonZero && anyNon255;
					}
					const colorBmp = this.gdi.createBitmapFromSurface(copyColor, colorObj.bpp);
					let maskBmp = 0;
					if (maskObj && maskObj.kind === 'bitmap') {
						const copyMask = createSurface(maskObj.surface.width, maskObj.surface.height, 0x0000_0000);
						copyMask.rgba.set(maskObj.surface.rgba);
						maskBmp = this.gdi.createBitmapFromSurface(copyMask, 1);
					}
					this.iconImages.set(hIcon >>> 0, {
						colorBmp,
						maskBmp,
						hasAlpha,
						width: srcSurf.width,
						height: srcSurf.height,
					});
					this.iconBitmaps.set(hIcon >>> 0, colorBmp);
				} else if (maskObj && maskObj.kind === 'bitmap') {
					// Monochrome icon: hbmColor is NULL and hbmMask is double-height (top = AND mask, bottom = XOR mask)
					const mw = maskObj.surface.width;
					const mh = Math.max(1, maskObj.surface.height >>> 1);
					const andSurf = createSurface(mw, mh, 0x0000_0000);
					const xorSurf = createSurface(mw, mh, 0x0000_0000);
					andSurf.rgba.set(maskObj.surface.rgba.subarray(0, mw * mh * 4));
					if (maskObj.surface.height >= mh * 2) {
						xorSurf.rgba.set(maskObj.surface.rgba.subarray(mw * mh * 4, mw * mh * 2 * 4));
					}
					const colorBmp = this.gdi.createBitmapFromSurface(xorSurf, 1);
					const maskBmp = this.gdi.createBitmapFromSurface(andSurf, 1);
					this.iconImages.set(hIcon >>> 0, { colorBmp, maskBmp, hasAlpha: false, width: mw, height: mh });
					this.iconBitmaps.set(hIcon >>> 0, colorBmp);
				}
				this.returnStdcall(cpu, hIcon, 1);
				return;
			}

			case 'DestroyIcon':
			case 'DestroyCursor':
				this.returnStdcall(cpu, 1, 1);
				return;

			case 'SetCursor': {
				const prev = this.currentCursor;
				this.currentCursor = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'ShowCursor': {
				const bShow = this.readArg(cpu, 0) !== 0;
				this.cursorShowCount += bShow ? 1 : -1;
				this.returnStdcall(cpu, this.cursorShowCount >>> 0, 1);
				return;
			}

			case 'LoadAcceleratorsA':
			case 'LoadAcceleratorsW': {
				const hInst = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpTableName = this.readArg(cpu, 1);
				const name = this.readResIdOrName(lpTableName, fn === 'LoadAcceleratorsW');
				const entries: Array<{ fVirt: number; key: number; cmd: number }> = [];
				const res = this.moduleLookup?.findResource?.(hInst, RT_ACCELERATOR, name);
				if (res && res.data.length >= 8) {
					const view = new DataView(res.data.buffer, res.data.byteOffset, res.data.byteLength);
					for (let off = 0; off + 8 <= res.data.length; off += 8) {
						const fFlags = view.getUint16(off, true);
						const key = view.getUint16(off + 2, true);
						const cmd = view.getUint16(off + 4, true);
						entries.push({ fVirt: fFlags & 0x7f, key, cmd });
						if ((fFlags & 0x80) !== 0) break;
					}
				}
				const h = this.nextAccel;
				this.nextAccel += 4;
				this.accelTables.set(h, entries);
				this.returnStdcall(cpu, h, 2);
				return;
			}

			case 'CreateAcceleratorTableA':
			case 'CreateAcceleratorTableW': {
				const lpaccl = this.readArg(cpu, 0);
				const cEntries = Math.max(0, Math.min(256, this.readArg(cpu, 1) | 0));
				const entries: Array<{ fVirt: number; key: number; cmd: number }> = [];
				if (lpaccl !== 0) {
					for (let i = 0; i < cEntries; i++) {
						const off = (lpaccl + i * 6) >>> 0;
						const fVirt = this.mem.readU8(off);
						const key = this.mem.readU16(off + 2);
						const cmd = this.mem.readU16(off + 4);
						entries.push({ fVirt, key, cmd });
					}
				}
				const h = this.nextAccel;
				this.nextAccel += 4;
				this.accelTables.set(h, entries);
				this.returnStdcall(cpu, h, 2);
				return;
			}

			case 'DestroyAcceleratorTable': {
				const hAccel = this.readArg(cpu, 0);
				this.accelTables.delete(hAccel);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'TranslateAcceleratorA':
			case 'TranslateAcceleratorW': {
				const hWnd = this.readArg(cpu, 0);
				const hAccTable = this.readArg(cpu, 1);
				const lpMsg = this.readArg(cpu, 2);
				const entries = this.accelTables.get(hAccTable);
				if (entries && entries.length > 0 && lpMsg !== 0) {
					const message = this.mem.readU32(lpMsg + 4);
					const wParam = this.mem.readU32(lpMsg + 8);
					const isKeyDown = message === WM_KEYDOWN || message === 0x0104 /* WM_SYSKEYDOWN */;
					const isChar = message === WM_CHAR || message === 0x0106 /* WM_SYSCHAR */;
					if (isKeyDown || isChar) {
						const ctrlDown = (this.keyState[0x11] & 0x80) !== 0;
						const shiftDown = (this.keyState[0x10] & 0x80) !== 0;
						const altDown = (this.keyState[0x12] & 0x80) !== 0;
						for (const entry of entries) {
							const isVirt = (entry.fVirt & 0x01) !== 0;
							const wantShift = (entry.fVirt & 0x04) !== 0;
							const wantCtrl = (entry.fVirt & 0x08) !== 0;
							const wantAlt = (entry.fVirt & 0x10) !== 0;
							let matched = false;
							if (isVirt && isKeyDown) {
								matched =
									(wParam & 0xff) === (entry.key & 0xff) &&
									ctrlDown === wantCtrl &&
									shiftDown === wantShift &&
									altDown === wantAlt;
							} else if (!isVirt && isChar) {
								matched = (wParam & 0xffff) === entry.key && altDown === wantAlt;
							}
							if (matched) {
								const cmdWParam = ((1 << 16) | (entry.cmd & 0xffff)) >>> 0;
								if (this.callbackDepth === 0) {
									// Post WM_COMMAND so the next DispatchMessage tail-calls WndProc at callbackDepth === 0,
									// allowing modal dialogs (Ctrl+G, Ctrl+R, Ctrl+W, Ctrl+E, Ctrl+F) to wait interactively.
									this.postMessage({
										hwnd: hWnd,
										message: WM_COMMAND,
										wParam: cmdWParam,
										lParam: 0,
										time: Date.now() >>> 0,
										ptX: 0,
										ptY: 0,
									});
								} else {
									const target = this.windows.get(hWnd);
									if (target && target.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
										await this.callbacks.onInvokeWndProc(target.wndProc, hWnd, WM_COMMAND, cmdWParam, 0);
									} else {
										this.postMessage({
											hwnd: hWnd,
											message: WM_COMMAND,
											wParam: cmdWParam,
											lParam: 0,
											time: Date.now() >>> 0,
											ptX: 0,
											ptY: 0,
										});
									}
								}
								this.returnStdcall(cpu, 1, 3);
								return;
							}
						}
					}
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			// Dialogs
			case 'DialogBoxParamA':
			case 'DialogBoxParamW':
			case 'DialogBoxIndirectParamA':
			case 'DialogBoxIndirectParamW': {
				// (hInstance, lpTemplateNameOrPtr, hWndParent, lpDialogFunc, dwInitParam)
				const isWide = fn === 'DialogBoxParamW' || fn === 'DialogBoxIndirectParamW';
				const isIndirect = fn === 'DialogBoxIndirectParamA' || fn === 'DialogBoxIndirectParamW';
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpTemplate = this.readArg(cpu, 1);
				const hWndParent = this.readArg(cpu, 2);
				const lpDialogFunc = this.readArg(cpu, 3);
				const dwInitParam = this.readArg(cpu, 4);

				// If re-entering after interactive modal wait ended, complete return now.
				if (this.activeModalDialog === null && this.activeDialogResult !== null && this.activeDialogHwnd === 0) {
					const res = this.activeDialogResult;
					this.activeDialogResult = null;
					this.returnStdcall(cpu, res, 5);
					return;
				}

				let tpl: ParsedDialogTemplate | null = null;
				if (isIndirect && lpTemplate !== 0) {
					const avail = Math.min(32768, Math.max(0, this.mem.byteLength - lpTemplate));
					if (avail >= 18) {
						tpl = parseDialogTemplate(this.mem.readBytes(lpTemplate, avail));
					}
				} else {
					tpl = this.loadDialogTemplateFromResource(hInstance, lpTemplate, isWide);
				}
				const dlgWin = this.createDialogWindowFromTemplate(hInstance, tpl, hWndParent, lpDialogFunc, dwInitParam);
				await this.invokeCbtCreateWnd(cpu, dlgWin, hInstance);
				this.activeDialogHwnd = dlgWin.hwnd;
				this.activeDialogResult = null;
				if (lpDialogFunc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(lpDialogFunc, dlgWin.hwnd, WM_INITDIALOG, 0, dwInitParam);
				}
				if (this.activeDialogResult === null) {
					dlgWin.visible = true;
				}
				this.emitWindowTree();
				this.flushWindowTree();
				if (this.interactiveMode && this.callbackDepth === 0 && this.activeDialogResult === null) {
					this.activeModalDialog = { hwnd: dlgWin.hwnd, dlgProc: lpDialogFunc || dlgWin.wndProc, argCount: 5 };
					this.waitingForMessage = true;
					return;
				}
				const result = this.activeDialogResult ?? 1; // IDOK
				this.deleteWindowAndChildren(dlgWin.hwnd);
				this.activeDialogHwnd = 0;
				this.activeDialogResult = null;
				this.returnStdcall(cpu, result, 5);
				return;
			}

			case 'CreateDialogParamA':
			case 'CreateDialogParamW':
			case 'CreateDialogIndirectParamA':
			case 'CreateDialogIndirectParamW': {
				const isWide = fn === 'CreateDialogParamW' || fn === 'CreateDialogIndirectParamW';
				const isIndirect = fn === 'CreateDialogIndirectParamA' || fn === 'CreateDialogIndirectParamW';
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpTemplate = this.readArg(cpu, 1);
				const hWndParent = this.readArg(cpu, 2);
				const lpDialogFunc = this.readArg(cpu, 3);
				const dwInitParam = this.readArg(cpu, 4);

				let tpl: ParsedDialogTemplate | null = null;
				if (isIndirect && lpTemplate !== 0) {
					const avail = Math.min(32768, Math.max(0, this.mem.byteLength - lpTemplate));
					if (avail >= 18) {
						tpl = parseDialogTemplate(this.mem.readBytes(lpTemplate, avail));
					}
				} else {
					tpl = this.loadDialogTemplateFromResource(hInstance, lpTemplate, isWide);
				}

				const dlgWin = this.createDialogWindowFromTemplate(hInstance, tpl, hWndParent, lpDialogFunc, dwInitParam);
				await this.invokeCbtCreateWnd(cpu, dlgWin, hInstance);
				if (lpDialogFunc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(lpDialogFunc, dlgWin.hwnd, WM_INITDIALOG, 0, dwInitParam);
				}
				this.emitWindowTree();
				this.returnStdcall(cpu, dlgWin.hwnd, 5);
				return;
			}

			case 'EndDialog': {
				const hDlg = this.readArg(cpu, 0);
				const nResult = this.readArg(cpu, 1);
				if (hDlg === this.activeDialogHwnd || this.activeDialogHwnd !== 0) {
					this.activeDialogResult = nResult;
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'DefDlgProcA':
			case 'DefDlgProcW': {
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const win = this.windows.get(hwnd);
				let res = 0;
				if (win) {
					const dlgProc = win.extraBytes.get(4) ?? 0; // DWL_DLGPROC
					if (dlgProc !== 0 && dlgProc !== win.wndProc && this.callbacks.onInvokeWndProc) {
						res = await this.callbacks.onInvokeWndProc(dlgProc, hwnd, msg, wParam, lParam);
					}
					if (msg === WM_CLOSE && this.activeDialogHwnd === hwnd && this.activeDialogResult === null) {
						this.activeDialogResult = 2; // IDCANCEL
					}
				}
				this.returnStdcall(cpu, res, 4);
				return;
			}

			case 'GetDlgItem': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1) & 0xffff;
				let foundHwnd = 0;
				for (const w of this.windows.values()) {
					if (w.parentHwnd === hDlg && (w.controlId & 0xffff) === nID) {
						foundHwnd = w.hwnd;
						break;
					}
				}
				this.returnStdcall(cpu, foundHwnd, 2);
				return;
			}

			case 'GetDlgCtrlID': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.controlId : 0, 1);
				return;
			}

			case 'SetDlgItemTextA':
			case 'SetDlgItemTextW': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const lpText = this.readArg(cpu, 2);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				child.text = this.readStr(lpText, fn === 'SetDlgItemTextW');
				child.selStart = 0;
				child.selEnd = 0;
				child.editTextVersion = (child.editTextVersion ?? 0) + 1;
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetDlgItemTextA':
			case 'GetDlgItemTextW': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const lpBuf = this.readArg(cpu, 2);
				const maxCount = this.readArg(cpu, 3);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				const written = lpBuf !== 0 && maxCount > 0
					? this.writeStr(lpBuf, child.text, fn === 'GetDlgItemTextW', maxCount)
					: 0;
				this.returnStdcall(cpu, written, 4);
				return;
			}

			case 'SetDlgItemInt': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const uValue = this.readArg(cpu, 2);
				const bSigned = this.readArg(cpu, 3) !== 0;
				const child = this.findOrCreateDlgItem(hDlg, nID);
				child.text = String(bSigned ? (uValue | 0) : (uValue >>> 0));
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetDlgItemInt': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const lpTranslated = this.readArg(cpu, 2);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				const parsed = parseInt(child.text.trim(), 10);
				const ok = !Number.isNaN(parsed);
				if (lpTranslated !== 0) this.mem.writeU32(lpTranslated, ok ? 1 : 0);
				this.returnStdcall(cpu, ok ? (parsed >>> 0) : 0, 4);
				return;
			}

			case 'CheckDlgButton': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const uCheck = this.readArg(cpu, 2);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				child.checkedState = uCheck;
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'IsDlgButtonChecked': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				this.returnStdcall(cpu, child.checkedState, 2);
				return;
			}

			case 'CheckRadioButton': {
				const hDlg = this.readArg(cpu, 0);
				const first = this.readArg(cpu, 1);
				const last = this.readArg(cpu, 2);
				const check = this.readArg(cpu, 3);
				for (const w of this.windows.values()) {
					if (w.parentHwnd === hDlg && w.controlId >= first && w.controlId <= last) {
						w.checkedState = w.controlId === check ? 1 : 0;
					}
				}
				const target = this.findOrCreateDlgItem(hDlg, check);
				target.checkedState = 1;
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SendDlgItemMessageA':
			case 'SendDlgItemMessageW': {
				const isWide = fn === 'SendDlgItemMessageW';
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const msg = this.readArg(cpu, 2);
				const wParam = this.readArg(cpu, 3);
				const lParam = this.readArg(cpu, 4);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				let res = 0;
				const handled = await this.handleStandardControlMessage(child, msg, wParam, lParam, isWide);
				if (handled !== null) {
					res = handled;
				} else if (child.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(child.wndProc, child.hwnd, msg, wParam, lParam);
				}
				this.returnStdcall(cpu, res, 5);
				return;
			}

			// Message boxes, beeps, system colors, metrics
			case 'MessageBoxA':
			case 'MessageBoxW':
			case 'MessageBoxExA':
			case 'MessageBoxExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 5 : 4;
				const hwnd = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const lpCaption = this.readArg(cpu, 2);
				const uType = this.readArg(cpu, 3);
				const event: Win32MessageBoxEvent = {
					hwnd,
					text: this.readStr(lpText, isWide),
					caption: this.readStr(lpCaption, isWide),
					type: uType,
				};
				this.flushWindowTree();
				this.messageBoxes.push(event);
				const rawRet = this.callbacks.onMessageBox?.(event);
				const resolved = rawRet !== undefined ? await rawRet : 1; // IDOK
				this.returnStdcall(cpu, resolved ?? 1, argc);
				return;
			}

			case 'MessageBoxIndirectA':
			case 'MessageBoxIndirectW': {
				const isWide = fn === 'MessageBoxIndirectW';
				const lpParams = this.readArg(cpu, 0);
				let hwnd = 0;
				let text = '';
				let caption = '';
				let uType = 0;
				if (lpParams !== 0) {
					hwnd = this.mem.readU32(lpParams + 4);
					const hInst = this.mem.readU32(lpParams + 8) || this.mainModuleBase;
					const lpText = this.mem.readU32(lpParams + 12);
					const lpCaption = this.mem.readU32(lpParams + 16);
					uType = this.mem.readU32(lpParams + 20);
					text =
						lpText > 0 && lpText <= 0xffff
							? (this.moduleLookup?.loadString?.(hInst, lpText) ?? '')
							: this.readStr(lpText, isWide);
					caption =
						lpCaption > 0 && lpCaption <= 0xffff
							? (this.moduleLookup?.loadString?.(hInst, lpCaption) ?? '')
							: this.readStr(lpCaption, isWide);
				}
				const event: Win32MessageBoxEvent = { hwnd, text, caption, type: uType };
				this.messageBoxes.push(event);
				const rawRet = this.callbacks.onMessageBox?.(event);
				const resolved = rawRet !== undefined ? await rawRet : 1; // IDOK
				this.returnStdcall(cpu, resolved ?? 1, 1);
				return;
			}

			case 'MessageBeep': {
				const uType = this.readArg(cpu, 0);
				const freq = uType === 0x10 ? 440 : uType === 0x30 ? 660 : 880;
				this.audio.playTone(freq, 80);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetSysColor': {
				this.returnStdcall(cpu, this.gdi.getSysColor(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'GetSysColorBrush': {
				this.returnStdcall(cpu, this.gdi.getSysColorBrush(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'GetSystemMetrics':
			case 'GetSystemMetricsForDpi': {
				const idx = this.readArg(cpu, 0);
				const argCount = fn === 'GetSystemMetricsForDpi' ? 2 : 1;
				const taskbarH = this.getDefaultTaskbarHeight();
				const ncm = WIN32_NC_METRICS[this.compatProfile];
				let val = 0;
				if (idx === 0 || idx === 78) val = this.screenWidth; // SM_CXSCREEN / SM_CXVIRTUALSCREEN
				else if (idx === 1 || idx === 79) val = this.screenHeight; // SM_CYSCREEN / SM_CYVIRTUALSCREEN
				else if (idx === 2 || idx === 3 || idx === 9 || idx === 10 || idx === 20 || idx === 21) val = ncm.scrollWidth; // SM_CXVSCROLL / SM_CYHSCROLL / SM_CYVTHUMB / SM_CXHTHUMB / SM_CYVSCROLL / SM_CXHSCROLL
				else if (idx === 4) val = ncm.captionHeight + 1; // SM_CYCAPTION
				else if (idx === 5 || idx === 6) val = 1; // SM_CXBORDER / SM_CYBORDER
				else if (idx === 7 || idx === 8) val = ncm.dlgFrame; // SM_CXFIXEDFRAME / SM_CYFIXEDFRAME
				else if (idx === 30) val = ncm.captionWidth; // SM_CXSIZE
				else if (idx === 31) val = ncm.captionHeight; // SM_CYSIZE
				else if (idx === 51) val = ncm.smCaptionHeight + 1; // SM_CYSMCAPTION
				else if (idx === 52) val = ncm.smCaptionWidth; // SM_CXSMSIZE
				else if (idx === 53) val = ncm.smCaptionHeight; // SM_CYSMSIZE
				else if (idx === 54) val = ncm.menuWidth; // SM_CXMENUSIZE
				else if (idx === 55) val = ncm.menuHeight; // SM_CYMENUSIZE
				else if (idx === 11 || idx === 12) val = 32; // SM_CXICON / SM_CYICON
				else if (idx === 13 || idx === 14) val = 32; // SM_CXCURSOR / SM_CYCURSOR
				else if (idx === 15) val = ncm.menuHeight + 1; // SM_CYMENU
				else if (idx === 16) val = this.screenWidth; // SM_CXFULLSCREEN
				else if (idx === 17) val = Math.max(200, this.screenHeight - taskbarH); // SM_CYFULLSCREEN
				else if (idx === 32 || idx === 33) val = ncm.borderWidth + ncm.dlgFrame; // SM_CXFRAME / SM_CYFRAME
				else if (idx === 45 || idx === 46) val = 2; // SM_CXEDGE / SM_CYEDGE
				else if (idx === 49 || idx === 50) val = 16; // SM_CXSMICON / SM_CYSMICON
				else if (idx === 80) val = 1; // SM_CMONITORS
				this.returnStdcall(cpu, val, argCount);
				return;
			}

			case 'SystemParametersInfoA':
			case 'SystemParametersInfoW': {
				const isWide = fn === 'SystemParametersInfoW';
				const uiAction = this.readArg(cpu, 0);
				const pvParam = this.readArg(cpu, 2);
				if (uiAction === 0x0030 && pvParam !== 0) { // SPI_GETWORKAREA
					const workH = Math.max(200, this.screenHeight - this.getDefaultTaskbarHeight());
					this.mem.writeU32(pvParam + 0, 0);
					this.mem.writeU32(pvParam + 4, 0);
					this.mem.writeU32(pvParam + 8, this.screenWidth >>> 0);
					this.mem.writeU32(pvParam + 12, workH >>> 0);
				} else if (uiAction === 0x0029 && pvParam !== 0) { // SPI_GETNONCLIENTMETRICS
					const lfSize = isWide ? 92 : 60;
					const writeLogFont = (base: number, height: number, weight: number, face: string): void => {
						for (let i = 0; i < lfSize; i += 4) this.mem.writeU32((base + i) >>> 0, 0);
						this.mem.writeU32(base + 0, height >>> 0); // lfHeight
						this.mem.writeU32(base + 16, weight >>> 0); // lfWeight
						this.mem.writeU8(base + 23, 1); // DEFAULT_CHARSET
						this.writeStr((base + 28) >>> 0, face, isWide, 32);
					};
					const fontFace =
						this.compatProfile === 'win95' || this.compatProfile === 'win98' || this.compatProfile === 'winnt4'
							? 'MS Sans Serif'
							: this.compatProfile === 'win2k' || this.compatProfile === 'winme' || this.compatProfile === 'winxp'
								? 'Tahoma'
								: 'Segoe UI';
					const ncm = WIN32_NC_METRICS[this.compatProfile];
					this.mem.writeU32(pvParam + 4, ncm.borderWidth); // iBorderWidth
					this.mem.writeU32(pvParam + 8, ncm.scrollWidth); // iScrollWidth
					this.mem.writeU32(pvParam + 12, ncm.scrollWidth); // iScrollHeight
					this.mem.writeU32(pvParam + 16, ncm.captionWidth); // iCaptionWidth
					this.mem.writeU32(pvParam + 20, ncm.captionHeight); // iCaptionHeight
					let off = 24;
					writeLogFont(pvParam + off, -12, 700, fontFace); // lfCaptionFont
					off += lfSize;
					this.mem.writeU32(pvParam + off, ncm.smCaptionWidth); // iSmCaptionWidth
					this.mem.writeU32(pvParam + off + 4, ncm.smCaptionHeight); // iSmCaptionHeight
					off += 8;
					writeLogFont(pvParam + off, -11, 700, fontFace); // lfSmCaptionFont
					off += lfSize;
					this.mem.writeU32(pvParam + off, ncm.menuWidth); // iMenuWidth
					this.mem.writeU32(pvParam + off + 4, ncm.menuHeight); // iMenuHeight
					off += 8;
					writeLogFont(pvParam + off, -11, 400, fontFace); // lfMenuFont
					off += lfSize;
					writeLogFont(pvParam + off, -11, 400, fontFace); // lfStatusFont
					off += lfSize;
					writeLogFont(pvParam + off, -11, 400, fontFace); // lfMessageFont
				} else if (pvParam !== 0 && !this.writeSpiGetValue(uiAction, pvParam, isWide)) {
					// an SPI_GET* with an out structure this HLE does not model: fail it like a
					// user32 that lacks the action (Desktop Themes of Windows 98 built a font from
					// the uninitialised SPI_GETICONTITLELOGFONT LOGFONT, 2 million pixels wide)
					if (SPI_GET_ACTIONS_WITH_OUT_STRUCT.has(uiAction)) {
						this.mem.setLastError(87); // ERROR_INVALID_PARAMETER
						this.returnStdcall(cpu, 0, 4);
						return;
					}
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'DrawCaptionTempA':
			case 'DrawCaptionTempW': {
				// BOOL DrawCaptionTemp(hwnd, hdc, lprc, hFont, hIcon, lpText, uFlags) -> 7 stdcall args
				const isWide = fn === 'DrawCaptionTempW';
				const hdc = this.readArg(cpu, 1);
				const lprc = this.readArg(cpu, 2);
				const hFont = this.readArg(cpu, 3);
				const lpText = this.readArg(cpu, 5);
				if (hdc !== 0 && lprc !== 0) {
					const left = this.mem.readI32(lprc + 0);
					const top = this.mem.readI32(lprc + 4);
					const right = this.mem.readI32(lprc + 8);
					const bottom = this.mem.readI32(lprc + 12);
					const h = Math.max(0, bottom - top);
					this.syncDibDc(hdc);
					const bgBrush = this.gdi.createSolidBrush(this.gdi.getSysColor(15));
					this.gdi.fillRect(hdc, left, top, right, bottom, bgBrush);
					this.gdi.deleteObject(bgBrush);
					// Draw classic 4-pane Windows flag mark (12x12) on the left of the Start caption.
					const fx = left + 2;
					const fy = top + Math.max(1, Math.floor((h - 12) / 2));
					const panes: Array<[number, number, number]> = [
						[0, 0, 0x0024_3cf2], // red
						[6, 0, 0x0000_ba7f], // green
						[0, 6, 0x00ef_a400], // blue
						[6, 6, 0x0000_b9ff], // yellow
					];
					for (const [dx, dy, color] of panes) {
						const br = this.gdi.createSolidBrush(color);
						this.gdi.fillRect(hdc, fx + dx, fy + dy, fx + dx + 5, fy + dy + 5, br);
						this.gdi.deleteObject(br);
					}
					const text = lpText !== 0 ? this.readStr(lpText, isWide, 128) : '';
					if (text) {
						const prevFont = hFont !== 0 ? this.gdi.selectObject(hdc, hFont) : 0;
						const dc = this.gdi.getDc(hdc);
						const prevBk = dc ? dc.bkMode : 2;
						const prevFg = dc ? dc.textColor : 0;
						if (dc) {
							dc.bkMode = 1; // TRANSPARENT
							dc.textColor = this.gdi.getSysColor(18); // COLOR_BTNTEXT
						}
						const ty = top + Math.max(1, Math.floor((h - 12) / 2));
						this.gdi.textOut(hdc, fx + 15, ty, text);
						this.gdi.textOut(hdc, fx + 16, ty, text);
						if (dc) {
							dc.textColor = prevFg;
							dc.bkMode = prevBk;
						}
						if (prevFont !== 0) this.gdi.selectObject(hdc, prevFont);
					}
					this.markDcDirty(hdc);
				}
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			// Formatting: wsprintfA/W (cdecl!) and wvsprintfA/W (stdcall!)
			case 'wsprintfA':
			case 'wsprintfW': {
				const isWide = fn === 'wsprintfW';
				const lpOut = this.readArg(cpu, 0);
				const lpFmt = this.readArg(cpu, 1);
				const fmt = this.readStr(lpFmt, isWide);
				const formatted = this.formatPrintf(fmt, isWide, (i) => this.readArg(cpu, 2 + i));
				const written = lpOut !== 0 ? this.writeStr(lpOut, formatted, isWide) : 0;
				this.returnCdecl(cpu, written);
				return;
			}

			case 'wvsprintfA':
			case 'wvsprintfW': {
				const isWide = fn === 'wvsprintfW';
				const lpOut = this.readArg(cpu, 0);
				const lpFmt = this.readArg(cpu, 1);
				const argList = this.readArg(cpu, 2);
				const fmt = this.readStr(lpFmt, isWide);
				const formatted = this.formatPrintf(fmt, isWide, (i) =>
					argList !== 0 ? this.mem.readU32((argList + i * 4) >>> 0) : 0,
				);
				const written = lpOut !== 0 ? this.writeStr(lpOut, formatted, isWide) : 0;
				this.returnStdcall(cpu, written, 3);
				return;
			}

			// Clipboard
			case 'CountClipboardFormats': {
				this.returnStdcall(cpu, this.clipboard.size, 0);
				return;
			}

			case 'EnumClipboardFormats': {
				const cur = this.readArg(cpu, 0) >>> 0;
				const fmts = [...this.clipboard.keys()];
				if (cur === 0) {
					this.returnStdcall(cpu, fmts.length > 0 ? fmts[0] : 0, 1);
				} else {
					const idx = fmts.indexOf(cur);
					this.returnStdcall(cpu, idx >= 0 && idx + 1 < fmts.length ? fmts[idx + 1] : 0, 1);
				}
				return;
			}

			case 'OpenClipboard': {
				this.clipboardOpen = true;
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'CloseClipboard': {
				this.clipboardOpen = false;
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'EmptyClipboard': {
				this.clipboard.clear();
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetClipboardData': {
				const fmt = this.readArg(cpu, 0);
				let hMem = this.clipboard.get(fmt) ?? 0;
				if (hMem === 0 && fmt === 1 /* CF_TEXT */ && this.clipboard.has(13 /* CF_UNICODETEXT */)) {
					const widePtr = this.clipboard.get(13)!;
					const text = this.readStr(widePtr, true, 0x10_0000);
					const ansiPtr = this.mem.heapAlloc(Math.max(1, text.length + 1), true);
					if (ansiPtr !== 0) {
						this.writeStr(ansiPtr, text, false);
						this.clipboard.set(1, ansiPtr);
						hMem = ansiPtr;
					}
				} else if (hMem === 0 && fmt === 13 /* CF_UNICODETEXT */ && this.clipboard.has(1 /* CF_TEXT */)) {
					const ansiPtr = this.clipboard.get(1)!;
					const text = this.readStr(ansiPtr, false, 0x10_0000);
					const widePtr = this.mem.heapAlloc(Math.max(2, (text.length + 1) * 2), true);
					if (widePtr !== 0) {
						this.writeStr(widePtr, text, true);
						this.clipboard.set(13, widePtr);
						hMem = widePtr;
					}
				}
				this.returnStdcall(cpu, hMem, 1);
				return;
			}

			case 'SetClipboardData': {
				const fmt = this.readArg(cpu, 0);
				const hMem = this.readArg(cpu, 1);
				this.clipboard.set(fmt, hMem);
				this.returnStdcall(cpu, hMem, 2);
				return;
			}

			case 'IsClipboardFormatAvailable': {
				const fmt = this.readArg(cpu, 0);
				const avail =
					this.clipboard.has(fmt) ||
					(fmt === 1 && this.clipboard.has(13)) ||
					(fmt === 13 && this.clipboard.has(1));
				this.returnStdcall(cpu, avail ? 1 : 0, 1);
				return;
			}

			// Help (WinHelp / HtmlHelp)
			case 'WinHelpA':
			case 'WinHelpW':
			case 'HtmlHelpA':
			case 'HtmlHelpW': {
				const isWide = fn.endsWith('W');
				const filePtr = this.readArg(cpu, 1);
				const uCommand = this.readArg(cpu, 2);
				const helpFile = filePtr !== 0 ? this.readStr(filePtr, isWide) : '';
				const dlgHwnd = this.openHelpTopicsDialog(helpFile, uCommand);
				this.returnStdcall(cpu, dlgHwnd || 1, 4);
				return;
			}

			// Rect helpers
			case 'SetRect': {
				const lprc = this.readArg(cpu, 0);
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, this.readArg(cpu, 1));
					this.mem.writeU32(lprc + 4, this.readArg(cpu, 2));
					this.mem.writeU32(lprc + 8, this.readArg(cpu, 3));
					this.mem.writeU32(lprc + 12, this.readArg(cpu, 4));
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'SetRectEmpty': {
				const lprc = this.readArg(cpu, 0);
				if (lprc !== 0) this.mem.zero(lprc, 16);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'CopyRect': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) this.mem.writeBytes(dst, this.mem.readBytes(src, 16));
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'InflateRect': {
				const lprc = this.readArg(cpu, 0);
				const dx = this.readArg(cpu, 1) | 0;
				const dy = this.readArg(cpu, 2) | 0;
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, (this.mem.readI32(lprc + 0) - dx) >>> 0);
					this.mem.writeU32(lprc + 4, (this.mem.readI32(lprc + 4) - dy) >>> 0);
					this.mem.writeU32(lprc + 8, (this.mem.readI32(lprc + 8) + dx) >>> 0);
					this.mem.writeU32(lprc + 12, (this.mem.readI32(lprc + 12) + dy) >>> 0);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'OffsetRect': {
				const lprc = this.readArg(cpu, 0);
				const dx = this.readArg(cpu, 1) | 0;
				const dy = this.readArg(cpu, 2) | 0;
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, (this.mem.readI32(lprc + 0) + dx) >>> 0);
					this.mem.writeU32(lprc + 4, (this.mem.readI32(lprc + 4) + dy) >>> 0);
					this.mem.writeU32(lprc + 8, (this.mem.readI32(lprc + 8) + dx) >>> 0);
					this.mem.writeU32(lprc + 12, (this.mem.readI32(lprc + 12) + dy) >>> 0);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'IntersectRect': {
				const dst = this.readArg(cpu, 0);
				const s1 = this.readArg(cpu, 1);
				const s2 = this.readArg(cpu, 2);
				const l = Math.max(this.mem.readI32(s1 + 0), this.mem.readI32(s2 + 0));
				const t = Math.max(this.mem.readI32(s1 + 4), this.mem.readI32(s2 + 4));
				const r = Math.min(this.mem.readI32(s1 + 8), this.mem.readI32(s2 + 8));
				const b = Math.min(this.mem.readI32(s1 + 12), this.mem.readI32(s2 + 12));
				const nonEmpty = l < r && t < b;
				if (dst !== 0) {
					if (nonEmpty) {
						this.mem.writeU32(dst + 0, l >>> 0);
						this.mem.writeU32(dst + 4, t >>> 0);
						this.mem.writeU32(dst + 8, r >>> 0);
						this.mem.writeU32(dst + 12, b >>> 0);
					} else {
						this.mem.zero(dst, 16);
					}
				}
				this.returnStdcall(cpu, nonEmpty ? 1 : 0, 3);
				return;
			}

			case 'UnionRect': {
				const dst = this.readArg(cpu, 0);
				const s1 = this.readArg(cpu, 1);
				const s2 = this.readArg(cpu, 2);
				const l = Math.min(this.mem.readI32(s1 + 0), this.mem.readI32(s2 + 0));
				const t = Math.min(this.mem.readI32(s1 + 4), this.mem.readI32(s2 + 4));
				const r = Math.max(this.mem.readI32(s1 + 8), this.mem.readI32(s2 + 8));
				const b = Math.max(this.mem.readI32(s1 + 12), this.mem.readI32(s2 + 12));
				if (dst !== 0) {
					this.mem.writeU32(dst + 0, l >>> 0);
					this.mem.writeU32(dst + 4, t >>> 0);
					this.mem.writeU32(dst + 8, r >>> 0);
					this.mem.writeU32(dst + 12, b >>> 0);
				}
				this.returnStdcall(cpu, l < r && t < b ? 1 : 0, 3);
				return;
			}

			case 'SubtractRect': {
				const dst = this.readArg(cpu, 0);
				const s1 = this.readArg(cpu, 1);
				const s2 = this.readArg(cpu, 2);
				let l = this.mem.readI32(s1 + 0);
				let t = this.mem.readI32(s1 + 4);
				let r = this.mem.readI32(s1 + 8);
				let b = this.mem.readI32(s1 + 12);
				const l2 = this.mem.readI32(s2 + 0);
				const t2 = this.mem.readI32(s2 + 4);
				const r2 = this.mem.readI32(s2 + 8);
				const b2 = this.mem.readI32(s2 + 12);
				if (l2 <= l && r2 >= r) {
					if (t2 <= t && b2 >= b) { l = t = r = b = 0; }
					else if (t2 <= t && b2 > t) { t = b2; }
					else if (b2 >= b && t2 < b) { b = t2; }
				} else if (t2 <= t && b2 >= b) {
					if (l2 <= l && r2 > l) { l = r2; }
					else if (r2 >= r && l2 < r) { r = l2; }
				}
				const nonEmpty = l < r && t < b;
				if (dst !== 0) {
					if (nonEmpty) {
						this.mem.writeU32(dst + 0, l >>> 0);
						this.mem.writeU32(dst + 4, t >>> 0);
						this.mem.writeU32(dst + 8, r >>> 0);
						this.mem.writeU32(dst + 12, b >>> 0);
					} else {
						this.mem.zero(dst, 16);
					}
				}
				this.returnStdcall(cpu, nonEmpty ? 1 : 0, 3);
				return;
			}

			case 'CopyIcon':
				this.returnStdcall(cpu, this.readArg(cpu, 0), 1);
				return;

			case 'RegisterHotKey':
				this.returnStdcall(cpu, 1, 4);
				return;

			case 'UnregisterHotKey':
				this.returnStdcall(cpu, 1, 2);
				return;

			case 'GetMenuCheckMarkDimensions':
				this.returnStdcall(cpu, (13 << 16) | 13, 0);
				return;

			case 'SetMessageQueue':
				this.returnStdcall(cpu, 1, 1);
				return;

			case 'SendNotifyMessageA':
			case 'SendNotifyMessageW': {
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				this.messageQueue.push({
					hwnd,
					message: msg,
					wParam,
					lParam,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				});
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'PtInRect': {
				const lprc = this.readArg(cpu, 0);
				const px = this.readArg(cpu, 1) | 0;
				const py = this.readArg(cpu, 2) | 0;
				const inside = lprc !== 0 &&
					px >= this.mem.readI32(lprc + 0) &&
					px < this.mem.readI32(lprc + 8) &&
					py >= this.mem.readI32(lprc + 4) &&
					py < this.mem.readI32(lprc + 12);
				this.returnStdcall(cpu, inside ? 1 : 0, 3);
				return;
			}

			case 'EqualRect': {
				const r1 = this.readArg(cpu, 0);
				const r2 = this.readArg(cpu, 1);
				const eq = r1 !== 0 && r2 !== 0 &&
					this.mem.readI32(r1 + 0) === this.mem.readI32(r2 + 0) &&
					this.mem.readI32(r1 + 4) === this.mem.readI32(r2 + 4) &&
					this.mem.readI32(r1 + 8) === this.mem.readI32(r2 + 8) &&
					this.mem.readI32(r1 + 12) === this.mem.readI32(r2 + 12);
				this.returnStdcall(cpu, eq ? 1 : 0, 2);
				return;
			}

			case 'IsRectEmpty': {
				const r = this.readArg(cpu, 0);
				const empty = r === 0 ||
					this.mem.readI32(r + 0) >= this.mem.readI32(r + 8) ||
					this.mem.readI32(r + 4) >= this.mem.readI32(r + 12);
				this.returnStdcall(cpu, empty ? 1 : 0, 1);
				return;
			}

			case 'CharUpperA':
			case 'CharUpperW':
			case 'CharLowerA':
			case 'CharLowerW': {
				const isWide = fn.endsWith('W');
				const upper = fn.includes('Upper');
				const arg = this.readArg(cpu, 0);
				if ((arg >>> 0) < 0x10000) {
					const s = String.fromCharCode(arg);
					const c = (upper ? s.toUpperCase() : s.toLowerCase()).charCodeAt(0);
					this.returnStdcall(cpu, c, 1);
					return;
				}
				const s = this.readStr(arg, isWide);
				this.writeStr(arg, upper ? s.toUpperCase() : s.toLowerCase(), isWide);
				this.returnStdcall(cpu, arg, 1);
				return;
			}

			case 'CharNextA':
			case 'CharNextW': {
				const isWide = fn === 'CharNextW';
				const ptr = this.readArg(cpu, 0);
				if (ptr === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const ch = isWide ? this.mem.readU16(ptr) : this.mem.readU8(ptr);
				this.returnStdcall(cpu, ch === 0 ? ptr : (ptr + (isWide ? 2 : 1)) >>> 0, 1);
				return;
			}

			case 'CharPrevA':
			case 'CharPrevW': {
				const isWide = fn === 'CharPrevW';
				const start = this.readArg(cpu, 0);
				const cur = this.readArg(cpu, 1);
				const step = isWide ? 2 : 1;
				this.returnStdcall(cpu, cur > start ? (cur - step) >>> 0 : start, 2);
				return;
			}

			case 'GetDoubleClickTime':
				this.returnStdcall(cpu, 500, 0);
				return;

			case 'FlashWindow':
				this.returnStdcall(cpu, 1, 2);
				return;

			case 'GetMenuItemRect': {
				const uItem = this.readArg(cpu, 2);
				const lprc = this.readArg(cpu, 3);
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, (uItem * 48) >>> 0);
					this.mem.writeU32(lprc + 4, 0);
					this.mem.writeU32(lprc + 8, ((uItem + 1) * 48) >>> 0);
					this.mem.writeU32(lprc + 12, 20);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'RegisterWindowMessageA':
			case 'RegisterWindowMessageW': {
				const isWide = fn === 'RegisterWindowMessageW';
				const lpStr = this.readArg(cpu, 0);
				const key = this.readStr(lpStr, isWide).toLowerCase();
				let msg = this.registeredMessages.get(key);
				if (msg === undefined) {
					msg = this.nextRegisteredMessage++;
					this.registeredMessages.set(key, msg);
				}
				this.returnStdcall(cpu, msg, 1);
				return;
			}

			case 'RegisterClipboardFormatA':
			case 'RegisterClipboardFormatW': {
				const isWide = fn === 'RegisterClipboardFormatW';
				const lpStr = this.readArg(cpu, 0);
				const key = this.readStr(lpStr, isWide).toLowerCase();
				let fmt = this.clipboardFormats.get(key);
				if (fmt === undefined) {
					fmt = this.nextClipboardFormat++;
					this.clipboardFormats.set(key, fmt);
				}
				this.returnStdcall(cpu, fmt, 1);
				return;
			}

			case 'GetProcessDefaultLayout': {
				const pdw = this.readArg(cpu, 0);
				if (pdw !== 0) this.mem.writeU32(pdw, this.processDefaultLayout);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetProcessDefaultLayout': {
				this.processDefaultLayout = this.readArg(cpu, 0);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'MapWindowPoints': {
				const hwndFrom = this.readArg(cpu, 0);
				const hwndTo = this.readArg(cpu, 1);
				const lpPoints = this.readArg(cpu, 2);
				const cPoints = this.readArg(cpu, 3);
				const getOrigin = (h: number): [number, number] => {
					const win = this.windows.get(h);
					if (!win) return [0, 0];
					const o = this.getClientScreenOrigin(win);
					return [o.x, o.y];
				};
				const [fx, fy] = hwndFrom !== 0 ? getOrigin(hwndFrom) : [0, 0];
				const [tx, ty] = hwndTo !== 0 ? getOrigin(hwndTo) : [0, 0];
				const dx = fx - tx;
				const dy = fy - ty;
				if (lpPoints !== 0) {
					for (let i = 0; i < cPoints; i++) {
						const off = lpPoints + i * 8;
						this.mem.writeU32(off, (this.mem.readI32(off) + dx) >>> 0);
						this.mem.writeU32(off + 4, (this.mem.readI32(off + 4) + dy) >>> 0);
					}
				}
				this.returnStdcall(cpu, (((dy & 0xffff) << 16) | (dx & 0xffff)) >>> 0, 4);
				return;
			}

			case 'IsChild': {
				const hwndParent = this.readArg(cpu, 0);
				const hwnd = this.readArg(cpu, 1);
				let cur = this.windows.get(hwnd);
				let found = 0;
				let guard = 0;
				while (cur && cur.parentHwnd !== 0 && guard++ < 32) {
					if (cur.parentHwnd === hwndParent) {
						found = 1;
						break;
					}
					cur = this.windows.get(cur.parentHwnd);
				}
				this.returnStdcall(cpu, found, 2);
				return;
			}

			case 'ChildWindowFromPoint': {
				// POINT is passed by value (2 dwords) => 3 stack dwords total
				const hwndParent = this.readArg(cpu, 0);
				const px = this.readArg(cpu, 1) | 0;
				const py = this.readArg(cpu, 2) | 0;
				let hit = hwndParent;
				for (const w of this.windows.values()) {
					if (w.parentHwnd === hwndParent && w.visible) {
						if (px >= w.x && px < w.x + w.width && py >= w.y && py < w.y + w.height) {
							hit = w.hwnd;
							break;
						}
					}
				}
				this.returnStdcall(cpu, hit, 3);
				return;
			}

			case 'IsDialogMessageA':
			case 'IsDialogMessageW': {
				const hDlg = this.readArg(cpu, 0);
				const lpMsg = this.readArg(cpu, 1);
				if (hDlg !== 0 && lpMsg !== 0 && this.windows.has(hDlg)) {
					const message = this.mem.readU32(lpMsg + 4);
					const wParam = this.mem.readU32(lpMsg + 8);
					if (message === WM_KEYDOWN) {
						const vk = wParam & 0xff;
						if (vk === 0x0d /* VK_RETURN */ || vk === 0x1b /* VK_ESCAPE */) {
							const cmdId = vk === 0x0d ? 1 /* IDOK */ : 2 /* IDCANCEL */;
							const dlg = this.windows.get(hDlg)!;
							if (this.findReplaceDialogs.has(hDlg)) {
								await this.handleFindReplaceCommand(hDlg, WM_COMMAND, cmdId);
							} else if (this.callbackDepth === 0) {
								this.postMessage({
									hwnd: hDlg,
									message: WM_COMMAND,
									wParam: cmdId,
									lParam: 0,
									time: Date.now() >>> 0,
									ptX: 0,
									ptY: 0,
								});
							} else if (dlg.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
								await this.callbacks.onInvokeWndProc(dlg.wndProc, hDlg, WM_COMMAND, cmdId, 0);
							}
							this.returnStdcall(cpu, 1, 2);
							return;
						}
					}
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'GetKeyboardLayout': {
				this.returnStdcall(cpu, 0x0409_0409, 1);
				return;
			}

			case 'GetSystemMenu': {
				const hwnd = this.readArg(cpu, 0);
				const bRevert = this.readArg(cpu, 1);
				if (bRevert !== 0) {
					this.systemMenus.delete(hwnd);
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				let hmenu = this.systemMenus.get(hwnd);
				if (hmenu === undefined) {
					hmenu = this.nextMenu;
					this.nextMenu += 4;
					this.menus.set(hmenu, {
						hmenu,
						items: [
							{ id: 0xf120, text: 'Restore', flags: 0, subMenu: 0 },
							{ id: 0xf010, text: 'Move', flags: 0, subMenu: 0 },
							{ id: 0xf000, text: 'Size', flags: 0, subMenu: 0 },
							{ id: 0xf020, text: 'Minimize', flags: 0, subMenu: 0 },
							{ id: 0xf030, text: 'Maximize', flags: 0, subMenu: 0 },
							{ id: 0xf060, text: 'Close', flags: 0, subMenu: 0 },
						],
					});
					this.systemMenus.set(hwnd, hmenu);
				}
				this.returnStdcall(cpu, hmenu, 2);
				return;
			}

			case 'GetWindowPlacement': {
				const hwnd = this.readArg(cpu, 0);
				const lpwndpl = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (!win || lpwndpl === 0) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				this.mem.zero(lpwndpl, 44);
				this.mem.writeU32(lpwndpl + 0, 44); // length
				this.mem.writeU32(lpwndpl + 8, win.visible ? 1 : 0); // showCmd (SW_SHOWNORMAL=1)
				this.mem.writeU32(lpwndpl + 28, win.x >>> 0);
				this.mem.writeU32(lpwndpl + 32, win.y >>> 0);
				this.mem.writeU32(lpwndpl + 36, (win.x + win.width) >>> 0);
				this.mem.writeU32(lpwndpl + 40, (win.y + win.height) >>> 0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetWindowPlacement': {
				const hwnd = this.readArg(cpu, 0);
				const lpwndpl = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (!win || lpwndpl === 0) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const showCmd = this.mem.readU32(lpwndpl + 8);
				const left = this.mem.readI32(lpwndpl + 28);
				const top = this.mem.readI32(lpwndpl + 32);
				const right = this.mem.readI32(lpwndpl + 36);
				const bottom = this.mem.readI32(lpwndpl + 40);
				const w = Math.max(1, right - left);
				const h = Math.max(1, bottom - top);
				if (right > left && bottom > top) {
					this.resizeWindowSurface(win, left, top, w, h);
				}
				win.visible = showCmd !== 0;
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetScrollPos': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const nBar = this.readArg(cpu, 1) | 0;
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const sb = this.getScrollBarState(win, nBar);
				this.returnStdcall(cpu, sb.pos >>> 0, 2);
				return;
			}

			case 'GetScrollRange': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const nBar = this.readArg(cpu, 1) | 0;
				const lpMin = this.readArg(cpu, 2);
				const lpMax = this.readArg(cpu, 3);
				const sb = win ? this.getScrollBarState(win, nBar) : null;
				if (lpMin !== 0) this.mem.writeU32(lpMin, (sb ? sb.min : 0) >>> 0);
				if (lpMax !== 0) this.mem.writeU32(lpMax, (sb ? sb.max : 100) >>> 0);
				this.returnStdcall(cpu, win ? 1 : 0, 4);
				return;
			}

			case 'SetScrollRange': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const nBar = this.readArg(cpu, 1) | 0;
				const nMin = this.readArg(cpu, 2) | 0;
				const nMax = this.readArg(cpu, 3) | 0;
				if (win) {
					const sb = this.getScrollBarState(win, nBar);
					sb.min = nMin;
					sb.max = Math.max(nMin, nMax);
					sb.pos = this.clampScrollPos(sb, sb.pos);
					sb.trackPos = sb.pos;
					sb.visible = sb.max > sb.min;
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 5);
				} else {
					this.returnStdcall(cpu, 0, 5);
				}
				return;
			}

			case 'SetScrollPos': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const nBar = this.readArg(cpu, 1) | 0;
				const nPos = this.readArg(cpu, 2) | 0;
				if (win) {
					const sb = this.getScrollBarState(win, nBar);
					const prev = sb.pos;
					sb.pos = this.clampScrollPos(sb, nPos);
					sb.trackPos = sb.pos;
					this.emitWindowTree();
					this.returnStdcall(cpu, prev >>> 0, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'SetScrollInfo': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const nBar = this.readArg(cpu, 1) | 0;
				const lpsi = this.readArg(cpu, 2);
				if (!win || lpsi === 0) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const sb = this.getScrollBarState(win, nBar);
				const fMask = this.mem.readU32(lpsi + 4);
				if ((fMask & 0x01 /* SIF_RANGE */) !== 0) {
					sb.min = this.mem.readI32(lpsi + 8);
					sb.max = Math.max(sb.min, this.mem.readI32(lpsi + 12));
				}
				if ((fMask & 0x02 /* SIF_PAGE */) !== 0) {
					sb.page = Math.max(0, this.mem.readU32(lpsi + 16));
				}
				if ((fMask & 0x04 /* SIF_POS */) !== 0) {
					sb.pos = this.mem.readI32(lpsi + 20);
				}
				sb.pos = this.clampScrollPos(sb, sb.pos);
				if ((fMask & 0x04 /* SIF_POS */) !== 0) {
					sb.trackPos = sb.pos;
				}
				if ((fMask & 0x08 /* SIF_DISABLENOSCROLL */) !== 0) {
					sb.visible = true;
					sb.enabled = sb.max > sb.min && sb.page <= sb.max - sb.min;
				} else if ((fMask & (0x01 | 0x02)) !== 0) {
					sb.visible = sb.max > sb.min && (sb.page === 0 || sb.page <= sb.max - sb.min);
					sb.enabled = true;
				}
				this.emitWindowTree();
				this.returnStdcall(cpu, sb.pos >>> 0, 4);
				return;
			}

			case 'MsgWaitForMultipleObjects':
			case 'MsgWaitForMultipleObjectsEx': {
				const isEx = fn === 'MsgWaitForMultipleObjectsEx';
				const nCount = this.readArg(cpu, 0) >>> 0;
				const pHandles = this.readArg(cpu, 1);
				const dwMilliseconds = this.readArg(cpu, isEx ? 2 : 3) >>> 0;
				const dwWakeMask = this.readArg(cpu, isEx ? 3 : 4) >>> 0;
				this.pumpExpiredTimers();
				if (this.messageQueue.length > 0) {
					this.returnStdcall(cpu, nCount, 5);
					return;
				}
				// Check if any waited handle is already signaled (0ms poll) before low-priority WM_PAINT.
				if (pHandles !== 0 && nCount > 0 && nCount <= 64) {
					for (let i = 0; i < nCount; i++) {
						const h = this.mem.readU32(pHandles + i * 4);
						const w = await this.threads.waitForSingleObject(h, 0, this.threads.getCurrentTid());
						if (w === 0 /* WAIT_OBJECT_0 */) {
							this.returnStdcall(cpu, i, 5);
							return;
						}
					}
				}
				// Wake immediately if any visible window has a pending WM_PAINT and QS_PAINT is requested.
				if (dwWakeMask === 0 || (dwWakeMask & 0x0020 /* QS_PAINT */) !== 0) {
					for (const w of this.windows.values()) {
						if (w.visible && w.needsPaint && w.wndProc !== 0) {
							this.returnStdcall(cpu, nCount, 5);
							return;
						}
					}
				}
				if (
					dwMilliseconds > 0 &&
					this.interactiveMode &&
					(this.callbackDepth === 0 || (this.inCooperativeThread && this.callbackDepth === 1))
				) {
					const hasWin = [...this.windows.values()].some((w) => w.parentHwnd === 0 && (w.visible || dwMilliseconds === 0xffff_ffff));
					if (hasWin) {
						// Yield this frame with EIP still at the thunk so it re-enters on the next message/timer.
						this.ensureShellDesktopAndTaskbar();
						this.waitingForMessage = true;
						return;
					}
				}
				this.returnStdcall(cpu, 0x0000_0102, 5); // WAIT_TIMEOUT
				return;
			}

			case 'FindWindowA':
			case 'FindWindowW': {
				const isWide = fn === 'FindWindowW';
				const lpClass = this.readArg(cpu, 0);
				const lpTitle = this.readArg(cpu, 1);
				const wantClass = lpClass > 0xffff ? this.readStr(lpClass, isWide).toLowerCase() : null;
				const wantTitle = lpTitle !== 0 ? this.readStr(lpTitle, isWide).toLowerCase() : null;
				let found = 0;
				for (const w of this.windows.values()) {
					if (w.parentHwnd !== 0) continue;
					if (wantClass !== null && w.className.toLowerCase() !== wantClass) continue;
					if (wantTitle !== null && w.text.toLowerCase() !== wantTitle) continue;
					found = w.hwnd;
					break;
				}
				this.returnStdcall(cpu, found, 2);
				return;
			}

			case 'BeginDeferWindowPos': {
				this.returnStdcall(cpu, 0x000b_0001, 1);
				return;
			}

			case 'DeferWindowPos': {
				const hdwp = this.readArg(cpu, 0);
				const hwnd = this.readArg(cpu, 1);
				const x = this.readArg(cpu, 3) | 0;
				const y = this.readArg(cpu, 4) | 0;
				const cx = this.readArg(cpu, 5) | 0;
				const cy = this.readArg(cpu, 6) | 0;
				const uFlags = this.readArg(cpu, 7);
				const win = this.windows.get(hwnd);
				if (win) {
					const nx = (uFlags & 0x0002) !== 0 ? win.x : x; // SWP_NOMOVE
					const ny = (uFlags & 0x0002) !== 0 ? win.y : y;
					const nc = this.getWindowNonClientInsets(win);
					const ncW = nc.left + nc.right;
					const ncH = nc.top + nc.bottom;
					const nw = (uFlags & 0x0001) !== 0
						? win.width
						: Math.max(1, win.parentHwnd === 0 && cx > ncW ? cx - ncW : cx); // SWP_NOSIZE
					const nh = (uFlags & 0x0001) !== 0
						? win.height
						: Math.max(1, win.parentHwnd === 0 && cy > ncH ? cy - ncH : cy);
					const sizeChanged = nw !== win.width || nh !== win.height;
					const wasVisible = win.visible;
					if ((uFlags & 0x0001) === 0) win.hasExplicitSize = true;
					if ((uFlags & 0x0040) !== 0) { // SWP_SHOWWINDOW
						win.visible = true;
						win.style |= WS_VISIBLE;
					}
					if ((uFlags & 0x0080) !== 0) { // SWP_HIDEWINDOW
						win.visible = false;
						win.style &= ~WS_VISIBLE;
					}
					this.resizeWindowSurface(win, nx, ny, nw, nh);
					if (win.visible !== wasVisible && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, 0x0018 /* WM_SHOWWINDOW */, win.visible ? 1 : 0, 0);
					}
					if ((sizeChanged || (win.visible && !wasVisible)) && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						if (win.visible && !wasVisible) {
							win.needsPaint = true;
							win.dirty = true;
						}
						const lParam = ((nh & 0xffff) << 16) | (nw & 0xffff);
						await this.callbacks.onInvokeWndProc(win.wndProc, win.hwnd, WM_SIZE, 0, lParam >>> 0);
					}
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, hdwp || 0x000b_0001, 8);
				return;
			}

			case 'EndDeferWindowPos': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetDialogBaseUnits': {
				this.returnStdcall(cpu, (16 << 16) | 8, 0);
				return;
			}

			case 'GetClassInfoExA':
			case 'GetClassInfoExW': {
				const isWide = fn === 'GetClassInfoExW';
				const isX64 = this.isX64Cpu(cpu);
				const lpClassName = this.readArg(cpu, 1);
				const lpWndClassEx = this.readArg(cpu, 2);
				const clsName = lpClassName > 0xffff
					? this.readStr(lpClassName, isWide).toLowerCase()
					: (this.classAtoms.get(lpClassName & 0xffff) ?? `#${lpClassName & 0xffff}`);
				const cls = this.windowClasses.get(clsName);
				if (!cls) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpWndClassEx !== 0) {
					if (isX64) {
						this.mem.zero(lpWndClassEx, 80);
						this.mem.writeU32(lpWndClassEx + 0, 80);
						this.mem.writeU32(lpWndClassEx + 4, cls.style >>> 0);
						this.mem.writeU64(lpWndClassEx + 8, BigInt(cls.wndProc >>> 0));
						this.mem.writeU32(lpWndClassEx + 16, cls.cbClsExtra >>> 0);
						this.mem.writeU32(lpWndClassEx + 20, cls.cbWndExtra >>> 0);
						this.mem.writeU64(lpWndClassEx + 24, BigInt(this.mainModuleBase >>> 0));
						this.mem.writeU64(lpWndClassEx + 32, BigInt(cls.hIcon >>> 0));
						this.mem.writeU64(lpWndClassEx + 40, BigInt(cls.hCursor >>> 0));
						this.mem.writeU64(lpWndClassEx + 48, BigInt(cls.hBrush >>> 0));
						this.mem.writeU64(lpWndClassEx + 56, BigInt(typeof cls.menuName === 'number' ? cls.menuName >>> 0 : 0));
						this.mem.writeU64(lpWndClassEx + 64, BigInt(lpClassName >>> 0));
						this.mem.writeU64(lpWndClassEx + 72, BigInt(cls.hIcon >>> 0));
					} else {
						this.mem.zero(lpWndClassEx, 48);
						this.mem.writeU32(lpWndClassEx + 0, 48);
						this.mem.writeU32(lpWndClassEx + 4, cls.style >>> 0);
						this.mem.writeU32(lpWndClassEx + 8, cls.wndProc >>> 0);
						this.mem.writeU32(lpWndClassEx + 12, cls.cbClsExtra >>> 0);
						this.mem.writeU32(lpWndClassEx + 16, cls.cbWndExtra >>> 0);
						this.mem.writeU32(lpWndClassEx + 20, this.mainModuleBase >>> 0);
						this.mem.writeU32(lpWndClassEx + 24, cls.hIcon >>> 0);
						this.mem.writeU32(lpWndClassEx + 28, cls.hCursor >>> 0);
						this.mem.writeU32(lpWndClassEx + 32, cls.hBrush >>> 0);
						this.mem.writeU32(lpWndClassEx + 36, typeof cls.menuName === 'number' ? cls.menuName >>> 0 : 0);
						this.mem.writeU32(lpWndClassEx + 40, lpClassName >>> 0);
						this.mem.writeU32(lpWndClassEx + 44, cls.hIcon >>> 0);
					}
				}
				const atom = this.classNameToAtom.get(clsName) ?? 1;
				this.returnStdcall(cpu, atom, 3);
				return;
			}

			case 'GetCaretBlinkTime': {
				this.returnStdcall(cpu, 530, 0);
				return;
			}

			case 'GetLastInputInfo': {
				const plii = this.readArg(cpu, 0);
				if (plii !== 0) {
					this.mem.writeU32(plii + 4, (Date.now() - this.startTimeMs + this.virtualTimeOffsetMs) >>> 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'IsProcessDPIAware': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetClassInfoA':
			case 'GetClassInfoW': {
				const isWide = fn === 'GetClassInfoW';
				const lpClassName = this.readArg(cpu, 1);
				const lpWndClass = this.readArg(cpu, 2);
				const clsName = lpClassName > 0xffff
					? this.readStr(lpClassName, isWide).toLowerCase()
					: `#${lpClassName & 0xffff}`;
				const cls = this.windowClasses.get(clsName);
				if (!cls) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpWndClass !== 0) {
					this.mem.zero(lpWndClass, 40);
					this.mem.writeU32(lpWndClass + 0, cls.style >>> 0);
					this.mem.writeU32(lpWndClass + 4, cls.wndProc >>> 0);
					this.mem.writeU32(lpWndClass + 8, cls.cbClsExtra >>> 0);
					this.mem.writeU32(lpWndClass + 12, cls.cbWndExtra >>> 0);
					this.mem.writeU32(lpWndClass + 16, this.mainModuleBase >>> 0);
					this.mem.writeU32(lpWndClass + 20, cls.hIcon >>> 0);
					this.mem.writeU32(lpWndClass + 24, cls.hCursor >>> 0);
					this.mem.writeU32(lpWndClass + 28, cls.hBrush >>> 0);
					this.mem.writeU32(lpWndClass + 32, typeof cls.menuName === 'number' ? cls.menuName >>> 0 : 0);
					this.mem.writeU32(lpWndClass + 36, lpClassName >>> 0);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'SetParent': {
				const hChild = this.readArg(cpu, 0);
				const hNewParent = this.readArg(cpu, 1);
				const win = this.windows.get(hChild);
				const prev = win ? win.parentHwnd : 0;
				if (win) {
					win.parentHwnd = hNewParent;
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetTopWindow': {
				const hParent = this.readArg(cpu, 0);
				let first = 0;
				for (const w of this.windows.values()) {
					if (w.parentHwnd === hParent) {
						first = w.hwnd;
						break;
					}
				}
				this.returnStdcall(cpu, first, 1);
				return;
			}

			case 'ToUnicode':
			case 'ToUnicodeEx': {
				const argCount = fn === 'ToUnicodeEx' ? 7 : 6;
				const vk = this.readArg(cpu, 0) & 0xff;
				const lpKeyState = this.readArg(cpu, 2);
				const pwszBuff = this.readArg(cpu, 3);
				const cchBuff = this.readArg(cpu, 4) | 0;
				let shiftDown = false;
				let capsOn = false;
				if (lpKeyState !== 0) {
					const ksShift = this.mem.readU8(lpKeyState + 0x10) | this.mem.readU8(lpKeyState + 0xa0) | this.mem.readU8(lpKeyState + 0xa1);
					shiftDown = (ksShift & 0x80) !== 0;
					capsOn = (this.mem.readU8(lpKeyState + 0x14) & 0x01) !== 0;
				}
				const ch = translateVkToUsChar(vk, shiftDown, capsOn);
				let written = 0;
				if (pwszBuff !== 0 && cchBuff > 0 && ch !== null) {
					this.mem.writeU16(pwszBuff, ch.charCodeAt(0));
					if (cchBuff > 1) this.mem.writeU16(pwszBuff + 2, 0);
					written = 1;
				}
				this.returnStdcall(cpu, written, argCount);
				return;
			}

			case 'ToAscii':
			case 'ToAsciiEx': {
				const argCount = fn === 'ToAsciiEx' ? 6 : 5;
				const vk = this.readArg(cpu, 0) & 0xff;
				const lpKeyState = this.readArg(cpu, 2);
				const lpChar = this.readArg(cpu, 3);
				let shiftDown = false;
				let capsOn = false;
				if (lpKeyState !== 0) {
					const ksShift = this.mem.readU8(lpKeyState + 0x10) | this.mem.readU8(lpKeyState + 0xa0) | this.mem.readU8(lpKeyState + 0xa1);
					shiftDown = (ksShift & 0x80) !== 0;
					capsOn = (this.mem.readU8(lpKeyState + 0x14) & 0x01) !== 0;
				}
				const ch = translateVkToUsChar(vk, shiftDown, capsOn);
				let written = 0;
				if (lpChar !== 0 && ch !== null) {
					this.mem.writeU16(lpChar, ch.charCodeAt(0) & 0xff);
					written = 1;
				}
				this.returnStdcall(cpu, written, argCount);
				return;
			}

			case 'GetKeyboardType': {
				const typeFlag = this.readArg(cpu, 0) | 0;
				let val = 4; // Enhanced 101/102-key keyboard
				if (typeFlag === 1) val = 0; // OEM subtype
				else if (typeFlag === 2) val = 12; // 12 function keys
				this.returnStdcall(cpu, val, 1);
				return;
			}

			case 'GetWindow': {
				const hwnd = this.readArg(cpu, 0);
				const uCmd = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				let result = 0;
				if (uCmd === 5) {
					// GW_CHILD
					for (const w of this.windows.values()) {
						if (w.parentHwnd === hwnd) {
							result = w.hwnd;
							break;
						}
					}
				} else if (uCmd === 4) {
					// GW_OWNER
					result = win.parentHwnd;
				} else {
					const siblings = [...this.windows.values()].filter((w) => w.parentHwnd === win.parentHwnd);
					const idx = siblings.findIndex((w) => w.hwnd === hwnd);
					if (uCmd === 0 && siblings.length > 0) result = siblings[0].hwnd; // GW_HWNDFIRST
					else if (uCmd === 1 && siblings.length > 0) result = siblings[siblings.length - 1].hwnd; // GW_HWNDLAST
					else if (uCmd === 2 && idx >= 0 && idx + 1 < siblings.length) result = siblings[idx + 1].hwnd; // GW_HWNDNEXT
					else if (uCmd === 3 && idx > 0) result = siblings[idx - 1].hwnd; // GW_HWNDPREV
				}
				this.returnStdcall(cpu, result, 2);
				return;
			}

			case 'GetLastActivePopup': {
				this.returnStdcall(cpu, this.readArg(cpu, 0), 1);
				return;
			}

			case 'GetShellWindow': {
				this.returnStdcall(cpu, 0, 0);
				return;
			}

			case 'GetWindowThreadProcessId': {
				const lpdwPid = this.readArg(cpu, 1);
				if (lpdwPid !== 0) this.mem.writeU32(lpdwPid, this.pid);
				this.returnStdcall(cpu, this.tid, 2);
				return;
			}

			case 'GetDCEx': {
				const hwnd = this.readArg(cpu, 0);
				const win = hwnd !== 0 ? this.windows.get(hwnd) : this.windows.values().next().value;
				const hdc = win ? this.gdi.createWindowDc(win.hwnd, win.surface) : this.gdi.createCompatibleDc(0);
				this.returnStdcall(cpu, hdc, 3);
				return;
			}

			case 'GetUpdateRgn': {
				this.returnStdcall(cpu, 2, 3); // SIMPLEREGION
				return;
			}

			case 'GetMenuItemID': {
				const hmenu = this.readArg(cpu, 0);
				const nPos = this.readArg(cpu, 1) | 0;
				const menu = this.menus.get(hmenu);
				const item = menu && nPos >= 0 && nPos < menu.items.length ? menu.items[nPos] : null;
				this.returnStdcall(cpu, item ? (item.subMenu ? 0xffff_ffff : item.id >>> 0) : 0xffff_ffff, 2);
				return;
			}

			// wxWidgets (Audacity) reads every label back with GetMenuStringA when it builds its accelerators
			case 'GetMenuStringA':
			case 'GetMenuStringW': {
				const isWide = fn === 'GetMenuStringW';
				const it = this.findMenuItem(this.readArg(cpu, 0), this.readArg(cpu, 1), (this.readArg(cpu, 4) & 0x0400) !== 0); // MF_BYPOSITION
				const lpString = this.readArg(cpu, 2);
				const cchMax = this.readArg(cpu, 3) | 0;
				if (!it) {
					if (lpString !== 0 && cchMax > 0) this.writeStr(lpString, '', isWide, cchMax);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				// NULL buffer or cchMax 0 asks for the length only
				if (lpString === 0 || cchMax <= 0) {
					this.returnStdcall(cpu, it.text.length, 5);
					return;
				}
				const text = it.text.slice(0, cchMax - 1);
				this.writeStr(lpString, text, isWide, cchMax);
				this.returnStdcall(cpu, text.length, 5);
				return;
			}

			case 'GetMenuItemInfoA':
			case 'GetMenuItemInfoW': {
				const isWide = fn === 'GetMenuItemInfoW';
				const hmenu = this.readArg(cpu, 0);
				const itemId = this.readArg(cpu, 1);
				const fByPos = this.readArg(cpu, 2) !== 0;
				const lpmii = this.readArg(cpu, 3);
				if (lpmii === 0) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const it = this.findMenuItem(hmenu, itemId, fByPos);
				if (!it) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const fMask = this.mem.readU32(lpmii + 4);
				const STATE_MASK = 0x0003 | 0x0008 | 0x0080 | 0x1000;
				const TYPE_MASK = 0x0800 | 0x0200 | 0x0040 | 0x0020;
				if ((fMask & 0x0100) !== 0 || (fMask & 0x0010) !== 0) {
					// MIIM_FTYPE / MIIM_TYPE
					this.mem.writeU32(lpmii + 8, (it.flags & TYPE_MASK) >>> 0);
				}
				if ((fMask & 0x0001) !== 0) {
					// MIIM_STATE
					this.mem.writeU32(lpmii + 12, (it.flags & STATE_MASK) >>> 0);
				}
				if ((fMask & 0x0002) !== 0) this.mem.writeU32(lpmii + 16, it.id >>> 0); // MIIM_ID
				if ((fMask & 0x0004) !== 0) this.mem.writeU32(lpmii + 20, (it.subMenu ?? 0) >>> 0); // MIIM_SUBMENU
				if ((fMask & 0x0010) !== 0 || (fMask & 0x0040) !== 0) {
					// MIIM_TYPE / MIIM_STRING
					const dwTypeData = this.mem.readU32(lpmii + 36);
					const cch = this.mem.readU32(lpmii + 40);
					if (dwTypeData !== 0 && cch > 0) {
						this.writeStr(dwTypeData, it.text, isWide, cch);
					}
					this.mem.writeU32(lpmii + 40, it.text.length);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SetMenuItemInfoA':
			case 'SetMenuItemInfoW': {
				const isWide = fn === 'SetMenuItemInfoW';
				const hmenu = this.readArg(cpu, 0);
				const itemId = this.readArg(cpu, 1);
				const fByPos = this.readArg(cpu, 2) !== 0;
				const lpmii = this.readArg(cpu, 3);
				if (lpmii !== 0) {
					const it = this.findMenuItem(hmenu, itemId, fByPos);
					if (it) {
						const fMask = this.mem.readU32(lpmii + 4);
						const STATE_MASK = 0x0003 | 0x0008 | 0x0080 | 0x1000;
						const TYPE_MASK = 0x0800 | 0x0200 | 0x0040 | 0x0020;
						if ((fMask & 0x0100) !== 0 || (fMask & 0x0010) !== 0) {
							// MIIM_FTYPE / MIIM_TYPE
							const fType = this.mem.readU32(lpmii + 8);
							it.flags = (it.flags & ~TYPE_MASK) | (fType & TYPE_MASK);
						}
						if ((fMask & 0x0001) !== 0) {
							// MIIM_STATE
							const fState = this.mem.readU32(lpmii + 12);
							it.flags = (it.flags & ~STATE_MASK) | (fState & STATE_MASK);
						}
						if ((fMask & 0x0002) !== 0) it.id = this.mem.readU32(lpmii + 16);
						if ((fMask & 0x0004) !== 0) {
							const subMenu = this.mem.readU32(lpmii + 20);
							it.subMenu = subMenu;
							if (subMenu !== 0) it.flags |= 0x0010; // MF_POPUP
							else it.flags &= ~0x0010;
						}
						if ((fMask & 0x0010) !== 0 || (fMask & 0x0040) !== 0) {
							const dwTypeData = this.mem.readU32(lpmii + 36);
							if (dwTypeData !== 0) it.text = this.readStr(dwTypeData, isWide);
						}
						this.emitWindowTree();
					}
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'InsertMenuItemA':
			case 'InsertMenuItemW': {
				const isWide = fn === 'InsertMenuItemW';
				const hmenu = this.readArg(cpu, 0);
				const itemPos = this.readArg(cpu, 1);
				const fByPos = this.readArg(cpu, 2) !== 0;
				const lpmi = this.readArg(cpu, 3);
				const menu = this.menus.get(hmenu);
				if (menu && lpmi !== 0) {
					const fMask = this.mem.readU32(lpmi + 4);
					const STATE_MASK = 0x0003 | 0x0008 | 0x0080 | 0x1000;
					const TYPE_MASK = 0x0800 | 0x0200 | 0x0040 | 0x0020;
					let flags = 0;
					if ((fMask & 0x0100) !== 0 || (fMask & 0x0010) !== 0) {
						flags |= this.mem.readU32(lpmi + 8) & TYPE_MASK;
					}
					if ((fMask & 0x0001) !== 0) {
						flags |= this.mem.readU32(lpmi + 12) & STATE_MASK;
					}
					const wID = (fMask & 0x0002) !== 0 ? this.mem.readU32(lpmi + 16) : 0;
					const hSubMenu = (fMask & 0x0004) !== 0 ? this.mem.readU32(lpmi + 20) : 0;
					if (hSubMenu !== 0) flags |= 0x0010; // MF_POPUP
					const dwTypeData = this.mem.readU32(lpmi + 36);
					const text =
						((fMask & 0x0010) !== 0 || (fMask & 0x0040) !== 0) && dwTypeData !== 0
							? this.readStr(dwTypeData, isWide)
							: '';
					const entry = { id: wID, text, flags, subMenu: hSubMenu };
					if (fByPos && itemPos <= menu.items.length) {
						menu.items.splice(itemPos, 0, entry);
					} else if (!fByPos) {
						const idx = menu.items.findIndex((x) => x.id === itemPos);
						if (idx >= 0) menu.items.splice(idx, 0, entry);
						else menu.items.push(entry);
					} else {
						menu.items.push(entry);
					}
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SetMenuDefaultItem': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'CharLowerBuffA':
			case 'CharLowerBuffW':
			case 'CharUpperBuffA':
			case 'CharUpperBuffW': {
				const isWide = fn.endsWith('W');
				const isUpper = fn.startsWith('CharUpper');
				const lpBuf = this.readArg(cpu, 0);
				const cch = this.readArg(cpu, 1);
				if (lpBuf !== 0 && cch > 0) {
					for (let i = 0; i < cch; i++) {
						const ch = isWide ? this.mem.readU16(lpBuf + i * 2) : this.mem.readU8(lpBuf + i);
						const s = String.fromCharCode(ch);
						const out = (isUpper ? s.toUpperCase() : s.toLowerCase()).charCodeAt(0);
						if (isWide) this.mem.writeU16(lpBuf + i * 2, out);
						else this.mem.writeU8(lpBuf + i, out & 0xff);
					}
				}
				this.returnStdcall(cpu, cch, 2);
				return;
			}

			case 'IsCharAlphaNumericA':
			case 'IsCharAlphaNumericW': {
				const ch = String.fromCharCode(this.readArg(cpu, 0) & 0xffff);
				this.returnStdcall(cpu, /^[a-zA-Z0-9]$/.test(ch) ? 1 : 0, 1);
				return;
			}

			case 'GetMessagePos': {
				this.returnStdcall(cpu, (((this.cursorY & 0xffff) << 16) | (this.cursorX & 0xffff)) >>> 0, 0);
				return;
			}

			case 'CreateCaret': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'DestroyCaret': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'ShowCaret':
			case 'HideCaret': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetCaretPos': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'ScrollWindowEx': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const dx = this.readArg(cpu, 1) | 0;
				const dy = this.readArg(cpu, 2) | 0;
				const prcScroll = this.readArg(cpu, 3);
				const prcClip = this.readArg(cpu, 4);
				const prcUpdate = this.readArg(cpu, 6);
				const flags = this.readArg(cpu, 7);
				if (win) {
					const sr =
						prcScroll !== 0
							? {
									left: this.mem.readI32(prcScroll + 0),
									top: this.mem.readI32(prcScroll + 4),
									right: this.mem.readI32(prcScroll + 8),
									bottom: this.mem.readI32(prcScroll + 12),
								}
							: undefined;
					const cr =
						prcClip !== 0
							? {
									left: this.mem.readI32(prcClip + 0),
									top: this.mem.readI32(prcClip + 4),
									right: this.mem.readI32(prcClip + 8),
									bottom: this.mem.readI32(prcClip + 12),
								}
							: undefined;
					const upd = this.scrollSurfaceRect(win, dx, dy, sr, cr);
					if ((flags & 0x0001 /* SW_SCROLLCHILDREN */) !== 0) {
						for (const child of this.windows.values()) {
							if (child.parentHwnd === win.hwnd) {
								child.x += dx;
								child.y += dy;
							}
						}
						this.emitWindowTree();
					}
					if (prcUpdate !== 0) {
						this.mem.writeU32(prcUpdate + 0, upd.left >>> 0);
						this.mem.writeU32(prcUpdate + 4, upd.top >>> 0);
						this.mem.writeU32(prcUpdate + 8, upd.right >>> 0);
						this.mem.writeU32(prcUpdate + 12, upd.bottom >>> 0);
					}
					this.returnStdcall(cpu, 2, 8); // SIMPLEREGION
				} else {
					this.returnStdcall(cpu, 0, 8);
				}
				return;
			}

			case 'DrawAnimatedRects': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'MonitorFromRect':
			case 'MonitorFromWindow': {
				this.returnStdcall(cpu, 0x0001_0001, 2);
				return;
			}

			case 'MonitorFromPoint': {
				// POINT passed by value on x86 (x, y) + dwFlags = 3 dwords
				this.returnStdcall(cpu, 0x0001_0001, 3);
				return;
			}

			case 'GetMonitorInfoA':
			case 'GetMonitorInfoW': {
				const lpmi = this.readArg(cpu, 1);
				if (lpmi !== 0) {
					const cbSize = this.mem.readU32(lpmi);
					const workH = Math.max(200, this.screenHeight - this.getDefaultTaskbarHeight());
					// rcMonitor (offset 4..19)
					this.mem.writeU32(lpmi + 4, 0);
					this.mem.writeU32(lpmi + 8, 0);
					this.mem.writeU32(lpmi + 12, this.screenWidth >>> 0);
					this.mem.writeU32(lpmi + 16, this.screenHeight >>> 0);
					// rcWork (offset 20..35)
					this.mem.writeU32(lpmi + 20, 0);
					this.mem.writeU32(lpmi + 24, 0);
					this.mem.writeU32(lpmi + 28, this.screenWidth >>> 0);
					this.mem.writeU32(lpmi + 32, workH >>> 0);
					// dwFlags = MONITORINFOF_PRIMARY (offset 36)
					this.mem.writeU32(lpmi + 36, 1);
					// szDevice in MONITORINFOEX (offset 40)
					if (cbSize >= 72) {
						this.writeStr(lpmi + 40, '\\\\.\\DISPLAY1', fn === 'GetMonitorInfoW', 32);
					}
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'EnumDisplaySettingsA':
			case 'EnumDisplaySettingsW': {
				const isWide = fn === 'EnumDisplaySettingsW';
				const iModeNum = this.readArg(cpu, 1) >>> 0;
				const lpDevMode = this.readArg(cpu, 2);
				if (lpDevMode !== 0 && (iModeNum === 0xffff_ffff || iModeNum === 0xffff_fffe || iModeNum === 0)) {
					// DEVMODEW: dmSize at +68, dmFields at +72, dmBitsPerPel at +168,
					// dmPelsWidth at +172, dmPelsHeight at +176, dmDisplayFrequency at +184
					// DEVMODEA: dmSize at +36, dmFields at +40, dmBitsPerPel at +104,
					// dmPelsWidth at +108, dmPelsHeight at +112, dmDisplayFrequency at +120
					if (isWide) {
						this.writeStr(lpDevMode, 'DISPLAY', true, 32);
						this.mem.writeU16(lpDevMode + 68, 220);
						this.mem.writeU32(lpDevMode + 72, 0x005c_0000); // DM_BITSPERPEL|DM_PELSWIDTH|DM_PELSHEIGHT|DM_DISPLAYFREQUENCY
						this.mem.writeU32(lpDevMode + 168, 32);
						this.mem.writeU32(lpDevMode + 172, this.screenWidth >>> 0);
						this.mem.writeU32(lpDevMode + 176, this.screenHeight >>> 0);
						this.mem.writeU32(lpDevMode + 184, 60);
					} else {
						this.writeStr(lpDevMode, 'DISPLAY', false, 32);
						this.mem.writeU16(lpDevMode + 36, 156);
						this.mem.writeU32(lpDevMode + 40, 0x005c_0000);
						this.mem.writeU32(lpDevMode + 104, 32);
						this.mem.writeU32(lpDevMode + 108, this.screenWidth >>> 0);
						this.mem.writeU32(lpDevMode + 112, this.screenHeight >>> 0);
						this.mem.writeU32(lpDevMode + 120, 60);
					}
					this.returnStdcall(cpu, 1, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'EnumDisplayDevicesA':
			case 'EnumDisplayDevicesW': {
				const isWide = fn === 'EnumDisplayDevicesW';
				const iDevNum = this.readArg(cpu, 1) >>> 0;
				const lpDisplayDevice = this.readArg(cpu, 2);
				if (iDevNum === 0 && lpDisplayDevice !== 0) {
					if (isWide) {
						// DISPLAY_DEVICEW: cb (4), DeviceName[32] (+4), DeviceString[128] (+68), StateFlags (+324)
						this.writeStr(lpDisplayDevice + 4, '\\\\.\\DISPLAY1', true, 32);
						this.writeStr(lpDisplayDevice + 68, 'vibeOS Display Adapter', true, 128);
						this.mem.writeU32(lpDisplayDevice + 324, 0x0000_0005); // ATTACHED_TO_DESKTOP | PRIMARY_DEVICE
					} else {
						// DISPLAY_DEVICEA: cb (4), DeviceName[32] (+4), DeviceString[128] (+36), StateFlags (+164)
						this.writeStr(lpDisplayDevice + 4, '\\\\.\\DISPLAY1', false, 32);
						this.writeStr(lpDisplayDevice + 36, 'vibeOS Display Adapter', false, 128);
						this.mem.writeU32(lpDisplayDevice + 164, 0x0000_0005);
					}
					this.returnStdcall(cpu, 1, 4);
					return;
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'EnumDisplayMonitors': {
				const hdc = this.readArg(cpu, 0);
				const lpfnEnum = this.readArg(cpu, 2);
				const dwData = this.readArg(cpu, 3);
				if (lpfnEnum !== 0) {
					const rectAddr = this.mem.heapAlloc(16, true);
					if (rectAddr !== 0) {
						this.mem.writeU32(rectAddr + 0, 0);
						this.mem.writeU32(rectAddr + 4, 0);
						this.mem.writeU32(rectAddr + 8, this.screenWidth >>> 0);
						this.mem.writeU32(rectAddr + 12, this.screenHeight >>> 0);
					}
					await cpu.callGuestStdcallAsync(
						lpfnEnum,
						[0x0001_0001, hdc, rectAddr, dwData],
						async (addr) => {
							if (!this.tryDispatchSync(cpu, addr)) {
								await this.dispatch(cpu, addr);
							}
						},
						200_000,
					);
					if (rectAddr !== 0) this.mem.heapFree(rectAddr);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'EnumWindows': {
				const lpEnumFunc = this.readArg(cpu, 0);
				const lParam = this.readArg(cpu, 1);
				if (lpEnumFunc !== 0) {
					const topLevels: number[] = [];
					for (const w of this.windows.values()) {
						if (w.parentHwnd === 0) topLevels.push(w.hwnd);
					}
					for (const hwnd of topLevels) {
						const cont = this.callbacks.onInvokeStdcall
							? await this.callbacks.onInvokeStdcall(lpEnumFunc, [hwnd, lParam])
							: await cpu.callGuestStdcallAsync(
								lpEnumFunc,
								[hwnd, lParam],
								async (addr) => {
									await this.dispatch(cpu, addr);
								},
								200_000,
							);
						if (cont === 0) break;
					}
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'EnumWindowStationsA':
			case 'EnumWindowStationsW': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'EnumDesktopsA':
			case 'EnumDesktopsW': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetProcessWindowStation': {
				this.returnStdcall(cpu, this.windowStations.getProcessWindowStation(), 0);
				return;
			}

			case 'SetProcessWindowStation': {
				const hWinSta = this.readArg(cpu, 0) >>> 0;
				const ok = this.windowStations.setProcessWindowStation(hWinSta);
				if (!ok) this.mem.setLastError(6); // ERROR_INVALID_HANDLE
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'CloseWindowStation': {
				const hWinSta = this.readArg(cpu, 0) >>> 0;
				const ok = this.windowStations.closeWindowStation(hWinSta);
				if (!ok) this.mem.setLastError(6);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'CreateWindowStationA':
			case 'CreateWindowStationW': {
				const isWide = fn === 'CreateWindowStationW';
				const namePtr = this.readArg(cpu, 0);
				const flags = this.readArg(cpu, 1) >>> 0;
				const access = this.readArg(cpu, 2) >>> 0;
				const name = namePtr !== 0 ? this.readStr(namePtr, isWide) : '';
				const handle = this.windowStations.createWindowStation(name, flags, access);
				this.returnStdcall(cpu, handle, 4);
				return;
			}

			case 'OpenWindowStationA':
			case 'OpenWindowStationW': {
				const isWide = fn === 'OpenWindowStationW';
				const namePtr = this.readArg(cpu, 0);
				const access = this.readArg(cpu, 2) >>> 0;
				const name = namePtr !== 0 ? this.readStr(namePtr, isWide) : 'WinSta0';
				const handle = this.windowStations.openWindowStation(name, access);
				if (handle === null) {
					this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				this.returnStdcall(cpu, handle, 3);
				return;
			}

			case 'OpenInputDesktop': {
				const flags = this.readArg(cpu, 0) >>> 0;
				const inherit = this.readArg(cpu, 1) !== 0;
				const access = this.readArg(cpu, 2) >>> 0;
				const handle = this.windowStations.openInputDesktop(flags, inherit, access);
				this.returnStdcall(cpu, handle, 3);
				return;
			}

			case 'CreateDesktopA':
			case 'CreateDesktopW': {
				const isWide = fn === 'CreateDesktopW';
				const namePtr = this.readArg(cpu, 0);
				const flags = this.readArg(cpu, 3) >>> 0;
				const access = this.readArg(cpu, 4) >>> 0;
				const name = namePtr !== 0 ? this.readStr(namePtr, isWide) : 'Default';
				const handle = this.windowStations.createDesktop(name, undefined, flags, access);
				this.returnStdcall(cpu, handle, 6);
				return;
			}

			case 'OpenDesktopA':
			case 'OpenDesktopW': {
				const isWide = fn === 'OpenDesktopW';
				const namePtr = this.readArg(cpu, 0);
				const access = this.readArg(cpu, 3) >>> 0;
				const name = namePtr !== 0 ? this.readStr(namePtr, isWide) : 'Default';
				const handle = this.windowStations.openDesktop(name, undefined, access);
				if (handle === null) {
					this.mem.setLastError(2);
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				this.returnStdcall(cpu, handle, 4);
				return;
			}

			case 'SwitchDesktop': {
				const hDesktop = this.readArg(cpu, 0) >>> 0;
				const ok = this.windowStations.switchDesktop(hDesktop);
				if (!ok) this.mem.setLastError(6);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'SetThreadDesktop': {
				const hDesktop = this.readArg(cpu, 0) >>> 0;
				const ok = this.windowStations.setThreadDesktop(this.tid, hDesktop);
				if (!ok) this.mem.setLastError(6);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'GetThreadDesktop': {
				const threadId = this.readArg(cpu, 0) >>> 0;
				const handle = this.windowStations.getThreadDesktop(threadId || this.tid);
				this.returnStdcall(cpu, handle, 1);
				return;
			}

			case 'CloseDesktop': {
				const hDesktop = this.readArg(cpu, 0) >>> 0;
				const ok = this.windowStations.closeDesktop(hDesktop);
				if (!ok) this.mem.setLastError(6);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'AllowSetForegroundWindow':
			case 'OpenIcon': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetUserObjectInformationA':
			case 'GetUserObjectInformationW': {
				const isWide = fn === 'GetUserObjectInformationW';
				const hObj = this.readArg(cpu, 0) >>> 0;
				const nIndex = this.readArg(cpu, 1) >>> 0;
				const buf = this.readArg(cpu, 2);
				const len = this.readArg(cpu, 3) >>> 0;
				const neededPtr = this.readArg(cpu, 4);
				const info = this.windowStations.getObjectInfo(hObj);
				if (!info) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				if (nIndex === UOI_FLAGS) {
					const bytesNeeded = 12; // USEROBJECTFLAGS { BOOL fInherit; BOOL fReserved; DWORD dwFlags; }
					if (neededPtr !== 0) this.mem.writeU32(neededPtr, bytesNeeded);
					if (buf === 0 || len < bytesNeeded) {
						this.mem.setLastError(122);
						this.returnStdcall(cpu, 0, 5);
						return;
					}
					this.mem.writeU32(buf, 0);
					this.mem.writeU32(buf + 4, 0);
					this.mem.writeU32(buf + 8, info.flags >>> 0);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (nIndex === UOI_NAME || nIndex === UOI_TYPE) {
					const text = nIndex === UOI_NAME ? info.name : info.typeName;
					const bytesNeeded = (text.length + 1) * (isWide ? 2 : 1);
					if (neededPtr !== 0) this.mem.writeU32(neededPtr, bytesNeeded);
					if (buf === 0 || len < bytesNeeded) {
						this.mem.setLastError(122);
						this.returnStdcall(cpu, 0, 5);
						return;
					}
					this.writeStr(buf, text, isWide, Math.floor(len / (isWide ? 2 : 1)));
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (nIndex === UOI_USER_SID) {
					// Binary NT SID S-1-5-21-3623811015-3361044348-30300820-1001 (28 bytes)
					const sidBytes = new Uint8Array(28);
					sidBytes[0] = 1; // Revision
					sidBytes[1] = 5; // SubAuthorityCount
					sidBytes[7] = 5; // NT Authority
					const dv = new DataView(sidBytes.buffer);
					dv.setUint32(8, 21, true);
					dv.setUint32(12, 3623811015, true);
					dv.setUint32(16, 3361044348, true);
					dv.setUint32(20, 30300820, true);
					dv.setUint32(24, 1001, true);
					if (neededPtr !== 0) this.mem.writeU32(neededPtr, sidBytes.length);
					if (buf === 0 || len < sidBytes.length) {
						this.mem.setLastError(122);
						this.returnStdcall(cpu, 0, 5);
						return;
					}
					this.mem.writeBytes(buf, sidBytes);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (nIndex === UOI_HEAPSIZE || nIndex === UOI_IO) {
					const bytesNeeded = 4;
					if (neededPtr !== 0) this.mem.writeU32(neededPtr, bytesNeeded);
					if (buf === 0 || len < bytesNeeded) {
						this.mem.setLastError(122);
						this.returnStdcall(cpu, 0, 5);
						return;
					}
					this.mem.writeU32(
						buf,
						nIndex === UOI_HEAPSIZE ? info.heapSizeKb >>> 0 : info.isInputOutput ? 1 : 0,
					);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				this.mem.setLastError(87); // ERROR_INVALID_PARAMETER
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'SetUserObjectInformationA':
			case 'SetUserObjectInformationW': {
				const hObj = this.readArg(cpu, 0) >>> 0;
				const nIndex = this.readArg(cpu, 1) >>> 0;
				const pvInfo = this.readArg(cpu, 2);
				const len = this.readArg(cpu, 3) >>> 0;
				if (nIndex === UOI_FLAGS && pvInfo !== 0 && len >= 12) {
					const flags = this.mem.readU32(pvInfo + 8);
					const ok = this.windowStations.setObjectFlags(hObj, flags);
					if (!ok) this.mem.setLastError(6);
					this.returnStdcall(cpu, ok ? 1 : 0, 4);
					return;
				}
				const ok = this.windowStations.getObjectInfo(hObj) !== null;
				if (!ok) this.mem.setLastError(6);
				this.returnStdcall(cpu, ok ? 1 : 0, 4);
				return;
			}

			case 'LockWorkStation': {
				this.callbacks.onLockWorkStation?.();
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'ShutdownBlockReasonCreate': {
				const hwnd = this.readArg(cpu, 0) >>> 0;
				const reasonPtr = this.readArg(cpu, 1);
				const reason = reasonPtr !== 0 ? this.readStr(reasonPtr, true) : '';
				this.shutdownBlockReasons.set(hwnd, reason);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'ShutdownBlockReasonDestroy': {
				const hwnd = this.readArg(cpu, 0) >>> 0;
				this.shutdownBlockReasons.delete(hwnd);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'ShutdownBlockReasonQuery': {
				const hwnd = this.readArg(cpu, 0) >>> 0;
				const bufPtr = this.readArg(cpu, 1);
				const cchPtr = this.readArg(cpu, 2);
				const reason = this.shutdownBlockReasons.get(hwnd);
				if (reason === undefined) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				const neededChars = reason.length + 1;
				if (cchPtr !== 0) {
					const cap = this.mem.readU32(cchPtr);
					this.mem.writeU32(cchPtr, neededChars);
					if (bufPtr !== 0 && cap >= neededChars) {
						this.writeStr(bufPtr, reason, true, cap);
					} else if (bufPtr !== 0) {
						this.mem.setLastError(122);
						this.returnStdcall(cpu, 0, 3);
						return;
					}
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'ShowWindowAsync': {
				const hwnd = this.readArg(cpu, 0);
				const nCmdShow = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					const wasVisible = win.visible;
					win.visible = nCmdShow !== 0;
					if (win.visible) win.style |= WS_VISIBLE;
					else win.style &= ~WS_VISIBLE;
					if (win.visible !== wasVisible) this.emitWindowTree();
					this.returnStdcall(cpu, wasVisible ? 1 : 0, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'SwitchToThisWindow': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'CascadeWindows':
			case 'TileWindows': {
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'EndTask': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'IsHungAppWindow': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'InternalGetWindowText': {
				const hwnd = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				const maxChars = this.readArg(cpu, 2) | 0;
				const win = this.windows.get(hwnd);
				if (!win || lpBuf === 0 || maxChars <= 0) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				const written = this.writeStr(lpBuf, win.text, true, maxChars);
				this.returnStdcall(cpu, written, 3);
				return;
			}

			case 'GetGuiResources': {
				this.returnStdcall(cpu, 16, 2);
				return;
			}

			case 'PostThreadMessageA':
			case 'PostThreadMessageW': {
				this.messageQueue.push({
					hwnd: 0,
					message: this.readArg(cpu, 1),
					wParam: this.readArg(cpu, 2),
					lParam: this.readArg(cpu, 3),
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				});
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SendMessageTimeoutA':
			case 'SendMessageTimeoutW': {
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const lpdwResult = this.readArg(cpu, 6);
				const win = this.windows.get(hwnd);
				let res = 0;
				if (win && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, msg, wParam, lParam);
				}
				if (lpdwResult !== 0) this.mem.writeU32(lpdwResult, res >>> 0);
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			case 'SetWindowRgn': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'SendInput': {
				const cInputs = this.readArg(cpu, 0) >>> 0;
				this.returnStdcall(cpu, cInputs, 3);
				return;
			}

			case 'ActivateKeyboardLayout': {
				const hkl = this.readArg(cpu, 0) >>> 0;
				this.returnStdcall(cpu, hkl, 2);
				return;
			}

			case 'ChildWindowFromPointEx': {
				// POINT is passed by value (2 dwords) => 4 stack dwords total
				const hwndParent = this.readArg(cpu, 0);
				const px = this.readArg(cpu, 1) | 0;
				const py = this.readArg(cpu, 2) | 0;
				const flags = this.readArg(cpu, 3) >>> 0;
				let hit = hwndParent;
				for (const w of this.windows.values()) {
					if (w.parentHwnd !== hwndParent) continue;
					if ((flags & 1) !== 0 && !w.visible) continue; // CWP_SKIPINVISIBLE
					if ((flags & 2) !== 0 && !w.enabled) continue; // CWP_SKIPDISABLED
					if (px >= w.x && px < w.x + w.width && py >= w.y && py < w.y + w.height) {
						hit = w.hwnd;
					}
				}
				this.returnStdcall(cpu, hit, 4);
				return;
			}

			case 'GetClassNameA':
			case 'GetClassNameW': {
				const isWide = fn === 'GetClassNameW';
				const hwnd = this.readArg(cpu, 0);
				const lpClassName = this.readArg(cpu, 1);
				const nMaxCount = this.readArg(cpu, 2) | 0;
				const win = this.windows.get(hwnd);
				if (win && lpClassName !== 0 && nMaxCount > 0) {
					const written = this.writeStr(lpClassName, win.className, isWide, nMaxCount);
					this.returnStdcall(cpu, written, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'GetUpdateRect': {
				const hwnd = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && win.needsPaint) {
					if (lpRect !== 0) {
						this.mem.writeU32(lpRect + 0, 0);
						this.mem.writeU32(lpRect + 4, 0);
						this.mem.writeU32(lpRect + 8, win.width >>> 0);
						this.mem.writeU32(lpRect + 12, win.height >>> 0);
					}
					this.returnStdcall(cpu, 1, 3);
				} else {
					if (lpRect !== 0) {
						this.mem.writeU32(lpRect + 0, 0);
						this.mem.writeU32(lpRect + 4, 0);
						this.mem.writeU32(lpRect + 8, 0);
						this.mem.writeU32(lpRect + 12, 0);
					}
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'GetScrollInfo': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const nBar = this.readArg(cpu, 1) | 0;
				const lpsi = this.readArg(cpu, 2);
				if (win && lpsi !== 0) {
					const sb = this.getScrollBarState(win, nBar);
					const fMask = this.mem.readU32(lpsi + 4);
					if (fMask === 0 || (fMask & 0x01 /* SIF_RANGE */) !== 0) {
						this.mem.writeU32(lpsi + 8, sb.min >>> 0);
						this.mem.writeU32(lpsi + 12, sb.max >>> 0);
					}
					if (fMask === 0 || (fMask & 0x02 /* SIF_PAGE */) !== 0) {
						this.mem.writeU32(lpsi + 16, sb.page >>> 0);
					}
					if (fMask === 0 || (fMask & 0x04 /* SIF_POS */) !== 0) {
						this.mem.writeU32(lpsi + 20, sb.pos >>> 0);
					}
					if (fMask === 0 || (fMask & 0x10 /* SIF_TRACKPOS */) !== 0) {
						this.mem.writeU32(lpsi + 24, sb.trackPos >>> 0);
					}
					this.returnStdcall(cpu, 1, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'ShowScrollBar': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const wBar = this.readArg(cpu, 1) | 0;
				const bShow = this.readArg(cpu, 2) !== 0;
				if (win) {
					const si = this.ensureScrollInfo(win);
					if (wBar === 3 /* SB_BOTH */) {
						si.horz.visible = bShow;
						si.vert.visible = bShow;
					} else {
						this.getScrollBarState(win, wBar).visible = bShow;
					}
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'EnableScrollBar': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const wSBflags = this.readArg(cpu, 1) | 0;
				const wArrows = this.readArg(cpu, 2) | 0;
				if (win) {
					const enabled = wArrows !== 3 /* ESB_DISABLE_BOTH */;
					const si = this.ensureScrollInfo(win);
					if (wSBflags === 3 /* SB_BOTH */) {
						si.horz.enabled = enabled;
						si.vert.enabled = enabled;
					} else {
						this.getScrollBarState(win, wSBflags).enabled = enabled;
					}
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'ScrollWindow': {
				const win = this.windows.get(this.readArg(cpu, 0));
				const dx = this.readArg(cpu, 1) | 0;
				const dy = this.readArg(cpu, 2) | 0;
				const lpRect = this.readArg(cpu, 3);
				const lpClipRect = this.readArg(cpu, 4);
				if (win) {
					const sr =
						lpRect !== 0
							? {
									left: this.mem.readI32(lpRect + 0),
									top: this.mem.readI32(lpRect + 4),
									right: this.mem.readI32(lpRect + 8),
									bottom: this.mem.readI32(lpRect + 12),
								}
							: undefined;
					const cr =
						lpClipRect !== 0
							? {
									left: this.mem.readI32(lpClipRect + 0),
									top: this.mem.readI32(lpClipRect + 4),
									right: this.mem.readI32(lpClipRect + 8),
									bottom: this.mem.readI32(lpClipRect + 12),
								}
							: undefined;
					this.scrollSurfaceRect(win, dx, dy, sr, cr);
					this.returnStdcall(cpu, 1, 5);
				} else {
					this.returnStdcall(cpu, 0, 5);
				}
				return;
			}

			case 'WindowFromPoint': {
				// POINT is passed by value (2 dwords)
				const px = this.readArg(cpu, 0) | 0;
				const py = this.readArg(cpu, 1) | 0;
				let hit = 0;
				for (const w of this.windows.values()) {
					if (!w.visible) continue;
					const origin = this.getWindowScreenOrigin(w);
					const nc = this.getWindowNonClientInsets(w);
					const right = origin.x + nc.left + w.width + nc.right;
					const bottom = origin.y + nc.top + w.height + nc.bottom;
					if (px >= origin.x && px < right && py >= origin.y && py < bottom) {
						hit = w.hwnd;
					}
				}
				this.returnStdcall(cpu, hit, 2);
				return;
			}

			case 'ExitWindowsEx': {
				const uFlags = this.readArg(cpu, 0) >>> 0;
				this.callbacks.onShutdown?.(uFlags);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetPropA':
			case 'SetPropW': {
				const isWide = fn === 'SetPropW';
				const hwnd = this.readArg(cpu, 0) >>> 0;
				const keyArg = this.readArg(cpu, 1) >>> 0;
				const data = this.readArg(cpu, 2) >>> 0;
				const propKey = keyArg < 0x10000 ? `#${keyArg}` : this.readStr(keyArg, isWide).toLowerCase();
				let map = this.windowProps.get(hwnd);
				if (!map) {
					map = new Map<string, number>();
					this.windowProps.set(hwnd, map);
				}
				map.set(propKey, data);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetPropA':
			case 'GetPropW': {
				const isWide = fn === 'GetPropW';
				const hwnd = this.readArg(cpu, 0) >>> 0;
				const keyArg = this.readArg(cpu, 1) >>> 0;
				const propKey = keyArg < 0x10000 ? `#${keyArg}` : this.readStr(keyArg, isWide).toLowerCase();
				const val = this.windowProps.get(hwnd)?.get(propKey) ?? 0;
				this.returnStdcall(cpu, val >>> 0, 2);
				return;
			}

			case 'RemovePropA':
			case 'RemovePropW': {
				const isWide = fn === 'RemovePropW';
				const hwnd = this.readArg(cpu, 0) >>> 0;
				const keyArg = this.readArg(cpu, 1) >>> 0;
				const propKey = keyArg < 0x10000 ? `#${keyArg}` : this.readStr(keyArg, isWide).toLowerCase();
				const map = this.windowProps.get(hwnd);
				const prev = map?.get(propKey) ?? 0;
				map?.delete(propKey);
				this.returnStdcall(cpu, prev >>> 0, 2);
				return;
			}

			case 'GetAncestor': {
				const hwnd = this.readArg(cpu, 0) >>> 0;
				const gaFlags = this.readArg(cpu, 1) >>> 0;
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				if (gaFlags === 1 /* GA_PARENT */) {
					this.returnStdcall(cpu, win.parentHwnd >>> 0, 2);
					return;
				}
				// GA_ROOT (2) or GA_ROOTOWNER (3)
				let cur = win;
				let guard = 0;
				while (cur.parentHwnd !== 0 && guard++ < 64) {
					const parent = this.windows.get(cur.parentHwnd);
					if (!parent) break;
					cur = parent;
				}
				this.returnStdcall(cpu, cur.hwnd >>> 0, 2);
				return;
			}

			case 'Ordinal#2005': {
				// Windows 10 user32 private shell window hook registration (1 stdcall arg: HWND) -> TRUE
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'Ordinal#2522': {
				// Windows 10/11 user32 private shell window registration (1 stdcall arg: HWND) -> TRUE
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'Ordinal#2530': {
				// Windows 8.1 user32!WaitMessageEx(dwWakeMask, dwFlags) -> 2 stdcall args
				this.pumpExpiredTimers();
				if (this.messageQueue.length === 0) {
					const hasPendingPaint = [...this.windows.values()].some((w) => w.visible && w.needsPaint && w.wndProc !== 0);
					if (
						!hasPendingPaint &&
						this.interactiveMode &&
						(this.callbackDepth === 0 || (this.inCooperativeThread && this.callbackDepth === 1))
					) {
						this.ensureShellDesktopAndTaskbar();
						this.waitingForMessage = true;
						return;
					}
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'Ordinal#2574': {
				// Windows 10 user32 private window check (1 stdcall arg: HWND) -> FALSE
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Ordinal#2611': {
				// Windows 10 user32 private shell registration (3 stdcall args) -> TRUE
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'EnableMouseInPointer': {
				// BOOL EnableMouseInPointer(BOOL fEnable) -> TRUE
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetWindowCompositionAttribute': {
				// BOOL SetWindowCompositionAttribute(HWND hwnd, WINDOWCOMPOSITIONATTRIBDATA *pAttrData) -> TRUE
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetDpiForWindow': {
				// UINT GetDpiForWindow(HWND hwnd) -> 96 DPI
				this.returnStdcall(cpu, 96, 1);
				return;
			}

			case 'GetWindowBand': {
				// BOOL GetWindowBand(HWND hwnd, PDWORD pdwBand) -> TRUE, ZBID_DESKTOP (1)
				const pdwBand = this.readArg(cpu, 1);
				if (pdwBand !== 0) this.mem.writeU32(pdwBand, 1);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			default:
				if (fn.startsWith('Rtl')) {
					const rtlArgs = [
						this.readArg(cpu, 0),
						this.readArg(cpu, 1),
						this.readArg(cpu, 2),
						this.readArg(cpu, 3),
						this.readArg(cpu, 4),
						this.readArg(cpu, 5),
						this.readArg(cpu, 6),
						this.readArg(cpu, 7),
					];
					const rtlRes = tryDispatchRtl(fn, rtlArgs, this.ntdllRtl);
					if (rtlRes) {
						this.returnStdcall(cpu, rtlRes.returnValue, rtlRes.stackBytes >>> 2);
						return;
					}
				}
				if (allowUnhandled) {
					this.lastDispatchHandled = false;
					return;
				}
				if (
					tryDispatchExplorerDll(
						'user32.dll',
						fn,
						cpu,
						this.mem,
						this.boundReadArg,
						this.boundReturnStdcall,
					)
				) {
					return;
				}
				if (this.tryCatalogFallback(cpu, 'user32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'user32.dll', fn);
		}
	}

	private computeNonClientInsets(
		style: number,
		hasMenu: boolean,
		isChild: boolean,
	): { left: number; top: number; right: number; bottom: number } {
		if (isChild) {
			return { left: 0, top: 0, right: 0, bottom: 0 };
		}
		const ncm = WIN32_NC_METRICS[this.compatProfile];
		const hasCaption = (style & WS_CAPTION) === WS_CAPTION;
		const hasThickFrame = (style & WS_THICKFRAME) !== 0;
		const hasDlgFrame = (style & WS_DLGFRAME) !== 0;
		const hasBorder = (style & WS_BORDER) !== 0;
		// a caption implies the dialog frame; a sizing frame adds iBorderWidth on top of it
		const cxFrame = hasThickFrame ? ncm.borderWidth + ncm.dlgFrame : hasDlgFrame ? ncm.dlgFrame : hasBorder ? 1 : 0;
		const cyFrame = cxFrame;
		const cyCaption = hasCaption ? ncm.captionHeight + 1 : 0;
		const cyMenu = hasMenu ? ncm.menuHeight + 1 : 0;
		return {
			left: cxFrame,
			top: cyFrame + cyCaption + cyMenu,
			right: cxFrame,
			bottom: cyFrame,
		};
	}

	private getWindowNonClientInsets(win: GuestWindow): { left: number; top: number; right: number; bottom: number } {
		return this.computeNonClientInsets(win.style, win.hMenu !== 0, win.parentHwnd !== 0);
	}

	private getWindowScreenOrigin(win: GuestWindow, depth = 0): { x: number; y: number } {
		if (win.parentHwnd === 0 || depth >= 32) {
			return { x: win.x, y: win.y };
		}
		const parent = this.windows.get(win.parentHwnd);
		if (!parent) {
			return { x: win.x, y: win.y };
		}
		const parentClient = this.getClientScreenOrigin(parent, depth + 1);
		return { x: parentClient.x + win.x, y: parentClient.y + win.y };
	}

	private getClientScreenOrigin(win: GuestWindow, depth = 0): { x: number; y: number } {
		const origin = this.getWindowScreenOrigin(win, depth);
		const nc = this.getWindowNonClientInsets(win);
		return { x: origin.x + nc.left, y: origin.y + nc.top };
	}

	private defaultWindowProc(hwnd: number, msg: number, wParam: number, lParam: number, isWide: boolean): number {
		let ret = 0;
		if (msg === WM_CLOSE) {
			this.destroyWindowTree(hwnd);
		} else if (msg === 0x0104 /* WM_SYSKEYDOWN */) {
			// Alt+F4 closes the top-level window through WM_SYSCOMMAND, so apps that
			// filter SC_CLOSE see it as they do for the caption button
			if ((wParam & 0xff) === 0x73 /* VK_F4 */ && (lParam & 0x2000_0000) !== 0) {
				this.postSysCommand(this.getTopLevelAncestor(hwnd), 0xf060 /* SC_CLOSE */, 0);
			}
		} else if (msg === 0x0105 /* WM_SYSKEYUP */) {
			const vk = wParam & 0xff;
			if ((vk === 0x12 /* VK_MENU */ || vk === 0x79 /* VK_F10 */) && this.altTapVk === vk) {
				this.altTapVk = 0;
				this.postSysCommand(this.getTopLevelAncestor(hwnd), 0xf100 /* SC_KEYMENU */, 0);
			}
		} else if (msg === 0x0106 /* WM_SYSCHAR */) {
			// Alt+letter opens the menu with that mnemonic, Alt+Space the window menu
			this.altTapVk = 0;
			if ((wParam & 0xffff) !== 0x0d) {
				this.postSysCommand(this.getTopLevelAncestor(hwnd), 0xf100 /* SC_KEYMENU */, wParam & 0xffff);
			}
		} else if (msg === WM_SYSCOMMAND) {
			ret = this.defaultSysCommand(hwnd, wParam, lParam);
		} else if (msg === WM_RBUTTONUP) {
			const win = this.windows.get(hwnd);
			if (win) {
				const origin = this.getClientScreenOrigin(win);
				const localX = (lParam << 16) >> 16;
				const localY = (lParam >> 16) & 0xffff;
				const screenX = origin.x + localX;
				const screenY = origin.y + (localY > 0x7fff ? localY - 0x10000 : localY);
				const targetHwnd = win.wndProc === 0 && win.parentHwnd !== 0 ? win.parentHwnd : hwnd;
				this.postMessage({
					hwnd: targetHwnd,
					message: 0x007b /* WM_CONTEXTMENU */,
					wParam: hwnd >>> 0,
					lParam: (((screenY & 0xffff) << 16) | (screenX & 0xffff)) >>> 0,
					time: Date.now() >>> 0,
					ptX: screenX,
					ptY: screenY,
				});
			}
		} else if (msg === 0x007b /* WM_CONTEXTMENU */) {
			const win = this.windows.get(hwnd);
			if (win && win.parentHwnd !== 0) {
				this.postMessage({
					hwnd: win.parentHwnd,
					message: 0x007b,
					wParam: wParam >>> 0,
					lParam: lParam >>> 0,
					time: Date.now() >>> 0,
					ptX: (lParam << 16) >> 16,
					ptY: (lParam >> 16),
				});
			}
		} else if (msg === WM_ERASEBKGND) {
			const win = this.windows.get(hwnd);
			const cls = win ? this.windowClasses.get(win.className.toLowerCase()) : undefined;
			if (win && cls && cls.hBrush) {
				this.gdi.fillRect(wParam, 0, 0, win.width, win.height, this.resolveClassBackgroundBrush(cls.hBrush));
				ret = 1;
			}
		} else if (msg === WM_GETTEXT) {
			const win = this.windows.get(hwnd);
			if (win && lParam !== 0 && wParam > 0) {
				ret = this.writeStr(lParam, win.text, isWide, wParam);
			}
		} else if (msg === WM_GETTEXTLENGTH) {
			const win = this.windows.get(hwnd);
			ret = win ? win.text.length : 0;
		} else if (msg === WM_SETTEXT) {
			const win = this.windows.get(hwnd);
			if (win && lParam !== 0) {
				win.text = this.readStr(lParam, isWide, 0x10_0000);
				win.editModified = false;
				this.emitWindowTree();
				ret = 1;
			}
		} else if (msg === 0x043c /* EM_GETOLEINTERFACE */) {
			if (lParam !== 0) {
				this.mem.writeU32(lParam, this.getOrCreateRichEditOle());
			}
			ret = 1;
		} else if (msg === 0x0081 /* WM_NCCREATE */) {
			ret = 1;
		} else if (
			msg === 0x0414 /* TB_ADDBUTTONSA */ ||
			msg === 0x0444 /* TB_ADDBUTTONSW */ ||
			msg === 0x0415 /* TB_INSERTBUTTONA */ ||
			msg === 0x0443 /* TB_INSERTBUTTONW */ ||
			msg === 0x041f /* TB_SETBUTTONSIZE */ ||
			msg === 0x0420 /* TB_SETBITMAPSIZE */ ||
			msg === 0x041d /* TB_GETITEMRECT */ ||
			msg === 0x0417 /* TB_GETBUTTON */ ||
			msg === 0x0404 /* SB_SETPARTS */ ||
			msg === 0x0401 /* SB_SETTEXTA */ ||
			msg === 0x040b /* SB_SETTEXTW */
		) {
			if (msg === 0x041d && lParam !== 0) {
				this.mem.writeU32(lParam + 0, 0);
				this.mem.writeU32(lParam + 4, 0);
				this.mem.writeU32(lParam + 8, 24);
				this.mem.writeU32(lParam + 12, 22);
			}
			ret = 1;
		}
		return ret;
	}

	private getTopLevelAncestor(hwnd: number): number {
		let cur = this.windows.get(hwnd);
		for (let depth = 0; cur && cur.parentHwnd !== 0 && depth < 64; depth++) {
			const parent = this.windows.get(cur.parentHwnd);
			if (!parent) break;
			cur = parent;
		}
		return cur ? cur.hwnd : hwnd;
	}

	private postSysCommand(hwnd: number, sc: number, lParam: number): void {
		this.postMessage({
			hwnd,
			message: WM_SYSCOMMAND,
			wParam: sc >>> 0,
			lParam: lParam >>> 0,
			time: (Date.now() - this.startTimeMs) >>> 0,
			ptX: this.cursorX,
			ptY: this.cursorY,
		});
	}

	// DefWindowProc(WM_SYSCOMMAND): the low four bits of wParam are reserved by the
	// system and masked off before comparing
	private defaultSysCommand(hwnd: number, wParam: number, lParam: number): number {
		const win = this.windows.get(hwnd);
		if (!win) return 0;
		switch (wParam & 0xfff0) {
			case 0xf060 /* SC_CLOSE */:
				this.postMessage({
					hwnd,
					message: WM_CLOSE,
					wParam: 0,
					lParam: 0,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				});
				return 0;
			case 0xf100 /* SC_KEYMENU */: {
				// a window without a menu bar and without a window menu ignores the key
				if (win.hMenu === 0 && (win.style & 0x0008_0000) /* WS_SYSMENU */ === 0) return 0;
				win.keyMenu = { seq: (win.keyMenu?.seq ?? 0) + 1, ch: lParam & 0xffff };
				this.emitWindowTree();
				return 0;
			}
			default:
				return 0;
		}
	}

	private deleteWindowAndChildren(hwnd: number): void {
		const toDelete: number[] = [hwnd];
		for (let i = 0; i < toDelete.length; i++) {
			const parent = toDelete[i];
			for (const w of this.windows.values()) {
				if (w.parentHwnd === parent) {
					toDelete.push(w.hwnd);
				}
			}
		}
		for (const h of toDelete) {
			this.windows.delete(h);
		}
	}

	private loadDialogTemplateFromResource(
		hInstance: number,
		lpTemplateName: number,
		isWide: boolean,
	): ParsedDialogTemplate | null {
		if (lpTemplateName === 0) return null;
		const key: number | string =
			(lpTemplateName >>> 0) <= 0xffff ? (lpTemplateName & 0xffff) : this.readStr(lpTemplateName, isWide);
		const res =
			this.moduleLookup?.findResource?.(hInstance, RT_DIALOG, key) ??
			this.moduleLookup?.findResource?.(this.mainModuleBase, RT_DIALOG, key);
		if (!res) return null;
		return parseDialogTemplate(res.data);
	}

	private async invokeCbtCreateWnd(cpu: X86Cpu, win: GuestWindow, hInstance: number): Promise<void> {
		if (this.cbtHooks.length === 0) return;
		const csAddr = this.mem.heapAlloc(48, true);
		this.mem.writeU32(csAddr + 0, win.userData >>> 0);
		this.mem.writeU32(csAddr + 4, (hInstance || this.mainModuleBase) >>> 0);
		this.mem.writeU32(csAddr + 8, win.hMenu >>> 0);
		this.mem.writeU32(csAddr + 12, win.parentHwnd >>> 0);
		this.mem.writeU32(csAddr + 16, win.height >>> 0);
		this.mem.writeU32(csAddr + 20, win.width >>> 0);
		this.mem.writeU32(csAddr + 24, win.y >>> 0);
		this.mem.writeU32(csAddr + 28, win.x >>> 0);
		this.mem.writeU32(csAddr + 32, win.style >>> 0);
		this.mem.writeU32(csAddr + 36, 0);
		this.mem.writeU32(csAddr + 40, 0);
		this.mem.writeU32(csAddr + 44, win.exStyle >>> 0);
		const cbtAddr = this.mem.heapAlloc(8, true);
		this.mem.writeU32(cbtAddr + 0, csAddr);
		this.mem.writeU32(cbtAddr + 4, 0);
		const hook = this.cbtHooks[this.cbtHooks.length - 1];
		await cpu.callGuestStdcallAsync(
			hook.proc,
			[3 /* HCBT_CREATEWND */, win.hwnd, cbtAddr],
			async (addr) => {
				await this.dispatch(cpu, addr);
			},
			200_000,
		);
		this.mem.heapFree(cbtAddr);
		this.mem.heapFree(csAddr);
	}

	private createDialogWindowFromTemplate(
		hInstance: number,
		tpl: ParsedDialogTemplate | null,
		hWndParent: number,
		lpDialogFunc: number,
		dwInitParam: number,
	): GuestWindow {
		const dlgHwnd = this.nextHwnd;
		this.nextHwnd += 4;

		// Standard MS Shell Dlg / Tahoma 8pt dialog unit conversion (baseX=6, baseY=13 -> x*1.5, y*1.625)
		const dluX = (v: number): number => Math.round((v * 6) / 4);
		const dluY = (v: number): number => Math.round((v * 13) / 8);

		const w = tpl && tpl.width > 0 ? Math.max(80, dluX(tpl.width)) : 320;
		const h = tpl && tpl.height > 0 ? Math.max(40, dluY(tpl.height)) : 240;
		const x = tpl ? Math.max(0, dluX(tpl.x)) : (hWndParent !== 0 ? 0 : 40);
		const y = tpl ? Math.max(0, dluY(tpl.y)) : (hWndParent !== 0 ? 0 : 40);
		const style = tpl ? tpl.style : WS_VISIBLE;
		const exStyle = tpl ? tpl.exStyle : 0;
		const title = tpl && tpl.title ? tpl.title : (hWndParent !== 0 ? '' : 'Dialog');
		const hMenu = tpl && tpl.menuName !== null ? this.loadMenuFromResource(hInstance, tpl.menuName) : 0;
		const visible = tpl ? ((tpl.style & WS_VISIBLE) !== 0 || hWndParent === 0) : true;

		const clsName = tpl?.className || '#32770';
		const regDlgCls = this.windowClasses.get(clsName.toLowerCase());
		const effectiveWndProc =
			regDlgCls && regDlgCls.wndProc !== 0
				? regDlgCls.wndProc
				: lpDialogFunc;
		const dlgExtraBytes = new Map<number, number>();
		if (lpDialogFunc !== 0) {
			dlgExtraBytes.set(4, lpDialogFunc); // DWL_DLGPROC
		}

		const surface = createSurface(w, h, this.gdi.getSysColor(15));
		const dlgWin: GuestWindow = {
			hwnd: dlgHwnd,
			parentHwnd: hWndParent,
			className: clsName,
			isStandardControl: false,
			text: title,
			x,
			y,
			width: w,
			height: h,
			style,
			exStyle,
			controlId: 0,
			visible,
			enabled: true,
			wndProc: effectiveWndProc,
			hMenu,
			framebuffer: surface.rgba,
			surface,
			dirty: true,
			userData: dwInitParam,
			checkedState: 0,
			extraBytes: dlgExtraBytes,
		};
		this.windows.set(dlgHwnd, dlgWin);

		if (tpl) {
			for (const ctrl of tpl.controls) {
				const ctrlHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const cx = dluX(ctrl.x);
				const cy = dluY(ctrl.y);
				const cw = Math.max(1, dluX(ctrl.width));
				const ch = Math.max(1, dluY(ctrl.height));
				const clsLower = ctrl.className.toLowerCase();
				const regCls = this.windowClasses.get(clsLower);
				const ctrlSurface = createSurface(cw, ch, this.gdi.getSysColor(15));
				const isStaticIcon = clsLower === 'static' && (ctrl.style & 0x1f) === 0x03;
				const isStaticBitmap = clsLower === 'static' && (ctrl.style & 0x1f) === 0x0e;
				let resolvedIconUrl: string | undefined;
				if (isStaticIcon) {
					resolvedIconUrl =
						this.resolveResourceIconUrl(hInstance, ctrl.title || '') ??
						`${WINXP_ICON_BASE_URL}/application-x-executable.png`;
				} else if (isStaticBitmap && ctrl.title) {
					const bmpKey = ctrl.title.startsWith('#') ? Number.parseInt(ctrl.title.slice(1), 10) : ctrl.title;
					const bmpRes =
						this.moduleLookup?.findResource?.(hInstance || this.mainModuleBase, RT_BITMAP, bmpKey) ??
						this.moduleLookup?.findResource?.(this.mainModuleBase, RT_BITMAP, bmpKey);
					const bmpSurf = bmpRes ? this.gdi.decodeDibBytes(bmpRes.data) : null;
					if (bmpSurf && bmpSurf.width > 0 && bmpSurf.height > 0) {
						resolvedIconUrl = rgbaSliceToPngDataUrl(
							bmpSurf.rgba,
							bmpSurf.width,
							bmpSurf.height,
							0,
							0,
							bmpSurf.width,
							bmpSurf.height,
							null,
							false,
							this.gdi.getSysColor(15),
						);
					}
				}
				const ctrlWin: GuestWindow = {
					hwnd: ctrlHwnd,
					parentHwnd: dlgHwnd,
					className: ctrl.className || 'STATIC',
					isStandardControl: regCls ? regCls.isStandardControl : true,
					text: ctrl.title ?? '',
					x: cx,
					y: cy,
					width: cw,
					height: ch,
					style: ctrl.style,
					exStyle: ctrl.exStyle,
					controlId: ctrl.id & 0xffff,
					visible: (ctrl.style & WS_VISIBLE) !== 0,
					enabled: (ctrl.style & 0x0800_0000 /* WS_DISABLED */) === 0,
					wndProc: regCls ? regCls.wndProc : 0,
					hMenu: 0,
					framebuffer: ctrlSurface.rgba,
					surface: ctrlSurface,
					dirty: true,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
					...(resolvedIconUrl ? { iconUrl: resolvedIconUrl } : {}),
					...(clsLower === 'systabcontrol32' ? { tabs: { items: [], selectedIndex: 0 } } : {}),
					...(clsLower === 'syslistview32' ? { listView: { columns: [], rows: [], selectedIndex: -1 } } : {}),
					...(clsLower === 'msctls_statusbar32' ? { statusParts: [] } : {}),
					...(clsLower === 'combobox' || clsLower === 'listbox'
						? { listItems: [], listItemData: [], selectedIndex: -1 }
						: {}),
				};
				this.windows.set(ctrlHwnd, ctrlWin);
			}
			// Expand dialog dimensions if any child control extends beyond the template DLU bounds
			// so bottom/right buttons are never clipped. For CBS_DROPDOWN / CBS_DROPDOWNLIST
			// comboboxes, the template height encodes the dropped-down listbox height (120px+),
			// not the collapsed control height (~21px), so clamp to the collapsed height here.
			let neededW = dlgWin.width;
			let neededH = dlgWin.height;
			for (const child of this.windows.values()) {
				if (child.parentHwnd !== dlgHwnd) continue;
				const isDropCombo =
					child.className.toLowerCase() === 'combobox' && (child.style & 0x3) !== 1;
				const effectiveH = isDropCombo ? (child.height > 0 ? Math.min(child.height, 22) : 0) : child.height;
				if (child.x + child.width > neededW) neededW = child.x + child.width + 6;
				if (child.y + effectiveH > neededH) neededH = child.y + effectiveH + 6;
			}
			if (neededW > dlgWin.width || neededH > dlgWin.height) {
				dlgWin.width = neededW;
				dlgWin.height = neededH;
				const grown = createSurface(neededW, neededH, this.gdi.getSysColor(15));
				dlgWin.surface = grown;
				dlgWin.framebuffer = grown.rgba;
			}
		}

		return dlgWin;
	}

	private lvDispInfoDepth = 0;

	private async refreshListViewCallbackRows(
		win: GuestWindow,
		startIdx: number,
		endIdx: number,
		wide: boolean,
	): Promise<void> {
		if (this.lvDispInfoDepth > 0 || !win.listView || !this.callbacks.onInvokeWndProc) return;
		const parent = this.windows.get(win.parentHwnd);
		const parentDlgProc = parent ? (parent.extraBytes.get(4) ?? 0) : 0;
		const proc = parent ? (parentDlgProc || parent.wndProc) : 0;
		if (!parent || proc === 0) return;

		const rows = win.listView.rows;
		if (rows.length === 0) return;
		const first = Math.max(0, startIdx);
		const last = Math.min(rows.length - 1, endIdx, first + 199);
		if (first > last) return;

		const colCount = Math.max(1, win.listView.columns.length);
		const code = wide ? 0xffff_ff4f /* LVN_GETDISPINFOW */ : 0xffff_ff6a /* LVN_GETDISPINFOA */;
		const nmlv = this.mem.heapAlloc(64, true);
		const textBuf = this.mem.heapAlloc(512, true);
		this.lvDispInfoDepth++;
		try {
			for (let r = first; r <= last; r++) {
				const row = rows[r];
				while (row.length < colCount) row.push('');
				const rowParam = (win.listViewRowParams?.[r] ?? 0) >>> 0;
				for (let c = 0; c < colCount; c++) {
					this.mem.writeU32(textBuf, 0);
					this.mem.writeU32(nmlv + 0, win.hwnd >>> 0);
					this.mem.writeU32(nmlv + 4, win.controlId >>> 0);
					this.mem.writeU32(nmlv + 8, code);
					this.mem.writeU32(nmlv + 12, 0x0001); // LVIF_TEXT
					this.mem.writeU32(nmlv + 16, r >>> 0);
					this.mem.writeU32(nmlv + 20, c >>> 0);
					this.mem.writeU32(nmlv + 24, 0);
					this.mem.writeU32(nmlv + 28, 0);
					this.mem.writeU32(nmlv + 32, textBuf >>> 0);
					this.mem.writeU32(nmlv + 36, 255);
					this.mem.writeU32(nmlv + 40, 0);
					this.mem.writeU32(nmlv + 44, rowParam);
					await this.callbacks.onInvokeWndProc(proc, parent.hwnd, 0x004e /* WM_NOTIFY */, win.controlId, nmlv);
					const outPtr = this.mem.readU32(nmlv + 32);
					if (outPtr !== 0 && outPtr !== 0xffff_ffff) {
						row[c] = this.readStr(outPtr, wide, 255);
					}
				}
			}
		} finally {
			this.lvDispInfoDepth--;
			this.mem.heapFree(textBuf);
			this.mem.heapFree(nmlv);
		}
	}

	private async handleStandardControlMessage(
		win: GuestWindow,
		msg: number,
		wParam: number,
		lParam: number,
		isWide: boolean,
	): Promise<number | null> {
		if (msg === 0x0081 /* WM_NCCREATE */ || msg === 0x0001 /* WM_CREATE */ || msg === 0x0082 /* WM_NCDESTROY */ || msg === 0x0002 /* WM_DESTROY */) {
			return null;
		}
		if (msg === 0x0030 /* WM_SETFONT */) {
			const hFont = wParam >>> 0;
			win.fontHandle = hFont;
			if (hFont !== 0) {
				const obj = this.gdi.getObject(hFont);
				if (obj && obj.kind === 'font') {
					win.font = {
						faceName: obj.faceName || 'MS Sans Serif',
						heightPx: Math.max(8, Math.min(160, obj.height > 0 ? obj.height : 12)),
						weight: obj.weight || 400,
						italic: Boolean(obj.italic),
						underline: Boolean(obj.underline),
						strikeOut: Boolean(obj.strikeOut),
					};
				}
			} else {
				win.font = undefined;
			}
			this.emitWindowTree();
			if (win.isStandardControl || win.wndProc === 0) {
				return 0;
			}
			return null;
		}
		if (msg === 0x0031 /* WM_GETFONT */) {
			if (win.isStandardControl || win.wndProc === 0) {
				return win.fontHandle ?? 0;
			}
			return null;
		}
		if (msg === BM_GETCHECK) {
			return win.checkedState;
		}
		if (msg === BM_SETCHECK) {
			win.checkedState = wParam;
			this.emitWindowTree();
			return 0;
		}
		if (msg === 0x00f2 /* BM_GETSTATE */) {
			return win.checkedState & 0x03;
		}
		if (msg === 0x00f3 /* BM_SETSTATE */) {
			return 0;
		}
		if (msg === 0x00f6 /* BM_GETIMAGE */) {
			return win.extraBytes.get(-0x00f6) ?? 0;
		}
		if (msg === 0x00f7 /* BM_SETIMAGE */) {
			const prev = win.extraBytes.get(-0x00f6) ?? 0;
			win.extraBytes.set(-0x00f6, lParam >>> 0);
			const obj = lParam !== 0 ? this.gdi.getObject(lParam >>> 0) : null;
			if (obj && obj.kind === 'bitmap' && obj.surface) {
				const bw = Math.max(1, obj.surface.width);
				const bh = Math.max(1, obj.surface.height);
				if (win.width < bw || win.height < bh) {
					this.resizeWindowSurface(win, win.x, win.y, Math.max(win.width, bw + 6), Math.max(win.height, bh + 6));
				}
				const ox = Math.max(0, Math.floor((win.width - bw) / 2));
				const oy = Math.max(0, Math.floor((win.height - bh) / 2));
				const dst = win.surface;
				const src = obj.surface;
				for (let sy = 0; sy < bh && oy + sy < dst.height; sy++) {
					for (let sx = 0; sx < bw && ox + sx < dst.width; sx++) {
						const si = (sy * src.width + sx) * 4;
						const di = ((oy + sy) * dst.width + (ox + sx)) * 4;
						dst.rgba[di] = src.rgba[si];
						dst.rgba[di + 1] = src.rgba[si + 1];
						dst.rgba[di + 2] = src.rgba[si + 2];
						dst.rgba[di + 3] = src.rgba[si + 3];
					}
				}
				win.dirty = true;
				win.needsPaint = false;
				this.emitWindowTree();
			}
			return prev >>> 0;
		}
		if (msg === 0x1601 /* BCM_GETIDEALSIZE */ && lParam !== 0) {
			const label = win.text || 'Start';
			const w = Math.max(54, label.length * 8 + 26);
			const h = 24;
			this.mem.writeU32(lParam + 0, w >>> 0);
			this.mem.writeU32(lParam + 4, h >>> 0);
			return 1;
		}
		if (msg === WM_SETTEXT && lParam !== 0) {
			win.text = this.readStr(lParam, isWide, 0x10_0000);
			win.editModified = false;
			win.selStart = 0;
			win.selEnd = 0;
			win.editTextVersion = (win.editTextVersion ?? 0) + 1;
			this.emitWindowTree();
			return 1;
		}
		if (msg === WM_GETTEXT && lParam !== 0 && wParam > 0) {
			return this.writeStr(lParam, win.text, isWide, wParam);
		}
		if (msg === WM_GETTEXTLENGTH) {
			return win.text.length;
		}

		const cls = win.className.toLowerCase();

		// STATIC icon/image messages
		if (cls === 'static') {
			if (msg === 0x0170 /* STM_SETICON */) {
				const prev = win.iconHandle ?? 0;
				const hIcon = wParam >>> 0;
				win.iconHandle = hIcon;
				const url = this.iconUrls.get(hIcon);
				if (url) win.iconUrl = url;
				this.emitWindowTree();
				return prev;
			}
			if (msg === 0x0171 /* STM_GETICON */) {
				return win.iconHandle ?? 0;
			}
			if (msg === 0x0172 /* STM_SETIMAGE */) {
				const prev = win.iconHandle ?? 0;
				if (wParam === 1 /* IMAGE_ICON */) {
					const hIcon = lParam >>> 0;
					win.iconHandle = hIcon;
					const url = this.iconUrls.get(hIcon);
					if (url) win.iconUrl = url;
					this.emitWindowTree();
				}
				return prev;
			}
		}

		// EDIT / RichEdit control messages
		if (this.isEditControlClass(cls)) {
			const len = win.text.length;
			const selStart = Math.max(0, Math.min(len, win.selStart ?? 0));
			const selEnd = Math.max(selStart, Math.min(len, win.selEnd ?? selStart));

			if (msg === 0x00b0 /* EM_GETSEL */) {
				if (wParam !== 0) this.mem.writeU32(wParam, selStart >>> 0);
				if (lParam !== 0) this.mem.writeU32(lParam, selEnd >>> 0);
				return (((selEnd & 0xffff) << 16) | (selStart & 0xffff)) >>> 0;
			}
			if (msg === 0x00b1 /* EM_SETSEL */) {
				const rawStart = wParam | 0;
				const rawEnd = lParam | 0;
				if (rawStart === -1) {
					const pos = Math.max(0, Math.min(len, selEnd));
					win.selStart = pos;
					win.selEnd = pos;
				} else {
					const s = Math.max(0, Math.min(len, rawStart));
					const e = rawEnd === -1 ? len : Math.max(0, Math.min(len, rawEnd));
					win.selStart = Math.min(s, e);
					win.selEnd = Math.max(s, e);
				}
				win.editTextVersion = (win.editTextVersion ?? 0) + 1;
				this.emitWindowTree();
				return 0;
			}
			if (msg === 0x00b7 /* EM_SCROLLCARET */) {
				return 1;
			}
			if (msg === 0x00b8 /* EM_GETMODIFY */) {
				return win.editModified ? 1 : 0;
			}
			if (msg === 0x00b9 /* EM_SETMODIFY */) {
				win.editModified = wParam !== 0;
				return 0;
			}
			if (msg === 0x00ba /* EM_GETLINECOUNT */) {
				return Math.max(1, this.getEditLines(win.text).length);
			}
			if (msg === 0x00bb /* EM_LINEINDEX */) {
				const lines = this.getEditLines(win.text);
				let lineIdx = wParam | 0;
				if (lineIdx === -1) {
					lineIdx = 0;
					for (let i = 0; i < lines.length; i++) {
						if (selStart >= lines[i].start) lineIdx = i;
						else break;
					}
				}
				if (lineIdx < 0 || lineIdx >= lines.length) return 0xffff_ffff;
				return lines[lineIdx].start >>> 0;
			}
			if (msg === 0x00c1 /* EM_LINELENGTH */) {
				const lines = this.getEditLines(win.text);
				const charIdx = wParam | 0;
				const targetPos = charIdx === -1 ? selStart : Math.max(0, Math.min(len, charIdx));
				let lineIdx = 0;
				for (let i = 0; i < lines.length; i++) {
					if (targetPos >= lines[i].start) lineIdx = i;
					else break;
				}
				return lines[lineIdx].text.length >>> 0;
			}
			if (msg === 0x00c2 /* EM_REPLACESEL */) {
				const canUndo = wParam !== 0;
				const replacement = lParam !== 0 ? this.readStr(lParam, isWide, 0x10_0000) : '';
				if (canUndo) {
					win.editUndoText = win.text;
				}
				win.text = win.text.slice(0, selStart) + replacement + win.text.slice(selEnd);
				const caret = selStart + replacement.length;
				win.selStart = caret;
				win.selEnd = caret;
				win.editModified = true;
				win.editTextVersion = (win.editTextVersion ?? 0) + 1;
				this.emitWindowTree();
				return 0;
			}
			if (msg === 0x00c4 /* EM_GETLINE */) {
				const lineIdx = wParam | 0;
				const lines = this.getEditLines(win.text);
				if (lParam === 0 || lineIdx < 0 || lineIdx >= lines.length) return 0;
				const maxChars = this.mem.readU16(lParam);
				if (maxChars === 0) return 0;
				const lineText = lines[lineIdx].text;
				const count = Math.min(maxChars, lineText.length);
				for (let i = 0; i < count; i++) {
					if (isWide) this.mem.writeU16(lParam + i * 2, lineText.charCodeAt(i));
					else this.mem.writeU8(lParam + i, lineText.charCodeAt(i) & 0xff);
				}
				return count >>> 0;
			}
			if (msg === 0x00c5 /* EM_LIMITTEXT */) {
				win.editLimit = wParam >>> 0;
				return 0;
			}
			if (msg === 0x00c6 /* EM_CANUNDO */) {
				return win.editUndoText !== undefined ? 1 : 0;
			}
			if (msg === 0x00c7 /* EM_UNDO */ || msg === 0x0304 /* WM_UNDO */) {
				if (win.editUndoText === undefined) return 0;
				const prev = win.text;
				win.text = win.editUndoText;
				win.editUndoText = prev;
				const newLen = win.text.length;
				win.selStart = Math.min(selStart, newLen);
				win.selEnd = win.selStart;
				win.editModified = true;
				win.editTextVersion = (win.editTextVersion ?? 0) + 1;
				this.emitWindowTree();
				return 1;
			}
			if (msg === 0x00c8 /* EM_FMTLINES */) {
				return wParam !== 0 ? 1 : 0;
			}
			if (msg === 0x00c9 /* EM_LINEFROMCHAR */ || msg === 0x0436 /* EM_EXLINEFROMCHAR */) {
				const lines = this.getEditLines(win.text);
				const charIdx = msg === 0x0436 ? (lParam | 0) : (wParam | 0);
				const targetPos = charIdx === -1 ? selStart : Math.max(0, Math.min(len, charIdx));
				let lineIdx = 0;
				for (let i = 0; i < lines.length; i++) {
					if (targetPos >= lines[i].start) lineIdx = i;
					else break;
				}
				return lineIdx >>> 0;
			}
			if (msg === 0x00cf /* EM_SETREADONLY */) {
				if (wParam !== 0) win.style |= 0x0800; // ES_READONLY
				else win.style &= ~0x0800;
				this.emitWindowTree();
				return 1;
			}
			if (msg === 0x0301 /* WM_COPY */) {
				if (selEnd > selStart) {
					this.setClipboardText(win.text.slice(selStart, selEnd));
				}
				return 0;
			}
			if (msg === 0x0300 /* WM_CUT */) {
				if (selEnd > selStart) {
					this.setClipboardText(win.text.slice(selStart, selEnd));
					if ((win.style & 0x0800) === 0) {
						win.editUndoText = win.text;
						win.text = win.text.slice(0, selStart) + win.text.slice(selEnd);
						win.selStart = selStart;
						win.selEnd = selStart;
						win.editModified = true;
						win.editTextVersion = (win.editTextVersion ?? 0) + 1;
						this.emitWindowTree();
					}
				}
				return 0;
			}
			if (msg === 0x0302 /* WM_PASTE */) {
				if ((win.style & 0x0800) === 0) {
					const clip = this.getClipboardText();
					if (clip !== null) {
						win.editUndoText = win.text;
						win.text = win.text.slice(0, selStart) + clip + win.text.slice(selEnd);
						const caret = selStart + clip.length;
						win.selStart = caret;
						win.selEnd = caret;
						win.editModified = true;
						win.editTextVersion = (win.editTextVersion ?? 0) + 1;
						this.emitWindowTree();
					}
				}
				return 0;
			}
			if (msg === 0x0303 /* WM_CLEAR */) {
				if ((win.style & 0x0800) === 0 && selEnd > selStart) {
					win.editUndoText = win.text;
					win.text = win.text.slice(0, selStart) + win.text.slice(selEnd);
					win.selStart = selStart;
					win.selEnd = selStart;
					win.editModified = true;
					win.editTextVersion = (win.editTextVersion ?? 0) + 1;
					this.emitWindowTree();
				}
				return 0;
			}
			if (msg === 0x0432 /* EM_CANPASTE */) {
				if (wParam === 0) return this.getClipboardText() !== null ? 1 : 0;
				const fmt = wParam >>> 0;
				const avail =
					this.clipboard.has(fmt) ||
					((fmt === 1 || fmt === 13) && (this.clipboard.has(1) || this.clipboard.has(13)));
				return avail ? 1 : 0;
			}
			if (msg === 0x0434 /* EM_EXGETSEL */) {
				if (lParam !== 0) {
					this.mem.writeU32(lParam + 0, selStart >>> 0);
					this.mem.writeU32(lParam + 4, selEnd >>> 0);
				}
				return 0;
			}
			if (msg === 0x0437 /* EM_EXSETSEL */) {
				if (lParam !== 0) {
					const cpMin = this.mem.readI32(lParam + 0);
					const cpMax = this.mem.readI32(lParam + 4);
					if (cpMin === 0 && cpMax === -1) {
						win.selStart = 0;
						win.selEnd = len;
					} else if (cpMin === -1) {
						win.selStart = len;
						win.selEnd = len;
					} else {
						const s = Math.max(0, Math.min(len, cpMin));
						const e = cpMax === -1 ? len : Math.max(0, Math.min(len, cpMax));
						win.selStart = Math.min(s, e);
						win.selEnd = Math.max(s, e);
					}
					win.editTextVersion = (win.editTextVersion ?? 0) + 1;
					this.emitWindowTree();
				}
				return (win.selEnd ?? 0) >>> 0;
			}
			if (
				msg === 0x0438 /* EM_FINDTEXT */ ||
				msg === 0x044f /* EM_FINDTEXTEX */ ||
				msg === 0x047b /* EM_FINDTEXTW */ ||
				msg === 0x047c /* EM_FINDTEXTEXW */
			) {
				if (lParam === 0) return 0xffff_ffff;
				const wide = msg === 0x047b || msg === 0x047c || isWide;
				const isEx = msg === 0x044f || msg === 0x047c;
				const cpMin = Math.max(0, Math.min(len, this.mem.readI32(lParam + 0)));
				const rawMax = this.mem.readI32(lParam + 4);
				const cpMax = rawMax < 0 ? len : Math.max(0, Math.min(len, rawMax));
				const lpstrText = this.mem.readU32(lParam + 8);
				const needle = lpstrText !== 0 ? this.readStr(lpstrText, wide, 1024) : '';
				if (!needle) return 0xffff_ffff;
				const down = (wParam & 0x0001) !== 0; // FR_DOWN
				const wholeWord = (wParam & 0x0002) !== 0; // FR_WHOLEWORD
				const matchCase = (wParam & 0x0004) !== 0; // FR_MATCHCASE
				const hay = matchCase ? win.text : win.text.toLowerCase();
				const target = matchCase ? needle : needle.toLowerCase();
				const isWordChar = (ch: string) => /[A-Za-z0-9_]/.test(ch);
				const checkWhole = (pos: number): boolean => {
					if (!wholeWord) return true;
					const beforeOk = pos === 0 || !isWordChar(win.text[pos - 1]);
					const afterPos = pos + target.length;
					const afterOk = afterPos >= win.text.length || !isWordChar(win.text[afterPos]);
					return beforeOk && afterOk;
				};
				let found = -1;
				if (down || cpMax >= cpMin) {
					const end = Math.max(cpMin, cpMax);
					let idx = hay.indexOf(target, cpMin);
					while (idx >= 0 && idx + target.length <= end) {
						if (checkWhole(idx)) {
							found = idx;
							break;
						}
						idx = hay.indexOf(target, idx + 1);
					}
				} else {
					let idx = hay.lastIndexOf(target, cpMin);
					while (idx >= cpMax) {
						if (checkWhole(idx)) {
							found = idx;
							break;
						}
						if (idx === 0) break;
						idx = hay.lastIndexOf(target, idx - 1);
					}
				}
				if (isEx) {
					this.mem.writeU32(lParam + 12, found >= 0 ? found >>> 0 : 0xffff_ffff);
					this.mem.writeU32(lParam + 16, found >= 0 ? (found + target.length) >>> 0 : 0xffff_ffff);
				}
				return found >= 0 ? found >>> 0 : 0xffff_ffff;
			}
			if (msg === 0x043a /* EM_GETCHARFORMAT */) {
				const cf = win.charFormat ?? {
					dwMask: 0xe800_000f,
					dwEffects: 0,
					yHeight: 200,
					yOffset: 0,
					crTextColor: 0,
					bCharSet: 1,
					bPitchAndFamily: 0,
					faceName: 'Arial',
				};
				if (lParam !== 0) {
					this.mem.writeU32(lParam + 4, cf.dwMask >>> 0);
					this.mem.writeU32(lParam + 8, cf.dwEffects >>> 0);
					this.mem.writeU32(lParam + 12, cf.yHeight >>> 0);
					this.mem.writeU32(lParam + 16, cf.yOffset >>> 0);
					this.mem.writeU32(lParam + 20, cf.crTextColor >>> 0);
					this.mem.writeU8(lParam + 24, cf.bCharSet & 0xff);
					this.mem.writeU8(lParam + 25, cf.bPitchAndFamily & 0xff);
					this.writeStr(lParam + 26, cf.faceName, isWide, 32);
				}
				return cf.dwMask >>> 0;
			}
			if (msg === 0x0444 /* EM_SETCHARFORMAT */) {
				if (lParam !== 0) {
					const cf = win.charFormat ?? {
						dwMask: 0,
						dwEffects: 0,
						yHeight: 200,
						yOffset: 0,
						crTextColor: 0,
						bCharSet: 1,
						bPitchAndFamily: 0,
						faceName: 'Arial',
					};
					const mask = this.mem.readU32(lParam + 4);
					cf.dwMask |= mask;
					if ((mask & 0x0000_003f) !== 0) {
						const eff = this.mem.readU32(lParam + 8);
						cf.dwEffects = (cf.dwEffects & ~(mask & 0x3f)) | (eff & (mask & 0x3f));
					}
					if ((mask & 0x8000_0000) !== 0) cf.yHeight = this.mem.readI32(lParam + 12);
					if ((mask & 0x1000_0000) !== 0) cf.yOffset = this.mem.readI32(lParam + 16);
					if ((mask & 0x4000_0000) !== 0) cf.crTextColor = this.mem.readU32(lParam + 20);
					if ((mask & 0x0800_0000) !== 0) cf.bCharSet = this.mem.readU8(lParam + 24);
					if ((mask & 0x2000_0000) !== 0) cf.faceName = this.readStr(lParam + 26, isWide, 32);
					win.charFormat = cf;
				}
				return 1;
			}
			if (msg === 0x043d /* EM_GETPARAFORMAT */) {
				const pf = win.paraFormat ?? {
					dwMask: 0x0000_002f,
					wNumbering: 0,
					dxStartIndent: 0,
					dxRightIndent: 0,
					dxOffset: 0,
					wAlignment: 1, // PFA_LEFT
				};
				if (lParam !== 0) {
					this.mem.writeU32(lParam + 4, pf.dwMask >>> 0);
					this.mem.writeU16(lParam + 8, pf.wNumbering & 0xffff);
					this.mem.writeU32(lParam + 12, pf.dxStartIndent >>> 0);
					this.mem.writeU32(lParam + 16, pf.dxRightIndent >>> 0);
					this.mem.writeU32(lParam + 20, pf.dxOffset >>> 0);
					this.mem.writeU16(lParam + 24, pf.wAlignment & 0xffff);
				}
				return pf.dwMask >>> 0;
			}
			if (msg === 0x0447 /* EM_SETPARAFORMAT */) {
				if (lParam !== 0) {
					const pf = win.paraFormat ?? {
						dwMask: 0,
						wNumbering: 0,
						dxStartIndent: 0,
						dxRightIndent: 0,
						dxOffset: 0,
						wAlignment: 1,
					};
					const mask = this.mem.readU32(lParam + 4);
					pf.dwMask |= mask;
					if ((mask & 0x0020) !== 0) pf.wNumbering = this.mem.readU16(lParam + 8);
					if ((mask & 0x0001) !== 0) pf.dxStartIndent = this.mem.readI32(lParam + 12);
					if ((mask & 0x0002) !== 0) pf.dxRightIndent = this.mem.readI32(lParam + 16);
					if ((mask & 0x0004) !== 0) pf.dxOffset = this.mem.readI32(lParam + 20);
					if ((mask & 0x0008) !== 0) pf.wAlignment = this.mem.readU16(lParam + 24);
					win.paraFormat = pf;
				}
				return 1;
			}
			if (msg === 0x043e /* EM_GETSELTEXT */) {
				const slice = win.text.slice(selStart, selEnd);
				if (lParam !== 0) {
					this.writeStr(lParam, slice, isWide);
				}
				return slice.length >>> 0;
			}
			if (msg === 0x043f /* EM_HIDESELECTION */) {
				return 0;
			}
			if (msg === 0x0443 /* EM_SETBKGNDCOLOR */) {
				const prev = win.editBkgndColor ?? 0x00ff_ffff;
				win.editBkgndColor = wParam !== 0 ? this.gdi.getSysColor(5) : (lParam & 0x00ff_ffff);
				return prev >>> 0;
			}
			if (msg === 0x0445 /* EM_SETEVENTMASK */) {
				const prev = win.editEventMask ?? 0;
				win.editEventMask = lParam >>> 0;
				return prev >>> 0;
			}
			if (msg === 0x044b /* EM_GETTEXTRANGE */) {
				if (lParam === 0) return 0;
				const cpMin = Math.max(0, Math.min(len, this.mem.readI32(lParam + 0)));
				const rawMax = this.mem.readI32(lParam + 4);
				const cpMax = rawMax < 0 ? len : Math.max(cpMin, Math.min(len, rawMax));
				const lpstr = this.mem.readU32(lParam + 8);
				const slice = win.text.slice(cpMin, cpMax);
				if (lpstr !== 0) {
					this.writeStr(lpstr, slice, isWide);
				}
				return slice.length >>> 0;
			}
			if (msg === 0x00bd /* EM_GETHANDLE */) {
				const neededBytes = isWide ? (win.text.length + 1) * 2 : win.text.length + 1;
				let hMem = win.editTextHandle ?? 0;
				const existingSize = hMem !== 0 ? this.mem.heapSize(hMem) : 0;
				if (hMem === 0 || existingSize < neededBytes) {
					if (hMem !== 0 && existingSize > 0) {
						this.mem.heapFree(hMem);
					}
					hMem = this.mem.heapAlloc(Math.max(2, neededBytes), true);
					win.editTextHandle = hMem;
				}
				win.editTextHandleWide = isWide;
				if (hMem !== 0) {
					this.writeStr(hMem, win.text, isWide);
				}
				return hMem >>> 0;
			}
			if (msg === 0x00bc /* EM_SETHANDLE */) {
				const hMem = wParam >>> 0;
				if (hMem !== 0) {
					const allocSize = this.mem.heapSize(hMem);
					const maxChars = allocSize > 0
						? Math.max(4096, isWide ? Math.floor(allocSize / 2) : allocSize)
						: 0x10_0000;
					win.text = this.readStr(hMem, isWide, maxChars);
					win.editTextHandle = hMem;
					win.editTextHandleWide = isWide;
					win.editModified = false;
					win.selStart = 0;
					win.selEnd = 0;
					win.editTextVersion = (win.editTextVersion ?? 0) + 1;
					this.emitWindowTree();
				}
				return 0;
			}
		}

		// SysTabControl32 (TCM_* = 0x1300..0x133F)
		if (cls === 'systabcontrol32' || (msg >= 0x1300 && msg <= 0x1345)) {
			if (!win.tabs) win.tabs = { items: [], selectedIndex: 0, itemParams: [], itemImages: [] };
			if (!win.tabs.itemParams) win.tabs.itemParams = win.tabs.items.map(() => 0);
			if (!win.tabs.itemImages) win.tabs.itemImages = win.tabs.items.map(() => -1);
			switch (msg) {
				case 0x1304: // TCM_GETITEMCOUNT
					return win.tabs.items.length;
				case 0x1305: // TCM_GETITEMA
				case 0x133c: { // TCM_GETITEMW
					const wide = msg === 0x133c || isWide;
					const idx = wParam | 0;
					if (idx < 0 || idx >= win.tabs.items.length || lParam === 0) return 0;
					const mask = this.mem.readU32(lParam);
					if ((mask & 1) !== 0) { // TCIF_TEXT
						const pszText = this.mem.readU32(lParam + 12);
						const cchTextMax = this.mem.readI32(lParam + 16);
						if (pszText !== 0 && cchTextMax > 0) {
							this.writeStr(pszText, win.tabs.items[idx] ?? '', wide, cchTextMax);
						}
					}
					if ((mask & 2) !== 0) { // TCIF_IMAGE
						this.mem.writeU32(lParam + 20, (win.tabs.itemImages[idx] ?? -1) >>> 0);
					}
					if ((mask & 8) !== 0) { // TCIF_PARAM
						this.mem.writeU32(lParam + 24, (win.tabs.itemParams[idx] ?? 0) >>> 0);
					}
					return 1;
				}
				case 0x1306: // TCM_SETITEMA
				case 0x133d: { // TCM_SETITEMW
					const wide = msg === 0x133d || isWide;
					const idx = wParam | 0;
					if (idx < 0 || idx >= win.tabs.items.length || lParam === 0) return 0;
					const mask = this.mem.readU32(lParam);
					if ((mask & 1) !== 0) { // TCIF_TEXT
						const pszText = this.mem.readU32(lParam + 12);
						if (pszText !== 0) win.tabs.items[idx] = this.readStr(pszText, wide);
					}
					if ((mask & 2) !== 0) { // TCIF_IMAGE
						win.tabs.itemImages[idx] = this.mem.readI32(lParam + 20);
					}
					if ((mask & 8) !== 0) { // TCIF_PARAM
						win.tabs.itemParams[idx] = this.mem.readU32(lParam + 24);
					}
					this.emitWindowTree();
					return 1;
				}
				case 0x1307: // TCM_INSERTITEMA
				case 0x133e: { // TCM_INSERTITEMW
					const wide = msg === 0x133e || isWide;
					const idx = Math.max(0, Math.min(wParam | 0, win.tabs.items.length));
					let text = `Tab ${idx + 1}`;
					let itemImg = -1;
					let itemParam = 0;
					if (lParam !== 0) {
						const mask = this.mem.readU32(lParam);
						const pszText = this.mem.readU32(lParam + 12);
						if ((mask & 1) !== 0 && pszText !== 0) {
							text = this.readStr(pszText, wide);
						}
						if ((mask & 2) !== 0) itemImg = this.mem.readI32(lParam + 20);
						if ((mask & 8) !== 0) itemParam = this.mem.readU32(lParam + 24);
					}
					win.tabs.items.splice(idx, 0, text);
					win.tabs.itemImages.splice(idx, 0, itemImg);
					win.tabs.itemParams.splice(idx, 0, itemParam);
					this.emitWindowTree();
					return idx;
				}
				case 0x1308: { // TCM_DELETEITEM
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.tabs.items.length) {
						win.tabs.items.splice(idx, 1);
						win.tabs.itemImages.splice(idx, 1);
						win.tabs.itemParams.splice(idx, 1);
						if (win.tabs.selectedIndex >= win.tabs.items.length) {
							win.tabs.selectedIndex = Math.max(0, win.tabs.items.length - 1);
						}
						this.emitWindowTree();
						return 1;
					}
					return 0;
				}
				case 0x1309: // TCM_DELETEALLITEMS
					win.tabs.items = [];
					win.tabs.itemImages = [];
					win.tabs.itemParams = [];
					win.tabs.selectedIndex = 0;
					this.emitWindowTree();
					return 1;
				case 0x130a: { // TCM_GETITEMRECT
					const idx = wParam | 0;
					if (lParam !== 0) {
						const tabW = 76;
						const left = 2 + idx * tabW;
						this.mem.writeU32(lParam + 0, left >>> 0);
						this.mem.writeU32(lParam + 4, 2);
						this.mem.writeU32(lParam + 8, (left + tabW) >>> 0);
						this.mem.writeU32(lParam + 12, 22);
					}
					return 1;
				}
				case 0x130b: // TCM_GETCURSEL
					return win.tabs.selectedIndex;
				case 0x130c: { // TCM_SETCURSEL
					const prev = win.tabs.selectedIndex;
					const next = wParam | 0;
					if (next >= 0 && next < win.tabs.items.length) {
						win.tabs.selectedIndex = next;
						this.emitWindowTree();
					}
					return prev;
				}
				case 0x1328: { // TCM_ADJUSTRECT
					if (lParam !== 0) {
						const larger = wParam !== 0;
						const left = this.mem.readI32(lParam + 0);
						const top = this.mem.readI32(lParam + 4);
						const right = this.mem.readI32(lParam + 8);
						const bottom = this.mem.readI32(lParam + 12);
						if (larger) {
							this.mem.writeU32(lParam + 0, (left - 4) >>> 0);
							this.mem.writeU32(lParam + 4, (top - 24) >>> 0);
							this.mem.writeU32(lParam + 8, (right + 4) >>> 0);
							this.mem.writeU32(lParam + 12, (bottom + 4) >>> 0);
						} else {
							this.mem.writeU32(lParam + 0, (left + 4) >>> 0);
							this.mem.writeU32(lParam + 4, (top + 24) >>> 0);
							this.mem.writeU32(lParam + 8, (right - 4) >>> 0);
							this.mem.writeU32(lParam + 12, (bottom - 4) >>> 0);
						}
					}
					return 0;
				}
				case 0x132c: // TCM_GETROWCOUNT
					return win.tabs.items.length > 0 ? 1 : 0;
				case 0x132f: // TCM_GETCURFOCUS
					return win.tabs.selectedIndex;
				case 0x1330: { // TCM_SETCURFOCUS
					const next = wParam | 0;
					if (next >= 0 && next < win.tabs.items.length) {
						if ((win.style & 0x0100 /* TCS_BUTTONS */) === 0) {
							// Standard tabs update selection and fire TCN_SELCHANGING / TCN_SELCHANGE.
							await this.selectTabControlItem(win.hwnd, next);
						} else {
							win.tabs.selectedIndex = next;
							this.emitWindowTree();
						}
					}
					return 0;
				}
				default:
					return 0;
			}
		}

		// SysListView32 (LVM_* = 0x1000..0x10B0)
		if (cls === 'syslistview32' || (msg >= 0x1000 && msg <= 0x10b0)) {
			if (!win.listView) win.listView = { columns: [], rows: [], selectedIndex: -1 };
			if (!win.listViewRowParams) win.listViewRowParams = new Array<number>(win.listView.rows.length).fill(0);
			if (!win.listViewRowStates) win.listViewRowStates = new Array<number>(win.listView.rows.length).fill(0);
			while (win.listViewRowParams.length < win.listView.rows.length) win.listViewRowParams.push(0);
			while (win.listViewRowStates.length < win.listView.rows.length) win.listViewRowStates.push(0);
			switch (msg) {
				case 0x1004: // LVM_GETITEMCOUNT
					return win.listView.rows.length;
				case 0x1005: // LVM_GETITEMA
				case 0x104b: { // LVM_GETITEMW
					const wide = msg === 0x104b;
					if (lParam === 0) return 0;
					const mask = this.mem.readU32(lParam + 0);
					const iItem = this.mem.readI32(lParam + 4);
					const iSubItem = this.mem.readI32(lParam + 8);
					if (iItem < 0 || iItem >= win.listView.rows.length) return 0;
					const row = win.listView.rows[iItem];
					if ((mask & 0x0001) !== 0) {
						const psz = this.mem.readU32(lParam + 20);
						const cchMax = this.mem.readI32(lParam + 24);
						if (psz !== 0 && cchMax > 0) {
							this.writeStr(psz, row[iSubItem] ?? '', wide, cchMax);
						}
					}
					if ((mask & 0x0008) !== 0) {
						const stateMask = this.mem.readU32(lParam + 16) || 0xffff_ffff;
						let st = win.listViewRowStates[iItem] ?? 0;
						if (iItem === win.listView.selectedIndex) st |= 0x0003;
						this.mem.writeU32(lParam + 12, (st & stateMask) >>> 0);
					}
					if ((mask & 0x0004) !== 0) {
						this.mem.writeU32(lParam + 32, (win.listViewRowParams[iItem] ?? 0) >>> 0);
					}
					return 1;
				}
				case 0x102d: // LVM_GETITEMTEXTA
				case 0x1073: { // LVM_GETITEMTEXTW
					const wide = msg === 0x1073;
					const iItem = wParam | 0;
					if (lParam === 0 || iItem < 0 || iItem >= win.listView.rows.length) return 0;
					const iSubItem = this.mem.readI32(lParam + 8);
					const psz = this.mem.readU32(lParam + 20);
					const cchMax = this.mem.readI32(lParam + 24);
					const text = win.listView.rows[iItem][iSubItem] ?? '';
					if (psz !== 0 && cchMax > 0) {
						return this.writeStr(psz, text, wide, cchMax);
					}
					return 0;
				}
				case 0x101b: // LVM_INSERTCOLUMNA
				case 0x1061: { // LVM_INSERTCOLUMNW
					const wide = msg === 0x1061;
					const idx = Math.max(0, Math.min(wParam | 0, win.listView.columns.length));
					let width = 96;
					let text = '';
					if (lParam !== 0) {
						const mask = this.mem.readU32(lParam);
						if ((mask & 0x02) !== 0) width = Math.max(24, this.mem.readI32(lParam + 8));
						const psz = this.mem.readU32(lParam + 12);
						if ((mask & 0x04) !== 0 && psz !== 0) text = this.readStr(psz, wide);
					}
					win.listView.columns.splice(idx, 0, { text, width });
					this.emitWindowTree();
					return idx;
				}
				case 0x1007: // LVM_INSERTITEMA
				case 0x104d: { // LVM_INSERTITEMW
					const wide = msg === 0x104d;
					let idx = win.listView.rows.length;
					let text = '';
					let itemState = 0;
					let itemParam = 0;
					let isTextCallback = false;
					if (lParam !== 0) {
						const mask = this.mem.readU32(lParam);
						const reqIdx = this.mem.readI32(lParam + 4);
						if (reqIdx >= 0 && reqIdx <= win.listView.rows.length) idx = reqIdx;
						const psz = this.mem.readU32(lParam + 20);
						if ((mask & 0x01) !== 0) {
							if (psz === 0xffff_ffff) {
								isTextCallback = true;
							} else if (psz !== 0) {
								text = this.readStr(psz, wide);
							}
						}
						if ((mask & 0x08) !== 0) itemState = this.mem.readU32(lParam + 12);
						if ((mask & 0x04) !== 0) itemParam = this.mem.readU32(lParam + 32);
					}
					const colCount = Math.max(1, win.listView.columns.length);
					const row = new Array<string>(colCount).fill('');
					row[0] = text;
					win.listView.rows.splice(idx, 0, row);
					win.listViewRowStates.splice(idx, 0, itemState >>> 0);
					win.listViewRowParams.splice(idx, 0, itemParam >>> 0);
					if ((itemState & 0x0002) !== 0) win.listView.selectedIndex = idx;
					if (isTextCallback) {
						win.listViewUsesCallback = true;
						win.listViewWide = wide;
						await this.refreshListViewCallbackRows(win, idx, idx, wide);
					}
					this.emitWindowTree();
					return idx;
				}
				case 0x1006: // LVM_SETITEMA
				case 0x104c: // LVM_SETITEMW
				case 0x102e: // LVM_SETITEMTEXTA
				case 0x1074: { // LVM_SETITEMTEXTW
					const wide = msg === 0x104c || msg === 0x1074;
					const isTextOnly = msg === 0x102e || msg === 0x1074;
					if (lParam !== 0) {
						const mask = isTextOnly ? 0x01 : this.mem.readU32(lParam + 0);
						const iItem = isTextOnly ? (wParam | 0) : this.mem.readI32(lParam + 4);
						const iSubItem = this.mem.readI32(lParam + 8);
						const psz = this.mem.readU32(lParam + 20);
						if (iItem >= 0 && iItem < win.listView.rows.length && iSubItem >= 0) {
							const row = win.listView.rows[iItem];
							while (row.length <= iSubItem) row.push('');
							if ((mask & 0x01) !== 0 && psz !== 0 && psz !== 0xffff_ffff) {
								row[iSubItem] = this.readStr(psz, wide);
							}
							if (!isTextOnly && (mask & 0x08) !== 0) {
								const st = this.mem.readU32(lParam + 12);
								const stMask = this.mem.readU32(lParam + 16) || 0xffff_ffff;
								win.listViewRowStates[iItem] = ((win.listViewRowStates[iItem] & ~stMask) | (st & stMask)) >>> 0;
								if ((stMask & 0x0002) !== 0) {
									if ((st & 0x0002) !== 0) win.listView.selectedIndex = iItem;
									else if (win.listView.selectedIndex === iItem) win.listView.selectedIndex = -1;
								}
							}
							if (!isTextOnly && (mask & 0x04) !== 0) {
								win.listViewRowParams[iItem] = this.mem.readU32(lParam + 32) >>> 0;
							}
							if ((mask & 0x01) !== 0 && psz === 0xffff_ffff) {
								win.listViewUsesCallback = true;
								win.listViewWide = wide;
								await this.refreshListViewCallbackRows(win, iItem, iItem, wide);
							}
							this.emitWindowTree();
							return 1;
						}
					}
					return 0;
				}
				case 0x1008: { // LVM_DELETEITEM
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.listView.rows.length) {
						win.listView.rows.splice(idx, 1);
						win.listViewRowStates.splice(idx, 1);
						win.listViewRowParams.splice(idx, 1);
						if (win.listView.selectedIndex === idx) win.listView.selectedIndex = -1;
						else if (win.listView.selectedIndex > idx) win.listView.selectedIndex--;
						this.emitWindowTree();
						return 1;
					}
					return 0;
				}
				case 0x1009: // LVM_DELETEALLITEMS
					win.listView.rows = [];
					win.listViewRowStates = [];
					win.listViewRowParams = [];
					win.listView.selectedIndex = -1;
					this.emitWindowTree();
					return 1;
				case 0x100c: { // LVM_GETNEXTITEM
					const startIdx = wParam | 0;
					const flags = lParam >>> 0;
					const wantedState = flags & 0x000f; // LVNI_FOCUSED (1), LVNI_SELECTED (2), LVNI_CUT (4), LVNI_DROPHILITED (8)
					for (let i = Math.max(0, startIdx + 1); i < win.listView.rows.length; i++) {
						if (wantedState === 0) return i >>> 0;
						let st = win.listViewRowStates[i] ?? 0;
						if (i === win.listView.selectedIndex) st |= 0x0003;
						if ((st & wantedState) === wantedState) return i >>> 0;
					}
					return 0xffff_ffff;
				}
				case 0x102b: { // LVM_SETITEMSTATE
					const iItem = wParam | 0;
					if (lParam === 0) return 0;
					const st = this.mem.readU32(lParam + 12);
					const stMask = this.mem.readU32(lParam + 16);
					const apply = (idx: number) => {
						win.listViewRowStates![idx] = ((win.listViewRowStates![idx] & ~stMask) | (st & stMask)) >>> 0;
						if ((stMask & 0x0002) !== 0) {
							if ((st & 0x0002) !== 0) win.listView!.selectedIndex = idx;
							else if (win.listView!.selectedIndex === idx) win.listView!.selectedIndex = -1;
						}
					};
					if (iItem === -1) {
						for (let i = 0; i < win.listView.rows.length; i++) apply(i);
					} else if (iItem >= 0 && iItem < win.listView.rows.length) {
						apply(iItem);
					} else {
						return 0;
					}
					this.emitWindowTree();
					return 1;
				}
				case 0x102c: { // LVM_GETITEMSTATE
					const iItem = wParam | 0;
					const mask = lParam >>> 0;
					if (iItem < 0 || iItem >= win.listView.rows.length) return 0;
					let st = win.listViewRowStates[iItem] ?? 0;
					if (iItem === win.listView.selectedIndex) st |= 0x0003;
					return (st & mask) >>> 0;
				}
				case 0x1032: { // LVM_GETSELECTEDCOUNT
					let count = 0;
					for (let i = 0; i < win.listView.rows.length; i++) {
						const st = (win.listViewRowStates[i] ?? 0) | (i === win.listView.selectedIndex ? 0x0002 : 0);
						if ((st & 0x0002) !== 0) count++;
					}
					return count >>> 0;
				}
				case 0x101d: { // LVM_GETCOLUMNWIDTH
					const col = win.listView.columns[wParam | 0];
					return col ? col.width : 0;
				}
				case 0x101e: { // LVM_SETCOLUMNWIDTH
					const col = win.listView.columns[wParam | 0];
					if (!col) return 0;
					if ((lParam | 0) > 0) col.width = lParam | 0;
					return 1;
				}
				case 0x1015: { // LVM_REDRAWITEMS
					if (win.listViewUsesCallback) {
						await this.refreshListViewCallbackRows(win, wParam | 0, lParam | 0, win.listViewWide ?? isWide);
						this.emitWindowTree();
					}
					return 1;
				}
				case 0x102f: { // LVM_SETITEMCOUNT
					if ((win.style & 0x1000 /* LVS_OWNERDATA */) !== 0) {
						const count = Math.max(0, Math.min(wParam | 0, 500));
						const colCount = Math.max(1, win.listView.columns.length);
						while (win.listView.rows.length < count) {
							win.listView.rows.push(new Array<string>(colCount).fill(''));
							win.listViewRowStates.push(0);
							win.listViewRowParams.push(0);
						}
						if (win.listView.rows.length > count) {
							win.listView.rows.length = count;
							win.listViewRowStates.length = count;
							win.listViewRowParams.length = count;
						}
						win.listViewUsesCallback = true;
						if (count > 0) {
							await this.refreshListViewCallbackRows(win, 0, count - 1, win.listViewWide ?? isWide);
						}
						this.emitWindowTree();
					}
					return 1;
				}
				default:
					return 0;
			}
		}

		// SysTreeView32 (TVM_*)
		if (cls === 'systreeview32') {
			if (!win.treeView) {
				win.treeView = { nodes: [], selectedHItem: 0, nextItemHandle: 0x0010_0004 };
			}
			const tv = win.treeView;
			const isRoot = (h: number) => h === 0 || (h >>> 0) === 0xffff_0000;
			switch (msg) {
				case 0x1100: // TVM_INSERTITEMA
				case 0x1132: { // TVM_INSERTITEMW
					if (lParam === 0) return 0;
					const wide = msg === 0x1132;
					const rawParent = this.mem.readU32(lParam + 0);
					const parentHItem = isRoot(rawParent) ? 0 : rawParent;
					const mask = this.mem.readU32(lParam + 8);
					const pszText = this.mem.readU32(lParam + 24);
					const cChildren = this.mem.readI32(lParam + 40);
					const itemLParam = this.mem.readU32(lParam + 44);
					const text =
						(mask & 0x0001) !== 0 && pszText !== 0 && (pszText >>> 0) !== 0xffff_ffff
							? this.readStr(pszText, wide, 260)
							: '';
					const hItem = tv.nextItemHandle;
					tv.nextItemHandle = (tv.nextItemHandle + 4) >>> 0;
					tv.nodes.push({
						hItem,
						parentHItem,
						text,
						expanded: parentHItem === 0,
						hasChildren: cChildren !== 0,
						lParam: itemLParam,
					});
					if (tv.selectedHItem === 0) tv.selectedHItem = hItem;
					this.emitWindowTree();
					return hItem;
				}
				case 0x1101: { // TVM_DELETEITEM
					if (isRoot(lParam)) {
						tv.nodes = [];
						tv.selectedHItem = 0;
					} else {
						const toRemove = new Set<number>([lParam >>> 0]);
						let changed = true;
						while (changed) {
							changed = false;
							for (const n of tv.nodes) {
								if (toRemove.has(n.parentHItem) && !toRemove.has(n.hItem)) {
									toRemove.add(n.hItem);
									changed = true;
								}
							}
						}
						tv.nodes = tv.nodes.filter((n) => !toRemove.has(n.hItem));
						if (toRemove.has(tv.selectedHItem)) tv.selectedHItem = tv.nodes[0]?.hItem ?? 0;
					}
					this.emitWindowTree();
					return 1;
				}
				case 0x1102: { // TVM_EXPAND
					const node = tv.nodes.find((n) => n.hItem === (lParam >>> 0));
					if (!node) return 0;
					const action = wParam & 0x0003;
					if (action === 1) node.expanded = false;
					else if (action === 2) node.expanded = true;
					else if (action === 3) node.expanded = !node.expanded;
					this.emitWindowTree();
					return 1;
				}
				case 0x1105: // TVM_GETCOUNT
					return tv.nodes.length;
				case 0x110a: { // TVM_GETNEXTITEM
					const code = wParam & 0xffff;
					const cur = lParam >>> 0;
					if (code === 0 /* TVGN_ROOT */) {
						return tv.nodes.find((n) => n.parentHItem === 0)?.hItem ?? 0;
					}
					if (code === 9 /* TVGN_CARET */) {
						return tv.selectedHItem;
					}
					if (code === 4 /* TVGN_CHILD */) {
						const parent = isRoot(cur) ? 0 : cur;
						return tv.nodes.find((n) => n.parentHItem === parent)?.hItem ?? 0;
					}
					if (code === 3 /* TVGN_PARENT */) {
						return tv.nodes.find((n) => n.hItem === cur)?.parentHItem ?? 0;
					}
					if (code === 1 /* TVGN_NEXT */ || code === 2 /* TVGN_PREVIOUS */) {
						const node = tv.nodes.find((n) => n.hItem === cur);
						if (!node) return 0;
						const siblings = tv.nodes.filter((n) => n.parentHItem === node.parentHItem);
						const idx = siblings.findIndex((n) => n.hItem === cur);
						if (idx < 0) return 0;
						return code === 1 ? (siblings[idx + 1]?.hItem ?? 0) : (siblings[idx - 1]?.hItem ?? 0);
					}
					return 0;
				}
				case 0x110b: { // TVM_SELECTITEM
					tv.selectedHItem = lParam >>> 0;
					this.emitWindowTree();
					return 1;
				}
				case 0x110c: // TVM_GETITEMA
				case 0x113e: { // TVM_GETITEMW
					if (lParam === 0) return 0;
					const wide = msg === 0x113e;
					const mask = this.mem.readU32(lParam + 0);
					const hItem = this.mem.readU32(lParam + 4);
					const node = tv.nodes.find((n) => n.hItem === hItem);
					if (!node) return 0;
					if ((mask & 0x0001) !== 0) {
						const pszText = this.mem.readU32(lParam + 16);
						const cchMax = this.mem.readI32(lParam + 20);
						if (pszText !== 0 && cchMax > 0) {
							this.writeStr(pszText, node.text, wide, cchMax);
						}
					}
					if ((mask & 0x0004) !== 0) {
						this.mem.writeU32(lParam + 36, node.lParam >>> 0);
					}
					if ((mask & 0x0008) !== 0) {
						let st = 0;
						if (node.hItem === tv.selectedHItem) st |= 0x0002;
						if (node.expanded) st |= 0x0020;
						this.mem.writeU32(lParam + 8, st);
					}
					if ((mask & 0x0040) !== 0) {
						this.mem.writeU32(lParam + 32, node.hasChildren ? 1 : 0);
					}
					return 1;
				}
				case 0x110d: // TVM_SETITEMA
				case 0x113f: { // TVM_SETITEMW
					if (lParam === 0) return 0;
					const wide = msg === 0x113f;
					const mask = this.mem.readU32(lParam + 0);
					const hItem = this.mem.readU32(lParam + 4);
					const node = tv.nodes.find((n) => n.hItem === hItem);
					if (!node) return 0;
					if ((mask & 0x0001) !== 0) {
						const pszText = this.mem.readU32(lParam + 16);
						if (pszText !== 0 && (pszText >>> 0) !== 0xffff_ffff) {
							node.text = this.readStr(pszText, wide, 260);
						}
					}
					if ((mask & 0x0004) !== 0) {
						node.lParam = this.mem.readU32(lParam + 36);
					}
					if ((mask & 0x0040) !== 0) {
						node.hasChildren = this.mem.readI32(lParam + 32) !== 0;
					}
					this.emitWindowTree();
					return 1;
				}
				default:
					return 0;
			}
		}

		// msctls_statusbar32 (SB_SETTEXTA/W, SB_SETPARTS, SB_GETPARTS, WM_SIZE)
		if (cls === 'msctls_statusbar32') {
			if (!win.statusParts) win.statusParts = [];
			if (msg === WM_SIZE) {
				const parent = this.windows.get(win.parentHwnd);
				if (parent) {
					const sbH = Math.max(18, win.height || 20);
					this.resizeWindowSurface(win, 0, Math.max(0, parent.height - sbH), Math.max(1, parent.width), sbH);
					this.emitWindowTree();
				}
				return 0;
			}
			if (msg === 0x0404 /* SB_SETPARTS */) {
				const count = Math.max(0, Math.min(16, wParam | 0));
				while (win.statusParts.length < count) win.statusParts.push('');
				win.statusParts.length = count;
				this.emitWindowTree();
				return 1;
			}
			if (msg === 0x0401 /* SB_SETTEXTA */ || msg === 0x040b /* SB_SETTEXTW */) {
				const part = wParam & 0xff;
				const wide = msg === 0x040b || isWide;
				const text = lParam !== 0 ? this.readStr(lParam, wide) : '';
				if (part === 255 /* SB_SIMPLEID */) {
					win.statusSimpleText = text;
					if (win.statusSimple) {
						win.text = text;
					}
				} else {
					while (win.statusParts.length <= part) win.statusParts.push('');
					win.statusParts[part] = text;
					if (!win.statusSimple) {
						win.text = win.statusParts.filter(Boolean).join('   |   ');
					}
				}
				this.emitWindowTree();
				return 1;
			}
			if (msg === 0x0402 /* SB_GETTEXTA */ || msg === 0x040d /* SB_GETTEXTW */) {
				const part = wParam & 0xff;
				const wide = msg === 0x040d || isWide;
				const text = part === 255 ? (win.statusSimpleText ?? '') : (win.statusParts[part] ?? '');
				if (lParam !== 0) {
					this.writeStr(lParam, text, wide);
				}
				return text.length & 0xffff;
			}
			if (msg === 0x0409 /* SB_SIMPLE */) {
				win.statusSimple = wParam !== 0;
				win.text = win.statusSimple
					? (win.statusSimpleText ?? '')
					: win.statusParts.filter(Boolean).join('   |   ');
				this.emitWindowTree();
				return 1;
			}
			if (msg === 0x040a /* SB_GETRECT */) {
				const part = Math.max(0, wParam | 0);
				if (lParam !== 0) {
					const count = Math.max(1, win.statusParts.length);
					const segW = Math.max(1, Math.floor(win.width / count));
					const left = Math.min(win.width, part * segW);
					const right = part === count - 1 ? win.width : Math.min(win.width, left + segW);
					this.mem.writeU32(lParam + 0, left >>> 0);
					this.mem.writeU32(lParam + 4, 0);
					this.mem.writeU32(lParam + 8, right >>> 0);
					this.mem.writeU32(lParam + 12, Math.max(1, win.height) >>> 0);
				}
				return 1;
			}
			if (msg === 0x0406 /* SB_GETPARTS */) {
				return Math.max(1, win.statusParts.length);
			}
		}

		// msctls_trackbar32 (TBM_*)
		if (cls === 'msctls_trackbar32') {
			if (!win.trackbar) win.trackbar = { min: 0, max: 100, pos: 0 };
			switch (msg) {
				case 0x0400: // TBM_GETPOS
					return win.trackbar.pos >>> 0;
				case 0x0401: // TBM_GETRANGEMIN
					return win.trackbar.min >>> 0;
				case 0x0402: // TBM_GETRANGEMAX
					return win.trackbar.max >>> 0;
				case 0x0405: { // TBM_SETPOS
					const nextPos = Math.max(win.trackbar.min, Math.min(win.trackbar.max, lParam | 0));
					if (win.trackbar.pos !== nextPos) {
						win.trackbar.pos = nextPos;
						this.emitWindowTree();
					}
					return 0;
				}
				case 0x0406: { // TBM_SETRANGE
					const minVal = (lParam << 16) >> 16;
					const maxVal = lParam >> 16;
					win.trackbar.min = minVal;
					win.trackbar.max = Math.max(minVal, maxVal);
					win.trackbar.pos = Math.max(win.trackbar.min, Math.min(win.trackbar.max, win.trackbar.pos));
					this.emitWindowTree();
					return 0;
				}
				case 0x0407: { // TBM_SETRANGEMIN
					win.trackbar.min = lParam | 0;
					win.trackbar.pos = Math.max(win.trackbar.min, win.trackbar.pos);
					this.emitWindowTree();
					return 0;
				}
				case 0x0408: { // TBM_SETRANGEMAX
					win.trackbar.max = Math.max(win.trackbar.min, lParam | 0);
					win.trackbar.pos = Math.min(win.trackbar.max, win.trackbar.pos);
					this.emitWindowTree();
					return 0;
				}
				default:
					return 0;
			}
		}

		// msctls_progress32 (PBM_*)
		if (cls === 'msctls_progress32') {
			if (!win.progress) win.progress = { min: 0, max: 100, pos: 0, step: 10 };
			const p = win.progress;
			switch (msg) {
				case 0x0401: { // PBM_SETRANGE
					const prev = (((p.max & 0xffff) << 16) | (p.min & 0xffff)) >>> 0;
					p.min = lParam & 0xffff;
					p.max = Math.max(p.min, (lParam >>> 16) & 0xffff);
					p.pos = Math.max(p.min, Math.min(p.max, p.pos));
					this.emitWindowTree();
					return prev;
				}
				case 0x0402: { // PBM_SETPOS
					const prev = p.pos;
					p.pos = Math.max(p.min, Math.min(p.max, wParam | 0));
					this.emitWindowTree();
					return prev >>> 0;
				}
				case 0x0403: { // PBM_DELTAPOS
					const prev = p.pos;
					p.pos = Math.max(p.min, Math.min(p.max, p.pos + (wParam | 0)));
					this.emitWindowTree();
					return prev >>> 0;
				}
				case 0x0404: { // PBM_SETSTEP
					const prev = p.step;
					p.step = wParam | 0;
					return prev >>> 0;
				}
				case 0x0405: { // PBM_STEPIT
					const prev = p.pos;
					const span = Math.max(1, p.max - p.min);
					let next = p.pos + p.step;
					if (next > p.max) next = p.min + ((next - p.min) % (span + 1));
					p.pos = Math.max(p.min, Math.min(p.max, next));
					this.emitWindowTree();
					return prev >>> 0;
				}
				case 0x0406: { // PBM_SETRANGE32
					const prev = (((p.max & 0xffff) << 16) | (p.min & 0xffff)) >>> 0;
					p.min = wParam | 0;
					p.max = Math.max(p.min, lParam | 0);
					p.pos = Math.max(p.min, Math.min(p.max, p.pos));
					this.emitWindowTree();
					return prev;
				}
				case 0x0407: { // PBM_GETRANGE
					if (lParam !== 0) {
						this.mem.writeU32(lParam + 0, p.min >>> 0);
						this.mem.writeU32(lParam + 4, p.max >>> 0);
					}
					return (wParam !== 0 ? p.min : p.max) >>> 0;
				}
				case 0x0408: // PBM_GETPOS
					return p.pos >>> 0;
				default:
					return 0;
			}
		}

		// msctls_updown32 (UDM_*)
		if (cls === 'msctls_updown32') {
			if (!win.updown) win.updown = { min: 0, max: 100, pos: 0, buddyHwnd: 0 };
			const ud = win.updown;
			const clampUd = (v: number): number => {
				const lo = Math.min(ud.min, ud.max);
				const hi = Math.max(ud.min, ud.max);
				return Math.max(lo, Math.min(hi, v));
			};
			const syncBuddy = (): void => {
				if (ud.buddyHwnd !== 0 && (win.style & 0x0002 /* UDS_SETBUDDYINT */) !== 0) {
					const buddy = this.windows.get(ud.buddyHwnd);
					if (buddy) {
						buddy.text = String(ud.pos);
						buddy.editTextVersion = (buddy.editTextVersion ?? 0) + 1;
					}
				}
			};
			switch (msg) {
				case 0x0465: { // UDM_SETRANGE
					ud.max = (lParam << 16) >> 16;
					ud.min = lParam >> 16;
					ud.pos = clampUd(ud.pos);
					this.emitWindowTree();
					return 0;
				}
				case 0x0466: // UDM_GETRANGE
					return (((ud.min & 0xffff) << 16) | (ud.max & 0xffff)) >>> 0;
				case 0x0467: { // UDM_SETPOS
					const prev = ud.pos;
					ud.pos = clampUd((lParam << 16) >> 16);
					syncBuddy();
					this.emitWindowTree();
					return prev & 0xffff;
				}
				case 0x0468: // UDM_GETPOS
					return ud.pos & 0xffff;
				case 0x0469: { // UDM_SETBUDDY
					const prev = ud.buddyHwnd;
					ud.buddyHwnd = wParam >>> 0;
					this.emitWindowTree();
					return prev >>> 0;
				}
				case 0x046a: // UDM_GETBUDDY
					return ud.buddyHwnd >>> 0;
				case 0x046f: { // UDM_SETRANGE32
					ud.min = wParam | 0;
					ud.max = lParam | 0;
					ud.pos = clampUd(ud.pos);
					this.emitWindowTree();
					return 0;
				}
				case 0x0470: { // UDM_GETRANGE32
					if (wParam !== 0) this.mem.writeU32(wParam, ud.min >>> 0);
					if (lParam !== 0) this.mem.writeU32(lParam, ud.max >>> 0);
					return 0;
				}
				case 0x0471: { // UDM_SETPOS32
					const prev = ud.pos;
					ud.pos = clampUd(lParam | 0);
					syncBuddy();
					this.emitWindowTree();
					return prev >>> 0;
				}
				case 0x0472: { // UDM_GETPOS32
					if (lParam !== 0) this.mem.writeU32(lParam, 0);
					return ud.pos >>> 0;
				}
				default:
					return 0;
			}
		}

		// SysHeader32 (HDM_*)
		if (cls === 'sysheader32') {
			if (!win.headerItems) win.headerItems = [];
			switch (msg) {
				case 0x1200: // HDM_GETITEMCOUNT
					return win.headerItems.length;
				case 0x1201: // HDM_INSERTITEMA
				case 0x120a: { // HDM_INSERTITEMW
					if (lParam === 0) return 0xffff_ffff;
					const wide = msg === 0x120a || isWide;
					const mask = this.mem.readU32(lParam + 0);
					const cxy = (mask & 0x01 /* HDI_WIDTH */) !== 0 ? this.mem.readI32(lParam + 4) : 80;
					const pszText = this.mem.readU32(lParam + 8);
					const text = (mask & 0x02 /* HDI_TEXT */) !== 0 && pszText !== 0 ? this.readStr(pszText, wide, 256) : '';
					const fmt = (mask & 0x04 /* HDI_FORMAT */) !== 0 ? this.mem.readI32(lParam + 20) : 0;
					const itemParam = (mask & 0x08 /* HDI_LPARAM */) !== 0 ? this.mem.readU32(lParam + 24) : 0;
					const idx = Math.max(0, Math.min(win.headerItems.length, wParam | 0));
					win.headerItems.splice(idx, 0, { text, width: cxy, fmt, lParam: itemParam });
					this.emitWindowTree();
					return idx;
				}
				case 0x1202: { // HDM_DELETEITEM
					const idx = wParam | 0;
					if (idx < 0 || idx >= win.headerItems.length) return 0;
					win.headerItems.splice(idx, 1);
					this.emitWindowTree();
					return 1;
				}
				case 0x1203: // HDM_GETITEMA
				case 0x120b: { // HDM_GETITEMW
					const idx = wParam | 0;
					if (lParam === 0 || idx < 0 || idx >= win.headerItems.length) return 0;
					const wide = msg === 0x120b || isWide;
					const item = win.headerItems[idx];
					const mask = this.mem.readU32(lParam + 0);
					if ((mask & 0x01 /* HDI_WIDTH */) !== 0) this.mem.writeU32(lParam + 4, item.width >>> 0);
					if ((mask & 0x02 /* HDI_TEXT */) !== 0) {
						const pszText = this.mem.readU32(lParam + 8);
						const cchMax = this.mem.readI32(lParam + 16);
						if (pszText !== 0 && cchMax > 0) this.writeStr(pszText, item.text, wide, cchMax);
					}
					if ((mask & 0x04 /* HDI_FORMAT */) !== 0) this.mem.writeU32(lParam + 20, item.fmt >>> 0);
					if ((mask & 0x08 /* HDI_LPARAM */) !== 0) this.mem.writeU32(lParam + 24, item.lParam >>> 0);
					return 1;
				}
				case 0x1204: // HDM_SETITEMA
				case 0x120c: { // HDM_SETITEMW
					const idx = wParam | 0;
					if (lParam === 0 || idx < 0 || idx >= win.headerItems.length) return 0;
					const wide = msg === 0x120c || isWide;
					const item = win.headerItems[idx];
					const mask = this.mem.readU32(lParam + 0);
					if ((mask & 0x01) !== 0) item.width = this.mem.readI32(lParam + 4);
					if ((mask & 0x02) !== 0) {
						const pszText = this.mem.readU32(lParam + 8);
						if (pszText !== 0) item.text = this.readStr(pszText, wide, 256);
					}
					if ((mask & 0x04) !== 0) item.fmt = this.mem.readI32(lParam + 20);
					if ((mask & 0x08) !== 0) item.lParam = this.mem.readU32(lParam + 24);
					this.emitWindowTree();
					return 1;
				}
				case 0x1205: { // HDM_LAYOUT
					if (lParam === 0) return 0;
					const prc = this.mem.readU32(lParam + 0);
					const pwpos = this.mem.readU32(lParam + 4);
					const h = 20;
					if (prc !== 0 && pwpos !== 0) {
						const left = this.mem.readI32(prc + 0);
						const top = this.mem.readI32(prc + 4);
						const right = this.mem.readI32(prc + 8);
						this.mem.writeU32(pwpos + 0, win.hwnd >>> 0);
						this.mem.writeU32(pwpos + 4, 0);
						this.mem.writeU32(pwpos + 8, left >>> 0);
						this.mem.writeU32(pwpos + 12, top >>> 0);
						this.mem.writeU32(pwpos + 16, Math.max(0, right - left) >>> 0);
						this.mem.writeU32(pwpos + 20, h);
						this.mem.writeU32(pwpos + 24, 0x0014); // SWP_NOZORDER | SWP_NOACTIVATE
						this.mem.writeU32(prc + 4, (top + h) >>> 0);
					}
					return 1;
				}
				default:
					return 0;
			}
		}

		// tooltips_class32 (TTM_*)
		if (cls === 'tooltips_class32') {
			if (!win.tooltipState) win.tooltipState = { active: true, tools: [] };
			const tt = win.tooltipState;
			switch (msg) {
				case 0x0401: // TTM_ACTIVATE
					tt.active = wParam !== 0;
					return 0;
				case 0x0404: // TTM_ADDTOOLA
				case 0x0432: { // TTM_ADDTOOLW
					if (lParam === 0) return 0;
					const wide = msg === 0x0432 || isWide;
					const toolHwnd = this.mem.readU32(lParam + 8);
					const uId = this.mem.readU32(lParam + 12);
					const rect = {
						left: this.mem.readI32(lParam + 16),
						top: this.mem.readI32(lParam + 20),
						right: this.mem.readI32(lParam + 24),
						bottom: this.mem.readI32(lParam + 28),
					};
					const lpszText = this.mem.readU32(lParam + 36);
					const text =
						lpszText > 0xffff && lpszText !== 0xffff_ffff ? this.readStr(lpszText, wide, 512) : '';
					tt.tools.push({ hwnd: toolHwnd, id: uId, text, rect });
					return 1;
				}
				case 0x0405: // TTM_DELTOOLA
				case 0x0433: { // TTM_DELTOOLW
					if (lParam !== 0) {
						const toolHwnd = this.mem.readU32(lParam + 8);
						const uId = this.mem.readU32(lParam + 12);
						tt.tools = tt.tools.filter((t) => !(t.hwnd === toolHwnd && t.id === uId));
					}
					return 0;
				}
				case 0x040c: // TTM_UPDATETIPTEXTA
				case 0x0439: { // TTM_UPDATETIPTEXTW
					if (lParam !== 0) {
						const wide = msg === 0x0439 || isWide;
						const toolHwnd = this.mem.readU32(lParam + 8);
						const uId = this.mem.readU32(lParam + 12);
						const lpszText = this.mem.readU32(lParam + 36);
						const text =
							lpszText > 0xffff && lpszText !== 0xffff_ffff ? this.readStr(lpszText, wide, 512) : '';
						const found = tt.tools.find((t) => t.hwnd === toolHwnd && t.id === uId);
						if (found) found.text = text;
					}
					return 0;
				}
				case 0x040d: // TTM_GETTOOLCOUNT
					return tt.tools.length;
				case 0x041c: // TTM_POP
					return 0;
				default:
					return 0;
			}
		}

		// ToolbarWindow32 (TB_*)
		if (cls === 'toolbarwindow32') {
			if (!win.toolbarButtons) win.toolbarButtons = [];
			if (!win.toolbarIcons) win.toolbarIcons = [];
			if (!win.toolbarStrings) win.toolbarStrings = [];
			const readTbButton = (off: number, wide: boolean): Win32ToolbarButtonSnapshot => {
				const bitmapIndex = this.mem.readI32(off + 0);
				const id = this.mem.readI32(off + 4);
				const state = this.mem.readU8(off + 8);
				const style = this.mem.readU8(off + 9);
				const iString = this.mem.readU32(off + 16);
				let text = '';
				if (iString > 0xffff && iString < 0x7fff_0000) {
					text = this.readStr(iString, wide, 64);
				} else if (iString !== 0xffff_ffff && iString < win.toolbarStrings!.length) {
					text = win.toolbarStrings![iString] ?? '';
				}
				return { id, text, bitmapIndex, style, state };
			};
			switch (msg) {
				case 0x0413: { // TB_ADDBITMAP
					if (lParam === 0) return 0xffff_ffff;
					const nButtons = wParam | 0;
					const hInst = this.mem.readU32(lParam + 0) >>> 0;
					const nID = this.mem.readU32(lParam + 4) >>> 0;
					const startIdx = win.toolbarIcons.length;
					const icons = this.loadToolbarBitmapIcons(
						hInst,
						nID,
						win.toolbarBitmapWidth ?? 16,
						win.toolbarBitmapHeight ?? 15,
						nButtons,
					);
					if (icons.length === 0) return 0xffff_ffff;
					win.toolbarIcons.push(...icons);
					this.emitWindowTree();
					return startIdx;
				}
				case 0x0432: { // TB_LOADIMAGES
					const startIdx = win.toolbarIcons.length;
					const icons = this.loadToolbarBitmapIcons(
						lParam >>> 0,
						wParam >>> 0,
						win.toolbarBitmapWidth ?? 16,
						win.toolbarBitmapHeight ?? 15,
						0,
					);
					if (icons.length > 0) {
						win.toolbarIcons.push(...icons);
						this.emitWindowTree();
					}
					return startIdx;
				}
				case 0x0430: { // TB_SETIMAGELIST
					const prev = win.toolbarImageList ?? 0;
					win.toolbarImageList = lParam >>> 0;
					win.toolbarIcons = lParam !== 0 ? this.extractImageListIcons(lParam >>> 0) : [];
					this.emitWindowTree();
					return prev;
				}
				case 0x0431: // TB_GETIMAGELIST
					return win.toolbarImageList ?? 0;
				case 0x041e: { // TB_BUTTONSTRUCTSIZE
					const sz = wParam | 0;
					if (sz >= 20) win.toolbarButtonStructSize = sz;
					return 0;
				}
				case 0x041f: { // TB_SETBUTTONSIZE
					const dx = lParam & 0xffff;
					const dy = (lParam >>> 16) & 0xffff;
					if (dx > 0) win.toolbarButtonWidth = dx;
					if (dy > 0) win.toolbarButtonHeight = dy;
					return 1;
				}
				case 0x0420: { // TB_SETBITMAPSIZE
					const dx = lParam & 0xffff;
					const dy = (lParam >>> 16) & 0xffff;
					if (dx > 0) win.toolbarBitmapWidth = dx;
					if (dy > 0) win.toolbarBitmapHeight = dy;
					return 1;
				}
				case 0x041c: // TB_ADDSTRINGA
				case 0x044d: { // TB_ADDSTRINGW
					const wide = msg === 0x044d || isWide;
					const startIdx = win.toolbarStrings.length;
					if (wParam === 0 && lParam !== 0) {
						let p = lParam >>> 0;
						const step = wide ? 2 : 1;
						for (let guard = 0; guard < 128; guard++) {
							const s = this.readStr(p, wide, 128);
							if (s.length === 0) break;
							win.toolbarStrings.push(s);
							p = (p + (s.length + 1) * step) >>> 0;
						}
					} else if (wParam !== 0) {
						const str = this.moduleLookup?.loadString?.(wParam >>> 0, lParam & 0xffff);
						if (str) {
							for (const part of str.split('\0')) {
								if (part.length > 0) win.toolbarStrings.push(part);
							}
						}
					}
					return startIdx;
				}
				case 0x0414: // TB_ADDBUTTONSA
				case 0x0444: { // TB_ADDBUTTONSW
					const count = Math.max(0, Math.min(64, wParam | 0));
					if (lParam !== 0 && count > 0) {
						const wide = msg === 0x0444 || isWide;
						const stride = Math.max(20, win.toolbarButtonStructSize ?? 20);
						for (let i = 0; i < count; i++) {
							const off = (lParam + i * stride) >>> 0;
							win.toolbarButtons.push(readTbButton(off, wide));
						}
						this.emitWindowTree();
					}
					return 1;
				}
				case 0x0415: // TB_INSERTBUTTONA
				case 0x0443: { // TB_INSERTBUTTONW
					if (lParam !== 0) {
						const idx = Math.max(0, Math.min(win.toolbarButtons.length, wParam | 0));
						const wide = msg === 0x0443 || isWide;
						win.toolbarButtons.splice(idx, 0, readTbButton(lParam >>> 0, wide));
						this.emitWindowTree();
					}
					return 1;
				}
				case 0x0416: { // TB_DELETEBUTTON
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.toolbarButtons.length) {
						win.toolbarButtons.splice(idx, 1);
						this.emitWindowTree();
						return 1;
					}
					return 0;
				}
				case 0x0417: { // TB_GETBUTTON
					const idx = wParam | 0;
					const btn = win.toolbarButtons[idx];
					if (btn && lParam !== 0) {
						this.mem.writeU32(lParam + 0, btn.bitmapIndex >>> 0);
						this.mem.writeU32(lParam + 4, btn.id >>> 0);
						this.mem.writeU8(lParam + 8, btn.state & 0xff);
						this.mem.writeU8(lParam + 9, btn.style & 0xff);
						this.mem.writeU16(lParam + 10, 0);
						this.mem.writeU32(lParam + 12, 0);
						this.mem.writeU32(lParam + 16, 0xffff_ffff);
						return 1;
					}
					return 0;
				}
				case 0x0418: // TB_BUTTONCOUNT
					return win.toolbarButtons.length;
				case 0x0419: { // TB_COMMANDTOINDEX
					return win.toolbarButtons.findIndex((b) => b.id === (wParam | 0)) >>> 0;
				}
				case 0x0401: { // TB_ENABLEBUTTON
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					if (btn) {
						if ((lParam & 0xffff) !== 0) btn.state |= 0x04;
						else btn.state &= ~0x04;
						this.emitWindowTree();
					}
					return 1;
				}
				case 0x0402: { // TB_CHECKBUTTON
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					if (btn) {
						if ((lParam & 0xffff) !== 0) btn.state |= 0x01;
						else btn.state &= ~0x01;
						this.emitWindowTree();
					}
					return 1;
				}
				case 0x0404: { // TB_HIDEBUTTON
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					if (btn) {
						if ((lParam & 0xffff) !== 0) btn.state |= 0x08;
						else btn.state &= ~0x08;
						this.emitWindowTree();
					}
					return 1;
				}
				case 0x0409: { // TB_ISBUTTONENABLED
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					return btn && (btn.state & 0x04) !== 0 ? 1 : 0;
				}
				case 0x040a: { // TB_ISBUTTONCHECKED
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					return btn && (btn.state & 0x01) !== 0 ? 1 : 0;
				}
				case 0x040c: { // TB_ISBUTTONHIDDEN
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					return btn && (btn.state & 0x08) !== 0 ? 1 : 0;
				}
				case 0x0411: { // TB_SETSTATE
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					if (btn) {
						btn.state = lParam & 0xff;
						this.emitWindowTree();
						return 1;
					}
					return 0;
				}
				case 0x0412: { // TB_GETSTATE
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					return btn ? btn.state : 0xffff_ffff;
				}
				case 0x042b: { // TB_CHANGEBITMAP
					const btn = win.toolbarButtons.find((b) => b.id === (wParam | 0));
					if (btn) {
						btn.bitmapIndex = lParam & 0xffff;
						this.emitWindowTree();
						return 1;
					}
					return 0;
				}
				case 0x041d: { // TB_GETITEMRECT
					const idx = Math.max(0, wParam | 0);
					const bw = win.toolbarButtonWidth ?? 24;
					const bh = win.toolbarButtonHeight ?? 22;
					if (lParam !== 0) {
						this.mem.writeU32(lParam + 0, idx * bw);
						this.mem.writeU32(lParam + 4, 0);
						this.mem.writeU32(lParam + 8, (idx + 1) * bw);
						this.mem.writeU32(lParam + 12, bh);
					}
					return 1;
				}
				case 0x0421: { // TB_AUTOSIZE
					const parentWin = this.windows.get(win.parentHwnd);
					if (parentWin && parentWin.width > 0) {
						const newW = parentWin.width;
						const newH = Math.max(26, (win.toolbarButtonHeight ?? 22) + 6);
						if (win.width !== newW || win.height !== newH) {
							win.width = newW;
							win.height = newH;
							this.emitWindowTree();
						}
					}
					return 0;
				}
				default:
					break;
			}
		}

		// COMBOBOX (CB_*)
		if (cls === 'combobox') {
			if (!win.listItems) win.listItems = [];
			if (!win.listItemData) win.listItemData = [];
			if (win.selectedIndex === undefined) win.selectedIndex = -1;
			switch (msg) {
				case 0x0143: // CB_ADDSTRING
				case 0x014a: { // CB_INSERTSTRING
					const text = lParam !== 0 ? this.readStr(lParam, isWide) : '';
					const idx = msg === 0x014a && (wParam | 0) >= 0 && (wParam | 0) <= win.listItems.length
						? (wParam | 0)
						: win.listItems.length;
					win.listItems.splice(idx, 0, text);
					win.listItemData.splice(idx, 0, 0);
					if (win.selectedIndex < 0) {
						win.selectedIndex = 0;
						win.text = win.listItems[0] ?? '';
					}
					this.emitWindowTree();
					return idx;
				}
				case 0x0144: { // CB_DELETESTRING
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.listItems.length) {
						win.listItems.splice(idx, 1);
						win.listItemData.splice(idx, 1);
						if (win.selectedIndex === idx) win.selectedIndex = -1;
						else if (win.selectedIndex > idx) win.selectedIndex--;
						this.emitWindowTree();
						return win.listItems.length;
					}
					return 0xffff_ffff;
				}
				case 0x0146: // CB_GETCOUNT
					return win.listItems.length;
				case 0x0147: // CB_GETCURSEL
					return win.selectedIndex >>> 0;
				case 0x014c: // CB_FINDSTRING
				case 0x014d: // CB_SELECTSTRING
				case 0x0158: { // CB_FINDSTRINGEXACT
					const needle = lParam !== 0 ? this.readStr(lParam, isWide).toLowerCase() : '';
					const exact = msg === 0x0158;
					const n = win.listItems.length;
					if (n === 0) return 0xffff_ffff;
					const startAfter = wParam | 0;
					const first = startAfter < 0 || startAfter >= n - 1 ? 0 : startAfter + 1;
					for (let step = 0; step < n; step++) {
						const idx = (first + step) % n;
						const item = win.listItems[idx].toLowerCase();
						const match = exact ? item === needle : item.startsWith(needle);
						if (match) {
							if (msg === 0x014d) {
								win.selectedIndex = idx;
								win.text = win.listItems[idx];
								this.emitWindowTree();
							}
							return idx >>> 0;
						}
					}
					return 0xffff_ffff;
				}
				case 0x014f: // CB_SHOWDROPDOWN
					return 1;
				case 0x014e: { // CB_SETCURSEL
					const idx = wParam | 0;
					if (idx < 0 || idx >= win.listItems.length) {
						if (win.selectedIndex !== -1) this.windowTreeVersion++;
						win.selectedIndex = -1;
						return 0xffff_ffff;
					}
					win.selectedIndex = idx;
					win.text = win.listItems[idx];
					this.emitWindowTree();
					return idx;
				}
				case 0x0148: { // CB_GETLBTEXT
					const idx = wParam | 0;
					if (idx < 0 || idx >= win.listItems.length || lParam === 0) return 0xffff_ffff;
					return this.writeStr(lParam, win.listItems[idx], isWide, 512);
				}
				case 0x0149: { // CB_GETLBTEXTLEN
					const idx = wParam | 0;
					return idx >= 0 && idx < win.listItems.length ? win.listItems[idx].length : 0xffff_ffff;
				}
				case 0x014b: // CB_RESETCONTENT
					win.listItems = [];
					win.listItemData = [];
					win.selectedIndex = -1;
					this.emitWindowTree();
					return 0;
				case 0x0150: { // CB_GETITEMDATA
					const idx = wParam | 0;
					return idx >= 0 && idx < win.listItemData.length ? (win.listItemData[idx] >>> 0) : 0;
				}
				case 0x0151: { // CB_SETITEMDATA
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.listItemData.length) {
						win.listItemData[idx] = lParam >>> 0;
						return 0;
					}
					return 0xffff_ffff;
				}
				default:
					return null;
			}
		}

		// LISTBOX (LB_*)
		if (cls === 'listbox') {
			if (!win.listItems) win.listItems = [];
			if (!win.listItemData) win.listItemData = [];
			if (win.selectedIndex === undefined) win.selectedIndex = -1;
			switch (msg) {
				case 0x0180: // LB_ADDSTRING
				case 0x0181: { // LB_INSERTSTRING
					const text = lParam !== 0 ? this.readStr(lParam, isWide) : '';
					const idx = msg === 0x0181 && (wParam | 0) >= 0 && (wParam | 0) <= win.listItems.length
						? (wParam | 0)
						: win.listItems.length;
					win.listItems.splice(idx, 0, text);
					win.listItemData.splice(idx, 0, 0);
					this.emitWindowTree();
					return idx;
				}
				case 0x0182: { // LB_DELETESTRING
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.listItems.length) {
						win.listItems.splice(idx, 1);
						win.listItemData.splice(idx, 1);
						this.emitWindowTree();
						return win.listItems.length;
					}
					return 0xffff_ffff;
				}
				case 0x0184: // LB_RESETCONTENT
					win.listItems = [];
					win.listItemData = [];
					win.selectedIndex = -1;
					this.emitWindowTree();
					return 0;
				case 0x0186: { // LB_SETCURSEL
					const idx = wParam | 0;
					win.selectedIndex = idx >= 0 && idx < win.listItems.length ? idx : -1;
					this.emitWindowTree();
					return win.selectedIndex >>> 0;
				}
				case 0x0188: // LB_GETCURSEL
					return win.selectedIndex >>> 0;
				case 0x0189: { // LB_GETTEXT
					const idx = wParam | 0;
					if (idx < 0 || idx >= win.listItems.length || lParam === 0) return 0xffff_ffff;
					return this.writeStr(lParam, win.listItems[idx], isWide, 1024);
				}
				case 0x018a: { // LB_GETTEXTLEN
					const idx = wParam | 0;
					return idx >= 0 && idx < win.listItems.length ? win.listItems[idx].length : 0xffff_ffff;
				}
				case 0x018b: // LB_GETCOUNT
					return win.listItems.length;
				case 0x018c: // LB_SELECTSTRING
				case 0x018f: // LB_FINDSTRING
				case 0x01a2: { // LB_FINDSTRINGEXACT
					const needle = lParam !== 0 ? this.readStr(lParam, isWide).toLowerCase() : '';
					const exact = msg === 0x01a2;
					const n = win.listItems.length;
					if (n === 0) return 0xffff_ffff;
					const startAfter = wParam | 0;
					const first = startAfter < 0 || startAfter >= n - 1 ? 0 : startAfter + 1;
					for (let step = 0; step < n; step++) {
						const idx = (first + step) % n;
						const item = win.listItems[idx].toLowerCase();
						const match = exact ? item === needle : item.startsWith(needle);
						if (match) {
							if (msg === 0x018c) {
								win.selectedIndex = idx;
								this.emitWindowTree();
							}
							return idx >>> 0;
						}
					}
					return 0xffff_ffff;
				}
				case 0x0199: { // LB_GETITEMDATA
					const idx = wParam | 0;
					return idx >= 0 && idx < win.listItemData.length ? (win.listItemData[idx] >>> 0) : 0;
				}
				case 0x019a: { // LB_SETITEMDATA
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.listItemData.length) {
						win.listItemData[idx] = lParam >>> 0;
						return 0;
					}
					return 0xffff_ffff;
				}
				default:
					return null;
			}
		}

		return null;
	}

	private loadMenuFromResource(hInstance: number, nameOrId: number | string): number {
		const hmenu = this.nextMenu;
		this.nextMenu += 4;
		const menu: GuestMenu = { hmenu, items: [] };
		this.menus.set(hmenu, menu);

		const res = this.moduleLookup?.findResource?.(hInstance, RT_MENU, nameOrId);
		if (!res || res.data.byteLength < 4) return hmenu;

		const view = new DataView(res.data.buffer, res.data.byteOffset, res.data.byteLength);
		const version = view.getUint16(0, true);
		const offset = view.getUint16(2, true);
		if (version !== 0 && version !== 1) return hmenu;

		const readUtf16Z = (start: number): { text: string; next: number } => {
			let out = '';
			let p = start;
			while (p + 2 <= view.byteLength) {
				const ch = view.getUint16(p, true);
				p += 2;
				if (ch === 0) break;
				out += String.fromCharCode(ch);
			}
			return { text: out, next: p };
		};

		const parseStd = (start: number, target: GuestMenu, depth: number): number => {
			let pos = start;
			if (depth > 8) return pos;
			while (pos + 2 <= view.byteLength) {
				const flags = view.getUint16(pos, true);
				pos += 2;
				const isPopup = (flags & 0x0010) !== 0;
				const isEnd = (flags & 0x0080) !== 0;
				let id = 0;
				if (!isPopup) {
					if (pos + 2 > view.byteLength) break;
					id = view.getUint16(pos, true);
					pos += 2;
				}
				const str = readUtf16Z(pos);
				pos = str.next;
				let subMenu: number | undefined;
				if (isPopup) {
					const subHmenu = this.nextMenu;
					this.nextMenu += 4;
					const sub: GuestMenu = { hmenu: subHmenu, items: [] };
					this.menus.set(subHmenu, sub);
					pos = parseStd(pos, sub, depth + 1);
					subMenu = subHmenu;
				}
				const normFlags = !isPopup && id === 0 && str.text.length === 0 ? (flags | 0x0800) : flags;
				target.items.push({ id, text: str.text, flags: normFlags, subMenu });
				if (isEnd) break;
			}
			return pos;
		};

		const parseExt = (start: number, target: GuestMenu, depth: number): number => {
			let pos = start;
			if (depth > 8) return pos;
			while (pos + 14 <= view.byteLength) {
				pos = (pos + 3) & ~3;
				if (pos + 14 > view.byteLength) break;
				const fType = view.getUint32(pos, true);
				const fState = view.getUint32(pos + 4, true);
				const id = view.getUint32(pos + 8, true);
				const resInfo = view.getUint16(pos + 12, true);
				pos += 14;
				const isPopup = (resInfo & 0x0001) !== 0;
				const isEnd = (resInfo & 0x0080) !== 0;
				const str = readUtf16Z(pos);
				pos = str.next;
				let subMenu: number | undefined;
				if (isPopup) {
					pos = (pos + 3) & ~3;
					if (pos + 4 <= view.byteLength) pos += 4; // dwHelpId
					const subHmenu = this.nextMenu;
					this.nextMenu += 4;
					const sub: GuestMenu = { hmenu: subHmenu, items: [] };
					this.menus.set(subHmenu, sub);
					pos = parseExt(pos, sub, depth + 1);
					subMenu = subHmenu;
				}
				let normFlags = fType | (fState & 0x000b) | (isPopup ? 0x0010 : 0);
				if (!isPopup && id === 0 && str.text.length === 0) {
					normFlags |= 0x0800; // MF_SEPARATOR
				}
				target.items.push({ id, text: str.text, flags: normFlags, subMenu });
				if (isEnd) break;
			}
			return pos;
		};

		if (version === 0) {
			parseStd(4 + offset, menu, 0);
		} else {
			parseExt(4 + offset, menu, 0);
		}
		return hmenu;
	}

	private resizeWindowSurface(win: GuestWindow, x: number, y: number, width: number, height: number): void {
		if (win.x !== x || win.y !== y || win.width !== width || win.height !== height) {
			this.windowTreeVersion++;
		}
		win.x = x;
		win.y = y;
		if (win.width !== width || win.height !== height) {
			let bgColor = this.gdi.getSysColor(15);
			const cls = this.windowClasses.get(win.className.toLowerCase());
			if (cls && cls.hBrush) {
				const brushObj = this.gdi.getObject(this.resolveClassBackgroundBrush(cls.hBrush));
				if (brushObj && brushObj.kind === 'brush' && brushObj.colorRef >= 0) {
					bgColor = brushObj.colorRef;
				}
			}
			const nextSurface = createSurface(width, height, bgColor);
			// Preserve overlapping pixels using actual clamped surface dimensions
			const copyW = Math.min(win.surface.width, nextSurface.width);
			const copyH = Math.min(win.surface.height, nextSurface.height);
			for (let row = 0; row < copyH; row++) {
				const srcOff = row * win.surface.width * 4;
				const dstOff = row * nextSurface.width * 4;
				nextSurface.rgba.set(win.surface.rgba.subarray(srcOff, srcOff + copyW * 4), dstOff);
			}
			win.width = nextSurface.width;
			win.height = nextSurface.height;
			win.surface = nextSurface;
			win.framebuffer = nextSurface.rgba;
			win.dirty = true;
			win.needsPaint = true;
			this.gdi.rebindWindowSurface(win.hwnd, nextSurface);
		}
	}

	private syncDibDc(hdc: number): void {
		if (hdc !== 0) this.gdi.syncDibSection(hdc, this.mem);
	}

	// the activation messages USER sends when a top-level window is shown or made active;
	// games such as Cave Story spin in GetMessage until WM_ACTIVATE(WA_ACTIVE) marks them
	// active, and others pause on WA_INACTIVE
	private notifiedActiveHwnd = 0;

	private async sendTopLevelActivation(hwnd: number): Promise<void> {
		const win = this.windows.get(hwnd);
		if (!win || win.parentHwnd !== 0 || (win.style & WS_CHILD) !== 0) return;
		if ((win.exStyle & 0x0800_0000) !== 0 /* WS_EX_NOACTIVATE */ || !win.enabled) return;
		this.activeHwnd = hwnd;
		if (this.notifiedActiveHwnd === hwnd) return;
		const invoke = this.callbacks.onInvokeWndProc;
		if (!invoke) return;
		const prevHwnd = this.windows.has(this.notifiedActiveHwnd) ? this.notifiedActiveHwnd : 0;
		this.notifiedActiveHwnd = hwnd;
		const prev = prevHwnd !== 0 ? this.windows.get(prevHwnd) : undefined;
		if (prev && prev.wndProc !== 0) {
			const prevMin = (prev.style & WS_MINIMIZE) !== 0 ? 0x1_0000 : 0;
			await invoke(prev.wndProc, prevHwnd, 0x0086 /* WM_NCACTIVATE */, 0, 0);
			await invoke(prev.wndProc, prevHwnd, WM_ACTIVATE, prevMin /* WA_INACTIVE */, hwnd);
		}
		if (win.wndProc === 0) return;
		if (!prev) await invoke(win.wndProc, hwnd, 0x001c /* WM_ACTIVATEAPP */, 1, 0);
		const minimized = (win.style & WS_MINIMIZE) !== 0 ? 0x1_0000 : 0;
		await invoke(win.wndProc, hwnd, 0x0086 /* WM_NCACTIVATE */, 1, 0);
		await invoke(win.wndProc, hwnd, WM_ACTIVATE, (minimized | 1) /* WA_ACTIVE */ >>> 0, prevHwnd);
		let focusOwner = this.windows.get(this.focusHwnd);
		let guard = 0;
		while (focusOwner && focusOwner.parentHwnd !== 0 && guard++ < 32) focusOwner = this.windows.get(focusOwner.parentHwnd);
		if (focusOwner?.hwnd === hwnd && this.focusHwnd !== hwnd) return;
		const prevFocus = this.focusHwnd !== hwnd ? this.focusHwnd : prevHwnd;
		this.focusHwnd = hwnd;
		await invoke(win.wndProc, hwnd, WM_SETFOCUS, prevFocus, 0);
	}

	private markDcDirty(hdc: number): void {
		const dc = this.gdi.getDc(hdc);
		if (!dc) return;
		if (dc.hwnd) {
			const win = this.windows.get(dc.hwnd);
			if (win) win.dirty = true;
		}
		if (dc.isMemoryDc) {
			this.gdi.flushDibSectionToMem(hdc, this.mem);
		}
	}

	private findOrCreateDlgItem(hDlg: number, nID: number): GuestWindow {
		const id16 = nID & 0xffff;
		for (const w of this.windows.values()) {
			if (w.parentHwnd === hDlg && (w.controlId & 0xffff) === id16) {
				return w;
			}
		}
		const hwnd = this.nextHwnd;
		this.nextHwnd += 4;
		const surface = createSurface(80, 24, this.gdi.getSysColor(15));
		const child: GuestWindow = {
			hwnd,
			parentHwnd: hDlg,
			className: 'STATIC',
			isStandardControl: true,
			text: '',
			x: 0,
			y: 0,
			width: 80,
			height: 24,
			style: WS_CHILD | WS_VISIBLE,
			exStyle: 0,
			controlId: nID,
			visible: true,
			enabled: true,
			wndProc: 0,
			hMenu: 0,
			framebuffer: surface.rgba,
			surface,
			dirty: false,
			userData: 0,
			checkedState: 0,
			extraBytes: new Map(),
		};
		this.windows.set(hwnd, child);
		return child;
	}

	private getEnumeratedFonts(): Array<{ name: string; pitchAndFamily: number; charSet: number }> {
		const baseFonts: Array<{ name: string; pitchAndFamily: number; charSet: number }> = [
			{ name: 'Arial', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Arial Black', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Calibri', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Cambria', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Comic Sans MS', pitchAndFamily: 0x42, charSet: 0 },
			{ name: 'Consolas', pitchAndFamily: 0x31, charSet: 0 },
			{ name: 'Courier New', pitchAndFamily: 0x31, charSet: 0 },
			{ name: 'DejaVu Sans', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'DejaVu Sans Mono', pitchAndFamily: 0x31, charSet: 0 },
			{ name: 'DejaVu Serif', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Fixedsys', pitchAndFamily: 0x31, charSet: 0 },
			{ name: 'Franklin Gothic Medium', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Georgia', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Impact', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Liberation Mono', pitchAndFamily: 0x31, charSet: 0 },
			{ name: 'Liberation Sans', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Liberation Serif', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Lucida Console', pitchAndFamily: 0x31, charSet: 0 },
			{ name: 'Lucida Sans Unicode', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Marlett', pitchAndFamily: 0x02, charSet: 2 },
			{ name: 'Microsoft Sans Serif', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'MS Sans Serif', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'MS Serif', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Noto Sans', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Noto Serif', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Palatino Linotype', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Segoe UI', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Segoe UI Emoji', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Segoe UI Symbol', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Symbol', pitchAndFamily: 0x12, charSet: 2 },
			{ name: 'System', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Tahoma', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Terminal', pitchAndFamily: 0x31, charSet: 255 },
			{ name: 'Times New Roman', pitchAndFamily: 0x12, charSet: 0 },
			{ name: 'Trebuchet MS', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Verdana', pitchAndFamily: 0x22, charSet: 0 },
			{ name: 'Webdings', pitchAndFamily: 0x02, charSet: 2 },
			{ name: 'Wingdings', pitchAndFamily: 0x02, charSet: 2 },
			{ name: 'Wingdings 2', pitchAndFamily: 0x02, charSet: 2 },
			{ name: 'Wingdings 3', pitchAndFamily: 0x02, charSet: 2 },
		];

		const seen = new Set<string>(baseFonts.map((f) => f.name.toLowerCase()));
		if (typeof document !== 'undefined' && document.fonts) {
			try {
				for (const face of document.fonts) {
					const raw = (face.family || '').replace(/^['"]|['"]$/g, '').trim();
					if (!raw || raw.length > 31) continue;
					const lower = raw.toLowerCase();
					if (seen.has(lower)) continue;
					seen.add(lower);
					const isMono = /mono|courier|consolas|code|fixed|terminal|inconsolata/i.test(lower);
					const isSerif = !lower.includes('sans') && /serif|georgia|times|cambria|palatino|garamond/i.test(lower);
					baseFonts.push({
						name: raw,
						pitchAndFamily: isMono ? 0x31 : isSerif ? 0x12 : 0x22,
						charSet: 0,
					});
				}
			} catch {
				// Ignore document.fonts access errors in restricted environments.
			}
		}

		baseFonts.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
		return baseFonts;
	}

	private async invokeFontEnumCallback(
		cpu: X86Cpu,
		filterName: string,
		lpProc: number,
		lParam: number,
		isWide: boolean,
	): Promise<number> {
		if (fontEngineReady()) {
			// enumerate the era's installed families from the native font engine
			const entries = this.gdi.fonts.enumerate(filterName);
			let ret = 1;
			if (lpProc === 0 || entries.length === 0) return entries.length === 0 && filterName ? 0 : ret;
			const elfAddr = this.mem.heapAlloc(348, true);
			const ntmAddr = this.mem.heapAlloc(100, true);
			try {
				for (const e of entries) {
					this.mem.writeBytes(elfAddr, encodeEnumLogFontEx(e, isWide));
					this.mem.writeBytes(ntmAddr, encodeNewTextMetricEx(e.font, isWide));
					ret = await cpu.callGuestStdcallAsync(
						lpProc,
						[elfAddr, ntmAddr, e.fontType, lParam],
						async (addr) => {
							await this.dispatch(cpu, addr);
						},
						200_000,
					);
					if (ret === 0) break;
				}
			} finally {
				this.mem.heapFree(elfAddr);
				this.mem.heapFree(ntmAddr);
			}
			return ret;
		}
		const fonts = this.getEnumeratedFonts();
		const matched = filterName
			? fonts.filter((f) => f.name.toLowerCase() === filterName)
			: fonts;
		let lastRet = 1;
		if (lpProc !== 0 && matched.length > 0) {
			const elfSize = isWide ? 348 : 188;
			const ntmSize = 128;
			const elfAddr = this.mem.heapAlloc(elfSize, true);
			const ntmAddr = this.mem.heapAlloc(ntmSize, true);
			try {
				for (const font of matched) {
					this.mem.zero(elfAddr, elfSize);
					this.mem.writeU32(elfAddr + 0, (-13) >>> 0); // lfHeight
					this.mem.writeU32(elfAddr + 16, 400); // lfWeight = FW_NORMAL
					this.mem.writeU8(elfAddr + 23, font.charSet);
					this.mem.writeU8(elfAddr + 24, 3); // OUT_STROKE_PRECIS
					this.mem.writeU8(elfAddr + 25, 2); // CLIP_STROKE_PRECIS
					this.mem.writeU8(elfAddr + 26, 1); // DRAFT_QUALITY
					this.mem.writeU8(elfAddr + 27, font.pitchAndFamily);
					this.writeStr((elfAddr + 28) >>> 0, font.name, isWide, 32);
					if (isWide) {
						this.writeStr((elfAddr + 92) >>> 0, font.name, true, 64);
						this.writeStr((elfAddr + 220) >>> 0, 'Regular', true, 32);
						this.writeStr((elfAddr + 284) >>> 0, font.charSet === 2 ? 'Symbol' : 'Western', true, 32);
					} else {
						this.writeStr((elfAddr + 60) >>> 0, font.name, false, 64);
						this.writeStr((elfAddr + 124) >>> 0, 'Regular', false, 32);
						this.writeStr((elfAddr + 156) >>> 0, font.charSet === 2 ? 'Symbol' : 'Western', false, 32);
					}

					this.mem.zero(ntmAddr, ntmSize);
					this.mem.writeU32(ntmAddr + 0, 16); // tmHeight
					this.mem.writeU32(ntmAddr + 4, 13); // tmAscent
					this.mem.writeU32(ntmAddr + 8, 3); // tmDescent
					this.mem.writeU32(ntmAddr + 20, 7); // tmAveCharWidth
					this.mem.writeU32(ntmAddr + 24, 14); // tmMaxCharWidth
					this.mem.writeU32(ntmAddr + 28, 400); // tmWeight
					if (isWide) {
						this.mem.writeU16(ntmAddr + 44, 0x0020); // tmFirstChar
						this.mem.writeU16(ntmAddr + 46, font.charSet === 2 ? 0x00ff : 0x26ff); // tmLastChar
						this.mem.writeU16(ntmAddr + 48, 0x003f); // tmDefaultChar
						this.mem.writeU16(ntmAddr + 50, 0x0020); // tmBreakChar
						this.mem.writeU8(ntmAddr + 55, font.pitchAndFamily | 0x04); // TMPF_TRUETYPE
						this.mem.writeU8(ntmAddr + 56, font.charSet);
					} else {
						this.mem.writeU8(ntmAddr + 44, 0x20);
						this.mem.writeU8(ntmAddr + 45, 0xff);
						this.mem.writeU8(ntmAddr + 46, 0x3f);
						this.mem.writeU8(ntmAddr + 47, 0x20);
						this.mem.writeU8(ntmAddr + 51, font.pitchAndFamily | 0x04);
						this.mem.writeU8(ntmAddr + 52, font.charSet);
					}

					lastRet = await cpu.callGuestStdcallAsync(
						lpProc,
						[elfAddr, ntmAddr, 4 /* TRUETYPE_FONTTYPE */, lParam],
						async (addr) => {
							await this.dispatch(cpu, addr);
						},
						200_000,
					);
					if (lastRet === 0) break;
				}
			} finally {
				this.mem.heapFree(elfAddr);
				this.mem.heapFree(ntmAddr);
			}
		}
		return lastRet;
	}

	private pumpExpiredTimers(): void {
		const now = Date.now();
		if (this.timers.size > 0) {
			for (const timer of this.timers.values()) {
				if (now >= timer.nextFireMs) {
					timer.nextFireMs = now + timer.elapseMs;
					this.messageQueue.push({
						hwnd: timer.hwnd,
						message: WM_TIMER,
						wParam: timer.idEvent,
						lParam: timer.timerProc,
						time: (now - this.startTimeMs) >>> 0,
						ptX: this.cursorX,
						ptY: this.cursorY,
					});
				}
			}
		}
		if (this.trackedMouseWindows.size > 0) {
			for (const [trackedHwnd, entry] of [...this.trackedMouseWindows.entries()]) {
				if ((entry.flags & 0x01 /* TME_HOVER */) !== 0 && !entry.hoverSent && now - entry.lastMoveTime >= entry.hoverTime) {
					const win = this.windows.get(trackedHwnd);
					let lx = this.cursorX;
					let ly = this.cursorY;
					if (win) {
						const origin = this.getClientScreenOrigin(win);
						lx = this.cursorX - origin.x;
						ly = this.cursorY - origin.y;
					}
					this.messageQueue.push({
						hwnd: trackedHwnd,
						message: 0x02a1, // WM_MOUSEHOVER
						wParam: 0,
						lParam: (((ly & 0xffff) << 16) | (lx & 0xffff)) >>> 0,
						time: (now - this.startTimeMs) >>> 0,
						ptX: this.cursorX,
						ptY: this.cursorY,
					});
					entry.hoverSent = true;
					entry.flags &= ~0x01;
					if (entry.flags === 0) this.trackedMouseWindows.delete(trackedHwnd);
				}
			}
		}
	}

	private extractStringFromResourceBlock(data: Uint8Array, indexInBlock: number): string | null {
		const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
		let off = 0;
		for (let i = 0; i <= indexInBlock; i++) {
			if (off + 2 > data.length) return null;
			const len = view.getUint16(off, true);
			off += 2;
			if (i === indexInBlock) {
				let out = '';
				for (let j = 0; j < len && off + j * 2 + 2 <= data.length; j++) {
					out += String.fromCharCode(view.getUint16(off + j * 2, true));
				}
				return out;
			}
			off += len * 2;
		}
		return null;
	}

	private writeMsgStruct(lpMsg: number, msg: Win32QueuedMessage, isX64 = false): void {
		if (lpMsg === 0) return;
		if (isX64) {
			this.mem.zero(lpMsg, 48);
			this.mem.writeU64(lpMsg + 0, BigInt(msg.hwnd >>> 0));
			this.mem.writeU32(lpMsg + 8, msg.message >>> 0);
			this.mem.writeU64(lpMsg + 16, BigInt(msg.wParam >>> 0));
			this.mem.writeU64(lpMsg + 24, BigInt(msg.lParam >>> 0));
			this.mem.writeU32(lpMsg + 32, msg.time >>> 0);
			this.mem.writeU32(lpMsg + 36, msg.ptX >>> 0);
			this.mem.writeU32(lpMsg + 40, msg.ptY >>> 0);
			return;
		}
		this.mem.writeU32(lpMsg + 0, msg.hwnd);
		this.mem.writeU32(lpMsg + 4, msg.message);
		this.mem.writeU32(lpMsg + 8, msg.wParam);
		this.mem.writeU32(lpMsg + 12, msg.lParam);
		this.mem.writeU32(lpMsg + 16, msg.time);
		this.mem.writeU32(lpMsg + 20, msg.ptX);
		this.mem.writeU32(lpMsg + 24, msg.ptY);
	}

	// Shared printf formatter supporting width, zero-pad, left-align, precision, l/h prefixes
	private formatPrintf(fmt: string, isWide: boolean, getArg: (index: number) => number): string {
		let argIdx = 0;
		let out = '';
		for (let i = 0; i < fmt.length; i++) {
			if (fmt[i] !== '%' || i + 1 >= fmt.length) {
				out += fmt[i];
				continue;
			}
			i++;
			if (fmt[i] === '%') {
				out += '%';
				continue;
			}
			let leftAlign = false;
			let zeroPad = false;
			while (i < fmt.length && (fmt[i] === '-' || fmt[i] === '+' || fmt[i] === ' ' || fmt[i] === '0' || fmt[i] === '#')) {
				if (fmt[i] === '-') leftAlign = true;
				if (fmt[i] === '0') zeroPad = true;
				i++;
			}
			let width = 0;
			if (i < fmt.length && fmt[i] === '*') {
				width = getArg(argIdx++) | 0;
				i++;
			} else {
				while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
					width = width * 10 + (fmt.charCodeAt(i) - 48);
					i++;
				}
			}
			let precision = -1;
			if (i < fmt.length && fmt[i] === '.') {
				i++;
				precision = 0;
				if (i < fmt.length && fmt[i] === '*') {
					precision = getArg(argIdx++) | 0;
					i++;
				} else {
					while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
						precision = precision * 10 + (fmt.charCodeAt(i) - 48);
						i++;
					}
				}
			}
			let longPrefix = false;
			let isInt64 = false;
			while (i < fmt.length && (fmt[i] === 'l' || fmt[i] === 'h' || fmt[i] === 'I')) {
				if (fmt[i] === 'l') {
					if (longPrefix) isInt64 = true;
					longPrefix = true;
					i++;
				} else if (fmt[i] === 'I' && fmt.slice(i, i + 3) === 'I64') {
					isInt64 = true;
					i += 3;
				} else if (fmt[i] === 'I' && fmt.slice(i, i + 3) === 'I32') {
					i += 3;
				} else {
					i++;
				}
			}
			const spec = fmt[i] ?? '';
			let token = '';
			if (spec === 'd' || spec === 'i') {
				if (isInt64) {
					const lo = BigInt(getArg(argIdx++) >>> 0);
					const hi = BigInt(getArg(argIdx++) | 0);
					token = ((hi << 32n) | lo).toString(10);
				} else {
					token = String(getArg(argIdx++) | 0);
				}
			} else if (spec === 'u') {
				if (isInt64) {
					const lo = BigInt(getArg(argIdx++) >>> 0);
					const hi = BigInt(getArg(argIdx++) >>> 0);
					token = ((hi << 32n) | lo).toString(10);
				} else {
					token = String(getArg(argIdx++) >>> 0);
				}
			} else if (spec === 'x') {
				if (isInt64) {
					const lo = BigInt(getArg(argIdx++) >>> 0);
					const hi = BigInt(getArg(argIdx++) >>> 0);
					token = ((hi << 32n) | lo).toString(16);
				} else {
					token = (getArg(argIdx++) >>> 0).toString(16);
				}
			} else if (spec === 'X' || spec === 'p') {
				if (isInt64 && spec === 'X') {
					const lo = BigInt(getArg(argIdx++) >>> 0);
					const hi = BigInt(getArg(argIdx++) >>> 0);
					token = ((hi << 32n) | lo).toString(16).toUpperCase();
				} else {
					token = (getArg(argIdx++) >>> 0).toString(16).toUpperCase();
				}
			} else if (spec === 's' || spec === 'S') {
				const p = getArg(argIdx++);
				const useWide = spec === 'S' ? !isWide : (isWide || longPrefix);
				token = p === 0 ? '(null)' : this.readStr(p, useWide);
				if (precision >= 0 && token.length > precision) token = token.slice(0, precision);
			} else if (spec === 'c' || spec === 'C') {
				token = String.fromCharCode(getArg(argIdx++) & 0xffff);
			} else {
				token = `%${spec}`;
			}
			if (width > token.length) {
				const padChar = zeroPad && !leftAlign ? '0' : ' ';
				const pad = padChar.repeat(width - token.length);
				token = leftAlign ? token + pad : pad + token;
			}
			out += token;
		}
		return out;
	}

	// =========================================================================
	// gdi32.dll & msimg32.dll (delegated to GdiEngine)
	// =========================================================================
	private async dispatchGdi32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'GetStockObject': {
				this.returnStdcall(cpu, this.gdi.getStockObject(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateSolidBrush': {
				this.returnStdcall(cpu, this.gdi.createSolidBrush(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateHatchBrush': {
				this.returnStdcall(cpu, this.gdi.createHatchBrush(this.readArg(cpu, 0), this.readArg(cpu, 1)), 2);
				return;
			}

			case 'CreatePatternBrush': {
				this.returnStdcall(cpu, this.gdi.createPatternBrush(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateDIBPatternBrushPt': {
				const lpPackedDib = this.readArg(cpu, 0);
				let hBrush = 0;
				if (lpPackedDib !== 0) {
					const biSize = this.mem.readU32(lpPackedDib);
					const biW = Math.abs(this.mem.readI32(lpPackedDib + 4));
					const biH = Math.abs(this.mem.readI32(lpPackedDib + 8));
					const biBitCount = this.mem.readU16(lpPackedDib + 14);
					const biSizeImage = this.mem.readU32(lpPackedDib + 20);
					const biClrUsed = this.mem.readU32(lpPackedDib + 32);
					const paletteEntries = biBitCount <= 8 ? (biClrUsed > 0 ? biClrUsed : 1 << biBitCount) : biClrUsed;
					const stride = Math.floor((biW * biBitCount + 31) / 32) * 4;
					const imgBytes = biSizeImage > 0 ? biSizeImage : stride * biH;
					const totalBytes = Math.min(4 * 1024 * 1024, biSize + paletteEntries * 4 + imgBytes);
					if (biSize >= 40 && biW > 0 && biH > 0 && totalBytes > biSize) {
						const raw = new Uint8Array(totalBytes);
						for (let i = 0; i < totalBytes; i++) raw[i] = this.mem.readU8((lpPackedDib + i) >>> 0);
						const surf = this.gdi.decodeDibBytes(raw);
						if (surf) {
							const hBmp = this.gdi.createBitmapFromSurface(surf, 32);
							hBrush = this.gdi.createPatternBrush(hBmp);
						}
					}
				}
				if (hBrush === 0) hBrush = this.gdi.createSolidBrush(0x0080_8080);
				this.returnStdcall(cpu, hBrush, 2);
				return;
			}

			case 'CreateBrushIndirect': {
				const lplb = this.readArg(cpu, 0);
				const lbStyle = this.mem.readU32(lplb + 0);
				const lbColor = this.mem.readU32(lplb + 4);
				const lbHatch = this.mem.readU32(lplb + 8);
				let h: number;
				if (lbStyle === 1) h = this.gdi.getStockObject(5); // NULL_BRUSH
				else if (lbStyle === 2) h = this.gdi.createHatchBrush(lbHatch, lbColor);
				else h = this.gdi.createSolidBrush(lbColor);
				this.returnStdcall(cpu, h, 1);
				return;
			}

			case 'CreatePen': {
				this.returnStdcall(
					cpu,
					this.gdi.createPen(this.readArg(cpu, 0), this.readArg(cpu, 1), this.readArg(cpu, 2)),
					3,
				);
				return;
			}

			case 'CreatePenIndirect': {
				const lplp = this.readArg(cpu, 0);
				const style = this.mem.readU32(lplp + 0);
				const width = this.mem.readI32(lplp + 4);
				const color = this.mem.readU32(lplp + 12);
				this.returnStdcall(cpu, this.gdi.createPen(style, width, color), 1);
				return;
			}

			case 'CreateFontA':
			case 'CreateFontW': {
				const isWide = fn === 'CreateFontW';
				const h = this.gdi.createFont(
					this.readArg(cpu, 0) | 0,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) !== 0,
					this.readArg(cpu, 6) !== 0,
					this.readStr(this.readArg(cpu, 13), isWide, 32),
					this.readArg(cpu, 7) !== 0,
					{
						escapement: this.readArg(cpu, 2) | 0,
						orientation: this.readArg(cpu, 3) | 0,
						charSet: this.readArg(cpu, 8) & 0xff,
						outPrecision: this.readArg(cpu, 9) & 0xff,
						clipPrecision: this.readArg(cpu, 10) & 0xff,
						quality: this.readArg(cpu, 11) & 0xff,
						pitchAndFamily: this.readArg(cpu, 12) & 0xff,
					},
				);
				this.returnStdcall(cpu, h, 14);
				return;
			}

			case 'CreateFontIndirectA':
			case 'CreateFontIndirectW': {
				const isWide = fn === 'CreateFontIndirectW';
				const lplf = this.readArg(cpu, 0);
				const height = this.mem.readI32(lplf + 0);
				const width = this.mem.readI32(lplf + 4);
				const weight = this.mem.readI32(lplf + 16);
				const italic = this.mem.readU8(lplf + 20) !== 0;
				const underline = this.mem.readU8(lplf + 21) !== 0;
				const strikeOut = this.mem.readU8(lplf + 22) !== 0;
				const face = this.readStr(lplf + 28, isWide, 32);
				this.returnStdcall(
					cpu,
					this.gdi.createFont(height, width, weight, italic, underline, face, strikeOut, {
						escapement: this.mem.readI32(lplf + 8),
						orientation: this.mem.readI32(lplf + 12),
						charSet: this.mem.readU8(lplf + 23),
						outPrecision: this.mem.readU8(lplf + 24),
						clipPrecision: this.mem.readU8(lplf + 25),
						quality: this.mem.readU8(lplf + 26),
						pitchAndFamily: this.mem.readU8(lplf + 27),
					}),
					1,
				);
				return;
			}

			case 'CreateCompatibleDC': {
				this.returnStdcall(cpu, this.gdi.createCompatibleDc(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateDCA':
			case 'CreateDCW':
			case 'CreateICA':
			case 'CreateICW': {
				this.returnStdcall(cpu, this.gdi.createCompatibleDc(0), 4);
				return;
			}

			case 'GetCharWidthA':
			case 'GetCharWidthW':
			case 'GetCharWidth32A':
			case 'GetCharWidth32W': {
				// (hdc, iFirstChar, iLastChar, lpBuffer)
				const hdc = this.readArg(cpu, 0);
				const first = this.readArg(cpu, 1) >>> 0;
				const last = this.readArg(cpu, 2) >>> 0;
				const lpBuf = this.readArg(cpu, 3);
				if (lpBuf !== 0 && last >= first && last - first < 65536) {
					const widths = this.gdi.getCharWidths(hdc, first, last);
					for (let i = 0; i < widths.length; i++) this.mem.writeU32((lpBuf + i * 4) >>> 0, widths[i] >>> 0);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetCharABCWidthsA':
			case 'GetCharABCWidthsW':
			case 'GetCharABCWidthsI': {
				// (hdc, uFirstChar, uLastChar, lpabc)
				const hdc = this.readArg(cpu, 0);
				const first = this.readArg(cpu, 1) >>> 0;
				const last = this.readArg(cpu, 2) >>> 0;
				const lpAbc = this.readArg(cpu, 3);
				const isIndex = fn === 'GetCharABCWidthsI';
				if (isIndex) {
					// (hdc, giFirst, cgi, pgi, lpabc) -> 5 args
					const cgi = Math.min(65536, this.readArg(cpu, 2) >>> 0);
					const pgi = this.readArg(cpu, 3);
					const lpAbcI = this.readArg(cpu, 4);
					if (lpAbcI !== 0) {
						const gids: number[] = [];
						for (let i = 0; i < cgi; i++) gids.push(pgi !== 0 ? this.mem.readU16((pgi + i * 2) >>> 0) : (first + i) & 0xffff);
						const abcs = this.gdi.getCharAbcWidths(hdc, gids, true);
						for (let i = 0; i < abcs.length; i++) {
							const off = (lpAbcI + i * 12) >>> 0;
							this.mem.writeU32(off, abcs[i].a >>> 0);
							this.mem.writeU32(off + 4, abcs[i].b >>> 0);
							this.mem.writeU32(off + 8, abcs[i].c >>> 0);
						}
					}
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (lpAbc !== 0 && last >= first && last - first < 65536) {
					const codes: number[] = [];
					for (let c = first; c <= last; c++) codes.push(c);
					const abcs = this.gdi.getCharAbcWidths(hdc, codes, false);
					for (let i = 0; i < abcs.length; i++) {
						const off = (lpAbc + i * 12) >>> 0;
						this.mem.writeU32(off, abcs[i].a >>> 0);
						this.mem.writeU32(off + 4, abcs[i].b >>> 0);
						this.mem.writeU32(off + 8, abcs[i].c >>> 0);
					}
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetCharABCWidthsFloatA':
			case 'GetCharABCWidthsFloatW': {
				// (hdc, iFirstChar, iLastChar, lpABCF)
				const hdc = this.readArg(cpu, 0);
				const first = this.readArg(cpu, 1) >>> 0;
				const last = this.readArg(cpu, 2) >>> 0;
				const lpAbcf = this.readArg(cpu, 3);
				if (lpAbcf !== 0 && last >= first && last - first < 65536) {
					const f32 = new Float32Array(1);
					const u32 = new Uint32Array(f32.buffer);
					const codes: number[] = [];
					for (let c = first; c <= last; c++) codes.push(c);
					const abcs = this.gdi.getCharAbcWidths(hdc, codes, false);
					for (let i = 0; i < abcs.length; i++) {
						const off = (lpAbcf + i * 12) >>> 0;
						f32[0] = abcs[i].a;
						this.mem.writeU32(off, u32[0]);
						f32[0] = abcs[i].b;
						this.mem.writeU32(off + 4, u32[0]);
						f32[0] = abcs[i].c;
						this.mem.writeU32(off + 8, u32[0]);
					}
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'EnumFontFamiliesExA':
			case 'EnumFontFamiliesExW':
			case 'EnumFontFamiliesA':
			case 'EnumFontFamiliesW': {
				const isEx = fn.startsWith('EnumFontFamiliesEx');
				const isWide = fn.endsWith('W');
				const argCount = isEx ? 5 : 4;
				const lpFilter = this.readArg(cpu, 1);
				const lpProc = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				let filterName = '';
				if (lpFilter !== 0) {
					filterName = isEx
						? this.readStr((lpFilter + 28) >>> 0, isWide, 32).trim().toLowerCase()
						: this.readStr(lpFilter, isWide, 32).trim().toLowerCase();
				}
				const lastRet = await this.invokeFontEnumCallback(cpu, filterName, lpProc, lParam, isWide);
				this.returnStdcall(cpu, lastRet, argCount);
				return;
			}

			case 'GetFontUnicodeRanges': {
				// (hdc, lpgs)
				const lpgs = this.readArg(cpu, 1);
				const ranges: Array<[number, number]> = [
					[0x0021, 0x007e - 0x0021 + 1], // Basic Latin printable (94)
					[0x00a1, 0x00ff - 0x00a1 + 1], // Latin-1 Supplement (95)
					[0x0100, 0x017f - 0x0100 + 1], // Latin Extended-A (128)
					[0x0391, 0x03c9 - 0x0391 + 1], // Greek and Coptic (57)
					[0x0410, 0x044f - 0x0410 + 1], // Cyrillic (64)
					[0x2010, 0x20ac - 0x2010 + 1], // General Punctuation & Currency (157)
					[0x2190, 0x26ff - 0x2190 + 1], // Arrows, Math, Box, Geometric & Misc Symbols (1392)
				];
				const cbThis = 16 + ranges.length * 4;
				let totalGlyphs = 0;
				for (const [, count] of ranges) totalGlyphs += count;
				if (lpgs !== 0) {
					this.mem.writeU32(lpgs + 0, cbThis);
					this.mem.writeU32(lpgs + 4, 0); // flAccel
					this.mem.writeU32(lpgs + 8, totalGlyphs);
					this.mem.writeU32(lpgs + 12, ranges.length);
					for (let i = 0; i < ranges.length; i++) {
						this.mem.writeU16(lpgs + 16 + i * 4, ranges[i][0]);
						this.mem.writeU16(lpgs + 16 + i * 4 + 2, ranges[i][1]);
					}
				}
				this.returnStdcall(cpu, cbThis, 2);
				return;
			}

			case 'GetOutlineTextMetricsA':
			case 'GetOutlineTextMetricsW': {
				// (hdc, cbData, lpOTM): TrueType only, 0 for raster fonts
				const otm = this.gdi.getOutlineTextMetricsBytes(this.readArg(cpu, 0), fn.endsWith('W'));
				const cb = this.readArg(cpu, 1) >>> 0;
				const lpOtm = this.readArg(cpu, 2);
				if (!otm) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpOtm === 0) {
					this.returnStdcall(cpu, otm.length, 3);
					return;
				}
				this.mem.writeBytes(lpOtm, otm.subarray(0, Math.min(cb, otm.length)));
				this.returnStdcall(cpu, cb >= otm.length ? otm.length : 0, 3);
				return;
			}

			case 'GetGlyphOutline':
			case 'GetGlyphOutlineA':
			case 'GetGlyphOutlineW': {
				// (hdc, uChar, fuFormat, lpgm, cjBuffer, pvBuffer, lpmat2)
				const hdc = this.readArg(cpu, 0);
				const uChar = this.readArg(cpu, 1) >>> 0;
				const format = this.readArg(cpu, 2) >>> 0;
				const lpgm = this.readArg(cpu, 3);
				const cjBuffer = this.readArg(cpu, 4) >>> 0;
				const pvBuffer = this.readArg(cpu, 5);
				const lpmat = this.readArg(cpu, 6);
				const fixed = (off: number) => this.mem.readI32((lpmat + off) >>> 0) / 65536;
				const matrix = lpmat !== 0 ? { xx: fixed(0), xy: fixed(8), yx: fixed(4), yy: fixed(12) } : null;
				const isIndex = (format & 0x80) !== 0; // GGO_GLYPH_INDEX
				const code = isIndex || fn === 'GetGlyphOutlineW' ? uChar & 0xffff : uChar & 0xff;
				const res = this.gdi.getGlyphOutline(hdc, code, format & ~0x180, isIndex, matrix);
				if (!res) {
					this.returnStdcall(cpu, 0xffff_ffff, 7);
					return;
				}
				if (lpgm !== 0) {
					this.mem.writeU32(lpgm, res.blackBoxX >>> 0);
					this.mem.writeU32(lpgm + 4, res.blackBoxY >>> 0);
					this.mem.writeU32(lpgm + 8, res.originX >>> 0);
					this.mem.writeU32(lpgm + 12, res.originY >>> 0);
					this.mem.writeU16(lpgm + 16, res.cellIncX & 0xffff);
					this.mem.writeU16(lpgm + 18, res.cellIncY & 0xffff);
				}
				if ((format & 0x0f) === 0) {
					this.returnStdcall(cpu, 1, 7);
					return;
				}
				if (pvBuffer === 0 || cjBuffer === 0) {
					this.returnStdcall(cpu, res.data.length, 7);
					return;
				}
				if (cjBuffer < res.data.length) {
					this.returnStdcall(cpu, 0xffff_ffff, 7);
					return;
				}
				this.mem.writeBytes(pvBuffer, res.data);
				this.returnStdcall(cpu, res.data.length, 7);
				return;
			}

			case 'GetKerningPairs':
			case 'GetKerningPairsA':
			case 'GetKerningPairsW': {
				// (hdc, nPairs, lpkrnpair): KERNINGPAIR is {WORD first, WORD second, int amount}
				const pairs = this.gdi.getKerningPairs(this.readArg(cpu, 0));
				const nPairs = this.readArg(cpu, 1) >>> 0;
				const lpPairs = this.readArg(cpu, 2);
				if (lpPairs === 0) {
					this.returnStdcall(cpu, pairs.length, 3);
					return;
				}
				const bytes = encodeKerningPairs(pairs.slice(0, nPairs));
				this.mem.writeBytes(lpPairs, bytes);
				this.returnStdcall(cpu, Math.min(nPairs, pairs.length), 3);
				return;
			}

			case 'AddFontResourceA':
			case 'AddFontResourceW':
			case 'AddFontResourceExA':
			case 'AddFontResourceExW':
			case 'RemoveFontResourceA':
			case 'RemoveFontResourceW':
			case 'RemoveFontResourceExA':
			case 'RemoveFontResourceExW': {
				const isEx = fn.includes('Ex');
				const argc = isEx ? 3 : 1;
				const raw = this.readStr(this.readArg(cpu, 0), fn.endsWith('W'), 1024);
				const name = raw.split('|')[0].trim();
				if (fn.startsWith('Remove')) {
					this.returnStdcall(cpu, this.gdi.fonts.removeFontResource(name) ? 1 : 0, argc);
					return;
				}
				const winDir = this.compatProfile === 'win2k' || this.compatProfile === 'winnt4' ? 'C:\WINNT' : 'C:\WINDOWS';
				const candidates = /^[a-z]:\\|^\\\\/i.test(name)
					? [name]
					: [`${this.currentDir.replace(/\\+$/, '')}\\${name}`, `${winDir}\\Fonts\\${name}`, `${winDir}\\System\\${name}`];
				let added = 0;
				for (const winPath of candidates) {
					try {
						const bytes = await this.kernel.fs.readFileBytes(this.kernel.objectManager.windowsToPosix(winPath));
						added = this.gdi.fonts.addFontBytes(bytes, name);
						if (added > 0) break;
					} catch {
						// try the next search location
					}
				}
				this.returnStdcall(cpu, added, argc);
				return;
			}

			case 'AddFontMemResourceEx': {
				// (pFileView, cjSize, pvResrved, pNumFonts)
				const view = this.readArg(cpu, 0);
				const size = this.readArg(cpu, 1) >>> 0;
				const pNum = this.readArg(cpu, 3);
				let handle = 0;
				let count = 0;
				if (view !== 0 && size > 12 && size < 64 * 1024 * 1024) {
					const res = this.gdi.fonts.addFontMemResource(this.mem.readBytes(view, size).slice());
					handle = res.handle;
					count = res.count;
				}
				if (pNum !== 0) this.mem.writeU32(pNum, count >>> 0);
				this.returnStdcall(cpu, handle, 4);
				return;
			}

			case 'RemoveFontMemResourceEx': {
				this.returnStdcall(cpu, this.gdi.fonts.removeFontMemResource(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'GetFontData': {
				// (hdc, dwTable, dwOffset, pvBuffer, cjBuffer)
				const data = this.gdi.getFontData(this.readArg(cpu, 0));
				const table = this.readArg(cpu, 1) >>> 0;
				const offset = this.readArg(cpu, 2) >>> 0;
				const pv = this.readArg(cpu, 3);
				const cj = this.readArg(cpu, 4) >>> 0;
				let slice: Uint8Array | null = null;
				if (data) {
					if (table === 0) {
						slice = data;
					} else {
						const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
						const n = dv.getUint16(4);
						for (let i = 0; i < n; i++) {
							if (dv.getUint32(12 + i * 16) === table) {
								const off = dv.getUint32(12 + i * 16 + 8);
								slice = data.subarray(off, off + dv.getUint32(12 + i * 16 + 12));
								break;
							}
						}
					}
				}
				if (!slice || offset > slice.length) {
					this.returnStdcall(cpu, 0xffff_ffff, 5);
					return;
				}
				const part = slice.subarray(offset);
				if (pv === 0 || cj === 0) {
					this.returnStdcall(cpu, part.length, 5);
					return;
				}
				const n = Math.min(cj, part.length);
				this.mem.writeBytes(pv, part.subarray(0, n));
				this.returnStdcall(cpu, n, 5);
				return;
			}

			case 'GetTextExtentPointI':
			case 'GetTextExtentExPointI':
			case 'GetCharWidthI': {
				const hdc = this.readArg(cpu, 0);
				const rf = this.gdi.getRealizedFont(hdc);
				const adv = (gid: number) => (rf ? rf.glyphAdvance(gid) : 8);
				if (fn === 'GetCharWidthI') {
					// (hdc, giFirst, cgi, pgi, piWidths)
					const giFirst = this.readArg(cpu, 1) >>> 0;
					const cgi = Math.min(65536, this.readArg(cpu, 2) >>> 0);
					const pgi = this.readArg(cpu, 3);
					const out = this.readArg(cpu, 4);
					for (let i = 0; i < cgi && out !== 0; i++) {
						const gid = pgi !== 0 ? this.mem.readU16((pgi + i * 2) >>> 0) : giFirst + i;
						this.mem.writeU32((out + i * 4) >>> 0, adv(gid) >>> 0);
					}
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				const pgi = this.readArg(cpu, 1);
				const cgi = Math.min(65536, Math.max(0, this.readArg(cpu, 2) | 0));
				let total = 0;
				const cum: number[] = [];
				for (let i = 0; i < cgi && pgi !== 0; i++) {
					total += adv(this.mem.readU16((pgi + i * 2) >>> 0));
					cum.push(total);
				}
				const height = rf ? rf.tm.tmHeight : 16;
				if (fn === 'GetTextExtentPointI') {
					const lpSize = this.readArg(cpu, 3);
					if (lpSize !== 0) {
						this.mem.writeU32(lpSize, total >>> 0);
						this.mem.writeU32(lpSize + 4, height >>> 0);
					}
					this.returnStdcall(cpu, 1, 4);
					return;
				}
				// (hdc, pgiIn, cgi, nMaxExtent, lpnFit, lpnDx, lpSize)
				const maxExtent = this.readArg(cpu, 3) | 0;
				const lpnFit = this.readArg(cpu, 4);
				const lpnDx = this.readArg(cpu, 5);
				const lpSize = this.readArg(cpu, 6);
				let fit = 0;
				for (let i = 0; i < cum.length; i++) if (maxExtent < 0 || cum[i] <= maxExtent) fit = i + 1;
				if (lpnFit !== 0) this.mem.writeU32(lpnFit, fit >>> 0);
				for (let i = 0; i < cum.length && lpnDx !== 0; i++) this.mem.writeU32((lpnDx + i * 4) >>> 0, cum[i] >>> 0);
				if (lpSize !== 0) {
					this.mem.writeU32(lpSize, total >>> 0);
					this.mem.writeU32(lpSize + 4, height >>> 0);
				}
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			case 'GetGlyphIndicesA':
			case 'GetGlyphIndicesW': {
				// (hdc, lpstr, c, pgi, fl)
				const hdc = this.readArg(cpu, 0);
				const isWide = fn === 'GetGlyphIndicesW';
				const lpstr = this.readArg(cpu, 1);
				const count = Math.max(0, Math.min(65536, this.readArg(cpu, 2) | 0));
				const pgi = this.readArg(cpu, 3);
				const flags = this.readArg(cpu, 4) >>> 0;
				const missingGlyph = (flags & 0x0001) !== 0 ? 0xffff : 0; // GGI_MARK_NONEXISTING_GLYPHS
				if (lpstr !== 0 && pgi !== 0) {
					let text = '';
					for (let i = 0; i < count; i++) {
						text += String.fromCharCode(isWide ? this.mem.readU16((lpstr + i * 2) >>> 0) : this.mem.readU8((lpstr + i) >>> 0));
					}
					const gids = this.gdi.getGlyphIndices(hdc, text);
					for (let i = 0; i < gids.length; i++) this.mem.writeU16((pgi + i * 2) >>> 0, gids[i] !== 0 ? gids[i] : missingGlyph);
				}
				this.returnStdcall(cpu, count, 5);
				return;
			}

			case 'TranslateCharsetInfo': {
				// (lpSrc, lpCs, dwFlags)
				const lpSrc = this.readArg(cpu, 0);
				const lpCs = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 2) >>> 0;
				if (lpCs !== 0) {
					this.mem.zero(lpCs, 32);
					const charset = dwFlags === 1 ? lpSrc & 0xff : 0; // TCI_SRCCHARSET=1, ANSI_CHARSET=0
					const acp = dwFlags === 2 ? lpSrc >>> 0 : 1252; // TCI_SRCCODEPAGE=2
					this.mem.writeU32(lpCs, charset);
					this.mem.writeU32(lpCs + 4, acp);
					this.mem.writeU32(lpCs + 8, 1); // fsUsb[0] Basic Latin
					this.mem.writeU32(lpCs + 24, 1); // fsCsb[0] Latin 1 (1252)
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'DeleteDC': {
				this.returnStdcall(cpu, this.gdi.deleteDc(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'SaveDC': {
				this.returnStdcall(cpu, this.gdi.saveDc(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'RestoreDC': {
				this.returnStdcall(cpu, this.gdi.restoreDc(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0) ? 1 : 0, 2);
				return;
			}

			case 'CreateCompatibleBitmap': {
				this.returnStdcall(
					cpu,
					this.gdi.createCompatibleBitmap(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0),
					3,
				);
				return;
			}

			case 'CreateBitmap': {
				const w = this.readArg(cpu, 0) | 0;
				const h = this.readArg(cpu, 1) | 0;
				const planes = this.readArg(cpu, 2);
				const bpp = this.readArg(cpu, 3);
				const lpBits = this.readArg(cpu, 4);
				let bits: Uint8Array | undefined;
				if (lpBits !== 0 && w > 0 && h > 0) {
					const stride = Math.max(2, (((w * Math.max(1, bpp) + 15) >>> 4) * 2));
					bits = this.mem.readBytes(lpBits, stride * h);
				}
				this.returnStdcall(cpu, this.gdi.createBitmap(w, h, planes, bpp, bits), 5);
				return;
			}

			case 'SetBitmapBits': {
				const hbm = this.readArg(cpu, 0);
				const cb = this.readArg(cpu, 1) >>> 0;
				const pvBits = this.readArg(cpu, 2);
				if (pvBits === 0 || cb === 0) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				const bytes = this.mem.readBytes(pvBits, Math.min(cb, 64 * 1024 * 1024));
				const copied = this.gdi.setBitmapBits(hbm, bytes);
				this.returnStdcall(cpu, copied, 3);
				return;
			}

			case 'GetBitmapBits': {
				const hbm = this.readArg(cpu, 0);
				const cbBuffer = this.readArg(cpu, 1) | 0;
				const lpvBits = this.readArg(cpu, 2);
				const out = this.gdi.getBitmapBits(hbm, cbBuffer);
				if (!out) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpvBits !== 0 && out.length > 0) {
					this.mem.writeBytes(lpvBits, out);
				}
				this.returnStdcall(cpu, out.length, 3);
				return;
			}

			case 'CreateDIBSection': {
				// (hdc, pbmi, usage, ppvBits, hSection, offset)
				const hdc = this.readArg(cpu, 0);
				const pbmi = this.readArg(cpu, 1);
				const usage = this.readArg(cpu, 2) >>> 0;
				const ppvBits = this.readArg(cpu, 3);
				const biSize = pbmi !== 0 ? this.mem.readU32(pbmi) : 40;
				const rawWidth = pbmi !== 0 ? (biSize === 12 ? this.mem.readU16(pbmi + 4) : this.mem.readI32(pbmi + 4)) : 16;
				const rawHeight = pbmi !== 0 ? (biSize === 12 ? this.mem.readU16(pbmi + 6) : this.mem.readI32(pbmi + 8)) : 16;
				const width = Math.max(1, rawWidth);
				const height = Math.max(1, Math.abs(rawHeight));
				const topDown = rawHeight < 0;
				const bpp = pbmi !== 0 ? ((biSize === 12 ? this.mem.readU16(pbmi + 10) : this.mem.readU16(pbmi + 14)) || 32) : 32;
				const comp = pbmi !== 0 && biSize >= 40 ? this.mem.readU32(pbmi + 16) : 0;
				const stride = (((width * bpp + 31) >>> 5) << 2);
				const bitsAddr = this.mem.heapAlloc(Math.max(4, stride * height), true);
				if (ppvBits !== 0) this.mem.writeU32(ppvBits, bitsAddr);
				let dibBitfields: GdiBitfields | undefined;
				if (pbmi !== 0 && comp === 3 /* BI_BITFIELDS */ && (bpp === 16 || bpp === 32)) {
					const maskBase = biSize >= 52 ? (pbmi + 40) >>> 0 : (pbmi + biSize) >>> 0;
					const rMask = this.mem.readU32(maskBase) || (bpp === 16 ? 0x7c00 : 0x00ff_0000);
					const gMask = this.mem.readU32(maskBase + 4) || (bpp === 16 ? 0x03e0 : 0x0000_ff00);
					const bMask = this.mem.readU32(maskBase + 8) || (bpp === 16 ? 0x001f : 0x0000_00ff);
					dibBitfields = { rMask, gMask, bMask };
				}
				let dibPalette: Uint32Array | undefined;
				if (pbmi !== 0 && bpp <= 8) {
					dibPalette = new Uint32Array(256);
					for (let i = 0; i < 256; i++) {
						dibPalette[i] = (i | (i << 8) | (i << 16) | 0xff00_0000) >>> 0;
					}
					const maxEntries = 1 << bpp;
					const clrUsed = biSize >= 40 ? this.mem.readU32(pbmi + 32) : 0;
					const paletteCount = clrUsed > 0 ? Math.min(maxEntries, clrUsed) : maxEntries;
					const paletteOffset = (pbmi + biSize) >>> 0;
					if (usage === 1) {
						const dc = this.gdi.getDc(hdc);
						const palObj = dc ? this.gdi.getObject(dc.selectedPalette) : undefined;
						const palEntries = palObj && palObj.kind === 'palette' ? palObj.entries : undefined;
						for (let i = 0; i < paletteCount; i++) {
							const palIdx = this.mem.readU16((paletteOffset + i * 2) >>> 0);
							if (palEntries && palIdx < palEntries.length) {
								dibPalette[i] = ((palEntries[palIdx] & 0x00ff_ffff) | 0xff00_0000) >>> 0;
							}
						}
					} else {
						const entrySize = biSize === 12 ? 3 : 4;
						for (let i = 0; i < paletteCount; i++) {
							const pAddr = (paletteOffset + i * entrySize) >>> 0;
							const b = this.mem.readU8(pAddr);
							const g = this.mem.readU8(pAddr + 1);
							const r = this.mem.readU8(pAddr + 2);
							dibPalette[i] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
						}
					}
				}
				const surface = createSurface(width, height, 0x0000_0000);
				this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, bpp, bitsAddr, dibPalette, topDown, dibBitfields), 6);
				return;
			}

			case 'CreateDIBitmap': {
				const hdc = this.readArg(cpu, 0);
				const lpbmih = this.readArg(cpu, 1);
				const fdwInit = this.readArg(cpu, 2) >>> 0;
				const lpbInit = this.readArg(cpu, 3);
				const lpbmi = this.readArg(cpu, 4);
				const usage = this.readArg(cpu, 5) >>> 0;
				const initBits = (fdwInit & 0x04) !== 0 && lpbInit !== 0; // CBM_INIT = 4
				const surface = (initBits && (lpbmi !== 0 || lpbmih !== 0))
					? this.gdi.decodeDib(this.mem, lpbmi || lpbmih, lpbInit, usage, hdc)
					: null;
				if (surface) {
					this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 6);
				} else {
					let w = 16;
					let h = 16;
					if (lpbmih !== 0) {
						const biSize = this.mem.readU32(lpbmih);
						if (biSize === 12) {
							w = Math.max(1, this.mem.readU16(lpbmih + 4));
							h = Math.max(1, this.mem.readU16(lpbmih + 6));
						} else {
							w = Math.max(1, this.mem.readI32(lpbmih + 4));
							h = Math.max(1, Math.abs(this.mem.readI32(lpbmih + 8)));
						}
					}
					this.returnStdcall(cpu, this.gdi.createCompatibleBitmap(0, w, h), 6);
				}
				return;
			}

			case 'CreatePalette': {
				const lplgpl = this.readArg(cpu, 0);
				const count = lplgpl !== 0 ? this.mem.readU16(lplgpl + 2) : 0;
				const entries = new Uint32Array(count);
				for (let i = 0; i < count; i++) {
					entries[i] = this.mem.readU32(lplgpl + 4 + i * 4);
				}
				this.returnStdcall(cpu, this.gdi.createPalette(entries), 1);
				return;
			}

			case 'SelectPalette': {
				this.returnStdcall(cpu, this.gdi.selectObject(this.readArg(cpu, 0), this.readArg(cpu, 1)), 3);
				return;
			}

			case 'RealizePalette': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'SetSystemPaletteUse': {
				this.returnStdcall(cpu, 1, 2); // SYSPAL_STATIC
				return;
			}

			case 'GetSystemPaletteUse': {
				this.returnStdcall(cpu, 1, 1); // SYSPAL_STATIC
				return;
			}

			case 'AnimatePalette': {
				const hpal = this.readArg(cpu, 0);
				const iStart = this.readArg(cpu, 1) >>> 0;
				const cEntries = Math.min(256, this.readArg(cpu, 2) >>> 0);
				const ppe = this.readArg(cpu, 3);
				if (ppe !== 0 && cEntries > 0) {
					const entries = new Uint32Array(cEntries);
					for (let i = 0; i < cEntries; i++) {
						entries[i] = this.mem.readU32((ppe + i * 4) >>> 0);
					}
					this.gdi.animatePalette(hpal, iStart, entries);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'ResizePalette': {
				const ok = this.gdi.resizePalette(this.readArg(cpu, 0), this.readArg(cpu, 1) >>> 0);
				this.returnStdcall(cpu, ok ? 1 : 0, 2);
				return;
			}

			case 'SetDIBColorTable': {
				const hdc = this.readArg(cpu, 0);
				const iStart = this.readArg(cpu, 1) >>> 0;
				const cEntries = Math.min(256, this.readArg(cpu, 2) >>> 0);
				const prgbq = this.readArg(cpu, 3);
				if (prgbq === 0 || cEntries === 0) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const rgbQuads = new Uint32Array(cEntries);
				for (let i = 0; i < cEntries; i++) {
					rgbQuads[i] = this.mem.readU32((prgbq + i * 4) >>> 0);
				}
				const written = this.gdi.setDibColorTable(hdc, iStart, rgbQuads);
				this.returnStdcall(cpu, written, 4);
				return;
			}

			case 'GetDIBColorTable': {
				const hdc = this.readArg(cpu, 0);
				const iStart = this.readArg(cpu, 1) >>> 0;
				const cEntries = Math.min(256, this.readArg(cpu, 2) >>> 0);
				const prgbq = this.readArg(cpu, 3);
				if (prgbq === 0 || cEntries === 0) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const quads = this.gdi.getDibColorTable(hdc, iStart, cEntries);
				if (!quads) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				for (let i = 0; i < quads.length; i++) {
					this.mem.writeU32((prgbq + i * 4) >>> 0, quads[i]);
				}
				this.returnStdcall(cpu, quads.length, 4);
				return;
			}

			case 'SetPaletteEntries': {
				const hpal = this.readArg(cpu, 0);
				const iStart = this.readArg(cpu, 1) >>> 0;
				const nEntries = Math.min(256, this.readArg(cpu, 2) >>> 0);
				const lppe = this.readArg(cpu, 3);
				if (lppe === 0 || nEntries === 0) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const entries = new Uint32Array(nEntries);
				for (let i = 0; i < nEntries; i++) {
					entries[i] = this.mem.readU32((lppe + i * 4) >>> 0);
				}
				const written = this.gdi.setPaletteEntries(hpal, iStart, entries);
				this.returnStdcall(cpu, written, 4);
				return;
			}

			case 'GetPaletteEntries': {
				const hpal = this.readArg(cpu, 0);
				const iStart = this.readArg(cpu, 1) >>> 0;
				const nEntries = Math.min(256, this.readArg(cpu, 2) >>> 0);
				const lppe = this.readArg(cpu, 3);
				const obj = this.gdi.getObject(hpal);
				if (!obj || obj.kind !== 'palette') {
					if (lppe !== 0 && nEntries > 0) this.mem.zero(lppe, nEntries * 4);
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				if (lppe === 0) {
					this.returnStdcall(cpu, obj.entries.length, 4);
					return;
				}
				const entries = this.gdi.getPaletteEntries(hpal, iStart, nEntries);
				if (!entries) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				for (let i = 0; i < entries.length; i++) {
					this.mem.writeU32((lppe + i * 4) >>> 0, entries[i]);
				}
				this.returnStdcall(cpu, entries.length, 4);
				return;
			}

			case 'GetNearestPaletteIndex': {
				const hpal = this.readArg(cpu, 0);
				const crColor = this.readArg(cpu, 1);
				const idx = this.gdi.getNearestPaletteIndex(hpal, crColor);
				this.returnStdcall(cpu, idx, 2);
				return;
			}

			case 'GdiSetBatchLimit': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetSystemPaletteEntries': {
				const hdc = this.readArg(cpu, 0);
				const iStart = this.readArg(cpu, 1) >>> 0;
				const nEntries = Math.min(256, this.readArg(cpu, 2) >>> 0);
				const lppe = this.readArg(cpu, 3);
				const dc = this.gdi.getDc(hdc);
				const entries = dc ? this.gdi.getPaletteEntries(dc.selectedPalette, iStart, nEntries) : null;
				if (lppe !== 0 && nEntries > 0) {
					this.mem.zero(lppe, nEntries * 4);
					if (entries) {
						for (let i = 0; i < entries.length; i++) {
							this.mem.writeU32((lppe + i * 4) >>> 0, entries[i]);
						}
					}
				}
				this.returnStdcall(cpu, entries ? entries.length : nEntries, 4);
				return;
			}

			case 'CreateRectRgn': {
				this.returnStdcall(
					cpu,
					this.gdi.createRectRgn(
						this.readArg(cpu, 0) | 0,
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
					),
					4,
				);
				return;
			}

			case 'CreateRectRgnIndirect': {
				const lprc = this.readArg(cpu, 0);
				const h = lprc !== 0
					? this.gdi.createRectRgn(
						this.mem.readI32(lprc + 0),
						this.mem.readI32(lprc + 4),
						this.mem.readI32(lprc + 8),
						this.mem.readI32(lprc + 12),
					)
					: 0;
				this.returnStdcall(cpu, h, 1);
				return;
			}

			case 'SelectClipRgn': {
				this.returnStdcall(cpu, this.gdi.selectClipRgn(this.readArg(cpu, 0), this.readArg(cpu, 1)), 2);
				return;
			}

			case 'IntersectClipRect': {
				this.returnStdcall(
					cpu,
					this.gdi.intersectClipRect(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
					),
					5,
				);
				return;
			}

			case 'ExcludeClipRect': {
				const res = this.gdi.excludeClipRect(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
				);
				this.returnStdcall(cpu, res, 5);
				return;
			}

			case 'GetClipBox': {
				const hdc = this.readArg(cpu, 0);
				const lprc = this.readArg(cpu, 1);
				const dc = this.gdi.getDc(hdc);
				const surf = dc ? this.gdi.getActiveSurface(dc) : null;
				if (dc && surf && lprc !== 0) {
					const r = dc.clipRect ?? { left: 0, top: 0, right: surf.width, bottom: surf.height };
					this.mem.writeU32(lprc + 0, r.left >>> 0);
					this.mem.writeU32(lprc + 4, r.top >>> 0);
					this.mem.writeU32(lprc + 8, r.right >>> 0);
					this.mem.writeU32(lprc + 12, r.bottom >>> 0);
					this.returnStdcall(cpu, 2, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'DeleteObject': {
				this.returnStdcall(cpu, this.gdi.deleteObject(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'SelectObject': {
				this.returnStdcall(cpu, this.gdi.selectObject(this.readArg(cpu, 0), this.readArg(cpu, 1)), 2);
				return;
			}

			case 'GetCurrentObject': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const uType = this.readArg(cpu, 1);
				let h = 0;
				if (dc) {
					if (uType === 1) h = dc.selectedPen; // OBJ_PEN
					else if (uType === 2) h = dc.selectedBrush; // OBJ_BRUSH
					else if (uType === 5) h = dc.selectedPalette; // OBJ_PAL
					else if (uType === 6) h = dc.selectedFont; // OBJ_FONT
					else if (uType === 7) h = dc.selectedBitmap; // OBJ_BITMAP
				}
				this.returnStdcall(cpu, h, 2);
				return;
			}

			case 'GetObjectA':
			case 'GetObjectW': {
				const hObj = this.readArg(cpu, 0);
				const cbBuffer = this.readArg(cpu, 1);
				const lpvObject = this.readArg(cpu, 2);
				const obj = this.gdi.getObject(hObj);
				if (!obj) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (obj.kind === 'bitmap') {
					const w = obj.surface.width;
					const h = obj.surface.height;
					const bpp = obj.bpp || 32;
					const isDib = obj.dibBitsAddr !== undefined;
					const stride = isDib
						? (((w * bpp + 31) >>> 5) << 2)
						: (((w * bpp + 15) >>> 4) << 1);
					const wantDibSection = isDib && cbBuffer >= 84;
					if (lpvObject !== 0 && cbBuffer >= 24) {
						this.mem.writeU32(lpvObject + 0, 0); // bmType
						this.mem.writeU32(lpvObject + 4, w >>> 0);
						this.mem.writeU32(lpvObject + 8, h >>> 0);
						this.mem.writeU32(lpvObject + 12, stride >>> 0);
						this.mem.writeU16(lpvObject + 16, 1); // bmPlanes
						this.mem.writeU16(lpvObject + 18, bpp);
						this.mem.writeU32(lpvObject + 20, obj.dibBitsAddr ?? 0);
						if (wantDibSection) {
							// DIBSECTION (84 bytes): BITMAP(24) + BITMAPINFOHEADER(40) + dsBitfields[3](12) + dshSection(4) + dsOffset(4)
							this.mem.zero(lpvObject + 24, 60);
							this.mem.writeU32(lpvObject + 24, 40); // biSize
							this.mem.writeU32(lpvObject + 28, w >>> 0); // biWidth
							this.mem.writeU32(lpvObject + 32, (obj.dibTopDown ? -h : h) >>> 0); // biHeight
							this.mem.writeU16(lpvObject + 36, 1); // biPlanes
							this.mem.writeU16(lpvObject + 38, bpp); // biBitCount
							this.mem.writeU32(lpvObject + 40, 0); // biCompression = BI_RGB
							this.mem.writeU32(lpvObject + 44, (stride * h) >>> 0); // biSizeImage
						}
					}
					this.returnStdcall(cpu, wantDibSection ? 84 : 24, 3);
					return;
				}
				if (obj.kind === 'font') {
					const size = fn === 'GetObjectW' ? 92 : 60;
					if (lpvObject !== 0 && cbBuffer >= size) {
						const lf = this.gdi.fontToLogFont(obj);
						this.mem.writeBytes(lpvObject, encodeLogFont({ ...lf, width: lf.width ?? 0 }, fn === 'GetObjectW'));
					}
					this.returnStdcall(cpu, size, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'GetObjectType': {
				const obj = this.gdi.getObject(this.readArg(cpu, 0));
				let t = 0;
				if (obj) {
					if (obj.kind === 'pen') t = 1;
					else if (obj.kind === 'brush') t = 2;
					else if (obj.kind === 'palette') t = 5;
					else if (obj.kind === 'font') t = 6;
					else if (obj.kind === 'bitmap') t = 7;
					else if (obj.kind === 'region') t = 8;
				}
				this.returnStdcall(cpu, t, 1);
				return;
			}

			case 'SetTextColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.textColor : 0xffff_ffff;
				if (dc) dc.textColor = this.readArg(cpu, 1) & 0x00ff_ffff;
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetTextColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.textColor : 0xffff_ffff, 1);
				return;
			}

			case 'SetBkColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.bkColor : 0xffff_ffff;
				if (dc) dc.bkColor = this.readArg(cpu, 1) & 0x00ff_ffff;
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetBkColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.bkColor : 0xffff_ffff, 1);
				return;
			}

			case 'SetBkMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.bkMode : 0;
				if (dc) dc.bkMode = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetBkMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.bkMode : 0, 1);
				return;
			}

			case 'SetTextAlign': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.textAlign : 0xffff_ffff;
				if (dc) dc.textAlign = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetTextAlign': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.textAlign : 0, 1);
				return;
			}

			case 'SetROP2': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.rop2 : 0;
				if (dc) dc.rop2 = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetROP2': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.rop2 : 13, 1);
				return;
			}

			case 'SetMapMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.mapMode : 0;
				if (dc) dc.mapMode = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetMapMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.mapMode : 1, 1);
				return;
			}

			case 'SetViewportOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lpPt = this.readArg(cpu, 3);
				if (dc) {
					if (lpPt !== 0) {
						this.mem.writeU32(lpPt + 0, dc.viewportOrgX >>> 0);
						this.mem.writeU32(lpPt + 4, dc.viewportOrgY >>> 0);
					}
					dc.viewportOrgX = x;
					dc.viewportOrgY = y;
					this.returnStdcall(cpu, 1, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'GetViewportOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const lpPt = this.readArg(cpu, 1);
				if (dc && lpPt !== 0) {
					this.mem.writeU32(lpPt + 0, dc.viewportOrgX >>> 0);
					this.mem.writeU32(lpPt + 4, dc.viewportOrgY >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'SetWindowOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lpPt = this.readArg(cpu, 3);
				if (dc) {
					if (lpPt !== 0) {
						this.mem.writeU32(lpPt + 0, dc.windowOrgX >>> 0);
						this.mem.writeU32(lpPt + 4, dc.windowOrgY >>> 0);
					}
					dc.windowOrgX = x;
					dc.windowOrgY = y;
					this.returnStdcall(cpu, 1, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'GetWindowOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const lpPt = this.readArg(cpu, 1);
				if (dc && lpPt !== 0) {
					this.mem.writeU32(lpPt + 0, dc.windowOrgX >>> 0);
					this.mem.writeU32(lpPt + 4, dc.windowOrgY >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'SetBrushOrgEx': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lppt = this.readArg(cpu, 3);
				const prev = this.brushOrgs.get(hdc) ?? { x: 0, y: 0 };
				if (lppt !== 0) {
					this.mem.writeU32(lppt + 0, prev.x >>> 0);
					this.mem.writeU32(lppt + 4, prev.y >>> 0);
				}
				this.brushOrgs.set(hdc, { x, y });
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'OffsetViewportOrgEx': {
				const hdc = this.readArg(cpu, 0);
				const prev = this.gdi.offsetViewportOrgEx(hdc, this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0);
				const lppt = this.readArg(cpu, 3);
				if (prev && lppt !== 0) {
					this.mem.writeU32(lppt + 0, prev.prevX >>> 0);
					this.mem.writeU32(lppt + 4, prev.prevY >>> 0);
				}
				this.returnStdcall(cpu, prev ? 1 : 0, 4);
				return;
			}

			case 'OffsetWindowOrgEx': {
				const hdc = this.readArg(cpu, 0);
				const prev = this.gdi.offsetWindowOrgEx(hdc, this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0);
				const lppt = this.readArg(cpu, 3);
				if (prev && lppt !== 0) {
					this.mem.writeU32(lppt + 0, prev.prevX >>> 0);
					this.mem.writeU32(lppt + 4, prev.prevY >>> 0);
				}
				this.returnStdcall(cpu, prev ? 1 : 0, 4);
				return;
			}

			case 'FloodFill': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.floodFill(hdc, this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0, this.readArg(cpu, 3));
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 4);
				return;
			}

			case 'ExtFloodFill': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.extFloodFill(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3),
					this.readArg(cpu, 4),
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 5);
				return;
			}

			case 'Arc': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.arc(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 9);
				return;
			}

			case 'Chord': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.chord(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 9);
				return;
			}

			case 'Pie': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.pie(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 9);
				return;
			}

			case 'PolyBezier':
			case 'PolyBezierTo': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const lppt = this.readArg(cpu, 1);
				const cPoints = this.readArg(cpu, 2) | 0;
				const pts: Array<{ x: number; y: number }> = [];
				if (lppt !== 0 && cPoints > 0 && cPoints <= 8192) {
					for (let i = 0; i < cPoints; i++) {
						pts.push({
							x: this.mem.readI32((lppt + i * 8) >>> 0),
							y: this.mem.readI32((lppt + i * 8 + 4) >>> 0),
						});
					}
				}
				const ok = fn === 'PolyBezier' ? this.gdi.polyBezier(hdc, pts) : this.gdi.polyBezierTo(hdc, pts);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'GradientFill':
			case 'GdiGradientFill': {
				const hdc = this.readArg(cpu, 0);
				const pVertex = this.readArg(cpu, 1);
				const nVertex = this.readArg(cpu, 2) >>> 0;
				const pMesh = this.readArg(cpu, 3);
				const nMesh = this.readArg(cpu, 4) >>> 0;
				const ulMode = this.readArg(cpu, 5) >>> 0;
				const vertices: Array<{ x: number; y: number; red: number; green: number; blue: number; alpha: number }> = [];
				const rects: Array<{ upperLeft: number; lowerRight: number }> = [];
				if (pVertex !== 0 && nVertex <= 4096) {
					for (let i = 0; i < nVertex; i++) {
						const off = (pVertex + i * 16) >>> 0;
						vertices.push({
							x: this.mem.readI32(off + 0),
							y: this.mem.readI32(off + 4),
							red: this.mem.readU16(off + 8),
							green: this.mem.readU16(off + 10),
							blue: this.mem.readU16(off + 12),
							alpha: this.mem.readU16(off + 14),
						});
					}
				}
				if (pMesh !== 0 && nMesh <= 4096) {
					for (let i = 0; i < nMesh; i++) {
						const off = (pMesh + i * 8) >>> 0;
						rects.push({
							upperLeft: this.mem.readU32(off + 0),
							lowerRight: this.mem.readU32(off + 4),
						});
					}
				}
				const ok = this.gdi.gradientFill(hdc, vertices, rects, ulMode);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 6);
				return;
			}

			case 'GetTextExtentExPointA':
			case 'GetTextExtentExPointW': {
				const hdc = this.readArg(cpu, 0);
				const lpszStr = this.readArg(cpu, 1);
				const cchStr = Math.max(0, this.readArg(cpu, 2) | 0);
				const nMaxExtent = this.readArg(cpu, 3) | 0;
				const lpnFit = this.readArg(cpu, 4);
				const lpnDx = this.readArg(cpu, 5);
				const lpSize = this.readArg(cpu, 6);
				const text = lpszStr !== 0 && cchStr > 0 ? this.readStr(lpszStr, fn === 'GetTextExtentExPointW', cchStr) : '';
				const res = this.gdi.getTextExtentExPoint(hdc, text, nMaxExtent);
				if (lpnFit !== 0) this.mem.writeU32(lpnFit, res.fitCount >>> 0);
				if (lpnDx !== 0) {
					for (let i = 0; i < res.dx.length; i++) {
						this.mem.writeU32((lpnDx + i * 4) >>> 0, res.dx[i] >>> 0);
					}
				}
				if (lpSize !== 0) {
					this.mem.writeU32(lpSize + 0, res.width >>> 0);
					this.mem.writeU32(lpSize + 4, res.height >>> 0);
				}
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			case 'SetStretchBltMode': {
				this.returnStdcall(cpu, 3, 2); // COLORONCOLOR
				return;
			}

			case 'GetDeviceCaps': {
				const idx = this.readArg(cpu, 1);
				let val = 0;
				if (idx === 2) val = 1; // TECHNOLOGY (DT_RASDISPLAY)
				else if (idx === 4) val = 320; // HORZSIZE (mm)
				else if (idx === 6) val = 240; // VERTSIZE (mm)
				else if (idx === 8) val = this.screenWidth; // HORZRES
				else if (idx === 10) val = this.screenHeight; // VERTRES
				else if (idx === 12) val = 32; // BITSPIXEL
				else if (idx === 14) val = 1; // PLANES
				else if (idx === 24) val = 0; // NUMCOLORS (truecolor)
				else if (idx === 38) val = 0x7e99; // RASTERCAPS
				else if (idx === 40 || idx === 42) val = 36; // ASPECTX / ASPECTY
				else if (idx === 44) val = 51; // ASPECTXY
				else if (idx === 88 || idx === 90) val = 96; // LOGPIXELSX / LOGPIXELSY
				else if (idx === 108) val = 24; // COLORRES
				this.returnStdcall(cpu, val, 2);
				return;
			}

			case 'SetPixel':
			case 'SetPixelV': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const res = this.gdi.setPixel(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3),
				);
				if (res !== 0xffff_ffff) this.markDcDirty(hdc);
				this.returnStdcall(cpu, fn === 'SetPixelV' ? (res !== 0xffff_ffff ? 1 : 0) : res, 4);
				return;
			}

			case 'GetPixel': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				this.returnStdcall(
					cpu,
					this.gdi.getPixel(hdc, this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0),
					3,
				);
				return;
			}

			case 'MoveToEx': {
				const res = this.gdi.moveToEx(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0);
				const lpPt = this.readArg(cpu, 3);
				if (res && lpPt !== 0) {
					this.mem.writeU32(lpPt + 0, res.prevX >>> 0);
					this.mem.writeU32(lpPt + 4, res.prevY >>> 0);
				}
				this.returnStdcall(cpu, res ? 1 : 0, 4);
				return;
			}

			case 'LineTo': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.lineTo(hdc, this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'Polyline':
			case 'Polygon': {
				const hdc = this.readArg(cpu, 0);
				const lpPts = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) | 0;
				const pts: Array<{ x: number; y: number }> = [];
				for (let i = 0; i < count && lpPts !== 0; i++) {
					pts.push({
						x: this.mem.readI32(lpPts + i * 8),
						y: this.mem.readI32(lpPts + i * 8 + 4),
					});
				}
				this.syncDibDc(hdc);
				const ok = fn === 'Polygon' ? this.gdi.polygon(hdc, pts) : this.gdi.polyline(hdc, pts);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'Rectangle': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.rectangle(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 5);
				return;
			}

			case 'RoundRect': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.roundRect(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 7);
				return;
			}

			case 'Ellipse': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.ellipse(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 5);
				return;
			}

			case 'TextOutA':
			case 'TextOutW': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lpStr = this.readArg(cpu, 3);
				const count = this.readArg(cpu, 4) | 0;
				if (lpStr !== 0 && count > 0) {
					this.syncDibDc(hdc);
					const text = this.readStr(lpStr, fn === 'TextOutW', count).slice(0, count);
					const ok = this.gdi.textOut(hdc, x, y, text);
					if (ok) this.markDcDirty(hdc);
					this.returnStdcall(cpu, ok ? 1 : 0, 5);
				} else {
					this.returnStdcall(cpu, 0, 5);
				}
				return;
			}

			case 'ExtTextOutA':
			case 'ExtTextOutW': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const options = this.readArg(cpu, 3);
				const lprc = this.readArg(cpu, 4);
				const lpStr = this.readArg(cpu, 5);
				const count = this.readArg(cpu, 6) | 0;
				const rect: GdiRect | null = lprc !== 0
					? {
						left: this.mem.readI32(lprc + 0),
						top: this.mem.readI32(lprc + 4),
						right: this.mem.readI32(lprc + 8),
						bottom: this.mem.readI32(lprc + 12),
					}
					: null;
				const lpDx = this.readArg(cpu, 7);
				const glyphIndex = (options & 0x0010) !== 0; // ETO_GLYPH_INDEX
				let text = '';
				if (lpStr !== 0 && count > 0) {
					if (glyphIndex) {
						for (let i = 0; i < count; i++) text += String.fromCharCode(this.mem.readU16((lpStr + i * 2) >>> 0));
					} else {
						text = this.readStr(lpStr, fn === 'ExtTextOutW', count).slice(0, count);
					}
				}
				let dx: number[] | null = null;
				if (lpDx !== 0 && text.length > 0) {
					// ETO_PDY (0x2000) interleaves x and y advances
					const step = (options & 0x2000) !== 0 ? 8 : 4;
					dx = [];
					for (let i = 0; i < text.length; i++) dx.push(this.mem.readI32((lpDx + i * step) >>> 0));
				}
				this.syncDibDc(hdc);
				const ok = this.gdi.extTextOut(hdc, x, y, options, rect, text, dx);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 8);
				return;
			}

			case 'GetTextExtentPoint32A':
			case 'GetTextExtentPoint32W':
			case 'GetTextExtentPointA':
			case 'GetTextExtentPointW': {
				const hdc = this.readArg(cpu, 0);
				const lpStr = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) | 0;
				const lpSize = this.readArg(cpu, 3);
				const text = lpStr !== 0 && count > 0 ? this.readStr(lpStr, fn.endsWith('W'), count).slice(0, count) : '';
				const ext = this.gdi.getTextExtent(hdc, text);
				if (lpSize !== 0) {
					this.mem.writeU32(lpSize + 0, ext.cx);
					this.mem.writeU32(lpSize + 4, ext.cy);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetTextMetricsA':
			case 'GetTextMetricsW': {
				const hdc = this.readArg(cpu, 0);
				const lptm = this.readArg(cpu, 1);
				const isWide = fn === 'GetTextMetricsW';
				const realized = lptm !== 0 ? this.gdi.getRealizedFont(hdc) : null;
				if (realized) {
					this.mem.writeBytes(lptm, encodeTextMetric(realized.tm, isWide));
				} else if (lptm !== 0) {
					const tm = this.gdi.getTextMetrics(hdc);
					const faceLower = (tm.faceName || '').toLowerCase();
					const isSymbol =
						faceLower === 'symbol' ||
						faceLower.startsWith('wingdings') ||
						faceLower === 'webdings' ||
						faceLower === 'marlett';
					const isMono =
						faceLower.includes('mono') ||
						faceLower.includes('courier') ||
						faceLower.includes('consolas') ||
						faceLower.includes('fixedsys') ||
						faceLower.includes('terminal') ||
						faceLower.includes('lucida console');
					const pitchAndFamily = (isMono ? 0x31 : 0x22) | 0x04; // TMPF_TRUETYPE
					const charSet = isSymbol ? 2 : 0; // SYMBOL_CHARSET : ANSI_CHARSET

					this.mem.zero(lptm, isWide ? 60 : 56);
					this.mem.writeU32(lptm + 0, tm.tmHeight);
					this.mem.writeU32(lptm + 4, tm.tmAscent);
					this.mem.writeU32(lptm + 8, tm.tmDescent);
					this.mem.writeU32(lptm + 12, tm.tmInternalLeading);
					this.mem.writeU32(lptm + 16, tm.tmExternalLeading);
					this.mem.writeU32(lptm + 20, tm.tmAveCharWidth);
					this.mem.writeU32(lptm + 24, tm.tmMaxCharWidth);
					this.mem.writeU32(lptm + 28, tm.tmWeight);
					this.mem.writeU32(lptm + 32, 0); // tmOverhang
					this.mem.writeU32(lptm + 36, 96); // tmDigitizedAspectX
					this.mem.writeU32(lptm + 40, 96); // tmDigitizedAspectY
					if (isWide) {
						this.mem.writeU16(lptm + 44, 0x0020); // tmFirstChar
						this.mem.writeU16(lptm + 46, isSymbol ? 0x00ff : 0x26ff); // tmLastChar
						this.mem.writeU16(lptm + 48, 0x003f); // tmDefaultChar
						this.mem.writeU16(lptm + 50, 0x0020); // tmBreakChar
						this.mem.writeU8(lptm + 52, tm.tmItalic ? 1 : 0);
						this.mem.writeU8(lptm + 53, tm.tmUnderlined ? 1 : 0);
						this.mem.writeU8(lptm + 54, 0); // tmStruckOut
						this.mem.writeU8(lptm + 55, pitchAndFamily);
						this.mem.writeU8(lptm + 56, charSet);
					} else {
						this.mem.writeU8(lptm + 44, 0x20); // tmFirstChar
						this.mem.writeU8(lptm + 45, 0xff); // tmLastChar
						this.mem.writeU8(lptm + 46, 0x3f); // tmDefaultChar
						this.mem.writeU8(lptm + 47, 0x20); // tmBreakChar
						this.mem.writeU8(lptm + 48, tm.tmItalic ? 1 : 0);
						this.mem.writeU8(lptm + 49, tm.tmUnderlined ? 1 : 0);
						this.mem.writeU8(lptm + 50, 0); // tmStruckOut
						this.mem.writeU8(lptm + 51, pitchAndFamily);
						this.mem.writeU8(lptm + 52, charSet);
					}
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'BitBlt': {
				const hdcDst = this.readArg(cpu, 0);
				const hdcSrc = this.readArg(cpu, 5);
				this.syncDibDc(hdcDst);
				if (hdcSrc !== 0 && hdcSrc !== hdcDst) this.syncDibDc(hdcSrc);
				const ok = this.gdi.bitBlt(
					hdcDst,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					hdcSrc,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8),
				);
				if (ok) this.markDcDirty(hdcDst);
				this.returnStdcall(cpu, ok ? 1 : 0, 9);
				return;
			}

			case 'StretchBlt': {
				const hdcDst = this.readArg(cpu, 0);
				const hdcSrc = this.readArg(cpu, 5);
				this.syncDibDc(hdcDst);
				if (hdcSrc !== 0 && hdcSrc !== hdcDst) this.syncDibDc(hdcSrc);
				const ok = this.gdi.stretchBlt(
					hdcDst,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					hdcSrc,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					this.readArg(cpu, 10),
				);
				if (ok) this.markDcDirty(hdcDst);
				this.returnStdcall(cpu, ok ? 1 : 0, 11);
				return;
			}

			case 'PatBlt': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const ok = this.gdi.patBlt(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 6);
				return;
			}

			case 'MaskBlt': {
				const hdcDst = this.readArg(cpu, 0);
				const hdcSrc = this.readArg(cpu, 5);
				this.syncDibDc(hdcDst);
				if (hdcSrc !== 0 && hdcSrc !== hdcDst) this.syncDibDc(hdcSrc);
				const ok = this.gdi.maskBlt(
					hdcDst,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					hdcSrc,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8),
					this.readArg(cpu, 9) | 0,
					this.readArg(cpu, 10) | 0,
					this.readArg(cpu, 11),
				);
				if (ok) this.markDcDirty(hdcDst);
				this.returnStdcall(cpu, ok ? 1 : 0, 12);
				return;
			}

			case 'TransparentBlt':
			case 'GdiTransparentBlt': {
				const hdc = this.readArg(cpu, 0);
				const hdcSrc = this.readArg(cpu, 5);
				this.syncDibDc(hdc);
				if (hdcSrc !== 0 && hdcSrc !== hdc) this.syncDibDc(hdcSrc);
				const ok = this.gdi.transparentBlt(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					hdcSrc,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					this.readArg(cpu, 10),
				);
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 11);
				return;
			}

			case 'StretchDIBits': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const lines = this.gdi.stretchDiBits(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.mem,
					this.readArg(cpu, 9),
					this.readArg(cpu, 10),
					this.readArg(cpu, 12),
					this.readArg(cpu, 11) >>> 0,
				);
				if (lines > 0) this.markDcDirty(hdc);
				this.returnStdcall(cpu, lines, 13);
				return;
			}

			case 'SetDIBitsToDevice': {
				const hdc = this.readArg(cpu, 0);
				this.syncDibDc(hdc);
				const lines = this.gdi.setDiBitsToDevice(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.mem,
					this.readArg(cpu, 9),
					this.readArg(cpu, 10),
					this.readArg(cpu, 7) >>> 0,
					this.readArg(cpu, 8) >>> 0,
					this.readArg(cpu, 11) >>> 0,
				);
				if (lines > 0) this.markDcDirty(hdc);
				this.returnStdcall(cpu, lines, 12);
				return;
			}

			case 'GetDIBits': {
				// (hdc, hbm, start, cLines, lpvBits, lpbmi, usage)
				const hbm = this.readArg(cpu, 1);
				const start = Math.max(0, this.readArg(cpu, 2) | 0);
				const cLines = Math.max(0, this.readArg(cpu, 3) | 0);
				const lpvBits = this.readArg(cpu, 4);
				const lpbmi = this.readArg(cpu, 5);
				const obj = this.gdi.getObject(hbm);
				if (!obj || obj.kind !== 'bitmap' || lpbmi === 0) {
					this.returnStdcall(cpu, 0, 7);
					return;
				}
				if (obj.dibBitsAddr) {
					this.gdi.syncDibSectionBitmap(hbm, this.mem);
				}
				const surf = obj.surface;
				const w = surf.width;
				const h = surf.height;
				if (lpvBits === 0) {
					const existingSize = this.mem.readU32(lpbmi + 0);
					const existingBpp = this.mem.readU16(lpbmi + 14);
					const bpp = existingBpp === 24 || existingBpp === 32 ? existingBpp : 32;
					const stride = bpp === 24 ? ((w * 3 + 3) & ~3) : w * 4;
					if (existingSize < 40) this.mem.writeU32(lpbmi + 0, 40);
					this.mem.writeU32(lpbmi + 4, w >>> 0);
					this.mem.writeU32(lpbmi + 8, h >>> 0);
					this.mem.writeU16(lpbmi + 12, 1);
					this.mem.writeU16(lpbmi + 14, bpp);
					this.mem.writeU32(lpbmi + 16, 0); // BI_RGB
					this.mem.writeU32(lpbmi + 20, (stride * h) >>> 0);
					this.returnStdcall(cpu, 1, 7);
					return;
				}
				const biHeight = this.mem.readI32(lpbmi + 8);
				const topDown = biHeight < 0;
				const reqBpp = this.mem.readU16(lpbmi + 14);
				const bpp = reqBpp === 24 ? 24 : 32;
				const stride = bpp === 24 ? ((w * 3 + 3) & ~3) : w * 4;
				const count = Math.min(cLines, Math.max(0, h - start));
				const rowBuf = new Uint8Array(stride);
				for (let i = 0; i < count; i++) {
					const srcY = topDown ? start + i : h - 1 - (start + i);
					if (srcY < 0 || srcY >= h) continue;
					const srcRowOff = srcY * w * 4;
					if (bpp === 24) {
						rowBuf.fill(0);
						for (let x = 0; x < w; x++) {
							const p = srcRowOff + x * 4;
							const d = x * 3;
							rowBuf[d] = surf.rgba[p + 2];
							rowBuf[d + 1] = surf.rgba[p + 1];
							rowBuf[d + 2] = surf.rgba[p];
						}
					} else {
						for (let x = 0; x < w; x++) {
							const p = srcRowOff + x * 4;
							const d = x * 4;
							rowBuf[d] = surf.rgba[p + 2];
							rowBuf[d + 1] = surf.rgba[p + 1];
							rowBuf[d + 2] = surf.rgba[p];
							rowBuf[d + 3] = surf.rgba[p + 3];
						}
					}
					this.mem.writeBytes((lpvBits + i * stride) >>> 0, rowBuf);
				}
				this.returnStdcall(cpu, count, 7);
				return;
			}

			case 'SetDIBits': {
				// (hdc, hbm, start, cLines, lpBits, lpbmi, usage)
				const hdc = this.readArg(cpu, 0);
				const hbm = this.readArg(cpu, 1);
				const start = Math.max(0, this.readArg(cpu, 2) | 0);
				const cLines = Math.max(0, this.readArg(cpu, 3) | 0);
				const lpBits = this.readArg(cpu, 4);
				const lpbmi = this.readArg(cpu, 5);
				const usage = this.readArg(cpu, 6) >>> 0;
				const copied = this.gdi.setDibits(hdc, hbm, start, cLines, this.mem, lpBits, lpbmi, usage);
				this.returnStdcall(cpu, copied, 7);
				return;
			}

			case 'AlphaBlend':
			case 'GdiAlphaBlend': {
				const hdcDst = this.readArg(cpu, 0);
				const hdcSrc = this.readArg(cpu, 5);
				const blendFunc = this.readArg(cpu, 10) >>> 0;
				const sca = (blendFunc >>> 16) & 0xff;
				const alphaFormat = (blendFunc >>> 24) & 0xff;
				this.syncDibDc(hdcDst);
				if (hdcSrc !== 0 && hdcSrc !== hdcDst) this.syncDibDc(hdcSrc);
				const ok = this.gdi.alphaBlend(
					hdcDst,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					hdcSrc,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					sca,
					alphaFormat,
				);
				if (ok) this.markDcDirty(hdcDst);
				this.returnStdcall(cpu, ok ? 1 : 0, 11);
				return;
			}

			case 'GdiFlush': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetLayout': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'SetLayout': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'GetDCOrgEx': {
				const lppt = this.readArg(cpu, 1);
				if (lppt !== 0) {
					this.mem.writeU32(lppt + 0, 0);
					this.mem.writeU32(lppt + 4, 0);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'PtVisible': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'LineDDA': {
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'GetTextFaceA':
			case 'GetTextFaceW': {
				const isWide = fn === 'GetTextFaceW';
				const c = this.readArg(cpu, 1);
				const lpName = this.readArg(cpu, 2);
				const face = this.gdi.getTextFaceName(this.readArg(cpu, 0));
				if (lpName === 0 || c === 0) {
					this.returnStdcall(cpu, face.length + 1, 3);
					return;
				}
				this.writeStr(lpName, face, isWide, c);
				this.returnStdcall(cpu, Math.min(face.length + 1, c), 3);
				return;
			}

			case 'EnumFontsA':
			case 'EnumFontsW': {
				const isWide = fn === 'EnumFontsW';
				const lpFaceName = this.readArg(cpu, 1);
				const lpProc = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const filterName = lpFaceName !== 0 ? this.readStr(lpFaceName, isWide, 32).trim().toLowerCase() : '';
				const lastRet = await this.invokeFontEnumCallback(cpu, filterName, lpProc, lParam, isWide);
				this.returnStdcall(cpu, lastRet, 4);
				return;
			}

			case 'LPtoDP': {
				const hdc = this.readArg(cpu, 0);
				const lppt = this.readArg(cpu, 1);
				const c = this.readArg(cpu, 2) | 0;
				const pts: Array<{ x: number; y: number }> = [];
				if (lppt !== 0 && c > 0 && c <= 8192) {
					for (let i = 0; i < c; i++) {
						pts.push({
							x: this.mem.readI32((lppt + i * 8) >>> 0),
							y: this.mem.readI32((lppt + i * 8 + 4) >>> 0),
						});
					}
				}
				const ok = this.gdi.lpToDp(hdc, pts);
				if (ok && lppt !== 0) {
					for (let i = 0; i < pts.length; i++) {
						this.mem.writeU32((lppt + i * 8) >>> 0, pts[i].x >>> 0);
						this.mem.writeU32((lppt + i * 8 + 4) >>> 0, pts[i].y >>> 0);
					}
				}
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'SetViewportExtEx':
			case 'SetWindowExtEx': {
				const lpsz = this.readArg(cpu, 3);
				if (lpsz !== 0) {
					this.mem.writeU32(lpsz + 0, 1);
					this.mem.writeU32(lpsz + 4, 1);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'StartDocA':
			case 'StartDocW': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'EndDoc':
			case 'AbortDoc':
			case 'StartPage':
			case 'EndPage': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetAbortProc': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			// region queries: wxWidgets (Audacity) reads update regions back with GetRgnBox and
			// GetRegionData; regions are kept as rect lists in gdi.ts
			case 'GetRgnBox': {
				const obj = this.gdi.getObject(this.readArg(cpu, 0));
				const lprc = this.readArg(cpu, 1);
				if (!obj || obj.kind !== 'region' || lprc === 0) {
					this.returnStdcall(cpu, 0, 2); // ERROR
					return;
				}
				const box = regionBounds(obj.rects);
				this.mem.writeU32(lprc, box.left >>> 0);
				this.mem.writeU32(lprc + 4, box.top >>> 0);
				this.mem.writeU32(lprc + 8, box.right >>> 0);
				this.mem.writeU32(lprc + 12, box.bottom >>> 0);
				this.returnStdcall(cpu, obj.rects.length === 0 ? 1 : obj.rects.length === 1 ? 2 : 3, 2); // NULL/SIMPLE/COMPLEXREGION
				return;
			}

			case 'GetRegionData': {
				const obj = this.gdi.getObject(this.readArg(cpu, 0));
				const nCount = this.readArg(cpu, 1) >>> 0;
				const lpRgnData = this.readArg(cpu, 2);
				if (!obj || obj.kind !== 'region') {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				// RGNDATAHEADER (32 bytes) then one RECT per band rect
				const need = 32 + obj.rects.length * 16;
				if (lpRgnData === 0) {
					this.returnStdcall(cpu, need, 3);
					return;
				}
				if (nCount < need) {
					this.mem.setLastError(234); // ERROR_MORE_DATA
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				const box = regionBounds(obj.rects);
				this.mem.writeU32(lpRgnData, 32); // dwSize
				this.mem.writeU32(lpRgnData + 4, 1); // iType RDH_RECTANGLES
				this.mem.writeU32(lpRgnData + 8, obj.rects.length); // nCount
				this.mem.writeU32(lpRgnData + 12, obj.rects.length * 16); // nRgnSize
				this.mem.writeU32(lpRgnData + 16, box.left >>> 0);
				this.mem.writeU32(lpRgnData + 20, box.top >>> 0);
				this.mem.writeU32(lpRgnData + 24, box.right >>> 0);
				this.mem.writeU32(lpRgnData + 28, box.bottom >>> 0);
				obj.rects.forEach((r, i) => {
					const p = lpRgnData + 32 + i * 16;
					this.mem.writeU32(p, r.left >>> 0);
					this.mem.writeU32(p + 4, r.top >>> 0);
					this.mem.writeU32(p + 8, r.right >>> 0);
					this.mem.writeU32(p + 12, r.bottom >>> 0);
				});
				this.returnStdcall(cpu, need, 3);
				return;
			}

			case 'PtInRegion': {
				const obj = this.gdi.getObject(this.readArg(cpu, 0));
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const hit = !!obj && obj.kind === 'region' && obj.rects.some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
				this.returnStdcall(cpu, hit ? 1 : 0, 3);
				return;
			}

			case 'RectInRegion': {
				const obj = this.gdi.getObject(this.readArg(cpu, 0));
				const lprc = this.readArg(cpu, 1);
				let hit = false;
				if (obj && obj.kind === 'region' && lprc !== 0) {
					const l = this.mem.readI32(lprc);
					const t = this.mem.readI32(lprc + 4);
					const rr = this.mem.readI32(lprc + 8);
					const b = this.mem.readI32(lprc + 12);
					hit = obj.rects.some((r) => l < r.right && rr > r.left && t < r.bottom && b > r.top);
				}
				this.returnStdcall(cpu, hit ? 1 : 0, 2);
				return;
			}

			case 'OffsetRgn': {
				const obj = this.gdi.getObject(this.readArg(cpu, 0));
				const dx = this.readArg(cpu, 1) | 0;
				const dy = this.readArg(cpu, 2) | 0;
				if (!obj || obj.kind !== 'region') {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				for (const r of obj.rects) {
					r.left += dx;
					r.right += dx;
					r.top += dy;
					r.bottom += dy;
				}
				this.returnStdcall(cpu, obj.rects.length === 0 ? 1 : obj.rects.length === 1 ? 2 : 3, 3);
				return;
			}

			case 'EqualRgn': {
				const a = this.gdi.getObject(this.readArg(cpu, 0));
				const b = this.gdi.getObject(this.readArg(cpu, 1));
				if (!a || !b || a.kind !== 'region' || b.kind !== 'region') {
					this.returnStdcall(cpu, 0xffff_ffff, 2); // ERROR
					return;
				}
				const key = (rs: ReadonlyArray<{ left: number; top: number; right: number; bottom: number }>) =>
					rs.map((r) => `${r.top},${r.left},${r.bottom},${r.right}`).sort().join(';');
				this.returnStdcall(cpu, key(a.rects) === key(b.rects) ? 1 : 0, 2);
				return;
			}

			case 'CombineRgn': {
				const res = this.gdi.combineRgn(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1),
					this.readArg(cpu, 2),
					this.readArg(cpu, 3) | 0,
				);
				this.returnStdcall(cpu, res, 4);
				return;
			}

			case 'SetRectRgn': {
				const ok = this.gdi.setRectRgn(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 5);
				return;
			}

			case 'FillRgn': {
				const hdc = this.readArg(cpu, 0);
				const ok = this.gdi.fillRgn(hdc, this.readArg(cpu, 1), this.readArg(cpu, 2));
				if (ok) this.markDcDirty(hdc);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'CreateRoundRectRgn': {
				const h = this.gdi.createRectRgn(
					this.readArg(cpu, 0) | 0,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
				);
				this.returnStdcall(cpu, h, 6);
				return;
			}

			case 'CreatePolygonRgn': {
				const pptl = this.readArg(cpu, 0);
				const cPoint = this.readArg(cpu, 1) | 0;
				let minX = 0;
				let minY = 0;
				let maxX = 1;
				let maxY = 1;
				if (pptl !== 0 && cPoint > 0 && cPoint < 4096) {
					minX = this.mem.readI32(pptl);
					maxX = minX;
					minY = this.mem.readI32(pptl + 4);
					maxY = minY;
					for (let i = 1; i < cPoint; i++) {
						const x = this.mem.readI32(pptl + i * 8);
						const y = this.mem.readI32(pptl + i * 8 + 4);
						if (x < minX) minX = x;
						if (x > maxX) maxX = x;
						if (y < minY) minY = y;
						if (y > maxY) maxY = y;
					}
				}
				this.returnStdcall(cpu, this.gdi.createRectRgn(minX, minY, maxX, maxY), 3);
				return;
			}

			case 'OffsetRgn': {
				this.returnStdcall(cpu, 2, 3); // SIMPLEREGION
				return;
			}

			case 'RectVisible': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'UnrealizeObject': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'DPtoLP': {
				const hdc = this.readArg(cpu, 0);
				const lppt = this.readArg(cpu, 1);
				const c = this.readArg(cpu, 2) | 0;
				const pts: Array<{ x: number; y: number }> = [];
				if (lppt !== 0 && c > 0 && c <= 8192) {
					for (let i = 0; i < c; i++) {
						pts.push({
							x: this.mem.readI32((lppt + i * 8) >>> 0),
							y: this.mem.readI32((lppt + i * 8 + 4) >>> 0),
						});
					}
				}
				const ok = this.gdi.dpToLp(hdc, pts);
				if (ok && lppt !== 0) {
					for (let i = 0; i < pts.length; i++) {
						this.mem.writeU32((lppt + i * 8) >>> 0, pts[i].x >>> 0);
						this.mem.writeU32((lppt + i * 8 + 4) >>> 0, pts[i].y >>> 0);
					}
				}
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'ScaleWindowExtEx': {
				const lpsz = this.readArg(cpu, 5);
				if (lpsz !== 0) {
					this.mem.writeU32(lpsz + 0, 1);
					this.mem.writeU32(lpsz + 4, 1);
				}
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'Escape': {
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'ChoosePixelFormat': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetPixelFormat': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetPixelFormat': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'DescribePixelFormat': {
				const nBytes = this.readArg(cpu, 2) >>> 0;
				const ppfd = this.readArg(cpu, 3) >>> 0;
				if (ppfd !== 0 && nBytes >= 40) {
					for (let i = 0; i < 40; i += 4) this.mem.writeU32((ppfd + i) >>> 0, 0);
					this.mem.writeU16(ppfd + 0, 40); // nSize
					this.mem.writeU16(ppfd + 2, 1); // nVersion
					this.mem.writeU32(ppfd + 4, 0x25); // PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER
					this.mem.writeU8(ppfd + 8, 0); // PFD_TYPE_RGBA
					this.mem.writeU8(ppfd + 9, 32); // cColorBits
					this.mem.writeU8(ppfd + 10, 8); // cRedBits
					this.mem.writeU8(ppfd + 12, 8); // cGreenBits
					this.mem.writeU8(ppfd + 14, 8); // cBlueBits
					this.mem.writeU8(ppfd + 16, 8); // cAlphaBits
					this.mem.writeU8(ppfd + 23, 24); // cDepthBits
					this.mem.writeU8(ppfd + 24, 8); // cStencilBits
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SwapBuffers': {
				this.graphics.dispatch(
					'opengl32.dll',
					'SwapBuffers',
					cpu,
					this.mem,
					this.boundReadArg,
					this.boundReturnStdcall,
					this.boundReturnCdecl,
				);
				return;
			}

			default:
				if (this.tryCatalogFallback(cpu, 'gdi32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'gdi32.dll', fn);
		}
	}

	// =========================================================================
	// msvcrt.dll (cdecl!)
	// =========================================================================
	private getMsvcrtStreamsByFd(): Map<number, {
		posixPath: string;
		size: number;
		pos: number;
		kind: string;
		dirty: boolean;
		readable: boolean;
		writable: boolean;
		data: Uint8Array;
	}> | undefined {
		// MsvcrtStdio owns _open/_wopen/_open_osfhandle fds in streamsByFd; bridge
		// it here so _fstat/_dup/_dup2/_tell/_get_osfhandle and ReadFile/WriteFile/GetFileType share the same fd table.
		return (this.msvcrt as unknown as {
			streamsByFd?: Map<number, {
				posixPath: string;
				size: number;
				pos: number;
				kind: string;
				dirty: boolean;
				readable: boolean;
				writable: boolean;
				data: Uint8Array;
			}>;
		}).streamsByFd;
	}

	private async dispatchMsvcrt(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case '_EH_prolog': {
				// MSVC6/Win98 SEH function prologue:
				// EAX = __ehhandler, [ESP] = return address to caller.
				// Pushes SEH frame { next=fs:[0], handler=EAX, trylevel=-1 },
				// replaces caller return slot with saved EBP, sets EBP = &saved_ebp,
				// links fs:[0] = ESP, and returns to caller.
				const retAddr = this.mem.readU32(cpu.esp);
				const handler = cpu.eax >>> 0;
				const fsBase = cpu.fsBase >>> 0;
				const oldFs0 = fsBase !== 0 ? this.mem.readU32(fsBase) : 0xffff_ffff;
				this.mem.writeU32(cpu.esp, cpu.ebp >>> 0);
				const newEbp = cpu.esp >>> 0;
				cpu.push32(0xffff_ffff);
				cpu.push32(handler);
				cpu.push32(oldFs0);
				if (fsBase !== 0) {
					this.mem.writeU32(fsBase, cpu.esp >>> 0);
				}
				cpu.ebp = newEbp;
				cpu.eax = oldFs0;
				cpu.eip = retAddr >>> 0;
				return;
			}

			case 'malloc': {
				this.returnCdecl(cpu, this.mem.heapAlloc(this.readArg(cpu, 0), false));
				return;
			}

			case 'calloc': {
				const total = (this.readArg(cpu, 0) * this.readArg(cpu, 1)) >>> 0;
				this.returnCdecl(cpu, this.mem.heapAlloc(total, true));
				return;
			}

			case 'realloc': {
				const ptr = this.readArg(cpu, 0);
				const newSize = this.readArg(cpu, 1);
				if (ptr === 0) {
					this.returnCdecl(cpu, this.mem.heapAlloc(newSize, false));
					return;
				}
				const oldSize = this.mem.heapSize(ptr);
				const next = this.mem.heapAlloc(newSize, false);
				if (next !== 0 && oldSize > 0) {
					this.mem.writeBytes(next, this.mem.readBytes(ptr, Math.min(oldSize, newSize)));
					this.mem.heapFree(ptr);
				}
				this.returnCdecl(cpu, next);
				return;
			}

			case 'free': {
				this.mem.heapFree(this.readArg(cpu, 0));
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_msize': {
				const ptr = this.readArg(cpu, 0);
				this.returnCdecl(cpu, ptr === 0 ? 0 : this.mem.heapSize(ptr));
				return;
			}

			case '_expand': {
				const ptr = this.readArg(cpu, 0);
				const size = this.readArg(cpu, 1) >>> 0;
				const cur = ptr === 0 ? 0 : this.mem.heapSize(ptr);
				this.returnCdecl(cpu, cur > 0 && size <= cur ? ptr : 0);
				return;
			}

			case 'memcpy':
			case 'memmove': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'memset': {
				const dst = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1) & 0xff;
				const len = this.readArg(cpu, 2);
				if (len > 0) {
					const fill = new Uint8Array(len);
					fill.fill(val);
					this.mem.writeBytes(dst, fill);
				}
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'memcmp': {
				const a = this.mem.readBytes(this.readArg(cpu, 0), this.readArg(cpu, 2));
				const b = this.mem.readBytes(this.readArg(cpu, 1), this.readArg(cpu, 2));
				let diff = 0;
				for (let i = 0; i < a.length; i++) {
					if (a[i] !== b[i]) {
						diff = a[i] - b[i];
						break;
					}
				}
				this.returnCdecl(cpu, diff >>> 0);
				return;
			}

			case 'strlen': {
				const str = this.readArg(cpu, 0);
				this.returnCdecl(cpu, str === 0 ? 0 : this.mem.readCString(str).length);
				return;
			}

			case 'wcslen': {
				const str = this.readArg(cpu, 0);
				this.returnCdecl(cpu, str === 0 ? 0 : this.mem.readWString(str).length);
				return;
			}

			case 'strcpy':
			case 'wcscpy': {
				const isWide = fn === 'wcscpy';
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				this.writeStr(dst, this.readStr(src, isWide), isWide);
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'strncpy':
			case 'wcsncpy': {
				const isWide = fn === 'wcsncpy';
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				const s = this.readStr(src, isWide, n);
				for (let i = 0; i < n; i++) {
					const code = i < s.length ? s.charCodeAt(i) : 0;
					if (isWide) this.mem.writeU16(dst + i * 2, code);
					else this.mem.writeU8(dst + i, code & 0xff);
				}
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'strcat':
			case 'wcscat': {
				const isWide = fn === 'wcscat';
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				this.writeStr(dst, this.readStr(dst, isWide) + this.readStr(src, isWide), isWide);
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'strcmp':
			case 'wcscmp':
			case 'stricmp':
			case '_stricmp': {
				const isWide = fn === 'wcscmp';
				const ci = fn.includes('stricmp');
				let a = this.readStr(this.readArg(cpu, 0), isWide);
				let b = this.readStr(this.readArg(cpu, 1), isWide);
				if (ci) {
					a = a.toLowerCase();
					b = b.toLowerCase();
				}
				this.returnCdecl(cpu, (a < b ? -1 : a > b ? 1 : 0) >>> 0);
				return;
			}

			case 'strncmp': {
				const n = this.readArg(cpu, 2);
				const a = this.mem.readCString(this.readArg(cpu, 0), n).slice(0, n);
				const b = this.mem.readCString(this.readArg(cpu, 1), n).slice(0, n);
				this.returnCdecl(cpu, (a < b ? -1 : a > b ? 1 : 0) >>> 0);
				return;
			}

			case 'strchr':
			case 'strrchr': {
				const strPtr = this.readArg(cpu, 0);
				const ch = String.fromCharCode(this.readArg(cpu, 1) & 0xff);
				const s = this.mem.readCString(strPtr);
				const idx = fn === 'strrchr' ? s.lastIndexOf(ch) : s.indexOf(ch);
				this.returnCdecl(cpu, idx >= 0 ? (strPtr + idx) >>> 0 : 0);
				return;
			}

			case 'strstr': {
				const hPtr = this.readArg(cpu, 0);
				const nPtr = this.readArg(cpu, 1);
				const idx = this.mem.readCString(hPtr).indexOf(this.mem.readCString(nPtr));
				this.returnCdecl(cpu, idx >= 0 ? (hPtr + idx) >>> 0 : 0);
				return;
			}

			case 'puts': {
				const s = this.mem.readCString(this.readArg(cpu, 0));
				this.writeStdout(`${s}\n`);
				this.returnCdecl(cpu, s.length + 1);
				return;
			}

			case 'putchar': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.writeStdout(String.fromCharCode(c));
				this.returnCdecl(cpu, c);
				return;
			}

			case 'printf': {
				const fmt = this.mem.readCString(this.readArg(cpu, 0));
				const out = this.formatPrintf(fmt, false, (i) => this.readArg(cpu, 1 + i));
				this.writeStdout(out);
				this.returnCdecl(cpu, out.length);
				return;
			}

			case 'sprintf':
			case 'swprintf': {
				const isWide = fn === 'swprintf';
				const dst = this.readArg(cpu, 0);
				const fmt = this.readStr(this.readArg(cpu, 1), isWide);
				const out = this.formatPrintf(fmt, isWide, (i) => this.readArg(cpu, 2 + i));
				const written = this.writeStr(dst, out, isWide);
				this.returnCdecl(cpu, written);
				return;
			}

			case '_snprintf':
			case 'snprintf': {
				const dst = this.readArg(cpu, 0);
				const count = this.readArg(cpu, 1);
				const fmt = this.mem.readCString(this.readArg(cpu, 2));
				const out = this.formatPrintf(fmt, false, (i) => this.readArg(cpu, 3 + i));
				const written = count > 0 ? this.mem.writeCString(dst, out, count) : 0;
				this.returnCdecl(cpu, written);
				return;
			}

			case 'atoi':
			case 'atol': {
				const s = this.mem.readCString(this.readArg(cpu, 0)).trim();
				this.returnCdecl(cpu, (parseInt(s, 10) || 0) >>> 0);
				return;
			}

			case 'srand': {
				this.randSeed = this.readArg(cpu, 0) >>> 0;
				this.returnCdecl(cpu, 0);
				return;
			}

			case 'rand': {
				this.randSeed = (Math.imul(this.randSeed, 214013) + 2531011) >>> 0;
				this.returnCdecl(cpu, (this.randSeed >>> 16) & 0x7fff);
				return;
			}

			case 'time': {
				const pTime = this.readArg(cpu, 0);
				const sec = Math.floor(Date.now() / 1000) >>> 0;
				if (pTime !== 0) this.mem.writeU32(pTime, sec);
				this.returnCdecl(cpu, sec);
				return;
			}

			case 'clock': {
				this.returnCdecl(cpu, (Date.now() - this.startTimeMs) >>> 0);
				return;
			}

			case 'wcschr': {
				const s = this.readArg(cpu, 0);
				const target = this.readArg(cpu, 1) & 0xffff;
				let p = s;
				let found = 0;
				while (p !== 0) {
					const ch = this.mem.readU16(p);
					if (ch === target) {
						found = p;
						break;
					}
					if (ch === 0) break;
					p = (p + 2) >>> 0;
				}
				this.returnCdecl(cpu, found);
				return;
			}

			case 'wcsrchr': {
				const s = this.readArg(cpu, 0);
				const target = this.readArg(cpu, 1) & 0xffff;
				let p = s;
				let found = 0;
				while (p !== 0) {
					const ch = this.mem.readU16(p);
					if (ch === target) found = p;
					if (ch === 0) break;
					p = (p + 2) >>> 0;
				}
				this.returnCdecl(cpu, found);
				return;
			}

			case 'wcsstr': {
				const hayPtr = this.readArg(cpu, 0);
				const needlePtr = this.readArg(cpu, 1);
				if (hayPtr === 0 || needlePtr === 0) {
					this.returnCdecl(cpu, 0);
					return;
				}
				const hay = this.readStr(hayPtr, true);
				const needle = this.readStr(needlePtr, true);
				const idx = hay.indexOf(needle);
				this.returnCdecl(cpu, idx >= 0 ? (hayPtr + idx * 2) >>> 0 : 0);
				return;
			}

			case 'abs':
			case 'labs': {
				this.returnCdecl(cpu, Math.abs(this.readArg(cpu, 0) | 0) >>> 0);
				return;
			}

			case 'tolower': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.returnCdecl(cpu, c >= 65 && c <= 90 ? c + 32 : c);
				return;
			}

			case 'toupper': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.returnCdecl(cpu, c >= 97 && c <= 122 ? c - 32 : c);
				return;
			}

			case 'iswspace': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, c === 0x20 || (c >= 0x09 && c <= 0x0d) ? 1 : 0);
				return;
			}

			case 'iswdigit': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, c >= 0x30 && c <= 0x39 ? 1 : 0);
				return;
			}

			case 'iswprint': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, c >= 0x20 && c !== 0x7f ? 1 : 0);
				return;
			}

			case 'iswalpha': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) ? 1 : 0);
				return;
			}

			case 'iswalnum': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(
					cpu,
					(c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) ? 1 : 0,
				);
				return;
			}

			case 'iswupper': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, c >= 0x41 && c <= 0x5a ? 1 : 0);
				return;
			}

			case 'iswlower': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, c >= 0x61 && c <= 0x7a ? 1 : 0);
				return;
			}

			case 'iswxdigit': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(
					cpu,
					(c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66) ? 1 : 0,
				);
				return;
			}

			case 'iswpunct': {
				const c = this.readArg(cpu, 0) & 0xffff;
				const isAlnum = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39);
				this.returnCdecl(cpu, c > 0x20 && c < 0x7f && !isAlnum ? 1 : 0);
				return;
			}

			case 'iswcntrl': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, c < 0x20 || c === 0x7f ? 1 : 0);
				return;
			}

			case 'iswgraph': {
				const c = this.readArg(cpu, 0) & 0xffff;
				this.returnCdecl(cpu, c > 0x20 && c < 0x7f ? 1 : 0);
				return;
			}

			case 'towupper': {
				const c = this.readArg(cpu, 0) & 0xffff;
				if (c >= 0x61 && c <= 0x7a) {
					this.returnCdecl(cpu, c - 32);
				} else {
					this.returnCdecl(cpu, String.fromCharCode(c).toUpperCase().charCodeAt(0) & 0xffff);
				}
				return;
			}

			case 'towlower': {
				const c = this.readArg(cpu, 0) & 0xffff;
				if (c >= 0x41 && c <= 0x5a) {
					this.returnCdecl(cpu, c + 32);
				} else {
					this.returnCdecl(cpu, String.fromCharCode(c).toLowerCase().charCodeAt(0) & 0xffff);
				}
				return;
			}

			case 'iswctype': {
				const c = this.readArg(cpu, 0) & 0xffff;
				const desc = this.readArg(cpu, 1) & 0xffff;
				let mask = 0;
				if (c >= 0x41 && c <= 0x5a) mask |= 0x01 | 0x0100; // _UPPER | _ALPHA
				if (c >= 0x61 && c <= 0x7a) mask |= 0x02 | 0x0100; // _LOWER | _ALPHA
				if (c >= 0x30 && c <= 0x39) mask |= 0x04 | 0x80; // _DIGIT | _HEX
				if ((c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66)) mask |= 0x80; // _HEX
				if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) mask |= 0x08; // _SPACE
				if (c === 0x20 || c === 0x09) mask |= 0x40; // _BLANK
				if (c < 0x20 || c === 0x7f) mask |= 0x20; // _CONTROL
				if (c > 0x20 && c < 0x7f && (mask & (0x0100 | 0x04)) === 0) mask |= 0x10; // _PUNCT
				this.returnCdecl(cpu, (mask & desc) !== 0 ? 1 : 0);
				return;
			}

			case 'wcsncmp': {
				const p1 = this.readArg(cpu, 0);
				const p2 = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2) >>> 0;
				let diff = 0;
				for (let i = 0; i < n; i++) {
					const c1 = p1 !== 0 ? this.mem.readU16(p1 + i * 2) : 0;
					const c2 = p2 !== 0 ? this.mem.readU16(p2 + i * 2) : 0;
					if (c1 !== c2) {
						diff = c1 < c2 ? -1 : 1;
						break;
					}
					if (c1 === 0) break;
				}
				this.returnCdecl(cpu, diff >>> 0);
				return;
			}

			case 'wcscoll':
			case '_wcsicoll': {
				let a = this.readStr(this.readArg(cpu, 0), true);
				let b = this.readStr(this.readArg(cpu, 1), true);
				if (fn === '_wcsicoll') {
					a = a.toLowerCase();
					b = b.toLowerCase();
				}
				this.returnCdecl(cpu, (a < b ? -1 : a > b ? 1 : 0) >>> 0);
				return;
			}

			case 'wcscspn': {
				const s = this.readStr(this.readArg(cpu, 0), true);
				const rej = this.readStr(this.readArg(cpu, 1), true);
				let i = 0;
				while (i < s.length && !rej.includes(s[i])) i++;
				this.returnCdecl(cpu, i);
				return;
			}

			case 'wcsspn': {
				const s = this.readStr(this.readArg(cpu, 0), true);
				const acc = this.readStr(this.readArg(cpu, 1), true);
				let i = 0;
				while (i < s.length && acc.includes(s[i])) i++;
				this.returnCdecl(cpu, i);
				return;
			}

			case 'wcspbrk': {
				const sPtr = this.readArg(cpu, 0);
				const acc = this.readStr(this.readArg(cpu, 1), true);
				if (sPtr === 0) {
					this.returnCdecl(cpu, 0);
					return;
				}
				const s = this.readStr(sPtr, true);
				let found = 0;
				for (let i = 0; i < s.length; i++) {
					if (acc.includes(s[i])) {
						found = (sPtr + i * 2) >>> 0;
						break;
					}
				}
				this.returnCdecl(cpu, found);
				return;
			}

			case 'wcstok': {
				const sPtr = this.readArg(cpu, 0);
				const delimPtr = this.readArg(cpu, 1);
				const delim = this.readStr(delimPtr, true);
				let p = sPtr !== 0 ? sPtr : this.wcstokCursor;
				if (p === 0) {
					this.returnCdecl(cpu, 0);
					return;
				}
				while (true) {
					const ch = this.mem.readU16(p);
					if (ch === 0) {
						this.wcstokCursor = 0;
						this.returnCdecl(cpu, 0);
						return;
					}
					if (!delim.includes(String.fromCharCode(ch))) break;
					p = (p + 2) >>> 0;
				}
				const start = p;
				while (true) {
					const ch = this.mem.readU16(p);
					if (ch === 0) {
						this.wcstokCursor = 0;
						break;
					}
					if (delim.includes(String.fromCharCode(ch))) {
						this.mem.writeU16(p, 0);
						this.wcstokCursor = (p + 2) >>> 0;
						break;
					}
					p = (p + 2) >>> 0;
				}
				this.returnCdecl(cpu, start);
				return;
			}

			case 'wcstod': {
				const ptr = this.readArg(cpu, 0);
				const endPtr = this.readArg(cpu, 1);
				const s = ptr === 0 ? '' : this.mem.readWString(ptr);
				const m = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s);
				const val = m ? parseFloat(m[0]) : 0;
				if (endPtr !== 0) {
					this.mem.writeU32(endPtr, (ptr + (m ? m[0].length * 2 : 0)) >>> 0);
				}
				cpu.fpuPush(Number.isNaN(val) ? 0 : val);
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_wcsupr': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) {
					const s = this.mem.readWString(ptr).toUpperCase();
					this.mem.writeWString(ptr, s);
				}
				this.returnCdecl(cpu, ptr);
				return;
			}

			case '_wcslwr': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) {
					const s = this.mem.readWString(ptr).toLowerCase();
					this.mem.writeWString(ptr, s);
				}
				this.returnCdecl(cpu, ptr);
				return;
			}

			case '_wcsrev': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) {
					const s = this.mem.readWString(ptr);
					const rev = [...s].reverse().join('');
					this.mem.writeWString(ptr, rev);
				}
				this.returnCdecl(cpu, ptr);
				return;
			}

			case '_wsplitpath': {
				const pathPtr = this.readArg(cpu, 0);
				const drivePtr = this.readArg(cpu, 1);
				const dirPtr = this.readArg(cpu, 2);
				const fnamePtr = this.readArg(cpu, 3);
				const extPtr = this.readArg(cpu, 4);
				const full = pathPtr !== 0 ? this.mem.readWString(pathPtr) : '';
				let rest = full;
				let drive = '';
				if (rest.length >= 2 && rest[1] === ':') {
					drive = rest.slice(0, 2);
					rest = rest.slice(2);
				}
				const lastSlash = Math.max(rest.lastIndexOf('\\'), rest.lastIndexOf('/'));
				let dir = '';
				let file = rest;
				if (lastSlash >= 0) {
					dir = rest.slice(0, lastSlash + 1);
					file = rest.slice(lastSlash + 1);
				}
				const dot = file.lastIndexOf('.');
				let fname = file;
				let ext = '';
				if (dot >= 0) {
					fname = file.slice(0, dot);
					ext = file.slice(dot);
				}
				if (drivePtr !== 0) this.mem.writeWString(drivePtr, drive);
				if (dirPtr !== 0) this.mem.writeWString(dirPtr, dir);
				if (fnamePtr !== 0) this.mem.writeWString(fnamePtr, fname);
				if (extPtr !== 0) this.mem.writeWString(extPtr, ext);
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_fullpath':
			case '_wfullpath': {
				const isWide = fn === '_wfullpath';
				const absPtr = this.readArg(cpu, 0);
				const relPtr = this.readArg(cpu, 1);
				const maxLen = this.readArg(cpu, 2) >>> 0;
				const rel = relPtr !== 0 ? this.readStr(relPtr, isWide) : '';
				let resolved = rel;
				if (!/^[a-zA-Z]:/.test(rel) && !rel.startsWith('\\\\')) {
					const base = this.currentDir.endsWith('\\') ? this.currentDir : `${this.currentDir}\\`;
					resolved = rel.startsWith('\\') || rel.startsWith('/') ? `${base.slice(0, 2)}${rel}` : `${base}${rel}`;
				}
				resolved = resolved.replace(/\//g, '\\');
				const dst = absPtr !== 0 ? absPtr : this.mem.heapAlloc((resolved.length + 1) * (isWide ? 2 : 1), true);
				if (dst !== 0) {
					const limit = absPtr !== 0 && maxLen > 0 ? maxLen : resolved.length + 1;
					this.writeStr(dst, resolved.slice(0, Math.max(0, limit - 1)), isWide, limit);
				}
				this.returnCdecl(cpu, dst);
				return;
			}

			case '_getdcwd':
			case '_wgetdcwd': {
				const isWide = fn === '_wgetdcwd';
				const bufPtr = this.readArg(cpu, 1);
				const maxLen = this.readArg(cpu, 2) >>> 0;
				const cwd = this.currentDir || 'C:\\';
				const needed = Math.max(maxLen, cwd.length + 1);
				const dst = bufPtr !== 0 ? bufPtr : this.mem.heapAlloc(needed * (isWide ? 2 : 1), true);
				if (dst !== 0) {
					this.writeStr(dst, cwd, isWide, bufPtr !== 0 && maxLen > 0 ? maxLen : needed);
				}
				this.returnCdecl(cpu, dst);
				return;
			}

			case '_initterm':
			case '_initterm_e':
			case '__set_app_type':
			case '_set_app_type':
			case '_set_new_mode':
			case '_configure_wide_argv':
			case '_configure_narrow_argv':
			case '_initialize_wide_environment':
			case '_initialize_narrow_environment':
			case '_register_onexit_function':
			case '_execute_onexit_table':
			case '_crt_atexit':
			case '_crt_at_quick_exit':
			case '_register_thread_local_exe_atexit_callback':
			case '_configthreadlocale':
			case '_set_fmode':
			case '_controlfp':
			case '_controlfp_s':
			case '_cexit':
			case '_c_exit':
			case '_XcptFilter': {
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_initialize_onexit_table': {
				const tablePtr = this.readArg(cpu, 0);
				if (tablePtr !== 0) {
					this.mem.writeU32(tablePtr, 0);
					this.mem.writeU32(tablePtr + 4, 0);
					this.mem.writeU32(tablePtr + 8, 0);
				}
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_CxxThrowException': {
				this.handleCxxThrowException(cpu);
				return;
			}

			case '_get_fmode': {
				const pMode = this.readArg(cpu, 0);
				if (pMode !== 0) this.mem.writeU32(pMode, 0);
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_set_errno': {
				const val = this.readArg(cpu, 0);
				if (this.errnoAddr === 0) this.errnoAddr = this.mem.heapAlloc(4, true);
				this.mem.writeU32(this.errnoAddr, val);
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_get_errno': {
				const pVal = this.readArg(cpu, 0);
				const val = this.errnoAddr !== 0 ? this.mem.readU32(this.errnoAddr) : 0;
				if (pVal !== 0) this.mem.writeU32(pVal, val);
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_get_wide_winmain_command_line': {
				const raw = this.commandLineStr.trim();
				let args = '';
				if (raw.startsWith('"')) {
					const endQ = raw.indexOf('"', 1);
					args = endQ >= 0 ? raw.slice(endQ + 1).trimStart() : '';
				} else {
					const sp = raw.indexOf(' ');
					args = sp >= 0 ? raw.slice(sp + 1).trimStart() : '';
				}
				const ptr = this.mem.allocStaticStringW(args);
				this.returnCdecl(cpu, ptr);
				return;
			}

			case '_get_narrow_winmain_command_line': {
				const raw = this.commandLineStr.trim();
				let args = '';
				if (raw.startsWith('"')) {
					const endQ = raw.indexOf('"', 1);
					args = endQ >= 0 ? raw.slice(endQ + 1).trimStart() : '';
				} else {
					const sp = raw.indexOf(' ');
					args = sp >= 0 ? raw.slice(sp + 1).trimStart() : '';
				}
				const ptr = this.mem.allocStaticStringA(args);
				this.returnCdecl(cpu, ptr);
				return;
			}

			case '__p__fmode': {
				if (this.fmodeAddr === 0) this.fmodeAddr = this.mem.heapAlloc(4, true);
				this.returnCdecl(cpu, this.fmodeAddr);
				return;
			}

			case '__p__commode': {
				if (this.commodeAddr === 0) this.commodeAddr = this.mem.heapAlloc(4, true);
				this.returnCdecl(cpu, this.commodeAddr);
				return;
			}

			case '__GetMainArgs':
			case '__getmainargs':
			case '__wgetmainargs': {
				const pArgc = this.readArg(cpu, 0);
				const pArgv = this.readArg(cpu, 1);
				const pEnv = this.readArg(cpu, 2);
				const isWide = fn === '__wgetmainargs';
				const arg0 = isWide ? this.mem.allocStaticStringW(this.mainModulePath) : this.mem.allocStaticStringA(this.mainModulePath);
				const argv = this.mem.heapAlloc(8, true);
				this.mem.writeU32(argv, arg0);
				const envp = this.mem.heapAlloc(4, true);
				if (pArgc !== 0) this.mem.writeU32(pArgc, 1);
				if (pArgv !== 0) this.mem.writeU32(pArgv, argv);
				if (pEnv !== 0) this.mem.writeU32(pEnv, envp);
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_get_osfhandle': {
				const fd = this.readArg(cpu, 0) | 0;
				const h = this.osfFdTable.get(fd);
				this.returnCdecl(cpu, h !== undefined ? (h >>> 0) : INVALID_HANDLE_U32);
				return;
			}

			case '_open_osfhandle': {
				const h = this.readArg(cpu, 0) >>> 0;
				const fd = this.nextOsfFd++;
				this.osfFdTable.set(fd, h);
				this.returnCdecl(cpu, fd >>> 0);
				return;
			}

			case '_dup':
			case 'dup': {
				const fd = this.readArg(cpu, 0) | 0;
				const h = this.osfFdTable.get(fd);
				const streams = this.getMsvcrtStreamsByFd();
				const stream = streams?.get(fd);
				if (h === undefined && !stream) {
					this.returnCdecl(cpu, 0xffff_ffff);
					return;
				}
				let newFd = this.nextOsfFd++;
				while (this.osfFdTable.has(newFd) || streams?.has(newFd)) {
					newFd = this.nextOsfFd++;
				}
				if (h !== undefined) this.osfFdTable.set(newFd, h);
				if (stream && streams) streams.set(newFd, stream);
				this.returnCdecl(cpu, newFd >>> 0);
				return;
			}

			case '_dup2':
			case 'dup2': {
				const fd1 = this.readArg(cpu, 0) | 0;
				const fd2 = this.readArg(cpu, 1) | 0;
				const h = this.osfFdTable.get(fd1);
				const streams = this.getMsvcrtStreamsByFd();
				const stream = streams?.get(fd1);
				if (h === undefined && !stream) {
					this.returnCdecl(cpu, 0xffff_ffff);
					return;
				}
				if (h !== undefined) this.osfFdTable.set(fd2, h);
				if (stream && streams) streams.set(fd2, stream);
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_close': {
				const fd = this.readArg(cpu, 0) | 0;
				if (this.osfFdTable.has(fd)) {
					this.osfFdTable.delete(fd);
					this.returnCdecl(cpu, 0);
					return;
				}
				this.returnCdecl(cpu, 0xffff_ffff);
				return;
			}

			case '_tell':
			case 'tell': {
				const fd = this.readArg(cpu, 0) | 0;
				const h = this.osfFdTable.get(fd);
				const rec = h !== undefined ? this.fileHandles.get(h) : undefined;
				if (rec) {
					this.returnCdecl(cpu, rec.position >>> 0);
					return;
				}
				const stream = this.getMsvcrtStreamsByFd()?.get(fd);
				this.returnCdecl(cpu, stream ? (stream.pos >>> 0) : 0xffff_ffff);
				return;
			}

			case '_getch':
			case '_getche': {
				const ch = this.conhost.readChars(1);
				if (ch === null) {
					this.waitingForConsoleInput = true;
					return;
				}
				if (fn === '_getche') {
					this.writeStdout(ch);
				}
				this.returnCdecl(cpu, ch.charCodeAt(0) & 0xff);
				return;
			}

			case '_getpid':
			case 'getpid': {
				this.returnCdecl(cpu, this.pid >>> 0);
				return;
			}

			case '_setmbcp': {
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_getmbcp': {
				this.returnCdecl(cpu, 1252);
				return;
			}

			case '_stat':
			case '_stat32':
			case '_stati64':
			case '_stat32i64':
			case '_stat64':
			case '_stat64i32':
			case '_wstat':
			case '_wstat32':
			case '_wstati64':
			case '_wstat32i64':
			case '_wstat64':
			case '_wstat64i32': {
				const pathPtr = this.readArg(cpu, 0) >>> 0;
				const bufPtr = this.readArg(cpu, 1) >>> 0;
				if (pathPtr === 0 || bufPtr === 0) {
					this.returnCdecl(cpu, 0xffff_ffff);
					return;
				}
				const isWide = fn.startsWith('_w');
				const winPath = this.readStr(pathPtr, isWide);
				const posix = this.kernel.objectManager.windowsToPosix(winPath);
				try {
					if (!(await this.kernel.fs.exists(posix))) {
						this.returnCdecl(cpu, 0xffff_ffff);
						return;
					}
					const st = await this.kernel.fs.stat(posix);
					const is64Time = fn.includes('stat64');
					const is64Size = fn.endsWith('i64') || fn.endsWith('stat64');
					const structSize = is64Time ? 48 : is64Size ? 48 : 36;
					for (let i = 0; i < structSize; i += 4) {
						this.mem.writeU32((bufPtr + i) >>> 0, 0);
					}
					const mode = st.isDirectory ? 0x41ff : 0x81b6;
					this.mem.writeU16((bufPtr + 6) >>> 0, mode); // st_mode
					this.mem.writeU16((bufPtr + 8) >>> 0, 1); // st_nlink
					const sec = Math.floor((st.mtimeMs || Date.now()) / 1000) >>> 0;
					if (is64Time && is64Size) {
						// struct __stat64: st_size(u64) at +16, atime(u64) at +24, mtime(u64) at +32, ctime(u64) at +40
						this.mem.writeU64((bufPtr + 16) >>> 0, BigInt(st.size >>> 0));
						this.mem.writeU64((bufPtr + 24) >>> 0, BigInt(sec));
						this.mem.writeU64((bufPtr + 32) >>> 0, BigInt(sec));
						this.mem.writeU64((bufPtr + 40) >>> 0, BigInt(sec));
					} else if (is64Size) {
						// struct _stati64 / _stat32i64: st_size(u64) at +24, atime(u32) at +32, mtime(u32) at +36, ctime(u32) at +40
						this.mem.writeU64((bufPtr + 24) >>> 0, BigInt(st.size >>> 0));
						this.mem.writeU32((bufPtr + 32) >>> 0, sec);
						this.mem.writeU32((bufPtr + 36) >>> 0, sec);
						this.mem.writeU32((bufPtr + 40) >>> 0, sec);
					} else if (is64Time) {
						// struct _stat64i32: st_size(u32) at +20, atime(u64) at +24, mtime(u64) at +32, ctime(u64) at +40
						this.mem.writeU32((bufPtr + 20) >>> 0, st.size >>> 0);
						this.mem.writeU64((bufPtr + 24) >>> 0, BigInt(sec));
						this.mem.writeU64((bufPtr + 32) >>> 0, BigInt(sec));
						this.mem.writeU64((bufPtr + 40) >>> 0, BigInt(sec));
					} else {
						// struct _stat / _stat32: st_size(u32) at +20, atime(u32) at +24, mtime(u32) at +28, ctime(u32) at +32
						this.mem.writeU32((bufPtr + 20) >>> 0, st.size >>> 0);
						this.mem.writeU32((bufPtr + 24) >>> 0, sec);
						this.mem.writeU32((bufPtr + 28) >>> 0, sec);
						this.mem.writeU32((bufPtr + 32) >>> 0, sec);
					}
					this.returnCdecl(cpu, 0);
					return;
				} catch {
					this.returnCdecl(cpu, 0xffff_ffff);
					return;
				}
			}

			case 'fstat':
			case '_fstat':
			case '_fstat32':
			case '_fstati64':
			case '_fstat32i64':
			case '_fstat64':
			case '_fstat64i32': {
				const fd = this.readArg(cpu, 0) | 0;
				const bufPtr = this.readArg(cpu, 1) >>> 0;
				if (bufPtr === 0) {
					this.returnCdecl(cpu, 0xffff_ffff);
					return;
				}
				let size = 0;
				let mode = 0x81b6; // S_IFREG | 0666
				let sec = Math.floor(Date.now() / 1000) >>> 0;
				if (fd >= 0 && fd <= 2) {
					mode = 0x21b6; // S_IFCHR | 0666
				} else {
					const h = this.osfFdTable.get(fd);
					const rec = h !== undefined ? this.fileHandles.get(h) : undefined;
					const stream = this.getMsvcrtStreamsByFd()?.get(fd);
					if (rec) {
						try {
							const st = await this.kernel.fs.stat(rec.posixPath);
							size = st.size >>> 0;
							if (st.isDirectory) mode = 0x41ff;
							if (st.mtimeMs) sec = Math.floor(st.mtimeMs / 1000) >>> 0;
						} catch {
							size = 0;
						}
					} else if (stream) {
						size = stream.size >>> 0;
						if (stream.kind !== 'file') {
							mode = 0x21b6; // S_IFCHR | 0666
						} else if (stream.posixPath) {
							try {
								const st = await this.kernel.fs.stat(stream.posixPath);
								if (st.isDirectory) mode = 0x41ff;
								if (st.mtimeMs) sec = Math.floor(st.mtimeMs / 1000) >>> 0;
								if (!stream.dirty) size = st.size >>> 0;
							} catch {
								// Keep in-memory stream.size
							}
						}
					} else if (h !== undefined) {
						// Valid Win32 handle (e.g. pipe) registered via _open_osfhandle
						mode = 0x11b6; // S_IFIFO | 0666
					} else {
						this.returnCdecl(cpu, 0xffff_ffff);
						return;
					}
				}
				const is64Time = fn.includes('stat64');
				const is64Size = fn.endsWith('i64') || fn.endsWith('stat64');
				const structSize = is64Time ? 48 : is64Size ? 48 : 36;
				for (let i = 0; i < structSize; i += 4) {
					this.mem.writeU32((bufPtr + i) >>> 0, 0);
				}
				this.mem.writeU16((bufPtr + 6) >>> 0, mode);
				this.mem.writeU16((bufPtr + 8) >>> 0, 1);
				if (is64Time && is64Size) {
					this.mem.writeU64((bufPtr + 16) >>> 0, BigInt(size));
					this.mem.writeU64((bufPtr + 24) >>> 0, BigInt(sec));
					this.mem.writeU64((bufPtr + 32) >>> 0, BigInt(sec));
					this.mem.writeU64((bufPtr + 40) >>> 0, BigInt(sec));
				} else if (is64Size) {
					this.mem.writeU64((bufPtr + 24) >>> 0, BigInt(size));
					this.mem.writeU32((bufPtr + 32) >>> 0, sec);
					this.mem.writeU32((bufPtr + 36) >>> 0, sec);
					this.mem.writeU32((bufPtr + 40) >>> 0, sec);
				} else if (is64Time) {
					this.mem.writeU32((bufPtr + 20) >>> 0, size);
					this.mem.writeU64((bufPtr + 24) >>> 0, BigInt(sec));
					this.mem.writeU64((bufPtr + 32) >>> 0, BigInt(sec));
					this.mem.writeU64((bufPtr + 40) >>> 0, BigInt(sec));
				} else {
					this.mem.writeU32((bufPtr + 20) >>> 0, size);
					this.mem.writeU32((bufPtr + 24) >>> 0, sec);
					this.mem.writeU32((bufPtr + 28) >>> 0, sec);
					this.mem.writeU32((bufPtr + 32) >>> 0, sec);
				}
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_kbhit': {
				this.returnCdecl(cpu, this.conhost.hasReadyInput() || this.conhost.inputEvents.length > 0 ? 1 : 0);
				return;
			}

			case '_ultoa': {
				const val = this.readArg(cpu, 0) >>> 0;
				const buf = this.readArg(cpu, 1);
				const radix = Math.max(2, Math.min(36, this.readArg(cpu, 2) | 0));
				if (buf !== 0) {
					this.mem.writeCString(buf, val.toString(radix));
				}
				this.returnCdecl(cpu, buf);
				return;
			}

			case '_wtol': {
				const ptr = this.readArg(cpu, 0);
				const str = ptr !== 0 ? this.mem.readWString(ptr).trim() : '';
				const parsed = Number.parseInt(str, 10);
				this.returnCdecl(cpu, Number.isFinite(parsed) ? (parsed | 0) >>> 0 : 0);
				return;
			}

			case '_setjmp':
			case '_setjmp3': {
				const jmpBuf = this.readArg(cpu, 0);
				const isX64 = this.isX64Cpu(cpu);
				const retAddr = this.readPtr(cpu, cpu.esp);
				if (jmpBuf !== 0) {
					if (isX64) {
						this.mem.writeU64(jmpBuf + 0, BigInt(cpu.ebp >>> 0));
						this.mem.writeU64(jmpBuf + 8, BigInt(cpu.ebx >>> 0));
						this.mem.writeU64(jmpBuf + 16, BigInt(((cpu.esp + 8) >>> 0)));
						this.mem.writeU64(jmpBuf + 24, BigInt(cpu.esi >>> 0));
						this.mem.writeU64(jmpBuf + 32, BigInt(cpu.edi >>> 0));
						this.mem.writeU64(jmpBuf + 40, BigInt(retAddr >>> 0));
					} else {
						this.mem.writeU32(jmpBuf + 0, cpu.ebp >>> 0); // EBP
						this.mem.writeU32(jmpBuf + 4, cpu.ebx >>> 0); // EBX
						this.mem.writeU32(jmpBuf + 8, cpu.edi >>> 0); // EDI
						this.mem.writeU32(jmpBuf + 12, cpu.esi >>> 0); // ESI
						this.mem.writeU32(jmpBuf + 16, (cpu.esp + 4) >>> 0); // caller ESP
						this.mem.writeU32(jmpBuf + 20, retAddr >>> 0); // return EIP
					}
				}
				this.returnCdecl(cpu, 0);
				return;
			}

			case 'longjmp': {
				const jmpBuf = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1) | 0;
				const isX64 = this.isX64Cpu(cpu);
				if (jmpBuf !== 0) {
					if (isX64) {
						cpu.ebp = Number(this.mem.readU64(jmpBuf + 0) & 0xffff_ffffn) >>> 0;
						cpu.ebx = Number(this.mem.readU64(jmpBuf + 8) & 0xffff_ffffn) >>> 0;
						cpu.esp = Number(this.mem.readU64(jmpBuf + 16) & 0xffff_ffffn) >>> 0;
						cpu.esi = Number(this.mem.readU64(jmpBuf + 24) & 0xffff_ffffn) >>> 0;
						cpu.edi = Number(this.mem.readU64(jmpBuf + 32) & 0xffff_ffffn) >>> 0;
						cpu.eip = Number(this.mem.readU64(jmpBuf + 40) & 0xffff_ffffn) >>> 0;
						cpu.eax = (val === 0 ? 1 : val) >>> 0;
						return;
					}
					cpu.ebp = this.mem.readU32(jmpBuf + 0); // EBP
					cpu.ebx = this.mem.readU32(jmpBuf + 4); // EBX
					cpu.edi = this.mem.readU32(jmpBuf + 8); // EDI
					cpu.esi = this.mem.readU32(jmpBuf + 12); // ESI
					cpu.esp = this.mem.readU32(jmpBuf + 16); // ESP
					cpu.eip = this.mem.readU32(jmpBuf + 20); // EIP
					cpu.eax = (val === 0 ? 1 : val) >>> 0;
					return;
				}
				this.returnCdecl(cpu, 1);
				return;
			}

			case '_ismbblead': {
				this.returnCdecl(cpu, 0);
				return;
			}

			case '_seh_longjmp_unwind': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'exit':
			case '_exit':
			case '_amsg_exit': {
				const code = this.readArg(cpu, 0) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				return;
			}

			default:
				if (this.modernDlls.dispatch(cpu, 'vcruntime140.dll', fn)) return;
				if (this.tryCatalogFallback(cpu, 'msvcrt.dll', fn)) return;
				return this.unresolvedImport(cpu, 'msvcrt.dll', fn, true);
		}
	}

	/**
	 * Minimal MSVC x86-32 C++ exception unwinding for _CxxThrowException(pObj, pThrowInfo)
	 * and RaiseException(0xe06d7363, ...).
	 * Walks the TEB fs:[0] SEH registration chain, locates a __CxxFrameHandler3 FuncInfo
	 * whose TryBlockMap covers the frame's current state, copies/binds the caught object,
	 * and transfers execution to the matching catch funclet with a synthetic return thunk.
	 * Returns true if a matching catch block was entered.
	 */
	private tryUnwindCxxException(cpu: X86Cpu, pObjIn: number, pThrowInfoIn: number): boolean {
		let pObj = pObjIn >>> 0;
		let pThrowInfo = pThrowInfoIn >>> 0;
		if (pObj !== 0 && pThrowInfo !== 0) {
			this.lastCxxExceptionObj = pObj;
			this.lastCxxThrowInfo = pThrowInfo;
		} else {
			// C++ rethrow: `throw;` passes (NULL, NULL) to _CxxThrowException
			pObj = this.lastCxxExceptionObj;
			pThrowInfo = this.lastCxxThrowInfo;
		}
		const limit = this.mem.byteLength;
		const inBounds = (addr: number, size = 4): boolean => addr >= 0x1000 && addr + size <= limit;

		// Collect catchable type descriptors from pThrowInfo -> pCatchableTypeArray
		const catchableTypes: Array<{ pType: number; typeName: string; size: number }> = [];
		if (inBounds(pThrowInfo, 16)) {
			const pCta = this.mem.readU32((pThrowInfo + 12) >>> 0);
			if (inBounds(pCta, 8)) {
				const count = Math.min(this.mem.readU32(pCta), 32);
				for (let i = 0; i < count; i++) {
					const pCt = this.mem.readU32((pCta + 4 + i * 4) >>> 0);
					if (!inBounds(pCt, 28)) continue;
					const pType = this.mem.readU32((pCt + 4) >>> 0);
					const size = this.mem.readU32((pCt + 20) >>> 0);
					const typeName = inBounds(pType, 16) ? this.mem.readCString((pType + 8) >>> 0, 256) : '';
					catchableTypes.push({ pType, typeName, size });
				}
			}
		}

		let node = this.mem.readU32(cpu.fsBase >>> 0);
		for (let depth = 0; depth < 64 && node !== 0 && node !== 0xffff_ffff && inBounds(node, 16); depth++) {
			const next = this.mem.readU32(node);
			const handler = this.mem.readU32((node + 4) >>> 0);
			const state = this.mem.readU32((node + 8) >>> 0) | 0;

			// Scan __ehhandler stub for: B8 <u32 pFuncInfo> followed by E9 (jmp rel32) or FF 25 (jmp [iat])
			let pFuncInfo = 0;
			if (inBounds(handler, 56)) {
				for (let off = 0; off < 48; off++) {
					if (this.mem.readU8((handler + off) >>> 0) === 0xb8) {
						const after = this.mem.readU8((handler + off + 5) >>> 0);
						if (after === 0xe9 || (after === 0xff && this.mem.readU8((handler + off + 6) >>> 0) === 0x25)) {
							const cand = this.mem.readU32((handler + off + 1) >>> 0);
							if (inBounds(cand, 24) && ((this.mem.readU32(cand) & 0xffff_ffe0) === 0x1993_0520)) {
								pFuncInfo = cand;
								break;
							}
						}
					}
				}
			}

			if (pFuncInfo !== 0) {
				const nTryBlocks = Math.min(this.mem.readU32((pFuncInfo + 12) >>> 0), 64);
				const pTryBlockMap = this.mem.readU32((pFuncInfo + 16) >>> 0);
				if (nTryBlocks > 0 && inBounds(pTryBlockMap, nTryBlocks * 20)) {
					for (let t = 0; t < nTryBlocks; t++) {
						const tb = (pTryBlockMap + t * 20) >>> 0;
						const tryLow = this.mem.readU32(tb) | 0;
						const tryHigh = this.mem.readU32((tb + 4) >>> 0) | 0;
						const catchHigh = this.mem.readU32((tb + 8) >>> 0) | 0;
						const nCatches = Math.min(this.mem.readU32((tb + 12) >>> 0), 32);
						const pHandlers = this.mem.readU32((tb + 16) >>> 0);
						if (state < tryLow || state > tryHigh || nCatches === 0 || !inBounds(pHandlers, nCatches * 16)) {
							continue;
						}
						for (let c = 0; c < nCatches; c++) {
							const h = (pHandlers + c * 16) >>> 0;
							const adjectives = this.mem.readU32(h);
							const hType = this.mem.readU32((h + 4) >>> 0);
							const dispCatchObj = this.mem.readU32((h + 8) >>> 0) | 0;
							const addrHandler = this.mem.readU32((h + 12) >>> 0);
							if (!inBounds(addrHandler, 4)) continue;

							let matchedSize = 4;
							let matched = hType === 0; // catch (...)
							if (!matched && inBounds(hType, 16)) {
								const hName = this.mem.readCString((hType + 8) >>> 0, 256);
								for (const ct of catchableTypes) {
									if (ct.pType === hType || (hName.length > 0 && ct.typeName === hName)) {
										matched = true;
										matchedSize = ct.size || 4;
										break;
									}
								}
							}
							if (!matched) continue;

							const frameEbp = (node + 12) >>> 0;
							const savedEsp = inBounds((node - 4) >>> 0, 4) ? this.mem.readU32((node - 4) >>> 0) : node;
							if (dispCatchObj !== 0 && pObj !== 0) {
								const catchSlot = (frameEbp + dispCatchObj) >>> 0;
								if ((adjectives & 8) !== 0) {
									if (inBounds(catchSlot, 4)) this.mem.writeU32(catchSlot, pObj);
								} else if (inBounds(catchSlot, matchedSize) && inBounds(pObj, matchedSize)) {
									for (let b = 0; b < matchedSize; b++) {
										this.mem.writeU8((catchSlot + b) >>> 0, this.mem.readU8((pObj + b) >>> 0));
									}
								}
							}

							if (this.cxxCatchReturnThunk === 0) {
								this.cxxCatchReturnThunk = this.imports.register('__vibeos_cxx_eh__.dll', '__CxxCatchReturn').thunkAddr;
							}
							this.mem.writeU32(cpu.fsBase >>> 0, node);
							this.mem.writeU32((node + 8) >>> 0, catchHigh >>> 0);
							this.cxxCatchStack.push({ frameEbp, savedEsp, node, nextState: tryLow - 1 });
							cpu.ebp = frameEbp;
							cpu.esp = (savedEsp - 4) >>> 0;
							this.mem.writeU32(cpu.esp, this.cxxCatchReturnThunk);
							cpu.eip = addrHandler;
							return true;
						}
					}
				}
			}

			if (next <= node) break;
			node = next;
		}
		return false;
	}

	private handleCxxThrowException(cpu: X86Cpu): void {
		const pObj = this.readArg(cpu, 0) >>> 0;
		const pThrowInfo = this.readArg(cpu, 1) >>> 0;
		if (this.tryUnwindCxxException(cpu, pObj, pThrowInfo)) return;
		// No matching catch block found: unwind gracefully via stdcall return
		this.returnStdcall(cpu, 0, 2);
	}

	/**
	 * Win32 SEH dispatcher for kernel32!RaiseException(code, flags, nArgs, lpArgs).
	 * Handles MSVC C++ exceptions (0xe06d7363) directly through tryUnwindCxxException,
	 * then builds EXCEPTION_RECORD + CONTEXT on the guest stack and walks the FS:[0]
	 * SEH registration chain.
	 */
	private async handleRaiseException(cpu: X86Cpu): Promise<void> {
		const code = this.readArg(cpu, 0) >>> 0;
		const flags = this.readArg(cpu, 1) >>> 0;
		const nArgs = Math.min(this.readArg(cpu, 2) >>> 0, 15);
		const lpArgs = this.readArg(cpu, 3) >>> 0;
		const limit = this.mem.byteLength;
		const inBounds = (addr: number, size = 4): boolean => addr >= 0x1000 && addr + size <= limit;

		// MSVC C++ exception (0xe06d7363 = 'msc' | 0xe0000000): args = [magic, pObj, pThrowInfo]
		if (code === 0xe06d_7363) {
			let pObj = 0;
			let pThrowInfo = 0;
			if (nArgs >= 3 && lpArgs !== 0 && inBounds(lpArgs, 12)) {
				pObj = this.mem.readU32((lpArgs + 4) >>> 0);
				pThrowInfo = this.mem.readU32((lpArgs + 8) >>> 0);
			}
			if (this.tryUnwindCxxException(cpu, pObj, pThrowInfo)) return;
		}

		const origEsp = cpu.esp >>> 0;
		const retAddr = inBounds(origEsp, 4) ? this.mem.readU32(origEsp) : 0;
		const callerEsp = (origEsp + 20) >>> 0; // stdcall: retAddr + 4 args

		// Allocate scratch space below current ESP for EXCEPTION_RECORD (80B),
		// CONTEXT (716B), DispatcherContext (16B), and EXCEPTION_POINTERS (8B).
		const scratchTop = origEsp > 0x2000 ? ((origEsp - 0x400) & ~0xf) >>> 0 : 0;
		if (scratchTop === 0 || !inBounds(scratchTop, 0x380)) {
			this.returnStdcall(cpu, 0, 4);
			return;
		}

		const pExceptRec = scratchTop;
		const pContext = (pExceptRec + 80) >>> 0;
		const pDispCtx = (pContext + 716) >>> 0;
		const pExceptPtrs = (pDispCtx + 16) >>> 0;

		// Zero scratch structures
		for (let i = 0; i < 0x340; i += 4) {
			this.mem.writeU32((scratchTop + i) >>> 0, 0);
		}

		// Populate EXCEPTION_RECORD
		this.mem.writeU32(pExceptRec, code);
		this.mem.writeU32((pExceptRec + 4) >>> 0, flags);
		this.mem.writeU32((pExceptRec + 8) >>> 0, 0);
		this.mem.writeU32((pExceptRec + 12) >>> 0, retAddr);
		this.mem.writeU32((pExceptRec + 16) >>> 0, nArgs);
		if (lpArgs !== 0 && nArgs > 0 && inBounds(lpArgs, nArgs * 4)) {
			for (let i = 0; i < nArgs; i++) {
				this.mem.writeU32((pExceptRec + 20 + i * 4) >>> 0, this.mem.readU32((lpArgs + i * 4) >>> 0));
			}
		}

		// Populate x86 CONTEXT (CONTEXT_FULL = 0x1003f)
		this.mem.writeU32(pContext, 0x0001_003f);
		this.mem.writeU32((pContext + 0x8c) >>> 0, 0x23); // SegGs
		this.mem.writeU32((pContext + 0x90) >>> 0, 0x3b); // SegFs
		this.mem.writeU32((pContext + 0x94) >>> 0, 0x23); // SegEs
		this.mem.writeU32((pContext + 0x98) >>> 0, 0x23); // SegDs
		this.mem.writeU32((pContext + 0x9c) >>> 0, cpu.edi >>> 0);
		this.mem.writeU32((pContext + 0xa0) >>> 0, cpu.esi >>> 0);
		this.mem.writeU32((pContext + 0xa4) >>> 0, cpu.ebx >>> 0);
		this.mem.writeU32((pContext + 0xa8) >>> 0, cpu.edx >>> 0);
		this.mem.writeU32((pContext + 0xac) >>> 0, cpu.ecx >>> 0);
		this.mem.writeU32((pContext + 0xb0) >>> 0, cpu.eax >>> 0);
		this.mem.writeU32((pContext + 0xb4) >>> 0, cpu.ebp >>> 0);
		this.mem.writeU32((pContext + 0xb8) >>> 0, retAddr >>> 0);
		this.mem.writeU32((pContext + 0xbc) >>> 0, 0x1b); // SegCs
		this.mem.writeU32((pContext + 0xc0) >>> 0, cpu.eflags >>> 0);
		this.mem.writeU32((pContext + 0xc4) >>> 0, callerEsp);
		this.mem.writeU32((pContext + 0xc8) >>> 0, 0x23); // SegSs

		this.mem.writeU32(pExceptPtrs, pExceptRec);
		this.mem.writeU32((pExceptPtrs + 4) >>> 0, pContext);

		const restoreContext = (): void => {
			cpu.edi = this.mem.readU32((pContext + 0x9c) >>> 0);
			cpu.esi = this.mem.readU32((pContext + 0xa0) >>> 0);
			cpu.ebx = this.mem.readU32((pContext + 0xa4) >>> 0);
			cpu.edx = this.mem.readU32((pContext + 0xa8) >>> 0);
			cpu.ecx = this.mem.readU32((pContext + 0xac) >>> 0);
			cpu.eax = this.mem.readU32((pContext + 0xb0) >>> 0);
			cpu.ebp = this.mem.readU32((pContext + 0xb4) >>> 0);
			cpu.eip = this.mem.readU32((pContext + 0xb8) >>> 0);
			cpu.eflags = this.mem.readU32((pContext + 0xc0) >>> 0) | 0;
			cpu.esp = this.mem.readU32((pContext + 0xc4) >>> 0);
		};

		// Walk FS:[0] EXCEPTION_REGISTRATION_RECORD chain
		let node = this.mem.readU32(cpu.fsBase >>> 0);
		for (let depth = 0; depth < 64 && node !== 0 && node !== 0xffff_ffff && inBounds(node, 8); depth++) {
			const next = this.mem.readU32(node);
			const handler = this.mem.readU32((node + 4) >>> 0);
			if (handler !== 0 && inBounds(handler, 4)) {
				// Skip MSVC __ehhandler stubs for 0xe06d7363 since tryUnwindCxxException already checked them
				let isCxxEhStub = false;
				if (code === 0xe06d_7363 && inBounds(handler, 56)) {
					for (let off = 0; off < 48; off++) {
						if (this.mem.readU8((handler + off) >>> 0) === 0xb8) {
							const after = this.mem.readU8((handler + off + 5) >>> 0);
							if (after === 0xe9 || (after === 0xff && this.mem.readU8((handler + off + 6) >>> 0) === 0x25)) {
								const cand = this.mem.readU32((handler + off + 1) >>> 0);
								if (inBounds(cand, 24) && ((this.mem.readU32(cand) & 0xffff_ffe0) === 0x1993_0520)) {
									isCxxEhStub = true;
									break;
								}
							}
						}
					}
				}
				if (!isCxxEhStub) {
					cpu.esp = scratchTop;
					try {
						const disp = await cpu.callGuestCdeclAsync(
							handler,
							[pExceptRec, node, pContext, pDispCtx],
							(t) => this.dispatch(cpu, t),
							200_000,
						);
						if ((disp >>> 0) === 0) {
							// ExceptionContinueExecution
							restoreContext();
							return;
						}
						if ((disp >>> 0) !== 1) {
							// Stop walking on non-ExceptionContinueSearch disposition
							break;
						}
					} catch {
						break;
					}
				}
			}
			if (next <= node) break;
			node = next;
		}

		// Fall back to registered UnhandledExceptionFilter if present
		if (this.unhandledExceptionFilter !== 0 && inBounds(this.unhandledExceptionFilter, 4)) {
			cpu.esp = scratchTop;
			try {
				const res = await cpu.callGuestStdcallAsync(
					this.unhandledExceptionFilter,
					[pExceptPtrs],
					(t) => this.dispatch(cpu, t),
					200_000,
				);
				if ((res | 0) === -1) {
					// EXCEPTION_CONTINUE_EXECUTION
					restoreContext();
					return;
				}
			} catch {
				// ignore filter faults
			}
		}

		// Unhandled exception: return gracefully to caller instead of crashing the VM
		cpu.esp = origEsp;
		this.returnStdcall(cpu, 0, 4);
	}

	/**
	 * Minimal x86 SEH RtlUnwind(TargetFrame, TargetIp, ExceptionRecord, ReturnValue).
	 * Unlinks FS:[0] registration records up to TargetFrame and transfers to TargetIp if non-zero.
	 */
	private async handleRtlUnwind(cpu: X86Cpu): Promise<void> {
		const targetFrame = this.readArg(cpu, 0) >>> 0;
		const targetIp = this.readArg(cpu, 1) >>> 0;
		const pExceptRec = this.readArg(cpu, 2) >>> 0;
		const returnValue = this.readArg(cpu, 3) >>> 0;
		const limit = this.mem.byteLength;
		const inBounds = (addr: number, size = 4): boolean => addr >= 0x1000 && addr + size <= limit;

		if (pExceptRec !== 0 && inBounds(pExceptRec, 8)) {
			const curFlags = this.mem.readU32((pExceptRec + 4) >>> 0);
			this.mem.writeU32((pExceptRec + 4) >>> 0, (curFlags | 0x02) >>> 0); // EXCEPTION_UNWINDING
		}

		let node = this.mem.readU32(cpu.fsBase >>> 0);
		for (let depth = 0; depth < 64 && node !== 0 && node !== 0xffff_ffff && node !== targetFrame && inBounds(node, 8); depth++) {
			const next = this.mem.readU32(node);
			this.mem.writeU32(cpu.fsBase >>> 0, next);
			if (next <= node) break;
			node = next;
		}

		if (targetIp !== 0 && inBounds(targetIp, 1)) {
			cpu.eax = returnValue;
			cpu.esp = (cpu.esp + 20) >>> 0;
			cpu.eip = targetIp;
			return;
		}
		this.returnStdcall(cpu, returnValue, 4);
	}

	// =========================================================================
	// advapi32.dll (wired directly to NtKernel / NtRegistry)
	// =========================================================================
	private resolveHkeyPrefix(hKey: number): string | null {
		const u = hKey >>> 0;
		if (u === HKEY_CLASSES_ROOT) return 'HKCR';
		if (u === HKEY_CURRENT_USER) return 'HKCU';
		if (u === HKEY_LOCAL_MACHINE) return 'HKLM';
		if (u === HKEY_USERS) return 'HKU';
		if (u === HKEY_CURRENT_CONFIG) return 'HKLM\\System\\CurrentControlSet\\Hardware Profiles\\Current';
		const opened = this.regHandles.get(u);
		return opened ? opened.keyPath : null;
	}

	// advapi32 never closes a predefined root (HKEY_CLASSES_ROOT to HKEY_DYN_DATA, plus the two
	// HKEY_PERFORMANCE_TEXT keys): RegCloseKey on one returns ERROR_SUCCESS, and RegOpenKey with an
	// empty subkey hands the root straight back. wxWidgets (Audacity 1.0) opens HKCR that way, closes
	// it, and shows "Can't close registry key 'HKCR'" when the close fails.
	private isPredefinedHkey(hKey: number): boolean {
		const u = hKey >>> 0;
		return (u >= HKEY_CLASSES_ROOT && u <= HKEY_DYN_DATA) || u === 0x8000_0050 || u === 0x8000_0060;
	}

	private encodeRegValue(val: RegValue, isWide: boolean): Uint8Array {
		if (val.type === RegValueType.REG_SZ || val.type === RegValueType.REG_EXPAND_SZ) {
			const str = typeof val.data === 'string' ? val.data : '';
			if (isWide) {
				const buf = new Uint8Array((str.length + 1) * 2);
				const dv = new DataView(buf.buffer);
				for (let i = 0; i < str.length; i++) dv.setUint16(i * 2, str.charCodeAt(i), true);
				return buf;
			}
			const buf = new Uint8Array(str.length + 1);
			for (let i = 0; i < str.length; i++) buf[i] = str.charCodeAt(i) & 0xff;
			buf[str.length] = 0;
			return buf;
		}
		if (val.type === RegValueType.REG_MULTI_SZ) {
			const items = Array.isArray(val.data) ? val.data : [];
			const joined = items.length === 0 ? '\0' : `${items.join('\0')}\0\0`;
			if (isWide) {
				const buf = new Uint8Array(joined.length * 2);
				const dv = new DataView(buf.buffer);
				for (let i = 0; i < joined.length; i++) dv.setUint16(i * 2, joined.charCodeAt(i), true);
				return buf;
			}
			const buf = new Uint8Array(joined.length);
			for (let i = 0; i < joined.length; i++) buf[i] = joined.charCodeAt(i) & 0xff;
			return buf;
		}
		if (val.type === RegValueType.REG_DWORD) {
			const buf = new Uint8Array(4);
			new DataView(buf.buffer).setUint32(0, Number(val.data) >>> 0, true);
			return buf;
		}
		if (val.type === RegValueType.REG_QWORD) {
			const buf = new Uint8Array(8);
			const v = typeof val.data === 'bigint' ? val.data : BigInt(Number(val.data) || 0);
			new DataView(buf.buffer).setBigUint64(0, BigInt.asUintN(64, v), true);
			return buf;
		}
		if (val.type === RegValueType.REG_BINARY || val.type === RegValueType.REG_NONE) {
			return val.data instanceof Uint8Array ? val.data : new Uint8Array(0);
		}
		return new Uint8Array(0);
	}

	private async dispatchAdvapi32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'LookupPrivilegeValueA':
			case 'LookupPrivilegeValueW': {
				const lpLuid = this.readArg(cpu, 2);
				if (lpLuid !== 0) {
					this.mem.writeU32(lpLuid, 20); // SE_DEBUG_PRIVILEGE
					this.mem.writeU32(lpLuid + 4, 0);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'AdjustTokenPrivileges': {
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'OpenSCManagerA':
			case 'OpenSCManagerW': {
				const isWide = fn === 'OpenSCManagerW';
				const lpMachineName = this.readArg(cpu, 0);
				const lpDatabaseName = this.readArg(cpu, 1);
				const dwDesiredAccess = this.readArg(cpu, 2);
				const machineName = lpMachineName !== 0 ? this.readStr(lpMachineName, isWide) : null;
				const databaseName = lpDatabaseName !== 0 ? this.readStr(lpDatabaseName, isWide) : null;
				const res = this.scm.openSCManager(
					machineName,
					databaseName,
					this.normalizeScmAccess(dwDesiredAccess),
				);
				if (!res.ok || res.value === undefined) {
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				this.mem.setLastError(0);
				this.returnStdcall(cpu, this.scmHandleToWin32(res.value), 3);
				return;
			}

			case 'OpenServiceA':
			case 'OpenServiceW': {
				const isWide = fn === 'OpenServiceW';
				const hScm = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const lpServiceName = this.readArg(cpu, 1);
				const dwDesiredAccess = this.readArg(cpu, 2);
				const serviceName = lpServiceName !== 0 ? this.readStr(lpServiceName, isWide) : '';
				const res = this.scm.openService(
					hScm,
					serviceName,
					this.normalizeServiceAccess(dwDesiredAccess),
				);
				if (!res.ok || res.value === undefined) {
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				this.mem.setLastError(0);
				this.returnStdcall(cpu, this.scmHandleToWin32(res.value), 3);
				return;
			}

			case 'CloseServiceHandle': {
				const hObj = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const ok = this.scm.closeServiceHandle(hObj);
				this.mem.setLastError(ok ? 0 : 6); // ERROR_INVALID_HANDLE
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'QueryServiceStatus': {
				const hService = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const lpStatus = this.readArg(cpu, 1);
				const res = this.scm.queryServiceStatusEx(hService);
				if (!res.ok || !res.value) {
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				if (lpStatus !== 0) {
					this.writeServiceStatus(lpStatus, res.value, false);
				}
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'QueryServiceStatusEx': {
				// (hService, InfoLevel, lpBuffer, cbBufSize, pcbBytesNeeded)
				const hService = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const infoLevel = this.readArg(cpu, 1);
				const lpBuffer = this.readArg(cpu, 2);
				const cbBufSize = this.readArg(cpu, 3) >>> 0;
				const pcbBytesNeeded = this.readArg(cpu, 4);
				if (infoLevel !== 0) {
					this.mem.setLastError(124); // ERROR_INVALID_LEVEL
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const needed = 36;
				if (pcbBytesNeeded !== 0) this.mem.writeU32(pcbBytesNeeded, needed);
				const res = this.scm.queryServiceStatusEx(hService);
				if (!res.ok || !res.value) {
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				if (lpBuffer === 0 || cbBufSize < needed) {
					this.mem.setLastError(122); // ERROR_INSUFFICIENT_BUFFER
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				this.writeServiceStatus(lpBuffer, res.value, true);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'StartServiceA':
			case 'StartServiceW': {
				const isWide = fn === 'StartServiceW';
				const hService = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const numArgs = this.readArg(cpu, 1) >>> 0;
				const lpArgVec = this.readArg(cpu, 2);
				const args: string[] = [];
				if (lpArgVec !== 0 && numArgs > 0 && numArgs < 256) {
					for (let i = 0; i < numArgs; i++) {
						const pStr = this.mem.readU32(lpArgVec + i * 4);
						if (pStr !== 0) args.push(this.readStr(pStr, isWide));
					}
				}
				const res = this.scm.startService(hService, args);
				if (!res.ok) {
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'ControlService': {
				// (hService, dwControl, lpServiceStatus)
				const hService = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const dwControl = this.readArg(cpu, 1) as ServiceControlCode;
				const lpServiceStatus = this.readArg(cpu, 2);
				const res = this.scm.controlService(hService, dwControl);
				if (!res.ok || !res.value) {
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpServiceStatus !== 0) {
					this.writeServiceStatus(lpServiceStatus, res.value, false);
				}
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'EnumServicesStatusA':
			case 'EnumServicesStatusW': {
				// (hSCManager, dwServiceType, dwServiceState, lpServices, cbBufSize, pcbBytesNeeded, lpServicesReturned, lpResumeHandle)
				const isWide = fn === 'EnumServicesStatusW';
				const hScm = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const dwServiceType = this.readArg(cpu, 1) >>> 0;
				const dwServiceState = this.readArg(cpu, 2) >>> 0;
				const lpServices = this.readArg(cpu, 3);
				const cbBufSize = this.readArg(cpu, 4) >>> 0;
				const pcbBytesNeeded = this.readArg(cpu, 5);
				const lpServicesReturned = this.readArg(cpu, 6);
				const lpResumeHandle = this.readArg(cpu, 7);

				const stateFilter =
					dwServiceState === 1 ? 'active' : dwServiceState === 2 ? 'inactive' : 'all';
				const res = this.scm.enumServicesStatusEx(hScm, {
					serviceType: dwServiceType || ServiceType.SERVICE_WIN32,
					serviceState: stateFilter,
				});
				if (!res.ok || !res.value) {
					if (pcbBytesNeeded !== 0) this.mem.writeU32(pcbBytesNeeded, 0);
					if (lpServicesReturned !== 0) this.mem.writeU32(lpServicesReturned, 0);
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 8);
					return;
				}

				const entries = res.value;
				const structSize = 36; // ENUM_SERVICE_STATUS
				const charWidth = isWide ? 2 : 1;
				let stringBytes = 0;
				for (const e of entries) {
					stringBytes += (e.serviceName.length + 1) * charWidth;
					stringBytes += (e.displayName.length + 1) * charWidth;
				}
				const totalNeeded = entries.length * structSize + stringBytes;
				if (pcbBytesNeeded !== 0) this.mem.writeU32(pcbBytesNeeded, totalNeeded >>> 0);
				if (lpServices === 0 || cbBufSize < totalNeeded) {
					if (lpServicesReturned !== 0) this.mem.writeU32(lpServicesReturned, 0);
					this.mem.setLastError(234); // ERROR_MORE_DATA
					this.returnStdcall(cpu, 0, 8);
					return;
				}

				let strCursor = (lpServices + entries.length * structSize) >>> 0;
				for (let i = 0; i < entries.length; i++) {
					const e = entries[i];
					const base = (lpServices + i * structSize) >>> 0;
					const namePtr = strCursor;
					this.writeStr(namePtr, e.serviceName, isWide);
					strCursor = (strCursor + (e.serviceName.length + 1) * charWidth) >>> 0;
					const dispPtr = strCursor;
					this.writeStr(dispPtr, e.displayName, isWide);
					strCursor = (strCursor + (e.displayName.length + 1) * charWidth) >>> 0;

					this.mem.writeU32(base + 0, namePtr);
					this.mem.writeU32(base + 4, dispPtr);
					this.writeServiceStatus(base + 8, e.serviceStatusProcess, false);
				}
				if (lpServicesReturned !== 0) this.mem.writeU32(lpServicesReturned, entries.length >>> 0);
				if (lpResumeHandle !== 0) this.mem.writeU32(lpResumeHandle, 0);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 8);
				return;
			}

			case 'EnumServicesStatusExA':
			case 'EnumServicesStatusExW': {
				// (hSCManager, InfoLevel, dwServiceType, dwServiceState, lpServices, cbBufSize, pcbBytesNeeded, lpServicesReturned, lpResumeHandle, pszGroupName)
				const isWide = fn === 'EnumServicesStatusExW';
				const hScm = this.scmHandleFromWin32(this.readArg(cpu, 0));
				const infoLevel = this.readArg(cpu, 1);
				const dwServiceType = this.readArg(cpu, 2) >>> 0;
				const dwServiceState = this.readArg(cpu, 3) >>> 0;
				const lpServices = this.readArg(cpu, 4);
				const cbBufSize = this.readArg(cpu, 5) >>> 0;
				const pcbBytesNeeded = this.readArg(cpu, 6);
				const lpServicesReturned = this.readArg(cpu, 7);
				const lpResumeHandle = this.readArg(cpu, 8);
				const pszGroupName = this.readArg(cpu, 9);

				if (infoLevel !== 0) {
					this.mem.setLastError(124); // ERROR_INVALID_LEVEL
					this.returnStdcall(cpu, 0, 10);
					return;
				}
				const groupName = pszGroupName !== 0 ? this.readStr(pszGroupName, isWide) : undefined;
				const stateFilter =
					dwServiceState === 1 ? 'active' : dwServiceState === 2 ? 'inactive' : 'all';
				const res = this.scm.enumServicesStatusEx(hScm, {
					serviceType: dwServiceType || ServiceType.SERVICE_WIN32,
					serviceState: stateFilter,
					groupName,
				});
				if (!res.ok || !res.value) {
					if (pcbBytesNeeded !== 0) this.mem.writeU32(pcbBytesNeeded, 0);
					if (lpServicesReturned !== 0) this.mem.writeU32(lpServicesReturned, 0);
					this.mem.setLastError(res.error);
					this.returnStdcall(cpu, 0, 10);
					return;
				}

				const entries = res.value;
				const structSize = 44; // ENUM_SERVICE_STATUS_PROCESS
				const charWidth = isWide ? 2 : 1;
				let stringBytes = 0;
				for (const e of entries) {
					stringBytes += (e.serviceName.length + 1) * charWidth;
					stringBytes += (e.displayName.length + 1) * charWidth;
				}
				const totalNeeded = entries.length * structSize + stringBytes;
				if (pcbBytesNeeded !== 0) this.mem.writeU32(pcbBytesNeeded, totalNeeded >>> 0);
				if (lpServices === 0 || cbBufSize < totalNeeded) {
					if (lpServicesReturned !== 0) this.mem.writeU32(lpServicesReturned, 0);
					this.mem.setLastError(234); // ERROR_MORE_DATA
					this.returnStdcall(cpu, 0, 10);
					return;
				}

				let strCursor = (lpServices + entries.length * structSize) >>> 0;
				for (let i = 0; i < entries.length; i++) {
					const e = entries[i];
					const base = (lpServices + i * structSize) >>> 0;
					const namePtr = strCursor;
					this.writeStr(namePtr, e.serviceName, isWide);
					strCursor = (strCursor + (e.serviceName.length + 1) * charWidth) >>> 0;
					const dispPtr = strCursor;
					this.writeStr(dispPtr, e.displayName, isWide);
					strCursor = (strCursor + (e.displayName.length + 1) * charWidth) >>> 0;

					this.mem.writeU32(base + 0, namePtr);
					this.mem.writeU32(base + 4, dispPtr);
					this.writeServiceStatus(base + 8, e.serviceStatusProcess, true);
				}
				if (lpServicesReturned !== 0) this.mem.writeU32(lpServicesReturned, entries.length >>> 0);
				if (lpResumeHandle !== 0) this.mem.writeU32(lpResumeHandle, 0);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, 1, 10);
				return;
			}

			case 'OpenThreadToken': {
				// (ThreadHandle, DesiredAccess, OpenAsSelf, TokenHandle)
				const pToken = this.readArg(cpu, 3);
				if (pToken !== 0) this.mem.writeU32(pToken, 0);
				this.mem.setLastError(1008); // ERROR_NO_TOKEN
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'AllocateAndInitializeSid': {
				// (pIdentifierAuthority, nSubAuthorityCount, nSubAuth0..7, pSid) = 11 args
				const pAuth = this.readArg(cpu, 0);
				const count = Math.min(8, this.readArg(cpu, 1) & 0xff);
				const pSidOut = this.readArg(cpu, 10);
				const sidLen = 8 + count * 4;
				const sidPtr = this.mem.heapAlloc(sidLen, true);
				this.mem.writeU8(sidPtr, 1); // Revision = 1
				this.mem.writeU8(sidPtr + 1, count);
				if (pAuth !== 0) {
					for (let i = 0; i < 6; i++) {
						this.mem.writeU8(sidPtr + 2 + i, this.mem.readU8(pAuth + i));
					}
				}
				for (let i = 0; i < count; i++) {
					this.mem.writeU32(sidPtr + 8 + i * 4, this.readArg(cpu, 2 + i));
				}
				if (pSidOut !== 0) this.mem.writeU32(pSidOut, sidPtr);
				this.returnStdcall(cpu, 1, 11);
				return;
			}

			case 'FreeSid': {
				const pSid = this.readArg(cpu, 0);
				if (pSid !== 0) this.mem.heapFree(pSid);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'CheckTokenMembership': {
				const pIsMember = this.readArg(cpu, 2);
				if (pIsMember !== 0) this.mem.writeU32(pIsMember, 1);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'EqualSid': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetLengthSid': {
				const pSid = this.readArg(cpu, 0);
				const count = pSid !== 0 ? this.mem.readU8(pSid + 1) : 1;
				this.returnStdcall(cpu, 8 + count * 4, 1);
				return;
			}

			case 'CopySid': {
				const nDestLen = this.readArg(cpu, 0) >>> 0;
				const pDest = this.readArg(cpu, 1);
				const pSrc = this.readArg(cpu, 2);
				if (pDest !== 0 && pSrc !== 0) {
					const count = this.mem.readU8(pSrc + 1);
					const len = Math.min(nDestLen, 8 + count * 4);
					this.mem.writeBytes(pDest, this.mem.readBytes(pSrc, len));
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'RegOpenKeyA':
			case 'RegOpenKeyW':
			case 'RegOpenKeyExA':
			case 'RegOpenKeyExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 5 : 3;
				const hKey = this.readArg(cpu, 0);
				const lpSubKey = this.readArg(cpu, 1);
				const phkResult = isEx ? this.readArg(cpu, 4) : this.readArg(cpu, 2);
				if (phkResult === 0) {
					this.returnStdcall(cpu, 87, argc); // ERROR_INVALID_PARAMETER
					return;
				}
				// the Ex form clears *phkResult before any failure path, like advapi32
				if (isEx) this.mem.writeU32(phkResult, 0);

				const basePath = this.resolveHkeyPrefix(hKey);
				if (!basePath) {
					this.returnStdcall(cpu, 6, argc); // ERROR_INVALID_HANDLE
					return;
				}
				let subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				// RegOpenKey (not Ex) with a NULL or empty subkey returns the handle it was given
				if (!isEx && !subKey) {
					this.mem.writeU32(phkResult, hKey >>> 0);
					this.returnStdcall(cpu, 0, argc);
					return;
				}
				// NT accepts one leading backslash under HKEY_CLASSES_ROOT
				if (hKey >>> 0 === HKEY_CLASSES_ROOT && subKey.startsWith('\\')) subKey = subKey.slice(1);
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				const res = this.kernel.NtOpenKey(fullPath);
				if (!ntSuccess(res.status)) {
					if (!isEx) this.mem.writeU32(phkResult, 0);
					this.returnStdcall(cpu, 2, argc); // ERROR_FILE_NOT_FOUND
					return;
				}
				const guestHkey = this.nextGuestRegHandle;
				this.nextGuestRegHandle += 4;
				this.regHandles.set(guestHkey, { ntHandle: res.handle, keyPath: fullPath });
				if (phkResult !== 0) this.mem.writeU32(phkResult, guestHkey);
				this.returnStdcall(cpu, 0, argc);
				return;
			}

			case 'RegCreateKeyA':
			case 'RegCreateKeyW':
			case 'RegCreateKeyExA':
			case 'RegCreateKeyExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 9 : 3;
				const hKey = this.readArg(cpu, 0);
				const lpSubKey = this.readArg(cpu, 1);
				const phkResult = isEx ? this.readArg(cpu, 7) : this.readArg(cpu, 2);
				const lpdwDisp = isEx ? this.readArg(cpu, 8) : 0;

				const basePath = this.resolveHkeyPrefix(hKey);
				if (!basePath) {
					this.returnStdcall(cpu, 6, argc);
					return;
				}
				const subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				// RegCreateKey (not Ex) with a NULL or empty subkey returns the handle it was given
				if (!isEx && !subKey) {
					if (phkResult !== 0) this.mem.writeU32(phkResult, hKey >>> 0);
					this.returnStdcall(cpu, 0, argc);
					return;
				}
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				const res = this.kernel.NtCreateKey(fullPath);
				if (!ntSuccess(res.status)) {
					this.returnStdcall(cpu, 87, argc); // ERROR_INVALID_PARAMETER
					return;
				}
				const guestHkey = this.nextGuestRegHandle;
				this.nextGuestRegHandle += 4;
				this.regHandles.set(guestHkey, { ntHandle: res.handle, keyPath: fullPath });
				if (phkResult !== 0) this.mem.writeU32(phkResult, guestHkey);
				if (lpdwDisp !== 0) this.mem.writeU32(lpdwDisp, res.created ? 1 : 2);
				this.returnStdcall(cpu, 0, argc);
				return;
			}

			case 'RegQueryValueExA':
			case 'RegQueryValueExW': {
				const isWide = fn === 'RegQueryValueExW';
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpValueName = this.readArg(cpu, 1);
				const lpType = this.readArg(cpu, 3);
				const lpData = this.readArg(cpu, 4);
				const lpcbData = this.readArg(cpu, 5);

				const keyPath = this.resolveHkeyPrefix(hKey);
				if (!keyPath) {
					this.returnStdcall(cpu, 6, 6);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, isWide) : '';
				const rec = this.regHandles.get(hKey);
				const val = rec
					? (() => {
							const res = this.kernel.NtQueryValueKey(rec.ntHandle, valueName);
							return ntSuccess(res.status) ? res.value : null;
						})()
					: this.kernel.registry.queryValue(keyPath, valueName);
				if (!val) {
					this.returnStdcall(cpu, 2, 6);
					return;
				}

				if (lpType !== 0) this.mem.writeU32(lpType, val.type);
				const encoded = this.encodeRegValue(val, isWide);

				const bufSize = lpcbData !== 0 ? this.mem.readU32(lpcbData) : 0;
				if (lpcbData !== 0) this.mem.writeU32(lpcbData, encoded.length);
				if (lpData !== 0) {
					if (bufSize < encoded.length) {
						this.returnStdcall(cpu, 234, 6); // ERROR_MORE_DATA
						return;
					}
					this.mem.writeBytes(lpData, encoded);
				}
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'RegSetValueExA':
			case 'RegSetValueExW': {
				const isWide = fn === 'RegSetValueExW';
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpValueName = this.readArg(cpu, 1);
				const dwType = this.readArg(cpu, 3);
				const lpData = this.readArg(cpu, 4);
				const cbData = this.readArg(cpu, 5);

				const keyPath = this.resolveHkeyPrefix(hKey);
				if (!keyPath) {
					this.returnStdcall(cpu, 6, 6);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, isWide) : '';
				let regVal: RegValue;
				if (dwType === RegValueType.REG_DWORD && lpData !== 0 && cbData >= 4) {
					regVal = { type: RegValueType.REG_DWORD, data: this.mem.readU32(lpData) };
				} else if (dwType === RegValueType.REG_QWORD && lpData !== 0 && cbData >= 8) {
					const lo = BigInt(this.mem.readU32(lpData));
					const hi = BigInt(this.mem.readU32(lpData + 4));
					regVal = { type: RegValueType.REG_QWORD, data: (hi << 32n) | lo };
				} else if (dwType === RegValueType.REG_SZ || dwType === RegValueType.REG_EXPAND_SZ) {
					const maxChars = isWide ? Math.floor(cbData / 2) : cbData;
					const str = lpData !== 0 && maxChars > 0 ? this.readStr(lpData, isWide, maxChars) : '';
					regVal = {
						type: dwType === RegValueType.REG_EXPAND_SZ ? RegValueType.REG_EXPAND_SZ : RegValueType.REG_SZ,
						data: str,
					};
				} else if (dwType === RegValueType.REG_MULTI_SZ) {
					const items: string[] = [];
					if (lpData !== 0 && cbData > 0) {
						const unit = isWide ? 2 : 1;
						const totalUnits = Math.floor(cbData / unit);
						let cur = '';
						for (let i = 0; i < totalUnits; i++) {
							const ch = isWide ? this.mem.readU16(lpData + i * 2) : this.mem.readU8(lpData + i);
							if (ch === 0) {
								if (cur.length === 0) break;
								items.push(cur);
								cur = '';
							} else {
								cur += String.fromCharCode(ch);
							}
						}
						if (cur.length > 0) items.push(cur);
					}
					regVal = { type: RegValueType.REG_MULTI_SZ, data: items };
				} else if (dwType === RegValueType.REG_NONE) {
					const bytes = lpData !== 0 && cbData > 0 ? this.mem.readBytes(lpData, cbData) : new Uint8Array(0);
					regVal = { type: RegValueType.REG_NONE, data: bytes };
				} else {
					const bytes = lpData !== 0 && cbData > 0 ? this.mem.readBytes(lpData, cbData) : new Uint8Array(0);
					regVal = { type: RegValueType.REG_BINARY, data: bytes };
				}

				const rec = this.regHandles.get(hKey);
				if (rec) {
					const st = await this.kernel.NtSetValueKey(rec.ntHandle, valueName, regVal);
					this.returnStdcall(cpu, ntSuccess(st) ? 0 : 87, 6);
				} else {
					const ok = this.kernel.registry.setValue(keyPath, valueName, regVal);
					if (ok) await this.kernel.registry.save(this.kernel.fs);
					this.returnStdcall(cpu, ok ? 0 : 87, 6);
				}
				return;
			}

			case 'RegDeleteValueA':
			case 'RegDeleteValueW': {
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpValueName = this.readArg(cpu, 1);
				const rec = this.regHandles.get(hKey);
				if (!rec) {
					this.returnStdcall(cpu, 6, 2);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, fn === 'RegDeleteValueW') : '';
				const ok = this.kernel.registry.deleteValue(rec.keyPath, valueName);
				this.returnStdcall(cpu, ok ? 0 : 2, 2);
				return;
			}

			case 'RegDeleteKeyA':
			case 'RegDeleteKeyW': {
				const hKey = this.readArg(cpu, 0);
				const lpSubKey = this.readArg(cpu, 1);
				const base = this.resolveHkeyPrefix(hKey);
				if (!base) {
					this.returnStdcall(cpu, 6, 2);
					return;
				}
				const sub = lpSubKey !== 0 ? this.readStr(lpSubKey, fn === 'RegDeleteKeyW') : '';
				const ok = this.kernel.registry.deleteKey(sub ? `${base}\\${sub}` : base);
				this.returnStdcall(cpu, ok ? 0 : 2, 2);
				return;
			}

			case 'RegNotifyChangeKeyValue': {
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'RegCloseKey': {
				const hKey = this.readArg(cpu, 0) >>> 0;
				const rec = this.regHandles.get(hKey);
				if (rec) {
					this.kernel.NtClose(rec.ntHandle);
					this.regHandles.delete(hKey);
					this.returnStdcall(cpu, 0, 1);
				} else if (this.isPredefinedHkey(hKey)) {
					this.returnStdcall(cpu, 0, 1);
				} else {
					this.returnStdcall(cpu, 6, 1);
				}
				return;
			}

			case 'GetUserNameA':
			case 'GetUserNameW': {
				const isWide = fn === 'GetUserNameW';
				const lpBuf = this.readArg(cpu, 0);
				const pcbBuf = this.readArg(cpu, 1);
				const user = this.env.get('USERNAME') ?? 'user';
				const maxChars = pcbBuf !== 0 ? this.mem.readU32(pcbBuf) : 0;
				if (pcbBuf !== 0) this.mem.writeU32(pcbBuf, user.length + 1);
				if (lpBuf !== 0 && maxChars > user.length) {
					this.writeStr(lpBuf, user, isWide, maxChars);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'IsTextUnicode': {
				const lpv = this.readArg(cpu, 0);
				const iSize = this.readArg(cpu, 1) | 0;
				const lpiResult = this.readArg(cpu, 2);
				let isUni = 0;
				if (lpv !== 0 && iSize >= 2) {
					const b0 = this.mem.readU8(lpv);
					const b1 = this.mem.readU8(lpv + 1);
					if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff)) {
						isUni = 1;
					}
				}
				if (lpiResult !== 0) this.mem.writeU32(lpiResult, isUni ? 0x000f : 0);
				this.returnStdcall(cpu, isUni, 3);
				return;
			}

			case 'OpenProcessToken': {
				const phToken = this.readArg(cpu, 2);
				if (phToken !== 0) this.mem.writeU32(phToken, 0x000a_0001);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'OpenThreadToken': {
				const phToken = this.readArg(cpu, 3);
				if (phToken !== 0) this.mem.writeU32(phToken, 0x000a_0002);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetTokenInformation': {
				const _tokenHandle = this.readArg(cpu, 0);
				const infoClass = this.readArg(cpu, 1);
				const infoBuf = this.readArg(cpu, 2);
				const infoLen = this.readArg(cpu, 3);
				const retLenPtr = this.readArg(cpu, 4);
				const needed = 32;
				if (retLenPtr !== 0) this.mem.writeU32(retLenPtr, needed);
				if (infoBuf === 0 || infoLen < needed) {
					this.mem.setLastError(122); // ERROR_INSUFFICIENT_BUFFER
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				this.mem.zero(infoBuf, Math.min(infoLen, needed));
				if (infoClass === 1) {
					// TokenUser: TOKEN_USER { SID_AND_ATTRIBUTES { PSID Sid; DWORD Attributes; } } + inline SID
					const sidAddr = (infoBuf + 8) >>> 0;
					this.mem.writeU32(infoBuf + 0, sidAddr);
					this.mem.writeU32(infoBuf + 4, 0);
					this.mem.writeU8(sidAddr + 0, 1); // Revision
					this.mem.writeU8(sidAddr + 1, 2); // SubAuthorityCount
					this.mem.writeU8(sidAddr + 7, 5); // SECURITY_NT_AUTHORITY
					this.mem.writeU32(sidAddr + 8, 32); // SECURITY_BUILTIN_DOMAIN_RID
					this.mem.writeU32(sidAddr + 12, 544); // DOMAIN_ALIAS_RID_ADMINS
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'EqualSid': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'CheckTokenMembership': {
				const isMemberPtr = this.readArg(cpu, 2);
				if (isMemberPtr !== 0) this.mem.writeU32(isMemberPtr, 1);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetLengthSid': {
				const pSid = this.readArg(cpu, 0) >>> 0;
				const subAuthCount = pSid !== 0 ? this.mem.readU8(pSid + 1) : 2;
				this.returnStdcall(cpu, 8 + Math.min(subAuthCount, 15) * 4, 1);
				return;
			}

			case 'InitializeSecurityDescriptor': {
				const pSd = this.readArg(cpu, 0);
				if (pSd !== 0) {
					this.mem.zero(pSd, 20);
					this.mem.writeU8(pSd, 1);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetSecurityDescriptorDacl': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SetSecurityDescriptorOwner':
			case 'SetSecurityDescriptorGroup': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'InitializeAcl': {
				const pAcl = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1) >>> 0;
				if (pAcl !== 0 && len >= 8) {
					this.mem.zero(pAcl, Math.min(len, 64));
					this.mem.writeU8(pAcl, 2);
					this.mem.writeU16(pAcl + 2, len & 0xffff);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'AddAccessAllowedAce': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'AddAccessAllowedAceEx': {
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'SetEntriesInAclA':
			case 'SetEntriesInAclW': {
				const ppNewAcl = this.readArg(cpu, 3);
				if (ppNewAcl !== 0) {
					const acl = this.mem.heapAlloc(32, true);
					this.mem.writeU8(acl, 2);
					this.mem.writeU16(acl + 2, 32);
					this.mem.writeU32(ppNewAcl, acl);
				}
				this.returnStdcall(cpu, 0, 4); // ERROR_SUCCESS
				return;
			}

			case 'SetSecurityInfo': {
				this.returnStdcall(cpu, 0, 7);
				return;
			}

			case 'GetSecurityInfo': {
				this.returnStdcall(cpu, 0, 8);
				return;
			}

			case 'RegSetKeySecurity': {
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RegGetKeySecurity': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'IsValidSid': {
				const pSid = this.readArg(cpu, 0) >>> 0;
				let valid = 0;
				if (pSid !== 0) {
					const rev = this.mem.readU8(pSid);
					const subAuthCount = this.mem.readU8(pSid + 1);
					if (rev === 1 && subAuthCount <= 15) valid = 1;
				}
				this.returnStdcall(cpu, valid, 1);
				return;
			}

			case 'GetSiteSidFromToken':
			case 'IsTokenRestricted':
			case 'FreeSid': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'LookupAccountSidA':
			case 'LookupAccountSidW': {
				this.returnStdcall(cpu, 0, 7);
				return;
			}

			case 'RegConnectRegistryA':
			case 'RegConnectRegistryW': {
				this.returnStdcall(cpu, 53, 3); // ERROR_BAD_NETPATH
				return;
			}

			case 'RegFlushKey': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			// the Windows 3.1 registry calls: the value is the unnamed default of hKey\lpSubKey.
			// NT 3.1 sndrec32 and mplay32 read their MCI and file type settings this way, and
			// MFC 4.x mspaint registers its document types with RegSetValue
			case 'RegSetValueA':
			case 'RegSetValueW': {
				const isWide = fn === 'RegSetValueW';
				const lpSubKey = this.readArg(cpu, 1);
				const dwType = this.readArg(cpu, 2) >>> 0;
				const lpData = this.readArg(cpu, 3);
				const basePath = this.resolveHkeyPrefix(this.readArg(cpu, 0));
				if (!basePath) {
					this.returnStdcall(cpu, 6, 5); // ERROR_INVALID_HANDLE
					return;
				}
				if (dwType !== RegValueType.REG_SZ || lpData === 0) {
					this.returnStdcall(cpu, 87, 5); // ERROR_INVALID_PARAMETER
					return;
				}
				const subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				if (subKey) this.kernel.registry.createKey(fullPath);
				const ok = this.kernel.registry.setValue(fullPath, '', { type: RegValueType.REG_SZ, data: this.readStr(lpData, isWide) });
				this.returnStdcall(cpu, ok ? 0 : 5, 5); // ERROR_ACCESS_DENIED
				return;
			}

			case 'RegQueryValueA':
			case 'RegQueryValueW': {
				const isWide = fn === 'RegQueryValueW';
				const lpSubKey = this.readArg(cpu, 1);
				const lpData = this.readArg(cpu, 2);
				const lpcbData = this.readArg(cpu, 3);
				const basePath = this.resolveHkeyPrefix(this.readArg(cpu, 0));
				if (!basePath) {
					this.returnStdcall(cpu, 6, 4);
					return;
				}
				const subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				if (subKey && !this.kernel.registry.hasKey(fullPath)) {
					this.returnStdcall(cpu, 2, 4); // ERROR_FILE_NOT_FOUND
					return;
				}
				// a key without a default value reads as the empty string, not as a failure
				const val = this.kernel.registry.queryValue(fullPath, '');
				const text = val && typeof val.data === 'string' ? val.data : '';
				const encoded = this.encodeRegValue({ type: RegValueType.REG_SZ, data: text }, isWide);
				const cb = lpcbData !== 0 ? this.mem.readU32(lpcbData) >>> 0 : 0;
				if (lpcbData !== 0) this.mem.writeU32(lpcbData, encoded.length);
				if (lpData !== 0) {
					if (cb < encoded.length) {
						this.returnStdcall(cpu, 234, 4); // ERROR_MORE_DATA
						return;
					}
					this.mem.writeBytes(lpData, encoded);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'RegEnumKeyA':
			case 'RegEnumKeyW': {
				const isWide = fn === 'RegEnumKeyW';
				const hKey = this.readArg(cpu, 0);
				const dwIndex = this.readArg(cpu, 1);
				const lpName = this.readArg(cpu, 2);
				const cchName = this.readArg(cpu, 3);
				const keyPath = this.resolveHkeyPrefix(hKey);
				if (!keyPath) {
					this.returnStdcall(cpu, 6, 4);
					return;
				}
				const subKeys = this.kernel.registry.enumSubKeys(keyPath) ?? [];
				if (dwIndex >= subKeys.length) {
					this.returnStdcall(cpu, 259, 4); // ERROR_NO_MORE_ITEMS
					return;
				}
				if (lpName !== 0 && cchName > 0) {
					this.writeStr(lpName, subKeys[dwIndex], isWide, cchName);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'RegEnumKeyExA':
			case 'RegEnumKeyExW': {
				const isWide = fn === 'RegEnumKeyExW';
				const hKey = this.readArg(cpu, 0);
				const dwIndex = this.readArg(cpu, 1);
				const lpName = this.readArg(cpu, 2);
				const lpcchName = this.readArg(cpu, 3);
				const lpftLastWriteTime = this.readArg(cpu, 7);
				const keyPath = this.resolveHkeyPrefix(hKey);
				if (!keyPath) {
					this.returnStdcall(cpu, 6, 8);
					return;
				}
				const subKeys = this.kernel.registry.enumSubKeys(keyPath) ?? [];
				if (dwIndex >= subKeys.length) {
					this.returnStdcall(cpu, 259, 8); // ERROR_NO_MORE_ITEMS
					return;
				}
				const cch = lpcchName !== 0 ? this.mem.readU32(lpcchName) : 0;
				if (lpName !== 0 && cch > 0) {
					const written = this.writeStr(lpName, subKeys[dwIndex], isWide, cch);
					if (lpcchName !== 0) this.mem.writeU32(lpcchName, written);
				}
				if (lpftLastWriteTime !== 0) this.mem.zero(lpftLastWriteTime, 8);
				this.returnStdcall(cpu, 0, 8);
				return;
			}

			case 'RegEnumValueA':
			case 'RegEnumValueW': {
				const isWide = fn === 'RegEnumValueW';
				const hKey = this.readArg(cpu, 0);
				const dwIndex = this.readArg(cpu, 1);
				const lpValName = this.readArg(cpu, 2);
				const lpcchValName = this.readArg(cpu, 3);
				const lpType = this.readArg(cpu, 5);
				const lpData = this.readArg(cpu, 6);
				const lpcbData = this.readArg(cpu, 7);
				const keyPath = this.resolveHkeyPrefix(hKey);
				if (!keyPath) {
					this.returnStdcall(cpu, 6, 8);
					return;
				}
				const vals = this.kernel.registry.enumValues(keyPath) ?? [];
				if (dwIndex >= vals.length) {
					this.returnStdcall(cpu, 259, 8); // ERROR_NO_MORE_ITEMS
					return;
				}
				const entry = vals[dwIndex];
				const encoded = this.encodeRegValue(entry.value, isWide);
				const maxName = lpcchValName !== 0 ? this.mem.readU32(lpcchValName) : 0;
				const cap = lpcbData !== 0 ? this.mem.readU32(lpcbData) : 0;

				if (lpType !== 0) this.mem.writeU32(lpType, entry.value.type);
				// Always report required data byte length when lpcbData != NULL, even if lpData == NULL.
				if (lpcbData !== 0) this.mem.writeU32(lpcbData, encoded.length);

				if (lpValName !== 0) {
					if (maxName < entry.name.length + 1) {
						if (lpcchValName !== 0) this.mem.writeU32(lpcchValName, entry.name.length);
						this.returnStdcall(cpu, 234, 8); // ERROR_MORE_DATA
						return;
					}
					const written = this.writeStr(lpValName, entry.name, isWide, maxName);
					if (lpcchValName !== 0) this.mem.writeU32(lpcchValName, written);
				} else if (lpcchValName !== 0) {
					this.mem.writeU32(lpcchValName, entry.name.length);
				}

				if (lpData !== 0) {
					if (lpcbData === 0) {
						this.returnStdcall(cpu, 87, 8); // ERROR_INVALID_PARAMETER
						return;
					}
					if (cap < encoded.length) {
						this.returnStdcall(cpu, 234, 8); // ERROR_MORE_DATA
						return;
					}
					this.mem.writeBytes(lpData, encoded);
				}
				this.returnStdcall(cpu, 0, 8);
				return;
			}

			case 'RegQueryInfoKeyA':
			case 'RegQueryInfoKeyW': {
				const isWide = fn === 'RegQueryInfoKeyW';
				const hKey = this.readArg(cpu, 0);
				const lpClass = this.readArg(cpu, 1);
				const lpcchClass = this.readArg(cpu, 2);
				const lpcSubKeys = this.readArg(cpu, 4);
				const lpcMaxSubKeyLen = this.readArg(cpu, 5);
				const lpcMaxClassLen = this.readArg(cpu, 6);
				const lpcValues = this.readArg(cpu, 7);
				const lpcMaxValueNameLen = this.readArg(cpu, 8);
				const lpcMaxValueLen = this.readArg(cpu, 9);
				const lpcbSecurityDescriptor = this.readArg(cpu, 10);
				const lpftLastWriteTime = this.readArg(cpu, 11);
				const keyPath = this.resolveHkeyPrefix(hKey);
				if (!keyPath) {
					this.returnStdcall(cpu, 6, 12);
					return;
				}
				if (lpClass !== 0 && lpcchClass !== 0) {
					const classCap = this.mem.readU32(lpcchClass);
					if (classCap > 0) this.writeStr(lpClass, '', isWide, classCap);
					this.mem.writeU32(lpcchClass, 0);
				} else if (lpcchClass !== 0) {
					this.mem.writeU32(lpcchClass, 0);
				}
				const subKeys = this.kernel.registry.enumSubKeys(keyPath) ?? [];
				const vals = this.kernel.registry.enumValues(keyPath) ?? [];
				let maxSub = 0;
				for (const s of subKeys) if (s.length > maxSub) maxSub = s.length;
				let maxValName = 0;
				let maxValBytes = 0;
				for (const v of vals) {
					if (v.name.length > maxValName) maxValName = v.name.length;
					const sz = this.encodeRegValue(v.value, isWide).length;
					if (sz > maxValBytes) maxValBytes = sz;
				}
				if (lpcSubKeys !== 0) this.mem.writeU32(lpcSubKeys, subKeys.length);
				if (lpcMaxSubKeyLen !== 0) this.mem.writeU32(lpcMaxSubKeyLen, maxSub);
				if (lpcMaxClassLen !== 0) this.mem.writeU32(lpcMaxClassLen, 0);
				if (lpcValues !== 0) this.mem.writeU32(lpcValues, vals.length);
				if (lpcMaxValueNameLen !== 0) this.mem.writeU32(lpcMaxValueNameLen, maxValName);
				if (lpcMaxValueLen !== 0) this.mem.writeU32(lpcMaxValueLen, maxValBytes);
				if (lpcbSecurityDescriptor !== 0) this.mem.writeU32(lpcbSecurityDescriptor, 0);
				if (lpftLastWriteTime !== 0) this.mem.zero(lpftLastWriteTime, 8);
				this.returnStdcall(cpu, 0, 12);
				return;
			}

			case 'CryptAcquireContextA':
			case 'CryptAcquireContextW': {
				const phProv = this.readArg(cpu, 0);
				if (phProv !== 0) this.mem.writeU32(phProv, 0x4352_5901);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'CryptGenRandom': {
				const dwLen = this.readArg(cpu, 1) >>> 0;
				const pbBuffer = this.readArg(cpu, 2);
				if (pbBuffer !== 0 && dwLen > 0) {
					const bytes = new Uint8Array(Math.min(dwLen, 0x10_0000));
					for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
					this.mem.writeBytes(pbBuffer, bytes);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'CryptReleaseContext': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SystemFunction036': {
				// RtlGenRandom(RandomBuffer, RandomBufferLength)
				const buf = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1) >>> 0;
				if (buf !== 0 && len > 0) {
					const bytes = new Uint8Array(Math.min(len, 0x10_0000));
					for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
					this.mem.writeBytes(buf, bytes);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'EventRegister': {
				const regHandle = this.readArg(cpu, 3);
				if (regHandle !== 0) {
					this.mem.writeU32(regHandle, 0x4554_5701);
					this.mem.writeU32(regHandle + 4, 0);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'EventWrite': {
				// (RegHandleLo, RegHandleHi, EventDescriptor, UserDataCount, UserData)
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'EventUnregister': {
				// (RegHandleLo, RegHandleHi)
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RegisterTraceGuidsA':
			case 'RegisterTraceGuidsW': {
				// (RequestAddress, RequestContext, ControlGuid, GuidCount, TraceGuidReg, MofImagePath, MofResourceName, RegistrationHandle)
				const regHandle = this.readArg(cpu, 7);
				if (regHandle !== 0) {
					this.mem.writeU32(regHandle, 0x4554_5702);
					this.mem.writeU32(regHandle + 4, 0);
				}
				this.returnStdcall(cpu, 0, 8);
				return;
			}

			case 'UnregisterTraceGuids': {
				// (RegHandleLo, RegHandleHi)
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RegGetValueA':
			case 'RegGetValueW': {
				// (hkey, lpSubKey, lpValue, dwFlags, pdwType, pvData, pcbData)
				const isWide = fn === 'RegGetValueW';
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpSubKey = this.readArg(cpu, 1);
				const lpValue = this.readArg(cpu, 2);
				const pdwType = this.readArg(cpu, 4);
				const pvData = this.readArg(cpu, 5);
				const pcbData = this.readArg(cpu, 6);
				const prefix = this.resolveHkeyPrefix(hKey);
				if (!prefix) {
					this.returnStdcall(cpu, 6, 7);
					return;
				}
				const subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				const fullPath = subKey ? `${prefix}\\${subKey}` : prefix;
				const openRes = this.kernel.NtOpenKey(fullPath);
				if (!ntSuccess(openRes.status)) {
					this.returnStdcall(cpu, 2, 7);
					return;
				}
				const valueName = lpValue !== 0 ? this.readStr(lpValue, isWide) : '';
				const res = this.kernel.NtQueryValueKey(openRes.handle, valueName);
				this.kernel.NtClose(openRes.handle);
				if (!ntSuccess(res.status) || !res.value) {
					this.returnStdcall(cpu, 2, 7);
					return;
				}
				const val = res.value;
				if (pdwType !== 0) this.mem.writeU32(pdwType, val.type);
				let encoded: Uint8Array;
				if (val.type === RegValueType.REG_SZ || val.type === RegValueType.REG_EXPAND_SZ) {
					if (isWide) {
						const buf = new Uint8Array((val.data.length + 1) * 2);
						const dv = new DataView(buf.buffer);
						for (let i = 0; i < val.data.length; i++) dv.setUint16(i * 2, val.data.charCodeAt(i), true);
						encoded = buf;
					} else {
						const buf = new Uint8Array(val.data.length + 1);
						for (let i = 0; i < val.data.length; i++) buf[i] = val.data.charCodeAt(i) & 0xff;
						buf[val.data.length] = 0;
						encoded = buf;
					}
				} else if (val.type === RegValueType.REG_DWORD) {
					const buf = new Uint8Array(4);
					new DataView(buf.buffer).setUint32(0, val.data >>> 0, true);
					encoded = buf;
				} else if (val.type === RegValueType.REG_BINARY || val.type === RegValueType.REG_NONE) {
					encoded = val.data;
				} else {
					encoded = new Uint8Array(0);
				}
				const bufSize = pcbData !== 0 ? this.mem.readU32(pcbData) : 0;
				if (pcbData !== 0) this.mem.writeU32(pcbData, encoded.length);
				if (pvData !== 0) {
					if (bufSize < encoded.length) {
						this.returnStdcall(cpu, 234, 7); // ERROR_MORE_DATA
						return;
					}
					this.mem.writeBytes(pvData, encoded);
				}
				this.returnStdcall(cpu, 0, 7);
				return;
			}

			case 'InitiateSystemShutdownA':
			case 'InitiateSystemShutdownW': {
				const forceAppsClosed = this.readArg(cpu, 3) !== 0;
				const rebootAfterShutdown = this.readArg(cpu, 4) !== 0;
				const flags = (rebootAfterShutdown ? 0x0002 : 0x0001) | (forceAppsClosed ? 0x0004 : 0);
				this.callbacks.onShutdown?.(flags);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'InitiateSystemShutdownExA':
			case 'InitiateSystemShutdownExW': {
				const forceAppsClosed = this.readArg(cpu, 3) !== 0;
				const rebootAfterShutdown = this.readArg(cpu, 4) !== 0;
				const flags = (rebootAfterShutdown ? 0x0002 : 0x0001) | (forceAppsClosed ? 0x0004 : 0);
				this.callbacks.onShutdown?.(flags);
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'AbortSystemShutdownA':
			case 'AbortSystemShutdownW': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'LogonUserA':
			case 'LogonUserW': {
				const phToken = this.readArg(cpu, 5);
				if (phToken === 0) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 6);
					return;
				}
				const tokenHandle = this.nextLogonTokenHandle++;
				this.mem.writeU32(phToken, tokenHandle);
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'LsaLookupUserAccountType': {
				// NTSTATUS LsaLookupUserAccountType(PSID Sid, PULONG AccountType)
				const pAccountType = this.readArg(cpu, 1);
				if (pAccountType !== 0) {
					this.mem.writeU32(pAccountType, 1); // LocalUserAccountType
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RegOpenCurrentUser': {
				const phk = this.readArg(cpu, 1);
				if (phk !== 0) {
					this.mem.writeU32(phk, 0x8000_0001); // HKEY_CURRENT_USER
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RegSetKeyValueA':
			case 'RegSetKeyValueW': {
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'IsProcessInIsolatedContainer': {
				// HRESULT IsProcessInIsolatedContainer(BOOL *isProcessInIsolatedContainer)
				const pBool = this.readArg(cpu, 0);
				if (pBool !== 0) {
					this.mem.writeU32(pBool, 0);
				}
				this.returnStdcall(cpu, 0, 1); // S_OK
				return;
			}

			case 'SHRegGetBoolUSValueA':
			case 'SHRegGetBoolUSValueW': {
				const fDefault = this.readArg(cpu, 3) !== 0 ? 1 : 0;
				this.returnStdcall(cpu, fDefault, 4);
				return;
			}

			default:
				if (this.securityDlls.dispatch(cpu, 'advapi32.dll', fn)) return;
				if (this.tryCatalogFallback(cpu, 'advapi32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'advapi32.dll', fn);
		}
	}

	// =========================================================================
	// shell32.dll
	// =========================================================================
	private async dispatchShell32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'Ordinal#258':
			case 'LinkWindow_RegisterClass': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'Ordinal#259':
			case 'LinkWindow_UnregisterClass': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'Ordinal#236':
			case 'Ordinal#245':
			case 'SHTestTokenMembership': {
				// BOOL SHTestTokenMembership(HANDLE hToken, ULONG ulRID)
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'Ordinal#680':
			case 'IsUserAnAdmin': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'Ordinal#64':
			case 'DriveType': {
				// int DriveType(int iDrive) -> DRIVE_FIXED (3)
				this.returnStdcall(cpu, 3, 1);
				return;
			}

			case 'Ordinal#68':
			case 'SHGetSetSettings': {
				// void SHGetSetSettings(LPSHELLSTATEA lpss, DWORD dwMask, BOOL bSet)
				const lpss = this.readArg(cpu, 0);
				const bSet = this.readArg(cpu, 2);
				if (lpss !== 0 && bSet === 0) {
					this.mem.writeU32(lpss, 0x00000001);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'Ordinal#155':
			case 'Ordinal#195':
			case 'ILFree':
			case 'SHFree': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Ordinal#152':
			case 'ILGetSize': {
				const pidl = this.readArg(cpu, 0);
				this.returnStdcall(cpu, pidl ? 2 : 0, 1);
				return;
			}

			case 'Ordinal#157':
			case 'Ordinal#162':
			case 'ILCreateFromPath':
			case 'ILCreateFromPathW':
			case 'SHSimpleIDListFromPath': {
				const pidl = this.mem.heapAlloc(4, true);
				this.returnStdcall(cpu, pidl, 1);
				return;
			}

			case 'Ordinal#654':
			case 'ReadCabinetState': {
				// BOOL ReadCabinetState(CABINETSTATE *pcs, int cLength)
				const pcs = this.readArg(cpu, 0);
				const cLen = this.readArg(cpu, 1);
				if (pcs !== 0 && cLen >= 4) {
					this.mem.writeU16(pcs, cLen & 0xffff);
					this.mem.writeU16(pcs + 2, 2);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'CommandLineToArgvW': {
				const lpCmdLine = this.readArg(cpu, 0);
				const pNumArgs = this.readArg(cpu, 1);
				const raw = lpCmdLine !== 0 ? this.mem.readWString(lpCmdLine) : '';
				const args: string[] = [];
				let cur = '';
				let inQuote = false;
				for (let i = 0; i < raw.length; i++) {
					const ch = raw[i];
					if (ch === '"') {
						inQuote = !inQuote;
					} else if (!inQuote && /\s/.test(ch)) {
						if (cur.length > 0) {
							args.push(cur);
							cur = '';
						}
					} else {
						cur += ch;
					}
				}
				if (cur.length > 0) args.push(cur);
				if (args.length === 0) {
					args.push(this.moduleLookup?.getModuleFileName?.(this.mainModuleBase) ?? this.mainModulePath);
				}
				const ptrBytes = (args.length + 1) * 4;
				let strBytes = 0;
				for (const a of args) strBytes += (a.length + 1) * 2;
				const block = this.mem.heapAlloc(ptrBytes + strBytes, true);
				let strCursor = (block + ptrBytes) >>> 0;
				for (let i = 0; i < args.length; i++) {
					this.mem.writeU32(block + i * 4, strCursor);
					this.mem.writeWString(strCursor, args[i]);
					strCursor = (strCursor + (args[i].length + 1) * 2) >>> 0;
				}
				this.mem.writeU32(block + args.length * 4, 0);
				if (pNumArgs !== 0) this.mem.writeU32(pNumArgs, args.length >>> 0);
				this.returnStdcall(cpu, block, 2);
				return;
			}

			case 'SHGetSpecialFolderPathA':
			case 'SHGetSpecialFolderPathW':
			case 'SHGetFolderPathA':
			case 'SHGetFolderPathW': {
				const isFolderPath = fn === 'SHGetFolderPathA' || fn === 'SHGetFolderPathW';
				const isWide = fn === 'SHGetSpecialFolderPathW' || fn === 'SHGetFolderPathW';
				const pszPath = isFolderPath ? this.readArg(cpu, 4) : this.readArg(cpu, 1);
				const csidl = (isFolderPath ? this.readArg(cpu, 1) : this.readArg(cpu, 2)) & 0xff;
				let folder = 'C:\\Documents and Settings\\User\\My Documents';
				if (csidl === 0x0024) folder = 'C:\\WINDOWS';
				else if (csidl === 0x0025) folder = 'C:\\WINDOWS\\system32';
				else if (csidl === 0x001a) folder = 'C:\\Documents and Settings\\User\\Application Data';
				else if (csidl === 0x001c) folder = 'C:\\Documents and Settings\\User\\Local Settings\\Application Data';
				else if (csidl === 0x0023) folder = 'C:\\Documents and Settings\\All Users\\Application Data';
				else if (csidl === 0x0026) folder = 'C:\\Program Files';
				else if (csidl === 0x0028) folder = 'C:\\Documents and Settings\\User';
				else if (csidl === 0x0010 || csidl === 0x0000) folder = 'C:\\Documents and Settings\\User\\Desktop';
				else if (csidl === 0x0014) folder = 'C:\\WINDOWS\\Fonts';
				if (pszPath !== 0) {
					this.writeStr(pszPath, folder, isWide, 260);
				}
				// SHGetFolderPath returns S_OK (0) with 5 args; SHGetSpecialFolderPath returns TRUE (1) with 4 args.
				this.returnStdcall(cpu, isFolderPath ? 0 : 1, isFolderPath ? 5 : 4);
				return;
			}

			case 'ShellAboutA':
			case 'ShellAboutW': {
				// If re-entering after interactive modal wait ended, complete return now.
				if (this.activeModalDialog === null && this.activeDialogResult !== null && this.activeDialogHwnd === 0) {
					this.activeDialogResult = null;
					this.returnStdcall(cpu, 1, 4);
					return;
				}

				const isWide = fn === 'ShellAboutW';
				const hwndParent = this.readArg(cpu, 0);
				const rawApp = this.readStr(this.readArg(cpu, 1), isWide);
				const szOther = this.readStr(this.readArg(cpu, 2), isWide);
				const hashIdx = rawApp.indexOf('#');
				const captionApp = (hashIdx >= 0 ? rawApp.slice(0, hashIdx) : rawApp) || 'Windows';
				const headingText = (hashIdx >= 0 ? rawApp.slice(hashIdx + 1) : rawApp) || 'Microsoft (R) Windows';
				const caption = `About ${captionApp}`;
				const memKb = Math.floor(this.mem.maxBytes / 1024);
				const vInfo = WIN32_COMPAT_PROFILES[this.compatProfile] ?? WIN32_COMPAT_PROFILES.winxp;
				const versionLine = vInfo.csdVersion.trim()
					? `Version ${vInfo.majorVersion}.${vInfo.minorVersion} (Build ${vInfo.buildNumber} : ${vInfo.csdVersion.trim()})`
					: `Version ${vInfo.majorVersion}.${vInfo.minorVersion} (Build ${vInfo.buildNumber})`;
				const upperLines = [
					headingText,
					versionLine,
					'Copyright (C) Microsoft Corporation. All rights reserved.',
					...(szOther ? [szOther] : []),
					'This product is licensed under the terms of the End-User License Agreement to:',
					'    vibeOS User',
				];
				const memoryLine = `Physical memory available to Windows:   ${memKb.toLocaleString()} KB`;

				// Create a classic Win32 / Wine About Windows dialog; the HTML renderer displays the
				// authentic Windows XP shell32.dll banner (413x77, RT_BITMAP #131 + #138) at the top.
				const dlgW = 413;
				const dlgH = 336;
				const dlgHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				// Respect the active OS compat profile dialog face color.
				const surface = createSurface(dlgW, dlgH, this.gdi.getSysColor(15));
				const rgba = surface.rgba;

				const dlgWin: GuestWindow = {
					hwnd: dlgHwnd,
					parentHwnd: 0,
					className: 'ShellAboutDialog',
					isStandardControl: false,
					text: caption,
					x: 40,
					y: 30,
					width: dlgW,
					height: dlgH,
					style: WS_VISIBLE | WS_CAPTION | 0x0008_0000 /* WS_SYSMENU */,
					exStyle: 0,
					controlId: 0,
					visible: true,
					enabled: true,
					wndProc: 0,
					hMenu: 0,
					framebuffer: surface.rgba,
					surface,
					dirty: true,
					needsPaint: true,
					hasExplicitSize: true,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
				};
				this.windows.set(dlgHwnd, dlgWin);

				const addChild = (
					cls: string,
					text: string,
					x: number,
					y: number,
					w: number,
					h: number,
					controlId: number,
					extraStyle = 0,
				): void => {
					const chHwnd = this.nextHwnd;
					this.nextHwnd += 4;
					const chSurf = createSurface(w, h, this.gdi.getSysColor(15));
					this.windows.set(chHwnd, {
						hwnd: chHwnd,
						parentHwnd: dlgHwnd,
						className: cls,
						isStandardControl: true,
						text,
						x,
						y,
						width: w,
						height: h,
						style: WS_VISIBLE | WS_CHILD | extraStyle,
						exStyle: 0,
						controlId,
						visible: true,
						enabled: true,
						wndProc: 0,
						hMenu: 0,
						framebuffer: chSurf.rgba,
						surface: chSurf,
						dirty: false,
						userData: 0,
						checkedState: 0,
						extraBytes: new Map(),
					});
				};

				let lineY = 90;
				const eulaLine = 'This product is licensed under the terms of the End-User License Agreement to:';
				for (let i = 0; i < upperLines.length; i++) {
					const line = upperLines[i];
					const isEula = line === eulaLine;
					const lineH = isEula || line.length > 72 ? 32 : 18;
					addChild('STATIC', line, 20, lineY, dlgW - 40, lineH, 100 + i);
					if (i === 0) {
						lineY += 22;
					} else if (i === 2) {
						lineY += 24;
					} else if (isEula) {
						lineY += 34;
					} else {
						lineY += lineH + 4;
					}
				}
				// Paint classic 3D sunken horizontal divider (#808080 / #ffffff) above physical memory line.
				const sepY = Math.min(lineY + 8, dlgH - 92);
				for (let x = 20; x < dlgW - 20; x++) {
					if (sepY < dlgH) {
						const offTop = (sepY * dlgW + x) * 4;
						rgba[offTop] = 128;
						rgba[offTop + 1] = 128;
						rgba[offTop + 2] = 128;
						rgba[offTop + 3] = 255;
					}
					if (sepY + 1 < dlgH) {
						const offBot = ((sepY + 1) * dlgW + x) * 4;
						rgba[offBot] = 255;
						rgba[offBot + 1] = 255;
						rgba[offBot + 2] = 255;
						rgba[offBot + 3] = 255;
					}
				}
				addChild('STATIC', '', 20, sepY, dlgW - 40, 2, 109, 0x0010); // SS_ETCHEDHORZ
				addChild('STATIC', memoryLine, 20, sepY + 12, dlgW - 40, 20, 110);
				addChild('BUTTON', 'OK', dlgW - 95, dlgH - 35, 75, 23, 1, 0x0001); // BS_DEFPUSHBUTTON

				this.activeHwnd = dlgHwnd;
				this.emitWindowTree();
				this.callbacks.onFramebufferUpdate?.(dlgHwnd, dlgW, dlgH, surface.rgba);

				const event: Win32MessageBoxEvent = {
					hwnd: hwndParent,
					caption,
					text: [...upperLines, '', memoryLine].join('\n'),
					type: 0x0040, // MB_ICONINFORMATION
				};
				this.messageBoxes.push(event);
				if (this.callbacks.onWindowTreeUpdate) {
					this.activeDialogResult = null;
					this.activeDialogHwnd = dlgHwnd;
					this.activeModalDialog = { hwnd: dlgHwnd, dlgProc: 0, argCount: 4 };
					this.waitingForMessage = true;
					// Rewind EIP to the CALL thunk so we return cleanly once OK / Close ends the modal dialog.
					cpu.eip = (cpu.eip - 2) >>> 0;
					return;
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'ShellExecuteA':
			case 'ShellExecuteW': {
				const isWide = fn === 'ShellExecuteW';
				const lpOperation = this.readArg(cpu, 1);
				const lpFile = this.readArg(cpu, 2);
				const lpParameters = this.readArg(cpu, 3);
				const lpDirectory = this.readArg(cpu, 4);
				const nShowCmd = this.readArg(cpu, 5) | 0;
				const req: Win32ShellExecuteRequest = {
					verb: lpOperation !== 0 ? this.readStr(lpOperation, isWide) : 'open',
					file: lpFile !== 0 ? this.readStr(lpFile, isWide) : '',
					parameters: lpParameters !== 0 ? this.readStr(lpParameters, isWide) : '',
					directory: lpDirectory !== 0 ? this.readStr(lpDirectory, isWide) : '',
					showCmd: nShowCmd,
				};
				if (this.callbacks.onShellExecute) {
					const ok = await this.callbacks.onShellExecute(req);
					this.returnStdcall(cpu, ok === false ? 2 : 42, 6);
					return;
				}
				this.returnStdcall(cpu, 42, 6); // > 32 indicates success
				return;
			}

			case 'ShellExecuteExA':
			case 'ShellExecuteExW': {
				const isWide = fn === 'ShellExecuteExW';
				const pExecInfo = this.readArg(cpu, 0);
				if (pExecInfo === 0) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const lpVerb = this.mem.readU32(pExecInfo + 12);
				const lpFile = this.mem.readU32(pExecInfo + 16);
				const lpParameters = this.mem.readU32(pExecInfo + 20);
				const lpDirectory = this.mem.readU32(pExecInfo + 24);
				const nShow = this.mem.readU32(pExecInfo + 28) | 0;
				const req: Win32ShellExecuteRequest = {
					verb: lpVerb !== 0 ? this.readStr(lpVerb, isWide) : 'open',
					file: lpFile !== 0 ? this.readStr(lpFile, isWide) : '',
					parameters: lpParameters !== 0 ? this.readStr(lpParameters, isWide) : '',
					directory: lpDirectory !== 0 ? this.readStr(lpDirectory, isWide) : '',
					showCmd: nShow,
				};
				let ok = true;
				if (this.callbacks.onShellExecute) {
					const res = await this.callbacks.onShellExecute(req);
					ok = res !== false;
				}
				this.mem.writeU32(pExecInfo + 32, ok ? 42 : 2); // hInstApp
				this.mem.writeU32(pExecInfo + 56, 0); // hProcess
				if (!ok) this.mem.setLastError(2);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'DragAcceptFiles': {
				const hwnd = this.readArg(cpu, 0);
				const fAccept = this.readArg(cpu, 1) !== 0;
				if (fAccept) this.dragAcceptHwnds.add(hwnd);
				else this.dragAcceptHwnds.delete(hwnd);
				const win = this.windows.get(hwnd);
				if (win) {
					if (fAccept) win.exStyle |= 0x0000_0010; // WS_EX_ACCEPTFILES
					else win.exStyle &= ~0x0000_0010;
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'DragQueryFileA':
			case 'DragQueryFileW': {
				const hDrop = this.readArg(cpu, 0);
				const iFile = this.readArg(cpu, 1) >>> 0;
				const lpszFile = this.readArg(cpu, 2);
				const cch = this.readArg(cpu, 3) >>> 0;
				const files = this.dropHandles.get(hDrop) ?? [];
				if (iFile === 0xffff_ffff) {
					this.returnStdcall(cpu, files.length, 4);
					return;
				}
				if (iFile >= files.length) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const filePath = files[iFile];
				if (lpszFile === 0 || cch === 0) {
					this.returnStdcall(cpu, filePath.length, 4);
					return;
				}
				const isWide = fn === 'DragQueryFileW';
				const written = this.writeStr(lpszFile, filePath, isWide, cch);
				this.returnStdcall(cpu, Math.min(filePath.length, Math.max(0, written)), 4);
				return;
			}

			case 'DragFinish': {
				this.dropHandles.delete(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'ExtractIconA':
			case 'ExtractIconW': {
				const isWide = fn === 'ExtractIconW';
				const lpszExeFileName = this.readArg(cpu, 1);
				const nIconIndex = this.readArg(cpu, 2) | 0;
				if (nIconIndex === -1) {
					this.returnStdcall(cpu, 16, 3); // icon count query
					return;
				}
				const fileName = lpszExeFileName !== 0 ? this.readStr(lpszExeFileName, isWide) : '';
				const hIcon = this.allocateIconHandle(resolveWinXpShellIconUrl(fileName, nIconIndex));
				this.returnStdcall(cpu, hIcon, 3);
				return;
			}

			case 'ExtractIconExA':
			case 'ExtractIconExW': {
				const isWide = fn === 'ExtractIconExW';
				const lpszFile = this.readArg(cpu, 0);
				const nIconIndex = this.readArg(cpu, 1) | 0;
				const phiconLarge = this.readArg(cpu, 2);
				const phiconSmall = this.readArg(cpu, 3);
				const nIcons = this.readArg(cpu, 4) >>> 0;
				if (nIconIndex === -1) {
					this.returnStdcall(cpu, 16, 5);
					return;
				}
				const fileName = lpszFile !== 0 ? this.readStr(lpszFile, isWide) : '';
				const count = Math.min(nIcons, 16);
				for (let i = 0; i < count; i++) {
					const url = resolveWinXpShellIconUrl(fileName, nIconIndex + i);
					if (phiconLarge !== 0) {
						this.mem.writeU32(phiconLarge + i * 4, this.allocateIconHandle(url));
					}
					if (phiconSmall !== 0) {
						this.mem.writeU32(phiconSmall + i * 4, this.allocateIconHandle(url));
					}
				}
				this.returnStdcall(cpu, count, 5);
				return;
			}

			case 'SHGetFileInfoA':
			case 'SHGetFileInfoW': {
				const isWide = fn === 'SHGetFileInfoW';
				const pszPath = this.readArg(cpu, 0);
				const dwFileAttrs = this.readArg(cpu, 1) >>> 0;
				const psfi = this.readArg(cpu, 2);
				const cbFileInfo = this.readArg(cpu, 3) >>> 0;
				const uFlags = this.readArg(cpu, 4) >>> 0;
				const pathStr = pszPath !== 0 ? this.readStr(pszPath, isWide) : '';
				const isDir = (dwFileAttrs & 0x10) !== 0;
				const iconUrl = isDir
					? `${WINXP_ICON_BASE_URL}/folder.png`
					: resolveWinXpShellIconUrl(pathStr, 0);
				const hIcon = this.allocateIconHandle(iconUrl);
				if (psfi !== 0 && cbFileInfo >= 12) {
					this.mem.zero(psfi, Math.min(cbFileInfo, isWide ? 692 : 352));
					if ((uFlags & 0x0100 /* SHGFI_ICON */) !== 0) {
						this.mem.writeU32(psfi + 0, hIcon);
					}
					this.mem.writeU32(psfi + 4, isDir ? 3 : 0); // iIcon
					this.mem.writeU32(psfi + 8, dwFileAttrs); // dwAttributes
					if ((uFlags & 0x0200 /* SHGFI_DISPLAYNAME */) !== 0 && cbFileInfo >= 16) {
						const base = pathStr.replace(/^.*[\\/]/, '') || pathStr;
						this.writeStr(psfi + 12, base, isWide, 260);
					}
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'Shell_NotifyIconA':
			case 'Shell_NotifyIconW': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SHBrowseForFolderA':
			case 'SHBrowseForFolderW': {
				const isWide = fn === 'SHBrowseForFolderW';
				const lpbi = this.readArg(cpu, 0);
				if (lpbi === 0 || !this.callbacks.onBrowseFolder) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const pszDisplayName = this.mem.readU32(lpbi + 8);
				const lpszTitle = this.mem.readU32(lpbi + 12);
				const title = lpszTitle !== 0 ? this.readStr(lpszTitle, isWide) : 'Browse For Folder';
				const chosen = await this.callbacks.onBrowseFolder({ title, initialDir: '' });
				if (!chosen) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				if (pszDisplayName !== 0) {
					const base = chosen.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '') || chosen;
					this.writeStr(pszDisplayName, base, isWide, 260);
				}
				const pidl = this.mem.heapAlloc(16, true);
				if (pidl !== 0) {
					this.mem.writeU16(pidl, 12);
					this.mem.writeU16(pidl + 12, 0);
					this.pidlPaths.set(pidl, chosen);
				}
				this.returnStdcall(cpu, pidl, 1);
				return;
			}

			case 'SHGetMalloc': {
				const ppMalloc = this.readArg(cpu, 0);
				if (ppMalloc === 0) {
					this.returnStdcall(cpu, 0x8007_0057, 1); // E_INVALIDARG
					return;
				}
				if (this.shMallocObjAddr === 0) {
					const methods = [
						'IMalloc::QueryInterface',
						'IMalloc::AddRef',
						'IMalloc::Release',
						'IMalloc::Alloc',
						'IMalloc::Realloc',
						'IMalloc::Free',
						'IMalloc::GetSize',
						'IMalloc::DidAlloc',
						'IMalloc::HeapMinimize',
					];
					const vtable = this.mem.heapAlloc(methods.length * 4, true);
					for (let i = 0; i < methods.length; i++) {
						const entry = this.imports.register('shell32.dll', methods[i]);
						this.mem.writeU32(vtable + i * 4, entry.thunkAddr);
					}
					this.shMallocObjAddr = this.mem.heapAlloc(8, true);
					this.mem.writeU32(this.shMallocObjAddr, vtable);
				}
				this.mem.writeU32(ppMalloc, this.shMallocObjAddr);
				this.returnStdcall(cpu, 0, 1); // S_OK
				return;
			}

			case 'IMalloc::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				if (ppv !== 0) this.mem.writeU32(ppv, self);
				this.returnStdcall(cpu, 0, 3);
				return;
			}
			case 'IMalloc::AddRef':
			case 'IMalloc::Release': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}
			case 'IMalloc::Alloc': {
				const cb = this.readArg(cpu, 1) >>> 0;
				const ptr = this.mem.heapAlloc(Math.max(1, cb), true);
				this.returnStdcall(cpu, ptr, 2);
				return;
			}
			case 'IMalloc::Realloc': {
				const pv = this.readArg(cpu, 1);
				const cb = this.readArg(cpu, 2) >>> 0;
				const ptr = pv !== 0 ? this.mem.heapRealloc(pv, Math.max(1, cb), true) : this.mem.heapAlloc(Math.max(1, cb), true);
				this.returnStdcall(cpu, ptr, 3);
				return;
			}
			case 'IMalloc::Free': {
				const pv = this.readArg(cpu, 1);
				if (pv !== 0) this.mem.heapFree(pv);
				this.returnStdcall(cpu, 0, 2);
				return;
			}
			case 'IMalloc::GetSize': {
				this.returnStdcall(cpu, 0xffff_ffff, 2);
				return;
			}
			case 'IMalloc::DidAlloc': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}
			case 'IMalloc::HeapMinimize': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'SHGetFolderLocation': {
				// HRESULT SHGetFolderLocation(HWND hwnd, int csidl, HANDLE hToken, DWORD dwFlags, PIDLIST_ABSOLUTE *ppidl)
				const csidl = this.readArg(cpu, 1) & 0xff;
				const ppidl = this.readArg(cpu, 4);
				const pidl = this.mem.heapAlloc(8, true);
				this.mem.writeU16(pidl, 4);
				this.mem.writeU16(pidl + 2, csidl & 0xffff);
				const folderMap: Record<number, string> = {
					0x0000: 'C:\\Users\\User\\Desktop',
					0x0005: 'C:\\Users\\User\\Documents',
					0x0006: 'C:\\Users\\User\\Favorites',
					0x001a: 'C:\\Users\\User\\AppData\\Roaming',
					0x001c: 'C:\\Users\\User\\AppData\\Local',
					0x0024: 'C:\\Windows',
					0x0025: 'C:\\Windows\\System32',
					0x0026: 'C:\\Program Files',
				};
				this.pidlPaths.set(pidl, folderMap[csidl] ?? 'C:\\Users\\User');
				if (ppidl !== 0) this.writePtr(cpu, ppidl, pidl);
				this.returnStdcall(cpu, 0, 5);
				return;
			}

			case 'SHGetSpecialFolderLocation': {
				// (hwndOwner, nFolder, ppidl) -> HRESULT
				const ppidl = this.readArg(cpu, 2);
				if (ppidl !== 0) this.mem.writeU32(ppidl, 0);
				this.returnStdcall(cpu, 0x8000_4005, 3); // E_FAIL
				return;
			}

			case 'SHGetDesktopFolder': {
				const ppshf = this.readArg(cpu, 0);
				if (ppshf !== 0) this.mem.writeU32(ppshf, 0);
				this.returnStdcall(cpu, 0x8000_4001, 1); // E_NOTIMPL
				return;
			}

			case 'SHGetPathFromIDListA':
			case 'SHGetPathFromIDListW': {
				const isWide = fn === 'SHGetPathFromIDListW';
				const pidl = this.readArg(cpu, 0);
				const pszPath = this.readArg(cpu, 1);
				const resolved = this.pidlPaths.get(pidl);
				if (!resolved || pszPath === 0) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				this.writeStr(pszPath, resolved, isWide, 260);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SHFileOperationA':
			case 'SHFileOperationW': {
				const isWide = fn === 'SHFileOperationW';
				const lpFileOp = this.readArg(cpu, 0);
				if (lpFileOp === 0) {
					this.returnStdcall(cpu, 87, 1);
					return;
				}
				const wFunc = this.mem.readU32(lpFileOp + 4);
				const pFrom = this.mem.readU32(lpFileOp + 8);
				const pTo = this.mem.readU32(lpFileOp + 12);
				const readMultiStr = (ptr: number): string[] => {
					const out: string[] = [];
					if (ptr === 0) return out;
					let cur = ptr;
					for (let guard = 0; guard < 256; guard++) {
						const item = this.readStr(cur, isWide);
						if (!item) break;
						out.push(item);
						cur += (item.length + 1) * (isWide ? 2 : 1);
					}
					return out;
				};
				const fromPaths = readMultiStr(pFrom);
				const toPaths = readMultiStr(pTo);
				let errCode = 0;
				try {
					for (let i = 0; i < fromPaths.length; i++) {
						const srcPosix = this.kernel.objectManager.windowsToPosix(fromPaths[i]);
						if (wFunc === 3 /* FO_DELETE */) {
							if (await this.kernel.fs.exists(srcPosix)) {
								await this.kernel.fs.rm(srcPosix, { recursive: true });
							}
						} else if (wFunc === 2 /* FO_COPY */ || wFunc === 1 /* FO_MOVE */ || wFunc === 4 /* FO_RENAME */) {
							const rawDest = toPaths[i] ?? toPaths[0];
							if (!rawDest) {
								errCode = 87;
								break;
							}
							let dstPosix = this.kernel.objectManager.windowsToPosix(rawDest);
							if (await this.kernel.fs.exists(dstPosix)) {
								const dstStat = await this.kernel.fs.stat(dstPosix);
								if (dstStat.isDirectory) {
									const base = srcPosix.replace(/^.*\//, '');
									dstPosix = dstPosix.endsWith('/') ? `${dstPosix}${base}` : `${dstPosix}/${base}`;
								}
							}
							const bytes = await this.kernel.fs.readFileBytes(srcPosix);
							await this.kernel.fs.writeFileBytes(dstPosix, bytes);
							if (wFunc === 1 || wFunc === 4) {
								await this.kernel.fs.rm(srcPosix, { recursive: true });
							}
						}
					}
				} catch {
					errCode = 2; // ERROR_FILE_NOT_FOUND
				}
				this.mem.writeU32(lpFileOp + 18, 0); // fAnyOperationsAborted = FALSE
				this.returnStdcall(cpu, errCode, 1);
				return;
			}

			case 'RunFileDlg':
			case 'Ordinal#61': {
				// void WINAPI RunFileDlg(HWND hwndOwner, HICON hIcon, LPCWSTR lpszDirectory, LPCWSTR lpszTitle, LPCWSTR lpszDescription, UINT uFlags)
				const pDir = this.readArg(cpu, 2);
				const pTitle = this.readArg(cpu, 3);
				const pDesc = this.readArg(cpu, 4);
				const flags = this.readArg(cpu, 5) >>> 0;
				const req: Win32RunFileDialogRequest = {
					workingDir: pDir !== 0 ? this.readStr(pDir, true) : '',
					title: pTitle !== 0 ? this.readStr(pTitle, true) : 'Create New Task',
					prompt:
						pDesc !== 0
							? this.readStr(pDesc, true)
							: 'Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.',
					flags,
				};
				if (this.callbacks.onRunFileDialog) {
					await this.callbacks.onRunFileDialog(req);
				}
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'Ordinal#100': {
				// SHRestricted -> 0 (no restrictions)
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Ordinal#102':
			case 'SHCoCreateInstance': {
				// HRESULT SHCoCreateInstance(pszCLSID, pclsid, pUnkOuter, riid, ppv) -> 5 stdcall args
				const pclsid = this.readArg(cpu, 1);
				const pUnkOuter = this.readArg(cpu, 2);
				const riid = this.readArg(cpu, 3);
				const ppv = this.readArg(cpu, 4);
				if (pclsid !== 0) {
					// Forward to ole32!CoCreateInstance(pclsid, pUnkOuter, CLSCTX_INPROC_SERVER, riid, ppv)
					const coArgs = [pclsid, pUnkOuter, 1, riid, ppv];
					const handled = await this.libernt.dispatch(
						'ole32.dll',
						'CoCreateInstance',
						cpu,
						this.mem,
						this.kernel,
						(_c, i) => coArgs[i] ?? 0,
						this.boundReturnStdcall,
						this.boundReturnCdecl,
					);
					if (handled) return;
				}
				if (ppv !== 0) this.mem.writeU32(ppv, 0);
				this.returnStdcall(cpu, 0x8004_0154, 5);
				return;
			}

			case 'Ordinal#149': {
				// NT4 shell32!Ordinal#149: CreateWindowExW wrapper (12 stdcall args)
				await this.dispatchUser32(cpu, 'CreateWindowExW');
				return;
			}

			case 'Ordinal#195': {
				// SHFree
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.heapFree(ptr);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Ordinal#200':
			case 'SHCreateDesktop': {
				this.ensureShellDesktopAndTaskbar();
				this.returnStdcall(cpu, 0x5000_0001, 1);
				return;
			}

			case 'Ordinal#201':
			case 'SHDesktopMessageLoop': {
				await this.pumpDesktopMessageLoop(cpu);
				return;
			}

			default:
				if (
					tryDispatchExplorerDll(
						'shell32.dll',
						fn,
						cpu,
						this.mem,
						this.boundReadArg,
						this.boundReturnStdcall,
					)
				) {
					return;
				}
				if (this.tryCatalogFallback(cpu, 'shell32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'shell32.dll', fn);
		}
	}

	private async pumpDesktopMessageLoop(cpu: X86Cpu): Promise<void> {
		// BOOL SHDesktopMessageLoop(HANDLE hDesktop) -> 1 stdcall arg
		// Pumps the Win32 message loop until WM_QUIT; yields in interactiveMode.
		this.pumpExpiredTimers();
		if (this.messageQueue.length === 0) {
			await this.queryPendingControlColors();
			for (const w of this.windows.values()) {
				if (w.visible && w.needsPaint && w.wndProc !== 0) {
					w.needsPaint = false;
					if (this.callbacks.onInvokeWndProc) {
						await this.callbacks.onInvokeWndProc(w.wndProc, w.hwnd, WM_PAINT, 0, 0);
					}
					return;
				}
			}
		}
		if (this.messageQueue.length > 0) {
			const msg = this.messageQueue.shift()!;
			if (msg.message === WM_QUIT) {
				this.returnStdcall(cpu, 1, 1);
				return;
			}
			const win = this.windows.get(msg.hwnd);
			if (msg.message === WM_TIMER && msg.lParam >= 0x0040_0000 && this.callbacks.onInvokeWndProc) {
				await this.callbacks.onInvokeWndProc(msg.lParam, msg.hwnd, msg.message, msg.wParam, msg.time);
			} else if (win && win.wndProc >= 0x0040_0000 && this.callbacks.onInvokeWndProc) {
				await this.callbacks.onInvokeWndProc(win.wndProc, msg.hwnd, msg.message, msg.wParam, msg.lParam);
			}
			return;
		}
		if (this.interactiveMode && this.callbackDepth === 0) {
			this.ensureShellDesktopAndTaskbar();
			this.waitingForMessage = true;
			return;
		}
		this.returnStdcall(cpu, 1, 1);
	}

	private clientToScreenPoint(win: GuestWindow, cx: number, cy: number): { x: number; y: number } {
		let sx = cx;
		let sy = cy;
		let cur: GuestWindow | undefined = win;
		let guard = 0;
		while (cur && guard < 16) {
			sx += cur.x;
			sy += cur.y;
			cur = cur.parentHwnd !== 0 ? this.windows.get(cur.parentHwnd) : undefined;
			guard++;
		}
		return { x: sx, y: sy };
	}

	private formatLiveShellClock(): string {
		const now = new Date();
		const h24 = now.getHours();
		const h12 = h24 % 12 || 12;
		const mm = String(now.getMinutes()).padStart(2, '0');
		const ampm = h24 >= 12 ? 'PM' : 'AM';
		return `${h12}:${mm} ${ampm}`;
	}

	private paintWallpaperSurface(surf: GdiSurface): void {
		const w = surf.width;
		const h = surf.height;
		const rgba = surf.rgba;
		const profile = this.compatProfile;
		for (let y = 0; y < h; y++) {
			const t = h > 1 ? y / (h - 1) : 0;
			let r = 0;
			let g = 128;
			let b = 128;
			if (profile === 'win2k') {
				r = 58;
				g = 110;
				b = 165;
			} else if (profile === 'winxp') {
				// Iconic Bliss sky + rolling green hill
				const hillY = 0.62 + 0.06 * Math.sin((y / Math.max(1, h)) * Math.PI);
				if (t < hillY) {
					r = Math.round(52 + t * 90);
					g = Math.round(132 + t * 75);
					b = Math.round(230 + t * 20);
				} else {
					const ht = (t - hillY) / Math.max(0.01, 1 - hillY);
					r = Math.round(78 - ht * 28);
					g = Math.round(168 - ht * 46);
					b = Math.round(52 - ht * 22);
				}
			} else if (profile === 'win7') {
				// Aero Harmony blue gradient
				r = Math.round(22 + t * 44);
				g = Math.round(98 + t * 72);
				b = Math.round(182 + t * 48);
			} else if (profile === 'win81' || profile === 'win10') {
				// Windows 8.1/10 Hero deep blue gradient
				r = Math.round(12 + t * 18);
				g = Math.round(58 + t * 62);
				b = Math.round(118 + t * 88);
			} else if (profile === 'win11') {
				// Windows 11 Bloom cool azure/indigo gradient
				r = Math.round(18 + t * 38);
				g = Math.round(62 + t * 88);
				b = Math.round(145 + t * 95);
			}
			for (let x = 0; x < w; x++) {
				const idx = (y * w + x) * 4;
				rgba[idx] = r;
				rgba[idx + 1] = g;
				rgba[idx + 2] = b;
				rgba[idx + 3] = 255;
			}
		}
		surf.dirty = true;
	}

	private countNonUniformPixels(rgba: Uint8Array | Uint8ClampedArray): number {
		if (rgba.length < 8) return 0;
		const r0 = rgba[0];
		const g0 = rgba[1];
		const b0 = rgba[2];
		let n = 0;
		const step = rgba.length > 65536 ? 16 : 4;
		for (let i = 0; i < rgba.length; i += step) {
			if (rgba[i] !== r0 || rgba[i + 1] !== g0 || rgba[i + 2] !== b0) {
				n++;
				if (n >= 16) return n;
			}
		}
		return n;
	}

	private ensureShellDesktopAndTaskbar(): void {
		const tray = [...this.windows.values()].find((w) => w.className.toLowerCase() === 'shell_traywnd');
		if (!tray) return;

		const sw = this.screenWidth;
		const sh = this.screenHeight;
		const trayH = this.getDefaultTaskbarHeight();
		const workH = Math.max(120, sh - trayH);
		let changed = false;

		// 1. Ensure Progman desktop + SHELLDLL_DefView + SysListView32 exist and fill the screen.
		let progman = [...this.windows.values()].find((w) => w.className.toLowerCase() === 'progman');
		if (!progman) {
			const hwndProg = this.nextHwnd;
			this.nextHwnd += 4;
			const surf = createSurface(sw, sh, 0x0080_8000);
			this.paintWallpaperSurface(surf);
			progman = {
				hwnd: hwndProg,
				parentHwnd: 0,
				className: 'Progman',
				isStandardControl: false,
				text: 'Program Manager',
				x: 0,
				y: 0,
				width: sw,
				height: sh,
				style: WS_POPUP | WS_VISIBLE | 0x0200_0000 /* WS_CLIPCHILDREN */,
				exStyle: 0,
				controlId: 0,
				visible: true,
				enabled: true,
				wndProc: 0,
				hMenu: 0,
				framebuffer: surf.rgba,
				surface: surf,
				dirty: true,
				needsPaint: false,
				userData: 0,
				checkedState: 0,
				extraBytes: new Map(),
				hasExplicitSize: true,
			};
			this.windows.set(hwndProg, progman);
			changed = true;
		} else if (progman.width < sw || progman.height < sh || !progman.visible) {
			progman.visible = true;
			progman.style |= WS_VISIBLE;
			this.resizeWindowSurface(progman, 0, 0, sw, sh);
			this.paintWallpaperSurface(progman.surface);
			progman.dirty = true;
			changed = true;
		}

		let defView = [...this.windows.values()].find(
			(w) => w.parentHwnd === progman!.hwnd && w.className.toLowerCase() === 'shelldll_defview',
		);
		if (!defView) {
			const hwndDef = this.nextHwnd;
			this.nextHwnd += 4;
			const surf = createSurface(sw, workH, 0x0080_8000);
			defView = {
				hwnd: hwndDef,
				parentHwnd: progman.hwnd,
				className: 'SHELLDLL_DefView',
				isStandardControl: false,
				text: '',
				x: 0,
				y: 0,
				width: sw,
				height: workH,
				style: WS_CHILD | WS_VISIBLE | 0x0200_0000 /* WS_CLIPCHILDREN */,
				exStyle: 0,
				controlId: 0,
				visible: true,
				enabled: true,
				wndProc: 0,
				hMenu: 0,
				framebuffer: surf.rgba,
				surface: surf,
				dirty: true,
				needsPaint: false,
				userData: 0,
				checkedState: 0,
				extraBytes: new Map(),
				hasExplicitSize: true,
			};
			this.windows.set(hwndDef, defView);
			changed = true;
		}

		let folderView = [...this.windows.values()].find(
			(w) => w.parentHwnd === defView!.hwnd && w.className.toLowerCase() === 'syslistview32',
		);
		if (!folderView) {
			const hwndLv = this.nextHwnd;
			this.nextHwnd += 4;
			const surf = createSurface(sw, workH, 0x0080_8000);
			const isModern = this.compatProfile === 'win81' || this.compatProfile === 'win10' || this.compatProfile === 'win11';
			const isWin7 = this.compatProfile === 'win7';
			const desktopItems = isModern
				? ['This PC', 'Documents', 'Recycle Bin', 'Network']
				: isWin7
					? ['Computer', 'Documents', 'Recycle Bin', 'Network']
					: ['My Computer', 'My Documents', 'Recycle Bin', 'Internet Explorer'];
			folderView = {
				hwnd: hwndLv,
				parentHwnd: defView.hwnd,
				className: 'SysListView32',
				isStandardControl: true,
				text: 'FolderView',
				x: 0,
				y: 0,
				width: sw,
				height: workH,
				style: WS_CHILD | WS_VISIBLE,
				exStyle: 0,
				controlId: 1,
				visible: true,
				enabled: true,
				wndProc: 0,
				hMenu: 0,
				framebuffer: surf.rgba,
				surface: surf,
				dirty: true,
				needsPaint: false,
				userData: 0,
				checkedState: 0,
				extraBytes: new Map(),
				listItems: desktopItems,
				hasExplicitSize: true,
			};
			this.windows.set(hwndLv, folderView);
			changed = true;
		}

		// 2. Ensure Shell_TrayWnd is docked cleanly at the bottom with authentic height and painted pixels.
		const trayBadGeom =
			tray.height < 24 ||
			tray.height > 80 ||
			tray.width < sw - 16 ||
			tray.y < sh - trayH - 8 ||
			tray.y > sh - 16;
		if (trayBadGeom || !tray.visible) {
			tray.visible = true;
			tray.style |= WS_VISIBLE;
			this.resizeWindowSurface(tray, 0, sh - trayH, sw, trayH);
			changed = true;
		}
		if (this.countNonUniformPixels(tray.framebuffer) === 0) {
			this.paintShellTaskbarSurface(tray);
			changed = true;
		}

		// 3. Ensure Start button, TrayNotifyWnd, TrayClockWClass, and MSTaskSwWClass have clean geometry and pixels.
		const startBtn = [...this.windows.values()].find(
			(w) => w.className.toLowerCase() === 'start' || (w.className.toLowerCase() === 'button' && w.parentHwnd === tray.hwnd),
		);
		const isClassic =
			this.compatProfile === 'win95' ||
			this.compatProfile === 'win98' ||
			this.compatProfile === 'winme' ||
			this.compatProfile === 'winnt4' ||
			this.compatProfile === 'win2k';
		const startW = isClassic ? 58 : this.compatProfile === 'winxp' ? 96 : trayH;
		const startH = isClassic ? Math.max(22, trayH - 6) : trayH;
		if (startBtn) {
			if (startBtn.width < 32 || startBtn.height < 20 || startBtn.height > trayH) {
				startBtn.visible = true;
				startBtn.style |= WS_VISIBLE;
				this.resizeWindowSurface(startBtn, isClassic ? 2 : 0, isClassic ? 3 : 0, startW, startH);
				changed = true;
			}
			// Clean corrupted MUI placeholder strings on Win8.1/10/11 Start buttons
			if (!isClassic && this.compatProfile !== 'winxp' && startBtn.text && !/^[A-Za-z ]+$/.test(startBtn.text)) {
				startBtn.text = 'Start';
			} else if (isClassic && !startBtn.text) {
				startBtn.text = 'Start';
			}
			if (this.countNonUniformPixels(startBtn.framebuffer) === 0) {
				this.paintStartButtonSurface(startBtn);
				changed = true;
			}
		}

		const notify = [...this.windows.values()].find((w) => w.className.toLowerCase() === 'traynotifywnd');
		const notifyW = 92;
		if (notify) {
			if (notify.width < 48 || notify.height < 20 || notify.height > trayH || notify.x + notify.width > sw + 4) {
				notify.visible = true;
				notify.style |= WS_VISIBLE;
				this.resizeWindowSurface(notify, sw - notifyW, isClassic ? 2 : 0, notifyW, isClassic ? trayH - 4 : trayH);
				changed = true;
			}
			const clock = [...this.windows.values()].find((w) => w.className.toLowerCase() === 'trayclockwclass');
			if (clock) {
				if (clock.width < 40 || clock.height < 16 || clock.height > trayH) {
					clock.visible = true;
					clock.style |= WS_VISIBLE;
					const cw = Math.max(68, notify.width - 8);
					const ch = Math.max(18, notify.height - 2);
					this.resizeWindowSurface(clock, Math.max(2, notify.width - cw - 2), 1, cw, ch);
					changed = true;
				}
				if (!clock.text || !clock.text.trim()) {
					clock.text = this.formatLiveShellClock();
				}
				if (this.countNonUniformPixels(clock.framebuffer) === 0) {
					this.paintShellClockSurface(clock);
					changed = true;
				}
			}
		}

		const taskSw = [...this.windows.values()].find((w) => w.className.toLowerCase() === 'mstaskswwclass');
		if (taskSw && (taskSw.width < 64 || taskSw.height < 18 || taskSw.height > trayH)) {
			const bandX = startW + 6;
			const bandW = Math.max(100, sw - bandX - notifyW - 6);
			taskSw.visible = true;
			taskSw.style |= WS_VISIBLE;
			this.resizeWindowSurface(taskSw, bandX, isClassic ? 2 : 0, bandW, isClassic ? trayH - 4 : trayH);
			changed = true;
		}

		if (changed) {
			this.emitWindowTree();
		}
	}

	private fillVerticalGradient(
		surf: GdiSurface,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		stops: ReadonlyArray<readonly [number, number, number, number]>,
		alpha = 255,
	): void {
		const left = Math.max(0, x0 | 0);
		const top = Math.max(0, y0 | 0);
		const right = Math.min(surf.width, x1 | 0);
		const bottom = Math.min(surf.height, y1 | 0);
		const span = Math.max(1, bottom - top - 1);
		const rgba = surf.rgba;
		const sw = surf.width;
		for (let y = top; y < bottom; y++) {
			const t = (y - top) / span;
			let s0 = stops[0];
			let s1 = stops[stops.length - 1];
			for (let i = 0; i < stops.length - 1; i++) {
				if (t >= stops[i][0] && t <= stops[i + 1][0]) {
					s0 = stops[i];
					s1 = stops[i + 1];
					break;
				}
			}
			const localT = s1[0] > s0[0] ? (t - s0[0]) / (s1[0] - s0[0]) : 0;
			const r = Math.round(s0[1] + (s1[1] - s0[1]) * localT);
			const g = Math.round(s0[2] + (s1[2] - s0[2]) * localT);
			const b = Math.round(s0[3] + (s1[3] - s0[3]) * localT);
			let off = (y * sw + left) * 4;
			for (let x = left; x < right; x++) {
				rgba[off] = r;
				rgba[off + 1] = g;
				rgba[off + 2] = b;
				rgba[off + 3] = alpha;
				off += 4;
			}
		}
	}

	private paintShellTaskbarSurface(tray: GuestWindow): void {
		const w = tray.width;
		const h = tray.height;
		const profile = this.compatProfile;
		const surf = tray.surface;
		if (profile === 'winxp') {
			// Authentic XP Luna royal-blue glossy 5-stop gradient
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x4d, 0x95, 0xff],
				[0.12, 0x24, 0x5e, 0xdb],
				[0.5, 0x1f, 0x55, 0xc8],
				[0.86, 0x24, 0x5e, 0xdb],
				[1.0, 0x16, 0x3b, 0x99],
			]);
		} else if (profile === 'win7') {
			// Authentic Win7 Aero Glass glossy sapphire gradient with top specular line
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x9e, 0xc8, 0xf0],
				[0.04, 0x4b, 0x7b, 0xb0],
				[0.48, 0x1d, 0x45, 0x75],
				[0.52, 0x13, 0x32, 0x59],
				[1.0, 0x1d, 0x48, 0x7a],
			]);
			// Glass Show Desktop pill on far right
			if (w > 24) {
				this.fillVerticalGradient(surf, w - 15, 1, w - 1, h - 1, [
					[0.0, 0x86, 0xb6, 0xe4],
					[0.5, 0x35, 0x62, 0x95],
					[1.0, 0x23, 0x4b, 0x78],
				]);
			}
		} else if (profile === 'win81' || profile === 'win10') {
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x3a, 0x3a, 0x3a],
				[0.03, 0x18, 0x18, 0x18],
				[1.0, 0x12, 0x12, 0x12],
			]);
		} else if (profile === 'win11') {
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x44, 0x48, 0x52],
				[0.03, 0x20, 0x22, 0x28],
				[1.0, 0x1b, 0x1d, 0x22],
			]);
		} else {
			// Classic Win95/98/ME/NT4/2k beveled gray taskbar
			const hdc = this.gdi.createWindowDc(tray.hwnd, surf);
			const bg = this.gdi.getSysColor(15);
			const br = this.gdi.createSolidBrush(bg);
			this.gdi.fillRect(hdc, 0, 0, w, h, br);
			this.gdi.deleteObject(br);
			const hi = this.gdi.createSolidBrush(0x00ff_ffff);
			this.gdi.fillRect(hdc, 0, 0, w, 1, hi);
			this.gdi.deleteObject(hi);
			const hi2 = this.gdi.createSolidBrush(0x00df_dfdf);
			this.gdi.fillRect(hdc, 0, 1, w, 2, hi2);
			this.gdi.deleteObject(hi2);
			this.gdi.deleteDc(hdc);
		}
		tray.dirty = true;
		tray.needsPaint = false;
	}

	private paintStartButtonSurface(btn: GuestWindow): void {
		const w = btn.width;
		const h = btn.height;
		const profile = this.compatProfile;
		const surf = btn.surface;
		if (profile === 'winxp') {
			// Authentic XP Luna curved green glossy pill
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x73, 0xcf, 0x6f],
				[0.14, 0x48, 0xb0, 0x45],
				[0.52, 0x36, 0x99, 0x36],
				[0.88, 0x28, 0x7e, 0x28],
				[1.0, 0x1c, 0x5c, 0x1c],
			]);
			// Taper top-right and bottom-right corners to blend into Luna blue bar
			const rgba = surf.rgba;
			const cut = Math.min(8, Math.floor(h / 3));
			for (let y = 0; y < h; y++) {
				const dy = y < cut ? cut - y : y >= h - cut ? y - (h - cut) + 1 : 0;
				const trim = Math.floor((dy * dy) / Math.max(1, cut));
				for (let x = Math.max(0, w - trim); x < w; x++) {
					const off = (y * surf.width + x) * 4;
					rgba[off] = 0x24;
					rgba[off + 1] = 0x5e;
					rgba[off + 2] = 0xdb;
					rgba[off + 3] = 255;
				}
			}
		} else if (profile === 'win7') {
			// Authentic Win7 Aero Glass circular glowing Start Orb
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x4b, 0x7b, 0xb0],
				[0.5, 0x1d, 0x45, 0x75],
				[1.0, 0x1d, 0x48, 0x7a],
			]);
			const cx = w / 2;
			const cy = h / 2;
			const rad = Math.min(w, h) * 0.44;
			const rgba = surf.rgba;
			for (let y = 0; y < h; y++) {
				for (let x = 0; x < w; x++) {
					const dx = x + 0.5 - cx;
					const dy = y + 0.5 - cy;
					const d = Math.hypot(dx, dy);
					if (d <= rad) {
						const norm = d / rad;
						const upperGloss = dy < 0 ? Math.max(0, 1 - Math.abs(dy + rad * 0.45) / (rad * 0.6)) : 0;
						const lowerGlow = dy > 0 ? Math.max(0, 1 - norm) * 0.55 : 0;
						const r = Math.min(255, Math.round(18 + upperGloss * 135 + lowerGlow * 50));
						const g = Math.min(255, Math.round(92 + upperGloss * 130 + lowerGlow * 120));
						const b = Math.min(255, Math.round(168 + upperGloss * 85 + lowerGlow * 80));
						const off = (y * surf.width + x) * 4;
						rgba[off] = r;
						rgba[off + 1] = g;
						rgba[off + 2] = b;
						rgba[off + 3] = 255;
					}
				}
			}
		} else if (profile === 'win81' || profile === 'win10') {
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x3a, 0x3a, 0x3a],
				[0.03, 0x18, 0x18, 0x18],
				[1.0, 0x12, 0x12, 0x12],
			]);
		} else if (profile === 'win11') {
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x44, 0x48, 0x52],
				[0.03, 0x20, 0x22, 0x28],
				[1.0, 0x1b, 0x1d, 0x22],
			]);
		} else {
			// Classic 3D raised Start button
			const hdc0 = this.gdi.createWindowDc(btn.hwnd, surf);
			const br = this.gdi.createSolidBrush(this.gdi.getSysColor(15));
			this.gdi.fillRect(hdc0, 0, 0, w, h, br);
			this.gdi.deleteObject(br);
			this.gdi.drawFrameControl(hdc0, { left: 0, top: 0, right: w, bottom: h }, 4, 0x0010);
			this.gdi.deleteDc(hdc0);
		}
		const hdc = this.gdi.createWindowDc(btn.hwnd, surf);
		// 4-pane Windows logo
		const modernLogo = profile === 'win81' || profile === 'win10' || profile === 'win11';
		const fx = modernLogo || profile === 'win7' ? Math.max(4, Math.floor((w - 14) / 2)) : 6;
		const fy = Math.max(2, Math.floor((h - 14) / 2));
		const panes: Array<[number, number, number]> = modernLogo
			? [
					[0, 0, profile === 'win11' ? 0x00ff_cd60 : 0x00ff_ffff],
					[7, 0, profile === 'win11' ? 0x00ff_b438 : 0x00ff_ffff],
					[0, 7, profile === 'win11' ? 0x00ea_9a1c : 0x00ff_ffff],
					[7, 7, profile === 'win11' ? 0x00d4_7800 : 0x00ff_ffff],
				]
			: [
					[0, 0, 0x0024_3cf2],
					[7, 0, 0x0000_ba7f],
					[0, 7, 0x00ef_a400],
					[7, 7, 0x0000_b9ff],
				];
		for (const [dx, dy, col] of panes) {
			const pb = this.gdi.createSolidBrush(col);
			this.gdi.fillRect(hdc, fx + dx, fy + dy, fx + dx + 6, fy + dy + 6, pb);
			this.gdi.deleteObject(pb);
		}
		if (!modernLogo && profile !== 'win7') {
			const dc = this.gdi.getDc(hdc);
			if (dc) {
				dc.bkMode = 1;
				dc.textColor = profile === 'winxp' ? 0x00ff_ffff : 0x0000_0000;
			}
			const ty = Math.max(2, Math.floor((h - 12) / 2));
			this.gdi.textOut(hdc, fx + 18, ty, profile === 'winxp' ? 'start' : 'Start');
		}
		this.gdi.deleteDc(hdc);
		btn.dirty = true;
		btn.needsPaint = false;
	}

	private paintShellClockSurface(clock: GuestWindow): void {
		const w = clock.width;
		const h = clock.height;
		const profile = this.compatProfile;
		const surf = clock.surface;
		const isDark =
			profile === 'winxp' ||
			profile === 'win7' ||
			profile === 'win81' ||
			profile === 'win10' ||
			profile === 'win11';
		if (profile === 'winxp') {
			// Authentic XP Luna bright cyan-blue notification tray gradient
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x26, 0xb5, 0xff],
				[0.14, 0x11, 0x94, 0xf2],
				[0.55, 0x0f, 0x86, 0xe8],
				[1.0, 0x0a, 0x67, 0xc2],
			]);
		} else if (profile === 'win7') {
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x4b, 0x7b, 0xb0],
				[0.5, 0x1d, 0x45, 0x75],
				[1.0, 0x1d, 0x48, 0x7a],
			]);
		} else if (profile === 'win81' || profile === 'win10') {
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x18, 0x18, 0x18],
				[1.0, 0x12, 0x12, 0x12],
			]);
		} else if (profile === 'win11') {
			this.fillVerticalGradient(surf, 0, 0, w, h, [
				[0.0, 0x20, 0x22, 0x28],
				[1.0, 0x1b, 0x1d, 0x22],
			]);
		} else {
			// Classic 3D sunken system tray well
			const hdc0 = this.gdi.createWindowDc(clock.hwnd, surf);
			const br = this.gdi.createSolidBrush(this.gdi.getSysColor(15));
			this.gdi.fillRect(hdc0, 0, 0, w, h, br);
			this.gdi.deleteObject(br);
			const sh = this.gdi.createSolidBrush(0x0080_8080);
			this.gdi.fillRect(hdc0, 0, 0, w, 1, sh);
			this.gdi.fillRect(hdc0, 0, 0, 1, h, sh);
			this.gdi.deleteObject(sh);
			const hi = this.gdi.createSolidBrush(0x00ff_ffff);
			this.gdi.fillRect(hdc0, 0, Math.max(0, h - 1), w, h, hi);
			this.gdi.fillRect(hdc0, Math.max(0, w - 1), 0, w, h, hi);
			this.gdi.deleteObject(hi);
			this.gdi.deleteDc(hdc0);
		}
		const hdc = this.gdi.createWindowDc(clock.hwnd, surf);
		const dc = this.gdi.getDc(hdc);
		if (dc) {
			dc.bkMode = 1;
			dc.textColor = isDark ? 0x00ff_ffff : 0x0000_0000;
		}
		const label = clock.text || this.formatLiveShellClock();
		this.gdi.textOut(hdc, 6, Math.max(2, Math.floor((h - 12) / 2)), label);
		this.gdi.deleteDc(hdc);
		clock.dirty = true;
		clock.needsPaint = false;
	}

	private openShellContextMenu(kind: 'desktop' | 'taskbar' | 'start', ownerHwnd: number, screenX: number, screenY: number): void {
		const isModern = this.compatProfile === 'win81' || this.compatProfile === 'win10' || this.compatProfile === 'win11';
		const MF_SEPARATOR = 0x0800;
		const MF_CHECKED = 0x0008;
		let items: Win32MenuItemSnapshot[];
		if (kind === 'desktop') {
			items = [
				{ id: 0xf101, text: 'View', flags: 0 },
				{ id: 0xf102, text: 'Sort by', flags: 0 },
				{ id: 0xf103, text: 'Refresh', flags: 0 },
				{ id: 0, text: '', flags: MF_SEPARATOR },
				{ id: 0xf104, text: 'New Folder', flags: 0 },
				{ id: 0, text: '', flags: MF_SEPARATOR },
				{ id: 0xf105, text: isModern ? 'Display settings' : 'Properties', flags: 0 },
			];
		} else if (kind === 'taskbar') {
			items = [
				{ id: 0xf110, text: 'Toolbars', flags: 0 },
				{ id: 0xf111, text: 'Cascade windows', flags: 0 },
				{ id: 0, text: '', flags: MF_SEPARATOR },
				{ id: 0xf112, text: 'Task Manager', flags: 0 },
				{ id: 0xf113, text: 'Lock the taskbar', flags: MF_CHECKED },
				{ id: 0xf114, text: isModern ? 'Taskbar settings' : 'Properties', flags: 0 },
			];
		} else {
			items = [
				{ id: 0xf120, text: 'Programs', flags: 0 },
				{ id: 0xf121, text: 'Notepad', flags: 0 },
				{ id: 0xf122, text: 'Calculator', flags: 0 },
				{ id: 0xf123, text: 'Command Prompt', flags: 0 },
				{ id: 0, text: '', flags: MF_SEPARATOR },
				{ id: 0xf124, text: 'Run...', flags: 0 },
				{ id: 0, text: '', flags: MF_SEPARATOR },
				{ id: 0xf125, text: 'Shut Down...', flags: 0 },
			];
		}
		this.activeContextMenu = {
			id: this.nextContextMenuId++,
			hwnd: ownerHwnd,
			screenX: Math.max(0, Math.min(this.screenWidth - 160, screenX)),
			screenY: Math.max(0, Math.min(this.screenHeight - 160, screenY)),
			menu: { hmenu: 0x0002_f100, items },
		};
		this.emitWindowTree();
	}

	private handleShellMenuCommand(cmdId: number): boolean {
		if (cmdId < 0xf101 || cmdId > 0xf12f) return false;
		this.activeContextMenu = null;
		if (cmdId === 0xf103) {
			// Refresh desktop + taskbar
			this.ensureShellDesktopAndTaskbar();
		} else if (cmdId === 0xf112) {
			this.callbacks.onShellExecute?.({ verb: 'open', file: 'taskmgr.exe', parameters: '', directory: '', showCmd: 1 });
		} else if (cmdId === 0xf121) {
			this.callbacks.onShellExecute?.({ verb: 'open', file: 'notepad.exe', parameters: '', directory: '', showCmd: 1 });
		} else if (cmdId === 0xf122) {
			this.callbacks.onShellExecute?.({ verb: 'open', file: 'calc.exe', parameters: '', directory: '', showCmd: 1 });
		} else if (cmdId === 0xf123) {
			this.callbacks.onShellExecute?.({ verb: 'open', file: 'cmd.exe', parameters: '', directory: '', showCmd: 1 });
		} else if (cmdId === 0xf124) {
			void this.callbacks.onRunFileDialog?.({
				title: 'Run',
				prompt: 'Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.',
				workingDir: 'C:\\Windows',
				flags: 0,
			});
		} else if (cmdId === 0xf125) {
			this.exitCode = 0;
			this.exited = true;
			this.notifyProcessExit(0, 'post-quit');
		}
		this.emitWindowTree();
		return true;
	}

	// =========================================================================
	// comctl32.dll
	// =========================================================================
	private sliceToolbarSurfaceToIcons(
		surface: GdiSurface,
		dxBitmap: number,
		dyBitmap: number,
		nBitmaps: number,
		maskColor: number | null,
		mapBtnFaceTransparent: boolean,
	): string[] {
		const iconW = Math.max(1, dxBitmap > 0 ? dxBitmap : 16);
		const iconH = Math.max(1, dyBitmap > 0 ? Math.min(dyBitmap, surface.height) : surface.height);
		const maxSlots = Math.floor(surface.width / iconW);
		const count = nBitmaps > 0 ? Math.min(nBitmaps, Math.max(1, maxSlots)) : Math.max(1, maxSlots);
		const btnFace = this.gdi.getSysColor(15);
		// Auto-detect magenta transparency key on 24/32-bit strips if top-left pixel is RGB(255,0,255).
		let effectiveMask = maskColor;
		if (effectiveMask === null && surface.width > 0 && surface.height > 0) {
			const c0 = (surface.rgba[0] | (surface.rgba[1] << 8) | (surface.rgba[2] << 16)) & 0x00ff_ffff;
			if (c0 === 0x00ff_00ff) {
				effectiveMask = 0x00ff_00ff;
			}
		}
		const icons: string[] = [];
		for (let i = 0; i < count; i++) {
			const sx = i * iconW;
			if (sx >= surface.width) break;
			icons.push(
				rgbaSliceToPngDataUrl(
					surface.rgba,
					surface.width,
					surface.height,
					sx,
					0,
					iconW,
					iconH,
					effectiveMask,
					mapBtnFaceTransparent,
					btnFace,
				),
			);
		}
		return icons;
	}

	private loadToolbarBitmapIcons(
		hBMInst: number,
		wBMID: number,
		dxBitmap: number,
		dyBitmap: number,
		nBitmaps: number,
	): string[] {
		const inst = hBMInst >>> 0;
		const id = wBMID >>> 0;
		if (inst === 0xffff_ffff) {
			// HINST_COMMCTRL standard bitmaps
			if (id === 0 || id === 1) return [...COMCTL32_STD_TOOLBAR_ICONS];
			if (id === 4 || id === 5) return [...COMCTL32_VIEW_TOOLBAR_ICONS];
			if (id === 8 || id === 9) return [...COMCTL32_HIST_TOOLBAR_ICONS];
			return [...COMCTL32_STD_TOOLBAR_ICONS];
		}
		if (inst === 0) {
			// wBMID is an HBITMAP handle
			const obj = this.gdi.getObject(id);
			if (obj && obj.kind === 'bitmap' && obj.surface.width > 0 && obj.surface.height > 0) {
				return this.sliceToolbarSurfaceToIcons(obj.surface, dxBitmap, dyBitmap, nBitmaps, null, true);
			}
			return [];
		}
		const res =
			this.moduleLookup?.findResource?.(inst, RT_BITMAP, id & 0xffff) ??
			(inst !== this.mainModuleBase
				? this.moduleLookup?.findResource?.(this.mainModuleBase, RT_BITMAP, id & 0xffff)
				: null);
		const surface = res ? this.gdi.decodeDibBytes(res.data) : null;
		if (surface && surface.width > 0 && surface.height > 0) {
			return this.sliceToolbarSurfaceToIcons(surface, dxBitmap, dyBitmap, nBitmaps, null, true);
		}
		return [];
	}

	private extractImageListIcons(himl: number): string[] {
		const list = this.imageLists.get(himl >>> 0);
		if (!list) return [];
		const btnFace = this.gdi.getSysColor(15);
		const out: string[] = [];
		for (const entry of list.images) {
			if (entry.hIcon) {
				const url = this.iconUrls.get(entry.hIcon);
				if (url) {
					out.push(url);
					continue;
				}
			}
			const obj = entry.hBitmap ? this.gdi.getObject(entry.hBitmap) : null;
			if (obj && obj.kind === 'bitmap' && obj.surface.width > 0 && obj.surface.height > 0) {
				let maskColor: number | null = null;
				if (entry.maskColor === 0xff00_0000) {
					// CLR_DEFAULT: top-left pixel of the bitmap strip
					maskColor = (obj.surface.rgba[0] | (obj.surface.rgba[1] << 8) | (obj.surface.rgba[2] << 16)) & 0x00ff_ffff;
				} else if (entry.maskColor !== 0xffff_ffff) {
					maskColor = entry.maskColor & 0x00ff_ffff;
				}
				out.push(
					rgbaSliceToPngDataUrl(
						obj.surface.rgba,
						obj.surface.width,
						obj.surface.height,
						entry.srcX,
						0,
						list.cx,
						list.cy,
						maskColor,
						maskColor === null,
						btnFace,
					),
				);
			} else {
				out.push('');
			}
		}
		return out;
	}

	private dispatchComctl32(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'DllGetVersion': {
				const pdvi = this.readArg(cpu, 0);
				if (pdvi !== 0) {
					const cbSize = this.mem.readU32(pdvi);
					if (cbSize >= 20) {
						this.mem.writeU32(pdvi + 4, 5); // dwMajorVersion
						this.mem.writeU32(pdvi + 8, 82); // dwMinorVersion
						this.mem.writeU32(pdvi + 12, 2600); // dwBuildNumber
						this.mem.writeU32(pdvi + 16, 2); // DLLVER_PLATFORM_NT
					}
				}
				this.returnStdcall(cpu, 0, 1); // S_OK
				return;
			}
			case 'CreateToolbarEx': {
				// (hwnd, ws, wID, nBitmaps, hBMInst, wBMID, lpButtons, iNumButtons, dxButton, dyButton, dxBitmap, dyBitmap, uStructSize)
				const hwndParent = this.readArg(cpu, 0);
				const ws = this.readArg(cpu, 1);
				const wID = this.readArg(cpu, 2);
				const nBitmaps = this.readArg(cpu, 3) | 0;
				const hBMInst = this.readArg(cpu, 4) >>> 0;
				const wBMID = this.readArg(cpu, 5) >>> 0;
				const lpButtons = this.readArg(cpu, 6);
				const iNumButtons = Math.max(0, Math.min(64, this.readArg(cpu, 7) | 0));
				const dxButton = (this.readArg(cpu, 8) | 0) || 24;
				const dyButton = (this.readArg(cpu, 9) | 0) || 22;
				const dxBitmap = (this.readArg(cpu, 10) | 0) || 16;
				const dyBitmap = (this.readArg(cpu, 11) | 0) || 15;
				const uStructSize = Math.max(20, this.readArg(cpu, 12) | 0);
				const tbHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const parentWin = this.windows.get(hwndParent);
				const tbW = parentWin ? parentWin.width : 320;
				const tbH = Math.max(16, dyButton + 8);
				const toolbarIcons = this.loadToolbarBitmapIcons(hBMInst, wBMID, dxBitmap, dyBitmap, nBitmaps);
				const toolbarButtons: Win32ToolbarButtonSnapshot[] = [];
				if (lpButtons !== 0 && iNumButtons > 0) {
					for (let i = 0; i < iNumButtons; i++) {
						const off = (lpButtons + i * uStructSize) >>> 0;
						const bitmapIndex = this.mem.readI32(off + 0);
						const id = this.mem.readI32(off + 4);
						const state = this.mem.readU8(off + 8);
						const style = this.mem.readU8(off + 9);
						const iString = this.mem.readU32(off + 16);
						let text = '';
						if (iString > 0xffff && iString < 0x7fff_0000) {
							text = this.readStr(iString, false, 64);
						}
						toolbarButtons.push({ id, text, bitmapIndex, style, state });
					}
				}
				const surface = createSurface(tbW, tbH, this.gdi.getSysColor(15));
				this.windows.set(tbHwnd, {
					hwnd: tbHwnd,
					parentHwnd: hwndParent,
					className: 'ToolbarWindow32',
					isStandardControl: true,
					text: '',
					x: 0,
					y: 0,
					width: tbW,
					height: tbH,
					style: ws | WS_CHILD | WS_VISIBLE,
					exStyle: 0,
					controlId: wID,
					visible: true,
					enabled: true,
					wndProc: 0,
					hMenu: 0,
					framebuffer: surface.rgba,
					surface,
					dirty: false,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
					toolbarButtons,
					toolbarIcons,
					toolbarStrings: [],
					toolbarBitmapWidth: dxBitmap,
					toolbarBitmapHeight: dyBitmap,
					toolbarButtonWidth: dxButton,
					toolbarButtonHeight: dyButton,
					toolbarButtonStructSize: uStructSize,
				});
				this.emitWindowTree();
				this.returnStdcall(cpu, tbHwnd, 13);
				return;
			}

			case 'InitCommonControls':
			case 'Ordinal#17': {
				this.returnStdcall(cpu, 0, 0);
				return;
			}

			case 'Ordinal#2': {
				// MenuHelp(uMsg, wParam, lParam, hMainMenu, hInst, hwndStatus, lpwIDs)
				this.returnStdcall(cpu, 0, 7);
				return;
			}

			case 'Ordinal#6':
			case 'CreateStatusWindowA':
			case 'CreateStatusWindowW': {
				// (style, lpszText, hwndParent, wID)
				const style = this.readArg(cpu, 0);
				const text = this.readStr(this.readArg(cpu, 1), fn === 'CreateStatusWindowW');
				const hwndParent = this.readArg(cpu, 2);
				const wID = this.readArg(cpu, 3);
				const sbHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const parentWin = this.windows.get(hwndParent);
				const sbW = parentWin ? parentWin.width : 320;
				const sbH = 22;
				const surface = createSurface(sbW, sbH, this.gdi.getSysColor(15));
				this.windows.set(sbHwnd, {
					hwnd: sbHwnd,
					parentHwnd: hwndParent,
					className: 'msctls_statusbar32',
					isStandardControl: true,
					text,
					x: 0,
					y: parentWin ? Math.max(0, parentWin.height - sbH) : 0,
					width: sbW,
					height: sbH,
					style: style | WS_CHILD | WS_VISIBLE,
					exStyle: 0,
					controlId: wID,
					visible: true,
					enabled: true,
					wndProc: 0,
					hMenu: 0,
					framebuffer: surface.rgba,
					surface,
					dirty: false,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
				});
				this.emitWindowTree();
				this.returnStdcall(cpu, sbHwnd, 4);
				return;
			}

			case 'Ordinal#8':
			case 'CreateMappedBitmap': {
				// CreateMappedBitmap(hInstance, idBitmap, wFlags, lpColorMap, iNumMaps)
				const hInst = this.readArg(cpu, 0) || this.mainModuleBase;
				const idBitmap = this.readArg(cpu, 1);
				const lpColorMap = this.readArg(cpu, 3);
				const iNumMaps = Math.max(0, Math.min(256, this.readArg(cpu, 4) | 0));
				const res = this.moduleLookup?.findResource?.(hInst, RT_BITMAP, idBitmap & 0xffff);
				const surface = res ? this.gdi.decodeDibBytes(res.data) : null;
				if (surface) {
					const map = new Map<number, number>([
						[0x0000_0000, this.gdi.getSysColor(18) & 0x00ff_ffff], // COLOR_BTNTEXT
						[0x0080_8080, this.gdi.getSysColor(16) & 0x00ff_ffff], // COLOR_BTNSHADOW
						[0x00c0_c0c0, this.gdi.getSysColor(15) & 0x00ff_ffff], // COLOR_BTNFACE
						[0x00ff_ffff, this.gdi.getSysColor(20) & 0x00ff_ffff], // COLOR_BTNHIGHLIGHT
					]);
					if (lpColorMap !== 0 && iNumMaps > 0) {
						for (let i = 0; i < iNumMaps; i++) {
							const from = this.mem.readU32((lpColorMap + i * 8) >>> 0) & 0x00ff_ffff;
							const to = this.mem.readU32((lpColorMap + i * 8 + 4) >>> 0) & 0x00ff_ffff;
							map.set(from, to);
						}
					}
					const u32 = new Uint32Array(surface.rgba.buffer, surface.rgba.byteOffset, surface.width * surface.height);
					for (let i = 0; i < u32.length; i++) {
						const mapped = map.get(u32[i] & 0x00ff_ffff);
						if (mapped !== undefined) {
							u32[i] = (mapped | 0xff00_0000) >>> 0;
						}
					}
					this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 5);
					return;
				}
				this.returnStdcall(cpu, this.gdi.createCompatibleBitmap(0, 16, 16), 5);
				return;
			}

			case 'ShowHideMenuCtl':
			case 'Ordinal#3': {
				// ShowHideMenuCtl(hWnd, uFlags, lpInfo)
				const hWnd = this.readArg(cpu, 0);
				const uFlags = this.readArg(cpu, 1) >>> 0;
				const lpInfo = this.readArg(cpu, 2);
				const win = this.windows.get(hWnd);
				let handled = 0;
				if (win && lpInfo !== 0) {
					let matchedCtrlId: number | null = null;
					for (let i = 2; i < 64; i += 2) {
						const menuId = this.mem.readU32((lpInfo + i * 4) >>> 0);
						const ctrlId = this.mem.readU32((lpInfo + (i + 1) * 4) >>> 0);
						if (menuId === 0 && ctrlId === 0) break;
						if (menuId === uFlags) {
							matchedCtrlId = ctrlId;
							break;
						}
					}
					if (matchedCtrlId === null && this.mem.readU32(lpInfo) === uFlags) {
						matchedCtrlId = this.mem.readU32(lpInfo + 4);
					}
					if (matchedCtrlId !== null) {
						const item = win.hMenu ? this.findMenuItem(win.hMenu, uFlags, false) : undefined;
						const nextVisible = item ? (item.flags & 0x0008) === 0 : true;
						if (item) {
							if (nextVisible) item.flags |= 0x0008; // MF_CHECKED
							else item.flags &= ~0x0008;
						}
						for (const child of this.windows.values()) {
							if (child.parentHwnd === hWnd && child.controlId === matchedCtrlId) {
								child.visible = nextVisible;
								if (nextVisible) child.style |= WS_VISIBLE;
								else child.style &= ~WS_VISIBLE;
								break;
							}
						}
						this.emitWindowTree();
						handled = 1;
					}
				}
				this.returnStdcall(cpu, handled, 3);
				return;
			}

			case 'GetEffectiveClientRect':
			case 'Ordinal#4': {
				// GetEffectiveClientRect(hWnd, lprc, lpInfo)
				const hWnd = this.readArg(cpu, 0);
				const lprc = this.readArg(cpu, 1);
				const lpInfo = this.readArg(cpu, 2);
				const win = this.windows.get(hWnd);
				if (lprc !== 0) {
					let left = 0;
					let top = 0;
					let right = win ? Math.max(0, win.width) : 640;
					let bottom = win ? Math.max(0, win.height) : 480;
					if (win && lpInfo !== 0) {
						// lpInfo starts with a 2-int header, followed by (menuId, controlId) pairs terminated by (0, 0).
						for (let i = 2; i < 64; i += 2) {
							const menuId = this.mem.readI32((lpInfo + i * 4) >>> 0);
							const ctrlId = this.mem.readI32((lpInfo + (i + 1) * 4) >>> 0);
							if (menuId === 0 && ctrlId === 0) break;
							for (const child of this.windows.values()) {
								if (child.parentHwnd === hWnd && child.controlId === ctrlId && child.visible) {
									if (child.y >= bottom / 2) {
										bottom = Math.max(top, Math.min(bottom, child.y));
									} else if (child.y <= top && child.height < bottom / 2) {
										top = Math.min(bottom, Math.max(top, child.y + child.height));
									}
									break;
								}
							}
						}
					}
					this.mem.writeU32(lprc + 0, left >>> 0);
					this.mem.writeU32(lprc + 4, top >>> 0);
					this.mem.writeU32(lprc + 8, right >>> 0);
					this.mem.writeU32(lprc + 12, bottom >>> 0);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'ImageList_CoCreateInstance': {
				const ppv = this.readArg(cpu, 3) >>> 0;
				if (ppv !== 0) this.mem.writeU32(ppv, 0);
				this.returnStdcall(cpu, 0x8000_4002, 4); // E_NOINTERFACE
				return;
			}

			case 'ImageList_Create': {
				const cx = Math.max(1, this.readArg(cpu, 0) | 0);
				const cy = Math.max(1, this.readArg(cpu, 1) | 0);
				const h = this.nextImageList;
				this.nextImageList += 4;
				this.imageLists.set(h, { cx, cy, bkColor: 0xffff_ffff, icons: [], images: [] });
				this.returnStdcall(cpu, h, 5);
				return;
			}

			case 'ImageList_Destroy': {
				this.imageLists.delete(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'ImageList_Remove': {
				const list = this.imageLists.get(this.readArg(cpu, 0));
				const idx = this.readArg(cpu, 1) | 0;
				if (list) {
					if (idx < 0) {
						list.icons.length = 0;
						list.images.length = 0;
					} else if (idx < list.images.length) {
						list.icons.splice(idx, 1);
						list.images.splice(idx, 1);
					}
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'ImageList_Add':
			case 'ImageList_AddMasked': {
				const himl = this.readArg(cpu, 0);
				const hbmImage = this.readArg(cpu, 1);
				const maskArg = this.readArg(cpu, 2);
				const list = this.imageLists.get(himl);
				if (!list) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				const startIdx = list.images.length;
				const obj = this.gdi.getObject(hbmImage);
				const maskColor = fn === 'ImageList_AddMasked' ? maskArg >>> 0 : 0xffff_ffff;
				let count = 1;
				if (obj && obj.kind === 'bitmap' && list.cx > 0) {
					count = Math.max(1, Math.floor(obj.surface.width / list.cx));
				}
				for (let i = 0; i < count; i++) {
					list.icons.push(0);
					list.images.push({ hBitmap: hbmImage, srcX: i * list.cx, maskColor, hIcon: 0 });
				}
				this.returnStdcall(cpu, startIdx, 3);
				return;
			}

			case 'ImageList_ReplaceIcon': {
				const list = this.imageLists.get(this.readArg(cpu, 0));
				const idx = this.readArg(cpu, 1) | 0;
				const hicon = this.readArg(cpu, 2);
				if (!list) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				const entry = { hBitmap: this.iconBitmaps.get(hicon) ?? 0, srcX: 0, maskColor: 0xffff_ffff, hIcon: hicon };
				if (idx < 0 || idx >= list.images.length) {
					list.icons.push(hicon);
					list.images.push(entry);
					this.returnStdcall(cpu, list.images.length - 1, 3);
				} else {
					list.icons[idx] = hicon;
					list.images[idx] = entry;
					this.returnStdcall(cpu, idx, 3);
				}
				return;
			}

			case 'ImageList_Draw': {
				const ok = this.drawImageListItem(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2),
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					0,
					0,
					0xffff_ffff,
					this.readArg(cpu, 5),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 6);
				return;
			}

			case 'ImageList_DrawEx': {
				const ok = this.drawImageListItem(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2),
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7),
					this.readArg(cpu, 9),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 10);
				return;
			}

			case 'ImageList_LoadImageA':
			case 'ImageList_LoadImageW': {
				const hi = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpbmp = this.readArg(cpu, 1);
				const cxArg = this.readArg(cpu, 2) | 0;
				const crMask = this.readArg(cpu, 4) >>> 0;
				const name = this.readResIdOrName(lpbmp, fn === 'ImageList_LoadImageW');
				const res = this.moduleLookup?.findResource?.(hi, RT_BITMAP, name);
				const surf = res ? this.gdi.decodeDibBytes(res.data) : null;
				const cx = cxArg > 0 ? cxArg : surf ? Math.min(surf.width, surf.height) : 16;
				const cy = surf ? surf.height : cx;
				const h = this.nextImageList;
				this.nextImageList += 4;
				const images: Array<{ hBitmap: number; srcX: number; maskColor: number; hIcon: number }> = [];
				const icons: number[] = [];
				if (surf) {
					const hBmp = this.gdi.createBitmapFromSurface(surf, 32);
					const count = Math.max(1, Math.floor(surf.width / Math.max(1, cx)));
					for (let i = 0; i < count; i++) {
						icons.push(0);
						images.push({ hBitmap: hBmp, srcX: i * cx, maskColor: crMask, hIcon: 0 });
					}
				}
				this.imageLists.set(h, { cx, cy, bkColor: 0xffff_ffff, icons, images });
				this.returnStdcall(cpu, h, 7);
				return;
			}

			case 'ImageList_GetIconSize': {
				const list = this.imageLists.get(this.readArg(cpu, 0));
				const lpcx = this.readArg(cpu, 1);
				const lpcy = this.readArg(cpu, 2);
				if (list) {
					if (lpcx !== 0) this.mem.writeU32(lpcx, list.cx >>> 0);
					if (lpcy !== 0) this.mem.writeU32(lpcy, list.cy >>> 0);
					this.returnStdcall(cpu, 1, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'ImageList_GetImageCount': {
				const list = this.imageLists.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, list ? list.images.length : 0, 1);
				return;
			}

			case 'ImageList_GetIcon': {
				const list = this.imageLists.get(this.readArg(cpu, 0));
				const idx = this.readArg(cpu, 1) | 0;
				if (!list || idx < 0 || idx >= list.images.length) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				const item = list.images[idx];
				if (item.hIcon !== 0) {
					this.returnStdcall(cpu, item.hIcon, 3);
					return;
				}
				const hIcon = this.allocateIconHandle(`${WINXP_ICON_BASE_URL}/application-x-executable.png`);
				if (item.hBitmap !== 0) {
					const obj = this.gdi.getObject(item.hBitmap);
					if (obj && obj.kind === 'bitmap') {
						const sliceBmp = this.gdi.createBitmap(list.cx, list.cy, 1, 32);
						const srcDc = this.gdi.createCompatibleDc(0);
						const dstDc = this.gdi.createCompatibleDc(0);
						const prevSrc = this.gdi.selectObject(srcDc, item.hBitmap);
						const prevDst = this.gdi.selectObject(dstDc, sliceBmp);
						this.gdi.bitBlt(dstDc, 0, 0, list.cx, list.cy, srcDc, item.srcX, 0, 0x00cc_0020);
						this.gdi.selectObject(srcDc, prevSrc);
						this.gdi.selectObject(dstDc, prevDst);
						this.gdi.deleteDc(srcDc);
						this.gdi.deleteDc(dstDc);
						this.iconBitmaps.set(hIcon, sliceBmp);
					}
				}
				this.returnStdcall(cpu, hIcon, 3);
				return;
			}

			case '_TrackMouseEvent': {
				// Forward comctl32!_TrackMouseEvent to user32!TrackMouseEvent
				const lpEventTrack = this.readArg(cpu, 0);
				if (lpEventTrack === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const dwFlags = this.mem.readU32(lpEventTrack + 4);
				const hwndTrack = this.mem.readU32(lpEventTrack + 8);
				const dwHoverTime = this.mem.readU32(lpEventTrack + 12);
				if ((dwFlags & 0x4000_0000 /* TME_QUERY */) !== 0) {
					const existing = this.trackedMouseWindows.get(hwndTrack);
					this.mem.writeU32(lpEventTrack + 4, existing ? existing.flags >>> 0 : 0);
					this.mem.writeU32(lpEventTrack + 12, existing ? existing.hoverTime >>> 0 : 400);
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if ((dwFlags & 0x8000_0000 /* TME_CANCEL */) !== 0) {
					const existing = this.trackedMouseWindows.get(hwndTrack);
					if (existing) {
						existing.flags &= ~(dwFlags & 0x0000_ffff);
						if (existing.flags === 0) this.trackedMouseWindows.delete(hwndTrack);
					}
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				const hoverMs = dwHoverTime === 0 || dwHoverTime === 0xffff_ffff ? 400 : dwHoverTime;
				const existing = this.trackedMouseWindows.get(hwndTrack);
				this.trackedMouseWindows.set(hwndTrack, {
					flags: ((existing?.flags ?? 0) | (dwFlags & 0x0000_ffff)) >>> 0,
					hoverTime: hoverMs,
					lastMoveTime: Date.now(),
					hoverSent: false,
				});
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'ImageList_SetBkColor': {
				const list = this.imageLists.get(this.readArg(cpu, 0));
				const clr = this.readArg(cpu, 1);
				const prev = list ? list.bkColor : 0xffff_ffff;
				if (list) list.bkColor = clr;
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'ImageList_SetIconSize': {
				const list = this.imageLists.get(this.readArg(cpu, 0));
				if (list) {
					list.cx = this.readArg(cpu, 1) | 0;
					list.cy = this.readArg(cpu, 2) | 0;
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'Ordinal#236': {
				// Str_SetPtrW(LPWSTR *ppszCurrent, LPCWSTR pszNew)
				const ppsz = this.readArg(cpu, 0);
				const pszNew = this.readArg(cpu, 1);
				if (ppsz !== 0) {
					const old = this.mem.readU32(ppsz);
					if (old !== 0) this.mem.heapFree(old);
					if (pszNew !== 0) {
						const s = this.readStr(pszNew, true);
						const buf = this.mem.heapAlloc((s.length + 1) * 2, true);
						this.writeStr(buf, s, true, s.length + 1);
						this.mem.writeU32(ppsz, buf);
					} else {
						this.mem.writeU32(ppsz, 0);
					}
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'Ordinal#329': {
				// DPA_Destroy(hdpa)
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'Ordinal#334': {
				// DPA_InsertPtr(hdpa, i, p)
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'Ordinal#337': {
				// DPA_DeletePtr(hdpa, i)
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'Ordinal#338': {
				// DPA_DeleteAllPtrs(hdpa)
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'Ordinal#340': {
				// DPA_Sort(hdpa, pfnCompare, lParam)
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'Ordinal#384': {
				// comctl32 v6.10 per-monitor DPI / dialog scaling enable (HWND, BOOL) -> BOOL
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'Ordinal#358': {
				// StrChrW(pszStart, wMatch)
				const lpStr = this.readArg(cpu, 0);
				const match = this.readArg(cpu, 1) & 0xffff;
				let found = 0;
				if (lpStr !== 0) {
					for (let off = 0; off < 65536; off += 2) {
						const ch = this.mem.readU16(lpStr + off);
						if (ch === match) {
							found = (lpStr + off) >>> 0;
							break;
						}
						if (ch === 0) break;
					}
				}
				this.returnStdcall(cpu, found, 2);
				return;
			}

			case 'Ordinal#359': {
				// StrRChrW(pszStart, pszEnd, wMatch)
				const lpStart = this.readArg(cpu, 0);
				const lpEnd = this.readArg(cpu, 1);
				const match = this.readArg(cpu, 2) & 0xffff;
				let found = 0;
				if (lpStart !== 0) {
					for (let off = 0; off < 65536; off += 2) {
						const addr = (lpStart + off) >>> 0;
						if (lpEnd !== 0 && addr >= lpEnd) break;
						const ch = this.mem.readU16(addr);
						if (ch === match) found = addr;
						if (ch === 0) break;
					}
				}
				this.returnStdcall(cpu, found, 3);
				return;
			}

			case 'Ordinal#363':
			case 'Ordinal#365': {
				// StrStrW / StrStrIW
				const lpFirst = this.readArg(cpu, 0);
				const lpSrch = this.readArg(cpu, 1);
				let found = 0;
				if (lpFirst !== 0 && lpSrch !== 0) {
					const s1 = this.readStr(lpFirst, true);
					const s2 = this.readStr(lpSrch, true);
					const idx = fn === 'Ordinal#365'
						? s1.toLowerCase().indexOf(s2.toLowerCase())
						: s1.indexOf(s2);
					if (idx >= 0) found = (lpFirst + idx * 2) >>> 0;
				}
				this.returnStdcall(cpu, found, 2);
				return;
			}

			case 'InitCommonControlsEx': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'CreateStatusWindowA':
			case 'CreateStatusWindowW': {
				const style = this.readArg(cpu, 0);
				const lpszText = this.readArg(cpu, 1);
				const hwndParent = this.readArg(cpu, 2);
				const wID = this.readArg(cpu, 3);
				const text = this.readStr(lpszText, fn === 'CreateStatusWindowW');
				const parent = this.windows.get(hwndParent);
				const w = parent ? parent.width : 320;
				const h = 20;
				const y = parent ? Math.max(0, parent.height - h) : 0;
				const hwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const surface = createSurface(w, h, this.gdi.getSysColor(15));
				this.windows.set(hwnd, {
					hwnd,
					parentHwnd: hwndParent,
					className: 'msctls_statusbar32',
					isStandardControl: true,
					text,
					x: 0,
					y,
					width: w,
					height: h,
					style: style | WS_CHILD,
					exStyle: 0,
					controlId: wID,
					visible: (style & WS_VISIBLE) !== 0,
					enabled: true,
					wndProc: 0,
					hMenu: 0,
					framebuffer: surface.rgba,
					surface,
					dirty: true,
					needsPaint: true,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
				});
				this.emitWindowTree();
				this.returnStdcall(cpu, hwnd, 4);
				return;
			}

			case 'DrawStatusTextA':
			case 'DrawStatusTextW': {
				const hdc = this.readArg(cpu, 0);
				const lprc = this.readArg(cpu, 1);
				const text = this.readStr(this.readArg(cpu, 2), fn === 'DrawStatusTextW');
				if (lprc !== 0) {
					const r: GdiRect = {
						left: this.mem.readI32(lprc + 0),
						top: this.mem.readI32(lprc + 4),
						right: this.mem.readI32(lprc + 8),
						bottom: this.mem.readI32(lprc + 12),
					};
					this.gdi.drawText(hdc, text, r, DT_SINGLELINE | DT_VCENTER);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			default:
				if (
					tryDispatchExplorerDll(
						'comctl32.dll',
						fn,
						cpu,
						this.mem,
						this.boundReadArg,
						this.boundReturnStdcall,
					)
				) {
					return;
				}
				if (this.tryCatalogFallback(cpu, 'comctl32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'comctl32.dll', fn);
		}
	}

	// =========================================================================
	// ddraw.dll (src/nt/x86hle/directDraw.ts)
	// =========================================================================
	private directDrawRuntime: DirectDrawRuntime | null = null;

	private getDirectDraw(): DirectDrawRuntime {
		if (this.directDrawRuntime) return this.directDrawRuntime;
		const topLevel = (hwnd: number): GuestWindow | undefined => {
			const win = hwnd !== 0 ? this.windows.get(hwnd) : undefined;
			if (win) return win;
			for (const w of this.windows.values()) if (w.parentHwnd === 0 && w.visible) return w;
			return undefined;
		};
		this.directDrawRuntime = new DirectDrawRuntime({
			mem: this.mem,
			gdi: this.gdi,
			readArg: (cpu, i) => this.readArg(cpu, i),
			returnStdcall: (cpu, v, argc) => this.returnStdcall(cpu, v, argc),
			registerThunk: (name) => this.imports.register('ddraw.dll', name).thunkAddr,
			desktopMode: () => ({ width: this.screenWidth, height: this.screenHeight, bpp: 32 }),
			windowTarget: (hwnd) => {
				const win = topLevel(hwnd);
				if (!win) return null;
				const origin = this.getClientScreenOrigin(win);
				return { hwnd: win.hwnd, width: win.width, height: win.height, framebuffer: win.framebuffer, clientX: origin.x, clientY: origin.y };
			},
			resizeWindowClient: (hwnd, width, height, toOrigin) => {
				const win = topLevel(hwnd);
				if (win) this.resizeWindowSurface(win, toOrigin ? 0 : win.x, toOrigin ? 0 : win.y, width, height);
			},
			markWindowDirty: (hwnd) => {
				const win = this.windows.get(hwnd);
				if (win) win.dirty = true;
			},
			callGuestStdcall: (cpu, proc, args) =>
				cpu.callGuestStdcallAsync(proc, args, async (addr) => {
					await this.dispatch(cpu, addr);
				}),
		});
		return this.directDrawRuntime;
	}

	// =========================================================================
	// cards.dll built-in HLE fallback (Solitaire / FreeCell playing cards)
	// =========================================================================
	private getOrCreateRichEditOle(): number {
		if (this.richEditOleObjAddr !== 0) return this.richEditOleObjAddr;
		const methods = [
			'IRichEditOle_QueryInterface',
			'IRichEditOle_AddRef',
			'IRichEditOle_Release',
			'IRichEditOle_GetClientSite',
			'IRichEditOle_GetObjectCount',
			'IRichEditOle_GetLinkCount',
			'IRichEditOle_GetObject',
			'IRichEditOle_InsertObject',
			'IRichEditOle_ConvertObject',
			'IRichEditOle_ActivateAs',
			'IRichEditOle_SetHostNames',
			'IRichEditOle_SetLinkAvailable',
			'IRichEditOle_SetDvaspect',
			'IRichEditOle_HandsOffStorage',
			'IRichEditOle_SaveCompleted',
			'IRichEditOle_InPlaceDeactivate',
			'IRichEditOle_ContextSensitiveHelp',
			'IRichEditOle_GetClipboardData',
			'IRichEditOle_ImportDataObject',
		];
		const vtable = this.mem.heapAlloc(methods.length * 4, true);
		for (let i = 0; i < methods.length; i++) {
			const entry = this.imports.register('riched20.dll', methods[i], null);
			this.mem.writeU32(vtable + i * 4, entry.thunkAddr);
		}
		const obj = this.mem.heapAlloc(8, true);
		this.mem.writeU32(obj, vtable);
		this.richEditOleObjAddr = obj;
		return obj;
	}

	private dispatchRiched20(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'IRichEditOle_QueryInterface': {
				const ppv = this.readArg(cpu, 2);
				if (ppv !== 0) this.mem.writeU32(ppv, 0);
				this.returnStdcall(cpu, 0x8000_4002, 3); // E_NOINTERFACE
				return;
			}
			case 'IRichEditOle_AddRef':
				this.returnStdcall(cpu, 2, 1);
				return;
			case 'IRichEditOle_Release':
				this.returnStdcall(cpu, 1, 1);
				return;
			case 'IRichEditOle_GetObjectCount':
			case 'IRichEditOle_GetLinkCount':
			case 'IRichEditOle_InPlaceDeactivate':
				this.returnStdcall(cpu, 0, 1);
				return;
			case 'IRichEditOle_GetClientSite':
			case 'IRichEditOle_InsertObject':
			case 'IRichEditOle_HandsOffStorage':
			case 'IRichEditOle_ContextSensitiveHelp':
				this.returnStdcall(cpu, fn === 'IRichEditOle_GetClientSite' ? 0x8000_4001 : 0, 2);
				return;
			case 'IRichEditOle_ActivateAs':
			case 'IRichEditOle_SetHostNames':
			case 'IRichEditOle_SetLinkAvailable':
			case 'IRichEditOle_SetDvaspect':
			case 'IRichEditOle_SaveCompleted':
				this.returnStdcall(cpu, 0, 3);
				return;
			case 'IRichEditOle_GetObject':
				// no embedded objects (GetObjectCount is 0): S_OK left the caller's REOBJECT
				// uninitialized and WordPad 95/98/ME dereferenced its poleobj building the Edit menu
				this.returnStdcall(cpu, 0x8007_0057, 4); // E_INVALIDARG
				return;
			case 'IRichEditOle_GetClipboardData': {
				const ppdo = this.readArg(cpu, 3);
				if (ppdo !== 0) this.mem.writeU32(ppdo, 0);
				this.returnStdcall(cpu, 0x8000_4001, 4); // E_NOTIMPL
				return;
			}
			case 'IRichEditOle_ConvertObject':
			case 'IRichEditOle_ImportDataObject':
				this.returnStdcall(cpu, 0, 4);
				return;
			default:
				this.returnStdcall(cpu, 0, 0);
				return;
		}
	}

	private dispatchMsswch(cpu: X86Cpu, fn: string): void {
		// Windows XP Accessibility Switch Input DLL (used by osk.exe).
		// Return a valid dummy switch port handle from swcOpen (Ordinal#13) so osk.exe
		// does not display "Cannot open switch port. Scanning will not be available." on launch.
		switch (fn) {
			case 'Ordinal#8':
			case 'Ordinal#9':
				this.returnStdcall(cpu, 1, 1);
				return;
			case 'Ordinal#13':
				this.returnStdcall(cpu, 0x0001_5001, 2);
				return;
			case 'Ordinal#1':
			case 'Ordinal#10':
				this.returnStdcall(cpu, 1, 2);
				return;
			case 'Ordinal#11':
			case 'Ordinal#12':
			case 'Ordinal#14':
				this.returnStdcall(cpu, 1, 3);
				return;
			default:
				this.returnStdcall(cpu, 0, 0);
				return;
		}
	}

	private dispatchGdiplus(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'GdiplusStartup': {
				const tokenPtr = this.readArg(cpu, 0);
				if (tokenPtr !== 0) this.mem.writeU32(tokenPtr, 0x0001_0001);
				this.returnStdcall(cpu, 0, 3); // Ok
				return;
			}
			case 'GdiplusShutdown': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}
			case 'GdipAlloc': {
				const size = Math.max(1, this.readArg(cpu, 0) >>> 0);
				const ptr = this.mem.heapAlloc(size, true);
				this.returnStdcall(cpu, ptr, 1);
				return;
			}
			case 'GdipFree': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.heapFree(ptr);
				this.returnStdcall(cpu, 0, 1);
				return;
			}
			case 'GdipGetImageEncodersSize':
			case 'GdipGetImageDecodersSize': {
				const numPtr = this.readArg(cpu, 0);
				const sizePtr = this.readArg(cpu, 1);
				if (numPtr !== 0) this.mem.writeU32(numPtr, 0);
				if (sizePtr !== 0) this.mem.writeU32(sizePtr, 0);
				this.returnStdcall(cpu, 0, 2); // Ok (0 codecs)
				return;
			}
			case 'GdipGetImageEncoders':
			case 'GdipGetImageDecoders': {
				this.returnStdcall(cpu, 0, 3); // Ok
				return;
			}
			case 'GdipDisposeImage':
			case 'GdipDeleteGraphics': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}
			default:
				if (this.tryCatalogFallback(cpu, 'gdiplus.dll', fn)) return;
				return this.unresolvedImport(cpu, 'gdiplus.dll', fn);
		}
	}

	private dispatchCardsDll(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'cdtInit': {
				// BOOL WINAPI cdtInit(int *pdxCard, int *pdyCard)
				const pdx = this.readArg(cpu, 0);
				const pdy = this.readArg(cpu, 1);
				if (pdx !== 0) this.mem.writeU32(pdx, 71);
				if (pdy !== 0) this.mem.writeU32(pdy, 96);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'cdtDraw': {
				// BOOL WINAPI cdtDraw(HDC hdc, int x, int y, int cd, int md, DWORD rgbBgnd)
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const cd = this.readArg(cpu, 3) | 0;
				const md = this.readArg(cpu, 4) | 0;
				const rgbBgnd = this.readArg(cpu, 5);
				this.drawClassicCard(hdc, x, y, 71, 96, cd, md, rgbBgnd);
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'cdtDrawExt': {
				// BOOL WINAPI cdtDrawExt(HDC hdc, int x, int y, int dx, int dy, int cd, int md, DWORD rgbBgnd)
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const dx = this.readArg(cpu, 3) | 0;
				const dy = this.readArg(cpu, 4) | 0;
				const cd = this.readArg(cpu, 5) | 0;
				const md = this.readArg(cpu, 6) | 0;
				const rgbBgnd = this.readArg(cpu, 7);
				this.drawClassicCard(hdc, x, y, dx, dy, cd, md, rgbBgnd);
				this.returnStdcall(cpu, 1, 8);
				return;
			}

			case 'cdtAnimate': {
				// BOOL WINAPI cdtAnimate(HDC hdc, int cd, int x, int y, int ispr)
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'cdtTerm': {
				this.returnStdcall(cpu, 0, 0);
				return;
			}

			default:
				if (this.tryCatalogFallback(cpu, 'cards.dll', fn)) return;
				return this.unresolvedImport(cpu, 'cards.dll', fn);
		}
	}

	private cardBitmapCache = new Map<number, number>();

	private tryDrawRealCardsDllBitmap(
		hdc: number,
		x: number,
		y: number,
		cw: number,
		ch: number,
		cd: number,
		md: number,
	): boolean {
		const cardsBase = this.moduleLookup?.findModule?.('cards.dll') ?? 0;
		if (!cardsBase || !this.moduleLookup?.findResource) return false;
		let resId = 0;
		if (md === 0 || md === 2) {
			if (cd < 0 || cd > 51) return false;
			resId = cd + 1;
		} else if (md === 1) {
			resId = cd >= 53 && cd <= 68 ? cd : 54;
		} else if (md === 6) {
			resId = 67;
		} else if (md === 7) {
			resId = 68;
		} else {
			return false;
		}
		let hbmp = this.cardBitmapCache.get(resId);
		if (hbmp === undefined) {
			const found = this.moduleLookup.findResource(cardsBase, '2', String(resId));
			if (!found || found.data.length < 16) return false;
			const surface = this.gdi.decodeDibBytes(found.data);
			if (!surface) return false;
			hbmp = this.gdi.createBitmapFromSurface(surface, 32);
			this.cardBitmapCache.set(resId, hbmp);
		}
		const srcObj = this.gdi.getObject(hbmp);
		if (!srcObj || srcObj.kind !== 'bitmap') return false;
		const memDc = this.gdi.createCompatibleDc(hdc);
		this.gdi.selectObject(memDc, hbmp);
		const rop = md === 2 ? 0x0033_0008 /* NOTSRCCOPY */ : 0x00cc_0020 /* SRCCOPY */;
		if (cw === srcObj.surface.width && ch === srcObj.surface.height) {
			this.gdi.bitBlt(hdc, x, y, cw, ch, memDc, 0, 0, rop);
		} else {
			this.gdi.stretchBlt(hdc, x, y, cw, ch, memDc, 0, 0, srcObj.surface.width, srcObj.surface.height, rop);
		}
		this.gdi.deleteDc(memDc);
		this.markDcDirty(hdc);
		return true;
	}

	private drawClassicCard(
		hdc: number,
		x: number,
		y: number,
		w: number,
		h: number,
		cd: number,
		md: number,
		rgbBgnd: number,
	): void {
		const dc = this.gdi.getDc(hdc);
		if (!dc) return;
		const saved = this.gdi.saveDc(hdc);
		const cw = Math.max(16, w);
		const ch = Math.max(24, h);

		// md: 0=face up, 1=face down (back), 2=hilite (inverted face), 3=ghost, 4=remove, 5=invisibleGhost, 6=deckX, 7=deckO
		if (md === 4) {
			const bgBrush = this.gdi.createSolidBrush(rgbBgnd);
			this.gdi.fillRect(hdc, x, y, x + cw, y + ch, bgBrush);
			this.gdi.deleteObject(bgBrush);
			this.gdi.restoreDc(hdc, saved);
			return;
		}

		// Prefer the authentic Windows XP cards.dll RT_BITMAP artwork when cards.dll is loaded.
		if (this.tryDrawRealCardsDllBitmap(hdc, x, y, cw, ch, cd, md)) {
			this.gdi.restoreDc(hdc, saved);
			return;
		}

		if (md === 3 || md === 5 || md === 6 || md === 7) {
			// Empty slot / deck marker
			const greenPen = this.gdi.createPen(0, 1, 0x0000_4000);
			this.gdi.selectObject(hdc, greenPen);
			this.gdi.selectObject(hdc, this.gdi.getStockObject(5)); // NULL_BRUSH
			this.gdi.roundRect(hdc, x, y, x + cw, y + ch, 6, 6);
			if (md === 6) {
				// Red X
				const redPen = this.gdi.createPen(0, 3, 0x0000_00c0);
				this.gdi.selectObject(hdc, redPen);
				this.gdi.moveToEx(hdc, x + 16, y + 24);
				this.gdi.lineTo(hdc, x + cw - 16, y + ch - 24);
				this.gdi.moveToEx(hdc, x + cw - 16, y + 24);
				this.gdi.lineTo(hdc, x + 16, y + ch - 24);
				this.gdi.deleteObject(redPen);
			} else if (md === 7) {
				// Green O
				const oPen = this.gdi.createPen(0, 4, 0x0000_c000);
				this.gdi.selectObject(hdc, oPen);
				this.gdi.ellipse(hdc, x + 16, y + 26, x + cw - 16, y + ch - 26);
				this.gdi.deleteObject(oPen);
			}
			this.gdi.deleteObject(greenPen);
			this.gdi.restoreDc(hdc, saved);
			return;
		}

		// White rounded card body with 1px black border
		this.gdi.selectObject(hdc, this.gdi.getStockObject(WHITE_BRUSH));
		this.gdi.selectObject(hdc, this.gdi.getStockObject(BLACK_PEN));
		this.gdi.roundRect(hdc, x, y, x + cw, y + ch, 6, 6);

		if (md === 1 || cd >= 52) {
			// Classic card back (53..65)
			const backColors = [0x00a0_0000, 0x0000_00a0, 0x0000_6000, 0x0080_4000, 0x0080_0080];
			const color = backColors[Math.abs(cd) % backColors.length];
			const backBrush = this.gdi.createSolidBrush(color);
			this.gdi.fillRect(hdc, x + 4, y + 4, x + cw - 4, y + ch - 4, backBrush);
			this.gdi.drawEdge(hdc, { left: x + 4, top: y + 4, right: x + cw - 4, bottom: y + ch - 4 }, EDGE_RAISED, BF_RECT);
			// Inner crosshatch motif
			const whitePen = this.gdi.createPen(0, 1, 0x00ff_ffff);
			this.gdi.selectObject(hdc, whitePen);
			for (let i = 8; i < cw - 8; i += 8) {
				this.gdi.moveToEx(hdc, x + i, y + 6);
				this.gdi.lineTo(hdc, x + i, y + ch - 6);
			}
			for (let j = 8; j < ch - 8; j += 8) {
				this.gdi.moveToEx(hdc, x + 6, y + j);
				this.gdi.lineTo(hdc, x + cw - 6, y + j);
			}
			this.gdi.deleteObject(whitePen);
			this.gdi.deleteObject(backBrush);
		} else {
			// Classic cards.dll indexing: suit = cd % 4 (0=Clubs, 1=Diamonds, 2=Hearts, 3=Spades), rank = Math.floor(cd / 4) (0=Ace..12=King)
			const suit = cd & 3;
			const rank = (cd >>> 2) % 13;
			const isRed = suit === 1 || suit === 2;
			const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
			const suitChars = ['C', 'D', 'H', 'S'];
			const fgColor = isRed ? 0x0000_00d0 : 0x0000_0000;

			dc.bkMode = TRANSPARENT;
			dc.textColor = fgColor;
			const label = `${ranks[rank]}${suitChars[suit]}`;
			this.gdi.textOut(hdc, x + 5, y + 4, label);
			this.gdi.textOut(hdc, x + cw - 5 - label.length * 6, y + ch - 16, label);

			// Center pip / court emblem
			const cx = x + Math.floor(cw / 2);
			const cy = y + Math.floor(ch / 2);
			const pipBrush = this.gdi.createSolidBrush(fgColor);
			const pipPen = this.gdi.createPen(0, 1, fgColor);
			this.gdi.selectObject(hdc, pipBrush);
			this.gdi.selectObject(hdc, pipPen);
			if (suit === 1) {
				// Diamond
				this.gdi.polygon(hdc, [
					{ x: cx, y: cy - 12 },
					{ x: cx + 9, y: cy },
					{ x: cx, y: cy + 12 },
					{ x: cx - 9, y: cy },
				]);
			} else if (suit === 2) {
				// Heart
				this.gdi.ellipse(hdc, cx - 10, cy - 10, cx + 1, cy + 1);
				this.gdi.ellipse(hdc, cx - 1, cy - 10, cx + 10, cy + 1);
				this.gdi.polygon(hdc, [
					{ x: cx - 10, y: cy - 3 },
					{ x: cx + 10, y: cy - 3 },
					{ x: cx, y: cy + 12 },
				]);
			} else if (suit === 3) {
				// Spade
				this.gdi.polygon(hdc, [
					{ x: cx, y: cy - 12 },
					{ x: cx + 10, y: cy + 2 },
					{ x: cx - 10, y: cy + 2 },
				]);
				this.gdi.ellipse(hdc, cx - 10, cy - 2, cx + 1, cy + 8);
				this.gdi.ellipse(hdc, cx - 1, cy - 2, cx + 10, cy + 8);
				this.gdi.fillRect(hdc, cx - 2, cy + 5, cx + 3, cy + 13, pipBrush);
			} else {
				// Club
				this.gdi.ellipse(hdc, cx - 5, cy - 12, cx + 6, cy - 1);
				this.gdi.ellipse(hdc, cx - 11, cy - 3, cx, cy + 8);
				this.gdi.ellipse(hdc, cx, cy - 3, cx + 11, cy + 8);
				this.gdi.fillRect(hdc, cx - 2, cy + 4, cx + 3, cy + 13, pipBrush);
			}
			this.gdi.deleteObject(pipBrush);
			this.gdi.deleteObject(pipPen);

			if (md === 2) {
				this.gdi.invertRect(hdc, x + 1, y + 1, x + cw - 1, y + ch - 1);
			}
		}

		this.gdi.restoreDc(hdc, saved);
	}

	// =========================================================================
	// ntdll.dll forwarders
	// =========================================================================
	private async dispatchNtdll(cpu: X86Cpu, fn: string, allowUnhandled = false): Promise<void> {
		switch (fn) {
			case 'RtlZeroMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				if (dst !== 0 && len > 0) this.mem.zero(dst, len);
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RtlMoveMemory':
			case 'RtlCopyMemory': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlFillMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				const fill = this.readArg(cpu, 2) & 0xff;
				if (dst !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					buf.fill(fill);
					this.mem.writeBytes(dst, buf);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlAllocateHeap': {
				const flags = this.readArg(cpu, 1);
				const bytes = this.readArg(cpu, 2);
				this.returnStdcall(cpu, this.mem.heapAlloc(bytes, (flags & 8) !== 0), 3);
				return;
			}

			case 'RtlFreeHeap': {
				this.returnStdcall(cpu, this.mem.heapFree(this.readArg(cpu, 2)) ? 1 : 0, 3);
				return;
			}

			case 'RtlGetLastWin32Error': {
				this.returnStdcall(cpu, this.mem.getLastError(), 0);
				return;
			}

			case 'VerSetConditionMask': {
				if (this.isX64Cpu(cpu)) {
					let mask = this.readArg64(cpu, 0);
					const typeMask = this.readArg(cpu, 1) >>> 0;
					const cond = BigInt(this.readArg(cpu, 2) & 0x7);
					for (let bit = 0; bit < 8; bit++) {
						if ((typeMask & (1 << bit)) !== 0) {
							const shift = BigInt(bit * 3);
							mask = (mask & ~(0x7n << shift)) | (cond << shift);
						}
					}
					this.returnU64(cpu, mask, 3);
					return;
				}
				const maskLo = BigInt(this.readArg(cpu, 0) >>> 0);
				const maskHi = BigInt(this.readArg(cpu, 1) >>> 0);
				const typeMask = this.readArg(cpu, 2) >>> 0;
				const cond = BigInt(this.readArg(cpu, 3) & 0x7);
				let mask = (maskHi << 32n) | maskLo;
				for (let bit = 0; bit < 8; bit++) {
					if ((typeMask & (1 << bit)) !== 0) {
						const shift = BigInt(bit * 3);
						mask = (mask & ~(0x7n << shift)) | (cond << shift);
					}
				}
				this.returnU64(cpu, mask, 4);
				return;
			}

			case '_allmul': {
				const aLo = BigInt(this.readArg(cpu, 0) >>> 0);
				const aHi = BigInt(this.readArg(cpu, 1) >>> 0);
				const bLo = BigInt(this.readArg(cpu, 2) >>> 0);
				const bHi = BigInt(this.readArg(cpu, 3) >>> 0);
				const a = (aHi << 32n) | aLo;
				const b = (bHi << 32n) | bLo;
				const prod = (a * b) & 0xffff_ffff_ffff_ffffn;
				this.returnU64(cpu, prod, 4);
				return;
			}

			case '_alldiv': {
				const aLo = BigInt(this.readArg(cpu, 0) >>> 0);
				const aHi = BigInt(this.readArg(cpu, 1) >>> 0);
				const bLo = BigInt(this.readArg(cpu, 2) >>> 0);
				const bHi = BigInt(this.readArg(cpu, 3) >>> 0);
				const a = BigInt.asIntN(64, (aHi << 32n) | aLo);
				const b = BigInt.asIntN(64, (bHi << 32n) | bLo);
				const quot = b === 0n ? 0n : BigInt.asUintN(64, a / b);
				this.returnU64(cpu, quot, 4);
				return;
			}

			case '_allrem': {
				const aLo = BigInt(this.readArg(cpu, 0) >>> 0);
				const aHi = BigInt(this.readArg(cpu, 1) >>> 0);
				const bLo = BigInt(this.readArg(cpu, 2) >>> 0);
				const bHi = BigInt(this.readArg(cpu, 3) >>> 0);
				const a = BigInt.asIntN(64, (aHi << 32n) | aLo);
				const b = BigInt.asIntN(64, (bHi << 32n) | bLo);
				const rem = b === 0n ? 0n : BigInt.asUintN(64, a % b);
				this.returnU64(cpu, rem, 4);
				return;
			}

			case '_aulldiv': {
				const aLo = BigInt(this.readArg(cpu, 0) >>> 0);
				const aHi = BigInt(this.readArg(cpu, 1) >>> 0);
				const bLo = BigInt(this.readArg(cpu, 2) >>> 0);
				const bHi = BigInt(this.readArg(cpu, 3) >>> 0);
				const a = (aHi << 32n) | aLo;
				const b = (bHi << 32n) | bLo;
				const quot = b === 0n ? 0n : (a / b) & 0xffff_ffff_ffff_ffffn;
				this.returnU64(cpu, quot, 4);
				return;
			}

			case '_aullrem': {
				const aLo = BigInt(this.readArg(cpu, 0) >>> 0);
				const aHi = BigInt(this.readArg(cpu, 1) >>> 0);
				const bLo = BigInt(this.readArg(cpu, 2) >>> 0);
				const bHi = BigInt(this.readArg(cpu, 3) >>> 0);
				const a = (aHi << 32n) | aLo;
				const b = (bHi << 32n) | bLo;
				const rem = b === 0n ? 0n : (a % b) & 0xffff_ffff_ffff_ffffn;
				this.returnU64(cpu, rem, 4);
				return;
			}

			case '_allshl': {
				// EDX:EAX << CL (no stack args)
				const shift = BigInt(cpu.ecx & 0xff);
				const val = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
				const res = shift >= 64n ? 0n : (val << shift) & 0xffff_ffff_ffff_ffffn;
				this.returnU64(cpu, res, 0);
				return;
			}

			case '_allshr': {
				// Signed EDX:EAX >> CL (no stack args)
				const shift = BigInt(cpu.ecx & 0xff);
				const val = BigInt.asIntN(64, (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0));
				const res = shift >= 64n ? (val < 0n ? 0xffff_ffff_ffff_ffffn : 0n) : BigInt.asUintN(64, val >> shift);
				this.returnU64(cpu, res, 0);
				return;
			}

			case '_aullshr': {
				// Unsigned EDX:EAX >>> CL (no stack args)
				const shift = BigInt(cpu.ecx & 0xff);
				const val = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
				const res = shift >= 64n ? 0n : (val >> shift) & 0xffff_ffff_ffff_ffffn;
				this.returnU64(cpu, res, 0);
				return;
			}

			case '_chkstk':
			case '_alloca_probe': {
				// MSVC __chkstk: size in EAX/RAX, pops return address and subtracts size from ESP/RSP
				const ptrBytes = this.ptrSize(cpu);
				const retAddr = this.readPtr(cpu, cpu.esp);
				const size = cpu.eax >>> 0;
				cpu.esp = (cpu.esp + ptrBytes - size) >>> 0;
				cpu.eip = retAddr;
				return;
			}

			case '_wcsicmp': {
				const s1 = this.readStr(this.readArg(cpu, 0), true).toLowerCase();
				const s2 = this.readStr(this.readArg(cpu, 1), true).toLowerCase();
				const cmp = s1 < s2 ? -1 : s1 > s2 ? 1 : 0;
				this.returnCdecl(cpu, cmp >>> 0);
				return;
			}

			case 'RtlInitUnicodeString': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0) {
					if (src !== 0) {
						const s = this.readStr(src, true);
						this.mem.writeU16(dst + 0, (s.length * 2) & 0xffff);
						this.mem.writeU16(dst + 2, ((s.length + 1) * 2) & 0xffff);
						this.mem.writeU32(dst + 4, src >>> 0);
					} else {
						this.mem.zero(dst, 8);
					}
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RtlAnsiStringToUnicodeString': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const alloc = (this.readArg(cpu, 2) & 0xff) !== 0;
				if (dst !== 0 && src !== 0) {
					const srcLen = this.mem.readU16(src + 0);
					const srcBuf = this.mem.readU32(src + 4);
					const s = srcBuf !== 0 ? this.readStr(srcBuf, false, srcLen).slice(0, srcLen) : '';
					const byteLen = s.length * 2;
					let outBuf = this.mem.readU32(dst + 4);
					if (alloc || outBuf === 0) {
						outBuf = this.mem.heapAlloc(byteLen + 2, true);
						this.mem.writeU32(dst + 4, outBuf);
						this.mem.writeU16(dst + 2, (byteLen + 2) & 0xffff);
					}
					this.writeStr(outBuf, s, true, s.length + 1);
					this.mem.writeU16(dst + 0, byteLen & 0xffff);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlUnicodeStringToInteger': {
				const ustr = this.readArg(cpu, 0);
				const base = this.readArg(cpu, 1) || 10;
				const pVal = this.readArg(cpu, 2);
				let val = 0;
				if (ustr !== 0) {
					const byteLen = this.mem.readU16(ustr + 0);
					const buf = this.mem.readU32(ustr + 4);
					if (buf !== 0 && byteLen > 0) {
						const s = this.readStr(buf, true, byteLen >> 1).trim();
						const parsed = Number.parseInt(s, base);
						if (Number.isFinite(parsed)) val = parsed >>> 0;
					}
				}
				if (pVal !== 0) this.mem.writeU32(pVal, val);
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlLargeIntegerToChar': {
				const pVal = this.readArg(cpu, 0);
				const base = this.readArg(cpu, 1) || 10;
				const outLen = this.readArg(cpu, 2) | 0;
				const outBuf = this.readArg(cpu, 3);
				let val = 0n;
				if (pVal !== 0) {
					const lo = BigInt(this.mem.readU32(pVal) >>> 0);
					const hi = BigInt(this.mem.readU32(pVal + 4) >>> 0);
					val = (hi << 32n) | lo;
				}
				const text = val.toString(base);
				if (outBuf !== 0 && outLen > 0) {
					this.writeStr(outBuf, text, false, outLen);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'RtlTimeToElapsedTimeFields': {
				const pTime = this.readArg(cpu, 0);
				const pFields = this.readArg(cpu, 1);
				if (pFields !== 0) {
					this.mem.zero(pFields, 16);
					if (pTime !== 0) {
						const lo = BigInt(this.mem.readU32(pTime) >>> 0);
						const hi = BigInt(this.mem.readU32(pTime + 4) >>> 0);
						const ticks = (hi << 32n) | lo;
						const totalMs = Number(ticks / 10_000n);
						const ms = totalMs % 1000;
						const totalSec = Math.floor(totalMs / 1000);
						const sec = totalSec % 60;
						const totalMin = Math.floor(totalSec / 60);
						const min = totalMin % 60;
						const totalHr = Math.floor(totalMin / 60);
						const hr = totalHr % 24;
						const days = Math.floor(totalHr / 24);
						this.mem.writeU16(pFields + 4, days & 0xffff);
						this.mem.writeU16(pFields + 6, hr & 0xffff);
						this.mem.writeU16(pFields + 8, min & 0xffff);
						this.mem.writeU16(pFields + 10, sec & 0xffff);
						this.mem.writeU16(pFields + 12, ms & 0xffff);
					}
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RtlAllocateAndInitializeSid': {
				const pSid = this.readArg(cpu, 10);
				const ptr = this.mem.heapAlloc(64, true);
				if (pSid !== 0) this.mem.writeU32(pSid, ptr);
				this.returnStdcall(cpu, 0, 11);
				return;
			}

			case 'RtlFreeSid': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.heapFree(ptr);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'RtlEqualSid': {
				const a = this.readArg(cpu, 0);
				const b = this.readArg(cpu, 1);
				this.returnStdcall(cpu, a === b ? 1 : 0, 2);
				return;
			}

			case 'RtlUnwind': {
				await this.handleRtlUnwind(cpu);
				return;
			}

			case 'RtlRaiseException': {
				const pExceptRec = this.readArg(cpu, 0) >>> 0;
				const limit = this.mem.byteLength;
				if (pExceptRec >= 0x1000 && pExceptRec + 20 <= limit) {
					const code = this.mem.readU32(pExceptRec);
					const nArgs = Math.min(this.mem.readU32((pExceptRec + 16) >>> 0), 15);
					if (code === 0xe06d_7363 && nArgs >= 3 && pExceptRec + 32 <= limit) {
						const pObj = this.mem.readU32((pExceptRec + 24) >>> 0);
						const pThrowInfo = this.mem.readU32((pExceptRec + 28) >>> 0);
						if (this.tryUnwindCxxException(cpu, pObj, pThrowInfo)) return;
					}
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'NtClose': {
				// objects made by the ported syscall table must be released there too
				if (this.ntdllBridgeImpl) await this.ntdllBridgeImpl.closeHandle(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'NtOpenProcessToken': {
				const phToken = this.readArg(cpu, 2);
				if (phToken !== 0) this.mem.writeU32(phToken, 0x000a_0001);
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'NtOpenThread': {
				const phThread = this.readArg(cpu, 0);
				if (phThread !== 0) this.mem.writeU32(phThread, 0x000a_0002);
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'NtQueryInformationToken': {
				const retLen = this.readArg(cpu, 4);
				if (retLen !== 0) this.mem.writeU32(retLen, 0);
				this.returnStdcall(cpu, 0xc000_0001, 5); // STATUS_UNSUCCESSFUL
				return;
			}

			case 'memmove':
			case 'memcpy':
			case 'memset':
			case 'memcmp':
			case 'memchr':
			case 'strlen':
			case 'strcpy':
			case 'strncpy':
			case 'strcat':
			case 'strncat':
			case 'strcmp':
			case 'strncmp':
			case '_stricmp':
			case '_strnicmp':
			case '_strlwr':
			case '_strupr':
			case 'strchr':
			case 'strrchr':
			case 'strstr':
			case 'strcspn':
			case 'strspn':
			case 'strpbrk':
			case 'wcslen':
			case 'wcscpy':
			case 'wcsncpy':
			case 'wcscat':
			case 'wcsncat':
			case 'wcscmp':
			case 'wcsncmp':
			case '_wcsnicmp':
			case '_wcslwr':
			case '_wcsupr':
			case 'wcschr':
			case 'wcsrchr':
			case 'wcsstr':
			case 'wcscspn':
			case 'wcsspn':
			case 'wcspbrk':
			case 'sprintf':
			case 'swprintf':
			case 'vsprintf':
			case 'vswprintf':
			case '_snprintf':
			case '_snwprintf':
			case '_vsnprintf':
			case '_vsnwprintf':
			case 'sscanf':
			case 'swscanf':
			case 'atoi':
			case 'atol':
			case '_atoi64':
			case '_wtoi':
			case '_wtol':
			case '_wtoi64':
			case '_itoa':
			case '_itow':
			case '_ltoa':
			case '_ltow':
			case '_ultoa':
			case '_ultow':
			case '_i64toa':
			case '_i64tow':
			case '_ui64toa':
			case '_ui64tow':
			case 'strtol':
			case 'strtoul':
			case 'wcstol':
			case 'wcstoul':
			case 'tolower':
			case 'toupper':
			case 'towlower':
			case 'towupper':
			case 'isalpha':
			case 'isdigit':
			case 'isspace':
			case 'isxdigit':
			case 'isalnum':
			case 'islower':
			case 'isupper':
			case 'isprint':
			case 'iswalpha':
			case 'iswdigit':
			case 'iswspace':
			case 'iswxdigit':
			case 'iswalnum':
			case 'iswlower':
			case 'iswupper':
			case 'iswctype':
			case 'abs':
			case 'labs':
			case 'qsort':
			case 'bsearch':
			case '_ftol': {
				const thunkCb = async (addr: number) => {
					await this.dispatch(cpu, addr);
				};
				this.msvcrt.setHleThunkCallback(thunkCb);
				this.crt.setHleThunkCallback(thunkCb);
				if (await this.msvcrt.dispatch(cpu, fn)) {
					return;
				}
				if (await this.crt.dispatch(cpu, 'msvcrt.dll', fn)) {
					return;
				}
				await this.dispatchMsvcrt(cpu, fn);
				return;
			}

			case 'RtlGetVersion': {
				const pInfo = this.readArg(cpu, 0);
				if (pInfo === 0) {
					this.returnStdcall(cpu, 0xc000_000d, 1); // STATUS_INVALID_PARAMETER
					return;
				}
				const v = WIN32_COMPAT_PROFILES[this.compatProfile];
				const structSize = this.mem.readU32(pInfo);
				this.mem.writeU32(pInfo + 4, v.majorVersion);
				this.mem.writeU32(pInfo + 8, v.minorVersion);
				this.mem.writeU32(pInfo + 12, v.buildNumber);
				this.mem.writeU32(pInfo + 16, v.platformId);
				this.mem.zero(pInfo + 20, 256);
				if (v.csdVersion) {
					this.mem.writeWString(pInfo + 20, v.csdVersion, 128);
				}
				if (structSize >= 284) {
					this.mem.writeU16(pInfo + 276, v.servicePackMajor);
					this.mem.writeU16(pInfo + 278, v.servicePackMinor);
					this.mem.writeU16(pInfo + 280, v.suiteMask);
					this.mem.writeU8(pInfo + 282, v.productType);
					this.mem.writeU8(pInfo + 283, 0);
				}
				this.returnStdcall(cpu, 0, 1); // STATUS_SUCCESS
				return;
			}

			case 'mbstowcs': {
				// size_t __cdecl mbstowcs(wchar_t *wcstr, const char *mbstr, size_t count)
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) >>> 0;
				const text = src !== 0 ? this.readStr(src, false, 65536) : '';
				if (dst === 0) {
					this.returnCdecl(cpu, text.length >>> 0);
					return;
				}
				const n = Math.min(text.length, count);
				for (let i = 0; i < n; i++) {
					this.mem.writeU16(dst + i * 2, text.charCodeAt(i) & 0xffff);
				}
				if (n < count) {
					this.mem.writeU16(dst + n * 2, 0);
				}
				this.returnCdecl(cpu, n >>> 0);
				return;
			}

			case 'wcstombs': {
				// size_t __cdecl wcstombs(char *mbstr, const wchar_t *wcstr, size_t count)
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) >>> 0;
				const text = src !== 0 ? this.readStr(src, true, 65536) : '';
				if (dst === 0) {
					this.returnCdecl(cpu, text.length >>> 0);
					return;
				}
				const n = Math.min(text.length, count);
				for (let i = 0; i < n; i++) {
					const ch = text.charCodeAt(i);
					this.mem.writeU8(dst + i, ch < 0x100 ? ch : 0x3f);
				}
				if (n < count) {
					this.mem.writeU8(dst + n, 0);
				}
				this.returnCdecl(cpu, n >>> 0);
				return;
			}

			case 'RtlDllShutdownInProgress': {
				this.returnStdcall(cpu, 0, 0);
				return;
			}

			case 'RtlNtStatusToDosError':
			case 'RtlNtStatusToDosErrorNoTeb': {
				const status = this.readArg(cpu, 0) >>> 0;
				let err = 0;
				if (status === 0) err = 0;
				else if (status === 0xc000_0034) err = 2; // ERROR_FILE_NOT_FOUND
				else if (status === 0xc000_0022) err = 5; // ERROR_ACCESS_DENIED
				else if (status === 0xc000_000d) err = 87; // ERROR_INVALID_PARAMETER
				else if (status === 0xc000_0225) err = 1168; // ERROR_NOT_FOUND
				else err = status & 0xffff;
				this.returnStdcall(cpu, err, 1);
				return;
			}

			case 'RtlDisownModuleHeapAllocation': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RtlRegisterFeatureConfigurationChangeNotification': {
				const pReg = this.readArg(cpu, 3);
				if (pReg !== 0) this.mem.writeU32(pReg, 0x0000_f001);
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'RtlUnregisterFeatureConfigurationChangeNotification': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'RtlQueryFeatureConfiguration': {
				const pStamp = this.readArg(cpu, 2);
				const pFeature = this.readArg(cpu, 3);
				if (pStamp !== 0) {
					this.mem.writeU32(pStamp, 1);
					this.mem.writeU32(pStamp + 4, 0);
				}
				if (pFeature !== 0) {
					this.mem.writeU32(pFeature, 0);
					this.mem.writeU32(pFeature + 4, 0);
					this.mem.writeU32(pFeature + 8, 0);
				}
				// STATUS_NOT_FOUND: feature uses compiled default state
				this.returnStdcall(cpu, 0xc000_0225, 4);
				return;
			}

			case 'NtQuerySystemInformation':
			case 'ZwQuerySystemInformation': {
				const infoClass = this.readArg(cpu, 0);
				if (infoClass === 5) {
					// SystemProcessInformation: authentic NT daemon tree + active processes
					const pInfo = this.readArg(cpu, 1);
					const length = this.readArg(cpu, 2) >>> 0;
					const pRetLen = this.readArg(cpu, 3);
					const procs = this.getSystemProcessList();
					const entryBaseSize = 184 + 64;
					const encodedNames = procs.map((p) => {
						const buf = new Uint8Array((p.imageName.length + 1) * 2);
						for (let j = 0; j < p.imageName.length; j++) {
							const code = p.imageName.charCodeAt(j);
							buf[j * 2] = code & 0xff;
							buf[j * 2 + 1] = (code >>> 8) & 0xff;
						}
						return buf;
					});
					const entrySizes = encodedNames.map((b) => (entryBaseSize + b.length + 7) & ~7);
					let totalNeeded = 0;
					for (const sz of entrySizes) totalNeeded += sz;
					if (pRetLen !== 0) this.mem.writeU32(pRetLen, totalNeeded >>> 0);
					if (pInfo === 0 || length < totalNeeded) {
						this.returnStdcall(cpu, 0xc000_0004, 4); // STATUS_INFO_LENGTH_MISMATCH
						return;
					}
					const FILETIME_EPOCH_DIFF = 116_444_736_000_000_000n;
					let cursor = pInfo;
					for (let i = 0; i < procs.length; i++) {
						const p = procs[i];
						const nameBuf = encodedNames[i];
						const entrySize = entrySizes[i];
						const wsBytes = Math.max(4096, p.workingSetBytes | 0) >>> 0;
						const cpuTicks = BigInt(Math.max(0, Math.floor(p.cpuMs))) * 10_000n;
						const kernelTicks = p.pid === 0 ? cpuTicks : cpuTicks / 3n;
						const userTicks = p.pid === 0 ? 0n : cpuTicks - kernelTicks;
						const createFt = BigInt(Math.max(0, Math.floor(p.startedAt))) * 10_000n + FILETIME_EPOCH_DIFF;

						this.mem.zero(cursor, entrySize);
						this.mem.writeU32(cursor + 0, i + 1 < procs.length ? entrySize : 0); // NextEntryOffset
						this.mem.writeU32(cursor + 4, 1); // NumberOfThreads
						this.mem.writeU64(cursor + 32, createFt); // CreateTime
						this.mem.writeU64(cursor + 40, userTicks); // UserTime
						this.mem.writeU64(cursor + 48, kernelTicks); // KernelTime
						const nameAddr = (cursor + entryBaseSize) >>> 0;
						this.mem.writeBytes(nameAddr, nameBuf);
						this.mem.writeU16(cursor + 56, nameBuf.length - 2); // ImageName.Length
						this.mem.writeU16(cursor + 58, nameBuf.length); // ImageName.MaximumLength
						this.mem.writeU32(cursor + 60, nameAddr); // ImageName.Buffer
						this.mem.writeU32(cursor + 64, (p.basePriority ?? 8) >>> 0); // BasePriority
						this.mem.writeU32(cursor + 68, p.pid >>> 0); // UniqueProcessId
						this.mem.writeU32(cursor + 72, p.parentPid >>> 0); // InheritedFromUniqueProcessId
						this.mem.writeU32(cursor + 76, (p.handleCount ?? 32) >>> 0); // HandleCount
						this.mem.writeU32(cursor + 80, p.sessionId >>> 0); // SessionId
						this.mem.writeU32(cursor + 88, (wsBytes * 2) >>> 0); // PeakVirtualSize
						this.mem.writeU32(cursor + 92, (wsBytes * 2) >>> 0); // VirtualSize
						this.mem.writeU32(cursor + 100, wsBytes); // PeakWorkingSetSize
						this.mem.writeU32(cursor + 104, wsBytes); // WorkingSetSize
						this.mem.writeU32(cursor + 124, wsBytes); // PagefileUsage
						this.mem.writeU32(cursor + 128, wsBytes); // PeakPagefileUsage
						this.mem.writeU32(cursor + 132, Math.ceil(wsBytes / 4096) >>> 0); // PrivatePageCount

						// SYSTEM_THREAD_INFORMATION at +184 (64 bytes)
						this.mem.writeU64(cursor + 184 + 0, kernelTicks); // KernelTime
						this.mem.writeU64(cursor + 184 + 8, userTicks); // UserTime
						this.mem.writeU64(cursor + 184 + 16, createFt); // CreateTime
						this.mem.writeU32(cursor + 184 + 32, p.pid >>> 0); // ClientId.UniqueProcess
						this.mem.writeU32(cursor + 184 + 36, (p.pid + 1) >>> 0); // ClientId.UniqueThread
						this.mem.writeU32(cursor + 184 + 40, (p.basePriority ?? 8) >>> 0); // Priority
						this.mem.writeU32(cursor + 184 + 44, (p.basePriority ?? 8) >>> 0); // BasePriority
						this.mem.writeU32(cursor + 184 + 52, 5); // ThreadState = Waiting

						cursor += entrySize;
					}
					this.returnStdcall(cpu, 0, 4); // STATUS_SUCCESS
					return;
				}
				if (
					await this.libernt.dispatch(
						'ntdll.dll',
						'NtQuerySystemInformation',
						cpu,
						this.mem,
						this.kernel,
						this.boundReadArg,
						this.boundReturnStdcall,
						this.boundReturnCdecl,
					)
				) {
					return;
				}
				this.returnStdcall(cpu, 0xc000_0003, 4); // STATUS_INVALID_INFO_CLASS
				return;
			}

			case 'NtShutdownSystem':
			case 'ZwShutdownSystem': {
				const action = this.readArg(cpu, 0) >>> 0;
				// SHUTDOWN_ACTION: 0 = ShutdownNoReboot, 1 = ShutdownReboot, 2 = ShutdownPowerOff
				const flags = action === 1 ? 0x0002 : action === 2 ? 0x0008 : 0x0001;
				this.callbacks.onShutdown?.(flags);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			default: {
				if (
					await this.libernt.dispatch(
						'ntdll.dll',
						fn,
						cpu,
						this.mem,
						this.kernel,
						this.boundReadArg,
						this.boundReturnStdcall,
						this.boundReturnCdecl,
					)
				) {
					return;
				}
				if (
					tryDispatchExplorerDll(
						'ntdll.dll',
						fn,
						cpu,
						this.mem,
						this.boundReadArg,
						this.boundReturnStdcall,
					)
				) {
					return;
				}
				if (fn.startsWith('Rtl')) {
					const rtlArgs = [
						this.readArg(cpu, 0),
						this.readArg(cpu, 1),
						this.readArg(cpu, 2),
						this.readArg(cpu, 3),
						this.readArg(cpu, 4),
						this.readArg(cpu, 5),
						this.readArg(cpu, 6),
						this.readArg(cpu, 7),
					];
					const rtlRes = tryDispatchRtl(fn, rtlArgs, this.ntdllRtl);
					if (rtlRes) {
						this.returnStdcall(cpu, rtlRes.returnValue, rtlRes.stackBytes >>> 2);
						return;
					}
				}

				// the bridge marshals PE32 structure layouts only, so x64 callers keep the catalog path
				if (isNtdllBridgeName(fn) && !(cpu as unknown as { isX64?: boolean }).isX64) {
					const bridgeArgs: number[] = [];
					for (let i = 0; i < 7; i++) bridgeArgs.push(this.readArg(cpu, i));
					const res = await this.ntdllBridge.tryDispatch(fn, bridgeArgs);
					if (res) {
						if (res.edx !== undefined) cpu.edx = res.edx >>> 0;
						if (res.ecx !== undefined) cpu.ecx = res.ecx >>> 0;
						if (res.ebx !== undefined) cpu.ebx = res.ebx >>> 0;
						this.returnStdcall(cpu, res.returnValue, res.stackBytes >>> 2);
						return;
					}
				}
				if (allowUnhandled) {
					this.lastDispatchHandled = false;
					return;
				}
				if (this.tryCatalogFallback(cpu, 'ntdll.dll', fn)) return;
				return this.unresolvedImport(cpu, 'ntdll.dll', fn);
			}
		}
	}

	// =========================================================================
	// comdlg32.dll
	// =========================================================================
	private readDoubleNullFilter(ptr: number, isWide: boolean): Win32FileDialogFilter[] {
		if (ptr === 0) return [];
		const filters: Win32FileDialogFilter[] = [];
		const step = isWide ? 2 : 1;
		let offset = ptr;
		for (let guard = 0; guard < 64; guard++) {
			const name = this.readStr(offset, isWide, 256);
			if (name.length === 0) break;
			offset = (offset + (name.length + 1) * step) >>> 0;
			const patternStr = this.readStr(offset, isWide, 256);
			if (patternStr.length === 0) break;
			offset = (offset + (patternStr.length + 1) * step) >>> 0;
			const patterns = patternStr
				.split(';')
				.map((p) => p.trim())
				.filter((p) => p.length > 0);
			filters.push({ name, patterns });
		}
		return filters;
	}

	private async dispatchComdlg32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'GetOpenFileNameA':
			case 'GetOpenFileNameW':
			case 'GetSaveFileNameA':
			case 'GetSaveFileNameW': {
				const isWide = fn === 'GetOpenFileNameW' || fn === 'GetSaveFileNameW';
				const mode: 'open' | 'save' = fn.startsWith('GetSave') ? 'save' : 'open';
				const lpofn = this.readArg(cpu, 0);
				if (lpofn === 0 || !this.callbacks.onFileDialog) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const lpstrFilter = this.mem.readU32(lpofn + 12);
				const lpstrFile = this.mem.readU32(lpofn + 28);
				const nMaxFile = this.mem.readU32(lpofn + 32);
				const lpstrFileTitle = this.mem.readU32(lpofn + 36);
				const nMaxFileTitle = this.mem.readU32(lpofn + 40);
				const lpstrInitialDir = this.mem.readU32(lpofn + 44);
				const lpstrTitle = this.mem.readU32(lpofn + 48);
				const lpstrDefExt = this.mem.readU32(lpofn + 60);

				const filters = this.readDoubleNullFilter(lpstrFilter, isWide);
				const defaultFile = lpstrFile !== 0 ? this.readStr(lpstrFile, isWide, Math.min(nMaxFile || 260, 1024)) : '';
				const initialDir = lpstrInitialDir !== 0 ? this.readStr(lpstrInitialDir, isWide, 1024) : '';
				const title = lpstrTitle !== 0 ? this.readStr(lpstrTitle, isWide, 256) : (mode === 'save' ? 'Save As' : 'Open');
				const defaultExt = lpstrDefExt !== 0 ? this.readStr(lpstrDefExt, isWide, 64) : '';

				const chosen = await this.callbacks.onFileDialog({
					mode,
					title,
					filters,
					defaultFile,
					defaultExt,
					initialDir,
				});
				if (!chosen) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}

				if (lpstrFile !== 0 && nMaxFile > 0) {
					this.writeStr(lpstrFile, chosen, isWide, nMaxFile);
				}
				const lastSlash = Math.max(chosen.lastIndexOf('\\'), chosen.lastIndexOf('/'));
				const fileOffset = lastSlash >= 0 ? lastSlash + 1 : 0;
				const dotIdx = chosen.lastIndexOf('.');
				const fileExt = dotIdx > fileOffset ? dotIdx + 1 : 0;
				// Persist nFilterIndex (lpofn + 24), matching extension if unset
				let filterIndex = this.mem.readU32(lpofn + 24);
				if (filters.length > 0) {
					const chosenExt = fileExt > 0 ? chosen.slice(fileExt).toLowerCase() : '';
					if (chosenExt) {
						const matchedIdx = filters.findIndex((f) =>
							f.patterns.some((p) => {
								const clean = p.trim().toLowerCase();
								return clean === `*.${chosenExt}` || clean === '*.*' || clean === '*';
							}),
						);
						if (matchedIdx >= 0) filterIndex = matchedIdx + 1;
					}
					if (filterIndex === 0) filterIndex = 1;
					this.mem.writeU32(lpofn + 24, filterIndex >>> 0);
				}
				this.mem.writeU16(lpofn + 56, fileOffset & 0xffff);
				this.mem.writeU16(lpofn + 58, fileExt & 0xffff);
				if (lpstrFileTitle !== 0 && nMaxFileTitle > 0) {
					const base = chosen.slice(fileOffset);
					this.writeStr(lpstrFileTitle, base, isWide, nMaxFileTitle);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'ChooseColorA':
			case 'ChooseColorW': {
				const lpcc = this.readArg(cpu, 0);
				if (lpcc === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const existing = this.mem.readU32(lpcc + 12) & 0x00ff_ffff;
				const lpCustColors = this.mem.readU32(lpcc + 16);
				const flags = this.mem.readU32(lpcc + 20);
				if (this.callbacks.onColorDialog) {
					const customColors: number[] = [];
					if (lpCustColors !== 0) {
						for (let i = 0; i < 16; i++) {
							customColors.push(this.mem.readU32((lpCustColors + i * 4) >>> 0) & 0x00ff_ffff);
						}
					}
					const chosen = await this.callbacks.onColorDialog({
						rgbColor: existing,
						customColors: customColors.length > 0 ? customColors : undefined,
						flags,
					});
					if (chosen === null || chosen === undefined) {
						this.returnStdcall(cpu, 0, 1);
						return;
					}
					this.mem.writeU32(lpcc + 12, chosen & 0x00ff_ffff);
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				// Headless fallback: preserve caller's rgbResult at +12 and return TRUE.
				this.mem.writeU32(lpcc + 12, existing);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'ChooseFontA':
			case 'ChooseFontW': {
				const isWide = fn === 'ChooseFontW';
				const lpcf = this.readArg(cpu, 0);
				if (lpcf === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const lpLogFont = this.mem.readU32(lpcf + 12);
				const rawPointSize = this.mem.readI32(lpcf + 16);
				const flags = this.mem.readU32(lpcf + 20);
				const rgbColors = this.mem.readU32(lpcf + 24) & 0x00ff_ffff;

				const initHeight = lpLogFont !== 0 ? this.mem.readI32(lpLogFont + 0) : 0;
				const initWeight = lpLogFont !== 0 ? this.mem.readI32(lpLogFont + 16) : 400;
				const initItalic = lpLogFont !== 0 ? this.mem.readU8(lpLogFont + 20) !== 0 : false;
				const initUnderline = lpLogFont !== 0 ? this.mem.readU8(lpLogFont + 21) !== 0 : false;
				const initStrikeOut = lpLogFont !== 0 ? this.mem.readU8(lpLogFont + 22) !== 0 : false;
				const initFaceName = lpLogFont !== 0 ? this.readStr(lpLogFont + 28, isWide, 32).trim() : '';

				let initPointSize = 10;
				if (initHeight !== 0) {
					initPointSize = Math.max(6, Math.min(144, Math.round((Math.abs(initHeight) * 72) / 96)));
				} else if (rawPointSize > 0) {
					initPointSize = Math.max(6, Math.min(144, Math.round(rawPointSize / 10)));
				}

				if (this.callbacks.onFontDialog) {
					const availableFonts = this.getEnumeratedFonts().map((f) => f.name);
					const chosen = await this.callbacks.onFontDialog({
						faceName: initFaceName || 'Lucida Console',
						pointSize: initPointSize,
						weight: initWeight || 400,
						italic: initItalic,
						underline: initUnderline,
						strikeOut: initStrikeOut,
						rgbColors,
						flags,
						availableFonts,
					});
					if (!chosen) {
						this.returnStdcall(cpu, 0, 1);
						return;
					}
					const pt = Math.max(6, Math.min(144, Math.round(chosen.pointSize || 10)));
					const lfHeight = -Math.round((pt * 96) / 72);
					const lfWeight = chosen.weight >= 600 ? 700 : 400;
					const faceName = (chosen.faceName || 'Arial').slice(0, 31);
					if (lpLogFont !== 0) {
						this.mem.writeU32(lpLogFont + 0, lfHeight >>> 0);
						this.mem.writeU32(lpLogFont + 16, lfWeight >>> 0);
						this.mem.writeU8(lpLogFont + 20, chosen.italic ? 1 : 0);
						this.mem.writeU8(lpLogFont + 21, chosen.underline ? 1 : 0);
						this.mem.writeU8(lpLogFont + 22, chosen.strikeOut ? 1 : 0);
						this.writeStr(lpLogFont + 28, faceName, isWide, 32);
					}
					this.mem.writeU32(lpcf + 16, (pt * 10) >>> 0);
					if (chosen.rgbColors !== undefined) {
						this.mem.writeU32(lpcf + 24, chosen.rgbColors & 0x00ff_ffff);
					}
					this.returnStdcall(cpu, 1, 1);
					return;
				}

				// Headless fallback when no onFontDialog callback is wired.
				if (lpLogFont !== 0) {
					if (initHeight === 0) {
						this.mem.writeU32(lpLogFont + 0, -13 >>> 0); // lfHeight
					}
					if (initWeight === 0) {
						this.mem.writeU32(lpLogFont + 16, 400); // lfWeight = FW_NORMAL
					}
					if (!initFaceName) {
						this.writeStr(lpLogFont + 28, 'Arial', isWide, 32);
					}
				}
				if (rawPointSize === 0) {
					this.mem.writeU32(lpcf + 16, 100); // iPointSize = 10pt
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'FindTextA':
			case 'FindTextW':
			case 'ReplaceTextA':
			case 'ReplaceTextW': {
				const isWide = fn === 'FindTextW' || fn === 'ReplaceTextW';
				const isReplace = fn === 'ReplaceTextA' || fn === 'ReplaceTextW';
				const lpfr = this.readArg(cpu, 0);
				if (lpfr === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const ownerHwnd = this.mem.readU32(lpfr + 4) || this.activeHwnd;
				const flags = this.mem.readU32(lpfr + 12);
				const lpstrFindWhat = this.mem.readU32(lpfr + 16);
				const lpstrReplaceWith = this.mem.readU32(lpfr + 20);
				const wFindWhatLen = this.mem.readU16(lpfr + 24);
				const wReplaceWithLen = this.mem.readU16(lpfr + 26);
				const findInit = lpstrFindWhat !== 0 ? this.readStr(lpstrFindWhat, isWide, wFindWhatLen || 256) : '';
				const replaceInit = isReplace && lpstrReplaceWith !== 0 ? this.readStr(lpstrReplaceWith, isWide, wReplaceWithLen || 256) : '';

				const msgKey = 'commdlg_findreplace';
				let msgId = this.registeredMessages.get(msgKey);
				if (msgId === undefined) {
					msgId = this.nextRegisteredMessage++;
					this.registeredMessages.set(msgKey, msgId);
				}

				const dlgW = 360;
				const dlgH = isReplace ? 156 : 126;
				const dlgHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const dlgSurf = createSurface(dlgW, dlgH, this.gdi.getSysColor(15));
				this.windows.set(dlgHwnd, {
					hwnd: dlgHwnd,
					parentHwnd: ownerHwnd,
					className: '#32770',
					isStandardControl: false,
					text: isReplace ? 'Replace' : 'Find',
					x: 80,
					y: 80,
					width: dlgW,
					height: dlgH,
					style: WS_VISIBLE | WS_POPUP | 0x00c0_0000 | 0x0008_0000,
					exStyle: 0,
					controlId: 0,
					visible: true,
					enabled: true,
					wndProc: 0,
					hMenu: 0,
					framebuffer: dlgSurf.rgba,
					surface: dlgSurf,
					dirty: true,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
				});

				const addChild = (
					className: string,
					text: string,
					x: number,
					y: number,
					w: number,
					h: number,
					style: number,
					controlId: number,
					checkedState = 0,
				): number => {
					const ch = this.nextHwnd;
					this.nextHwnd += 4;
					const s = createSurface(Math.max(1, w), Math.max(1, h), 0xffffff);
					this.windows.set(ch, {
						hwnd: ch,
						parentHwnd: dlgHwnd,
						className,
						isStandardControl: true,
						text,
						x,
						y,
						width: w,
						height: h,
						style: WS_VISIBLE | WS_CHILD | style,
						exStyle: 0,
						controlId,
						visible: true,
						enabled: true,
						wndProc: 0,
						hMenu: 0,
						framebuffer: s.rgba,
						surface: s,
						dirty: false,
						userData: 0,
						checkedState,
						extraBytes: new Map(),
					});
					return ch;
				};

				addChild('STATIC', 'Fi&nd what:', 10, 14, 70, 18, 0, 1088);
				const findEditHwnd = addChild('EDIT', findInit, 84, 12, 174, 20, 0x0080 /* ES_AUTOHSCROLL */, 1152);
				let replaceEditHwnd = 0;
				if (isReplace) {
					addChild('STATIC', 'Re&place with:', 10, 42, 70, 18, 0, 1089);
					replaceEditHwnd = addChild('EDIT', replaceInit, 84, 40, 174, 20, 0x0080, 1153);
				}
				const chkY = isReplace ? 72 : 46;
				const wholeWordHwnd = addChild('BUTTON', 'Match &whole word only', 10, chkY, 150, 18, 0x0003 /* BS_AUTOCHECKBOX */, 1040, (flags & 0x02) !== 0 ? 1 : 0);
				const matchCaseHwnd = addChild('BUTTON', 'Match &case', 10, chkY + 22, 120, 18, 0x0003 /* BS_AUTOCHECKBOX */, 1041, (flags & 0x04) !== 0 ? 1 : 0);

				addChild('BUTTON', '&Find Next', 268, 10, 80, 23, 0x0001 /* BS_DEFPUSHBUTTON */, 1);
				if (isReplace) {
					addChild('BUTTON', '&Replace', 268, 38, 80, 23, 0, 1024);
					addChild('BUTTON', 'Replace &All', 268, 66, 80, 23, 0, 1025);
					addChild('BUTTON', 'Cancel', 268, 94, 80, 23, 0, 2);
				} else {
					addChild('BUTTON', 'Cancel', 268, 38, 80, 23, 0, 2);
				}

				this.findReplaceDialogs.set(dlgHwnd, {
					lpfr,
					isWide,
					ownerHwnd,
					isReplace,
					msgId,
					findEditHwnd,
					replaceEditHwnd,
					matchCaseHwnd,
					wholeWordHwnd,
				});
				this.activeHwnd = dlgHwnd;
				this.emitWindowTree();
				this.returnStdcall(cpu, dlgHwnd, 1);
				return;
			}

			case 'PageSetupDlgA':
			case 'PageSetupDlgW': {
				const lppsd = this.readArg(cpu, 0);
				if (lppsd === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				// Populate default US Letter paper size (8500 x 11000 thousandths of inch) and 1-inch margins if unset
				if (this.mem.readI32(lppsd + 20) === 0 && this.mem.readI32(lppsd + 24) === 0) {
					this.mem.writeU32(lppsd + 20, 8500);
					this.mem.writeU32(lppsd + 24, 11000);
				}
				if (
					this.mem.readI32(lppsd + 44) === 0 &&
					this.mem.readI32(lppsd + 48) === 0 &&
					this.mem.readI32(lppsd + 52) === 0 &&
					this.mem.readI32(lppsd + 56) === 0
				) {
					this.mem.writeU32(lppsd + 44, 1000);
					this.mem.writeU32(lppsd + 48, 1000);
					this.mem.writeU32(lppsd + 52, 1000);
					this.mem.writeU32(lppsd + 56, 1000);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'PrintDlgA':
			case 'PrintDlgW': {
				const lppd = this.readArg(cpu, 0);
				if (lppd === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const flags = this.mem.readU32(lppd + 20);
				if ((flags & 0x0000_0100) !== 0 /* PD_RETURNDC */ && this.mem.readU32(lppd + 16) === 0) {
					const hdc = this.gdi.createCompatibleDc(0);
					this.mem.writeU32(lppd + 16, hdc >>> 0);
				}
				if (this.mem.readU16(lppd + 32) === 0) {
					this.mem.writeU16(lppd + 32, 1); // nCopies
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'PrintDlgExA':
			case 'PrintDlgExW': {
				const lppdex = this.readArg(cpu, 0);
				if (lppdex === 0) {
					this.returnStdcall(cpu, 0x8007_0057, 1); // E_INVALIDARG
					return;
				}
				const flags = this.mem.readU32(lppdex + 20);
				if ((flags & 0x0000_0100) !== 0 /* PD_RETURNDC */ && this.mem.readU32(lppdex + 16) === 0) {
					const hdc = this.gdi.createCompatibleDc(0);
					this.mem.writeU32(lppdex + 16, hdc >>> 0);
				}
				this.mem.writeU32(lppdex + 80, 1); // dwResultAction = PD_RESULT_PRINT
				this.returnStdcall(cpu, 0, 1); // S_OK
				return;
			}

			case 'CommDlgExtendedError': {
				this.returnStdcall(cpu, 0, 0);
				return;
			}

			case 'GetFileTitleA':
			case 'GetFileTitleW': {
				const isWide = fn === 'GetFileTitleW';
				const lpFile = this.readArg(cpu, 0);
				const lpTitle = this.readArg(cpu, 1);
				const cBuf = this.readArg(cpu, 2) & 0xffff;
				const full = this.readStr(lpFile, isWide);
				const base = full.split(/[\\/]/).pop() ?? full;
				if (lpTitle === 0 || cBuf === 0) {
					this.returnStdcall(cpu, base.length + 1, 3);
					return;
				}
				this.writeStr(lpTitle, base, isWide, cBuf);
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			default:
				if (this.tryCatalogFallback(cpu, 'comdlg32.dll', fn)) return;
				return this.unresolvedImport(cpu, 'comdlg32.dll', fn);
		}
	}

	// =========================================================================
	// winspool.drv
	// =========================================================================
	private dispatchWinspool(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'OpenPrinterA':
			case 'OpenPrinterW': {
				const phPrinter = this.readArg(cpu, 1);
				if (phPrinter !== 0) this.mem.writeU32(phPrinter, 0);
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'ClosePrinter': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetPrinterDriverA':
			case 'GetPrinterDriverW': {
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			default:
				if (this.tryCatalogFallback(cpu, 'winspool.drv', fn)) return;
				return this.unresolvedImport(cpu, 'winspool.drv', fn);
		}
	}

	// =========================================================================
	// vdmdbg.dll
	// =========================================================================
	private dispatchVdmdbg(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'VDMEnumTaskWOWEx': {
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'VDMTerminateTaskWOW': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			default:
				if (this.tryCatalogFallback(cpu, 'vdmdbg.dll', fn)) return;
				return this.unresolvedImport(cpu, 'vdmdbg.dll', fn);
		}
	}

	// =========================================================================
	// winsta.dll
	// =========================================================================
	private dispatchWinsta(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'WinStationGetProcessSid': {
				// (hServer, ProcessId, FILETIME ProcessStartTime [2 dwords], pProcessUserSid, dwSidSize) = 6 dwords
				const pSize = this.readArg(cpu, 5);
				if (pSize !== 0) this.mem.writeU32(pSize, 0);
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'WinStationOpenServerW':
			case 'WinStationOpenServerA': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'WinStationCloseServer': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'WinStationQueryInformationW':
			case 'WinStationQueryInformationA': {
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'WinStationIsSessionRemoteable': {
				const pRemoteable = this.readArg(cpu, 2);
				if (pRemoteable !== 0) this.mem.writeU8(pRemoteable, 0);
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			default:
				if (this.tryCatalogFallback(cpu, 'winsta.dll', fn)) return;
				return this.unresolvedImport(cpu, 'winsta.dll', fn);
		}
	}

	private mfcModuleStateAddr = 0;

	private getMfcModuleState(): number {
		if (this.mfcModuleStateAddr === 0) {
			this.mfcModuleStateAddr = this.mem.heapAlloc(0x4000, true);
			// Populate common AFX_MODULE_STATE fields: hCurrentInstanceHandle / hCurrentResourceHandle
			this.mem.writeU32(this.mfcModuleStateAddr + 0x04, this.mainModuleBase >>> 0);
			this.mem.writeU32(this.mfcModuleStateAddr + 0x08, this.mainModuleBase >>> 0);
			this.mem.writeU32(this.mfcModuleStateAddr + 0x0c, this.mainModuleBase >>> 0);
		}
		return this.mfcModuleStateAddr;
	}

	private dispatchMfc(cpu: X86Cpu, dll: string, fn: string): void {
		const isMfc42 = dll.startsWith('mfc42');
		const isMfc40 = dll.startsWith('mfc40');
		const isMfc30 = dll.startsWith('mfc30');

		// AfxGetModuleState() -> AFX_MODULE_STATE* (0 args)
		if (
			fn === 'AfxGetModuleState' ||
			(isMfc42 && (fn === 'Ordinal#1165' || fn === 'Ordinal#1166' || fn === 'Ordinal#1168')) ||
			(isMfc40 && (fn === 'Ordinal#1035' || fn === 'Ordinal#1036')) ||
			(isMfc30 && fn === 'Ordinal#369')
		) {
			this.returnStdcall(cpu, this.getMfcModuleState(), 0);
			return;
		}

		// AfxSetModuleState(AFX_MODULE_STATE*) -> AFX_MODULE_STATE* (1 arg)
		if (
			fn === 'AfxSetModuleState' ||
			(isMfc42 && fn === 'Ordinal#1433') ||
			(isMfc40 && fn === 'Ordinal#1276')
		) {
			const prev = this.getMfcModuleState();
			const next = this.readArg(cpu, 0);
			if (next !== 0) this.mfcModuleStateAddr = next;
			this.returnStdcall(cpu, prev, 1);
			return;
		}

		// AfxWinMain(HINSTANCE, HINSTANCE, LPTSTR, int) -> int (4 stdcall args)
		if (
			fn === 'AfxWinMain' ||
			(isMfc42 && (fn === 'Ordinal#1569' || fn === 'Ordinal#1576')) ||
			(isMfc40 && fn === 'Ordinal#1400') ||
			(isMfc30 && fn === 'Ordinal#587')
		) {
			this.returnStdcall(cpu, 0, 4);
			return;
		}

		// MFC42 operator new / operator delete (cdecl)
		if (isMfc42 && (fn === 'Ordinal#823' || fn === 'Ordinal#824')) {
			const size = Math.max(1, this.readArg(cpu, 0) >>> 0);
			this.returnCdecl(cpu, this.mem.heapAlloc(size, true));
			return;
		}
		if (isMfc42 && (fn === 'Ordinal#825' || fn === 'Ordinal#826')) {
			const ptr = this.readArg(cpu, 0);
			if (ptr !== 0) this.mem.heapFree(ptr);
			this.returnCdecl(cpu, 0);
			return;
		}

		// Known 4-arg thiscall MFC42 constructors (returns this in EAX)
		if (isMfc42 && fn === 'Ordinal#520') {
			// CSingleDocTemplate::CSingleDocTemplate(nIDResource, pDocClass, pFrameClass, pViewClass)
			this.returnStdcall(cpu, cpu.ecx >>> 0, 4);
			return;
		}

		// Known 1-arg thiscall/stdcall MFC42 constructors & registration helpers
		if (
			isMfc42 &&
			(fn === 'Ordinal#415' || // CPtrList / CMap / CList ctor(int nBlockSize)
				fn === 'Ordinal#561' || // CWinApp::CWinApp(LPCTSTR lpszAppName)
				fn === 'Ordinal#861' || // CString::operator=(LPCTSTR)
				fn === 'Ordinal#1633' || // CGdiObject::Attach / CString helper(1 arg)
				fn === 'Ordinal#6567') // AFX static init helper(void*)
		) {
			this.returnStdcall(cpu, cpu.ecx >>> 0, 1);
			return;
		}

		// Known 0-arg thiscall MFC42 constructors / destructors (returns this in EAX)
		if (
			isMfc42 &&
			(fn === 'Ordinal#296' ||
				fn === 'Ordinal#323' ||
				fn === 'Ordinal#414' ||
				fn === 'Ordinal#459' ||
				fn === 'Ordinal#535' || // CString::CString()
				fn === 'Ordinal#540' || // CString::CString(void)
				fn === 'Ordinal#800') // CString::~CString()
		) {
			this.returnStdcall(cpu, cpu.ecx >>> 0, 0);
			return;
		}

		if (this.tryCatalogFallback(cpu, dll, fn)) return;

		// Safe fallback for remaining MFC ordinals: return `this` (ECX) if plausible pointer else 0,
		// without throwing an unhandled import error.
		const ecx = cpu.ecx >>> 0;
		const retVal = ecx >= 0x0001_0000 && ecx < 0xf000_0000 ? ecx : 0;
		this.returnCdecl(cpu, retVal);
	}

	private tryDispatchUserEnv(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			case 'LoadUserProfileA':
			case 'LoadUserProfileW': {
				const isWide = fn === 'LoadUserProfileW';
				const hToken = this.readArg(cpu, 0) >>> 0;
				const lpProfileInfo = this.readArg(cpu, 1) >>> 0;
				if (lpProfileInfo === 0) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const userNamePtr = this.mem.readU32(lpProfileInfo + 8);
				const username = userNamePtr !== 0 ? this.readStr(userNamePtr, isWide) : 'User';
				const hProfile = 0x8000_0001; // HKEY_CURRENT_USER
				this.mem.writeU32(lpProfileInfo + 28, hProfile);
				this.loadedUserProfiles.set(hProfile, { token: hToken, username, hProfile });
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'UnloadUserProfile': {
				const hProfile = this.readArg(cpu, 1) >>> 0;
				this.loadedUserProfiles.delete(hProfile);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private tryDispatchWtsApi32(cpu: X86Cpu, fn: string): boolean {
		switch (fn) {
			case 'WTSGetActiveConsoleSessionId': {
				this.returnStdcall(cpu, 1, 0);
				return true;
			}
			case 'WTSEnumerateSessionsA':
			case 'WTSEnumerateSessionsW': {
				const isWide = fn === 'WTSEnumerateSessionsW';
				const ppSessionInfo = this.readArg(cpu, 3);
				const pCount = this.readArg(cpu, 4);
				if (ppSessionInfo === 0 || pCount === 0) {
					this.mem.setLastError(87);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const sessions = [
					{ id: 0, name: 'Services', state: WTS_DISCONNECTED },
					{ id: 1, name: 'Console', state: WTS_ACTIVE },
				];
				const structBytes = sessions.length * 12;
				const charBytes = isWide ? 2 : 1;
				let stringBytes = 0;
				for (const s of sessions) {
					stringBytes += (s.name.length + 1) * charBytes;
				}
				const block = this.mem.heapAlloc(structBytes + stringBytes, true);
				let strCursor = block + structBytes;
				for (let i = 0; i < sessions.length; i++) {
					const s = sessions[i];
					const entryAddr = block + i * 12;
					this.writeStr(strCursor, s.name, isWide, s.name.length + 1);
					this.mem.writeU32(entryAddr, s.id >>> 0);
					this.mem.writeU32(entryAddr + 4, strCursor >>> 0);
					this.mem.writeU32(entryAddr + 8, s.state >>> 0);
					strCursor += (s.name.length + 1) * charBytes;
				}
				this.mem.writeU32(ppSessionInfo, block >>> 0);
				this.mem.writeU32(pCount, sessions.length);
				this.returnStdcall(cpu, 1, 5);
				return true;
			}
			case 'WTSRegisterSessionNotification': {
				const hwnd = this.readArg(cpu, 0) >>> 0;
				const dwFlags = this.readArg(cpu, 1) >>> 0;
				this.wtsNotificationWindows.set(hwnd, dwFlags);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'WTSUnRegisterSessionNotification': {
				const hwnd = this.readArg(cpu, 0) >>> 0;
				this.wtsNotificationWindows.delete(hwnd);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			default:
				return false;
		}
	}
}
