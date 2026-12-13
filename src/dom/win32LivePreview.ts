// Near-native HTML/CSS Win32 live preview and pre-warmed handle bridge.
// Allocates real Win32 HWND, HDC, HMENU, and child control handles on frame 0
// so windows render immediately with crisp vector typography and interactive
// controls instead of pixelated static PNG snapshots or dead gray canvases.

import type { DesktopWindow } from './types';
import type { AppPreviewCatalogEntry } from '../nt/x86hle/appSnapshot';
import type {
	Win32CompatProfile,
	Win32WindowSnapshot,
	Win32WindowTreeSnapshot,
} from '../nt/x86hle/win32Hle';

export interface LivePreviewDomControl {
	cls: string;
	text: string;
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface LivePreviewDomSnapshot {
	menuItems?: string[];
	statusText?: string;
	consoleLines?: string[];
	clientW?: number;
	clientH?: number;
	hasPaintedSurface?: boolean;
	controls?: LivePreviewDomControl[];
}

export type AppPreviewCatalogEntryWithDom = AppPreviewCatalogEntry & {
	domPreview?: LivePreviewDomSnapshot;
};

export interface LiveWin32HandleRecord {
	hwnd: number;
	hdc: number;
	hmenu?: number;
	parentHwnd: number;
	controlId: number;
	className: string;
	text: string;
	element: HTMLElement;
	runtimeHwnd?: number;
}

export interface LiveWin32UserInputState {
	edited: boolean;
	text: string;
	activeTabTitle?: string;
	tabCount?: number;
}

export interface LiveWin32AdoptionResult {
	shouldDismiss: boolean;
	adoptedCount: number;
	preservedUserEdits: boolean;
}

export interface LiveWin32PreviewController {
	element: HTMLDivElement;
	handles: LiveWin32HandleTable;
	archetype: Win32PreviewArchetype;
	dismiss: (force?: boolean) => void;
	isDismissed: () => boolean;
	hasUserEdits: () => boolean;
	getUserInputState: () => LiveWin32UserInputState;
	hydrateFromCatalogEntry: (entry: AppPreviewCatalogEntry, isLate: boolean) => void;
	adoptWindowTree: (
		tree: Win32WindowTreeSnapshot,
		options?: {
			syncEditText?: (runtimeHwnd: number, text: string) => void;
		},
	) => LiveWin32AdoptionResult;
	shouldDismissOnFramebuffer: (
		hwnd: number,
		width: number,
		height: number,
		rgba: Uint8ClampedArray | ArrayBuffer,
	) => boolean;
}

export type Win32PreviewArchetype =
	| 'notepadpp'
	| 'notepad'
	| 'wordpad'
	| 'console'
	| 'explorer'
	| 'taskmgr'
	| 'calc'
	| 'paint'
	| 'generic';

const LIVE_PREVIEW_STYLE_ID = 'vo-win32-live-preview-styles';

function formatHandleHex(handle: number): string {
	return `0x${(handle >>> 0).toString(16).padStart(8, '0')}`;
}

export function getWin32LiveDpr(): number {
	if (typeof window === 'undefined' || !Number.isFinite(window.devicePixelRatio)) {
		return 1;
	}
	return Math.min(Math.max(window.devicePixelRatio, 1), 3);
}

// Configure a canvas for crisp HiDPI rendering using devicePixelRatio.
export function configureCrispCanvas(
	canvas: HTMLCanvasElement,
	cssWidth: number,
	cssHeight: number,
): { ctx: CanvasRenderingContext2D | null; dpr: number; backingW: number; backingH: number } {
	const dpr = getWin32LiveDpr();
	const safeW = Math.max(1, cssWidth);
	const safeH = Math.max(1, cssHeight);
	const backingW = Math.max(1, Math.round(safeW * dpr));
	const backingH = Math.max(1, Math.round(safeH * dpr));
	if (canvas.width !== backingW) canvas.width = backingW;
	if (canvas.height !== backingH) canvas.height = backingH;
	canvas.style.imageRendering = 'auto';
	const ctx = canvas.getContext('2d');
	if (ctx) {
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
	}
	return { ctx, dpr, backingW, backingH };
}

// Fast sparse pixel probe to reject transparent or dead solid-color framebuffers
// (such as an uninitialized gray client rect) before replacing live HTML UI.
export function isFramebufferUsable(
	rgba: Uint8ClampedArray | ArrayBuffer,
	width: number,
	height: number,
): boolean {
	if (width < 8 || height < 8) return false;
	const bytes = rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba);
	const totalPixels = Math.min(width * height, Math.floor(bytes.byteLength / 4));
	if (totalPixels < 64) return false;

	const step = Math.max(1, Math.floor(totalPixels / 256));
	let visibleSamples = 0;
	let firstR = -1;
	let firstG = -1;
	let firstB = -1;
	let distinctBuckets = 0;
	const seen = new Set<number>();

	for (let p = 0; p < totalPixels; p += step) {
		const idx = p * 4;
		const a = bytes[idx + 3];
		if (a < 16) continue;
		visibleSamples++;
		const r = bytes[idx];
		const g = bytes[idx + 1];
		const b = bytes[idx + 2];
		if (firstR < 0) {
			firstR = r;
			firstG = g;
			firstB = b;
		}
		const bucket = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
		if (!seen.has(bucket)) {
			seen.add(bucket);
			distinctBuckets++;
			if (distinctBuckets >= 3) return true;
		}
	}

	if (visibleSamples === 0) return false;
	// A solid flat gray/black/beige fill has only 1 color bucket and indicates an unpainted surface.
	if (distinctBuckets <= 1) return false;
	return true;
}

export class LiveWin32HandleTable {
	private nextHwnd = 0x00010010;
	private nextHdc = 0x00020001;
	private nextHmenu = 0x00030001;
	private readonly records = new Map<number, LiveWin32HandleRecord>();
	private readonly runtimeMap = new Map<number, number>();
	private primaryHwnd = 0;
	private primaryHdc = 0;
	private primaryHmenu = 0;
	private userInputReader: (() => LiveWin32UserInputState) | null = null;

	allocate(options: {
		element: HTMLElement;
		className: string;
		text?: string;
		parentHwnd?: number;
		controlId?: number;
		withMenu?: boolean;
		isPrimary?: boolean;
	}): LiveWin32HandleRecord {
		const hwnd = this.nextHwnd;
		this.nextHwnd += 4;
		const hdc = this.nextHdc;
		this.nextHdc += 1;
		const hmenu = options.withMenu ? this.nextHmenu++ : undefined;
		const parentHwnd = options.parentHwnd ?? (options.isPrimary ? 0 : this.primaryHwnd);
		const controlId = options.controlId ?? 0;
		const text = options.text ?? '';

		const rec: LiveWin32HandleRecord = {
			hwnd,
			hdc,
			hmenu,
			parentHwnd,
			controlId,
			className: options.className,
			text,
			element: options.element,
		};

		options.element.dataset.hwnd = formatHandleHex(hwnd);
		options.element.dataset.hdc = formatHandleHex(hdc);
		options.element.dataset.controlId = String(controlId);
		options.element.dataset.winClass = options.className;
		if (hmenu !== undefined) {
			options.element.dataset.hmenu = formatHandleHex(hmenu);
		}

		this.records.set(hwnd, rec);
		if (options.isPrimary || this.primaryHwnd === 0) {
			this.primaryHwnd = hwnd;
			this.primaryHdc = hdc;
			if (hmenu !== undefined) this.primaryHmenu = hmenu;
		}
		if (hmenu !== undefined && this.primaryHmenu === 0) {
			this.primaryHmenu = hmenu;
		}
		return rec;
	}

	getPrimaryHwnd(): number {
		return this.primaryHwnd;
	}

	getPrimaryHdc(): number {
		return this.primaryHdc;
	}

	getPrimaryHmenu(): number {
		return this.primaryHmenu;
	}

	get(hwnd: number): LiveWin32HandleRecord | undefined {
		const direct = this.records.get(hwnd);
		if (direct) return direct;
		const mapped = this.runtimeMap.get(hwnd);
		return mapped !== undefined ? this.records.get(mapped) : undefined;
	}

	getByClass(className: string): LiveWin32HandleRecord | undefined {
		const target = className.trim().toLowerCase();
		for (const rec of this.records.values()) {
			if (rec.className.toLowerCase() === target) return rec;
		}
		return undefined;
	}

	getByControlId(controlId: number): LiveWin32HandleRecord | undefined {
		if (controlId <= 0) return undefined;
		for (const rec of this.records.values()) {
			if (rec.controlId === controlId) return rec;
		}
		return undefined;
	}

	getAll(): LiveWin32HandleRecord[] {
		return Array.from(this.records.values());
	}

	bindRuntimeHwnd(previewHwnd: number, runtimeHwnd: number): boolean {
		const rec = this.records.get(previewHwnd);
		if (!rec || runtimeHwnd <= 0) return false;
		rec.runtimeHwnd = runtimeHwnd;
		rec.element.dataset.runtimeHwnd = formatHandleHex(runtimeHwnd);
		this.runtimeMap.set(runtimeHwnd, previewHwnd);
		return true;
	}

	setText(hwnd: number, text: string): boolean {
		const rec = this.get(hwnd);
		if (!rec) return false;
		rec.text = text;
		if (rec.element instanceof HTMLTextAreaElement || rec.element instanceof HTMLInputElement) {
			rec.element.value = text;
		} else if (!rec.element.querySelector('textarea, input')) {
			rec.element.textContent = text;
		}
		return true;
	}

	getText(hwnd: number): string {
		const rec = this.get(hwnd);
		if (!rec) return '';
		if (rec.element instanceof HTMLTextAreaElement || rec.element instanceof HTMLInputElement) {
			return rec.element.value;
		}
		return rec.text;
	}

	setUserInputReader(reader: (() => LiveWin32UserInputState) | null): void {
		this.userInputReader = reader;
	}

	getUserInputState(): LiveWin32UserInputState {
		if (this.userInputReader) return this.userInputReader();
		return { edited: false, text: '' };
	}
}

function isModernProfile(profile?: Win32CompatProfile): boolean {
	return profile === 'win7' || profile === 'win81' || profile === 'win10' || profile === 'win11';
}

function surfaceBgForProfile(profile?: Win32CompatProfile): string {
	switch (profile) {
		case 'win11':
		case 'win10':
		case 'win81':
			return '#f3f3f3';
		case 'win7':
			return '#f0f0f0';
		case 'winxp':
			return '#ece9d8';
		default:
			return '#d4d0c8';
	}
}

function injectWin32LivePreviewStyles(): void {
	if (typeof document === 'undefined') return;
	if (document.getElementById(LIVE_PREVIEW_STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = LIVE_PREVIEW_STYLE_ID;
	style.textContent = `
.vo-w32-live {
	position: absolute;
	inset: 0;
	z-index: 20;
	display: flex;
	flex-direction: column;
	overflow: hidden;
	color: #000000;
	text-rendering: optimizeLegibility;
	-webkit-font-smoothing: antialiased;
	-moz-osx-font-smoothing: grayscale;
	box-sizing: border-box;
	user-select: none;
}
.vo-w32-live *, .vo-w32-live *::before, .vo-w32-live *::after {
	box-sizing: border-box;
}
.vo-w32-live-menubar {
	position: relative;
	display: flex;
	align-items: center;
	flex-wrap: nowrap;
	height: 22px;
	padding: 0 3px;
	border-bottom: 1px solid #aca899;
	flex-shrink: 0;
	gap: 1px;
	font-size: 12px;
	line-height: 20px;
}
.vo-w32-live-menu-item {
	position: relative;
	padding: 0 6px;
	height: 20px;
	line-height: 20px;
	border: 1px solid transparent;
	background: transparent;
	color: inherit;
	font: inherit;
	cursor: default;
	white-space: nowrap;
}
.vo-w32-live-menu-item:hover,
.vo-w32-live-menu-item[aria-expanded="true"] {
	background: #316ac5;
	color: #ffffff;
}
.vo-w32-live-menu-popup {
	position: absolute;
	left: 0;
	top: 100%;
	min-width: 168px;
	padding: 2px;
	background: #f5f5f5;
	color: #000000;
	border: 1px solid #808080;
	box-shadow: 2px 2px 6px rgba(0, 0, 0, 0.22);
	z-index: 60;
	display: flex;
	flex-direction: column;
}
.vo-w32-live-menu-action {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 16px;
	width: 100%;
	padding: 3px 10px;
	border: 0;
	background: transparent;
	color: #000000;
	font: inherit;
	font-size: 12px;
	text-align: left;
	cursor: default;
}
.vo-w32-live-menu-action:hover {
	background: #316ac5;
	color: #ffffff;
}
.vo-w32-live-menu-action-shortcut {
	opacity: 0.72;
	font-size: 11px;
}
.vo-w32-live-menu-sep {
	height: 1px;
	margin: 3px 4px;
	background: #c8c8c8;
}
.vo-w32-live-toolbar {
	display: flex;
	align-items: center;
	gap: 2px;
	height: 26px;
	padding: 2px 4px;
	border-bottom: 1px solid #b5b5b5;
	flex-shrink: 0;
}
.vo-w32-live-tb-btn {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 22px;
	height: 20px;
	padding: 0;
	border: 1px solid transparent;
	border-radius: 2px;
	background: transparent;
	color: #1f2937;
	cursor: pointer;
}
.vo-w32-live-tb-btn:hover {
	background: rgba(49, 106, 197, 0.14);
	border-color: #7da2ce;
}
.vo-w32-live-tb-btn:active {
	background: rgba(49, 106, 197, 0.24);
}
.vo-w32-live-tb-sep {
	width: 1px;
	height: 16px;
	margin: 0 3px;
	background: #b5b5b5;
}
.vo-w32-live-tabs {
	display: flex;
	align-items: flex-end;
	gap: 2px;
	height: 24px;
	padding: 2px 4px 0 4px;
	border-bottom: 1px solid #8c8c8c;
	flex-shrink: 0;
	overflow-x: auto;
	overflow-y: hidden;
}
.vo-w32-live-tab {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	height: 21px;
	padding: 0 8px;
	background: #e4e2dc;
	color: #222222;
	border: 1px solid #9a9a9a;
	border-bottom: 0;
	border-radius: 2px 2px 0 0;
	font-size: 11px;
	cursor: pointer;
	white-space: nowrap;
}
.vo-w32-live-tab.is-active {
	height: 22px;
	margin-bottom: -1px;
	background: #ffffff;
	color: #000000;
	border-top: 2px solid #e68b2c;
	font-weight: 600;
}
.vo-w32-live-tab-close {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 13px;
	height: 13px;
	border: 0;
	border-radius: 2px;
	background: transparent;
	color: #666666;
	font-size: 11px;
	line-height: 1;
	padding: 0;
	cursor: pointer;
}
.vo-w32-live-tab-close:hover {
	background: #d94a38;
	color: #ffffff;
}
.vo-w32-live-tab-add {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 20px;
	height: 19px;
	margin-bottom: 1px;
	border: 1px solid transparent;
	border-radius: 2px;
	background: transparent;
	color: #333333;
	font-size: 13px;
	font-weight: 600;
	cursor: pointer;
}
.vo-w32-live-tab-add:hover {
	background: rgba(0, 0, 0, 0.08);
	border-color: #a0a0a0;
}
.vo-w32-live-editor-wrap {
	flex: 1;
	min-height: 0;
	display: flex;
	background: #ffffff;
	overflow: hidden;
	border-top: 1px solid #808080;
}
.vo-w32-live-gutter {
	width: 44px;
	flex-shrink: 0;
	padding: 6px 6px 6px 2px;
	background: #e4e4e4;
	color: #606060;
	border-right: 1px solid #c8c8c8;
	font-family: "Consolas", "Cascadia Mono", "DejaVu Sans Mono", "Lucida Console", monospace;
	font-size: 13px;
	line-height: 19px;
	text-align: right;
	overflow: hidden;
	user-select: none;
	white-space: pre;
}
.vo-w32-live-textarea {
	flex: 1;
	min-width: 0;
	min-height: 0;
	width: 100%;
	height: 100%;
	margin: 0;
	padding: 6px 8px;
	border: 0;
	outline: none;
	resize: none;
	background: #ffffff;
	color: #000000;
	font-family: "Consolas", "Cascadia Mono", "DejaVu Sans Mono", "Lucida Console", monospace;
	font-size: 13px;
	line-height: 19px;
	tab-size: 4;
	user-select: text;
	white-space: pre;
	overflow: auto;
}
.vo-w32-live-textarea.is-wrap {
	white-space: pre-wrap;
	word-break: break-word;
}
.vo-w32-live-statusbar {
	display: flex;
	align-items: stretch;
	height: 21px;
	padding: 1px 4px;
	border-top: 1px solid #9c9c9c;
	flex-shrink: 0;
	font-size: 11px;
	line-height: 18px;
	gap: 4px;
	overflow: hidden;
}
.vo-w32-live-sb-part {
	padding: 0 6px;
	border-left: 1px solid #a0a0a0;
	border-top: 1px solid #a0a0a0;
	border-right: 1px solid #ffffff;
	border-bottom: 1px solid #ffffff;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.vo-w32-live-sb-part.is-flex {
	flex: 1;
	min-width: 60px;
}
.vo-w32-live-btn {
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #404040;
	border-bottom: 1px solid #404040;
	background: #e4e2dc;
	color: #000000;
	font: inherit;
	font-size: 12px;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.vo-w32-live-btn:active {
	border-top: 1px solid #404040;
	border-left: 1px solid #404040;
	border-right: 1px solid #ffffff;
	border-bottom: 1px solid #ffffff;
}
`;
	document.head.appendChild(style);
}

export function classifyWin32PreviewApp(
	candidates: readonly (string | undefined)[],
	domPreview?: LivePreviewDomSnapshot | null,
): Win32PreviewArchetype {
	if (domPreview?.consoleLines && domPreview.consoleLines.length > 0) {
		return 'console';
	}
	const joined = candidates
		.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
		.join(' ')
		.toLowerCase();

	if (/\b(notepad\+\+|notepadpp|vapp-notepadpp)\b/.test(joined)) return 'notepadpp';
	if (/\b(wordpad|write\.exe|vapp-wordpad)\b/.test(joined)) return 'wordpad';
	if (/\b(notepad|vapp-notepad|jasspa)\b/.test(joined)) return 'notepad';
	if (/\b(cmd|command\.com|powershell|pwsh|dos-shell|nethack)\b/.test(joined)) return 'console';
	if (/\b(taskmgr|task manager)\b/.test(joined)) return 'taskmgr';
	if (/\b(calc|win32calc|calculator)\b/.test(joined)) return 'calc';
	if (/\b(mspaint|pbrush|paint)\b/.test(joined)) return 'paint';
	if (/\b(explorer|winfile|file manager|everything|winrar)\b/.test(joined)) return 'explorer';

	if (
		domPreview?.controls &&
		domPreview.controls.length === 1 &&
		/edit|richedit|scintilla/i.test(domPreview.controls[0].cls)
	) {
		return 'notepad';
	}
	return 'generic';
}

interface MenuActionSpec {
	label: string;
	shortcut?: string;
	separator?: boolean;
	onSelect?: () => void;
}

interface MenuSpec {
	label: string;
	actions?: MenuActionSpec[];
}

function createInteractiveMenuBar(
	handles: LiveWin32HandleTable,
	parentHwnd: number,
	surfaceBg: string,
	menus: readonly MenuSpec[],
): { element: HTMLDivElement; closePopups: () => void } {
	const bar = document.createElement('div');
	bar.className = 'vo-w32-live-menubar';
	bar.style.background = surfaceBg;
	handles.allocate({
		element: bar,
		className: 'MenuBar',
		text: menus.map((m) => m.label).join(' '),
		parentHwnd,
		controlId: 100,
		withMenu: true,
	});

	let activePopup: HTMLDivElement | null = null;
	let activeTrigger: HTMLButtonElement | null = null;

	const closePopups = (): void => {
		if (activePopup) {
			activePopup.remove();
			activePopup = null;
		}
		if (activeTrigger) {
			activeTrigger.setAttribute('aria-expanded', 'false');
			activeTrigger = null;
		}
	};

	const openMenu = (trigger: HTMLButtonElement, spec: MenuSpec): void => {
		closePopups();
		if (!spec.actions || spec.actions.length === 0) return;
		const popup = document.createElement('div');
		popup.className = 'vo-w32-live-menu-popup';
		for (const action of spec.actions) {
			if (action.separator) {
				const sep = document.createElement('div');
				sep.className = 'vo-w32-live-menu-sep';
				popup.appendChild(sep);
				continue;
			}
			const row = document.createElement('button');
			row.type = 'button';
			row.className = 'vo-w32-live-menu-action';
			const textSpan = document.createElement('span');
			textSpan.textContent = action.label;
			row.appendChild(textSpan);
			if (action.shortcut) {
				const sc = document.createElement('span');
				sc.className = 'vo-w32-live-menu-action-shortcut';
				sc.textContent = action.shortcut;
				row.appendChild(sc);
			}
			row.addEventListener('click', (ev) => {
				ev.stopPropagation();
				closePopups();
				action.onSelect?.();
			});
			popup.appendChild(row);
		}
		trigger.setAttribute('aria-expanded', 'true');
		trigger.appendChild(popup);
		activePopup = popup;
		activeTrigger = trigger;
	};

	for (const spec of menus) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'vo-w32-live-menu-item';
		btn.textContent = spec.label.replace(/&/g, '');
		btn.setAttribute('aria-expanded', 'false');
		btn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (activeTrigger === btn) {
				closePopups();
			} else {
				openMenu(btn, spec);
			}
		});
		btn.addEventListener('mouseenter', () => {
			if (activeTrigger && activeTrigger !== btn) {
				openMenu(btn, spec);
			}
		});
		bar.appendChild(btn);
	}

	bar.addEventListener('pointerdown', (ev) => {
		ev.stopPropagation();
	});

	return { element: bar, closePopups };
}

function makeSvgIcon(pathData: string): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', '14');
	svg.setAttribute('height', '14');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.4');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', pathData);
	svg.appendChild(path);
	return svg;
}

function buildNotepadPlusPlusSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	surfaceBg: string;
	win: DesktopWindow;
	onLateTitle?: (title: string) => void;
}): {
	closePopups: () => void;
	setStatusText: (text: string) => void;
} {
	const { root, handles, primaryHwnd, surfaceBg, win, onLateTitle } = options;

	interface DocTab {
		id: number;
		title: string;
		content: string;
		dirty: boolean;
		cursor: number;
	}

	let nextTabNum = 1;
	const tabs: DocTab[] = [{ id: nextTabNum++, title: 'new 1', content: '', dirty: false, cursor: 0 }];
	let activeTabId = tabs[0].id;
	let wordWrap = false;
	let fontSizePx = 13;
	let userEdited = false;

	const getActiveTab = (): DocTab => tabs.find((t) => t.id === activeTabId) ?? tabs[0];

	const syncWindowTitle = (): void => {
		const tab = getActiveTab();
		const next = `${tab.dirty ? '*' : ''}${tab.title} - Notepad++`;
		win.setTitle(next);
		onLateTitle?.(next);
	};

	const editorWrap = document.createElement('div');
	editorWrap.className = 'vo-w32-live-editor-wrap';

	const gutter = document.createElement('div');
	gutter.className = 'vo-w32-live-gutter';
	gutter.textContent = '1';

	const textarea = document.createElement('textarea');
	textarea.className = 'vo-w32-live-textarea';
	textarea.spellcheck = false;
	textarea.setAttribute('aria-label', 'Notepad++ editor');
	handles.allocate({
		element: textarea,
		className: 'Scintilla',
		text: '',
		parentHwnd: primaryHwnd,
		controlId: 1001,
	});

	editorWrap.append(gutter, textarea);

	const statusBar = document.createElement('div');
	statusBar.className = 'vo-w32-live-statusbar';
	statusBar.style.background = surfaceBg;
	handles.allocate({
		element: statusBar,
		className: 'MSCTLS_STATUSBAR32',
		text: 'Normal text file',
		parentHwnd: primaryHwnd,
		controlId: 1002,
	});

	const sbLang = document.createElement('div');
	sbLang.className = 'vo-w32-live-sb-part is-flex';
	sbLang.textContent = 'Normal text file';

	const sbLen = document.createElement('div');
	sbLen.className = 'vo-w32-live-sb-part';
	sbLen.textContent = 'length : 0    lines : 1';

	const sbPos = document.createElement('div');
	sbPos.className = 'vo-w32-live-sb-part';
	sbPos.textContent = 'Ln : 1    Col : 1    Sel : 0 | 0';

	const sbEol = document.createElement('div');
	sbEol.className = 'vo-w32-live-sb-part';
	sbEol.textContent = 'Windows (CR LF)';

	const sbEnc = document.createElement('div');
	sbEnc.className = 'vo-w32-live-sb-part';
	sbEnc.textContent = 'UTF-8';

	const sbIns = document.createElement('div');
	sbIns.className = 'vo-w32-live-sb-part';
	sbIns.textContent = 'INS';

	statusBar.append(sbLang, sbLen, sbPos, sbEol, sbEnc, sbIns);

	const updateGutterAndStatus = (): void => {
		const text = textarea.value;
		const lines = text.split('\n');
		const lineCount = Math.max(1, lines.length);
		const nums: string[] = [];
		for (let i = 1; i <= lineCount; i++) nums.push(String(i));
		gutter.textContent = nums.join('\n');
		gutter.scrollTop = textarea.scrollTop;

		const selStart = textarea.selectionStart ?? 0;
		const selEnd = textarea.selectionEnd ?? selStart;
		const before = text.slice(0, selStart);
		const beforeLines = before.split('\n');
		const ln = beforeLines.length;
		const col = beforeLines[beforeLines.length - 1].length + 1;
		const selLen = Math.abs(selEnd - selStart);
		const selLines = selLen > 0 ? text.slice(selStart, selEnd).split('\n').length : 0;

		sbLen.textContent = `length : ${text.length}    lines : ${lineCount}`;
		sbPos.textContent = `Ln : ${ln}    Col : ${col}    Sel : ${selLen} | ${selLines}`;
	};

	const tabBar = document.createElement('div');
	tabBar.className = 'vo-w32-live-tabs';
	tabBar.style.background = surfaceBg;
	handles.allocate({
		element: tabBar,
		className: 'SYSTABCONTROL32',
		text: 'Tab',
		parentHwnd: primaryHwnd,
		controlId: 1003,
	});

	const renderTabs = (): void => {
		tabBar.replaceChildren();
		for (const tab of tabs) {
			const pill = document.createElement('div');
			pill.className = `vo-w32-live-tab${tab.id === activeTabId ? ' is-active' : ''}`;
			const label = document.createElement('span');
			label.textContent = `${tab.dirty ? '*' : ''}${tab.title}`;
			pill.appendChild(label);

			const closeBtn = document.createElement('button');
			closeBtn.type = 'button';
			closeBtn.className = 'vo-w32-live-tab-close';
			closeBtn.textContent = 'x';
			closeBtn.title = `Close ${tab.title}`;
			closeBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				closeTab(tab.id);
			});
			pill.appendChild(closeBtn);

			pill.addEventListener('click', () => {
				switchTab(tab.id);
			});
			tabBar.appendChild(pill);
		}

		const addBtn = document.createElement('button');
		addBtn.type = 'button';
		addBtn.className = 'vo-w32-live-tab-add';
		addBtn.textContent = '+';
		addBtn.title = 'New tab';
		addBtn.addEventListener('click', () => addNewTab());
		tabBar.appendChild(addBtn);
	};

	const switchTab = (tabId: number): void => {
		const prev = getActiveTab();
		prev.content = textarea.value;
		prev.cursor = textarea.selectionStart ?? 0;
		activeTabId = tabId;
		const next = getActiveTab();
		textarea.value = next.content;
		textarea.setSelectionRange(next.cursor, next.cursor);
		renderTabs();
		updateGutterAndStatus();
		syncWindowTitle();
		textarea.focus();
	};

	const addNewTab = (): void => {
		const prev = getActiveTab();
		prev.content = textarea.value;
		prev.cursor = textarea.selectionStart ?? 0;
		const next: DocTab = {
			id: nextTabNum,
			title: `new ${nextTabNum}`,
			content: '',
			dirty: false,
			cursor: 0,
		};
		nextTabNum++;
		tabs.push(next);
		activeTabId = next.id;
		textarea.value = '';
		renderTabs();
		updateGutterAndStatus();
		syncWindowTitle();
		textarea.focus();
	};

	const closeTab = (tabId: number): void => {
		const idx = tabs.findIndex((t) => t.id === tabId);
		if (idx < 0) return;
		if (tabs.length === 1) {
			tabs[0].content = '';
			tabs[0].dirty = false;
			tabs[0].cursor = 0;
			textarea.value = '';
			renderTabs();
			updateGutterAndStatus();
			syncWindowTitle();
			return;
		}
		tabs.splice(idx, 1);
		if (activeTabId === tabId) {
			const next = tabs[Math.min(idx, tabs.length - 1)];
			activeTabId = next.id;
			textarea.value = next.content;
		}
		renderTabs();
		updateGutterAndStatus();
		syncWindowTitle();
	};

	const toggleWordWrap = (): void => {
		wordWrap = !wordWrap;
		textarea.classList.toggle('is-wrap', wordWrap);
	};

	const adjustZoom = (delta: number): void => {
		fontSizePx = Math.max(9, Math.min(28, fontSizePx + delta));
		const lh = Math.round(fontSizePx * 1.46);
		textarea.style.fontSize = `${fontSizePx}px`;
		textarea.style.lineHeight = `${lh}px`;
		gutter.style.fontSize = `${fontSizePx}px`;
		gutter.style.lineHeight = `${lh}px`;
	};

	const menuSpecs: MenuSpec[] = [
		{
			label: 'File',
			actions: [
				{ label: 'New', shortcut: 'Ctrl+N', onSelect: () => addNewTab() },
				{ label: 'Close', shortcut: 'Ctrl+W', onSelect: () => closeTab(activeTabId) },
				{ label: '', separator: true },
				{ label: 'Exit', shortcut: 'Alt+F4', onSelect: () => win.close() },
			],
		},
		{
			label: 'Edit',
			actions: [
				{ label: 'Undo', shortcut: 'Ctrl+Z', onSelect: () => document.execCommand('undo') },
				{ label: 'Redo', shortcut: 'Ctrl+Y', onSelect: () => document.execCommand('redo') },
				{ label: '', separator: true },
				{ label: 'Cut', shortcut: 'Ctrl+X', onSelect: () => document.execCommand('cut') },
				{ label: 'Copy', shortcut: 'Ctrl+C', onSelect: () => document.execCommand('copy') },
				{ label: 'Select All', shortcut: 'Ctrl+A', onSelect: () => { textarea.focus(); textarea.select(); updateGutterAndStatus(); } },
			],
		},
		{
			label: 'Search',
			actions: [
				{ label: 'Select All', shortcut: 'Ctrl+A', onSelect: () => { textarea.focus(); textarea.select(); } },
			],
		},
		{
			label: 'View',
			actions: [
				{ label: 'Word wrap', onSelect: () => toggleWordWrap() },
				{ label: '', separator: true },
				{ label: 'Zoom In', shortcut: 'Ctrl++', onSelect: () => adjustZoom(1) },
				{ label: 'Zoom Out', shortcut: 'Ctrl+-', onSelect: () => adjustZoom(-1) },
				{ label: 'Restore Default Zoom', shortcut: 'Ctrl+/', onSelect: () => { fontSizePx = 13; adjustZoom(0); } },
			],
		},
		{ label: 'Encoding', actions: [{ label: 'UTF-8', onSelect: () => { sbEnc.textContent = 'UTF-8'; } }, { label: 'ANSI', onSelect: () => { sbEnc.textContent = 'ANSI'; } }] },
		{
			label: 'Language',
			actions: [
				{ label: 'Normal Text', onSelect: () => { sbLang.textContent = 'Normal text file'; } },
				{ label: 'C / C++', onSelect: () => { sbLang.textContent = 'C++ source file'; } },
				{ label: 'JavaScript', onSelect: () => { sbLang.textContent = 'JavaScript file'; } },
				{ label: 'Python', onSelect: () => { sbLang.textContent = 'Python file'; } },
			],
		},
		{ label: 'Settings' },
		{ label: 'Macro' },
		{ label: 'Run' },
		{ label: 'Plugins' },
		{ label: 'Window' },
		{ label: '?' },
	];

	const menuBar = createInteractiveMenuBar(handles, primaryHwnd, surfaceBg, menuSpecs);

	const toolbar = document.createElement('div');
	toolbar.className = 'vo-w32-live-toolbar';
	toolbar.style.background = surfaceBg;
	handles.allocate({
		element: toolbar,
		className: 'TOOLBARWINDOW32',
		text: '',
		parentHwnd: primaryHwnd,
		controlId: 1004,
	});

	const addTbButton = (title: string, pathData: string, onClick: () => void): void => {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'vo-w32-live-tb-btn';
		btn.title = title;
		btn.setAttribute('aria-label', title);
		btn.appendChild(makeSvgIcon(pathData));
		btn.addEventListener('click', () => {
			onClick();
			textarea.focus();
		});
		toolbar.appendChild(btn);
	};
	const addTbSep = (): void => {
		const sep = document.createElement('div');
		sep.className = 'vo-w32-live-tb-sep';
		toolbar.appendChild(sep);
	};

	addTbButton('New', 'M3 2h6l4 4v8H3V2zm6 0v4h4', () => addNewTab());
	addTbButton('Close Tab', 'M4 4l8 8M12 4l-8 8', () => closeTab(activeTabId));
	addTbSep();
	addTbButton('Cut', 'M4 4l8 8M12 4l-4 4M5 12a1.5 1.5 0 1 0 0 .01M11 12a1.5 1.5 0 1 0 0 .01', () => document.execCommand('cut'));
	addTbButton('Copy', 'M5 5h7v9H5V5zm-2 6H2V2h7v1', () => document.execCommand('copy'));
	addTbSep();
	addTbButton('Undo', 'M5 6H2V3M2 6a6 6 0 1 1 1 6', () => document.execCommand('undo'));
	addTbButton('Redo', 'M11 6h3V3M14 6a6 6 0 1 0-1 6', () => document.execCommand('redo'));
	addTbSep();
	addTbButton('Word Wrap', 'M2 4h12M2 8h9a2 2 0 0 1 0 4H7m2-2l-2 2 2 2', () => toggleWordWrap());
	addTbButton('Zoom In', 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm3 7l3 3M7 5v4M5 7h4', () => adjustZoom(1));
	addTbButton('Zoom Out', 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm3 7l3 3M5 7h4', () => adjustZoom(-1));

	textarea.addEventListener('input', () => {
		userEdited = true;
		const tab = getActiveTab();
		tab.content = textarea.value;
		if (!tab.dirty) {
			tab.dirty = true;
			renderTabs();
			syncWindowTitle();
		}
		updateGutterAndStatus();
	});
	textarea.addEventListener('keyup', updateGutterAndStatus);
	textarea.addEventListener('click', updateGutterAndStatus);
	textarea.addEventListener('scroll', () => {
		gutter.scrollTop = textarea.scrollTop;
	});
	textarea.addEventListener('keydown', (ev) => {
		if (ev.key === 'Tab') {
			ev.preventDefault();
			const start = textarea.selectionStart ?? 0;
			const end = textarea.selectionEnd ?? start;
			textarea.value = `${textarea.value.slice(0, start)}\t${textarea.value.slice(end)}`;
			textarea.setSelectionRange(start + 1, start + 1);
			userEdited = true;
			getActiveTab().content = textarea.value;
			updateGutterAndStatus();
		} else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'n') {
			ev.preventDefault();
			addNewTab();
		}
	});

	handles.setUserInputReader(() => ({
		edited: userEdited || tabs.length > 1 || textarea.value.length > 0,
		text: textarea.value,
		activeTabTitle: getActiveTab().title,
		tabCount: tabs.length,
	}));

	renderTabs();
	updateGutterAndStatus();
	root.append(menuBar.element, toolbar, tabBar, editorWrap, statusBar);

	return {
		closePopups: menuBar.closePopups,
		setStatusText: (text: string) => {
			if (!text.trim()) return;
			const parts = text.split('|').map((s) => s.trim()).filter(Boolean);
			if (parts.length > 0) sbLang.textContent = parts[0];
		},
	};
}

function buildSimpleEditorSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	surfaceBg: string;
	win: DesktopWindow;
	isWordPad: boolean;
	menuItems?: string[];
}): { closePopups: () => void } {
	const { root, handles, primaryHwnd, surfaceBg, win, isWordPad, menuItems } = options;
	let userEdited = false;

	const textarea = document.createElement('textarea');
	textarea.className = 'vo-w32-live-textarea is-wrap';
	textarea.style.fontFamily = isWordPad
		? '"Segoe UI", "Tahoma", "Open Sans", sans-serif'
		: '"Lucida Console", "Consolas", monospace';
	textarea.style.fontSize = isWordPad ? '13px' : '12px';
	textarea.spellcheck = false;
	handles.allocate({
		element: textarea,
		className: isWordPad ? 'RichEdit20W' : 'EDIT',
		text: '',
		parentHwnd: primaryHwnd,
		controlId: 15,
	});

	const defaultMenus = isWordPad
		? ['File', 'Edit', 'View', 'Insert', 'Format', 'Help']
		: ['File', 'Edit', 'Format', 'View', 'Help'];
	const labels = menuItems && menuItems.length > 0 ? menuItems : defaultMenus;
	const specs: MenuSpec[] = labels.map((label) => {
		const lower = label.replace(/&/g, '').toLowerCase();
		if (lower === 'file') {
			return {
				label,
				actions: [
					{ label: 'New', shortcut: 'Ctrl+N', onSelect: () => { textarea.value = ''; userEdited = false; } },
					{ label: '', separator: true },
					{ label: 'Exit', onSelect: () => win.close() },
				],
			};
		}
		if (lower === 'edit') {
			return {
				label,
				actions: [
					{ label: 'Undo', shortcut: 'Ctrl+Z', onSelect: () => document.execCommand('undo') },
					{ label: 'Cut', shortcut: 'Ctrl+X', onSelect: () => document.execCommand('cut') },
					{ label: 'Copy', shortcut: 'Ctrl+C', onSelect: () => document.execCommand('copy') },
					{ label: 'Select All', shortcut: 'Ctrl+A', onSelect: () => { textarea.focus(); textarea.select(); } },
				],
			};
		}
		return { label };
	});

	const menuBar = createInteractiveMenuBar(handles, primaryHwnd, surfaceBg, specs);

	const wrap = document.createElement('div');
	wrap.className = 'vo-w32-live-editor-wrap';
	wrap.appendChild(textarea);

	const statusBar = document.createElement('div');
	statusBar.className = 'vo-w32-live-statusbar';
	statusBar.style.background = surfaceBg;
	handles.allocate({
		element: statusBar,
		className: 'MSCTLS_STATUSBAR32',
		text: 'Ln 1, Col 1',
		parentHwnd: primaryHwnd,
		controlId: 1025,
	});

	const sbInfo = document.createElement('div');
	sbInfo.className = 'vo-w32-live-sb-part is-flex';
	sbInfo.textContent = isWordPad ? 'For Help, press F1' : 'Ready';
	const sbPos = document.createElement('div');
	sbPos.className = 'vo-w32-live-sb-part';
	sbPos.textContent = 'Ln 1, Col 1';
	statusBar.append(sbInfo, sbPos);

	const updatePos = (): void => {
		const sel = textarea.selectionStart ?? 0;
		const lines = textarea.value.slice(0, sel).split('\n');
		sbPos.textContent = `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;
	};
	textarea.addEventListener('input', () => {
		userEdited = true;
		updatePos();
	});
	textarea.addEventListener('keyup', updatePos);
	textarea.addEventListener('click', updatePos);

	handles.setUserInputReader(() => ({
		edited: userEdited || textarea.value.length > 0,
		text: textarea.value,
	}));

	root.append(menuBar.element, wrap, statusBar);
	return { closePopups: menuBar.closePopups };
}

function buildConsoleSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	lines?: string[];
}): void {
	const { root, handles, primaryHwnd, lines } = options;
	const pre = document.createElement('pre');
	pre.style.flex = '1';
	pre.style.margin = '0';
	pre.style.padding = '8px 10px';
	pre.style.background = '#0c0c0c';
	pre.style.color = '#cccccc';
	pre.style.fontFamily = '"Cascadia Mono", "Consolas", "Lucida Console", monospace';
	pre.style.fontSize = '13px';
	pre.style.lineHeight = '1.35';
	pre.style.overflow = 'auto';
	pre.style.whiteSpace = 'pre-wrap';
	pre.style.userSelect = 'text';
	pre.textContent =
		lines && lines.length > 0
			? lines.slice(0, 40).join('\n')
			: 'Microsoft Windows [Version 5.1.2600]\n(C) Copyright 1985-2001 Microsoft Corp.\n\nC:\\>_';
	handles.allocate({
		element: pre,
		className: 'ConsoleWindowClass',
		text: pre.textContent,
		parentHwnd: primaryHwnd,
		controlId: 1,
	});
	root.appendChild(pre);
}

function buildExplorerSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	surfaceBg: string;
	win: DesktopWindow;
}): { closePopups: () => void } {
	const { root, handles, primaryHwnd, surfaceBg, win } = options;
	const menuBar = createInteractiveMenuBar(handles, primaryHwnd, surfaceBg, [
		{ label: 'File', actions: [{ label: 'Close', onSelect: () => win.close() }] },
		{ label: 'Edit' },
		{ label: 'View' },
		{ label: 'Favorites' },
		{ label: 'Tools' },
		{ label: 'Help' },
	]);

	const addrBar = document.createElement('div');
	addrBar.style.display = 'flex';
	addrBar.style.alignItems = 'center';
	addrBar.style.gap = '6px';
	addrBar.style.padding = '3px 6px';
	addrBar.style.background = surfaceBg;
	addrBar.style.borderBottom = '1px solid #a0a0a0';
	addrBar.style.flexShrink = '0';

	const addrLabel = document.createElement('span');
	addrLabel.textContent = 'Address';
	addrLabel.style.fontSize = '11px';

	const addrInput = document.createElement('input');
	addrInput.type = 'text';
	addrInput.value = 'C:\\';
	addrInput.style.flex = '1';
	addrInput.style.height = '20px';
	addrInput.style.padding = '1px 6px';
	addrInput.style.border = '1px solid #7f9db9';
	addrInput.style.background = '#ffffff';
	addrInput.style.font = 'inherit';
	addrInput.style.fontSize = '12px';
	handles.allocate({
		element: addrInput,
		className: 'ComboBoxEx32',
		text: 'C:\\',
		parentHwnd: primaryHwnd,
		controlId: 41477,
	});
	addrBar.append(addrLabel, addrInput);

	const split = document.createElement('div');
	split.style.flex = '1';
	split.style.minHeight = '0';
	split.style.display = 'flex';
	split.style.background = '#ffffff';

	const treePane = document.createElement('div');
	treePane.style.width = '180px';
	treePane.style.flexShrink = '0';
	treePane.style.padding = '6px 8px';
	treePane.style.borderRight = '1px solid #b5b5b5';
	treePane.style.background = '#ffffff';
	treePane.style.fontSize = '12px';
	treePane.style.lineHeight = '1.7';
	handles.allocate({
		element: treePane,
		className: 'SysTreeView32',
		text: 'Desktop',
		parentHwnd: primaryHwnd,
		controlId: 100,
	});
	for (const node of ['Desktop', '  My Computer', '    Local Disk (C:)', '  My Documents']) {
		const row = document.createElement('div');
		row.style.whiteSpace = 'pre';
		row.textContent = node;
		treePane.appendChild(row);
	}

	const listPane = document.createElement('div');
	listPane.style.flex = '1';
	listPane.style.padding = '8px';
	listPane.style.background = '#ffffff';
	handles.allocate({
		element: listPane,
		className: 'SysListView32',
		text: '',
		parentHwnd: primaryHwnd,
		controlId: 1,
	});

	split.append(treePane, listPane);

	const statusBar = document.createElement('div');
	statusBar.className = 'vo-w32-live-statusbar';
	statusBar.style.background = surfaceBg;
	handles.allocate({
		element: statusBar,
		className: 'MSCTLS_STATUSBAR32',
		text: 'My Computer',
		parentHwnd: primaryHwnd,
		controlId: 2,
	});
	const sbPart = document.createElement('div');
	sbPart.className = 'vo-w32-live-sb-part is-flex';
	sbPart.textContent = 'My Computer';
	statusBar.appendChild(sbPart);

	root.append(menuBar.element, addrBar, split, statusBar);
	return { closePopups: menuBar.closePopups };
}

function buildTaskMgrSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	surfaceBg: string;
	win: DesktopWindow;
}): { closePopups: () => void } {
	const { root, handles, primaryHwnd, surfaceBg, win } = options;
	const menuBar = createInteractiveMenuBar(handles, primaryHwnd, surfaceBg, [
		{ label: 'File', actions: [{ label: 'Exit Task Manager', onSelect: () => win.close() }] },
		{ label: 'Options' },
		{ label: 'View' },
		{ label: 'Help' },
	]);

	const tabNames = ['Applications', 'Processes', 'Performance', 'Networking'];
	let activeIdx = 1;
	const tabBar = document.createElement('div');
	tabBar.className = 'vo-w32-live-tabs';
	tabBar.style.background = surfaceBg;
	handles.allocate({
		element: tabBar,
		className: 'SYSTABCONTROL32',
		text: 'Processes',
		parentHwnd: primaryHwnd,
		controlId: 1005,
	});

	const listView = document.createElement('div');
	listView.style.flex = '1';
	listView.style.margin = '6px';
	listView.style.background = '#ffffff';
	listView.style.border = '1px solid #7f9db9';
	listView.style.overflow = 'auto';
	handles.allocate({
		element: listView,
		className: 'SysListView32',
		text: 'Processes',
		parentHwnd: primaryHwnd,
		controlId: 1009,
	});

	const renderHeader = (): void => {
		const cols =
			activeIdx === 0
				? ['Task', 'Status']
				: ['Image Name', 'PID', 'CPU', 'Mem Usage'];
		const header = document.createElement('div');
		header.style.display = 'grid';
		header.style.gridTemplateColumns = cols.map(() => '1fr').join(' ');
		header.style.background = surfaceBg;
		header.style.borderBottom = '1px solid #a0a0a0';
		header.style.fontSize = '11px';
		header.style.fontWeight = '600';
		for (const c of cols) {
			const cell = document.createElement('div');
			cell.style.padding = '3px 6px';
			cell.style.borderRight = '1px solid #c0c0c0';
			cell.textContent = c;
			header.appendChild(cell);
		}
		listView.replaceChildren(header);
	};

	const renderTabs = (): void => {
		tabBar.replaceChildren();
		tabNames.forEach((name, idx) => {
			const pill = document.createElement('div');
			pill.className = `vo-w32-live-tab${idx === activeIdx ? ' is-active' : ''}`;
			pill.textContent = name;
			pill.addEventListener('click', () => {
				activeIdx = idx;
				renderTabs();
				renderHeader();
			});
			tabBar.appendChild(pill);
		});
	};
	renderTabs();
	renderHeader();

	const statusBar = document.createElement('div');
	statusBar.className = 'vo-w32-live-statusbar';
	statusBar.style.background = surfaceBg;
	handles.allocate({
		element: statusBar,
		className: 'MSCTLS_STATUSBAR32',
		text: 'Processes: 1',
		parentHwnd: primaryHwnd,
		controlId: 1010,
	});
	const sb1 = document.createElement('div');
	sb1.className = 'vo-w32-live-sb-part';
	sb1.textContent = 'Processes: 1';
	const sb2 = document.createElement('div');
	sb2.className = 'vo-w32-live-sb-part is-flex';
	sb2.textContent = 'CPU Usage: 0%';
	statusBar.append(sb1, sb2);

	root.append(menuBar.element, tabBar, listView, statusBar);
	return { closePopups: menuBar.closePopups };
}

function buildCalcSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	surfaceBg: string;
}): { closePopups: () => void } {
	const { root, handles, primaryHwnd, surfaceBg } = options;
	const menuBar = createInteractiveMenuBar(handles, primaryHwnd, surfaceBg, [
		{ label: 'Edit' },
		{ label: 'View' },
		{ label: 'Help' },
	]);

	const body = document.createElement('div');
	body.style.flex = '1';
	body.style.display = 'flex';
	body.style.flexDirection = 'column';
	body.style.padding = '8px';
	body.style.gap = '8px';
	body.style.background = surfaceBg;

	const display = document.createElement('input');
	display.type = 'text';
	display.value = '0.';
	display.readOnly = true;
	display.style.height = '28px';
	display.style.padding = '2px 8px';
	display.style.textAlign = 'right';
	display.style.fontFamily = '"Segoe UI", "Tahoma", sans-serif';
	display.style.fontSize = '15px';
	display.style.background = '#ffffff';
	display.style.border = '1px solid #7f9db9';
	handles.allocate({
		element: display,
		className: 'EDIT',
		text: '0.',
		parentHwnd: primaryHwnd,
		controlId: 403,
	});

	const grid = document.createElement('div');
	grid.style.flex = '1';
	grid.style.display = 'grid';
	grid.style.gridTemplateColumns = 'repeat(4, 1fr)';
	grid.style.gap = '4px';
	const keys = ['7', '8', '9', '/', '4', '5', '6', '*', '1', '2', '3', '-', '0', '.', '=', '+'];
	let acc = '';
	keys.forEach((k, idx) => {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'vo-w32-live-btn';
		btn.textContent = k;
		handles.allocate({
			element: btn,
			className: 'Button',
			text: k,
			parentHwnd: primaryHwnd,
			controlId: 120 + idx,
		});
		btn.addEventListener('click', () => {
			if (k === '=') {
				try {
					const safe = acc.replace(/[^0-9.+\-*/]/g, '');
					if (safe) {
						const val = Function(`"use strict"; return (${safe});`)();
						acc = Number.isFinite(val) ? String(val) : '0';
					}
				} catch {
					acc = '0';
				}
			} else {
				acc = acc === '0' ? k : acc + k;
			}
			display.value = acc || '0.';
		});
		grid.appendChild(btn);
	});

	body.append(display, grid);
	root.append(menuBar.element, body);
	return { closePopups: menuBar.closePopups };
}

function buildPaintSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	surfaceBg: string;
	win: DesktopWindow;
}): { closePopups: () => void } {
	const { root, handles, primaryHwnd, surfaceBg, win } = options;
	const menuBar = createInteractiveMenuBar(handles, primaryHwnd, surfaceBg, [
		{ label: 'File', actions: [{ label: 'Exit', onSelect: () => win.close() }] },
		{ label: 'Edit' },
		{ label: 'View' },
		{ label: 'Image' },
		{ label: 'Colors' },
		{ label: 'Help' },
	]);

	const workspace = document.createElement('div');
	workspace.style.flex = '1';
	workspace.style.minHeight = '0';
	workspace.style.display = 'flex';
	workspace.style.background = '#808080';
	workspace.style.padding = '6px';
	workspace.style.overflow = 'auto';

	const canvas = document.createElement('canvas');
	canvas.style.width = '100%';
	canvas.style.height = '100%';
	canvas.style.background = '#ffffff';
	canvas.style.boxShadow = '1px 1px 0 #404040';
	canvas.style.cursor = 'crosshair';
	configureCrispCanvas(canvas, 512, 340);
	handles.allocate({
		element: canvas,
		className: 'AfxFrameOrView42u',
		text: '',
		parentHwnd: primaryHwnd,
		controlId: 59648,
	});

	let drawing = false;
	canvas.addEventListener('pointerdown', (ev) => {
		drawing = true;
		const rect = canvas.getBoundingClientRect();
		const { ctx } = configureCrispCanvas(canvas, rect.width, rect.height);
		if (!ctx) return;
		const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
		const y = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.strokeStyle = '#000000';
		ctx.lineWidth = Math.max(1, getWin32LiveDpr() * 1.5);
	});
	canvas.addEventListener('pointermove', (ev) => {
		if (!drawing) return;
		const rect = canvas.getBoundingClientRect();
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
		const y = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
		ctx.lineTo(x, y);
		ctx.stroke();
	});
	canvas.addEventListener('pointerup', () => {
		drawing = false;
	});

	workspace.appendChild(canvas);
	root.append(menuBar.element, workspace);
	return { closePopups: menuBar.closePopups };
}

function buildGenericSurface(options: {
	root: HTMLDivElement;
	handles: LiveWin32HandleTable;
	primaryHwnd: number;
	surfaceBg: string;
	domPreview?: LivePreviewDomSnapshot | null;
	hasMenu?: boolean;
	hasStatusBar?: boolean;
	win: DesktopWindow;
}): { closePopups: () => void } {
	const { root, handles, primaryHwnd, surfaceBg, domPreview, hasMenu, hasStatusBar, win } = options;
	let closePopups = (): void => {};

	const menuItems =
		domPreview?.menuItems && domPreview.menuItems.length > 0
			? domPreview.menuItems
			: hasMenu
				? ['File', 'Edit', 'View', 'Help']
				: [];

	if (menuItems.length > 0) {
		const bar = createInteractiveMenuBar(
			handles,
			primaryHwnd,
			surfaceBg,
			menuItems.slice(0, 14).map((label) => ({
				label,
				actions:
					label.replace(/&/g, '').toLowerCase() === 'file'
						? [{ label: 'Exit', onSelect: () => win.close() }]
						: undefined,
			})),
		);
		closePopups = bar.closePopups;
		root.appendChild(bar.element);
	}

	const client = document.createElement('div');
	client.style.position = 'relative';
	client.style.flex = '1';
	client.style.minHeight = '0';
	client.style.overflow = 'hidden';
	client.style.background = domPreview?.controls?.length ? surfaceBg : '#ffffff';
	handles.allocate({
		element: client,
		className: 'Win32ClientSurface',
		text: '',
		parentHwnd: primaryHwnd,
		controlId: 1,
	});

	const controls = domPreview?.controls ?? [];
	const refW = Math.max(1, domPreview?.clientW ?? 0);
	const refH = Math.max(1, domPreview?.clientH ?? 0);

	if (controls.length > 0 && refW > 32 && refH > 32) {
		controls.slice(0, 64).forEach((ctrl, idx) => {
			const cls = ctrl.cls.toLowerCase();
			let el: HTMLElement;
			if (cls === 'button') {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vo-w32-live-btn';
				btn.textContent = ctrl.text;
				el = btn;
			} else if (cls.includes('edit') || cls.includes('richedit')) {
				const ta = document.createElement('textarea');
				ta.className = 'vo-w32-live-textarea';
				ta.value = ctrl.text;
				ta.style.border = '1px solid #7f9db9';
				el = ta;
			} else {
				const box = document.createElement('div');
				box.style.overflow = 'hidden';
				box.style.whiteSpace = 'nowrap';
				box.style.textOverflow = 'ellipsis';
				box.style.padding = '2px 4px';
				box.textContent = ctrl.text;
				if (cls.includes('listview') || cls.includes('treeview') || cls.includes('listbox') || cls.includes('combobox')) {
					box.style.background = '#ffffff';
					box.style.border = '1px solid #7f9db9';
				}
				el = box;
			}
			el.style.position = 'absolute';
			el.style.left = `${(ctrl.x / refW) * 100}%`;
			el.style.top = `${(ctrl.y / refH) * 100}%`;
			el.style.width = `${(ctrl.w / refW) * 100}%`;
			el.style.height = `${(ctrl.h / refH) * 100}%`;
			handles.allocate({
				element: el,
				className: ctrl.cls || 'Static',
				text: ctrl.text,
				parentHwnd: primaryHwnd,
				controlId: 200 + idx,
			});
			client.appendChild(el);
		});
	}

	root.appendChild(client);

	if (domPreview?.statusText || hasStatusBar) {
		const statusBar = document.createElement('div');
		statusBar.className = 'vo-w32-live-statusbar';
		statusBar.style.background = surfaceBg;
		handles.allocate({
			element: statusBar,
			className: 'MSCTLS_STATUSBAR32',
			text: domPreview?.statusText ?? 'Ready',
			parentHwnd: primaryHwnd,
			controlId: 1002,
		});
		const part = document.createElement('div');
		part.className = 'vo-w32-live-sb-part is-flex';
		part.textContent = domPreview?.statusText ?? 'Ready';
		statusBar.appendChild(part);
		root.appendChild(statusBar);
	}

	return { closePopups };
}

function walkWin32Tree(
	windows: readonly Win32WindowSnapshot[],
	visitor: (w: Win32WindowSnapshot) => void,
): void {
	for (const w of windows) {
		visitor(w);
		if (w.children && w.children.length > 0) {
			walkWin32Tree(w.children, visitor);
		}
	}
}

export function createWin32LivePreview(options: {
	win: DesktopWindow;
	profile?: Win32CompatProfile;
	preview: AppPreviewCatalogEntry | null;
	lookupCandidates: readonly (string | undefined)[];
	fallbackTitle: string;
	onLateTitle?: (title: string) => void;
}): LiveWin32PreviewController {
	injectWin32LivePreviewStyles();
	const { win, profile, lookupCandidates, fallbackTitle, onLateTitle } = options;
	const surfaceBg = surfaceBgForProfile(profile);
	const initialDomPreview = (options.preview as AppPreviewCatalogEntryWithDom | null)?.domPreview ?? null;
	const archetype = classifyWin32PreviewApp(
		[...lookupCandidates, options.preview?.appId, options.preview?.displayName, options.preview?.title, fallbackTitle],
		initialDomPreview,
	);

	const root = document.createElement('div');
	root.className = 'vo-w32-live vo-win32-launch-preview';
	root.dataset.previewArchetype = archetype;
	root.style.background = surfaceBg;
	root.style.fontFamily = isModernProfile(profile)
		? '"Segoe UI", "Tahoma", "Open Sans", sans-serif'
		: '"Tahoma", "Segoe UI", "Open Sans", sans-serif';
	root.style.fontSize = '12px';

	const handles = new LiveWin32HandleTable();
	const topHandle = handles.allocate({
		element: root,
		className: archetype === 'notepadpp' ? 'Notepad++' : 'Win32TopLevel',
		text: fallbackTitle,
		parentHwnd: 0,
		controlId: 0,
		isPrimary: true,
	});

	let closePopups = (): void => {};
	let setStatusText: ((text: string) => void) | null = null;
	let dismissed = false;
	let hydratedCatalogAppId = options.preview?.appId ?? '';

	const buildArchetypeUi = (
		entry: AppPreviewCatalogEntry | null,
		domPreview: LivePreviewDomSnapshot | null,
	): void => {
		root.replaceChildren();
		switch (archetype) {
			case 'notepadpp': {
				const npp = buildNotepadPlusPlusSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					surfaceBg,
					win,
					onLateTitle,
				});
				closePopups = npp.closePopups;
				setStatusText = npp.setStatusText;
				break;
			}
			case 'notepad':
			case 'wordpad': {
				const ed = buildSimpleEditorSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					surfaceBg,
					win,
					isWordPad: archetype === 'wordpad',
					menuItems: domPreview?.menuItems,
				});
				closePopups = ed.closePopups;
				break;
			}
			case 'console':
				buildConsoleSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					lines: domPreview?.consoleLines,
				});
				break;
			case 'explorer':
				closePopups = buildExplorerSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					surfaceBg,
					win,
				}).closePopups;
				break;
			case 'taskmgr':
				closePopups = buildTaskMgrSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					surfaceBg,
					win,
				}).closePopups;
				break;
			case 'calc':
				closePopups = buildCalcSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					surfaceBg,
				}).closePopups;
				break;
			case 'paint':
				closePopups = buildPaintSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					surfaceBg,
					win,
				}).closePopups;
				break;
			default:
				closePopups = buildGenericSurface({
					root,
					handles,
					primaryHwnd: topHandle.hwnd,
					surfaceBg,
					domPreview,
					hasMenu: entry?.hasMenu,
					hasStatusBar: entry?.hasStatusBar,
					win,
				}).closePopups;
				break;
		}
	};

	root.addEventListener('pointerdown', () => {
		closePopups();
	});

	buildArchetypeUi(options.preview, initialDomPreview);

	const hydrateFromCatalogEntry = (entry: AppPreviewCatalogEntry, isLate: boolean): void => {
		if (dismissed) return;
		if (hydratedCatalogAppId && hydratedCatalogAppId === entry.appId) return;
		hydratedCatalogAppId = entry.appId;

		const domPreview = (entry as AppPreviewCatalogEntryWithDom).domPreview ?? null;
		if (isLate && entry.title && !handles.getUserInputState().edited) {
			const cleanTitle = entry.title.trim();
			if (cleanTitle && !/^loading\b/i.test(cleanTitle)) {
				win.setTitle(cleanTitle);
				onLateTitle?.(cleanTitle);
			}
			if (
				typeof entry.width === 'number' &&
				entry.width >= 64 &&
				typeof entry.height === 'number' &&
				entry.height >= 48
			) {
				win.setSize(Math.round(entry.width), Math.round(entry.height));
			}
		}

		// Never clobber an interactive surface where the user already typed.
		if (archetype === 'generic' && domPreview && !handles.getUserInputState().edited) {
			buildArchetypeUi(entry, domPreview);
		}
	};

	const dismiss = (force = false): void => {
		if (dismissed) return;
		if (!force && archetype === 'notepadpp' && handles.getUserInputState().edited) {
			return;
		}
		dismissed = true;
		closePopups();
		if (root.parentNode) {
			root.remove();
		}
	};

	const adoptWindowTree = (
		tree: Win32WindowTreeSnapshot,
		adoptOptions?: { syncEditText?: (runtimeHwnd: number, text: string) => void },
	): LiveWin32AdoptionResult => {
		if (dismissed) {
			return { shouldDismiss: false, adoptedCount: 0, preservedUserEdits: false };
		}

		let adoptedCount = 0;
		let hasVisibleTopLevel = false;
		let hasStandardEditableChild = false;
		let hasScintillaChild = false;
		const userState = handles.getUserInputState();

		walkWin32Tree(tree.windows, (w) => {
			if (w.visible && w.parentHwnd === 0) {
				hasVisibleTopLevel = true;
				if (handles.bindRuntimeHwnd(topHandle.hwnd, w.hwnd)) {
					adoptedCount++;
				}
			}

			const clsLower = w.className.toLowerCase();
			if (clsLower === 'scintilla') {
				hasScintillaChild = true;
				const rec = handles.getByClass('Scintilla');
				if (rec && handles.bindRuntimeHwnd(rec.hwnd, w.hwnd)) {
					adoptedCount++;
				}
			} else if (clsLower === 'edit' || clsLower.includes('richedit')) {
				hasStandardEditableChild = true;
				const rec = handles.getByClass(w.className) ?? handles.getByClass('EDIT') ?? handles.getByClass('RichEdit20W');
				if (rec && handles.bindRuntimeHwnd(rec.hwnd, w.hwnd)) {
					adoptedCount++;
				}
				if (userState.edited && userState.text.length > 0 && adoptOptions?.syncEditText) {
					adoptOptions.syncEditText(w.hwnd, userState.text);
				}
			} else if (clsLower === 'msctls_statusbar32') {
				const rec = handles.getByClass('MSCTLS_STATUSBAR32');
				if (rec && handles.bindRuntimeHwnd(rec.hwnd, w.hwnd)) {
					adoptedCount++;
				}
				if (w.text && setStatusText && !userState.edited) {
					setStatusText(w.text);
				}
			} else if (clsLower === 'systabcontrol32') {
				const rec = handles.getByClass('SYSTABCONTROL32');
				if (rec && handles.bindRuntimeHwnd(rec.hwnd, w.hwnd)) {
					adoptedCount++;
				}
			} else if (clsLower === 'toolbarwindow32') {
				const rec = handles.getByClass('TOOLBARWINDOW32');
				if (rec && handles.bindRuntimeHwnd(rec.hwnd, w.hwnd)) {
					adoptedCount++;
				}
			}
		});

		// For Notepad++ (whose Scintilla client renders via a raw custom GDI canvas
		// rather than a native DOM edit control), keep the crisp interactive HTML
		// Scintilla surface active so text is never pixelated, blank gray, or lost.
		if (archetype === 'notepadpp' && hasScintillaChild) {
			return {
				shouldDismiss: false,
				adoptedCount,
				preservedUserEdits: userState.edited,
			};
		}

		// For standard Win32 apps, dismiss once a real visible top-level window exists.
		const shouldDismiss = hasVisibleTopLevel && (!userState.edited || hasStandardEditableChild);
		return {
			shouldDismiss,
			adoptedCount,
			preservedUserEdits: userState.edited && hasStandardEditableChild,
		};
	};

	const shouldDismissOnFramebuffer = (
		_hwnd: number,
		width: number,
		height: number,
		rgba: Uint8ClampedArray | ArrayBuffer,
	): boolean => {
		if (dismissed) return false;
		// Never cover Notepad++'s crisp live Scintilla DOM editor with a low-res bitmap canvas.
		if (archetype === 'notepadpp') return false;
		if (handles.getUserInputState().edited) return false;
		return isFramebufferUsable(rgba, width, height);
	};

	return {
		element: root,
		handles,
		archetype,
		dismiss,
		isDismissed: () => dismissed,
		hasUserEdits: () => handles.getUserInputState().edited,
		getUserInputState: () => handles.getUserInputState(),
		hydrateFromCatalogEntry,
		adoptWindowTree,
		shouldDismissOnFramebuffer,
	};
}

// Lightweight crisp HTML miniature preview for catalog cards (replaces static PNG thumbnails).
export function createWin32CatalogThumbNode(options: {
	appId: string;
	displayName: string;
	preview?: AppPreviewCatalogEntry | null;
}): HTMLDivElement {
	injectWin32LivePreviewStyles();
	const domPreview = (options.preview as AppPreviewCatalogEntryWithDom | null)?.domPreview ?? null;
	const archetype = classifyWin32PreviewApp(
		[options.appId, options.displayName, options.preview?.title],
		domPreview,
	);

	const card = document.createElement('div');
	card.setAttribute('role', 'img');
	card.setAttribute('aria-label', `${options.displayName} preview`);
	card.style.width = '100%';
	card.style.height = '112px';
	card.style.borderRadius = '3px';
	card.style.border = '1px solid #cbd5e1';
	card.style.overflow = 'hidden';
	card.style.display = 'flex';
	card.style.flexDirection = 'column';
	card.style.background = archetype === 'console' ? '#0c0c0c' : '#ece9d8';
	card.style.fontFamily = '"Segoe UI", "Tahoma", sans-serif';
	card.style.fontSize = '9px';
	card.style.color = archetype === 'console' ? '#cccccc' : '#111827';
	card.style.userSelect = 'none';

	const titlebar = document.createElement('div');
	titlebar.style.height = '16px';
	titlebar.style.padding = '0 5px';
	titlebar.style.display = 'flex';
	titlebar.style.alignItems = 'center';
	titlebar.style.justifyContent = 'space-between';
	titlebar.style.background = 'linear-gradient(180deg, #3b7de8 0%, #245edb 100%)';
	titlebar.style.color = '#ffffff';
	titlebar.style.fontWeight = '600';
	titlebar.style.fontSize = '9px';
	titlebar.style.flexShrink = '0';

	const tbTitle = document.createElement('span');
	tbTitle.style.overflow = 'hidden';
	tbTitle.style.whiteSpace = 'nowrap';
	tbTitle.style.textOverflow = 'ellipsis';
	tbTitle.textContent = options.preview?.title || options.displayName;
	titlebar.appendChild(tbTitle);
	card.appendChild(titlebar);

	if (archetype === 'console') {
		const pre = document.createElement('div');
		pre.style.flex = '1';
		pre.style.padding = '5px 6px';
		pre.style.fontFamily = '"Consolas", monospace';
		pre.style.fontSize = '8.5px';
		pre.style.lineHeight = '1.3';
		pre.style.whiteSpace = 'pre-wrap';
		pre.textContent =
			domPreview?.consoleLines?.slice(0, 5).join('\n') ?? 'C:\\>dir\nReady_';
		card.appendChild(pre);
		return card;
	}

	const menus =
		domPreview?.menuItems?.slice(0, 6) ??
		(archetype === 'notepadpp'
			? ['File', 'Edit', 'Search', 'View', 'Encoding', 'Language']
			: options.preview?.hasMenu
				? ['File', 'Edit', 'View', 'Help']
				: []);
	if (menus.length > 0) {
		const bar = document.createElement('div');
		bar.style.height = '14px';
		bar.style.padding = '0 4px';
		bar.style.display = 'flex';
		bar.style.alignItems = 'center';
		bar.style.gap = '6px';
		bar.style.background = '#f0efe9';
		bar.style.borderBottom = '1px solid #c5c2b8';
		bar.style.flexShrink = '0';
		for (const item of menus) {
			const span = document.createElement('span');
			span.textContent = item.replace(/&/g, '');
			bar.appendChild(span);
		}
		card.appendChild(bar);
	}

	if (archetype === 'notepadpp') {
		const tabStrip = document.createElement('div');
		tabStrip.style.height = '14px';
		tabStrip.style.padding = '2px 4px 0 4px';
		tabStrip.style.background = '#e4e2dc';
		tabStrip.style.borderBottom = '1px solid #a0a0a0';
		tabStrip.style.display = 'flex';
		const tab = document.createElement('span');
		tab.style.padding = '0 5px';
		tab.style.background = '#ffffff';
		tab.style.border = '1px solid #999999';
		tab.style.borderTop = '2px solid #e68b2c';
		tab.style.borderBottom = '0';
		tab.style.fontSize = '8px';
		tab.textContent = 'new 1';
		tabStrip.appendChild(tab);
		card.appendChild(tabStrip);
	}

	const body = document.createElement('div');
	body.style.flex = '1';
	body.style.display = 'flex';
	body.style.background = '#ffffff';
	body.style.overflow = 'hidden';

	if (archetype === 'notepadpp') {
		const gutter = document.createElement('div');
		gutter.style.width = '18px';
		gutter.style.background = '#e4e4e4';
		gutter.style.borderRight = '1px solid #cccccc';
		gutter.style.color = '#666666';
		gutter.style.textAlign = 'right';
		gutter.style.padding = '3px 3px 0 0';
		gutter.style.fontFamily = '"Consolas", monospace';
		gutter.style.fontSize = '8px';
		gutter.style.whiteSpace = 'pre';
		gutter.textContent = '1\n2\n3';
		body.appendChild(gutter);
	}

	const content = document.createElement('div');
	content.style.flex = '1';
	content.style.padding = '4px 6px';
	content.style.fontSize = '8.5px';
	content.style.color = '#4b5563';
	content.textContent =
		archetype === 'notepadpp' || archetype === 'notepad' || archetype === 'wordpad'
			? ''
			: options.displayName;
	body.appendChild(content);
	card.appendChild(body);

	if (options.preview?.hasStatusBar || archetype === 'notepadpp') {
		const sb = document.createElement('div');
		sb.style.height = '13px';
		sb.style.padding = '0 5px';
		sb.style.background = '#ece9d8';
		sb.style.borderTop = '1px solid #b5b5b5';
		sb.style.fontSize = '8px';
		sb.style.lineHeight = '12px';
		sb.style.color = '#374151';
		sb.textContent =
			archetype === 'notepadpp'
				? 'Normal text file | Ln 1, Col 1 | UTF-8'
				: domPreview?.statusText || 'Ready';
		card.appendChild(sb);
	}

	return card;
}
