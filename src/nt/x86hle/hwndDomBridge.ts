/**
 * HWND-to-DOM Offload Compositor.
 *
 * Maps eligible Win32 HWNDs (buttons, static labels, edits, listboxes,
 * comboboxes, progress bars, menus, tooltips, taskbar/start controls, and
 * top-level windows/dialogs) directly to native DOM elements positioned via
 * transform: translate3d(x, y, 0) with CSS containment.
 *
 * When an HWND is DOM-backed (domBacked = true), Win32HleSubsystem suppresses
 * guest WM_PAINT delivery and software GDI rasterization, while Win32 state
 * mutations (SetWindowText, MoveWindow, SetWindowPos, ShowWindow, EnableWindow,
 * BM_SETCHECK, PBM_SETPOS) update the DOM element directly in O(1).
 * User interactions on the DOM elements are forwarded back to the guest HWND as
 * Win32 messages (WM_COMMAND, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_SETFOCUS, EN_CHANGE).
 */

if (typeof document !== 'undefined' && typeof (import.meta as { env?: unknown }).env !== 'undefined') {
	void import('./hwndDomBridge.css');
}

export type HwndDomEra =
	| 'win31'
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

export type HwndDomEraFamily = 'win31' | 'classic' | 'luna' | 'aero' | 'metro' | 'fluent' | 'mica';

export interface HwndDomSystemMetrics {
	era: HwndDomEra;
	family: HwndDomEraFamily;
	taskbarHeight: number;
	titlebarHeight: number;
	captionButtonWidth: number;
	captionMaxButtonWidth: number;
	captionCloseWidth: number;
	captionButtonHeight: number;
	captionCloseGap: number;
	scrollbarWidth: number;
	menubarHeight: number;
	menuSelectionBg: string;
	menuSelectionFg: string;
	fontFamily: string;
	fontSize: number;
	checkboxSize: number;
	checkboxGap: number;
	menuRowHeight: number;
	menuCheckGutter: number;
	progressHeight: number;
	controlRadius: number;
	windowRadius: number;
}

export type HwndDomKind =
	| 'window'
	| 'button'
	| 'checkbox'
	| 'radio'
	| 'groupbox'
	| 'static'
	| 'edit'
	| 'textarea'
	| 'listbox'
	| 'combobox'
	| 'progress'
	| 'menu'
	| 'tooltip'
	| 'taskbar';

export interface HwndDomWindowDescriptor {
	hwnd: number;
	parentHwnd: number;
	className: string;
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
	checkedState?: number;
	listItems?: string[];
	selectedIndex?: number;
	progress?: { min: number; max: number; pos: number; step?: number };
	domBacked?: boolean;
}

export interface HwndDomDispatchedMessage {
	hwnd: number;
	message: number;
	wParam: number;
	lParam: number;
}

export interface HwndDomStats {
	mappedCount: number;
	suppressedPaintCount: number;
	skippedFramebufferEmits: number;
	domMutations: number;
	dispatchedEvents: number;
}

export interface HwndDomBridgeOptions {
	era?: HwndDomEra;
	/** Map top-level windows and dialogs (#32770) in addition to child controls. */
	mapTopLevelWindows?: boolean;
	/** Dispatch a Win32 message back to the guest HWND queue. */
	dispatchMessage?: (msg: HwndDomDispatchedMessage) => void;
	/** Sync edited text back into the guest GuestWindow state on DOM input. */
	onTextInput?: (hwnd: number, text: string) => void;
	/** Sync checkbox/radio checked state back into the guest GuestWindow state. */
	onCheckChange?: (hwnd: number, checkedState: number) => void;
	/** Sync listbox/combobox selection back into the guest GuestWindow state. */
	onSelectionChange?: (hwnd: number, selectedIndex: number) => void;
	/** Sync focus back into the guest Win32HleSubsystem. */
	onFocusChange?: (hwnd: number) => void;
}

/**
 * Minimal interface consumed by Win32HleSubsystem so Win32HleSubsystem does not
 * depend on browser DOM globals when running headless.
 */
export interface HwndDomBridgeLike {
	isEligible(win: HwndDomWindowDescriptor): boolean;
	syncCreate(win: HwndDomWindowDescriptor): boolean;
	syncDestroy(hwnd: number): void;
	syncText(hwnd: number, text: string): void;
	syncBounds(hwnd: number, x: number, y: number, width: number, height: number, visible?: boolean): void;
	syncVisibility(hwnd: number, visible: boolean): void;
	syncEnabled(hwnd: number, enabled: boolean): void;
	syncCheck(hwnd: number, checkedState: number): void;
	syncProgress(hwnd: number, pos: number, min: number, max: number): void;
	syncListItems?(hwnd: number, items: string[], selectedIndex?: number): void;
	syncInvalidate(win: HwndDomWindowDescriptor): void;
	recordSuppressedPaint(hwnd: number): void;
	recordSkippedFramebufferEmit(hwnd: number): void;
	has(hwnd: number): boolean;
}

export interface HwndDomRecord {
	hwnd: number;
	parentHwnd: number;
	controlId: number;
	kind: HwndDomKind;
	className: string;
	style: number;
	element: HTMLElement;
	clientContainer: HTMLElement;
	titleEl?: HTMLElement;
	inputEl?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
	labelEl?: HTMLElement;
	progressFillEl?: HTMLElement;
	checkedState: number;
	progressMin: number;
	progressMax: number;
	progressPos: number;
	cleanup: Array<() => void>;
}

// Win32 message & notification constants
export const HDOM_WM_SETFOCUS = 0x0007;
export const HDOM_WM_COMMAND = 0x0111;
export const HDOM_WM_LBUTTONDOWN = 0x0201;
export const HDOM_WM_LBUTTONUP = 0x0202;

export const HDOM_BN_CLICKED = 0;
export const HDOM_EN_SETFOCUS = 0x0100;
export const HDOM_EN_CHANGE = 0x0300;
export const HDOM_LBN_SELCHANGE = 1;
export const HDOM_CBN_SELCHANGE = 1;

// Win32 control style bits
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

const SS_TYPEMASK = 0x001f;
const SS_CENTER = 0x0001;
const SS_RIGHT = 0x0002;
const SS_OWNERDRAW = 0x000d;

const ES_MULTILINE = 0x0004;
const ES_PASSWORD = 0x0020;
const ES_READONLY = 0x0800;

const LBS_OWNERDRAWFIXED = 0x0010;
const LBS_OWNERDRAWVARIABLE = 0x0020;
const CBS_OWNERDRAWFIXED = 0x0010;
const CBS_OWNERDRAWVARIABLE = 0x0020;
const LVS_OWNERDRAWFIXED = 0x0400;

const WS_CHILD = 0x4000_0000;

const STANDARD_DOM_CLASSES = new Set([
	'button',
	'static',
	'edit',
	'richedit',
	'richedit20a',
	'richedit20w',
	'richedit50w',
	'msftedit',
	'listbox',
	'combobox',
	'msctls_progress32',
	'#32768',
	'menu',
	'tooltips_class32',
	'shell_traywnd',
	'start',
	'traynotifywnd',
]);

export function resolveEraFamily(era: HwndDomEra): HwndDomEraFamily {
	switch (era) {
		case 'win31':
			return 'win31';
		case 'winxp':
			return 'luna';
		case 'win7':
			return 'aero';
		case 'win81':
			return 'metro';
		case 'win10':
			return 'fluent';
		case 'win11':
			return 'mica';
		default:
			return 'classic';
	}
}

export function getEraSystemMetrics(era: HwndDomEra): HwndDomSystemMetrics {
	const family = resolveEraFamily(era);
	switch (family) {
		case 'win31':
			return {
				era,
				family,
				taskbarHeight: 0,
				titlebarHeight: 18,
				captionButtonWidth: 18,
				captionMaxButtonWidth: 18,
				captionCloseWidth: 18,
				captionButtonHeight: 18,
				captionCloseGap: 0,
				scrollbarWidth: 16,
				menubarHeight: 19,
				menuSelectionBg: '#000080',
				menuSelectionFg: '#ffffff',
				fontFamily: '"System", "MS Sans Serif", sans-serif',
				fontSize: 11,
				checkboxSize: 13,
				checkboxGap: 6,
				menuRowHeight: 16,
				menuCheckGutter: 18,
				progressHeight: 15,
				controlRadius: 0,
				windowRadius: 0,
			};
		case 'luna':
			return {
				era,
				family,
				taskbarHeight: 30,
				titlebarHeight: 26,
				captionButtonWidth: 21,
				captionMaxButtonWidth: 21,
				captionCloseWidth: 21,
				captionButtonHeight: 21,
				captionCloseGap: 2,
				scrollbarWidth: 17,
				menubarHeight: 20,
				menuSelectionBg: '#316ac5',
				menuSelectionFg: '#ffffff',
				fontFamily: 'Tahoma, "MS Sans Serif", sans-serif',
				fontSize: 11,
				checkboxSize: 13,
				checkboxGap: 6,
				menuRowHeight: 16,
				menuCheckGutter: 18,
				progressHeight: 15,
				controlRadius: 3,
				windowRadius: 6,
			};
		case 'aero':
			return {
				era,
				family,
				taskbarHeight: 40,
				titlebarHeight: 28,
				captionButtonWidth: 29,
				captionMaxButtonWidth: 27,
				captionCloseWidth: 49,
				captionButtonHeight: 20,
				captionCloseGap: 0,
				scrollbarWidth: 17,
				menubarHeight: 20,
				menuSelectionBg: '#3399ff',
				menuSelectionFg: '#ffffff',
				fontFamily: '"Segoe UI", Tahoma, sans-serif',
				fontSize: 12,
				checkboxSize: 13,
				checkboxGap: 6,
				menuRowHeight: 22,
				menuCheckGutter: 18,
				progressHeight: 17,
				controlRadius: 3,
				windowRadius: 6,
			};
		case 'metro':
			return {
				era,
				family,
				taskbarHeight: 40,
				titlebarHeight: 28,
				captionButtonWidth: 45,
				captionMaxButtonWidth: 45,
				captionCloseWidth: 45,
				captionButtonHeight: 26,
				captionCloseGap: 0,
				scrollbarWidth: 17,
				menubarHeight: 22,
				menuSelectionBg: '#0078d7',
				menuSelectionFg: '#ffffff',
				fontFamily: '"Segoe UI", Tahoma, sans-serif',
				fontSize: 12,
				checkboxSize: 13,
				checkboxGap: 6,
				menuRowHeight: 22,
				menuCheckGutter: 18,
				progressHeight: 17,
				controlRadius: 0,
				windowRadius: 0,
			};
		case 'fluent':
			return {
				era,
				family,
				taskbarHeight: 40,
				titlebarHeight: 30,
				captionButtonWidth: 46,
				captionMaxButtonWidth: 46,
				captionCloseWidth: 46,
				captionButtonHeight: 32,
				captionCloseGap: 0,
				scrollbarWidth: 17,
				menubarHeight: 22,
				menuSelectionBg: '#0078d7',
				menuSelectionFg: '#ffffff',
				fontFamily: '"Segoe UI", Tahoma, sans-serif',
				fontSize: 12,
				checkboxSize: 13,
				checkboxGap: 6,
				menuRowHeight: 22,
				menuCheckGutter: 18,
				progressHeight: 17,
				controlRadius: 0,
				windowRadius: 0,
			};
		case 'mica':
			return {
				era,
				family,
				taskbarHeight: 48,
				titlebarHeight: 32,
				captionButtonWidth: 46,
				captionMaxButtonWidth: 46,
				captionCloseWidth: 46,
				captionButtonHeight: 32,
				captionCloseGap: 0,
				scrollbarWidth: 12,
				menubarHeight: 26,
				menuSelectionBg: 'rgba(0, 0, 0, 0.04)',
				menuSelectionFg: '#1a1a1a',
				fontFamily: '"Segoe UI Variable", "Segoe UI", sans-serif',
				fontSize: 12,
				checkboxSize: 13,
				checkboxGap: 6,
				menuRowHeight: 22,
				menuCheckGutter: 18,
				progressHeight: 17,
				controlRadius: 4,
				windowRadius: 8,
			};
		default: {
			const isWin2k = era === 'win2k';
			return {
				era,
				family,
				taskbarHeight: 28,
				titlebarHeight: 18,
				captionButtonWidth: 16,
				captionMaxButtonWidth: 16,
				captionCloseWidth: 16,
				captionButtonHeight: 14,
				captionCloseGap: 2,
				scrollbarWidth: 16,
				menubarHeight: 19,
				menuSelectionBg: isWin2k ? '#0a246a' : '#000080',
				menuSelectionFg: '#ffffff',
				fontFamily: isWin2k ? 'Tahoma, "MS Sans Serif", sans-serif' : '"MS Sans Serif", Tahoma, sans-serif',
				fontSize: 11,
				checkboxSize: 13,
				checkboxGap: 6,
				menuRowHeight: 16,
				menuCheckGutter: 18,
				progressHeight: 15,
				controlRadius: 0,
				windowRadius: 0,
			};
		}
	}
}

export function snapPixel(value: number): number {
	return Number.isFinite(value) ? Math.round(value) : 0;
}

export function isOwnerDrawStyle(className: string, style: number): boolean {
	const cls = className.toLowerCase();
	if (cls === 'button') return (style & BS_TYPEMASK) === BS_OWNERDRAW;
	if (cls === 'static') return (style & SS_TYPEMASK) === SS_OWNERDRAW;
	if (cls === 'listbox') return (style & (LBS_OWNERDRAWFIXED | LBS_OWNERDRAWVARIABLE)) !== 0;
	if (cls === 'combobox') return (style & (CBS_OWNERDRAWFIXED | CBS_OWNERDRAWVARIABLE)) !== 0;
	if (cls === 'syslistview32') return (style & LVS_OWNERDRAWFIXED) !== 0;
	return false;
}

export function isHwndDomEligible(
	win: Pick<HwndDomWindowDescriptor, 'className' | 'style' | 'parentHwnd'>,
	mapTopLevelWindows = false,
): boolean {
	const cls = win.className.toLowerCase();
	if (isOwnerDrawStyle(cls, win.style)) return false;
	if (STANDARD_DOM_CLASSES.has(cls)) return true;
	if (mapTopLevelWindows && (cls === '#32770' || (win.parentHwnd === 0 && (win.style & WS_CHILD) === 0))) {
		return true;
	}
	return false;
}

export function resolveHwndDomKind(className: string, style: number): HwndDomKind {
	const cls = className.toLowerCase();
	if (cls === 'button') {
		const bs = style & BS_TYPEMASK;
		if (bs === BS_CHECKBOX || bs === BS_AUTOCHECKBOX || bs === BS_3STATE || bs === BS_AUTO3STATE) {
			return 'checkbox';
		}
		if (bs === BS_RADIOBUTTON || bs === BS_AUTORADIOBUTTON) {
			return 'radio';
		}
		if (bs === BS_GROUPBOX) {
			return 'groupbox';
		}
		return 'button';
	}
	if (cls === 'static') return 'static';
	if (cls === 'edit' || cls.startsWith('richedit') || cls === 'msftedit') {
		return (style & ES_MULTILINE) !== 0 ? 'textarea' : 'edit';
	}
	if (cls === 'listbox') return 'listbox';
	if (cls === 'combobox') return 'combobox';
	if (cls === 'msctls_progress32') return 'progress';
	if (cls === '#32768' || cls === 'menu') return 'menu';
	if (cls === 'tooltips_class32') return 'tooltip';
	if (cls === 'shell_traywnd' || cls === 'start' || cls === 'traynotifywnd') return 'taskbar';
	return 'window';
}

function stripAccelerator(text: string): string {
	return text.replace(/&([^&])/g, '$1').replace(/&&/g, '&');
}

function packCoords(x: number, y: number): number {
	return (((y & 0xffff) << 16) | (x & 0xffff)) >>> 0;
}

export class HwndDomBridge implements HwndDomBridgeLike {
	private readonly doc: Document;
	private readonly hostEl: HTMLElement;
	private readonly layerEl: HTMLElement;
	private readonly records = new Map<number, HwndDomRecord>();
	private readonly mapTopLevelWindows: boolean;
	private era: HwndDomEra;
	private dispatchMessage?: (msg: HwndDomDispatchedMessage) => void;
	private onTextInput?: (hwnd: number, text: string) => void;
	private onCheckChange?: (hwnd: number, checkedState: number) => void;
	private onSelectionChange?: (hwnd: number, selectedIndex: number) => void;
	private onFocusChange?: (hwnd: number) => void;

	private suppressedPaintCount = 0;
	private skippedFramebufferEmits = 0;
	private domMutations = 0;
	private dispatchedEvents = 0;

	constructor(hostEl: HTMLElement, options: HwndDomBridgeOptions = {}) {
		this.hostEl = hostEl;
		this.doc = hostEl.ownerDocument ?? document;
		this.era = options.era ?? 'winxp';
		this.mapTopLevelWindows = options.mapTopLevelWindows ?? false;
		this.dispatchMessage = options.dispatchMessage;
		this.onTextInput = options.onTextInput;
		this.onCheckChange = options.onCheckChange;
		this.onSelectionChange = options.onSelectionChange;
		this.onFocusChange = options.onFocusChange;

		this.layerEl = this.doc.createElement('div');
		this.layerEl.className = 'w32-hdom-layer';
		this.applyEraAttributes(this.era);
		this.hostEl.appendChild(this.layerEl);
	}

	getLayerElement(): HTMLElement {
		return this.layerEl;
	}

	getEra(): HwndDomEra {
		return this.era;
	}

	setEra(era: HwndDomEra): void {
		this.era = era;
		this.applyEraAttributes(era);
		this.domMutations++;
	}

	private applyEraAttributes(era: HwndDomEra): void {
		const metrics = getEraSystemMetrics(era);
		this.layerEl.setAttribute('data-era', era);
		this.layerEl.setAttribute('data-era-family', metrics.family);
		this.layerEl.style.setProperty('--hdom-taskbar-h', `${metrics.taskbarHeight}px`);
		this.layerEl.style.setProperty('--hdom-titlebar-h', `${metrics.titlebarHeight}px`);
		this.layerEl.style.setProperty('--hdom-caption-btn-w', `${metrics.captionButtonWidth}px`);
		this.layerEl.style.setProperty('--hdom-caption-max-w', `${metrics.captionMaxButtonWidth}px`);
		this.layerEl.style.setProperty('--hdom-caption-close-w', `${metrics.captionCloseWidth}px`);
		this.layerEl.style.setProperty('--hdom-caption-btn-h', `${metrics.captionButtonHeight}px`);
		this.layerEl.style.setProperty('--hdom-caption-close-gap', `${metrics.captionCloseGap}px`);
		this.layerEl.style.setProperty('--hdom-scrollbar-w', `${metrics.scrollbarWidth}px`);
		this.layerEl.style.setProperty('--hdom-menubar-h', `${metrics.menubarHeight}px`);
		this.layerEl.style.setProperty('--hdom-menu-sel-bg', metrics.menuSelectionBg);
		this.layerEl.style.setProperty('--hdom-menu-sel-fg', metrics.menuSelectionFg);
		this.layerEl.style.setProperty('--hdom-menu-row-h', `${metrics.menuRowHeight}px`);
		this.layerEl.style.setProperty('--hdom-progress-h', `${metrics.progressHeight}px`);
	}

	setCallbacks(callbacks: Pick<HwndDomBridgeOptions, 'dispatchMessage' | 'onTextInput' | 'onCheckChange' | 'onSelectionChange' | 'onFocusChange'>): void {
		if (callbacks.dispatchMessage !== undefined) this.dispatchMessage = callbacks.dispatchMessage;
		if (callbacks.onTextInput !== undefined) this.onTextInput = callbacks.onTextInput;
		if (callbacks.onCheckChange !== undefined) this.onCheckChange = callbacks.onCheckChange;
		if (callbacks.onSelectionChange !== undefined) this.onSelectionChange = callbacks.onSelectionChange;
		if (callbacks.onFocusChange !== undefined) this.onFocusChange = callbacks.onFocusChange;
	}

	isEligible(win: HwndDomWindowDescriptor): boolean {
		return isHwndDomEligible(win, this.mapTopLevelWindows);
	}

	has(hwnd: number): boolean {
		return this.records.has(hwnd);
	}

	getRecord(hwnd: number): HwndDomRecord | undefined {
		return this.records.get(hwnd);
	}

	getElement(hwnd: number): HTMLElement | undefined {
		return this.records.get(hwnd)?.element;
	}

	getStats(): HwndDomStats {
		return {
			mappedCount: this.records.size,
			suppressedPaintCount: this.suppressedPaintCount,
			skippedFramebufferEmits: this.skippedFramebufferEmits,
			domMutations: this.domMutations,
			dispatchedEvents: this.dispatchedEvents,
		};
	}

	recordSuppressedPaint(_hwnd: number): void {
		this.suppressedPaintCount++;
	}

	recordSkippedFramebufferEmit(_hwnd: number): void {
		this.skippedFramebufferEmits++;
	}

	syncCreate(win: HwndDomWindowDescriptor): boolean {
		if (!this.isEligible(win)) return false;
		if (this.records.has(win.hwnd)) {
			this.syncBounds(win.hwnd, win.x, win.y, win.width, win.height, win.visible);
			this.syncText(win.hwnd, win.text);
			this.syncEnabled(win.hwnd, win.enabled);
			return true;
		}

		const kind = resolveHwndDomKind(win.className, win.style);
		const record = this.buildRecord(win, kind);
		this.records.set(win.hwnd, record);

		this.applyBounds(record.element, win.x, win.y, win.width, win.height);
		this.applyVisibility(record.element, win.visible);
		this.applyEnabled(record, win.enabled);
		if (win.checkedState !== undefined && (kind === 'checkbox' || kind === 'radio')) {
			this.applyCheck(record, win.checkedState);
		}
		if (win.progress && kind === 'progress') {
			this.applyProgress(record, win.progress.pos, win.progress.min, win.progress.max);
		}
		if (win.listItems && (kind === 'listbox' || kind === 'combobox')) {
			this.syncListItems(win.hwnd, win.listItems, win.selectedIndex);
		}

		const parentRecord = win.parentHwnd !== 0 ? this.records.get(win.parentHwnd) : undefined;
		const mountTarget = parentRecord ? parentRecord.clientContainer : this.layerEl;
		mountTarget.appendChild(record.element);
		this.domMutations++;
		return true;
	}

	syncDestroy(hwnd: number): void {
		const record = this.records.get(hwnd);
		if (!record) return;
		for (const off of record.cleanup) {
			off();
		}
		record.cleanup.length = 0;
		record.element.remove();
		this.records.delete(hwnd);
		this.domMutations++;
	}

	syncText(hwnd: number, text: string): void {
		const record = this.records.get(hwnd);
		if (!record) return;
		const display = stripAccelerator(text);
		if (record.kind === 'edit' || record.kind === 'textarea') {
			const input = record.inputEl as HTMLInputElement | HTMLTextAreaElement | undefined;
			if (input && input.value !== text) {
				input.value = text;
				this.domMutations++;
			}
			return;
		}
		if (record.kind === 'checkbox' || record.kind === 'radio' || record.kind === 'groupbox') {
			if (record.labelEl && record.labelEl.textContent !== display) {
				record.labelEl.textContent = display;
				this.domMutations++;
			}
			return;
		}
		if (record.kind === 'window') {
			if (record.titleEl && record.titleEl.textContent !== display) {
				record.titleEl.textContent = display;
				this.domMutations++;
			}
			return;
		}
		if (record.element.textContent !== display) {
			record.element.textContent = display;
			this.domMutations++;
		}
	}

	syncBounds(hwnd: number, x: number, y: number, width: number, height: number, visible?: boolean): void {
		const record = this.records.get(hwnd);
		if (!record) return;
		this.applyBounds(record.element, x, y, width, height);
		if (visible !== undefined) {
			this.applyVisibility(record.element, visible);
		}
		this.domMutations++;
	}

	syncVisibility(hwnd: number, visible: boolean): void {
		const record = this.records.get(hwnd);
		if (!record) return;
		this.applyVisibility(record.element, visible);
		this.domMutations++;
	}

	syncEnabled(hwnd: number, enabled: boolean): void {
		const record = this.records.get(hwnd);
		if (!record) return;
		this.applyEnabled(record, enabled);
		this.domMutations++;
	}

	syncCheck(hwnd: number, checkedState: number): void {
		const record = this.records.get(hwnd);
		if (!record) return;
		this.applyCheck(record, checkedState);
		this.domMutations++;
	}

	syncProgress(hwnd: number, pos: number, min: number, max: number): void {
		const record = this.records.get(hwnd);
		if (!record) return;
		this.applyProgress(record, pos, min, max);
		this.domMutations++;
	}

	syncListItems(hwnd: number, items: string[], selectedIndex = -1): void {
		const record = this.records.get(hwnd);
		if (!record || (record.kind !== 'listbox' && record.kind !== 'combobox')) return;
		const select = record.inputEl as HTMLSelectElement | undefined;
		if (!select) return;
		select.textContent = '';
		for (let i = 0; i < items.length; i++) {
			const opt = this.doc.createElement('option');
			opt.value = String(i);
			opt.textContent = items[i];
			if (i === selectedIndex) opt.selected = true;
			select.appendChild(opt);
		}
		select.selectedIndex = selectedIndex;
		this.domMutations++;
	}

	setMenuItems(
		hwnd: number,
		items: Array<{ id: number; label: string; disabled?: boolean; checked?: boolean; separator?: boolean }>,
	): void {
		const record = this.records.get(hwnd);
		if (!record || record.kind !== 'menu') return;
		record.element.textContent = '';
		for (const item of items) {
			if (item.separator) {
				const sep = this.doc.createElement('div');
				sep.className = 'w32-hdom-menusep';
				sep.setAttribute('role', 'separator');
				record.element.appendChild(sep);
				continue;
			}
			const btn = this.doc.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-hdom-menuitem';
			btn.setAttribute('role', 'menuitem');
			btn.setAttribute('data-menu-id', String(item.id));
			const checkSpan = this.doc.createElement('span');
			checkSpan.className = 'w32-hdom-menuitem-check';
			checkSpan.textContent = item.checked ? '\u2713' : '';
			const labelSpan = this.doc.createElement('span');
			labelSpan.className = 'w32-hdom-menuitem-label';
			labelSpan.textContent = stripAccelerator(item.label);
			btn.append(checkSpan, labelSpan);
			if (item.disabled) btn.disabled = true;
			const onClick = (): void => {
				if (item.disabled) return;
				const target = record.parentHwnd !== 0 ? record.parentHwnd : record.hwnd;
				this.emitMessage(target, HDOM_WM_COMMAND, item.id & 0xffff, 0);
			};
			btn.addEventListener('click', onClick);
			record.cleanup.push(() => btn.removeEventListener('click', onClick));
			record.element.appendChild(btn);
		}
		this.domMutations++;
	}

	syncInvalidate(win: HwndDomWindowDescriptor): void {
		const record = this.records.get(win.hwnd);
		if (!record) return;
		this.applyBounds(record.element, win.x, win.y, win.width, win.height);
		this.applyVisibility(record.element, win.visible);
		this.applyEnabled(record, win.enabled);
		if (win.progress && record.kind === 'progress') {
			this.applyProgress(record, win.progress.pos, win.progress.min, win.progress.max);
		}
	}

	dispose(): void {
		for (const hwnd of [...this.records.keys()]) {
			this.syncDestroy(hwnd);
		}
		this.layerEl.remove();
	}

	private buildRecord(win: HwndDomWindowDescriptor, kind: HwndDomKind): HwndDomRecord {
		const cleanup: Array<() => void> = [];
		let element: HTMLElement;
		let clientContainer: HTMLElement;
		let titleEl: HTMLElement | undefined;
		let inputEl: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined;
		let labelEl: HTMLElement | undefined;
		let progressFillEl: HTMLElement | undefined;
		const display = stripAccelerator(win.text);

		switch (kind) {
			case 'button': {
				const btn = this.doc.createElement('button');
				btn.type = 'button';
				const isDefault = (win.style & BS_TYPEMASK) === BS_DEFPUSHBUTTON;
				btn.className = isDefault ? 'w32-hdom-node w32-hdom-button w32-hdom-button--default' : 'w32-hdom-node w32-hdom-button';
				if (isDefault) btn.setAttribute('data-default', 'true');
				btn.textContent = display;
				element = btn;
				clientContainer = btn;
				break;
			}
			case 'checkbox':
			case 'radio': {
				const wrap = this.doc.createElement('label');
				wrap.className = `w32-hdom-node ${kind === 'checkbox' ? 'w32-hdom-check' : 'w32-hdom-radio'}`;
				const inp = this.doc.createElement('input');
				inp.type = kind;
				if (kind === 'radio') {
					inp.name = `w32-hdom-radio-${win.parentHwnd}`;
				}
				const span = this.doc.createElement('span');
				span.textContent = display;
				wrap.append(inp, span);
				element = wrap;
				clientContainer = wrap;
				inputEl = inp;
				labelEl = span;
				break;
			}
			case 'groupbox': {
				const fs = this.doc.createElement('fieldset');
				fs.className = 'w32-hdom-node w32-hdom-groupbox';
				const legend = this.doc.createElement('legend');
				legend.textContent = display;
				fs.appendChild(legend);
				element = fs;
				clientContainer = fs;
				labelEl = legend;
				break;
			}
			case 'static': {
				const div = this.doc.createElement('div');
				div.className = 'w32-hdom-node w32-hdom-static';
				div.setAttribute('role', 'note');
				div.textContent = display;
				const align = win.style & SS_TYPEMASK;
				if (align === SS_CENTER) div.style.justifyContent = 'center';
				else if (align === SS_RIGHT) div.style.justifyContent = 'flex-end';
				element = div;
				clientContainer = div;
				break;
			}
			case 'edit': {
				const inp = this.doc.createElement('input');
				inp.type = (win.style & ES_PASSWORD) !== 0 ? 'password' : 'text';
				inp.className = 'w32-hdom-node w32-hdom-edit';
				inp.value = win.text;
				if ((win.style & ES_READONLY) !== 0) inp.readOnly = true;
				element = inp;
				clientContainer = inp;
				inputEl = inp;
				break;
			}
			case 'textarea': {
				const ta = this.doc.createElement('textarea');
				ta.className = 'w32-hdom-node w32-hdom-edit';
				ta.value = win.text;
				if ((win.style & ES_READONLY) !== 0) ta.readOnly = true;
				element = ta;
				clientContainer = ta;
				inputEl = ta;
				break;
			}
			case 'listbox':
			case 'combobox': {
				const sel = this.doc.createElement('select');
				sel.className = `w32-hdom-node ${kind === 'listbox' ? 'w32-hdom-listbox' : 'w32-hdom-combobox'}`;
				if (kind === 'listbox') {
					sel.multiple = true;
					sel.size = Math.max(2, Math.floor(win.height / 16));
				}
				element = sel;
				clientContainer = sel;
				inputEl = sel;
				break;
			}
			case 'progress': {
				const bar = this.doc.createElement('div');
				bar.className = 'w32-hdom-node w32-hdom-progress';
				bar.setAttribute('role', 'progressbar');
				bar.setAttribute('aria-valuemin', '0');
				bar.setAttribute('aria-valuemax', '100');
				bar.setAttribute('aria-valuenow', '0');
				const fill = this.doc.createElement('div');
				fill.className = 'w32-hdom-progress-fill';
				bar.appendChild(fill);
				element = bar;
				clientContainer = bar;
				progressFillEl = fill;
				break;
			}
			case 'menu': {
				const menu = this.doc.createElement('div');
				menu.className = 'w32-hdom-node w32-hdom-menu';
				menu.setAttribute('role', 'menu');
				element = menu;
				clientContainer = menu;
				break;
			}
			case 'tooltip': {
				const tip = this.doc.createElement('div');
				tip.className = 'w32-hdom-node w32-hdom-tooltip';
				tip.setAttribute('role', 'tooltip');
				tip.textContent = display;
				element = tip;
				clientContainer = tip;
				break;
			}
			case 'taskbar': {
				const bar = this.doc.createElement('div');
				bar.className = 'w32-hdom-node w32-hdom-taskbar';
				bar.textContent = display;
				element = bar;
				clientContainer = bar;
				break;
			}
			default: {
				const frame = this.doc.createElement('div');
				frame.className = 'w32-hdom-node w32-hdom-window';
				frame.setAttribute('role', win.className.toLowerCase() === '#32770' ? 'dialog' : 'region');
				const tb = this.doc.createElement('div');
				tb.className = 'w32-hdom-window-titlebar';
				tb.textContent = display;
				const client = this.doc.createElement('div');
				client.className = 'w32-hdom-window-client';
				frame.append(tb, client);
				element = frame;
				clientContainer = client;
				titleEl = tb;
				break;
			}
		}

		element.setAttribute('data-hwnd', String(win.hwnd));
		element.setAttribute('data-hwnd-kind', kind);
		element.setAttribute('data-win32-class', win.className);
		if (win.controlId !== 0) {
			element.setAttribute('data-control-id', String(win.controlId));
		}

		const record: HwndDomRecord = {
			hwnd: win.hwnd,
			parentHwnd: win.parentHwnd,
			controlId: win.controlId,
			kind,
			className: win.className,
			style: win.style,
			element,
			clientContainer,
			titleEl,
			inputEl,
			labelEl,
			progressFillEl,
			checkedState: win.checkedState ?? 0,
			progressMin: win.progress?.min ?? 0,
			progressMax: win.progress?.max ?? 100,
			progressPos: win.progress?.pos ?? 0,
			cleanup,
		};

		this.wireDomEvents(record);
		return record;
	}

	private wireDomEvents(record: HwndDomRecord): void {
		const targetParent = (): number => (record.parentHwnd !== 0 ? record.parentHwnd : record.hwnd);

		const onPointerDown = (ev: Event): void => {
			const mouseEv = ev as MouseEvent;
			const x = Math.round(mouseEv.offsetX ?? 0);
			const y = Math.round(mouseEv.offsetY ?? 0);
			this.emitMessage(record.hwnd, HDOM_WM_LBUTTONDOWN, 0x0001 /* MK_LBUTTON */, packCoords(x, y));
		};
		const onPointerUp = (ev: Event): void => {
			const mouseEv = ev as MouseEvent;
			const x = Math.round(mouseEv.offsetX ?? 0);
			const y = Math.round(mouseEv.offsetY ?? 0);
			this.emitMessage(record.hwnd, HDOM_WM_LBUTTONUP, 0, packCoords(x, y));
		};
		const onFocus = (): void => {
			this.onFocusChange?.(record.hwnd);
			this.emitMessage(record.hwnd, HDOM_WM_SETFOCUS, 0, 0);
			if (record.kind === 'edit' || record.kind === 'textarea') {
				const wp = ((HDOM_EN_SETFOCUS << 16) | (record.controlId & 0xffff)) >>> 0;
				this.emitMessage(targetParent(), HDOM_WM_COMMAND, wp, record.hwnd);
			}
		};

		record.element.addEventListener('mousedown', onPointerDown);
		record.element.addEventListener('mouseup', onPointerUp);
		record.cleanup.push(() => {
			record.element.removeEventListener('mousedown', onPointerDown);
			record.element.removeEventListener('mouseup', onPointerUp);
		});

		const focusTarget = record.inputEl ?? record.element;
		focusTarget.addEventListener('focus', onFocus);
		record.cleanup.push(() => focusTarget.removeEventListener('focus', onFocus));

		if (record.kind === 'button') {
			const onClick = (): void => {
				const wp = ((HDOM_BN_CLICKED << 16) | (record.controlId & 0xffff)) >>> 0;
				this.emitMessage(targetParent(), HDOM_WM_COMMAND, wp, record.hwnd);
			};
			record.element.addEventListener('click', onClick);
			record.cleanup.push(() => record.element.removeEventListener('click', onClick));
		} else if (record.kind === 'checkbox' || record.kind === 'radio') {
			const inp = record.inputEl as HTMLInputElement;
			const onChange = (): void => {
				const nextState = inp.checked ? 1 : 0;
				record.checkedState = nextState;
				record.element.setAttribute('data-checked', String(nextState));
				this.onCheckChange?.(record.hwnd, nextState);
				const wp = ((HDOM_BN_CLICKED << 16) | (record.controlId & 0xffff)) >>> 0;
				this.emitMessage(targetParent(), HDOM_WM_COMMAND, wp, record.hwnd);
			};
			inp.addEventListener('change', onChange);
			record.cleanup.push(() => inp.removeEventListener('change', onChange));
		} else if (record.kind === 'edit' || record.kind === 'textarea') {
			const inp = record.inputEl as HTMLInputElement | HTMLTextAreaElement;
			const onInput = (): void => {
				this.onTextInput?.(record.hwnd, inp.value);
				const wp = ((HDOM_EN_CHANGE << 16) | (record.controlId & 0xffff)) >>> 0;
				this.emitMessage(targetParent(), HDOM_WM_COMMAND, wp, record.hwnd);
			};
			inp.addEventListener('input', onInput);
			record.cleanup.push(() => inp.removeEventListener('input', onInput));
		} else if (record.kind === 'listbox' || record.kind === 'combobox') {
			const sel = record.inputEl as HTMLSelectElement;
			const onChange = (): void => {
				const idx = sel.selectedIndex;
				this.onSelectionChange?.(record.hwnd, idx);
				const code = record.kind === 'listbox' ? HDOM_LBN_SELCHANGE : HDOM_CBN_SELCHANGE;
				const wp = ((code << 16) | (record.controlId & 0xffff)) >>> 0;
				this.emitMessage(targetParent(), HDOM_WM_COMMAND, wp, record.hwnd);
			};
			sel.addEventListener('change', onChange);
			record.cleanup.push(() => sel.removeEventListener('change', onChange));
		}
	}

	private emitMessage(hwnd: number, message: number, wParam: number, lParam: number): void {
		this.dispatchedEvents++;
		this.dispatchMessage?.({
			hwnd,
			message,
			wParam: wParam >>> 0,
			lParam: lParam >>> 0,
		});
	}

	private applyBounds(el: HTMLElement, x: number, y: number, width: number, height: number): void {
		const rx = snapPixel(x);
		const ry = snapPixel(y);
		const rw = Math.max(0, snapPixel(width));
		const rh = Math.max(0, snapPixel(height));
		el.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
		el.style.width = `${rw}px`;
		el.style.height = `${rh}px`;
	}

	private applyVisibility(el: HTMLElement, visible: boolean): void {
		el.hidden = !visible;
		el.setAttribute('data-visible', visible ? 'true' : 'false');
	}

	private applyEnabled(record: HwndDomRecord, enabled: boolean): void {
		record.element.setAttribute('data-disabled', enabled ? 'false' : 'true');
		record.element.setAttribute('aria-disabled', enabled ? 'false' : 'true');
		if (record.kind === 'button') {
			(record.element as HTMLButtonElement).disabled = !enabled;
		} else if (record.inputEl) {
			record.inputEl.disabled = !enabled;
		}
	}

	private applyCheck(record: HwndDomRecord, checkedState: number): void {
		record.checkedState = checkedState;
		record.element.setAttribute('data-checked', String(checkedState));
		if (record.inputEl && (record.kind === 'checkbox' || record.kind === 'radio')) {
			const inp = record.inputEl as HTMLInputElement;
			inp.checked = checkedState === 1;
			inp.indeterminate = checkedState === 2;
		}
	}

	private applyProgress(record: HwndDomRecord, pos: number, min: number, max: number): void {
		record.progressMin = min;
		record.progressMax = max;
		record.progressPos = pos;
		const span = Math.max(1, max - min);
		const ratio = Math.max(0, Math.min(1, (pos - min) / span));
		record.element.setAttribute('aria-valuemin', String(min));
		record.element.setAttribute('aria-valuemax', String(max));
		record.element.setAttribute('aria-valuenow', String(pos));
		if (record.progressFillEl) {
			record.progressFillEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
		}
	}
}
