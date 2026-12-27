// Native GTK3 CSD window hosting Serial Experiments Lain (PSX web player)
// via the Stomp proxy with live console mirroring and native Options views.

import './lainGame.css';
import type { DesktopAPI, DesktopWindow } from './types';
import { browserErrorPage, mountProxiedWebview } from './browser';
import {
	LAIN_CREDITS,
	LAIN_DEFAULT_GAMEPAD_BINDS,
	LAIN_DEFAULT_KEYBINDS,
	LAIN_GAME_URL,
	LAIN_GUIDE_SECTIONS,
	LAIN_LANGUAGES,
	LAIN_MAIN_FAQ,
	LAIN_MAIN_INTRO,
	LAIN_NOTES_SECTIONS,
	LAIN_STORAGE_KEYS,
} from './lainGameContent';
import type { LainActionName } from './lainGameContent';

type LainViewId = 'main' | 'notes' | 'start' | 'options' | 'guide';
type LainOptionsTabId = 'general' | 'controls' | 'save-data' | 'save-editor';
type LainControlMode = 'keyboard' | 'controller';

const DEFAULT_LAIN_ICON = '/icons/games/lain-psx.png';
const IFRAME_ALLOW =
	'pointer-lock; autoplay; gamepad; fullscreen; clipboard-read; clipboard-write; accelerometer; gyroscope';
const INJECT_STYLE_ID = 'vo-lain-gtk-inject';

const ICONS = {
	console: '<path d="M2 3h12v10H2V3zm1.2 1.2v7.6h9.6V4.2H3.2zM4.6 6.2L6.9 8 4.6 9.8l.8.9L8.7 8 5.4 5.3l-.8.9zm3.8 3.6h3v-1.2h-3v1.2z"/>',
	fullscreen:
		'<path d="M2.5 2.5h4v1.4H3.9v2.6H2.5v-4zm11 0v4h-1.4V3.9H9.5V2.5h4zM2.5 13.5v-4h1.4v2.6h2.6v1.4h-4zm11 0h-4v-1.4h2.6V9.5h1.4v4z"/>',
	minimize: '<rect x="3" y="10.5" width="10" height="1.5"/>',
	maximize: '<path d="M3 3h10v10H3V3zm1.5 1.5v7h7v-7h-7z"/>',
	close: '<path d="M4.2 3.2L8 7l3.8-3.8 1 1L9 8l3.8 3.8-1 1L8 9l-3.8 3.8-1-1L7 8 3.2 4.2l1-1z"/>',
};

const NAV_ITEMS: readonly { id: LainViewId; label: string }[] = [
	{ id: 'main', label: 'Main' },
	{ id: 'notes', label: 'Notes' },
	{ id: 'start', label: 'Start' },
	{ id: 'options', label: 'Options' },
	{ id: 'guide', label: 'Guide' },
];

const OPTIONS_TABS: readonly { id: LainOptionsTabId; label: string }[] = [
	{ id: 'general', label: 'General & Language' },
	{ id: 'controls', label: 'Controls' },
	{ id: 'save-data', label: 'Save Data' },
	{ id: 'save-editor', label: 'Save Editor' },
];

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function svgIcon(markup: string, size = 14): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('fill', 'currentColor');
	svg.setAttribute('aria-hidden', 'true');
	svg.innerHTML = markup;
	return svg;
}

function stopDrag(button: HTMLElement): void {
	button.addEventListener('mousedown', (ev) => {
		ev.stopPropagation();
	});
}

function tryGetIframeStorage(iframe: HTMLIFrameElement): Storage | null {
	try {
		const win = iframe.contentWindow;
		if (!win) return null;
		const storage = win.localStorage;
		// Probe access so cross-origin SecurityError is caught here.
		void storage.length;
		return storage;
	} catch {
		return null;
	}
}

function tryGetIframeDoc(iframe: HTMLIFrameElement): Document | null {
	try {
		const doc = iframe.contentDocument;
		if (!doc || !doc.head) return null;
		return doc;
	} catch {
		return null;
	}
}

function focusGameFrame(iframe: HTMLIFrameElement): void {
	try {
		iframe.focus({ preventScroll: true });
	} catch {
		try {
			iframe.focus();
		} catch {
			// Ignore focus errors when the iframe is detached.
		}
	}
	try {
		iframe.contentWindow?.focus();
	} catch {
		// Cross-origin frame access may reject contentWindow.focus().
	}
	const doc = tryGetIframeDoc(iframe);
	if (!doc) return;
	const canvas = doc.querySelector('canvas');
	const target = (canvas ?? doc.body) as HTMLElement | null;
	if (!target || typeof target.focus !== 'function') return;
	if (canvas && !canvas.hasAttribute('tabindex')) {
		canvas.setAttribute('tabindex', '-1');
	}
	try {
		target.focus({ preventScroll: true });
	} catch {
		try {
			target.focus();
		} catch {
			// Ignore focus errors on detached inner elements.
		}
	}
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
	if (!raw) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return null;
	} catch {
		return null;
	}
}

function readNumericField(obj: Record<string, unknown>, keys: readonly string[], fallback: number): number {
	for (const key of keys) {
		const val = obj[key];
		if (typeof val === 'number' && Number.isFinite(val)) return Math.trunc(val);
		if (typeof val === 'string' && val.trim() !== '') {
			const num = Number(val);
			if (Number.isFinite(num)) return Math.trunc(num);
		}
	}
	return fallback;
}

function writeNumericField(obj: Record<string, unknown>, keys: readonly string[], value: number): void {
	for (const key of keys) {
		if (key in obj) {
			obj[key] = value;
			return;
		}
	}
	obj[keys[0]] = value;
}

function formatKeyLabel(rawKey: string): string {
	const k = rawKey.trim().toLowerCase();
	if (k === 'arrowleft') return 'ArrowLeft';
	if (k === 'arrowright') return 'ArrowRight';
	if (k === 'arrowup') return 'ArrowUp';
	if (k === 'arrowdown') return 'ArrowDown';
	if (k === ' ') return 'Space';
	if (k.length === 1) return k.toUpperCase();
	return rawKey;
}

function readKeybindsFromStorage(storage: Storage | null): Map<LainActionName, string> {
	const map = new Map<LainActionName, string>();
	for (const bind of LAIN_DEFAULT_KEYBINDS) {
		map.set(bind.action, bind.key);
	}
	if (!storage) return map;
	const raw = storage.getItem(LAIN_STORAGE_KEYS.keys);
	if (!raw) return map;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			for (let i = 0; i < LAIN_DEFAULT_KEYBINDS.length; i++) {
				const item = parsed[i];
				if (typeof item === 'string' && item.trim()) {
					map.set(LAIN_DEFAULT_KEYBINDS[i].action, item.trim().toLowerCase());
				}
			}
		} else if (parsed && typeof parsed === 'object') {
			const rec = parsed as Record<string, unknown>;
			for (const bind of LAIN_DEFAULT_KEYBINDS) {
				const direct = rec[bind.action] ?? rec[bind.action.toLowerCase()] ?? rec[String(bind.index)];
				if (typeof direct === 'string' && direct.trim()) {
					map.set(bind.action, direct.trim().toLowerCase());
				}
			}
		}
	} catch {
		// Keep defaults when stored keybind JSON is invalid.
	}
	return map;
}

function writeKeybindsToStorage(storage: Storage, map: Map<LainActionName, string>): void {
	const existing = storage.getItem(LAIN_STORAGE_KEYS.keys);
	if (existing) {
		try {
			const parsed: unknown = JSON.parse(existing);
			if (Array.isArray(parsed)) {
				const next = parsed.slice();
				for (const bind of LAIN_DEFAULT_KEYBINDS) {
					next[bind.index] = map.get(bind.action) ?? bind.key;
				}
				storage.setItem(LAIN_STORAGE_KEYS.keys, JSON.stringify(next));
				return;
			}
		} catch {
			// Fall through to object serialization.
		}
	}
	const out: Record<string, string> = {};
	for (const bind of LAIN_DEFAULT_KEYBINDS) {
		out[bind.action] = map.get(bind.action) ?? bind.key;
	}
	storage.setItem(LAIN_STORAGE_KEYS.keys, JSON.stringify(out));
}

function readGamepadBindsFromStorage(storage: Storage | null): Map<LainActionName, number> {
	const map = new Map<LainActionName, number>();
	for (const bind of LAIN_DEFAULT_GAMEPAD_BINDS) {
		map.set(bind.action, bind.buttonIndex);
	}
	if (!storage) return map;
	const raw = storage.getItem(LAIN_STORAGE_KEYS.gamepadKeys);
	if (!raw) return map;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			for (let i = 0; i < LAIN_DEFAULT_GAMEPAD_BINDS.length; i++) {
				const item = parsed[i];
				if (typeof item === 'number' && Number.isFinite(item)) {
					map.set(LAIN_DEFAULT_GAMEPAD_BINDS[i].action, Math.trunc(item));
				}
			}
		} else if (parsed && typeof parsed === 'object') {
			const rec = parsed as Record<string, unknown>;
			for (const bind of LAIN_DEFAULT_GAMEPAD_BINDS) {
				const direct = rec[bind.action] ?? rec[bind.action.toLowerCase()] ?? rec[String(bind.index)];
				if (typeof direct === 'number' && Number.isFinite(direct)) {
					map.set(bind.action, Math.trunc(direct));
				}
			}
		}
	} catch {
		// Keep defaults when stored gamepad JSON is invalid.
	}
	return map;
}

function writeGamepadBindsToStorage(storage: Storage, map: Map<LainActionName, number>): void {
	const existing = storage.getItem(LAIN_STORAGE_KEYS.gamepadKeys);
	if (existing) {
		try {
			const parsed: unknown = JSON.parse(existing);
			if (Array.isArray(parsed)) {
				const next = parsed.slice();
				for (const bind of LAIN_DEFAULT_GAMEPAD_BINDS) {
					next[bind.index] = map.get(bind.action) ?? bind.buttonIndex;
				}
				storage.setItem(LAIN_STORAGE_KEYS.gamepadKeys, JSON.stringify(next));
				return;
			}
		} catch {
			// Fall through to object serialization.
		}
	}
	const out: Record<string, number> = {};
	for (const bind of LAIN_DEFAULT_GAMEPAD_BINDS) {
		out[bind.action] = map.get(bind.action) ?? bind.buttonIndex;
	}
	storage.setItem(LAIN_STORAGE_KEYS.gamepadKeys, JSON.stringify(out));
}

function gamepadButtonLabel(buttonIndex: number): string {
	const found = LAIN_DEFAULT_GAMEPAD_BINDS.find((b) => b.buttonIndex === buttonIndex);
	if (found) return `${found.buttonName} (#${buttonIndex})`;
	return `Button #${buttonIndex}`;
}

export function openLainGame(api: DesktopAPI, icon: string = DEFAULT_LAIN_ICON): DesktopWindow {
	return api.openWindow({
		title: 'Serial Experiments Lain',
		appId: 'game-lain-psx',
		icon,
		width: 980,
		height: 720,
		minWidth: 680,
		minHeight: 480,
		position: 'center',
		frameless: true,
		render: (win) => {
			let closed = false;
			let activeView: LainViewId = 'start';
			let activeOptionsTab: LainOptionsTabId = 'general';
			let controlMode: LainControlMode = 'keyboard';
			let consoleOpen = false;
			let detachProxy: (() => void) | null = null;
			let consoleObserver: MutationObserver | null = null;
			let consolePollTimer = 0;
			let gamepadPollTimer = 0;
			let focusRaf = 0;
			let lastConsoleSignature = '';
			let lastBadgeCount = 0;
			let listeningAction: LainActionName | null = null;
			let listeningMode: LainControlMode | null = null;
			let listeningBtn: HTMLButtonElement | null = null;

			const root = el('div', 'vo-lain-root');
			root.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
			});

			// GTK3 CSD Headerbar
			const headerbar = el('div', 'vo-lain-headerbar');

			const headerLeft = el('div', 'vo-lain-header-left');
			const appIcon = el('img', 'vo-lain-app-icon');
			appIcon.src = icon;
			appIcon.alt = '';
			const appTitle = el('span', 'vo-lain-app-title', 'Lain');
			headerLeft.append(appIcon, appTitle);

			// Center segmented StackSwitcher (Main / Notes / Start / Options / Guide)
			const nav = el('nav', 'vo-lain-nav');
			nav.setAttribute('aria-label', 'Serial Experiments Lain views');
			const navButtons = new Map<LainViewId, HTMLButtonElement>();
			for (const item of NAV_ITEMS) {
				const btn = el('button', 'vo-lain-nav-btn', item.label);
				btn.type = 'button';
				btn.dataset.view = item.id;
				stopDrag(btn);
				btn.addEventListener('click', () => {
					setView(item.id);
				});
				navButtons.set(item.id, btn);
				nav.append(btn);
			}

			// Right actions + CSD window controls
			const headerRight = el('div', 'vo-lain-header-right');

			const consoleBtn = el('button', 'vo-lain-header-btn');
			consoleBtn.type = 'button';
			consoleBtn.title = 'Toggle Console';
			consoleBtn.setAttribute('aria-label', 'Toggle Console');
			consoleBtn.setAttribute('aria-expanded', 'false');
			consoleBtn.append(svgIcon(ICONS.console, 14));
			const consoleBadge = el('span', 'vo-lain-badge', '0');
			consoleBadge.hidden = true;
			consoleBtn.append(consoleBadge);
			stopDrag(consoleBtn);
			consoleBtn.addEventListener('click', () => {
				consoleOpen = !consoleOpen;
				consoleDrawer.hidden = !consoleOpen;
				consoleBtn.classList.toggle('active', consoleOpen);
				consoleBtn.setAttribute('aria-expanded', String(consoleOpen));
			});

			const fullscreenBtn = el('button', 'vo-lain-header-btn');
			fullscreenBtn.type = 'button';
			fullscreenBtn.title = 'Toggle Fullscreen';
			fullscreenBtn.setAttribute('aria-label', 'Toggle Fullscreen');
			fullscreenBtn.append(svgIcon(ICONS.fullscreen, 14));
			stopDrag(fullscreenBtn);
			fullscreenBtn.addEventListener('click', () => {
				win.toggleFullscreen?.();
			});

			const csdSep = el('div', 'vo-lain-csd-sep');

			const winControls = el('div', 'vo-lain-win-controls');

			const minBtn = el('button', 'vo-lain-win-btn vo-lain-win-min');
			minBtn.type = 'button';
			minBtn.setAttribute('aria-label', 'Minimize window');
			minBtn.append(svgIcon(ICONS.minimize, 14));
			stopDrag(minBtn);
			minBtn.addEventListener('click', () => {
				win.minimize();
			});

			const maxBtn = el('button', 'vo-lain-win-btn vo-lain-win-max');
			maxBtn.type = 'button';
			maxBtn.setAttribute('aria-label', 'Maximize window');
			maxBtn.append(svgIcon(ICONS.maximize, 14));
			stopDrag(maxBtn);
			maxBtn.addEventListener('click', () => {
				win.toggleMaximize();
			});

			const closeBtn = el('button', 'vo-lain-win-btn vo-lain-win-close');
			closeBtn.type = 'button';
			closeBtn.setAttribute('aria-label', 'Close Serial Experiments Lain');
			closeBtn.append(svgIcon(ICONS.close, 12));
			stopDrag(closeBtn);
			closeBtn.addEventListener('click', () => {
				win.close();
			});

			winControls.append(minBtn, maxBtn, closeBtn);
			headerRight.append(consoleBtn, fullscreenBtn, csdSep, winControls);
			headerbar.append(headerLeft, nav, headerRight);

			const unbindTitlebar = win.bindTitlebar(headerbar);

			// Main stage keeping the game iframe mounted underneath overlay panels
			const stage = el('div', 'vo-lain-stage');
			stage.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
			});

			const iframe = el('iframe', 'vo-lain-frame');
			iframe.title = 'Serial Experiments Lain';
			iframe.allow = IFRAME_ALLOW;
			iframe.setAttribute('allowfullscreen', 'true');
			stage.append(iframe);

			// Collapsible bottom GTK Console drawer
			const consoleDrawer = el('section', 'vo-lain-console-drawer');
			consoleDrawer.hidden = true;
			const consoleHeader = el('div', 'vo-lain-console-header');
			const consoleTitle = el('span', '', 'Console');
			const consoleCloseBtn = el('button', 'vo-lain-header-btn', 'Hide');
			consoleCloseBtn.type = 'button';
			consoleCloseBtn.addEventListener('click', () => {
				consoleOpen = false;
				consoleDrawer.hidden = true;
				consoleBtn.classList.remove('active');
				consoleBtn.setAttribute('aria-expanded', 'false');
			});
			consoleHeader.append(consoleTitle, consoleCloseBtn);
			const consoleBody = el('div', 'vo-lain-console-body');
			const consoleEmpty = el('div', 'vo-lain-console-entry', 'Waiting for game console output...');
			consoleBody.append(consoleEmpty);
			consoleDrawer.append(consoleHeader, consoleBody);

			// Stacked overlay panels (Main / Notes / Options / Guide)
			const mainPanel = el('div', 'vo-lain-overlay-panel');
			mainPanel.hidden = true;
			const notesPanel = el('div', 'vo-lain-overlay-panel');
			notesPanel.hidden = true;
			const optionsPanel = el('div', 'vo-lain-overlay-panel');
			optionsPanel.hidden = true;
			const guidePanel = el('div', 'vo-lain-overlay-panel');
			guidePanel.hidden = true;

			const panels = new Map<LainViewId, HTMLElement>([
				['main', mainPanel],
				['notes', notesPanel],
				['options', optionsPanel],
				['guide', guidePanel],
			]);

			const scheduleGameFocus = (): void => {
				if (closed || activeView !== 'start') return;
				focusGameFrame(iframe);
				if (typeof window.requestAnimationFrame === 'function') {
					if (focusRaf) window.cancelAnimationFrame(focusRaf);
					focusRaf = window.requestAnimationFrame(() => {
						focusRaf = 0;
						if (!closed && activeView === 'start') {
							focusGameFrame(iframe);
						}
					});
				}
			};

			const setView = (next: LainViewId): void => {
				activeView = next;
				for (const [id, btn] of navButtons.entries()) {
					const active = id === next;
					btn.classList.toggle('active', active);
					btn.setAttribute('aria-pressed', String(active));
				}
				for (const [id, panel] of panels.entries()) {
					panel.hidden = id !== next;
				}
				if (next !== 'options') {
					stopKeyCapture();
				} else {
					syncOptionsFromIframe();
				}
				if (next === 'start') {
					scheduleGameFocus();
				}
			};

			// Build Main view
			const buildMainPanel = (): void => {
				const inner = el('div', 'vo-lain-panel-inner');
				inner.append(el('h2', 'vo-lain-panel-title', 'Serial Experiments Lain (PSX)'));
				inner.append(el('p', 'vo-lain-panel-subtitle', LAIN_MAIN_INTRO.summary));
				inner.append(el('p', 'vo-lain-panel-subtitle', LAIN_MAIN_INTRO.note));

				const actionRow = el('div', 'vo-lain-row-actions');
				const startBtn = el('button', 'vo-lain-btn vo-lain-btn-suggested', 'Start / Resume Game');
				startBtn.type = 'button';
				startBtn.addEventListener('click', () => setView('start'));
				const notesLinkBtn = el('button', 'vo-lain-btn', 'Read Notes');
				notesLinkBtn.type = 'button';
				notesLinkBtn.addEventListener('click', () => setView('notes'));
				const guideLinkBtn = el('button', 'vo-lain-btn', 'Open Guide');
				guideLinkBtn.type = 'button';
				guideLinkBtn.addEventListener('click', () => setView('guide'));
				actionRow.append(startBtn, notesLinkBtn, guideLinkBtn);
				inner.append(actionRow);

				inner.append(el('h3', 'vo-lain-section-title', 'FAQ'));
				const faqBox = el('div', 'vo-lain-listbox');
				for (const item of LAIN_MAIN_FAQ) {
					const row = el('div', 'vo-lain-row vo-lain-row-stack');
					row.append(el('div', 'vo-lain-row-title', item.question));
					const desc = el('div', 'vo-lain-row-desc', item.answer);
					if (item.link) {
						desc.append(' ');
						const a = el('a', '', item.link.label);
						a.href = item.link.href;
						a.target = '_blank';
						a.rel = 'noopener noreferrer';
						desc.append(a);
					}
					row.append(desc);
					faqBox.append(row);
				}
				inner.append(faqBox);

				inner.append(el('h3', 'vo-lain-section-title', 'Credits'));
				const creditsBox = el('div', 'vo-lain-listbox');
				for (const credit of LAIN_CREDITS) {
					const row = el('div', 'vo-lain-row vo-lain-row-stack');
					row.append(el('div', 'vo-lain-row-title', credit.name));
					const desc = el('div', 'vo-lain-row-desc', credit.role);
					if (credit.link) {
						desc.append(' ');
						const a = el('a', '', credit.link.label);
						a.href = credit.link.href;
						a.target = '_blank';
						a.rel = 'noopener noreferrer';
						desc.append(a);
					}
					row.append(desc);
					creditsBox.append(row);
				}
				inner.append(creditsBox);

				mainPanel.append(inner);
			};

			// Build Notes view
			const buildNotesPanel = (): void => {
				const inner = el('div', 'vo-lain-panel-inner');
				inner.append(el('h2', 'vo-lain-panel-title', 'Notes'));
				const box = el('div', 'vo-lain-listbox');
				for (const section of LAIN_NOTES_SECTIONS) {
					const row = el('div', 'vo-lain-row vo-lain-row-stack');
					row.append(el('div', 'vo-lain-row-title', section.title));
					for (const p of section.paragraphs) {
						row.append(el('div', 'vo-lain-row-desc', p));
					}
					box.append(row);
				}
				inner.append(box);
				notesPanel.append(inner);
			};

			// Build Guide view
			const buildGuidePanel = (): void => {
				const inner = el('div', 'vo-lain-panel-inner');
				inner.append(el('h2', 'vo-lain-panel-title', 'Guide'));
				const box = el('div', 'vo-lain-listbox');
				for (const section of LAIN_GUIDE_SECTIONS) {
					const row = el('div', 'vo-lain-row vo-lain-row-stack');
					const heading = section.spoiler ? `${section.title} (Spoiler)` : section.title;
					row.append(el('div', 'vo-lain-row-title', heading));
					for (const p of section.paragraphs) {
						row.append(el('div', 'vo-lain-row-desc', p));
					}
					if (section.fileTypes && section.fileTypes.length > 0) {
						const typesList = el('div', 'vo-lain-listbox');
						for (const ft of section.fileTypes) {
							const ftRow = el('div', 'vo-lain-row');
							const meta = el('div', 'vo-lain-row-meta');
							meta.append(el('div', 'vo-lain-row-title', `${ft.name} (${ft.code})`));
							meta.append(el('div', 'vo-lain-row-desc', ft.description));
							ftRow.append(meta);
							typesList.append(ftRow);
						}
						row.append(typesList);
					}
					box.append(row);
				}
				inner.append(box);
				guidePanel.append(inner);
			};

			// Options state and DOM references
			const optionsStatus = el('div', 'vo-lain-status');
			optionsStatus.hidden = true;
			const setOptionsStatus = (message: string | null): void => {
				if (!message) {
					optionsStatus.hidden = true;
					optionsStatus.textContent = '';
					return;
				}
				optionsStatus.textContent = message;
				optionsStatus.hidden = false;
			};

			const langButtons = new Map<string, HTMLButtonElement>();
			let selectedLang = 'en';
			let keybinds = readKeybindsFromStorage(null);
			let gamepadBinds = readGamepadBindsFromStorage(null);
			let ssknValue = 0;
			let gateValue = 0;

			const controlsListBox = el('div', 'vo-lain-listbox');
			const ssknValEl = el('span', 'vo-lain-spin-val', '0');
			const gateValEl = el('span', 'vo-lain-spin-val', '0');
			const resetSaveBtn = el('button', 'vo-lain-btn vo-lain-btn-destructive', 'Reset Save');
			const confirmResetRow = el('div', 'vo-lain-row-actions');
			confirmResetRow.hidden = true;

			const reloadGameIframe = (): void => {
				try {
					const winRef = iframe.contentWindow;
					if (winRef && tryGetIframeStorage(iframe)) {
						winRef.location.reload();
						return;
					}
				} catch {
					// Fall back to remounting via Stomp proxy below.
				}
				detachProxy?.();
				detachProxy = null;
				void mountGame();
			};

			const stopKeyCapture = (): void => {
				if (listeningBtn) {
					listeningBtn.classList.remove('listening');
				}
				listeningAction = null;
				listeningMode = null;
				listeningBtn = null;
				if (gamepadPollTimer) {
					window.clearInterval(gamepadPollTimer);
					gamepadPollTimer = 0;
				}
			};

			const onKeyCaptureDown = (ev: KeyboardEvent): void => {
				if (!listeningAction || listeningMode !== 'keyboard') return;
				ev.preventDefault();
				ev.stopPropagation();
				const action = listeningAction;
				if (ev.key === 'Escape') {
					stopKeyCapture();
					renderControlsRows();
					setOptionsStatus('Keybind capture cancelled.');
					return;
				}
				const storage = tryGetIframeStorage(iframe);
				if (!storage) {
					stopKeyCapture();
					renderControlsRows();
					setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
					return;
				}
				const normalized = ev.key.toLowerCase();
				keybinds.set(action, normalized);
				writeKeybindsToStorage(storage, keybinds);
				stopKeyCapture();
				renderControlsRows();
				setOptionsStatus(`Bound ${action} to ${formatKeyLabel(normalized)}. Reload the game if active bindings do not refresh.`);
			};

			window.addEventListener('keydown', onKeyCaptureDown, true);

			const startGamepadCapture = (action: LainActionName, btn: HTMLButtonElement): void => {
				stopKeyCapture();
				listeningAction = action;
				listeningMode = 'controller';
				listeningBtn = btn;
				btn.classList.add('listening');
				btn.textContent = 'Press button...';
				setOptionsStatus(`Waiting for controller button for ${action}. Click again or press Escape to cancel.`);
				gamepadPollTimer = window.setInterval(() => {
					if (closed || listeningMode !== 'controller' || !listeningAction) {
						stopKeyCapture();
						return;
					}
					const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
					for (const pad of pads) {
						if (!pad) continue;
						for (let i = 0; i < pad.buttons.length; i++) {
							if (pad.buttons[i]?.pressed) {
								const storage = tryGetIframeStorage(iframe);
								if (!storage) {
									stopKeyCapture();
									renderControlsRows();
									setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
									return;
								}
								gamepadBinds.set(action, i);
								writeGamepadBindsToStorage(storage, gamepadBinds);
								stopKeyCapture();
								renderControlsRows();
								setOptionsStatus(`Bound ${action} to ${gamepadButtonLabel(i)}.`);
								return;
							}
						}
					}
				}, 80);
			};

			const renderControlsRows = (): void => {
				controlsListBox.replaceChildren();
				if (controlMode === 'keyboard') {
					for (const bind of LAIN_DEFAULT_KEYBINDS) {
						const row = el('div', 'vo-lain-row');
						const meta = el('div', 'vo-lain-row-meta');
						meta.append(el('div', 'vo-lain-row-title', `${bind.action} (${bind.icon})`));
						meta.append(el('div', 'vo-lain-row-desc', bind.description));
						const currentKey = keybinds.get(bind.action) ?? bind.key;
						const keyBtn = el(
							'button',
							'vo-lain-key-btn',
							listeningAction === bind.action && listeningMode === 'keyboard'
								? 'Press key...'
								: formatKeyLabel(currentKey),
						);
						keyBtn.type = 'button';
						if (listeningAction === bind.action && listeningMode === 'keyboard') {
							keyBtn.classList.add('listening');
						}
						keyBtn.addEventListener('click', () => {
							if (listeningAction === bind.action && listeningMode === 'keyboard') {
								stopKeyCapture();
								renderControlsRows();
								return;
							}
							stopKeyCapture();
							listeningAction = bind.action;
							listeningMode = 'keyboard';
							listeningBtn = keyBtn;
							keyBtn.classList.add('listening');
							keyBtn.textContent = 'Press key...';
							setOptionsStatus(`Press a key for ${bind.action} (Escape cancels).`);
						});
						row.append(meta, keyBtn);
						controlsListBox.append(row);
					}
				} else {
					for (const bind of LAIN_DEFAULT_GAMEPAD_BINDS) {
						const row = el('div', 'vo-lain-row');
						const meta = el('div', 'vo-lain-row-meta');
						meta.append(el('div', 'vo-lain-row-title', `${bind.action} (${bind.icon})`));
						meta.append(el('div', 'vo-lain-row-desc', bind.description));
						const currentBtn = gamepadBinds.get(bind.action) ?? bind.buttonIndex;
						const gpBtn = el(
							'button',
							'vo-lain-key-btn',
							listeningAction === bind.action && listeningMode === 'controller'
								? 'Press button...'
								: gamepadButtonLabel(currentBtn),
						);
						gpBtn.type = 'button';
						if (listeningAction === bind.action && listeningMode === 'controller') {
							gpBtn.classList.add('listening');
						}
						gpBtn.addEventListener('click', () => {
							if (listeningAction === bind.action && listeningMode === 'controller') {
								stopKeyCapture();
								renderControlsRows();
								return;
							}
							startGamepadCapture(bind.action, gpBtn);
						});
						row.append(meta, gpBtn);
						controlsListBox.append(row);
					}
				}
			};

			const syncLangButtons = (): void => {
				for (const [code, btn] of langButtons.entries()) {
					const active = code === selectedLang;
					btn.classList.toggle('active', active);
					btn.setAttribute('aria-pressed', String(active));
				}
			};

			const syncOptionsFromIframe = (): void => {
				const storage = tryGetIframeStorage(iframe);
				if (!storage) {
					setOptionsStatus('Game storage is unavailable until the game frame finishes loading (or if cross-origin).');
					syncLangButtons();
					renderControlsRows();
					ssknValEl.textContent = String(ssknValue);
					gateValEl.textContent = String(gateValue);
					return;
				}
				const storedLang = storage.getItem(LAIN_STORAGE_KEYS.lang);
				if (storedLang && LAIN_LANGUAGES.some((l) => l.code === storedLang)) {
					selectedLang = storedLang;
				}
				keybinds = readKeybindsFromStorage(storage);
				gamepadBinds = readGamepadBindsFromStorage(storage);
				const saveObj = parseJsonObject(storage.getItem(LAIN_STORAGE_KEYS.save));
				if (saveObj) {
					ssknValue = readNumericField(saveObj, ['ssknLevel', 'SSkn', 'sskn', 'sskn_level'], 0);
					gateValue = readNumericField(saveObj, ['gateLevel', 'GaTE', 'gate', 'gate_level'], 0);
				} else {
					ssknValue = 0;
					gateValue = 0;
				}
				ssknValEl.textContent = String(ssknValue);
				gateValEl.textContent = String(gateValue);
				syncLangButtons();
				renderControlsRows();
			};

			// Build Options view
			const buildOptionsPanel = (): void => {
				const inner = el('div', 'vo-lain-panel-inner');
				inner.append(el('h2', 'vo-lain-panel-title', 'Options'));

				const subtabs = el('div', 'vo-lain-subtabs');
				const subtabButtons = new Map<LainOptionsTabId, HTMLButtonElement>();
				const subtabBodies = new Map<LainOptionsTabId, HTMLElement>();

				const setOptionsTab = (tabId: LainOptionsTabId): void => {
					activeOptionsTab = tabId;
					for (const [id, btn] of subtabButtons.entries()) {
						btn.classList.toggle('active', id === tabId);
					}
					for (const [id, body] of subtabBodies.entries()) {
						body.hidden = id !== tabId;
					}
					if (tabId !== 'controls') stopKeyCapture();
					syncOptionsFromIframe();
				};

				for (const tab of OPTIONS_TABS) {
					const btn = el('button', 'vo-lain-subtab', tab.label);
					btn.type = 'button';
					btn.addEventListener('click', () => setOptionsTab(tab.id));
					subtabButtons.set(tab.id, btn);
					subtabs.append(btn);
				}

				inner.append(subtabs, optionsStatus);

				// General & Language sub-tab
				const generalBody = el('div', 'vo-lain-panel-inner');
				const langBox = el('div', 'vo-lain-listbox');
				const langRow = el('div', 'vo-lain-row vo-lain-row-stack');
				langRow.append(el('div', 'vo-lain-row-title', 'Subtitle Language'));
				langRow.append(el('div', 'vo-lain-row-desc', `Stored in ${LAIN_STORAGE_KEYS.lang} inside the game frame.`));
				const langGrid = el('div', 'vo-lain-lang-grid');
				for (const lang of LAIN_LANGUAGES) {
					const btn = el('button', 'vo-lain-lang-btn', lang.label);
					btn.type = 'button';
					btn.dataset.lang = lang.code;
					btn.addEventListener('click', () => {
						selectedLang = lang.code;
						syncLangButtons();
						const storage = tryGetIframeStorage(iframe);
						if (!storage) {
							setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
							return;
						}
						storage.setItem(LAIN_STORAGE_KEYS.lang, lang.code);
						setOptionsStatus(`Language set to ${lang.label} (${lang.code}). Click Save & Reload Game to apply.`);
					});
					langButtons.set(lang.code, btn);
					langGrid.append(btn);
				}
				langRow.append(langGrid);
				langBox.append(langRow);

				const langActionRow = el('div', 'vo-lain-row-actions');
				const saveReloadBtn = el('button', 'vo-lain-btn vo-lain-btn-suggested', 'Save & Reload Game');
				saveReloadBtn.type = 'button';
				saveReloadBtn.addEventListener('click', () => {
					const storage = tryGetIframeStorage(iframe);
					if (!storage) {
						setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
						return;
					}
					storage.setItem(LAIN_STORAGE_KEYS.lang, selectedLang);
					setOptionsStatus(`Saved language (${selectedLang}) and reloading game.`);
					reloadGameIframe();
					setView('start');
				});
				langActionRow.append(saveReloadBtn);
				generalBody.append(langBox, langActionRow);
				subtabBodies.set('general', generalBody);

				// Controls sub-tab
				const controlsBody = el('div', 'vo-lain-panel-inner');
				controlsBody.hidden = true;
				const modeBar = el('div', 'vo-lain-row-actions');
				const kbModeBtn = el('button', 'vo-lain-btn vo-lain-btn-suggested', 'Keyboard');
				kbModeBtn.type = 'button';
				const gpModeBtn = el('button', 'vo-lain-btn', 'Controller');
				gpModeBtn.type = 'button';
				const resetKeysBtn = el('button', 'vo-lain-btn', 'Reset Keybindings');
				resetKeysBtn.type = 'button';

				const updateModeButtons = (): void => {
					kbModeBtn.classList.toggle('vo-lain-btn-suggested', controlMode === 'keyboard');
					gpModeBtn.classList.toggle('vo-lain-btn-suggested', controlMode === 'controller');
				};

				kbModeBtn.addEventListener('click', () => {
					stopKeyCapture();
					controlMode = 'keyboard';
					updateModeButtons();
					renderControlsRows();
				});
				gpModeBtn.addEventListener('click', () => {
					stopKeyCapture();
					controlMode = 'controller';
					updateModeButtons();
					renderControlsRows();
				});
				resetKeysBtn.addEventListener('click', () => {
					stopKeyCapture();
					const storage = tryGetIframeStorage(iframe);
					if (!storage) {
						setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
						return;
					}
					if (controlMode === 'keyboard') {
						keybinds = new Map(LAIN_DEFAULT_KEYBINDS.map((b) => [b.action, b.key]));
						writeKeybindsToStorage(storage, keybinds);
						setOptionsStatus('Reset keyboard bindings to defaults.');
					} else {
						gamepadBinds = new Map(LAIN_DEFAULT_GAMEPAD_BINDS.map((b) => [b.action, b.buttonIndex]));
						writeGamepadBindsToStorage(storage, gamepadBinds);
						setOptionsStatus('Reset controller bindings to defaults.');
					}
					renderControlsRows();
				});

				modeBar.append(kbModeBtn, gpModeBtn, resetKeysBtn);
				controlsBody.append(modeBar, controlsListBox);
				subtabBodies.set('controls', controlsBody);

				// Save Data sub-tab
				const saveDataBody = el('div', 'vo-lain-panel-inner');
				saveDataBody.hidden = true;
				const saveBox = el('div', 'vo-lain-listbox');

				// Export JSON
				const exportRow = el('div', 'vo-lain-row');
				const exportMeta = el('div', 'vo-lain-row-meta');
				exportMeta.append(el('div', 'vo-lain-row-title', 'Export Save Data'));
				exportMeta.append(el('div', 'vo-lain-row-desc', `Download ${LAIN_STORAGE_KEYS.save} as a JSON file.`));
				const exportBtn = el('button', 'vo-lain-btn', 'Export JSON');
				exportBtn.type = 'button';
				exportBtn.addEventListener('click', () => {
					const storage = tryGetIframeStorage(iframe);
					if (!storage) {
						setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
						return;
					}
					const raw = storage.getItem(LAIN_STORAGE_KEYS.save);
					if (!raw) {
						setOptionsStatus('No save data found to export yet.');
						return;
					}
					const blob = new Blob([raw], { type: 'application/json' });
					const url = URL.createObjectURL(blob);
					const a = el('a');
					a.href = url;
					a.download = 'lain-save.json';
					a.click();
					URL.revokeObjectURL(url);
					setOptionsStatus('Exported save data to lain-save.json.');
				});
				exportRow.append(exportMeta, exportBtn);

				// Import JSON
				const importRow = el('div', 'vo-lain-row');
				const importMeta = el('div', 'vo-lain-row-meta');
				importMeta.append(el('div', 'vo-lain-row-title', 'Import Save Data'));
				importMeta.append(el('div', 'vo-lain-row-desc', 'Load a previously exported JSON save file.'));
				const importInput = el('input');
				importInput.type = 'file';
				importInput.accept = '.json,application/json';
				importInput.hidden = true;
				importInput.addEventListener('change', () => {
					const file = importInput.files?.[0];
					importInput.value = '';
					if (!file) return;
					const reader = new FileReader();
					reader.onload = () => {
						const storage = tryGetIframeStorage(iframe);
						if (!storage) {
							setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
							return;
						}
						const text = typeof reader.result === 'string' ? reader.result : '';
						try {
							const parsed: unknown = JSON.parse(text);
							if (!parsed || typeof parsed !== 'object') {
								throw new Error('Save JSON must be an object.');
							}
							storage.setItem(LAIN_STORAGE_KEYS.save, JSON.stringify(parsed));
							syncOptionsFromIframe();
							setOptionsStatus(`Imported ${file.name} and reloading game.`);
							reloadGameIframe();
						} catch (err) {
							setOptionsStatus(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
						}
					};
					reader.readAsText(file);
				});
				const importBtn = el('button', 'vo-lain-btn', 'Import JSON');
				importBtn.type = 'button';
				importBtn.addEventListener('click', () => importInput.click());
				importRow.append(importMeta, importBtn, importInput);

				// Unstuck
				const unstuckRow = el('div', 'vo-lain-row');
				const unstuckMeta = el('div', 'vo-lain-row-meta');
				unstuckMeta.append(el('div', 'vo-lain-row-title', 'Unstuck'));
				unstuckMeta.append(el('div', 'vo-lain-row-desc', 'Clear saved position/node lock if stuck and reload the game.'));
				const unstuckBtn = el('button', 'vo-lain-btn', 'Unstuck');
				unstuckBtn.type = 'button';
				unstuckBtn.addEventListener('click', () => {
					const storage = tryGetIframeStorage(iframe);
					if (!storage) {
						setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
						return;
					}
					const saveObj = parseJsonObject(storage.getItem(LAIN_STORAGE_KEYS.save)) ?? {};
					delete saveObj.position;
					delete saveObj.playerPosition;
					delete saveObj.currentNode;
					delete saveObj.nodeId;
					delete saveObj.stuck;
					storage.setItem(LAIN_STORAGE_KEYS.save, JSON.stringify(saveObj));
					setOptionsStatus('Cleared transient position state and reloading game.');
					reloadGameIframe();
				});
				unstuckRow.append(unstuckMeta, unstuckBtn);

				// Reset Save (inline confirmation, never alert/confirm)
				const resetRow = el('div', 'vo-lain-row');
				const resetMeta = el('div', 'vo-lain-row-meta');
				resetMeta.append(el('div', 'vo-lain-row-title', 'Reset Save'));
				resetMeta.append(el('div', 'vo-lain-row-desc', `Delete ${LAIN_STORAGE_KEYS.save} and restart fresh.`));
				resetSaveBtn.type = 'button';

				const confirmYesBtn = el('button', 'vo-lain-btn vo-lain-btn-destructive', 'Confirm Reset');
				confirmYesBtn.type = 'button';
				const confirmCancelBtn = el('button', 'vo-lain-btn', 'Cancel');
				confirmCancelBtn.type = 'button';
				confirmResetRow.append(confirmYesBtn, confirmCancelBtn);

				resetSaveBtn.addEventListener('click', () => {
					resetSaveBtn.hidden = true;
					confirmResetRow.hidden = false;
				});
				confirmCancelBtn.addEventListener('click', () => {
					confirmResetRow.hidden = true;
					resetSaveBtn.hidden = false;
				});
				confirmYesBtn.addEventListener('click', () => {
					confirmResetRow.hidden = true;
					resetSaveBtn.hidden = false;
					const storage = tryGetIframeStorage(iframe);
					if (!storage) {
						setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
						return;
					}
					storage.removeItem(LAIN_STORAGE_KEYS.save);
					syncOptionsFromIframe();
					setOptionsStatus('Save data cleared and reloading game.');
					reloadGameIframe();
				});

				const resetActions = el('div', 'vo-lain-row-actions');
				resetActions.append(resetSaveBtn, confirmResetRow);
				resetRow.append(resetMeta, resetActions);

				saveBox.append(exportRow, importRow, unstuckRow, resetRow);
				saveDataBody.append(saveBox);
				subtabBodies.set('save-data', saveDataBody);

				// Save Editor sub-tab
				const editorBody = el('div', 'vo-lain-panel-inner');
				editorBody.hidden = true;
				const editorBox = el('div', 'vo-lain-listbox');

				const makeSpinRow = (
					label: string,
					desc: string,
					valEl: HTMLElement,
					getVal: () => number,
					setVal: (v: number) => void,
				): HTMLElement => {
					const row = el('div', 'vo-lain-row');
					const meta = el('div', 'vo-lain-row-meta');
					meta.append(el('div', 'vo-lain-row-title', label));
					meta.append(el('div', 'vo-lain-row-desc', desc));

					const spin = el('div', 'vo-lain-spin');
					valEl.textContent = String(getVal());
					const minusBtn = el('button', 'vo-lain-spin-btn', '-');
					minusBtn.type = 'button';
					minusBtn.setAttribute('aria-label', `Decrease ${label}`);
					minusBtn.addEventListener('click', () => {
						const next = Math.max(0, getVal() - 1);
						setVal(next);
						valEl.textContent = String(next);
					});
					const plusBtn = el('button', 'vo-lain-spin-btn', '+');
					plusBtn.type = 'button';
					plusBtn.setAttribute('aria-label', `Increase ${label}`);
					plusBtn.addEventListener('click', () => {
						const next = Math.min(99, getVal() + 1);
						setVal(next);
						valEl.textContent = String(next);
					});
					spin.append(valEl, minusBtn, plusBtn);
					row.append(meta, spin);
					return row;
				};

				const ssknRow = makeSpinRow(
					'SSkn Level',
					'Saisei-kun upgrade level stored in save JSON.',
					ssknValEl,
					() => ssknValue,
					(v) => {
						ssknValue = v;
					},
				);
				const gateRow = makeSpinRow(
					'GaTE Level',
					'Gate Pass level stored in save JSON.',
					gateValEl,
					() => gateValue,
					(v) => {
						gateValue = v;
					},
				);
				editorBox.append(ssknRow, gateRow);

				const applyRow = el('div', 'vo-lain-row-actions');
				const applyBtn = el('button', 'vo-lain-btn vo-lain-btn-suggested', 'Apply Changes');
				applyBtn.type = 'button';
				applyBtn.addEventListener('click', () => {
					const storage = tryGetIframeStorage(iframe);
					if (!storage) {
						setOptionsStatus('Game storage is unavailable until the game frame finishes loading.');
						return;
					}
					const saveObj = parseJsonObject(storage.getItem(LAIN_STORAGE_KEYS.save)) ?? {};
					writeNumericField(saveObj, ['ssknLevel', 'SSkn', 'sskn', 'sskn_level'], ssknValue);
					writeNumericField(saveObj, ['gateLevel', 'GaTE', 'gate', 'gate_level'], gateValue);
					storage.setItem(LAIN_STORAGE_KEYS.save, JSON.stringify(saveObj));
					setOptionsStatus(`Applied SSkn Level=${ssknValue}, GaTE Level=${gateValue} to ${LAIN_STORAGE_KEYS.save}.`);
				});
				applyRow.append(applyBtn);

				editorBody.append(editorBox, applyRow);
				subtabBodies.set('save-editor', editorBody);

				inner.append(generalBody, controlsBody, saveDataBody, editorBody);
				optionsPanel.append(inner);
				setOptionsTab(activeOptionsTab);
			};

			// Inject GTK-friendly CSS into same-origin proxied game.html and hide upstream header bar.
			const injectGameStyles = (doc: Document): void => {
				if (doc.getElementById(INJECT_STYLE_ID)) return;
				const style = doc.createElement('style');
				style.id = INJECT_STYLE_ID;
				style.textContent = [
					'#header-bar, #console-modal { display: none !important; }',
					'html, body, #app, #game-container { width: 100% !important; height: 100% !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: #000000 !important; overflow: hidden !important; }',
				].join('\n');
				doc.head.append(style);
			};

			// Mirror #console-modal-content and #console-badge from the game frame.
			const syncConsoleFromIframe = (): void => {
				const doc = tryGetIframeDoc(iframe);
				if (!doc) return;
				const badgeEl = doc.getElementById('console-badge');
				const badgeText = badgeEl?.textContent?.trim() ?? '';
				const parsedCount = Number.parseInt(badgeText, 10);
				const contentEl = doc.getElementById('console-modal-content');
				const rawText = contentEl?.textContent?.trim() ?? '';
				const lines = rawText
					? rawText
							.split(/\r?\n/)
							.map((line) => line.trim())
							.filter(Boolean)
					: [];
				const count = Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : lines.length;
				if (count !== lastBadgeCount) {
					lastBadgeCount = count;
					consoleBadge.textContent = String(count);
					consoleBadge.hidden = count <= 0;
				}
				const signature = `${count}|${rawText}`;
				if (signature !== lastConsoleSignature) {
					lastConsoleSignature = signature;
					consoleBody.replaceChildren();
					if (lines.length === 0) {
						consoleBody.append(el('div', 'vo-lain-console-entry', 'No console messages yet.'));
					} else {
						for (const line of lines) {
							consoleBody.append(el('div', 'vo-lain-console-entry', line));
						}
						consoleBody.scrollTop = consoleBody.scrollHeight;
					}
				}
			};

			const onIframeLoad = (): void => {
				if (closed) return;
				const doc = tryGetIframeDoc(iframe);
				if (doc) {
					injectGameStyles(doc);
					consoleObserver?.disconnect();
					const target = doc.getElementById('console-modal-content') ?? doc.body;
					if (target && typeof MutationObserver !== 'undefined') {
						consoleObserver = new MutationObserver(() => {
							syncConsoleFromIframe();
						});
						consoleObserver.observe(target, { childList: true, subtree: true, characterData: true });
					}
				}
				const storage = tryGetIframeStorage(iframe);
				if (storage) {
					try {
						storage.setItem(LAIN_STORAGE_KEYS.dropdown, 'false');
					} catch {
						// Ignore storage quota or security errors.
					}
				}
				syncConsoleFromIframe();
				if (activeView === 'options') {
					syncOptionsFromIframe();
				} else if (activeView === 'start') {
					scheduleGameFocus();
				}
			};

			iframe.addEventListener('load', onIframeLoad);
			consolePollTimer = window.setInterval(() => {
				if (!closed) syncConsoleFromIframe();
			}, 1000);

			const mountGame = async (): Promise<void> => {
				try {
					const cleanup = await mountProxiedWebview(iframe, LAIN_GAME_URL, () => !closed);
					if (closed) {
						cleanup();
						return;
					}
					detachProxy = cleanup;
				} catch (error) {
					if (!closed) {
						stage.append(
							browserErrorPage(
								LAIN_GAME_URL,
								String(error instanceof Error ? error.message : error),
							),
						);
					}
				}
			};

			buildMainPanel();
			buildNotesPanel();
			buildOptionsPanel();
			buildGuidePanel();

			stage.append(mainPanel, notesPanel, optionsPanel, guidePanel);
			root.append(headerbar, stage, consoleDrawer);
			win.content.replaceChildren(root);
			setView('start');

			void mountGame();

			return () => {
				closed = true;
				stopKeyCapture();
				if (focusRaf && typeof window.cancelAnimationFrame === 'function') {
					window.cancelAnimationFrame(focusRaf);
					focusRaf = 0;
				}
				window.removeEventListener('keydown', onKeyCaptureDown, true);
				if (consolePollTimer) {
					window.clearInterval(consolePollTimer);
					consolePollTimer = 0;
				}
				consoleObserver?.disconnect();
				consoleObserver = null;
				iframe.removeEventListener('load', onIframeLoad);
				detachProxy?.();
				detachProxy = null;
				unbindTitlebar();
				iframe.remove();
			};
		},
	});
}
