// XFCE4 exo-desktop-item-edit ("Create Launcher", "Create Link", "Edit Launcher"),
// Thunar/xfdesktop Properties dialog (with Launcher tab + Icon button), and
// "Open With" dialog.
import type { DesktopAPI, DesktopWindow } from './types';
import { assetUrl, iconUrl } from './types';
import {
	applicationEntries,
	entryIcon,
	entryVisible,
	iconSrcset,
	installUserApplication,
	launchEntry,
	setIconImage,
	userApplicationsDir,
} from './appRegistry';
import type { DesktopEntry, DesktopValue } from './desktopEntry';
import { desktopEntryFromText, parseDesktopFile, serializeDesktopFile } from './desktopEntry';
import { openXfceIconChooser } from './xfceIconChooser';
import { getKernel } from './kernel';
import * as fs from './fsPromises';
import './xfceLauncherDialog.css';

export interface LauncherEditorResult {
	type: 'Application' | 'Link';
	name: string;
	comment: string;
	exec: string;
	url: string;
	workingDirectory: string;
	icon: string;
	terminal: boolean;
	startupNotify: boolean;
	filePath?: string;
}

export interface LauncherEditorOptions {
	api: DesktopAPI;
	mode: 'create-launcher' | 'create-link' | 'edit';
	// Directory where a new .desktop file will be saved (for create modes)
	directory?: string;
	// Existing .desktop file path (for edit mode)
	filePath?: string;
	// Optional pre-populated desktop entry (for editing panel launcher items)
	initial?: Partial<LauncherEditorResult>;
	// Optional desktopId when editing an app in ~/.local/share/applications
	desktopId?: string;
	parentWindow?: DesktopWindow | null;
	onSaved?: (result: LauncherEditorResult) => void;
}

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

const sanitizeDesktopFilename = (name: string): string => {
	const cleaned = name
		.trim()
		.replace(/[/\\\u0000-\u001f\u007f<>:"|?*]+/g, '-')
		.replace(/^\.+/, '')
		.slice(0, 80);
	return (cleaned || 'Launcher') + '.desktop';
};

const renderIconPreview = (button: HTMLButtonElement, icon: string): void => {
	button.replaceChildren();
	if (!icon) {
		button.textContent = 'No icon';
		return;
	}
	const img = create('img');
	img.alt = '';
	if (/^(?:https?:|data:|blob:)/.test(icon)) {
		img.src = icon;
	} else if (icon.startsWith('/')) {
		img.src = assetUrl(icon);
	} else {
		const resolved = entryIcon(icon);
		const srcset = iconSrcset(resolved);
		if (srcset) {
			img.sizes = '48px';
			img.srcset = srcset;
		}
		setIconImage(img, icon);
	}
	button.append(img);
};

// Serialize a .desktop file while preserving any extra keys from an existing file.
export const buildDesktopFileText = (
	data: LauncherEditorResult,
	existingText?: string
): string => {
	const extra = new Map<string, string>();
	if (existingText) {
		const parsed = parseDesktopFile(existingText);
		const group = parsed.groups.get('Desktop Entry');
		if (group) {
			for (const [key, value] of group.values.entries()) {
				extra.set(key, value);
			}
		}
	}

	const managed = new Set([
		'Version',
		'Type',
		'Name',
		'Comment',
		'Exec',
		'URL',
		'Icon',
		'Path',
		'Terminal',
		'StartupNotify',
	]);

	const entries: Array<readonly [string, DesktopValue | undefined]> = [
		['Version', '1.0'],
		['Type', data.type],
		['Name', data.name],
		['Comment', data.comment || undefined],
		['Exec', data.type === 'Application' ? data.exec : undefined],
		['URL', data.type === 'Link' ? data.url : undefined],
		['Icon', data.icon || undefined],
		['Path', data.type === 'Application' && data.workingDirectory ? data.workingDirectory : undefined],
		['Terminal', data.type === 'Application' ? data.terminal : undefined],
		['StartupNotify', data.type === 'Application' ? data.startupNotify : undefined],
	];

	for (const [key, value] of extra.entries()) {
		if (!managed.has(key)) entries.push([key, value]);
	}

	return serializeDesktopFile(entries);
};

const readableSize = (size: number): string =>
	size < 1024
		? size + ' B'
		: size < 1048576
			? (size / 1024).toFixed(1) + ' KiB'
			: (size / 1048576).toFixed(1) + ' MiB';

// 1:1 XFCE4 exo-desktop-item-edit ("Create Launcher", "Create Link", "Edit Launcher")
export const openLauncherEditorDialog = (
	options: LauncherEditorOptions
): Promise<LauncherEditorResult | null> =>
	new Promise((resolve) => {
		let settled = false;
		const finish = (value: LauncherEditorResult | null): void => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		const isLink = options.mode === 'create-link' || options.initial?.type === 'Link';
		const title =
			options.mode === 'create-launcher'
				? 'Create Launcher'
				: options.mode === 'create-link'
					? 'Create Link'
					: 'Edit Launcher';

		options.api.openWindow({
			title,
			appId: 'exo-desktop-item-edit',
			icon: iconUrl(isLink ? 'apps/16/internet-web-browser.png' : 'mimetypes/16/application-x-executable.png'),
			width: 470,
			height: isLink ? 310 : 395,
			minWidth: 380,
			minHeight: 280,
			resizable: true,
			position: 'center',
			render(win) {
				if (options.parentWindow) win.setTransientFor(options.parentWindow);

				const root = create('div', 'vo-xfce-dlg');
				const body = create('div', 'vo-xfce-dlg-body');
				const grid = create('div', 'vo-xfce-dlg-grid');

				let currentType: 'Application' | 'Link' = isLink ? 'Link' : 'Application';
				let currentIcon = options.initial?.icon ?? '';
				let existingText: string | undefined;

				const nameInput = create('input', 'vo-xfce-dlg-input');
				nameInput.type = 'text';
				nameInput.value = options.initial?.name ?? '';
				nameInput.placeholder = currentType === 'Link' ? 'Website Name' : 'Application Name';

				const commentInput = create('input', 'vo-xfce-dlg-input');
				commentInput.type = 'text';
				commentInput.value = options.initial?.comment ?? '';

				const commandRow = create('div', 'vo-xfce-dlg-input-row');
				const commandInput = create('input', 'vo-xfce-dlg-input');
				commandInput.type = 'text';
				commandInput.value = options.initial?.exec ?? '';
				commandInput.placeholder = 'e.g. vibeos-open terminal';
				const browseAppBtn = create('button', 'vo-xfce-dlg-btn', 'Browse...');
				browseAppBtn.type = 'button';
				browseAppBtn.style.minWidth = '64px';
				commandRow.append(commandInput, browseAppBtn);

				const urlInput = create('input', 'vo-xfce-dlg-input');
				urlInput.type = 'url';
				urlInput.value = options.initial?.url ?? (currentType === 'Link' ? 'https://' : '');
				urlInput.placeholder = 'https://example.com';

				const workDirInput = create('input', 'vo-xfce-dlg-input');
				workDirInput.type = 'text';
				workDirInput.value = options.initial?.workingDirectory ?? '';
				workDirInput.placeholder = '/home/user';

				// Icon selector button (wired to 1:1 ExoIconChooserDialog)
				const iconRow = create('div', 'vo-xfce-dlg-icon-row');
				const iconBtn = create('button', 'vo-xfce-dlg-icon-btn');
				iconBtn.type = 'button';
				iconBtn.title = 'Click to select an icon';
				iconBtn.setAttribute('aria-label', 'Select an Icon');

				const iconMeta = create('div', 'vo-xfce-dlg-icon-meta');
				const iconNameLabel = create('span', 'vo-xfce-dlg-icon-name', currentIcon || 'No icon selected');
				const iconActions = create('div', 'vo-xfce-dlg-input-row');
				const chooseIconBtn = create('button', 'vo-xfce-dlg-btn', 'Choose Icon...');
				chooseIconBtn.type = 'button';
				const clearIconBtn = create('button', 'vo-xfce-dlg-btn', 'Clear');
				clearIconBtn.type = 'button';
				clearIconBtn.style.minWidth = '54px';
				iconActions.append(chooseIconBtn, clearIconBtn);
				iconMeta.append(iconNameLabel, iconActions);
				iconRow.append(iconBtn, iconMeta);

				const updateIconUi = (icon: string): void => {
					currentIcon = icon;
					renderIconPreview(iconBtn, currentIcon);
					iconNameLabel.textContent = currentIcon
						? currentIcon.startsWith('data:')
							? 'Custom image'
							: currentIcon
						: 'No icon selected';
					clearIconBtn.disabled = !currentIcon;
				};
				updateIconUi(currentIcon);

				const pickIcon = async (): Promise<void> => {
					const chosen = await openXfceIconChooser({
						api: options.api,
						initialIcon: currentIcon,
						parentWindow: win,
					});
					if (chosen !== null) updateIconUi(chosen);
				};

				iconBtn.addEventListener('click', () => void pickIcon());
				chooseIconBtn.addEventListener('click', () => void pickIcon());
				clearIconBtn.addEventListener('click', () => updateIconUi(''));

				// Options checkboxes
				const optionsWrap = create('div', 'vo-xfce-dlg-options');
				const startupLabel = create('label', 'vo-xfce-dlg-check');
				const startupCheck = create('input');
				startupCheck.type = 'checkbox';
				startupCheck.checked = options.initial?.startupNotify ?? false;
				startupLabel.append(startupCheck, document.createTextNode('Use startup notification'));

				const terminalLabel = create('label', 'vo-xfce-dlg-check');
				const terminalCheck = create('input');
				terminalCheck.type = 'checkbox';
				terminalCheck.checked = options.initial?.terminal ?? false;
				terminalLabel.append(terminalCheck, document.createTextNode('Run in terminal'));
				optionsWrap.append(startupLabel, terminalLabel);

				const addRow = (text: string, control: HTMLElement): [HTMLLabelElement, HTMLElement] => {
					const lbl = create('label', '', text);
					grid.append(lbl, control);
					return [lbl, control];
				};

				addRow('Name:', nameInput);
				addRow('Comment:', commentInput);
				const [cmdLabel] = addRow('Command:', commandRow);
				const [urlLabel] = addRow('URL:', urlInput);
				const [dirLabel] = addRow('Working Directory:', workDirInput);
				addRow('Icon:', iconRow);
				const [optLabel] = addRow('Options:', optionsWrap);

				const syncTypeVisibility = (): void => {
					const link = currentType === 'Link';
					cmdLabel.hidden = link;
					commandRow.hidden = link;
					dirLabel.hidden = link;
					workDirInput.hidden = link;
					optLabel.hidden = link;
					optionsWrap.hidden = link;
					urlLabel.hidden = !link;
					urlInput.hidden = !link;
				};
				syncTypeVisibility();

				const errorLine = create('p', 'vo-xfce-dlg-error');
				errorLine.hidden = true;
				body.append(grid, errorLine);

				// Footer
				const footer = create('footer', 'vo-xfce-dlg-footer');
				const cancelBtn = create('button', 'vo-xfce-dlg-btn', 'Cancel');
				cancelBtn.type = 'button';
				const saveBtn = create(
					'button',
					'vo-xfce-dlg-btn vo-xfce-dlg-btn-primary',
					options.mode === 'edit' ? 'Save' : 'Create'
				);
				saveBtn.type = 'button';
				footer.append(cancelBtn, saveBtn);

				root.append(body, footer);
				win.content.append(root);

				const validate = (): void => {
					const hasName = nameInput.value.trim().length > 0;
					const hasTarget =
						currentType === 'Link'
							? urlInput.value.trim().length > 0
							: commandInput.value.trim().length > 0;
					saveBtn.disabled = !hasName || !hasTarget;
				};
				nameInput.addEventListener('input', validate);
				commandInput.addEventListener('input', validate);
				urlInput.addEventListener('input', validate);
				validate();

				// Load existing .desktop file if filePath provided
				if (options.mode === 'edit' && options.filePath) {
					void (async () => {
						try {
							const bytes = await fs.readFile(options.filePath!);
							existingText = new TextDecoder().decode(bytes);
							const parsed = desktopEntryFromText(
								options.filePath!.slice(options.filePath!.lastIndexOf('/') + 1),
								options.filePath!,
								existingText,
								navigator.language || 'en'
							);
							if (parsed) {
								currentType = parsed.type === 'Link' ? 'Link' : 'Application';
								nameInput.value = parsed.name;
								commentInput.value = parsed.comment;
								commandInput.value = parsed.exec;
								urlInput.value = parsed.url;
								workDirInput.value = parsed.workingDirectory;
								startupCheck.checked = parsed.startupNotify;
								terminalCheck.checked = parsed.terminal;
								updateIconUi(parsed.icon);
								syncTypeVisibility();
								validate();
							}
						} catch {}
					})();
				}

				// Quick application command picker
				browseAppBtn.addEventListener('click', () => {
					void openApplicationPicker(options.api, win).then((picked) => {
						if (!picked) return;
						commandInput.value = picked.exec;
						if (!nameInput.value.trim()) nameInput.value = picked.name;
						if (!commentInput.value.trim() && picked.comment) commentInput.value = picked.comment;
						if (!currentIcon && picked.icon) updateIconUi(picked.icon);
						validate();
					});
				});

				const save = async (): Promise<void> => {
					errorLine.hidden = true;
					const result: LauncherEditorResult = {
						type: currentType,
						name: nameInput.value.trim(),
						comment: commentInput.value.trim(),
						exec: commandInput.value.trim(),
						url: urlInput.value.trim(),
						workingDirectory: workDirInput.value.trim(),
						icon: currentIcon,
						terminal: terminalCheck.checked,
						startupNotify: startupCheck.checked,
					};
					if (!result.name) return;
					if (result.type === 'Link' && !/^[a-z][a-z0-9+.-]*:/i.test(result.url)) {
						result.url = 'https://' + result.url;
					}

					const text = buildDesktopFileText(result, existingText);

					try {
						if (options.desktopId) {
							await installUserApplication(options.desktopId, text);
							result.filePath = userApplicationsDir + '/' + options.desktopId;
						} else if (options.mode === 'edit' && options.filePath) {
							await fs.writeFile(options.filePath, text);
							result.filePath = options.filePath;
						} else if (options.directory) {
							const kernel = await getKernel();
							await kernel.fs.mkdir(options.directory, { recursive: true });
							const base = sanitizeDesktopFilename(result.name);
							let target = options.directory + '/' + base;
							let counter = 2;
							while (await kernel.fs.exists(target)) {
								target =
									options.directory +
									'/' +
									base.replace(/\.desktop$/, `-${counter++}.desktop`);
							}
							await fs.writeFile(target, text);
							result.filePath = target;
						}
						window.dispatchEvent(new Event('vibeos:files-changed'));
						options.onSaved?.(result);
						finish(result);
						win.close();
					} catch (error) {
						errorLine.textContent =
							'Failed to save launcher: ' + (error instanceof Error ? error.message : String(error));
						errorLine.hidden = false;
					}
				};

				cancelBtn.addEventListener('click', () => {
					finish(null);
					win.close();
				});
				saveBtn.addEventListener('click', () => void save());

				root.addEventListener('keydown', (event) => {
					if (event.key === 'Escape') {
						event.preventDefault();
						finish(null);
						win.close();
					} else if (event.key === 'Enter' && !saveBtn.disabled) {
						if (document.activeElement instanceof HTMLButtonElement) return;
						event.preventDefault();
						void save();
					}
				});

				queueMicrotask(() => nameInput.focus());
				return () => finish(null);
			},
		});
	});

// Application picker used by "Browse..." in Create/Edit Launcher and "Open With..."
const openApplicationPicker = (
	api: DesktopAPI,
	parentWindow?: DesktopWindow | null,
	title = 'Choose Application',
	acceptLabel = 'Select'
): Promise<DesktopEntry | null> =>
	new Promise((resolve) => {
		let settled = false;
		const finish = (entry: DesktopEntry | null): void => {
			if (settled) return;
			settled = true;
			resolve(entry);
		};

		api.openWindow({
			title,
			appId: 'xfce-app-chooser',
			icon: iconUrl('categories/16/applications-other.png'),
			width: 420,
			height: 400,
			minWidth: 320,
			minHeight: 260,
			resizable: true,
			position: 'center',
			render(win) {
				if (parentWindow) win.setTransientFor(parentWindow);
				const root = create('div', 'vo-xfce-dlg');
				const body = create('div', 'vo-xfce-dlg-body');
				const search = create('input', 'vo-xfce-dlg-input');
				search.type = 'search';
				search.placeholder = 'Search applications...';
				const list = create('div', 'vo-xfce-dlg-list');
				list.setAttribute('role', 'listbox');
				body.append(search, list);

				const footer = create('footer', 'vo-xfce-dlg-footer');
				const cancelBtn = create('button', 'vo-xfce-dlg-btn', 'Cancel');
				cancelBtn.type = 'button';
				const okBtn = create('button', 'vo-xfce-dlg-btn vo-xfce-dlg-btn-primary', acceptLabel);
				okBtn.type = 'button';
				okBtn.disabled = true;
				footer.append(cancelBtn, okBtn);

				root.append(body, footer);
				win.content.append(root);

				const allApps = [...applicationEntries().values()]
					.filter((entry) => entryVisible(entry) && entry.type === 'Application')
					.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

				let picked: DesktopEntry | null = null;

				const draw = (): void => {
					const q = search.value.trim().toLowerCase();
					list.replaceChildren();
					const filtered = q
						? allApps.filter((e) => (e.name + ' ' + e.comment + ' ' + e.exec).toLowerCase().includes(q))
						: allApps;
					for (const app of filtered) {
						const row = create('button', 'vo-xfce-dlg-list-row');
						row.type = 'button';
						row.setAttribute('role', 'option');
						if (picked?.id === app.id) row.classList.add('vo-selected');
						const img = create('img');
						img.alt = '';
						setIconImage(img, app.icon);
						const text = create('span', 'vo-xfce-dlg-list-text');
						text.append(create('strong', '', app.name), create('small', '', app.comment || app.exec));
						row.append(img, text);
						row.addEventListener('click', () => {
							picked = app;
							okBtn.disabled = false;
							draw();
						});
						row.addEventListener('dblclick', () => {
							picked = app;
							finish(picked);
							win.close();
						});
						list.append(row);
					}
				};
				draw();
				search.addEventListener('input', draw);
				cancelBtn.addEventListener('click', () => {
					finish(null);
					win.close();
				});
				okBtn.addEventListener('click', () => {
					if (!picked) return;
					finish(picked);
					win.close();
				});
				root.addEventListener('keydown', (event) => {
					if (event.key === 'Escape') {
						event.preventDefault();
						finish(null);
						win.close();
					} else if (event.key === 'Enter' && picked) {
						event.preventDefault();
						finish(picked);
						win.close();
					}
				});
				queueMicrotask(() => search.focus());
				return () => finish(null);
			},
		});
	});

// XFCE4 "Open With..." dialog for any file
export const openWithDialog = async (api: DesktopAPI, filePath: string): Promise<void> => {
	const name = filePath.slice(filePath.lastIndexOf('/') + 1) || filePath;
	const picked = await openApplicationPicker(api, null, `Open "${name}" with`, 'Open');
	if (!picked) return;
	await launchEntry(picked, [filePath]);
};

// XFCE4 Thunar/xfdesktop Properties dialog with General + Launcher tabs (for .desktop files)
export const openFilePropertiesDialog = async (
	api: DesktopAPI,
	filePath: string,
	onChanged?: () => void
): Promise<void> => {
	const info = await fs.stat(filePath);
	const fileName = filePath.slice(filePath.lastIndexOf('/') + 1) || '/';
	const isDesktopFile = !info.isDirectory() && fileName.endsWith('.desktop');
	let existingText = '';
	let parsedEntry: DesktopEntry | null = null;
	if (isDesktopFile) {
		try {
			const bytes = await fs.readFile(filePath);
			existingText = new TextDecoder().decode(bytes);
			parsedEntry = desktopEntryFromText(fileName, filePath, existingText, navigator.language || 'en');
		} catch {}
	}

	api.openWindow({
		title: `${parsedEntry?.name ?? fileName} - Properties`,
		appId: 'thunar-properties',
		icon: iconUrl('actions/16/document-properties.png'),
		width: 450,
		height: isDesktopFile ? 430 : 310,
		minWidth: 360,
		minHeight: 260,
		resizable: true,
		position: 'center',
		render(win) {
			const root = create('div', 'vo-xfce-dlg');
			const tabs = create('div', 'vo-xfce-dlg-tabs');
			tabs.setAttribute('role', 'tablist');

			const generalTab = create('button', 'vo-xfce-dlg-tab vo-selected', 'General');
			generalTab.type = 'button';
			generalTab.setAttribute('role', 'tab');
			tabs.append(generalTab);

			let launcherTab: HTMLButtonElement | null = null;
			if (isDesktopFile) {
				launcherTab = create('button', 'vo-xfce-dlg-tab', 'Launcher');
				launcherTab.type = 'button';
				launcherTab.setAttribute('role', 'tab');
				tabs.append(launcherTab);
			}

			const generalPane = create('div', 'vo-xfce-dlg-body');
			const launcherPane = create('div', 'vo-xfce-dlg-body');
			launcherPane.hidden = true;

			let currentIcon = parsedEntry?.icon ?? '';

			// General pane header with icon preview (clickable for .desktop files!)
			const head = create('div', 'vo-xfce-dlg-prop-head');
			const generalIconBtn = create('button', 'vo-xfce-dlg-icon-btn');
			generalIconBtn.type = 'button';
			if (isDesktopFile) {
				generalIconBtn.title = 'Click to select an icon';
				generalIconBtn.setAttribute('aria-label', 'Select an Icon');
				renderIconPreview(generalIconBtn, currentIcon);
			} else {
				generalIconBtn.disabled = true;
				renderIconPreview(
					generalIconBtn,
					info.isDirectory() ? 'places/32/folder.png' : 'mimetypes/32/text-x-generic.png'
				);
			}

			const headText = create('div');
			headText.append(create('strong', '', parsedEntry?.name ?? fileName));
			if (parsedEntry?.comment) {
				const sub = create('div', 'vo-xfce-dlg-icon-name', parsedEntry.comment);
				headText.append(sub);
			}
			head.append(generalIconBtn, headText);

			const propTable = create('div', 'vo-xfce-dlg-prop-table');
			const addProp = (label: string, value: string): void => {
				propTable.append(
					create('div', 'vo-xfce-dlg-prop-label', label + ':'),
					create('div', 'vo-xfce-dlg-prop-value', value)
				);
			};
			addProp('File Name', fileName);
			addProp(
				'Type',
				info.isDirectory()
					? 'Folder (inode/directory)'
					: isDesktopFile
						? 'Desktop Configuration File (application/x-desktop)'
						: 'File'
			);
			addProp('Location', filePath.slice(0, filePath.lastIndexOf('/')) || '/');
			addProp('Size', readableSize(info.size));
			addProp('Modified', Number.isFinite(info.mtimeMs) ? new Date(info.mtimeMs).toLocaleString() : 'Unknown');
			generalPane.append(head, propTable);

			// Launcher tab controls (only for .desktop files)
			let saveLauncherChanges: (() => Promise<void>) | null = null;
			let syncLauncherIcon: ((icon: string) => void) | null = null;

			if (isDesktopFile) {
				const grid = create('div', 'vo-xfce-dlg-grid');
				const isLink = parsedEntry?.type === 'Link';

				const nameInput = create('input', 'vo-xfce-dlg-input');
				nameInput.value = parsedEntry?.name ?? fileName.replace(/\.desktop$/, '');
				const commentInput = create('input', 'vo-xfce-dlg-input');
				commentInput.value = parsedEntry?.comment ?? '';
				const cmdInput = create('input', 'vo-xfce-dlg-input');
				cmdInput.value = parsedEntry?.exec ?? '';
				const urlInput = create('input', 'vo-xfce-dlg-input');
				urlInput.value = parsedEntry?.url ?? '';
				const workDirInput = create('input', 'vo-xfce-dlg-input');
				workDirInput.value = parsedEntry?.workingDirectory ?? '';

				const launcherIconRow = create('div', 'vo-xfce-dlg-icon-row');
				const launcherIconBtn = create('button', 'vo-xfce-dlg-icon-btn');
				launcherIconBtn.type = 'button';
				launcherIconBtn.title = 'Click to select an icon';
				launcherIconBtn.setAttribute('aria-label', 'Select an Icon');
				const launcherIconName = create('span', 'vo-xfce-dlg-icon-name', currentIcon || 'No icon selected');
				const chooseBtn = create('button', 'vo-xfce-dlg-btn', 'Select Icon...');
				chooseBtn.type = 'button';
				const iconMeta = create('div', 'vo-xfce-dlg-icon-meta');
				iconMeta.append(launcherIconName, chooseBtn);
				launcherIconRow.append(launcherIconBtn, iconMeta);

				const startupCheck = create('input');
				startupCheck.type = 'checkbox';
				startupCheck.checked = parsedEntry?.startupNotify ?? false;
				const terminalCheck = create('input');
				terminalCheck.type = 'checkbox';
				terminalCheck.checked = parsedEntry?.terminal ?? false;

				const opts = create('div', 'vo-xfce-dlg-options');
				const l1 = create('label', 'vo-xfce-dlg-check');
				l1.append(startupCheck, document.createTextNode('Use startup notification'));
				const l2 = create('label', 'vo-xfce-dlg-check');
				l2.append(terminalCheck, document.createTextNode('Run in terminal'));
				opts.append(l1, l2);

				const row = (label: string, control: HTMLElement): void => {
					grid.append(create('label', '', label), control);
				};
				row('Name:', nameInput);
				row('Comment:', commentInput);
				if (isLink) {
					row('URL:', urlInput);
				} else {
					row('Command:', cmdInput);
					row('Working Directory:', workDirInput);
				}
				row('Icon:', launcherIconRow);
				if (!isLink) row('Options:', opts);

				const statusLine = create('p', 'vo-xfce-dlg-error');
				statusLine.hidden = true;
				launcherPane.append(grid, statusLine);

				syncLauncherIcon = (icon: string) => {
					currentIcon = icon;
					renderIconPreview(generalIconBtn, currentIcon);
					renderIconPreview(launcherIconBtn, currentIcon);
					launcherIconName.textContent = currentIcon
						? currentIcon.startsWith('data:')
							? 'Custom image'
							: currentIcon
						: 'No icon selected';
				};
				syncLauncherIcon(currentIcon);

				saveLauncherChanges = async () => {
					const data: LauncherEditorResult = {
						type: isLink ? 'Link' : 'Application',
						name: nameInput.value.trim() || fileName.replace(/\.desktop$/, ''),
						comment: commentInput.value.trim(),
						exec: cmdInput.value.trim(),
						url: urlInput.value.trim(),
						workingDirectory: workDirInput.value.trim(),
						icon: currentIcon,
						terminal: terminalCheck.checked,
						startupNotify: startupCheck.checked,
					};
					const text = buildDesktopFileText(data, existingText);
					existingText = text;
					await fs.writeFile(filePath, text);
					if (filePath.startsWith(userApplicationsDir + '/')) {
						await installUserApplication(fileName, text);
					}
					window.dispatchEvent(new Event('vibeos:files-changed'));
					onChanged?.();
				};

				const pickIconAndSave = async (): Promise<void> => {
					const chosen = await openXfceIconChooser({
						api,
						initialIcon: currentIcon,
						parentWindow: win,
					});
					if (chosen === null) return;
					syncLauncherIcon?.(chosen);
					try {
						await saveLauncherChanges?.();
					} catch (error) {
						statusLine.textContent =
							'Failed to write icon: ' + (error instanceof Error ? error.message : String(error));
						statusLine.hidden = false;
					}
				};

				generalIconBtn.addEventListener('click', () => void pickIconAndSave());
				launcherIconBtn.addEventListener('click', () => void pickIconAndSave());
				chooseBtn.addEventListener('click', () => void pickIconAndSave());
			}

			const showTab = (which: 'general' | 'launcher'): void => {
				generalPane.hidden = which !== 'general';
				launcherPane.hidden = which !== 'launcher';
				generalTab.classList.toggle('vo-selected', which === 'general');
				launcherTab?.classList.toggle('vo-selected', which === 'launcher');
			};
			generalTab.addEventListener('click', () => showTab('general'));
			launcherTab?.addEventListener('click', () => showTab('launcher'));

			const footer = create('footer', 'vo-xfce-dlg-footer');
			if (isDesktopFile && saveLauncherChanges) {
				const saveBtn = create('button', 'vo-xfce-dlg-btn vo-xfce-dlg-btn-primary', 'Save');
				saveBtn.type = 'button';
				saveBtn.addEventListener('click', async () => {
					await saveLauncherChanges?.();
					win.close();
				});
				footer.append(saveBtn);
			}
			const closeBtn = create('button', 'vo-xfce-dlg-btn', 'Close');
			closeBtn.type = 'button';
			closeBtn.addEventListener('click', () => win.close());
			footer.append(closeBtn);

			root.append(tabs, generalPane, launcherPane, footer);
			win.content.append(root);

			root.addEventListener('keydown', (event) => {
				if (event.key === 'Escape') {
					event.preventDefault();
					win.close();
				}
			});
		},
	});
};
