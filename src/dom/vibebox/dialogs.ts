// vibeBox shared VirtualBox 7.0 dialogs: UIAboutDialog, confirmation/warning windows, and child-dialog lifecycle tracking.
import type { DesktopAPI, DesktopWindow } from '../types';
import { assetUrl } from '../types';
import { QPushButton, QWidget } from '../../vqt';
import { formatCompactBuildAge } from '../xfceSettings';

declare const __VIBEOS_BUILD_TIME__: number | undefined;

function readVibeosBuildTime(): number {
	if (typeof __VIBEOS_BUILD_TIME__ === 'number' && Number.isFinite(__VIBEOS_BUILD_TIME__)) {
		return __VIBEOS_BUILD_TIME__;
	}
	const fallback = (globalThis as { __VIBEOS_BUILD_TIME__?: unknown }).__VIBEOS_BUILD_TIME__;
	return typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : 0;
}

export const VBOX_WINDOW_ICON = '/vibebox-icons/VirtualBox_16px.png';

const SUPPRESSED_WARNINGS_KEY = 'vibebox.suppressedWarnings';

export type VibeBoxWarningKey =
	| 'confirmReset'
	| 'confirmDiscard'
	| 'confirmRemoveVm'
	| 'confirmScaledMode'
	| 'confirmFullscreenMode';

// Tracks transient child dialog windows for a parent window so closing the parent closes all children.
export class ChildDialogTracker {
	private readonly openDialogs = new Set<DesktopWindow>();

	add(win: DesktopWindow): void {
		this.openDialogs.add(win);
	}

	remove(win: DesktopWindow): void {
		this.openDialogs.delete(win);
	}

	hasOpen(): boolean {
		return this.openDialogs.size > 0;
	}

	closeAll(): void {
		for (const win of [...this.openDialogs]) {
			this.openDialogs.delete(win);
			win.close();
		}
	}
}

// Closes a modal DesktopWindow cleanly when Escape is pressed while it is active or focused.
export function bindDialogEscape(win: DesktopWindow, onEscape?: () => void): () => void {
	const onKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape') return;
		const activeEl = document.activeElement;
		if (!win.element.contains(activeEl) && !win.element.classList.contains('vo-active')) return;
		event.preventDefault();
		event.stopPropagation();
		onEscape?.();
		win.close();
	};
	window.addEventListener('keydown', onKeyDown, true);
	return () => {
		window.removeEventListener('keydown', onKeyDown, true);
	};
}

function readSuppressedMap(): Record<string, boolean> {
	try {
		const raw = localStorage.getItem(SUPPRESSED_WARNINGS_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as unknown;
		if (parsed && typeof parsed === 'object') {
			return parsed as Record<string, boolean>;
		}
	} catch {
		// localStorage unavailable or malformed
	}
	return {};
}

function writeSuppressedMap(map: Record<string, boolean>): void {
	try {
		localStorage.setItem(SUPPRESSED_WARNINGS_KEY, JSON.stringify(map));
	} catch {
		// ignore storage quota or privacy restrictions
	}
}

export function isWarningSuppressed(key: VibeBoxWarningKey): boolean {
	return readSuppressedMap()[key] === true;
}

export function setWarningSuppressed(key: VibeBoxWarningKey, suppressed: boolean): void {
	const map = readSuppressedMap();
	if (suppressed) map[key] = true;
	else delete map[key];
	writeSuppressedMap(map);
}

export function resetAllWarnings(): void {
	try {
		localStorage.removeItem(SUPPRESSED_WARNINGS_KEY);
	} catch {
		// ignore storage errors
	}
}

// Builds the authentic VirtualBox UIAboutDialog graphic banner and copyright block.
export function buildAboutDialogContent(): HTMLElement {
	const wrap = document.createElement('div');
	wrap.className = 'vibebox-about-dialog';

	const banner = document.createElement('div');
	banner.className = 'vibebox-about-banner';

	// Clean blue/white VirtualBox-inspired SVG technical backdrop
	const svgNs = 'http://www.w3.org/2000/svg';
	const bgSvg = document.createElementNS(svgNs, 'svg');
	bgSvg.setAttribute('class', 'vibebox-about-banner-bg');
	bgSvg.setAttribute('viewBox', '0 0 460 156');
	bgSvg.setAttribute('preserveAspectRatio', 'none');
	bgSvg.setAttribute('aria-hidden', 'true');
	bgSvg.innerHTML =
		'<defs>' +
		'<linearGradient id="vbAboutGrad" x1="0" y1="0" x2="1" y2="1">' +
		'<stop offset="0%" stop-color="#194f94"/>' +
		'<stop offset="58%" stop-color="#2a72c4"/>' +
		'<stop offset="100%" stop-color="#e9f2fc"/>' +
		'</linearGradient>' +
		'</defs>' +
		'<rect width="460" height="156" fill="url(#vbAboutGrad)"/>' +
		'<path d="M0 112 C120 82 260 138 460 92 L460 156 L0 156 Z" fill="rgba(255,255,255,0.22)"/>' +
		'<path d="M0 128 C150 104 290 148 460 118 L460 156 L0 156 Z" fill="rgba(255,255,255,0.88)"/>' +
		'<g stroke="rgba(255,255,255,0.14)" stroke-width="1" fill="none">' +
		'<line x1="0" y1="32" x2="460" y2="32"/>' +
		'<line x1="0" y1="64" x2="460" y2="64"/>' +
		'<line x1="0" y1="96" x2="460" y2="96"/>' +
		'<line x1="92" y1="0" x2="92" y2="156"/>' +
		'<line x1="184" y1="0" x2="184" y2="156"/>' +
		'<line x1="276" y1="0" x2="276" y2="156"/>' +
		'<line x1="368" y1="0" x2="368" y2="156"/>' +
		'</g>';

	const bannerContent = document.createElement('div');
	bannerContent.className = 'vibebox-about-banner-inner';

	const logo = document.createElement('img');
	logo.className = 'vb-icon vibebox-about-logo';
	logo.src = assetUrl('/vibebox-icons/VirtualBox_64px.png');
	logo.width = 64;
	logo.height = 64;
	logo.alt = 'vibeBox';
	logo.draggable = false;

	const titleBlock = document.createElement('div');
	titleBlock.className = 'vibebox-about-titles';

	const titleEl = document.createElement('div');
	titleEl.className = 'vibebox-about-title';
	titleEl.textContent = 'vibeBox';

	const versionEl = document.createElement('div');
	versionEl.className = 'vibebox-about-version';
	versionEl.textContent = 'Version 7.0.20 (vibeDOS)';

	titleBlock.append(titleEl, versionEl);
	bannerContent.append(logo, titleBlock);
	banner.append(bgSvg, bannerContent);

	const copyWrap = document.createElement('div');
	copyWrap.className = 'vibebox-about-copy';

	const copyLine = document.createElement('p');
	copyLine.className = 'vibebox-about-copy-line';
	copyLine.textContent = 'Copyright (C) vibeOS Project. Powered by the vibeDOS x86 engine.';

	const licenseLine = document.createElement('p');
	licenseLine.className = 'vibebox-about-license';
	licenseLine.textContent =
		'VirtualBox UI artwork is licensed under GPL-3.0.';

	const buildTime = readVibeosBuildTime();
	let buildRow: HTMLParagraphElement | null = null;
	if (buildTime > 0) {
		buildRow = document.createElement('p');
		buildRow.className = 'vibebox-about-license vibebox-about-build-age';
		buildRow.textContent = `Build: ${formatCompactBuildAge(buildTime)}`;
		copyWrap.append(copyLine, licenseLine, buildRow);
	} else {
		copyWrap.append(copyLine, licenseLine);
	}
	wrap.append(banner, copyWrap);
	return wrap;
}

export interface DialogWindowOptions {
	tracker?: ChildDialogTracker;
	onClose?: () => void;
}

// Opens UIAboutDialog as a transient modal DesktopWindow (used by Manager and Runtime).
export function openAboutWindowDialog(
	api: DesktopAPI,
	parentWindow: DesktopWindow,
	options?: DialogWindowOptions
): DesktopWindow {
	let winRef: DesktopWindow | null = null;
	const win = api.openWindow({
		title: 'About vibeBox',
		icon: VBOX_WINDOW_ICON,
		width: 440,
		height: 300,
		resizable: false,
		position: 'center',
		render: (w) => {
			winRef = w;
			options?.tracker?.add(w);

			const root = new QWidget();
			root.element.classList.add('vibebox-settings', 'vibebox-about-window');

			const content = buildAboutDialogContent();
			const buildTime = readVibeosBuildTime();
			const buildRow = content.querySelector<HTMLParagraphElement>('.vibebox-about-build-age');
			let buildTimer: number | null = null;
			if (buildTime > 0 && buildRow) {
				buildTimer = window.setInterval(() => {
					if (!buildRow.isConnected) {
						if (buildTimer !== null) {
							window.clearInterval(buildTimer);
							buildTimer = null;
						}
						return;
					}
					buildRow.textContent = `Build: ${formatCompactBuildAge(buildTime)}`;
				}, 1000);
			}

			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const closeBtn = new QPushButton('Close');
			closeBtn.setDefault(true);
			closeBtn.clicked.connect(() => w.close());
			footer.appendChild(closeBtn.element);

			root.element.append(content, footer);
			w.content.replaceChildren(root.element);
			queueMicrotask(() => {
				if (closeBtn.element.isConnected) closeBtn.element.focus({ preventScroll: true });
			});

			const unbindEscape = bindDialogEscape(w);
			return () => {
				if (buildTimer !== null) {
					window.clearInterval(buildTimer);
					buildTimer = null;
				}
				unbindEscape();
				options?.tracker?.remove(w);
				options?.onClose?.();
			};
		},
	});
	if (winRef) options?.tracker?.add(winRef);
	win.setTransientFor(parentWindow);
	win.setModal(true);
	return win;
}

export interface ManagerConfirmOptions {
	title: string;
	iconFile: string;
	message: string;
	detail?: string;
	warningKey?: VibeBoxWarningKey;
	width?: number;
	height?: number;
	tracker?: ChildDialogTracker;
	onClose?: () => void;
	buttons: Array<{
		id: string;
		label: string;
		isDefault?: boolean;
		suppressesWarning?: boolean;
	}>;
	onResult: (buttonId: string) => void;
}

// Opens a VirtualBox-style modal confirmation/question DesktopWindow with optional "Do not show this message again".
export function openManagerConfirmDialog(
	api: DesktopAPI,
	parentWindow: DesktopWindow,
	opts: ManagerConfirmOptions
): DesktopWindow {
	const win = api.openWindow({
		title: opts.title,
		icon: VBOX_WINDOW_ICON,
		width: opts.width ?? 430,
		height: opts.height ?? 185,
		resizable: false,
		position: 'center',
		render: (w) => {
			opts.tracker?.add(w);
			let settled = false;

			const root = new QWidget();
			root.element.classList.add('vibebox-settings', 'vibebox-confirm-window');

			const body = document.createElement('div');
			body.className = 'vibebox-confirm-body';

			const icon = document.createElement('img');
			icon.className = 'vb-icon vibebox-confirm-icon';
			icon.src = assetUrl(`/vibebox-icons/${opts.iconFile}`);
			icon.width = 32;
			icon.height = 32;
			icon.alt = '';
			icon.draggable = false;

			const textCol = document.createElement('div');
			textCol.className = 'vibebox-confirm-text';

			const lead = document.createElement('p');
			lead.className = 'vibebox-confirm-msg';
			lead.textContent = opts.message;
			textCol.appendChild(lead);

			if (opts.detail) {
				const sub = document.createElement('p');
				sub.className = 'vibebox-confirm-detail';
				sub.textContent = opts.detail;
				textCol.appendChild(sub);
			}

			let suppressCheckbox: HTMLInputElement | null = null;
			if (opts.warningKey) {
				const checkLabel = document.createElement('label');
				checkLabel.className = 'vqt-checkbox vibebox-suppress-check';
				const cb = document.createElement('input');
				cb.type = 'checkbox';
				const span = document.createElement('span');
				span.textContent = 'Do not show this message again';
				checkLabel.append(cb, span);
				textCol.appendChild(checkLabel);
				suppressCheckbox = cb;
			}

			body.append(icon, textCol);

			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			let focusTarget: HTMLElement | null = null;
			let defaultTrigger: (() => void) | null = null;
			for (const b of opts.buttons) {
				const btn = new QPushButton(b.label);
				const activate = (): void => {
					if (settled) return;
					settled = true;
					if (opts.warningKey && b.suppressesWarning && suppressCheckbox?.checked) {
						setWarningSuppressed(opts.warningKey, true);
					}
					w.close();
					opts.onResult(b.id);
				};
				if (b.isDefault) {
					btn.setDefault(true);
					focusTarget = btn.element;
					defaultTrigger = activate;
				}
				if (!focusTarget) focusTarget = btn.element;
				btn.clicked.connect(activate);
				footer.appendChild(btn.element);
			}

			root.element.append(body, footer);
			w.content.replaceChildren(root.element);
			queueMicrotask(() => {
				if (focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
			});

			const onKeyDown = (event: KeyboardEvent): void => {
				if (event.key !== 'Enter' || !defaultTrigger) return;
				const activeEl = document.activeElement;
				if (!w.element.contains(activeEl) && !w.element.classList.contains('vo-active')) return;
				if (activeEl instanceof HTMLButtonElement) return;
				event.preventDefault();
				event.stopPropagation();
				defaultTrigger();
			};
			window.addEventListener('keydown', onKeyDown, true);

			const unbindEscape = bindDialogEscape(w);
			return () => {
				window.removeEventListener('keydown', onKeyDown, true);
				unbindEscape();
				opts.tracker?.remove(w);
				opts.onClose?.();
			};
		},
	});
	win.setTransientFor(parentWindow);
	win.setModal(true);
	return win;
}
