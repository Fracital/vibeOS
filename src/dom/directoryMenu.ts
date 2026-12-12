// Browser adaptation of xfce4-panel/plugins/directorymenu/directorymenu.c.
// The menu navigates actual Dusk guest directories, not host filesystem paths.
import * as fs from './fsPromises';
import { getKernel } from './kernel';
import { validApplicationsMenuIcon } from './xfconf';
import { assetUrl } from './types';
import { iconSrcset } from './appRegistry';
import './directoryMenu.css';

export interface DirectoryMenuPreferences {
	baseDirectory: string;
	iconName: string;
	hiddenFiles: boolean;
	filePattern: string;
	sortMode: 'name' | 'modified' | 'size';
	sortReversed: boolean;
	openFolder: boolean;
	openInTerminal: boolean;
	newFolder: boolean;
	newDocument: boolean;
}

export const directoryMenuStorageKey = 'vibeos.panel.directorymenu.v1';
export const directoryMenuChangedEvent = 'vibeos:directory-menu-changed';
export const directoryMenuDefaults: Readonly<DirectoryMenuPreferences> = Object.freeze({
	baseDirectory: '/home/user',
	// directorymenu.c DEFAULT_ICON_NAME "folder"
	iconName: 'places/16/folder.png',
	hiddenFiles: false,
	filePattern: '',
	sortMode: 'name',
	sortReversed: false,
	openFolder: true,
	openInTerminal: true,
	newFolder: true,
	newDocument: true,
});

const validPath = (value: unknown): value is string =>
	typeof value === 'string' &&
	value.startsWith('/') &&
	value.length <= 2048 &&
	!/[\u0000-\u001f\u007f]/.test(value) &&
	fs.resolvePath(value) === value;

const validPattern = (value: unknown): value is string =>
	typeof value === 'string' && value.length <= 160 && !/[\u0000-\u001f\u007f\\/]/.test(value);

export const readDirectoryMenuPreferences = (): DirectoryMenuPreferences => {
	let raw: unknown;
	try {
		raw = JSON.parse(localStorage.getItem(directoryMenuStorageKey) ?? 'null');
	} catch {
		return { ...directoryMenuDefaults };
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...directoryMenuDefaults };
	const saved = raw as Record<string, unknown>;
	const next = { ...directoryMenuDefaults };
	if (validPath(saved.baseDirectory)) next.baseDirectory = saved.baseDirectory;
	if (validApplicationsMenuIcon(saved.iconName)) next.iconName = saved.iconName;
	if (validPattern(saved.filePattern)) next.filePattern = saved.filePattern;
	if (saved.sortMode === 'name' || saved.sortMode === 'modified' || saved.sortMode === 'size')
		next.sortMode = saved.sortMode;
	for (const key of [
		'hiddenFiles',
		'sortReversed',
		'openFolder',
		'openInTerminal',
		'newFolder',
		'newDocument',
	] as const) {
		if (typeof saved[key] === 'boolean') next[key] = saved[key];
	}
	return next;
};

export const saveDirectoryMenuPreferences = (value: DirectoryMenuPreferences): void => {
	if (!validPath(value.baseDirectory)) throw Error('Base directory must be a normalized absolute guest path');
	if (!validApplicationsMenuIcon(value.iconName))
		throw Error('Choose an installed Tango icon or a valid HTTPS image URL');
	if (!validPattern(value.filePattern)) throw Error('File pattern must be under 160 characters without slashes');
	if (!['name', 'modified', 'size'].includes(value.sortMode)) throw Error('Invalid directory sort mode');
	for (const key of [
		'hiddenFiles',
		'sortReversed',
		'openFolder',
		'openInTerminal',
		'newFolder',
		'newDocument',
	] as const) {
		if (typeof value[key] !== 'boolean') throw Error('Invalid Directory Menu option ' + key);
	}
	localStorage.setItem(directoryMenuStorageKey, JSON.stringify(value));
	window.dispatchEvent(new Event(directoryMenuChangedEvent));
};

interface DirectoryMenuOptions {
	root: HTMLElement;
	openFolder(path: string): void;
	openFile(path: string): void;
	openTerminal(path: string): void;
}

export interface DirectoryMenuController {
	button: HTMLButtonElement;
	dismiss(): void;
	destroy(): void;
}

interface FileRow {
	name: string;
	path: string;
	directory: boolean;
	modified: number;
	size: number;
}

const matchesPattern = (name: string, source: string): boolean => {
	const patterns = source
		.split(/[;,]/)
		.map((part) => part.trim())
		.filter(Boolean);
	if (!patterns.length) return false;
	return patterns.some((pattern) => {
		// Linear wildcard matching avoids catastrophic backtracking from an
		// arbitrary number of '*' characters in a user-supplied filter.
		const text = [...name];
		const glob = [...pattern];
		let textIndex = 0;
		let globIndex = 0;
		let lastStar = -1;
		let consumed = 0;
		while (textIndex < text.length) {
			if (globIndex < glob.length && (glob[globIndex] === '?' || glob[globIndex] === text[textIndex])) {
				textIndex++;
				globIndex++;
			} else if (glob[globIndex] === '*') {
				lastStar = globIndex++;
				consumed = textIndex;
			} else if (lastStar >= 0) {
				globIndex = lastStar + 1;
				textIndex = ++consumed;
			} else return false;
		}
		while (glob[globIndex] === '*') globIndex++;
		return globIndex === glob.length;
	});
};

const safeName = (value: string | null): string | null => {
	if (value === null) return null;
	if (!value || value !== value.trim() || value.length > 255 || value === '.' || value === '..')
		throw Error('Choose a valid filename');
	if (/[/\\\u0000-\u001f\u007f]/.test(value)) throw Error('Filename cannot contain slashes or control characters');
	return value;
};

const basename = (path: string): string => path.split('/').pop() || '/';
const iconSource = (value: string): string =>
	value.startsWith('https://') ? value : assetUrl('/tango/' + value.replace(/^\/tango\//, ''));
// the panel button's icon, with its larger files: layoutPanel () sets sizes
// to the panel's icon size, so a 44 px button does not scale the 16 px file up
const setButtonIcon = (icon: HTMLImageElement, value: string): void => {
	const sources = iconSrcset(iconSource(value));
	if (sources) {
		if (!icon.sizes) icon.sizes = '16px';
		icon.srcset = sources;
	} else icon.removeAttribute('srcset');
	icon.src = iconSource(value);
};

export const createDirectoryMenu = (options: DirectoryMenuOptions): DirectoryMenuController => {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'vo-directory-menu-button';
	button.title = 'Directory Menu';
	button.setAttribute('aria-label', 'Directory Menu');
	button.setAttribute('aria-haspopup', 'menu');
	button.setAttribute('aria-expanded', 'false');
	const icon = document.createElement('img');
	setButtonIcon(icon, readDirectoryMenuPreferences().iconName);
	icon.alt = '';
	button.append(icon);
	let popups: HTMLElement[] = [];
	let generation = 0;
	let preferences = readDirectoryMenuPreferences();
	let destroyed = false;
	const dismissFrom = (level: number): void => {
		for (const node of popups.splice(level)) node.remove();
		if (level === 0) button.setAttribute('aria-expanded', 'false');
	};
	const dismiss = (): void => {
		generation++;
		dismissFrom(0);
	};
	const report = (error: unknown): void => {
		window.alert('Directory Menu: ' + (error instanceof Error ? error.message : String(error)));
	};
	const perform = (action: () => void | Promise<void>): void => {
		dismiss();
		try {
			void Promise.resolve(action()).catch(report);
		} catch (error) {
			report(error);
		}
	};
	const createEntry = async (path: string, directory: boolean): Promise<void> => {
		const name = safeName(
			prompt(
				directory ? 'Name of new folder' : 'Name of new text document',
				directory ? 'New Folder' : 'New Document.txt'
			)
		);
		if (name === null) return;
		const target = fs.resolvePath(name, path);
		if (await (await getKernel()).fs.exists(target)) throw Error('Already exists: ' + name);
		if (directory) await fs.mkdir(target);
		else await fs.writeFile(target, '', { flag: 'wx' });
		window.dispatchEvent(new Event('vibeos:files-changed'));
	};
	const menu = async (path: string, level: number, x: number, y: number, focus = false): Promise<void> => {
		if (destroyed || level > 10) return;
		const request = generation;
		dismissFrom(level);
		const popup = document.createElement('nav');
		popup.className = 'vo-directory-menu-popup';
		popup.setAttribute('role', 'menu');
		popup.setAttribute('aria-label', 'Directory Menu: ' + path);
		popup.dataset.directory = path;
		popup.dataset.level = String(level);
		options.root.append(popup);
		popups[level] = popup;
		const reposition = (): void => {
			const width = popup.offsetWidth;
			const height = popup.offsetHeight;
			popup.style.left =
				Math.max(
					0,
					Math.min(level > 0 && x + width > innerWidth ? x - width * 2 - 4 : x, innerWidth - width - 2)
				) + 'px';
			popup.style.top = Math.max(0, Math.min(y, innerHeight - height - 2)) + 'px';
		};
		const add = (label: string, image: string, action: () => void, submenu = false): HTMLButtonElement => {
			const entry = document.createElement('button');
			entry.type = 'button';
			entry.className = 'vo-directory-menu-entry';
			entry.setAttribute('role', 'menuitem');
			if (submenu) entry.setAttribute('aria-haspopup', 'menu');
			const img = document.createElement('img');
			img.src = assetUrl('/tango/' + image);
			img.alt = '';
			const name = document.createElement('span');
			name.textContent = label;
			entry.append(img, name);
			if (submenu) {
				const arrow = document.createElement('span');
				arrow.className = 'vo-directory-menu-arrow';
				arrow.textContent = '›';
				entry.append(arrow);
			}
			entry.addEventListener('click', (event) => {
				event.stopPropagation();
				action();
			});
			popup.append(entry);
			return entry;
		};
		const separator = (): void => {
			const element = document.createElement('div');
			element.setAttribute('role', 'separator');
			element.className = 'vo-directory-menu-separator';
			popup.append(element);
		};
		if (preferences.openFolder)
			add('Open Folder', 'places/16/folder.png', () => perform(() => options.openFolder(path)));
		if (preferences.openInTerminal)
			add('Open in Terminal', 'apps/16/utilities-terminal.png', () => perform(() => options.openTerminal(path)));
		if (preferences.newFolder)
			add('Create Folder...', 'actions/16/folder-new.png', () => perform(() => createEntry(path, true)));
		if (preferences.newDocument)
			add('Create Text Document...', 'actions/16/document-new.png', () =>
				perform(() => createEntry(path, false))
			);
		const listState = document.createElement('div');
		listState.className = 'vo-directory-menu-empty';
		listState.textContent = 'Loading...';
		popup.append(listState);
		if (level === 0) button.setAttribute('aria-expanded', 'true');
		reposition();
		if (focus) popup.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
		let entries: FileRow[];
		try {
			const values = await fs.readdir(path, { withFileTypes: true });
			const visible = values.filter(
				(entry) =>
					(preferences.hiddenFiles || !entry.name.startsWith('.')) &&
					(entry.isDirectory() || matchesPattern(entry.name, preferences.filePattern))
			);
			// The Dirent already supplies type. Name-sort needs no additional
			// stat calls, which would otherwise contend on Dusk's OPFS locks.
			entries = visible.slice(0, 500).map((entry) => ({
				name: entry.name,
				path: fs.resolvePath(entry.name, path),
				directory: entry.isDirectory(),
				modified: 0,
				size: 0,
			}));
			if (preferences.sortMode !== 'name') {
				const missing = new Set<number>();
				let next = 0;
				await Promise.all(
					Array.from({ length: Math.min(4, entries.length) }, async () => {
						while (next < entries.length) {
							const index = next++;
							if (destroyed || request !== generation || popups[level] !== popup) return;
							const entry = entries[index];
							try {
								const info = await fs.stat(entry.path);
								entry.modified = info.mtimeMs;
								entry.size = info.size;
							} catch {
								missing.add(index);
							}
						}
					})
				);
				entries = entries.filter((_, index) => !missing.has(index));
			}
		} catch (error) {
			if (request === generation && popup.isConnected)
				listState.textContent = error instanceof Error ? error.message : 'Directory cannot be opened';
			return;
		}
		if (destroyed || request !== generation || popups[level] !== popup) return;
		entries.sort((a, b) => {
			if (a.directory !== b.directory) return a.directory ? -1 : 1;
			const comparison =
				preferences.sortMode === 'modified'
					? a.modified - b.modified
					: preferences.sortMode === 'size'
						? a.size - b.size
						: a.name.localeCompare(b.name, undefined, { numeric: true });
			return preferences.sortReversed ? -comparison : comparison;
		});
		listState.remove();
		if (entries.length && popup.children.length > 1) separator();
		for (const entry of entries.slice(0, 120)) {
			const item = add(
				entry.name,
				entry.directory ? 'places/16/folder.png' : 'mimetypes/16/text-x-generic.png',
				entry.directory
					? () => {
							const bounds = item.getBoundingClientRect();
							void menu(entry.path, level + 1, bounds.right + 2, bounds.top, true);
						}
					: () => perform(() => options.openFile(entry.path)),
				entry.directory
			);
			if (entry.directory) {
				item.addEventListener('pointerenter', () => {
					const bounds = item.getBoundingClientRect();
					void menu(entry.path, level + 1, bounds.right + 2, bounds.top);
				});
			}
		}
		if (entries.length > 120)
			add('Show all in File Manager...', 'places/16/folder.png', () => perform(() => options.openFolder(path)));
		if (!entries.length) {
			const empty = document.createElement('div');
			empty.className = 'vo-directory-menu-empty';
			empty.textContent = 'No matching items';
			popup.append(empty);
		}
		reposition();
		if (focus) popup.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
	};
	let buttonHandledDown = false;
	const toggleDirectoryMenu = (event: Event): void => {
		event.stopPropagation();
		if (popups.length) dismiss();
		else {
			preferences = readDirectoryMenuPreferences();
			const bounds = button.getBoundingClientRect();
			void menu(preferences.baseDirectory, 0, bounds.left, bounds.bottom, true);
		}
	};
	button.addEventListener('pointerdown', (event: PointerEvent) => {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		buttonHandledDown = true;
		toggleDirectoryMenu(event);
	});
	button.addEventListener('click', (event: MouseEvent) => {
		if (buttonHandledDown) {
			buttonHandledDown = false;
			if (event.detail > 0) {
				event.stopPropagation();
				return;
			}
		}
		toggleDirectoryMenu(event);
	});
	button.addEventListener('pointercancel', () => {
		buttonHandledDown = false;
	});
	button.addEventListener('keydown', (event) => {
		if (event.key !== 'ArrowDown') return;
		event.preventDefault();
		if (!popups.length) button.click();
		else popups[0]?.querySelector<HTMLButtonElement>('button')?.focus();
	});
	const pointerDown = (event: PointerEvent): void => {
		if (!(event.target instanceof Node) || button.contains(event.target)) return;
		if (!popups.some((popup) => popup.contains(event.target as Node))) dismiss();
	};
	const keyDown = (event: KeyboardEvent): void => {
		if (!popups.length) return;
		if (event.key === 'Escape') {
			event.stopPropagation();
			event.preventDefault();
			dismiss();
			button.focus({ preventScroll: true });
			return;
		}
		const popup = popups.find((item) => item.contains(document.activeElement));
		if (!popup) return;
		const level = Number(popup.dataset.level);
		const rows = [...popup.querySelectorAll<HTMLButtonElement>('button')];
		const active = rows.indexOf(document.activeElement as HTMLButtonElement);
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.stopPropagation();
			event.preventDefault();
			rows[(active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
		} else if (event.key === 'ArrowRight' && rows[active]?.getAttribute('aria-haspopup') === 'menu') {
			event.stopPropagation();
			event.preventDefault();
			rows[active].click();
		} else if (event.key === 'ArrowLeft' && level > 0) {
			event.stopPropagation();
			event.preventDefault();
			dismissFrom(level);
			popups[level - 1]?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
		}
	};
	const onSettings = (): void => {
		preferences = readDirectoryMenuPreferences();
		setButtonIcon(icon, preferences.iconName);
		button.title = 'Directory Menu: ' + preferences.baseDirectory;
		if (popups.length) dismiss();
	};
	document.addEventListener('pointerdown', pointerDown, true);
	document.addEventListener('keydown', keyDown, true);
	window.addEventListener(directoryMenuChangedEvent, onSettings);
	return {
		button,
		dismiss,
		destroy() {
			if (destroyed) return;
			destroyed = true;
			dismiss();
			button.remove();
			document.removeEventListener('pointerdown', pointerDown, true);
			document.removeEventListener('keydown', keyDown, true);
			window.removeEventListener(directoryMenuChangedEvent, onSettings);
		},
	};
};
