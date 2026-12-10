// 1:1 XFCE4 ExoIconChooserDialog ("Select an Icon") implementation.
// Matches libxfce4ui / exo's ExoIconChooserDialog with all 13 freedesktop
// icon contexts, live search with inline clear button, sunken GTK3 GtkIconView,
// keyboard navigation, and Image Files VFS + host upload browser.
import type { DesktopAPI, DesktopWindow } from './types';
import { assetUrl, iconUrl } from './types';
import {
	applicationEntries,
	desktopIconName,
	entryIcon,
	iconSrcset,
	setIconImage,
} from './appRegistry';
import { tangoIcons16 } from './tangoIndex';
import { tangoLargeIcons } from './tangoLarge';
import { winxpIconFiles } from './winxpIcons';
import { getKernel } from './kernel';
import * as fs from './fsPromises';
import './xfceIconChooser.css';

export type XfceIconContext =
	| 'apps'
	| 'actions'
	| 'animations'
	| 'categories'
	| 'devices'
	| 'emblems'
	| 'emotes'
	| 'intl'
	| 'mimetypes'
	| 'places'
	| 'status'
	| 'all'
	| 'files';

export interface XfceIconCatalogItem {
	// Value written into .desktop Icon= or panel configuration
	name: string;
	// Display label under the tile
	label: string;
	// Freedesktop context
	context: Exclude<XfceIconContext, 'all' | 'files'>;
	// Optional direct image path (for non-theme icons like windows-modern or xfce4-logo)
	directSrc?: string;
}

export interface IconChooserOptions {
	api: DesktopAPI;
	initialIcon?: string;
	title?: string;
	parentWindow?: DesktopWindow | null;
}

const CONTEXT_OPTIONS: ReadonlyArray<{ value: XfceIconContext; label: string }> = [
	{ value: 'apps', label: 'Application Icons' },
	{ value: 'actions', label: 'Action Icons' },
	{ value: 'animations', label: 'Animation Icons' },
	{ value: 'categories', label: 'Category Icons' },
	{ value: 'devices', label: 'Device Icons' },
	{ value: 'emblems', label: 'Emblem Icons' },
	{ value: 'emotes', label: 'Emotion Icons' },
	{ value: 'intl', label: 'International Icons' },
	{ value: 'mimetypes', label: 'MIME Type Icons' },
	{ value: 'places', label: 'Place Icons' },
	{ value: 'status', label: 'Status Icons' },
	{ value: 'all', label: 'All Icons' },
	{ value: 'files', label: 'Image Files' },
];

const EXTRA_XFCE_ICONS: ReadonlyArray<{ name: string; context: Exclude<XfceIconContext, 'all' | 'files'>; directSrc?: string }> = [
	{ name: 'org.xfce.thunar', context: 'apps' },
	{ name: 'org.xfce.mousepad', context: 'apps' },
	{ name: 'org.xfce.terminal', context: 'apps' },
	{ name: 'org.xfce.appfinder', context: 'apps' },
	{ name: 'org.xfce.webbrowser', context: 'apps' },
	{ name: 'org.xfce.mailreader', context: 'apps' },
	{ name: 'org.xfce.ristretto', context: 'apps' },
	{ name: 'org.xfce.screenshooter', context: 'apps' },
	{ name: 'org.xfce.taskmanager', context: 'apps' },
	{ name: 'org.xfce.settings.manager', context: 'categories' },
	{ name: 'org.xfce.settings.appearance', context: 'apps' },
	{ name: 'org.xfce.panel', context: 'categories' },
	{ name: 'org.xfce.xfwm4', context: 'apps' },
	{ name: 'org.xfce.session', context: 'apps' },
	{ name: 'org.xfce.xfdesktop', context: 'apps' },
	{ name: 'gnome-disks', context: 'devices' },
	{ name: 'remmina', context: 'apps' },
	{ name: '/icons/xfce4-logo.png', context: 'places', directSrc: '/icons/xfce4-logo.png' },
	{ name: '/icons/xfce4-panel/48/org.xfce.panel.showdesktop.png', context: 'places', directSrc: '/icons/xfce4-panel/48/org.xfce.panel.showdesktop.png' },
];

const WINDOWS_MODERN_ICONS: ReadonlyArray<{ rel: string; name: string; context: Exclude<XfceIconContext, 'all' | 'files'> }> = [
	{ rel: 'fluent/apps.svg', name: 'windows-apps', context: 'categories' },
	{ rel: 'fluent/battery.svg', name: 'windows-battery', context: 'devices' },
	{ rel: 'fluent/battery-charge.svg', name: 'windows-battery-charging', context: 'status' },
	{ rel: 'fluent/bell.svg', name: 'windows-notifications', context: 'status' },
	{ rel: 'fluent/calculator.svg', name: 'windows-calculator', context: 'apps' },
	{ rel: 'fluent/clock.svg', name: 'windows-clock', context: 'apps' },
	{ rel: 'fluent/computer.svg', name: 'windows-computer', context: 'devices' },
	{ rel: 'fluent/document.svg', name: 'windows-document', context: 'mimetypes' },
	{ rel: 'fluent/folder.svg', name: 'windows-folder', context: 'places' },
	{ rel: 'fluent/gamepad.svg', name: 'windows-gamepad', context: 'devices' },
	{ rel: 'fluent/globe.svg', name: 'windows-globe', context: 'apps' },
	{ rel: 'fluent/grid.svg', name: 'windows-grid', context: 'categories' },
	{ rel: 'fluent/hard-drive.svg', name: 'windows-hard-drive', context: 'devices' },
	{ rel: 'fluent/image.svg', name: 'windows-image', context: 'mimetypes' },
	{ rel: 'fluent/lock.svg', name: 'windows-lock', context: 'actions' },
	{ rel: 'fluent/mail.svg', name: 'windows-mail', context: 'apps' },
	{ rel: 'fluent/music.svg', name: 'windows-music', context: 'mimetypes' },
	{ rel: 'fluent/notepad.svg', name: 'windows-notepad', context: 'apps' },
	{ rel: 'fluent/paint.svg', name: 'windows-paint', context: 'apps' },
	{ rel: 'fluent/person.svg', name: 'windows-person', context: 'apps' },
];

const TANGO_CONTEXTS: ReadonlyArray<Exclude<XfceIconContext, 'all' | 'files' | 'animations' | 'intl'>> = [
	'apps',
	'actions',
	'categories',
	'devices',
	'emblems',
	'emotes',
	'mimetypes',
	'places',
	'status',
];

const IMAGE_FILE_RE = /\.(png|svg|jpe?g|gif|webp|ico|bmp|xpm)$/i;

const winxpContext = (name: string): Exclude<XfceIconContext, 'all' | 'files'> => {
	if (name.startsWith('folder') || name.startsWith('user-') || name === 'network-workgroup' || name === 'start-here')
		return 'places';
	if (
		name.startsWith('drive-') ||
		name.startsWith('media-') ||
		name.startsWith('input-') ||
		name.startsWith('camera-') ||
		name === 'computer' ||
		name === 'printer' ||
		name === 'scanner' ||
		name === 'battery' ||
		name === 'audio-card' ||
		name === 'video-display' ||
		name.startsWith('network-')
	)
		return 'devices';
	if (name.startsWith('applications-') || name === 'preferences-system') return 'categories';
	if (
		name.startsWith('text-') ||
		name.startsWith('application-') ||
		name.startsWith('package-') ||
		name.startsWith('image-') ||
		name.startsWith('audio-') ||
		name.startsWith('video-') ||
		name.startsWith('font-') ||
		name.startsWith('x-office-')
	)
		return 'mimetypes';
	if (
		name.startsWith('go-') ||
		name.startsWith('edit-') ||
		name.startsWith('view-') ||
		name.startsWith('document-') ||
		name.startsWith('list-') ||
		name === 'process-stop' ||
		name === 'application-exit'
	)
		return 'actions';
	if (name.startsWith('dialog-') || name.startsWith('audio-volume-')) return 'status';
	return 'apps';
};

// Build the full freedesktop icon catalog dynamically from Tango, XFCE,
// Windows XP, Windows Modern, and installed .desktop application entries.
export const buildIconCatalog = (): XfceIconCatalogItem[] => {
	const items: XfceIconCatalogItem[] = [];
	const seenPerContext = new Set<string>();
	const seenNames = new Set<string>();

	const push = (item: XfceIconCatalogItem): void => {
		const key = `${item.context}:${item.name}`;
		if (seenPerContext.has(key)) return;
		seenPerContext.add(key);
		seenNames.add(item.name);
		items.push(item);
	};

	// 1. All real Tango icons from tangoIndex.ts + canonical tangoLarge.ts
	for (const context of TANGO_CONTEXTS) {
		const raw16 = tangoIcons16[context] ?? '';
		for (const name of raw16.split(' ')) {
			if (!name) continue;
			push({ name, label: name, context });
		}
		const rawLarge = tangoLargeIcons[context] ?? '';
		for (const token of rawLarge.split(' ')) {
			if (!token) continue;
			const [name] = token.split(':');
			if (!name) continue;
			push({ name, label: name, context });
		}
	}

	// 2. Canonical XFCE4 desktop/panel icons
	for (const extra of EXTRA_XFCE_ICONS) {
		const label = extra.directSrc
			? extra.directSrc.slice(extra.directSrc.lastIndexOf('/') + 1).replace(/\.(png|svg)$/i, '')
			: extra.name;
		push({ name: extra.name, label, context: extra.context, directSrc: extra.directSrc });
	}

	// 3. Additional Windows XP icon theme names not already in Tango
	for (const xpName of winxpIconFiles) {
		if (!seenNames.has(xpName)) {
			push({ name: xpName, label: xpName, context: winxpContext(xpName) });
		}
	}

	// 4. Windows Modern fluent icons
	for (const modern of WINDOWS_MODERN_ICONS) {
		const path = `/icons/windows-modern/${modern.rel}`;
		push({ name: path, label: modern.name, context: modern.context, directSrc: path });
	}

	// 5. Installed .desktop application icons from appRegistry
	for (const entry of applicationEntries().values()) {
		if (!entry.icon) continue;
		const icon = entry.icon.trim();
		if (!icon || seenNames.has(icon)) continue;
		const short = icon.startsWith('/')
			? icon.slice(icon.lastIndexOf('/') + 1).replace(/\.(png|svg|jpe?g|webp|ico)$/i, '')
			: icon;
		push({
			name: icon,
			label: short || entry.name,
			context: 'apps',
			directSrc: /^(?:\/|https?:|data:)/.test(icon) ? icon : undefined,
		});
	}

	items.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
	return items;
};

// Map an icon name chosen from ExoIconChooserDialog into a valid
// xfce4-panel button-icon value (e.g. 'places/24/start-here.png' or https URL).
export const iconToPanelButtonIcon = (icon: string): string | null => {
	if (!icon) return null;
	if (icon === 'applications-button.png' || /^https:\/\//i.test(icon)) return icon;
	const resolved = entryIcon(icon);
	const match = /^(?:\/tango\/)?((?:actions|apps|categories|devices|emblems|mimetypes|places|status)\/(?:16|22|24|32)\/[A-Za-z0-9_-]+\.png)$/.exec(
		resolved
	);
	if (match) return match[1].replace(/\/(?:16|22|32)\//, '/24/');
	return null;
};

const applyTileImage = (img: HTMLImageElement, item: XfceIconCatalogItem): void => {
	if (item.directSrc) {
		img.src = /^(?:https?:|data:|blob:)/.test(item.directSrc) ? item.directSrc : assetUrl(item.directSrc);
		return;
	}
	const resolved = entryIcon(item.name);
	const srcset = iconSrcset(resolved);
	if (srcset) {
		img.sizes = '48px';
		img.srcset = srcset;
	}
	setIconImage(img, item.name);
};

const bytesToDataUrl = (bytes: Uint8Array, name: string): string => {
	const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
	const mime =
		ext === 'svg'
			? 'image/svg+xml'
			: ext === 'jpg' || ext === 'jpeg'
				? 'image/jpeg'
				: ext === 'gif'
					? 'image/gif'
					: ext === 'webp'
						? 'image/webp'
						: ext === 'ico'
							? 'image/x-icon'
							: ext === 'bmp'
								? 'image/bmp'
								: 'image/png';
	let binary = '';
	const chunk = 0x8000;
	for (let offset = 0; offset < bytes.length; offset += chunk) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
	}
	return `data:${mime};base64,${btoa(binary)}`;
};

const create = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	text = ''
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};

export const openXfceIconChooser = (options: IconChooserOptions): Promise<string | null> =>
	new Promise((resolve) => {
		let settled = false;
		const finish = (value: string | null): void => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		const catalog = buildIconCatalog();
		const normalizedInitial = options.initialIcon ? desktopIconName(options.initialIcon.trim()) : '';

		let activeContext: XfceIconContext = 'apps';
		if (normalizedInitial) {
			const match = catalog.find(
				(item) => item.name === normalizedInitial || item.name === options.initialIcon?.trim()
			);
			if (match) activeContext = match.context;
		}

		const win = options.api.openWindow({
			title: options.title ?? 'Select an Icon',
			appId: 'exo-icon-chooser',
			icon: iconUrl('actions/16/system-search.png'),
			width: 540,
			height: 480,
			minWidth: 420,
			minHeight: 360,
			resizable: true,
			position: 'center',
			render(current) {
				if (options.parentWindow) {
					current.setTransientFor(options.parentWindow);
				}

				const root = create('div', 'vo-icon-chooser');
				const controls = create('div', 'vo-icon-chooser-controls');

				// Row 1: Select icon from: [combobox]
				const contextLabel = create('label', '', 'Select icon from:');
				const contextSelect = create('select', 'vo-icon-chooser-select');
				const contextId = 'vo-icon-chooser-ctx-' + Math.random().toString(36).slice(2, 8);
				contextSelect.id = contextId;
				contextLabel.htmlFor = contextId;
				for (const option of CONTEXT_OPTIONS) {
					const opt = create('option', '', option.label);
					opt.value = option.value;
					contextSelect.append(opt);
				}
				contextSelect.value = activeContext;

				// Row 2: Search icon: [entry + inline clear button]
				const searchLabel = create('label', '', 'Search icon:');
				const searchWrap = create('div', 'vo-icon-chooser-search-wrap');
				const searchInput = create('input', 'vo-icon-chooser-search');
				const searchId = 'vo-icon-chooser-search-' + Math.random().toString(36).slice(2, 8);
				searchInput.id = searchId;
				searchInput.type = 'text';
				searchInput.autocomplete = 'off';
				searchInput.spellcheck = false;
				searchInput.setAttribute('aria-label', 'Search icon');
				searchLabel.htmlFor = searchId;

				const clearBtn = create('button', 'vo-icon-chooser-clear', '×');
				clearBtn.type = 'button';
				clearBtn.title = 'Clear search';
				clearBtn.setAttribute('aria-label', 'Clear search');
				clearBtn.hidden = true;
				searchWrap.append(searchInput, clearBtn);

				controls.append(contextLabel, contextSelect, searchLabel, searchWrap);

				// Main body
				const body = create('div', 'vo-icon-chooser-body');

				// Icon grid view (GtkIconView)
				const iconView = create('div', 'vo-icon-chooser-view');
				iconView.setAttribute('role', 'listbox');
				iconView.setAttribute('aria-label', 'Icons');
				iconView.tabIndex = 0;

				// Image Files view (GtkFileChooserWidget stand-in)
				const filesPane = create('div', 'vo-icon-chooser-files');
				filesPane.hidden = true;

				const filesBar = create('div', 'vo-icon-chooser-files-bar');
				const upBtn = create('button', 'vo-icon-chooser-btn', 'Up');
				upBtn.type = 'button';
				upBtn.style.minWidth = '48px';
				const pathInput = create('input', 'vo-icon-chooser-files-path');
				pathInput.type = 'text';
				pathInput.value = '/home/user';
				pathInput.setAttribute('aria-label', 'Image folder path');
				const uploadBtn = create('button', 'vo-icon-chooser-btn', 'Upload Image...');
				uploadBtn.type = 'button';
				const hiddenFileInput = create('input');
				hiddenFileInput.type = 'file';
				hiddenFileInput.accept = 'image/*';
				hiddenFileInput.hidden = true;
				filesBar.append(upBtn, pathInput, uploadBtn, hiddenFileInput);

				const filesSplit = create('div', 'vo-icon-chooser-files-split');
				const placesList = create('div', 'vo-icon-chooser-places');
				const fileList = create('div', 'vo-icon-chooser-filelist');
				const previewPane = create('div', 'vo-icon-chooser-preview');
				previewPane.append(create('small', '', 'No image selected'));
				filesSplit.append(placesList, fileList, previewPane);
				filesPane.append(filesBar, filesSplit);

				body.append(iconView, filesPane);

				// Bottom action bar: status + Cancel + OK
				const footer = create('footer', 'vo-icon-chooser-footer');
				const statusText = create('span', 'vo-icon-chooser-status', '');
				const actions = create('div', 'vo-icon-chooser-actions');
				const cancelBtn = create('button', 'vo-icon-chooser-btn', 'Cancel');
				cancelBtn.type = 'button';
				const okBtn = create('button', 'vo-icon-chooser-btn vo-icon-chooser-btn-primary', 'OK');
				okBtn.type = 'button';
				okBtn.disabled = true;
				actions.append(cancelBtn, okBtn);
				footer.append(statusText, actions);

				root.append(controls, body, footer);
				current.content.append(root);

				// State
				let selectedValue: string | null = normalizedInitial || null;
				let visibleItems: XfceIconCatalogItem[] = [];
				let currentDir = '/home/user';
				let selectedFilePath: string | null = null;
				let selectedFileDataUrl: string | null = null;

				const updateButtons = (): void => {
					const active = activeContext === 'files' ? selectedFileDataUrl : selectedValue;
					okBtn.disabled = !active;
					if (activeContext === 'files') {
						statusText.textContent = selectedFilePath ? selectedFilePath : currentDir;
					} else {
						statusText.textContent = selectedValue
							? `${selectedValue} (${visibleItems.length} icons)`
							: `${visibleItems.length} icons`;
					}
				};

				const accept = (): void => {
					const value = activeContext === 'files' ? selectedFileDataUrl : selectedValue;
					if (!value) return;
					finish(value);
					current.close();
				};

				const cancel = (): void => {
					finish(null);
					current.close();
				};

				const selectTileByIndex = (index: number, focusTile = false): void => {
					if (index < 0 || index >= visibleItems.length) return;
					const item = visibleItems[index];
					selectedValue = item.name;
					const tiles = iconView.querySelectorAll<HTMLButtonElement>('.vo-icon-chooser-tile');
					tiles.forEach((tile, i) => {
						const match = i === index;
						tile.classList.toggle('vo-selected', match);
						tile.setAttribute('aria-selected', String(match));
						if (match) {
							tile.scrollIntoView({ block: 'nearest' });
							if (focusTile) tile.focus({ preventScroll: true });
						}
					});
					updateButtons();
				};

				const renderIconGrid = (): void => {
					const query = searchInput.value.trim().toLowerCase();
					clearBtn.hidden = searchInput.value.length === 0;

					const dedup = new Set<string>();
					visibleItems = catalog.filter((item) => {
						if (activeContext !== 'all' && item.context !== activeContext) return false;
						if (query && !item.name.toLowerCase().includes(query) && !item.label.toLowerCase().includes(query))
							return false;
						if (activeContext === 'all') {
							if (dedup.has(item.name)) return false;
							dedup.add(item.name);
						}
						return true;
					});

					iconView.replaceChildren();
					if (!visibleItems.length) {
						const msg = query
							? `No icons matching "${searchInput.value.trim()}".`
							: 'No icons available in this category.';
						iconView.append(create('div', 'vo-icon-chooser-empty', msg));
						updateButtons();
						return;
					}

					const frag = document.createDocumentFragment();
					let selectedIdx = -1;

					visibleItems.forEach((item, index) => {
						const isSelected = selectedValue !== null && item.name === selectedValue;
						if (isSelected) selectedIdx = index;

						const tile = create('button', 'vo-icon-chooser-tile');
						tile.type = 'button';
						tile.setAttribute('role', 'option');
						tile.setAttribute('aria-selected', String(isSelected));
						if (isSelected) tile.classList.add('vo-selected');
						tile.title = item.name;
						tile.dataset.index = String(index);

						const img = create('img');
						img.alt = '';
						img.loading = 'lazy';
						img.decoding = 'async';
						applyTileImage(img, item);

						const caption = create('span', '', item.label);
						tile.append(img, caption);

						tile.addEventListener('click', () => {
							selectTileByIndex(index, false);
						});
						tile.addEventListener('dblclick', () => {
							selectTileByIndex(index, false);
							accept();
						});

						frag.append(tile);
					});

					iconView.append(frag);
					if (selectedIdx >= 0) {
						const chosen = iconView.querySelector<HTMLElement>(`.vo-icon-chooser-tile[data-index="${selectedIdx}"]`);
						chosen?.scrollIntoView({ block: 'nearest' });
					}
					updateButtons();
				};

				const showImagePreview = (dataUrl: string | null, label: string): void => {
					previewPane.replaceChildren();
					if (!dataUrl) {
						previewPane.append(create('small', '', label || 'No image selected'));
						return;
					}
					const img = create('img');
					img.src = dataUrl;
					img.alt = label;
					const info = create('small', '', label);
					img.addEventListener('load', () => {
						if (img.naturalWidth && img.naturalHeight) {
							info.textContent = `${label} (${img.naturalWidth}×${img.naturalHeight})`;
						}
					});
					previewPane.append(img, info);
				};

				const loadDirectory = async (dir: string): Promise<void> => {
					currentDir = dir || '/home/user';
					pathInput.value = currentDir;
					fileList.replaceChildren();
					for (const place of placesList.querySelectorAll<HTMLButtonElement>('.vo-icon-chooser-place')) {
						place.classList.toggle('vo-selected', place.dataset.path === currentDir);
					}
					try {
						const kernel = await getKernel();
						if (!(await kernel.fs.exists(currentDir))) {
							fileList.append(create('div', 'vo-icon-chooser-empty', 'Folder does not exist.'));
							updateButtons();
							return;
						}
						const names = await kernel.fs.readdir(currentDir);
						const entries: Array<{ name: string; path: string; directory: boolean }> = [];
						for (const name of names) {
							if (!name || name.startsWith('.')) continue;
							const full = (currentDir === '/' ? '' : currentDir) + '/' + name;
							try {
								const stat = await kernel.fs.stat(full);
								if (stat.isDirectory || IMAGE_FILE_RE.test(name)) {
									entries.push({ name, path: full, directory: stat.isDirectory });
								}
							} catch {}
						}
						entries.sort((a, b) =>
							a.directory !== b.directory
								? a.directory
									? -1
									: 1
								: a.name.localeCompare(b.name, undefined, { numeric: true })
						);
						if (!entries.length) {
							fileList.append(
								create('div', 'vo-icon-chooser-empty', 'No image files in this folder. Use "Upload Image..." to pick a file from your computer.')
							);
							updateButtons();
							return;
						}
						for (const entry of entries) {
							const row = create('button', 'vo-icon-chooser-file-row');
							row.type = 'button';
							row.dataset.path = entry.path;
							const icon = create('img');
							icon.alt = '';
							icon.src = iconUrl(entry.directory ? 'places/16/folder.png' : 'mimetypes/16/image-x-generic.png');
							row.append(icon, create('span', '', entry.name));
							row.addEventListener('click', async () => {
								if (entry.directory) return;
								for (const other of fileList.querySelectorAll('.vo-icon-chooser-file-row'))
									other.classList.remove('vo-selected');
								row.classList.add('vo-selected');
								try {
									const bytes = await fs.readFile(entry.path);
									selectedFilePath = entry.path;
									selectedFileDataUrl = bytesToDataUrl(bytes, entry.name);
									showImagePreview(selectedFileDataUrl, entry.name);
									updateButtons();
								} catch {
									showImagePreview(null, 'Could not read image');
								}
							});
							row.addEventListener('dblclick', async () => {
								if (entry.directory) {
									await loadDirectory(entry.path);
									return;
								}
								try {
									const bytes = await fs.readFile(entry.path);
									selectedFilePath = entry.path;
									selectedFileDataUrl = bytesToDataUrl(bytes, entry.name);
									accept();
								} catch {}
							});
							fileList.append(row);
						}
					} catch {
						fileList.append(
							create('div', 'vo-icon-chooser-empty', 'Filesystem unavailable. Use "Upload Image..." to pick an image.')
						);
					}
					updateButtons();
				};

				const populatePlaces = (): void => {
					placesList.replaceChildren();
					const places: ReadonlyArray<{ label: string; path: string; icon: string }> = [
						{ label: 'Home', path: '/home/user', icon: 'places/16/user-home.png' },
						{ label: 'Desktop', path: '/home/user/Desktop', icon: 'places/16/user-desktop.png' },
						{ label: 'Pictures', path: '/home/user/Pictures', icon: 'places/16/folder-pictures.png' },
						{ label: 'Documents', path: '/home/user/Documents', icon: 'places/16/folder-documents.png' },
						{ label: 'Downloads', path: '/home/user/Downloads', icon: 'places/16/folder-download.png' },
					];
					for (const place of places) {
						const btn = create('button', 'vo-icon-chooser-place');
						btn.type = 'button';
						btn.dataset.path = place.path;
						const img = create('img');
						img.alt = '';
						img.src = iconUrl(place.icon);
						btn.append(img, create('span', '', place.label));
						btn.addEventListener('click', () => void loadDirectory(place.path));
						placesList.append(btn);
					}
				};
				populatePlaces();

				const syncContextView = (): void => {
					const isFiles = activeContext === 'files';
					searchLabel.hidden = isFiles;
					searchWrap.hidden = isFiles;
					iconView.hidden = isFiles;
					filesPane.hidden = !isFiles;
					if (isFiles) {
						void loadDirectory(currentDir);
					} else {
						renderIconGrid();
					}
				};

				contextSelect.addEventListener('change', () => {
					activeContext = contextSelect.value as XfceIconContext;
					syncContextView();
				});

				searchInput.addEventListener('input', () => {
					renderIconGrid();
				});

				clearBtn.addEventListener('click', () => {
					searchInput.value = '';
					renderIconGrid();
					searchInput.focus();
				});

				upBtn.addEventListener('click', () => {
					if (currentDir === '/' || !currentDir.includes('/')) return;
					const parent = currentDir.slice(0, currentDir.lastIndexOf('/')) || '/';
					void loadDirectory(parent);
				});

				pathInput.addEventListener('keydown', (event) => {
					if (event.key === 'Enter') {
						event.preventDefault();
						void loadDirectory(pathInput.value.trim() || '/home/user');
					}
				});

				uploadBtn.addEventListener('click', () => {
					hiddenFileInput.value = '';
					hiddenFileInput.click();
				});

				hiddenFileInput.addEventListener('change', () => {
					const file = hiddenFileInput.files?.[0];
					if (!file) return;
					const reader = new FileReader();
					reader.onload = () => {
						if (typeof reader.result !== 'string') return;
						selectedFilePath = file.name;
						selectedFileDataUrl = reader.result;
						showImagePreview(selectedFileDataUrl, file.name);
						updateButtons();
					};
					reader.readAsDataURL(file);
				});

				cancelBtn.addEventListener('click', cancel);
				okBtn.addEventListener('click', accept);

				// Keyboard navigation (Arrow grid, Home/End, Enter, Escape)
				root.addEventListener('keydown', (event) => {
					if (event.key === 'Escape') {
						event.preventDefault();
						cancel();
						return;
					}
					if (event.key === 'Enter') {
						if (document.activeElement === pathInput) return;
						if (!okBtn.disabled) {
							event.preventDefault();
							accept();
						}
						return;
					}
					if (activeContext === 'files' || !visibleItems.length) return;
					if (
						event.key !== 'ArrowRight' &&
						event.key !== 'ArrowLeft' &&
						event.key !== 'ArrowDown' &&
						event.key !== 'ArrowUp' &&
						event.key !== 'Home' &&
						event.key !== 'End'
					)
						return;
					if (document.activeElement === searchInput && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
						return;

					event.preventDefault();
					const currentIndex = visibleItems.findIndex((item) => item.name === selectedValue);
					const cols = Math.max(1, Math.floor((iconView.clientWidth - 16) / 98));
					let next = currentIndex < 0 ? 0 : currentIndex;
					if (event.key === 'ArrowRight') next = Math.min(visibleItems.length - 1, next + 1);
					else if (event.key === 'ArrowLeft') next = Math.max(0, next - 1);
					else if (event.key === 'ArrowDown') next = Math.min(visibleItems.length - 1, next + cols);
					else if (event.key === 'ArrowUp') next = Math.max(0, next - cols);
					else if (event.key === 'Home') next = 0;
					else if (event.key === 'End') next = visibleItems.length - 1;
					selectTileByIndex(next, true);
				});

				syncContextView();
				queueMicrotask(() => searchInput.focus());

				return () => {
					finish(null);
				};
			},
		});
		void win;
	});
