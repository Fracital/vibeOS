// Shared Win32 / Wine / ReactOS UI chrome, VFS/Registry bridge, and classic icons.
import { getKernel } from '../../dom/kernel';
import { NtObjectManager, DEFAULT_WINE_PREFIX } from '../objectManager';
import { NtRegistry } from '../registry';
import type { NtFsLike } from '../types';
import './win32Chrome.css';

export interface Win32MenuItemSpec {
	label?: string;
	accel?: string;
	separator?: boolean;
	checked?: () => boolean;
	disabled?: () => boolean;
	action?: () => void;
}

export interface Win32MenuSpec {
	label: string;
	items: Win32MenuItemSpec[];
}

export interface Win32DialogButton {
	label: string;
	isDefault?: boolean;
	action: (close: () => void) => void | Promise<void>;
}

export interface Win32DialogOptions {
	title: string;
	width?: number;
	body: HTMLElement;
	buttons: Win32DialogButton[];
	onClose?: () => void;
}

const svgDataUri = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`;

export const WIN32_ICONS = {
	notepad: svgDataUri(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
			'<rect x="4" y="3" width="16" height="19" fill="#fff" stroke="#404040" stroke-width="1.4"/>' +
			'<rect x="4" y="3" width="16" height="4" fill="#3a7bd5" stroke="#404040" stroke-width="1.2"/>' +
			'<line x1="7" y1="10" x2="17" y2="10" stroke="#606060" stroke-width="1.2"/>' +
			'<line x1="7" y1="13.5" x2="17" y2="13.5" stroke="#606060" stroke-width="1.2"/>' +
			'<line x1="7" y1="17" x2="14" y2="17" stroke="#606060" stroke-width="1.2"/>' +
			'</svg>',
	),
	winmine: svgDataUri(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
			'<rect x="2" y="2" width="20" height="20" fill="#c0c0c0" stroke="#404040" stroke-width="1.5"/>' +
			'<circle cx="12" cy="12" r="5" fill="#111"/>' +
			'<line x1="12" y1="4" x2="12" y2="20" stroke="#111" stroke-width="2"/>' +
			'<line x1="4" y1="12" x2="20" y2="12" stroke="#111" stroke-width="2"/>' +
			'<line x1="6.5" y1="6.5" x2="17.5" y2="17.5" stroke="#111" stroke-width="1.8"/>' +
			'<line x1="17.5" y1="6.5" x2="6.5" y2="17.5" stroke="#111" stroke-width="1.8"/>' +
			'<circle cx="10.2" cy="10.2" r="1.4" fill="#fff"/>' +
			'</svg>',
	),
	calc: svgDataUri(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
			'<rect x="4" y="2" width="16" height="20" rx="1.5" fill="#d4d0c8" stroke="#404040" stroke-width="1.4"/>' +
			'<rect x="6" y="4.5" width="12" height="4" fill="#e6f5e6" stroke="#606060" stroke-width="1"/>' +
			'<rect x="6" y="10.5" width="3" height="2.5" fill="#fff" stroke="#404040" stroke-width="0.8"/>' +
			'<rect x="10.5" y="10.5" width="3" height="2.5" fill="#fff" stroke="#404040" stroke-width="0.8"/>' +
			'<rect x="15" y="10.5" width="3" height="2.5" fill="#f7c8c8" stroke="#404040" stroke-width="0.8"/>' +
			'<rect x="6" y="14.5" width="3" height="2.5" fill="#fff" stroke="#404040" stroke-width="0.8"/>' +
			'<rect x="10.5" y="14.5" width="3" height="2.5" fill="#fff" stroke="#404040" stroke-width="0.8"/>' +
			'<rect x="15" y="14.5" width="3" height="5.5" fill="#c8d8f7" stroke="#404040" stroke-width="0.8"/>' +
			'<rect x="6" y="18" width="7.5" height="2" fill="#fff" stroke="#404040" stroke-width="0.8"/>' +
			'</svg>',
	),
	regedit: svgDataUri(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
			'<polygon points="12,3 20,7.5 12,12 4,7.5" fill="#4ea3e8" stroke="#184a78" stroke-width="1.1"/>' +
			'<polygon points="4,7.5 12,12 12,20.5 4,16" fill="#2d77b8" stroke="#184a78" stroke-width="1.1"/>' +
			'<polygon points="20,7.5 12,12 12,20.5 20,16" fill="#7fc3f5" stroke="#184a78" stroke-width="1.1"/>' +
			'</svg>',
	),
	winecfg: svgDataUri(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
			'<path d="M7 3h10l-1.2 7.2a4.8 4.8 0 0 1-3.8 4.1V19h4v2H8v-2h4v-4.7a4.8 4.8 0 0 1-3.8-4.1L7 3z" fill="#8b1e3f" stroke="#401020" stroke-width="1.2"/>' +
			'<path d="M8.5 7.5h7l-.5 2.7a3.2 3.2 0 0 1-6 0l-.5-2.7z" fill="#d94f70"/>' +
			'</svg>',
	),
	winver: svgDataUri(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
			'<rect x="3" y="3" width="8.5" height="8.5" fill="#e8523f"/>' +
			'<rect x="12.5" y="3" width="8.5" height="8.5" fill="#7fba00"/>' +
			'<rect x="3" y="12.5" width="8.5" height="8.5" fill="#00a4ef"/>' +
			'<rect x="12.5" y="12.5" width="8.5" height="8.5" fill="#ffb900"/>' +
			'</svg>',
	),
};

export async function getNtFs(): Promise<NtFsLike | null> {
	try {
		const kernel = await getKernel();
		const fs = kernel.fs;
		return {
			readFile: (path) => fs.readFile(path),
			writeFile: (path, data) => fs.writeFile(path, data),
			readFileBytes: (path) => fs.readFileBytes(path),
			writeFileBytes: (path, data) => fs.writeFileBytes(path, data),
			readdir: async (path) => {
				const items = await fs.readdir(path);
				return items.map((item) => (typeof item === 'string' ? item : String(item)));
			},
			mkdir: (path, opts) => fs.mkdir(path, opts),
			rm: (path, opts) => fs.rm(path, opts),
			exists: (path) => fs.exists(path),
			stat: async (path) => {
				const st = await fs.stat(path);
				const mtimeRaw = (st as { mtime?: Date | number; mtimeMs?: number }).mtimeMs
					?? (st as { mtime?: Date | number }).mtime;
				const mtimeMs =
					typeof mtimeRaw === 'number'
						? mtimeRaw
						: mtimeRaw instanceof Date
							? mtimeRaw.getTime()
							: Date.now();
				return {
					isFile: Boolean(st.isFile),
					isDirectory: Boolean(st.isDirectory),
					size: Number(st.size ?? 0),
					mtimeMs,
				};
			},
			rename: (from, to) => fs.rename(from, to),
		};
	} catch {
		return null;
	}
}

export async function loadNtRuntime(prefix = DEFAULT_WINE_PREFIX): Promise<{
	fs: NtFsLike | null;
	objectManager: NtObjectManager;
	registry: NtRegistry;
}> {
	const fs = await getNtFs();
	const objectManager = new NtObjectManager(prefix);
	const registry = new NtRegistry(objectManager.prefix);
	if (fs) {
		try {
			await objectManager.bootstrapPrefix(fs);
			await registry.load(fs);
			// Apply persisted custom drives from HKLM\Software\LiberNT\Drives
			const driveVals = registry.enumValues('HKLM\\Software\\LiberNT\\Drives');
			if (driveVals) {
				for (const entry of driveVals) {
					if (entry.value.type === 1 && /^[A-Za-z]:?$/.test(entry.name)) {
						objectManager.setDrive(entry.name, entry.value.data);
					}
				}
			}
		} catch {
			// Fall back to in-memory defaults if VFS is temporarily unavailable.
		}
	}
	return { fs, objectManager, registry };
}

export async function saveNtRegistry(registry: NtRegistry, fs: NtFsLike | null): Promise<void> {
	if (!fs) return;
	try {
		await registry.save(fs, true);
	} catch {
		// Ignore VFS write errors when running in read-only or headless contexts.
	}
}

export function createWin32MenuBar(
	menus: Win32MenuSpec[],
	hostEl: HTMLElement,
): { element: HTMLElement; closeAll: () => void; destroy: () => void } {
	const bar = document.createElement('div');
	bar.className = 'w32-menubar';
	let openIndex: number | null = null;
	let openPopup: HTMLElement | null = null;
	const triggers: HTMLButtonElement[] = [];

	const closeAll = (): void => {
		openIndex = null;
		if (openPopup) {
			openPopup.remove();
			openPopup = null;
		}
		for (const btn of triggers) {
			btn.classList.remove('open');
		}
	};

	const renderMnemonic = (container: HTMLElement, text: string): void => {
		const idx = text.indexOf('&');
		if (idx < 0 || idx === text.length - 1) {
			container.textContent = text;
			return;
		}
		container.textContent = '';
		if (idx > 0) container.appendChild(document.createTextNode(text.slice(0, idx)));
		const u = document.createElement('u');
		u.textContent = text[idx + 1];
		container.appendChild(u);
		if (idx + 2 < text.length) container.appendChild(document.createTextNode(text.slice(idx + 2)));
	};

	const openMenu = (index: number): void => {
		closeAll();
		openIndex = index;
		const trigger = triggers[index];
		const spec = menus[index];
		trigger.classList.add('open');

		const popup = document.createElement('div');
		popup.className = 'w32-menu-popup';
		popup.style.left = `${trigger.offsetLeft}px`;

		for (const item of spec.items) {
			if (item.separator) {
				const sep = document.createElement('div');
				sep.className = 'w32-menu-sep';
				popup.appendChild(sep);
				continue;
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-menu-item';
			const isDisabled = item.disabled ? item.disabled() : false;
			btn.disabled = isDisabled;

			if (item.checked && item.checked()) {
				const check = document.createElement('span');
				check.className = 'w32-menu-check';
				check.textContent = '\u2713';
				btn.appendChild(check);
			}

			const labelSpan = document.createElement('span');
			renderMnemonic(labelSpan, item.label ?? '');
			btn.appendChild(labelSpan);

			if (item.accel) {
				const accelSpan = document.createElement('span');
				accelSpan.className = 'w32-menu-accel';
				accelSpan.textContent = item.accel;
				btn.appendChild(accelSpan);
			}

			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				closeAll();
				if (!isDisabled && item.action) {
					item.action();
				}
			});
			popup.appendChild(btn);
		}

		bar.appendChild(popup);
		openPopup = popup;
	};

	menus.forEach((menu, index) => {
		const trigger = document.createElement('button');
		trigger.type = 'button';
		trigger.className = 'w32-menu-trigger';
		renderMnemonic(trigger, menu.label);
		trigger.addEventListener('mousedown', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			if (openIndex === index) {
				closeAll();
			} else {
				openMenu(index);
			}
		});
		trigger.addEventListener('mouseenter', () => {
			if (openIndex !== null && openIndex !== index) {
				openMenu(index);
			}
		});
		triggers.push(trigger);
		bar.appendChild(trigger);
	});

	const onDocPointerDown = (ev: MouseEvent): void => {
		if (openIndex === null) return;
		if (!bar.contains(ev.target as Node)) {
			closeAll();
		}
	};

	const onKeyDown = (ev: KeyboardEvent): void => {
		if (ev.key === 'Escape' && openIndex !== null) {
			closeAll();
		}
	};

	document.addEventListener('mousedown', onDocPointerDown, true);
	hostEl.addEventListener('keydown', onKeyDown);

	return {
		element: bar,
		closeAll,
		destroy: () => {
			closeAll();
			document.removeEventListener('mousedown', onDocPointerDown, true);
			hostEl.removeEventListener('keydown', onKeyDown);
		},
	};
}

export function showWin32Dialog(hostEl: HTMLElement, options: Win32DialogOptions): () => void {
	const backdrop = document.createElement('div');
	backdrop.className = 'w32-modal-backdrop';

	const dialog = document.createElement('div');
	dialog.className = 'w32-dialog';
	if (options.width) {
		dialog.style.width = `${options.width}px`;
	}

	const titlebar = document.createElement('div');
	titlebar.className = 'w32-dialog-titlebar';

	const titleText = document.createElement('span');
	titleText.textContent = options.title;
	titlebar.appendChild(titleText);

	const closeBtn = document.createElement('button');
	closeBtn.type = 'button';
	closeBtn.className = 'w32-btn w32-dialog-close';
	closeBtn.textContent = 'x';
	titlebar.appendChild(closeBtn);

	const body = document.createElement('div');
	body.className = 'w32-dialog-body';
	body.appendChild(options.body);

	const actions = document.createElement('div');
	actions.className = 'w32-dialog-actions';

	let closed = false;
	const close = (): void => {
		if (closed) return;
		closed = true;
		backdrop.remove();
		hostEl.removeEventListener('keydown', onKeyDown);
		options.onClose?.();
	};

	closeBtn.addEventListener('click', close);

	let defaultBtn: HTMLButtonElement | null = null;
	for (const spec of options.buttons) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = spec.isDefault ? 'w32-btn default' : 'w32-btn';
		btn.textContent = spec.label;
		btn.addEventListener('click', () => {
			void spec.action(close);
		});
		if (spec.isDefault) defaultBtn = btn;
		actions.appendChild(btn);
	}

	const onKeyDown = (ev: KeyboardEvent): void => {
		if (ev.key === 'Escape') {
			ev.stopPropagation();
			close();
		} else if (ev.key === 'Enter' && defaultBtn && document.activeElement?.tagName !== 'TEXTAREA') {
			ev.preventDefault();
			ev.stopPropagation();
			defaultBtn.click();
		}
	};
	hostEl.addEventListener('keydown', onKeyDown);

	dialog.append(titlebar, body, actions);
	backdrop.appendChild(dialog);
	hostEl.appendChild(backdrop);

	const firstInput = body.querySelector<HTMLElement>('input, select, textarea');
	if (firstInput) {
		firstInput.focus();
	} else if (defaultBtn) {
		defaultBtn.focus();
	}

	return close;
}

export function showWin32MessageBox(
	hostEl: HTMLElement,
	title: string,
	message: string,
	onOk?: () => void,
): void {
	const body = document.createElement('div');
	body.style.whiteSpace = 'pre-wrap';
	body.style.userSelect = 'text';
	body.textContent = message;
	showWin32Dialog(hostEl, {
		title,
		width: 320,
		body,
		buttons: [
			{
				label: 'OK',
				isDefault: true,
				action: (close) => {
					close();
					onOk?.();
				},
			},
		],
	});
}
