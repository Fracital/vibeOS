// Pixel-perfect HTML/CSS Win32 window, menu, control, and 1:1 GDI canvas renderer.
// Renders Win32WindowTreeSnapshot + 1:1 RGBA GDI framebuffer blits into a host
// container HTMLElement. Works either in-process beside X86HleKernel OR inside
// a separate-origin iframe / Web Worker receiving X86HleWorkerMessage via postMessage.

import {
	isCleanWin32Title,
	isHelperWin32Window,
	isSecondaryTopLevelWin32Window,
	selectPrimaryWin32Window,
	type Win32CompatProfile,
	type Win32ContextMenuSnapshot,
	type Win32FontSnapshot,
	type Win32MenuItemSnapshot,
	type Win32MenuSnapshot,
	type Win32MessageBoxEvent,
	type Win32WindowSnapshot,
	type Win32WindowTreeSnapshot,
} from './win32Hle';
import {
	MK_CONTROL,
	MK_LBUTTON,
	MK_MBUTTON,
	MK_RBUTTON,
	MK_SHIFT,
	type X86HleHostMessage,
	type X86HleKernel,
	type X86HleMouseKind,
	type X86HleWorkerMessage,
} from './runner';

if (typeof document !== 'undefined' && typeof (import.meta as { env?: unknown }).env !== 'undefined') {
	void import('./hwndDomBridge.css');
}

// Win32 window styles
const WS_CAPTION = 0x00c0_0000;
const WS_BORDER = 0x0080_0000;
const WS_HSCROLL = 0x0010_0000;
const WS_SYSMENU = 0x0008_0000;
const WS_MINIMIZEBOX = 0x0002_0000;
const WS_GROUP = 0x0002_0000;
const WS_MAXIMIZEBOX = 0x0001_0000;
const WS_CHILD = 0x4000_0000;
const WS_POPUP = 0x8000_0000;
const WS_EX_CLIENTEDGE = 0x0000_0200;
const WS_EX_LAYERED = 0x0008_0000;

// control classes the HRT draws as HTML stand-ins. A window of one of these classes that is
// not an HRT standard control was registered by guest code (a real comctl32.dll loaded into
// the process, as the ReactOS shell does): its own wndproc paints it, so its framebuffer is
// shown as is instead of an invented HTML list, button or toolbar
const HTML_STAND_IN_CONTROL_CLASSES = new Set([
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
]);

// a top-level window that becomes the active window when it is shown: not a tool window,
// a WS_EX_NOACTIVATE window or a captionless popup (combo box lists, tooltips, menus)
function isBorderlessPopup(snap: Win32WindowSnapshot): boolean {
	if ((snap.style & WS_CAPTION) === WS_CAPTION) return false;
	if ((snap.style & WS_POPUP) !== 0) return true;
	// Windows CE 1.0 popup menus (class "MNU") omit WS_POPUP and use WS_EX_TOOLWINDOW | WS_BORDER.
	return snap.className.toLowerCase() === 'mnu';
}

function isActivatingWindow(snap: Win32WindowSnapshot): boolean {
	if ((snap.exStyle & 0x0800_0080) !== 0) return false; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
	return (snap.style & WS_POPUP) === 0 || (snap.style & WS_CAPTION) === WS_CAPTION;
}

function isGuestDrawnControl(snap: Win32WindowSnapshot): boolean {
	return !snap.isStandardControl && HTML_STAND_IN_CONTROL_CLASSES.has(snap.className.toLowerCase());
}

const SHELL_CHROMELESS_CLASSES = new Set([
	'shell_traywnd',
	'shell_secondarytraywnd',
	'progman',
	'workerw',
	'dv2controlhost',
	'basebar',
	'start',
	'button',
	'traynotifywnd',
	'rebarwindow32',
	'mstaskswclass',
	'mstasklistwclass',
	'tooltips_class32',
	'syspager',
	'clockflyoutwindow',
	'notifyiconoverflowwindow',
	'tasklistthumbnailwnd',
	'windows.ui.core.corewindow',
	'immsplashwindow',
	'launchertipwnd',
	'immersivebackgroundwindow',
	'desktopuserpicture',
]);

function isChromelessShellWindow(snap: Win32WindowSnapshot): boolean {
	const cls = snap.className.toLowerCase();
	if (SHELL_CHROMELESS_CLASSES.has(cls)) {
		return true;
	}
	const hasCaption = (snap.style & WS_CAPTION) === WS_CAPTION;
	const isPopupOrChild = (snap.style & (WS_POPUP | WS_CHILD)) !== 0;
	return isPopupOrChild && !hasCaption;
}

// Distinct, collision-free Start Menu and desktop shell command IDs (0xf120..0xf13f).
export const SHELL_START_CMD = {
	NOTEPAD: 0xf120,
	PAINT: 0xf121,
	CALC: 0xf122,
	CMD: 0xf123,
	TASKMGR: 0xf124,
	EXPLORER: 0xf125,
	THIS_PC: 0xf126,
	DOCUMENTS: 0xf127,
	PICTURES: 0xf128,
	MUSIC: 0xf129,
	GAMES: 0xf12a,
	CONTROL_PANEL: 0xf12b,
	DEVICES_PRINTERS: 0xf12c,
	SETTINGS: 0xf12d,
	RUN: 0xf12e,
	WORDPAD: 0xf12f,
	REGEDIT: 0xf130,
	WINVER: 0xf131,
	POWERSHELL: 0xf132,
	SNIPPING_TOOL: 0xf133,
	USER_FOLDER: 0xf134,
	NETWORK: 0xf135,
	RECYCLE_BIN: 0xf136,
	LOG_OFF: 0xf13d,
	RESTART: 0xf13e,
	SHUTDOWN: 0xf13f,
} as const;

export type ShellStartAction =
	| { kind: 'exec'; file: string; parameters: string }
	| { kind: 'run-dialog' }
	| { kind: 'shutdown'; flags: number };

export function resolveShellStartCommand(
	cmdId: number,
	osProfile?: Win32CompatProfile,
): ShellStartAction | null {
	const isLegacyDocs =
		osProfile === 'win95' ||
		osProfile === 'win98' ||
		osProfile === 'winme' ||
		osProfile === 'winnt4' ||
		osProfile === 'win2k' ||
		osProfile === 'winxp';
	switch (cmdId) {
		case SHELL_START_CMD.NOTEPAD:
			return { kind: 'exec', file: 'notepad.exe', parameters: '' };
		case SHELL_START_CMD.PAINT:
			return { kind: 'exec', file: 'mspaint.exe', parameters: '' };
		case SHELL_START_CMD.CALC:
			return { kind: 'exec', file: 'calc.exe', parameters: '' };
		case SHELL_START_CMD.CMD:
			return { kind: 'exec', file: 'cmd.exe', parameters: '' };
		case SHELL_START_CMD.TASKMGR:
			return { kind: 'exec', file: 'taskmgr.exe', parameters: '' };
		case SHELL_START_CMD.EXPLORER:
			return { kind: 'exec', file: 'explorer.exe', parameters: '' };
		case SHELL_START_CMD.THIS_PC:
			return { kind: 'exec', file: 'explorer.exe', parameters: 'C:\\' };
		case SHELL_START_CMD.DOCUMENTS:
			return {
				kind: 'exec',
				file: 'explorer.exe',
				parameters: isLegacyDocs ? 'C:\\Documents and Settings\\User\\My Documents' : 'C:\\Users\\User\\Documents',
			};
		case SHELL_START_CMD.PICTURES:
			return { kind: 'exec', file: 'explorer.exe', parameters: 'C:\\Users\\User\\Pictures' };
		case SHELL_START_CMD.MUSIC:
			return { kind: 'exec', file: 'explorer.exe', parameters: 'C:\\Users\\User\\Music' };
		case SHELL_START_CMD.GAMES:
			return { kind: 'exec', file: 'explorer.exe', parameters: 'C:\\Program Files\\Microsoft Games' };
		case SHELL_START_CMD.CONTROL_PANEL:
			return { kind: 'exec', file: 'control.exe', parameters: '' };
		case SHELL_START_CMD.DEVICES_PRINTERS:
			return { kind: 'exec', file: 'control.exe', parameters: 'printers' };
		case SHELL_START_CMD.SETTINGS:
			return { kind: 'exec', file: 'ms-settings:', parameters: '' };
		case SHELL_START_CMD.RUN:
			return { kind: 'run-dialog' };
		case SHELL_START_CMD.WORDPAD:
			return { kind: 'exec', file: 'wordpad.exe', parameters: '' };
		case SHELL_START_CMD.REGEDIT:
			return { kind: 'exec', file: 'regedit.exe', parameters: '' };
		case SHELL_START_CMD.WINVER:
			return { kind: 'exec', file: 'winver.exe', parameters: '' };
		case SHELL_START_CMD.POWERSHELL:
			return { kind: 'exec', file: 'powershell.exe', parameters: '' };
		case SHELL_START_CMD.SNIPPING_TOOL:
			return { kind: 'exec', file: 'snippingtool.exe', parameters: '' };
		case SHELL_START_CMD.USER_FOLDER:
			return { kind: 'exec', file: 'explorer.exe', parameters: 'C:\\Users\\User' };
		case SHELL_START_CMD.NETWORK:
			return { kind: 'exec', file: 'explorer.exe', parameters: '::{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}' };
		case SHELL_START_CMD.RECYCLE_BIN:
			return { kind: 'exec', file: 'explorer.exe', parameters: '::{645FF040-5081-101B-9F08-00AA002F954E}' };
		case SHELL_START_CMD.LOG_OFF:
			return { kind: 'shutdown', flags: 0 };
		case SHELL_START_CMD.RESTART:
			return { kind: 'shutdown', flags: 2 };
		case SHELL_START_CMD.SHUTDOWN:
			return { kind: 'shutdown', flags: 1 };
		default:
			return null;
	}
}

// Win32 button styles (low 4 bits = BS_TYPEMASK)
const BS_TYPEMASK = 0x000f;
const BS_DEFPUSHBUTTON = 0x0001;
const BS_CHECKBOX = 0x0002;
const BS_AUTOCHECKBOX = 0x0003;
const BS_RADIOBUTTON = 0x0004;
const BS_3STATE = 0x0005;
const BS_AUTO3STATE = 0x0006;
const BS_GROUPBOX = 0x0007;
const BS_AUTORADIOBUTTON = 0x0009;
const BS_OWNERDRAW = 0x000b;

// Win32 edit styles
const ES_CENTER = 0x0001;
const ES_RIGHT = 0x0002;
const ES_MULTILINE = 0x0004;
const ES_PASSWORD = 0x0020;
const ES_AUTOHSCROLL = 0x0080;
const ES_READONLY = 0x0800;

// Win32 static styles
const SS_TYPEMASK = 0x001f;
const SS_CENTER = 0x0001;
const SS_RIGHT = 0x0002;
const SS_ICON = 0x0003;
const SS_SIMPLE = 0x000b;
const SS_LEFTNOWORDWRAP = 0x000c;
const SS_BITMAP = 0x000e;
const SS_ETCHEDHORZ = 0x0010;
const SS_ETCHEDVERT = 0x0011;
const SS_ETCHEDFRAME = 0x0012;
const SS_CENTERIMAGE = 0x0200;
const SS_SUNKEN = 0x1000;

// Win32 menu flags
const MF_GRAYED = 0x0001;
const MF_DISABLED = 0x0002;
const MF_CHECKED = 0x0008;
const MF_POPUP = 0x0010;
const MF_SEPARATOR = 0x0800;

// Win32 WM_COMMAND notification codes
const BN_CLICKED = 0;
const EN_CHANGE = 0x0300;
const LBN_SELCHANGE = 1;
const LBN_DBLCLK = 2;
const CBN_SELCHANGE = 1;

// Win32 MessageBox button types
const MB_TYPEMASK = 0x000f;
const MB_OKCANCEL = 0x0001;
const MB_ABORTRETRYIGNORE = 0x0002;
const MB_YESNOCANCEL = 0x0003;
const MB_YESNO = 0x0004;
const MB_RETRYCANCEL = 0x0005;

const STYLE_ELEMENT_ID = 'vibeos-win32-html-renderer-styles';

export type Win32HtmlTheme = 'win2k' | 'wine';
export type Win32WindowsTheme = 'luna-blue' | 'classic' | 'aero' | 'fluent10' | 'mica11';

export interface Win32MenuItemExtended extends Win32MenuItemSnapshot {
	subItems?: Win32MenuItemExtended[];
	children?: Win32MenuItemExtended[];
}

export interface Win32SecondaryWindowHost {
	container: HTMLElement;
	setTitle(title: string): void;
	setClientSize(width: number, height: number, menuBarHeight: number, initial: boolean): void;
	focus(): void;
	close(): void;
}

export interface Win32HtmlRendererOptions {
	theme?: Win32HtmlTheme;
	winTheme?: Win32WindowsTheme;
	osProfile?: Win32CompatProfile;
	embedded?: boolean;
	desktopShell?: boolean;
	preferGdiListView?: boolean;
	onHostMessage?: (msg: X86HleHostMessage) => void;
	onTitleChange?: (title: string) => void;
	createSecondaryWindowHost?: (
		snap: Win32WindowSnapshot,
		onUserClose: () => void,
	) => Win32SecondaryWindowHost | null;
	autoInjectStyles?: boolean;
	enableAudio?: boolean;
}

export interface PostMessageTargetLike {
	postMessage(message: X86HleHostMessage, targetOrigin?: string): void;
}

export interface PostMessageSourceLike {
	addEventListener(type: 'message', listener: (ev: MessageEvent<X86HleWorkerMessage>) => void): void;
	removeEventListener(type: 'message', listener: (ev: MessageEvent<X86HleWorkerMessage>) => void): void;
}

interface CachedFramebuffer {
	width: number;
	height: number;
	rgba: Uint8ClampedArray;
	revision: number;
	fromPresent?: boolean;
}

interface ChildCanvasRecord {
	canvas: HTMLCanvasElement;
	targetWidth?: number;
	targetHeight?: number;
	ctx: CanvasRenderingContext2D | null;
	imageData: ImageData | null;
	lastBlittedRevision: number;
}

interface ControlRenderCache {
	lastPass: number;
	initialized: boolean;
	inShellTaskbar: boolean;
	left: number;
	top: number;
	width: number;
	effectiveHeight: number;
	effectiveVisible: boolean;
	controlId: number;
	className: string;
	style: number;
	exStyle: number;
	enabled: boolean;
	text: string;
	radioGroupIdx: number;
	checkedState: number | undefined;
	editTextVersion: number | undefined;
	selStart: number | undefined;
	selEnd: number | undefined;
	bgColor: string | undefined;
	textColor: string | undefined;
	font: Win32FontSnapshot | undefined;
	iconUrl: string | undefined;
	selectedIndex: number | undefined;
	fbRevision: number;
	listItems: Win32WindowSnapshot['listItems'];
	tabs: Win32WindowSnapshot['tabs'];
	listView: Win32WindowSnapshot['listView'];
	treeView: Win32WindowSnapshot['treeView'];
	statusParts: Win32WindowSnapshot['statusParts'];
	trackbar: Win32WindowSnapshot['trackbar'];
	toolbarButtons: Win32WindowSnapshot['toolbarButtons'];
	toolbarBitmapWidth: number | undefined;
	toolbarBitmapHeight: number | undefined;
	toolbarButtonWidth: number | undefined;
	toolbarButtonHeight: number | undefined;
	scrollInfo: Win32WindowSnapshot['scrollInfo'];
	progress: Win32WindowSnapshot['progress'];
	headerItems: Win32WindowSnapshot['headerItems'];
	// True when the child HWND covered the parent client area, so the flush class was applied.
	snapFlush: boolean;
	// CSS clip-path inset() applied when a child overflows its parent bounds.
	clipPath: string;
}

interface WindowDomRecord extends ChildCanvasRecord {
	hwnd: number;
	// set the first time the window is shown; a window activates then, not when created hidden
	everShown?: boolean;
	isPrimaryEmbedded: boolean;
	isBorderlessPopup: boolean;
	isLayered?: boolean;
	isShellTaskbar: boolean;
	externalHost: Win32SecondaryWindowHost | null;
	lastExternalTitle: string;
	lastExternalSizeKey: string;
	root: HTMLDivElement;
	titleBar: HTMLDivElement | null;
	titleText: HTMLSpanElement | null;
	menuBar: HTMLDivElement | null;
	clientArea: HTMLDivElement;
	controlsLayer: HTMLDivElement;
	controls: Map<number, HTMLElement>;
	controlCaches: Map<number, ControlRenderCache>;
	controlSyncPass: number;
	dragOffsetX: number;
	dragOffsetY: number;
	userMoved: boolean;
	menuSignature: string;
	lastMenuRef: Win32MenuSnapshot | null;
	lastWinKey: string;
	lastPureCanvas: boolean;
	lastSyncPass: number;
	// Full-surface child HWNDs detected as 1-2px inset wrappers (e.g. Qt QQuickView).
	// Remembered across resizes so the child stays flush even before the guest repaints.
	flushedFullChildHwnds?: Set<number>;
	// SC_KEYMENU requests already acted on (Win32WindowSnapshot.keyMenu.seq)
	keyMenuSeq: number;
}

function fontSnapshotEquals(a: Win32FontSnapshot | undefined, b: Win32FontSnapshot | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.faceName === b.faceName &&
		a.heightPx === b.heightPx &&
		a.weight === b.weight &&
		a.italic === b.italic &&
		a.underline === b.underline &&
		a.strikeOut === b.strikeOut
	);
}

function stringArrayEquals(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function tabsSnapshotEquals(a: Win32WindowSnapshot['tabs'], b: Win32WindowSnapshot['tabs']): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.selectedIndex === b.selectedIndex && stringArrayEquals(a.items, b.items);
}

function listViewSnapshotEquals(a: Win32WindowSnapshot['listView'], b: Win32WindowSnapshot['listView']): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.selectedIndex !== b.selectedIndex || a.columns.length !== b.columns.length || a.rows.length !== b.rows.length) {
		return false;
	}
	for (let i = 0; i < a.columns.length; i++) {
		if (a.columns[i].text !== b.columns[i].text || a.columns[i].width !== b.columns[i].width) return false;
	}
	for (let r = 0; r < a.rows.length; r++) {
		if (!stringArrayEquals(a.rows[r], b.rows[r])) return false;
	}
	return true;
}

function treeViewSnapshotEquals(a: Win32WindowSnapshot['treeView'], b: Win32WindowSnapshot['treeView']): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.selectedHItem !== b.selectedHItem || a.nodes.length !== b.nodes.length) return false;
	for (let i = 0; i < a.nodes.length; i++) {
		const na = a.nodes[i];
		const nb = b.nodes[i];
		if (
			na.hItem !== nb.hItem ||
			na.parentHItem !== nb.parentHItem ||
			na.text !== nb.text ||
			na.expanded !== nb.expanded ||
			na.hasChildren !== nb.hasChildren
		) {
			return false;
		}
	}
	return true;
}

function trackbarSnapshotEquals(a: Win32WindowSnapshot['trackbar'], b: Win32WindowSnapshot['trackbar']): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.min === b.min && a.max === b.max && a.pos === b.pos;
}

function toolbarButtonsSnapshotEquals(
	a: Win32WindowSnapshot['toolbarButtons'],
	b: Win32WindowSnapshot['toolbarButtons'],
): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const ba = a[i];
		const bb = b[i];
		if (
			ba.id !== bb.id ||
			ba.state !== bb.state ||
			ba.style !== bb.style ||
			ba.text !== bb.text ||
			ba.iconUrl !== bb.iconUrl
		) {
			return false;
		}
	}
	return true;
}

function scrollInfoSnapshotEquals(
	a: Win32WindowSnapshot['scrollInfo'],
	b: Win32WindowSnapshot['scrollInfo'],
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	const ca = a.ctl;
	const cb = b.ctl;
	if (ca === cb) return true;
	if (!ca || !cb) return false;
	return (
		ca.min === cb.min &&
		ca.max === cb.max &&
		ca.page === cb.page &&
		ca.pos === cb.pos &&
		ca.enabled === cb.enabled &&
		ca.visible === cb.visible
	);
}

function progressSnapshotEquals(a: Win32WindowSnapshot['progress'], b: Win32WindowSnapshot['progress']): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.min === b.min && a.max === b.max && a.pos === b.pos;
}

function headerItemsSnapshotEquals(
	a: Win32WindowSnapshot['headerItems'],
	b: Win32WindowSnapshot['headerItems'],
): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i].text !== b[i].text || a[i].width !== b[i].width) return false;
	}
	return true;
}

// Every snapshot pass revisits every control. Writing an unchanged inline style, data
// attribute or reflected property still queues mutation records and style invalidation,
// which on a 60 Hz snapshot stream kept layout busy with no visible change. These setters
// write only on change. Px, percent and keyword values read back as written, so they
// compare against el.style; colors and font stacks read back normalized (rgb(), requoted
// families), so those compare against the value last written here.
const writtenStyleValues = new WeakMap<HTMLElement, Map<string, string>>();

function setStyleIfChanged(el: HTMLElement, prop: string, value: string): void {
	if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
}

function setNormalizedStyleIfChanged(el: HTMLElement, prop: string, value: string): void {
	let written = writtenStyleValues.get(el);
	if (!written) {
		written = new Map();
		writtenStyleValues.set(el, written);
	}
	if (written.get(prop) === value) return;
	written.set(prop, value);
	el.style.setProperty(prop, value);
}

function setDataIfChanged(el: HTMLElement, key: string, value: string): void {
	if (el.dataset[key] !== value) el.dataset[key] = value;
}

function setPropIfChanged<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
	if (target[key] !== value) target[key] = value;
}

// percentages rounded so they read back from el.style exactly as written
function pct(value: number): string {
	return `${Math.round(value * 1000) / 1000}%`;
}

function pixelsEqual(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
	if (a.byteLength !== b.byteLength) return false;
	if ((a.byteOffset & 3) === 0 && (b.byteOffset & 3) === 0 && (a.byteLength & 3) === 0) {
		const ua = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >>> 2);
		const ub = new Uint32Array(b.buffer, b.byteOffset, b.byteLength >>> 2);
		for (let i = 0; i < ua.length; i++) {
			if (ua[i] !== ub[i]) return false;
		}
		return true;
	}
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

const RENDERER_CSS = `
.w32-desktop {
	position: relative;
	width: 100%;
	height: 100%;
	overflow: auto;
	background: #3a6ea5;
	font-family: "Tahoma", "Noto Sans", sans-serif;
	font-size: 11px;
	line-height: 1.2;
	color: #000000;
	color-scheme: light;
	user-select: none;
	-webkit-font-smoothing: none;
	font-smooth: never;
	box-sizing: border-box;
}
.w32-desktop *,
.w32-desktop *::before,
.w32-desktop *::after {
	box-sizing: border-box;
	font-family: "Tahoma", "Noto Sans", sans-serif;
}
.w32-desktop.w32-theme-win2k {
	--w32-face: #d4d0c8;
	--w32-light: #ffffff;
	--w32-hilight: #dfdfdf;
	--w32-shadow: #808080;
	--w32-dkshadow: #404040;
	--w32-title-a: #0a246a;
	--w32-title-b: #a6caf0;
	--w32-title-inactive-a: #808080;
	--w32-title-inactive-b: #c0c0c0;
	--w32-sel-bg: #0a246a;
	--w32-sel-fg: #ffffff;
}
.w32-desktop.w32-theme-wine {
	--w32-face: #f0f0f0;
	--w32-light: #ffffff;
	--w32-hilight: #e3e3e3;
	--w32-shadow: #a0a0a0;
	--w32-dkshadow: #696969;
	--w32-title-a: #000080;
	--w32-title-b: #1084d0;
	--w32-title-inactive-a: #808080;
	--w32-title-inactive-b: #b5b5b5;
	--w32-sel-bg: #000080;
	--w32-sel-fg: #ffffff;
}
.w32-window {
	position: absolute;
	background: var(--w32-face);
	color-scheme: light;
	border-top: 1px solid var(--w32-hilight);
	border-left: 1px solid var(--w32-hilight);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset 1px 1px 0 var(--w32-light), inset -1px -1px 0 var(--w32-shadow);
	padding: 3px;
	display: flex;
	flex-direction: column;
	outline: none;
	contain: layout style paint;
}
.w32-desktop.w32-embedded {
	background: var(--w32-face);
	overflow: hidden;
}
.w32-desktop.w32-embedded[data-studio-theme="light"] {
	color-scheme: light;
	--w32-studio-bg: var(--studio-bg, #ffffff);
	--w32-studio-fg: var(--studio-fg, #191919);
	--w32-studio-muted: var(--studio-muted, #b8b8b8);
	--w32-studio-border: #d4d4d4;
	--w32-face: var(--w32-studio-bg);
	background: var(--w32-studio-bg);
	color: var(--w32-studio-fg);
}
.w32-desktop.w32-embedded[data-studio-theme="dark"] {
	color-scheme: dark;
	--w32-studio-bg: var(--studio-bg, #2e2e2e);
	--w32-studio-fg: var(--studio-fg, #ffffff);
	--w32-studio-muted: var(--studio-muted, #aaaaaa);
	--w32-studio-border: #3f3f3f;
	--w32-face: var(--w32-studio-bg);
	background: var(--w32-studio-bg);
	color: var(--w32-studio-fg);
}
.w32-desktop.w32-embedded[data-studio-theme="dark"] .w32-window {
	color-scheme: dark;
}
.w32-desktop.w32-desktop-shell {
	background: transparent;
	overflow: hidden;
}
.w32-window.w32-borderless {
	border: none;
	box-shadow: none;
	padding: 0;
	background: transparent;
}
.w32-desktop-shell .w32-window.w32-shell-progman,
.w32-desktop-shell .w32-window.w32-shell-progman > .w32-client,
.w32-desktop-shell .w32-window.w32-shell-progman .w32-custom-child {
	background: transparent !important;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-progman > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-progman > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-progman > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-progman > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-progman > .w32-client > .w32-gdi-canvas {
	display: none;
}
.w32-window.w32-shell-progman .w32-listview {
	background: transparent !important;
	border: none !important;
	color: #ffffff;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
}
.w32-desktop-shell .w32-window.w32-shell-progman .w32-custom-child > .w32-child-canvas {
	display: none;
}
.w32-desktop-icons {
	display: flex;
	flex-direction: column;
	flex-wrap: wrap;
	align-content: flex-start;
	gap: 6px 4px;
	padding: 12px 10px;
	width: 100%;
	height: 100%;
	box-sizing: border-box;
	user-select: none;
}
.w32-desktop-icon {
	width: 76px;
	min-height: 70px;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: flex-start;
	gap: 4px;
	padding: 5px 4px;
	border: 1px solid transparent;
	border-radius: 3px;
	cursor: default;
	box-sizing: border-box;
}
.w32-desktop-icon:hover {
	background: rgba(110, 175, 255, 0.24);
	border-color: rgba(165, 210, 255, 0.55);
}
.w32-desktop-icon.w32-icon-selected {
	background: rgba(51, 153, 255, 0.42);
	border-color: rgba(153, 209, 255, 0.85);
}
.w32-desktop-icon img {
	width: 32px;
	height: 32px;
	object-fit: contain;
	pointer-events: none;
	filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55));
}
.w32-desktop-icon span {
	font-family: "Segoe UI", Tahoma, sans-serif;
	font-size: 11px;
	line-height: 1.25;
	color: #ffffff;
	text-align: center;
	word-break: break-word;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.95), 0 0 4px rgba(0, 0, 0, 0.75);
}
.w32-win7-orb-img {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	object-fit: contain;
	pointer-events: none;
}
.w32-start-menu {
	position: absolute;
	z-index: 99999;
	font-family: Tahoma, "Segoe UI", sans-serif;
	font-size: 11px;
	user-select: none;
	overflow: hidden;
	contain: layout style paint;
	will-change: transform, opacity;
	transform: translate3d(0, 0, 0);
	opacity: 1;
	visibility: visible;
}
.w32-start-menu.w32-sm-xp,
.w32-start-menu.w32-sm-aero,
.w32-start-menu.w32-sm-win81,
.w32-start-menu.w32-sm-win10,
.w32-start-menu.w32-sm-win11 {
	transition:
		transform 100ms cubic-bezier(0.2, 0, 0, 1),
		opacity 95ms cubic-bezier(0.2, 0, 0, 1),
		visibility 0s linear 0s;
}
.w32-start-menu.w32-sm-classic {
	transition: none;
}
.w32-start-menu.w32-sm-hidden,
.w32-start-menu[data-open="false"] {
	display: block !important;
	visibility: hidden !important;
	opacity: 0 !important;
	pointer-events: none !important;
	backdrop-filter: none !important;
	-webkit-backdrop-filter: none !important;
}
.w32-start-menu.start-menu--open,
.w32-start-menu[data-open="true"] {
	visibility: visible;
	opacity: 1;
	pointer-events: auto;
}
.w32-start-menu.w32-sm-xp.w32-sm-hidden,
.w32-start-menu.w32-sm-xp[data-open="false"],
.w32-start-menu.w32-sm-aero.w32-sm-hidden,
.w32-start-menu.w32-sm-aero[data-open="false"],
.w32-start-menu.w32-sm-win10.w32-sm-hidden,
.w32-start-menu.w32-sm-win10[data-open="false"] {
	transform: translate3d(0, 12px, 0);
	transition:
		transform 75ms cubic-bezier(0.4, 0, 1, 1),
		opacity 75ms cubic-bezier(0.4, 0, 1, 1),
		visibility 0s linear 75ms;
}
.w32-start-menu.w32-sm-win81.w32-sm-hidden,
.w32-start-menu.w32-sm-win81[data-open="false"] {
	transform: translate3d(0, 10px, 0) scale(0.985);
	transition:
		transform 75ms cubic-bezier(0.4, 0, 1, 1),
		opacity 75ms cubic-bezier(0.4, 0, 1, 1),
		visibility 0s linear 75ms;
}
.w32-start-menu.w32-sm-win11 {
	left: 50%;
	transform: translate3d(-50%, 0, 0) scale(1);
}
.w32-start-menu.w32-sm-win11.w32-sm-hidden,
.w32-start-menu.w32-sm-win11[data-open="false"] {
	transform: translate3d(-50%, 14px, 0) scale(0.985);
	transition:
		transform 75ms cubic-bezier(0.4, 0, 1, 1),
		opacity 75ms cubic-bezier(0.4, 0, 1, 1),
		visibility 0s linear 75ms;
}
.w32-start-menu.w32-sm-classic.w32-sm-hidden,
.w32-start-menu.w32-sm-classic[data-open="false"],
.w32-start-menu.w32-sm-win81.w32-sm-hidden,
.w32-start-menu.w32-sm-win81[data-open="false"],
.w32-start-menu.w32-sm-win10.w32-sm-hidden,
.w32-start-menu.w32-sm-win10[data-open="false"],
.w32-start-menu.w32-sm-win11.w32-sm-hidden,
.w32-start-menu.w32-sm-win11[data-open="false"] {
	display: flex !important;
}
@media (prefers-reduced-motion: reduce) {
	.w32-start-menu,
	.w32-start-menu.w32-sm-hidden,
	.w32-start-menu[data-open="false"],
	.w32-shell-start-btn,
	.w32-shell-start-btn::before,
	.w32-shell-start-btn::after,
	.w32-tb-win81-start,
	.w32-tb-win11-btn,
	.w32-sm-win81-tile {
		transition: none !important;
		animation: none !important;
	}
}
.w32-tray-flyout.w32-flyout-hidden {
	display: none !important;
	backdrop-filter: none !important;
	-webkit-backdrop-filter: none !important;
}
.w32-start-menu.w32-sm-xp {
	width: 380px;
	border-radius: 8px 8px 0 0;
	border: 2px solid #0046c7;
	box-shadow: 2px 4px 16px rgba(0, 0, 0, 0.52);
	background: #ffffff;
}
.w32-sm-xp-hdr {
	height: 54px;
	padding: 6px 10px;
	display: flex;
	align-items: center;
	gap: 10px;
	background: linear-gradient(180deg, #4b8ff7 0%, #1c5ed1 50%, #144bb8 100%);
	border-bottom: 2px solid #e58835;
	color: #ffffff;
	font-weight: 700;
	font-size: 14px;
	text-shadow: 1px 1px 2px rgba(0, 20, 70, 0.85);
}
.w32-sm-xp-avatar {
	width: 40px;
	height: 40px;
	border-radius: 4px;
	border: 2px solid rgba(255, 255, 255, 0.85);
	background: linear-gradient(135deg, #7cc3ff, #276ce0);
	display: flex;
	align-items: center;
	justify-content: center;
	box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
}
.w32-sm-xp-body {
	display: grid;
	grid-template-columns: 1fr 1fr;
	min-height: 310px;
}
.w32-sm-xp-left {
	background: #ffffff;
	padding: 6px 5px;
	display: flex;
	flex-direction: column;
	gap: 2px;
	border-right: 1px solid #95bdee;
}
.w32-sm-xp-right {
	background: #d3e5fa;
	padding: 6px 5px;
	display: flex;
	flex-direction: column;
	gap: 2px;
	color: #0a246a;
}
.w32-sm-item {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 5px 8px;
	border-radius: 3px;
	cursor: default;
	color: inherit;
	border: 0;
	background: transparent;
	text-align: left;
	font: inherit;
	width: 100%;
	min-width: 0;
	overflow: hidden;
}
.w32-sm-item > span {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.w32-sm-xp .w32-sm-item:hover {
	background: #316ac5;
	color: #ffffff;
}
.w32-sm-item img {
	width: 24px;
	height: 24px;
	object-fit: contain;
	flex-shrink: 0;
}
.w32-sm-xp-ftr {
	height: 38px;
	padding: 0 10px;
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 10px;
	background: linear-gradient(180deg, #3f84ec 0%, #1c5ed1 55%, #1246ad 100%);
	border-top: 1px solid #6ba6fa;
	color: #ffffff;
}
.w32-sm-xp-ftr button {
	display: flex;
	align-items: center;
	gap: 5px;
	background: transparent;
	border: 1px solid transparent;
	color: #ffffff;
	font: inherit;
	padding: 4px 8px;
	border-radius: 3px;
	cursor: pointer;
}
.w32-sm-xp-ftr button:hover {
	background: rgba(255, 255, 255, 0.18);
	border-color: rgba(255, 255, 255, 0.45);
}
.w32-start-menu.w32-sm-aero {
	width: 416px;
	border-radius: 7px 7px 0 0;
	border: 1px solid rgba(255, 255, 255, 0.65);
	background: linear-gradient(180deg, rgba(44, 88, 138, 0.84) 0%, rgba(18, 44, 76, 0.88) 100%);
	backdrop-filter: blur(14px) saturate(1.45);
	-webkit-backdrop-filter: blur(14px) saturate(1.45);
	box-shadow: 0 10px 30px rgba(0, 0, 0, 0.58), inset 0 1px 0 rgba(255, 255, 255, 0.6);
	padding: 8px;
	color: #ffffff;
	font-family: "Segoe UI", Tahoma, sans-serif;
	overflow: visible;
}
.w32-sm-aero-body {
	display: grid;
	grid-template-columns: 1.48fr 1fr;
	gap: 8px;
	min-height: 332px;
}
.w32-sm-aero-left {
	background: #ffffff;
	color: #111111;
	border-radius: 4px;
	padding: 6px;
	display: flex;
	flex-direction: column;
	gap: 2px;
	box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.18), 0 1px 2px rgba(255, 255, 255, 0.25);
	max-height: 360px;
	overflow-y: auto;
}
.w32-sm-aero-left .w32-sm-item {
	padding: 5px 7px;
	font-size: 12px;
}
.w32-sm-aero-left .w32-sm-item:hover {
	background: linear-gradient(180deg, #eff7ff, #cfe6ff);
	box-shadow: inset 0 0 0 1px #8ebeff;
}
.w32-sm-aero-allprog {
	margin-top: auto;
	padding-top: 6px;
	border-top: 1px solid #e2e6ec;
}
.w32-sm-aero-allprog-btn {
	display: flex;
	align-items: center;
	gap: 6px;
	width: 100%;
	padding: 5px 8px;
	border: 0;
	border-radius: 3px;
	background: transparent;
	color: #1a1a1a;
	font: inherit;
	font-weight: 600;
	cursor: pointer;
	text-align: left;
}
.w32-sm-aero-allprog-btn:hover {
	background: linear-gradient(180deg, #eff7ff, #cfe6ff);
	box-shadow: inset 0 0 0 1px #8ebeff;
}
.w32-sm-aero-right {
	padding: 2px 2px 4px;
	display: flex;
	flex-direction: column;
	gap: 1px;
	color: #ffffff;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
}
.w32-sm-aero-avatar {
	width: 48px;
	height: 48px;
	margin: -22px auto 6px;
	border-radius: 5px;
	border: 2px solid rgba(255, 255, 255, 0.82);
	background: linear-gradient(135deg, #74c2ff 0%, #2468c8 100%);
	box-shadow: 0 3px 10px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.7);
	display: flex;
	align-items: center;
	justify-content: center;
	font-size: 20px;
	font-weight: 600;
	color: #ffffff;
}
.w32-sm-aero-right .w32-sm-item {
	padding: 5px 8px;
	font-size: 12px;
}
.w32-sm-aero-right .w32-sm-item img {
	width: 18px;
	height: 18px;
}
.w32-sm-aero-right .w32-sm-item:hover {
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.24), rgba(160, 210, 255, 0.14));
	box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.42);
}
.w32-sm-aero-sep {
	height: 1px;
	margin: 4px 6px;
	background: linear-gradient(90deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0.35), rgba(255, 255, 255, 0.08));
}
.w32-sm-aero-ftr {
	margin-top: 8px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	position: relative;
}
.w32-sm-aero-search {
	flex: 1;
	height: 25px;
	border-radius: 2px;
	border: 1px solid rgba(0, 0, 0, 0.48);
	background: #ffffff;
	color: #1a1a1a;
	padding: 0 8px;
	font-size: 12px;
	font-family: "Segoe UI", Tahoma, sans-serif;
	outline: none;
	box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.14);
}
.w32-sm-aero-search:focus {
	border-color: #4ea5f5;
	box-shadow: 0 0 0 1px rgba(78, 165, 245, 0.55);
}
.w32-sm-aero-shut-group {
	display: inline-flex;
	align-items: stretch;
	position: relative;
}
.w32-sm-aero-shutdown {
	height: 25px;
	padding: 0 10px;
	border-radius: 3px 0 0 3px;
	border: 1px solid rgba(255, 255, 255, 0.55);
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.38) 0%, rgba(56, 102, 152, 0.72) 52%, rgba(28, 66, 110, 0.85) 100%);
	color: #ffffff;
	font-size: 11px;
	font-family: inherit;
	cursor: pointer;
	text-shadow: 0 1px 1px rgba(0, 0, 0, 0.65);
}
.w32-sm-aero-shutdown:hover {
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.48) 0%, rgba(74, 134, 198, 0.82) 52%, rgba(38, 86, 142, 0.9) 100%);
}
.w32-sm-aero-shut-arrow {
	height: 25px;
	width: 20px;
	padding: 0;
	border-radius: 0 3px 3px 0;
	border: 1px solid rgba(255, 255, 255, 0.55);
	border-left: 0;
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.32) 0%, rgba(44, 88, 136, 0.78) 100%);
	color: #ffffff;
	font-size: 10px;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.w32-sm-aero-shut-arrow:hover {
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.45) 0%, rgba(68, 126, 188, 0.88) 100%);
}
.w32-sm-power-pop {
	position: absolute;
	right: 0;
	bottom: calc(100% + 4px);
	min-width: 132px;
	padding: 4px;
	border-radius: 4px;
	background: rgba(246, 248, 252, 0.98);
	border: 1px solid rgba(0, 0, 0, 0.22);
	box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
	display: flex;
	flex-direction: column;
	gap: 1px;
	z-index: 100005;
}
.w32-sm-power-pop.w32-sm-power-dark {
	background: rgba(34, 34, 38, 0.97);
	border-color: rgba(255, 255, 255, 0.16);
	color: #ffffff;
}
.w32-sm-power-pop button {
	width: 100%;
	padding: 6px 10px;
	border: 0;
	border-radius: 3px;
	background: transparent;
	color: inherit;
	font: inherit;
	font-size: 12px;
	text-align: left;
	cursor: pointer;
}
.w32-sm-power-pop button:hover {
	background: #0078d7;
	color: #ffffff;
}
.w32-sm-empty {
	padding: 12px 8px;
	font-size: 12px;
	opacity: 0.72;
}
.w32-start-menu.w32-sm-classic {
	width: 224px;
	background: #d4d0c8;
	border-top: 2px solid #ffffff;
	border-left: 2px solid #ffffff;
	border-right: 2px solid #404040;
	border-bottom: 2px solid #404040;
	box-shadow: 2px 2px 8px rgba(0, 0, 0, 0.4);
	display: flex;
}
.w32-sm-classic-banner {
	width: 24px;
	background: linear-gradient(180deg, #000080 0%, #1084d0 100%);
	color: #ffffff;
	writing-mode: vertical-rl;
	transform: rotate(180deg);
	font-weight: 700;
	font-size: 13px;
	letter-spacing: 0.5px;
	padding: 8px 3px;
	display: flex;
	align-items: center;
}
.w32-sm-classic-list {
	flex: 1;
	padding: 3px;
	display: flex;
	flex-direction: column;
}
.w32-sm-classic .w32-sm-item:hover {
	background: #0a246a;
	color: #ffffff;
}
/* Windows 8.1 Start Screen / Metro Tile Flyout */
.w32-start-menu.w32-sm-win81 {
	width: min(720px, calc(100% - 16px));
	max-height: calc(100% - 56px);
	background: linear-gradient(135deg, #180052 0%, #0f2557 52%, #004b50 100%);
	border: 1px solid rgba(255, 255, 255, 0.22);
	border-radius: 0;
	box-shadow: 0 12px 42px rgba(0, 0, 0, 0.65);
	color: #ffffff;
	font-family: "Segoe UI", "Open Sans", sans-serif;
	padding: 18px 22px 14px;
	display: flex;
	flex-direction: column;
	gap: 14px;
	overflow: visible;
}
.w32-sm-win81-hdr {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
}
.w32-sm-win81-title {
	font-size: 28px;
	font-weight: 300;
	letter-spacing: 0.2px;
	line-height: 1;
}
.w32-sm-win81-hdr-right {
	display: flex;
	align-items: center;
	gap: 8px;
	position: relative;
}
.w32-sm-win81-user {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	padding: 4px 8px;
	border: 0;
	background: transparent;
	color: #ffffff;
	font: inherit;
	font-size: 13px;
	cursor: pointer;
}
.w32-sm-win81-user:hover {
	background: rgba(255, 255, 255, 0.14);
}
.w32-sm-win81-avatar {
	width: 28px;
	height: 28px;
	background: rgba(255, 255, 255, 0.22);
	display: inline-flex;
	align-items: center;
	justify-content: center;
	font-weight: 600;
}
.w32-sm-win81-iconbtn {
	width: 32px;
	height: 32px;
	border: 0;
	background: rgba(255, 255, 255, 0.08);
	color: #ffffff;
	font-size: 14px;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.w32-sm-win81-iconbtn:hover {
	background: rgba(255, 255, 255, 0.22);
}
.w32-sm-win81-search {
	width: 170px;
	height: 30px;
	padding: 0 8px;
	border: 1px solid rgba(255, 255, 255, 0.5);
	background: rgba(0, 0, 0, 0.35);
	color: #ffffff;
	font: inherit;
	font-size: 12px;
	outline: none;
}
.w32-sm-win81-search::placeholder {
	color: rgba(255, 255, 255, 0.68);
}
.w32-sm-win81-grid {
	display: grid;
	grid-template-columns: repeat(4, minmax(0, 1fr));
	grid-auto-rows: 86px;
	gap: 8px;
	overflow-y: auto;
	max-height: 300px;
}
.w32-sm-win81-tile {
	position: relative;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 6px;
	padding: 10px 8px 22px;
	border: 2px solid transparent;
	border-radius: 0;
	color: #ffffff;
	font: inherit;
	cursor: pointer;
	will-change: transform;
	transition: transform 90ms ease, opacity 90ms ease;
}
.w32-sm-win81-tile.w32-tile-wide {
	grid-column: span 2;
	flex-direction: row;
	justify-content: flex-start;
	padding: 12px 16px;
	gap: 14px;
}
.w32-sm-win81-tile:hover {
	border-color: rgba(255, 255, 255, 0.82);
	filter: brightness(1.08);
}
.w32-sm-win81-tile:active {
	transform: scale(0.97);
}
.w32-sm-win81-tile img {
	width: 34px;
	height: 34px;
	object-fit: contain;
}
.w32-sm-win81-tile span {
	position: absolute;
	left: 8px;
	bottom: 6px;
	font-size: 11px;
	font-weight: 400;
	text-align: left;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	max-width: calc(100% - 16px);
}
.w32-sm-win81-allapps-list {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 4px 10px;
	overflow-y: auto;
	max-height: 296px;
}
.w32-sm-win81-allapps-list .w32-sm-item {
	color: #ffffff;
	border-radius: 0;
	padding: 6px 8px;
}
.w32-sm-win81-allapps-list .w32-sm-item:hover {
	background: rgba(255, 255, 255, 0.18);
}
.w32-sm-win81-ftr {
	display: flex;
	align-items: center;
	justify-content: space-between;
}
.w32-sm-win81-allbtn {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	padding: 4px 8px 4px 4px;
	border: 0;
	background: transparent;
	color: #ffffff;
	font: inherit;
	font-size: 12px;
	cursor: pointer;
}
.w32-sm-win81-allbtn-circle {
	width: 24px;
	height: 24px;
	border-radius: 50%;
	border: 1.5px solid #ffffff;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	font-size: 12px;
}
.w32-sm-win81-allbtn:hover .w32-sm-win81-allbtn-circle {
	background: rgba(255, 255, 255, 0.22);
}
/* Windows 10 Fluent 3-Pane Start Menu */
.w32-start-menu.w32-sm-win10 {
	width: min(636px, calc(100% - 12px));
	height: 468px;
	max-height: calc(100% - 52px);
	background: rgba(24, 24, 28, 0.92);
	backdrop-filter: blur(14px) saturate(1.3);
	-webkit-backdrop-filter: blur(14px) saturate(1.3);
	border: 1px solid rgba(255, 255, 255, 0.14);
	border-radius: 0;
	box-shadow: 0 12px 38px rgba(0, 0, 0, 0.6);
	color: #f3f4f6;
	font-family: "Segoe UI", "Open Sans", sans-serif;
	display: grid;
	grid-template-columns: 48px 232px 1fr;
	overflow: visible;
}
.w32-sm-win10-rail {
	background: rgba(16, 16, 20, 0.72);
	border-right: 1px solid rgba(255, 255, 255, 0.08);
	display: flex;
	flex-direction: column;
	justify-content: space-between;
	align-items: center;
	padding: 6px 0;
	position: relative;
}
.w32-sm-win10-rail-bottom {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 2px;
	width: 100%;
	position: relative;
}
.w32-sm-win10-rail-btn {
	width: 48px;
	height: 40px;
	border: 0;
	background: transparent;
	color: #f3f4f6;
	font-size: 15px;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.w32-sm-win10-rail-btn:hover {
	background: rgba(255, 255, 255, 0.12);
}
.w32-sm-win10-apps {
	display: flex;
	flex-direction: column;
	padding: 10px 8px;
	border-right: 1px solid rgba(255, 255, 255, 0.08);
	min-height: 0;
}
.w32-sm-win10-search {
	height: 28px;
	margin-bottom: 8px;
	padding: 0 8px;
	border: 1px solid rgba(255, 255, 255, 0.24);
	background: rgba(255, 255, 255, 0.08);
	color: #ffffff;
	font: inherit;
	font-size: 12px;
	outline: none;
}
.w32-sm-win10-search:focus {
	border-color: #0078d7;
	background: rgba(0, 0, 0, 0.45);
}
.w32-sm-win10-applist {
	flex: 1;
	overflow-y: auto;
	display: flex;
	flex-direction: column;
	gap: 1px;
}
.w32-sm-win10-letter {
	font-size: 11px;
	font-weight: 600;
	color: rgba(255, 255, 255, 0.65);
	padding: 6px 8px 2px;
}
.w32-sm-win10-applist .w32-sm-item {
	padding: 5px 8px;
	border-radius: 0;
	color: #f3f4f6;
	font-size: 12px;
}
.w32-sm-win10-applist .w32-sm-item img {
	width: 20px;
	height: 20px;
}
.w32-sm-win10-applist .w32-sm-item:hover {
	background: rgba(255, 255, 255, 0.12);
}
.w32-sm-win10-tiles {
	padding: 12px 14px;
	overflow-y: auto;
	display: flex;
	flex-direction: column;
	gap: 14px;
}
.w32-sm-win10-group-hdr {
	font-size: 12px;
	font-weight: 600;
	color: rgba(255, 255, 255, 0.88);
	margin-bottom: 6px;
}
.w32-sm-win10-tilegrid {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 6px;
}
.w32-sm-win10-tile {
	position: relative;
	height: 82px;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: 8px 6px 20px;
	border: 1px solid rgba(255, 255, 255, 0.08);
	border-radius: 0;
	background: linear-gradient(135deg, rgba(0, 120, 215, 0.85), rgba(0, 90, 158, 0.92));
	color: #ffffff;
	font: inherit;
	cursor: pointer;
}
.w32-sm-win10-tile:hover {
	border-color: rgba(255, 255, 255, 0.55);
	filter: brightness(1.12);
}
.w32-sm-win10-tile img {
	width: 28px;
	height: 28px;
	object-fit: contain;
}
.w32-sm-win10-tile span {
	position: absolute;
	left: 6px;
	bottom: 5px;
	font-size: 11px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	max-width: calc(100% - 12px);
}
/* Windows 11 Centered Mica Start Menu */
.w32-start-menu.w32-sm-win11 {
	width: min(560px, calc(100% - 16px));
	max-height: calc(100% - 64px);
	background: rgba(243, 246, 250, 0.9);
	backdrop-filter: blur(16px) saturate(1.45);
	-webkit-backdrop-filter: blur(16px) saturate(1.45);
	border: 1px solid rgba(0, 0, 0, 0.1);
	border-radius: 12px;
	box-shadow:
		0 22px 54px rgba(0, 0, 0, 0.28),
		0 4px 12px rgba(0, 0, 0, 0.12),
		inset 0 1px 0 rgba(255, 255, 255, 0.85);
	color: #1a1a1a;
	font-family: "Segoe UI Variable", "Segoe UI", "Open Sans", sans-serif;
	display: flex;
	flex-direction: column;
	overflow: visible;
}
.w32-sm-win11-top {
	padding: 18px 22px 14px;
	display: flex;
	flex-direction: column;
	gap: 14px;
	overflow-y: auto;
}
.w32-sm-win11-search-wrap {
	display: flex;
	align-items: center;
	gap: 8px;
	height: 34px;
	padding: 0 14px;
	border-radius: 17px;
	background: rgba(255, 255, 255, 0.92);
	border: 1px solid rgba(0, 0, 0, 0.12);
	border-bottom: 2px solid #0067c0;
}
.w32-sm-win11-search {
	flex: 1;
	border: 0;
	background: transparent;
	color: #1a1a1a;
	font: inherit;
	font-size: 13px;
	outline: none;
}
.w32-sm-win11-sec-hdr {
	display: flex;
	align-items: center;
	justify-content: space-between;
	font-size: 13px;
	font-weight: 600;
	color: #1a1a1a;
}
.w32-sm-win11-allbtn {
	padding: 3px 10px;
	border-radius: 4px;
	border: 1px solid rgba(0, 0, 0, 0.1);
	background: rgba(255, 255, 255, 0.82);
	color: #1a1a1a;
	font: inherit;
	font-size: 11px;
	cursor: pointer;
}
.w32-sm-win11-allbtn:hover {
	background: #ffffff;
}
.w32-sm-win11-pinned {
	display: grid;
	grid-template-columns: repeat(6, minmax(0, 1fr));
	gap: 6px;
}
.w32-sm-win11-app {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 5px;
	padding: 8px 4px;
	border: 0;
	border-radius: 6px;
	background: transparent;
	color: #1a1a1a;
	font: inherit;
	font-size: 11px;
	cursor: pointer;
	text-align: center;
}
.w32-sm-win11-app:hover {
	background: rgba(255, 255, 255, 0.72);
}
.w32-sm-win11-app img {
	width: 28px;
	height: 28px;
	object-fit: contain;
}
.w32-sm-win11-app span {
	width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.w32-sm-win11-rec {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 6px 10px;
}
.w32-sm-win11-rec-item {
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 7px 10px;
	border: 0;
	border-radius: 6px;
	background: transparent;
	color: #1a1a1a;
	font: inherit;
	text-align: left;
	cursor: pointer;
}
.w32-sm-win11-rec-item:hover {
	background: rgba(255, 255, 255, 0.72);
}
.w32-sm-win11-rec-item img {
	width: 24px;
	height: 24px;
	object-fit: contain;
}
.w32-sm-win11-rec-meta {
	display: flex;
	flex-direction: column;
	min-width: 0;
}
.w32-sm-win11-rec-name {
	font-size: 12px;
	font-weight: 500;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.w32-sm-win11-rec-sub {
	font-size: 10px;
	color: #5c6370;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.w32-sm-win11-alllist {
	display: flex;
	flex-direction: column;
	gap: 2px;
	max-height: 286px;
	overflow-y: auto;
}
.w32-sm-win11-alllist .w32-sm-item {
	color: #1a1a1a;
	border-radius: 5px;
	padding: 6px 10px;
}
.w32-sm-win11-alllist .w32-sm-item:hover {
	background: rgba(255, 255, 255, 0.78);
}
.w32-sm-win11-ftr {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 10px 22px;
	background: rgba(226, 232, 240, 0.65);
	border-top: 1px solid rgba(0, 0, 0, 0.06);
	border-radius: 0 0 12px 12px;
	position: relative;
}
.w32-sm-win11-user {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	padding: 4px 10px;
	border: 0;
	border-radius: 6px;
	background: transparent;
	color: #1a1a1a;
	font: inherit;
	font-size: 12px;
	font-weight: 500;
	cursor: pointer;
}
.w32-sm-win11-user:hover {
	background: rgba(255, 255, 255, 0.7);
}
.w32-sm-win11-avatar {
	width: 26px;
	height: 26px;
	border-radius: 50%;
	background: linear-gradient(135deg, #2188ff, #0058b0);
	color: #ffffff;
	font-weight: 600;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.w32-sm-win11-pwr {
	width: 34px;
	height: 34px;
	border: 0;
	border-radius: 6px;
	background: transparent;
	color: #1a1a1a;
	font-size: 15px;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.w32-sm-win11-pwr:hover {
	background: rgba(255, 255, 255, 0.75);
}
/* Edition-Accurate Taskbars (WinXP Luna, Win7 Aero, Win8.1 Metro, Win10 Acrylic, Win11 Mica) */
.w32-window.w32-shell-taskbar {
	z-index: 9000;
	contain: layout style;
	isolation: isolate;
	transform: translateZ(0);
	touch-action: manipulation;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar > .w32-client,
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar > .w32-client,
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar > .w32-client,
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar > .w32-client,
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar > .w32-client {
	background: transparent !important;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-custom-child,
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-custom-child,
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar .w32-custom-child,
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar .w32-custom-child,
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar .w32-custom-child {
	background: transparent !important;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar > .w32-client > .w32-gdi-canvas,
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar > .w32-client > .w32-gdi-canvas {
	opacity: 0;
	pointer-events: none;
}
/* Hide duplicate legacy Win32 tray children where the native DOM taskbar tray overlay renders */
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar [data-w32-class="TrayNotifyWnd" i],
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar [data-w32-class="TrayClockWClass" i],
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar [data-w32-class="SysPager" i],
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar [data-w32-class="ToolbarWindow32" i],
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-btn:not(.w32-shell-start-btn),
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar [data-w32-class="TrayNotifyWnd" i],
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar [data-w32-class="TrayClockWClass" i],
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar [data-w32-class="SysPager" i],
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar [data-w32-class="ToolbarWindow32" i],
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar [data-w32-class="TrayShowDesktopButtonWClass" i],
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-btn:not(.w32-shell-start-btn),
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar [data-w32-class="TrayNotifyWnd" i],
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar [data-w32-class="TrayClockWClass" i],
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar [data-w32-class="SysPager" i],
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar [data-w32-class="ToolbarWindow32" i],
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar [data-w32-class="TrayShowDesktopButtonWClass" i],
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar .w32-btn,
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar .w32-shell-start-btn,
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar [data-w32-class="TrayNotifyWnd" i],
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar [data-w32-class="TrayClockWClass" i],
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar [data-w32-class="SysPager" i],
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar [data-w32-class="ToolbarWindow32" i],
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar [data-w32-class="TrayShowDesktopButtonWClass" i],
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar .w32-btn:not(.w32-shell-start-btn),
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar [data-w32-class="TrayNotifyWnd" i],
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar [data-w32-class="TrayClockWClass" i],
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar [data-w32-class="SysPager" i],
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar [data-w32-class="ToolbarWindow32" i],
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar [data-w32-class="TrayShowDesktopButtonWClass" i],
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar .w32-btn,
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar .w32-shell-start-btn,
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-shell-start-btn > .w32-child-canvas,
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn > .w32-child-canvas,
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar .w32-shell-start-btn > .w32-child-canvas {
	display: none !important;
}
/* Windows XP Luna Taskbar & Green Start Button */
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar {
	background: linear-gradient(180deg, #4d95ff 0%, #245edb 12%, #1f55c8 50%, #245edb 86%, #163b99 100%);
	border-top: 1px solid #3c86f5;
	box-shadow: inset 0 1px 0 rgba(175, 218, 255, 0.55);
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-shell-start-btn {
	left: 0 !important;
	top: 0 !important;
	width: 98px !important;
	height: 100% !important;
	padding: 0 14px 0 8px !important;
	border: none !important;
	border-right: 1px solid #1c5a1c !important;
	border-radius: 0 10px 10px 0 !important;
	background: linear-gradient(180deg, #52b752 0%, #3c9e3c 14%, #44b544 50%, #2e842e 88%, #246c24 100%) !important;
	box-shadow: inset 0 1px 0 rgba(190, 255, 190, 0.72), inset 0 -1px 2px rgba(10, 50, 10, 0.45), 1px 0 3px rgba(0, 0, 0, 0.35) !important;
	display: inline-flex !important;
	align-items: center;
	justify-content: center;
	gap: 5px;
	font-family: "Franklin Gothic Medium", Tahoma, sans-serif !important;
	font-size: 14px !important;
	font-weight: 700 !important;
	font-style: italic !important;
	letter-spacing: 0.3px;
	color: #ffffff !important;
	text-shadow: 1px 1px 1px #174c17 !important;
	text-transform: lowercase;
	cursor: pointer;
	z-index: 30;
	contain: layout style paint;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-shell-start-btn::before {
	content: "";
	width: 17px;
	height: 17px;
	flex: 0 0 17px;
	background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M2.2 4.6C5.1 3.4 7.7 3.5 9.6 4.5L8.2 9.5C6.2 8.6 3.9 8.5 1 9.7Z' fill='%23ff5a2c'/%3E%3Cpath d='M11.1 5.1C13.3 6.2 15.8 6.2 18.6 4.9L17.2 9.9C14.5 11.2 12 11.2 9.7 10.1Z' fill='%2381d41a'/%3E%3Cpath d='M0.8 11.1C3.7 9.9 6.1 10 8 11L6.6 16C4.7 15.1 2.4 15.1-0.4 16.3Z' fill='%2329a9ff'/%3E%3Cpath d='M9.5 11.6C11.8 12.7 14.3 12.7 17 11.4L15.6 16.4C12.9 17.7 10.4 17.7 8.1 16.6Z' fill='%23ffd21f'/%3E%3C/svg%3E") center / contain no-repeat;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-shell-start-btn::after {
	content: "";
	position: absolute;
	inset: 0;
	border-radius: inherit;
	background: rgba(255, 255, 255, 0.16);
	opacity: 0;
	pointer-events: none;
	transition: opacity 50ms cubic-bezier(0.2, 0, 0, 1);
	will-change: opacity;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:hover:not(:disabled)::after {
	opacity: 1;
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:active:not(:disabled) {
	transform: translate3d(1px, 1px, 0);
}
.w32-desktop[data-w32-os="winxp"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:active:not(:disabled)::after {
	background: rgba(0, 0, 0, 0.18);
	opacity: 1;
}
.w32-desktop[data-w32-os="winxp"] .w32-tb-tray {
	right: 0;
	padding: 0 8px 0 10px;
	gap: 4px;
	background: linear-gradient(180deg, #1698f0 0%, #1290e8 16%, #0d7bd6 85%, #0962b8 100%);
	border-left: 1px solid #0959a8;
	box-shadow: inset 1px 0 0 rgba(135, 215, 255, 0.55), inset 0 1px 0 rgba(145, 225, 255, 0.55);
}
.w32-desktop[data-w32-os="winxp"] .w32-tb-clock {
	align-items: center;
	min-width: 54px;
	padding: 0 4px;
}
.w32-desktop[data-w32-os="winxp"] .w32-tb-clock-time {
	font-family: Tahoma, sans-serif;
	font-size: 11px;
	font-weight: 400;
	color: #ffffff;
	text-shadow: 0 1px 1px rgba(0, 40, 95, 0.65);
}
.w32-desktop[data-w32-os="winxp"] .w32-tb-clock-date {
	display: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-desktop-icon span {
	font-family: Tahoma, sans-serif;
	color: #ffffff;
	text-shadow: 1px 1px 1px #000000, 0 1px 2px rgba(0, 0, 0, 0.9);
}
/* Windows 7 Aero Glass Taskbar & Start Orb */
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar {
	height: 40px;
	background: transparent;
	border-top: 1px solid rgba(255, 255, 255, 0.68);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.52), 0 -2px 10px rgba(0, 0, 0, 0.42);
}
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar::before {
	content: "";
	position: absolute;
	inset: 0;
	z-index: -1;
	pointer-events: none;
	background: linear-gradient(180deg, rgba(190, 224, 255, 0.44) 0%, rgba(74, 126, 178, 0.56) 4%, rgba(28, 66, 108, 0.68) 48%, rgba(14, 42, 78, 0.78) 52%, rgba(26, 68, 114, 0.74) 100%);
	backdrop-filter: blur(14px) saturate(1.4);
	-webkit-backdrop-filter: blur(14px) saturate(1.4);
	transform: translateZ(0);
}
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn {
	left: 5px !important;
	top: 1px !important;
	width: 38px !important;
	height: 38px !important;
	padding: 0 !important;
	border: none !important;
	border-radius: 50% !important;
	background: transparent url("/icons/windows-modern/brand/win7-orb.svg") center / 38px 38px no-repeat !important;
	box-shadow: none !important;
	text-indent: -9999px !important;
	font-size: 0 !important;
	color: transparent !important;
	overflow: hidden !important;
	cursor: pointer;
	z-index: 30;
	contain: layout style paint;
	touch-action: manipulation;
	transition: transform 50ms cubic-bezier(0.2, 0, 0, 1);
}
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn::after {
	content: "";
	position: absolute;
	inset: 0;
	border-radius: 50%;
	background: radial-gradient(circle, rgba(135, 220, 255, 0.42) 0%, rgba(102, 204, 255, 0.14) 60%, transparent 100%);
	opacity: 0;
	pointer-events: none;
	transition: opacity 55ms cubic-bezier(0.2, 0, 0, 1);
	will-change: opacity;
}
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:hover:not(:disabled) {
	background: transparent url("/icons/windows-modern/brand/win7-orb.svg") center / 38px 38px no-repeat !important;
	border: none !important;
	box-shadow: none !important;
}
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:hover:not(:disabled)::after {
	opacity: 1;
}
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:active:not(:disabled),
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn.is-open {
	background: transparent url("/icons/windows-modern/brand/win7-orb.svg") center / 38px 38px no-repeat !important;
	border: none !important;
	box-shadow: none !important;
	transform: scale(0.95);
}
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:active:not(:disabled)::after,
.w32-desktop[data-w32-os="win7"] .w32-window.w32-shell-taskbar .w32-shell-start-btn.is-open::after {
	background: radial-gradient(circle, rgba(0, 32, 64, 0.25) 0%, rgba(90, 185, 255, 0.18) 65%, transparent 100%);
	opacity: 1;
}
.w32-desktop[data-w32-os="win7"] .w32-tb-tray {
	right: 0;
	gap: 2px;
}
.w32-desktop[data-w32-os="win7"] .w32-tb-clock {
	align-items: center;
	text-align: center;
	padding: 0 8px;
	min-width: 72px;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.78);
}
.w32-tb-win7-peek {
	pointer-events: auto;
	width: 14px;
	height: 100%;
	margin-left: 2px;
	padding: 0;
	border: 0;
	border-left: 1px solid rgba(255, 255, 255, 0.45);
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.28) 0%, rgba(160, 210, 255, 0.12) 48%, rgba(255, 255, 255, 0.06) 52%, rgba(255, 255, 255, 0.16) 100%);
	box-shadow: inset 1px 0 0 rgba(255, 255, 255, 0.22);
	cursor: pointer;
	contain: layout style paint;
}
.w32-tb-win7-peek:hover {
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.48) 0%, rgba(175, 224, 255, 0.28) 50%, rgba(255, 255, 255, 0.22) 100%);
}
.w32-desktop[data-w32-os="win7"] .w32-win7-orb-img {
	transition: opacity 55ms cubic-bezier(0.2, 0, 0, 1), transform 50ms cubic-bezier(0.2, 0, 0, 1);
}
.w32-desktop[data-w32-os="win7"] .w32-custom-child:hover .w32-win7-orb-img {
	transform: scale(1.03);
}
.w32-desktop[data-w32-os="win7"] .w32-custom-child:active .w32-win7-orb-img {
	opacity: 0.88;
	transform: scale(0.97);
}
/* Windows 8.1 Metro Taskbar */
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar {
	background: transparent;
	border-top: 1px solid rgba(255, 255, 255, 0.22);
	box-shadow: 0 -1px 6px rgba(0, 0, 0, 0.32);
}
.w32-desktop[data-w32-os="win81"] .w32-window.w32-shell-taskbar::before {
	content: "";
	position: absolute;
	inset: 0;
	z-index: -1;
	pointer-events: none;
	background: rgba(24, 52, 84, 0.84);
	backdrop-filter: blur(10px) saturate(1.25);
	-webkit-backdrop-filter: blur(10px) saturate(1.25);
	transform: translateZ(0);
}
/* Windows 10 Acrylic Taskbar & Start Button */
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar {
	background: transparent;
	border-top: 1px solid rgba(255, 255, 255, 0.1);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar::before {
	content: "";
	position: absolute;
	inset: 0;
	z-index: -1;
	pointer-events: none;
	background: rgba(18, 18, 22, 0.88);
	backdrop-filter: blur(14px) saturate(1.3);
	-webkit-backdrop-filter: blur(14px) saturate(1.3);
	transform: translateZ(0);
}
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar .w32-shell-start-btn {
	left: 0 !important;
	top: 0 !important;
	width: 44px !important;
	height: 100% !important;
	padding: 0 !important;
	border: none !important;
	border-radius: 0 !important;
	background: transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24'%3E%3Cpath d='M2 5.2L10.2 4.05V11.4H2V5.2ZM11.35 3.9L22 2.4V11.4H11.35V3.9ZM2 12.6H10.2V19.95L2 18.8V12.6ZM11.35 12.6H22V21.6L11.35 20.1V12.6Z' fill='%23ffffff'/%3E%3C/svg%3E") center / 16px 16px no-repeat !important;
	box-shadow: none !important;
	text-indent: -9999px !important;
	font-size: 0 !important;
	color: transparent !important;
	overflow: hidden !important;
	cursor: pointer;
	z-index: 30;
	contain: layout style paint;
}
.w32-desktop[data-w32-os="win10"] .w32-window.w32-shell-taskbar .w32-shell-start-btn:hover:not(:disabled) {
	background-color: rgba(255, 255, 255, 0.12) !important;
	border: none !important;
}
/* Windows 11 Mica Taskbar */
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar {
	background: transparent;
	border-top: 1px solid rgba(0, 0, 0, 0.08);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72);
}
.w32-desktop[data-w32-os="win11"] .w32-window.w32-shell-taskbar::before {
	content: "";
	position: absolute;
	inset: 0;
	z-index: -1;
	pointer-events: none;
	background: rgba(243, 246, 250, 0.86);
	backdrop-filter: blur(16px) saturate(1.45);
	-webkit-backdrop-filter: blur(16px) saturate(1.45);
	transform: translateZ(0);
}
/* Interactive Taskbar Overlays (Search, Centered Icons, System Tray) */
.w32-tb-overlay {
	position: absolute;
	inset: 0;
	pointer-events: none;
	z-index: 25;
	display: flex;
	align-items: center;
	font-family: "Segoe UI Variable", "Segoe UI", Tahoma, sans-serif;
	contain: layout style paint;
}
.w32-tb-win81-start {
	pointer-events: auto;
	position: absolute;
	left: 0;
	top: 0;
	bottom: 0;
	width: 44px;
	border: 0;
	background: transparent;
	color: #ffffff;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	cursor: pointer;
	contain: layout style paint;
}
.w32-tb-win81-start:hover {
	background: rgba(255, 255, 255, 0.16);
}
.w32-tb-win10-search {
	pointer-events: auto;
	position: absolute;
	left: 44px;
	top: 4px;
	bottom: 4px;
	width: 220px;
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 0 10px;
	background: rgba(255, 255, 255, 0.94);
	border: 1px solid rgba(255, 255, 255, 0.4);
	color: #202020;
	contain: layout style paint;
}
.w32-tb-win10-search input {
	flex: 1;
	min-width: 0;
	border: 0;
	background: transparent;
	color: #1a1a1a;
	font: inherit;
	font-size: 12px;
	outline: none;
}
.w32-tb-win11-center {
	pointer-events: auto;
	position: absolute;
	left: 50%;
	top: 50%;
	transform: translate(-50%, -50%);
	display: flex;
	align-items: center;
	gap: 4px;
	contain: layout style paint;
}
.w32-tb-win11-btn {
	position: relative;
	width: 38px;
	height: 38px;
	border: 0;
	border-radius: 5px;
	background: transparent;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	cursor: pointer;
	color: #1a1a1a;
	isolation: isolate;
	overflow: hidden;
	contain: layout style paint;
	touch-action: manipulation;
	transition: transform 50ms cubic-bezier(0.2, 0, 0, 1);
}
.w32-tb-win11-btn::before {
	content: "";
	position: absolute;
	inset: 0;
	border-radius: inherit;
	z-index: -1;
	background: rgba(255, 255, 255, 0.7);
	opacity: 0;
	pointer-events: none;
	transition: opacity 50ms cubic-bezier(0.2, 0, 0, 1);
	will-change: opacity;
}
.w32-tb-win11-btn:hover::before {
	opacity: 1;
}
.w32-tb-win11-btn:active {
	transform: scale(0.94);
}
.w32-tb-win11-btn img {
	width: 22px;
	height: 22px;
	object-fit: contain;
}
.w32-tb-tray {
	pointer-events: auto;
	position: absolute;
	right: 4px;
	top: 0;
	bottom: 0;
	display: flex;
	align-items: center;
	gap: 2px;
	contain: layout style paint;
}
.w32-tb-tray-btn {
	position: relative;
	height: calc(100% - 4px);
	padding: 0 7px;
	border: 0;
	border-radius: 4px;
	background: transparent;
	color: #ffffff;
	display: inline-flex;
	align-items: center;
	gap: 6px;
	font: inherit;
	font-size: 11px;
	cursor: pointer;
	isolation: isolate;
	overflow: hidden;
	contain: layout style paint;
	touch-action: manipulation;
}
.w32-tb-tray-btn::before {
	content: "";
	position: absolute;
	inset: 0;
	border-radius: inherit;
	z-index: -1;
	background: rgba(255, 255, 255, 0.16);
	opacity: 0;
	pointer-events: none;
	transition: opacity 50ms cubic-bezier(0.2, 0, 0, 1);
	will-change: opacity;
}
.w32-desktop[data-w32-os="win11"] .w32-tb-tray-btn {
	color: #1a1a1a;
}
.w32-desktop[data-w32-os="win11"] .w32-tb-tray-btn::before {
	background: rgba(255, 255, 255, 0.72);
}
.w32-tb-tray-btn:hover::before {
	opacity: 1;
}
.w32-tb-tray-btn img {
	width: 15px;
	height: 15px;
	object-fit: contain;
}
.w32-tb-clock {
	flex-direction: column;
	justify-content: center;
	align-items: flex-end;
	line-height: 1.15;
	gap: 0;
	padding: 0 8px;
	min-width: 66px;
}
.w32-tb-clock-time {
	font-size: 11px;
	font-weight: 500;
}
.w32-tb-clock-date {
	font-size: 10px;
	opacity: 0.85;
}
/* System Tray Flyouts (Clock & Calendar, Action Center, Quick Settings) */
.w32-tray-flyout {
	position: absolute;
	z-index: 99998;
	box-sizing: border-box;
	user-select: none;
	font-family: "Segoe UI Variable", "Segoe UI", Tahoma, sans-serif;
	font-size: 12px;
	padding: 14px;
}
.w32-tray-flyout[data-w32-os="winxp"] {
	background: #ece9d8;
	border: 2px solid #0054e3;
	border-radius: 6px 6px 0 0;
	box-shadow: 2px 4px 14px rgba(0, 0, 0, 0.42);
	color: #000000;
	font-family: Tahoma, sans-serif;
}
.w32-tray-flyout[data-w32-os="win7"] {
	background: rgba(22, 54, 92, 0.88);
	backdrop-filter: blur(18px) saturate(1.55);
	-webkit-backdrop-filter: blur(18px) saturate(1.55);
	border: 1px solid rgba(255, 255, 255, 0.62);
	border-radius: 6px;
	box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.55);
	color: #ffffff;
}
.w32-tray-flyout[data-w32-os="win81"] {
	background: rgba(24, 46, 74, 0.95);
	backdrop-filter: blur(12px);
	-webkit-backdrop-filter: blur(12px);
	border: 1px solid rgba(255, 255, 255, 0.24);
	border-radius: 0;
	box-shadow: 0 8px 26px rgba(0, 0, 0, 0.48);
	color: #ffffff;
}
.w32-tray-flyout[data-w32-os="win10"] {
	background: rgba(28, 28, 32, 0.94);
	backdrop-filter: blur(26px) saturate(1.3);
	-webkit-backdrop-filter: blur(26px) saturate(1.3);
	border: 1px solid rgba(255, 255, 255, 0.14);
	border-radius: 0;
	box-shadow: 0 12px 34px rgba(0, 0, 0, 0.58);
	color: #f3f4f6;
}
.w32-tray-flyout[data-w32-os="win11"] {
	background: rgba(243, 246, 250, 0.92);
	backdrop-filter: blur(34px) saturate(1.5);
	-webkit-backdrop-filter: blur(34px) saturate(1.5);
	border: 1px solid rgba(0, 0, 0, 0.1);
	border-radius: 12px;
	box-shadow: 0 18px 42px rgba(0, 0, 0, 0.25), 0 2px 8px rgba(0, 0, 0, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.85);
	color: #1a1a1a;
}
.w32-flyout-calendar {
	width: 306px;
}
.w32-cal-time {
	font-size: 28px;
	font-weight: 300;
	line-height: 1.1;
}
.w32-cal-date {
	font-size: 12px;
	opacity: 0.78;
	margin-top: 2px;
	padding-bottom: 10px;
	border-bottom: 1px solid rgba(128, 128, 128, 0.24);
}
.w32-cal-nav {
	display: flex;
	align-items: center;
	justify-content: space-between;
	margin: 10px 0 8px;
	font-weight: 600;
}
.w32-cal-nav button {
	width: 26px;
	height: 24px;
	border: 0;
	border-radius: 4px;
	background: rgba(128, 128, 128, 0.16);
	color: inherit;
	cursor: pointer;
	font: inherit;
}
.w32-cal-nav button:hover {
	background: rgba(128, 128, 128, 0.3);
}
.w32-cal-grid {
	display: grid;
	grid-template-columns: repeat(7, 1fr);
	gap: 3px;
	text-align: center;
}
.w32-cal-dow {
	font-size: 10px;
	font-weight: 600;
	opacity: 0.7;
	padding: 3px 0;
}
.w32-cal-day {
	padding: 5px 0;
	border-radius: 4px;
	font-size: 11px;
}
.w32-cal-day.w32-cal-today {
	background: #0078d7;
	color: #ffffff;
	font-weight: 700;
}
.w32-tray-flyout[data-w32-os="win11"] .w32-cal-day.w32-cal-today {
	border-radius: 50%;
	background: #0067c0;
}
.w32-cal-day.w32-cal-pad {
	opacity: 0.32;
}
.w32-flyout-quick {
	width: 332px;
	display: flex;
	flex-direction: column;
	gap: 12px;
}
.w32-qs-title {
	font-size: 13px;
	font-weight: 600;
	display: flex;
	align-items: center;
	justify-content: space-between;
}
.w32-qs-notif {
	padding: 14px 10px;
	text-align: center;
	font-size: 11px;
	opacity: 0.72;
	border: 1px solid rgba(128, 128, 128, 0.22);
	border-radius: 4px;
}
.w32-qs-grid {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 8px;
}
.w32-tray-flyout[data-w32-os="win10"] .w32-qs-grid {
	grid-template-columns: repeat(4, minmax(0, 1fr));
	gap: 5px;
}
.w32-qs-toggle {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	justify-content: space-between;
	gap: 6px;
	padding: 8px 9px;
	min-height: 50px;
	border: 1px solid rgba(128, 128, 128, 0.22);
	border-radius: 6px;
	background: rgba(128, 128, 128, 0.14);
	color: inherit;
	font: inherit;
	font-size: 11px;
	cursor: pointer;
	text-align: left;
}
.w32-tray-flyout[data-w32-os="win10"] .w32-qs-toggle {
	border-radius: 0;
	min-height: 46px;
	padding: 6px 7px;
	font-size: 10px;
}
.w32-qs-toggle.w32-qs-on {
	background: #0067c0;
	border-color: #0067c0;
	color: #ffffff;
}
.w32-qs-slider-row {
	display: flex;
	align-items: center;
	gap: 10px;
	font-size: 11px;
}
.w32-qs-slider-row input[type="range"] {
	flex: 1;
	accent-color: #0078d7;
}
.w32-qs-ftr {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding-top: 8px;
	border-top: 1px solid rgba(128, 128, 128, 0.22);
	font-size: 11px;
}
.w32-qs-ftr button {
	padding: 4px 10px;
	border: 1px solid rgba(128, 128, 128, 0.28);
	border-radius: 4px;
	background: rgba(128, 128, 128, 0.14);
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.w32-qs-ftr button:hover {
	background: #0078d7;
	border-color: #0078d7;
	color: #ffffff;
}
.w32-window.w32-shell-popup {
	z-index: 9500;
}
.w32-window.w32-embedded-primary {
	position: relative;
	left: 0 !important;
	top: 0 !important;
	width: 100%;
	height: 100%;
	border: none;
	box-shadow: none;
	padding: 0;
	background: var(--w32-face);
	z-index: 1;
}
.w32-window.w32-embedded-secondary {
	position: absolute;
	background: var(--w32-face);
	border: 1px solid var(--vgtk-color-borders, var(--gtk-borders, #2b2e39));
	border-radius: var(--xfwm-frame-radius-tl, 6px) var(--xfwm-frame-radius-tr, 6px) var(--xfwm-frame-radius-br, 3px) var(--xfwm-frame-radius-bl, 3px);
	box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
	padding: 0;
	overflow: hidden;
	max-width: calc(100% - 8px);
	max-height: calc(100% - 8px);
}
.w32-window.w32-embedded-secondary > .w32-vo-titlebar {
	height: 30px;
	min-height: 30px;
	width: 100%;
	background: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #2f343f));
	border-bottom: 1px solid var(--vgtk-color-borders, var(--gtk-borders, rgba(0, 0, 0, 0.28)));
	color: var(--xfwm-frame-color-active, var(--vgtk-color-theme_fg_color, #ffffff));
	font-family: var(--xfwm-title-family, var(--vgtk-font-family, 'Open Sans', sans-serif));
	font-size: var(--xfwm-title-size, 13px);
	font-weight: var(--xfwm-title-weight, 600);
	font-style: var(--xfwm-title-style, normal);
	text-shadow: var(--xfwm-frame-shadow-active, none);
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 0 8px 0 10px;
	margin: 0;
	gap: 8px;
	cursor: var(--vo-cursor-default, default);
	touch-action: none;
	flex-shrink: 0;
}
.w32-window.w32-embedded-secondary.w32-inactive > .w32-vo-titlebar {
	color: var(--xfwm-frame-color-inactive, #b8bfc9);
	text-shadow: var(--xfwm-frame-shadow-inactive, none);
	opacity: 0.9;
}
.w32-window.w32-embedded-secondary > .w32-vo-titlebar > .w32-title-text {
	font-family: inherit;
	font-size: inherit;
	font-weight: inherit;
	line-height: 20px;
	pointer-events: none;
}
.w32-window.w32-embedded-secondary > .w32-vo-titlebar > .w32-vo-controls {
	position: static;
	transform: none;
	display: flex;
	align-items: center;
	gap: 3px;
	height: 18px;
	flex-shrink: 0;
}
.w32-window.w32-embedded-secondary > .w32-client {
	max-width: 100%;
	max-height: calc(100% - 30px);
	overflow: auto;
}
.w32-window.w32-embedded-secondary.w32-borderless {
	max-width: 100%;
	max-height: 100%;
}
.w32-window.w32-embedded-secondary.w32-borderless > .w32-client {
	max-height: 100%;
	overflow: hidden;
}
.w32-window.w32-embedded-primary > .w32-menubar {
	width: 100%;
	flex-shrink: 0;
}
.w32-window.w32-embedded-primary > .w32-client {
	flex: 1;
	width: 100% !important;
	height: auto !important;
	min-height: 0;
	overflow: hidden;
}
.w32-window.w32-embedded-primary.w32-pure-canvas {
	background: #000000;
}
.w32-window.w32-embedded-primary.w32-pure-canvas > .w32-client {
	background: #000000;
	overflow: hidden;
	display: flex;
	align-items: center;
	justify-content: center;
}
.w32-window[data-w32-class^="Qt5"],
.w32-window[data-w32-class^="Qt5"] > .w32-client,
.w32-window.w32-embedded-primary.w32-pure-canvas[data-w32-class^="Qt5"],
.w32-window.w32-embedded-primary.w32-pure-canvas[data-w32-class^="Qt5"] > .w32-client {
	background: var(--w32-studio-bg, var(--studio-bg, #ffffff));
}
.w32-window.w32-embedded-primary.w32-pure-canvas > .w32-client > .w32-gdi-canvas {
	position: static;
	object-fit: contain;
}
.w32-window.w32-embedded-primary.w32-pure-canvas > .w32-client > .w32-gdi-canvas,
.w32-window.w32-external-secondary > .w32-client > .w32-gdi-canvas,
.w32-snap-flush {
	width: 100% !important;
	height: 100% !important;
}
.w32-window.w32-borderless {
	border: none;
	border-radius: 0;
	box-shadow: none;
	padding: 0;
}
.w32-window.w32-layered,
.w32-window.w32-layered > .w32-client {
	background: transparent !important;
	border: none;
	border-radius: 0;
	box-shadow: none;
}
.w32-titlebar {
	height: 18px;
	min-height: 18px;
	background: linear-gradient(90deg, var(--w32-title-a) 0%, var(--w32-title-b) 100%);
	color: #ffffff;
	font-size: 11px;
	font-weight: 700;
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 0 2px 0 4px;
	margin-bottom: 1px;
	cursor: default;
	gap: 4px;
}
.w32-window.w32-inactive .w32-titlebar {
	background: linear-gradient(90deg, var(--w32-title-inactive-a) 0%, var(--w32-title-inactive-b) 100%);
	color: #d4d0c8;
}
.w32-title-text {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	flex: 1;
	min-width: 0;
	line-height: 16px;
}
.w32-caption-btns {
	display: flex;
	gap: 0;
	align-items: center;
}
.w32-caption-btn-close {
	margin-left: 2px;
}
.w32-caption-btn {
	width: 16px;
	height: 14px;
	padding: 0;
	margin: 0;
	background: var(--w32-face);
	color: #000000;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset -1px -1px 0 var(--w32-shadow), inset 1px 1px 0 var(--w32-hilight);
	cursor: default;
	outline: none;
}
.w32-caption-btn:focus,
.w32-caption-btn:focus-visible {
	outline: none;
}
.w32-caption-btn svg {
	width: 9px;
	height: 9px;
	display: block;
	image-rendering: pixelated;
	shape-rendering: crispEdges;
	pointer-events: none;
}
.w32-caption-btn:active {
	border-top: 1px solid var(--w32-dkshadow);
	border-left: 1px solid var(--w32-dkshadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-shadow);
	padding-top: 1px;
	padding-left: 1px;
}
.w32-menubar {
	position: relative;
	height: 19px;
	min-height: 19px;
	background: var(--w32-face);
	border-bottom: 1px solid var(--w32-shadow);
	box-shadow: inset 0 -1px 0 var(--w32-light);
	display: flex;
	align-items: center;
	padding: 0 2px 1px 2px;
	gap: 0;
	z-index: 50;
	overflow: visible;
}
.w32-menu-top {
	position: relative;
	display: inline-flex;
	align-items: center;
	height: 17px;
	padding: 0 5px 1px 5px;
	font-size: 11px;
	line-height: 16px;
	color: #000000;
	cursor: default;
	white-space: nowrap;
}
.w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-menu-top:hover:not(.w32-disabled),
.w32-menu-top.w32-open {
	background: var(--w32-sel-bg);
	color: var(--w32-sel-fg);
}
.w32-menu-top.w32-disabled {
	color: var(--w32-shadow);
	text-shadow: 1px 1px 0 var(--w32-light);
}
.w32-menu-popup {
	position: absolute;
	top: 100%;
	left: 0;
	min-width: 150px;
	background: var(--w32-face);
	border-top: 1px solid var(--w32-hilight);
	border-left: 1px solid var(--w32-hilight);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset 1px 1px 0 var(--w32-light), inset -1px -1px 0 var(--w32-shadow), 2px 2px 0 rgba(0, 0, 0, 0.25);
	padding: 2px;
	z-index: 120;
	display: none;
}
.w32-menu-top.w32-open > .w32-menu-popup {
	display: block;
}
.w32-menu-item {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 16px;
	min-height: 16px;
	padding: 1px 14px 1px 2px;
	font-size: 11px;
	line-height: 14px;
	color: #000000;
	white-space: nowrap;
	cursor: default;
}
.w32-menu-item-left {
	display: inline-flex;
	align-items: center;
}
.w32-menu-accel {
	margin-left: auto;
	padding-left: 12px;
	font-size: 11px;
	opacity: 0.85;
}
.w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-menu-item:hover:not(.w32-disabled) {
	background: var(--w32-sel-bg);
	color: var(--w32-sel-fg);
}
.w32-menu-item.w32-disabled {
	color: var(--w32-shadow);
	text-shadow: 1px 1px 0 var(--w32-light);
}
.w32-menu-subpopup {
	position: absolute;
	top: -2px;
	left: 100%;
	min-width: 140px;
	background: var(--w32-face);
	border-top: 1px solid var(--w32-hilight);
	border-left: 1px solid var(--w32-hilight);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset 1px 1px 0 var(--w32-light), inset -1px -1px 0 var(--w32-shadow), 2px 2px 0 rgba(0, 0, 0, 0.25);
	padding: 2px;
	z-index: 130;
	display: none;
}
.w32-menu-item.w32-kbd-hot:not(.w32-disabled) > .w32-menu-subpopup,
.w32-menu-item:hover:not(.w32-disabled) > .w32-menu-subpopup {
	display: block;
}
.w32-menu-arrow {
	margin-left: 8px;
	font-size: 9px;
}
.w32-menu-check {
	display: inline-block;
	width: 18px;
	text-align: center;
	font-weight: 700;
}
.w32-menu-sep {
	height: 2px;
	margin: 3px 2px;
	border-top: 1px solid var(--w32-shadow);
	border-bottom: 1px solid var(--w32-light);
}
.w32-client {
	position: relative;
	background: var(--w32-face);
	overflow: hidden;
	contain: layout style paint;
}
.w32-gdi-canvas {
	position: absolute;
	left: 0;
	top: 0;
	z-index: 0;
	display: block;
	image-rendering: pixelated;
	image-rendering: crisp-edges;
}
.w32-controls-layer {
	position: absolute;
	left: 0;
	top: 0;
	right: 0;
	bottom: 0;
	z-index: 1;
	pointer-events: none;
	contain: layout style paint;
}
.w32-ctrl {
	position: absolute;
	pointer-events: auto;
	font-size: 11px;
	line-height: 1.2;
	margin: 0;
	color-scheme: light;
	outline: none;
}
.w32-ctrl:focus,
.w32-ctrl:focus-visible {
	outline: none;
}
.w32-btn {
	background: var(--w32-face);
	color: #000000;
	color-scheme: light;
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset 1px 1px 0 var(--w32-hilight), inset -1px -1px 0 var(--w32-shadow);
	padding: 0 2px;
	text-align: center;
	cursor: default;
	overflow: hidden;
	white-space: nowrap;
	outline: none;
}
.w32-btn.w32-btn-default {
	outline: 1px solid #000000;
	outline-offset: -1px;
}
.w32-btn:focus,
.w32-btn:focus-visible {
	outline: none;
}
.w32-btn.w32-btn-default:focus,
.w32-btn.w32-btn-default:focus-visible {
	outline: 1px solid #000000;
	outline-offset: -1px;
}
.w32-btn:focus-visible::after,
.w32-btn:focus::after {
	content: '';
	position: absolute;
	inset: 3px;
	border: 1px dotted #000000;
	pointer-events: none;
}
.w32-btn:active:not(:disabled) {
	border-top: 1px solid var(--w32-dkshadow);
	border-left: 1px solid var(--w32-dkshadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-shadow);
	padding: 1px 1px 0 3px;
}
.w32-btn:disabled {
	color: #808080;
	text-shadow: 1px 1px 0 #ffffff;
}
.w32-check-label {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	color: #000000;
	cursor: default;
	white-space: nowrap;
	overflow: hidden;
}
.w32-check-label input {
	margin: 0;
	width: 13px;
	height: 13px;
	vertical-align: middle;
	flex-shrink: 0;
	accent-color: var(--w32-title-a);
	color-scheme: light;
	outline: none;
}
.w32-check-label input:focus,
.w32-check-label input:focus-visible {
	outline: none;
}
.w32-check-label:focus-within > span {
	outline: 1px dotted #000000;
	outline-offset: 1px;
}
.w32-check-label:has(input:disabled) {
	color: #808080;
	text-shadow: 1px 1px 0 #ffffff;
}
.w32-groupbox {
	border: 1px solid var(--w32-shadow);
	box-shadow: inset 1px 1px 0 var(--w32-light), 1px 1px 0 var(--w32-light);
	padding: 4px;
	margin: 0;
	min-width: 0;
	min-inline-size: 0;
	background: transparent;
	pointer-events: none;
}
.w32-groupbox > legend {
	padding: 0 4px;
	margin-left: 4px;
	max-width: calc(100% - 12px);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	font-size: 11px;
	line-height: 13px;
	color: #000000;
	background: var(--w32-face);
	position: relative;
	z-index: 1;
}
.w32-edit {
	background: #ffffff;
	color: #000000;
	color-scheme: light;
	appearance: none;
	-webkit-appearance: none;
	border-radius: 0;
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-dkshadow), inset -1px -1px 0 var(--w32-face);
	padding: 2px 3px;
	outline: none;
	user-select: text;
	resize: none;
}
.w32-edit:read-only {
	background: var(--w32-face);
}
.w32-edit.w32-edit-borderless {
	background: transparent;
	border: none !important;
	box-shadow: none !important;
	padding: 0 2px !important;
}
.w32-static {
	color: #000000;
	overflow: hidden;
	white-space: pre-wrap;
	overflow-wrap: break-word;
	pointer-events: none;
}
.w32-static.w32-static-nowrap {
	white-space: pre;
}
.w32-static.w32-static-centerimage {
	display: flex;
	align-items: center;
}
.w32-static.w32-sunken {
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	padding: 1px 3px;
}
.w32-static.w32-bordered {
	border: 1px solid #000000;
	padding: 1px 3px;
}
.w32-static.w32-etched-horz {
	height: 2px !important;
	border-top: 1px solid #aca899;
	border-bottom: 1px solid #ffffff;
	background: transparent;
	overflow: visible;
}
.w32-static.w32-etched-vert {
	width: 2px !important;
	border-left: 1px solid #aca899;
	border-right: 1px solid #ffffff;
	background: transparent;
	overflow: visible;
}
.w32-static.w32-etched-frame {
	border: 1px solid var(--w32-shadow);
	box-shadow: inset 1px 1px 0 var(--w32-light), 1px 1px 0 var(--w32-light);
	background: transparent;
}
.w32-static.w32-static-icon-host {
	display: flex;
	align-items: center;
	justify-content: center;
	overflow: visible;
}
.w32-static-icon {
	max-width: 100%;
	max-height: 100%;
	width: 32px;
	height: 32px;
	object-fit: contain;
	image-rendering: pixelated;
	display: block;
}
.w32-static.w32-static-bitmap-host {
	display: flex;
	align-items: center;
	justify-content: center;
	overflow: hidden;
}
.w32-static-bitmap {
	width: 100%;
	height: 100%;
	object-fit: contain;
	image-rendering: auto;
	display: block;
}
.w32-static.w32-syslink {
	pointer-events: auto;
}
.w32-link {
	color: #0000ee;
	text-decoration: underline;
	cursor: pointer;
	pointer-events: auto;
}
.w32-link:hover {
	color: #0000cc;
}
.w32-window.w32-shell-about {
	--w32-face: #d4d0c8;
	--w32-light: #ffffff;
	--w32-hilight: #dfdfdf;
	--w32-shadow: #808080;
	--w32-dkshadow: #404040;
}
.w32-window.w32-shell-about > .w32-client {
	background: #d4d0c8;
	overflow: hidden;
}
.w32-window.w32-shell-about > .w32-client > .w32-gdi-canvas {
	display: none;
}
.w32-shell-about-banner {
	position: absolute;
	left: 0;
	right: 0;
	top: 0;
	width: 100%;
	height: 77px;
	line-height: 0;
	overflow: hidden;
	pointer-events: none;
	z-index: 1;
	background: linear-gradient(90deg, #5d84d1 0%, #6e94e0 55%, #5b82cf 100%);
}
.w32-shell-about-banner-img {
	display: block;
	width: 100%;
	height: 77px;
	object-fit: fill;
	user-select: none;
}
.w32-window.w32-shell-about[data-w32-os="win7"] .w32-shell-about-banner,
.w32-window.w32-shell-about[data-w32-os="win81"] .w32-shell-about-banner,
.w32-window.w32-shell-about[data-w32-os="win10"] .w32-shell-about-banner,
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-shell-about-banner {
	background: #f0f0f0;
	border-bottom: 1px solid #dcdcdc;
	box-sizing: border-box;
	padding: 8px 18px 6px 18px;
}
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-shell-about-banner {
	background: #f3f3f3;
	border-bottom: 1px solid #e0e0e0;
}
.w32-window.w32-shell-about[data-w32-os="win7"] .w32-shell-about-banner-img,
.w32-window.w32-shell-about[data-w32-os="win81"] .w32-shell-about-banner-img,
.w32-window.w32-shell-about[data-w32-os="win10"] .w32-shell-about-banner-img,
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-shell-about-banner-img {
	width: 100%;
	height: 100%;
	object-fit: contain;
	object-position: center center;
}
.w32-window.w32-shell-about .w32-static {
	font-family: "Tahoma", "MS Sans Serif", "Noto Sans", sans-serif;
	font-size: 11px;
	line-height: 1.35;
	color: #000000;
}
.w32-window.w32-shell-about .w32-static.w32-etched-horz {
	border-top: 1px solid #808080;
	border-bottom: 1px solid #ffffff;
}
.w32-window.w32-shell-about .w32-btn {
	font-family: "Tahoma", "MS Sans Serif", "Noto Sans", sans-serif;
	font-size: 11px;
	background: #d4d0c8;
	color: #000000;
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #404040;
	border-bottom: 1px solid #404040;
	border-radius: 0;
	box-shadow: inset -1px -1px 0 #808080;
	cursor: default;
}
.w32-window.w32-shell-about .w32-btn:active:not(:disabled) {
	border-top: 1px solid #404040;
	border-left: 1px solid #404040;
	border-right: 1px solid #ffffff;
	border-bottom: 1px solid #ffffff;
	box-shadow: inset 1px 1px 0 #808080;
	padding: 1px 1px 0 3px;
}
.w32-listbox,
.w32-combobox {
	background: #ffffff;
	color: #000000;
	color-scheme: light;
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-dkshadow), inset -1px -1px 0 var(--w32-face);
	outline: none;
	padding: 1px;
}
.w32-statusbar {
	background: var(--w32-face);
	border-top: 1px solid var(--w32-shadow);
	display: flex;
	align-items: center;
	min-height: 20px;
	padding: 1px 3px;
	gap: 3px;
}
.w32-statusbar-pane {
	flex: 1;
	height: 100%;
	min-height: 16px;
	display: flex;
	align-items: center;
	padding: 0 4px;
	font-size: 11px;
	line-height: 15px;
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.w32-statusbar-grip {
	width: 12px;
	height: 12px;
	background: repeating-linear-gradient(
		-45deg,
		transparent 0px,
		transparent 2px,
		var(--w32-shadow) 2px,
		var(--w32-shadow) 3px,
		var(--w32-light) 3px,
		var(--w32-light) 4px
	);
}
.w32-progress {
	min-height: 15px;
	background: var(--w32-face);
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	padding: 1px;
	overflow: hidden;
	box-sizing: border-box;
}
.w32-progress-fill {
	height: 100%;
	width: 0%;
	background: linear-gradient(180deg, #5be468 0%, #28c139 45%, #1ea62e 55%, #37d247 100%);
	transition: width 40ms linear;
}
.w32-desktop[data-win-theme="classic"] .w32-progress-fill {
	background: repeating-linear-gradient(90deg, #000080 0px, #000080 8px, transparent 8px, transparent 10px);
}
.w32-updown {
	display: flex;
	flex-direction: column;
	background: var(--w32-face);
	box-sizing: border-box;
}
.w32-updown-btn {
	flex: 1;
	padding: 0;
	margin: 0;
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	background: var(--w32-face);
	color: #000000;
	font-size: 7px;
	line-height: 1;
	display: flex;
	align-items: center;
	justify-content: center;
	cursor: default;
	user-select: none;
}
.w32-updown-btn:active {
	border-top-color: var(--w32-dkshadow);
	border-left-color: var(--w32-dkshadow);
	border-right-color: var(--w32-light);
	border-bottom-color: var(--w32-light);
}
.w32-header {
	display: flex;
	align-items: stretch;
	background: var(--w32-face);
	border-bottom: 1px solid var(--w32-shadow);
	overflow: hidden;
	box-sizing: border-box;
}
.w32-header-item {
	padding: 2px 6px;
	font-size: 11px;
	color: #000000;
	border-right: 1px solid var(--w32-shadow);
	box-shadow: inset 1px 1px 0 var(--w32-light), inset -1px 0 0 var(--w32-light);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	flex-shrink: 0;
}

/* =========================================================================
   Pixel-perfect Windows scrollbars (Luna Blue, Classic, Aero, Fluent 10, Mica 11)
   Applies to both .w32-scrollbar controls and native scrollable Win32 elements
   ========================================================================= */
.w32-scrollbar {
	display: flex;
	flex-direction: row;
	align-items: stretch;
	box-sizing: border-box;
	user-select: none;
	touch-action: none;
	background: linear-gradient(180deg, #f3f1ec 0%, #fdfdfb 100%);
}
.w32-scrollbar.w32-sb-vert {
	flex-direction: column;
	background: linear-gradient(90deg, #f3f1ec 0%, #fdfdfb 100%);
}
.w32-sb-btn {
	width: 17px;
	height: 17px;
	flex-shrink: 0;
	padding: 0;
	margin: 0;
	border: 1px solid #88ace8;
	border-radius: 2px;
	background: linear-gradient(180deg, #dae7fd 0%, #c1d5f8 48%, #a0c2f7 100%);
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.85);
	display: flex;
	align-items: center;
	justify-content: center;
	cursor: default;
	position: relative;
}
.w32-sb-btn:hover {
	background: linear-gradient(180deg, #edf4ff 0%, #d5e6fe 50%, #b8d3fb 100%);
}
.w32-sb-btn:active,
.w32-sb-btn.w32-sb-pressed {
	background: linear-gradient(180deg, #88b0f0 0%, #a2c3f6 100%);
}
.w32-sb-btn::after {
	content: '';
	width: 0;
	height: 0;
	display: block;
}
.w32-sb-vert .w32-sb-dec::after {
	border-left: 4px solid transparent;
	border-right: 4px solid transparent;
	border-bottom: 5px solid #4d6185;
}
.w32-sb-vert .w32-sb-inc::after {
	border-left: 4px solid transparent;
	border-right: 4px solid transparent;
	border-top: 5px solid #4d6185;
}
.w32-sb-horz .w32-sb-dec::after {
	border-top: 4px solid transparent;
	border-bottom: 4px solid transparent;
	border-right: 5px solid #4d6185;
}
.w32-sb-horz .w32-sb-inc::after {
	border-top: 4px solid transparent;
	border-bottom: 4px solid transparent;
	border-left: 5px solid #4d6185;
}
.w32-sb-track {
	flex: 1;
	position: relative;
	min-width: 0;
	min-height: 0;
}
/* the part of the track between the thumb and a held page click: classic draws it in
   COLOR_3DDKSHADOW, themed scrollbars in the pressed track color */
.w32-sb-track-press {
	position: absolute;
	display: none;
	pointer-events: none;
	background: rgba(77, 97, 133, 0.35);
}
.w32-sb-track-press.w32-sb-pressed {
	display: block;
}
.w32-desktop[data-win-theme="classic"] .w32-sb-track-press {
	background: #000000;
}
.w32-desktop[data-win-theme="fluent10"] .w32-sb-track-press,
.w32-desktop[data-win-theme="mica11"] .w32-sb-track-press {
	background: rgba(0, 0, 0, 0.18);
}
.w32-sb-thumb {
	position: absolute;
	box-sizing: border-box;
	border: 1px solid #88ace8;
	border-radius: 2px;
	background-color: #b4cdf8;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%236c8ec9' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23eef5ff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #d7e5fd 0%, #c1d5f8 45%, #a0c2f7 100%);
	background-repeat: no-repeat, no-repeat;
	background-position: center, center;
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.8);
}
.w32-sb-horz .w32-sb-thumb {
	top: 0;
	bottom: 0;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M2 1v7M5 1v7M8 1v7' stroke='%236c8ec9' stroke-width='1'/%3E%3Cpath d='M1 1v7M4 1v7M7 1v7' stroke='%23eef5ff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(180deg, #d7e5fd 0%, #c1d5f8 45%, #a0c2f7 100%);
}
.w32-sb-vert .w32-sb-thumb {
	left: 0;
	right: 0;
}
.w32-sb-thumb:hover {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%235b7db8' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23ffffff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #e7f0ff 0%, #d5e6fe 45%, #b5d2fc 100%);
}
.w32-sb-thumb:active,
.w32-sb-thumb.w32-sb-pressed {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%234d6185' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23d5e6fe' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #88b0f0 0%, #a0c2f7 100%);
}
.w32-scrollbar.w32-sb-disabled {
	opacity: 0.55;
	pointer-events: none;
}

/* Classic 95/98/2000 scrollbar controls */
.w32-desktop[data-win-theme="classic"] .w32-scrollbar {
	background:
		repeating-conic-gradient(#d4d0c8 0% 25%, #ffffff 0% 50%) 0 0 / 2px 2px;
}
.w32-desktop[data-win-theme="classic"] .w32-sb-btn {
	width: 16px;
	height: 16px;
	border-radius: 0;
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #404040;
	border-bottom: 1px solid #404040;
	background: #d4d0c8;
	box-shadow: inset -1px -1px 0 #808080, inset 1px 1px 0 #dfdfdf;
}
.w32-desktop[data-win-theme="classic"] .w32-sb-btn:active,
.w32-desktop[data-win-theme="classic"] .w32-sb-btn.w32-sb-pressed {
	border: 1px solid #808080;
	box-shadow: none;
}
.w32-desktop[data-win-theme="classic"] .w32-sb-vert .w32-sb-dec::after { border-bottom-color: #000000; }
.w32-desktop[data-win-theme="classic"] .w32-sb-vert .w32-sb-inc::after { border-top-color: #000000; }
.w32-desktop[data-win-theme="classic"] .w32-sb-horz .w32-sb-dec::after { border-right-color: #000000; }
.w32-desktop[data-win-theme="classic"] .w32-sb-horz .w32-sb-inc::after { border-left-color: #000000; }
.w32-desktop[data-win-theme="classic"] .w32-sb-thumb {
	border-radius: 0;
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #404040;
	border-bottom: 1px solid #404040;
	background: #d4d0c8;
	box-shadow: inset -1px -1px 0 #808080, inset 1px 1px 0 #dfdfdf;
}

/* Windows 7 Aero scrollbar controls */
.w32-desktop[data-win-theme="aero"] .w32-scrollbar {
	background: linear-gradient(90deg, #e7e7e7 0%, #f5f5f5 100%);
}
.w32-desktop[data-win-theme="aero"] .w32-sb-btn {
	border: 1px solid #a7a7a7;
	border-radius: 2px;
	background: linear-gradient(180deg, #f7f7f7 0%, #e5e5e5 50%, #d3d3d3 51%, #e2e2e2 100%);
}
.w32-desktop[data-win-theme="aero"] .w32-sb-btn:hover {
	border-color: #3c7fb1;
	background: linear-gradient(180deg, #eaf6fd 0%, #d9f0fc 50%, #bee6fd 51%, #a7d9f5 100%);
}
.w32-desktop[data-win-theme="aero"] .w32-sb-thumb {
	border: 1px solid #9b9b9b;
	border-radius: 2px;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%23787878' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23ffffff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #f3f3f3 0%, #e2e2e2 49%, #d1d1d1 50%, #dfdfdf 100%);
}
.w32-desktop[data-win-theme="aero"] .w32-sb-thumb:hover {
	border-color: #3c7fb1;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%233c7fb1' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23ffffff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #e1f2fb 0%, #c8e9fa 49%, #a7d9f5 50%, #bee6fd 100%);
}

/* Windows 8.1/10 Fluent scrollbar controls */
.w32-desktop[data-win-theme="fluent10"] .w32-scrollbar {
	background: #f0f0f0;
}
.w32-desktop[data-win-theme="fluent10"] .w32-sb-btn {
	border: none;
	border-radius: 0;
	box-shadow: none;
	background: #f0f0f0;
}
.w32-desktop[data-win-theme="fluent10"] .w32-sb-btn:hover { background: #dadada; }
.w32-desktop[data-win-theme="fluent10"] .w32-sb-btn:active,
.w32-desktop[data-win-theme="fluent10"] .w32-sb-btn.w32-sb-pressed { background: #606060; }
.w32-desktop[data-win-theme="fluent10"] .w32-sb-thumb {
	border: none;
	border-radius: 0;
	box-shadow: none;
	background: #cdcdcd;
}
.w32-desktop[data-win-theme="fluent10"] .w32-sb-thumb:hover { background: #a6a6a6; }
.w32-desktop[data-win-theme="fluent10"] .w32-sb-thumb:active,
.w32-desktop[data-win-theme="fluent10"] .w32-sb-thumb.w32-sb-pressed { background: #606060; }

/* Windows 11 Mica scrollbar controls */
.w32-desktop[data-win-theme="mica11"] .w32-scrollbar {
	background: transparent;
	padding: 2px;
}
.w32-desktop[data-win-theme="mica11"] .w32-sb-btn {
	width: 12px;
	height: 12px;
	border: none;
	box-shadow: none;
	background: transparent;
	opacity: 0;
	transition: opacity 120ms ease;
}
.w32-desktop[data-win-theme="mica11"] .w32-scrollbar:hover .w32-sb-btn {
	opacity: 0.75;
}
.w32-desktop[data-win-theme="mica11"] .w32-sb-thumb {
	border: none;
	border-radius: 6px;
	box-shadow: none;
	background: rgba(96, 96, 96, 0.55);
}
.w32-desktop[data-win-theme="mica11"] .w32-sb-thumb:hover {
	background: rgba(96, 96, 96, 0.8);
}

/* Native scrollable elements: XP Luna Blue (default) */
.w32-desktop .w32-textarea::-webkit-scrollbar,
.w32-desktop .w32-listbox::-webkit-scrollbar,
.w32-desktop .w32-treeview::-webkit-scrollbar,
.w32-desktop .w32-listview::-webkit-scrollbar,
.w32-desktop .w32-lv-body::-webkit-scrollbar,
.w32-desktop .w32-window::-webkit-scrollbar,
.w32-desktop .w32-client::-webkit-scrollbar {
	width: 17px;
	height: 17px;
	background: linear-gradient(90deg, #f3f1ec 0%, #fdfdfb 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-track,
.w32-desktop .w32-listbox::-webkit-scrollbar-track,
.w32-desktop .w32-treeview::-webkit-scrollbar-track,
.w32-desktop .w32-listview::-webkit-scrollbar-track,
.w32-desktop .w32-lv-body::-webkit-scrollbar-track,
.w32-desktop .w32-window::-webkit-scrollbar-track,
.w32-desktop .w32-client::-webkit-scrollbar-track {
	background: linear-gradient(90deg, #f3f1ec 0%, #fdfdfb 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-thumb,
.w32-desktop .w32-listbox::-webkit-scrollbar-thumb,
.w32-desktop .w32-treeview::-webkit-scrollbar-thumb,
.w32-desktop .w32-listview::-webkit-scrollbar-thumb,
.w32-desktop .w32-lv-body::-webkit-scrollbar-thumb,
.w32-desktop .w32-window::-webkit-scrollbar-thumb,
.w32-desktop .w32-client::-webkit-scrollbar-thumb {
	border: 1px solid #88ace8;
	border-radius: 2px;
	background-color: #b4cdf8;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%236c8ec9' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23eef5ff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #d7e5fd 0%, #c1d5f8 45%, #a0c2f7 100%);
	background-repeat: no-repeat, no-repeat;
	background-position: center, center;
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.8);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-thumb:hover,
.w32-desktop .w32-listbox::-webkit-scrollbar-thumb:hover,
.w32-desktop .w32-treeview::-webkit-scrollbar-thumb:hover,
.w32-desktop .w32-listview::-webkit-scrollbar-thumb:hover,
.w32-desktop .w32-lv-body::-webkit-scrollbar-thumb:hover,
.w32-desktop .w32-window::-webkit-scrollbar-thumb:hover,
.w32-desktop .w32-client::-webkit-scrollbar-thumb:hover {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%235b7db8' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23ffffff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #e7f0ff 0%, #d5e6fe 45%, #b5d2fc 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-thumb:active,
.w32-desktop .w32-listbox::-webkit-scrollbar-thumb:active,
.w32-desktop .w32-treeview::-webkit-scrollbar-thumb:active,
.w32-desktop .w32-listview::-webkit-scrollbar-thumb:active,
.w32-desktop .w32-lv-body::-webkit-scrollbar-thumb:active,
.w32-desktop .w32-window::-webkit-scrollbar-thumb:active,
.w32-desktop .w32-client::-webkit-scrollbar-thumb:active {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%234d6185' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23d5e6fe' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #88b0f0 0%, #a0c2f7 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-button,
.w32-desktop .w32-listbox::-webkit-scrollbar-button,
.w32-desktop .w32-treeview::-webkit-scrollbar-button,
.w32-desktop .w32-listview::-webkit-scrollbar-button,
.w32-desktop .w32-lv-body::-webkit-scrollbar-button,
.w32-desktop .w32-window::-webkit-scrollbar-button,
.w32-desktop .w32-client::-webkit-scrollbar-button {
	width: 17px;
	height: 17px;
	border: 1px solid #88ace8;
	border-radius: 2px;
	background-color: #c1d5f8;
	background-repeat: no-repeat;
	background-position: center;
}
.w32-desktop .w32-textarea::-webkit-scrollbar-button:vertical:decrement,
.w32-desktop .w32-listbox::-webkit-scrollbar-button:vertical:decrement,
.w32-desktop .w32-treeview::-webkit-scrollbar-button:vertical:decrement,
.w32-desktop .w32-listview::-webkit-scrollbar-button:vertical:decrement,
.w32-desktop .w32-lv-body::-webkit-scrollbar-button:vertical:decrement,
.w32-desktop .w32-window::-webkit-scrollbar-button:vertical:decrement,
.w32-desktop .w32-client::-webkit-scrollbar-button:vertical:decrement {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='6'%3E%3Cpath d='M4.5 1L8.5 5H0.5z' fill='%234d6185'/%3E%3C/svg%3E"),
		linear-gradient(180deg, #dae7fd 0%, #c1d5f8 50%, #a0c2f7 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-button:vertical:increment,
.w32-desktop .w32-listbox::-webkit-scrollbar-button:vertical:increment,
.w32-desktop .w32-treeview::-webkit-scrollbar-button:vertical:increment,
.w32-desktop .w32-listview::-webkit-scrollbar-button:vertical:increment,
.w32-desktop .w32-lv-body::-webkit-scrollbar-button:vertical:increment,
.w32-desktop .w32-window::-webkit-scrollbar-button:vertical:increment,
.w32-desktop .w32-client::-webkit-scrollbar-button:vertical:increment {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='6'%3E%3Cpath d='M0.5 1h8L4.5 5z' fill='%234d6185'/%3E%3C/svg%3E"),
		linear-gradient(180deg, #dae7fd 0%, #c1d5f8 50%, #a0c2f7 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-button:horizontal:decrement,
.w32-desktop .w32-listbox::-webkit-scrollbar-button:horizontal:decrement,
.w32-desktop .w32-treeview::-webkit-scrollbar-button:horizontal:decrement,
.w32-desktop .w32-listview::-webkit-scrollbar-button:horizontal:decrement,
.w32-desktop .w32-lv-body::-webkit-scrollbar-button:horizontal:decrement,
.w32-desktop .w32-window::-webkit-scrollbar-button:horizontal:decrement,
.w32-desktop .w32-client::-webkit-scrollbar-button:horizontal:decrement {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='6' height='9'%3E%3Cpath d='M1 4.5L5 0.5v8z' fill='%234d6185'/%3E%3C/svg%3E"),
		linear-gradient(180deg, #dae7fd 0%, #c1d5f8 50%, #a0c2f7 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-button:horizontal:increment,
.w32-desktop .w32-listbox::-webkit-scrollbar-button:horizontal:increment,
.w32-desktop .w32-treeview::-webkit-scrollbar-button:horizontal:increment,
.w32-desktop .w32-listview::-webkit-scrollbar-button:horizontal:increment,
.w32-desktop .w32-lv-body::-webkit-scrollbar-button:horizontal:increment,
.w32-desktop .w32-window::-webkit-scrollbar-button:horizontal:increment,
.w32-desktop .w32-client::-webkit-scrollbar-button:horizontal:increment {
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='6' height='9'%3E%3Cpath d='M1 0.5l4 4-4 4z' fill='%234d6185'/%3E%3C/svg%3E"),
		linear-gradient(180deg, #dae7fd 0%, #c1d5f8 50%, #a0c2f7 100%);
}
.w32-desktop .w32-textarea::-webkit-scrollbar-corner,
.w32-desktop .w32-listbox::-webkit-scrollbar-corner,
.w32-desktop .w32-treeview::-webkit-scrollbar-corner,
.w32-desktop .w32-listview::-webkit-scrollbar-corner,
.w32-desktop .w32-lv-body::-webkit-scrollbar-corner,
.w32-desktop .w32-window::-webkit-scrollbar-corner,
.w32-desktop .w32-client::-webkit-scrollbar-corner {
	background: #f3f1ec;
}

/* Native scrollable elements: Classic 95/98/2000 */
.w32-desktop[data-win-theme="classic"] .w32-textarea::-webkit-scrollbar,
.w32-desktop[data-win-theme="classic"] .w32-listbox::-webkit-scrollbar,
.w32-desktop[data-win-theme="classic"] .w32-treeview::-webkit-scrollbar,
.w32-desktop[data-win-theme="classic"] .w32-listview::-webkit-scrollbar,
.w32-desktop[data-win-theme="classic"] .w32-lv-body::-webkit-scrollbar,
.w32-desktop[data-win-theme="classic"] .w32-window::-webkit-scrollbar,
.w32-desktop[data-win-theme="classic"] .w32-client::-webkit-scrollbar {
	width: 16px;
	height: 16px;
	background: repeating-conic-gradient(#d4d0c8 0% 25%, #ffffff 0% 50%) 0 0 / 2px 2px;
}
.w32-desktop[data-win-theme="classic"] .w32-textarea::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="classic"] .w32-listbox::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="classic"] .w32-treeview::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="classic"] .w32-listview::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="classic"] .w32-lv-body::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="classic"] .w32-window::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="classic"] .w32-client::-webkit-scrollbar-track {
	background: repeating-conic-gradient(#d4d0c8 0% 25%, #ffffff 0% 50%) 0 0 / 2px 2px;
}
.w32-desktop[data-win-theme="classic"] .w32-textarea::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="classic"] .w32-listbox::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="classic"] .w32-treeview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="classic"] .w32-listview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="classic"] .w32-lv-body::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="classic"] .w32-window::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="classic"] .w32-client::-webkit-scrollbar-thumb {
	border-radius: 0;
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #404040;
	border-bottom: 1px solid #404040;
	background: #d4d0c8;
	box-shadow: inset -1px -1px 0 #808080, inset 1px 1px 0 #dfdfdf;
}
.w32-desktop[data-win-theme="classic"] .w32-textarea::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="classic"] .w32-listbox::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="classic"] .w32-treeview::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="classic"] .w32-listview::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="classic"] .w32-lv-body::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="classic"] .w32-window::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="classic"] .w32-client::-webkit-scrollbar-button {
	width: 16px;
	height: 16px;
	border-radius: 0;
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #404040;
	border-bottom: 1px solid #404040;
	background-color: #d4d0c8;
	box-shadow: inset -1px -1px 0 #808080;
}

/* Native scrollable elements: Windows 7 Aero */
.w32-desktop[data-win-theme="aero"] .w32-textarea::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="aero"] .w32-listbox::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="aero"] .w32-treeview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="aero"] .w32-listview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="aero"] .w32-lv-body::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="aero"] .w32-window::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="aero"] .w32-client::-webkit-scrollbar-thumb {
	border: 1px solid #9b9b9b;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%23787878' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23ffffff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #f3f3f3 0%, #e2e2e2 49%, #d1d1d1 50%, #dfdfdf 100%);
}
.w32-desktop[data-win-theme="aero"] .w32-textarea::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="aero"] .w32-listbox::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="aero"] .w32-treeview::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="aero"] .w32-listview::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="aero"] .w32-lv-body::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="aero"] .w32-window::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="aero"] .w32-client::-webkit-scrollbar-thumb:hover {
	border-color: #3c7fb1;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M1 2h7M1 5h7M1 8h7' stroke='%233c7fb1' stroke-width='1'/%3E%3Cpath d='M1 1h7M1 4h7M1 7h7' stroke='%23ffffff' stroke-width='1'/%3E%3C/svg%3E"),
		linear-gradient(90deg, #e1f2fb 0%, #c8e9fa 49%, #a7d9f5 50%, #bee6fd 100%);
}

/* Native scrollable elements: Windows 8.1/10 Fluent */
.w32-desktop[data-win-theme="fluent10"] .w32-textarea::-webkit-scrollbar,
.w32-desktop[data-win-theme="fluent10"] .w32-listbox::-webkit-scrollbar,
.w32-desktop[data-win-theme="fluent10"] .w32-treeview::-webkit-scrollbar,
.w32-desktop[data-win-theme="fluent10"] .w32-listview::-webkit-scrollbar,
.w32-desktop[data-win-theme="fluent10"] .w32-lv-body::-webkit-scrollbar,
.w32-desktop[data-win-theme="fluent10"] .w32-window::-webkit-scrollbar,
.w32-desktop[data-win-theme="fluent10"] .w32-client::-webkit-scrollbar {
	width: 17px;
	height: 17px;
	background: #f0f0f0;
}
.w32-desktop[data-win-theme="fluent10"] .w32-textarea::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="fluent10"] .w32-listbox::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="fluent10"] .w32-treeview::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="fluent10"] .w32-listview::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="fluent10"] .w32-lv-body::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="fluent10"] .w32-window::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="fluent10"] .w32-client::-webkit-scrollbar-track {
	background: #f0f0f0;
}
.w32-desktop[data-win-theme="fluent10"] .w32-textarea::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="fluent10"] .w32-listbox::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="fluent10"] .w32-treeview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="fluent10"] .w32-listview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="fluent10"] .w32-lv-body::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="fluent10"] .w32-window::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="fluent10"] .w32-client::-webkit-scrollbar-thumb {
	border: none;
	border-radius: 0;
	box-shadow: none;
	background: #cdcdcd;
}
.w32-desktop[data-win-theme="fluent10"] .w32-textarea::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="fluent10"] .w32-listbox::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="fluent10"] .w32-treeview::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="fluent10"] .w32-listview::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="fluent10"] .w32-lv-body::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="fluent10"] .w32-window::-webkit-scrollbar-thumb:hover,
.w32-desktop[data-win-theme="fluent10"] .w32-client::-webkit-scrollbar-thumb:hover {
	background: #a6a6a6;
}
.w32-desktop[data-win-theme="fluent10"] .w32-textarea::-webkit-scrollbar-thumb:active,
.w32-desktop[data-win-theme="fluent10"] .w32-listbox::-webkit-scrollbar-thumb:active,
.w32-desktop[data-win-theme="fluent10"] .w32-treeview::-webkit-scrollbar-thumb:active,
.w32-desktop[data-win-theme="fluent10"] .w32-listview::-webkit-scrollbar-thumb:active,
.w32-desktop[data-win-theme="fluent10"] .w32-lv-body::-webkit-scrollbar-thumb:active,
.w32-desktop[data-win-theme="fluent10"] .w32-window::-webkit-scrollbar-thumb:active,
.w32-desktop[data-win-theme="fluent10"] .w32-client::-webkit-scrollbar-thumb:active {
	background: #606060;
}
.w32-desktop[data-win-theme="fluent10"] .w32-textarea::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="fluent10"] .w32-listbox::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="fluent10"] .w32-treeview::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="fluent10"] .w32-listview::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="fluent10"] .w32-lv-body::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="fluent10"] .w32-window::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="fluent10"] .w32-client::-webkit-scrollbar-button {
	border: none;
	border-radius: 0;
	background-color: #f0f0f0;
}

/* Native scrollable elements: Windows 11 Mica */
.w32-desktop[data-win-theme="mica11"] .w32-textarea::-webkit-scrollbar,
.w32-desktop[data-win-theme="mica11"] .w32-listbox::-webkit-scrollbar,
.w32-desktop[data-win-theme="mica11"] .w32-treeview::-webkit-scrollbar,
.w32-desktop[data-win-theme="mica11"] .w32-listview::-webkit-scrollbar,
.w32-desktop[data-win-theme="mica11"] .w32-lv-body::-webkit-scrollbar,
.w32-desktop[data-win-theme="mica11"] .w32-window::-webkit-scrollbar,
.w32-desktop[data-win-theme="mica11"] .w32-client::-webkit-scrollbar {
	width: 12px;
	height: 12px;
	background: transparent;
}
.w32-desktop[data-win-theme="mica11"] .w32-textarea::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="mica11"] .w32-listbox::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="mica11"] .w32-treeview::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="mica11"] .w32-listview::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="mica11"] .w32-lv-body::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="mica11"] .w32-window::-webkit-scrollbar-track,
.w32-desktop[data-win-theme="mica11"] .w32-client::-webkit-scrollbar-track {
	background: transparent;
}
.w32-desktop[data-win-theme="mica11"] .w32-textarea::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="mica11"] .w32-listbox::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="mica11"] .w32-treeview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="mica11"] .w32-listview::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="mica11"] .w32-lv-body::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="mica11"] .w32-window::-webkit-scrollbar-thumb,
.w32-desktop[data-win-theme="mica11"] .w32-client::-webkit-scrollbar-thumb {
	border: 3px solid transparent;
	border-radius: 6px;
	background-clip: padding-box;
	background-color: rgba(96, 96, 96, 0.55);
	background-image: none;
	box-shadow: none;
}
.w32-desktop[data-win-theme="mica11"] .w32-textarea::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="mica11"] .w32-listbox::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="mica11"] .w32-treeview::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="mica11"] .w32-listview::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="mica11"] .w32-lv-body::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="mica11"] .w32-window::-webkit-scrollbar-button,
.w32-desktop[data-win-theme="mica11"] .w32-client::-webkit-scrollbar-button {
	display: none;
}
.w32-tabcontrol {
	display: flex;
	flex-direction: column;
	pointer-events: none;
}
.w32-tab-strip {
	display: flex;
	align-items: flex-end;
	height: 22px;
	padding-left: 2px;
	padding-bottom: 1px;
	margin-bottom: -1px;
	gap: 1px;
	position: relative;
	z-index: 2;
	overflow: hidden;
	pointer-events: auto;
}
.w32-tab-item {
	background: var(--w32-face);
	color: #000000;
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: none;
	box-shadow: inset -1px 0 0 var(--w32-shadow);
	border-top-left-radius: 2px;
	border-top-right-radius: 2px;
	padding: 2px 8px 2px 8px;
	height: 19px;
	font-size: 11px;
	line-height: 14px;
	cursor: default;
	white-space: nowrap;
	flex-shrink: 0;
}
.w32-tab-item.w32-tab-active {
	position: relative;
	height: 21px;
	padding-bottom: 3px;
	margin-bottom: -1px;
	font-weight: 400;
	z-index: 3;
}
.w32-tab-body {
	flex: 1;
	min-height: 0;
	background: var(--w32-face);
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset 1px 1px 0 var(--w32-hilight), inset -1px -1px 0 var(--w32-shadow);
	pointer-events: none;
}
.w32-listview {
	background: #ffffff;
	color: #000000;
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-dkshadow), inset -1px -1px 0 var(--w32-face);
	display: flex;
	flex-direction: column;
	overflow: hidden;
}
.w32-lv-header {
	display: flex;
	background: var(--w32-face);
	border-bottom: 1px solid var(--w32-shadow);
	flex-shrink: 0;
	overflow: hidden;
}
.w32-lv-col {
	padding: 2px 5px;
	font-size: 11px;
	line-height: 14px;
	color: #000000;
	background: var(--w32-face);
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-shadow);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	flex-shrink: 0;
}
.w32-lv-body {
	flex: 1;
	overflow: auto;
	background: #ffffff;
}
.w32-lv-row {
	display: flex;
	align-items: center;
	min-width: 100%;
	width: max-content;
	height: 17px;
	cursor: default;
}
.w32-lv-row.w32-lv-selected {
	background: var(--w32-sel-bg);
	color: var(--w32-sel-fg);
}
.w32-lv-cell {
	padding: 1px 5px;
	font-size: 11px;
	line-height: 15px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	flex-shrink: 0;
}
.w32-treeview {
	background: #ffffff;
	color: #000000;
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-dkshadow), inset -1px -1px 0 var(--w32-face);
	overflow: auto;
	padding: 2px 0;
}
.w32-tv-row {
	display: flex;
	align-items: center;
	gap: 3px;
	height: 17px;
	padding-right: 6px;
	font-size: 11px;
	line-height: 15px;
	white-space: nowrap;
	cursor: default;
}
.w32-tv-toggle {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 11px;
	height: 11px;
	border: 1px solid var(--w32-shadow);
	background: #ffffff;
	color: #000000;
	font-size: 9px;
	line-height: 9px;
	flex-shrink: 0;
}
.w32-tv-toggle.w32-tv-leaf {
	border-color: transparent;
	background: transparent;
}
.w32-tv-label {
	padding: 0 3px;
}
.w32-tv-row.w32-tv-selected > .w32-tv-label {
	background: var(--w32-sel-bg);
	color: var(--w32-sel-fg);
}
.w32-custom-child {
	overflow: hidden;
	background: var(--w32-face);
	pointer-events: auto;
	contain: layout style paint;
}
.w32-child-canvas {
	position: absolute;
	left: 0;
	top: 0;
	width: 100%;
	height: 100%;
	max-width: 100%;
	max-height: 100%;
	display: block;
	image-rendering: pixelated;
	image-rendering: crisp-edges;
}
.w32-trackbar {
	display: flex;
	align-items: center;
	padding: 0 6px;
	background: var(--w32-face);
	cursor: default;
	overflow: hidden;
}
.w32-trackbar-groove {
	position: relative;
	width: 100%;
	height: 4px;
	background: #ffffff;
	border-top: 1px solid var(--w32-shadow);
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-dkshadow);
}
.w32-trackbar-thumb {
	position: absolute;
	top: 50%;
	width: 11px;
	height: 18px;
	margin-top: -9px;
	margin-left: -5px;
	background: var(--w32-face);
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset -1px -1px 0 var(--w32-shadow);
	pointer-events: none;
}
.w32-trackbar.w32-trackbar-vert {
	flex-direction: column;
	justify-content: center;
	padding: 6px 0;
}
.w32-trackbar.w32-trackbar-vert .w32-trackbar-groove {
	width: 4px;
	height: 100%;
}
.w32-trackbar.w32-trackbar-vert .w32-trackbar-thumb {
	left: 50%;
	top: 0;
	width: 18px;
	height: 11px;
	margin-left: -9px;
	margin-top: -5px;
}
.w32-toolbar {
	display: flex;
	align-items: center;
	gap: 0;
	padding: 1px 2px;
	background: var(--w32-face);
	border-bottom: 1px solid var(--w32-shadow);
	box-shadow: inset 0 -1px 0 var(--w32-light);
	overflow: hidden;
}
.w32-toolbar.w32-toolbar-nodivider {
	border-bottom: none;
	box-shadow: none;
}
.w32-tb-btn {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: 3px;
	min-width: 22px;
	height: 22px;
	padding: 0 3px;
	background: var(--w32-face);
	color: #000000;
	font-size: 11px;
	line-height: 18px;
	border-top: 1px solid var(--w32-light);
	border-left: 1px solid var(--w32-light);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset -1px -1px 0 var(--w32-shadow);
	cursor: default;
	white-space: nowrap;
	flex-shrink: 0;
}
.w32-tb-icon {
	width: 16px;
	height: 15px;
	object-fit: contain;
	image-rendering: pixelated;
	pointer-events: none;
	flex-shrink: 0;
}
.w32-tb-btn:disabled .w32-tb-icon {
	opacity: 0.45;
	filter: grayscale(100%);
}
.w32-tb-btn:active:not(:disabled),
.w32-tb-btn.w32-tb-checked {
	border-top: 1px solid var(--w32-dkshadow);
	border-left: 1px solid var(--w32-dkshadow);
	border-right: 1px solid var(--w32-light);
	border-bottom: 1px solid var(--w32-light);
	box-shadow: inset 1px 1px 0 var(--w32-shadow);
}
.w32-tb-btn:disabled {
	color: var(--w32-shadow);
	text-shadow: 1px 1px 0 var(--w32-light);
}
.w32-tb-sep {
	width: 2px;
	height: 18px;
	margin: 0 2px;
	border-left: 1px solid var(--w32-shadow);
	border-right: 1px solid var(--w32-light);
	flex-shrink: 0;
}
.w32-context-menu {
	position: absolute;
	display: block !important;
	z-index: 220;
}
.w32-msgbox-backdrop {
	position: absolute;
	inset: 0;
	background: rgba(0, 0, 0, 0.15);
	display: flex;
	align-items: center;
	justify-content: center;
	z-index: 99995;
}
.w32-msgbox {
	min-width: 240px;
	max-width: 420px;
	background: var(--w32-face);
	border-top: 1px solid var(--w32-hilight);
	border-left: 1px solid var(--w32-hilight);
	border-right: 1px solid var(--w32-dkshadow);
	border-bottom: 1px solid var(--w32-dkshadow);
	box-shadow: inset 1px 1px 0 var(--w32-light), inset -1px -1px 0 var(--w32-shadow), 3px 3px 0 rgba(0, 0, 0, 0.25);
	padding: 3px;
}
.w32-msgbox-body {
	display: flex;
	align-items: flex-start;
	gap: 12px;
	padding: 14px 16px 10px 16px;
	font-size: 11px;
	color: #000000;
}
.w32-msgbox-icon {
	width: 32px;
	height: 32px;
	flex-shrink: 0;
	image-rendering: pixelated;
	display: block;
}
.w32-msgbox-text {
	flex: 1;
	white-space: pre-wrap;
	word-break: break-word;
	line-height: 1.4;
}
.w32-msgbox-actions {
	display: flex;
	justify-content: center;
	gap: 8px;
	padding: 6px 12px 10px 12px;
}
.w32-msgbox-actions .w32-btn {
	position: relative;
	min-width: 72px;
	height: 22px;
}

/* =========================================================================
   Per-OS uxtheme Client Controls & Dropdown Menus
   Applies when data-w32-os is set on .w32-desktop and .w32-window.
   ========================================================================= */

/* --- Classic Win95 / Win98 / WinME / NT4 (MS Sans Serif, #000080) -------- */
.w32-desktop[data-w32-os="win95"],
.w32-window[data-w32-os="win95"],
.w32-desktop[data-w32-os="win98"],
.w32-window[data-w32-os="win98"],
.w32-desktop[data-w32-os="winme"],
.w32-window[data-w32-os="winme"],
.w32-desktop[data-w32-os="winnt4"],
.w32-window[data-w32-os="winnt4"] {
	--w32-face: #c0c0c0;
	--w32-light: #ffffff;
	--w32-hilight: #dfdfdf;
	--w32-shadow: #808080;
	--w32-dkshadow: #000000;
	--w32-sel-bg: #000080;
	--w32-sel-fg: #ffffff;
	font-family: "MS Sans Serif", Tahoma, sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.w32-desktop[data-w32-os="win95"] *,
.w32-window[data-w32-os="win95"] *,
.w32-desktop[data-w32-os="win98"] *,
.w32-window[data-w32-os="win98"] *,
.w32-desktop[data-w32-os="winme"] *,
.w32-window[data-w32-os="winme"] *,
.w32-desktop[data-w32-os="winnt4"] *,
.w32-window[data-w32-os="winnt4"] * {
	font-family: "MS Sans Serif", Tahoma, sans-serif;
}

/* --- Windows 2000 (Tahoma 11px no-AA, #0a246a selection) ----------------- */
.w32-desktop[data-w32-os="win2k"],
.w32-window[data-w32-os="win2k"] {
	--w32-face: #d4d0c8;
	--w32-light: #ffffff;
	--w32-hilight: #dfdfdf;
	--w32-shadow: #808080;
	--w32-dkshadow: #404040;
	--w32-sel-bg: #0a246a;
	--w32-sel-fg: #ffffff;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.w32-desktop[data-w32-os="win2k"] *,
.w32-window[data-w32-os="win2k"] * {
	font-family: Tahoma, "MS Sans Serif", sans-serif;
}

/* --- Windows XP (Luna) --------------------------------------------------- */
.w32-desktop[data-w32-os="winxp"],
.w32-window[data-w32-os="winxp"] {
	--w32-face: #ece9d8;
	--w32-light: #ffffff;
	--w32-hilight: #f5f4ea;
	--w32-shadow: #aca899;
	--w32-dkshadow: #716f64;
	--w32-sel-bg: #316ac5;
	--w32-sel-fg: #ffffff;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.w32-desktop[data-w32-os="winxp"] .w32-titlebar,
.w32-window[data-w32-os="winxp"] .w32-titlebar {
	height: 26px;
	min-height: 26px;
	background: linear-gradient(180deg, #0058e6 0%, #3a93ff 14%, #0054e3 100%);
	border-radius: 5px 5px 0 0;
	padding: 0 4px 0 6px;
}
.w32-desktop[data-w32-os="winxp"] .w32-caption-btns,
.w32-window[data-w32-os="winxp"] .w32-caption-btns {
	gap: 2px;
}
.w32-desktop[data-w32-os="winxp"] .w32-caption-btn,
.w32-window[data-w32-os="winxp"] .w32-caption-btn {
	width: 21px;
	height: 21px;
	border-radius: 3px;
	border: 1px solid #ffffff;
	background: linear-gradient(180deg, #3c8df8 0%, #2468e6 50%, #1553d6 100%);
	color: #ffffff;
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.55), inset -1px -1px 0 rgba(0, 40, 140, 0.45);
}
.w32-desktop[data-w32-os="winxp"] .w32-caption-btn-close,
.w32-window[data-w32-os="winxp"] .w32-caption-btn-close {
	margin-left: 0;
	background: linear-gradient(180deg, #e4583c 0%, #c42b1c 100%);
	border: 1px solid #ffffff;
	color: #ffffff;
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.5), inset -1px -1px 0 rgba(120, 16, 8, 0.45);
}
.w32-desktop[data-w32-os="winxp"] .w32-btn:disabled,
.w32-window[data-w32-os="winxp"] .w32-btn:disabled,
.w32-desktop[data-w32-os="winxp"] .w32-check-label:has(input:disabled),
.w32-window[data-w32-os="winxp"] .w32-check-label:has(input:disabled) {
	color: #aca899;
	text-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-menubar,
.w32-window[data-w32-os="winxp"] .w32-menubar {
	height: 20px;
	min-height: 20px;
	background: #ece9d8;
	border-bottom: 1px solid #d8d2bd;
	box-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-menu-popup,
.w32-window[data-w32-os="winxp"] .w32-menu-popup,
.w32-desktop[data-w32-os="winxp"] .w32-menu-subpopup,
.w32-window[data-w32-os="winxp"] .w32-menu-subpopup {
	background: #ffffff;
	border: 1px solid #aca899;
	box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.25);
	padding: 2px;
}
.w32-desktop[data-w32-os="winxp"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="winxp"] .w32-menu-item:hover:not(.w32-disabled),
.w32-window[data-w32-os="winxp"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="winxp"] .w32-menu-item:hover:not(.w32-disabled),
.w32-desktop[data-w32-os="winxp"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="winxp"] .w32-menu-top:hover:not(.w32-disabled),
.w32-window[data-w32-os="winxp"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="winxp"] .w32-menu-top:hover:not(.w32-disabled),
.w32-desktop[data-w32-os="winxp"] .w32-menu-top.w32-open,
.w32-window[data-w32-os="winxp"] .w32-menu-top.w32-open {
	background: #316ac5;
	color: #ffffff;
}
.w32-desktop[data-w32-os="winxp"] .w32-menu-sep,
.w32-window[data-w32-os="winxp"] .w32-menu-sep {
	height: 1px;
	margin: 3px 2px;
	border: none;
	background: #aca899;
}
/* --- Windows 3.1 (Classic 16-bit) ---------------------------------------- */
.w32-desktop[data-w32-os="win31"],
.w32-window[data-w32-os="win31"] {
	--w32-face: #c0c0c0;
	--w32-light: #ffffff;
	--w32-hilight: #ffffff;
	--w32-shadow: #808080;
	--w32-dkshadow: #000000;
	--w32-title-a: #000080;
	--w32-title-b: #000080;
	font-family: "System", "MS Sans Serif", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	font-smooth: never;
}
.w32-desktop[data-w32-os="win31"] .w32-window,
.w32-window[data-w32-os="win31"] {
	border: 1px solid #000000;
	box-shadow: none;
	padding: 0;
}
.w32-desktop[data-w32-os="win31"] .w32-titlebar,
.w32-window[data-w32-os="win31"] .w32-titlebar {
	height: 18px;
	min-height: 18px;
	background: #000080;
	color: #ffffff;
	border-bottom: 1px solid #000000;
	padding: 0 0 0 4px;
}
.w32-desktop[data-w32-os="win31"] .w32-caption-btn,
.w32-window[data-w32-os="win31"] .w32-caption-btn {
	width: 18px;
	height: 18px;
	background: #c0c0c0;
	color: #000000;
	border: 1px solid #000000;
	border-radius: 0;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
}
.w32-desktop[data-w32-os="win31"] .w32-caption-btn-close,
.w32-window[data-w32-os="win31"] .w32-caption-btn-close {
	margin-left: 0;
}
.w32-desktop[data-w32-os="win31"] .w32-btn,
.w32-window[data-w32-os="win31"] .w32-btn {
	background: #c0c0c0;
	border: 1px solid #000000;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	border-radius: 0;
}
.w32-desktop[data-w32-os="win31"] .w32-edit,
.w32-window[data-w32-os="win31"] .w32-edit {
	border: 1px solid #000000;
	box-shadow: none;
}

.w32-desktop[data-w32-os="winxp"] .w32-btn,
.w32-window[data-w32-os="winxp"] .w32-btn,
.w32-window.w32-shell-about[data-w32-os="winxp"] .w32-btn {
	background: linear-gradient(180deg, #ffffff 0%, #f3f2eb 50%, #e5e3d8 100%);
	color: #000000;
	border: 1px solid #003c74;
	border-radius: 3px;
	box-shadow: inset 0 -1px 2px rgba(0, 0, 0, 0.08);
	padding: 0 4px;
}
.w32-desktop[data-w32-os="winxp"] .w32-btn:hover:not(:disabled),
.w32-window[data-w32-os="winxp"] .w32-btn:hover:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="winxp"] .w32-btn:hover:not(:disabled) {
	box-shadow: inset 0 0 0 1px #fdd889, inset 0 0 0 2px #e59700;
}
.w32-desktop[data-w32-os="winxp"] .w32-btn.w32-btn-default,
.w32-window[data-w32-os="winxp"] .w32-btn.w32-btn-default {
	outline: none;
	box-shadow: inset 0 0 0 1px #cee7ff, inset 0 0 0 2px #6982ee;
}
.w32-desktop[data-w32-os="winxp"] .w32-btn:active:not(:disabled),
.w32-window[data-w32-os="winxp"] .w32-btn:active:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="winxp"] .w32-btn:active:not(:disabled) {
	background: linear-gradient(180deg, #e5e4dc 0%, #eeede5 100%);
	border: 1px solid #003c74;
	box-shadow: inset 1px 1px 2px rgba(0, 0, 0, 0.16);
	padding: 0 4px;
}
.w32-desktop[data-w32-os="winxp"] .w32-tab-item,
.w32-window[data-w32-os="winxp"] .w32-tab-item,
.w32-desktop[data-w32-os="winxp"] .w32-tab-btn,
.w32-window[data-w32-os="winxp"] .w32-tab-btn {
	background: linear-gradient(180deg, #ffffff 0%, #f0efe8 100%);
	border: 1px solid #919b9c;
	border-bottom: none;
	border-radius: 3px 3px 0 0;
	box-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-tab-item:hover:not(.w32-tab-active),
.w32-window[data-w32-os="winxp"] .w32-tab-item:hover:not(.w32-tab-active) {
	box-shadow: inset 0 2px 0 #ffc73c;
}
.w32-desktop[data-w32-os="winxp"] .w32-tab-item.w32-tab-active,
.w32-window[data-w32-os="winxp"] .w32-tab-item.w32-tab-active {
	background: #fcfcfe;
	box-shadow: inset 0 2px 0 #e68b2c;
}
.w32-desktop[data-w32-os="winxp"] .w32-tab-body,
.w32-window[data-w32-os="winxp"] .w32-tab-body {
	background: #fcfcfe;
	border: 1px solid #919b9c;
	box-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-edit,
.w32-window[data-w32-os="winxp"] .w32-edit,
.w32-desktop[data-w32-os="winxp"] .w32-listbox,
.w32-window[data-w32-os="winxp"] .w32-listbox,
.w32-desktop[data-w32-os="winxp"] .w32-combobox,
.w32-window[data-w32-os="winxp"] .w32-combobox,
.w32-desktop[data-w32-os="winxp"] .w32-listview,
.w32-window[data-w32-os="winxp"] .w32-listview,
.w32-desktop[data-w32-os="winxp"] .w32-treeview,
.w32-window[data-w32-os="winxp"] .w32-treeview {
	border: 1px solid #7f9db9;
	box-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-lv-col,
.w32-window[data-w32-os="winxp"] .w32-lv-col,
.w32-desktop[data-w32-os="winxp"] .w32-header-item,
.w32-window[data-w32-os="winxp"] .w32-header-item {
	background: linear-gradient(180deg, #faf9f4 0%, #ebeadb 100%);
	border: none;
	border-right: 1px solid #c7c5b2;
	border-bottom: 2px solid #d6d2c2;
	box-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-combobox,
.w32-window[data-w32-os="winxp"] .w32-combobox {
	appearance: none;
	-webkit-appearance: none;
	background-color: #ffffff;
	background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%234d6185' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
	background-repeat: no-repeat;
	background-position: right 6px center;
	background-size: 9px 5px;
	padding: 1px 20px 1px 4px;
	border: 1px solid #7f9db9;
	box-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-statusbar,
.w32-window[data-w32-os="winxp"] .w32-statusbar {
	background: #ece9d8;
	border-top: 1px solid #aca899;
}
.w32-desktop[data-w32-os="winxp"] .w32-statusbar-pane,
.w32-window[data-w32-os="winxp"] .w32-statusbar-pane {
	border: none;
	border-right: 1px solid #d4d0c8;
}
.w32-desktop[data-w32-os="winxp"] .w32-statusbar-pane:last-of-type,
.w32-window[data-w32-os="winxp"] .w32-statusbar-pane:last-of-type {
	border-right: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-check-label input,
.w32-window[data-w32-os="winxp"] .w32-check-label input {
	accent-color: #21a121;
	vertical-align: middle;
}
.w32-desktop[data-w32-os="winxp"] .w32-groupbox,
.w32-window[data-w32-os="winxp"] .w32-groupbox {
	border: 1px solid #d0d0bf;
	border-radius: 4px;
	box-shadow: none;
}
.w32-desktop[data-w32-os="winxp"] .w32-groupbox > legend,
.w32-window[data-w32-os="winxp"] .w32-groupbox > legend {
	color: #0046d5;
	background: transparent;
}
.w32-desktop[data-w32-os="winxp"] .w32-progress,
.w32-window[data-w32-os="winxp"] .w32-progress {
	background: #ffffff;
	border: 1px solid #686868;
	border-radius: 2px;
	box-shadow: inset 1px 1px 2px rgba(0, 0, 0, 0.14);
	padding: 2px;
}
.w32-window.w32-shell-about[data-w32-os="winxp"] > .w32-client {
	background: #ece9d8;
}

/* --- Windows 7 (Aero) ---------------------------------------------------- */
.w32-desktop[data-w32-os="win7"],
.w32-window[data-w32-os="win7"] {
	--w32-face: #f0f0f0;
	--w32-light: #ffffff;
	--w32-hilight: #f5f5f5;
	--w32-shadow: #a0a0a0;
	--w32-dkshadow: #696969;
	--w32-sel-bg: #3399ff;
	--w32-sel-fg: #ffffff;
	font-family: "Segoe UI", "Noto Sans", sans-serif;
	font-size: 12px;
	-webkit-font-smoothing: antialiased;
}
.w32-desktop[data-w32-os="win7"] *,
.w32-desktop[data-w32-os="win7"] *::before,
.w32-desktop[data-w32-os="win7"] *::after,
.w32-window[data-w32-os="win7"] * {
	font-family: "Segoe UI", "Noto Sans", sans-serif;
}
.w32-desktop[data-w32-os="win7"] .w32-titlebar,
.w32-window[data-w32-os="win7"] .w32-titlebar {
	height: 28px;
	min-height: 28px;
	background: linear-gradient(180deg, rgba(164, 206, 245, 0.92), rgba(114, 168, 224, 0.94));
	color: #0b1b30;
	align-items: flex-start;
	padding: 0 6px 0 8px;
}
.w32-desktop[data-w32-os="win7"] .w32-caption-btns,
.w32-window[data-w32-os="win7"] .w32-caption-btns {
	gap: 0;
	align-self: flex-start;
	border-radius: 0 0 4px 4px;
	overflow: hidden;
	border: 1px solid rgba(30, 58, 92, 0.65);
	border-top: none;
	box-shadow: 0 1px 0 rgba(255, 255, 255, 0.55);
}
.w32-desktop[data-w32-os="win7"] .w32-caption-btn,
.w32-window[data-w32-os="win7"] .w32-caption-btn {
	width: 29px;
	height: 20px;
	border: none;
	border-right: 1px solid rgba(30, 58, 92, 0.4);
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.45) 0%, rgba(190, 218, 246, 0.35) 50%, rgba(130, 178, 224, 0.42) 100%);
	color: #102030;
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65);
}
.w32-desktop[data-w32-os="win7"] .w32-caption-btn-max,
.w32-window[data-w32-os="win7"] .w32-caption-btn-max {
	width: 27px;
}
.w32-desktop[data-w32-os="win7"] .w32-caption-btn-close,
.w32-window[data-w32-os="win7"] .w32-caption-btn-close {
	width: 49px;
	margin-left: 0;
	border-right: none;
	background: linear-gradient(180deg, rgba(232, 90, 71, 0.78) 0%, rgba(197, 34, 31, 0.84) 100%);
	color: #ffffff;
}
.w32-desktop[data-w32-os="win7"] .w32-caption-btn-close:hover,
.w32-window[data-w32-os="win7"] .w32-caption-btn-close:hover {
	background: linear-gradient(180deg, #e85a47 0%, #c5221f 100%);
	box-shadow: 0 0 8px rgba(232, 90, 71, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.65);
}
.w32-desktop[data-w32-os="win7"] .w32-btn:disabled,
.w32-window[data-w32-os="win7"] .w32-btn:disabled,
.w32-desktop[data-w32-os="win7"] .w32-check-label:has(input:disabled),
.w32-window[data-w32-os="win7"] .w32-check-label:has(input:disabled) {
	color: #838383;
	text-shadow: none;
}
.w32-desktop[data-w32-os="win7"] .w32-menubar,
.w32-window[data-w32-os="win7"] .w32-menubar {
	height: 20px;
	min-height: 20px;
	background: linear-gradient(180deg, #ffffff 0%, #f5f6fa 45%, #e5eaf5 46%, #e1e6f6 100%);
	border-bottom: 1px solid #b6bcc6;
	box-shadow: none;
	padding: 0 3px;
}
.w32-desktop[data-w32-os="win7"] .w32-menu-top,
.w32-window[data-w32-os="win7"] .w32-menu-top {
	height: 18px;
	padding: 0 6px;
	font-size: 12px;
	border-radius: 2px;
}
.w32-desktop[data-w32-os="win7"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win7"] .w32-menu-top:hover:not(.w32-disabled),
.w32-window[data-w32-os="win7"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win7"] .w32-menu-top:hover:not(.w32-disabled),
.w32-desktop[data-w32-os="win7"] .w32-menu-top.w32-open,
.w32-window[data-w32-os="win7"] .w32-menu-top.w32-open {
	background: linear-gradient(180deg, rgba(235, 244, 254, 0.92) 0%, rgba(207, 228, 254, 0.92) 100%);
	color: #000000;
	box-shadow: inset 0 0 0 1px #aecff7;
}
.w32-desktop[data-w32-os="win7"] .w32-menu-popup,
.w32-window[data-w32-os="win7"] .w32-menu-popup,
.w32-desktop[data-w32-os="win7"] .w32-menu-subpopup,
.w32-window[data-w32-os="win7"] .w32-menu-subpopup {
	background: linear-gradient(90deg, #f1f1f1 0px, #f1f1f1 24px, #e2e3e3 24px, #ffffff 25px, #f0f0f0 26px);
	border: 1px solid #979797;
	box-shadow: 2px 2px 4px rgba(0, 0, 0, 0.28);
	padding: 2px;
	font-family: "Segoe UI", "Tahoma", sans-serif;
}
.w32-desktop[data-w32-os="win7"] .w32-menu-item,
.w32-window[data-w32-os="win7"] .w32-menu-item {
	font-family: "Segoe UI", "Tahoma", sans-serif;
	font-size: 12px;
	line-height: 16px;
	min-height: 22px;
	padding: 3px 18px 3px 6px;
	border-radius: 2px;
	color: #000000;
}
.w32-desktop[data-w32-os="win7"] .w32-menu-check,
.w32-window[data-w32-os="win7"] .w32-menu-check {
	width: 22px;
	margin-right: 4px;
}
.w32-desktop[data-w32-os="win7"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win7"] .w32-menu-item:hover:not(.w32-disabled),
.w32-window[data-w32-os="win7"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win7"] .w32-menu-item:hover:not(.w32-disabled) {
	background: linear-gradient(180deg, #eef5fd 0%, #dcebfa 100%);
	color: #000000;
	box-shadow: inset 0 0 0 1px #aecff7;
}
.w32-desktop[data-w32-os="win7"] .w32-menu-sep,
.w32-window[data-w32-os="win7"] .w32-menu-sep {
	height: 2px;
	margin: 3px 2px 3px 26px;
	border-top: 1px solid #e0e0e0;
	border-bottom: 1px solid #ffffff;
}
.w32-desktop[data-w32-os="win7"] .w32-btn,
.w32-window[data-w32-os="win7"] .w32-btn,
.w32-window.w32-shell-about[data-w32-os="win7"] .w32-btn {
	background: linear-gradient(180deg, #f2f2f2 0%, #ebebeb 45%, #dddddd 50%, #cfcfcf 100%);
	color: #000000;
	border: 1px solid #707070;
	border-radius: 3px;
	box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.65);
	padding: 0 6px;
}
.w32-desktop[data-w32-os="win7"] .w32-btn:hover:not(:disabled),
.w32-window[data-w32-os="win7"] .w32-btn:hover:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win7"] .w32-btn:hover:not(:disabled) {
	background: linear-gradient(180deg, #eaf6fd 0%, #d9f0fc 45%, #bee6fd 50%, #a7d9f5 100%);
	border-color: #3c7fb1;
	box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.75);
}
.w32-desktop[data-w32-os="win7"] .w32-btn.w32-btn-default,
.w32-window[data-w32-os="win7"] .w32-btn.w32-btn-default {
	border-color: #3c7fb1;
	outline: none;
	box-shadow: inset 0 0 0 1px #8fd3ff;
}
.w32-desktop[data-w32-os="win7"] .w32-btn:active:not(:disabled),
.w32-window[data-w32-os="win7"] .w32-btn:active:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win7"] .w32-btn:active:not(:disabled) {
	background: linear-gradient(180deg, #e5f4fc 0%, #c4e5f6 50%, #98d1ef 50%, #68b3db 100%);
	border-color: #2c628b;
	box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.18);
	padding: 0 6px;
}
.w32-desktop[data-w32-os="win7"] .w32-tab-item,
.w32-window[data-w32-os="win7"] .w32-tab-item,
.w32-desktop[data-w32-os="win7"] .w32-tab-btn,
.w32-window[data-w32-os="win7"] .w32-tab-btn {
	background: linear-gradient(180deg, #f2f2f2 0%, #ebebeb 50%, #dddddd 50%, #cfcfcf 100%);
	border: 1px solid #898c95;
	border-bottom: none;
	border-radius: 2px 2px 0 0;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win7"] .w32-tab-item:hover:not(.w32-tab-active),
.w32-window[data-w32-os="win7"] .w32-tab-item:hover:not(.w32-tab-active) {
	background: linear-gradient(180deg, #eaf6fd 0%, #d9f0fc 50%, #bee6fd 50%, #a7d9f5 100%);
	border-color: #3c7fb1;
}
.w32-desktop[data-w32-os="win7"] .w32-tab-item.w32-tab-active,
.w32-window[data-w32-os="win7"] .w32-tab-item.w32-tab-active {
	background: #ffffff;
	border-color: #898c95;
}
.w32-desktop[data-w32-os="win7"] .w32-tab-body,
.w32-window[data-w32-os="win7"] .w32-tab-body {
	background: #ffffff;
	border: 1px solid #898c95;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win7"] .w32-edit,
.w32-window[data-w32-os="win7"] .w32-edit,
.w32-desktop[data-w32-os="win7"] .w32-listbox,
.w32-window[data-w32-os="win7"] .w32-listbox,
.w32-desktop[data-w32-os="win7"] .w32-combobox,
.w32-window[data-w32-os="win7"] .w32-combobox,
.w32-desktop[data-w32-os="win7"] .w32-listview,
.w32-window[data-w32-os="win7"] .w32-listview,
.w32-desktop[data-w32-os="win7"] .w32-treeview,
.w32-window[data-w32-os="win7"] .w32-treeview {
	border: 1px solid #abadb3;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win7"] .w32-edit:focus,
.w32-window[data-w32-os="win7"] .w32-edit:focus {
	border-color: #3c7fb1;
}
.w32-desktop[data-w32-os="win7"] .w32-combobox,
.w32-window[data-w32-os="win7"] .w32-combobox {
	appearance: none;
	-webkit-appearance: none;
	background-color: #ffffff;
	background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23333333' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
	background-repeat: no-repeat;
	background-position: right 7px center;
	background-size: 9px 5px;
	padding: 1px 22px 1px 5px;
	border: 1px solid #abadb3;
	border-radius: 2px;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win7"] .w32-combobox:hover,
.w32-window[data-w32-os="win7"] .w32-combobox:hover,
.w32-desktop[data-w32-os="win7"] .w32-combobox:focus,
.w32-window[data-w32-os="win7"] .w32-combobox:focus {
	border-color: #3c7fb1;
}
.w32-desktop[data-w32-os="win7"] .w32-lv-col,
.w32-window[data-w32-os="win7"] .w32-lv-col,
.w32-desktop[data-w32-os="win7"] .w32-header-item,
.w32-window[data-w32-os="win7"] .w32-header-item {
	background: linear-gradient(180deg, #ffffff 0%, #f2f2f2 100%);
	border: none;
	border-right: 1px solid #d5d5d5;
	border-bottom: 1px solid #d5d5d5;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win7"] .w32-statusbar,
.w32-window[data-w32-os="win7"] .w32-statusbar {
	background: #f0f0f0;
	border-top: 1px solid #d9d9d9;
}
.w32-desktop[data-w32-os="win7"] .w32-statusbar-pane,
.w32-window[data-w32-os="win7"] .w32-statusbar-pane {
	border: none;
	border-right: 1px solid #d7d7d7;
}
.w32-desktop[data-w32-os="win7"] .w32-statusbar-pane:last-of-type,
.w32-window[data-w32-os="win7"] .w32-statusbar-pane:last-of-type {
	border-right: none;
}
.w32-desktop[data-w32-os="win7"] .w32-check-label input,
.w32-window[data-w32-os="win7"] .w32-check-label input {
	accent-color: #3c7fb1;
	vertical-align: middle;
}
.w32-desktop[data-w32-os="win7"] .w32-groupbox,
.w32-window[data-w32-os="win7"] .w32-groupbox {
	border: 1px solid #d5dfe5;
	border-radius: 3px;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win7"] .w32-groupbox > legend,
.w32-window[data-w32-os="win7"] .w32-groupbox > legend {
	color: #003399;
	background: transparent;
}
.w32-desktop[data-w32-os="win7"] .w32-progress,
.w32-window[data-w32-os="win7"] .w32-progress {
	min-height: 17px;
	background: linear-gradient(180deg, #e5e5e5 0%, #f5f5f5 48%, #e2e2e2 52%, #ececec 100%);
	border: 1px solid #bcbcbc;
	border-radius: 2px;
	padding: 0;
}
.w32-desktop[data-w32-os="win7"] .w32-progress-fill,
.w32-window[data-w32-os="win7"] .w32-progress-fill {
	background: linear-gradient(180deg, #98f0a4 0%, #3ee256 45%, #06b025 50%, #26d444 100%);
}
.w32-window.w32-shell-about[data-w32-os="win7"] > .w32-client {
	background: #f0f0f0;
}

/* --- Windows 8.1 & Windows 10 (Flat Fluent / Metro) ---------------------- */
.w32-desktop[data-w32-os="win81"],
.w32-window[data-w32-os="win81"],
.w32-desktop[data-w32-os="win10"],
.w32-window[data-w32-os="win10"] {
	--w32-face: #f0f0f0;
	--w32-light: #ffffff;
	--w32-hilight: #f5f5f5;
	--w32-shadow: #cccccc;
	--w32-dkshadow: #adadad;
	--w32-sel-bg: #0078d7;
	--w32-sel-fg: #ffffff;
	font-family: "Segoe UI", "Noto Sans", sans-serif;
	font-size: 12px;
	-webkit-font-smoothing: antialiased;
}
.w32-desktop[data-w32-os="win81"] *,
.w32-desktop[data-w32-os="win81"] *::before,
.w32-desktop[data-w32-os="win81"] *::after,
.w32-window[data-w32-os="win81"] *,
.w32-desktop[data-w32-os="win10"] *,
.w32-desktop[data-w32-os="win10"] *::before,
.w32-desktop[data-w32-os="win10"] *::after,
.w32-window[data-w32-os="win10"] * {
	font-family: "Segoe UI", "Noto Sans", sans-serif;
}
.w32-desktop[data-w32-os="win81"] .w32-titlebar,
.w32-window[data-w32-os="win81"] .w32-titlebar {
	height: 26px;
	min-height: 26px;
	background: #1ba1e2;
	color: #ffffff;
	padding: 0 0 0 8px;
}
.w32-desktop[data-w32-os="win81"] .w32-caption-btn,
.w32-window[data-w32-os="win81"] .w32-caption-btn {
	width: 45px;
	height: 26px;
	border: none;
	box-shadow: none;
	background: transparent;
	color: #ffffff;
}
.w32-desktop[data-w32-os="win81"] .w32-caption-btn-close,
.w32-window[data-w32-os="win81"] .w32-caption-btn-close {
	margin-left: 0;
}
.w32-desktop[data-w32-os="win81"] .w32-caption-btn-close:hover,
.w32-window[data-w32-os="win81"] .w32-caption-btn-close:hover {
	background: #e81123;
	color: #ffffff;
}
.w32-desktop[data-w32-os="win10"] .w32-titlebar,
.w32-window[data-w32-os="win10"] .w32-titlebar {
	height: 32px;
	min-height: 32px;
	background: #ffffff;
	color: #111111;
	border-bottom: 1px solid #e5e5e5;
	padding: 0 0 0 10px;
}
.w32-desktop[data-w32-os="win10"] .w32-caption-btn,
.w32-window[data-w32-os="win10"] .w32-caption-btn {
	width: 46px;
	height: 32px;
	border: none;
	box-shadow: none;
	background: transparent;
	color: #111111;
}
.w32-desktop[data-w32-os="win10"] .w32-caption-btn:hover,
.w32-window[data-w32-os="win10"] .w32-caption-btn:hover {
	background: rgba(0, 0, 0, 0.08);
}
.w32-desktop[data-w32-os="win10"] .w32-caption-btn-close,
.w32-window[data-w32-os="win10"] .w32-caption-btn-close {
	margin-left: 0;
}
.w32-desktop[data-w32-os="win10"] .w32-caption-btn-close:hover,
.w32-window[data-w32-os="win10"] .w32-caption-btn-close:hover {
	background: #e81123;
	color: #ffffff;
}
.w32-desktop[data-w32-os="win81"] .w32-btn:disabled,
.w32-window[data-w32-os="win81"] .w32-btn:disabled,
.w32-desktop[data-w32-os="win10"] .w32-btn:disabled,
.w32-window[data-w32-os="win10"] .w32-btn:disabled {
	color: #838383;
	text-shadow: none;
}
.w32-desktop[data-w32-os="win81"] .w32-menubar,
.w32-window[data-w32-os="win81"] .w32-menubar,
.w32-desktop[data-w32-os="win10"] .w32-menubar,
.w32-window[data-w32-os="win10"] .w32-menubar {
	height: 22px;
	min-height: 22px;
	background: #ffffff;
	border-bottom: 1px solid #e5e5e5;
	box-shadow: none;
	padding: 0 2px;
}
.w32-desktop[data-w32-os="win81"] .w32-menu-top,
.w32-window[data-w32-os="win81"] .w32-menu-top,
.w32-desktop[data-w32-os="win10"] .w32-menu-top,
.w32-window[data-w32-os="win10"] .w32-menu-top {
	height: 20px;
	padding: 0 7px;
	font-size: 12px;
}
.w32-desktop[data-w32-os="win81"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win81"] .w32-menu-top:hover:not(.w32-disabled),
.w32-window[data-w32-os="win81"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win81"] .w32-menu-top:hover:not(.w32-disabled),
.w32-desktop[data-w32-os="win81"] .w32-menu-top.w32-open,
.w32-window[data-w32-os="win81"] .w32-menu-top.w32-open,
.w32-desktop[data-w32-os="win10"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win10"] .w32-menu-top:hover:not(.w32-disabled),
.w32-window[data-w32-os="win10"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win10"] .w32-menu-top:hover:not(.w32-disabled),
.w32-desktop[data-w32-os="win10"] .w32-menu-top.w32-open,
.w32-window[data-w32-os="win10"] .w32-menu-top.w32-open {
	background: #e5f3ff;
	color: #000000;
	box-shadow: inset 0 0 0 1px #cce8ff;
}
.w32-desktop[data-w32-os="win81"] .w32-menu-popup,
.w32-window[data-w32-os="win81"] .w32-menu-popup,
.w32-desktop[data-w32-os="win81"] .w32-menu-subpopup,
.w32-window[data-w32-os="win81"] .w32-menu-subpopup,
.w32-desktop[data-w32-os="win10"] .w32-menu-popup,
.w32-window[data-w32-os="win10"] .w32-menu-popup,
.w32-desktop[data-w32-os="win10"] .w32-menu-subpopup,
.w32-window[data-w32-os="win10"] .w32-menu-subpopup {
	background: #f2f2f2;
	border: 1px solid #cccccc;
	border-radius: 0;
	box-shadow: 0 2px 6px rgba(0, 0, 0, 0.16);
	padding: 2px 0;
	font-family: "Segoe UI", "Tahoma", sans-serif;
}
.w32-desktop[data-w32-os="win81"] .w32-menu-item,
.w32-window[data-w32-os="win81"] .w32-menu-item,
.w32-desktop[data-w32-os="win10"] .w32-menu-item,
.w32-window[data-w32-os="win10"] .w32-menu-item {
	font-family: "Segoe UI", "Tahoma", sans-serif;
	font-size: 12px;
	line-height: 16px;
	min-height: 22px;
	padding: 3px 18px 3px 8px;
	color: #000000;
}
.w32-desktop[data-w32-os="win81"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win81"] .w32-menu-item:hover:not(.w32-disabled),
.w32-window[data-w32-os="win81"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win81"] .w32-menu-item:hover:not(.w32-disabled),
.w32-desktop[data-w32-os="win10"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win10"] .w32-menu-item:hover:not(.w32-disabled),
.w32-window[data-w32-os="win10"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win10"] .w32-menu-item:hover:not(.w32-disabled) {
	background: #0078d7;
	color: #ffffff;
}
.w32-desktop[data-w32-os="win81"] .w32-menu-sep,
.w32-window[data-w32-os="win81"] .w32-menu-sep,
.w32-desktop[data-w32-os="win10"] .w32-menu-sep,
.w32-window[data-w32-os="win10"] .w32-menu-sep {
	height: 1px;
	margin: 3px 6px;
	border: none;
	background: #d7d7d7;
}
.w32-desktop[data-w32-os="win81"] .w32-btn,
.w32-window[data-w32-os="win81"] .w32-btn,
.w32-window.w32-shell-about[data-w32-os="win81"] .w32-btn {
	background: #f0f0f0;
	color: #000000;
	border: 1px solid #acacac;
	border-radius: 0;
	box-shadow: none;
	padding: 0 6px;
	transition: background-color 80ms ease, border-color 80ms ease;
}
.w32-desktop[data-w32-os="win81"] .w32-btn:hover:not(:disabled),
.w32-window[data-w32-os="win81"] .w32-btn:hover:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win81"] .w32-btn:hover:not(:disabled) {
	background: #e5f1fb;
	border-color: #7eb4ea;
}
.w32-desktop[data-w32-os="win10"] .w32-btn,
.w32-window[data-w32-os="win10"] .w32-btn,
.w32-window.w32-shell-about[data-w32-os="win10"] .w32-btn {
	background: #e1e1e1;
	color: #000000;
	border: 1px solid #adadad;
	border-radius: 0;
	box-shadow: none;
	padding: 0 6px;
	transition: background-color 80ms ease, border-color 80ms ease;
}
.w32-desktop[data-w32-os="win10"] .w32-btn:hover:not(:disabled),
.w32-window[data-w32-os="win10"] .w32-btn:hover:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win10"] .w32-btn:hover:not(:disabled) {
	background: #e5f1fb;
	border-color: #0078d7;
}
.w32-desktop[data-w32-os="win81"] .w32-btn.w32-btn-default,
.w32-window[data-w32-os="win81"] .w32-btn.w32-btn-default,
.w32-desktop[data-w32-os="win10"] .w32-btn.w32-btn-default,
.w32-window[data-w32-os="win10"] .w32-btn.w32-btn-default {
	border: 1px solid #0078d7;
	box-shadow: inset 0 0 0 1px #0078d7;
	outline: none;
}
.w32-desktop[data-w32-os="win81"] .w32-btn:active:not(:disabled),
.w32-window[data-w32-os="win81"] .w32-btn:active:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win81"] .w32-btn:active:not(:disabled),
.w32-desktop[data-w32-os="win10"] .w32-btn:active:not(:disabled),
.w32-window[data-w32-os="win10"] .w32-btn:active:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win10"] .w32-btn:active:not(:disabled) {
	background: #cce4f7;
	border-color: #005499;
	box-shadow: none;
	padding: 0 6px;
}
.w32-desktop[data-w32-os="win81"] .w32-tab-item,
.w32-window[data-w32-os="win81"] .w32-tab-item,
.w32-desktop[data-w32-os="win81"] .w32-tab-btn,
.w32-window[data-w32-os="win81"] .w32-tab-btn,
.w32-desktop[data-w32-os="win10"] .w32-tab-item,
.w32-window[data-w32-os="win10"] .w32-tab-item,
.w32-desktop[data-w32-os="win10"] .w32-tab-btn,
.w32-window[data-w32-os="win10"] .w32-tab-btn {
	background: #f0f0f0;
	border: 1px solid #d9d9d9;
	border-bottom: none;
	border-radius: 0;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win81"] .w32-tab-item:hover:not(.w32-tab-active),
.w32-window[data-w32-os="win81"] .w32-tab-item:hover:not(.w32-tab-active),
.w32-desktop[data-w32-os="win10"] .w32-tab-item:hover:not(.w32-tab-active),
.w32-window[data-w32-os="win10"] .w32-tab-item:hover:not(.w32-tab-active) {
	background: #d8eaf9;
	border-color: #0078d7;
}
.w32-desktop[data-w32-os="win81"] .w32-tab-item.w32-tab-active,
.w32-window[data-w32-os="win81"] .w32-tab-item.w32-tab-active,
.w32-desktop[data-w32-os="win10"] .w32-tab-item.w32-tab-active,
.w32-window[data-w32-os="win10"] .w32-tab-item.w32-tab-active {
	background: #ffffff;
	border-color: #cccccc;
}
.w32-desktop[data-w32-os="win81"] .w32-tab-body,
.w32-window[data-w32-os="win81"] .w32-tab-body,
.w32-desktop[data-w32-os="win10"] .w32-tab-body,
.w32-window[data-w32-os="win10"] .w32-tab-body {
	background: #ffffff;
	border: 1px solid #cccccc;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win81"] .w32-edit,
.w32-window[data-w32-os="win81"] .w32-edit,
.w32-desktop[data-w32-os="win81"] .w32-listbox,
.w32-window[data-w32-os="win81"] .w32-listbox,
.w32-desktop[data-w32-os="win81"] .w32-combobox,
.w32-window[data-w32-os="win81"] .w32-combobox,
.w32-desktop[data-w32-os="win81"] .w32-listview,
.w32-window[data-w32-os="win81"] .w32-listview,
.w32-desktop[data-w32-os="win81"] .w32-treeview,
.w32-window[data-w32-os="win81"] .w32-treeview,
.w32-desktop[data-w32-os="win10"] .w32-edit,
.w32-window[data-w32-os="win10"] .w32-edit,
.w32-desktop[data-w32-os="win10"] .w32-listbox,
.w32-window[data-w32-os="win10"] .w32-listbox,
.w32-desktop[data-w32-os="win10"] .w32-combobox,
.w32-window[data-w32-os="win10"] .w32-combobox,
.w32-desktop[data-w32-os="win10"] .w32-listview,
.w32-window[data-w32-os="win10"] .w32-listview,
.w32-desktop[data-w32-os="win10"] .w32-treeview,
.w32-window[data-w32-os="win10"] .w32-treeview {
	border: 1px solid #7a7a7a;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win81"] .w32-edit:focus,
.w32-window[data-w32-os="win81"] .w32-edit:focus,
.w32-desktop[data-w32-os="win10"] .w32-edit:focus,
.w32-window[data-w32-os="win10"] .w32-edit:focus {
	border-color: #0078d7;
}
.w32-desktop[data-w32-os="win81"] .w32-combobox,
.w32-window[data-w32-os="win81"] .w32-combobox,
.w32-desktop[data-w32-os="win10"] .w32-combobox,
.w32-window[data-w32-os="win10"] .w32-combobox {
	appearance: none;
	-webkit-appearance: none;
	background-color: #ffffff;
	background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23333333' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
	background-repeat: no-repeat;
	background-position: right 7px center;
	background-size: 9px 5px;
	padding: 1px 22px 1px 6px;
	border: 1px solid #7a7a7a;
	border-radius: 2px;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win81"] .w32-combobox:hover,
.w32-window[data-w32-os="win81"] .w32-combobox:hover,
.w32-desktop[data-w32-os="win81"] .w32-combobox:focus,
.w32-window[data-w32-os="win81"] .w32-combobox:focus,
.w32-desktop[data-w32-os="win10"] .w32-combobox:hover,
.w32-window[data-w32-os="win10"] .w32-combobox:hover,
.w32-desktop[data-w32-os="win10"] .w32-combobox:focus,
.w32-window[data-w32-os="win10"] .w32-combobox:focus {
	border-color: #0078d7;
}
.w32-desktop[data-w32-os="win81"] .w32-lv-col,
.w32-window[data-w32-os="win81"] .w32-lv-col,
.w32-desktop[data-w32-os="win81"] .w32-header-item,
.w32-window[data-w32-os="win81"] .w32-header-item,
.w32-desktop[data-w32-os="win10"] .w32-lv-col,
.w32-window[data-w32-os="win10"] .w32-lv-col,
.w32-desktop[data-w32-os="win10"] .w32-header-item,
.w32-window[data-w32-os="win10"] .w32-header-item {
	background: #ffffff;
	border: none;
	border-right: 1px solid #e5e5e5;
	border-bottom: 1px solid #e5e5e5;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win81"] .w32-statusbar,
.w32-window[data-w32-os="win81"] .w32-statusbar,
.w32-desktop[data-w32-os="win10"] .w32-statusbar,
.w32-window[data-w32-os="win10"] .w32-statusbar {
	background: #f0f0f0;
	border-top: 1px solid #d9d9d9;
}
.w32-desktop[data-w32-os="win81"] .w32-statusbar-pane,
.w32-window[data-w32-os="win81"] .w32-statusbar-pane,
.w32-desktop[data-w32-os="win10"] .w32-statusbar-pane,
.w32-window[data-w32-os="win10"] .w32-statusbar-pane {
	border: none;
	border-right: 1px solid #d9d9d9;
}
.w32-desktop[data-w32-os="win81"] .w32-statusbar-pane:last-of-type,
.w32-window[data-w32-os="win81"] .w32-statusbar-pane:last-of-type,
.w32-desktop[data-w32-os="win10"] .w32-statusbar-pane:last-of-type,
.w32-window[data-w32-os="win10"] .w32-statusbar-pane:last-of-type {
	border-right: none;
}
.w32-desktop[data-w32-os="win81"] .w32-check-label input,
.w32-window[data-w32-os="win81"] .w32-check-label input,
.w32-desktop[data-w32-os="win10"] .w32-check-label input,
.w32-window[data-w32-os="win10"] .w32-check-label input {
	width: 13px;
	height: 13px;
	vertical-align: middle;
	accent-color: #0078d7;
}
.w32-desktop[data-w32-os="win81"] .w32-groupbox,
.w32-window[data-w32-os="win81"] .w32-groupbox,
.w32-desktop[data-w32-os="win10"] .w32-groupbox,
.w32-window[data-w32-os="win10"] .w32-groupbox {
	border: 1px solid #dcdcdc;
	border-radius: 0;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win81"] .w32-groupbox > legend,
.w32-window[data-w32-os="win81"] .w32-groupbox > legend,
.w32-desktop[data-w32-os="win10"] .w32-groupbox > legend,
.w32-window[data-w32-os="win10"] .w32-groupbox > legend {
	color: #000000;
	background: transparent;
}
.w32-desktop[data-w32-os="win81"] .w32-progress,
.w32-window[data-w32-os="win81"] .w32-progress,
.w32-desktop[data-w32-os="win10"] .w32-progress,
.w32-window[data-w32-os="win10"] .w32-progress {
	min-height: 17px;
	background: #e6e6e6;
	border: 1px solid #bcbcbc;
	border-radius: 0;
	padding: 0;
}
.w32-desktop[data-w32-os="win81"] .w32-progress-fill,
.w32-window[data-w32-os="win81"] .w32-progress-fill,
.w32-desktop[data-w32-os="win10"] .w32-progress-fill,
.w32-window[data-w32-os="win10"] .w32-progress-fill {
	background: #06b025;
}
.w32-window.w32-shell-about[data-w32-os="win81"] > .w32-client,
.w32-window.w32-shell-about[data-w32-os="win10"] > .w32-client {
	background: #f0f0f0;
}

/* --- Windows 11 (Mica / Fluent 2) ---------------------------------------- */
.w32-desktop[data-w32-os="win11"],
.w32-window[data-w32-os="win11"] {
	--w32-face: #f3f3f3;
	--w32-light: #ffffff;
	--w32-hilight: #fafafa;
	--w32-shadow: rgba(0, 0, 0, 0.12);
	--w32-dkshadow: rgba(0, 0, 0, 0.22);
	--w32-sel-bg: #0067c0;
	--w32-sel-fg: #ffffff;
	font-family: "Segoe UI Variable", "Segoe UI", "Noto Sans", sans-serif;
	font-size: 12px;
	-webkit-font-smoothing: antialiased;
}
.w32-desktop[data-w32-os="win11"] *,
.w32-desktop[data-w32-os="win11"] *::before,
.w32-desktop[data-w32-os="win11"] *::after,
.w32-window[data-w32-os="win11"] * {
	font-family: "Segoe UI Variable", "Segoe UI", "Noto Sans", sans-serif;
}
.w32-desktop[data-w32-os="win11"] .w32-titlebar,
.w32-window[data-w32-os="win11"] .w32-titlebar {
	height: 32px;
	min-height: 32px;
	background: rgba(249, 249, 249, 0.96);
	color: #1a1a1a;
	border-bottom: 1px solid rgba(0, 0, 0, 0.06);
	padding: 0 0 0 12px;
}
.w32-desktop[data-w32-os="win11"] .w32-caption-btn,
.w32-window[data-w32-os="win11"] .w32-caption-btn {
	width: 46px;
	height: 32px;
	border: none;
	box-shadow: none;
	background: transparent;
	color: #1a1a1a;
}
.w32-desktop[data-w32-os="win11"] .w32-caption-btn:hover,
.w32-window[data-w32-os="win11"] .w32-caption-btn:hover {
	background: rgba(0, 0, 0, 0.05);
}
.w32-desktop[data-w32-os="win11"] .w32-caption-btn-close,
.w32-window[data-w32-os="win11"] .w32-caption-btn-close {
	margin-left: 0;
}
.w32-desktop[data-w32-os="win11"] .w32-caption-btn-close:hover,
.w32-window[data-w32-os="win11"] .w32-caption-btn-close:hover {
	background: #e81123;
	color: #ffffff;
}
.w32-desktop[data-w32-os="win11"] .w32-btn:disabled,
.w32-window[data-w32-os="win11"] .w32-btn:disabled {
	color: rgba(0, 0, 0, 0.36);
	text-shadow: none;
}
.w32-desktop[data-w32-os="win11"] .w32-menubar,
.w32-window[data-w32-os="win11"] .w32-menubar {
	height: 26px;
	min-height: 26px;
	background: #f9f9f9;
	border-bottom: 1px solid rgba(0, 0, 0, 0.06);
	box-shadow: none;
	padding: 2px 4px;
	gap: 2px;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-top,
.w32-window[data-w32-os="win11"] .w32-menu-top {
	height: 22px;
	padding: 0 8px;
	font-size: 12px;
	color: #1a1a1a;
	border-radius: 4px;
	transition: background-color 80ms ease;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win11"] .w32-menu-top:hover:not(.w32-disabled),
.w32-window[data-w32-os="win11"] .w32-menu-top.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win11"] .w32-menu-top:hover:not(.w32-disabled),
.w32-desktop[data-w32-os="win11"] .w32-menu-top.w32-open,
.w32-window[data-w32-os="win11"] .w32-menu-top.w32-open {
	background: rgba(0, 0, 0, 0.05);
	color: #1a1a1a;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-popup,
.w32-window[data-w32-os="win11"] .w32-menu-popup,
.w32-desktop[data-w32-os="win11"] .w32-menu-subpopup,
.w32-window[data-w32-os="win11"] .w32-menu-subpopup {
	background: rgba(249, 249, 249, 0.96);
	backdrop-filter: blur(16px) saturate(1.4);
	-webkit-backdrop-filter: blur(16px) saturate(1.4);
	border: 1px solid rgba(0, 0, 0, 0.08);
	border-radius: 8px;
	box-shadow: 0 8px 16px rgba(0, 0, 0, 0.14);
	padding: 4px;
	margin-top: 2px;
	min-width: 180px;
	font-family: "Segoe UI Variable", "Segoe UI", "Tahoma", sans-serif;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-item,
.w32-window[data-w32-os="win11"] .w32-menu-item {
	font-family: "Segoe UI Variable", "Segoe UI", "Tahoma", sans-serif;
	font-size: 13px;
	line-height: 18px;
	min-height: 22px;
	color: #1a1a1a;
	padding: 2px 12px 2px 6px;
	border-radius: 4px;
	transition: background-color 60ms ease;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-check,
.w32-window[data-w32-os="win11"] .w32-menu-check {
	width: 18px;
	margin-right: 4px;
	font-size: 12px;
	font-weight: 600;
	color: #1a1a1a;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-arrow,
.w32-window[data-w32-os="win11"] .w32-menu-arrow {
	font-size: 10px;
	color: rgba(0, 0, 0, 0.6);
}
.w32-desktop[data-w32-os="win11"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-desktop[data-w32-os="win11"] .w32-menu-item:hover:not(.w32-disabled),
.w32-window[data-w32-os="win11"] .w32-menu-item.w32-kbd-hot:not(.w32-disabled),
.w32-window[data-w32-os="win11"] .w32-menu-item:hover:not(.w32-disabled) {
	background: rgba(0, 0, 0, 0.04);
	color: #1a1a1a;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-item.w32-disabled,
.w32-window[data-w32-os="win11"] .w32-menu-item.w32-disabled {
	color: rgba(0, 0, 0, 0.36);
	text-shadow: none;
}
.w32-desktop[data-w32-os="win11"] .w32-menu-sep,
.w32-window[data-w32-os="win11"] .w32-menu-sep {
	height: 1px;
	margin: 4px 8px;
	border: none;
	background: rgba(0, 0, 0, 0.08);
}
.w32-desktop[data-w32-os="win11"] .w32-btn,
.w32-window[data-w32-os="win11"] .w32-btn,
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-btn {
	background: #fbfbfb;
	color: #1a1a1a;
	border: 1px solid rgba(0, 0, 0, 0.08);
	border-bottom-color: rgba(0, 0, 0, 0.16);
	border-radius: 4px;
	box-shadow: 0 1px 1px rgba(0, 0, 0, 0.04);
	padding: 0 8px;
	transition: background-color 80ms ease, border-color 80ms ease;
}
.w32-desktop[data-w32-os="win11"] .w32-btn:hover:not(:disabled),
.w32-window[data-w32-os="win11"] .w32-btn:hover:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-btn:hover:not(:disabled) {
	background: rgba(249, 249, 249, 0.96);
	border-color: rgba(0, 0, 0, 0.12);
}
.w32-desktop[data-w32-os="win11"] .w32-btn.w32-btn-default,
.w32-window[data-w32-os="win11"] .w32-btn.w32-btn-default,
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-btn.w32-btn-default {
	background: #0067c0;
	color: #ffffff;
	border: 1px solid #0067c0;
	box-shadow: none;
	outline: none;
}
.w32-desktop[data-w32-os="win11"] .w32-btn.w32-btn-default:hover:not(:disabled),
.w32-window[data-w32-os="win11"] .w32-btn.w32-btn-default:hover:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-btn.w32-btn-default:hover:not(:disabled) {
	background: #e0eef9;
	border-color: #005499;
	box-shadow: inset 0 0 0 1px #005499;
}
.w32-desktop[data-w32-os="win11"] .w32-btn:active:not(:disabled),
.w32-window[data-w32-os="win11"] .w32-btn:active:not(:disabled),
.w32-window.w32-shell-about[data-w32-os="win11"] .w32-btn:active:not(:disabled) {
	background: rgba(240, 240, 240, 0.9);
	color: rgba(0, 0, 0, 0.65);
	border: 1px solid rgba(0, 0, 0, 0.08);
	box-shadow: none;
	padding: 0 8px;
}
.w32-desktop[data-w32-os="win11"] .w32-tab-item,
.w32-window[data-w32-os="win11"] .w32-tab-item,
.w32-desktop[data-w32-os="win11"] .w32-tab-btn,
.w32-window[data-w32-os="win11"] .w32-tab-btn {
	background: transparent;
	color: #444444;
	border: 1px solid transparent;
	border-bottom: none;
	border-radius: 6px 6px 0 0;
	box-shadow: none;
	padding: 2px 10px;
}
.w32-desktop[data-w32-os="win11"] .w32-tab-item:hover:not(.w32-tab-active),
.w32-window[data-w32-os="win11"] .w32-tab-item:hover:not(.w32-tab-active) {
	background: rgba(0, 0, 0, 0.04);
	color: #1a1a1a;
}
.w32-desktop[data-w32-os="win11"] .w32-tab-item.w32-tab-active,
.w32-window[data-w32-os="win11"] .w32-tab-item.w32-tab-active {
	background: #ffffff;
	color: #1a1a1a;
	border-color: rgba(0, 0, 0, 0.08);
	box-shadow: inset 0 2px 0 #0067c0;
}
.w32-desktop[data-w32-os="win11"] .w32-tab-body,
.w32-window[data-w32-os="win11"] .w32-tab-body {
	background: #ffffff;
	border: 1px solid rgba(0, 0, 0, 0.08);
	border-radius: 6px;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win11"] .w32-edit,
.w32-window[data-w32-os="win11"] .w32-edit,
.w32-desktop[data-w32-os="win11"] .w32-listbox,
.w32-window[data-w32-os="win11"] .w32-listbox,
.w32-desktop[data-w32-os="win11"] .w32-combobox,
.w32-window[data-w32-os="win11"] .w32-combobox,
.w32-desktop[data-w32-os="win11"] .w32-listview,
.w32-window[data-w32-os="win11"] .w32-listview,
.w32-desktop[data-w32-os="win11"] .w32-treeview,
.w32-window[data-w32-os="win11"] .w32-treeview {
	background: #ffffff;
	border: 1px solid rgba(0, 0, 0, 0.09);
	border-bottom-color: rgba(0, 0, 0, 0.42);
	border-radius: 4px;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win11"] .w32-edit,
.w32-window[data-w32-os="win11"] .w32-edit {
	padding: 2px 6px;
}
.w32-desktop[data-w32-os="win11"] .w32-edit:focus,
.w32-window[data-w32-os="win11"] .w32-edit:focus {
	border-bottom: 2px solid #0067c0;
	padding-bottom: 1px;
}
.w32-desktop[data-w32-os="win11"] .w32-combobox,
.w32-window[data-w32-os="win11"] .w32-combobox {
	appearance: none;
	-webkit-appearance: none;
	background-color: rgba(255, 255, 255, 0.85);
	background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%235c5c5c' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
	background-repeat: no-repeat;
	background-position: right 8px center;
	background-size: 10px 6px;
	padding: 2px 24px 2px 8px;
	border: 1px solid rgba(0, 0, 0, 0.09);
	border-bottom-color: rgba(0, 0, 0, 0.16);
	border-radius: 4px;
	box-shadow: 0 1px 1px rgba(0, 0, 0, 0.03);
}
.w32-desktop[data-w32-os="win11"] .w32-combobox:hover,
.w32-window[data-w32-os="win11"] .w32-combobox:hover {
	background-color: rgba(249, 249, 249, 0.96);
	border-color: rgba(0, 0, 0, 0.12);
}
.w32-desktop[data-w32-os="win11"] .w32-combobox:focus,
.w32-window[data-w32-os="win11"] .w32-combobox:focus {
	background-color: #ffffff;
	border-bottom: 2px solid #0067c0;
	padding-bottom: 1px;
}
.w32-desktop[data-w32-os="win11"] .w32-lv-header,
.w32-window[data-w32-os="win11"] .w32-lv-header,
.w32-desktop[data-w32-os="win11"] .w32-header,
.w32-window[data-w32-os="win11"] .w32-header {
	background: #fafafa;
	border-bottom: 1px solid rgba(0, 0, 0, 0.08);
}
.w32-desktop[data-w32-os="win11"] .w32-lv-col,
.w32-window[data-w32-os="win11"] .w32-lv-col,
.w32-desktop[data-w32-os="win11"] .w32-header-item,
.w32-window[data-w32-os="win11"] .w32-header-item {
	background: #fafafa;
	color: #444444;
	border: none;
	border-right: 1px solid rgba(0, 0, 0, 0.06);
	box-shadow: none;
}
.w32-desktop[data-w32-os="win11"] .w32-statusbar,
.w32-window[data-w32-os="win11"] .w32-statusbar {
	background: #f3f3f3;
	border-top: 1px solid #e0e0e0;
}
.w32-desktop[data-w32-os="win11"] .w32-statusbar-pane,
.w32-window[data-w32-os="win11"] .w32-statusbar-pane {
	border: none;
	border-right: 1px solid rgba(0, 0, 0, 0.08);
	color: #444444;
}
.w32-desktop[data-w32-os="win11"] .w32-statusbar-pane:last-of-type,
.w32-window[data-w32-os="win11"] .w32-statusbar-pane:last-of-type {
	border-right: none;
}
.w32-desktop[data-w32-os="win11"] .w32-check-label,
.w32-window[data-w32-os="win11"] .w32-check-label {
	gap: 6px;
	color: #1a1a1a;
}
.w32-desktop[data-w32-os="win11"] .w32-check-label input,
.w32-window[data-w32-os="win11"] .w32-check-label input {
	width: 14px;
	height: 14px;
	vertical-align: middle;
	accent-color: #0067c0;
}
.w32-desktop[data-w32-os="win11"] .w32-textarea::-webkit-scrollbar,
.w32-desktop[data-w32-os="win11"] .w32-listbox::-webkit-scrollbar,
.w32-desktop[data-w32-os="win11"] .w32-treeview::-webkit-scrollbar,
.w32-desktop[data-w32-os="win11"] .w32-listview::-webkit-scrollbar,
.w32-desktop[data-w32-os="win11"] .w32-lv-body::-webkit-scrollbar,
.w32-desktop[data-w32-os="win11"] .w32-window::-webkit-scrollbar,
.w32-desktop[data-w32-os="win11"] .w32-client::-webkit-scrollbar {
	width: 12px;
	height: 12px;
}
.w32-desktop[data-w32-os="win11"] .w32-textarea::-webkit-scrollbar-thumb,
.w32-desktop[data-w32-os="win11"] .w32-listbox::-webkit-scrollbar-thumb,
.w32-desktop[data-w32-os="win11"] .w32-treeview::-webkit-scrollbar-thumb,
.w32-desktop[data-w32-os="win11"] .w32-listview::-webkit-scrollbar-thumb,
.w32-desktop[data-w32-os="win11"] .w32-lv-body::-webkit-scrollbar-thumb,
.w32-desktop[data-w32-os="win11"] .w32-window::-webkit-scrollbar-thumb,
.w32-desktop[data-w32-os="win11"] .w32-client::-webkit-scrollbar-thumb {
	border: 3px solid transparent;
	border-radius: 6px;
	background-clip: padding-box;
	background-color: rgba(96, 96, 96, 0.52);
}
.w32-desktop[data-w32-os="win11"] .w32-groupbox,
.w32-window[data-w32-os="win11"] .w32-groupbox {
	border: 1px solid rgba(0, 0, 0, 0.08);
	border-radius: 6px;
	box-shadow: none;
}
.w32-desktop[data-w32-os="win11"] .w32-groupbox > legend,
.w32-window[data-w32-os="win11"] .w32-groupbox > legend {
	color: #1a1a1a;
	background: transparent;
}
.w32-desktop[data-w32-os="win11"] .w32-progress,
.w32-window[data-w32-os="win11"] .w32-progress {
	background: rgba(0, 0, 0, 0.08);
	border: none;
	border-radius: 999px;
	padding: 0;
}
.w32-desktop[data-w32-os="win11"] .w32-progress-fill,
.w32-window[data-w32-os="win11"] .w32-progress-fill {
	background: #0067c0;
	border-radius: 999px;
}
.w32-window.w32-shell-about[data-w32-os="win11"] > .w32-client {
	background: #f3f3f3;
}
`;

// Parse Win32 mnemonic labels ("&File" -> <u>F</u>ile, "&&" -> "&").
function appendMnemonicNodes(doc: Document, target: HTMLElement, text: string): void {
	let i = 0;
	let underlined = false;
	while (i < text.length) {
		const ch = text[i];
		if (ch === '&' && i + 1 < text.length) {
			const next = text[i + 1];
			if (next === '&') {
				target.appendChild(doc.createTextNode('&'));
				i += 2;
				continue;
			}
			if (!underlined) {
				const u = doc.createElement('u');
				u.textContent = next;
				target.appendChild(u);
				underlined = true;
				i += 2;
				continue;
			}
		}
		target.appendChild(doc.createTextNode(ch));
		i++;
	}
}

function renderMnemonicText(doc: Document, target: HTMLElement, text: string): void {
	target.textContent = '';
	appendMnemonicNodes(doc, target, text);
}

export function getWinXpMessageBoxIconUrl(mbType: number): string | null {
	switch (mbType & 0x00f0) {
		case 0x0010: // MB_ICONHAND / MB_ICONERROR / MB_ICONSTOP
			return '/icons/windows-xp/dialog-error.png';
		case 0x0020: // MB_ICONQUESTION
			return '/icons/windows-xp/dialog-question.png';
		case 0x0030: // MB_ICONEXCLAMATION / MB_ICONWARNING
			return '/icons/windows-xp/dialog-warning.png';
		case 0x0040: // MB_ICONASTERISK / MB_ICONINFORMATION
			return '/icons/windows-xp/dialog-information.png';
		default:
			return null;
	}
}

function sanitizeHttpUrl(rawUrl: string): string | null {
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return parsed.href;
		}
		return null;
	} catch {
		return null;
	}
}

// Safely parse Win32 SysLink / Link Window / STATIC `<A HREF="...">...</A>` markup
// into DOM nodes (never innerHTML), strictly allowing only http: and https: URLs.
export function renderWin32TextWithLinks(
	doc: Document,
	target: HTMLElement,
	text: string,
	parseMnemonics = false,
): void {
	target.textContent = '';
	const appendPlain = (segment: string): void => {
		if (!segment) return;
		if (parseMnemonics) {
			appendMnemonicNodes(doc, target, segment);
		} else {
			target.appendChild(doc.createTextNode(segment));
		}
	};

	const openRe = /<a\b([^>]*?)(?:>|$)/gi;
	let cursor = 0;
	let match: RegExpExecArray | null;
	while ((match = openRe.exec(text)) !== null) {
		const matchStart = match.index;
		if (matchStart > cursor) {
			appendPlain(text.slice(cursor, matchStart));
		}
		const attrs = match[1] ?? '';
		const openEnd = openRe.lastIndex;
		const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i.exec(attrs);
		const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : '';
		const safeHref = sanitizeHttpUrl(rawHref);

		const closeRe = /<\/a\s*>/gi;
		closeRe.lastIndex = openEnd;
		const closeMatch = closeRe.exec(text);
		let label: string;
		if (closeMatch) {
			label = text.slice(openEnd, closeMatch.index);
			cursor = closeRe.lastIndex;
			openRe.lastIndex = cursor;
		} else {
			// Truncated or unclosed <A HREF="..."> tag: render remaining text (or URL) gracefully.
			label = text.slice(openEnd).trim();
			cursor = text.length;
			openRe.lastIndex = cursor;
		}

		if (safeHref) {
			const a = doc.createElement('a');
			a.className = 'w32-link';
			a.href = safeHref;
			a.target = '_blank';
			a.rel = 'noopener noreferrer';
			a.textContent = label || safeHref;
			target.appendChild(a);
		} else if (label) {
			appendPlain(label);
		}
	}
	if (cursor < text.length) {
		appendPlain(text.slice(cursor));
	}
}

// Map DOM KeyboardEvent to Win32 virtual-key code (VK_*).
export function domKeyToWin32Vk(ev: KeyboardEvent): number {
	if (ev.key.length === 1) {
		const code = ev.key.toUpperCase().charCodeAt(0);
		if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || code === 0x20) {
			return code;
		}
	}
	switch (ev.key) {
		case 'Backspace':
			return 0x08;
		case 'Tab':
			return 0x09;
		case 'Enter':
			return 0x0d;
		case 'Shift':
			return 0x10;
		case 'Control':
			return 0x11;
		case 'Alt':
			return 0x12;
		case 'Pause':
			return 0x13;
		case 'CapsLock':
			return 0x14;
		case 'Escape':
			return 0x1b;
		case 'PageUp':
			return 0x21;
		case 'PageDown':
			return 0x22;
		case 'End':
			return 0x23;
		case 'Home':
			return 0x24;
		case 'ArrowLeft':
			return 0x25;
		case 'ArrowUp':
			return 0x26;
		case 'ArrowRight':
			return 0x27;
		case 'ArrowDown':
			return 0x28;
		case 'Insert':
			return 0x2d;
		case 'Delete':
			return 0x2e;
		default: {
			if (/^F([1-9]|1[0-2])$/.test(ev.key)) {
				return 0x6f + Number(ev.key.slice(1));
			}
			return ev.keyCode & 0xff;
		}
	}
}

function mouseButtonsToWin32Mk(ev: MouseEvent): number {
	let mk = 0;
	if (ev.buttons & 1) mk |= MK_LBUTTON;
	if (ev.buttons & 2) mk |= MK_RBUTTON;
	if (ev.buttons & 4) mk |= MK_MBUTTON;
	if (ev.shiftKey) mk |= MK_SHIFT;
	if (ev.ctrlKey) mk |= MK_CONTROL;
	return mk;
}

const VK_TO_SCANCODE: Record<number, number> = {
	0x08: 0x0e, // Backspace
	0x09: 0x0f, // Tab
	0x0d: 0x1c, // Enter
	0x10: 0x2a, // Shift
	0x11: 0x1d, // Control
	0x12: 0x38, // Alt
	0x1b: 0x01, // Escape
	0x20: 0x39, // Space
	0x25: 0x4b, // Left
	0x26: 0x48, // Up
	0x27: 0x4d, // Right
	0x28: 0x50, // Down
	0x30: 0x0b, 0x31: 0x02, 0x32: 0x03, 0x33: 0x04, 0x34: 0x05,
	0x35: 0x06, 0x36: 0x07, 0x37: 0x08, 0x38: 0x09, 0x39: 0x0a,
	0x41: 0x1e, 0x42: 0x30, 0x43: 0x2e, 0x44: 0x20, 0x45: 0x12,
	0x46: 0x21, 0x47: 0x22, 0x48: 0x23, 0x49: 0x17, 0x4a: 0x24,
	0x4b: 0x25, 0x4c: 0x26, 0x4d: 0x32, 0x4e: 0x31, 0x4f: 0x18,
	0x50: 0x19, 0x51: 0x10, 0x52: 0x13, 0x53: 0x1f, 0x54: 0x14,
	0x55: 0x16, 0x56: 0x2f, 0x57: 0x11, 0x58: 0x2d, 0x59: 0x15,
	0x5a: 0x2c,
};

function makeWin32KeyLParam(vk: number, isUp: boolean, altDown = false): number {
	const scan = VK_TO_SCANCODE[vk & 0xff] ?? 0;
	const isExtended = vk === 0x25 || vk === 0x26 || vk === 0x27 || vk === 0x28 || vk === 0x2d || vk === 0x2e;
	let lParam = 1 | ((scan & 0xff) << 16);
	if (isExtended) lParam |= 1 << 24;
	// context code: Alt is held, which makes the message WM_SYSKEYDOWN/UP or WM_SYSCHAR
	if (altDown) lParam |= 1 << 29;
	if (isUp) lParam |= (1 << 30) | (1 << 31);
	return lParam >>> 0;
}

// Alt with Ctrl is AltGr on international layouts, which Windows reports as plain keys
function isAltContext(ev: KeyboardEvent): boolean {
	return ev.altKey && !ev.ctrlKey && !ev.metaKey;
}

function shouldPreventGameKeyDefault(ev: KeyboardEvent): boolean {
	switch (ev.key) {
		case 'ArrowUp':
		case 'ArrowDown':
		case 'ArrowLeft':
		case 'ArrowRight':
		case ' ':
		case 'Tab':
		case 'Alt':
		case 'Control':
		case 'Backspace':
			return true;
		default:
			return false;
	}
}

function isWin32AppShortcut(ev: KeyboardEvent): boolean {
	if (ev.key === 'F1' || ev.key === 'F3' || ev.key === 'F5' || ev.key === 'F10') {
		return true;
	}
	// Alt+key belongs to the guest (menu mnemonics, Alt+F4, FALT accelerators), not to
	// the browser's own menu; Alt+Tab stays with the host
	if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.key !== 'Alt' && ev.key !== 'Tab') {
		return true;
	}
	if (ev.ctrlKey && !ev.altKey && !ev.metaKey) {
		const k = ev.key.toLowerCase();
		if (k === 's' || k === 'o' || k === 'f' || k === 'h' || k === 'g' || k === 'n' || k === 'p') {
			return true;
		}
	}
	return false;
}

// WebAudio PCM player for winmm.dll / dsound.dll audio packets.
export class Win32WebAudioPlayer {
	private ctx: AudioContext | null = null;
	private nextPlayTime = 0;

	private ensureContext(sampleRate: number): AudioContext | null {
		if (this.ctx) {
			if (this.ctx.state === 'suspended') {
				void this.ctx.resume().catch(() => {});
			}
			return this.ctx;
		}
		const g = globalThis as unknown as {
			AudioContext?: typeof AudioContext;
			webkitAudioContext?: typeof AudioContext;
		};
		const Ctor = g.AudioContext ?? g.webkitAudioContext;
		if (!Ctor) return null;
		try {
			this.ctx = new Ctor({ sampleRate });
			return this.ctx;
		} catch {
			try {
				this.ctx = new Ctor();
				return this.ctx;
			} catch {
				return null;
			}
		}
	}

	play(
		sampleRate: number,
		channels: number,
		format: 'f32' | 'i16',
		pcm: ArrayBuffer | Float32Array | Int16Array,
	): void {
		const chCount = Math.max(1, Math.min(8, Math.trunc(channels || 1)));
		const rate = Math.max(8000, Math.min(192000, Math.trunc(sampleRate || 44100)));
		const ctx = this.ensureContext(rate);
		if (!ctx) return;

		let interleaved: Float32Array;
		if (format === 'f32') {
			interleaved = pcm instanceof Float32Array
				? pcm
				: pcm instanceof Int16Array
					? Float32Array.from(pcm, (s) => s / 32768)
					: new Float32Array(pcm);
		} else {
			const i16 = pcm instanceof Int16Array
				? pcm
				: pcm instanceof Float32Array
					? Int16Array.from(pcm, (s) => Math.max(-32768, Math.min(32767, Math.round(s * 32767))))
					: new Int16Array(pcm);
			interleaved = new Float32Array(i16.length);
			for (let i = 0; i < i16.length; i++) {
				interleaved[i] = i16[i] / 32768;
			}
		}

		const frameCount = Math.floor(interleaved.length / chCount);
		if (frameCount <= 0) return;

		const buffer = ctx.createBuffer(chCount, frameCount, rate);
		for (let ch = 0; ch < chCount; ch++) {
			const out = buffer.getChannelData(ch);
			for (let i = 0; i < frameCount; i++) {
				out[i] = interleaved[i * chCount + ch];
			}
		}

		const source = ctx.createBufferSource();
		source.buffer = buffer;
		source.connect(ctx.destination);

		const now = ctx.currentTime;
		if (this.nextPlayTime < now) {
			this.nextPlayTime = now;
		}
		source.start(this.nextPlayTime);
		this.nextPlayTime += buffer.duration;
	}

	close(): void {
		if (this.ctx) {
			void this.ctx.close().catch(() => {});
			this.ctx = null;
			this.nextPlayTime = 0;
		}
	}
}

function osProfileToWinTheme(profile: Win32CompatProfile): Win32WindowsTheme {
	switch (profile) {
		case 'win11':
			return 'mica11';
		case 'win10':
		case 'win81':
			return 'fluent10';
		case 'win7':
			return 'aero';
		case 'winxp':
			return 'luna-blue';
		default:
			return 'classic';
	}
}

export class Win32HtmlRenderer {
	readonly container: HTMLElement;
	readonly desktopEl: HTMLDivElement;
	readonly audio: Win32WebAudioPlayer;
	private readonly doc: Document;
	private readonly osProfile: Win32CompatProfile | undefined;
	private readonly windows = new Map<number, WindowDomRecord>();
	private readonly childCanvases = new Map<number, ChildCanvasRecord>();
	private readonly fbCache = new Map<number, CachedFramebuffer>();
	private fbRevision = 1;
	private windowSyncPass = 0;
	private lastRenderedTreeRef: Win32WindowTreeSnapshot | null = null;
	private lastRenderedFbRevision = -1;
	private closedByUserVersion = 0;
	private lastRenderedClosedVersion = -1;
	// windows whose newest framebuffer has not reached its canvas yet, flushed once per frame
	private readonly pendingBlits = new Set<number>();
	private blitFrame = 0;
	private blitFallbackTimer: ReturnType<typeof setTimeout> | null = null;
	private activeContextMenuEl: HTMLElement | null = null;
	private cachedStartMenu: {
		profile: Win32CompatProfile;
		el: HTMLDivElement;
		setHwnd: (hwnd: number) => void;
		reset: () => void;
		applySearch: (query: string) => void;
		focusSearch: () => void;
		position: () => void;
	} | null = null;
	private cachedQuickFlyout: {
		profile: Win32CompatProfile;
		el: HTMLDivElement;
	} | null = null;
	private lastClockTimeStr = '';
	private lastClockDateStr = '';
	private activeTrayFlyoutEl: HTMLElement | null = null;
	private activeTrayFlyoutKind: 'clock' | 'quick' | null = null;
	private trayFlyoutClockTimer: ReturnType<typeof setInterval> | null = null;
	private taskbarClockTimer: ReturnType<typeof setInterval> | null = null;
	private taskbarClockEls: Array<{ timeEl: HTMLElement; dateEl: HTMLElement }> = [];
	private shellTaskbarHwnd = 0;
	private quickSettingsState = {
		wifi: true,
		bluetooth: true,
		airplane: false,
		batterySaver: false,
		nightLight: false,
		accessibility: false,
		volume: 75,
		brightness: 85,
		muted: false,
	};
	private lastContextMenuId = 0;
	private readonly enableAudio: boolean;
	private readonly embedded: boolean;
	private readonly desktopShell: boolean;
	private readonly preferGdiListView: boolean;
	private onHostMessage: ((msg: X86HleHostMessage) => void) | null;
	private readonly onTitleChange: ((title: string) => void) | null;
	private readonly createSecondaryWindowHost:
		| ((snap: Win32WindowSnapshot, onUserClose: () => void) => Win32SecondaryWindowHost | null)
		| null;
	private readonly closedByUserHwnds = new Set<number>();
	private primaryEmbeddedHwnd = 0;
	private lastReportedTitle = '';
	private activeHwnd = 0;
	private zCounter = 100;
	private openMenuEl: HTMLElement | null = null;
	// keyboard menu loop entered by SC_KEYMENU: the hot top-level item, and the stack of
	// popups opened from the keyboard with the hot row of each
	private kbdMenu: { rec: WindowDomRecord; hwnd: number; top: HTMLElement; rows: HTMLElement[] } | null = null;
	private kbdMenuKeyHandler: ((ev: KeyboardEvent) => void) | null = null;
	private openMenuViaHover = false;
	private openMenuHwnd = 0;
	private openMenuIndex = -1;
	private attachedKernel: X86HleKernel | null = null;
	private remoteKernel = false;
	private activeDragCleanup: (() => void) | null = null;
	private pendingMove: { hwnd: number; x: number; y: number; buttons: number } | null = null;
	private moveFlushRaf = 0;
	private moveFlushTimer: ReturnType<typeof setTimeout> | null = null;
	private rectCache = new WeakMap<HTMLElement, DOMRect>();
	private readonly observedRectEls = new Set<HTMLElement>();
	private rectResizeObserver: ResizeObserver | null = null;
	private readonly docClickHandler: (ev: MouseEvent) => void;
	private readonly docKeyHandler: (ev: KeyboardEvent) => void;
	private readonly invalidateRectsHandler: () => void;

	constructor(container: HTMLElement, options: Win32HtmlRendererOptions = {}) {
		this.container = container;
		this.doc = container.ownerDocument;
		this.onHostMessage = options.onHostMessage ?? null;
		this.onTitleChange = options.onTitleChange ?? null;
		this.createSecondaryWindowHost = options.createSecondaryWindowHost ?? null;
		this.enableAudio = options.enableAudio ?? true;
		this.embedded = options.embedded ?? false;
		this.desktopShell = options.desktopShell ?? false;
		this.preferGdiListView = options.preferGdiListView ?? false;
		this.audio = new Win32WebAudioPlayer();

		if (options.autoInjectStyles ?? true) {
			this.injectStyles();
		}

		const theme = options.theme ?? 'win2k';
		this.osProfile = options.osProfile;
		this.desktopEl = this.doc.createElement('div');
		this.desktopEl.className = this.embedded
			? `w32-desktop w32-theme-${theme} w32-embedded`
			: this.desktopShell
				? `w32-desktop w32-theme-${theme} w32-desktop-shell`
				: `w32-desktop w32-theme-${theme}`;
		this.desktopEl.dataset.winTheme =
			options.winTheme ?? (this.osProfile ? osProfileToWinTheme(this.osProfile) : 'luna-blue');
		if (this.osProfile) {
			this.desktopEl.dataset.w32Os = this.osProfile;
		}
		if (this.embedded) {
			const hostStudioTheme = resolveHostStudioTheme(this.doc.defaultView, this.doc);
			if (hostStudioTheme) {
				this.setStudioTheme(hostStudioTheme);
			}
		}
		this.desktopEl.addEventListener('contextmenu', (ev: MouseEvent) => {
			ev.preventDefault();
		});
		this.container.appendChild(this.desktopEl);

		this.docClickHandler = (ev: MouseEvent) => {
			const target = ev.target as Node | null;
			if (this.openMenuEl && !this.openMenuEl.contains(target)) {
				this.closeOpenMenu();
			}
			if (this.activeContextMenuEl && !this.activeContextMenuEl.contains(target)) {
				const el = target as HTMLElement | null;
				if (
					!el?.closest('.w32-shell-start-btn') &&
					!el?.closest('.w32-tb-win10-search') &&
					!el?.closest('.w32-tb-win11-center') &&
					!el?.closest('.w32-tb-win81-start')
				) {
					this.closeContextMenu();
				}
			}
			if (this.activeTrayFlyoutEl && !this.activeTrayFlyoutEl.contains(target)) {
				const el = target as HTMLElement | null;
				if (!el?.closest('.w32-tb-tray')) {
					this.closeTrayFlyout();
				}
			}
		};
		this.docKeyHandler = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				if (this.openMenuEl) this.closeOpenMenu();
				if (this.activeContextMenuEl) this.closeContextMenu();
				if (this.activeTrayFlyoutEl) this.closeTrayFlyout();
			}
		};
		this.doc.addEventListener('mousedown', this.docClickHandler);
		this.doc.addEventListener('keydown', this.docKeyHandler);
		this.invalidateRectsHandler = () => {
			this.invalidateAllRects();
		};
		this.observeRectElement(this.desktopEl);
		this.desktopEl.addEventListener('scroll', this.invalidateRectsHandler, { passive: true });
		const view = this.doc.defaultView;
		if (view && typeof view.addEventListener === 'function') {
			view.addEventListener('resize', this.invalidateRectsHandler, { passive: true });
			view.addEventListener('scroll', this.invalidateRectsHandler, { passive: true });
		}
	}

	private ensureRectObserver(): ResizeObserver | null {
		if (this.rectResizeObserver) return this.rectResizeObserver;
		const view = this.doc.defaultView as (Window & { ResizeObserver?: typeof ResizeObserver }) | null;
		const RO = view?.ResizeObserver ?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
		if (!RO) return null;
		this.rectResizeObserver = new RO((entries) => {
			let desktopResized = false;
			for (const entry of entries) {
				const el = entry.target as HTMLElement;
				this.rectCache.delete(el);
				if (el === this.desktopEl) desktopResized = true;
			}
			if (desktopResized) {
				this.invalidateAllRects();
			}
		});
		return this.rectResizeObserver;
	}

	private observeRectElement(el: HTMLElement): void {
		if (this.observedRectEls.has(el)) return;
		this.observedRectEls.add(el);
		this.ensureRectObserver()?.observe(el);
	}

	private unobserveRectElement(el: HTMLElement): void {
		if (!this.observedRectEls.delete(el)) return;
		this.rectResizeObserver?.unobserve(el);
		this.rectCache.delete(el);
	}

	private invalidateRect(el: HTMLElement): void {
		this.rectCache.delete(el);
	}

	public invalidateRectCache(): void {
		this.rectCache = new WeakMap<HTMLElement, DOMRect>();
	}

	private isScaledViewport(): boolean {
		return (
			this.container.dataset.scaledViewport === '1' ||
			this.desktopEl.dataset.scaledViewport === '1'
		);
	}

	private invalidateAllRects(): void {
		for (const el of this.observedRectEls) {
			this.rectCache.delete(el);
		}
	}

	private invalidateWindowRects(rec: WindowDomRecord): void {
		this.rectCache.delete(rec.canvas);
		for (const childHwnd of rec.controls.keys()) {
			const childRec = this.childCanvases.get(childHwnd);
			if (childRec) {
				this.rectCache.delete(childRec.canvas);
			}
		}
	}

	private getCachedRect(el: HTMLElement): DOMRect {
		// Scaled viewports (e.g. CE 1.0) can move or transform without resizing child canvases,
		// leaving cached DOMRects stale after maximize, restore, or window drags.
		if (this.isScaledViewport()) {
			return el.getBoundingClientRect();
		}
		let rect = this.rectCache.get(el);
		if (!rect) {
			rect = el.getBoundingClientRect();
			this.rectCache.set(el, rect);
			this.observeRectElement(el);
		}
		return rect;
	}

	private closeOpenMenu(): void {
		if (this.openMenuEl) {
			this.openMenuEl.classList.remove('w32-open');
			this.openMenuEl = null;
		}
		this.openMenuViaHover = false;
		this.openMenuHwnd = 0;
		this.openMenuIndex = -1;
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

	private applyControlFont(el: HTMLElement, font?: Win32FontSnapshot): void {
		if (!font) {
			setNormalizedStyleIfChanged(el, 'font-family', '');
			setStyleIfChanged(el, 'font-size', '');
			setStyleIfChanged(el, 'font-weight', '');
			setStyleIfChanged(el, 'font-style', '');
			setStyleIfChanged(el, 'text-decoration', '');
			return;
		}
		const safeFace = (font.faceName || 'MS Sans Serif').replace(/["';\\\r\n]/g, '').trim() || 'MS Sans Serif';
		const lower = safeFace.toLowerCase();
		let stack: string;
		if (
			lower.includes('mono') ||
			lower.includes('courier') ||
			lower.includes('consolas') ||
			lower.includes('fixedsys') ||
			lower.includes('terminal') ||
			lower.includes('lucida console')
		) {
			stack = `"${safeFace}", "Liberation Mono", "DejaVu Sans Mono", monospace`;
		} else if (
			!lower.includes('sans') &&
			(lower.includes('serif') ||
				lower.includes('times') ||
				lower.includes('georgia') ||
				lower.includes('cambria') ||
				lower.includes('palatino'))
		) {
			stack = `"${safeFace}", "Liberation Serif", "DejaVu Serif", serif`;
		} else if (lower.includes('comic')) {
			stack = `"${safeFace}", "Comic Neue", cursive`;
		} else {
			stack = `"${safeFace}", "Liberation Sans", "DejaVu Sans", sans-serif`;
		}
		setNormalizedStyleIfChanged(el, 'font-family', stack);
		setStyleIfChanged(el, 'font-size', `${Math.max(8, Math.min(160, Math.round(font.heightPx || 12)))}px`);
		setStyleIfChanged(el, 'font-weight', font.weight >= 600 ? '700' : '400');
		setStyleIfChanged(el, 'font-style', font.italic ? 'italic' : 'normal');
		const decos: string[] = [];
		if (font.underline) decos.push('underline');
		if (font.strikeOut) decos.push('line-through');
		setStyleIfChanged(el, 'text-decoration', decos.length > 0 ? decos.join(' ') : 'none');
	}

	private emitMenuOpen(hwnd: number, hmenu: number, subMenu: number, index: number): void {
		const msg = { type: 'menu-open', hwnd, hmenu, subMenu, index } as unknown as X86HleHostMessage;
		this.emitHostMessage(msg);
	}

	private preDecodeElementIcons(root: HTMLElement): void {
		if (typeof root.querySelectorAll !== 'function') return;
		for (const node of root.querySelectorAll('img')) {
			const img = node as HTMLImageElement;
			img.decoding = 'async';
			img.loading = 'eager';
			if (typeof img.decode === 'function') {
				img.decode().catch(() => {});
			}
		}
	}

	private setStartButtonsExpanded(expanded: boolean): void {
		if (typeof this.desktopEl.querySelectorAll !== 'function') return;
		const selector = '.w32-shell-start-btn, .w32-tb-win81-start, .w32-tb-win11-btn[title="Start"]';
		for (const node of this.desktopEl.querySelectorAll(selector)) {
			const btn = node as HTMLElement;
			btn.classList.toggle('is-open', expanded);
			btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
		}
	}

	private closeContextMenu(): void {
		if (this.activeContextMenuEl) {
			if (this.cachedStartMenu && this.activeContextMenuEl === this.cachedStartMenu.el) {
				this.cachedStartMenu.el.hidden = true;
				this.cachedStartMenu.el.classList.add('w32-sm-hidden');
				this.cachedStartMenu.el.classList.remove('start-menu--open');
				this.cachedStartMenu.el.setAttribute('data-open', 'false');
				this.cachedStartMenu.reset();
				this.setStartButtonsExpanded(false);
			} else {
				this.activeContextMenuEl.remove();
			}
			this.activeContextMenuEl = null;
		}
	}

	private closeTrayFlyout(): void {
		if (this.trayFlyoutClockTimer !== null) {
			clearInterval(this.trayFlyoutClockTimer);
			this.trayFlyoutClockTimer = null;
		}
		if (this.activeTrayFlyoutEl) {
			if (this.cachedQuickFlyout && this.activeTrayFlyoutEl === this.cachedQuickFlyout.el) {
				this.cachedQuickFlyout.el.hidden = true;
				this.cachedQuickFlyout.el.classList.add('w32-flyout-hidden');
			} else {
				this.activeTrayFlyoutEl.remove();
			}
			this.activeTrayFlyoutEl = null;
		}
		this.activeTrayFlyoutKind = null;
	}

	private getShellTaskbarHeight(profile: Win32CompatProfile): number {
		if (profile === 'win11') return 48;
		if (profile === 'win7' || profile === 'win81' || profile === 'win10') return 40;
		if (profile === 'winxp') return 30;
		return 28;
	}

	private resolveDesktopRealIcon(label: string): string {
		const classic = this.resolveClassicDesktopIcon(label);
		if (classic) return classic;
		const osDir =
			this.osProfile === 'win7'
				? 'win7'
				: this.osProfile === 'win81'
					? 'win81'
					: this.osProfile === 'win10'
						? 'win10'
						: this.osProfile === 'win11'
							? 'win11'
							: 'winxp';
		const lower = label.toLowerCase();
		if (lower.includes('computer') || lower.includes('this pc') || lower.includes('desktop') || lower.includes('winver') || lower.includes('system')) {
			return `/icons/windows-real/${osDir}/computer.png`;
		}
		if (lower.includes('recycle')) return `/icons/windows-real/${osDir}/recycle-bin-empty.png`;
		if (lower.includes('network')) return `/icons/windows-real/${osDir}/network.png`;
		if (lower.includes('document') || lower.includes('picture') || lower.includes('music') || lower.includes('user')) {
			return osDir === 'winxp' ? '/icons/windows-real/winxp/folder.png' : `/icons/windows-real/${osDir}/user-folder.png`;
		}
		if (lower.includes('notepad') || lower.includes('wordpad') || lower.includes('readme')) {
			return `/icons/windows-real/${osDir}/notepad.png`;
		}
		if (lower.includes('paint') || lower.includes('snipping')) return `/icons/windows-real/${osDir}/mspaint.png`;
		if (lower.includes('calc')) return `/icons/windows-real/${osDir}/calc.png`;
		if (lower.includes('command') || lower.includes('cmd') || lower.includes('powershell') || lower.includes('run')) {
			return `/icons/windows-real/${osDir}/cmd.png`;
		}
		if (
			lower.includes('control') ||
			lower.includes('setting') ||
			lower.includes('task') ||
			lower.includes('printer') ||
			lower.includes('device') ||
			lower.includes('regedit') ||
			lower.includes('registry')
		) {
			return `/icons/windows-real/${osDir}/control-panel.png`;
		}
		if (lower.includes('explorer') || lower.includes('internet') || lower.includes('games')) {
			return osDir === 'winxp' ? '/icons/windows-real/winxp/folder.png' : `/icons/windows-real/${osDir}/explorer.png`;
		}
		return `/icons/windows-real/${osDir}/folder.png`;
	}

	// Windows 95 through 2000 desktops took the XP Luna icons; these eras have their own
	// 32x32 sets extracted from shell32.dll, explorer.exe and the applets
	// (public/icons/windows-real/<era>/<name>-32.png)
	private resolveClassicDesktopIcon(label: string): string | null {
		const era = this.osProfile;
		if (era !== 'win95' && era !== 'win98' && era !== 'winme' && era !== 'winnt4' && era !== 'win2k') return null;
		const lower = label.toLowerCase();
		const hasMyDocuments = era === 'win98' || era === 'winme' || era === 'win2k';
		let name = 'folder';
		if (lower.includes('computer')) name = 'computer';
		else if (lower.includes('recycle')) name = 'recycle-bin';
		else if (lower.includes('network')) name = 'network';
		else if (lower.includes('internet') || lower.includes('iexplore')) name = 'iexplore';
		else if (lower.includes('document')) name = hasMyDocuments ? 'my-documents' : 'folder';
		else if (lower.includes('notepad')) name = 'notepad';
		else if (lower.includes('paint')) name = 'paint';
		else if (lower.includes('calc')) name = 'calc';
		else if (lower.includes('control')) name = 'control-panel';
		else if (lower.includes('printer')) name = 'printer';
		else if (lower.includes('explorer')) name = 'explorer';
		else if (lower.includes('command') || lower.includes('ms-dos')) name = 'ms-dos';
		return `/icons/windows-real/${era}/${name}-32.png`;
	}

	private prewarmStartMenu(): void {
		if (!this.desktopShell) return;
		const profile = this.osProfile ?? 'winxp';
		this.ensureCachedFlagshipStartMenu(profile, this.shellTaskbarHwnd || this.activeHwnd || 0);
	}

	private renderFlagshipStartMenu(
		cm: Win32ContextMenuSnapshot,
		options: { initialSearchQuery?: string; focusSearch?: boolean } = {},
	): void {
		this.closeTrayFlyout();
		const profile = this.osProfile ?? 'winxp';
		const cached = this.ensureCachedFlagshipStartMenu(profile, cm.hwnd);
		cached.setHwnd(cm.hwnd);
		cached.reset();
		cached.position();
		cached.el.hidden = false;
		cached.el.classList.remove('w32-sm-hidden');
		cached.el.classList.add('start-menu--open');
		cached.el.setAttribute('data-open', 'true');
		this.activeContextMenuEl = cached.el;
		this.setStartButtonsExpanded(true);
		if (options.initialSearchQuery) {
			cached.applySearch(options.initialSearchQuery);
		}
		if (options.focusSearch) {
			cached.focusSearch();
		}
	}

	private ensureCachedFlagshipStartMenu(
		profile: Win32CompatProfile,
		initialHwnd: number,
	): NonNullable<Win32HtmlRenderer['cachedStartMenu']> {
		if (this.cachedStartMenu && this.cachedStartMenu.profile === profile) {
			return this.cachedStartMenu;
		}
		if (this.cachedStartMenu) {
			this.cachedStartMenu.el.remove();
			this.cachedStartMenu = null;
		}
		let activeMenuHwnd = initialHwnd;
		let resetHook = (): void => {};
		let applySearchHook = (_query: string): void => {};
		let focusSearchHook = (): void => {};
		let positionHook = (): void => {};

		const menu = this.doc.createElement('div');
		const dispatchCmd = (cmdId: number): void => {
			this.closeContextMenu();
			this.emitHostMessage({
				type: 'command',
				hwnd: activeMenuHwnd,
				id: cmdId,
				notifyCode: 0,
				controlHwnd: 0,
			});
		};
		const makeItem = (label: string, cmdId: number, iconName?: string): HTMLButtonElement => {
			const btn = this.doc.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-sm-item';
			btn.dataset.cmdId = String(cmdId);
			const img = this.doc.createElement('img');
			img.src = this.resolveDesktopRealIcon(iconName ?? label);
			img.alt = '';
			img.decoding = 'async';
			img.loading = 'eager';
			const span = this.doc.createElement('span');
			span.textContent = label;
			btn.append(img, span);
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				dispatchCmd(cmdId);
			});
			return btn;
		};

		const makePowerPopup = (dark: boolean): HTMLDivElement => {
			const pop = this.doc.createElement('div');
			pop.className = dark ? 'w32-sm-power-pop w32-sm-power-dark' : 'w32-sm-power-pop';
			const actions: Array<[string, number]> = [
				['Sign out', SHELL_START_CMD.LOG_OFF],
				['Restart', SHELL_START_CMD.RESTART],
				['Shut down', SHELL_START_CMD.SHUTDOWN],
			];
			for (const [label, id] of actions) {
				const b = this.doc.createElement('button');
				b.type = 'button';
				b.textContent = label;
				b.addEventListener('click', (ev) => {
					ev.stopPropagation();
					dispatchCmd(id);
				});
				pop.appendChild(b);
			}
			return pop;
		};

		const hostEl = this.desktopEl;
		const taskbarH = this.getShellTaskbarHeight(profile);

		const allModernApps: Array<{ label: string; cmdId: number; icon: string }> = [
			{ label: 'Calculator', cmdId: SHELL_START_CMD.CALC, icon: 'calc' },
			{ label: 'Command Prompt', cmdId: SHELL_START_CMD.CMD, icon: 'cmd' },
			{ label: 'Control Panel', cmdId: SHELL_START_CMD.CONTROL_PANEL, icon: 'control' },
			{ label: 'File Explorer', cmdId: SHELL_START_CMD.EXPLORER, icon: 'explorer' },
			{ label: 'Notepad', cmdId: SHELL_START_CMD.NOTEPAD, icon: 'notepad' },
			{ label: 'Paint', cmdId: SHELL_START_CMD.PAINT, icon: 'paint' },
			{ label: 'PowerShell', cmdId: SHELL_START_CMD.POWERSHELL, icon: 'powershell' },
			{ label: 'Registry Editor', cmdId: SHELL_START_CMD.REGEDIT, icon: 'regedit' },
			{ label: 'Run...', cmdId: SHELL_START_CMD.RUN, icon: 'cmd' },
			{ label: 'Settings', cmdId: SHELL_START_CMD.SETTINGS, icon: 'settings' },
			{ label: 'Snipping Tool', cmdId: SHELL_START_CMD.SNIPPING_TOOL, icon: 'snipping' },
			{ label: 'Task Manager', cmdId: SHELL_START_CMD.TASKMGR, icon: 'task' },
			{ label: 'This PC', cmdId: SHELL_START_CMD.THIS_PC, icon: 'computer' },
			{ label: 'Windows Version', cmdId: SHELL_START_CMD.WINVER, icon: 'winver' },
			{ label: 'WordPad', cmdId: SHELL_START_CMD.WORDPAD, icon: 'wordpad' },
		];

		if (profile === 'winxp') {
			menu.className = 'w32-start-menu w32-sm-xp';
			const hdr = this.doc.createElement('div');
			hdr.className = 'w32-sm-xp-hdr';
			const av = this.doc.createElement('div');
			av.className = 'w32-sm-xp-avatar';
			av.textContent = 'U';
			const uname = this.doc.createElement('span');
			uname.textContent = 'User';
			hdr.append(av, uname);

			const body = this.doc.createElement('div');
			body.className = 'w32-sm-xp-body';
			const left = this.doc.createElement('div');
			left.className = 'w32-sm-xp-left';
			left.append(
				makeItem('Notepad', SHELL_START_CMD.NOTEPAD),
				makeItem('Paint', SHELL_START_CMD.PAINT),
				makeItem('Calculator', SHELL_START_CMD.CALC),
				makeItem('Command Prompt', SHELL_START_CMD.CMD),
				makeItem('WordPad', SHELL_START_CMD.WORDPAD, 'wordpad'),
				makeItem('Task Manager', SHELL_START_CMD.TASKMGR, 'control'),
			);
			const right = this.doc.createElement('div');
			right.className = 'w32-sm-xp-right';
			right.append(
				makeItem('My Documents', SHELL_START_CMD.DOCUMENTS, 'documents'),
				makeItem('My Pictures', SHELL_START_CMD.PICTURES, 'pictures'),
				makeItem('My Music', SHELL_START_CMD.MUSIC, 'music'),
				makeItem('My Computer', SHELL_START_CMD.THIS_PC, 'computer'),
				makeItem('Control Panel', SHELL_START_CMD.CONTROL_PANEL, 'control'),
				makeItem('Run...', SHELL_START_CMD.RUN, 'command'),
			);
			body.append(left, right);

			const ftr = this.doc.createElement('div');
			ftr.className = 'w32-sm-xp-ftr';
			const logoff = this.doc.createElement('button');
			logoff.type = 'button';
			logoff.textContent = 'Log Off';
			logoff.addEventListener('click', () => dispatchCmd(SHELL_START_CMD.LOG_OFF));
			const turnoff = this.doc.createElement('button');
			turnoff.type = 'button';
			turnoff.textContent = 'Turn Off Computer';
			turnoff.addEventListener('click', () => dispatchCmd(SHELL_START_CMD.SHUTDOWN));
			ftr.append(logoff, turnoff);
			menu.append(hdr, body, ftr);
			menu.style.left = '0px';
			menu.style.bottom = `${taskbarH}px`;
		} else if (profile === 'win7') {
			menu.className = 'w32-start-menu w32-sm-aero';
			const body = this.doc.createElement('div');
			body.className = 'w32-sm-aero-body';
			const left = this.doc.createElement('div');
			left.className = 'w32-sm-aero-left';

			const win7Pinned: Array<{ label: string; cmdId: number; icon: string }> = [
				{ label: 'Notepad', cmdId: SHELL_START_CMD.NOTEPAD, icon: 'notepad' },
				{ label: 'Paint', cmdId: SHELL_START_CMD.PAINT, icon: 'paint' },
				{ label: 'Calculator', cmdId: SHELL_START_CMD.CALC, icon: 'calc' },
				{ label: 'Command Prompt', cmdId: SHELL_START_CMD.CMD, icon: 'cmd' },
				{ label: 'WordPad', cmdId: SHELL_START_CMD.WORDPAD, icon: 'wordpad' },
				{ label: 'Task Manager', cmdId: SHELL_START_CMD.TASKMGR, icon: 'control' },
				{ label: 'Snipping Tool', cmdId: SHELL_START_CMD.SNIPPING_TOOL, icon: 'snipping' },
				{ label: 'File Explorer', cmdId: SHELL_START_CMD.EXPLORER, icon: 'explorer' },
			];

			const win7Places: Array<{ label: string; cmdId: number; icon: string } | 'sep'> = [
				{ label: 'User', cmdId: SHELL_START_CMD.USER_FOLDER, icon: 'user' },
				{ label: 'Documents', cmdId: SHELL_START_CMD.DOCUMENTS, icon: 'documents' },
				{ label: 'Pictures', cmdId: SHELL_START_CMD.PICTURES, icon: 'pictures' },
				{ label: 'Music', cmdId: SHELL_START_CMD.MUSIC, icon: 'music' },
				{ label: 'Games', cmdId: SHELL_START_CMD.GAMES, icon: 'games' },
				'sep',
				{ label: 'Computer', cmdId: SHELL_START_CMD.THIS_PC, icon: 'computer' },
				{ label: 'Control Panel', cmdId: SHELL_START_CMD.CONTROL_PANEL, icon: 'control' },
				{ label: 'Devices and Printers', cmdId: SHELL_START_CMD.DEVICES_PRINTERS, icon: 'printers' },
				{ label: 'Run...', cmdId: SHELL_START_CMD.RUN, icon: 'command' },
			];

			const win7Searchable: Array<{ label: string; cmdId: number; icon: string }> = [
				...allModernApps,
				...win7Places.filter((p): p is { label: string; cmdId: number; icon: string } => p !== 'sep'),
			];

			let showAllPrograms = false;
			let currentMatches: Array<{ label: string; cmdId: number; icon: string }> = [];

			const renderWin7Left = (query: string): void => {
				left.textContent = '';
				const q = query.trim().toLowerCase();
				if (q.length > 0) {
					const seenIds = new Set<number>();
					currentMatches = win7Searchable.filter((it) => {
						if (seenIds.has(it.cmdId)) return false;
						if (it.label.toLowerCase().includes(q)) {
							seenIds.add(it.cmdId);
							return true;
						}
						return false;
					});
					if (currentMatches.length === 0) {
						const empty = this.doc.createElement('div');
						empty.className = 'w32-sm-empty';
						empty.textContent = 'No items match your search.';
						left.appendChild(empty);
					} else {
						for (const it of currentMatches) {
							left.appendChild(makeItem(it.label, it.cmdId, it.icon));
						}
					}
					return;
				}
				currentMatches = [];
				const listItems = showAllPrograms ? allModernApps : win7Pinned;
				for (const it of listItems) {
					left.appendChild(makeItem(it.label, it.cmdId, it.icon));
				}
				const allProgWrap = this.doc.createElement('div');
				allProgWrap.className = 'w32-sm-aero-allprog';
				const allProgBtn = this.doc.createElement('button');
				allProgBtn.type = 'button';
				allProgBtn.className = 'w32-sm-aero-allprog-btn';
				allProgBtn.textContent = showAllPrograms ? '\u25c2 Back' : '\u25b8 All Programs';
				allProgBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					showAllPrograms = !showAllPrograms;
					renderWin7Left('');
				});
				allProgWrap.appendChild(allProgBtn);
				left.appendChild(allProgWrap);
			};

			renderWin7Left('');

			const right = this.doc.createElement('div');
			right.className = 'w32-sm-aero-right';
			const avatar = this.doc.createElement('div');
			avatar.className = 'w32-sm-aero-avatar';
			avatar.textContent = 'U';
			right.appendChild(avatar);
			for (const place of win7Places) {
				if (place === 'sep') {
					const sep = this.doc.createElement('div');
					sep.className = 'w32-sm-aero-sep';
					right.appendChild(sep);
				} else {
					right.appendChild(makeItem(place.label, place.cmdId, place.icon));
				}
			}
			body.append(left, right);

			const ftr = this.doc.createElement('div');
			ftr.className = 'w32-sm-aero-ftr';
			const search = this.doc.createElement('input');
			search.type = 'text';
			search.className = 'w32-sm-aero-search';
			search.placeholder = 'Search programs and files';
			search.addEventListener('input', () => {
				renderWin7Left(search.value);
			});
			search.addEventListener('keydown', (ev) => {
				ev.stopPropagation();
				if (ev.key === 'Enter' && currentMatches.length > 0) {
					ev.preventDefault();
					dispatchCmd(currentMatches[0].cmdId);
				} else if (ev.key === 'Escape') {
					if (search.value.length > 0) {
						search.value = '';
						renderWin7Left('');
					} else {
						this.closeContextMenu();
					}
				}
			});

			const shutGroup = this.doc.createElement('div');
			shutGroup.className = 'w32-sm-aero-shut-group';
			const shut = this.doc.createElement('button');
			shut.type = 'button';
			shut.className = 'w32-sm-aero-shutdown';
			shut.textContent = 'Shut down';
			shut.addEventListener('click', (ev) => {
				ev.stopPropagation();
				dispatchCmd(SHELL_START_CMD.SHUTDOWN);
			});
			const shutArrow = this.doc.createElement('button');
			shutArrow.type = 'button';
			shutArrow.className = 'w32-sm-aero-shut-arrow';
			shutArrow.title = 'More shutdown options';
			shutArrow.textContent = '\u25b8';
			let powerPop: HTMLDivElement | null = null;
			shutArrow.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (powerPop) {
					powerPop.remove();
					powerPop = null;
					return;
				}
				powerPop = makePowerPopup(false);
				shutGroup.appendChild(powerPop);
			});
			shutGroup.append(shut, shutArrow);
			ftr.append(search, shutGroup);
			menu.append(body, ftr);
			menu.style.left = '0px';
			menu.style.bottom = `${taskbarH}px`;
			resetHook = () => {
				if (powerPop) {
					powerPop.remove();
					powerPop = null;
				}
				const dirty = search.value.length > 0 || showAllPrograms;
				search.value = '';
				showAllPrograms = false;
				if (dirty) renderWin7Left('');
			};
			applySearchHook = (q: string) => {
				search.value = q;
				renderWin7Left(q);
			};
			focusSearchHook = () => {
				search.focus();
			};
		} else if (profile === 'win81') {
			menu.className = 'w32-start-menu w32-sm-win81';
			const hdr = this.doc.createElement('div');
			hdr.className = 'w32-sm-win81-hdr';
			const title = this.doc.createElement('div');
			title.className = 'w32-sm-win81-title';
			title.textContent = 'Start';
			const hdrRight = this.doc.createElement('div');
			hdrRight.className = 'w32-sm-win81-hdr-right';

			const userBtn = this.doc.createElement('button');
			userBtn.type = 'button';
			userBtn.className = 'w32-sm-win81-user';
			const av = this.doc.createElement('span');
			av.className = 'w32-sm-win81-avatar';
			av.textContent = 'U';
			const un = this.doc.createElement('span');
			un.textContent = 'User';
			userBtn.append(av, un);
			userBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				dispatchCmd(SHELL_START_CMD.USER_FOLDER);
			});

			const searchInput = this.doc.createElement('input');
			searchInput.type = 'text';
			searchInput.className = 'w32-sm-win81-search';
			searchInput.placeholder = 'Search apps...';
			searchInput.style.display = 'none';

			const searchToggle = this.doc.createElement('button');
			searchToggle.type = 'button';
			searchToggle.className = 'w32-sm-win81-iconbtn';
			searchToggle.title = 'Search';
			searchToggle.textContent = '\u2315';

			const pwrBtn = this.doc.createElement('button');
			pwrBtn.type = 'button';
			pwrBtn.className = 'w32-sm-win81-iconbtn';
			pwrBtn.title = 'Power Options';
			pwrBtn.textContent = '\u23fb';
			let powerPop: HTMLDivElement | null = null;
			pwrBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (powerPop) {
					powerPop.remove();
					powerPop = null;
					return;
				}
				powerPop = makePowerPopup(true);
				powerPop.style.top = 'calc(100% + 4px)';
				powerPop.style.bottom = 'auto';
				hdrRight.appendChild(powerPop);
			});

			hdrRight.append(userBtn, searchInput, searchToggle, pwrBtn);
			hdr.append(title, hdrRight);

			const content = this.doc.createElement('div');
			const metroTiles: Array<{ label: string; cmdId: number; icon: string; bg: string; wide?: boolean }> = [
				{ label: 'Desktop / This PC', cmdId: SHELL_START_CMD.THIS_PC, icon: 'computer', bg: '#0072c6', wide: true },
				{ label: 'File Explorer', cmdId: SHELL_START_CMD.EXPLORER, icon: 'explorer', bg: '#d24726' },
				{ label: 'Notepad', cmdId: SHELL_START_CMD.NOTEPAD, icon: 'notepad', bg: '#008a00' },
				{ label: 'Paint', cmdId: SHELL_START_CMD.PAINT, icon: 'paint', bg: '#5133ab' },
				{ label: 'Calculator', cmdId: SHELL_START_CMD.CALC, icon: 'calc', bg: '#008299' },
				{ label: 'Command Prompt', cmdId: SHELL_START_CMD.CMD, icon: 'cmd', bg: '#2d2d30' },
				{ label: 'Task Manager', cmdId: SHELL_START_CMD.TASKMGR, icon: 'task', bg: '#ac193d' },
				{ label: 'Control Panel', cmdId: SHELL_START_CMD.CONTROL_PANEL, icon: 'control', bg: '#094ab2' },
				{ label: 'Settings', cmdId: SHELL_START_CMD.SETTINGS, icon: 'settings', bg: '#5133ab' },
				{ label: 'Documents', cmdId: SHELL_START_CMD.DOCUMENTS, icon: 'documents', bg: '#2672ec' },
				{ label: 'Run...', cmdId: SHELL_START_CMD.RUN, icon: 'cmd', bg: '#00a300' },
			];

			let showAllApps = false;
			let topMatchId: number | null = null;

			const renderWin81Content = (query: string): void => {
				content.textContent = '';
				const q = query.trim().toLowerCase();
				if (q.length > 0 || showAllApps) {
					title.textContent = q.length > 0 ? 'Search' : 'Apps';
					const list = this.doc.createElement('div');
					list.className = 'w32-sm-win81-allapps-list';
					const filtered = q.length > 0
						? allModernApps.filter((a) => a.label.toLowerCase().includes(q))
						: allModernApps;
					topMatchId = filtered.length > 0 ? filtered[0].cmdId : null;
					if (filtered.length === 0) {
						const empty = this.doc.createElement('div');
						empty.className = 'w32-sm-empty';
						empty.textContent = 'No matching apps found.';
						content.appendChild(empty);
					} else {
						for (const app of filtered) {
							list.appendChild(makeItem(app.label, app.cmdId, app.icon));
						}
						content.appendChild(list);
					}
					return;
				}
				title.textContent = 'Start';
				topMatchId = null;
				const grid = this.doc.createElement('div');
				grid.className = 'w32-sm-win81-grid';
				for (const t of metroTiles) {
					const tile = this.doc.createElement('button');
					tile.type = 'button';
					tile.className = t.wide ? 'w32-sm-win81-tile w32-tile-wide' : 'w32-sm-win81-tile';
					tile.dataset.cmdId = String(t.cmdId);
					tile.style.background = t.bg;
					const img = this.doc.createElement('img');
					img.src = this.resolveDesktopRealIcon(t.icon);
					img.alt = '';
					const sp = this.doc.createElement('span');
					sp.textContent = t.label;
					tile.append(img, sp);
					tile.addEventListener('click', (ev) => {
						ev.stopPropagation();
						dispatchCmd(t.cmdId);
					});
					grid.appendChild(tile);
				}
				content.appendChild(grid);
			};

			const ftr = this.doc.createElement('div');
			ftr.className = 'w32-sm-win81-ftr';
			const allBtn = this.doc.createElement('button');
			allBtn.type = 'button';
			allBtn.className = 'w32-sm-win81-allbtn';
			const allCircle = this.doc.createElement('span');
			allCircle.className = 'w32-sm-win81-allbtn-circle';
			allCircle.textContent = '\u2193';
			const allLabel = this.doc.createElement('span');
			allLabel.textContent = 'All Apps';
			allBtn.append(allCircle, allLabel);
			allBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				showAllApps = !showAllApps;
				allCircle.textContent = showAllApps ? '\u2191' : '\u2193';
				allLabel.textContent = showAllApps ? 'Start Tiles' : 'All Apps';
				renderWin81Content(searchInput.value);
			});
			ftr.appendChild(allBtn);

			searchToggle.addEventListener('click', (ev) => {
				ev.stopPropagation();
				searchInput.style.display = searchInput.style.display === 'none' ? '' : 'none';
				if (searchInput.style.display !== 'none') {
					searchInput.focus();
				} else {
					searchInput.value = '';
					renderWin81Content('');
				}
			});
			searchInput.addEventListener('input', () => {
				renderWin81Content(searchInput.value);
			});
			searchInput.addEventListener('keydown', (ev) => {
				ev.stopPropagation();
				if (ev.key === 'Enter' && topMatchId !== null) {
					ev.preventDefault();
					dispatchCmd(topMatchId);
				} else if (ev.key === 'Escape') {
					if (searchInput.value.length > 0) {
						searchInput.value = '';
						renderWin81Content('');
					} else {
						this.closeContextMenu();
					}
				}
			});

			renderWin81Content('');
			menu.append(hdr, content, ftr);
			menu.style.left = '0px';
			menu.style.bottom = `${taskbarH}px`;
			resetHook = () => {
				searchInput.style.display = 'none';
				if (searchInput.value.length > 0) {
					searchInput.value = '';
					renderWin81Content('');
				}
			};
			applySearchHook = (q: string) => {
				searchInput.style.display = '';
				searchInput.value = q;
				renderWin81Content(q);
			};
			focusSearchHook = () => {
				searchInput.style.display = '';
				searchInput.focus();
			};
		} else if (profile === 'win10') {
			menu.className = 'w32-start-menu w32-sm-win10';

			// Pane 1: Left slim icon rail
			const rail = this.doc.createElement('div');
			rail.className = 'w32-sm-win10-rail';
			const hamBtn = this.doc.createElement('button');
			hamBtn.type = 'button';
			hamBtn.className = 'w32-sm-win10-rail-btn';
			hamBtn.title = 'Start';
			hamBtn.textContent = '\u2630';
			rail.appendChild(hamBtn);

			const railBottom = this.doc.createElement('div');
			railBottom.className = 'w32-sm-win10-rail-bottom';
			const railItems: Array<{ title: string; glyph: string; cmdId?: number; isPower?: boolean }> = [
				{ title: 'User', glyph: '\u25cf', cmdId: SHELL_START_CMD.USER_FOLDER },
				{ title: 'Documents', glyph: '\u2750', cmdId: SHELL_START_CMD.DOCUMENTS },
				{ title: 'Pictures', glyph: '\u25a3', cmdId: SHELL_START_CMD.PICTURES },
				{ title: 'Settings', glyph: '\u2699', cmdId: SHELL_START_CMD.SETTINGS },
				{ title: 'Power', glyph: '\u23fb', isPower: true },
			];
			let powerPop: HTMLDivElement | null = null;
			for (const ri of railItems) {
				const btn = this.doc.createElement('button');
				btn.type = 'button';
				btn.className = 'w32-sm-win10-rail-btn';
				btn.title = ri.title;
				btn.textContent = ri.glyph;
				if (ri.cmdId !== undefined) {
					btn.dataset.cmdId = String(ri.cmdId);
					btn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						dispatchCmd(ri.cmdId!);
					});
				} else if (ri.isPower) {
					btn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (powerPop) {
							powerPop.remove();
							powerPop = null;
							return;
						}
						powerPop = makePowerPopup(true);
						powerPop.style.left = '4px';
						powerPop.style.right = 'auto';
						railBottom.appendChild(powerPop);
					});
				}
				railBottom.appendChild(btn);
			}
			rail.appendChild(railBottom);

			// Pane 2: Middle scrollable alphabetical All Apps list
			const appsPane = this.doc.createElement('div');
			appsPane.className = 'w32-sm-win10-apps';
			const searchInput = this.doc.createElement('input');
			searchInput.type = 'text';
			searchInput.className = 'w32-sm-win10-search';
			searchInput.placeholder = 'Search apps...';
			const appList = this.doc.createElement('div');
			appList.className = 'w32-sm-win10-applist';
			let topMatchId: number | null = null;

			const renderWin10Apps = (query: string): void => {
				appList.textContent = '';
				const q = query.trim().toLowerCase();
				const filtered = q.length > 0
					? allModernApps.filter((a) => a.label.toLowerCase().includes(q))
					: allModernApps;
				topMatchId = filtered.length > 0 ? filtered[0].cmdId : null;
				if (filtered.length === 0) {
					const empty = this.doc.createElement('div');
					empty.className = 'w32-sm-empty';
					empty.textContent = 'No apps found.';
					appList.appendChild(empty);
					return;
				}
				let lastLetter = '';
				for (const app of filtered) {
					const letter = app.label[0].toUpperCase();
					if (q.length === 0 && letter !== lastLetter) {
						lastLetter = letter;
						const hdr = this.doc.createElement('div');
						hdr.className = 'w32-sm-win10-letter';
						hdr.textContent = letter;
						appList.appendChild(hdr);
					}
					appList.appendChild(makeItem(app.label, app.cmdId, app.icon));
				}
			};
			searchInput.addEventListener('input', () => {
				renderWin10Apps(searchInput.value);
			});
			searchInput.addEventListener('keydown', (ev) => {
				ev.stopPropagation();
				if (ev.key === 'Enter' && topMatchId !== null) {
					ev.preventDefault();
					dispatchCmd(topMatchId);
				} else if (ev.key === 'Escape') {
					if (searchInput.value.length > 0) {
						searchInput.value = '';
						renderWin10Apps('');
					} else {
						this.closeContextMenu();
					}
				}
			});
			renderWin10Apps('');
			appsPane.append(searchInput, appList);

			// Pane 3: Right Live Tiles grid (Productivity / Explore)
			const tilesPane = this.doc.createElement('div');
			tilesPane.className = 'w32-sm-win10-tiles';
			const tileGroups: Array<{ title: string; items: Array<[string, number, string]> }> = [
				{
					title: 'Productivity',
					items: [
						['File Explorer', SHELL_START_CMD.EXPLORER, 'explorer'],
						['Notepad', SHELL_START_CMD.NOTEPAD, 'notepad'],
						['Paint', SHELL_START_CMD.PAINT, 'paint'],
						['Calculator', SHELL_START_CMD.CALC, 'calc'],
						['Command Prompt', SHELL_START_CMD.CMD, 'cmd'],
						['PowerShell', SHELL_START_CMD.POWERSHELL, 'powershell'],
					],
				},
				{
					title: 'Explore',
					items: [
						['This PC', SHELL_START_CMD.THIS_PC, 'computer'],
						['Task Manager', SHELL_START_CMD.TASKMGR, 'task'],
						['Control Panel', SHELL_START_CMD.CONTROL_PANEL, 'control'],
						['Settings', SHELL_START_CMD.SETTINGS, 'settings'],
						['WordPad', SHELL_START_CMD.WORDPAD, 'wordpad'],
						['Run...', SHELL_START_CMD.RUN, 'cmd'],
					],
				},
			];
			for (const grp of tileGroups) {
				const grpEl = this.doc.createElement('div');
				const hdrEl = this.doc.createElement('div');
				hdrEl.className = 'w32-sm-win10-group-hdr';
				hdrEl.textContent = grp.title;
				const grid = this.doc.createElement('div');
				grid.className = 'w32-sm-win10-tilegrid';
				for (const [label, cmdId, icon] of grp.items) {
					const tile = this.doc.createElement('button');
					tile.type = 'button';
					tile.className = 'w32-sm-win10-tile';
					tile.dataset.cmdId = String(cmdId);
					const img = this.doc.createElement('img');
					img.src = this.resolveDesktopRealIcon(icon);
					img.alt = '';
					const sp = this.doc.createElement('span');
					sp.textContent = label;
					tile.append(img, sp);
					tile.addEventListener('click', (ev) => {
						ev.stopPropagation();
						dispatchCmd(cmdId);
					});
					grid.appendChild(tile);
				}
				grpEl.append(hdrEl, grid);
				tilesPane.appendChild(grpEl);
			}

			menu.append(rail, appsPane, tilesPane);
			menu.style.left = '0px';
			menu.style.bottom = `${taskbarH}px`;
			resetHook = () => {
				if (searchInput.value.length > 0) {
					searchInput.value = '';
					renderWin10Apps('');
				}
			};
			applySearchHook = (q: string) => {
				searchInput.value = q;
				renderWin10Apps(q);
			};
			focusSearchHook = () => {
				searchInput.focus();
			};
		} else if (profile === 'win11') {
			menu.className = 'w32-start-menu w32-sm-win11';
			const top = this.doc.createElement('div');
			top.className = 'w32-sm-win11-top';

			const searchWrap = this.doc.createElement('div');
			searchWrap.className = 'w32-sm-win11-search-wrap';
			const searchGlyph = this.doc.createElement('span');
			searchGlyph.textContent = '\u2315';
			searchGlyph.style.opacity = '0.65';
			const searchInput = this.doc.createElement('input');
			searchInput.type = 'text';
			searchInput.className = 'w32-sm-win11-search';
			searchInput.placeholder = 'Search for apps, settings, and documents';
			searchWrap.append(searchGlyph, searchInput);

			const bodyContainer = this.doc.createElement('div');
			bodyContainer.style.display = 'flex';
			bodyContainer.style.flexDirection = 'column';
			bodyContainer.style.gap = '12px';

			const pinnedApps: Array<[string, number, string]> = [
				['File Explorer', SHELL_START_CMD.EXPLORER, 'explorer'],
				['Notepad', SHELL_START_CMD.NOTEPAD, 'notepad'],
				['Paint', SHELL_START_CMD.PAINT, 'paint'],
				['Calculator', SHELL_START_CMD.CALC, 'calc'],
				['Terminal', SHELL_START_CMD.CMD, 'cmd'],
				['PowerShell', SHELL_START_CMD.POWERSHELL, 'powershell'],
				['Task Mgr', SHELL_START_CMD.TASKMGR, 'task'],
				['Settings', SHELL_START_CMD.SETTINGS, 'settings'],
				['Control', SHELL_START_CMD.CONTROL_PANEL, 'control'],
				['WordPad', SHELL_START_CMD.WORDPAD, 'wordpad'],
				['Regedit', SHELL_START_CMD.REGEDIT, 'regedit'],
				['Run', SHELL_START_CMD.RUN, 'cmd'],
			];

			const recommendedItems: Array<{ label: string; sub: string; cmdId: number; icon: string }> = [
				{ label: 'Readme.txt', sub: 'Recently opened', cmdId: SHELL_START_CMD.NOTEPAD, icon: 'notepad' },
				{ label: 'Documents', sub: 'Personal folder', cmdId: SHELL_START_CMD.DOCUMENTS, icon: 'documents' },
				{ label: 'This PC', sub: 'Local Disk (C:)', cmdId: SHELL_START_CMD.THIS_PC, icon: 'computer' },
				{ label: 'Windows Version', sub: 'System info', cmdId: SHELL_START_CMD.WINVER, icon: 'winver' },
			];

			let showAllApps = false;
			let topMatchId: number | null = null;

			const renderWin11Body = (query: string): void => {
				bodyContainer.textContent = '';
				const q = query.trim().toLowerCase();
				if (q.length > 0 || showAllApps) {
					const hdr = this.doc.createElement('div');
					hdr.className = 'w32-sm-win11-sec-hdr';
					const lbl = this.doc.createElement('span');
					lbl.textContent = q.length > 0 ? 'Search results' : 'All apps';
					const backBtn = this.doc.createElement('button');
					backBtn.type = 'button';
					backBtn.className = 'w32-sm-win11-allbtn';
					backBtn.textContent = '< Back';
					backBtn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						showAllApps = false;
						searchInput.value = '';
						renderWin11Body('');
					});
					hdr.append(lbl, backBtn);

					const list = this.doc.createElement('div');
					list.className = 'w32-sm-win11-alllist';
					const filtered = q.length > 0
						? allModernApps.filter((a) => a.label.toLowerCase().includes(q))
						: allModernApps;
					topMatchId = filtered.length > 0 ? filtered[0].cmdId : null;
					if (filtered.length === 0) {
						const empty = this.doc.createElement('div');
						empty.className = 'w32-sm-empty';
						empty.textContent = 'No matching apps or settings.';
						list.appendChild(empty);
					} else {
						for (const app of filtered) {
							list.appendChild(makeItem(app.label, app.cmdId, app.icon));
						}
					}
					bodyContainer.append(hdr, list);
					return;
				}

				topMatchId = null;
				const pinHdr = this.doc.createElement('div');
				pinHdr.className = 'w32-sm-win11-sec-hdr';
				const pinTitle = this.doc.createElement('span');
				pinTitle.textContent = 'Pinned';
				const allBtn = this.doc.createElement('button');
				allBtn.type = 'button';
				allBtn.className = 'w32-sm-win11-allbtn';
				allBtn.textContent = 'All apps >';
				allBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					showAllApps = true;
					renderWin11Body('');
				});
				pinHdr.append(pinTitle, allBtn);

				const pinGrid = this.doc.createElement('div');
				pinGrid.className = 'w32-sm-win11-pinned';
				for (const [label, cmdId, icon] of pinnedApps) {
					const appBtn = this.doc.createElement('button');
					appBtn.type = 'button';
					appBtn.className = 'w32-sm-win11-app';
					appBtn.dataset.cmdId = String(cmdId);
					const img = this.doc.createElement('img');
					img.src = this.resolveDesktopRealIcon(icon);
					img.alt = '';
					const sp = this.doc.createElement('span');
					sp.textContent = label;
					appBtn.append(img, sp);
					appBtn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						dispatchCmd(cmdId);
					});
					pinGrid.appendChild(appBtn);
				}

				const recHdr = this.doc.createElement('div');
				recHdr.className = 'w32-sm-win11-sec-hdr';
				recHdr.textContent = 'Recommended';
				const recGrid = this.doc.createElement('div');
				recGrid.className = 'w32-sm-win11-rec';
				for (const rec of recommendedItems) {
					const row = this.doc.createElement('button');
					row.type = 'button';
					row.className = 'w32-sm-win11-rec-item';
					row.dataset.cmdId = String(rec.cmdId);
					const img = this.doc.createElement('img');
					img.src = this.resolveDesktopRealIcon(rec.icon);
					img.alt = '';
					const meta = this.doc.createElement('div');
					meta.className = 'w32-sm-win11-rec-meta';
					const name = this.doc.createElement('span');
					name.className = 'w32-sm-win11-rec-name';
					name.textContent = rec.label;
					const sub = this.doc.createElement('span');
					sub.className = 'w32-sm-win11-rec-sub';
					sub.textContent = rec.sub;
					meta.append(name, sub);
					row.append(img, meta);
					row.addEventListener('click', (ev) => {
						ev.stopPropagation();
						dispatchCmd(rec.cmdId);
					});
					recGrid.appendChild(row);
				}

				bodyContainer.append(pinHdr, pinGrid, recHdr, recGrid);
			};

			searchInput.addEventListener('input', () => {
				renderWin11Body(searchInput.value);
			});
			searchInput.addEventListener('keydown', (ev) => {
				ev.stopPropagation();
				if (ev.key === 'Enter' && topMatchId !== null) {
					ev.preventDefault();
					dispatchCmd(topMatchId);
				} else if (ev.key === 'Escape') {
					if (searchInput.value.length > 0) {
						searchInput.value = '';
						renderWin11Body('');
					} else {
						this.closeContextMenu();
					}
				}
			});
			renderWin11Body('');
			top.append(searchWrap, bodyContainer);

			const ftr = this.doc.createElement('div');
			ftr.className = 'w32-sm-win11-ftr';
			const userBtn = this.doc.createElement('button');
			userBtn.type = 'button';
			userBtn.className = 'w32-sm-win11-user';
			const av = this.doc.createElement('span');
			av.className = 'w32-sm-win11-avatar';
			av.textContent = 'U';
			const un = this.doc.createElement('span');
			un.textContent = 'User';
			userBtn.append(av, un);
			userBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				dispatchCmd(SHELL_START_CMD.USER_FOLDER);
			});

			const pwrBtn = this.doc.createElement('button');
			pwrBtn.type = 'button';
			pwrBtn.className = 'w32-sm-win11-pwr';
			pwrBtn.title = 'Power';
			pwrBtn.textContent = '\u23fb';
			let powerPop: HTMLDivElement | null = null;
			pwrBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (powerPop) {
					powerPop.remove();
					powerPop = null;
					return;
				}
				powerPop = makePowerPopup(false);
				ftr.appendChild(powerPop);
			});
			ftr.append(userBtn, pwrBtn);
			menu.append(top, ftr);
			// Centered purely in CSS via left: 50% and translate3d(-50%, ...) so opening
			// triggers zero synchronous layout reads (no clientWidth reflow).
			menu.style.bottom = `${taskbarH + 10}px`;
			resetHook = () => {
				if (powerPop) {
					powerPop.remove();
					powerPop = null;
				}
				const dirty = searchInput.value.length > 0 || showAllApps;
				searchInput.value = '';
				showAllApps = false;
				if (dirty) renderWin11Body('');
			};
			applySearchHook = (q: string) => {
				searchInput.value = q;
				renderWin11Body(q);
			};
			focusSearchHook = () => {
				searchInput.focus();
			};
		} else {
			menu.className = 'w32-start-menu w32-sm-classic';
			const banner = this.doc.createElement('div');
			banner.className = 'w32-sm-classic-banner';
			banner.textContent =
				profile === 'win95'
					? 'Windows 95'
					: profile === 'win98'
						? 'Windows 98'
						: profile === 'winme'
							? 'Windows ME'
							: profile === 'winnt4'
								? 'Windows NT 4.0'
								: 'Windows 2000';
			const list = this.doc.createElement('div');
			list.className = 'w32-sm-classic-list';
			list.append(
				makeItem('Notepad', SHELL_START_CMD.NOTEPAD),
				makeItem('Paint', SHELL_START_CMD.PAINT),
				makeItem('Calculator', SHELL_START_CMD.CALC),
				makeItem('Command Prompt', SHELL_START_CMD.CMD),
				makeItem('Task Manager', SHELL_START_CMD.TASKMGR, 'control'),
				makeItem('Control Panel', SHELL_START_CMD.CONTROL_PANEL, 'control'),
				makeItem('Run...', SHELL_START_CMD.RUN, 'cmd'),
				makeItem('Shut Down...', SHELL_START_CMD.SHUTDOWN, 'computer'),
			);
			menu.append(banner, list);
			menu.style.left = '2px';
			menu.style.bottom = `${taskbarH}px`;
		}

		menu.hidden = true;
		menu.classList.add('w32-sm-hidden');
		menu.setAttribute('data-open', 'false');
		this.preDecodeElementIcons(menu);
		hostEl.appendChild(menu);
		const entry = {
			profile,
			el: menu,
			setHwnd: (hwnd: number) => {
				activeMenuHwnd = hwnd;
			},
			reset: resetHook,
			applySearch: applySearchHook,
			focusSearch: focusSearchHook,
			position: positionHook,
		};
		this.cachedStartMenu = entry;
		return entry;
	}

	private toggleShellStartMenu(options: { initialSearchQuery?: string; focusSearch?: boolean } = {}): void {
		if (this.activeContextMenuEl && !options.initialSearchQuery && !options.focusSearch) {
			this.closeContextMenu();
			return;
		}
		this.closeContextMenu();
		const syntheticCm: Win32ContextMenuSnapshot = {
			id: ++this.lastContextMenuId,
			hwnd: this.shellTaskbarHwnd || this.activeHwnd || 0,
			ownerHwnd: this.shellTaskbarHwnd || this.activeHwnd || 0,
			x: 0,
			y: 0,
			menu: {
				hmenu: 0x0002_f100,
				items: [{ id: SHELL_START_CMD.NOTEPAD, text: 'Notepad', flags: 0 }],
			},
		};
		this.renderFlagshipStartMenu(syntheticCm, options);
	}

	private updateTaskbarClocks(): void {
		const now = new Date();
		const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		const dateStr = now.toLocaleDateString([], { month: 'numeric', day: 'numeric', year: 'numeric' });
		const unchanged = timeStr === this.lastClockTimeStr && dateStr === this.lastClockDateStr;
		this.lastClockTimeStr = timeStr;
		this.lastClockDateStr = dateStr;
		for (const entry of this.taskbarClockEls) {
			if (!unchanged || entry.timeEl.textContent !== timeStr) {
				entry.timeEl.textContent = timeStr;
			}
			if (!unchanged || entry.dateEl.textContent !== dateStr) {
				entry.dateEl.textContent = dateStr;
			}
		}
	}

	private openTrayClockFlyout(): void {
		if (this.activeTrayFlyoutKind === 'clock') {
			this.closeTrayFlyout();
			return;
		}
		this.closeContextMenu();
		this.closeTrayFlyout();
		const profile = this.osProfile ?? 'win10';
		const taskbarH = this.getShellTaskbarHeight(profile);
		const flyout = this.doc.createElement('div');
		flyout.className = 'w32-tray-flyout w32-flyout-calendar';
		flyout.dataset.w32Os = profile;
		flyout.style.right = profile === 'win11' ? '10px' : '0px';
		flyout.style.bottom = `${taskbarH + (profile === 'win11' ? 10 : 0)}px`;

		const timeEl = this.doc.createElement('div');
		timeEl.className = 'w32-cal-time';
		const dateEl = this.doc.createElement('div');
		dateEl.className = 'w32-cal-date';

		const syncHeaderClock = (): void => {
			const now = new Date();
			timeEl.textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
			dateEl.textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
		};
		syncHeaderClock();
		this.trayFlyoutClockTimer = setInterval(syncHeaderClock, 1000);

		const today = new Date();
		let viewYear = today.getFullYear();
		let viewMonth = today.getMonth();

		const nav = this.doc.createElement('div');
		nav.className = 'w32-cal-nav';
		const monthLabel = this.doc.createElement('span');
		const navBtns = this.doc.createElement('div');
		navBtns.style.display = 'flex';
		navBtns.style.gap = '4px';
		const prevBtn = this.doc.createElement('button');
		prevBtn.type = 'button';
		prevBtn.textContent = '\u2039';
		const nextBtn = this.doc.createElement('button');
		nextBtn.type = 'button';
		nextBtn.textContent = '\u203a';
		navBtns.append(prevBtn, nextBtn);
		nav.append(monthLabel, navBtns);

		const grid = this.doc.createElement('div');
		grid.className = 'w32-cal-grid';

		const renderCalendar = (): void => {
			grid.textContent = '';
			const first = new Date(viewYear, viewMonth, 1);
			monthLabel.textContent = first.toLocaleDateString([], { month: 'long', year: 'numeric' });
			for (const dow of ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']) {
				const h = this.doc.createElement('div');
				h.className = 'w32-cal-dow';
				h.textContent = dow;
				grid.appendChild(h);
			}
			const startDay = first.getDay();
			const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
			const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();
			for (let i = startDay - 1; i >= 0; i--) {
				const d = this.doc.createElement('div');
				d.className = 'w32-cal-day w32-cal-pad';
				d.textContent = String(prevMonthDays - i);
				grid.appendChild(d);
			}
			for (let day = 1; day <= daysInMonth; day++) {
				const d = this.doc.createElement('div');
				const isToday =
					day === today.getDate() && viewMonth === today.getMonth() && viewYear === today.getFullYear();
				d.className = isToday ? 'w32-cal-day w32-cal-today' : 'w32-cal-day';
				d.textContent = String(day);
				grid.appendChild(d);
			}
		};

		prevBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			viewMonth -= 1;
			if (viewMonth < 0) {
				viewMonth = 11;
				viewYear -= 1;
			}
			renderCalendar();
		});
		nextBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			viewMonth += 1;
			if (viewMonth > 11) {
				viewMonth = 0;
				viewYear += 1;
			}
			renderCalendar();
		});

		renderCalendar();
		flyout.append(timeEl, dateEl, nav, grid);
		this.desktopEl.appendChild(flyout);
		this.activeTrayFlyoutEl = flyout;
		this.activeTrayFlyoutKind = 'clock';
	}

	private openTrayQuickFlyout(): void {
		if (this.activeTrayFlyoutKind === 'quick') {
			this.closeTrayFlyout();
			return;
		}
		this.closeContextMenu();
		this.closeTrayFlyout();
		const profile = this.osProfile ?? 'win10';
		if (this.cachedQuickFlyout && this.cachedQuickFlyout.profile === profile) {
			const el = this.cachedQuickFlyout.el;
			el.hidden = false;
			el.classList.remove('w32-flyout-hidden');
			this.activeTrayFlyoutEl = el;
			this.activeTrayFlyoutKind = 'quick';
			return;
		}
		if (this.cachedQuickFlyout) {
			this.cachedQuickFlyout.el.remove();
			this.cachedQuickFlyout = null;
		}
		const taskbarH = this.getShellTaskbarHeight(profile);
		const flyout = this.doc.createElement('div');
		flyout.className = 'w32-tray-flyout w32-flyout-quick';
		flyout.dataset.w32Os = profile;
		flyout.style.right = profile === 'win11' ? '10px' : '0px';
		flyout.style.bottom = `${taskbarH + (profile === 'win11' ? 10 : 0)}px`;

		const titleRow = this.doc.createElement('div');
		titleRow.className = 'w32-qs-title';
		titleRow.textContent =
			profile === 'win11'
				? 'Quick Settings'
				: profile === 'win10'
					? 'Action Center'
					: 'Volume & Network';
		flyout.appendChild(titleRow);

		if (profile === 'win10') {
			const notif = this.doc.createElement('div');
			notif.className = 'w32-qs-notif';
			notif.textContent = 'No new notifications';
			flyout.appendChild(notif);
		}

		if (profile === 'win10' || profile === 'win11') {
			const grid = this.doc.createElement('div');
			grid.className = 'w32-qs-grid';
			const toggles: Array<{
				key: 'wifi' | 'bluetooth' | 'airplane' | 'batterySaver' | 'nightLight' | 'accessibility';
				label: string;
				glyph: string;
			}> = [
				{ key: 'wifi', label: 'Wi-Fi', glyph: '\u25ce' },
				{ key: 'bluetooth', label: 'Bluetooth', glyph: '\u22c8' },
				{ key: 'airplane', label: 'Airplane', glyph: '\u2708' },
				{ key: 'batterySaver', label: 'Battery', glyph: '\u26a1' },
				{ key: 'nightLight', label: 'Night light', glyph: '\u263d' },
				{ key: 'accessibility', label: profile === 'win10' ? 'Focus' : 'Access', glyph: '\u2609' },
			];
			for (const t of toggles) {
				const btn = this.doc.createElement('button');
				btn.type = 'button';
				btn.className = this.quickSettingsState[t.key] ? 'w32-qs-toggle w32-qs-on' : 'w32-qs-toggle';
				const g = this.doc.createElement('span');
				g.textContent = t.glyph;
				const l = this.doc.createElement('span');
				l.textContent = t.label;
				btn.append(g, l);
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					this.quickSettingsState[t.key] = !this.quickSettingsState[t.key];
					btn.classList.toggle('w32-qs-on', this.quickSettingsState[t.key]);
				});
				grid.appendChild(btn);
			}
			flyout.appendChild(grid);

			const brightRow = this.doc.createElement('label');
			brightRow.className = 'w32-qs-slider-row';
			const brightLbl = this.doc.createElement('span');
			brightLbl.textContent = 'Brightness';
			brightLbl.style.width = '62px';
			const brightSlider = this.doc.createElement('input');
			brightSlider.type = 'range';
			brightSlider.min = '10';
			brightSlider.max = '100';
			brightSlider.value = String(this.quickSettingsState.brightness);
			const brightVal = this.doc.createElement('span');
			brightVal.textContent = `${this.quickSettingsState.brightness}%`;
			brightVal.style.width = '32px';
			brightVal.style.textAlign = 'right';
			brightSlider.addEventListener('input', () => {
				this.quickSettingsState.brightness = Number(brightSlider.value);
				brightVal.textContent = `${this.quickSettingsState.brightness}%`;
			});
			brightRow.append(brightLbl, brightSlider, brightVal);
			flyout.appendChild(brightRow);
		} else {
			const netRow = this.doc.createElement('div');
			netRow.className = 'w32-qs-notif';
			netRow.textContent = 'Network: Connected (Internet access)';
			flyout.appendChild(netRow);
		}

		const volRow = this.doc.createElement('label');
		volRow.className = 'w32-qs-slider-row';
		const volLbl = this.doc.createElement('span');
		volLbl.textContent = 'Volume';
		volLbl.style.width = '62px';
		const volSlider = this.doc.createElement('input');
		volSlider.type = 'range';
		volSlider.min = '0';
		volSlider.max = '100';
		volSlider.value = String(this.quickSettingsState.muted ? 0 : this.quickSettingsState.volume);
		const volVal = this.doc.createElement('span');
		volVal.textContent = `${this.quickSettingsState.muted ? 0 : this.quickSettingsState.volume}%`;
		volVal.style.width = '32px';
		volVal.style.textAlign = 'right';
		volSlider.addEventListener('input', () => {
			this.quickSettingsState.volume = Number(volSlider.value);
			this.quickSettingsState.muted = this.quickSettingsState.volume === 0;
			volVal.textContent = `${this.quickSettingsState.volume}%`;
		});
		volRow.append(volLbl, volSlider, volVal);
		flyout.appendChild(volRow);

		const ftr = this.doc.createElement('div');
		ftr.className = 'w32-qs-ftr';
		const statusSpan = this.doc.createElement('span');
		statusSpan.textContent = profile === 'win11' || profile === 'win10' ? '100% Charged' : 'Speakers (High Definition Audio)';
		const settingsBtn = this.doc.createElement('button');
		settingsBtn.type = 'button';
		settingsBtn.textContent = profile === 'win10' || profile === 'win11' ? 'All settings' : 'Control Panel';
		settingsBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.closeTrayFlyout();
			this.emitHostMessage({
				type: 'command',
				hwnd: this.shellTaskbarHwnd || this.activeHwnd || 0,
				id: profile === 'win10' || profile === 'win11' ? SHELL_START_CMD.SETTINGS : SHELL_START_CMD.CONTROL_PANEL,
				notifyCode: 0,
				controlHwnd: 0,
			});
		});
		ftr.append(statusSpan, settingsBtn);
		flyout.appendChild(ftr);

		this.desktopEl.appendChild(flyout);
		this.cachedQuickFlyout = { profile, el: flyout };
		this.activeTrayFlyoutEl = flyout;
		this.activeTrayFlyoutKind = 'quick';
	}

	private ensureTaskbarShellOverlay(rec: WindowDomRecord, snap: Win32WindowSnapshot): void {
		const profile = this.osProfile;
		if (!this.desktopShell || !profile) return;
		this.shellTaskbarHwnd = snap.hwnd;
		if (profile !== 'winxp' && profile !== 'win7' && profile !== 'win81' && profile !== 'win10' && profile !== 'win11') {
			this.prewarmStartMenu();
			return;
		}
		if (rec.root.dataset.shellOverlayAttached === profile) return;
		this.prewarmStartMenu();
		rec.root.dataset.shellOverlayAttached = profile;
		rec.root.querySelector('.w32-tb-overlay')?.remove();
		this.taskbarClockEls = this.taskbarClockEls.filter((entry) => entry.timeEl.isConnected);

		const overlay = this.doc.createElement('div');
		overlay.className = 'w32-tb-overlay';
		const dispatchShellCmd = (cmdId: number): void => {
			this.emitHostMessage({
				type: 'command',
				hwnd: snap.hwnd,
				id: cmdId,
				notifyCode: 0,
				controlHwnd: 0,
			});
		};

		const makeWinFlagSvg = (fill: string): HTMLElement => {
			const wrap = this.doc.createElement('span');
			wrap.style.display = 'inline-flex';
			wrap.style.alignItems = 'center';
			wrap.style.justifyContent = 'center';
			wrap.style.lineHeight = '0';
			wrap.innerHTML =
				`<svg width="18" height="18" viewBox="0 0 18 18" style="display:block" aria-hidden="true">` +
				`<rect x="1" y="1" width="7.2" height="7.2" fill="${fill}" rx="0.5"/>` +
				`<rect x="9.8" y="1" width="7.2" height="7.2" fill="${fill}" rx="0.5"/>` +
				`<rect x="1" y="9.8" width="7.2" height="7.2" fill="${fill}" rx="0.5"/>` +
				`<rect x="9.8" y="9.8" width="7.2" height="7.2" fill="${fill}" rx="0.5"/>` +
				`</svg>`;
			return wrap;
		};

		if (profile === 'win81') {
			const startBtn = this.doc.createElement('button');
			startBtn.type = 'button';
			startBtn.className = 'w32-tb-win81-start';
			startBtn.title = 'Start';
			startBtn.appendChild(makeWinFlagSvg('#ffffff'));
			this.bindInstantTaskbarActivate(startBtn, (ev) => {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				this.toggleShellStartMenu();
			});
			overlay.appendChild(startBtn);
		} else if (profile === 'win10') {
			const searchBox = this.doc.createElement('div');
			searchBox.className = 'w32-tb-win10-search';
			const mag = this.doc.createElement('span');
			mag.textContent = '\u2315';
			const inp = this.doc.createElement('input');
			inp.type = 'text';
			inp.placeholder = 'Type here to search';
			inp.addEventListener('focus', () => {
				if (!this.activeContextMenuEl) {
					this.toggleShellStartMenu({ initialSearchQuery: inp.value, focusSearch: false });
				}
			});
			inp.addEventListener('input', () => {
				if (!this.activeContextMenuEl) {
					this.toggleShellStartMenu({ initialSearchQuery: inp.value, focusSearch: false });
				} else {
					const smInput = this.activeContextMenuEl.querySelector<HTMLInputElement>('.w32-sm-win10-search');
					if (smInput) {
						smInput.value = inp.value;
						smInput.dispatchEvent(new Event('input'));
					}
				}
			});
			inp.addEventListener('keydown', (ev) => {
				ev.stopPropagation();
				if (ev.key === 'Enter' && this.activeContextMenuEl) {
					const firstBtn = this.activeContextMenuEl.querySelector<HTMLButtonElement>('.w32-sm-win10-applist .w32-sm-item');
					firstBtn?.click();
					inp.value = '';
				} else if (ev.key === 'Escape') {
					inp.value = '';
					this.closeContextMenu();
				}
			});
			searchBox.append(mag, inp);
			overlay.appendChild(searchBox);
		} else if (profile === 'win11') {
			const center = this.doc.createElement('div');
			center.className = 'w32-tb-win11-center';

			const startBtn = this.doc.createElement('button');
			startBtn.type = 'button';
			startBtn.className = 'w32-tb-win11-btn';
			startBtn.title = 'Start';
			startBtn.appendChild(makeWinFlagSvg('#0078d4'));
			this.bindInstantTaskbarActivate(startBtn, (ev) => {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				this.toggleShellStartMenu();
			});

			const searchBtn = this.doc.createElement('button');
			searchBtn.type = 'button';
			searchBtn.className = 'w32-tb-win11-btn';
			searchBtn.title = 'Search';
			searchBtn.textContent = '\u2315';
			searchBtn.style.fontSize = '17px';
			this.bindInstantTaskbarActivate(searchBtn, (ev) => {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				this.toggleShellStartMenu({ focusSearch: true });
			});

			center.append(startBtn, searchBtn);
			const pinnedBar: Array<[string, number, string]> = [
				['File Explorer', SHELL_START_CMD.EXPLORER, 'explorer'],
				['Notepad', SHELL_START_CMD.NOTEPAD, 'notepad'],
				['Command Prompt', SHELL_START_CMD.CMD, 'cmd'],
				['Settings', SHELL_START_CMD.SETTINGS, 'settings'],
			];
			for (const [label, cmdId, icon] of pinnedBar) {
				const btn = this.doc.createElement('button');
				btn.type = 'button';
				btn.className = 'w32-tb-win11-btn';
				btn.title = label;
				const img = this.doc.createElement('img');
				img.src = this.resolveDesktopRealIcon(icon);
				img.alt = label;
				btn.appendChild(img);
				this.bindInstantTaskbarActivate(btn, (ev) => {
					if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
					dispatchShellCmd(cmdId);
				});
				center.appendChild(btn);
			}
			overlay.appendChild(center);
		}

		// Right-side interactive System Tray (Quick Settings / Action Center + Live Clock)
		const tray = this.doc.createElement('div');
		tray.className = 'w32-tb-tray';

		const quickBtn = this.doc.createElement('button');
		quickBtn.type = 'button';
		quickBtn.className = 'w32-tb-tray-btn w32-tb-quick-btn';
		quickBtn.title =
			profile === 'win11'
				? 'Quick Settings (Wi-Fi, Volume, Battery)'
				: profile === 'win10'
					? 'Action Center, Network, Volume'
					: profile === 'winxp'
						? 'Volume'
						: 'Network and Volume';
		if (profile === 'winxp') {
			const volImg = this.doc.createElement('img');
			volImg.src = '/icons/windows-xp/audio-volume-high.png';
			volImg.alt = 'Volume';
			quickBtn.append(volImg);
		} else {
			const wifiImg = this.doc.createElement('img');
			wifiImg.src = `/icons/windows-real/${profile}/wifi-tray.png`;
			wifiImg.alt = 'Network';
			const volImg = this.doc.createElement('img');
			volImg.src = `/icons/windows-real/${profile}/volume-tray.png`;
			volImg.alt = 'Volume';
			quickBtn.append(wifiImg, volImg);
			if (profile === 'win10') {
				const acBadge = this.doc.createElement('span');
				acBadge.textContent = '\u25a4';
				acBadge.style.fontSize = '13px';
				quickBtn.appendChild(acBadge);
			}
		}
		this.bindInstantTaskbarActivate(quickBtn, (ev) => {
			if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
			this.openTrayQuickFlyout();
		});

		const clockBtn = this.doc.createElement('button');
		clockBtn.type = 'button';
		clockBtn.className = 'w32-tb-tray-btn w32-tb-clock';
		clockBtn.title = 'Clock and Calendar';
		const timeEl = this.doc.createElement('span');
		timeEl.className = 'w32-tb-clock-time';
		const dateEl = this.doc.createElement('span');
		dateEl.className = 'w32-tb-clock-date';
		clockBtn.append(timeEl, dateEl);
		this.bindInstantTaskbarActivate(clockBtn, (ev) => {
			if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
			this.openTrayClockFlyout();
		});

		this.taskbarClockEls.push({ timeEl, dateEl });
		this.updateTaskbarClocks();
		if (this.taskbarClockTimer === null) {
			this.taskbarClockTimer = setInterval(() => this.updateTaskbarClocks(), 15000);
		}

		tray.append(quickBtn, clockBtn);
		if (profile === 'win7') {
			const peekBtn = this.doc.createElement('button');
			peekBtn.type = 'button';
			peekBtn.className = 'w32-tb-win7-peek';
			peekBtn.title = 'Show desktop';
			this.bindInstantTaskbarActivate(peekBtn, (ev) => {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				this.closeContextMenu();
				this.closeTrayFlyout();
			});
			tray.appendChild(peekBtn);
		}
		overlay.appendChild(tray);
		rec.root.appendChild(overlay);
		this.prewarmStartMenu();
	}

	private bindInstantTaskbarActivate(
		el: HTMLElement,
		handler: (ev: Event) => void,
		capture = false,
	): void {
		let handledByPointerDown = false;
		el.addEventListener(
			'pointerdown',
			(ev: Event) => {
				const pe = ev as PointerEvent;
				if (typeof pe.button === 'number' && pe.button !== 0) return;
				if (pe.ctrlKey || pe.metaKey || pe.shiftKey || pe.altKey) return;
				handledByPointerDown = true;
				handler(ev);
			},
			capture,
		);
		el.addEventListener(
			'click',
			(ev: Event) => {
				const me = ev as MouseEvent;
				if (handledByPointerDown) {
					handledByPointerDown = false;
					if (typeof me.detail !== 'number' || me.detail > 0) {
						if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
						if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
						if (typeof ev.preventDefault === 'function') ev.preventDefault();
						return;
					}
				}
				handler(ev);
			},
			capture,
		);
		el.addEventListener(
			'pointercancel',
			() => {
				handledByPointerDown = false;
			},
			capture,
		);
	}

	private handleStartMenuCommand(kernel: X86HleKernel, cmdId: number): boolean {
		const action = resolveShellStartCommand(cmdId, this.osProfile);
		if (!action) return false;
		if (action.kind === 'exec') {
			void kernel.win32.callbacks.onShellExecute?.({
				verb: 'open',
				file: action.file,
				parameters: action.parameters,
				directory: '',
				showCmd: 1,
			});
			return true;
		}
		if (action.kind === 'run-dialog') {
			void kernel.win32.callbacks.onRunFileDialog?.({
				title: 'Run',
				prompt: 'Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.',
				workingDir: 'C:\\Windows',
				flags: 0,
			});
			return true;
		}
		if (action.kind === 'shutdown') {
			kernel.win32.callbacks.onShutdown?.(action.flags);
			return true;
		}
		return false;
	}

	private showContextMenu(cm: Win32ContextMenuSnapshot): void {
		this.closeContextMenu();
		this.closeOpenMenu();
		if (this.desktopShell && cm.menu.items.some((it) => it.id === 0xf120)) {
			this.renderFlagshipStartMenu(cm);
			return;
		}
		const popup = this.buildMenuPopup(cm.hwnd, cm.menu.items as Win32MenuItemExtended[], false);
		popup.classList.add('w32-context-menu');
		popup.addEventListener('click', () => {
			this.closeContextMenu();
		});
		const ownerRec = this.windows.get(cm.ownerHwnd) ?? this.windows.get(cm.hwnd) ?? this.windows.get(this.primaryEmbeddedHwnd);
		const hostEl = this.embedded && ownerRec ? ownerRec.clientArea : this.desktopEl;
		hostEl.appendChild(popup);
		popup.style.zIndex = '99999';
		const hostW = hostEl.clientWidth || 320;
		const hostH = hostEl.clientHeight || 240;
		const popW = popup.offsetWidth || 150;
		const popH = popup.offsetHeight || 100;
		const left = Math.max(0, Math.min(cm.x, Math.max(0, hostW - popW)));
		const top = Math.max(0, Math.min(cm.y, Math.max(0, hostH - popH)));
		popup.style.left = `${left}px`;
		popup.style.top = `${top}px`;
		this.activeContextMenuEl = popup;
	}

	private positionMenuPopup(topEl: HTMLElement): void {
		const popup = topEl.querySelector<HTMLElement>(':scope > .w32-menu-popup');
		if (!popup) return;
		// Compute offset relative to the menu bar trigger (never position:fixed inside a transformed DWM ancestor,
		// because CSS transform creates a containing block that doubles the window's (x, y) offset!).
		popup.style.position = 'absolute';
		popup.style.top = '100%';
		popup.style.left = '0';
		popup.style.right = 'auto';
		popup.style.zIndex = '99999';
		const triggerRect = topEl.getBoundingClientRect();
		const popupRect = popup.getBoundingClientRect();
		const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
		const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
		const deskRect = this.desktopEl.getBoundingClientRect();
		const boundRight = this.embedded && deskRect.width > 0 ? Math.min(vw, deskRect.right) : vw;
		const boundBottom = this.embedded && deskRect.height > 0 ? Math.min(vh, deskRect.bottom) : vh;
		if (popupRect.right > boundRight - 4) {
			const shiftLeft = Math.round(boundRight - 4 - popupRect.right);
			popup.style.left = `${shiftLeft}px`;
		}
		if (triggerRect.bottom + popupRect.height > boundBottom - 4 && triggerRect.top > popupRect.height) {
			popup.style.top = `${-Math.round(popupRect.height)}px`;
		}
	}

	private getOsMenuBarHeight(): number {
		switch (this.osProfile) {
			case 'win11':
				return 26;
			case 'win10':
			case 'win81':
				return 22;
			case 'win7':
				return 21;
			default:
				return 19;
		}
	}

	getPrimaryHwnd(): number {
		return this.primaryEmbeddedHwnd;
	}

	getPrimaryMenuBarHeight(): number {
		const rec = this.windows.get(this.primaryEmbeddedHwnd);
		return rec && rec.menuBar ? (rec.menuBar.offsetHeight || this.getOsMenuBarHeight()) : 0;
	}

	setTheme(theme: Win32HtmlTheme): void {
		this.desktopEl.classList.remove('w32-theme-win2k', 'w32-theme-wine');
		this.desktopEl.classList.add(`w32-theme-${theme}`);
	}

	setStudioTheme(theme: VibeStudioColorScheme): void {
		applyStudioThemePalette(this.desktopEl, getVibeStudioThemePalette(theme));
	}

	setHostMessageHandler(handler: ((msg: X86HleHostMessage) => void) | null): void {
		this.onHostMessage = handler;
	}

	private injectStyles(): void {
		if (!this.doc.head || this.doc.getElementById(STYLE_ELEMENT_ID)) return;
		const style = this.doc.createElement('style');
		style.id = STYLE_ELEMENT_ID;
		style.textContent = RENDERER_CSS;
		this.doc.head.appendChild(style);
	}

	private emitHostMessage(msg: X86HleHostMessage): void {
		if (this.onHostMessage) {
			this.onHostMessage(msg);
		}
	}

	// Window state a DOM control owns (edit text and selection, check state, list
	// selection). An in-process kernel gets it written straight into the window; a
	// session running in a worker gets a message, which arrives before the
	// notification the control sends next, so the window procedure sees the new state.
	private patchGuestWindow(hwnd: number, fields: Record<string, number | string | boolean>): void {
		if (this.attachedKernel) {
			const gw = this.attachedKernel.win32.getWindow(hwnd);
			if (gw) {
				Object.assign(gw, fields);
				this.attachedKernel.win32.windowTreeVersion++;
			}
			return;
		}
		if (this.remoteKernel) {
			this.emitHostMessage({ type: 'win32-patch', hwnd, fields } as unknown as X86HleHostMessage);
		}
	}

	// Common control actions (scroll bars, trackbars, up-down, list and tree views)
	// that run inside the Win32 subsystem rather than as a plain message.
	private callGuestWin32(method: string, ...args: Array<number | string | boolean>): void {
		if (this.attachedKernel) {
			const fn = (this.attachedKernel.win32 as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
			if (typeof fn === 'function') void fn.apply(this.attachedKernel.win32, args);
			return;
		}
		if (this.remoteKernel) {
			this.emitHostMessage({ type: 'win32-call', method, args } as unknown as X86HleHostMessage);
		}
	}

	// A session whose kernel runs in a worker: host messages, window patches and
	// control actions all go to `handler`, which posts them to the worker.
	attachToRemoteKernel(handler: (msg: X86HleHostMessage) => void): () => void {
		const prevHandler = this.onHostMessage;
		this.remoteKernel = true;
		this.onHostMessage = (msg) => {
			handler(msg);
			if (prevHandler) prevHandler(msg);
		};
		return () => {
			this.remoteKernel = false;
			this.onHostMessage = prevHandler;
		};
	}

	// Route any X86HleWorkerMessage received from an in-process kernel,
	// dedicated Web Worker, or separate-origin iframe.
	handleWorkerMessage(msg: X86HleWorkerMessage): void {
		if (!msg || typeof msg !== 'object') return;
		switch (msg.type) {
			case 'window-tree':
				this.renderWindowTree(msg.tree);
				break;
			case 'framebuffer':
				this.updateFramebuffer(msg.hwnd, msg.width, msg.height, msg.rgba);
				break;
			case 'audio':
				if (this.enableAudio) {
					this.playAudioPcm(msg.sampleRate, msg.channels, msg.format, msg.pcm);
				}
				break;
			case 'message-box':
				this.showMessageBox(msg.event);
				break;
			default:
				break;
		}
	}

	playAudioPcm(
		sampleRate: number,
		channels: number,
		format: 'f32' | 'i16',
		pcm: ArrayBuffer | Float32Array | Int16Array,
	): void {
		this.audio.play(sampleRate, channels, format, pcm);
	}

	renderWindowTree(tree: Win32WindowTreeSnapshot): void {
		const incomingCmId = tree.contextMenu?.id ?? 0;
		if (
			tree === this.lastRenderedTreeRef &&
			this.fbRevision === this.lastRenderedFbRevision &&
			this.closedByUserVersion === this.lastRenderedClosedVersion &&
			incomingCmId === this.lastContextMenuId
		) {
			return;
		}

		const pass = ++this.windowSyncPass;
		let seenCount = 0;
		const primary = selectPrimaryWin32Window(tree.windows);

		if (this.embedded) {
			const currentPrimary = tree.windows.find((w) => w.hwnd === this.primaryEmbeddedHwnd);
			const keepCurrent =
				currentPrimary &&
				currentPrimary.visible &&
				currentPrimary.parentHwnd === 0 &&
				!isHelperWin32Window(currentPrimary);
			if (!keepCurrent) {
				this.primaryEmbeddedHwnd = primary ? primary.hwnd : 0;
			}
		}

		if (this.closedByUserHwnds.size > 0) {
			const visibleTreeHwnds = new Set<number>();
			for (const w of tree.windows) {
				if (w.visible) visibleTreeHwnds.add(w.hwnd);
			}
			for (const hwnd of this.closedByUserHwnds) {
				if (!visibleTreeHwnds.has(hwnd)) {
					this.closedByUserHwnds.delete(hwnd);
					this.closedByUserVersion++;
				}
			}
		}

		// Read desktopEl dimensions once before any DOM writes in this frame to avoid
		// read-after-write layout thrashing across top-level windows.
		let deskW = 0;
		let deskH = 0;
		if (this.embedded || this.desktopShell) {
			deskW = this.desktopEl.clientWidth;
			deskH = this.desktopEl.clientHeight;
		}

		for (const winSnap of tree.windows) {
			let isPrimaryEmbedded = false;
			let shouldUseExternalHost = false;
			if (this.embedded) {
				if (winSnap.hwnd === this.primaryEmbeddedHwnd) {
					if (winSnap.parentHwnd !== 0 || isHelperWin32Window(winSnap)) {
						continue;
					}
					isPrimaryEmbedded = true;
				} else if (isSecondaryTopLevelWin32Window(winSnap, this.primaryEmbeddedHwnd)) {
					if (this.closedByUserHwnds.has(winSnap.hwnd)) {
						continue;
					}
					shouldUseExternalHost = this.createSecondaryWindowHost !== null;
				} else {
					continue;
				}
			}

			let rec = this.windows.get(winSnap.hwnd);
			const expectFillMode = isPrimaryEmbedded || shouldUseExternalHost;
			const hostModeMismatch =
				rec !== undefined &&
				(rec.isPrimaryEmbedded !== expectFillMode || (rec.externalHost !== null) !== shouldUseExternalHost);
			if (rec && hostModeMismatch) {
				for (const childHwnd of rec.controls.keys()) {
					this.releaseChildCanvas(childHwnd);
				}
				this.unobserveRectElement(rec.canvas);
				rec.root.remove();
				rec.externalHost?.close();
				this.windows.delete(winSnap.hwnd);
				rec = undefined;
			}
			if (!rec) {
				let externalHost: Win32SecondaryWindowHost | null = null;
				if (shouldUseExternalHost && this.createSecondaryWindowHost) {
					const targetHwnd = winSnap.hwnd;
					externalHost = this.createSecondaryWindowHost(winSnap, () => {
						this.closedByUserHwnds.add(targetHwnd);
						this.closedByUserVersion++;
						this.emitHostMessage({ type: 'close-window', hwnd: targetHwnd });
					});
				}
				const fillContainer = isPrimaryEmbedded || externalHost !== null;
				rec = this.createTopLevelWindow(winSnap, fillContainer, externalHost);
				this.windows.set(winSnap.hwnd, rec);
				if (externalHost) {
					externalHost.container.appendChild(rec.root);
				} else {
					this.desktopEl.appendChild(rec.root);
				}
				if (fillContainer || (winSnap.visible && isActivatingWindow(winSnap))) {
					rec.everShown = winSnap.visible;
					this.focusWindow(winSnap.hwnd);
				}
				if (fillContainer) {
					rec.root.focus({ preventScroll: true });
				}
			}
			if (rec.lastSyncPass !== pass) {
				rec.lastSyncPass = pass;
				seenCount++;
			}
			this.syncTopLevelWindow(rec, winSnap, deskW, deskH);
		}

		if (seenCount !== this.windows.size) {
			const liveTreeHwnds = new Set<number>();
			for (const w of tree.windows) liveTreeHwnds.add(w.hwnd);
			for (const [hwnd, rec] of this.windows.entries()) {
				if (rec.lastSyncPass !== pass) {
					for (const childHwnd of rec.controls.keys()) {
						this.releaseChildCanvas(childHwnd);
					}
					this.unobserveRectElement(rec.canvas);
					rec.root.remove();
					rec.externalHost?.close();
					this.windows.delete(hwnd);
					// Only discard cached pixels when the HWND is destroyed. Hidden Qt popups
					// (QMenu / Qt5159QWindowPopupSaveBits) are reused across ShowWindow cycles
					// and paint into their backing store before becoming visible again.
					if (!liveTreeHwnds.has(hwnd)) {
						this.fbCache.delete(hwnd);
					}
					if (this.closedByUserHwnds.delete(hwnd)) {
						this.closedByUserVersion++;
					}
				}
			}
		}

		if (tree.contextMenu && tree.contextMenu.id !== this.lastContextMenuId) {
			this.lastContextMenuId = tree.contextMenu.id;
			this.showContextMenu(tree.contextMenu);
		}

		if (this.onTitleChange) {
			const titleWin =
				tree.windows.find((w) => w.hwnd === this.primaryEmbeddedHwnd && !isHelperWin32Window(w)) ?? primary;
			const title = titleWin?.text.trim() ?? '';
			if (isCleanWin32Title(title) && title !== this.lastReportedTitle) {
				this.lastReportedTitle = title;
				this.onTitleChange(title);
			}
		}

		this.lastRenderedTreeRef = tree;
		this.lastRenderedFbRevision = this.fbRevision;
		this.lastRenderedClosedVersion = this.closedByUserVersion;
	}

	focusPrimaryWindow(): void {
		if (this.embedded) {
			let topSecondary: WindowDomRecord | null = null;
			let topZ = -1;
			for (const rec of this.windows.values()) {
				if (!rec.isPrimaryEmbedded && !rec.externalHost && rec.root.style.display !== 'none') {
					const z = parseInt(rec.root.style.zIndex || '0', 10) || 0;
					if (z >= topZ) {
						topZ = z;
						topSecondary = rec;
					}
				}
			}
			if (topSecondary) {
				this.focusWindow(topSecondary.hwnd);
				topSecondary.root.focus({ preventScroll: true });
				return;
			}
		}
		const rec = this.windows.get(this.primaryEmbeddedHwnd) ?? this.windows.values().next().value;
		if (rec) {
			this.focusWindow(rec.hwnd);
			rec.root.focus({ preventScroll: true });
		}
	}

	recenterEmbeddedWindows(): void {
		if (!this.embedded) return;
		const deskW = this.desktopEl.clientWidth;
		const deskH = this.desktopEl.clientHeight;
		if (deskW <= 0 || deskH <= 0) return;
		for (const rec of this.windows.values()) {
			if (rec.isPrimaryEmbedded || rec.externalHost || rec.userMoved || rec.isBorderlessPopup) continue;
			if (rec.root.style.display === 'none') continue;
			const titleH = rec.titleBar ? rec.titleBar.offsetHeight || 30 : 0;
			const clientW = parseInt(rec.clientArea.style.width || '0', 10) || 0;
			const clientH = parseInt(rec.clientArea.style.height || '0', 10) || 0;
			const dialogW = rec.root.offsetWidth || (clientW > 0 ? clientW + 2 : 0);
			const dialogH = rec.root.offsetHeight || (clientH > 0 ? clientH + titleH + 2 : 0);
			if (dialogW <= 0 || dialogH <= 0) continue;
			const leftPx = `${Math.max(0, Math.round((deskW - dialogW) / 2))}px`;
			const topPx = `${Math.max(0, Math.round((deskH - dialogH) / 2))}px`;
			if (rec.root.style.left !== leftPx) rec.root.style.left = leftPx;
			if (rec.root.style.top !== topPx) rec.root.style.top = topPx;
			this.invalidateWindowRects(rec);
			rec.lastWinKey = '';
		}
	}

	private getPresentedWindowFramebuffer(
		hwnd: number,
	): { width: number; height: number; rgba: Uint8ClampedArray } | null {
		const win32 = this.attachedKernel?.win32 as
			| {
					libernt?: {
						win3d?: {
							getWindowFramebuffer?: (
								h: number,
							) => { width: number; height: number; rgba: Uint8Array } | undefined;
						};
					};
					graphics?: {
						getWindowFramebuffer?: (
							h: number,
						) => { width: number; height: number; rgba: Uint8Array } | undefined;
					};
			  }
			| undefined;
		const presented =
			win32?.libernt?.win3d?.getWindowFramebuffer?.(hwnd) ??
			win32?.graphics?.getWindowFramebuffer?.(hwnd);
		if (
			!presented ||
			presented.width <= 0 ||
			presented.height <= 0 ||
			presented.rgba.byteLength < presented.width * presented.height * 4
		) {
			return null;
		}
		const rgba = new Uint8ClampedArray(
			presented.rgba.buffer,
			presented.rgba.byteOffset,
			presented.rgba.byteLength,
		);
		return { width: presented.width, height: presented.height, rgba };
	}

	private isPresentedWindow(hwnd: number): boolean {
		const win = this.attachedKernel?.win32?.getWindow?.(hwnd);
		if (win?.lastFramebufferSource === 'present') return true;
		if (win?.lastFramebufferSource === 'gdi') return false;
		return this.getPresentedWindowFramebuffer(hwnd) !== null;
	}

	updateFramebuffer(
		hwnd: number,
		width: number,
		height: number,
		rgba: Uint8ClampedArray | ArrayBuffer,
		source?: 'gdi' | 'present',
	): void {
		const pixels = rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba);
		const w = Math.max(1, Math.trunc(width));
		const h = Math.max(1, Math.trunc(height));
		const revision = this.fbRevision++;
		const existing = this.fbCache.get(hwnd);
		const fromPresent =
			source === 'present'
				? true
				: source === 'gdi'
					? false
					: this.attachedKernel
						? this.isPresentedWindow(hwnd)
						: Boolean(existing?.fromPresent);
		this.fbCache.set(hwnd, { width: w, height: h, rgba: pixels, revision, fromPresent });
		// Hidden or occluded custom child HWNDs keep their latest pixels in fbCache
		// without allocating a backing canvas or scheduling a rAF blit until visible.
		if (!this.windows.has(hwnd) && !this.childCanvases.has(hwnd)) {
			return;
		}
		// a guest can present the same window many times in one tick (UpdateWindow, every
		// DirectDraw Blt); copying each one to the canvas on the spot made one busy window
		// stall the title bars, menus and other windows, so canvases take the newest pixels
		// once per animation frame instead
		this.pendingBlits.add(hwnd);
		const view = this.doc.defaultView;
		if (!view || typeof view.requestAnimationFrame !== 'function') {
			this.flushFramebuffers();
			return;
		}
		if (this.blitFrame === 0) {
			this.blitFrame = view.requestAnimationFrame(() => {
				this.blitFrame = 0;
				if (this.blitFallbackTimer !== null) {
					clearTimeout(this.blitFallbackTimer);
					this.blitFallbackTimer = null;
				}
				this.flushFramebuffers();
			});
			// In hidden or backgrounded tabs rAF is throttled to 0-1 Hz, which would stall
			// pending blits; flush via a short timer fallback when the document is hidden.
			if (this.doc.hidden && this.blitFallbackTimer === null) {
				this.blitFallbackTimer = setTimeout(() => {
					this.blitFallbackTimer = null;
					if (this.blitFrame !== 0) {
						this.doc.defaultView?.cancelAnimationFrame(this.blitFrame);
						this.blitFrame = 0;
					}
					this.flushFramebuffers();
				}, 32);
			}
		}
	}

	// copies every pending framebuffer to its canvas now (also used before a canvas is read)
	flushFramebuffers(): void {
		if (this.pendingBlits.size === 0) return;
		const hwnds = [...this.pendingBlits];
		this.pendingBlits.clear();
		for (const hwnd of hwnds) {
			const fb = this.fbCache.get(hwnd);
			if (!fb) continue;
			const rec = this.windows.get(hwnd);
			if (rec) {
				this.blitToCanvas(rec, fb.width, fb.height, fb.rgba, fb.revision);
				continue;
			}
			const childRec = this.childCanvases.get(hwnd);
			if (childRec) {
				this.blitToChildCanvas(childRec, fb.width, fb.height, fb.rgba, fb.revision);
			}
		}
	}

	private scaleSource?: HTMLCanvasElement;
	private scaleSourceCtx?: CanvasRenderingContext2D | null;

	private get2dContext(canvas: HTMLCanvasElement, alpha: boolean): CanvasRenderingContext2D | null {
		let ctx: CanvasRenderingContext2D | null = null;
		try {
			ctx = canvas.getContext('2d', { alpha, desynchronized: true } as CanvasRenderingContext2DSettings);
		} catch {
			ctx = null;
		}
		if (!ctx) {
			ctx = canvas.getContext('2d', { alpha });
		}
		return ctx;
	}

	private fitCanvas(rec: ChildCanvasRecord, hwnd: number, width?: number, height?: number): void {
		if (rec.targetWidth === width && rec.targetHeight === height) return;
		rec.targetWidth = width;
		rec.targetHeight = height;
		const frame = this.fbCache.get(hwnd);
		if (frame) {
			this.blitToChildCanvas(rec, frame.width, frame.height, frame.rgba, frame.revision);
		}
	}

	private blitToChildCanvas(
		rec: ChildCanvasRecord,
		width: number,
		height: number,
		pixels: Uint8ClampedArray,
		revision?: number,
	): void {
		const targetW = rec.targetWidth ?? width;
		const targetH = rec.targetHeight ?? height;
		if (width <= 0 || height <= 0 || targetW <= 0 || targetH <= 0) return;
		const resized = rec.canvas.width !== targetW || rec.canvas.height !== targetH;
		if (!resized && revision !== undefined && revision === rec.lastBlittedRevision) return;
		if (resized) {
			rec.canvas.width = targetW;
			rec.canvas.height = targetH;
			setStyleIfChanged(rec.canvas, 'width', `${targetW}px`);
			setStyleIfChanged(rec.canvas, 'height', `${targetH}px`);
			this.invalidateRect(rec.canvas);
		}
		if (!rec.ctx) {
			rec.ctx = this.get2dContext(rec.canvas, false);
		}
		if (!rec.ctx) return;
		const expectedLen = width * height * 4;
		if (pixels.length < expectedLen) return;
		const view = pixels.length === expectedLen ? pixels : pixels.subarray(0, expectedLen);
		const canDirtyRect =
			!resized &&
			width === targetW &&
			height === targetH &&
			rec.imageData != null &&
			rec.imageData.width === width &&
			rec.imageData.height === height;
		if (canDirtyRect && rec.imageData) {
			const dst = rec.imageData.data;
			const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, width * height);
			const src32 =
				(view.byteOffset & 3) === 0
					? new Uint32Array(view.buffer, view.byteOffset, width * height)
					: null;
			let minX = width;
			let minY = height;
			let maxX = -1;
			let maxY = -1;
			if (src32) {
				for (let y = 0; y < height; y++) {
					const row = y * width;
					for (let x = 0; x < width; x++) {
						const idx = row + x;
						if (dst32[idx] !== src32[idx]) {
							if (x < minX) minX = x;
							if (x > maxX) maxX = x;
							if (y < minY) minY = y;
							if (y > maxY) maxY = y;
							dst32[idx] = src32[idx];
						}
					}
				}
			} else {
				for (let y = 0; y < height; y++) {
					const row = y * width * 4;
					for (let x = 0; x < width; x++) {
						const p = row + x * 4;
						if (
							dst[p] !== view[p] ||
							dst[p + 1] !== view[p + 1] ||
							dst[p + 2] !== view[p + 2] ||
							dst[p + 3] !== view[p + 3]
						) {
							if (x < minX) minX = x;
							if (x > maxX) maxX = x;
							if (y < minY) minY = y;
							if (y > maxY) maxY = y;
							dst[p] = view[p];
							dst[p + 1] = view[p + 1];
							dst[p + 2] = view[p + 2];
							dst[p + 3] = view[p + 3];
						}
					}
				}
			}
			if (maxX >= minX && maxY >= minY) {
				rec.ctx.putImageData(rec.imageData, 0, 0, minX, minY, maxX - minX + 1, maxY - minY + 1);
			}
			if (revision !== undefined) rec.lastBlittedRevision = revision;
			return;
		}
		if (!rec.imageData || rec.imageData.width !== width || rec.imageData.height !== height) {
			rec.imageData = rec.ctx.createImageData(width, height);
		}
		rec.imageData.data.set(view);
		if (width === targetW && height === targetH) {
			rec.ctx.putImageData(rec.imageData, 0, 0);
		} else {
			// putImageData ignores transforms. Scale the original guest pixels until the guest repaints.
			const source = (this.scaleSource ??= this.doc.createElement('canvas'));
			if (source.width !== width) source.width = width;
			if (source.height !== height) source.height = height;
			const ctx = (this.scaleSourceCtx ??= this.get2dContext(source, false));
			if (!ctx) return;
			ctx.putImageData(rec.imageData, 0, 0);
			const p = String(this.osProfile ?? '');
			rec.ctx.imageSmoothingEnabled = !(p === 'win31' || p === 'win95' || p === 'win98' || p === 'winme' || p === 'winnt4' || p === 'win2k');
			rec.ctx.drawImage(source, 0, 0, targetW, targetH);
		}
		if (revision !== undefined) rec.lastBlittedRevision = revision;
	}

	private queuePointerMove(hwnd: number, x: number, y: number, buttons: number): void {
		if (this.pendingMove && this.pendingMove.hwnd !== hwnd) {
			this.flushPendingMove();
		}
		// Leading-edge immediate dispatch when idle so the first hover move has 0 ms delay.
		if (this.moveFlushRaf === 0 && this.moveFlushTimer === null && !this.pendingMove) {
			this.emitHostMessage({
				type: 'mouse-event',
				hwnd,
				kind: 'move',
				x,
				y,
				buttons,
			});
			this.moveFlushTimer = setTimeout(() => {
				this.moveFlushTimer = null;
				this.flushPendingMove();
			}, 4);
			return;
		}
		// Trailing-edge coalesce for rapid pointermove bursts within the tight window.
		this.pendingMove = { hwnd, x, y, buttons };
		if (this.moveFlushRaf !== 0 || this.moveFlushTimer !== null) return;
		this.moveFlushTimer = setTimeout(() => {
			this.moveFlushTimer = null;
			this.flushPendingMove();
		}, 4);
	}

	private flushPendingMove(): void {
		if (this.moveFlushRaf !== 0) {
			this.doc.defaultView?.cancelAnimationFrame(this.moveFlushRaf);
			this.moveFlushRaf = 0;
		}
		if (this.moveFlushTimer !== null) {
			clearTimeout(this.moveFlushTimer);
			this.moveFlushTimer = null;
		}
		const pending = this.pendingMove;
		if (!pending) return;
		this.pendingMove = null;
		this.emitHostMessage({
			type: 'mouse-event',
			hwnd: pending.hwnd,
			kind: 'move',
			x: pending.x,
			y: pending.y,
			buttons: pending.buttons,
		});
	}

	private cancelPendingMove(onlyHwnd?: number): void {
		if (onlyHwnd !== undefined && this.pendingMove && this.pendingMove.hwnd !== onlyHwnd) {
			return;
		}
		if (this.moveFlushRaf !== 0) {
			this.doc.defaultView?.cancelAnimationFrame(this.moveFlushRaf);
			this.moveFlushRaf = 0;
		}
		if (this.moveFlushTimer !== null) {
			clearTimeout(this.moveFlushTimer);
			this.moveFlushTimer = null;
		}
		this.pendingMove = null;
	}

	private emitPointerLeave(hwnd: number): void {
		this.cancelPendingMove(hwnd);
		this.emitHostMessage({
			type: 'mouse-event',
			hwnd,
			kind: 'move',
			x: -1,
			y: -1,
			buttons: 0,
		});
	}

	private bindChildCanvasMouseEvents(canvas: HTMLCanvasElement, hwnd: number): void {
		const getCoords = (ev: MouseEvent): { x: number; y: number } => {
			const rect = this.getCachedRect(canvas);
			const frame = this.fbCache.get(hwnd);
			const maxW = Math.max(1, frame?.width || canvas.width || Math.round(rect.width));
			const maxH = Math.max(1, frame?.height || canvas.height || Math.round(rect.height));
			const scaled = this.isScaledViewport();
			const rawX = scaled
				? Math.floor((ev.clientX - rect.left) * (rect.width > 0 ? maxW / rect.width : 1))
				: Math.floor(ev.clientX - rect.left);
			const rawY = scaled
				? Math.floor((ev.clientY - rect.top) * (rect.height > 0 ? maxH / rect.height : 1))
				: Math.floor(ev.clientY - rect.top);
			const captured =
				typeof PointerEvent !== 'undefined' &&
				ev instanceof PointerEvent &&
				typeof canvas.hasPointerCapture === 'function' &&
				canvas.hasPointerCapture(ev.pointerId);
			const x = captured ? rawX : Math.max(0, Math.min(maxW - 1, rawX));
			const y = captured ? rawY : Math.max(0, Math.min(maxH - 1, rawY));
			return { x, y };
		};
		canvas.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
		});
		canvas.addEventListener('pointerdown', (ev: PointerEvent) => {
			ev.preventDefault();
			const topWinEl = canvas.closest<HTMLElement>('.w32-window[data-hwnd]');
			if (topWinEl) {
				const topHwnd = Number(topWinEl.dataset.hwnd);
				if (topHwnd) {
					const topRec = this.windows.get(topHwnd);
					if (!topRec?.isBorderlessPopup) {
						this.focusWindow(topHwnd);
						topRec?.root.focus({ preventScroll: true });
					}
				}
			}
			ev.stopPropagation();
			try {
				canvas.setPointerCapture(ev.pointerId);
			} catch {
				// Ignore synthetic events without active pointerId
			}
			const { x, y } = getCoords(ev);
			let kind: X86HleMouseKind = 'ldown';
			if (ev.button === 1) kind = 'mdown';
			else if (ev.button === 2) kind = 'rdown';
			this.flushPendingMove();
			this.emitHostMessage({
				type: 'mouse-event',
				hwnd,
				kind,
				x,
				y,
				buttons: mouseButtonsToWin32Mk(ev),
			});
		});
		const onChildPointerUp = (ev: PointerEvent) => {
			ev.preventDefault();
			const { x, y } = getCoords(ev);
			try {
				if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
			} catch {
				// Ignore
			}
			let kind: X86HleMouseKind = 'lup';
			if (ev.button === 1) kind = 'mup';
			else if (ev.button === 2) kind = 'rup';
			this.flushPendingMove();
			this.emitHostMessage({
				type: 'mouse-event',
				hwnd,
				kind,
				x,
				y,
				buttons: mouseButtonsToWin32Mk(ev),
			});
		};
		canvas.addEventListener('pointerup', onChildPointerUp);
		canvas.addEventListener('pointercancel', onChildPointerUp);
		canvas.addEventListener('pointermove', (ev: PointerEvent) => {
			const { x, y } = getCoords(ev);
			this.queuePointerMove(hwnd, x, y, mouseButtonsToWin32Mk(ev));
		});
		canvas.addEventListener('pointerleave', (ev: PointerEvent) => {
			if (typeof canvas.hasPointerCapture === 'function' && canvas.hasPointerCapture(ev.pointerId)) {
				return;
			}
			this.emitPointerLeave(hwnd);
		});
		canvas.addEventListener(
			'wheel',
			(ev: WheelEvent) => {
				ev.preventDefault();
				const { x, y } = getCoords(ev);
				const rawDelta = Math.round((-ev.deltaY / 100) * 120);
				const wheelDelta = rawDelta === 0 ? (ev.deltaY < 0 ? 120 : ev.deltaY > 0 ? -120 : 0) : rawDelta;
				if (wheelDelta === 0) return;
				this.flushPendingMove();
				this.emitHostMessage({
					type: 'mouse-event',
					hwnd,
					kind: 'wheel',
					x,
					y,
					buttons: mouseButtonsToWin32Mk(ev),
					wheelDelta,
				});
			},
			{ passive: false },
		);
	}

	private blitToCanvas(
		rec: WindowDomRecord,
		width: number,
		height: number,
		pixels: Uint8ClampedArray,
		revision?: number,
	): void {
		if (rec.externalHost) {
			this.blitToChildCanvas(rec, width, height, pixels, revision);
			return;
		}
		if (width <= 0 || height <= 0) return;
		if (revision !== undefined && revision === rec.lastBlittedRevision) return;
		const resized = rec.canvas.width !== width || rec.canvas.height !== height;
		if (resized) {
			rec.canvas.width = width;
			rec.canvas.height = height;
			setStyleIfChanged(rec.canvas, 'width', `${width}px`);
			setStyleIfChanged(rec.canvas, 'height', `${height}px`);
			this.invalidateRect(rec.canvas);
		}
		if (!rec.ctx) {
			rec.ctx = this.get2dContext(rec.canvas, Boolean(rec.isLayered));
		}
		if (!rec.ctx) return;
		const expectedLen = width * height * 4;
		if (pixels.length < expectedLen) return;
		const view = pixels.length === expectedLen ? pixels : pixels.subarray(0, expectedLen);
		if (!resized && rec.imageData && rec.imageData.width === width && rec.imageData.height === height) {
			if (pixelsEqual(rec.imageData.data, view)) {
				if (revision !== undefined) rec.lastBlittedRevision = revision;
				return;
			}
		} else {
			rec.imageData = rec.ctx.createImageData(width, height);
		}
		rec.imageData.data.set(view);
		rec.ctx.putImageData(rec.imageData, 0, 0);
		if (revision !== undefined) rec.lastBlittedRevision = revision;
	}

	private createShellAboutBanner(): HTMLDivElement {
		const banner = this.doc.createElement('div');
		banner.className = 'w32-shell-about-banner';

		const fallbackUrl = '/icons/windows-xp/winxp-about-banner.png';
		const modernBannerProfiles: Readonly<Record<string, string>> = {
			win7: 'Windows 7',
			win81: 'Windows 8.1',
			win10: 'Windows 10',
			win11: 'Windows 11',
		};
		const modernLabel = this.osProfile ? modernBannerProfiles[this.osProfile] : undefined;
		const bannerUrl = modernLabel
			? `/icons/windows-real/banners/${this.osProfile}-about-banner.png`
			: fallbackUrl;

		const img = this.doc.createElement('img');
		img.className = 'w32-shell-about-banner-img';
		img.setAttribute('src', bannerUrl);
		if (modernLabel) {
			img.onerror = () => {
				img.onerror = null;
				img.setAttribute('src', fallbackUrl);
			};
		}
		img.setAttribute('decoding', 'sync');
		img.setAttribute('fetchpriority', 'high');
		img.setAttribute('width', '413');
		img.setAttribute('height', '77');
		img.setAttribute('alt', modernLabel ?? 'Microsoft Windows XP Professional');
		img.setAttribute('draggable', 'false');

		banner.appendChild(img);
		return banner;
	}

	private createTopLevelWindow(
		snap: Win32WindowSnapshot,
		isPrimaryEmbedded = false,
		externalHost: Win32SecondaryWindowHost | null = null,
	): WindowDomRecord {
		const root = this.doc.createElement('div');
		root.className = externalHost
			? 'w32-window w32-embedded-primary w32-external-secondary'
			: isPrimaryEmbedded
				? 'w32-window w32-embedded-primary'
				: this.embedded
					? 'w32-window w32-embedded-secondary'
					: 'w32-window';
		root.dataset.hwnd = String(snap.hwnd);
		root.dataset.w32Class = snap.className;
		if (this.osProfile) {
			root.dataset.w32Os = this.osProfile;
		}
		root.tabIndex = 0;

		const clsLower = snap.className.toLowerCase();
		const isShellChromeless = !this.embedded && isChromelessShellWindow(snap);
		const borderlessPopup = !isPrimaryEmbedded && isBorderlessPopup(snap);
		const isLayered = !isPrimaryEmbedded && (snap.exStyle & WS_EX_LAYERED) !== 0;
		const isProgman = clsLower === 'progman' || clsLower === 'workerw';
		const isTaskbar = clsLower === 'shell_traywnd' || clsLower === 'shell_secondarytraywnd';
		const isShellPopup = clsLower === 'dv2controlhost' || clsLower === 'basebar' || clsLower === 'launchertipwnd';
		if (isShellChromeless) {
			root.classList.add('w32-borderless', 'w32-shell-window');
		} else if (borderlessPopup) {
			root.classList.add('w32-borderless');
		}
		if (isLayered) {
			root.classList.add('w32-layered');
		}
		if (isProgman) {
			root.classList.add('w32-shell-progman');
		}
		if (isTaskbar) {
			root.classList.add('w32-shell-taskbar');
		}
		if (isShellPopup) {
			root.classList.add('w32-shell-popup');
		}

		const hasCaption =
			!isPrimaryEmbedded &&
			!isShellChromeless &&
			!borderlessPopup &&
			(this.embedded || (snap.style & WS_CAPTION) === WS_CAPTION || snap.style === 0);
		let titleBar: HTMLDivElement | null = null;
		let titleText: HTMLSpanElement | null = null;

		if (hasCaption) {
			titleBar = this.doc.createElement('div');
			titleBar.className = this.embedded ? 'w32-vo-titlebar' : 'w32-titlebar';

			titleText = this.doc.createElement('span');
			titleText.className = 'w32-title-text';
			titleText.textContent = snap.text || snap.className;
			titleBar.appendChild(titleText);

			const btns = this.doc.createElement('div');
			btns.className = this.embedded ? 'vo-window-controls w32-vo-controls' : 'w32-caption-btns';

			const createCaptionGlyph = (kind: 'min' | 'max' | 'close'): SVGElement | Text => {
				if (typeof this.doc.createElementNS !== 'function') {
					return this.doc.createTextNode(kind === 'min' ? '_' : kind === 'max' ? '\u25a1' : '\u00d7');
				}
				const ns = 'http://www.w3.org/2000/svg';
				const svg = this.doc.createElementNS(ns, 'svg');
				svg.setAttribute('aria-hidden', 'true');
				if ((this.osProfile as string | undefined) === 'win31') {
					svg.setAttribute('viewBox', '0 0 9 9');
					svg.setAttribute('width', '9');
					svg.setAttribute('height', '9');
					svg.setAttribute('fill', 'currentColor');
					svg.setAttribute('shape-rendering', 'crispEdges');
					const poly = this.doc.createElementNS(ns, 'polygon');
					if (kind === 'min') {
						poly.setAttribute('points', '1,3 8,3 4.5,7');
					} else if (kind === 'max') {
						poly.setAttribute('points', '4.5,2 8,6 1,6');
					} else {
						const rect = this.doc.createElementNS(ns, 'rect');
						rect.setAttribute('x', '1');
						rect.setAttribute('y', '4');
						rect.setAttribute('width', '7');
						rect.setAttribute('height', '2');
						svg.appendChild(rect);
						return svg;
					}
					svg.appendChild(poly);
					return svg;
				}
				if (this.osProfile === 'win81' || this.osProfile === 'win10' || this.osProfile === 'win11') {
					svg.setAttribute('viewBox', '0 0 10 10');
					svg.setAttribute('width', '10');
					svg.setAttribute('height', '10');
					svg.setAttribute('fill', 'none');
					svg.setAttribute('stroke', 'currentColor');
					svg.setAttribute('stroke-width', '1');
					svg.setAttribute('shape-rendering', 'crispEdges');
					if (kind === 'min') {
						const line = this.doc.createElementNS(ns, 'line');
						line.setAttribute('x1', '0');
						line.setAttribute('y1', '5.5');
						line.setAttribute('x2', '10');
						line.setAttribute('y2', '5.5');
						svg.appendChild(line);
					} else if (kind === 'max') {
						const rect = this.doc.createElementNS(ns, 'rect');
						rect.setAttribute('x', '0.5');
						rect.setAttribute('y', '0.5');
						rect.setAttribute('width', '9');
						rect.setAttribute('height', '9');
						svg.appendChild(rect);
					} else {
						const p = this.doc.createElementNS(ns, 'path');
						p.setAttribute('d', 'M0.5 0.5 L9.5 9.5 M9.5 0.5 L0.5 9.5');
						p.setAttribute('shape-rendering', 'geometricPrecision');
						svg.appendChild(p);
					}
					return svg;
				}
				svg.setAttribute('viewBox', '0 0 9 9');
				svg.setAttribute('width', '9');
				svg.setAttribute('height', '9');
				svg.setAttribute('fill', 'currentColor');
				svg.setAttribute('shape-rendering', 'crispEdges');
				const addRect = (x: number, y: number, w: number, h: number): void => {
					const r = this.doc.createElementNS(ns, 'rect');
					r.setAttribute('x', String(x));
					r.setAttribute('y', String(y));
					r.setAttribute('width', String(w));
					r.setAttribute('height', String(h));
					svg.appendChild(r);
				};
				if (kind === 'min') {
					addRect(1, 7, 6, 2);
				} else if (kind === 'max') {
					addRect(0, 0, 9, 2);
					addRect(0, 2, 1, 7);
					addRect(8, 2, 1, 7);
					addRect(1, 8, 7, 1);
				} else {
					addRect(0, 1, 2, 1); addRect(6, 1, 2, 1);
					addRect(1, 2, 2, 1); addRect(5, 2, 2, 1);
					addRect(2, 3, 2, 1); addRect(4, 3, 2, 1);
					addRect(3, 4, 2, 1);
					addRect(2, 5, 2, 1); addRect(4, 5, 2, 1);
					addRect(1, 6, 2, 1); addRect(5, 6, 2, 1);
					addRect(0, 7, 2, 1); addRect(6, 7, 2, 1);
				}
				return svg;
			};

			const isShellAbout = snap.className === 'ShellAboutDialog';
			const hasSysMenu = this.embedded || (snap.style & WS_SYSMENU) !== 0 || snap.style === 0 || isShellAbout;
			if (!this.embedded && !isShellAbout && (snap.style & WS_MINIMIZEBOX) !== 0) {
				const minBtn = this.doc.createElement('button');
				minBtn.type = 'button';
				minBtn.className = 'w32-caption-btn w32-caption-btn-min';
				minBtn.appendChild(createCaptionGlyph('min'));
				minBtn.title = 'Minimize';
				btns.appendChild(minBtn);
			}
			if (!this.embedded && !isShellAbout && (snap.style & WS_MAXIMIZEBOX) !== 0) {
				const maxBtn = this.doc.createElement('button');
				maxBtn.type = 'button';
				maxBtn.className = 'w32-caption-btn w32-caption-btn-max';
				maxBtn.appendChild(createCaptionGlyph('max'));
				maxBtn.title = 'Maximize';
				btns.appendChild(maxBtn);
			}
			if (hasSysMenu) {
				const closeBtn = this.doc.createElement('button');
				closeBtn.type = 'button';
				if (this.embedded) {
					closeBtn.className = 'vo-window-close';
					closeBtn.setAttribute('aria-label', `Close ${snap.text || snap.className || 'dialog'}`);
				} else {
					closeBtn.className = 'w32-caption-btn w32-caption-btn-close';
					closeBtn.appendChild(createCaptionGlyph('close'));
				}
				closeBtn.title = 'Close';
				closeBtn.addEventListener('pointerdown', (ev) => {
					ev.stopPropagation();
				});
				closeBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					this.emitHostMessage({ type: 'close-window', hwnd: snap.hwnd });
				});
				btns.appendChild(closeBtn);
			}

			titleBar.appendChild(btns);
			root.appendChild(titleBar);
		} else if (!isPrimaryEmbedded && (snap.style & WS_BORDER) === 0) {
			root.classList.add('w32-borderless');
		}

		const clientArea = this.doc.createElement('div');
		clientArea.className = 'w32-client';

		const canvas = this.doc.createElement('canvas');
		canvas.className = 'w32-gdi-canvas';
		clientArea.appendChild(canvas);

		if (snap.className === 'ShellAboutDialog') {
			root.classList.add('w32-shell-about');
			clientArea.appendChild(this.createShellAboutBanner());
		}

		const controlsLayer = this.doc.createElement('div');
		controlsLayer.className = 'w32-controls-layer';
		clientArea.appendChild(controlsLayer);

		root.appendChild(clientArea);

		const rec: WindowDomRecord = {
			hwnd: snap.hwnd,
			isPrimaryEmbedded,
			isBorderlessPopup: borderlessPopup,
			isLayered,
			isShellTaskbar: isTaskbar,
			externalHost,
			lastExternalTitle: '',
			lastExternalSizeKey: '',
			root,
			titleBar,
			titleText,
			menuBar: null,
			clientArea,
			canvas,
			ctx: null,
			imageData: null,
			lastBlittedRevision: -1,
			controlsLayer,
			controls: new Map(),
			controlCaches: new Map(),
			controlSyncPass: 0,
			dragOffsetX: 0,
			dragOffsetY: 0,
			userMoved: false,
			menuSignature: '',
			lastMenuRef: null,
			lastWinKey: '',
			lastPureCanvas: false,
			lastSyncPass: 0,
			keyMenuSeq: snap.keyMenu?.seq ?? 0,
		};

		this.bindWindowEvents(rec);
		return rec;
	}

	private bindWindowEvents(rec: WindowDomRecord): void {
		rec.root.addEventListener('mousedown', () => {
			if (!rec.isBorderlessPopup) {
				this.focusWindow(rec.hwnd);
			}
		});

		// Titlebar dragging (pointer events with capture + container clamping)
		if (rec.titleBar) {
			const titleBar = rec.titleBar;
			titleBar.addEventListener('pointerdown', (ev: PointerEvent) => {
				if (ev.button !== 0) return;
				if ((ev.target as HTMLElement | null)?.closest('button, .w32-caption-btn, .vo-window-controls')) return;
				ev.preventDefault();
				ev.stopPropagation();
				this.focusWindow(rec.hwnd);
				this.activeDragCleanup?.();

				const pointerId = ev.pointerId;
				const startX = ev.clientX;
				const startY = ev.clientY;
				const startLeft = rec.root.offsetLeft;
				const startTop = rec.root.offsetTop;

				try {
					titleBar.setPointerCapture(pointerId);
				} catch {
					// Pointer capture may fail for synthetic events.
				}

				const onMove = (moveEv: PointerEvent) => {
					if (moveEv.pointerId !== pointerId) return;
					const deskW = this.desktopEl.clientWidth;
					const deskH = this.desktopEl.clientHeight;
					const winW = rec.root.offsetWidth;
					const titleH = titleBar.offsetHeight || 28;
					const rawLeft = Math.round(startLeft + (moveEv.clientX - startX));
					const rawTop = Math.round(startTop + (moveEv.clientY - startY));
					const maxLeft = deskW > 0 ? Math.max(0, deskW - Math.min(winW, deskW)) : rawLeft;
					const maxTop = deskH > 0 ? Math.max(0, deskH - titleH) : rawTop;
					const nextLeft = deskW > 0 ? Math.max(0, Math.min(maxLeft, rawLeft)) : rawLeft;
					const nextTop = deskH > 0 ? Math.max(0, Math.min(maxTop, rawTop)) : Math.max(0, rawTop);
					const nextLeftPx = `${nextLeft}px`;
					const nextTopPx = `${nextTop}px`;
					if (rec.root.style.left !== nextLeftPx) rec.root.style.left = nextLeftPx;
					if (rec.root.style.top !== nextTopPx) rec.root.style.top = nextTopPx;
					this.invalidateWindowRects(rec);
					rec.userMoved = true;
				};

				const cleanup = () => {
					titleBar.removeEventListener('pointermove', onMove);
					titleBar.removeEventListener('pointerup', onUp);
					titleBar.removeEventListener('pointercancel', onUp);
					this.doc.defaultView?.removeEventListener('blur', cleanup);
					try {
						if (titleBar.hasPointerCapture(pointerId)) {
							titleBar.releasePointerCapture(pointerId);
						}
					} catch {
						// Ignore if already released.
					}
					if (this.activeDragCleanup === cleanup) {
						this.activeDragCleanup = null;
					}
				};

				const onUp = (upEv: PointerEvent) => {
					if (upEv.pointerId !== pointerId) return;
					cleanup();
				};

				this.activeDragCleanup = cleanup;
				titleBar.addEventListener('pointermove', onMove);
				titleBar.addEventListener('pointerup', onUp);
				titleBar.addEventListener('pointercancel', onUp);
				this.doc.defaultView?.addEventListener('blur', cleanup);
			});
		}

		// Map pointer coordinates directly against rec.canvas: 1:1 raw CSS pixels for
		// unscaled canvases (such as embedded dialogs and multi-child windows), and
		// proportional scaling only for genuinely CSS-scaled surfaces (pure-canvas / external).
		const isScaledCanvas = (): boolean =>
			this.isScaledViewport() ||
			rec.root.classList.contains('w32-pure-canvas') ||
			rec.root.classList.contains('w32-external-secondary');

		const getClientCoords = (ev: MouseEvent): { x: number; y: number } => {
			const rect = this.getCachedRect(rec.canvas);
			const frame = this.fbCache.get(rec.hwnd);
			const maxW = Math.max(1, frame?.width || rec.canvas.width || Math.round(rect.width));
			const maxH = Math.max(1, frame?.height || rec.canvas.height || Math.round(rect.height));
			let rawX: number;
			let rawY: number;
			if (isScaledCanvas()) {
				const scaleX = rect.width > 0 ? maxW / rect.width : 1;
				const scaleY = rect.height > 0 ? maxH / rect.height : 1;
				rawX = Math.floor((ev.clientX - rect.left) * scaleX);
				rawY = Math.floor((ev.clientY - rect.top) * scaleY);
			} else {
				rawX = Math.floor(ev.clientX - rect.left);
				rawY = Math.floor(ev.clientY - rect.top);
			}
			const x = Math.max(0, Math.min(maxW - 1, rawX));
			const y = Math.max(0, Math.min(maxH - 1, rawY));
			return { x, y };
		};

		rec.root.addEventListener('contextmenu', (ev: MouseEvent) => {
			ev.preventDefault();
			ev.stopPropagation();
			const target = ev.target as HTMLElement | null;
			if (
				target === rec.canvas ||
				target?.classList.contains('w32-child-canvas') ||
				target?.classList.contains('w32-gdi-canvas')
			) {
				return;
			}
			const ctrlEl = target?.closest<HTMLElement>('.w32-ctrl[data-hwnd]');
			const targetHwnd = ctrlEl ? (Number(ctrlEl.dataset.hwnd) || rec.hwnd) : rec.hwnd;
			const targetEl = ctrlEl ?? rec.clientArea;
			const rect = targetEl.getBoundingClientRect();
			const scaled = this.isScaledViewport();
			const logicalW = targetEl.offsetWidth || Math.round(rect.width);
			const logicalH = targetEl.offsetHeight || Math.round(rect.height);
			const x = Math.max(
				0,
				Math.floor((ev.clientX - rect.left) * (scaled && rect.width > 0 ? logicalW / rect.width : 1)),
			);
			const y = Math.max(
				0,
				Math.floor((ev.clientY - rect.top) * (scaled && rect.height > 0 ? logicalH / rect.height : 1)),
			);
			this.flushPendingMove();
			this.emitHostMessage({ type: 'mouse-event', hwnd: targetHwnd, kind: 'rdown', x, y, buttons: MK_RBUTTON });
			this.emitHostMessage({ type: 'mouse-event', hwnd: targetHwnd, kind: 'rup', x, y, buttons: 0 });
		});

		rec.canvas.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
		});

		const getCanvasClientCoords = (ev: PointerEvent | MouseEvent): { x: number; y: number } => {
			const captured =
				typeof PointerEvent !== 'undefined' &&
				ev instanceof PointerEvent &&
				typeof rec.canvas.hasPointerCapture === 'function' &&
				rec.canvas.hasPointerCapture(ev.pointerId);
			if (!captured) return getClientCoords(ev);
			const rect = this.getCachedRect(rec.canvas);
			if (isScaledCanvas()) {
				const scaleX = rect.width > 0 ? Math.max(1, rec.canvas.width) / rect.width : 1;
				const scaleY = rect.height > 0 ? Math.max(1, rec.canvas.height) / rect.height : 1;
				return {
					x: Math.floor((ev.clientX - rect.left) * scaleX),
					y: Math.floor((ev.clientY - rect.top) * scaleY),
				};
			}
			return {
				x: Math.floor(ev.clientX - rect.left),
				y: Math.floor(ev.clientY - rect.top),
			};
		};

		rec.canvas.addEventListener('pointerdown', (ev: PointerEvent) => {
			ev.preventDefault();
			if (!rec.isBorderlessPopup) {
				this.focusWindow(rec.hwnd);
				rec.root.focus();
			}
			try {
				rec.canvas.setPointerCapture(ev.pointerId);
			} catch {
				// Ignore synthetic events without active pointerId
			}
			const { x, y } = getCanvasClientCoords(ev);
			let kind: X86HleMouseKind = 'ldown';
			if (ev.button === 1) kind = 'mdown';
			else if (ev.button === 2) kind = 'rdown';
			this.flushPendingMove();
			this.emitHostMessage({
				type: 'mouse-event',
				hwnd: rec.hwnd,
				kind,
				x,
				y,
				buttons: mouseButtonsToWin32Mk(ev),
			});
		});

		const onRootPointerUp = (ev: PointerEvent) => {
			ev.preventDefault();
			const { x, y } = getCanvasClientCoords(ev);
			try {
				if (rec.canvas.hasPointerCapture(ev.pointerId)) rec.canvas.releasePointerCapture(ev.pointerId);
			} catch {
				// Ignore
			}
			let kind: X86HleMouseKind = 'lup';
			if (ev.button === 1) kind = 'mup';
			else if (ev.button === 2) kind = 'rup';
			this.flushPendingMove();
			this.emitHostMessage({
				type: 'mouse-event',
				hwnd: rec.hwnd,
				kind,
				x,
				y,
				buttons: mouseButtonsToWin32Mk(ev),
			});
		};
		rec.canvas.addEventListener('pointerup', onRootPointerUp);
		rec.canvas.addEventListener('pointercancel', onRootPointerUp);

		rec.canvas.addEventListener('pointermove', (ev: PointerEvent) => {
			const { x, y } = getCanvasClientCoords(ev);
			this.queuePointerMove(rec.hwnd, x, y, mouseButtonsToWin32Mk(ev));
		});

		rec.canvas.addEventListener('pointerleave', (ev: PointerEvent) => {
			if (typeof rec.canvas.hasPointerCapture === 'function' && rec.canvas.hasPointerCapture(ev.pointerId)) {
				return;
			}
			this.emitPointerLeave(rec.hwnd);
		});

		rec.canvas.addEventListener(
			'wheel',
			(ev: WheelEvent) => {
				ev.preventDefault();
				const { x, y } = getCanvasClientCoords(ev);
				const rawDelta = Math.round((-ev.deltaY / 100) * 120);
				const wheelDelta = rawDelta === 0 ? (ev.deltaY < 0 ? 120 : ev.deltaY > 0 ? -120 : 0) : rawDelta;
				if (wheelDelta === 0) return;
				this.flushPendingMove();
				this.emitHostMessage({
					type: 'mouse-event',
					hwnd: rec.hwnd,
					kind: 'wheel',
					x,
					y,
					buttons: mouseButtonsToWin32Mk(ev),
					wheelDelta,
				});
			},
			{ passive: false },
		);

		// Keyboard forwarding when window has focus (skip normal typing inside HTML inputs,
		// but always forward Win32 app shortcuts and modifier state).
		rec.root.addEventListener('keydown', (ev: KeyboardEvent) => {
			const target = ev.target as HTMLElement | null;
			const inInput = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
			const appShortcut = isWin32AppShortcut(ev);
			const isModifier = ev.key === 'Control' || ev.key === 'Shift' || ev.key === 'Alt';

			if (inInput && !appShortcut && !isModifier) {
				return;
			}
			if (appShortcut || (!inInput && shouldPreventGameKeyDefault(ev))) {
				ev.preventDefault();
			}
			// Ensure guest keyState has active modifiers before delivering an accelerator keydown.
			if (appShortcut) {
				if (ev.ctrlKey) {
					this.emitHostMessage({ type: 'key-event', hwnd: rec.hwnd, kind: 'down', keyCode: 0x11, lParam: makeWin32KeyLParam(0x11, false) });
				}
				if (ev.shiftKey) {
					this.emitHostMessage({ type: 'key-event', hwnd: rec.hwnd, kind: 'down', keyCode: 0x10, lParam: makeWin32KeyLParam(0x10, false) });
				}
				if (ev.altKey) {
					this.emitHostMessage({ type: 'key-event', hwnd: rec.hwnd, kind: 'down', keyCode: 0x12, lParam: makeWin32KeyLParam(0x12, false) });
				}
			}
			const vk = domKeyToWin32Vk(ev);
			this.emitHostMessage({
				type: 'key-event',
				hwnd: rec.hwnd,
				kind: 'down',
				keyCode: vk,
				lParam: makeWin32KeyLParam(vk, false, isAltContext(ev)),
			});
			if (!inInput && !appShortcut && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
				this.emitHostMessage({
					type: 'key-event',
					hwnd: rec.hwnd,
					kind: 'char',
					keyCode: ev.key.charCodeAt(0),
					lParam: makeWin32KeyLParam(vk, false),
				});
			} else if (isAltContext(ev) && vk !== 0x12) {
				// WM_SYSCHAR carries the unshifted character of the key (Alt+F gives 'f')
				const code =
					vk >= 0x41 && vk <= 0x5a
						? vk + 0x20
						: (vk >= 0x30 && vk <= 0x39) || vk === 0x20
							? vk
							: ev.key.length === 1
								? ev.key.charCodeAt(0)
								: 0;
				if (code !== 0) {
					this.emitHostMessage({
						type: 'key-event',
						hwnd: rec.hwnd,
						kind: 'char',
						keyCode: code,
						lParam: makeWin32KeyLParam(vk, false, true),
					});
				}
			}
		});

		rec.root.addEventListener('keyup', (ev: KeyboardEvent) => {
			const target = ev.target as HTMLElement | null;
			const inInput = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
			const appShortcut = isWin32AppShortcut(ev);
			const isModifier = ev.key === 'Control' || ev.key === 'Shift' || ev.key === 'Alt';
			if (inInput && !appShortcut && !isModifier) {
				return;
			}
			if (appShortcut || (!inInput && shouldPreventGameKeyDefault(ev))) {
				ev.preventDefault();
			}
			const vk = domKeyToWin32Vk(ev);
			this.emitHostMessage({
				type: 'key-event',
				hwnd: rec.hwnd,
				kind: 'up',
				keyCode: vk,
				lParam: makeWin32KeyLParam(vk, true, isAltContext(ev)),
			});
		});
	}

	private focusWindow(hwnd: number): void {
		if (this.activeHwnd === hwnd) {
			const cur = this.windows.get(hwnd);
			if (cur?.externalHost) {
				cur.externalHost.focus();
			}
			return;
		}
		const prevHwnd = this.activeHwnd;
		this.activeHwnd = hwnd;
		this.zCounter += 1;
		const applyWindowFocusState = (rec: WindowDomRecord, isActive: boolean): void => {
			if (rec.externalHost) {
				if (rec.root.style.zIndex !== '1') rec.root.style.zIndex = '1';
				rec.root.classList.toggle('w32-inactive', !isActive);
				if (isActive) rec.externalHost.focus();
			} else if (rec.isPrimaryEmbedded || rec.root.classList.contains('w32-shell-progman')) {
				if (rec.root.style.zIndex !== '1') rec.root.style.zIndex = '1';
				rec.root.classList.toggle('w32-inactive', !isActive);
			} else if (rec.root.classList.contains('w32-shell-taskbar')) {
				if (rec.root.style.zIndex !== '9000') rec.root.style.zIndex = '9000';
				rec.root.classList.toggle('w32-inactive', !isActive);
			} else if (rec.root.classList.contains('w32-shell-popup')) {
				if (rec.root.style.zIndex !== '9500') rec.root.style.zIndex = '9500';
				rec.root.classList.toggle('w32-inactive', !isActive);
			} else if (isActive) {
				rec.root.classList.remove('w32-inactive');
				const zStr = String(this.zCounter);
				if (rec.root.style.zIndex !== zStr) rec.root.style.zIndex = zStr;
			} else {
				rec.root.classList.add('w32-inactive');
			}
		};
		if (prevHwnd !== 0) {
			const prevRec = this.windows.get(prevHwnd);
			if (prevRec) applyWindowFocusState(prevRec, false);
		}
		const nextRec = this.windows.get(hwnd);
		if (nextRec) {
			applyWindowFocusState(nextRec, true);
		}
	}

	private syncTopLevelWindow(
		rec: WindowDomRecord,
		snap: Win32WindowSnapshot,
		deskW: number,
		deskH: number,
	): void {
		const clientW = Math.max(1, Math.round(snap.clientRect.right - snap.clientRect.left));
		const clientH = Math.max(1, Math.round(snap.clientRect.bottom - snap.clientRect.top));
		const rectLeft = Math.round(snap.rect.left);
		const rectTop = Math.round(snap.rect.top);
		const isLayered = !rec.isPrimaryEmbedded && (snap.exStyle & WS_EX_LAYERED) !== 0;
		const isPureCanvas = rec.isPrimaryEmbedded && snap.children.length === 0;
		const hasMenu = Boolean(snap.menu && snap.menu.items.length > 0);
		const useDeskDims =
			!rec.isPrimaryEmbedded && !rec.userMoved && (this.embedded || (this.desktopShell && rec.isShellTaskbar));
		const winKey =
			`${snap.visible ? 1 : 0}|${snap.text}|${snap.className}|${clientW}x${clientH}|${rectLeft},${rectTop}|` +
			`${isPureCanvas ? 1 : 0}|${rec.userMoved ? 1 : 0}|${hasMenu ? 1 : 0}|${isLayered ? 1 : 0}|${useDeskDims ? `${deskW}x${deskH}` : ''}`;

		let popupBecameVisible = false;
		if (winKey !== rec.lastWinKey) {
			// Batch layout reads before any style or text writes to prevent forced synchronous reflows.
			let menuBarH = 0;
			if (rec.externalHost && hasMenu) {
				menuBarH = rec.menuBar?.offsetHeight || this.getOsMenuBarHeight();
			}
			let embeddedDialogW = 0;
			let embeddedDialogH = 0;
			if (!rec.isPrimaryEmbedded && !rec.userMoved && this.embedded) {
				const titleH = rec.titleBar ? rec.titleBar.offsetHeight || 30 : 0;
				embeddedDialogW = rec.root.offsetWidth || clientW + 2;
				embeddedDialogH = rec.root.offsetHeight || clientH + titleH + 2;
			}

			rec.lastWinKey = winKey;
			if (Boolean(rec.isLayered) !== isLayered) {
				rec.isLayered = isLayered;
				rec.root.classList.toggle('w32-layered', isLayered);
			}

			const wasHidden = !rec.everShown || rec.root.style.display === 'none';
			const nextDisplay = snap.visible ? 'flex' : 'none';
			if (rec.root.style.display !== nextDisplay) {
				rec.root.style.display = nextDisplay;
			}
			if (snap.visible && wasHidden) {
				rec.everShown = true;
				popupBecameVisible = rec.isBorderlessPopup;
				if (isActivatingWindow(snap)) {
					this.focusWindow(snap.hwnd);
				} else if (rec.isBorderlessPopup) {
					// Captionless WS_POPUP menus (FILE system menu, Switch Windows, context popups)
					// do not steal activation, but must stack above the primary embedded window.
					this.zCounter = Math.max(this.zCounter + 1, 9600);
					const zStr = String(this.zCounter);
					if (rec.root.style.zIndex !== zStr) rec.root.style.zIndex = zStr;
				}
			}

			if (rec.titleText) {
				const nextTitleText = snap.text || snap.className;
				if (rec.titleText.textContent !== nextTitleText) {
					rec.titleText.textContent = nextTitleText;
				}
			}

			if (rec.externalHost) {
				const nextTitle = isCleanWin32Title(snap.text)
					? snap.text.trim()
					: (snap.text.trim() || snap.className);
				if (nextTitle && nextTitle !== rec.lastExternalTitle) {
					rec.lastExternalTitle = nextTitle;
					rec.externalHost.setTitle(nextTitle);
				}
				const sizeKey = `${clientW}x${clientH}+${menuBarH}`;
				if (sizeKey !== rec.lastExternalSizeKey) {
					const isInitial = rec.lastExternalSizeKey === '';
					rec.lastExternalSizeKey = sizeKey;
					rec.externalHost.setClientSize(clientW, clientH, menuBarH, isInitial);
				}
			} else if (!rec.isPrimaryEmbedded) {
				const wPx = `${clientW}px`;
				const hPx = `${clientH}px`;
				if (rec.clientArea.style.width !== wPx) rec.clientArea.style.width = wPx;
				if (rec.clientArea.style.height !== hPx) rec.clientArea.style.height = hPx;
			}

			if (!rec.isPrimaryEmbedded && !rec.userMoved) {
				if (this.embedded && !rec.isBorderlessPopup) {
					const leftPx = `${deskW > 0 ? Math.max(0, Math.round((deskW - embeddedDialogW) / 2)) : 0}px`;
					const topPx = `${deskH > 0 ? Math.max(0, Math.round((deskH - embeddedDialogH) / 2)) : 0}px`;
					if (rec.root.style.left !== leftPx) rec.root.style.left = leftPx;
					if (rec.root.style.top !== topPx) rec.root.style.top = topPx;
				} else if (this.embedded && rec.isBorderlessPopup) {
					// Place borderless popups at their guest anchor coordinates relative to the
					// primary window's client origin (which is (0, 0) in the embedded stage).
					const primaryOrigin = this.attachedKernel?.win32
						.getMouseInputState()
						.windowOrigins.find((w) => w.hwnd === this.primaryEmbeddedHwnd);
					const offX = primaryOrigin ? primaryOrigin.clientOriginX : 0;
					const offY = primaryOrigin ? primaryOrigin.clientOriginY : 0;
					const maxLeft = deskW > 0 ? Math.max(0, deskW - clientW) : Math.max(0, rectLeft - offX);
					const maxTop = deskH > 0 ? Math.max(0, deskH - clientH) : Math.max(0, rectTop - offY);
					const left = Math.max(0, Math.min(maxLeft, Math.round(rectLeft - offX)));
					const top = Math.max(0, Math.min(maxTop, Math.round(rectTop - offY)));
					const leftPx = `${left}px`;
					const topPx = `${top}px`;
					if (rec.root.style.left !== leftPx) rec.root.style.left = leftPx;
					if (rec.root.style.top !== topPx) rec.root.style.top = topPx;
				} else {
					let left = rectLeft;
					let top = rectTop;
					if (this.desktopShell && rec.isShellTaskbar) {
						if (deskW > 0 && deskH > 0 && left === 0 && top === 0 && clientH > 0 && clientH <= deskH / 2) {
							top = Math.max(0, deskH - clientH);
							const deskWPx = `${deskW}px`;
							if (rec.clientArea.style.width !== deskWPx) rec.clientArea.style.width = deskWPx;
						}
						this.ensureTaskbarShellOverlay(rec, snap);
					}
					const leftPx = `${left}px`;
					const topPx = `${top}px`;
					if (rec.root.style.left !== leftPx) rec.root.style.left = leftPx;
					if (rec.root.style.top !== topPx) rec.root.style.top = topPx;
				}
			}

			// Pure framebuffer apps (e.g. DOOM, Spider Solitaire) with no child controls scale cleanly inside embedded host windows.
			if (rec.lastPureCanvas !== isPureCanvas) {
				rec.lastPureCanvas = isPureCanvas;
				rec.root.classList.toggle('w32-pure-canvas', isPureCanvas);
			}
			this.invalidateWindowRects(rec);
		}

		if (rec.externalHost) this.fitCanvas(rec, snap.hwnd, clientW, clientH);
		let cached = this.fbCache.get(snap.hwnd);
		if (
			this.attachedKernel &&
			!cached?.fromPresent &&
			(!cached || cached.width !== clientW || cached.height !== clientH || popupBecameVisible)
		) {
			if (this.isPresentedWindow(snap.hwnd)) {
				if (!cached) {
					const presentedFb = this.getPresentedWindowFramebuffer(snap.hwnd);
					if (presentedFb) {
						const revision = this.fbRevision++;
						cached = {
							width: presentedFb.width,
							height: presentedFb.height,
							rgba: presentedFb.rgba,
							revision,
							fromPresent: true,
						};
						this.fbCache.set(snap.hwnd, cached);
					}
				}
			} else {
				const liveFb = this.attachedKernel.getWindowFramebuffer(snap.hwnd);
				if (
					liveFb &&
					liveFb.width > 0 &&
					liveFb.height > 0 &&
					liveFb.rgba.length >= liveFb.width * liveFb.height * 4 &&
					(!cached || (liveFb.width === clientW && liveFb.height === clientH))
				) {
					const revision = this.fbRevision++;
					cached = {
						width: liveFb.width,
						height: liveFb.height,
						rgba: liveFb.rgba,
						revision,
						fromPresent: false,
					};
					this.fbCache.set(snap.hwnd, cached);
				}
			}
		}
		if (cached) {
			if (cached.revision !== rec.lastBlittedRevision) {
				this.blitToCanvas(rec, cached.width, cached.height, cached.rgba, cached.revision);
			}
		} else if (rec.canvas.width !== clientW || rec.canvas.height !== clientH) {
			rec.canvas.width = clientW;
			rec.canvas.height = clientH;
			const cwPx = `${clientW}px`;
			const chPx = `${clientH}px`;
			if (rec.canvas.style.width !== cwPx) rec.canvas.style.width = cwPx;
			if (rec.canvas.style.height !== chPx) rec.canvas.style.height = chPx;
			this.invalidateRect(rec.canvas);
		}

		this.syncMenuBar(rec, snap.hwnd, snap.menu);
		if (snap.keyMenu && snap.keyMenu.seq !== rec.keyMenuSeq) {
			rec.keyMenuSeq = snap.keyMenu.seq;
			this.enterKeyboardMenu(rec, snap.hwnd, snap.keyMenu.ch);
		}
		this.syncChildControls(rec, snap.hwnd, snap.children, clientW, clientH);
	}

	private menuMnemonic(el: HTMLElement): string {
		return el.querySelector('u')?.textContent?.toLowerCase() ?? '';
	}

	private enabledMenuChildren(container: Element, selector: string): HTMLElement[] {
		return Array.from(container.children).filter(
			(c): c is HTMLElement => c instanceof HTMLElement && c.matches(selector) && !c.classList.contains('w32-disabled'),
		);
	}

	private setKbdHot(list: HTMLElement[], hot: HTMLElement | null): void {
		for (const el of list) el.classList.toggle('w32-kbd-hot', el === hot);
	}

	// Menu loop driven from the keyboard, as user32's MenuLoop does after SC_KEYMENU:
	// Alt or F10 alone highlights the first menu, Alt+mnemonic opens that menu; arrows
	// move, Enter or a mnemonic chooses, Esc backs out one level, Alt leaves.
	private enterKeyboardMenu(rec: WindowDomRecord, hwnd: number, ch: number): void {
		const bar = rec.menuBar;
		if (!bar) return;
		const tops = this.enabledMenuChildren(bar, '.w32-menu-top');
		if (tops.length === 0) return;
		this.exitKeyboardMenu();
		let top = tops[0];
		let open = false;
		if (ch !== 0) {
			const key = String.fromCharCode(ch).toLowerCase();
			const hit = tops.find((t) => this.menuMnemonic(t) === key);
			// no menu with that mnemonic: user32 beeps and stays out of the menu loop
			if (!hit) return;
			top = hit;
			open = true;
		}
		this.kbdMenu = { rec, hwnd, top, rows: [] };
		this.setKbdHot(tops, top);
		if (open) this.kbdOpenTop(top);
		const handler = (ev: KeyboardEvent) => this.onKeyboardMenuKey(ev);
		this.kbdMenuKeyHandler = handler;
		this.doc.addEventListener('keydown', handler, true);
		this.doc.addEventListener('mousedown', this.exitKeyboardMenuOnMouse, true);
	}

	// the loop's own synthetic mousedown (opening a menu) must not end it
	private readonly exitKeyboardMenuOnMouse = (ev: MouseEvent): void => {
		if (ev.isTrusted) this.exitKeyboardMenu();
	};

	private exitKeyboardMenu(): void {
		if (!this.kbdMenu) return;
		const bar = this.kbdMenu.rec.menuBar;
		bar?.querySelectorAll('.w32-kbd-hot').forEach((el) => el.classList.remove('w32-kbd-hot'));
		this.kbdMenu = null;
		if (this.kbdMenuKeyHandler) this.doc.removeEventListener('keydown', this.kbdMenuKeyHandler, true);
		this.doc.removeEventListener('mousedown', this.exitKeyboardMenuOnMouse, true);
		this.kbdMenuKeyHandler = null;
	}

	private kbdOpenTop(top: HTMLElement): void {
		const km = this.kbdMenu;
		if (!km) return;
		if (!top.classList.contains('w32-open')) {
			// reuse the mouse path so WM_INITMENUPOPUP and positioning stay identical
			top.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		}
		const popup = top.querySelector<HTMLElement>(':scope > .w32-menu-popup');
		const rows = popup ? this.enabledMenuChildren(popup, '.w32-menu-item') : [];
		km.rows = rows.length > 0 ? [rows[0]] : [];
		if (popup) this.setKbdHot(this.enabledMenuChildren(popup, '.w32-menu-item'), rows[0] ?? null);
	}

	private onKeyboardMenuKey(ev: KeyboardEvent): void {
		const km = this.kbdMenu;
		if (!km) return;
		ev.preventDefault();
		ev.stopPropagation();
		const bar = km.rec.menuBar;
		if (!bar || !bar.isConnected) {
			this.exitKeyboardMenu();
			return;
		}
		const tops = this.enabledMenuChildren(bar, '.w32-menu-top');
		if (!km.top.isConnected) {
			// WM_INITMENUPOPUP changed the menu and the bar was rebuilt: find the same menu again
			const reopened = tops.find((t) => t.classList.contains('w32-open'));
			km.top = reopened ?? tops[0];
			this.setKbdHot(tops, km.top);
			km.rows = [];
			if (reopened) this.kbdOpenTop(reopened);
		}
		const clearRows = () => {
			bar.querySelectorAll('.w32-menu-item.w32-kbd-hot').forEach((el) => el.classList.remove('w32-kbd-hot'));
		};
		const moveTop = (delta: number) => {
			const i = tops.indexOf(km.top);
			const next = tops[(i + delta + tops.length) % tops.length];
			const wasOpen = km.rows.length > 0;
			clearRows();
			if (wasOpen) this.closeOpenMenu();
			km.top = next;
			this.setKbdHot(tops, next);
			km.rows = [];
			if (wasOpen) this.kbdOpenTop(next);
		};
		const level = km.rows.length;
		const hotRow = level > 0 ? km.rows[level - 1] : null;
		const container = hotRow?.parentElement ?? null;
		const siblings = container ? this.enabledMenuChildren(container, '.w32-menu-item') : [];
		const subPopupOf = (row: HTMLElement) => row.querySelector<HTMLElement>(':scope > .w32-menu-subpopup');
		const openSub = (row: HTMLElement): boolean => {
			const sub = subPopupOf(row);
			if (!sub) return false;
			row.dispatchEvent(new MouseEvent('mouseenter'));
			const subRows = this.enabledMenuChildren(sub, '.w32-menu-item');
			if (subRows.length === 0) return true;
			km.rows.push(subRows[0]);
			this.setKbdHot(subRows, subRows[0]);
			return true;
		};
		const choose = (row: HTMLElement) => {
			if (openSub(row)) return;
			this.exitKeyboardMenu();
			row.click();
		};
		switch (ev.key) {
			case 'Escape':
				if (level > 1) {
					const popped = km.rows.pop();
					popped?.classList.remove('w32-kbd-hot');
				} else if (level === 1) {
					clearRows();
					this.closeOpenMenu();
					km.rows = [];
				} else {
					this.exitKeyboardMenu();
				}
				return;
			case 'Alt':
			case 'F10':
				this.closeOpenMenu();
				this.exitKeyboardMenu();
				return;
			case 'ArrowLeft':
				if (level > 1) {
					km.rows.pop()?.classList.remove('w32-kbd-hot');
				} else {
					moveTop(-1);
				}
				return;
			case 'ArrowRight':
				if (hotRow && subPopupOf(hotRow)) {
					openSub(hotRow);
				} else {
					moveTop(1);
				}
				return;
			case 'ArrowDown':
			case 'ArrowUp': {
				if (level === 0) {
					this.kbdOpenTop(km.top);
					return;
				}
				const i = siblings.indexOf(hotRow!);
				const next = siblings[(i + (ev.key === 'ArrowDown' ? 1 : -1) + siblings.length) % siblings.length];
				km.rows[level - 1] = next;
				this.setKbdHot(siblings, next);
				return;
			}
			case 'Enter':
				if (level === 0) this.kbdOpenTop(km.top);
				else if (hotRow) choose(hotRow);
				return;
			default:
				break;
		}
		if (ev.key.length !== 1) return;
		const key = ev.key.toLowerCase();
		if (level === 0) {
			const hit = tops.find((t) => this.menuMnemonic(t) === key);
			if (hit) {
				km.top = hit;
				this.setKbdHot(tops, hit);
				this.kbdOpenTop(hit);
			}
			return;
		}
		const matches = siblings.filter((r) => this.menuMnemonic(r) === key);
		if (matches.length === 1) {
			choose(matches[0]);
		} else if (matches.length > 1) {
			// several items share the mnemonic: each press moves to the next one
			const i = matches.indexOf(hotRow!);
			const next = matches[(i + 1) % matches.length];
			km.rows[level - 1] = next;
			this.setKbdHot(siblings, next);
		}
	}

	private buildMenuPopup(
		hwnd: number,
		subItems: Win32MenuItemExtended[],
		isNested: boolean,
	): HTMLDivElement {
		const popup = this.doc.createElement('div');
		popup.className = isNested ? 'w32-menu-subpopup' : 'w32-menu-popup';
		popup.addEventListener('mousedown', (ev) => {
			ev.stopPropagation();
		});

		for (const sub of subItems) {
			const isSep =
				(sub.flags & MF_SEPARATOR) !== 0 ||
				(!sub.subItems && !sub.children && sub.id === 0 && sub.text.trim().length === 0);
			if (isSep) {
				const sep = this.doc.createElement('div');
				sep.className = 'w32-menu-sep';
				popup.appendChild(sep);
				continue;
			}
			const subDisabled = (sub.flags & (MF_GRAYED | MF_DISABLED)) !== 0;
			const subChecked = (sub.flags & MF_CHECKED) !== 0;
			const nestedItems = sub.subItems ?? sub.children;
			const hasNested = Array.isArray(nestedItems) && nestedItems.length > 0;

			const row = this.doc.createElement('div');
			row.className = 'w32-menu-item';
			if (subDisabled) row.classList.add('w32-disabled');

			const left = this.doc.createElement('span');
			left.className = 'w32-menu-item-left';

			const check = this.doc.createElement('span');
			check.className = 'w32-menu-check';
			check.textContent = subChecked ? '\u2713' : '';
			left.appendChild(check);

			const tabIdx = sub.text.indexOf('\t');
			const labelText = tabIdx >= 0 ? sub.text.slice(0, tabIdx) : sub.text;
			const accelText = tabIdx >= 0 ? sub.text.slice(tabIdx + 1) : '';

			const label = this.doc.createElement('span');
			renderMnemonicText(this.doc, label, labelText);
			left.appendChild(label);
			row.appendChild(left);

			if (accelText.length > 0) {
				const accel = this.doc.createElement('span');
				accel.className = 'w32-menu-accel';
				accel.textContent = accelText;
				row.appendChild(accel);
			}

			if (hasNested && nestedItems) {
				const arrow = this.doc.createElement('span');
				arrow.className = 'w32-menu-arrow';
				arrow.textContent = '\u25b6';
				row.appendChild(arrow);
				const subPopup = this.buildMenuPopup(hwnd, nestedItems, true);
				row.appendChild(subPopup);
				row.addEventListener('mouseenter', () => {
					subPopup.style.left = '100%';
					subPopup.style.right = 'auto';
					subPopup.style.top = '-2px';
					const subRect = subPopup.getBoundingClientRect();
					const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
					const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
					const deskRect = this.desktopEl.getBoundingClientRect();
					const boundRight = this.embedded && deskRect.width > 0 ? Math.min(vw, deskRect.right) : vw;
					const boundBottom = this.embedded && deskRect.height > 0 ? Math.min(vh, deskRect.bottom) : vh;
					if (subRect.right > boundRight - 4) {
						subPopup.style.left = 'auto';
						subPopup.style.right = '100%';
					}
					if (subRect.bottom > boundBottom - 4) {
						const overflowY = Math.round(subRect.bottom - (boundBottom - 4));
						subPopup.style.top = `${-2 - overflowY}px`;
					}
				});
			} else if (!subDisabled) {
				row.addEventListener('click', (ev) => {
					ev.stopPropagation();
					this.closeOpenMenu();
					this.emitHostMessage({ type: 'command', hwnd, id: sub.id, notifyCode: 0, controlHwnd: 0 });
				});
			}
			popup.appendChild(row);
		}
		return popup;
	}

	private computeMenuSignature(menu: Win32MenuSnapshot | null): string {
		if (!menu || menu.items.length === 0) return '';
		const parts: string[] = [];
		const walk = (items: Win32MenuItemExtended[]) => {
			parts.push(String(items.length));
			for (let i = 0; i < items.length; i++) {
				const it = items[i];
				parts.push(`${it.id ?? 0}:${it.flags}:${it.text}:${it.subMenu ?? 0}`);
				const sub = it.subItems ?? it.children;
				if (sub && sub.length > 0) walk(sub);
			}
		};
		walk(menu.items as Win32MenuItemExtended[]);
		return parts.join('|');
	}

	private syncMenuBar(rec: WindowDomRecord, hwnd: number, menu: Win32MenuSnapshot | null): void {
		if (menu === rec.lastMenuRef && (menu !== null || rec.menuSignature === '')) return;
		const sig = this.computeMenuSignature(menu);
		rec.lastMenuRef = menu;
		if (sig === rec.menuSignature) return;
		rec.menuSignature = sig;

		if (!menu || menu.items.length === 0) {
			if (rec.menuBar) {
				rec.menuBar.remove();
				rec.menuBar = null;
			}
			return;
		}

		if (!rec.menuBar) {
			rec.menuBar = this.doc.createElement('div');
			rec.menuBar.className = 'w32-menubar';
			rec.root.insertBefore(rec.menuBar, rec.clientArea);
		}
		const reopenIndex =
			this.openMenuEl && rec.menuBar.contains(this.openMenuEl) && this.openMenuHwnd === hwnd
				? this.openMenuIndex
				: -1;
		const reopenViaHover = this.openMenuViaHover;
		if (reopenIndex >= 0) {
			this.openMenuEl = null;
		}
		rec.menuBar.textContent = '';

		const items = menu.items as Win32MenuItemExtended[];
		for (let topIdx = 0; topIdx < items.length; topIdx++) {
			const item = items[topIdx];
			if ((item.flags & MF_SEPARATOR) !== 0) continue;

			const disabled = (item.flags & (MF_GRAYED | MF_DISABLED)) !== 0;
			const subItems = item.subItems ?? item.children;
			const isPopup = ((item.flags & MF_POPUP) !== 0 || (subItems && subItems.length > 0)) && !!subItems;

			const topEl = this.doc.createElement('div');
			topEl.className = 'w32-menu-top';
			if (disabled) topEl.classList.add('w32-disabled');
			renderMnemonicText(this.doc, topEl, item.text);

			if (isPopup && subItems) {
				const popup = this.buildMenuPopup(hwnd, subItems, false);
				topEl.appendChild(popup);
				if (!disabled) {
					const idx = topIdx;
					const subMenuHandle = item.subMenu ?? 0;
					topEl.addEventListener('mousedown', (ev) => {
						if ((ev.target as HTMLElement | null)?.closest('.w32-menu-popup')) {
							return;
						}
						ev.stopPropagation();
						this.focusWindow(hwnd);
						const wasOpen = topEl.classList.contains('w32-open');
						if (wasOpen && !this.openMenuViaHover) {
							this.closeOpenMenu();
						} else {
							if (this.openMenuEl && this.openMenuEl !== topEl) {
								this.openMenuEl.classList.remove('w32-open');
							}
							topEl.classList.add('w32-open');
							this.openMenuEl = topEl;
							this.openMenuHwnd = hwnd;
							this.openMenuIndex = idx;
							this.openMenuViaHover = false;
							this.positionMenuPopup(topEl);
							this.emitMenuOpen(hwnd, menu.hmenu, subMenuHandle, idx);
						}
					});
					topEl.addEventListener('mouseenter', () => {
						if (this.openMenuEl && this.openMenuEl !== topEl) {
							this.openMenuEl.classList.remove('w32-open');
							topEl.classList.add('w32-open');
							this.openMenuEl = topEl;
							this.openMenuHwnd = hwnd;
							this.openMenuIndex = idx;
							this.openMenuViaHover = true;
							this.positionMenuPopup(topEl);
							this.emitMenuOpen(hwnd, menu.hmenu, subMenuHandle, idx);
						}
					});
					if (reopenIndex === idx) {
						topEl.classList.add('w32-open');
						this.openMenuEl = topEl;
						this.openMenuHwnd = hwnd;
						this.openMenuIndex = idx;
						this.openMenuViaHover = reopenViaHover;
					}
				}
			} else if (!disabled) {
				topEl.addEventListener('click', (ev) => {
					ev.stopPropagation();
					this.closeOpenMenu();
					this.emitHostMessage({ type: 'command', hwnd, id: item.id, notifyCode: 0, controlHwnd: 0 });
				});
			}

			rec.menuBar.appendChild(topEl);
		}
		if (reopenIndex >= 0 && this.openMenuEl) {
			this.positionMenuPopup(this.openMenuEl);
		}
	}

	private syncChildControls(
		rec: WindowDomRecord,
		parentHwnd: number,
		children: Win32WindowSnapshot[],
		parentW = 0,
		parentH = 0,
	): void {
		if (children.length === 0 && rec.controls.size === 0) return;

		const pass = ++rec.controlSyncPass;
		let seenCount = 0;
		const inShellTaskbar = this.desktopShell && rec.isShellTaskbar;
		const canvasEntries: Array<{
			hwnd: number;
			el: HTMLElement;
			left: number;
			top: number;
			right: number;
			bottom: number;
			occLeft: number;
			occTop: number;
			occRight: number;
			occBottom: number;
			visible: boolean;
			hasVisibleArea: boolean;
			snapFlush: boolean;
			opaqueOccluder: boolean;
		}> = [];

		const rootClipRight = parentW > 0 ? parentW : Number.POSITIVE_INFINITY;
		const rootClipBottom = parentH > 0 ? parentH : Number.POSITIVE_INFINITY;
		const layerChildren = rec.controlsLayer.children;
		let domOrderIdx = 0;

		const walk = (
			nodes: Win32WindowSnapshot[],
			ownerHwnd: number,
			offsetX: number,
			offsetY: number,
			parentVisible: boolean,
			parentSnappedFlush = false,
			clipLeft = 0,
			clipTop = 0,
			clipRight = rootClipRight,
			clipBottom = rootClipBottom,
		) => {
			let radioGroupIdx = 0;
			for (const child of nodes) {
				if ((child.style & WS_GROUP) !== 0) {
					radioGroupIdx += 1;
				}
				let el = rec.controls.get(child.hwnd);
				let cache = rec.controlCaches.get(child.hwnd);
				if (!el) {
					el = this.createControlElement(ownerHwnd, child, radioGroupIdx);
					rec.controls.set(child.hwnd, el);
					rec.controlsLayer.appendChild(el);
				}
				// Keep DOM paint order aligned with Win32 DFS z-order (only touches DOM on change).
				const expectedAtIdx = layerChildren[domOrderIdx] ?? null;
				if (expectedAtIdx !== el) {
					rec.controlsLayer.insertBefore(el, expectedAtIdx);
				}
				domOrderIdx += 1;
				if (!cache) {
					cache = {
						lastPass: 0,
						initialized: false,
						inShellTaskbar: false,
						left: 0,
						top: 0,
						width: 0,
						effectiveHeight: 0,
						effectiveVisible: false,
						controlId: 0,
						className: '',
						style: 0,
						exStyle: 0,
						enabled: false,
						text: '',
						radioGroupIdx: -1,
						checkedState: undefined,
						editTextVersion: undefined,
						selStart: undefined,
						selEnd: undefined,
						bgColor: undefined,
						textColor: undefined,
						font: undefined,
						iconUrl: undefined,
						selectedIndex: undefined,
						fbRevision: -1,
						listItems: undefined,
						tabs: undefined,
						listView: undefined,
						treeView: undefined,
						statusParts: undefined,
						trackbar: undefined,
						toolbarButtons: undefined,
						toolbarBitmapWidth: undefined,
						toolbarBitmapHeight: undefined,
						toolbarButtonWidth: undefined,
						toolbarButtonHeight: undefined,
						scrollInfo: undefined,
						progress: undefined,
						headerItems: undefined,
						snapFlush: false,
						clipPath: '',
					};
					rec.controlCaches.set(child.hwnd, cache);
				}
				if (cache.lastPass !== pass) {
					cache.lastPass = pass;
					seenCount++;
				}
				const effectiveVisible = parentVisible && child.visible;
				const rawLeft = offsetX + child.rect.left;
				const rawTop = offsetY + child.rect.top;
				const rawW = child.rect.right - child.rect.left;
				const rawH = child.rect.bottom - child.rect.top;
				// Only snap-flush a child whose own guest client size already matches
				// the parent within the 1-4 px Qt5 border inset. Never latch flush across
				// a resize mismatch so a smaller guest surface is never stretched.
				const snapFlush =
					rec.isPrimaryEmbedded &&
					!child.isStandardControl &&
					parentW >= 200 &&
					parentH >= 200 &&
					((rawLeft > 0 &&
						rawLeft <= 2 &&
						rawTop > 0 &&
						rawTop <= 2 &&
						rawLeft + rawW >= parentW - 2 &&
						rawTop + rawH >= parentH - 2) ||
						(parentSnappedFlush &&
							child.rect.left === 0 &&
							child.rect.top === 0 &&
							rawW >= parentW - 4 &&
							rawH >= parentH - 4));
				// Only touch the class list when the flush state changes, so unchanged frames
				// keep the zero DOM write guarantee the uiGraphPerf budget checks.
				if (cache.snapFlush !== snapFlush) {
					cache.snapFlush = snapFlush;
					el.classList.toggle('w32-snap-flush', snapFlush);
				}
				const effChild = snapFlush
					? { ...child, rect: { left: 0, top: 0, right: parentW, bottom: parentH } }
					: child;
				const effOffX = snapFlush ? 0 : offsetX;
				const effOffY = snapFlush ? 0 : offsetY;
				this.updateControlElement(el, effChild, effOffX, effOffY, effectiveVisible, radioGroupIdx, inShellTaskbar, cache);

				const effLeft = snapFlush ? 0 : rawLeft;
				const effTop = snapFlush ? 0 : rawTop;
				const effRight = snapFlush ? parentW : rawLeft + Math.max(0, rawW);
				const effBottom = snapFlush ? parentH : rawTop + Math.max(0, rawH);
				const insetTop = rawW > 0 && rawH > 0 ? Math.max(0, Math.round(clipTop - effTop)) : 0;
				const insetRight = rawW > 0 && rawH > 0 ? Math.max(0, Math.round(effRight - clipRight)) : 0;
				const insetBottom = rawW > 0 && rawH > 0 ? Math.max(0, Math.round(effBottom - clipBottom)) : 0;
				const insetLeft = rawW > 0 && rawH > 0 ? Math.max(0, Math.round(clipLeft - effLeft)) : 0;
				const clipPath =
					insetTop > 0 || insetRight > 0 || insetBottom > 0 || insetLeft > 0
						? `inset(${insetTop}px ${insetRight}px ${insetBottom}px ${insetLeft}px)`
						: '';
				if (cache.clipPath !== clipPath) {
					cache.clipPath = clipPath;
					if (clipPath) {
						el.style.setProperty('clip-path', clipPath);
					} else {
						el.style.removeProperty('clip-path');
					}
				}

				const visLeft = Math.max(rawLeft, clipLeft);
				const visTop = Math.max(rawTop, clipTop);
				const visRight = Math.min(rawLeft + rawW, clipRight);
				const visBottom = Math.min(rawTop + rawH, clipBottom);
				const hasVisibleArea = visRight > visLeft && visBottom > visTop;

				if (this.isCanvasBackedControl(child)) {
					const left = snapFlush ? 0 : rawLeft;
					const top = snapFlush ? 0 : rawTop;
					const right = snapFlush ? parentW : rawLeft + rawW;
					const bottom = snapFlush ? parentH : rawTop + rawH;
					// Every .w32-child-canvas uses getContext('2d', { alpha: false }), so only
					// WS_EX_TRANSPARENT (0x20) prevents a visible child from occluding lower layers.
					// Use the child's actual guest rect clipped to its ancestor bounds for occlusion
					// testing so neither a snapFlush child nor a negative-offset dock child falsely
					// occludes window-edge siblings outside its visible parent-clipped area.
					const isTransparent = (child.exStyle & 0x0000_0020) !== 0;
					canvasEntries.push({
						hwnd: child.hwnd,
						el,
						left,
						top,
						right,
						bottom,
						occLeft: visLeft,
						occTop: visTop,
						occRight: visRight,
						occBottom: visBottom,
						visible: effectiveVisible,
						hasVisibleArea,
						snapFlush,
						opaqueOccluder: effectiveVisible && hasVisibleArea && !isTransparent && rawW > 0 && rawH > 0,
					});
				}

				if (child.children.length > 0) {
					walk(
						child.children,
						child.hwnd,
						snapFlush ? 0 : offsetX + child.rect.left,
						snapFlush ? 0 : offsetY + child.rect.top,
						effectiveVisible,
						snapFlush,
						Math.max(clipLeft, effLeft),
						Math.max(clipTop, effTop),
						Math.min(clipRight, effRight),
						Math.min(clipBottom, effBottom),
					);
				}
			}
		};

		walk(children, parentHwnd, 0, 0, true);

		if (canvasEntries.length > 0) {
			const occluders: Array<{ occLeft: number; occTop: number; occRight: number; occBottom: number }> = [];
			for (let i = canvasEntries.length - 1; i >= 0; i--) {
				const entry = canvasEntries[i];
				let occluded = false;
				if (entry.visible) {
					for (let j = 0; j < occluders.length; j++) {
						const occ = occluders[j];
						if (
							occ.occLeft <= entry.left &&
							occ.occTop <= entry.top &&
							occ.occRight >= entry.right &&
							occ.occBottom >= entry.bottom
						) {
							occluded = true;
							break;
						}
					}
					if (entry.opaqueOccluder && !occluded) {
						occluders.push(entry);
					}
				}
				if (entry.visible && entry.hasVisibleArea && !occluded) {
					const surface = this.ensureChildCanvas(entry.el, entry.hwnd);
					// Never stretch child canvases to parentW x parentH: keep every child
					// canvas strictly 1:1 with its own guest framebuffer dimensions.
					if (surface.targetWidth !== undefined || surface.targetHeight !== undefined) {
						this.fitCanvas(surface, entry.hwnd, undefined, undefined);
					}
				} else {
					this.releaseChildCanvas(entry.hwnd);
				}
			}
		}

		if (seenCount !== rec.controls.size) {
			for (const [hwnd, el] of rec.controls.entries()) {
				const cache = rec.controlCaches.get(hwnd);
				if (!cache || cache.lastPass !== pass) {
					el.remove();
					rec.controls.delete(hwnd);
					rec.controlCaches.delete(hwnd);
					rec.flushedFullChildHwnds?.delete(hwnd);
					this.releaseChildCanvas(hwnd);
					this.fbCache.delete(hwnd);
				}
			}
		}
	}

	private isCanvasBackedControl(snap: Win32WindowSnapshot): boolean {
		if (isGuestDrawnControl(snap)) return true;
		const cls = snap.className.toLowerCase();
		if (this.preferGdiListView && cls === 'syslistview32') return true;
		if (cls === 'button' && (snap.style & BS_TYPEMASK) === BS_OWNERDRAW) return true;
		return !snap.isStandardControl && cls !== '#32770';
	}

	private ensureChildCanvas(wrap: HTMLElement, hwnd: number): ChildCanvasRecord {
		const existing = this.childCanvases.get(hwnd);
		if (existing) {
			if (existing.canvas.parentElement !== wrap) {
				wrap.appendChild(existing.canvas);
			}
			return existing;
		}
		const childCanvas = this.doc.createElement('canvas');
		childCanvas.className = 'w32-child-canvas';
		wrap.appendChild(childCanvas);
		const childRec: ChildCanvasRecord = {
			canvas: childCanvas,
			ctx: null,
			imageData: null,
			lastBlittedRevision: -1,
		};
		this.childCanvases.set(hwnd, childRec);
		this.bindChildCanvasMouseEvents(childCanvas, hwnd);
		let cached = this.fbCache.get(hwnd);
		if (!cached && this.attachedKernel) {
			if (this.isPresentedWindow(hwnd)) {
				const presentedFb = this.getPresentedWindowFramebuffer(hwnd);
				if (presentedFb) {
					const revision = this.fbRevision++;
					cached = {
						width: presentedFb.width,
						height: presentedFb.height,
						rgba: presentedFb.rgba,
						revision,
						fromPresent: true,
					};
					this.fbCache.set(hwnd, cached);
				}
			} else {
				const liveFb = this.attachedKernel.getWindowFramebuffer(hwnd);
				if (liveFb && liveFb.width > 0 && liveFb.height > 0 && liveFb.rgba.length >= liveFb.width * liveFb.height * 4) {
					const revision = this.fbRevision++;
					cached = {
						width: liveFb.width,
						height: liveFb.height,
						rgba: liveFb.rgba,
						revision,
						fromPresent: false,
					};
					this.fbCache.set(hwnd, cached);
				}
			}
		}
		if (cached) {
			this.blitToChildCanvas(childRec, cached.width, cached.height, cached.rgba, cached.revision);
		}
		return childRec;
	}

	private releaseChildCanvas(hwnd: number): void {
		const existing = this.childCanvases.get(hwnd);
		if (!existing) return;
		this.unobserveRectElement(existing.canvas);
		existing.canvas.width = 0;
		existing.canvas.height = 0;
		existing.canvas.remove();
		existing.ctx = null;
		existing.imageData = null;
		this.childCanvases.delete(hwnd);
		this.pendingBlits.delete(hwnd);
	}

	private createControlElement(parentHwnd: number, snap: Win32WindowSnapshot, radioGroupIdx = 0): HTMLElement {
		const cls = snap.className.toLowerCase();

		if (isGuestDrawnControl(snap) || (this.preferGdiListView && cls === 'syslistview32')) {
			const wrap = this.doc.createElement('div');
			wrap.className = 'w32-ctrl w32-custom-child w32-guest-control';
			return wrap;
		}

		if (cls === 'button') {
			const btnType = snap.style & BS_TYPEMASK;
			if (btnType === BS_OWNERDRAW) {
				const wrap = this.doc.createElement('div');
				wrap.className = 'w32-ctrl w32-custom-child w32-ownerdraw-btn';
				wrap.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const ctrlId = Number(wrap.dataset.controlId) || snap.controlId;
					this.emitHostMessage({
						type: 'command',
						hwnd: parentHwnd,
						id: ctrlId,
						notifyCode: BN_CLICKED,
						controlHwnd: snap.hwnd,
					});
				});
				return wrap;
			}
			if (btnType === BS_GROUPBOX) {
				const fs = this.doc.createElement('fieldset');
				fs.className = 'w32-ctrl w32-groupbox';
				const legend = this.doc.createElement('legend');
				fs.appendChild(legend);
				return fs;
			}
			if (
				btnType === BS_CHECKBOX ||
				btnType === BS_AUTOCHECKBOX ||
				btnType === BS_3STATE ||
				btnType === BS_AUTO3STATE ||
				btnType === BS_RADIOBUTTON ||
				btnType === BS_AUTORADIOBUTTON
			) {
				const isRadio = btnType === BS_RADIOBUTTON || btnType === BS_AUTORADIOBUTTON;
				const label = this.doc.createElement('label');
				label.className = 'w32-ctrl w32-check-label';
				label.dataset.parentHwnd = String(parentHwnd);
				const input = this.doc.createElement('input');
				input.type = isRadio ? 'radio' : 'checkbox';
				if (isRadio) {
					input.name = `w32-radio-${parentHwnd}-${radioGroupIdx}`;
				}
				input.addEventListener('change', () => {
					if (this.attachedKernel || this.remoteKernel) {
						this.patchGuestWindow(snap.hwnd, { checkedState: input.checked ? 1 : 0 });
						if (isRadio && input.checked && input.name) {
							const parentEl = label.parentElement;
							if (parentEl) {
								const siblings = parentEl.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${input.name}"]`);
								for (const sib of siblings) {
									if (sib === input) continue;
									const sibLabel = sib.closest<HTMLElement>('.w32-check-label');
									const sibHwnd = Number(sibLabel?.dataset.hwnd || '0');
									if (sibHwnd) {
										this.patchGuestWindow(sibHwnd, { checkedState: 0 });
									}
								}
							}
						}
					}
					const ctrlId = Number(label.dataset.controlId) || snap.controlId;
					this.emitHostMessage({
						type: 'command',
						hwnd: parentHwnd,
						id: ctrlId,
						notifyCode: BN_CLICKED,
						controlHwnd: snap.hwnd,
					});
				});
				const span = this.doc.createElement('span');
				label.appendChild(input);
				label.appendChild(span);
				return label;
			}
			const btn = this.doc.createElement('button');
			btn.type = 'button';
			btn.className = btnType === BS_DEFPUSHBUTTON ? 'w32-ctrl w32-btn w32-btn-default' : 'w32-ctrl w32-btn';
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				const ctrlId = Number(btn.dataset.controlId) || snap.controlId;
				this.emitHostMessage({
					type: 'command',
					hwnd: parentHwnd,
					id: ctrlId,
					notifyCode: BN_CLICKED,
					controlHwnd: snap.hwnd,
				});
			});
			return btn;
		}

		if (this.isEditControlClass(cls)) {
			const isMultiline = (snap.style & ES_MULTILINE) !== 0;
			const el = isMultiline ? this.doc.createElement('textarea') : this.doc.createElement('input');
			if (!isMultiline) {
				(el as HTMLInputElement).type = (snap.style & ES_PASSWORD) !== 0 ? 'password' : 'text';
			}
			el.className = isMultiline ? 'w32-ctrl w32-edit w32-textarea' : 'w32-ctrl w32-edit';
			el.readOnly = (snap.style & ES_READONLY) !== 0;
			if ((snap.style & ES_RIGHT) !== 0) el.style.textAlign = 'right';
			else if ((snap.style & ES_CENTER) !== 0) el.style.textAlign = 'center';
			if (snap.bgColor) el.style.backgroundColor = snap.bgColor;
			if (snap.textColor) el.style.color = snap.textColor;
			this.applyControlFont(el, snap.font);
			if (isMultiline) {
				const wordWrap = (snap.style & (WS_HSCROLL | ES_AUTOHSCROLL)) === 0;
				el.style.whiteSpace = wordWrap ? 'pre-wrap' : 'pre';
				el.style.overflowX = wordWrap ? 'hidden' : 'auto';
				(el as HTMLTextAreaElement).wrap = wordWrap ? 'soft' : 'off';
			}
			const syncSelection = () => {
				const selStart = el.selectionStart ?? 0;
				this.patchGuestWindow(snap.hwnd, { selStart, selEnd: el.selectionEnd ?? selStart });
			};
			el.addEventListener('input', () => {
				const selStart = el.selectionStart ?? el.value.length;
				this.patchGuestWindow(snap.hwnd, {
					text: el.value,
					editModified: true,
					selStart,
					selEnd: el.selectionEnd ?? selStart,
				});
				this.emitHostMessage({
					type: 'command',
					hwnd: parentHwnd,
					id: snap.controlId,
					notifyCode: EN_CHANGE,
					controlHwnd: snap.hwnd,
				});
			});
			el.addEventListener('keyup', syncSelection);
			el.addEventListener('mouseup', syncSelection);
			el.addEventListener('select', syncSelection);
			return el;
		}

		if (cls === 'listbox') {
			const sel = this.doc.createElement('select');
			sel.multiple = true;
			sel.className = 'w32-ctrl w32-listbox';
			sel.addEventListener('change', () => {
				this.patchGuestWindow(snap.hwnd, { selectedIndex: sel.selectedIndex });
				this.emitHostMessage({
					type: 'command',
					hwnd: parentHwnd,
					id: snap.controlId,
					notifyCode: LBN_SELCHANGE,
					controlHwnd: snap.hwnd,
				});
			});
			sel.addEventListener('dblclick', () => {
				this.emitHostMessage({
					type: 'command',
					hwnd: parentHwnd,
					id: snap.controlId,
					notifyCode: LBN_DBLCLK,
					controlHwnd: snap.hwnd,
				});
			});
			return sel;
		}

		if (cls === 'combobox') {
			const sel = this.doc.createElement('select');
			sel.className = 'w32-ctrl w32-combobox';
			sel.addEventListener('change', () => {
				this.patchGuestWindow(snap.hwnd, {
					selectedIndex: sel.selectedIndex,
					text: sel.options[sel.selectedIndex]?.textContent ?? '',
				});
				this.emitHostMessage({
					type: 'command',
					hwnd: parentHwnd,
					id: Number(sel.dataset.controlId) || snap.controlId,
					notifyCode: CBN_SELCHANGE,
					controlHwnd: snap.hwnd,
				});
			});
			return sel;
		}

		if (cls === 'systabcontrol32') {
			const wrap = this.doc.createElement('div');
			wrap.className = 'w32-ctrl w32-tabcontrol';
			const strip = this.doc.createElement('div');
			strip.className = 'w32-tab-strip';
			const body = this.doc.createElement('div');
			body.className = 'w32-tab-body';
			wrap.appendChild(strip);
			wrap.appendChild(body);
			return wrap;
		}

		if (cls === 'syslistview32') {
			const lv = this.doc.createElement('div');
			lv.className = 'w32-ctrl w32-listview';
			const hdr = this.doc.createElement('div');
			hdr.className = 'w32-lv-header';
			const body = this.doc.createElement('div');
			body.className = 'w32-lv-body';
			lv.appendChild(hdr);
			lv.appendChild(body);
			return lv;
		}

		if (cls === 'systreeview32') {
			const tv = this.doc.createElement('div');
			tv.className = 'w32-ctrl w32-treeview';
			return tv;
		}

		if (cls === 'msctls_progress32') {
			const pb = this.doc.createElement('div');
			pb.className = 'w32-ctrl w32-progress';
			const fill = this.doc.createElement('div');
			fill.className = 'w32-progress-fill';
			pb.appendChild(fill);
			return pb;
		}

		if (cls === 'msctls_updown32') {
			const ud = this.doc.createElement('div');
			ud.className = 'w32-ctrl w32-updown';
			const upBtn = this.doc.createElement('button');
			upBtn.type = 'button';
			upBtn.className = 'w32-updown-btn w32-updown-up';
			upBtn.textContent = '\u25B2';
			upBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.callGuestWin32('handleUpDownStep', snap.hwnd, 1);
			});
			const downBtn = this.doc.createElement('button');
			downBtn.type = 'button';
			downBtn.className = 'w32-updown-btn w32-updown-down';
			downBtn.textContent = '\u25BC';
			downBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.callGuestWin32('handleUpDownStep', snap.hwnd, -1);
			});
			ud.appendChild(upBtn);
			ud.appendChild(downBtn);
			return ud;
		}

		if (cls === 'sysheader32') {
			const hdr = this.doc.createElement('div');
			hdr.className = 'w32-ctrl w32-header';
			return hdr;
		}

		if (cls === 'davesframeclass') {
			const fs = this.doc.createElement('fieldset');
			fs.className = 'w32-ctrl w32-groupbox';
			const legend = this.doc.createElement('legend');
			fs.appendChild(legend);
			return fs;
		}

		if (cls === 'msctls_statusbar32') {
			const bar = this.doc.createElement('div');
			bar.className = 'w32-ctrl w32-statusbar';
			const pane = this.doc.createElement('div');
			pane.className = 'w32-statusbar-pane';
			const grip = this.doc.createElement('div');
			grip.className = 'w32-statusbar-grip';
			bar.appendChild(pane);
			bar.appendChild(grip);
			return bar;
		}

		if (cls === 'scrollbar') {
			const isVert =
				(snap.style & 0x0001 /* SBS_VERT */) !== 0 ||
				snap.rect.bottom - snap.rect.top > snap.rect.right - snap.rect.left;
			const sb = this.doc.createElement('div');
			sb.className = `w32-ctrl w32-scrollbar ${isVert ? 'w32-sb-vert' : 'w32-sb-horz'}`;
			sb.dataset.sbVert = isVert ? '1' : '0';
			const decBtn = this.doc.createElement('button');
			decBtn.type = 'button';
			decBtn.className = 'w32-sb-btn w32-sb-dec';
			const track = this.doc.createElement('div');
			track.className = 'w32-sb-track';
			const thumb = this.doc.createElement('div');
			thumb.className = 'w32-sb-thumb';
			track.appendChild(thumb);
			const incBtn = this.doc.createElement('button');
			incBtn.type = 'button';
			incBtn.className = 'w32-sb-btn w32-sb-inc';
			sb.appendChild(decBtn);
			sb.appendChild(track);
			sb.appendChild(incBtn);

			this.bindScrollBarBehavior(sb, decBtn, track, thumb, incBtn, snap.hwnd, (snap.style & 0x0001_0000 /* WS_TABSTOP */) !== 0);
			return sb;
		}

		if (cls === 'msctls_trackbar32') {
			const isVert = (snap.style & 0x0002) !== 0; // TBS_VERT
			const tb = this.doc.createElement('div');
			tb.className = isVert ? 'w32-ctrl w32-trackbar w32-trackbar-vert' : 'w32-ctrl w32-trackbar';
			tb.dataset.tbVert = isVert ? '1' : '0';
			const groove = this.doc.createElement('div');
			groove.className = 'w32-trackbar-groove';
			const thumb = this.doc.createElement('div');
			thumb.className = 'w32-trackbar-thumb';
			groove.appendChild(thumb);
			tb.appendChild(groove);

			const updatePosFromPointer = (clientX: number, clientY: number, endTrack = false): number => {
				const rect = groove.getBoundingClientRect();
				const vert = tb.dataset.tbVert === '1';
				const ratio = vert
					? (rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0)
					: (rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0);
				const min = Number(tb.dataset.tbMin ?? '0');
				const max = Number(tb.dataset.tbMax ?? '100');
				const nextPos = Math.round(min + ratio * Math.max(0, max - min));
				tb.dataset.tbPos = String(nextPos);
				if (vert) {
					thumb.style.top = `${ratio * 100}%`;
					thumb.style.left = '50%';
				} else {
					thumb.style.left = `${ratio * 100}%`;
					thumb.style.top = '50%';
				}
				this.callGuestWin32('handleTrackbarScroll', snap.hwnd, nextPos, endTrack);
				return nextPos;
			};
			tb.addEventListener('pointerdown', (ev: PointerEvent) => {
				if (ev.button !== 0) return;
				ev.preventDefault();
				ev.stopPropagation();
				let lastPos = updatePosFromPointer(ev.clientX, ev.clientY, false);
				const onMove = (mEv: PointerEvent) => {
					lastPos = updatePosFromPointer(mEv.clientX, mEv.clientY, false);
				};
				const onUp = () => {
					this.doc.removeEventListener('pointermove', onMove);
					this.doc.removeEventListener('pointerup', onUp);
					this.callGuestWin32('handleTrackbarScroll', snap.hwnd, lastPos, true);
				};
				this.doc.addEventListener('pointermove', onMove);
				this.doc.addEventListener('pointerup', onUp);
			});
			return tb;
		}

		if (cls === 'toolbarwindow32') {
			const tb = this.doc.createElement('div');
			tb.className = 'w32-ctrl w32-toolbar';
			tb.dataset.parentHwnd = String(parentHwnd);
			return tb;
		}

		if (!snap.isStandardControl && cls !== '#32770') {
			const wrap = this.doc.createElement('div');
			wrap.className = 'w32-ctrl w32-custom-child';
			return wrap;
		}

		if (cls === 'syslink' || cls === 'link window') {
			const div = this.doc.createElement('div');
			div.className = 'w32-ctrl w32-static w32-syslink';
			return div;
		}

		// STATIC or generic child window fallback
		const div = this.doc.createElement('div');
		div.className = 'w32-ctrl w32-static';
		const staticType = snap.style & SS_TYPEMASK;
		if (staticType === SS_ETCHEDHORZ) {
			div.classList.add('w32-etched-horz');
			return div;
		}
		if (staticType === SS_ETCHEDVERT) {
			div.classList.add('w32-etched-vert');
			return div;
		}
		if (staticType === SS_ETCHEDFRAME) {
			div.classList.add('w32-etched-frame');
			return div;
		}
		if (cls === 'static' && staticType === SS_BITMAP) {
			div.classList.add('w32-static-bitmap-host');
			const img = this.doc.createElement('img');
			img.className = 'w32-static-bitmap';
			img.alt = '';
			img.draggable = false;
			div.appendChild(img);
			return div;
		}
		if (cls === 'static' && staticType === SS_ICON) {
			div.classList.add('w32-static-icon-host');
			const img = this.doc.createElement('img');
			img.className = 'w32-static-icon';
			img.alt = '';
			img.draggable = false;
			div.appendChild(img);
			return div;
		}
		if (staticType === SS_LEFTNOWORDWRAP || staticType === SS_SIMPLE) {
			div.classList.add('w32-static-nowrap');
		}
		if ((snap.style & SS_CENTERIMAGE) !== 0) {
			div.classList.add('w32-static-centerimage');
			if (staticType === SS_CENTER) div.style.justifyContent = 'center';
			else if (staticType === SS_RIGHT) div.style.justifyContent = 'flex-end';
		}
		if (staticType === SS_CENTER) div.style.textAlign = 'center';
		else if (staticType === SS_RIGHT) div.style.textAlign = 'right';
		if ((snap.style & SS_SUNKEN) !== 0) div.classList.add('w32-sunken');
		if ((snap.style & WS_BORDER) !== 0) div.classList.add('w32-bordered');
		if ((snap.style & WS_CHILD) === 0 && !snap.isStandardControl) {
			div.style.pointerEvents = 'none';
		}
		return div;
	}

	// Scrollbar input as user32's scrollbar control does it: an arrow sends SB_LINEUP or
	// SB_LINEDOWN at once, repeats after 200 ms every 50 ms while the pointer stays on the
	// arrow, and ends with SB_ENDSCROLL; a track click pages the same way until the thumb
	// reaches the pointer; dragging the thumb moves it locally at pointer rate, sends
	// SB_THUMBTRACK on each position change and SB_THUMBPOSITION then SB_ENDSCROLL on
	// release. The control never moves its own position: the owner calls SetScrollPos.
	private bindScrollBarBehavior(
		sb: HTMLElement,
		decBtn: HTMLElement,
		track: HTMLElement,
		thumb: HTMLElement,
		incBtn: HTMLElement,
		hwnd: number,
		tabStop: boolean,
	): void {
		const FIRST_DELAY_MS = 200;
		const REPEAT_MS = 50;
		const press = this.doc.createElement('div');
		press.className = 'w32-sb-track-press';
		track.insertBefore(press, thumb);
		const readState = () => ({
			isVert: sb.dataset.sbVert === '1',
			min: Number(sb.dataset.sbMin ?? '0'),
			max: Number(sb.dataset.sbMax ?? '100'),
			page: Number(sb.dataset.sbPage ?? '10'),
			pos: Number(sb.dataset.sbPos ?? '0'),
			enabled: !sb.classList.contains('w32-sb-disabled'),
		});
		const send = (code: number, pos = 0) => {
			this.callGuestWin32('handleScrollBarAction', hwnd, readState().isVert, code, pos, true);
		};

		// press-and-hold with Windows' repeat timing; `step` returns false to stop repeating
		const holdRepeat = (target: HTMLElement, ev: PointerEvent, step: () => boolean, onEnd: () => void) => {
			let inside = true;
			let timer: number | null = null;
			const schedule = (ms: number) => {
				timer = window.setTimeout(() => {
					timer = null;
					if (inside && !step()) return;
					schedule(REPEAT_MS);
				}, ms);
			};
			try {
				target.setPointerCapture(ev.pointerId);
			} catch {
				// pointer capture is unavailable for synthetic events
			}
			const onMove = (mEv: PointerEvent) => {
				const r = target.getBoundingClientRect();
				inside = mEv.clientX >= r.left && mEv.clientX < r.right && mEv.clientY >= r.top && mEv.clientY < r.bottom;
				target.classList.toggle('w32-sb-pressed', inside);
			};
			const onUp = () => {
				if (timer !== null) window.clearTimeout(timer);
				target.removeEventListener('pointermove', onMove);
				target.removeEventListener('pointerup', onUp);
				target.removeEventListener('pointercancel', onUp);
				target.classList.remove('w32-sb-pressed');
				onEnd();
				send(8 /* SB_ENDSCROLL */);
			};
			target.addEventListener('pointermove', onMove);
			target.addEventListener('pointerup', onUp);
			target.addEventListener('pointercancel', onUp);
			target.classList.add('w32-sb-pressed');
			if (step()) schedule(FIRST_DELAY_MS);
		};

		for (const [btn, code] of [
			[decBtn, 0 /* SB_LINEUP */],
			[incBtn, 1 /* SB_LINEDOWN */],
		] as const) {
			btn.addEventListener('pointerdown', (ev: PointerEvent) => {
				if (ev.button !== 0 || !readState().enabled) return;
				ev.preventDefault();
				ev.stopPropagation();
				holdRepeat(
					btn,
					ev,
					() => {
						send(code);
						return true;
					},
					() => {},
				);
			});
		}

		track.addEventListener('pointerdown', (ev: PointerEvent) => {
			if (ev.button !== 0 || ev.target === thumb || !readState().enabled) return;
			ev.preventDefault();
			ev.stopPropagation();
			let px = ev.clientX;
			let py = ev.clientY;
			const startSide = (() => {
				const th = thumb.getBoundingClientRect();
				return readState().isVert ? (py < th.top ? -1 : 1) : px < th.left ? -1 : 1;
			})();
			const trackMove = (mEv: PointerEvent) => {
				px = mEv.clientX;
				py = mEv.clientY;
			};
			track.addEventListener('pointermove', trackMove);
			const paintPress = (): boolean => {
				const st = readState();
				const tr = track.getBoundingClientRect();
				const th = thumb.getBoundingClientRect();
				const coord = st.isVert ? py : px;
				const thStart = st.isVert ? th.top : th.left;
				const thEnd = st.isVert ? th.bottom : th.right;
				// stop once the thumb has reached the pointer, as user32 does
				const reached = startSide < 0 ? coord >= thStart : coord < thEnd;
				const from = startSide < 0 ? (st.isVert ? tr.top : tr.left) : thEnd;
				const to = startSide < 0 ? thStart : st.isVert ? tr.bottom : tr.right;
				const origin = st.isVert ? tr.top : tr.left;
				const len = Math.max(0, to - from);
				if (st.isVert) {
					press.style.left = '0';
					press.style.right = '0';
					press.style.top = `${from - origin}px`;
					press.style.height = `${len}px`;
				} else {
					press.style.top = '0';
					press.style.bottom = '0';
					press.style.left = `${from - origin}px`;
					press.style.width = `${len}px`;
				}
				return !reached;
			};
			holdRepeat(
				track,
				ev,
				() => {
					if (!paintPress()) {
						press.classList.remove('w32-sb-pressed');
						return false;
					}
					press.classList.add('w32-sb-pressed');
					send(startSide < 0 ? 2 /* SB_PAGEUP */ : 3 /* SB_PAGEDOWN */);
					return true;
				},
				() => {
					track.removeEventListener('pointermove', trackMove);
					press.classList.remove('w32-sb-pressed');
				},
			);
		});

		thumb.addEventListener('pointerdown', (ev: PointerEvent) => {
			if (ev.button !== 0 || !readState().enabled) return;
			ev.preventDefault();
			ev.stopPropagation();
			try {
				thumb.setPointerCapture(ev.pointerId);
			} catch {
				// pointer capture is unavailable for synthetic events
			}
			const st = readState();
			const tr = track.getBoundingClientRect();
			const th = thumb.getBoundingClientRect();
			const startCoord = st.isVert ? ev.clientY : ev.clientX;
			const startOffset = st.isVert ? th.top - tr.top : th.left - tr.left;
			const trackLen = Math.max(1, st.isVert ? tr.height - th.height : tr.width - th.width);
			const maxThumbPos = st.page > 0 ? Math.max(st.min, st.max - st.page + 1) : st.max;
			const span = Math.max(1, maxThumbPos - st.min);
			let lastPos = st.pos;
			sb.dataset.sbDragging = '1';
			thumb.classList.add('w32-sb-pressed');
			const onMove = (mEv: PointerEvent) => {
				const delta = (st.isVert ? mEv.clientY : mEv.clientX) - startCoord;
				const offset = Math.max(0, Math.min(trackLen, startOffset + delta));
				// the thumb follows the pointer every frame, independent of the guest
				thumb.style.setProperty(st.isVert ? 'top' : 'left', `${offset}px`);
				const next = Math.max(st.min, Math.min(maxThumbPos, Math.round(st.min + (offset / trackLen) * span)));
				if (next !== lastPos) {
					lastPos = next;
					send(5 /* SB_THUMBTRACK */, lastPos);
				}
			};
			const onUp = (uEv: PointerEvent) => {
				try {
					if (thumb.hasPointerCapture(uEv.pointerId)) thumb.releasePointerCapture(uEv.pointerId);
				} catch {
					// already released
				}
				thumb.removeEventListener('pointermove', onMove);
				thumb.removeEventListener('pointerup', onUp);
				thumb.removeEventListener('pointercancel', onUp);
				thumb.classList.remove('w32-sb-pressed');
				delete sb.dataset.sbDragging;
				send(4 /* SB_THUMBPOSITION */, lastPos);
				send(8 /* SB_ENDSCROLL */, lastPos);
			};
			thumb.addEventListener('pointermove', onMove);
			thumb.addEventListener('pointerup', onUp);
			thumb.addEventListener('pointercancel', onUp);
		});

		// a focused scrollbar control takes the keyboard (WS_TABSTOP makes it focusable)
		if (tabStop) sb.tabIndex = 0;
		sb.addEventListener('keydown', (ev: KeyboardEvent) => {
			if (!readState().enabled) return;
			const st = readState();
			const back = st.isVert ? ev.key === 'ArrowUp' : ev.key === 'ArrowLeft';
			const fwd = st.isVert ? ev.key === 'ArrowDown' : ev.key === 'ArrowRight';
			let code = -1;
			if (back) code = 0;
			else if (fwd) code = 1;
			else if (ev.key === 'PageUp') code = 2;
			else if (ev.key === 'PageDown') code = 3;
			else if (ev.key === 'Home') code = 6 /* SB_TOP */;
			else if (ev.key === 'End') code = 7 /* SB_BOTTOM */;
			if (code < 0) return;
			ev.preventDefault();
			ev.stopPropagation();
			send(code);
		});
		sb.addEventListener('keyup', (ev: KeyboardEvent) => {
			if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(ev.key)) {
				ev.stopPropagation();
				send(8 /* SB_ENDSCROLL */);
			}
		});
	}

	private updateControlElement(
		el: HTMLElement,
		snap: Win32WindowSnapshot,
		offsetX: number,
		offsetY: number,
		effectiveVisible = snap.visible,
		radioGroupIdx = 0,
		inShellTaskbar = false,
		cache?: ControlRenderCache,
	): void {
		const left = Math.round(offsetX + snap.rect.left);
		const top = Math.round(offsetY + snap.rect.top);
		const width = Math.max(0, Math.round(snap.rect.right - snap.rect.left));
		const height = Math.max(0, Math.round(snap.rect.bottom - snap.rect.top));

		const cls = snap.className.toLowerCase();
		// In Win32 dialog templates, CBS_DROPDOWN (2) and CBS_DROPDOWNLIST (3) encode the
		// dropped-down listbox height (120px+), not the collapsed combobox height.
		const effectiveHeight =
			cls === 'combobox' && (snap.style & 0x3) !== 1 ? (height > 0 ? 21 : 0) : height;

		const snapChecked = (snap as Win32WindowSnapshot & { checkedState?: number }).checkedState;
		const isCheckOrRadioButton =
			cls === 'button' &&
			(() => {
				const bt = snap.style & BS_TYPEMASK;
				return (
					bt === BS_CHECKBOX ||
					bt === BS_AUTOCHECKBOX ||
					bt === BS_RADIOBUTTON ||
					bt === BS_3STATE ||
					bt === BS_AUTO3STATE ||
					bt === BS_AUTORADIOBUTTON
				);
			})();
		const checkedState =
			snapChecked !== undefined
				? snapChecked
				: isCheckOrRadioButton
					? this.attachedKernel?.win32.getWindow(snap.hwnd)?.checkedState
					: undefined;
		const cachedFb = this.fbCache.get(snap.hwnd);
		const fbRevision = cachedFb ? cachedFb.revision : -1;

		if (cache && cache.initialized) {
			const geomChanged =
				cache.left !== left ||
				cache.top !== top ||
				cache.width !== width ||
				cache.effectiveHeight !== effectiveHeight ||
				cache.effectiveVisible !== effectiveVisible;
			const idChanged = cache.controlId !== snap.controlId || cache.className !== snap.className;
			const contentSame =
				!idChanged &&
				cache.inShellTaskbar === inShellTaskbar &&
				cache.style === snap.style &&
				cache.exStyle === snap.exStyle &&
				cache.enabled === snap.enabled &&
				cache.text === snap.text &&
				cache.radioGroupIdx === radioGroupIdx &&
				cache.checkedState === checkedState &&
				cache.editTextVersion === snap.editTextVersion &&
				cache.selStart === snap.selStart &&
				cache.selEnd === snap.selEnd &&
				cache.bgColor === snap.bgColor &&
				cache.textColor === snap.textColor &&
				fontSnapshotEquals(cache.font, snap.font) &&
				cache.iconUrl === snap.iconUrl &&
				cache.selectedIndex === snap.selectedIndex &&
				cache.fbRevision === fbRevision &&
				stringArrayEquals(cache.listItems, snap.listItems) &&
				tabsSnapshotEquals(cache.tabs, snap.tabs) &&
				listViewSnapshotEquals(cache.listView, snap.listView) &&
				treeViewSnapshotEquals(cache.treeView, snap.treeView) &&
				stringArrayEquals(cache.statusParts, snap.statusParts) &&
				trackbarSnapshotEquals(cache.trackbar, snap.trackbar) &&
				toolbarButtonsSnapshotEquals(cache.toolbarButtons, snap.toolbarButtons) &&
				cache.toolbarBitmapWidth === snap.toolbarBitmapWidth &&
				cache.toolbarBitmapHeight === snap.toolbarBitmapHeight &&
				cache.toolbarButtonWidth === snap.toolbarButtonWidth &&
				cache.toolbarButtonHeight === snap.toolbarButtonHeight &&
				scrollInfoSnapshotEquals(cache.scrollInfo, snap.scrollInfo) &&
				progressSnapshotEquals(cache.progress, snap.progress) &&
				headerItemsSnapshotEquals(cache.headerItems, snap.headerItems);

			if (!geomChanged && contentSame) {
				return;
			}
			if (geomChanged) {
				if (cache.left !== left) {
					el.style.setProperty('left', `${left}px`);
					cache.left = left;
				}
				if (cache.top !== top) {
					el.style.setProperty('top', `${top}px`);
					cache.top = top;
				}
				if (cache.width !== width) {
					el.style.setProperty('width', `${width}px`);
					cache.width = width;
				}
				if (cache.effectiveHeight !== effectiveHeight) {
					el.style.setProperty('height', `${effectiveHeight}px`);
					cache.effectiveHeight = effectiveHeight;
				}
				if (cache.effectiveVisible !== effectiveVisible) {
					el.style.setProperty('display', effectiveVisible ? '' : 'none');
					cache.effectiveVisible = effectiveVisible;
				}
				if (contentSame && (!inShellTaskbar || cls !== 'button')) {
					return;
				}
			}
		} else {
			setDataIfChanged(el, 'hwnd', String(snap.hwnd));
			setDataIfChanged(el, 'controlId', String(snap.controlId));
			setDataIfChanged(el, 'w32Class', snap.className);
			setStyleIfChanged(el, 'left', `${left}px`);
			setStyleIfChanged(el, 'top', `${top}px`);
			setStyleIfChanged(el, 'width', `${width}px`);
			setStyleIfChanged(el, 'height', `${effectiveHeight}px`);
			setStyleIfChanged(el, 'display', effectiveVisible ? '' : 'none');
		}

		if (cache) {
			if (cache.initialized && (cache.controlId !== snap.controlId || cache.className !== snap.className)) {
				setDataIfChanged(el, 'controlId', String(snap.controlId));
				setDataIfChanged(el, 'w32Class', snap.className);
			}
			cache.initialized = true;
			cache.inShellTaskbar = inShellTaskbar;
			cache.left = left;
			cache.top = top;
			cache.width = width;
			cache.effectiveHeight = effectiveHeight;
			cache.effectiveVisible = effectiveVisible;
			cache.controlId = snap.controlId;
			cache.className = snap.className;
			cache.style = snap.style;
			cache.exStyle = snap.exStyle;
			cache.enabled = snap.enabled;
			cache.text = snap.text;
			cache.radioGroupIdx = radioGroupIdx;
			cache.checkedState = checkedState;
			cache.editTextVersion = snap.editTextVersion;
			cache.selStart = snap.selStart;
			cache.selEnd = snap.selEnd;
			cache.bgColor = snap.bgColor;
			cache.textColor = snap.textColor;
			cache.font = snap.font;
			cache.iconUrl = snap.iconUrl;
			cache.selectedIndex = snap.selectedIndex;
			cache.fbRevision = fbRevision;
			cache.listItems = snap.listItems;
			cache.tabs = snap.tabs;
			cache.listView = snap.listView;
			cache.treeView = snap.treeView;
			cache.statusParts = snap.statusParts;
			cache.trackbar = snap.trackbar;
			cache.toolbarButtons = snap.toolbarButtons;
			cache.toolbarBitmapWidth = snap.toolbarBitmapWidth;
			cache.toolbarBitmapHeight = snap.toolbarBitmapHeight;
			cache.toolbarButtonWidth = snap.toolbarButtonWidth;
			cache.toolbarButtonHeight = snap.toolbarButtonHeight;
			cache.scrollInfo = snap.scrollInfo;
			cache.progress = snap.progress;
			cache.headerItems = snap.headerItems;
		}

		if (inShellTaskbar) {
			const isStartBtn =
				cls === 'start' ||
				(cls === 'button' &&
					(snap.text.trim().toLowerCase() === 'start' ||
						(snap.rect.left <= 6 && width >= 28)));
			el.classList.toggle('w32-shell-start-btn', isStartBtn);
			if (isStartBtn && !el.dataset.shellStartBound) {
				el.dataset.shellStartBound = '1';
				el.title = 'Start';
				el.setAttribute('aria-haspopup', 'true');
				el.setAttribute('aria-expanded', 'false');
				this.bindInstantTaskbarActivate(
					el,
					(ev) => {
						if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
						if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
						if (typeof ev.preventDefault === 'function') ev.preventDefault();
						this.toggleShellStartMenu();
					},
					true,
				);
				this.prewarmStartMenu();
			}
		}
		if (el.classList.contains('w32-guest-control')) {
			const childRec = this.childCanvases.get(snap.hwnd);
			const cached = this.fbCache.get(snap.hwnd);
			if (childRec && cached && cached.revision !== childRec.lastBlittedRevision) {
				this.blitToChildCanvas(childRec, cached.width, cached.height, cached.rgba, cached.revision);
			}
			return;
		}
		if (cls === 'button') {
			const btnType = snap.style & BS_TYPEMASK;
			if (btnType === BS_OWNERDRAW || el.classList.contains('w32-ownerdraw-btn')) {
				const childRec = this.childCanvases.get(snap.hwnd);
				const cached = this.fbCache.get(snap.hwnd);
				if (childRec && cached && cached.revision !== childRec.lastBlittedRevision) {
					this.blitToChildCanvas(childRec, cached.width, cached.height, cached.rgba, cached.revision);
				}
				return;
			}
			if (btnType === BS_GROUPBOX) {
				const legend = el.querySelector('legend');
				if (legend && el.dataset.lastText !== snap.text) {
					el.dataset.lastText = snap.text;
					renderMnemonicText(this.doc, legend, snap.text);
				}
			} else if (el.classList.contains('w32-check-label')) {
				const input = el.querySelector('input');
				const span = el.querySelector('span');
				if (input) {
					setPropIfChanged(input, 'disabled', !snap.enabled);
					if (input.type === 'radio') {
						const groupName = `w32-radio-${el.dataset.parentHwnd || snap.parentHwnd}-${radioGroupIdx}`;
						if (input.name !== groupName) {
							input.name = groupName;
						}
					}
					if (checkedState !== undefined) {
						const shouldCheck = checkedState === 1;
						const shouldIndet = checkedState === 2;
						if (input.checked !== shouldCheck) input.checked = shouldCheck;
						if (input.indeterminate !== shouldIndet) input.indeterminate = shouldIndet;
					}
				}
				if (span && el.dataset.lastText !== snap.text) {
					el.dataset.lastText = snap.text;
					renderMnemonicText(this.doc, span, snap.text);
				}
			} else {
				setPropIfChanged(el as HTMLButtonElement, 'disabled', !snap.enabled);
				if (el.dataset.lastText !== snap.text) {
					el.dataset.lastText = snap.text;
					renderMnemonicText(this.doc, el, snap.text);
				}
			}
			return;
		}

		if (cls === 'davesframeclass') {
			const legend = el.querySelector('legend');
			if (legend && el.dataset.lastText !== snap.text) {
				el.dataset.lastText = snap.text;
				renderMnemonicText(this.doc, legend, snap.text);
			}
			return;
		}

		if (this.isEditControlClass(cls)) {
			const editEl = el as HTMLInputElement | HTMLTextAreaElement;
			const isReadOnly = (snap.style & ES_READONLY) !== 0;
			const hasBorder = (snap.style & WS_BORDER) !== 0 || (snap.exStyle & WS_EX_CLIENTEDGE) !== 0;
			setPropIfChanged(editEl, 'disabled', !snap.enabled);
			setPropIfChanged(editEl, 'readOnly', isReadOnly);
			editEl.classList.toggle('w32-edit-borderless', isReadOnly && !hasBorder);
			setStyleIfChanged(
				editEl,
				'text-align',
				(snap.style & ES_RIGHT) !== 0 ? 'right' : (snap.style & ES_CENTER) !== 0 ? 'center' : '',
			);
			setNormalizedStyleIfChanged(editEl, 'background-color', snap.bgColor ?? '');
			setNormalizedStyleIfChanged(editEl, 'color', snap.textColor ?? (snap.enabled ? '#000000' : '#808080'));
			this.applyControlFont(editEl, snap.font);
			if (editEl.tagName === 'TEXTAREA') {
				const wordWrap = (snap.style & (WS_HSCROLL | ES_AUTOHSCROLL)) === 0;
				setStyleIfChanged(editEl, 'white-space', wordWrap ? 'pre-wrap' : 'pre');
				setStyleIfChanged(editEl, 'overflow-x', wordWrap ? 'hidden' : 'auto');
				setPropIfChanged(editEl as HTMLTextAreaElement, 'wrap', wordWrap ? 'soft' : 'off');
			}
			const hasVersionUpdate =
				snap.editTextVersion !== undefined && snap.editTextVersion !== Number(editEl.dataset.textVersion);
			if (hasVersionUpdate) {
				editEl.dataset.textVersion = String(snap.editTextVersion);
				if (editEl.value !== snap.text) {
					editEl.value = snap.text;
				}
				if (snap.selStart !== undefined && snap.selEnd !== undefined) {
					try {
						editEl.setSelectionRange(snap.selStart, snap.selEnd);
					} catch {
						// Some input types do not support setSelectionRange
					}
				}
			} else if ((editEl.readOnly || this.doc.activeElement !== editEl) && editEl.value !== snap.text) {
				editEl.value = snap.text;
			}
			return;
		}

		if (cls === 'listbox' || cls === 'combobox') {
			const selEl = el as HTMLSelectElement;
			setPropIfChanged(selEl, 'disabled', !snap.enabled);
			const items = snap.listItems ?? (snap.text ? snap.text.split('\n') : []);
			const sig = items.join('\u0000');
			if (selEl.dataset.itemsSig !== sig) {
				selEl.dataset.itemsSig = sig;
				selEl.textContent = '';
				for (const item of items) {
					const opt = this.doc.createElement('option');
					opt.textContent = item;
					selEl.appendChild(opt);
				}
			}
			if (snap.selectedIndex !== undefined) {
				if (snap.selectedIndex === -1) {
					setPropIfChanged(selEl, 'selectedIndex', -1);
				} else if (snap.selectedIndex >= 0 && snap.selectedIndex < selEl.options.length) {
					setPropIfChanged(selEl, 'selectedIndex', snap.selectedIndex);
				}
			}
			return;
		}

		if (cls === 'systabcontrol32') {
			const strip = el.querySelector('.w32-tab-strip');
			if (strip && snap.tabs) {
				const sig = `${snap.tabs.selectedIndex}:${snap.tabs.items.join('\u0000')}`;
				if (el.dataset.tabSig !== sig) {
					el.dataset.tabSig = sig;
					strip.textContent = '';
					for (let i = 0; i < snap.tabs.items.length; i++) {
						const tabBtn = this.doc.createElement('button');
						tabBtn.type = 'button';
						tabBtn.className = i === snap.tabs.selectedIndex ? 'w32-tab-item w32-tab-active' : 'w32-tab-item';
						renderMnemonicText(this.doc, tabBtn, snap.tabs.items[i]);
						const tabIdx = i;
						tabBtn.addEventListener('click', (ev) => {
							ev.stopPropagation();
							this.emitHostMessage({ type: 'tab-select', hwnd: snap.hwnd, index: tabIdx });
						});
						strip.appendChild(tabBtn);
					}
				}
			}
			return;
		}

		if (cls === 'syslistview32') {
			if (this.preferGdiListView) return;
			if (this.desktopShell && snap.text === 'FolderView') {
				const items = snap.listItems ?? ['Computer', 'Documents', 'Recycle Bin', 'Network'];
				const sig = items.join('|');
				if (el.dataset.deskIconsSig !== sig) {
					el.dataset.deskIconsSig = sig;
					el.textContent = '';
					const grid = this.doc.createElement('div');
					grid.className = 'w32-desktop-icons';
					items.forEach((label, idx) => {
						const tile = this.doc.createElement('div');
						tile.className = 'w32-desktop-icon';
						// fixed 32x32 slot from the start, so tiles never move as the icons arrive;
						// every icon request goes out at once (desktop icons are always in view)
						const img = this.doc.createElement('img');
						img.width = 32;
						img.height = 32;
						img.decoding = 'async';
						img.draggable = false;
						img.src = this.resolveDesktopRealIcon(label);
						img.alt = '';
						const span = this.doc.createElement('span');
						span.textContent = label;
						tile.append(img, span);
						tile.addEventListener('click', (ev) => {
							ev.stopPropagation();
							grid.querySelectorAll('.w32-icon-selected').forEach((n) => n.classList.remove('w32-icon-selected'));
							tile.classList.add('w32-icon-selected');
							this.callGuestWin32('handleListViewAction', snap.hwnd, 'click', idx);
						});
						tile.addEventListener('dblclick', (ev) => {
							ev.stopPropagation();
							this.callGuestWin32('handleListViewAction', snap.hwnd, 'dblclick', idx);
							const lower = label.toLowerCase();
							const cmdId =
								lower.includes('computer') || lower.includes('this pc')
									? SHELL_START_CMD.THIS_PC
									: lower.includes('document')
										? SHELL_START_CMD.DOCUMENTS
										: lower.includes('recycle')
											? SHELL_START_CMD.RECYCLE_BIN
											: lower.includes('network')
												? SHELL_START_CMD.NETWORK
												: SHELL_START_CMD.EXPLORER;
							this.emitHostMessage({
								type: 'command',
								hwnd: snap.hwnd,
								id: cmdId,
								notifyCode: 0,
								controlHwnd: snap.hwnd,
							});
						});
						grid.appendChild(tile);
					});
					el.appendChild(grid);
				}
				return;
			}
			const hdr = el.querySelector('.w32-lv-header');
			const body = el.querySelector('.w32-lv-body');
			if (hdr && body && snap.listView) {
				const hdrEl = hdr as HTMLElement;
				const bodyEl = body as HTMLElement;
				if (!bodyEl.dataset.lvBound) {
					bodyEl.dataset.lvBound = '1';
					bodyEl.addEventListener('scroll', () => {
						hdrEl.scrollLeft = bodyEl.scrollLeft;
					});
					const getRowIdx = (target: EventTarget | null): number => {
						const rowEl = (target as HTMLElement | null)?.closest('.w32-lv-row') as HTMLElement | null;
						if (!rowEl || rowEl.dataset.lvRow === undefined) return -1;
						const idx = Number(rowEl.dataset.lvRow);
						return Number.isInteger(idx) && idx >= 0 ? idx : -1;
					};
					bodyEl.addEventListener('click', (ev) => {
						const idx = getRowIdx(ev.target);
						if (idx < 0) return;
						ev.stopPropagation();
						this.callGuestWin32('handleListViewAction', snap.hwnd, 'click', idx);
					});
					bodyEl.addEventListener('dblclick', (ev) => {
						const idx = getRowIdx(ev.target);
						if (idx < 0) return;
						ev.stopPropagation();
						this.callGuestWin32('handleListViewAction', snap.hwnd, 'dblclick', idx);
					});
					bodyEl.addEventListener('contextmenu', (ev) => {
						const idx = getRowIdx(ev.target);
						if (idx < 0) return;
						ev.preventDefault();
						ev.stopPropagation();
						this.callGuestWin32('handleListViewAction', snap.hwnd, 'rclick', idx);
					});
				}
				const structSig = JSON.stringify({ columns: snap.listView.columns, rows: snap.listView.rows });
				if (el.dataset.lvSig !== structSig) {
					el.dataset.lvSig = structSig;
					hdr.textContent = '';
					const cols = snap.listView.columns;
					for (const col of cols) {
						const cEl = this.doc.createElement('div');
						cEl.className = 'w32-lv-col';
						cEl.style.width = `${Math.max(36, col.width)}px`;
						cEl.textContent = col.text;
						hdr.appendChild(cEl);
					}
					body.textContent = '';
					for (let r = 0; r < snap.listView.rows.length; r++) {
						const row = snap.listView.rows[r];
						const rEl = this.doc.createElement('div');
						rEl.dataset.lvRow = String(r);
						rEl.className = r === snap.listView.selectedIndex ? 'w32-lv-row w32-lv-selected' : 'w32-lv-row';
						const cellCount = Math.max(cols.length, row.length);
						for (let c = 0; c < cellCount; c++) {
							const cell = this.doc.createElement('div');
							cell.className = 'w32-lv-cell';
							cell.style.width = `${Math.max(36, cols[c]?.width ?? 100)}px`;
							cell.textContent = row[c] ?? '';
							rEl.appendChild(cell);
						}
						body.appendChild(rEl);
					}
					el.dataset.lvSel = String(snap.listView.selectedIndex);
				} else if (el.dataset.lvSel !== String(snap.listView.selectedIndex)) {
					// Update selection class in place so a dblclick on an unselected row is never cancelled by DOM teardown.
					el.dataset.lvSel = String(snap.listView.selectedIndex);
					const rowEls = body.querySelectorAll('.w32-lv-row');
					for (let r = 0; r < rowEls.length; r++) {
						rowEls[r].classList.toggle('w32-lv-selected', r === snap.listView.selectedIndex);
					}
				}
			}
			return;
		}

		if (cls === 'systreeview32') {
			if (snap.treeView) {
				if (!el.dataset.tvBound) {
					el.dataset.tvBound = '1';
					const getRowHItem = (target: EventTarget | null): number => {
						const rowEl = (target as HTMLElement | null)?.closest('.w32-tv-row') as HTMLElement | null;
						if (!rowEl || rowEl.dataset.tvHitem === undefined) return 0;
						const hItem = Number(rowEl.dataset.tvHitem);
						return Number.isFinite(hItem) ? hItem >>> 0 : 0;
					};
					el.addEventListener('click', (ev) => {
						const target = ev.target as HTMLElement | null;
						const hItem = getRowHItem(target);
						if (!hItem) return;
						ev.stopPropagation();
						const toggleEl = target?.closest('.w32-tv-toggle') as HTMLElement | null;
						if (toggleEl && !toggleEl.classList.contains('w32-tv-leaf')) {
							this.callGuestWin32('handleTreeViewAction', snap.hwnd, 'toggle', hItem);
							return;
						}
						this.callGuestWin32('handleTreeViewAction', snap.hwnd, 'select', hItem);
					});
					el.addEventListener('dblclick', (ev) => {
						const target = ev.target as HTMLElement | null;
						const hItem = getRowHItem(target);
						if (!hItem) return;
						ev.stopPropagation();
						if (target?.closest('.w32-tv-toggle')) return;
						this.callGuestWin32('handleTreeViewAction', snap.hwnd, 'dblclick', hItem);
					});
					el.addEventListener('contextmenu', (ev) => {
						const hItem = getRowHItem(ev.target);
						if (!hItem) return;
						ev.preventDefault();
						ev.stopPropagation();
						this.callGuestWin32('handleTreeViewAction', snap.hwnd, 'rclick', hItem);
					});
				}
				const structSig = JSON.stringify(snap.treeView.nodes);
				if (el.dataset.tvSig !== structSig) {
					el.dataset.tvSig = structSig;
					el.textContent = '';
					const nodes = snap.treeView.nodes;
					const byParent = new Map<number, typeof nodes>();
					for (const n of nodes) {
						const list = byParent.get(n.parentHItem) ?? [];
						list.push(n);
						byParent.set(n.parentHItem, list);
					}
					const renderLevel = (parentH: number, depth: number) => {
						const children = byParent.get(parentH);
						if (!children) return;
						for (const node of children) {
							const row = this.doc.createElement('div');
							row.dataset.tvHitem = String(node.hItem >>> 0);
							row.className =
								node.hItem === snap.treeView!.selectedHItem ? 'w32-tv-row w32-tv-selected' : 'w32-tv-row';
							row.style.paddingLeft = `${4 + depth * 16}px`;
							const hasKids = node.hasChildren || (byParent.get(node.hItem)?.length ?? 0) > 0;
							const toggle = this.doc.createElement('span');
							toggle.className = hasKids ? 'w32-tv-toggle' : 'w32-tv-toggle w32-tv-leaf';
							toggle.textContent = hasKids ? (node.expanded ? '-' : '+') : '';
							const label = this.doc.createElement('span');
							label.className = 'w32-tv-label';
							label.textContent = node.text;
							row.append(toggle, label);
							el.appendChild(row);
							if (node.expanded) {
								renderLevel(node.hItem, depth + 1);
							}
						}
					};
					renderLevel(0, 0);
					el.dataset.tvSel = String(snap.treeView.selectedHItem);
				} else if (el.dataset.tvSel !== String(snap.treeView.selectedHItem)) {
					// Update selection class in place so a dblclick on an unselected tree item is never cancelled by DOM teardown.
					el.dataset.tvSel = String(snap.treeView.selectedHItem);
					const targetStr = String(snap.treeView.selectedHItem >>> 0);
					const rowEls = el.querySelectorAll('.w32-tv-row');
					for (let i = 0; i < rowEls.length; i++) {
						const rEl = rowEls[i] as HTMLElement;
						rEl.classList.toggle('w32-tv-selected', rEl.dataset.tvHitem === targetStr);
					}
				}
			}
			return;
		}

		if (cls === 'msctls_statusbar32') {
			const parts = snap.statusParts && snap.statusParts.length > 0 ? snap.statusParts : [snap.text];
			const sig = parts.join('\u0000');
			if (el.dataset.sbSig !== sig) {
				el.dataset.sbSig = sig;
				el.textContent = '';
				for (const part of parts) {
					if (part === '' && parts.length > 1) continue;
					const pane = this.doc.createElement('div');
					pane.className = 'w32-statusbar-pane';
					pane.textContent = part;
					el.appendChild(pane);
				}
				const grip = this.doc.createElement('div');
				grip.className = 'w32-statusbar-grip';
				el.appendChild(grip);
			}
			return;
		}

		if (cls === 'msctls_trackbar32') {
			const isVert = (snap.style & 0x0002) !== 0; // TBS_VERT
			el.classList.toggle('w32-trackbar-vert', isVert);
			setDataIfChanged(el, 'tbVert', isVert ? '1' : '0');
			const tb = snap.trackbar ?? { min: 0, max: 100, pos: 0 };
			setDataIfChanged(el, 'tbMin', String(tb.min));
			setDataIfChanged(el, 'tbMax', String(tb.max));
			setDataIfChanged(el, 'tbPos', String(tb.pos));
			const thumb = el.querySelector<HTMLElement>('.w32-trackbar-thumb');
			if (thumb) {
				const span = Math.max(1, tb.max - tb.min);
				const ratio = Math.max(0, Math.min(1, (tb.pos - tb.min) / span));
				if (isVert) {
					setStyleIfChanged(thumb, 'top', pct(ratio * 100));
					setStyleIfChanged(thumb, 'left', '50%');
				} else {
					setStyleIfChanged(thumb, 'left', pct(ratio * 100));
					setStyleIfChanged(thumb, 'top', '50%');
				}
			}
			return;
		}

		if (cls === 'toolbarwindow32') {
			const noDivider = (snap.style & 0x0040) !== 0; // CCS_NODIVIDER
			el.classList.toggle('w32-toolbar-nodivider', noDivider);
			const buttons = snap.toolbarButtons ?? [];
			const bmpW = Math.max(4, snap.toolbarBitmapWidth ?? 16);
			const bmpH = Math.max(4, snap.toolbarBitmapHeight ?? 15);
			const btnW = Math.max(bmpW + 6, (snap.toolbarButtonWidth ?? bmpW) + 6);
			const btnH = Math.max(bmpH + 6, (snap.toolbarButtonHeight ?? bmpH) + 6);
			const sig = `${bmpW}x${bmpH}:${btnW}x${btnH}:${JSON.stringify(buttons)}`;
			if (el.dataset.tbSig !== sig) {
				el.dataset.tbSig = sig;
				el.textContent = '';
				const ownerHwnd = Number(el.dataset.parentHwnd) || snap.parentHwnd;
				const showListText = (snap.style & 0x1000) !== 0; // TBSTYLE_LIST
				for (const btn of buttons) {
					if ((btn.state & 0x08) !== 0 /* TBSTATE_HIDDEN */) {
						continue;
					}
					if ((btn.style & 0x01) !== 0 /* TBSTYLE_SEP */) {
						const sep = this.doc.createElement('div');
						sep.className = 'w32-tb-sep';
						el.appendChild(sep);
						continue;
					}
					const bEl = this.doc.createElement('button');
					bEl.type = 'button';
					bEl.className = (btn.state & 0x01) !== 0 ? 'w32-tb-btn w32-tb-checked' : 'w32-tb-btn';
					bEl.style.minWidth = `${btnW}px`;
					bEl.style.height = `${btnH}px`;
					if (btnW < 20) {
						bEl.style.padding = '0 2px';
					}
					bEl.disabled = (btn.state & 0x04) === 0 && btn.state !== 0;
					if (btn.text) {
						bEl.title = btn.text;
					}
					if (btn.iconUrl) {
						const img = this.doc.createElement('img');
						img.className = 'w32-tb-icon';
						img.style.width = `${bmpW}px`;
						img.style.height = `${bmpH}px`;
						img.src = btn.iconUrl;
						img.alt = btn.text || '';
						img.draggable = false;
						bEl.appendChild(img);
						const showText = btn.text.length > 0 && (showListText || (btn.style & 0x40) !== 0 /* BTNS_SHOWTEXT */);
						if (showText) {
							const span = this.doc.createElement('span');
							span.textContent = btn.text;
							bEl.appendChild(span);
						}
					} else if (btn.text) {
						bEl.textContent = btn.text;
					}
					bEl.addEventListener('click', (ev) => {
						ev.stopPropagation();
						this.emitHostMessage({
							type: 'command',
							hwnd: ownerHwnd,
							id: btn.id,
							notifyCode: 0,
							controlHwnd: snap.hwnd,
						});
					});
					el.appendChild(bEl);
				}
			}
			return;
		}

		if (el.classList.contains('w32-custom-child')) {
			if (this.desktopShell && cls === 'trayclockwclass' && !el.dataset.trayClockBound) {
				el.dataset.trayClockBound = '1';
				el.addEventListener('click', (ev) => {
					ev.stopPropagation();
					this.openTrayClockFlyout();
				});
			}
			const childRec = this.childCanvases.get(snap.hwnd);
			const cached = this.fbCache.get(snap.hwnd);
			if (childRec && cached && cached.revision !== childRec.lastBlittedRevision) {
				this.blitToChildCanvas(childRec, cached.width, cached.height, cached.rgba, cached.revision);
			}
			return;
		}

		if (cls === 'scrollbar') {
			const sbState = snap.scrollInfo?.ctl ?? {
				min: 0,
				max: 100,
				page: 10,
				pos: 0,
				trackPos: 0,
				visible: true,
				enabled: true,
			};
			const isVert =
				(snap.style & 0x0001 /* SBS_VERT */) !== 0 ||
				snap.rect.bottom - snap.rect.top > snap.rect.right - snap.rect.left;
			setDataIfChanged(el, 'sbVert', isVert ? '1' : '0');
			setDataIfChanged(el, 'sbMin', String(sbState.min));
			setDataIfChanged(el, 'sbMax', String(sbState.max));
			setDataIfChanged(el, 'sbPage', String(sbState.page));
			setDataIfChanged(el, 'sbPos', String(sbState.pos));
			el.classList.toggle('w32-sb-vert', isVert);
			el.classList.toggle('w32-sb-horz', !isVert);
			el.classList.toggle('w32-sb-disabled', !sbState.enabled);
			const thumb = el.querySelector<HTMLElement>('.w32-sb-thumb');
			if (thumb && el.dataset.sbDragging !== '1') {
				const range = Math.max(1, sbState.max - sbState.min + 1);
				const page = sbState.page > 0 ? Math.min(range, sbState.page) : Math.max(1, Math.round(range * 0.2));
				const sizePct = Math.max(12, Math.min(100, (page / range) * 100));
				const maxPos = sbState.page > 0 ? Math.max(sbState.min, sbState.max - sbState.page + 1) : sbState.max;
				const posRatio = maxPos > sbState.min ? Math.max(0, Math.min(1, (sbState.pos - sbState.min) / (maxPos - sbState.min))) : 0;
				const offsetPct = posRatio * (100 - sizePct);
				if (isVert) {
					setStyleIfChanged(thumb, 'height', pct(sizePct));
					setStyleIfChanged(thumb, 'top', pct(offsetPct));
					setStyleIfChanged(thumb, 'width', '');
					setStyleIfChanged(thumb, 'left', '');
				} else {
					setStyleIfChanged(thumb, 'width', pct(sizePct));
					setStyleIfChanged(thumb, 'left', pct(offsetPct));
					setStyleIfChanged(thumb, 'height', '');
					setStyleIfChanged(thumb, 'top', '');
				}
			}
			return;
		}

		if (cls === 'msctls_progress32') {
			const prog = snap.progress ?? { min: 0, max: 100, pos: 0, step: 10 };
			const span = Math.max(1, prog.max - prog.min);
			const fillPct = Math.max(0, Math.min(100, ((prog.pos - prog.min) / span) * 100));
			const fill = el.querySelector<HTMLElement>('.w32-progress-fill');
			if (fill) {
				setStyleIfChanged(fill, 'width', pct(fillPct));
			}
			return;
		}

		if (cls === 'msctls_updown32') {
			return;
		}

		if (cls === 'sysheader32') {
			const items = snap.headerItems ?? [];
			const sig = JSON.stringify(items);
			if (el.dataset.hdrSig !== sig) {
				el.dataset.hdrSig = sig;
				el.textContent = '';
				for (const item of items) {
					const cell = this.doc.createElement('div');
					cell.className = 'w32-header-item';
					cell.style.width = `${Math.max(16, item.width)}px`;
					cell.textContent = item.text;
					el.appendChild(cell);
				}
			}
			return;
		}

		if (cls === '#32770') {
			return;
		}

		if (cls === 'static') {
			setNormalizedStyleIfChanged(el, 'background-color', snap.bgColor ?? '');
			setNormalizedStyleIfChanged(el, 'color', snap.textColor ?? '');
			if (snap.font) this.applyControlFont(el, snap.font);
			const staticType = snap.style & SS_TYPEMASK;
			if (staticType === SS_BITMAP) {
				const bmpUrl = snap.iconUrl || '';
				let img = el.querySelector<HTMLImageElement>('img.w32-static-bitmap');
				if (!img) {
					el.textContent = '';
					img = this.doc.createElement('img');
					img.className = 'w32-static-bitmap';
					img.alt = '';
					img.draggable = false;
					el.appendChild(img);
				}
				if (el.dataset.lastIconUrl !== bmpUrl) {
					el.dataset.lastIconUrl = bmpUrl;
					if (bmpUrl) {
						img.src = bmpUrl;
						setStyleIfChanged(img, 'display', '');
					} else {
						img.removeAttribute('src');
						setStyleIfChanged(img, 'display', 'none');
					}
				}
				return;
			}
			if (staticType === SS_ICON) {
				const iconUrl = snap.iconUrl || '/icons/windows-xp/application-x-executable.png';
				let img = el.querySelector<HTMLImageElement>('img.w32-static-icon');
				if (!img) {
					el.textContent = '';
					img = this.doc.createElement('img');
					img.className = 'w32-static-icon';
					img.alt = '';
					img.draggable = false;
					el.appendChild(img);
				}
				if (el.dataset.lastIconUrl !== iconUrl) {
					el.dataset.lastIconUrl = iconUrl;
					img.src = iconUrl;
				}
				return;
			}
		}

		if (cls === 'syslink' || cls === 'link window') {
			if (el.dataset.lastText !== snap.text) {
				el.dataset.lastText = snap.text;
				renderWin32TextWithLinks(this.doc, el, snap.text, false);
			}
			return;
		}

		if (el.dataset.lastText !== snap.text) {
			el.dataset.lastText = snap.text;
			if (/<a\b/i.test(snap.text)) {
				setStyleIfChanged(el, 'pointer-events', 'auto');
				renderWin32TextWithLinks(this.doc, el, snap.text, true);
			} else {
				renderMnemonicText(this.doc, el, snap.text);
			}
		}
	}

	showMessageBox(event: Win32MessageBoxEvent): Promise<number> {
		return new Promise<number>((resolve) => {
			let settled = false;
			const finish = (id: number) => {
				if (settled) return;
				settled = true;
				backdrop.remove();
				resolve(id);
			};

			const backdrop = this.doc.createElement('div');
			backdrop.className = 'w32-msgbox-backdrop';

			const box = this.doc.createElement('div');
			box.className = 'w32-msgbox';

			const titleBar = this.doc.createElement('div');
			titleBar.className = 'w32-titlebar';
			const titleSpan = this.doc.createElement('span');
			titleSpan.className = 'w32-title-text';
			titleSpan.textContent = event.caption || 'Message';
			titleBar.appendChild(titleSpan);

			const btns = this.getMessageBoxButtons(event.type);
			const closeId = btns.some((b) => b.id === 2) ? 2 : btns[0]?.id ?? 1;

			const closeBtn = this.doc.createElement('button');
			closeBtn.type = 'button';
			closeBtn.className = 'w32-caption-btn w32-caption-btn-close';
			if (typeof this.doc.createElementNS === 'function') {
				const ns = 'http://www.w3.org/2000/svg';
				const svg = this.doc.createElementNS(ns, 'svg');
				svg.setAttribute('viewBox', '0 0 9 9');
				svg.setAttribute('width', '9');
				svg.setAttribute('height', '9');
				svg.setAttribute('fill', 'currentColor');
				svg.setAttribute('shape-rendering', 'crispEdges');
				svg.setAttribute('aria-hidden', 'true');
				for (const [x, y] of [
					[0, 1], [6, 1], [1, 2], [5, 2], [2, 3], [4, 3], [3, 4],
					[2, 5], [4, 5], [1, 6], [5, 6], [0, 7], [6, 7],
				]) {
					const r = this.doc.createElementNS(ns, 'rect');
					r.setAttribute('x', String(x));
					r.setAttribute('y', String(y));
					r.setAttribute('width', '2');
					r.setAttribute('height', '1');
					svg.appendChild(r);
				}
				closeBtn.appendChild(svg);
			} else {
				closeBtn.textContent = '\u00d7';
			}
			closeBtn.addEventListener('click', () => finish(closeId));
			titleBar.appendChild(closeBtn);
			box.appendChild(titleBar);

			const body = this.doc.createElement('div');
			body.className = 'w32-msgbox-body';
			const iconUrl = getWinXpMessageBoxIconUrl(event.type);
			if (iconUrl) {
				const iconImg = this.doc.createElement('img');
				iconImg.className = 'w32-msgbox-icon';
				iconImg.src = iconUrl;
				iconImg.alt = '';
				iconImg.width = 32;
				iconImg.height = 32;
				iconImg.draggable = false;
				body.appendChild(iconImg);
			}
			const textEl = this.doc.createElement('div');
			textEl.className = 'w32-msgbox-text';
			renderWin32TextWithLinks(this.doc, textEl, event.text, false);
			body.appendChild(textEl);
			box.appendChild(body);

			const actions = this.doc.createElement('div');
			actions.className = 'w32-msgbox-actions';
			for (let i = 0; i < btns.length; i++) {
				const spec = btns[i];
				const btn = this.doc.createElement('button');
				btn.type = 'button';
				btn.className = i === 0 ? 'w32-btn w32-btn-default' : 'w32-btn';
				btn.textContent = spec.label;
				btn.addEventListener('click', () => finish(spec.id));
				actions.appendChild(btn);
			}
			box.appendChild(actions);

			backdrop.appendChild(box);
			this.desktopEl.appendChild(backdrop);
		});
	}

	private getMessageBoxButtons(mbType: number): Array<{ label: string; id: number }> {
		switch (mbType & MB_TYPEMASK) {
			case MB_OKCANCEL:
				return [
					{ label: 'OK', id: 1 },
					{ label: 'Cancel', id: 2 },
				];
			case MB_ABORTRETRYIGNORE:
				return [
					{ label: 'Abort', id: 3 },
					{ label: 'Retry', id: 4 },
					{ label: 'Ignore', id: 5 },
				];
			case MB_YESNOCANCEL:
				return [
					{ label: 'Yes', id: 6 },
					{ label: 'No', id: 7 },
					{ label: 'Cancel', id: 2 },
				];
			case MB_YESNO:
				return [
					{ label: 'Yes', id: 6 },
					{ label: 'No', id: 7 },
				];
			case MB_RETRYCANCEL:
				return [
					{ label: 'Retry', id: 4 },
					{ label: 'Cancel', id: 2 },
				];
			default:
				return [{ label: 'OK', id: 1 }];
		}
	}

	// Convenience helper for in-process rendering directly beside an X86HleKernel.
	attachToKernel(kernel: X86HleKernel): () => void {
		this.attachedKernel = kernel;
		// Forward Win32 SetCursor as native OS CSS cursor keywords only (no SVG data URLs or hidden cursor).
		kernel.win32.setHostCursorTarget(null, (ev) => {
			const raw = ev.rule?.cursorValue || '';
			const commaIdx = raw.lastIndexOf(',');
			const nativeKw = (commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw).trim() || 'default';
			if (!nativeKw.includes('url(') && nativeKw !== 'none') {
				this.desktopEl.style.cursor = nativeKw;
			}
		});
		const prevHandler = this.onHostMessage;
		this.onHostMessage = (msg) => {
			if (msg.type === 'mouse-event') {
				kernel.injectMouseEvent(msg.hwnd, msg.kind, msg.x, msg.y, msg.buttons, msg.wheelDelta);
			} else if (msg.type === 'key-event') {
				kernel.injectKeyEvent(msg.hwnd, msg.kind, msg.keyCode, msg.lParam ?? 0);
			} else if (msg.type === 'command') {
				const handledStart = this.desktopShell && this.handleStartMenuCommand(kernel, msg.id);
				if (!handledStart) {
					kernel.injectCommand(msg.hwnd, msg.id, msg.notifyCode ?? 0, msg.controlHwnd ?? 0);
				}
			} else if (msg.type === 'close-window') {
				kernel.injectClose(msg.hwnd);
			} else if (msg.type === 'tab-select') {
				void kernel.injectTabSelect(msg.hwnd, msg.index);
			} else if (msg.type === 'resize-window') {
				void kernel.resizeWindow(msg.hwnd, msg.width, msg.height);
			} else if (msg.type === 'timer') {
				if (msg.hwnd !== undefined) {
					kernel.injectTimer(msg.hwnd, msg.timerId ?? 1, msg.nowMs ?? Date.now());
				} else {
					kernel.tickTimers(msg.nowMs ?? Date.now());
				}
			} else if ((msg as { type: string }).type === 'menu-open') {
				const m = msg as unknown as { hwnd: number; hmenu: number; subMenu: number; index: number };
				void kernel.win32.handleMenuOpen(m.hwnd, m.hmenu, m.subMenu, m.index);
			}
			if (prevHandler) prevHandler(msg);
		};

		this.renderWindowTree(kernel.getWindowTreeSnapshot());
		for (const win of kernel.win32.getAllWindows()) {
			if (win.lastFramebufferSource === 'present') {
				const presentedFb = this.getPresentedWindowFramebuffer(win.hwnd);
				if (presentedFb) {
					this.updateFramebuffer(win.hwnd, presentedFb.width, presentedFb.height, presentedFb.rgba, 'present');
					continue;
				}
				this.updateFramebuffer(win.hwnd, win.width, win.height, win.framebuffer, 'present');
				continue;
			}
			this.updateFramebuffer(win.hwnd, win.width, win.height, win.framebuffer);
		}

		return () => {
			if (this.attachedKernel === kernel) {
				this.attachedKernel = null;
				kernel.win32.setHostCursorTarget(null, undefined);
				this.desktopEl.style.cursor = '';
			}
			this.onHostMessage = prevHandler;
		};
	}

	// Convenience helper for separate-origin iframe or Web Worker communication.
	attachToPostMessage(
		target: PostMessageTargetLike,
		source: PostMessageSourceLike,
		options: { targetOrigin?: string; allowedOrigin?: string } = {},
	): () => void {
		const prevHandler = this.onHostMessage;
		this.onHostMessage = (msg) => {
			if (options.targetOrigin !== undefined) {
				target.postMessage(msg, options.targetOrigin);
			} else {
				target.postMessage(msg);
			}
			if (prevHandler) prevHandler(msg);
		};

		const onMessage = (ev: MessageEvent<X86HleWorkerMessage>) => {
			if (options.allowedOrigin && ev.origin && ev.origin !== options.allowedOrigin) {
				return;
			}
			this.handleWorkerMessage(ev.data);
		};
		source.addEventListener('message', onMessage);

		return () => {
			source.removeEventListener('message', onMessage);
			this.onHostMessage = prevHandler;
		};
	}

	destroy(): void {
		if (this.blitFrame !== 0) {
			this.doc.defaultView?.cancelAnimationFrame(this.blitFrame);
			this.blitFrame = 0;
		}
		if (this.blitFallbackTimer !== null) {
			clearTimeout(this.blitFallbackTimer);
			this.blitFallbackTimer = null;
		}
		this.pendingBlits.clear();
		this.cancelPendingMove();
		this.activeDragCleanup?.();
		this.activeDragCleanup = null;
		this.attachedKernel = null;
		this.doc.removeEventListener('mousedown', this.docClickHandler);
		this.doc.removeEventListener('keydown', this.docKeyHandler);
		this.desktopEl.removeEventListener('scroll', this.invalidateRectsHandler);
		const view = this.doc.defaultView;
		if (view && typeof view.removeEventListener === 'function') {
			view.removeEventListener('resize', this.invalidateRectsHandler);
			view.removeEventListener('scroll', this.invalidateRectsHandler);
		}
		this.rectResizeObserver?.disconnect();
		this.rectResizeObserver = null;
		this.observedRectEls.clear();
		this.audio.close();
		for (const rec of this.windows.values()) {
			rec.externalHost?.close();
		}
		this.closeContextMenu();
		if (this.cachedStartMenu) {
			this.cachedStartMenu.el.remove();
			this.cachedStartMenu = null;
		}
		this.closeTrayFlyout();
		if (this.cachedQuickFlyout) {
			this.cachedQuickFlyout.el.remove();
			this.cachedQuickFlyout = null;
		}
		if (this.taskbarClockTimer !== null) {
			clearInterval(this.taskbarClockTimer);
			this.taskbarClockTimer = null;
		}
		this.taskbarClockEls = [];
		this.windows.clear();
		this.childCanvases.clear();
		this.closedByUserHwnds.clear();
		this.fbCache.clear();
		this.lastRenderedTreeRef = null;
		this.desktopEl.remove();
	}
}

export type VibeStudioColorScheme = 'dark' | 'light';

export interface VibeStudioThemePalette {
	theme: VibeStudioColorScheme;
	bg: string;
	fg: string;
	muted: string;
	face: string;
	border: string;
	colorScheme: VibeStudioColorScheme;
}

const VIBE_STUDIO_THEME_PALETTES: Readonly<Record<VibeStudioColorScheme, VibeStudioThemePalette>> = {
	light: {
		theme: 'light',
		bg: '#FFFFFF',
		fg: '#191919',
		muted: '#B8B8B8',
		face: '#FFFFFF',
		border: '#D4D4D4',
		colorScheme: 'light',
	},
	dark: {
		theme: 'dark',
		bg: '#2E2E2E',
		fg: '#FFFFFF',
		muted: '#AAAAAA',
		face: '#2E2E2E',
		border: '#3F3F3F',
		colorScheme: 'dark',
	},
};

function normalizeStudioColorScheme(raw: unknown): VibeStudioColorScheme | null {
	if (typeof raw !== 'string') return null;
	const low = raw.trim().toLowerCase();
	if (low === 'dark' || low === 'light') return low;
	return null;
}

export function getVibeStudioThemePalette(theme: VibeStudioColorScheme): VibeStudioThemePalette {
	return { ...VIBE_STUDIO_THEME_PALETTES[theme] };
}

export function resolveHostStudioTheme(
	ownerWin?: (Window & { __vibeStudioTheme?: unknown }) | null,
	ownerDoc?: Document | null,
): VibeStudioColorScheme | null {
	const fromWin = normalizeStudioColorScheme(ownerWin?.__vibeStudioTheme);
	if (fromWin) return fromWin;
	const fromGlobal = normalizeStudioColorScheme(
		(globalThis as { __vibeStudioTheme?: unknown }).__vibeStudioTheme,
	);
	if (fromGlobal) return fromGlobal;
	const docEl = ownerDoc?.documentElement;
	const fromDataset = normalizeStudioColorScheme(
		docEl?.dataset?.studioTheme ?? docEl?.getAttribute?.('data-studio-theme'),
	);
	if (fromDataset) return fromDataset;
	return null;
}

function applyStudioThemePalette(el: HTMLElement, palette: VibeStudioThemePalette): void {
	if (el.dataset) {
		el.dataset.studioTheme = palette.theme;
	}
	if (el.style) {
		el.style.colorScheme = palette.colorScheme;
		el.style.setProperty?.('--studio-bg', palette.bg);
		el.style.setProperty?.('--studio-fg', palette.fg);
		el.style.setProperty?.('--studio-muted', palette.muted);
		el.style.setProperty?.('--w32-studio-bg', palette.bg);
		el.style.setProperty?.('--w32-studio-fg', palette.fg);
		el.style.setProperty?.('--w32-studio-muted', palette.muted);
		el.style.setProperty?.('--w32-studio-border', palette.border);
		el.style.setProperty?.('--w32-face', palette.face);
	}
}

export interface EmbeddedStageResizeResult {
	requestedWidth: number;
	requestedHeight: number;
	actualWidth: number;
	actualHeight: number;
	devicePixelRatio: number;
	pixelWidth: number;
	pixelHeight: number;
	clamped: boolean;
	primaryHwnd: number;
}

export interface EmbeddedStageResizeSyncOptions {
	stage: HTMLElement;
	kernel: Pick<X86HleKernel, 'resizePrimaryWindow' | 'getWindowTreeSnapshot'>;
	renderer: Pick<Win32HtmlRenderer, 'renderWindowTree' | 'recenterEmbeddedWindows'> & {
		getPrimaryMenuBarHeight?: () => number;
		setStudioTheme?: (theme: VibeStudioColorScheme) => void;
	};
	onResizeApplied?: (result: EmbeddedStageResizeResult) => void;
	onThemeChange?: (palette: VibeStudioThemePalette) => void;
	warn?: (message: string) => void;
}

export interface EmbeddedStageResizeSyncHandle {
	syncNow(): void;
	dispose(): void;
}

type StudioHostWindow = Window & {
	__vibeStudioTheme?: unknown;
	__vibeStudioResize?: (width: number, height: number, dpr?: number) => void;
};

/**
 * Drives the real guest primary window client size from a standalone embedded
 * stage element (for example `#studio-stage` on `/studio` or `/studiowin`) via
 * `ResizeObserver`, a `window.resize` fallback, `devicePixelRatio` resolution
 * media-query tracking, and the host `window.__vibeStudioResize` hook. Keeps
 * strict 1:1 logical guest-to-host pixels while reporting physical pixel size
 * and syncing `window.__vibeStudioTheme` / `data-studio-theme` palette changes.
 */
export function createEmbeddedStageResizeSync(
	options: EmbeddedStageResizeSyncOptions,
): EmbeddedStageResizeSyncHandle {
	const { stage, kernel, renderer, onResizeApplied, onThemeChange } = options;
	const warn = options.warn ?? ((msg: string) => console.warn(msg));
	const ownerWin = (stage.ownerDocument?.defaultView ??
		(typeof window !== 'undefined' ? window : null)) as StudioHostWindow | null;
	let disposed = false;
	let resizePending = false;
	let queuedResize = false;
	let lastRequestedW = 0;
	let lastRequestedH = 0;
	let lastDpr = 0;
	let lastTheme: VibeStudioColorScheme | null = null;
	let lastLoggedClampKey = '';

	const readDevicePixelRatio = (): number => {
		const raw = ownerWin?.devicePixelRatio;
		return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 1;
	};

	const syncTheme = (): void => {
		if (disposed) return;
		const resolved = resolveHostStudioTheme(ownerWin, stage.ownerDocument ?? null);
		if (!resolved || resolved === lastTheme) return;
		lastTheme = resolved;
		const palette = getVibeStudioThemePalette(resolved);
		applyStudioThemePalette(stage, palette);
		renderer.setStudioTheme?.(resolved);
		onThemeChange?.(palette);
	};

	let dprMediaQuery: MediaQueryList | null = null;
	let armedDpr = 0;
	const onDprChange = (): void => {
		syncNow();
	};
	const clearDprWatcher = (): void => {
		armedDpr = 0;
		if (!dprMediaQuery) return;
		if (typeof dprMediaQuery.removeEventListener === 'function') {
			dprMediaQuery.removeEventListener('change', onDprChange);
		} else if (typeof dprMediaQuery.removeListener === 'function') {
			dprMediaQuery.removeListener(onDprChange);
		}
		dprMediaQuery = null;
	};
	const armDprWatcher = (dpr: number): void => {
		if (dpr === armedDpr && dprMediaQuery) return;
		clearDprWatcher();
		if (!ownerWin || typeof ownerWin.matchMedia !== 'function') return;
		// Display moves and browser zoom can change devicePixelRatio without
		// firing ResizeObserver when CSS stage dimensions stay constant.
		armedDpr = dpr;
		dprMediaQuery = ownerWin.matchMedia(`(resolution: ${dpr}dppx)`);
		if (typeof dprMediaQuery.addEventListener === 'function') {
			dprMediaQuery.addEventListener('change', onDprChange);
		} else if (typeof dprMediaQuery.addListener === 'function') {
			dprMediaQuery.addListener(onDprChange);
		}
	};

	const syncNow = (): void => {
		if (disposed) return;
		syncTheme();
		const dpr = readDevicePixelRatio();
		const dprChanged = dpr !== lastDpr;
		if (dprChanged) {
			armDprWatcher(dpr);
			if (stage.dataset) {
				stage.dataset.dpr = String(dpr);
			}
			stage.style?.setProperty?.('--w32-dpr', String(dpr));
		}
		const rect = stage.getBoundingClientRect();
		const stageW = Math.round(rect.width);
		const stageH = Math.round(rect.height);
		if (stageW < 16 || stageH < 16) return;
		const menuBarH = Math.max(0, Math.round(renderer.getPrimaryMenuBarHeight?.() ?? 0));
		const targetW = Math.max(1, stageW);
		const targetH = Math.max(1, stageH - menuBarH);
		const pixelW = Math.max(1, Math.round(targetW * dpr));
		const pixelH = Math.max(1, Math.round(targetH * dpr));
		if (stage.dataset) {
			stage.dataset.pixelWidth = String(pixelW);
			stage.dataset.pixelHeight = String(pixelH);
		}
		if (targetW === lastRequestedW && targetH === lastRequestedH && !dprChanged) return;
		renderer.recenterEmbeddedWindows();
		if (resizePending) {
			queuedResize = true;
			return;
		}
		lastRequestedW = targetW;
		lastRequestedH = targetH;
		lastDpr = dpr;
		resizePending = true;
		queuedResize = false;

		void kernel
			.resizePrimaryWindow(targetW, targetH)
			.then(() => {
				if (disposed) return;
				const tree = kernel.getWindowTreeSnapshot();
				renderer.renderWindowTree(tree);
				renderer.recenterEmbeddedWindows();
				const primary = selectPrimaryWin32Window(tree.windows);
				if (!primary) return;
				const actualW = Math.max(1, Math.round(primary.clientRect.right - primary.clientRect.left));
				const actualH = Math.max(1, Math.round(primary.clientRect.bottom - primary.clientRect.top));
				const clamped = actualW !== targetW || actualH !== targetH;
				if (clamped) {
					const clampKey = `${targetW}x${targetH}->${actualW}x${actualH}`;
					if (clampKey !== lastLoggedClampKey) {
						lastLoggedClampKey = clampKey;
						warn(
							`[vibestudio] guest primary hwnd=0x${primary.hwnd.toString(16)} clamped resize ${targetW}x${targetH} -> ${actualW}x${actualH}`,
						);
					}
				} else {
					lastLoggedClampKey = '';
				}
				onResizeApplied?.({
					requestedWidth: targetW,
					requestedHeight: targetH,
					actualWidth: actualW,
					actualHeight: actualH,
					devicePixelRatio: dpr,
					pixelWidth: pixelW,
					pixelHeight: pixelH,
					clamped,
					primaryHwnd: primary.hwnd,
				});
			})
			.finally(() => {
				resizePending = false;
				if (queuedResize && !disposed) {
					queuedResize = false;
					syncNow();
				}
			});
	};

	let resizeObserver: ResizeObserver | null = null;
	if (typeof ResizeObserver !== 'undefined') {
		resizeObserver = new ResizeObserver(() => {
			syncNow();
		});
		resizeObserver.observe(stage);
	}
	ownerWin?.addEventListener('resize', syncNow);
	armDprWatcher(readDevicePixelRatio());
	syncTheme();

	let prevStudioResize: ((width: number, height: number, dpr?: number) => void) | undefined;
	let hookedStudioResize = false;
	const onHostStudioResize = (width: number, height: number, dpr?: number): void => {
		prevStudioResize?.(width, height, dpr);
		syncNow();
	};
	if (ownerWin) {
		prevStudioResize = ownerWin.__vibeStudioResize;
		ownerWin.__vibeStudioResize = onHostStudioResize;
		hookedStudioResize = true;
	}

	let themeObserver: MutationObserver | null = null;
	const docEl = stage.ownerDocument?.documentElement ?? null;
	if (typeof MutationObserver !== 'undefined' && docEl) {
		themeObserver = new MutationObserver(() => {
			syncTheme();
		});
		themeObserver.observe(docEl, {
			attributes: true,
			attributeFilter: ['data-studio-theme'],
		});
	}

	let colorSchemeMediaQuery: MediaQueryList | null = null;
	const onColorSchemeChange = (): void => {
		syncTheme();
	};
	if (ownerWin && typeof ownerWin.matchMedia === 'function') {
		colorSchemeMediaQuery = ownerWin.matchMedia('(prefers-color-scheme: dark)');
		if (typeof colorSchemeMediaQuery.addEventListener === 'function') {
			colorSchemeMediaQuery.addEventListener('change', onColorSchemeChange);
		} else if (typeof colorSchemeMediaQuery.addListener === 'function') {
			colorSchemeMediaQuery.addListener(onColorSchemeChange);
		}
	}

	return {
		syncNow,
		dispose(): void {
			if (disposed) return;
			disposed = true;
			queuedResize = false;
			if (resizeObserver) {
				resizeObserver.disconnect();
				resizeObserver = null;
			}
			clearDprWatcher();
			if (themeObserver) {
				themeObserver.disconnect();
				themeObserver = null;
			}
			if (colorSchemeMediaQuery) {
				if (typeof colorSchemeMediaQuery.removeEventListener === 'function') {
					colorSchemeMediaQuery.removeEventListener('change', onColorSchemeChange);
				} else if (typeof colorSchemeMediaQuery.removeListener === 'function') {
					colorSchemeMediaQuery.removeListener(onColorSchemeChange);
				}
				colorSchemeMediaQuery = null;
			}
			if (ownerWin) {
				ownerWin.removeEventListener('resize', syncNow);
				if (hookedStudioResize && ownerWin.__vibeStudioResize === onHostStudioResize) {
					if (prevStudioResize) {
						ownerWin.__vibeStudioResize = prevStudioResize;
					} else {
						delete ownerWin.__vibeStudioResize;
					}
				}
			}
		},
	};
}
