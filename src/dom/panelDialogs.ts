// Panel dialogs: Add New Items (panel/panel-item-dialog.c), the confirmation
// prompts from panel-preferences-dialog.c and xfce-panel-plugin.c, plugin About
// dialogs and the properties dialogs of the internal plugins (launcher,
// tasklist, pager, actions, separator and showdesktop).
import { iconUrl } from './types';
import type { DesktopAPI, DesktopWindow } from './types';
import { xfconf, panelPluginTypes, validLauncherItem } from './xfconf';
import type { PanelPluginTypeName } from './xfconf';
import { pluginProperty, setPluginProperty } from './xfceLayout';
import { panelPluginInfo, pluginType } from './panelPlugins';
import type { PanelManager } from './panelPlugins';
import { flattenApplications, resolveLauncherItem } from './panelBuiltins';
import { applicationEntry, onApplicationsChanged } from './appRegistry';
import { openLauncherEditorDialog } from './xfceLauncherDialog';
import { sessionAction } from './sessionActions';
import type { AppEntry } from './types';
import './panelDialogs.css';

export type PanelSettingsTarget = 'Display' | 'Items' | 'Applications Menu' | 'Directory Menu';
export interface PanelDialogs {
	addItems(panel: number): void;
	confirm(options: ConfirmOptions, accept: () => void): void;
	about(plugin: number): void;
	aboutPanel(): void;
	properties(plugin: number): void;
	removePlugin(plugin: number): void;
	removePanel(panel: number): void;
	workspaceSettings(): void;
}
export interface ConfirmOptions {
	title: string;
	primary: string;
	secondary: string;
	accept: string;
	icon?: string;
}
interface PanelDialogOptions {
	api: DesktopAPI;
	manager(): PanelManager | null;
	menuEntries(): AppEntry[];
	openSettings(tab: PanelSettingsTarget, panel?: number): void;
	openUrl(url: string): void;
}

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};
const button = (label: string, activate: () => void, className = ''): HTMLButtonElement => {
	const node = create('button', ('vo-xfce-button ' + className).trim(), label);
	node.type = 'button';
	node.addEventListener('click', activate);
	return node;
};
const picture = (path: string, size = 16): HTMLImageElement => {
	const node = create('img');
	node.src = /^https:\/\//.test(path) ? path : iconUrl(path);
	node.alt = '';
	node.width = size;
	node.height = size;
	return node;
};
const section = (title: string): HTMLElement => {
	const group = create('section', 'vo-xfce-section');
	group.append(create('h3', '', title));
	return group;
};
const field = (title: string, control: HTMLElement, description = ''): HTMLElement => {
	const row = create('div', 'vo-xfce-field');
	const caption = create('div', 'vo-xfce-field-caption');
	const label = create('label', '', title);
	const id = 'vo-panel-dialog-' + Math.random().toString(36).slice(2);
	control.id = id;
	label.htmlFor = id;
	caption.append(label);
	if (description) caption.append(create('span', '', description));
	const holder = create('div', 'vo-xfce-field-control');
	holder.append(control);
	row.append(caption, holder);
	return row;
};
// GtkNotebook stand-in shared by the plugin dialogs.
const notebook = (pages: Array<{ title: string; content: HTMLElement }>): HTMLElement => {
	const root = create('div', 'vo-xfce-notebook');
	const tabs = create('div', 'vo-xfce-notebook-tabs');
	tabs.setAttribute('role', 'tablist');
	const panels = create('div', 'vo-xfce-notebook-panels');
	const buttons = pages.map((page, index) => {
		const tab = button(page.title, () => show(index), 'vo-xfce-notebook-tab');
		tab.setAttribute('role', 'tab');
		tab.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
			event.preventDefault();
			const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + pages.length) % pages.length;
			show(next);
			buttons[next].focus();
		});
		page.content.setAttribute('role', 'tabpanel');
		tabs.append(tab);
		panels.append(page.content);
		return tab;
	});
	const show = (index: number): void =>
		pages.forEach((page, position) => {
			page.content.hidden = position !== index;
			buttons[position].classList.toggle('vo-selected', position === index);
			buttons[position].setAttribute('aria-selected', String(position === index));
		});
	root.append(tabs, panels);
	show(0);
	return root;
};
// Bound controls for /plugins/plugin-N/<name>.
const pluginCheck = (plugin: number, name: string, label: string): HTMLElement => {
	const wrapper = create('label', 'vo-xfce-check');
	const input = create('input');
	input.type = 'checkbox';
	input.checked = pluginProperty<boolean>(plugin, name);
	input.dataset.property = name;
	input.addEventListener('change', () => setPluginProperty(plugin, name, input.checked));
	const text = create('span');
	text.append(create('strong', '', label));
	wrapper.append(input, text);
	return wrapper;
};
const pluginChoice = (plugin: number, name: string, label: string, options: string[]): HTMLElement => {
	const select = create('select', 'vo-xfce-select');
	select.dataset.property = name;
	options.forEach((title, index) => {
		const option = create('option', '', title);
		option.value = String(index);
		select.append(option);
	});
	select.value = String(pluginProperty<number>(plugin, name));
	select.addEventListener('change', () => setPluginProperty(plugin, name, Number(select.value)));
	return field(label, select);
};
const pluginSpin = (plugin: number, name: string, label: string, min: number, max: number): HTMLElement => {
	const input = create('input', 'vo-xfce-input vo-panel-dialog-spin');
	input.type = 'number';
	input.min = String(min);
	input.max = String(max);
	input.step = '1';
	input.dataset.property = name;
	input.value = String(pluginProperty<number>(plugin, name));
	input.addEventListener('change', () => {
		const next = Math.max(min, Math.min(max, Math.round(Number(input.value) || min)));
		input.value = String(next);
		setPluginProperty(plugin, name, next);
	});
	return field(label, input);
};

// Copyright lines from each plugin's about dialog.
const copyright: Partial<Record<PanelPluginTypeName, string>> = {
	docklike: 'Copyright © 2019-2024 Nicolas Szabo, David Keogh and Gaël Bonithon',
};

export const createPanelDialogs = (options: PanelDialogOptions): PanelDialogs => {
	const open = new Map<string, DesktopWindow>();
	// One dialog per key, like the panel's dialog singletons: a second request
	// raises the existing window instead of opening another.
	const dialog = (
		key: string,
		title: string,
		icon: string,
		size: { width: number; height: number },
		build: (body: HTMLElement, win: DesktopWindow, footer: HTMLElement) => (() => void) | void
	): DesktopWindow => {
		const existing = open.get(key);
		if (existing?.element.isConnected) {
			existing.focus();
			return existing;
		}
		const win = options.api.openWindow({
			title,
			appId: 'xfce4-panel',
			icon: iconUrl(icon),
			width: size.width,
			height: size.height,
			minWidth: 300,
			minHeight: 150,
			position: 'center',
			render(current) {
				const root = create('div', 'vo-panel-dialog');
				root.dataset.dialog = key.replace(/:.*$/, '');
				const body = create('div', 'vo-panel-dialog-body');
				const footer = create('footer', 'vo-panel-dialog-footer');
				root.append(body, footer);
				current.content.append(root);
				const cleanup = build(body, current, footer);
				return () => {
					cleanup?.();
					if (open.get(key) === current) open.delete(key);
				};
			},
		});
		open.set(key, win);
		return win;
	};
	const header = (icon: string, title: string, subtitle = ''): HTMLElement => {
		const node = create('header', 'vo-panel-dialog-header');
		const text = create('div');
		text.append(create('strong', '', title));
		if (subtitle) text.append(create('span', '', subtitle));
		node.append(picture(icon, 32), text);
		return node;
	};
	const help = (topic: string): HTMLButtonElement =>
		button(
			'Help',
			() => options.openUrl('https://docs.xfce.org/xfce/xfce4-panel/' + topic),
			'vo-panel-dialog-help'
		);

	// xfce_dialog_confirm(): a message dialog with Cancel and one action.
	const confirm = (settings: ConfirmOptions, accept: () => void): void => {
		dialog(
			'confirm:' + settings.primary,
			settings.title,
			settings.icon ?? 'status/16/dialog-warning.png',
			{ width: 430, height: 170 },
			(body, win, footer) => {
				body.classList.add('vo-panel-confirm');
				const text = create('div', 'vo-panel-confirm-text');
				text.append(create('strong', '', settings.primary), create('p', '', settings.secondary));
				body.append(picture(settings.icon ?? 'status/32/dialog-warning.png', 32), text);
				const cancel = button('Cancel', () => win.close());
				const ok = button(
					settings.accept,
					() => {
						win.close();
						accept();
					},
					'vo-panel-dialog-accept'
				);
				footer.append(cancel, ok);
				body.addEventListener('keydown', (event) => {
					if (event.key === 'Escape') win.close();
				});
				queueMicrotask(() => ok.focus());
			}
		);
	};
	const removePlugin = (plugin: number): void => {
		const manager = options.manager();
		const item = manager?.item(plugin);
		if (!manager || !item) return;
		confirm(
			{
				title: 'Remove',
				primary: 'Are you sure that you want to remove "' + displayName(plugin) + '"?',
				secondary: 'Removing the item from the panel also means its configuration will be lost.',
				accept: 'Remove',
				icon: 'actions/32/list-remove.png',
			},
			() => manager.removePlugin(plugin)
		);
	};
	const removePanel = (panel: number): void => {
		const manager = options.manager();
		if (!manager || manager.panels().length < 2) return;
		confirm(
			{
				title: 'Remove',
				primary: 'Are you sure you want to remove panel ' + panel + '?',
				secondary: 'The panel and plugin configurations will be permanently removed',
				accept: 'Remove',
				icon: 'actions/32/list-remove.png',
			},
			() => manager.removePanel(panel)
		);
	};
	// Launchers show their first item, like the Items tab of the preferences.
	const displayName = (plugin: number): string => {
		const type = pluginType(plugin);
		if (!type) return 'Plugin';
		if (type === 'launcher') {
			const first = pluginProperty<readonly string[]>(plugin, 'items')[0];
			if (first) return resolveLauncherItem(first, options).name;
		}
		return panelPluginInfo[type].name;
	};

	// panel-item-dialog.c: every module with its icon, name and comment,
	// filtered by the search entry. Unique plugins already on a panel are
	// insensitive. Add inserts at the end of the target panel.
	const addItems = (panel: number): void => {
		dialog(
			'add-items',
			'Add New Items',
			'actions/16/list-add.png',
			{ width: 470, height: 470 },
			(body, win, footer) => {
				body.append(header('actions/32/list-add.png', 'Add New Items', 'Add new plugins to the panel'));
				const target = create('p', 'vo-xfce-muted vo-panel-item-target', 'Panel ' + panel);
				const searchRow = create('div', 'vo-panel-item-search');
				const search = create('input', 'vo-xfce-input');
				search.type = 'search';
				search.title = 'Enter search phrase here';
				const label = create('label', '', 'Search:');
				search.id = 'vo-panel-item-search-' + panel;
				label.htmlFor = search.id;
				searchRow.append(label, search);
				const list = create('div', 'vo-panel-item-list');
				list.setAttribute('role', 'listbox');
				list.setAttribute('aria-label', 'Available plugins');
				list.tabIndex = 0;
				let selected: PanelPluginTypeName | null = null;
				const add = button('Add', () => insert(), 'vo-panel-dialog-accept');
				const sorted = [...panelPluginTypes].sort((a, b) =>
					panelPluginInfo[a].name.localeCompare(panelPluginInfo[b].name)
				);
				const insert = (): void => {
					const manager = options.manager();
					if (!manager || !selected || !manager.canAdd(selected)) return;
					const where = manager.panels().includes(panel) ? panel : manager.panels()[0];
					if (where === undefined) return;
					manager.addPlugin(where, selected);
					draw();
				};
				const draw = (): void => {
					const manager = options.manager();
					const filter = search.value.trim().toLowerCase();
					list.replaceChildren();
					for (const type of sorted) {
						const info = panelPluginInfo[type];
						if (filter && !(info.name + ' ' + info.comment + ' ' + type).toLowerCase().includes(filter))
							continue;
						const row = create('div', 'vo-panel-item-row');
						row.setAttribute('role', 'option');
						row.dataset.pluginType = type;
						row.title = 'Internal name: ' + type;
						const available = !!manager?.canAdd(type);
						row.setAttribute('aria-disabled', String(!available));
						row.setAttribute('aria-selected', String(type === selected));
						const text = create('span', 'vo-panel-item-text');
						text.append(create('strong', '', info.name), create('small', '', info.comment));
						row.append(picture(info.icon.replace('/16/', '/32/'), 32), text);
						row.addEventListener('click', () => {
							selected = type;
							draw();
						});
						row.addEventListener('dblclick', () => {
							selected = type;
							insert();
						});
						list.append(row);
					}
					add.disabled = !selected || !manager?.canAdd(selected);
				};
				list.addEventListener('keydown', (event) => {
					const rows = [...list.querySelectorAll<HTMLElement>('.vo-panel-item-row')];
					const index = rows.findIndex((row) => row.dataset.pluginType === selected);
					if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
						event.preventDefault();
						const next =
							rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
						selected = (next?.dataset.pluginType as PanelPluginTypeName | undefined) ?? selected;
						draw();
						list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
					} else if (event.key === 'Enter') {
						event.preventDefault();
						insert();
					}
				});
				search.addEventListener('input', draw);
				body.append(target, searchRow, list);
				footer.append(
					help('add-new-items'),
					create('span', 'vo-panel-dialog-spacer'),
					add,
					button('Close', () => win.close())
				);
				const unsubscribe = xfconf.subscribe(draw, { channel: 'xfce4-panel' });
				draw();
				queueMicrotask(() => search.focus());
				return unsubscribe;
			}
		);
	};

	const about = (plugin: number): void => {
		const type = pluginType(plugin);
		if (!type) return;
		const info = panelPluginInfo[type];
		dialog('about:' + type, 'About ' + info.name, info.icon, { width: 380, height: 300 }, (body, win, footer) => {
			body.classList.add('vo-panel-about');
			body.append(
				picture(info.icon.replace('/16/', '/32/'), 48),
				create('h2', '', info.name),
				create('p', '', info.comment),
				create('p', 'vo-xfce-muted', copyright[type] ?? 'Copyright © 2004-2024 Xfce Development Team'),
				create('p', 'vo-xfce-muted', 'GNU General Public License, version 2 or later')
			);
			footer.append(
				create('span', 'vo-panel-dialog-spacer'),
				button('Close', () => win.close())
			);
		});
	};
	// panel-dialogs.c panel_dialogs_show_about()
	const aboutPanel = (): void => {
		dialog(
			'about:panel',
			'About the Xfce Panel',
			'categories/16/preferences-desktop.png',
			{ width: 380, height: 290 },
			(body, win, footer) => {
				body.classList.add('vo-panel-about');
				body.append(
					picture('categories/32/preferences-desktop.png', 48),
					create('h2', '', 'Xfce Panel'),
					create('p', '', 'The panel of the Xfce Desktop Environment'),
					create('p', 'vo-xfce-muted', 'Copyright © 2004-2024 Xfce Development Team'),
					create('p', 'vo-xfce-muted', 'GNU General Public License, version 2 or later')
				);
				footer.append(
					create('span', 'vo-panel-dialog-spacer'),
					button('Close', () => win.close())
				);
			}
		);
	};

	// xfwm4-workspace-settings: the number of workspaces is an xfwm4 setting.
	const workspaceSettings = (): void => {
		dialog(
			'workspaces',
			'Workspaces',
			'apps/16/cs-screen.png',
			{ width: 360, height: 210 },
			(body, win, footer) => {
				const group = section('General');
				const count = create('input', 'vo-xfce-input vo-panel-dialog-spin');
				count.type = 'number';
				count.min = '1';
				count.max = '12';
				count.value = String(xfconf.getProperty('xfwm4', '/general/workspace_count'));
				count.addEventListener('change', () => {
					const next = Math.max(1, Math.min(12, Math.round(Number(count.value) || 1)));
					count.value = String(next);
					xfconf.setProperty('xfwm4', '/general/workspace_count', next);
				});
				group.append(field('Number of workspaces', count));
				body.append(group);
				footer.append(
					create('span', 'vo-panel-dialog-spacer'),
					button('Close', () => win.close())
				);
				return xfconf.subscribe(
					() => {
						count.value = String(xfconf.getProperty('xfwm4', '/general/workspace_count'));
					},
					{ channel: 'xfwm4', path: '/general/workspace_count' }
				);
			}
		);
	};

	// plugins/launcher/launcher-dialog.c: General lists the items, Advanced
	// holds the behavior switches.
	const launcherDialog = (plugin: number, body: HTMLElement): (() => void) => {
		const general = create('div', 'vo-panel-dialog-page');
		const list = create('div', 'vo-panel-item-list vo-launcher-items');
		list.setAttribute('role', 'listbox');
		list.setAttribute('aria-label', 'Launcher items');
		let selected = 0;
		const items = (): string[] => [...pluginProperty<readonly string[]>(plugin, 'items')];
		const save = (next: string[]): void => setPluginProperty(plugin, 'items', next);
		const toolbar = create('div', 'vo-panel-item-toolbar');
		const tool = (label: string, title: string, activate: () => void): HTMLButtonElement => {
			const node = button(label, activate, 'vo-panel-item-tool');
			node.title = title;
			node.setAttribute('aria-label', title);
			return node;
		};
		const move = (offset: number): void => {
			const entries = items();
			const next = selected + offset;
			if (next < 0 || next >= entries.length) return;
			[entries[selected], entries[next]] = [entries[next], entries[selected]];
			selected = next;
			save(entries);
		};
		const addExisting = tool('+', 'Add one or more existing items to the launcher', () => chooseItems());
		const addNew = tool('New', 'Add a new empty item', () => {
			const desktopId = `launcher-${Date.now()}.desktop`;
			void openLauncherEditorDialog({
				api: options.api,
				mode: 'create-launcher',
				desktopId,
				onSaved() {
					const entries = items();
					if (!entries.includes(desktopId) && entries.length < 64) {
						entries.push(desktopId);
						selected = entries.length - 1;
						save(entries);
					}
				},
			});
		});
		const editSelected = tool('✎', 'Edit the currently selected item', () => {
			const item = items()[selected];
			if (item === undefined) return;
			if (/^https?:\/\//i.test(item)) {
				const resolved = resolveLauncherItem(item, options);
				void openLauncherEditorDialog({
					api: options.api,
					mode: 'edit',
					initial: {
						type: 'Link',
						name: resolved.name,
						url: item,
						icon: resolved.icon,
					},
					onSaved(result) {
						const nextUrl = result.url.trim();
						if (!nextUrl || !validLauncherItem(nextUrl)) return;
						const entries = items();
						entries[selected] = nextUrl;
						save(entries);
					},
				});
				return;
			}
			const existing = applicationEntry(item);
			const desktopId = existing?.id ?? (item.endsWith('.desktop') ? item : `${item.replace(/[^A-Za-z0-9_.-]/g, '-')}.desktop`);
			void openLauncherEditorDialog({
				api: options.api,
				mode: 'edit',
				desktopId,
				initial: existing
					? {
							type: existing.type === 'Link' ? 'Link' : 'Application',
							name: existing.name,
							comment: existing.comment,
							exec: existing.exec,
							url: existing.url,
							workingDirectory: existing.workingDirectory,
							icon: existing.icon,
							terminal: existing.terminal,
							startupNotify: existing.startupNotify,
						}
					: {
							type: 'Application',
							name: resolveLauncherItem(item, options).name,
						},
				onSaved() {
					draw();
				},
			});
		});
		const addLink = tool('Link', 'Add a new hyperlink', () => {
			void openLauncherEditorDialog({
				api: options.api,
				mode: 'create-link',
				initial: { type: 'Link', url: 'https://' },
				onSaved(result) {
					const value = result.url.trim();
					if (!validLauncherItem(value) || !/^https?:\/\//i.test(value)) return;
					const entries = items();
					if (entries.includes(value) || entries.length >= 64) return;
					entries.push(value);
					selected = entries.length - 1;
					save(entries);
				},
			});
		});
		const remove = tool('−', 'Remove the currently selected item', () => {
			const item = items()[selected];
			if (item === undefined) return;
			confirm(
				{
					title: 'Remove',
					primary: 'Are you sure you want to remove "' + resolveLauncherItem(item, options).name + '"?',
					secondary: 'If you delete an item, it will be permanently removed',
					accept: 'Remove',
					icon: 'actions/32/list-remove.png',
				},
				() => {
					save(items().filter((entry) => entry !== item));
					selected = Math.max(0, selected - 1);
				}
			);
		});
		const up = tool('↑', 'Move the currently selected item up by one row', () => move(-1));
		const down = tool('↓', 'Move the currently selected item down by one row', () => move(1));
		toolbar.append(addExisting, addNew, editSelected, addLink, remove, up, down);
		const draw = (): void => {
			const entries = items();
			selected = Math.max(0, Math.min(selected, entries.length - 1));
			list.replaceChildren();
			entries.forEach((item, index) => {
				const resolved = resolveLauncherItem(item, options);
				const row = create('div', 'vo-panel-item-row');
				row.setAttribute('role', 'option');
				row.setAttribute('aria-selected', String(index === selected));
				row.dataset.item = item;
				const text = create('span', 'vo-panel-item-text');
				text.append(create('strong', '', resolved.name), create('small', '', resolved.comment));
				row.append(picture(resolved.icon, 24), text);
				row.addEventListener('click', () => {
					selected = index;
					draw();
				});
				row.addEventListener('dblclick', () => {
					selected = index;
					editSelected.click();
				});
				list.append(row);
			});
			if (!entries.length) list.append(create('p', 'vo-xfce-muted', 'This launcher has no items.'));
			editSelected.disabled = !entries.length;
			remove.disabled = !entries.length;
			up.disabled = selected <= 0;
			down.disabled = selected >= entries.length - 1;
		};
		// The "Add New Items" chooser of launcher-dialog.c lists the menu entries.
		const chooseItems = (): void => {
			dialog(
				'launcher-add:' + plugin,
				'Add New Items',
				'actions/16/list-add.png',
				{ width: 420, height: 440 },
				(inner, chooser, footer) => {
					const search = create('input', 'vo-xfce-input');
					search.type = 'search';
					search.title = 'Enter search phrase here';
					search.setAttribute('aria-label', 'Search');
					const choices = create('div', 'vo-panel-item-list');
					choices.setAttribute('role', 'listbox');
					choices.setAttribute('aria-multiselectable', 'true');
					const picked = new Set<string>();
					const add = button(
						'Add',
						() => {
							const entries = items();
							for (const label of picked)
								if (!entries.includes(label) && entries.length < 64) entries.push(label);
							save(entries);
							chooser.close();
						},
						'vo-panel-dialog-accept'
					);
					const drawChoices = (): void => {
						const filter = search.value.trim().toLowerCase();
						choices.replaceChildren();
						for (const entry of flattenApplications(options.menuEntries())) {
							// a launcher item is the application's desktop file id, as upstream stores it
							const item = entry.desktopId ?? entry.label;
							if (!validLauncherItem(item)) continue;
							if (
								filter &&
								!(entry.label + ' ' + (entry.description ?? '')).toLowerCase().includes(filter)
							)
								continue;
							const row = create('div', 'vo-panel-item-row');
							row.setAttribute('role', 'option');
							row.dataset.item = item;
							row.setAttribute('aria-selected', String(picked.has(item)));
							const text = create('span', 'vo-panel-item-text');
							text.append(
								create('strong', '', entry.label),
								create('small', '', entry.description ?? '')
							);
							row.append(picture(entry.icon, 24), text);
							row.addEventListener('click', () => {
								if (picked.has(item)) picked.delete(item);
								else picked.add(item);
								drawChoices();
							});
							choices.append(row);
						}
						add.disabled = !picked.size;
					};
					search.addEventListener('input', drawChoices);
					inner.append(search, choices);
					footer.append(
						create('span', 'vo-panel-dialog-spacer'),
						button('Cancel', () => chooser.close()),
						add
					);
					drawChoices();
					queueMicrotask(() => search.focus());
				}
			);
		};
		general.append(list, toolbar);
		const advanced = create('div', 'vo-panel-dialog-page');
		advanced.append(
			pluginCheck(plugin, 'disable-tooltips', 'Disable tooltips'),
			pluginCheck(plugin, 'show-label', 'Show label instead of icon'),
			pluginCheck(plugin, 'move-first', 'Show last used item in panel'),
			pluginChoice(plugin, 'arrow-position', 'Arrow button position', [
				'Default',
				'North',
				'West',
				'East',
				'South',
				'Inside Button',
			])
		);
		body.append(
			notebook([
				{ title: 'General', content: general },
				{ title: 'Advanced', content: advanced },
			])
		);
		draw();
		const unsubXfconf = xfconf.subscribe(
			(change) => {
				if (change.path === '/plugins/plugin-' + plugin + '/items' && pluginType(plugin) === 'launcher') draw();
			},
			{ channel: 'xfce4-panel' }
		);
		const unsubApps = onApplicationsChanged(() => draw());
		return () => {
			unsubXfconf();
			unsubApps();
		};
	};

	// plugins/tasklist/tasklist-dialog.glade
	const tasklistDialog = (plugin: number, body: HTMLElement): void => {
		const appearance = section('Appearance');
		appearance.append(
			pluginCheck(plugin, 'show-labels', 'Show button labels'),
			pluginCheck(plugin, 'flat-buttons', 'Show flat buttons'),
			pluginCheck(plugin, 'show-handle', 'Show handle'),
			pluginCheck(plugin, 'show-tooltips', 'Show tooltips'),
			pluginChoice(plugin, 'sort-order', 'Sorting order', [
				'Timestamp',
				'Group title and timestamp',
				'Window title',
				'Group title and window title',
				'None, allow drag-and-drop',
			])
		);
		const behaviour = section('Behaviour');
		behaviour.append(
			pluginChoice(plugin, 'middle-click', 'Middle click action', ['Nothing', 'Close Window', 'Minimize Window']),
			pluginCheck(plugin, 'grouping', 'Group windows by application'),
			pluginCheck(plugin, 'switch-workspace-on-unminimize', 'Restore minimized windows to current workspace'),
			pluginCheck(plugin, 'show-wireframes', 'Draw window frame when hovering a button'),
			pluginCheck(plugin, 'window-scrolling', 'Switch windows using the mouse wheel'),
			pluginCheck(plugin, 'wrap-windows', 'Cycle through windows')
		);
		const filters = section('Filters');
		filters.append(
			pluginCheck(plugin, 'include-all-workspaces', 'Show windows from all workspaces'),
			pluginCheck(plugin, 'show-only-minimized', 'Show only minimized windows')
		);
		body.append(appearance, behaviour, filters);
	};
	// plugins/pager/pager-dialog.glade
	const pagerDialog = (plugin: number, body: HTMLElement): (() => void) => {
		const workspaces = section('Workspaces');
		workspaces.append(button('Workspace Settings...', workspaceSettings, 'vo-panel-workspace-settings'));
		const appearance = section('Appearance');
		const rows = pluginSpin(
			plugin,
			'rows',
			'Number of rows',
			1,
			xfconf.getProperty('xfwm4', '/general/workspace_count')
		);
		appearance.append(
			rows,
			pluginCheck(plugin, 'numbering', 'Show workspace number'),
			pluginCheck(plugin, 'miniature-view', 'Show miniature view')
		);
		const behaviour = section('Behaviour');
		behaviour.append(
			pluginCheck(plugin, 'workspace-scrolling', 'Switch workspaces using the mouse wheel'),
			pluginCheck(plugin, 'wrap-workspaces', 'Wrap around workspaces')
		);
		body.append(workspaces, appearance, behaviour);
		return xfconf.subscribe(
			() => {
				const input = rows.querySelector('input');
				if (input) input.max = String(xfconf.getProperty('xfwm4', '/general/workspace_count'));
			},
			{ channel: 'xfwm4', path: '/general/workspace_count' }
		);
	};
	// plugins/actions/actions-dialog.glade: General (appearance, title,
	// confirmation) and Actions (visible flags and order).
	const actionsDialog = (plugin: number, body: HTMLElement): (() => void) => {
		const general = create('div', 'vo-panel-dialog-page');
		const appearance = pluginChoice(plugin, 'appearance', 'Appearance', ['Action Buttons', 'Session Menu']);
		const title = pluginChoice(plugin, 'button-title', 'Title', ['Full Name', 'Username', 'User ID', 'Custom']);
		const custom = create('input', 'vo-xfce-input');
		custom.type = 'text';
		custom.maxLength = 64;
		custom.value = pluginProperty<string>(plugin, 'custom-title');
		custom.addEventListener('change', () => {
			try {
				setPluginProperty(plugin, 'custom-title', custom.value);
			} catch {
				custom.value = pluginProperty<string>(plugin, 'custom-title');
			}
		});
		const customRow = field('Custom title', custom);
		const confirmation = section('Behavior');
		confirmation.append(pluginCheck(plugin, 'ask-confirmation', 'Show confirmation dialog'));
		const appearanceSection = section('Appearance');
		appearanceSection.append(appearance, title, customRow);
		general.append(appearanceSection, confirmation);
		const actions = create('div', 'vo-panel-dialog-page');
		const table = create('div', 'vo-panel-item-list vo-actions-items');
		table.setAttribute('role', 'listbox');
		table.setAttribute('aria-label', 'Actions');
		let selected = 0;
		const entries = (): string[] => [...pluginProperty<readonly string[]>(plugin, 'items')];
		const save = (next: string[]): void => setPluginProperty(plugin, 'items', next);
		const up = button('↑', () => shift(-1), 'vo-panel-item-tool');
		up.title = 'Move the currently selected item up by one row';
		up.setAttribute('aria-label', up.title);
		const down = button('↓', () => shift(1), 'vo-panel-item-tool');
		down.title = 'Move the currently selected item down by one row';
		down.setAttribute('aria-label', down.title);
		const shift = (offset: number): void => {
			const list = entries();
			const next = selected + offset;
			if (next < 0 || next >= list.length) return;
			[list[selected], list[next]] = [list[next], list[selected]];
			selected = next;
			save(list);
		};
		const draw = (): void => {
			const list = entries();
			table.replaceChildren();
			const heading = create('div', 'vo-panel-item-row vo-panel-item-heading');
			heading.append(create('span', '', 'Visible'), create('span', '', 'Action'));
			table.append(heading);
			list.forEach((item, index) => {
				const entry = sessionAction(item.slice(1));
				const row = create('div', 'vo-panel-item-row');
				row.setAttribute('role', 'option');
				row.setAttribute('aria-selected', String(index === selected));
				row.dataset.action = item.slice(1);
				const visible = create('input');
				visible.type = 'checkbox';
				visible.checked = item.startsWith('+');
				visible.setAttribute('aria-label', 'Visible: ' + (entry?.displayName ?? item.slice(1)));
				visible.addEventListener('click', (event) => event.stopPropagation());
				visible.addEventListener('change', () => {
					const next = entries();
					next[index] = (visible.checked ? '+' : '-') + item.slice(1);
					save(next);
				});
				const name = create('span', 'vo-panel-item-text');
				name.append(
					create(
						'strong',
						entry?.name === 'separator' ? 'vo-panel-action-separator' : '',
						entry?.displayName ?? item
					)
				);
				if (entry && !entry.available) name.append(create('small', '', 'Not available in the browser session'));
				row.append(visible, name);
				row.addEventListener('click', () => {
					selected = index;
					draw();
				});
				table.append(row);
			});
			up.disabled = selected <= 0;
			down.disabled = selected >= list.length - 1;
			const customTitle = pluginProperty<number>(plugin, 'button-title') === 3;
			customRow.hidden = !customTitle || pluginProperty<number>(plugin, 'appearance') !== 1;
			title.hidden = pluginProperty<number>(plugin, 'appearance') !== 1;
		};
		const toolbar = create('div', 'vo-panel-item-toolbar');
		toolbar.append(up, down);
		actions.append(table, toolbar);
		body.append(
			notebook([
				{ title: 'General', content: general },
				{ title: 'Actions', content: actions },
			])
		);
		draw();
		return xfconf.subscribe(
			(change) => {
				if (change.path.startsWith('/plugins/plugin-' + plugin + '/') && pluginType(plugin) === 'actions')
					draw();
			},
			{ channel: 'xfce4-panel' }
		);
	};
	const separatorDialog = (plugin: number, body: HTMLElement): void => {
		const group = section('Appearance');
		group.append(
			pluginChoice(plugin, 'style', 'Style', ['Transparent', 'Separator', 'Handle', 'Dots']),
			pluginCheck(plugin, 'expand', 'Expand')
		);
		body.append(group);
	};
	const showDesktopDialog = (plugin: number, body: HTMLElement): void => {
		const group = section('Behavior');
		group.append(
			pluginCheck(plugin, 'show-on-hover', 'Show on mouse hover'),
			pluginCheck(plugin, 'show-tooltip', 'Show tooltip')
		);
		body.append(group);
	};

	// xfce_panel_plugin_provider_show_configure()
	const properties = (plugin: number): void => {
		const type = pluginType(plugin);
		if (!type || !panelPluginInfo[type].configurable) return;
		if (type === 'applicationsmenu')
			return options.openSettings('Applications Menu', options.manager()?.item(plugin)?.panel);
		if (type === 'directorymenu')
			return options.openSettings('Directory Menu', options.manager()?.item(plugin)?.panel);
		if (type === 'docklike') return options.openSettings('Items', options.manager()?.item(plugin)?.panel);
		const info = panelPluginInfo[type];
		const sizes: Partial<Record<PanelPluginTypeName, { width: number; height: number }>> = {
			launcher: { width: 460, height: 470 },
			tasklist: { width: 470, height: 560 },
			pager: { width: 420, height: 420 },
			actions: { width: 460, height: 500 },
		};
		dialog(
			'properties:' + plugin,
			info.name,
			info.icon,
			sizes[type] ?? { width: 380, height: 250 },
			(body, win, footer) => {
				body.append(header(info.icon.replace('/16/', '/32/'), info.name, info.comment));
				let cleanup: (() => void) | void;
				if (type === 'launcher') cleanup = launcherDialog(plugin, body);
				else if (type === 'tasklist') tasklistDialog(plugin, body);
				else if (type === 'pager') cleanup = pagerDialog(plugin, body);
				else if (type === 'actions') cleanup = actionsDialog(plugin, body);
				else if (type === 'separator') separatorDialog(plugin, body);
				else if (type === 'showdesktop') showDesktopDialog(plugin, body);
				footer.append(
					help(type),
					create('span', 'vo-panel-dialog-spacer'),
					button('Close', () => win.close())
				);
				// The dialog closes when its plugin is removed from the panel.
				const unsubscribe = xfconf.subscribe(
					() => {
						if (!options.manager()?.item(plugin) || pluginType(plugin) !== type) win.close();
					},
					{ channel: 'xfce4-panel' }
				);
				return () => {
					cleanup?.();
					unsubscribe();
				};
			}
		);
	};

	const dialogs: PanelDialogs = {
		addItems,
		confirm,
		about,
		aboutPanel,
		properties,
		removePlugin,
		removePanel,
		workspaceSettings,
	};
	current = dialogs;
	return dialogs;
};
let current: PanelDialogs | null = null;
export const getPanelDialogs = (): PanelDialogs | null => current;
