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
	type RegValue,
} from '../types';
import { GuestMemory } from './memory';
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
	type GdiRect,
	type GdiSurface,
} from './gdi';
import { Win32AudioEngine, type OnAudioPlayCallback } from './audio';
import { Win32ThreadManager } from './threading';
import { Win32NetEngine, type WinNetTransport } from './winNet';
import { Win32GraphicsEngine } from './winGraphics';
import { LiberNtDllPack } from './liberntDlls';
import { Win32PipeManager, resolveWinDevicePath } from './winPipes';
import { MsvcrtStdio } from './msvcrtStdio';
import { parseDialogTemplate, type ParsedDialogTemplate } from './resources';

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
const RT_MENU = 4;
const RT_DIALOG = 5;
const RT_STRING = 6;
const RT_ACCELERATOR = 9;

// DirectDraw return codes
const DD_OK = 0;
const DDERR_INVALIDPARAMS = 0x8007_0057;

const STANDARD_WIN32_CONTROL_CLASSES = new Set([
	'button',
	'edit',
	'static',
	'listbox',
	'combobox',
	'scrollbar',
	'msctls_statusbar32',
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
	statusParts?: string[];
	listItems?: string[];
	selectedIndex?: number;
	minWidth?: number;
	minHeight?: number;
	hasExplicitSize?: boolean;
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
}

export interface GuestWindow {
	hwnd: number;
	parentHwnd: number;
	className: string;
	isStandardControl: boolean;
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
	hasExplicitSize?: boolean;
	userData: number;
	checkedState: number;
	extraBytes: Map<number, number>;
	tabs?: Win32TabControlSnapshot;
	listView?: Win32ListViewSnapshot;
	statusParts?: string[];
	listItems?: string[];
	listItemData?: number[];
	selectedIndex?: number;
	minTrackWidth?: number;
	minTrackHeight?: number;
	editTextHandle?: number;
	editTextHandleWide?: boolean;
	editModified?: boolean;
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

interface DirectDrawObject {
	objAddr: number;
	refCount: number;
	hwnd: number;
	width: number;
	height: number;
	bpp: number;
}

interface DirectDrawSurfaceObject {
	objAddr: number;
	refCount: number;
	dd: DirectDrawObject;
	width: number;
	height: number;
	bpp: number;
	pitch: number;
	pixelAddr: number;
	isPrimary: boolean;
	backBuffer: DirectDrawSurfaceObject | null;
	colorKey: number;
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

export interface Win32HleCallbacks {
	onStdout?: (text: string) => void;
	onStderr?: (text: string) => void;
	onFramebufferUpdate?: (hwnd: number, width: number, height: number, rgba: Uint8ClampedArray) => void;
	onWindowTreeUpdate?: (tree: Win32WindowTreeSnapshot) => void;
	onMessageBox?: (event: Win32MessageBoxEvent) => number | void;
	onOpenHelp?: (req: Win32HelpRequest) => void;
	onFileDialog?: (req: Win32FileDialogRequest) => Promise<string | null> | string | null;
	onInvokeWndProc?: (wndProc: number, hwnd: number, msg: number, wParam: number, lParam: number) => Promise<number>;
	onAudioPlay?: OnAudioPlayCallback;
}

export type Win32CompatProfile = 'win95' | 'win98' | 'winme' | 'winnt4' | 'win2k' | 'winxp';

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
	compatProfile?: Win32CompatProfile;
	cpuCount?: number;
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
	readonly callbacks: Win32HleCallbacks;
	readonly gdi: GdiEngine;
	readonly audio: Win32AudioEngine;
	readonly threads: Win32ThreadManager;
	readonly net: Win32NetEngine;
	readonly graphics: Win32GraphicsEngine;
	readonly libernt: LiberNtDllPack;
	readonly pipes: Win32PipeManager;
	readonly msvcrt: MsvcrtStdio;
	compatProfile: Win32CompatProfile;
	cpuCount: number;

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
	private readonly pid = 1200;
	private readonly tid = 1204;

	// Standard handles (mutable via SetStdHandle)
	private stdInHandle = HANDLE_STDIN;
	private stdOutHandle = HANDLE_STDOUT;
	private stdErrHandle = HANDLE_STDERR;

	// File handles: guest Win32 handle -> { ntHandle, posixPath, position }
	private nextGuestFileHandle = 0x100;
	private readonly fileHandles = new Map<number, { ntHandle: number; posixPath: string; position: number }>();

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

	// Windowing, input, timers, dialogs, clipboard
	private readonly windowClasses = new Map<string, GuestWindowClass>();
	private readonly windows = new Map<number, GuestWindow>();
	private readonly menus = new Map<number, GuestMenu>();
	private readonly timers = new Map<string, GuestTimer>();
	private readonly messageQueue: Win32QueuedMessage[] = [];
	private readonly keyState = new Uint8Array(256);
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
	private activeDialogResult: number | null = null;
	private activeDialogHwnd = 0;
	interactiveMode = false;
	waitingForMessage = false;
	inCooperativeThread = false;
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
	private nextIconHandle = 0x0001_2000;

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
	private readonly fileMappings = new Map<number, { fileHandle: number; size: number }>();
	private nextFileMapping = 0x0007_0010;
	private readonly findHandles = new Map<number, { entries: string[]; index: number }>();
	private nextFindHandle = 0x0007_8010;
	private readonly imageLists = new Map<number, { cx: number; cy: number; bkColor: number; icons: number[] }>();
	private nextImageList = 0x0009_0010;

	// DirectDraw COM state
	private ddVtableAddr = 0;
	private ddsVtableAddr = 0;
	private readonly ddObjects = new Map<number, DirectDrawObject>();
	private readonly ddsObjects = new Map<number, DirectDrawSurfaceObject>();

	// MSVCRT state
	private randSeed = 1;
	private fmodeAddr = 0;
	private commodeAddr = 0;

	exited = false;
	exitCode = 0;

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
		this.cpuCount = Math.max(
			1,
			Math.min(
				32,
				Math.floor(
					options.cpuCount !== undefined && Number.isFinite(options.cpuCount)
						? options.cpuCount
						: defaultHostCpuCount(),
				),
			),
		);

		this.gdi = new GdiEngine();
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
		this.libernt = new LiberNtDllPack(this.imports);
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
			},
		});

		if (options.stdin !== undefined) {
			this.stdinBuffer = typeof options.stdin === 'string' ? this.enc.encode(options.stdin) : options.stdin;
		}

		// Pre-register built-in standard Win32 control classes
		for (const cls of STANDARD_WIN32_CONTROL_CLASSES) {
			this.windowClasses.set(cls, {
				className: cls.toUpperCase(),
				wndProc: 0,
				style: 0,
				hBrush: (0x8000_0000 | WHITE_BRUSH) >>> 0,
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
		if (msg.message === WM_KEYDOWN || msg.message === WM_KEYUP) {
			const vk = msg.wParam & 0xff;
			const state = msg.message === WM_KEYDOWN ? 0x81 : 0x00;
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
			msg.message === WM_RBUTTONUP
		) {
			this.cursorX = msg.ptX;
			this.cursorY = msg.ptY;
			if (msg.message === WM_LBUTTONDOWN) this.keyState[0x01] = 0x81;
			if (msg.message === WM_LBUTTONUP) this.keyState[0x01] = 0x00;
			if (msg.message === WM_RBUTTONDOWN) this.keyState[0x02] = 0x81;
			if (msg.message === WM_RBUTTONUP) this.keyState[0x02] = 0x00;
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
			const proc = targetWin && targetWin.wndProc !== 0 ? targetWin.wndProc : modal.dlgProc;
			const targetHwnd = targetWin ? targetWin.hwnd : modal.hwnd;
			if (proc !== 0 && this.callbacks.onInvokeWndProc) {
				await this.callbacks.onInvokeWndProc(proc, targetHwnd, msg.message, msg.wParam, msg.lParam);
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
		tabWin.tabs.selectedIndex = index;
		const parent = this.windows.get(tabWin.parentHwnd);
		if (parent && parent.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
			// Allocate NMHDR { hwndFrom, idFrom, code = TCN_SELCHANGE (-551 = 0xFFFFFDD9) }
			const nmhdr = this.mem.heapAlloc(12, true);
			this.mem.writeU32(nmhdr + 0, tabWin.hwnd);
			this.mem.writeU32(nmhdr + 4, tabWin.controlId);
			this.mem.writeU32(nmhdr + 8, 0xffff_fdd9); // TCN_SELCHANGE
			await this.callbacks.onInvokeWndProc(parent.wndProc, parent.hwnd, 0x004e /* WM_NOTIFY */, tabWin.controlId, nmhdr);
			this.mem.heapFree(nmhdr);
		}
		this.emitWindowTree();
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
				if (minX > 0 && minX < 2048) {
					if (win.minTrackWidth !== minX) this.windowTreeVersion++;
					win.minTrackWidth = minX;
					nw = Math.max(nw, minX);
				}
				if (minY > 0 && minY < 2048) {
					if (win.minTrackHeight !== minY) this.windowTreeVersion++;
					win.minTrackHeight = minY;
					nh = Math.max(nh, minY);
				}
				if (maxX >= nw && maxX <= 8192) {
					nw = Math.min(nw, maxX);
				}
				if (maxY >= nh && maxY <= 8192) {
					nh = Math.min(nh, maxY);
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
				...(w.statusParts ? { statusParts: [...w.statusParts] } : {}),
				...(w.listItems ? { listItems: [...w.listItems] } : {}),
				...(w.selectedIndex !== undefined ? { selectedIndex: w.selectedIndex } : {}),
				...(w.minTrackWidth !== undefined ? { minWidth: w.minTrackWidth } : {}),
				...(w.minTrackHeight !== undefined ? { minHeight: w.minTrackHeight } : {}),
				...(w.hasExplicitSize ? { hasExplicitSize: true } : {}),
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
		return { windows: roots };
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

	private emitWindowTree(): void {
		this.windowTreeVersion++;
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

	private readArg(cpu: X86Cpu, index: number): number {
		return this.mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
	}

	private returnStdcall(cpu: X86Cpu, retVal: number, argCount: number): void {
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4 + argCount * 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private returnCdecl(cpu: X86Cpu, retVal: number): void {
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private writeStdout(text: string): void {
		this.stdoutParts.push(text);
		if (this.callbacks.onStdout) this.callbacks.onStdout(text);
	}

	private writeStderr(text: string): void {
		this.stderrParts.push(text);
		if (this.callbacks.onStderr) this.callbacks.onStderr(text);
	}

	private readStr(addr: number, isWide: boolean, maxLen = 4096): string {
		if (addr === 0) return '';
		return isWide ? this.mem.readWString(addr, maxLen) : this.mem.readCString(addr, maxLen);
	}

	private writeStr(addr: number, text: string, isWide: boolean, maxChars?: number): number {
		if (addr === 0) return 0;
		return isWide ? this.mem.writeWString(addr, text, maxChars) : this.mem.writeCString(addr, text, maxChars);
	}

	private readResIdOrName(ptr: number, isWide: boolean): number | string {
		const u = ptr >>> 0;
		if (u < 0x10000) return u;
		return this.readStr(u, isWide);
	}

	async dispatch(cpu: X86Cpu, thunkAddr: number): Promise<void> {
		const entry = this.imports.resolve(thunkAddr);
		if (!entry) {
			throw new Error(`Unknown HLE thunk address 0x${(thunkAddr >>> 0).toString(16).padStart(8, '0')}`);
		}

		const dll = entry.dllName.toLowerCase();
		const fn = entry.funcName;

		if (dll === 'kernel32.dll' || dll === 'kernelbase.dll') {
			await this.dispatchKernel32(cpu, fn);
			return;
		}
		if (dll === 'user32.dll') {
			await this.dispatchUser32(cpu, fn);
			return;
		}
		if (dll === 'gdi32.dll' || dll === 'msimg32.dll') {
			this.dispatchGdi32(cpu, fn);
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
			throw new Error(`Unimplemented winmm.dll!${fn}`);
		}
		if (dll === 'dsound.dll') {
			if (this.audio.dispatchDsound(cpu, fn)) return;
			throw new Error(`Unimplemented dsound.dll!${fn}`);
		}
		if (dll === 'msvcrt.dll' || dll.startsWith('ucrtbase') || dll.startsWith('msvcr')) {
			this.msvcrt.setHleThunkCallback(async (addr) => {
				await this.dispatch(cpu, addr);
			});
			if (await this.msvcrt.dispatch(cpu, fn)) {
				return;
			}
			this.dispatchMsvcrt(cpu, fn);
			return;
		}
		if (
			dll === 'winhttp.dll' ||
			dll === 'wininet.dll' ||
			dll === 'ws2_32.dll' ||
			dll === 'wsock32.dll' ||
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
					(c, i) => this.readArg(c, i),
					(c, r, n) => this.returnStdcall(c, r, n),
					(addr) => {
						void this.dispatch(cpu, addr);
					},
				)
			) {
				return;
			}
			throw new Error(`Unimplemented ${dll}!${fn}`);
		}
		if (
			dll === 'opengl32.dll' ||
			dll === 'glu32.dll' ||
			dll === 'd3d9.dll' ||
			dll === 'd3d8.dll' ||
			dll === 'dxgi.dll' ||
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
					(c, i) => this.readArg(c, i),
					(c, r, n) => this.returnStdcall(c, r, n),
					(c, r) => this.returnCdecl(c, r),
				)
			) {
				return;
			}
			throw new Error(`Unimplemented ${dll}!${fn}`);
		}
		if (
			dll === 'ole32.dll' ||
			dll === 'oleaut32.dll' ||
			dll === 'shlwapi.dll' ||
			dll === 'version.dll' ||
			dll === 'uxtheme.dll' ||
			dll === 'imm32.dll' ||
			dll === 'bcrypt.dll' ||
			dll === 'crypt32.dll' ||
			dll === 'psapi.dll' ||
			dll === 'dbghelp.dll' ||
			dll === 'iphlpapi.dll' ||
			dll === 'powrprof.dll' ||
			dll === 'setupapi.dll' ||
			dll === 'wtsapi32.dll'
		) {
			if (
				await this.libernt.dispatch(
					dll,
					fn,
					cpu,
					this.mem,
					this.kernel,
					(c, i) => this.readArg(c, i),
					(c, r, n) => this.returnStdcall(c, r, n),
					(c, r) => this.returnCdecl(c, r),
				)
			) {
				return;
			}
			throw new Error(`Unimplemented ${dll}!${fn}`);
		}
		if (dll === 'advapi32.dll') {
			await this.dispatchAdvapi32(cpu, fn);
			return;
		}
		if (dll === 'shell32.dll') {
			this.dispatchShell32(cpu, fn);
			return;
		}
		if (dll === 'comctl32.dll') {
			this.dispatchComctl32(cpu, fn);
			return;
		}
		if (dll === 'ddraw.dll') {
			this.dispatchDirectDraw(cpu, fn);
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
			if (fn === 'CorExitProcess') {
				this.exitCode = this.readArg(cpu, 0) | 0;
				this.exited = true;
				cpu.halted = true;
				return;
			}
		}
		if (dll === 'netapi32.dll') {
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

		throw new Error(`Unimplemented Win32 HLE import ${dll}!${fn}`);
	}

	// =========================================================================
	// kernel32.dll
	// =========================================================================
	private async dispatchKernel32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'ExitProcess': {
				const code = this.readArg(cpu, 0) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				return;
			}

			case '__ProcessReturn': {
				this.exitCode = cpu.eax | 0;
				this.exited = true;
				cpu.halted = true;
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
				try {
					const all = await this.kernel.fs.readFileBytes(rec.posixPath);
					const avail = Math.max(0, all.byteLength - rec.position);
					const take = Math.min(avail, uBytes);
					if (take > 0 && lpBuffer !== 0) {
						this.mem.writeBytes(lpBuffer, all.subarray(rec.position, rec.position + take));
						rec.position += take;
					}
					this.returnStdcall(cpu, take >>> 0, 3);
				} catch {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
				}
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
				let size = 0;
				try {
					const st = await this.kernel.fs.stat(rec.posixPath);
					size = st.size;
				} catch {
					// Keep 0
				}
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
					this.kernel.NtClose(rec.ntHandle);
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
				const code = this.readArg(cpu, 1) | 0;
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
					this.mem.setLastError(6); // ERROR_INVALID_HANDLE
					this.returnStdcall(cpu, 0, 5);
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

				if (hFile === HANDLE_STDIN) {
					const avail = Math.max(0, this.stdinBuffer.length - this.stdinPos);
					const take = Math.min(avail, nBytes);
					if (take > 0) {
						this.mem.writeBytes(lpBuffer, this.stdinBuffer.subarray(this.stdinPos, this.stdinPos + take));
						this.stdinPos += take;
					}
					if (lpRead !== 0) this.mem.writeU32(lpRead, take);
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
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}

				const res = await this.kernel.NtReadFile(rec.ntHandle, nBytes, rec.position);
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
				const disp = mapCreateFileDisposition(dwCreationDisposition);
				const access = dwDesiredAccess || NtAccessMask.GENERIC_READ;

				const res = await this.kernel.NtCreateFile(path, access, disp, false);
				if (!ntSuccess(res.status)) {
					this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
					this.returnStdcall(cpu, INVALID_HANDLE_U32, 7);
					return;
				}

				const guestHandle = this.nextGuestFileHandle;
				this.nextGuestFileHandle += 4;
				const posixPath = this.kernel.objectManager.windowsToPosix(path);
				this.fileHandles.set(guestHandle, { ntHandle: res.handle, posixPath, position: 0 });
				this.mem.setLastError(0);
				this.returnStdcall(cpu, guestHandle, 7);
				return;
			}

			case 'CloseHandle': {
				const hObject = this.readArg(cpu, 0);
				const rec = this.fileHandles.get(hObject);
				if (rec) {
					this.kernel.NtClose(rec.ntHandle);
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
				this.mem.setLastError(6);
				this.returnStdcall(cpu, 0, 1);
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
				let fileSize = 0;
				try {
					if (await this.kernel.fs.exists(rec.posixPath)) {
						fileSize = (await this.kernel.fs.stat(rec.posixPath)).size;
					}
				} catch {
					// Ignore stat errors
				}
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
				let size = 0;
				try {
					if (await this.kernel.fs.exists(rec.posixPath)) {
						size = (await this.kernel.fs.stat(rec.posixPath)).size;
					}
				} catch {
					// Ignore
				}
				if (lpFileSizeHigh !== 0) this.mem.writeU32(lpFileSizeHigh, 0);
				this.returnStdcall(cpu, size >>> 0, 2);
				return;
			}

			case 'GetFileAttributesA':
			case 'GetFileAttributesW': {
				const lpFileName = this.readArg(cpu, 0);
				const path = this.readStr(lpFileName, fn === 'GetFileAttributesW');
				const posix = this.kernel.objectManager.windowsToPosix(path);
				try {
					if (await this.kernel.fs.exists(posix)) {
						const st = await this.kernel.fs.stat(posix);
						this.returnStdcall(cpu, st.isDirectory ? 0x10 : 0x80, 1);
						return;
					}
				} catch {
					// Ignore
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, INVALID_HANDLE_U32, 1);
				return;
			}

			case 'DeleteFileA':
			case 'DeleteFileW': {
				const lpFileName = this.readArg(cpu, 0);
				const path = this.readStr(lpFileName, fn === 'DeleteFileW');
				const posix = this.kernel.objectManager.windowsToPosix(path);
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
					this.mem.zero(lpInfo, 68);
					this.mem.writeU32(lpInfo + 0, 68); // cb
					this.mem.writeU32(lpInfo + 44, 0x0000_0001); // STARTF_USESHOWWINDOW
					this.mem.writeU16(lpInfo + 48, 1); // SW_SHOWNORMAL
					this.mem.writeU32(lpInfo + 56, this.stdInHandle);
					this.mem.writeU32(lpInfo + 60, this.stdOutHandle);
					this.mem.writeU32(lpInfo + 64, this.stdErrHandle);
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
				const found = this.moduleLookup?.findModule?.(name);
				if (found) {
					this.returnStdcall(cpu, found, 1);
					return;
				}
				const norm = name.endsWith('.dll') || name.endsWith('.exe') ? name : `${name}.dll`;
				const baseName = norm.slice(Math.max(norm.lastIndexOf('\\'), norm.lastIndexOf('/')) + 1);
				if (baseName.startsWith('libgcc_s')) {
					this.mem.setLastError(126); // ERROR_MOD_NOT_FOUND
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const handle = this.ensureModuleHandle(norm);
				this.returnStdcall(cpu, handle, 1);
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

			case 'LoadLibraryA':
			case 'LoadLibraryW':
			case 'LoadLibraryExA':
			case 'LoadLibraryExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 3 : 1;
				const lpName = this.readArg(cpu, 0);
				const name = this.readStr(lpName, isWide).toLowerCase();
				if (this.moduleLookup?.loadModule) {
					const loaded = await this.moduleLookup.loadModule(name);
					if (loaded) {
						this.returnStdcall(cpu, loaded, argc);
						return;
					}
				}
				const norm = name.endsWith('.dll') || name.endsWith('.ocx') ? name : `${name}.dll`;
				const baseName = norm.slice(Math.max(norm.lastIndexOf('\\'), norm.lastIndexOf('/')) + 1);
				if (baseName.startsWith('libgcc_s')) {
					this.mem.setLastError(126); // ERROR_MOD_NOT_FOUND
					this.returnStdcall(cpu, 0, argc);
					return;
				}
				const handle = this.ensureModuleHandle(norm);
				this.returnStdcall(cpu, handle, argc);
				return;
			}

			case 'FreeLibrary': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetProcAddress': {
				const hModule = this.readArg(cpu, 0);
				const lpProcName = this.readArg(cpu, 1);
				const isOrd = (lpProcName >>> 0) < 0x10000;
				const nameOrOrd = isOrd ? (lpProcName & 0xffff) : this.mem.readCString(lpProcName);
				if (this.moduleLookup?.getProcAddress) {
					const resolved = this.moduleLookup.getProcAddress(hModule, nameOrOrd);
					if (resolved) {
						this.returnStdcall(cpu, resolved, 2);
						return;
					}
				}
				const dllName = this.moduleNamesByHandle.get(hModule) ?? 'kernel32.dll';
				const funcName = isOrd ? `Ordinal#${lpProcName & 0xffff}` : String(nameOrOrd);
				const entry = this.imports.register(dllName, funcName, isOrd ? (lpProcName & 0xffff) : null);
				this.returnStdcall(cpu, entry.thunkAddr, 2);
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
				const lpAddress = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const dwLength = this.readArg(cpu, 2);
				if (lpBuffer !== 0 && dwLength >= 28) {
					const base = (lpAddress >>> 0) & ~0xfff;
					this.mem.writeU32(lpBuffer + 0, base); // BaseAddress
					this.mem.writeU32(lpBuffer + 4, base); // AllocationBase
					this.mem.writeU32(lpBuffer + 8, 0x04); // PAGE_READWRITE
					this.mem.writeU32(lpBuffer + 12, 0x10000); // RegionSize
					this.mem.writeU32(lpBuffer + 16, 0x1000); // MEM_COMMIT
					this.mem.writeU32(lpBuffer + 20, 0x04); // Protect
					this.mem.writeU32(lpBuffer + 24, 0x20000); // MEM_PRIVATE
					this.returnStdcall(cpu, 28, 3);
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

			case 'GetSystemTimeAsFileTime': {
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
				const lpSrc = this.readArg(cpu, base + 1);
				const cchSrc = this.readArg(cpu, base + 2) | 0;
				const lpCharType = this.readArg(cpu, base + 3);
				const s = cchSrc < 0 ? this.readStr(lpSrc, isWide) : this.readStr(lpSrc, isWide, cchSrc).slice(0, cchSrc);
				if (lpCharType !== 0) {
					for (let i = 0; i < s.length; i++) {
						const ch = s.charCodeAt(i);
						let mask = 0;
						if (ch >= 0x41 && ch <= 0x5a) mask |= 0x0001 | 0x0100; // C1_UPPER | C1_ALPHA
						if (ch >= 0x61 && ch <= 0x7a) mask |= 0x0002 | 0x0100; // C1_LOWER | C1_ALPHA
						if (ch >= 0x30 && ch <= 0x39) mask |= 0x0004 | 0x0080; // C1_DIGIT | C1_XDIGIT
						if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) mask |= 0x0008; // C1_SPACE
						if (ch < 0x20 || ch === 0x7f) mask |= 0x0020; // C1_CNTRL
						if (ch === 0x20 || ch === 0x09) mask |= 0x0040; // C1_BLANK
						if ((ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) mask |= 0x0080; // C1_XDIGIT
						this.mem.writeU16(lpCharType + i * 2, mask);
					}
				}
				this.returnStdcall(cpu, 1, argc);
				return;
			}

			case 'GetLocaleInfoA':
			case 'GetLocaleInfoW': {
				const isWide = fn === 'GetLocaleInfoW';
				const lcType = this.readArg(cpu, 1) & 0xffff;
				const lpLCData = this.readArg(cpu, 2);
				const cchData = this.readArg(cpu, 3) | 0;
				let val = '';
				if (lcType === 0x000e) val = '.'; // LOCALE_SDECIMAL
				else if (lcType === 0x000f) val = ','; // LOCALE_STHOUSAND
				else if (lcType === 0x0010) val = '3;0'; // LOCALE_SGROUPING
				else if (lcType === 0x0014) val = '$'; // LOCALE_SCURRENCY
				else if (lcType === 0x001d) val = '/'; // LOCALE_SDATE
				else if (lcType === 0x001e) val = ':'; // LOCALE_STIME
				else if (lcType === 0x001f) val = 'M/d/yyyy'; // LOCALE_SSHORTDATE
				else if (lcType === 0x1004) val = '1252'; // LOCALE_IDEFAULTANSICODEPAGE
				else val = 'en-US';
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

			case 'TlsGetValue': {
				const idx = this.readArg(cpu, 0);
				const curThread = this.threads.getCurrentThread();
				this.mem.setLastError(0);
				this.threads.setThreadLastError(curThread.tid, 0);
				const val = curThread.tls.has(idx) ? (curThread.tls.get(idx) ?? 0) : (this.tlsSlots.get(idx) ?? 0);
				this.returnStdcall(cpu, val, 1);
				return;
			}

			case 'TlsSetValue': {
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

			case 'TlsFree': {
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

			case 'IsProcessorFeaturePresent': {
				const feat = this.readArg(cpu, 0);
				// PF_FLOATING_POINT_PRECISION_ERRATA(0)=0, PF_MMX(3)=1, PF_XMMI(6)=1, PF_RDTSC(8)=1
				const supported = feat === 3 || feat === 6 || feat === 8 || feat === 10;
				this.returnStdcall(cpu, supported ? 1 : 0, 1);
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

			case 'FormatMessageA':
			case 'FormatMessageA':
			case 'FormatMessageW': {
				const isWide = fn === 'FormatMessageW';
				const dwFlags = this.readArg(cpu, 0);
				const lpSource = this.readArg(cpu, 1);
				const dwMessageId = this.readArg(cpu, 2);
				const lpBuffer = this.readArg(cpu, 4);
				const nSize = this.readArg(cpu, 5);
				const argsPtr = this.readArg(cpu, 6);

				let msg = 'OK';
				if ((dwFlags & 0x0400) !== 0 && lpSource !== 0) {
					// FORMAT_MESSAGE_FROM_STRING
					msg = this.readStr(lpSource, isWide);
				} else if ((dwFlags & 0x0800) !== 0) {
					// FORMAT_MESSAGE_FROM_HMODULE
					const loaded = this.moduleLookup?.loadString?.(lpSource, dwMessageId);
					if (loaded !== null && loaded !== undefined) msg = loaded;
				}
				if (argsPtr !== 0 && (dwFlags & 0x0200) === 0) {
					// Substitute %1..%9 if present
					msg = msg.replace(/%([1-9])/g, (_m, digit) => {
						const idx = Number(digit) - 1;
						const ptr = this.mem.readU32(argsPtr + idx * 4);
						return ptr !== 0 ? this.readStr(ptr, isWide) : '';
					});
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

			case 'WaitForSingleObject': {
				const hHandle = this.readArg(cpu, 0);
				const dwMilliseconds = this.readArg(cpu, 1);
				const waitRes = await this.threads.waitForSingleObject(
					hHandle,
					dwMilliseconds,
					this.threads.getCurrentTid(),
				);
				this.returnStdcall(cpu, waitRes, 2);
				return;
			}

			case 'GetConsoleMode': {
				const lpMode = this.readArg(cpu, 1);
				if (lpMode !== 0) this.mem.writeU32(lpMode, 0x0003);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetConsoleMode': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'WriteConsoleA':
			case 'WriteConsoleW': {
				const isWide = fn === 'WriteConsoleW';
				const lpBuf = this.readArg(cpu, 1);
				const nChars = this.readArg(cpu, 2);
				const lpWritten = this.readArg(cpu, 3);
				const s = this.readStr(lpBuf, isWide, nChars).slice(0, nChars);
				this.writeStdout(s);
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, s.length);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'SetConsoleTitleA':
			case 'SetConsoleTitleW': {
				this.returnStdcall(cpu, 1, 1);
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
			case 'GetDateFormatW': {
				const isWide = fn === 'GetDateFormatW';
				const lpDate = this.readArg(cpu, 2);
				const lpOut = this.readArg(cpu, 4);
				const cchOut = this.readArg(cpu, 5) | 0;
				let y = 2000;
				let m = 1;
				let d = 1;
				if (lpDate !== 0) {
					y = this.mem.readU16(lpDate);
					m = this.mem.readU16(lpDate + 2);
					d = this.mem.readU16(lpDate + 6);
				} else {
					const now = new Date();
					y = now.getFullYear();
					m = now.getMonth() + 1;
					d = now.getDate();
				}
				const text = `${m}/${d}/${y}`;
				if (cchOut === 0 || lpOut === 0) {
					this.returnStdcall(cpu, text.length + 1, 6);
					return;
				}
				this.writeStr(lpOut, text, isWide, cchOut);
				this.returnStdcall(cpu, Math.min(text.length + 1, cchOut), 6);
				return;
			}

			case 'GetTimeFormatA':
			case 'GetTimeFormatW': {
				const isWide = fn === 'GetTimeFormatW';
				const lpTime = this.readArg(cpu, 2);
				const lpOut = this.readArg(cpu, 4);
				const cchOut = this.readArg(cpu, 5) | 0;
				let hh = 12;
				let mm = 0;
				if (lpTime !== 0) {
					hh = this.mem.readU16(lpTime + 8);
					mm = this.mem.readU16(lpTime + 10);
				} else {
					const now = new Date();
					hh = now.getHours();
					mm = now.getMinutes();
				}
				const ampm = hh >= 12 ? 'PM' : 'AM';
				const h12 = hh % 12 || 12;
				const text = `${h12}:${String(mm).padStart(2, '0')} ${ampm}`;
				if (cchOut === 0 || lpOut === 0) {
					this.returnStdcall(cpu, text.length + 1, 6);
					return;
				}
				this.writeStr(lpOut, text, isWide, cchOut);
				this.returnStdcall(cpu, Math.min(text.length + 1, cchOut), 6);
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

			case 'MapViewOfFile': {
				const hMap = this.readArg(cpu, 0);
				const offsetLow = this.readArg(cpu, 3);
				const nBytes = this.readArg(cpu, 4);
				const rec = this.fileMappings.get(hMap);
				if (!rec) {
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const fRec = this.fileHandles.get(rec.fileHandle);
				if (fRec) {
					try {
						const data = await this.kernel.fs.readFileBytes(fRec.posixPath);
						const len = nBytes > 0 ? Math.min(nBytes, Math.max(0, data.length - offsetLow)) : Math.max(0, data.length - offsetLow);
						const ptr = this.mem.heapAlloc(Math.max(16, len), true);
						if (len > 0) this.mem.writeBytes(ptr, data.subarray(offsetLow, offsetLow + len));
						this.returnStdcall(cpu, ptr, 5);
						return;
					} catch {
						// Fall through to zeroed view
					}
				}
				const ptr = this.mem.heapAlloc(Math.max(4096, nBytes || rec.size || 4096), true);
				this.returnStdcall(cpu, ptr, 5);
				return;
			}

			case 'UnmapViewOfFile': {
				const base = this.readArg(cpu, 0);
				if (base !== 0) this.mem.heapFree(base);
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
				let size = 0;
				try {
					const st = await this.kernel.fs.stat(rec.posixPath);
					size = st.size;
				} catch {
					// Keep 0
				}
				this.mem.zero(lpInfo, 52);
				this.mem.writeU32(lpInfo + 0, 0x80); // FILE_ATTRIBUTE_NORMAL
				this.mem.writeU32(lpInfo + 36, size >>> 0); // nFileSizeLow
				this.mem.writeU32(lpInfo + 40, 1); // nNumberOfLinks
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetEndOfFile': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'FindFirstFileA':
			case 'FindFirstFileW': {
				const isWide = fn === 'FindFirstFileW';
				const lpFileName = this.readArg(cpu, 0);
				const lpData = this.readArg(cpu, 1);
				const winPath = this.readStr(lpFileName, isWide);
				const posixPath = this.kernel.objectManager.windowsToPosix(winPath);
				try {
					if (await this.kernel.fs.exists(posixPath)) {
						const st = await this.kernel.fs.stat(posixPath);
						const structSize = isWide ? 592 : 320;
						if (lpData !== 0) {
							this.mem.zero(lpData, structSize);
							this.mem.writeU32(lpData + 0, st.isDirectory ? 0x10 : 0x80);
							this.mem.writeU32(lpData + 32, st.size >>> 0);
							const base = winPath.split(/[\\/]/).pop() ?? winPath;
							this.writeStr(lpData + 44, base, isWide, 260);
						}
						const handle = this.nextFindHandle;
						this.nextFindHandle += 4;
						this.findHandles.set(handle, { entries: [], index: 0 });
						this.returnStdcall(cpu, handle, 2);
						return;
					}
				} catch {
					// Not found
				}
				this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
				this.returnStdcall(cpu, INVALID_HANDLE_U32, 2);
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
				const pid = this.readArg(cpu, 2);
				this.returnStdcall(cpu, (0x0009_0000 | (pid & 0xffff)) >>> 0, 3);
				return;
			}

			case 'CreateProcessA':
			case 'CreateProcessW': {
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
				const condLo = BigInt(this.readArg(cpu, 2) >>> 0);
				const condHi = BigInt(this.readArg(cpu, 3) >>> 0);
				const condMask = (condHi << 32n) | condLo;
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
						(c, i) => this.readArg(c, i),
						(c, r, n) => this.returnStdcall(c, r, n),
					)
				) {
					return;
				}
				throw new Error(`Unimplemented kernel32.dll!${fn}`);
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
				throw new Error(`Unimplemented kernel32.dll!${fn}`);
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

	// =========================================================================
	// user32.dll
	// =========================================================================
	private async dispatchUser32(cpu: X86Cpu, fn: string): Promise<void> {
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
				const scanNames: Record<number, string> = {
					0x01: 'Esc',
					0x1c: 'Enter',
					0x1d: 'Ctrl',
					0x2a: 'Shift',
					0x36: 'Right Shift',
					0x38: 'Alt',
					0x39: 'Space',
					0x48: 'Up',
					0x4b: 'Left',
					0x4d: 'Right',
					0x50: 'Down',
				};
				const name = scanNames[scan] ?? (scan >= 2 && scan <= 11 ? String((scan - 1) % 10) : `Key${scan}`);
				if (lpString !== 0 && cchSize > 0) {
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
			case 'DdePostAdvise':
				this.returnStdcall(cpu, 1, 4);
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
			case 'DdeGetData': {
				const pDst = this.readArg(cpu, 1);
				const cbMax = this.readArg(cpu, 2) >>> 0;
				if (pDst !== 0 && cbMax > 0) this.mem.zero(pDst, Math.min(cbMax, 256));
				this.returnStdcall(cpu, 0, 4);
				return;
			}
			case 'DdeFreeDataHandle':
			case 'DdeUnaccessData':
				this.returnStdcall(cpu, 1, 1);
				return;
			case 'DdeAccessData':
				this.returnStdcall(cpu, 0, 2);
				return;
			case 'RegisterClassA':
			case 'RegisterClassW': {
				const isWide = fn === 'RegisterClassW';
				const lpWndClass = this.readArg(cpu, 0);
				const style = this.mem.readU32(lpWndClass + 0);
				const wndProc = this.mem.readU32(lpWndClass + 4);
				const cbClsExtra = this.mem.readI32(lpWndClass + 8);
				const cbWndExtra = this.mem.readI32(lpWndClass + 12);
				const hIcon = this.mem.readU32(lpWndClass + 20);
				const hCursor = this.mem.readU32(lpWndClass + 24);
				const hBrush = this.mem.readU32(lpWndClass + 28);
				const lpszMenuName = this.mem.readU32(lpWndClass + 32);
				const lpszClassName = this.mem.readU32(lpWndClass + 36);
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
				});
				this.returnStdcall(cpu, 0xc001, 1);
				return;
			}

			case 'RegisterClassExA':
			case 'RegisterClassExW': {
				const isWide = fn === 'RegisterClassExW';
				const lpWndClassEx = this.readArg(cpu, 0);
				const style = this.mem.readU32(lpWndClassEx + 4);
				const wndProc = this.mem.readU32(lpWndClassEx + 8);
				const cbClsExtra = this.mem.readI32(lpWndClassEx + 12);
				const cbWndExtra = this.mem.readI32(lpWndClassEx + 16);
				const hIcon = this.mem.readU32(lpWndClassEx + 24);
				const hCursor = this.mem.readU32(lpWndClassEx + 28);
				const hBrush = this.mem.readU32(lpWndClassEx + 32);
				const lpszMenuName = this.mem.readU32(lpWndClassEx + 36);
				const lpszClassName = this.mem.readU32(lpWndClassEx + 40);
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
				});
				this.returnStdcall(cpu, 0xc002, 1);
				return;
			}

			case 'UnregisterClassA':
			case 'UnregisterClassW': {
				const lpClass = this.readArg(cpu, 0);
				const name = this.readStr(lpClass, fn === 'UnregisterClassW').toLowerCase();
				this.windowClasses.delete(name);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'CreateWindowExA':
			case 'CreateWindowExW': {
				const isWide = fn === 'CreateWindowExW';
				const exStyle = this.readArg(cpu, 0);
				const lpClassName = this.readArg(cpu, 1);
				const lpWindowName = this.readArg(cpu, 2);
				const style = this.readArg(cpu, 3);
				const rawX = this.readArg(cpu, 4) | 0;
				const rawY = this.readArg(cpu, 5) | 0;
				const rawW = this.readArg(cpu, 6) | 0;
				const rawH = this.readArg(cpu, 7) | 0;
				const hWndParent = this.readArg(cpu, 8);
				const hMenuOrId = this.readArg(cpu, 9);

				const className = lpClassName !== 0 ? this.readStr(lpClassName, isWide) : 'Window';
				const text = lpWindowName !== 0 ? this.readStr(lpWindowName, isWide) : '';
				const cls = this.windowClasses.get(className.toLowerCase());

				const CW_USEDEFAULT = -2147483648;
				const x = rawX === CW_USEDEFAULT ? 64 : rawX;
				const y = rawY === CW_USEDEFAULT ? 64 : rawY;
				const hasExplicitSize =
					rawW !== CW_USEDEFAULT && rawW > 0 && rawW <= 4096 && rawH !== CW_USEDEFAULT && rawH > 0 && rawH <= 4096;
				const isChild = (style & WS_CHILD) !== 0;
				const hMenu = isChild
					? 0
					: (hMenuOrId !== 0
						? hMenuOrId
						: (cls && cls.menuName !== 0 ? this.loadMenuFromResource(this.mainModuleBase, cls.menuName) : 0));

				const outerW = Math.max(1, rawW === CW_USEDEFAULT || rawW <= 0 || rawW > 4096 ? 320 : rawW);
				const outerH = Math.max(1, rawH === CW_USEDEFAULT || rawH <= 0 || rawH > 4096 ? 240 : rawH);
				const nc = this.computeNonClientInsets(style, hMenu !== 0, isChild || hWndParent !== 0);
				const ncW = nc.left + nc.right;
				const ncH = nc.top + nc.bottom;
				const width = Math.max(
					1,
					hasExplicitSize && !isChild && hWndParent === 0 && outerW > ncW ? outerW - ncW : outerW,
				);
				const height = Math.max(
					1,
					hasExplicitSize && !isChild && hWndParent === 0 && outerH > ncH ? outerH - ncH : outerH,
				);

				const hwnd = this.nextHwnd;
				this.nextHwnd += 4;

				let bgColor = 0x00ff_ffff;
				if (cls && cls.hBrush) {
					const brushObj = this.gdi.getObject(cls.hBrush);
					if (brushObj && brushObj.kind === 'brush' && brushObj.colorRef >= 0) {
						bgColor = brushObj.colorRef;
					}
				}
				const surface = createSurface(width, height, bgColor);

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
					// Allocate CREATESTRUCT (48 bytes) on guest heap for WH_CBT and WM_CREATE
					const lpParam = this.readArg(cpu, 11);
					const csAddr = this.mem.heapAlloc(48, true);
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
					if (this.cbtHooks.length > 0) {
						const cbtAddr = this.mem.heapAlloc(8, true);
						this.mem.writeU32(cbtAddr + 0, csAddr);
						this.mem.writeU32(cbtAddr + 4, 0);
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
						createRes = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, WM_CREATE, 0, csAddr);
					}
					this.mem.heapFree(csAddr);
					if ((createRes | 0) === -1) {
						this.windows.delete(hwnd);
						this.returnStdcall(cpu, 0, 12);
						return;
					}
				}
				this.emitWindowTree();
				this.returnStdcall(cpu, hwnd, 12);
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
					if (nCmdShow === 6 || nCmdShow === 2) win.style |= WS_MINIMIZE;
					else win.style &= ~WS_MINIMIZE;
					if (nCmdShow === 3) win.style |= WS_MAXIMIZE;
					else win.style &= ~WS_MAXIMIZE;
					if (win.visible && !wasVisible) {
						win.needsPaint = true;
						win.dirty = true;
						if (win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
							const lParam = ((win.height & 0xffff) << 16) | (win.width & 0xffff);
							await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, WM_SIZE, 0, lParam >>> 0);
						}
					}
					this.emitWindowTree();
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
					if (win.visible && win.needsPaint && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						win.needsPaint = false;
						await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, WM_PAINT, 0, 0);
					}
					this.emitFramebuffer(win);
				}
				this.returnStdcall(cpu, win ? 1 : 0, 1);
				return;
			}

			case 'IsWindow': {
				this.returnStdcall(cpu, this.windows.has(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'IsWindowVisible': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win?.visible ? 1 : 0, 1);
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
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'SetForegroundWindow':
			case 'BringWindowToTop': {
				this.activeHwnd = this.readArg(cpu, 0);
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
					prev = win.wndProc;
					win.wndProc = dwNewLong;
				} else if (nIndex === -16) { // GWL_STYLE
					prev = win.style;
					win.style = dwNewLong;
					if (prev !== dwNewLong) this.windowTreeVersion++;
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
				if (nIndex === -4) val = win.wndProc;
				else if (nIndex === -16) val = win.style;
				else if (nIndex === -20) val = win.exStyle;
				else if (nIndex === -21) val = win.userData;
				else if (nIndex === -12) val = win.controlId;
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
				}
				this.returnStdcall(cpu, val, 2);
				return;
			}

			case 'SetClassLongA':
			case 'SetClassLongW': {
				this.returnStdcall(cpu, 0, 3);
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
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			case 'TrackPopupMenuEx': {
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			// Message loop & dispatch
			case 'DefWindowProcA':
			case 'DefWindowProcW': {
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const ret = this.defaultWindowProc(hwnd, msg, wParam, lParam, fn === 'DefWindowProcW');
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
				const prevProc = this.readArg(cpu, 0);
				const hwnd = this.readArg(cpu, 1);
				const msg = this.readArg(cpu, 2);
				const wParam = this.readArg(cpu, 3);
				const lParam = this.readArg(cpu, 4);
				let res = 0;
				if (prevProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(prevProc, hwnd, msg, wParam, lParam);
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
					const handled = this.handleStandardControlMessage(win, msg, wParam, lParam, isWide);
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
				const code = this.readArg(cpu, 0);
				this.messageQueue.push({
					hwnd: 0,
					message: WM_QUIT,
					wParam: code,
					lParam: 0,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: 0,
					ptY: 0,
				});
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetMessageA':
			case 'GetMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				this.pumpExpiredTimers();
				if (this.messageQueue.length === 0) {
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
							this.writeMsgStruct(lpMsg, paintMsg);
							this.returnStdcall(cpu, 1, 4);
							return;
						}
					}
				}
				if (this.messageQueue.length === 0 && this.interactiveMode && this.callbackDepth === 0) {
					const hasVisible = [...this.windows.values()].some((w) => w.parentHwnd === 0 && w.visible);
					if (hasVisible) {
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
				this.writeMsgStruct(lpMsg, msg);
				this.returnStdcall(cpu, msg.message === WM_QUIT ? 0 : 1, 4);
				return;
			}

			case 'PeekMessageA':
			case 'PeekMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				const wRemoveMsg = this.readArg(cpu, 4);
				this.pumpExpiredTimers();
				if (this.messageQueue.length === 0) {
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const msg = (wRemoveMsg & 1) !== 0 ? this.messageQueue.shift()! : this.messageQueue[0];
				this.writeMsgStruct(lpMsg, msg);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'TranslateMessage': {
				const lpMsg = this.readArg(cpu, 0);
				if (lpMsg !== 0) {
					const message = this.mem.readU32(lpMsg + 4);
					if (message === WM_KEYDOWN) {
						const hwnd = this.mem.readU32(lpMsg + 0);
						const vk = this.mem.readU32(lpMsg + 8);
						if ((vk >= 0x20 && vk <= 0x7e) || vk === 0x08 || vk === 0x0d || vk === 0x1b) {
							this.messageQueue.unshift({
								hwnd,
								message: WM_CHAR,
								wParam: vk,
								lParam: this.mem.readU32(lpMsg + 12),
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
				const hwnd = this.mem.readU32(lpMsg + 0);
				const message = this.mem.readU32(lpMsg + 4);
				const wParam = this.mem.readU32(lpMsg + 8);
				const lParam = this.mem.readU32(lpMsg + 12);
				const win = this.windows.get(hwnd);
				if (this.callbackDepth === 0) {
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
				} else if (
					win &&
					win.wndProc === 0 &&
					(win.className === '#32770' || win.className === 'ShellAboutDialog') &&
					(message === WM_CLOSE ||
						(message === WM_COMMAND && ((wParam & 0xffff) === 1 || (wParam & 0xffff) === 2)))
				) {
					this.destroyWindowTree(hwnd);
				}
				this.returnStdcall(cpu, res, 1);
				return;
			}

			case 'WaitMessage': {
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
				if (lpPaint !== 0) {
					this.mem.writeU32(lpPaint + 0, hdc);
					this.mem.writeU32(lpPaint + 4, 1);
					this.mem.writeU32(lpPaint + 8, 0);
					this.mem.writeU32(lpPaint + 12, 0);
					this.mem.writeU32(lpPaint + 16, win.width);
					this.mem.writeU32(lpPaint + 20, win.height);
				}
				this.returnStdcall(cpu, hdc, 2);
				return;
			}

			case 'EndPaint': {
				const hwnd = this.readArg(cpu, 0);
				const lpPaint = this.readArg(cpu, 1);
				if (lpPaint !== 0) {
					const hdc = this.mem.readU32(lpPaint);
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
				const win = this.windows.get(hwnd);
				if (win) {
					win.dirty = true;
					win.needsPaint = true;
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
				const win = this.windows.get(hwnd);
				if (win) {
					win.needsPaint = true;
					win.dirty = true;
					this.emitFramebuffer(win);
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
					const ok = this.gdi.fillRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						hBrush,
					);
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
					const ok = this.gdi.frameRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						hBrush,
					);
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
					const ok = this.gdi.invertRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
					);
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
					const r: GdiRect = {
						left: this.mem.readI32(lpRect + 0),
						top: this.mem.readI32(lpRect + 4),
						right: this.mem.readI32(lpRect + 8),
						bottom: this.mem.readI32(lpRect + 12),
					};
					const ok = this.gdi.drawEdge(hdc, r, edge, grfFlags);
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
				const h = this.gdi.drawText(hdc, text, r, format);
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
				if (lpRect !== 0) {
					this.gdi.frameRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						this.gdi.getStockObject(BLACK_PEN),
					);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'DrawIcon': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'DrawIconEx': {
				this.returnStdcall(cpu, 1, 9);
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
					this.mem.writeU32(lpRect + 8, 1024);
					this.mem.writeU32(lpRect + 12, 768);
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
					win.hasExplicitSize = true;
					this.resizeWindowSurface(win, x, y, w, h);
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
					// Prevent top-level dialogs from collapsing to 1x1 when reading uninitialized saved placement.
					if (win.parentHwnd === 0 && (uFlags & 0x0001) === 0 && (cx <= 16 || cy <= 16)) {
						nw = Math.max(win.width, 320);
						nh = Math.max(win.height, 240);
					}
					const sizeChanged = nw !== win.width || nh !== win.height;
					if ((uFlags & 0x0001) === 0) win.hasExplicitSize = true;
					if (uFlags & 0x0040) win.visible = true; // SWP_SHOWWINDOW
					if (uFlags & 0x0080) win.visible = false; // SWP_HIDEWINDOW
					this.resizeWindowSurface(win, nx, ny, nw, nh);
					if (sizeChanged && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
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
				this.returnStdcall(cpu, uCode, argCount);
				return;
			}

			// Resources: LoadString, LoadBitmap, LoadIcon, LoadCursor, LoadImage, Accelerators
			case 'LoadStringA':
			case 'LoadStringW': {
				const isWide = fn === 'LoadStringW';
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const uID = this.readArg(cpu, 1);
				const lpBuffer = this.readArg(cpu, 2);
				const cchMax = this.readArg(cpu, 3);
				let str = this.moduleLookup?.loadString?.(hInstance, uID) ?? null;
				if (str === null && this.moduleLookup?.findResource) {
					// Decode from RT_STRING block (16 strings per block, blockId = (uID >> 4) + 1)
					const blockId = (uID >>> 4) + 1;
					const res = this.moduleLookup.findResource(hInstance, RT_STRING, blockId);
					if (res) {
						str = this.extractStringFromResourceBlock(res.data, uID & 0x0f);
					}
				}
				if (str === null) {
					this.returnStdcall(cpu, 0, 4);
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
				if (uType === 0) {
					const name = this.readResIdOrName(lpszName, fn === 'LoadImageW');
					const res = this.moduleLookup?.findResource?.(hInst, RT_BITMAP, name);
					if (res) {
						const surface = this.gdi.decodeDibBytes(res.data);
						if (surface) {
							this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 6);
							return;
						}
					}
					this.returnStdcall(cpu, this.gdi.createCompatibleBitmap(0, 16, 16), 6);
					return;
				}
				this.returnStdcall(cpu, uType === 1 ? 0x0001_0002 : 0x0001_0001, 6);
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
				const url = hInstance === 0 || (lpIconName >>> 16) === 0
					? resolveWinXpUserIconUrl(lpIconName)
					: `${WINXP_ICON_BASE_URL}/application-x-executable.png`;
				this.returnStdcall(cpu, this.allocateIconHandle(url), 2);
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
				const h = this.nextAccel;
				this.nextAccel += 4;
				this.returnStdcall(cpu, h, 2);
				return;
			}

			case 'TranslateAcceleratorA':
			case 'TranslateAcceleratorW': {
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			// Dialogs
			case 'DialogBoxParamA':
			case 'DialogBoxParamW': {
				// (hInstance, lpTemplateName, hWndParent, lpDialogFunc, dwInitParam)
				const isWide = fn === 'DialogBoxParamW';
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpTemplateName = this.readArg(cpu, 1);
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

				const tpl = this.loadDialogTemplateFromResource(hInstance, lpTemplateName, isWide);
				const dlgWin = this.createDialogWindowFromTemplate(hInstance, tpl, hWndParent, lpDialogFunc, dwInitParam);
				this.activeDialogHwnd = dlgWin.hwnd;
				this.activeDialogResult = null;
				if (lpDialogFunc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(lpDialogFunc, dlgWin.hwnd, WM_INITDIALOG, 0, dwInitParam);
				}
				if (this.activeDialogResult === null) {
					dlgWin.visible = true;
				}
				this.emitWindowTree();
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
				if (lpDialogFunc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(lpDialogFunc, dlgWin.hwnd, WM_INITDIALOG, 0, dwInitParam);
				}
				if (this.activeDialogResult === null) {
					dlgWin.visible = true;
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
				const handled = this.handleStandardControlMessage(child, msg, wParam, lParam, isWide);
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
				this.messageBoxes.push(event);
				const ret = this.callbacks.onMessageBox?.(event) ?? 1; // IDOK
				this.returnStdcall(cpu, ret, argc);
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

			case 'GetSystemMetrics': {
				const idx = this.readArg(cpu, 0);
				let val = 0;
				if (idx === 0) val = 1024; // SM_CXSCREEN
				else if (idx === 1) val = 768; // SM_CYSCREEN
				else if (idx === 2) val = 16; // SM_CXVSCROLL
				else if (idx === 3) val = 16; // SM_CYHSCROLL
				else if (idx === 4) val = 22; // SM_CYCAPTION
				else if (idx === 5 || idx === 6) val = 1; // SM_CXBORDER / SM_CYBORDER
				else if (idx === 7 || idx === 8) val = 3; // SM_CXFIXEDFRAME / SM_CYFIXEDFRAME
				else if (idx === 11 || idx === 12) val = 32; // SM_CXICON / SM_CYICON
				else if (idx === 13 || idx === 14) val = 32; // SM_CXCURSOR / SM_CYCURSOR
				else if (idx === 15) val = 19; // SM_CYMENU
				else if (idx === 32 || idx === 33) val = 4; // SM_CXFRAME / SM_CYFRAME
				else if (idx === 45 || idx === 46) val = 2; // SM_CXEDGE / SM_CYEDGE
				else if (idx === 49 || idx === 50) val = 16; // SM_CXSMICON / SM_CYSMICON
				this.returnStdcall(cpu, val, 1);
				return;
			}

			case 'SystemParametersInfoA':
			case 'SystemParametersInfoW': {
				const uiAction = this.readArg(cpu, 0);
				const pvParam = this.readArg(cpu, 2);
				if (uiAction === 0x0030 && pvParam !== 0) { // SPI_GETWORKAREA
					this.mem.writeU32(pvParam + 0, 0);
					this.mem.writeU32(pvParam + 4, 0);
					this.mem.writeU32(pvParam + 8, 1024);
					this.mem.writeU32(pvParam + 12, 740);
				}
				this.returnStdcall(cpu, 1, 4);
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
				this.returnStdcall(cpu, this.clipboard.get(fmt) ?? 0, 1);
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
				this.returnStdcall(cpu, this.clipboard.has(fmt) ? 1 : 0, 1);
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
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'GetScrollRange': {
				const lpMin = this.readArg(cpu, 2);
				const lpMax = this.readArg(cpu, 3);
				if (lpMin !== 0) this.mem.writeU32(lpMin, 0);
				if (lpMax !== 0) this.mem.writeU32(lpMax, 100);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SetScrollRange': {
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'SetScrollPos': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'SetScrollInfo': {
				const lpsi = this.readArg(cpu, 2);
				const nPos = lpsi !== 0 ? this.mem.readI32(lpsi + 20) : 0;
				this.returnStdcall(cpu, nPos, 4);
				return;
			}

			case 'MsgWaitForMultipleObjects': {
				const nCount = this.readArg(cpu, 0) >>> 0;
				const pHandles = this.readArg(cpu, 1);
				const dwMilliseconds = this.readArg(cpu, 3) >>> 0;
				this.pumpExpiredTimers();
				if (this.messageQueue.length > 0) {
					this.returnStdcall(cpu, nCount, 5);
					return;
				}
				// Wake immediately if any visible window has a pending WM_PAINT.
				for (const w of this.windows.values()) {
					if (w.visible && w.needsPaint && w.wndProc !== 0) {
						this.returnStdcall(cpu, nCount, 5);
						return;
					}
				}
				// Check if any waited handle is already signaled (0ms poll)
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
				if (
					dwMilliseconds > 0 &&
					this.interactiveMode &&
					(this.callbackDepth === 0 || (this.inCooperativeThread && this.callbackDepth === 1))
				) {
					const hasVisible = [...this.windows.values()].some((w) => w.parentHwnd === 0 && w.visible);
					if (hasVisible) {
						// Yield this frame with EIP still at the thunk so it re-enters on the next message/timer.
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
					const nw = (uFlags & 0x0001) !== 0 ? win.width : Math.max(1, cx); // SWP_NOSIZE
					const nh = (uFlags & 0x0001) !== 0 ? win.height : Math.max(1, cy);
					this.resizeWindowSurface(win, nx, ny, nw, nh);
					if ((uFlags & 0x0040) !== 0) win.visible = true; // SWP_SHOWWINDOW
					if ((uFlags & 0x0080) !== 0) win.visible = false; // SWP_HIDEWINDOW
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
				const pwszBuff = this.readArg(cpu, 3);
				const cchBuff = this.readArg(cpu, 4) | 0;
				let written = 0;
				if (pwszBuff !== 0 && cchBuff > 0 && vk >= 0x20 && vk <= 0x7e) {
					this.mem.writeU16(pwszBuff, vk);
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
				const lpChar = this.readArg(cpu, 3);
				let written = 0;
				if (lpChar !== 0 && vk >= 0x20 && vk <= 0x7e) {
					this.mem.writeU16(lpChar, vk);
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

			case 'GetMenuItemInfoA':
			case 'GetMenuItemInfoW': {
				const isWide = fn === 'GetMenuItemInfoW';
				const hmenu = this.readArg(cpu, 0);
				const itemId = this.readArg(cpu, 1);
				const fByPos = this.readArg(cpu, 2) !== 0;
				const lpmii = this.readArg(cpu, 3);
				const menu = this.menus.get(hmenu);
				if (!menu || lpmii === 0) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const it = fByPos
					? menu.items[itemId]
					: menu.items.find((x) => x.id === itemId);
				if (!it) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const fMask = this.mem.readU32(lpmii + 4);
				if ((fMask & 0x0001) !== 0) this.mem.writeU32(lpmii + 12, it.flags & 0xff); // MIIM_STATE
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
				const menu = this.menus.get(hmenu);
				if (menu && lpmii !== 0) {
					const it = fByPos
						? menu.items[itemId]
						: menu.items.find((x) => x.id === itemId);
					if (it) {
						const fMask = this.mem.readU32(lpmii + 4);
						if ((fMask & 0x0002) !== 0) it.id = this.mem.readU32(lpmii + 16);
						if ((fMask & 0x0004) !== 0) it.subMenu = this.mem.readU32(lpmii + 20);
						if ((fMask & 0x0010) !== 0 || (fMask & 0x0040) !== 0) {
							const dwTypeData = this.mem.readU32(lpmii + 36);
							if (dwTypeData !== 0) it.text = this.readStr(dwTypeData, isWide);
						}
						this.windowTreeVersion++;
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
					const fType = this.mem.readU32(lpmi + 8);
					const wID = (fMask & 0x0002) !== 0 ? this.mem.readU32(lpmi + 16) : 0;
					const hSubMenu = (fMask & 0x0004) !== 0 ? this.mem.readU32(lpmi + 20) : 0;
					const dwTypeData = this.mem.readU32(lpmi + 36);
					const text = ((fMask & 0x0010) !== 0 || (fMask & 0x0040) !== 0) && dwTypeData !== 0
						? this.readStr(dwTypeData, isWide)
						: '';
					const entry = { id: wID, text, flags: fType, subMenu: hSubMenu };
					if (fByPos && itemPos <= menu.items.length) {
						menu.items.splice(itemPos, 0, entry);
					} else {
						menu.items.push(entry);
					}
					this.windowTreeVersion++;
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
				this.returnStdcall(cpu, 1, 8);
				return;
			}

			case 'DrawAnimatedRects': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'MonitorFromRect': {
				this.returnStdcall(cpu, 0x0001_0001, 2);
				return;
			}

			case 'EnumWindows':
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
				this.returnStdcall(cpu, 0x000c_0001, 0);
				return;
			}

			case 'SetProcessWindowStation':
			case 'CloseWindowStation':
			case 'SetThreadDesktop':
			case 'CloseDesktop':
			case 'AllowSetForegroundWindow':
			case 'OpenIcon': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'OpenInputDesktop': {
				this.returnStdcall(cpu, 0x000d_0001, 3);
				return;
			}

			case 'CloseDesktop':
			case 'SetThreadDesktop': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetUserObjectInformationA':
			case 'GetUserObjectInformationW': {
				const isWide = fn === 'GetUserObjectInformationW';
				const buf = this.readArg(cpu, 2);
				const len = this.readArg(cpu, 3) >>> 0;
				const neededPtr = this.readArg(cpu, 4);
				const name = 'Default';
				const bytesNeeded = (name.length + 1) * (isWide ? 2 : 1);
				if (neededPtr !== 0) this.mem.writeU32(neededPtr, bytesNeeded);
				if (buf === 0 || len < bytesNeeded) {
					this.mem.setLastError(122);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				this.writeStr(buf, name, isWide, Math.floor(len / (isWide ? 2 : 1)));
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'GetThreadDesktop': {
				this.returnStdcall(cpu, 0x000c_0002, 1);
				return;
			}

			case 'OpenWindowStationA':
			case 'OpenWindowStationW': {
				this.returnStdcall(cpu, 0x000c_0001, 3);
				return;
			}

			case 'OpenDesktopA':
			case 'OpenDesktopW': {
				this.returnStdcall(cpu, 0x000c_0002, 4);
				return;
			}

			case 'ShowWindowAsync': {
				this.returnStdcall(cpu, 1, 2);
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
				const lpsi = this.readArg(cpu, 2);
				if (lpsi !== 0) {
					this.mem.writeU32(lpsi + 8, 0); // nMin
					this.mem.writeU32(lpsi + 12, 100); // nMax
					this.mem.writeU32(lpsi + 16, 10); // nPage
					this.mem.writeU32(lpsi + 20, 0); // nPos
					this.mem.writeU32(lpsi + 24, 0); // nTrackPos
					this.returnStdcall(cpu, 1, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'ShowScrollBar':
			case 'EnableScrollBar': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'ScrollWindow': {
				this.returnStdcall(cpu, 1, 5);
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

			default:
				throw new Error(`Unimplemented user32.dll!${fn}`);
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
		const hasCaption = (style & WS_CAPTION) === WS_CAPTION;
		const hasThickFrame = (style & WS_THICKFRAME) !== 0;
		const hasDlgFrame = (style & WS_DLGFRAME) !== 0;
		const hasBorder = (style & WS_BORDER) !== 0;
		const cxFrame = hasThickFrame ? 4 : hasDlgFrame ? 3 : hasBorder ? 1 : 0;
		const cyFrame = cxFrame;
		const cyCaption = hasCaption ? 22 : 0;
		const cyMenu = hasMenu ? 19 : 0;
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
		} else if (msg === WM_ERASEBKGND) {
			const win = this.windows.get(hwnd);
			const cls = win ? this.windowClasses.get(win.className.toLowerCase()) : undefined;
			if (win && cls && cls.hBrush) {
				this.gdi.fillRect(wParam, 0, 0, win.width, win.height, cls.hBrush);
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
					...(clsLower === 'systabcontrol32' ? { tabs: { items: [], selectedIndex: 0 } } : {}),
					...(clsLower === 'syslistview32' ? { listView: { columns: [], rows: [], selectedIndex: -1 } } : {}),
					...(clsLower === 'msctls_statusbar32' ? { statusParts: [] } : {}),
					...(clsLower === 'combobox' || clsLower === 'listbox'
						? { listItems: [], listItemData: [], selectedIndex: -1 }
						: {}),
				};
				this.windows.set(ctrlHwnd, ctrlWin);
			}
		}

		return dlgWin;
	}

	private handleStandardControlMessage(
		win: GuestWindow,
		msg: number,
		wParam: number,
		lParam: number,
		isWide: boolean,
	): number | null {
		if (msg === BM_GETCHECK) {
			return win.checkedState;
		}
		if (msg === BM_SETCHECK) {
			win.checkedState = wParam;
			return 0;
		}
		if (msg === WM_SETTEXT && lParam !== 0) {
			win.text = this.readStr(lParam, isWide, 0x10_0000);
			win.editModified = false;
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

		// EDIT / RichEdit control messages
		if (cls === 'edit' || cls === 'richedit20w' || cls === 'richedit20a') {
			if (msg === 0x00b8 /* EM_GETMODIFY */) {
				return win.editModified ? 1 : 0;
			}
			if (msg === 0x00b9 /* EM_SETMODIFY */) {
				win.editModified = wParam !== 0;
				return 0;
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
					this.emitWindowTree();
				}
				return 0;
			}
		}

		// SysTabControl32 (TCM_* = 0x1300..0x133F)
		if (cls === 'systabcontrol32' || (msg >= 0x1300 && msg <= 0x1345)) {
			if (!win.tabs) win.tabs = { items: [], selectedIndex: 0 };
			switch (msg) {
				case 0x1304: // TCM_GETITEMCOUNT
					return win.tabs.items.length;
				case 0x1307: // TCM_INSERTITEMA
				case 0x133e: { // TCM_INSERTITEMW
					const wide = msg === 0x133e || isWide;
					const idx = Math.max(0, Math.min(wParam | 0, win.tabs.items.length));
					let text = `Tab ${idx + 1}`;
					if (lParam !== 0) {
						const mask = this.mem.readU32(lParam);
						const pszText = this.mem.readU32(lParam + 12);
						if ((mask & 1) !== 0 && pszText !== 0) {
							text = this.readStr(pszText, wide);
						}
					}
					win.tabs.items.splice(idx, 0, text);
					this.emitWindowTree();
					return idx;
				}
				case 0x1308: { // TCM_DELETEITEM
					const idx = wParam | 0;
					if (idx >= 0 && idx < win.tabs.items.length) {
						win.tabs.items.splice(idx, 1);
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
				default:
					return 0;
			}
		}

		// SysListView32 (LVM_* = 0x1000..0x10B0)
		if (cls === 'syslistview32' || (msg >= 0x1000 && msg <= 0x10b0)) {
			if (!win.listView) win.listView = { columns: [], rows: [], selectedIndex: -1 };
			switch (msg) {
				case 0x1004: // LVM_GETITEMCOUNT
					return win.listView.rows.length;
				case 0x101b: // LVM_INSERTCOLUMNA
				case 0x1061: { // LVM_INSERTCOLUMNW
					const wide = msg === 0x1061 || isWide;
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
					const wide = msg === 0x104d || isWide;
					let idx = win.listView.rows.length;
					let text = '';
					if (lParam !== 0) {
						const mask = this.mem.readU32(lParam);
						const reqIdx = this.mem.readI32(lParam + 4);
						if (reqIdx >= 0 && reqIdx <= win.listView.rows.length) idx = reqIdx;
						const psz = this.mem.readU32(lParam + 20);
						if ((mask & 0x01) !== 0 && psz !== 0 && psz !== 0xffff_ffff) {
							text = this.readStr(psz, wide);
						}
					}
					const colCount = Math.max(1, win.listView.columns.length);
					const row = new Array<string>(colCount).fill('');
					row[0] = text;
					win.listView.rows.splice(idx, 0, row);
					this.emitWindowTree();
					return idx;
				}
				case 0x1006: // LVM_SETITEMA
				case 0x104c: // LVM_SETITEMW
				case 0x102e: // LVM_SETITEMTEXTA
				case 0x1074: { // LVM_SETITEMTEXTW
					const wide = msg === 0x104c || msg === 0x1074 || isWide;
					if (lParam !== 0) {
						const iItem = (msg === 0x102e || msg === 0x1074) ? (wParam | 0) : this.mem.readI32(lParam + 4);
						const iSubItem = this.mem.readI32(lParam + 8);
						const psz = this.mem.readU32(lParam + 20);
						if (iItem >= 0 && iItem < win.listView.rows.length && iSubItem >= 0) {
							const row = win.listView.rows[iItem];
							while (row.length <= iSubItem) row.push('');
							if (psz !== 0 && psz !== 0xffff_ffff) {
								row[iSubItem] = this.readStr(psz, wide);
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
						this.emitWindowTree();
						return 1;
					}
					return 0;
				}
				case 0x1009: // LVM_DELETEALLITEMS
					win.listView.rows = [];
					win.listView.selectedIndex = -1;
					this.emitWindowTree();
					return 1;
				case 0x100c: // LVM_GETNEXTITEM
					return -1 >>> 0;
				case 0x101d: { // LVM_GETCOLUMNWIDTH
					const col = win.listView.columns[wParam | 0];
					return col ? col.width : 80;
				}
				case 0x101e: { // LVM_SETCOLUMNWIDTH
					const col = win.listView.columns[wParam | 0];
					if (col && (lParam | 0) > 0) col.width = lParam | 0;
					return 1;
				}
				case 0x102f: // LVM_SETITEMCOUNT
					return 1;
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
				while (win.statusParts.length <= part) win.statusParts.push('');
				win.statusParts[part] = text;
				win.text = win.statusParts.filter(Boolean).join('   |   ');
				this.emitWindowTree();
				return 1;
			}
			if (msg === 0x0406 /* SB_GETPARTS */) {
				return Math.max(1, win.statusParts.length);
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
				case 0x0146: // CB_GETCOUNT
					return win.listItems.length;
				case 0x0147: // CB_GETCURSEL
					return win.selectedIndex >>> 0;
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
				case 0x018b: // LB_GETCOUNT
					return win.listItems.length;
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
			const nextSurface = createSurface(width, height, 0x00ff_ffff);
			// Preserve overlapping pixels
			const copyW = Math.min(win.width, width);
			const copyH = Math.min(win.height, height);
			for (let row = 0; row < copyH; row++) {
				const srcOff = row * win.width * 4;
				const dstOff = row * width * 4;
				nextSurface.rgba.set(win.surface.rgba.subarray(srcOff, srcOff + copyW * 4), dstOff);
			}
			win.width = width;
			win.height = height;
			win.surface = nextSurface;
			win.framebuffer = nextSurface.rgba;
			win.dirty = true;
			win.needsPaint = true;
			this.gdi.rebindWindowSurface(win.hwnd, nextSurface);
		}
	}

	private markDcDirty(hdc: number): void {
		const dc = this.gdi.getDc(hdc);
		if (dc && dc.hwnd) {
			const win = this.windows.get(dc.hwnd);
			if (win) win.dirty = true;
		}
	}

	private findOrCreateDlgItem(hDlg: number, nID: number): GuestWindow {
		for (const w of this.windows.values()) {
			if (w.parentHwnd === hDlg && w.controlId === nID) {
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

	private pumpExpiredTimers(): void {
		if (this.timers.size === 0) return;
		const now = Date.now();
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

	private writeMsgStruct(lpMsg: number, msg: Win32QueuedMessage): void {
		if (lpMsg === 0) return;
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
	private dispatchGdi32(cpu: X86Cpu, fn: string): void {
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
					this.readStr(this.readArg(cpu, 13), isWide),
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
				const face = this.readStr(lplf + 28, isWide, 32);
				this.returnStdcall(cpu, this.gdi.createFont(height, width, weight, italic, underline, face), 1);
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
				const first = this.readArg(cpu, 1) >>> 0;
				const last = this.readArg(cpu, 2) >>> 0;
				const lpBuf = this.readArg(cpu, 3);
				if (lpBuf !== 0 && last >= first && last - first < 65536) {
					for (let c = first; c <= last; c++) {
						this.mem.writeU32(lpBuf + (c - first) * 4, 8);
					}
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'EnumFontFamiliesExA':
			case 'EnumFontFamiliesExW': {
				// (hdc, lpLogfont, lpProc, lParam, dwFlags)
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'EnumFontFamiliesA':
			case 'EnumFontFamiliesW': {
				this.returnStdcall(cpu, 1, 4);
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

			case 'CreateDIBSection': {
				// (hdc, pbmi, usage, ppvBits, hSection, offset)
				const pbmi = this.readArg(cpu, 1);
				const ppvBits = this.readArg(cpu, 3);
				const width = Math.max(1, pbmi !== 0 ? this.mem.readI32(pbmi + 4) : 16);
				const height = Math.max(1, pbmi !== 0 ? Math.abs(this.mem.readI32(pbmi + 8)) : 16);
				const bpp = pbmi !== 0 ? (this.mem.readU16(pbmi + 14) || 32) : 32;
				const stride = (((width * bpp + 31) >>> 5) << 2);
				const bitsAddr = this.mem.heapAlloc(Math.max(4, stride * height), true);
				if (ppvBits !== 0) this.mem.writeU32(ppvBits, bitsAddr);
				const surface = createSurface(width, height, 0x0000_0000);
				this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, bpp, bitsAddr), 6);
				return;
			}

			case 'CreateDIBitmap': {
				const lpbmih = this.readArg(cpu, 1);
				const lpbInit = this.readArg(cpu, 3);
				const lpbmi = this.readArg(cpu, 4);
				const surface = (lpbInit !== 0 && (lpbmi !== 0 || lpbmih !== 0))
					? this.gdi.decodeDib(this.mem, lpbmi || lpbmih, lpbInit)
					: null;
				if (surface) {
					this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 6);
				} else {
					const w = lpbmih !== 0 ? Math.max(1, this.mem.readI32(lpbmih + 4)) : 16;
					const h = lpbmih !== 0 ? Math.max(1, Math.abs(this.mem.readI32(lpbmih + 8))) : 16;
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
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'ResizePalette': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetDIBColorTable': {
				const cEntries = this.readArg(cpu, 2);
				this.returnStdcall(cpu, cEntries, 4);
				return;
			}

			case 'GetSystemPaletteEntries':
			case 'GetPaletteEntries':
			case 'SetPaletteEntries': {
				const nEntries = Math.min(256, this.readArg(cpu, 2) >>> 0);
				const lppe = this.readArg(cpu, 3);
				if (fn !== 'SetPaletteEntries' && lppe !== 0 && nEntries > 0) {
					this.mem.zero(lppe, nEntries * 4);
				}
				this.returnStdcall(cpu, nEntries, 4);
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
				this.returnStdcall(cpu, 2, 5); // SIMPLEREGION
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
					// BITMAP struct = 24 bytes
					if (lpvObject !== 0 && cbBuffer >= 24) {
						this.mem.writeU32(lpvObject + 0, 0); // bmType
						this.mem.writeU32(lpvObject + 4, obj.surface.width);
						this.mem.writeU32(lpvObject + 8, obj.surface.height);
						this.mem.writeU32(lpvObject + 12, obj.surface.width * 4);
						this.mem.writeU16(lpvObject + 16, 1); // bmPlanes
						this.mem.writeU16(lpvObject + 18, obj.bpp);
						this.mem.writeU32(lpvObject + 20, obj.dibBitsAddr ?? 0);
					}
					this.returnStdcall(cpu, 24, 3);
					return;
				}
				if (obj.kind === 'font') {
					const size = fn === 'GetObjectW' ? 92 : 60;
					if (lpvObject !== 0 && cbBuffer >= size) {
						this.mem.zero(lpvObject, size);
						this.mem.writeU32(lpvObject + 0, (-obj.height) >>> 0);
						this.mem.writeU32(lpvObject + 4, obj.width);
						this.mem.writeU32(lpvObject + 16, obj.weight);
						this.writeStr(lpvObject + 28, obj.faceName, fn === 'GetObjectW', 32);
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
				this.returnStdcall(cpu, 1, 4);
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
				else if (idx === 8) val = 1024; // HORZRES
				else if (idx === 10) val = 768; // VERTRES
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
				const res = this.gdi.setPixel(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3),
				);
				this.returnStdcall(cpu, fn === 'SetPixelV' ? (res !== 0xffff_ffff ? 1 : 0) : res, 4);
				return;
			}

			case 'GetPixel': {
				this.returnStdcall(
					cpu,
					this.gdi.getPixel(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0),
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
				this.returnStdcall(
					cpu,
					this.gdi.lineTo(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0) ? 1 : 0,
					3,
				);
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
				const ok = fn === 'Polygon' ? this.gdi.polygon(hdc, pts) : this.gdi.polyline(hdc, pts);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'Rectangle': {
				this.returnStdcall(
					cpu,
					this.gdi.rectangle(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
					) ? 1 : 0,
					5,
				);
				return;
			}

			case 'RoundRect': {
				this.returnStdcall(
					cpu,
					this.gdi.roundRect(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
						this.readArg(cpu, 5) | 0,
						this.readArg(cpu, 6) | 0,
					) ? 1 : 0,
					7,
				);
				return;
			}

			case 'Ellipse': {
				this.returnStdcall(
					cpu,
					this.gdi.ellipse(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
					) ? 1 : 0,
					5,
				);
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
					const text = this.readStr(lpStr, fn === 'TextOutW', count).slice(0, count);
					const ok = this.gdi.textOut(hdc, x, y, text);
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
				const text = lpStr !== 0 && count > 0 ? this.readStr(lpStr, fn === 'ExtTextOutW', count).slice(0, count) : '';
				const ok = this.gdi.extTextOut(hdc, x, y, options, rect, text);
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
				if (lptm !== 0) {
					const tm = this.gdi.getTextMetrics(hdc);
					this.mem.zero(lptm, isWide ? 60 : 56);
					this.mem.writeU32(lptm + 0, tm.tmHeight);
					this.mem.writeU32(lptm + 4, tm.tmAscent);
					this.mem.writeU32(lptm + 8, tm.tmDescent);
					this.mem.writeU32(lptm + 12, tm.tmInternalLeading);
					this.mem.writeU32(lptm + 16, tm.tmExternalLeading);
					this.mem.writeU32(lptm + 20, tm.tmAveCharWidth);
					this.mem.writeU32(lptm + 24, tm.tmMaxCharWidth);
					this.mem.writeU32(lptm + 28, tm.tmWeight);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'BitBlt': {
				const ok = this.gdi.bitBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 9);
				return;
			}

			case 'StretchBlt': {
				const ok = this.gdi.stretchBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					this.readArg(cpu, 10),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 11);
				return;
			}

			case 'PatBlt': {
				const hdc = this.readArg(cpu, 0);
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

			case 'TransparentBlt': {
				const hdc = this.readArg(cpu, 0);
				const ok = this.gdi.transparentBlt(
					hdc,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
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
				);
				if (lines > 0) this.markDcDirty(hdc);
				this.returnStdcall(cpu, lines, 13);
				return;
			}

			case 'SetDIBitsToDevice': {
				const hdc = this.readArg(cpu, 0);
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
				);
				if (lines > 0) this.markDcDirty(hdc);
				this.returnStdcall(cpu, lines, 12);
				return;
			}

			case 'SetDIBits':
			case 'GetDIBits': {
				this.returnStdcall(cpu, this.readArg(cpu, 3), 7);
				return;
			}

			case 'AlphaBlend': {
				const ok = this.gdi.stretchBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					SRCCOPY,
				);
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
				const face = 'MS Sans Serif';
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
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'LPtoDP': {
				this.returnStdcall(cpu, 1, 3);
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

			case 'CombineRgn': {
				this.returnStdcall(cpu, 2, 4); // SIMPLEREGION
				return;
			}

			case 'SetRectRgn': {
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'FillRgn': {
				this.returnStdcall(cpu, 1, 3);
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
				this.returnStdcall(cpu, 1, 3);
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

			case 'SwapBuffers': {
				this.graphics.dispatch(
					'opengl32.dll',
					'SwapBuffers',
					cpu,
					this.mem,
					(c, i) => this.readArg(c, i),
					(c, r, n) => this.returnStdcall(c, r, n),
					(c, r) => this.returnCdecl(c, r),
				);
				return;
			}

			default:
				throw new Error(`Unimplemented gdi32.dll!${fn}`);
		}
	}

	// =========================================================================
	// msvcrt.dll (cdecl!)
	// =========================================================================
	private dispatchMsvcrt(cpu: X86Cpu, fn: string): void {
		switch (fn) {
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

			case '_wfullpath': {
				const absPtr = this.readArg(cpu, 0);
				const relPtr = this.readArg(cpu, 1);
				const maxLen = this.readArg(cpu, 2) >>> 0;
				const rel = relPtr !== 0 ? this.mem.readWString(relPtr) : '';
				let resolved = rel;
				if (!/^[a-zA-Z]:/.test(rel) && !rel.startsWith('\\\\')) {
					const base = this.currentDir.endsWith('\\') ? this.currentDir : `${this.currentDir}\\`;
					resolved = rel.startsWith('\\') || rel.startsWith('/') ? `${base.slice(0, 2)}${rel}` : `${base}${rel}`;
				}
				resolved = resolved.replace(/\//g, '\\');
				const dst = absPtr !== 0 ? absPtr : this.mem.heapAlloc((resolved.length + 1) * 2, true);
				if (dst !== 0) {
					const limit = absPtr !== 0 && maxLen > 0 ? maxLen : resolved.length + 1;
					this.mem.writeWString(dst, resolved.slice(0, Math.max(0, limit - 1)));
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
			case '__set_app_type':
			case '_controlfp':
			case '_cexit':
			case '_c_exit':
			case '_XcptFilter': {
				this.returnCdecl(cpu, 0);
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
				throw new Error(`Unimplemented msvcrt.dll!${fn}`);
		}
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
		const opened = this.regHandles.get(u);
		return opened ? opened.keyPath : null;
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
				this.returnStdcall(cpu, 0x7000_0001, 3);
				return;
			}

			case 'OpenServiceA':
			case 'OpenServiceW': {
				this.returnStdcall(cpu, 0x7000_0002, 3);
				return;
			}

			case 'CloseServiceHandle': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'QueryServiceStatus': {
				const lpStatus = this.readArg(cpu, 1);
				if (lpStatus !== 0) {
					this.mem.zero(lpStatus, 28);
					this.mem.writeU32(lpStatus + 4, 4); // SERVICE_RUNNING
				}
				this.returnStdcall(cpu, 1, 2);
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
				// (pIdentifierAuthority, nSubAuthorityCount, nSubAuth0..7, pSid) = 12 args
				const pAuth = this.readArg(cpu, 0);
				const count = Math.min(8, this.readArg(cpu, 1) & 0xff);
				const pSidOut = this.readArg(cpu, 11);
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
				this.returnStdcall(cpu, 1, 12);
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

				const basePath = this.resolveHkeyPrefix(hKey);
				if (!basePath) {
					this.returnStdcall(cpu, 6, argc); // ERROR_INVALID_HANDLE
					return;
				}
				const subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				const res = this.kernel.NtOpenKey(fullPath);
				if (!ntSuccess(res.status)) {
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

				const rec = this.regHandles.get(hKey);
				if (!rec) {
					this.returnStdcall(cpu, 6, 6);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, isWide) : '';
				const res = this.kernel.NtQueryValueKey(rec.ntHandle, valueName);
				if (!ntSuccess(res.status) || !res.value) {
					this.returnStdcall(cpu, 2, 6);
					return;
				}

				const val = res.value;
				if (lpType !== 0) this.mem.writeU32(lpType, val.type);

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

				const rec = this.regHandles.get(hKey);
				if (!rec) {
					this.returnStdcall(cpu, 6, 6);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, isWide) : '';
				let regVal: RegValue;
				if (dwType === RegValueType.REG_DWORD && lpData !== 0 && cbData >= 4) {
					regVal = { type: RegValueType.REG_DWORD, data: this.mem.readU32(lpData) };
				} else if (dwType === RegValueType.REG_SZ || dwType === RegValueType.REG_EXPAND_SZ) {
					const maxChars = isWide ? Math.floor(cbData / 2) : cbData;
					const str = lpData !== 0 ? this.readStr(lpData, isWide, maxChars) : '';
					regVal = {
						type: dwType === RegValueType.REG_EXPAND_SZ ? RegValueType.REG_EXPAND_SZ : RegValueType.REG_SZ,
						data: str,
					};
				} else {
					const bytes = lpData !== 0 && cbData > 0 ? this.mem.readBytes(lpData, cbData) : new Uint8Array(0);
					regVal = { type: RegValueType.REG_BINARY, data: bytes };
				}

				const st = await this.kernel.NtSetValueKey(rec.ntHandle, valueName, regVal);
				this.returnStdcall(cpu, ntSuccess(st) ? 0 : 87, 6);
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

			case 'AllocateAndInitializeSid': {
				const pSidPtr = this.readArg(cpu, 10);
				if (pSidPtr !== 0) {
					const sid = this.mem.heapAlloc(32, true);
					this.mem.writeU8(sid, 1); // revision
					this.mem.writeU8(sid + 1, this.readArg(cpu, 1) & 0xff); // subauth count
					this.mem.writeU32(pSidPtr, sid);
				}
				this.returnStdcall(cpu, 1, 11);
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
				this.returnStdcall(cpu, 16, 1);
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

			case 'GetSiteSidFromToken':
			case 'IsTokenRestricted':
			case 'IsValidSid':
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

			case 'RegSetValueA':
			case 'RegSetValueW': {
				this.returnStdcall(cpu, 0, 5);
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
				const maxName = lpcchValName !== 0 ? this.mem.readU32(lpcchValName) : 0;
				if (lpValName !== 0 && maxName > 0) {
					const written = this.writeStr(lpValName, entry.name, isWide, maxName);
					if (lpcchValName !== 0) this.mem.writeU32(lpcchValName, written);
				} else if (lpcchValName !== 0) {
					this.mem.writeU32(lpcchValName, entry.name.length);
				}
				if (lpType !== 0) this.mem.writeU32(lpType, entry.value.type);
				if (lpData !== 0 && lpcbData !== 0) {
					const cap = this.mem.readU32(lpcbData);
					if (entry.value.type === RegValueType.REG_DWORD) {
						if (cap >= 4) this.mem.writeU32(lpData, Number(entry.value.data) >>> 0);
						this.mem.writeU32(lpcbData, 4);
					} else if (typeof entry.value.data === 'string') {
						const str = entry.value.data;
						const unit = isWide ? 2 : 1;
						const maxChars = Math.floor(cap / unit);
						if (maxChars > 0) this.writeStr(lpData, str, isWide, maxChars);
						this.mem.writeU32(lpcbData, (str.length + 1) * unit);
					} else {
						this.mem.writeU32(lpcbData, 0);
					}
				}
				this.returnStdcall(cpu, 0, 8);
				return;
			}

			case 'RegQueryInfoKeyA':
			case 'RegQueryInfoKeyW': {
				const hKey = this.readArg(cpu, 0);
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
				const subKeys = this.kernel.registry.enumSubKeys(keyPath) ?? [];
				const vals = this.kernel.registry.enumValues(keyPath) ?? [];
				let maxSub = 0;
				for (const s of subKeys) if (s.length > maxSub) maxSub = s.length;
				let maxValName = 0;
				for (const v of vals) if (v.name.length > maxValName) maxValName = v.name.length;
				if (lpcSubKeys !== 0) this.mem.writeU32(lpcSubKeys, subKeys.length);
				if (lpcMaxSubKeyLen !== 0) this.mem.writeU32(lpcMaxSubKeyLen, maxSub);
				if (lpcMaxClassLen !== 0) this.mem.writeU32(lpcMaxClassLen, 0);
				if (lpcValues !== 0) this.mem.writeU32(lpcValues, vals.length);
				if (lpcMaxValueNameLen !== 0) this.mem.writeU32(lpcMaxValueNameLen, maxValName);
				if (lpcMaxValueLen !== 0) this.mem.writeU32(lpcMaxValueLen, 256);
				if (lpcbSecurityDescriptor !== 0) this.mem.writeU32(lpcbSecurityDescriptor, 0);
				if (lpftLastWriteTime !== 0) this.mem.zero(lpftLastWriteTime, 8);
				this.returnStdcall(cpu, 0, 12);
				return;
			}

			default:
				throw new Error(`Unimplemented advapi32.dll!${fn}`);
		}
	}

	// =========================================================================
	// shell32.dll
	// =========================================================================
	private dispatchShell32(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'Ordinal#258':
			case 'LinkWindow_RegisterClass': {
				this.returnStdcall(cpu, 1, 0);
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
			case 'SHGetSpecialFolderPathW': {
				// (hwnd, pszPath, csidl, fCreate)
				const pszPath = this.readArg(cpu, 1);
				const csidl = this.readArg(cpu, 2) & 0xff;
				const isWide = fn === 'SHGetSpecialFolderPathW';
				let folder = 'C:\\Documents and Settings\\User\\My Documents';
				if (csidl === 0x0024) folder = 'C:\\WINDOWS';
				else if (csidl === 0x0025) folder = 'C:\\WINDOWS\\system32';
				else if (csidl === 0x001a) folder = 'C:\\Documents and Settings\\User\\Application Data';
				else if (csidl === 0x001c) folder = 'C:\\Documents and Settings\\User\\Local Settings\\Application Data';
				if (pszPath !== 0) {
					this.writeStr(pszPath, folder, isWide, 260);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'ShellAboutA':
			case 'ShellAboutW': {
				const isWide = fn === 'ShellAboutW';
				const hwndParent = this.readArg(cpu, 0);
				const rawApp = this.readStr(this.readArg(cpu, 1), isWide);
				const szOther = this.readStr(this.readArg(cpu, 2), isWide);
				const hashIdx = rawApp.indexOf('#');
				const captionApp = (hashIdx >= 0 ? rawApp.slice(0, hashIdx) : rawApp) || 'Windows';
				const headingText = (hashIdx >= 0 ? rawApp.slice(hashIdx + 1) : rawApp) || 'Microsoft (R) Windows';
				const caption = `About ${captionApp}`;
				const memKb = Math.floor(this.mem.maxBytes / 1024);
				const upperLines = [
					headingText,
					'Version 5.1 (Build 2600.xpsp_sp3_gdr.100427-1636 : Service Pack 3)',
					'Copyright (C) 1981-2001 Microsoft Corporation',
					...(szOther ? [szOther] : []),
					'This product is licensed under the terms of the End-User License Agreement to:',
					'    vibeOS User',
				];
				const memoryLine = `Physical memory available to Windows:   ${memKb.toLocaleString()} KB`;

				// Create a native Windows XP About dialog window with painted Luna banner + controls.
				const dlgW = 414;
				const dlgH = 336;
				const dlgHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const surface = createSurface(dlgW, dlgH, this.gdi.getSysColor(15));
				const rgba = surface.rgba;
				// Paint classic Windows XP Luna blue banner gradient (top 68px) + gold accent stripe.
				for (let y = 0; y < 72; y++) {
					for (let x = 0; x < dlgW; x++) {
						const off = (y * dlgW + x) * 4;
						if (y < 68) {
							const t = x / dlgW;
							const v = y / 68;
							rgba[off] = Math.round(10 + 92 * t + 18 * (1 - v));
							rgba[off + 1] = Math.round(36 + 114 * t + 28 * (1 - v));
							rgba[off + 2] = Math.round(106 + 118 * t + 16 * (1 - v));
							rgba[off + 3] = 255;
						} else if (y < 71) {
							rgba[off] = 244;
							rgba[off + 1] = 160;
							rgba[off + 2] = 32;
							rgba[off + 3] = 255;
						} else {
							rgba[off] = 128;
							rgba[off + 1] = 128;
							rgba[off + 2] = 128;
							rgba[off + 3] = 255;
						}
					}
				}
				// Paint stylized four-pane Windows flag in the upper-right banner corner.
				const flagX = dlgW - 56;
				const flagY = 16;
				const panes: Array<[number, number, number, number, number]> = [
					[0, 0, 229, 80, 42], // red-orange
					[18, 2, 124, 187, 0], // green
					[0, 18, 0, 161, 241], // blue
					[18, 20, 255, 187, 0], // yellow
				];
				for (const [px, py, r, g, b] of panes) {
					for (let dy = 0; dy < 14; dy++) {
						for (let dx = 0; dx < 14; dx++) {
							const x = flagX + px + dx;
							const y = flagY + py + dy;
							if (x >= 0 && x < dlgW && y >= 0 && y < 68) {
								const off = (y * dlgW + x) * 4;
								rgba[off] = r;
								rgba[off + 1] = g;
								rgba[off + 2] = b;
								rgba[off + 3] = 255;
							}
						}
					}
				}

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

				let lineY = 86;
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
				// Paint classic etched horizontal separator above physical memory line.
				const sepY = Math.min(lineY + 8, dlgH - 96);
				for (let x = 20; x < dlgW - 20; x++) {
					if (sepY < dlgH) {
						const offTop = (sepY * dlgW + x) * 4;
						rgba[offTop] = 172;
						rgba[offTop + 1] = 168;
						rgba[offTop + 2] = 153;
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
				addChild('BUTTON', 'OK', dlgW - 96, dlgH - 36, 76, 24, 1, 0x0001); // BS_DEFPUSHBUTTON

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
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'ShellExecuteA':
			case 'ShellExecuteW': {
				this.returnStdcall(cpu, 42, 6); // > 32 indicates success
				return;
			}

			case 'DragAcceptFiles': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'DragQueryFileA':
			case 'DragQueryFileW': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'DragFinish': {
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
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Ordinal#61': {
				// RunFileDlg
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'Ordinal#100': {
				// SHRestricted -> 0 (no restrictions)
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Ordinal#195': {
				// SHFree
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.heapFree(ptr);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			default:
				throw new Error(`Unimplemented shell32.dll!${fn}`);
		}
	}

	// =========================================================================
	// comctl32.dll
	// =========================================================================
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
				const tbHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const parentWin = this.windows.get(hwndParent);
				const tbW = parentWin ? parentWin.width : 320;
				const tbH = 28;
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
				this.returnStdcall(cpu, this.gdi.createCompatibleBitmap(0, 16, 16), 5);
				return;
			}

			case 'Ordinal#4': {
				// ShowHideMenuCtl(hWnd, uFlags, lpInfo)
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'ImageList_Create': {
				const cx = this.readArg(cpu, 0) | 0;
				const cy = this.readArg(cpu, 1) | 0;
				const h = this.nextImageList;
				this.nextImageList += 4;
				this.imageLists.set(h, { cx, cy, bkColor: 0xffff_ffff, icons: [] });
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
					if (idx < 0) list.icons.length = 0;
					else if (idx < list.icons.length) list.icons.splice(idx, 1);
				}
				this.returnStdcall(cpu, 1, 2);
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
				if (idx < 0 || idx >= list.icons.length) {
					list.icons.push(hicon);
					this.returnStdcall(cpu, list.icons.length - 1, 3);
				} else {
					list.icons[idx] = hicon;
					this.returnStdcall(cpu, idx, 3);
				}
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
				throw new Error(`Unimplemented comctl32.dll!${fn}`);
		}
	}

	// =========================================================================
	// ddraw.dll (DirectDrawCreate + IDirectDraw & IDirectDrawSurface COM vtables)
	// =========================================================================
	private ensureDirectDrawVtables(): void {
		if (this.ddVtableAddr === 0) {
			const ddMethods = [
				'IDirectDraw::QueryInterface',
				'IDirectDraw::AddRef',
				'IDirectDraw::Release',
				'IDirectDraw::Compact',
				'IDirectDraw::CreateClipper',
				'IDirectDraw::CreatePalette',
				'IDirectDraw::CreateSurface',
				'IDirectDraw::DuplicateSurface',
				'IDirectDraw::EnumDisplayModes',
				'IDirectDraw::EnumSurfaces',
				'IDirectDraw::FlipToGDISurface',
				'IDirectDraw::GetCaps',
				'IDirectDraw::GetDisplayMode',
				'IDirectDraw::GetFourCCCodes',
				'IDirectDraw::GetGDISurface',
				'IDirectDraw::GetMonitorFrequency',
				'IDirectDraw::GetScanLine',
				'IDirectDraw::GetVerticalBlankStatus',
				'IDirectDraw::Initialize',
				'IDirectDraw::RestoreDisplayMode',
				'IDirectDraw::SetCooperativeLevel',
				'IDirectDraw::SetDisplayMode',
				'IDirectDraw::WaitForVerticalBlank',
			];
			this.ddVtableAddr = this.mem.heapAlloc(ddMethods.length * 4, true);
			for (let i = 0; i < ddMethods.length; i++) {
				const entry = this.imports.register('ddraw.dll', ddMethods[i]);
				this.mem.writeU32(this.ddVtableAddr + i * 4, entry.thunkAddr);
			}
		}

		if (this.ddsVtableAddr === 0) {
			const ddsMethods = [
				'IDirectDrawSurface::QueryInterface',
				'IDirectDrawSurface::AddRef',
				'IDirectDrawSurface::Release',
				'IDirectDrawSurface::AddAttachedSurface',
				'IDirectDrawSurface::AddOverlayDirtyRect',
				'IDirectDrawSurface::Blt',
				'IDirectDrawSurface::BltBatch',
				'IDirectDrawSurface::BltFast',
				'IDirectDrawSurface::DeleteAttachedSurface',
				'IDirectDrawSurface::EnumAttachedSurfaces',
				'IDirectDrawSurface::EnumOverlayZOrders',
				'IDirectDrawSurface::Flip',
				'IDirectDrawSurface::GetAttachedSurface',
				'IDirectDrawSurface::GetBltStatus',
				'IDirectDrawSurface::GetCaps',
				'IDirectDrawSurface::GetClipper',
				'IDirectDrawSurface::GetColorKey',
				'IDirectDrawSurface::GetDC',
				'IDirectDrawSurface::GetFlipStatus',
				'IDirectDrawSurface::GetOverlayPosition',
				'IDirectDrawSurface::GetPalette',
				'IDirectDrawSurface::GetPixelFormat',
				'IDirectDrawSurface::GetSurfaceDesc',
				'IDirectDrawSurface::Initialize',
				'IDirectDrawSurface::IsLost',
				'IDirectDrawSurface::Lock',
				'IDirectDrawSurface::ReleaseDC',
				'IDirectDrawSurface::Restore',
				'IDirectDrawSurface::SetClipper',
				'IDirectDrawSurface::SetColorKey',
				'IDirectDrawSurface::SetOverlayPosition',
				'IDirectDrawSurface::SetPalette',
				'IDirectDrawSurface::Unlock',
				'IDirectDrawSurface::UpdateOverlay',
				'IDirectDrawSurface::UpdateOverlayDisplay',
				'IDirectDrawSurface::UpdateOverlayZOrder',
			];
			this.ddsVtableAddr = this.mem.heapAlloc(ddsMethods.length * 4, true);
			for (let i = 0; i < ddsMethods.length; i++) {
				const entry = this.imports.register('ddraw.dll', ddsMethods[i]);
				this.mem.writeU32(this.ddsVtableAddr + i * 4, entry.thunkAddr);
			}
		}
	}

	private presentDirectDrawSurface(surf: DirectDrawSurfaceObject): void {
		const win = surf.dd.hwnd !== 0
			? this.windows.get(surf.dd.hwnd)
			: this.windows.values().next().value;
		if (!win) return;
		if (win.width !== surf.width || win.height !== surf.height) {
			this.resizeWindowSurface(win, win.x, win.y, surf.width, surf.height);
		}
		const bpp = surf.bpp;
		const dst = win.framebuffer;
		for (let y = 0; y < surf.height; y++) {
			const rowAddr = surf.pixelAddr + y * surf.pitch;
			for (let x = 0; x < surf.width; x++) {
				let r = 0;
				let g = 0;
				let b = 0;
				if (bpp === 32) {
					const off = rowAddr + x * 4;
					b = this.mem.readU8(off);
					g = this.mem.readU8(off + 1);
					r = this.mem.readU8(off + 2);
				} else if (bpp === 24) {
					const off = rowAddr + x * 3;
					b = this.mem.readU8(off);
					g = this.mem.readU8(off + 1);
					r = this.mem.readU8(off + 2);
				} else if (bpp === 16) {
					const px = this.mem.readU16(rowAddr + x * 2);
					r = ((px >>> 11) & 0x1f) * 8;
					g = ((px >>> 5) & 0x3f) * 4;
					b = (px & 0x1f) * 8;
				} else {
					const idx = this.mem.readU8(rowAddr + x);
					r = g = b = idx;
				}
				const dOff = (y * surf.width + x) * 4;
				dst[dOff] = r;
				dst[dOff + 1] = g;
				dst[dOff + 2] = b;
				dst[dOff + 3] = 255;
			}
		}
		this.emitFramebuffer(win);
	}

	private dispatchDirectDraw(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'DirectDrawCreate':
			case 'DirectDrawCreateEx': {
				const argc = fn === 'DirectDrawCreateEx' ? 4 : 3;
				const ppDD = this.readArg(cpu, 1);
				if (ppDD === 0) {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, argc);
					return;
				}
				this.ensureDirectDrawVtables();
				const objAddr = this.mem.heapAlloc(8, true);
				this.mem.writeU32(objAddr, this.ddVtableAddr);
				this.ddObjects.set(objAddr, {
					objAddr,
					refCount: 1,
					hwnd: 0,
					width: 640,
					height: 480,
					bpp: 32,
				});
				this.mem.writeU32(ppDD, objAddr);
				this.returnStdcall(cpu, DD_OK, argc);
				return;
			}

			case 'IDirectDraw::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const dd = this.ddObjects.get(self);
				if (dd && ppv !== 0) {
					dd.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, DD_OK, 3);
				} else {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				}
				return;
			}

			case 'IDirectDraw::AddRef': {
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dd ? ++dd.refCount : 1, 1);
				return;
			}

			case 'IDirectDraw::Release': {
				const self = this.readArg(cpu, 0);
				const dd = this.ddObjects.get(self);
				if (!dd) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				dd.refCount = Math.max(0, dd.refCount - 1);
				if (dd.refCount === 0) {
					this.ddObjects.delete(self);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, dd.refCount, 1);
				return;
			}

			case 'IDirectDraw::SetCooperativeLevel': {
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				const hwnd = this.readArg(cpu, 1);
				if (dd) dd.hwnd = hwnd;
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDraw::SetDisplayMode': {
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				const w = this.readArg(cpu, 1);
				const h = this.readArg(cpu, 2);
				const bpp = this.readArg(cpu, 3);
				if (dd) {
					if (w > 0) dd.width = w;
					if (h > 0) dd.height = h;
					if (bpp > 0) dd.bpp = bpp;
				}
				this.returnStdcall(cpu, DD_OK, 4);
				return;
			}

			case 'IDirectDraw::RestoreDisplayMode':
			case 'IDirectDraw::Compact':
			case 'IDirectDraw::FlipToGDISurface': {
				this.returnStdcall(cpu, DD_OK, 1);
				return;
			}

			case 'IDirectDraw::WaitForVerticalBlank': {
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDraw::CreateSurface': {
				// (this, lpDDSurfaceDesc, lplpDDSurface, pUnkOuter)
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				const lpDesc = this.readArg(cpu, 1);
				const ppSurf = this.readArg(cpu, 2);
				if (!dd || lpDesc === 0 || ppSurf === 0) {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 4);
					return;
				}
				this.ensureDirectDrawVtables();
				// DDSURFACEDESC: dwSize(0), dwFlags(4), dwHeight(8), dwWidth(12), lPitch(16), dwBackBufferCount(20), ddsCaps(104)
				const dwFlags = this.mem.readU32(lpDesc + 4);
				const h = (dwFlags & 0x0002) !== 0 ? (this.mem.readU32(lpDesc + 8) || dd.height) : dd.height;
				const w = (dwFlags & 0x0004) !== 0 ? (this.mem.readU32(lpDesc + 12) || dd.width) : dd.width;
				const caps = this.mem.readU32(lpDesc + 104);
				const isPrimary = (caps & 0x0000_0200) !== 0; // DDSCAPS_PRIMARYSURFACE
				const bytesPerPx = Math.max(1, dd.bpp >>> 3);
				const pitch = w * bytesPerPx;
				const pixelAddr = this.mem.heapAlloc(Math.max(4, pitch * h), true);
				const objAddr = this.mem.heapAlloc(8, true);
				this.mem.writeU32(objAddr, this.ddsVtableAddr);

				let backBuffer: DirectDrawSurfaceObject | null = null;
				if (isPrimary && (dwFlags & 0x0020) !== 0) { // DDSD_BACKBUFFERCOUNT
					const bbPixelAddr = this.mem.heapAlloc(Math.max(4, pitch * h), true);
					const bbObjAddr = this.mem.heapAlloc(8, true);
					this.mem.writeU32(bbObjAddr, this.ddsVtableAddr);
					backBuffer = {
						objAddr: bbObjAddr,
						refCount: 1,
						dd,
						width: w,
						height: h,
						bpp: dd.bpp,
						pitch,
						pixelAddr: bbPixelAddr,
						isPrimary: false,
						backBuffer: null,
						colorKey: 0,
					};
					this.ddsObjects.set(bbObjAddr, backBuffer);
				}

				const surf: DirectDrawSurfaceObject = {
					objAddr,
					refCount: 1,
					dd,
					width: w,
					height: h,
					bpp: dd.bpp,
					pitch,
					pixelAddr,
					isPrimary,
					backBuffer,
					colorKey: 0,
				};
				this.ddsObjects.set(objAddr, surf);
				this.mem.writeU32(ppSurf, objAddr);
				this.returnStdcall(cpu, DD_OK, 4);
				return;
			}

			// IDirectDrawSurface methods
			case 'IDirectDrawSurface::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const s = this.ddsObjects.get(self);
				if (s && ppv !== 0) {
					s.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, DD_OK, 3);
				} else {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				}
				return;
			}

			case 'IDirectDrawSurface::AddRef': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, s ? ++s.refCount : 1, 1);
				return;
			}

			case 'IDirectDrawSurface::Release': {
				const self = this.readArg(cpu, 0);
				const s = this.ddsObjects.get(self);
				if (!s) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				s.refCount = Math.max(0, s.refCount - 1);
				if (s.refCount === 0) {
					this.ddsObjects.delete(self);
					this.mem.heapFree(s.pixelAddr);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, s.refCount, 1);
				return;
			}

			case 'IDirectDrawSurface::Lock': {
				// (this, lpDestRect, lpDDSurfaceDesc, dwFlags, hEvent)
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const lpDesc = this.readArg(cpu, 2);
				if (!s || lpDesc === 0) {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 5);
					return;
				}
				this.mem.writeU32(lpDesc + 8, s.height);
				this.mem.writeU32(lpDesc + 12, s.width);
				this.mem.writeU32(lpDesc + 16, s.pitch);
				this.mem.writeU32(lpDesc + 36, s.pixelAddr); // lpSurface
				this.returnStdcall(cpu, DD_OK, 5);
				return;
			}

			case 'IDirectDrawSurface::Unlock': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				if (s && s.isPrimary) {
					this.presentDirectDrawSurface(s);
				}
				this.returnStdcall(cpu, DD_OK, 2);
				return;
			}

			case 'IDirectDrawSurface::Flip': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				if (s && s.backBuffer) {
					const tmp = s.pixelAddr;
					s.pixelAddr = s.backBuffer.pixelAddr;
					s.backBuffer.pixelAddr = tmp;
					this.presentDirectDrawSurface(s);
				} else if (s) {
					this.presentDirectDrawSurface(s);
				}
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDrawSurface::GetAttachedSurface': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const ppOut = this.readArg(cpu, 2);
				if (s && s.backBuffer && ppOut !== 0) {
					this.mem.writeU32(ppOut, s.backBuffer.objAddr);
					this.returnStdcall(cpu, DD_OK, 3);
				} else {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				}
				return;
			}

			case 'IDirectDrawSurface::Blt': {
				// (this, lpDestRect, lpDDSrcSurface, lpSrcRect, dwFlags, lpDDBltFx)
				const dst = this.ddsObjects.get(this.readArg(cpu, 0));
				const lpDstRect = this.readArg(cpu, 1);
				const src = this.ddsObjects.get(this.readArg(cpu, 2));
				const lpSrcRect = this.readArg(cpu, 3);
				const dwFlags = this.readArg(cpu, 4);
				const lpBltFx = this.readArg(cpu, 5);
				if (dst) {
					const dx0 = lpDstRect !== 0 ? Math.max(0, this.mem.readI32(lpDstRect + 0)) : 0;
					const dy0 = lpDstRect !== 0 ? Math.max(0, this.mem.readI32(lpDstRect + 4)) : 0;
					const dx1 = lpDstRect !== 0 ? Math.min(dst.width, this.mem.readI32(lpDstRect + 8)) : dst.width;
					const dy1 = lpDstRect !== 0 ? Math.min(dst.height, this.mem.readI32(lpDstRect + 12)) : dst.height;
					const bytesPerPx = Math.max(1, dst.bpp >>> 3);
					if ((dwFlags & 0x0000_0400) !== 0 && lpBltFx !== 0) { // DDBLT_COLORFILL
						const fillColor = this.mem.readU32(lpBltFx + 80); // dwFillColor
						for (let y = dy0; y < dy1; y++) {
							for (let x = dx0; x < dx1; x++) {
								const off = dst.pixelAddr + y * dst.pitch + x * bytesPerPx;
								if (bytesPerPx === 4) this.mem.writeU32(off, fillColor);
								else if (bytesPerPx === 2) this.mem.writeU16(off, fillColor & 0xffff);
								else this.mem.writeU8(off, fillColor & 0xff);
							}
						}
					} else if (src) {
						const sx0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 0)) : 0;
						const sy0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 4)) : 0;
						const copyW = Math.min(dx1 - dx0, src.width - sx0);
						const copyH = Math.min(dy1 - dy0, src.height - sy0);
						for (let row = 0; row < copyH; row++) {
							const srcBytes = this.mem.readBytes(src.pixelAddr + (sy0 + row) * src.pitch + sx0 * bytesPerPx, copyW * bytesPerPx);
							this.mem.writeBytes(dst.pixelAddr + (dy0 + row) * dst.pitch + dx0 * bytesPerPx, srcBytes);
						}
					}
					if (dst.isPrimary) this.presentDirectDrawSurface(dst);
				}
				this.returnStdcall(cpu, DD_OK, 6);
				return;
			}

			case 'IDirectDrawSurface::BltFast': {
				// (this, dwX, dwY, lpDDSrcSurface, lpSrcRect, dwTrans)
				const dst = this.ddsObjects.get(this.readArg(cpu, 0));
				const dx0 = this.readArg(cpu, 1) | 0;
				const dy0 = this.readArg(cpu, 2) | 0;
				const src = this.ddsObjects.get(this.readArg(cpu, 3));
				const lpSrcRect = this.readArg(cpu, 4);
				if (dst && src) {
					const sx0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 0)) : 0;
					const sy0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 4)) : 0;
					const sx1 = lpSrcRect !== 0 ? Math.min(src.width, this.mem.readI32(lpSrcRect + 8)) : src.width;
					const sy1 = lpSrcRect !== 0 ? Math.min(src.height, this.mem.readI32(lpSrcRect + 12)) : src.height;
					const copyW = Math.min(sx1 - sx0, dst.width - dx0);
					const copyH = Math.min(sy1 - sy0, dst.height - dy0);
					const bytesPerPx = Math.max(1, dst.bpp >>> 3);
					if (copyW > 0 && copyH > 0) {
						for (let row = 0; row < copyH; row++) {
							const srcBytes = this.mem.readBytes(src.pixelAddr + (sy0 + row) * src.pitch + sx0 * bytesPerPx, copyW * bytesPerPx);
							this.mem.writeBytes(dst.pixelAddr + (dy0 + row) * dst.pitch + dx0 * bytesPerPx, srcBytes);
						}
					}
					if (dst.isPrimary) this.presentDirectDrawSurface(dst);
				}
				this.returnStdcall(cpu, DD_OK, 6);
				return;
			}

			case 'IDirectDrawSurface::IsLost':
			case 'IDirectDrawSurface::Restore': {
				this.returnStdcall(cpu, DD_OK, 1);
				return;
			}

			case 'IDirectDrawSurface::SetColorKey': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const lpCK = this.readArg(cpu, 2);
				if (s && lpCK !== 0) s.colorKey = this.mem.readU32(lpCK);
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDrawSurface::GetDC': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const phdc = this.readArg(cpu, 1);
				if (s && phdc !== 0) {
					const win = s.dd.hwnd !== 0 ? this.windows.get(s.dd.hwnd) : this.windows.values().next().value;
					const hdc = win ? this.gdi.createWindowDc(win.hwnd, win.surface) : this.gdi.createCompatibleDc(0);
					this.mem.writeU32(phdc, hdc);
				}
				this.returnStdcall(cpu, DD_OK, 2);
				return;
			}

			case 'IDirectDrawSurface::ReleaseDC': {
				this.gdi.deleteDc(this.readArg(cpu, 1));
				this.returnStdcall(cpu, DD_OK, 2);
				return;
			}

			default: {
				// Graceful COM fallback for rarely used DD/DDS query methods
				if (fn.startsWith('IDirectDraw::') || fn.startsWith('IDirectDrawSurface::')) {
					this.returnStdcall(cpu, DD_OK, 2);
					return;
				}
				throw new Error(`Unimplemented ddraw.dll!${fn}`);
			}
		}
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
			case 'IRichEditOle_ConvertObject':
			case 'IRichEditOle_GetClipboardData':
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
		// Return 0 (no external switch device attached) with exact stdcall arg counts.
		switch (fn) {
			case 'Ordinal#8':
			case 'Ordinal#9':
				this.returnStdcall(cpu, 0, 1);
				return;
			case 'Ordinal#1':
			case 'Ordinal#10':
			case 'Ordinal#13':
				this.returnStdcall(cpu, 0, 2);
				return;
			case 'Ordinal#11':
			case 'Ordinal#12':
			case 'Ordinal#14':
				this.returnStdcall(cpu, 0, 3);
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
				throw new Error(`Unimplemented gdiplus.dll!${fn}`);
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
				throw new Error(`Unimplemented cards.dll!${fn}`);
		}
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
	private async dispatchNtdll(cpu: X86Cpu, fn: string): Promise<void> {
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
				const maskLo = this.readArg(cpu, 0);
				const maskHi = this.readArg(cpu, 1);
				const cond = this.readArg(cpu, 3) & 0xff;
				cpu.regs[2] = maskHi >>> 0; // EDX
				this.returnStdcall(cpu, (maskLo | cond) >>> 0, 4);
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
				cpu.regs[2] = Number((prod >> 32n) & 0xffff_ffffn) >>> 0; // EDX
				this.returnStdcall(cpu, Number(prod & 0xffff_ffffn) >>> 0, 4);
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
				cpu.regs[2] = Number((quot >> 32n) & 0xffff_ffffn) >>> 0; // EDX
				this.returnStdcall(cpu, Number(quot & 0xffff_ffffn) >>> 0, 4);
				return;
			}

			case '_chkstk': {
				// MSVC x86 __chkstk: size in EAX, pops return address and subtracts EAX from ESP
				const retAddr = this.mem.readU32(cpu.esp);
				const size = cpu.regs[0] >>> 0;
				cpu.esp = (cpu.esp + 4 - size) >>> 0;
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
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'NtClose': {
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

			case 'NtQuerySystemInformation': {
				const infoClass = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				const bufLen = this.readArg(cpu, 2);
				const lpRetLen = this.readArg(cpu, 3);
				if (lpBuf !== 0 && bufLen > 0) {
					this.mem.zero(lpBuf, bufLen);
				}
				if (infoClass === 0 && lpBuf !== 0 && bufLen >= 44) {
					// SystemBasicInformation
					this.mem.writeU32(lpBuf + 8, 4096); // PageSize
					this.mem.writeU32(lpBuf + 12, 65536); // NumberOfPhysicalPages (256 MiB)
					this.mem.writeU32(lpBuf + 16, 1); // LowestPhysicalPageNumber
					this.mem.writeU32(lpBuf + 20, 65536); // HighestPhysicalPageNumber
					this.mem.writeU32(lpBuf + 24, 65536); // AllocationGranularity
					this.mem.writeU32(lpBuf + 28, 0x0001_0000); // MinimumUserModeAddress
					this.mem.writeU32(lpBuf + 32, 0x7ffe_ffff); // MaximumUserModeAddress
					this.mem.writeU32(lpBuf + 36, 1); // ActiveProcessorsAffinityMask
					this.mem.writeU8(lpBuf + 40, 1); // NumberOfProcessors
					if (lpRetLen !== 0) this.mem.writeU32(lpRetLen, 44);
				} else if (infoClass === 2 && lpBuf !== 0 && bufLen >= 64) {
					// SystemPerformanceInformation (Win2k x86 offsets)
					this.mem.writeU32(lpBuf + 0, 10_000_000); // IdleProcessTime.LowPart
					this.mem.writeU32(lpBuf + 44, 32768); // AvailablePages
					this.mem.writeU32(lpBuf + 48, 16384); // CommittedPages
					this.mem.writeU32(lpBuf + 52, 65536); // CommitLimit
					this.mem.writeU32(lpBuf + 56, 18000); // PeakCommitment
					if (lpRetLen !== 0) this.mem.writeU32(lpRetLen, Math.min(bufLen, 312));
				} else if (infoClass === 3 && lpBuf !== 0 && bufLen >= 24) {
					// SystemTimeOfDayInformation
					const elapsedTicks = BigInt(Math.max(1, Date.now() - this.startTimeMs)) * 10_000n;
					const bootTicks = 126_000_000_000_000_000n;
					const curTicks = bootTicks + elapsedTicks;
					this.mem.writeU32(lpBuf + 0, Number(bootTicks & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 4, Number((bootTicks >> 32n) & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 8, Number(curTicks & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 12, Number((curTicks >> 32n) & 0xffff_ffffn) >>> 0);
					if (lpRetLen !== 0) this.mem.writeU32(lpRetLen, Math.min(bufLen, 48));
				} else if (infoClass === 8 && lpBuf !== 0 && bufLen >= 48) {
					// SystemProcessorPerformanceInformation (48 bytes per CPU)
					const ticks = BigInt(Math.max(1, Date.now() - this.startTimeMs + 1000)) * 10_000n;
					const idle = (ticks * 8n) / 10n;
					const kernel = (ticks * 9n) / 10n; // KernelTime includes IdleTime on NT
					const user = ticks / 10n;
					this.mem.writeU32(lpBuf + 0, Number(idle & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 4, Number((idle >> 32n) & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 8, Number(kernel & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 12, Number((kernel >> 32n) & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 16, Number(user & 0xffff_ffffn) >>> 0);
					this.mem.writeU32(lpBuf + 20, Number((user >> 32n) & 0xffff_ffffn) >>> 0);
					if (lpRetLen !== 0) this.mem.writeU32(lpRetLen, 48);
				} else if (infoClass === 5) {
					// SystemProcessInformation
					const entrySize = 184 + 64 + 32; // proc + 1 thread + image name
					if (bufLen < entrySize) {
						if (lpRetLen !== 0) this.mem.writeU32(lpRetLen, entrySize);
						this.returnStdcall(cpu, 0xc000_0004, 4); // STATUS_INFO_LENGTH_MISMATCH
						return;
					}
					if (lpBuf !== 0) {
						const nameAddr = (lpBuf + 184 + 64) >>> 0;
						const procName = 'taskmgr.exe';
						this.writeStr(nameAddr, procName, true, procName.length + 1);
						this.mem.writeU32(lpBuf + 0, 0); // NextEntryOffset = 0 (single entry)
						this.mem.writeU32(lpBuf + 4, 1); // NumberOfThreads
						this.mem.writeU16(lpBuf + 56, procName.length * 2); // ImageName.Length
						this.mem.writeU16(lpBuf + 58, (procName.length + 1) * 2); // ImageName.MaximumLength
						this.mem.writeU32(lpBuf + 60, nameAddr); // ImageName.Buffer
						this.mem.writeU32(lpBuf + 64, 8); // BasePriority
						this.mem.writeU32(lpBuf + 68, this.pid); // UniqueProcessId
						this.mem.writeU32(lpBuf + 76, 32); // HandleCount
						this.mem.writeU32(lpBuf + 100, 4 * 1024 * 1024); // WorkingSetSize
					}
					if (lpRetLen !== 0) this.mem.writeU32(lpRetLen, entrySize);
				} else {
					if (lpRetLen !== 0) this.mem.writeU32(lpRetLen, bufLen);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'memmove':
			case 'memcpy':
			case 'memset':
			case 'memcmp':
			case 'strlen':
			case 'strcpy':
			case 'strncpy':
			case 'strcat':
			case 'strcmp':
			case 'strncmp':
			case '_stricmp':
			case 'strchr':
			case 'strrchr':
			case 'wcslen':
			case 'wcscpy':
			case 'wcsncpy':
			case 'wcscat':
			case 'wcscmp':
			case 'wcsncmp':
			case 'wcschr':
			case 'wcsrchr':
			case 'sprintf':
			case 'swprintf':
			case '_snprintf':
			case '_snwprintf':
			case 'atoi':
			case '_wtoi': {
				this.dispatchMsvcrt(cpu, fn);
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

			default: {
				if (
					await this.libernt.dispatch(
						'ntdll.dll',
						fn,
						cpu,
						this.mem,
						this.kernel,
						(c, i) => this.readArg(c, i),
						(c, r, n) => this.returnStdcall(c, r, n),
						(c, r) => this.returnCdecl(c, r),
					)
				) {
					return;
				}
				throw new Error(`Unimplemented ntdll.dll!${fn}`);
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
				// Preserve caller's rgbResult at +12 (defaulting to black 0x000000) and return TRUE.
				const existing = this.mem.readU32(lpcc + 12) & 0x00ff_ffff;
				this.mem.writeU32(lpcc + 12, existing);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'ChooseFontA':
			case 'ChooseFontW':
			case 'FindTextA':
			case 'FindTextW':
			case 'ReplaceTextA':
			case 'ReplaceTextW':
			case 'PageSetupDlgA':
			case 'PageSetupDlgW':
			case 'PrintDlgA':
			case 'PrintDlgW': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'PrintDlgExA':
			case 'PrintDlgExW': {
				this.returnStdcall(cpu, 0x8000_4005, 1); // E_FAIL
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
				throw new Error(`Unimplemented comdlg32.dll!${fn}`);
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
				throw new Error(`Unimplemented winspool.drv!${fn}`);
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
				throw new Error(`Unimplemented vdmdbg.dll!${fn}`);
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

			default:
				throw new Error(`Unimplemented winsta.dll!${fn}`);
		}
	}
}
